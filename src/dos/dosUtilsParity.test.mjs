import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
	ATTR_SUBDIR,
	CLUSTER_BAD,
	CLUSTER_EOF,
	CLUSTER_FREE,
	CLUSTER_USED_FRAG,
	DOS_UTILS_WASM_FLAG,
	MSCDEX_DRIVE_CHECK_SIG,
	MSCDEX_VERSION_BCD,
	SORT_NAME,
	TOK_IDENT,
	TOK_KEYWORD,
	TOK_NUMBER,
	TOK_OPERATOR,
	initDosUtilsWasmFromBytes,
	isDosUtilsWasmEnabled,
	resetDosUtilsWasmForTest,
} from './wasmDosUtilsLoader.ts';

const WASM_PATH = path.resolve(import.meta.dirname, '../../public/vibedos-wasm/vibe-dos-utils.wasm');
const WASM_BYTES = fs.readFileSync(WASM_PATH);
const enc = new TextEncoder();
const dec = new TextDecoder();

function memView(w) {
	return new Uint8Array(w.memory.buffer);
}

test('vibe-dos-utils.wasm has zero imports and default-ON flag', async () => {
	const mod = await WebAssembly.compile(WASM_BYTES);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	resetDosUtilsWasmForTest();
	assert.equal(isDosUtilsWasmEnabled(), true);

	const prevStorage = globalThis.localStorage;
	globalThis.localStorage = {
		getItem: (k) => (k === DOS_UTILS_WASM_FLAG ? '0' : null),
	};
	try {
		assert.equal(isDosUtilsWasmEnabled(), false);
		assert.equal(await initDosUtilsWasmFromBytes(WASM_BYTES), null);
	} finally {
		if (prevStorage === undefined) delete globalThis.localStorage;
		else globalThis.localStorage = prevStorage;
	}

	const w = await initDosUtilsWasmFromBytes(WASM_BYTES);
	assert.ok(w);
	assert.equal(w.dos_utils_version(), 1);
});

test('EDIT.COM and QBASIC line buffer + tokenizer parity', async () => {
	const w = await initDosUtilsWasmFromBytes(WASM_BYTES);
	assert.ok(w);
	const inPtr = w.dos_utils_in_ptr();
	const outPtr = w.dos_utils_out_ptr();

	const sample = enc.encode('PRINT "HELLO"\r\nEND');
	memView(w).set(sample, inPtr);
	assert.equal(w.edit_load_text(sample.length), 2);
	w.edit_move_cursor(1, 3);
	assert.equal(w.edit_insert_char('!'.charCodeAt(0)), 1);
	const outLen = w.edit_export_text();
	assert.equal(dec.decode(memView(w).slice(outPtr, outPtr + outLen)), 'PRINT "HELLO"\nEND!');

	const line = enc.encode("FOR I = 1 TO 10 ' demo");
	memView(w).set(line, inPtr);
	const count = w.qbasic_tokenize_line(line.length);
	assert.equal(count, 7);
	const out = memView(w).slice(outPtr, outPtr + count * 4);
	assert.equal(out[0], TOK_KEYWORD);
	assert.equal(out[4], TOK_IDENT);
	assert.equal(out[8], TOK_OPERATOR);
	assert.equal(out[12], TOK_NUMBER);
});

test('DOSSHELL directory sorter and INI parser', async () => {
	const w = await initDosUtilsWasmFromBytes(WASM_BYTES);
	assert.ok(w);
	const inPtr = w.dos_utils_in_ptr();
	const auxPtr = w.dos_utils_aux_ptr();
	const outPtr = w.dos_utils_out_ptr();

	const entries = new Uint8Array(32 * 3);
	entries.set(enc.encode('ZEBRA   TXT'), 0);
	entries.set(enc.encode('ALPHA   BAS'), 32);
	entries.set(enc.encode('TOOLS      '), 64);
	entries[64 + 11] = ATTR_SUBDIR;
	memView(w).set(entries, inPtr);

	const n = w.dosshell_sort_entries(entries.length, SORT_NAME, 0, 1);
	assert.equal(n, 3);
	const dv = new DataView(w.memory.buffer, outPtr, n * 2);
	assert.deepEqual([dv.getUint16(0, true), dv.getUint16(2, true), dv.getUint16(4, true)], [2, 1, 0]);

	const ini = enc.encode('[shell]\r\ncolors = ocean\r\nvideo = ega\r\n');
	const sec = enc.encode('SHELL');
	const key = enc.encode('colors');
	memView(w).set(ini, inPtr);
	memView(w).set(sec, auxPtr);
	memView(w).set(key, auxPtr + sec.length);
	const valLen = w.dosshell_ini_get(ini.length, sec.length, key.length);
	assert.equal(valLen, 5);
	assert.equal(dec.decode(memView(w).slice(outPtr, outPtr + valLen)), 'ocean');
});

