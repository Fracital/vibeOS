// GLib 2.86.0 e33be08, glib/goption.c (whole file) and the enums of glib/goption.h.
// Copyright (C) 1999, 2003 Red Hat Software
// Copyright (C) 2004 Anders Carlsson <andersca@gnome.org>
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// This library is free software; you can redistribute it and/or
// modify it under the terms of the GNU Lesser General Public
// License as published by the Free Software Foundation; either
// version 2.1 of the License, or (at your option) any later version.
//
// This library is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
// Lesser General Public License for more details.
//
// You should have received a copy of the GNU Lesser General Public License
// along with this library; if not, see <http://www.gnu.org/licenses/>.
//
// Locale: C.UTF-8 only. gettext returns every msgid untranslated and
// g_get_charset() reports UTF-8, so g_locale_to_utf8() only validates.
// Strings are JS strings. An argv byte that is not part of valid UTF-8 is
// carried as the lone surrogate U+DC80 + byte (surrogateescape), so filename
// arguments keep their bytes and string arguments fail validation like GLib.
// Functions keep the upstream names and order so a later GLib diff maps onto
// this file. Not ported: platform_get_argv0 (no process argv here), the
// G_OS_WIN32 branches, g_option_context_free memory handling, and the
// "(prgname:pid): GLib-WARNING **: time" prefix of g_warning (warnings go to
// GOptionRuntime.warning as bare text).
// Integers follow musl strtol/strtoll (the wasm build uses Emscripten), which
// has no C23 "0b" prefix; glong is 32 bits there.

// GOptionArg
export const G_OPTION_ARG_NONE = 0;
export const G_OPTION_ARG_STRING = 1;
export const G_OPTION_ARG_INT = 2;
export const G_OPTION_ARG_CALLBACK = 3;
export const G_OPTION_ARG_FILENAME = 4;
export const G_OPTION_ARG_STRING_ARRAY = 5;
export const G_OPTION_ARG_FILENAME_ARRAY = 6;
export const G_OPTION_ARG_DOUBLE = 7;
export const G_OPTION_ARG_INT64 = 8;

// GOptionFlags
export const G_OPTION_FLAG_NONE = 0;
export const G_OPTION_FLAG_HIDDEN = 1 << 0;
export const G_OPTION_FLAG_IN_MAIN = 1 << 1;
export const G_OPTION_FLAG_REVERSE = 1 << 2;
export const G_OPTION_FLAG_NO_ARG = 1 << 3;
export const G_OPTION_FLAG_FILENAME = 1 << 4;
export const G_OPTION_FLAG_OPTIONAL_ARG = 1 << 5;
export const G_OPTION_FLAG_NOALIAS = 1 << 6;
export const G_OPTION_FLAG_DEPRECATED = 1 << 7;

// GOptionError
export const G_OPTION_ERROR = 'g-option-context-error-quark';
export const G_OPTION_ERROR_UNKNOWN_OPTION = 0;
export const G_OPTION_ERROR_BAD_VALUE = 1;
export const G_OPTION_ERROR_FAILED = 2;

// GConvertError, raised by g_locale_to_utf8() for invalid UTF-8
export const G_CONVERT_ERROR = 'g_convert_error';
export const G_CONVERT_ERROR_ILLEGAL_SEQUENCE = 1;

export const G_OPTION_REMAINING = '';

export interface GError {
	domain: string;
	code: number;
	message: string;
}

// GError **: callers pass {value: null} and read value afterwards
export interface GErrorRef {
	value: GError | null;
}

// arg_data storage: NONE boolean, INT number, STRING and FILENAME string|null,
// arrays string[]|null, DOUBLE number, INT64 bigint
export interface GOptionBox<T = unknown> {
	value: T;
}

export type GTranslateFunc = (str: string, data: unknown) => string;
export type GOptionArgFunc = (optionName: string, value: string | null, data: unknown, error: GErrorRef | null) => boolean;
export type GOptionParseFunc = (context: GOptionContext, group: GOptionGroup, data: unknown, error: GErrorRef | null) => boolean;
export type GOptionErrorFunc = (context: GOptionContext, group: GOptionGroup, data: unknown, error: GErrorRef | null) => void;

export interface GOptionEntry {
	longName: string;
	// one printable ASCII character, or '' for none (C '\0')
	shortName: string;
	flags: number;
	arg: number;
	argData: GOptionBox | GOptionArgFunc | null;
	description: string | null;
	argDescription: string | null;
}

// g_print, g_printerr, g_warning, exit() and the g_get_prgname() state of one
// process. vibeOS runs several programs in one realm, so this is per context.
export interface GOptionRuntime {
	prgname: string | null;
	print(text: string): void;
	printerr(text: string): void;
	warning(text: string): void;
	exit(status: number): never;
}

// exit() inside the parser (print_help) unwinds to the caller as this error
export class GOptionExit extends Error {
	status: number;
	constructor(status: number) {
		super('exit(' + status + ')');
		this.status = status;
	}
}

export class GOptionBufferedRuntime implements GOptionRuntime {
	prgname: string | null = null;
	stdout = '';
	stderr = '';
	warnings: string[] = [];
	print(text: string): void {
		this.stdout += text;
	}
	printerr(text: string): void {
		this.stderr += text;
	}
	warning(text: string): void {
		this.warnings.push(text);
	}
	exit(status: number): never {
		throw new GOptionExit(status);
	}
}

export function g_option_runtime_new(prgname: string | null = null): GOptionBufferedRuntime {
	const runtime = new GOptionBufferedRuntime();
	runtime.prgname = prgname;
	return runtime;
}

interface Change {
	argType: number;
	argData: GOptionBox;
	prev: unknown;
	allocatedStr: string | null;
	allocatedArray: string[] | null;
}

interface PendingNull {
	index: number;
	value: string | null;
}

export interface GOptionContext {
	groups: GOptionGroup[];
	parameterString: string | null;
	summary: string | null;
	description: string | null;
	translateFunc: GTranslateFunc | null;
	translateNotify: ((data: unknown) => void) | null;
	translateData: unknown;
	helpEnabled: boolean;
	ignoreUnknown: boolean;
	strvMode: boolean;
	strictPosix: boolean;
	mainGroup: GOptionGroup | null;
	changes: Change[];
	pendingNulls: PendingNull[];
	runtime: GOptionRuntime;
}

export interface GOptionGroup {
	name: string | null;
	description: string | null;
	helpDescription: string | null;
	refCount: number;
	destroyNotify: ((data: unknown) => void) | null;
	userData: unknown;
	translateFunc: GTranslateFunc | null;
	translateNotify: ((data: unknown) => void) | null;
	translateData: unknown;
	entries: GOptionEntry[];
	preParseFunc: GOptionParseFunc | null;
	postParseFunc: GOptionParseFunc | null;
	errorFunc: GOptionErrorFunc | null;
}

// vibeOS support code below stands in for the GLib and libc helpers that
// goption.c calls; the port itself starts at _g_unichar_get_width.

const defaultRuntime = new GOptionBufferedRuntime();

// gettext under C.UTF-8
function _(msgid: string): string {
	return msgid;
}

export function g_set_error(error: GErrorRef | null, domain: string, code: number, message: string, runtime: GOptionRuntime = defaultRuntime): void {
	if (error == null) return;
	if (error.value != null) {
		runtime.warning('GError set over the top of a previous GError or uninitialized memory.\n' +
			'This indicates a bug in someone\'s code. You must ensure an error is NULL before it\'s set.\n' +
			'The overwriting error message was: ' + message);
		return;
	}
	error.value = { domain, code, message };
}

