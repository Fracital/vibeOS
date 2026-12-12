//! AVX, AVX2, FMA3 and F16C in the VEX encoding. A YMM register is XMM (low half) plus
//! `ymmh` (high half); VEX.128 forms write the low half and zero the high one, VEX.256
//! forms work per 128-bit lane wherever the architecture does, so the lane operations of
//! the legacy SSE code (simd::binop, sse::float_op) are reused with the same MXCSR
//! rounding and flags. Only the aligned moves check alignment.

use std::collections::HashMap;
use std::sync::OnceLock;

use iced_x86::{Instruction, Mnemonic, OpKind, Register};

use super::float::{self, Kind, Raw, Rounded, DE, F16, F32, IE, RN, RZ, UE};
use super::sse::{self, commit, Fl};
use super::{fault, gp0, mxcsr_mask, seg_of, simd, unimplemented, xmm_index, FpCtx};
use crate::{vector, Fault, Mode};

/// A YMM value: low and high 128-bit lanes.
type Y = [u128; 2];

/// The legacy SSE mnemonic of a VEX mnemonic (VPADDB to PADDB), from iced's names.
fn legacy(m: Mnemonic) -> Option<Mnemonic> {
	static MAP: OnceLock<HashMap<Mnemonic, Mnemonic>> = OnceLock::new();
	MAP.get_or_init(|| {
		let names: HashMap<String, Mnemonic> = Mnemonic::values().map(|m| (format!("{m:?}"), m)).collect();
		let mut map = HashMap::new();
		for (name, &v) in &names {
			let Some(rest) = name.strip_prefix('V') else { continue };
			let mut c = rest.chars();
			let Some(first) = c.next() else { continue };
			if let Some(&l) = names.get(&format!("{}{}", first.to_ascii_uppercase(), c.as_str())) {
				map.insert(v, l);
			}
		}
		map
	})
	.get(&m)
	.copied()
}

#[derive(Clone, Copy)]
enum FmaKind {
	Madd,
	Msub,
	Nmadd,
	Nmsub,
	Maddsub,
	Msubadd,
}

#[derive(Clone, Copy)]
struct FmaOp {
	kind: FmaKind,
	/// 132, 213 or 231: which operands are multiplied and which is added
	form: u16,
	single: bool,
	scalar: bool,
}

/// VFMADD132PS and the other FMA3 mnemonics, parsed from iced's names.
fn fma_op(m: Mnemonic) -> Option<FmaOp> {
	static MAP: OnceLock<HashMap<Mnemonic, FmaOp>> = OnceLock::new();
	MAP.get_or_init(|| {
		let kinds = [
			("maddsub", FmaKind::Maddsub),
			("msubadd", FmaKind::Msubadd),
			("nmadd", FmaKind::Nmadd),
			("nmsub", FmaKind::Nmsub),
			("madd", FmaKind::Madd),
			("msub", FmaKind::Msub),
		];
		let mut map = HashMap::new();
		for v in Mnemonic::values() {
			let name = format!("{v:?}");
			let Some(rest) = name.strip_prefix("Vf") else { continue };
			let Some(&(k, kind)) = kinds.iter().find(|(k, _)| rest.starts_with(k)) else { continue };
			let rest = &rest[k.len()..];
			if rest.len() != 5 {
				continue;
			}
			let Ok(form) = rest[..3].parse::<u16>() else { continue };
			let (single, scalar) = match &rest[3..] {
				"ps" => (true, false),
				"pd" => (false, false),
				"ss" => (true, true),
				"sd" => (false, true),
				_ => continue,
			};
			if matches!(form, 132 | 213 | 231) {
				map.insert(v, FmaOp { kind, form, single, scalar });
			}
		}
		map
	})
	.get(&m)
	.copied()
}

fn is_imm(k: OpKind) -> bool {
	matches!(k, OpKind::Immediate8 | OpKind::Immediate8_2nd)
}

fn imm8(ins: &Instruction) -> u8 {
	(0..ins.op_count()).find(|&i| is_imm(ins.op_kind(i))).map(|i| ins.immediate(i) as u8).unwrap_or(0)
}

