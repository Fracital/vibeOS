// Win32 HLE warm app snapshot (.vsnap.br) serializer and deserializer.
// Captures CPU registers (GPR/x87/MMX/XMM/segments), sparse non-zero 4 KiB
// GuestMemory pages + allocator state, Win32HleSubsystem HWND/class/menu/TLS
// state, and GDI/window RGBA bitmaps so apps resume instantly with pre-rendered
// UI and live heap.

import { brotliDecode } from '../../dos/brotliDecode';
import { PAGE_SIZE, TEB_ADDR, type VirtualAllocBlock } from './memory';

export interface SnapshotHeapBlock {
	addr: number;
	size: number;
	bucket?: number;
	capacity?: number;
	free: boolean;
}

const HEAP_MAX_SMALL_SIZE = 4096;

function heapBucketForSize(size: number): number {
	if (size <= 16) return 0;
	if (size > HEAP_MAX_SMALL_SIZE) return -1;
	return 28 - Math.clz32((size - 1) >>> 0);
}
import type { X86HleKernel } from './runner';
import {
	selectPrimaryWin32Window,
	type Win32WindowTreeSnapshot,
} from './win32Hle';

export const APP_SNAPSHOT_MAGIC = 'VSNAP1\0\0';
export const APP_SNAPSHOT_VERSION = 1;
export const APP_SNAPSHOT_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/apps/snapshots';
export const APP_PREVIEW_BASE_URL = 'https://pages.eli.gift/vibedos/catalogs/apps/previews';
export const LOCAL_APP_PREVIEWS_INDEX_URL = '/catalogs/app-previews.json.br';
export const REMOTE_APP_PREVIEWS_INDEX_URL = 'https://pages.eli.gift/vibedos/catalogs/apps/app-previews.json.br';

export interface AppSnapshotCpuState {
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

export interface AppSnapshotMemState {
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
	heapBlocks: Array<[number, SnapshotHeapBlock]>;
	pageIndices: number[];
}

export interface AppSnapshotBitmapRef {
	kind: 'window-surface' | 'gdi-bitmap';
	id: number;
	width: number;
	height: number;
	byteOffset: number;
	byteLength: number;
}

export interface AppSnapshotHeader {
	version: number;
	appId: string;
	osId: string;
	versionId: string;
	createdAt: string;
	windowTitle: string;
	windowTitles: string[];
	width: number;
	height: number;
	hwndCount: number;
	surfaceCount: number;
	instructionsWarmed: number;
	previewUrl?: string;
	cpu: AppSnapshotCpuState;
	mem: AppSnapshotMemState;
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
		windowClasses: Array<[string, Record<string, unknown>]>;
		windows: Array<[number, Record<string, unknown>]>;
		windowProps: Array<[number, Array<[string, number]>]>;
		menus: Array<[number, Record<string, unknown>]>;
		timers: Array<[string, Record<string, unknown>]>;
		accelTables: Array<[number, Array<{ fVirt: number; key: number; cmd: number }>]>;
		registeredMessages: Array<[string, number]>;
		atoms: Array<[number, string]>;
		classAtoms: Array<[number, string]>;
		gdi: {
			nextGdiHandle: number;
			nextDcHandle: number;
			objects: Array<[number, Record<string, unknown>]>;
			dcs: Array<[number, Record<string, unknown>]>;
		};
		windowTree: Win32WindowTreeSnapshot;
	};
	bitmaps: AppSnapshotBitmapRef[];
}

export interface DecodedAppSnapshot {
	header: AppSnapshotHeader;
	pageBlob: Uint8Array;
	bitmapBlob: Uint8Array;
}

export interface CaptureAppSnapshotOptions {
	appId: string;
	osId?: string;
	versionId?: string;
	previewUrl?: string;
	instructionsWarmed?: number;
}

export interface AppPreviewCatalogEntry {
	appId: string;
	displayName: string;
	osId: string;
	versionId: string;
	title: string;
	windowTitles: string[];
	width: number;
	height: number;
	geometry: { width: number; height: number };
	hasMenu: boolean;
	hasStatusBar: boolean;
	controlsCount: number;
	hwndCount: number;
	surfaceCount: number;
	previewUrl: string;
	vsnapUrl?: string;
	snapshotUrl?: string;
	snapshotBytes?: number;
	state: 'warm-idle' | 'warm-window' | 'preview-only';
	instructionsWarmed: number;
}

