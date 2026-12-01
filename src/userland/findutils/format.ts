// The C library and gnulib formatting under GNU findutils 4.10.0 find's
// -printf, -fprintf, -ls and -fls, translated for the C locale:
// - cprintf: glibc 2.41 vfprintf for one conversion (stdio-common/vfprintf
//   and printf_fp), LGPL-2.1-or-later, Copyright (C) 1991-2025 Free
//   Software Foundation, Inc.
// - human_readable: gnulib lib/human.c (GPL-3.0-or-later), Copyright (C)
//   1996-2007, 2009-2024 Free Software Foundation, Inc. Written by Paul
//   Eggert and Larry McVoy.
// - strmode, filemodestring: gnulib lib/filemode.c (GPL-3.0-or-later),
//   Copyright (C) 1985, 1990, 1993, 1998-2000, 2004, 2006, 2009-2024 Free
//   Software Foundation, Inc.
// - nstrftime: gnulib lib/nstrftime.c and lib/strftime.c
//   (LGPL-3.0-or-later), Copyright (C) 1991-2024 Free Software Foundation,
//   Inc.
// - strftime: glibc 2.41 time/strftime_l.c (LGPL-2.1-or-later), Copyright
//   (C) 1991-2025 Free Software Foundation, Inc. find calls the libc
//   strftime, not gnulib's, and the two differ: glibc has no '+' flag, no
//   %:z, %N or %q, pads a '-' flagged field that has a width, and prints
//   an unknown conversion from its last '%'.
// See COPYING in this directory.
//
// Strings are byte strings (system.ts): one char per byte, 0 to 255.
import { type Bytes, type Stat, type Tm } from './system';

// ---------------------------------------------------------------------------
// glibc printf

const DIGITS = '0123456789';
const isdigit = (c: string | undefined): boolean => c !== undefined && c.length === 1 && DIGITS.includes(c);

// |v| as m * 2^e with integer m, from the IEEE 754 bits, so every decimal
// expansion below is exact like glibc's printf_fp (which works on the
// binary value, not on a shortest round trip string).
function decompose(v: number): [bigint, number] {
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, Math.abs(v));
	const hi = view.getUint32(0), lo = view.getUint32(4);
	const exp = (hi >>> 20) & 0x7ff;
	const mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
	if (exp === 0) return [mant, -1074];
	return [mant | (1n << 52n), exp - 1075];
}

// Round num / den to an integer, ties to even: glibc rounds the exact
// binary value in the default rounding mode, so 0.5 prints "0" and 2.5
// prints "2" with %.0f.
function roundDiv(num: bigint, den: bigint): bigint {
	const q = num / den, r = num % den;
	const twice = r * 2n;
	if (twice > den || (twice === den && (q & 1n) === 1n)) return q + 1n;
	return q;
}

const pow10 = (k: number): bigint => 10n ** BigInt(k);

// round(|v| * 10^k) for a finite v, exactly.
function scaled(v: number, k: number): bigint {
	const [m, e] = decompose(v);
	let num = m, den = 1n;
	if (k >= 0) num *= pow10(k);
	else den *= pow10(-k);
	if (e >= 0) num <<= BigInt(e);
	else den <<= BigInt(-e);
	return roundDiv(num, den);
}

// %f digits of |v|: integer part and prec fraction digits.
function fixedDigits(v: number, prec: number): { int: string; frac: string } {
	const q = scaled(v, prec).toString().padStart(prec + 1, '0');
	return { int: q.slice(0, q.length - prec), frac: q.slice(q.length - prec) };
}

// %e digits of |v|: prec + 1 significant digits and the decimal exponent
// of the rounded value.
function expDigits(v: number, prec: number): { digits: string; exp: number } {
	if (v === 0) return { digits: '0'.repeat(prec + 1), exp: 0 };
	let x = Math.floor(Math.log10(Math.abs(v)));
	if (!Number.isFinite(x)) x = -324;
	const lo = pow10(prec), hi = pow10(prec + 1);
	for (;;) {
		const q = scaled(v, prec - x);
		if (q >= hi) { x++; continue; }
		if (q < lo) { x--; continue; }
		return { digits: q.toString(), exp: x };
	}
}

const expSuffix = (exp: number, upper: boolean): string =>
	(upper ? 'E' : 'e') + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0');

interface Spec {
	minus: boolean; plus: boolean; space: boolean; hash: boolean; zero: boolean;
	width: number; prec: number; len: string; conv: string;
}

// The body of a floating conversion without sign or padding.
function floatBody(v: number, spec: Spec): string {
	const conv = spec.conv;
	const upper = conv === 'E' || conv === 'F' || conv === 'G';
	const lower = conv.toLowerCase();
	let prec = spec.prec < 0 ? 6 : spec.prec;
	if (lower === 'f') {
		const { int, frac } = fixedDigits(v, prec);
		return int + (prec || spec.hash ? '.' : '') + frac;
	}
	if (lower === 'e') {
		const { digits, exp } = expDigits(v, prec);
		return digits[0] + (prec || spec.hash ? '.' : '') + digits.slice(1) + expSuffix(exp, upper);
	}
	// %g: the exponent %e would print with P - 1 digits picks the style.
	if (prec === 0) prec = 1;
	const { exp } = expDigits(v, prec - 1);
	let body: string;
	if (prec > exp && exp >= -4) {
		const { int, frac } = fixedDigits(v, prec - 1 - exp);
		body = int + (frac || spec.hash ? '.' : '') + frac;
		if (!spec.hash && frac) body = body.replace(/0+$/, '').replace(/\.$/, '');
	} else {
		const { digits } = expDigits(v, prec - 1);
		let mant = digits[0] + (digits.length > 1 || spec.hash ? '.' : '') + digits.slice(1);
		if (!spec.hash && digits.length > 1) mant = mant.replace(/0+$/, '').replace(/\.$/, '');
		body = mant + expSuffix(exp, upper);
	}
	return body;
}

