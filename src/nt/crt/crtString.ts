// Complete C99/C11/MSVC CRT string, wide-string, memory, multibyte, numeric
// conversion, and character classification implementations.

import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';
import {
	EINVAL,
	EILSEQ,
	ERANGE,
	STRUNCATE,
	readArg,
	readArgI32,
	readArgI64,
	readArgU64,
	returnCdecl,
	returnCdecl64,
	returnCdeclF64,
	type CrtRuntimeContext,
} from './crtTypes';

const _TRUNCATE = 0xffff_ffff;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const UINT32_MAX = 0xffff_ffff;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const UINT64_MAX = (1n << 64n) - 1n;

// =============================================================================
// Character classification helpers (C locale, ASCII + BMP wide)
// =============================================================================

function isSpaceC(c: number): boolean {
	return c === 0x20 || (c >= 0x09 && c <= 0x0d);
}
function isBlankC(c: number): boolean {
	return c === 0x20 || c === 0x09;
}
function isDigitC(c: number): boolean {
	return c >= 0x30 && c <= 0x39;
}
function isUpperC(c: number): boolean {
	return c >= 0x41 && c <= 0x5a;
}
function isLowerC(c: number): boolean {
	return c >= 0x61 && c <= 0x7a;
}
function isAlphaC(c: number): boolean {
	return isUpperC(c) || isLowerC(c);
}
function isAlnumC(c: number): boolean {
	return isAlphaC(c) || isDigitC(c);
}
function isXdigitC(c: number): boolean {
	return isDigitC(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}
function isPrintC(c: number): boolean {
	return c >= 0x20 && c <= 0x7e;
}
function isGraphC(c: number): boolean {
	return c >= 0x21 && c <= 0x7e;
}
function isCntrlC(c: number): boolean {
	return (c >= 0x00 && c <= 0x1f) || c === 0x7f;
}
function isPunctC(c: number): boolean {
	return isGraphC(c) && !isAlnumC(c);
}
function toLowerC(c: number): number {
	return isUpperC(c) ? c + 0x20 : c;
}
function toUpperC(c: number): number {
	return isLowerC(c) ? c - 0x20 : c;
}
function toWLowerC(c: number): number {
	if (c >= 0x41 && c <= 0x5a) return c + 0x20;
	if (c >= 0xc0 && c <= 0xde && c !== 0xd7) return c + 0x20;
	return c;
}
function toWUpperC(c: number): number {
	if (c >= 0x61 && c <= 0x7a) return c - 0x20;
	if (c >= 0xe0 && c <= 0xfe && c !== 0xf7) return c - 0x20;
	return c;
}

// =============================================================================
// Low-level GuestMemory string helpers
// =============================================================================

function cStrLen(mem: GuestMemory, ptr: number, maxLen = 0x1000_0000): number {
	if (ptr === 0) return 0;
	let n = 0;
	while (n < maxLen && mem.readU8((ptr + n) >>> 0) !== 0) n++;
	return n;
}

function wStrLen(mem: GuestMemory, ptr: number, maxLen = 0x0800_0000): number {
	if (ptr === 0) return 0;
	let n = 0;
	while (n < maxLen && mem.readU16((ptr + n * 2) >>> 0) !== 0) n++;
	return n;
}

function readNarrowBytes(mem: GuestMemory, ptr: number, len: number): Uint8Array {
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		out[i] = mem.readU8((ptr + i) >>> 0);
	}
	return out;
}

function writeNarrowBytes(mem: GuestMemory, ptr: number, bytes: Uint8Array, nullTerminate: boolean): void {
	for (let i = 0; i < bytes.length; i++) {
		mem.writeU8((ptr + i) >>> 0, bytes[i]);
	}
	if (nullTerminate) {
		mem.writeU8((ptr + bytes.length) >>> 0, 0);
	}
}

function readWideUnits(mem: GuestMemory, ptr: number, len: number): Uint16Array {
	const out = new Uint16Array(len);
	for (let i = 0; i < len; i++) {
		out[i] = mem.readU16((ptr + i * 2) >>> 0);
	}
	return out;
}

function writeWideUnits(mem: GuestMemory, ptr: number, units: Uint16Array, nullTerminate: boolean): void {
	for (let i = 0; i < units.length; i++) {
		mem.writeU16((ptr + i * 2) >>> 0, units[i]);
	}
	if (nullTerminate) {
		mem.writeU16((ptr + units.length * 2) >>> 0, 0);
	}
}

function digitValue(c: number): number {
	if (c >= 0x30 && c <= 0x39) return c - 0x30;
	if (c >= 0x41 && c <= 0x5a) return c - 0x41 + 10;
	if (c >= 0x61 && c <= 0x7a) return c - 0x61 + 10;
	return -1;
}

export interface ParsedIntResult {
	value: bigint;
	endIndex: number;
	overflow: boolean;
	negative: boolean;
}

export function parseIntCoreTs(
	getChar: (i: number) => number,
	baseArg: number,
	signed: boolean,
	minVal: bigint,
	maxVal: bigint,
): ParsedIntResult {
	let i = 0;
	while (isSpaceC(getChar(i))) i++;

	let negative = false;
	const signCh = getChar(i);
	if (signCh === 0x2d) {
		negative = true;
		i++;
	} else if (signCh === 0x2b) {
		i++;
	}

	let base = baseArg;
	if (base === 0) {
		if (getChar(i) === 0x30) {
			const next = getChar(i + 1);
			if (next === 0x78 || next === 0x58) {
				base = 16;
				i += 2;
			} else {
				base = 8;
			}
		} else {
			base = 10;
		}
	} else if (base === 16 && getChar(i) === 0x30 && (getChar(i + 1) === 0x78 || getChar(i + 1) === 0x58)) {
		if (digitValue(getChar(i + 2)) >= 0 && digitValue(getChar(i + 2)) < 16) {
			i += 2;
		}
	}

	if (base < 2 || base > 36) {
		return { value: 0n, endIndex: 0, overflow: false, negative: false };
	}

	const startDigits = i;
	const bBase = BigInt(base);
	let acc = 0n;
	let overflow = false;

	while (true) {
		const d = digitValue(getChar(i));
		if (d < 0 || d >= base) break;
		acc = acc * bBase + BigInt(d);
		if (acc > UINT64_MAX) {
			overflow = true;
			acc = UINT64_MAX;
		}
		i++;
	}

	if (i === startDigits) {
		// Handle "0x" followed by non-hex: endptr points to 'x', value is 0
		if (base === 16 && i >= 2 && getChar(i - 2) === 0x30 && (getChar(i - 1) === 0x78 || getChar(i - 1) === 0x58)) {
			return { value: 0n, endIndex: i - 1, overflow: false, negative: false };
		}
		return { value: 0n, endIndex: 0, overflow: false, negative: false };
	}

	if (signed) {
		const signedVal = negative ? -acc : acc;
		if (overflow || signedVal > maxVal) {
			return { value: negative ? minVal : maxVal, endIndex: i, overflow: true, negative };
		}
		if (signedVal < minVal) {
			return { value: minVal, endIndex: i, overflow: true, negative };
		}
		return { value: signedVal, endIndex: i, overflow: false, negative };
	}

	// Unsigned
	if (overflow || acc > maxVal) {
		return { value: maxVal, endIndex: i, overflow: true, negative };
	}
	const uVal = negative ? (maxVal + 1n - acc) & maxVal : acc;
	return { value: uVal, endIndex: i, overflow: false, negative };
}

