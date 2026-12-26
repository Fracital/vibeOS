// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-win10.wasm
// Default-ON, opt-out via localStorage['vibebox.win10Wasm'] === '0'.

export const WIN10_WASM_FLAG = 'vibebox.win10Wasm';
export const DEFAULT_WIN10_WASM_URL = '/vibedos-wasm/vibe-win10.wasm';

export const WIN10_IN_CAP = 4096;
export const WIN10_OUT_CAP = 256;
export const WIN10_CHROME_MAX_W = 1024;
export const WIN10_CHROME_MAX_H = 64;

// Windows 10 Shared Source Kit (10_1_14354_1000) constants
export const WIN10_MAJOR_VERSION = 10;
export const WIN10_MINOR_VERSION = 0;
export const WIN10_BUILD_NUMBER = 14354;
export const WIN10_UBR = 1000;

// DWM render flags
export const DWM_FLAG_ACTIVE = 0x01;
export const DWM_FLAG_DARK_MODE = 0x02;
export const DWM_FLAG_MAXIMIZED = 0x04;
export const DWM_FLAG_CLOSE_HOVER = 0x08;
export const DWM_FLAG_MAX_HOVER = 0x10;
export const DWM_FLAG_MIN_HOVER = 0x20;
export const DWM_FLAG_FLUENT_ACRYLIC = 0x40;

// WM_NCHITTEST return codes
export const HTNOWHERE = 0;
export const HTCLIENT = 1;
export const HTCAPTION = 2;
export const HTMINBUTTON = 8;
export const HTMAXBUTTON = 9;
export const HTLEFT = 10;
export const HTRIGHT = 11;
export const HTTOP = 12;
export const HTTOPLEFT = 13;
export const HTTOPRIGHT = 14;
export const HTBOTTOM = 15;
export const HTBOTTOMLEFT = 16;
export const HTBOTTOMRIGHT = 17;
export const HTCLOSE = 20;

// HIDI2C constants (drivers/spb/miniport/hidi2c/internal.h)
export const HID_DESCRIPTOR_SIZE_V1 = 0x1e;
export const HID_DESCRIPTOR_BCD_VERSION = 0x0100;
export const HID_CMD_RESET = 1;
export const HID_CMD_GET_REPORT = 2;
export const HID_CMD_SET_REPORT = 3;
export const HID_CMD_GET_IDLE = 4;
export const HID_CMD_SET_IDLE = 5;
export const HID_CMD_GET_PROTOCOL = 6;
export const HID_CMD_SET_PROTOCOL = 7;
export const HID_CMD_SET_POWER = 8;
export const HID_REPORT_TYPE_INPUT = 1;
export const HID_REPORT_TYPE_OUTPUT = 2;
export const HID_REPORT_TYPE_FEATURE = 3;
export const HID_POWER_STATE_ON = 0;
export const HID_POWER_STATE_SLEEP = 1;

// Silo flags
export const SILO_FLAG_SERVER = 0x01;
export const SILO_FLAG_APPLICATION = 0x02;
export const SILO_FLAG_ACTIVE = 0x80;

// Aero Snap zones
export const SNAP_LEFT = 1;
export const SNAP_RIGHT = 2;
export const SNAP_TOP_LEFT = 3;
export const SNAP_TOP_RIGHT = 4;
export const SNAP_BOTTOM_LEFT = 5;
export const SNAP_BOTTOM_RIGHT = 6;
export const SNAP_MAXIMIZE = 7;

// Shell app categories
export const APP_CAT_UNKNOWN = 0;
export const APP_CAT_SHELL = 1;
export const APP_CAT_BROWSER = 2;
export const APP_CAT_UWP_HOST = 3;
export const APP_CAT_SYSTEM_UI = 4;
export const APP_CAT_CONSOLE = 5;

