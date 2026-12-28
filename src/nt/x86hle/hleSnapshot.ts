// Lossless X86HleKernel state snapshot serializer and deserializer (HLE1 format).
// Captures sparse non-zero 4 KiB GuestMemory pages + allocator state, full X86Cpu
// register state (GPR, x87 FPU, MMX, XMM, segments), Win32ThreadManager thread and
// sync tables, HleImportRegistry thunk map, and Win32HleSubsystem window, GDI,
// handle, and named-pipe state (including \\.\pipe\RBX_STUDIO_NS-<pid>).
// Supports Cloudflare Pages chunking (< 25 MiB per file) and pluggable gzip/deflate/brotli codecs.

import { PAGE_SIZE, TEB_ADDR, type VirtualAllocBlock } from './memory';
import { parsePeImage } from '../pe';
import type { X86HleKernel } from './runner';
import type { HleThunkEntry } from './peLoader';
import type { CooperativeCpuContext, ManagedSyncObject, ManagedThread } from './threading';
import {
	selectPrimaryWin32Window,
	type Win32WindowTreeSnapshot,
} from './win32Hle';
import { ByteRingBuffer, PipeChannel } from './winPipes';
import {
	restoreTimerPoolState,
	serializeTimerPoolState,
	type SerializedTimerPoolState,
} from './coverageKernel32Ext';
import type { Win3dEglStateSnapshot } from './win3d';
import type { WglStateSnapshot } from './webgl2Bridge';

export const HLE_SNAPSHOT_MAGIC = 'HLE1\0\0\0\0';
export const HLE2_SNAPSHOT_MAGIC = 'HLE2\0\0\0\0';
export const HLE_SNAPSHOT_VERSION = 1;
export const HLE2_SNAPSHOT_VERSION = 2;
export const DEFAULT_MAX_CHUNK_BYTES = 20 * 1024 * 1024; // 20 MiB (< 25 MiB Cloudflare Pages limit)

const HLE2_HEAP_RECORD_STRIDE = 40; // 10 x u32 per heapBlock entry
const HLE2_HEAP_FLAG_FREE = 0x01;
const HLE2_HEAP_FLAG_HAS_CANARY_PRESENT = 0x02;
const HLE2_HEAP_FLAG_HAS_CANARY_VALUE = 0x04;
const HLE2_HEAP_FLAG_BUCKET_PRESENT = 0x08;
const HLE2_HEAP_FLAG_RAW_ADDR_PRESENT = 0x20;
const HLE2_HEAP_FLAG_RAW_SIZE_PRESENT = 0x40;
const HLE2_HEAP_FLAG_REQ_SIZE_PRESENT = 0x80;
const HLE2_HEAP_FLAG_ALLOC_SEQ_PRESENT = 0x100;
const HLE2_HEAP_FLAG_FREE_COUNT_PRESENT = 0x200;
const HLE2_HEAP_FLAG_LAST_TOUCHED_PRESENT = 0x400;

export type HleCompressionCodec = 'none' | 'gzip' | 'deflate' | 'brotli';

export interface HleSnapshotCpuState {
	regs: number[];
	eip: number;
	eflags: number;
	fsBase: number;
	segs: number[];
	halted: boolean;
	instructionCount: number;
	st: number[];
	fpuTop: number;
	fpuStatusWord: number;
	fpuControlWord: number;
	fpuTagWord: number;
	mxcsr: number;
	mmBytes: number[];
	xmmBytes: number[];
}

export interface HleSnapshotHeapBlock {
	addr: number;
	size: number;
	bucket?: number;
	free: boolean;
	rawAddr?: number;
	rawSize?: number;
	hasCanary?: boolean;
	requestedSize?: number;
	allocSeq?: number;
	freeCount?: number;
	lastTouchedSeq?: number;
}

export type HleSnapshotSerializedUint32Array =
	| { __hleType: 'Uint32Array'; b64: string }
	| { __hleType: 'Uint32Array'; data: number[] }
	| Record<string, number>
	| Uint32Array
	| number[];

export interface HleSnapshotVirtualAllocBlock {
	base: number;
	size: number;
	protect: number;
	state?: number;
	committedBits?: HleSnapshotSerializedUint32Array;
}

export interface HleSnapshotMemState {
	byteLength: number;
	stringCursor: number;
	virtualCursor: number;
	imageCursor: number;
	heapCursor: number;
	heapLimit: number;
	is64BitTeb: boolean;
	virtualBlocks: Array<[number, HleSnapshotVirtualAllocBlock]>;
	pageProtects?: Array<[number, number]>;
	imageBlocks: Array<[number, HleSnapshotVirtualAllocBlock]>;
	highMappings: Array<{ vaStart: number; vaEnd: number; physBase: number }>;
	heapBlocks: Array<[number, HleSnapshotHeapBlock]>;
	pageIndices: number[];
}

export interface HleSnapshotCpuContext {
	regs: number[];
	eip: number;
	eflags: number;
	fsBase: number;
	xmmU32: number[];
	mxcsr: number;
	mmU32: number[];
	st: number[];
	fpuTop: number;
	fpuStatusWord: number;
	fpuControlWord: number;
	fpuTagWord: number;
}

export interface HleSnapshotThreadEntry {
	handle: number;
	tid: number;
	tebAddr: number;
	stackBase: number;
	stackLimit: number;
	startAddr: number;
	param: number;
	lastError: number;
	tls: Array<[number, number]>;
	exitCode: number;
	terminated: boolean;
	started: boolean;
	suspended: boolean;
	suspendCount?: number;
	futexSlot: number;
	workerBacked: boolean;
	running?: boolean;
	handleClosed?: boolean;
	contextInitialized?: boolean;
	savedContext?: HleSnapshotCpuContext;
}

export interface HleSnapshotSuspendedGuiThreadEntry {
	tid: number;
	ctx: HleSnapshotCpuContext;
	waitingForMessage?: boolean;
}

export interface HleSnapshotThreadState {
	pid: number;
	mainTid: number;
	currentTid: number;
	nextTid: number;
	nextHandle: number;
	nextFutexSlot: number;
	futexValues: number[];
	threads: HleSnapshotThreadEntry[];
	suspendedGuiThreads?: HleSnapshotSuspendedGuiThreadEntry[];
	syncObjects: Array<[number, Record<string, unknown>]>;
	namedEvents: Array<[string, number]>;
	namedSemaphores: Array<[string, number]>;
	namedMutexes: Array<[string, number]>;
}

export interface HleSnapshotImportState {
	nextId: number;
	entries: HleThunkEntry[];
}

export interface HleSnapshotPipeChannel {
	messageMode: boolean;
	ringBufBase64: string;
	ringHead: number;
	ringTail: number;
	ringLen: number;
	messagesBase64: string[];
	msgOffset: number;
}

export interface HleSnapshotNamedPipe {
	id: number;
	name: string;
	openMode: number;
	pipeType: number;
	serverReadMode: number;
	clientReadMode: number;
	serverWaitMode: number;
	clientWaitMode: number;
	maxInstances: number;
	outBufSize: number;
	inBufSize: number;
	defaultTimeout: number;
	state: 'listening' | 'connected' | 'disconnected' | 'closed';
	serverHandle: number;
	clientHandle: number | null;
	serverOpen: boolean;
	clientOpen: boolean;
	serverToClient: HleSnapshotPipeChannel;
	clientToServer: HleSnapshotPipeChannel;
	maxCollectionCount: number;
	collectDataTimeout: number;
	userName: string;
	pendingConnectOverlapped?: { overlappedPtr: number; eventHandle: number } | null;
}

export interface HleSnapshotAnonPipe {
	id: number;
	bufSize: number;
	ringBufBase64: string;
	ringHead: number;
	ringTail: number;
	ringLen: number;
	readOpen: boolean;
	writeOpen: boolean;
}

export interface HleSnapshotMailslot {
	id: number;
	name: string;
	maxMessageSize: number;
	readTimeout: number;
	messagesBase64: string[];
	serverOpen: boolean;
}

export type HleSnapshotPipeHandleRecord =
	| { kind: 'anon-read'; pipeId: number }
	| { kind: 'anon-write'; pipeId: number }
	| { kind: 'named-server'; pipeId: number }
	| { kind: 'named-client'; pipeId: number }
	| { kind: 'mailslot-server'; mailslotId: number }
	| { kind: 'mailslot-client'; mailslotId: number }
	| { kind: 'device-nul' }
	| { kind: 'device-conin' }
	| { kind: 'device-conout' }
	| { kind: 'device-con' }
	| { kind: 'device-volume'; target: string };

export interface HleSnapshotPipesState {
	nextHandle: number;
	lastError: number;
	namedPipes: HleSnapshotNamedPipe[];
	anonPipes: HleSnapshotAnonPipe[];
	mailslots: HleSnapshotMailslot[];
	handles: Array<[number, HleSnapshotPipeHandleRecord]>;
}

export interface HleSnapshotBitmapRef {
	kind: 'window-surface' | 'gdi-bitmap';
	id: number;
	width: number;
	height: number;
	byteOffset: number;
	byteLength: number;
}

export interface HleSnapshotHeader {
	version: number;
	appId: string;
	stage?: 'menu' | 'login' | 'running' | 'custom';
	createdAt: string;
	windowTitle: string;
	windowTitles: string[];
	width: number;
	height: number;
	hwndCount: number;
	surfaceCount: number;
	instructionsWarmed: number;
	loadedImage?: {
		loadBase: number;
		sizeOfImage: number;
		entryPoint: number;
		stackTop: number;
		stackLimit: number;
		relocationsApplied: number;
		imageBase: string;
		entryPointRva: number;
		isPe32Plus: boolean;
		machine: number;
		machineName: string;
		subsystem: number;
		subsystemName: string;
		dllCharacteristics: number;
		sizeOfHeaders: number;
		sectionAlignment: number;
		fileAlignment: number;
		majorOsVersion: number;
		minorOsVersion: number;
		numberOfSections: number;
		timeDateStamp: number;
		characteristics: number;
		eLfanew: number;
	};
	cpu: HleSnapshotCpuState;
	mem: HleSnapshotMemState;
	threads: HleSnapshotThreadState;
	imports: HleSnapshotImportState;
	win32: {
		currentDir: string;
		commandLineStr: string;
		mainModuleBase: number;
		mainModulePath: string;
		winNetIpToHost?: Array<[number, string]>;
		nextHwnd: number;
		nextMenu: number;
		nextAccel: number;
		nextAtom: number;
		nextRegisteredMessage: number;
		nextClipboardFormat: number;
		nextClassAtom: number;
		nextTlsIndex: number;
		tlsSlots: Array<[number, number]>;
		focusHwnd: number;
		activeHwnd: number;
		captureHwnd: number;
		waitingForMessage: boolean;
		windowTreeVersion: number;
		lastError: number;
		stdInHandle: number;
		stdOutHandle: number;
		stdErrHandle: number;
		nextGuestFileHandle: number;
		env: Array<[string, string]>;
		loadedModules: Array<[string, number]>;
		moduleNamesByHandle: Array<[number, string]>;
		openProcessHandles: Array<[number, number]>;
		pidlPaths: Array<[number, string]>;
		threadDescriptions: Array<[number, string]>;
		windowClasses: Array<[string, Record<string, unknown>]>;
		windows: Array<[number, Record<string, unknown>]>;
		windowProps: Array<[number, Array<[string, number]>]>;
		menus: Array<[number, Record<string, unknown>]>;
		timers: Array<[string, Record<string, unknown>]>;
		accelTables: Array<[number, Array<{ fVirt: number; key: number; cmd: number }>]>;
		registeredMessages: Array<[string, number]>;
		atoms: Array<[number, string]>;
		classAtoms: Array<[number, string]>;
		messageQueue: Array<{
			hwnd: number;
			message: number;
			wParam: number;
			lParam: number;
			time: number;
			ptX: number;
			ptY: number;
		}>;
		notifiedActiveHwnd: number;
		gdi: {
			nextGdiHandle: number;
			nextDcHandle: number;
			objects: Array<[number, Record<string, unknown>]>;
			dcs: Array<[number, Record<string, unknown>]>;
		};
		pipes: HleSnapshotPipesState;
		timerPool?: SerializedTimerPoolState | null;
		mutexLocks?: Array<[number, number]>;
		mutexThreadLocks?: Array<[number, Array<[number, number]>]>;
		mutexTypes?: Array<[number, number]>;
		condVars?: number[];
		eglState?: Win3dEglStateSnapshot;
		wglState?: WglStateSnapshot;
		windowTree: Win32WindowTreeSnapshot;
	};
	bitmaps: HleSnapshotBitmapRef[];
	codec: HleCompressionCodec;
}

export interface HleSnapshot {
	header: HleSnapshotHeader;
	pageBlob: Uint8Array;
	bitmapBlob: Uint8Array;
	/** Optional binary-encoded heapBlocks section for HLE2 snapshots. */
	heapBlob?: Uint8Array;
	/** Optional zero-copy chunked backing for pageBlob (avoids concatenating 400+ MB buffers). */
	pageChunks?: Uint8Array[];
}

export interface SaveHleSnapshotOptions {
	appId?: string;
	stage?: 'menu' | 'login' | 'running' | 'custom';
	instructionsWarmed?: number;
	codec?: HleCompressionCodec;
	compress?: (bytes: Uint8Array) => Uint8Array;
}

export interface RestoreHleSnapshotOptions {
	decompress?: (bytes: Uint8Array) => Uint8Array;
	queueActivation?: boolean;
	emitCallbacks?: boolean;
}

export interface RestoreHleSnapshotAsyncOptions extends RestoreHleSnapshotOptions {
	/** Max synchronous work per main-thread slice in milliseconds (default 8). */
	budgetMs?: number;
	/** Optional AbortSignal to cancel an in-flight chunked restore. */
	signal?: AbortSignal;
	/** Custom yield hook (defaults to scheduler.yield() or setTimeout(0)). */
	yieldToMain?: () => Promise<void>;
	/** Optional progress callback emitted between slices. */
	onProgress?: (progress: { phase: 'pages' | 'heap' | 'state' | 'bitmaps'; done: number; total: number }) => void;
}

export interface HleSnapshotChunkMeta {
	name: string;
	byteLength: number;
}

