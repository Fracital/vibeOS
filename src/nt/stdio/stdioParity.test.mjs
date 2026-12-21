// Parity & benchmark suite for public/vibedos-wasm/vibe-stdio.wasm
// Run: node --experimental-transform-types --test src/nt/stdio/stdioParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initStdioWasmFromBytes, resetStdioWasmForTest } from './wasmStdioLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-stdio.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('zero imports, printf format parser, and buffered FILE I/O ring', async () => {
	resetStdioWasmForTest();
	const exp = await initStdioWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.stdio_version(), 1);

	const fmt = encoder.encode('%-08.3lld');
	new Uint8Array(exp.memory.buffer, exp.stdio_in_ptr(), fmt.length).set(fmt);
	assert.equal(exp.stdio_parse_format(fmt.length), 1);
	const dv = new DataView(exp.memory.buffer, exp.stdio_spec_ptr(), 28);
	assert.equal(dv.getUint32(4, true), 9); // '-' | '0'
	assert.equal(dv.getInt32(8, true), 8);  // width
	assert.equal(dv.getInt32(12, true), 3); // precision
	assert.equal(dv.getUint32(16, true), 3); // ll
	assert.equal(dv.getUint32(20, true), 'd'.charCodeAt(0));
	assert.equal(dv.getUint32(24, true), 9);

	exp.stdio_ring_reset();
	const msg = encoder.encode('hello world');
	new Uint8Array(exp.memory.buffer, exp.stdio_in_ptr(), msg.length).set(msg);
	assert.equal(exp.stdio_ring_write(msg.length), msg.length);
	assert.equal(exp.stdio_ring_available(), msg.length);
	const rn = exp.stdio_ring_read(64);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.stdio_out_ptr(), rn)), 'hello world');
	assert.equal(exp.stdio_ring_available(), 0);
});

test('microbenchmark: stdio parse_format WASM vs JS regex', async () => {
	const exp = await initStdioWasmFromBytes(readFileSync(wasmPath));
	const s = '%-08.3lld';
	const b = encoder.encode(s);
	new Uint8Array(exp.memory.buffer, exp.stdio_in_ptr(), b.length).set(b);
	const ITERS = 200_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.stdio_parse_format(b.length);
	const wasmMs = performance.now() - t0;

	const re = /^%([-+ 0#]*)(\d*)(?:\.(\d*))?(hh|h|ll|l|z)?([a-zA-Z%])/;
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += re.exec(s) ? 1 : 0;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench stdio] ${ITERS} parse_format: WASM ${wasmMs.toFixed(2)} ms vs JS regex ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
