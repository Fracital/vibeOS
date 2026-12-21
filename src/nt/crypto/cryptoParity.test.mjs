// Parity & benchmark suite for public/vibedos-wasm/vibe-crypto.wasm
// Run: node --experimental-transform-types --test src/nt/crypto/cryptoParity.test.mjs

import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initCryptoWasmFromBytes, resetCryptoWasmForTest } from './wasmCryptoLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-crypto.wasm');

const hex = (u8) => Buffer.from(u8).toString('hex');

test('zero imports, SHA-256, SHA-1, MD5, HMAC-SHA256, and DER TLV parity', async () => {
	resetCryptoWasmForTest();
	const exp = await initCryptoWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.crypto_version(), 1);

	for (const msg of ['', 'abc', 'The quick brown fox jumps over the lazy dog']) {
		const b = Buffer.from(msg, 'utf8');
		new Uint8Array(exp.memory.buffer, exp.crypto_in_ptr(), b.length).set(b);

		exp.crypto_sha256(b.length);
		assert.equal(hex(new Uint8Array(exp.memory.buffer, exp.crypto_out_ptr(), 32)), createHash('sha256').update(b).digest('hex'));

		exp.crypto_sha1(b.length);
		assert.equal(hex(new Uint8Array(exp.memory.buffer, exp.crypto_out_ptr(), 20)), createHash('sha1').update(b).digest('hex'));

		exp.crypto_md5(b.length);
		assert.equal(hex(new Uint8Array(exp.memory.buffer, exp.crypto_out_ptr(), 16)), createHash('md5').update(b).digest('hex'));

		const key = Buffer.from('vibeos-hmac-key');
		new Uint8Array(exp.memory.buffer, exp.crypto_key_ptr(), key.length).set(key);
		exp.crypto_hmac_sha256(key.length, b.length);
		assert.equal(hex(new Uint8Array(exp.memory.buffer, exp.crypto_out_ptr(), 32)), createHmac('sha256', key).update(b).digest('hex'));
	}

	const der = new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x05]);
	new Uint8Array(exp.memory.buffer, exp.crypto_in_ptr(), der.length).set(der);
	assert.equal(exp.crypto_parse_der_tlv(der.length), 1);
	const dv = new DataView(exp.memory.buffer, exp.crypto_tlv_ptr(), 20);
	assert.equal(dv.getUint32(4, true), 0x30);
	assert.equal(dv.getUint32(8, true), 2);
	assert.equal(dv.getUint32(12, true), 3);
});

test('microbenchmark: crypto SHA-256 1 KiB WASM vs Node OpenSSL', async () => {
	const exp = await initCryptoWasmFromBytes(readFileSync(wasmPath));
	const data = new Uint8Array(1024).map((_, i) => (i * 29 + 7) & 0xff);
	new Uint8Array(exp.memory.buffer, exp.crypto_in_ptr(), data.length).set(data);
	const ITERS = 10_000;
	const t0 = performance.now();
	for (let i = 0; i < ITERS; i++) exp.crypto_sha256(data.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	for (let i = 0; i < ITERS; i++) createHash('sha256').update(data).digest();
	const jsMs = performance.now() - t1;
	console.log(`[bench crypto-sha256] ${ITERS}x1KiB: WASM ${wasmMs.toFixed(2)} ms vs OpenSSL ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
