import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
	APPLET_EVENTVWR,
	APPLET_MUSRMGR,
	APPLET_PERFMON,
	APPLET_PROGMAN,
	APPLET_UNKNOWN,
	APPLET_WINDISK,
	APPLET_WINFILE,
	APPLET_WINMSD,
	CSR_SERVER_BASE,
	CSR_SERVER_CONSOLE,
	CSR_SERVER_GDI,
	CSR_SERVER_UNKNOWN,
	CSR_SERVER_USER,
	EVENTLOG_SIGNATURE,
	HTCAPTION,
	HTCLIENT,
	HTMAXBUTTON,
	HTMENU,
	HTMINBUTTON,
	HTSYSMENU,
	HTTOPLEFT,
	KBD_MOD_SHIFT,
	KEY_BREAK,
	KEY_E0,
	MOUSE_LEFT_BUTTON_DOWN,
	MOUSE_LEFT_BUTTON_UP,
	NT35_BUILD_NUMBER,
	NT35_MAJOR_VERSION,
	NT35_MINOR_VERSION,
	NT35_VOS_NT_WINDOWS32,
	instantiateNt35WasmBytes,
	isNt35WasmEnabled,
	readNt35Framebuffer,
	readNt35Output,
	writeNt35Input,
} from './wasmNt35Loader.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-nt35.wasm');

function loadExports() {
	const bytes = fs.readFileSync(WASM_PATH);
	const mod = new WebAssembly.Module(bytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `expected zero WASM imports, got ${JSON.stringify(imports)}`);
	return { exports: instantiateNt35WasmBytes(bytes), sizeBytes: bytes.length };
}

test('vibe-nt35.wasm has zero imports and default-ON loader flag', () => {
	const { exports, sizeBytes } = loadExports();
	assert.equal(isNt35WasmEnabled(), true);
	assert.equal(exports.nt35_abi_version(), 1);
	assert.equal(exports.nt35_major_version(), NT35_MAJOR_VERSION);
	assert.equal(exports.nt35_minor_version(), NT35_MINOR_VERSION);
	assert.equal(exports.nt35_build_number(), NT35_BUILD_NUMBER);
	assert.equal(exports.nt35_file_os(), NT35_VOS_NT_WINDOWS32);
	assert.ok(exports.nt35_peb_addr() > 0);
	assert.ok(exports.nt35_teb_addr() > 0);
	assert.ok(sizeBytes > 0 && sizeBytes < 256 * 1024, `unexpected wasm size ${sizeBytes}`);
});

test('Object Manager namespace, LPC IDs, and CSR routing', () => {
	const { exports } = loadExports();
	const count = exports.nt35_ob_seed_defaults();
	assert.ok(count >= 9);

	const enc = new TextEncoder();
	const n = writeNt35Input(exports, enc.encode('\\device\\pointerclass0'));
	const h = exports.nt35_ob_lookup(n);
	assert.notEqual(h, 0);
	assert.equal(exports.nt35_ob_ref(h), 2);
	assert.equal(exports.nt35_ob_deref(h), 1);

	exports.nt35_lpc_reset();
	assert.equal(exports.nt35_lpc_next_msg_id(), 1);
	assert.equal(exports.nt35_lpc_next_msg_id(), 2);

	assert.equal(exports.nt35_csr_route_api(0x0000_0001), CSR_SERVER_BASE);
	assert.equal(exports.nt35_csr_route_api(0x0001_0002), CSR_SERVER_CONSOLE);
	assert.equal(exports.nt35_csr_route_api(0x0002_0003), CSR_SERVER_USER);
	assert.equal(exports.nt35_csr_route_api(0x0003_0004), CSR_SERVER_GDI);
	assert.equal(exports.nt35_csr_route_api(0x0009_0000) >>> 0, CSR_SERVER_UNKNOWN);
});

test('i8042prt / mouclass PS/2 decode, cursor suppression, and kbdclass scancodes', () => {
	const { exports } = loadExports();
	exports.nt35_mouse_reset(640, 480);

	// Default suppresses duplicate guest cursor when host cursor is active.
	assert.equal(exports.nt35_mouse_should_draw_guest_cursor(), 0);
	exports.nt35_mouse_set_cursor_suppression(0, 0);
	assert.equal(exports.nt35_mouse_should_draw_guest_cursor(), 1);
	exports.nt35_mouse_set_cursor_suppression(1, 1);
	assert.equal(exports.nt35_mouse_should_draw_guest_cursor(), 0);

	// Sync bit + left button down, dx=+12, dy=+8 (upward -> screen y-8)
	assert.equal(exports.nt35_mouse_decode_ps2(0x09, 12, 8), 1);
	assert.equal(exports.nt35_mouse_x(), 332);
	assert.equal(exports.nt35_mouse_y(), 232);
	assert.equal(exports.nt35_mouse_last_buttons(), MOUSE_LEFT_BUTTON_DOWN);
	assert.equal(exports.nt35_mouse_queue_len(), 1);

	// Release left button
	assert.equal(exports.nt35_mouse_decode_ps2(0x08, 0, 0), 1);
	assert.equal(exports.nt35_mouse_last_buttons(), MOUSE_LEFT_BUTTON_UP);

	// Keyboard XT Set 1
	exports.nt35_kbd_reset();
	assert.equal(exports.nt35_kbd_process_scancode(0x2a), 0x2a);
	assert.equal(exports.nt35_kbd_modifiers() & KBD_MOD_SHIFT, KBD_MOD_SHIFT);
	assert.equal(exports.nt35_kbd_process_scancode(0xe0) >>> 0, 0xffff_ffff);
	assert.equal(exports.nt35_kbd_process_scancode(0x4d), (KEY_E0 << 16) | 0x4d);
	assert.equal(exports.nt35_kbd_process_scancode(0xaa), (KEY_BREAK << 16) | 0x2a);
	assert.equal(exports.nt35_kbd_modifiers() & KBD_MOD_SHIFT, 0);

	exports.nt35_kbd_set_typematic(99, 100);
	assert.equal(exports.nt35_kbd_typematic_rate(), 30);
	assert.equal(exports.nt35_kbd_typematic_delay(), 250);
});

