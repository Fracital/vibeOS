// Parity & benchmark suite for public/vibedos-wasm/vibe-spider.wasm
// Run: node --experimental-transform-types --test src/nt/spider/spiderParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-spider.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, 104-card deal counts, scoring, and stock deals', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.spider_version(), 1);
	for (const suits of [1, 2, 4]) {
		exp.spider_deal(12345, suits);
		let dealt = 0;
		for (let c = 0; c < 10; c++) {
			const len = exp.spider_col_len(c);
			assert.equal(len, c < 4 ? 6 : 5);
			dealt += len;
			assert.equal((exp.spider_card(c, len - 1) & 0x80) !== 0, true);
		}
		assert.equal(dealt, 54);
		assert.equal(exp.spider_stock_len(), 50);
		assert.equal(exp.spider_score(), 500);
		assert.equal(exp.spider_deal_row(), 1);
		assert.equal(exp.spider_stock_len(), 40);
	}
});

test('microbenchmark: spider deal & shuffle WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const ITERS = 10_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) {
		exp.spider_deal(i, 1);
		accW += exp.spider_card(0, 5);
	}
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	const deck = new Uint8Array(104);
	for (let i = 0; i < ITERS; i++) {
		let seed = i >>> 0;
		for (let k = 0; k < 104; k++) deck[k] = k % 13;
		for (let k = 103; k > 0; k--) {
			seed = (Math.imul(seed, 214013) + 2531011) >>> 0;
			const j = ((seed >>> 16) & 0x7fff) % (k + 1);
			const t = deck[k]; deck[k] = deck[j]; deck[j] = t;
		}
		accJ += deck[5] | 0x80;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench spider] ${ITERS} shuffles: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
