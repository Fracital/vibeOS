// TypeScript bridges to the vibe-gl, vibe-win, and vibe-io exports inside
// public/vibedos-wasm/vibe-hot.wasm (loaded by src/dos/vibeHot.ts).
// Every bridge returns null when WASM is not yet loaded or disabled so callers
// can transparently fall back to their pure TypeScript implementations.

import { getVibeHotExports, type VibeHotExports } from '../../dos/vibeHot';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function withScratchBytes<T>(
	ex: VibeHotExports,
	input: Uint8Array,
	fn: (ptr: number, len: number) => T,
): T {
	const len = input.byteLength;
	if (len === 0) {
		return fn(0, 0);
	}
	const ptr = ex.hot_alloc(len) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, ptr, len).set(input);
		return fn(ptr, len);
	} finally {
		ex.hot_free(ptr, len);
	}
}

function readResultBytes(ex: VibeHotExports, len: number): Uint8Array | null {
	if (len < 0 || !ex.hot_result_ptr) return null;
	if (len === 0) return new Uint8Array(0);
	const ptr = ex.hot_result_ptr() >>> 0;
	const out = new Uint8Array(len);
	out.set(new Uint8Array(ex.memory.buffer, ptr, len));
	return out;
}

function readResultString(ex: VibeHotExports, len: number): string | null {
	const bytes = readResultBytes(ex, len);
	if (!bytes) return null;
	return textDecoder.decode(bytes);
}

// ---------------------------------------------------------------------------
// vibe-gl bridges: binary GPU stream optimization & shader transpilation
// ---------------------------------------------------------------------------

export interface HotGlOptStats {
	opsBefore: number;
	opsAfter: number;
	redundantStatesRemoved: number;
	deadStatesRemoved: number;
	drawsMerged: number;
	uniformBlocksFolded: number;
}

export type HotGlShaderStage = 'vertex' | 'fragment';
export type HotGlShaderTarget = 'wgsl' | 'glsl_es300';

export interface HotGlFixedFunctionKey {
	textured?: boolean;
	lighting?: boolean;
	fog?: boolean;
	alphaTest?: boolean;
	/** 0=Never, 1=Less, 2=Equal, 3=LessEqual, 4=Greater, 5=NotEqual, 6=GreaterEqual, 7=Always */
	alphaFunc?: number;
	vertexColor?: boolean;
	flatShading?: boolean;
}

export function hotGlOptimizeStream(
	streamBytes: Uint8Array,
): { bytes: Uint8Array; stats: HotGlOptStats } | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_gl_optimize_stream || !ex.hot_result_ptr) return null;

	const statsPtr = ex.hot_alloc_u32(6) >>> 0;
	try {
		const resLen = withScratchBytes(ex, streamBytes, (inPtr, inLen) =>
			ex.hot_gl_optimize_stream!(inPtr, inLen, statsPtr) | 0,
		);
		if (resLen < 0) return null;
		const outBytes = readResultBytes(ex, resLen);
		if (!outBytes) return null;
		const statsView = new Uint32Array(ex.memory.buffer, statsPtr, 6);
		return {
			bytes: outBytes,
			stats: {
				opsBefore: statsView[0],
				opsAfter: statsView[1],
				redundantStatesRemoved: statsView[2],
				deadStatesRemoved: statsView[3],
				drawsMerged: statsView[4],
				uniformBlocksFolded: statsView[5],
			},
		};
	} finally {
		ex.hot_free_u32(statsPtr, 6);
	}
}

export function hotGlTranspileGlsl(
	source: string,
	stage: HotGlShaderStage,
	target: HotGlShaderTarget,
): string | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_gl_transpile_glsl || !ex.hot_result_ptr) return null;

	const srcBytes = textEncoder.encode(source);
	const stageId = stage === 'vertex' ? 0 : 1;
	const targetId = target === 'wgsl' ? 0 : 1;
	const resLen = withScratchBytes(ex, srcBytes, (ptr, len) =>
		ex.hot_gl_transpile_glsl!(ptr, len, stageId, targetId) | 0,
	);
	return readResultString(ex, resLen);
}

export function hotGlFixedFunctionShader(
	key: HotGlFixedFunctionKey,
	stage: HotGlShaderStage,
	target: HotGlShaderTarget,
): string | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_gl_fixed_function_shader || !ex.hot_result_ptr) return null;

	const keyBits =
		(key.textured ? 1 << 0 : 0) |
		(key.lighting ? 1 << 1 : 0) |
		(key.fog ? 1 << 2 : 0) |
		(key.alphaTest ? 1 << 3 : 0) |
		(key.vertexColor ? 1 << 4 : 0) |
		(key.flatShading ? 1 << 5 : 0);
	const alphaFunc = key.alphaFunc ?? 7;
	const stageId = stage === 'vertex' ? 0 : 1;
	const targetId = target === 'wgsl' ? 0 : 1;
	const resLen = ex.hot_gl_fixed_function_shader(keyBits, alphaFunc, stageId, targetId) | 0;
	return readResultString(ex, resLen);
}

// ---------------------------------------------------------------------------
// vibe-win bridges: DWM compositor, WinINet URL, SetupAPI INF, Help, MSVCRT
// ---------------------------------------------------------------------------

export const HOT_DWM_PROFILE = {
	Win31: 0,
	Classic95: 1,
	Classic98: 2,
	Classic2k: 3,
	LunaBlue: 4,
	LunaOlive: 5,
	LunaSilver: 6,
	AeroGlass: 7,
	Metro81: 8,
	Fluent10: 9,
	Mica11: 10,
} as const;

export const HOT_DWM_SURFACE_FLAG = {
	Visible: 1 << 0,
	Active: 1 << 1,
	Decorated: 1 << 2,
	BlurBehind: 1 << 3,
	DarkMode: 1 << 4,
	Minimized: 1 << 5,
	Maximized: 1 << 6,
	Cloaked: 1 << 7,
} as const;

export interface HotDwmSurfaceDesc {
	hwnd: number;
	left: number;
	top: number;
	right: number;
	bottom: number;
	zOrder: number;
	opacity?: number;
	flags?: number;
	clientWidth: number;
	clientHeight: number;
	pixels?: Uint8Array;
}

export class HotDwmCompositor {
	private handle: number;
	readonly width: number;
	readonly height: number;

	private constructor(handle: number, width: number, height: number) {
		this.handle = handle;
		this.width = width;
		this.height = height;
	}

