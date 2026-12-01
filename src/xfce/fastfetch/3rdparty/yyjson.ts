// yyjson 0.13.0 (fastfetch 2.71.0 src/3rdparty/yyjson), the subset fastfetch
// uses: read_root_single / read_root_pretty (same states as minify) with the
// ALLOW_* flags, error codes, messages and positions including the
// is_truncated_end promotion to "unexpected end of data", yyjson_locate_pos,
// the value accessors, the mutable document builders and the pretty writer
// (two spaces, newline at end, INF_AND_NAN_AS_NULL). Values hold byte strings.
import { writeF64, writeI64, writeU64 } from './yyjsonNumber';

export type YyjsonVal =
	| { t: 'null' } | { t: 'bool'; v: boolean } | { t: 'uint'; v: bigint } | { t: 'sint'; v: bigint }
	| { t: 'real'; v: number } | { t: 'str'; v: string } | { t: 'arr'; v: YyjsonVal[] } | { t: 'obj'; v: [YyjsonVal, YyjsonVal][] };
export type YyjsonStr = { t: 'str'; v: string };

export const YYJSON_READ_NOFLAG = 0;
export const YYJSON_READ_ALLOW_TRAILING_COMMAS = 1 << 2;
export const YYJSON_READ_ALLOW_COMMENTS = 1 << 3;
export const YYJSON_READ_ALLOW_INF_AND_NAN = 1 << 4;
export const YYJSON_READ_ALLOW_INVALID_UNICODE = 1 << 6;
export const YYJSON_READ_ALLOW_BOM = 1 << 8;
export const YYJSON_READ_ALLOW_EXT_NUMBER = 1 << 9;
export const YYJSON_READ_ALLOW_EXT_ESCAPE = 1 << 10;
export const YYJSON_READ_ALLOW_EXT_WHITESPACE = 1 << 11;
export const YYJSON_READ_ALLOW_SINGLE_QUOTED_STR = 1 << 12;
export const YYJSON_READ_ALLOW_UNQUOTED_KEY = 1 << 13;
export const YYJSON_READ_JSON5 = (1 << 2) | (1 << 3) | (1 << 4) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12) | (1 << 13);
const TRIVIA = YYJSON_READ_ALLOW_COMMENTS | YYJSON_READ_ALLOW_EXT_WHITESPACE;

export type YyjsonReadCode = 'SUCCESS' | 'INVALID_PARAMETER' | 'MEMORY_ALLOCATION' | 'EMPTY_CONTENT' | 'UNEXPECTED_CONTENT' | 'UNEXPECTED_END'
	| 'UNEXPECTED_CHARACTER' | 'JSON_STRUCTURE' | 'INVALID_COMMENT' | 'INVALID_NUMBER' | 'INVALID_STRING' | 'LITERAL' | 'FILE_OPEN' | 'FILE_READ';
export interface YyjsonReadErr { code: YyjsonReadCode; msg: string; pos: number }

const MSG_CHAR_T = "invalid literal, expected 'true'";
const MSG_CHAR_F = "invalid literal, expected 'false'";
const MSG_CHAR_N = "invalid literal, expected 'null'";
const MSG_CHAR = 'unexpected character, expected a JSON value';
const MSG_ARR_END = "unexpected character, expected ',' or ']'";
const MSG_OBJ_KEY = 'unexpected character, expected a string key';
const MSG_OBJ_SEP = "unexpected character, expected ':' after key";
const MSG_OBJ_END = "unexpected character, expected ',' or '}'";
const MSG_GARBAGE = 'unexpected content after document';
const MSG_NOT_END = 'unexpected end of data';
const MSG_COMMENT = 'unclosed multiline comment';
const MSG_COMMA = 'trailing comma is not allowed';
const MSG_ERR_UTF8 = 'invalid utf-8 encoding in string';

class ReadError extends Error { constructor(public pos: number, public code: YyjsonReadCode, public msgText: string) { super(msgText); } }

const isSpace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isSpaceExt = (c: number): boolean => isSpace(c) || c === 0x0b || c === 0x0c || c >= 0x80;
const isNum = (c: number): boolean => c === 0x2d || c === 0x2b || c === 0x2e || (c >= 0x30 && c <= 0x39);
const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
const isHex = (c: number): boolean => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const isExp = (c: number): boolean => c === 0x65 || c === 0x45;
const isSign = (c: number): boolean => c === 0x2d || c === 0x2b;
const isIdStart = (c: number): boolean => c === 0x5f || c === 0x24 || c === 0x5c || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c >= 0x80;
const isIdNext = (c: number): boolean => isIdStart(c) || isDigit(c);
const isIdAscii = (c: number): boolean => c === 0x5f || c === 0x24 || isDigit(c) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const lower = (c: number): number => (c >= 0x41 && c <= 0x5a ? c + 32 : c);

// byte length of a valid UTF-8 sequence at I (2 to 4), 0 if none
function utf8Seq(b: Uint8Array, i: number): number {
	const c0 = b[i], c1 = b[i + 1], c2 = b[i + 2], c3 = b[i + 3];
	if ((c0 & 0xe0) === 0xc0 && (c1 & 0xc0) === 0x80 && (c0 & 0x1e) !== 0) return 2;
	if ((c0 & 0xf0) === 0xe0 && (c1 & 0xc0) === 0x80 && (c2 & 0xc0) === 0x80) {
		const t = ((c0 & 0x0f) << 1) | ((c1 & 0x20) >> 5);
		if (t !== 0 && t !== 0x1b) return 3;
	}
	if ((c0 & 0xf8) === 0xf0 && (c1 & 0xc0) === 0x80 && (c2 & 0xc0) === 0x80 && (c3 & 0xc0) === 0x80) {
		const t = ((c0 & 0x07) << 2) | ((c1 & 0x30) >> 4);
		if (t >= 1 && t <= 0x10) return 4;
	}
	return 0;
}
function extSpaceLen(b: Uint8Array, i: number): number {
	if (b[i] < 0x80) return 1;
	if (b[i] === 0xc2 && b[i + 1] === 0xa0) return 2;
	if (b[i] === 0xe2 && b[i + 1] === 0x80) {
		if (b[i + 2] >= 0x80 && b[i + 2] <= 0x8a) return 3;
		if (b[i + 2] === 0xa8 || b[i + 2] === 0xa9 || b[i + 2] === 0xaf) return 3;
		return 0;
	}
	if ((b[i] === 0xe1 && b[i + 1] === 0x9a && b[i + 2] === 0x80) || (b[i] === 0xe2 && b[i + 1] === 0x81 && b[i + 2] === 0x9f) ||
		(b[i] === 0xe3 && b[i + 1] === 0x80 && b[i + 2] === 0x80) || (b[i] === 0xef && b[i + 1] === 0xbb && b[i + 2] === 0xbf)) return 3;
	return 0;
}

