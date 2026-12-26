// Strictly typed loader and flag wrapper for public/vibedos-wasm/vibe-wince-apps.wasm
// Default-ON, opt-out via localStorage['vibebox.winCeAppsWasm'] === '0'.

export const WINCE_APPS_WASM_FLAG = 'vibebox.winCeAppsWasm';
export const DEFAULT_WINCE_APPS_WASM_URL = '/vibedos-wasm/vibe-wince-apps.wasm';

export const WINCE_APPS_IN_CAP = 8192;
export const WINCE_APPS_OUT_CAP = 16384;
export const WINCE_APPS_AUX_CAP = 512;

// CEDB constants (WINCE600/PRIVATE/TEST/BASEOS/FILESYS/DATABASE/DBTST/dbtst.h)
export const DB_DBASE_TYPE_TEST = 555;
export const CEDB_SEEK_BEGINNING = 0x0000_0001;
export const CEDB_SEEK_CURRENT = 0x0000_0002;
export const CEDB_SEEK_END = 0x0000_0004;
export const CEVT_I2 = 2;
export const CEVT_I4 = 3;
export const CEVT_BOOL = 11;
export const CEVT_UI2 = 18;
export const CEVT_UI4 = 19;
export const CEVT_LPWSTR = 31;
export const CEVT_BLOB = 65;

// Touch gesture constants
export const GESTURE_NONE = 0;
export const GESTURE_TAP = 1;
export const GESTURE_SWIPE_LEFT = 2;
export const GESTURE_SWIPE_RIGHT = 3;
export const GESTURE_SWIPE_UP = 4;
export const GESTURE_SWIPE_DOWN = 5;

// NDIS 802.11 OID constants (WINCE420/PRIVATE/WINCEOS/COMM/NDISMINI/PCX500/DRV/802_11.h)
export const OID_802_11_BSSID = 0x0d01_0101;
export const OID_802_11_SSID = 0x0d01_0102;
export const OID_802_11_INFRASTRUCTURE_MODE = 0x0d01_0108;
export const OID_802_11_RSSI = 0x0d01_0206;
export const OID_802_11_RSSI_TRIGGER = 0x0d01_0207;
export const OID_802_11_FRAGMENTATION_THRESHOLD = 0x0d01_0209;
export const OID_802_11_TX_POWER_LEVEL = 0x0d01_020a;
export const OID_802_11_POWER_MODE = 0x0d01_0216;

export interface WinCeAppsWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	wince_apps_version: () => number;
	wince_apps_in_ptr: () => number;
	wince_apps_out_ptr: () => number;
	wince_apps_aux_ptr: () => number;

	// pword (RichEdit 3.0 RTF)
	pword_is_rtf: (inLen: number) => number;
	pword_char_class: (ch: number) => number;
	pword_extract_rtf: (inLen: number) => number;
	pword_last_paragraphs: () => number;
	pword_last_bold_toggles: () => number;
	pword_last_italic_toggles: () => number;
	pword_last_max_depth: () => number;

	// pxl (Pocket Excel)
	pxl_clear: () => void;
	pxl_set_cell: (row: number, col: number, val: number) => number;
	pxl_get_cell: (row: number, col: number) => number;
	pxl_load_csv: (inLen: number) => number;
	pxl_eval_formula: (inLen: number) => number;

	// iesample / ie7
	iesample_parse_url: (inLen: number) => number;
	iesample_html_to_text: (inLen: number) => number;
	iesample_last_tag_count: () => number;
	iesample_last_link_count: () => number;

	// cedb / activesync
	cedb_reset: () => void;
	cedb_create: (dbType: number, nameLen: number) => number;
	cedb_find_by_type: (dbType: number) => number;
	cedb_delete: (handle: number) => number;
	cedb_write_record: (handle: number, propType: number, inLen: number) => number;
	cedb_read_record: (handle: number, oid: number) => number;
	cedb_delete_record: (handle: number, oid: number) => number;
	cedb_record_count: (handle: number) => number;
	cedb_seek: (handle: number, origin: number, offset: number) => number;
	activesync_commit_delta: (handle: number) => number;
	activesync_dirty_count: (handle: number) => number;

	// touch 5-point calibration & gestures
	touch_set_calibration_5pt: () => number;
	touch_calibrate_point: (rawX: number, rawY: number) => number;
	touch_config_units_to_pixels: (configUnits: number, dpi: number) => number;
	touch_pixels_to_config_units: (pixels: number, dpi: number) => number;
	touch_classify_gesture: (
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		threshold: number,
	) => number;

	// usbhid / ndis
	hid_parse_packet: (inLen: number, hasReportId: number) => number;
	hid_decode_boot_kbd: (inLen: number) => number;
	hid_decode_boot_mouse: (inLen: number) => number;
	ndis_ipv4_checksum: (inLen: number) => number;
	ndis_eth_ethertype: (inLen: number) => number;
	ndis_oid_query_u32: (oid: number) => number;
	ndis_oid_set_u32: (oid: number, val: number) => number;
	ndis_check_rssi_trigger: (prevRssi: number, newRssi: number) => number;
}

let cachedExports: WinCeAppsWasmExports | null = null;

export function isWinCeAppsWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WINCE_APPS_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWinCeAppsWasmForTest(): void {
	cachedExports = null;
}

export async function initWinCeAppsWasmFromBytes(
	bytes: BufferSource,
): Promise<WinCeAppsWasmExports | null> {
	if (!isWinCeAppsWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-wince-apps.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as WinCeAppsWasmExports;
	return cachedExports;
}

export async function initWinCeAppsWasmFromUrl(
	url: string = DEFAULT_WINCE_APPS_WASM_URL,
): Promise<WinCeAppsWasmExports | null> {
	if (!isWinCeAppsWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWinCeAppsWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWinCeAppsWasmExports(): WinCeAppsWasmExports | null {
	return cachedExports;
}