/// VEX.256: a YMM register or a 32-byte memory operand.
fn is_wide(ins: &Instruction) -> bool {
	(0..ins.op_count()).any(|i| match ins.op_kind(i) {
		OpKind::Register => ins.op_register(i).is_ymm(),
		OpKind::Memory => ins.memory_size().size() == 32,
		_ => false,
	})
}

/// Moves whose memory operand must be aligned to its size (#GP otherwise).
fn aligned(m: Mnemonic) -> bool {
	use Mnemonic::*;
	matches!(m, Vmovaps | Vmovapd | Vmovdqa | Vmovntps | Vmovntpd | Vmovntdq | Vmovntdqa)
}

fn mask(n: usize) -> u128 {
	if n >= 16 { u128::MAX } else { (1u128 << (n * 8)) - 1 }
}

/// Element `i` of width `w` bytes across both lanes.
fn get_e(y: Y, w: usize, i: usize) -> u64 {
	let k = 16 / w;
	simd::get(y[i / k], w, i % k)
}

fn put_e(mut y: Y, w: usize, i: usize, v: u64) -> Y {
	let k = 16 / w;
	y[i / k] = simd::put(y[i / k], w, i % k, v);
	y
}

fn rd<C: FpCtx>(x: &mut C, i: u32) -> Result<Y, Fault> {
	let ins = *x.instruction();
	match ins.op_kind(i) {
		OpKind::Register => {
			let r = ins.op_register(i);
			if let Some(n) = xmm_index(r) {
				let f = &x.cpu().fpu;
				return Ok([f.xmm[n], if r.is_ymm() { f.ymmh[n] } else { 0 }]);
			}
			Ok([x.read_operand(i)? as u128, 0])
		}
		OpKind::Memory => {
			let n = ins.memory_size().size();
			if n <= 8 {
				return Ok([x.read_operand(i)? as u128, 0]);
			}
			let a = x.mem_address(n as u64)?;
			if aligned(ins.mnemonic()) && a & (n as u64 - 1) != 0 {
				return Err(gp0(x));
			}
			let mut b = [0u8; 32];
			x.read_bytes_at(a, &mut b[..n])?;
			Ok([u128::from_le_bytes(b[..16].try_into().unwrap()), u128::from_le_bytes(b[16..].try_into().unwrap())])
		}
		_ => Ok([ins.immediate(i) as u128, 0]),
	}
}

/// Writes operand `i`: an XMM destination zeroes bits 255:128, a YMM one takes both lanes.
fn wr<C: FpCtx>(x: &mut C, i: u32, v: Y) -> Result<(), Fault> {
	let ins = *x.instruction();
	match ins.op_kind(i) {
		OpKind::Register => {
			let r = ins.op_register(i);
			if let Some(n) = xmm_index(r) {
				let f = &mut x.cpu().fpu;
				f.xmm[n] = v[0];
				f.ymmh[n] = if r.is_ymm() { v[1] } else { 0 };
				return Ok(());
			}
			x.write_operand(i, v[0] as u64)
		}
		OpKind::Memory => {
			let n = ins.memory_size().size();
			if n <= 8 {
				return x.write_operand(i, v[0] as u64);
			}
			let a = x.mem_address(n as u64)?;
			if aligned(ins.mnemonic()) && a & (n as u64 - 1) != 0 {
				return Err(gp0(x));
			}
			let mut b = [0u8; 32];
			b[..16].copy_from_slice(&v[0].to_le_bytes());
			b[16..].copy_from_slice(&v[1].to_le_bytes());
			x.write_bytes_at(a, &b[..n])
		}
		_ => Err(unimplemented()),
	}
}

fn reg_y<C: FpCtx>(x: &mut C, n: usize) -> Y {
	let f = &x.cpu().fpu;
	[f.xmm[n], f.ymmh[n]]
}

fn set_y<C: FpCtx>(x: &mut C, n: usize, v: Y) {
	let f = &mut x.cpu().fpu;
	f.xmm[n] = v[0];
	f.ymmh[n] = v[1];
}

fn addr_mask<C: FpCtx>(x: &C) -> u64 {
	match x.address_bits() {
		16 => 0xFFFF,
		32 => 0xFFFF_FFFF,
		_ => u64::MAX,
	}
}

