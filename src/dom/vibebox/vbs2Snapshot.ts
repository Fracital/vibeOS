import { brotliDecode } from '../../dos/brotliDecode';

export const VBS2_MAGIC = 0x32534256; // "VBS2" little-endian
export const VBS2_VERSION = 2;
export const VBS2_HEADER_SIZE = 32;
export const VBS2_SHELL_HANDLES_SIZE = 32;
export const VBS2_META_BLOCK_SIZE = 28;
export const VBS2_PAYLOAD_FIXED_SIZE = VBS2_SHELL_HANDLES_SIZE + VBS2_META_BLOCK_SIZE;
export const VBS2_WINDOW_RECORD_SIZE = 30;
export const VBS2_APP_RECORD_SIZE = 12;
export const VBS2_HEAP_REGION_HEADER_SIZE = 20;

export const VBS2_HEAP_FLAG_DIRTY = 1 << 0;
export const VBS2_HEAP_FLAG_FIRST_PARTY = 1 << 1;
export const VBS2_HEAP_FLAG_THIRD_PARTY = 1 << 2;
export const VBS2_HEAP_FLAG_KERNEL_HEAP = 1 << 3;

export const VBS2_REGION_KERNEL_REGISTRY = 0x0001;
export const VBS2_REGION_SHELL_DESKTOP = 0x0002;
export const VBS2_REGION_USER_ENV_IDENTITY = 0x0003;
export const VBS2_REGION_APP_BASE = 0x0100;

export const VBS2_CODEC_RAW = 0;
export const VBS2_CODEC_BROTLI_11 = 1;

export const VBS2_FLAG_DWM_ENABLED = 1 << 0;
export const VBS2_FLAG_UXTHEME_ENABLED = 1 << 1;

export type Vbs2FontSmoothingModeName =
	| 'Aliased1Bit'
	| 'ClearTypeGdiRgb'
	| 'DirectWriteClearType';

export const VBS2_FONT_SMOOTHING_MODES: readonly Vbs2FontSmoothingModeName[] = [
	'Aliased1Bit',
	'ClearTypeGdiRgb',
	'DirectWriteClearType',
];

export const VBS2_EDITION_SLUGS: readonly string[] = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

export interface Vbs2Header {
	version: number;
	codec: number;
	editionId: number;
	fontSmoothingMode: Vbs2FontSmoothingModeName;
	flags: number;
	dwmEnabled: boolean;
	uxthemeEnabled: boolean;
	viewportW: number;
	viewportH: number;
	taskbarH: number;
	titlebarH: number;
	uncompressedLen: number;
	compressedLen: number;
	payloadCrc32: number;
	nextHwnd: number;
}

export interface Vbs2ShellHandles {
	tray: number;
	startBtn: number;
	taskBand: number;
	trayNotify: number;
	trayClock: number;
	progman: number;
	defView: number;
	listView: number;
}

export interface Vbs2WindowRecord {
	hwnd: number;
	parentHwnd: number;
	pid: number;
	tid: number;
	order: number;
	x: number;
	y: number;
	w: number;
	h: number;
	className: string;
	title: string;
}

export interface Vbs2HotResumeApp {
	defaultHwnd: number;
	appId: string;
	sourcePe: string;
	className: string;
	title: string;
}

export interface Vbs2HeapRegion {
	regionId: number;
	ownerHwnd: number;
	baseAddr: number;
	flags: number;
	name: string;
	data: Uint8Array;
}

export interface Vbs2FullResumeState {
	snapshot: Vbs2Snapshot;
	edition: Vbs2EditionMeta;
	shellHandles: Vbs2ShellHandles;
	nextHwnd: number;
	windows: Vbs2WindowRecord[];
	windowsByHwnd: Map<number, Vbs2WindowRecord>;
	hotResumeApps: Vbs2HotResumeApp[];
	appsById: Map<string, Vbs2HotResumeApp>;
	appsByHwnd: Map<number, Vbs2HotResumeApp>;
	heapRegions: Vbs2HeapRegion[];
	heapByOwnerHwnd: Map<number, Vbs2HeapRegion>;
	heapByName: Map<string, Vbs2HeapRegion>;
	heapByRegionId: Map<number, Vbs2HeapRegion>;
	firstPartyHeapCount: number;
	thirdPartyHeapCount: number;
	kernelHeapCount: number;
	totalHeapBytes: number;
}

