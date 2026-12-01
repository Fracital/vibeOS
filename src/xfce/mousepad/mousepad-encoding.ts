// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-encoding.c and mousepad-encoding.h.
// SPDX-License-Identifier: GPL-2.0-or-later
// The encoding table and its lookups in upstream order, then GLib g_convert
// (glib/gconvert.c over the musl iconv of mousepad-iconv.ts) because
// Mousepad converts every non-UTF-8 file through it and the browser has no
// iconv. Labels stay untranslated: the worker runs under C.UTF-8.
import {E2BIG,EILSEQ,EINVAL,iconv,iconv_close,iconv_errno,iconv_open,type IconvT} from './mousepad-iconv';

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

// GLib glib/gconvert.c (2.86.0, e33be08bda99f453e497064e9e021d6306bbeb7d):
// open_converter, g_convert_with_iconv, g_convert and close_converter over
// the libc iconv of the wasm build, musl in the Emscripten sysroot
// (mousepad-iconv.ts). GLib there finds no charset.alias, so g_iconv_open
// is iconv_open alone. musl opens fewer charsets than glibc: of the
// encoding table, ANSI_X3.4-1968, IBM850, IBM852, IBM855, IBM857, IBM862,
// IBM864, ISO-IR-111, ISO-8859-8-I, ARMSCII-8, GEORGIAN-ACADEMY, TCVN,
// VISCII, UTF-7, HZ, EUC-TW, ISO-2022-KR, JOHAB and UHC do not convert at
// all, and GB18030, GB2312, GBK, BIG5, BIG5-HKSCS and EUC-KR only convert
// to UTF-8, never from it. musl writes '*' for a character the target
// cannot hold and counts it, which GLib reports as an unrepresentable
// character.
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

const NUL_TERMINATOR_LENGTH = 4;

// open_converter and g_iconv_open (try_conversion without aliases)
function open_converter(to_codeset: string, from_codeset: string, error: GErrorRef | null): IconvT {
	const cd = iconv_open(to_codeset, from_codeset);

	if (cd === -1) {
		// Something went wrong.
		if (error) {
			if (iconv_errno() === EINVAL)
				g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_NO_CONVERSION,
					'Conversion from character set \u201c' + from_codeset + '\u201d to \u201c' + to_codeset + '\u201d is not supported');
			else
				g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_FAILED,
					'Could not open converter from \u201c' + from_codeset + '\u201d to \u201c' + to_codeset + '\u201d');
		}
	}

	return cd;
}

function close_converter(cd: IconvT): number {
	if (cd === -1)
		return 0;

	return iconv_close(cd);
}

// true when g_convert can open a converter between the two charsets
export function g_convert_supported(to_codeset: string, from_codeset: string): boolean {
	return iconv_open(to_codeset, from_codeset) !== -1;
}

export function g_convert_with_iconv(str: Uint8Array, len: number, converter: IconvT, bytes_read: { value: number } | null, bytes_written: { value: number } | null, error: GErrorRef | null): Uint8Array | null {
	let err: number;
	let have_error = false;
	let done = false;
	let reset = false;

	if (len < 0) {
		const nul = str.indexOf(0);
		len = nul < 0 ? str.length : nul;
	}

	const p = { buf: str.subarray(0, len), pos: 0 };
	const inbytes_remaining = { value: len };
	let outbuf_size = len + NUL_TERMINATOR_LENGTH;

	const outbytes_remaining = { value: outbuf_size - NUL_TERMINATOR_LENGTH };
	const outp = { buf: new Uint8Array(outbuf_size), pos: 0 };

	while (!done && !have_error) {
		if (reset)
			err = iconv(converter, null, inbytes_remaining, outp, outbytes_remaining);
		else
			err = iconv(converter, p, inbytes_remaining, outp, outbytes_remaining);

		if (err === -1) {
			switch (iconv_errno()) {
				case EINVAL:
					// Incomplete text, do not report an error
					done = true;
					break;
				case E2BIG: {
					const used = outp.pos;

					outbuf_size *= 2;
					const dest = new Uint8Array(outbuf_size);
					dest.set(outp.buf.subarray(0, used));
					outp.buf = dest;

					outbytes_remaining.value = outbuf_size - used - NUL_TERMINATOR_LENGTH;
					break;
				}
				case EILSEQ:
					g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE,
						'Invalid byte sequence in conversion input');
					have_error = true;
					break;
				default:
					g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_FAILED,
						'Error during conversion: errno ' + iconv_errno());
					have_error = true;
					break;
			}
		} else if (err > 0) {
			// @err gives the number of replacement characters used.
			g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE,
				'Unrepresentable character in conversion input');
			have_error = true;
		} else {
			if (!reset) {
				// call g_iconv with NULL inbuf to cleanup shift state
				reset = true;
				inbytes_remaining.value = 0;
			} else
				done = true;
		}
	}

	if (bytes_read)
		bytes_read.value = p.pos;
	else {
		if (p.pos !== len) {
			if (!have_error) {
				g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_PARTIAL_INPUT,
					'Partial character sequence at end of input');
				have_error = true;
			}
		}
	}

	if (bytes_written)
		bytes_written.value = outp.pos; // Doesn't include '\0'

	if (have_error)
		return null;
	return outp.buf.slice(0, outp.pos);
}

// a null codeset is g_return_val_if_fail: NULL, no GError
export function g_convert(str: Uint8Array, len: number, to_codeset: string | null, from_codeset: string | null, bytes_read: { value: number } | null, bytes_written: { value: number } | null, error: GErrorRef | null): Uint8Array | null {
	if (to_codeset == null || from_codeset == null) {
		console.error('GLib-CRITICAL **: g_convert: assertion \'' + (to_codeset == null ? 'to_codeset' : 'from_codeset') + ' != NULL\' failed');
		return null;
	}

	const cd = open_converter(to_codeset, from_codeset, error);

	if (cd === -1) {
		if (bytes_read)
			bytes_read.value = 0;

		if (bytes_written)
			bytes_written.value = 0;

		return null;
	}

	const res = g_convert_with_iconv(str, len, cd, bytes_read, bytes_written, error);

	close_converter(cd);

	return res;
}
