import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	CEVT_LPWSTR,
	DB_DBASE_TYPE_TEST,
	GESTURE_SWIPE_RIGHT,
	GESTURE_TAP,
	OID_802_11_RSSI_TRIGGER,
	WINCE_APPS_WASM_FLAG,
	getWinCeAppsWasmExports,
	initWinCeAppsWasmFromBytes,
	isWinCeAppsWasmEnabled,
	resetWinCeAppsWasmForTest,
} from './wasmWinCeAppsLoader.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-wince-apps.wasm');

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeIn(w, bytes) {
	const u8 = new Uint8Array(w.memory.buffer);
	u8.set(bytes, w.wince_apps_in_ptr());
	return bytes.length;
}

function writeAux(w, bytes) {
	const u8 = new Uint8Array(w.memory.buffer);
	u8.set(bytes, w.wince_apps_aux_ptr());
	return bytes.length;
}

function readOut(w, len) {
	return new Uint8Array(w.memory.buffer, w.wince_apps_out_ptr(), len).slice();
}

function readAux(w, len) {
	return new Uint8Array(w.memory.buffer, w.wince_apps_aux_ptr(), len).slice();
}

test('vibe-wince-apps.wasm has zero imports and default-ON loader flag', async () => {
	resetWinCeAppsWasmForTest();
	assert.equal(isWinCeAppsWasmEnabled(), true);
	const prevStorage = globalThis.localStorage;
	try {
		globalThis.localStorage = {
			getItem: (k) => (k === WINCE_APPS_WASM_FLAG ? '0' : null),
		};
		assert.equal(isWinCeAppsWasmEnabled(), false);
	} finally {
		globalThis.localStorage = prevStorage;
	}

	const bytes = fs.readFileSync(WASM_PATH);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const w = await initWinCeAppsWasmFromBytes(bytes);
	assert.ok(w);
	assert.equal(getWinCeAppsWasmExports(), w);
	assert.equal(w.wince_apps_version(), 1);
});

test('pword RTF lexer and extractor parity', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const w = await initWinCeAppsWasmFromBytes(bytes);
	const doc = encoder.encode('{\\rtf1\\ansi{\\fonttbl{\\f0 Tahoma;}}\\b Pocket Word\\b0\\par Line 2}');
	const n = writeIn(w, doc);
	assert.equal(w.pword_is_rtf(n), 1);
	const outLen = w.pword_extract_rtf(n);
	const text = decoder.decode(readOut(w, outLen));
	assert.equal(text, 'Pocket Word\nLine 2');
	assert.equal(w.pword_last_paragraphs(), 1);
	assert.equal(w.pword_last_bold_toggles(), 1);
	assert.ok(w.pword_last_max_depth() >= 3);
});

test('pxl CSV loader and formula evaluator parity', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const w = await initWinCeAppsWasmFromBytes(bytes);
	const csvLen = writeIn(w, encoder.encode('10,20,30\n40,50,60\n'));
	assert.equal(w.pxl_load_csv(csvLen), 6);
	assert.equal(w.pxl_eval_formula(writeIn(w, encoder.encode('=SUM(A1:C2)'))), 210);
	assert.equal(w.pxl_eval_formula(writeIn(w, encoder.encode('=AVG(A1:C2)'))), 35);
	assert.equal(w.pxl_eval_formula(writeIn(w, encoder.encode('=(A1+B2)*2'))), 120);
});

test('iesample URL parser and HTML text extractor parity', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const w = await initWinCeAppsWasmFromBytes(bytes);
	const url = 'https://wince.example.com:8443/home?ver=6#top';
	assert.equal(w.iesample_parse_url(writeIn(w, encoder.encode(url))), 1);
	const dv = new DataView(readAux(w, 18).buffer);
	const hostOff = dv.getUint16(4, true);
	const hostLen = dv.getUint16(6, true);
	const port = dv.getUint16(8, true);
	assert.equal(url.slice(hostOff, hostOff + hostLen), 'wince.example.com');
	assert.equal(port, 8443);

	const html = '<html><body><script>evil()</script><p>WinCE &amp; IE7</p><a href="/">Go</a></body></html>';
	const outLen = w.iesample_html_to_text(writeIn(w, encoder.encode(html)));
	const text = decoder.decode(readOut(w, outLen));
	assert.ok(text.includes('WinCE & IE7'));
	assert.ok(!text.includes('evil()'));
	assert.equal(w.iesample_last_link_count(), 1);
});

