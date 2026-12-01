// musl src/stdlib/strtod.c over src/internal/floatscan.c (MIT) for
// double: leading isspace () skipped, an optional sign, "inf",
// "infinity", "nan" with an optional "(chars)", hexadecimal floats with
// an optional binary exponent, decimal floats with an optional exponent.
// Decimal values round to nearest as musl's decfloat does (the JS number
// parser is correctly rounded too); hexadecimal mantissas round to
// nearest even. END is the index after the converted text, 0 when nothing
// converts. The C locale: '.' is the radix point.

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
const isspace = (c: number): boolean => c === 32 || (c >= 9 && c <= 13);
const isdigit = (c: number): boolean => c >= 48 && c <= 57;
const hexval = (c: number): number => (isdigit(c) ? c - 48 : (c | 32) >= 97 && (c | 32) <= 102 ? (c | 32) - 87 : -1);

function lower(s: string, i: number, word: string): number {
	let n = 0;
	while (n < word.length && (at(s, i + n) | 32) === word.charCodeAt(n)) n++;
	return n;
}

function hexfloat(s: string, i: number): { value: number; end: number } | null {
	let mant = 0n, exp = 0, gotdig = false, gotrad = false;
	for (;; i++) {
		const c = at(s, i);
		if (c === 46 && !gotrad) {
			gotrad = true;
			continue;
		}
		const v = hexval(c);
		if (v < 0) break;
		gotdig = true;
		mant = mant * 16n + BigInt(v);
		if (gotrad) exp -= 4;
	}
	if (!gotdig) return null;
	if ((at(s, i) | 32) === 112) {
		let j = i + 1, neg = false;
		if (at(s, j) === 43 || at(s, j) === 45) neg = at(s, j++) === 45;
		if (isdigit(at(s, j))) {
			let e = 0;
			while (isdigit(at(s, j))) {
				if (e < 100000) e = e * 10 + at(s, j) - 48;
				j++;
			}
			exp += neg ? -e : e;
			i = j;
		}
	}
	if (mant === 0n) return { value: 0, end: i };
	// round the mantissa to 53 bits (fewer when subnormal), ties to even
	const bits = mant.toString(2).length;
	const e2 = exp + bits - 1;
	let keep = 53;
	if (e2 < -1022) keep = Math.max(0, 53 - (-1022 - e2));
	const shift = bits - keep;
	if (shift > 0) {
		const half = 1n << BigInt(shift - 1);
		const rem = mant & ((1n << BigInt(shift)) - 1n);
		mant >>= BigInt(shift);
		if (rem > half || (rem === half && (mant & 1n))) mant++;
		exp += shift;
	}
	let value = Number(mant);
	while (exp > 0) {
		const step = Math.min(exp, 1000);
		value *= 2 ** step;
		exp -= step;
	}
	while (exp < 0) {
		const step = Math.min(-exp, 1000);
		value /= 2 ** step;
		exp += step;
	}
	return { value, end: i };
}

export function strtod(s: string): { value: number; end: number } {
	let i = 0;
	while (isspace(at(s, i))) i++;
	let sign = 1;
	if (at(s, i) === 43 || at(s, i) === 45) {
		if (at(s, i) === 45) sign = -1;
		i++;
	}
	const inf = lower(s, i, 'infinity');
	if (inf === 8) return { value: sign * Infinity, end: i + 8 };
	if (inf >= 3) return { value: sign * Infinity, end: i + 3 };
	if (lower(s, i, 'nan') === 3) {
		let j = i + 3;
		if (at(s, j) === 40) {
			let k = j + 1;
			for (;;) {
				const c = at(s, k);
				if (isdigit(c) || ((c | 32) >= 97 && (c | 32) <= 122) || c === 95) k++;
				else break;
			}
			if (at(s, k) === 41) j = k + 1;
		}
		return { value: NaN, end: j };
	}
	if (at(s, i) === 48 && (at(s, i + 1) | 32) === 120) {
		const h = hexfloat(s, i + 2);
		if (h) return { value: sign * h.value, end: h.end };
		return { value: sign * 0, end: i + 1 };
	}
	let j = i, digits = '', gotdig = false, gotrad = false;
	for (;; j++) {
		const c = at(s, j);
		if (c === 46 && !gotrad) {
			gotrad = true;
			digits += '.';
			continue;
		}
		if (!isdigit(c)) break;
		gotdig = true;
		digits += s[j];
	}
	if (!gotdig) return { value: 0, end: 0 };
	if ((at(s, j) | 32) === 101) {
		let k = j + 1;
		let ex = 'e';
		if (at(s, k) === 43 || at(s, k) === 45) ex += s[k++];
		if (isdigit(at(s, k))) {
			while (isdigit(at(s, k))) ex += s[k++];
			digits += ex;
			j = k;
		}
	}
	return { value: sign * Number(digits.startsWith('.') ? '0' + digits : digits), end: j };
}

export const atof = (s: string): number => strtod(s).value;

