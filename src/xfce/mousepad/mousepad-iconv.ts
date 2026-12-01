// musl src/locale/iconv.c, iconv_close.c and src/multibyte (mbrtowc.c,
// wcrtomb.c, wctomb.c, internal.c) as the Emscripten 7.0.1 sysroot links
// them into mousepad.wasm: GLib 2.86 there is configured with the libc iconv
// and the wasm data package ships no charset.alias, so g_convert reaches
// exactly these functions. Translated line by line; pointers are a byte
// array plus an offset, size_t values are boxes, errno is iconv_errno ().
// SPDX-License-Identifier: MIT
// musl: Copyright 2005-2020 Rich Felker, et al.
import {
	charmaps_data, charmaps_length, legacy_chars_data, legacy_chars_length, jis0208_data, gb18030_data, big5_data,
	hkscs_data, hkscs_length, ksc_data,
} from './mousepad-iconv-tables';

// errno values of the Emscripten sysroot (wasi errno numbering)
export const E2BIG = 1;
export const EINVAL = 28;
export const EILSEQ = 25;

let errno = 0;
export function iconv_errno(): number {
	return errno;
}

const UTF_32BE = 0o300;
const UTF_16LE = 0o301;
const UTF_16BE = 0o302;
const UTF_32LE = 0o303;
const UCS2BE = 0o304;
const UCS2LE = 0o305;
const WCHAR_T = 0o306;
const US_ASCII = 0o307;
const UTF_8 = 0o310;
const UTF_16 = 0o312;
const UTF_32 = 0o313;
const UCS2 = 0o314;
const EUC_JP = 0o320;
const SHIFT_JIS = 0o321;
const ISO2022_JP = 0o322;
const GB18030 = 0o330;
const GBK = 0o331;
const GB2312 = 0o332;
const BIG5 = 0o340;
const EUC_KR = 0o350;

// the tables of mousepad-iconv-tables.ts, decoded on first use: most
// sessions never leave UTF-8
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function decodeTable<T extends Uint8Array | Uint16Array>(data: string, out: T): T {
	let prev = 0, n = 0;
	for (let i = 0; i < data.length;) {
		let v = 0, shift = 0, digit: number;
		do {
			digit = alphabet.indexOf(data[i++]);
			v |= (digit & 31) << shift;
			shift += 5;
		} while (digit & 32);
		prev += (v >>> 1) ^ -(v & 1);
		out[n++] = prev;
	}
	if (n !== out.length) throw Error('mousepad-iconv: table length ' + n + ' instead of ' + out.length);
	return out;
}

interface Tables {
	charmaps: Uint8Array;
	legacy_chars: Uint16Array;
	jis0208: Uint16Array;
	gb18030: Uint16Array;
	big5: Uint16Array;
	hkscs: Uint16Array;
	ksc: Uint16Array;
	rev_jis: Uint16Array;
}
let tables: Tables | undefined;
function T(): Tables {
	if (tables) return tables;
	// the sizes iconv.c declares; decodeTable throws when a regenerated
	// table no longer has them
	const jis0208 = decodeTable(jis0208_data, new Uint16Array(84 * 94));
	return (tables = {
		charmaps: decodeTable(charmaps_data, new Uint8Array(charmaps_length)),
		legacy_chars: decodeTable(legacy_chars_data, new Uint16Array(legacy_chars_length)),
		jis0208,
		gb18030: decodeTable(gb18030_data, new Uint16Array(126 * 190)),
		big5: decodeTable(big5_data, new Uint16Array(89 * 157)),
		hkscs: decodeTable(hkscs_data, new Uint16Array(hkscs_length)),
		ksc: decodeTable(ksc_data, new Uint16Array(93 * 94)),
		rev_jis: revJis(jis0208),
	});
}

// revjis.h is every nonzero jis0208 index (row * 256 + column) ordered by
// the code point it maps to, ties by index; equal to the shipped header
function revJis(jis0208: Uint16Array): Uint16Array {
	const idx: number[] = [];
	for (let r = 0; r < 84; r++)
		for (let c = 0; c < 94; c++)
			if (jis0208[r * 94 + c]) idx.push(r * 256 + c);
	const value = (j: number) => jis0208[(j >> 8) * 94 + (j & 255)];
	idx.sort((a, b) => value(a) - value(b) || a - b);
	return Uint16Array.from(idx);
}

