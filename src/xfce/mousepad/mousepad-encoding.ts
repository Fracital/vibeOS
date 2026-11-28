// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-encoding.c and mousepad-encoding.h.
// SPDX-License-Identifier: GPL-2.0-or-later
// The encoding table and its lookups in upstream order, then a stand-in for
// GLib g_convert (glib/gconvert.c over glibc iconv) because Mousepad converts
// every non-UTF-8 file through it and the browser has no iconv. Labels stay
// untranslated: the worker runs under C.UTF-8.

// mousepad-encoding.h: MousepadEncoding, in header (not table) order
export const MOUSEPAD_ENCODING_NONE = 0;
export const MOUSEPAD_ENCODING_ASCII = 1;
export const MOUSEPAD_ENCODING_ISO_8859_1 = 2;
export const MOUSEPAD_ENCODING_ISO_8859_2 = 3;
export const MOUSEPAD_ENCODING_ISO_8859_3 = 4;
export const MOUSEPAD_ENCODING_ISO_8859_4 = 5;
export const MOUSEPAD_ENCODING_ISO_8859_5 = 6;
export const MOUSEPAD_ENCODING_ISO_8859_6 = 7;
export const MOUSEPAD_ENCODING_ISO_8859_7 = 8;
export const MOUSEPAD_ENCODING_ISO_8859_8 = 9;
export const MOUSEPAD_ENCODING_ISO_8859_8_I = 10;
export const MOUSEPAD_ENCODING_ISO_8859_9 = 11;
export const MOUSEPAD_ENCODING_ISO_8859_10 = 12;
export const MOUSEPAD_ENCODING_ISO_8859_13 = 13;
export const MOUSEPAD_ENCODING_ISO_8859_14 = 14;
export const MOUSEPAD_ENCODING_ISO_8859_15 = 15;
export const MOUSEPAD_ENCODING_ISO_8859_16 = 16;
export const MOUSEPAD_ENCODING_UTF_7 = 17;
export const MOUSEPAD_ENCODING_UTF_8 = 18;
export const MOUSEPAD_ENCODING_UTF_16LE = 19;
export const MOUSEPAD_ENCODING_UTF_16BE = 20;
export const MOUSEPAD_ENCODING_UCS_2LE = 21;
export const MOUSEPAD_ENCODING_UCS_2BE = 22;
export const MOUSEPAD_ENCODING_UTF_32LE = 23;
export const MOUSEPAD_ENCODING_UTF_32BE = 24;
export const MOUSEPAD_ENCODING_ARMSCII_8 = 25;
export const MOUSEPAD_ENCODING_BIG5 = 26;
export const MOUSEPAD_ENCODING_BIG5_HKSCS = 27;
export const MOUSEPAD_ENCODING_CP_866 = 28;
export const MOUSEPAD_ENCODING_EUC_JP = 29;
export const MOUSEPAD_ENCODING_EUC_KR = 30;
export const MOUSEPAD_ENCODING_EUC_TW = 31;
export const MOUSEPAD_ENCODING_GB18030 = 32;
export const MOUSEPAD_ENCODING_GB2312 = 33;
export const MOUSEPAD_ENCODING_GBK = 34;
export const MOUSEPAD_ENCODING_GEOSTD8 = 35;
export const MOUSEPAD_ENCODING_HZ = 36;
export const MOUSEPAD_ENCODING_IBM_850 = 37;
export const MOUSEPAD_ENCODING_IBM_852 = 38;
export const MOUSEPAD_ENCODING_IBM_855 = 39;
export const MOUSEPAD_ENCODING_IBM_857 = 40;
export const MOUSEPAD_ENCODING_IBM_862 = 41;
export const MOUSEPAD_ENCODING_IBM_864 = 42;
export const MOUSEPAD_ENCODING_ISO_2022_JP = 43;
export const MOUSEPAD_ENCODING_ISO_2022_KR = 44;
export const MOUSEPAD_ENCODING_ISO_IR_111 = 45;
export const MOUSEPAD_ENCODING_JOHAB = 46;
export const MOUSEPAD_ENCODING_KOI8_R = 47;
export const MOUSEPAD_ENCODING_KOI8_U = 48;
export const MOUSEPAD_ENCODING_SHIFT_JIS = 49;
export const MOUSEPAD_ENCODING_TCVN = 50;
export const MOUSEPAD_ENCODING_TIS_620 = 51;
export const MOUSEPAD_ENCODING_UHC = 52;
export const MOUSEPAD_ENCODING_VISCII = 53;
export const MOUSEPAD_ENCODING_WINDOWS_1250 = 54;
export const MOUSEPAD_ENCODING_WINDOWS_1251 = 55;
export const MOUSEPAD_ENCODING_WINDOWS_1252 = 56;
export const MOUSEPAD_ENCODING_WINDOWS_1253 = 57;
export const MOUSEPAD_ENCODING_WINDOWS_1254 = 58;
export const MOUSEPAD_ENCODING_WINDOWS_1255 = 59;
export const MOUSEPAD_ENCODING_WINDOWS_1256 = 60;
export const MOUSEPAD_ENCODING_WINDOWS_1257 = 61;
export const MOUSEPAD_ENCODING_WINDOWS_1258 = 62;
export const MOUSEPAD_N_ENCODINGS = 63;

// button labels
export const MOUSEPAD_ENCODING_LABEL_DEFAULT = 'Default';
export const MOUSEPAD_ENCODING_LABEL_SYSTEM = 'System';
export const MOUSEPAD_ENCODING_LABEL_HISTORY = 'History';

// struct MousepadEncodingInfo
export interface MousepadEncodingInfo {
	encoding: number;
	charset: string | null;
	name: string | null;
}

// encoding_infos[MOUSEPAD_N_ENCODINGS]
export const encoding_infos: readonly MousepadEncodingInfo[] = [
	// none
	{ encoding: MOUSEPAD_ENCODING_NONE, charset: null, name: null },

	// ASCII
	{ encoding: MOUSEPAD_ENCODING_ASCII, charset: 'ANSI_X3.4-1968', name: 'US-ASCII' },

	// west european
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_14, charset: 'ISO-8859-14', name: 'Celtic' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_7, charset: 'ISO-8859-7', name: 'Greek' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1253, charset: 'WINDOWS-1253', name: 'Greek' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_10, charset: 'ISO-8859-10', name: 'Nordic' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_3, charset: 'ISO-8859-3', name: 'South European' },
	{ encoding: MOUSEPAD_ENCODING_IBM_850, charset: 'IBM850', name: 'Western' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_1, charset: 'ISO-8859-1', name: 'Western' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_15, charset: 'ISO-8859-15', name: 'Western' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1252, charset: 'WINDOWS-1252', name: 'Western' },

	// east european
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_4, charset: 'ISO-8859-4', name: 'Baltic' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_13, charset: 'ISO-8859-13', name: 'Baltic' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1257, charset: 'WINDOWS-1257', name: 'Baltic' },
	{ encoding: MOUSEPAD_ENCODING_IBM_852, charset: 'IBM852', name: 'Central European' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_2, charset: 'ISO-8859-2', name: 'Central European' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1250, charset: 'WINDOWS-1250', name: 'Central European' },
	{ encoding: MOUSEPAD_ENCODING_IBM_855, charset: 'IBM855', name: 'Cyrillic' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_5, charset: 'ISO-8859-5', name: 'Cyrillic' },
	{ encoding: MOUSEPAD_ENCODING_ISO_IR_111, charset: 'ISO-IR-111', name: 'Cyrillic' },
	{ encoding: MOUSEPAD_ENCODING_KOI8_R, charset: 'KOI8R', name: 'Cyrillic' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1251, charset: 'WINDOWS-1251', name: 'Cyrillic' },
	{ encoding: MOUSEPAD_ENCODING_CP_866, charset: 'CP866', name: 'Cyrillic/Russian' },
	{ encoding: MOUSEPAD_ENCODING_KOI8_U, charset: 'KOI8U', name: 'Cyrillic/Ukrainian' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_16, charset: 'ISO-8859-16', name: 'Romanian' },

	// middle eastern
	{ encoding: MOUSEPAD_ENCODING_IBM_864, charset: 'IBM864', name: 'Arabic' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_6, charset: 'ISO-8859-6', name: 'Arabic' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1256, charset: 'WINDOWS-1256', name: 'Arabic' },
	{ encoding: MOUSEPAD_ENCODING_IBM_862, charset: 'IBM862', name: 'Hebrew' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_8_I, charset: 'ISO-8859-8-I', name: 'Hebrew' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1255, charset: 'WINDOWS-1255', name: 'Hebrew' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_8, charset: 'ISO-8859-8', name: 'Hebrew Visual' },

	// asian
	{ encoding: MOUSEPAD_ENCODING_ARMSCII_8, charset: 'ARMSCII-8', name: 'Armenian' },
	{ encoding: MOUSEPAD_ENCODING_GEOSTD8, charset: 'GEORGIAN-ACADEMY', name: 'Georgian' },
	{ encoding: MOUSEPAD_ENCODING_TIS_620, charset: 'TIS-620', name: 'Thai' },
	{ encoding: MOUSEPAD_ENCODING_IBM_857, charset: 'IBM857', name: 'Turkish' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1254, charset: 'WINDOWS-1254', name: 'Turkish' },
	{ encoding: MOUSEPAD_ENCODING_ISO_8859_9, charset: 'ISO-8859-9', name: 'Turkish' },
	{ encoding: MOUSEPAD_ENCODING_TCVN, charset: 'TCVN', name: 'Vietnamese' },
	{ encoding: MOUSEPAD_ENCODING_VISCII, charset: 'VISCII', name: 'Vietnamese' },
	{ encoding: MOUSEPAD_ENCODING_WINDOWS_1258, charset: 'WINDOWS-1258', name: 'Vietnamese' },

	// unicode
	{ encoding: MOUSEPAD_ENCODING_UTF_7, charset: 'UTF-7', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UTF_8, charset: 'UTF-8', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UTF_16LE, charset: 'UTF-16LE', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UTF_16BE, charset: 'UTF-16BE', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UCS_2LE, charset: 'UCS-2LE', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UCS_2BE, charset: 'UCS-2BE', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UTF_32LE, charset: 'UTF-32LE', name: 'Unicode' },
	{ encoding: MOUSEPAD_ENCODING_UTF_32BE, charset: 'UTF-32BE', name: 'Unicode' },

	// east asian
	{ encoding: MOUSEPAD_ENCODING_GB18030, charset: 'GB18030', name: 'Chinese Simplified' },
	{ encoding: MOUSEPAD_ENCODING_GB2312, charset: 'GB2312', name: 'Chinese Simplified' },
	{ encoding: MOUSEPAD_ENCODING_GBK, charset: 'GBK', name: 'Chinese Simplified' },
	{ encoding: MOUSEPAD_ENCODING_HZ, charset: 'HZ', name: 'Chinese Simplified' },
	{ encoding: MOUSEPAD_ENCODING_BIG5, charset: 'BIG5', name: 'Chinese Traditional' },
	{ encoding: MOUSEPAD_ENCODING_BIG5_HKSCS, charset: 'BIG5-HKSCS', name: 'Chinese Traditional' },
	{ encoding: MOUSEPAD_ENCODING_EUC_TW, charset: 'EUC-TW', name: 'Chinese Traditional' },
	{ encoding: MOUSEPAD_ENCODING_EUC_JP, charset: 'EUC-JP', name: 'Japanese' },
	{ encoding: MOUSEPAD_ENCODING_ISO_2022_JP, charset: 'ISO-2022-JP', name: 'Japanese' },
	{ encoding: MOUSEPAD_ENCODING_SHIFT_JIS, charset: 'SHIFT_JIS', name: 'Japanese' },
	{ encoding: MOUSEPAD_ENCODING_EUC_KR, charset: 'EUC-KR', name: 'Korean' },
	{ encoding: MOUSEPAD_ENCODING_ISO_2022_KR, charset: 'ISO-2022-KR', name: 'Korean' },
	{ encoding: MOUSEPAD_ENCODING_JOHAB, charset: 'JOHAB', name: 'Korean' },
	{ encoding: MOUSEPAD_ENCODING_UHC, charset: 'UHC', name: 'Korean' },
];