	static create(width: number, height: number, profile: number = HOT_DWM_PROFILE.AeroGlass): HotDwmCompositor | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_create) return null;
		const handle = ex.hot_dwm_create(width >>> 0, height >>> 0, profile >>> 0) >>> 0;
		if (handle === 0) return null;
		return new HotDwmCompositor(handle, width >>> 0, height >>> 0);
	}

	upsertSurface(desc: HotDwmSurfaceDesc): boolean {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_upsert_surface || this.handle === 0) return false;
		const flags = desc.flags ?? (HOT_DWM_SURFACE_FLAG.Visible | HOT_DWM_SURFACE_FLAG.Decorated);
		const opacity = (desc.opacity ?? 255) & 0xff;
		const pixels = desc.pixels ?? new Uint8Array(0);
		const rc = withScratchBytes(ex, pixels, (ptr, len) =>
			ex.hot_dwm_upsert_surface!(
				this.handle,
				desc.hwnd >>> 0,
				desc.left | 0,
				desc.top | 0,
				desc.right | 0,
				desc.bottom | 0,
				desc.zOrder | 0,
				opacity,
				flags >>> 0,
				ptr,
				len,
				desc.clientWidth >>> 0,
				desc.clientHeight >>> 0,
			) | 0,
		);
		return rc === 0;
	}

	removeSurface(hwnd: number): boolean {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_remove_surface || this.handle === 0) return false;
		return (ex.hot_dwm_remove_surface(this.handle, hwnd >>> 0) | 0) === 1;
	}

	markDirty(left: number, top: number, right: number, bottom: number): void {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_mark_dirty || this.handle === 0) return;
		ex.hot_dwm_mark_dirty(this.handle, left | 0, top | 0, right | 0, bottom | 0);
	}

	/**
	 * Composites dirty rectangles and returns a copy of the RGBA32 framebuffer.
	 * Use `composeIntoView()` for zero-copy reading before any WASM allocation.
	 */
	compose(): Uint8Array | null {
		const view = this.composeView();
		return view ? view.slice() : null;
	}

	/** Zero-copy view into WASM linear memory (valid until next WASM allocation/growth). */
	composeView(): Uint8Array | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_compose || !ex.hot_dwm_fb_ptr || this.handle === 0) return null;
		const len = ex.hot_dwm_compose(this.handle) >>> 0;
		const ptr = ex.hot_dwm_fb_ptr(this.handle) >>> 0;
		if (ptr === 0 || len === 0) return null;
		return new Uint8Array(ex.memory.buffer, ptr, len);
	}

	destroy(): void {
		const ex = getVibeHotExports();
		if (ex && ex.hot_dwm_destroy && this.handle !== 0) {
			ex.hot_dwm_destroy(this.handle);
		}
		this.handle = 0;
	}
}

export interface HotCrackedUrl {
	schemeId: number;
	port: number;
	explicitPort: boolean;
	scheme: string;
	host: string;
	user: string;
	password: string;
	path: string;
	query: string;
	fragment: string;
}

export function hotWininetCrackUrl(url: string, flags = 0): HotCrackedUrl | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_wininet_crack_url || !ex.hot_result_ptr) return null;

	const urlBytes = textEncoder.encode(url);
	const resLen = withScratchBytes(ex, urlBytes, (ptr, len) =>
		ex.hot_wininet_crack_url!(ptr, len, flags >>> 0) | 0,
	);
	const buf = readResultBytes(ex, resLen);
	if (!buf || buf.byteLength < 8) return null;

	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const schemeId = dv.getInt32(0, true);
	const port = dv.getUint16(4, true);
	const explicitPort = buf[6] !== 0;
	let pos = 8;
	const readStr = (): string => {
		const slen = dv.getUint32(pos, true);
		pos += 4;
		const s = textDecoder.decode(buf.subarray(pos, pos + slen));
		pos += slen;
		return s;
	};
	return {
		schemeId,
		port,
		explicitPort,
		scheme: readStr(),
		host: readStr(),
		user: readStr(),
		password: readStr(),
		path: readStr(),
		query: readStr(),
		fragment: readStr(),
	};
}

export function hotWininetCanonicalizeUrl(url: string, flags = 0): string | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_wininet_canonicalize_url || !ex.hot_result_ptr) return null;

	const urlBytes = textEncoder.encode(url);
	const resLen = withScratchBytes(ex, urlBytes, (ptr, len) =>
		ex.hot_wininet_canonicalize_url!(ptr, len, flags >>> 0) | 0,
	);
	return readResultString(ex, resLen);
}

export function hotWininetCombineUrl(base: string, relative: string, flags = 0): string | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_wininet_combine_url || !ex.hot_result_ptr) return null;

	const baseBytes = textEncoder.encode(base);
	const relBytes = textEncoder.encode(relative);
	const resLen = withScratchBytes(ex, baseBytes, (basePtr, baseLen) =>
		withScratchBytes(ex, relBytes, (relPtr, relLen) =>
			ex.hot_wininet_combine_url!(basePtr, baseLen, relPtr, relLen, flags >>> 0) | 0,
		),
	);
	return readResultString(ex, resLen);
}

export interface HotInfLine {
	key: string | null;
	fields: string[];
}

export interface HotInfSection {
	name: string;
	lines: HotInfLine[];
}

export function hotSetupParseInf(bytes: Uint8Array): HotInfSection[] | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_setup_parse_inf || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, bytes, (ptr, len) =>
		ex.hot_setup_parse_inf!(ptr, len) | 0,
	);
	const buf = readResultBytes(ex, resLen);
	if (!buf || buf.byteLength < 4) return null;

	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	let pos = 0;
	const readStr = (): string => {
		const slen = dv.getUint32(pos, true);
		pos += 4;
		const s = textDecoder.decode(buf.subarray(pos, pos + slen));
		pos += slen;
		return s;
	};
	const numSections = dv.getUint32(pos, true);
	pos += 4;
	const sections: HotInfSection[] = [];
	for (let i = 0; i < numSections; i++) {
		const name = readStr();
		const numLines = dv.getUint32(pos, true);
		pos += 4;
		const lines: HotInfLine[] = [];
		for (let j = 0; j < numLines; j++) {
			const hasKey = buf[pos++] !== 0;
			const key = hasKey ? readStr() : null;
			const numFields = dv.getUint32(pos, true);
			pos += 4;
			const fields: string[] = [];
			for (let k = 0; k < numFields; k++) {
				fields.push(readStr());
			}
			lines.push({ key, fields });
		}
		sections.push({ name, lines });
	}
	return sections;
}

export interface HotChmHeader {
	version: number;
	headerLen: number;
	timestamp: number;
	langId: number;
	sec0Offset: bigint;
	sec0Len: bigint;
	dirOffset: bigint;
	dataOffset: bigint;
}

export function hotHelpParseChmHeader(data: Uint8Array): HotChmHeader | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_help_parse_chm_header) return null;

	const outPtr = ex.hot_alloc(64) >>> 0;
	try {
		const rc = withScratchBytes(ex, data, (ptr, len) =>
			ex.hot_help_parse_chm_header!(ptr, len, outPtr) | 0,
		);
		if (rc !== 0) return null;
		const dv = new DataView(ex.memory.buffer, outPtr, 64);
		return {
			version: Number(dv.getBigUint64(0, true)),
			headerLen: Number(dv.getBigUint64(8, true)),
			timestamp: Number(dv.getBigUint64(16, true)),
			langId: Number(dv.getBigUint64(24, true)),
			sec0Offset: dv.getBigUint64(32, true),
			sec0Len: dv.getBigUint64(40, true),
			dirOffset: dv.getBigUint64(48, true),
			dataOffset: dv.getBigUint64(56, true),
		};
	} finally {
		ex.hot_free(outPtr, 64);
	}
}

export interface HotHlpHeader {
	magic: number;
	directoryStart: number;
	firstFreeBlock: number;
	entireFileSize: number;
}