export function parseFloatCoreTs(getChar: (i: number) => number): { value: number; endIndex: number; overflow: boolean } {
	let i = 0;
	while (isSpaceC(getChar(i))) i++;

	let str = '';
	const sign = getChar(i);
	if (sign === 0x2d || sign === 0x2b) {
		str += String.fromCharCode(sign);
		i++;
	}

	// Check INF / INFINITY / NAN
	const c0 = toLowerC(getChar(i));
	const c1 = toLowerC(getChar(i + 1));
	const c2 = toLowerC(getChar(i + 2));
	if (c0 === 0x69 && c1 === 0x6e && c2 === 0x66) {
		let end = i + 3;
		const rest = 'inity';
		let matchFull = true;
		for (let k = 0; k < rest.length; k++) {
			if (toLowerC(getChar(i + 3 + k)) !== rest.charCodeAt(k)) {
				matchFull = false;
				break;
			}
		}
		if (matchFull) end = i + 8;
		return { value: sign === 0x2d ? -Infinity : Infinity, endIndex: end, overflow: false };
	}
	if (c0 === 0x6e && c1 === 0x61 && c2 === 0x6e) {
		let end = i + 3;
		if (getChar(end) === 0x28) {
			let j = end + 1;
			while (getChar(j) !== 0 && getChar(j) !== 0x29) j++;
			if (getChar(j) === 0x29) end = j + 1;
		}
		return { value: NaN, endIndex: end, overflow: false };
	}

	let hasDigits = false;
	while (isDigitC(getChar(i))) {
		str += String.fromCharCode(getChar(i));
		hasDigits = true;
		i++;
	}
	if (getChar(i) === 0x2e) {
		str += '.';
		i++;
		while (isDigitC(getChar(i))) {
			str += String.fromCharCode(getChar(i));
			hasDigits = true;
			i++;
		}
	}
	if (!hasDigits) {
		return { value: 0, endIndex: 0, overflow: false };
	}

	const expCh = getChar(i);
	if (expCh === 0x65 || expCh === 0x45) {
		let j = i + 1;
		let expStr = 'e';
		const esign = getChar(j);
		if (esign === 0x2d || esign === 0x2b) {
			expStr += String.fromCharCode(esign);
			j++;
		}
		let expDigits = false;
		while (isDigitC(getChar(j))) {
			expStr += String.fromCharCode(getChar(j));
			expDigits = true;
			j++;
		}
		if (expDigits) {
			str += expStr;
			i = j;
		}
	}

	const val = Number(str);
	const overflow = !Number.isFinite(val);
	return { value: val, endIndex: i, overflow };
}


// Rust/WASM number conversion (rust/crates/vibe-crt-num). Default ON: initialized
// by ensureOsWasmModulesInitialized() (awaited before guest execution on the main
// thread via createMainThreadHleKernel and in the HRT worker before kernel creation).
// Opt out with VIBE_CRT_NUM_WASM=0 or globalThis.VIBE_CRT_NUM_WASM = false.
// Early synchronous callers before init resolves deterministically fall back to
// parseIntCoreTs/parseFloatCoreTs above.
export interface CrtNumWasmImpl {
	parseInt(bytes: Uint8Array, base: number, signed: boolean, bits: 32 | 64): ParsedIntResult;
	parseFloat(bytes: Uint8Array): { value: number; endIndex: number; overflow: boolean };
}
let crtNumWasm: CrtNumWasmImpl | null = null;
export function setCrtNumWasm(impl: CrtNumWasmImpl | null): void {
	crtNumWasm = impl;
}
export function isCrtNumWasmInstalled(): boolean {
	return crtNumWasm !== null;
}
function snapshotCString(getChar: (i: number) => number): Uint8Array {
	const out: number[] = [];
	for (let i = 0; i < 0x10000; i++) {
		const c = getChar(i);
		if (c === 0) break;
		out.push(c);
	}
	return Uint8Array.from(out);
}

function parseIntCore(
	getChar: (i: number) => number,
	baseArg: number,
	signed: boolean,
	minVal: bigint,
	maxVal: bigint,
): ParsedIntResult {
	if (crtNumWasm !== null && (maxVal === INT32_MAX_N || maxVal === UINT32_MAX_N || maxVal === INT64_MAX || maxVal === UINT64_MAX)) {
		const bits = maxVal === INT32_MAX_N || maxVal === UINT32_MAX_N ? 32 : 64;
		return crtNumWasm.parseInt(snapshotCString(getChar), baseArg, signed, bits);
	}
	return parseIntCoreTs(getChar, baseArg, signed, minVal, maxVal);
}

function parseFloatCore(getChar: (i: number) => number): { value: number; endIndex: number; overflow: boolean } {
	if (crtNumWasm !== null) return crtNumWasm.parseFloat(snapshotCString(getChar));
	return parseFloatCoreTs(getChar);
}
const INT32_MAX_N = BigInt(INT32_MAX);
const UINT32_MAX_N = BigInt(UINT32_MAX);

export function formatIntRadix(val: bigint, radix: number, signed: boolean): string {
	if (radix < 2 || radix > 36) return '';
	if (signed && val < 0n && radix === 10) {
		return '-' + (-val).toString(10);
	}
	const u = val < 0n ? BigInt.asUintN(64, val) : val;
	return u.toString(radix);
}

// =============================================================================
// Exported list of supported string/memory/ctype CRT function names
// =============================================================================

export const CRT_STRING_FUNCTIONS: readonly string[] = [
	// Memory
	'memcpy', 'memcpy_s', 'memmove', 'memmove_s', 'memset', 'memcmp', 'memchr', '_memicmp', '_memccpy',
	'wmemcpy', 'wmemcpy_s', 'wmemmove', 'wmemmove_s', 'wmemset', 'wmemcmp', 'wmemchr',
	// Narrow string
	'strlen', 'strnlen', 'strnlen_s',
	'strcpy', 'strcpy_s', 'strncpy', 'strncpy_s',
	'strcat', 'strcat_s', 'strncat', 'strncat_s',
	'strcmp', '_tcscmp', 'strncmp', '_stricmp', 'stricmp', '_strcmpi', 'strcmpi', '_strnicmp', 'strnicmp',
	'strchr', 'strrchr', 'strstr', 'strpbrk', 'strspn', 'strcspn',
	'strtok', 'strtok_s', '_strdup', 'strdup',
	'_strlwr', '_strlwr_s', '_strupr', '_strupr_s', '_strrev', '_strset', '_strnset',
	// Wide string
	'wcslen', 'wcsnlen', 'wcsnlen_s',
	'wcscpy', 'wcscpy_s', 'wcsncpy', 'wcsncpy_s',
	'wcscat', 'wcscat_s', 'wcsncat', 'wcsncat_s',
	'wcscmp', 'wcsncmp', '_wcsicmp', 'wcsicmp', '_wcsnicmp', 'wcsnicmp',
	'wcschr', 'wcsrchr', 'wcsstr', 'wcspbrk', 'wcsspn', 'wcscspn',
	'wcstok', 'wcstok_s', '_wcsdup', 'wcsdup',
	'_wcslwr', '_wcslwr_s', '_wcsupr', '_wcsupr_s', '_wcsrev', '_wcsset', '_wcsnset',
	// Conversions
	'strtol', 'strtoul', 'strtoll', 'strtoull', '_strtoi64', '_strtoui64',
	'strtod', 'strtof', 'strtold',
	'wcstol', 'wcstoul', 'wcstoll', 'wcstoull', '_wcstoi64', '_wcstoui64',
	'wcstod', 'wcstof', 'wcstold',
	'atoi', 'atol', 'atoll', '_atoi64', 'atof',
	'_wtoi', '_wtol', '_wtoll', '_wtoi64', '_wtof',
	'_itoa', 'itoa', '_itoa_s', '_itow', '_itow_s',
	'_ltoa', '_ltoa_s', '_ltow', '_ltow_s',
	'_ultoa', '_ultoa_s', '_ultow', '_ultow_s',
	'_i64toa', '_i64toa_s', '_i64tow', '_i64tow_s',
	'_ui64toa', '_ui64toa_s', '_ui64tow', '_ui64tow_s',
	// Multibyte / Wide
	'mbstowcs', 'mbstowcs_s', 'wcstombs', 'wcstombs_s',
	'mbtowc', 'wctomb', 'wctomb_s', 'mblen', 'mbrtowc', 'wcrtomb', 'btowc', 'wctob',
	// Ctype narrow & wide
	'tolower', 'toupper', '_tolower', '_toupper', 'towlower', 'towupper',
	'isalpha', 'isdigit', 'isalnum', 'isspace', 'isxdigit', 'isupper', 'islower',
	'isprint', 'ispunct', 'isgraph', 'isblank', 'iscntrl', '__isascii', 'isascii', '__toascii', 'toascii',
	'iswalpha', 'iswdigit', 'iswspace', 'iswalnum', 'iswxdigit', 'iswupper', 'iswlower',
	'iswprint', 'iswpunct', 'iswgraph', 'iswblank', 'iswcntrl', 'iswascii', 'iswctype',
];

