import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
	APP_CAT_BROWSER,
	APP_CAT_CONSOLE,
	APP_CAT_SHELL,
	APP_CAT_SYSTEM_UI,
	APP_CAT_UWP_HOST,
	DWM_FLAG_ACTIVE,
	DWM_FLAG_CLOSE_HOVER,
	DWM_FLAG_FLUENT_ACRYLIC,
	HID_CMD_GET_REPORT,
	HID_CMD_SET_POWER,
	HID_DESCRIPTOR_BCD_VERSION,
	HID_DESCRIPTOR_SIZE_V1,
	HID_POWER_STATE_SLEEP,
	HID_REPORT_TYPE_FEATURE,
	HTCAPTION,
	HTCLIENT,
	HTCLOSE,
	HTMAXBUTTON,
	HTMINBUTTON,
	SILO_FLAG_ACTIVE,
	SILO_FLAG_SERVER,
	SNAP_LEFT,
	WIN10_BUILD_NUMBER,
	WIN10_MAJOR_VERSION,
	WIN10_UBR,
	WIN10_WASM_FLAG,
	getWin10Wasm,
	initWin10WasmFromBytes,
	resetWin10WasmForTests,
	writeWin10Input,
} from './wasmWin10Loader.ts';

const WASM_PATH = new URL('../../../public/vibedos-wasm/vibe-win10.wasm', import.meta.url);

function encodeAscii(s) {
	return new TextEncoder().encode(s);
}

test('vibe-win10.wasm has zero imports and matches Windows 10 SSK 14354 contract', async () => {
	resetWin10WasmForTests();
	const bytes = await readFile(WASM_PATH);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const w = await initWin10WasmFromBytes(bytes);
	assert.equal(w.win10_wasm_version(), 1);
	assert.equal(w.win10_major_version(), WIN10_MAJOR_VERSION);
	assert.equal(w.win10_minor_version(), 0);
	assert.equal(w.win10_build_number(), WIN10_BUILD_NUMBER);
	assert.equal(w.win10_ubr(), WIN10_UBR);

	// Real pool tags from minkernel/ntos/io/pnpmgr/pooltags.h and hidi2c/internal.h
	assert.equal(w.win10_pnp_pooltag(0) >>> 0, 0x30706e50); // "Pnp0" LE
	assert.equal(w.win10_pnp_pooltag(14) >>> 0, 0x45706e50); // "PnpE" LE
	assert.equal(w.win10_pnp_pooltag(15) >>> 0, 0x49646948); // "HidI" LE

	// RTL NTSTATUS -> Win32
	assert.equal(w.win10_rtl_ntstatus_to_win32(0xc0000022), 5);
	assert.equal(w.win10_rtl_ntstatus_to_win32(0xc000000d), 87);

	// WNF publish/query
	w.win10_wnf_reset();
	const name = w.win10_wnf_pack_state_name(1, 2, 3, 1, 0x42, 0);
	const payload = encodeAscii('rs1-14354');
	const n = writeWin10Input(w, payload);
	assert.equal(w.win10_wnf_publish(name, n), 1);
	const q = w.win10_wnf_query(name);
	assert.equal(q & 0xffff, 1);
	assert.equal(q >>> 16, payload.length);
	const out = new Uint8Array(w.memory.buffer, w.win10_out_ptr(), q >>> 16);
	assert.equal(new TextDecoder().decode(out), 'rs1-14354');

	// Silo lifecycle
	w.win10_silo_reset();
	const silo = w.win10_silo_create(0, SILO_FLAG_SERVER);
	assert.equal(silo, 1);
	assert.equal(w.win10_silo_enter(silo), 2);
	assert.equal(w.win10_silo_flags(silo), SILO_FLAG_SERVER | SILO_FLAG_ACTIVE);
	assert.equal(w.win10_silo_destroy(silo), 1);
	assert.equal(w.win10_silo_flags(silo), 0);
});