export interface HleSnapshotManifest {
	format: 'HLE1' | 'HLE2';
	version: number;
	appId: string;
	stage?: 'menu' | 'login' | 'running' | 'custom';
	codec: HleCompressionCodec;
	totalBytes: number;
	chunkSize: number;
	chunks: HleSnapshotChunkMeta[];
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

const HEAP_MAX_SMALL_SIZE = 4096;

function heapBucketForSize(size: number): number {
	if (size <= 16) return 0;
	if (size > HEAP_MAX_SMALL_SIZE) return -1;
	return 28 - Math.clz32((size - 1) >>> 0);
}

interface NodeBufferLike {
	from(input: ArrayBufferLike, byteOffset?: number, byteLength?: number): { toString(encoding: string): string };
	from(input: string, encoding: string): Uint8Array;
}

function getNodeBuffer(): NodeBufferLike | undefined {
	return (globalThis as { Buffer?: NodeBufferLike }).Buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
	if (bytes.byteLength === 0) return '';
	const nodeBuffer = getNodeBuffer();
	if (nodeBuffer) {
		return nodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
	}
	let binary = '';
	for (let i = 0; i < bytes.byteLength; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
	if (!b64) return new Uint8Array(0);
	const nodeBuffer = getNodeBuffer();
	if (nodeBuffer) {
		const buf = nodeBuffer.from(b64, 'base64');
		return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
	}
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

function isPlainJsonSafe(value: unknown): boolean {
	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number' ||
		typeof value === 'boolean'
	) {
		return true;
	}
	if (Array.isArray(value)) return true;
	if (value instanceof Uint8Array || value instanceof Uint8ClampedArray || value instanceof Uint32Array) {
		return false;
	}
	if (value instanceof Map || value instanceof Set) return false;
	return typeof value === 'object';
}

function encodeTypedArrayJson(
	val: Uint32Array | Uint8Array,
): { __hleType: 'Uint32Array' | 'Uint8Array'; b64: string } {
	const bytes = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
	return {
		__hleType: val instanceof Uint32Array ? 'Uint32Array' : 'Uint8Array',
		b64: bytesToBase64(bytes),
	};
}

function decodeUint32ArrayJson(raw: unknown): Uint32Array | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (raw instanceof Uint32Array) return raw;
	if (Array.isArray(raw)) return new Uint32Array(raw as number[]);
	if (typeof raw !== 'object') {
		throw new Error(`Invalid serialized Uint32Array value: expected object or array, got ${typeof raw}`);
	}
	const rec = raw as Record<string, unknown>;
	if (typeof rec.b64 === 'string') {
		const bytes = base64ToBytes(rec.b64);
		if (bytes.byteLength % 4 !== 0) {
			throw new Error(`Invalid Uint32Array base64 byte length ${bytes.byteLength}: must be a multiple of 4`);
		}
		return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
	}
	if (Array.isArray(rec.data)) {
		return new Uint32Array(rec.data as number[]);
	}
	// Legacy plain-object {"0": ..., "1": ...} produced by JSON.stringify(Uint32Array).
	const keys = Object.keys(rec);
	if (keys.length === 0) return new Uint32Array(0);
	let maxIdx = -1;
	for (let i = 0; i < keys.length; i++) {
		const idx = Number(keys[i]);
		if (Number.isInteger(idx) && idx >= 0 && idx > maxIdx) {
			maxIdx = idx;
		}
	}
	if (maxIdx < 0) {
		throw new Error('Invalid serialized Uint32Array plain object: no non-negative integer keys');
	}
	const out = new Uint32Array(maxIdx + 1);
	for (let i = 0; i < keys.length; i++) {
		const idx = Number(keys[i]);
		if (Number.isInteger(idx) && idx >= 0) {
			out[idx] = Number(rec[keys[i]]) >>> 0;
		}
	}
	return out;
}

function serializeVirtualAllocBlock(block: VirtualAllocBlock): HleSnapshotVirtualAllocBlock {
	const out: HleSnapshotVirtualAllocBlock = {
		base: block.base,
		size: block.size,
		protect: block.protect,
	};
	if (block.state !== undefined) out.state = block.state;
	if (block.committedBits !== undefined) {
		out.committedBits = encodeTypedArrayJson(block.committedBits) as { __hleType: 'Uint32Array'; b64: string };
	}
	return out;
}

function restoreVirtualAllocBlock(raw: HleSnapshotVirtualAllocBlock): VirtualAllocBlock {
	const out: VirtualAllocBlock = {
		base: raw.base,
		size: raw.size,
		protect: raw.protect,
	};
	if (raw.state !== undefined) out.state = raw.state;
	if (raw.committedBits !== undefined) {
		const bits = decodeUint32ArrayJson(raw.committedBits);
		if (bits !== undefined) out.committedBits = bits;
	}
	return out;
}

type PageIndexRun = [number, number];

function encodePageIndicesRle(pageIndices: readonly number[]): PageIndexRun[] {
	const runs: PageIndexRun[] = [];
	const n = pageIndices.length;
	for (let i = 0; i < n; ) {
		const start = pageIndices[i];
		let count = 1;
		while (i + count < n && pageIndices[i + count] === start + count) {
			count++;
		}
		runs.push([start, count]);
		i += count;
	}
	return runs;
}

function decodePageIndicesRle(raw: unknown): number[] {
	if (!Array.isArray(raw) || raw.length === 0) return [];
	// Legacy flat number[] fallback.
	if (typeof raw[0] === 'number') {
		return raw as number[];
	}
	const out: number[] = [];
	for (let i = 0; i < raw.length; i++) {
		const entry = raw[i];
		if (Array.isArray(entry) && entry.length === 2) {
			const start = entry[0] >>> 0;
			const count = entry[1] >>> 0;
			for (let j = 0; j < count; j++) {
				out.push(start + j);
			}
		}
	}
	return out;
}

function sanitizeForJson(obj: Record<string, unknown>, skipKeys?: ReadonlySet<string>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(obj)) {
		if (skipKeys?.has(key)) continue;
		if (val === undefined || typeof val === 'function') continue;
		if (val instanceof Set) {
			out[key] = { __hleType: 'Set', items: Array.from(val) };
		} else if (val instanceof Map) {
			out[key] = { __hleType: 'Map', entries: Array.from(val.entries()) };
		} else if (val instanceof Uint32Array) {
			out[key] = encodeTypedArrayJson(val);
		} else if (val instanceof Uint8Array) {
			out[key] = encodeTypedArrayJson(val);
		} else if (Array.isArray(val)) {
			out[key] = val.map((item) =>
				item && typeof item === 'object' && !Array.isArray(item)
					? sanitizeForJson(item as Record<string, unknown>)
					: item,
			);
		} else if (val && typeof val === 'object' && isPlainJsonSafe(val)) {
			out[key] = sanitizeForJson(val as Record<string, unknown>);
		} else if (
			val === null ||
			typeof val === 'string' ||
			typeof val === 'number' ||
			typeof val === 'boolean'
		) {
			out[key] = val;
		}
	}
	return out;
}

function hydrateFromJson(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.map(hydrateFromJson);
	const rec = value as Record<string, unknown>;
	if (rec.__hleType === 'Set' && Array.isArray(rec.items)) {
		return new Set(rec.items.map(hydrateFromJson));
	}
	if (rec.__hleType === 'Map' && Array.isArray(rec.entries)) {
		return new Map(
			(rec.entries as Array<[unknown, unknown]>).map(([k, v]) => [k, hydrateFromJson(v)]),
		);
	}
	if (rec.__hleType === 'Uint32Array') {
		if (typeof rec.b64 === 'string') {
			const bytes = base64ToBytes(rec.b64);
			if (bytes.byteLength % 4 !== 0) {
				throw new Error(`Invalid Uint32Array base64 byte length ${bytes.byteLength}: must be a multiple of 4`);
			}
			return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
		}
		if (Array.isArray(rec.data)) {
			return new Uint32Array(rec.data as number[]);
		}
	}
	if (rec.__hleType === 'Uint8Array') {
		if (typeof rec.b64 === 'string') {
			return base64ToBytes(rec.b64);
		}
		if (Array.isArray(rec.data)) {
			return new Uint8Array(rec.data as number[]);
		}
	}
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(rec)) {
		out[k] = hydrateFromJson(v);
	}
	return out;
}

function pageHasNonZeroWord(u32: Uint32Array, wordStart: number, wordCount: number): boolean {
	const end = wordStart + wordCount;
	for (let i = wordStart; i < end; i++) {
		if (u32[i] !== 0) return true;
	}
	return false;
}

// Internal bridges for fields that are currently private on GuestMemory,
// Win32ThreadManager, HleImportRegistry, Win32PipeManager, and Win32HleSubsystem.
// Documented in the Wave 12 follow-up notes as minimal export hooks.
interface GuestMemoryInternal {
	stringCursor: number;
	virtualCursor: number;
	imageCursor: number;
	heapCursor: number;
	heapLimit: number;
	is64BitTeb: boolean;
	virtualBlocks: Map<number, VirtualAllocBlock>;
	imageBlocks: Map<number, VirtualAllocBlock>;
	highMappings: Array<{ vaStart: number; vaEnd: number; physBase: number }>;
	heapBlocks: Map<number, HleSnapshotHeapBlock>;
	heapBlocksByRawAddr?: Map<number, HleSnapshotHeapBlock>;
	freeHeapBuckets: HleSnapshotHeapBlock[][];
	freeLargeHeapBlocks: HleSnapshotHeapBlock[];
	freeLargeEndMap: Map<number, HleSnapshotHeapBlock>;
	rebuildLiveHeapGranules?: () => void;
}

interface ThreadManagerInternal {
	currentTid: number;
	nextTid: number;
	nextHandle: number;
	nextFutexSlot: number;
	threadsByHandle: Map<number, ManagedThread>;
	threadsByTid: Map<number, ManagedThread>;
	syncObjects: Map<number, ManagedSyncObject>;
	namedEvents: Map<string, number>;
	namedSemaphores: Map<string, number>;
	namedMutexes: Map<string, number>;
}

interface ImportRegistryInternal {
	nextId: number;
	byKey: Map<string, HleThunkEntry>;
	entries: HleThunkEntry[];
}

interface RingBufferInternal {
	buf: Uint8Array;
	head: number;
	tail: number;
	len: number;
}

interface PipeChannelInternal {
	messageMode: boolean;
	ring: RingBufferInternal;
	messages: Uint8Array[];
	msgOffset: number;
}

interface AnonPipeInternal {
	buffer: RingBufferInternal;
	bufSize: number;
	readOpen: boolean;
	writeOpen: boolean;
}

interface NamedPipeInternal {
	name: string;
	openMode: number;
	pipeType: number;
	serverReadMode: number;
	clientReadMode: number;
	serverWaitMode: number;
	clientWaitMode: number;
	maxInstances: number;
	outBufSize: number;
	inBufSize: number;
	defaultTimeout: number;
	state: 'listening' | 'connected' | 'disconnected' | 'closed';
	serverHandle: number;
	clientHandle: number | null;
	serverOpen: boolean;
	clientOpen: boolean;
	serverToClient: PipeChannelInternal;
	clientToServer: PipeChannelInternal;
	maxCollectionCount: number;
	collectDataTimeout: number;
	userName: string;
	pendingConnectOverlapped: { overlappedPtr: number; eventHandle: number; mem?: unknown } | null;
}

interface MailslotInternal {
	name: string;
	maxMessageSize: number;
	readTimeout: number;
	messages: Uint8Array[];
	serverOpen: boolean;
}

type PipeHandleInternal =
	| { kind: 'anon-read'; pipe: AnonPipeInternal }
	| { kind: 'anon-write'; pipe: AnonPipeInternal }
	| { kind: 'named-server'; pipe: NamedPipeInternal }
	| { kind: 'named-client'; pipe: NamedPipeInternal }
	| { kind: 'mailslot-server'; mailslot: MailslotInternal }
	| { kind: 'mailslot-client'; mailslot: MailslotInternal }
	| { kind: 'device-nul' }
	| { kind: 'device-conin' }
	| { kind: 'device-conout' }
	| { kind: 'device-con' }
	| { kind: 'device-volume'; target: string };

interface PipeManagerInternal {
	nextHandle: number;
	lastError: number;
	handles: Map<number, PipeHandleInternal>;
	namedPipes: Map<string, NamedPipeInternal[]>;
	mailslots: Map<string, MailslotInternal>;
}

interface Win32SurfaceLike {
	width: number;
	height: number;
	rgba?: Uint8ClampedArray | Uint8Array;
	pixels?: Uint8ClampedArray | Uint8Array;
	u32?: Uint32Array;
	dirty?: boolean;
}

function getSurfaceBytes(surface: Win32SurfaceLike | undefined): Uint8ClampedArray | Uint8Array | null {
	if (!surface || surface.width <= 0 || surface.height <= 0) return null;
	const buf = surface.rgba ?? surface.pixels;
	if (!buf || buf.byteLength === 0) return null;
	return buf;
}

interface Win32Internal {
	currentDir: string;
	commandLineStr: string;
	mainModuleBase: number;
	mainModulePath: string;
	nextHwnd: number;
	nextMenu: number;
	nextAccel: number;
	nextAtom: number;
	nextRegisteredMessage: number;
	nextClipboardFormat: number;
	nextClassAtom: number;
	nextTlsIndex: number;
	tlsSlots: Map<number, number>;
	focusHwnd: number;
	activeHwnd: number;
	captureHwnd: number;
	waitingForMessage: boolean;
	windowTreeVersion: number;
	stdInHandle: number;
	stdOutHandle: number;
	stdErrHandle: number;
	nextGuestFileHandle: number;
	openProcessHandles: Map<number, number>;
	pidlPaths: Map<number, string>;
	threadDescriptions: Map<number, string>;
	windowClasses: Map<string, Record<string, unknown>>;
	windows: Map<number, Record<string, unknown>>;
	windowProps: Map<number, Map<string, number>>;
	menus: Map<number, Record<string, unknown>>;
	timers: Map<string, Record<string, unknown>>;
	accelTables: Map<number, Array<{ fVirt: number; key: number; cmd: number }>>;
	registeredMessages: Map<string, number>;
	atomTable: Map<number, string>;
	atomByName: Map<string, number>;
	classAtoms: Map<number, string>;
	classNameToAtom: Map<string, number>;
	messageQueue: Array<{
		hwnd: number;
		message: number;
		wParam: number;
		lParam: number;
		time: number;
		ptX: number;
		ptY: number;
	}>;
	notifiedActiveHwnd: number;
	modernDlls?: {
		mutexLocks: Map<number, number>;
		mutexThreadLocks?: Map<number, Map<number, number>>;
		mutexTypes?: Map<number, number>;
		condVars: Set<number>;
	};
	libernt?: {
		win3d?: {
			exportEglState(): Win3dEglStateSnapshot;
			importEglState(state: Win3dEglStateSnapshot | null | undefined): void;
		};
	};
	graphics?: {
		exportWglState(): WglStateSnapshot;
		importWglState(state: WglStateSnapshot | null | undefined): void;
	};
	gdi: {
		objects: Map<number, Record<string, unknown>>;
		dcs: Map<number, Record<string, unknown>>;
		nextGdiHandle: number;
		nextDcHandle: number;
		rebindWindowSurface(hwnd: number, surface: unknown): void;
	};
}

function serializePipeChannel(ch: PipeChannelInternal): HleSnapshotPipeChannel {
	return {
		messageMode: ch.messageMode,
		ringBufBase64: bytesToBase64(ch.ring.buf),
		ringHead: ch.ring.head,
		ringTail: ch.ring.tail,
		ringLen: ch.ring.len,
		messagesBase64: ch.messages.map((m) => bytesToBase64(m)),
		msgOffset: ch.msgOffset,
	};
}

function restorePipeChannel(target: PipeChannelInternal, src: HleSnapshotPipeChannel): void {
	const raw = base64ToBytes(src.ringBufBase64);
	target.ring.buf = raw.byteLength > 0 ? raw : new Uint8Array(target.ring.buf.byteLength);
	target.ring.head = src.ringHead;
	target.ring.tail = src.ringTail;
	target.ring.len = src.ringLen;
	target.messages.length = 0;
	for (const b64 of src.messagesBase64) {
		target.messages.push(base64ToBytes(b64));
	}
	target.msgOffset = src.msgOffset;
}

function serializePipes(pipes: PipeManagerInternal): HleSnapshotPipesState {
	const namedPipeIds = new WeakMap<NamedPipeInternal, number>();
	const anonPipeIds = new WeakMap<AnonPipeInternal, number>();
	const mailslotIds = new WeakMap<MailslotInternal, number>();

	const namedPipes: HleSnapshotNamedPipe[] = [];
	const anonPipes: HleSnapshotAnonPipe[] = [];
	const mailslots: HleSnapshotMailslot[] = [];

	let nextNamedId = 1;
	let nextAnonId = 1;
	let nextMailslotId = 1;

	const registerNamed = (inst: NamedPipeInternal): number => {
		const existing = namedPipeIds.get(inst);
		if (existing !== undefined) return existing;
		const id = nextNamedId++;
		namedPipeIds.set(inst, id);
		namedPipes.push({
			id,
			name: inst.name,
			openMode: inst.openMode,
			pipeType: inst.pipeType,
			serverReadMode: inst.serverReadMode,
			clientReadMode: inst.clientReadMode,
			serverWaitMode: inst.serverWaitMode,
			clientWaitMode: inst.clientWaitMode,
			maxInstances: inst.maxInstances,
			outBufSize: inst.outBufSize,
			inBufSize: inst.inBufSize,
			defaultTimeout: inst.defaultTimeout,
			state: inst.state,
			serverHandle: inst.serverHandle >>> 0,
			clientHandle: inst.clientHandle === null ? null : inst.clientHandle >>> 0,
			serverOpen: inst.serverOpen,
			clientOpen: inst.clientOpen,
			serverToClient: serializePipeChannel(inst.serverToClient),
			clientToServer: serializePipeChannel(inst.clientToServer),
			maxCollectionCount: inst.maxCollectionCount,
			collectDataTimeout: inst.collectDataTimeout,
			userName: inst.userName,
			pendingConnectOverlapped: inst.pendingConnectOverlapped
				? {
						overlappedPtr: inst.pendingConnectOverlapped.overlappedPtr >>> 0,
						eventHandle: inst.pendingConnectOverlapped.eventHandle >>> 0,
					}
				: null,
		});
		return id;
	};

	const registerAnon = (inst: AnonPipeInternal): number => {
		const existing = anonPipeIds.get(inst);
		if (existing !== undefined) return existing;
		const id = nextAnonId++;
		anonPipeIds.set(inst, id);
		anonPipes.push({
			id,
			bufSize: inst.bufSize,
			ringBufBase64: bytesToBase64(inst.buffer.buf),
			ringHead: inst.buffer.head,
			ringTail: inst.buffer.tail,
			ringLen: inst.buffer.len,
			readOpen: inst.readOpen,
			writeOpen: inst.writeOpen,
		});
		return id;
	};

	const registerMailslot = (inst: MailslotInternal): number => {
		const existing = mailslotIds.get(inst);
		if (existing !== undefined) return existing;
		const id = nextMailslotId++;
		mailslotIds.set(inst, id);
		mailslots.push({
			id,
			name: inst.name,
			maxMessageSize: inst.maxMessageSize,
			readTimeout: inst.readTimeout,
			messagesBase64: inst.messages.map((m) => bytesToBase64(m)),
			serverOpen: inst.serverOpen,
		});
		return id;
	};

	for (const list of pipes.namedPipes.values()) {
		for (const inst of list) registerNamed(inst);
	}
	for (const ms of pipes.mailslots.values()) {
		registerMailslot(ms);
	}

	const handles: Array<[number, HleSnapshotPipeHandleRecord]> = [];
	for (const [h, rec] of pipes.handles.entries()) {
		if (rec.kind === 'named-server') {
			handles.push([h >>> 0, { kind: 'named-server', pipeId: registerNamed(rec.pipe) }]);
		} else if (rec.kind === 'named-client') {
			handles.push([h >>> 0, { kind: 'named-client', pipeId: registerNamed(rec.pipe) }]);
		} else if (rec.kind === 'anon-read') {
			handles.push([h >>> 0, { kind: 'anon-read', pipeId: registerAnon(rec.pipe) }]);
		} else if (rec.kind === 'anon-write') {
			handles.push([h >>> 0, { kind: 'anon-write', pipeId: registerAnon(rec.pipe) }]);
		} else if (rec.kind === 'mailslot-server') {
			handles.push([h >>> 0, { kind: 'mailslot-server', mailslotId: registerMailslot(rec.mailslot) }]);
		} else if (rec.kind === 'mailslot-client') {
			handles.push([h >>> 0, { kind: 'mailslot-client', mailslotId: registerMailslot(rec.mailslot) }]);
		} else if (rec.kind === 'device-volume') {
			handles.push([h >>> 0, { kind: 'device-volume', target: rec.target }]);
		} else {
			handles.push([h >>> 0, { kind: rec.kind }]);
		}
	}

	return {
		nextHandle: pipes.nextHandle >>> 0,
		lastError: pipes.lastError >>> 0,
		namedPipes,
		anonPipes,
		mailslots,
		handles,
	};
}

