// Parity & benchmark suite for public/vibedos-wasm/vibe-winnet.wasm
// Run: node --experimental-transform-types --test src/nt/winnet/winNetParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initWinNetWasmFromBytes, resetWinNetWasmForTest } from './wasmWinNetLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-winnet.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('zero imports, URL crack, HTTP status line, and chunked decoder', async () => {
	resetWinNetWasmForTest();
	const exp = await initWinNetWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.winnet_version(), 1);

	const write = (s) => {
		const b = encoder.encode(s);
		new Uint8Array(exp.memory.buffer, exp.winnet_in_ptr(), b.length).set(b);
		return b.length;
	};
	assert.equal(exp.winnet_crack_url(write('https://example.com:8443/index.html')), 1);
	const dv = new DataView(exp.memory.buffer, exp.winnet_url_ptr(), 28);
	assert.equal(dv.getUint32(4, true), 5);
	assert.equal(dv.getUint32(8, true), 8);
	assert.equal(dv.getUint32(12, true), 11);
	assert.equal(dv.getUint32(16, true), 8443);
	assert.equal(dv.getUint32(24, true), 11);

	assert.equal(exp.winnet_parse_status(write('HTTP/1.1 200 OK')), 200);
	assert.equal(exp.winnet_parse_status(write('HTTP/1.0 404 Not Found')), 404);

	const cn = exp.winnet_decode_chunked(write('5\r\nHello\r\n6\r\n World\r\n0\r\n\r\n'));
	assert.equal(cn, 11);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.winnet_out_ptr(), cn)), 'Hello World');
});

test('microbenchmark: winnet decode_chunked WASM vs JS', async () => {
	const exp = await initWinNetWasmFromBytes(readFileSync(wasmPath));
	const sample = '10\r\n0123456789abcdef\r\n'.repeat(20) + '0\r\n\r\n';
	const b = encoder.encode(sample);
	new Uint8Array(exp.memory.buffer, exp.winnet_in_ptr(), b.length).set(b);
	const ITERS = 50_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.winnet_decode_chunked(b.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		let pos = 0, outLen = 0;
		while (pos < sample.length) {
			const crlf = sample.indexOf('\r\n', pos);
			const sz = parseInt(sample.slice(pos, crlf), 16);
			if (sz === 0) break;
			outLen += sz;
			pos = crlf + 2 + sz + 2;
		}
		accJ += outLen;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench winnet] ${ITERS} chunked decodes: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