test('DWM chrome, HIDI2C/PTP input, duplicate-cursor suppression, and shell helpers', async () => {
	const bytes = await readFile(WASM_PATH);
	const w = await initWin10WasmFromBytes(bytes);

	// DWM chrome render + hit test
	const rendered = w.win10_dwm_render_chrome(
		320,
		32,
		96,
		DWM_FLAG_ACTIVE | DWM_FLAG_CLOSE_HOVER | DWM_FLAG_FLUENT_ACRYLIC,
	);
	assert.equal(rendered, 320 * 32 * 4);
	const frame = new Uint8Array(w.memory.buffer, w.win10_chrome_ptr(), rendered);
	assert.deepEqual(Array.from(frame.subarray(0, 4)), [0x00, 0x78, 0xd7, 0xff]);
	// Fluent alpha on interior caption pixel
	assert.equal(frame[(10 * 320 + 20) * 4 + 3], 0xd8);
	// Close hover color
	const closeOff = (16 * 320 + 305) * 4;
	assert.deepEqual(Array.from(frame.subarray(closeOff, closeOff + 4)), [0xe8, 0x11, 0x23, 0xff]);

	assert.equal(w.win10_dwm_hit_test(20, 15, 320, 200, 96, DWM_FLAG_ACTIVE), HTCAPTION);
	assert.equal(w.win10_dwm_hit_test(300, 15, 320, 200, 96, DWM_FLAG_ACTIVE), HTCLOSE);
	assert.equal(w.win10_dwm_hit_test(250, 15, 320, 200, 96, DWM_FLAG_ACTIVE), HTMAXBUTTON);
	assert.equal(w.win10_dwm_hit_test(200, 15, 320, 200, 96, DWM_FLAG_ACTIVE), HTMINBUTTON);
	assert.equal(w.win10_dwm_hit_test(100, 100, 320, 200, 96, DWM_FLAG_ACTIVE), HTCLIENT);

	// HIDI2C descriptor + command encoding
	const desc = new Uint8Array(30);
	const dv = new DataView(desc.buffer);
	dv.setUint16(0, HID_DESCRIPTOR_SIZE_V1, true);
	dv.setUint16(2, HID_DESCRIPTOR_BCD_VERSION, true);
	dv.setUint16(4, 128, true);
	dv.setUint16(6, 0x20, true);
	dv.setUint16(8, 0x03, true);
	dv.setUint16(10, 64, true);
	dv.setUint16(16, 0x05, true);
	dv.setUint16(18, 0x06, true);
	dv.setUint16(20, 0x045e, true);
	dv.setUint16(22, 0x07da, true);
	assert.equal(w.win10_hidi2c_parse_descriptor(writeWin10Input(w, desc)), 1);
	assert.equal(w.win10_hidi2c_cmd_reg(), 0x05);
	assert.equal(w.win10_hidi2c_vid_pid() >>> 0, 0x07da045e);
	assert.equal(w.win10_hidi2c_encode_command(HID_CMD_GET_REPORT, HID_REPORT_TYPE_FEATURE, 5, 0), 0x0235);
	assert.equal(w.win10_hidi2c_encode_command(HID_CMD_SET_POWER, 0, 0, HID_POWER_STATE_SLEEP), 0x0801);

	// PTP report decode + DPI scaling + duplicate-cursor suppression
	const pkt = new Uint8Array([0x01, 0x23, 0x40, 0x01, 0x80, 0x00, 0xfe, 0x01]);
	assert.equal(w.win10_ptp_decode_report(writeWin10Input(w, pkt)), 0x23);
	assert.equal(w.win10_ptp_xy() >>> 0, 0x00800140);
	assert.equal(w.win10_pointer_scale_dpi(100, 96, 144), 150);

	w.win10_cursor_set_guest_visible(1);
	w.win10_cursor_set_suppressed(0);
	w.win10_cursor_set_host_pointer_active(0);
	assert.equal(w.win10_cursor_should_draw_guest(), 1);
	w.win10_cursor_set_host_pointer_active(1);
	assert.equal(w.win10_cursor_should_draw_guest(), 0);
	w.win10_cursor_set_host_pointer_active(0);
	w.win10_cursor_set_suppressed(1);
	assert.equal(w.win10_cursor_should_draw_guest(), 0);
	assert.equal(w.win10_cursor_is_suppressed(), 1);

	// Shell Aero Snap + AUMID + app classifier
	assert.equal(w.win10_shell_snap_rect(SNAP_LEFT, 1920, 1080, 96), 1);
	assert.equal(w.win10_shell_snap_field(2), 960);
	assert.equal(w.win10_shell_snap_field(3), 1040);
	assert.equal(
		w.win10_shell_validate_aumid(writeWin10Input(w, encodeAscii('Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'))),
		1,
	);
	assert.equal(w.win10_shell_classify_app(writeWin10Input(w, encodeAscii('explorer.exe'))), APP_CAT_SHELL);
	assert.equal(w.win10_shell_classify_app(writeWin10Input(w, encodeAscii('msedge.exe'))), APP_CAT_BROWSER);
	assert.equal(
		w.win10_shell_classify_app(writeWin10Input(w, encodeAscii('ApplicationFrameHost.exe'))),
		APP_CAT_UWP_HOST,
	);
	assert.equal(
		w.win10_shell_classify_app(writeWin10Input(w, encodeAscii('SystemSettings.exe'))),
		APP_CAT_SYSTEM_UI,
	);
	assert.equal(w.win10_shell_classify_app(writeWin10Input(w, encodeAscii('powershell.exe'))), APP_CAT_CONSOLE);

	// Default-ON flag with localStorage opt-out
	const prev = globalThis.localStorage;
	try {
		globalThis.localStorage = { getItem: (k) => (k === WIN10_WASM_FLAG ? '0' : null) };
		assert.equal(getWin10Wasm(), null);
	} finally {
		globalThis.localStorage = prev;
	}
	assert.ok(getWin10Wasm());

	// Throughput benchmark
	const t0 = performance.now();
	for (let i = 0; i < 500; i++) {
		w.win10_dwm_render_chrome(640, 32, 96, DWM_FLAG_ACTIVE | (i & 1 ? DWM_FLAG_CLOSE_HOVER : 0));
	}
	const dt = performance.now() - t0;
	console.log(`[bench win10] 500x win10_dwm_render_chrome(640x32): ${dt.toFixed(2)} ms`);
});