export function hotHelpParseHlpHeader(data: Uint8Array): HotHlpHeader | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_help_parse_hlp_header) return null;

	const outPtr = ex.hot_alloc_u32(4) >>> 0;
	try {
		const rc = withScratchBytes(ex, data, (ptr, len) =>
			ex.hot_help_parse_hlp_header!(ptr, len, outPtr) | 0,
		);
		if (rc !== 0) return null;
		const u32 = new Uint32Array(ex.memory.buffer, outPtr, 4);
		return {
			magic: u32[0],
			directoryStart: u32[1],
			firstFreeBlock: u32[2] | 0,
			entireFileSize: u32[3],
		};
	} finally {
		ex.hot_free_u32(outPtr, 4);
	}
}

export function hotHelpZeckDecompress(data: Uint8Array): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_help_zeck_decompress || !ex.hot_result_ptr) return null;
	const resLen = withScratchBytes(ex, data, (ptr, len) =>
		ex.hot_help_zeck_decompress!(ptr, len) | 0,
	);
	return readResultBytes(ex, resLen);
}

export function hotMsvcrtMultiByteToWideChar(
	codePage: number,
	flags: number,
	input: Uint8Array,
): Uint16Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_msvcrt_mb_to_wc || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, input, (ptr, len) =>
		ex.hot_msvcrt_mb_to_wc!(codePage >>> 0, flags >>> 0, ptr, len) | 0,
	);
	const bytes = readResultBytes(ex, resLen);
	if (!bytes || (bytes.byteLength & 1) !== 0) return null;
	return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
}

export function hotMsvcrtWideCharToMultiByte(
	codePage: number,
	flags: number,
	input: Uint16Array,
	defaultChar = -1,
): { bytes: Uint8Array; usedDefault: boolean } | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_msvcrt_wc_to_mb || !ex.hot_result_ptr) return null;

	const inBytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
	const usedPtr = ex.hot_alloc_u32(1) >>> 0;
	try {
		const resLen = withScratchBytes(ex, inBytes, (ptr, len) =>
			ex.hot_msvcrt_wc_to_mb!(
				codePage >>> 0,
				flags >>> 0,
				ptr,
				len,
				defaultChar | 0,
				usedPtr,
			) | 0,
		);
		const bytes = readResultBytes(ex, resLen);
		if (!bytes) return null;
		const usedDefault = new Uint32Array(ex.memory.buffer, usedPtr, 1)[0] !== 0;
		return { bytes, usedDefault };
	} finally {
		ex.hot_free_u32(usedPtr, 1);
	}
}

// ---------------------------------------------------------------------------
// vibe-io bridges: Wisp v2.1 + VLAN 0xE6, CRC32, MBR, FAT BPB, NTFS helpers
// ---------------------------------------------------------------------------

export function hotWispEncodeConnect(
	streamId: number,
	streamType: number,
	port: number,
	host: string,
): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_encode_connect || !ex.hot_result_ptr) return null;

	const hostBytes = textEncoder.encode(host);
	const resLen = withScratchBytes(ex, hostBytes, (ptr, len) =>
		ex.hot_net_pkt_encode_connect!(streamId >>> 0, streamType >>> 0, port & 0xffff, ptr, len) | 0,
	);
	return readResultBytes(ex, resLen);
}

export function hotWispEncodeData(streamId: number, payload: Uint8Array): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_encode_data || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, payload, (ptr, len) =>
		ex.hot_net_pkt_encode_data!(streamId >>> 0, ptr, len) | 0,
	);
	return readResultBytes(ex, resLen);
}

export function hotWispEncodeClose(streamId: number, reason: number): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_encode_close || !ex.hot_result_ptr) return null;

	const resLen = ex.hot_net_pkt_encode_close(streamId >>> 0, reason & 0xff) | 0;
	return readResultBytes(ex, resLen);
}

export function hotWispEncodeVlanJoin(
	room: string,
	name: string,
	clientKey: Uint8Array,
): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_encode_vlan_join || !ex.hot_result_ptr) return null;

	const roomBytes = textEncoder.encode(room);
	const nameBytes = textEncoder.encode(name);
	const resLen = withScratchBytes(ex, roomBytes, (rPtr, rLen) =>
		withScratchBytes(ex, nameBytes, (nPtr, nLen) =>
			withScratchBytes(ex, clientKey, (kPtr, kLen) =>
				ex.hot_net_pkt_encode_vlan_join!(rPtr, rLen, nPtr, nLen, kPtr, kLen) | 0,
			),
		),
	);
	return readResultBytes(ex, resLen);
}

export function hotWispEncodeVlanListen(proto: number, port: number): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_encode_vlan_listen || !ex.hot_result_ptr) return null;

	const resLen = ex.hot_net_pkt_encode_vlan_listen(proto >>> 0, port & 0xffff) | 0;
	return readResultBytes(ex, resLen);
}

export interface HotWispDecodedPacket {
	tag: number;
	streamId: number;
	field1: number;
	field2: number;
	payload: Uint8Array;
}

export function hotWispDecodePacket(pkt: Uint8Array): HotWispDecodedPacket | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_decode || !ex.hot_result_ptr) return null;

	const metaPtr = ex.hot_alloc_u32(4) >>> 0;
	try {
		const resLen = withScratchBytes(ex, pkt, (ptr, len) =>
			ex.hot_net_pkt_decode!(ptr, len, metaPtr) | 0,
		);
		const payload = readResultBytes(ex, resLen);
		if (!payload) return null;
		const meta = new Uint32Array(ex.memory.buffer, metaPtr, 4);
		return {
			tag: meta[0],
			streamId: meta[1],
			field1: meta[2],
			field2: meta[3],
			payload,
		};
	} finally {
		ex.hot_free_u32(metaPtr, 4);
	}
}

export interface HotVlanAccept {
	streamId: number;
	proto: number;
	srcVip: number;
	srcPort: number;
	dstVip: number;
	dstPort: number;
}

export function hotWispDecodeVlanAccept(
	streamId: number,
	op: number,
	body: Uint8Array,
): HotVlanAccept | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_net_pkt_decode_vlan_accept) return null;

	const outPtr = ex.hot_alloc_u32(6) >>> 0;
	try {
		const rc = withScratchBytes(ex, body, (ptr, len) =>
			ex.hot_net_pkt_decode_vlan_accept!(streamId >>> 0, op & 0xff, ptr, len, outPtr) | 0,
		);
		if (rc !== 0) return null;
		const u32 = new Uint32Array(ex.memory.buffer, outPtr, 6);
		return {
			streamId: u32[0],
			proto: u32[1],
			srcVip: u32[2],
			srcPort: u32[3],
			dstVip: u32[4],
			dstPort: u32[5],
		};
	} finally {
		ex.hot_free_u32(outPtr, 6);
	}
}

export function hotIoCrc32Ieee(data: Uint8Array): number | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_io_crc32_ieee) return null;
	return withScratchBytes(ex, data, (ptr, len) => ex.hot_io_crc32_ieee!(ptr, len) >>> 0);
}

export interface HotMbrEntry {
	status: number;
	partitionType: number;
	startLba: bigint;
	sectorCount: bigint;
}

export interface HotMbrTable {
	diskSignature: number;
	isProtectiveGpt: boolean;
	nonEmptyCount: number;
	primary: HotMbrEntry[];
}