function makeChannelFromSnapshot(src: HleSnapshotPipeChannel): PipeChannelInternal {
	const buf = base64ToBytes(src.ringBufBase64);
	const ring: RingBufferInternal = {
		buf,
		head: src.ringHead,
		tail: src.ringTail,
		len: src.ringLen,
	};
	const ch: PipeChannelInternal = {
		messageMode: src.messageMode,
		ring,
		messages: src.messagesBase64.map((m) => base64ToBytes(m)),
		msgOffset: src.msgOffset,
	};
	restorePipeChannel(ch, src);
	return ch;
}

function recoverAllPendingConnectOverlapped(
	mem: X86HleKernel['mem'],
	pageIndices: readonly number[],
	serverHandles: readonly number[],
	syncObjects: Map<number, ManagedSyncObject>,
): Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }> {
	const results = new Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }>();
	if (serverHandles.length === 0 || pageIndices.length === 0) return results;

	const STATUS_PENDING = 0x0000_0103;
	const pending = new Set<number>();
	let minHandle = 0xffff_ffff;
	let maxHandle = 0;
	for (let i = 0; i < serverHandles.length; i++) {
		const h = serverHandles[i] >>> 0;
		pending.add(h);
		if (h < minHandle) minHandle = h;
		if (h > maxHandle) maxHandle = h;
	}

	const u32 = mem.u32;
	const wordsPerPage = PAGE_SIZE >>> 2;
	const pageCount = pageIndices.length;
	for (let pi = 0; pi < pageCount && pending.size > 0; pi++) {
		const baseWord = pageIndices[pi] * wordsPerPage;
		const endWord = baseWord + wordsPerPage - 6;
		for (let w = baseWord; w <= endWord; w++) {
			const v = u32[w];
			if (v < minHandle || v > maxHandle) continue;
			if (!pending.has(v)) continue;
			if (u32[w + 1] !== STATUS_PENDING) continue;
			const evHandle = u32[w + 5] >>> 0;
			const sync = syncObjects.get(evHandle);
			if (sync && sync.kind === 'event') {
				results.set(v, {
					overlappedPtr: ((w + 1) * 4) >>> 0,
					eventHandle: evHandle,
					mem,
				});
				pending.delete(v);
				if (pending.size === 0) return results;
			}
		}
	}
	return results;
}

async function recoverAllPendingConnectOverlappedAsync(
	mem: X86HleKernel['mem'],
	pageIndices: readonly number[],
	serverHandles: readonly number[],
	syncObjects: Map<number, ManagedSyncObject>,
	budgetMs: number,
	yieldToMain: () => Promise<void>,
	checkAbort: () => void,
): Promise<Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }>> {
	const results = new Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }>();
	if (serverHandles.length === 0 || pageIndices.length === 0) return results;

	const STATUS_PENDING = 0x0000_0103;
	const pending = new Set<number>();
	let minHandle = 0xffff_ffff;
	let maxHandle = 0;
	for (let i = 0; i < serverHandles.length; i++) {
		const h = serverHandles[i] >>> 0;
		pending.add(h);
		if (h < minHandle) minHandle = h;
		if (h > maxHandle) maxHandle = h;
	}

	const u32 = mem.u32;
	const wordsPerPage = PAGE_SIZE >>> 2;
	const pageCount = pageIndices.length;
	let sliceStart = performance.now();
	for (let pi = 0; pi < pageCount && pending.size > 0; pi++) {
		const baseWord = pageIndices[pi] * wordsPerPage;
		const endWord = baseWord + wordsPerPage - 6;
		for (let w = baseWord; w <= endWord; w++) {
			const v = u32[w];
			if (v < minHandle || v > maxHandle) continue;
			if (!pending.has(v)) continue;
			if (u32[w + 1] !== STATUS_PENDING) continue;
			const evHandle = u32[w + 5] >>> 0;
			const sync = syncObjects.get(evHandle);
			if (sync && sync.kind === 'event') {
				results.set(v, {
					overlappedPtr: ((w + 1) * 4) >>> 0,
					eventHandle: evHandle,
					mem,
				});
				pending.delete(v);
				if (pending.size === 0) return results;
			}
		}
		if ((pi & 511) === 511 && pi + 1 < pageCount && performance.now() - sliceStart >= budgetMs) {
			await yieldToMain();
			checkAbort();
			sliceStart = performance.now();
		}
	}
	return results;
}

function collectPendingOverlappedPipeHandles(src: HleSnapshotPipesState): number[] {
	const FILE_FLAG_OVERLAPPED = 0x4000_0000;
	const handlesToRecover: number[] = [];
	for (const np of src.namedPipes) {
		if (
			!(np.pendingConnectOverlapped && np.pendingConnectOverlapped.overlappedPtr !== 0) &&
			np.state === 'listening' &&
			(np.openMode & FILE_FLAG_OVERLAPPED) !== 0
		) {
			handlesToRecover.push(np.serverHandle >>> 0);
		}
	}
	return handlesToRecover;
}

function restorePipes(
	pipes: PipeManagerInternal,
	src: HleSnapshotPipesState,
	mem: X86HleKernel['mem'],
	syncObjects: Map<number, ManagedSyncObject>,
	pageIndices: readonly number[],
	preRecoveredOverlapped?: Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }>,
): void {
	pipes.nextHandle = src.nextHandle >>> 0;
	pipes.lastError = src.lastError >>> 0;
	pipes.handles.clear();
	pipes.namedPipes.clear();
	pipes.mailslots.clear();

	const namedById = new Map<number, NamedPipeInternal>();

	const reviveChannel = (snap: HleSnapshotPipeChannel): PipeChannelInternal => {
		const ch = makeChannelFromSnapshot(snap);
		Object.setPrototypeOf(ch.ring, ByteRingBuffer.prototype);
		Object.setPrototypeOf(ch, PipeChannel.prototype);
		return ch;
	};

	const recoveredOverlapped =
		preRecoveredOverlapped ??
		recoverAllPendingConnectOverlapped(mem, pageIndices, collectPendingOverlappedPipeHandles(src), syncObjects);

	for (const np of src.namedPipes) {
		const restoredPending =
			np.pendingConnectOverlapped && np.pendingConnectOverlapped.overlappedPtr !== 0
				? {
						overlappedPtr: np.pendingConnectOverlapped.overlappedPtr >>> 0,
						eventHandle: np.pendingConnectOverlapped.eventHandle >>> 0,
						mem,
					}
				: recoveredOverlapped.get(np.serverHandle >>> 0) ?? null;
		const inst: NamedPipeInternal = {
			name: np.name,
			openMode: np.openMode,
			pipeType: np.pipeType,
			serverReadMode: np.serverReadMode,
			clientReadMode: np.clientReadMode,
			serverWaitMode: np.serverWaitMode,
			clientWaitMode: np.clientWaitMode,
			maxInstances: np.maxInstances,
			outBufSize: np.outBufSize,
			inBufSize: np.inBufSize,
			defaultTimeout: np.defaultTimeout,
			state: np.state,
			serverHandle: np.serverHandle >>> 0,
			clientHandle: np.clientHandle === null ? null : np.clientHandle >>> 0,
			serverOpen: np.serverOpen,
			clientOpen: np.clientOpen,
			serverToClient: reviveChannel(np.serverToClient),
			clientToServer: reviveChannel(np.clientToServer),
			maxCollectionCount: np.maxCollectionCount,
			collectDataTimeout: np.collectDataTimeout,
			userName: np.userName,
			pendingConnectOverlapped: restoredPending,
		};
		namedById.set(np.id, inst);
		const key = inst.name.toLowerCase();
		const list = pipes.namedPipes.get(key) ?? [];
		list.push(inst);
		pipes.namedPipes.set(key, list);
	}

	const anonById = new Map<number, AnonPipeInternal>();
	for (const ap of src.anonPipes) {
		const ring: RingBufferInternal = {
			buf: base64ToBytes(ap.ringBufBase64),
			head: ap.ringHead,
			tail: ap.ringTail,
			len: ap.ringLen,
		};
		Object.setPrototypeOf(ring, ByteRingBuffer.prototype);
		anonById.set(ap.id, {
			buffer: ring,
			bufSize: ap.bufSize,
			readOpen: ap.readOpen,
			writeOpen: ap.writeOpen,
		});
	}

	const mailslotById = new Map<number, MailslotInternal>();
	for (const ms of src.mailslots) {
		const inst: MailslotInternal = {
			name: ms.name,
			maxMessageSize: ms.maxMessageSize,
			readTimeout: ms.readTimeout,
			messages: ms.messagesBase64.map((m) => base64ToBytes(m)),
			serverOpen: ms.serverOpen,
		};
		mailslotById.set(ms.id, inst);
		pipes.mailslots.set(ms.name.toLowerCase(), inst);
	}

	for (const [h, rec] of src.handles) {
		if (rec.kind === 'named-server' || rec.kind === 'named-client') {
			const inst = namedById.get(rec.pipeId);
			if (inst) pipes.handles.set(h >>> 0, { kind: rec.kind, pipe: inst });
		} else if (rec.kind === 'anon-read' || rec.kind === 'anon-write') {
			const inst = anonById.get(rec.pipeId);
			if (inst) pipes.handles.set(h >>> 0, { kind: rec.kind, pipe: inst });
		} else if (rec.kind === 'mailslot-server' || rec.kind === 'mailslot-client') {
			const inst = mailslotById.get(rec.mailslotId);
			if (inst) pipes.handles.set(h >>> 0, { kind: rec.kind, mailslot: inst });
		} else if (rec.kind === 'device-volume') {
			pipes.handles.set(h >>> 0, { kind: 'device-volume', target: rec.target });
		} else {
			pipes.handles.set(h >>> 0, { kind: rec.kind });
		}
	}
}

export function isHle2SnapshotMagic(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 8) return false;
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== HLE2_SNAPSHOT_MAGIC.charCodeAt(i)) return false;
	}
	return true;
}

export function isHleSnapshotMagic(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 8) return false;
	if (isHle2SnapshotMagic(bytes)) return true;
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== HLE_SNAPSHOT_MAGIC.charCodeAt(i)) return false;
	}
	return true;
}

/**
 * Encode `mem.heapBlocks` entries into a compact, lossless HLE2 binary blob:
 * [u32 count][u32 stride=40][count * 10 u32 records][u32 keyOverrideCount][overrides...]
 */
export function encodeHeapBlocksBinary(entries: Array<[number, HleSnapshotHeapBlock]>): Uint8Array {
	const count = entries.length;
	const keyOverrides: Array<[number, number]> = [];
	for (let i = 0; i < count; i++) {
		const [k, blk] = entries[i];
		if ((k >>> 0) !== (blk.addr >>> 0)) {
			keyOverrides.push([i, k >>> 0]);
		}
	}
	const totalBytes = 8 + count * HLE2_HEAP_RECORD_STRIDE + 4 + keyOverrides.length * 8;
	const out = new Uint8Array(totalBytes);
	const u32 = new Uint32Array(out.buffer, out.byteOffset, totalBytes >>> 2);
	u32[0] = count >>> 0;
	u32[1] = HLE2_HEAP_RECORD_STRIDE;

	let w = 2;
	for (let i = 0; i < count; i++) {
		const blk = entries[i][1];
		let flags = blk.free ? HLE2_HEAP_FLAG_FREE : 0;
		if (blk.hasCanary !== undefined) {
			flags |= HLE2_HEAP_FLAG_HAS_CANARY_PRESENT;
			if (blk.hasCanary) flags |= HLE2_HEAP_FLAG_HAS_CANARY_VALUE;
		}
		if (blk.bucket !== undefined) {
			flags |= HLE2_HEAP_FLAG_BUCKET_PRESENT | ((blk.bucket & 0xff) << 16);
		}
		let rawAddr = 0;
		if (blk.rawAddr !== undefined) {
			flags |= HLE2_HEAP_FLAG_RAW_ADDR_PRESENT;
			rawAddr = blk.rawAddr >>> 0;
		}
		let rawSize = 0;
		if (blk.rawSize !== undefined) {
			flags |= HLE2_HEAP_FLAG_RAW_SIZE_PRESENT;
			rawSize = blk.rawSize >>> 0;
		}
		let reqSize = 0;
		if (blk.requestedSize !== undefined) {
			flags |= HLE2_HEAP_FLAG_REQ_SIZE_PRESENT;
			reqSize = blk.requestedSize >>> 0;
		}
		let allocSeq = 0;
		if (blk.allocSeq !== undefined) {
			flags |= HLE2_HEAP_FLAG_ALLOC_SEQ_PRESENT;
			allocSeq = blk.allocSeq >>> 0;
		}
		let freeCount = 0;
		if (blk.freeCount !== undefined) {
			flags |= HLE2_HEAP_FLAG_FREE_COUNT_PRESENT;
			freeCount = blk.freeCount >>> 0;
		}
		let lastTouchedSeq = 0;
		if (blk.lastTouchedSeq !== undefined) {
			flags |= HLE2_HEAP_FLAG_LAST_TOUCHED_PRESENT;
			lastTouchedSeq = blk.lastTouchedSeq >>> 0;
		}
		u32[w] = flags >>> 0;
		u32[w + 1] = blk.addr >>> 0;
		u32[w + 2] = blk.size >>> 0;
		u32[w + 3] = rawAddr;
		u32[w + 4] = rawSize;
		u32[w + 5] = reqSize;
		u32[w + 6] = allocSeq;
		u32[w + 7] = freeCount;
		u32[w + 8] = lastTouchedSeq;
		u32[w + 9] = 0;
		w += 10;
	}
	u32[w++] = keyOverrides.length >>> 0;
	for (let i = 0; i < keyOverrides.length; i++) {
		u32[w++] = keyOverrides[i][0] >>> 0;
		u32[w++] = keyOverrides[i][1] >>> 0;
	}
	return out;
}

function getAlignedHeapU32(blob: Uint8Array): { u32: Uint32Array; count: number; strideWords: number; overrideOffset: number } {
	if (blob.byteLength < 12) {
		throw new Error('Truncated HLE2 heapBlob header');
	}
	const aligned = (blob.byteOffset & 3) === 0 ? blob : blob.slice();
	const u32 = new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength >>> 2);
	const count = u32[0] >>> 0;
	const strideBytes = u32[1] >>> 0;
	if (strideBytes !== HLE2_HEAP_RECORD_STRIDE) {
		throw new Error(`Unsupported HLE2 heapBlob record stride ${strideBytes}`);
	}
	const strideWords = strideBytes >>> 2;
	const overrideOffset = 2 + count * strideWords;
	if (overrideOffset >= u32.length) {
		throw new Error('Truncated HLE2 heapBlob records');
	}
	const overrideCount = u32[overrideOffset] >>> 0;
	if (overrideOffset + 1 + overrideCount * 2 > u32.length) {
		throw new Error('Truncated HLE2 heapBlob key overrides');
	}
	return { u32, count, strideWords, overrideOffset };
}

/**
 * Decode an HLE2 binary `heapBlob` back into `[key, HleSnapshotHeapBlock]` tuples.
 */
