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

const icoWasm = await import('./icoWasm.ts');
const resources = await import('./resources.ts');
const peIcon = await import('./peIconExtractor.ts');

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-ico.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

function makePalette(count, entrySize = 4) {
	const out = new Uint8Array(count * entrySize);
	for (let i = 0; i < count; i++) {
		const off = i * entrySize;
		out[off + 0] = (i * 53 + 17) & 0xff; // B
		out[off + 1] = (i * 97 + 31) & 0xff; // G
		out[off + 2] = (i * 29 + 73) & 0xff; // R
		if (entrySize === 4) out[off + 3] = 0;
	}
	return out;
}

function makeAndMask(width, height, seed = 1) {
	const stride = Math.floor((width + 31) / 32) * 4;
	const mask = new Uint8Array(stride * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const transparent = ((x * 7 + y * 13 + seed) % 5) === 0;
			if (transparent) {
				mask[y * stride + (x >>> 3)] |= 1 << (7 - (x & 7));
			}
		}
	}
	return mask;
}

function buildDibIcon({
	width,
	height,
	bitCount,
	topDown = false,
	compression = 0,
	clrUsed = 0,
	bitfields = null,
	alphaMode = 'zero', // 'zero' | 'explicit' | 'all255'
	includeAndMask = true,
	headerSize = 40,
}) {
	const isCore = headerSize === 12;
	const paletteEntrySize = isCore ? 3 : 4;
	const paletteCount =
		bitCount <= 8
			? clrUsed > 0
				? Math.min(clrUsed, 256)
				: 1 << bitCount
			: clrUsed > 0
				? Math.min(clrUsed, 256)
				: 0;
	const extraMasks = !isCore && headerSize === 40 && compression === 3 ? 12 : 0;
	const xorStride = Math.floor((width * bitCount + 31) / 32) * 4;
	const xorBytes = new Uint8Array(xorStride * height);

	for (let y = 0; y < height; y++) {
		const row = y * xorStride;
		for (let x = 0; x < width; x++) {
			const idx = (x * 3 + y * 5 + 1) & 0xff;
			if (bitCount === 1) {
				if ((idx & 1) !== 0) {
					xorBytes[row + (x >>> 3)] |= 1 << (7 - (x & 7));
				}
			} else if (bitCount === 4) {
				const nib = idx & 0x0f;
				if ((x & 1) === 0) {
					xorBytes[row + (x >>> 1)] |= nib << 4;
				} else {
					xorBytes[row + (x >>> 1)] |= nib;
				}
			} else if (bitCount === 8) {
				xorBytes[row + x] = paletteCount > 0 ? idx % paletteCount : idx;
			} else if (bitCount === 16) {
				const r5 = (x * 7) & 0x1f;
				const g6 = (y * 11) & 0x3f;
				const b5 = ((x + y) * 5) & 0x1f;
				const v =
					compression === 3
						? (r5 << 11) | (g6 << 5) | b5
						: (r5 << 10) | ((g6 >>> 1) << 5) | b5;
				xorBytes[row + x * 2] = v & 0xff;
				xorBytes[row + x * 2 + 1] = (v >>> 8) & 0xff;
			} else if (bitCount === 24) {
				xorBytes[row + x * 3 + 0] = (x * 19 + 5) & 0xff; // B
				xorBytes[row + x * 3 + 1] = (y * 23 + 11) & 0xff; // G
				xorBytes[row + x * 3 + 2] = ((x + y) * 17 + 3) & 0xff; // R
			} else if (bitCount === 32) {
				xorBytes[row + x * 4 + 0] = (x * 13 + 9) & 0xff; // B
				xorBytes[row + x * 4 + 1] = (y * 29 + 4) & 0xff; // G
				xorBytes[row + x * 4 + 2] = ((x * 3 + y * 7) * 11) & 0xff; // R
				if (alphaMode === 'explicit') {
					xorBytes[row + x * 4 + 3] = ((x + y) % 4 === 0) ? 0x00 : ((x * 37 + 0x40) & 0xff);
				} else if (alphaMode === 'all255') {
					xorBytes[row + x * 4 + 3] = 255;
				} else {
					xorBytes[row + x * 4 + 3] = 0;
				}
			}
		}
	}

	const palette = makePalette(paletteCount, paletteEntrySize);
	const andMask = includeAndMask ? makeAndMask(width, height, bitCount) : new Uint8Array(0);
	const total = headerSize + extraMasks + palette.byteLength + xorBytes.byteLength + andMask.byteLength;
	const buf = new Uint8Array(total);
	const dv = new DataView(buf.buffer);

	dv.setUint32(0, headerSize, true);
	if (isCore) {
		dv.setUint16(4, width, true);
		dv.setUint16(6, height * 2, true);
		dv.setUint16(8, 1, true);
		dv.setUint16(10, bitCount, true);
	} else {
		dv.setInt32(4, width, true);
		dv.setInt32(8, topDown ? -(height * 2) : height * 2, true);
		dv.setUint16(12, 1, true);
		dv.setUint16(14, bitCount, true);
		dv.setUint32(16, compression, true);
		dv.setUint32(32, clrUsed, true);
		if (compression === 3 && bitfields) {
			const maskOff = headerSize === 40 ? 40 : 40;
			dv.setUint32(maskOff, bitfields[0], true);
			dv.setUint32(maskOff + 4, bitfields[1], true);
			dv.setUint32(maskOff + 8, bitfields[2], true);
		}
	}

	let off = headerSize + extraMasks;
	buf.set(palette, off);
	off += palette.byteLength;
	buf.set(xorBytes, off);
	off += xorBytes.byteLength;
	buf.set(andMask, off);
	return buf;
}

