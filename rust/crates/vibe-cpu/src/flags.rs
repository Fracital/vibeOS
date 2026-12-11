//! EFLAGS bits and the arithmetic flag computations shared by the instruction handlers.

pub const CF: u64 = 0x0001;
pub const PF: u64 = 0x0004;
pub const AF: u64 = 0x0010;
pub const ZF: u64 = 0x0040;
pub const SF: u64 = 0x0080;
pub const TF: u64 = 0x0100;
pub const IF: u64 = 0x0200;
pub const DF: u64 = 0x0400;
pub const OF: u64 = 0x0800;
pub const ARITH: u64 = CF | PF | AF | ZF | SF | OF;

#[inline]
pub fn mask(bits: u32) -> u64 {
	if bits >= 64 { u64::MAX } else { (1u64 << bits) - 1 }
}

#[inline]
pub fn sign(bits: u32) -> u64 {
	1u64 << (bits - 1)
}

#[inline]
pub fn sext(v: u64, bits: u32) -> i64 {
	if bits >= 64 {
		v as i64
	} else {
		let s = 64 - bits;
		((v << s) as i64) >> s
	}
}

#[inline]
pub fn parity(v: u64) -> u64 {
	if (v as u8).count_ones() % 2 == 0 { PF } else { 0 }
}

/// SF, ZF and PF of a result.
#[inline]
pub fn szp(res: u64, bits: u32) -> u64 {
	let r = res & mask(bits);
	let mut f = parity(r);
	if r == 0 {
		f |= ZF;
	}
	if r & sign(bits) != 0 {
		f |= SF;
	}
	f
}

/// a + b + carry: (result, flags).
pub fn add(a: u64, b: u64, carry: u64, bits: u32) -> (u64, u64) {
	let m = mask(bits);
	let (a, b) = (a & m, b & m);
	let wide = a as u128 + b as u128 + carry as u128;
	let r = (wide as u64) & m;
	let mut f = szp(r, bits);
	if wide > m as u128 {
		f |= CF;
	}
	if (a ^ b ^ r) & 0x10 != 0 {
		f |= AF;
	}
	if (a ^ r) & (b ^ r) & sign(bits) != 0 {
		f |= OF;
	}
	(r, f)
}

/// a - b - borrow: (result, flags).
pub fn sub(a: u64, b: u64, borrow: u64, bits: u32) -> (u64, u64) {
	let m = mask(bits);
	let (a, b) = (a & m, b & m);
	let r = a.wrapping_sub(b).wrapping_sub(borrow) & m;
	let mut f = szp(r, bits);
	if (b as u128 + borrow as u128) > a as u128 {
		f |= CF;
	}
	if (a ^ b ^ r) & 0x10 != 0 {
		f |= AF;
	}
	if (a ^ b) & (a ^ r) & sign(bits) != 0 {
		f |= OF;
	}
	(r, f)
}

/// AND, OR, XOR, TEST: CF and OF clear, AF clear (undefined on paper).
pub fn logic(r: u64, bits: u32) -> u64 {
	szp(r, bits)
}
