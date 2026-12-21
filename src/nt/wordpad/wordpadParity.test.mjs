// Parity & benchmark suite for public/vibedos-wasm/vibe-wordpad.wasm
// Run: node --experimental-transform-types --test src/nt/wordpad/wordpadParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-wordpad.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, format detection, ruler units, and RTF stripper', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.wordpad_version(), 1);
	const rtf = encoder.encode("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello\\par World\\tab ! \\'41}");
	new Uint8Array(exp.memory.buffer, exp.wordpad_in_ptr(), rtf.length).set(rtf);
	assert.equal(exp.wordpad_detect_format(rtf.length), 1);
	assert.equal(exp.wordpad_unit_to_twips(1.0, 0), 1440);
	assert.equal(exp.wordpad_unit_to_twips(12.0, 2), 240);
	assert.ok(Math.abs(exp.wordpad_twips_to_unit(1440, 1) - 2.54) < 1e-6);
	const n = exp.wordpad_rtf_to_text(rtf.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.wordpad_out_ptr(), n)), 'Hello\nWorld\t! A');
});

test('microbenchmark: wordpad rtf_to_text WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const sample = "{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}" + "Hello World\\par ".repeat(60) + "}";
	const bytes = encoder.encode(sample);
	new Uint8Array(exp.memory.buffer, exp.wordpad_in_ptr(), bytes.length).set(bytes);
	const ITERS = 20_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.wordpad_rtf_to_text(bytes.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		accJ += sample.replace(/\{\\fonttbl[^}]*\}|\}/g, '').replace(/\{\\rtf1\\ansi|\{\\f0[^}]*/g, '').replace(/\\par /g, '\n').length;
	}
	const jsMs = performance.now() - t1;
	assert.ok(accW > 0 && accJ > 0);
	console.log(`[bench wordpad] ${ITERS} rtf_to_text: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
