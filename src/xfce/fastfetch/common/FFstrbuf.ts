// fastfetch 2.71.0 src/common/FFstrbuf.h and src/common/impl/FFstrbuf.c.
// An FFstrbuf holds a byte string (one char per byte). Allocation, static
// strings and the NUL terminator have no observable effect here and are
// not modelled; where C stops at a NUL (strcmp, strstr, strlen) these
// functions do too. ffStrbufGetline is replaced by ffStrbufLines.
import { cstr, isspace, lowerAscii, sprintf, strtod, strtoll, strtoull, strcasecmp, toupper, tolower, type PrintfArg } from './libc';
import { writeF64, writeF64Fixed, writeI64, writeU64 } from '../3rdparty/yyjsonNumber';
import type { YyjsonVal } from '../3rdparty/yyjson';

export class FFstrbuf {
	chars = '';
	constructor(chars = '') { this.chars = chars; }
	get length(): number { return this.chars.length; }
}
export type StrArg = string | FFstrbuf;
const S = (v: StrArg): string => (typeof v === 'string' ? v : v.chars);

export const ffStrbufCreate = (): FFstrbuf => new FFstrbuf();
export const ffStrbufCreateS = (s: string | null | undefined): FFstrbuf => new FFstrbuf(s == null ? '' : cstr(s));
export const ffStrbufCreateNS = (n: number, s: string): FFstrbuf => new FFstrbuf(s.slice(0, n));
export const ffStrbufCreateStatic = ffStrbufCreateS;
export const ffStrbufCreateCopy = (s: FFstrbuf): FFstrbuf => new FFstrbuf(s.chars);
export const ffStrbufCreateF = (fmt: string, ...a: PrintfArg[]): FFstrbuf => new FFstrbuf(sprintf(fmt, ...a));
export const ffStrbufCreateA = (_n?: number): FFstrbuf => new FFstrbuf();
export function ffStrbufCreateMove(src: FFstrbuf): FFstrbuf { const r = new FFstrbuf(src.chars); src.chars = ''; return r; }
export function ffStrbufInitMove(dst: FFstrbuf, src: FFstrbuf | null): void { dst.chars = src ? src.chars : ''; if (src) src.chars = ''; }
export function ffStrbufInitCopy(dst: FFstrbuf, src: FFstrbuf): void { dst.chars = src.chars; }
export const ffStrbufInit = (sb: FFstrbuf): void => { sb.chars = ''; };
export const ffStrbufInitS = (sb: FFstrbuf, s: string | null | undefined): void => { sb.chars = s == null ? '' : cstr(s); };
export const ffStrbufInitStatic = ffStrbufInitS;
export const ffStrbufInitF = (sb: FFstrbuf, fmt: string, ...a: PrintfArg[]): void => { sb.chars = sprintf(fmt, ...a); };
export const ffStrbufDestroy = (sb: FFstrbuf): void => { sb.chars = ''; };
export const ffStrbufClear = (sb: FFstrbuf): void => { sb.chars = ''; };
export const ffStrbufEnsureFree = (_sb: FFstrbuf, _n: number): void => {};
export const ffStrbufEnsureFixedLengthFree = (_sb: FFstrbuf, _n: number): void => {};

export const ffStrbufAppend = (sb: FFstrbuf, v: FFstrbuf | null | undefined): void => { if (v) sb.chars += v.chars; };
export const ffStrbufAppendS = (sb: FFstrbuf, v: string | null | undefined): void => { if (v != null) sb.chars += cstr(v); };
export const ffStrbufAppendNS = (sb: FFstrbuf, n: number, v: string | null | undefined): void => { if (v != null && n) sb.chars += v.slice(0, n); };
export const ffStrbufAppendC = (sb: FFstrbuf, c: string): void => { sb.chars += c; };
export const ffStrbufAppendNC = (sb: FFstrbuf, n: number, c: string): void => { if (n > 0) sb.chars += c.repeat(n); };
export const ffStrbufAppendF = (sb: FFstrbuf, fmt: string, ...a: PrintfArg[]): void => { sb.chars += sprintf(fmt, ...a); };
export function ffStrbufAppendSUntilC(sb: FFstrbuf, v: string | null, until: string): number {
	if (v == null) return -1;
	v = cstr(v);
	const i = v.indexOf(until);
	sb.chars += i < 0 ? v : v.slice(0, i);
	return i;
}
export function ffStrbufAppendTransformS(sb: FFstrbuf, v: string | null, fn: (c: string) => string): void {
	if (v == null) return;
	for (const c of cstr(v)) sb.chars += fn(c);
}
export const ffStrbufPrepend = (sb: FFstrbuf, v: FFstrbuf | null): void => { if (v) sb.chars = v.chars + sb.chars; };
export const ffStrbufPrependS = (sb: FFstrbuf, v: string | null): void => { if (v != null) sb.chars = cstr(v) + sb.chars; };
export const ffStrbufPrependNS = (sb: FFstrbuf, n: number, v: string | null): void => { if (v != null && n) sb.chars = v.slice(0, n) + sb.chars; };
export const ffStrbufPrependC = (sb: FFstrbuf, c: string): void => { sb.chars = c + sb.chars; };
export function ffStrbufInsertNC(sb: FFstrbuf, index: number, num: number, c: string): void {
	if (num === 0) return;
	if (index >= sb.length) index = sb.length;
	sb.chars = sb.chars.slice(0, index) + c.repeat(num) + sb.chars.slice(index);
}

