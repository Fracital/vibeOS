import assert from 'node:assert/strict';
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

const {
	RT_BITMAP,
	RT_CURSOR,
	RT_DIALOG,
	RT_FONT,
	RT_FONTDIR,
	RT_GROUP_CURSOR,
	RT_GROUP_ICON,
	RT_ICON,
	RT_MENU,
	RT_STRING,
	RT_VERSION,
	ResourceTable,
	computeDialogBaseUnits,
	decodeCursorPayload,
	decodeIconPayload,
	mapDialogRect,
	mulDiv,
	parseFntResource,
	parseNeResources,
	parseVersionInfo,
} = await import('./resources.ts');

// Build an in-memory PE32 .rsrc 3-level Resource Directory Table backed by a flat GuestMemory adapter.
function buildPeResourceTable(items) {
	const imageBase = 0x0040_0000;
	const rsrcRva = 0x0001_0000;
	const buf = new Uint8Array(64 * 1024);
	const dv = new DataView(buf.buffer);

	// Group items: type -> name -> [{ lang, data }]
	const byType = new Map();
	for (const item of items) {
		if (!byType.has(item.type)) byType.set(item.type, new Map());
		const byName = byType.get(item.type);
		if (!byName.has(item.name)) byName.set(item.name, []);
		byName.get(item.name).push({ lang: item.lang ?? 0x0409, data: item.data });
	}

	let cursor = 0;
	const alloc = (size) => {
		const off = (cursor + 3) & ~3;
		cursor = off + size;
		return off;
	};

	const rootTypes = [...byType.keys()];
	const rootOff = alloc(16 + rootTypes.length * 8);
	dv.setUint16(rootOff + 12, 0, true);
	dv.setUint16(rootOff + 14, rootTypes.length, true);

	rootTypes.forEach((typeId, tIdx) => {
		const byName = byType.get(typeId);
		const names = [...byName.keys()];
		const nameDirOff = alloc(16 + names.length * 8);
		dv.setUint32(rootOff + 16 + tIdx * 8, typeId >>> 0, true);
		dv.setUint32(rootOff + 16 + tIdx * 8 + 4, (0x8000_0000 | nameDirOff) >>> 0, true);
		dv.setUint16(nameDirOff + 12, 0, true);
		dv.setUint16(nameDirOff + 14, names.length, true);

		names.forEach((nameId, nIdx) => {
			const langs = byName.get(nameId);
			const langDirOff = alloc(16 + langs.length * 8);
			dv.setUint32(nameDirOff + 16 + nIdx * 8, nameId >>> 0, true);
			dv.setUint32(nameDirOff + 16 + nIdx * 8 + 4, (0x8000_0000 | langDirOff) >>> 0, true);
			dv.setUint16(langDirOff + 12, 0, true);
			dv.setUint16(langDirOff + 14, langs.length, true);

			langs.forEach((entry, lIdx) => {
				const dataEntryOff = alloc(16);
				const payloadOff = alloc(entry.data.byteLength);
				buf.set(entry.data, payloadOff);

				dv.setUint32(langDirOff + 16 + lIdx * 8, entry.lang >>> 0, true);
				dv.setUint32(langDirOff + 16 + lIdx * 8 + 4, dataEntryOff >>> 0, true);

				dv.setUint32(dataEntryOff + 0, (rsrcRva + payloadOff) >>> 0, true);
				dv.setUint32(dataEntryOff + 4, entry.data.byteLength >>> 0, true);
				dv.setUint32(dataEntryOff + 8, 0, true);
				dv.setUint32(dataEntryOff + 12, 0, true);
			});
		});
	});

	const rsrcSize = cursor;
	const mem = {
		isMapped(addr, len) {
			const rel = (addr >>> 0) - (imageBase + rsrcRva);
			return rel >= 0 && rel + len <= rsrcSize;
		},
		readU16(addr) {
			return dv.getUint16((addr >>> 0) - (imageBase + rsrcRva), true);
		},
		readU32(addr) {
			return dv.getUint32((addr >>> 0) - (imageBase + rsrcRva), true);
		},
		readBytes(addr, len) {
			const rel = (addr >>> 0) - (imageBase + rsrcRva);
			return buf.slice(rel, rel + len);
		},
	};

	return new ResourceTable(mem, imageBase, rsrcRva, rsrcSize);
}

