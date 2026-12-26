// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-nt35.wasm
// Grounded in /home/dev/src/NT-782/ (Windows NT 3.5 build 782 Daytona).
// Default-ON, opt-out via localStorage['vibebox.nt35Wasm'] === '0'.

export const NT35_WASM_FLAG = 'vibebox.nt35Wasm';
export const DEFAULT_NT35_WASM_URL = '/vibedos-wasm/vibe-nt35.wasm';

export const NT35_MAJOR_VERSION = 3;
export const NT35_MINOR_VERSION = 50;
export const NT35_BUILD_NUMBER = 782;
export const NT35_VOS_NT_WINDOWS32 = 0x0004_0004;

export const NT35_IN_CAP = 4096;
export const NT35_OUT_CAP = 4096;
export const NT35_FB_CAP = 640 * 480 * 4;

// OB types
export const OB_TYPE_DIRECTORY = 1;
export const OB_TYPE_SYMBOLIC_LINK = 2;
export const OB_TYPE_DEVICE = 3;
export const OB_TYPE_PORT = 4;
export const OB_TYPE_EVENT = 5;
export const OB_TYPE_SECTION = 6;
export const OB_TYPE_MUTANT = 7;

// CSR server indices
export const CSR_SERVER_BASE = 0;
export const CSR_SERVER_CONSOLE = 1;
export const CSR_SERVER_USER = 2;
export const CSR_SERVER_GDI = 3;
export const CSR_SERVER_UNKNOWN = 0xffff_ffff;

// NTDDMOU.H button transitions
export const MOUSE_LEFT_BUTTON_DOWN = 0x0001;
export const MOUSE_LEFT_BUTTON_UP = 0x0002;
export const MOUSE_RIGHT_BUTTON_DOWN = 0x0004;
export const MOUSE_RIGHT_BUTTON_UP = 0x0008;
export const MOUSE_MIDDLE_BUTTON_DOWN = 0x0010;
export const MOUSE_MIDDLE_BUTTON_UP = 0x0020;

// NTDDKBD.H flags
export const KEY_MAKE = 0;
export const KEY_BREAK = 1;
export const KEY_E0 = 2;
export const KEY_E1 = 4;

export const KBD_MOD_SHIFT = 0x01;
export const KBD_MOD_CONTROL = 0x02;
export const KBD_MOD_ALT = 0x04;
export const KBD_MOD_CAPS = 0x08;

// Classic NT 3.5 WM_NCHITTEST codes
export const HTNOWHERE = 0;
export const HTCLIENT = 1;
export const HTCAPTION = 2;
export const HTSYSMENU = 3;
export const HTMENU = 5;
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

// Bundled NT 3.5 applet IDs
export const APPLET_UNKNOWN = 0;
export const APPLET_PROGMAN = 1;
export const APPLET_WINFILE = 2;
export const APPLET_TASKMAN = 3;
export const APPLET_MUSRMGR = 4;
export const APPLET_WINDISK = 5;
export const APPLET_EVENTVWR = 6;
export const APPLET_PERFMON = 7;
export const APPLET_WINMSD = 8;
export const APPLET_WINVER = 9;

export const EVENTLOG_SIGNATURE = 0x654c_664c;

