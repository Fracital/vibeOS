//! AES-NI rounds, PCLMULQDQ and the SSE4.2 string compares (PCMPESTRI/M, PCMPISTRI/M).

use iced_x86::Mnemonic;

const fn gmul(mut a: u8, mut b: u8) -> u8 {
	let mut p = 0u8;
	while b != 0 {
		if b & 1 != 0 {
			p ^= a;
		}
		let hi = a & 0x80;
		a <<= 1;
		if hi != 0 {
			a ^= 0x1B;
		}
		b >>= 1;
	}
	p
}

const fn sboxes() -> ([u8; 256], [u8; 256]) {
	let mut s = [0u8; 256];
	let mut inv = [0u8; 256];
	let mut i = 0usize;
	while i < 256 {
		// multiplicative inverse as x^254, then the AES affine transform
		let x = i as u8;
		let mut r = 1u8;
		let mut k = 0;
		while k < 254 {
			r = gmul(r, x);
			k += 1;
		}
		if x == 0 {
			r = 0;
		}
		let v = r ^ r.rotate_left(1) ^ r.rotate_left(2) ^ r.rotate_left(3) ^ r.rotate_left(4) ^ 0x63;
		s[i] = v;
		inv[v as usize] = x;
		i += 1;
	}
	(s, inv)
}

const BOXES: ([u8; 256], [u8; 256]) = sboxes();
const SBOX: [u8; 256] = BOXES.0;
const INV_SBOX: [u8; 256] = BOXES.1;

fn shift_rows(s: [u8; 16], inv: bool) -> [u8; 16] {
	let mut o = [0u8; 16];
	for c in 0..4 {
		for r in 0..4 {
			let src = if inv { (c + 4 - r) % 4 } else { (c + r) % 4 };
			o[r + 4 * c] = s[r + 4 * src];
		}
	}
	o
}

fn mix(s: [u8; 16], inv: bool) -> [u8; 16] {
	let m: [u8; 4] = if inv { [14, 11, 13, 9] } else { [2, 3, 1, 1] };
	let mut o = [0u8; 16];
	for c in 0..4 {
		for r in 0..4 {
			let mut v = 0u8;
			for k in 0..4 {
				v ^= gmul(s[((r + k) % 4) + 4 * c], m[k]);
			}
			o[r + 4 * c] = v;
		}
	}
	o
}

fn sub_word(x: u32) -> u32 {
	u32::from_le_bytes(x.to_le_bytes().map(|b| SBOX[b as usize]))
}

pub fn aes(m: Mnemonic, a: u128, b: u128, imm: u8) -> Option<u128> {
	use Mnemonic::*;
	let st = a.to_le_bytes();
	let out = match m {
		Aesenc | Aesenclast => {
			let mut s = shift_rows(st, false).map(|v| SBOX[v as usize]);
			if m == Aesenc {
				s = mix(s, false);
			}
			u128::from_le_bytes(s) ^ b
		}
		Aesdec | Aesdeclast => {
			let mut s = shift_rows(st, true).map(|v| INV_SBOX[v as usize]);
			if m == Aesdec {
				s = mix(s, true);
			}
			u128::from_le_bytes(s) ^ b
		}
		Aesimc => u128::from_le_bytes(mix(b.to_le_bytes(), true)),
		Aeskeygenassist => {
			let x1 = sub_word((b >> 32) as u32);
			let x3 = sub_word((b >> 96) as u32);
			let rcon = imm as u32;
			(x1 as u128) | ((x1.rotate_right(8) ^ rcon) as u128) << 32 | (x3 as u128) << 64 | ((x3.rotate_right(8) ^ rcon) as u128) << 96
		}
		_ => return None,
	};
	Some(out)
}

pub fn clmul(a: u128, b: u128, imm: u8) -> u128 {
	let x = if imm & 1 != 0 { (a >> 64) as u64 } else { a as u64 };
	let y = if imm & 0x10 != 0 { (b >> 64) as u64 } else { b as u64 };
	let mut r = 0u128;
	for i in 0..64 {
		if y >> i & 1 != 0 {
			r ^= (x as u128) << i;
		}
	}
	r
}

