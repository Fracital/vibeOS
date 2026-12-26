// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-win2k.wasm
// Default-ON, opt-out via localStorage['vibebox.win2kWasm'] === '0'.

export const WIN2K_WASM_FLAG = 'vibebox.win2kWasm';
export const DEFAULT_WIN2K_WASM_URL = '/vibedos-wasm/vibe-win2k.wasm';

export const WIN2K_IN_CAP = 8192;
export const WIN2K_OUT_CAP = 8192;
export const WIN2K_FB_CAP = 262_144;

// NT 5.0 build 2195 constants
export const WIN2K_NT_MAJOR = 5;
export const WIN2K_NT_MINOR = 0;
export const WIN2K_NT_BUILD = 2195;
export const WIN2K_OB_HASH_BUCKETS = 37;

// EventLog signatures (private/eventlog/server/elfdef.h)
export const ELF_LOG_FILE_SIGNATURE = 0x654c_664c;
export const ELF_RECORD_SIGNATURE = 0x654c_6652;

// Named pipe modes
export const PIPE_TYPE_BYTE = 0;
export const PIPE_TYPE_MESSAGE = 1;

// Mouse / HID pointer modes
export const MOUSE_MOVE_RELATIVE = 0;
export const MOUSE_MOVE_ABSOLUTE = 1;
export const BTN_LEFT = 0x01;
export const BTN_RIGHT = 0x02;
export const BTN_MIDDLE = 0x04;

// Classic Win2k WM_NCHITTEST constants (public/sdk/inc/winuser.h)
export const HTNOWHERE = 0;
export const HTCLIENT = 1;
export const HTCAPTION = 2;
export const HTSYSMENU = 3;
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
export const HTBORDER = 18;
export const HTCLOSE = 20;

// Win32 root registry hive handles
export const HKEY_CLASSES_ROOT = 0x8000_0000;
export const HKEY_CURRENT_USER = 0x8000_0001;
export const HKEY_LOCAL_MACHINE = 0x8000_0002;
export const HKEY_USERS = 0x8000_0003;
export const HKEY_CURRENT_CONFIG = 0x8000_0005;

// MMC built-in snap-in IDs
export const MMC_SNAPIN_EVENTVWR = 1;
export const MMC_SNAPIN_DEVMGMT = 2;
export const MMC_SNAPIN_SERVICES = 3;
export const MMC_SNAPIN_DISKMGMT = 4;
export const MMC_SNAPIN_COMPMGMT = 5;
export const MMC_SNAPIN_SECPOL = 6;

export interface Win2kWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win2k_wasm_version: () => number;
	win2k_in_ptr: () => number;
	win2k_out_ptr: () => number;
	win2k_fb_ptr: () => number;
	win2k_nt_major: () => number;
	win2k_nt_minor: () => number;
	win2k_nt_build: () => number;

	// Object Manager
	win2k_ob_hash_name: (len: number) => number;
	win2k_ob_clear: () => void;
	win2k_ob_insert: (len: number, objType: number, handle: number) => number;
	win2k_ob_lookup: (len: number) => number;
	win2k_ob_remove: (len: number) => number;
	win2k_ob_count: () => number;

	// Named Pipes
	win2k_pipe_reset: () => void;
	win2k_pipe_create: (pipeType: number) => number;
	win2k_pipe_close: (handle: number) => number;
	win2k_pipe_available: (handle: number) => number;
	win2k_pipe_write: (handle: number, len: number) => number;
	win2k_pipe_read: (handle: number, maxLen: number) => number;

	// EventLog
	win2k_elf_validate_header: (len: number) => number;
	win2k_eventvwr_parse_record: (len: number) => number;

	// win32k / mouclass / HID pointer
	win2k_pointer_reset: (screenW: number, screenH: number) => void;
	win2k_pointer_report: (
		mode: number,
		dx: number,
		dy: number,
		buttons: number,
		wheel: number,
	) => number;
	win2k_pointer_set_suppressed: (suppressed: number) => void;
	win2k_pointer_set_guest_visible: (visible: number) => void;
	win2k_pointer_should_draw_guest: () => number;
	win2k_pointer_check_dblclick: (timestampMs: number) => number;
	win2k_pointer_clip_rect: (hotX: number, hotY: number) => number;

	// Classic Win2k chrome & hit-test
	win2k_nc_hittest: (
		px: number,
		py: number,
		winW: number,
		winH: number,
		resizable: number,
	) => number;
	win2k_render_caption_chrome: (winW: number, winH: number, active: number) => number;

	// Admin helpers (mmc, regedt32, taskmgr, winmsd)
	win2k_mmc_resolve_snapin: (len: number) => number;
	win2k_regedt32_classify_root: (len: number) => number;
	win2k_taskmgr_reset: () => void;
	win2k_taskmgr_sample_cpu: (idle: bigint, kernel: bigint, user: bigint) => number;
	win2k_taskmgr_copy_history: () => number;
	win2k_winmsd_format_summary: (memMb: number, cpuCount: number) => number;
}

let cachedExports: Win2kWasmExports | null = null;

export function isWin2kWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN2K_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWin2kWasmForTest(): void {
	cachedExports = null;
}

export async function initWin2kWasmFromBytes(
	bytes: BufferSource,
): Promise<Win2kWasmExports | null> {
	if (!isWin2kWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win2k.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win2kWasmExports;
	return cachedExports;
}

export async function initWin2kWasmFromUrl(
	url: string = DEFAULT_WIN2K_WASM_URL,
): Promise<Win2kWasmExports | null> {
	if (!isWin2kWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin2kWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin2kWasmExports(): Win2kWasmExports | null {
	return cachedExports;
}
