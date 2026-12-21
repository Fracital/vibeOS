// Parity & benchmark suite for public/vibedos-wasm/vibe-html-tok.wasm
// Run: node --experimental-transform-types --test src/nt/html/htmlTokParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initHtmlTokWasmFromBytes, resetHtmlTokWasmForTest } from './wasmHtmlTokLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-html-tok.wasm');
const encoder = new TextEncoder();

test('zero imports, HTML scan stats, and CSS selector matcher', async () => {
	resetHtmlTokWasmForTest();
	const exp = await initHtmlTokWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.html_tok_version(), 1);

	const doc = encoder.encode('<!DOCTYPE html><!--hi--><div id="main" class="a b">Hello</div>');
	new Uint8Array(exp.memory.buffer, exp.html_tok_in_ptr(), doc.length).set(doc);
	const total = exp.html_tok_scan(doc.length);
	assert.equal(total, 5);
	const st = new Uint32Array(exp.memory.buffer, exp.html_tok_stats_ptr(), 6);
	assert.deepEqual([...st], [5, 1, 1, 1, 1, 2]);

	const meta = new Uint8Array(exp.memory.buffer, exp.html_tok_meta_ptr(), 64);
	const match = (sel, tag, id, cls) => {
		const bs = encoder.encode(sel), bt = encoder.encode(tag), bi = encoder.encode(id), bc = encoder.encode(cls);
		meta.set(bs, 0);
		meta.set(bt, bs.length);
		meta.set(bi, bs.length + bt.length);
		meta.set(bc, bs.length + bt.length + bi.length);
		return exp.html_tok_match_selector(bs.length, bt.length, bi.length, bc.length);
	};
	assert.equal(match('.b', 'div', 'main', 'a b'), 1);
	assert.equal(match('#MAIN', 'div', 'main', 'a b'), 1);
	assert.equal(match('DIV', 'div', 'main', 'a b'), 1);
	assert.equal(match('.c', 'div', 'main', 'a b'), 0);
});

test('microbenchmark: html_tok_scan 4 KiB WASM vs JS regex', async () => {
	const exp = await initHtmlTokWasmFromBytes(readFileSync(wasmPath));
	const doc = '<div class="row" id="x"><span>Hello XP</span><a href="http://example.com">Link</a></div>'.repeat(45);
	const b = encoder.encode(doc);
	new Uint8Array(exp.memory.buffer, exp.html_tok_in_ptr(), b.length).set(b);
	const ITERS = 5_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.html_tok_scan(b.length);
	const wasmMs = performance.now() - t0;

	const re = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g;
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += (doc.match(re) || []).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench html-tok] ${ITERS}x4KiB scans: WASM ${wasmMs.toFixed(2)} ms vs JS regex ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
