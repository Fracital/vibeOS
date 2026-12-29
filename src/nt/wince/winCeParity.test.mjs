import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import {
	ALL_CE_VERSIONS,
	CE_CEDB_MAGIC,
	CE_EDB_MAGIC,
	CE_ROM_SIGNATURE,
	CE_ROM_SIGNATURE_OFFSET,
	CE_VERSION_100,
	CE_VERSION_200,
	CE_VERSION_211,
	CE_VERSION_300,
	CE_VERSION_420,
	CE_VERSION_500,
	CE_VERSION_600,
	CE_VERSION_700,
	CE_VERSION_800,
	initWinCeWasmFromBytes,
	parseCeCedbHeader,
	parseCeRomHdr,
	readCeProfile,
	resetWinCeWasmForTest,
} from './wasmWinCeLoader.ts';

const WASM_PATH = path.resolve('public/vibedos-wasm/vibe-wince.wasm');
const enc = new TextEncoder();

test('vibe-wince.wasm has zero imports and covers all 9 CE versions', async () => {
	resetWinCeWasmForTest();
	const bytes = fs.readFileSync(WASM_PATH);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0, 'must have zero imports');

	const ex = await initWinCeWasmFromBytes(bytes);
	assert.ok(ex);
	assert.equal(ex.wince_abi_version(), 1);

	for (const ver of ALL_CE_VERSIONS) {
		const prof = readCeProfile(ex, ver);
		assert.ok(prof, `profile missing for CE ${ver}`);
		assert.equal(prof.versionId, ver);
		assert.equal(ex.wince_nk_reset(ver), 1);

		if (ver < CE_VERSION_600) {
			assert.equal(prof.unifiedKernel, false);
			assert.equal(prof.maxProcesses, 32);
			assert.equal(prof.userVmBytes, 1 << 25);
			for (let i = 1; i < 32; i++) {
				assert.notEqual(ex.wince_nk_alloc_slot() >>> 0, 0xffffffff);
			}
			assert.equal(ex.wince_nk_alloc_slot() >>> 0, 0xffffffff);
		} else {
			assert.equal(prof.unifiedKernel, true);
			assert.equal(prof.maxProcesses, 32768);
			assert.equal(prof.userVmBytes, 0x80000000);
			assert.equal(prof.maxHandlesPerProc, 0x10000);
			for (let i = 0; i < 40; i++) {
				assert.notEqual(ex.wince_nk_alloc_slot() >>> 0, 0xffffffff);
			}
		}

		if (ver >= CE_VERSION_700) {
			assert.equal(prof.hasCompositor, true);
			assert.equal(prof.maxTouchContacts, 16);
		}
	}

	assert.deepEqual(
		[
			CE_VERSION_100,
			CE_VERSION_200,
			CE_VERSION_211,
			CE_VERSION_300,
			CE_VERSION_420,
			CE_VERSION_500,
			CE_VERSION_600,
			CE_VERSION_700,
			CE_VERSION_800,
		],
		[...ALL_CE_VERSIONS],
	);
});

test('vibe-wince.wasm NK handles, PSL dispatch, GWES chrome, touch & cursor suppression', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const ex = await initWinCeWasmFromBytes(bytes);
	assert.ok(ex);

	assert.equal(ex.wince_nk_reset(CE_VERSION_700), 1);
	const h1 = ex.wince_nk_alloc_handle(22, 0xdeadbeef, 0x1f0003) >>> 0;
	const h2 = ex.wince_nk_alloc_handle(23, 0xcafebabe, 0x1f0003) >>> 0;
	assert.equal(ex.wince_nk_lookup_handle(h1) >>> 0, 0xdeadbeef);
	assert.equal(ex.wince_nk_lookup_api_set(h2), 23);
	assert.equal(ex.wince_nk_handle_count(), 2);
	assert.equal(ex.wince_nk_close_handle(h1), 1);
	assert.equal(ex.wince_nk_lookup_handle(h1), 0);
	assert.notEqual(ex.wince_nk_psl_dispatch(0, 12, 4, 1), 0);
	assert.equal(ex.wince_nk_psl_dispatch(0, 12, 15, 1), 0);

	// Duplicate-cursor suppression
	ex.wince_gwes_set_host_cursor(1);
	assert.equal(ex.wince_gwes_should_draw_cursor(), 0);
	ex.wince_gwes_set_host_cursor(0);
	ex.wince_gwes_dispatch_mouse(80, 90, 1, 320, 240);
	assert.equal(ex.wince_gwes_should_draw_cursor(), 1);
	assert.equal(ex.wince_gwes_set_touch_calib(1, 0, -10, 0, 1, -20, 1), 1);
	const xy = ex.wince_gwes_dispatch_touch(0, 110, 120, 1, 1, 320, 240);
	assert.equal(xy & 0xffff, 100);
	assert.equal((xy >>> 16) & 0xffff, 100);
	assert.equal(ex.wince_gwes_should_draw_cursor(), 0);
	assert.equal(ex.wince_gwes_active_touch_count(), 1);

	// Per-version chrome render & hit-test
	const fb = new Uint32Array(ex.memory.buffer, ex.wince_fb_ptr(), 320 * 240);
	for (const ver of ALL_CE_VERSIONS) {
		const prof = readCeProfile(ex, ver);
		assert.ok(prof);
		assert.equal(ex.wince_gwes_render_frame(ver, 320, 240, 20, 20, 200, 140), 320 * 240);
		assert.equal(fb[0] >>> 0, prof.desktopColor);
		assert.equal(fb[239 * 320 + 200] >>> 0, prof.taskbarColor);
		assert.equal(ex.wince_gwes_hit_test(ver, 320, 240, 20, 20, 200, 140, 10, 235), 101);
	}
});

