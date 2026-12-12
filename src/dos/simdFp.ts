// IEEE 754 binary32 and binary64 arithmetic with x86 MXCSR semantics: rounding control,
// DAZ, FTZ, the six exception flags and the x86 NaN rules (first source NaN wins, SNaN
// quieted, QNaN indefinite for invalid operations). JS arithmetic only rounds to nearest even
// and canonicalizes NaN payloads, so every element goes through these helpers on raw bits.
//
// Usage: fpBegin(mxcsr), run element ops on typed views of one buffer (u32 and f32/f64 views
// must alias the same ArrayBuffer; indices are element indices of the f32 or f64 view), then
// fpEnd() returns the new MXCSR, or -1 after recording the flags when an unmasked exception
// must raise #XM (the destination must then be left unchanged by the caller).

export const MX_IE = 0x01;
export const MX_DE = 0x02;
export const MX_ZE = 0x04;
export const MX_OE = 0x08;
export const MX_UE = 0x10;
export const MX_PE = 0x20;
const MX_DAZ = 0x40;
const MX_FTZ = 0x8000;

const RC_RN = 0;
const RC_RD = 1;
const RC_RU = 2;
const RC_RZ = 3;

export const FP_ADD = 0;
export const FP_SUB = 1;
export const FP_MUL = 2;
export const FP_DIV = 3;
export const FP_MIN = 4;
export const FP_MAX = 5;
export const FP_SQRT = 6;

// relation codes returned by the compare helpers
export const REL_LT = 1;
export const REL_EQ = 2;
export const REL_GT = 4;
export const REL_UN = 8;

let mx = 0x1F80;
let rc = RC_RN;
let daz = false;
let ftz = false;
let pre = 0;
let post = 0;
let newMxcsr = 0x1F80;

export function fpBegin(mxcsr: number): void {
	mx = mxcsr >>> 0;
	rc = (mx >>> 13) & 3;
	daz = (mx & MX_DAZ) !== 0;
	ftz = (mx & MX_FTZ) !== 0;
	pre = 0;
	post = 0;
}

// rounding control override for ROUNDPS-style immediates and truncating conversions
export function fpSetRounding(mode: number): void {
	rc = mode & 3;
}

export function fpRaise(flags: number): void {
	pre |= flags & (MX_IE | MX_DE | MX_ZE);
	post |= flags & (MX_OE | MX_UE | MX_PE);
}

export function fpFlags(): number {
	return pre | post;
}

// An unmasked pre-computation exception (IE, DE, ZE) suppresses the post-computation flags of
// the instruction; either kind leaves the destination untouched.
export function fpEnd(): number {
	const masks = (mx >>> 7) & 0x3F;
	if ((pre & ~masks) !== 0) {
		newMxcsr = (mx | pre) >>> 0;
		return -1;
	}
	newMxcsr = (mx | pre | post) >>> 0;
	if ((post & ~masks) !== 0) return -1;
	return newMxcsr;
}

// MXCSR to store when fpEnd returned -1
export function fpFaultMxcsr(): number {
	return newMxcsr;
}

const sb = new ArrayBuffer(8);
const sF64 = new Float64Array(sb);
const sF32 = new Float32Array(sb);
const sU32 = new Uint32Array(sb);

function f32Bits(v: number): number {
	sF32[0] = v;
	return sU32[0];
}

function bitsF32(b: number): number {
	sU32[0] = b;
	return sF32[0];
}

function f64Hi(v: number): number {
	sF64[0] = v;
	return sU32[1];
}

function nextF64(v: number, up: boolean): number {
	// v is finite and nonzero
	sF64[0] = v;
	let lo = sU32[0];
	let hi = sU32[1];
	const awayFromZero = (v > 0) === up;
	if (awayFromZero) {
		lo = (lo + 1) >>> 0;
		if (lo === 0) hi = (hi + 1) >>> 0;
	} else {
		if (lo === 0) hi = (hi - 1) >>> 0;
		lo = (lo - 1) >>> 0;
	}
	sU32[0] = lo;
	sU32[1] = hi;
	return sF64[0];
}

function nextF32(v: number, up: boolean): number {
	const b = f32Bits(v);
	return bitsF32(((v > 0) === up ? b + 1 : b - 1) >>> 0);
}

function signBit(v: number): boolean {
	return v < 0 || Object.is(v, -0);
}

// ---------------------------------------------------------------- exact slow path

function bitLen(n: bigint): number {
	return n === 0n ? 0 : n.toString(2).length;
}

let decNeg = false;
let decMant = 0n;
let decExp = 0;

// finite x = (-1)^decNeg * decMant * 2^decExp
function decompose(x: number): void {
	sF64[0] = x;
	const lo = sU32[0];
	const hi = sU32[1];
	decNeg = (hi >>> 31) !== 0;
	const e = (hi >>> 20) & 0x7FF;
	let m = (BigInt(hi & 0xFFFFF) << 32n) | BigInt(lo);
	if (e === 0) {
		decExp = -1074;
	} else {
		m |= 1n << 52n;
		decExp = e - 1075;
	}
	decMant = m;
}

function ldexp(m: number, e: number): number {
	// m < 2^54; split the scale so no intermediate power of two over- or underflows
	if (e > 900) return m * 2 ** 900 * 2 ** (e - 900);
	if (e < -900) return m * 2 ** -900 * 2 ** (e + 900);
	return m * 2 ** e;
}

function roundShift(mant: bigint, shift: number, sticky: boolean, neg: boolean): { m: bigint; inexact: boolean } {
	if (shift <= 0) return { m: mant << BigInt(-shift), inexact: sticky };
	const s = BigInt(shift);
	let m = mant >> s;
	const rem = mant & ((1n << s) - 1n);
	const inexact = rem !== 0n || sticky;
	if (inexact) {
		let up = false;
		switch (rc) {
			case RC_RN: {
				const half = 1n << (s - 1n);
				up = rem > half || (rem === half && (sticky || (m & 1n) === 1n));
				break;
			}
			case RC_RD: up = neg; break;
			case RC_RU: up = !neg; break;
			default: up = false;
		}
		if (up) m += 1n;
	}
	return { m, inexact };
}

function overflowResult(neg: boolean, max: number): number {
	switch (rc) {
		case RC_RN: return neg ? -Infinity : Infinity;
		case RC_RZ: return neg ? -max : max;
		case RC_RD: return neg ? -Infinity : max;
		default: return neg ? -max : Infinity;
	}
}

