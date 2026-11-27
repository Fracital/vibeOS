// FreeType 2.13.3 src/sfnt/ttload.c: tt_face_load_font_dir, head,
// maxp, os2 and cmap. Valid static SFNTs only; fail closed on malformed data.
export class SfntReader {
	private readonly view: DataView;
	constructor(readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}
	u8(at: number): number { return this.view.getUint8(at); }
	i8(at: number): number { return this.view.getInt8(at); }
	u16(at: number): number { return this.view.getUint16(at); }
	i16(at: number): number { return this.view.getInt16(at); }
	u32(at: number): number { return this.view.getUint32(at); }
	tag(at: number): string { return String.fromCharCode(this.u8(at), this.u8(at + 1), this.u8(at + 2), this.u8(at + 3)); }
	sub(at: number, length: number): SfntReader {
		if (!Number.isSafeInteger(at) || !Number.isSafeInteger(length) || at < 0 || length < 0 || at + length > this.bytes.length)
			throw Error('Invalid SFNT bounds');
		return new SfntReader(this.bytes.subarray(at, at + length));
	}
}

export class SfntFace {
	readonly tables = new Map<string, SfntReader>();
	readonly unitsPerEm: number;
	readonly numGlyphs: number;
	readonly locaFormat: number;
	readonly ascender: number;
	readonly descender: number;
	readonly lineGap: number;
	readonly typoAscender: number;
	readonly typoDescender: number;
	readonly typoLineGap: number;
	readonly hMetrics: number;
	constructor(bytes: Uint8Array, faceIndex = 0) {
		const stream = new SfntReader(bytes);
		let offset = 0;
		if (!Number.isInteger(faceIndex) || faceIndex < 0) throw Error('Invalid SFNT face index');
		if (stream.tag(0) === 'ttcf') {
			if (faceIndex >= stream.u32(8)) throw Error('Invalid TTC face index');
			offset = stream.u32(12 + 4 * faceIndex);
		} else if (faceIndex !== 0) throw Error('Invalid SFNT face index');
		if (stream.u32(offset) !== 0x10000 && stream.tag(offset) !== 'true')
			throw Error('Unsupported non-TrueType SFNT');
		const count = stream.u16(offset + 4);
		for (let i = 0; i < count; i++) {
			const at = offset + 12 + 16 * i;
			const tag = stream.tag(at);
			if (this.tables.has(tag)) throw Error('Duplicate SFNT table ' + tag);
			this.tables.set(tag, stream.sub(stream.u32(at + 8), stream.u32(at + 12)));
		}
		const head = this.table('head'), maxp = this.table('maxp'), hhea = this.table('hhea');
		this.unitsPerEm = head.u16(18);
		this.locaFormat = head.i16(50);
		this.numGlyphs = maxp.u16(4);
		this.ascender = hhea.i16(4);
		this.descender = hhea.i16(6);
		this.lineGap = hhea.i16(8);
		this.hMetrics = hhea.u16(34);
		const os2 = this.tables.get('OS/2');
		this.typoAscender = os2 ? os2.i16(68) : this.ascender;
		this.typoDescender = os2 ? os2.i16(70) : this.descender;
		this.typoLineGap = os2 ? os2.i16(72) : this.lineGap;
		if (this.unitsPerEm < 16 || this.unitsPerEm > 16384 || !this.numGlyphs ||
			!this.hMetrics || this.hMetrics > this.numGlyphs || ![0, 1].includes(this.locaFormat))
			throw Error('Invalid TrueType face metrics');
	}
	table(tag: string): SfntReader {
		const table = this.tables.get(tag);
		if (!table) throw Error('Missing SFNT table ' + tag);
		return table;
	}
}
