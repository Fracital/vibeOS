// Parity & benchmark suite for public/vibedos-wasm/vibe-crt-string.wasm
// Run: node --experimental-transform-types --test src/nt/crt/crtStringParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-crt-string.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

function refFormatIntRadix(val, radix, signed) {
	if (signed && val < 0n && radix === 10) return '-' + (-val).toString(10);
	return (val < 0n ? BigInt.asUintN(64, val) : val).toString(radix);
}

test('zero imports, strlen/strcmp/strstr/wcslen', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.crt_string_version(), 1);
	const write = (ptr, str) => {
		const b = encoder.encode(str + '\0');
		new Uint8Array(exp.memory.buffer, ptr, b.length).set(b);
		return b.length;
	};
	const ha = write(exp.crt_str_a_ptr(), 'Windows XP Desktop');
	assert.equal(exp.crt_str_strlen(ha), 18);
	const hb = write(exp.crt_str_b_ptr(), 'windows xp desktop');
	assert.equal(exp.crt_str_strcmp(64, 1), 0);
	assert.ok(exp.crt_str_strcmp(64, 0) < 0);
	const nb = write(exp.crt_str_b_ptr(), 'XP');
	assert.equal(exp.crt_str_strstr(ha, nb), 8);

	const wbuf = new Uint16Array(exp.memory.buffer, exp.crt_str_a_ptr(), 6);
	wbuf.set([0x41, 0x42, 0x43, 0x44, 0, 0x45]);
	assert.equal(exp.crt_str_wcslen(16), 4);
});

test('format_int_radix parity across bases 2/8/10/16/36', async () => {
	const { exp } = await loadWasm();
	for (const val of [0n, 42n, -42n, 0xdeadbeefn, -9223372036854775808n]) {
		for (const radix of [2, 8, 10, 16, 36]) {
			for (const signed of [false, true]) {
				const n = exp.crt_str_format_int_radix(val, radix, signed ? 1 : 0);
				const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.crt_str_out_ptr(), n));
				assert.equal(got, refFormatIntRadix(val, radix, signed));
			}
		}
	}
});

test('microbenchmark: crt-string format_int_radix WASM vs JS BigInt', async () => {
	const { exp } = await loadWasm();
	const ITERS = 100_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.crt_str_format_int_radix(BigInt(i * 131 + 7), 16, 0);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += refFormatIntRadix(BigInt(i * 131 + 7), 16, false).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench crt-string] ${ITERS} hex formats: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
