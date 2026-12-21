// Parity & benchmark suite for public/vibedos-wasm/vibe-sndvol.wasm
// Run: node --experimental-transform-types --test src/nt/sndvol/sndvolParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-sndvol.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

function refVolToCentiDb(vol) {
	if (vol === 0) return -9600;
	if (vol >= 65535) return 0;
	return Math.max(-9600, Math.min(0, Math.round(2000 * Math.log10(vol / 65535))));
}

test('zero imports, balance math, and mute state machine', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.sndvol_version(), 1);
	const st = exp.sndvol_apply_balance(10000, -50);
	assert.equal(st & 0xffff, 10000);
	assert.equal(st >>> 16, 5000);

	exp.sndvol_reset();
	exp.sndvol_set_line(0, 32768, 0, 0); // master 50%
	exp.sndvol_set_line(1, 65535, 100, 0); // wave 100% hard right
	const eff = exp.sndvol_effective_line_stereo(1);
	assert.equal(eff & 0xffff, 0);
	assert.equal(eff >>> 16, 32768);
	exp.sndvol_set_line(0, 32768, 0, 1); // master mute
	assert.equal(exp.sndvol_effective_line_stereo(1), 0);
});

test('logarithmic dB attenuation curve parity', async () => {
	const { exp } = await loadWasm();
	for (const vol of [0, 1, 100, 1024, 8192, 16384, 32768, 49152, 65535]) {
		const got = exp.sndvol_volume_to_centi_db(vol);
		const ref = refVolToCentiDb(vol);
		assert.ok(Math.abs(got - ref) <= 2, `vol=${vol} got=${got} ref=${ref}`);
	}
	const back = exp.sndvol_centi_db_to_volume(-602);
	assert.ok(Math.abs(back - 32768) <= 30, `back=${back}`);
});

test('microbenchmark: sndvol volume_to_centi_db WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 1; i <= ITERS; i++) accW += exp.sndvol_volume_to_centi_db(i & 0xffff);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 1; i <= ITERS; i++) accJ += refVolToCentiDb(i & 0xffff);
	const jsMs = performance.now() - t1;
	assert.ok(Math.abs(accW - accJ) < 10_000);
	console.log(`[bench sndvol] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
