//! Software binary floating point shared by the x87 and SSE units. Every operation is
//! computed exactly (with a sticky bit) on unpacked operands and then rounded once to the
//! target precision and exponent range, so results, rounding control and the exception
//! flags match hardware bit for bit, including the x87 precision control and the
//! extended exponent range it keeps when rounding to 24 or 53 bits.

use std::cmp::Ordering;

pub const RN: u8 = 0;
pub const RD: u8 = 1;
pub const RU: u8 = 2;
pub const RZ: u8 = 3;

/// Exception flags, in the bit positions the x87 status word and MXCSR share.
pub const IE: u8 = 0x01;
pub const DE: u8 = 0x02;
pub const ZE: u8 = 0x04;
pub const OE: u8 = 0x08;
pub const UE: u8 = 0x10;
pub const PE: u8 = 0x20;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
	Zero,
	Fin,
	Inf,
	NaN,
}

/// An unpacked value. Finite: `mant` has bit 63 set and the value is mant * 2^(exp - 63)
/// (denormal inputs are normalized, so `exp` may lie below the format's minimum). NaN:
/// `mant` holds the fraction left aligned at bit 62 (bit 62 is the quiet bit), which makes
/// NaN payload conversion between formats a plain truncation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unp {
	pub sign: bool,
	pub kind: Kind,
	pub exp: i32,
	pub mant: u64,
}

impl Unp {
	pub const fn zero(sign: bool) -> Unp {
		Unp { sign, kind: Kind::Zero, exp: 0, mant: 0 }
	}
	pub const fn inf(sign: bool) -> Unp {
		Unp { sign, kind: Kind::Inf, exp: 0, mant: 0 }
	}
	pub fn is_nan(&self) -> bool {
		self.kind == Kind::NaN
	}
	pub fn is_snan(&self) -> bool {
		self.kind == Kind::NaN && self.mant & (1 << 62) == 0
	}
	pub fn quiet(mut self) -> Unp {
		self.mant |= 1 << 62;
		self
	}
	pub fn neg(mut self) -> Unp {
		self.sign = !self.sign;
		self
	}
	/// The x86 default NaN (QNaN floating-point indefinite).
	pub const fn indefinite() -> Unp {
		Unp { sign: true, kind: Kind::NaN, exp: 0, mant: 1 << 62 }
	}
}

/// Exact intermediate result: nonzero `mant` normalized to bit 127, value mant * 2^(exp - 127).
#[derive(Clone, Copy, Debug)]
pub struct Raw {
	pub sign: bool,
	pub exp: i32,
	pub mant: u128,
}

impl Raw {
	pub fn from_unp(u: &Unp) -> Raw {
		Raw { sign: u.sign, exp: u.exp, mant: (u.mant as u128) << 64 }
	}

	/// Normalizes `z` (nonzero) whose bit 126 has weight 2^`e126`.
	fn norm(sign: bool, z: u128, e126: i32) -> Raw {
		let p = 127 - z.leading_zeros() as i32;
		Raw { sign, exp: e126 + p - 126, mant: z << (127 - p) }
	}
}

/// Target format of a rounding: significand bits including the integer bit, and the
/// unbiased exponent range of normal numbers.
#[derive(Clone, Copy, Debug)]
pub struct Fmt {
	pub prec: u32,
	pub emin: i32,
	pub emax: i32,
	pub bias: i32,
}

pub const F16: Fmt = Fmt { prec: 11, emin: -14, emax: 15, bias: 15 };
pub const F32: Fmt = Fmt { prec: 24, emin: -126, emax: 127, bias: 127 };
pub const F64: Fmt = Fmt { prec: 53, emin: -1022, emax: 1023, bias: 1023 };
pub const F80: Fmt = Fmt { prec: 64, emin: -16382, emax: 16383, bias: 16383 };

impl Fmt {
	/// The x87 extended format rounded to the precision control's significand width.
	pub fn x87(pc: u16) -> Fmt {
		let prec = match pc & 3 {
			0 => 24,
			2 => 53,
			_ => 64,
		};
		Fmt { prec, ..F80 }
	}
}