// Rounds (-1)^neg * (mant + sticky) * 2^exp to the format. sticky means a nonzero amount
// below the last bit of mant. The value must be nonzero.
function roundBig(neg: boolean, mant: bigint, exp: number, sticky: boolean, single: boolean): number {
	return single
		? roundFmt(neg, mant, exp, sticky, 24, -126, 127, 3.4028234663852886e38, true)
		: roundFmt(neg, mant, exp, sticky, 53, -1022, 1023, Number.MAX_VALUE, true);
}

function roundFmt(neg: boolean, mant: bigint, exp: number, sticky: boolean, p: number, emin: number, emax: number, max: number, allowFtz: boolean): number {
	let bl = bitLen(mant);
	if (bl < p + 3) {
		const s = p + 3 - bl;
		mant <<= BigInt(s);
		exp -= s;
		bl = p + 3;
	}
	const e = exp + bl - 1;
	const unb = roundShift(mant, bl - p, sticky, neg);
	let eU = e;
	if (unb.m >> BigInt(p) !== 0n) eU++;
	const masks = (mx >>> 7) & 0x3F;
	if (eU > emax) {
		if ((masks & MX_OE) === 0) {
			post |= MX_OE | (unb.inexact ? MX_PE : 0);
			return neg ? -Infinity : Infinity;
		}
		post |= MX_OE | MX_PE;
		return overflowResult(neg, max);
	}
	if (eU >= emin) {
		if (unb.inexact) post |= MX_PE;
		const v = ldexp(Number(unb.m), exp + bl - p);
		return neg ? -v : v;
	}
	// tiny after rounding
	if ((masks & MX_UE) === 0) {
		post |= MX_UE;
		const sub = roundShift(mant, (emin - p + 1) - exp, sticky, neg);
		if (sub.inexact) post |= MX_PE;
		const v = ldexp(Number(sub.m), emin - p + 1);
		return neg ? -v : v;
	}
	if (ftz && allowFtz) {
		post |= MX_UE | MX_PE;
		return neg ? -0 : 0;
	}
	const sub = roundShift(mant, (emin - p + 1) - exp, sticky, neg);
	if (sub.inexact) post |= MX_UE | MX_PE;
	const v = ldexp(Number(sub.m), emin - p + 1);
	return neg ? -v : v;
}

function zeroSum(aNeg: boolean, bNeg: boolean): number {
	if (aNeg && bNeg) return -0;
	if (!aNeg && !bNeg) return 0;
	return rc === RC_RD ? -0 : 0;
}

// exact x + y (finite), rounded
function addBig(x: number, y: number, single: boolean): number {
	if (x === 0 && y === 0) return zeroSum(signBit(x), signBit(y));
	if (y === 0) return roundBigFrom(x, single);
	if (x === 0) return roundBigFrom(y, single);
	decompose(x);
	const an = decNeg, am = decMant, ae = decExp;
	decompose(y);
	const bn = decNeg, bm = decMant, be = decExp;
	const e = Math.min(ae, be);
	let sa = am << BigInt(ae - e);
	let sbm = bm << BigInt(be - e);
	if (an) sa = -sa;
	if (bn) sbm = -sbm;
	const t = sa + sbm;
	if (t === 0n) return rc === RC_RD ? -0 : 0;
	return roundBig(t < 0n, t < 0n ? -t : t, e, false, single);
}

function roundBigFrom(x: number, single: boolean): number {
	if (x === 0) return x;
	decompose(x);
	return roundBig(decNeg, decMant, decExp, false, single);
}

function mulBig(x: number, y: number, single: boolean): number {
	if (x === 0 || y === 0) return x * y;
	decompose(x);
	const an = decNeg, am = decMant, ae = decExp;
	decompose(y);
	return roundBig(an !== decNeg, am * decMant, ae + decExp, false, single);
}

function divBig(x: number, y: number, single: boolean): number {
	if (x === 0) return x / y;
	decompose(x);
	const an = decNeg, am = decMant, ae = decExp;
	decompose(y);
	const bn = decNeg, bm = decMant, be = decExp;
	const k = Math.max(0, (single ? 24 : 53) + 3 + bitLen(bm) - bitLen(am));
	const num = am << BigInt(k);
	const q = num / bm;
	const r = num - q * bm;
	return roundBig(an !== bn, q, ae - be - k, r !== 0n, single);
}

function isqrt(n: bigint): bigint {
	if (n < 2n) return n;
	let x = 1n << BigInt((bitLen(n) + 1) >> 1);
	for (;;) {
		const y = (x + n / x) >> 1n;
		if (y >= x) return x;
		x = y;
	}
}

function sqrtBig(x: number, single: boolean): number {
	decompose(x);
	let m = decMant;
	let e = decExp;
	if ((e & 1) !== 0) {
		m <<= 1n;
		e -= 1;
	}
	const p = single ? 24 : 53;
	let k = Math.max(0, p + 3 - (bitLen(m) >> 1));
	m <<= BigInt(2 * k);
	const s = isqrt(m);
	return roundBig(false, s, (e >> 1) - k, s * s !== m, single);
}

// exact a * b + c, rounded
function fmaBig(a: number, b: number, c: number, single: boolean): number {
	if (a === 0 || b === 0) {
		const pz = a * b;
		if (c === 0) return zeroSum(signBit(pz), signBit(c));
		return roundBigFrom(c, single);
	}
	decompose(a);
	const an = decNeg, am = decMant, ae = decExp;
	decompose(b);
	const pn = an !== decNeg;
	const pm = am * decMant;
	const pe = ae + decExp;
	if (c === 0) return roundBig(pn, pm, pe, false, single);
	decompose(c);
	const e = Math.min(pe, decExp);
	let sp = pm << BigInt(pe - e);
	let sc = decMant << BigInt(decExp - e);
	if (pn) sp = -sp;
	if (decNeg) sc = -sc;
	const t = sp + sc;
	if (t === 0n) return rc === RC_RD ? -0 : 0;
	return roundBig(t < 0n, t < 0n ? -t : t, e, false, single);
}

// ---------------------------------------------------------------- fast paths

const SPLIT = 134217729;

// sign of (exact - r) for the binary64 result r of the last fast operation
function finish64(r: number, err: number): number {
	if (err === 0) return r;
	post |= MX_PE;
	switch (rc) {
		case RC_RN: return r;
		case RC_RD: return err < 0 ? nextF64(r, false) : r;
		case RC_RU: return err > 0 ? nextF64(r, true) : r;
		default:
			if (err < 0 && r > 0) return nextF64(r, false);
			if (err > 0 && r < 0) return nextF64(r, true);
			return r;
	}
}