// Integer arguments: a bigint or number is the value the C caller passed.
// With a length modifier the value is cut to that C type (hh 8 bits, h 16,
// l ll j z t q L 64). Without one, C passes an int; find never passes an
// out of range value there, so a value that does not fit is kept whole
// (wrapped to 64 bits) instead of being cut to 32 bits, which lets callers
// hand any uintmax_t to %d, %o or %u.
function intArg(arg: Bytes | number | bigint, spec: Spec, signed: boolean): bigint {
	let v: bigint;
	if (typeof arg === 'bigint') v = arg;
	else if (typeof arg === 'number') v = Number.isFinite(arg) ? BigInt(Math.trunc(arg)) : 0n;
	else v = /^[-+]?[0-9]+$/.test(arg) ? BigInt(arg) : arg.length ? BigInt(arg.charCodeAt(0)) : 0n;
	const bits = spec.len === 'hh' ? 8 : spec.len === 'h' ? 16 : spec.len === '' ? 0 : 64;
	if (bits) return signed ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v);
	if (signed) return v >= -(1n << 63n) && v < (1n << 64n) ? v : BigInt.asIntN(64, v);
	if (v >= 0n) return BigInt.asUintN(64, v);
	return v >= -(1n << 31n) ? BigInt.asUintN(32, v) : BigInt.asUintN(64, v);
}

function floatArg(arg: Bytes | number | bigint): number {
	if (typeof arg === 'number') return arg;
	if (typeof arg === 'bigint') return Number(arg);
	return Number(arg);
}

// Width and sign: '-' pads on the right, '0' pads with zeros between the
// sign or prefix and the digits, otherwise spaces go on the left.
function pad(prefix: string, body: string, spec: Spec, zeroOk: boolean): string {
	const len = prefix.length + body.length;
	if (len >= spec.width) return prefix + body;
	const fill = spec.width - len;
	if (spec.minus) return prefix + body + ' '.repeat(fill);
	if (spec.zero && zeroOk) return prefix + '0'.repeat(fill) + body;
	return ' '.repeat(fill) + prefix + body;
}

function convert(spec: Spec, arg: Bytes | number | bigint): Bytes {
	switch (spec.conv) {
	case 'd': case 'i': case 'o': case 'u': case 'x': case 'X': {
		const signed = spec.conv === 'd' || spec.conv === 'i';
		const v = intArg(arg, spec, signed);
		const neg = v < 0n, mag = neg ? -v : v;
		const base = spec.conv === 'o' ? 8 : spec.conv === 'x' || spec.conv === 'X' ? 16 : 10;
		let digits = spec.prec === 0 && mag === 0n ? '' : mag.toString(base);
		if (spec.conv === 'X') digits = digits.toUpperCase();
		if (spec.prec > digits.length) digits = '0'.repeat(spec.prec - digits.length) + digits;
		let prefix = '';
		if (signed) prefix = neg ? '-' : spec.plus ? '+' : spec.space ? ' ' : '';
		if (spec.hash && spec.conv === 'o' && digits[0] !== '0') digits = '0' + digits;
		if (spec.hash && base === 16 && mag !== 0n) prefix = spec.conv === 'x' ? '0x' : '0X';
		// A precision turns the '0' flag off for integers.
		return pad(prefix, digits, spec, spec.prec < 0);
	}
	case 'e': case 'E': case 'f': case 'F': case 'g': case 'G': {
		const v = floatArg(arg);
		const neg = v < 0 || Object.is(v, -0);
		const sign = neg ? '-' : spec.plus ? '+' : spec.space ? ' ' : '';
		const upper = spec.conv === 'E' || spec.conv === 'F' || spec.conv === 'G';
		if (Number.isNaN(v)) return pad(spec.plus ? '+' : spec.space ? ' ' : '', upper ? 'NAN' : 'nan', spec, false);
		if (!Number.isFinite(v)) return pad(sign, upper ? 'INF' : 'inf', spec, false);
		return pad(sign, floatBody(v, spec), spec, true);
	}
	case 'c': {
		const c = typeof arg === 'string' ? arg.charCodeAt(0) || 0 : Number(BigInt.asUintN(8, typeof arg === 'bigint' ? arg : BigInt(Math.trunc(arg) || 0)));
		return pad('', String.fromCharCode(c & 0xff), spec, false);
	}
	case 's': {
		let s = typeof arg === 'string' ? arg : String(arg);
		if (spec.prec >= 0) s = s.slice(0, spec.prec);
		return pad('', s, spec, false);
	}
	}
	throw new Error('cprintf: unsupported conversion %' + spec.conv);
}