export function mousepad_encoding_get_charset(encoding: number): string | null {
	// try to find and return the charset
	for (let i = 0; i < MOUSEPAD_N_ENCODINGS; i++)
		if (encoding_infos[i].encoding === encoding)
			return encoding_infos[i].charset;

	return null;
}

export function mousepad_encoding_get_name(encoding: number): string | null {
	// try to find and return the translated name
	for (let i = 0; i < MOUSEPAD_N_ENCODINGS; i++)
		if (encoding_infos[i].encoding === encoding)
			return i === 0 ? null : encoding_infos[i].name;

	return null;
}

// g_ascii_strup: only a-z change, so a non-ASCII charset never matches
function g_ascii_strup(str: string): string {
	return str.replace(/[a-z]+/g, (s) => s.toUpperCase());
}

export function mousepad_encoding_find(charset: string | null): number {
	let encoding = MOUSEPAD_ENCODING_NONE;
	let up_charset: string | null = null;

	// switch to ASCII upper case
	if (charset != null)
		up_charset = g_ascii_strup(charset);

	// find the charset
	for (let i = 0; i < MOUSEPAD_N_ENCODINGS; i++)
		if (encoding_infos[i].charset === up_charset) {
			encoding = encoding_infos[i].encoding;
			break;
		}

	return encoding;
}

// charset is the value of MOUSEPAD_SETTING_DEFAULT_ENCODING ("default-encoding",
// 'UTF-8' in org.xfce.mousepad.gschema.xml); the caller owns the settings store
export function mousepad_encoding_get_default(charset: string | null, warning: (message: string) => void = (message) => console.warn('Mousepad-WARNING **: ' + message)): number {
	let encoding = mousepad_encoding_find(charset);

	if (encoding === MOUSEPAD_ENCODING_NONE) {
		warning('Invalid encoding \'' + (charset ?? '(null)') + '\': falling back to default UTF-8');
		encoding = MOUSEPAD_ENCODING_UTF_8;
	}

	return encoding;
}

// charset is what g_get_charset reports; the worker locale is C.UTF-8
export function mousepad_encoding_get_system(charset = 'UTF-8'): number {
	return mousepad_encoding_find(charset);
}

export interface MousepadBom {
	encoding: number;
	bom_length: number;
}

export function mousepad_encoding_read_bom(contents: Uint8Array, length = contents.length): MousepadBom {
	const bom = contents;
	let encoding = MOUSEPAD_ENCODING_NONE;
	let bytes = 0;

	// g_return_val_if_fail: bom_length is left untouched upstream, 0 here
	if (length <= 0) {
		console.error('Mousepad-CRITICAL **: mousepad_encoding_read_bom: assertion \'contents != NULL && length > 0\' failed');
		return { encoding: MOUSEPAD_ENCODING_NONE, bom_length: 0 };
	}

	switch (bom[0]) {
		case 0x2b:
			if (length >= 4 && (bom[1] === 0x2f && bom[2] === 0x76) && (bom[3] === 0x38 || bom[3] === 0x39 || bom[3] === 0x2b || bom[3] === 0x2f)) {
				bytes = 4;
				encoding = MOUSEPAD_ENCODING_UTF_7;
			}
			break;

		case 0xef:
			if (length >= 3 && bom[1] === 0xbb && bom[2] === 0xbf) {
				bytes = 3;
				encoding = MOUSEPAD_ENCODING_UTF_8;
			}
			break;

		case 0xfe:
			if (length >= 2 && bom[1] === 0xff) {
				bytes = 2;
				encoding = MOUSEPAD_ENCODING_UTF_16BE;
			}
			break;

		case 0xff:
			if (length >= 4 && bom[1] === 0xfe && bom[2] === 0x00 && bom[3] === 0x00) {
				bytes = 4;
				encoding = MOUSEPAD_ENCODING_UTF_32LE;
			} else if (length >= 2 && bom[1] === 0xfe) {
				bytes = 2;
				encoding = MOUSEPAD_ENCODING_UTF_16LE;
			}
			break;

		case 0x00:
			if (length >= 4 && bom[1] === 0x00 && bom[2] === 0xfe && bom[3] === 0xff) {
				bytes = 4;
				encoding = MOUSEPAD_ENCODING_UTF_32BE;
			}
			break;
	}

	return { encoding, bom_length: bytes };
}

// MousepadEncoding *encoding and gchar **contents are in/out upstream: the
// result carries both, contents unchanged when no bom applies
export function mousepad_encoding_write_bom(encoding: number, contents: Uint8Array): { encoding: number; contents: Uint8Array } {
	let bom: number[];

	switch (encoding) {
		// don't preserve UTF-7 because of its strange BOM but preserve other encodings
		case MOUSEPAD_ENCODING_UTF_7:
		case MOUSEPAD_ENCODING_UTF_8:
			encoding = MOUSEPAD_ENCODING_UTF_8;
			bom = [0xef, 0xbb, 0xbf];
			break;

		case MOUSEPAD_ENCODING_UTF_16BE:
			bom = [0xfe, 0xff];
			break;

		case MOUSEPAD_ENCODING_UTF_16LE:
			bom = [0xff, 0xfe];
			break;

		case MOUSEPAD_ENCODING_UTF_32BE:
			bom = [0x00, 0x00, 0xfe, 0xff];
			break;

		case MOUSEPAD_ENCODING_UTF_32LE:
			bom = [0xff, 0xfe, 0x00, 0x00];
			break;

		default:
			return { encoding, contents };
	}

	// move the existing contents and write the bom at the start
	const out = new Uint8Array(contents.length + bom.length);
	out.set(bom, 0);
	out.set(contents, bom.length);

	return { encoding, contents: out };
}

// GLib glib/gconvert.c g_convert, e33be08bda99f453e497064e9e021d6306bbeb7d,
// over the glibc 2.41 iconv modules that Mousepad gets on Linux. Only the
// charsets of encoding_infos plus UTF-8 resolve; anything else, and every
// table charset glibc lacks or this file has no exact codec for, fails the
// way iconv_open's EINVAL does: G_CONVERT_ERROR_NO_CONVERSION.
export const G_CONVERT_ERROR = 'g_convert_error';
export const G_CONVERT_ERROR_NO_CONVERSION = 0;
export const G_CONVERT_ERROR_ILLEGAL_SEQUENCE = 1;
export const G_CONVERT_ERROR_FAILED = 2;
export const G_CONVERT_ERROR_PARTIAL_INPUT = 3;