function finish32(r: number, err: number): number {
	if (err === 0) return r;
	post |= MX_PE;
	switch (rc) {
		case RC_RN: return r;
		case RC_RD: return err < 0 ? nextF32(r, false) : r;
		case RC_RU: return err > 0 ? nextF32(r, true) : r;
		default:
			if (err < 0 && r > 0) return nextF32(r, false);
			if (err > 0 && r < 0) return nextF32(r, true);
			return r;
	}
}

function safe64(r: number): boolean {
	const a = Math.abs(r);
	return a > 8.98846567431158e-308 && a < 4.49423283715579e307; // 2^-1020 .. 2^1022
}

function safe32(r: number): boolean {
	const a = Math.abs(r);
	return a > 4.70197740328915e-38 && a < 8.507059173023462e37; // 2^-124 .. 2^126
}

// rounds the exact value s + e (s, e doubles with |e| tiny against s) to binary32
function pair32(s: number, e: number): number {
	let r = Math.fround(s);
	if (!safe32(r)) return addBig(s, e, true);
	let d = s - r;
	if (e !== 0 && d !== 0) {
		// s sitting exactly on a binary32 midpoint: e decides the side
		const o = r + 2 * d;
		if (Math.fround(o) === o && (e > 0) === (d > 0)) {
			r = o;
			d = s - r;
		}
	}
	const err = d !== 0 ? d : e;
	return finish32(r, err);
}

function add64(x: number, y: number): number {
	const s = x + y;
	if (s === 0) {
		if (x === 0 && y === 0) return zeroSum(signBit(x), signBit(y));
		return rc === RC_RD ? -0 : 0;
	}
	if (!safe64(s)) return addBig(x, y, false);
	const v = s - x;
	const e = (x - (s - v)) + (y - v);
	return finish64(s, e);
}

function mul64(x: number, y: number): number {
	const p = x * y;
	if (x === 0 || y === 0) return p;
	const ax = Math.abs(x);
	const ay = Math.abs(y);
	if (!safe64(p) || ax > 1e290 || ay > 1e290 || ax < 1e-290 || ay < 1e-290) return mulBig(x, y, false);
	const cx = SPLIT * x;
	const xh = cx - (cx - x);
	const xl = x - xh;
	const cy = SPLIT * y;
	const yh = cy - (cy - y);
	const yl = y - yh;
	const e = xh * yh - p + xh * yl + xl * yh + xl * yl;
	return finish64(p, e);
}

function div64(x: number, y: number): number {
	const q = x / y;
	if (x === 0) return q;
	const ax = Math.abs(x);
	const ay = Math.abs(y);
	if (!safe64(q) || ax > 1e290 || ay > 1e290 || ax < 1e-290 || ay < 1e-290 || Math.abs(q) > 1e290 || Math.abs(q) < 1e-290) {
		return divBig(x, y, false);
	}
	const cq = SPLIT * q;
	const qh = cq - (cq - q);
	const ql = q - qh;
	const cy = SPLIT * y;
	const yh = cy - (cy - y);
	const yl = y - yh;
	const p = q * y;
	const pe = qh * yh - p + qh * yl + ql * yh + ql * yl;
	const rem = (x - p) - pe;
	return finish64(q, y > 0 ? rem : -rem);
}

function sqrt64(x: number): number {
	const q = Math.sqrt(x);
	if (x === 0) return x;
	if (x > 1e290 || x < 1e-290) return sqrtBig(x, false);
	const cq = SPLIT * q;
	const qh = cq - (cq - q);
	const ql = q - qh;
	const p = q * q;
	const pe = qh * qh - p + 2 * qh * ql + ql * ql;
	return finish64(q, (x - p) - pe);
}

function add32(x: number, y: number): number {
	const s = x + y;
	if (s === 0) {
		if (x === 0 && y === 0) return zeroSum(signBit(x), signBit(y));
		return rc === RC_RD ? -0 : 0;
	}
	const v = s - x;
	const e = (x - (s - v)) + (y - v);
	return pair32(s, e);
}

function mul32(x: number, y: number): number {
	const p = x * y;
	if (p === 0) return p;
	return pair32(p, 0);
}

function div32(x: number, y: number): number {
	const q = x / y;
	if (x === 0) return q;
	const r = Math.fround(q);
	if (!safe32(r)) return divBig(x, y, true);
	const rem = x - r * y;
	return finish32(r, y > 0 ? rem : -rem);
}

function sqrt32(x: number): number {
	if (x === 0) return x;
	const r = Math.fround(Math.sqrt(x));
	if (!safe32(r)) return sqrtBig(x, true);
	return finish32(r, x - r * r);
}

// ---------------------------------------------------------------- operand classification

// binary32 operand: returns the value after DAZ, raising DE for a denormal
function in32(b: number): number {
	if ((b & 0x7F800000) === 0 && (b & 0x7FFFFF) !== 0) {
		if (daz) return (b >>> 31) !== 0 ? -0 : 0;
		pre |= MX_DE;
	}
	return bitsF32(b);
}

function in64(hi: number, lo: number, v: number): number {
	if ((hi & 0x7FF00000) === 0 && ((hi & 0xFFFFF) | lo) !== 0) {
		if (daz) return (hi >>> 31) !== 0 ? -0 : 0;
		pre |= MX_DE;
	}
	return v;
}

function isNaN32(b: number): boolean {
	return (b & 0x7FFFFFFF) > 0x7F800000;
}

function isNaN64(hi: number, lo: number): boolean {
	const h = hi & 0x7FFFFFFF;
	return h > 0x7FF00000 || (h === 0x7FF00000 && lo !== 0);
}

function out32(v: number): number {
	return f32Bits(v);
}

// ---------------------------------------------------------------- binary32 element ops