export interface Win10WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win10_wasm_version: () => number;
	win10_in_ptr: () => number;
	win10_out_ptr: () => number;
	win10_chrome_ptr: () => number;

	// Kernel / RTL / WNF / Silo
	win10_major_version: () => number;
	win10_minor_version: () => number;
	win10_build_number: () => number;
	win10_ubr: () => number;
	win10_version_packed: () => number;
	win10_pnp_pooltag: (index: number) => number;
	win10_wnf_reset: () => void;
	win10_wnf_pack_state_name: (
		version: number,
		lifetime: number,
		dataScope: number,
		permanent: number,
		sequenceLo: number,
		sequenceHi: number,
	) => bigint;
	win10_wnf_publish: (stateName: bigint, payloadLen: number) => number;
	win10_wnf_query: (stateName: bigint) => number;
	win10_wnf_active_count: () => number;
	win10_silo_reset: () => void;
	win10_silo_create: (parentId: number, flags: number) => number;
	win10_silo_enter: (siloId: number) => number;
	win10_silo_destroy: (siloId: number) => number;
	win10_silo_flags: (siloId: number) => number;
	win10_rtl_hash_ci: (len: number) => number;
	win10_rtl_compare_ci: (lenA: number, lenB: number) => number;
	win10_rtl_ntstatus_to_win32: (status: number) => number;

	// DWM chrome renderer & hit-tester
	win10_dwm_caption_height: (dpi: number) => number;
	win10_dwm_render_chrome: (width: number, height: number, dpi: number, flags: number) => number;
	win10_dwm_hit_test: (
		x: number,
		y: number,
		width: number,
		height: number,
		dpi: number,
		flags: number,
	) => number;

	// HIDI2C / Precision Touchpad / HID mouse / cursor suppression
	win10_hidi2c_parse_descriptor: (len: number) => number;
	win10_hidi2c_report_desc_len: () => number;
	win10_hidi2c_input_reg: () => number;
	win10_hidi2c_cmd_reg: () => number;
	win10_hidi2c_data_reg: () => number;
	win10_hidi2c_vid_pid: () => number;
	win10_hidi2c_encode_command: (
		cmd: number,
		reportType: number,
		reportId: number,
		powerState: number,
	) => number;
	win10_ptp_decode_report: (len: number) => number;
	win10_ptp_xy: () => number;
	win10_ptp_scroll: () => number;
	win10_pointer_scale_dpi: (val: number, fromDpi: number, toDpi: number) => number;
	win10_pointer_map_abs: (
		rawX: number,
		rawY: number,
		maxX: number,
		maxY: number,
		screenW: number,
		screenH: number,
		dpi: number,
	) => number;
	win10_cursor_set_suppressed: (suppressed: number) => void;
	win10_cursor_is_suppressed: () => number;
	win10_cursor_set_guest_visible: (visible: number) => void;
	win10_cursor_set_host_pointer_active: (active: number) => void;
	win10_cursor_should_draw_guest: () => number;

	// Modern shell helpers
	win10_shell_taskbar_height: (dpi: number) => number;
	win10_shell_snap_rect: (zone: number, screenW: number, screenH: number, dpi: number) => number;
	win10_shell_snap_field: (field: number) => number;
	win10_shell_validate_aumid: (len: number) => number;
	win10_shell_pfn_hash: (len: number) => number;
	win10_shell_classify_app: (len: number) => number;
}

let cachedExports: Win10WasmExports | null = null;
let initPromise: Promise<Win10WasmExports | null> | null = null;

export function isWin10WasmEnabled(): boolean {
	try {
		if (typeof localStorage !== 'undefined') {
			return localStorage.getItem(WIN10_WASM_FLAG) !== '0';
		}
	} catch {
		// Ignore restricted storage contexts.
	}
	return true;
}

export function getWin10Wasm(): Win10WasmExports | null {
	return isWin10WasmEnabled() ? cachedExports : null;
}

export function resetWin10WasmForTests(): void {
	cachedExports = null;
	initPromise = null;
}

export async function initWin10WasmFromBytes(
	bytes: BufferSource,
): Promise<Win10WasmExports> {
	const module = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(module).length !== 0) {
		throw new Error('vibe-win10.wasm must have zero imports');
	}
	const instance = await WebAssembly.instantiate(module, {});
	const exports = instance.exports as Win10WasmExports;
	cachedExports = exports;
	return exports;
}

export async function initWin10Wasm(
	url: string = DEFAULT_WIN10_WASM_URL,
): Promise<Win10WasmExports | null> {
	if (!isWin10WasmEnabled()) {
		return null;
	}
	if (cachedExports) {
		return cachedExports;
	}
	if (!initPromise) {
		initPromise = (async () => {
			try {
				const res = await fetch(url);
				if (!res.ok) {
					return null;
				}
				const buf = await res.arrayBuffer();
				return await initWin10WasmFromBytes(buf);
			} catch {
				return null;
			}
		})();
	}
	return initPromise;
}

export function writeWin10Input(exports: Win10WasmExports, data: Uint8Array): number {
	const n = Math.min(data.length, WIN10_IN_CAP);
	const ptr = exports.win10_in_ptr();
	new Uint8Array(exports.memory.buffer, ptr, n).set(data.subarray(0, n));
	return n;
}