pub fn exec<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	use Mnemonic::*;
	let ins = *x.instruction();
	let m = ins.mnemonic();
	let imm = imm8(&ins);
	let wide = is_wide(&ins);
	let lanes = if wide { 2 } else { 1 };
	match m {
		Vzeroupper | Vzeroall => {
			// YMM8-15 are out of reach outside 64-bit mode and keep their contents
			let k = if x.cpu().mode == Mode::Bits64 { 16 } else { 8 };
			let f = &mut x.cpu().fpu;
			for r in 0..k {
				f.ymmh[r] = 0;
				if m == Vzeroall {
					f.xmm[r] = 0;
				}
			}
			Ok(())
		}
		Vldmxcsr => {
			let v = x.read_operand(0)? as u32;
			if v & !mxcsr_mask(x.cpu()) != 0 {
				return Err(gp0(x));
			}
			x.cpu().fpu.mxcsr = v;
			Ok(())
		}
		Vstmxcsr => {
			let v = x.cpu().fpu.mxcsr as u64;
			x.write_operand(0, v)
		}
		Vmovaps | Vmovapd | Vmovdqa | Vmovups | Vmovupd | Vmovdqu | Vlddqu | Vmovntps | Vmovntpd | Vmovntdq | Vmovntdqa => {
			let v = rd(x, 1)?;
			wr(x, 0, v)
		}
		Vmovss | Vmovsd => {
			let w = if m == Vmovss { 4 } else { 8 };
			if ins.op_count() == 3 {
				let a = rd(x, 1)?[0];
				let b = rd(x, 2)?[0];
				return wr(x, 0, [(a & !mask(w)) | (b & mask(w)), 0]);
			}
			let v = rd(x, 1)?[0] & mask(w);
			wr(x, 0, [v, 0])
		}
		Vmovd | Vmovq => {
			let v = rd(x, 1)?[0] & mask(if m == Vmovd { 4 } else { 8 });
			wr(x, 0, [v, 0])
		}
		Vmovlps | Vmovlpd | Vmovhps | Vmovhpd => {
			let high = matches!(m, Vmovhps | Vmovhpd);
			if ins.op_kind(0) == OpKind::Memory {
				let v = rd(x, 1)?[0];
				return wr(x, 0, [if high { v >> 64 } else { v & mask(8) }, 0]);
			}
			let a = rd(x, 1)?[0];
			let b = rd(x, 2)?[0] & mask(8);
			wr(x, 0, [if high { (a & mask(8)) | (b << 64) } else { (a & !mask(8)) | b }, 0])
		}
		Vmovhlps | Vmovlhps => {
			let a = rd(x, 1)?[0];
			let b = rd(x, 2)?[0];
			let r = if m == Vmovhlps { (a & !mask(8)) | (b >> 64) } else { (a & mask(8)) | (b << 64) };
			wr(x, 0, [r, 0])
		}
		Vbroadcastss | Vbroadcastsd | Vbroadcastf128 | Vbroadcasti128 | Vpbroadcastb | Vpbroadcastw | Vpbroadcastd | Vpbroadcastq => {
			let w = match m {
				Vpbroadcastb => 1,
				Vpbroadcastw => 2,
				Vbroadcastss | Vpbroadcastd => 4,
				Vbroadcastsd | Vpbroadcastq => 8,
				_ => 16,
			};
			let v = rd(x, 1)?[0];
			let lane = if w == 16 {
				v
			} else {
				let e = simd::get(v, w, 0);
				(0..16 / w).fold(0, |r, i| simd::put(r, w, i, e))
			};
			wr(x, 0, [lane, if wide { lane } else { 0 }])
		}
		Vinsertf128 | Vinserti128 => {
			let mut a = rd(x, 1)?;
			let b = rd(x, 2)?;
			a[(imm & 1) as usize] = b[0];
			wr(x, 0, a)
		}
		Vextractf128 | Vextracti128 => {
			let a = rd(x, 1)?;
			wr(x, 0, [a[(imm & 1) as usize], 0])
		}
		Vperm2f128 | Vperm2i128 => {
			let a = rd(x, 1)?;
			let b = rd(x, 2)?;
			let src = [a[0], a[1], b[0], b[1]];
			let sel = |c: u8| if c & 8 != 0 { 0 } else { src[(c & 3) as usize] };
			wr(x, 0, [sel(imm), sel(imm >> 4)])
		}
		Vpermq | Vpermpd => {
			let s = rd(x, 1)?;
			let mut r = [0; 2];
			for i in 0..4 {
				r = put_e(r, 8, i, get_e(s, 8, ((imm >> (2 * i)) & 3) as usize));
			}
			wr(x, 0, r)
		}
		Vpermd | Vpermps => {
			let idx = rd(x, 1)?;
			let t = rd(x, 2)?;
			let mut r = [0; 2];
			for i in 0..8 {
				r = put_e(r, 4, i, get_e(t, 4, (get_e(idx, 4, i) & 7) as usize));
			}
			wr(x, 0, r)
		}
		Vpermilps | Vpermilpd => {
			let s = rd(x, 1)?;
			let var = !is_imm(ins.op_kind(2));
			let c = if var { rd(x, 2)? } else { [0; 2] };
			let mut r = [0; 2];
			for l in 0..lanes {
				if m == Vpermilps {
					for j in 0..4 {
						let sel = if var { get_e(c, 4, l * 4 + j) & 3 } else { ((imm >> (2 * j)) & 3) as u64 };
						r = put_e(r, 4, l * 4 + j, simd::get(s[l], 4, sel as usize));
					}
				} else {
					for j in 0..2 {
						let k = l * 2 + j;
						let sel = if var { (get_e(c, 8, k) >> 1) & 1 } else { ((imm >> k) & 1) as u64 };
						r = put_e(r, 8, k, simd::get(s[l], 8, sel as usize));
					}
				}
			}
			wr(x, 0, r)
		}
		Vpblendd => {
			let a = rd(x, 1)?;
			let b = rd(x, 2)?;
			let mut r = a;
			for i in 0..4 * lanes {
				if imm & (1 << i) != 0 {
					r = put_e(r, 4, i, get_e(b, 4, i));
				}
			}
			wr(x, 0, r)
		}
		Vblendvps | Vblendvpd | Vpblendvb => {
			let a = rd(x, 1)?;
			let b = rd(x, 2)?;
			let k = rd(x, 3)?;
			let w = match m {
				Vblendvps => 4,
				Vblendvpd => 8,
				_ => 1,
			};
			let mut r = [0; 2];
			for l in 0..lanes {
				r[l] = simd::blendv(a[l], b[l], k[l], w);
			}
			wr(x, 0, r)
		}
		Vinsertps => {
			let a = rd(x, 1)?[0];
			let b = rd(x, 2)?[0];
			let v = if ins.op_kind(2) == OpKind::Memory { b as u32 as u64 } else { simd::get(b, 4, (imm >> 6) as usize) };
			let mut r = simd::put(a, 4, ((imm >> 4) & 3) as usize, v);
			for i in 0..4 {
				if imm & (1 << i) != 0 {
					r = simd::put(r, 4, i, 0);
				}
			}
			wr(x, 0, [r, 0])
		}
		Vextractps | Vpextrb | Vpextrw | Vpextrd | Vpextrq => {
			let b = rd(x, 1)?[0];
			let (w, k) = match m {
				Vpextrb => (1, 16),
				Vpextrw => (2, 8),
				Vpextrq => (8, 2),
				_ => (4, 4),
			};
			let v = simd::get(b, w, imm as usize % k);
			x.write_operand(0, v)
		}
		Vpinsrb | Vpinsrw | Vpinsrd | Vpinsrq => {
			let a = rd(x, 1)?[0];
			let v = rd(x, 2)?[0] as u64;
			let (w, k) = match m {
				Vpinsrb => (1, 16),
				Vpinsrw => (2, 8),
				Vpinsrq => (8, 2),
				_ => (4, 4),
			};
			wr(x, 0, [simd::put(a, w, imm as usize % k, v), 0])
		}
		Vmovmskps | Vmovmskpd | Vpmovmskb => {
			let b = rd(x, 1)?;
			let w = match m {
				Vmovmskps => 4,
				Vmovmskpd => 8,
				_ => 1,
			};
			let v = (0..(16 / w) * lanes).fold(0u64, |v, i| v | ((get_e(b, w, i) >> (w * 8 - 1)) << i));
			x.write_operand(0, v)
		}
		Vptest | Vtestps | Vtestpd => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			let sel = match m {
				Vtestps => 0x8000_0000_8000_0000_8000_0000_8000_0000u128,
				Vtestpd => 0x8000_0000_0000_0000_8000_0000_0000_0000u128,
				_ => u128::MAX,
			};
			let zf = (0..lanes).all(|l| a[l] & b[l] & sel == 0);
			let cf = (0..lanes).all(|l| !a[l] & b[l] & sel == 0);
			let cpu = x.cpu();
			cpu.rflags = (cpu.rflags & !0x8D5) | if zf { 0x40 } else { 0 } | cf as u64;
			Ok(())
		}
		Vmaskmovps | Vmaskmovpd | Vpmaskmovd | Vpmaskmovq => maskmov(x, m, lanes),
		Vmaskmovdqu => {
			let a = rd(x, 1)?[0];
			let b = rd(x, 2)?[0];
			let abits = match ins.op_kind(0) {
				OpKind::MemorySegDI => 16,
				OpKind::MemorySegEDI => 32,
				_ => 64,
			};
			let off = x.register_get(Register::RDI) & if abits == 64 { u64::MAX } else { (1u64 << abits) - 1 };
			let seg = seg_of(ins.memory_segment());
			let lin = x.linear_address(seg, off, 16)?;
			let (ab, bb) = (a.to_le_bytes(), b.to_le_bytes());
			if x.cpu().amd {
				let mut cur = [0u8; 16];
				x.read_bytes_at(lin, &mut cur)?;
				for i in 0..16 {
					if bb[i] & 0x80 != 0 {
						cur[i] = ab[i];
					}
				}
				return x.write_bytes_at(lin, &cur);
			}
			for i in 0..16 {
				if bb[i] & 0x80 != 0 {
					x.write_bytes_at(lin.wrapping_add(i as u64), &ab[i..i + 1])?;
				}
			}
			Ok(())
		}
		Vpgatherdd | Vpgatherdq | Vpgatherqd | Vpgatherqq | Vgatherdps | Vgatherdpd | Vgatherqps | Vgatherqpd => gather(x, m),
		Vpsllvd | Vpsllvq | Vpsrlvd | Vpsrlvq | Vpsravd => {
			let a = rd(x, 1)?;
			let b = rd(x, 2)?;
			let w = if matches!(m, Vpsllvq | Vpsrlvq) { 8 } else { 4 };
			let bits = (w * 8) as u64;
			let mut r = [0; 2];
			for i in 0..(16 / w) * lanes {
				let (v, c) = (get_e(a, w, i), get_e(b, w, i));
				let res = match m {
					Vpsllvd | Vpsllvq => {
						if c >= bits {
							0
						} else {
							v << c
						}
					}
					Vpsrlvd | Vpsrlvq => {
						if c >= bits {
							0
						} else {
							v >> c
						}
					}
					_ => (simd::sx(v, w) >> c.min(bits - 1)) as u64,
				};
				r = put_e(r, w, i, res);
			}
			wr(x, 0, r)
		}
		Vcvtph2ps | Vcvtps2ph => f16c(x, m, imm, wide),
		Vcvtss2si | Vcvttss2si | Vcvtsd2si | Vcvttsd2si => {
			let single = matches!(m, Vcvtss2si | Vcvttss2si);
			let mut fl = Fl::new(x.cpu().fpu.mxcsr);
			let rc = if matches!(m, Vcvttss2si | Vcvttsd2si) { RZ } else { fl.rc() };
			let b = rd(x, 1)?[0] as u64;
			let bits = (ins.op_register(0).size() * 8) as u32;
			let v = fl.to_int(if single { b & 0xFFFF_FFFF } else { b }, single, rc, bits);
			commit(x, &fl)?;
			x.write_operand(0, v)
		}
		Vcvtsi2ss | Vcvtsi2sd => {
			let single = m == Vcvtsi2ss;
			let mut fl = Fl::new(x.cpu().fpu.mxcsr);
			let a = rd(x, 1)?[0];
			let bits = match ins.op_kind(2) {
				OpKind::Register => ins.op_register(2).size() * 8,
				_ => ins.memory_size().size() * 8,
			};
			let v = rd(x, 2)?[0] as u64;
			let v = if bits == 32 { v as u32 as i32 as i64 } else { v as i64 };
			let r = fl.from_int(v, single);
			commit(x, &fl)?;
			wr(x, 0, [simd::put(a, if single { 4 } else { 8 }, 0, r), 0])
		}
		Vcomiss | Vcomisd | Vucomiss | Vucomisd => {
			let mut fl = Fl::new(x.cpu().fpu.mxcsr);
			let a = rd(x, 0)?[0] as u64;
			let b = rd(x, 1)?[0] as u64;
			let v = sse::comi(m, a, b, &mut fl);
			commit(x, &fl)?;
			let cpu = x.cpu();
			cpu.rflags = (cpu.rflags & !0x8D5) | v;
			Ok(())
		}
		Vcvtpd2ps | Vcvtpd2dq | Vcvttpd2dq => {
			// four doubles from a YMM source narrow into one XMM
			let lm = legacy(m).ok_or_else(unimplemented)?;
			let b = rd(x, 1)?;
			let mut fl = Fl::new(x.cpu().fpu.mxcsr);
			let lo = sse::float_op(lm, 0, b[0], 0, &mut fl).unwrap();
			let hi = if wide { sse::float_op(lm, 0, b[1], 0, &mut fl).unwrap() } else { 0 };
			commit(x, &fl)?;
			wr(x, 0, [lo | (hi << 64), 0])
		}
		_ => {
			if let Some(f) = fma_op(m) {
				return fma(x, f, lanes);
			}
			match legacy(m) {
				Some(lm @ (Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Pcmpistri | Pcmpistrm)) => {
					let a = rd(x, 0)?[0];
					let b = rd(x, 1)?[0];
					sse::string_compare(x, lm, a, b, imm)?;
					if matches!(lm, Pcmpestrm | Pcmpestrm64 | Pcmpistrm) {
						x.cpu().fpu.ymmh[0] = 0;
					}
					Ok(())
				}
				Some(lm) => lane_op(x, lm, imm, lanes),
				None => Err(unimplemented()),
			}
		}
	}
}