test('cedb store and activesync delta digest parity', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const w = await initWinCeAppsWasmFromBytes(bytes);
	w.cedb_reset();
	const nameLen = writeAux(w, encoder.encode('Contacts'));
	const h = w.cedb_create(DB_DBASE_TYPE_TEST, nameLen);
	assert.ok(h >= 0);
	assert.equal(w.cedb_find_by_type(DB_DBASE_TYPE_TEST), h);
	const oid = w.cedb_write_record(h, CEVT_LPWSTR, writeIn(w, encoder.encode('Bob')));
	assert.equal(oid, 1);
	assert.equal(w.activesync_dirty_count(h), 1);
	const rn = w.cedb_read_record(h, oid);
	assert.equal(decoder.decode(readOut(w, rn)), 'Bob');
	const digest = w.activesync_commit_delta(h);
	assert.notEqual(digest, 0);
	assert.equal(w.activesync_dirty_count(h), 0);
});

test('touch 5-point calibration matrix and gesture classifier + benchmark', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const w = await initWinCeAppsWasmFromBytes(bytes);
	const screen = [
		[160, 120],
		[32, 24],
		[288, 24],
		[288, 216],
		[32, 216],
	];
	const raw = screen.map(([x, y]) => [x * 10 + 100, y * 10 + 200]);
	const buf = new ArrayBuffer(80);
	const dv = new DataView(buf);
	for (let i = 0; i < 5; i++) {
		dv.setInt32(i * 8, screen[i][0], true);
		dv.setInt32(i * 8 + 4, screen[i][1], true);
		dv.setInt32(40 + i * 8, raw[i][0], true);
		dv.setInt32(40 + i * 8 + 4, raw[i][1], true);
	}
	writeIn(w, new Uint8Array(buf));
	assert.equal(w.touch_set_calibration_5pt(), 1);

	w.touch_calibrate_point(1700, 1400);
	const outDv = new DataView(readAux(w, 8).buffer);
	assert.equal(outDv.getInt32(0, true), 160);
	assert.equal(outDv.getInt32(4, true), 120);
	assert.equal(w.touch_config_units_to_pixels(1000, 96), 96);
	assert.equal(w.touch_classify_gesture(10, 10, 12, 12, 24), GESTURE_TAP);
	assert.equal(w.touch_classify_gesture(10, 10, 80, 12, 24), GESTURE_SWIPE_RIGHT);

	const t0 = performance.now();
	const iters = 200_000;
	let acc = 0;
	for (let i = 0; i < iters; i++) {
		acc ^= w.touch_calibrate_point(420 + (i & 127), 440 + (i & 63));
	}
	const dt = performance.now() - t0;
	assert.notEqual(acc, 0);
	console.log(`bench touch_calibrate_point: ${iters} iters in ${dt.toFixed(2)} ms (${((iters / dt) * 1000).toFixed(0)} ops/s)`);
});

test('usbhid and ndis 802.11 helpers parity', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const w = await initWinCeAppsWasmFromBytes(bytes);

	const hidPkt = new Uint8Array([0xa1, 0x02, 0x11, 0x22, 0x33]);
	const packed = w.hid_parse_packet(writeIn(w, hidPkt), 1);
	assert.equal(packed & 0xff, 1);
	assert.equal((packed >> 8) & 0xff, 2);
	assert.equal((packed >> 16) & 0xff, 3);

	const ip = new Uint8Array([
		0x45, 0x00, 0x00, 0x73, 0x00, 0x00, 0x40, 0x00, 0x40, 0x11, 0x00, 0x00, 0xc0, 0xa8, 0x00,
		0x01, 0xc0, 0xa8, 0x00, 0xc7,
	]);
	const csum = w.ndis_ipv4_checksum(writeIn(w, ip));
	ip[10] = (csum >> 8) & 0xff;
	ip[11] = csum & 0xff;
	assert.equal(w.ndis_ipv4_checksum(writeIn(w, ip)), 0);

	assert.equal(w.ndis_oid_set_u32(OID_802_11_RSSI_TRIGGER, -70), 1);
	assert.equal(w.ndis_oid_query_u32(OID_802_11_RSSI_TRIGGER), -70);
	assert.equal(w.ndis_check_rssi_trigger(-60, -72), 1);
	assert.equal(w.ndis_check_rssi_trigger(-60, -65), 0);
});