class Reader {
	b: Uint8Array;
	eof: number;
	constructor(data: string, public flg: number) {
		this.eof = data.length;
		this.b = new Uint8Array(data.length + 8);
		for (let i = 0; i < data.length; i++) this.b[i] = data.charCodeAt(i) & 0xff;
	}
	has(f: number): boolean { return (this.flg & f) !== 0; }
	str(a: number, e: number): string { let s = ''; for (let i = a; i < e; i++) s += String.fromCharCode(this.b[i]); return s; }

	// skip_trivia: [advanced, newCur]; an unclosed comment returns [false, eof]
	skipTrivia(cur: number): [boolean, number] {
		const b = this.b, hdr = cur;
		while (cur < this.eof) {
			const loop = cur;
			while (isSpace(b[cur])) cur++;
			if (this.has(YYJSON_READ_ALLOW_EXT_WHITESPACE)) {
				while (isSpaceExt(b[cur])) { const n = extSpaceLen(b, cur); if (!n) break; cur += n; }
			}
			if (this.has(YYJSON_READ_ALLOW_COMMENTS) && b[cur] === 0x2f) {
				if (b[cur + 1] === 0x2f) {
					cur += 2;
					if (this.has(YYJSON_READ_ALLOW_EXT_WHITESPACE)) {
						while (cur < this.eof) {
							if (b[cur] === 0x0a || b[cur] === 0x0d || b[cur] === 0xe2) {
								const n = b[cur] < 0x80 ? 1 : b[cur + 1] === 0x80 && (b[cur + 2] === 0xa8 || b[cur + 2] === 0xa9) ? 3 : 0;
								if (n) { cur += n; break; }
							}
							cur++;
						}
					} else while (cur < this.eof && b[cur] !== 0x0a && b[cur] !== 0x0d) cur++;
				} else if (b[cur + 1] === 0x2a) {
					cur += 2;
					while (!(b[cur] === 0x2a && b[cur + 1] === 0x2f) && cur < this.eof) cur++;
					if (cur === this.eof) return [false, this.eof];
					cur += 2;
				}
			}
			if (cur === loop) break;
		}
		return [cur > hdr, cur];
	}
	isTrivia(c: number): boolean { return this.has(TRIVIA) && (isSpaceExt(c) || c === 0x2f); }

	truncStr(cur: number, s: string, cs: boolean): boolean {
		if (cur + s.length <= this.eof || this.eof <= cur) return false;
		for (let i = 0; cur + i < this.eof; i++) {
			const c = cs ? this.b[cur + i] : lower(this.b[cur + i]);
			if (c !== s.charCodeAt(i)) return false;
		}
		return true;
	}
	isTruncatedEnd(cur: number, code: YyjsonReadCode): boolean {
		const b = this.b, eof = this.eof;
		if (cur >= eof) return true;
		if (code === 'LITERAL' && (this.truncStr(cur, 'true', true) || this.truncStr(cur, 'false', true) || this.truncStr(cur, 'null', true))) return true;
		if ((code === 'UNEXPECTED_CHARACTER' || code === 'INVALID_NUMBER' || code === 'LITERAL') && this.has(YYJSON_READ_ALLOW_INF_AND_NAN)) {
			let c = cur;
			if (b[c] === 0x2d) c++;
			if (this.truncStr(c, 'infinity', false) || this.truncStr(c, 'nan', false)) return true;
		}
		if (code === 'UNEXPECTED_CONTENT' && this.has(YYJSON_READ_ALLOW_INF_AND_NAN) && cur >= 3 && this.truncStr(cur - 3, 'infinity', false)) return true;
		if (code === 'INVALID_STRING') {
			const len = eof - cur;
			if (b[cur] === 0x5c) {
				if (len === 1) return true;
				let c = cur;
				if (len <= 5) {
					if (b[++c] !== 0x75) return false;
					for (++c; c < eof; c++) if (!isHex(b[c])) return false;
					return true;
				}
				if (len <= 11) {
					if (b[++c] !== 0x75) return false;
					++c;
					if (!(isHex(b[c]) && isHex(b[c + 1]) && isHex(b[c + 2]) && isHex(b[c + 3]))) return false;
					const hi = parseInt(this.str(c, c + 4), 16);
					if ((hi & 0xf800) !== 0xd800) return false;
					c += 4;
					if (c >= eof) return true;
					if (b[c] !== 0x5c) return false;
					if (++c >= eof) return true;
					if (b[c] !== 0x75) return false;
					if (++c >= eof) return true;
					if (b[c] !== 0x64 && b[c] !== 0x44) return false;
					if (++c >= eof) return true;
					if ((b[c] < 0x63 || b[c] > 0x66) && (b[c] < 0x43 || b[c] > 0x46)) return false;
					if (++c >= eof) return true;
					return isHex(b[c]);
				}
				return false;
			}
			if (len < 4 && b[cur] >= 0x80) {
				const c0 = b[cur], c1 = b[cur + 1], c2 = b[cur + 2];
				if (len === 1) {
					if ((c0 & 0xe0) === 0xc0 && (c0 & 0x1e) !== 0) return true;
					if ((c0 & 0xf0) === 0xe0) return true;
					if ((c0 & 0xf8) === 0xf0 && (c0 & 0x07) <= 0x04) return true;
				} else if (len === 2) {
					if ((c0 & 0xf0) === 0xe0 && (c1 & 0xc0) === 0x80) { const t = ((c0 & 0x0f) << 1) | ((c1 & 0x20) >> 5); return t >= 1 && t !== 0x1b; }
					if ((c0 & 0xf8) === 0xf0 && (c1 & 0xc0) === 0x80) { const t = ((c0 & 0x07) << 2) | ((c1 & 0x30) >> 4); return t >= 1 && t <= 0x10; }
				} else if (len === 3) {
					if ((c0 & 0xf8) === 0xf0 && (c1 & 0xc0) === 0x80 && (c2 & 0xc0) === 0x80) { const t = ((c0 & 0x07) << 2) | ((c1 & 0x30) >> 4); return t >= 1 && t <= 0x10; }
				}
			}
		}
		if (this.has(YYJSON_READ_ALLOW_COMMENTS)) {
			if (code === 'INVALID_COMMENT') return true;
			if (code === 'UNEXPECTED_CHARACTER' && b[cur] === 0x2f && cur + 1 === eof) return true;
		}
		return false;
	}
	fail(pos: number, code: YyjsonReadCode, msg: string): never {
		if (this.isTruncatedEnd(pos, code)) throw new ReadError(this.eof, 'UNEXPECTED_END', MSG_NOT_END);
		throw new ReadError(pos, code, msg);
	}