// the decoded tables, for mousepad-encoding.test.mjs
export function mousepad_iconv_tables(): Readonly<Tables> {
	return T();
}

// the C strings handed to iconv_open: their bytes up to the first NUL
function cString(name: string): Uint8Array {
	const bytes = new TextEncoder().encode(name);
	const nul = bytes.indexOf(0);
	const out = new Uint8Array((nul < 0 ? bytes.length : nul) + 1);
	out.set(nul < 0 ? bytes : bytes.subarray(0, nul));
	return out;
}

function strlen(s: Uint8Array, at: number): number {
	let n = 0;
	while (s[at + n]) n++;
	return n;
}

function fuzzycmp(a: Uint8Array, ai: number, b: Uint8Array, bi: number): number {
	for (; a[ai] && b[bi]; ai++, bi++) {
		while (a[ai] && ((a[ai] | 32) - 0x61) >>> 0 > 26 && (a[ai] - 0x30) >>> 0 > 10) ai++;
		if ((a[ai] | 32) !== b[bi]) return 1;
	}
	return a[ai] !== b[bi] ? 1 : 0;
}

function find_charmap(name: Uint8Array): number {
	const charmaps = T().charmaps;
	let s: number;
	let a = name, ai = 0;
	// "utf8"
	if (!a[0]) {
		a = charmaps;
		ai = 0;
	}
	for (s = 0; charmaps[s];) {
		if (!fuzzycmp(a, ai, charmaps, s)) {
			for (; charmaps[s]; s += strlen(charmaps, s) + 1);
			return s + 1;
		}
		s += strlen(charmaps, s) + 1;
		if (!charmaps[s]) {
			if (charmaps[s + 1] > 0o200) s += 2;
			else s += 2 + (64 - charmaps[s + 1]) * 5;
		}
	}
	return -1;
}

// struct stateful_cd
interface StatefulCd {
	base_cd: number;
	state: number;
}
// iconv_t: an odd number (to and from offsets), or a struct stateful_cd
export type IconvT = number | StatefulCd;

function combine_to_from(t: number, f: number): number {
	return f << 16 | t << 1 | 1;
}

function extract_from(cd: number): number {
	return cd >>> 16;
}

function extract_to(cd: number): number {
	return cd >>> 1 & 0x7fff;
}

export function iconv_open(to: string, from: string): IconvT {
	const charmaps = T().charmaps;
	let f: number, t: number;

	if ((t = find_charmap(cString(to))) === -1
		|| (f = find_charmap(cString(from))) === -1
		|| (charmaps[t] >= 0o330)) {
		errno = EINVAL;
		return -1;
	}
	let cd: IconvT = combine_to_from(t, f);

	switch (charmaps[f]) {
		case UTF_16:
		case UTF_32:
		case UCS2:
		case ISO2022_JP:
			cd = { base_cd: cd, state: 0 };
	}

	return cd;
}

export function iconv_close(_cd: IconvT): number {
	return 0;
}

function get_16(s: Uint8Array, at: number, e: number): number {
	e &= 1;
	return s[at + e] << 8 | s[at + 1 - e];
}

function put_16(s: Uint8Array, at: number, c: number, e: number): void {
	e &= 1;
	s[at + e] = c >>> 8;
	s[at + 1 - e] = c;
}

function get_32(s: Uint8Array, at: number, e: number): number {
	e &= 3;
	return (s[at + e] << 24 | s[at + (e ^ 1)] << 16 | s[at + (e ^ 2)] << 8 | s[at + (e ^ 3)]) >>> 0;
}

function put_32(s: Uint8Array, at: number, c: number, e: number): void {
	e &= 3;
	s[at + (e ^ 0)] = c >>> 24;
	s[at + (e ^ 1)] = c >>> 16;
	s[at + (e ^ 2)] = c >>> 8;
	s[at + (e ^ 3)] = c;
}