export function decodeHeapBlocksBinary(blob: Uint8Array): Array<[number, HleSnapshotHeapBlock]> {
	const { u32, count, strideWords, overrideOffset } = getAlignedHeapU32(blob);
	const out = new Array<[number, HleSnapshotHeapBlock]>(count);
	let w = 2;
	for (let i = 0; i < count; i++) {
		const flags = u32[w] >>> 0;
		const addr = u32[w + 1] >>> 0;
		const size = u32[w + 2] >>> 0;
		const blk: HleSnapshotHeapBlock = {
			addr,
			size,
			free: (flags & HLE2_HEAP_FLAG_FREE) !== 0,
		};
		if ((flags & HLE2_HEAP_FLAG_BUCKET_PRESENT) !== 0) {
			blk.bucket = ((flags >>> 16) << 24) >> 24;
		}
		if ((flags & HLE2_HEAP_FLAG_RAW_ADDR_PRESENT) !== 0) {
			blk.rawAddr = u32[w + 3] >>> 0;
		}
		if ((flags & HLE2_HEAP_FLAG_RAW_SIZE_PRESENT) !== 0) {
			blk.rawSize = u32[w + 4] >>> 0;
		}
		if ((flags & HLE2_HEAP_FLAG_REQ_SIZE_PRESENT) !== 0) {
			blk.requestedSize = u32[w + 5] >>> 0;
		}
		if ((flags & HLE2_HEAP_FLAG_ALLOC_SEQ_PRESENT) !== 0) {
			blk.allocSeq = u32[w + 6] >>> 0;
		}
		if ((flags & HLE2_HEAP_FLAG_FREE_COUNT_PRESENT) !== 0) {
			blk.freeCount = u32[w + 7] >>> 0;
		}
		if ((flags & HLE2_HEAP_FLAG_LAST_TOUCHED_PRESENT) !== 0) {
			blk.lastTouchedSeq = u32[w + 8] >>> 0;
		}
		if ((flags & HLE2_HEAP_FLAG_HAS_CANARY_PRESENT) !== 0) {
			blk.hasCanary = (flags & HLE2_HEAP_FLAG_HAS_CANARY_VALUE) !== 0;
		}
		out[i] = [addr, blk];
		w += strideWords;
	}
	const overrideCount = u32[overrideOffset] >>> 0;
	let ow = overrideOffset + 1;
	for (let i = 0; i < overrideCount; i++) {
		const idx = u32[ow++] >>> 0;
		const key = u32[ow++] >>> 0;
		if (idx < count) out[idx][0] = key;
	}
	return out;
}

/**
 * Capture a complete, lossless HLE1 snapshot of a running X86HleKernel instance.
 */
export function saveX86HleSnapshot(
	kernel: X86HleKernel,
	options: SaveHleSnapshotOptions = {},
): HleSnapshot {
	const cpu = kernel.cpu;
	const mem = kernel.mem;
	const memInt = mem as unknown as GuestMemoryInternal;
	const win32Int = kernel.win32 as unknown as Win32Internal;
	const threadsInt = kernel.threads as unknown as ThreadManagerInternal;
	const importsInt = kernel.imports as unknown as ImportRegistryInternal;
	const pipesInt = kernel.win32.pipes as unknown as PipeManagerInternal;

	const tree = kernel.getWindowTreeSnapshot();
	const primary = selectPrimaryWin32Window(tree.windows);
	const visibleTopTitles = tree.windows
		.filter((w) => w.parentHwnd === 0 && w.visible && w.text.trim().length > 0)
		.map((w) => w.text.trim());
	const windowTitles =
		visibleTopTitles.length > 0
			? visibleTopTitles
			: tree.windows
					.filter((w) => w.parentHwnd === 0 && w.text.trim().length > 0)
					.map((w) => w.text.trim());
	const windowTitle = primary?.text?.trim() || windowTitles[0] || options.appId || 'app';
	const width = primary ? Math.max(1, primary.rect.right - primary.rect.left) : kernel.win32.screenWidth;
	const height = primary ? Math.max(1, primary.rect.bottom - primary.rect.top) : kernel.win32.screenHeight;

	// 1. Sparse non-zero 4 KiB GuestMemory pages (32-bit word scan for speed).
	const totalPages = Math.floor(mem.u8.byteLength / PAGE_SIZE);
	const wordsPerPage = PAGE_SIZE >>> 2;
	const pageIndices: number[] = [];
	for (let p = 0; p < totalPages; p++) {
		if (pageHasNonZeroWord(mem.u32, p * wordsPerPage, wordsPerPage)) {
			pageIndices.push(p);
		}
	}
	const pageBlob = new Uint8Array(pageIndices.length * PAGE_SIZE);
	for (let i = 0; i < pageIndices.length; i++) {
		const srcOff = pageIndices[i] * PAGE_SIZE;
		pageBlob.set(mem.u8.subarray(srcOff, srcOff + PAGE_SIZE), i * PAGE_SIZE);
	}

	// 2. Window surfaces and non-stock GDI bitmaps.
	const bitmapChunks: Uint8Array[] = [];
	const bitmaps: HleSnapshotBitmapRef[] = [];
	let bitmapCursor = 0;
	let surfaceCount = 0;

	const serializedWindows: Array<[number, Record<string, unknown>]> = [];
	for (const [hwnd, winObj] of win32Int.windows.entries()) {
		const surface = winObj.surface as Win32SurfaceLike | undefined;
		const surfaceBuf = getSurfaceBytes(surface);
		if (surface && surfaceBuf) {
			const raw = new Uint8Array(surfaceBuf.buffer, surfaceBuf.byteOffset, surfaceBuf.byteLength);
			bitmapChunks.push(raw);
			bitmaps.push({
				kind: 'window-surface',
				id: hwnd >>> 0,
				width: surface.width,
				height: surface.height,
				byteOffset: bitmapCursor,
				byteLength: raw.byteLength,
			});
			bitmapCursor += raw.byteLength;
			surfaceCount++;
		}
		serializedWindows.push([hwnd >>> 0, sanitizeForJson(winObj, new Set(['surface', 'framebuffer']))]);
	}

	const serializedGdiObjects: Array<[number, Record<string, unknown>]> = [];
	for (const [handle, gdiObj] of win32Int.gdi.objects.entries()) {
		if (gdiObj.stock === true) continue;
		const gdiSurface = gdiObj.surface as Win32SurfaceLike | undefined;
		const gdiBuf =
			getSurfaceBytes(gdiSurface) ??
			(gdiObj.pixels instanceof Uint8ClampedArray ? gdiObj.pixels : null);
		if (gdiObj.kind === 'bitmap' && gdiBuf) {
			const raw = new Uint8Array(gdiBuf.buffer, gdiBuf.byteOffset, gdiBuf.byteLength);
			const bmpW = gdiSurface?.width ?? Number(gdiObj.width ?? 0);
			const bmpH = gdiSurface?.height ?? Number(gdiObj.height ?? 0);
			bitmapChunks.push(raw);
			bitmaps.push({
				kind: 'gdi-bitmap',
				id: handle >>> 0,
				width: bmpW,
				height: bmpH,
				byteOffset: bitmapCursor,
				byteLength: raw.byteLength,
			});
			bitmapCursor += raw.byteLength;
			serializedGdiObjects.push([handle >>> 0, sanitizeForJson(gdiObj, new Set(['surface', 'pixels']))]);
		} else {
			serializedGdiObjects.push([handle >>> 0, sanitizeForJson(gdiObj)]);
		}
	}

	const serializedGdiDcs: Array<[number, Record<string, unknown>]> = [];
	for (const [dcHandle, dcObj] of win32Int.gdi.dcs.entries()) {
		serializedGdiDcs.push([dcHandle >>> 0, sanitizeForJson(dcObj)]);
	}

	const bitmapBlob = new Uint8Array(bitmapCursor);
	let writeOff = 0;
	for (const chunk of bitmapChunks) {
		bitmapBlob.set(chunk, writeOff);
		writeOff += chunk.byteLength;
	}

	// 3. Thread table (Win32ThreadManager) and per-TID suspended GUI thread contexts.
	const serializeCpuCtx = (ctx: CooperativeCpuContext): HleSnapshotCpuContext => ({
		regs: Array.from(ctx.regs),
		eip: ctx.eip >>> 0,
		eflags: ctx.eflags >>> 0,
		fsBase: ctx.fsBase >>> 0,
		xmmU32: Array.from(ctx.xmmU32),
		mxcsr: ctx.mxcsr >>> 0,
		mmU32: Array.from(ctx.mmU32),
		st: Array.from(ctx.st),
		fpuTop: ctx.fpuTop,
		fpuStatusWord: ctx.fpuStatusWord,
		fpuControlWord: ctx.fpuControlWord,
		fpuTagWord: ctx.fpuTagWord,
	});
	const exportedSuspended = kernel.exportSuspendedGuiThreads();
	const suspendedByTid = new Map<number, CooperativeCpuContext>();
	const suspendedGuiThreads: HleSnapshotSuspendedGuiThreadEntry[] = [];
	for (const entry of exportedSuspended) {
		suspendedByTid.set(entry.tid >>> 0, entry.ctx);
		suspendedGuiThreads.push({
			tid: entry.tid >>> 0,
			ctx: serializeCpuCtx(entry.ctx),
			waitingForMessage: entry.waitingForMessage,
		});
	}
	const threads: HleSnapshotThreadEntry[] = [];
	for (const t of threadsInt.threadsByHandle.values()) {
		const saved = t.savedContext ?? suspendedByTid.get(t.tid >>> 0);
		threads.push({
			handle: t.handle >>> 0,
			tid: t.tid >>> 0,
			tebAddr: t.tebAddr >>> 0,
			stackBase: t.stackBase >>> 0,
			stackLimit: t.stackLimit >>> 0,
			startAddr: t.startAddr >>> 0,
			param: t.param >>> 0,
			lastError: t.lastError >>> 0,
			tls: Array.from(t.tls.entries()).map(([k, v]) => [k >>> 0, v >>> 0]),
			exitCode: t.exitCode >>> 0,
			terminated: t.terminated,
			started: t.started,
			suspended: t.suspended,
			...(t.suspendCount !== undefined ? { suspendCount: t.suspendCount } : {}),
			futexSlot: t.futexSlot,
			workerBacked: t.workerBacked,
			...(t.running !== undefined ? { running: t.running } : {}),
			...(t.handleClosed !== undefined ? { handleClosed: t.handleClosed } : {}),
			...(t.contextInitialized !== undefined ? { contextInitialized: t.contextInitialized } : {}),
			...(saved ? { savedContext: serializeCpuCtx(saved) } : {}),
		});
	}

	const futexCount = Math.min(threadsInt.nextFutexSlot, kernel.threads.futex.length);
	const futexValues: number[] = [];
	for (let i = 0; i < futexCount; i++) {
		futexValues.push(kernel.threads.futex[i] | 0);
	}

	// 4. Import thunk table (HleImportRegistry).
	const importEntries = kernel.imports.list().map((e) => ({
		id: e.id,
		thunkAddr: e.thunkAddr >>> 0,
		dllName: e.dllName,
		funcName: e.funcName,
		ordinal: e.ordinal,
	}));

	const lastError = mem.isMapped(TEB_ADDR + 0x34, 4) ? mem.readU32(TEB_ADDR + 0x34) : 0;

	const header: HleSnapshotHeader = {
		version: HLE_SNAPSHOT_VERSION,
		appId: options.appId ?? 'app',
		...(options.stage ? { stage: options.stage } : {}),
		createdAt: new Date().toISOString(),
		windowTitle,
		windowTitles,
		width,
		height,
		hwndCount: tree.windows.length,
		surfaceCount,
		instructionsWarmed: options.instructionsWarmed ?? cpu.instructionCount,
		...(kernel.loadedImage
			? {
					loadedImage: {
						loadBase: kernel.loadedImage.loadBase >>> 0,
						sizeOfImage: kernel.loadedImage.sizeOfImage >>> 0,
						entryPoint: kernel.loadedImage.entryPoint >>> 0,
						stackTop: kernel.loadedImage.stackTop >>> 0,
						stackLimit: kernel.loadedImage.stackLimit >>> 0,
						relocationsApplied: kernel.loadedImage.relocationsApplied >>> 0,
						imageBase: kernel.loadedImage.info.imageBase.toString(),
						entryPointRva: kernel.loadedImage.info.entryPointRva >>> 0,
						isPe32Plus: Boolean(kernel.loadedImage.info.isPe32Plus),
						machine: kernel.loadedImage.info.machine >>> 0,
						machineName: kernel.loadedImage.info.machineName,
						subsystem: kernel.loadedImage.info.subsystem >>> 0,
						subsystemName: kernel.loadedImage.info.subsystemName,
						dllCharacteristics: kernel.loadedImage.info.dllCharacteristics >>> 0,
						sizeOfHeaders: kernel.loadedImage.info.sizeOfHeaders >>> 0,
						sectionAlignment: kernel.loadedImage.info.sectionAlignment >>> 0,
						fileAlignment: kernel.loadedImage.info.fileAlignment >>> 0,
						majorOsVersion: kernel.loadedImage.info.majorOsVersion >>> 0,
						minorOsVersion: kernel.loadedImage.info.minorOsVersion >>> 0,
						numberOfSections: kernel.loadedImage.info.numberOfSections >>> 0,
						timeDateStamp: kernel.loadedImage.info.timeDateStamp >>> 0,
						characteristics: kernel.loadedImage.info.characteristics >>> 0,
						eLfanew: kernel.loadedImage.info.eLfanew >>> 0,
					},
				}
			: {}),
		codec: options.codec ?? 'none',
		cpu: {
			regs: Array.from(cpu.regs),
			eip: cpu.eip >>> 0,
			eflags: cpu.eflags >>> 0,
			fsBase: cpu.fsBase >>> 0,
			segs: Array.from(cpu.segs),
			halted: cpu.halted,
			instructionCount: cpu.instructionCount,
			st: Array.from(cpu.st),
			fpuTop: cpu.fpuTop,
			fpuStatusWord: cpu.fpuStatusWord,
			fpuControlWord: cpu.fpuControlWord,
			fpuTagWord: cpu.fpuTagWord,
			mxcsr: cpu.mxcsr >>> 0,
			mmBytes: Array.from(cpu.mmU8),
			xmmBytes: Array.from(cpu.xmmU8),
		},
		mem: {
			byteLength: mem.u8.byteLength,
			stringCursor: memInt.stringCursor >>> 0,
			virtualCursor: memInt.virtualCursor >>> 0,
			imageCursor: memInt.imageCursor >>> 0,
			heapCursor: memInt.heapCursor >>> 0,
			heapLimit: memInt.heapLimit >>> 0,
			is64BitTeb: Boolean(memInt.is64BitTeb),
			virtualBlocks: Array.from(memInt.virtualBlocks.entries(), ([k, v]) => [k, serializeVirtualAllocBlock(v)]),
			...(mem.exportPageProtects().length > 0 ? { pageProtects: mem.exportPageProtects() } : {}),
			imageBlocks: Array.from(memInt.imageBlocks.entries(), ([k, v]) => [k, serializeVirtualAllocBlock(v)]),
			highMappings: memInt.highMappings.map((m) => ({ ...m })),
			heapBlocks: Array.from(memInt.heapBlocks.entries()),
			pageIndices,
		},
		threads: {
			pid: kernel.threads.pid,
			mainTid: kernel.threads.mainTid,
			currentTid: threadsInt.currentTid >>> 0,
			nextTid: threadsInt.nextTid >>> 0,
			nextHandle: threadsInt.nextHandle >>> 0,
			nextFutexSlot: threadsInt.nextFutexSlot,
			futexValues,
			threads,
			...(suspendedGuiThreads.length > 0 ? { suspendedGuiThreads } : {}),
			syncObjects: Array.from(threadsInt.syncObjects.entries()).map(([h, obj]) => [
				h >>> 0,
				sanitizeForJson(obj as unknown as Record<string, unknown>),
			]),
			namedEvents: Array.from(threadsInt.namedEvents.entries()),
			namedSemaphores: Array.from(threadsInt.namedSemaphores.entries()),
			namedMutexes: Array.from(threadsInt.namedMutexes.entries()),
		},
		imports: {
			nextId: importsInt.nextId,
			entries: importEntries,
		},
		win32: {
			currentDir: win32Int.currentDir,
			commandLineStr: win32Int.commandLineStr,
			mainModuleBase: win32Int.mainModuleBase >>> 0,
			mainModulePath: win32Int.mainModulePath,
			winNetIpToHost: kernel.win32.net.exportSyntheticDnsMap(),
			nextHwnd: win32Int.nextHwnd >>> 0,
			nextMenu: win32Int.nextMenu >>> 0,
			nextAccel: win32Int.nextAccel >>> 0,
			nextAtom: win32Int.nextAtom >>> 0,
			nextRegisteredMessage: win32Int.nextRegisteredMessage >>> 0,
			nextClipboardFormat: win32Int.nextClipboardFormat >>> 0,
			nextClassAtom: win32Int.nextClassAtom >>> 0,
			nextTlsIndex: win32Int.nextTlsIndex >>> 0,
			tlsSlots: Array.from(win32Int.tlsSlots.entries()),
			focusHwnd: win32Int.focusHwnd >>> 0,
			activeHwnd: win32Int.activeHwnd >>> 0,
			captureHwnd: win32Int.captureHwnd >>> 0,
			waitingForMessage: win32Int.waitingForMessage,
			windowTreeVersion: win32Int.windowTreeVersion,
			lastError,
			stdInHandle: win32Int.stdInHandle >>> 0,
			stdOutHandle: win32Int.stdOutHandle >>> 0,
			stdErrHandle: win32Int.stdErrHandle >>> 0,
			nextGuestFileHandle: win32Int.nextGuestFileHandle >>> 0,
			env: Array.from(kernel.win32.env.entries()),
			loadedModules: Array.from(kernel.win32.loadedModules.entries()),
			moduleNamesByHandle: Array.from(kernel.win32.moduleNamesByHandle.entries()),
			openProcessHandles: Array.from(win32Int.openProcessHandles.entries()),
			pidlPaths: Array.from(win32Int.pidlPaths.entries()),
			threadDescriptions: Array.from(win32Int.threadDescriptions.entries()),
			windowClasses: Array.from(win32Int.windowClasses.entries()).map(([k, v]) => [
				k,
				sanitizeForJson(v),
			]),
			windows: serializedWindows,
			windowProps: Array.from(win32Int.windowProps.entries()).map(([hwnd, propMap]) => [
				hwnd >>> 0,
				Array.from(propMap.entries()),
			]),
			menus: Array.from(win32Int.menus.entries()).map(([id, m]) => [id >>> 0, sanitizeForJson(m)]),
			timers: Array.from(win32Int.timers.entries()).map(([id, t]) => [id, sanitizeForJson(t)]),
			accelTables: Array.from(win32Int.accelTables.entries()),
			registeredMessages: Array.from(win32Int.registeredMessages.entries()),
			atoms: Array.from(win32Int.atomTable.entries()),
			classAtoms: Array.from(win32Int.classAtoms.entries()),
			messageQueue: win32Int.messageQueue.map((m) => ({ ...m })),
			notifiedActiveHwnd: win32Int.notifiedActiveHwnd >>> 0,
			gdi: {
				nextGdiHandle: win32Int.gdi.nextGdiHandle >>> 0,
				nextDcHandle: win32Int.gdi.nextDcHandle >>> 0,
				objects: serializedGdiObjects,
				dcs: serializedGdiDcs,
			},
			pipes: serializePipes(pipesInt),
			timerPool: serializeTimerPoolState(kernel.threads),
			...(win32Int.modernDlls
				? {
						mutexLocks: Array.from(win32Int.modernDlls.mutexLocks.entries()).map(([k, v]) => [k >>> 0, v | 0] as [number, number]),
						...(win32Int.modernDlls.mutexThreadLocks
							? {
									mutexThreadLocks: Array.from(win32Int.modernDlls.mutexThreadLocks.entries()).map(
										([mtx, perTid]) =>
											[
												mtx >>> 0,
												Array.from(perTid.entries()).map(([tid, d]) => [tid >>> 0, d | 0] as [number, number]),
											] as [number, Array<[number, number]>],
									),
								}
							: {}),
						...(win32Int.modernDlls.mutexTypes
							? {
									mutexTypes: Array.from(win32Int.modernDlls.mutexTypes.entries()).map(
										([mtx, ty]) => [mtx >>> 0, ty >>> 0] as [number, number],
									),
								}
							: {}),
						condVars: Array.from(win32Int.modernDlls.condVars.values()).map((k) => k >>> 0),
					}
				: {}),
			...(win32Int.libernt?.win3d ? { eglState: win32Int.libernt.win3d.exportEglState() } : {}),
			...(win32Int.graphics ? { wglState: win32Int.graphics.exportWglState() } : {}),
			windowTree: tree,
		},
		bitmaps,
	};

	return { header, pageBlob, bitmapBlob };
}