export interface AppPreviewCatalog {
	schemaVersion: number;
	generatedAt: string;
	entries: Record<string, AppPreviewCatalogEntry>;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

// Internal shape accessors for GuestMemory / Win32HleSubsystem / GdiEngine so
// snapshot capture and restore stay decoupled from those files.
interface GuestMemoryInternal {
	stringCursor: number;
	virtualCursor: number;
	imageCursor: number;
	virtualBlocks: Map<number, VirtualAllocBlock>;
	imageBlocks: Map<number, VirtualAllocBlock>;
	highMappings: Array<{ vaStart: number; vaEnd: number; physBase: number }>;
	heapBlocks: Map<number, SnapshotHeapBlock>;
	freeHeapBuckets: SnapshotHeapBlock[][];
	freeLargeHeapBlocks: SnapshotHeapBlock[];
	freeLargeEndMap: Map<number, SnapshotHeapBlock>;
	rebuildLiveHeapGranules?: () => void;
	heapCursor: number;
	heapLimit: number;
	is64BitTeb: boolean;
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
	gdi: {
		objects: Map<number, Record<string, unknown>>;
		dcs: Map<number, Record<string, unknown>>;
		nextGdiHandle: number;
		nextDcHandle: number;
		rebindWindowSurface(hwnd: number, surface: unknown): void;
	};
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
			out[key] = { __vsnapType: 'Set', items: Array.from(val) };
		} else if (val instanceof Map) {
			out[key] = { __vsnapType: 'Map', entries: Array.from(val.entries()) };
		} else if (val instanceof Uint32Array) {
			out[key] = { __vsnapType: 'Uint32Array', data: Array.from(val) };
		} else if (val instanceof Uint8Array) {
			out[key] = { __vsnapType: 'Uint8Array', data: Array.from(val) };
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
	if (rec.__vsnapType === 'Set' && Array.isArray(rec.items)) {
		return new Set(rec.items.map(hydrateFromJson));
	}
	if (rec.__vsnapType === 'Map' && Array.isArray(rec.entries)) {
		return new Map(
			(rec.entries as Array<[unknown, unknown]>).map(([k, v]) => [k, hydrateFromJson(v)]),
		);
	}
	if (rec.__vsnapType === 'Uint32Array' && Array.isArray(rec.data)) {
		return new Uint32Array(rec.data as number[]);
	}
	if (rec.__vsnapType === 'Uint8Array' && Array.isArray(rec.data)) {
		return new Uint8Array(rec.data as number[]);
	}
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(rec)) {
		out[k] = hydrateFromJson(v);
	}
	return out;
}

function pageHasNonZeroByte(u8: Uint8Array, offset: number, length: number): boolean {
	const end = offset + length;
	// Scan 32-bit aligned words when possible for speed.
	for (let i = offset; i < end; i++) {
		if (u8[i] !== 0) return true;
	}
	return false;
}

/**
 * Capture a complete warm snapshot of a running X86HleKernel instance into an
 * uncompressed VSNAP1 binary container. Compress with Brotli for .vsnap.br storage.
 */
