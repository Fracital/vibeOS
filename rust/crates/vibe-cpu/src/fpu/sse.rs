//! MMX and SSE through SSE4.2 in the legacy encoding: operand access (XMM, MMX, GPR,
//! memory with the 16-byte alignment rule), data movement, conversions and the scalar and
//! packed float operations with MXCSR rounding, DAZ, FTZ and exception flags.

use std::cmp::Ordering;

use iced_x86::{EncodingKind, Instruction, Mnemonic, OpKind, Register};

use super::float::{self, Kind, Out, Raw, Rounded, Unp, DE, F32, F64, IE, PE, RZ, UE, ZE};
use super::{crypto, fault, gp0, mm_index, mxcsr_mask, simd, unimplemented, xmm_index, FpCtx, CR4_OSXMMEXCPT, MXCSR_MM};
use crate::{vector, Fault};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Loc {
	X(usize),
	M(usize),
	Mem,
	G(Register),
	Imm,
}

pub fn loc(ins: &Instruction, i: u32) -> Loc {
	match ins.op_kind(i) {
		OpKind::Register => {
			let r = ins.op_register(i);
			if let Some(n) = xmm_index(r) {
				Loc::X(n)
			} else if let Some(n) = mm_index(r) {
				Loc::M(n)
			} else {
				Loc::G(r)
			}
		}
		OpKind::Memory => Loc::Mem,
		_ => Loc::Imm,
	}
}

/// Legacy SSE instructions whose 16-byte memory operands need no alignment.
fn unaligned_ok(m: Mnemonic) -> bool {
	use Mnemonic::*;
	matches!(m, Movups | Movupd | Movdqu | Lddqu | Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Pcmpistri | Pcmpistrm)
}

/// A legacy SSE 16-byte operand must be aligned, unless the instruction is an unaligned
/// one or AMD's misaligned SSE mode (MXCSR.MM) is on.
fn must_align<C: FpCtx>(x: &mut C, ins: &Instruction) -> bool {
	let cpu = x.cpu();
	let mm = cpu.amd && cpu.fpu.mxcsr & MXCSR_MM != 0;
	ins.encoding() == EncodingKind::Legacy && !unaligned_ok(ins.mnemonic()) && !mm
}

pub fn rd<C: FpCtx>(x: &mut C, i: u32) -> Result<u128, Fault> {
	let ins = *x.instruction();
	Ok(match loc(&ins, i) {
		Loc::X(n) => x.cpu().fpu.xmm[n],
		Loc::M(n) => x.cpu().fpu.st[n].m as u128,
		Loc::G(_) => x.read_operand(i)? as u128,
		Loc::Imm => ins.immediate(i) as u128,
		Loc::Mem => {
			let n = ins.memory_size().size();
			if n <= 8 {
				return Ok(x.read_operand(i)? as u128);
			}
			let a = x.mem_address(16)?;
			if a & 15 != 0 && must_align(x, &ins) {
				return Err(gp0(x));
			}
			let mut b = [0u8; 16];
			x.read_bytes_at(a, &mut b)?;
			u128::from_le_bytes(b)
		}
	})
}

pub fn wr<C: FpCtx>(x: &mut C, i: u32, v: u128) -> Result<(), Fault> {
	let ins = *x.instruction();
	match loc(&ins, i) {
		Loc::X(n) => x.cpu().fpu.xmm[n] = v,
		Loc::M(n) => {
			let f = &mut x.cpu().fpu;
			f.st[n].m = v as u64;
			f.st[n].se = 0xFFFF;
		}
		Loc::G(_) => x.write_operand(i, v as u64)?,
		Loc::Imm => return Err(unimplemented()),
		Loc::Mem => {
			let n = ins.memory_size().size();
			if n <= 8 {
				return x.write_operand(i, v as u64);
			}
			let a = x.mem_address(16)?;
			if a & 15 != 0 && must_align(x, &ins) {
				return Err(gp0(x));
			}
			x.write_bytes_at(a, &v.to_le_bytes())?;
		}
	}
	Ok(())
}

/// Operand width in bytes of operand `i` (16 for XMM, 8 for MMX).
fn width(ins: &Instruction, i: u32) -> usize {
	match loc(ins, i) {
		Loc::X(_) => 16,
		Loc::M(_) => 8,
		Loc::Mem => ins.memory_size().size(),
		Loc::G(r) => r.size(),
		Loc::Imm => 1,
	}
}

fn imm8(ins: &Instruction) -> u8 {
	for i in 0..ins.op_count() {
		if matches!(ins.op_kind(i), OpKind::Immediate8 | OpKind::Immediate8_2nd) {
			return ins.immediate(i) as u8;
		}
	}
	0
}

fn mask(n: usize) -> u128 {
	if n >= 16 { u128::MAX } else { (1u128 << (n * 8)) - 1 }
}