// u32 and f32 alias one buffer; d, a, b are element indices. For FP_SQRT the operand is b.
function f32OpInner(op: number, u32: Uint32Array, d: number, a: number, b: number): void {
	const ab = u32[a];
	const bb = u32[b];
	if (op === FP_SQRT) {
		u32[d] = sqrtBits32(bb);
		return;
	}
	const aN = isNaN32(ab);
	const bN = isNaN32(bb);
	if (op === FP_MIN || op === FP_MAX) {
		if (aN || bN) {
			pre |= MX_IE;
			u32[d] = bb;
			return;
		}
		const x = in32(ab);
		const y = in32(bb);
		if (x === 0 && y === 0) {
			u32[d] = out32(y);
			return;
		}
		u32[d] = out32(op === FP_MIN ? (x < y ? x : y) : (x > y ? x : y));
		return;
	}
	if (aN || bN) {
		if ((aN && (ab & 0x400000) === 0) || (bN && (bb & 0x400000) === 0)) pre |= MX_IE;
		u32[d] = (aN ? ab : bb) | 0x400000;
		return;
	}
	const x = in32(ab);
	const y = in32(bb);
	const r = arith32(op, x, y);
	u32[d] = Number.isNaN(r) ? 0xFFC00000 : out32(r);
}

function arith32(op: number, x: number, y: number): number {
	switch (op) {
		case FP_ADD:
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				const s = x + y;
				if (Number.isNaN(s)) { pre |= MX_IE; return NaN; }
				return s;
			}
			return add32(x, y);
		case FP_SUB:
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				const s = x - y;
				if (Number.isNaN(s)) { pre |= MX_IE; return NaN; }
				return s;
			}
			return add32(x, -y);
		case FP_MUL:
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				const s = x * y;
				if (Number.isNaN(s)) { pre |= MX_IE; return NaN; }
				return s;
			}
			return mul32(x, y);
		default: // FP_DIV
			if (!Number.isFinite(x) || !Number.isFinite(y) || y === 0) {
				if (y === 0 && x !== 0 && Number.isFinite(x)) pre |= MX_ZE;
				const s = x / y;
				if (Number.isNaN(s)) { pre |= MX_IE; return NaN; }
				return s;
			}
			return div32(x, y);
	}
}

function sqrtBits32(bb: number): number {
	if (isNaN32(bb)) {
		if ((bb & 0x400000) === 0) pre |= MX_IE;
		return (bb | 0x400000) >>> 0;
	}
	const x = in32(bb);
	if (x < 0) {
		pre |= MX_IE;
		return 0xFFC00000;
	}
	if (x === Infinity || x === 0) return out32(x);
	return out32(sqrt32(x));
}

// ---------------------------------------------------------------- binary64 element ops

function f64OpInner(op: number, u32: Uint32Array, f64: Float64Array, d: number, a: number, b: number): void {
	const alo = u32[a * 2];
	const ahi = u32[a * 2 + 1];
	const blo = u32[b * 2];
	const bhi = u32[b * 2 + 1];
	if (op === FP_SQRT) {
		if (isNaN64(bhi, blo)) {
			if ((bhi & 0x80000) === 0) pre |= MX_IE;
			u32[d * 2] = blo;
			u32[d * 2 + 1] = (bhi | 0x80000) >>> 0;
			return;
		}
		const y = in64(bhi, blo, f64[b]);
		if (y < 0) {
			pre |= MX_IE;
			setNaN64(u32, d);
			return;
		}
		f64[d] = y === Infinity || y === 0 ? y : sqrt64(y);
		return;
	}
	const aN = isNaN64(ahi, alo);
	const bN = isNaN64(bhi, blo);
	if (op === FP_MIN || op === FP_MAX) {
		if (aN || bN) {
			pre |= MX_IE;
			u32[d * 2] = blo;
			u32[d * 2 + 1] = bhi;
			return;
		}
		const x = in64(ahi, alo, f64[a]);
		const y = in64(bhi, blo, f64[b]);
		if (x === 0 && y === 0) {
			f64[d] = y;
			return;
		}
		f64[d] = op === FP_MIN ? (x < y ? x : y) : (x > y ? x : y);
		return;
	}
	if (aN || bN) {
		if ((aN && (ahi & 0x80000) === 0) || (bN && (bhi & 0x80000) === 0)) pre |= MX_IE;
		u32[d * 2] = aN ? alo : blo;
		u32[d * 2 + 1] = ((aN ? ahi : bhi) | 0x80000) >>> 0;
		return;
	}
	const x = in64(ahi, alo, f64[a]);
	const y = in64(bhi, blo, f64[b]);
	const r = arith64(op, x, y);
	if (Number.isNaN(r)) setNaN64(u32, d);
	else f64[d] = r;
}

function setNaN64(u32: Uint32Array, d: number): void {
	u32[d * 2] = 0;
	u32[d * 2 + 1] = 0xFFF80000;
}

function arith64(op: number, x: number, y: number): number {
	switch (op) {
		case FP_ADD:
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				const s = x + y;
				if (Number.isNaN(s)) pre |= MX_IE;
				return s;
			}
			return add64(x, y);
		case FP_SUB:
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				const s = x - y;
				if (Number.isNaN(s)) pre |= MX_IE;
				return s;
			}
			return add64(x, -y);
		case FP_MUL:
			if (!Number.isFinite(x) || !Number.isFinite(y)) {
				const s = x * y;
				if (Number.isNaN(s)) pre |= MX_IE;
				return s;
			}
			return mul64(x, y);
		default:
			if (!Number.isFinite(x) || !Number.isFinite(y) || y === 0) {
				if (y === 0 && x !== 0 && Number.isFinite(x)) pre |= MX_ZE;
				const s = x / y;
				if (Number.isNaN(s)) pre |= MX_IE;
				return s;
			}
			return div64(x, y);
	}
}

// ---------------------------------------------------------------- fused multiply-add

// d = a * b + c with one rounding; negProd negates the product, negC negates c (vfnmsub: both).
// A NaN result is the first NaN of a, b, c, quieted (the host CPU's order).
function f32FmaInner(u32: Uint32Array, d: number, a: number, b: number, c: number, negProd: boolean, negC: boolean): void {
	const ab = u32[a];
	const bb = u32[b];
	const cb = u32[c];
	if (isNaN32(ab) || isNaN32(bb) || isNaN32(cb)) {
		if ([ab, bb, cb].some((v) => isNaN32(v) && (v & 0x400000) === 0)) pre |= MX_IE;
		const first = [ab, bb, cb].find((v) => isNaN32(v)) as number;
		u32[d] = (first | 0x400000) >>> 0;
		return;
	}
	let x = in32(ab);
	const y = in32(bb);
	let z = in32(cb);
	if (negProd) x = -x;
	if (negC) z = -z;
	u32[d] = out32fma(fmaCore(x, y, z, true));
}

function out32fma(v: number): number {
	return Number.isNaN(v) ? 0xFFC00000 : f32Bits(v);
}

