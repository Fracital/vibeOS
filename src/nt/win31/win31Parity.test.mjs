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
	WIN31_WASM_FLAG,
	initWin31WasmFromBytes,
	isWin31WasmEnabled,
	resetWin31WasmForTest,
} from './wasmWin31Loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-win31.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('zero imports, PMCC .GRP parser, WIN.INI lookup, MDI cascade, and Win3.1 chrome', async () => {
	resetWin31WasmForTest();
	assert.equal(WIN31_WASM_FLAG, 'vibebox.win31Wasm');
	assert.equal(DEFAULT_WIN31_WASM_URL, '/vibedos-wasm/vibe-win31.wasm');
	assert.equal(isWin31WasmEnabled(), true);

	const exp = await initWin31WasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.win31_version(), 1);

	const grp = new Uint8Array(24);
	grp.set(encoder.encode('PMCC'), 0);
	grp[22] = 7;
	new Uint8Array(exp.memory.buffer, exp.win31_in_ptr(), grp.length).set(grp);
	assert.equal(exp.win31_parse_grp_header(grp.length), 1);
	const gdv = new DataView(exp.memory.buffer, exp.win31_grp_ptr(), 24);
	assert.equal(gdv.getUint16(22, true), 7);

	const ini = encoder.encode('[windows]\r\nshell=progman.exe\r\nload=\r\n');
	const sec = encoder.encode('Windows');
	const key = encoder.encode('shell');
	new Uint8Array(exp.memory.buffer, exp.win31_in_ptr(), ini.length).set(ini);
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr(), sec.length).set(sec);
	new Uint8Array(exp.memory.buffer, exp.win31_meta_ptr() + sec.length, key.length).set(key);
	const n = exp.win31_ini_get(ini.length, sec.length, key.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.win31_out_ptr(), n)), 'progman.exe');

	exp.win31_mdi_reset();
	assert.equal(exp.win31_mdi_add(1, 0, 0, 200, 150), 1);
	assert.equal(exp.win31_mdi_add(2, 0, 0, 200, 150), 1);
	exp.win31_mdi_cascade(10, 10, 20, 200, 150);
	const mdi = new Int32Array(exp.memory.buffer, exp.win31_mdi_ptr(), 12);
	assert.equal(mdi[7], 30);
	assert.equal(mdi[8], 30);

	assert.equal(exp.win31_render_window(320, 200, 1), 320 * 200);
	const px = new Uint32Array(exp.memory.buffer, exp.win31_chrome_ptr(), 320 * 200);
	assert.equal(px[0] >>> 0, 0xff000000);
	assert.equal(px[10 * 320 + 20] >>> 0, 0xff800000);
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