export function hotIoParseMbr(sector: Uint8Array): HotMbrTable | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_io_parse_mbr) return null;

	const outBytes = 18 * 8;
	const outPtr = ex.hot_alloc(outBytes) >>> 0;
	try {
		const count = withScratchBytes(ex, sector, (ptr, len) =>
			ex.hot_io_parse_mbr!(ptr, len, outPtr) | 0,
		);
		if (count < 0) return null;
		const dv = new DataView(ex.memory.buffer, outPtr, outBytes);
		const diskSignature = Number(dv.getBigUint64(0, true)) >>> 0;
		const isProtectiveGpt = dv.getBigUint64(8, true) !== 0n;
		const primary: HotMbrEntry[] = [];
		for (let i = 0; i < 4; i++) {
			const off = (2 + i * 4) * 8;
			primary.push({
				status: Number(dv.getBigUint64(off, true)),
				partitionType: Number(dv.getBigUint64(off + 8, true)),
				startLba: dv.getBigUint64(off + 16, true),
				sectorCount: dv.getBigUint64(off + 24, true),
			});
		}
		return { diskSignature, isProtectiveGpt, nonEmptyCount: count, primary };
	} finally {
		ex.hot_free(outPtr, outBytes);
	}
}

export interface HotFatBpb {
	fatType: 12 | 16 | 32;
	bytesPerSector: number;
	sectorsPerCluster: number;
	clusterBytes: number;
	reservedSectors: number;
	numFats: number;
	rootEntryCount: number;
	totalSectors: number;
	fatSizeSectors: number;
	rootDirSectors: number;
	firstDataSector: number;
	rootCluster: number;
	volumeLabel: string;
}

export function hotIoParseFatBpb(bootSector: Uint8Array): HotFatBpb | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_io_parse_fat_bpb || !ex.hot_result_ptr) return null;

	const outPtr = ex.hot_alloc_u32(12) >>> 0;
	try {
		const labelLen = withScratchBytes(ex, bootSector, (ptr, len) =>
			ex.hot_io_parse_fat_bpb!(ptr, len, outPtr) | 0,
		);
		if (labelLen < 0) return null;
		const volumeLabel = readResultString(ex, labelLen) ?? '';
		const u32 = new Uint32Array(ex.memory.buffer, outPtr, 12);
		return {
			fatType: u32[0] as 12 | 16 | 32,
			bytesPerSector: u32[1],
			sectorsPerCluster: u32[2],
			clusterBytes: u32[3],
			reservedSectors: u32[4],
			numFats: u32[5],
			rootEntryCount: u32[6],
			totalSectors: u32[7],
			fatSizeSectors: u32[8],
			rootDirSectors: u32[9],
			firstDataSector: u32[10],
			rootCluster: u32[11],
			volumeLabel,
		};
	} finally {
		ex.hot_free_u32(outPtr, 12);
	}
}

export interface HotNtfsBoot {
	bytesPerSector: number;
	sectorsPerCluster: number;
	clusterBytes: number;
	totalSectors: bigint;
	mftLcn: bigint;
	mftMirrLcn: bigint;
	recordBytes: number;
	indexBytes: number;
	volumeSerial: bigint;
}

export function hotIoParseNtfsBoot(bootSector: Uint8Array): HotNtfsBoot | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_io_parse_ntfs_boot) return null;

	const outBytes = 9 * 8;
	const outPtr = ex.hot_alloc(outBytes) >>> 0;
	try {
		const rc = withScratchBytes(ex, bootSector, (ptr, len) =>
			ex.hot_io_parse_ntfs_boot!(ptr, len, outPtr) | 0,
		);
		if (rc !== 0) return null;
		const dv = new DataView(ex.memory.buffer, outPtr, outBytes);
		return {
			bytesPerSector: Number(dv.getBigUint64(0, true)),
			sectorsPerCluster: Number(dv.getBigUint64(8, true)),
			clusterBytes: Number(dv.getBigUint64(16, true)),
			totalSectors: dv.getBigUint64(24, true),
			mftLcn: dv.getBigUint64(32, true),
			mftMirrLcn: dv.getBigUint64(40, true),
			recordBytes: Number(dv.getBigUint64(48, true)),
			indexBytes: Number(dv.getBigUint64(56, true)),
			volumeSerial: dv.getBigUint64(64, true),
		};
	} finally {
		ex.hot_free(outPtr, outBytes);
	}
}

export interface HotNtfsDataRun {
	vcn: bigint;
	lcn: bigint | null;
	length: bigint;
}

export function hotIoNtfsDecodeRuns(runs: Uint8Array, startVcn = 0n): HotNtfsDataRun[] | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_io_ntfs_decode_runs || !ex.hot_result_ptr) return null;

	const count = withScratchBytes(ex, runs, (ptr, len) =>
		ex.hot_io_ntfs_decode_runs!(ptr, len, startVcn) | 0,
	);
	if (count < 0) return null;
	const buf = readResultBytes(ex, count * 24);
	if (!buf) return null;
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const out: HotNtfsDataRun[] = [];
	const SPARSE = 0xffff_ffff_ffff_ffffn;
	for (let i = 0; i < count; i++) {
		const off = i * 24;
		const vcn = dv.getBigUint64(off, true);
		const rawLcn = dv.getBigUint64(off + 8, true);
		const length = dv.getBigUint64(off + 16, true);
		out.push({ vcn, lcn: rawLcn === SPARSE ? null : rawLcn, length });
	}
	return out;
}

export function hotIoNtfsLznt1Decompress(input: Uint8Array): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_io_ntfs_lznt1_decompress || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, input, (ptr, len) =>
		ex.hot_io_ntfs_lznt1_decompress!(ptr, len) | 0,
	);
	return readResultBytes(ex, resLen);
}

// ---------------------------------------------------------------------------
// vibe-win NT executive bridges: Crypto, SearchIndexer, WMI, WOW64, SCM, Boot
// ---------------------------------------------------------------------------

export function hotCryptoSha256(data: Uint8Array): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_crypto_sha256 || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, data, (ptr, len) => ex.hot_crypto_sha256!(ptr, len) | 0);
	return readResultBytes(ex, resLen);
}

export function hotCryptoHmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_crypto_hmac_sha256 || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, key, (kPtr, kLen) =>
		withScratchBytes(ex, data, (dPtr, dLen) =>
			ex.hot_crypto_hmac_sha256!(kPtr, kLen, dPtr, dLen) | 0,
		),
	);
	return readResultBytes(ex, resLen);
}

export function hotCryptoAes256CbcEncrypt(
	key: Uint8Array,
	iv: Uint8Array,
	plaintext: Uint8Array,
): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_crypto_aes256_cbc_encrypt || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, key, (kPtr, kLen) =>
		withScratchBytes(ex, iv, (ivPtr, ivLen) =>
			withScratchBytes(ex, plaintext, (ptPtr, ptLen) =>
				ex.hot_crypto_aes256_cbc_encrypt!(kPtr, kLen, ivPtr, ivLen, ptPtr, ptLen) | 0,
			),
		),
	);
	return readResultBytes(ex, resLen);
}

export function hotCryptoAes256CbcDecrypt(
	key: Uint8Array,
	iv: Uint8Array,
	ciphertext: Uint8Array,
): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_crypto_aes256_cbc_decrypt || !ex.hot_result_ptr) return null;

	const resLen = withScratchBytes(ex, key, (kPtr, kLen) =>
		withScratchBytes(ex, iv, (ivPtr, ivLen) =>
			withScratchBytes(ex, ciphertext, (ctPtr, ctLen) =>
				ex.hot_crypto_aes256_cbc_decrypt!(kPtr, kLen, ivPtr, ivLen, ctPtr, ctLen) | 0,
			),
		),
	);
	return readResultBytes(ex, resLen);
}

