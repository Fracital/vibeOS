// Parity & benchmark suite for public/vibedos-wasm/vibe-magnify.wasm
// Run: node --experimental-transform-types --test src/nt/magnify/magnifyParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-magnify.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, viewport clamp, nearest-neighbor zoom, and invert', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.magnify_version(), 1);
	assert.equal(exp.magnify_compute_viewport(0, 0, 800, 600, 200, 100, 2), 0);
	const br = exp.magnify_compute_viewport(800, 600, 800, 600, 200, 100, 2);
	assert.equal(br & 0xffff, 700);
	assert.equal(br >>> 16, 550);

	const src = new Uint32Array(exp.memory.buffer, exp.magnify_src_ptr(), 4);
	src.set([0xff112233, 0xff445566, 0xff778899, 0xffaabbcc]);
	assert.equal(exp.magnify_zoom_nearest(2, 2, 4, 4, 0, 0, 2, 0), 16);
	const dst = new Uint32Array(exp.memory.buffer, exp.magnify_dst_ptr(), 16);
	assert.equal(dst[0] >>> 0, 0xff112233);
	assert.equal(dst[15] >>> 0, 0xffaabbcc);
	exp.magnify_zoom_nearest(2, 2, 4, 4, 0, 0, 2, 1);
	assert.equal(dst[0] >>> 0, 0xffeeddcc);
});

test('microbenchmark: magnify 128x128 2x zoom WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const src = new Uint32Array(exp.memory.buffer, exp.magnify_src_ptr(), 64 * 64);
	const jsSrc = new Uint32Array(64 * 64);
	const jsDst = new Uint32Array(128 * 128);
	for (let i = 0; i < 64 * 64; i++) { src[i] = 0xff000000 | i; jsSrc[i] = 0xff000000 | i; }
	const ITERS = 2_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.magnify_zoom_nearest(64, 64, 128, 128, 0, 0, 2, i & 1);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const mask = (i & 1) ? 0x00ffffff : 0;
		for (let dy = 0; dy < 128; dy++) {
			const srow = (dy >> 1) * 64;
			const drow = dy * 128;
			for (let dx = 0; dx < 128; dx++) jsDst[drow + dx] = jsSrc[srow + (dx >> 1)] ^ mask;
		}
		accJ += 128 * 128;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench magnify] ${ITERS}x(128x128) zoom: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
