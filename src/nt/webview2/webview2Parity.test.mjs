// Parity & benchmark suite for public/vibedos-wasm/vibe-webview2.wasm
// Run: node --experimental-transform-types --test src/nt/webview2/webview2Parity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initWebView2WasmFromBytes, resetWebView2WasmForTest } from './wasmWebview2Loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-webview2.wasm');
const encoder = new TextEncoder();

test('zero imports, IPC frame codec, JSON envelope validator, nav state machine', async () => {
	resetWebView2WasmForTest();
	const exp = await initWebView2WasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.wv2_version(), 1);

	const msg = encoder.encode('{"type":"ping","id":1}');
	new Uint8Array(exp.memory.buffer, exp.wv2_in_ptr(), msg.length).set(msg);
	assert.equal(exp.wv2_is_valid_json_envelope(msg.length), 1);

	const flen = exp.wv2_encode_ipc_frame(msg.length);
	assert.equal(flen, 4 + msg.length);
	const frame = new Uint8Array(exp.memory.buffer, exp.wv2_out_ptr(), flen).slice();
	new Uint8Array(exp.memory.buffer, exp.wv2_in_ptr(), flen).set(frame);
	assert.equal(exp.wv2_validate_ipc_frame(flen), msg.length);

	exp.wv2_nav_reset();
	assert.equal(exp.wv2_nav_begin(), 1);
	assert.equal(exp.wv2_nav_state(), 1);
	exp.wv2_nav_set_state(3);
	assert.equal(exp.wv2_nav_state(), 3);
});

test('microbenchmark: webview2 is_valid_json_envelope WASM vs JSON.parse', async () => {
	const exp = await initWebView2WasmFromBytes(readFileSync(wasmPath));
	const str = '{"type":"event","name":"navigationCompleted","ok":true,"id":42}';
	const b = encoder.encode(str);
	new Uint8Array(exp.memory.buffer, exp.wv2_in_ptr(), b.length).set(b);
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.wv2_is_valid_json_envelope(b.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		try { JSON.parse(str); accJ += 1; } catch { /* ignore */ }
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench webview2] ${ITERS} envelope checks: WASM ${wasmMs.toFixed(2)} ms vs JSON.parse ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
