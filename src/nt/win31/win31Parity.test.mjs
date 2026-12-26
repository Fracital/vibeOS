// Parity, loader & benchmark suite for public/vibedos-wasm/vibe-win31.wasm
// Run: node --experimental-transform-types --test src/nt/win31/win31Parity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_WIN31_WASM_URL,
	WIN31_ID_APPLICATIONDIR,
	WIN31_ID_HOTKEY,
	WIN31_ID_LASTTAG,
	WIN31_ID_MAGIC,
	WIN31_MDITILE_HORIZONTAL,
	WIN31_MDITILE_VERTICAL,
	WIN31_WASM_FLAG,
	WIN31_WF_DEFAULT_MDI,
	WIN31_WF_HSCROLL,
	WIN31_WF_MENU,
	WIN31_WF_MINIMIZED,
	WIN31_WF_VSCROLL,
	initWin31WasmFromBytes,
	isWin31WasmEnabled,
	resetWin31WasmForTest,
} from './wasmWin31Loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-win31.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function buildTestGrp() {
	// Real Win3.1 GROUPDEF (34B) + rgiItems[1] (2B) + "Main\0" + ITEMDEF (24B) + strings + TAGs
	const buf = new Uint8Array(256);
	const dv = new DataView(buf.buffer);
	let cur = 36; // 34 + 2
	const pName = cur;
	buf.set(encoder.encode('Main\0'), cur); cur += 5;

	const itemOff = cur;
	dv.setUint16(34, itemOff, true);
	cur += 24;

	const pItemName = cur;
	buf.set(encoder.encode('Notepad\0'), cur); cur += 8;
	const pCmd = cur;
	buf.set(encoder.encode('NOTEPAD.EXE\0'), cur); cur += 12;
	const pIcon = cur;
	buf.set(encoder.encode('NOTEPAD.EXE\0'), cur); cur += 12;

	dv.setInt16(itemOff + 0, 42, true);
	dv.setInt16(itemOff + 2, 8, true);
	dv.setUint16(itemOff + 4, 0, true);
	dv.setUint16(itemOff + 18, pItemName, true);
	dv.setUint16(itemOff + 20, pCmd, true);
	dv.setUint16(itemOff + 22, pIcon, true);

	if (cur & 1) cur++;
	const cbGroup = cur;

	// ID_MAGIC
	dv.setUint16(cur, WIN31_ID_MAGIC, true);
	dv.setUint16(cur + 2, 0xffff, true);
	dv.setUint16(cur + 4, 10, true);
	buf.set(encoder.encode('PMCC'), cur + 6);
	cur += 10;

	// ID_APPLICATIONDIR
	const appDir = encoder.encode('C:\\WINDOWS\0');
	dv.setUint16(cur, WIN31_ID_APPLICATIONDIR, true);
	dv.setUint16(cur + 2, 0, true);
	dv.setUint16(cur + 4, 6 + appDir.length, true);
	buf.set(appDir, cur + 6);
	cur += 6 + appDir.length;

	// ID_HOTKEY
	dv.setUint16(cur, WIN31_ID_HOTKEY, true);
	dv.setUint16(cur + 2, 0, true);
	dv.setUint16(cur + 4, 8, true);
	dv.setUint16(cur + 6, 0x004e, true);
	cur += 8;

	// ID_LASTTAG
	dv.setUint16(cur, WIN31_ID_LASTTAG, true);
	dv.setUint16(cur + 2, 0xffff, true);
	dv.setUint16(cur + 4, 6, true);
	cur += 6;

	if (cur & 1) cur++;

	// GROUPDEF header
	buf.set(encoder.encode('PMCC'), 0);
	dv.setUint16(4, 0, true);
	dv.setUint16(6, cbGroup, true);
	dv.setUint16(8, 1, true);
	dv.setUint16(22, pName, true);
	dv.setUint16(24, 32, true);
	dv.setUint16(26, 32, true);
	dv.setUint16(32, 1, true);

	let sum = 0;
	for (let i = 0; i + 1 < cur; i += 2) sum = (sum + dv.getUint16(i, true)) & 0xffff;
	dv.setUint16(4, (0 - sum) & 0xffff, true);
	return buf.subarray(0, cur);
}