/// Packed shifts whose count is one value for every element (an immediate or the low
/// quadword of an XMM operand), the same for both lanes.
fn uniform_shift(m: Mnemonic) -> bool {
	use Mnemonic::*;
	matches!(m, Psllw | Pslld | Psllq | Psrlw | Psrld | Psrlq | Psraw | Psrad)
}

/// Bit offset of the high lane's source elements for the widening forms (VPMOVSXBW
/// ymm, xmm takes source bytes 8-15 for the high lane).
fn widen_shift(m: Mnemonic) -> Option<u32> {
	use Mnemonic::*;
	Some(match m {
		Pmovsxbw | Pmovzxbw | Pmovsxwd | Pmovzxwd | Pmovsxdq | Pmovzxdq | Cvtps2pd | Cvtdq2pd => 64,
		Pmovsxbd | Pmovzxbd | Pmovsxwq | Pmovzxwq => 32,
		Pmovsxbq | Pmovzxbq => 16,
		_ => return None,
	})
}

/// The immediate for lane `l`: the 256-bit blends and SHUFPD give each lane its own bits,
/// VMPSADBW takes bits 5:3 for the high lane.
fn lane_imm(m: Mnemonic, imm: u8, l: usize) -> u8 {
	use Mnemonic::*;
	if l == 0 {
		return imm;
	}
	match m {
		Mpsadbw => imm >> 3,
		Blendps => imm >> 4,
		Blendpd | Shufpd => imm >> 2,
		_ => imm,
	}
}