	readInfNan(cur: number): [YyjsonVal, number] | null {
		const b = this.b;
		const sign = b[cur] === 0x2d;
		if (b[cur] === 0x2b && !this.has(YYJSON_READ_ALLOW_EXT_NUMBER)) return null;
		let c = cur + (isSign(b[cur]) ? 1 : 0);
		if (lower(b[c]) === 0x69 && lower(b[c + 1]) === 0x6e && lower(b[c + 2]) === 0x66) {
			if (lower(b[c + 3]) === 0x69) {
				if (this.str(c + 3, c + 8).toLowerCase() === 'inity') c += 8; else return null;
			} else c += 3;
			return [{ t: 'real', v: sign ? -Infinity : Infinity }, c];
		}
		if (lower(b[c]) === 0x6e && lower(b[c + 1]) === 0x61 && lower(b[c + 2]) === 0x6e) return [{ t: 'real', v: NaN }, c + 3];
		return null;
	}

	// read_num: [value, end]; errors as ReadError with the error position
	readNum(hdr: number): [YyjsonVal, number] {
		const b = this.b;
		const err = (pos: number, msg: string): never => { throw Object.assign(new ReadError(pos, 'INVALID_NUMBER', msg), { numberError: true }); };
		const ext = this.has(YYJSON_READ_ALLOW_EXT_NUMBER);
		let cur = hdr;
		const sign = b[hdr] === 0x2d;
		if (sign) cur++;
		if (ext && b[cur] === 0x2b && cur === hdr) cur++;
		// hex (JSON5)
		if (ext && b[cur] === 0x30 && (b[cur + 1] === 0x78 || b[cur + 1] === 0x58)) {
			let i = cur + 2, sig = 0n, n = 0;
			while (n < 16 && isHex(b[i])) { sig = (sig << 4n) | BigInt(parseInt(String.fromCharCode(b[i]), 16)); i++; n++; }
			if (n === 0) err(hdr, 'invalid hex number');
			if (n === 16 && (isHex(b[i]) || (sign && sig > 1n << 63n))) err(hdr, 'hex number overflow');
			return [sign ? { t: 'sint', v: -sig } : { t: 'uint', v: sig }, i];
		}
		let intStart = cur;
		if (!isDigit(b[cur])) {
			if (ext && b[cur] === 0x2e && isDigit(b[cur + 1])) { intStart = cur; }
			else {
				if (this.has(YYJSON_READ_ALLOW_INF_AND_NAN)) { const r = this.readInfNan(hdr); if (r) return r; }
				err(cur, 'no digit after sign');
			}
		}
		if (b[cur] === 0x30 && isDigit(b[cur + 1])) err(cur, 'number with leading zero is not allowed');
		while (isDigit(b[cur])) cur++;
		let isReal = false;
		if (b[cur] === 0x2e) {
			isReal = true;
			cur++;
			if (!isDigit(b[cur])) {
				if (!ext) err(cur, 'no digit after decimal point');
			}
			while (isDigit(b[cur])) cur++;
		}
		if (isExp(b[cur])) {
			isReal = true;
			cur += 1 + (isSign(b[cur + 1]) ? 1 : 0);
			if (!isDigit(b[cur])) err(cur, 'no digit after exponent sign');
			while (isDigit(b[cur])) cur++;
		}
		const text = this.str(hdr, cur).replace(/^\+/, '').replace(/^(-?)\./, '$10.').replace(/\.(?=[eE]|$)/, '');
		if (!isReal) {
			const v = BigInt(text === '-' ? '0' : text.replace(/^-?$/, '0'));
			if (!sign && v <= (1n << 64n) - 1n) return [{ t: 'uint', v }, cur];
			if (sign && v >= -(1n << 63n)) return [{ t: 'sint', v }, cur];
		}
		const d = Number(text);
		if (!Number.isFinite(d)) {
			if (this.has(YYJSON_READ_ALLOW_INF_AND_NAN)) return [{ t: 'real', v: d }, cur];
			err(hdr, 'number is infinity when parsed as double');
		}
		return [{ t: 'real', v: d === 0 && sign ? -0 : d }, cur];
	}