// ---- float lanes ----

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FOp {
	Add,
	Sub,
	Mul,
	Div,
	Min,
	Max,
}

/// MXCSR state for one instruction: controls in, accumulated exception flags out.
pub struct Fl {
	pub mx: u32,
	pub flags: u8,
}

impl Fl {
	pub fn new(mx: u32) -> Fl {
		Fl { mx, flags: 0 }
	}
	pub fn rc(&self) -> u8 {
		((self.mx >> 13) & 3) as u8
	}
	fn daz(&self) -> bool {
		self.mx & 0x40 != 0
	}

	pub fn unp(&self, bits: u64, single: bool) -> (Unp, bool) {
		let (u, den) = if single { float::unpack32(bits as u32) } else { float::unpack64(bits) };
		if den && self.daz() {
			return (Unp::zero(u.sign), false);
		}
		(u, den)
	}

	pub fn nan(&self, u: &Unp, single: bool) -> u64 {
		if single { float::nan32(u) as u64 } else { float::nan64(u) }
	}

	pub fn default_nan(single: bool) -> u64 {
		if single { 0xFFC0_0000 } else { 0xFFF8_0000_0000_0000 }
	}

	pub fn pack(r: &Rounded, single: bool) -> u64 {
		if single { float::pack32(r) as u64 } else { float::pack64(r) }
	}

	pub fn round(&mut self, r: Raw, single: bool) -> u64 {
		let q = float::round(r, if single { F32 } else { F64 }, self.rc());
		let um = self.mx & (1 << 11) != 0;
		self.flags |= q.flags;
		if q.tiny {
			if !um {
				self.flags |= UE;
			} else if self.mx & 0x8000 != 0 {
				// flush to zero: masked underflow results become signed zeros
				self.flags |= UE | PE;
				return if single { (q.sign as u64) << 31 } else { (q.sign as u64) << 63 };
			}
		}
		Fl::pack(&q, single)
	}

	pub fn fin(&mut self, o: Out, single: bool) -> u64 {
		match o {
			Out::Invalid => {
				self.flags |= IE;
				Fl::default_nan(single)
			}
			Out::DivZero(s) => {
				self.flags |= ZE;
				Fl::pack(&Rounded::special(Unp::inf(s)), single)
			}
			Out::Exact(u) => Fl::pack(&Rounded::special(u), single),
			Out::Raw(r) => self.round(r, single),
		}
	}

	pub fn bin(&mut self, op: FOp, a: u64, b: u64, single: bool) -> u64 {
		let (ua, da) = self.unp(a, single);
		let (ub, db) = self.unp(b, single);
		if matches!(op, FOp::Min | FOp::Max) {
			if ua.is_nan() || ub.is_nan() {
				self.flags |= IE;
				return b;
			}
			if da || db {
				self.flags |= DE;
			}
			// with DAZ a denormal source is returned as the zero it was compared as
			let daz = |bits: u64, u: &Unp| if self.daz() && u.kind == Kind::Zero { if single { bits & 0x8000_0000 } else { bits & (1 << 63) } } else { bits };
			let c = float::compare(&ua, &ub);
			let pick_a = if op == FOp::Min { c == Ordering::Less } else { c == Ordering::Greater };
			return if pick_a { daz(a, &ua) } else { daz(b, &ub) };
		}
		if ua.is_nan() || ub.is_nan() {
			if ua.is_snan() || ub.is_snan() {
				self.flags |= IE;
			}
			let n = if ua.is_nan() { ua } else { ub };
			return self.nan(&n.quiet(), single);
		}
		// a zero divide reports no denormal operand
		if (da || db) && !(op == FOp::Div && ub.kind == Kind::Zero) {
			self.flags |= DE;
		}
		let rc = self.rc();
		let o = match op {
			FOp::Add => float::add(ua, ub, rc),
			FOp::Sub => float::sub(ua, ub, rc),
			FOp::Mul => float::mul(ua, ub),
			_ => float::div(ua, ub),
		};
		self.fin(o, single)
	}

	/// FMA3 element: (a * b) + c with the product negated for FNMADD/FNMSUB and the addend
	/// for FMSUB/FNMSUB. `ops` are the three elements in instruction operand order, which
	/// decides which NaN is returned.
	pub fn fma(&mut self, abc: [u64; 3], single: bool, neg_prod: bool, neg_c: bool, ops: [u64; 3]) -> u64 {
		let (ua, da) = self.unp(abc[0], single);
		let (ub, db) = self.unp(abc[1], single);
		let (uc, dc) = self.unp(abc[2], single);
		if ua.is_nan() || ub.is_nan() || uc.is_nan() {
			let inf_zero = !ua.is_nan() && !ub.is_nan() && matches!((ua.kind, ub.kind), (Kind::Inf, Kind::Zero) | (Kind::Zero, Kind::Inf));
			if ua.is_snan() || ub.is_snan() || uc.is_snan() || inf_zero {
				self.flags |= IE;
			}
			for v in ops {
				let (u, _) = self.unp(v, single);
				if u.is_nan() {
					return self.nan(&u.quiet(), single);
				}
			}
		}
		if da || db || dc {
			self.flags |= DE;
		}
		let a = if neg_prod { ua.neg() } else { ua };
		let c = if neg_c { uc.neg() } else { uc };
		let o = float::fma(a, ub, c, self.rc());
		self.fin(o, single)
	}

