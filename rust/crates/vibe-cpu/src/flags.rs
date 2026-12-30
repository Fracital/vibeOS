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
	let b = v as u32;
	let x = (b ^ (b >> 4)) & 0xF;
	(((0x9669u32 << 2) >> x) & (PF as u32)) as u64
}

/// SF, ZF and PF of a result.
#[inline(always)]
pub fn szp(res: u64, bits: u32) -> u64 {
	let r = res & mask(bits);
	let pf = parity(r);
	let zf = if r == 0 { ZF } else { 0 };
	let sf = (r >> (bits - 1)) << 7;
	pf | zf | sf
}

/// a + b + carry: (result, flags).
#[inline(always)]
pub fn add(a: u64, b: u64, carry: u64, bits: u32) -> (u64, u64) {
	if bits >= 64 {
		let (r1, c1) = a.overflowing_add(b);
		let (r, c2) = r1.overflowing_add(carry);
		let pf = parity(r);
		let zf = if r == 0 { ZF } else { 0 };
		let sf = (r >> 63) << 7;
		let cf = (c1 | c2) as u64;
		let af = (a ^ b ^ r) & AF;
		let of = (((a ^ r) & (b ^ r)) >> 63) << 11;
		return (r, pf | zf | sf | cf | af | of);
	}
	let m = (1u64 << bits) - 1;
	let sb = bits - 1;
	let (a, b) = (a & m, b & m);
	let wide = a + b + carry;
	let r = wide & m;
	let pf = parity(r);
	let zf = if r == 0 { ZF } else { 0 };
	let sf = (r >> sb) << 7;
	let cf = (wide >> bits) & 1;
	let af = (a ^ b ^ r) & AF;
	let of = (((a ^ r) & (b ^ r)) >> sb) << 11;
	(r, pf | zf | sf | cf | af | of)
}

/// a - b - borrow: (result, flags).
#[inline(always)]
pub fn sub(a: u64, b: u64, borrow: u64, bits: u32) -> (u64, u64) {
	if bits >= 64 {
		let (r1, b1) = a.overflowing_sub(b);
		let (r, b2) = r1.overflowing_sub(borrow);
		let pf = parity(r);
		let zf = if r == 0 { ZF } else { 0 };
		let sf = (r >> 63) << 7;
		let cf = (b1 | b2) as u64;
		let af = (a ^ b ^ r) & AF;
		let of = (((a ^ b) & (a ^ r)) >> 63) << 11;
		return (r, pf | zf | sf | cf | af | of);
	}
	let m = (1u64 << bits) - 1;
	let sb = bits - 1;
	let (a, b) = (a & m, b & m);
	let wide = a.wrapping_sub(b).wrapping_sub(borrow);
	let r = wide & m;
	let pf = parity(r);
	let zf = if r == 0 { ZF } else { 0 };
	let sf = (r >> sb) << 7;
	let cf = (wide >> bits) & 1;
	let af = (a ^ b ^ r) & AF;
	let of = (((a ^ b) & (a ^ r)) >> sb) << 11;
	(r, pf | zf | sf | cf | af | of)
}

/// AND, OR, XOR, TEST: CF and OF clear, AF clear (undefined on paper).
#[inline(always)]
pub fn logic(r: u64, bits: u32) -> u64 {
	szp(r, bits)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn parity_matches_popcount_across_all_bytes() {
		for b in 0..=255u64 {
			let expected = if (b as u8).count_ones() % 2 == 0 { PF } else { 0 };
			assert_eq!(parity(b), expected, "byte {b:#x}");
			assert_eq!(parity(b | 0xFF00_0000_0000_AA00), expected, "high bits ignored");
		}
	}

	#[test]
	fn add_sub_borrow_and_overflow_exact() {
		for &bits in &[8u32, 16, 32, 64] {
			let m = mask(bits);
			let s = sign(bits);
			let samples = [0u64, 1, 0x0F, 0x10, 0x7F, 0x80, s - 1, s, m - 1, m];
			for &a in &samples {
				for &b in &samples {
					for &c in &[0u64, 1] {
						let (r, f) = add(a, b, c, bits);
						let (r1, c1) = (a & m).overflowing_add(b & m);
						let (r2, c2) = r1.overflowing_add(c);
						let er = if bits == 64 { r2 } else { r2 & m };
						let ecf = if bits == 64 {
							(c1 || c2) as u64
						} else {
							((a & m) as u128 + (b & m) as u128 + c as u128 > m as u128) as u64
						};
						let esf = if er & s != 0 { SF } else { 0 };
						let ezf = if er == 0 { ZF } else { 0 };
						let eof = if ((a ^ er) & (b ^ er) & s) != 0 { OF } else { 0 };
						let eaf = (a ^ b ^ er) & AF;
						assert_eq!(r, er);
						assert_eq!(f, ecf | parity(er) | eaf | ezf | esf | eof);

						let (sr, sf) = sub(a, b, c, bits);
						let esr = (a & m).wrapping_sub(b & m).wrapping_sub(c) & m;
						let esb_cf = ((b & m) as u128 + c as u128 > (a & m) as u128) as u64;
						let essf = if esr & s != 0 { SF } else { 0 };
						let eszf = if esr == 0 { ZF } else { 0 };
						let esof = if ((a ^ b) & (a ^ esr) & s) != 0 { OF } else { 0 };
						let esaf = (a ^ b ^ esr) & AF;
						assert_eq!(sr, esr);
						assert_eq!(sf, esb_cf | parity(esr) | esaf | eszf | essf | esof);
					}
				}
			}
		}
	}
}
