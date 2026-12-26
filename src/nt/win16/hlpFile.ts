import {
	WIN31_APPS_IN_CAP,
	WIN31_APPS_OUT_CAP,
	getWin31AppsWasmExports,
	isWin31AppsWasmEnabled,
} from '../win31/wasmWin31AppsLoader';

// Windows 3.0 and 3.1 Help file (.HLP) reader for the Win3.1 WinHelp viewer
// (src/dom/win31Help.ts). Pure TS, no DOM, so node:test runs it (hlpFile.test.mjs).
//
// Layout follows the format WINHELP.EXE 3.1 reads: a 16 byte header, an internal file
// system whose directory is a B+ tree, and the internal files |SYSTEM, |TOPIC (4K blocks,
// LZ77 compressed when |SYSTEM says so), |Phrases, |CONTEXT, |CTXOMAP, |TTLBTREE,
// |KWBTREE/|KWDATA and |FONT. Topics come out as paragraphs of styled runs with jump and
// popup hotspots, which the viewer turns into HTML.

export class HlpParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'HlpParseError';
	}
}

export interface HlpFont {
	bold: boolean;
	italic: boolean;
	underline: boolean;
	strikeout: boolean;
	smallCaps: boolean;
	// point size (the file stores half points)
	pointSize: number;
	family: number;
	faceName: string;
	color: [number, number, number];
	background: [number, number, number];
}

export type HlpLinkTarget =
	| { kind: 'hash'; hash: number; file?: string; window?: string }
	| { kind: 'offset'; offset: number }
	| { kind: 'macro'; macro: string };

export interface HlpRun {
	text: string;
	font: number;
	// hotspot the run belongs to (jumps navigate, popups show a popup box)
	link?: { popup: boolean; target: HlpLinkTarget; noFontChange: boolean };
}

export type HlpInline =
	| { kind: 'text'; run: HlpRun }
	| { kind: 'break' }
	| { kind: 'tab' }
	| { kind: 'picture'; picture: number; align: 'inline' | 'left' | 'right'; link?: HlpRun['link'] };

export interface HlpParagraph {
	spaceAbove: number;
	spaceBelow: number;
	spaceLines: number;
	leftIndent: number;
	rightIndent: number;
	firstIndent: number;
	align: 'left' | 'right' | 'center';
	boxed: boolean;
	tabs: number[];
	items: HlpInline[];
	// set for paragraphs that sit in a table cell
	column?: number;
}

export interface HlpTable {
	columns: { gap: number; width: number }[];
	cells: HlpParagraph[][];
}

export type HlpBlock = { kind: 'para'; para: HlpParagraph } | { kind: 'table'; table: HlpTable };

export interface HlpTopic {
	offset: number;
	number: number;
	title: string;
	macros: string[];
	browsePrev: number;
	browseNext: number;
	nonScroll: HlpBlock[];
	scroll: HlpBlock[];
}

export interface HlpKeywordHit {
	offset: number;
	title: string;
}

interface TopicHeaderRef {
	offset: number;
	pos: number;
	number: number;
	title: string;
	macros: string[];
	browsePrev: number;
	browseNext: number;
	nonScrollPos: number;
	scrollPos: number;
	// index into links of the header itself
	linkIndex: number;
}

interface TopicLink {
	pos: number;
	type: number;
	data1: Uint8Array;
	data2: Uint8Array;
	nextPos: number;
}