export interface Vbs2EditionMeta {
	editionId: number;
	id: string;
	name: string;
	family: string;
	version: string;
	build: number;
	themeName: string;
	fontSmoothingMode: Vbs2FontSmoothingModeName;
	dwmEnabled: boolean;
	uxthemeEnabled: boolean;
	viewportW: number;
	viewportH: number;
	taskbarH: number;
	titlebarH: number;
	wallpaperId: string;
	wallpaperName: string;
	eraFrame: string;
}

export interface Vbs2Snapshot {
	edition: Vbs2EditionMeta;
	shellHandles: Vbs2ShellHandles;
	nextHwnd: number;
	windows: Vbs2WindowRecord[];
	hotResumeApps: Vbs2HotResumeApp[];
	heapRegions: Vbs2HeapRegion[];
}

export interface Vbs2JsonSnapshotInput {
	edition: {
		id: string;
		name: string;
		family: string;
		version: string;
		build: number;
		themeName: string;
		fontSmoothingMode: string;
		taskbarHeight: number;
		titlebarHeight: number;
		viewport: { width: number; height: number; dpi?: number };
		wallpaperPreview: { id: string; name: string; eraFrame: string };
	};
	shellHandles: {
		trayHwnd: string;
		startBtnHwnd: string;
		taskBandHwnd: string;
		trayNotifyHwnd: string;
		trayClockHwnd: string;
		progmanHwnd: string;
		defViewHwnd: string;
		listViewHwnd: string;
	};
	nextHwnd: string;
	windows: Array<{
		hwnd: string;
		order: number;
		className: string;
		title: string;
		parentHwnd: string;
		pid: number;
		tid: number;
		x: number;
		y: number;
		w: number;
		h: number;
	}>;
	hotResumeApps: Array<{
		appId: string;
		sourcePe: string;
		defaultHwnd: string;
		className: string;
		title: string;
	}>;
	heapRegions?: Array<{
		regionId: number;
		ownerHwnd: string | number;
		baseAddr: number;
		flags: number;
		name: string;
		data: Uint8Array | string;
	}>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let crc = i;
	for (let bit = 0; bit < 8; bit++) {
		crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	CRC32_TABLE[i] = crc >>> 0;
}

export function ieeeCrc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[i]) & 0xff];
	}
	return (crc ^ 0xffffffff) >>> 0;
}

export function editionIdFromSlug(slug: string): number {
	const idx = VBS2_EDITION_SLUGS.indexOf(slug);
	return idx >= 0 ? idx : 255;
}

export function editionSlugFromId(id: number): string | null {
	return id >= 0 && id < VBS2_EDITION_SLUGS.length ? VBS2_EDITION_SLUGS[id] : null;
}

export function fontSmoothingCodeFromName(name: string): number {
	const idx = VBS2_FONT_SMOOTHING_MODES.indexOf(name as Vbs2FontSmoothingModeName);
	if (idx < 0) {
		throw new Error(`VBS2 invalid fontSmoothingMode: ${name}`);
	}
	return idx;
}

export function fontSmoothingNameFromCode(code: number): Vbs2FontSmoothingModeName {
	if (code < 0 || code >= VBS2_FONT_SMOOTHING_MODES.length) {
		throw new Error(`VBS2 invalid font smoothing code: ${code}`);
	}
	return VBS2_FONT_SMOOTHING_MODES[code];
}

export function parseHwndHex(value: string): number {
	const parsed = Number.parseInt(value, 16);
	if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0xffffffff) {
		throw new Error(`VBS2 invalid HWND hex string: ${value}`);
	}
	return parsed >>> 0;
}

export function formatHwndHex(hwnd: number): string {
	return `0x${(hwnd >>> 0).toString(16).padStart(8, '0')}`;
}

export function isVbs2Snapshot(bytes: Uint8Array): boolean {
	if (bytes.byteLength < VBS2_HEADER_SIZE) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return view.getUint32(0, true) === VBS2_MAGIC;
}