// =============================================================================
// Dispatcher
// =============================================================================

export function dispatchCrtString(ctx: CrtRuntimeContext, cpu: X86Cpu, fn: string): boolean {
	const mem = ctx.mem;

	switch (fn) {
		// ---------------------------------------------------------------------
		// Memory functions (byte + wide)
		// ---------------------------------------------------------------------
		case 'memcpy':
		case 'memmove': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			if (count > 0 && dst !== 0 && src !== 0 && dst !== src) {
				const buf = mem.readBytes(src, count);
				mem.writeBytes(dst, buf);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'memcpy_s':
		case 'memmove_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			const count = readArg(cpu, mem, 3);
			if (count === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (dst === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (src === 0 || count > destsz) {
				if (destsz > 0) {
					mem.writeBytes(dst, new Uint8Array(destsz));
				}
				const err = src === 0 ? EINVAL : ERANGE;
				ctx.setErrno(err);
				returnCdecl(cpu, mem, err);
				return true;
			}
			const buf = mem.readBytes(src, count);
			mem.writeBytes(dst, buf);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'memset': {
			const dst = readArg(cpu, mem, 0);
			const val = readArg(cpu, mem, 1) & 0xff;
			const count = readArg(cpu, mem, 2);
			if (count > 0 && dst !== 0) {
				const buf = new Uint8Array(count);
				buf.fill(val);
				mem.writeBytes(dst, buf);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'memcmp': {
			const p1 = readArg(cpu, mem, 0);
			const p2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = mem.readU8((p1 + i) >>> 0);
				const b = mem.readU8((p2 + i) >>> 0);
				if (a !== b) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case '_memicmp': {
			const p1 = readArg(cpu, mem, 0);
			const p2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = toLowerC(mem.readU8((p1 + i) >>> 0));
				const b = toLowerC(mem.readU8((p2 + i) >>> 0));
				if (a !== b) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case 'memchr': {
			const ptr = readArg(cpu, mem, 0);
			const target = readArg(cpu, mem, 1) & 0xff;
			const count = readArg(cpu, mem, 2);
			let found = 0;
			for (let i = 0; i < count; i++) {
				if (mem.readU8((ptr + i) >>> 0) === target) {
					found = (ptr + i) >>> 0;
					break;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case '_memccpy': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const stop = readArg(cpu, mem, 2) & 0xff;
			const count = readArg(cpu, mem, 3);
			let res = 0;
			for (let i = 0; i < count; i++) {
				const b = mem.readU8((src + i) >>> 0);
				mem.writeU8((dst + i) >>> 0, b);
				if (b === stop) {
					res = (dst + i + 1) >>> 0;
					break;
				}
			}
			returnCdecl(cpu, mem, res);
			return true;
		}

		case 'wmemcpy':
		case 'wmemmove': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			if (count > 0 && dst !== 0 && src !== 0 && dst !== src) {
				const buf = mem.readBytes(src, count * 2);
				mem.writeBytes(dst, buf);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'wmemcpy_s':
		case 'wmemmove_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			const count = readArg(cpu, mem, 3);
			if (count === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (dst === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (src === 0 || count > destsz) {
				if (destsz > 0) mem.writeBytes(dst, new Uint8Array(destsz * 2));
				const err = src === 0 ? EINVAL : ERANGE;
				ctx.setErrno(err);
				returnCdecl(cpu, mem, err);
				return true;
			}
			mem.writeBytes(dst, mem.readBytes(src, count * 2));
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'wmemset': {
			const dst = readArg(cpu, mem, 0);
			const wc = readArg(cpu, mem, 1) & 0xffff;
			const count = readArg(cpu, mem, 2);
			for (let i = 0; i < count; i++) {
				mem.writeU16((dst + i * 2) >>> 0, wc);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'wmemcmp': {
			const p1 = readArg(cpu, mem, 0);
			const p2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = mem.readU16((p1 + i * 2) >>> 0);
				const b = mem.readU16((p2 + i * 2) >>> 0);
				if (a !== b) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case 'wmemchr': {
			const ptr = readArg(cpu, mem, 0);
			const target = readArg(cpu, mem, 1) & 0xffff;
			const count = readArg(cpu, mem, 2);
			let found = 0;
			for (let i = 0; i < count; i++) {
				if (mem.readU16((ptr + i * 2) >>> 0) === target) {
					found = (ptr + i * 2) >>> 0;
					break;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		// ---------------------------------------------------------------------
		// Narrow string functions
		// ---------------------------------------------------------------------
		case 'strlen': {
			returnCdecl(cpu, mem, cStrLen(mem, readArg(cpu, mem, 0)));
			return true;
		}

		case 'strnlen':
		case 'strnlen_s': {
			const s = readArg(cpu, mem, 0);
			const maxLen = readArg(cpu, mem, 1);
			returnCdecl(cpu, mem, s === 0 ? 0 : cStrLen(mem, s, maxLen));
			return true;
		}

		case 'strcpy': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const len = cStrLen(mem, src);
			writeNarrowBytes(mem, dst, readNarrowBytes(mem, src, len), true);
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'strcpy_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (src === 0) {
				mem.writeU8(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const len = cStrLen(mem, src, destsz);
			if (len >= destsz) {
				mem.writeU8(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			writeNarrowBytes(mem, dst, readNarrowBytes(mem, src, len), true);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'strncpy': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let hitNull = false;
			for (let i = 0; i < count; i++) {
				const b = hitNull ? 0 : mem.readU8((src + i) >>> 0);
				if (b === 0) hitNull = true;
				mem.writeU8((dst + i) >>> 0, b);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'strncpy_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			const count = readArg(cpu, mem, 3);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (count === 0) {
				mem.writeU8(dst, 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (src === 0) {
				mem.writeU8(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const truncate = count === _TRUNCATE;
			const maxCopy = truncate ? destsz - 1 : Math.min(count, destsz);
			const srcLen = cStrLen(mem, src, maxCopy + 1);
			if (!truncate && srcLen >= destsz && count >= destsz) {
				mem.writeU8(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			const copyLen = truncate ? Math.min(srcLen, destsz - 1) : Math.min(srcLen, count);
			if (copyLen >= destsz) {
				mem.writeU8(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			writeNarrowBytes(mem, dst, readNarrowBytes(mem, src, copyLen), true);
			if (truncate && srcLen > destsz - 1) {
				returnCdecl(cpu, mem, STRUNCATE);
				return true;
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'strcat': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const dstLen = cStrLen(mem, dst);
			const srcLen = cStrLen(mem, src);
			writeNarrowBytes(mem, (dst + dstLen) >>> 0, readNarrowBytes(mem, src, srcLen), true);
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'strcat_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (src === 0) {
				mem.writeU8(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const dstLen = cStrLen(mem, dst, destsz);
			if (dstLen >= destsz) {
				mem.writeU8(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const srcLen = cStrLen(mem, src, destsz - dstLen);
			if (dstLen + srcLen >= destsz) {
				mem.writeU8(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			writeNarrowBytes(mem, (dst + dstLen) >>> 0, readNarrowBytes(mem, src, srcLen), true);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'strncat': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			const dstLen = cStrLen(mem, dst);
			const srcLen = cStrLen(mem, src, count);
			writeNarrowBytes(mem, (dst + dstLen) >>> 0, readNarrowBytes(mem, src, srcLen), true);
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'strncat_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			const count = readArg(cpu, mem, 3);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (count === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (src === 0) {
				mem.writeU8(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const dstLen = cStrLen(mem, dst, destsz);
			if (dstLen >= destsz) {
				mem.writeU8(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const avail = destsz - dstLen - 1;
			const truncate = count === _TRUNCATE;
			const srcLen = cStrLen(mem, src, truncate ? avail + 1 : count);
			if (!truncate && srcLen > avail) {
				mem.writeU8(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			const copyLen = Math.min(srcLen, avail);
			writeNarrowBytes(mem, (dst + dstLen) >>> 0, readNarrowBytes(mem, src, copyLen), true);
			if (truncate && srcLen > avail) {
				returnCdecl(cpu, mem, STRUNCATE);
				return true;
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'strcmp':
		case '_tcscmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			let i = 0;
			let diff = 0;
			while (true) {
				const a = mem.readU8((s1 + i) >>> 0);
				const b = mem.readU8((s2 + i) >>> 0);
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
				i++;
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case 'strncmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = mem.readU8((s1 + i) >>> 0);
				const b = mem.readU8((s2 + i) >>> 0);
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case '_stricmp':
		case 'stricmp':
		case '_strcmpi':
		case 'strcmpi': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			let i = 0;
			let diff = 0;
			while (true) {
				const a = toLowerC(mem.readU8((s1 + i) >>> 0));
				const b = toLowerC(mem.readU8((s2 + i) >>> 0));
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
				i++;
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case '_strnicmp':
		case 'strnicmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = toLowerC(mem.readU8((s1 + i) >>> 0));
				const b = toLowerC(mem.readU8((s2 + i) >>> 0));
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case 'strchr': {
			const s = readArg(cpu, mem, 0);
			const ch = readArg(cpu, mem, 1) & 0xff;
			let found = 0;
			if (s !== 0) {
				let i = 0;
				while (true) {
					const b = mem.readU8((s + i) >>> 0);
					if (b === ch) {
						found = (s + i) >>> 0;
						break;
					}
					if (b === 0) break;
					i++;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'strrchr': {
			const s = readArg(cpu, mem, 0);
			const ch = readArg(cpu, mem, 1) & 0xff;
			let found = 0;
			if (s !== 0) {
				let i = 0;
				while (true) {
					const b = mem.readU8((s + i) >>> 0);
					if (b === ch) found = (s + i) >>> 0;
					if (b === 0) break;
					i++;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'strstr': {
			const hay = readArg(cpu, mem, 0);
			const needle = readArg(cpu, mem, 1);
			if (hay === 0 || needle === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const nLen = cStrLen(mem, needle);
			if (nLen === 0) {
				returnCdecl(cpu, mem, hay);
				return true;
			}
			const hLen = cStrLen(mem, hay);
			const hBytes = readNarrowBytes(mem, hay, hLen);
			const nBytes = readNarrowBytes(mem, needle, nLen);
			let found = 0;
			for (let i = 0; i <= hLen - nLen; i++) {
				let match = true;
				for (let j = 0; j < nLen; j++) {
					if (hBytes[i + j] !== nBytes[j]) {
						match = false;
						break;
					}
				}
				if (match) {
					found = (hay + i) >>> 0;
					break;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'strpbrk': {
			const s = readArg(cpu, mem, 0);
			const accept = readArg(cpu, mem, 1);
			const set = new Set<number>();
			const aLen = cStrLen(mem, accept);
			for (let i = 0; i < aLen; i++) set.add(mem.readU8((accept + i) >>> 0));
			let found = 0;
			let i = 0;
			while (true) {
				const b = mem.readU8((s + i) >>> 0);
				if (b === 0) break;
				if (set.has(b)) {
					found = (s + i) >>> 0;
					break;
				}
				i++;
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'strspn': {
			const s = readArg(cpu, mem, 0);
			const accept = readArg(cpu, mem, 1);
			const set = new Set<number>();
			const aLen = cStrLen(mem, accept);
			for (let i = 0; i < aLen; i++) set.add(mem.readU8((accept + i) >>> 0));
			let i = 0;
			while (true) {
				const b = mem.readU8((s + i) >>> 0);
				if (b === 0 || !set.has(b)) break;
				i++;
			}
			returnCdecl(cpu, mem, i);
			return true;
		}

		case 'strcspn': {
			const s = readArg(cpu, mem, 0);
			const reject = readArg(cpu, mem, 1);
			const set = new Set<number>();
			const rLen = cStrLen(mem, reject);
			for (let i = 0; i < rLen; i++) set.add(mem.readU8((reject + i) >>> 0));
			let i = 0;
			while (true) {
				const b = mem.readU8((s + i) >>> 0);
				if (b === 0 || set.has(b)) break;
				i++;
			}
			returnCdecl(cpu, mem, i);
			return true;
		}

		case 'strtok':
		case 'strtok_s': {
			const strArg = readArg(cpu, mem, 0);
			const delimArg = readArg(cpu, mem, 1);
			const contextPtr = fn === 'strtok_s' ? readArg(cpu, mem, 2) : 0;

			if (fn === 'strtok_s' && (delimArg === 0 || contextPtr === 0)) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			let p = strArg !== 0 ? strArg : (fn === 'strtok_s' ? mem.readU32(contextPtr) : ctx.getStrtokState());
			if (p === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}

			const delims = new Set<number>();
			const dLen = cStrLen(mem, delimArg);
			for (let i = 0; i < dLen; i++) delims.add(mem.readU8((delimArg + i) >>> 0));

			// Skip leading delimiters
			while (true) {
				const b = mem.readU8(p);
				if (b === 0) {
					if (fn === 'strtok_s') mem.writeU32(contextPtr, 0);
					else ctx.setStrtokState(0);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				if (!delims.has(b)) break;
				p = (p + 1) >>> 0;
			}

			const tokenStart = p;
			while (true) {
				const b = mem.readU8(p);
				if (b === 0) {
					if (fn === 'strtok_s') mem.writeU32(contextPtr, p);
					else ctx.setStrtokState(0);
					break;
				}
				if (delims.has(b)) {
					mem.writeU8(p, 0);
					const next = (p + 1) >>> 0;
					if (fn === 'strtok_s') mem.writeU32(contextPtr, next);
					else ctx.setStrtokState(next);
					break;
				}
				p = (p + 1) >>> 0;
			}
			returnCdecl(cpu, mem, tokenStart);
			return true;
		}

		case '_strdup':
		case 'strdup': {
			const src = readArg(cpu, mem, 0);
			if (src === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const len = cStrLen(mem, src);
			const dst = mem.heapAlloc(len + 1, false);
			if (dst !== 0) {
				writeNarrowBytes(mem, dst, readNarrowBytes(mem, src, len), true);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case '_strlwr':
		case '_strupr': {
			const s = readArg(cpu, mem, 0);
			const upper = fn === '_strupr';
			if (s !== 0) {
				let i = 0;
				while (true) {
					const b = mem.readU8((s + i) >>> 0);
					if (b === 0) break;
					mem.writeU8((s + i) >>> 0, upper ? toUpperC(b) : toLowerC(b));
					i++;
				}
			}
			returnCdecl(cpu, mem, s);
			return true;
		}

		case '_strlwr_s':
		case '_strupr_s': {
			const s = readArg(cpu, mem, 0);
			const sz = readArg(cpu, mem, 1);
			const upper = fn === '_strupr_s';
			if (s === 0 || sz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const len = cStrLen(mem, s, sz);
			if (len >= sz) {
				mem.writeU8(s, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			for (let i = 0; i < len; i++) {
				const b = mem.readU8((s + i) >>> 0);
				mem.writeU8((s + i) >>> 0, upper ? toUpperC(b) : toLowerC(b));
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_strrev': {
			const s = readArg(cpu, mem, 0);
			if (s !== 0) {
				const len = cStrLen(mem, s);
				for (let i = 0; i < (len >>> 1); i++) {
					const j = len - 1 - i;
					const a = mem.readU8((s + i) >>> 0);
					const b = mem.readU8((s + j) >>> 0);
					mem.writeU8((s + i) >>> 0, b);
					mem.writeU8((s + j) >>> 0, a);
				}
			}
			returnCdecl(cpu, mem, s);
			return true;
		}

		case '_strset':
		case '_strnset': {
			const s = readArg(cpu, mem, 0);
			const ch = readArg(cpu, mem, 1) & 0xff;
			const max = fn === '_strnset' ? readArg(cpu, mem, 2) : 0x1000_0000;
			if (s !== 0) {
				let i = 0;
				while (i < max && mem.readU8((s + i) >>> 0) !== 0) {
					mem.writeU8((s + i) >>> 0, ch);
					i++;
				}
			}
			returnCdecl(cpu, mem, s);
			return true;
		}

		// ---------------------------------------------------------------------
		// Wide string functions
		// ---------------------------------------------------------------------
		case 'wcslen': {
			returnCdecl(cpu, mem, wStrLen(mem, readArg(cpu, mem, 0)));
			return true;
		}

		case 'wcsnlen':
		case 'wcsnlen_s': {
			const s = readArg(cpu, mem, 0);
			const maxLen = readArg(cpu, mem, 1);
			returnCdecl(cpu, mem, s === 0 ? 0 : wStrLen(mem, s, maxLen));
			return true;
		}

		case 'wcscpy': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const len = wStrLen(mem, src);
			writeWideUnits(mem, dst, readWideUnits(mem, src, len), true);
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'wcscpy_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (src === 0) {
				mem.writeU16(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const len = wStrLen(mem, src, destsz);
			if (len >= destsz) {
				mem.writeU16(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			writeWideUnits(mem, dst, readWideUnits(mem, src, len), true);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'wcsncpy': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let hitNull = false;
			for (let i = 0; i < count; i++) {
				const w = hitNull ? 0 : mem.readU16((src + i * 2) >>> 0);
				if (w === 0) hitNull = true;
				mem.writeU16((dst + i * 2) >>> 0, w);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'wcsncpy_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			const count = readArg(cpu, mem, 3);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (count === 0) {
				mem.writeU16(dst, 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (src === 0) {
				mem.writeU16(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const truncate = count === _TRUNCATE;
			const maxCopy = truncate ? destsz - 1 : Math.min(count, destsz);
			const srcLen = wStrLen(mem, src, maxCopy + 1);
			if (!truncate && srcLen >= destsz && count >= destsz) {
				mem.writeU16(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			const copyLen = truncate ? Math.min(srcLen, destsz - 1) : Math.min(srcLen, count);
			if (copyLen >= destsz) {
				mem.writeU16(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			writeWideUnits(mem, dst, readWideUnits(mem, src, copyLen), true);
			if (truncate && srcLen > destsz - 1) {
				returnCdecl(cpu, mem, STRUNCATE);
				return true;
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'wcscat': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const dstLen = wStrLen(mem, dst);
			const srcLen = wStrLen(mem, src);
			writeWideUnits(mem, (dst + dstLen * 2) >>> 0, readWideUnits(mem, src, srcLen), true);
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'wcscat_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (src === 0) {
				mem.writeU16(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const dstLen = wStrLen(mem, dst, destsz);
			if (dstLen >= destsz) {
				mem.writeU16(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const srcLen = wStrLen(mem, src, destsz - dstLen);
			if (dstLen + srcLen >= destsz) {
				mem.writeU16(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			writeWideUnits(mem, (dst + dstLen * 2) >>> 0, readWideUnits(mem, src, srcLen), true);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'wcsncat': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			const dstLen = wStrLen(mem, dst);
			const srcLen = wStrLen(mem, src, count);
			writeWideUnits(mem, (dst + dstLen * 2) >>> 0, readWideUnits(mem, src, srcLen), true);
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case 'wcsncat_s': {
			const dst = readArg(cpu, mem, 0);
			const destsz = readArg(cpu, mem, 1);
			const src = readArg(cpu, mem, 2);
			const count = readArg(cpu, mem, 3);
			if (dst === 0 || destsz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			if (count === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (src === 0) {
				mem.writeU16(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const dstLen = wStrLen(mem, dst, destsz);
			if (dstLen >= destsz) {
				mem.writeU16(dst, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const avail = destsz - dstLen - 1;
			const truncate = count === _TRUNCATE;
			const srcLen = wStrLen(mem, src, truncate ? avail + 1 : count);
			if (!truncate && srcLen > avail) {
				mem.writeU16(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			const copyLen = Math.min(srcLen, avail);
			writeWideUnits(mem, (dst + dstLen * 2) >>> 0, readWideUnits(mem, src, copyLen), true);
			if (truncate && srcLen > avail) {
				returnCdecl(cpu, mem, STRUNCATE);
				return true;
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'wcscmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			let i = 0;
			let diff = 0;
			while (true) {
				const a = mem.readU16((s1 + i * 2) >>> 0);
				const b = mem.readU16((s2 + i * 2) >>> 0);
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
				i++;
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case 'wcsncmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = mem.readU16((s1 + i * 2) >>> 0);
				const b = mem.readU16((s2 + i * 2) >>> 0);
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case '_wcsicmp':
		case 'wcsicmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			let i = 0;
			let diff = 0;
			while (true) {
				const a = toWLowerC(mem.readU16((s1 + i * 2) >>> 0));
				const b = toWLowerC(mem.readU16((s2 + i * 2) >>> 0));
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
				i++;
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case '_wcsnicmp':
		case 'wcsnicmp': {
			const s1 = readArg(cpu, mem, 0);
			const s2 = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			let diff = 0;
			for (let i = 0; i < count; i++) {
				const a = toWLowerC(mem.readU16((s1 + i * 2) >>> 0));
				const b = toWLowerC(mem.readU16((s2 + i * 2) >>> 0));
				if (a !== b || a === 0) {
					diff = a - b;
					break;
				}
			}
			returnCdecl(cpu, mem, diff);
			return true;
		}

		case 'wcschr': {
			const s = readArg(cpu, mem, 0);
			const wc = readArg(cpu, mem, 1) & 0xffff;
			let found = 0;
			if (s !== 0) {
				let i = 0;
				while (true) {
					const w = mem.readU16((s + i * 2) >>> 0);
					if (w === wc) {
						found = (s + i * 2) >>> 0;
						break;
					}
					if (w === 0) break;
					i++;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'wcsrchr': {
			const s = readArg(cpu, mem, 0);
			const wc = readArg(cpu, mem, 1) & 0xffff;
			let found = 0;
			if (s !== 0) {
				let i = 0;
				while (true) {
					const w = mem.readU16((s + i * 2) >>> 0);
					if (w === wc) found = (s + i * 2) >>> 0;
					if (w === 0) break;
					i++;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'wcsstr': {
			const hay = readArg(cpu, mem, 0);
			const needle = readArg(cpu, mem, 1);
			if (hay === 0 || needle === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const nLen = wStrLen(mem, needle);
			if (nLen === 0) {
				returnCdecl(cpu, mem, hay);
				return true;
			}
			const hLen = wStrLen(mem, hay);
			const hUnits = readWideUnits(mem, hay, hLen);
			const nUnits = readWideUnits(mem, needle, nLen);
			let found = 0;
			for (let i = 0; i <= hLen - nLen; i++) {
				let match = true;
				for (let j = 0; j < nLen; j++) {
					if (hUnits[i + j] !== nUnits[j]) {
						match = false;
						break;
					}
				}
				if (match) {
					found = (hay + i * 2) >>> 0;
					break;
				}
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'wcspbrk': {
			const s = readArg(cpu, mem, 0);
			const accept = readArg(cpu, mem, 1);
			const set = new Set<number>();
			const aLen = wStrLen(mem, accept);
			for (let i = 0; i < aLen; i++) set.add(mem.readU16((accept + i * 2) >>> 0));
			let found = 0;
			let i = 0;
			while (true) {
				const w = mem.readU16((s + i * 2) >>> 0);
				if (w === 0) break;
				if (set.has(w)) {
					found = (s + i * 2) >>> 0;
					break;
				}
				i++;
			}
			returnCdecl(cpu, mem, found);
			return true;
		}

		case 'wcsspn': {
			const s = readArg(cpu, mem, 0);
			const accept = readArg(cpu, mem, 1);
			const set = new Set<number>();
			const aLen = wStrLen(mem, accept);
			for (let i = 0; i < aLen; i++) set.add(mem.readU16((accept + i * 2) >>> 0));
			let i = 0;
			while (true) {
				const w = mem.readU16((s + i * 2) >>> 0);
				if (w === 0 || !set.has(w)) break;
				i++;
			}
			returnCdecl(cpu, mem, i);
			return true;
		}

		case 'wcscspn': {
			const s = readArg(cpu, mem, 0);
			const reject = readArg(cpu, mem, 1);
			const set = new Set<number>();
			const rLen = wStrLen(mem, reject);
			for (let i = 0; i < rLen; i++) set.add(mem.readU16((reject + i * 2) >>> 0));
			let i = 0;
			while (true) {
				const w = mem.readU16((s + i * 2) >>> 0);
				if (w === 0 || set.has(w)) break;
				i++;
			}
			returnCdecl(cpu, mem, i);
			return true;
		}

		case 'wcstok':
		case 'wcstok_s': {
			const strArg = readArg(cpu, mem, 0);
			const delimArg = readArg(cpu, mem, 1);
			const contextPtr = fn === 'wcstok_s' ? readArg(cpu, mem, 2) : 0;

			if (fn === 'wcstok_s' && (delimArg === 0 || contextPtr === 0)) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}

			let p = strArg !== 0 ? strArg : (fn === 'wcstok_s' ? mem.readU32(contextPtr) : ctx.getWcstokState());
			if (p === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}

			const delims = new Set<number>();
			const dLen = wStrLen(mem, delimArg);
			for (let i = 0; i < dLen; i++) delims.add(mem.readU16((delimArg + i * 2) >>> 0));

			while (true) {
				const w = mem.readU16(p);
				if (w === 0) {
					if (fn === 'wcstok_s') mem.writeU32(contextPtr, 0);
					else ctx.setWcstokState(0);
					returnCdecl(cpu, mem, 0);
					return true;
				}
				if (!delims.has(w)) break;
				p = (p + 2) >>> 0;
			}

			const tokenStart = p;
			while (true) {
				const w = mem.readU16(p);
				if (w === 0) {
					if (fn === 'wcstok_s') mem.writeU32(contextPtr, p);
					else ctx.setWcstokState(0);
					break;
				}
				if (delims.has(w)) {
					mem.writeU16(p, 0);
					const next = (p + 2) >>> 0;
					if (fn === 'wcstok_s') mem.writeU32(contextPtr, next);
					else ctx.setWcstokState(next);
					break;
				}
				p = (p + 2) >>> 0;
			}
			returnCdecl(cpu, mem, tokenStart);
			return true;
		}

		case '_wcsdup':
		case 'wcsdup': {
			const src = readArg(cpu, mem, 0);
			if (src === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const len = wStrLen(mem, src);
			const dst = mem.heapAlloc((len + 1) * 2, false);
			if (dst !== 0) {
				writeWideUnits(mem, dst, readWideUnits(mem, src, len), true);
			}
			returnCdecl(cpu, mem, dst);
			return true;
		}

		case '_wcslwr':
		case '_wcsupr': {
			const s = readArg(cpu, mem, 0);
			const upper = fn === '_wcsupr';
			if (s !== 0) {
				let i = 0;
				while (true) {
					const w = mem.readU16((s + i * 2) >>> 0);
					if (w === 0) break;
					mem.writeU16((s + i * 2) >>> 0, upper ? toWUpperC(w) : toWLowerC(w));
					i++;
				}
			}
			returnCdecl(cpu, mem, s);
			return true;
		}

		case '_wcslwr_s':
		case '_wcsupr_s': {
			const s = readArg(cpu, mem, 0);
			const sz = readArg(cpu, mem, 1);
			const upper = fn === '_wcsupr_s';
			if (s === 0 || sz === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const len = wStrLen(mem, s, sz);
			if (len >= sz) {
				mem.writeU16(s, 0);
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			for (let i = 0; i < len; i++) {
				const w = mem.readU16((s + i * 2) >>> 0);
				mem.writeU16((s + i * 2) >>> 0, upper ? toWUpperC(w) : toWLowerC(w));
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_wcsrev': {
			const s = readArg(cpu, mem, 0);
			if (s !== 0) {
				const len = wStrLen(mem, s);
				for (let i = 0; i < (len >>> 1); i++) {
					const j = len - 1 - i;
					const a = mem.readU16((s + i * 2) >>> 0);
					const b = mem.readU16((s + j * 2) >>> 0);
					mem.writeU16((s + i * 2) >>> 0, b);
					mem.writeU16((s + j * 2) >>> 0, a);
				}
			}
			returnCdecl(cpu, mem, s);
			return true;
		}

		case '_wcsset':
		case '_wcsnset': {
			const s = readArg(cpu, mem, 0);
			const wc = readArg(cpu, mem, 1) & 0xffff;
			const max = fn === '_wcsnset' ? readArg(cpu, mem, 2) : 0x0800_0000;
			if (s !== 0) {
				let i = 0;
				while (i < max && mem.readU16((s + i * 2) >>> 0) !== 0) {
					mem.writeU16((s + i * 2) >>> 0, wc);
					i++;
				}
			}
			returnCdecl(cpu, mem, s);
			return true;
		}

		// ---------------------------------------------------------------------
		// String-to-number conversions (narrow & wide)
		// ---------------------------------------------------------------------
		case 'strtol':
		case 'strtoul': {
			const s = readArg(cpu, mem, 0);
			const endPtr = readArg(cpu, mem, 1);
			const base = readArgI32(cpu, mem, 2);
			const signed = fn === 'strtol';
			const res = parseIntCore(
				(i) => mem.readU8((s + i) >>> 0),
				base,
				signed,
				BigInt(INT32_MIN),
				BigInt(signed ? INT32_MAX : UINT32_MAX),
			);
			if (res.overflow) ctx.setErrno(ERANGE);
			if (endPtr !== 0) mem.writeU32(endPtr, (s + res.endIndex) >>> 0);
			returnCdecl(cpu, mem, Number(res.value & 0xffff_ffffn));
			return true;
		}

		case 'strtoll':
		case '_strtoi64':
		case 'strtoull':
		case '_strtoui64': {
			const s = readArg(cpu, mem, 0);
			const endPtr = readArg(cpu, mem, 1);
			const base = readArgI32(cpu, mem, 2);
			const signed = fn === 'strtoll' || fn === '_strtoi64';
			const res = parseIntCore(
				(i) => mem.readU8((s + i) >>> 0),
				base,
				signed,
				INT64_MIN,
				signed ? INT64_MAX : UINT64_MAX,
			);
			if (res.overflow) ctx.setErrno(ERANGE);
			if (endPtr !== 0) mem.writeU32(endPtr, (s + res.endIndex) >>> 0);
			returnCdecl64(cpu, mem, res.value);
			return true;
		}

		case 'strtod':
		case 'strtof':
		case 'strtold': {
			const s = readArg(cpu, mem, 0);
			const endPtr = readArg(cpu, mem, 1);
			const res = parseFloatCore((i) => mem.readU8((s + i) >>> 0));
			if (res.overflow) ctx.setErrno(ERANGE);
			if (endPtr !== 0) mem.writeU32(endPtr, (s + res.endIndex) >>> 0);
			const out = fn === 'strtof' ? Math.fround(res.value) : res.value;
			returnCdeclF64(cpu, mem, out);
			return true;
		}

		case 'wcstol':
		case 'wcstoul': {
			const s = readArg(cpu, mem, 0);
			const endPtr = readArg(cpu, mem, 1);
			const base = readArgI32(cpu, mem, 2);
			const signed = fn === 'wcstol';
			const res = parseIntCore(
				(i) => mem.readU16((s + i * 2) >>> 0),
				base,
				signed,
				BigInt(INT32_MIN),
				BigInt(signed ? INT32_MAX : UINT32_MAX),
			);
			if (res.overflow) ctx.setErrno(ERANGE);
			if (endPtr !== 0) mem.writeU32(endPtr, (s + res.endIndex * 2) >>> 0);
			returnCdecl(cpu, mem, Number(res.value & 0xffff_ffffn));
			return true;
		}

		case 'wcstoll':
		case '_wcstoi64':
		case 'wcstoull':
		case '_wcstoui64': {
			const s = readArg(cpu, mem, 0);
			const endPtr = readArg(cpu, mem, 1);
			const base = readArgI32(cpu, mem, 2);
			const signed = fn === 'wcstoll' || fn === '_wcstoi64';
			const res = parseIntCore(
				(i) => mem.readU16((s + i * 2) >>> 0),
				base,
				signed,
				INT64_MIN,
				signed ? INT64_MAX : UINT64_MAX,
			);
			if (res.overflow) ctx.setErrno(ERANGE);
			if (endPtr !== 0) mem.writeU32(endPtr, (s + res.endIndex * 2) >>> 0);
			returnCdecl64(cpu, mem, res.value);
			return true;
		}

		case 'wcstod':
		case 'wcstof':
		case 'wcstold': {
			const s = readArg(cpu, mem, 0);
			const endPtr = readArg(cpu, mem, 1);
			const res = parseFloatCore((i) => mem.readU16((s + i * 2) >>> 0));
			if (res.overflow) ctx.setErrno(ERANGE);
			if (endPtr !== 0) mem.writeU32(endPtr, (s + res.endIndex * 2) >>> 0);
			const out = fn === 'wcstof' ? Math.fround(res.value) : res.value;
			returnCdeclF64(cpu, mem, out);
			return true;
		}

		case 'atoi':
		case 'atol': {
			const s = readArg(cpu, mem, 0);
			const res = parseIntCore((i) => mem.readU8((s + i) >>> 0), 10, true, BigInt(INT32_MIN), BigInt(INT32_MAX));
			returnCdecl(cpu, mem, Number(res.value & 0xffff_ffffn));
			return true;
		}

		case 'atoll':
		case '_atoi64': {
			const s = readArg(cpu, mem, 0);
			const res = parseIntCore((i) => mem.readU8((s + i) >>> 0), 10, true, INT64_MIN, INT64_MAX);
			returnCdecl64(cpu, mem, res.value);
			return true;
		}

		case 'atof': {
			const s = readArg(cpu, mem, 0);
			const res = parseFloatCore((i) => mem.readU8((s + i) >>> 0));
			returnCdeclF64(cpu, mem, res.value);
			return true;
		}

		case '_wtoi':
		case '_wtol': {
			const s = readArg(cpu, mem, 0);
			const res = parseIntCore((i) => mem.readU16((s + i * 2) >>> 0), 10, true, BigInt(INT32_MIN), BigInt(INT32_MAX));
			returnCdecl(cpu, mem, Number(res.value & 0xffff_ffffn));
			return true;
		}

		case '_wtoll':
		case '_wtoi64': {
			const s = readArg(cpu, mem, 0);
			const res = parseIntCore((i) => mem.readU16((s + i * 2) >>> 0), 10, true, INT64_MIN, INT64_MAX);
			returnCdecl64(cpu, mem, res.value);
			return true;
		}

		case '_wtof': {
			const s = readArg(cpu, mem, 0);
			const res = parseFloatCore((i) => mem.readU16((s + i * 2) >>> 0));
			returnCdeclF64(cpu, mem, res.value);
			return true;
		}

		// ---------------------------------------------------------------------
		// Number-to-string conversions (_itoa / _itow / _ultoa / _i64toa / etc.)
		// ---------------------------------------------------------------------
		case '_itoa':
		case 'itoa':
		case '_ltoa':
		case '_ultoa': {
			const raw = readArg(cpu, mem, 0);
			const buf = readArg(cpu, mem, 1);
			const radix = readArgI32(cpu, mem, 2);
			const signed = fn !== '_ultoa';
			const val = signed ? BigInt(raw | 0) : BigInt(raw >>> 0);
			const str = signed && radix !== 10 ? (raw >>> 0).toString(radix) : formatIntRadix(val, radix, signed);
			if (buf !== 0) mem.writeCString(buf, str);
			returnCdecl(cpu, mem, buf);
			return true;
		}

		case '_itoa_s':
		case '_ltoa_s':
		case '_ultoa_s': {
			const raw = readArg(cpu, mem, 0);
			const buf = readArg(cpu, mem, 1);
			const bufsz = readArg(cpu, mem, 2);
			const radix = readArgI32(cpu, mem, 3);
			if (buf === 0 || bufsz === 0 || radix < 2 || radix > 36) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const signed = fn !== '_ultoa_s';
			const val = signed ? BigInt(raw | 0) : BigInt(raw >>> 0);
			const str = signed && radix !== 10 ? (raw >>> 0).toString(radix) : formatIntRadix(val, radix, signed);
			if (str.length + 1 > bufsz) {
				mem.writeU8(buf, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			mem.writeCString(buf, str);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_itow':
		case '_ltow':
		case '_ultow': {
			const raw = readArg(cpu, mem, 0);
			const buf = readArg(cpu, mem, 1);
			const radix = readArgI32(cpu, mem, 2);
			const signed = fn !== '_ultow';
			const val = signed ? BigInt(raw | 0) : BigInt(raw >>> 0);
			const str = signed && radix !== 10 ? (raw >>> 0).toString(radix) : formatIntRadix(val, radix, signed);
			if (buf !== 0) mem.writeWString(buf, str);
			returnCdecl(cpu, mem, buf);
			return true;
		}

		case '_itow_s':
		case '_ltow_s':
		case '_ultow_s': {
			const raw = readArg(cpu, mem, 0);
			const buf = readArg(cpu, mem, 1);
			const bufsz = readArg(cpu, mem, 2);
			const radix = readArgI32(cpu, mem, 3);
			if (buf === 0 || bufsz === 0 || radix < 2 || radix > 36) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const signed = fn !== '_ultow_s';
			const val = signed ? BigInt(raw | 0) : BigInt(raw >>> 0);
			const str = signed && radix !== 10 ? (raw >>> 0).toString(radix) : formatIntRadix(val, radix, signed);
			if (str.length + 1 > bufsz) {
				mem.writeU16(buf, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			mem.writeWString(buf, str);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_i64toa':
		case '_ui64toa': {
			const signed = fn === '_i64toa';
			const val = signed ? readArgI64(cpu, mem, 0) : readArgU64(cpu, mem, 0);
			const buf = readArg(cpu, mem, 2);
			const radix = readArgI32(cpu, mem, 3);
			const str = formatIntRadix(val, radix, signed);
			if (buf !== 0) mem.writeCString(buf, str);
			returnCdecl(cpu, mem, buf);
			return true;
		}

		case '_i64toa_s':
		case '_ui64toa_s': {
			const signed = fn === '_i64toa_s';
			const val = signed ? readArgI64(cpu, mem, 0) : readArgU64(cpu, mem, 0);
			const buf = readArg(cpu, mem, 2);
			const bufsz = readArg(cpu, mem, 3);
			const radix = readArgI32(cpu, mem, 4);
			if (buf === 0 || bufsz === 0 || radix < 2 || radix > 36) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const str = formatIntRadix(val, radix, signed);
			if (str.length + 1 > bufsz) {
				mem.writeU8(buf, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			mem.writeCString(buf, str);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_i64tow':
		case '_ui64tow': {
			const signed = fn === '_i64tow';
			const val = signed ? readArgI64(cpu, mem, 0) : readArgU64(cpu, mem, 0);
			const buf = readArg(cpu, mem, 2);
			const radix = readArgI32(cpu, mem, 3);
			const str = formatIntRadix(val, radix, signed);
			if (buf !== 0) mem.writeWString(buf, str);
			returnCdecl(cpu, mem, buf);
			return true;
		}

		case '_i64tow_s':
		case '_ui64tow_s': {
			const signed = fn === '_i64tow_s';
			const val = signed ? readArgI64(cpu, mem, 0) : readArgU64(cpu, mem, 0);
			const buf = readArg(cpu, mem, 2);
			const bufsz = readArg(cpu, mem, 3);
			const radix = readArgI32(cpu, mem, 4);
			if (buf === 0 || bufsz === 0 || radix < 2 || radix > 36) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const str = formatIntRadix(val, radix, signed);
			if (str.length + 1 > bufsz) {
				mem.writeU16(buf, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			mem.writeWString(buf, str);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		// ---------------------------------------------------------------------
		// Multibyte / Wide conversions
		// ---------------------------------------------------------------------
		case 'mbstowcs': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const maxCount = readArg(cpu, mem, 2);
			if (src === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0xffff_ffff);
				return true;
			}
			const str = mem.readCString(src);
			if (dst === 0) {
				returnCdecl(cpu, mem, str.length);
				return true;
			}
			const n = Math.min(str.length, maxCount);
			for (let i = 0; i < n; i++) {
				mem.writeU16((dst + i * 2) >>> 0, str.charCodeAt(i));
			}
			if (n < maxCount) {
				mem.writeU16((dst + n * 2) >>> 0, 0);
			}
			returnCdecl(cpu, mem, n);
			return true;
		}

		case 'mbstowcs_s': {
			const pConverted = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			const sizeInWords = readArg(cpu, mem, 2);
			const src = readArg(cpu, mem, 3);
			const maxCount = readArg(cpu, mem, 4);
			if (src === 0 || (dst !== 0 && sizeInWords === 0)) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const str = mem.readCString(src);
			if (dst === 0) {
				if (pConverted !== 0) mem.writeU32(pConverted, str.length + 1);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const truncate = maxCount === _TRUNCATE;
			const limit = truncate ? sizeInWords - 1 : Math.min(maxCount, sizeInWords - 1);
			if (!truncate && str.length >= sizeInWords && maxCount >= sizeInWords) {
				mem.writeU16(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			const n = Math.min(str.length, limit);
			for (let i = 0; i < n; i++) {
				mem.writeU16((dst + i * 2) >>> 0, str.charCodeAt(i));
			}
			mem.writeU16((dst + n * 2) >>> 0, 0);
			if (pConverted !== 0) mem.writeU32(pConverted, n + 1);
			returnCdecl(cpu, mem, truncate && str.length > limit ? STRUNCATE : 0);
			return true;
		}

		case 'wcstombs': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const maxCount = readArg(cpu, mem, 2);
			if (src === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0xffff_ffff);
				return true;
			}
			const len = wStrLen(mem, src);
			if (dst === 0) {
				returnCdecl(cpu, mem, len);
				return true;
			}
			const n = Math.min(len, maxCount);
			for (let i = 0; i < n; i++) {
				const w = mem.readU16((src + i * 2) >>> 0);
				mem.writeU8((dst + i) >>> 0, w <= 0xff ? w : 0x3f);
			}
			if (n < maxCount) {
				mem.writeU8((dst + n) >>> 0, 0);
			}
			returnCdecl(cpu, mem, n);
			return true;
		}

		case 'wcstombs_s': {
			const pConverted = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			const sizeInBytes = readArg(cpu, mem, 2);
			const src = readArg(cpu, mem, 3);
			const maxCount = readArg(cpu, mem, 4);
			if (src === 0 || (dst !== 0 && sizeInBytes === 0)) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const len = wStrLen(mem, src);
			if (dst === 0) {
				if (pConverted !== 0) mem.writeU32(pConverted, len + 1);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const truncate = maxCount === _TRUNCATE;
			const limit = truncate ? sizeInBytes - 1 : Math.min(maxCount, sizeInBytes - 1);
			if (!truncate && len >= sizeInBytes && maxCount >= sizeInBytes) {
				mem.writeU8(dst, 0);
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			const n = Math.min(len, limit);
			for (let i = 0; i < n; i++) {
				const w = mem.readU16((src + i * 2) >>> 0);
				mem.writeU8((dst + i) >>> 0, w <= 0xff ? w : 0x3f);
			}
			mem.writeU8((dst + n) >>> 0, 0);
			if (pConverted !== 0) mem.writeU32(pConverted, n + 1);
			returnCdecl(cpu, mem, truncate && len > limit ? STRUNCATE : 0);
			return true;
		}

		case 'mbtowc':
		case 'mbrtowc': {
			const pwc = readArg(cpu, mem, 0);
			const s = readArg(cpu, mem, 1);
			const n = readArg(cpu, mem, 2);
			if (s === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (n === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const b = mem.readU8(s);
			if (pwc !== 0) mem.writeU16(pwc, b);
			returnCdecl(cpu, mem, b === 0 ? 0 : 1);
			return true;
		}

		case 'wctomb':
		case 'wcrtomb': {
			const s = readArg(cpu, mem, 0);
			const wc = readArg(cpu, mem, 1) & 0xffff;
			if (s === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (wc > 0xff) {
				ctx.setErrno(EILSEQ);
				returnCdecl(cpu, mem, 0xffff_ffff);
				return true;
			}
			mem.writeU8(s, wc);
			returnCdecl(cpu, mem, 1);
			return true;
		}

		case 'wctomb_s': {
			const pRet = readArg(cpu, mem, 0);
			const dst = readArg(cpu, mem, 1);
			const sizeInBytes = readArg(cpu, mem, 2);
			const wc = readArg(cpu, mem, 3) & 0xffff;
			if (dst === 0) {
				if (pRet !== 0) mem.writeU32(pRet, 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			if (sizeInBytes === 0) {
				ctx.setErrno(ERANGE);
				returnCdecl(cpu, mem, ERANGE);
				return true;
			}
			if (wc > 0xff) {
				ctx.setErrno(EILSEQ);
				returnCdecl(cpu, mem, EILSEQ);
				return true;
			}
			mem.writeU8(dst, wc);
			if (pRet !== 0) mem.writeU32(pRet, 1);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'mblen': {
			const s = readArg(cpu, mem, 0);
			const n = readArg(cpu, mem, 1);
			if (s === 0 || n === 0) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			returnCdecl(cpu, mem, mem.readU8(s) === 0 ? 0 : 1);
			return true;
		}

		case 'btowc': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, c >= 0 && c <= 0x7f ? c : 0xffff);
			return true;
		}

		case 'wctob': {
			const wc = readArg(cpu, mem, 0) & 0xffff;
			returnCdecl(cpu, mem, wc <= 0x7f ? wc : 0xffff_ffff);
			return true;
		}

		// ---------------------------------------------------------------------
		// Character classification & case conversion (narrow & wide)
		// ---------------------------------------------------------------------
		case 'tolower':
		case '_tolower': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, c < 0 ? c : toLowerC(c & 0xff));
			return true;
		}
		case 'toupper':
		case '_toupper': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, c < 0 ? c : toUpperC(c & 0xff));
			return true;
		}
		case 'towlower': {
			const c = readArg(cpu, mem, 0) & 0xffff;
			returnCdecl(cpu, mem, toWLowerC(c));
			return true;
		}
		case 'towupper': {
			const c = readArg(cpu, mem, 0) & 0xffff;
			returnCdecl(cpu, mem, toWUpperC(c));
			return true;
		}
		case 'isalpha':
		case 'iswalpha': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isAlphaC(c) ? 1 : 0);
			return true;
		}
		case 'isdigit':
		case 'iswdigit': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isDigitC(c) ? 1 : 0);
			return true;
		}
		case 'isalnum':
		case 'iswalnum': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isAlnumC(c) ? 1 : 0);
			return true;
		}
		case 'isspace':
		case 'iswspace': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isSpaceC(c) ? 1 : 0);
			return true;
		}
		case 'isxdigit':
		case 'iswxdigit': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isXdigitC(c) ? 1 : 0);
			return true;
		}
		case 'isupper':
		case 'iswupper': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isUpperC(c) ? 1 : 0);
			return true;
		}
		case 'islower':
		case 'iswlower': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isLowerC(c) ? 1 : 0);
			return true;
		}
		case 'isprint':
		case 'iswprint': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isPrintC(c) ? 1 : 0);
			return true;
		}
		case 'ispunct':
		case 'iswpunct': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isPunctC(c) ? 1 : 0);
			return true;
		}
		case 'isgraph':
		case 'iswgraph': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isGraphC(c) ? 1 : 0);
			return true;
		}
		case 'isblank':
		case 'iswblank': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isBlankC(c) ? 1 : 0);
			return true;
		}
		case 'iscntrl':
		case 'iswcntrl': {
			const c = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, isCntrlC(c) ? 1 : 0);
			return true;
		}
		case '__isascii':
		case 'isascii':
		case 'iswascii': {
			const c = readArg(cpu, mem, 0);
			returnCdecl(cpu, mem, c <= 0x7f ? 1 : 0);
			return true;
		}
		case '__toascii':
		case 'toascii': {
			returnCdecl(cpu, mem, readArg(cpu, mem, 0) & 0x7f);
			return true;
		}
		case 'iswctype': {
			const c = readArg(cpu, mem, 0) & 0xffff;
			const desc = readArg(cpu, mem, 1);
			let mask = 0;
			if (isUpperC(c)) mask |= 0x0001; // _UPPER
			if (isLowerC(c)) mask |= 0x0002; // _LOWER
			if (isDigitC(c)) mask |= 0x0004; // _DIGIT
			if (isSpaceC(c)) mask |= 0x0008; // _SPACE
			if (isPunctC(c)) mask |= 0x0010; // _PUNCT
			if (isCntrlC(c)) mask |= 0x0020; // _CONTROL
			if (isBlankC(c)) mask |= 0x0040; // _BLANK
			if (isXdigitC(c)) mask |= 0x0080; // _HEX
			if (isAlphaC(c)) mask |= 0x0100; // _ALPHA
			returnCdecl(cpu, mem, (mask & desc) !== 0 ? 1 : 0);
			return true;
		}

		default:
			return false;
	}
}
