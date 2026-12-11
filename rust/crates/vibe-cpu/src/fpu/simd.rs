//! Packed integer and bitwise operations shared by MMX (`n` = 8 bytes) and SSE (`n` = 16),
//! as pure functions of the destination value `a`, the source `b` and the immediate, so
//! the legacy and VEX encodings can share them.

use iced_x86::Mnemonic;

fn mask(w: usize) -> u64 {
	if w >= 8 { u64::MAX } else { (1u64 << (w * 8)) - 1 }
}

pub fn get(v: u128, w: usize, i: usize) -> u64 {
	(v >> (i * w * 8)) as u64 & mask(w)
}

pub fn put(v: u128, w: usize, i: usize, x: u64) -> u128 {
	let sh = i * w * 8;
	let m = (mask(w) as u128) << sh;
	(v & !m) | (((x & mask(w)) as u128) << sh)
}

pub fn sx(x: u64, w: usize) -> i64 {
	let s = 64 - w * 8;
	((x << s) as i64) >> s
}

fn sat_s(v: i64, w: usize) -> u64 {
	let bits = w * 8;
	let (lo, hi) = (-(1i64 << (bits - 1)), (1i64 << (bits - 1)) - 1);
	v.clamp(lo, hi) as u64 & mask(w)
}

fn sat_u(v: i64, w: usize) -> u64 {
	v.clamp(0, mask(w) as i64) as u64
}

fn map(a: u128, b: u128, n: usize, w: usize, f: impl Fn(u64, u64) -> u64) -> u128 {
	let mut r = 0u128;
	for i in 0..n / w {
		r = put(r, w, i, f(get(a, w, i), get(b, w, i)));
	}
	r
}

fn bytes(v: u128) -> [u8; 16] {
	v.to_le_bytes()
}

fn trunc(v: u128, n: usize) -> u128 {
	if n >= 16 { v } else { v & ((1u128 << (n * 8)) - 1) }
}

fn shift(a: u128, n: usize, w: usize, count: u128, kind: u8) -> u128 {
	let bits = (w * 8) as u128;
	let c = count.min(255) as u32;
	map(a, 0, n, w, |x, _| {
		if count >= bits {
			match kind {
				2 => (sx(x, w) >> 63) as u64,
				_ => 0,
			}
		} else {
			match kind {
				0 => x << c,
				1 => x >> c,
				_ => (sx(x, w) >> c) as u64,
			}
		}
	})
}

fn pack(a: u128, b: u128, n: usize, w: usize, signed: bool) -> u128 {
	let half = n / w;
	let ow = w / 2;
	let mut r = 0u128;
	for i in 0..half {
		for (k, src) in [a, b].iter().enumerate() {
			let v = sx(get(*src, w, i), w);
			let o = if signed { sat_s(v, ow) } else { sat_u(v, ow) };
			r = put(r, ow, i + k * half, o);
		}
	}
	r
}

fn unpack(a: u128, b: u128, n: usize, w: usize, high: bool) -> u128 {
	let half = n / w / 2;
	let base = if high { half } else { 0 };
	let mut r = 0u128;
	for i in 0..half {
		r = put(r, w, 2 * i, get(a, w, base + i));
		r = put(r, w, 2 * i + 1, get(b, w, base + i));
	}
	r
}

fn horiz(a: u128, b: u128, n: usize, w: usize, f: impl Fn(i64, i64) -> u64) -> u128 {
	let lanes = n / w;
	let half = lanes / 2;
	let mut r = 0u128;
	for i in 0..half {
		r = put(r, w, i, f(sx(get(a, w, 2 * i), w), sx(get(a, w, 2 * i + 1), w)));
		r = put(r, w, i + half, f(sx(get(b, w, 2 * i), w), sx(get(b, w, 2 * i + 1), w)));
	}
	r
}

fn pmovx(b: u128, from: usize, to: usize, signed: bool) -> u128 {
	let mut r = 0u128;
	for i in 0..16 / to {
		let v = get(b, from, i);
		r = put(r, to, i, if signed { sx(v, from) as u64 } else { v });
	}
	r
}