export const ffStrbufSet = (sb: FFstrbuf, v: FFstrbuf): void => { sb.chars = v.chars; };
export const ffStrbufSetS = (sb: FFstrbuf, v: string | null | undefined): void => { sb.chars = v == null ? '' : cstr(v); };
export const ffStrbufSetStatic = ffStrbufSetS;
export const ffStrbufSetNS = (sb: FFstrbuf, n: number, v: string): void => { sb.chars = v.slice(0, n); };
export const ffStrbufSetF = (sb: FFstrbuf, fmt: string, ...a: PrintfArg[]): void => { sb.chars = sprintf(fmt, ...a); };

export function ffStrbufTrimLeft(sb: FFstrbuf, c: string): void { let i = 0; while (i < sb.length && sb.chars[i] === c) i++; if (i) sb.chars = sb.chars.slice(i); }
export function ffStrbufTrimRight(sb: FFstrbuf, c: string): void { let n = sb.length; while (n > 0 && sb.chars[n - 1] === c) n--; sb.chars = sb.chars.slice(0, n); }
export const ffStrbufTrim = (sb: FFstrbuf, c: string): void => { ffStrbufTrimRight(sb, c); ffStrbufTrimLeft(sb, c); };
export function ffStrbufTrimLeftSpace(sb: FFstrbuf): void { let i = 0; while (i < sb.length && isspace(sb.chars[i])) i++; if (i) sb.chars = sb.chars.slice(i); }
export function ffStrbufTrimRightSpace(sb: FFstrbuf): void { let n = sb.length; while (n > 0 && isspace(sb.chars[n - 1])) n--; sb.chars = sb.chars.slice(0, n); }
export const ffStrbufTrimSpace = (sb: FFstrbuf): void => { ffStrbufTrimRightSpace(sb); ffStrbufTrimLeftSpace(sb); };