// Construct a minimal valid PNG payload with IHDR width/height and trailing IEND.
function makeTestPng(width, height) {
	const bytes = new Uint8Array(45);
	const dv = new DataView(bytes.buffer);
	// PNG magic
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	// IHDR chunk (length 13)
	dv.setUint32(8, 13, false);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
	dv.setUint32(16, width, false);
	dv.setUint32(20, height, false);
	bytes[24] = 8; // bit depth
	bytes[25] = 6; // RGBA
	// IEND chunk
	dv.setUint32(33, 0, false);
	bytes.set([0x49, 0x45, 0x4e, 0x44], 37); // 'IEND'
	return bytes;
}

// Construct a 2x2 32-bit DIB icon/cursor image (with 2x height = 4 for XOR + AND masks).
function make2x2IconDib() {
	// 40-byte BITMAPINFOHEADER + 16-byte XOR (2x2 BGRA) + 8-byte AND mask (2 rows * 4-byte stride)
	const buf = new Uint8Array(40 + 16 + 8);
	const dv = new DataView(buf.buffer);
	dv.setUint32(0, 40, true); // biSize
	dv.setInt32(4, 2, true); // biWidth
	dv.setInt32(8, 4, true); // biHeight (2 * 2 for XOR + AND)
	dv.setUint16(12, 1, true); // biPlanes
	dv.setUint16(14, 32, true); // biBitCount
	dv.setUint32(16, 0, true); // BI_RGB

	// Bottom-up row 0 (y=1): pixel (0,1) = red BGRX, pixel (1,1) = green BGRX
	buf.set([0x00, 0x00, 0xff, 0x00, 0x00, 0xff, 0x00, 0x00], 40);
	// Bottom-up row 1 (y=0): pixel (0,0) = blue BGRX, pixel (1,0) = white BGRX
	buf.set([0xff, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00], 48);

	// AND mask (bottom-up): make pixel (1,0) transparent (bit 6 of row 1 byte 0 = 0x40)
	buf[56] = 0x00; // row 0 (y=1): both opaque
	buf[60] = 0x40; // row 1 (y=0): x=0 opaque, x=1 transparent
	return buf;
}

function encodeUtf16Z(str) {
	const out = new Uint8Array((str.length + 1) * 2);
	const dv = new DataView(out.buffer);
	for (let i = 0; i < str.length; i++) {
		dv.setUint16(i * 2, str.charCodeAt(i), true);
	}
	return out;
}

function pad4(bytes) {
	const rem = bytes.length % 4;
	if (rem === 0) return bytes;
	const out = new Uint8Array(bytes.length + (4 - rem));
	out.set(bytes);
	return out;
}

function concatBytes(parts) {
	const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) {
		out.set(p, off);
		off += p.byteLength;
	}
	return out;
}

function buildVersionBlock(key, valueBytes, valueLenField, wType, children = []) {
	const keyBytes = encodeUtf16Z(key);
	const headerAndKey = pad4(concatBytes([new Uint8Array(6), keyBytes]));
	const valuePart = valueBytes.byteLength > 0 ? pad4(valueBytes) : new Uint8Array(0);
	const childrenBytes = children.length > 0 ? concatBytes(children.map((c) => pad4(c))) : new Uint8Array(0);
	const block = concatBytes([headerAndKey, valuePart, childrenBytes]);
	const dv = new DataView(block.buffer);
	dv.setUint16(0, block.byteLength, true);
	dv.setUint16(2, valueLenField, true);
	dv.setUint16(4, wType, true);
	return block;
}