test('zero imports, PMCC .GRP full parse/checksum/tags, WIN.INI read/write/enum', async () => {
	resetWin31WasmForTest();
	assert.equal(WIN31_WASM_FLAG, 'vibebox.win31Wasm');
	assert.equal(DEFAULT_WIN31_WASM_URL, '/vibedos-wasm/vibe-win31.wasm');
	assert.equal(isWin31WasmEnabled(), true);

	const exp = await initWin31WasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.win31_version(), 2);

	const grp = buildTestGrp();
	new Uint8Array(exp.memory.buffer, exp.win31_in_ptr(), grp.length).set(grp);
	assert.equal(exp.win31_grp_checksum(grp.length), 0);
	assert.equal(exp.win31_parse_grp_header(grp.length), 1);
	const gdv = new DataView(exp.memory.buffer, exp.win31_grp_ptr(), 36);
	assert.equal(gdv.getUint16(32, true), 1); // item_count at GrpHeader offset 32
	assert.equal(gdv.getUint16(34, true), 1); // checksum_ok at offset 34

	const pName = gdv.getUint16(22, true);
	const gnLen = exp.win31_grp_cstr(grp.length, pName);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), gnLen)), 'Main');

	assert.equal(exp.win31_parse_grp_item(grp.length, 0), 1);
	const idv = new DataView(exp.memory.buffer, exp.win31_item_ptr(), 24);
	assert.equal(idv.getInt16(0, true), 42);
	assert.equal(idv.getInt16(2, true), 8);
	const cmdLen = exp.win31_grp_cstr(grp.length, idv.getUint16(20, true));
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), cmdLen)), 'NOTEPAD.EXE');

	assert.equal(exp.win31_find_grp_tag(grp.length, 0, WIN31_ID_HOTKEY), 1);
	const tdv = new DataView(exp.memory.buffer, exp.win31_tag_ptr(), 8);
	assert.equal(tdv.getUint16(0, true), WIN31_ID_HOTKEY);
	const hkOff = tdv.getUint16(4, true);
	assert.equal(new DataView(exp.memory.buffer, exp.win31_in_ptr() + hkOff, 2).getUint16(0, true), 0x004e);

	// WIN.INI read, int, enum, write, delete
	const ini = encoder.encode('[windows]\r\nshell=progman.exe\r\nDoubleClickSpeed=452\r\nload=\r\n[boot]\r\ndisplay.drv=vga.drv\r\n');
	new Uint8Array(exp.memory.buffer, exp.win31_in_ptr(), ini.length).set(ini);
	const sec = encoder.encode('Windows');
	const key = encoder.encode('shell');
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr(), sec.length).set(sec);
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr() + sec.length, key.length).set(key);
	const n = exp.win31_ini_get(ini.length, sec.length, key.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), n)), 'progman.exe');

	const intKey = encoder.encode('DoubleClickSpeed');
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr() + sec.length, intKey.length).set(intKey);
	assert.equal(exp.win31_ini_get_int(ini.length, sec.length, intKey.length, 0), 452);

	const secListLen = exp.win31_ini_enum_sections(ini.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), secListLen)), 'windows\0boot\0\0');

	const val = encoder.encode('winfile.exe');
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr(), sec.length).set(sec);
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr() + sec.length, key.length).set(key);
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr() + sec.length + key.length, val.length).set(val);
	const newLen = exp.win31_ini_set(ini.length, sec.length, key.length, val.length);
	assert.ok(newLen > 0);
	const updatedIni = new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), newLen).slice();
	new Uint8Array(exp.memory.buffer, exp.win31_in_ptr(), updatedIni.length).set(updatedIni);
	const n2 = exp.win31_ini_get(updatedIni.length, sec.length, key.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), n2)), 'winfile.exe');
});

