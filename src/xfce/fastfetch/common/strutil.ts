// fastfetch 2.71.0 src/common/strutil.h, common/impl/strutil.c and
// common/impl/wcwidth.c (mk_wcwidth over the vendored widechar_width tables).
import { cstr, isspace, lowerAscii, strcasecmp } from './libc';
import { widechar_wcwidth, widechar_ambiguous, widechar_private_use, widechar_widened_in_9, widechar_nonprint, widechar_combining, widechar_unassigned, widechar_non_character } from '../3rdparty/widecharWidth';

export function ffStrSet(str: string | null | undefined): boolean {
	if (str == null) return false;
	str = cstr(str);
	let i = 0;
	while (isspace(str[i])) i++;
	return i < str.length;
}
export const ffStrStartsWithIgnCase = (str: string, cmp: string): boolean => lowerAscii(cstr(str)).startsWith(lowerAscii(cstr(cmp)));
export const ffStrEqualsIgnCase = (str: string, cmp: string): boolean => strcasecmp(str, cmp) === 0;
export const ffStrStartsWith = (str: string, cmp: string): boolean => cstr(str).startsWith(cstr(cmp));
export const ffStrEndsWith = (str: string, cmp: string): boolean => cstr(str).endsWith(cstr(cmp));
export const ffStrEndsWithIgnCase = (str: string, cmp: string): boolean => lowerAscii(cstr(str)).endsWith(lowerAscii(cstr(cmp)));
export const ffStrEquals = (str: string, cmp: string): boolean => cstr(str) === cstr(cmp);
export const ffStrContains = (str: string, cmp: string): boolean => cstr(str).includes(cstr(cmp));
export const ffStrContainsIgnCase = (str: string, cmp: string): boolean => lowerAscii(cstr(str)).includes(lowerAscii(cstr(cmp)));
export const ffStrContainsC = (str: string, c: string): boolean => cstr(str).includes(c);
export const ffCharIsEnglishAlphabet = (c: string | undefined): boolean => c !== undefined && c !== '' && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));
export const ffCharIsDigit = (c: string | undefined): boolean => c !== undefined && c !== '' && c >= '0' && c <= '9';
export const ffCharIsHexDigit = (c: string | undefined): boolean => ffCharIsDigit(c) || (c !== undefined && ((c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')));
export function ffHexCharToInt(c: string): number {
	if (ffCharIsDigit(c)) return c.charCodeAt(0) - 48;
	if (c >= 'a' && c <= 'f') return c.charCodeAt(0) - 87;
	if (c >= 'A' && c <= 'F') return c.charCodeAt(0) - 55;
	return -1;
}
export const ffStrCopy = (src: string, dstBufSiz: number): string => cstr(src).slice(0, Math.max(0, dstBufSiz - 1));

export function mk_wcwidth(wc: number): number {
	const width = widechar_wcwidth(wc);
	switch (width) {
		case widechar_ambiguous:
		case widechar_private_use:
			return 1;
		case widechar_widened_in_9:
			return 2;
		case widechar_nonprint:
		case widechar_combining:
		case widechar_unassigned:
		case widechar_non_character:
			return 0;
		default:
			return width;
	}
}

// [bytes, width] of the UTF-8 character at OFFSET of STR
export function ffUtf8CharLenWidth(str: string, offset: number, length = 0xffffffff): [number, number] {
	const c0 = str.charCodeAt(offset);
	if (length === 0 || offset >= str.length || c0 === 0) return [0, 0];
	if (c0 < 0x80) return [1, 1];
	let bytes: number;
	if ((c0 & 0xe0) === 0xc0) bytes = 2;
	else if ((c0 & 0xf0) === 0xe0) bytes = 3;
	else if ((c0 & 0xf8) === 0xf0) bytes = 4;
	else return [1, 1];
	if (length < bytes) return [1, 1];
	for (let i = 1; i < bytes; i++) {
		const c = str.charCodeAt(offset + i);
		if (Number.isNaN(c) || c === 0 || (c & 0xc0) !== 0x80) return [1, 1];
	}
	let ucs = c0 & ((1 << (8 - bytes)) - 1);
	for (let i = 1; i < bytes; i++) ucs = (ucs << 6) | (str.charCodeAt(offset + i) & 0x3f);
	const w = mk_wcwidth(ucs >>> 0);
	return [bytes, w < 0 ? 0 : w];
}
export function ffUtf8StrWidth(str: string, length = str.length): number {
	let result = 0, p = 0;
	while (length > 0 && p < str.length && str[p] !== '\0') {
		const [bytes, width] = ffUtf8CharLenWidth(str, p, length);
		if (bytes === 0) break;
		result += width;
		p += bytes;
		length -= bytes;
	}
	return result > 0 ? result : p;
}
