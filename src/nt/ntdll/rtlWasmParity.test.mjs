// Parity & benchmark suite for public/vibedos-wasm/vibe-rtl.wasm
// Run: node --experimental-transform-types --test src/nt/ntdll/rtlWasmParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	rtlComputeCrc32,
	rtlHashString,
	rtlUniformStep,
	VerSetConditionMask,
} from './rtl.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-rtl.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports and exact CRC32 / X65599 / Uniform / VerSetConditionMask parity', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.rtl_version(), 1);

	const payload = encoder.encode('The quick brown fox jumps over the lazy dog');
	new Uint8Array(exp.memory.buffer, exp.rtl_in_ptr(), payload.length).set(payload);
	assert.equal(exp.rtl_crc32(0, payload.length) >>> 0, rtlComputeCrc32(0, payload));
	assert.equal(exp.rtl_crc32(0x12345678, payload.length) >>> 0, rtlComputeCrc32(0x12345678, payload));

	const name = 'NtCreateFile';
	const nb = encoder.encode(name);
	new Uint8Array(exp.memory.buffer, exp.rtl_in_ptr(), nb.length).set(nb);
	assert.equal(exp.rtl_hash_string_x65599(nb.length, 0) >>> 0, rtlHashString(name, false));
	assert.equal(exp.rtl_hash_string_x65599(nb.length, 1) >>> 0, rtlHashString(name, true));

	for (const seed of [0, 1, 42, 0x12345678, 0x7ffffffe]) {
		assert.equal(exp.rtl_uniform(seed) >>> 0, rtlUniformStep(seed));
	}

	const m1 = exp.rtl_ver_set_condition_mask(0n, 0x02, 3);
	const ref1 = VerSetConditionMask(0n, 0x02, 3);
	assert.equal(m1, ref1);
});

test('IPv4 parse/format and RTL_BITMAP scans', async () => {
	const { exp } = await loadWasm();
	const ip = encoder.encode('192.168.10.254');
	new Uint8Array(exp.memory.buffer, exp.rtl_in_ptr(), ip.length).set(ip);
	const res = exp.rtl_parse_ipv4(ip.length);
	assert.equal(Number(res >> 32n), 1);
	const addr = Number(res & 0xffffffffn) >>> 0;
	const n = exp.rtl_format_ipv4(addr);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.rtl_out_ptr(), n)), '192.168.10.254');

	const bm = new Uint8Array([0b0001_1111, 0b1111_0000]);
	new Uint8Array(exp.memory.buffer, exp.rtl_in_ptr(), bm.length).set(bm);
	assert.equal(exp.rtl_bitmap_count_set(bm.length), 9);
	assert.equal(exp.rtl_bitmap_find_clear_run(bm.length, 5), 5);
});

test('microbenchmark: rtl CRC32 4 KiB WASM vs TS', async () => {
	const { exp } = await loadWasm();
	const buf = new Uint8Array(4096).map((_, i) => (i * 31 + 17) & 0xff);
	new Uint8Array(exp.memory.buffer, exp.rtl_in_ptr(), buf.length).set(buf);
	const ITERS = 20_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW ^= exp.rtl_crc32(i, buf.length) >>> 0;
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ ^= rtlComputeCrc32(i, buf) >>> 0;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench rtl-crc32] ${ITERS}x4KiB: WASM ${wasmMs.toFixed(2)} ms vs TS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
