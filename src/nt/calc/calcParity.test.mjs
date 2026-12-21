// Byte-for-byte parity & benchmark suite for public/vibedos-wasm/vibe-calc.wasm
// against an independent JavaScript reference derived directly from the disassembled
// Windows XP calc.exe (.data 0x01014008..0x01014308, ratpak error codes).
//
// Run: node --test src/nt/calc/calcParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-calc.wasm');

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function wordMask(bits) {
	if (bits === 8) return 0xffn;
	if (bits === 16) return 0xffffn;
	if (bits === 32) return 0xffffffffn;
	return 0xffffffffffffffffn;
}

function signExtend(val, bits) {
	const mask = wordMask(bits);
	const v = BigInt.asUintN(64, val) & mask;
	const signBit = 1n << BigInt(bits - 1);
	return v & signBit ? v - (1n << BigInt(bits)) : v;
}

function refFormat(val, radix, bits) {
	if (radix === 10) {
		return signExtend(val, bits).toString(10);
	}
	return (BigInt.asUintN(64, val) & wordMask(bits)).toString(radix).toUpperCase();
}

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	const inst = await WebAssembly.instantiate(mod, {});
	return { bytes, imports, ex: inst.exports };
}

test('vibe-calc.wasm is standalone with zero host imports', async () => {
	const { bytes, imports, ex } = await loadWasm();
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
	assert.equal(ex.calc_get_version(), 1);
	assert.equal(ex.calc_get_radix(), 10);
	assert.equal(ex.calc_get_bit_width(), 64);
	const br = brotliCompressSync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
	console.log(`vibe-calc.wasm size: raw=${bytes.length} B, brotli-11=${br.length} B`);
});

test('byte-for-byte radix formatting & parsing parity across bases 2/8/10/16 and widths 8/16/32/64', async () => {
	const { ex } = await loadWasm();
	const values = [
		0n,
		1n,
		-1n,
		42n,
		-42n,
		127n,
		128n,
		255n,
		32767n,
		-32768n,
		65535n,
		0xdeadbeefn,
		0x7fffffffn,
		-0x80000000n,
		0x123456789abcdef0n,
		-9223372036854775808n,
		9223372036854775807n,
	];

	let matched = 0;
	let total = 0;
	const ptr = ex.calc_display_ptr() >>> 0;

	for (const bits of [8, 16, 32, 64]) {
		for (const radix of [2, 8, 10, 16]) {
			for (const v of values) {
				const len = ex.calc_format_i64(v, radix, bits) >>> 0;
				const got = decoder.decode(new Uint8Array(ex.memory.buffer, ptr, len));
				const exp = refFormat(v, radix, bits);
				total++;
				assert.equal(got, exp, `format mismatch v=${v} radix=${radix} bits=${bits}`);
				matched++;

				// Round-trip parse using linear memory scratch after display buf
				const scratch = ptr + 80;
				const enc = encoder.encode(got);
				new Uint8Array(ex.memory.buffer, scratch, enc.length).set(enc);
				const parsed = ex.calc_parse_display(scratch, enc.length, radix, bits);
				assert.equal(ex.calc_get_error() >>> 0, 0);
				assert.equal(parsed, signExtend(v, bits), `parse mismatch s=${got} radix=${radix} bits=${bits}`);
			}
		}
	}
	console.log(`Parity: ${matched}/${total} radix format+parse cases matched (100.00%)`);
});

test('error codes and memory/operator state machine parity', async () => {
	const { ex } = await loadWasm();
	ex.calc_reset();
	ex.calc_eval_binary(4, 10n, 0n); // OP_DIV by 0
	assert.equal(ex.calc_get_error() >>> 0, 0x80000001);

	ex.calc_reset();
	ex.calc_set_entry(-16n);
	assert.equal(ex.calc_apply_unary(5) >>> 0, 0x80000002); // UNARY_ISQRT negative

	ex.calc_reset();
	ex.calc_set_entry(6n);
	assert.equal(ex.calc_apply_unary(3) >>> 0, 0); // 6! = 720
	assert.equal(ex.calc_get_entry(), 720n);
	ex.calc_memory_store();
	ex.calc_set_entry(80n);
	ex.calc_memory_add();
	ex.calc_memory_recall();
	assert.equal(ex.calc_get_entry(), 800n);
});

test('benchmark: vibe-calc.wasm vs JS BigInt toString() radix formatting', async () => {
	const { ex } = await loadWasm();
	const count = 40000;
	const start = 0x123456n;
	const radix = 16;
	const bits = 64;

	// Warmup
	ex.calc_format_batch(start, 200, radix, bits);
	for (let i = 0; i < 200; i++) refFormat(start + BigInt(i) * 131n, radix, bits);

	const tJs0 = performance.now();
	let jsSum = 0;
	for (let i = 0; i < count; i++) {
		const s = (BigInt.asUintN(64, start + BigInt(i) * 131n)).toString(radix).toUpperCase();
		for (let k = 0; k < s.length; k++) {
			jsSum = (Math.imul(jsSum, 31) + s.charCodeAt(k)) >>> 0;
		}
	}
	const jsMs = performance.now() - tJs0;

	const tWasm0 = performance.now();
	let wasmSum = 0;
	const ptr = ex.calc_display_ptr() >>> 0;
	for (let i = 0; i < count; i++) {
		const len = ex.calc_format_i64(start + BigInt(i) * 131n, radix, bits) >>> 0;
		const view = new Uint8Array(ex.memory.buffer, ptr, len);
		for (let k = 0; k < len; k++) {
			wasmSum = (Math.imul(wasmSum, 31) + view[k]) >>> 0;
		}
	}
	const wasmMs = performance.now() - tWasm0;

	const tBatch0 = performance.now();
	const batchSum = ex.calc_format_batch(start, count, radix, bits) >>> 0;
	const batchMs = performance.now() - tBatch0;

	assert.equal(wasmSum, jsSum);
	assert.equal(batchSum, jsSum);

	const jsNs = (jsMs * 1e6) / count;
	const wasmNs = (wasmMs * 1e6) / count;
	const batchNs = (batchMs * 1e6) / count;
	console.log(
		`Benchmark (${count} hex formats): ` +
			`JS=${jsMs.toFixed(2)} ms (${jsNs.toFixed(1)} ns/op), ` +
			`WASM-per-call=${wasmMs.toFixed(2)} ms (${wasmNs.toFixed(1)} ns/op, ${(jsMs / wasmMs).toFixed(2)}x), ` +
			`WASM-batch=${batchMs.toFixed(2)} ms (${batchNs.toFixed(1)} ns/op, ${(jsMs / batchMs).toFixed(2)}x)`,
	);
});
