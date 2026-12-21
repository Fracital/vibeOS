// Parity & benchmark suite for vibe-calc.wasm ratpak transcendentals
// Run: node --experimental-transform-types --test src/nt/calc/ratpakParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-calc.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

function approx(got, want, eps = 1e-11, label = '') {
	const diff = Math.abs(got - want);
	assert.ok(diff <= eps * Math.max(1, Math.abs(want)), `${label}: got=${got} want=${want} diff=${diff}`);
}

test('zero imports and ratpak sin/cos/tan/deg/rad/grad parity', async () => {
	const { exp } = await loadWasm();
	for (const x of [-10, -3.14159, -0.5, 0, 0.5, 1.0, 2.345, 100.0]) {
		approx(exp.calc_sin_rad(x), Math.sin(x), 1e-11, `sin(${x})`);
		approx(exp.calc_cos_rad(x), Math.cos(x), 1e-11, `cos(${x})`);
		approx(exp.calc_tan_rad(x), Math.tan(x), 1e-10, `tan(${x})`);
	}
	approx(exp.calc_sin_mode(30, 0), 0.5, 1e-12, 'sin(30 deg)');
	approx(exp.calc_cos_mode(60, 0), 0.5, 1e-12, 'cos(60 deg)');
	approx(exp.calc_sin_mode(100, 2), 1.0, 1e-12, 'sin(100 grad)');
});

test('ratpak exp/ln/sqrt/pow parity', async () => {
	const { exp } = await loadWasm();
	for (const x of [-20, -5, -1, 0, 0.5, 1, 5, 20]) {
		approx(exp.calc_exp(x), Math.exp(x), 1e-11, `exp(${x})`);
	}
	for (const x of [0.001, 0.5, 1, 2, Math.E, 10, 1000, 1e12]) {
		approx(exp.calc_ln(x), Math.log(x), 1e-11, `ln(${x})`);
	}
	for (const x of [0, 0.25, 2, 9, 12345.6789]) {
		approx(exp.calc_sqrt(x), Math.sqrt(x), 1e-12, `sqrt(${x})`);
	}
	approx(exp.calc_pow(2, 10), 1024, 1e-9, '2^10');
	approx(exp.calc_pow(-2, 3), -8, 1e-11, '(-2)^3');
});

test('microbenchmark: ratpak sin_rad WASM vs Math.sin', async () => {
	const { exp } = await loadWasm();
	const ITERS = 500_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.calc_sin_rad(i * 0.001);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += Math.sin(i * 0.001);
	const jsMs = performance.now() - t1;
	assert.ok(Math.abs(accW - accJ) < 1e-6);
	console.log(`[bench calc-ratpak] ${ITERS} sin_rad: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