function makeTestPng(width, height) {
	const bytes = new Uint8Array(45);
	const dv = new DataView(bytes.buffer);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	dv.setUint32(8, 13, false);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12);
	dv.setUint32(16, width, false);
	dv.setUint32(20, height, false);
	bytes[24] = 8;
	bytes[25] = 6;
	dv.setUint32(33, 0, false);
	bytes.set([0x49, 0x45, 0x4e, 0x44], 37);
	return bytes;
}

function wrapCursor(hotspotX, hotspotY, payload) {
	const cur = new Uint8Array(4 + payload.byteLength);
	const dv = new DataView(cur.buffer);
	dv.setUint16(0, hotspotX, true);
	dv.setUint16(2, hotspotY, true);
	cur.set(payload, 4);
	return cur;
}

function buildRle8Icon() {
	// 4x2 8bpp BI_RLE8 icon + 2-row AND mask
	const palette = makePalette(4, 4);
	const rle = new Uint8Array([
		2, 1, // 2 pixels of index 1
		2, 2, // 2 pixels of index 2
		0, 0, // EOL
		0, 3, 3, 2, 1, 0, // 3 literal pixels (3, 2, 1) + pad byte
		1, 0, // 1 pixel of index 0
		0, 1, // EOB
	]);
	const andMask = makeAndMask(4, 2, 9);
	const buf = new Uint8Array(40 + palette.byteLength + rle.byteLength + andMask.byteLength);
	const dv = new DataView(buf.buffer);
	dv.setUint32(0, 40, true);
	dv.setInt32(4, 4, true);
	dv.setInt32(8, 4, true); // 2 * 2
	dv.setUint16(12, 1, true);
	dv.setUint16(14, 8, true);
	dv.setUint32(16, 1, true); // BI_RLE8
	dv.setUint32(32, 4, true); // clrUsed = 4
	buf.set(palette, 40);
	buf.set(rle, 40 + palette.byteLength);
	buf.set(andMask, 40 + palette.byteLength + rle.byteLength);
	return buf;
}

function buildRle4Icon() {
	// 4x2 4bpp BI_RLE4 icon + 2-row AND mask
	const palette = makePalette(16, 4);
	const rle = new Uint8Array([
		4, 0x12, // 4 pixels alternating 1, 2, 1, 2
		0, 0, // EOL
		0, 4, 0x34, 0x56, // 4 literal nibbles: 3, 4, 5, 6 (2 bytes, even so no pad)
		0, 1, // EOB
	]);
	const andMask = makeAndMask(4, 2, 4);
	const buf = new Uint8Array(40 + palette.byteLength + rle.byteLength + andMask.byteLength);
	const dv = new DataView(buf.buffer);
	dv.setUint32(0, 40, true);
	dv.setInt32(4, 4, true);
	dv.setInt32(8, 4, true); // 2 * 2
	dv.setUint16(12, 1, true);
	dv.setUint16(14, 4, true);
	dv.setUint32(16, 2, true); // BI_RLE4
	buf.set(palette, 40);
	buf.set(rle, 40 + palette.byteLength);
	buf.set(andMask, 40 + palette.byteLength + rle.byteLength);
	return buf;
}

