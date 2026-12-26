// Parity & benchmark suite for public/vibedos-wasm/vibe-win16.wasm
// Run: node --experimental-transform-types --test src/nt/win16/win16Parity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initWin16WasmFromBytes, resetWin16WasmForTest } from './wasmWin16Loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-win16.wasm');

test('zero imports, Win16 LDT selectors, GlobalAlloc, and 16:16 far-ptr conversion', async () => {
	resetWin16WasmForTest();
	const exp = await initWin16WasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.win16_version(), 1);
	exp.win16_reset();
	const s = exp.win16_global_alloc(100, 0x02);
	assert.ok(s !== 0);
	const base = exp.win16_selector_base(s) >>> 0;
	assert.equal(exp.win16_selector_limit(s) >>> 0, 111); // 16-byte aligned 112 - 1
	assert.equal(exp.win16_far_to_linear(s, 16) >>> 0, base + 16);
	assert.equal(exp.win16_far_to_linear(s, 200), 0);
	assert.equal(exp.win16_free_selector(s), 1);
	assert.equal(exp.win16_far_to_linear(s, 0), 0);
});

test('microbenchmark: win16 far_to_linear WASM vs JS', async () => {
	const exp = await initWin16WasmFromBytes(readFileSync(wasmPath));
	exp.win16_reset();
	const s = exp.win16_global_alloc(4096, 0x02);
	const base = exp.win16_selector_base(s);
	const ITERS = 500_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.win16_far_to_linear(s, i & 4095);
	const wasmMs = performance.now() - t0;

	const ldt = new Uint32Array(256 * 2);
	ldt[(s >> 3) * 2] = base;
	ldt[(s >> 3) * 2 + 1] = 4095;
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const idx = (s >> 3) * 2;
		const off = i & 4095;
		accJ += off <= ldt[idx + 1] ? ldt[idx] + off : 0;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench win16] ${ITERS} far_to_linear: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});

test('GlobalHeap coalescing, LocalHeap, Atom tables, Win3.1 ordinals, thunk dispatch, LZExpand', async () => {
	resetWin16WasmForTest();
	const exp = await initWin16WasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.win16_abi_version(), 2);
	exp.win16_reset();

	// Global heap lock/unlock/free/coalesce
	const a = exp.win16_global_alloc(64, 0x02);
	const b = exp.win16_global_alloc(64, 0x02);
	assert.equal(exp.win16_global_size(a), 64);
	assert.equal(exp.win16_global_lock(a) >>> 0, exp.win16_selector_base(a) >>> 0);
	assert.equal(exp.win16_global_flags(a) & 0xff, 1);
	assert.equal(exp.win16_global_unlock(a), 0);
	assert.equal(exp.win16_global_free(a), 0);
	assert.equal(exp.win16_global_free_count(), 1);
	assert.equal(exp.win16_global_free(b), 0);
	assert.equal(exp.win16_global_free_count(), 0);

	// Local heap
	assert.equal(exp.win16_local_init(16, 4096), 1);
	const lh = exp.win16_local_alloc(0x40, 33);
	assert.ok(lh > 0);
	assert.equal(exp.win16_local_size(lh), 36);
	assert.equal(exp.win16_local_free(lh), 0);

	// Atom tables (case-insensitive, refcounted, integer atoms)
	const strPtr = exp.win16_str_buf_ptr() >>> 0;
	const writeStr = (s) => {
		const u8 = new Uint8Array(exp.memory.buffer, strPtr, s.length);
		for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
		return s.length;
	};
	const readStr = (n) => new TextDecoder('ascii').decode(new Uint8Array(exp.memory.buffer, strPtr, n));

	exp.win16_init_atom_table(37);
	const atom = exp.win16_add_atom(writeStr('ProgMan'));
	assert.ok(atom >= 0xc000);
	assert.equal(exp.win16_find_atom(writeStr('progman')), atom);
	assert.equal(exp.win16_add_atom(writeStr('PROGMAN')), atom);
	assert.equal(exp.win16_delete_atom(atom), 0);
	assert.equal(exp.win16_find_atom(writeStr('progman')), atom);
	const gotLen = exp.win16_get_atom_name(atom, 64);
	assert.equal(readStr(gotLen), 'ProgMan');
	assert.equal(exp.win16_delete_atom(atom), 0);
	assert.equal(exp.win16_find_atom(writeStr('progman')), 0);

	// Real Win3.1 ordinal tables (9 modules, 1064 exports)
	const counts = [233, 412, 282, 20, 10, 18, 25, 26, 38];
	let total = 0;
	for (let m = 0; m < counts.length; m++) {
		const c = exp.win16_module_export_count(m);
		assert.equal(c, counts[m], `module ${m} export count`);
		total += c;
	}
	assert.equal(total, 1064);

	const packed = exp.win16_resolve_ordinal(0, 3) >>> 0;
	const sBase = exp.win16_ordinal_strings_ptr() >>> 0;
	const name = new TextDecoder('ascii').decode(
		new Uint8Array(exp.memory.buffer, sBase + (packed >>> 16), packed & 0xffff),
	);
	assert.equal(name, 'GETVERSION');
	assert.equal(exp.win16_resolve_name(0, writeStr('GlobalAlloc')), 15);

	// O(1) thunk dispatch
	exp.win16_clear_thunks();
	assert.equal(exp.win16_register_thunk(0, 15, 0x100f), 1);
	assert.equal(exp.win16_dispatch_thunk(0, 15), 0x100f);

	// LZExpand SZDD decompress
	const inPtr = exp.win16_lz_in_ptr() >>> 0;
	const outPtr = exp.win16_lz_out_ptr() >>> 0;
	const szdd = new Uint8Array([
		0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33, 0x41, 0x00,
		0x03, 0x00, 0x00, 0x00,
		0x07, 0x41, 0x42, 0x43,
	]);
	new Uint8Array(exp.memory.buffer, inPtr, szdd.length).set(szdd);
	assert.equal(exp.win16_lz_is_szdd(szdd.length), 1);
	assert.equal(exp.win16_lz_expanded_size(szdd.length), 3);
	assert.equal(exp.win16_lz_decompress(szdd.length), 3);
	assert.equal(new TextDecoder('ascii').decode(new Uint8Array(exp.memory.buffer, outPtr, 3)), 'ABC');
});