// src/multibyte/internal.c bittab and internal.h
const R = (a: number, b: number) => ((a === 0x80 ? 0x40 - b : 0 - a) << 23) >>> 0;
const C = (x: number) => (x < 2 ? 0xffffffff : (R(0x80, 0xc0) | x) >>> 0);
const D = (x: number) => C(x + 16);
const E = (x: number) => ((x === 0 ? R(0xa0, 0xc0) : x === 0xd ? R(0x80, 0xa0) : R(0x80, 0xc0))
	| (R(0x80, 0xc0) >>> 6)
	| x) >>> 0;
const F = (x: number) => ((x >= 5 ? 0 : x === 0 ? R(0x90, 0xc0) : x === 4 ? R(0x80, 0x90) : R(0x80, 0xc0))
	| (R(0x80, 0xc0) >>> 6)
	| (R(0x80, 0xc0) >>> 12)
	| x) >>> 0;
const bittab: readonly number[] = [
	...[0x2, 0x3, 0x4, 0x5, 0x6, 0x7, 0x8, 0x9, 0xa, 0xb, 0xc, 0xd, 0xe, 0xf].map(C),
	...Array.from({ length: 16 }, (_, x) => D(x)),
	...Array.from({ length: 16 }, (_, x) => E(x)),
	...[0x0, 0x1, 0x2, 0x3, 0x4].map(F),
];
const SA = 0xc2;
const SB = 0xf4;
const OOB = (c: number, b: number) => (((b >> 3) - 0x10) | ((b >> 3) + ((c | 0) >> 26))) & ~7;

// mbrtowc in the UTF-8 locale iconv switches to (MB_CUR_MAX 4); st is the
// mbstate_t, its first unsigned
function mbrtowc(wc: { value: number }, src: Uint8Array, at: number, n: number, st: { value: number }): number {
	let c: number;
	const N = n;

	c = st.value;

	if (!n) return -2;
	if (!c) {
		if (src[at] < 0x80) return (wc.value = src[at]) ? 1 : 0;
		if ((src[at] - SA) >>> 0 > SB - SA) return mbrtowc_ilseq(st);
		c = bittab[src[at++] - SA]; n--;
	}

	if (n) {
		if (OOB(c, src[at])) return mbrtowc_ilseq(st);
		for (;;) {
			c = (c << 6 | src[at++] - 0x80) >>> 0; n--;
			if (!(c & 0x80000000)) {
				st.value = 0;
				wc.value = c;
				return N - n;
			}
			if (n) {
				if ((src[at] - 0x80) >>> 0 >= 0x40) return mbrtowc_ilseq(st);
				continue;
			}
			break;
		}
	}

	st.value = c;
	return -2;
}

function mbrtowc_ilseq(st: { value: number }): number {
	st.value = 0;
	errno = EILSEQ;
	return -1;
}

// wctomb, which is wcrtomb with a NULL state; -1 is (size_t)-1
function wctomb(s: Uint8Array, at: number, wc: number): number {
	wc >>>= 0;
	if (wc < 0x80) {
		s[at] = wc;
		return 1;
	} else if (wc < 0x800) {
		s[at++] = 0xc0 | (wc >>> 6);
		s[at] = 0x80 | (wc & 0x3f);
		return 2;
	} else if (wc < 0xd800 || (wc - 0xe000) >>> 0 < 0x2000) {
		s[at++] = 0xe0 | (wc >>> 12);
		s[at++] = 0x80 | ((wc >>> 6) & 0x3f);
		s[at] = 0x80 | (wc & 0x3f);
		return 3;
	} else if ((wc - 0x10000) >>> 0 < 0x100000) {
		s[at++] = 0xf0 | (wc >>> 18);
		s[at++] = 0x80 | ((wc >>> 12) & 0x3f);
		s[at++] = 0x80 | ((wc >>> 6) & 0x3f);
		s[at] = 0x80 | (wc & 0x3f);
		return 4;
	}
	errno = EILSEQ;
	return -1;
}

function legacy_map(map: number, c: number): number {
	const { charmaps, legacy_chars } = T();
	const type = charmaps[map - 1];
	if (c < 4 * type) return c;
	let x = c - 4 * type;
	const s = 2 * x % 8;
	const i = map + Math.floor(x * 5 / 4);
	x = charmaps[i] >> s | (charmaps[i + 1] << (8 - s)) & 1023;
	return x < 256 ? x : legacy_chars[x - 256];
}

