// Exact rounding for the x87 unit. The TS engines keep ST registers as doubles, but the
// hardware rounds every result to the precision control (24, 53 or 64 bits) with the
// rounding control, and the precision exception (PE), the round-up indicator (C1) and the
// underflow and overflow flags of stores all depend on the exact result. Every operand here
// is a double (or an integer), so the exact sum, product, quotient and root can be formed in
// BigInt and rounded once; a double-double fast path covers the common sums and products.

export const RC_NEAREST = 0;
export const RC_DOWN = 1;
export const RC_UP = 2;
export const RC_ZERO = 3;

export const FL_IE = 0x01;
export const FL_DE = 0x02;
export const FL_ZE = 0x04;
export const FL_OE = 0x08;
export const FL_UE = 0x10;
export const FL_PE = 0x20;

// target formats as (significand bits, unbiased exponent of the smallest and largest normal)
export const EXT_EMIN = -16382;
export const EXT_EMAX = 16383;
export const F32_EMIN = -126;
export const F32_EMAX = 127;
export const F64_EMIN = -1022;
export const F64_EMAX = 1023;

const cvt = new Float64Array(1);
const cvtW = new Uint32Array(cvt.buffer);

export function hiWord(x: number): number {
	cvt[0] = x;
	return cvtW[1];
}

export function loWord(x: number): number {
	cvt[0] = x;
	return cvtW[0];
}

// only for finite values: a NaN passed around as a JS number may lose its payload
export function fromWords(hi: number, lo: number): number {
	cvtW[1] = hi >>> 0;
	cvtW[0] = lo >>> 0;
	return cvt[0];
}

function pow2(n: number): number {
	return fromWords(((n + 1023) << 20) >>> 0, 0);
}

// x * 2^n for an x whose scaled value is representable (the last step rounds once otherwise)
export function ldexp(x: number, n: number): number {
	while (n > 1000) {
		x *= pow2(1000);
		n -= 1000;
		if (!Number.isFinite(x)) return x;
	}
	while (n < -1000) {
		x *= pow2(-1000);
		n += 1000;
		if (x === 0) return x;
	}
	return x * pow2(n);
}

export function bitLen(m: bigint): number {
	const n = Number(m);
	if (n < 4294967296) return 32 - Math.clz32(n);
	if (n < 9007199254740992) return 64 - Math.clz32(Math.floor(n / 4294967296));
	if (Number.isFinite(n)) {
		// Number() rounds to nearest, so a value just below 2^k may come back as 2^k
		const k = ((hiWord(n) >>> 20) & 0x7FF) - 1022;
		return (m >> BigInt(k - 1)) === 0n ? k - 1 : k;
	}
	return m.toString(2).length;
}

// exponent of the leading bit of a finite nonzero double
export function expOf(x: number): number {
	const hi = hiWord(x);
	const e = (hi >>> 20) & 0x7FF;
	if (e !== 0) return e - 1023;
	const lo = loWord(x);
	const fh = hi & 0xFFFFF;
	return fh !== 0 ? -1043 - Math.clz32(fh) + 12 : -1075 - Math.clz32(lo) + 32;
}

// exact value of a finite nonzero double as m * 2^e
export interface Fin {
	neg: boolean;
	m: bigint;
	e: number;
}

export function finOf(x: number): Fin {
	const hi = hiWord(x);
	const lo = loWord(x);
	const exp = (hi >>> 20) & 0x7FF;
	const frac = (hi & 0xFFFFF) * 4294967296 + lo;
	const neg = (hi >>> 31) !== 0;
	if (exp === 0) return { neg, m: BigInt(frac), e: -1074 };
	return { neg, m: BigInt(frac + 4503599627370496), e: exp - 1075 };
}

// correctly rounded (nearest even) double of k * 2^e, with gradual underflow
export function bigToF64(k: bigint, e: number): number {
	if (k === 0n) return 0;
	const L = bitLen(k);
	const E = e + L - 1;
	if (E > 1024) return Infinity;
	let prec = 53;
	if (E < F64_EMIN) prec = 53 - (F64_EMIN - E);
	if (prec < 0) return 0;
	if (L > prec) {
		const shift = L - prec;
		const sh = BigInt(shift);
		let keep = k >> sh;
		const rest = k & ((1n << sh) - 1n);
		const half = 1n << (sh - 1n);
		if (rest > half || (rest === half && (keep & 1n) !== 0n)) keep += 1n;
		k = keep;
		e += shift;
	}
	return ldexp(Number(k), e);
}