// g_path_get_basename, '/' separators only
export function g_path_get_basename(fileName: string): string {
	if (fileName === '') return '.';
	let lastNonslash = fileName.length - 1;
	while (lastNonslash >= 0 && fileName[lastNonslash] === '/') lastNonslash--;
	if (lastNonslash === -1) return '/';
	let base = lastNonslash;
	while (base >= 0 && fileName[base] !== '/') base--;
	return fileName.slice(base + 1, lastNonslash + 1);
}

function isLoneSurrogateAt(s: string, i: number): boolean {
	const c = s.charCodeAt(i);
	if (c >= 0xd800 && c <= 0xdbff) {
		const d = s.charCodeAt(i + 1);
		return !(d >= 0xdc00 && d <= 0xdfff);
	}
	if (c >= 0xdc00 && c <= 0xdfff) {
		const p = s.charCodeAt(i - 1);
		return !(i > 0 && p >= 0xd800 && p <= 0xdbff);
	}
	return false;
}

// g_utf8_validate on the bytes the string stands for
export function g_utf8_validate(s: string): boolean {
	for (let i = 0; i < s.length; i++) if (isLoneSurrogateAt(s, i)) return false;
	return true;
}

// UTF-8 bytes of a string, escaped surrogates U+DC80..U+DCFF back to raw bytes
export function g_option_string_to_bytes(s: string): number[] {
	const out: number[] = [];
	for (let i = 0; i < s.length; i++) {
		let c = s.charCodeAt(i);
		if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
			const d = s.charCodeAt(i + 1);
			if (d >= 0xdc00 && d <= 0xdfff) {
				c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
				i++;
				out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
				continue;
			}
		}
		if (c >= 0xdc80 && c <= 0xdcff) out.push(c - 0xdc00);
		else if (c < 0x80) out.push(c);
		else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
		else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
	}
	return out;
}

// inverse of g_option_string_to_bytes: strict UTF-8 decode, every byte of an
// invalid sequence becomes U+DC80 + byte
export function g_option_string_from_bytes(bytes: ArrayLike<number>): string {
	let out = '';
	let i = 0;
	while (i < bytes.length) {
		const b = bytes[i];
		let need = 0;
		let min = 0;
		let cp = 0;
		if (b < 0x80) {
			out += String.fromCharCode(b);
			i++;
			continue;
		} else if (b >= 0xc2 && b <= 0xdf) {
			need = 1; min = 0x80; cp = b & 0x1f;
		} else if (b >= 0xe0 && b <= 0xef) {
			need = 2; min = 0x800; cp = b & 0x0f;
		} else if (b >= 0xf0 && b <= 0xf4) {
			need = 3; min = 0x10000; cp = b & 0x07;
		} else {
			out += String.fromCharCode(0xdc00 + b);
			i++;
			continue;
		}
		let ok = i + need <= bytes.length - 1;
		for (let k = 1; ok && k <= need; k++) {
			const cb = bytes[i + k];
			if ((cb & 0xc0) !== 0x80) ok = false;
			else cp = (cp << 6) | (cb & 0x3f);
		}
		if (ok && (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))) ok = false;
		if (!ok) {
			out += String.fromCharCode(0xdc00 + b);
			i++;
			continue;
		}
		out += String.fromCodePoint(cp);
		i += need + 1;
	}
	return out;
}

function utf8Length(s: string): number {
	return g_option_string_to_bytes(s).length;
}

// g_locale_to_utf8 with a UTF-8 charset: strdup_len() in glib/gconvert.c
function g_locale_to_utf8(value: string, error: GErrorRef | null, runtime: GOptionRuntime): string | null {
	if (!g_utf8_validate(value)) {
		g_set_error(error, G_CONVERT_ERROR, G_CONVERT_ERROR_ILLEGAL_SEQUENCE, _('Invalid byte sequence in conversion input'), runtime);
		return null;
	}
	return value;
}

// g_unicode_width_table_wide and default_wide_blocks, GLib 2.86.0
// (G_UNICODE_DATA_VERSION 16.0.0)
const wideTable = (
	'1100-115F 231A-231B 2329-232A 23E9-23EC 23F0-23F0 23F3-23F3 25FD-25FE 2614-2615 2630-2637 2648-2653 ' +
	'267F-267F 268A-268F 2693-2693 26A1-26A1 26AA-26AB 26BD-26BE 26C4-26C5 26CE-26CE 26D4-26D4 26EA-26EA ' +
	'26F2-26F3 26F5-26F5 26FA-26FA 26FD-26FD 2705-2705 270A-270B 2728-2728 274C-274C 274E-274E 2753-2755 ' +
	'2757-2757 2795-2797 27B0-27B0 27BF-27BF 2B1B-2B1C 2B50-2B50 2B55-2B55 2E80-2E99 2E9B-2EF3 2F00-2FD5 ' +
	'2FF0-303E 3041-3096 3099-30FF 3105-312F 3131-318E 3190-31E5 31EF-321E 3220-3247 3250-A48C A490-A4C6 ' +
	'A960-A97C AC00-D7A3 F900-FA6D FA70-FAD9 FE10-FE19 FE30-FE52 FE54-FE66 FE68-FE6B FF01-FF60 FFE0-FFE6 ' +
	'16FE0-16FE4 16FF0-16FF1 17000-187F7 18800-18CD5 18CFF-18D08 1AFF0-1AFF3 1AFF5-1AFFB 1AFFD-1AFFE ' +
	'1B000-1B122 1B132-1B132 1B150-1B152 1B155-1B155 1B164-1B167 1B170-1B2FB 1D300-1D356 1D360-1D376 ' +
	'1F004-1F004 1F0CF-1F0CF 1F18E-1F18E 1F191-1F19A 1F200-1F202 1F210-1F23B 1F240-1F248 1F250-1F251 ' +
	'1F260-1F265 1F300-1F320 1F32D-1F335 1F337-1F37C 1F37E-1F393 1F3A0-1F3CA 1F3CF-1F3D3 1F3E0-1F3F0 ' +
	'1F3F4-1F3F4 1F3F8-1F43E 1F440-1F440 1F442-1F4FC 1F4FF-1F53D 1F54B-1F54E 1F550-1F567 1F57A-1F57A ' +
	'1F595-1F596 1F5A4-1F5A4 1F5FB-1F64F 1F680-1F6C5 1F6CC-1F6CC 1F6D0-1F6D2 1F6D5-1F6D7 1F6DC-1F6DF ' +
	'1F6EB-1F6EC 1F6F4-1F6FC 1F7E0-1F7EB 1F7F0-1F7F0 1F90C-1F93A 1F93C-1F945 1F947-1F9FF 1FA70-1FA7C ' +
	'1FA80-1FA89 1FA8F-1FAC6 1FACE-1FADC 1FADF-1FAE9 1FAF0-1FAF8 20000-2A6DF 2A700-2B739 2B740-2B81D ' +
	'2B820-2CEA1 2CEB0-2EBE0 2EBF0-2EE5D 2F800-2FA1D 30000-3134A 31350-323AF'
).split(' ').map(r => r.split('-').map(h => parseInt(h, 16)));
const defaultWideBlocks = [[0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff], [0x20000, 0x2fffd], [0x30000, 0x3fffd]];

// node's ICU general categories stand in for GLib's type table; they differ
// only for code points assigned after Unicode 16.0
const zeroWidthType = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const unassignedType = /^\p{Cn}$/u;

function inTable(c: number, table: number[][]): boolean {
	let lo = 0;
	let hi = table.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (c < table[mid][0]) hi = mid - 1;
		else if (c > table[mid][1]) lo = mid + 1;
		else return true;
	}
	return false;
}