test('NT 3.5 chrome metrics, hit-test, and RGBA renderer', () => {
	const { exports } = loadExports();
	assert.equal(exports.nt35_metric_cy_caption(), 19);
	assert.equal(exports.nt35_metric_cx_frame(), 4);
	assert.equal(exports.nt35_metric_cy_menu(), 18);

	assert.equal(exports.nt35_chrome_hit_test(0, 0, 240, 140, 1), HTTOPLEFT);
	assert.equal(exports.nt35_chrome_hit_test(10, 10, 240, 140, 1), HTSYSMENU);
	assert.equal(exports.nt35_chrome_hit_test(100, 10, 240, 140, 1), HTCAPTION);
	assert.equal(exports.nt35_chrome_hit_test(205, 10, 240, 140, 1), HTMINBUTTON);
	assert.equal(exports.nt35_chrome_hit_test(225, 10, 240, 140, 1), HTMAXBUTTON);
	assert.equal(exports.nt35_chrome_hit_test(80, 30, 240, 140, 1), HTMENU);
	assert.equal(exports.nt35_chrome_hit_test(80, 60, 240, 140, 1), HTCLIENT);

	const written = exports.nt35_chrome_render(240, 140, 1);
	assert.equal(written, 240 * 140 * 4);
	const fb = readNt35Framebuffer(exports, 240, 140);
	// Navy active caption at (60, 10)
	const off = (10 * 240 + 60) * 4;
	assert.deepEqual(Array.from(fb.subarray(off, off + 4)), [0x00, 0x00, 0x80, 0xff]);
});

test('NT 3.5 bundled applets (progman, winfile, musrmgr, windisk, eventvwr, perfmon, winmsd)', () => {
	const { exports } = loadExports();
	const enc = new TextEncoder();
	const classify = (s) => exports.nt35_classify_applet(writeNt35Input(exports, enc.encode(s)));

	assert.equal(classify('PROGMAN.EXE'), APPLET_PROGMAN);
	assert.equal(classify('winfile.exe'), APPLET_WINFILE);
	assert.equal(classify('musrmgr.exe'), APPLET_MUSRMGR);
	assert.equal(classify('windisk.exe'), APPLET_WINDISK);
	assert.equal(classify('eventvwr.exe'), APPLET_EVENTVWR);
	assert.equal(classify('perfmon.exe'), APPLET_PERFMON);
	assert.equal(classify('winmsd.exe'), APPLET_WINMSD);
	assert.equal(classify('other.exe'), APPLET_UNKNOWN);

	// EventLog header
	const evt = new Uint8Array(16);
	const dv = new DataView(evt.buffer);
	dv.setUint32(0, 16, true);
	dv.setUint32(4, EVENTLOG_SIGNATURE, true);
	dv.setUint32(8, 77, true);
	dv.setUint32(12, 16, true);
	assert.equal(exports.nt35_eventlog_parse_record_id(writeNt35Input(exports, evt)), 77);

	// MBR with 1 NTFS partition
	const mbr = new Uint8Array(512);
	mbr[510] = 0x55;
	mbr[511] = 0xaa;
	mbr[446 + 4] = 0x07;
	new DataView(mbr.buffer).setUint32(446 + 12, 102400, true);
	assert.equal(exports.nt35_windisk_mbr_partition_count(writeNt35Input(exports, mbr)), 1);

	assert.equal(exports.nt35_perfmon_counter_rate(100, 350, 10, 20, 2), 50);
	assert.equal(exports.nt35_musrmgr_account_is_active(0x0200), 1);
	assert.equal(exports.nt35_musrmgr_account_is_active(0x0002), 0);

	const vlen = exports.nt35_winmsd_format_version();
	const vstr = new TextDecoder().decode(readNt35Output(exports, vlen));
	assert.equal(vstr, 'Windows NT Version 3.50 (Build 782)');
});

test('NT 3.5 WASM microbenchmark', () => {
	const { exports } = loadExports();
	exports.nt35_mouse_reset(640, 480);
	const iters = 50_000;
	const t0 = performance.now();
	for (let i = 0; i < iters; i++) {
		exports.nt35_mouse_decode_ps2(0x08 | (i & 1), 1, 1);
	}
	const ps2Ms = performance.now() - t0;

	const t1 = performance.now();
	for (let i = 0; i < 200; i++) {
		exports.nt35_chrome_render(320, 200, i & 1);
	}
	const chromeMs = performance.now() - t1;

	console.log(
		`[nt35-bench] ps2_decode=${iters} in ${ps2Ms.toFixed(2)}ms (${(iters / (ps2Ms / 1000)).toFixed(0)} ops/s), chrome_320x200=200 in ${chromeMs.toFixed(2)}ms`,
	);
	assert.ok(ps2Ms >= 0 && chromeMs >= 0);
});
