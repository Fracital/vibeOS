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

const neLoader = await import('./neLoader.ts');
const neWasm = await import('./neWasm.ts');

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-ne.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

function writeU16(buf, off, val) {
	buf[off] = val & 0xff;
	buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32(buf, off, val) {
	buf[off] = val & 0xff;
	buf[off + 1] = (val >>> 8) & 0xff;
	buf[off + 2] = (val >>> 16) & 0xff;
	buf[off + 3] = (val >>> 24) & 0xff;
}

function writeAscii(buf, off, str) {
	for (let i = 0; i < str.length; i++) {
		buf[off + i] = str.charCodeAt(i) & 0xff;
	}
}

function writeLenStr(buf, off, str) {
	buf[off] = str.length & 0xff;
	writeAscii(buf, off + 1, str);
	return off + 1 + str.length;
}

function buildSyntheticNe({
	isDll = false,
	alignShift = 4,
	segCount = 3,
	relocsPerSeg = 6,
	entryBundles = 4,
	resGroupCount = 2,
	resEntriesPerGroup = 3,
	includeNonResNames = true,
	includeBssSeg = true,
} = {}) {
	const align = 1 << alignShift;
	const alignUp = (n) => (n + align - 1) & ~(align - 1);

	const buf = new Uint8Array(512 * 1024);
	// MZ header
	buf[0] = 0x4d;
	buf[1] = 0x5a;
	const neOff = 0x80;
	writeU32(buf, 0x3c, neOff);

	// NE header
	buf[neOff] = 0x4e;
	buf[neOff + 1] = 0x45;
	buf[neOff + 0x02] = 5;
	buf[neOff + 0x03] = 31;
	writeU32(buf, neOff + 0x08, 0x12345678);
	buf[neOff + 0x0c] = 0x02;
	buf[neOff + 0x0d] = isDll ? 0x83 : 0x03;
	writeU16(buf, neOff + 0x0e, 2); // autoDataSegment
	writeU16(buf, neOff + 0x10, 4096); // initialHeapSize
	writeU16(buf, neOff + 0x12, 8192); // initialStackSize
	writeU16(buf, neOff + 0x14, 0x0010); // initialIp
	writeU16(buf, neOff + 0x16, 1); // initialCs
	writeU16(buf, neOff + 0x18, 0x2000); // initialSp
	writeU16(buf, neOff + 0x1a, 2); // initialSs
	const totalSegs = segCount + (includeBssSeg ? 1 : 0);
	writeU16(buf, neOff + 0x1c, totalSegs);
	const modNames = ['kernel', 'User', 'GDI', 'SOUND'];
	writeU16(buf, neOff + 0x1e, modNames.length);
	writeU16(buf, neOff + 0x30, 5); // movableEntryCount
	writeU16(buf, neOff + 0x32, alignShift);
	writeU16(buf, neOff + 0x34, 1);
	buf[neOff + 0x36] = 2; // WINDOWS
	buf[neOff + 0x37] = 0x08;
	buf[neOff + 0x3e] = 10; // minor
	buf[neOff + 0x3f] = 3; // major

	let cur = neOff + 0x40;
	const segTableOff = cur - neOff;
	writeU16(buf, neOff + 0x22, segTableOff);
	cur += totalSegs * 8;

	// Resource table
	const resTableOff = cur - neOff;
	writeU16(buf, neOff + 0x24, resTableOff);
	const resTableAbs = cur;
	const rscShift = 4;
	writeU16(buf, cur, rscShift);
	cur += 2;
	const resHeaderPositions = [];
	const resStringTypeRelPos = 2 + resGroupCount * (8 + resEntriesPerGroup * 12) + 2;
	for (let g = 0; g < resGroupCount; g++) {
		const isStrType = g === resGroupCount - 1 && resGroupCount > 1;
		writeU16(buf, cur, isStrType ? resStringTypeRelPos : 0x8000 | (g === 0 ? 6 : 10 + g));
		writeU16(buf, cur + 2, resEntriesPerGroup);
		writeU32(buf, cur + 4, 0);
		cur += 8;
		for (let e = 0; e < resEntriesPerGroup; e++) {
			resHeaderPositions.push({ pos: cur, g, e });
			cur += 12;
		}
	}
	writeU16(buf, cur, 0); // terminator
	cur += 2;
	const typeNameOff = cur - resTableAbs;
	assert.equal(typeNameOff, resStringTypeRelPos);
	cur = writeLenStr(buf, cur, 'CUSTOMRES');
	const itemNameOff = cur - resTableAbs;
	cur = writeLenStr(buf, cur, 'MYITEM');

	// Resident name table
	const resNameOff = cur - neOff;
	writeU16(buf, neOff + 0x26, resNameOff);
	cur = writeLenStr(buf, cur, isDll ? 'TESTDLL' : 'TESTAPP');
	writeU16(buf, cur, 0);
	cur += 2;
	for (let i = 1; i <= 6; i++) {
		cur = writeLenStr(buf, cur, `EXPORT_${i}`);
		writeU16(buf, cur, i);
		cur += 2;
	}
	buf[cur++] = 0;

	// Module reference table
	const modRefOff = cur - neOff;
	writeU16(buf, neOff + 0x28, modRefOff);
	const modRefAbs = cur;
	cur += modNames.length * 2;

	// Imported names table
	const impNamesOff = cur - neOff;
	writeU16(buf, neOff + 0x2a, impNamesOff);
	const impNamesAbs = cur;
	buf[cur++] = 0;
	for (let i = 0; i < modNames.length; i++) {
		writeU16(buf, modRefAbs + i * 2, cur - impNamesAbs);
		cur = writeLenStr(buf, cur, modNames[i]);
	}
	const procNameOffsets = [];
	for (let i = 0; i < 4; i++) {
		procNameOffsets.push(cur - impNamesAbs);
		cur = writeLenStr(buf, cur, `ImportedProc${i}`);
	}

	// Entry table
	const entryOff = cur - neOff;
	writeU16(buf, neOff + 0x04, entryOff);
	const entryStart = cur;
	for (let b = 0; b < entryBundles; b++) {
		const mode = b % 4;
		if (mode === 0) {
			// skipped
			buf[cur++] = 2;
			buf[cur++] = 0x00;
		} else if (mode === 1) {
			// fixed
			buf[cur++] = 3;
			buf[cur++] = 1;
			for (let k = 0; k < 3; k++) {
				buf[cur++] = 0x03;
				writeU16(buf, cur, 0x100 + b * 16 + k * 4);
				cur += 2;
			}
		} else if (mode === 2) {
			// movable
			buf[cur++] = 2;
			buf[cur++] = 0xff;
			for (let k = 0; k < 2; k++) {
				buf[cur++] = 0x03;
				buf[cur++] = 0xcd;
				buf[cur++] = 0x3f;
				buf[cur++] = 1;
				writeU16(buf, cur, 0x200 + b * 16 + k * 8);
				cur += 2;
			}
		} else {
			// constant
			buf[cur++] = 2;
			buf[cur++] = 0xfe;
			for (let k = 0; k < 2; k++) {
				buf[cur++] = 0x01;
				writeU16(buf, cur, 0x300 + k);
				cur += 2;
			}
		}
	}
	buf[cur++] = 0;
	buf[cur++] = 0;
	writeU16(buf, neOff + 0x06, cur - entryStart);

	// Non-resident name table
	if (includeNonResNames) {
		const nonResStart = cur;
		writeU32(buf, neOff + 0x2c, nonResStart);
		cur = writeLenStr(buf, cur, 'Synthetic Win16 NE Test Image');
		writeU16(buf, cur, 0);
		cur += 2;
		cur = writeLenStr(buf, cur, 'NONRES_EXPORT_1');
		writeU16(buf, cur, 100);
		cur += 2;
		buf[cur++] = 0;
		writeU16(buf, neOff + 0x20, cur - nonResStart);
	}

	// Segment payloads + relocations
	cur = alignUp(cur);
	for (let s = 0; s < totalSegs; s++) {
		const segEntryPos = neOff + segTableOff + s * 8;
		if (includeBssSeg && s === totalSegs - 1) {
			// BSS segment (sectorOffset = 0, rawMinAlloc = 0 -> 65536)
			writeU16(buf, segEntryPos, 0);
			writeU16(buf, segEntryPos + 2, 0);
			writeU16(buf, segEntryPos + 4, neLoader.NeSegmentFlag.DATA);
			writeU16(buf, segEntryPos + 6, 0);
			continue;
		}
		const segLen = 64 + s * 16;
		const sectorOffset = cur >>> alignShift;
		const flags =
			(s % 2 === 1 ? neLoader.NeSegmentFlag.DATA : 0) |
			(relocsPerSeg > 0 ? neLoader.NeSegmentFlag.RELOCINFO : 0);
		writeU16(buf, segEntryPos, sectorOffset);
		writeU16(buf, segEntryPos + 2, segLen);
		writeU16(buf, segEntryPos + 4, flags);
		writeU16(buf, segEntryPos + 6, segLen + 32);

		for (let i = 0; i < segLen; i++) {
			buf[cur + i] = (s * 37 + i * 13) & 0xff;
		}
		cur += segLen;

		if (relocsPerSeg > 0) {
			writeU16(buf, cur, relocsPerSeg);
			cur += 2;
			for (let r = 0; r < relocsPerSeg; r++) {
				const targetType = r % 4;
				const additive = (r & 4) !== 0 ? 4 : 0;
				const srcTypes = [0, 2, 3, 5, 13];
				buf[cur] = srcTypes[r % srcTypes.length];
				buf[cur + 1] = targetType | additive;
				writeU16(buf, cur + 2, (r * 4) % Math.max(4, segLen - 4));
				if (targetType === 0) {
					writeU16(buf, cur + 4, (r % segCount) + 1);
					writeU16(buf, cur + 6, 0x0040 + r);
				} else if (targetType === 1) {
					writeU16(buf, cur + 4, (r % modNames.length) + 1);
					writeU16(buf, cur + 6, 10 + r);
				} else if (targetType === 2) {
					writeU16(buf, cur + 4, (r % modNames.length) + 1);
					writeU16(buf, cur + 6, procNameOffsets[r % procNameOffsets.length]);
				} else {
					writeU16(buf, cur + 4, 1 + (r % 6));
					writeU16(buf, cur + 6, 0);
				}
				cur += 8;
			}
		}
		cur = alignUp(cur);
	}

	// Resource payloads
	for (const item of resHeaderPositions) {
		cur = alignUp(cur);
		const rLen = 32;
		writeU16(buf, item.pos, cur >>> rscShift);
		writeU16(buf, item.pos + 2, rLen >>> rscShift);
		writeU16(buf, item.pos + 4, 0x0010);
		writeU16(buf, item.pos + 6, item.e === resEntriesPerGroup - 1 ? itemNameOff : 0x8000 | (item.e + 1));
		writeU32(buf, item.pos + 8, 0);
		for (let i = 0; i < rLen; i++) {
			buf[cur + i] = (item.g * 53 + item.e * 17 + i) & 0xff;
		}
		cur += rLen;
	}

	return buf.slice(0, cur);
}

test('vibe-ne.wasm has zero external imports', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
});