function buildVersionResource(fixedInfo, stringEntries) {
	const ffi = new Uint8Array(52);
	const dv = new DataView(ffi.buffer);
	dv.setUint32(0, 0xfeef04bd, true);
	dv.setUint32(4, 0x0001_0000, true);
	dv.setUint32(8, fixedInfo.fileVersionMS, true);
	dv.setUint32(12, fixedInfo.fileVersionLS, true);
	dv.setUint32(16, fixedInfo.productVersionMS, true);
	dv.setUint32(20, fixedInfo.productVersionLS, true);
	dv.setUint32(24, 0x3f, true);
	dv.setUint32(28, fixedInfo.fileFlags, true);
	dv.setUint32(32, fixedInfo.fileOS, true);
	dv.setUint32(36, fixedInfo.fileType, true);
	dv.setUint32(40, 0, true);

	const stringBlocks = Object.entries(stringEntries).map(([k, v]) => {
		const vBytes = encodeUtf16Z(v);
		return buildVersionBlock(k, vBytes, v.length + 1, 1);
	});
	const stringTable = buildVersionBlock('040904B0', new Uint8Array(0), 0, 1, stringBlocks);
	const stringFileInfo = buildVersionBlock('StringFileInfo', new Uint8Array(0), 0, 1, [stringTable]);
	return buildVersionBlock('VS_VERSION_INFO', ffi, 52, 0, [stringFileInfo]);
}

function makeTestFnt({ version = 0x0200, points = 10, pixHeight = 13, avgWidth = 7, face = 'Fixedsys' }) {
	const faceOffset = 128;
	const faceBytes = new Uint8Array(face.length + 1);
	for (let i = 0; i < face.length; i++) faceBytes[i] = face.charCodeAt(i);
	const totalSize = faceOffset + faceBytes.length;
	const buf = new Uint8Array(totalSize);
	const dv = new DataView(buf.buffer);
	dv.setUint16(0, version, true);
	dv.setUint32(2, totalSize, true);
	dv.setUint16(68, points, true);
	dv.setUint16(83, 400, true); // dfWeight
	dv.setUint16(88, pixHeight, true);
	dv.setUint16(91, avgWidth, true);
	dv.setUint16(93, avgWidth + 2, true);
	dv.setUint32(105, faceOffset, true);
	buf.set(faceBytes, faceOffset);
	return buf;
}

test('PNG-compressed Vista+ RT_ICON decoding preserves dimensions and PNG bytes', () => {
	const png256 = makeTestPng(256, 256);

	// Direct payload decode
	const direct = decodeIconPayload(png256);
	assert.ok(direct);
	assert.equal(direct.format, 'png');
	assert.equal(direct.width, 256);
	assert.equal(direct.height, 256);
	assert.ok(direct.pngBytes instanceof Uint8Array);
	assert.deepEqual(direct.pngBytes, png256);

	// Via RT_GROUP_ICON (with 0x00, 0x00 meaning 256x256) + RT_ICON
	const grp = new Uint8Array(6 + 14);
	const gdv = new DataView(grp.buffer);
	gdv.setUint16(0, 0, true); // reserved
	gdv.setUint16(2, 1, true); // type = icon
	gdv.setUint16(4, 1, true); // count = 1
	grp[6] = 0; // width 0 => 256
	grp[7] = 0; // height 0 => 256
	gdv.setUint16(6 + 6, 32, true); // bitCount
	gdv.setUint32(6 + 8, png256.byteLength, true);
	gdv.setUint16(6 + 12, 42, true); // RT_ICON id

	const table = buildPeResourceTable([
		{ type: RT_GROUP_ICON, name: 101, data: grp },
		{ type: RT_ICON, name: 42, data: png256 },
	]);

	const icon = table.loadIcon(101);
	assert.ok(icon);
	assert.equal(icon.format, 'png');
	assert.equal(icon.width, 256);
	assert.equal(icon.height, 256);
	assert.deepEqual(icon.pngBytes, png256);
});