/// VEX forms of the legacy lane operations: dst = op(src1, src2, imm) per 128-bit lane,
/// or dst = op(src) for the one-source forms.
fn lane_op<C: FpCtx>(x: &mut C, lm: Mnemonic, imm: u8, lanes: usize) -> Result<(), Fault> {
	use Mnemonic::*;
	let ins = *x.instruction();
	let nsrc = (1..ins.op_count()).filter(|&i| !is_imm(ins.op_kind(i))).count();
	let shift_imm = matches!(lm, Psllw | Pslld | Psllq | Psrlw | Psrld | Psrlq | Psraw | Psrad | Pslldq | Psrldq) && is_imm(ins.op_kind(ins.op_count() - 1));
	let (a, b) = if shift_imm {
		(rd(x, 1)?, [imm as u128, 0])
	} else if nsrc >= 2 {
		(rd(x, 1)?, rd(x, 2)?)
	} else {
		([0; 2], rd(x, 1)?)
	};
	let mut fl = Fl::new(x.cpu().fpu.mxcsr);
	let mut r = [0u128; 2];
	for l in 0..lanes {
		let bl = if uniform_shift(lm) {
			b[0]
		} else if let Some(sh) = widen_shift(lm) {
			b[0] >> (sh as usize * l)
		} else {
			b[l]
		};
		let il = lane_imm(lm, imm, l);
		r[l] = match simd::binop(lm, a[l], bl, il, 16) {
			Some(v) => v,
			None => sse::float_op(lm, a[l], bl, il, &mut fl).ok_or_else(unimplemented)?,
		};
	}
	commit(x, &fl)?;
	wr(x, 0, r)
}