test('default-ON and localStorage opt-out flag behavior', async () => {
	neWasm.resetNeWasmForTest();
	assert.equal(neWasm.isNeWasmEnabled(), true);

	const prevStorage = globalThis.localStorage;
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	try {
		assert.equal(neWasm.isNeWasmEnabled(), true);
		store.set(neWasm.NE_WASM_FLAG, '0');
		assert.equal(neWasm.isNeWasmEnabled(), false);
		store.set(neWasm.NE_WASM_FLAG, '1');
		assert.equal(neWasm.isNeWasmEnabled(), true);
	} finally {
		globalThis.localStorage = prevStorage;
		neWasm.resetNeWasmForTest();
	}
});

test('exact parity: isNeBinary, parseNeImage, and all error cases', async () => {
	neWasm.resetNeWasmForTest();
	await neWasm.initNeWasmFromBytes(wasmBytes);

	const validCases = [
		buildSyntheticNe({ isDll: false, alignShift: 4, segCount: 3, relocsPerSeg: 8 }),
		buildSyntheticNe({ isDll: true, alignShift: 9, segCount: 2, relocsPerSeg: 12, includeNonResNames: false }),
		buildSyntheticNe({ isDll: false, alignShift: 4, segCount: 1, relocsPerSeg: 0, resGroupCount: 0, includeBssSeg: false }),
		buildSyntheticNe({ isDll: true, alignShift: 4, segCount: 8, relocsPerSeg: 64, entryBundles: 20, resGroupCount: 4, resEntriesPerGroup: 5 }),
	];

	for (let i = 0; i < validCases.length; i++) {
		const imgBytes = validCases[i];
		neWasm.setNeWasmEnabled(false);
		assert.equal(neLoader.isNeBinary(imgBytes), true);
		const expected = neLoader.parseNeImageTs(imgBytes);

		neWasm.setNeWasmEnabled(true);
		assert.equal(neLoader.isNeBinary(imgBytes), true);
		const actual = neLoader.parseNeImage(imgBytes);
		assert.deepEqual(actual, expected, `parity mismatch on valid case ${i}`);
	}

	// Error cases
	const errCases = [
		new Uint8Array(10), // too small
		new Uint8Array(128), // bad MZ
		(() => {
			const b = new Uint8Array(128);
			b[0] = 0x4d;
			b[1] = 0x5a;
			writeU32(b, 0x3c, 0x20); // e_lfanew < 0x40
			return b;
		})(),
		(() => {
			const b = new Uint8Array(128);
			b[0] = 0x4d;
			b[1] = 0x5a;
			writeU32(b, 0x3c, 0x40);
			b[0x40] = 0x50;
			b[0x41] = 0x45; // PE instead of NE
			return b;
		})(),
		(() => {
			const b = new Uint8Array(128);
			b[0] = 0x4d;
			b[1] = 0x5a;
			writeU32(b, 0x3c, 0x40);
			b[0x40] = 0x4e;
			b[0x41] = 0x45;
			writeU16(b, 0x40 + 0x1c, 5); // 5 segments
			writeU16(b, 0x40 + 0x22, 0x3c); // truncated table
			return b;
		})(),
	];

	for (let i = 0; i < errCases.length; i++) {
		const bad = errCases[i];
		neWasm.setNeWasmEnabled(false);
		const tsIsNe = neLoader.isNeBinary(bad);
		let tsErr = null;
		try {
			neLoader.parseNeImageTs(bad);
		} catch (e) {
			tsErr = e.message;
		}

		neWasm.setNeWasmEnabled(true);
		const wasmIsNe = neLoader.isNeBinary(bad);
		let wasmErr = null;
		try {
			neLoader.parseNeImage(bad);
		} catch (e) {
			wasmErr = e.message;
		}
		assert.equal(wasmIsNe, tsIsNe, `isNeBinary mismatch on error case ${i}`);
		assert.equal(wasmErr, tsErr, `error message mismatch on error case ${i}`);
	}
});