// glibc vfprintf (FORMAT, ARG) for a format holding literal text and at
// most one conversion among d i o u x X e E f F g G c s, plus any number of
// %% (glibc prints one '%' for a %% with flags or a width, like "%-5%").
// find's print.c builds exactly these: "prefix%-10s", "%+05d", "%#o", "%g".
// A '*' width or precision and %a %p %n are not supported (find never
// produces them) and throw.
export function cprintf(format: Bytes, arg?: Bytes | number | bigint): Bytes {
	let out = '';
	let used = false;
	for (let i = 0; i < format.length;) {
		if (format[i] !== '%') {
			const next = format.indexOf('%', i);
			const end = next < 0 ? format.length : next;
			out += format.slice(i, end);
			i = end;
			continue;
		}
		const start = i;
		let j = i + 1;
		const spec: Spec = { minus: false, plus: false, space: false, hash: false, zero: false, width: 0, prec: -1, len: '', conv: '' };
		for (;; j++) {
			const c = format[j];
			if (c === '-') spec.minus = true;
			else if (c === '+') spec.plus = true;
			else if (c === ' ') spec.space = true;
			else if (c === '#') spec.hash = true;
			else if (c === '0') spec.zero = true;
			else if (c === "'" || c === 'I') { /* grouping and locale digits: no-ops in the C locale */ }
			else break;
		}
		if (format[j] === '*') throw new Error('cprintf: * width is not supported');
		while (isdigit(format[j])) spec.width = Math.min(spec.width * 10 + Number(format[j++]), 0x7fffffff);
		if (format[j] === '.') {
			j++;
			if (format[j] === '*') throw new Error('cprintf: * precision is not supported');
			spec.prec = 0;
			while (isdigit(format[j])) spec.prec = Math.min(spec.prec * 10 + Number(format[j++]), 0x7fffffff);
		}
		for (const m of ['hh', 'h', 'll', 'l', 'L', 'q', 'j', 'z', 'Z', 't']) {
			if (format.startsWith(m, j)) { spec.len = m; j += m.length; break; }
		}
		const conv = format[j];
		if (conv === undefined) {
			// A lone trailing '%': glibc prints the incomplete directive.
			out += format.slice(start);
			break;
		}
		spec.conv = conv;
		i = j + 1;
		if (conv === '%') { out += '%'; continue; }
		if (!'diouxXeEfFgGcs'.includes(conv)) throw new Error('cprintf: unsupported conversion %' + conv);
		if (used) throw new Error('cprintf: more than one conversion in ' + JSON.stringify(format));
		if (arg === undefined) throw new Error('cprintf: missing argument for %' + conv);
		used = true;
		out += convert(spec, arg);
	}
	return out;
}

// ---------------------------------------------------------------------------
// gnulib human.c

export const human_ceiling = 0;
export const human_round_to_nearest = 1;
export const human_floor = 2;
export const human_group_digits = 4;
export const human_suppress_point_zero = 8;
export const human_autoscale = 16;
export const human_base_1024 = 32;
export const human_space_before_unit = 64;
export const human_SI = 128;
export const human_B = 256;