function g_unichar_iszerowidth(c: number): boolean {
	if (c === 0x00ad) return false;
	if (zeroWidthType.test(String.fromCodePoint(c))) return true;
	if ((c >= 0x1160 && c < 0x1200) || (c >= 0xd7b0 && c < 0xd800) || c === 0x200b) return true;
	return false;
}

function g_unichar_iswide(c: number): boolean {
	if (c < wideTable[0][0]) return false;
	if (inTable(c, wideTable)) return true;
	if (unassignedType.test(String.fromCodePoint(c)) && inTable(c, defaultWideBlocks)) return true;
	return false;
}

function cIsSpace(ch: string | undefined): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\v' || ch === '\f' || ch === '\r';
}

function digitValue(ch: string | undefined): number {
	if (ch === undefined) return 99;
	const c = ch.charCodeAt(0);
	if (c >= 48 && c <= 57) return c - 48;
	if (c >= 97 && c <= 122) return c - 87;
	if (c >= 65 && c <= 90) return c - 55;
	return 99;
}

interface IntScan {
	value: bigint;
	end: number;
	erange: boolean;
}

// musl __intscan for strtol/strtoll with base 0 (g_parse_long_long accepts
// the same syntax); no digits leaves end at 0
function cStrtoll(s: string, bits: number): IntScan {
	let i = 0;
	while (cIsSpace(s[i])) i++;
	let neg = false;
	if (s[i] === '+' || s[i] === '-') {
		neg = s[i] === '-';
		i++;
	}
	let base = 10;
	if (s[i] === '0') {
		if ((s[i + 1] === 'x' || s[i + 1] === 'X') && digitValue(s[i + 2]) < 16) {
			base = 16;
			i += 2;
		} else {
			base = 8;
		}
	}
	const start = i;
	let value = 0n;
	while (digitValue(s[i]) < base) {
		value = value * BigInt(base) + BigInt(digitValue(s[i]));
		i++;
	}
	if (i === start) return { value: 0n, end: 0, erange: false };
	const max = (1n << BigInt(bits - 1)) - 1n;
	const min = -(1n << BigInt(bits - 1));
	let result = neg ? -value : value;
	let erange = false;
	if (result > max) {
		result = max;
		erange = true;
	} else if (result < min) {
		result = min;
		erange = true;
	}
	return { value: result, end: i, erange };
}

interface DoubleScan {
	value: number;
	end: number;
	erange: boolean;
}

function asciiPrefixCI(s: string, i: number, word: string): boolean {
	const part = s.slice(i, i + word.length);
	return /^[\x00-\x7f]*$/.test(part) && part.toLowerCase() === word;
}

const DBL_MIN = 2.2250738585072014e-308;

function scaleByPow2(x: number, n: number): number {
	while (n > 1000) {
		x *= 2 ** 1000;
		n -= 1000;
	}
	while (n < -1000) {
		x *= 2 ** -1000;
		n += 1000;
	}
	return x * 2 ** n;
}

// exact m * 2^e rounded to nearest even double, with the inexact flag
function bigTimesPow2(m: bigint, e: number): { value: number, inexact: boolean } {
	if (m === 0n) return { value: 0, inexact: false };
	const bitlen = m.toString(2).length;
	const top = bitlen - 1 + e;
	if (top > 1023) return { value: Infinity, inexact: true };
	const keep = top >= -1022 ? 53 : 53 - (-1022 - top);
	const shift = bitlen - keep;
	let mr = m;
	let inexact = false;
	if (shift > 0) {
		const big = BigInt(shift);
		const rem = m & ((1n << big) - 1n);
		mr = m >> big;
		const half = 1n << (big - 1n);
		if (rem !== 0n) inexact = true;
		if (rem > half || (rem === half && (mr & 1n) === 1n)) mr += 1n;
	}
	const value = scaleByPow2(Number(mr), e + Math.max(shift, 0));
	return { value, inexact };
}

// strtod under C.UTF-8 (decimal point '.'); g_strtod picks the same result
function cStrtod(s: string): DoubleScan {
	let i = 0;
	while (cIsSpace(s[i])) i++;
	let neg = false;
	if (s[i] === '+' || s[i] === '-') {
		neg = s[i] === '-';
		i++;
	}
	const sign = (v: number): number => neg ? -v : v;
	if (asciiPrefixCI(s, i, 'infinity')) return { value: sign(Infinity), end: i + 8, erange: false };
	if (asciiPrefixCI(s, i, 'inf')) return { value: sign(Infinity), end: i + 3, erange: false };
	if (asciiPrefixCI(s, i, 'nan')) {
		let j = i + 3;
		if (s[j] === '(') {
			let k = j + 1;
			while (k < s.length && /[A-Za-z0-9_]/.test(s[k])) k++;
			if (s[k] === ')') j = k + 1;
		}
		return { value: NaN, end: j, erange: false };
	}
	if (s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X')) {
		let j = i + 2;
		let m = 0n;
		let digits = 0;
		let exp = 0;
		while (digitValue(s[j]) < 16) {
			m = m * 16n + BigInt(digitValue(s[j]));
			j++;
			digits++;
		}
		if (s[j] === '.') {
			j++;
			while (digitValue(s[j]) < 16) {
				m = m * 16n + BigInt(digitValue(s[j]));
				exp -= 4;
				j++;
				digits++;
			}
		}
		if (digits === 0) return { value: sign(0), end: i + 1, erange: false };
		if (s[j] === 'p' || s[j] === 'P') {
			let k = j + 1;
			let eneg = false;
			if (s[k] === '+' || s[k] === '-') {
				eneg = s[k] === '-';
				k++;
			}
			if (digitValue(s[k]) < 10) {
				let pe = 0;
				while (digitValue(s[k]) < 10) {
					if (pe < 100000) pe = pe * 10 + digitValue(s[k]);
					k++;
				}
				exp += eneg ? -pe : pe;
				j = k;
			}
		}
		const r = bigTimesPow2(m, exp);
		const tiny = m !== 0n && Math.abs(r.value) < DBL_MIN;
		const erange = !Number.isFinite(r.value) || (tiny && r.inexact);
		return { value: sign(r.value), end: j, erange };
	}
	const start = i;
	let j = i;
	let digits = 0;
	let nonzero = false;
	while (digitValue(s[j]) < 10) {
		if (s[j] !== '0') nonzero = true;
		j++;
		digits++;
	}
	if (s[j] === '.') {
		j++;
		while (digitValue(s[j]) < 10) {
			if (s[j] !== '0') nonzero = true;
			j++;
			digits++;
		}
	}
	if (digits === 0) return { value: 0, end: 0, erange: false };
	if (s[j] === 'e' || s[j] === 'E') {
		let k = j + 1;
		if (s[k] === '+' || s[k] === '-') k++;
		if (digitValue(s[k]) < 10) {
			while (digitValue(s[k]) < 10) k++;
			j = k;
		}
	}
	const value = Number(s.slice(start, j));
	const erange = !Number.isFinite(value) || (nonzero && Math.abs(value) < DBL_MIN);
	return { value: sign(value), end: j, erange };
}

function spaces(n: number): string {
	return n > 0 ? ' '.repeat(n) : '';
}

// printf "%*s" with an empty string: a negative width is the '-' flag
function padWidth(width: number): string {
	return spaces(Math.abs(width));
}

// printf "%-*s": the width counts bytes, not display cells
function padEndBytes(s: string, width: number): string {
	return s + spaces(Math.abs(width) - utf8Length(s));
}

interface Translatable {
	translateFunc: GTranslateFunc | null;
	translateData: unknown;
}

function TRANSLATE(group: Translatable, str: string): string;
function TRANSLATE(group: Translatable, str: string | null): string | null;
function TRANSLATE(group: Translatable, str: string | null): string | null {
	if (str == null) return null;
	return group.translateFunc ? group.translateFunc(str, group.translateData) : str;
}