	// read_uni_esc: [bytes, newSrc]; SRC points at the backslash
	readUniEsc(src: number): [string, number] {
		const b = this.b;
		const h4 = (i: number): number | null => (isHex(b[i]) && isHex(b[i + 1]) && isHex(b[i + 2]) && isHex(b[i + 3]) ? parseInt(this.str(i, i + 4), 16) : null);
		const e = (pos: number, msg: string): never => { throw new ReadError(pos, 'INVALID_STRING', msg); };
		src += 2;
		const hi = h4(src);
		if (hi === null) e(src - 2, 'invalid escaped sequence in string');
		src += 4;
		const f = String.fromCharCode;
		if ((hi! & 0xf800) !== 0xd800) {
			if (hi! >= 0x800) return [f(0xe0 | (hi! >> 12), 0x80 | ((hi! >> 6) & 0x3f), 0x80 | (hi! & 0x3f)), src];
			if (hi! >= 0x80) return [f(0xc0 | (hi! >> 6), 0x80 | (hi! & 0x3f)), src];
			return [f(hi!), src];
		}
		if ((hi! & 0xfc00) !== 0xd800) e(src - 6, 'invalid high surrogate in string');
		if (!(b[src] === 0x5c && b[src + 1] === 0x75)) e(src - 6, 'no low surrogate in string');
		const lo = h4(src + 2);
		if (lo === null) e(src - 6, 'invalid escape in string');
		if ((lo! & 0xfc00) !== 0xdc00) e(src - 6, 'invalid low surrogate in string');
		const uni = (((hi! - 0xd800) << 10) | (lo! - 0xdc00)) + 0x10000;
		return [f(0xf0 | (uni >> 18), 0x80 | ((uni >> 12) & 0x3f), 0x80 | ((uni >> 6) & 0x3f), 0x80 | (uni & 0x3f)), src + 6];
	}
	// read_str_opt for '"' or '\'': [string, end]
	readStr(start: number, quo: number): [YyjsonStr, number] {
		const b = this.b;
		const e = (pos: number, msg: string): never => { throw new ReadError(pos, 'INVALID_STRING', msg); };
		let src = start + 1, out = '';
		for (;;) {
			const c = b[src];
			if (c === quo) return [{ t: 'str', v: out }, src + 1];
			if (c === 0x5c) {
				const n = b[src + 1];
				const simple: Record<number, string> = { 0x22: '"', 0x5c: '\\', 0x2f: '/', 0x62: '\b', 0x66: '\f', 0x6e: '\n', 0x72: '\r', 0x74: '\t' };
				if (n in simple) { out += simple[n]; src += 2; continue; }
				if (n === 0x75) { const [s, next] = this.readUniEsc(src); out += s; src = next; continue; }
				if (this.has(YYJSON_READ_ALLOW_EXT_ESCAPE)) {
					src++;
					const ec = b[src];
					if (ec === 0x27) { out += "'"; src++; }
					else if (ec === 0x61) { out += '\x07'; src++; }
					else if (ec === 0x76) { out += '\v'; src++; }
					else if (ec === 0x3f) { out += '?'; src++; }
					else if (ec === 0x65) { out += '\x1b'; src++; }
					else if (ec === 0x30) { if (!isDigit(b[src + 1])) { out += '\0'; src++; } else e(src - 1, 'octal escape is not allowed'); }
					else if (ec >= 0x31 && ec <= 0x39) e(src - 1, 'invalid number escape');
					else if (ec === 0x78) {
						if (isHex(b[src + 1]) && isHex(b[src + 2])) {
							const v = parseInt(this.str(src + 1, src + 3), 16);
							src += 3;
							out += v <= 0x7f ? String.fromCharCode(v) : String.fromCharCode(0xc0 | (v >> 6), 0x80 | (v & 0x3f));
						} else e(src - 1, 'invalid hex escape');
					}
					else if (ec === 0x0a) src++;
					else if (ec === 0x0d) { src++; if (b[src] === 0x0a) src++; }
					else if (ec === 0xe2) { if (b[src + 1] === 0x80 && (b[src + 2] === 0xa8 || b[src + 2] === 0xa9)) src += 3; }
					continue;
				}
				if (quo === 0x27 && n === 0x27) { out += "'"; src += 2; continue; }
				e(src, 'invalid escaped sequence in string');
			}
			if (c >= 0x80) {
				const n = utf8Seq(b, src);
				if (!n) {
					if (this.has(YYJSON_READ_ALLOW_INVALID_UNICODE)) { out += String.fromCharCode(c); src++; continue; }
					e(src, src === start + 1 || !out ? 'invalid UTF-8 encoding in string' : MSG_ERR_UTF8);
				}
				out += this.str(src, src + n);
				src += n;
				continue;
			}
			if (c < 0x20) {
				if (!this.has(YYJSON_READ_ALLOW_INVALID_UNICODE)) e(src, 'unexpected control character in string');
				if (src >= this.eof) e(src, 'unclosed string');
			}
			out += String.fromCharCode(c);
			src++;
		}
	}
	// read_str_id (JSON5 unquoted key)
	readStrId(start: number): [YyjsonStr, number] {
		const b = this.b;
		let src = start, out = '';
		for (;;) {
			const c = b[src];
			if (isIdAscii(c)) { out += String.fromCharCode(c); src++; continue; }
			if (c >= 0x80) {
				if (this.has(YYJSON_READ_ALLOW_EXT_WHITESPACE) && isSpaceExt(c) && extSpaceLen(b, src)) return [{ t: 'str', v: out }, src];
				const n = utf8Seq(b, src);
				if (!n) {
					if (!this.has(YYJSON_READ_ALLOW_INVALID_UNICODE)) throw new ReadError(src, 'INVALID_STRING', MSG_ERR_UTF8);
					out += String.fromCharCode(c); src++; continue;
				}
				out += this.str(src, src + n); src += n; continue;
			}
			if (c === 0x5c && b[src + 1] === 0x75) { const [s, next] = this.readUniEsc(src); out += s; src = next; continue; }
			if (!isIdNext(c)) return [{ t: 'str', v: out }, src];
			throw new ReadError(src, 'INVALID_STRING', 'unexpected character in key');
		}
	}