function runWithTsAndWasm(fn) {
	icoWasm.resetIcoWasmForTest();
	const tsResult = fn();
	return icoWasm.initIcoWasmFromBytes(wasmBytes).then(() => {
		const wasmResult = fn();
		return { tsResult, wasmResult };
	});
}

function assertDecodedBitmapEqual(actual, expected, label) {
	if (expected === null) {
		assert.equal(actual, null, `${label}: expected null`);
		return;
	}
	assert.notEqual(actual, null, `${label}: expected non-null`);
	assert.equal(actual.width, expected.width, `${label}: width`);
	assert.equal(actual.height, expected.height, `${label}: height`);
	assert.equal(actual.format, expected.format, `${label}: format`);
	assert.deepEqual(actual.rgba, expected.rgba, `${label}: rgba bytes`);
	if (expected.pngBytes) {
		assert.deepEqual(actual.pngBytes, expected.pngBytes, `${label}: pngBytes`);
	}
}

test('vibe-ico.wasm compiles with zero external imports and reports version 1', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, 'vibe-ico.wasm must have zero external imports');
	icoWasm.resetIcoWasmForTest();
	const ex = await icoWasm.initIcoWasmFromBytes(wasmBytes);
	assert.equal(ex.ico_get_version(), 1);
	assert.ok(ex.ico_in_buf_cap() >= 512 * 1024);
	assert.ok(ex.ico_out_rgba_cap() >= 1024 * 1024);
});

test('icoWasm flag is default-on and respects localStorage opt-out', async () => {
	icoWasm.resetIcoWasmForTest();
	await icoWasm.initIcoWasmFromBytes(wasmBytes);
	assert.equal(icoWasm.isIcoWasmEnabled(), true);
	assert.notEqual(icoWasm.getIcoWasmExports(), null);

	const prev = globalThis.localStorage;
	globalThis.localStorage = {
		getItem(key) {
			return key === icoWasm.ICO_WASM_FLAG ? '0' : null;
		},
	};
	try {
		assert.equal(icoWasm.isIcoWasmEnabled(), false);
		assert.equal(icoWasm.getIcoWasmExports(), null);
		assert.equal(icoWasm.wasmDecodeIconPayload(new Uint8Array(64)), undefined);
	} finally {
		globalThis.localStorage = prev;
	}
});

test('decodeIconPayload parity across 1/4/8/16/24/32bpp, bitfields, OS/2 core, RLE, and PNG', async () => {
	const cases = [
		['1bpp 13x11 bottom-up', buildDibIcon({ width: 13, height: 11, bitCount: 1 })],
		['1bpp 16x16 top-down', buildDibIcon({ width: 16, height: 16, bitCount: 1, topDown: true })],
		['4bpp 16x16', buildDibIcon({ width: 16, height: 16, bitCount: 4 })],
		['4bpp 32x32 clrUsed=8', buildDibIcon({ width: 32, height: 32, bitCount: 4, clrUsed: 8 })],
		['8bpp 32x32', buildDibIcon({ width: 32, height: 32, bitCount: 8 })],
		['8bpp 19x17 clrUsed=64', buildDibIcon({ width: 19, height: 17, bitCount: 8, clrUsed: 64 })],
		['16bpp BI_RGB 555', buildDibIcon({ width: 16, height: 16, bitCount: 16 })],
		[
			'16bpp BI_BITFIELDS 565',
			buildDibIcon({
				width: 16,
				height: 16,
				bitCount: 16,
				compression: 3,
				bitfields: [0xf800, 0x07e0, 0x001f],
			}),
		],
		['24bpp 15x15 padded stride', buildDibIcon({ width: 15, height: 15, bitCount: 24 })],
		['32bpp zero-alpha AND-mask fallback', buildDibIcon({ width: 16, height: 16, bitCount: 32, alphaMode: 'zero' })],
		['32bpp explicit partial alpha', buildDibIcon({ width: 16, height: 16, bitCount: 32, alphaMode: 'explicit' })],
		['32bpp all-255 alpha', buildDibIcon({ width: 16, height: 16, bitCount: 32, alphaMode: 'all255' })],
		[
			'32bpp BI_BITFIELDS 40-byte',
			buildDibIcon({
				width: 16,
				height: 16,
				bitCount: 32,
				compression: 3,
				bitfields: [0x00ff0000, 0x0000ff00, 0x000000ff],
			}),
		],
		[
			'32bpp BI_BITFIELDS 52-byte',
			buildDibIcon({
				width: 8,
				height: 8,
				bitCount: 32,
				compression: 3,
				headerSize: 52,
				bitfields: [0x00ff0000, 0x0000ff00, 0x000000ff],
			}),
		],
		['OS/2 BITMAPCOREHEADER 4bpp', buildDibIcon({ width: 16, height: 16, bitCount: 4, headerSize: 12 })],
		['RLE8 4x2', buildRle8Icon()],
		['RLE4 4x2', buildRle4Icon()],
		['PNG 48x48', makeTestPng(48, 48)],
	];

	for (const [label, payload] of cases) {
		const { tsResult, wasmResult } = await runWithTsAndWasm(() => resources.decodeIconPayload(payload));
		assertDecodedBitmapEqual(wasmResult, tsResult, label);
		assert.notEqual(wasmResult, null, `${label} should decode`);
	}
});