export function captureAppSnapshot(
	hle: X86HleKernel,
	options: CaptureAppSnapshotOptions,
): { bytes: Uint8Array; header: AppSnapshotHeader } {
	const cpu = hle.cpu;
	const mem = hle.mem;
	const memInt = mem as unknown as GuestMemoryInternal;
	const win32Int = hle.win32 as unknown as Win32Internal;

	const tree = hle.getWindowTreeSnapshot();
	const primary = selectPrimaryWin32Window(tree.windows);
	const visibleTopTitles = tree.windows
		.filter((w) => w.parentHwnd === 0 && w.visible && w.text.trim().length > 0)
		.map((w) => w.text.trim());
	const allTitles = visibleTopTitles.length > 0
		? visibleTopTitles
		: tree.windows
				.filter((w) => w.parentHwnd === 0 && w.text.trim().length > 0)
				.map((w) => w.text.trim());
	const windowTitle = primary?.text?.trim() || allTitles[0] || options.appId;
	const primaryWidth = primary ? Math.max(1, primary.rect.right - primary.rect.left) : 640;
	const primaryHeight = primary ? Math.max(1, primary.rect.bottom - primary.rect.top) : 480;

	// 1. Collect sparse non-zero 4 KiB pages from GuestMemory.
	const totalPages = Math.floor(mem.u8.byteLength / PAGE_SIZE);
	const pageIndices: number[] = [];
	for (let p = 0; p < totalPages; p++) {
		if (pageHasNonZeroByte(mem.u8, p * PAGE_SIZE, PAGE_SIZE)) {
			pageIndices.push(p);
		}
	}
	const pageBlob = new Uint8Array(pageIndices.length * PAGE_SIZE);
	for (let i = 0; i < pageIndices.length; i++) {
		const srcOff = pageIndices[i] * PAGE_SIZE;
		pageBlob.set(mem.u8.subarray(srcOff, srcOff + PAGE_SIZE), i * PAGE_SIZE);
	}

	// 2. Collect binary bitmaps (window surfaces + non-stock GDI bitmaps).
	const bitmapChunks: Uint8Array[] = [];
	const bitmaps: AppSnapshotBitmapRef[] = [];
	let bitmapCursor = 0;

	const serializedWindows: Array<[number, Record<string, unknown>]> = [];
	let surfaceCount = 0;
	for (const [hwnd, winObj] of win32Int.windows.entries()) {
		const surface = winObj.surface as Win32SurfaceLike | undefined;
		const surfaceBuf = getSurfaceBytes(surface);
		if (surface && surfaceBuf) {
			const raw = new Uint8Array(
				surfaceBuf.buffer,
				surfaceBuf.byteOffset,
				surfaceBuf.byteLength,
			);
			bitmapChunks.push(raw);
			bitmaps.push({
				kind: 'window-surface',
				id: hwnd,
				width: surface.width,
				height: surface.height,
				byteOffset: bitmapCursor,
				byteLength: raw.byteLength,
			});
			bitmapCursor += raw.byteLength;
			surfaceCount++;
		}
		serializedWindows.push([hwnd, sanitizeForJson(winObj, new Set(['surface', 'framebuffer']))]);
	}

	const serializedGdiObjects: Array<[number, Record<string, unknown>]> = [];
	for (const [handle, gdiObj] of win32Int.gdi.objects.entries()) {
		if (gdiObj.stock === true) continue;
		const gdiSurface = gdiObj.surface as Win32SurfaceLike | undefined;
		const gdiBuf = getSurfaceBytes(gdiSurface) ?? (gdiObj.pixels instanceof Uint8ClampedArray ? gdiObj.pixels : null);
		if (gdiObj.kind === 'bitmap' && gdiBuf) {
			const raw = new Uint8Array(gdiBuf.buffer, gdiBuf.byteOffset, gdiBuf.byteLength);
			const bmpW = gdiSurface?.width ?? Number(gdiObj.width ?? 0);
			const bmpH = gdiSurface?.height ?? Number(gdiObj.height ?? 0);
			bitmapChunks.push(raw);
			bitmaps.push({
				kind: 'gdi-bitmap',
				id: handle,
				width: bmpW,
				height: bmpH,
				byteOffset: bitmapCursor,
				byteLength: raw.byteLength,
			});
			bitmapCursor += raw.byteLength;
			serializedGdiObjects.push([handle, sanitizeForJson(gdiObj, new Set(['surface', 'pixels']))]);
		} else {
			serializedGdiObjects.push([handle, sanitizeForJson(gdiObj)]);
		}
	}

	const serializedGdiDcs: Array<[number, Record<string, unknown>]> = [];
	for (const [dcHandle, dcObj] of win32Int.gdi.dcs.entries()) {
		serializedGdiDcs.push([dcHandle, sanitizeForJson(dcObj)]);
	}

	const bitmapBlob = new Uint8Array(bitmapCursor);
	let writeOff = 0;
	for (const chunk of bitmapChunks) {
		bitmapBlob.set(chunk, writeOff);
		writeOff += chunk.byteLength;
	}

	const lastError = mem.isMapped(TEB_ADDR + 0x34, 4) ? mem.readU32(TEB_ADDR + 0x34) : 0;

	const header: AppSnapshotHeader = {
		version: APP_SNAPSHOT_VERSION,
		appId: options.appId,
		osId: options.osId ?? hle.win32.compatProfile,
		versionId: options.versionId ?? options.osId ?? hle.win32.compatProfile,
		createdAt: new Date().toISOString(),
		windowTitle,
		windowTitles: allTitles,
		width: primaryWidth,
		height: primaryHeight,
		hwndCount: tree.windows.length,
		surfaceCount,
		instructionsWarmed: options.instructionsWarmed ?? cpu.instructionCount,
		...(options.previewUrl ? { previewUrl: options.previewUrl } : {}),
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
			mxcsr: cpu.mxcsr,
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
			windowClasses: Array.from(win32Int.windowClasses.entries()).map(([k, v]) => [
				k,
				sanitizeForJson(v),
			]),
			windows: serializedWindows,
			windowProps: Array.from(win32Int.windowProps.entries()).map(([hwnd, propMap]) => [
				hwnd,
				Array.from(propMap.entries()),
			]),
			menus: Array.from(win32Int.menus.entries()).map(([id, m]) => [id, sanitizeForJson(m)]),
			timers: Array.from(win32Int.timers.entries()).map(([id, t]) => [id, sanitizeForJson(t)]),
			accelTables: Array.from(win32Int.accelTables.entries()),
			registeredMessages: Array.from(win32Int.registeredMessages.entries()),
			atoms: Array.from(win32Int.atomTable.entries()),
			classAtoms: Array.from(win32Int.classAtoms.entries()),
			gdi: {
				nextGdiHandle: win32Int.gdi.nextGdiHandle >>> 0,
				nextDcHandle: win32Int.gdi.nextDcHandle >>> 0,
				objects: serializedGdiObjects,
				dcs: serializedGdiDcs,
			},
			windowTree: tree,
		},
		bitmaps,
	};

	const headerBytes = utf8Encoder.encode(JSON.stringify(header));
	const totalBytes = 8 + 4 + headerBytes.byteLength + 4 + pageBlob.byteLength + 4 + bitmapBlob.byteLength;
	const out = new Uint8Array(totalBytes);
	const view = new DataView(out.buffer);
	let pos = 0;

	// Magic
	for (let i = 0; i < 8; i++) {
		out[pos++] = APP_SNAPSHOT_MAGIC.charCodeAt(i);
	}
	// Header
	view.setUint32(pos, headerBytes.byteLength, true);
	pos += 4;
	out.set(headerBytes, pos);
	pos += headerBytes.byteLength;
	// Pages
	view.setUint32(pos, pageBlob.byteLength, true);
	pos += 4;
	out.set(pageBlob, pos);
	pos += pageBlob.byteLength;
	// Bitmaps
	view.setUint32(pos, bitmapBlob.byteLength, true);
	pos += 4;
	out.set(bitmapBlob, pos);

	return { bytes: out, header };
}