	pub fn sqrt(&mut self, b: u64, single: bool) -> u64 {
		let (u, d) = self.unp(b, single);
		if u.is_nan() {
			if u.is_snan() {
				self.flags |= IE;
			}
			return self.nan(&u.quiet(), single);
		}
		if d {
			self.flags |= DE;
		}
		self.fin(float::sqrt(u), single)
	}

	/// Compare predicate 0-31 (the legacy encodings use 0-7).
	pub fn cmp(&mut self, a: u64, b: u64, single: bool, p: u8) -> bool {
		let (ua, da) = self.unp(a, single);
		let (ub, db) = self.unp(b, single);
		let signaling = (0x6666u16 >> (p & 15)) & 1 != 0;
		let signaling = signaling ^ (p & 16 != 0);
		let ord = if ua.is_nan() || ub.is_nan() {
			if ua.is_snan() || ub.is_snan() || signaling {
				self.flags |= IE;
			}
			None
		} else {
			if da || db {
				self.flags |= DE;
			}
			Some(float::compare(&ua, &ub))
		};
		use Ordering::*;
		let (eq, lt, gt, un) = (ord == Some(Equal), ord == Some(Less), ord == Some(Greater), ord.is_none());
		match p & 15 {
			0 => eq,
			1 => lt,
			2 => lt || eq,
			3 => un,
			4 => !eq,
			5 => !lt,
			6 => !(lt || eq),
			7 => !un,
			8 => eq || un,
			9 => lt || un,
			10 => lt || eq || un,
			11 => false,
			12 => !eq && !un,
			13 => gt || eq,
			14 => gt,
			_ => true,
		}
	}

	/// Float to integer with rounding control `rc`: the integer indefinite on overflow or NaN.
	pub fn to_int(&mut self, b: u64, single: bool, rc: u8, bits: u32) -> u64 {
		let (u, _) = self.unp(b, single);
		let (v, inexact) = float::to_i64(&u, rc, bits);
		match v {
			Some(v) => {
				if inexact {
					self.flags |= PE;
				}
				v as u64 & if bits == 64 { u64::MAX } else { (1 << bits) - 1 }
			}
			None => {
				self.flags |= IE;
				1u64 << (bits - 1)
			}
		}
	}

	pub fn from_int(&mut self, v: i64, single: bool) -> u64 {
		match float::from_int(v as i128) {
			None => 0,
			Some(r) => self.round(r, single),
		}
	}

	/// Converts between f32 and f64.
	pub fn convert(&mut self, b: u64, from_single: bool) -> u64 {
		let to_single = !from_single;
		let (u, d) = self.unp(b, from_single);
		match u.kind {
			Kind::NaN => {
				if u.is_snan() {
					self.flags |= IE;
				}
				self.nan(&u.quiet(), to_single)
			}
			Kind::Fin => {
				if d {
					self.flags |= DE;
				}
				self.round(Raw::from_unp(&u), to_single)
			}
			_ => Fl::pack(&Rounded::special(u), to_single),
		}
	}

	pub fn round_int(&mut self, b: u64, single: bool, imm: u8) -> u64 {
		let (u, _) = self.unp(b, single);
		if u.is_nan() {
			if u.is_snan() {
				self.flags |= IE;
			}
			return self.nan(&u.quiet(), single);
		}
		let rc = if imm & 4 != 0 { self.rc() } else { imm & 3 };
		let (v, inexact) = float::round_int(u, rc);
		if inexact && imm & 8 == 0 {
			self.flags |= PE;
		}
		match v.kind {
			Kind::Fin => Fl::pack(&float::round(Raw::from_unp(&v), if single { F32 } else { F64 }, float::RN), single),
			_ => Fl::pack(&Rounded::special(v), single),
		}
	}
}

/// Applies `f` lane by lane (4 singles or 2 doubles); scalar forms touch lane 0 only and
/// keep the rest of `a`.
pub fn lanes(a: u128, b: u128, single: bool, scalar: bool, mut f: impl FnMut(u64, u64) -> u64) -> u128 {
	let w = if single { 4 } else { 8 };
	let n = if scalar { 1 } else { 16 / w };
	let mut r = a;
	for i in 0..n {
		r = simd::put(r, w, i, f(simd::get(a, w, i), simd::get(b, w, i)));
	}
	r
}

