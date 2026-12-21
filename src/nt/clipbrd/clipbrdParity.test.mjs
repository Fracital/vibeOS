// Parity & benchmark suite for public/vibedos-wasm/vibe-clipbrd.wasm
// Run: node --experimental-transform-types --test src/nt/clipbrd/clipbrdParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-clipbrd.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, CF_* format names, and priority selector', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.clipbrd_version(), 1);
	const n = exp.clipbrd_format_name(13);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.clipbrd_out_ptr(), n)), 'CF_UNICODETEXT');
	const u32 = new Uint32Array(exp.memory.buffer, exp.clipbrd_fmts_ptr(), 4);
	u32.set([2, 8, 1, 13]);
	assert.equal(exp.clipbrd_pick_priority(4), 13);
	u32.set([2, 8]);
	assert.equal(exp.clipbrd_pick_priority(2), 8);
});

test('.CLP header parser and text preview line counting', async () => {
	const { exp } = await loadWasm();
	const hdr = new Uint8Array([0x50, 0xc3, 0x05, 0x00]);
	new Uint8Array(exp.memory.buffer, exp.clipbrd_in_ptr(), hdr.length).set(hdr);
	const parsed = exp.clipbrd_parse_clp_header(hdr.length) >>> 0;
	assert.equal((parsed >>> 31) & 1, 1);
	assert.equal((parsed >>> 16) & 0x7fff, 0x4350);
	assert.equal(parsed & 0xffff, 5);

	const txt = encoder.encode('line1\r\nline2\nline3\0trailing\nline4');
	new Uint8Array(exp.memory.buffer, exp.clipbrd_in_ptr(), txt.length).set(txt);
	assert.equal(exp.clipbrd_count_preview_lines(txt.length), 3);
	const plen = exp.clipbrd_format_text_preview(txt.length, 100);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.clipbrd_out_ptr(), plen)), 'line1\r\nline2\nline3');
});

test('microbenchmark: clipbrd priority selection WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const prio = [13, 1, 7, 17, 8, 2, 14, 3, 15, 12, 11];
	const avail = [15, 3, 14, 2, 8, 7, 1, 13];
	new Uint32Array(exp.memory.buffer, exp.clipbrd_fmts_ptr(), avail.length).set(avail);
	const ITERS = 200_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.clipbrd_pick_priority(avail.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		let found = avail[0];
		outer: for (const p of prio) {
			for (const a of avail) {
				if (a === p) { found = p; break outer; }
			}
		}
		accJ += found;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench clipbrd] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
