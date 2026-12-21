// Parity & benchmark suite for public/vibedos-wasm/vibe-dxdiag.wasm
// Run: node --experimental-transform-types --test src/nt/dxdiag/dxdiagParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-dxdiag.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, hw accel flags, DirectX version & report formatter', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.dxdiag_version(), 1);
	assert.equal(exp.dxdiag_get_hw_flags(), 7);
	exp.dxdiag_set_hw_flag(2, 0);
	assert.equal(exp.dxdiag_get_hw_flags(), 5);
	exp.dxdiag_set_sound_accel(1);
	assert.equal(exp.dxdiag_get_sound_accel(), 1);

	const ln = exp.dxdiag_sound_accel_label(1);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.dxdiag_out_ptr(), ln)), 'Basic acceleration');

	const vn = exp.dxdiag_format_dx_version(4, 9, 904);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.dxdiag_out_ptr(), vn)), 'DirectX 9.0c (4.09.0000.0904)');

	const k = encoder.encode('DirectX Version');
	const v = encoder.encode('DirectX 9.0c');
	new Uint8Array(exp.memory.buffer, exp.dxdiag_in_ptr(), k.length).set(k);
	new Uint8Array(exp.memory.buffer, exp.dxdiag_in_ptr() + k.length, v.length).set(v);
	const rn = exp.dxdiag_format_kv_line(k.length, v.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.dxdiag_out_ptr(), rn)), '      DirectX Version: DirectX 9.0c\r\n');
});

test('microbenchmark: dxdiag version formatter WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.dxdiag_format_dx_version(4, 9, 900 + (i % 5));
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const b = 900 + (i % 5);
		const lbl = b >= 904 ? 'DirectX 9.0c' : (b >= 902 ? 'DirectX 9.0b' : 'DirectX 9.0');
		accJ += `${lbl} (4.09.0000.${String(b).padStart(4, '0')})`.length;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench dxdiag] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