/// The SHA extensions: `a` is the first source (and destination), `b` the second, `k` XMM0
/// (the implicit message plus constant input of SHA256RNDS2).
pub fn sha(m: Mnemonic, a: u128, b: u128, imm: u8, k: u128) -> u128 {
	use Mnemonic::*;
	let d = |v: u128, i: u32| (v >> (32 * i)) as u32;
	let pack = |w3: u32, w2: u32, w1: u32, w0: u32| (w3 as u128) << 96 | (w2 as u128) << 64 | (w1 as u128) << 32 | w0 as u128;
	match m {
		Sha1rnds4 => {
			let (f, kc): (fn(u32, u32, u32) -> u32, u32) = match imm & 3 {
				0 => (|b, c, d| (b & c) ^ (!b & d), 0x5A82_7999),
				1 => (|b, c, d| b ^ c ^ d, 0x6ED9_EBA1),
				2 => (|b, c, d| (b & c) ^ (b & d) ^ (c & d), 0x8F1B_BCDC),
				_ => (|b, c, d| b ^ c ^ d, 0xCA62_C1D6),
			};
			let (mut sa, mut sb, mut sc, mut sd) = (d(a, 3), d(a, 2), d(a, 1), d(a, 0));
			let mut se = 0u32;
			let w = [d(b, 3), d(b, 2), d(b, 1), d(b, 0)];
			for wi in w {
				let na = f(sb, sc, sd).wrapping_add(sa.rotate_left(5)).wrapping_add(wi).wrapping_add(se).wrapping_add(kc);
				se = sd;
				sd = sc;
				sc = sb.rotate_left(30);
				sb = sa;
				sa = na;
			}
			pack(sa, sb, sc, sd)
		}
		Sha1nexte => {
			let t = d(a, 3).rotate_left(30);
			(b & !(0xFFFF_FFFFu128 << 96)) | (d(b, 3).wrapping_add(t) as u128) << 96
		}
		Sha1msg1 => pack(d(a, 1) ^ d(a, 3), d(a, 0) ^ d(a, 2), d(b, 3) ^ d(a, 1), d(b, 2) ^ d(a, 0)),
		Sha1msg2 => {
			let w16 = (d(a, 3) ^ d(b, 2)).rotate_left(1);
			let w17 = (d(a, 2) ^ d(b, 1)).rotate_left(1);
			let w18 = (d(a, 1) ^ d(b, 0)).rotate_left(1);
			let w19 = (d(a, 0) ^ w16).rotate_left(1);
			pack(w16, w17, w18, w19)
		}
		Sha256rnds2 => {
			let ch = |e: u32, f: u32, g: u32| (e & f) ^ (!e & g);
			let maj = |a: u32, b: u32, c: u32| (a & b) ^ (a & c) ^ (b & c);
			let s0 = |a: u32| a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
			let s1 = |e: u32| e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
			let (mut ra, mut rb, mut rc, mut rd) = (d(b, 3), d(b, 2), d(a, 3), d(a, 2));
			let (mut re, mut rf, mut rg, mut rh) = (d(b, 1), d(b, 0), d(a, 1), d(a, 0));
			for wk in [d(k, 0), d(k, 1)] {
				let t = ch(re, rf, rg).wrapping_add(s1(re)).wrapping_add(wk).wrapping_add(rh);
				let na = t.wrapping_add(maj(ra, rb, rc)).wrapping_add(s0(ra));
				let ne = t.wrapping_add(rd);
				(rh, rg, rf, re) = (rg, rf, re, ne);
				(rd, rc, rb, ra) = (rc, rb, ra, na);
			}
			pack(ra, rb, re, rf)
		}
		Sha256msg1 => {
			let s = |w: u32| w.rotate_right(7) ^ w.rotate_right(18) ^ (w >> 3);
			pack(d(a, 3).wrapping_add(s(d(b, 0))), d(a, 2).wrapping_add(s(d(a, 3))), d(a, 1).wrapping_add(s(d(a, 2))), d(a, 0).wrapping_add(s(d(a, 1))))
		}
		_ => {
			let s = |w: u32| w.rotate_right(17) ^ w.rotate_right(19) ^ (w >> 10);
			let w16 = d(a, 0).wrapping_add(s(d(b, 2)));
			let w17 = d(a, 1).wrapping_add(s(d(b, 3)));
			let w18 = d(a, 2).wrapping_add(s(w16));
			let w19 = d(a, 3).wrapping_add(s(w17));
			pack(w19, w18, w17, w16)
		}
	}
}