function f64FmaInner(u32: Uint32Array, f64: Float64Array, d: number, a: number, b: number, c: number, negProd: boolean, negC: boolean): void {
	const nan = (i: number): boolean => isNaN64(u32[i * 2 + 1], u32[i * 2]);
	if (nan(a) || nan(b) || nan(c)) {
		if ([a, b, c].some((i) => nan(i) && (u32[i * 2 + 1] & 0x80000) === 0)) pre |= MX_IE;
		const first = [a, b, c].find((i) => nan(i)) as number;
		const lo = u32[first * 2];
		const hi = u32[first * 2 + 1];
		u32[d * 2] = lo;
		u32[d * 2 + 1] = (hi | 0x80000) >>> 0;
		return;
	}
	let x = in64(u32[a * 2 + 1], u32[a * 2], f64[a]);
	const y = in64(u32[b * 2 + 1], u32[b * 2], f64[b]);
	let z = in64(u32[c * 2 + 1], u32[c * 2], f64[c]);
	if (negProd) x = -x;
	if (negC) z = -z;
	const r = fmaCore(x, y, z, false);
	if (Number.isNaN(r)) setNaN64(u32, d);
	else f64[d] = r;
}

function fmaCore(x: number, y: number, z: number, single: boolean): number {
	if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
		if ((Number.isFinite(x) && x === 0 && !Number.isFinite(y)) || (Number.isFinite(y) && y === 0 && !Number.isFinite(x))) {
			pre |= MX_IE;
			return NaN;
		}
		// the product is exact, so a finite product never overflows into the infinite addend
		if (Number.isFinite(x) && Number.isFinite(y)) return z;
		const r = x * y + z;
		if (Number.isNaN(r)) pre |= MX_IE;
		return r;
	}
	if (single) {
		const p = x * y;
		if (p === 0) {
			if (z === 0) return zeroSum(signBit(p), signBit(z));
			return z;
		}
		const s = p + z;
		if (s === 0) return rc === RC_RD ? -0 : 0;
		const v = s - p;
		const e = (p - (s - v)) + (z - v);
		return pair32(s, e);
	}
	return fmaBig(x, y, z, false);
}

// ---------------------------------------------------------------- compares

// returns REL_* for binary32 bits; signaling raises IE on a QNaN operand too
export function cmp32(ab: number, bb: number, signaling: boolean): number {
	const aN = isNaN32(ab);
	const bN = isNaN32(bb);
	if (aN || bN) {
		if (signaling || (aN && (ab & 0x400000) === 0) || (bN && (bb & 0x400000) === 0)) pre |= MX_IE;
		return REL_UN;
	}
	const x = in32(ab);
	const y = in32(bb);
	return x < y ? REL_LT : x > y ? REL_GT : REL_EQ;
}

export function cmp64(u32: Uint32Array, f64: Float64Array, a: number, b: number, signaling: boolean): number {
	const ahi = u32[a * 2 + 1];
	const alo = u32[a * 2];
	const bhi = u32[b * 2 + 1];
	const blo = u32[b * 2];
	const aN = isNaN64(ahi, alo);
	const bN = isNaN64(bhi, blo);
	if (aN || bN) {
		if (signaling || (aN && (ahi & 0x80000) === 0) || (bN && (bhi & 0x80000) === 0)) pre |= MX_IE;
		return REL_UN;
	}
	const x = in64(ahi, alo, f64[a]);
	const y = in64(bhi, blo, f64[b]);
	return x < y ? REL_LT : x > y ? REL_GT : REL_EQ;
}

// CMPPS/CMPPD predicate table (imm8 & 31): bit mask over REL_* and whether QNaN signals
const PRED_MASK = [2, 1, 3, 8, 13, 14, 12, 7, 10, 9, 11, 0, 5, 6, 4, 15];
export function predTrue(imm: number, rel: number): boolean {
	return (PRED_MASK[imm & 15] & rel) !== 0;
}
export function predSignals(imm: number): boolean {
	const q = imm & 15;
	const s = q === 1 || q === 2 || q === 5 || q === 6 || q === 9 || q === 10 || q === 13 || q === 14;
	return (imm & 16) !== 0 ? !s : s;
}

// ---------------------------------------------------------------- conversions

// binary32 bits to binary64 (exact); writes f64 element d
export function cvt32to64(u32: Uint32Array, f64: Float64Array, d: number, bb: number): void {
	if (isNaN32(bb)) {
		if ((bb & 0x400000) === 0) pre |= MX_IE;
		u32[d * 2] = (bb & 0x7) << 29;
		u32[d * 2 + 1] = ((bb & 0x80000000) | 0x7FF80000 | ((bb & 0x3FFFFF) >>> 3)) >>> 0;
		return;
	}
	f64[d] = in32(bb);
}

// binary64 element s to binary32 bits
export function cvt64to32(u32: Uint32Array, f64: Float64Array, s: number): number {
	const lo = u32[s * 2];
	const hi = u32[s * 2 + 1];
	if (isNaN64(hi, lo)) {
		if ((hi & 0x80000) === 0) pre |= MX_IE;
		return ((hi & 0x80000000) | 0x7FC00000 | ((hi & 0x7FFFF) << 3) | (lo >>> 29)) >>> 0;
	}
	const x = in64(hi, lo, f64[s]);
	if (x === 0 || !Number.isFinite(x)) return f32Bits(x);
	return f32Bits(pair32(x, 0));
}

// signed integer (number, exact) to binary32 or binary64 value
export function intToF32(v: number): number {
	if (v === 0) return 0;
	return pair32(v, 0);
}

export function i64ToFloat(v: bigint, single: boolean): number {
	if (v === 0n) return 0;
	const neg = v < 0n;
	return roundBig(neg, neg ? -v : v, 0, false, single);
}

function roundToInt(x: number, mode: number): number {
	switch (mode) {
		case RC_RN: {
			const f = Math.floor(x);
			const diff = x - f;
			if (diff > 0.5) return f + 1;
			if (diff < 0.5) return f;
			return f % 2 === 0 ? f : f + 1;
		}
		case RC_RD: return Math.floor(x);
		case RC_RU: return Math.ceil(x);
		default: return Math.trunc(x);
	}
}

// float value (already NaN-checked by isNaN flag) to int32 bits; trunc selects CVTT
export function fToI32(x: number, isNan: boolean, trunc: boolean): number {
	if (isNan) {
		pre |= MX_IE;
		return 0x80000000;
	}
	const r = roundToInt(x, trunc ? RC_RZ : rc);
	if (!(r >= -2147483648 && r <= 2147483647)) {
		pre |= MX_IE;
		return 0x80000000;
	}
	if (r !== x) post |= MX_PE;
	return r >>> 0;
}