test('exact parity: wasmPatchNeRelocation across all source types and chains', async () => {
	neWasm.resetNeWasmForTest();
	await neWasm.initNeWasmFromBytes(wasmBytes);

	// Chain: 0 -> 12 -> 24 -> 0xffff
	const mem = new Uint8Array(40);
	writeU16(mem, 0, 12);
	writeU16(mem, 12, 24);
	writeU16(mem, 24, 0xffff);

	const ok = neWasm.wasmPatchNeRelocation(mem, 0, neLoader.NeRelocSourceType.POINTER32, false, 0x100f, 0xabcd);
	assert.equal(ok, true);
	const dv = new DataView(mem.buffer);
	for (const off of [0, 12, 24]) {
		assert.equal(dv.getUint16(off, true), 0xabcd);
		assert.equal(dv.getUint16(off + 2, true), 0x100f);
	}

	// Cycle guard: 4 -> 8 -> 4
	const cyc = new Uint8Array(16);
	writeU16(cyc, 4, 8);
	writeU16(cyc, 8, 4);
	neWasm.wasmPatchNeRelocation(cyc, 4, neLoader.NeRelocSourceType.OFFSET16, false, 0, 0x55aa);
	const cdv = new DataView(cyc.buffer);
	assert.equal(cdv.getUint16(4, true), 0x55aa);
	assert.equal(cdv.getUint16(8, true), 0x55aa);
});

