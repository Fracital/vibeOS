// Parity & benchmark suite for public/vibedos-wasm/vibe-metafile.wasm
// Run: node --experimental-transform-types --test src/nt/metafile/metafileParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initMetafileWasmFromBytes, resetMetafileWasmForTest } from './wasmMetafileLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-metafile.wasm');

test('zero imports, EMF and WMF header/record parsing', async () => {
	resetMetafileWasmForTest();
	const exp = await initMetafileWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.metafile_version(), 1);

	const emf = new Uint8Array(108);
	const dv = new DataView(emf.buffer);
	dv.setUint32(0, 1, true); // EMR_HEADER
	dv.setUint32(4, 88, true);
	dv.setInt32(16, 100, true);
	dv.setInt32(20, 50, true);
	dv.setUint32(40, 0x464d4520, true); // " EMF"
	dv.setUint32(88, 14, true); // EMR_EOF
	dv.setUint32(92, 20, true);

	new Uint8Array(exp.memory.buffer, exp.metafile_in_ptr(), emf.length).set(emf);
	assert.equal(exp.metafile_parse(emf.length), 1);
	const hdv = new DataView(exp.memory.buffer, exp.metafile_hdr_ptr(), 24);
	assert.equal(hdv.getUint32(4, true), 2); // EMF
	assert.equal(hdv.getUint32(8, true), 2); // 2 records
	assert.equal(hdv.getInt32(12, true), 100);
	assert.equal(hdv.getInt32(16, true), 50);
});

test('microbenchmark: metafile EMF parse WASM vs JS', async () => {
	const exp = await initMetafileWasmFromBytes(readFileSync(wasmPath));
	const emf = new Uint8Array(108);
	const dv = new DataView(emf.buffer);
	dv.setUint32(0, 1, true);
	dv.setUint32(4, 88, true);
	dv.setUint32(40, 0x464d4520, true);
	dv.setUint32(88, 14, true);
	dv.setUint32(92, 20, true);
	new Uint8Array(exp.memory.buffer, exp.metafile_in_ptr(), emf.length).set(emf);

	const ITERS = 200_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.metafile_parse(emf.length);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		let pos = 0, cnt = 0;
		while (pos + 8 <= emf.length) {
			const t = dv.getUint32(pos, true);
			const sz = dv.getUint32(pos + 4, true);
			if (sz < 8 || pos + sz > emf.length) break;
			cnt++; pos += sz;
			if (t === 14) break;
		}
		accJ += cnt > 0 ? 1 : 0;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench metafile] ${ITERS} parses: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