function NO_ARG(entry: GOptionEntry): boolean {
	return entry.arg === G_OPTION_ARG_NONE ||
		(entry.arg === G_OPTION_ARG_CALLBACK && (entry.flags & G_OPTION_FLAG_NO_ARG) !== 0);
}

function OPTIONAL_ARG(entry: GOptionEntry): boolean {
	return entry.arg === G_OPTION_ARG_CALLBACK && (entry.flags & G_OPTION_FLAG_OPTIONAL_ARG) !== 0;
}

function box(entry: GOptionEntry): GOptionBox {
	return entry.argData as GOptionBox;
}

// _g_unichar_get_width
function _g_unichar_get_width(c: number): number {
	if (g_unichar_iszerowidth(c)) return 0;

	// we ignore the fact that we should call g_unichar_iswide_cjk() under
	// some locales (legacy East Asian ones)
	if (g_unichar_iswide(c)) return 2;

	return 1;
}

// _g_utf8_strwidth
function _g_utf8_strwidth(p: string): number {
	let len = 0;
	for (const ch of p) len += _g_unichar_get_width(ch.codePointAt(0) as number);
	return len;
}

// g_option_error_quark
export function g_option_error_quark(): string {
	return G_OPTION_ERROR;
}

// g_option_context_new
export function g_option_context_new(parameterString: string | null): GOptionContext {
	// clear the empty string to NULL, otherwise we end up calling gettext(""),
	// which returns the translation header
	if (parameterString != null && parameterString === '') parameterString = null;

	return {
		groups: [],
		parameterString,
		summary: null,
		description: null,
		translateFunc: null,
		translateNotify: null,
		translateData: null,
		helpEnabled: true,
		ignoreUnknown: false,
		strvMode: false,
		strictPosix: false,
		mainGroup: null,
		changes: [],
		pendingNulls: [],
		runtime: defaultRuntime,
	};
}

// vibeOS: the process state (prgname, stdout, stderr, exit) of this context
export function g_option_context_set_runtime(context: GOptionContext, runtime: GOptionRuntime): void {
	context.runtime = runtime;
}

// g_option_context_free
export function g_option_context_free(context: GOptionContext): void {
	for (const group of context.groups) g_option_group_unref(group);
	context.groups = [];

	if (context.mainGroup) g_option_group_unref(context.mainGroup);
	context.mainGroup = null;

	free_changes_list(context, false);
	free_pending_nulls(context, null, false);

	if (context.translateNotify) context.translateNotify(context.translateData);
}

// g_option_context_set_help_enabled
export function g_option_context_set_help_enabled(context: GOptionContext, helpEnabled: boolean): void {
	context.helpEnabled = helpEnabled;
}

// g_option_context_get_help_enabled
export function g_option_context_get_help_enabled(context: GOptionContext): boolean {
	return context.helpEnabled;
}

// g_option_context_set_ignore_unknown_options
export function g_option_context_set_ignore_unknown_options(context: GOptionContext, ignoreUnknown: boolean): void {
	context.ignoreUnknown = ignoreUnknown;
}

// g_option_context_get_ignore_unknown_options
export function g_option_context_get_ignore_unknown_options(context: GOptionContext): boolean {
	return context.ignoreUnknown;
}

// g_option_context_set_strict_posix
export function g_option_context_set_strict_posix(context: GOptionContext, strictPosix: boolean): void {
	context.strictPosix = strictPosix;
}

// g_option_context_get_strict_posix
export function g_option_context_get_strict_posix(context: GOptionContext): boolean {
	return context.strictPosix;
}

// g_option_context_add_group
export function g_option_context_add_group(context: GOptionContext, group: GOptionGroup): void {
	if (group.name == null || group.description == null || group.helpDescription == null) {
		context.runtime.warning('g_option_context_add_group: assertion \'group->name != NULL\' failed');
		return;
	}

	for (const g of context.groups) {
		if ((group.name == null && g.name == null) ||
			(group.name != null && g.name != null && group.name === g.name)) {
			context.runtime.warning('A group named "' + group.name + '" is already part of this GOptionContext');
		}
	}

	context.groups.push(group);
}

// g_option_context_set_main_group
export function g_option_context_set_main_group(context: GOptionContext, group: GOptionGroup): void {
	if (context.mainGroup) {
		context.runtime.warning('This GOptionContext already has a main group');
		return;
	}

	context.mainGroup = group;
}

// g_option_context_get_main_group
export function g_option_context_get_main_group(context: GOptionContext): GOptionGroup | null {
	return context.mainGroup;
}

// g_option_context_add_main_entries
export function g_option_context_add_main_entries(context: GOptionContext, entries: readonly GOptionEntry[], translationDomain: string | null): void {
	if (!context.mainGroup) context.mainGroup = g_option_group_new(null, null, null, null, null);

	g_option_group_add_entries(context.mainGroup, entries, context.runtime);
	g_option_group_set_translation_domain(context.mainGroup, translationDomain);
}

// calculate_max_length
function calculate_max_length(group: GOptionGroup, aliases: Map<GOptionEntry, string>): number {
	let maxLength = 0;

	for (const entry of group.entries) {
		if (entry.flags & G_OPTION_FLAG_HIDDEN) continue;

		let longName = aliases.get(entry);
		if (longName == null) longName = entry.longName;
		let len = _g_utf8_strwidth(longName);

		if (entry.shortName) len += 4;

		if (!NO_ARG(entry) && entry.argDescription) len += 1 + _g_utf8_strwidth(TRANSLATE(group, entry.argDescription));

		// " (deprecated)"
		if (entry.flags & G_OPTION_FLAG_DEPRECATED) len += 3 + _g_utf8_strwidth(_('deprecated'));

		maxLength = Math.max(maxLength, len);
	}

	return maxLength;
}

// print_entry
function print_entry(group: GOptionGroup, maxLength: number, entry: GOptionEntry, aliases: Map<GOptionEntry, string>): string {
	if (entry.flags & G_OPTION_FLAG_HIDDEN) return '';

	if (entry.longName === '') return '';

	let longName = aliases.get(entry);
	if (longName == null) longName = entry.longName;

	let str = entry.shortName ? '  -' + entry.shortName + ', --' + longName : '  --' + longName;

	if (entry.argDescription) str += '=' + TRANSLATE(group, entry.argDescription);

	if (entry.flags & G_OPTION_FLAG_DEPRECATED) str += ' (' + _('deprecated') + ')';

	return str + padWidth(maxLength + 4 - _g_utf8_strwidth(str)) + ' ' +
		(entry.description != null ? TRANSLATE(group, entry.description) : '') + '\n';
}

// group_has_visible_entries
function group_has_visible_entries(context: GOptionContext, group: GOptionGroup | null, mainEntries: boolean): boolean {
	let rejectFilter = G_OPTION_FLAG_HIDDEN;
	const mainGroup = group === context.mainGroup;

	if (!mainEntries) rejectFilter |= G_OPTION_FLAG_IN_MAIN;

	for (const entry of group ? group.entries : []) {
		if (mainEntries && !mainGroup && !(entry.flags & G_OPTION_FLAG_IN_MAIN)) continue;
		// ignore rest entry
		if (entry.longName === '') continue;
		if (!(entry.flags & rejectFilter)) return true;
	}

	return false;
}

// group_list_has_visible_entries
function group_list_has_visible_entries(context: GOptionContext, groupList: GOptionGroup[], mainEntries: boolean): boolean {
	for (const group of groupList) if (group_has_visible_entries(context, group, mainEntries)) return true;

	return false;
}

