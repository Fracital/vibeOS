import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { isRegfHive, parseRegfHive } = await import('../regfParser.ts');
const { REGF_WASM_FLAG, RegfWasmParser, isRegfWasmEnabled, loadRegfWasmFromBytes } = await import('./wasmRegfLoader.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-regf.wasm');

function writeUtf16Le(buf, off, str) {
	for (let i = 0; i < str.length; i++) {
		buf.writeUInt16LE(str.charCodeAt(i), off + i * 2);
	}
}

class HiveBuilder {
	constructor() {
		this.chunks = [];
		this.cursor = 0;
	}

	alloc(payload) {
		const rawLen = 4 + payload.length;
		const aligned = Math.ceil(rawLen / 8) * 8;
		const cell = Buffer.alloc(aligned, 0);
		cell.writeInt32LE(-aligned, 0);
		payload.copy(cell, 4);
		const offset = this.cursor;
		this.chunks.push(cell);
		this.cursor += aligned;
		return offset;
	}

	allocFree(size) {
		const aligned = Math.ceil(Math.max(8, size) / 8) * 8;
		const cell = Buffer.alloc(aligned, 0);
		cell.writeInt32LE(aligned, 0); // positive = free cell
		const offset = this.cursor;
		this.chunks.push(cell);
		this.cursor += aligned;
		return offset;
	}

	nk(name, { ascii = true, filetime = 0x01db123456789abcn, subkeys = [], subkeyListOffset = 0xffffffff, values = [], valuesListOffset = 0xffffffff } = {}) {
		const nameBuf = ascii ? Buffer.from(name, 'ascii') : Buffer.from(name, 'utf16le');
		const p = Buffer.alloc(0x4c + nameBuf.length, 0);
		p.writeUInt16LE(0x6b6e, 0x00); // 'nk'
		p.writeUInt16LE(ascii ? 0x0020 : 0x0000, 0x02);
		p.writeBigUInt64LE(filetime, 0x04);
		p.writeUInt32LE(subkeys.length, 0x14);
		p.writeUInt32LE(subkeyListOffset, 0x1c);
		p.writeUInt32LE(values.length, 0x24);
		p.writeUInt32LE(valuesListOffset, 0x28);
		p.writeUInt16LE(nameBuf.length, 0x48);
		nameBuf.copy(p, 0x4c);
		return this.alloc(p);
	}

	vk(name, rawType, dataBytes, { ascii = true, inline = false } = {}) {
		const nameBuf = ascii ? Buffer.from(name, 'ascii') : Buffer.from(name, 'utf16le');
		let dataOffset = 0xffffffff;
		let rawDataSize = dataBytes.length;
		if (inline) {
			rawDataSize = (0x80000000 | dataBytes.length) >>> 0;
			const tmp = Buffer.alloc(4, 0);
			dataBytes.copy(tmp, 0, 0, Math.min(4, dataBytes.length));
			dataOffset = tmp.readUInt32LE(0);
		} else if (dataBytes.length > 0) {
			dataOffset = this.alloc(dataBytes);
		}
		const p = Buffer.alloc(0x14 + nameBuf.length, 0);
		p.writeUInt16LE(0x6b76, 0x00); // 'vk'
		p.writeUInt16LE(nameBuf.length, 0x02);
		p.writeUInt32LE(rawDataSize, 0x04);
		p.writeUInt32LE(dataOffset, 0x08);
		p.writeUInt32LE(rawType, 0x0c);
		p.writeUInt16LE(ascii ? 0x0001 : 0x0000, 0x10);
		nameBuf.copy(p, 0x14);
		return this.alloc(p);
	}

	u32List(sig, offsets) {
		const p = Buffer.alloc(4 + offsets.length * 4, 0);
		p.writeUInt16LE(sig, 0);
		p.writeUInt16LE(offsets.length, 2);
		offsets.forEach((off, i) => p.writeUInt32LE(off, 4 + i * 4));
		return this.alloc(p);
	}

	lfOrLh(sig, offsets) {
		const p = Buffer.alloc(4 + offsets.length * 8, 0);
		p.writeUInt16LE(sig, 0);
		p.writeUInt16LE(offsets.length, 2);
		offsets.forEach((off, i) => {
			p.writeUInt32LE(off, 4 + i * 8);
			p.writeUInt32LE(0x12345678 + i, 8 + i * 8);
		});
		return this.alloc(p);
	}

