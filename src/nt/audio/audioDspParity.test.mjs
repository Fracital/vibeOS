// Parity & benchmark suite for public/vibedos-wasm/vibe-audio-dsp.wasm
// Run: node --experimental-transform-types --test src/nt/audio/audioDspParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initAudioDspWasmFromBytes, resetAudioDspWasmForTest } from './wasmAudioDspLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-audio-dsp.wasm');

test('zero imports, IMA-ADPCM decode, and stereo PCM16->F32 mix', async () => {
	resetAudioDspWasmForTest();
	const exp = await initAudioDspWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.audio_dsp_version(), 1);

	const adpcm = new Uint8Array(exp.memory.buffer, exp.audio_dsp_adpcm_ptr(), 2);
	adpcm.set([0x17, 0x00]);
	assert.equal(exp.audio_dsp_decode_ima_adpcm(2, 0, 0), 4);
	const pcm = new Int16Array(exp.memory.buffer, exp.audio_dsp_pcm_ptr(), 4);
	assert.notEqual(pcm[0], 0);

	pcm.set([16384, -16384, 0, 0]);
	exp.audio_dsp_clear_mix(4);
	exp.audio_dsp_mix_mono_pcm16(2, 1.0, 0.5);
	const mix = new Float32Array(exp.memory.buffer, exp.audio_dsp_mix_ptr(), 4);
	assert.ok(Math.abs(mix[0] - 0.5) < 1e-5);
	assert.ok(Math.abs(mix[1] - 0.25) < 1e-5);
	assert.ok(Math.abs(mix[2] + 0.5) < 1e-5);
	assert.ok(Math.abs(mix[3] + 0.25) < 1e-5);
});

test('microbenchmark: audio-dsp stereo mix 4096 frames WASM vs JS', async () => {
	const exp = await initAudioDspWasmFromBytes(readFileSync(wasmPath));
	const N = 4096;
	const pcm = new Int16Array(exp.memory.buffer, exp.audio_dsp_pcm_ptr(), N);
	const jsPcm = new Int16Array(N);
	const jsMix = new Float32Array(N * 2);
	for (let i = 0; i < N; i++) { pcm[i] = (i * 17) & 0x3fff; jsPcm[i] = pcm[i]; }
	const ITERS = 5_000;
	const t0 = performance.now();
	for (let i = 0; i < ITERS; i++) {
		exp.audio_dsp_clear_mix(N);
		exp.audio_dsp_mix_mono_pcm16(N, 0.8, 0.6);
	}
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	const inv = 1 / 32768;
	for (let i = 0; i < ITERS; i++) {
		jsMix.fill(0);
		for (let k = 0; k < N; k++) {
			const s = jsPcm[k] * inv;
			jsMix[k * 2] = Math.max(-1, Math.min(1, jsMix[k * 2] + s * 0.8));
			jsMix[k * 2 + 1] = Math.max(-1, Math.min(1, jsMix[k * 2 + 1] + s * 0.6));
		}
	}
	const jsMs = performance.now() - t1;
	console.log(`[bench audio-dsp] ${ITERS}x${N} mix: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