/**
 * Serialize an HleSnapshot into an uncompressed HLE1 (default) or HLE2 binary container.
 * HLE2 moves `mem.heapBlocks` out of JSON into a compact binary section.
 */
export function encodeHleSnapshot(
	snapshot: HleSnapshot,
	options: { format?: 'HLE1' | 'HLE2' } = {},
): Uint8Array {
	const useHle2 = options.format === 'HLE2';
	const headerForWire = {
		...snapshot.header,
		version: useHle2 ? HLE2_SNAPSHOT_VERSION : HLE_SNAPSHOT_VERSION,
		mem: {
			...snapshot.header.mem,
			pageIndices: encodePageIndicesRle(snapshot.header.mem.pageIndices),
			...(useHle2 ? { heapBlocks: [] } : {}),
		},
	};
	const headerBytes = utf8Encoder.encode(JSON.stringify(headerForWire));
	const heapBlob = useHle2
		? (snapshot.heapBlob && snapshot.heapBlob.byteLength > 0
			? snapshot.heapBlob
			: encodeHeapBlocksBinary(snapshot.header.mem.heapBlocks))
		: null;
	const totalBytes =
		8 +
		4 + headerBytes.byteLength +
		(heapBlob ? 4 + heapBlob.byteLength : 0) +
		4 + snapshot.pageBlob.byteLength +
		4 + snapshot.bitmapBlob.byteLength;
	const out = new Uint8Array(totalBytes);
	const view = new DataView(out.buffer);
	const magic = useHle2 ? HLE2_SNAPSHOT_MAGIC : HLE_SNAPSHOT_MAGIC;
	let pos = 0;

	for (let i = 0; i < 8; i++) {
		out[pos++] = magic.charCodeAt(i);
	}
	view.setUint32(pos, headerBytes.byteLength, true);
	pos += 4;
	out.set(headerBytes, pos);
	pos += headerBytes.byteLength;

	if (heapBlob) {
		view.setUint32(pos, heapBlob.byteLength, true);
		pos += 4;
		out.set(heapBlob, pos);
		pos += heapBlob.byteLength;
	}

	view.setUint32(pos, snapshot.pageBlob.byteLength, true);
	pos += 4;
	out.set(snapshot.pageBlob, pos);
	pos += snapshot.pageBlob.byteLength;

	view.setUint32(pos, snapshot.bitmapBlob.byteLength, true);
	pos += 4;
	out.set(snapshot.bitmapBlob, pos);

	return out;
}

/**
 * Convenience wrapper: serialize an HleSnapshot as HLE2 (binary heapBlocks section).
 */
export function encodeHle2Snapshot(snapshot: HleSnapshot): Uint8Array {
	return encodeHleSnapshot(snapshot, { format: 'HLE2' });
}

/**
 * Decode an HLE1 or HLE2 binary container (optionally passing a decompress function for gzip/deflate/brotli).
 */
export function decodeHleSnapshot(
	rawOrCompressed: Uint8Array,
	options: { decompress?: (bytes: Uint8Array) => Uint8Array; decodeHeapBlocks?: boolean } = {},
): HleSnapshot {
	let data = rawOrCompressed;
	if (!isHleSnapshotMagic(data)) {
		if (!options.decompress) {
			throw new Error('Compressed HLE1 snapshot requires options.decompress');
		}
		data = options.decompress(rawOrCompressed);
	}
	if (!isHleSnapshotMagic(data) || data.byteLength < 20) {
		throw new Error('Invalid HLE1 snapshot magic header');
	}
	const isHle2 = isHle2SnapshotMagic(data);

	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let pos = 8;
	const headerLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + headerLen + 8 > data.byteLength) {
		throw new Error('Truncated HLE1 header');
	}
	const header = JSON.parse(utf8Decoder.decode(data.subarray(pos, pos + headerLen))) as HleSnapshotHeader;
	pos += headerLen;
	if (isHle2) {
		if (header.version !== HLE2_SNAPSHOT_VERSION && header.version !== HLE_SNAPSHOT_VERSION) {
			throw new Error(`Unsupported HLE2 snapshot version ${header.version}`);
		}
	} else if (header.version !== HLE_SNAPSHOT_VERSION) {
		throw new Error(`Unsupported HLE1 snapshot version ${header.version}`);
	}
	header.mem.pageIndices = decodePageIndicesRle(header.mem.pageIndices);

	let heapBlob: Uint8Array | undefined;
	if (isHle2) {
		const heapBlobLen = view.getUint32(pos, true);
		pos += 4;
		if (pos + heapBlobLen + 8 > data.byteLength) {
			throw new Error('Truncated HLE2 heap blob');
		}
		heapBlob = data.subarray(pos, pos + heapBlobLen);
		pos += heapBlobLen;
		if (options.decodeHeapBlocks !== false) {
			header.mem.heapBlocks = decodeHeapBlocksBinary(heapBlob);
		}
	}

	const pageBlobLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + pageBlobLen + 4 > data.byteLength) {
		throw new Error('Truncated HLE1 page blob');
	}
	const pageBlob = data.subarray(pos, pos + pageBlobLen);
	pos += pageBlobLen;

	const bitmapBlobLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + bitmapBlobLen > data.byteLength) {
		throw new Error('Truncated HLE1 bitmap blob');
	}
	const bitmapBlob = data.subarray(pos, pos + bitmapBlobLen);

	return heapBlob ? { header, pageBlob, bitmapBlob, heapBlob } : { header, pageBlob, bitmapBlob };
}

function readBytesFromChunks(chunks: Uint8Array[], startOff: number, byteLen: number): Uint8Array {
	if (byteLen <= 0) return new Uint8Array(0);
	let cursor = 0;
	for (let i = 0; i < chunks.length; i++) {
		const chunk = chunks[i];
		const end = cursor + chunk.byteLength;
		if (startOff >= cursor && startOff + byteLen <= end) {
			const rel = startOff - cursor;
			return chunk.subarray(rel, rel + byteLen);
		}
		cursor = end;
	}
	const out = new Uint8Array(byteLen);
	let dst = 0;
	let remaining = byteLen;
	let wantStart = startOff;
	cursor = 0;
	for (let i = 0; i < chunks.length && remaining > 0; i++) {
		const chunk = chunks[i];
		const end = cursor + chunk.byteLength;
		if (wantStart < end) {
			const rel = Math.max(0, wantStart - cursor);
			const take = Math.min(remaining, chunk.byteLength - rel);
			out.set(chunk.subarray(rel, rel + take), dst);
			dst += take;
			remaining -= take;
			wantStart += take;
		}
		cursor = end;
	}
	return out;
}

function decodeUtf8FromChunks(chunks: Uint8Array[], startOff: number, byteLen: number): string {
	if (byteLen <= 0) return '';
	let cursor = 0;
	for (let i = 0; i < chunks.length; i++) {
		const chunk = chunks[i];
		const end = cursor + chunk.byteLength;
		if (startOff >= cursor && startOff + byteLen <= end) {
			const rel = startOff - cursor;
			return utf8Decoder.decode(chunk.subarray(rel, rel + byteLen));
		}
		cursor = end;
	}
	const streamDecoder = new TextDecoder();
	let out = '';
	let remaining = byteLen;
	let wantStart = startOff;
	cursor = 0;
	for (let i = 0; i < chunks.length && remaining > 0; i++) {
		const chunk = chunks[i];
		const end = cursor + chunk.byteLength;
		if (wantStart < end) {
			const rel = Math.max(0, wantStart - cursor);
			const take = Math.min(remaining, chunk.byteLength - rel);
			remaining -= take;
			wantStart += take;
			out += streamDecoder.decode(chunk.subarray(rel, rel + take), { stream: remaining > 0 });
		}
		cursor = end;
	}
	out += streamDecoder.decode();
	return out;
}

function sliceChunksRange(chunks: Uint8Array[], startOff: number, byteLen: number): Uint8Array[] {
	const out: Uint8Array[] = [];
	if (byteLen <= 0) return out;
	let remaining = byteLen;
	let wantStart = startOff;
	let cursor = 0;
	for (let i = 0; i < chunks.length && remaining > 0; i++) {
		const chunk = chunks[i];
		const end = cursor + chunk.byteLength;
		if (wantStart < end) {
			const rel = Math.max(0, wantStart - cursor);
			const take = Math.min(remaining, chunk.byteLength - rel);
			out.push(chunk.subarray(rel, rel + take));
			remaining -= take;
			wantStart += take;
		}
		cursor = end;
	}
	return out;
}

function copyPageRangeFromChunks(
	pageChunks: Uint8Array[],
	chunkOffsets: number[],
	srcOff: number,
	dst: Uint8Array,
	dstOff: number,
	byteLen: number,
	hintIdx = -1,
): number {
	let idx: number;
	if (
		hintIdx >= 0 &&
		hintIdx < pageChunks.length &&
		srcOff >= chunkOffsets[hintIdx] &&
		srcOff < chunkOffsets[hintIdx] + pageChunks[hintIdx].byteLength
	) {
		idx = hintIdx;
	} else {
		let lo = 0;
		let hi = pageChunks.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >>> 1;
			if (chunkOffsets[mid] <= srcOff) lo = mid;
			else hi = mid - 1;
		}
		idx = lo;
	}
	let curSrc = srcOff;
	let curDst = dstOff;
	let remaining = byteLen;
	while (remaining > 0 && idx < pageChunks.length) {
		const chunk = pageChunks[idx];
		const rel = curSrc - chunkOffsets[idx];
		const take = Math.min(remaining, chunk.byteLength - rel);
		dst.set(chunk.subarray(rel, rel + take), curDst);
		curSrc += take;
		curDst += take;
		remaining -= take;
		if (rel + take >= chunk.byteLength) idx++;
	}
	return idx;
}

/**
 * Decode an uncompressed HLE1 binary container directly from an ordered array of
 * decompressed chunk buffers without allocating a contiguous 400+ MB combined buffer.
 * Keeps `pageChunks` as zero-copy subarrays into the input chunks so restore copies
 * directly into GuestMemory.
 */
export function decodeHleSnapshotFromChunks(chunks: Uint8Array[]): HleSnapshot {
	let totalLen = 0;
	for (let i = 0; i < chunks.length; i++) totalLen += chunks[i].byteLength;
	if (totalLen < 20) {
		throw new Error('Invalid HLE1 snapshot magic header');
	}
	const prefix = readBytesFromChunks(chunks, 0, 12);
	if (!isHleSnapshotMagic(prefix)) {
		throw new Error('Invalid HLE1 snapshot magic header');
	}
	const isHle2 = isHle2SnapshotMagic(prefix);
	const prefixView = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
	let pos = 8;
	const headerLen = prefixView.getUint32(pos, true);
	pos += 4;
	if (pos + headerLen + 8 > totalLen) {
		throw new Error('Truncated HLE1 header');
	}
	const headerJson = decodeUtf8FromChunks(chunks, pos, headerLen);
	const header = JSON.parse(headerJson) as HleSnapshotHeader;
	pos += headerLen;
	if (isHle2) {
		if (header.version !== HLE2_SNAPSHOT_VERSION && header.version !== HLE_SNAPSHOT_VERSION) {
			throw new Error(`Unsupported HLE2 snapshot version ${header.version}`);
		}
	} else if (header.version !== HLE_SNAPSHOT_VERSION) {
		throw new Error(`Unsupported HLE1 snapshot version ${header.version}`);
	}
	header.mem.pageIndices = decodePageIndicesRle(header.mem.pageIndices);

	let heapBlob: Uint8Array | undefined;
	if (isHle2) {
		const heapLenBytes = readBytesFromChunks(chunks, pos, 4);
		const heapBlobLen = new DataView(heapLenBytes.buffer, heapLenBytes.byteOffset, 4).getUint32(0, true);
		pos += 4;
		if (pos + heapBlobLen + 8 > totalLen) {
			throw new Error('Truncated HLE2 heap blob');
		}
		heapBlob = readBytesFromChunks(chunks, pos, heapBlobLen);
		pos += heapBlobLen;
	}

	const pageLenBytes = readBytesFromChunks(chunks, pos, 4);
	const pageBlobLen = new DataView(pageLenBytes.buffer, pageLenBytes.byteOffset, 4).getUint32(0, true);
	pos += 4;
	if (pos + pageBlobLen + 4 > totalLen) {
		throw new Error('Truncated HLE1 page blob');
	}
	const pageChunks = sliceChunksRange(chunks, pos, pageBlobLen);
	pos += pageBlobLen;

	const bitmapLenBytes = readBytesFromChunks(chunks, pos, 4);
	const bitmapBlobLen = new DataView(bitmapLenBytes.buffer, bitmapLenBytes.byteOffset, 4).getUint32(0, true);
	pos += 4;
	if (pos + bitmapBlobLen > totalLen) {
		throw new Error('Truncated HLE1 bitmap blob');
	}
	const bitmapBlob = readBytesFromChunks(chunks, pos, bitmapBlobLen);

	const pageBlob = pageChunks.length === 1 ? pageChunks[0] : new Uint8Array(0);
	return heapBlob
		? { header, pageBlob, bitmapBlob, heapBlob, pageChunks }
		: { header, pageBlob, bitmapBlob, pageChunks };
}

/**
 * Convenience helper: save and encode (with optional compression callback) to bytes.
 */
export function saveX86HleSnapshotBytes(
	kernel: X86HleKernel,
	options: SaveHleSnapshotOptions = {},
): Uint8Array {
	const snap = saveX86HleSnapshot(kernel, options);
	const raw = encodeHleSnapshot(snap);
	return options.compress ? options.compress(raw) : raw;
}

const DEFAULT_RESTORE_SLICE_BUDGET_MS = 8;
const MAX_PAGE_RUN_SLICE_PAGES = 1024; // 4 MiB per sub-step before checking time budget
const HEAP_BLOCK_SLICE_STRIDE = 16_384;