/**
 * Decode an uncompressed VSNAP1 binary container (or Brotli-compressed .vsnap.br).
 */
export function decodeAppSnapshot(
	rawOrCompressed: Uint8Array,
	decompressBrotli?: (bytes: Uint8Array) => Uint8Array,
): DecodedAppSnapshot {
	let data = rawOrCompressed;
	const hasMagic =
		data.byteLength >= 8 &&
		utf8Decoder.decode(data.subarray(0, 8)) === APP_SNAPSHOT_MAGIC;
	if (!hasMagic) {
		data = decompressBrotli ? decompressBrotli(rawOrCompressed) : brotliDecode(rawOrCompressed);
	}
	if (data.byteLength < 20 || utf8Decoder.decode(data.subarray(0, 8)) !== APP_SNAPSHOT_MAGIC) {
		throw new Error('Invalid VSNAP1 snapshot magic header');
	}

	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	let pos = 8;
	const headerLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + headerLen + 8 > data.byteLength) {
		throw new Error('Truncated VSNAP1 header');
	}
	const header = JSON.parse(utf8Decoder.decode(data.subarray(pos, pos + headerLen))) as AppSnapshotHeader;
	pos += headerLen;
	if (header.version !== APP_SNAPSHOT_VERSION) {
		throw new Error(`Unsupported VSNAP version ${header.version}`);
	}

	const pageBlobLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + pageBlobLen + 4 > data.byteLength) {
		throw new Error('Truncated VSNAP1 page blob');
	}
	const pageBlob = data.subarray(pos, pos + pageBlobLen);
	pos += pageBlobLen;

	const bitmapBlobLen = view.getUint32(pos, true);
	pos += 4;
	if (pos + bitmapBlobLen > data.byteLength) {
		throw new Error('Truncated VSNAP1 bitmap blob');
	}
	const bitmapBlob = data.subarray(pos, pos + bitmapBlobLen);

	return { header, pageBlob, bitmapBlob };
}