test('DEFRAG FAT16 analysis and SCANDISK orphan detection', async () => {
	const w = await initDosUtilsWasmFromBytes(WASM_BYTES);
	assert.ok(w);
	const inPtr = w.dos_utils_in_ptr();
	const auxPtr = w.dos_utils_aux_ptr();
	const outPtr = w.dos_utils_out_ptr();

	const fat = new Uint8Array(20);
	const fdv = new DataView(fat.buffer);
	fdv.setUint16(0, 0xfff8, true);
	fdv.setUint16(2, 0xffff, true);
	fdv.setUint16(4, 5, true); // cluster 2 -> 5 (fragmented)
	fdv.setUint16(6, 0, true); // cluster 3 free
	fdv.setUint16(8, 0xfff7, true); // cluster 4 bad
	fdv.setUint16(10, 0xffff, true); // cluster 5 eof
	fdv.setUint16(12, 7, true); // orphan 6 -> 7 -> eof
	fdv.setUint16(14, 0xffff, true);

	memView(w).set(fat, inPtr);
	const fragBp = w.defrag_analyze(fat.length, 6, 1);
	assert.ok(fragBp > 0);
	assert.equal(w.defrag_free_clusters(), 1);
	assert.equal(w.defrag_bad_clusters(), 1);
	assert.equal(w.defrag_fragmented_links(), 1);
	const map = memView(w).slice(outPtr, outPtr + 6);
	assert.equal(map[0], CLUSTER_USED_FRAG);
	assert.equal(map[1], CLUSTER_FREE);
	assert.equal(map[2], CLUSTER_BAD);
	assert.equal(map[3], CLUSTER_EOF);

	const moves = w.defrag_plan_compact(fat.length, 6, 1);
	assert.ok(moves >= 1);

	const heads = new Uint8Array(2);
	new DataView(heads.buffer).setUint16(0, 2, true);
	memView(w).set(fat, inPtr);
	memView(w).set(heads, auxPtr);
	const lost = w.scandisk_check_fat(fat.length, 6, 1, heads.length);
	assert.equal(lost, 1);
	assert.equal(w.scandisk_orphan_clusters(), 2);
	assert.equal(w.scandisk_cross_linked(), 0);
	assert.equal(w.scandisk_cycles(), 0);
	assert.equal(new DataView(w.memory.buffer, outPtr, 2).getUint16(0, true), 6);
});

test('ANSI.SYS escape parser C02 clamp and CPR', async () => {
	const w = await initDosUtilsWasmFromBytes(WASM_BYTES);
	assert.ok(w);
	const inPtr = w.dos_utils_in_ptr();
	const outPtr = w.dos_utils_out_ptr();

	w.ansi_reset();
	const seq = enc.encode('\x1b[2J\x1b[25;3H\x1b[5B\x1b[1;31mX\x1b[6n');
	memView(w).set(seq, inPtr);
	w.ansi_feed(seq.length);
	assert.equal(w.ansi_cursor_row(), 24);
	assert.equal(w.ansi_cursor_col(), 3);
	const cell = w.ansi_cell(24, 2);
	assert.equal(cell & 0xff, 'X'.charCodeAt(0));
	assert.equal((cell >> 8) & 0xff, 0x0c);
	assert.equal(w.ansi_dsr_requests(), 1);
	const cprLen = w.ansi_format_cpr();
	assert.equal(dec.decode(memView(w).slice(outPtr, outPtr + cprLen)), '\x1b[25;4R');
});

test('MSCDEX ISO9660 PVD, directory listing, and INT 2Fh benchmark', async () => {
	const w = await initDosUtilsWasmFromBytes(WASM_BYTES);
	assert.ok(w);
	const inPtr = w.dos_utils_in_ptr();
	const outPtr = w.dos_utils_out_ptr();

	const pvd = new Uint8Array(2048);
	pvd[0] = 1;
	pvd.set(enc.encode('CD001'), 1);
	pvd[6] = 1;
	pvd.set(enc.encode('VIBEOS_DISC'), 40);
	const pdv = new DataView(pvd.buffer);
	pdv.setUint32(80, 4096, true);
	pdv.setUint16(128, 2048, true);
	pdv.setUint32(158, 18, true);
	pdv.setUint32(166, 2048, true);

	memView(w).set(pvd, inPtr);
	assert.equal(w.mscdex_parse_pvd(pvd.length), 1);
	assert.equal(w.mscdex_pvd_root_lba(), 18);
	assert.equal(w.mscdex_pvd_volume_space(), 4096);
	assert.equal(w.mscdex_int2f(0x1500, 0, 1, 3), (3 << 16) | 1);
	assert.equal(w.mscdex_int2f(0x150b, 3, 1, 3), MSCDEX_DRIVE_CHECK_SIG);
	assert.equal(w.mscdex_int2f(0x150c, 0, 1, 3), MSCDEX_VERSION_BCD);

	const dir = new Uint8Array(2048);
	const name = enc.encode('AUTORUN.INF;1');
	dir[0] = 33 + name.length;
	const ddv = new DataView(dir.buffer);
	ddv.setUint32(2, 22, true);
	ddv.setUint32(10, 128, true);
	dir[32] = name.length;
	dir.set(name, 33);
	memView(w).set(dir, inPtr);
	assert.equal(w.mscdex_list_dir(dir.length), 1);
	const odv = new DataView(w.memory.buffer, outPtr, 10 + name.length);
	assert.equal(odv.getUint32(0, true), 22);
	assert.equal(odv.getUint32(4, true), 128);
	assert.equal(dec.decode(memView(w).slice(outPtr + 10, outPtr + 10 + name.length)), 'AUTORUN.INF;1');

	// Quick throughput benchmark for ANSI.SYS feed
	const ansiChunk = enc.encode('\x1b[1;32mDOS>\x1b[0m dir\r\n');
	memView(w).set(ansiChunk, inPtr);
	w.ansi_reset();
	const iters = 10000;
	const t0 = performance.now();
	for (let i = 0; i < iters; i++) w.ansi_feed(ansiChunk.length);
	const dtMs = performance.now() - t0;
	console.log(`BENCH ansi_feed: ${iters} iters in ${dtMs.toFixed(2)} ms (${((iters * ansiChunk.length) / (dtMs / 1000) / 1e6).toFixed(2)} MB/s)`);
});