pub fn shr_sticky(x: u128, n: u32) -> u128 {
	if n == 0 {
		x
	} else if n >= 128 {
		(x != 0) as u128
	} else {
		(x >> n) | ((x << (128 - n)) != 0) as u128
	}
}

fn round_up(s: u64, rest: u128, sign: bool, rc: u8) -> bool {
	match rc {
		RN => rest > (1u128 << 127) || (rest == (1u128 << 127) && s & 1 != 0),
		RD => rest != 0 && sign,
		RU => rest != 0 && !sign,
		_ => false,
	}
}

/// A rounded result: `sig` holds `prec` significand bits; a value with bit prec-1 clear is
/// denormal (or zero) and then `exp` is the format's emin.
#[derive(Clone, Copy, Debug)]
pub struct Rounded {
	pub sign: bool,
	pub kind: Kind,
	pub exp: i32,
	pub sig: u64,
	pub prec: u32,
	pub flags: u8,
	/// Tiny after rounding (the underflow condition, before the inexact test).
	pub tiny: bool,
	/// The magnitude was rounded up (x87 C1).
	pub up: bool,
}

impl Rounded {
	pub fn special(u: Unp) -> Rounded {
		Rounded { sign: u.sign, kind: u.kind, exp: 0, sig: 0, prec: 64, flags: 0, tiny: false, up: false }
	}

	pub fn to_unp(&self) -> Unp {
		match self.kind {
			Kind::Fin => {
				let lz = self.sig.leading_zeros() as i32 - (64 - self.prec as i32);
				Unp { sign: self.sign, kind: Kind::Fin, exp: self.exp - lz, mant: self.sig << self.sig.leading_zeros() }
			}
			_ => Unp { sign: self.sign, kind: self.kind, exp: 0, mant: 0 },
		}
	}
}

/// Rounds an exact result to `f` with rounding control `rc`. Underflow is reported the
/// masked way (UE only when tiny and inexact); `tiny` lets the caller apply other rules.
pub fn round(r: Raw, f: Fmt, rc: u8) -> Rounded {
	let prec = f.prec;
	let mut mant = r.mant;
	let mut e = r.exp;
	let mut tiny = false;
	if e < f.emin {
		tiny = true;
		if e == f.emin - 1 {
			// x86 detects tininess after rounding: a value just below 2^emin that rounds up
			// to it with an unbounded exponent is not tiny
			let s = (mant >> (128 - prec)) as u64;
			let ones = u64::MAX >> (64 - prec);
			if s == ones && round_up(s, mant << prec, r.sign, rc) {
				tiny = false;
			}
		}
		mant = shr_sticky(mant, (f.emin - e) as u32);
		e = f.emin;
	}
	let s = if prec == 64 { (mant >> 64) as u64 } else { (mant >> (128 - prec)) as u64 };
	let rest = mant << prec;
	let inexact = rest != 0;
	let up = round_up(s, rest, r.sign, rc);
	let mut sig = s as u128 + up as u128;
	if sig == 1u128 << prec {
		sig >>= 1;
		e += 1;
	}
	let mut flags = if inexact { PE } else { 0 };
	if tiny && inexact {
		flags |= UE;
	}
	if e > f.emax {
		let to_inf = rc == RN || (rc == RU && !r.sign) || (rc == RD && r.sign);
		let (kind, sig) = if to_inf { (Kind::Inf, 0) } else { (Kind::Fin, (1u128 << prec) - 1) };
		return Rounded { sign: r.sign, kind, exp: f.emax, sig: sig as u64, prec, flags: OE | PE, tiny: false, up: to_inf };
	}
	let kind = if sig == 0 { Kind::Zero } else { Kind::Fin };
	Rounded { sign: r.sign, kind, exp: e, sig: sig as u64, prec, flags, tiny, up }
}

// ---- packing ----

