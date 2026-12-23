// Lossless X86HleKernel state snapshot serializer and deserializer (HLE1 format).
// Captures sparse non-zero 4 KiB GuestMemory pages + allocator state, full X86Cpu
// register state (GPR, x87 FPU, MMX, XMM, segments), Win32ThreadManager thread and
// sync tables, HleImportRegistry thunk map, and Win32HleSubsystem window, GDI,
// handle, and named-pipe state (including \\.\pipe\RBX_STUDIO_NS-<pid>).
// Supports Cloudflare Pages chunking (< 25 MiB per file) and pluggable gzip/deflate/brotli codecs.

import { PAGE_SIZE, TEB_ADDR, type VirtualAllocBlock } from './memory';
import type { X86HleKernel } from './runner';
import type { HleThunkEntry } from './peLoader';
import type { CooperativeCpuContext, ManagedSyncObject, ManagedThread } from './threading';
import {
	selectPrimaryWin32Window,
	type Win32WindowTreeSnapshot,
} from './win32Hle';

export const HLE_SNAPSHOT_MAGIC = 'HLE1\0\0\0\0';
export const HLE_SNAPSHOT_VERSION = 1;
export const DEFAULT_MAX_CHUNK_BYTES = 20 * 1024 * 1024; // 20 MiB (< 25 MiB Cloudflare Pages limit)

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
}

export interface HleSnapshotMemState {
	byteLength: number;
	stringCursor: number;
	virtualCursor: number;
	imageCursor: number;
	heapCursor: number;
	heapLimit: number;
	is64BitTeb: boolean;
	virtualBlocks: Array<[number, VirtualAllocBlock]>;
	imageBlocks: Array<[number, VirtualAllocBlock]>;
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
	savedContext?: HleSnapshotCpuContext;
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
		mutexLocks?: Array<[number, number]>;
		condVars?: number[];
		windowTree: Win32WindowTreeSnapshot;
	};
	bitmaps: HleSnapshotBitmapRef[];
	codec: HleCompressionCodec;
}