// result of the last rounding: the double nearest the rounded value, and the flags
export const rr = {
	value: 0,
	inexact: false,
	up: false,
	tiny: false,
	overflow: false,
};

function setRr(value: number, inexact: boolean, up: boolean, tiny: boolean, overflow: boolean): void {
	rr.value = value;
	rr.inexact = inexact;
	rr.up = up;
	rr.tiny = tiny;
	rr.overflow = overflow;
}

// rounds (m + sticky) * 2^e, m > 0, to p significand bits in a format with normal exponents
// emin..emax. sticky stands for a nonzero tail below the last bit of m. Tininess is
// detected after rounding, as on x86.
export function roundFin(neg: boolean, m: bigint, e: number, sticky: boolean, p: number, rc: number, emin: number, emax: number): void {
	const L = bitLen(m);
	const E = e + L - 1;
	let shift = L - p;
	let tiny = false;
	if (E < emin) {
		tiny = true;
		if (E === emin - 1) {
			// a value just below 2^emin that rounds up to it with an unbounded exponent is not tiny
			const s0 = L - p;
			const ones = (1n << BigInt(p)) - 1n;
			const k0 = s0 > 0 ? m >> BigInt(s0) : m << BigInt(-s0);
			if (k0 === ones && roundsUp(m, s0, sticky, k0, neg, rc)) tiny = false;
		}
		shift += emin - E;
	}
	let keep: bigint;
	let nonzero: boolean;
	let up: boolean;
	if (shift > 0) {
		const sh = BigInt(shift);
		keep = m >> sh;
		nonzero = sticky || (m & ((1n << sh) - 1n)) !== 0n;
		up = nonzero && roundsUp(m, shift, sticky, keep, neg, rc);
	} else {
		keep = shift < 0 ? m << BigInt(-shift) : m;
		nonzero = sticky;
		up = sticky && (rc === RC_UP ? !neg : rc === RC_DOWN ? neg : false);
	}
	if (up) keep += 1n;
	let eK = e + shift;
	if (keep === 1n << BigInt(p)) {
		keep >>= 1n;
		eK += 1;
	}
	if (keep !== 0n && eK + bitLen(keep) - 1 > emax) {
		const toInf = rc === RC_NEAREST || (rc === RC_UP && !neg) || (rc === RC_DOWN && neg);
		const mag = toInf ? Infinity : bigToF64((1n << BigInt(p)) - 1n, emax - p + 1);
		setRr(neg ? -mag : mag, true, toInf, false, true);
		return;
	}
	const mag = bigToF64(keep, eK);
	setRr(neg ? -mag : mag, nonzero, up, tiny, false);
}

// whether the bits of m below position `shift` (plus sticky) round the kept part up
function roundsUp(m: bigint, shift: number, sticky: boolean, keep: bigint, neg: boolean, rc: number): boolean {
	if (shift <= 0) return sticky && (rc === RC_UP ? !neg : rc === RC_DOWN ? neg : false);
	const sh = BigInt(shift);
	const rest = m & ((1n << sh) - 1n);
	const nonzero = sticky || rest !== 0n;
	if (!nonzero) return false;
	switch (rc) {
		case RC_NEAREST: {
			const half = 1n << (sh - 1n);
			if (rest > half) return true;
			if (rest < half) return false;
			return sticky || (keep & 1n) !== 0n;
		}
		case RC_DOWN:
			return neg;
		case RC_UP:
			return !neg;
		default:
			return false;
	}
}

// ---- exact operations on finite nonzero doubles; each leaves its result in rr ----

const GAP = 140;

// tests compare the double-double fast paths against the BigInt path
let fastPaths = true;
export function setFastPaths(on: boolean): void {
	fastPaths = on;
}

// a + b (signs included), rounded; returns false for an exact zero sum
export function addRound(a: number, b: number, p: number, rc: number): boolean {
	if (fastPaths) {
		if (addFast(a, b, p, rc)) return rr.value !== 0 || rr.inexact;
	}
	const x = finOf(a);
	const y = finOf(b);
	let big = x;
	let small = y;
	if (small.e + bitLen(small.m) > big.e + bitLen(big.m)) {
		big = y;
		small = x;
	}
	const gap = big.e - small.e;
	let m: bigint;
	let e: number;
	let sticky = false;
	let neg: boolean;
	if (gap > GAP + bitLen(small.m)) {
		// the smaller operand lies entirely below the rounding position: it only decides the
		// direction of the tail
		const mb = big.m << BigInt(GAP);
		e = big.e - GAP;
		neg = big.neg;
		sticky = true;
		m = big.neg === small.neg ? mb : mb - 1n;
	} else {
		let ma: bigint;
		let mb: bigint;
		if (x.e >= y.e) {
			ma = x.m << BigInt(x.e - y.e);
			mb = y.m;
			e = y.e;
		} else {
			ma = x.m;
			mb = y.m << BigInt(y.e - x.e);
			e = x.e;
		}
		const s = (x.neg ? -ma : ma) + (y.neg ? -mb : mb);
		if (s === 0n) return false;
		neg = s < 0n;
		m = neg ? -s : s;
	}
	roundFin(neg, m, e, sticky, p, rc, EXT_EMIN, EXT_EMAX);
	return true;
}