// context_has_h_entry
function context_has_h_entry(context: GOptionContext): boolean {
	if (context.mainGroup) {
		for (const entry of context.mainGroup.entries) if (entry.shortName === 'h') return true;
	}

	for (const group of context.groups) {
		for (const entry of group.entries) if (entry.shortName === 'h') return true;
	}
	return false;
}

// g_option_context_get_help
export function g_option_context_get_help(context: GOptionContext, mainHelp: boolean, group: GOptionGroup | null): string {
	let maxLength = 0;
	let len: number;
	let string = '';

	let restDescription: string | null = null;
	if (context.mainGroup) {
		for (const entry of context.mainGroup.entries) {
			if (entry.longName === '') {
				restDescription = TRANSLATE(context.mainGroup, entry.argDescription);
				break;
			}
		}
	}

	// printf "%s" of a NULL prgname prints "(null)" in glibc
	string += _('Usage:') + '\n  ' + (context.runtime.prgname ?? '(null)');
	if (context.helpEnabled ||
		(context.mainGroup && context.mainGroup.entries.length > 0) ||
		context.groups.length > 0) {
		string += ' ' + _('[OPTION\u2026]');
	}

	if (restDescription) {
		string += ' ';
		string += restDescription;
	}

	if (context.parameterString) {
		string += ' ';
		string += TRANSLATE(context, context.parameterString);
	}

	string += '\n\n';

	if (context.summary) {
		string += TRANSLATE(context, context.summary);
		string += '\n\n';
	}

	// get_help clears duplicate short names in the group copies, as GLib does
	const seen = new Set<string>();
	const shadowMap = new Map<string, GOptionEntry>();
	const aliases = new Map<GOptionEntry, string>();

	if (context.mainGroup) {
		for (const entry of context.mainGroup.entries) {
			shadowMap.set(entry.longName, entry);

			if (seen.has(entry.shortName)) entry.shortName = '';
			else seen.add(entry.shortName);
		}
	}

	for (const g of context.groups) {
		for (const entry of g.entries) {
			if (shadowMap.has(entry.longName) && !(entry.flags & G_OPTION_FLAG_NOALIAS)) {
				aliases.set(entry, (g.name ?? '(null)') + '-' + entry.longName);
			} else {
				shadowMap.set(entry.longName, entry);
			}

			if (seen.has(entry.shortName) && !(entry.flags & G_OPTION_FLAG_NOALIAS)) entry.shortName = '';
			else seen.add(entry.shortName);
		}
	}

	if (context.helpEnabled) {
		maxLength = _g_utf8_strwidth('-?, --help');

		if (context.groups.length > 0) {
			len = _g_utf8_strwidth('--help-all');
			maxLength = Math.max(maxLength, len);
		}
	}

	if (context.mainGroup) {
		len = calculate_max_length(context.mainGroup, aliases);
		maxLength = Math.max(maxLength, len);
	}

	for (const g of context.groups) {
		if (context.helpEnabled) {
			// first, we check the --help-<groupname> options
			len = _g_utf8_strwidth('--help-') + _g_utf8_strwidth(g.name ?? '');
			maxLength = Math.max(maxLength, len);
		}

		// then we go through the entries
		len = calculate_max_length(g, aliases);
		maxLength = Math.max(maxLength, len);
	}

	// add a bit of padding
	maxLength += 4;

	if (!group && context.helpEnabled) {
		const token = context_has_h_entry(context) ? '?' : 'h';

		string += _('Help Options:') + '\n  -' + token + ', --' + padEndBytes('help', maxLength - 4) + ' ' + _('Show help options') + '\n';

		// we only want --help-all when there are groups
		if (context.groups.length > 0) string += '  --' + padEndBytes('help-all', maxLength) + ' ' + _('Show all help options') + '\n';

		for (const g of context.groups) {
			if (group_has_visible_entries(context, g, false)) {
				string += '  --help-' + padEndBytes(g.name ?? '(null)', maxLength - 5) + ' ' + TRANSLATE(g, g.helpDescription) + '\n';
			}
		}

		string += '\n';
	}

	if (group) {
		// print a certain group

		if (group_has_visible_entries(context, group, false)) {
			string += TRANSLATE(group, group.description);
			string += '\n';
			for (const entry of group.entries) string += print_entry(group, maxLength, entry, aliases);
			string += '\n';
		}
	} else if (!mainHelp) {
		// print all groups

		for (const g of context.groups) {
			if (group_has_visible_entries(context, g, false)) {
				// upstream prints this description untranslated
				string += g.description;
				string += '\n';
				for (const entry of g.entries) {
					if (!(entry.flags & G_OPTION_FLAG_IN_MAIN)) string += print_entry(g, maxLength, entry, aliases);
				}

				string += '\n';
			}
		}
	}

	// print application options if --help or --help-all has been specified
	if ((mainHelp || !group) &&
		(group_has_visible_entries(context, context.mainGroup, true) ||
			group_list_has_visible_entries(context, context.groups, true))) {
		if (context.helpEnabled || context.groups.length > 0) string += _('Application Options:');
		else string += _('Options:');
		string += '\n';
		if (context.mainGroup) {
			for (const entry of context.mainGroup.entries) string += print_entry(context.mainGroup, maxLength, entry, aliases);
		}

		for (const g of context.groups) {
			// print main entries from other groups
			for (const entry of g.entries) {
				if (entry.flags & G_OPTION_FLAG_IN_MAIN) string += print_entry(g, maxLength, entry, aliases);
			}
		}

		string += '\n';
	}

	if (context.description) {
		string += TRANSLATE(context, context.description);
		string += '\n';
	}

	return string;
}

// print_help
function print_help(context: GOptionContext, mainHelp: boolean, group: GOptionGroup | null): never {
	const help = g_option_context_get_help(context, mainHelp, group);
	context.runtime.print(help);

	return context.runtime.exit(0);
}

// parse_int
function parse_int(context: GOptionContext, argName: string, arg: string, result: GOptionBox<number>, error: GErrorRef | null): boolean {
	// glong is 32 bits on wasm32; a 64-bit glong gives the same two errors
	const tmp = cStrtoll(arg, 32);

	if (arg === '' || tmp.end !== arg.length) {
		g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
			_('Cannot parse integer value \u201c' + arg + '\u201d for ' + argName), context.runtime);
		return false;
	}

	result.value = Number(tmp.value);
	if (tmp.erange) {
		g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
			_('Integer value \u201c' + arg + '\u201d for ' + argName + ' out of range'), context.runtime);
		return false;
	}

	return true;
}

// parse_double
function parse_double(context: GOptionContext, argName: string, arg: string, result: GOptionBox<number>, error: GErrorRef | null): boolean {
	const tmp = cStrtod(arg);

	if (arg === '' || tmp.end !== arg.length) {
		g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
			_('Cannot parse double value \u201c' + arg + '\u201d for ' + argName), context.runtime);
		return false;
	}
	if (tmp.erange) {
		g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
			_('Double value \u201c' + arg + '\u201d for ' + argName + ' out of range'), context.runtime);
		return false;
	}

	result.value = tmp.value;

	return true;
}

// parse_int64
function parse_int64(context: GOptionContext, argName: string, arg: string, result: GOptionBox<bigint>, error: GErrorRef | null): boolean {
	const tmp = cStrtoll(arg, 64);

	if (arg === '' || tmp.end !== arg.length) {
		g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
			_('Cannot parse integer value \u201c' + arg + '\u201d for ' + argName), context.runtime);
		return false;
	}
	if (tmp.erange) {
		g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
			_('Integer value \u201c' + arg + '\u201d for ' + argName + ' out of range'), context.runtime);
		return false;
	}

	result.value = tmp.value;

	return true;
}

