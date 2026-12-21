// Parity & benchmark suite for public/vibedos-wasm/vibe-crt-math.wasm
// Run: node --experimental-transform-types --test src/nt/crt/crtMathParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-crt-math.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

function approx(got, want, eps = 1e-11, label = '') {
	assert.ok(Math.abs(got - want) <= eps * Math.max(1, Math.abs(want)), `${label}: got=${got} want=${want}`);
}

test('zero imports, classification, and rounding parity', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.crt_math_version(), 1);
	assert.equal(exp.crt_math_fpclassify(0), 0);
	assert.equal(exp.crt_math_fpclassify(Infinity), 1);
	assert.equal(exp.crt_math_fpclassify(NaN), 2);
	assert.equal(exp.crt_math_fpclassify(5e-324), 3);
	assert.equal(exp.crt_math_fpclassify(1.5), 4);
	assert.equal(exp.crt_math_floor(-1.2), -2);
	assert.equal(exp.crt_math_ceil(-1.2), -1);
	assert.equal(exp.crt_math_trunc(-1.8), -1);
	assert.equal(exp.crt_math_round(2.5), 3);
	approx(exp.crt_math_fmod(7.5, 2.2), 7.5 % 2.2, 1e-12, 'fmod');
	approx(exp.crt_math_hypot(3, 4), 5, 1e-12, 'hypot');
});

test('transcendental parity', async () => {
	const { exp } = await loadWasm();
	for (const x of [-5, -1, 0, 0.5, 1, 3.14]) {
		approx(exp.crt_math_exp(x), Math.exp(x), 1e-11, `exp(${x})`);
		approx(exp.crt_math_sin(x), Math.sin(x), 1e-11, `sin(${x})`);
		approx(exp.crt_math_cos(x), Math.cos(x), 1e-11, `cos(${x})`);
		approx(exp.crt_math_atan(x), Math.atan(x), 1e-11, `atan(${x})`);
	}
	for (const x of [0.01, 0.5, 1, 2, 10, 1000]) {
		approx(exp.crt_math_log(x), Math.log(x), 1e-11, `log(${x})`);
		approx(exp.crt_math_log10(x), Math.log10(x), 1e-11, `log10(${x})`);
		approx(exp.crt_math_sqrt(x), Math.sqrt(x), 1e-12, `sqrt(${x})`);
	}
	approx(exp.crt_math_atan2(1, -1), Math.atan2(1, -1), 1e-11, 'atan2');
});

test('microbenchmark: crt-math hypot WASM vs JS Math.hypot', async () => {
	const { exp } = await loadWasm();
	const ITERS = 500_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 1; i <= ITERS; i++) accW += exp.crt_math_hypot(i * 0.3, i * 0.4);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 1; i <= ITERS; i++) accJ += Math.hypot(i * 0.3, i * 0.4);
	const jsMs = performance.now() - t1;
	assert.ok(Math.abs(accW - accJ) / accJ < 1e-10);
	console.log(`[bench crt-math] ${ITERS} hypot: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
