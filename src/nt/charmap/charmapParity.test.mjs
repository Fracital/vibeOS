// Parity & benchmark suite for public/vibedos-wasm/vibe-charmap.wasm
// Derived from Windows XP charmap.exe (.text format strings 0x1001428..0x1001830).
// Run: node --experimental-transform-types --test src/nt/charmap/charmapParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-charmap.wasm');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports, size: bytes.length };
}

function refEmitRtf(cp, font, ansicpg) {
	const body = cp >= 0x20 && cp <= 0x7e && cp !== 0x5c && cp !== 0x7b && cp !== 0x7d
		? String.fromCharCode(cp)
		: (cp === 0x5c || cp === 0x7b || cp === 0x7d ? `\\${String.fromCharCode(cp)}` : `\\uc0\\u${(cp << 16) >> 16}`);
	return `{\\rtf1\\ansi\\ansicpg${ansicpg} {\\fonttbl{\\f0\\fswiss ${font};}}\\sectd\\pard\\plain\\f0 ${body}}`;
}

test('zero imports, grid geometry, and status formatters', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.charmap_version(), 1);
	assert.equal(exp.charmap_grid_cell_to_index(1, 5, 2, 1000), 65);
	assert.equal(exp.charmap_grid_cell_to_index(10, 0, 0, 1000), -1);
	assert.equal(exp.charmap_grid_hit_test(45, 25, 20, 20, 0, 1000), 22);

	const name = encoder.encode('Copyright Sign');
	new Uint8Array(exp.memory.buffer, exp.charmap_name_ptr(), name.length).set(name);
	const n1 = exp.charmap_format_unicode_status(0x00a9, name.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.charmap_out_ptr(), n1)), 'U+00A9: Copyright Sign');
	const n2 = exp.charmap_format_unicode_ansi_status(0x00a9, 0xa9, name.length);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.charmap_out_ptr(), n2)), 'U+00A9 (0xA9): Copyright Sign');

	const label = encoder.encode('Keystroke');
	new Uint8Array(exp.memory.buffer, exp.charmap_name_ptr(), label.length).set(label);
	const n3 = exp.charmap_format_keystroke_hint(label.length, 169);
	assert.equal(decoder.decode(new Uint8Array(exp.memory.buffer, exp.charmap_out_ptr(), n3)), 'Keystroke: Alt+0169');
});

test('RTF clipboard emitter parity', async () => {
	const { exp } = await loadWasm();
	const font = encoder.encode('Arial');
	new Uint8Array(exp.memory.buffer, exp.charmap_name_ptr(), font.length).set(font);
	for (const cp of [0x41, 0x5c, 0x00a9, 0x20ac, 0x8000]) {
		const n = exp.charmap_emit_rtf(1252, 2, 0, font.length, cp);
		const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.charmap_out_ptr(), n));
		assert.equal(got, refEmitRtf(cp, 'Arial', 1252));
	}
});

test('microbenchmark: charmap RTF emitter WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const font = encoder.encode('Arial');
	new Uint8Array(exp.memory.buffer, exp.charmap_name_ptr(), font.length).set(font);
	const ITERS = 50_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.charmap_emit_rtf(1252, 2, 0, font.length, 0x00a0 + (i & 0x5f));
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) accJ += refEmitRtf(0x00a0 + (i & 0x5f), 'Arial', 1252).length;
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench charmap] ${ITERS} iters: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