/// (operation, single precision, scalar) of the arithmetic float mnemonics.
pub fn fkind(m: Mnemonic) -> Option<(FOp, bool, bool)> {
	use Mnemonic::*;
	Some(match m {
		Addps => (FOp::Add, true, false),
		Addss => (FOp::Add, true, true),
		Addpd => (FOp::Add, false, false),
		Addsd => (FOp::Add, false, true),
		Subps => (FOp::Sub, true, false),
		Subss => (FOp::Sub, true, true),
		Subpd => (FOp::Sub, false, false),
		Subsd => (FOp::Sub, false, true),
		Mulps => (FOp::Mul, true, false),
		Mulss => (FOp::Mul, true, true),
		Mulpd => (FOp::Mul, false, false),
		Mulsd => (FOp::Mul, false, true),
		Divps => (FOp::Div, true, false),
		Divss => (FOp::Div, true, true),
		Divpd => (FOp::Div, false, false),
		Divsd => (FOp::Div, false, true),
		Minps => (FOp::Min, true, false),
		Minss => (FOp::Min, true, true),
		Minpd => (FOp::Min, false, false),
		Minsd => (FOp::Min, false, true),
		Maxps => (FOp::Max, true, false),
		Maxss => (FOp::Max, true, true),
		Maxpd => (FOp::Max, false, false),
		Maxsd => (FOp::Max, false, true),
		_ => return None,
	})
}

/// Commits MXCSR flags; an unmasked exception raises #XM (or #UD without CR4.OSXMMEXCPT)
/// and the destination is left unchanged.
pub fn commit<C: FpCtx>(x: &mut C, fl: &Fl) -> Result<(), Fault> {
	let cpu = x.cpu();
	cpu.fpu.mxcsr |= fl.flags as u32;
	let masks = (cpu.fpu.mxcsr >> 7) as u8 & 0x3F;
	if fl.flags & !masks & 0x3F != 0 {
		let v = if cpu.sys.cr4 & CR4_OSXMMEXCPT != 0 { vector::XM } else { vector::UD };
		return Err(fault(v));
	}
	Ok(())
}

pub fn exec<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	let ins = *x.instruction();
	let uses_mm = (0..ins.op_count()).any(|i| ins.op_kind(i) == OpKind::Register && ins.op_register(i).is_mm());
	exec_inner(x, &ins)?;
	if uses_mm {
		// any MMX instruction resets TOP and marks every x87 register valid
		let f = &mut x.cpu().fpu;
		f.top = 0;
		f.tag = 0;
	}
	Ok(())
}

