// Native host font engine for the Win32 and Win16 HLE GDI.
//
// Parses TrueType (glyf outlines, kern, EBLC/EBDT bitmap strikes), Windows
// .fon/.fnt raster fonts and the compact VFNT tables bundled in src/nt/fonts/,
// realizes LOGFONTs the way each Windows era did, and rasterizes glyphs in
// TypeScript (or through Canvas2D Path2D when a browser canvas exists). Glyph
// positions always come from the integer advance widths of the Windows font a
// face stands in for, so GetTextExtentPoint32 and the painted pixels agree.

import { wasmBitmapGlyphToRaster, wasmOutlineBounds, wasmRasterizeOutline } from './fontWasm';

// ---------------------------------------------------------------------------
// Code pages
// ---------------------------------------------------------------------------

// cp1252 0x80..0x9f, used when ANSI strings arrive as Latin-1 code units.
export const CP1252_HIGH: readonly number[] = [
	0x20ac, 0xfffd, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0xfffd,
	0x017d, 0xfffd, 0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
	0x0153, 0xfffd, 0x017e, 0x0178,
];

// IBM cp437, the OEM code page of the Terminal raster font.
export const CP437: readonly number[] = [
	0x0000, 0x263a, 0x263b, 0x2665, 0x2666, 0x2663, 0x2660, 0x2022, 0x25d8, 0x25cb, 0x25d9, 0x2642, 0x2640, 0x266a,
	0x266b, 0x263c, 0x25ba, 0x25c4, 0x2195, 0x203c, 0x00b6, 0x00a7, 0x25ac, 0x21a8, 0x2191, 0x2193, 0x2192, 0x2190,
	0x221f, 0x2194, 0x25b2, 0x25bc, 0x0020, 0x0021, 0x0022, 0x0023, 0x0024, 0x0025, 0x0026, 0x0027, 0x0028, 0x0029,
	0x002a, 0x002b, 0x002c, 0x002d, 0x002e, 0x002f, 0x0030, 0x0031, 0x0032, 0x0033, 0x0034, 0x0035, 0x0036, 0x0037,
	0x0038, 0x0039, 0x003a, 0x003b, 0x003c, 0x003d, 0x003e, 0x003f, 0x0040, 0x0041, 0x0042, 0x0043, 0x0044, 0x0045,
	0x0046, 0x0047, 0x0048, 0x0049, 0x004a, 0x004b, 0x004c, 0x004d, 0x004e, 0x004f, 0x0050, 0x0051, 0x0052, 0x0053,
	0x0054, 0x0055, 0x0056, 0x0057, 0x0058, 0x0059, 0x005a, 0x005b, 0x005c, 0x005d, 0x005e, 0x005f, 0x0060, 0x0061,
	0x0062, 0x0063, 0x0064, 0x0065, 0x0066, 0x0067, 0x0068, 0x0069, 0x006a, 0x006b, 0x006c, 0x006d, 0x006e, 0x006f,
	0x0070, 0x0071, 0x0072, 0x0073, 0x0074, 0x0075, 0x0076, 0x0077, 0x0078, 0x0079, 0x007a, 0x007b, 0x007c, 0x007d,
	0x007e, 0x2302, 0x00c7, 0x00fc, 0x00e9, 0x00e2, 0x00e4, 0x00e0, 0x00e5, 0x00e7, 0x00ea, 0x00eb, 0x00e8, 0x00ef,
	0x00ee, 0x00ec, 0x00c4, 0x00c5, 0x00c9, 0x00e6, 0x00c6, 0x00f4, 0x00f6, 0x00f2, 0x00fb, 0x00f9, 0x00ff, 0x00d6,
	0x00dc, 0x00a2, 0x00a3, 0x00a5, 0x20a7, 0x0192, 0x00e1, 0x00ed, 0x00f3, 0x00fa, 0x00f1, 0x00d1, 0x00aa, 0x00ba,
	0x00bf, 0x2310, 0x00ac, 0x00bd, 0x00bc, 0x00a1, 0x00ab, 0x00bb, 0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561,
	0x2562, 0x2556, 0x2555, 0x2563, 0x2551, 0x2557, 0x255d, 0x255c, 0x255b, 0x2510, 0x2514, 0x2534, 0x252c, 0x251c,
	0x2500, 0x253c, 0x255e, 0x255f, 0x255a, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256c, 0x2567, 0x2568, 0x2564,
	0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256b, 0x256a, 0x2518, 0x250c, 0x2588, 0x2584, 0x258c, 0x2590, 0x2580,
	0x03b1, 0x00df, 0x0393, 0x03c0, 0x03a3, 0x03c3, 0x00b5, 0x03c4, 0x03a6, 0x0398, 0x03a9, 0x03b4, 0x221e, 0x03c6,
	0x03b5, 0x2229, 0x2261, 0x00b1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00f7, 0x2248, 0x00b0, 0x2219, 0x00b7, 0x221a,
	0x207f, 0x00b2, 0x25a0, 0x00a0,
];

export const ANSI_CHARSET = 0;
export const DEFAULT_CHARSET = 1;
export const SYMBOL_CHARSET = 2;
export const OEM_CHARSET = 255;

export function decodeCharsetByte(code: number, charset: number): number {
	if (charset === OEM_CHARSET) return CP437[code & 0xff];
	if (charset === SYMBOL_CHARSET) return 0xf000 | (code & 0xff);
	if (code >= 0x80 && code < 0xa0) return CP1252_HIGH[code - 0x80];
	return code;
}

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface GlyphOutline {
	xs: Float32Array;
	ys: Float32Array;
	on: Uint8Array;
	ends: Uint16Array;
	xMin: number;
	yMin: number;
	xMax: number;
	yMax: number;
}

export interface BitmapGlyph {
	advance: number;
	w: number;
	h: number;
	// left: pen to bitmap left edge; top: baseline to bitmap top row (up is positive)
	left: number;
	top: number;
	bits: Uint8Array;
}

export interface BitmapStrike {
	ppem: number;
	height: number;
	ascent: number;
	internalLeading: number;
	externalLeading: number;
	avgWidth: number;
	maxWidth: number;
	glyphs: Map<number, BitmapGlyph>;
}

export interface RasterGlyph {
	w: number;
	h: number;
	left: number;
	top: number;
	alpha: Uint8Array;
}

// ---------------------------------------------------------------------------
// Base64 and VFNT byte codec
// ---------------------------------------------------------------------------

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
	const t = new Uint8Array(128).fill(255);
	for (let i = 0; i < 64; i++) t[B64_ALPHABET.charCodeAt(i)] = i;
	return t;
})();

export function decodeBase64(text: string): Uint8Array {
	let len = text.length;
	while (len > 0 && text.charCodeAt(len - 1) === 61) len--;
	const out = new Uint8Array(Math.floor((len * 3) / 4));
	let o = 0;
	let acc = 0;
	let bits = 0;
	for (let i = 0; i < len; i++) {
		const v = B64_LOOKUP[text.charCodeAt(i) & 127];
		if (v === 255) continue;
		acc = (acc << 6) | v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[o++] = (acc >> bits) & 0xff;
		}
	}
	return o === out.length ? out : out.subarray(0, o);
}

export function encodeBase64(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i += 3) {
		const a = bytes[i];
		const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
		const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
		const n = (a << 16) | (b << 8) | c;
		s += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63];
		s += i + 1 < bytes.length ? B64_ALPHABET[(n >> 6) & 63] : '=';
		s += i + 2 < bytes.length ? B64_ALPHABET[n & 63] : '=';
	}
	return s;
}

export class ByteWriter {
	private buf = new Uint8Array(1024);
	length = 0;

	private ensure(n: number): void {
		if (this.length + n <= this.buf.length) return;
		let cap = this.buf.length * 2;
		while (cap < this.length + n) cap *= 2;
		const next = new Uint8Array(cap);
		next.set(this.buf.subarray(0, this.length));
		this.buf = next;
	}

	u8(v: number): void {
		this.ensure(1);
		this.buf[this.length++] = v & 0xff;
	}

	u16be(v: number): void {
		this.u8(v >>> 8);
		this.u8(v);
	}

	u32be(v: number): void {
		this.u16be((v >>> 16) & 0xffff);
		this.u16be(v & 0xffff);
	}

	uv(v: number): void {
		let n = Math.max(0, Math.floor(v));
		while (n >= 0x80) {
			this.u8((n % 0x80) | 0x80);
			n = Math.floor(n / 0x80);
		}
		this.u8(n);
	}

	sv(v: number): void {
		const n = Math.round(v);
		this.uv(n >= 0 ? n * 2 : -n * 2 - 1);
	}

	str(s: string): void {
		const bytes = new TextEncoder().encode(s);
		this.uv(bytes.length);
		this.bytes(bytes);
	}

	bytes(b: Uint8Array): void {
		this.ensure(b.length);
		this.buf.set(b, this.length);
		this.length += b.length;
	}

	pad4(): void {
		while (this.length % 4 !== 0) this.u8(0);
	}

	toBytes(): Uint8Array {
		return this.buf.slice(0, this.length);
	}
}

export class ByteReader {
	pos = 0;
	readonly data: Uint8Array;

	constructor(data: Uint8Array, pos = 0) {
		this.data = data;
		this.pos = pos;
	}

	u8(): number {
		return this.data[this.pos++];
	}

	uv(): number {
		let result = 0;
		let mul = 1;
		for (;;) {
			const b = this.data[this.pos++];
			result += (b & 0x7f) * mul;
			if (b < 0x80) return result;
			mul *= 0x80;
		}
	}

	sv(): number {
		const n = this.uv();
		return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
	}

	str(): string {
		const n = this.uv();
		const s = new TextDecoder().decode(this.data.subarray(this.pos, this.pos + n));
		this.pos += n;
		return s;
	}

	bytes(n: number): Uint8Array {
		const b = this.data.subarray(this.pos, this.pos + n);
		this.pos += n;
		return b;
	}
}

// ---------------------------------------------------------------------------
// Font faces
// ---------------------------------------------------------------------------

export interface FaceMetrics {
	upem: number;
	winAscent: number;
	winDescent: number;
	hheaAscender: number;
	hheaDescender: number;
	hheaLineGap: number;
	typoAscender: number;
	typoDescender: number;
	typoLineGap: number;
	avgCharWidth: number;
	maxAdvance: number;
	xHeight: number;
	capHeight: number;
	underlinePosition: number;
	underlineThickness: number;
	strikeoutPosition: number;
	strikeoutSize: number;
	italicAngle: number;
	bbox: [number, number, number, number];
	panose: number[];
	fsSelection: number;
	fsType: number;
	firstChar: number;
	lastChar: number;
	defaultChar: number;
	breakChar: number;
}

export type FaceKind = 'outline' | 'bitmap';

export interface WinFontFaceInit {
	id: string;
	family: string;
	sourceFamily: string;
	style: string;
	fullName: string;
	weight: number;
	italic: boolean;
	kind: FaceKind;
	charset: number;
	pitchAndFamily: number;
	fixedPitch: boolean;
	metrics: FaceMetrics;
	numGlyphs: number;
	cmap: Map<number, number>;
	advances: Uint16Array;
	lsbs: Int16Array;
	kerning: Map<number, number>;
	strikes: BitmapStrike[];
	advanceOverride?: number;
	scaleX?: number;
	symbolCmap?: boolean;
	outlineSource?: (gid: number) => GlyphOutline | null;
	sourceBytes?: Uint8Array;
}

export class WinFontFace {
	id: string;
	family: string;
	sourceFamily: string;
	style: string;
	fullName: string;
	weight: number;
	italic: boolean;
	kind: FaceKind;
	charset: number;
	pitchAndFamily: number;
	fixedPitch: boolean;
	metrics: FaceMetrics;
	numGlyphs: number;
	cmap: Map<number, number>;
	advances: Uint16Array;
	lsbs: Int16Array;
	kerning: Map<number, number>;
	strikes: BitmapStrike[];
	advanceOverride: number;
	scaleX: number;
	symbolCmap: boolean;
	sourceBytes: Uint8Array | null;
	private readonly outlineSource: ((gid: number) => GlyphOutline | null) | null;
	private readonly outlineCache = new Map<number, GlyphOutline | null>();

	constructor(init: WinFontFaceInit) {
		this.id = init.id;
		this.family = init.family;
		this.sourceFamily = init.sourceFamily;
		this.style = init.style;
		this.fullName = init.fullName;
		this.weight = init.weight;
		this.italic = init.italic;
		this.kind = init.kind;
		this.charset = init.charset;
		this.pitchAndFamily = init.pitchAndFamily;
		this.fixedPitch = init.fixedPitch;
		this.metrics = init.metrics;
		this.numGlyphs = init.numGlyphs;
		this.cmap = init.cmap;
		this.advances = init.advances;
		this.lsbs = init.lsbs;
		this.kerning = init.kerning;
		this.strikes = init.strikes;
		this.advanceOverride = init.advanceOverride ?? 0;
		this.scaleX = init.scaleX ?? 1;
		this.symbolCmap = init.symbolCmap ?? false;
		this.outlineSource = init.outlineSource ?? null;
		this.sourceBytes = init.sourceBytes ?? null;
	}

	// glyph index for a UTF-16 code unit or code point, 0 when missing
	glyphIndex(code: number): number {
		const cmap = this.cmap;
		if (this.symbolCmap || this.charset === SYMBOL_CHARSET) {
			if (code < 0x100) {
				const g = cmap.get(0xf000 | code) ?? cmap.get(code);
				if (g !== undefined) return g;
			} else if (code >= 0xf000 && code <= 0xf0ff) {
				const g = cmap.get(code) ?? cmap.get(code & 0xff);
				if (g !== undefined) return g;
			}
		}
		if (this.kind === 'bitmap' && this.charset === OEM_CHARSET && code < 0x100) {
			// OEM raster fonts are addressed by raw code page bytes from ANSI calls
			return code;
		}
		const g = cmap.get(code);
		if (g !== undefined) return g;
		if (code >= 0x80 && code < 0xa0) {
			const g2 = cmap.get(CP1252_HIGH[code - 0x80]);
			if (g2 !== undefined) return g2;
		}
		if (code === 0xa0) return cmap.get(0x20) ?? 0;
		return 0;
	}

	hasGlyph(code: number): boolean {
		return this.glyphIndex(code) !== 0;
	}

	advanceUnits(gid: number): number {
		if (this.advanceOverride > 0) return this.advanceOverride;
		const a = this.advances;
		if (a.length === 0) return 0;
		return a[gid < a.length ? gid : a.length - 1];
	}

	outline(gid: number): GlyphOutline | null {
		if (!this.outlineSource) return null;
		if (this.outlineCache.has(gid)) return this.outlineCache.get(gid) ?? null;
		let o: GlyphOutline | null = null;
		try {
			o = this.outlineSource(gid);
		} catch {
			o = null;
		}
		this.outlineCache.set(gid, o);
		return o;
	}

	kern(left: number, right: number): number {
		return this.kerning.get(left * 65536 + right) ?? 0;
	}

	strikeFor(ppem: number): BitmapStrike | null {
		for (const s of this.strikes) if (s.ppem === ppem) return s;
		return null;
	}
}

// ---------------------------------------------------------------------------
// TrueType parsing
// ---------------------------------------------------------------------------

interface SfntTables {
	dv: DataView;
	bytes: Uint8Array;
	tables: Map<string, { off: number; len: number }>;
}

function tagAt(bytes: Uint8Array, off: number): string {
	return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
}

function readNameTable(t: SfntTables): Map<number, string> {
	const names = new Map<number, string>();
	const rec = t.tables.get('name');
	if (!rec) return names;
	const dv = t.dv;
	const base = rec.off;
	const count = dv.getUint16(base + 2);
	const strOff = base + dv.getUint16(base + 4);
	const score = new Map<number, number>();
	for (let i = 0; i < count; i++) {
		const r = base + 6 + i * 12;
		const platform = dv.getUint16(r);
		const encoding = dv.getUint16(r + 2);
		const lang = dv.getUint16(r + 4);
		const nameId = dv.getUint16(r + 6);
		const length = dv.getUint16(r + 8);
		const offset = dv.getUint16(r + 10);
		let s = '';
		let rank = 0;
		if (platform === 3 || platform === 0) {
			for (let k = 0; k + 1 < length; k += 2) s += String.fromCharCode(dv.getUint16(strOff + offset + k));
			rank = platform === 3 && (lang === 0x409 || encoding === 0) ? 3 : 2;
		} else if (platform === 1 && encoding === 0) {
			for (let k = 0; k < length; k++) s += String.fromCharCode(t.bytes[strOff + offset + k]);
			rank = 1;
		} else {
			continue;
		}
		if ((score.get(nameId) ?? 0) < rank) {
			score.set(nameId, rank);
			names.set(nameId, s);
		}
	}
	return names;
}