function uni_to_jis(c: number): number {
	const { jis0208, rev_jis } = T();
	let nel = rev_jis.length;
	let d: number, j: number, i: number, b = 0;
	for (;;) {
		i = nel >>> 1;
		j = rev_jis[b + i];
		d = jis0208[(j >>> 8) * 94 + (j & 255)];
		if (d === c) return j + 0x2121;
		else if (nel === 1) return 0;
		else if (c < d)
			nel = nel >>> 1;
		else {
			b += i;
			nel -= nel >>> 1;
		}
	}
}

// char **: a buffer and the offset the pointer is at
export interface IconvPointer {
	buf: Uint8Array;
	pos: number;
}
// size_t *
export interface IconvSize {
	value: number;
}

// the HKSCS characters that map to two code points, as UTF-8
const hkscs_pairs = Uint8Array.of(
	0o303, 0o212, 0o314, 0o204,
	0o303, 0o212, 0o314, 0o214,
	0o303, 0o252, 0o314, 0o204,
	0o303, 0o252, 0o314, 0o214,
	0);

// a NULL in or *in returns 0, as the reset call of g_convert_with_iconv does;
// (size_t)-1 is -1
export function iconv(cdArg: IconvT, inp: IconvPointer | null, inb: IconvSize, out: IconvPointer, outb: IconvSize): number {
	const { charmaps, jis0208, gb18030, big5, hkscs, ksc } = T();
	let x = 0;
	let scd: StatefulCd | null = null;
	let cd: number;
	if (typeof cdArg !== 'number') {
		scd = cdArg;
		cd = scd.base_cd;
	} else cd = cdArg;
	const to = extract_to(cd);
	const from = extract_from(cd);
	const map = from + 1;
	const tomap = to + 1;
	const st = { value: 0 };
	const wc = { value: 0 };
	let c: number, d: number;
	let k: number, l: number;
	let err: number;
	let type = charmaps[map - 1];
	let totype = charmaps[tomap - 1];

	if (!inp || !inb.value) return 0;

	const ib = inp.buf;
	fail: {
		loop: for (; inb.value; inp.pos += l, inb.value -= l) {
			const p = inp.pos;
			c = ib[p];
			l = 1;

			decode: switch (type) {
				case UTF_8:
					if (c < 128) break;
					l = mbrtowc(wc, ib, p, inb.value, st);
					if (l === -1) { err = EILSEQ; break fail; }
					if (l === -2) { err = EINVAL; break fail; }
					c = wc.value;
					break;
				case US_ASCII:
					if (c >= 128) { err = EILSEQ; break fail; }
					break;
				case WCHAR_T:
				case UTF_32BE:
				case UTF_32LE:
					l = 4;
					if (inb.value < 4) { err = EINVAL; break fail; }
					// wchar_t is a little-endian int on wasm32
					c = type === WCHAR_T ? get_32(ib, p, 3) : get_32(ib, p, type);
					if ((c - 0xd800) >>> 0 < 0x800 || c >= 0x110000) { err = EILSEQ; break fail; }
					break;
				case UCS2BE:
				case UCS2LE:
				case UTF_16BE:
				case UTF_16LE:
					l = 2;
					if (inb.value < 2) { err = EINVAL; break fail; }
					c = get_16(ib, p, type);
					if ((c - 0xdc00) >>> 0 < 0x400) { err = EILSEQ; break fail; }
					if ((c - 0xd800) >>> 0 < 0x400) {
						if ((type - UCS2BE) >>> 0 < 2) { err = EILSEQ; break fail; }
						l = 4;
						if (inb.value < 4) { err = EINVAL; break fail; }
						d = get_16(ib, p + 2, type);
						if ((d - 0xdc00) >>> 0 >= 0x400) { err = EILSEQ; break fail; }
						c = ((c - 0xd7c0) << 10) + (d - 0xdc00);
					}
					break;
				case UCS2:
				case UTF_16:
					l = 0;
					if (!scd!.state) {
						if (inb.value < 2) { err = EINVAL; break fail; }
						c = get_16(ib, p, 0);
						scd!.state = type === UCS2
							? c === 0xfffe ? UCS2LE : UCS2BE
							: c === 0xfffe ? UTF_16LE : UTF_16BE;
						if (c === 0xfffe || c === 0xfeff)
							l = 2;
					}
					type = scd!.state;
					continue loop;
				case UTF_32:
					l = 0;
					if (!scd!.state) {
						if (inb.value < 4) { err = EINVAL; break fail; }
						c = get_32(ib, p, 0);
						scd!.state = c === 0xfffe0000 ? UTF_32LE : UTF_32BE;
						if (c === 0xfffe0000 || c === 0xfeff)
							l = 4;
					}
					type = scd!.state;
					continue loop;
				case SHIFT_JIS:
					if (c < 128) break;
					if ((c - 0xa1) >>> 0 <= 0xdf - 0xa1) {
						c += 0xff61 - 0xa1;
						break;
					}
					l = 2;
					if (inb.value < 2) { err = EINVAL; break fail; }
					d = ib[p + 1];
					if ((c - 129) >>> 0 <= 159 - 129) c -= 129;
					else if ((c - 224) >>> 0 <= 239 - 224) c -= 193;
					else { err = EILSEQ; break fail; }
					c *= 2;
					if ((d - 64) >>> 0 <= 158 - 64) {
						if (d === 127) { err = EILSEQ; break fail; }
						if (d > 127) d--;
						d -= 64;
					} else if ((d - 159) >>> 0 <= 252 - 159) {
						c++;
						d -= 159;
					} else {
						err = EILSEQ; break fail;
					}
					if (c >= 84) { err = EILSEQ; break fail; }
					c = jis0208[c * 94 + d];
					if (!c) { err = EILSEQ; break fail; }
					break;
				case EUC_JP:
					if (c < 128) break;
					l = 2;
					if (inb.value < 2) { err = EINVAL; break fail; }
					d = ib[p + 1];
					if (c === 0x8e) {
						c = d;
						if ((c - 0xa1) >>> 0 > 0xdf - 0xa1) { err = EILSEQ; break fail; }
						c += 0xff61 - 0xa1;
						break;
					}
					c = (c - 0xa1) >>> 0;
					d = (d - 0xa1) >>> 0;
					if (c >= 84 || d >= 94) { err = EILSEQ; break fail; }
					c = jis0208[c * 94 + d];
					if (!c) { err = EILSEQ; break fail; }
					break;
				case ISO2022_JP:
					if (c >= 128) { err = EILSEQ; break fail; }
					if (c === 0x1b) {
						l = 3;
						if (inb.value < 3) { err = EINVAL; break fail; }
						c = ib[p + 1];
						d = ib[p + 2];
						if (c !== 0x28 && c !== 0x24) { err = EILSEQ; break fail; }
						switch (128 * (c === 0x24 ? 1 : 0) + d) {
							case 0x42: scd!.state = 0; continue loop;
							case 0x4a: scd!.state = 1; continue loop;
							case 0x49: scd!.state = 4; continue loop;
							case 128 + 0x40: scd!.state = 2; continue loop;
							case 128 + 0x42: scd!.state = 3; continue loop;
						}
						err = EILSEQ; break fail;
					}
					switch (scd!.state) {
						case 1:
							if (c === 0x5c) c = 0xa5;
							if (c === 0x7e) c = 0x203e;
							break;
						case 2:
						case 3:
							l = 2;
							if (inb.value < 2) { err = EINVAL; break fail; }
							d = ib[p + 1];
							c = (c - 0x21) >>> 0;
							d = (d - 0x21) >>> 0;
							if (c >= 84 || d >= 94) { err = EILSEQ; break fail; }
							c = jis0208[c * 94 + d];
							if (!c) { err = EILSEQ; break fail; }
							break;
						case 4:
							if ((c - 0x60) >>> 0 < 0x1f) { err = EILSEQ; break fail; }
							if ((c - 0x21) >>> 0 < 0x5e) c += 0xff61 - 0x21;
							break;
					}
					break;
				case GB2312:
				case GBK:
				case GB18030:
					// the fall-through chain GB2312 -> GBK -> GB18030
					if (type === GB2312) {
						if (c < 128) break;
						if (c < 0xa1) { err = EILSEQ; break fail; }
					}
					if (type === GB2312 || type === GBK) {
						if (c === 128) {
							c = 0x20ac;
							break;
						}
					}
					if (c < 128) break;
					c = (c - 0x81) >>> 0;
					if (c >= 126) { err = EILSEQ; break fail; }
					l = 2;
					if (inb.value < 2) { err = EINVAL; break fail; }
					d = ib[p + 1];
					if (d < 0xa1 && type === GB2312) { err = EILSEQ; break fail; }
					if ((d - 0x40) >>> 0 >= 191 || d === 127) {
						if ((d - 0x30) >>> 0 > 9 || type !== GB18030) { err = EILSEQ; break fail; }
						l = 4;
						if (inb.value < 4) { err = EINVAL; break fail; }
						c = (10 * c + d - 0x30) * 1260;
						d = ib[p + 2];
						if ((d - 0x81) >>> 0 > 126) { err = EILSEQ; break fail; }
						c += 10 * (d - 0x81);
						d = ib[p + 3];
						if ((d - 0x30) >>> 0 > 9) { err = EILSEQ; break fail; }
						c += d - 0x30;
						c += 128;
						for (d = 0; d <= c;) {
							k = 0;
							for (let i = 0; i < 126 * 190; i++)
								if ((gb18030[i] - d) >>> 0 <= (c - d) >>> 0)
									k++;
							d = c + 1;
							c += k;
						}
						break;
					}
					d -= 0x40;
					if (d > 63) d--;
					c = gb18030[c * 190 + d];
					break;
				case BIG5:
					if (c < 128) break;
					l = 2;
					if (inb.value < 2) { err = EINVAL; break fail; }
					d = ib[p + 1];
					if ((d - 0x40) >>> 0 >= 0xff - 0x40 || (d - 0x7f) >>> 0 < 0xa1 - 0x7f) { err = EILSEQ; break fail; }
					d -= 0x40;
					if (d > 0x3e) d -= 0x22;
					if ((c - 0xa1) >>> 0 >= 0xfa - 0xa1) {
						if ((c - 0x87) >>> 0 >= 0xff - 0x87) { err = EILSEQ; break fail; }
						if (c < 0xa1) c -= 0x87;
						else c -= 0x87 + (0xfa - 0xa1);
						const n = c * 157 + d;
						c = ((hkscs[4867 + Math.floor(n / 16)] >> n % 16) % 2) << 17
							| hkscs[n];
						// A few HKSCS characters map to pairs of UCS
						// characters. These are mapped to surrogate
						// range in the hkscs table then hard-coded
						// here. Ugly, yes.
						if (Math.floor(c / 256) === 0xdc) {
							const tmp = new Uint8Array(8);
							const ptmp = { buf: tmp, pos: 0 };
							const tmpx = iconv(combine_to_from(to, find_charmap(cString('utf8'))),
								{ buf: hkscs_pairs, pos: c % 256 }, { value: 4 },
								ptmp, { value: tmp.length });
							const tmplen = ptmp.pos;
							if (tmplen > outb.value) { err = E2BIG; break fail; }
							if (tmpx) x++;
							out.buf.set(tmp.subarray(0, tmplen), out.pos);
							out.pos += tmplen;
							outb.value -= tmplen;
							continue loop;
						}
						if (!c) { err = EILSEQ; break fail; }
						break;
					}
					c -= 0xa1;
					c = big5[c * 157 + d] | (c === 0x27 && (d === 0x3a || d === 0x3c || d === 0x42) ? 1 : 0) << 17;
					if (!c) { err = EILSEQ; break fail; }
					break;
				case EUC_KR:
					if (c < 128) break;
					l = 2;
					if (inb.value < 2) { err = EINVAL; break fail; }
					d = ib[p + 1];
					c = (c - 0xa1) >>> 0;
					d = (d - 0xa1) >>> 0;
					if (c >= 93 || d >= 94) {
						c = (c + (0xa1 - 0x81)) >>> 0;
						d = (d + 0xa1) >>> 0;
						if (c > 0xc6 - 0x81 || c === 0xc6 - 0x81 && d > 0x52) { err = EILSEQ; break fail; }
						if ((d - 0x41) >>> 0 < 26) d = d - 0x41;
						else if ((d - 0x61) >>> 0 < 26) d = d - 0x61 + 26;
						else if ((d - 0x81) >>> 0 < 0xff - 0x81) d = d - 0x81 + 52;
						else { err = EILSEQ; break fail; }
						if (c < 0x20) c = 178 * c + d;
						else c = 178 * 0x20 + 84 * (c - 0x20) + d;
						c += 0xac00;
						for (d = 0xac00; d <= c;) {
							k = 0;
							for (let i = 0; i < 93 * 94; i++)
								if ((ksc[i] - d) >>> 0 <= (c - d) >>> 0)
									k++;
							d = c + 1;
							c += k;
						}
						break;
					}
					c = ksc[c * 94 + d];
					if (!c) { err = EILSEQ; break fail; }
					break;
				default:
					if (!c) break decode;
					c = legacy_map(map, c);
					if (!c) { err = EILSEQ; break fail; }
			}

			const ob = out.buf;
			switch (totype) {
				case WCHAR_T:
					if (outb.value < 4) { err = E2BIG; break fail; }
					put_32(ob, out.pos, c, 3);
					out.pos += 4;
					outb.value -= 4;
					break;
				case UTF_8:
					if (outb.value < 4) {
						const tmp = new Uint8Array(4);
						k = wctomb(tmp, 0, c);
						if (k === -1 || outb.value < k) { err = E2BIG; break fail; }
						ob.set(tmp.subarray(0, k), out.pos);
					} else k = wctomb(ob, out.pos, c);
					// This failure condition should be unreachable, but
					// is included to prevent decoder bugs from translating
					// into advancement outside the output buffer range.
					if (k === -1 || k > 4) { err = EILSEQ; break fail; }
					out.pos += k;
					outb.value -= k;
					break;
				case SHIFT_JIS:
				case EUC_JP:
				case ISO2022_JP: {
					const r = encode_jis(totype, c, out, outb);
					if (r.kind === 'toobig') { err = E2BIG; break fail; }
					if (r.kind === 'done') break;
					if (r.kind === 'revout') {
						x += r.irreversible;
						if (outb.value < 1) { err = E2BIG; break fail; }
						ob[out.pos++] = r.c;
						outb.value -= 1;
						break;
					}
					// subst: x++, c='*', then the default case
					const n = legacy_out(tomap, totype, 0x2a, out, outb);
					if (n < 0) { err = E2BIG; break fail; }
					x += 1 + n;
					break;
				}
				case UCS2:
				case UCS2BE:
				case UCS2LE:
				case UTF_16:
				case UTF_16BE:
				case UTF_16LE:
					// case UCS2: totype = UCS2BE, for the rest of this call
					if (totype === UCS2) totype = UCS2BE;
					if (c < 0x10000 || (totype - UCS2BE) >>> 0 < 2) {
						if (c >= 0x10000) c = 0xfffd;
						if (outb.value < 2) { err = E2BIG; break fail; }
						put_16(ob, out.pos, c, totype);
						out.pos += 2;
						outb.value -= 2;
						break;
					}
					if (outb.value < 4) { err = E2BIG; break fail; }
					c -= 0x10000;
					put_16(ob, out.pos, (c >> 10) | 0xd800, totype);
					put_16(ob, out.pos + 2, (c & 0x3ff) | 0xdc00, totype);
					out.pos += 4;
					outb.value -= 4;
					break;
				case UTF_32:
				case UTF_32BE:
				case UTF_32LE:
					// case UTF_32: totype = UTF_32BE, for the rest of this call
					if (totype === UTF_32) totype = UTF_32BE;
					if (outb.value < 4) { err = E2BIG; break fail; }
					put_32(ob, out.pos, c, totype);
					out.pos += 4;
					outb.value -= 4;
					break;
				default: {
					// US_ASCII: anything above 0x7f is substituted, then the
					// single-byte path writes it
					let n = 0;
					if (totype === US_ASCII && c > 0x7f) {
						n++;
						c = 0x2a;
					}
					const m = legacy_out(tomap, totype, c, out, outb);
					if (m < 0) { err = E2BIG; break fail; }
					x += n + m;
				}
			}
		}
		return x;
	}
	errno = err!;
	return -1;
}