const power_letter = ['', 'K', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y', 'R', 'Q'];
const UINTMAX = (1n << 64n) - 1n;
const u64 = (v: bigint): bigint => BigInt.asUintN(64, v);

// adjust_value: ceiling or floor before printing. gnulib does this in long
// double; JavaScript has only double (see human_readable).
function adjust_value(inexact_style: number, value: number): number {
	if (inexact_style !== human_round_to_nearest && value < 18446744073709551615) {
		const u = Math.trunc(value);
		value = u + (inexact_style === human_ceiling && u !== value ? 1 : 0);
	}
	return value;
}

// sprintf ("%.<prec>Lf", value) for a nonnegative value.
function fixedL(value: number, prec: number): string {
	if (!Number.isFinite(value)) return value > 0 ? 'inf' : 'nan';
	const { int, frac } = fixedDigits(value, prec);
	return prec ? int + '.' + frac : int;
}

// human_readable (N, BUF, OPTS, FROM_BLOCK_SIZE, TO_BLOCK_SIZE) in the C
// locale: the decimal point is '.', and human_group_digits groups nothing
// because the C locale's grouping is empty. N and the block sizes are
// uintmax_t, so negative values wrap to 64 bits as in C.
//
// Not equivalent: when the result cannot be computed with integer
// arithmetic (neither block size divides the other, or N times the ratio
// overflows 64 bits) gnulib falls back on long double (64-bit mantissa on
// x86) and this port on double (53-bit), so results above 2^53 units on
// that path can differ in the last digits.
export function human_readable(n0: bigint | number, opts: number, from_block_size: bigint | number, to_block_size: bigint | number): Bytes {
	const n = u64(BigInt(n0));
	const from = u64(BigInt(from_block_size));
	const to = u64(BigInt(to_block_size));
	if (to === 0n) throw new RangeError('human_readable: TO_BLOCK_SIZE must be positive');
	const inexact_style = opts & (human_round_to_nearest | human_floor | human_ceiling);
	const base = opts & human_base_1024 ? 1024 : 1000;
	const bigBase = BigInt(base);
	let exponent = -1;
	const exponent_max = power_letter.length - 1;
	let p: string;

	let amt = 0n, tenths = 0, rounding = 0;
	let integer = false;
	if (to <= from) {
		if (from % to === 0n) {
			const multiplier = from / to;
			const product = n * multiplier;
			if (product <= UINTMAX) {
				amt = product;
				integer = true;
			}
		}
	} else if (from !== 0n && to % from === 0n) {
		const divisor = to / from;
		// These products wrap in uintmax_t in the C code too.
		const r10 = u64((n % divisor) * 10n);
		const r2 = u64((r10 % divisor) * 2n);
		amt = n / divisor;
		tenths = Number(r10 / divisor);
		rounding = r2 < divisor ? (0n < r2 ? 1 : 0) : 2 + (divisor < r2 ? 1 : 0);
		integer = true;
	}

	if (!integer) {
		const dto = Number(to);
		let damt = Number(n) * (Number(from) / dto);
		if (!(opts & human_autoscale)) {
			p = fixedL(adjust_value(inexact_style, damt), 0);
		} else {
			let e = 1;
			exponent = 0;
			do {
				e *= base;
				exponent++;
			} while (e * base <= damt && exponent < exponent_max);
			damt /= e;
			p = fixedL(adjust_value(inexact_style, damt), 1);
			const nonintegerlen = 2;
			if (1 + nonintegerlen + (opts & human_base_1024 ? 0 : 1) < p.length
				|| ((opts & human_suppress_point_zero) && p[p.length - 1] === '0'))
				p = fixedL(adjust_value(inexact_style, damt * 10) / 10, 0);
		}
	} else {
		let frac = '';
		if (opts & human_autoscale) {
			exponent = 0;
			if (bigBase <= amt) {
				do {
					const r10 = Number(amt % bigBase) * 10 + tenths;
					const r2 = (r10 % base) * 2 + (rounding >> 1);
					amt /= bigBase;
					tenths = Math.trunc(r10 / base);
					rounding = r2 < base ? (r2 + rounding !== 0 ? 1 : 0) : 2 + (base < r2 + rounding ? 1 : 0);
					exponent++;
				} while (bigBase <= amt && exponent < exponent_max);
				if (amt < 10n) {
					if (inexact_style === human_round_to_nearest
						? 2 < rounding + (tenths & 1)
						: inexact_style === human_ceiling && 0 < rounding) {
						tenths++;
						rounding = 0;
						if (tenths === 10) {
							amt++;
							tenths = 0;
						}
					}
					if (amt < 10n && (tenths || !(opts & human_suppress_point_zero))) {
						frac = '.' + tenths;
						tenths = rounding = 0;
					}
				}
			}
		}
		if (inexact_style === human_round_to_nearest
			? 5 < tenths + (0 < rounding + Number(amt & 1n) ? 1 : 0)
			: inexact_style === human_ceiling && 0 < tenths + rounding) {
			amt++;
			if ((opts & human_autoscale) && amt === bigBase && exponent < exponent_max) {
				exponent++;
				if (!(opts & human_suppress_point_zero)) frac = '.0';
				amt = 1n;
			}
		}
		// uintmax_t wraps if the ceiling pushed 2^64 - 1 over.
		p = u64(amt).toString() + frac;
	}

	let suffix = '';
	if (opts & human_SI) {
		if (exponent < 0) {
			exponent = 0;
			for (let power = 1n; power < to; power = u64(power * bigBase))
				if (++exponent === exponent_max) break;
		}
		if ((exponent | (opts & human_B)) && (opts & human_space_before_unit)) suffix += ' ';
		if (exponent) suffix += !(opts & human_base_1024) && exponent === 1 ? 'k' : power_letter[exponent];
		if (opts & human_B) {
			if ((opts & human_base_1024) && exponent) suffix += 'i';
			suffix += 'B';
		}
	}
	return p + suffix;
}

// ---------------------------------------------------------------------------
// gnulib filemode.c

const S_IFMT = 0o170000;
function ftypelet(bits: number): string {
	switch (bits & S_IFMT) {
	case 0o100000: return '-';
	case 0o040000: return 'd';
	case 0o060000: return 'b';
	case 0o020000: return 'c';
	case 0o120000: return 'l';
	case 0o010000: return 'p';
	case 0o140000: return 's';
	}
	// Linux has none of the nonstandard types (contiguous, door, network
	// special, whiteout), so everything else is '?'.
	return '?';
}

// strmode (MODE, STR): 10 characters and the trailing ' ' (the 4.4BSD
// alternate access method column), 11 in all.
export function strmode(mode: number): Bytes {
	return ftypelet(mode)
		+ (mode & 0o400 ? 'r' : '-')
		+ (mode & 0o200 ? 'w' : '-')
		+ (mode & 0o4000 ? (mode & 0o100 ? 's' : 'S') : (mode & 0o100 ? 'x' : '-'))
		+ (mode & 0o040 ? 'r' : '-')
		+ (mode & 0o020 ? 'w' : '-')
		+ (mode & 0o2000 ? (mode & 0o010 ? 's' : 'S') : (mode & 0o010 ? 'x' : '-'))
		+ (mode & 0o004 ? 'r' : '-')
		+ (mode & 0o002 ? 'w' : '-')
		+ (mode & 0o1000 ? (mode & 0o001 ? 't' : 'T') : (mode & 0o001 ? 'x' : '-'))
		+ ' ';
}

// filemodestring (STATP, STR). S_TYPEISSEM, S_TYPEISMQ, S_TYPEISSHM and
// S_TYPEISTMO are always false on Linux, so this is strmode of st_mode.
export function filemodestring(st: Stat): Bytes {
	return strmode(st.mode);
}

// ---------------------------------------------------------------------------
// strftime, C locale

const weekday_names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const month_names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
	'October', 'November', 'December'];
const a_wkday = (tp: Tm): string => tp.wday < 0 || tp.wday > 6 ? '?' : weekday_names[tp.wday].slice(0, 3);
const f_wkday = (tp: Tm): string => tp.wday < 0 || tp.wday > 6 ? '?' : weekday_names[tp.wday];
const a_month = (tp: Tm): string => tp.mon < 0 || tp.mon > 11 ? '?' : month_names[tp.mon].slice(0, 3);
const f_month = (tp: Tm): string => tp.mon < 0 || tp.mon > 11 ? '?' : month_names[tp.mon];
const ampm = (tp: Tm): string => tp.hour > 11 ? 'PM' : 'AM';
const lowcase = (s: string): string => s.replace(/[A-Z]+/g, m => m.toLowerCase());
const uppcase = (s: string): string => s.replace(/[a-z]+/g, m => m.toUpperCase());
const isleap = (y: number): boolean => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const INT_MAX = 0x7fffffff;
// Widths beyond this would build strings of gigabytes (C writes them, or
// fails with ERANGE on a bounded buffer); refuse instead of exhausting
// memory.
const WIDTH_LIMIT = 1 << 24;
const checkWidth = (w: number): number => {
	if (w > WIDTH_LIMIT) throw new RangeError('strftime: field width ' + w + ' is too large');
	return w;
};

// iso_week_days: days from the first day of the first ISO week of this
// year to YDAY with week day WDAY.
function iso_week_days(yday: number, wday: number): number {
	const big_enough_multiple_of_7 = (Math.trunc(366 / 7) + 2) * 7;
	return yday - (yday - wday + 4 + big_enough_multiple_of_7) % 7 + 4 - 1;
}