	// a scalar or container at CUR in value position; [value, end]
	readScalar(cur: number): [YyjsonVal, number] | null {
		const b = this.b, c = b[cur];
		const wrap = <T>(fn: () => T): T => {
			try { return fn(); } catch (error) {
				if (error instanceof ReadError) this.fail(error.pos, error.code, error.msgText);
				throw error;
			}
		};
		if (isNum(c)) return wrap(() => this.readNum(cur));
		if (c === 0x22) return wrap(() => this.readStr(cur, 0x22));
		if (c === 0x74) { if (this.str(cur, cur + 4) === 'true') return [{ t: 'bool', v: true }, cur + 4]; this.fail(cur, 'LITERAL', MSG_CHAR_T); }
		if (c === 0x66) { if (this.str(cur, cur + 5) === 'false') return [{ t: 'bool', v: false }, cur + 5]; this.fail(cur, 'LITERAL', MSG_CHAR_F); }
		if (c === 0x6e) {
			if (this.str(cur, cur + 4) === 'null') return [{ t: 'null' }, cur + 4];
			if (this.has(YYJSON_READ_ALLOW_INF_AND_NAN)) { const r = this.readInfNan(cur); if (r) return r; }
			this.fail(cur, 'LITERAL', MSG_CHAR_N);
		}
		return null;
	}

	readContainer(cur: number): [YyjsonVal, number] {
		const b = this.b;
		const isObj = b[cur] === 0x7b;
		cur++;
		if (isObj) {
			const items: [YyjsonVal, YyjsonVal][] = [];
			keyBegin: for (;;) {
				// obj_key_begin
				for (;;) {
					const c = b[cur];
					let key: YyjsonStr | undefined;
					if (c === 0x22) { const r = this.strOrFail(() => this.readStr(cur, 0x22)); key = r[0]; cur = r[1]; }
					else if (c === 0x7d) {
						cur++;
						if (items.length === 0 || this.has(YYJSON_READ_ALLOW_TRAILING_COMMAS)) return [{ t: 'obj', v: items }, cur];
						do { cur--; } while (b[cur] !== 0x2c);
						this.fail(cur, 'JSON_STRUCTURE', MSG_COMMA);
					}
					else if (isSpace(c)) { while (isSpace(b[++cur])); continue; }
					else if (this.has(YYJSON_READ_ALLOW_SINGLE_QUOTED_STR) && c === 0x27) { const r = this.strOrFail(() => this.readStr(cur, 0x27)); key = r[0]; cur = r[1]; }
					else if (this.has(YYJSON_READ_ALLOW_UNQUOTED_KEY) && isIdStart(c)) { const r = this.strOrFail(() => this.readStrId(cur)); key = r[0]; cur = r[1]; }
					else {
						if (this.isTrivia(c)) { const [ok, n] = this.skipTrivia(cur); cur = n; if (ok) continue; if (cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT); }
						this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_OBJ_KEY);
					}
					// obj_key_end
					for (;;) {
						const k = b[cur];
						if (k === 0x3a) { cur++; break; }
						if (isSpace(k)) { while (isSpace(b[++cur])); continue; }
						if (this.isTrivia(k)) { const [ok, n] = this.skipTrivia(cur); cur = n; if (ok) continue; if (cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT); }
						this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_OBJ_SEP);
					}
					// obj_val_begin
					let value: YyjsonVal;
					for (;;) {
						const v = b[cur];
						if (v === 0x7b || v === 0x5b) { [value, cur] = this.readContainer(cur); break; }
						const r = this.readScalar(cur);
						if (r) { [value, cur] = r; break; }
						if (isSpace(v)) { while (isSpace(b[++cur])); continue; }
						if (this.has(YYJSON_READ_ALLOW_INF_AND_NAN) && (v === 0x69 || v === 0x49 || v === 0x4e)) {
							const inf = this.readInfNan(cur);
							if (inf) { [value, cur] = inf; break; }
							this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_CHAR);
						}
						if (this.has(YYJSON_READ_ALLOW_SINGLE_QUOTED_STR) && v === 0x27) { [value, cur] = this.strOrFail(() => this.readStr(cur, 0x27)); break; }
						if (this.isTrivia(v)) { const [ok, n] = this.skipTrivia(cur); cur = n; if (ok) continue; if (cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT); }
						this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_CHAR);
					}
					items.push([key!, value!]);
					// obj_val_end
					for (;;) {
						const v = b[cur];
						if (v === 0x2c) { cur++; continue keyBegin; }
						if (v === 0x7d) { cur++; return [{ t: 'obj', v: items }, cur]; }
						if (isSpace(v)) { while (isSpace(b[++cur])); continue; }
						if (this.isTrivia(v)) { const [ok, n] = this.skipTrivia(cur); cur = n; if (ok) continue; if (cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT); }
						this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_OBJ_END);
					}
				}
			}
		}
		const items: YyjsonVal[] = [];
		valBegin: for (;;) {
			for (;;) {
				const c = b[cur];
				let value: YyjsonVal | undefined;
				if (c === 0x7b || c === 0x5b) [value, cur] = this.readContainer(cur);
				else {
					const r = this.readScalar(cur);
					if (r) [value, cur] = r;
					else if (c === 0x5d) {
						cur++;
						if (items.length === 0 || this.has(YYJSON_READ_ALLOW_TRAILING_COMMAS)) return [{ t: 'arr', v: items }, cur];
						do { cur--; } while (b[cur] !== 0x2c);
						this.fail(cur, 'JSON_STRUCTURE', MSG_COMMA);
					}
					else if (isSpace(c)) { while (isSpace(b[++cur])); continue; }
					else if (this.has(YYJSON_READ_ALLOW_INF_AND_NAN) && (c === 0x69 || c === 0x49 || c === 0x4e)) {
						const inf = this.readInfNan(cur);
						if (!inf) this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_CHAR);
						[value, cur] = inf!;
					}
					else if (this.has(YYJSON_READ_ALLOW_SINGLE_QUOTED_STR) && c === 0x27) [value, cur] = this.strOrFail(() => this.readStr(cur, 0x27));
					else {
						if (this.isTrivia(c)) { const [ok, n] = this.skipTrivia(cur); cur = n; if (ok) continue; if (cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT); }
						this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_CHAR);
					}
				}
				items.push(value!);
				for (;;) {
					const v = b[cur];
					if (v === 0x2c) { cur++; continue valBegin; }
					if (v === 0x5d) { cur++; return [{ t: 'arr', v: items }, cur]; }
					if (isSpace(v)) { while (isSpace(b[++cur])); continue; }
					if (this.isTrivia(v)) { const [ok, n] = this.skipTrivia(cur); cur = n; if (ok) continue; if (cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT); }
					this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_ARR_END);
				}
			}
		}
	}
	strOrFail<T>(fn: () => T): T {
		try { return fn(); } catch (error) {
			if (error instanceof ReadError) this.fail(error.pos, error.code, error.msgText);
			throw error;
		}
	}
	docEnd(cur: number): void {
		const b = this.b;
		if (cur < this.eof) {
			while (isSpace(b[cur])) cur++;
			if (this.isTrivia(b[cur])) {
				const [ok, n] = this.skipTrivia(cur);
				cur = n;
				if (!ok && cur === this.eof) this.fail(cur, 'INVALID_COMMENT', MSG_COMMENT);
			}
			if (cur < this.eof) this.fail(cur, 'UNEXPECTED_CONTENT', MSG_GARBAGE);
		}
	}
	readRoot(): YyjsonVal {
		const b = this.b;
		let cur = 0;
		if (this.has(YYJSON_READ_ALLOW_BOM) && this.eof >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) cur = 3;
		const ctn = (c: number): boolean => (c & 0xdf) === 0x5b;
		if (!ctn(b[cur])) {
			while (isSpace(b[cur])) cur++;
			if (!ctn(b[cur]) && this.isTrivia(b[cur])) {
				const [ok, n] = this.skipTrivia(cur);
				cur = n;
				if (!ok && cur === this.eof) throw new ReadError(cur, 'INVALID_COMMENT', MSG_COMMENT);
			}
			if (cur >= this.eof) throw new ReadError(0, 'EMPTY_CONTENT', 'input data is empty');
		}
		if (ctn(b[cur])) {
			const [v, end] = this.readContainer(cur);
			this.docEnd(end);
			return v;
		}
		let r = this.readScalar(cur);
		if (!r && this.has(YYJSON_READ_ALLOW_INF_AND_NAN)) r = this.readInfNan(cur);
		if (!r && this.has(YYJSON_READ_ALLOW_SINGLE_QUOTED_STR) && b[cur] === 0x27) r = this.strOrFail(() => this.readStr(cur, 0x27));
		if (!r) this.fail(cur, 'UNEXPECTED_CHARACTER', MSG_CHAR);
		this.docEnd(r![1]);
		return r![0];
	}
}