export function ffStrbufRemoveSubstr(sb: FFstrbuf, start: number, end: number): boolean {
	if (start > sb.length || start >= end) return false;
	if (end > sb.length) { ffStrbufSubstrBefore(sb, start); return true; }
	sb.chars = sb.chars.slice(0, start) + sb.chars.slice(end);
	return true;
}
export function ffStrbufRemoveS(sb: FFstrbuf, str: string): void {
	const n = str.length;
	for (let i = ffStrbufNextIndexS(sb, 0, str); i < sb.length; i = ffStrbufNextIndexS(sb, i, str)) ffStrbufRemoveSubstr(sb, i, i + n);
}
export function ffStrbufRemoveStrings(sb: FFstrbuf, strings: readonly string[]): void { for (const s of strings) ffStrbufRemoveS(sb, s); }
export const ffStrbufReplaceAllC = (sb: FFstrbuf, find: string, replace: string): void => { sb.chars = sb.chars.split(find).join(replace); };
export function ffStrbufSubstrBefore(sb: FFstrbuf, index: number): boolean {
	if (sb.length <= index) return false;
	sb.chars = sb.chars.slice(0, index);
	return true;
}
// keeps what follows INDEX (not including it)
export function ffStrbufSubstrAfter(sb: FFstrbuf, index: number): boolean {
	if (index >= sb.length) { sb.chars = ''; return true; }
	sb.chars = sb.chars.slice(index + 1);
	return true;
}
export function ffStrbufSubstrAfterFirstC(sb: FFstrbuf, c: string): boolean {
	const i = ffStrbufFirstIndexC(sb, c);
	if (i >= sb.length) return false;
	ffStrbufSubstrAfter(sb, i);
	return true;
}
export function ffStrbufSubstrAfterFirstS(sb: FFstrbuf, str: string): boolean {
	if (str === '') return false;
	const i = ffStrbufFirstIndexS(sb, str) + str.length - 1;
	if (i >= sb.length) return false;
	ffStrbufSubstrAfter(sb, i);
	return true;
}
export function ffStrbufSubstrAfterLastC(sb: FFstrbuf, c: string): boolean {
	const i = ffStrbufLastIndexC(sb, c);
	if (i >= sb.length) return false;
	ffStrbufSubstrAfter(sb, i);
	return true;
}
export function ffStrbufSubstr(sb: FFstrbuf, start: number, end: number): boolean {
	if (start >= end) { sb.chars = ''; return false; }
	if (start === 0) return ffStrbufSubstrBefore(sb, end);
	if (end >= sb.length) return ffStrbufSubstrAfter(sb, start - 1);
	sb.chars = sb.chars.slice(start, end);
	return true;
}
export const ffStrbufSubstrBeforeFirstC = (sb: FFstrbuf, c: string): boolean => ffStrbufSubstrBefore(sb, ffStrbufFirstIndexC(sb, c));
export const ffStrbufSubstrBeforeLastC = (sb: FFstrbuf, c: string): boolean => ffStrbufSubstrBefore(sb, ffStrbufLastIndexC(sb, c));
export function ffStrbufCountC(sb: FFstrbuf, c: string): number { let n = 0; for (const x of sb.chars) if (x === c) n++; return n; }
export function ffStrbufRemoveIgnCaseEndS(sb: FFstrbuf, end: string): boolean {
	if (ffStrbufEndsWithIgnCaseS(sb, end)) { ffStrbufSubstrBefore(sb, sb.length - end.length); return true; }
	return false;
}
export function ffStrbufEnsureEndsWithC(sb: FFstrbuf, c: string): boolean {
	if (ffStrbufEndsWithC(sb, c)) return false;
	sb.chars += c;
	return true;
}
export const ffStrbufUpperCase = (sb: FFstrbuf): void => { sb.chars = sb.chars.replace(/[a-z]/g, c => toupper(c)); };
export const ffStrbufLowerCase = (sb: FFstrbuf): void => { sb.chars = sb.chars.replace(/[A-Z]/g, c => tolower(c)); };
export function ffStrbufRemoveDupWhitespaces(sb: FFstrbuf): boolean {
	const r = sb.chars.replace(/ {2,}/g, ' ');
	const changed = r !== sb.chars;
	sb.chars = r;
	return changed;
}

// lines of BUFFER as ffStrbufGetline yields them (a final empty line is not one)
export function ffStrbufLines(sb: FFstrbuf | string, delimiter = '\n'): string[] {
	const s = S(sb);
	if (s.length === 0) return [];
	const parts = s.split(delimiter);
	if (parts[parts.length - 1] === '') parts.pop();
	return parts;
}

