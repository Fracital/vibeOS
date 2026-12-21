// Parity, loader & benchmark suite for public/vibedos-wasm/vibe-iexplore.wasm
// Run: node --experimental-transform-types --test src/nt/iexplore/iexploreParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_IEXPLORE_WASM_URL,
	IEXPLORE_WASM_FLAG,
	ieBuildStompUrl,
	ieCanonicalizeUrl,
	initIexploreWasmFromBytes,
	isIexploreWasmEnabled,
	resetIexploreWasmForTest,
} from './wasmIexploreLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-iexplore.wasm');
const decoder = new TextDecoder();
const encoder = new TextEncoder();

test('zero imports, URL canonicalizer, and Stomp proxy routing', async () => {
	resetIexploreWasmForTest();
	assert.equal(IEXPLORE_WASM_FLAG, 'vibebox.iexploreWasm');
	assert.equal(DEFAULT_IEXPLORE_WASM_URL, '/vibedos-wasm/vibe-iexplore.wasm');
	assert.equal(isIexploreWasmEnabled(), true);

	const bytes = readFileSync(wasmPath);
	const exp = await initIexploreWasmFromBytes(bytes);
	assert.equal(exp.ie_version(), 1);

	assert.equal(ieCanonicalizeUrl(''), 'about:blank');
	assert.equal(ieCanonicalizeUrl('  about:blank  '), 'about:blank');
	assert.equal(ieCanonicalizeUrl('example.com'), 'http://example.com');
	assert.equal(ieCanonicalizeUrl('https://example.com/a'), 'https://example.com/a');
	assert.equal(ieCanonicalizeUrl('hello xp'), 'http://frogfind.com/?q=hello+xp');

	assert.equal(ieBuildStompUrl('/stomp/process?url=', 'http://127.0.0.1:8080/app.html'), 'http://127.0.0.1:8080/app.html');
	assert.equal(ieBuildStompUrl('/stomp/process?url=', 'https://example.com'), '/stomp/process?url=https%3A%2F%2Fexample.com');
});

test('history ring, favorites, patched security zones, compat headers, and RGBA chrome', async () => {
	const exp = await initIexploreWasmFromBytes(readFileSync(wasmPath));
	const writeIn = (s) => {
		const b = encoder.encode(s);
		new Uint8Array(exp.memory.buffer, exp.ie_in_ptr(), b.length).set(b);
		return b.length;
	};

	exp.ie_history_reset();
	exp.ie_history_navigate(writeIn('about:blank'));
	exp.ie_history_navigate(writeIn('http://example.com'));
	assert.equal(exp.ie_is_loading(), 1);
	exp.ie_stop();
	assert.equal(exp.ie_is_loading(), 0);
	assert.equal(exp.ie_can_go_back(), 1);
	const backLen = exp.ie_history_back();
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.ie_out_ptr(), backLen)), 'about:blank');
	assert.equal(exp.ie_can_go_forward(), 1);
	const fwdLen = exp.ie_history_forward();
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.ie_out_ptr(), fwdLen)), 'http://example.com');

	exp.ie_favorites_reset();
	const title = encoder.encode('Example');
	new Uint8Array(exp.memory.buffer, exp.ie_meta_ptr(), title.length).set(title);
	assert.equal(exp.ie_favorites_add(title.length, writeIn('http://example.com')), 1);
	assert.equal(exp.ie_favorites_count(), 1);

	assert.equal(exp.ie_classify_zone(writeIn('http://127.0.0.1:8080/')), 1);
	assert.equal(exp.ie_classify_zone(writeIn('https://example.com')), 3);
	assert.equal(exp.ie_allow_inline_render(writeIn('index.html'), 0), 0);

	const uaLen = exp.ie_get_user_agent(6);
	assert.ok(decoder.decode(new Uint8Array(exp.memory.buffer, exp.ie_out_ptr(), uaLen)).includes('MSIE 6.0'));
	const xuaLen = exp.ie_get_x_ua_compatible(11);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.ie_out_ptr(), xuaLen)), 'IE=edge');

	const pxCount = exp.ie_render_chrome(640, 80, 50, 1);
	assert.equal(pxCount, 640 * 80);
	const px = new Uint32Array(exp.memory.buffer, exp.ie_chrome_ptr(), 640 * 80);
	assert.equal(px[40 * 640 + 100] >>> 0, 0xffffffff);
});

test('microbenchmark: ie_render_chrome 640x80 WASM vs JS', async () => {
	const exp = await initIexploreWasmFromBytes(readFileSync(wasmPath));
	const ITERS = 500;
	const W = 640, H = 80;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.ie_render_chrome(W, H, i % 101, 1);
	const wasmMs = performance.now() - t0;

	const buf = new Uint32Array(W * H);
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const pct = i % 101;
		for (let y = 0; y < H; y++) {
			const row = y * W;
			for (let x = 0; x < W; x++) {
				let px = 0xffd8e9ec;
				if (y === 0) px = 0xffffffff;
				else if (y === H - 1) px = 0xff99a8ac;
				if (y >= 34 && y <= 56 && x >= 64 && x + 64 < W) px = 0xffffffff;
				if (y >= H - 16 && y <= H - 4 && x >= W - 124 && x <= W - 12) {
					px = x < W - 124 + ((112 * pct) / 100 | 0) ? 0xff33cc33 : 0xffffffff;
				}
				buf[row + x] = px;
			}
		}
		accJ += W * H;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench iexplore] ${ITERS}x(640x80) chrome: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