test('decodeCursorPayload parity with hotspots, RGBA, and PNG payloads', async () => {
	const cases = [
		['1bpp cursor (0,0)', wrapCursor(0, 0, buildDibIcon({ width: 32, height: 32, bitCount: 1 }))],
		['4bpp cursor (7,11)', wrapCursor(7, 11, buildDibIcon({ width: 32, height: 32, bitCount: 4 }))],
		['32bpp zero-alpha cursor (15,15)', wrapCursor(15, 15, buildDibIcon({ width: 32, height: 32, bitCount: 32, alphaMode: 'zero' }))],
		['32bpp alpha cursor (3,29)', wrapCursor(3, 29, buildDibIcon({ width: 32, height: 32, bitCount: 32, alphaMode: 'explicit' }))],
		['PNG cursor (16,16)', wrapCursor(16, 16, makeTestPng(32, 32))],
	];

	for (const [label, payload] of cases) {
		const { tsResult, wasmResult } = await runWithTsAndWasm(() => resources.decodeCursorPayload(payload));
		assert.notEqual(tsResult, null);
		assert.notEqual(wasmResult, null);
		assert.equal(wasmResult.hotspotX, tsResult.hotspotX, `${label}: hotspotX`);
		assert.equal(wasmResult.hotspotY, tsResult.hotspotY, `${label}: hotspotY`);
		assertDecodedBitmapEqual(wasmResult, tsResult, label);
	}
});

test('decodeIconDibWithMask parity across all depths and 32bpp alpha modes', async () => {
	const cases = [
		['1bpp', buildDibIcon({ width: 16, height: 16, bitCount: 1 })],
		['4bpp', buildDibIcon({ width: 16, height: 16, bitCount: 4 })],
		['8bpp', buildDibIcon({ width: 32, height: 32, bitCount: 8 })],
		['16bpp BI_RGB', buildDibIcon({ width: 16, height: 16, bitCount: 16 })],
		[
			'16bpp BI_BITFIELDS',
			buildDibIcon({
				width: 16,
				height: 16,
				bitCount: 16,
				compression: 3,
				bitfields: [0xf800, 0x07e0, 0x001f],
			}),
		],
		['24bpp', buildDibIcon({ width: 15, height: 15, bitCount: 24 })],
		['32bpp zero alpha', buildDibIcon({ width: 16, height: 16, bitCount: 32, alphaMode: 'zero' })],
		['32bpp explicit partial alpha', buildDibIcon({ width: 16, height: 16, bitCount: 32, alphaMode: 'explicit' })],
		['32bpp all-255 alpha applies AND mask', buildDibIcon({ width: 16, height: 16, bitCount: 32, alphaMode: 'all255' })],
		['OS/2 core 4bpp', buildDibIcon({ width: 16, height: 16, bitCount: 4, headerSize: 12 })],
	];

	for (const [label, payload] of cases) {
		const { tsResult, wasmResult } = await runWithTsAndWasm(() => peIcon.decodeIconDibWithMask(payload));
		assert.notEqual(tsResult, null, `${label}: tsResult`);
		assert.notEqual(wasmResult, null, `${label}: wasmResult`);
		assert.equal(wasmResult.bitCount, tsResult.bitCount, `${label}: bitCount`);
		assertDecodedBitmapEqual(wasmResult.bitmap, tsResult.bitmap, `decodeIconDibWithMask ${label}`);
	}
});