// ---- comparisons and searches ----
export const ffStrbufComp = (a: FFstrbuf, b: FFstrbuf): number => (a.chars < b.chars ? -1 : a.chars > b.chars ? 1 : 0);
export const ffStrbufEqual = (a: FFstrbuf, b: FFstrbuf): boolean => a.chars === b.chars;
export const ffStrbufEqualS = (a: FFstrbuf, b: string): boolean => cstr(a.chars) === cstr(b);
export const ffStrbufCompS = (a: FFstrbuf, b: string): number => (cstr(a.chars) < cstr(b) ? -1 : cstr(a.chars) > cstr(b) ? 1 : 0);
export const ffStrbufIgnCaseCompS = (a: FFstrbuf, b: string): number => strcasecmp(a.chars, b);
export const ffStrbufIgnCaseEqualS = (a: FFstrbuf, b: string): boolean => strcasecmp(a.chars, b) === 0;
export const ffStrbufIgnCaseEqual = (a: FFstrbuf, b: FFstrbuf): boolean => strcasecmp(a.chars, b.chars) === 0;
export const ffStrbufIgnCaseComp = (a: FFstrbuf, b: FFstrbuf): number => strcasecmp(a.chars, b.chars);
export const ffStrbufContainC = (sb: FFstrbuf, c: string): boolean => sb.chars.includes(c);
export const ffStrbufContainS = (sb: FFstrbuf, s: string): boolean => cstr(sb.chars).includes(cstr(s));
export const ffStrbufContain = (sb: FFstrbuf, s: FFstrbuf): boolean => ffStrbufContainS(sb, s.chars);
export const ffStrbufContainIgnCaseS = (sb: FFstrbuf, s: string): boolean => lowerAscii(cstr(sb.chars)).includes(lowerAscii(cstr(s)));
export const ffStrbufContainIgnCase = (sb: FFstrbuf, s: FFstrbuf): boolean => ffStrbufContainIgnCaseS(sb, s.chars);
export const ffStrbufContainAnyC = (sb: FFstrbuf, cs: string): boolean => [...cstr(sb.chars)].some(c => cs.includes(c));
export function ffStrbufNextIndexC(sb: FFstrbuf, start: number, c: string): number { const i = sb.chars.indexOf(c, start); return i < 0 ? sb.length : i; }
export function ffStrbufNextIndexS(sb: FFstrbuf, start: number, s: string): number {
	const hay = cstr(sb.chars.slice(start));
	const i = hay.indexOf(cstr(s));
	return i < 0 ? sb.length : start + i;
}
export function ffStrbufPreviousIndexC(sb: FFstrbuf, start: number, c: string): number { const i = sb.chars.lastIndexOf(c, start); return i < 0 ? sb.length : i; }
export const ffStrbufFirstIndexC = (sb: FFstrbuf, c: string): number => ffStrbufNextIndexC(sb, 0, c);
export const ffStrbufFirstIndexS = (sb: FFstrbuf, s: string): number => ffStrbufNextIndexS(sb, 0, s);
export const ffStrbufFirstIndex = (sb: FFstrbuf, s: FFstrbuf): number => ffStrbufNextIndexS(sb, 0, s.chars);
export const ffStrbufLastIndexC = (sb: FFstrbuf, c: string): number => (sb.length === 0 ? 0 : ffStrbufPreviousIndexC(sb, sb.length - 1, c));
export const ffStrbufStartsWithC = (sb: FFstrbuf, c: string): boolean => sb.chars[0] === c;
export const ffStrbufStartsWithS = (sb: FFstrbuf, s: string): boolean => sb.chars.startsWith(cstr(s));
export const ffStrbufStartsWithSN = (sb: FFstrbuf, s: string, n: number): boolean => n <= sb.length && sb.chars.startsWith(s.slice(0, n));
export const ffStrbufStartsWith = (sb: FFstrbuf, s: FFstrbuf): boolean => sb.chars.startsWith(s.chars);
export const ffStrbufStartsWithIgnCaseS = (sb: FFstrbuf, s: string): boolean => lowerAscii(sb.chars).startsWith(lowerAscii(cstr(s)));
export const ffStrbufStartsWithIgnCaseNS = (sb: FFstrbuf, n: number, s: string): boolean => n <= sb.length && lowerAscii(sb.chars).startsWith(lowerAscii(s.slice(0, n)));
export const ffStrbufStartsWithIgnCase = (sb: FFstrbuf, s: FFstrbuf): boolean => ffStrbufStartsWithIgnCaseS(sb, s.chars);
export const ffStrbufEndsWithC = (sb: FFstrbuf, c: string): boolean => sb.length > 0 && sb.chars[sb.length - 1] === c;
export const ffStrbufEndsWithS = (sb: FFstrbuf, s: string): boolean => sb.chars.endsWith(cstr(s));
export const ffStrbufEndsWith = (sb: FFstrbuf, s: FFstrbuf): boolean => sb.chars.endsWith(s.chars);
export const ffStrbufEndsWithIgnCaseS = (sb: FFstrbuf, s: string): boolean => s.length <= sb.length && strcasecmp(sb.chars.slice(sb.length - s.length), s) === 0;
export const ffStrbufEndsWithIgnCase = (sb: FFstrbuf, s: FFstrbuf): boolean => ffStrbufEndsWithIgnCaseS(sb, s.chars);
export const ffStrbufEndsWithFn = (sb: FFstrbuf, fn: (c: string) => boolean): boolean => sb.length > 0 && fn(sb.chars[sb.length - 1]);