// yyjson_read_opts over a byte string
export function yyjsonRead(data: string, flg: number): { doc: YyjsonVal } | { err: YyjsonReadErr } {
	if (data.length === 0) return { err: { code: 'INVALID_PARAMETER', msg: 'input length is 0', pos: 0 } };
	const r = new Reader(data, flg);
	try {
		return { doc: r.readRoot() };
	} catch (error) {
		if (!(error instanceof ReadError)) throw error;
		let msg = error.msgText;
		if (error.pos === 0) {
			const c = (i: number) => data.charCodeAt(i);
			if (c(0) === 0xef && c(1) === 0xbb && c(2) === 0xbf) msg = 'UTF-8 byte order mark (BOM) is not supported';
			else if (data.length >= 4 && ((c(0) === 0 && c(1) === 0 && c(2) === 0xfe && c(3) === 0xff) || (c(0) === 0xff && c(1) === 0xfe && c(2) === 0 && c(3) === 0))) msg = 'UTF-32 encoding is not supported';
			else if (data.length >= 2 && ((c(0) === 0xfe && c(1) === 0xff) || (c(0) === 0xff && c(1) === 0xfe))) msg = 'UTF-16 encoding is not supported';
		}
		return { err: { code: error.code, msg, pos: error.pos } };
	}
}

// yyjson_locate_pos: [line, col], both 1-based
export function yyjsonLocatePos(str: string, pos: number): [number, number] {
	if (pos > str.length) return [0, 0];
	let lineSum = 0, linePos = 0, chrSum = 0, cur = 0;
	if (pos >= 3 && str.charCodeAt(0) === 0xef && str.charCodeAt(1) === 0xbb && str.charCodeAt(2) === 0xbf) cur = 3;
	while (cur < pos) {
		const c = str.charCodeAt(cur);
		chrSum++;
		if (c < 0x80) { if (c === 0x0a) { lineSum++; linePos = chrSum; } cur++; }
		else if (c < 0xc0) cur++;
		else if (c < 0xe0) cur += 2;
		else if (c < 0xf0) cur += 3;
		else if (c < 0xf8) cur += 4;
		else cur++;
	}
	return [lineSum + 1, chrSum - linePos + 1];
}