fn fma<C: FpCtx>(x: &mut C, f: FmaOp, lanes: usize) -> Result<(), Fault> {
	let o0 = rd(x, 0)?;
	let o1 = rd(x, 1)?;
	let o2 = rd(x, 2)?;
	let w = if f.single { 4 } else { 8 };
	let count = if f.scalar { 1 } else { (16 / w) * lanes };
	// the scalar forms keep the destination's other elements
	let mut r = if f.scalar { [o0[0], 0] } else { [0; 2] };
	let mut fl = Fl::new(x.cpu().fpu.mxcsr);
	for i in 0..count {
		let e = [get_e(o0, w, i), get_e(o1, w, i), get_e(o2, w, i)];
		let abc = match f.form {
			132 => [e[0], e[2], e[1]],
			213 => [e[1], e[0], e[2]],
			_ => [e[1], e[2], e[0]],
		};
		let even = i % 2 == 0;
		let (np, nc) = match f.kind {
			FmaKind::Madd => (false, false),
			FmaKind::Msub => (false, true),
			FmaKind::Nmadd => (true, false),
			FmaKind::Nmsub => (true, true),
			FmaKind::Maddsub => (false, even),
			FmaKind::Msubadd => (false, !even),
		};
		r = put_e(r, w, i, fl.fma(abc, f.single, np, nc, e));
	}
	commit(x, &fl)?;
	wr(x, 0, r)
}