/// Unpacks an IEEE half (F16C): (value, denormal).
pub fn unpack16(b: u16) -> (Unp, bool) {
	let sign = b >> 15 != 0;
	let e = ((b >> 10) & 0x1F) as i32;
	let frac = (b & 0x3FF) as u64;
	match e {
		0 if frac == 0 => (Unp::zero(sign), false),
		0 => {
			let m = frac << 53;
			let lz = m.leading_zeros() as i32;
			(Unp { sign, kind: Kind::Fin, exp: -14 - lz, mant: m << lz }, true)
		}
		0x1F if frac == 0 => (Unp::inf(sign), false),
		0x1F => (Unp { sign, kind: Kind::NaN, exp: 0, mant: frac << 53 }, false),
		_ => (Unp { sign, kind: Kind::Fin, exp: e - 15, mant: (1 << 63) | (frac << 53) }, false),
	}
}

pub fn pack16(r: &Rounded) -> u16 {
	let s = (r.sign as u16) << 15;
	match r.kind {
		Kind::Inf => s | 0x7C00,
		Kind::NaN => s | 0x7E00,
		Kind::Zero => s,
		Kind::Fin => {
			let (e, sig) = pack_bits(r, F16);
			s | ((e as u16) << 10) | (sig as u16 & 0x3FF)
		}
	}
}

pub fn nan16(u: &Unp) -> u16 {
	((u.sign as u16) << 15) | 0x7C00 | (u.mant >> 53) as u16
}

pub fn unpack32(b: u32) -> (Unp, bool) {
	let sign = b >> 31 != 0;
	let e = ((b >> 23) & 0xFF) as i32;
	let frac = (b & 0x7F_FFFF) as u64;
	match e {
		0 if frac == 0 => (Unp::zero(sign), false),
		0 => {
			let m = frac << 40;
			let lz = m.leading_zeros() as i32;
			(Unp { sign, kind: Kind::Fin, exp: -126 - lz, mant: m << lz }, true)
		}
		0xFF if frac == 0 => (Unp::inf(sign), false),
		0xFF => (Unp { sign, kind: Kind::NaN, exp: 0, mant: frac << 40 }, false),
		_ => (Unp { sign, kind: Kind::Fin, exp: e - 127, mant: (1 << 63) | (frac << 40) }, false),
	}
}

pub fn unpack64(b: u64) -> (Unp, bool) {
	let sign = b >> 63 != 0;
	let e = ((b >> 52) & 0x7FF) as i32;
	let frac = b & 0x000F_FFFF_FFFF_FFFF;
	match e {
		0 if frac == 0 => (Unp::zero(sign), false),
		0 => {
			let m = frac << 11;
			let lz = m.leading_zeros() as i32;
			(Unp { sign, kind: Kind::Fin, exp: -1022 - lz, mant: m << lz }, true)
		}
		0x7FF if frac == 0 => (Unp::inf(sign), false),
		0x7FF => (Unp { sign, kind: Kind::NaN, exp: 0, mant: frac << 11 }, false),
		_ => (Unp { sign, kind: Kind::Fin, exp: e - 1023, mant: (1 << 63) | (frac << 11) }, false),
	}
}

/// Unpacks an 80-bit value: (value, denormal operand, unsupported encoding). Unnormals,
/// pseudo-infinities and pseudo-NaNs are invalid operands on the 387 and later.
pub fn unpack80(m: u64, se: u16) -> (Unp, bool, bool) {
	let sign = se & 0x8000 != 0;
	let e = (se & 0x7FFF) as i32;
	let int = m >> 63 != 0;
	match e {
		0 if m == 0 => (Unp::zero(sign), false, false),
		0 => {
			// denormals and pseudo-denormals both scale as 2^-16382
			let lz = m.leading_zeros() as i32;
			(Unp { sign, kind: Kind::Fin, exp: -16382 - lz, mant: m << lz }, true, false)
		}
		0x7FFF if !int => (Unp::indefinite(), false, true),
		0x7FFF if m << 1 == 0 => (Unp::inf(sign), false, false),
		0x7FFF => (Unp { sign, kind: Kind::NaN, exp: 0, mant: m & 0x7FFF_FFFF_FFFF_FFFF }, false, false),
		_ if !int => (Unp::indefinite(), false, true),
		_ => (Unp { sign, kind: Kind::Fin, exp: e - 16383, mant: m }, false, false),
	}
}