fn exec_inner<C: FpCtx>(x: &mut C, ins: &Instruction) -> Result<(), Fault> {
	use Mnemonic::*;
	let m = ins.mnemonic();
	let imm = imm8(ins);
	let nops = ins.op_count();
	let n = width(ins, 0).min(16);
	match m {
		Emms => {
			x.cpu().fpu.tag = 0xFFFF;
			return Ok(());
		}
		Ldmxcsr => {
			let v = x.read_operand(0)? as u32;
			if v & !mxcsr_mask(x.cpu()) != 0 {
				return Err(gp0(x));
			}
			x.cpu().fpu.mxcsr = v;
			return Ok(());
		}
		Stmxcsr => {
			let v = x.cpu().fpu.mxcsr as u64;
			return x.write_operand(0, v);
		}
		Movnti => {
			let v = x.read_operand(1)?;
			return x.write_operand(0, v);
		}
		Extrq | Insertq | Movntss | Movntsd => return Err(fault(vector::UD)),
		_ => {}
	}
	if let Some(r) = moves(x, ins, m)? {
		return r;
	}
	// packed integer, shuffles and bitwise ops: dst = op(dst, src, imm)
	if nops >= 1 {
		let src_i = if nops >= 2 { 1 } else { 0 };
		if simd::binop(m, 0, 0, 0, 16).is_some() || simd::binop(m, 0, 0, 0, 8).is_some() {
			let a = rd(x, 0)?;
			let b = rd(x, src_i)?;
			let r = simd::binop(m, a, b, imm, n).unwrap();
			return wr(x, 0, r);
		}
	}
	let mx = x.cpu().fpu.mxcsr;
	let mut fl = Fl::new(mx);
	if is_float_op(m) {
		let a = rd(x, 0)?;
		let b = rd(x, 1)?;
		// the legacy compares take predicates 0-7 only
		let imm = if matches!(m, Cmpps | Cmpss | Cmppd | Cmpsd) { imm & 7 } else { imm };
		let r = float_op(m, a, b, imm, &mut fl).unwrap();
		commit(x, &fl)?;
		return wr(x, 0, r);
	}
	let r: u128 = match m {
		Comiss | Comisd | Ucomiss | Ucomisd => {
			let a = rd(x, 0)? as u64;
			let b = rd(x, 1)? as u64;
			let v = comi(m, a, b, &mut fl);
			commit(x, &fl)?;
			let cpu = x.cpu();
			cpu.rflags = (cpu.rflags & !0x8D5) | v;
			return Ok(());
		}
		Cvtsi2ss | Cvtsi2sd => {
			let single = m == Cvtsi2ss;
			let a = rd(x, 0)?;
			let bits = width(ins, 1) * 8;
			let v = rd(x, 1)? as u64;
			let v = if bits == 32 { v as u32 as i32 as i64 } else { v as i64 };
			let r = fl.from_int(v, single);
			simd::put(a, if single { 4 } else { 8 }, 0, r)
		}
		Cvtss2si | Cvttss2si | Cvtsd2si | Cvttsd2si => {
			let single = matches!(m, Cvtss2si | Cvttss2si);
			let rc = if matches!(m, Cvttss2si | Cvttsd2si) { RZ } else { fl.rc() };
			let b = rd(x, 1)? as u64;
			let bits = (width(ins, 0) * 8) as u32;
			let v = fl.to_int(if single { b & 0xFFFF_FFFF } else { b }, single, rc, bits);
			commit(x, &fl)?;
			return x.write_operand(0, v);
		}
		Blendvps | Blendvpd | Pblendvb => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			let w = match m {
				Blendvps => 4,
				Blendvpd => 8,
				_ => 1,
			};
			let mask_v = x.cpu().fpu.xmm[0];
			simd::blendv(a, b, mask_v, w)
		}
		Insertps => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			let v = if loc(ins, 1) == Loc::Mem { b as u32 as u64 } else { simd::get(b, 4, (imm >> 6) as usize) };
			let mut r = simd::put(a, 4, ((imm >> 4) & 3) as usize, v);
			for i in 0..4 {
				if imm & (1 << i) != 0 {
					r = simd::put(r, 4, i, 0);
				}
			}
			r
		}
		Extractps | Pextrb | Pextrw | Pextrd | Pextrq => {
			let b = rd(x, 1)?;
			let (w, k) = match m {
				Pextrb => (1, 16),
				Pextrw => (2, if matches!(loc(ins, 1), Loc::X(_)) { 8 } else { 4 }),
				Pextrq => (8, 2),
				_ => (4, 4),
			};
			let v = simd::get(b, w, imm as usize % k);
			return x.write_operand(0, v);
		}
		Pinsrb | Pinsrw | Pinsrd | Pinsrq => {
			let a = rd(x, 0)?;
			let v = rd(x, 1)? as u64;
			let (w, k) = match m {
				Pinsrb => (1, 16),
				Pinsrw => (2, n / 2),
				Pinsrq => (8, 2),
				_ => (4, 4),
			};
			simd::put(a, w, imm as usize % k, v)
		}
		Ptest => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			let zf = if a & b == 0 { 0x40 } else { 0 };
			let cf = if !a & b == 0 { 1 } else { 0 };
			let cpu = x.cpu();
			cpu.rflags = (cpu.rflags & !0x8D5) | zf | cf;
			return Ok(());
		}
		Movmskps | Movmskpd | Pmovmskb => {
			let b = rd(x, 1)?;
			let (w, k) = match m {
				Movmskps => (4, 4),
				Movmskpd => (8, 2),
				_ => (1, width(ins, 1)),
			};
			let mut v = 0u64;
			for i in 0..k {
				v |= (simd::get(b, w, i) >> (w * 8 - 1)) << i;
			}
			return x.write_operand(0, v);
		}
		Maskmovq | Maskmovdqu => {
			let a = rd(x, 1)?;
			let b = rd(x, 2)?;
			let k = width(ins, 1);
			let abits = match ins.op_kind(0) {
				OpKind::MemorySegDI => 16,
				OpKind::MemorySegEDI => 32,
				_ => 64,
			};
			let off = x.register_get(Register::RDI) & if abits == 64 { u64::MAX } else { (1u64 << abits) - 1 };
			let seg = super::seg_of(ins.memory_segment());
			let lin = x.linear_address(seg, off, k as u64)?;
			let (ab, bb) = (a.to_le_bytes(), b.to_le_bytes());
			if x.cpu().amd {
				// AMD stores the whole operand, unselected bytes rewritten unchanged, so the
				// access faults even with an all-zero mask
				let mut cur = [0u8; 16];
				x.read_bytes_at(lin, &mut cur[..k])?;
				for i in 0..k {
					if bb[i] & 0x80 != 0 {
						cur[i] = ab[i];
					}
				}
				return x.write_bytes_at(lin, &cur[..k]);
			}
			for i in 0..k {
				if bb[i] & 0x80 != 0 {
					x.write_bytes_at(lin.wrapping_add(i as u64), &ab[i..i + 1])?;
				}
			}
			return Ok(());
		}
		Sha1rnds4 | Sha1nexte | Sha1msg1 | Sha1msg2 | Sha256rnds2 | Sha256msg1 | Sha256msg2 => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			let k = x.cpu().fpu.xmm[0];
			crypto::sha(m, a, b, imm, k)
		}
		Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Pcmpistri | Pcmpistrm => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			return string_compare(x, m, a, b, imm);
		}
		_ => return Err(unimplemented()),
	};
	commit(x, &fl)?;
	wr(x, 0, r)
}

