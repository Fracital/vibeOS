// Strictly typed default-ON loader & wrapper for public/vibedos-wasm/vibe-wince.wasm.
// Supports Windows CE 1.0, 2.0, 2.11, 3.0, 4.20, 5.00, 6.00, 7.00, and 8.00.
// Opt-out via localStorage['vibebox.winCeWasm'] === '0'.

export const WINCE_WASM_FLAG = 'vibebox.winCeWasm';
export const DEFAULT_WINCE_WASM_URL = '/vibedos-wasm/vibe-wince.wasm';

export const CE_VERSION_100 = 100;
export const CE_VERSION_200 = 200;
export const CE_VERSION_211 = 211;
export const CE_VERSION_300 = 300;
export const CE_VERSION_420 = 420;
export const CE_VERSION_500 = 500;
export const CE_VERSION_600 = 600;
export const CE_VERSION_700 = 700;
export const CE_VERSION_800 = 800;

export const ALL_CE_VERSIONS = [
	CE_VERSION_100,
	CE_VERSION_200,
	CE_VERSION_211,
	CE_VERSION_300,
	CE_VERSION_420,
	CE_VERSION_500,
	CE_VERSION_600,
	CE_VERSION_700,
	CE_VERSION_800,
] as const;

export type CeVersionId = (typeof ALL_CE_VERSIONS)[number];

export const CE_ROM_SIGNATURE_OFFSET = 0x40;
export const CE_ROM_SIGNATURE = 0x43454345;
export const CE_CEDB_MAGIC = 0x42444543;
export const CE_EDB_MAGIC = 0x00424445;

export interface CeVersionProfile {
	versionId: number;
	major: number;
	minor: number;
	maxProcesses: number;
	userVmBytes: number;
	maxHandlesPerProc: number;
	maxTouchContacts: number;
	taskbarHeight: number;
	titlebarHeight: number;
	unifiedKernel: boolean;
	hasCompositor: boolean;
	taskbarColor: number;
	titlebarColor: number;
	titlebarTextColor: number;
	desktopColor: number;
}

export interface CeRomHdr {
	valid: boolean;
	dllFirst: number;
	dllLast: number;
	physFirst: number;
	physLen: number;
	numMods: number;
	ulRamStart: number;
	ulRamFree: number;
	ulRamEnd: number;
	ulCopyEntries: number;
	ulCopyOffset: number;
	numFiles: number;
	ulKernelFlags: number;
	ulFsRamPercent: number;
	ulCpuType: number;
	usMiscFlags: number;
}

export interface CeCedbHeader {
	valid: boolean;
	isEdb: boolean;
	version: number;
	dbCount: number;
	totalRecords: number;
	nextOid: number;
}

export interface WinCeWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	wince_abi_version: () => number;
	wince_io_ptr: () => number;
	wince_io_cap: () => number;
	wince_fb_ptr: () => number;
	wince_profile_ptr: () => number;
	wince_romhdr_ptr: () => number;
	wince_toc_ptr: () => number;
	wince_cedb_ptr: () => number;
	wince_load_profile: (versionId: number) => number;
	wince_nk_reset: (versionId: number) => number;
	wince_nk_alloc_slot: () => number;
	wince_nk_free_slot: (slot: number) => number;
	wince_nk_proc_count: () => number;
	wince_nk_alloc_handle: (apiSet: number, objData: number, accessMask: number) => number;
	wince_nk_lookup_handle: (handle: number) => number;
	wince_nk_lookup_api_set: (handle: number) => number;
	wince_nk_close_handle: (handle: number) => number;
	wince_nk_handle_count: () => number;
	wince_nk_psl_dispatch: (apiSet: number, method: number, argc: number, flags: number) => number;
	wince_nk_psl_calls: () => number;
	wince_gwes_set_host_cursor: (active: number) => void;
	wince_gwes_should_draw_cursor: () => number;
	wince_gwes_set_touch_calib: (
		a: number,
		b: number,
		c: number,
		e: number,
		f: number,
		g: number,
		d: number,
	) => number;
	wince_gwes_dispatch_mouse: (
		x: number,
		y: number,
		buttons: number,
		maxW: number,
		maxH: number,
	) => void;
	wince_gwes_dispatch_touch: (
		id: number,
		rawX: number,
		rawY: number,
		flags: number,
		down: number,
		maxW: number,
		maxH: number,
	) => number;
	wince_gwes_active_touch_count: () => number;
	wince_gwes_mouse_xy: () => number;
	wince_gwes_render_frame: (
		versionId: number,
		w: number,
		h: number,
		winX: number,
		winY: number,
		winW: number,
		winH: number,
	) => number;
	wince_gwes_hit_test: (
		versionId: number,
		w: number,
		h: number,
		winX: number,
		winY: number,
		winW: number,
		winH: number,
		px: number,
		py: number,
	) => number;
	wince_parse_romhdr: (len: number) => number;
	wince_parse_toc_entry: (len: number, offset: number) => number;
	wince_parse_cedb_header: (len: number) => number;
	wince_explorer_reset: () => void;
	wince_explorer_toggle_start: () => number;
	wince_explorer_add_task: (id: number) => number;
	wince_explorer_remove_task: (id: number) => number;
	wince_explorer_task_count: () => number;
	wince_cmd_lookup: (len: number) => number;
	wince_calc_eval: (op: number, lhs: number, rhs: number) => number;
	wince_pword_count: (len: number) => bigint;
	wince_iesample_classify_url: (len: number) => number;
}