fn pack_bits(r: &Rounded, f: Fmt) -> (u64, u64) {
	// (biased exponent field, significand bits with the integer bit)
	match r.kind {
		Kind::Fin if r.sig >> (r.prec - 1) != 0 => ((r.exp + f.bias) as u64, r.sig),
		Kind::Fin => (0, r.sig),
		_ => (0, 0),
	}
}

pub fn pack32(r: &Rounded) -> u32 {
	let s = (r.sign as u32) << 31;
	match r.kind {
		Kind::Inf => s | 0x7F80_0000,
		Kind::NaN => s | 0x7FC0_0000,
		Kind::Zero => s,
		Kind::Fin => {
			let (e, sig) = pack_bits(r, F32);
			s | ((e as u32) << 23) | (sig as u32 & 0x7F_FFFF)
		}
	}
}

pub fn pack64(r: &Rounded) -> u64 {
	let s = (r.sign as u64) << 63;
	match r.kind {
		Kind::Inf => s | 0x7FF0_0000_0000_0000,
		Kind::NaN => s | 0x7FF8_0000_0000_0000,
		Kind::Zero => s,
		Kind::Fin => {
			let (e, sig) = pack_bits(r, F64);
			s | (e << 52) | (sig & 0x000F_FFFF_FFFF_FFFF)
		}
	}
}

pub fn pack80(r: &Rounded) -> (u64, u16) {
	let s = (r.sign as u16) << 15;
	match r.kind {
		Kind::Inf => (1 << 63, s | 0x7FFF),
		Kind::NaN => (0xC000_0000_0000_0000, s | 0x7FFF),
		Kind::Zero => (0, s),
		Kind::Fin => {
			let (e, sig) = pack_bits(r, F80);
			(sig << (64 - r.prec), s | e as u16)
		}
	}
}

pub fn nan32(u: &Unp) -> u32 {
	((u.sign as u32) << 31) | 0x7F80_0000 | (u.mant >> 40) as u32
}

pub fn nan64(u: &Unp) -> u64 {
	((u.sign as u64) << 63) | 0x7FF0_0000_0000_0000 | (u.mant >> 11)
}

pub fn nan80(u: &Unp) -> (u64, u16) {
	((1 << 63) | u.mant, ((u.sign as u16) << 15) | 0x7FFF)
}

/// Exact (unrounded) value of an unpacked operand as a Rounded in the extended format,
/// for packing a special or an exactly representable value.
pub fn exact80(u: &Unp) -> (u64, u16) {
	match u.kind {
		Kind::NaN => nan80(u),
		Kind::Fin => {
			let r = round(Raw::from_unp(u), F80, RN);
			pack80(&r)
		}
		_ => pack80(&Rounded::special(*u)),
	}
}

// ---- exact arithmetic ----

/// Result of an operation on non-NaN operands, before rounding.
#[derive(Clone, Copy, Debug)]
pub enum Out {
	Invalid,
	/// Exact special result (zero or infinity), no rounding needed.
	Exact(Unp),
	DivZero(bool),
	Raw(Raw),
}

fn add_raw(a: &Unp, b: &Unp) -> Option<Raw> {
	let (a, b) = if a.exp >= b.exp { (a, b) } else { (b, a) };
	let x = (a.mant as u128) << 63;
	let d = (a.exp - b.exp) as u32;
	let y = shr_sticky((b.mant as u128) << 63, d);
	let (sign, z) = if a.sign == b.sign {
		(a.sign, x + y)
	} else if x >= y {
		(a.sign, x - y)
	} else {
		(b.sign, y - x)
	};
	if z == 0 {
		return None;
	}
	Some(Raw::norm(sign, z, a.exp))
}