/// Mnemonics [`float_op`] computes.
pub fn is_float_op(m: Mnemonic) -> bool {
	use Mnemonic::*;
	fkind(m).is_some()
		|| matches!(
			m,
			Sqrtps | Sqrtss | Sqrtpd | Sqrtsd | Rcpps | Rcpss | Rsqrtps | Rsqrtss | Cmpps | Cmpss | Cmppd | Cmpsd | Addsubps | Addsubpd
				| Haddps | Haddpd | Hsubps | Hsubpd | Dpps | Dppd | Roundps | Roundpd | Roundss | Roundsd | Cvtss2sd | Cvtsd2ss
				| Cvtps2pd | Cvtpd2ps | Cvtdq2ps | Cvtdq2pd | Cvtpi2pd | Cvtpi2ps | Cvtps2dq | Cvttps2dq | Cvtps2pi | Cvttps2pi
				| Cvtpd2dq | Cvttpd2dq | Cvtpd2pi | Cvttpd2pi | Pclmulqdq | Aesenc | Aesenclast | Aesdec | Aesdeclast | Aesimc
				| Aeskeygenassist
		)
}

/// The float arithmetic, compare, conversion and crypto operations of one 128-bit lane, as
/// functions of the destination (first source) `a`, the source `b` and the immediate, with
/// MXCSR flags collected in `fl`. Shared by the legacy and VEX encodings; None for other
/// mnemonics.
pub fn float_op(m: Mnemonic, a: u128, b: u128, imm: u8, fl: &mut Fl) -> Option<u128> {
	use Mnemonic::*;
	if let Some((op, single, scalar)) = fkind(m) {
		return Some(lanes(a, b, single, scalar, |p, q| fl.bin(op, p, q, single)));
	}
	let to_i32 = |q: u64| q as u32 as i32 as i64;
	Some(match m {
		Sqrtps | Sqrtss | Sqrtpd | Sqrtsd => {
			let (single, scalar) = (matches!(m, Sqrtps | Sqrtss), matches!(m, Sqrtss | Sqrtsd));
			lanes(a, b, single, scalar, |_, q| fl.sqrt(q, single))
		}
		Rcpps | Rcpss | Rsqrtps | Rsqrtss => {
			let scalar = matches!(m, Rcpss | Rsqrtss);
			let rsq = matches!(m, Rsqrtps | Rsqrtss);
			lanes(a, b, true, scalar, |_, q| approx(q as u32, rsq) as u64)
		}
		Cmpps | Cmpss | Cmppd | Cmpsd => {
			let (single, scalar) = (matches!(m, Cmpps | Cmpss), matches!(m, Cmpss | Cmpsd));
			let ones = if single { 0xFFFF_FFFF } else { u64::MAX };
			lanes(a, b, single, scalar, |p, q| if fl.cmp(p, q, single, imm & 31) { ones } else { 0 })
		}
		Addsubps | Addsubpd | Haddps | Haddpd | Hsubps | Hsubpd => {
			let single = matches!(m, Addsubps | Haddps | Hsubps);
			let w = if single { 4 } else { 8 };
			let k = 16 / w;
			let mut r = 0u128;
			for i in 0..k {
				let v = match m {
					Addsubps | Addsubpd => {
						let op = if i % 2 == 0 { FOp::Sub } else { FOp::Add };
						fl.bin(op, simd::get(a, w, i), simd::get(b, w, i), single)
					}
					_ => {
						let src = if i < k / 2 { a } else { b };
						let j = (i % (k / 2)) * 2;
						let op = if matches!(m, Haddps | Haddpd) { FOp::Add } else { FOp::Sub };
						fl.bin(op, simd::get(src, w, j), simd::get(src, w, j + 1), single)
					}
				};
				r = simd::put(r, w, i, v);
			}
			r
		}
		Dpps | Dppd => {
			let single = m == Dpps;
			let w = if single { 4 } else { 8 };
			let k = 16 / w;
			let mut t = [0u64; 4];
			for (i, ti) in t.iter_mut().enumerate().take(k) {
				*ti = if imm & (0x10 << i) != 0 { fl.bin(FOp::Mul, simd::get(a, w, i), simd::get(b, w, i), single) } else { 0 };
			}
			let sum = if single {
				let s1 = fl.bin(FOp::Add, t[0], t[1], true);
				let s2 = fl.bin(FOp::Add, t[2], t[3], true);
				fl.bin(FOp::Add, s1, s2, true)
			} else {
				fl.bin(FOp::Add, t[0], t[1], false)
			};
			let mut r = 0u128;
			for i in 0..k {
				if imm & (1 << i) != 0 {
					r = simd::put(r, w, i, sum);
				}
			}
			r
		}
		Roundps | Roundpd | Roundss | Roundsd => {
			let (single, scalar) = (matches!(m, Roundps | Roundss), matches!(m, Roundss | Roundsd));
			let base = if scalar { a } else { b };
			lanes(base, b, single, scalar, |_, q| fl.round_int(q, single, imm))
		}
		Cvtss2sd | Cvtsd2ss => {
			let from_single = m == Cvtss2sd;
			let b = b as u64;
			let v = fl.convert(if from_single { b & 0xFFFF_FFFF } else { b }, from_single);
			simd::put(a, if from_single { 8 } else { 4 }, 0, v)
		}
		Cvtps2pd => {
			let lo = fl.convert(simd::get(b, 4, 0), true);
			let hi = fl.convert(simd::get(b, 4, 1), true);
			lo as u128 | (hi as u128) << 64
		}
		Cvtpd2ps => {
			let lo = fl.convert(simd::get(b, 8, 0), false);
			let hi = fl.convert(simd::get(b, 8, 1), false);
			lo as u128 | (hi as u128) << 32
		}
		Cvtdq2ps => lanes(0, b, true, false, |_, q| fl.from_int(to_i32(q), true)),
		Cvtdq2pd | Cvtpi2pd => {
			let lo = fl.from_int(to_i32(simd::get(b, 4, 0)), false);
			let hi = fl.from_int(to_i32(simd::get(b, 4, 1)), false);
			lo as u128 | (hi as u128) << 64
		}
		Cvtpi2ps => {
			let lo = fl.from_int(to_i32(simd::get(b, 4, 0)), true);
			let hi = fl.from_int(to_i32(simd::get(b, 4, 1)), true);
			simd::put(simd::put(a, 4, 0, lo), 4, 1, hi)
		}
		Cvtps2dq | Cvttps2dq | Cvtps2pi | Cvttps2pi => {
			let rc = if matches!(m, Cvttps2dq | Cvttps2pi) { RZ } else { fl.rc() };
			let k = if matches!(m, Cvtps2dq | Cvttps2dq) { 4 } else { 2 };
			let mut r = 0u128;
			for i in 0..k {
				r = simd::put(r, 4, i, fl.to_int(simd::get(b, 4, i), true, rc, 32));
			}
			r
		}
		Cvtpd2dq | Cvttpd2dq | Cvtpd2pi | Cvttpd2pi => {
			let rc = if matches!(m, Cvttpd2dq | Cvttpd2pi) { RZ } else { fl.rc() };
			let lo = fl.to_int(simd::get(b, 8, 0), false, rc, 32);
			let hi = fl.to_int(simd::get(b, 8, 1), false, rc, 32);
			lo as u128 | (hi as u128) << 32
		}
		Pclmulqdq => crypto::clmul(a, b, imm),
		Aesenc | Aesenclast | Aesdec | Aesdeclast | Aesimc | Aeskeygenassist => crypto::aes(m, a, b, imm)?,
		_ => return None,
	})
}