export interface GError {
	domain: string;
	code: number;
	message: string;
}

// GError **: callers pass {value: null} and read value afterwards
export interface GErrorRef {
	value: GError | null;
}

export function g_set_error(error: GErrorRef | null, domain: string, code: number, message: string): void {
	if (error == null) return;
	if (error.value != null) {
		console.warn('GLib-WARNING **: GError set over the top of a previous GError or uninitialized memory.\n' +
			'This indicates a bug in someone\'s code. You must ensure an error is NULL before it\'s set.\n' +
			'The overwriting error message was: ' + message);
		return;
	}
	error.value = { domain, code, message };
}

// iconv decode result: code points so far, bytes consumed, and why it stopped
interface Decoded {
	cps: number[];
	end: number;
	status: 'ok' | 'ilseq' | 'incomplete';
}

interface ByteSink {
	push(...bytes: number[]): void;
}

// one direction of a glibc gconv step: put returns false for EILSEQ
interface Encoder {
	put(cp: number, out: ByteSink): boolean;
	flush(out: ByteSink): void;
}

interface Codec {
	decode(bytes: Uint8Array): Decoded;
	encoder(): Encoder;
}

// glibc UNICODE_TAG_HANDLER: conversions to a non-Unicode charset drop the
// language tag characters instead of failing on them
function isTag(cp: number): boolean {
	return cp >> 7 === 0xe0000 >> 7;
}

function isSurrogate(cp: number): boolean {
	return cp >= 0xd800 && cp < 0xe000;
}