export interface HotDpapiUnprotected {
	data: Uint8Array;
	description: string;
	flags: number;
}

export function hotCryptoDpapiProtect(
	data: Uint8Array,
	description = '',
	entropy: Uint8Array | null = null,
	flags = 0,
): Uint8Array | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_crypto_dpapi_protect || !ex.hot_result_ptr) return null;

	const descBytes = textEncoder.encode(description);
	const entBytes = entropy ?? new Uint8Array(0);
	const resLen = withScratchBytes(ex, data, (dPtr, dLen) =>
		withScratchBytes(ex, descBytes, (descPtr, descLen) =>
			withScratchBytes(ex, entBytes, (ePtr, eLen) =>
				ex.hot_crypto_dpapi_protect!(dPtr, dLen, descPtr, descLen, ePtr, eLen, flags >>> 0) | 0,
			),
		),
	);
	return readResultBytes(ex, resLen);
}

export function hotCryptoDpapiUnprotect(
	blob: Uint8Array,
	entropy: Uint8Array | null = null,
	flags = 0,
): HotDpapiUnprotected | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_crypto_dpapi_unprotect || !ex.hot_result_ptr) return null;

	const entBytes = entropy ?? new Uint8Array(0);
	const resLen = withScratchBytes(ex, blob, (bPtr, bLen) =>
		withScratchBytes(ex, entBytes, (ePtr, eLen) =>
			ex.hot_crypto_dpapi_unprotect!(bPtr, bLen, ePtr, eLen, flags >>> 0) | 0,
		),
	);
	const buf = readResultBytes(ex, resLen);
	if (!buf || buf.byteLength < 12) return null;

	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const outFlags = dv.getUint32(0, true);
	const descLen = dv.getUint32(4, true);
	if (8 + descLen + 4 > buf.byteLength) return null;
	const description = textDecoder.decode(buf.subarray(8, 8 + descLen));
	const dataOff = 8 + descLen;
	const dataLen = dv.getUint32(dataOff, true);
	if (dataOff + 4 + dataLen > buf.byteLength) return null;
	const data = buf.slice(dataOff + 4, dataOff + 4 + dataLen);
	return { data, description, flags: outFlags };
}

export const HOT_SEARCH_CATEGORY = {
	Apps: 0,
	Files: 1,
	Settings: 2,
	ControlPanel: 3,
	StartMenu: 4,
} as const;

export interface HotSearchDocumentInput {
	id: string;
	title: string;
	subtitle?: string;
	keywords?: string[];
	category?: number;
	target: string;
	useCount?: number;
	lastUsedMs?: bigint | number;
}

export interface HotSearchHit {
	id: string;
	title: string;
	subtitle: string;
	category: 'Apps' | 'Files' | 'Settings' | 'ControlPanel' | 'StartMenu';
	target: string;
	score: number;
}

export class HotSearchIndexer {
	private handle: number;

	private constructor(handle: number) {
		this.handle = handle;
	}

	static create(withDefaults = true): HotSearchIndexer | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_search_create) return null;
		const handle = ex.hot_search_create(withDefaults ? 1 : 0) >>> 0;
		if (handle === 0) return null;
		return new HotSearchIndexer(handle);
	}

	upsert(doc: HotSearchDocumentInput): number | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_search_upsert || this.handle === 0) return null;

		const idBytes = textEncoder.encode(doc.id);
		const titleBytes = textEncoder.encode(doc.title);
		const subBytes = textEncoder.encode(doc.subtitle ?? '');
		const kwBytes = textEncoder.encode((doc.keywords ?? []).join('\n'));
		const targetBytes = textEncoder.encode(doc.target);
		const cat = (doc.category ?? HOT_SEARCH_CATEGORY.Files) >>> 0;
		const useCount = (doc.useCount ?? 0) >>> 0;
		const lastUsedMs = BigInt(doc.lastUsedMs ?? 0);

		const count = withScratchBytes(ex, idBytes, (idPtr, idLen) =>
			withScratchBytes(ex, titleBytes, (tPtr, tLen) =>
				withScratchBytes(ex, subBytes, (sPtr, sLen) =>
					withScratchBytes(ex, kwBytes, (kPtr, kLen) =>
						withScratchBytes(ex, targetBytes, (tgPtr, tgLen) =>
							ex.hot_search_upsert!(
								this.handle,
								idPtr,
								idLen,
								tPtr,
								tLen,
								sPtr,
								sLen,
								kPtr,
								kLen,
								cat,
								tgPtr,
								tgLen,
								useCount,
								lastUsedMs,
							) | 0,
						),
					),
				),
			),
		);
		return count < 0 ? null : count;
	}

	query(
		text: string,
		limit = 10,
		categoryMask = 0,
		nowMs: bigint | number = 0n,
	): HotSearchHit[] | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_search_query || !ex.hot_result_ptr || this.handle === 0) return null;

		const qBytes = textEncoder.encode(text);
		const resLen = withScratchBytes(ex, qBytes, (qPtr, qLen) =>
			ex.hot_search_query!(
				this.handle,
				qPtr,
				qLen,
				limit >>> 0,
				categoryMask >>> 0,
				BigInt(nowMs),
			) | 0,
		);
		const json = readResultString(ex, resLen);
		if (json === null) return null;
		return JSON.parse(json) as HotSearchHit[];
	}

	destroy(): void {
		const ex = getVibeHotExports();
		if (ex && ex.hot_search_destroy && this.handle !== 0) {
			ex.hot_search_destroy(this.handle);
		}
		this.handle = 0;
	}
}

export interface HotWmiRow {
	className: string;
	namespace: string;
	properties: Record<string, null | boolean | number | string | string[] | number[]>;
}

export function hotWmiExecQuery(wql: string, namespace = 'root\\cimv2'): HotWmiRow[] | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_wmi_exec_query || !ex.hot_result_ptr) return null;

	const nsBytes = textEncoder.encode(namespace);
	const wqlBytes = textEncoder.encode(wql);
	const resLen = withScratchBytes(ex, nsBytes, (nsPtr, nsLen) =>
		withScratchBytes(ex, wqlBytes, (wPtr, wLen) =>
			ex.hot_wmi_exec_query!(nsPtr, nsLen, wPtr, wLen) | 0,
		),
	);
	const json = readResultString(ex, resLen);
	if (json === null) return null;
	return JSON.parse(json) as HotWmiRow[];
}

export const HOT_KEY_WOW64_64KEY = 0x0100;
export const HOT_KEY_WOW64_32KEY = 0x0200;

export function hotWow64RedirectFsPath(path: string, disabled = false): string | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_wow64_redirect_fs_path || !ex.hot_result_ptr) return null;

	const pathBytes = textEncoder.encode(path);
	const resLen = withScratchBytes(ex, pathBytes, (pPtr, pLen) =>
		ex.hot_wow64_redirect_fs_path!(pPtr, pLen, disabled ? 1 : 0) | 0,
	);
	return readResultString(ex, resLen);
}