export function fToI64(x: number, isNan: boolean, trunc: boolean): bigint {
	if (isNan) {
		pre |= MX_IE;
		return 0x8000000000000000n;
	}
	const r = roundToInt(x, trunc ? RC_RZ : rc);
	if (!(r >= -9223372036854775808 && r < 9223372036854775808)) {
		pre |= MX_IE;
		return 0x8000000000000000n;
	}
	if (r !== x) post |= MX_PE;
	return BigInt.asUintN(64, BigInt(r));
}

// binary32 bits to a value for the integer conversions: no DE; DAZ still flushes
export function f32ForInt(b: number): number {
	if (daz && (b & 0x7F800000) === 0) return (b >>> 31) !== 0 ? -0 : 0;
	return bitsF32(b);
}

export function f64ForInt(u32: Uint32Array, f64: Float64Array, s: number): number {
	if (daz && (u32[s * 2 + 1] & 0x7FF00000) === 0) return (u32[s * 2 + 1] >>> 31) !== 0 ? -0 : 0;
	return f64[s];
}

export function nan32(b: number): boolean {
	return isNaN32(b);
}

export function nan64(u32: Uint32Array, s: number): boolean {
	return isNaN64(u32[s * 2 + 1], u32[s * 2]);
}

// ROUNDPS/ROUNDSS: imm bit 2 selects MXCSR.RC, bits 1:0 the mode, bit 3 suppresses PE
export function round32(b: number, imm: number): number {
	if (isNaN32(b)) {
		if ((b & 0x400000) === 0) pre |= MX_IE;
		return (b | 0x400000) >>> 0;
	}
	const x = f32ForInt(b);
	if (x === 0 || !Number.isFinite(x)) return f32Bits(x);
	const r = roundToInt(x, (imm & 4) !== 0 ? rc : imm & 3);
	if (r !== x && (imm & 8) === 0) post |= MX_PE;
	return f32Bits(r === 0 ? (x < 0 ? -0 : 0) : r);
}

export function round64(u32: Uint32Array, f64: Float64Array, d: number, s: number, imm: number): void {
	const lo = u32[s * 2];
	const hi = u32[s * 2 + 1];
	if (isNaN64(hi, lo)) {
		if ((hi & 0x80000) === 0) pre |= MX_IE;
		u32[d * 2] = lo;
		u32[d * 2 + 1] = (hi | 0x80000) >>> 0;
		return;
	}
	const x = f64ForInt(u32, f64, s);
	if (x === 0 || !Number.isFinite(x)) {
		f64[d] = x;
		return;
	}
	const r = roundToInt(x, (imm & 4) !== 0 ? rc : imm & 3);
	if (r !== x && (imm & 8) === 0) post |= MX_PE;
	f64[d] = r === 0 ? (x < 0 ? -0 : 0) : r;
}

export function f64HiBits(v: number): number {
	return f64Hi(v);
}

// VCVTPH2PS element: exact widening; SNaN raises IE and is quieted
export function halfToF32Bits(h: number): number {
	const s = (h & 0x8000) << 16;
	const e = (h >>> 10) & 0x1F;
	const m = h & 0x3FF;
	if (e === 0x1F) {
		if (m === 0) return (s | 0x7F800000) >>> 0;
		if ((m & 0x200) === 0) pre |= MX_IE;
		return (s | 0x7FC00000 | (m << 13)) >>> 0;
	}
	if (e === 0) {
		if (m === 0) return s >>> 0;
		const v = m * 2 ** -24;
		return (s | f32Bits(v)) >>> 0;
	}
	return (s | ((e + 112) << 23) | (m << 13)) >>> 0;
}

// VCVTPS2PH element: imm bit 2 selects MXCSR.RC, else imm bits 1:0; FTZ does not apply
export function f32ToHalfBits(b: number, imm: number): number {
	if (isNaN32(b)) {
		if ((b & 0x400000) === 0) pre |= MX_IE;
		return ((b >>> 16) & 0x8000) | 0x7E00 | ((b >>> 13) & 0x1FF);
	}
	const x = in32(b);
	const sign = signBit(x) ? 0x8000 : 0;
	if (x === 0) return sign;
	if (!Number.isFinite(x)) return sign | 0x7C00;
	const saved = rc;
	if ((imm & 4) === 0) rc = imm & 3;
	decompose(x);
	const v = roundFmt(decNeg, decMant, decExp, false, 11, -14, 15, 65504, false);
	rc = saved;
	const a = Math.abs(v);
	if (a === Infinity) return sign | 0x7C00;
	if (a === 0) return sign;
	if (a < 2 ** -14) return sign | Math.round(a * 2 ** 24);
	const e = Math.floor(Math.log2(a));
	let ee = e;
	if (2 ** ee > a) ee--;
	else if (2 ** (ee + 1) <= a) ee++;
	const m = Math.round((a / 2 ** ee - 1) * 1024);
	return sign | ((ee + 15) << 10) | m;
}

// The host CPU reports DE only for an element that raises neither IE nor ZE (a denormal divided
// by zero gives ZE alone, the square root of a negative denormal IE alone).
function elementFlags(before: number): void {
	const el = pre;
	pre = before | ((el & (MX_IE | MX_ZE)) !== 0 ? el & ~MX_DE : el);
}

export function f32Op(op: number, u32: Uint32Array, d: number, a: number, b: number): void {
	const before = pre;
	pre = 0;
	f32OpInner(op, u32, d, a, b);
	elementFlags(before);
}

export function f64Op(op: number, u32: Uint32Array, f64: Float64Array, d: number, a: number, b: number): void {
	const before = pre;
	pre = 0;
	f64OpInner(op, u32, f64, d, a, b);
	elementFlags(before);
}

export function f32Fma(u32: Uint32Array, d: number, a: number, b: number, c: number, negProd: boolean, negC: boolean): void {
	const before = pre;
	pre = 0;
	f32FmaInner(u32, d, a, b, c, negProd, negC);
	elementFlags(before);
}

export function f64Fma(u32: Uint32Array, f64: Float64Array, d: number, a: number, b: number, c: number, negProd: boolean, negC: boolean): void {
	const before = pre;
	pre = 0;
	f64FmaInner(u32, f64, d, a, b, c, negProd, negC);
	elementFlags(before);
}