test('RT_CURSOR and RT_GROUP_CURSOR parse hotspot and DIB or PNG payloads', () => {
	const dib = make2x2IconDib();
	const dibCursorPayload = new Uint8Array(4 + dib.byteLength);
	const cdv = new DataView(dibCursorPayload.buffer);
	cdv.setUint16(0, 5, true); // hotspotX
	cdv.setUint16(2, 9, true); // hotspotY
	dibCursorPayload.set(dib, 4);

	const grpCursor = new Uint8Array(6 + 14);
	const gdv = new DataView(grpCursor.buffer);
	gdv.setUint16(0, 0, true);
	gdv.setUint16(2, 2, true); // RES_CURSOR
	gdv.setUint16(4, 1, true);
	gdv.setUint16(6 + 0, 2, true); // wWidth
	gdv.setUint16(6 + 2, 4, true); // wHeight (2*2)
	gdv.setUint16(6 + 4, 1, true); // wPlanes
	gdv.setUint16(6 + 6, 32, true); // wBitCount
	gdv.setUint32(6 + 8, dibCursorPayload.byteLength, true);
	gdv.setUint16(6 + 12, 7, true); // RT_CURSOR id

	const png32 = makeTestPng(32, 32);
	const pngCursorPayload = new Uint8Array(4 + png32.byteLength);
	const pdv = new DataView(pngCursorPayload.buffer);
	pdv.setUint16(0, 16, true);
	pdv.setUint16(2, 16, true);
	pngCursorPayload.set(png32, 4);

	const table = buildPeResourceTable([
		{ type: RT_GROUP_CURSOR, name: 200, data: grpCursor },
		{ type: RT_CURSOR, name: 7, data: dibCursorPayload },
		{ type: RT_CURSOR, name: 8, data: pngCursorPayload },
	]);

	const cur = table.loadCursorResource(200);
	assert.ok(cur);
	assert.equal(cur.hotspotX, 5);
	assert.equal(cur.hotspotY, 9);
	assert.equal(cur.width, 2);
	assert.equal(cur.height, 2);
	assert.equal(cur.format, 'rgba');
	// Pixel (0,0) = blue, opaque; pixel (1,0) = transparent via AND mask
	assert.equal(cur.rgba[0], 0);
	assert.equal(cur.rgba[1], 0);
	assert.equal(cur.rgba[2], 255);
	assert.equal(cur.rgba[3], 255);
	assert.equal(cur.rgba[7], 0);

	// Direct PNG cursor lookup
	const pngCur = table.loadCursorResource(8);
	assert.ok(pngCur);
	assert.equal(pngCur.hotspotX, 16);
	assert.equal(pngCur.hotspotY, 16);
	assert.equal(pngCur.width, 32);
	assert.equal(pngCur.height, 32);
	assert.equal(pngCur.format, 'png');
	assert.deepEqual(pngCur.pngBytes, png32);

	assert.equal(decodeCursorPayload(new Uint8Array(8)), null);
});

test('RT_VERSION parses VS_FIXEDFILEINFO and StringFileInfo key/value pairs', () => {
	const verBytes = buildVersionResource(
		{
			fileVersionMS: (6 << 16) | 1,
			fileVersionLS: (7601 << 16) | 17514,
			productVersionMS: (6 << 16) | 1,
			productVersionLS: (7601 << 16) | 0,
			fileFlags: 0x0000_0001, // VS_FF_DEBUG
			fileOS: 0x0004_0004, // VOS_NT_WINDOWS32
			fileType: 0x0000_0001, // VFT_APP
		},
		{
			CompanyName: 'vibeOS Project',
			FileDescription: 'Test Application',
			FileVersion: '6.1.7601.17514',
			InternalName: 'testapp',
			OriginalFilename: 'testapp.exe',
			ProductName: 'vibeOS Runtime',
			ProductVersion: '6.1.7601.0',
		},
	);

	const parsedDirect = parseVersionInfo(verBytes);
	assert.ok(parsedDirect);
	assert.ok(parsedDirect.fixedFileInfo);
	assert.equal(parsedDirect.fixedFileInfo.signature, 0xfeef04bd);
	assert.equal(parsedDirect.fileVersion, '6.1.7601.17514');
	assert.equal(parsedDirect.productVersion, '6.1.7601.0');
	assert.equal(parsedDirect.fileFlags, 0x0000_0001);
	assert.equal(parsedDirect.fileOS, 0x0004_0004);
	assert.equal(parsedDirect.fileType, 0x0000_0001);
	assert.equal(parsedDirect.strings.CompanyName, 'vibeOS Project');
	assert.equal(parsedDirect.strings.FileDescription, 'Test Application');
	assert.equal(parsedDirect.strings.FileVersion, '6.1.7601.17514');
	assert.equal(parsedDirect.strings.InternalName, 'testapp');
	assert.equal(parsedDirect.strings.OriginalFilename, 'testapp.exe');
	assert.equal(parsedDirect.strings.ProductName, 'vibeOS Runtime');
	assert.equal(parsedDirect.strings.ProductVersion, '6.1.7601.0');

	const table = buildPeResourceTable([{ type: RT_VERSION, name: 1, data: verBytes }]);
	const fromTable = table.loadVersionInfo();
	assert.ok(fromTable);
	assert.equal(fromTable.fileVersion, '6.1.7601.17514');
	assert.equal(fromTable.strings.OriginalFilename, 'testapp.exe');
});

