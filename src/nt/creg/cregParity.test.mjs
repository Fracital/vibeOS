// Parity and benchmark suite comparing public/vibedos-wasm/vibe-creg.wasm
// against the reference TypeScript implementation in src/nt/cregParser.ts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { brotliCompressSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { CregLazyHive, isCregHive: tsIsCregHive } = await import('../cregParser.ts');
const { RegValueType } = await import('../types.ts');
const {
	CREG_WASM_FLAG,
	CregWasmParser,
	isCregWasmEnabled,
	loadCregWasmFromBytes,
} = await import('./wasmCregLoader.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const wasmPath = resolve(repoRoot, 'public/vibedos-wasm/vibe-creg.wasm');

const CREG_SIG = 0x47455243;
const RGKN_SIG = 0x4e4b4752;
const RGDB_SIG = 0x42444752;
const NONE = 0xffffffff;
const RGKN_OFF = 0x20;
const RGKN_ENTRY = 0x1c;
const RGDB_HDR = 0x20;

function writeBytes(str) {
	return Uint8Array.from(str, (c) => c.charCodeAt(0) & 0xff);
}

function makeRgdbRecord(id, blockNo, name, values = []) {
	const nameBytes = writeBytes(name);
	const chunks = [];
	let valLen = 0;
	for (const { type, name: vname, data } of values) {
		const vn = writeBytes(vname);
		const hdr = new Uint8Array(0x0c);
		const dv = new DataView(hdr.buffer);
		dv.setUint32(0, type, true);
		dv.setUint16(8, vn.length, true);
		dv.setUint16(0x0a, data.length, true);
		chunks.push(hdr, vn, data);
		valLen += hdr.length + vn.length + data.length;
	}
	const total = 0x14 + nameBytes.length + valLen;
	const out = new Uint8Array(total);
	const dv = new DataView(out.buffer);
	dv.setUint32(0, total, true);
	dv.setUint16(4, id, true);
	dv.setUint16(6, blockNo, true);
	dv.setUint16(0x0c, nameBytes.length, true);
	dv.setUint16(0x0e, values.length, true);
	out.set(nameBytes, 0x14);
	let cur = 0x14 + nameBytes.length;
	for (const c of chunks) {
		out.set(c, cur);
		cur += c.length;
	}
	return out;
}

function makeCregFixture({ extraKeys = 6, cyclic = false, fallbackRgdbOffset = false, duplicateKey = false } = {}) {
	const totalEntries = 1 + extraKeys;
	const rgknSize = 0x20 + totalEntries * RGKN_ENTRY;
	const rgdbOff = RGKN_OFF + rgknSize;

	const dwordBuf = new Uint8Array(4);
	new DataView(dwordBuf.buffer).setUint32(0, 0x000007ce, true);

	const rootRec = makeRgdbRecord(1, 0, 'ROOT', [
		{ type: RegValueType.REG_SZ, name: 'ProductName', data: writeBytes('Microsoft Windows 98\0trailing') },
		{ type: RegValueType.REG_EXPAND_SZ, name: 'SystemRoot', data: writeBytes('C:\\WINDOWS\0') },
		{ type: RegValueType.REG_DWORD, name: 'BuildNumber', data: dwordBuf },
		{ type: RegValueType.REG_DWORD, name: 'ShortDword', data: new Uint8Array([0xaa, 0xbb]) },
		{ type: RegValueType.REG_BINARY, name: 'BinaryBlob', data: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01]) },
		{ type: RegValueType.REG_MULTI_SZ, name: 'MultiList', data: writeBytes('one\0two\0three\0\0') },
		{ type: RegValueType.REG_MULTI_SZ, name: 'EmptyMulti', data: writeBytes('\0hidden\0\0') },
		{ type: RegValueType.REG_SZ, name: 'Nul\0Name', data: writeBytes('value') },
	]);

	const block0Recs = [rootRec];
	const block1Recs = [];
	for (let i = 0; i < extraKeys; i++) {
		const isBlock1 = i >= Math.floor(extraKeys / 2);
		const blockNo = isBlock1 ? 1 : 0;
		const id = 10 + i;
		const rec = makeRgdbRecord(id, blockNo, i === extraKeys - 1 ? '' : `SubKey_${i}`, [
			{ type: RegValueType.REG_SZ, name: 'Display', data: writeBytes(`Key ${i}\0`) },
			{ type: RegValueType.REG_DWORD, name: 'Index', data: new Uint8Array([i, 0, 0, 0]) },
		]);
		(isBlock1 ? block1Recs : block0Recs).push(rec);
		if (duplicateKey && i === 0) {
			block0Recs.push(
				makeRgdbRecord(id, blockNo, `SubKey_${i}_Override`, [
					{ type: RegValueType.REG_SZ, name: 'Display', data: writeBytes('Overridden\0') },
				]),
			);
		}
	}

	const packBlock = (recs) => {
		const bodyLen = recs.reduce((acc, r) => acc + r.length, 0);
		const blk = new Uint8Array(RGDB_HDR + bodyLen);
		const dv = new DataView(blk.buffer);
		dv.setUint32(0, RGDB_SIG, true);
		dv.setUint32(4, blk.length, true);
		let cur = RGDB_HDR;
		for (const r of recs) {
			blk.set(r, cur);
			cur += r.length;
		}
		return blk;
	};

	const b0 = packBlock(block0Recs);
	const b1 = packBlock(block1Recs);
	const out = new Uint8Array(rgdbOff + b0.length + b1.length);
	const dv = new DataView(out.buffer);

	dv.setUint32(0x00, CREG_SIG, true);
	dv.setUint32(0x08, fallbackRgdbOffset ? 0 : rgdbOff, true);
	dv.setUint16(0x10, 2, true); // 2 RGDB blocks

	dv.setUint32(RGKN_OFF, RGKN_SIG, true);
	dv.setUint32(RGKN_OFF + 4, rgknSize, true);
	dv.setUint32(RGKN_OFF + 8, 0x20, true); // rootOffset

	const entryOff = (idx) => 0x20 + idx * RGKN_ENTRY;
	// Root entry (idx 0)
	dv.setUint32(RGKN_OFF + entryOff(0) + 0x10, extraKeys > 0 ? entryOff(1) : NONE, true);
	dv.setUint32(RGKN_OFF + entryOff(0) + 0x14, NONE, true);
	dv.setUint16(RGKN_OFF + entryOff(0) + 0x18, 1, true);
	dv.setUint16(RGKN_OFF + entryOff(0) + 0x1a, 0, true);

	for (let i = 0; i < extraKeys; i++) {
		const isBlock1 = i >= Math.floor(extraKeys / 2);
		const at = RGKN_OFF + entryOff(1 + i);
		const next = i + 1 < extraKeys ? entryOff(2 + i) : cyclic ? entryOff(1) : NONE;
		dv.setUint32(at + 0x10, NONE, true);
		dv.setUint32(at + 0x14, next, true);
		dv.setUint16(at + 0x18, 10 + i, true);
		dv.setUint16(at + 0x1a, isBlock1 ? 1 : 0, true);
	}

	out.set(b0, rgdbOff);
	out.set(b1, rgdbOff + b0.length);
	return out;
}

