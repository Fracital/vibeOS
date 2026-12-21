// Parity & benchmark suite for public/vibedos-wasm/vibe-wmplayer.wasm
// Run: node --experimental-transform-types --test src/nt/wmplayer/wmplayerParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initWmplayerWasmFromBytes, resetWmplayerWasmForTest } from './wasmWmplayerLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-wmplayer.wasm');

test('zero imports, playlist, transport, EQ presets, spectrum visualizer', async () => {
	resetWmplayerWasmForTest();
	const exp = await initWmplayerWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.wmplayer_version(), 1);
	exp.wmplayer_reset();
	exp.wmplayer_set_playlist(3, 1);
	exp.wmplayer_play();
	assert.equal(exp.wmplayer_state(), 1);
	assert.equal(exp.wmplayer_next(), 1);
	assert.equal(exp.wmplayer_next(), 2);
	assert.equal(exp.wmplayer_next(), 0);
	assert.equal(exp.wmplayer_prev(), 2);
	exp.wmplayer_apply_eq_preset(1);
	const eq = new Int8Array(exp.memory.buffer, exp.wmplayer_eq_ptr(), 10);
	assert.equal(eq[0], 5);

	const bars = new Uint8Array(exp.memory.buffer, exp.wmplayer_bars_ptr(), 16);
	bars[0] = 80;
	assert.equal(exp.wmplayer_render_spectrum(160, 64), 160 * 64);
	const vis = new Uint32Array(exp.memory.buffer, exp.wmplayer_vis_ptr(), 160 * 64);
	assert.notEqual(vis[63 * 160 + 2] >>> 0, 0xff0a120a);
});

test('microbenchmark: wmplayer spectrum render 160x64 WASM vs JS', async () => {
	const exp = await initWmplayerWasmFromBytes(readFileSync(wasmPath));
	const bars = new Uint8Array(exp.memory.buffer, exp.wmplayer_bars_ptr(), 16);
	for (let i = 0; i < 16; i++) bars[i] = 30 + (i * 4);
	const ITERS = 1_000;
	const W = 160, H = 64;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.wmplayer_render_spectrum(W, H);
	const wasmMs = performance.now() - t0;

	const vis = new Uint32Array(W * H);
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		for (let y = 0; y < H; y++) {
			const row = y * W, fb = H - 1 - y;
			for (let x = 0; x < W; x++) {
				const bi = Math.min(15, (x / 10) | 0);
				const bh = ((bars[bi] * H) / 100) | 0;
				vis[row + x] = (x % 10 < 8 && fb < bh && (fb & 3) !== 3) ? 0xff20e020 : 0xff0a120a;
			}
		}
		accJ += W * H;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench wmplayer] ${ITERS}x(160x64) vis: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