function readCmap(t: SfntTables): { map: Map<number, number>; symbol: boolean } {
	const map = new Map<number, number>();
	const rec = t.tables.get('cmap');
	if (!rec) return { map, symbol: false };
	const dv = t.dv;
	const base = rec.off;
	const n = dv.getUint16(base + 2);
	let best = -1;
	let bestRank = 0;
	let symbol = false;
	for (let i = 0; i < n; i++) {
		const platform = dv.getUint16(base + 4 + i * 8);
		const encoding = dv.getUint16(base + 6 + i * 8);
		const off = base + dv.getUint32(base + 8 + i * 8);
		const format = dv.getUint16(off);
		let rank = 0;
		if (platform === 3 && encoding === 10 && format === 12) rank = 6;
		else if (platform === 0 && format === 12) rank = 5;
		else if (platform === 3 && encoding === 1 && format === 4) rank = 4;
		else if (platform === 0 && format === 4) rank = 3;
		// symbol fonts carry a (3,0) table addressed by 0xf020..0xf0ff, which GDI prefers
		else if (platform === 3 && encoding === 0) rank = 7;
		else if (platform === 1 && encoding === 0 && (format === 0 || format === 6)) rank = 1;
		if (rank > bestRank) {
			bestRank = rank;
			best = off;
			symbol = platform === 3 && encoding === 0;
		}
	}
	if (best < 0) return { map, symbol: false };
	const format = dv.getUint16(best);
	if (format === 0) {
		for (let c = 0; c < 256; c++) {
			const g = t.bytes[best + 6 + c];
			if (g !== 0) map.set(c, g);
		}
	} else if (format === 4) {
		const segX2 = dv.getUint16(best + 6);
		const endOff = best + 14;
		const startOff = endOff + segX2 + 2;
		const deltaOff = startOff + segX2;
		const rangeOff = deltaOff + segX2;
		for (let s = 0; s < segX2; s += 2) {
			const end = dv.getUint16(endOff + s);
			const start = dv.getUint16(startOff + s);
			const delta = dv.getInt16(deltaOff + s);
			const ro = dv.getUint16(rangeOff + s);
			for (let c = start; c <= end && c !== 0xffff; c++) {
				let g: number;
				if (ro === 0) {
					g = (c + delta) & 0xffff;
				} else {
					const p = rangeOff + s + ro + (c - start) * 2;
					if (p + 1 >= t.bytes.length) continue;
					g = dv.getUint16(p);
					if (g !== 0) g = (g + delta) & 0xffff;
				}
				if (g !== 0) map.set(c, g);
			}
		}
	} else if (format === 6) {
		const first = dv.getUint16(best + 6);
		const count = dv.getUint16(best + 8);
		for (let i = 0; i < count; i++) {
			const g = dv.getUint16(best + 10 + i * 2);
			if (g !== 0) map.set(first + i, g);
		}
	} else if (format === 12) {
		const groups = dv.getUint32(best + 12);
		for (let i = 0; i < groups; i++) {
			const p = best + 16 + i * 12;
			const start = dv.getUint32(p);
			const end = Math.min(dv.getUint32(p + 4), start + 0x10000);
			const g0 = dv.getUint32(p + 8);
			for (let c = start; c <= end; c++) map.set(c, g0 + (c - start));
		}
	}
	return { map, symbol };
}

function readKern(t: SfntTables): Map<number, number> {
	const out = new Map<number, number>();
	const rec = t.tables.get('kern');
	if (!rec) return out;
	const dv = t.dv;
	const base = rec.off;
	if (dv.getUint16(base) !== 0) return out;
	const nTables = dv.getUint16(base + 2);
	let p = base + 4;
	for (let i = 0; i < nTables && p + 6 <= rec.off + rec.len; i++) {
		const length = dv.getUint16(p + 2);
		const coverage = dv.getUint16(p + 4);
		const format = coverage >> 8;
		if (format === 0 && (coverage & 1) !== 0 && (coverage & 4) === 0) {
			const nPairs = dv.getUint16(p + 6);
			for (let k = 0; k < nPairs; k++) {
				const q = p + 14 + k * 6;
				if (q + 6 > t.bytes.length) break;
				const v = dv.getInt16(q + 4);
				if (v !== 0) out.set(dv.getUint16(q) * 65536 + dv.getUint16(q + 2), v);
			}
		}
		p += Math.max(6, length);
	}
	return out;
}

function decodeGlyf(t: SfntTables, glyfOff: number, loca: Uint32Array, gid: number, depth: number): GlyphOutline | null {
	if (gid < 0 || gid + 1 >= loca.length || depth > 8) return null;
	const start = glyfOff + loca[gid];
	const end = glyfOff + loca[gid + 1];
	if (end <= start) return null;
	const dv = t.dv;
	const nC = dv.getInt16(start);
	if (nC >= 0) {
		const ends = new Uint16Array(nC);
		let p = start + 10;
		for (let i = 0; i < nC; i++) {
			ends[i] = dv.getUint16(p);
			p += 2;
		}
		const nPts = nC > 0 ? ends[nC - 1] + 1 : 0;
		p += 2 + dv.getUint16(p);
		const flags = new Uint8Array(nPts);
		for (let i = 0; i < nPts; ) {
			const f = t.bytes[p++];
			flags[i++] = f;
			if (f & 8) {
				let r = t.bytes[p++];
				while (r-- > 0 && i < nPts) flags[i++] = f;
			}
		}
		const xs = new Float32Array(nPts);
		const ys = new Float32Array(nPts);
		const on = new Uint8Array(nPts);
		let v = 0;
		for (let i = 0; i < nPts; i++) {
			const f = flags[i];
			if (f & 2) {
				const d = t.bytes[p++];
				v += f & 16 ? d : -d;
			} else if (!(f & 16)) {
				v += dv.getInt16(p);
				p += 2;
			}
			xs[i] = v;
			on[i] = f & 1;
		}
		v = 0;
		for (let i = 0; i < nPts; i++) {
			const f = flags[i];
			if (f & 4) {
				const d = t.bytes[p++];
				v += f & 32 ? d : -d;
			} else if (!(f & 32)) {
				v += dv.getInt16(p);
				p += 2;
			}
			ys[i] = v;
		}
		return finishOutline(xs, ys, on, ends);
	}
	const parts: GlyphOutline[] = [];
	let p = start + 10;
	for (;;) {
		const flags = dv.getUint16(p);
		const child = dv.getUint16(p + 2);
		p += 4;
		let dx = 0;
		let dy = 0;
		if (flags & 1) {
			if (flags & 2) {
				dx = dv.getInt16(p);
				dy = dv.getInt16(p + 2);
			}
			p += 4;
		} else {
			if (flags & 2) {
				dx = dv.getInt8(p);
				dy = dv.getInt8(p + 1);
			}
			p += 2;
		}
		let a = 1;
		let b = 0;
		let c = 0;
		let d = 1;
		if (flags & 8) {
			a = d = dv.getInt16(p) / 16384;
			p += 2;
		} else if (flags & 0x40) {
			a = dv.getInt16(p) / 16384;
			d = dv.getInt16(p + 2) / 16384;
			p += 4;
		} else if (flags & 0x80) {
			a = dv.getInt16(p) / 16384;
			b = dv.getInt16(p + 2) / 16384;
			c = dv.getInt16(p + 4) / 16384;
			d = dv.getInt16(p + 6) / 16384;
			p += 8;
		}
		const sub = decodeGlyf(t, glyfOff, loca, child, depth + 1);
		if (sub) {
			const n = sub.xs.length;
			const xs = new Float32Array(n);
			const ys = new Float32Array(n);
			for (let i = 0; i < n; i++) {
				xs[i] = a * sub.xs[i] + c * sub.ys[i] + dx;
				ys[i] = b * sub.xs[i] + d * sub.ys[i] + dy;
			}
			parts.push({ ...sub, xs, ys });
		}
		if (!(flags & 0x20)) break;
	}
	return mergeOutlines(parts);
}

export function finishOutline(xs: Float32Array, ys: Float32Array, on: Uint8Array, ends: Uint16Array): GlyphOutline | null {
	if (xs.length === 0) return null;
	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;
	for (let i = 0; i < xs.length; i++) {
		if (xs[i] < xMin) xMin = xs[i];
		if (xs[i] > xMax) xMax = xs[i];
		if (ys[i] < yMin) yMin = ys[i];
		if (ys[i] > yMax) yMax = ys[i];
	}
	return { xs, ys, on, ends, xMin, yMin, xMax, yMax };
}

export function mergeOutlines(parts: GlyphOutline[]): GlyphOutline | null {
	if (parts.length === 0) return null;
	if (parts.length === 1) return parts[0];
	let nPts = 0;
	let nC = 0;
	for (const o of parts) {
		nPts += o.xs.length;
		nC += o.ends.length;
	}
	const xs = new Float32Array(nPts);
	const ys = new Float32Array(nPts);
	const on = new Uint8Array(nPts);
	const ends = new Uint16Array(nC);
	let pi = 0;
	let ci = 0;
	for (const o of parts) {
		xs.set(o.xs, pi);
		ys.set(o.ys, pi);
		on.set(o.on, pi);
		for (let k = 0; k < o.ends.length; k++) ends[ci++] = o.ends[k] + pi;
		pi += o.xs.length;
	}
	return finishOutline(xs, ys, on, ends);
}