	valueList(offsets) {
		const p = Buffer.alloc(offsets.length * 4, 0);
		offsets.forEach((off, i) => p.writeUInt32LE(off, i * 4));
		return this.alloc(p);
	}

	build(rootCellOffset, fileName = 'SYSTEM') {
		const binsData = Buffer.concat(this.chunks);
		const base = Buffer.alloc(0x1000, 0);
		base.writeUInt32LE(0x66676572, 0x00); // 'regf'
		base.writeUInt32LE(7, 0x04);
		base.writeUInt32LE(7, 0x08);
		base.writeBigUInt64LE(0x01db000011223344n, 0x0c);
		base.writeUInt32LE(1, 0x14);
		base.writeUInt32LE(5, 0x18);
		base.writeUInt32LE(0, 0x1c);
		base.writeUInt32LE(1, 0x20);
		base.writeUInt32LE(rootCellOffset, 0x24);
		base.writeUInt32LE(binsData.length, 0x28);
		base.writeUInt32LE(1, 0x2c);
		writeUtf16Le(base, 0x30, fileName);
		return new Uint8Array(Buffer.concat([base, binsData]));
	}
}

test('regf WASM flag defaults OFF', () => {
	assert.equal(REGF_WASM_FLAG, 'vibebox.regfWasm');
	assert.equal(isRegfWasmEnabled(), false);
});

test('vibe-regf.wasm is zero-import and matches regfParser.ts byte-for-byte', async () => {
	const wasmBytes = fs.readFileSync(wasmPath);
	const mod = await WebAssembly.compile(wasmBytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);

	const exports = await loadRegfWasmFromBytes(wasmBytes);
	const parser = new RegfWasmParser(exports);

	const b = new HiveBuilder();
	const vkSz = b.vk('ProductName', 1, Buffer.from('Windows XP x64\0', 'utf16le'));
	const vkDword = b.vk('BuildNumber', 4, Buffer.from([0xce, 0x0e, 0x00, 0x00]), { inline: true });
	const vkDwordBe = b.vk('BigEndianVal', 5, Buffer.from([0x12, 0x34, 0x56, 0x78]), { inline: true });
	const vkBin = b.vk('Blob', 3, Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]));
	const vkUtf16Name = b.vk('UnicodeKey', 4, Buffer.from([42, 0, 0, 0]), { ascii: false, inline: true });
	const vkFree = b.allocFree(16);

	const sub1 = b.nk('ControlSet001', { ascii: true });
	const sub2 = b.nk('Select', { ascii: false });
	const sub3 = b.nk('Software', { ascii: true });

	const lhList = b.lfOrLh(0x686c, [sub1, sub2]); // 'lh'
	const liList = b.u32List(0x696c, [sub3]); // 'li'
	const riList = b.u32List(0x6972, [lhList, liList]); // 'ri'
	const valList = b.valueList([vkSz, vkDword, vkDwordBe, vkBin, vkUtf16Name, vkFree]);

	const rootOff = b.nk('CMI-CreateHive{XP64}', {
		subkeys: [sub1, sub2, sub3],
		subkeyListOffset: riList,
		values: [vkSz, vkDword, vkDwordBe, vkBin, vkUtf16Name, vkFree],
		valuesListOffset: valList,
	});
	const hive = b.build(rootOff, '\\SystemRoot\\System32\\Config\\SYSTEM');

	// Compare TS vs WASM
	assert.equal(isRegfHive(hive), true);
	assert.equal(parser.loadHive(hive), true);
	assert.equal(parser.isHive(), true);

	const tsParsed = parseRegfHive(hive);
	const wasmHeader = parser.parseHeader();
	assert.deepEqual(wasmHeader, tsParsed.header);

	const wasmRoot = parser.readNk(wasmHeader.rootCellOffset);
	assert.equal(wasmRoot.name, tsParsed.root.name);
	assert.equal(wasmRoot.lastWrittenFiletime, tsParsed.root.lastWrittenFiletime);
	assert.equal(wasmRoot.subkeysCount, 3);
	assert.equal(wasmRoot.valuesCount, 6);

	// Subkey offsets through ri -> lh + li
	const subOffsets = parser.collectSubkeyOffsets(wasmRoot.subkeysListOffset);
	assert.deepEqual(subOffsets, [sub1, sub2, sub3]);
	const wasmSubNames = subOffsets.map((off) => parser.readNk(off).name);
	assert.deepEqual(wasmSubNames, tsParsed.root.subkeys.map((k) => k.name));

	// Values: inline, normal, UTF-16LE name, free cell skipped
	const parsedVks = [vkSz, vkDword, vkDwordBe, vkBin, vkUtf16Name].map((off) => parser.readVk(off));
	assert.equal(parsedVks.length, tsParsed.root.values.length);
	for (let i = 0; i < parsedVks.length; i++) {
		assert.equal(parsedVks[i].name, tsParsed.root.values[i].name);
		assert.equal(parsedVks[i].rawType, tsParsed.root.values[i].rawType);
	}
	assert.deepEqual(Array.from(parsedVks[3].rawBytes), Array.from(tsParsed.root.values[3].value.data));

	// DWORD LE & BE parity
	const dwordVk = parser.readVk(vkDword);
	assert.equal(exports.regf_decode_dword_le(dwordVk.rawBytes.length) >>> 0, tsParsed.root.values[1].value.data);
	const dwordBeVk = parser.readVk(vkDwordBe);
	assert.equal(exports.regf_decode_dword_be(dwordBeVk.rawBytes.length) >>> 0, tsParsed.root.values[2].value.data);

	// Free cell skips cleanly in both
	const skippedBefore = parser.getSkippedCells();
	assert.equal(parser.readVk(vkFree), null);
	assert.equal(parser.getSkippedCells(), skippedBefore + 1);
	assert.equal(tsParsed.stats.skippedCells, 1);

	// Invalid / truncated hive rejected identically
	const bad = new Uint8Array(128);
	assert.equal(isRegfHive(bad), false);
	assert.equal(parser.loadHive(bad), true);
	assert.equal(parser.isHive(), false);
	assert.equal(parser.parseHeader(), null);
});