test('RT_FONT and RT_FONTDIR extraction decodes .FNT metadata and raw bytes', () => {
	const fnt1 = makeTestFnt({ version: 0x0200, points: 8, pixHeight: 13, avgWidth: 6, face: 'MS Sans Serif' });
	const fnt2 = makeTestFnt({ version: 0x0300, points: 10, pixHeight: 16, avgWidth: 8, face: 'System' });

	const direct = parseFntResource(fnt1, 1);
	assert.ok(direct);
	assert.equal(direct.dfVersion, 0x0200);
	assert.equal(direct.dfFace, 'MS Sans Serif');
	assert.equal(direct.dfPixHeight, 13);
	assert.equal(direct.dfAvgWidth, 6);
	assert.deepEqual(direct.data, fnt1);

	// Minimal RT_FONTDIR header
	const fontDir = new Uint8Array(2);
	new DataView(fontDir.buffer).setUint16(0, 0, true);

	const table = buildPeResourceTable([
		{ type: RT_FONTDIR, name: 1, data: fontDir },
		{ type: RT_FONT, name: 1, data: fnt1 },
		{ type: RT_FONT, name: 2, data: fnt2 },
	]);

	const fonts = table.loadFontResources();
	assert.equal(fonts.length, 2);
	assert.equal(fonts[0].id, 1);
	assert.equal(fonts[0].dfVersion, 0x0200);
	assert.equal(fonts[0].dfFace, 'MS Sans Serif');
	assert.equal(fonts[0].dfPixHeight, 13);
	assert.equal(fonts[0].dfAvgWidth, 6);
	assert.deepEqual(fonts[0].data, fnt1);

	assert.equal(fonts[1].id, 2);
	assert.equal(fonts[1].dfVersion, 0x0300);
	assert.equal(fonts[1].dfFace, 'System');
	assert.equal(fonts[1].dfPixHeight, 16);
	assert.equal(fonts[1].dfAvgWidth, 8);
	assert.deepEqual(fonts[1].data, fnt2);
});

