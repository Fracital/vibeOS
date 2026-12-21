// Parity & benchmark suite for public/vibedos-wasm/vibe-moviemk.wasm
// Run: node --experimental-transform-types --test src/nt/moviemk/moviemkParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initMoviemkWasmFromBytes, resetMoviemkWasmForTest } from './wasmMoviemkLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-moviemk.wasm');

test('zero imports, audio_ready=1, timeline clip split & transition math', async () => {
	resetMoviemkWasmForTest();
	const exp = await initMoviemkWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.moviemk_version(), 1);
	assert.equal(exp.moviemk_audio_ready(), 1);

	exp.moviemk_reset();
	assert.equal(exp.moviemk_add_clip(1, 10000), 1);
	assert.equal(exp.moviemk_add_clip(2, 5000), 1);
	assert.equal(exp.moviemk_total_duration_ms(), 15000);
	exp.moviemk_seek(4000);
	assert.equal(exp.moviemk_playhead_ms(), 4000);
	assert.equal(exp.moviemk_split_at_playhead(), 1);
	assert.equal(exp.moviemk_clip_count(), 3);
	assert.equal(exp.moviemk_total_duration_ms(), 15000);
	assert.equal(exp.moviemk_clip_index_at(12000), 2);
	exp.moviemk_set_transition(0, 2, 1000);
	assert.equal(exp.moviemk_total_duration_ms(), 14000);
});

test('microbenchmark: moviemk clip_index_at WASM vs JS', async () => {
	const exp = await initMoviemkWasmFromBytes(readFileSync(wasmPath));
	exp.moviemk_reset();
	const durs = [];
	for (let i = 0; i < 32; i++) { exp.moviemk_add_clip(i, 1000); durs.push(1000); }
	const ITERS = 200_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.moviemk_clip_index_at(i & 31999);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const ms = i & 31999;
		let acc = 0, idx = -1;
		for (let k = 0; k < durs.length; k++) {
			if (ms >= acc && ms < acc + durs[k]) { idx = k; break; }
			acc += durs[k];
		}
		accJ += idx;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench moviemk] ${ITERS} clip lookups: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