function putUtf8(cp: number, out: ByteSink): void {
	if (cp < 0x80) out.push(cp);
	else if (cp < 0x800) out.push(0xc0 | cp >> 6, 0x80 | cp & 63);
	else if (cp < 0x10000) out.push(0xe0 | cp >> 12, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
	else out.push(0xf0 | cp >> 18, 0x80 | cp >> 12 & 63, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
}

// glibc gconv_simple.c utf8_internal_loop: a truncated sequence whose bytes are
// all continuation bytes is incomplete input, anything else ill-formed is EILSEQ
function decodeUtf8(bytes: Uint8Array): Decoded {
	const cps: number[] = [];
	let i = 0;
	while (i < bytes.length) {
		const ch = bytes[i];
		let cnt: number, cp: number;
		if (ch < 0x80) { cps.push(ch); i++; continue; }
		else if (ch >= 0xc2 && ch < 0xe0) { cnt = 2; cp = ch & 0x1f; }
		else if ((ch & 0xf0) === 0xe0) { cnt = 3; cp = ch & 0x0f; }
		else if ((ch & 0xf8) === 0xf0) { cnt = 4; cp = ch & 0x07; }
		else return { cps, end: i, status: 'ilseq' };
		if (i + cnt > bytes.length) {
			let k = 1;
			while (i + k < bytes.length && (bytes[i + k] & 0xc0) === 0x80) k++;
			return { cps, end: i, status: i + k === bytes.length ? 'incomplete' : 'ilseq' };
		}
		let k = 1;
		for (; k < cnt; k++) {
			const b = bytes[i + k];
			if ((b & 0xc0) !== 0x80) break;
			cp = cp << 6 | b & 0x3f;
		}
		if (k < cnt || (cnt > 2 && cp >> 5 * cnt - 4 === 0) || isSurrogate(cp) || cp > 0x10ffff)
			return { cps, end: i, status: 'ilseq' };
		cps.push(cp);
		i += cnt;
	}
	return { cps, end: i, status: 'ok' };
}

const utf8Codec: Codec = {
	decode: decodeUtf8,
	encoder: () => ({
		// glibc internal_utf8_loop refuses surrogates
		put(cp, out) {
			if (isSurrogate(cp)) return false;
			putUtf8(cp, out);
			return true;
		},
		flush() {},
	}),
};

// glibc utf-16.c, utf-32.c and gconv_simple.c ucs2 with a fixed byte order
function unitCodec(size: 2 | 4, little: boolean, ucs2: boolean): Codec {
	const get = (bytes: Uint8Array, i: number) => size === 2
		? (little ? bytes[i] | bytes[i + 1] << 8 : bytes[i] << 8 | bytes[i + 1])
		: (little ? (bytes[i] | bytes[i + 1] << 8 | bytes[i + 2] << 16 | bytes[i + 3] << 24) >>> 0 : (bytes[i] << 24 | bytes[i + 1] << 16 | bytes[i + 2] << 8 | bytes[i + 3]) >>> 0);
	const put = (unit: number, out: ByteSink) => {
		if (size === 2) out.push(...(little ? [unit & 0xff, unit >> 8] : [unit >> 8, unit & 0xff]));
		else out.push(...(little ? [unit & 0xff, unit >> 8 & 0xff, unit >> 16 & 0xff, unit >>> 24] : [unit >>> 24, unit >> 16 & 0xff, unit >> 8 & 0xff, unit & 0xff]));
	};
	return {
		decode(bytes) {
			const cps: number[] = [];
			let i = 0;
			while (i + size <= bytes.length) {
				const u1 = get(bytes, i);
				if (size === 4) {
					if (u1 >= 0x110000 || isSurrogate(u1)) return { cps, end: i, status: 'ilseq' };
					cps.push(u1);
					i += 4;
				} else if (!isSurrogate(u1)) {
					cps.push(u1);
					i += 2;
				} else if (ucs2 || u1 >= 0xdc00) {
					// an isolated low surrogate, or any surrogate in UCS-2
					return { cps, end: i, status: 'ilseq' };
				} else {
					if (i + 4 > bytes.length) return { cps, end: i, status: 'incomplete' };
					const u2 = get(bytes, i + 2);
					if (u2 < 0xdc00 || u2 > 0xdfff) return { cps, end: i, status: 'ilseq' };
					cps.push((u1 - 0xd7c0 << 10) + (u2 - 0xdc00));
					i += 4;
				}
			}
			return { cps, end: i, status: i < bytes.length ? 'incomplete' : 'ok' };
		},
		encoder: () => ({
			put(cp, out) {
				if (isSurrogate(cp)) return false;
				if (size === 4) put(cp, out);
				else if (cp < 0x10000) put(cp, out);
				else if (ucs2) return isTag(cp);
				else {
					put(0xd7c0 + (cp >> 10), out);
					put(0xdc00 + (cp & 0x3ff), out);
				}
				return true;
			},
			flush() {},
		}),
	};
}

// glibc iconvdata/utf-7.c (the plain UTF-7 variant)
const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// A-Z a-z 0-9 ' ( ) , - . / : ? space tab lf cr
function isdirect(ch: number): boolean {
	return (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a) || (ch >= 0x30 && ch <= 0x39)
		|| ch === 0x27 || ch === 0x28 || ch === 0x29 || ch === 0x2c || ch === 0x2d || ch === 0x2e || ch === 0x2f || ch === 0x3a || ch === 0x3f
		|| ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d;
}

// direct plus the optional direct characters ! " # $ % & * ; < = > @ [ ] ^ _ ` { | }
function isxdirect(ch: number): boolean {
	return ch === 0x09 || ch === 0x0a || ch === 0x0d || (ch >= 0x20 && ch <= 0x7d && ch !== 0x2b && ch !== 0x5c);
}

// A-Z a-z 0-9 + / -
function isxbase64(ch: number): boolean {
	return (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a) || (ch >= 0x30 && ch <= 0x39) || ch === 0x2b || ch === 0x2f || ch === 0x2d;
}

const utf7Codec: Codec = {
	decode(bytes) {
		const cps: number[] = [];
		// bits: pending base64 bits (value, count); high: a high surrogate waiting for its pair
		let active = false, value = 0, count = 0, high = 0;
		let i = 0;
		while (i < bytes.length) {
			const ch = bytes[i];
			if (!active) {
				if (isxdirect(ch)) {
					cps.push(ch);
					i++;
				} else if (ch === 0x2b) {
					if (i + 2 > bytes.length) return { cps, end: i, status: 'incomplete' };
					if (bytes[i + 1] === 0x2d) {
						cps.push(ch);
						i += 2;
					} else {
						// switch into base64 mode
						i++;
						active = true;
						value = 0;
						count = 0;
						high = 0;
					}
				} else return { cps, end: i, status: 'ilseq' };
				continue;
			}
			const index = ch < 0x80 ? base64.indexOf(String.fromCharCode(ch)) : -1;
			if (index < 0) {
				// terminate base64 encoding: leftover data or half a pair is invalid
				if (count >= 6 || value !== 0 || high !== 0) return { cps, end: i, status: 'ilseq' };
				if (ch === 0x2d) i++;
				active = false;
				continue;
			}
			value = value << 6 | index;
			count += 6;
			i++;
			if (count >= 16) {
				count -= 16;
				const unit = value >> count & 0xffff;
				value &= (1 << count) - 1;
				if (high !== 0) {
					if (unit < 0xdc00 || unit > 0xdfff) return { cps, end: i - 1, status: 'ilseq' };
					cps.push(0x10000 + (high - 0xd800 << 10) + (unit - 0xdc00));
					high = 0;
				} else if (unit >= 0xd800 && unit < 0xdc00) high = unit;
				else cps.push(unit);
			}
		}
		// emit_shift_to_init in the from direction only resets the state
		return { cps, end: i, status: 'ok' };
	},
	encoder() {
		let active = false, value = 0, count = 0;
		const units = (cp: number, out: ByteSink) => {
			const list = cp < 0x10000 ? [cp] : [0xd7c0 + (cp >> 10), 0xdc00 + (cp & 0x3ff)];
			for (const unit of list) {
				value = value << 16 | unit;
				count += 16;
				while (count >= 6) {
					count -= 6;
					out.push(base64.charCodeAt(value >> count & 63));
				}
				value &= (1 << count) - 1;
			}
		};
		return {
			put(cp, out) {
				if (cp >= 0x110000) return false;
				if (!active) {
					if (isdirect(cp)) out.push(cp);
					else {
						out.push(0x2b);
						if (cp === 0x2b) out.push(0x2d);
						else {
							active = true;
							value = 0;
							count = 0;
							units(cp, out);
						}
					}
				} else if (isdirect(cp)) {
					// deactivate base64 encoding
					if (count > 0) out.push(base64.charCodeAt(value << 6 - count & 63));
					if (isxbase64(cp)) out.push(0x2d);
					out.push(cp);
					active = false;
				} else units(cp, out);
				return true;
			},
			flush(out) {
				if (!active) return;
				if (count > 0) out.push(base64.charCodeAt(value << 6 - count & 63));
				out.push(0x2d);
				active = false;
			},
		};
	},
};

// Generated from the host glibc 2.41 gconv modules: for every byte the code
// point (runs as start*count, undefined bytes as -count), then the byte
// sequences that the stateful CP1255, CP1258 and TCVN5712-1 decoders compose
// into one code point, then the code points whose encoding is not the first
// byte decoding to them (decompositions and extra many-to-one mappings).
// mousepad-encoding.test.mjs checks every entry against the live iconv.
const singleByteData: readonly [string, string, string, string][] = [
	['ANSI_X3.4-1968',
		'0*128 -128',
		'',
		''],
	['ISO-8859-14',
		'0*161 1e02*2 a3 10a*2 1e0a a7 1e80 a9 1e82 1e0b 1ef2 ad*2 178 1e1e*2 120*2 1e40*2 b6 1e56 '+
		'1e81 1e57 1e83 1e60 1ef3 1e84*2 1e61 c0*16 174 d1*6 1e6a d8*6 176 df*17 175 f1*6 1e6b f8*6 '+
		'177 ff',
		'',
		''],
	['ISO-8859-7',
		'0*161 2018*2 a3 20ac 20af a6*4 37a ab*3 -1 2015 b0*4 384*3 b7 388*3 bb 38c bd 38e*20 -1 '+
		'3a3*44 -1',
		'',
		''],
	['WINDOWS-1253',
		'0*128 20ac -1 201a 192 201e 2026 2020*2 -1 2030 -1 2039 -5 2018*2 201c*2 2022 2013*2 -1 '+
		'2122 -1 203a -4 a0 385*2 a3*7 -1 ab*4 2015 b0*4 384 b5*3 388*3 bb 38c bd 38e*20 -1 3a3*44 '+
		'-1',
		'',
		''],
	['ISO-8859-10',
		'0*161 104 112 122 12a 128 136 a7 13b 110 160 166 17d ad 16a 14a b0 105 113 123 12b 129 137 '+
		'b7 13c 111 161 167 17e 2015 16b 14b 100 c1*6 12e 10c c9 118 cb 116 cd*4 145 14c d3*4 168 d8 '+
		'172 da*6 101 e1*6 12f 10d e9 119 eb 117 ed*4 146 14d f3*4 169 f8 173 fa*5 138',
		'',
		''],
	['ISO-8859-3',
		'0*161 126 2d8 a3*2 -1 124 a7*2 130 15e 11e 134 ad -1 17b b0 127 b2*4 125 b7*2 131 15f 11f '+
		'135 bd -1 17c c0*3 -1 c4 10a 108 c7*9 -1 d1*4 120 d6*2 11c d9*4 16c 15c df*4 -1 e4 10b 109 '+
		'e7*9 -1 f1*4 121 f6*2 11d f9*4 16d 15d 2d9',
		'',
		''],
	['IBM850',
		'0*128 c7 fc e9 e2 e4 e0 e5 e7 ea*2 e8 ef ee ec c4*2 c9 e6 c6 f4 f6 f2 fb f9 ff d6 dc f8 a3 '+
		'd8 d7 192 e1 ed f3 fa f1 d1 aa ba bf ae ac bd bc a1 ab bb 2591*3 2502 2524 c1*2 c0 a9 2563 '+
		'2551 2557 255d a2 a5 2510 2514 2534 252c 251c 2500 253c e3 c3 255a 2554 2569 2566 2560 2550 '+
		'256c a4 f0 d0 ca*2 c8 131 cd*3 2518 250c 2588 2584 a6 cc 2580 d3 df d4 d2 f5 d5 b5 fe de '+
		'da*2 d9 fd dd af b4 ad b1 2017 be b6 a7 f7 b8 b0 a8 b7 b9 b3 b2 25a0 a0',
		'',
		''],
	['ISO-8859-1',
		'0*256',
		'',
		''],
	['ISO-8859-15',
		'0*164 20ac a5 160 a7 161 a9*11 17d b5*3 17e b9*3 152*2 178 bf*65',
		'',
		''],
	['WINDOWS-1252',
		'0*128 20ac -1 201a 192 201e 2026 2020*2 2c6 2030 160 2039 152 -1 17d -2 2018*2 201c*2 2022 '+
		'2013*2 2dc 2122 161 203a 153 -1 17e 178 a0*96',
		'',
		''],
	['ISO-8859-4',
		'0*161 104 138 156 a4 128 13b a7*2 160 112 122 166 ad 17d af*2 105 2db 157 b4 129 13c 2c7 b8 '+
		'161 113 123 167 14a 17e 14b 100 c1*6 12e 10c c9 118 cb 116 cd*2 12a 110 145 14c 136 d4*5 '+
		'172 da*3 168 16a df 101 e1*6 12f 10d e9 119 eb 117 ed*2 12b 111 146 14d 137 f4*5 173 fa*3 '+
		'169 16b 2d9',
		'',
		''],
	['ISO-8859-13',
		'0*161 201d a2*3 201e a6*2 d8 a9 156 ab*4 c6 b0*4 201c b5*3 f8 b9 157 bb*4 e6 104 12e 100 '+
		'106 c4*2 118 112 10c c9 179 116 122 136 12a 13b 160 143 145 d3 14c d5*3 172 141 15a 16a dc '+
		'17b 17d df 105 12f 101 107 e4*2 119 113 10d e9 17a 117 123 137 12b 13c 161 144 146 f3 14d '+
		'f5*3 173 142 15b 16b fc 17c 17e 2019',
		'',
		''],
	['WINDOWS-1257',
		'0*128 20ac -1 201a -1 201e 2026 2020*2 -1 2030 -1 2039 -1 a8 2c7 b8 -1 2018*2 201c*2 2022 '+
		'2013*2 -1 2122 -1 203a -1 af 2db -1 a0 -1 a2*3 -1 a6*2 d8 a9 156 ab*4 c6 b0*8 f8 b9 157 '+
		'bb*4 e6 104 12e 100 106 c4*2 118 112 10c c9 179 116 122 136 12a 13b 160 143 145 d3 14c d5*3 '+
		'172 141 15a 16a dc 17b 17d df 105 12f 101 107 e4*2 119 113 10d e9 17a 117 123 137 12b 13c '+
		'161 144 146 f3 14d f5*3 173 142 15b 16b fc 17c 17e 2d9',
		'',
		''],
	['IBM852',
		'0*128 c7 fc e9 e2 e4 16f 107 e7 142 eb 150*2 ee 179 c4 106 c9 139*2 f4 f6 13d*2 15a*2 d6 dc '+
		'164*2 141 d7 10d e1 ed f3 fa 104*2 17d*2 118*2 ac 17a 10c 15f ab bb 2591*3 2502 2524 c1*2 '+
		'11a 15e 2563 2551 2557 255d 17b*2 2510 2514 2534 252c 251c 2500 253c 102*2 255a 2554 2569 '+
		'2566 2560 2550 256c a4 111 110 10e cb 10f 147 cd*2 11b 2518 250c 2588 2584 162 16e 2580 d3 '+
		'df d4 143*2 148 160*2 154 da 155 170 fd dd 163 b4 ad 2dd 2db 2c7 2d8 a7 f7 b8 b0 a8 2d9 171 '+
		'158*2 25a0 a0',
		'',
		''],
	['ISO-8859-2',
		'0*161 104 2d8 141 a4 13d 15a a7*2 160 15e 164 179 ad 17d 17b b0 105 2db 142 b4 13e 15b 2c7 '+
		'b8 161 15f 165 17a 2dd 17e 17c 154 c1*2 102 c4 139 106 c7 10c c9 118 cb 11a cd*2 10e 110 '+
		'143 147 d3*2 150 d6*2 158 16e da 170 dc*2 162 df 155 e1*2 103 e4 13a 107 e7 10d e9 119 eb '+
		'11b ed*2 10f 111 144 148 f3*2 151 f6*2 159 16f fa 171 fc*2 163 2d9',
		'',
		''],
	['WINDOWS-1250',
		'0*128 20ac -1 201a -1 201e 2026 2020*2 -1 2030 160 2039 15a 164 17d 179 -1 2018*2 201c*2 '+
		'2022 2013*2 -1 2122 161 203a 15b 165 17e 17a a0 2c7 2d8 141 a4 104 a6*4 15e ab*4 17b b0*2 '+
		'2db 142 b4*5 105 15f bb 13d 2dd 13e 17c 154 c1*2 102 c4 139 106 c7 10c c9 118 cb 11a cd*2 '+
		'10e 110 143 147 d3*2 150 d6*2 158 16e da 170 dc*2 162 df 155 e1*2 103 e4 13a 107 e7 10d e9 '+
		'119 eb 11b ed*2 10f 111 144 148 f3*2 151 f6*2 159 16f fa 171 fc*2 163 2d9',
		'',
		''],
	['IBM855',
		'0*128 452 402 453 403 451 401 454 404 455 405 456 406 457 407 458 408 459 409 45a 40a 45b '+
		'40b 45c 40c 45e 40e 45f 40f 44e 42e 44a 42a 430 410 431 411 446 426 434 414 435 415 444 424 '+
		'433 413 ab bb 2591*3 2502 2524 445 425 438 418 2563 2551 2557 255d 439 419 2510 2514 2534 '+
		'252c 251c 2500 253c 43a 41a 255a 2554 2569 2566 2560 2550 256c a4 43b 41b 43c 41c 43d 41d '+
		'43e 41e 43f 2518 250c 2588 2584 41f 44f 2580 42f 440 420 441 421 442 422 443 423 436 416 '+
		'432 412 44c 42c 2116 ad 44b 42b 437 417 448 428 44d 42d 449 429 447 427 a7 25a0 a0',
		'',
		''],
	['ISO-8859-5',
		'0*161 401*12 ad 40e*66 2116 451*12 a7 45e*2',
		'',
		''],
	['ISO-IR-111',
		'0*161 452*2 451 454*9 ad 45e*2 2116 402*2 401 404*9 a4 40e*2 44e 430*2 446 434*2 444 433 '+
		'445 438*8 44f 440*4 436 432 44c 44b 437 448 44d 449 447 44a 42e 410*2 426 414*2 424 413 425 '+
		'418*8 42f 420*4 416 412 42c 42b 417 428 42d 429 427 42a',
		'',
		''],
	['KOI8R',
		'0*128 2500 2502 250c 2510 2514 2518 251c 2524 252c 2534 253c 2580 2584 2588 258c 2590*4 '+
		'2320 25a0 2219*2 2248 2264*2 a0 2321 b0 b2 b7 f7 2550*3 451 2553*15 401 2562*11 a9 44e '+
		'430*2 446 434*2 444 433 445 438*8 44f 440*4 436 432 44c 44b 437 448 44d 449 447 44a 42e '+
		'410*2 426 414*2 424 413 425 418*8 42f 420*4 416 412 42c 42b 417 428 42d 429 427 42a',
		'',
		''],
	['WINDOWS-1251',
		'0*128 402*2 201a 453 201e 2026 2020*2 20ac 2030 409 2039 40a 40c 40b 40f 452 2018*2 201c*2 '+
		'2022 2013*2 -1 2122 459 203a 45a 45c 45b 45f a0 40e 45e 408 a4 490 a6*2 401 a9 404 ab*4 407 '+
		'b0*2 406 456 491 b5*3 451 2116 454 bb 458 405 455 457 410*64',
		'',
		''],
	['CP866',
		'0*128 410*48 2591*3 2502 2524 2561*2 2556 2555 2563 2551 2557 255d 255c 255b 2510 2514 2534 '+
		'252c 251c 2500 253c 255e*2 255a 2554 2569 2566 2560 2550 256c 2567*2 2564*2 2559 2558 '+
		'2552*2 256b 256a 2518 250c 2588 2584 258c 2590 2580 440*16 401 451 404 454 407 457 40e 45e '+
		'b0 2219 b7 221a 2116 a4 25a0 a0',
		'',
		''],
	['KOI8U',
		'0*128 2500 2502 250c 2510 2514 2518 251c 2524 252c 2534 253c 2580 2584 2588 258c 2590*4 '+
		'2320 25a0 2219*2 2248 2264*2 a0 2321 b0 b2 b7 f7 2550*3 451 454 2554 456*2 2557*5 491 '+
		'255d*5 401 404 2563 406*2 2566*5 490 256c a9 44e 430*2 446 434*2 444 433 445 438*8 44f '+
		'440*4 436 432 44c 44b 437 448 44d 449 447 44a 42e 410*2 426 414*2 424 413 425 418*8 42f '+
		'420*4 416 412 42c 42b 417 428 42d 429 427 42a',
		'',
		''],
	['ISO-8859-16',
		'0*161 104*2 141 20ac 201e 160 a7 161 a9 218 ab 179 ad 17a*2 b0*2 10c 142 17d 201d b6*2 17e '+
		'10d 219 bb 152*2 178 17c c0*3 102 c4 106 c6*10 110 143 d2*3 150 d6 15a 170 d9*4 118 21a '+
		'df*4 103 e4 107 e6*10 111 144 f2*3 151 f6 15b 171 f9*4 119 21b ff',
		'',
		''],
	['IBM864',
		'0*37 66a 26*90 b0 b7 2219*2 2592 2500 2502 253c 2524 252c 251c 2534 2510 250c 2514 2518 3b2 '+
		'221e 3c6 b1 bd bc 2248 ab bb fef7*2 -2 fefb*2 -1 a0 ad fe82 a3*2 fe84 -2 fe8e*2 fe95 fe99 '+
		'60c fe9d fea1 fea5 660*10 fed1 61b feb1 feb5 feb9 61f a2 fe80*2 fe83 fe85 feca fe8b fe8d '+
		'fe91 fe93 fe97 fe9b fe9f fea3 fea7 fea9 feab fead feaf feb3 feb7 febb febf fec1 fec5 fecb '+
		'fecf a6 ac f7 d7 fec9 640 fed3 fed7 fedb fedf fee3 fee7 feeb feed feef fef3 febd fecc fece '+
		'fecd fee1 fe7d 651 fee5 fee9 feec fef0 fef2 fed0 fed5 fef5*2 fedd fed9 fef1 25a0 -1',
		'',
		''],
	['ISO-8859-6',
		'0*161 -3 a4 -7 60c ad -13 61b -3 61f -1 621*26 -5 640*19 -13',
		'',
		''],
	['WINDOWS-1256',
		'0*128 20ac 67e 201a 192 201e 2026 2020*2 2c6 2030 679 2039 152 686 698 688 6af 2018*2 '+
		'201c*2 2022 2013*2 6a9 2122 691 203a 153 200c*2 6ba a0 60c a2*8 6be ab*15 61b bb*4 61f 6c1 '+
		'621*22 d7 637*4 640*4 e0 644 e2 645*4 e7*5 649*2 ee*2 64b*4 f4 64f*2 f7 651 f9 652 fb*2 '+
		'200e*2 6d2',
		'',
		''],
	['IBM862',
		'0*128 5d0*27 a2*2 a5 20a7 192 e1 ed f3 fa f1 d1 aa ba bf 2310 ac bd bc a1 ab bb 2591*3 2502 '+
		'2524 2561*2 2556 2555 2563 2551 2557 255d 255c 255b 2510 2514 2534 252c 251c 2500 253c '+
		'255e*2 255a 2554 2569 2566 2560 2550 256c 2567*2 2564*2 2559 2558 2552*2 256b 256a 2518 '+
		'250c 2588 2584 258c 2590 2580 3b1 df 393 3c0 3a3 3c3 b5 3c4 3a6 398 3a9 3b4 221e 3c6 3b5 '+
		'2229 2261 b1 2265 2264 2320*2 f7 2248 b0 2219 b7 221a 207f b2 25a0 a0',
		'',
		''],
	['WINDOWS-1255',
		'0*128 20ac -1 201a 192 201e 2026 2020*2 2c6 2030 -1 2039 -5 2018*2 201c*2 2022 2013*2 2dc '+
		'2122 -1 203a -4 a0*4 20aa a5*5 d7 ab*15 f7 bb*5 5b0*10 -1 5bb*9 5f0*5 -7 5d0*27 -2 200e*2 '+
		'-1',
		'd6c7=fb1f e0c7=fb2e e0c8=fb2f e0cc=fb30 e1cc=fb31 e1cf=fb4c e2cc=fb32 e3cc=fb33 e4cc=fb34 '+
		'e5c9=fb4b e5cc=fb35 e6cc=fb36 e8cc=fb38 e9c4=fb1d e9cc=fb39 eacc=fb3a ebcc=fb3b ebcf=fb4d '+
		'eccc=fb3c eecc=fb3e f0cc=fb40 f1cc=fb41 f3cc=fb43 f4cc=fb44 f4cf=fb4e f6cc=fb46 f7cc=fb47 '+
		'f8cc=fb48 f9cc=fb49 f9ccd1=fb2c f9ccd2=fb2d f9d1=fb2a f9d1cc=fb2c f9d2=fb2b f9d2cc=fb2d '+
		'facc=fb4a',
		'fb1d=e9c4 fb1f=d6c7 fb2a=f9d1 fb2b=f9d2 fb2c=f9ccd1 fb2d=f9ccd2 fb2e=e0c7 fb2f=e0c8 '+
		'fb30=e0cc fb31=e1cc fb32=e2cc fb33=e3cc fb34=e4cc fb35=e5cc fb36=e6cc fb38=e8cc fb39=e9cc '+
		'fb3a=eacc fb3b=ebcc fb3c=eccc fb3e=eecc fb40=f0cc fb41=f1cc fb43=f3cc fb44=f4cc fb46=f6cc '+
		'fb47=f7cc fb48=f8cc fb49=f9cc fb4a=facc fb4b=e5c9 fb4c=e1cf fb4d=ebcf fb4e=f4cf'],
	['ISO-8859-8',
		'0*161 -1 a2*8 d7 ab*15 f7 bb*4 -32 2017 5d0*27 -2 200e*2 -1',
		'',
		''],
	['ARMSCII-8',
		'0*161 -1 587 589 29 28 bb ab 2014 2e 55d 2c*2 58a 2026 55c 55b 55e 531 561 532 562 533 563 '+
		'534 564 535 565 536 566 537 567 538 568 539 569 53a 56a 53b 56b 53c 56c 53d 56d 53e 56e 53f '+
		'56f 540 570 541 571 542 572 543 573 544 574 545 575 546 576 547 577 548 578 549 579 54a 57a '+
		'54b 57b 54c 57c 54d 57d 54e 57e 54f 57f 550 580 551 581 552 582 553 583 554 584 555 585 556 '+
		'586 55a -1',
		'',
		''],
	['GEORGIAN-ACADEMY',
		'0*130 201a 192 201e 2026 2020*2 2c6 2030 160 2039 152 8d*4 2018*2 201c*2 2022 2013*2 2dc '+
		'2122 161 203a 153 9d*2 178 a0*32 10d0*39 e7*25',
		'',
		''],
	['TIS-620',
		'0*128 -33 e01*58 -4 e3f*29 -4',
		'',
		''],
	['IBM857',
		'0*128 c7 fc e9 e2 e4 e0 e5 e7 ea*2 e8 ef ee 131 c4*2 c9 e6 c6 f4 f6 f2 fb f9 130 d6 dc f8 '+
		'a3 d8 15e*2 e1 ed f3 fa f1 d1 11e*2 bf ae ac bd bc a1 ab bb 2591*3 2502 2524 c1*2 c0 a9 '+
		'2563 2551 2557 255d a2 a5 2510 2514 2534 252c 251c 2500 253c e3 c3 255a 2554 2569 2566 2560 '+
		'2550 256c a4 ba aa ca*2 c8 -1 cd*3 2518 250c 2588 2584 a6 cc 2580 d3 df d4 d2 f5 d5 b5 -1 '+
		'd7 da*2 d9 ec ff af b4 ad b1 -1 be b6 a7 f7 b8 b0 a8 b7 b9 b3 b2 25a0 a0',
		'',
		''],
	['WINDOWS-1254',
		'0*128 20ac -1 201a 192 201e 2026 2020*2 2c6 2030 160 2039 152 -4 2018*2 201c*2 2022 2013*2 '+
		'2dc 2122 161 203a 153 -2 178 a0*48 11e d1*12 130 15e df*17 11f f1*12 131 15f ff',
		'',
		''],
	['ISO-8859-9',
		'0*208 11e d1*12 130 15e df*17 11f f1*12 131 15f ff',
		'',
		''],
	['TCVN',
		'0 da 1ee4 3 1eea 1eec 1eee 7*10 1ee8 1ef0 1ef2 1ef6 1ef8 dd 1ef4 18*104 c0 1ea2 c3 c1 1ea0 '+
		'1eb6 1eac c8 1eba 1ebc c9 1eb8 1ec6 cc 1ec8 128 cd 1eca d2 1ece d5 d3 1ecc 1ed8 1edc 1ede '+
		'1ee0 1eda 1ee2 d9 1ee6 168 a0 102 c2 ca d4 1a0 1af 110 103 e2 ea f4 1a1 1b0 111 1eb0 300 '+
		'309 303 301 323 e0 1ea3 e3 e1 1ea1 1eb2 1eb1 1eb3 1eb5 1eaf 1eb4 1eae 1ea6 1ea8 1eaa 1ea4 '+
		'1ec0 1eb7 1ea7 1ea9 1eab 1ea5 1ead e8 1ec2 1ebb 1ebd e9 1eb9 1ec1 1ec3 1ec5 1ebf 1ec7 ec '+
		'1ec9 1ec4 1ebe 1ed2 129 ed 1ecb f2 1ed4 1ecf f5 f3 1ecd 1ed3 1ed5 1ed7 1ed1 1ed9 1edd 1edf '+
		'1ee1 1edb 1ee3 f9 1ed6 1ee7 169 fa 1ee5 1eeb 1eed 1eef 1ee9 1ef1 1ef3 1ef7 1ef9 fd 1ef5 '+
		'1ed0',
		'01b2=1e78 41b0=c0 41b1=1ea2 41b2=c3 41b3=c1 41b4=1ea0 42b4=1e04 43b3=106 44b4=1e0c 45b0=c8 '+
		'45b1=1eba 45b2=1ebc 45b3=c9 45b4=1eb8 47b3=1f4 48b4=1e24 49b0=cc 49b1=1ec8 49b2=128 49b3=cd '+
		'49b4=1eca 4bb3=1e30 4bb4=1e32 4cb3=139 4cb4=1e36 4db3=1e3e 4db4=1e42 4eb0=1f8 4eb2=d1 '+
		'4eb3=143 4eb4=1e46 4fb0=d2 4fb1=1ece 4fb2=d5 4fb3=d3 4fb4=1ecc 50b3=1e54 52b3=154 52b4=1e5a '+
		'53b3=15a 53b4=1e62 54b4=1e6c 55b0=d9 55b1=1ee6 55b2=168 55b3=da 55b4=1ee4 56b2=1e7c '+
		'56b4=1e7e 57b0=1e80 57b3=1e82 57b4=1e88 59b0=1ef2 59b1=1ef6 59b2=1ef8 59b3=dd 59b4=1ef4 '+
		'5ab3=179 5ab4=1e92 61b0=e0 61b1=1ea3 61b2=e3 61b3=e1 61b4=1ea1 62b4=1e05 63b3=107 64b4=1e0d '+
		'65b0=e8 65b1=1ebb 65b2=1ebd 65b3=e9 65b4=1eb9 67b3=1f5 68b4=1e25 69b0=ec 69b1=1ec9 69b2=129 '+
		'69b3=ed 69b4=1ecb 6bb3=1e31 6bb4=1e33 6cb3=13a 6cb4=1e37 6db3=1e3f 6db4=1e43 6eb0=1f9 '+
		'6eb2=f1 6eb3=144 6eb4=1e47 6fb0=f2 6fb1=1ecf 6fb2=f5 6fb3=f3 6fb4=1ecd 70b3=1e55 72b3=155 '+
		'72b4=1e5b 73b3=15b 73b4=1e63 74b4=1e6d 75b0=f9 75b1=1ee7 75b2=169 75b3=fa 75b4=1ee5 '+
		'76b2=1e7d 76b4=1e7f 77b0=1e81 77b3=1e83 77b4=1e89 79b0=1ef3 79b1=1ef7 79b2=1ef9 79b3=fd '+
		'79b4=1ef5 7ab3=17a 7ab4=1e93 94b3=1e4c 95b2=1e4c 9fb3=1e78 a1b0=1eb0 a1b1=1eb2 a1b2=1eb4 '+
		'a1b3=1eae a1b4=1eb6 a2b0=1ea6 a2b1=1ea8 a2b2=1eaa a2b3=1ea4 a2b4=1eac a3b0=1ec0 a3b1=1ec2 '+
		'a3b2=1ec4 a3b3=1ebe a3b4=1ec6 a4b0=1ed2 a4b1=1ed4 a4b2=1ed6 a4b3=1ed0 a4b4=1ed8 a5b0=1edc '+
		'a5b1=1ede a5b2=1ee0 a5b3=1eda a5b4=1ee2 a6b0=1eea a6b1=1eec a6b2=1eee a6b3=1ee8 a6b4=1ef0 '+
		'a8b0=1eb1 a8b1=1eb3 a8b2=1eb5 a8b3=1eaf a8b4=1eb7 a9b0=1ea7 a9b1=1ea9 a9b2=1eab a9b3=1ea5 '+
		'a9b4=1ead aab0=1ec1 aab1=1ec3 aab2=1ec5 aab3=1ebf aab4=1ec7 abb0=1ed3 abb1=1ed5 abb2=1ed7 '+
		'abb3=1ed1 abb4=1ed9 acb0=1edd acb1=1edf acb2=1ee1 acb3=1edb acb4=1ee3 adb0=1eeb adb1=1eed '+
		'adb2=1eef adb3=1ee9 adb4=1ef1 e2b3=1e4d e3b2=1e4d f2b3=1e79 f3b2=1e79',
		'd1=4eb2 f1=6eb2 106=43b3 107=63b3 139=4cb3 13a=6cb3 143=4eb3 144=6eb3 154=52b3 155=72b3 '+
		'15a=53b3 15b=73b3 179=5ab3 17a=7ab3 1f4=47b3 1f5=67b3 1f8=4eb0 1f9=6eb0 1e04=42b4 1e05=62b4 '+
		'1e0c=44b4 1e0d=64b4 1e24=48b4 1e25=68b4 1e30=4bb3 1e31=6bb3 1e32=4bb4 1e33=6bb4 1e36=4cb4 '+
		'1e37=6cb4 1e3e=4db3 1e3f=6db3 1e42=4db4 1e43=6db4 1e46=4eb4 1e47=6eb4 1e54=50b3 1e55=70b3 '+
		'1e5a=52b4 1e5b=72b4 1e62=53b4 1e63=73b4 1e6c=54b4 1e6d=74b4 1e7c=56b2 1e7d=76b2 1e7e=56b4 '+
		'1e7f=76b4 1e80=57b0 1e81=77b0 1e82=57b3 1e83=77b3 1e88=57b4 1e89=77b4 1e92=5ab4 1e93=7ab4'],
	['VISCII',
		'0*2 1eb2 3*2 1eb4 1eaa 7*13 1ef6 15*4 1ef8 1a*4 1ef4 1f*97 1ea0 1eae 1eb0 1eb6 1ea4 1ea6 '+
		'1ea8 1eac 1ebc 1eb8 1ebe 1ec0 1ec2 1ec4 1ec6 1ed0 1ed2 1ed4 1ed6 1ed8 1ee2 1eda 1edc 1ede '+
		'1eca 1ece 1ecc 1ec8 1ee6 168 1ee4 1ef2 d5 1eaf 1eb1 1eb7 1ea5 1ea7 1ea9 1ead 1ebd 1eb9 1ebf '+
		'1ec1 1ec3 1ec5 1ec7 1ed1 1ed3 1ed5 1ed7 1ee0 1a0 1ed9 1edd 1edf 1ecb 1ef0 1ee8 1eea 1eec '+
		'1a1 1edb 1af c0*4 1ea2 102 1eb3 1eb5 c8*3 1eba cc*2 128 1ef3 110 1ee9 d2*3 1ea1 1ef7 1eeb '+
		'1eed d9*2 1ef9 1ef5 dd 1ee1 1b0 e0*4 1ea3 103 1eef 1eab e8*3 1ebb ec*2 129 1ec9 111 1ef1 '+
		'f2*4 1ecf 1ecd 1ee5 f9*2 169 1ee7 fd 1ee3 1eee',
		'',
		''],
	['WINDOWS-1258',
		'0*128 20ac -1 201a 192 201e 2026 2020*2 2c6 2030 -1 2039 152 -4 2018*2 201c*2 2022 2013*2 '+
		'2dc 2122 -1 203a 153 -2 178 a0*35 102 c4*8 300 cd*3 110 d1 309 d3*2 1a0 d6*7 1af 303 df*4 '+
		'103 e4*8 301 ed*3 111 f1 323 f3*2 1a1 f6*7 1b0 20ab ff',
		'41cc=c0 41d2=1ea2 41de=c3 41ec=c1 41f2=1ea0 42f2=1e04 43ec=106 44f2=1e0c 45cc=c8 45d2=1eba '+
		'45de=1ebc 45ec=c9 45f2=1eb8 47ec=1f4 48f2=1e24 49cc=cc 49d2=1ec8 49de=128 49ec=cd 49f2=1eca '+
		'4bec=1e30 4bf2=1e32 4cec=139 4cf2=1e36 4dec=1e3e 4df2=1e42 4ecc=1f8 4ede=d1 4eec=143 '+
		'4ef2=1e46 4fcc=d2 4fd2=1ece 4fde=d5 4fec=d3 4ff2=1ecc 50ec=1e54 52ec=154 52f2=1e5a 53ec=15a '+
		'53f2=1e62 54f2=1e6c 55cc=d9 55d2=1ee6 55de=168 55ec=da 55f2=1ee4 56de=1e7c 56f2=1e7e '+
		'57cc=1e80 57ec=1e82 57f2=1e88 59cc=1ef2 59d2=1ef6 59de=1ef8 59ec=dd 59f2=1ef4 5aec=179 '+
		'5af2=1e92 61cc=e0 61d2=1ea3 61de=e3 61ec=e1 61f2=1ea1 62f2=1e05 63ec=107 64f2=1e0d 65cc=e8 '+
		'65d2=1ebb 65de=1ebd 65ec=e9 65f2=1eb9 67ec=1f5 68f2=1e25 69cc=ec 69d2=1ec9 69de=129 69ec=ed '+
		'69f2=1ecb 6bec=1e31 6bf2=1e33 6cec=13a 6cf2=1e37 6dec=1e3f 6df2=1e43 6ecc=1f9 6ede=f1 '+
		'6eec=144 6ef2=1e47 6fcc=f2 6fd2=1ecf 6fde=f5 6fec=f3 6ff2=1ecd 70ec=1e55 72ec=155 72f2=1e5b '+
		'73ec=15b 73f2=1e63 74f2=1e6d 75cc=f9 75d2=1ee7 75de=169 75ec=fa 75f2=1ee5 76de=1e7d '+
		'76f2=1e7f 77cc=1e81 77ec=1e83 77f2=1e89 79cc=1ef3 79d2=1ef7 79de=1ef9 79ec=fd 79f2=1ef5 '+
		'7aec=17a 7af2=1e93 a8cc=1fed a8ec=385 c2cc=1ea6 c2d2=1ea8 c2de=1eaa c2ec=1ea4 c2f2=1eac '+
		'c3cc=1eb0 c3d2=1eb2 c3de=1eb4 c3ec=1eae c3f2=1eb6 c5ec=1fa c6ec=1fc c7ec=1e08 cacc=1ec0 '+
		'cad2=1ec2 cade=1ec4 caec=1ebe caf2=1ec6 cfec=1e2e d3de=1e4c d4cc=1ed2 d4d2=1ed4 d4de=1ed6 '+
		'd4ec=1ed0 d4f2=1ed8 d5cc=1edc d5d2=1ede d5de=1ee0 d5ec=1eda d5f2=1ee2 d6de=1e4e d8ec=1fe '+
		'dade=1e78 dccc=1db dcec=1d7 ddcc=1eea ddd2=1eec ddde=1eee ddec=1ee8 ddf2=1ef0 e2cc=1ea7 '+
		'e2d2=1ea9 e2de=1eab e2ec=1ea5 e2f2=1ead e3cc=1eb1 e3d2=1eb3 e3de=1eb5 e3ec=1eaf e3f2=1eb7 '+
		'e5ec=1fb e6ec=1fd e7ec=1e09 eacc=1ec1 ead2=1ec3 eade=1ec5 eaec=1ebf eaf2=1ec7 efec=1e2f '+
		'f3de=1e4d f4cc=1ed3 f4d2=1ed5 f4de=1ed7 f4ec=1ed1 f4f2=1ed9 f5cc=1edd f5d2=1edf f5de=1ee1 '+
		'f5ec=1edb f5f2=1ee3 f6de=1e4f f8ec=1ff fade=1e79 fccc=1dc fcec=1d8 fdcc=1eeb fdd2=1eed '+
		'fdde=1eef fdec=1ee9 fdf2=1ef1',
		'c3=41de cc=49cc d2=4fcc d5=4fde dd=59ec e3=61de ec=69cc f2=6fcc f5=6fde fd=79ec 106=43ec '+
		'107=63ec 128=49de 129=69de 139=4cec 13a=6cec 143=4eec 144=6eec 154=52ec 155=72ec 15a=53ec '+
		'15b=73ec 168=55de 169=75de 179=5aec 17a=7aec 1d7=dcec 1d8=fcec 1db=dccc 1dc=fccc 1f4=47ec '+
		'1f5=67ec 1f8=4ecc 1f9=6ecc 1fa=c5ec 1fb=e5ec 1fc=c6ec 1fd=e6ec 1fe=d8ec 1ff=f8ec 340=cc '+
		'341=ec 385=a8ec 1e04=42f2 1e05=62f2 1e08=c7ec 1e09=e7ec 1e0c=44f2 1e0d=64f2 1e24=48f2 '+
		'1e25=68f2 1e2e=cfec 1e2f=efec 1e30=4bec 1e31=6bec 1e32=4bf2 1e33=6bf2 1e36=4cf2 1e37=6cf2 '+
		'1e3e=4dec 1e3f=6dec 1e42=4df2 1e43=6df2 1e46=4ef2 1e47=6ef2 1e4c=d3de 1e4d=f3de 1e4e=d6de '+
		'1e4f=f6de 1e54=50ec 1e55=70ec 1e5a=52f2 1e5b=72f2 1e62=53f2 1e63=73f2 1e6c=54f2 1e6d=74f2 '+
		'1e78=dade 1e79=fade 1e7c=56de 1e7d=76de 1e7e=56f2 1e7f=76f2 1e80=57cc 1e81=77cc 1e82=57ec '+
		'1e83=77ec 1e88=57f2 1e89=77f2 1e92=5af2 1e93=7af2 1ea0=41f2 1ea1=61f2 1ea2=41d2 1ea3=61d2 '+
		'1ea4=c2ec 1ea5=e2ec 1ea6=c2cc 1ea7=e2cc 1ea8=c2d2 1ea9=e2d2 1eaa=c2de 1eab=e2de 1eac=c2f2 '+
		'1ead=e2f2 1eae=c3ec 1eaf=e3ec 1eb0=c3cc 1eb1=e3cc 1eb2=c3d2 1eb3=e3d2 1eb4=c3de 1eb5=e3de '+
		'1eb6=c3f2 1eb7=e3f2 1eb8=45f2 1eb9=65f2 1eba=45d2 1ebb=65d2 1ebc=45de 1ebd=65de 1ebe=caec '+
		'1ebf=eaec 1ec0=cacc 1ec1=eacc 1ec2=cad2 1ec3=ead2 1ec4=cade 1ec5=eade 1ec6=caf2 1ec7=eaf2 '+
		'1ec8=49d2 1ec9=69d2 1eca=49f2 1ecb=69f2 1ecc=4ff2 1ecd=6ff2 1ece=4fd2 1ecf=6fd2 1ed0=d4ec '+
		'1ed1=f4ec 1ed2=d4cc 1ed3=f4cc 1ed4=d4d2 1ed5=f4d2 1ed6=d4de 1ed7=f4de 1ed8=d4f2 1ed9=f4f2 '+
		'1eda=d5ec 1edb=f5ec 1edc=d5cc 1edd=f5cc 1ede=d5d2 1edf=f5d2 1ee0=d5de 1ee1=f5de 1ee2=d5f2 '+
		'1ee3=f5f2 1ee4=55f2 1ee5=75f2 1ee6=55d2 1ee7=75d2 1ee8=ddec 1ee9=fdec 1eea=ddcc 1eeb=fdcc '+
		'1eec=ddd2 1eed=fdd2 1eee=ddde 1eef=fdde 1ef0=ddf2 1ef1=fdf2 1ef2=59cc 1ef3=79cc 1ef4=59f2 '+
		'1ef5=79f2 1ef6=59d2 1ef7=79d2 1ef8=59de 1ef9=79de 1fed=a8cc 1fee=a8ec'],
];

// growable output, a number[] would cost eight bytes per byte on big files
class ByteBuffer {
	data = new Uint8Array(4096);
	length = 0;
	push(...bytes: number[]): void {
		if (this.length + bytes.length > this.data.length) {
			const next = new Uint8Array(Math.max(this.data.length * 2, this.length + bytes.length));
			next.set(this.data.subarray(0, this.length));
			this.data = next;
		}
		for (const b of bytes) this.data[this.length++] = b;
	}
	take(): Uint8Array {
		return this.data.slice(0, this.length);
	}
}

function singleByteCodec(decodeRuns: string, composeList: string, encodeList: string): Codec {
	const table = new Int32Array(256).fill(-1);
	let at = 0;
	for (const token of decodeRuns.split(' ')) {
		if (token.startsWith('-')) {
			at += Number(token.slice(1));
			continue;
		}
		const [start, n = '1'] = token.split('*');
		for (let k = 0; k < Number(n); k++) table[at++] = parseInt(start, 16) + k;
	}
	if (at !== 256) throw Error('mousepad-encoding: bad single-byte table');

	// byte sequences of two or three bytes that decode to one code point
	const compose = new Map<string, number>();
	for (const entry of composeList ? composeList.split(' ') : []) {
		const [seq, cp] = entry.split('=');
		compose.set(seq, parseInt(cp, 16));
	}

	// first byte decoding to a code point wins, then the generated exceptions
	const encode = new Map<number, number[]>();
	for (let b = 0; b < 256; b++)
		if (table[b] >= 0 && !encode.has(table[b])) encode.set(table[b], [b]);
	for (const entry of encodeList ? encodeList.split(' ') : []) {
		const [cp, hex] = entry.split('=');
		encode.set(parseInt(cp, 16), hex.match(/../g)!.map((h) => parseInt(h, 16)));
	}

	const hex = (b: number) => (b < 16 ? '0' : '') + b.toString(16);
	return {
		decode(bytes) {
			const cps: number[] = [];
			let i = 0;
			while (i < bytes.length) {
				if (table[bytes[i]] < 0) return { cps, end: i, status: 'ilseq' };
				// the composing decoders buffer a base character and merge the
				// following combining mark into it, longest sequence first
				if (compose.size && i + 1 < bytes.length) {
					const two = hex(bytes[i]) + hex(bytes[i + 1]);
					const three = i + 2 < bytes.length ? compose.get(two + hex(bytes[i + 2])) : undefined;
					if (three !== undefined) {
						cps.push(three);
						i += 3;
						continue;
					}
					const pair = compose.get(two);
					if (pair !== undefined) {
						cps.push(pair);
						i += 2;
						continue;
					}
				}
				cps.push(table[bytes[i]]);
				i++;
			}
			return { cps, end: i, status: 'ok' };
		},
		encoder: () => ({
			put(cp, out) {
				const bytes = encode.get(cp);
				if (bytes) out.push(...bytes);
				else if (!isTag(cp)) return false;
				return true;
			},
			flush() {},
		}),
	};
}

const codecs = new Map<string, Codec>([
	['UTF-8', utf8Codec],
	['UTF-7', utf7Codec],
	['UTF-16LE', unitCodec(2, true, false)],
	['UTF-16BE', unitCodec(2, false, false)],
	['UCS-2LE', unitCodec(2, true, true)],
	['UCS-2BE', unitCodec(2, false, true)],
	['UTF-32LE', unitCodec(4, true, false)],
	['UTF-32BE', unitCodec(4, false, false)],
]);
for (const [name, decodeRuns, composeList, encodeList] of singleByteData) {
	// parsed on first use: most sessions never leave UTF-8
	let codec: Codec | undefined;
	const get = () => (codec ??= singleByteCodec(decodeRuns, composeList, encodeList));
	codecs.set(name, { decode: (bytes) => get().decode(bytes), encoder: () => get().encoder() });
}

// Charsets of encoding_infos that g_convert cannot open here. glibc 2.41 has
// no ISO-8859-8-I or HZ module at all; the CJK and ISO-2022 ones exist in
// glibc but need large tables this file does not carry, so they fail the same
// way rather than convert approximately through TextDecoder.
export const MOUSEPAD_UNSUPPORTED_CHARSETS: readonly string[] = [
	'ISO-8859-8-I', 'HZ',
	'GB18030', 'GB2312', 'GBK', 'BIG5', 'BIG5-HKSCS', 'EUC-TW', 'EUC-JP', 'ISO-2022-JP', 'SHIFT_JIS', 'EUC-KR', 'ISO-2022-KR', 'JOHAB', 'UHC',
];

// iconv_open upper-cases the names it looks up
function lookupCodec(charset: string): Codec | undefined {
	return codecs.get(g_ascii_strup(charset));
}

// true when g_convert can open a converter between the two charsets
export function g_convert_supported(to_codeset: string, from_codeset: string): boolean {
	return lookupCodec(to_codeset) !== undefined && lookupCodec(from_codeset) !== undefined;
}

export function g_convert(str: Uint8Array, len: number, to_codeset: string, from_codeset: string, bytes_read: { value: number } | null, bytes_written: { value: number } | null, error: GErrorRef | null): Uint8Array | null {
	if (len < 0) {
		const nul = str.indexOf(0);
		len = nul < 0 ? str.length : nul;
	}

	// open_converter: glibc 2.41 answers iconv_open with EINVAL for every
	// missing module except ISO-8859-8-I as a source, where it sets another
	// errno and GLib reports the generic failure
	const from = lookupCodec(from_codeset), to = lookupCodec(to_codeset);
	if (from === undefined || to === undefined) {
		if (bytes_read) bytes_read.value = 0;
		if (bytes_written) bytes_written.value = 0;
		if (from === undefined && g_ascii_strup(from_codeset) === 'ISO-8859-8-I' && to !== undefined)
			g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_FAILED,
				'Could not open converter from \u201c' + from_codeset + '\u201d to \u201c' + to_codeset + '\u201d');
		else
			g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_NO_CONVERSION,
				'Conversion from character set \u201c' + from_codeset + '\u201d to \u201c' + to_codeset + '\u201d is not supported');
		return null;
	}

	// g_convert_with_iconv: both gconv steps, the first error wins
	const decoded = from.decode(str.subarray(0, len));
	const encoder = to.encoder();
	const out = new ByteBuffer();
	let have_error = false;
	for (const cp of decoded.cps)
		if (!encoder.put(cp, out)) {
			have_error = true;
			break;
		}
	if (have_error || decoded.status === 'ilseq') {
		g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE, 'Invalid byte sequence in conversion input');
		have_error = true;
	} else
		encoder.flush(out);

	if (bytes_read)
		bytes_read.value = decoded.end;
	else if (decoded.end !== len && !have_error) {
		g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_PARTIAL_INPUT, 'Partial character sequence at end of input');
		have_error = true;
	}

	if (bytes_written) bytes_written.value = out.length;

	if (have_error) return null;
	return out.take();
}
