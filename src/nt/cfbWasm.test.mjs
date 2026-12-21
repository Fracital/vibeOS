import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const msiexec = await import('./msiexec.ts');
const cfbWasm = await import('./cfbWasm.ts');

const wasmPath = fileURLToPath(new URL('../../public/vibedos-wasm/vibe-cfb.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

function writeU16(buf, off, v) {
	buf[off] = v & 0xff;
	buf[off + 1] = (v >>> 8) & 0xff;
}

function writeU32(buf, off, v) {
	buf[off] = v & 0xff;
	buf[off + 1] = (v >>> 8) & 0xff;
	buf[off + 2] = (v >>> 16) & 0xff;
	buf[off + 3] = (v >>> 24) & 0xff;
}

function writeDirName(buf, base, name) {
	for (let i = 0; i < name.length; i++) {
		writeU16(buf, base + i * 2, name.charCodeAt(i));
	}
	writeU16(buf, base + 64, (name.length + 1) * 2);
}

function buildMiniFatAndV4Cfb({ majorVersion = 3 } = {}) {
	const sectorShift = majorVersion >= 4 ? 12 : 9;
	const sectorSize = 1 << sectorShift;
	const miniSectorSize = 64;
	const ENDOFCHAIN = 0xfffffffe;
	const FREESECT = 0xffffffff;
	const FATSECT = 0xfffffffd;

	// Layout:
	// header: 0..sectorSize
	// sector 0: directory (Root, FatStream, MiniStream1, MiniStream2, MsiEncodedStream)
	// sector 1..2: FatStream (sectorSize + 137 bytes)
	// sector 3: Root mini-stream (4 mini-sectors = 256 bytes)
	// sector 4: MiniFAT
	// sector 5: FAT
	const totalSectors = 6;
	const buf = new Uint8Array((totalSectors + 1) * sectorSize);
	buf.set(msiexec.CFB_SIGNATURE, 0);
	writeU16(buf, 24, majorVersion >= 4 ? 0x003e : 0x003e);
	writeU16(buf, 26, majorVersion);
	writeU16(buf, 28, 0xfffe);
	writeU16(buf, 30, sectorShift);
	writeU16(buf, 32, 6); // miniSectorSize = 64
	writeU32(buf, 44, 1); // fatSectorCount
	writeU32(buf, 48, 0); // firstDirSector
	writeU32(buf, 56, 256); // miniStreamCutoff
	writeU32(buf, 60, 4); // firstMiniFatSector
	writeU32(buf, 64, 1); // miniFatSectorCount
	writeU32(buf, 68, ENDOFCHAIN);
	writeU32(buf, 72, 0);
	for (let i = 0; i < 109; i++) {
		writeU32(buf, 76 + i * 4, FREESECT);
	}
	writeU32(buf, 76, 5); // FAT at sector 5

	const dir = sectorSize;
	// Entry 0: Root
	writeDirName(buf, dir, 'Root Entry');
	buf[dir + 66] = 5;
	writeU32(buf, dir + 116, 3);
	writeU32(buf, dir + 120, 4 * miniSectorSize);

	// Entry 1: FatStream
	const fatStreamSize = sectorSize + 137;
	writeDirName(buf, dir + 128, 'FatStream');
	buf[dir + 128 + 66] = 2;
	writeU32(buf, dir + 128 + 116, 1);
	writeU32(buf, dir + 128 + 120, fatStreamSize);

	// Entry 2: MiniStreamA (95 bytes across mini-sectors 0 -> 2)
	writeDirName(buf, dir + 256, 'MiniStreamA');
	buf[dir + 256 + 66] = 2;
	writeU32(buf, dir + 256 + 116, 0);
	writeU32(buf, dir + 256 + 120, 95);

	// Entry 3: MSI encoded stream name (48 bytes in mini-sector 1)
	const msiName = msiexec.encodeMsiStreamName('Property', true);
	writeDirName(buf, dir + 384, msiName);
	buf[dir + 384 + 66] = 2;
	writeU32(buf, dir + 384 + 116, 1);
	writeU32(buf, dir + 384 + 120, 48);

	// Payloads
	for (let i = 0; i < fatStreamSize; i++) {
		buf[2 * sectorSize + i] = (i * 19 + 7) & 0xff;
	}
	const miniOff = 4 * sectorSize;
	for (let i = 0; i < 64; i++) {
		buf[miniOff + i] = (0x10 + i) & 0xff; // mini-sector 0
		buf[miniOff + 64 + i] = (0x50 + i) & 0xff; // mini-sector 1
		buf[miniOff + 128 + i] = (0x90 + i) & 0xff; // mini-sector 2
	}

	// MiniFAT at sector 4: 0 -> 2 -> EOF, 1 -> EOF
	const mfOff = 5 * sectorSize;
	writeU32(buf, mfOff + 0, 2);
	writeU32(buf, mfOff + 4, ENDOFCHAIN);
	writeU32(buf, mfOff + 8, ENDOFCHAIN);

	// FAT at sector 5: 0=EOF, 1=2, 2=EOF, 3=EOF, 4=EOF, 5=FATSECT
	const fatOff = 6 * sectorSize;
	writeU32(buf, fatOff + 0, ENDOFCHAIN);
	writeU32(buf, fatOff + 4, 2);
	writeU32(buf, fatOff + 8, ENDOFCHAIN);
	writeU32(buf, fatOff + 12, ENDOFCHAIN);
	writeU32(buf, fatOff + 16, ENDOFCHAIN);
	writeU32(buf, fatOff + 20, FATSECT);

	return buf;
}

test('vibe-cfb.wasm has zero external imports', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
});

test('default-ON and localStorage opt-out flag behavior', () => {
	cfbWasm.resetCfbWasmForTest();
	assert.equal(cfbWasm.isCfbWasmEnabled(), true);

	const prevStorage = globalThis.localStorage;
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	try {
		assert.equal(cfbWasm.isCfbWasmEnabled(), true);
		store.set(cfbWasm.CFB_WASM_FLAG, '0');
		assert.equal(cfbWasm.isCfbWasmEnabled(), false);
		store.set(cfbWasm.CFB_WASM_FLAG, '1');
		assert.equal(cfbWasm.isCfbWasmEnabled(), true);
	} finally {
		globalThis.localStorage = prevStorage;
		cfbWasm.resetCfbWasmForTest();
	}
});

test('exact byte-for-byte parity: v3 synthetic CFB, v3 MiniFAT, v4 4KiB sectors, MSI encoded names, and errors', async () => {
	cfbWasm.resetCfbWasmForTest();
	await cfbWasm.initCfbWasmFromBytes(wasmBytes);

	const synthStreams = {};
	for (let i = 0; i < 12; i++) {
		const data = new Uint8Array(123 + i * 317);
		for (let j = 0; j < data.length; j++) data[j] = (i * 41 + j * 13) & 0xff;
		const key = i % 3 === 0 ? msiexec.encodeMsiStreamName(`Table${i}`, true) : `Stream_${i}`;
		synthStreams[key] = data;
	}

	const validCases = [
		msiexec.buildSyntheticCfb(synthStreams),
		buildMiniFatAndV4Cfb({ majorVersion: 3 }),
		buildMiniFatAndV4Cfb({ majorVersion: 4 }),
	];

	for (let i = 0; i < validCases.length; i++) {
		const buf = validCases[i];
		cfbWasm.setCfbWasmEnabled(false);
		const expected = msiexec.parseCfbTs(buf);

		cfbWasm.setCfbWasmEnabled(true);
		const actual = msiexec.parseCfb(buf);
		assert.deepEqual(actual.header, expected.header, `header mismatch case ${i}`);
		assert.deepEqual(actual.entries, expected.entries, `entries mismatch case ${i}`);
		assert.equal(actual.streams.size, expected.streams.size, `streams size mismatch case ${i}`);
		for (const [k, v] of expected.streams) {
			assert.deepEqual(actual.streams.get(k), v, `stream ${k} mismatch case ${i}`);
		}
	}

	// Error parity
	const badByteOrder = new Uint8Array(512);
	badByteOrder.set(msiexec.CFB_SIGNATURE, 0);
	writeU16(badByteOrder, 28, 0x1234);
	const errCases = [new Uint8Array(100), new Uint8Array(512), badByteOrder];

	for (let i = 0; i < errCases.length; i++) {
		let tsErr = null;
		try {
			msiexec.parseCfbTs(errCases[i]);
		} catch (e) {
			tsErr = e.message;
		}
		let wasmErr = null;
		try {
			msiexec.parseCfb(errCases[i]);
		} catch (e) {
			wasmErr = e.message;
		}
		assert.equal(wasmErr, tsErr, `error mismatch case ${i}`);
	}
});

test('microbenchmark: vibe-cfb.wasm vs TS parseCfb', async () => {
	cfbWasm.resetCfbWasmForTest();
	const ex = await cfbWasm.initCfbWasmFromBytes(wasmBytes);

	const streams = {};
	for (let i = 0; i < 48; i++) {
		const d = new Uint8Array(2048 + (i % 7) * 513);
		for (let j = 0; j < d.length; j++) d[j] = (i * 29 + j) & 0xff;
		streams[`Stream_${i}`] = d;
	}
	const heavy = msiexec.buildSyntheticCfb(streams);

	for (let i = 0; i < 10; i++) {
		msiexec.parseCfbTs(heavy);
		msiexec.parseCfb(heavy);
	}

	const iters = 200;
	const t0 = performance.now();
	let tsCount = 0;
	for (let i = 0; i < iters; i++) {
		tsCount += msiexec.parseCfbTs(heavy).streams.size;
	}
	const tsMs = performance.now() - t0;

	const t1 = performance.now();
	let wasmCount = 0;
	for (let i = 0; i < iters; i++) {
		wasmCount += msiexec.parseCfb(heavy).streams.size;
	}
	const wasmMs = performance.now() - t1;

	const bufPtr = ex.cfb_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, bufPtr, heavy.byteLength).set(heavy);
	const t2 = performance.now();
	let rawOk = 0;
	for (let i = 0; i < iters; i++) {
		rawOk += ex.cfb_parse(heavy.byteLength >>> 0) === 0 ? 1 : 0;
	}
	const rawMs = performance.now() - t2;

	assert.equal(wasmCount, tsCount);
	assert.equal(rawOk, iters);
	console.log(
		`[vibe-cfb.wasm bench] iters=${iters} bytes=${heavy.byteLength}: TS=${tsMs.toFixed(2)}ms | WASM(full)=${wasmMs.toFixed(2)}ms (${(tsMs / wasmMs).toFixed(2)}x) | WASM(core)=${rawMs.toFixed(2)}ms (${(tsMs / rawMs).toFixed(2)}x)`,
	);
});