/**
 * Restore a decoded VSNAP1 snapshot into an already-loaded X86HleKernel instance.
 * Call after `hle.loadBundle(...)` so PE module descriptors and HLE import thunks
 * match the snapshotted binary, then emit the restored window tree and framebuffers.
 */
export function restoreAppSnapshot(hle: X86HleKernel, snapshot: DecodedAppSnapshot): void {
	const { header, pageBlob, bitmapBlob } = snapshot;
	const mem = hle.mem;
	const memInt = mem as unknown as GuestMemoryInternal;
	const cpu = hle.cpu;
	const win32Int = hle.win32 as unknown as Win32Internal;

	// 1. Ensure GuestMemory is at least as large as the snapshotted address space.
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

	// Restore GuestMemory allocator cursors and tracking maps.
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
		const blk: SnapshotHeapBlock = { addr: v.addr, size: v.size, bucket, free: v.free };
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
	memInt.rebuildLiveHeapGranules?.();

	// Invalidate any stale JIT blocks before resuming.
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
	cpu.mxcsr = header.cpu.mxcsr;
	if (header.cpu.mmBytes.length === cpu.mmU8.length) {
		cpu.mmU8.set(header.cpu.mmBytes);
	}
	if (header.cpu.xmmBytes.length === cpu.xmmU8.length) {
		cpu.xmmU8.set(header.cpu.xmmBytes);
	}

	// 3. Restore Win32HleSubsystem UI, GDI, TLS, and bitmap state.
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

	if (mem.isMapped(TEB_ADDR + 0x34, 4)) {
		mem.writeU32(TEB_ADDR + 0x34, w.lastError >>> 0);
	}

	win32Int.tlsSlots.clear();
	for (const [k, v] of w.tlsSlots) win32Int.tlsSlots.set(k, v >>> 0);

	win32Int.windowClasses.clear();
	for (const [k, v] of w.windowClasses) {
		win32Int.windowClasses.set(k, hydrateFromJson(v) as Record<string, unknown>);
	}

	const surfaceRefs = new Map<number, AppSnapshotBitmapRef>();
	const gdiBitmapRefs = new Map<number, AppSnapshotBitmapRef>();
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
		win32Int.windows.set(hwnd, winObj);
	}

	win32Int.windowProps.clear();
	for (const [hwnd, entries] of w.windowProps) {
		win32Int.windowProps.set(hwnd, new Map(entries));
	}

	win32Int.menus.clear();
	for (const [id, m] of w.menus) {
		win32Int.menus.set(id, hydrateFromJson(m) as Record<string, unknown>);
	}

	win32Int.timers.clear();
	for (const [id, t] of w.timers) {
		win32Int.timers.set(id, hydrateFromJson(t) as Record<string, unknown>);
	}

	win32Int.accelTables.clear();
	for (const [id, tbl] of w.accelTables) {
		win32Int.accelTables.set(id, tbl.map((a) => ({ ...a })));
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

	// Restore non-stock GDI objects & DCs.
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
		win32Int.gdi.objects.set(handle, obj);
	}
	win32Int.gdi.dcs.clear();
	for (const [dcHandle, rawDc] of w.gdi.dcs) {
		win32Int.gdi.dcs.set(dcHandle, hydrateFromJson(rawDc) as Record<string, unknown>);
	}

	// a window DC's surface comes back from JSON without its pixel arrays; point
	// it at the window's restored surface, or the first BitBlt to the window
	// after resume throws on the missing buffer
	for (const [hwnd, winObj] of win32Int.windows.entries()) {
		if (winObj.surface) win32Int.gdi.rebindWindowSurface(hwnd, winObj.surface);
	}

	// the snapshot holds the app parked in GetMessage, not the activation USER
	// sends when its window comes up in this session. Games that idle until
	// WM_ACTIVATE(WA_ACTIVE) stay frozen without it (SkiFree's timer proc does
	// nothing until then, and snapshots made before activation messages existed
	// captured it never activated), so the restored active window gets the
	// activation sequence queued ahead of anything else.
	const active = win32Int.windows.get(win32Int.activeHwnd);
	if (active && active.visible === true && (Number(active.parentHwnd) || 0) === 0) {
		const hwnd = win32Int.activeHwnd >>> 0;
		const minimized = ((Number(active.style) >>> 0) & 0x2000_0000) !== 0 ? 0x1_0000 : 0;
		const queue = (h: number, message: number, wParam: number, lParam: number) =>
			win32Int.messageQueue.unshift({ hwnd: h, message, wParam: wParam >>> 0, lParam: lParam >>> 0, time: 0, ptX: 0, ptY: 0 });
		// unshift, so queue in reverse: ACTIVATEAPP, NCACTIVATE, ACTIVATE, SETFOCUS
		if (win32Int.windows.has(win32Int.focusHwnd)) queue(win32Int.focusHwnd >>> 0, 0x0007 /* WM_SETFOCUS */, 0, 0);
		queue(hwnd, 0x0006 /* WM_ACTIVATE */, minimized | 1 /* WA_ACTIVE */, 0);
		queue(hwnd, 0x0086 /* WM_NCACTIVATE */, 1, 0);
		queue(hwnd, 0x001c /* WM_ACTIVATEAPP */, 1, 0);
		win32Int.notifiedActiveHwnd = hwnd;
	}

	// Emit the restored window tree and window RGBA surfaces to any attached renderer.
	const restoredTree = hle.getWindowTreeSnapshot();
	hle.win32.callbacks.onWindowTreeUpdate?.(restoredTree);
	for (const [hwnd, winObj] of win32Int.windows.entries()) {
		const surface = winObj.surface as Win32SurfaceLike | undefined;
		const surfaceBuf = getSurfaceBytes(surface);
		if (surface && surfaceBuf) {
			const rgba =
				surfaceBuf instanceof Uint8ClampedArray
					? surfaceBuf
					: new Uint8ClampedArray(surfaceBuf);
			hle.win32.callbacks.onFramebufferUpdate?.(hwnd, surface.width, surface.height, rgba);
		}
	}
}