async function loadWasm() {
	assert.ok(existsSync(wasmPath), `Missing built module: ${wasmPath}`);
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const inst = await WebAssembly.instantiate(mod, {});
	return { x: inst.exports, bytes };
}

test('vibe-creg.wasm has zero imports, valid version, and reports size', async () => {
	const { x, bytes } = await loadWasm();
	const mod = await WebAssembly.compile(bytes);
	assert.deepEqual(WebAssembly.Module.imports(mod), []);
	assert.equal(x.creg_get_version(), 1);
	const br = brotliCompressSync(bytes);
	console.log(`size: raw=${bytes.byteLength} bytes, brotli=${br.byteLength} bytes`);
});

test('CREG parity matches src/nt/cregParser.ts field-for-field across multi-block RGDB', async () => {
	const { bytes } = await loadWasm();
	const exports = await loadCregWasmFromBytes(bytes);
	const parser = new CregWasmParser(exports);

	for (const opts of [
		{ extraKeys: 8 },
		{ extraKeys: 8, fallbackRgdbOffset: true },
		{ extraKeys: 8, cyclic: true },
		{ extraKeys: 8, duplicateKey: true },
	]) {
		const fixture = makeCregFixture(opts);
		const tsHive = new CregLazyHive(fixture);
		const info = parser.parseAndIndex(fixture);

		assert.equal(info.rootOffset, tsHive.rootOffset);
		assert.deepEqual(parser.children(info.rootOffset), tsHive.children(tsHive.rootOffset));
		assert.deepEqual(parser.values(info.rootOffset), tsHive.values(tsHive.rootOffset));

		for (const child of tsHive.children(tsHive.rootOffset)) {
			assert.deepEqual(parser.children(child.offset), tsHive.children(child.offset));
			assert.deepEqual(parser.values(child.offset), tsHive.values(child.offset));
		}
	}
});

test('isCregHive and error paths match src/nt/cregParser.ts', async () => {
	assert.equal(CREG_WASM_FLAG, 'vibebox.cregWasm');
	assert.equal(isCregWasmEnabled(), false);

	const { bytes } = await loadWasm();
	const exports = await loadCregWasmFromBytes(bytes);
	const parser = new CregWasmParser(exports);

	const good = makeCregFixture({ extraKeys: 2 });
	const badSmall = new Uint8Array(16);
	const badSig = new Uint8Array(0x40);
	const badRgkn = new Uint8Array(0x40);
	new DataView(badRgkn.buffer).setUint32(0, CREG_SIG, true);

	for (const buf of [good, badSmall, badSig, badRgkn]) {
		assert.equal(parser.isCregHive(buf), tsIsCregHive(buf));
	}
	assert.throws(() => parser.parseAndIndex(badSmall), /missing CREG signature/);
	assert.throws(() => parser.parseAndIndex(badSig), /missing CREG signature/);
	assert.throws(() => parser.parseAndIndex(badRgkn), /missing RGKN block/);
});

test('benchmark: TS CregLazyHive vs WASM creg_parse_batch', async () => {
	const { x } = await loadWasm();
	const fixture = makeCregFixture({ extraKeys: 24 });
	const iters = 10000;

	const runTs = () => {
		const h = new CregLazyHive(fixture);
		h.children(h.rootOffset);
		h.values(h.rootOffset);
	};

	// Warmup
	for (let i = 0; i < 500; i++) runTs();
	const ptr = x.creg_buf_ptr() >>> 0;
	new Uint8Array(x.memory.buffer, ptr, fixture.byteLength).set(fixture);
	x.creg_set_buf_len(fixture.byteLength);
	x.creg_parse_batch(500);

	const t0 = performance.now();
	for (let i = 0; i < iters; i++) runTs();
	const tsNs = ((performance.now() - t0) * 1e6) / iters;

	const t1 = performance.now();
	const ok = x.creg_parse_batch(iters);
	const wasmNs = ((performance.now() - t1) * 1e6) / iters;
	assert.equal(ok, iters);

	console.log(
		`bench (${iters}x CREG 25 keys multi-block): ts=${tsNs.toFixed(1)} ns/call, wasm=${wasmNs.toFixed(1)} ns/call, speedup=${(tsNs / wasmNs).toFixed(2)}x`,
	);
});