export function hotWow64RedirectRegPath(
	path: string,
	isWow64 = true,
	samDesired = 0,
): string | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_wow64_redirect_reg_path || !ex.hot_result_ptr) return null;

	const pathBytes = textEncoder.encode(path);
	const resLen = withScratchBytes(ex, pathBytes, (pPtr, pLen) =>
		ex.hot_wow64_redirect_reg_path!(pPtr, pLen, isWow64 ? 1 : 0, samDesired >>> 0) | 0,
	);
	return readResultString(ex, resLen);
}

export interface HotScmBootWavePlan {
	waves: string[][];
	cycleWarnings: string[][];
	skippedDisabled: string[];
	missingDependencies: [string, string][];
}

export function hotScmPlanBootWaves(): HotScmBootWavePlan | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_scm_plan_boot_waves || !ex.hot_result_ptr) return null;

	const resLen = ex.hot_scm_plan_boot_waves() | 0;
	const json = readResultString(ex, resLen);
	if (json === null) return null;
	return JSON.parse(json) as HotScmBootWavePlan;
}

export const HOT_BOOT_ERA = {
	Win31: 0,
	Win95: 1,
	Win98: 2,
	WinMe: 3,
	WinNt4: 4,
	Win2k: 5,
	WinXp: 6,
	WinVista: 7,
	Win7: 8,
	Win81: 9,
	Win10: 10,
	Win11: 11,
	ReactOs: 12,
} as const;

export interface HotBootDisplayMode {
	width: number;
	height: number;
	bpp: number;
	refreshHz: number;
	driver: string;
}

export interface HotBootMountedVolume {
	driveLetter: string;
	label: string;
	filesystem: string;
	totalMb: number;
	freeMb: number;
	isSystem: boolean;
}

export interface HotBootServiceWave {
	wave: number;
	svchostGroups: string[];
	services: string[];
}

export interface HotBootStep {
	component: string;
	detail: string;
	elapsedUs: number;
}

export interface HotBootPhase {
	title: string;
	status: 'Completed' | 'Skipped' | 'Failed';
	elapsedUs: number;
	steps: HotBootStep[];
}

export interface HotBootReport {
	era: string;
	eraCode: number;
	computerName: string;
	bootloader: string;
	zeroGuestBytecode: boolean;
	shellExecutable: string;
	shellPid: number;
	dwmActive: boolean;
	taskbarLive: boolean;
	totalBootUs: number;
	languageIndicator: string;
	displayMode: HotBootDisplayMode;
	mountedVolumes: HotBootMountedVolume[];
	serviceWaves: HotBootServiceWave[];
	phases: HotBootPhase[];
}

export function hotBootPipelineRun(eraCode: number): HotBootReport | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_boot_pipeline_run || !ex.hot_result_ptr) return null;

	const resLen = ex.hot_boot_pipeline_run(eraCode >>> 0) | 0;
	const json = readResultString(ex, resLen);
	if (json === null) return null;
	return JSON.parse(json) as HotBootReport;
}

// ---------------------------------------------------------------------------
// vibe-win DWM exact, DWM API, and Explorer shell bridges (shell_dwm)
// ---------------------------------------------------------------------------

export const HOT_DWM_EXACT_STYLE = {
	AeroGlass7: 0,
	Acrylic10: 1,
	Mica11: 2,
	Classic: 3,
} as const;

export const HOT_DWM_BUTTON_STATE = {
	Normal: 0,
	Hover: 1,
	Pressed: 2,
	Disabled: 3,
} as const;

export const HOT_DWM_API_EDITION = {
	Vista: 0,
	Windows7: 1,
	Windows81: 2,
	Windows10: 3,
	Windows11: 4,
} as const;

export const HOT_DWM_ATTR_KIND = {
	Bool: 0,
	U32: 1,
	Color: 2,
} as const;

export const HOT_EXPLORER_EDITION = {
	Win31Progman: 0,
	Win95: 1,
	Win98: 2,
	WinMe: 3,
	WinNt4: 4,
	Win2000: 5,
	WinXpLuna: 6,
	Win7: 7,
	Win81: 8,
	Win10: 9,
	Win11: 10,
} as const;

export const HOT_TRAY_HIT_TARGET = {
	None: 0,
	StartButton: 1,
	TaskButton: 2,
	NotifyIcon: 3,
	Clock: 4,
	ShowDesktop: 5,
	TrayBackground: 6,
} as const;

export interface HotRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface HotLtrbRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface HotDwmFrameMetrics {
	cornerRadiusTop: number;
	cornerRadiusBottom: number;
	borderLeft: number;
	borderRight: number;
	borderBottom: number;
	titlebarHeight: number;
	clientRect: HotRect;
	minBtn: HotRect;
	maxBtn: HotRect;
	closeBtn: HotRect;
}

export interface HotDwmRenderFrameOptions {
	style: number;
	surfaceWidth: number;
	surfaceHeight: number;
	bounds: HotRect;
	active?: boolean;
	maximized?: boolean;
	darkMode?: boolean;
	hasMinimize?: boolean;
	hasMaximize?: boolean;
	minState?: number;
	maxState?: number;
	closeState?: number;
	titleWidth?: number;
	dirty?: HotRect | null;
}

/**
 * Runs 3-pass sliding-window separable box blur (`vibe_win::dwm_exact::aero_blur::box_blur_3pass_dirty`)
 * over `dirty` in `src` (RGBA32) and writes blurred pixels into `dst`.
 * Falls back to a copy of the dirty rect (returns `false`) when WASM is not loaded.
 */
export function hotDwmBlur3PassDirty(
	src: Uint8Array,
	dst: Uint8Array,
	width: number,
	height: number,
	dirty: HotRect,
	sigma = 5.0,
): boolean {
	const ex = getVibeHotExports();
	const byteLen = (width >>> 0) * (height >>> 0) * 4;
	if (
		!ex ||
		!ex.hot_dwm_blur_3pass_dirty ||
		byteLen === 0 ||
		src.byteLength < byteLen ||
		dst.byteLength < byteLen
	) {
		return false;
	}

	const srcPtr = ex.hot_alloc(byteLen) >>> 0;
	const dstPtr = ex.hot_alloc(byteLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, srcPtr, byteLen).set(src.subarray(0, byteLen));
		new Uint8Array(ex.memory.buffer, dstPtr, byteLen).set(dst.subarray(0, byteLen));
		const rc =
			ex.hot_dwm_blur_3pass_dirty(
				srcPtr,
				dstPtr,
				width >>> 0,
				height >>> 0,
				dirty.x | 0,
				dirty.y | 0,
				dirty.w | 0,
				dirty.h | 0,
				sigma,
			) | 0;
		if (rc !== 0) return false;
		dst.set(new Uint8Array(ex.memory.buffer, dstPtr, byteLen), 0);
		return true;
	} finally {
		ex.hot_free(dstPtr, byteLen);
		ex.hot_free(srcPtr, byteLen);
	}
}

/**
 * Renders a 1:1 Aero 7 / Acrylic 10 / Mica 11 / Classic window frame via
 * `vibe_win::dwm_exact::udwm_frame::render_window_frame` into `out`.
 * Returns the computed `HotDwmFrameMetrics`, or `null` if WASM is not loaded.
 */