export interface Nt35WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	nt35_abi_version: () => number;
	nt35_in_ptr: () => number;
	nt35_out_ptr: () => number;
	nt35_fb_ptr: () => number;

	// Version / PEB / TEB
	nt35_major_version: () => number;
	nt35_minor_version: () => number;
	nt35_build_number: () => number;
	nt35_file_os: () => number;
	nt35_peb_addr: () => number;
	nt35_teb_addr: () => number;

	// Object Manager & LPC / CSR
	nt35_ob_seed_defaults: () => number;
	nt35_ob_insert: (nameLen: number, objType: number) => number;
	nt35_ob_lookup: (nameLen: number) => number;
	nt35_ob_ref: (handle: number) => number;
	nt35_ob_deref: (handle: number) => number;
	nt35_ob_count: () => number;
	nt35_lpc_next_msg_id: () => number;
	nt35_lpc_reset: () => void;
	nt35_csr_route_api: (apiNumber: number) => number;

	// i8042prt / mouclass / kbdclass
	nt35_mouse_reset: (screenW: number, screenH: number) => void;
	nt35_mouse_decode_ps2: (b0: number, b1: number, b2: number) => number;
	nt35_mouse_x: () => number;
	nt35_mouse_y: () => number;
	nt35_mouse_last_buttons: () => number;
	nt35_mouse_queue_len: () => number;
	nt35_mouse_set_cursor_suppression: (suppress: number, hostActive: number) => void;
	nt35_mouse_should_draw_guest_cursor: () => number;
	nt35_kbd_reset: () => void;
	nt35_kbd_process_scancode: (scancode: number) => number;
	nt35_kbd_modifiers: () => number;
	nt35_kbd_set_typematic: (rate: number, delay: number) => void;
	nt35_kbd_typematic_rate: () => number;
	nt35_kbd_typematic_delay: () => number;

	// Classic NT 3.5 chrome metrics, hit-test & renderer
	nt35_metric_cy_caption: () => number;
	nt35_metric_cx_frame: () => number;
	nt35_metric_cy_menu: () => number;
	nt35_chrome_hit_test: (px: number, py: number, width: number, height: number, hasMenu: number) => number;
	nt35_chrome_render: (width: number, height: number, active: number) => number;

	// Bundled NT 3.5 applets
	nt35_classify_applet: (nameLen: number) => number;
	nt35_eventlog_parse_record_id: (len: number) => number;
	nt35_windisk_mbr_partition_count: (len: number) => number;
	nt35_perfmon_counter_rate: (c1: number, c2: number, t1: number, t2: number, freq: number) => number;
	nt35_musrmgr_account_is_active: (flags: number) => number;
	nt35_winmsd_format_version: () => number;
}

let cachedExports: Nt35WasmExports | null = null;
let loadPromise: Promise<Nt35WasmExports | null> | null = null;

/** Default-ON unless explicitly disabled via localStorage['vibebox.nt35Wasm'] === '0'. */
export function isNt35WasmEnabled(): boolean {
	try {
		if (typeof localStorage !== 'undefined' && localStorage.getItem(NT35_WASM_FLAG) === '0') {
			return false;
		}
	} catch {
		// Ignore restricted storage contexts.
	}
	return true;
}

export function getCachedNt35Wasm(): Nt35WasmExports | null {
	return cachedExports;
}

export function instantiateNt35WasmBytes(bytes: BufferSource): Nt35WasmExports {
	const mod = new WebAssembly.Module(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-nt35.wasm must have zero imports');
	}
	const inst = new WebAssembly.Instance(mod, {});
	return inst.exports as unknown as Nt35WasmExports;
}

export async function loadNt35Wasm(url: string = DEFAULT_NT35_WASM_URL): Promise<Nt35WasmExports | null> {
	if (!isNt35WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async () => {
		try {
			const res = await fetch(url);
			if (!res.ok) return null;
			const buf = await res.arrayBuffer();
			cachedExports = instantiateNt35WasmBytes(buf);
			return cachedExports;
		} catch {
			return null;
		} finally {
			loadPromise = null;
		}
	})();
	return loadPromise;
}

export function writeNt35Input(exports: Nt35WasmExports, data: Uint8Array): number {
	const n = Math.min(data.length, NT35_IN_CAP);
	const view = new Uint8Array(exports.memory.buffer, exports.nt35_in_ptr(), n);
	view.set(data.subarray(0, n));
	return n;
}

export function readNt35Output(exports: Nt35WasmExports, len: number): Uint8Array {
	const n = Math.min(Math.max(0, len), NT35_OUT_CAP);
	return new Uint8Array(exports.memory.buffer, exports.nt35_out_ptr(), n).slice();
}

export function readNt35Framebuffer(exports: Nt35WasmExports, width: number, height: number): Uint8Array {
	const n = Math.min(width * height * 4, NT35_FB_CAP);
	return new Uint8Array(exports.memory.buffer, exports.nt35_fb_ptr(), n).slice();
}
