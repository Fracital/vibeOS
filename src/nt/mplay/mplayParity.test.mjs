// Parity & benchmark suite for public/vibedos-wasm/vibe-mplay.wasm
// Run: node --experimental-transform-types --test src/nt/mplay/mplayParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-mplay.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

function refFormatTimeMs(ms) {
	const total = Math.floor(ms / 1000);
	const r = ms % 1000;
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
}

test('zero imports, transport state machine, selection, and repeat', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.mplay_version(), 1);
	exp.mplay_load(10000);
	exp.mplay_set_selection(2000, 6000);
	exp.mplay_set_options(1, 1);
	exp.mplay_play();
	assert.equal(exp.mplay_state(), 1);
	assert.equal(exp.mplay_position_ms(), 2000);
	exp.mplay_tick(5000);
	assert.equal(exp.mplay_position_ms(), 3000);
	exp.mplay_pause();
	assert.equal(exp.mplay_state(), 2);
	exp.mplay_stop();
	assert.equal(exp.mplay_state(), 0);
	assert.equal(exp.mplay_position_ms(), 2000);
});

test('trackbar mapping and time/TMSF/title formatters', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.mplay_pos_to_tick(5000, 10000, 1000), 500);
	assert.equal(exp.mplay_tick_to_pos(250, 10000, 1000), 2500);

	const n1 = exp.mplay_format_time_ms(3_661_234, 1);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.mplay_out_ptr(), n1)), refFormatTimeMs(3_661_234));
	const n2 = exp.mplay_format_tmsf(2, 3, 4, 55);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.mplay_out_ptr(), n2)), '02:03:04:55');

	const app = encoder.encode('Media Player');
	new Uint8Array(exp.memory.buffer, exp.mplay_name_ptr(), app.length).set(app);
	const n3 = exp.mplay_format_title(0, app.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.mplay_out_ptr(), n3)), '(Untitled) - Media Player');
});

test('microbenchmark: mplay time formatting WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.mplay_format_time_ms(i * 37, 1);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += refFormatTimeMs(i * 37).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench mplay] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