// ---- accessors (yyjson.h inline API) ----
type V = YyjsonVal | null | undefined;
export const yyjson_is_null = (v: V): boolean => v?.t === 'null';
export const yyjson_is_bool = (v: V): boolean => v?.t === 'bool';
export const yyjson_is_true = (v: V): boolean => v?.t === 'bool' && v.v;
export const yyjson_is_uint = (v: V): boolean => v?.t === 'uint';
export const yyjson_is_sint = (v: V): boolean => v?.t === 'sint';
export const yyjson_is_int = (v: V): boolean => v?.t === 'uint' || v?.t === 'sint';
export const yyjson_is_real = (v: V): boolean => v?.t === 'real';
export const yyjson_is_num = (v: V): boolean => yyjson_is_int(v) || yyjson_is_real(v);
export const yyjson_is_str = (v: V): v is YyjsonStr => v?.t === 'str';
export const yyjson_is_arr = (v: V): boolean => v?.t === 'arr';
export const yyjson_is_obj = (v: V): boolean => v?.t === 'obj';
export const yyjson_is_ctn = (v: V): boolean => yyjson_is_arr(v) || yyjson_is_obj(v);
export const yyjson_get_str = (v: V): string | null => (v?.t === 'str' ? v.v : null);
export const yyjson_get_len = (v: V): number => (v?.t === 'str' ? v.v.length : v?.t === 'arr' || v?.t === 'obj' ? v.v.length : 0);
export const yyjson_get_bool = (v: V): boolean => v?.t === 'bool' && v.v;
// the stored 64 bits read as unsigned, signed or int
export const yyjson_get_uint = (v: V): bigint => (v?.t === 'uint' || v?.t === 'sint' ? BigInt.asUintN(64, v.v) : 0n);
export const yyjson_get_sint = (v: V): bigint => (v?.t === 'uint' || v?.t === 'sint' ? BigInt.asIntN(64, v.v) : 0n);
export const yyjson_get_int = (v: V): number => (v?.t === 'uint' || v?.t === 'sint' ? Number(BigInt.asIntN(32, v.v)) : 0);
export const yyjson_get_real = (v: V): number => (v?.t === 'real' ? v.v : 0);
export const yyjson_get_num = (v: V): number => (v?.t === 'real' ? v.v : v?.t === 'uint' || v?.t === 'sint' ? Number(v.v) : 0);
export function yyjson_obj_get(obj: V, key: string): YyjsonVal | null {
	if (obj?.t !== 'obj') return null;
	for (const [k, v] of obj.v) if ((k as YyjsonStr).v === key) return v;
	return null;
}
export const yyjson_obj_size = (v: V): number => (v?.t === 'obj' ? v.v.length : 0);
export const yyjson_arr_size = (v: V): number => (v?.t === 'arr' ? v.v.length : 0);
export const yyjson_arr_get = (v: V, i: number): YyjsonVal | null => (v?.t === 'arr' ? v.v[i] ?? null : null);
export const yyjson_obj_entries = (v: V): [YyjsonStr, YyjsonVal][] => (v?.t === 'obj' ? (v.v as [YyjsonStr, YyjsonVal][]) : []);
export const yyjson_arr_items = (v: V): YyjsonVal[] => (v?.t === 'arr' ? v.v : []);
export const unsafe_yyjson_equals_str = (v: V, s: string): boolean => v?.t === 'str' && v.v === s;
export function yyjson_get_type_desc(v: V): string {
	switch (v?.t) {
		case 'null': return 'null';
		case 'bool': return v.v ? 'true' : 'false';
		case 'uint': return 'uint';
		case 'sint': return 'sint';
		case 'real': return 'real';
		case 'str': return 'string';
		case 'arr': return 'array';
		case 'obj': return 'object';
	}
	return 'unknown';
}

// ---- mutable documents ----
export interface YyjsonMutDoc { root: YyjsonVal | null }
export const yyjson_mut_doc_new = (): YyjsonMutDoc => ({ root: null });
export const yyjson_mut_doc_set_root = (doc: YyjsonMutDoc, v: YyjsonVal): void => { doc.root = v; };
export const yyjson_mut_obj = (): YyjsonVal => ({ t: 'obj', v: [] });
export const yyjson_mut_arr = (): YyjsonVal => ({ t: 'arr', v: [] });
export const yyjson_mut_str = (s: string): YyjsonVal => ({ t: 'str', v: s });
export const yyjson_mut_uint = (n: number | bigint): YyjsonVal => ({ t: 'uint', v: BigInt.asUintN(64, BigInt(n)) });
export const yyjson_mut_sint = (n: number | bigint): YyjsonVal => ({ t: 'sint', v: BigInt.asIntN(64, BigInt(n)) });
export const yyjson_mut_real = (n: number): YyjsonVal => ({ t: 'real', v: n });
export const yyjson_mut_bool = (b: boolean): YyjsonVal => ({ t: 'bool', v: b });
export const yyjson_mut_null = (): YyjsonVal => ({ t: 'null' });
function objAdd(obj: YyjsonVal, key: string, v: YyjsonVal): boolean {
	if (obj.t !== 'obj') return false;
	obj.v.push([{ t: 'str', v: key }, v]);
	return true;
}
export const yyjson_mut_obj_add_val = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, v: YyjsonVal): boolean => objAdd(obj, key, v);
export const yyjson_mut_obj_add = (obj: YyjsonVal, key: YyjsonVal, v: YyjsonVal): boolean => obj.t === 'obj' && key.t === 'str' ? (obj.v.push([key, v]), true) : false;
export const yyjson_mut_obj_add_str = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, s: string | null | undefined): boolean => (s == null ? false : objAdd(obj, key, { t: 'str', v: s }));
export const yyjson_mut_obj_add_strcpy = yyjson_mut_obj_add_str;
export const yyjson_mut_obj_add_strncpy = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, s: string, n: number): boolean => objAdd(obj, key, { t: 'str', v: s.slice(0, n) });
export const yyjson_mut_obj_add_uint = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, n: number | bigint): boolean => objAdd(obj, key, yyjson_mut_uint(n));
export const yyjson_mut_obj_add_int = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, n: number | bigint): boolean => objAdd(obj, key, yyjson_mut_sint(n));
export const yyjson_mut_obj_add_sint = yyjson_mut_obj_add_int;
export const yyjson_mut_obj_add_real = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, n: number): boolean => objAdd(obj, key, yyjson_mut_real(n));
export const yyjson_mut_obj_add_bool = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, b: boolean): boolean => objAdd(obj, key, yyjson_mut_bool(b));
export const yyjson_mut_obj_add_null = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string): boolean => objAdd(obj, key, yyjson_mut_null());
export function yyjson_mut_obj_add_obj(_d: YyjsonMutDoc, obj: YyjsonVal, key: string): YyjsonVal { const v = yyjson_mut_obj(); objAdd(obj, key, v); return v; }
export function yyjson_mut_obj_add_arr(_d: YyjsonMutDoc, obj: YyjsonVal, key: string): YyjsonVal { const v = yyjson_mut_arr(); objAdd(obj, key, v); return v; }
export function yyjson_mut_obj_get(obj: YyjsonVal | null, key: string): YyjsonVal | null { return yyjson_obj_get(obj, key); }
export const yyjson_mut_obj_size = yyjson_obj_size;
function arrAdd(arr: YyjsonVal, v: YyjsonVal): boolean { if (arr.t !== 'arr') return false; arr.v.push(v); return true; }
export const yyjson_mut_arr_add_val = (arr: YyjsonVal, v: YyjsonVal): boolean => arrAdd(arr, v);
export const yyjson_mut_arr_append = yyjson_mut_arr_add_val;
export const yyjson_mut_arr_add_str = (_d: YyjsonMutDoc, arr: YyjsonVal, s: string | null): boolean => (s == null ? false : arrAdd(arr, { t: 'str', v: s }));
export const yyjson_mut_arr_add_strcpy = yyjson_mut_arr_add_str;
export const yyjson_mut_arr_add_strncpy = (_d: YyjsonMutDoc, arr: YyjsonVal, s: string, n: number): boolean => arrAdd(arr, { t: 'str', v: s.slice(0, n) });
export const yyjson_mut_arr_add_uint = (_d: YyjsonMutDoc, arr: YyjsonVal, n: number | bigint): boolean => arrAdd(arr, yyjson_mut_uint(n));
export const yyjson_mut_arr_add_int = (_d: YyjsonMutDoc, arr: YyjsonVal, n: number | bigint): boolean => arrAdd(arr, yyjson_mut_sint(n));
export const yyjson_mut_arr_add_sint = yyjson_mut_arr_add_int;
export const yyjson_mut_arr_add_real = (_d: YyjsonMutDoc, arr: YyjsonVal, n: number): boolean => arrAdd(arr, yyjson_mut_real(n));
export const yyjson_mut_arr_add_bool = (_d: YyjsonMutDoc, arr: YyjsonVal, b: boolean): boolean => arrAdd(arr, yyjson_mut_bool(b));
export const yyjson_mut_arr_add_null = (_d: YyjsonMutDoc, arr: YyjsonVal): boolean => arrAdd(arr, yyjson_mut_null());
export function yyjson_mut_arr_add_obj(_d: YyjsonMutDoc, arr: YyjsonVal): YyjsonVal { const v = yyjson_mut_obj(); arrAdd(arr, v); return v; }
export function yyjson_mut_arr_add_arr(_d: YyjsonMutDoc, arr: YyjsonVal): YyjsonVal { const v = yyjson_mut_arr(); arrAdd(arr, v); return v; }
export const yyjson_mut_arr_get_last = (arr: YyjsonVal): YyjsonVal | null => (arr.t === 'arr' ? arr.v[arr.v.length - 1] ?? null : null);
export const yyjson_mut_arr_size = yyjson_arr_size;
// common/jsonconfig.h: the FFstrbuf variants
export const yyjson_mut_strbuf = (_d: YyjsonMutDoc, sb: { chars: string }): YyjsonVal => ({ t: 'str', v: sb.chars });
export const yyjson_mut_obj_add_strbuf = (_d: YyjsonMutDoc, obj: YyjsonVal, key: string, sb: { chars: string }): boolean => objAdd(obj, key, { t: 'str', v: sb.chars });
export const yyjson_mut_arr_add_strbuf = (_d: YyjsonMutDoc, arr: YyjsonVal, sb: { chars: string }): boolean => arrAdd(arr, { t: 'str', v: sb.chars });
// yyjson_val_mut_copy of a read value: values are already plain data
export const yyjson_val_mut_copy = (_d: YyjsonMutDoc, v: YyjsonVal): YyjsonVal => structuredClone(v);