function matchSeparated(value: string, comp: string, sep: string, fold: boolean): boolean {
	if (comp.length === 0) return value.length === 0;
	const f = fold ? lowerAscii : (s: string) => s;
	return comp.split(sep).some(part => f(part) === f(value));
}
export const ffStrbufMatchSeparatedS = (sb: FFstrbuf, comp: string, sep: string): boolean => matchSeparated(sb.chars, comp, sep, false);
export const ffStrbufMatchSeparated = (sb: FFstrbuf, comp: FFstrbuf, sep: string): boolean => matchSeparated(sb.chars, comp.chars, sep, false);
export const ffStrbufMatchSeparatedIgnCaseS = (sb: FFstrbuf, comp: string, sep: string): boolean => matchSeparated(sb.chars, comp, sep, true);
export const ffStrbufMatchSeparatedIgnCase = (sb: FFstrbuf, comp: FFstrbuf, sep: string): boolean => matchSeparated(sb.chars, comp.chars, sep, true);
function separatedContain(list: string, comp: string, sep: string, fold: boolean): boolean {
	if (list.length === 0) return comp.length === 0;
	const f = fold ? lowerAscii : (s: string) => s;
	return list.split(sep).some(part => f(part) === f(comp));
}
export const ffStrbufSeparatedContainS = (sb: FFstrbuf, comp: string, sep: string): boolean => separatedContain(sb.chars, cstr(comp), sep, false);
export const ffStrbufSeparatedContain = (sb: FFstrbuf, comp: FFstrbuf, sep: string): boolean => separatedContain(sb.chars, comp.chars, sep, false);
export const ffStrbufSeparatedContainIgnCaseS = (sb: FFstrbuf, comp: string, sep: string): boolean => separatedContain(sb.chars, cstr(comp), sep, true);
export const ffStrbufSeparatedContainIgnCase = (sb: FFstrbuf, comp: FFstrbuf, sep: string): boolean => separatedContain(sb.chars, comp.chars, sep, true);

// ---- numbers ----
export const ffStrbufAppendSInt = (sb: FFstrbuf, v: number | bigint): void => { sb.chars += writeI64(v); };
export const ffStrbufAppendUInt = (sb: FFstrbuf, v: number | bigint): void => { sb.chars += writeU64(v); };
export function ffStrbufAppendDouble(sb: FFstrbuf, value: number, precision: number, trailingZeros: boolean): void {
	if (precision === 0) value = Math.sign(value) * Math.round(Math.abs(value));
	const text = precision > 0 ? writeF64Fixed(value, precision) : writeF64(value);
	sb.chars += text;
	if (value > 1e21 || value < -1e21) return;
	if (trailingZeros) {
		if (precision > 1) {
			let p = text.length - 1;
			while (text[p] !== '.' && p > 0) { --precision; --p; }
			if (precision > 0) ffStrbufAppendNC(sb, precision, '0');
			return;
		}
		if (precision === 0 || (precision < 0 && text.endsWith('0'))) { sb.chars = sb.chars.slice(0, -2); }
		return;
	}
	if (text.endsWith('0')) sb.chars = sb.chars.slice(0, -2);
}
export function ffStrbufToDouble(sb: FFstrbuf, def: number): number { const [v, end] = strtod(sb.chars); return end === 0 ? def : v; }
export function ffStrbufToUInt(sb: FFstrbuf, def: number | bigint): bigint { const [v, end] = strtoull(sb.chars); return end === 0 ? BigInt(def) : v; }
export function ffStrbufToSInt(sb: FFstrbuf, def: number | bigint): bigint { const [v, end] = strtoll(sb.chars); return end === 0 ? BigInt(def) : v; }

export function ffStrbufAppendUtf32CodePoint(sb: FFstrbuf, cp: number): number {
	const f = String.fromCharCode;
	if (cp <= 0x7f) { sb.chars += f(cp); return 1; }
	if (cp <= 0x7ff) { sb.chars += f(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)); return 2; }
	if (cp <= 0xffff) { sb.chars += f(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)); return 3; }
	if (cp <= 0x10ffff) { sb.chars += f(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)); return 4; }
	sb.chars += '\xef\xbf\xbd';
	return 1;
}
export function ffStrbufDecodeHexEscapeSequences(sb: FFstrbuf): boolean {
	if (sb.length < 4) return false;
	let changed = false;
	sb.chars = sb.chars.replace(/\\x([0-9a-fA-F]{2})/g, (_m, h: string) => { changed = true; return String.fromCharCode(parseInt(h, 16)); });
	return changed;
}

// ---- yyjson values ----
export function ffStrbufSetJsonVal(sb: FFstrbuf, v: YyjsonVal | null | undefined): boolean {
	if (v && v.t === 'str') { sb.chars = v.v; return true; }
	sb.chars = '';
	return false;
}
export function ffStrbufAppendJsonVal(sb: FFstrbuf, v: YyjsonVal | null | undefined): boolean {
	if (v && v.t === 'str') { sb.chars += v.v; return true; }
	return false;
}
export function ffStrbufInitJsonVal(sb: FFstrbuf, v: YyjsonVal | null | undefined): boolean { sb.chars = ''; return ffStrbufAppendJsonVal(sb, v); }