// The errno musl's __floatscan () leaves for strtod (): EINVAL when nothing
// converts; ERANGE when a decimal overflows, underflows to zero or is an
// inexact subnormal (unless rounding carried it into the next binade:
// decfloat () then clears its denormal flag), and when a hexadecimal
// exponent is out of range before rounding or the result rounds to zero.
// A hexadecimal value that only rounds up to infinity keeps errno.
import { errnoState } from './module.ts';
import { EINVAL as SD_EINVAL, ERANGE as SD_ERANGE } from './errno.ts';

const sdPow2 = (n: number): bigint => 1n << BigInt(n);
const sdPow10 = (n: number): bigint => 10n ** BigInt(n);

// M * 10^X10 * 2^X2 compared with N * 2^Y2 (all finite, M and N >= 0)
function sdCmp(m: bigint, x10: number, x2: number, n: bigint, y2: number): number {
	let l = m, r = n;
	if (x10 >= 0) l *= sdPow10(x10);
	else r *= sdPow10(-x10);
	const d = x2 - y2;
	if (d >= 0) l *= sdPow2(d);
	else r *= sdPow2(-d);
	return l < r ? -1 : l > r ? 1 : 0;
}

// a finite double as N * 2^E with N >= 0
function sdSplit(v: number): { n: bigint; e: number } {
	const dv = new DataView(new ArrayBuffer(8));
	dv.setFloat64(0, Math.abs(v));
	const hi = dv.getUint32(0), lo = dv.getUint32(4);
	const be = hi >>> 20;
	let n = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
	if (be) n |= 1n << 52n;
	return { n, e: (be ? be : 1) - 1075 };
}

// scanexp (): the decimal exponent at I, saturating like musl's long long
function sdExp(s: string, i: number): { e: number; end: number } | null {
	let neg = false;
	if (at(s, i) === 43 || at(s, i) === 45) neg = at(s, i++) === 45;
	if (!isdigit(at(s, i))) return null;
	let e = 0;
	for (; isdigit(at(s, i)); i++) if (e < 1e17) e = e * 10 + at(s, i) - 48;
	return { e: neg ? -e : e, end: i };
}

function floatscanErrno(s: string, r: { value: number; end: number }): number {
	if (r.end === 0) return SD_EINVAL;
	let i = 0;
	while (isspace(at(s, i))) i++;
	if (at(s, i) === 43 || at(s, i) === 45) i++;
	if ((at(s, i) | 32) === 105 || (at(s, i) | 32) === 110) return 0;
	if (at(s, i) === 48 && (at(s, i + 1) | 32) === 120) {
		i += 2;
		let rp = 0, dc = 0, gotrad = false, nonzero = false;
		for (; at(s, i) === 48; i++);
		if (at(s, i) === 46) {
			gotrad = true;
			for (i++; at(s, i) === 48; i++) rp--;
		}
		for (;; i++) {
			const c = at(s, i);
			if (c === 46) {
				if (gotrad) break;
				rp = dc;
				gotrad = true;
			} else if (hexval(c) >= 0) {
				if (c !== 48) nonzero = true;
				dc++;
			} else break;
		}
		if (!nonzero) return 0;
		if (!gotrad) rp = dc;
		let e2 = 0;
		if ((at(s, i) | 32) === 112) e2 = sdExp(s, i + 1)?.e ?? 0;
		e2 += 4 * rp - 32;
		if (e2 > 1074 || e2 < -1300) return SD_ERANGE;
		return r.value === 0 ? SD_ERANGE : 0;
	}
	// decimal: the digits M, the value M * 10^X and lrp of musl
	let digits = '', frac = 0, gotrad = false, lead = true, lrp = 0, dc = 0;
	for (;; i++) {
		const c = at(s, i);
		if (c === 46) {
			if (gotrad) break;
			gotrad = true;
			lrp = dc;
		} else if (isdigit(c)) {
			if (gotrad) frac++;
			if (lead && c === 48) {
				if (gotrad) lrp--;
				continue;
			}
			lead = false;
			digits += s[i];
			dc++;
		} else break;
	}
	if (!gotrad) lrp = dc;
	let e10 = 0;
	if ((at(s, i) | 32) === 101) e10 = sdExp(s, i + 1)?.e ?? 0;
	if (!/[1-9]/.test(digits)) return 0;
	lrp += e10;
	if (lrp > 537 || lrp < -1300) return SD_ERANGE;
	if (!isFinite(r.value)) return SD_ERANGE;
	const m = BigInt(digits);
	const x10 = e10 - frac;
	if (sdCmp(m, x10, 0, 1n, -1022) >= 0) return 0;
	const d = sdSplit(r.value);
	const c = sdCmp(m, x10, 0, d.n, d.e);
	if (c === 0) return 0;
	const pow2 = d.n !== 0n && (d.n & (d.n - 1n)) === 0n;
	if (pow2 && c < 0 && sdCmp(m, x10, 0, 1n, -1074) >= 0) return 0;
	return SD_ERANGE;
}

// strtod () with musl's errno: set on EINVAL or ERANGE, otherwise kept
export function strtod_errno(s: string): { value: number; end: number } {
	const r = strtod(s);
	const e = floatscanErrno(s, r);
	if (e) errnoState.errno = e;
	return r;
}
