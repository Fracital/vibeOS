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

#[inline(always)]
pub fn mask(bits: u32) -> u64 {
	if bits >= 64 { u64::MAX } else { (1u64 << bits) - 1 }
}

#[inline(always)]
pub fn sign(bits: u32) -> u64 {
	1u64 << (bits - 1)
}

#[inline(always)]
pub fn sext(v: u64, bits: u32) -> i64 {
	if bits >= 64 {
		v as i64
	} else {
		let s = 64 - bits;
		((v << s) as i64) >> s
	}
}

#[inline(always)]
pub fn parity(v: u64) -> u64 {
	(((!(v as u8).count_ones()) & 1) as u64) << 2
}

/// SF, ZF and PF of a result.
#[inline(always)]
pub fn szp(res: u64, bits: u32) -> u64 {
	let r = res & mask(bits);
	let pf = (((!(r as u8).count_ones()) & 1) as u64) << 2;
	let zf = if r == 0 { ZF } else { 0 };
	let sf = ((r >> (bits - 1)) & 1) << 7;
	pf | zf | sf
}

/// a + b + carry: (result, flags).
#[inline(always)]
pub fn add(a: u64, b: u64, carry: u64, bits: u32) -> (u64, u64) {
	if bits >= 64 {
		let (r1, c1) = a.overflowing_add(b);
		let (r, c2) = r1.overflowing_add(carry);
		let pf = (((!(r as u8).count_ones()) & 1) as u64) << 2;
		let zf = if r == 0 { ZF } else { 0 };
		let sf = (r >> 63) << 7;
		let cf = (c1 | c2) as u64;
		let af = (a ^ b ^ r) & AF;
		let of = (((a ^ r) & (b ^ r)) >> 63) << 11;
		return (r, pf | zf | sf | cf | af | of);
	}
	let m = (1u64 << bits) - 1;
	let (a, b) = (a & m, b & m);
	let wide = a + b + carry;
	let r = wide & m;
	let pf = (((!(r as u8).count_ones()) & 1) as u64) << 2;
	let zf = if r == 0 { ZF } else { 0 };
	let sf = ((r >> (bits - 1)) & 1) << 7;
	let cf = (wide >> bits) & 1;
	let af = (a ^ b ^ r) & AF;
	let of = ((((a ^ r) & (b ^ r)) >> (bits - 1)) & 1) << 11;
	(r, pf | zf | sf | cf | af | of)
}

/// a - b - borrow: (result, flags).
#[inline(always)]
pub fn sub(a: u64, b: u64, borrow: u64, bits: u32) -> (u64, u64) {
	if bits >= 64 {
		let (r1, b1) = a.overflowing_sub(b);
		let (r, b2) = r1.overflowing_sub(borrow);
		let pf = (((!(r as u8).count_ones()) & 1) as u64) << 2;
		let zf = if r == 0 { ZF } else { 0 };
		let sf = (r >> 63) << 7;
		let cf = (b1 | b2) as u64;
		let af = (a ^ b ^ r) & AF;
		let of = (((a ^ b) & (a ^ r)) >> 63) << 11;
		return (r, pf | zf | sf | cf | af | of);
	}
	let m = (1u64 << bits) - 1;
	let (a, b) = (a & m, b & m);
	let r = a.wrapping_sub(b).wrapping_sub(borrow) & m;
	let pf = (((!(r as u8).count_ones()) & 1) as u64) << 2;
	let zf = if r == 0 { ZF } else { 0 };
	let sf = ((r >> (bits - 1)) & 1) << 7;
	let cf = ((b + borrow) > a) as u64;
	let af = (a ^ b ^ r) & AF;
	let of = ((((a ^ b) & (a ^ r)) >> (bits - 1)) & 1) << 11;
	(r, pf | zf | sf | cf | af | of)
}

/// AND, OR, XOR, TEST: CF and OF clear, AF clear (undefined on paper).
#[inline(always)]
pub fn logic(r: u64, bits: u32) -> u64 {
	szp(r, bits)
}