// mktime of a struct tm that localtime produced: its tm_gmtoff pins the
// offset, so no time zone database is needed here.
function tm_to_time(tp: Tm): number {
	let y = tp.year + 1900;
	let m = tp.mon;
	y += Math.floor(m / 12);
	m = ((m % 12) + 12) % 12;
	// days_from_civil (Howard Hinnant's algorithm), March-based years.
	const yy = m < 2 ? y - 1 : y;
	const era = Math.floor(yy / 400);
	const yoe = yy - era * 400;
	const mp = (m + 10) % 12;
	const doy = Math.floor((153 * mp + 2) / 5) + tp.mday - 1;
	const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
	const days = era * 146097 + doe - 719468;
	return days * 86400 + tp.hour * 3600 + tp.min * 60 + tp.sec - tp.gmtoff;
}

// Decimal digits of the time_t T without sign, and whether it is negative.
function timeDigits(t: number): [string, boolean] {
	return [String(Math.abs(t)), t < 0];
}

const ZERO_PAD = 0, ALWAYS_ZERO_PAD = 1, SIGN_PAD = 2, SPACE_PAD = 3, NO_PAD = 4;

// gnulib nstrftime (FORMAT, TP, TZ, NS) as coreutils date runs it: the C
// locale, TZ the local zone, so tm_zone and tm_gmtoff of TP are the zone.
// Configured as on GNU/Linux, gnulib has neither _NL_CURRENT nor
// USE_C_LOCALE, so %a %A %b %B %c %p %P %r %x %X and the E and O modified
// conversions go to the underlying libc strftime (strftime below) one
// conversion at a time, and only the width, padding and case flags apply
// to what it returns.
export function nstrftime(format: Bytes, tm: Tm, ns = 0): Bytes {
	return gnulib_internal(format, tm, false, ZERO_PAD, -1, ns);
}