export function mulRound(a: number, b: number, p: number, rc: number): void {
	if (fastPaths && mulFast(a, b, p, rc)) return;
	const x = finOf(a);
	const y = finOf(b);
	roundFin(x.neg !== y.neg, x.m * y.m, x.e + y.e, false, p, rc, EXT_EMIN, EXT_EMAX);
}

export function divRound(a: number, b: number, p: number, rc: number): void {
	if (fastPaths && divFast(a, b, p, rc)) return;
	const x = finOf(a);
	const y = finOf(b);
	const shift = Math.max(0, p + 3 + bitLen(y.m) - bitLen(x.m));
	const n = x.m << BigInt(shift);
	const q = n / y.m;
	const r = n - q * y.m;
	roundFin(x.neg !== y.neg, q, x.e - y.e - shift, r !== 0n, p, rc, EXT_EMIN, EXT_EMAX);
}

// sqrt of a positive finite double
export function sqrtRound(a: number, p: number, rc: number): void {
	if (fastPaths && sqrtFast(a, p, rc)) return;
	const x = finOf(a);
	let m = x.m;
	let e = x.e;
	const want = 2 * (p + 3);
	let shift = Math.max(0, want - bitLen(m));
	if (((e - shift) & 1) !== 0) shift += 1;
	m <<= BigInt(shift);
	e -= shift;
	const s = isqrt(m);
	roundFin(false, s, e / 2, s * s !== m, p, rc, EXT_EMIN, EXT_EMAX);
}

function isqrt(n: bigint): bigint {
	if (n < 2n) return n;
	let x = BigInt(Math.floor(Math.sqrt(Number(n))));
	if (x === 0n) x = 1n;
	// one Newton step from any start lands at or above the floor root, and the steps after
	// it decrease to that root
	x = (x + n / x) >> 1n;
	for (;;) {
		const y = (x + n / x) >> 1n;
		if (y >= x) break;
		x = y;
	}
	while (x * x > n) x -= 1n;
	while ((x + 1n) * (x + 1n) <= n) x += 1n;
	return x;
}

// ---- double-double fast paths (no BigInt) for sums and products in the normal range ----

const SPLIT = 134217729; // 2^27 + 1
const SAFE_MAX = 2 ** 990;
const SAFE_MIN = 2 ** -900;

// rounds the exact value hi + lo (|lo| <= ulp(hi) / 2, hi = nearest double) to p bits
function roundDD(hi: number, lo: number, p: number, rc: number): void {
	const neg = hi < 0;
	if (neg) {
		hi = -hi;
		lo = -lo;
	}
	// exponent of the exact value: one less than hi's when hi is a power of two and lo < 0
	let E = expOf(hi);
	if (lo < 0 && loWord(hi) === 0 && (hiWord(hi) & 0xFFFFF) === 0) E -= 1;
	const sc = pow2(p - 1 - E);
	const isc = pow2(E - p + 1);
	const H = hi * sc;
	let L = lo * sc;
	// a tail far below the rounding position only tells the direction; keep it nonzero
	if (lo !== 0 && Math.abs(L) < 2 ** -100) L = lo < 0 ? -(2 ** -100) : 2 ** -100;
	const Hi = Math.floor(H);
	const Hf = H - Hi;
	const Li = Math.trunc(L);
	const Lf = L - Li;
	// the fraction f = Hf + Lf lies in (-1, 2); every threshold minus Hf is exact, so compare
	// Lf against those instead of forming the (possibly inexact) sum
	const k = Lf >= 1 - Hf ? 1 : Lf >= -Hf ? 0 : -1;
	const nonzero = Lf !== k - Hf;
	const halfT = k + 0.5 - Hf;
	const cmpHalf = Lf > halfT ? 1 : Lf < halfT ? -1 : 0;
	const base = Li + k; // integer added to Hi
	let inc = 0;
	if (nonzero) {
		if (rc === RC_NEAREST) {
			if (cmpHalf > 0) inc = 1;
			else if (cmpHalf === 0) inc = (((Hi % 2) + (base % 2)) % 2 + 2) % 2;
		} else if ((rc === RC_UP && !neg) || (rc === RC_DOWN && neg)) {
			inc = 1;
		}
	}
	// rounded value = (Hi + base + inc) * isc = hi + ((base + inc) - Hf) * isc
	const d = (base + inc) - Hf;
	const v = hi + d * isc;
	rr.value = neg ? -v : v;
	rr.inexact = nonzero;
	rr.up = inc === 1;
	rr.tiny = false;
	rr.overflow = false;
}