// the default output case from its first "if (*outb < 1)": the byte that
// maps to c, or '*' (goto subst) when none does; the number of
// substitutions, -1 for goto toobig
function legacy_out(tomap: number, totype: number, c: number, out: IconvPointer, outb: IconvSize): number {
	let subst = 0;
	for (;;) {
		if (outb.value < 1) return -1;
		let found = c < 256 && c === legacy_map(tomap, c);
		if (!found) {
			const d = c;
			for (c = 4 * totype; c < 256; c++)
				if (d === legacy_map(tomap, c)) {
					found = true;
					break;
				}
		}
		if (found) {
			// revout
			if (outb.value < 1) return -1;
			out.buf[out.pos++] = c;
			outb.value -= 1;
			return subst;
		}
		// subst: x++, c='*'
		subst++;
		c = 0x2a;
	}
}

type JisOut = { kind: 'done' | 'subst' | 'toobig' } | { kind: 'revout'; c: number; irreversible: number };

// the SHIFT_JIS, EUC_JP and ISO2022_JP output cases up to their writes or
// their goto revout, subst or toobig
function encode_jis(totype: number, c: number, out: IconvPointer, outb: IconvSize): JisOut {
	const ob = out.buf;
	switch (totype) {
		case SHIFT_JIS: {
			if (c < 128) return { kind: 'revout', c, irreversible: 0 };
			if (c === 0xa5) return { kind: 'revout', c: 0x5c, irreversible: 1 };
			if (c === 0x203e) return { kind: 'revout', c: 0x7e, irreversible: 1 };
			if ((c - 0xff61) >>> 0 <= 0xdf - 0xa1) return { kind: 'revout', c: c + 0xa1 - 0xff61, irreversible: 0 };
			c = uni_to_jis(c);
			if (!c) return { kind: 'subst' };
			if (outb.value < 2) return { kind: 'toobig' };
			const d = c % 256;
			c = Math.floor(c / 256);
			ob[out.pos++] = Math.floor((c + 1) / 2) + (c < 95 ? 112 : 176);
			ob[out.pos++] = c % 2 ? d + 31 + Math.floor(d / 96) : d + 126;
			outb.value -= 2;
			return { kind: 'done' };
		}
		case EUC_JP:
			if (c < 128) return { kind: 'revout', c, irreversible: 0 };
			if ((c - 0xff61) >>> 0 <= 0xdf - 0xa1) {
				c += 0x0e00 + 0x21 - 0xff61;
			} else {
				c = uni_to_jis(c);
			}
			if (!c) return { kind: 'subst' };
			if (outb.value < 2) return { kind: 'toobig' };
			ob[out.pos++] = Math.floor(c / 256) + 0x80;
			ob[out.pos++] = c % 256 + 0x80;
			outb.value -= 2;
			return { kind: 'done' };
		default:
			if (c < 128) return { kind: 'revout', c, irreversible: 0 };
			if ((c - 0xff61) >>> 0 <= 0xdf - 0xa1 || c === 0xa5 || c === 0x203e) {
				if (outb.value < 7) return { kind: 'toobig' };
				ob[out.pos++] = 0x1b;
				ob[out.pos++] = 0x28;
				if (c === 0xa5) {
					ob[out.pos++] = 0x4a;
					ob[out.pos++] = 0x5c;
				} else if (c === 0x203e) {
					ob[out.pos++] = 0x4a;
					ob[out.pos++] = 0x7e;
				} else {
					ob[out.pos++] = 0x49;
					ob[out.pos++] = c - 0xff61 + 0x21;
				}
				ob[out.pos++] = 0x1b;
				ob[out.pos++] = 0x28;
				ob[out.pos++] = 0x42;
				outb.value -= 7;
				return { kind: 'done' };
			}
			c = uni_to_jis(c);
			if (!c) return { kind: 'subst' };
			if (outb.value < 8) return { kind: 'toobig' };
			ob[out.pos++] = 0x1b;
			ob[out.pos++] = 0x24;
			ob[out.pos++] = 0x42;
			ob[out.pos++] = Math.floor(c / 256);
			ob[out.pos++] = c % 256;
			ob[out.pos++] = 0x1b;
			ob[out.pos++] = 0x28;
			ob[out.pos++] = 0x42;
			outb.value -= 8;
			return { kind: 'done' };
	}
}