let cachedExports: WinCeWasmExports | null = null;

export function isWinCeWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WINCE_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWinCeWasmForTest(): void {
	cachedExports = null;
}

export async function initWinCeWasmFromBytes(
	bytes: BufferSource,
): Promise<WinCeWasmExports | null> {
	if (!isWinCeWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-wince.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as WinCeWasmExports;
	return cachedExports;
}

export async function initWinCeWasmFromUrl(
	url: string = DEFAULT_WINCE_WASM_URL,
): Promise<WinCeWasmExports | null> {
	if (!isWinCeWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWinCeWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWinCeWasmExports(): WinCeWasmExports | null {
	return cachedExports;
}

export function readCeProfile(
	ex: WinCeWasmExports,
	versionId: CeVersionId,
): CeVersionProfile | null {
	if (ex.wince_load_profile(versionId) === 0) return null;
	const ptr = ex.wince_profile_ptr();
	const dv = new DataView(ex.memory.buffer, ptr, 56);
	return {
		versionId: dv.getUint32(0, true),
		major: dv.getUint16(4, true),
		minor: dv.getUint16(6, true),
		maxProcesses: dv.getUint32(8, true),
		userVmBytes: dv.getUint32(12, true),
		maxHandlesPerProc: dv.getUint32(16, true),
		maxTouchContacts: dv.getUint32(20, true),
		taskbarHeight: dv.getUint32(24, true),
		titlebarHeight: dv.getUint32(28, true),
		unifiedKernel: dv.getUint32(32, true) !== 0,
		hasCompositor: dv.getUint32(36, true) !== 0,
		taskbarColor: dv.getUint32(40, true) >>> 0,
		titlebarColor: dv.getUint32(44, true) >>> 0,
		titlebarTextColor: dv.getUint32(48, true) >>> 0,
		desktopColor: dv.getUint32(52, true) >>> 0,
	};
}

export function parseCeRomHdr(ex: WinCeWasmExports, bytes: Uint8Array): CeRomHdr {
	const cap = ex.wince_io_cap();
	const len = Math.min(bytes.length, cap);
	new Uint8Array(ex.memory.buffer, ex.wince_io_ptr(), len).set(bytes.subarray(0, len));
	ex.wince_parse_romhdr(len);
	const dv = new DataView(ex.memory.buffer, ex.wince_romhdr_ptr(), 60);
	return {
		valid: dv.getUint32(0, true) !== 0,
		dllFirst: dv.getUint32(4, true) >>> 0,
		dllLast: dv.getUint32(8, true) >>> 0,
		physFirst: dv.getUint32(12, true) >>> 0,
		physLen: dv.getUint32(16, true) >>> 0,
		numMods: dv.getUint32(20, true) >>> 0,
		ulRamStart: dv.getUint32(24, true) >>> 0,
		ulRamFree: dv.getUint32(28, true) >>> 0,
		ulRamEnd: dv.getUint32(32, true) >>> 0,
		ulCopyEntries: dv.getUint32(36, true) >>> 0,
		ulCopyOffset: dv.getUint32(40, true) >>> 0,
		numFiles: dv.getUint32(44, true) >>> 0,
		ulKernelFlags: dv.getUint32(48, true) >>> 0,
		ulFsRamPercent: dv.getUint32(52, true) >>> 0,
		ulCpuType: dv.getUint16(56, true),
		usMiscFlags: dv.getUint16(58, true),
	};
}

export function parseCeCedbHeader(ex: WinCeWasmExports, bytes: Uint8Array): CeCedbHeader {
	const cap = ex.wince_io_cap();
	const len = Math.min(bytes.length, cap);
	new Uint8Array(ex.memory.buffer, ex.wince_io_ptr(), len).set(bytes.subarray(0, len));
	ex.wince_parse_cedb_header(len);
	const dv = new DataView(ex.memory.buffer, ex.wince_cedb_ptr(), 24);
	return {
		valid: dv.getUint32(0, true) !== 0,
		isEdb: dv.getUint32(4, true) !== 0,
		version: dv.getUint32(8, true) >>> 0,
		dbCount: dv.getUint32(12, true) >>> 0,
		totalRecords: dv.getUint32(16, true) >>> 0,
		nextOid: dv.getUint32(20, true) >>> 0,
	};
}