/// Packed integer, shuffle and bitwise operations. None: not an operation of this group.
pub fn binop(m: Mnemonic, a: u128, b: u128, imm: u8, n: usize) -> Option<u128> {
	use Mnemonic::*;
	let r = match m {
		Paddb => map(a, b, n, 1, |x, y| x.wrapping_add(y)),
		Paddw => map(a, b, n, 2, |x, y| x.wrapping_add(y)),
		Paddd => map(a, b, n, 4, |x, y| x.wrapping_add(y)),
		Paddq => map(a, b, n, 8, |x, y| x.wrapping_add(y)),
		Psubb => map(a, b, n, 1, |x, y| x.wrapping_sub(y)),
		Psubw => map(a, b, n, 2, |x, y| x.wrapping_sub(y)),
		Psubd => map(a, b, n, 4, |x, y| x.wrapping_sub(y)),
		Psubq => map(a, b, n, 8, |x, y| x.wrapping_sub(y)),
		Paddsb => map(a, b, n, 1, |x, y| sat_s(sx(x, 1) + sx(y, 1), 1)),
		Paddsw => map(a, b, n, 2, |x, y| sat_s(sx(x, 2) + sx(y, 2), 2)),
		Paddusb => map(a, b, n, 1, |x, y| sat_u(x as i64 + y as i64, 1)),
		Paddusw => map(a, b, n, 2, |x, y| sat_u(x as i64 + y as i64, 2)),
		Psubsb => map(a, b, n, 1, |x, y| sat_s(sx(x, 1) - sx(y, 1), 1)),
		Psubsw => map(a, b, n, 2, |x, y| sat_s(sx(x, 2) - sx(y, 2), 2)),
		Psubusb => map(a, b, n, 1, |x, y| sat_u(x as i64 - y as i64, 1)),
		Psubusw => map(a, b, n, 2, |x, y| sat_u(x as i64 - y as i64, 2)),
		Pmullw => map(a, b, n, 2, |x, y| x.wrapping_mul(y)),
		Pmulhw => map(a, b, n, 2, |x, y| ((sx(x, 2) * sx(y, 2)) >> 16) as u64),
		Pmulhuw => map(a, b, n, 2, |x, y| (x * y) >> 16),
		Pmulld => map(a, b, n, 4, |x, y| x.wrapping_mul(y)),
		Pmuludq => map(a, b, n, 8, |x, y| (x & 0xFFFF_FFFF) * (y & 0xFFFF_FFFF)),
		Pmuldq => map(a, b, n, 8, |x, y| (sx(x, 4) * sx(y, 4)) as u64),
		Pmulhrsw => map(a, b, n, 2, |x, y| ((((sx(x, 2) * sx(y, 2)) >> 14) + 1) >> 1) as u64),
		Pmaddwd => map(a, b, n, 4, |x, y| {
			let p0 = sx(x & 0xFFFF, 2) * sx(y & 0xFFFF, 2);
			let p1 = sx(x >> 16, 2) * sx(y >> 16, 2);
			(p0 + p1) as u64
		}),
		Pmaddubsw => map(a, b, n, 2, |x, y| {
			let p0 = (x & 0xFF) as i64 * sx(y & 0xFF, 1);
			let p1 = (x >> 8) as i64 * sx(y >> 8, 1);
			sat_s(p0 + p1, 2)
		}),
		Pavgb => map(a, b, n, 1, |x, y| (x + y + 1) >> 1),
		Pavgw => map(a, b, n, 2, |x, y| (x + y + 1) >> 1),
		Pminub => map(a, b, n, 1, |x, y| x.min(y)),
		Pmaxub => map(a, b, n, 1, |x, y| x.max(y)),
		Pminuw => map(a, b, n, 2, |x, y| x.min(y)),
		Pmaxuw => map(a, b, n, 2, |x, y| x.max(y)),
		Pminud => map(a, b, n, 4, |x, y| x.min(y)),
		Pmaxud => map(a, b, n, 4, |x, y| x.max(y)),
		Pminsb => map(a, b, n, 1, |x, y| if sx(x, 1) < sx(y, 1) { x } else { y }),
		Pmaxsb => map(a, b, n, 1, |x, y| if sx(x, 1) > sx(y, 1) { x } else { y }),
		Pminsw => map(a, b, n, 2, |x, y| if sx(x, 2) < sx(y, 2) { x } else { y }),
		Pmaxsw => map(a, b, n, 2, |x, y| if sx(x, 2) > sx(y, 2) { x } else { y }),
		Pminsd => map(a, b, n, 4, |x, y| if sx(x, 4) < sx(y, 4) { x } else { y }),
		Pmaxsd => map(a, b, n, 4, |x, y| if sx(x, 4) > sx(y, 4) { x } else { y }),
		Psadbw => map(a, b, n, 8, |x, y| (0..8).map(|i| ((x >> (i * 8)) as u8).abs_diff((y >> (i * 8)) as u8) as u64).sum()),
		Pcmpeqb => map(a, b, n, 1, |x, y| if x == y { 0xFF } else { 0 }),
		Pcmpeqw => map(a, b, n, 2, |x, y| if x == y { 0xFFFF } else { 0 }),
		Pcmpeqd => map(a, b, n, 4, |x, y| if x == y { 0xFFFF_FFFF } else { 0 }),
		Pcmpeqq => map(a, b, n, 8, |x, y| if x == y { u64::MAX } else { 0 }),
		Pcmpgtb => map(a, b, n, 1, |x, y| if sx(x, 1) > sx(y, 1) { 0xFF } else { 0 }),
		Pcmpgtw => map(a, b, n, 2, |x, y| if sx(x, 2) > sx(y, 2) { 0xFFFF } else { 0 }),
		Pcmpgtd => map(a, b, n, 4, |x, y| if sx(x, 4) > sx(y, 4) { 0xFFFF_FFFF } else { 0 }),
		Pcmpgtq => map(a, b, n, 8, |x, y| if (x as i64) > (y as i64) { u64::MAX } else { 0 }),
		Pand | Andps | Andpd => a & b,
		Pandn | Andnps | Andnpd => !a & b,
		Por | Orps | Orpd => a | b,
		Pxor | Xorps | Xorpd => a ^ b,
		Psllw => shift(a, n, 2, trunc(b, 8), 0),
		Pslld => shift(a, n, 4, trunc(b, 8), 0),
		Psllq => shift(a, n, 8, trunc(b, 8), 0),
		Psrlw => shift(a, n, 2, trunc(b, 8), 1),
		Psrld => shift(a, n, 4, trunc(b, 8), 1),
		Psrlq => shift(a, n, 8, trunc(b, 8), 1),
		Psraw => shift(a, n, 2, trunc(b, 8), 2),
		Psrad => shift(a, n, 4, trunc(b, 8), 2),
		Pslldq => {
			if imm > 15 {
				0
			} else {
				a << (imm as u32 * 8)
			}
		}
		Psrldq => {
			if imm > 15 {
				0
			} else {
				a >> (imm as u32 * 8)
			}
		}
		Packsswb => pack(a, b, n, 2, true),
		Packssdw => pack(a, b, n, 4, true),
		Packuswb => pack(a, b, n, 2, false),
		Packusdw => pack(a, b, n, 4, false),
		Punpcklbw => unpack(a, b, n, 1, false),
		Punpcklwd => unpack(a, b, n, 2, false),
		Punpckldq | Unpcklps => unpack(a, b, n, 4, false),
		Punpcklqdq | Unpcklpd => unpack(a, b, n, 8, false),
		Punpckhbw => unpack(a, b, n, 1, true),
		Punpckhwd => unpack(a, b, n, 2, true),
		Punpckhdq | Unpckhps => unpack(a, b, n, 4, true),
		Punpckhqdq | Unpckhpd => unpack(a, b, n, 8, true),
		Pshufb => {
			let (ab, bb) = (bytes(a), bytes(b));
			let mut r = [0u8; 16];
			for i in 0..n {
				r[i] = if bb[i] & 0x80 != 0 { 0 } else { ab[(bb[i] as usize) & (n - 1)] };
			}
			u128::from_le_bytes(r)
		}
		Palignr => {
			let mut cat = [0u8; 32];
			cat[..n].copy_from_slice(&bytes(b)[..n]);
			cat[n..2 * n].copy_from_slice(&bytes(a)[..n]);
			let mut r = [0u8; 16];
			for i in 0..n {
				let k = i + imm as usize;
				r[i] = if k < 2 * n { cat[k] } else { 0 };
			}
			u128::from_le_bytes(r)
		}
		Pabsb => map(0, b, n, 1, |_, y| sx(y, 1).unsigned_abs()),
		Pabsw => map(0, b, n, 2, |_, y| sx(y, 2).unsigned_abs()),
		Pabsd => map(0, b, n, 4, |_, y| sx(y, 4).unsigned_abs()),
		Psignb => map(a, b, n, 1, |x, y| psign(x, y, 1)),
		Psignw => map(a, b, n, 2, |x, y| psign(x, y, 2)),
		Psignd => map(a, b, n, 4, |x, y| psign(x, y, 4)),
		Phaddw => horiz(a, b, n, 2, |x, y| (x + y) as u64),
		Phaddd => horiz(a, b, n, 4, |x, y| (x + y) as u64),
		Phaddsw => horiz(a, b, n, 2, |x, y| sat_s(x + y, 2)),
		Phsubw => horiz(a, b, n, 2, |x, y| (x - y) as u64),
		Phsubd => horiz(a, b, n, 4, |x, y| (x - y) as u64),
		Phsubsw => horiz(a, b, n, 2, |x, y| sat_s(x - y, 2)),
		Pshufw => {
			let mut r = 0u128;
			for i in 0..4 {
				r = put(r, 2, i, get(b, 2, ((imm >> (2 * i)) & 3) as usize));
			}
			r
		}
		Pshufd => {
			let mut r = 0u128;
			for i in 0..4 {
				r = put(r, 4, i, get(b, 4, ((imm >> (2 * i)) & 3) as usize));
			}
			r
		}
		Pshuflw | Pshufhw => {
			let base = if m == Pshufhw { 4 } else { 0 };
			let mut r = b;
			for i in 0..4 {
				r = put(r, 2, base + i, get(b, 2, base + ((imm >> (2 * i)) & 3) as usize));
			}
			r
		}
		Shufps => {
			let mut r = 0u128;
			r = put(r, 4, 0, get(a, 4, (imm & 3) as usize));
			r = put(r, 4, 1, get(a, 4, ((imm >> 2) & 3) as usize));
			r = put(r, 4, 2, get(b, 4, ((imm >> 4) & 3) as usize));
			put(r, 4, 3, get(b, 4, ((imm >> 6) & 3) as usize))
		}
		Shufpd => put(get(a, 8, (imm & 1) as usize) as u128, 8, 1, get(b, 8, ((imm >> 1) & 1) as usize)),
		Movshdup => {
			let (x1, x3) = (get(b, 4, 1), get(b, 4, 3));
			put(put(put(put(0, 4, 0, x1), 4, 1, x1), 4, 2, x3), 4, 3, x3)
		}
		Movsldup => {
			let (x0, x2) = (get(b, 4, 0), get(b, 4, 2));
			put(put(put(put(0, 4, 0, x0), 4, 1, x0), 4, 2, x2), 4, 3, x2)
		}
		Movddup => {
			let lo = get(b, 8, 0);
			put(lo as u128, 8, 1, lo)
		}
		Pmovsxbw => pmovx(b, 1, 2, true),
		Pmovsxbd => pmovx(b, 1, 4, true),
		Pmovsxbq => pmovx(b, 1, 8, true),
		Pmovsxwd => pmovx(b, 2, 4, true),
		Pmovsxwq => pmovx(b, 2, 8, true),
		Pmovsxdq => pmovx(b, 4, 8, true),
		Pmovzxbw => pmovx(b, 1, 2, false),
		Pmovzxbd => pmovx(b, 1, 4, false),
		Pmovzxbq => pmovx(b, 1, 8, false),
		Pmovzxwd => pmovx(b, 2, 4, false),
		Pmovzxwq => pmovx(b, 2, 8, false),
		Pmovzxdq => pmovx(b, 4, 8, false),
		Phminposuw => {
			let (mut best, mut idx) = (get(b, 2, 0), 0);
			for i in 1..8 {
				let v = get(b, 2, i);
				if v < best {
					best = v;
					idx = i;
				}
			}
			best as u128 | ((idx as u128) << 16)
		}
		Mpsadbw => {
			let (ab, bb) = (bytes(a), bytes(b));
			let ao = ((imm >> 2) & 1) as usize * 4;
			let bo = (imm & 3) as usize * 4;
			let mut r = 0u128;
			for i in 0..8 {
				let s: u64 = (0..4).map(|j| ab[ao + i + j].abs_diff(bb[bo + j]) as u64).sum();
				r = put(r, 2, i, s);
			}
			r
		}
		Pblendw => {
			let mut r = a;
			for i in 0..8 {
				if imm & (1 << i) != 0 {
					r = put(r, 2, i, get(b, 2, i));
				}
			}
			r
		}
		Blendps => {
			let mut r = a;
			for i in 0..4 {
				if imm & (1 << i) != 0 {
					r = put(r, 4, i, get(b, 4, i));
				}
			}
			r
		}
		Blendpd => {
			let mut r = a;
			for i in 0..2 {
				if imm & (1 << i) != 0 {
					r = put(r, 8, i, get(b, 8, i));
				}
			}
			r
		}
		_ => return None,
	};
	Some(trunc(r, n))
}

fn psign(x: u64, y: u64, w: usize) -> u64 {
	let s = sx(y, w);
	if s < 0 {
		(sx(x, w).wrapping_neg()) as u64
	} else if s == 0 {
		0
	} else {
		x
	}
}

/// Variable blends: each lane of width `w` comes from `b` when the top bit of the
/// matching mask lane is set.
pub fn blendv(a: u128, b: u128, mask_v: u128, w: usize) -> u128 {
	let mut r = a;
	for i in 0..16 / w {
		if get(mask_v, w, i) >> (w * 8 - 1) != 0 {
			r = put(r, w, i, get(b, w, i));
		}
	}
	r
}