/// COMISS, UCOMISS, COMISD and UCOMISD: the ZF, PF and CF result.
pub fn comi(m: Mnemonic, a: u64, b: u64, fl: &mut Fl) -> u64 {
	use Mnemonic::*;
	let single = matches!(m, Comiss | Ucomiss | Vcomiss | Vucomiss);
	let (ua, da) = fl.unp(a, single);
	let (ub, db) = fl.unp(b, single);
	let quiet = matches!(m, Ucomiss | Ucomisd | Vucomiss | Vucomisd);
	if ua.is_nan() || ub.is_nan() {
		if !quiet || ua.is_snan() || ub.is_snan() {
			fl.flags |= IE;
		}
		return 0x45;
	}
	if da || db {
		fl.flags |= DE;
	}
	match float::compare(&ua, &ub) {
		Ordering::Less => 1,
		Ordering::Equal => 0x40,
		Ordering::Greater => 0,
	}
}

pub(crate) fn string_compare<C: FpCtx>(x: &mut C, m: Mnemonic, a: u128, b: u128, imm: u8) -> Result<(), Fault> {
	use Mnemonic::*;
	let explicit = matches!(m, Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64);
	let n = if imm & 1 != 0 { 8 } else { 16 };
	let wide = matches!(m, Pcmpestri64 | Pcmpestrm64);
	let len = |v: u64| -> usize {
		let s = if wide { v as i64 } else { v as u32 as i32 as i64 };
		(s.unsigned_abs() as usize).min(n)
	};
	let (la, lb) = if explicit { (Some(len(x.register_get(Register::RAX))), Some(len(x.register_get(Register::RDX)))) } else { (None, None) };
	let s = crypto::pcmpstr(a, b, imm, la, lb);
	let mut fl = 0u64;
	if s.res != 0 {
		fl |= 1;
	}
	if s.lb < s.n {
		fl |= 0x40;
	}
	if s.la < s.n {
		fl |= 0x80;
	}
	if s.res & 1 != 0 {
		fl |= 0x800;
	}
	if matches!(m, Pcmpestri | Pcmpestri64 | Pcmpistri) {
		let idx = if s.res == 0 {
			s.n as u64
		} else if imm & 0x40 != 0 {
			31 - s.res.leading_zeros() as u64
		} else {
			s.res.trailing_zeros() as u64
		};
		x.register_set(Register::ECX, idx);
	} else {
		let v = if imm & 0x40 != 0 {
			let w = 16 / s.n;
			let mut r = 0u128;
			for i in 0..s.n {
				if s.res & (1 << i) != 0 {
					r = simd::put(r, w, i, u64::MAX);
				}
			}
			r
		} else {
			s.res as u128
		};
		x.cpu().fpu.xmm[0] = v;
	}
	let cpu = x.cpu();
	cpu.rflags = (cpu.rflags & !0x8D5) | fl;
	Ok(())
}