export function vbs2SnapshotFromJson(json: Vbs2JsonSnapshotInput): Vbs2Snapshot {
	const build = json.edition.build >>> 0;
	const fontSmoothingMode = fontSmoothingNameFromCode(
		fontSmoothingCodeFromName(json.edition.fontSmoothingMode),
	);
	return {
		edition: {
			editionId: editionIdFromSlug(json.edition.id),
			id: json.edition.id,
			name: json.edition.name,
			family: json.edition.family,
			version: json.edition.version,
			build,
			themeName: json.edition.themeName,
			fontSmoothingMode,
			dwmEnabled: build >= 6000,
			uxthemeEnabled: build >= 2600,
			viewportW: json.edition.viewport.width,
			viewportH: json.edition.viewport.height,
			taskbarH: json.edition.taskbarHeight,
			titlebarH: json.edition.titlebarHeight,
			wallpaperId: json.edition.wallpaperPreview.id,
			wallpaperName: json.edition.wallpaperPreview.name,
			eraFrame: json.edition.wallpaperPreview.eraFrame,
		},
		shellHandles: {
			tray: parseHwndHex(json.shellHandles.trayHwnd),
			startBtn: parseHwndHex(json.shellHandles.startBtnHwnd),
			taskBand: parseHwndHex(json.shellHandles.taskBandHwnd),
			trayNotify: parseHwndHex(json.shellHandles.trayNotifyHwnd),
			trayClock: parseHwndHex(json.shellHandles.trayClockHwnd),
			progman: parseHwndHex(json.shellHandles.progmanHwnd),
			defView: parseHwndHex(json.shellHandles.defViewHwnd),
			listView: parseHwndHex(json.shellHandles.listViewHwnd),
		},
		nextHwnd: parseHwndHex(json.nextHwnd),
		windows: json.windows.map((w) => ({
			hwnd: parseHwndHex(w.hwnd),
			parentHwnd: parseHwndHex(w.parentHwnd),
			pid: w.pid >>> 0,
			tid: w.tid >>> 0,
			order: w.order,
			x: w.x,
			y: w.y,
			w: w.w,
			h: w.h,
			className: w.className,
			title: w.title,
		})),
		hotResumeApps: json.hotResumeApps.map((app) => ({
			defaultHwnd: parseHwndHex(app.defaultHwnd),
			appId: app.appId,
			sourcePe: app.sourcePe,
			className: app.className,
			title: app.title,
		})),
		heapRegions: (json.heapRegions ?? []).map((region) => ({
			regionId: region.regionId >>> 0,
			ownerHwnd:
				typeof region.ownerHwnd === 'string'
					? parseHwndHex(region.ownerHwnd)
					: region.ownerHwnd >>> 0,
			baseAddr: region.baseAddr >>> 0,
			flags: region.flags & 0xffff,
			name: region.name,
			data:
				typeof region.data === 'string'
					? textEncoder.encode(region.data)
					: new Uint8Array(region.data),
		})),
	};
}