pub fn add(a: Unp, b: Unp, rc: u8) -> Out {
	use Kind::*;
	match (a.kind, b.kind) {
		(Inf, Inf) => {
			if a.sign == b.sign {
				Out::Exact(a)
			} else {
				Out::Invalid
			}
		}
		(Inf, _) => Out::Exact(a),
		(_, Inf) => Out::Exact(b),
		(Zero, Zero) => Out::Exact(Unp::zero(if a.sign == b.sign { a.sign } else { rc == RD })),
		(Zero, _) => Out::Raw(Raw::from_unp(&b)),
		(_, Zero) => Out::Raw(Raw::from_unp(&a)),
		_ => match add_raw(&a, &b) {
			Some(r) => Out::Raw(r),
			None => Out::Exact(Unp::zero(rc == RD)),
		},
	}
}

pub fn sub(a: Unp, b: Unp, rc: u8) -> Out {
	add(a, b.neg(), rc)
}

pub fn mul(a: Unp, b: Unp) -> Out {
	use Kind::*;
	let sign = a.sign ^ b.sign;
	match (a.kind, b.kind) {
		(Inf, Zero) | (Zero, Inf) => Out::Invalid,
		(Inf, _) | (_, Inf) => Out::Exact(Unp::inf(sign)),
		(Zero, _) | (_, Zero) => Out::Exact(Unp::zero(sign)),
		_ => {
			let z = a.mant as u128 * b.mant as u128;
			Out::Raw(Raw::norm(sign, z, a.exp + b.exp))
		}
	}
}

/// Exact sum of two intermediates. Both carry at most 106 significant bits (a product of
/// two doubles or a plain operand), so the guard bits below them keep the sticky shift of
/// the smaller one from changing the rounding.
fn add_exact(p: Raw, q: Raw) -> Option<Raw> {
	let (x, y) = if p.exp >= q.exp { (p, q) } else { (q, p) };
	let xm = shr_sticky(x.mant, 1);
	let ym = shr_sticky(y.mant, 1 + (x.exp - y.exp).min(200) as u32);
	let (sign, z) = if x.sign == y.sign {
		(x.sign, xm + ym)
	} else if xm >= ym {
		(x.sign, xm - ym)
	} else {
		(y.sign, ym - xm)
	};
	if z == 0 {
		return None;
	}
	Some(Raw::norm(sign, z, x.exp))
}

/// Fused a * b + c on non-NaN operands with a single rounding (FMA3); the caller applies the
/// negations of the FMSUB and FNMADD forms to the signs first.
pub fn fma(a: Unp, b: Unp, c: Unp, rc: u8) -> Out {
	use Kind::*;
	let ps = a.sign ^ b.sign;
	if matches!((a.kind, b.kind), (Inf, Zero) | (Zero, Inf)) {
		return Out::Invalid;
	}
	if a.kind == Inf || b.kind == Inf {
		if c.kind == Inf && c.sign != ps {
			return Out::Invalid;
		}
		return Out::Exact(Unp::inf(ps));
	}
	if c.kind == Inf {
		return Out::Exact(c);
	}
	if a.kind == Zero || b.kind == Zero {
		if c.kind == Zero {
			return Out::Exact(Unp::zero(if ps == c.sign { ps } else { rc == RD }));
		}
		return Out::Raw(Raw::from_unp(&c));
	}
	let p = Raw::norm(ps, a.mant as u128 * b.mant as u128, a.exp + b.exp);
	if c.kind == Zero {
		return Out::Raw(p);
	}
	match add_exact(p, Raw::from_unp(&c)) {
		Some(r) => Out::Raw(r),
		None => Out::Exact(Unp::zero(rc == RD)),
	}
}