test('vibe-wince.wasm ROM/XIP, CEDB/EDB, and CE app helpers + benchmark', async () => {
	const bytes = fs.readFileSync(WASM_PATH);
	const ex = await initWinCeWasmFromBytes(bytes);
	assert.ok(ex);

	const romBuf = new Uint8Array(256);
	const dv = new DataView(romBuf.buffer);
	dv.setUint32(CE_ROM_SIGNATURE_OFFSET, CE_ROM_SIGNATURE, true);
	dv.setUint32(CE_ROM_SIGNATURE_OFFSET + 4, 0x80, true);
	dv.setUint32(0x80, 0x01000000, true);
	dv.setUint32(0x90, 42, true);
	dv.setUint32(0xb0, 17, true);
	const rom = parseCeRomHdr(ex, romBuf);
	assert.equal(rom.valid, true);
	assert.equal(rom.numMods, 42);
	assert.equal(rom.numFiles, 17);

	const dbBuf = new Uint8Array(32);
	const dbv = new DataView(dbBuf.buffer);
	dbv.setUint32(0, CE_EDB_MAGIC, true);
	dbv.setUint32(4, 2, true);
	dbv.setUint32(8, 5, true);
	dbv.setUint32(12, 123, true);
	const edb = parseCeCedbHeader(ex, dbBuf);
	assert.equal(edb.valid, true);
	assert.equal(edb.isEdb, true);
	assert.equal(edb.dbCount, 5);
	assert.equal(edb.totalRecords, 123);

	dbv.setUint32(0, CE_CEDB_MAGIC, true);
	assert.equal(parseCeCedbHeader(ex, dbBuf).isEdb, false);

	// Apps: explorer, cmd, calc, pword, iesample
	ex.wince_explorer_reset();
	assert.equal(ex.wince_explorer_toggle_start(), 1);
	assert.equal(ex.wince_explorer_add_task(101), 1);
	assert.equal(ex.wince_explorer_task_count(), 1);
	assert.equal(ex.wince_explorer_remove_task(101), 1);
	assert.equal(ex.wince_explorer_task_count(), 0);

	const writeIo = (s) => {
		const b = enc.encode(s);
		new Uint8Array(ex.memory.buffer, ex.wince_io_ptr(), b.length).set(b);
		return b.length;
	};
	assert.equal(ex.wince_cmd_lookup(writeIo('start explorer.exe')), 1);
	assert.equal(ex.wince_cmd_lookup(writeIo('winlist')), 15);
	assert.equal(ex.wince_calc_eval(3, 6, 7), 42);
	const pw = ex.wince_pword_count(writeIo('hello world\nfrom wince'));
	assert.equal(Number(pw >> 32n), 2);
	assert.equal(Number(pw & 0xffffffffn), 4);
	assert.equal(ex.wince_iesample_classify_url(writeIo('https://example.com')), 2);

	// Lightweight micro-benchmark (1000 chrome renders @ 320x240? No, 100 renders for fast CI)
	const t0 = performance.now();
	for (let i = 0; i < 100; i++) {
		ex.wince_gwes_render_frame(ALL_CE_VERSIONS[i % 6], 320, 240, 20, 20, 200, 140);
	}
	const renderMs = performance.now() - t0;
	const t1 = performance.now();
	for (let i = 0; i < 10000; i++) {
		ex.wince_nk_psl_dispatch(0, i & 0xff, 4, 1);
	}
	const pslMs = performance.now() - t1;
	console.log(
		`vibe-wince.wasm bench: 100x 320x240 chrome=${renderMs.toFixed(2)}ms, 10000x PSL=${pslMs.toFixed(2)}ms`,
	);
	assert.ok(renderMs < 5000);
	assert.ok(pslMs < 5000);
});
