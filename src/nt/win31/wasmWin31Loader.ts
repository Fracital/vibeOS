// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-win31.wasm
// Default-ON, opt-out via localStorage['vibebox.win31Wasm'] === '0'.

export const WIN31_WASM_FLAG = 'vibebox.win31Wasm';
export const DEFAULT_WIN31_WASM_URL = '/vibedos-wasm/vibe-win31.wasm';

export const WIN31_MDITILE_VERTICAL = 0x0000;
export const WIN31_MDITILE_HORIZONTAL = 0x0001;
export const WIN31_MDITILE_SKIPDISABLED = 0x0002;

export const WIN31_WF_VISIBLE = 0x0001;
export const WIN31_WF_MINIMIZED = 0x0002;
export const WIN31_WF_MAXIMIZED = 0x0004;
export const WIN31_WF_DISABLED = 0x0008;
export const WIN31_WF_SIZEBOX = 0x0010;
export const WIN31_WF_CAPTION = 0x0020;
export const WIN31_WF_SYSMENU = 0x0040;
export const WIN31_WF_MINBOX = 0x0080;
export const WIN31_WF_MAXBOX = 0x0100;
export const WIN31_WF_MENU = 0x0200;
export const WIN31_WF_HSCROLL = 0x0400;
export const WIN31_WF_VSCROLL = 0x0800;
export const WIN31_WF_DLGFRAME = 0x1000;
export const WIN31_WF_DEFAULT_MDI =
	WIN31_WF_VISIBLE |
	WIN31_WF_SIZEBOX |
	WIN31_WF_CAPTION |
	WIN31_WF_SYSMENU |
	WIN31_WF_MINBOX |
	WIN31_WF_MAXBOX;

export const WIN31_ID_MAGIC = 0x8000;
export const WIN31_ID_WRITERVERSION = 0x8001;
export const WIN31_ID_APPLICATIONDIR = 0x8101;
export const WIN31_ID_HOTKEY = 0x8102;
export const WIN31_ID_MINIMIZE = 0x8103;
export const WIN31_ID_LASTTAG = 0xffff;

export interface Win31WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win31_version: () => number;
	win31_in_ptr: () => number;
	win31_meta_ptr: () => number;
	win31_out_ptr: () => number;
	win31_grp_ptr: () => number;
	win31_item_ptr: () => number;
	win31_tag_ptr: () => number;
	win31_mdi_ptr: () => number;
	win31_chrome_ptr: () => number;

	// PROGMAN .GRP (PMCC)
	win31_parse_grp_header: (len: number) => number;
	win31_grp_checksum: (len: number) => number;
	win31_parse_grp_item: (len: number, index: number) => number;
	win31_find_grp_tag: (len: number, item: number, id: number) => number;
	win31_grp_cstr: (len: number, offset: number) => number;

	// WIN.INI / SYSTEM.INI
	win31_ini_get: (iniLen: number, secLen: number, keyLen: number) => number;
	win31_ini_get_int: (iniLen: number, secLen: number, keyLen: number, defaultVal: number) => number;
	win31_ini_enum_sections: (iniLen: number) => number;
	win31_ini_enum_keys: (iniLen: number, secLen: number) => number;
	win31_ini_set: (iniLen: number, secLen: number, keyLen: number, valLen: number) => number;

	// MDI, hit-testing, and system metrics
	win31_mdi_reset: () => void;
	win31_mdi_count: () => number;
	win31_mdi_add: (id: number, x: number, y: number, w: number, h: number) => number;
	win31_mdi_set_flags: (id: number, flags: number) => number;
	win31_mdi_focus: (id: number) => number;
	win31_mdi_close: (id: number) => number;
	win31_mdi_cascade: (sx: number, sy: number, step: number, w: number, h: number) => void;
	win31_mdi_cascade_win31: (cw: number, ch: number, dyIcons: number) => number;
	win31_mdi_tile: (cw: number, ch: number, flags: number, dyIcons: number) => number;
	win31_mdi_arrange_icons: (cw: number, ch: number, sx: number, sy: number) => number;
	win31_find_nc_hit: (
		style: number,
		wx: number,
		wy: number,
		ww: number,
		wh: number,
		px: number,
		py: number,
	) => number;
	win31_get_system_metric: (index: number) => number;

	// Classic Windows 3.1 chrome renderers
	win31_render_window: (w: number, h: number, active: number) => number;
	win31_render_window_ex: (w: number, h: number, style: number, active: number) => number;
	win31_render_button: (w: number, h: number, pressed: number, defaultBtn: number) => number;
	win31_render_scrollbar: (
		w: number,
		h: number,
		vertical: number,
		thumbPos: number,
		thumbSize: number,
	) => number;
}

let cachedExports: Win31WasmExports | null = null;

export function isWin31WasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN31_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWin31WasmForTest(): void {
	cachedExports = null;
}

export async function initWin31WasmFromBytes(bytes: BufferSource): Promise<Win31WasmExports | null> {
	if (!isWin31WasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win31.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win31WasmExports;
	return cachedExports;
}

export async function initWin31WasmFromUrl(url: string = DEFAULT_WIN31_WASM_URL): Promise<Win31WasmExports | null> {
	if (!isWin31WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin31WasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin31WasmExports(): Win31WasmExports | null {
	return cachedExports;
}
