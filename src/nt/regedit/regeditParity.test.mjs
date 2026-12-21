// Parity & benchmark suite for public/vibedos-wasm/vibe-regedit.wasm
// Derived from Windows XP regedit.exe (.text strings 0x1001a18..0x1001ff8).
// Run: node --experimental-transform-types --test src/nt/regedit/regeditParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-regedit.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports, size: bytes.length };
}

function refHexDumpLine(offset, data) {
	const hex = (v, w) => v.toString(16).padStart(w, '0');
	let s = `${hex(offset, 8)}   `;
	for (let i = 0; i < 16; i++) {
		if (i === 8) s += '- ';
		s += i < data.length ? `${hex(data[i], 2)} ` : '   ';
	}
	s += ' ';
	for (let i = 0; i < data.length; i++) {
		const b = data[i];
		s += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
	}
	return s;
}

test('zero imports, header detection, hive roots, and REG_* names', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.regedit_version(), 1);
	const write = (s) => {
		const b = encoder.encode(s);
		new Uint8Array(exp.memory.buffer, exp.regedit_in_ptr(), b.length).set(b);
		return b.length;
	};
	assert.equal(exp.regedit_detect_format(write('REGEDIT4\r\n')), 4);
	assert.equal(exp.regedit_detect_format(write('Windows Registry Editor Version 5.00\r\n')), 5);
	assert.equal(exp.regedit_detect_format(write('UNKNOWN')), 0);
	assert.equal(exp.regedit_parse_hive_root(write('HKEY_LOCAL_MACHINE\\Software')), 3);
	assert.equal(exp.regedit_parse_hive_root(write('HKCU\\Environment')), 2);
	assert.equal(exp.regedit_parse_hive_root(write('HKCR\\.txt')), 1);

	const n = exp.regedit_type_name(7);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.regedit_out_ptr(), n)), 'REG_MULTI_SZ');
	const dw = exp.regedit_parse_dword(write('dword:deadbeef'));
	assert.equal(Number(dw >> 32n), 1);
	assert.equal(Number(dw & 0xffffffffn) >>> 0, 0xdeadbeef);
});

test('hex dump line formatter and hex: byte parser parity', async () => {
	const { exp } = await loadWasm();
	const sample = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x7f, 0x41, 0x42, 0x43, 0x20, 0x7e]);
	new Uint8Array(exp.memory.buffer, exp.regedit_in_ptr(), sample.length).set(sample);
	const len = exp.regedit_format_hex_dump_line(0x100, sample.length);
	const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.regedit_out_ptr(), len));
	assert.equal(got, refHexDumpLine(0x100, sample));

	const hexIn = encoder.encode('48,65,6c,\\\r\n  6c,6f');
	new Uint8Array(exp.memory.buffer, exp.regedit_in_ptr(), hexIn.length).set(hexIn);
	const bn = exp.regedit_parse_hex_bytes(hexIn.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.regedit_out_ptr(), bn)), 'Hello');
});

test('microbenchmark: regedit hex dump line WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const sample = new Uint8Array(16).map((_, i) => i * 17);
	new Uint8Array(exp.memory.buffer, exp.regedit_in_ptr(), 16).set(sample);
	const ITERS = 50_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.regedit_format_hex_dump_line(i * 16, 16);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += refHexDumpLine(i * 16, sample).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench regedit] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