let cachedPreviewCatalog: AppPreviewCatalog | null = null;
let previewCatalogPromise: Promise<AppPreviewCatalog | null> | null = null;

export async function fetchAppPreviewCatalog(options?: {
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
	bypassCache?: boolean;
}): Promise<AppPreviewCatalog | null> {
	if (!options?.bypassCache && cachedPreviewCatalog) {
		return cachedPreviewCatalog;
	}
	if (!options?.bypassCache && previewCatalogPromise) {
		return previewCatalogPromise;
	}
	const fetchFn = options?.fetchImpl ?? globalThis.fetch;
	if (!fetchFn) return null;

	const load = async (): Promise<AppPreviewCatalog | null> => {
		const urls =
			typeof globalThis.location !== 'undefined' && globalThis.location?.origin
				? [LOCAL_APP_PREVIEWS_INDEX_URL, REMOTE_APP_PREVIEWS_INDEX_URL]
				: [REMOTE_APP_PREVIEWS_INDEX_URL];
		for (const url of urls) {
			try {
				const res = await fetchFn(url, { signal: options?.signal });
				if (!res.ok) continue;
				const raw = new Uint8Array(await res.arrayBuffer());
				let text: string;
				if (raw.byteLength > 0 && raw[0] === 0x7b) {
					text = utf8Decoder.decode(raw);
				} else {
					text = utf8Decoder.decode(brotliDecode(raw));
				}
				const parsed = JSON.parse(text) as AppPreviewCatalog;
				if (parsed && parsed.entries && typeof parsed.entries === 'object') {
					cachedPreviewCatalog = parsed;
					return parsed;
				}
			} catch {
				// Try next catalog URL.
			}
		}
		return null;
	};

	previewCatalogPromise = load();
	const result = await previewCatalogPromise;
	if (!result) previewCatalogPromise = null;
	return result;
}

export async function fetchWarmAppSnapshot(
	appId: string,
	options?: {
		snapshotUrl?: string;
		fetchImpl?: typeof fetch;
		signal?: AbortSignal;
		decompressBrotli?: (bytes: Uint8Array) => Uint8Array;
	},
): Promise<DecodedAppSnapshot | null> {
	const fetchFn = options?.fetchImpl ?? globalThis.fetch;
	if (!fetchFn) return null;
	const cleanId = appId.trim().toLowerCase();
	const url = options?.snapshotUrl ?? `${APP_SNAPSHOT_BASE_URL}/${encodeURIComponent(cleanId)}.vsnap.br`;
	try {
		const res = await fetchFn(url, { signal: options?.signal });
		if (!res.ok) return null;
		const bytes = new Uint8Array(await res.arrayBuffer());
		return decodeAppSnapshot(bytes, options?.decompressBrotli);
	} catch {
		return null;
	}
}