export function hotDwmRenderFrame(
	backdrop: Uint8Array,
	out: Uint8Array,
	opts: HotDwmRenderFrameOptions,
): HotDwmFrameMetrics | null {
	const ex = getVibeHotExports();
	const byteLen = (opts.surfaceWidth >>> 0) * (opts.surfaceHeight >>> 0) * 4;
	if (
		!ex ||
		!ex.hot_dwm_render_frame ||
		byteLen === 0 ||
		backdrop.byteLength < byteLen ||
		out.byteLength < byteLen
	) {
		return null;
	}

	const flags =
		((opts.active ?? true) ? 1 << 0 : 0) |
		(opts.maximized ? 1 << 1 : 0) |
		(opts.darkMode ? 1 << 2 : 0) |
		((opts.hasMinimize ?? true) ? 1 << 3 : 0) |
		((opts.hasMaximize ?? true) ? 1 << 4 : 0);
	const btnStates =
		((opts.minState ?? 0) & 3) |
		(((opts.maxState ?? 0) & 3) << 2) |
		(((opts.closeState ?? 0) & 3) << 4);
	const dirty = opts.dirty ?? null;

	const bgPtr = ex.hot_alloc(byteLen) >>> 0;
	const outPtr = ex.hot_alloc(byteLen) >>> 0;
	const metricsPtr = ex.hot_alloc_u32(22) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, bgPtr, byteLen).set(backdrop.subarray(0, byteLen));
		new Uint8Array(ex.memory.buffer, outPtr, byteLen).set(out.subarray(0, byteLen));
		const rc =
			ex.hot_dwm_render_frame(
				opts.style >>> 0,
				bgPtr,
				outPtr,
				opts.surfaceWidth >>> 0,
				opts.surfaceHeight >>> 0,
				opts.bounds.x | 0,
				opts.bounds.y | 0,
				opts.bounds.w | 0,
				opts.bounds.h | 0,
				flags >>> 0,
				btnStates >>> 0,
				(opts.titleWidth ?? 140) >>> 0,
				dirty ? dirty.x | 0 : 0,
				dirty ? dirty.y | 0 : 0,
				dirty ? dirty.w | 0 : 0,
				dirty ? dirty.h | 0 : 0,
				metricsPtr,
			) | 0;
		if (rc !== 0) return null;
		out.set(new Uint8Array(ex.memory.buffer, outPtr, byteLen), 0);
		const m = new Int32Array(ex.memory.buffer, metricsPtr, 22);
		return {
			cornerRadiusTop: m[0],
			cornerRadiusBottom: m[1],
			borderLeft: m[2],
			borderRight: m[3],
			borderBottom: m[4],
			titlebarHeight: m[5],
			clientRect: { x: m[6], y: m[7], w: m[8], h: m[9] },
			minBtn: { x: m[10], y: m[11], w: m[12], h: m[13] },
			maxBtn: { x: m[14], y: m[15], w: m[16], h: m[17] },
			closeBtn: { x: m[18], y: m[19], w: m[20], h: m[21] },
		};
	} finally {
		ex.hot_free_u32(metricsPtr, 22);
		ex.hot_free(outPtr, byteLen);
		ex.hot_free(bgPtr, byteLen);
	}
}

export type HotDwmAttrValue =
	| { kind: 'bool'; value: boolean }
	| { kind: 'u32'; value: number }
	| { kind: 'rect'; value: HotLtrbRect }
	| { kind: 'color'; value: number };

export interface HotDwmAttrResult {
	hr: number;
	attr: HotDwmAttrValue | null;
}

export interface HotDwmDefWindowProcResult {
	handled: boolean;
	lresult: number;
}

/**
 * Stateful `vibe_win::dwm_api::CDesktopManager` handle over WASM.
 * Returns `null` from `create()` when WASM is not yet loaded.
 */
export class HotDwmDesktopManager {
	private handle: number;

	private constructor(handle: number) {
		this.handle = handle;
	}

	static create(
		edition: number = HOT_DWM_API_EDITION.Windows7,
		width = 1920,
		height = 1080,
	): HotDwmDesktopManager | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_api_create) return null;
		const handle = ex.hot_dwm_api_create(edition >>> 0, width | 0, height | 0) >>> 0;
		if (handle === 0) return null;
		return new HotDwmDesktopManager(handle);
	}

	registerWindow(
		hwnd: number | bigint,
		x: number,
		y: number,
		w: number,
		h: number,
		zOrder = 0,
	): boolean {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_api_register_window || this.handle === 0) return false;
		return (
			(ex.hot_dwm_api_register_window(
				this.handle,
				BigInt(hwnd),
				x | 0,
				y | 0,
				w | 0,
				h | 0,
				zOrder | 0,
			) |
				0) ===
			0
		);
	}

	enableComposition(action: number): number | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_api_enable_composition || this.handle === 0) return null;
		return ex.hot_dwm_api_enable_composition(this.handle, action >>> 0) | 0;
	}

	isCompositionEnabled(): boolean | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_is_composition_enabled || this.handle === 0) return null;
		const rc = ex.hot_dwm_is_composition_enabled(this.handle) | 0;
		return rc < 0 ? null : rc !== 0;
	}

	extendFrameIntoClientArea(
		hwnd: number | bigint,
		left: number,
		right: number,
		top: number,
		bottom: number,
	): number | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_extend_frame || this.handle === 0) return null;
		return (
			ex.hot_dwm_extend_frame(
				this.handle,
				BigInt(hwnd),
				left | 0,
				right | 0,
				top | 0,
				bottom | 0,
			) | 0
		);
	}

	setWindowAttribute(
		hwnd: number | bigint,
		attr: number,
		value: number | boolean,
		kind: number = typeof value === 'boolean' ? HOT_DWM_ATTR_KIND.Bool : HOT_DWM_ATTR_KIND.U32,
	): number | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_set_attr || this.handle === 0) return null;
		const rawVal = typeof value === 'boolean' ? (value ? 1 : 0) : value >>> 0;
		return ex.hot_dwm_set_attr(this.handle, BigInt(hwnd), attr >>> 0, kind >>> 0, rawVal) | 0;
	}

	getWindowAttribute(hwnd: number | bigint, attr: number): HotDwmAttrResult | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_get_attr || this.handle === 0) return null;
		const outPtr = ex.hot_alloc_u32(5) >>> 0;
		try {
			const hr = ex.hot_dwm_get_attr(this.handle, BigInt(hwnd), attr >>> 0, outPtr) | 0;
			if (hr < 0) return { hr, attr: null };
			const out = new Int32Array(ex.memory.buffer, outPtr, 5);
			const kind = out[0];
			if (kind === 0) {
				return { hr, attr: { kind: 'bool', value: out[1] !== 0 } };
			}
			if (kind === 1) {
				return { hr, attr: { kind: 'u32', value: out[1] >>> 0 } };
			}
			if (kind === 2) {
				return {
					hr,
					attr: {
						kind: 'rect',
						value: { left: out[1], top: out[2], right: out[3], bottom: out[4] },
					},
				};
			}
			return { hr, attr: { kind: 'color', value: out[1] >>> 0 } };
		} finally {
			ex.hot_free_u32(outPtr, 5);
		}
	}

	defWindowProc(
		hwnd: number | bigint,
		msg: number,
		wparam: number,
		lparam: number,
	): HotDwmDefWindowProcResult | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_dwm_def_window_proc || this.handle === 0) return null;
		const lresPtr = ex.hot_alloc_u32(1) >>> 0;
		try {
			const handled =
				(ex.hot_dwm_def_window_proc(
					this.handle,
					BigInt(hwnd),
					msg >>> 0,
					wparam >>> 0,
					lparam | 0,
					lresPtr,
				) |
					0) !==
				0;
			const lresult = new Int32Array(ex.memory.buffer, lresPtr, 1)[0];
			return { handled, lresult };
		} finally {
			ex.hot_free_u32(lresPtr, 1);
		}
	}

	destroy(): void {
		const ex = getVibeHotExports();
		if (ex && ex.hot_dwm_api_destroy && this.handle !== 0) {
			ex.hot_dwm_api_destroy(this.handle);
		}
		this.handle = 0;
	}
}