// ---------------------------------------------------------------- RCPPS / RSQRTPS

// The approximations are model specific. These reproduce the Ryzen 9 7950X used as the
// differential reference: the result keeps 12 mantissa bits and depends only on the top 12
// mantissa bits of the input (and the exponent parity for RSQRT). Each table stores, two bits
// per entry, the -1/0/+1 difference from rounding the exact value at the interval midpoint.
// No MXCSR flags; denormal inputs count as zero and denormal results flush to zero.
const RCP_DELTA =
	'CgBQVQoAUFUKAFBVCgAKAFBVUFVQBVBVCABQAFABUAVQBVAFUAFQABAAAABQBVAAVRVQAVUVUABRBRAAUAAIqKIgAASCABAU' +
	'giAABARFUVUCQBAEBEFRFBRFURQURVEUBEEQBAAAAIAEQRAAFEUQBBRFEAQUQQCABAEIohVFEIAiABFRIhARVSIQEVEiABAR' +
	'ABFVVSIAABEAERERABEREQAREREAEQAARFVVEQARAQBEERERRFUREUVVERFEFREBggBBFBBEUVWCAEAQAARBFBAEURQQBEEU' +
	'AABBEIIAAAAQBEEQAAAAAAAAAAAQBEEAEARBABAEAAAAAAiCFEVBAAoIAAQCAQEFQEFBRUBBQUVAQUFFQEEBBQABAARUUVFF' +
	'QAEBBFBRQQUAAAggAAEAIAABACAAAQggAAAooFRBAQQAAFAAFUBVVIAAQAAQAFQAFABVABUAVQAVAFQAFABQAAAAAAIVQFUA' +
	'FAAAABUAVQCAAACqFQAAChUAAAIVAAACAAAAQAAAAABAVVVVAAAAVQAAAAAAAABAVVVVVQAAAAAAAAAAAAAAAAAAAAAAAAAA' +
	'AAAAAFVVVVUVAAAAAAAAAAAQAAAAUFVVqAoAAAAAAAAAUAEAAFAFAABQBQAAUAEAAAAAAIAKAAAAUFUAABAAAAVQVQEAEAAA' +
	'AVAFAAAKAKhABVAVQBVQVSoACgAqAAoAQBVQFUAFUAVAAVAAAAAAAEFVUAVAARAAIAAKoEABEABBFVABAAAIgEAAAABABRAA' +
	'CCAAAAggAAAIIAAACCCAAFBBBRVQQAEFEEAAAQgggABQQAEFAACAAFBBAQEAIICAUEAAAFFBAQUAIKCgEACAgAAQEBAAUFBQ' +
	'QFBQEAAQEBAAEBAQIAAAACAICAhBUFBQABAQACAACAhAUBAQIAAICEAQEAAgCAgKABAACEFQEAAAAEAQAARBUBAEQVEQBEVR' +
	'EARFURAERVEQBEFREARBEAAAQBAAAAAACIIgCBAEQRAAAAAAURRFURAAAAAIgiAIogiCAAAQABAEUQRRggCCAAAAABAAEAQQ' +
	'BBEEUQRRFFGCCIIIggiCAIIIggiCCIIIFFEEUQQRBBEEEAQQAAAAAIAAAggUUUQRBBBAAIAAAggEEUQQAAAACAQRRBAAAAII' +
	'BBFAAIAIIogEAAAIBBFAABVRRBCAACKIBAAACAQQAAAiAogAIgAIACIACAAiAAgAIgCIACICiAhERBERREQQEQBEABAAAAAA' +
	'IgCICEREEBEAQAAAIgCIiEREABAAAIgARAQAEQCAiABEBAAQAICIiEAEAABEBBERAICIiEAEAABEBAAAVBUREQCAiIgAgIiI' +
	'RAQAAEQEAABEBAAARAQAAA==';
const RSQ_ODD_DELTA =
	'qqoAAKqqAACqqgAAAABVVQAABQCqqgAAAAAFAAAAVVWgqgAAAKAAAAAAAAAAAAAAAIAAAACgAACAqgCAAAAVAAAVAFWgAAAA' +
	'ABUAVagAoAAAAAABAAUABQAVABUAVQBVABUAFQAVAAUABQABAACAAKAAqAAABQABAACgAAAVAAEAAAEQQAEVUCiAAAggAAAA' +
	'AAABAEAAARBAAAEAQAABAAAAAAgggAAKQQUVUEAAAQAAgAAKQQEFAAAAAApAAQEAIBAQEEBQUFAqCAgIKAAAACAAAAAgAAAA' +
	'IAAAACAAAAAgAAAAKAgICEFQUFAAEBAQIAAACEFRUBAAEAAAQVFQEIKgIAgAAAAQBAVBUIKAIAgAgAAAAAEAEAQBQRAEBUEQ' +
	'BAVBEAQFQRAEAUEQBAEAAAQBAAAAgCAIFAVBEAQBAAAIggAAEARRFAAAEAQQBFEUAAAAABAEUQQIggCAAAAQABAEEQRRBFEU' +
	'CIIAggCAAIAAAAAAAAAAAAAAAAAAAAAABBFFEQQRRRAEEEEQAAABAIAAAAgEEUURBBBBAIAAAAgEEUUQAAABAAQRRRAAAAEI' +
	'BBFFAIAAAIgEEAEAFBFFEAAEAAFEBBFBRBQRRQKAACAAAAAgAAAAAAAEAAAABAABAAQAAAAEAAAAAAAgAIAAIAKAiCBEFBEB' +
	'RAQQAQAEACAREVFVAAAREQgAAAARERFRAAAAERERUVUAAAARERERVQAAABARERERCAAAAAAAEBERERERiAAAAAAAAAAAERER' +
	'AAAAAAAAAABAREREREREREREREREREREREREREREREREREREREREREREAAAAAAAAAAAAAFVVRUREREREREQEAAAAEREAAAAA' +
	'RERVFQAAEREAIgAARAQREQAAAQBERBURAAARAEREFREAAAAARAQREQAiAAAAABEBREQVEQAgAACIAAACAAQAEAFERBARVURU' +
	'iAAAAgAAAAAABAAQAEQEEAFEBBARREQQEUVEEBFFRBQRRUQUEUVEEBFFRBARRAQQAAAEACAAAAAigAAgRBFVRAQRRQQAAUQA' +
	'AAAEACKAACAEEUVEAAFEACAAACBEEUVEAAFEACCAACAEEUQEAAAAAEQQQRQAAAAQRBBBVAAAABBEEEEUAAIIAEQQQRQAAggA' +
	'BBBAEEUQQRQAAggABBBAEEUQQRQAAggAAAAAEEQQQBAggCCCAAAAAgABBAAEEQQQRBFEEEURRRBFFUUUAIAAggCAAAIAAAAC' +
	'AAAAAgAAAAAAAQAAAAAAAgAAAAIAAAACEAQQBBAEAAQABAAAAAAAAAIAggAUVRRFFEUQRRBEEAQABAAAAAACABRFFEUQRRAE' +
	'EAQAAAAAggAURRBEEAQAAA==';