// ---- writer ----
function writeStr(s: string): string | null {
	let out = '"';
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0x80) {
			if (c === 0x22) out += '\\"';
			else if (c === 0x5c) out += '\\\\';
			else if (c === 0x08) out += '\\b';
			else if (c === 0x09) out += '\\t';
			else if (c === 0x0a) out += '\\n';
			else if (c === 0x0c) out += '\\f';
			else if (c === 0x0d) out += '\\r';
			else if (c < 0x20) out += '\\u00' + c.toString(16).toUpperCase().padStart(2, '0');
			else out += s[i];
			continue;
		}
		const bytes = new Uint8Array(4);
		for (let k = 0; k < 4; k++) bytes[k] = i + k < s.length ? s.charCodeAt(i + k) : 0;
		const n = utf8Seq(bytes, 0);
		if (!n || i + n > s.length) return null;
		out += s.slice(i, i + n);
		i += n - 1;
	}
	return out + '"';
}
function writeNum(v: YyjsonVal): string {
	if (v.t === 'uint') return writeU64(v.v);
	if (v.t === 'sint') return writeI64(v.v);
	if (v.t === 'real') return Number.isFinite(v.v) ? writeF64(v.v) : 'null';
	return '';
}
// yyjson_mut_write with YYJSON_WRITE_PRETTY_TWO_SPACES (or PRETTY, 4 spaces),
// NEWLINE_AT_END and INF_AND_NAN_AS_NULL; null when a string is not valid UTF-8
export function yyjsonMutWrite(root: YyjsonVal | null, opts: { spaces?: number; newline?: boolean } = {}): string | null {
	if (!root) return null;
	const sp = opts.spaces ?? 2;
	const nl = opts.newline ? '\n' : '';
	const pad = (level: number): string => ' '.repeat(level * sp);
	const write = (v: YyjsonVal, level: number): string | null => {
		switch (v.t) {
			case 'null': return 'null';
			case 'bool': return v.v ? 'true' : 'false';
			case 'uint': case 'sint': case 'real': return writeNum(v);
			case 'str': return writeStr(v.v);
			case 'arr': {
				if (!v.v.length) return '[]';
				const parts: string[] = [];
				for (const item of v.v) { const w = write(item, level + 1); if (w === null) return null; parts.push(pad(level + 1) + w); }
				return '[\n' + parts.join(',\n') + '\n' + pad(level) + ']';
			}
			case 'obj': {
				if (!v.v.length) return '{}';
				const parts: string[] = [];
				for (const [k, item] of v.v) {
					const ks = writeStr((k as YyjsonStr).v), w = write(item, level + 1);
					if (ks === null || w === null) return null;
					parts.push(pad(level + 1) + ks + ': ' + w);
				}
				return '{\n' + parts.join(',\n') + '\n' + pad(level) + '}';
			}
		}
	};
	const body = write(root, 0);
	return body === null ? null : body + nl;
}
