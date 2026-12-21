// Parity & benchmark suite for public/vibedos-wasm/vibe-sndrec.wasm
// Run: node --experimental-transform-types --test src/nt/sndrec/sndrecParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-sndrec.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, WAV header round-trip, duration math, and PCM effects', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.sndrec_version(), 1);
	assert.equal(exp.sndrec_write_wav_header(1, 22050, 16, 44100), 44);
	assert.equal(exp.sndrec_parse_wav_header(44), 1);
	const dv = new DataView(exp.memory.buffer, exp.sndrec_info_ptr(), 16);
	assert.equal(dv.getUint16(0, true), 1);
	assert.equal(dv.getUint16(2, true), 16);
	assert.equal(dv.getUint32(4, true), 22050);
	assert.equal(dv.getUint32(8, true), 44100);
	assert.equal(exp.sndrec_bytes_to_ms(44100, 1, 22050, 16), 1000);

	const pcm = new Int16Array(exp.memory.buffer, exp.sndrec_pcm_ptr(), 3);
	pcm.set([1000, 2000, -30000]);
	exp.sndrec_scale_pcm16(3, 5, 4);
	assert.deepEqual([...pcm], [1250, 2500, -32768]);
	exp.sndrec_reverse_pcm16(3);
	assert.deepEqual([...pcm], [-32768, 2500, 1250]);
});

test('microbenchmark: sndrec PCM16 scale WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const N = 4096;
	const pcm = new Int16Array(exp.memory.buffer, exp.sndrec_pcm_ptr(), N);
	const jsPcm = new Int16Array(N);
	for (let i = 0; i < N; i++) { pcm[i] = i - 2048; jsPcm[i] = i - 2048; }
	const ITERS = 10_000;
	const t0 = performance.now();
	for (let i = 0; i < ITERS; i++) exp.sndrec_scale_pcm16(N, 5, 4);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	for (let i = 0; i < ITERS; i++) {
		for (let k = 0; k < N; k++) {
			let v = ((jsPcm[k] * 5) / 4) | 0;
			if (v > 32767) v = 32767; else if (v < -32768) v = -32768;
			jsPcm[k] = v;
		}
	}
	const jsMs = performance.now() - t1;
	console.log(`[bench sndrec] ${ITERS}x${N} scale_pcm16: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