// get_change
function get_change(context: GOptionContext, argType: number, argData: GOptionBox): Change {
	for (const change of context.changes) if (change.argData === argData) return change;

	// g_new0: every union member of prev reads as zero
	const change: Change = {
		argType,
		argData,
		prev: argType === G_OPTION_ARG_NONE ? false : argType === G_OPTION_ARG_INT64 ? 0n :
			argType === G_OPTION_ARG_INT || argType === G_OPTION_ARG_DOUBLE ? 0 : null,
		allocatedStr: null,
		allocatedArray: null,
	};

	context.changes.unshift(change);

	return change;
}

// add_pending_null
function add_pending_null(context: GOptionContext, index: number, value: string | null): void {
	context.pendingNulls.unshift({ index, value });
}

// parse_arg
function parse_arg(context: GOptionContext, group: GOptionGroup, entry: GOptionEntry, value: string | null, optionName: string, error: GErrorRef | null): boolean {
	let change: Change;

	switch (entry.arg) {
	case G_OPTION_ARG_NONE: {
		// upstream never records prev.boolean, so a revert writes FALSE
		get_change(context, G_OPTION_ARG_NONE, box(entry));

		box(entry).value = !(entry.flags & G_OPTION_FLAG_REVERSE);
		break;
	}
	case G_OPTION_ARG_STRING: {
		const data = g_locale_to_utf8(value as string, error, context.runtime);

		if (data == null) return false;

		change = get_change(context, G_OPTION_ARG_STRING, box(entry));

		if (change.allocatedStr == null) change.prev = box(entry).value;

		change.allocatedStr = data;

		box(entry).value = data;
		break;
	}
	case G_OPTION_ARG_STRING_ARRAY: {
		const data = g_locale_to_utf8(value as string, error, context.runtime);

		if (data == null) return false;

		change = get_change(context, G_OPTION_ARG_STRING_ARRAY, box(entry));

		if (change.allocatedArray == null) {
			change.prev = box(entry).value;
			change.allocatedArray = [];
		}

		change.allocatedArray.push(data);

		box(entry).value = change.allocatedArray;

		break;
	}

	case G_OPTION_ARG_FILENAME: {
		const data = value as string;
		change = get_change(context, G_OPTION_ARG_FILENAME, box(entry));

		if (change.allocatedStr == null) change.prev = box(entry).value;

		change.allocatedStr = data;

		box(entry).value = data;
		break;
	}

	case G_OPTION_ARG_FILENAME_ARRAY: {
		const data = value as string;
		change = get_change(context, G_OPTION_ARG_STRING_ARRAY, box(entry));

		if (change.allocatedArray == null) {
			change.prev = box(entry).value;
			change.allocatedArray = [];
		}

		change.allocatedArray.push(data);

		box(entry).value = change.allocatedArray;

		break;
	}

	case G_OPTION_ARG_INT: {
		const data: GOptionBox<number> = { value: 0 };

		if (!parse_int(context, optionName, value as string, data, error)) return false;

		change = get_change(context, G_OPTION_ARG_INT, box(entry));
		change.prev = box(entry).value;
		box(entry).value = data.value;
		break;
	}
	case G_OPTION_ARG_CALLBACK: {
		let data: string | null;

		if (value == null && (entry.flags & G_OPTION_FLAG_OPTIONAL_ARG)) data = null;
		else if (entry.flags & G_OPTION_FLAG_NO_ARG) data = null;
		else if (entry.flags & G_OPTION_FLAG_FILENAME) data = value;
		else data = g_locale_to_utf8(value as string, error, context.runtime);

		if (!(entry.flags & (G_OPTION_FLAG_NO_ARG | G_OPTION_FLAG_OPTIONAL_ARG)) && data == null) return false;

		const retval = (entry.argData as GOptionArgFunc)(optionName, data, group.userData, error);

		if (!retval && error != null && error.value == null) {
			g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_FAILED,
				_('Error parsing option ' + optionName), context.runtime);
		}

		return retval;
	}
	case G_OPTION_ARG_DOUBLE: {
		const data: GOptionBox<number> = { value: 0 };

		if (!parse_double(context, optionName, value as string, data, error)) return false;

		change = get_change(context, G_OPTION_ARG_DOUBLE, box(entry));
		change.prev = box(entry).value;
		box(entry).value = data.value;
		break;
	}
	case G_OPTION_ARG_INT64: {
		const data: GOptionBox<bigint> = { value: 0n };

		if (!parse_int64(context, optionName, value as string, data, error)) return false;

		change = get_change(context, G_OPTION_ARG_INT64, box(entry));
		change.prev = box(entry).value;
		box(entry).value = data.value;
		break;
	}
	default:
		throw Error('g_assert_not_reached: GOptionArg ' + entry.arg);
	}

	return true;
}

interface Flag {
	value: boolean;
}

interface Index {
	value: number;
}

// parse_short_option
function parse_short_option(context: GOptionContext, group: GOptionGroup, idx: number, newIdx: Index, arg: string,
	argv: (string | null)[], argc: number, error: GErrorRef | null, parsed: Flag): boolean {
	for (const entry of group.entries) {
		if (arg === entry.shortName) {
			let value: string | null = null;

			const optionName = '-' + entry.shortName;

			if (NO_ARG(entry)) {
				value = null;
			} else {
				if (newIdx.value > idx) {
					g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_FAILED,
						_('Error parsing option ' + optionName), context.runtime);
					return false;
				}

				if (idx < argc - 1) {
					if (OPTIONAL_ARG(entry) && (argv[idx + 1] as string)[0] === '-') {
						value = null;
					} else {
						value = argv[idx + 1];
						add_pending_null(context, idx + 1, null);
						newIdx.value = idx + 1;
					}
				} else if (idx >= argc - 1 && OPTIONAL_ARG(entry)) {
					value = null;
				} else {
					g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
						_('Missing argument for ' + optionName), context.runtime);
					return false;
				}
			}

			if (!parse_arg(context, group, entry, value, optionName, error)) return false;

			parsed.value = true;
		}
	}

	return true;
}

// parse_long_option
function parse_long_option(context: GOptionContext, group: GOptionGroup, idx: Index, arg: string, aliased: boolean,
	argv: (string | null)[], argc: number, error: GErrorRef | null, parsed: Flag): boolean {
	for (const entry of group.entries) {
		if (idx.value >= argc) return true;

		if (aliased && (entry.flags & G_OPTION_FLAG_NOALIAS)) continue;

		if (NO_ARG(entry) && arg === entry.longName) {
			const optionName = '--' + entry.longName;
			const retval = parse_arg(context, group, entry, null, optionName, error);

			add_pending_null(context, idx.value, null);
			parsed.value = true;

			return retval;
		} else {
			const len = entry.longName.length;

			if (arg.startsWith(entry.longName) && (arg[len] === '=' || arg.length === len)) {
				let value: string | null = null;

				add_pending_null(context, idx.value, null);
				const optionName = '--' + entry.longName;

				if (arg[len] === '=') {
					value = arg.slice(len + 1);
				} else if (idx.value < argc - 1) {
					if (!OPTIONAL_ARG(entry)) {
						value = argv[idx.value + 1];
						add_pending_null(context, idx.value + 1, null);
						idx.value++;
					} else {
						if ((argv[idx.value + 1] as string)[0] === '-') {
							const retval = parse_arg(context, group, entry, null, optionName, error);
							parsed.value = true;
							return retval;
						} else {
							value = argv[idx.value + 1];
							add_pending_null(context, idx.value + 1, null);
							idx.value++;
						}
					}
				} else if (idx.value >= argc - 1 && OPTIONAL_ARG(entry)) {
					const retval = parse_arg(context, group, entry, null, optionName, error);
					parsed.value = true;
					return retval;
				} else {
					g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_BAD_VALUE,
						_('Missing argument for ' + optionName), context.runtime);
					return false;
				}

				if (!parse_arg(context, group, entry, value, optionName, error)) return false;

				parsed.value = true;
			}
		}
	}

	return true;
}