pub fn div(a: Unp, b: Unp) -> Out {
	use Kind::*;
	let sign = a.sign ^ b.sign;
	match (a.kind, b.kind) {
		(Inf, Inf) | (Zero, Zero) => Out::Invalid,
		(Inf, _) => Out::Exact(Unp::inf(sign)),
		(_, Inf) | (Zero, _) => Out::Exact(Unp::zero(sign)),
		(_, Zero) => Out::DivZero(sign),
		_ => {
			let (ma, mb) = (a.mant as u128, b.mant as u128);
			let n = ma << 64;
			let (q1, r1) = (n / mb, n % mb);
			let n2 = r1 << 62;
			let (q2, r2) = (n2 / mb, n2 % mb);
			let z = (q1 << 62) | q2 | (r2 != 0) as u128;
			Out::Raw(Raw::norm(sign, z, a.exp - b.exp))
		}
	}
}

pub fn sqrt(a: Unp) -> Out {
	match a.kind {
		Kind::Zero => Out::Exact(a),
		_ if a.sign => Out::Invalid,
		Kind::Inf => Out::Exact(a),
		_ => {
			let mut k = a.exp - 63;
			let mut m2 = a.mant as u128;
			if k & 1 != 0 {
				m2 <<= 1;
				k -= 1;
			}
			// digit-by-digit root of m2 * 2^70, giving 68 root bits and an exact remainder
			let bit = |i: i32| -> u128 { if i >= 70 && i - 70 < 66 { (m2 >> (i - 70)) & 1 } else { 0 } };
			let (mut q, mut rem) = (0u128, 0u128);
			for j in 0..68 {
				let hi = 135 - 2 * j;
				rem = (rem << 2) | (bit(hi) << 1) | bit(hi - 1);
				let t = (q << 2) | 1;
				if rem >= t {
					rem -= t;
					q = (q << 1) | 1;
				} else {
					q <<= 1;
				}
			}
			let p = 127 - q.leading_zeros() as i32;
			let mant = (q << (127 - p)) | (rem != 0) as u128;
			Out::Raw(Raw { sign: false, exp: p - 35 + k / 2, mant })
		}
	}
}

/// Ordering of two non-NaN values (zeros compare equal whatever their signs).
pub fn compare(a: &Unp, b: &Unp) -> Ordering {
	use Kind::*;
	let key = |u: &Unp| -> (i8, i32, u64) {
		match u.kind {
			Zero => (0, 0, 0),
			Inf => (2, 0, 0),
			_ => (1, u.exp, u.mant),
		}
	};
	if a.kind == Zero && b.kind == Zero {
		return Ordering::Equal;
	}
	let (sa, sb) = (a.sign && a.kind != Zero, b.sign && b.kind != Zero);
	match (sa, sb) {
		(false, true) => Ordering::Greater,
		(true, false) => Ordering::Less,
		(false, false) => key(a).cmp(&key(b)),
		(true, true) => key(b).cmp(&key(a)),
	}
}

/// An integer as an exact intermediate.
pub fn from_int(v: i128) -> Option<Raw> {
	if v == 0 {
		return None;
	}
	let mag = v.unsigned_abs();
	let p = 127 - mag.leading_zeros() as i32;
	Some(Raw { sign: v < 0, exp: p, mant: mag << (127 - p) })
}

pub fn from_u64(v: u64, sign: bool) -> Unp {
	if v == 0 {
		return Unp::zero(sign);
	}
	let lz = v.leading_zeros() as i32;
	Unp { sign, kind: Kind::Fin, exp: 63 - lz, mant: v << lz }
}

/// Rounds a finite value to an integer with `rc`: (magnitude, inexact). The magnitude
/// saturates at 2^64 or more, which every caller treats as out of range.
pub fn to_int(u: &Unp, rc: u8) -> (u128, bool) {
	if u.kind != Kind::Fin {
		return (0, false);
	}
	if u.exp >= 64 {
		return (1 << 65, false);
	}
	let x = (u.mant as u128) << 64;
	let sh = 127 - u.exp;
	let (ip, rest) = if sh > 128 {
		(0u128, 1u128)
	} else if sh == 128 {
		(0, x)
	} else {
		(x >> sh, x << (128 - sh as u32))
	};
	let up = round_up(ip as u64, rest, u.sign, rc);
	(ip + up as u128, rest != 0)
}