function gnulib_internal(format: Bytes, tp: Tm, upcase: boolean, yr_spec: number, width: number, ns: number): Bytes {
	let out = '';
	let hour12 = tp.hour;
	if (hour12 > 12) hour12 -= 12;
	else if (hour12 === 0) hour12 = 12;
	const zone = tp.zone ?? '';

	for (let f = 0; f < format.length; width = -1, f++) {
		let pad = ZERO_PAD;
		let to_lowcase = false;
		let to_uppcase = upcase;
		let change_case = false;

		// width_add, add1 and cpy: pad to WIDTH unless '-', with zeros for
		// '0' and '+', spaces otherwise.
		const width_add = (w: number, s: string): void => {
			const _w = pad === NO_PAD || w < 0 ? 0 : checkWidth(w);
			if (s.length < _w) out += (pad === ALWAYS_ZERO_PAD || pad === SIGN_PAD ? '0' : ' ').repeat(_w - s.length);
			out += s;
		};
		const add1 = (c: string): void => width_add(width, c);
		const cpy = (s: string): void => width_add(width, to_lowcase ? lowcase(s) : to_uppcase ? uppcase(s) : s);

		if (format[f] !== '%') {
			add1(format[f]);
			continue;
		}
		const percent = f;

		for (;;) {
			const c = format[++f];
			if (c === '_') pad = SPACE_PAD;
			else if (c === '-') pad = NO_PAD;
			else if (c === '+') pad = SIGN_PAD;
			else if (c === '0') pad = ALWAYS_ZERO_PAD;
			else if (c === '^') to_uppcase = true;
			else if (c === '#') change_case = true;
			else break;
		}
		if (isdigit(format[f])) {
			width = 0;
			do {
				width = width > (INT_MAX - 9) / 10 ? INT_MAX : width * 10 + Number(format[f]);
				++f;
			} while (isdigit(format[f]));
		}
		let modifier = '';
		if (format[f] === 'E' || format[f] === 'O') modifier = format[f++];

		let format_char = format[f] ?? '';

		const bad_format = (): void => { cpy(format.slice(percent, f + 1)); };
		const underlying = (): void => {
			const ubuf = strftime(' %' + modifier + format_char, tp);
			if (ubuf.length) cpy(ubuf.slice(1));
		};

		// The numeric tail shared by DO_NUMBER, DO_YEARISH, DO_TZ_OFFSET...
		const sign_and_padding = (digits: number, buf: string, negative_number: boolean, always_output_a_sign: boolean): void => {
			if (pad === ZERO_PAD) pad = ALWAYS_ZERO_PAD;
			if (width < 0) width = digits;
			const sign_char = negative_number ? '-' : always_output_a_sign ? '+' : '';
			const shortage = width - (sign_char ? 1 : 0) - buf.length;
			const padding = pad === NO_PAD || shortage <= 0 ? 0 : shortage;
			if (sign_char) {
				if (pad === SPACE_PAD) {
					out += ' '.repeat(checkWidth(padding));
					width -= padding;
				}
				width_add(0, sign_char);
				width--;
			}
			cpy(buf);
		};
		const number_body = (digits: number, u: number, negative_number: boolean, always_output_a_sign: boolean, tz_colon_mask: number): void => {
			if (modifier === 'O' && !negative_number) { underlying(); return; }
			// u_number_value is an unsigned int; a negative number was
			// converted modulo 2^32 and is negated back here.
			let uv = u >>> 0;
			if (negative_number) uv = (-uv) >>> 0;
			let buf = '';
			do {
				if (tz_colon_mask & 1) buf = ':' + buf;
				tz_colon_mask >>= 1;
				buf = String(uv % 10) + buf;
				uv = Math.floor(uv / 10);
			} while (uv !== 0 || tz_colon_mask !== 0);
			sign_and_padding(digits, buf, negative_number, always_output_a_sign);
		};
		const do_number = (digits: number, v: number): void => number_body(digits, v, v < 0, false, 0);
		const do_signed_number = (digits: number, negative: boolean, u: number): void => number_body(digits, u, negative, false, 0);
		const do_number_spacepad = (digits: number, v: number): void => {
			if (pad === ZERO_PAD) pad = SPACE_PAD;
			do_number(digits, v);
		};
		const do_yearish = (digits: number, negative: boolean, u: number): void => {
			if (pad === ZERO_PAD) pad = yr_spec;
			const always = pad === SIGN_PAD && ((digits === 2 ? 99 : 9999) < (u >>> 0) || digits < width);
			number_body(digits, u, negative, always, 0);
		};
		const do_tz_offset = (digits: number, mask: number, u: number, negative: boolean): void =>
			number_body(digits, u, negative, true, mask);
		const subformat = (subfmt: string, subwidth: number): void => {
			width_add(width, gnulib_internal(subfmt, tp, to_uppcase, pad, subwidth, ns));
		};

		switch (format_char) {
		case '%':
			if (f - 1 !== percent) { --f; bad_format(); break; }
			add1('%');
			break;
		case 'a':
		case 'A':
			if (modifier) { bad_format(); break; }
			if (change_case) { to_uppcase = true; to_lowcase = false; }
			underlying();
			break;
		case 'b':
		case 'h':
		case 'B':
			if (change_case) { to_uppcase = true; to_lowcase = false; }
			if (modifier === 'E') { bad_format(); break; }
			underlying();
			break;
		case 'c':
			if (modifier === 'O') { bad_format(); break; }
			underlying();
			break;
		case 'C': {
			if (modifier === 'E') { underlying(); break; }
			const negative_year = tp.year < -1900;
			const zero_thru_1899 = !negative_year && tp.year < 0;
			const century = Math.trunc((tp.year - 99 * (zero_thru_1899 ? 1 : 0)) / 100) + 19;
			do_yearish(2, negative_year, century);
			break;
		}
		case 'x':
			if (modifier === 'O') { bad_format(); break; }
			underlying();
			break;
		case 'D':
			if (modifier) { bad_format(); break; }
			subformat('%m/%d/%y', -1);
			break;
		case 'd':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.mday);
			break;
		case 'e':
			if (modifier === 'E') { bad_format(); break; }
			do_number_spacepad(2, tp.mday);
			break;
		case 'F': {
			if (modifier) { bad_format(); break; }
			let subwidth: number;
			if (pad === ZERO_PAD && width < 0) {
				pad = SIGN_PAD;
				subwidth = 4;
			} else {
				subwidth = width - 6;
				if (subwidth < 0) subwidth = 0;
			}
			subformat('%Y-%m-%d', subwidth);
			break;
		}
		case 'H':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.hour);
			break;
		case 'I':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, hour12);
			break;
		case 'k':
			if (modifier === 'E') { bad_format(); break; }
			do_number_spacepad(2, tp.hour);
			break;
		case 'l':
			if (modifier === 'E') { bad_format(); break; }
			do_number_spacepad(2, hour12);
			break;
		case 'j':
			if (modifier === 'E') { bad_format(); break; }
			do_signed_number(3, tp.yday < -1, tp.yday + 1);
			break;
		case 'M':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.min);
			break;
		case 'm':
			if (modifier === 'E') { bad_format(); break; }
			do_signed_number(2, tp.mon < -1, tp.mon + 1);
			break;
		case 'N': {
			if (modifier === 'E') { bad_format(); break; }
			let n = ns;
			const ns_digits = 9;
			if (width <= 0) width = ns_digits;
			let ndigs = ns_digits;
			while (width < ndigs || (1 < ndigs && n % 10 === 0)) { ndigs--; n = Math.trunc(n / 10); }
			let buf = '';
			for (let j = ndigs; 0 < j; j--) { buf = String(n % 10) + buf; n = Math.trunc(n / 10); }
			if (pad === ZERO_PAD) pad = ALWAYS_ZERO_PAD;
			width_add(0, to_lowcase ? lowcase(buf) : to_uppcase ? uppcase(buf) : buf);
			width_add(width - ndigs, '');
			break;
		}
		case 'n':
			add1('\n');
			break;
		case 'P':
		case 'p':
			if (format_char === 'P') {
				to_lowcase = true;
				format_char = 'p';
			}
			if (change_case) { to_uppcase = false; to_lowcase = true; }
			underlying();
			break;
		case 'q':
			do_signed_number(1, false, ((tp.mon * 11) >> 5) + 1);
			break;
		case 'R':
			subformat('%H:%M', -1);
			break;
		case 'r':
			underlying();
			break;
		case 'S':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.sec);
			break;
		case 's': {
			const [buf, negative] = timeDigits(tm_to_time(tp));
			sign_and_padding(1, buf, negative, false);
			break;
		}
		case 'X':
			if (modifier === 'O') { bad_format(); break; }
			underlying();
			break;
		case 'T':
			subformat('%H:%M:%S', -1);
			break;
		case 't':
			add1('\t');
			break;
		case 'u':
			do_number(1, (tp.wday - 1 + 7) % 7 + 1);
			break;
		case 'U':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, Math.trunc((tp.yday - tp.wday + 7) / 7));
			break;
		case 'V':
		case 'g':
		case 'G': {
			if (modifier === 'E') { bad_format(); break; }
			const year = tp.year + (tp.year < 0 ? 1900 % 400 : 1900 % 400 - 400);
			let year_adjust = 0;
			let days = iso_week_days(tp.yday, tp.wday);
			if (days < 0) {
				year_adjust = -1;
				days = iso_week_days(tp.yday + (365 + (isleap(year - 1) ? 1 : 0)), tp.wday);
			} else {
				const d = iso_week_days(tp.yday - (365 + (isleap(year) ? 1 : 0)), tp.wday);
				if (0 <= d) {
					year_adjust = 1;
					days = d;
				}
			}
			if (format_char === 'g') {
				const yy = (tp.year % 100 + year_adjust) % 100;
				do_yearish(2, false, 0 <= yy ? yy : tp.year < -1900 - year_adjust ? -yy : yy + 100);
			} else if (format_char === 'G') {
				do_yearish(4, tp.year < -1900 - year_adjust, tp.year + 1900 + year_adjust);
			} else {
				do_number(2, Math.trunc(days / 7) + 1);
			}
			break;
		}
		case 'W':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, Math.trunc((tp.yday - (tp.wday - 1 + 7) % 7 + 7) / 7));
			break;
		case 'w':
			if (modifier === 'E') { bad_format(); break; }
			do_number(1, tp.wday);
			break;
		case 'Y':
			if (modifier === 'E') { underlying(); break; }
			if (modifier === 'O') { bad_format(); break; }
			do_yearish(4, tp.year < -1900, tp.year + 1900);
			break;
		case 'y': {
			if (modifier === 'E') { underlying(); break; }
			let yy = tp.year % 100;
			if (yy < 0) yy = tp.year < -1900 ? -yy : yy + 100;
			do_yearish(2, false, yy);
			break;
		}
		case 'Z':
			if (change_case) { to_uppcase = false; to_lowcase = true; }
			cpy(zone);
			break;
		case ':':
		case 'z': {
			let colons = 0;
			if (format_char === ':') {
				for (colons = 1; format[f + colons] === ':'; colons++) continue;
				if (format[f + colons] !== 'z') { bad_format(); break; }
				f += colons;
			}
			if (tp.isdst < 0) break;
			const diff = tp.gmtoff;
			const negative = diff < 0 || (diff === 0 && zone[0] === '-');
			const hour_diff = Math.trunc(diff / 60 / 60);
			const min_diff = Math.trunc(diff / 60) % 60;
			const sec_diff = diff % 60;
			const hh_mm = () => do_tz_offset(6, 0o4, hour_diff * 100 + min_diff, negative);
			const hh_mm_ss = () => do_tz_offset(9, 0o24, hour_diff * 10000 + min_diff * 100 + sec_diff, negative);
			if (colons === 0) do_tz_offset(5, 0, hour_diff * 100 + min_diff, negative);
			else if (colons === 1) hh_mm();
			else if (colons === 2) hh_mm_ss();
			else if (colons === 3) {
				if (sec_diff !== 0) hh_mm_ss();
				else if (min_diff !== 0) hh_mm();
				else do_tz_offset(3, 0, hour_diff, negative);
			} else bad_format();
			break;
		}
		case '':
			// A '%' at the end of the format, a GNU extension.
			--f;
			bad_format();
			break;
		default:
			bad_format();
			break;
		}
	}
	return out;
}