test('vibe-regf.wasm decodes db big-data segments identically to regfParser.ts', async () => {
	const wasmBytes = fs.readFileSync(wasmPath);
	const exports = await loadRegfWasmFromBytes(wasmBytes);
	const parser = new RegfWasmParser(exports);

	const b = new HiveBuilder();
	const chunk1 = Buffer.alloc(16344, 0xaa);
	const chunk2 = Buffer.alloc(4096, 0x55);
	const fullExpected = Buffer.concat([chunk1, chunk2]);

	const seg1 = b.alloc(chunk1);
	const seg2 = b.alloc(chunk2);
	const segList = b.valueList([seg1, seg2]);
	const dbPayload = Buffer.alloc(8, 0);
	dbPayload.writeUInt16LE(0x6264, 0); // 'db'
	dbPayload.writeUInt16LE(2, 2);
	dbPayload.writeUInt32LE(segList, 4);
	const dbCell = b.alloc(dbPayload);

	const vkName = Buffer.from('BigBlob', 'ascii');
	const vkPayload = Buffer.alloc(0x14 + vkName.length, 0);
	vkPayload.writeUInt16LE(0x6b76, 0x00);
	vkPayload.writeUInt16LE(vkName.length, 0x02);
	vkPayload.writeUInt32LE(fullExpected.length, 0x04);
	vkPayload.writeUInt32LE(dbCell, 0x08);
	vkPayload.writeUInt32LE(3, 0x0c); // REG_BINARY
	vkPayload.writeUInt16LE(0x0001, 0x10);
	vkName.copy(vkPayload, 0x14);
	const vkCell = b.alloc(vkPayload);
	const valList = b.valueList([vkCell]);
	const rootOff = b.nk('ROOT', { values: [vkCell], valuesListOffset: valList });
	const hive = b.build(rootOff);

	const tsParsed = parseRegfHive(hive);
	assert.equal(parser.loadHive(hive), true);
	const vkWasm = parser.readVk(vkCell);
	assert.equal(vkWasm.rawBytes.length, fullExpected.length);
	assert.deepEqual(Buffer.from(vkWasm.rawBytes), fullExpected);
	assert.deepEqual(Buffer.from(vkWasm.rawBytes), Buffer.from(tsParsed.root.values[0].value.data));
});
