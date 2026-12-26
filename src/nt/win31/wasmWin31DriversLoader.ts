// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-win31-drivers.wasm
// Default-ON, opt-out via localStorage['vibebox.win31DriversWasm'] === '0'.

export const WIN31_DRIVERS_WASM_FLAG = 'vibebox.win31DriversWasm';
export const DEFAULT_WIN31_DRIVERS_WASM_URL = '/vibedos-wasm/vibe-win31-drivers.wasm';

export const WIN31_DRIVERS_IN_CAP = 8192;
export const WIN31_DRIVERS_OUT_CAP = 16384;
export const WIN31_DRIVERS_AUX_CAP = 512;

// CORE/LZ constants
export const LZ_SZDD_HEADER_LEN = 14;
export const LZ_KWAJ_MIN_HEADER_LEN = 14;
export const LZ_RING_BUF_LEN = 4096;

// SONIC/SNDBLST2 constants
export const SB_DSP_VERSION_REQD = 0x0200;
export const SB_DSP_VERSION_PRO = 0x0300;
export const SB_DSP_RESET_READY = 0xaa;

// DRIVERS/DISPLAY + DRIVERS/MOUSE cursor constants
export const CUR_WIDTH = 32;
export const CUR_HEIGHT = 32;
export const CUR_PLANE_BYTES = 128;
export const CUR_MASK_BYTES = 256;
export const CUR_RGBA_BYTES = 4096;

// DRIVERS/KEYBOARD modifier flags
export const KBD_MOD_SHIFT = 0x01;
export const KBD_MOD_CONTROL = 0x02;
export const KBD_MOD_MENU = 0x04;
export const KBD_MOD_CAPITAL = 0x08;
export const KBD_MOD_NUMLOCK = 0x10;

// DRIVERS/KEYBOARD Win3.1 virtual-key constants
export const VK_BACK = 0x08;
export const VK_TAB = 0x09;
export const VK_RETURN = 0x0d;
export const VK_SHIFT = 0x10;
export const VK_CONTROL = 0x11;
export const VK_MENU = 0x12;
export const VK_PAUSE = 0x13;
export const VK_CAPITAL = 0x14;
export const VK_ESCAPE = 0x1b;
export const VK_SPACE = 0x20;
export const VK_PRIOR = 0x21;
export const VK_NEXT = 0x22;
export const VK_END = 0x23;
export const VK_HOME = 0x24;
export const VK_LEFT = 0x25;
export const VK_UP = 0x26;
export const VK_RIGHT = 0x27;
export const VK_DOWN = 0x28;
export const VK_SNAPSHOT = 0x2c;
export const VK_INSERT = 0x2d;
export const VK_DELETE = 0x2e;
export const VK_NUMLOCK = 0x90;
export const VK_SCROLL = 0x91;

// SDK/VER constants
export const VS_FFI_SIGNATURE = 0xfeef_04bd;
export const VS_FIXEDFILEINFO_LEN = 52;

export interface Win31DriversWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win31_drivers_version: () => number;
	win31_drivers_in_ptr: () => number;
	win31_drivers_out_ptr: () => number;
	win31_drivers_aux_ptr: () => number;

	// CORE/LZ (SZDD + KWAJ)
	lz_is_szdd: (len: number) => number;
	lz_is_kwaj: (len: number) => number;
	lz_szdd_uncomp_size: (len: number) => number;
	lz_szdd_missing_char: (len: number) => number;
	lz_szdd_decompress: (inLen: number) => number;
	lz_kwaj_header_size: (len: number) => number;
	lz_kwaj_decompress: (inLen: number) => number;

	// SONIC/MMSYSTEM + SNDBLST2
	wav_parse_header: (len: number) => number;
	wav_data_offset: () => number;
	wav_data_len: () => number;
	wav_sample_rate: () => number;
	wav_channels: () => number;
	wav_bits_per_sample: () => number;
	pcm_u8_to_s16: (inLen: number) => number;
	pcm_mono_to_stereo_s16: (inLen: number) => number;
	sb_dsp_reset: () => void;
	sb_dsp_write: (val: number) => void;
	sb_dsp_read: () => number;
	sb_dsp_state: () => number;

	// DRIVERS/DISPLAY + DRIVERS/MOUSE
	cursor_decode_1bpp: (inLen: number) => number;
	cursor_clip_rect: (
		cx: number,
		cy: number,
		hotX: number,
		hotY: number,
		screenW: number,
		screenH: number,
	) => number;
	cursor_set_suppressed: (suppressed: number) => void;
	cursor_is_suppressed: () => number;
	cursor_set_guest_visible: (visible: number) => void;
	cursor_should_draw_guest: () => number;

	// DRIVERS/KEYBOARD
	kbd_reset: () => void;
	kbd_scancode_to_vk: (scancode: number, extended: number) => number;
	kbd_process_scancode: (raw: number) => number;
	kbd_modifiers: () => number;

	// SDK/VER + SDK/COMMDLG
	ver_find_fixed_file_info: (len: number) => number;
	ver_parse_fixed_file_info: (offset: number, len: number) => number;
	commdlg_match_pattern: (patLen: number, nameLen: number) => number;
	commdlg_match_filter_list: (filterLen: number, nameLen: number) => number;
}

let cachedExports: Win31DriversWasmExports | null = null;

export function isWin31DriversWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN31_DRIVERS_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWin31DriversWasmForTest(): void {
	cachedExports = null;
}

export async function initWin31DriversWasmFromBytes(
	bytes: BufferSource,
): Promise<Win31DriversWasmExports | null> {
	if (!isWin31DriversWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win31-drivers.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win31DriversWasmExports;
	return cachedExports;
}

export async function initWin31DriversWasmFromUrl(
	url: string = DEFAULT_WIN31_DRIVERS_WASM_URL,
): Promise<Win31DriversWasmExports | null> {
	if (!isWin31DriversWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin31DriversWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin31DriversWasmExports(): Win31DriversWasmExports | null {
	return cachedExports;
}