function defaultYieldToMain(): Promise<void> {
	const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
	if (sched && typeof sched.yield === 'function') {
		return sched.yield();
	}
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function prepareGuestMemoryForRestore(
	kernel: X86HleKernel,
	header: HleSnapshotHeader,
): void {
	const mem = kernel.mem;
	const memInt = mem as unknown as GuestMemoryInternal;
	const prevByteLength = mem.u8.byteLength;
	// A freshly constructed X86HleKernel has WebAssembly.Memory pages guaranteed zero
	// by spec except for low init pages (KUSER_SHARED_DATA, TEB, PEB, initial stringCursor).
	// Zeroing only that low range avoids faulting hundreds of megabytes of unused zero pages.
	const isFreshGuestMemory =
		kernel.cpu.instructionCount === 0 &&
		!kernel.loadedImage &&
		(memInt.virtualBlocks.size === 0 ||
			(memInt.virtualBlocks.size === 1 && memInt.virtualBlocks.has(0))) &&
		memInt.imageBlocks.size === 0 &&
		memInt.heapBlocks.size === 0 &&
		memInt.highMappings.length === 0;

	if (isFreshGuestMemory) {
		const dirtyEnd = Math.min(prevByteLength, Math.max(0x10_0000, memInt.stringCursor >>> 0));
		if (dirtyEnd > 0) {
			mem.u8.fill(0, 0, dirtyEnd);
		}
		if (header.mem.byteLength > prevByteLength) {
			mem.ensureCapacity(header.mem.byteLength);
		}
	} else {
		// Zero only previously allocated capacity before growing; newly grown Wasm pages are already zero.
		mem.u8.fill(0, 0, prevByteLength);
		if (header.mem.byteLength > prevByteLength) {
			mem.ensureCapacity(header.mem.byteLength);
		}
	}
}

function restoreMemoryMetadata(
	kernel: X86HleKernel,
	header: HleSnapshotHeader,
): void {
	const memInt = kernel.mem as unknown as GuestMemoryInternal;
	memInt.stringCursor = header.mem.stringCursor >>> 0;
	memInt.virtualCursor = header.mem.virtualCursor >>> 0;
	memInt.imageCursor = header.mem.imageCursor >>> 0;
	memInt.heapCursor = header.mem.heapCursor >>> 0;
	memInt.heapLimit = header.mem.heapLimit >>> 0;
	memInt.is64BitTeb = header.mem.is64BitTeb;

	memInt.virtualBlocks.clear();
	for (const [k, v] of header.mem.virtualBlocks) {
		memInt.virtualBlocks.set(k, restoreVirtualAllocBlock(v));
	}
	kernel.mem.importPageProtects(header.mem.pageProtects);
	// Ensure page 0 (0x0000_0000..0x0000_0fff) stays mapped as non-executable RW data
	// even when restoring older snapshots that predated the page 0 block entry.
	const page0 = memInt.virtualBlocks.get(0);
	if (!page0 || (page0.protect & 0xf0) !== 0) {
		memInt.virtualBlocks.set(0, {
			base: 0,
			size: 0x1000,
			protect: 0x04 /* PAGE_READWRITE */,
			state: 0x1000 /* MEM_COMMIT */,
		});
	}
	memInt.imageBlocks.clear();
	for (const [k, v] of header.mem.imageBlocks) {
		memInt.imageBlocks.set(k, restoreVirtualAllocBlock(v));
	}
	memInt.highMappings.length = 0;
	for (const m of header.mem.highMappings) {
		memInt.highMappings.push({ ...m });
	}
	memInt.heapBlocks.clear();
	memInt.heapBlocksByRawAddr?.clear();
	for (const bucket of memInt.freeHeapBuckets) bucket.length = 0;
	memInt.freeLargeHeapBlocks.length = 0;
	memInt.freeLargeEndMap.clear();
}

function restoreHeapBlocksFromBinary(
	memInt: GuestMemoryInternal,
	u32: Uint32Array,
	strideWords: number,
	overrideMap: Map<number, number> | null,
	start: number,
	end: number,
	memU32?: Uint32Array,
	memLimit?: number,
): void {
	const QML_POOL_CHUNK_SIZE = 28688;
	const heapMap = memInt.heapBlocks;
	const heapByRaw = memInt.heapBlocksByRawAddr;
	const freeBuckets = memInt.freeHeapBuckets;
	const bucketCount = freeBuckets.length;
	const freeLarge = memInt.freeLargeHeapBlocks;
	const freeLargeEnd = memInt.freeLargeEndMap;
	const doHeal = memU32 !== undefined && memLimit !== undefined;
	let w = 2 + start * strideWords;
	for (let i = start; i < end; i++) {
		const flags = u32[w] >>> 0;
		const addr = u32[w + 1] >>> 0;
		const size = u32[w + 2] >>> 0;
		const free = (flags & HLE2_HEAP_FLAG_FREE) !== 0;
		const bucket = (flags & HLE2_HEAP_FLAG_BUCKET_PRESENT) !== 0
			? (((flags >>> 16) << 24) >> 24)
			: heapBucketForSize(size);
		let rawAddr = addr;
		let rawSize = size;
		let blk: HleSnapshotHeapBlock;
		if ((flags & (HLE2_HEAP_FLAG_RAW_ADDR_PRESENT | HLE2_HEAP_FLAG_RAW_SIZE_PRESENT | HLE2_HEAP_FLAG_REQ_SIZE_PRESENT | HLE2_HEAP_FLAG_ALLOC_SEQ_PRESENT | HLE2_HEAP_FLAG_FREE_COUNT_PRESENT | HLE2_HEAP_FLAG_LAST_TOUCHED_PRESENT | HLE2_HEAP_FLAG_HAS_CANARY_PRESENT)) === 0) {
			blk = { addr, size, bucket, free };
		} else {
			rawAddr = (flags & HLE2_HEAP_FLAG_RAW_ADDR_PRESENT) !== 0 ? u32[w + 3] >>> 0 : addr;
			rawSize = (flags & HLE2_HEAP_FLAG_RAW_SIZE_PRESENT) !== 0 ? u32[w + 4] >>> 0 : size;
			blk = {
				addr,
				size,
				bucket,
				free,
				rawAddr,
				rawSize,
				requestedSize: (flags & HLE2_HEAP_FLAG_REQ_SIZE_PRESENT) !== 0 ? u32[w + 5] >>> 0 : undefined,
				allocSeq: (flags & HLE2_HEAP_FLAG_ALLOC_SEQ_PRESENT) !== 0 ? u32[w + 6] >>> 0 : undefined,
				freeCount: (flags & HLE2_HEAP_FLAG_FREE_COUNT_PRESENT) !== 0 ? u32[w + 7] >>> 0 : undefined,
				lastTouchedSeq: (flags & HLE2_HEAP_FLAG_LAST_TOUCHED_PRESENT) !== 0 ? u32[w + 8] >>> 0 : undefined,
				hasCanary: (flags & HLE2_HEAP_FLAG_HAS_CANARY_PRESENT) !== 0 ? (flags & HLE2_HEAP_FLAG_HAS_CANARY_VALUE) !== 0 : undefined,
			};
		}
		const key = overrideMap !== null ? (overrideMap.get(i) ?? addr) : addr;
		heapMap.set(key, blk);
		if (heapByRaw !== undefined) heapByRaw.set(rawAddr, blk);
		if (free) {
			if (bucket >= 0 && bucket < bucketCount) {
				freeBuckets[bucket].push(blk);
			} else {
				freeLarge.push(blk);
				freeLargeEnd.set((rawAddr + rawSize) >>> 0, blk);
			}
		} else if (doHeal && size === QML_POOL_CHUNK_SIZE) {
			if ((key & 3) === 0 && key + 0x24 <= memLimit) {
				const wIdx = key >>> 2;
				if (memU32[wIdx] === 0xffffffff && memU32[wIdx + 1] === 0xffffffff) {
					const slot0Pool = memU32[wIdx + 8];
					if (slot0Pool >= 0x00100000 && slot0Pool + 0x10 <= memLimit) {
						memU32[wIdx] = 0;
						memU32[wIdx + 1] = 0;
					}
				}
			}
		}
		w += strideWords;
	}
}

function buildHeapOverrideMap(u32: Uint32Array, overrideOffset: number): Map<number, number> | null {
	const overrideCount = u32[overrideOffset] >>> 0;
	if (overrideCount === 0) return null;
	const map = new Map<number, number>();
	let ow = overrideOffset + 1;
	for (let i = 0; i < overrideCount; i++) {
		const idx = u32[ow++] >>> 0;
		const key = u32[ow++] >>> 0;
		map.set(idx, key);
	}
	return map;
}

function restoreHeapBlockSlice(
	memInt: GuestMemoryInternal,
	heapBlocks: HleSnapshotMemState['heapBlocks'],
	start: number,
	end: number,
	memU32?: Uint32Array,
	memLimit?: number,
): void {
	const QML_POOL_CHUNK_SIZE = 28688;
	const heapMap = memInt.heapBlocks;
	const heapByRaw = memInt.heapBlocksByRawAddr;
	const freeBuckets = memInt.freeHeapBuckets;
	const bucketCount = freeBuckets.length;
	const freeLarge = memInt.freeLargeHeapBlocks;
	const freeLargeEnd = memInt.freeLargeEndMap;
	const doHeal = memU32 !== undefined && memLimit !== undefined;
	for (let i = start; i < end; i++) {
		const entry = heapBlocks[i];
		const k = entry[0];
		const v = entry[1];
		const bucket = typeof v.bucket === 'number' ? v.bucket : heapBucketForSize(v.size);
		v.bucket = bucket;
		heapMap.set(k, v);
		const rawAddr = ((v as { rawAddr?: number }).rawAddr ?? v.addr) >>> 0;
		const rawSize = ((v as { rawSize?: number }).rawSize ?? v.size) >>> 0;
		if (heapByRaw !== undefined) heapByRaw.set(rawAddr, v);
		if (v.free) {
			if (bucket >= 0 && bucket < bucketCount) {
				freeBuckets[bucket].push(v);
			} else {
				freeLarge.push(v);
				freeLargeEnd.set((rawAddr + rawSize) >>> 0, v);
			}
		} else if (doHeal && v.size === QML_POOL_CHUNK_SIZE) {
			// Repair Qt5Qml 28,688-byte (0x7008) pool chunks whose (prev, rem) header was
			// overwritten with 0xffffffff by pre-fix qt_memfill32_sse2 64-byte overruns.
			const addr = k >>> 0;
			if ((addr & 3) === 0 && addr + 0x24 <= memLimit) {
				const wIdx = addr >>> 2;
				if (memU32[wIdx] === 0xffffffff && memU32[wIdx + 1] === 0xffffffff) {
					const slot0Pool = memU32[wIdx + 8];
					if (slot0Pool >= 0x00100000 && slot0Pool + 0x10 <= memLimit) {
						memU32[wIdx] = 0;
						memU32[wIdx + 1] = 0;
					}
				}
			}
		}
	}
}

function restorePostMemoryState(
	kernel: X86HleKernel,
	header: HleSnapshotHeader,
	bitmapBlob: Uint8Array,
	options: RestoreHleSnapshotOptions,
	preRecoveredOverlapped?: Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }>,
): void {
	const mem = kernel.mem;
	const cpu = kernel.cpu;
	const win32Int = kernel.win32 as unknown as Win32Internal;
	const threadsInt = kernel.threads as unknown as ThreadManagerInternal;
	const importsInt = kernel.imports as unknown as ImportRegistryInternal;
	const pipesInt = kernel.win32.pipes as unknown as PipeManagerInternal;

	mem.notifyCodeWrite(0, mem.u8.byteLength);

	// 2. Restore CPU state.
	for (let i = 0; i < 8 && i < header.cpu.regs.length; i++) {
		cpu.regs[i] = header.cpu.regs[i] >>> 0;
	}
	cpu.eip = header.cpu.eip >>> 0;
	cpu.eflags = header.cpu.eflags >>> 0;
	cpu.fsBase = header.cpu.fsBase >>> 0;
	for (let i = 0; i < 6 && i < header.cpu.segs.length; i++) {
		cpu.segs[i] = header.cpu.segs[i] & 0xffff;
	}
	cpu.halted = header.cpu.halted;
	cpu.instructionCount = header.cpu.instructionCount;
	for (let i = 0; i < 8 && i < header.cpu.st.length; i++) {
		cpu.st[i] = header.cpu.st[i];
	}
	cpu.fpuTop = header.cpu.fpuTop;
	cpu.fpuStatusWord = header.cpu.fpuStatusWord;
	cpu.fpuControlWord = header.cpu.fpuControlWord;
	cpu.fpuTagWord = header.cpu.fpuTagWord;
	cpu.mxcsr = header.cpu.mxcsr >>> 0;
	if (header.cpu.mmBytes.length === cpu.mmU8.length) {
		cpu.mmU8.set(header.cpu.mmBytes);
	}
	if (header.cpu.xmmBytes.length === cpu.xmmU8.length) {
		cpu.xmmU8.set(header.cpu.xmmBytes);
	}

	// 3. Restore ImportTable thunk map.
	importsInt.byKey.clear();
	importsInt.entries.length = 0;
	importsInt.nextId = header.imports.nextId;
	for (const entry of header.imports.entries) {
		const copy: HleThunkEntry = {
			id: entry.id,
			thunkAddr: entry.thunkAddr >>> 0,
			dllName: entry.dllName.toLowerCase(),
			funcName: entry.funcName,
			ordinal: entry.ordinal,
		};
		const key = copy.ordinal !== null ? `${copy.dllName}!#${copy.ordinal}` : `${copy.dllName}!${copy.funcName}`;
		importsInt.byKey.set(key, copy);
		importsInt.entries[copy.id] = copy;
	}

	// 4. Restore Win32ThreadManager thread and sync tables.
	threadsInt.currentTid = header.threads.currentTid >>> 0;
	threadsInt.nextTid = header.threads.nextTid >>> 0;
	threadsInt.nextHandle = header.threads.nextHandle >>> 0;
	threadsInt.nextFutexSlot = header.threads.nextFutexSlot;
	for (let i = 0; i < header.threads.futexValues.length && i < kernel.threads.futex.length; i++) {
		kernel.threads.futex[i] = header.threads.futexValues[i] | 0;
	}
	const deserializeCpuCtx = (raw: HleSnapshotCpuContext): CooperativeCpuContext => ({
		regs: new Uint32Array(raw.regs),
		eip: raw.eip >>> 0,
		eflags: raw.eflags >>> 0,
		fsBase: raw.fsBase >>> 0,
		xmmU32: new Uint32Array(raw.xmmU32),
		mxcsr: raw.mxcsr >>> 0,
		mmU32: new Uint32Array(raw.mmU32),
		st: new Float64Array(raw.st),
		fpuTop: raw.fpuTop,
		fpuStatusWord: raw.fpuStatusWord,
		fpuControlWord: raw.fpuControlWord,
		fpuTagWord: raw.fpuTagWord,
	});
	threadsInt.threadsByHandle.clear();
	threadsInt.threadsByTid.clear();
	for (const t of header.threads.threads) {
		const savedContext: CooperativeCpuContext | undefined = t.savedContext
			? deserializeCpuCtx(t.savedContext)
			: undefined;
		const contextInitialized =
			t.contextInitialized !== undefined
				? t.contextInitialized
				: savedContext !== undefined
					? true
					: undefined;
		const managed: ManagedThread = {
			handle: t.handle >>> 0,
			tid: t.tid >>> 0,
			tebAddr: t.tebAddr >>> 0,
			stackBase: t.stackBase >>> 0,
			stackLimit: t.stackLimit >>> 0,
			startAddr: t.startAddr >>> 0,
			param: t.param >>> 0,
			lastError: t.lastError >>> 0,
			tls: new Map(t.tls),
			exitCode: t.exitCode >>> 0,
			terminated: t.terminated,
			started: t.started,
			suspended: t.suspended,
			...(t.suspendCount !== undefined ? { suspendCount: t.suspendCount } : {}),
			futexSlot: t.futexSlot,
			workerBacked: t.workerBacked,
			...(t.running !== undefined ? { running: t.running } : {}),
			...(t.handleClosed !== undefined ? { handleClosed: t.handleClosed } : {}),
			...(contextInitialized !== undefined ? { contextInitialized } : {}),
			...(savedContext ? { savedContext } : {}),
		};
		threadsInt.threadsByHandle.set(managed.handle, managed);
		threadsInt.threadsByTid.set(managed.tid, managed);
		if (managed.stackLimit >= 0x0081_0000) {
			const guardBase = (managed.stackLimit - 0x10000) >>> 0;
			const guardBlk = (kernel.mem as unknown as GuestMemoryInternal).virtualBlocks.get(guardBase);
			if (guardBlk && guardBlk.base === guardBase && guardBlk.base + guardBlk.size > managed.stackLimit) {
				kernel.mem.addGuardRange(guardBase, 0x10000);
			}
		}
	}
	kernel.restoreSuspendedGuiThreads(
		(header.threads.suspendedGuiThreads ?? []).map((entry) => ({
			tid: entry.tid >>> 0,
			ctx: deserializeCpuCtx(entry.ctx),
			waitingForMessage: entry.waitingForMessage,
		})),
	);
	threadsInt.syncObjects.clear();
	// Deduplicate sync objects aliased via DuplicateHandle: both handles share
	// the same underlying ManagedSyncObject (matching canonical .handle + .futexSlot)
	// so ReleaseSemaphore/SetEvent on one handle is visible through the duplicate.
	const syncByKey = new Map<string, ManagedSyncObject>();
	for (const [h, obj] of header.threads.syncObjects) {
		const hydrated = hydrateFromJson(obj) as ManagedSyncObject;
		const canonicalHandle = typeof (hydrated as { handle?: unknown }).handle === 'number'
			? (hydrated as { handle: number }).handle >>> 0
			: h >>> 0;
		const futexSlot = typeof (hydrated as { futexSlot?: unknown }).futexSlot === 'number'
			? (hydrated as { futexSlot: number }).futexSlot
			: -1;
		const key = `${hydrated.kind}:${canonicalHandle}:${futexSlot}`;
		let shared = syncByKey.get(key);
		if (!shared) {
			if (hydrated.kind === 'event' && futexSlot >= 0 && futexSlot < kernel.threads.futex.length) {
				const rawSignaled = (hydrated as { signaled?: unknown }).signaled;
				if (typeof rawSignaled === 'boolean') {
					if (rawSignaled && kernel.threads.futex[futexSlot] !== 1) {
						kernel.threads.futex[futexSlot] = 1;
					}
				} else {
					(hydrated as { signaled: boolean }).signaled = kernel.threads.futex[futexSlot] === 1;
				}
			}
			shared = hydrated;
			syncByKey.set(key, shared);
		}
		threadsInt.syncObjects.set(h >>> 0, shared);
	}
	threadsInt.namedEvents.clear();
	for (const [k, v] of header.threads.namedEvents) {
		threadsInt.namedEvents.set(k, v >>> 0);
	}
	threadsInt.namedSemaphores.clear();
	for (const [k, v] of header.threads.namedSemaphores) {
		threadsInt.namedSemaphores.set(k, v >>> 0);
	}
	threadsInt.namedMutexes.clear();
	for (const [k, v] of header.threads.namedMutexes) {
		threadsInt.namedMutexes.set(k, v >>> 0);
	}

	// 5. Restore Win32HleSubsystem handles, UI, GDI, and pipes.
	const w = header.win32;
	win32Int.currentDir = w.currentDir;
	win32Int.commandLineStr = w.commandLineStr;
	win32Int.mainModuleBase = w.mainModuleBase >>> 0;
	win32Int.mainModulePath = w.mainModulePath;
	if (w.winNetIpToHost && w.winNetIpToHost.length > 0) {
		kernel.win32.net.importSyntheticDnsMap(w.winNetIpToHost);
	}
	if (w.mainModulePath) {
		const kernelCwdRef = kernel as unknown as {
			mountedCwdWin: string | null;
			mountedCwdPosix: string | null;
			modulePaths?: Map<number, string>;
		};
		const lastSlash = Math.max(w.mainModulePath.lastIndexOf('\\'), w.mainModulePath.lastIndexOf('/'));
		if (lastSlash > 0) {
			const dirWin = w.mainModulePath.slice(0, lastSlash);
			if (!kernelCwdRef.mountedCwdWin) {
				kernelCwdRef.mountedCwdWin = dirWin;
			}
			if (!kernelCwdRef.mountedCwdPosix) {
				kernelCwdRef.mountedCwdPosix = kernel.kernel.objectManager.windowsToPosix(dirWin);
			}
		}
		const mainBase = w.mainModuleBase >>> 0;
		if (mainBase !== 0) {
			kernelCwdRef.modulePaths?.set(mainBase, w.mainModulePath);
		}
	}
	win32Int.nextHwnd = w.nextHwnd >>> 0;
	win32Int.nextMenu = w.nextMenu >>> 0;
	win32Int.nextAccel = w.nextAccel >>> 0;
	win32Int.nextAtom = w.nextAtom >>> 0;
	win32Int.nextRegisteredMessage = w.nextRegisteredMessage >>> 0;
	win32Int.nextClipboardFormat = w.nextClipboardFormat >>> 0;
	win32Int.nextClassAtom = w.nextClassAtom >>> 0;
	win32Int.nextTlsIndex = w.nextTlsIndex >>> 0;
	win32Int.focusHwnd = w.focusHwnd >>> 0;
	win32Int.activeHwnd = w.activeHwnd >>> 0;
	win32Int.captureHwnd = w.captureHwnd >>> 0;
	win32Int.waitingForMessage = w.waitingForMessage;
	win32Int.windowTreeVersion = w.windowTreeVersion + 1;
	win32Int.stdInHandle = w.stdInHandle >>> 0;
	win32Int.stdOutHandle = w.stdOutHandle >>> 0;
	win32Int.stdErrHandle = w.stdErrHandle >>> 0;
	win32Int.nextGuestFileHandle = w.nextGuestFileHandle >>> 0;

	if (mem.isMapped(TEB_ADDR + 0x34, 4)) {
		mem.writeU32(TEB_ADDR + 0x34, w.lastError >>> 0);
	}

	kernel.win32.env.clear();
	for (const [k, v] of w.env) kernel.win32.env.set(k, v);
	kernel.win32.loadedModules.clear();
	for (const [k, v] of w.loadedModules) kernel.win32.loadedModules.set(k, v >>> 0);
	kernel.win32.moduleNamesByHandle.clear();
	for (const [k, v] of w.moduleNamesByHandle) kernel.win32.moduleNamesByHandle.set(k >>> 0, v);

	// Re-register already-mapped real PE DLLs (Qt5Core, Qt5Qml, Qt5Quick, etc.)
	// into kernel.moduleLoader from guest RAM so dynamically loaded plugins
	// (such as QtQuick.Layouts after login) resolve real exports instead of
	// falling back to synthetic HLE thunks.
	for (const [modName, rawBase] of kernel.win32.loadedModules.entries()) {
		const base = rawBase >>> 0;
		if (base < 0x10000 || base + 0x1000 > mem.byteLength) continue;
		if (mem.readU16(base) !== 0x5a4d) continue; // 'MZ'
		if (kernel.moduleLoader.getModule(base)) continue;
		try {
			const headerSlice = mem.u8.subarray(base, Math.min(mem.byteLength, base + 0x2000));
			const info = parsePeImage(headerSlice);
			kernel.moduleLoader.registerExistingModule(modName, {
				loadBase: base,
				sizeOfImage: info.sizeOfImage,
				entryPoint: (base + info.entryPointRva) >>> 0,
				stackTop: 0,
				stackLimit: 0,
				relocationsApplied: 0,
				resolvedImports: [],
				info,
			});
		} catch {
			// Pseudo-modules or non-standard headers are handled by HLE.
		}
	}

	if (!kernel.loadedImage) {
		const meta = header.loadedImage;
		const loadBase = (meta?.loadBase ?? w.mainModuleBase) >>> 0;
		const sizeOfImage = (meta?.sizeOfImage ?? 0) >>> 0;
		const entryPoint = (meta?.entryPoint ?? header.cpu.eip) >>> 0;
		const mainThread = header.threads.threads.find((t) => t.tid === header.threads.mainTid);
		kernel.loadedImage = {
			loadBase,
			sizeOfImage,
			entryPoint,
			stackTop: (meta?.stackTop ?? mainThread?.stackBase ?? 0) >>> 0,
			stackLimit: (meta?.stackLimit ?? mainThread?.stackLimit ?? 0) >>> 0,
			relocationsApplied: meta?.relocationsApplied ?? 0,
			resolvedImports: [],
			info: {
				eLfanew: meta?.eLfanew ?? 0,
				machine: meta?.machine ?? 0x014c,
				machineName: meta?.machineName ?? 'i386',
				numberOfSections: meta?.numberOfSections ?? 0,
				timeDateStamp: meta?.timeDateStamp ?? 0,
				characteristics: meta?.characteristics ?? 0,
				isDll: false,
				isExecutable: true,
				isPe32Plus: meta?.isPe32Plus ?? false,
				entryPointRva: meta?.entryPointRva ?? Math.max(0, entryPoint - loadBase),
				imageBase: BigInt(meta?.imageBase ?? loadBase),
				sectionAlignment: meta?.sectionAlignment ?? 0x1000,
				fileAlignment: meta?.fileAlignment ?? 0x200,
				majorOsVersion: meta?.majorOsVersion ?? 6,
				minorOsVersion: meta?.minorOsVersion ?? 1,
				sizeOfImage,
				sizeOfHeaders: meta?.sizeOfHeaders ?? 0x400,
				subsystem: meta?.subsystem ?? 2,
				subsystemName: meta?.subsystemName ?? 'Windows GUI',
				dllCharacteristics: meta?.dllCharacteristics ?? 0,
				dataDirectories: [],
				sections: [],
				imports: [],
			},
		};
	}

	win32Int.openProcessHandles.clear();
	for (const [k, v] of w.openProcessHandles) win32Int.openProcessHandles.set(k >>> 0, v >>> 0);
	win32Int.pidlPaths.clear();
	for (const [k, v] of w.pidlPaths) win32Int.pidlPaths.set(k >>> 0, v);
	win32Int.threadDescriptions.clear();
	for (const [k, v] of w.threadDescriptions) win32Int.threadDescriptions.set(k >>> 0, v);

	win32Int.tlsSlots.clear();
	for (const [k, v] of w.tlsSlots) win32Int.tlsSlots.set(k >>> 0, v >>> 0);

	win32Int.windowClasses.clear();
	for (const [k, v] of w.windowClasses) {
		win32Int.windowClasses.set(k, hydrateFromJson(v) as Record<string, unknown>);
	}

	const surfaceRefs = new Map<number, HleSnapshotBitmapRef>();
	const gdiBitmapRefs = new Map<number, HleSnapshotBitmapRef>();
	for (const ref of header.bitmaps) {
		if (ref.kind === 'window-surface') surfaceRefs.set(ref.id, ref);
		else if (ref.kind === 'gdi-bitmap') gdiBitmapRefs.set(ref.id, ref);
	}

	win32Int.windows.clear();
	for (const [hwnd, rawWin] of w.windows) {
		const winObj = hydrateFromJson(rawWin) as Record<string, unknown>;
		const ref = surfaceRefs.get(hwnd);
		if (ref && ref.byteOffset + ref.byteLength <= bitmapBlob.byteLength) {
			const rgba = new Uint8ClampedArray(ref.byteLength);
			rgba.set(bitmapBlob.subarray(ref.byteOffset, ref.byteOffset + ref.byteLength));
			const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >>> 2);
			winObj.surface = {
				width: ref.width,
				height: ref.height,
				rgba,
				u32,
				dirty: true,
			};
			winObj.framebuffer = rgba;
		}
		win32Int.windows.set(hwnd >>> 0, winObj);
	}

	win32Int.windowProps.clear();
	for (const [hwnd, entries] of w.windowProps) {
		win32Int.windowProps.set(hwnd >>> 0, new Map(entries));
	}
	win32Int.menus.clear();
	for (const [id, m] of w.menus) {
		win32Int.menus.set(id >>> 0, hydrateFromJson(m) as Record<string, unknown>);
	}
	win32Int.timers.clear();
	for (const [id, t] of w.timers) {
		win32Int.timers.set(id, hydrateFromJson(t) as Record<string, unknown>);
	}
	win32Int.accelTables.clear();
	for (const [id, tbl] of w.accelTables) {
		win32Int.accelTables.set(id >>> 0, tbl.map((a) => ({ ...a })));
	}
	win32Int.registeredMessages.clear();
	for (const [name, msgId] of w.registeredMessages) {
		win32Int.registeredMessages.set(name, msgId);
	}
	win32Int.atomTable.clear();
	win32Int.atomByName.clear();
	for (const [atom, name] of w.atoms) {
		win32Int.atomTable.set(atom, name);
		win32Int.atomByName.set(name.toLowerCase(), atom);
	}
	win32Int.classAtoms.clear();
	win32Int.classNameToAtom.clear();
	for (const [atom, name] of w.classAtoms) {
		win32Int.classAtoms.set(atom, name);
		win32Int.classNameToAtom.set(name.toLowerCase(), atom);
	}

	win32Int.messageQueue.length = 0;
	for (const msg of w.messageQueue) {
		win32Int.messageQueue.push({ ...msg });
	}
	win32Int.notifiedActiveHwnd = w.notifiedActiveHwnd >>> 0;

	// Restore non-stock GDI objects and DCs.
	for (const [handle, existing] of Array.from(win32Int.gdi.objects.entries())) {
		if (existing.stock !== true) {
			win32Int.gdi.objects.delete(handle);
		}
	}
	win32Int.gdi.nextGdiHandle = w.gdi.nextGdiHandle >>> 0;
	win32Int.gdi.nextDcHandle = w.gdi.nextDcHandle >>> 0;
	for (const [handle, rawObj] of w.gdi.objects) {
		const obj = hydrateFromJson(rawObj) as Record<string, unknown>;
		const ref = gdiBitmapRefs.get(handle);
		if (ref && ref.byteOffset + ref.byteLength <= bitmapBlob.byteLength) {
			const rgba = new Uint8ClampedArray(ref.byteLength);
			rgba.set(bitmapBlob.subarray(ref.byteOffset, ref.byteOffset + ref.byteLength));
			const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >>> 2);
			obj.surface = {
				width: ref.width,
				height: ref.height,
				rgba,
				u32,
				dirty: false,
			};
		}
		win32Int.gdi.objects.set(handle >>> 0, obj);
	}
	win32Int.gdi.dcs.clear();
	for (const [dcHandle, rawDc] of w.gdi.dcs) {
		win32Int.gdi.dcs.set(dcHandle >>> 0, hydrateFromJson(rawDc) as Record<string, unknown>);
	}
	for (const [hwnd, winObj] of win32Int.windows.entries()) {
		if (winObj.surface) win32Int.gdi.rebindWindowSurface(hwnd, winObj.surface);
	}

	// Restore pipes (preserving any existing host-side pipeRequestHandlers).
	restorePipes(pipesInt, w.pipes, mem, threadsInt.syncObjects, header.mem.pageIndices, preRecoveredOverlapped);

	// Restore kernel32 timer-queue and RegisterWaitForSingleObject pool jobs.
	if (w.timerPool) {
		restoreTimerPoolState(kernel.threads, kernel.win32 as unknown as Parameters<typeof restoreTimerPoolState>[1], w.timerPool);
	} else {
		// Legacy snapshots saved before timerPool serialization: recover active
		// Qt5Core QWinEventNotifier RegisterWaitForSingleObject jobs from live
		// PoolWorker threads so overlapped pipe notifications wake QLocalServer.
		const poolWorkerEntry = importsInt.entries.find(
			(e) => e && e.dllName === 'vibe-k32.dll' && e.funcName === 'PoolWorker',
		);
		const qt5CoreBase = kernel.win32.loadedModules.get('qt5core.dll') ?? 0;
		if (poolWorkerEntry && qt5CoreBase !== 0) {
			// Scan Qt5Core.dll .text for QWinEventNotifier::registerWait:
			// 6a 08 6a ff 51 68 <callback> ff 71 30 8d 41 34 50 ff 15
			let waitCallback = 0;
			const scanStart = qt5CoreBase >>> 0;
			const scanEnd = Math.min(mem.byteLength - 20, scanStart + 0x500000);
			const u8 = mem.u8;
			for (let i = scanStart; i < scanEnd; i++) {
				if (
					u8[i] === 0x6a &&
					u8[i + 1] === 0x08 &&
					u8[i + 2] === 0x6a &&
					u8[i + 3] === 0xff &&
					u8[i + 4] === 0x51 &&
					u8[i + 5] === 0x68 &&
					u8[i + 10] === 0xff &&
					u8[i + 11] === 0x71 &&
					u8[i + 12] === 0x30 &&
					u8[i + 13] === 0x8d &&
					u8[i + 14] === 0x41 &&
					u8[i + 15] === 0x34 &&
					u8[i + 16] === 0x50 &&
					u8[i + 17] === 0xff &&
					u8[i + 18] === 0x15
				) {
					waitCallback = mem.readU32(i + 6) >>> 0;
					break;
				}
			}
			if (waitCallback !== 0) {
				const recoveredJobs: SerializedTimerPoolState['jobs'] = [];
				let maxId = 0x7e20_0004;
				const u32 = mem.u32;
				const wordsPerPage = PAGE_SIZE >>> 2;
				for (const t of threadsInt.threadsByTid.values()) {
					if (t.terminated || t.startAddr !== poolWorkerEntry.thunkAddr) continue;
					const jobId = t.param >>> 0;
					if (jobId === 0) continue;
					if (jobId >= maxId) maxId = (jobId + 4) >>> 0;
					// Locate QWinEventNotifierPrivate where [ecx+0x30] = eventHandle and [ecx+0x34] = jobId.
					let found = false;
					for (let pi = 0; pi < header.mem.pageIndices.length && !found; pi++) {
						const baseWord = header.mem.pageIndices[pi] * wordsPerPage;
						const endWord = baseWord + wordsPerPage;
						for (let wi = baseWord + 1; wi < endWord; wi++) {
							if (u32[wi] !== jobId) continue;
							const evHandle = u32[wi - 1] >>> 0;
							const sync = threadsInt.syncObjects.get(evHandle);
							if (!sync || sync.kind !== 'event') continue;
							const ctxPtr = ((wi * 4) - 0x34) >>> 0;
							recoveredJobs.push([
								jobId,
								{
									id: jobId,
									kind: 'wait',
									callback: waitCallback,
									param: ctxPtr,
									flags: 0x8, // WT_EXECUTEONLYONCE
									queue: 0,
									due: null,
									period: 0,
									waitHandle: evHandle,
									timeout: 0xffff_ffff,
									deleted: false,
									running: false,
									worker: true,
									completionEvent: 0,
								},
							]);
							found = true;
							break;
						}
					}
				}
				if (recoveredJobs.length > 0) {
					restoreTimerPoolState(
						kernel.threads,
						kernel.win32 as unknown as Parameters<typeof restoreTimerPoolState>[1],
						{
							nextId: maxId,
							queues: [],
							completedWaits: [],
							timers: [],
							jobs: recoveredJobs,
						},
					);
				}
			}
		}
	}

	// Restore msvcp140 mutex lock counts, per-thread ownership, mutex types, and condition variable set so threads
	// resumed inside locked std::mutex critical sections do not trip _Mtx_current_owns or _Throw_Cpp_error(4).
	if (win32Int.modernDlls) {
		win32Int.modernDlls.mutexLocks.clear();
		if (Array.isArray(w.mutexLocks)) {
			for (const [mtx, depth] of w.mutexLocks) {
				win32Int.modernDlls.mutexLocks.set(mtx >>> 0, depth | 0);
			}
		}
		if (win32Int.modernDlls.mutexThreadLocks) {
			win32Int.modernDlls.mutexThreadLocks.clear();
			if (Array.isArray(w.mutexThreadLocks)) {
				for (const [mtx, entries] of w.mutexThreadLocks) {
					const perTid = new Map<number, number>();
					if (Array.isArray(entries)) {
						for (const [tid, depth] of entries) {
							perTid.set(tid >>> 0, depth | 0);
						}
					}
					win32Int.modernDlls.mutexThreadLocks.set(mtx >>> 0, perTid);
				}
			}
		}
		if (win32Int.modernDlls.mutexTypes) {
			win32Int.modernDlls.mutexTypes.clear();
			if (Array.isArray(w.mutexTypes)) {
				for (const [mtx, ty] of w.mutexTypes) {
					win32Int.modernDlls.mutexTypes.set(mtx >>> 0, ty >>> 0);
				}
			}
		}
		win32Int.modernDlls.condVars.clear();
		if (Array.isArray(w.condVars)) {
			for (const cond of w.condVars) {
				win32Int.modernDlls.condVars.add(cond >>> 0);
			}
		}
	}

	if (w.eglState && win32Int.libernt?.win3d) {
		win32Int.libernt.win3d.importEglState(w.eglState);
	}
	if (w.wglState && win32Int.graphics) {
		win32Int.graphics.importWglState(w.wglState);
	}

	if (options.queueActivation) {
		const active = win32Int.windows.get(win32Int.activeHwnd);
		if (active && active.visible === true && (Number(active.parentHwnd) || 0) === 0) {
			const hwnd = win32Int.activeHwnd >>> 0;
			const minimized = ((Number(active.style) >>> 0) & 0x2000_0000) !== 0 ? 0x1_0000 : 0;
			const queue = (h: number, message: number, wParam: number, lParam: number) =>
				win32Int.messageQueue.unshift({
					hwnd: h,
					message,
					wParam: wParam >>> 0,
					lParam: lParam >>> 0,
					time: 0,
					ptX: 0,
					ptY: 0,
				});
			if (win32Int.windows.has(win32Int.focusHwnd)) queue(win32Int.focusHwnd >>> 0, 0x0007, 0, 0);
			queue(hwnd, 0x0006, minimized | 1, 0);
			queue(hwnd, 0x0086, 1, 0);
			queue(hwnd, 0x001c, 1, 0);
			win32Int.notifiedActiveHwnd = hwnd;
		}
	}

	if (options.emitCallbacks !== false) {
		const restoredTree = kernel.getWindowTreeSnapshot();
		kernel.win32.callbacks.onWindowTreeUpdate?.(restoredTree);
		for (const [hwnd, winObj] of win32Int.windows.entries()) {
			const surface = winObj.surface as Win32SurfaceLike | undefined;
			const surfaceBuf = getSurfaceBytes(surface);
			if (surface && surfaceBuf) {
				const rgba =
					surfaceBuf instanceof Uint8ClampedArray ? surfaceBuf : new Uint8ClampedArray(surfaceBuf);
				kernel.win32.callbacks.onFramebufferUpdate?.(hwnd, surface.width, surface.height, rgba);
			}
		}
	}
}

