// Parity & benchmark suite for public/vibedos-wasm/vibe-win16.wasm
// Run: node --experimental-transform-types --test src/nt/win16/win16Parity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initWin16WasmFromBytes, resetWin16WasmForTest } from './wasmWin16Loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-win16.wasm');

test('zero imports, Win16 LDT selectors, GlobalAlloc, and 16:16 far-ptr conversion', async () => {
	resetWin16WasmForTest();
	const exp = await initWin16WasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.win16_version(), 1);
	exp.win16_reset();
	const s = exp.win16_global_alloc(100, 0x02);
	assert.ok(s !== 0);
	const base = exp.win16_selector_base(s) >>> 0;
	assert.equal(exp.win16_selector_limit(s) >>> 0, 111); // 16-byte aligned 112 - 1
	assert.equal(exp.win16_far_to_linear(s, 16) >>> 0, base + 16);
	assert.equal(exp.win16_far_to_linear(s, 200), 0);
	assert.equal(exp.win16_free_selector(s), 1);
	assert.equal(exp.win16_far_to_linear(s, 0), 0);
});

test('microbenchmark: win16 far_to_linear WASM vs JS', async () => {
	const exp = await initWin16WasmFromBytes(readFileSync(wasmPath));
	exp.win16_reset();
	const s = exp.win16_global_alloc(4096, 0x02);
	const base = exp.win16_selector_base(s);
	const ITERS = 500_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.win16_far_to_linear(s, i & 4095);
	const wasmMs = performance.now() - t0;

	const ldt = new Uint32Array(256 * 2);
	ldt[(s >> 3) * 2] = base;
	ldt[(s >> 3) * 2 + 1] = 4095;
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const idx = (s >> 3) * 2;
		const off = i & 4095;
		accJ += off <= ldt[idx + 1] ? ldt[idx] + off : 0;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench win16] ${ITERS} far_to_linear: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