// parse_remaining_arg
function parse_remaining_arg(context: GOptionContext, group: GOptionGroup, idx: Index,
	argv: (string | null)[], argc: number, error: GErrorRef | null, parsed: Flag): boolean {
	for (const entry of group.entries) {
		if (idx.value >= argc) return true;

		if (entry.longName !== '') continue;

		if (!(entry.arg === G_OPTION_ARG_CALLBACK ||
			entry.arg === G_OPTION_ARG_STRING_ARRAY ||
			entry.arg === G_OPTION_ARG_FILENAME_ARRAY)) {
			context.runtime.warning('parse_remaining_arg: assertion failed: G_OPTION_REMAINING needs a callback or an array');
			return false;
		}

		add_pending_null(context, idx.value, null);

		if (!parse_arg(context, group, entry, argv[idx.value], '', error)) return false;

		parsed.value = true;
		return true;
	}

	return true;
}

// free_changes_list
function free_changes_list(context: GOptionContext, revert: boolean): void {
	for (const change of context.changes) {
		if (revert) {
			switch (change.argType) {
			case G_OPTION_ARG_NONE:
			case G_OPTION_ARG_INT:
			case G_OPTION_ARG_STRING:
			case G_OPTION_ARG_FILENAME:
			case G_OPTION_ARG_STRING_ARRAY:
			case G_OPTION_ARG_FILENAME_ARRAY:
			case G_OPTION_ARG_DOUBLE:
			case G_OPTION_ARG_INT64:
				change.argData.value = change.prev;
				break;
			default:
				throw Error('g_assert_not_reached: GOptionArg ' + change.argType);
			}
		}
	}

	context.changes = [];
}

// free_pending_nulls
function free_pending_nulls(context: GOptionContext, argv: (string | null)[] | null, performNulls: boolean): void {
	for (const n of context.pendingNulls) {
		if (performNulls && argv) {
			// copy back the short options
			if (n.value != null) argv[n.index] = '-' + n.value;
			else argv[n.index] = null;
		}
	}

	context.pendingNulls = [];
}

// platform_get_argv0: vibeOS has no /proc/self/cmdline for the guest program
function platform_get_argv0(): string | null {
	return null;
}

// g_option_context_parse: argc and argv are the C in/out pointers. On
// success the first argc.value elements of argv.value are the remaining
// arguments and the rest are null; on failure both are left unmodified.
export function g_option_context_parse(context: GOptionContext, argc: GOptionBox<number> | null,
	argv: GOptionBox<(string | null)[]> | null, error: GErrorRef | null): boolean {
	let i: number;
	let k: number;
	const runtime = context.runtime;

	// set program name
	if (!runtime.prgname) {
		let prgname: string | null;

		if (argc && argv && argc.value) prgname = g_path_get_basename(argv.value[0] as string);
		else prgname = platform_get_argv0();

		runtime.prgname = prgname ? prgname : '<unknown>';
	}

	fail: {
		// call pre-parse hooks
		for (const group of context.groups) {
			if (group.preParseFunc) {
				if (!group.preParseFunc(context, group, group.userData, error)) break fail;
			}
		}

		if (context.mainGroup && context.mainGroup.preParseFunc) {
			if (!context.mainGroup.preParseFunc(context, context.mainGroup, context.mainGroup.userData, error)) break fail;
		}

		if (argc && argv) {
			const av = argv.value;
			const ac = argc.value;
			let stopParsing = false;
			let hasUnknown = false;
			let separatorPos = 0;
			const idx: Index = { value: 0 };
			const parsed: Flag = { value: false };

			for (i = 1; i < ac; i++) {
				let arg: string;
				parsed.value = false;
				const current = av[i] as string;

				if (current[0] === '-' && current.length > 1 && !stopParsing) {
					if (current[1] === '-') {
						// -- option

						arg = current.slice(2);

						// '--' terminates list of arguments
						if (arg === '') {
							separatorPos = i;
							stopParsing = true;
							continue;
						}

						// handle help options
						if (context.helpEnabled) {
							if (arg === 'help') {
								print_help(context, true, null);
							} else if (arg === 'help-all') {
								print_help(context, false, null);
							} else if (arg.startsWith('help-')) {
								for (const group of context.groups) {
									if (arg.slice(5) === group.name) print_help(context, false, group);
								}
							}
						}

						idx.value = i;
						if (context.mainGroup &&
							!parse_long_option(context, context.mainGroup, idx, arg, false, av, ac, error, parsed)) break fail;
						i = idx.value;

						if (parsed.value) continue;

						// try the groups
						for (const group of context.groups) {
							idx.value = i;
							const ok = parse_long_option(context, group, idx, arg, false, av, ac, error, parsed);
							i = idx.value;
							if (!ok) break fail;

							if (parsed.value) break;
						}

						if (parsed.value) continue;

						// now look for --<group>-<option>
						const dash = arg.indexOf('-');
						if (dash > 0) {
							// try the groups
							for (const group of context.groups) {
								// strncmp (group->name, arg, dash - arg) also needs the group
								// name to be at least that long
								const name = group.name ?? '';
								if (name.length >= dash && name.slice(0, dash) === arg.slice(0, dash)) {
									idx.value = i;
									const ok = parse_long_option(context, group, idx, arg.slice(dash + 1), true, av, ac, error, parsed);
									i = idx.value;
									if (!ok) break fail;

									if (parsed.value) break;
								}
							}
						}

						if (context.ignoreUnknown) continue;
					} else {
						// short option
						const newI: Index = { value: i };
						const hasHEntry = context_has_h_entry(context);
						// goption.c walks bytes; only ASCII bytes can match a short
						// name, so walking code points gives the same result
						const chars = Array.from(current.slice(1));
						const nulledOut: boolean[] = chars.map(() => false);
						for (let j = 0; j < chars.length; j++) {
							if (context.helpEnabled && (chars[j] === '?' || (chars[j] === 'h' && !hasHEntry))) print_help(context, true, null);
							parsed.value = false;
							if (context.mainGroup &&
								!parse_short_option(context, context.mainGroup, i, newI, chars[j], av, ac, error, parsed)) break fail;
							if (!parsed.value) {
								// try the groups
								for (const group of context.groups) {
									if (!parse_short_option(context, group, i, newI, chars[j], av, ac, error, parsed)) break fail;
									if (parsed.value) break;
								}
							}

							if (context.ignoreUnknown && parsed.value) nulledOut[j] = true;
							else if (context.ignoreUnknown) continue;
							else if (!parsed.value) break;
							// !context->ignore_unknown && parsed
						}
						if (context.ignoreUnknown) {
							let newArg: string | null = null;
							for (let j = 0; j < chars.length; j++) {
								if (!nulledOut[j]) newArg = (newArg ?? '') + chars[j];
							}
							add_pending_null(context, i, newArg);
							i = newI.value;
						} else if (parsed.value) {
							add_pending_null(context, i, null);
							i = newI.value;
						}
					}

					if (!parsed.value) hasUnknown = true;

					if (!parsed.value && !context.ignoreUnknown) {
						g_set_error(error, G_OPTION_ERROR, G_OPTION_ERROR_UNKNOWN_OPTION,
							_('Unknown option ' + av[i]), runtime);
						break fail;
					}
				} else {
					if (context.strictPosix) stopParsing = true;

					// collect remaining args
					idx.value = i;
					if (context.mainGroup &&
						!parse_remaining_arg(context, context.mainGroup, idx, av, ac, error, parsed)) break fail;
					i = idx.value;

					if (!parsed.value && (hasUnknown || (av[i] as string)[0] === '-')) separatorPos = 0;
				}
			}

			if (separatorPos > 0) add_pending_null(context, separatorPos, null);
		}

		// call post-parse hooks
		for (const group of context.groups) {
			if (group.postParseFunc) {
				if (!group.postParseFunc(context, group, group.userData, error)) break fail;
			}
		}

		if (context.mainGroup && context.mainGroup.postParseFunc) {
			if (!context.mainGroup.postParseFunc(context, context.mainGroup, context.mainGroup.userData, error)) break fail;
		}

		if (argc && argv) {
			const av = argv.value;
			free_pending_nulls(context, av, true);

			for (i = 1; i < argc.value; i++) {
				for (k = i; k < argc.value; k++) if (av[k] != null) break;

				if (k > i) {
					k -= i;
					for (let j = i + k; j < argc.value; j++) {
						av[j - k] = av[j];
						av[j] = null;
					}
					argc.value -= k;
				}
			}
		}

		return true;
	}

	// call error hooks
	for (const group of context.groups) {
		if (group.errorFunc) group.errorFunc(context, group, group.userData, error);
	}

	if (context.mainGroup && context.mainGroup.errorFunc) {
		context.mainGroup.errorFunc(context, context.mainGroup, context.mainGroup.userData, error);
	}

	free_changes_list(context, true);
	free_pending_nulls(context, null, false);

	return false;
}

