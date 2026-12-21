// Parity & benchmark suite for public/vibedos-wasm/vibe-winver.wasm
// Derived from Windows XP winver.exe (.text 0x1001095..0x10012a5).
// Run: node --experimental-transform-types --test src/nt/winver/winverParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-winver.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const TICKS_PER_SEC = 10_000_000n;
const SECS_PER_DAY = 86_400n;
const DAYS_1601_TO_1970 = 134_774n;

function refFormatExp(ft, tzOffsetMin) {
	const adj = ft + BigInt(tzOffsetMin) * 60n * TICKS_PER_SEC;
	const unixMs = Number((adj / 10_000n) - DAYS_1601_TO_1970 * SECS_PER_DAY * 1000n);
	const d = new Date(unixMs);
	const p = (n, w = 2) => String(n).padStart(w, '0');
	return `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `expected zero imports, got ${JSON.stringify(imports)}`);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports, size: bytes.length };
}

test('zero imports and version', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.winver_version(), 1);
});

test('FILETIME to SYSTEMTIME and expiration formatting parity', async () => {
	const { exp } = await loadWasm();
	const cases = [
		[0n, 0],
		[DAYS_1601_TO_1970 * SECS_PER_DAY * TICKS_PER_SEC, 0],
		[127_500_000_000_000_000n, -300],
		[134_000_000_000_000_000n, 120],
	];
	for (const [ft, tz] of cases) {
		const lo = Number(ft & 0xffffffffn) >>> 0;
		const hi = Number((ft >> 32n) & 0xffffffffn) >>> 0;
		const len = exp.winver_format_expiration(lo, hi, tz);
		const mem = new Uint8Array(exp.memory.buffer, exp.winver_out_u8_ptr(), len);
		const got = decoder.decode(mem);
		assert.equal(got, refFormatExp(ft, tz));
	}
});

test('strsafe UTF-16 workers match winver.exe HRESULTs', async () => {
	const { exp } = await loadWasm();
	const writeU16 = (ptr, str) => {
		const u16 = new Uint16Array(exp.memory.buffer, ptr, str.length + 1);
		for (let i = 0; i < str.length; i++) u16[i] = str.charCodeAt(i);
		u16[str.length] = 0;
	};
	const readU16 = (ptr, max) => {
		const u16 = new Uint16Array(exp.memory.buffer, ptr, max);
		let s = '';
		for (let i = 0; i < max && u16[i] !== 0; i++) s += String.fromCharCode(u16[i]);
		return s;
	};
	writeU16(exp.winver_src_u16_ptr(), 'XP32');
	assert.equal(exp.winver_strsafe_copy_w(0, 5) >>> 0, 0x80070057);
	assert.equal(exp.winver_strsafe_copy_w(4, 5) >>> 0, 0x8007007a);
	assert.equal(readU16(exp.winver_dst_u16_ptr(), 4), 'XP3');
	assert.equal(exp.winver_strsafe_len_w(5), 4);
	assert.equal(exp.winver_strsafe_cat_w(10, 5) >>> 0, 0);
	assert.equal(readU16(exp.winver_dst_u16_ptr(), 10), 'XP3XP32');
});

test('ShellAboutW banner parity and empty FILETIME skip', async () => {
	const { exp } = await loadWasm();
	const prefix = encoder.encode('Evaluation copy. Expires ');
	new Uint8Array(exp.memory.buffer, exp.winver_prefix_u8_ptr(), prefix.length).set(prefix);
	assert.equal(exp.winver_format_about_banner(0, 0, 0, prefix.length), 0);
	const ft = DAYS_1601_TO_1970 * SECS_PER_DAY * TICKS_PER_SEC + 3661n * TICKS_PER_SEC;
	const n = exp.winver_format_about_banner(
		Number(ft & 0xffffffffn) >>> 0,
		Number((ft >> 32n) & 0xffffffffn) >>> 0,
		0,
		prefix.length,
	);
	const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.winver_out_u8_ptr(), n));
	assert.equal(got, 'Evaluation copy. Expires 1970-01-01 01:01:01');
});

test('microbenchmark: winver FILETIME formatting WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const ITERS = 50_000;
	const ft = 134_000_000_000_000_000n;
	const lo = Number(ft & 0xffffffffn) >>> 0;
	const hi = Number((ft >> 32n) & 0xffffffffn) >>> 0;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.winver_format_expiration(lo + i, hi, 0);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += refFormatExp(ft + BigInt(i), 0).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench winver] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