test('microbenchmark: vibe-ne.wasm vs TS parseNeImage', async () => {
	neWasm.resetNeWasmForTest();
	const ex = await neWasm.initNeWasmFromBytes(wasmBytes);
	const heavy = buildSyntheticNe({
		isDll: true,
		alignShift: 4,
		segCount: 16,
		relocsPerSeg: 128,
		entryBundles: 80,
		resGroupCount: 6,
		resEntriesPerGroup: 10,
	});

	// Warmup
	for (let i = 0; i < 20; i++) {
		neLoader.parseNeImageTs(heavy);
		neLoader.parseNeImage(heavy);
	}

	const iters = 300;

	const t0 = performance.now();
	let tsSum = 0;
	for (let i = 0; i < iters; i++) {
		const img = neLoader.parseNeImageTs(heavy);
		tsSum += img.segments.length + img.entries.length;
	}
	const tsMs = performance.now() - t0;

	const t1 = performance.now();
	let wasmWrapSum = 0;
	for (let i = 0; i < iters; i++) {
		const img = neLoader.parseNeImage(heavy);
		wasmWrapSum += img.segments.length + img.entries.length;
	}
	const wasmWrapMs = performance.now() - t1;

	// Raw WASM parse kernel (binary already staged in linear memory)
	const bufPtr = ex.ne_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, bufPtr, heavy.byteLength).set(heavy);
	const t2 = performance.now();
	let rawOk = 0;
	for (let i = 0; i < iters; i++) {
		rawOk += ex.ne_parse_image(heavy.byteLength >>> 0) === 0 ? 1 : 0;
	}
	const wasmRawMs = performance.now() - t2;

	assert.equal(wasmWrapSum, tsSum);
	assert.equal(rawOk, iters);
	console.log(
		`[vibe-ne.wasm bench] iters=${iters} bytes=${heavy.byteLength}: TS=${tsMs.toFixed(2)}ms | WASM(full)=${wasmWrapMs.toFixed(2)}ms (${(tsMs / wasmWrapMs).toFixed(2)}x) | WASM(core)=${wasmRawMs.toFixed(2)}ms (${(tsMs / wasmRawMs).toFixed(2)}x)`,
	);
});