export function parseVbs2Header(bytes: Uint8Array): Vbs2Header {
	if (bytes.byteLength < VBS2_HEADER_SIZE) {
		throw new Error(
			`VBS2 header truncated: got ${bytes.byteLength} bytes, need ${VBS2_HEADER_SIZE}`,
		);
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const magic = view.getUint32(0, true);
	if (magic !== VBS2_MAGIC) {
		throw new Error(
			`VBS2 invalid magic: 0x${magic.toString(16).padStart(8, '0')}, expected 0x${VBS2_MAGIC.toString(16)}`,
		);
	}
	const version = view.getUint16(4, true);
	if (version !== VBS2_VERSION) {
		throw new Error(`VBS2 unsupported version: ${version}, expected ${VBS2_VERSION}`);
	}
	const codec = view.getUint8(6);
	if (codec !== VBS2_CODEC_RAW && codec !== VBS2_CODEC_BROTLI_11) {
		throw new Error(`VBS2 unsupported codec: ${codec}`);
	}
	const editionId = view.getUint8(7);
	const fontSmoothingMode = fontSmoothingNameFromCode(view.getUint8(8));
	const flags = view.getUint8(9);
	return {
		version,
		codec,
		editionId,
		fontSmoothingMode,
		flags,
		dwmEnabled: (flags & VBS2_FLAG_DWM_ENABLED) !== 0,
		uxthemeEnabled: (flags & VBS2_FLAG_UXTHEME_ENABLED) !== 0,
		viewportW: view.getUint16(10, true),
		viewportH: view.getUint16(12, true),
		taskbarH: view.getUint8(14),
		titlebarH: view.getUint8(15),
		uncompressedLen: view.getUint32(16, true),
		compressedLen: view.getUint32(20, true),
		payloadCrc32: view.getUint32(24, true),
		nextHwnd: view.getUint32(28, true),
	};
}

class StringInterner {
	private readonly offsets = new Map<string, number>();
	private readonly chunks: Uint8Array[] = [];
	private totalBytes = 0;

	intern(value: string): number {
		const existing = this.offsets.get(value);
		if (existing !== undefined) {
			return existing;
		}
		if (this.totalBytes > 0xffff) {
			throw new Error('VBS2 string table exceeds u16 offset space');
		}
		const offset = this.totalBytes;
		const encoded = textEncoder.encode(value);
		if (encoded.byteLength > 0xffff) {
			throw new Error('VBS2 string exceeds u16 length');
		}
		const entry = new Uint8Array(2 + encoded.byteLength);
		entry[0] = encoded.byteLength & 0xff;
		entry[1] = (encoded.byteLength >>> 8) & 0xff;
		entry.set(encoded, 2);
		this.chunks.push(entry);
		this.offsets.set(value, offset);
		this.totalBytes += entry.byteLength;
		return offset;
	}

	toBytes(): Uint8Array {
		const out = new Uint8Array(this.totalBytes);
		let pos = 0;
		for (const chunk of this.chunks) {
			out.set(chunk, pos);
			pos += chunk.byteLength;
		}
		return out;
	}
}

export function encodeVbs2InnerPayload(snapshot: Vbs2Snapshot): Uint8Array {
	const heapRegions = snapshot.heapRegions ?? [];
	if (
		snapshot.windows.length > 0xffff ||
		snapshot.hotResumeApps.length > 0xffff ||
		heapRegions.length > 0xffff
	) {
		throw new Error('VBS2 record count exceeds u16 limit');
	}

	const interner = new StringInterner();
	const idOff = interner.intern(snapshot.edition.id);
	const nameOff = interner.intern(snapshot.edition.name);
	const familyOff = interner.intern(snapshot.edition.family);
	const versionOff = interner.intern(snapshot.edition.version);
	const themeNameOff = interner.intern(snapshot.edition.themeName);
	const wallpaperIdOff = interner.intern(snapshot.edition.wallpaperId);
	const wallpaperNameOff = interner.intern(snapshot.edition.wallpaperName);
	const eraFrameOff = interner.intern(snapshot.edition.eraFrame);

	const winOffsets: Array<[number, number]> = [];
	for (const w of snapshot.windows) {
		winOffsets.push([interner.intern(w.className), interner.intern(w.title)]);
	}

	const appOffsets: Array<[number, number, number, number]> = [];
	for (const app of snapshot.hotResumeApps) {
		appOffsets.push([
			interner.intern(app.appId),
			interner.intern(app.sourcePe),
			interner.intern(app.className),
			interner.intern(app.title),
		]);
	}

	const heapNameOffsets: number[] = [];
	let heapTotalBytes = 0;
	for (const region of heapRegions) {
		heapNameOffsets.push(interner.intern(region.name));
		heapTotalBytes += VBS2_HEAP_REGION_HEADER_SIZE + region.data.byteLength;
	}

	const strBytes = interner.toBytes();
	const windowsStart = VBS2_PAYLOAD_FIXED_SIZE;
	const appsStart = windowsStart + snapshot.windows.length * VBS2_WINDOW_RECORD_SIZE;
	const heapsStart = appsStart + snapshot.hotResumeApps.length * VBS2_APP_RECORD_SIZE;
	const stringsStart = heapsStart + heapTotalBytes;
	const out = new Uint8Array(stringsStart + strBytes.byteLength);
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

	// Shell handles (8 x u32 = 32 bytes)
	const sh = snapshot.shellHandles;
	view.setUint32(0, sh.tray >>> 0, true);
	view.setUint32(4, sh.startBtn >>> 0, true);
	view.setUint32(8, sh.taskBand >>> 0, true);
	view.setUint32(12, sh.trayNotify >>> 0, true);
	view.setUint32(16, sh.trayClock >>> 0, true);
	view.setUint32(20, sh.progman >>> 0, true);
	view.setUint32(24, sh.defView >>> 0, true);
	view.setUint32(28, sh.listView >>> 0, true);

	// Metadata block (28 bytes)
	view.setUint16(32, snapshot.windows.length, true);
	view.setUint16(34, snapshot.hotResumeApps.length, true);
	view.setUint16(36, heapRegions.length, true);
	view.setUint16(38, 0, true);
	view.setUint32(40, snapshot.edition.build >>> 0, true);
	view.setUint16(44, idOff, true);
	view.setUint16(46, nameOff, true);
	view.setUint16(48, familyOff, true);
	view.setUint16(50, versionOff, true);
	view.setUint16(52, themeNameOff, true);
	view.setUint16(54, wallpaperIdOff, true);
	view.setUint16(56, wallpaperNameOff, true);
	view.setUint16(58, eraFrameOff, true);

	// Windows (30 bytes each)
	for (let i = 0; i < snapshot.windows.length; i++) {
		const w = snapshot.windows[i];
		const [classOff, titleOff] = winOffsets[i];
		const base = windowsStart + i * VBS2_WINDOW_RECORD_SIZE;
		view.setUint32(base, w.hwnd >>> 0, true);
		view.setUint32(base + 4, w.parentHwnd >>> 0, true);
		view.setUint32(base + 8, w.pid >>> 0, true);
		view.setUint32(base + 12, w.tid >>> 0, true);
		view.setUint16(base + 16, w.order, true);
		view.setInt16(base + 18, w.x, true);
		view.setInt16(base + 20, w.y, true);
		view.setUint16(base + 22, w.w, true);
		view.setUint16(base + 24, w.h, true);
		view.setUint16(base + 26, classOff, true);
		view.setUint16(base + 28, titleOff, true);
	}

	// Hot-resume apps (12 bytes each)
	for (let i = 0; i < snapshot.hotResumeApps.length; i++) {
		const app = snapshot.hotResumeApps[i];
		const [appIdOff, sourcePeOff, classOff, titleOff] = appOffsets[i];
		const base = appsStart + i * VBS2_APP_RECORD_SIZE;
		view.setUint32(base, app.defaultHwnd >>> 0, true);
		view.setUint16(base + 4, appIdOff, true);
		view.setUint16(base + 6, sourcePeOff, true);
		view.setUint16(base + 8, classOff, true);
		view.setUint16(base + 10, titleOff, true);
	}

	// Heap memory snapshot regions (20-byte header + data bytes each)
	let heapCursor = heapsStart;
	for (let i = 0; i < heapRegions.length; i++) {
		const region = heapRegions[i];
		const rNameOff = heapNameOffsets[i];
		view.setUint32(heapCursor, region.regionId >>> 0, true);
		view.setUint32(heapCursor + 4, region.ownerHwnd >>> 0, true);
		view.setUint32(heapCursor + 8, region.baseAddr >>> 0, true);
		view.setUint16(heapCursor + 12, region.flags & 0xffff, true);
		view.setUint16(heapCursor + 14, rNameOff, true);
		view.setUint32(heapCursor + 16, region.data.byteLength >>> 0, true);
		out.set(region.data, heapCursor + VBS2_HEAP_REGION_HEADER_SIZE);
		heapCursor += VBS2_HEAP_REGION_HEADER_SIZE + region.data.byteLength;
	}

	out.set(strBytes, stringsStart);
	return out;
}

export function encodeVbs2Snapshot(
	snapshot: Vbs2Snapshot,
	compressBrotli?: (innerPayload: Uint8Array) => Uint8Array,
): Uint8Array {
	const inner = encodeVbs2InnerPayload(snapshot);
	const crc = ieeeCrc32(inner);
	const codec = compressBrotli ? VBS2_CODEC_BROTLI_11 : VBS2_CODEC_RAW;
	const body = compressBrotli ? compressBrotli(inner) : inner;
	const flags =
		(snapshot.edition.dwmEnabled ? VBS2_FLAG_DWM_ENABLED : 0) |
		(snapshot.edition.uxthemeEnabled ? VBS2_FLAG_UXTHEME_ENABLED : 0);

	const out = new Uint8Array(VBS2_HEADER_SIZE + body.byteLength);
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
	view.setUint32(0, VBS2_MAGIC, true);
	view.setUint16(4, VBS2_VERSION, true);
	view.setUint8(6, codec);
	view.setUint8(7, snapshot.edition.editionId & 0xff);
	view.setUint8(8, fontSmoothingCodeFromName(snapshot.edition.fontSmoothingMode));
	view.setUint8(9, flags);
	view.setUint16(10, snapshot.edition.viewportW, true);
	view.setUint16(12, snapshot.edition.viewportH, true);
	view.setUint8(14, snapshot.edition.taskbarH & 0xff);
	view.setUint8(15, snapshot.edition.titlebarH & 0xff);
	view.setUint32(16, inner.byteLength >>> 0, true);
	view.setUint32(20, body.byteLength >>> 0, true);
	view.setUint32(24, crc >>> 0, true);
	view.setUint32(28, snapshot.nextHwnd >>> 0, true);
	out.set(body, VBS2_HEADER_SIZE);
	return out;
}

function readInternedString(table: Uint8Array, offset: number): string {
	if (offset + 2 > table.byteLength) {
		throw new Error(
			`VBS2 string table offset ${offset} out of bounds (table len ${table.byteLength})`,
		);
	}
	const len = table[offset] | (table[offset + 1] << 8);
	const end = offset + 2 + len;
	if (end > table.byteLength) {
		throw new Error(
			`VBS2 string entry at offset ${offset} truncated (need ${end}, table len ${table.byteLength})`,
		);
	}
	return textDecoder.decode(table.subarray(offset + 2, end));
}

export function decodeVbs2InnerPayload(header: Vbs2Header, payload: Uint8Array): Vbs2Snapshot {
	if (payload.byteLength !== header.uncompressedLen) {
		throw new Error(
			`VBS2 uncompressed length mismatch: got ${payload.byteLength}, header declared ${header.uncompressedLen}`,
		);
	}
	const actualCrc = ieeeCrc32(payload);
	if (actualCrc !== header.payloadCrc32) {
		throw new Error(
			`VBS2 CRC-32 mismatch: computed 0x${actualCrc.toString(16).padStart(8, '0')}, header declared 0x${header.payloadCrc32.toString(16).padStart(8, '0')}`,
		);
	}
	if (payload.byteLength < VBS2_PAYLOAD_FIXED_SIZE) {
		throw new Error(
			`VBS2 payload truncated: got ${payload.byteLength} bytes, need ${VBS2_PAYLOAD_FIXED_SIZE}`,
		);
	}

	const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
	const shellHandles: Vbs2ShellHandles = {
		tray: view.getUint32(0, true),
		startBtn: view.getUint32(4, true),
		taskBand: view.getUint32(8, true),
		trayNotify: view.getUint32(12, true),
		trayClock: view.getUint32(16, true),
		progman: view.getUint32(20, true),
		defView: view.getUint32(24, true),
		listView: view.getUint32(28, true),
	};

	const windowCount = view.getUint16(32, true);
	const appCount = view.getUint16(34, true);
	const heapRegionCount = view.getUint16(36, true);
	// [38..40] reserved u16
	const build = view.getUint32(40, true);
	const idOff = view.getUint16(44, true);
	const nameOff = view.getUint16(46, true);
	const familyOff = view.getUint16(48, true);
	const versionOff = view.getUint16(50, true);
	const themeNameOff = view.getUint16(52, true);
	const wallpaperIdOff = view.getUint16(54, true);
	const wallpaperNameOff = view.getUint16(56, true);
	const eraFrameOff = view.getUint16(58, true);

	const windowsStart = VBS2_PAYLOAD_FIXED_SIZE;
	const appsStart = windowsStart + windowCount * VBS2_WINDOW_RECORD_SIZE;
	const heapsStart = appsStart + appCount * VBS2_APP_RECORD_SIZE;
	if (payload.byteLength < heapsStart) {
		throw new Error(
			`VBS2 payload truncated before heap regions: got ${payload.byteLength}, need ${heapsStart}`,
		);
	}

	// Pre-scan heap region headers to locate the string table cleanly.
	const heapSpans: Array<{
		regionId: number;
		ownerHwnd: number;
		baseAddr: number;
		flags: number;
		nameOff: number;
		dataStart: number;
		dataEnd: number;
	}> = new Array(heapRegionCount);
	let cursor = heapsStart;
	for (let i = 0; i < heapRegionCount; i++) {
		const headerEnd = cursor + VBS2_HEAP_REGION_HEADER_SIZE;
		if (headerEnd > payload.byteLength) {
			throw new Error(
				`VBS2 payload truncated in heap region ${i} header: got ${payload.byteLength}, need ${headerEnd}`,
			);
		}
		const regionId = view.getUint32(cursor, true);
		const ownerHwnd = view.getUint32(cursor + 4, true);
		const baseAddr = view.getUint32(cursor + 8, true);
		const flags = view.getUint16(cursor + 12, true);
		const rNameOff = view.getUint16(cursor + 14, true);
		const dataLen = view.getUint32(cursor + 16, true);
		const dataEnd = headerEnd + dataLen;
		if (dataEnd > payload.byteLength) {
			throw new Error(
				`VBS2 payload truncated in heap region ${i} data: got ${payload.byteLength}, need ${dataEnd}`,
			);
		}
		heapSpans[i] = {
			regionId,
			ownerHwnd,
			baseAddr,
			flags,
			nameOff: rNameOff,
			dataStart: headerEnd,
			dataEnd,
		};
		cursor = dataEnd;
	}

	const stringsStart = cursor;
	const strTable = payload.subarray(stringsStart);
	const edition: Vbs2EditionMeta = {
		editionId: header.editionId,
		id: readInternedString(strTable, idOff),
		name: readInternedString(strTable, nameOff),
		family: readInternedString(strTable, familyOff),
		version: readInternedString(strTable, versionOff),
		build,
		themeName: readInternedString(strTable, themeNameOff),
		fontSmoothingMode: header.fontSmoothingMode,
		dwmEnabled: header.dwmEnabled,
		uxthemeEnabled: header.uxthemeEnabled,
		viewportW: header.viewportW,
		viewportH: header.viewportH,
		taskbarH: header.taskbarH,
		titlebarH: header.titlebarH,
		wallpaperId: readInternedString(strTable, wallpaperIdOff),
		wallpaperName: readInternedString(strTable, wallpaperNameOff),
		eraFrame: readInternedString(strTable, eraFrameOff),
	};

	const windows: Vbs2WindowRecord[] = new Array(windowCount);
	for (let i = 0; i < windowCount; i++) {
		const base = windowsStart + i * VBS2_WINDOW_RECORD_SIZE;
		const classOff = view.getUint16(base + 26, true);
		const titleOff = view.getUint16(base + 28, true);
		windows[i] = {
			hwnd: view.getUint32(base, true),
			parentHwnd: view.getUint32(base + 4, true),
			pid: view.getUint32(base + 8, true),
			tid: view.getUint32(base + 12, true),
			order: view.getUint16(base + 16, true),
			x: view.getInt16(base + 18, true),
			y: view.getInt16(base + 20, true),
			w: view.getUint16(base + 22, true),
			h: view.getUint16(base + 24, true),
			className: readInternedString(strTable, classOff),
			title: readInternedString(strTable, titleOff),
		};
	}

	const hotResumeApps: Vbs2HotResumeApp[] = new Array(appCount);
	for (let i = 0; i < appCount; i++) {
		const base = appsStart + i * VBS2_APP_RECORD_SIZE;
		const appIdOff = view.getUint16(base + 4, true);
		const sourcePeOff = view.getUint16(base + 6, true);
		const classOff = view.getUint16(base + 8, true);
		const titleOff = view.getUint16(base + 10, true);
		hotResumeApps[i] = {
			defaultHwnd: view.getUint32(base, true),
			appId: readInternedString(strTable, appIdOff),
			sourcePe: readInternedString(strTable, sourcePeOff),
			className: readInternedString(strTable, classOff),
			title: readInternedString(strTable, titleOff),
		};
	}

	const heapRegions: Vbs2HeapRegion[] = new Array(heapRegionCount);
	for (let i = 0; i < heapRegionCount; i++) {
		const span = heapSpans[i];
		heapRegions[i] = {
			regionId: span.regionId,
			ownerHwnd: span.ownerHwnd,
			baseAddr: span.baseAddr,
			flags: span.flags,
			name: readInternedString(strTable, span.nameOff),
			data: payload.slice(span.dataStart, span.dataEnd),
		};
	}

	return {
		edition,
		shellHandles,
		nextHwnd: header.nextHwnd,
		windows,
		hotResumeApps,
		heapRegions,
	};
}

export function decodeVbs2Snapshot(
	bytes: Uint8Array,
	decompressBrotli: (input: Uint8Array) => Uint8Array = brotliDecode,
): Vbs2Snapshot {
	const header = parseVbs2Header(bytes);
	const payloadEnd = VBS2_HEADER_SIZE + header.compressedLen;
	if (bytes.byteLength < payloadEnd) {
		throw new Error(
			`VBS2 payload truncated: got ${bytes.byteLength} bytes, need ${payloadEnd}`,
		);
	}
	const body = bytes.subarray(VBS2_HEADER_SIZE, payloadEnd);
	const payload = header.codec === VBS2_CODEC_BROTLI_11 ? decompressBrotli(body) : body;
	return decodeVbs2InnerPayload(header, payload);
}

export function resumeFullOsAndAppsFromVbs2(
	bytes: Uint8Array,
	decompressBrotli: (input: Uint8Array) => Uint8Array = brotliDecode,
): Vbs2FullResumeState {
	const snapshot = decodeVbs2Snapshot(bytes, decompressBrotli);
	const windowsByHwnd = new Map<number, Vbs2WindowRecord>();
	for (const win of snapshot.windows) {
		windowsByHwnd.set(win.hwnd, win);
	}

	const appsById = new Map<string, Vbs2HotResumeApp>();
	const appsByHwnd = new Map<number, Vbs2HotResumeApp>();
	for (const app of snapshot.hotResumeApps) {
		appsById.set(app.appId, app);
		appsByHwnd.set(app.defaultHwnd, app);
	}

	const heapByOwnerHwnd = new Map<number, Vbs2HeapRegion>();
	const heapByName = new Map<string, Vbs2HeapRegion>();
	const heapByRegionId = new Map<number, Vbs2HeapRegion>();
	let firstPartyHeapCount = 0;
	let thirdPartyHeapCount = 0;
	let kernelHeapCount = 0;
	let totalHeapBytes = 0;

	for (const region of snapshot.heapRegions) {
		heapByOwnerHwnd.set(region.ownerHwnd, region);
		heapByName.set(region.name, region);
		heapByRegionId.set(region.regionId, region);
		if ((region.flags & VBS2_HEAP_FLAG_FIRST_PARTY) !== 0) firstPartyHeapCount++;
		if ((region.flags & VBS2_HEAP_FLAG_THIRD_PARTY) !== 0) thirdPartyHeapCount++;
		if ((region.flags & VBS2_HEAP_FLAG_KERNEL_HEAP) !== 0) kernelHeapCount++;
		totalHeapBytes += region.data.byteLength;
	}

	return {
		snapshot,
		edition: snapshot.edition,
		shellHandles: snapshot.shellHandles,
		nextHwnd: snapshot.nextHwnd,
		windows: snapshot.windows,
		windowsByHwnd,
		hotResumeApps: snapshot.hotResumeApps,
		appsById,
		appsByHwnd,
		heapRegions: snapshot.heapRegions,
		heapByOwnerHwnd,
		heapByName,
		heapByRegionId,
		firstPartyHeapCount,
		thirdPartyHeapCount,
		kernelHeapCount,
		totalHeapBytes,
	};
}