test('parseNeResources parses 16-bit NE MZ -> e_lfanew -> NE resource table', () => {
	const alignShift = 4; // 16-byte alignment units
	const neOffset = 0x80;
	const neRsrcTab = 0x40; // resource table at 0xC0
	const rsrcTableOff = neOffset + neRsrcTab;

	// Resource payloads at 16-byte aligned offsets
	const iconOffset = 0x200; // rnOffset = 0x20
	const iconData = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
	const fontOffset = 0x220; // rnOffset = 0x22
	const fontData = makeTestFnt({ version: 0x0200, points: 9, pixHeight: 15, avgWidth: 7, face: 'Terminal' });
	const fontAlignedLen = Math.ceil(fontData.byteLength / 16) * 16;
	const dlgOffset = fontOffset + fontAlignedLen;
	const dlgData = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0x11, 0x22, 0x33, 0x44, 0, 0, 0, 0, 0, 0, 0, 0]);

	const totalSize = dlgOffset + 32;
	const img = new Uint8Array(totalSize);
	const dv = new DataView(img.buffer);

	// MZ header
	img[0] = 0x4d; // 'M'
	img[1] = 0x5a; // 'Z'
	dv.setUint32(0x3c, neOffset, true);

	// NE header
	img[neOffset] = 0x4e; // 'N'
	img[neOffset + 1] = 0x45; // 'E'
	dv.setUint16(neOffset + 0x24, neRsrcTab, true);
	dv.setUint16(neOffset + 0x26, 0x120, true); // ne_restab after resource table

	// Resource table
	let pos = rsrcTableOff;
	dv.setUint16(pos, alignShift, true);
	pos += 2;

	// TYPEINFO 1: RT_ICON (0x8000 | 3), 1 entry (ID 10)
	dv.setUint16(pos + 0, 0x8000 | RT_ICON, true);
	dv.setUint16(pos + 2, 1, true);
	dv.setUint32(pos + 4, 0, true);
	pos += 8;
	dv.setUint16(pos + 0, iconOffset >>> alignShift, true);
	dv.setUint16(pos + 2, 1, true); // 16 bytes
	dv.setUint16(pos + 4, 0x0c30, true);
	dv.setUint16(pos + 6, 0x8000 | 10, true);
	pos += 12;

	// TYPEINFO 2: RT_FONT (0x8000 | 8), 1 entry (ID 1)
	dv.setUint16(pos + 0, 0x8000 | RT_FONT, true);
	dv.setUint16(pos + 2, 1, true);
	dv.setUint32(pos + 4, 0, true);
	pos += 8;
	dv.setUint16(pos + 0, fontOffset >>> alignShift, true);
	dv.setUint16(pos + 2, fontAlignedLen >>> alignShift, true);
	dv.setUint16(pos + 4, 0x0c10, true);
	dv.setUint16(pos + 6, 0x8000 | 1, true);
	pos += 12;

	// TYPEINFO 3: RT_DIALOG (0x8000 | 5), 1 entry with named ID ("ABOUT")
	const nameStrRel = 0x60; // relative to rsrcTableOff
	const nameStr = 'ABOUT';
	img[rsrcTableOff + nameStrRel] = nameStr.length;
	for (let i = 0; i < nameStr.length; i++) {
		img[rsrcTableOff + nameStrRel + 1 + i] = nameStr.charCodeAt(i);
	}

	dv.setUint16(pos + 0, 0x8000 | RT_DIALOG, true);
	dv.setUint16(pos + 2, 1, true);
	dv.setUint32(pos + 4, 0, true);
	pos += 8;
	dv.setUint16(pos + 0, dlgOffset >>> alignShift, true);
	dv.setUint16(pos + 2, 1, true);
	dv.setUint16(pos + 4, 0x0c30, true);
	dv.setUint16(pos + 6, nameStrRel, true); // string offset (high bit 0)
	pos += 12;

	// End of TYPEINFO list
	dv.setUint16(pos, 0, true);

	// Write payloads
	img.set(iconData, iconOffset);
	img.set(fontData, fontOffset);
	img.set(dlgData, dlgOffset);

	const ne = parseNeResources(img);
	assert.ok(ne);
	assert.equal(ne.neOffset, neOffset);
	assert.equal(ne.alignShift, alignShift);
	assert.equal(ne.entries.length, 3);

	const iconEntry = ne.findResource(RT_ICON, 10);
	assert.ok(iconEntry);
	assert.equal(iconEntry.offset, iconOffset);
	assert.equal(iconEntry.length, 16);
	assert.deepEqual(iconEntry.data, iconData);

	const fontEntry = ne.findResource(RT_FONT, 1);
	assert.ok(fontEntry);
	const parsedFont = parseFntResource(fontEntry.data, fontEntry.id);
	assert.ok(parsedFont);
	assert.equal(parsedFont.dfFace, 'Terminal');
	assert.equal(parsedFont.dfPixHeight, 15);
	assert.equal(parsedFont.dfAvgWidth, 7);

	const dlgEntry = ne.findResource(RT_DIALOG, 'about');
	assert.ok(dlgEntry);
	assert.deepEqual(dlgEntry.data, dlgData);

	assert.equal(ne.getByType(RT_BITMAP).length, 0);
	assert.equal(ne.getByType(RT_MENU).length, 0);
	assert.equal(ne.getByType(RT_STRING).length, 0);
	assert.equal(ne.getByType(RT_CURSOR).length, 0);

	// Non-NE buffer returns null
	assert.equal(parseNeResources(new Uint8Array(64)), null);
});

