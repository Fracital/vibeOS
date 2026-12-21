// Parity & benchmark suite for public/vibedos-wasm/vibe-notepad.wasm
// Derived from Windows XP notepad.exe (.text strings & IAT).
// Run: node --experimental-transform-types --test src/nt/notepad/notepadParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-notepad.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const FR_DOWN = 1;
const FR_MATCHCASE = 4;

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports, size: bytes.length };
}

function writeBytes(exp, ptr, data) {
	new Uint8Array(exp.memory.buffer, ptr, data.length).set(data);
	return data.length;
}

function readBytes(exp, ptr, len) {
	return new Uint8Array(exp.memory.buffer, ptr, len);
}

function refNormalizeCrlf(str) {
	return str.replace(/\r\n|\r|\n/g, '\r\n');
}

test('zero imports and encoding/BOM detection', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.notepad_version(), 1);
	const cases = [
		[new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), 4 | (3 << 8)],
		[new Uint8Array([0xff, 0xfe, 0x61, 0x00]), 1 | (2 << 8)],
		[new Uint8Array([0xfe, 0xff, 0x00, 0x61]), 2 | (2 << 8)],
		[encoder.encode('hello\0'), 0],
		[new Uint8Array([0x68, 0x00, 0x69, 0x00, 0x21, 0x00]), 1 | (0 << 8)],
		[encoder.encode('caf\u00e9'), 3 | (0 << 8)],
		[encoder.encode('plain ascii text'), 0],
	];
	for (const [buf, expected] of cases) {
		const n = writeBytes(exp, exp.notepad_in_ptr(), buf);
		assert.equal(exp.notepad_detect_encoding(n), expected);
	}
});

test('.LOG detection, CRLF normalization, cursor Ln/Col, and wrap count', async () => {
	const { exp } = await loadWasm();
	for (const [s, ok] of [['.LOG\r\n', 1], ['.LOG', 1], ['.log\n', 0], ['.LOGX', 0]]) {
		const n = writeBytes(exp, exp.notepad_in_ptr(), encoder.encode(s));
		assert.equal(exp.notepad_is_log_file(n), ok);
	}

	const raw = 'line1\nline2\r\nline3\rline4';
	const n = writeBytes(exp, exp.notepad_in_ptr(), encoder.encode(raw));
	const outLen = exp.notepad_normalize_crlf(n);
	assert.equal(decoder.decode(readBytes(exp, exp.notepad_out_ptr(), outLen)), refNormalizeCrlf(raw));

	const text = encoder.encode('abc\r\ndef\ngh');
	const tn = writeBytes(exp, exp.notepad_in_ptr(), text);
	const lc = exp.notepad_cursor_line_col(tn, 7);
	assert.equal(lc >>> 16, 2);
	assert.equal(lc & 0xffff, 3);
	assert.equal(exp.notepad_count_wrapped_lines(tn, 20), 3);
});

test('find text and header/footer expansion', async () => {
	const { exp } = await loadWasm();
	const hay = encoder.encode('Hello Windows XP hello world');
	const hn = writeBytes(exp, exp.notepad_in_ptr(), hay);
	const nn = writeBytes(exp, exp.notepad_needle_ptr(), encoder.encode('hello'));
	assert.equal(exp.notepad_find_text(hn, nn, 0, FR_DOWN), 0);
	assert.equal(exp.notepad_find_text(hn, nn, 0, FR_DOWN | FR_MATCHCASE), 17);
	assert.equal(exp.notepad_find_text(hn, nn, 17, 0), 0);

	const tpl = writeBytes(exp, exp.notepad_in_ptr(), encoder.encode('&c&f | Page &p | &d &t &&'));
	const fl = writeBytes(exp, exp.notepad_needle_ptr(), encoder.encode('readme.txt'));
	const d = encoder.encode('2026-12-21');
	const t = encoder.encode('15:26');
	writeBytes(exp, exp.notepad_meta_ptr(), d);
	writeBytes(exp, exp.notepad_meta_ptr() + d.length, t);
	const olen = exp.notepad_expand_header_footer(tpl, fl, 4, d.length, t.length);
	assert.equal(decoder.decode(readBytes(exp, exp.notepad_out_ptr(), olen)), 'readme.txt | Page 4 | 2026-12-21 15:26 &');
});

test('microbenchmark: notepad CRLF normalization WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const sample = 'alpha beta gamma\n'.repeat(120);
	const bytes = encoder.encode(sample);
	const n = writeBytes(exp, exp.notepad_in_ptr(), bytes);
	const ITERS = 20_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.notepad_normalize_crlf(n);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += refNormalizeCrlf(sample).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench notepad] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