export interface HotTrayHitResult {
	kind: number;
	hwnd: bigint;
	uid: number;
}

export interface HotNotifyIconInput {
	message: number;
	ownerHwnd: number | bigint;
	uid: number;
	flags: number;
	callbackMessage?: number;
	iconHandle?: number | bigint;
	tip?: string;
	infoTitle?: string;
	infoText?: string;
}

export interface HotNotifyIconResult {
	handled: boolean;
	dirtyRectAdded: boolean;
	iconCount: number;
	suppressedBalloons: number;
}

export interface HotAppBarResult {
	result: number;
	rect: HotLtrbRect;
	workArea: HotLtrbRect;
}

export interface HotStartToggleResult {
	isOpen: boolean;
	popupRect: HotLtrbRect;
	animationFramesElided: number;
}

/**
 * Stateful Explorer shell session backed by `vibe_win::explorer_hot` & `vibe_win::explorer_classic`.
 * Returns `null` from `create()` when WASM is not yet loaded.
 */
export class HotExplorerShell {
	private handle: number;

	private constructor(handle: number) {
		this.handle = handle;
	}

	static create(
		edition: number = HOT_EXPLORER_EDITION.Win10,
		screenWidth = 1920,
		screenHeight = 1080,
		dpi = 96,
	): HotExplorerShell | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_explorer_create) return null;
		const handle =
			ex.hot_explorer_create(edition >>> 0, screenWidth | 0, screenHeight | 0, dpi >>> 0) >>>
			0;
		if (handle === 0) return null;
		return new HotExplorerShell(handle);
	}

	shellhook(event: number, hwnd: number | bigint, title?: string): boolean | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_explorer_shellhook || this.handle === 0) return null;
		const titleBytes = title ? textEncoder.encode(title) : new Uint8Array(0);
		const rc = withScratchBytes(ex, titleBytes, (ptr, len) =>
			ex.hot_explorer_shellhook!(this.handle, event >>> 0, BigInt(hwnd), ptr, len) | 0,
		);
		return rc < 0 ? null : rc !== 0;
	}

	taskbarHitTest(x: number, y: number): HotTrayHitResult | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_explorer_taskbar_hittest || this.handle === 0) return null;
		const outPtr = ex.hot_alloc_u32(4) >>> 0;
		try {
			const kind = ex.hot_explorer_taskbar_hittest(this.handle, x | 0, y | 0, outPtr) | 0;
			if (kind < 0) return null;
			const out = new Uint32Array(ex.memory.buffer, outPtr, 4);
			const hwnd = (BigInt(out[2]) << 32n) | BigInt(out[1]);
			return { kind: out[0], hwnd, uid: out[3] };
		} finally {
			ex.hot_free_u32(outPtr, 4);
		}
	}

	notifyIcon(input: HotNotifyIconInput): HotNotifyIconResult | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_explorer_notify_icon || this.handle === 0) return null;
		const tipBytes = textEncoder.encode(input.tip ?? '');
		const titleBytes = textEncoder.encode(input.infoTitle ?? '');
		const textBytes = textEncoder.encode(input.infoText ?? '');
		const outPtr = ex.hot_alloc_u32(4) >>> 0;
		try {
			const rc = withScratchBytes(ex, tipBytes, (tipPtr, tipLen) =>
				withScratchBytes(ex, titleBytes, (itPtr, itLen) =>
					withScratchBytes(ex, textBytes, (ixPtr, ixLen) =>
						ex.hot_explorer_notify_icon!(
							this.handle,
							input.message >>> 0,
							BigInt(input.ownerHwnd),
							input.uid >>> 0,
							input.flags >>> 0,
							(input.callbackMessage ?? 0) >>> 0,
							BigInt(input.iconHandle ?? 0),
							tipPtr,
							tipLen,
							itPtr,
							itLen,
							ixPtr,
							ixLen,
							outPtr,
						) | 0,
					),
				),
			);
			if (rc < 0) return null;
			const out = new Int32Array(ex.memory.buffer, outPtr, 4);
			return {
				handled: out[0] !== 0,
				dirtyRectAdded: out[1] !== 0,
				iconCount: out[2],
				suppressedBalloons: out[3],
			};
		} finally {
			ex.hot_free_u32(outPtr, 4);
		}
	}

	appBarMessage(
		message: number,
		hwnd: number | bigint = 0,
		edge = 3,
		rect: HotLtrbRect = { left: 0, top: 0, right: 0, bottom: 0 },
		callbackMessage = 0,
		lparam = 0,
	): HotAppBarResult | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_explorer_appbar_msg || this.handle === 0) return null;
		const rcPtr = ex.hot_alloc_u32(4) >>> 0;
		const workPtr = ex.hot_alloc_u32(4) >>> 0;
		try {
			const inView = new Int32Array(ex.memory.buffer, rcPtr, 4);
			inView[0] = rect.left | 0;
			inView[1] = rect.top | 0;
			inView[2] = rect.right | 0;
			inView[3] = rect.bottom | 0;
			const result =
				ex.hot_explorer_appbar_msg(
					this.handle,
					message >>> 0,
					BigInt(hwnd),
					callbackMessage >>> 0,
					edge >>> 0,
					lparam | 0,
					rcPtr,
					workPtr,
				) | 0;
			const outRc = new Int32Array(ex.memory.buffer, rcPtr, 4);
			const outWork = new Int32Array(ex.memory.buffer, workPtr, 4);
			return {
				result,
				rect: { left: outRc[0], top: outRc[1], right: outRc[2], bottom: outRc[3] },
				workArea: { left: outWork[0], top: outWork[1], right: outWork[2], bottom: outWork[3] },
			};
		} finally {
			ex.hot_free_u32(workPtr, 4);
			ex.hot_free_u32(rcPtr, 4);
		}
	}

	startToggle(): HotStartToggleResult | null {
		const ex = getVibeHotExports();
		if (!ex || !ex.hot_explorer_start_toggle || this.handle === 0) return null;
		const outPtr = ex.hot_alloc_u32(6) >>> 0;
		try {
			const rc = ex.hot_explorer_start_toggle(this.handle, outPtr) | 0;
			if (rc < 0) return null;
			const out = new Int32Array(ex.memory.buffer, outPtr, 6);
			return {
				isOpen: out[0] !== 0,
				popupRect: { left: out[1], top: out[2], right: out[3], bottom: out[4] },
				animationFramesElided: out[5],
			};
		} finally {
			ex.hot_free_u32(outPtr, 6);
		}
	}

	destroy(): void {
		const ex = getVibeHotExports();
		if (ex && ex.hot_explorer_destroy && this.handle !== 0) {
			ex.hot_explorer_destroy(this.handle);
		}
		this.handle = 0;
	}
}
