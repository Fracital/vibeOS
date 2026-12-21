// Parity and benchmark suite comparing public/vibedos-wasm/vibe-pe.wasm
// against the reference TypeScript implementation in src/nt/pe.ts.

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

const {
	isPeBinary: tsIsPeBinary,
	parsePeImage: tsParsePeImage,
	peMachineName,
	peSubsystemName,
	rvaToFileOffset: tsRvaToFileOffset,
} = await import('../pe.ts');
const {
	PE_WASM_FLAG,
	PeWasmParser,
	isPeWasmEnabled,
	loadPeWasmFromBytes,
} = await import('./wasmPeLoader.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const wasmPath = resolve(repoRoot, 'public/vibedos-wasm/vibe-pe.wasm');

async function loadWasm() {
	assert.ok(existsSync(wasmPath), `Missing built module: ${wasmPath}`);
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const inst = await WebAssembly.instantiate(mod, {});
	return { x: inst.exports, bytes };
}

function readAscii(mem, off, len) {
	let out = '';
	for (let i = 0; i < len; i++) out += String.fromCharCode(mem[off + i]);
	return out;
}

function wasmLoad(x, pe) {
	const ptr = x.pe_buf_ptr() >>> 0;
	new Uint8Array(x.memory.buffer, ptr, pe.byteLength).set(pe);
	x.pe_set_buf_len(pe.byteLength >>> 0);
}

function wasmParse(x, pe) {
	wasmLoad(x, pe);
	if (x.pe_parse() === 0) {
		throw new Error(`WASM PE parse error ${x.pe_get_error_code()}`);
	}
	const mem = new Uint8Array(x.memory.buffer);
	const dv = new DataView(x.memory.buffer);
	const h = x.pe_header_out_ptr() >>> 0;
	const bufPtr = x.pe_buf_ptr() >>> 0;
	const machine = dv.getUint32(h + 4, true);
	const subsystem = dv.getUint32(h + 68, true);
	const dataDirCount = dv.getUint32(h + 76, true);
	const sectionCount = dv.getUint32(h + 80, true);
	const importCount = dv.getUint32(h + 84, true);
	const imageBase = BigInt(dv.getUint32(h + 36, true)) | (BigInt(dv.getUint32(h + 40, true)) << 32n);

	const dirsPtr = x.pe_data_dirs_out_ptr() >>> 0;
	const dataDirectories = [];
	for (let i = 0; i < dataDirCount; i++) {
		dataDirectories.push({
			virtualAddress: dv.getUint32(dirsPtr + i * 8, true),
			size: dv.getUint32(dirsPtr + i * 8 + 4, true),
		});
	}

	const secsPtr = x.pe_sections_out_ptr() >>> 0;
	const sections = [];
	for (let i = 0; i < sectionCount; i++) {
		const off = secsPtr + i * 32;
		const nameLen = dv.getUint32(off + 28, true);
		sections.push({
			name: readAscii(mem, off, nameLen),
			virtualSize: dv.getUint32(off + 8, true),
			virtualAddress: dv.getUint32(off + 12, true),
			sizeOfRawData: dv.getUint32(off + 16, true),
			pointerToRawData: dv.getUint32(off + 20, true),
			characteristics: dv.getUint32(off + 24, true),
		});
	}

	const impsPtr = x.pe_imports_out_ptr() >>> 0;
	const funcsPtr = x.pe_import_funcs_out_ptr() >>> 0;
	const imports = [];
	for (let i = 0; i < importCount; i++) {
		const off = impsPtr + i * 20;
		const nameOff = dv.getUint32(off, true);
		const nameLen = dv.getUint32(off + 4, true);
		const nameRva = dv.getUint32(off + 8, true);
		const funcStart = dv.getUint32(off + 12, true);
		const funcCount = dv.getUint32(off + 16, true);
		const dllName =
			nameOff === 0xffffffff ? `<rva:0x${nameRva.toString(16)}>` : readAscii(mem, bufPtr + nameOff, nameLen);
		const functions = [];
		for (let j = 0; j < funcCount; j++) {
			const foff = funcsPtr + (funcStart + j) * 12;
			const kind = dv.getUint32(foff, true);
			const val = dv.getUint32(foff + 4, true);
			const len = dv.getUint32(foff + 8, true);
			functions.push(kind === 1 ? `Ordinal#${val}` : readAscii(mem, bufPtr + val, len));
		}
		imports.push({ dllName, functions });
	}

	return {
		eLfanew: dv.getUint32(h + 0, true),
		machine,
		machineName: peMachineName(machine),
		numberOfSections: dv.getUint32(h + 8, true),
		timeDateStamp: dv.getUint32(h + 12, true),
		characteristics: dv.getUint32(h + 16, true),
		isDll: dv.getUint32(h + 20, true) !== 0,
		isExecutable: dv.getUint32(h + 24, true) !== 0,
		isPe32Plus: dv.getUint32(h + 28, true) !== 0,
		entryPointRva: dv.getUint32(h + 32, true),
		imageBase,
		sectionAlignment: dv.getUint32(h + 44, true),
		fileAlignment: dv.getUint32(h + 48, true),
		majorOsVersion: dv.getUint32(h + 52, true),
		minorOsVersion: dv.getUint32(h + 56, true),
		sizeOfImage: dv.getUint32(h + 60, true),
		sizeOfHeaders: dv.getUint32(h + 64, true),
		subsystem,
		subsystemName: peSubsystemName(subsystem),
		dllCharacteristics: dv.getUint32(h + 72, true),
		dataDirectories,
		sections,
		imports,
	};
}

function writeAscii(buf, off, str) {
	for (let i = 0; i < str.length; i++) buf[off + i] = str.charCodeAt(i);
}

function makePe32Fixture(dllCount = 3, funcsPerDll = 8) {
	const size = 0x4000;
	const b = new Uint8Array(size);
	const dv = new DataView(b.buffer);
	dv.setUint16(0, 0x5a4d, true);
	dv.setUint32(0x3c, 0x80, true);
	dv.setUint32(0x80, 0x00004550, true);
	dv.setUint16(0x84, 0x014c, true);
	dv.setUint16(0x86, 3, true);
	dv.setUint32(0x88, 0x62345678, true);
	dv.setUint16(0x94, 0xe0, true);
	dv.setUint16(0x96, 0x0102, true);
	const opt = 0x98;
	dv.setUint16(opt, 0x010b, true);
	dv.setUint32(opt + 16, 0x1040, true);
	dv.setUint32(opt + 28, 0x00400000, true);
	dv.setUint32(opt + 32, 0x1000, true);
	dv.setUint32(opt + 36, 0x200, true);
	dv.setUint16(opt + 40, 5, true);
	dv.setUint16(opt + 42, 1, true);
	dv.setUint32(opt + 56, 0x5000, true);
	dv.setUint32(opt + 60, 0x400, true);
	dv.setUint16(opt + 68, 2, true);
	dv.setUint16(opt + 70, 0x8140, true);
	dv.setUint32(opt + 92, 16, true);
	dv.setUint32(opt + 96 + 8, 0x2000, true);
	dv.setUint32(opt + 96 + 12, (dllCount + 1) * 20, true);

	const sec = opt + 0xe0;
	const secs = [
		['.text', 0x400, 0x1000, 0x400, 0x400, 0x60000020],
		['.rdata', 0x1800, 0x2000, 0x1800, 0x800, 0x40000040],
		['.data', 0x200, 0x4000, 0x200, 0x2000, 0xc0000040],
	];
	for (let i = 0; i < secs.length; i++) {
		const [name, vs, va, sr, pr, ch] = secs[i];
		const o = sec + i * 40;
		writeAscii(b, o, name);
		dv.setUint32(o + 8, vs, true);
		dv.setUint32(o + 12, va, true);
		dv.setUint32(o + 16, sr, true);
		dv.setUint32(o + 20, pr, true);
		dv.setUint32(o + 36, ch, true);
	}

	let cursor = 0x800 + (dllCount + 1) * 20;
	const baseRva = 0x2000;
	for (let d = 0; d < dllCount; d++) {
		const descOff = 0x800 + d * 20;
		const thunkOff = cursor;
		cursor += (funcsPerDll + 1) * 4;
		const nameOff = cursor;
		const dllName = `SYS${d}.dll`;
		writeAscii(b, nameOff, dllName);
		cursor += dllName.length + 1;

		dv.setUint32(descOff + 0, baseRva + (thunkOff - 0x800), true);
		dv.setUint32(descOff + 12, baseRva + (nameOff - 0x800), true);
		dv.setUint32(descOff + 16, baseRva + (thunkOff - 0x800), true);

		for (let f = 0; f < funcsPerDll; f++) {
			if (f % 4 === 3) {
				dv.setUint32(thunkOff + f * 4, 0x80000000 | (100 + d * 10 + f), true);
			} else {
				const hnOff = cursor;
				dv.setUint16(hnOff, f, true);
				const fn = `NtMockCall_${d}_${f}`;
				writeAscii(b, hnOff + 2, fn);
				cursor += fn.length + 3;
				dv.setUint32(thunkOff + f * 4, baseRva + (hnOff - 0x800), true);
			}
		}
	}
	return b;
}

function makePe64Fixture() {
	const b = new Uint8Array(0x1000);
	const dv = new DataView(b.buffer);
	dv.setUint16(0, 0x5a4d, true);
	dv.setUint32(0x3c, 0x80, true);
	dv.setUint32(0x80, 0x00004550, true);
	dv.setUint16(0x84, 0x8664, true);
	dv.setUint16(0x86, 1, true);
	dv.setUint16(0x94, 0xf0, true);
	dv.setUint16(0x96, 0x2022, true);
	const opt = 0x98;
	dv.setUint16(opt, 0x020b, true);
	dv.setUint32(opt + 16, 0x1080, true);
	dv.setBigUint64(opt + 24, 0x0000000180000000n, true);
	dv.setUint32(opt + 32, 0x1000, true);
	dv.setUint32(opt + 36, 0x200, true);
	dv.setUint16(opt + 40, 6, true);
	dv.setUint16(opt + 42, 1, true);
	dv.setUint32(opt + 56, 0x2000, true);
	dv.setUint32(opt + 60, 0x200, true);
	dv.setUint16(opt + 68, 3, true);
	dv.setUint32(opt + 108, 16, true);
	dv.setUint32(opt + 112 + 8, 0x1000, true);
	dv.setUint32(opt + 112 + 12, 40, true);
	const sec = opt + 0xf0;
	writeAscii(b, sec, '.rdata');
	dv.setUint32(sec + 8, 0x400, true);
	dv.setUint32(sec + 12, 0x1000, true);
	dv.setUint32(sec + 16, 0x400, true);
	dv.setUint32(sec + 20, 0x400, true);
	dv.setUint32(sec + 36, 0x40000040, true);
	dv.setUint32(0x400, 0x1040, true);
	dv.setUint32(0x40c, 0x1060, true);
	dv.setBigUint64(0x440, 0x8000000000000007n, true);
	dv.setBigUint64(0x448, 0x1080n, true);
	writeAscii(b, 0x460, 'NTDLL.dll');
	dv.setUint16(0x480, 0, true);
	writeAscii(b, 0x482, 'RtlInitUnicodeString');
	return b;
}

test('vibe-pe.wasm has zero imports and valid version', async () => {
	const { x, bytes } = await loadWasm();
	const mod = await WebAssembly.compile(bytes);
	assert.deepEqual(WebAssembly.Module.imports(mod), []);
	assert.equal(x.pe_get_version(), 1);
	const br = brotliCompressSync(bytes);
	console.log(`size: raw=${bytes.byteLength} bytes, brotli=${br.byteLength} bytes`);
});

test('PE32 parity matches src/nt/pe.ts field-for-field', async () => {
	const { x } = await loadWasm();
	const pe = makePe32Fixture(4, 10);
	const expected = tsParsePeImage(pe);
	const actual = wasmParse(x, pe);
	assert.deepEqual(actual, expected);
	for (const rva of [0, 0x1000, 0x13ff, 0x1400, 0x2000, 0x2500, 0x4000, 0x9999]) {
		const tsOff = tsRvaToFileOffset(rva, expected.sections);
		const wasmOff = x.pe_rva_to_file_offset(rva);
		assert.equal(wasmOff >= 0 ? wasmOff : null, tsOff);
	}
});

test('PE32+ DLL parity matches src/nt/pe.ts field-for-field', async () => {
	const { x } = await loadWasm();
	const pe = makePe64Fixture();
	const expected = tsParsePeImage(pe);
	const actual = wasmParse(x, pe);
	assert.deepEqual(actual, expected);
});

test('isPeBinary and error cases match src/nt/pe.ts', async () => {
	const { x } = await loadWasm();
	const cases = [
		new Uint8Array(0),
		new Uint8Array(16),
		new Uint8Array(128),
		makePe32Fixture(1, 2),
		makePe64Fixture(),
	];
	for (const buf of cases) {
		wasmLoad(x, buf);
		assert.equal(x.pe_is_binary() !== 0, tsIsPeBinary(buf));
	}
	const bad = new Uint8Array(128);
	wasmLoad(x, bad);
	assert.equal(x.pe_parse(), 0);
	assert.equal(x.pe_get_error_code(), 2);
});

test('PeWasmParser loader parity and default-OFF feature flag', async () => {
	assert.equal(PE_WASM_FLAG, 'vibebox.peWasm');
	assert.equal(isPeWasmEnabled(), false);
	const { bytes } = await loadWasm();
	const exports = await loadPeWasmFromBytes(bytes);
	const parser = new PeWasmParser(exports);
	const pe32 = makePe32Fixture(3, 6);
	assert.equal(parser.isPeBinary(pe32), true);
	assert.deepEqual(parser.parsePeImage(pe32), tsParsePeImage(pe32));
	const pe64 = makePe64Fixture();
	assert.deepEqual(parser.parsePeImage(pe64), tsParsePeImage(pe64));
});

test('benchmark: TS parsePeImage vs WASM pe_parse_batch', async () => {
	const { x } = await loadWasm();
	const pe = makePe32Fixture(4, 12);
	const iters = 20000;

	// Warmup
	for (let i = 0; i < 500; i++) tsParsePeImage(pe);
	wasmLoad(x, pe);
	x.pe_parse_batch(500);

	const t0 = performance.now();
	for (let i = 0; i < iters; i++) tsParsePeImage(pe);
	const tsNs = ((performance.now() - t0) * 1e6) / iters;

	const t1 = performance.now();
	const ok = x.pe_parse_batch(iters);
	const wasmNs = ((performance.now() - t1) * 1e6) / iters;
	assert.equal(ok, iters);

	console.log(
		`bench (${iters}x PE32 4 DLLs x 12 imports): ts=${tsNs.toFixed(1)} ns/call, wasm=${wasmNs.toFixed(1)} ns/call, speedup=${(tsNs / wasmNs).toFixed(2)}x`,
	);
});