/**
 * Restore a saved HleSnapshot or encoded HLE1 byte buffer into an X86HleKernel.
 */
export function restoreX86HleSnapshot(
	kernel: X86HleKernel,
	snapshotOrBytes: HleSnapshot | Uint8Array,
	options: RestoreHleSnapshotOptions = {},
): HleSnapshotHeader {
	const snapshot =
		snapshotOrBytes instanceof Uint8Array
			? decodeHleSnapshot(snapshotOrBytes, { decompress: options.decompress, decodeHeapBlocks: false })
			: snapshotOrBytes;
	const { header, pageBlob, bitmapBlob, pageChunks, heapBlob } = snapshot;

	const mem = kernel.mem;
	const memInt = mem as unknown as GuestMemoryInternal;

	prepareGuestMemoryForRestore(kernel, header);
	const pageIndices = header.mem.pageIndices;
	const pageCount = pageIndices.length;
	const u8 = mem.u8;
	const memLen = u8.byteLength;
	let blobLen = pageBlob.byteLength;
	let chunkOffsets: number[] | null = null;
	if (pageChunks && pageChunks.length > 0 && blobLen === 0) {
		chunkOffsets = new Array<number>(pageChunks.length);
		let off = 0;
		for (let c = 0; c < pageChunks.length; c++) {
			chunkOffsets[c] = off;
			off += pageChunks[c].byteLength;
		}
		blobLen = off;
	}
	let chunkHint = 0;
	for (let i = 0; i < pageCount; ) {
		const startIdx = pageIndices[i];
		let runLen = 1;
		while (i + runLen < pageCount && pageIndices[i + runLen] === startIdx + runLen) {
			runLen++;
		}
		const srcOff = i * PAGE_SIZE;
		const dstOff = startIdx * PAGE_SIZE;
		const byteLen = runLen * PAGE_SIZE;
		if (dstOff + byteLen <= memLen && srcOff + byteLen <= blobLen) {
			if (chunkOffsets && pageChunks) {
				chunkHint = copyPageRangeFromChunks(pageChunks, chunkOffsets, srcOff, u8, dstOff, byteLen, chunkHint);
			} else {
				u8.set(pageBlob.subarray(srcOff, srcOff + byteLen), dstOff);
			}
		} else {
			for (let j = 0; j < runLen; j++) {
				const pDst = (startIdx + j) * PAGE_SIZE;
				const pSrc = (i + j) * PAGE_SIZE;
				if (pDst + PAGE_SIZE <= memLen && pSrc + PAGE_SIZE <= blobLen) {
					if (chunkOffsets && pageChunks) {
						chunkHint = copyPageRangeFromChunks(pageChunks, chunkOffsets, pSrc, u8, pDst, PAGE_SIZE, chunkHint);
					} else {
						u8.set(pageBlob.subarray(pSrc, pSrc + PAGE_SIZE), pDst);
					}
				}
			}
		}
		i += runLen;
	}

	restoreMemoryMetadata(kernel, header);
	if (heapBlob && heapBlob.byteLength > 0) {
		const parsed = getAlignedHeapU32(heapBlob);
		const overrideMap = buildHeapOverrideMap(parsed.u32, parsed.overrideOffset);
		restoreHeapBlocksFromBinary(memInt, parsed.u32, parsed.strideWords, overrideMap, 0, parsed.count, mem.u32, mem.byteLength >>> 0);
	} else {
		restoreHeapBlockSlice(memInt, header.mem.heapBlocks, 0, header.mem.heapBlocks.length, mem.u32, mem.byteLength >>> 0);
	}
	memInt.rebuildLiveHeapGranules?.();
	restorePostMemoryState(kernel, header, bitmapBlob, options);

	return header;
}