fn f16c<C: FpCtx>(x: &mut C, m: Mnemonic, imm: u8, wide: bool) -> Result<(), Fault> {
	let mut fl = Fl::new(x.cpu().fpu.mxcsr);
	let k = if wide { 8 } else { 4 };
	if m == Mnemonic::Vcvtph2ps {
		let b = rd(x, 1)?[0];
		let mut r = [0u128; 2];
		for i in 0..k {
			// every half is exact in single precision, denormals included
			let (u, _) = float::unpack16((b >> (16 * i)) as u16);
			let v = match u.kind {
				Kind::NaN => {
					if u.is_snan() {
						fl.flags |= IE;
					}
					float::nan32(&u.quiet())
				}
				Kind::Fin => float::pack32(&float::round(Raw::from_unp(&u), F32, RN)),
				_ => float::pack32(&Rounded::special(u)),
			};
			r = put_e(r, 4, i, v as u64);
		}
		commit(x, &fl)?;
		return wr(x, 0, r);
	}
	let s = rd(x, 1)?;
	let rc = if imm & 4 != 0 { fl.rc() } else { imm & 3 };
	let mut r = 0u128;
	for i in 0..k {
		let (u, den) = fl.unp(get_e(s, 4, i), true);
		let h = match u.kind {
			Kind::NaN => {
				if u.is_snan() {
					fl.flags |= IE;
				}
				float::nan16(&u.quiet())
			}
			Kind::Fin => {
				if den {
					fl.flags |= DE;
				}
				// FTZ does not apply: a tiny result is a half denormal
				let q = float::round(Raw::from_unp(&u), F16, rc);
				fl.flags |= q.flags;
				if q.tiny && fl.mx & (1 << 11) == 0 {
					fl.flags |= UE;
				}
				float::pack16(&q)
			}
			_ => float::pack16(&Rounded::special(u)),
		};
		r |= (h as u128) << (16 * i);
	}
	commit(x, &fl)?;
	wr(x, 0, [r, 0])
}