/// Signed integer conversion with range check: None is out of range (or NaN/infinity).
pub fn to_i64(u: &Unp, rc: u8, bits: u32) -> (Option<i64>, bool) {
	match u.kind {
		Kind::Zero => (Some(0), false),
		Kind::Fin => {
			let (m, inexact) = to_int(u, rc);
			let lim = 1u128 << (bits - 1);
			if (!u.sign && m >= lim) || (u.sign && m > lim) {
				return (None, false);
			}
			let v = if u.sign { (m as i128).wrapping_neg() } else { m as i128 };
			(Some(v as i64), inexact)
		}
		_ => (None, false),
	}
}

/// Rounds a finite value to an integral value in the same format (FRNDINT, ROUNDSS).
pub fn round_int(u: Unp, rc: u8) -> (Unp, bool) {
	if u.kind != Kind::Fin || u.exp >= 63 {
		return (u, false);
	}
	let (m, inexact) = to_int(&u, rc);
	(from_u64(m as u64, u.sign), inexact)
}

pub fn to_f64(u: &Unp) -> f64 {
	match u.kind {
		Kind::Zero => {
			if u.sign {
				-0.0
			} else {
				0.0
			}
		}
		Kind::Inf => {
			if u.sign {
				f64::NEG_INFINITY
			} else {
				f64::INFINITY
			}
		}
		Kind::NaN => f64::from_bits(nan64(u)),
		Kind::Fin => f64::from_bits(pack64(&round(Raw::from_unp(u), F64, RN))),
	}
}

pub fn from_f64(v: f64) -> Unp {
	unpack64(v.to_bits()).0
}

#[cfg(test)]
mod tests {
	use super::*;

	fn r64(o: Out) -> f64 {
		match o {
			Out::Raw(r) => f64::from_bits(pack64(&round(r, F64, RN))),
			Out::Exact(u) => to_f64(&u),
			_ => f64::NAN,
		}
	}

	#[test]
	fn basic_ops_match_host_doubles() {
		let vals = [1.0, -2.5, 3.0e-310, 1.0e308, 0.1, 7.0, -0.0, 123456789.123, 2.0f64.powi(-1074), 1.5];
		for &a in &vals {
			for &b in &vals {
				let (ua, ub) = (from_f64(a), from_f64(b));
				assert_eq!(r64(add(ua, ub, RN)).to_bits(), (a + b).to_bits(), "{a} + {b}");
				assert_eq!(r64(mul(ua, ub)).to_bits(), (a * b).to_bits(), "{a} * {b}");
				if b != 0.0 {
					assert_eq!(r64(div(ua, ub)).to_bits(), (a / b).to_bits(), "{a} / {b}");
				}
			}
			if a >= 0.0 {
				assert_eq!(r64(sqrt(from_f64(a))).to_bits(), a.sqrt().to_bits(), "sqrt {a}");
			}
		}
	}

	#[test]
	fn f32_rounding_matches_host() {
		let vals = [1.0f32, 0.1, 3.4e38, 1.0e-40, -7.25, 16777217.0, 1.0e-45];
		for &a in &vals {
			for &b in &vals {
				let (ua, ub) = (unpack32(a.to_bits()).0, unpack32(b.to_bits()).0);
				let p = |o: Out| match o {
					Out::Raw(r) => pack32(&round(r, F32, RN)),
					Out::Exact(u) => pack32(&Rounded::special(u)),
					_ => 0,
				};
				assert_eq!(p(add(ua, ub, RN)), (a + b).to_bits(), "{a} + {b}");
				assert_eq!(p(mul(ua, ub)), (a * b).to_bits(), "{a} * {b}");
				assert_eq!(p(div(ua, ub)), (a / b).to_bits(), "{a} / {b}");
			}
		}
	}
}