function readEmbeddedStrikes(t: SfntTables): BitmapStrike[] {
	const eblc = t.tables.get('EBLC');
	const ebdt = t.tables.get('EBDT');
	if (!eblc || !ebdt) return [];
	const dv = t.dv;
	const base = eblc.off;
	const numSizes = dv.getUint32(base + 4);
	const strikes: BitmapStrike[] = [];
	for (let s = 0; s < numSizes; s++) {
		const r = base + 8 + s * 48;
		const arrOff = base + dv.getUint32(r);
		const nSub = dv.getUint32(r + 8);
		const ascender = dv.getInt8(r + 16);
		const descender = dv.getInt8(r + 17);
		const widthMax = dv.getUint8(r + 18);
		const ppemY = dv.getUint8(r + 45);
		const bitDepth = dv.getUint8(r + 46);
		if (bitDepth !== 1) continue;
		const glyphs = new Map<number, BitmapGlyph>();
		for (let k = 0; k < nSub; k++) {
			const e = arrOff + k * 8;
			const first = dv.getUint16(e);
			const last = dv.getUint16(e + 2);
			const sub = arrOff + dv.getUint32(e + 4);
			const indexFormat = dv.getUint16(sub);
			const imageFormat = dv.getUint16(sub + 2);
			const imageBase = ebdt.off + dv.getUint32(sub + 4);
			const entries: Array<[number, number, number]> = [];
			let big: number[] | null = null;
			if (indexFormat === 1 || indexFormat === 3) {
				const w = indexFormat === 1 ? 4 : 2;
				for (let g = first; g <= last; g++) {
					const q = sub + 8 + (g - first) * w;
					const o0 = w === 4 ? dv.getUint32(q) : dv.getUint16(q);
					const o1 = w === 4 ? dv.getUint32(q + w) : dv.getUint16(q + w);
					if (o1 > o0) entries.push([g, imageBase + o0, o1 - o0]);
				}
			} else if (indexFormat === 2 || indexFormat === 5) {
				const imageSize = dv.getUint32(sub + 8);
				big = [];
				for (let i = 0; i < 8; i++) big.push(i === 2 || i === 3 || i === 5 || i === 6 ? dv.getInt8(sub + 12 + i) : dv.getUint8(sub + 12 + i));
				if (indexFormat === 2) {
					for (let g = first; g <= last; g++) entries.push([g, imageBase + (g - first) * imageSize, imageSize]);
				} else {
					const n = dv.getUint32(sub + 20);
					for (let i = 0; i < n; i++) entries.push([dv.getUint16(sub + 24 + i * 2), imageBase + i * imageSize, imageSize]);
				}
			} else if (indexFormat === 4) {
				const n = dv.getUint32(sub + 8);
				for (let i = 0; i < n; i++) {
					const q = sub + 12 + i * 4;
					const o0 = dv.getUint16(q + 2);
					const o1 = dv.getUint16(q + 6);
					if (o1 > o0) entries.push([dv.getUint16(q), imageBase + o0, o1 - o0]);
				}
			}
			for (const [gid, off] of entries) {
				let h: number;
				let w: number;
				let bx: number;
				let by: number;
				let adv: number;
				let p = off;
				if (imageFormat === 1 || imageFormat === 2) {
					h = dv.getUint8(p);
					w = dv.getUint8(p + 1);
					bx = dv.getInt8(p + 2);
					by = dv.getInt8(p + 3);
					adv = dv.getUint8(p + 4);
					p += 5;
				} else if (imageFormat === 6 || imageFormat === 7) {
					h = dv.getUint8(p);
					w = dv.getUint8(p + 1);
					bx = dv.getInt8(p + 2);
					by = dv.getInt8(p + 3);
					adv = dv.getUint8(p + 4);
					p += 8;
				} else if (imageFormat === 5 && big) {
					[h, w, bx, by, adv] = big;
				} else {
					continue;
				}
				const stride = (w + 7) >> 3;
				const bits = new Uint8Array(stride * h);
				const bitAligned = imageFormat === 2 || imageFormat === 5 || imageFormat === 7;
				for (let y = 0; y < h; y++) {
					for (let x = 0; x < w; x++) {
						let set: boolean;
						if (bitAligned) {
							const bit = y * w + x;
							set = (t.bytes[p + (bit >> 3)] & (0x80 >> (bit & 7))) !== 0;
						} else {
							set = (t.bytes[p + y * stride + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
						}
						if (set) bits[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
					}
				}
				glyphs.set(gid, { advance: adv, w, h, left: bx, top: by, bits });
			}
		}
		strikes.push({
			ppem: ppemY,
			height: ascender - descender,
			ascent: ascender,
			internalLeading: Math.max(0, ascender - descender - ppemY),
			externalLeading: 0,
			avgWidth: 0,
			maxWidth: widthMax,
			glyphs,
		});
	}
	return strikes;
}

export function parseTrueType(bytes: Uint8Array, idPrefix = 'ttf'): WinFontFace[] {
	if (bytes.length < 12) return [];
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (tagAt(bytes, 0) === 'ttcf') {
		const n = dv.getUint32(8);
		const out: WinFontFace[] = [];
		for (let i = 0; i < n; i++) {
			const f = parseSfntAt(bytes, dv, dv.getUint32(12 + i * 4), `${idPrefix}#${i}`);
			if (f) out.push(f);
		}
		return out;
	}
	const f = parseSfntAt(bytes, dv, 0, idPrefix);
	return f ? [f] : [];
}

function parseSfntAt(bytes: Uint8Array, dv: DataView, off: number, id: string): WinFontFace | null {
	const version = dv.getUint32(off);
	if (version !== 0x0001_0000 && version !== 0x7472_7565) return null;
	const numTables = dv.getUint16(off + 4);
	const tables = new Map<string, { off: number; len: number }>();
	for (let i = 0; i < numTables; i++) {
		const r = off + 12 + i * 16;
		tables.set(tagAt(bytes, r), { off: dv.getUint32(r + 8), len: dv.getUint32(r + 12) });
	}
	const t: SfntTables = { dv, bytes, tables };
	const head = tables.get('head');
	const hhea = tables.get('hhea');
	const maxp = tables.get('maxp');
	if (!head || !hhea || !maxp) return null;
	const upem = dv.getUint16(head.off + 18);
	const bbox: [number, number, number, number] = [
		dv.getInt16(head.off + 36),
		dv.getInt16(head.off + 38),
		dv.getInt16(head.off + 40),
		dv.getInt16(head.off + 42),
	];
	const macStyle = dv.getUint16(head.off + 44);
	const locFormat = dv.getInt16(head.off + 50);
	const numGlyphs = dv.getUint16(maxp.off + 4);
	const hheaAscender = dv.getInt16(hhea.off + 4);
	const hheaDescender = dv.getInt16(hhea.off + 6);
	const hheaLineGap = dv.getInt16(hhea.off + 8);
	const maxAdvance = dv.getUint16(hhea.off + 10);
	const numHMetrics = dv.getUint16(hhea.off + 34);
	const advances = new Uint16Array(numGlyphs);
	const lsbs = new Int16Array(numGlyphs);
	const hmtx = tables.get('hmtx');
	if (hmtx) {
		let last = 0;
		for (let g = 0; g < numGlyphs; g++) {
			if (g < numHMetrics) {
				last = dv.getUint16(hmtx.off + g * 4);
				lsbs[g] = dv.getInt16(hmtx.off + g * 4 + 2);
			} else {
				const q = hmtx.off + numHMetrics * 4 + (g - numHMetrics) * 2;
				lsbs[g] = q + 2 <= bytes.length ? dv.getInt16(q) : 0;
			}
			advances[g] = last;
		}
	}
	const names = readNameTable(t);
	const { map: cmap, symbol } = readCmap(t);
	const os2 = tables.get('OS/2');
	const post = tables.get('post');
	let weight = macStyle & 1 ? 700 : 400;
	let fsSelection = (macStyle & 1 ? 0x20 : 0) | (macStyle & 2 ? 1 : 0);
	let fsType = 0;
	let avgCharWidth = 0;
	let typoAscender = hheaAscender;
	let typoDescender = hheaDescender;
	let typoLineGap = hheaLineGap;
	let winAscent = hheaAscender;
	let winDescent = -hheaDescender;
	let strikeoutSize = Math.round(upem / 20);
	let strikeoutPosition = Math.round(upem * 0.26);
	let xHeight = Math.round(upem * 0.5);
	let capHeight = Math.round(upem * 0.7);
	let firstChar = 0x20;
	let lastChar = 0xff;
	let defaultChar = 0;
	let breakChar = 0x20;
	let panose = new Array<number>(10).fill(0);
	let codePages = 1;
	if (os2) {
		const o = os2.off;
		const v = dv.getUint16(o);
		avgCharWidth = dv.getInt16(o + 2);
		weight = dv.getUint16(o + 4);
		fsType = dv.getUint16(o + 8);
		strikeoutSize = dv.getInt16(o + 26);
		strikeoutPosition = dv.getInt16(o + 28);
		panose = Array.from(bytes.subarray(o + 32, o + 42));
		fsSelection = dv.getUint16(o + 62);
		firstChar = dv.getUint16(o + 64);
		lastChar = dv.getUint16(o + 66);
		typoAscender = dv.getInt16(o + 68);
		typoDescender = dv.getInt16(o + 70);
		typoLineGap = dv.getInt16(o + 72);
		winAscent = dv.getUint16(o + 74);
		winDescent = dv.getUint16(o + 76);
		if (v >= 1 && os2.len >= 86) codePages = dv.getUint32(o + 78);
		if (v >= 2 && os2.len >= 96) {
			xHeight = dv.getInt16(o + 86);
			capHeight = dv.getInt16(o + 88);
			defaultChar = dv.getUint16(o + 90);
			breakChar = dv.getUint16(o + 92);
		}
	}
	let italicAngle = 0;
	let underlinePosition = -Math.round(upem / 10);
	let underlineThickness = Math.round(upem / 20);
	let isFixed = false;
	if (post) {
		italicAngle = dv.getInt32(post.off + 4) / 65536;
		underlinePosition = dv.getInt16(post.off + 8);
		underlineThickness = dv.getInt16(post.off + 10);
		isFixed = dv.getUint32(post.off + 12) !== 0;
	}
	if (avgCharWidth <= 0) {
		let sum = 0;
		let n = 0;
		for (const g of cmap.values()) {
			if (advances[g] > 0) {
				sum += advances[g];
				n++;
			}
		}
		avgCharWidth = n > 0 ? Math.round(sum / n) : Math.round(upem / 2);
	}
	const glyf = tables.get('glyf');
	const locaRec = tables.get('loca');
	let outlineSource: ((gid: number) => GlyphOutline | null) | undefined;
	if (glyf && locaRec) {
		const loca = new Uint32Array(numGlyphs + 1);
		for (let i = 0; i <= numGlyphs; i++) {
			loca[i] = locFormat === 0 ? dv.getUint16(locaRec.off + i * 2) * 2 : dv.getUint32(locaRec.off + i * 4);
		}
		outlineSource = (gid: number) => decodeGlyf(t, glyf.off, loca, gid, 0);
	}
	const strikes = readEmbeddedStrikes(t);
	const family = names.get(1) || names.get(16) || 'Unknown';
	const style = names.get(2) || 'Regular';
	const isSymbol = symbol || (codePages & 0x8000_0000) !== 0;
	const familyBits = panose[0] === 2 ? (panose[1] >= 11 ? 0x20 : panose[1] >= 2 ? 0x10 : 0x20) : panose[0] === 5 ? 0x50 : 0x20;
	const fixedPitch = isFixed || panose[3] === 9;
	return new WinFontFace({
		id,
		family,
		sourceFamily: family,
		style,
		fullName: names.get(4) || `${family} ${style}`,
		weight,
		italic: (fsSelection & 1) !== 0 || (macStyle & 2) !== 0,
		kind: outlineSource ? 'outline' : 'bitmap',
		charset: isSymbol ? SYMBOL_CHARSET : ANSI_CHARSET,
		pitchAndFamily: (fixedPitch ? 0x30 : familyBits) | (fixedPitch ? 1 : 2),
		fixedPitch,
		metrics: {
			upem,
			winAscent,
			winDescent,
			hheaAscender,
			hheaDescender,
			hheaLineGap,
			typoAscender,
			typoDescender,
			typoLineGap,
			avgCharWidth,
			maxAdvance,
			xHeight,
			capHeight,
			underlinePosition,
			underlineThickness,
			strikeoutPosition,
			strikeoutSize,
			italicAngle,
			bbox,
			panose,
			fsSelection,
			fsType,
			firstChar,
			lastChar,
			defaultChar,
			breakChar,
		},
		numGlyphs,
		cmap,
		advances,
		lsbs,
		kerning: readKern(t),
		strikes,
		symbolCmap: symbol,
		outlineSource,
		sourceBytes: bytes,
	});
}

// ---------------------------------------------------------------------------
// Windows raster fonts (.fon NE containers and bare .fnt resources)
// ---------------------------------------------------------------------------

interface FntResource {
	face: string;
	weight: number;
	italic: boolean;
	charset: number;
	pitchAndFamily: number;
	fixedPitch: boolean;
	firstChar: number;
	lastChar: number;
	defaultChar: number;
	breakChar: number;
	points: number;
	strike: BitmapStrike;
}

function parseFnt(bytes: Uint8Array, off: number): FntResource | null {
	if (off + 118 > bytes.length) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const version = dv.getUint16(off, true);
	if (version !== 0x200 && version !== 0x300) return null;
	const type = dv.getUint16(off + 66, true);
	if (type & 1) return null;
	const points = dv.getUint16(off + 68, true);
	const ascent = dv.getUint16(off + 74, true);
	const internalLeading = dv.getUint16(off + 76, true);
	const externalLeading = dv.getUint16(off + 78, true);
	const italic = bytes[off + 80] !== 0;
	const weight = dv.getUint16(off + 83, true);
	const charset = bytes[off + 85];
	const pixWidth = dv.getUint16(off + 86, true);
	const pixHeight = dv.getUint16(off + 88, true);
	const pitchAndFamily = bytes[off + 90];
	const avgWidth = dv.getUint16(off + 91, true);
	const maxWidth = dv.getUint16(off + 93, true);
	const firstChar = bytes[off + 95];
	const lastChar = bytes[off + 96];
	const defaultChar = bytes[off + 97];
	const breakChar = bytes[off + 98];
	const faceOff = dv.getUint32(off + 105, true);
	let face = '';
	for (let p = off + faceOff; p < bytes.length && bytes[p] !== 0 && face.length < 64; p++) face += String.fromCharCode(bytes[p]);
	const tableOff = off + (version === 0x200 ? 118 : 148);
	const entry = version === 0x200 ? 4 : 6;
	const glyphs = new Map<number, BitmapGlyph>();
	for (let c = firstChar; c <= lastChar; c++) {
		const q = tableOff + (c - firstChar) * entry;
		if (q + entry > bytes.length) break;
		const w = dv.getUint16(q, true);
		const go = off + (version === 0x200 ? dv.getUint16(q + 2, true) : dv.getUint32(q + 2, true));
		const stride = (w + 7) >> 3;
		const bits = new Uint8Array(stride * pixHeight);
		// fnt bitmaps are stored as columns of 8 pixel wide bytes, top to bottom
		for (let col = 0; col < stride; col++) {
			for (let y = 0; y < pixHeight; y++) {
				const p = go + col * pixHeight + y;
				bits[y * stride + col] = p < bytes.length ? bytes[p] : 0;
			}
		}
		glyphs.set(c, { advance: w, w, h: pixHeight, left: 0, top: ascent, bits });
	}
	return {
		face,
		weight,
		italic,
		charset,
		pitchAndFamily,
		fixedPitch: (pitchAndFamily & 1) === 0 || pixWidth !== 0,
		firstChar,
		lastChar,
		defaultChar: firstChar + defaultChar,
		breakChar: firstChar + breakChar,
		points,
		strike: {
			ppem: pixHeight - internalLeading,
			height: pixHeight,
			ascent,
			internalLeading,
			externalLeading,
			avgWidth,
			maxWidth,
			glyphs,
		},
	};
}

// groups the RT_FONT resources of a .fon by face, weight and slant
export function parseFon(bytes: Uint8Array, idPrefix = 'fon'): WinFontFace[] {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const res: FntResource[] = [];
	if (bytes.length > 0x40 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
		const ne = dv.getUint32(0x3c, true);
		if (ne + 0x40 > bytes.length || bytes[ne] !== 0x4e || bytes[ne + 1] !== 0x45) return [];
		let p = ne + dv.getUint16(ne + 0x24, true);
		const shift = dv.getUint16(p, true);
		p += 2;
		for (;;) {
			const typeId = dv.getUint16(p, true);
			if (typeId === 0) break;
			const count = dv.getUint16(p + 2, true);
			p += 8;
			for (let i = 0; i < count; i++) {
				if (typeId === 0x8008) {
					const fnt = parseFnt(bytes, dv.getUint16(p, true) << shift);
					if (fnt) res.push(fnt);
				}
				p += 12;
			}
		}
	} else {
		const fnt = parseFnt(bytes, 0);
		if (fnt) res.push(fnt);
	}
	const groups = new Map<string, FntResource[]>();
	for (const r of res) {
		const key = `${r.face}|${r.weight >= 600 ? 700 : 400}|${r.italic ? 1 : 0}|${r.charset}`;
		const list = groups.get(key) ?? [];
		list.push(r);
		groups.set(key, list);
	}
	const out: WinFontFace[] = [];
	let n = 0;
	for (const list of groups.values()) {
		list.sort((a, b) => a.strike.height - b.strike.height);
		out.push(bitmapFaceFromFnt(list, `${idPrefix}#${n++}`));
	}
	return out;
}

export function bitmapFaceFromFnt(list: FntResource[], id: string): WinFontFace {
	const r0 = list[0];
	const cmap = new Map<number, number>();
	for (let c = r0.firstChar; c <= r0.lastChar; c++) {
		const u = decodeCharsetByte(c, r0.charset);
		if (u !== 0xfffd && !cmap.has(u)) cmap.set(u, c);
		if (c >= 0x80 && c < 0xa0 && !cmap.has(c)) cmap.set(c, c);
	}
	const style = `${r0.weight >= 600 ? 'Bold' : 'Regular'}${r0.italic ? ' Italic' : ''}`.replace('Regular Italic', 'Italic');
	const big = list[list.length - 1].strike;
	return new WinFontFace({
		id,
		family: r0.face,
		sourceFamily: r0.face,
		style,
		fullName: r0.face,
		weight: r0.weight,
		italic: r0.italic,
		kind: 'bitmap',
		charset: r0.charset,
		pitchAndFamily: (r0.pitchAndFamily & 0xf0) | (r0.fixedPitch ? 1 : 2),
		fixedPitch: r0.fixedPitch,
		metrics: {
			upem: big.ppem,
			winAscent: big.ascent,
			winDescent: big.height - big.ascent,
			hheaAscender: big.ascent,
			hheaDescender: big.ascent - big.height,
			hheaLineGap: big.externalLeading,
			typoAscender: big.ascent,
			typoDescender: big.ascent - big.height,
			typoLineGap: big.externalLeading,
			avgCharWidth: big.avgWidth,
			maxAdvance: big.maxWidth,
			xHeight: 0,
			capHeight: 0,
			underlinePosition: -1,
			underlineThickness: 1,
			strikeoutPosition: 0,
			strikeoutSize: 1,
			italicAngle: 0,
			bbox: [0, big.ascent - big.height, big.maxWidth, big.ascent],
			panose: new Array<number>(10).fill(0),
			fsSelection: 0,
			fsType: 0,
			firstChar: r0.firstChar,
			lastChar: r0.lastChar,
			defaultChar: r0.defaultChar,
			breakChar: r0.breakChar,
		},
		numGlyphs: 256,
		cmap,
		advances: new Uint16Array(0),
		lsbs: new Int16Array(0),
		kerning: new Map(),
		strikes: list.map((r) => r.strike),
	});
}

// ---------------------------------------------------------------------------
// VFNT: the compact table format bundled under src/nt/fonts/
// ---------------------------------------------------------------------------

const VFNT_MAGIC = 0x56464e31;

function encodeOutline(w: ByteWriter, o: GlyphOutline | null): void {
	if (!o) {
		w.uv(0);
		return;
	}
	w.uv(o.ends.length);
	let prevEnd = -1;
	for (let i = 0; i < o.ends.length; i++) {
		w.uv(o.ends[i] - prevEnd - 1);
		prevEnd = o.ends[i];
	}
	let px = 0;
	let py = 0;
	for (let i = 0; i < o.xs.length; i++) {
		const x = Math.round(o.xs[i]);
		const y = Math.round(o.ys[i]);
		// low bit of the x delta carries the on-curve flag
		const dx = x - px;
		w.uv((dx >= 0 ? dx * 2 : -dx * 2 - 1) * 2 + (o.on[i] ? 1 : 0));
		w.sv(y - py);
		px = x;
		py = y;
	}
}

function decodeOutline(r: ByteReader): GlyphOutline | null {
	const nC = r.uv();
	if (nC === 0) return null;
	const ends = new Uint16Array(nC);
	let prev = -1;
	for (let i = 0; i < nC; i++) {
		prev = prev + 1 + r.uv();
		ends[i] = prev;
	}
	const n = prev + 1;
	const xs = new Float32Array(n);
	const ys = new Float32Array(n);
	const on = new Uint8Array(n);
	let x = 0;
	let y = 0;
	for (let i = 0; i < n; i++) {
		const v = r.uv();
		on[i] = v & 1;
		const z = Math.floor(v / 2);
		x += z % 2 === 0 ? z / 2 : -(z + 1) / 2;
		y += r.sv();
		xs[i] = x;
		ys[i] = y;
	}
	return finishOutline(xs, ys, on, ends);
}

export function encodeVfnt(faces: WinFontFace[]): Uint8Array {
	const w = new ByteWriter();
	w.u32be(VFNT_MAGIC);
	w.uv(faces.length);
	for (const f of faces) {
		const m = f.metrics;
		w.str(f.id);
		w.str(f.family);
		w.str(f.sourceFamily);
		w.str(f.style);
		w.str(f.fullName);
		w.uv(f.weight);
		w.uv((f.italic ? 1 : 0) | (f.kind === 'bitmap' ? 2 : 0) | (f.fixedPitch ? 4 : 0) | (f.symbolCmap ? 8 : 0));
		w.uv(f.charset);
		w.uv(f.pitchAndFamily);
		for (const v of [
			m.upem,
			m.winAscent,
			m.winDescent,
			m.hheaAscender,
			m.hheaDescender,
			m.hheaLineGap,
			m.typoAscender,
			m.typoDescender,
			m.typoLineGap,
			m.avgCharWidth,
			m.maxAdvance,
			m.xHeight,
			m.capHeight,
			m.underlinePosition,
			m.underlineThickness,
			m.strikeoutPosition,
			m.strikeoutSize,
			Math.round(m.italicAngle * 1000),
			...m.bbox,
			m.fsSelection,
			m.fsType,
			m.firstChar,
			m.lastChar,
			m.defaultChar,
			m.breakChar,
			f.advanceOverride,
			Math.round(f.scaleX * 10000),
		]) {
			w.sv(v);
		}
		for (let i = 0; i < 10; i++) w.u8(m.panose[i] ?? 0);
		w.uv(f.numGlyphs);
		const cm = [...f.cmap.entries()].sort((a, b) => a[0] - b[0]);
		w.uv(cm.length);
		let pc = 0;
		let pg = 0;
		for (const [c, g] of cm) {
			w.uv(c - pc);
			w.sv(g - pg);
			pc = c;
			pg = g;
		}
		const hasOutlines = f.kind === 'outline';
		w.uv(hasOutlines ? f.numGlyphs : 0);
		if (hasOutlines) {
			for (let g = 0; g < f.numGlyphs; g++) {
				w.uv(f.advances[g] ?? 0);
				w.sv(f.lsbs[g] ?? 0);
				const gw = new ByteWriter();
				encodeOutline(gw, f.outline(g));
				const gb = gw.toBytes();
				w.uv(gb.length);
				w.bytes(gb);
			}
		}
		const kp = [...f.kerning.entries()].sort((a, b) => a[0] - b[0]);
		w.uv(kp.length);
		let pk = 0;
		for (const [k, v] of kp) {
			w.uv(k - pk);
			w.sv(v);
			pk = k;
		}
		w.uv(f.strikes.length);
		for (const s of f.strikes) {
			w.uv(s.ppem);
			w.uv(s.height);
			w.sv(s.ascent);
			w.uv(s.internalLeading);
			w.uv(s.externalLeading);
			w.uv(s.avgWidth);
			w.uv(s.maxWidth);
			const gl = [...s.glyphs.entries()].sort((a, b) => a[0] - b[0]);
			w.uv(gl.length);
			let pgid = 0;
			for (const [gid, g] of gl) {
				w.uv(gid - pgid);
				pgid = gid;
				w.uv(g.advance);
				w.uv(g.w);
				w.uv(g.h);
				w.sv(g.left);
				w.sv(g.top);
				w.bytes(g.bits.subarray(0, ((g.w + 7) >> 3) * g.h));
			}
		}
	}
	return w.toBytes();
}

export function decodeVfnt(bytes: Uint8Array): WinFontFace[] {
	const r = new ByteReader(bytes);
	const magic = ((r.u8() << 24) | (r.u8() << 16) | (r.u8() << 8) | r.u8()) >>> 0;
	if (magic !== VFNT_MAGIC) throw new Error('not a VFNT table');
	const count = r.uv();
	const out: WinFontFace[] = [];
	for (let fi = 0; fi < count; fi++) {
		const id = r.str();
		const family = r.str();
		const sourceFamily = r.str();
		const style = r.str();
		const fullName = r.str();
		const weight = r.uv();
		const flags = r.uv();
		const charset = r.uv();
		const pitchAndFamily = r.uv();
		const v: number[] = [];
		for (let i = 0; i < 30; i++) v.push(r.sv());
		const panose: number[] = [];
		for (let i = 0; i < 10; i++) panose.push(r.u8());
		const numGlyphs = r.uv();
		const cmap = new Map<number, number>();
		const nc = r.uv();
		let c = 0;
		let g = 0;
		for (let i = 0; i < nc; i++) {
			c += r.uv();
			g += r.sv();
			cmap.set(c, g);
		}
		const nOut = r.uv();
		const advances = new Uint16Array(nOut);
		const lsbs = new Int16Array(nOut);
		const glyphOffsets = new Uint32Array(nOut);
		for (let i = 0; i < nOut; i++) {
			advances[i] = r.uv();
			lsbs[i] = r.sv();
			const len = r.uv();
			glyphOffsets[i] = r.pos;
			r.pos += len;
		}
		const kerning = new Map<number, number>();
		const nk = r.uv();
		let k = 0;
		for (let i = 0; i < nk; i++) {
			k += r.uv();
			kerning.set(k, r.sv());
		}
		const strikes: BitmapStrike[] = [];
		const ns = r.uv();
		for (let i = 0; i < ns; i++) {
			const ppem = r.uv();
			const height = r.uv();
			const ascent = r.sv();
			const internalLeading = r.uv();
			const externalLeading = r.uv();
			const avgWidth = r.uv();
			const maxWidth = r.uv();
			const glyphs = new Map<number, BitmapGlyph>();
			const ng = r.uv();
			let gid = 0;
			for (let j = 0; j < ng; j++) {
				gid += r.uv();
				const advance = r.uv();
				const gw = r.uv();
				const gh = r.uv();
				const left = r.sv();
				const top = r.sv();
				const bits = r.bytes(((gw + 7) >> 3) * gh);
				glyphs.set(gid, { advance, w: gw, h: gh, left, top, bits });
			}
			strikes.push({ ppem, height, ascent, internalLeading, externalLeading, avgWidth, maxWidth, glyphs });
		}
		const data = bytes;
		out.push(
			new WinFontFace({
				id,
				family,
				sourceFamily,
				style,
				fullName,
				weight,
				italic: (flags & 1) !== 0,
				kind: flags & 2 ? 'bitmap' : 'outline',
				fixedPitch: (flags & 4) !== 0,
				symbolCmap: (flags & 8) !== 0,
				charset,
				pitchAndFamily,
				metrics: {
					upem: v[0],
					winAscent: v[1],
					winDescent: v[2],
					hheaAscender: v[3],
					hheaDescender: v[4],
					hheaLineGap: v[5],
					typoAscender: v[6],
					typoDescender: v[7],
					typoLineGap: v[8],
					avgCharWidth: v[9],
					maxAdvance: v[10],
					xHeight: v[11],
					capHeight: v[12],
					underlinePosition: v[13],
					underlineThickness: v[14],
					strikeoutPosition: v[15],
					strikeoutSize: v[16],
					italicAngle: v[17] / 1000,
					bbox: [v[18], v[19], v[20], v[21]],
					panose,
					fsSelection: v[22],
					fsType: v[23],
					firstChar: v[24],
					lastChar: v[25],
					defaultChar: v[26],
					breakChar: v[27],
				},
				advanceOverride: v[28],
				scaleX: v[29] / 10000,
				numGlyphs,
				cmap,
				advances,
				lsbs,
				kerning,
				strikes,
				outlineSource:
					nOut > 0 ? (gid: number) => (gid < nOut ? decodeOutline(new ByteReader(data, glyphOffsets[gid])) : null) : undefined,
			}),
		);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Rasterizer
// ---------------------------------------------------------------------------

export interface GlyphTransform {
	xx: number;
	xy: number;
	yx: number;
	yy: number;
}

export const IDENTITY_TRANSFORM: GlyphTransform = { xx: 1, xy: 0, yx: 0, yy: 1 };

export interface PathSink {
	moveTo(x: number, y: number): void;
	lineTo(x: number, y: number): void;
	quadTo(cx: number, cy: number, x: number, y: number): void;
	close(): void;
}

// walks TrueType contours (implied on-curve midpoints included) in the given space
export function walkOutline(o: GlyphOutline, mapX: (x: number, y: number) => number, mapY: (x: number, y: number) => number, sink: PathSink): void {
	let start = 0;
	for (let c = 0; c < o.ends.length; c++) {
		const end = o.ends[c];
		const n = end - start + 1;
		if (n >= 2) {
			const px = (i: number) => mapX(o.xs[start + (i % n)], o.ys[start + (i % n)]);
			const py = (i: number) => mapY(o.xs[start + (i % n)], o.ys[start + (i % n)]);
			const isOn = (i: number) => o.on[start + (i % n)] !== 0;
			let first = -1;
			for (let i = 0; i < n; i++) {
				if (isOn(i)) {
					first = i;
					break;
				}
			}
			let sx: number;
			let sy: number;
			if (first < 0) {
				sx = (px(0) + px(1)) / 2;
				sy = (py(0) + py(1)) / 2;
				first = 0;
			} else {
				sx = px(first);
				sy = py(first);
			}
			sink.moveTo(sx, sy);
			let cx = 0;
			let cy = 0;
			let haveCtrl = false;
			const startIdx = first;
			for (let k = 1; k <= n; k++) {
				const i = startIdx + k;
				const x = px(i);
				const y = py(i);
				if (isOn(i)) {
					if (haveCtrl) sink.quadTo(cx, cy, x, y);
					else sink.lineTo(x, y);
					haveCtrl = false;
				} else if (haveCtrl) {
					const mx = (cx + x) / 2;
					const my = (cy + y) / 2;
					sink.quadTo(cx, cy, mx, my);
					cx = x;
					cy = y;
				} else {
					cx = x;
					cy = y;
					haveCtrl = true;
				}
			}
			if (haveCtrl) sink.quadTo(cx, cy, sx, sy);
			sink.close();
		}
		start = end + 1;
	}
}

class CoverageAccumulator implements PathSink {
	readonly a: Float32Array;
	private lx = 0;
	private ly = 0;
	private sx = 0;
	private sy = 0;
	readonly w: number;
	readonly h: number;

	constructor(w: number, h: number) {
		this.w = w;
		this.h = h;
		this.a = new Float32Array(w * h + w + 4);
	}

	moveTo(x: number, y: number): void {
		this.lx = this.sx = x;
		this.ly = this.sy = y;
	}

	lineTo(x: number, y: number): void {
		this.line(this.lx, this.ly, x, y);
		this.lx = x;
		this.ly = y;
	}

	quadTo(cx: number, cy: number, x: number, y: number): void {
		const ddx = this.lx - 2 * cx + x;
		const ddy = this.ly - 2 * cy + y;
		const dev = Math.sqrt(ddx * ddx + ddy * ddy);
		const n = Math.min(24, Math.max(1, Math.ceil(Math.sqrt(dev * 3))));
		const x0 = this.lx;
		const y0 = this.ly;
		for (let i = 1; i <= n; i++) {
			const t = i / n;
			const mt = 1 - t;
			this.lineTo(mt * mt * x0 + 2 * mt * t * cx + t * t * x, mt * mt * y0 + 2 * mt * t * cy + t * t * y);
		}
	}

	close(): void {
		if (this.lx !== this.sx || this.ly !== this.sy) this.lineTo(this.sx, this.sy);
	}

	// signed area accumulation (the font-rs scheme): each edge deposits its exact
	// area contribution, a running sum across each row yields coverage
	private line(x0p: number, y0p: number, x1p: number, y1p: number): void {
		if (Math.abs(y0p - y1p) < 1e-6) return;
		let dir: number;
		let ax: number;
		let ay: number;
		let bx: number;
		let by: number;
		if (y0p < y1p) {
			dir = 1;
			ax = x0p;
			ay = y0p;
			bx = x1p;
			by = y1p;
		} else {
			dir = -1;
			ax = x1p;
			ay = y1p;
			bx = x0p;
			by = y0p;
		}
		const dxdy = (bx - ax) / (by - ay);
		let x = ax;
		let yStart = Math.floor(ay);
		if (ay < 0) {
			x -= ay * dxdy;
			yStart = 0;
		}
		const yEnd = Math.min(this.h, Math.ceil(by));
		const w = this.w;
		const a = this.a;
		for (let y = yStart; y < yEnd; y++) {
			const line = y * w;
			const dy = Math.min(y + 1, by) - Math.max(y, ay);
			const xnext = x + dxdy * dy;
			const d = dy * dir;
			const x0 = x < xnext ? x : xnext;
			const x1 = x < xnext ? xnext : x;
			const x0f = Math.floor(x0);
			const x0i = Math.max(0, x0f);
			const x1c = Math.ceil(x1);
			const x1i = Math.min(w, x1c);
			if (x1i <= x0i + 1) {
				const xmf = 0.5 * (x + xnext) - x0i;
				a[line + x0i] += d - d * xmf;
				a[line + x0i + 1] += d * xmf;
			} else {
				const s = 1 / (x1 - x0);
				const fx0 = x0 - x0f;
				const a0 = 0.5 * s * (1 - fx0) * (1 - fx0);
				const fx1 = x1 - x1c + 1;
				const am = 0.5 * s * fx1 * fx1;
				a[line + x0i] += d * a0;
				if (x1i === x0i + 2) {
					a[line + x0i + 1] += d * (1 - a0 - am);
				} else {
					const a1 = s * (1.5 - fx0);
					a[line + x0i + 1] += d * (a1 - a0);
					for (let xi = x0i + 2; xi < x1i - 1; xi++) a[line + xi] += d * s;
					const a2 = a1 + (x1i - x0i - 3) * s;
					a[line + x1i - 1] += d * (1 - a2 - am);
				}
				a[line + x1i] += d * am;
			}
			x = xnext;
		}
	}

	coverage(): Float32Array {
		const n = this.w * this.h;
		const out = new Float32Array(n);
		let acc = 0;
		for (let i = 0; i < n; i++) {
			acc += this.a[i];
			const v = Math.abs(acc);
			out[i] = v > 1 ? 1 : v;
		}
		return out;
	}
}

export function outlineBounds(o: GlyphOutline, scale: number, tf: GlyphTransform): { left: number; top: number; right: number; bottom: number } {
	const wasmResult = wasmOutlineBounds(o, scale, tf);
	if (wasmResult) return wasmResult;
	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (let i = 0; i < o.xs.length; i++) {
		const x = (tf.xx * o.xs[i] + tf.xy * o.ys[i]) * scale;
		const y = (tf.yx * o.xs[i] + tf.yy * o.ys[i]) * scale;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	return { left: Math.floor(minX), right: Math.ceil(maxX), top: Math.ceil(maxY), bottom: Math.floor(minY) };
}

export type CanvasGlyphRasterizer = (o: GlyphOutline, scale: number, tf: GlyphTransform, w: number, h: number, left: number, top: number) => Uint8Array | null;

let canvasRasterizer: CanvasGlyphRasterizer | null = null;

// lets a browser host hand large anti-aliased glyphs to Canvas2D; positions and
// advances still come from the engine, so only the coverage source changes
export function setCanvasGlyphRasterizer(fn: CanvasGlyphRasterizer | null): void {
	canvasRasterizer = fn;
}

export function rasterizeOutline(o: GlyphOutline, scale: number, tf: GlyphTransform, mono: boolean, embolden: number): RasterGlyph {
	if (mono || !canvasRasterizer) {
		const wasmResult = wasmRasterizeOutline(o, scale, tf, mono, embolden);
		if (wasmResult) return wasmResult;
	}
	const b = outlineBounds(o, scale, tf);
	const left = b.left;
	const top = b.top;
	const w = Math.max(1, b.right - b.left + 2 + embolden);
	const h = Math.max(1, b.top - b.bottom + 1);
	let alpha: Uint8Array | null = null;
	if (!mono && canvasRasterizer && h >= 20) alpha = canvasRasterizer(o, scale, tf, w, h, left, top);
	if (!alpha) {
		const wasmResult = wasmRasterizeOutline(o, scale, tf, mono, embolden);
		if (wasmResult) return wasmResult;
		const acc = new CoverageAccumulator(w, h);
		walkOutline(
			o,
			(x, y) => (tf.xx * x + tf.xy * y) * scale - left,
			(x, y) => top - (tf.yx * x + tf.yy * y) * scale,
			acc,
		);
		const cov = acc.coverage();
		alpha = new Uint8Array(w * h);
		if (mono) {
			for (let i = 0; i < cov.length; i++) alpha[i] = cov[i] >= 0.5 ? 255 : 0;
			applyDropoutControl(cov, alpha, w, h);
		} else {
			for (let i = 0; i < cov.length; i++) alpha[i] = Math.round(cov[i] * 255);
		}
	}
	if (embolden > 0) {
		for (let y = 0; y < h; y++) {
			const row = y * w;
			for (let x = w - 1; x >= 0; x--) {
				let m = alpha[row + x];
				for (let k = 1; k <= embolden && x - k >= 0; k++) m = Math.max(m, alpha[row + x - k]);
				alpha[row + x] = m;
			}
		}
	}
	return { w, h, left, top, alpha };
}

// keeps thin stems visible in aliased text, like TrueType scan conversion
// dropout control: a run of partial coverage that never reaches the threshold
// still turns on its strongest pixel
function applyDropoutControl(cov: Float32Array, alpha: Uint8Array, w: number, h: number): void {
	for (let y = 0; y < h; y++) {
		let x = 0;
		while (x < w) {
			if (cov[y * w + x] <= 0.12) {
				x++;
				continue;
			}
			let best = x;
			let any = false;
			let sum = 0;
			while (x < w && cov[y * w + x] > 0.12) {
				const v = cov[y * w + x];
				sum += v;
				if (alpha[y * w + x]) any = true;
				if (v > cov[y * w + best]) best = x;
				x++;
			}
			if (!any && sum >= 0.3 && !columnLit(alpha, w, h, best, y)) alpha[y * w + best] = 255;
		}
	}
	for (let x = 0; x < w; x++) {
		let y = 0;
		while (y < h) {
			if (cov[y * w + x] <= 0.12) {
				y++;
				continue;
			}
			let best = y;
			let any = false;
			let sum = 0;
			while (y < h && cov[y * w + x] > 0.12) {
				const v = cov[y * w + x];
				sum += v;
				if (alpha[y * w + x]) any = true;
				if (v > cov[best * w + x]) best = y;
				y++;
			}
			if (!any && sum >= 0.3 && !rowLit(alpha, w, x, best)) alpha[best * w + x] = 255;
		}
	}
}

function columnLit(alpha: Uint8Array, w: number, h: number, x: number, y: number): boolean {
	return (y > 0 && alpha[(y - 1) * w + x] !== 0) || (y + 1 < h && alpha[(y + 1) * w + x] !== 0);
}

function rowLit(alpha: Uint8Array, w: number, x: number, y: number): boolean {
	return (x > 0 && alpha[y * w + x - 1] !== 0) || (x + 1 < w && alpha[y * w + x + 1] !== 0);
}

export function bitmapGlyphToRaster(g: BitmapGlyph, scale: number, embolden: number, shear: number): RasterGlyph {
	const wasmResult = wasmBitmapGlyphToRaster(g, scale, embolden, shear);
	if (wasmResult) return wasmResult;
	const stride = (g.w + 7) >> 3;
	const extra = shear > 0 ? Math.ceil(g.h * scale * shear) : 0;
	const w = Math.max(1, g.w * scale + embolden + extra);
	const h = Math.max(1, g.h * scale);
	const alpha = new Uint8Array(w * h);
	for (let y = 0; y < h; y++) {
		const sy = Math.floor(y / scale);
		const shift = shear > 0 ? Math.round((h - 1 - y) * shear) : 0;
		for (let x = 0; x < g.w * scale; x++) {
			const sx = Math.floor(x / scale);
			if (g.bits[sy * stride + (sx >> 3)] & (0x80 >> (sx & 7))) {
				for (let k = 0; k <= embolden; k++) alpha[y * w + x + k + shift] = 255;
			}
		}
	}
	return { w, h, left: g.left * scale, top: g.top * scale, alpha };
}

// ---------------------------------------------------------------------------
// Eras, families and LOGFONT realization
// ---------------------------------------------------------------------------

export type FontEra = 'win31' | 'win9x' | 'nt4' | 'win2k' | 'winxp' | 'win7';

const ERA_RANK: Record<FontEra, number> = { win31: 0, win9x: 1, nt4: 2, win2k: 3, winxp: 4, win7: 5 };

export function fontEraForProfile(profile: string | null | undefined): FontEra {
	switch ((profile ?? '').toLowerCase()) {
		case 'win30':
		case 'win31':
		case 'win3':
		case 'win16':
		case 'winnt31':
		case 'winnt351':
			return 'win31';
		case 'win95':
		case 'win98':
		case 'winme':
			return 'win9x';
		case 'winnt4':
			return 'nt4';
		case 'win2k':
		case 'win2000':
			return 'win2k';
		case 'winxp':
		case 'win2003':
			return 'winxp';
		case 'winvista':
		case 'win7':
		case 'win8':
		case 'win81':
		case 'win10':
		case 'win11':
			return 'win7';
		default:
			return 'win2k';
	}
}

export function eraAtLeast(era: FontEra, min: FontEra): boolean {
	return ERA_RANK[era] >= ERA_RANK[min];
}

// the first era whose stock install carries each bundled family
export const FAMILY_FIRST_ERA: Record<string, FontEra> = {
	System: 'win31',
	Fixedsys: 'win31',
	Terminal: 'win31',
	'MS Sans Serif': 'win31',
	Courier: 'win31',
	'Small Fonts': 'win31',
	Symbol: 'win31',
	Arial: 'win31',
	'Times New Roman': 'win31',
	'Courier New': 'win31',
	Wingdings: 'win31',
	Marlett: 'win9x',
	Tahoma: 'win9x',
	Webdings: 'win9x',
	'Wingdings 2': 'win9x',
	'Wingdings 3': 'win9x',
	'Lucida Console': 'win9x',
	'Trebuchet MS': 'win2k',
	'Franklin Gothic Medium': 'win2k',
	'Segoe UI': 'win7',
	'Segoe UI Symbol': 'win7',
	Consolas: 'win7',
	Calibri: 'win7',
};

const SYMBOL_FAMILIES = new Set(['marlett', 'wingdings', 'wingdings 2', 'wingdings 3', 'webdings', 'symbol', 'segoe ui symbol']);

interface AliasResult {
	family: string;
	weight?: number;
	fromShellDlg?: boolean;
}

function aliasFamily(lower: string, era: FontEra): AliasResult | null {
	switch (lower) {
		case 'ms shell dlg':
		case 'microsoft sans serif':
			return { family: 'MS Sans Serif', fromShellDlg: true };
		case 'ms shell dlg 2':
			return eraAtLeast(era, 'win2k') ? { family: 'Tahoma' } : { family: 'MS Sans Serif', fromShellDlg: true };
		case 'helv':
		case 'ms sans serif':
			return { family: 'MS Sans Serif' };
		case 'helvetica':
		case 'arial unicode ms':
		case 'arial narrow':
		case 'arial mt':
		case 'swiss':
		case 'comic sans ms':
		case 'century gothic':
		case 'microsoft yahei':
		case 'simsun':
		case 'ms ui gothic':
		case 'gulim':
		case 'mingliu':
			return { family: 'Arial' };
		case 'arial black':
		case 'impact':
			return { family: 'Arial', weight: 900 };
		case 'tms rmn':
		case 'ms serif':
		case 'times':
		case 'roman':
		case 'georgia':
		case 'cambria':
		case 'constantia':
		case 'book antiqua':
		case 'palatino linotype':
		case 'garamond':
		case 'century schoolbook':
			return { family: 'Times New Roman' };
		case 'verdana':
		case 'lucida sans':
		case 'lucida sans unicode':
			return { family: 'Tahoma' };
		case 'segoe ui semibold':
			return { family: 'Segoe UI', weight: 600 };
		case 'segoe ui light':
		case 'segoe ui semilight':
			return { family: 'Segoe UI', weight: 300 };
		case 'segoe ui black':
			return { family: 'Segoe UI', weight: 900 };
		case 'segoe ui emoji':
		case 'segoe mdl2 assets':
		case 'segoe fluent icons':
		case 'segoe ui historic':
			return { family: 'Segoe UI Symbol' };
		case 'calibri light':
		case 'candara':
		case 'corbel':
			return { family: 'Calibri' };
		case 'cascadia code':
		case 'cascadia mono':
			return { family: 'Consolas' };
		case 'modern':
		case 'script':
			return { family: 'Arial' };
		default:
			break;
	}
	if (lower.startsWith('segoe ui variable')) return { family: 'Segoe UI' };
	if (lower.startsWith('fixedsys')) return { family: 'Fixedsys' };
	if (lower.startsWith('franklin gothic')) return { family: 'Franklin Gothic Medium' };
	if (lower.startsWith('trebuchet')) return { family: 'Trebuchet MS' };
	return null;
}

// what the font mapper substitutes when a family is missing from the era
const ERA_SUBSTITUTE: Record<string, string[]> = {
	'Segoe UI': ['Tahoma', 'Arial'],
	Calibri: ['Arial'],
	Consolas: ['Lucida Console', 'Courier New'],
	'Lucida Console': ['Courier New'],
	Tahoma: ['Arial'],
	'Trebuchet MS': ['Arial'],
	'Franklin Gothic Medium': ['Arial'],
	'Segoe UI Symbol': ['Arial'],
};

export interface LogFontSpec {
	height: number;
	width?: number;
	escapement?: number;
	orientation?: number;
	weight?: number;
	italic?: boolean;
	underline?: boolean;
	strikeOut?: boolean;
	charSet?: number;
	outPrecision?: number;
	clipPrecision?: number;
	quality?: number;
	pitchAndFamily?: number;
	faceName: string;
}

export interface WinTextMetrics {
	tmHeight: number;
	tmAscent: number;
	tmDescent: number;
	tmInternalLeading: number;
	tmExternalLeading: number;
	tmAveCharWidth: number;
	tmMaxCharWidth: number;
	tmWeight: number;
	tmOverhang: number;
	tmDigitizedAspectX: number;
	tmDigitizedAspectY: number;
	tmFirstChar: number;
	tmLastChar: number;
	tmDefaultChar: number;
	tmBreakChar: number;
	tmItalic: boolean;
	tmUnderlined: boolean;
	tmStruckOut: boolean;
	tmPitchAndFamily: number;
	tmCharSet: number;
	faceName: string;
}

export interface AbcWidth {
	a: number;
	b: number;
	c: number;
}

export interface TextMeasure {
	width: number;
	advances: number[];
}

export class RealizedFont {
	readonly face: WinFontFace;
	readonly faceName: string;
	readonly era: FontEra;
	readonly mono: boolean;
	readonly tm: WinTextMetrics;
	// em size in device pixels; for bitmap faces the chosen strike's em
	readonly ppem: number;
	readonly scale: number;
	readonly scaleX: number;
	readonly strike: BitmapStrike | null;
	readonly strikeScale: number;
	readonly boldSim: number;
	readonly italicSim: number;
	readonly underline: boolean;
	readonly strikeOut: boolean;
	readonly fallback: RealizedFont | null;
	private readonly advanceCache = new Map<number, number>();
	private readonly glyphCache = new Map<number, RasterGlyph | null>();

	constructor(
		face: WinFontFace,
		faceName: string,
		lf: LogFontSpec,
		era: FontEra,
		boldSim: boolean,
		italicSim: boolean,
		fallback: RealizedFont | null,
	) {
		this.face = face;
		this.faceName = faceName;
		this.era = era;
		this.underline = lf.underline === true;
		this.strikeOut = lf.strikeOut === true;
		this.fallback = fallback;
		const m = face.metrics;
		const quality = lf.quality ?? 0;
		if (face.kind === 'bitmap') {
			const pick = pickStrike(face.strikes, lf.height);
			this.strike = pick.strike;
			this.strikeScale = pick.scale;
			const s = pick.strike;
			const k = pick.scale;
			this.ppem = (s.height - s.internalLeading) * k;
			this.scale = 1;
			this.scaleX = 1;
			this.boldSim = boldSim ? 1 : 0;
			this.italicSim = italicSim ? 0.25 : 0;
			this.mono = true;
			const avgW = s.avgWidth > 0 ? s.avgWidth : averageStrikeWidth(s);
			this.tm = {
				tmHeight: s.height * k,
				tmAscent: s.ascent * k,
				tmDescent: (s.height - s.ascent) * k,
				tmInternalLeading: s.internalLeading * k,
				tmExternalLeading: s.externalLeading * k,
				tmAveCharWidth: avgW * k,
				tmMaxCharWidth: s.maxWidth * k + this.boldSim,
				tmWeight: boldSim ? 700 : face.weight,
				tmOverhang: this.boldSim + (italicSim ? Math.floor((s.height * k - 1) / 2) : 0),
				tmDigitizedAspectX: 96,
				tmDigitizedAspectY: 96,
				tmFirstChar: m.firstChar,
				tmLastChar: m.lastChar,
				tmDefaultChar: m.defaultChar,
				tmBreakChar: m.breakChar,
				tmItalic: italicSim || face.italic,
				tmUnderlined: this.underline,
				tmStruckOut: this.strikeOut,
				tmPitchAndFamily: (face.pitchAndFamily & 0xf0) | (face.fixedPitch ? 0 : 1),
				tmCharSet: face.charset,
				faceName,
			};
			return;
		}
		const cellUnits = m.winAscent + m.winDescent;
		let ppem: number;
		let cellHeight = 0;
		if (lf.height < 0) ppem = -lf.height;
		else if (lf.height > 0) {
			cellHeight = lf.height;
			ppem = (lf.height * m.upem) / cellUnits;
		} else {
			cellHeight = 16;
			ppem = (16 * m.upem) / cellUnits;
		}
		ppem = Math.max(1, Math.min(2048, ppem));
		this.ppem = ppem;
		this.scale = ppem / m.upem;
		const s = this.scale;
		const naturalAvg = m.avgCharWidth * s * face.scaleX;
		this.scaleX = lf.width && lf.width > 0 && naturalAvg > 0 ? (lf.width / naturalAvg) * face.scaleX : face.scaleX;
		const rounded = Math.round(ppem);
		const strike = Math.abs(rounded - ppem) < 0.01 && this.scaleX === face.scaleX ? face.strikeFor(rounded) : null;
		this.strike = strike;
		this.strikeScale = 1;
		this.boldSim = boldSim ? Math.max(1, Math.round(ppem / 24)) : 0;
		this.italicSim = italicSim ? 0.2 : 0;
		let mono: boolean;
		if (quality === 3) mono = true;
		else if (quality === 4 || quality === 5 || quality === 6) mono = !eraAtLeast(era, 'win2k');
		else if (eraAtLeast(era, 'win7')) mono = false;
		else if (eraAtLeast(era, 'win2k')) mono = ppem < 15;
		else mono = true;
		this.mono = mono;
		const ascent = Math.round(m.winAscent * s);
		const descent = cellHeight > 0 ? cellHeight - ascent : Math.round(m.winDescent * s);
		const height = ascent + descent;
		const lineGapUnits = m.hheaLineGap - (cellUnits - (m.hheaAscender - m.hheaDescender));
		const isSymbol = face.charset === SYMBOL_CHARSET;
		this.tm = {
			tmHeight: height,
			tmAscent: ascent,
			tmDescent: descent,
			tmInternalLeading: Math.max(0, height - Math.round(ppem)),
			tmExternalLeading: Math.max(0, Math.round(lineGapUnits * s)),
			tmAveCharWidth: Math.max(1, Math.round(m.avgCharWidth * s * this.scaleX)),
			tmMaxCharWidth: Math.max(1, Math.round((face.advanceOverride || m.maxAdvance) * s * this.scaleX)) + this.boldSim,
			tmWeight: boldSim ? 700 : face.weight,
			tmOverhang: 0,
			tmDigitizedAspectX: 96,
			tmDigitizedAspectY: 96,
			tmFirstChar: isSymbol ? 0x20 : Math.max(0x1e, Math.min(m.firstChar, 0x20)),
			tmLastChar: isSymbol ? 0xff : Math.max(0xff, Math.min(m.lastChar, 0xfffc)),
			tmDefaultChar: isSymbol ? 0x20 : 0x1f,
			tmBreakChar: 0x20,
			tmItalic: italicSim || face.italic,
			tmUnderlined: this.underline,
			tmStruckOut: this.strikeOut,
			tmPitchAndFamily: (face.pitchAndFamily & 0xf0) | (face.fixedPitch ? 0 : 1) | 0x02 | 0x04,
			tmCharSet: face.charset,
			faceName,
		};
	}

	get isTrueType(): boolean {
		return this.face.kind === 'outline';
	}

	glyphIndex(code: number): number {
		return this.face.glyphIndex(code);
	}

	// resolves a character to the font that draws it: the face itself, or the
	// linked symbol face when the face lacks the character (font linking)
	resolve(code: number): { font: RealizedFont; gid: number } {
		const gid = this.face.glyphIndex(code);
		if (gid !== 0 || !this.fallback || code < 0x2000) return { font: this, gid };
		const fg = this.fallback.face.glyphIndex(code);
		return fg !== 0 ? { font: this.fallback, gid: fg } : { font: this, gid };
	}

	glyphAdvance(gid: number): number {
		const hit = this.advanceCache.get(gid);
		if (hit !== undefined) return hit;
		let adv: number;
		if (this.face.kind === 'bitmap') {
			const s = this.strike as BitmapStrike;
			const g = s.glyphs.get(gid) ?? s.glyphs.get(this.face.metrics.defaultChar);
			adv = (g ? g.advance : s.avgWidth) * this.strikeScale + this.boldSim;
		} else {
			const sg = this.strike?.glyphs.get(gid);
			adv = sg ? sg.advance : Math.round(this.face.advanceUnits(gid) * this.scale * this.scaleX);
			adv += this.boldSim;
		}
		this.advanceCache.set(gid, adv);
		return adv;
	}

	charAdvance(code: number): number {
		const r = this.resolve(code);
		return r.font.glyphAdvance(r.gid);
	}

	measure(text: string, glyphIndices = false): TextMeasure {
		const advances: number[] = new Array(text.length);
		let width = 0;
		for (let i = 0; i < text.length; i++) {
			const code = text.charCodeAt(i);
			const adv = glyphIndices ? this.glyphAdvance(code) : this.charAdvance(code);
			advances[i] = adv;
			width += adv;
		}
		return { width, advances };
	}

	abc(gid: number): AbcWidth {
		const adv = this.glyphAdvance(gid);
		const g = this.glyph(gid);
		if (!g || g.w === 0) return { a: 0, b: 1, c: adv - 1 };
		// trim the transparent padding columns the rasterizer leaves around ink
		let minX = g.w;
		let maxX = -1;
		for (let y = 0; y < g.h; y++) {
			for (let x = 0; x < g.w; x++) {
				if (g.alpha[y * g.w + x] !== 0) {
					if (x < minX) minX = x;
					if (x > maxX) maxX = x;
				}
			}
		}
		if (maxX < 0) return { a: 0, b: 1, c: adv - 1 };
		const a = g.left + minX;
		const b = maxX - minX + 1;
		return { a, b, c: adv - a - b };
	}

	glyph(gid: number): RasterGlyph | null {
		if (this.glyphCache.has(gid)) return this.glyphCache.get(gid) ?? null;
		const r = this.rasterGlyph(gid, null);
		if (this.glyphCache.size > 2048) this.glyphCache.clear();
		this.glyphCache.set(gid, r);
		return r;
	}

	rasterGlyph(gid: number, matrix: GlyphTransform | null, forceMono?: boolean): RasterGlyph | null {
		const face = this.face;
		if (face.kind === 'bitmap') {
			const s = this.strike as BitmapStrike;
			const g = s.glyphs.get(gid) ?? s.glyphs.get(face.metrics.defaultChar);
			if (!g) return null;
			return bitmapGlyphToRaster(g, this.strikeScale, this.boldSim, this.italicSim);
		}
		const mono = forceMono ?? this.mono;
		if (mono && !matrix && this.strike && this.boldSim === 0 && this.italicSim === 0) {
			const sg = this.strike.glyphs.get(gid);
			if (sg) return bitmapGlyphToRaster(sg, 1, 0, 0);
		}
		const o = face.outline(gid);
		if (!o) return null;
		const tf: GlyphTransform = {
			xx: this.scaleX,
			xy: this.italicSim,
			yx: 0,
			yy: 1,
		};
		const full = matrix ? multiplyTransform(matrix, tf) : tf;
		return rasterizeOutline(o, this.scale, full, mono, this.boldSim);
	}

	kerningPairs(): Array<{ first: number; second: number; amount: number }> {
		const face = this.face;
		if (face.kerning.size === 0) return [];
		const reverse = new Map<number, number>();
		for (const [code, gid] of face.cmap) {
			if (code > 0xffff) continue;
			if (!reverse.has(gid)) reverse.set(gid, code);
		}
		const out: Array<{ first: number; second: number; amount: number }> = [];
		for (const [key, v] of face.kerning) {
			const l = reverse.get(Math.floor(key / 65536));
			const r = reverse.get(key % 65536);
			if (l === undefined || r === undefined) continue;
			const amount = Math.round(v * this.scale * this.scaleX);
			if (amount !== 0) out.push({ first: l, second: r, amount });
		}
		out.sort((a, b) => a.first - b.first || a.second - b.second);
		return out;
	}
}

export function multiplyTransform(a: GlyphTransform, b: GlyphTransform): GlyphTransform {
	return {
		xx: a.xx * b.xx + a.xy * b.yx,
		xy: a.xx * b.xy + a.xy * b.yy,
		yx: a.yx * b.xx + a.yy * b.yx,
		yy: a.yx * b.xy + a.yy * b.yy,
	};
}

function averageStrikeWidth(s: BitmapStrike): number {
	let sum = 0;
	let n = 0;
	for (let c = 0x61; c <= 0x7a; c++) {
		const g = s.glyphs.get(c);
		if (g) {
			sum += g.advance;
			n++;
		}
	}
	return n > 0 ? Math.round(sum / n) : s.maxWidth;
}

// GDI raster font matching: the largest strike that fits the request, the
// smallest when none fits, and integer multiples for large requests
function pickStrike(strikes: BitmapStrike[], lfHeight: number): { strike: BitmapStrike; scale: number } {
	const sorted = strikes;
	if (lfHeight === 0) {
		const def = sorted.find((s) => s.height >= 13) ?? sorted[sorted.length - 1];
		return { strike: def, scale: 1 };
	}
	const byEm = lfHeight < 0;
	const want = Math.abs(lfHeight);
	const size = (s: BitmapStrike) => (byEm ? s.height - s.internalLeading : s.height);
	let best: BitmapStrike | null = null;
	for (const s of sorted) if (size(s) <= want && (!best || size(s) > size(best))) best = s;
	if (!best) best = sorted[0];
	const largest = sorted[sorted.length - 1];
	if (best === largest && want >= size(largest) * 2) {
		return { strike: largest, scale: Math.min(8, Math.floor(want / size(largest))) };
	}
	return { strike: best, scale: 1 };
}

// ---------------------------------------------------------------------------
// Registry and per-process font context
// ---------------------------------------------------------------------------

const bundledFaces: WinFontFace[] = [];
const bundledByFamily = new Map<string, WinFontFace[]>();
let bundleGeneration = 0;

export function registerBundledFaces(faces: WinFontFace[]): void {
	for (const f of faces) {
		if (bundledFaces.some((b) => b.id === f.id)) continue;
		bundledFaces.push(f);
		const key = f.family.toLowerCase();
		const list = bundledByFamily.get(key) ?? [];
		list.push(f);
		bundledByFamily.set(key, list);
	}
	bundleGeneration++;
}

export function getBundledFaces(): readonly WinFontFace[] {
	return bundledFaces;
}

export function fontEngineReady(): boolean {
	return bundledFaces.length > 0;
}

export interface FontEnumEntry {
	family: string;
	fullName: string;
	style: string;
	fontType: number;
	charset: number;
	pitchAndFamily: number;
	weight: number;
	italic: boolean;
	font: RealizedFont;
	lfHeight: number;
}

export interface TextSurface {
	width: number;
	height: number;
	rgba: Uint8ClampedArray | Uint8Array;
}

export interface TextClip {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface DrawTextRunOptions {
	color: readonly [number, number, number];
	dx?: readonly number[] | null;
	glyphIndices?: boolean;
	underlineIndex?: number;
}

export const RASTER_FONTTYPE = 1;
export const TRUETYPE_FONTTYPE = 4;

export class FontContext {
	era: FontEra = 'win2k';
	private readonly privateFaces: WinFontFace[] = [];
	private readonly resources = new Map<string, WinFontFace[]>();
	private nextMemHandle = 0x4646_0010;
	private readonly cache = new Map<string, RealizedFont | null>();
	private cacheGeneration = -1;

	setEra(era: FontEra): void {
		if (this.era === era) return;
		this.era = era;
		this.cache.clear();
	}

	private facesOf(lowerFamily: string): WinFontFace[] {
		const priv = this.privateFaces.filter((f) => f.family.toLowerCase() === lowerFamily);
		if (priv.length > 0) return priv;
		return bundledByFamily.get(lowerFamily) ?? [];
	}

	private availableInEra(family: string): boolean {
		if (this.privateFaces.some((f) => f.family === family)) return true;
		const first = FAMILY_FIRST_ERA[family];
		return first === undefined || eraAtLeast(this.era, first);
	}

	private defaultFamily(lf: LogFontSpec): string {
		const cs = lf.charSet ?? 0;
		const pf = lf.pitchAndFamily ?? 0;
		if (cs === SYMBOL_CHARSET) return 'Symbol';
		if (cs === OEM_CHARSET) return 'Terminal';
		if ((pf & 3) === 1 || (pf & 0xf0) === 0x30) return 'Courier New';
		if ((pf & 0xf0) === 0x10) return 'Times New Roman';
		if ((pf & 0xf0) === 0x20) return 'Arial';
		return this.era === 'win31' ? 'System' : 'Arial';
	}

	resolveFamily(lf: LogFontSpec): { family: string; weight?: number; reportName: string } {
		const raw = (lf.faceName || '').replace(/\0.*$/, '').trim();
		const lower = raw.toLowerCase();
		if (!lower) {
			const fam = this.defaultFamily(lf);
			return { family: fam, reportName: fam };
		}
		const priv = this.privateFaces.find((f) => f.family.toLowerCase() === lower);
		if (priv) return { family: priv.family, reportName: priv.family };
		const alias = aliasFamily(lower, this.era);
		let family: string;
		let weight: number | undefined;
		let reportName = raw;
		if (alias) {
			family = alias.family;
			weight = alias.weight;
			if (alias.fromShellDlg && eraAtLeast(this.era, 'win2k')) {
				const want = Math.abs(lf.height);
				if (want > 32) family = 'Arial';
				reportName = 'Microsoft Sans Serif';
			} else if (!alias.fromShellDlg) {
				reportName = family;
			}
		} else {
			const known = bundledByFamily.get(lower);
			family = known && known.length > 0 ? known[0].family : this.defaultFamily({ ...lf, charSet: lf.charSet === SYMBOL_CHARSET ? 0 : lf.charSet });
			reportName = known && known.length > 0 ? family : raw;
		}
		if (!SYMBOL_FAMILIES.has(family.toLowerCase()) && !this.availableInEra(family)) {
			const subs = ERA_SUBSTITUTE[family] ?? ['Arial'];
			family = subs.find((s) => this.availableInEra(s)) ?? 'Arial';
			reportName = family;
		}
		return { family, weight, reportName };
	}

	realize(lf: LogFontSpec): RealizedFont | null {
		if (this.cacheGeneration !== bundleGeneration) {
			this.cache.clear();
			this.cacheGeneration = bundleGeneration;
		}
		const key = [
			lf.faceName,
			lf.height | 0,
			lf.width ?? 0,
			lf.weight ?? 0,
			lf.italic ? 1 : 0,
			lf.underline ? 1 : 0,
			lf.strikeOut ? 1 : 0,
			lf.charSet ?? 0,
			lf.quality ?? 0,
			lf.pitchAndFamily ?? 0,
		].join('|');
		if (this.cache.has(key)) return this.cache.get(key) ?? null;
		const r = this.realizeUncached(lf);
		if (this.cache.size > 512) this.cache.clear();
		this.cache.set(key, r);
		return r;
	}

	private realizeUncached(lf: LogFontSpec): RealizedFont | null {
		const res = this.resolveFamily(lf);
		let faces = this.facesOf(res.family.toLowerCase());
		if (faces.length === 0) faces = this.facesOf('arial');
		if (faces.length === 0) return null;
		const wantWeight = res.weight ?? (lf.weight && lf.weight > 0 ? lf.weight : 400);
		const wantItalic = lf.italic === true;
		let best = faces[0];
		let bestScore = Infinity;
		for (const f of faces) {
			const score = Math.abs(f.weight - wantWeight) + (f.italic !== wantItalic ? 1000 : 0);
			if (score < bestScore) {
				bestScore = score;
				best = f;
			}
		}
		const boldSim = wantWeight >= 600 && best.weight < 550;
		const italicSim = wantItalic && !best.italic;
		let fallback: RealizedFont | null = null;
		if (best.kind === 'outline' && best.charset !== SYMBOL_CHARSET && eraAtLeast(this.era, 'win2k')) {
			const sym = bundledByFamily.get('segoe ui symbol');
			if (sym && sym.length > 0) {
				fallback = new RealizedFont(sym[0], 'Segoe UI Symbol', { ...lf, underline: false, strikeOut: false }, this.era, false, false, null);
			}
		}
		return new RealizedFont(best, res.reportName, lf, this.era, boldSim, italicSim, fallback);
	}

	addFontBytes(bytes: Uint8Array, resourceName: string): number {
		const prefix = `private:${resourceName}`;
		const isFon = bytes.length > 2 && bytes[0] === 0x4d && bytes[1] === 0x5a;
		let faces: WinFontFace[] = [];
		try {
			faces = isFon ? parseFon(bytes, prefix) : parseTrueType(bytes, prefix);
		} catch {
			faces = [];
		}
		if (faces.length === 0) return 0;
		this.resources.set(resourceName.toLowerCase(), faces);
		this.privateFaces.push(...faces);
		this.cache.clear();
		return faces.length;
	}

	addFontMemResource(bytes: Uint8Array): { handle: number; count: number } {
		const handle = this.nextMemHandle;
		this.nextMemHandle += 4;
		const count = this.addFontBytes(bytes, `mem:${handle}`);
		return { handle: count > 0 ? handle : 0, count };
	}

	removeFontResource(resourceName: string): boolean {
		const key = resourceName.toLowerCase();
		const faces = this.resources.get(key);
		if (!faces) return false;
		this.resources.delete(key);
		for (const f of faces) {
			const i = this.privateFaces.indexOf(f);
			if (i >= 0) this.privateFaces.splice(i, 1);
		}
		this.cache.clear();
		return true;
	}

	removeFontMemResource(handle: number): boolean {
		return this.removeFontResource(`mem:${handle >>> 0}`);
	}

	enumerate(filterFamily = ''): FontEnumEntry[] {
		const filter = filterFamily.trim().toLowerCase();
		const families = new Map<string, WinFontFace[]>();
		const add = (f: WinFontFace) => {
			const list = families.get(f.family) ?? [];
			list.push(f);
			families.set(f.family, list);
		};
		for (const f of bundledFaces) if (this.availableInEra(f.family)) add(f);
		for (const f of this.privateFaces) add(f);
		const out: FontEnumEntry[] = [];
		const names = [...families.keys()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
		for (const family of names) {
			if (filter && family.toLowerCase() !== filter) continue;
			const faces = families.get(family) ?? [];
			const regular = faces.find((f) => !f.italic && f.weight < 600) ?? faces[0];
			const list = filter ? faces : [regular];
			for (const face of list) {
				const lfs: LogFontSpec[] =
					face.kind === 'bitmap' && filter
						? face.strikes.map((s) => ({ height: s.height, faceName: family, weight: face.weight, italic: face.italic }))
						: [{ height: face.kind === 'bitmap' ? face.strikes[0]?.height ?? 13 : 16, faceName: family, weight: face.weight, italic: face.italic }];
				for (const lf of lfs) {
					const font = new RealizedFont(face, family, lf, this.era, false, false, null);
					out.push({
						family,
						fullName: face.kind === 'bitmap' ? family : face.fullName,
						style: face.style,
						fontType: face.kind === 'bitmap' ? RASTER_FONTTYPE : TRUETYPE_FONTTYPE,
						charset: face.charset,
						pitchAndFamily: face.pitchAndFamily,
						weight: face.weight,
						italic: face.italic,
						font,
						lfHeight: font.tm.tmHeight,
					});
				}
			}
		}
		return out;
	}
}

// ---------------------------------------------------------------------------
// Drawing into RGBA surfaces
// ---------------------------------------------------------------------------

export function drawTextRun(
	surface: TextSurface,
	clip: TextClip,
	font: RealizedFont,
	x: number,
	yTop: number,
	text: string,
	opts: DrawTextRunOptions,
): number {
	const [r, g, b] = opts.color;
	const baseline = yTop + font.tm.tmAscent;
	const cl = Math.max(0, clip.left);
	const ct = Math.max(0, clip.top);
	const cr = Math.min(surface.width, clip.right);
	const cb = Math.min(surface.height, clip.bottom);
	const rgba = surface.rgba;
	const sw = surface.width;
	let pen = x;
	let ulStart = -1;
	let ulEnd = -1;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		let target: RealizedFont = font;
		let gid: number;
		if (opts.glyphIndices) {
			gid = code;
		} else {
			const res = font.resolve(code);
			target = res.font;
			gid = res.gid;
		}
		const adv = opts.dx && i < opts.dx.length ? opts.dx[i] : target.glyphAdvance(gid);
		if (i === opts.underlineIndex) {
			ulStart = pen;
			ulEnd = pen + target.glyphAdvance(gid);
		}
		const isSpace = code === 0x20 || code === 0xa0 || code === 0x09;
		const glyph = isSpace && !opts.glyphIndices ? null : target.glyph(gid);
		if (glyph) {
			const gx = pen + glyph.left;
			const gy = baseline - glyph.top;
			const x0 = Math.max(cl, gx);
			const y0 = Math.max(ct, gy);
			const x1 = Math.min(cr, gx + glyph.w);
			const y1 = Math.min(cb, gy + glyph.h);
			const alpha = glyph.alpha;
			for (let py = y0; py < y1; py++) {
				const srow = (py - gy) * glyph.w - gx;
				const drow = py * sw;
				for (let px = x0; px < x1; px++) {
					const a = alpha[srow + px];
					if (a === 0) continue;
					const o = (drow + px) * 4;
					if (a === 255) {
						rgba[o] = r;
						rgba[o + 1] = g;
						rgba[o + 2] = b;
					} else {
						const inv = 255 - a;
						rgba[o] = (r * a + rgba[o] * inv + 127) / 255;
						rgba[o + 1] = (g * a + rgba[o + 1] * inv + 127) / 255;
						rgba[o + 2] = (b * a + rgba[o + 2] * inv + 127) / 255;
					}
					rgba[o + 3] = 255;
				}
			}
		}
		pen += adv;
	}
	const line = (lx0: number, lx1: number, ly: number, thick: number) => {
		for (let yy = Math.max(ct, ly); yy < Math.min(cb, ly + thick); yy++) {
			for (let xx = Math.max(cl, lx0); xx < Math.min(cr, lx1); xx++) {
				const o = (yy * sw + xx) * 4;
				rgba[o] = r;
				rgba[o + 1] = g;
				rgba[o + 2] = b;
				rgba[o + 3] = 255;
			}
		}
	};
	const deco = textDecorations(font);
	if (font.underline) line(x, pen, baseline + deco.underlineOffset, deco.underlineThickness);
	if (font.strikeOut) line(x, pen, baseline - deco.strikeoutOffset, deco.strikeoutThickness);
	if (ulStart >= 0 && !font.underline) line(ulStart, ulEnd, baseline + deco.underlineOffset, deco.underlineThickness);
	return pen - x;
}

export function textDecorations(font: RealizedFont): {
	underlineOffset: number;
	underlineThickness: number;
	strikeoutOffset: number;
	strikeoutThickness: number;
} {
	if (font.face.kind === 'bitmap') {
		const k = font.strikeScale;
		const em = font.tm.tmAscent - font.tm.tmInternalLeading;
		return {
			underlineOffset: Math.min(font.tm.tmDescent - k, k),
			underlineThickness: k,
			strikeoutOffset: Math.max(1, Math.round(em / 3)),
			strikeoutThickness: k,
		};
	}
	const m = font.face.metrics;
	const s = font.scale;
	return {
		underlineOffset: Math.max(1, Math.min(font.tm.tmDescent - 1, Math.round(-m.underlinePosition * s))),
		underlineThickness: Math.max(1, Math.round(m.underlineThickness * s)),
		strikeoutOffset: Math.max(1, Math.round(m.strikeoutPosition * s)),
		strikeoutThickness: Math.max(1, Math.round(m.strikeoutSize * s)),
	};
}

// ---------------------------------------------------------------------------
// GetGlyphOutline
// ---------------------------------------------------------------------------

export const GGO_METRICS = 0;
export const GGO_BITMAP = 1;
export const GGO_NATIVE = 2;
export const GGO_BEZIER = 3;
export const GGO_GRAY2_BITMAP = 4;
export const GGO_GRAY4_BITMAP = 5;
export const GGO_GRAY8_BITMAP = 6;

export interface GlyphOutlineResult {
	blackBoxX: number;
	blackBoxY: number;
	originX: number;
	originY: number;
	cellIncX: number;
	cellIncY: number;
	data: Uint8Array;
}

export function getGlyphOutline(font: RealizedFont, code: number, format: number, isIndex: boolean, matrix: GlyphTransform | null): GlyphOutlineResult | null {
	if (font.face.kind !== 'outline') return null;
	let target = font;
	let gid = code;
	if (!isIndex) {
		const r = font.resolve(code);
		target = r.font;
		gid = r.gid;
	}
	const adv = target.glyphAdvance(gid);
	const m = matrix ?? IDENTITY_TRANSFORM;
	const cellIncX = Math.round(adv * m.xx);
	const cellIncY = Math.round(adv * m.yx);
	const fmt = format & 0x0f;
	// metrics describe the glyph as it is displayed, so aliased fonts measure the aliased shape
	const raster = target.rasterGlyph(gid, matrix, fmt === GGO_BITMAP || (fmt !== GGO_GRAY2_BITMAP && fmt !== GGO_GRAY4_BITMAP && fmt !== GGO_GRAY8_BITMAP && target.mono));
	let minX = 0;
	let maxX = -1;
	let minY = 0;
	let maxY = -1;
	if (raster) {
		minX = raster.w;
		minY = raster.h;
		for (let y = 0; y < raster.h; y++) {
			for (let x = 0; x < raster.w; x++) {
				if (raster.alpha[y * raster.w + x] === 0) continue;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}
	const empty = !raster || maxX < 0;
	const bbw = empty ? 1 : maxX - minX + 1;
	const bbh = empty ? 1 : maxY - minY + 1;
	const originX = empty ? 0 : (raster as RasterGlyph).left + minX;
	const originY = empty ? 0 : (raster as RasterGlyph).top - minY;
	const base = { blackBoxX: bbw, blackBoxY: bbh, originX, originY, cellIncX, cellIncY };
	if (fmt === GGO_METRICS) return { ...base, data: new Uint8Array(0) };
	if (fmt === GGO_BITMAP || fmt === GGO_GRAY2_BITMAP || fmt === GGO_GRAY4_BITMAP || fmt === GGO_GRAY8_BITMAP) {
		if (empty) return { ...base, data: new Uint8Array(0) };
		const rg = raster as RasterGlyph;
		if (fmt === GGO_BITMAP) {
			const stride = ((bbw + 31) >> 5) * 4;
			const data = new Uint8Array(stride * bbh);
			for (let y = 0; y < bbh; y++) {
				for (let x = 0; x < bbw; x++) {
					if (rg.alpha[(y + minY) * rg.w + x + minX] >= 128) data[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
				}
			}
			return { ...base, data };
		}
		const levels = fmt === GGO_GRAY2_BITMAP ? 4 : fmt === GGO_GRAY4_BITMAP ? 16 : 64;
		const stride = (bbw + 3) & ~3;
		const data = new Uint8Array(stride * bbh);
		for (let y = 0; y < bbh; y++) {
			for (let x = 0; x < bbw; x++) {
				data[y * stride + x] = Math.round((rg.alpha[(y + minY) * rg.w + x + minX] * levels) / 255);
			}
		}
		return { ...base, data };
	}
	if (fmt === GGO_NATIVE || fmt === GGO_BEZIER) {
		const o = target.face.outline(gid);
		if (!o) return { ...base, data: new Uint8Array(0) };
		const tf = multiplyTransform(m, { xx: target.scaleX, xy: target.italicSim, yx: 0, yy: 1 });
		const s = target.scale;
		return { ...base, data: encodeNativeOutline(o, s, tf, fmt === GGO_BEZIER) };
	}
	return null;
}

function encodeNativeOutline(o: GlyphOutline, s: number, tf: GlyphTransform, cubic: boolean): Uint8Array {
	const out = new ByteWriter();
	const le32 = (v: number) => {
		const n = v | 0;
		out.u8(n);
		out.u8(n >> 8);
		out.u8(n >> 16);
		out.u8(n >> 24);
	};
	const le16 = (v: number) => {
		out.u8(v);
		out.u8(v >> 8);
	};
	const fixed = (v: number) => le32(Math.round(v * 65536));
	type Rec = { type: number; pts: number[] };
	let polyStart = 0;
	let recs: Rec[] = [];
	let startX = 0;
	let startY = 0;
	let lastX = 0;
	let lastY = 0;
	const flush = () => {
		let size = 16;
		for (const r of recs) size += 4 + r.pts.length * 4;
		polyStart = out.length;
		le32(size);
		le32(24);
		fixed(startX);
		fixed(startY);
		for (const r of recs) {
			le16(r.type);
			le16(r.pts.length / 2);
			for (const v of r.pts) fixed(v);
		}
		recs = [];
	};
	walkOutline(
		o,
		(x, y) => (tf.xx * x + tf.xy * y) * s,
		(x, y) => (tf.yx * x + tf.yy * y) * s,
		{
			moveTo(x, y) {
				startX = lastX = x;
				startY = lastY = y;
			},
			lineTo(x, y) {
				const prev = recs[recs.length - 1];
				if (prev && prev.type === 1) prev.pts.push(x, y);
				else recs.push({ type: 1, pts: [x, y] });
				lastX = x;
				lastY = y;
			},
			quadTo(cx, cy, x, y) {
				if (cubic) {
					const c1x = lastX + ((cx - lastX) * 2) / 3;
					const c1y = lastY + ((cy - lastY) * 2) / 3;
					const c2x = x + ((cx - x) * 2) / 3;
					const c2y = y + ((cy - y) * 2) / 3;
					recs.push({ type: 3, pts: [c1x, c1y, c2x, c2y, x, y] });
				} else {
					recs.push({ type: 2, pts: [cx, cy, x, y] });
				}
				lastX = x;
				lastY = y;
			},
			close() {
				flush();
			},
		},
	);
	void polyStart;
	return out.toBytes();
}

// ---------------------------------------------------------------------------
// Win32 structure encoders (little-endian, A or W layouts)
// ---------------------------------------------------------------------------

class LeStruct {
	readonly b: Uint8Array;
	private readonly dv: DataView;

	constructor(size: number) {
		this.b = new Uint8Array(size);
		this.dv = new DataView(this.b.buffer);
	}

	i32(off: number, v: number): void {
		this.dv.setInt32(off, v | 0, true);
	}

	u32(off: number, v: number): void {
		this.dv.setUint32(off, v >>> 0, true);
	}

	u16(off: number, v: number): void {
		this.dv.setUint16(off, v & 0xffff, true);
	}

	u8(off: number, v: number): void {
		this.b[off] = v & 0xff;
	}

	str(off: number, s: string, wide: boolean, maxChars: number): void {
		const n = Math.min(s.length, maxChars - 1);
		for (let i = 0; i < n; i++) {
			const c = s.charCodeAt(i);
			if (wide) this.u16(off + i * 2, c);
			else this.b[off + i] = c < 0x100 ? c : 0x3f;
		}
	}
}

export function textMetricSize(wide: boolean): number {
	return wide ? 60 : 56;
}

function writeTextMetric(st: LeStruct, off: number, tm: WinTextMetrics, wide: boolean): void {
	st.i32(off + 0, tm.tmHeight);
	st.i32(off + 4, tm.tmAscent);
	st.i32(off + 8, tm.tmDescent);
	st.i32(off + 12, tm.tmInternalLeading);
	st.i32(off + 16, tm.tmExternalLeading);
	st.i32(off + 20, tm.tmAveCharWidth);
	st.i32(off + 24, tm.tmMaxCharWidth);
	st.i32(off + 28, tm.tmWeight);
	st.i32(off + 32, tm.tmOverhang);
	st.i32(off + 36, tm.tmDigitizedAspectX);
	st.i32(off + 40, tm.tmDigitizedAspectY);
	let p = off + 44;
	if (wide) {
		st.u16(p, tm.tmFirstChar);
		st.u16(p + 2, tm.tmLastChar);
		st.u16(p + 4, tm.tmDefaultChar);
		st.u16(p + 6, tm.tmBreakChar);
		p += 8;
	} else {
		st.u8(p, Math.min(0xff, tm.tmFirstChar));
		st.u8(p + 1, Math.min(0xff, tm.tmLastChar));
		st.u8(p + 2, Math.min(0xff, tm.tmDefaultChar));
		st.u8(p + 3, Math.min(0xff, tm.tmBreakChar));
		p += 4;
	}
	st.u8(p, tm.tmItalic ? 0xff : 0);
	st.u8(p + 1, tm.tmUnderlined ? 0xff : 0);
	st.u8(p + 2, tm.tmStruckOut ? 0xff : 0);
	st.u8(p + 3, tm.tmPitchAndFamily);
	st.u8(p + 4, tm.tmCharSet);
}

export function encodeTextMetric(tm: WinTextMetrics, wide: boolean): Uint8Array {
	const st = new LeStruct(textMetricSize(wide));
	writeTextMetric(st, 0, tm, wide);
	return st.b;
}

// NEWTEXTMETRICEX: NEWTEXTMETRIC followed by FONTSIGNATURE
export function encodeNewTextMetricEx(font: RealizedFont, wide: boolean): Uint8Array {
	const tmSize = textMetricSize(wide);
	const st = new LeStruct(tmSize + 16 + 24);
	writeTextMetric(st, 0, font.tm, wide);
	const face = font.face;
	let flags = 0;
	if (face.italic) flags |= 0x1;
	if (face.weight >= 600) flags |= 0x20;
	if (!face.italic && face.weight < 600) flags |= 0x40;
	st.u32(tmSize, flags);
	const tt = face.kind === 'outline';
	st.u32(tmSize + 4, tt ? face.metrics.upem : font.tm.tmHeight - font.tm.tmInternalLeading);
	st.u32(tmSize + 8, tt ? face.metrics.winAscent + face.metrics.winDescent : font.tm.tmHeight);
	st.u32(tmSize + 12, tt ? face.metrics.avgCharWidth : font.tm.tmAveCharWidth);
	const sig = tmSize + 16;
	st.u32(sig, 0x0000_0003);
	st.u32(sig + 16, face.charset === SYMBOL_CHARSET ? 0x8000_0000 : face.charset === OEM_CHARSET ? 0x4000_0000 : 0x0000_0001);
	return st.b;
}

// KERNINGPAIR array: WORD wFirst, WORD wSecond, int iKernAmount
export function encodeKerningPairs(pairs: ReadonlyArray<{ first: number; second: number; amount: number }>): Uint8Array {
	const st = new LeStruct(pairs.length * 8);
	pairs.forEach((p, i) => {
		st.u16(i * 8, p.first);
		st.u16(i * 8 + 2, p.second);
		st.i32(i * 8 + 4, p.amount);
	});
	return st.b;
}

export function logFontSize(wide: boolean): number {
	return wide ? 92 : 60;
}

function writeLogFont(st: LeStruct, lf: LogFontSpec, wide: boolean): void {
	st.i32(0, lf.height);
	st.i32(4, lf.width ?? 0);
	st.i32(8, lf.escapement ?? 0);
	st.i32(12, lf.orientation ?? 0);
	st.i32(16, lf.weight ?? 0);
	st.u8(20, lf.italic ? 1 : 0);
	st.u8(21, lf.underline ? 1 : 0);
	st.u8(22, lf.strikeOut ? 1 : 0);
	st.u8(23, lf.charSet ?? 0);
	st.u8(24, lf.outPrecision ?? 0);
	st.u8(25, lf.clipPrecision ?? 0);
	st.u8(26, lf.quality ?? 0);
	st.u8(27, lf.pitchAndFamily ?? 0);
	st.str(28, lf.faceName, wide, 32);
}

export function encodeLogFont(lf: LogFontSpec, wide: boolean): Uint8Array {
	const st = new LeStruct(logFontSize(wide));
	writeLogFont(st, lf, wide);
	return st.b;
}

export function encodeEnumLogFontEx(e: FontEnumEntry, wide: boolean): Uint8Array {
	const lfs = logFontSize(wide);
	const ch = wide ? 2 : 1;
	const st = new LeStruct(lfs + (64 + 32 + 32) * ch);
	const tt = e.fontType === TRUETYPE_FONTTYPE;
	writeLogFont(
		st,
		{
			height: e.lfHeight,
			width: e.font.tm.tmAveCharWidth,
			weight: e.weight,
			italic: e.italic,
			charSet: e.charset,
			outPrecision: tt ? 3 : 1,
			clipPrecision: 2,
			quality: tt ? 1 : 2,
			pitchAndFamily: e.pitchAndFamily,
			faceName: e.family,
		},
		wide,
	);
	st.str(lfs, e.fullName, wide, 64);
	st.str(lfs + 64 * ch, e.style, wide, 32);
	st.str(lfs + 96 * ch, e.charset === SYMBOL_CHARSET ? 'Symbol' : e.charset === OEM_CHARSET ? 'OEM/DOS' : 'Western', wide, 32);
	return st.b;
}

// OUTLINETEXTMETRIC is only defined for TrueType fonts; raster fonts return null
export function encodeOutlineTextMetric(font: RealizedFont, wide: boolean): Uint8Array | null {
	const face = font.face;
	if (face.kind !== 'outline') return null;
	const m = face.metrics;
	const s = font.scale;
	const tmSize = textMetricSize(wide);
	const base = 4 + tmSize + 1 + 10;
	const fieldOff = (base + 3) & ~3;
	const structSize = fieldOff + 140;
	const family = font.faceName;
	const strs = [family, face.fullName, face.style, face.fullName];
	const ch = wide ? 2 : 1;
	let total = structSize;
	const offs: number[] = [];
	for (const str of strs) {
		offs.push(total);
		total += (str.length + 1) * ch;
	}
	const st = new LeStruct(total);
	st.u32(0, total);
	writeTextMetric(st, 4, font.tm, wide);
	for (let i = 0; i < 10; i++) st.u8(4 + tmSize + 1 + i, m.panose[i] ?? 0);
	const sc = (v: number) => Math.round(v * s);
	let p = fieldOff;
	const put = (v: number) => {
		st.i32(p, v);
		p += 4;
	};
	const slant = font.italicSim > 0 ? 0.2 : Math.tan((-m.italicAngle * Math.PI) / 180);
	put(m.fsSelection);
	put(m.fsType);
	put(slant !== 0 ? 100 : 1);
	put(slant !== 0 ? Math.round(slant * 100) : 0);
	put(Math.round(m.italicAngle * 10));
	put(m.upem);
	put(sc(m.typoAscender));
	put(sc(m.typoDescender));
	put(sc(m.typoLineGap));
	put(sc(m.capHeight));
	put(sc(m.xHeight));
	put(sc(m.bbox[0]));
	put(sc(m.bbox[3]));
	put(sc(m.bbox[2]));
	put(sc(m.bbox[1]));
	put(sc(m.hheaAscender));
	put(sc(m.hheaDescender));
	put(sc(m.hheaLineGap));
	put(9);
	put(sc(m.upem * 0.65));
	put(sc(m.upem * 0.6));
	put(0);
	put(sc(m.upem * 0.075));
	put(sc(m.upem * 0.65));
	put(sc(m.upem * 0.6));
	put(0);
	put(sc(m.upem * 0.35));
	put(Math.max(1, sc(m.strikeoutSize)));
	put(sc(m.strikeoutPosition));
	put(Math.max(1, sc(m.underlineThickness)));
	put(sc(m.underlinePosition));
	for (const o of offs) put(o);
	strs.forEach((str, i) => st.str(offs[i], str, wide, str.length + 1));
	return st.b;
}

// ---------------------------------------------------------------------------
// Bundled era tables
// ---------------------------------------------------------------------------

export const FONT_BUNDLE_GROUPS = ['classic', 'core', 'xp', 'modern'] as const;
export type FontBundleGroup = (typeof FONT_BUNDLE_GROUPS)[number];

const BUNDLE_LOADERS: Record<FontBundleGroup, () => Promise<{ VFNT_DATA: string }>> = {
	classic: () => import('./fonts/classic'),
	core: () => import('./fonts/core'),
	xp: () => import('./fonts/xp'),
	modern: () => import('./fonts/modern'),
};

const loadedGroups = new Map<FontBundleGroup, Promise<void>>();

export function loadFontBundle(group: FontBundleGroup): Promise<void> {
	let p = loadedGroups.get(group);
	if (!p) {
		p = BUNDLE_LOADERS[group]().then((mod) => {
			registerBundledFaces(decodeVfnt(decodeBase64(mod.VFNT_DATA)));
		});
		loadedGroups.set(group, p);
	}
	return p;
}

// loads every era table once; GDI realizes fonts synchronously afterwards
export async function initFontEngine(groups: readonly FontBundleGroup[] = FONT_BUNDLE_GROUPS): Promise<readonly WinFontFace[]> {
	await Promise.all(groups.map((g) => loadFontBundle(g)));
	return bundledFaces;
}

// decodes every glyph of every bundled face, so later draws never pay for it
export function warmBundledGlyphs(): number {
	let n = 0;
	for (const f of bundledFaces) {
		if (f.kind !== 'outline') continue;
		for (let g = 0; g < f.numGlyphs; g++) if (f.outline(g)) n++;
	}
	return n;
}

// ---------------------------------------------------------------------------
// TrueType export (GetFontData and browser FontFace registration)
// ---------------------------------------------------------------------------

function sfntChecksum(b: Uint8Array): number {
	let sum = 0;
	for (let i = 0; i < b.length; i += 4) {
		sum = (sum + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0;
	}
	return sum;
}

function i16(w: ByteWriter, v: number): void {
	w.u16be(Math.round(v) & 0xffff);
}

const exportCache = new Map<string, Uint8Array>();

// rebuilds an outline face as a plain glyf TrueType file with the Windows
// metrics baked in (advance overrides and horizontal scale applied)
export function exportTrueType(face: WinFontFace): Uint8Array | null {
	if (face.kind !== 'outline') return null;
	if (face.sourceBytes && face.advanceOverride === 0 && face.scaleX === 1) return face.sourceBytes;
	const hit = exportCache.get(face.id);
	if (hit) return hit;
	const m = face.metrics;
	const sx = face.scaleX;
	const n = face.numGlyphs;
	const glyf = new ByteWriter();
	const loca: number[] = [];
	const advances: number[] = [];
	const lsbs: number[] = [];
	let maxPoints = 1;
	let maxContours = 1;
	let xMinAll = 0;
	let yMinAll = 0;
	let xMaxAll = 0;
	let yMaxAll = 0;
	for (let g = 0; g < n; g++) {
		loca.push(glyf.length);
		advances.push(face.advanceUnits(g) * (face.advanceOverride > 0 ? 1 : sx));
		const o = face.outline(g);
		if (!o) {
			lsbs.push(0);
			continue;
		}
		const xs = Array.from(o.xs, (x) => Math.round(x * sx));
		const ys = Array.from(o.ys, (y) => Math.round(y));
		const xMin = Math.min(...xs);
		const xMax = Math.max(...xs);
		const yMin = Math.min(...ys);
		const yMax = Math.max(...ys);
		xMinAll = Math.min(xMinAll, xMin);
		yMinAll = Math.min(yMinAll, yMin);
		xMaxAll = Math.max(xMaxAll, xMax);
		yMaxAll = Math.max(yMaxAll, yMax);
		lsbs.push(xMin);
		maxPoints = Math.max(maxPoints, xs.length);
		maxContours = Math.max(maxContours, o.ends.length);
		i16(glyf, o.ends.length);
		i16(glyf, xMin);
		i16(glyf, yMin);
		i16(glyf, xMax);
		i16(glyf, yMax);
		for (let c = 0; c < o.ends.length; c++) glyf.u16be(o.ends[c]);
		glyf.u16be(0);
		for (let i = 0; i < xs.length; i++) glyf.u8(o.on[i] ? 1 : 0);
		let p = 0;
		for (const x of xs) {
			i16(glyf, x - p);
			p = x;
		}
		p = 0;
		for (const y of ys) {
			i16(glyf, y - p);
			p = y;
		}
		glyf.pad4();
	}
	loca.push(glyf.length);
	const tables = new Map<string, Uint8Array>();
	tables.set('glyf', glyf.toBytes());
	const lw = new ByteWriter();
	for (const v of loca) lw.u32be(v);
	tables.set('loca', lw.toBytes());
	const head = new ByteWriter();
	head.u32be(0x0001_0000);
	head.u32be(0x0001_0000);
	head.u32be(0);
	head.u32be(0x5f0f3cf5);
	head.u16be(0x000b);
	head.u16be(m.upem);
	for (let i = 0; i < 4; i++) head.u32be(0);
	i16(head, xMinAll);
	i16(head, yMinAll);
	i16(head, xMaxAll);
	i16(head, yMaxAll);
	head.u16be((face.weight >= 600 ? 1 : 0) | (face.italic ? 2 : 0));
	head.u16be(8);
	i16(head, 2);
	i16(head, 1);
	i16(head, 0);
	tables.set('head', head.toBytes());
	const numHMetrics = n;
	const hhea = new ByteWriter();
	hhea.u32be(0x0001_0000);
	i16(hhea, m.hheaAscender);
	i16(hhea, m.hheaDescender);
	i16(hhea, m.hheaLineGap);
	hhea.u16be(Math.max(...advances));
	i16(hhea, Math.min(...lsbs));
	i16(hhea, 0);
	i16(hhea, xMaxAll);
	i16(hhea, 1);
	i16(hhea, 0);
	i16(hhea, 0);
	for (let i = 0; i < 5; i++) i16(hhea, 0);
	hhea.u16be(numHMetrics);
	tables.set('hhea', hhea.toBytes());
	const hmtx = new ByteWriter();
	for (let g = 0; g < n; g++) {
		hmtx.u16be(Math.round(advances[g]));
		i16(hmtx, lsbs[g]);
	}
	tables.set('hmtx', hmtx.toBytes());
	const maxp = new ByteWriter();
	maxp.u32be(0x0001_0000);
	maxp.u16be(n);
	maxp.u16be(maxPoints);
	maxp.u16be(maxContours);
	maxp.u16be(maxPoints);
	maxp.u16be(maxContours);
	maxp.u16be(2);
	for (let i = 0; i < 8; i++) maxp.u16be(0);
	tables.set('maxp', maxp.toBytes());
	const os2 = new ByteWriter();
	os2.u16be(3);
	i16(os2, m.avgCharWidth * (face.advanceOverride > 0 ? 1 : sx));
	os2.u16be(face.weight);
	os2.u16be(5);
	os2.u16be(0);
	for (let i = 0; i < 10; i++) i16(os2, Math.round(m.upem * 0.3));
	i16(os2, m.strikeoutSize);
	i16(os2, m.strikeoutPosition);
	i16(os2, 0);
	for (let i = 0; i < 10; i++) os2.u8(m.panose[i] ?? 0);
	for (let i = 0; i < 4; i++) os2.u32be(i === 0 ? 3 : 0);
	os2.u32be(0x56494245);
	os2.u16be((face.italic ? 1 : 0) | (face.weight >= 600 ? 0x20 : 0) | (!face.italic && face.weight < 600 ? 0x40 : 0));
	const codes = [...face.cmap.keys()].filter((c) => c <= 0xffff).sort((a, b) => a - b);
	os2.u16be(codes[0] ?? 0x20);
	os2.u16be(codes[codes.length - 1] ?? 0xff);
	i16(os2, m.typoAscender);
	i16(os2, m.typoDescender);
	i16(os2, m.typoLineGap);
	os2.u16be(m.winAscent);
	os2.u16be(m.winDescent);
	os2.u32be(face.charset === SYMBOL_CHARSET ? 0x8000_0000 : 1);
	os2.u32be(0);
	i16(os2, m.xHeight);
	i16(os2, m.capHeight);
	os2.u16be(0);
	os2.u16be(0x20);
	os2.u16be(1);
	tables.set('OS/2', os2.toBytes());
	const post = new ByteWriter();
	post.u32be(0x0003_0000);
	post.u32be(Math.round(m.italicAngle * 65536));
	i16(post, m.underlinePosition);
	i16(post, m.underlineThickness);
	post.u32be(face.fixedPitch ? 1 : 0);
	for (let i = 0; i < 4; i++) post.u32be(0);
	tables.set('post', post.toBytes());
	tables.set('cmap', buildCmap4(face, codes));
	tables.set('name', buildNameTable([face.family, face.style, face.fullName, face.fullName, 'Version 1.0', face.family.replace(/\s+/g, '') + '-' + face.style.replace(/\s+/g, '')]));
	if (face.kerning.size > 0 && face.kerning.size < 10000) {
		const kern = new ByteWriter();
		const pairs = [...face.kerning.entries()].sort((a, b) => a[0] - b[0]);
		kern.u16be(0);
		kern.u16be(1);
		kern.u16be(0);
		kern.u16be(14 + pairs.length * 6);
		kern.u16be(1);
		kern.u16be(pairs.length);
		let es = 1;
		let sel = 0;
		while (es * 2 <= pairs.length) {
			es *= 2;
			sel++;
		}
		kern.u16be(es * 6);
		kern.u16be(sel);
		kern.u16be((pairs.length - es) * 6);
		for (const [k, v] of pairs) {
			kern.u16be(Math.floor(k / 65536));
			kern.u16be(k % 65536);
			i16(kern, v * sx);
		}
		tables.set('kern', kern.toBytes());
	}
	const out = assembleSfnt(tables);
	exportCache.set(face.id, out);
	return out;
}

function buildCmap4(face: WinFontFace, codes: number[]): Uint8Array {
	const segs: Array<[number, number, number]> = [];
	for (const c of codes) {
		const g = face.cmap.get(c) as number;
		const last = segs[segs.length - 1];
		if (last && c === last[1] + 1 && g - c === last[2]) last[1] = c;
		else segs.push([c, c, g - c]);
	}
	segs.push([0xffff, 0xffff, 1]);
	const segX2 = segs.length * 2;
	const w = new ByteWriter();
	w.u16be(0);
	w.u16be(1);
	w.u16be(3);
	w.u16be(face.symbolCmap ? 0 : 1);
	w.u32be(12);
	w.u16be(4);
	w.u16be(16 + segs.length * 8);
	w.u16be(0);
	w.u16be(segX2);
	let sr = 2;
	let es = 0;
	while (sr * 2 <= segX2) {
		sr *= 2;
		es++;
	}
	w.u16be(sr);
	w.u16be(es);
	w.u16be(segX2 - sr);
	for (const s of segs) w.u16be(s[1]);
	w.u16be(0);
	for (const s of segs) w.u16be(s[0]);
	for (const s of segs) w.u16be(s[2] & 0xffff);
	for (let i = 0; i < segs.length; i++) w.u16be(0);
	return w.toBytes();
}

function buildNameTable(values: string[]): Uint8Array {
	const ids = [1, 2, 3, 4, 5, 6];
	const w = new ByteWriter();
	w.u16be(0);
	w.u16be(ids.length);
	w.u16be(6 + ids.length * 12);
	const strs = new ByteWriter();
	ids.forEach((id, i) => {
		const s = values[i];
		w.u16be(3);
		w.u16be(1);
		w.u16be(0x409);
		w.u16be(id);
		w.u16be(s.length * 2);
		w.u16be(strs.length);
		for (let k = 0; k < s.length; k++) strs.u16be(s.charCodeAt(k));
	});
	w.bytes(strs.toBytes());
	return w.toBytes();
}

function assembleSfnt(tables: Map<string, Uint8Array>): Uint8Array {
	const tags = [...tables.keys()].sort();
	const w = new ByteWriter();
	w.u32be(0x0001_0000);
	w.u16be(tags.length);
	let es = 1;
	let sel = 0;
	while (es * 2 <= tags.length) {
		es *= 2;
		sel++;
	}
	w.u16be(es * 16);
	w.u16be(sel);
	w.u16be(tags.length * 16 - es * 16);
	let off = 12 + tags.length * 16;
	const offsets: number[] = [];
	for (const tag of tags) {
		const data = tables.get(tag) as Uint8Array;
		for (let i = 0; i < 4; i++) w.u8(tag.charCodeAt(i));
		w.u32be(sfntChecksum(data));
		w.u32be(off);
		w.u32be(data.length);
		offsets.push(off);
		off += (data.length + 3) & ~3;
	}
	for (const tag of tags) {
		w.bytes(tables.get(tag) as Uint8Array);
		w.pad4();
	}
	const out = w.toBytes();
	const headIdx = tags.indexOf('head');
	if (headIdx >= 0) {
		const adj = (0xb1b0afba - sfntChecksum(out)) >>> 0;
		new DataView(out.buffer).setUint32(offsets[headIdx] + 8, adj);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Browser integration
// ---------------------------------------------------------------------------

let browserFacesPromise: Promise<string[]> | null = null;

function hostHasLocalFamily(family: string): boolean {
	try {
		if (typeof document === 'undefined') return false;
		const c = document.createElement('canvas').getContext('2d');
		if (!c) return false;
		const probe = 'mmmmmmmmmmlliWWW@#';
		c.font = '40px monospace';
		const a = c.measureText(probe).width;
		c.font = `40px "${family}", monospace`;
		const b = c.measureText(probe).width;
		c.font = '40px serif';
		const d = c.measureText(probe).width;
		c.font = `40px "${family}", serif`;
		const e = c.measureText(probe).width;
		return a !== b || d !== e;
	} catch {
		return false;
	}
}

// registers the bundled outline faces under their Windows family names for DOM
// and Canvas2D text, unless the host already has the real font; resolves with
// the families registered once document.fonts reports them loaded
export function registerBrowserFontFaces(): Promise<string[]> {
	if (browserFacesPromise) return browserFacesPromise;
	browserFacesPromise = (async () => {
		if (typeof document === 'undefined' || typeof FontFace === 'undefined' || !document.fonts) return [];
		await initFontEngine();
		const registered: string[] = [];
		const skip = new Set<string>();
		for (const face of bundledFaces) {
			if (face.kind !== 'outline' || skip.has(face.family)) continue;
			if (!registered.includes(face.family) && hostHasLocalFamily(face.family)) {
				skip.add(face.family);
				continue;
			}
			const bytes = exportTrueType(face);
			if (!bytes) continue;
			try {
				const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
				const ff = new FontFace(face.family, buf, {
					weight: String(face.weight),
					style: face.italic ? 'italic' : 'normal',
				});
				document.fonts.add(ff);
				await ff.load();
				if (!registered.includes(face.family)) registered.push(face.family);
			} catch {
				// a face the browser sanitizer rejects falls back to engine rasterization only
			}
		}
		await document.fonts.ready;
		return registered;
	})();
	return browserFacesPromise;
}

// installs a Canvas2D Path2D rasterizer for large anti-aliased glyphs
export function enableCanvasGlyphRasterizer(): boolean {
	if (typeof OffscreenCanvas === 'undefined' || typeof Path2D === 'undefined') return false;
	let canvas: OffscreenCanvas | null = null;
	let ctx: OffscreenCanvasRenderingContext2D | null = null;
	setCanvasGlyphRasterizer((o, scale, tf, w, h, left, top) => {
		if (!canvas || canvas.width < w || canvas.height < h) {
			canvas = new OffscreenCanvas(Math.max(w, 64), Math.max(h, 64));
			ctx = canvas.getContext('2d', { willReadFrequently: true });
		}
		if (!ctx) return null;
		const path = new Path2D();
		walkOutline(
			o,
			(x, y) => (tf.xx * x + tf.xy * y) * scale - left,
			(x, y) => top - (tf.yx * x + tf.yy * y) * scale,
			{
				moveTo: (x, y) => path.moveTo(x, y),
				lineTo: (x, y) => path.lineTo(x, y),
				quadTo: (cx, cy, x, y) => path.quadraticCurveTo(cx, cy, x, y),
				close: () => path.closePath(),
			},
		);
		ctx.clearRect(0, 0, w, h);
		ctx.fillStyle = '#fff';
		ctx.fill(path, 'nonzero');
		const img = ctx.getImageData(0, 0, w, h).data;
		const alpha = new Uint8Array(w * h);
		for (let i = 0; i < alpha.length; i++) alpha[i] = img[i * 4 + 3];
		return alpha;
	});
	return true;
}