/// RCPPS/RSQRTPS: the exact reciprocal (square root) rounded to single precision, which is
/// within the architectural 1.5 * 2^-12 relative error.
fn approx(b: u32, rsq: bool) -> u32 {
	let v = f32::from_bits(b);
	let sign = b & 0x8000_0000;
	if v.is_nan() {
		return b | 0x0040_0000;
	}
	// denormal inputs count as zero
	if b & 0x7F80_0000 == 0 {
		return if rsq && sign != 0 { 0xFF80_0000 } else { sign | 0x7F80_0000 };
	}
	if rsq {
		if sign != 0 {
			return 0xFFC0_0000;
		}
		return ((1.0 / (v as f64).sqrt()) as f32).to_bits();
	}
	let r = (1.0 / v as f64) as f32;
	// results too small for a normal single flush to zero
	if r.to_bits() & 0x7F80_0000 == 0 { sign } else { r.to_bits() }
}

/// Data movement. Some(result) when the mnemonic is a move.
fn moves<C: FpCtx>(x: &mut C, ins: &Instruction, m: Mnemonic) -> Result<Option<Result<(), Fault>>, Fault> {
	use Mnemonic::*;
	let dst = loc(ins, 0);
	let src = loc(ins, 1);
	let r = match m {
		Movd | Movq => {
			let sz = if m == Movd { 4 } else { 8 };
			let v = rd(x, 1)? & mask(sz);
			wr(x, 0, v)
		}
		Movdqa | Movdqu | Movaps | Movups | Movapd | Movupd | Lddqu | Movntdq | Movntps | Movntpd | Movntdqa | Movntq => {
			let v = rd(x, 1)?;
			wr(x, 0, v)
		}
		Movq2dq => {
			let v = rd(x, 1)? & mask(8);
			wr(x, 0, v)
		}
		Movdq2q => {
			let v = rd(x, 1)? & mask(8);
			wr(x, 0, v)
		}
		Movss | Movsd => {
			let w = if m == Movss { 4 } else { 8 };
			let v = rd(x, 1)? & mask(w);
			match (dst, src) {
				(Loc::X(_), Loc::X(_)) => {
					let a = rd(x, 0)?;
					wr(x, 0, (a & !mask(w)) | v)
				}
				_ => wr(x, 0, v),
			}
		}
		Movlps | Movlpd | Movhps | Movhpd => {
			let high = matches!(m, Movhps | Movhpd);
			if dst == Loc::Mem {
				let v = rd(x, 1)?;
				wr(x, 0, if high { v >> 64 } else { v & mask(8) })
			} else {
				let a = rd(x, 0)?;
				let v = rd(x, 1)? & mask(8);
				wr(x, 0, if high { (a & mask(8)) | (v << 64) } else { (a & !mask(8)) | v })
			}
		}
		Movhlps => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			wr(x, 0, (a & !mask(8)) | (b >> 64))
		}
		Movlhps => {
			let a = rd(x, 0)?;
			let b = rd(x, 1)?;
			wr(x, 0, (a & mask(8)) | (b << 64))
		}
		_ => return Ok(None),
	};
	Ok(Some(r))
}