export interface HleSnapshot {
	header: HleSnapshotHeader;
	pageBlob: Uint8Array;
	bitmapBlob: Uint8Array;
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

export interface HleSnapshotChunkMeta {
	name: string;
	byteLength: number;
}

export interface HleSnapshotManifest {
	format: 'HLE1';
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
			out[key] = { __hleType: 'Uint32Array', data: Array.from(val) };
		} else if (val instanceof Uint8Array) {
			out[key] = { __hleType: 'Uint8Array', data: Array.from(val) };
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
	if (rec.__hleType === 'Uint32Array' && Array.isArray(rec.data)) {
		return new Uint32Array(rec.data as number[]);
	}
	if (rec.__hleType === 'Uint8Array' && Array.isArray(rec.data)) {
		return new Uint8Array(rec.data as number[]);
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
	freeHeapBuckets: HleSnapshotHeapBlock[][];
	freeLargeHeapBlocks: HleSnapshotHeapBlock[];
	freeLargeEndMap: Map<number, HleSnapshotHeapBlock>;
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
	pendingConnectOverlapped: unknown;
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
		condVars: Set<number>;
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

function restorePipes(pipes: PipeManagerInternal, src: HleSnapshotPipesState, protoSource: {
	sampleChannel?: PipeChannelInternal;
	sampleRing?: RingBufferInternal;
}): void {
	pipes.nextHandle = src.nextHandle >>> 0;
	pipes.lastError = src.lastError >>> 0;
	pipes.handles.clear();
	pipes.namedPipes.clear();
	pipes.mailslots.clear();

	const namedById = new Map<number, NamedPipeInternal>();
	const channelProto = protoSource.sampleChannel ? Object.getPrototypeOf(protoSource.sampleChannel) : null;
	const ringProto = protoSource.sampleRing ? Object.getPrototypeOf(protoSource.sampleRing) : null;

	const reviveChannel = (snap: HleSnapshotPipeChannel): PipeChannelInternal => {
		const ch = makeChannelFromSnapshot(snap);
		if (ringProto) Object.setPrototypeOf(ch.ring, ringProto);
		if (channelProto) Object.setPrototypeOf(ch, channelProto);
		return ch;
	};

	for (const np of src.namedPipes) {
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
			pendingConnectOverlapped: null,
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
		if (ringProto) Object.setPrototypeOf(ring, ringProto);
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

// Capture prototypes from a throwaway pipe instance so restored ByteRingBuffer
// and PipeChannel objects keep their real methods without editing winPipes.ts.
function capturePipePrototypes(pipes: PipeManagerInternal): {
	sampleChannel?: PipeChannelInternal;
	sampleRing?: RingBufferInternal;
} {
	for (const list of pipes.namedPipes.values()) {
		if (list.length > 0) {
			return { sampleChannel: list[0].serverToClient, sampleRing: list[0].serverToClient.ring };
		}
	}
	for (const rec of pipes.handles.values()) {
		if (rec.kind === 'named-server' || rec.kind === 'named-client') {
			return { sampleChannel: rec.pipe.serverToClient, sampleRing: rec.pipe.serverToClient.ring };
		}
		if (rec.kind === 'anon-read' || rec.kind === 'anon-write') {
			return { sampleRing: rec.pipe.buffer };
		}
	}
	return {};
}

export function isHleSnapshotMagic(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 8) return false;
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== HLE_SNAPSHOT_MAGIC.charCodeAt(i)) return false;
	}
	return true;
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

	// 3. Thread table (Win32ThreadManager).
	const threads: HleSnapshotThreadEntry[] = [];
	for (const t of threadsInt.threadsByHandle.values()) {
		const saved = t.savedContext;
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
			...(saved
				? {
						savedContext: {
							regs: Array.from(saved.regs),
							eip: saved.eip >>> 0,
							eflags: saved.eflags >>> 0,
							fsBase: saved.fsBase >>> 0,
							xmmU32: Array.from(saved.xmmU32),
							mxcsr: saved.mxcsr >>> 0,
							mmU32: Array.from(saved.mmU32),
							st: Array.from(saved.st),
							fpuTop: saved.fpuTop,
							fpuStatusWord: saved.fpuStatusWord,
							fpuControlWord: saved.fpuControlWord,
							fpuTagWord: saved.fpuTagWord,
						},
					}
				: {}),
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
			virtualBlocks: Array.from(memInt.virtualBlocks.entries()),
			imageBlocks: Array.from(memInt.imageBlocks.entries()),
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
			...(win32Int.modernDlls
				? {
						mutexLocks: Array.from(win32Int.modernDlls.mutexLocks.entries()).map(([k, v]) => [k >>> 0, v | 0] as [number, number]),
						condVars: Array.from(win32Int.modernDlls.condVars.values()).map((k) => k >>> 0),
					}
				: {}),
			windowTree: tree,
		},
		bitmaps,
	};

	return { header, pageBlob, bitmapBlob };
}

/**
 * Serialize an HleSnapshot into an uncompressed HLE1 binary container.
 */
export function encodeHleSnapshot(snapshot: HleSnapshot): Uint8Array {
	const headerBytes = utf8Encoder.encode(JSON.stringify(snapshot.header));
	const totalBytes =
		8 + 4 + headerBytes.byteLength + 4 + snapshot.pageBlob.byteLength + 4 + snapshot.bitmapBlob.byteLength;
	const out = new Uint8Array(totalBytes);
	const view = new DataView(out.buffer);
	let pos = 0;

	for (let i = 0; i < 8; i++) {
		out[pos++] = HLE_SNAPSHOT_MAGIC.charCodeAt(i);
	}
	view.setUint32(pos, headerBytes.byteLength, true);
	pos += 4;
	out.set(headerBytes, pos);
	pos += headerBytes.byteLength;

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
 * Decode an HLE1 binary container (optionally passing a decompress function for gzip/deflate/brotli).
 */
export function decodeHleSnapshot(
	rawOrCompressed: Uint8Array,
	options: { decompress?: (bytes: Uint8Array) => Uint8Array } = {},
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

	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let pos = 8;
	const headerLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + headerLen + 8 > data.byteLength) {
		throw new Error('Truncated HLE1 header');
	}
	const header = JSON.parse(utf8Decoder.decode(data.subarray(pos, pos + headerLen))) as HleSnapshotHeader;
	pos += headerLen;
	if (header.version !== HLE_SNAPSHOT_VERSION) {
		throw new Error(`Unsupported HLE1 snapshot version ${header.version}`);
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

	return { header, pageBlob, bitmapBlob };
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
			? decodeHleSnapshot(snapshotOrBytes, { decompress: options.decompress })
			: snapshotOrBytes;
	const { header, pageBlob, bitmapBlob } = snapshot;

	const mem = kernel.mem;
	const memInt = mem as unknown as GuestMemoryInternal;
	const cpu = kernel.cpu;
	const win32Int = kernel.win32 as unknown as Win32Internal;
	const threadsInt = kernel.threads as unknown as ThreadManagerInternal;
	const importsInt = kernel.imports as unknown as ImportRegistryInternal;
	const pipesInt = kernel.win32.pipes as unknown as PipeManagerInternal;

	// 1. Restore GuestMemory sparse 4 KiB pages + allocator state.
	if (header.mem.byteLength > mem.u8.byteLength) {
		mem.ensureCapacity(header.mem.byteLength);
	}
	mem.u8.fill(0);
	const pageCount = header.mem.pageIndices.length;
	for (let i = 0; i < pageCount; i++) {
		const pageIdx = header.mem.pageIndices[i];
		const dstOff = pageIdx * PAGE_SIZE;
		const srcOff = i * PAGE_SIZE;
		if (dstOff + PAGE_SIZE <= mem.u8.byteLength && srcOff + PAGE_SIZE <= pageBlob.byteLength) {
			mem.u8.set(pageBlob.subarray(srcOff, srcOff + PAGE_SIZE), dstOff);
		}
	}

	memInt.stringCursor = header.mem.stringCursor >>> 0;
	memInt.virtualCursor = header.mem.virtualCursor >>> 0;
	memInt.imageCursor = header.mem.imageCursor >>> 0;
	memInt.heapCursor = header.mem.heapCursor >>> 0;
	memInt.heapLimit = header.mem.heapLimit >>> 0;
	memInt.is64BitTeb = header.mem.is64BitTeb;

	memInt.virtualBlocks.clear();
	for (const [k, v] of header.mem.virtualBlocks) {
		memInt.virtualBlocks.set(k, { ...v });
	}
	memInt.imageBlocks.clear();
	for (const [k, v] of header.mem.imageBlocks) {
		memInt.imageBlocks.set(k, { ...v });
	}
	memInt.highMappings.length = 0;
	for (const m of header.mem.highMappings) {
		memInt.highMappings.push({ ...m });
	}
	memInt.heapBlocks.clear();
	for (const bucket of memInt.freeHeapBuckets) bucket.length = 0;
	memInt.freeLargeHeapBlocks.length = 0;
	memInt.freeLargeEndMap.clear();
	for (const [k, v] of header.mem.heapBlocks) {
		const bucket = typeof v.bucket === 'number' ? v.bucket : heapBucketForSize(v.size);
		const blk: HleSnapshotHeapBlock = { addr: v.addr, size: v.size, bucket, free: v.free };
		memInt.heapBlocks.set(k, blk);
		if (blk.free) {
			if (bucket >= 0 && bucket < memInt.freeHeapBuckets.length) {
				memInt.freeHeapBuckets[bucket].push(blk);
			} else {
				memInt.freeLargeHeapBlocks.push(blk);
				memInt.freeLargeEndMap.set((blk.addr + blk.size) >>> 0, blk);
			}
		}
	}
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
	threadsInt.threadsByHandle.clear();
	threadsInt.threadsByTid.clear();
	for (const t of header.threads.threads) {
		const savedContext: CooperativeCpuContext | undefined = t.savedContext
			? {
					regs: new Uint32Array(t.savedContext.regs),
					eip: t.savedContext.eip >>> 0,
					eflags: t.savedContext.eflags >>> 0,
					fsBase: t.savedContext.fsBase >>> 0,
					xmmU32: new Uint32Array(t.savedContext.xmmU32),
					mxcsr: t.savedContext.mxcsr >>> 0,
					mmU32: new Uint32Array(t.savedContext.mmU32),
					st: new Float64Array(t.savedContext.st),
					fpuTop: t.savedContext.fpuTop,
					fpuStatusWord: t.savedContext.fpuStatusWord,
					fpuControlWord: t.savedContext.fpuControlWord,
					fpuTagWord: t.savedContext.fpuTagWord,
				}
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
			...(savedContext ? { savedContext } : {}),
		};
		threadsInt.threadsByHandle.set(managed.handle, managed);
		threadsInt.threadsByTid.set(managed.tid, managed);
	}
	threadsInt.syncObjects.clear();
	for (const [h, obj] of header.threads.syncObjects) {
		threadsInt.syncObjects.set(h >>> 0, hydrateFromJson(obj) as ManagedSyncObject);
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
	const pipeProtos = capturePipePrototypes(pipesInt);
	restorePipes(pipesInt, w.pipes, pipeProtos);

	// Restore msvcp140 mutex lock counts and condition variable set so threads
	// resumed inside locked std::mutex critical sections do not trip _Mtx_current_owns.
	if (win32Int.modernDlls) {
		win32Int.modernDlls.mutexLocks.clear();
		if (Array.isArray(w.mutexLocks)) {
			for (const [mtx, depth] of w.mutexLocks) {
				win32Int.modernDlls.mutexLocks.set(mtx >>> 0, depth | 0);
			}
		}
		win32Int.modernDlls.condVars.clear();
		if (Array.isArray(w.condVars)) {
			for (const cond of w.condVars) {
				win32Int.modernDlls.condVars.add(cond >>> 0);
			}
		}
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