// g_option_group_new
export function g_option_group_new(name: string | null, description: string | null, helpDescription: string | null,
	userData: unknown, destroy: ((data: unknown) => void) | null): GOptionGroup {
	return {
		name,
		description,
		helpDescription,
		refCount: 1,
		destroyNotify: destroy,
		userData,
		translateFunc: null,
		translateNotify: null,
		translateData: null,
		entries: [],
		preParseFunc: null,
		postParseFunc: null,
		errorFunc: null,
	};
}

// g_option_group_free
export function g_option_group_free(group: GOptionGroup): void {
	g_option_group_unref(group);
}

// g_option_group_ref
export function g_option_group_ref(group: GOptionGroup): GOptionGroup {
	group.refCount++;

	return group;
}

// g_option_group_unref
export function g_option_group_unref(group: GOptionGroup): void {
	if (--group.refCount === 0) {
		group.entries = [];

		if (group.destroyNotify) group.destroyNotify(group.userData);

		if (group.translateNotify) group.translateNotify(group.translateData);
	}
}

function isAsciiPrint(c: string): boolean {
	const code = c.charCodeAt(0);
	return c.length === 1 && code >= 0x20 && code <= 0x7e;
}

// g_option_group_add_entries: entries are copied, so get_help() and the
// sanity fixes below never touch the caller's array
export function g_option_group_add_entries(group: GOptionGroup, entries: readonly GOptionEntry[], runtime: GOptionRuntime = defaultRuntime): void {
	const start = group.entries.length;
	for (const entry of entries) group.entries.push({ ...entry });

	for (let i = start; i < group.entries.length; i++) {
		const entry = group.entries[i];
		const c = entry.shortName;

		if (c === '-' || (c !== '' && !isAsciiPrint(c))) {
			runtime.warning('../glib/goption.c:2289: ignoring invalid short option \'' + c + '\' (' + c.charCodeAt(0) +
				') in entry ' + (group.name ?? '(null)') + ':' + entry.longName);
			entry.shortName = '';
		}

		if (entry.arg !== G_OPTION_ARG_NONE && (entry.flags & G_OPTION_FLAG_REVERSE) !== 0) {
			runtime.warning('../glib/goption.c:2297: ignoring reverse flag on option of arg-type ' + entry.arg +
				' in entry ' + (group.name ?? '(null)') + ':' + entry.longName);

			entry.flags &= ~G_OPTION_FLAG_REVERSE;
		}

		if (entry.arg !== G_OPTION_ARG_CALLBACK &&
			(entry.flags & (G_OPTION_FLAG_NO_ARG | G_OPTION_FLAG_OPTIONAL_ARG | G_OPTION_FLAG_FILENAME)) !== 0) {
			runtime.warning('../glib/goption.c:2306: ignoring no-arg, optional-arg or filename flags (' + entry.flags +
				') on option of arg-type ' + entry.arg + ' in entry ' + (group.name ?? '(null)') + ':' + entry.longName);

			entry.flags &= ~(G_OPTION_FLAG_NO_ARG | G_OPTION_FLAG_OPTIONAL_ARG | G_OPTION_FLAG_FILENAME);
		}
	}
}

// g_option_group_set_parse_hooks
export function g_option_group_set_parse_hooks(group: GOptionGroup, preParseFunc: GOptionParseFunc | null, postParseFunc: GOptionParseFunc | null): void {
	group.preParseFunc = preParseFunc;
	group.postParseFunc = postParseFunc;
}

// g_option_group_set_error_hook
export function g_option_group_set_error_hook(group: GOptionGroup, errorFunc: GOptionErrorFunc | null): void {
	group.errorFunc = errorFunc;
}

// g_option_group_set_translate_func
export function g_option_group_set_translate_func(group: GOptionGroup, func: GTranslateFunc | null, data: unknown,
	destroyNotify: ((data: unknown) => void) | null): void {
	if (group.translateNotify) group.translateNotify(group.translateData);

	group.translateFunc = func;
	group.translateData = data;
	group.translateNotify = destroyNotify;
}

// dgettext_swapped: g_dgettext under C.UTF-8 returns the msgid
function dgettext_swapped(msgid: string, _domainname: unknown): string {
	return msgid;
}

// g_option_group_set_translation_domain
export function g_option_group_set_translation_domain(group: GOptionGroup, domain: string | null): void {
	g_option_group_set_translate_func(group, dgettext_swapped, domain, null);
}

// g_option_context_set_translate_func
export function g_option_context_set_translate_func(context: GOptionContext, func: GTranslateFunc | null, data: unknown,
	destroyNotify: ((data: unknown) => void) | null): void {
	if (context.translateNotify) context.translateNotify(context.translateData);

	context.translateFunc = func;
	context.translateData = data;
	context.translateNotify = destroyNotify;
}

// g_option_context_set_translation_domain
export function g_option_context_set_translation_domain(context: GOptionContext, domain: string | null): void {
	g_option_context_set_translate_func(context, dgettext_swapped, domain, null);
}

// g_option_context_set_summary
export function g_option_context_set_summary(context: GOptionContext, summary: string | null): void {
	context.summary = summary;
}

// g_option_context_get_summary
export function g_option_context_get_summary(context: GOptionContext): string | null {
	return context.summary;
}

// g_option_context_set_description
export function g_option_context_set_description(context: GOptionContext, description: string | null): void {
	context.description = description;
}

// g_option_context_get_description
export function g_option_context_get_description(context: GOptionContext): string | null {
	return context.description;
}

// g_option_context_parse_strv: arguments.value is replaced by the remaining
// arguments on success. --help prints through the runtime and calls
// runtime.exit(0), which throws GOptionExit with the default runtimes.
export function g_option_context_parse_strv(context: GOptionContext, args: GOptionBox<string[] | null> | null, error: GErrorRef | null): boolean {
	context.strvMode = true;
	const argc: GOptionBox<number> = { value: args && args.value ? args.value.length : 0 };
	const argv: GOptionBox<(string | null)[]> | null = args ? { value: args.value ? args.value.slice() : [] } : null;
	try {
		const success = g_option_context_parse(context, argc, argv, error);
		if (success && args && args.value && argv) args.value = argv.value.slice(0, argc.value) as string[];
		return success;
	} finally {
		context.strvMode = false;
	}
}