function addFast(a: number, b: number, p: number, rc: number): boolean {
	const s = a + b;
	const as = Math.abs(s);
	if (!(as < SAFE_MAX)) return false;
	const bb = s - a;
	const err = (a - (s - bb)) + (b - bb);
	if (as < SAFE_MIN) return false;
	if (err === 0 && (p >= 53 || Math.fround(s) === s)) {
		setRr(s, false, false, false, false);
		return true;
	}
	if (p === 53 && rc === RC_NEAREST) {
		setRr(s, true, (err < 0) !== (s < 0), false, false);
		return true;
	}
	roundDD(s, err, p, rc);
	return true;
}

function twoProdErr(a: number, b: number, ph: number): number {
	let t = SPLIT * a;
	const ah = t - (t - a);
	const al = a - ah;
	t = SPLIT * b;
	const bh = t - (t - b);
	const bl = b - bh;
	return ((ah * bh - ph) + ah * bl + al * bh) + al * bl;
}

function mulFast(a: number, b: number, p: number, rc: number): boolean {
	const s = a * b;
	const as = Math.abs(s);
	if (!(as < SAFE_MAX) || as < SAFE_MIN) return false;
	const aa = Math.abs(a);
	const ab = Math.abs(b);
	if (aa > 2 ** 995 || ab > 2 ** 995 || aa < 2 ** -900 || ab < 2 ** -900) return false;
	const err = twoProdErr(a, b, s);
	if (err === 0 && (p >= 53 || Math.fround(s) === s)) {
		setRr(s, false, false, false, false);
		return true;
	}
	if (p === 53 && rc === RC_NEAREST) {
		setRr(s, true, (err < 0) !== (s < 0), false, false);
		return true;
	}
	if (Math.abs(err) < SAFE_MIN && err !== 0) return false;
	roundDD(s, err, p, rc);
	return true;
}

function inFastRange(x: number): boolean {
	const ax = Math.abs(x);
	return ax >= SAFE_MIN && ax <= SAFE_MAX;
}

// the quotient or root q is the nearest double and r = (exact - q) * k is only known to a
// relative 2^-52; no tie or exact grid point exists in that case (a quotient or root of
// doubles on a finer grid is a double itself, so r would be 0), so the rounding is safe
// unless the tail sits within the error of a decision point, which the two nudged tails show
function roundApprox(q: number, lo: number, p: number, rc: number): boolean {
	roundDD(q, lo * (1 + 2 ** -48), p, rc);
	const v = rr.value;
	const up = rr.up;
	roundDD(q, lo * (1 - 2 ** -48), p, rc);
	if (!Object.is(v, rr.value) || up !== rr.up) return false;
	rr.inexact = true;
	return true;
}

function divFast(a: number, b: number, p: number, rc: number): boolean {
	if (!inFastRange(a) || !inFastRange(b)) return false;
	const q = a / b;
	if (!inFastRange(q)) return false;
	const ph = q * b;
	const r = (a - ph) - twoProdErr(q, b, ph);
	if (r === 0) {
		if (p >= 53 || Math.fround(q) === q) {
			setRr(q, false, false, false, false);
			return true;
		}
		roundDD(q, 0, p, rc);
		return true;
	}
	if (p === 53 && rc === RC_NEAREST) {
		setRr(q, true, (r < 0) !== (a < 0), false, false);
		return true;
	}
	// exact - q = r / b
	return roundApprox(q, r / b, p, rc);
}

function sqrtFast(a: number, p: number, rc: number): boolean {
	if (!inFastRange(a)) return false;
	const s = Math.sqrt(a);
	const ph = s * s;
	const r = (a - ph) - twoProdErr(s, s, ph);
	if (r === 0) {
		if (p >= 53 || Math.fround(s) === s) {
			setRr(s, false, false, false, false);
			return true;
		}
		roundDD(s, 0, p, rc);
		return true;
	}
	if (p === 53 && rc === RC_NEAREST) {
		setRr(s, true, r < 0, false, false);
		return true;
	}
	return roundApprox(s, r / (2 * s), p, rc);
}