/// Result of a string compare: the polarity-adjusted bit vector and the flag inputs.
pub struct StrRes {
	pub res: u32,
	pub n: usize,
	pub la: usize,
	pub lb: usize,
}

/// `la`/`lb` are the explicit lengths (already saturated to the element count), or None
/// for the implicit forms that stop at the first zero element.
pub fn pcmpstr(a: u128, b: u128, imm: u8, la: Option<usize>, lb: Option<usize>) -> StrRes {
	let words = imm & 1 != 0;
	let signed = imm & 2 != 0;
	let n = if words { 8 } else { 16 };
	let el = |v: u128, i: usize| -> i64 {
		if words {
			let x = (v >> (i * 16)) as u16;
			if signed { x as i16 as i64 } else { x as i64 }
		} else {
			let x = (v >> (i * 8)) as u8;
			if signed { x as i8 as i64 } else { x as i64 }
		}
	};
	let implicit = |v: u128| (0..n).find(|&i| el(v, i) == 0).unwrap_or(n);
	let la = la.unwrap_or_else(|| implicit(a));
	let lb = lb.unwrap_or_else(|| implicit(b));
	let mut r1 = 0u32;
	match (imm >> 2) & 3 {
		0 => {
			for j in 0..lb {
				if (0..la).any(|i| el(a, i) == el(b, j)) {
					r1 |= 1 << j;
				}
			}
		}
		1 => {
			for j in 0..lb {
				let bj = el(b, j);
				if (0..la / 2).any(|k| el(a, 2 * k) <= bj && bj <= el(a, 2 * k + 1)) {
					r1 |= 1 << j;
				}
			}
		}
		2 => {
			for i in 0..n {
				let (va, vb) = (i < la, i < lb);
				let eq = match (va, vb) {
					(false, false) => true,
					(true, true) => el(a, i) == el(b, i),
					_ => false,
				};
				if eq {
					r1 |= 1 << i;
				}
			}
		}
		_ => {
			for j in 0..n {
				let ok = (0..n - j).all(|k| {
					if k >= la {
						true
					} else if j + k >= lb {
						false
					} else {
						el(a, k) == el(b, j + k)
					}
				});
				if ok {
					r1 |= 1 << j;
				}
			}
		}
	}
	let all = (1u32 << n) - 1;
	let res = match (imm >> 4) & 3 {
		1 => !r1 & all,
		3 => (r1 ^ ((1u32 << lb) - 1)) & all,
		_ => r1,
	};
	StrRes { res, n, la, lb }
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn aes_round_matches_fips197_vector() {
		// FIPS-197 appendix C.1, round 1 input state and round key
		let state = u128::from_le_bytes([0x00, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0, 0xb0, 0xc0, 0xd0, 0xe0, 0xf0]);
		let key = u128::from_le_bytes([0xd6, 0xaa, 0x74, 0xfd, 0xd2, 0xaf, 0x72, 0xfa, 0xda, 0xa6, 0x78, 0xf1, 0xd6, 0xab, 0x76, 0xfe]);
		let want = [0x89, 0xd8, 0x10, 0xe8, 0x85, 0x5a, 0xce, 0x68, 0x2d, 0x18, 0x43, 0xd8, 0xcb, 0x12, 0x8f, 0xe4];
		assert_eq!(aes(Mnemonic::Aesenc, state, key, 0).unwrap().to_le_bytes(), want);
		assert_eq!(SBOX[0x53], 0xED);
		assert_eq!(INV_SBOX[0xED], 0x53);
	}

	#[test]
	fn clmul_small() {
		assert_eq!(clmul(0b101, 0b11, 0), 0b1111);
		assert_eq!(clmul(1u128 << 64, 3, 1), 3);
	}
}