const HLP_MAGIC = 0x00035f3f;
const BTREE_MAGIC = 0x293b;
const TOPIC_BLOCK_HEADER = 12;

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function i16(b: Uint8Array, o: number): number {
	const v = u16(b, o);
	return v >= 0x8000 ? v - 0x10000 : v;
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function i32(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
}

function cstr(b: Uint8Array, o: number, end = b.length): { text: string; next: number } {
	let p = o;
	let s = '';
	while (p < end && b[p] !== 0) s += WIN1252[b[p++]];
	return { text: s, next: p + 1 };
}

// Windows ANSI (code page 1252), which Win3.1 help text uses
const WIN1252: string[] = (() => {
	const hi =
		'€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f' +
		'\u0090‘’“”•–—˜™š›œ\u009džŸ';
	const out: string[] = [];
	for (let i = 0; i < 256; i++) out.push(i >= 0x80 && i < 0xa0 ? hi[i - 0x80] : String.fromCharCode(i));
	return out;
})();

export function decodeAnsi(b: Uint8Array): string {
	let s = '';
	for (let i = 0; i < b.length; i++) s += WIN1252[b[i]];
	return s;
}

// Zeck LZ77 decompressor matching Windows 3.1 WINHELP ZKDECO.C CbDecompress()
// (ring buffer size 4096, mod 4095, flag bit 1 = literal, 0 = 2-byte match).
// Note: this is distinct from hlpLz77Decompress above, which decodes |TOPIC blocks.
export function hlpZeckDecompressTs(src: Uint8Array, outCap = 4096): Uint8Array {
	const CB_BUF_MAX = 4096;
	const CB_INDEX = 2;
	const CB_STR_MAX = 16 + CB_INDEX;
	const RING_MOD = CB_BUF_MAX - 1;
	const initLen = CB_BUF_MAX - CB_STR_MAX;
	const ring = new Uint8Array(CB_BUF_MAX);
	ring.fill(0x20, 0, initLen);
	const out = new Uint8Array(outCap);
	let ibBufCur = initLen;
	let fFlags = 0;
	let sp = 0;
	let dp = 0;

	while (sp < src.length) {
		let b = src[sp++];
		fFlags >>>= 1;
		if ((fFlags & 0x100) === 0) {
			fFlags = b | 0xff00;
			if (sp >= src.length) break;
			b = src[sp++];
		}
		if ((fFlags & 1) !== 0) {
			if (dp < out.length) out[dp] = b;
			dp++;
			ring[ibBufCur] = b;
			ibBufCur = (ibBufCur + 1) % RING_MOD;
		} else {
			if (sp >= src.length) break;
			const cbByte = src[sp++];
			const ibStart = ((cbByte & 0xf0) << 4) | b;
			const count = (cbByte & 0x0f) + CB_INDEX;
			for (let ib = 0; ib <= count; ib++) {
				const decoded = ring[(ibStart + ib) % RING_MOD];
				if (dp < out.length) out[dp] = decoded;
				dp++;
				ring[ibBufCur] = decoded;
				ibBufCur = (ibBufCur + 1) % RING_MOD;
			}
		}
	}
	return out.subarray(0, Math.min(dp, out.length));
}

export function hlpZeckDecompress(src: Uint8Array, outCap = 4096): Uint8Array {
	if (
		isWin31AppsWasmEnabled() &&
		src.length <= WIN31_APPS_IN_CAP &&
		outCap <= WIN31_APPS_OUT_CAP
	) {
		const exp = getWin31AppsWasmExports();
		if (exp) {
			const inPtr = exp.win31_apps_in_ptr() >>> 0;
			const outPtr = exp.win31_apps_out_ptr() >>> 0;
			new Uint8Array(exp.memory.buffer, inPtr, src.length).set(src);
			const n = exp.hlp_zeck_decompress(src.length, outCap) >>> 0;
			return new Uint8Array(exp.memory.buffer, outPtr, n).slice();
		}
	}
	return hlpZeckDecompressTs(src, outCap);
}

// LZ77 as WinHelp packs |TOPIC blocks, |Phrases and pictures: a flag byte per 8 items,
// a set bit is a 16 bit back reference (12 bit distance - 1, 4 bit length - 3)
export function hlpLz77Decompress(src: Uint8Array, start = 0, end = src.length, sizeHint = 0): Uint8Array {
	let out = new Uint8Array(Math.max(sizeHint, (end - start) * 2, 64));
	let n = 0;
	let p = start;
	const grow = (need: number): void => {
		if (n + need <= out.length) return;
		const next = new Uint8Array(Math.max(out.length * 2, n + need));
		next.set(out.subarray(0, n));
		out = next;
	};
	while (p < end) {
		const flags = src[p++];
		for (let bit = 0; bit < 8 && p < end; bit++) {
			if (flags & (1 << bit)) {
				if (p + 1 >= end) {
					p = end;
					break;
				}
				const w = src[p] | (src[p + 1] << 8);
				p += 2;
				const len = (w >>> 12) + 3;
				const dist = (w & 0xfff) + 1;
				grow(len);
				for (let k = 0; k < len; k++) {
					out[n] = n - dist >= 0 ? out[n - dist] : 0;
					n++;
				}
			} else {
				grow(1);
				out[n++] = src[p++];
			}
		}
	}
	return out.subarray(0, n);
}

// compressed integers of the topic records: low bit set means the wide form
class Cursor {
	readonly b: Uint8Array;
	p: number;
	readonly end: number;
	constructor(b: Uint8Array, p: number, end: number) {
		this.b = b;
		this.p = p;
		this.end = end;
	}
	get done(): boolean {
		return this.p >= this.end;
	}
	byte(): number {
		return this.b[this.p++] ?? 0;
	}
	sbyte(): number {
		const v = this.byte();
		return v >= 0x80 ? v - 0x100 : v;
	}
	word(): number {
		const v = u16(this.b, this.p);
		this.p += 2;
		return v;
	}
	sword(): number {
		const v = i16(this.b, this.p);
		this.p += 2;
		return v;
	}
	long(): number {
		const v = i32(this.b, this.p);
		this.p += 4;
		return v;
	}
	cword(): number {
		const first = this.b[this.p];
		if (first & 1) return this.word() >>> 1;
		this.p++;
		return first >>> 1;
	}
	cshort(): number {
		const first = this.b[this.p];
		if (first & 1) return (this.word() >>> 1) - 0x4000;
		this.p++;
		return (first >>> 1) - 0x40;
	}
	clong(): number {
		const first = this.b[this.p];
		if (first & 1) return (u32(this.b, (this.p += 4) - 4) >>> 1) >>> 0;
		return this.word() >>> 1;
	}
	slong(): number {
		const first = this.b[this.p];
		if (first & 1) return (u32(this.b, (this.p += 4) - 4) >>> 1) - 0x40000000;
		return (this.word() >>> 1) - 0x4000;
	}
}

// WinHelp's context string hash (HPJ [MAP] and JumpId targets)
export function hlpContextHash(context: string): number {
	let hash = 0;
	for (let i = 0; i < context.length; i++) {
		const ch = context.charCodeAt(i);
		let v: number;
		if (ch >= 0x61 && ch <= 0x7a) v = ch - 0x61 + 0x11;
		else if (ch >= 0x41 && ch <= 0x5a) v = ch - 0x41 + 0x11;
		else if (ch >= 0x30 && ch <= 0x39) v = ch - 0x30 + 0x01;
		else if (ch === 0x2e) v = 0x0c;
		else if (ch === 0x5f) v = 0x0d;
		else if (ch === 0x21) v = 0x0a;
		else v = (ch + 0x00) & 0xff;
		hash = (Math.imul(hash, 43) + v) | 0;
	}
	return hash;
}

export interface HlpBTreeVisitor {
	(page: Uint8Array, pos: number): number;
}

export class HlpFile {
	readonly bytes: Uint8Array;
	readonly files = new Map<string, number>();
	title = '';
	copyright = '';
	contentsOffset = 0;
	minorVersion = 0;
	compressed = false;
	blockSize = 4096;
	readonly macros: string[] = [];
	readonly fonts: HlpFont[] = [];
	private readonly phrases: Uint8Array[] = [];
	private topicStream = new Uint8Array(0);
	private blockStarts: number[] = [];
	private decompressSize = 0x4000;
	private links: TopicLink[] = [];
	private headers: TopicHeaderRef[] = [];
	private readonly contextMap = new Map<number, number>();
	private readonly ctxoMap = new Map<number, number>();
	private readonly titleMap = new Map<number, string>();
	private keywordList: { word: string; count: number; dataOffset: number }[] | null = null;
	private readonly topicCache = new Map<number, HlpTopic>();
	private readonly displayCache = new WeakMap<Uint8Array, HlpBlock[]>();

	constructor(bytes: Uint8Array) {
		this.bytes = bytes;
		if (bytes.length < 16 || u32(bytes, 0) !== HLP_MAGIC) throw new HlpParseError('This file is not a Windows Help file.');
		const dirStart = i32(bytes, 4);
		this.readDirectory(dirStart);
		this.readSystem();
		this.readPhrases();
		this.readFonts();
		this.readTopicStream();
		this.indexLinks();
		this.readContext();
		this.readCtxoMap();
		this.readTitles();
	}

	// the data of an internal file (after its 9 byte header)
	file(name: string): Uint8Array | null {
		const off = this.files.get(name);
		if (off == null) return null;
		const used = i32(this.bytes, off + 4);
		const start = off + 9;
		return this.bytes.subarray(start, Math.min(this.bytes.length, start + Math.max(0, used)));
	}

	// walks every leaf entry of a B+ tree internal file; visit returns the entry size
	private walkBTree(data: Uint8Array, visit: (b: Uint8Array, p: number) => number): void {
		if (data.length < 38 || u16(data, 0) !== BTREE_MAGIC) return;
		const pageSize = u16(data, 4);
		const rootPage = u16(data, 26);
		const levels = u16(data, 32);
		const pages = 38;
		let page = rootPage;
		for (let lvl = 1; lvl < levels; lvl++) {
			// index page: unused, count, first child
			page = u16(data, pages + page * pageSize + 4);
		}
		let guard = 0;
		while (page !== 0xffff && guard++ < 65536) {
			const base = pages + page * pageSize;
			if (base + 8 > data.length) break;
			const count = u16(data, base + 2);
			const next = u16(data, base + 6);
			let p = base + 8;
			for (let i = 0; i < count && p < base + pageSize; i++) p += visit(data, p);
			page = next;
		}
	}

	private readDirectory(dirStart: number): void {
		const used = i32(this.bytes, dirStart + 4);
		const data = this.bytes.subarray(dirStart + 9, dirStart + 9 + used);
		this.walkBTree(data, (b, p) => {
			const name = cstr(b, p);
			this.files.set(name.text, i32(b, name.next));
			return name.next - p + 4;
		});
		if (!this.files.size) throw new HlpParseError('Help file directory is empty.');
	}

	private readSystem(): void {
		const sys = this.file('|SYSTEM');
		if (!sys || u16(sys, 0) !== 0x036c) throw new HlpParseError('This version of Help file not supported.');
		this.minorVersion = u16(sys, 2);
		const flags = u16(sys, 10);
		if (this.minorVersion <= 16) {
			this.title = cstr(sys, 12).text;
			this.compressed = false;
			this.blockSize = 2048;
		} else {
			this.compressed = flags === 4 || flags === 8;
			this.blockSize = flags === 8 ? 2048 : 4096;
			let p = 12;
			while (p + 4 <= sys.length) {
				const type = u16(sys, p);
				const size = u16(sys, p + 2);
				const d = p + 4;
				if (type === 1) this.title = cstr(sys, d, d + size).text;
				else if (type === 2) this.copyright = cstr(sys, d, d + size).text;
				else if (type === 3) this.contentsOffset = i32(sys, d);
				else if (type === 4) this.macros.push(cstr(sys, d, d + size).text);
				p = d + size;
			}
		}
		this.decompressSize = this.compressed ? 0x4000 : this.blockSize - TOPIC_BLOCK_HEADER;
	}

	private readPhrases(): void {
		const ph = this.file('|Phrases');
		if (!ph) return;
		const count = u16(ph, 0);
		const compressedPhrases = this.minorVersion > 16;
		const offStart = compressedPhrases ? 8 : 4;
		const offsets: number[] = [];
		for (let i = 0; i <= count; i++) offsets.push(u16(ph, offStart + i * 2));
		const textStart = offStart + (count + 1) * 2;
		let text: Uint8Array;
		if (compressedPhrases) {
			const size = u32(ph, 4);
			text = hlpLz77Decompress(ph, textStart, ph.length, size);
		} else {
			text = ph.subarray(textStart);
		}
		// offsets count from the start of the offset table
		const base = offsets[0];
		for (let i = 0; i < count; i++) this.phrases.push(text.subarray(offsets[i] - base, offsets[i + 1] - base));
	}

	private readFonts(): void {
		const f = this.file('|FONT');
		if (!f) return;
		const faceCount = u16(f, 0);
		const descCount = u16(f, 2);
		const faceOff = u16(f, 4);
		const descOff = u16(f, 6);
		const faceLen = faceCount ? Math.floor((descOff - faceOff) / faceCount) : 0;
		const faces: string[] = [];
		for (let i = 0; i < faceCount; i++) faces.push(cstr(f, faceOff + i * faceLen, faceOff + (i + 1) * faceLen).text);
		for (let i = 0; i < descCount; i++) {
			const d = descOff + i * 11;
			if (d + 11 > f.length) break;
			const attr = f[d];
			this.fonts.push({
				bold: !!(attr & 1),
				italic: !!(attr & 2),
				underline: !!(attr & 4),
				strikeout: !!(attr & 8),
				smallCaps: !!(attr & 0x20),
				pointSize: f[d + 1] / 2,
				family: f[d + 2],
				faceName: faces[u16(f, d + 3)] ?? '',
				color: [f[d + 5], f[d + 6], f[d + 7]],
				background: [f[d + 8], f[d + 9], f[d + 10]],
			});
		}
	}

	// decompresses every |TOPIC block into one stream; TOPICPOS values map into it
	private readTopicStream(): void {
		const t = this.file('|TOPIC');
		if (!t) throw new HlpParseError('Help file has no topics.');
		const parts: Uint8Array[] = [];
		let total = 0;
		for (let off = 0; off < t.length; off += this.blockSize) {
			const end = Math.min(t.length, off + this.blockSize);
			const body = this.compressed
				? hlpLz77Decompress(t, off + TOPIC_BLOCK_HEADER, end, this.decompressSize)
				: t.subarray(off + TOPIC_BLOCK_HEADER, end);
			// a block never holds more than the decompress size; anything past it is padding
			const clipped = body.subarray(0, Math.min(body.length, this.decompressSize));
			this.blockStarts.push(total);
			parts.push(clipped);
			total += clipped.length;
		}
		const stream = new Uint8Array(total);
		let o = 0;
		for (const part of parts) {
			stream.set(part, o);
			o += part.length;
		}
		this.topicStream = stream;
	}

	// TOPICPOS (block * decompress size + offset counted with the 12 byte header) to stream index
	private posToStream(pos: number): number {
		if (this.minorVersion <= 16) {
			// 3.0 files address the file data directly (2K blocks, header included)
			const block = Math.floor(pos / this.blockSize);
			const inBlock = (pos % this.blockSize) - TOPIC_BLOCK_HEADER;
			return (this.blockStarts[block] ?? Infinity) + inBlock;
		}
		const block = Math.floor(pos / this.decompressSize);
		const inBlock = (pos % this.decompressSize) - TOPIC_BLOCK_HEADER;
		return (this.blockStarts[block] ?? Infinity) + inBlock;
	}

	private blockOfPos(pos: number): number {
		if (this.minorVersion <= 16) return Math.floor(pos / this.blockSize);
		return Math.floor((pos - TOPIC_BLOCK_HEADER) / this.decompressSize);
	}

	private expandPhrases(src: Uint8Array, expectedLen: number): Uint8Array {
		if (!this.phrases.length || src.length >= expectedLen) return src;
		const out = new Uint8Array(expectedLen + 256);
		let n = 0;
		for (let i = 0; i < src.length; i++) {
			const c = src[i];
			if (c > 0 && c < 10 && i + 1 < src.length) {
				const idx = 256 * (c - 1) + src[++i];
				const phrase = this.phrases[idx >>> 1];
				if (phrase) {
					if (n + phrase.length + 1 > out.length) break;
					out.set(phrase, n);
					n += phrase.length;
				}
				if (idx & 1 && n < out.length) out[n++] = 0x20;
			} else if (n < out.length) {
				out[n++] = c;
			}
		}
		return out.subarray(0, Math.min(n, expectedLen));
	}

	private indexLinks(): void {
		const s = this.topicStream;
		const t = this.file('|TOPIC');
		if (!t) return;
		// the first link sits where block 0 says (FirstTopicLink)
		let pos = i32(t, 4);
		let topicOffset = 0;
		let guard = 0;
		const seen = new Set<number>();
		while (pos !== -1 && guard++ < 200000 && !seen.has(pos)) {
			seen.add(pos);
			const at = this.posToStream(pos);
			if (!(at >= 0 && at + 21 <= s.length)) break;
			const blockSize = i32(s, at);
			const dataLen2 = i32(s, at + 4);
			const nextPos = i32(s, at + 12);
			const dataLen1 = i32(s, at + 16);
			const type = s[at + 20];
			const d1 = s.subarray(at + 21, at + dataLen1);
			const raw2 = s.subarray(at + dataLen1, at + blockSize);
			const d2 = this.expandPhrases(raw2, dataLen2);
			const index = this.links.length;
			this.links.push({ pos, type, data1: d1, data2: d2, nextPos });
			if (type === 2) {
				const c = new Cursor(d1, 0, d1.length);
				c.long();
				const browsePrev = c.long();
				const browseNext = c.long();
				const number = c.long();
				const nonScrollPos = c.long();
				const scrollPos = c.long();
				const strings: string[] = [];
				let p = 0;
				while (p < d2.length) {
					const str = cstr(d2, p, d2.length);
					strings.push(str.text);
					p = str.next;
				}
				this.headers.push({
					offset: topicOffset,
					pos,
					number,
					title: strings[0] ?? '',
					macros: strings.slice(1).filter(Boolean),
					browsePrev,
					browseNext,
					nonScrollPos,
					scrollPos,
					linkIndex: index,
				});
			} else if (type === 0x20 || type === 0x23 || type === 1) {
				topicOffset += this.charCount(d1, d2, dataLen2, type);
			}
			// TOPICOFFSET restarts at a new block number times 0x8000
			if (nextPos !== -1 && this.blockOfPos(nextPos) !== this.blockOfPos(pos)) {
				topicOffset = this.blockOfPos(nextPos) * 0x8000;
				// a header that ends its block addresses the text where it starts, in the next block
				if (type === 2) this.headers[this.headers.length - 1].offset = topicOffset;
			}
			pos = nextPos;
		}
	}

	// characters a display record adds to TOPICOFFSET: its text length plus one per picture
	// (WinHelp counts a bitmap as a character of the paragraph)
	private charCount(d1: Uint8Array, d2: Uint8Array, dataLen2: number, type: number): number {
		return dataLen2 + this.countPictures({ pos: 0, type, data1: d1, data2: d2, nextPos: -1 });
	}

	private countPictures(link: TopicLink): number {
		// most records hold no picture command byte at all; skip the full parse for those
		let maybe = false;
		for (let i = 0; i < link.data1.length; i++) {
			const b = link.data1[i];
			if (b >= 0x86 && b <= 0x88) {
				maybe = true;
				break;
			}
		}
		if (!maybe) return 0;
		let n = 0;
		for (const block of this.parseDisplay(link)) {
			const paras = block.kind === 'para' ? [block.para] : block.table.cells.flat();
			for (const p of paras) for (const item of p.items) if (item.kind === 'picture') n++;
		}
		return n;
	}

	private readContext(): void {
		const c = this.file('|CONTEXT');
		if (!c) return;
		this.walkBTree(c, (b, p) => {
			this.contextMap.set(i32(b, p), i32(b, p + 4));
			return 8;
		});
	}

	private readCtxoMap(): void {
		const c = this.file('|CTXOMAP');
		if (!c) return;
		const n = u16(c, 0);
		for (let i = 0; i < n; i++) this.ctxoMap.set(i32(c, 2 + i * 8), i32(c, 6 + i * 8));
	}

	private readTitles(): void {
		const t = this.file('|TTLBTREE');
		if (!t) return;
		this.walkBTree(t, (b, p) => {
			const s = cstr(b, p + 4);
			this.titleMap.set(i32(b, p), s.text);
			return s.next - p;
		});
	}

	get topicCount(): number {
		return this.headers.length;
	}

	contextOffset(hash: number): number | null {
		return this.contextMap.get(hash | 0) ?? null;
	}

	mapIdOffset(id: number): number | null {
		return this.ctxoMap.get(id | 0) ?? null;
	}

	contextIds(): number[] {
		return [...this.contextMap.keys()];
	}

	// the topic header a TOPICOFFSET falls in (the last header at or before it)
	private headerIndexFor(offset: number): number {
		if (!this.headers.length) return -1;
		let best = 0;
		for (let i = 0; i < this.headers.length; i++) {
			if (this.headers[i].offset <= offset) best = i;
			else if ((this.headers[i].offset >>> 15) > (offset >>> 15)) break;
		}
		return best;
	}

	topicTitle(offset: number): string {
		const exact = this.titleMap.get(offset);
		if (exact != null) return exact;
		const idx = this.headerIndexFor(offset);
		return idx >= 0 ? this.headers[idx].title : '';
	}

	topicOffsets(): number[] {
		return this.headers.map((h) => h.offset);
	}

	keywords(): { word: string; count: number; dataOffset: number }[] {
		if (this.keywordList) return this.keywordList;
		const list: { word: string; count: number; dataOffset: number }[] = [];
		const kw = this.file('|KWBTREE');
		if (kw) {
			this.walkBTree(kw, (b, p) => {
				const s = cstr(b, p);
				list.push({ word: s.text, count: u16(b, s.next), dataOffset: i32(b, s.next + 2) });
				return s.next - p + 6;
			});
		}
		this.keywordList = list;
		return list;
	}

	keywordTopics(word: string): HlpKeywordHit[] {
		const entry = this.keywords().find((k) => k.word.toLowerCase() === word.toLowerCase());
		const data = this.file('|KWDATA');
		if (!entry || !data) return [];
		const hits: HlpKeywordHit[] = [];
		for (let i = 0; i < entry.count; i++) {
			const off = i32(data, entry.dataOffset + i * 4);
			hits.push({ offset: off, title: this.topicTitle(off) });
		}
		return hits;
	}

	topic(offset: number): HlpTopic | null {
		const idx = this.headerIndexFor(offset);
		if (idx < 0) return null;
		const h = this.headers[idx];
		const cached = this.topicCache.get(h.offset);
		if (cached) return cached;
		const nextHeader = this.headers[idx + 1]?.linkIndex ?? this.links.length;
		const nonScroll: HlpBlock[] = [];
		const scroll: HlpBlock[] = [];
		const hasNonScroll = h.nonScrollPos !== -1 && h.scrollPos !== -1;
		let inScroll = !hasNonScroll;
		for (let i = h.linkIndex + 1; i < nextHeader; i++) {
			const link = this.links[i];
			if (!inScroll && link.pos === h.scrollPos) inScroll = true;
			if (link.type !== 0x20 && link.type !== 0x23 && link.type !== 1) continue;
			const blocks = this.parseDisplay(link);
			(inScroll ? scroll : nonScroll).push(...blocks);
		}
		const topic: HlpTopic = {
			offset: h.offset,
			number: h.number,
			title: h.title || this.titleMap.get(h.offset) || '',
			macros: h.macros,
			browsePrev: h.browsePrev,
			browseNext: h.browseNext,
			nonScroll,
			scroll,
		};
		this.topicCache.set(h.offset, topic);
		return topic;
	}

	private parseDisplay(link: TopicLink): HlpBlock[] {
		const cached = this.displayCache.get(link.data1);
		if (cached) return cached;
		const blocks = this.parseDisplayRecord(link);
		this.displayCache.set(link.data1, blocks);
		return blocks;
	}

	private parseDisplayRecord(link: TopicLink): HlpBlock[] {
		const d1 = link.data1;
		const d2 = link.data2;
		const c = new Cursor(d1, 0, d1.length);
		let textPos = 0;
		const nextString = (): string => {
			if (textPos >= d2.length) return '';
			const s = cstr(d2, textPos, d2.length);
			textPos = s.next;
			return s.text;
		};
		c.clong();
		if (link.type === 0x20 || link.type === 0x23) c.cword();
		let table: HlpTable | null = null;
		if (link.type === 0x23) {
			const cols = c.byte();
			const tableType = c.byte();
			if (tableType === 0 || tableType === 2) c.sword();
			const columns: { gap: number; width: number }[] = [];
			for (let i = 0; i < cols; i++) columns.push({ gap: c.sword(), width: c.sword() });
			table = { columns, cells: columns.map(() => []) };
		}
		const out: HlpBlock[] = [];
		let font = 0;
		let link2: HlpRun['link'] | undefined;
		let guard = 0;
		while (!c.done && guard++ < 10000) {
			let column = -1;
			if (table) {
				column = c.sword();
				if (column === -1) break;
			}
			c.byte();
			c.byte();
			c.word();
			const bits = c.word();
			const para: HlpParagraph = {
				spaceAbove: 0,
				spaceBelow: 0,
				spaceLines: 0,
				leftIndent: 0,
				rightIndent: 0,
				firstIndent: 0,
				align: 'left',
				boxed: false,
				tabs: [],
				items: [],
			};
			if (bits & 0x0001) c.clong();
			if (bits & 0x0002) para.spaceAbove = c.cshort();
			if (bits & 0x0004) para.spaceBelow = c.cshort();
			if (bits & 0x0008) para.spaceLines = c.cshort();
			if (bits & 0x0010) para.leftIndent = c.cshort();
			if (bits & 0x0020) para.rightIndent = c.cshort();
			if (bits & 0x0040) para.firstIndent = c.cshort();
			if (bits & 0x0100) {
				para.boxed = c.byte() !== 0;
				c.sword();
			}
			if (bits & 0x0200) {
				const n = c.cshort();
				for (let i = 0; i < n; i++) {
					const stop = c.cword();
					if (stop & 0x4000) c.cword();
					para.tabs.push(stop & 0x3fff);
				}
			}
			if (bits & 0x0400) para.align = 'right';
			else if (bits & 0x0800) para.align = 'center';
			const pushText = (text: string): void => {
				if (!text) return;
				para.items.push({ kind: 'text', run: { text, font, link: link2 } });
			};
			const flush = (): void => {
				if (table && column >= 0) {
					para.column = column;
					table.cells[column]?.push({ ...para, items: [...para.items] });
				} else {
					out.push({ kind: 'para', para: { ...para, items: [...para.items] } });
				}
				para.items = [];
			};
			pushText(nextString());
			let ended = false;
			while (!c.done) {
				const cmd = c.byte();
				if (cmd === 0xff) {
					ended = true;
					break;
				}
				switch (cmd) {
					case 0x20:
						c.long();
						break;
					case 0x21:
						c.word();
						break;
					case 0x80:
						font = c.word();
						break;
					case 0x81:
						para.items.push({ kind: 'break' });
						break;
					case 0x82:
						flush();
						break;
					case 0x83:
						para.items.push({ kind: 'tab' });
						break;
					case 0x86:
					case 0x87:
					case 0x88: {
						const picType = c.byte();
						const size = c.slong();
						if (picType === 0x22) c.cword();
						const start = c.p;
						let picture = -1;
						if (picType === 3 || picType === 0x22) {
							// embedded-by-reference picture: type word, then |bmN number
							const pc = new Cursor(d1, start, start + size);
							pc.word();
							picture = pc.word();
						}
						c.p = start + size;
						para.items.push({
							kind: 'picture',
							picture,
							align: cmd === 0x86 ? 'inline' : cmd === 0x87 ? 'left' : 'right',
							link: link2,
						});
						break;
					}
					case 0x89:
						link2 = undefined;
						break;
					case 0x8b:
						pushText(' ');
						break;
					case 0x8c:
						pushText('‑');
						break;
					case 0xc8:
					case 0xcc: {
						const len = c.word();
						const macro = cstr(d1, c.p, c.p + len).text;
						c.p += len;
						link2 = { popup: false, target: { kind: 'macro', macro }, noFontChange: cmd === 0xcc };
						break;
					}
					case 0xe0:
					case 0xe1:
						link2 = { popup: cmd === 0xe0, target: { kind: 'offset', offset: c.long() }, noFontChange: false };
						break;
					case 0xe2:
					case 0xe3:
					case 0xe6:
					case 0xe7:
						link2 = {
							popup: cmd === 0xe2 || cmd === 0xe6,
							target: { kind: 'hash', hash: c.long() },
							noFontChange: cmd >= 0xe6,
						};
						break;
					case 0xea:
					case 0xeb:
					case 0xee:
					case 0xef: {
						const len = c.word();
						const end = c.p + len;
						const kind = c.byte();
						const hash = c.long();
						let file: string | undefined;
						let window: string | undefined;
						if (kind === 1) c.byte();
						else if (kind === 4) c.byte();
						else if (kind === 6) {
							const f = cstr(d1, c.p, end);
							file = f.text;
							c.p = f.next;
							if (c.p < end) window = cstr(d1, c.p, end).text;
						}
						c.p = end;
						link2 = {
							popup: cmd === 0xea || cmd === 0xee,
							target: { kind: 'hash', hash, file, window },
							noFontChange: cmd >= 0xee,
						};
						break;
					}
					default:
						// unknown command: stop this record rather than misread the rest
						c.p = c.end;
						break;
				}
				pushText(nextString());
			}
			if (para.items.length) flush();
			if (!ended && !table) break;
		}
		if (table) out.push({ kind: 'table', table });
		return out;
	}

	// a |bmN picture (Windows 3.x SHG/MRB bitmap) decoded to RGBA, or null when unsupported
	picture(n: number): HlpBitmap | null {
		const data = this.file(`|bm${n}`);
		if (!data) return null;
		return decodeHlpPicture(data);
	}
}

export interface HlpBitmap {
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
	// hotspot rectangles of segmented hypergraphics (SHG), in bitmap pixels
	hotspots: { x: number; y: number; w: number; h: number; popup: boolean; hash: number | null; macro: string | null }[];
}

function runLengthDecode(src: Uint8Array, size: number): Uint8Array {
	const out = new Uint8Array(size);
	let n = 0;
	let p = 0;
	while (p < src.length && n < size) {
		const c = src[p++];
		if (c & 0x80) {
			const count = c & 0x7f;
			for (let i = 0; i < count && n < size; i++) out[n++] = src[p++];
		} else {
			const v = src[p++];
			for (let i = 0; i < c && n < size; i++) out[n++] = v;
		}
	}
	return out;
}

// first picture of an SHG/MRB container; DIB and DDB bitmaps only (metafiles return null)
export function decodeHlpPicture(data: Uint8Array): HlpBitmap | null {
	const magic = u16(data, 0);
	if (magic !== 0x506c && magic !== 0x706c) return null;
	const count = u16(data, 2);
	if (!count) return null;
	const pic = u32(data, 4);
	const type = data[pic];
	const packing = data[pic + 1];
	if (type !== 5 && type !== 6) return null;
	const c = new Cursor(data, pic + 2, data.length);
	c.clong();
	c.clong();
	c.cword();
	const bitCount = c.cword();
	const width = c.clong();
	const height = c.clong();
	let colorsUsed = c.clong();
	c.clong();
	const compSize = c.clong();
	const hotSize = c.clong();
	const compOff = u32(data, c.p);
	const hotOff = u32(data, c.p + 4);
	c.p += 8;
	if (!width || !height || width > 4096 || height > 4096) return null;
	if (type === 5) colorsUsed = 0;
	const paletteCount = bitCount <= 8 ? colorsUsed || 1 << bitCount : 0;
	const palette: [number, number, number][] = [];
	if (type === 6) {
		for (let i = 0; i < paletteCount; i++) {
			const q = c.p + i * 4;
			palette.push([data[q + 2], data[q + 1], data[q]]);
		}
	} else if (bitCount === 1) {
		palette.push([0, 0, 0], [255, 255, 255]);
	}
	const stride = Math.floor((width * bitCount + 31) / 32) * 4;
	const rawSize = stride * height;
	const comp = data.subarray(pic + compOff, pic + compOff + compSize);
	let pixels: Uint8Array;
	if (packing === 0) pixels = comp;
	else if (packing === 1) pixels = runLengthDecode(comp, rawSize);
	else if (packing === 2) pixels = hlpLz77Decompress(comp, 0, comp.length, rawSize);
	else if (packing === 3) {
		const lz = hlpLz77Decompress(comp, 0, comp.length, rawSize);
		pixels = runLengthDecode(lz, rawSize);
	} else return null;
	// DDBs are word aligned top-down; DIBs dword aligned bottom-up
	const ddbStride = type === 5 ? Math.floor((width * bitCount + 15) / 16) * 2 : stride;
	const rgba = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) {
		const row = type === 5 ? y * ddbStride : (height - 1 - y) * stride;
		for (let x = 0; x < width; x++) {
			let r = 0;
			let g = 0;
			let b = 0;
			if (bitCount <= 8) {
				const bitPos = x * bitCount;
				const byte = pixels[row + (bitPos >>> 3)] ?? 0;
				const idx = (byte >>> (8 - bitCount - (bitPos & 7))) & ((1 << bitCount) - 1);
				const col = palette[idx] ?? [0, 0, 0];
				[r, g, b] = col;
			} else if (bitCount === 24) {
				const q = row + x * 3;
				b = pixels[q];
				g = pixels[q + 1];
				r = pixels[q + 2];
			} else {
				return null;
			}
			const o = (y * width + x) * 4;
			rgba[o] = r;
			rgba[o + 1] = g;
			rgba[o + 2] = b;
			rgba[o + 3] = 255;
		}
	}
	const hotspots: HlpBitmap['hotspots'] = [];
	if (hotSize > 0 && hotOff) {
		const h = pic + hotOff;
		if (data[h] === 1) {
			const n = u16(data, h + 1);
			const macroSize = u32(data, h + 3);
			const spots = h + 7;
			let strings = spots + n * 15 + macroSize;
			for (let i = 0; i < n; i++) {
				const s = spots + i * 15;
				const id0 = data[s];
				const ctx = cstr(data, strings);
				strings = ctx.next;
				const cname = cstr(data, strings);
				strings = cname.next;
				const isMacro = id0 === 0xcc || id0 === 0xc8;
				hotspots.push({
					popup: id0 === 0xe2 || id0 === 0xe6 || id0 === 0xea || id0 === 0xee,
					x: u16(data, s + 3),
					y: u16(data, s + 5),
					w: u16(data, s + 7),
					h: u16(data, s + 9),
					hash: isMacro ? null : i32(data, s + 11) || hlpContextHash(cname.text),
					macro: isMacro ? cname.text : null,
				});
			}
		}
	}
	return { width, height, rgba, hotspots };
}
