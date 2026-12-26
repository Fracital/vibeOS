// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-win31-apps.wasm
// Default-ON, opt-out via localStorage['vibebox.win31AppsWasm'] === '0'.

export const WIN31_APPS_WASM_FLAG = 'vibebox.win31AppsWasm';
export const DEFAULT_WIN31_APPS_WASM_URL = '/vibedos-wasm/vibe-win31-apps.wasm';

export const WIN31_APPS_IN_CAP = 4096;
export const WIN31_APPS_OUT_CAP = 8192;
export const WIN31_APPS_AUX_CAP = 256;

// Calendar constants (CAL.H / CALDATA2.C)
export const CAL_DT_FIRST = 0; // Jan 1, 1980
export const CAL_DT_LAST = 0xab35; // Dec 31, 2099
export const CAL_DT_NIL = 0xffff;
export const CAL_DL_NIL = 0xffff;
export const CAL_DL_NO_CHANGE = 0xfffe;
export const CAL_DL_CHANGE_FILE_MASK = 0x8000;
export const CAL_DL_OBK_MASK = 0x7fff;
export const CAL_CBBK = 64;

// Cardfile constants (CARDFILE.H / READ.C)
export const CRD_FORMAT_INVALID = 0;
export const CRD_FORMAT_MGC = 1;
export const CRD_FORMAT_RRG = 2;

// PIFEdit constants (PIF.H)
export const PIF_SIZE = 367;
export const PIF_EXT_HEADER_SIZE = 22;
export const PIF_LAST_HEADER_PTR = 0xffff;

// Write constants (FILEDEFS.H)
export const WRI_MAGIC = 0o137061; // 0xBE31
export const WRI_MAGIC_OLD = 0o177062; // 0xFE32
export const WRI_SECTOR_SIZE = 128;

// WinHelp constants (ZECK.H / ZKDECO.C)
export const HLP_MAGIC = 0x0003_5f3f;
export const HLP_ZECK_BUF_MAX = 4096;

// Recorder constants (RECORDLL.H)
export const REC_FILE_VERSION = 0x0006;

// Terminal constants (KERMIT.C / DCUTIL1.C)
export const TERM_CH_SOH = 0x01;
export const TERM_CH_EOT = 0x04;
export const TERM_CH_ACK = 0x06;
export const TERM_CH_NAK = 0x15;
export const TERM_CH_CR = 0x0d;

// WinFile DOS attribute flags (WFDIR.C)
export const WF_ATTR_READONLY = 0x01;
export const WF_ATTR_HIDDEN = 0x02;
export const WF_ATTR_SYSTEM = 0x04;
export const WF_ATTR_DIR = 0x10;
export const WF_ATTR_ARCHIVE = 0x20;

export interface Win31AppsWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win31_apps_version: () => number;
	win31_apps_in_ptr: () => number;
	win31_apps_out_ptr: () => number;
	win31_apps_aux_ptr: () => number;

	// Calendar
	cal_d3_to_dt: (yearOff: number, month0: number, day0: number) => number;
	cal_dt_to_d3: (dt: number) => number;
	cal_validate_magic: (len: number) => number;

	// Cardfile
	crd_parse_header: (len: number) => number;
	crd_find_text: (hayLen: number, needleLen: number, startOff: number, matchCase: number) => number;

	// Clock
	clk_analog_hand_delta: (pos: number, radius: number) => number;
	clk_hour_hand_pos: (hour24: number, minute: number) => number;
	clk_format_digital_time: (
		hour24: number,
		minute: number,
		second: number,
		is24h: number,
		showSeconds: number,
		leadZero: number,
		sep: number,
	) => number;

	// PIFEdit
	pif_checksum: (len: number) => number;
	pif_validate: (len: number) => number;

	// Write
	wri_parse_fib_fcmac: (len: number) => number;

	// WinHelp
	hlp_validate_magic: (len: number) => number;
	hlp_zeck_decompress: (srcLen: number, outCap: number) => number;

	// Recorder
	rec_validate_header: (len: number) => number;

	// Terminal
	term_kermit_build_packet: (seq: number, pktType: number, dataLen: number) => number;
	term_xmodem_checksum: (dataLen: number) => number;

	// WinFile
	wf_unpack_dos_date: (dosDate: number) => number;
	wf_unpack_dos_time: (dosTime: number) => number;
	wf_format_attrs: (attr: number) => number;
	wf_wildcard_match: (patLen: number, textLen: number) => number;

	// SysEdit
	sysedit_find_text: (
		hayLen: number,
		needleLen: number,
		startOff: number,
		forward: number,
		matchCase: number,
	) => number;
}

let cachedExports: Win31AppsWasmExports | null = null;

export function isWin31AppsWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN31_APPS_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWin31AppsWasmForTest(): void {
	cachedExports = null;
}

export async function initWin31AppsWasmFromBytes(
	bytes: BufferSource,
): Promise<Win31AppsWasmExports | null> {
	if (!isWin31AppsWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win31-apps.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win31AppsWasmExports;
	return cachedExports;
}

export async function initWin31AppsWasmFromUrl(
	url: string = DEFAULT_WIN31_APPS_WASM_URL,
): Promise<Win31AppsWasmExports | null> {
	if (!isWin31AppsWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin31AppsWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin31AppsWasmExports(): Win31AppsWasmExports | null {
	return cachedExports;
}