test('malformed inputs return null identically in WASM and TS', async () => {
	const badPngBadChunk = makeTestPng(32, 32);
	badPngBadChunk[12] = 0x58; // corrupt IHDR

	const badPngZeroDims = makeTestPng(0, 32);

	const badBitCount = buildDibIcon({ width: 4, height: 4, bitCount: 8 });
	new DataView(badBitCount.buffer).setUint16(14, 12, true); // unsupported 12bpp

	const badCompression = buildDibIcon({ width: 4, height: 4, bitCount: 8 });
	new DataView(badCompression.buffer).setUint32(16, 99, true);

	const hugeDims = new Uint8Array(40);
	const hdv = new DataView(hugeDims.buffer);
	hdv.setUint32(0, 40, true);
	hdv.setInt32(4, 20000, true);
	hdv.setInt32(8, 20000, true);
	hdv.setUint16(14, 32, true);

	const badInputs = [
		['empty', new Uint8Array(0)],
		['too short 11B', new Uint8Array(11)],
		['biSize=4', new Uint8Array(40)],
		['biSize>len', (() => { const b = new Uint8Array(40); new DataView(b.buffer).setUint32(0, 100, true); return b; })()],
		['bad PNG chunk', badPngBadChunk],
		['zero PNG width', badPngZeroDims],
		['unsupported 12bpp', badBitCount],
		['unsupported compression', badCompression],
		['huge dims > 16384', hugeDims],
	];

	for (const [label, payload] of badInputs) {
		const iconPair = await runWithTsAndWasm(() => resources.decodeIconPayload(payload));
		assert.equal(iconPair.wasmResult, iconPair.tsResult, `icon malformed ${label}`);
		assert.equal(iconPair.wasmResult, null, `icon malformed ${label} should be null`);

		const curPair = await runWithTsAndWasm(() => resources.decodeCursorPayload(payload));
		assert.equal(curPair.wasmResult, curPair.tsResult, `cursor malformed ${label}`);
		assert.equal(curPair.wasmResult, null, `cursor malformed ${label} should be null`);

		const dibPair = await runWithTsAndWasm(() => peIcon.decodeIconDibWithMask(payload));
		assert.equal(dibPair.wasmResult, dibPair.tsResult, `dibMask malformed ${label}`);
		assert.equal(dibPair.wasmResult, null, `dibMask malformed ${label} should be null`);
	}
});

