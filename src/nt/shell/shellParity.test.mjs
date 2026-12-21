// Parity & benchmark suite for public/vibedos-wasm/vibe-shell.wasm
// Run: node --experimental-transform-types --test src/nt/shell/shellParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initShellWasmFromBytes, resetShellWasmForTest } from './wasmShellLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-shell.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('zero imports, PIDL count, StrCmpLogicalW natural compare, path ext', async () => {
	resetShellWasmForTest();
	const exp = await initShellWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.shell_version(), 1);

	const pidl = new Uint8Array([0x04, 0x00, 0x61, 0x62, 0x05, 0x00, 0x63, 0x64, 0x65, 0x00, 0x00]);
	new Uint8Array(exp.memory.buffer, exp.shell_a_ptr(), pidl.length).set(pidl);
	assert.equal(exp.shell_pidl_count(pidl.length), 2);

	const a = encoder.encode('file2.txt');
	const b = encoder.encode('file10.txt');
	new Uint8Array(exp.memory.buffer, exp.shell_a_ptr(), a.length).set(a);
	new Uint8Array(exp.memory.buffer, exp.shell_b_ptr(), b.length).set(b);
	assert.equal(exp.shell_cmp_logical(a.length, b.length), -1);

	const p = encoder.encode('C:\\WINDOWS\\notepad.EXE');
	new Uint8Array(exp.memory.buffer, exp.shell_a_ptr(), p.length).set(p);
	const en = exp.shell_path_ext(p.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.shell_out_ptr(), en)), 'exe');
});

test('microbenchmark: shell cmp_logical WASM vs JS localeCompare', async () => {
	const exp = await initShellWasmFromBytes(readFileSync(wasmPath));
	const sa = 'report_chapter_2_final.txt';
	const sb = 'report_chapter_10_final.txt';
	const ba = encoder.encode(sa);
	const bb = encoder.encode(sb);
	new Uint8Array(exp.memory.buffer, exp.shell_a_ptr(), ba.length).set(ba);
	new Uint8Array(exp.memory.buffer, exp.shell_b_ptr(), bb.length).set(bb);

	const ITERS = 50_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.shell_cmp_logical(ba.length, bb.length);
	const wasmMs = performance.now() - t0;

	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += collator.compare(sa, sb);
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench shell] ${ITERS} logical cmps: WASM ${wasmMs.toFixed(2)} ms vs Intl.Collator ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
