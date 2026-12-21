// Parity & benchmark suite for public/vibedos-wasm/vibe-fs.wasm
// Run: node --experimental-transform-types --test src/nt/fs/fsParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initFsWasmFromBytes, resetFsWasmForTest } from './wasmFsLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-fs.wasm');
const encoder = new TextEncoder();

test('zero imports, FAT12/NTFS/ISO9660 probe and MFT check', async () => {
	resetFsWasmForTest();
	const exp = await initFsWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.fs_version(), 1);

	const fat = new Uint8Array(512);
	const fdv = new DataView(fat.buffer);
	fdv.setUint16(11, 512, true);
	fat[13] = 1;
	fdv.setUint16(14, 1, true);
	fat[16] = 2;
	fdv.setUint16(17, 224, true);
	fdv.setUint16(19, 2880, true);
	fdv.setUint16(22, 9, true);
	fat[510] = 0x55; fat[511] = 0xaa;
	new Uint8Array(exp.memory.buffer, exp.fs_in_ptr(), 512).set(fat);
	assert.equal(exp.fs_probe_sector(512), 12);

	const ntfs = new Uint8Array(512);
	ntfs.set(encoder.encode('NTFS    '), 3);
	const ndv = new DataView(ntfs.buffer);
	ndv.setUint16(11, 512, true);
	ntfs[13] = 8;
	ndv.setUint32(40, 100000, true);
	ndv.setUint32(48, 4, true);
	ntfs[510] = 0x55; ntfs[511] = 0xaa;
	new Uint8Array(exp.memory.buffer, exp.fs_in_ptr(), 512).set(ntfs);
	assert.equal(exp.fs_probe_sector(512), 100);

	const mft = new Uint8Array(48);
	mft.set(encoder.encode('FILE'), 0);
	new Uint8Array(exp.memory.buffer, exp.fs_in_ptr(), 48).set(mft);
	assert.equal(exp.fs_is_mft_record_valid(48), 1);
});

test('microbenchmark: fs_probe_sector WASM vs JS', async () => {
	const exp = await initFsWasmFromBytes(readFileSync(wasmPath));
	const fat = new Uint8Array(512);
	const fdv = new DataView(fat.buffer);
	fdv.setUint16(11, 512, true); fat[13] = 1; fdv.setUint16(14, 1, true); fat[16] = 2;
	fdv.setUint16(17, 224, true); fdv.setUint16(19, 2880, true); fdv.setUint16(22, 9, true);
	fat[510] = 0x55; fat[511] = 0xaa;
	new Uint8Array(exp.memory.buffer, exp.fs_in_ptr(), 512).set(fat);

	const ITERS = 200_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.fs_probe_sector(512);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const bps = fdv.getUint16(11, true), spc = fat[13], res = fdv.getUint16(14, true), nf = fat[16];
		const re = fdv.getUint16(17, true), t16 = fdv.getUint16(19, true), f16 = fdv.getUint16(22, true);
		const ds = res + nf * f16 + (((re * 32) + bps - 1) / bps | 0);
		const cl = ((t16 - ds) / spc) | 0;
		accJ += cl < 4085 ? 12 : cl < 65525 ? 16 : 32;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench fs] ${ITERS} probes: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