test('ICONDIR and GRPICONDIR parsing and entry selection', async () => {
	icoWasm.resetIcoWasmForTest();
	await icoWasm.initIcoWasmFromBytes(wasmBytes);

	// Build a 3-entry .ico file (ICONDIR)
	const img0 = buildDibIcon({ width: 16, height: 16, bitCount: 4 });
	const img1 = buildDibIcon({ width: 32, height: 32, bitCount: 8 });
	const img2 = makeTestPng(256, 256);
	const headerLen = 6 + 3 * 16;
	const ico = new Uint8Array(headerLen + img0.byteLength + img1.byteLength + img2.byteLength);
	const dv = new DataView(ico.buffer);
	dv.setUint16(0, 0, true); // reserved
	dv.setUint16(2, 1, true); // type = 1 (icon)
	dv.setUint16(4, 3, true); // count = 3

	const specs = [
		{ w: 16, h: 16, colors: 16, bpp: 4, data: img0 },
		{ w: 32, h: 32, colors: 0, bpp: 8, data: img1 },
		{ w: 0, h: 0, colors: 0, bpp: 32, data: img2 },
	];
	let dataOff = headerLen;
	for (let i = 0; i < specs.length; i++) {
		const off = 6 + i * 16;
		ico[off] = specs[i].w;
		ico[off + 1] = specs[i].h;
		ico[off + 2] = specs[i].colors;
		dv.setUint16(off + 4, 1, true);
		dv.setUint16(off + 6, specs[i].bpp, true);
		dv.setUint32(off + 8, specs[i].data.byteLength, true);
		dv.setUint32(off + 12, dataOff, true);
		ico.set(specs[i].data, dataOff);
		dataOff += specs[i].data.byteLength;
	}

	const entries = icoWasm.wasmParseIconDir(ico);
	assert.ok(entries);
	assert.equal(entries.length, 3);
	assert.equal(entries[2].width, 256);
	assert.equal(entries[2].height, 256);
	assert.equal(icoWasm.wasmSelectBestDirEntry(entries.length, 0, 0), 2);
	assert.equal(icoWasm.wasmSelectBestDirEntry(entries.length, 32, 32), 1);
	assert.equal(icoWasm.wasmSelectBestDirEntry(entries.length, 16, 4), 0);

	// Build a 3-entry GRPICONDIR: 8-color EGA vs 16-color VGA at 32x32 4bpp, plus 16x16 32bpp
	const grp = new Uint8Array(6 + 3 * 14);
	const gdv = new DataView(grp.buffer);
	gdv.setUint16(0, 0, true);
	gdv.setUint16(2, 1, true);
	gdv.setUint16(4, 3, true);
	// Entry 0: 32x32 8-color 4bpp id=10
	grp[6] = 32; grp[7] = 32; grp[8] = 8; gdv.setUint16(12, 4, true); gdv.setUint16(18, 10, true);
	// Entry 1: 32x32 16-color 4bpp id=11
	grp[20] = 32; grp[21] = 32; grp[22] = 16; gdv.setUint16(26, 4, true); gdv.setUint16(32, 11, true);
	// Entry 2: 16x16 32bpp id=12
	grp[34] = 16; grp[35] = 16; grp[36] = 0; gdv.setUint16(40, 32, true); gdv.setUint16(46, 12, true);

	const grpEntries = icoWasm.wasmParseGrpIconDir(grp);
	assert.ok(grpEntries);
	assert.equal(grpEntries.length, 3);
	assert.equal(grpEntries[1].idOrPlanes, 11);
	assert.equal(icoWasm.wasmSelectBestDirEntry(grpEntries.length, 0, 0), 2);
	assert.equal(icoWasm.wasmSelectBestDirEntry(grpEntries.length, 32, 32), 1);
});

test('microbenchmark: WASM vs TS icon decoding throughput', async () => {
	const icon64 = buildDibIcon({ width: 64, height: 64, bitCount: 32, alphaMode: 'zero' });
	const icon32_8 = buildDibIcon({ width: 32, height: 32, bitCount: 8 });
	const icon32_4 = buildDibIcon({ width: 32, height: 32, bitCount: 4 });
	const iters = 3000;

	// Warm up TS
	icoWasm.resetIcoWasmForTest();
	for (let i = 0; i < 200; i++) {
		resources.decodeIconPayload(icon64);
		resources.decodeIconPayload(icon32_8);
		resources.decodeIconPayload(icon32_4);
	}
	const tTs0 = performance.now();
	let tsChecksum = 0;
	for (let i = 0; i < iters; i++) {
		tsChecksum += resources.decodeIconPayload(icon64).rgba[0];
		tsChecksum += resources.decodeIconPayload(icon32_8).rgba[0];
		tsChecksum += resources.decodeIconPayload(icon32_4).rgba[0];
	}
	const tsMs = performance.now() - tTs0;

	// Warm up WASM
	await icoWasm.initIcoWasmFromBytes(wasmBytes);
	for (let i = 0; i < 200; i++) {
		resources.decodeIconPayload(icon64);
		resources.decodeIconPayload(icon32_8);
		resources.decodeIconPayload(icon32_4);
	}
	const tWasm0 = performance.now();
	let wasmChecksum = 0;
	for (let i = 0; i < iters; i++) {
		wasmChecksum += resources.decodeIconPayload(icon64).rgba[0];
		wasmChecksum += resources.decodeIconPayload(icon32_8).rgba[0];
		wasmChecksum += resources.decodeIconPayload(icon32_4).rgba[0];
	}
	const wasmMs = performance.now() - tWasm0;

	assert.equal(wasmChecksum, tsChecksum);
	const speedup = tsMs / Math.max(wasmMs, 0.001);
	console.log(
		`[vibe-ico.wasm bench] ${iters * 3} icon decodes (64x64 32bpp + 32x32 8bpp + 32x32 4bpp): TS=${tsMs.toFixed(2)}ms WASM=${wasmMs.toFixed(2)}ms speedup=${speedup.toFixed(2)}x`,
	);
});