const RSQ_EVEN_DELTA =
	'CAAAEAAEQVAQBEVRioIgCAqCIAhQFEVREBRFURAEQRAQBEEQAAAAAFEURVEQBEEQAIAgCBAEQRAAgiAIEAQAAAAQAAAEEQRB' +
	'BFEUQYIAgiCAAIAggACAIIAAgCCAAIAggACCIBRRFEEEEQQBBBAAIIAAgigUUQQBBACAIBRRBAEEEAFEggggAgAAAUAEEUFE' +
	'ggggAoAAAAAEAAFABBABRAQRQUQEEUFEBBFBRAQRAUQEEQFEBBABAAQAAACAACACgIgAAAQQEREEAAAQgIgIAAQAERGACAAA' +
	'BAAREYCIAAAEAAAQFREREYAAAAAEAAAAFBEREYCIiIiAiAAABAAAAEREREREREREREREREREREREREREREREREREAAAAAAAA' +
	'AAAAACAiIiJEREREAAAAAAAAIiJEREQAAAAAAEREREQIAAAQQUREVAgAABBAREQQCAAgAkAEABBBREQUCAAgAkAAAABARAAQ' +
	'UUREEAggIgIIACACAAAAAgAAAAJAAAAARBARRUQQEUREEBFEBBABRAQQAUQAEAAEAAAAAAACiABEFBFFBBABRAAAAAAAAogA' +
	'RBARRAAQAAAgAoggBBABBAACAABEEEEEAAAAAEQQQQQAAggARBBBBAACCCAEEEAARBBBBAACCCAEEAAARBBBBCCCCCIAAAgg' +
	'BBAAAEQQQAAACAAAAAAQABAAEEAQQBBAEEAQQRBBEEEQQRBBEEEQQRBBEEEQQBBAEEAQABAAEAAAAAAAAAgACAIIgggUQRRB' +
	'AEEQRAAAAAQgCAIABFEURQBBEAQgAAAAIgiCIABBEAQgCAAABEEQRQAAAAAgCIIgAAAQBCAIgiAAQBAEIAiCIAAAAABFURRF' +
	'AAAAAARBEAQgCIIgAAAAAARBEAQgCIIgAAAAAARBEAQgCIIgAAAAAARBAAAEQRAERVEURSAIgiAIgiAACIIgAAAAIAAAAAAE' +
	'AQAABEEAAARBEAAEQRAEBEEQBARBEAQEQRAEBEEQAARBEAAEQQAABAEAAAQAAAAAgqAgCBQERUEQBAVBEAAEAQAAAACAIAAI' +
	'gqAgCBAEBUEQAAQAACAAAIKgIAgQBARBAAAAAIAgIAgQBAVBAAAAAIIgIAgQBAQBACAACBQEBUEAAAAAgqAgKBAABACAICAI' +
	'EAQEAIAgIAgQBAQAgCAgCBAABACAoCAoEAAAABQEBUEgIAAAAAQEBKAgICAAAAAEBAQEBaAgICAAAAAEBAQEBaAgICAgAAAA' +
	'AAQEBAQFBQUgICAgIAAAAAAABAQEBAQFoKCgICAgICAgAAAAAAAAAAQEBAQEBAQFBQUFBaCgoKAgICAgICAgICAgICAgAAAA' +
	'AAAAAAAAAAAAAAAAAAAAAA==';

let rcpTab: Uint16Array | null = null;
let rsqOddTab: Uint16Array | null = null;
let rsqEvenTab: Uint16Array | null = null;

function buildTab(b64: string, base: (i: number) => number): Uint16Array {
	const raw = atob(b64);
	const t = new Uint16Array(4096);
	for (let i = 0; i < 4096; i++) {
		const c = (raw.charCodeAt(i >> 2) >>> ((i & 3) * 2)) & 3;
		t[i] = base(i) + (c === 1 ? 1 : c === 2 ? -1 : 0);
	}
	return t;
}

export function rcp32Bits(b: number): number {
	const sign = b & 0x80000000;
	const e = (b >>> 23) & 0xFF;
	if (e === 0xFF) {
		if ((b & 0x7FFFFF) !== 0) return (b | 0x400000) >>> 0;
		return sign >>> 0;
	}
	if (e === 0) return (sign | 0x7F800000) >>> 0;
	const oe = 253 - e;
	if (oe <= 0) return sign >>> 0;
	rcpTab ??= buildTab(RCP_DELTA, (i) => Math.round((2 / (1 + (i + 0.5) / 4096) - 1) * 4096));
	return (sign | (oe << 23) | (rcpTab[(b >>> 11) & 0xFFF] << 11)) >>> 0;
}

export function rsqrt32Bits(b: number): number {
	const e = (b >>> 23) & 0xFF;
	if (e === 0xFF && (b & 0x7FFFFF) !== 0) return (b | 0x400000) >>> 0;
	if (e === 0) return (b & 0x80000000) !== 0 ? 0xFF800000 : 0x7F800000;
	if ((b & 0x80000000) !== 0) return 0xFFC00000;
	if (e === 0xFF) return 0;
	const i = (b >>> 11) & 0xFFF;
	let m: number;
	if ((e & 1) !== 0) {
		rsqOddTab ??= buildTab(RSQ_ODD_DELTA, (k) => Math.round((2 / Math.sqrt(1 + (k + 0.5) / 4096) - 1) * 4096));
		m = rsqOddTab[i];
	} else {
		rsqEvenTab ??= buildTab(RSQ_EVEN_DELTA, (k) => Math.round((2 / Math.sqrt(2 + (k + 0.5) / 2048) - 1) * 4096));
		m = rsqEvenTab[i];
	}
	return ((((380 - e) >> 1) << 23) | (m << 11)) >>> 0;
}