test('MapDialogRect DLU computation across System, MS Sans Serif 8pt, Tahoma 8pt, Segoe UI 9pt, and custom 12pt fonts', () => {
	// Verify MulDiv half-away-from-zero semantics
	assert.equal(mulDiv(1, 6, 4), 2);
	assert.equal(mulDiv(-1, 6, 4), -2);
	assert.equal(mulDiv(100, 13, 8), 163);
	assert.equal(mulDiv(10, 0, 4), 0);

	// System (default when no DS_SETFONT) -> (8, 16)
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'System' }), { baseX: 8, baseY: 16 });
	assert.deepEqual(computeDialogBaseUnits({}), { baseX: 8, baseY: 16 });
	assert.deepEqual(
		mapDialogRect({ left: 10, top: 20, right: 110, bottom: 100 }, { faceName: 'System' }),
		{ left: 20, top: 40, right: 220, bottom: 200 },
	);

	// MS Sans Serif / MS Shell Dlg 8pt -> (6, 13)
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'MS Sans Serif', pointSize: 8 }), { baseX: 6, baseY: 13 });
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'MS Shell Dlg', pointSize: 8 }), { baseX: 6, baseY: 13 });
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'MS Sans Serif', lfHeight: -11 }), { baseX: 6, baseY: 13 });
	assert.deepEqual(
		mapDialogRect({ left: 10, top: 8, right: 200, bottom: 100 }, { faceName: 'MS Sans Serif', pointSize: 8 }),
		{ left: 15, top: 13, right: 300, bottom: 163 },
	);

	// Tahoma 8pt -> (6, 13)
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'Tahoma', pointSize: 8 }), { baseX: 6, baseY: 13 });
	assert.deepEqual(
		mapDialogRect({ left: 4, top: 8, right: 100, bottom: 80 }, { faceName: 'Tahoma', pointSize: 8 }),
		{ left: 6, top: 13, right: 150, bottom: 130 },
	);

	// Segoe UI 9pt -> (7, 15)
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'Segoe UI', pointSize: 9 }), { baseX: 7, baseY: 15 });
	assert.deepEqual(computeDialogBaseUnits({ faceName: 'Segoe UI', lfHeight: -12 }), { baseX: 7, baseY: 15 });
	assert.deepEqual(
		mapDialogRect({ left: 4, top: 8, right: 100, bottom: 80 }, { faceName: 'Segoe UI', pointSize: 9 }),
		{ left: 7, top: 15, right: 175, bottom: 150 },
	);

	// Custom 12pt font (both pointSize: 12 and lfHeight: -16 at 96 DPI)
	const ms12 = computeDialogBaseUnits({ faceName: 'Tahoma', pointSize: 12 });
	const ms12Lf = computeDialogBaseUnits({ faceName: 'Tahoma', lfHeight: -16 });
	assert.deepEqual(ms12, { baseX: 9, baseY: 20 });
	assert.deepEqual(ms12Lf, { baseX: 9, baseY: 20 });
	assert.deepEqual(
		mapDialogRect({ left: 4, top: 8, right: 100, bottom: 80 }, { faceName: 'Tahoma', pointSize: 12 }),
		{ left: 9, top: 20, right: 225, bottom: 200 },
	);

	const segoe12 = computeDialogBaseUnits({ faceName: 'Segoe UI', pointSize: 12 });
	assert.deepEqual(segoe12, { baseX: 9, baseY: 20 });
});