// glibc 2.41 strftime (FORMAT, TP) in the C locale, which find's -printf
// time directives and -ls call. Returns the whole result; the C function's
// buffer limit does not apply.
export function strftime(format: Bytes, tm: Tm): Bytes {
	return glibc_internal(format, tm);
}

function glibc_internal(format: Bytes, tp: Tm): Bytes {
	let out = '';
	let hour12 = tp.hour;
	if (hour12 > 12) hour12 -= 12;
	else if (hour12 === 0) hour12 = 12;
	const zone = tp.zone ?? '';

	for (let f = 0; f < format.length; f++) {
		if (format[f] !== '%') {
			out += format[f];
			continue;
		}
		let pad = '';
		let width = -1;
		let to_lowcase = false;
		let to_uppcase = false;
		let change_case = false;

		// add: pad to WIDTH with zeros for the '0' flag, spaces otherwise,
		// even under the '-' flag.
		const add = (s: string): void => {
			const delta = width - s.length;
			if (delta > 0) out += (pad === '0' ? '0' : ' ').repeat(checkWidth(delta));
			out += s;
		};
		const cpy = (s: string): void => add(to_lowcase ? lowcase(s) : to_uppcase ? uppcase(s) : s);

		for (;;) {
			const c = format[++f];
			if (c === '_' || c === '-' || c === '0') pad = c;
			else if (c === '^') to_uppcase = true;
			else if (c === '#') change_case = true;
			else break;
		}
		if (isdigit(format[f])) {
			width = 0;
			do {
				width = width > (INT_MAX - 9) / 10 ? INT_MAX : width * 10 + Number(format[f]);
				++f;
			} while (isdigit(format[f]));
		}
		let modifier = '';
		if (format[f] === 'E' || format[f] === 'O') modifier = format[f++];

		let format_char = format[f] ?? '';

		// bad_format prints from the last '%' up to here, so "%E%" prints
		// "%" and "%+5Y" prints "%+" (and then "5Y" as text).
		const bad_format = (): void => {
			let start = f;
			while (format[start] !== '%') start--;
			cpy(format.slice(start, f + 1));
		};

		const sign_and_padding = (digits: number, buf: string, negative_number: boolean): void => {
			if (negative_number) buf = '-' + buf;
			if (pad !== '-') {
				const padding = digits - buf.length;
				if (padding > 0) {
					if (pad === '_') {
						out += ' '.repeat(checkWidth(padding));
						width = width > padding ? width - padding : 0;
					} else {
						if (negative_number) {
							buf = buf.slice(1);
							out += '-';
						}
						out += '0'.repeat(checkWidth(padding));
						width = 0;
					}
				}
			}
			cpy(buf);
		};
		const do_number = (d: number, number_value: number): void => {
			const digits = d > width ? d : width;
			// O asks for the locale's alternate digits; the C locale has
			// none, so the plain number follows.
			const negative_number = number_value < 0;
			let u = number_value >>> 0;
			if (negative_number) u = (-u) >>> 0;
			sign_and_padding(digits, String(u), negative_number);
		};
		const do_number_spacepad = (d: number, v: number): void => {
			if (pad !== '0' && pad !== '-') pad = '_';
			do_number(d, v);
		};
		const subformat = (subfmt: string): void => {
			const s = glibc_internal(subfmt, tp);
			add(to_uppcase ? uppcase(s) : s);
		};

		switch (format_char) {
		case '%':
			if (modifier) { bad_format(); break; }
			add('%');
			break;
		case 'a':
			if (modifier) { bad_format(); break; }
			if (change_case) { to_uppcase = true; to_lowcase = false; }
			cpy(a_wkday(tp));
			break;
		case 'A':
			if (modifier) { bad_format(); break; }
			if (change_case) { to_uppcase = true; to_lowcase = false; }
			cpy(f_wkday(tp));
			break;
		case 'b':
		case 'h':
			if (change_case) { to_uppcase = true; to_lowcase = false; }
			if (modifier === 'E') { bad_format(); break; }
			cpy(a_month(tp));
			break;
		case 'B':
			if (modifier === 'E') { bad_format(); break; }
			if (change_case) { to_uppcase = true; to_lowcase = false; }
			cpy(f_month(tp));
			break;
		case 'c':
			if (modifier === 'O') { bad_format(); break; }
			subformat('%a %b %e %H:%M:%S %Y');
			break;
		case 'C': {
			const year = tp.year + 1900;
			do_number(1, Math.trunc(year / 100) - (year % 100 < 0 ? 1 : 0));
			break;
		}
		case 'x':
			if (modifier === 'O') { bad_format(); break; }
			subformat('%m/%d/%y');
			break;
		case 'D':
			if (modifier) { bad_format(); break; }
			subformat('%m/%d/%y');
			break;
		case 'd':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.mday);
			break;
		case 'e':
			if (modifier === 'E') { bad_format(); break; }
			do_number_spacepad(2, tp.mday);
			break;
		case 'F':
			if (modifier) { bad_format(); break; }
			subformat('%Y-%m-%d');
			break;
		case 'H':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.hour);
			break;
		case 'I':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, hour12);
			break;
		case 'k':
			if (modifier === 'E') { bad_format(); break; }
			do_number_spacepad(2, tp.hour);
			break;
		case 'l':
			if (modifier === 'E') { bad_format(); break; }
			do_number_spacepad(2, hour12);
			break;
		case 'j':
			if (modifier === 'E') { bad_format(); break; }
			do_number(3, 1 + tp.yday);
			break;
		case 'M':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.min);
			break;
		case 'm':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.mon + 1);
			break;
		case 'n':
			add('\n');
			break;
		case 'P':
		case 'p':
			if (format_char === 'P') {
				to_lowcase = true;
				format_char = 'p';
			}
			if (change_case) { to_uppcase = false; to_lowcase = true; }
			cpy(ampm(tp));
			break;
		case 'R':
			subformat('%H:%M');
			break;
		case 'r':
			subformat('%I:%M:%S %p');
			break;
		case 'S':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, tp.sec);
			break;
		case 's': {
			const [buf, negative] = timeDigits(tm_to_time(tp));
			sign_and_padding(1, buf, negative);
			break;
		}
		case 'X':
			if (modifier === 'O') { bad_format(); break; }
			subformat('%H:%M:%S');
			break;
		case 'T':
			subformat('%H:%M:%S');
			break;
		case 't':
			add('\t');
			break;
		case 'u':
			do_number(1, (tp.wday - 1 + 7) % 7 + 1);
			break;
		case 'U':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, Math.trunc((tp.yday - tp.wday + 7) / 7));
			break;
		case 'V':
		case 'g':
		case 'G': {
			if (modifier === 'E') { bad_format(); break; }
			let year = tp.year + 1900;
			let days = iso_week_days(tp.yday, tp.wday);
			if (days < 0) {
				year--;
				days = iso_week_days(tp.yday + (365 + (isleap(year) ? 1 : 0)), tp.wday);
			} else {
				const d = iso_week_days(tp.yday - (365 + (isleap(year) ? 1 : 0)), tp.wday);
				if (0 <= d) {
					year++;
					days = d;
				}
			}
			if (format_char === 'g') do_number(2, (year % 100 + 100) % 100);
			else if (format_char === 'G') do_number(1, year);
			else do_number(2, Math.trunc(days / 7) + 1);
			break;
		}
		case 'W':
			if (modifier === 'E') { bad_format(); break; }
			do_number(2, Math.trunc((tp.yday - (tp.wday - 1 + 7) % 7 + 7) / 7));
			break;
		case 'w':
			if (modifier === 'E') { bad_format(); break; }
			do_number(1, tp.wday);
			break;
		case 'Y':
			if (modifier === 'O') { bad_format(); break; }
			do_number(1, tp.year + 1900);
			break;
		case 'y':
			do_number(2, (tp.year % 100 + 100) % 100);
			break;
		case 'Z':
			if (change_case) { to_uppcase = false; to_lowcase = true; }
			cpy(zone);
			break;
		case 'z': {
			if (tp.isdst < 0) break;
			let diff = tp.gmtoff;
			if (diff < 0) {
				add('-');
				diff = -diff;
			} else add('+');
			diff = Math.trunc(diff / 60);
			do_number(4, Math.trunc(diff / 60) * 100 + diff % 60);
			break;
		}
		case '':
			// A '%' at the end of the format, a GNU extension.
			--f;
			bad_format();
			break;
		default:
			bad_format();
			break;
		}
	}
	return out;
}