/// VMASKMOV and VPMASKMOV: only the elements whose mask sign bit is set are read or
/// written, so the others cannot fault.
fn maskmov<C: FpCtx>(x: &mut C, m: Mnemonic, lanes: usize) -> Result<(), Fault> {
	use Mnemonic::*;
	let ins = *x.instruction();
	let w = if matches!(m, Vmaskmovps | Vpmaskmovd) { 4 } else { 8 };
	let k = (16 / w) * lanes;
	let seg = seg_of(ins.memory_segment());
	let ea = x.effective_offset();
	let am = addr_mask(x);
	let mk = rd(x, 1)?;
	let on = |i: usize| get_e(mk, w, i) >> (w * 8 - 1) != 0;
	if ins.op_kind(0) == OpKind::Memory {
		let v = rd(x, 2)?;
		for i in (0..k).filter(|&i| on(i)) {
			let lin = x.linear_address(seg, ea.wrapping_add((i * w) as u64) & am, w as u64)?;
			x.write_bytes_at(lin, &get_e(v, w, i).to_le_bytes()[..w])?;
		}
		return Ok(());
	}
	let mut r = [0u128; 2];
	for i in (0..k).filter(|&i| on(i)) {
		let lin = x.linear_address(seg, ea.wrapping_add((i * w) as u64) & am, w as u64)?;
		let mut b = [0u8; 8];
		x.read_bytes_at(lin, &mut b[..w])?;
		r = put_e(r, w, i, u64::from_le_bytes(b));
	}
	wr(x, 0, r)
}

/// AVX2 gathers. Elements complete in order, each clearing its mask element, so a fault
/// leaves the finished ones in the destination and the mask, as on hardware.
fn gather<C: FpCtx>(x: &mut C, m: Mnemonic) -> Result<(), Fault> {
	use Mnemonic::*;
	let ins = *x.instruction();
	let (isz, dsz) = match m {
		Vpgatherdd | Vgatherdps => (4, 4),
		Vpgatherdq | Vgatherdpd => (4, 8),
		Vpgatherqd | Vgatherqps => (8, 4),
		_ => (8, 8),
	};
	let dst = ins.op_register(0);
	let mreg = ins.op_register(2);
	let idx = ins.memory_index();
	let (Some(dn), Some(mn), Some(xn)) = (xmm_index(dst), xmm_index(mreg), xmm_index(idx)) else {
		return Err(fault(vector::UD));
	};
	if dn == mn || dn == xn || mn == xn {
		return Err(fault(vector::UD));
	}
	let dbytes = if dst.is_ymm() { 32 } else { 16 };
	let ibytes = if idx.is_ymm() { 32 } else { 16 };
	let k = (dbytes / dsz).min(ibytes / isz);
	let base = ins.memory_base();
	let bv = if base == Register::None { 0 } else { x.register_get(base) };
	let disp = ins.memory_displacement64();
	let scale = ins.memory_index_scale() as u64;
	let am = addr_mask(x);
	let seg = seg_of(ins.memory_segment());
	let iv = reg_y(x, xn);
	for i in 0..k {
		// a masked-off element still counts as done and has its mask element cleared
		if get_e(reg_y(x, mn), dsz, i) >> (dsz * 8 - 1) == 0 {
			let mm = put_e(reg_y(x, mn), dsz, i, 0);
			set_y(x, mn, mm);
			continue;
		}
		let ix = simd::sx(get_e(iv, isz, i), isz) as u64;
		let off = bv.wrapping_add(ix.wrapping_mul(scale)).wrapping_add(disp) & am;
		let lin = x.linear_address(seg, off, dsz as u64)?;
		let mut b = [0u8; 8];
		x.read_bytes_at(lin, &mut b[..dsz])?;
		let d = put_e(reg_y(x, dn), dsz, i, u64::from_le_bytes(b));
		set_y(x, dn, d);
		let mm = put_e(reg_y(x, mn), dsz, i, 0);
		set_y(x, mn, mm);
	}
	set_y(x, mn, [0; 2]);
	let mut d = reg_y(x, dn);
	if !dst.is_ymm() {
		d[1] = 0;
		d[0] &= mask(k * dsz);
	}
	set_y(x, dn, d);
	Ok(())
}
