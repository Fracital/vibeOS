// Parity & benchmark suite for public/vibedos-wasm/vibe-ntobj.wasm
// Run: node --experimental-transform-types --test src/nt/ntobj/ntObjParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initNtObjWasmFromBytes, resetNtObjWasmForTest } from './wasmNtObjLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-ntobj.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('zero imports, path normalization, namespace classifier, handle table', async () => {
	resetNtObjWasmForTest();
	const exp = await initNtObjWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.ntobj_version(), 1);

	const raw = encoder.encode('\\??//C://WINDOWS\\\\system32');
	new Uint8Array(exp.memory.buffer, exp.ntobj_in_ptr(), raw.length).set(raw);
	const n = exp.ntobj_normalize_path(raw.length);
	const norm = new Uint8Array(exp.memory.buffer, exp.ntobj_out_ptr(), n);
	assert.equal(decoder.decode(norm), '\\??\\C:\\WINDOWS\\system32');
	new Uint8Array(exp.memory.buffer, exp.ntobj_in_ptr(), n).set(norm);
	assert.equal(exp.ntobj_classify_namespace(n), 1);

	exp.ntobj_handles_reset();
	const h = exp.ntobj_handle_alloc(7, 0x1234);
	assert.equal(h, 4);
	assert.equal(exp.ntobj_handle_count(), 1);
	const lk = exp.ntobj_handle_lookup(h);
	assert.equal(Number((lk >> 32n) & 0x7fffffffn), 7);
	assert.equal(Number(lk & 0xffffffffn), 0x1234);
	assert.equal(exp.ntobj_handle_close(h), 1);
	assert.equal(exp.ntobj_handle_count(), 0);
});

test('microbenchmark: ntobj normalize_path WASM vs JS regex', async () => {
	const exp = await initNtObjWasmFromBytes(readFileSync(wasmPath));
	const s = '\\??//C://WINDOWS\\\\system32//drivers\\\\etc//hosts';
	const b = encoder.encode(s);
	new Uint8Array(exp.memory.buffer, exp.ntobj_in_ptr(), b.length).set(b);
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.ntobj_normalize_path(b.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += s.replace(/[\\/]+/g, '\\').length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench ntobj] ${ITERS} normalizes: WASM ${wasmMs.toFixed(2)} ms vs JS regex ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