test('MDI layout, FindNCHit, system metrics, and Win3.1 chrome', async () => {
	const exp = await initWin31WasmFromBytes(readFileSync(wasmPath));

	// System metrics
	assert.equal(exp.win31_get_system_metric(4), 19); // SM_CYCAPTION
	assert.equal(exp.win31_get_system_metric(32), 4); // SM_CXFRAME
	assert.equal(exp.win31_get_system_metric(38), 75); // SM_CXICONSPACING

	exp.win31_mdi_reset();
	assert.equal(exp.win31_mdi_add(1, 0, 0, 200, 150), 1);
	assert.equal(exp.win31_mdi_add(2, 0, 0, 200, 150), 1);
	assert.equal(exp.win31_mdi_add(3, 0, 0, 200, 150), 1);
	assert.equal(exp.win31_mdi_add(4, 0, 0, 200, 150), 1);
	assert.equal(exp.win31_mdi_count(), 4);

	// Tile vertical 2x2
	assert.equal(exp.win31_mdi_tile(400, 300, WIN31_MDITILE_VERTICAL, 0), 4);
	let mdi = new Int32Array(exp.memory.buffer, exp.win31_mdi_ptr(), 24);
	assert.equal(mdi[18 + 1], 200);
	assert.equal(mdi[18 + 2], 150);

	// Tile horizontal 2x2
	assert.equal(exp.win31_mdi_tile(400, 300, WIN31_MDITILE_HORIZONTAL, 0), 4);

	// Legacy cascade
	exp.win31_mdi_cascade(10, 10, 20, 200, 150);
	mdi = new Int32Array(exp.memory.buffer, exp.win31_mdi_ptr(), 12);
	assert.equal(mdi[7], 30);
	assert.equal(mdi[8], 30);

	// Arrange minimized icons
	assert.equal(exp.win31_mdi_set_flags(4, WIN31_WF_DEFAULT_MDI | WIN31_WF_MINIMIZED), 1);
	assert.equal(exp.win31_mdi_arrange_icons(400, 300, 75, 75), 1);
	mdi = new Int32Array(exp.memory.buffer, exp.win31_mdi_ptr(), 24);
	assert.equal(mdi[18 + 2], 225);

	// Hit-testing
	const style = WIN31_WF_DEFAULT_MDI | WIN31_WF_MENU | WIN31_WF_HSCROLL | WIN31_WF_VSCROLL;
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 0, 0), 13); // HTTOPLEFT
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 150, 10), 2); // HTCAPTION
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 10, 10), 3); // HTSYSMENU
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 290, 10), 9); // HTZOOM
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 270, 10), 8); // HTREDUCE
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 100, 28), 5); // HTMENU
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 100, 100), 1); // HTCLIENT
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 290, 100), 7); // HTVSCROLL
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 100, 190), 6); // HTHSCROLL
	assert.equal(exp.win31_find_nc_hit(style, 0, 0, 300, 200, 290, 190), 4); // HTGROWBOX

	// Chrome renderers
	assert.equal(exp.win31_render_window(320, 200, 1), 320 * 200);
	let px = new Uint32Array(exp.memory.buffer, exp.win31_chrome_ptr(), 320 * 200);
	assert.equal(px[0] >>> 0, 0xff000000);
	assert.equal(px[10 * 320 + 20] >>> 0, 0xff800000);

	assert.equal(exp.win31_render_window_ex(320, 200, style, 1), 320 * 200);
	px = new Uint32Array(exp.memory.buffer, exp.win31_chrome_ptr(), 320 * 200);
	assert.equal(px[0] >>> 0, 0xff000000);
	assert.equal(px[10 * 320 + 80] >>> 0, 0xff800000);

	assert.equal(exp.win31_render_button(80, 24, 0, 1), 80 * 24);
	assert.equal(exp.win31_render_scrollbar(16, 120, 1, 10, 30), 16 * 120);
});

test('microbenchmark: win31_render_window 320x200 WASM vs JS', async () => {
	const exp = await initWin31WasmFromBytes(readFileSync(wasmPath));
	const ITERS = 300;
	const W = 320, H = 200;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.win31_render_window(W, H, i & 1);
	const wasmMs = performance.now() - t0;

	const buf = new Uint32Array(W * H);
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const tb = (i & 1) ? 0xff800000 : 0xffffffff;
		for (let y = 0; y < H; y++) {
			const row = y * W;
			for (let x = 0; x < W; x++) {
				let px = 0xffffffff;
				if (x === 0 || y === 0 || x + 1 === W || y + 1 === H) px = 0xff000000;
				else if (x < 3 || y < 3 || x + 3 >= W || y + 3 >= H) px = 0xffc0c0c0;
				else if (y < 21) px = y === 20 ? 0xff000000 : tb;
				buf[row + x] = px;
			}
		}
		accJ += W * H;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench win31] ${ITERS}x(320x200) window: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