/**
 * Time-sliced asynchronous variant of restoreX86HleSnapshot for browser main-thread
 * callers. Yields between page-copy and heap-table chunks so frame times stay under
 * budgetMs (default 8 ms) without blocking animation frames.
 */
export async function restoreX86HleSnapshotAsync(
	kernel: X86HleKernel,
	snapshotOrBytes: HleSnapshot | Uint8Array,
	options: RestoreHleSnapshotAsyncOptions = {},
): Promise<HleSnapshotHeader> {
	const budgetMs = Math.max(1, options.budgetMs ?? DEFAULT_RESTORE_SLICE_BUDGET_MS);
	const yieldToMain = options.yieldToMain ?? defaultYieldToMain;
	const signal = options.signal;
	const checkAbort = () => {
		if (signal?.aborted) {
			throw signal.reason ?? new DOMException('Aborted', 'AbortError');
		}
	};
	checkAbort();

	const snapshot =
		snapshotOrBytes instanceof Uint8Array
			? decodeHleSnapshot(snapshotOrBytes, { decompress: options.decompress, decodeHeapBlocks: false })
			: snapshotOrBytes;
	const { header, pageBlob, bitmapBlob, pageChunks, heapBlob } = snapshot;

	const mem = kernel.mem;
	const memInt = mem as unknown as GuestMemoryInternal;
	let sliceStart = performance.now();

	prepareGuestMemoryForRestore(kernel, header);
	const pageIndices = header.mem.pageIndices;
	const pageCount = pageIndices.length;
	const u8 = mem.u8;
	const memLen = u8.byteLength;
	let blobLen = pageBlob.byteLength;
	let chunkOffsets: number[] | null = null;
	if (pageChunks && pageChunks.length > 0 && blobLen === 0) {
		chunkOffsets = new Array<number>(pageChunks.length);
		let off = 0;
		for (let c = 0; c < pageChunks.length; c++) {
			chunkOffsets[c] = off;
			off += pageChunks[c].byteLength;
		}
		blobLen = off;
	}

	let chunkHint = 0;
	for (let i = 0; i < pageCount; ) {
		const startIdx = pageIndices[i];
		let runLen = 1;
		while (
			runLen < MAX_PAGE_RUN_SLICE_PAGES &&
			i + runLen < pageCount &&
			pageIndices[i + runLen] === startIdx + runLen
		) {
			runLen++;
		}
		const srcOff = i * PAGE_SIZE;
		const dstOff = startIdx * PAGE_SIZE;
		const byteLen = runLen * PAGE_SIZE;
		if (dstOff + byteLen <= memLen && srcOff + byteLen <= blobLen) {
			if (chunkOffsets && pageChunks) {
				chunkHint = copyPageRangeFromChunks(pageChunks, chunkOffsets, srcOff, u8, dstOff, byteLen, chunkHint);
			} else {
				u8.set(pageBlob.subarray(srcOff, srcOff + byteLen), dstOff);
			}
		} else {
			for (let j = 0; j < runLen; j++) {
				const pDst = (startIdx + j) * PAGE_SIZE;
				const pSrc = (i + j) * PAGE_SIZE;
				if (pDst + PAGE_SIZE <= memLen && pSrc + PAGE_SIZE <= blobLen) {
					if (chunkOffsets && pageChunks) {
						chunkHint = copyPageRangeFromChunks(pageChunks, chunkOffsets, pSrc, u8, pDst, PAGE_SIZE, chunkHint);
					} else {
						u8.set(pageBlob.subarray(pSrc, pSrc + PAGE_SIZE), pDst);
					}
				}
			}
		}
		i += runLen;
		if (i < pageCount && performance.now() - sliceStart >= budgetMs) {
			options.onProgress?.({ phase: 'pages', done: i, total: pageCount });
			await yieldToMain();
			checkAbort();
			sliceStart = performance.now();
		}
	}
	options.onProgress?.({ phase: 'pages', done: pageCount, total: pageCount });

	restoreMemoryMetadata(kernel, header);
	const memU32 = mem.u32;
	const memLimit = mem.byteLength >>> 0;
	if (heapBlob && heapBlob.byteLength > 0) {
		const parsed = getAlignedHeapU32(heapBlob);
		const overrideMap = buildHeapOverrideMap(parsed.u32, parsed.overrideOffset);
		const heapTotal = parsed.count;
		for (let i = 0; i < heapTotal; i += HEAP_BLOCK_SLICE_STRIDE) {
			const end = Math.min(heapTotal, i + HEAP_BLOCK_SLICE_STRIDE);
			restoreHeapBlocksFromBinary(memInt, parsed.u32, parsed.strideWords, overrideMap, i, end, memU32, memLimit);
			if (end < heapTotal && performance.now() - sliceStart >= budgetMs) {
				options.onProgress?.({ phase: 'heap', done: end, total: heapTotal });
				await yieldToMain();
				checkAbort();
				sliceStart = performance.now();
			}
		}
		options.onProgress?.({ phase: 'heap', done: heapTotal, total: heapTotal });
	} else {
		const heapBlocks = header.mem.heapBlocks;
		const heapTotal = heapBlocks.length;
		for (let i = 0; i < heapTotal; i += HEAP_BLOCK_SLICE_STRIDE) {
			const end = Math.min(heapTotal, i + HEAP_BLOCK_SLICE_STRIDE);
			restoreHeapBlockSlice(memInt, heapBlocks, i, end, memU32, memLimit);
			if (end < heapTotal && performance.now() - sliceStart >= budgetMs) {
				options.onProgress?.({ phase: 'heap', done: end, total: heapTotal });
				await yieldToMain();
				checkAbort();
				sliceStart = performance.now();
			}
		}
		options.onProgress?.({ phase: 'heap', done: heapTotal, total: heapTotal });
	}
	memInt.rebuildLiveHeapGranules?.();

	if (performance.now() - sliceStart >= budgetMs) {
		await yieldToMain();
		checkAbort();
		sliceStart = performance.now();
	}
	// Pre-recover pending overlapped ConnectNamedPipe structs in time-sliced chunks
	// before restorePostMemoryState so the 225 MiB guest page scan never blocks a frame.
	const pipeHandlesToRecover = collectPendingOverlappedPipeHandles(header.win32.pipes);
	let preRecoveredOverlapped:
		| Map<number, { overlappedPtr: number; eventHandle: number; mem: X86HleKernel['mem'] }>
		| undefined;
	if (pipeHandlesToRecover.length > 0) {
		const syncObjectsForRecovery = new Map<number, ManagedSyncObject>();
		for (const [h, obj] of header.threads.syncObjects) {
			syncObjectsForRecovery.set(h >>> 0, obj as unknown as ManagedSyncObject);
		}
		preRecoveredOverlapped = await recoverAllPendingConnectOverlappedAsync(
			mem,
			pageIndices,
			pipeHandlesToRecover,
			syncObjectsForRecovery,
			budgetMs,
			yieldToMain,
			checkAbort,
		);
		await yieldToMain();
		checkAbort();
	}
	options.onProgress?.({ phase: 'state', done: 0, total: 1 });
	restorePostMemoryState(kernel, header, bitmapBlob, options, preRecoveredOverlapped);
	options.onProgress?.({ phase: 'bitmaps', done: header.bitmaps.length, total: header.bitmaps.length });

	return header;
}

/**
 * Split a serialized (typically compressed) HLE1 snapshot into Cloudflare Pages-safe
 * chunks (< 25 MiB each, default 20 MiB).
 */
export function splitSnapshotChunks(
	bytes: Uint8Array,
	options: {
		maxChunkBytes?: number;
		baseName?: string;
		appId?: string;
		stage?: 'menu' | 'login' | 'running' | 'custom';
		codec?: HleCompressionCodec;
	} = {},
): { manifest: HleSnapshotManifest; chunks: Array<{ name: string; bytes: Uint8Array }> } {
	const chunkSize = options.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES;
	if (chunkSize <= 0 || chunkSize >= 25 * 1024 * 1024) {
		throw new Error(`Invalid chunk size ${chunkSize}; must be in (0, 25 MiB)`);
	}
	const baseName = options.baseName ?? 'snapshot.hle1';
	const chunks: Array<{ name: string; bytes: Uint8Array }> = [];
	const chunkMeta: HleSnapshotChunkMeta[] = [];
	let index = 0;
	for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
		const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
		const name = `${baseName}.part${String(index).padStart(3, '0')}`;
		chunks.push({ name, bytes: slice });
		chunkMeta.push({ name, byteLength: slice.byteLength });
		index++;
	}
	if (chunks.length === 0) {
		const name = `${baseName}.part000`;
		chunks.push({ name, bytes: new Uint8Array(0) });
		chunkMeta.push({ name, byteLength: 0 });
	}
	const manifest: HleSnapshotManifest = {
		format: 'HLE1',
		version: HLE_SNAPSHOT_VERSION,
		appId: options.appId ?? 'app',
		...(options.stage ? { stage: options.stage } : {}),
		codec: options.codec ?? 'none',
		totalBytes: bytes.byteLength,
		chunkSize,
		chunks: chunkMeta,
	};
	return { manifest, chunks };
}

/**
 * Concatenate ordered snapshot chunks back into a single Uint8Array.
 */
export function joinSnapshotChunks(chunks: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const c of chunks) total += c.byteLength;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const c of chunks) {
		out.set(c, offset);
		offset += c.byteLength;
	}
	return out;
}
