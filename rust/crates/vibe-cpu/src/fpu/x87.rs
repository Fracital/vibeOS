//! The x87 unit: register stack, tags, status flags and every arithmetic, transfer,
//! compare and transcendental instruction. The environment and state images (FNSTENV,
//! FNSAVE and the FXSAVE/XSAVE x87 area) live in save.rs.

use std::cmp::Ordering;

use iced_x86::{MemorySize, Mnemonic, OpKind, Register};

use super::float::{self, Fmt, Kind, Out, Raw, Unp, DE, F32, F64, F80, IE, PE, RN, RZ, UE, ZE};
use super::{seg_of, unimplemented, FpCtx, Fpu, Reg};
use crate::Fault;

pub const C0: u16 = 0x0100;
pub const C1: u16 = 0x0200;
pub const C2: u16 = 0x0400;
pub const C3: u16 = 0x4000;
pub const SF: u16 = 0x0040;
pub const ES: u16 = 0x0080;
pub const BUSY: u16 = 0x8000;

const INDEFINITE: Reg = Reg { m: 0xC000_0000_0000_0000, se: 0xFFFF };

/// Control instructions: they neither wait for pending exceptions nor update the x87
/// instruction and data pointers.
pub fn is_control(m: Mnemonic) -> bool {
	use Mnemonic::*;
	matches!(
		m,
		Fninit | Finit | Fnclex | Fclex | Fnstsw | Fstsw | Fnstcw | Fstcw | Fldcw | Fnstenv | Fstenv | Fldenv | Fnsave | Fsave | Frstor | Fnsetpm
			| Fsetpm | Fneni | Feni | Fndisi | Fdisi
	)
}

impl Reg {
	pub fn unpack(&self) -> (Unp, bool, bool) {
		float::unpack80(self.m, self.se)
	}

	pub fn from_unp(u: &Unp) -> Reg {
		let (m, se) = float::exact80(u);
		Reg { m, se }
	}

	/// Tag class: 0 valid, 1 zero, 2 special (NaN, infinity, denormal, unsupported).
	pub fn class(&self) -> u16 {
		let e = self.se & 0x7FFF;
		if e == 0 && self.m == 0 {
			1
		} else if e == 0 || e == 0x7FFF || self.m >> 63 == 0 {
			2
		} else {
			0
		}
	}
}

impl Fpu {
	pub fn phys(&self, i: usize) -> usize {
		(self.top as usize + i) & 7
	}

	pub fn tag_of(&self, p: usize) -> u16 {
		(self.tag >> (2 * p)) & 3
	}

	pub fn set_tag(&mut self, p: usize, t: u16) {
		self.tag = (self.tag & !(3 << (2 * p))) | ((t & 3) << (2 * p));
	}

	pub fn empty(&self, i: usize) -> bool {
		self.tag_of(self.phys(i)) == 3
	}

	pub fn get(&self, i: usize) -> Reg {
		self.st[self.phys(i)]
	}

	pub fn set(&mut self, i: usize, r: Reg) {
		let p = self.phys(i);
		self.st[p] = r;
		self.set_tag(p, r.class());
	}

	pub fn push(&mut self, r: Reg) {
		self.top = self.top.wrapping_sub(1) & 7;
		self.set(0, r);
	}

	pub fn pop(&mut self) {
		let p = self.phys(0);
		self.set_tag(p, 3);
		self.top = (self.top + 1) & 7;
	}

	pub fn rc(&self) -> u8 {
		((self.cw >> 10) & 3) as u8
	}

	pub fn fmt(&self) -> Fmt {
		Fmt::x87((self.cw >> 8) & 3)
	}

	pub fn unmasked(&self, f: u8) -> bool {
		f & !(self.cw as u8) & 0x3F != 0
	}

	/// Sets exception flags; an unmasked one also sets the summary and busy bits.
	pub fn raise(&mut self, f: u8) {
		self.sw |= f as u16 & 0x7F;
		self.update_es();
	}

	pub fn update_es(&mut self) {
		if self.sw & 0x3F & !(self.cw & 0x3F) != 0 {
			self.sw |= ES | BUSY;
		} else {
			self.sw &= !(ES | BUSY);
		}
	}

	fn set_c1(&mut self, on: bool) {
		self.sw = (self.sw & !C1) | if on { C1 } else { 0 };
	}

	fn set_cc(&mut self, c3: bool, c2: bool, c1: bool, c0: bool) {
		self.sw &= !(C3 | C2 | C1 | C0);
		self.sw |= if c3 { C3 } else { 0 } | if c2 { C2 } else { 0 } | if c1 { C1 } else { 0 } | if c0 { C0 } else { 0 };
	}

	/// Stack underflow: reading an empty register. Returns true when the masked response
	/// (store the indefinite) applies.
	pub fn underflow(&mut self) -> bool {
		self.set_c1(false);
		self.raise(IE | SF as u8);
		self.cw & 1 != 0
	}

	pub fn overflow(&mut self) -> bool {
		self.set_c1(true);
		self.raise(IE | SF as u8);
		self.cw & 1 != 0
	}

	pub fn abridged_tag(&self) -> u8 {
		(0..8).fold(0u8, |a, p| if self.tag_of(p) != 3 { a | (1 << p) } else { a })
	}

	/// Loads an abridged (FXSAVE) tag byte; non-empty registers get the class of their
	/// contents, as the full tag word FNSTENV stores is recomputed by the hardware too.
	pub fn set_abridged_tag(&mut self, ftw: u8) {
		for p in 0..8 {
			let t = if ftw & (1 << p) != 0 { self.st[p].class() } else { 3 };
			self.set_tag(p, t);
		}
	}

	/// Full tag word with classes recomputed from the register contents.
	pub fn full_tag(&self) -> u16 {
		let mut t = 0u16;
		for p in 0..8 {
			let c = if self.tag_of(p) == 3 { 3 } else { self.st[p].class() };
			t |= c << (2 * p);
		}
		t
	}

	/// Loads a full tag word: only empty versus non-empty is kept.
	pub fn set_full_tag(&mut self, t: u16) {
		for p in 0..8 {
			let c = if (t >> (2 * p)) & 3 == 3 { 3 } else { self.st[p].class() };
			self.set_tag(p, c);
		}
	}

	/// Rounds an exact result to the precision control: (register, flags, rounded up).
	fn finish(&self, o: Out) -> (Reg, u8, bool) {
		match o {
			Out::Invalid => (INDEFINITE, IE, false),
			Out::DivZero(s) => (Reg::from_unp(&Unp::inf(s)), ZE, false),
			Out::Exact(u) => (Reg::from_unp(&u), 0, false),
			Out::Raw(r) => self.round80(r),
		}
	}

	fn round80(&self, r: Raw) -> (Reg, u8, bool) {
		self.round_to(r, self.fmt())
	}

	/// Rounds to 64 bits whatever the precision control, which only governs the basic
	/// arithmetic instructions and FSQRT.
	fn round_full(&self, r: Raw) -> (Reg, u8, bool) {
		self.round_to(r, F80)
	}

	fn round_to(&self, r: Raw, fmt: Fmt) -> (Reg, u8, bool) {
		let q = float::round(r, fmt, self.rc());
		let mut flags = q.flags;
		if q.tiny && self.cw & UE as u16 == 0 {
			flags |= UE;
		}
		let (m, se) = float::pack80(&q);
		(Reg { m, se }, flags, q.up)
	}

	/// Commits a computed result's flags. Returns false when an unmasked invalid, zero
	/// divide or denormal exception leaves the destination unchanged.
	fn commit(&mut self, flags: u8, up: bool) -> bool {
		self.set_c1(up);
		self.raise(flags);
		!self.unmasked(flags & (IE | ZE | DE))
	}
}

fn pick_nan(a: &Unp, b: &Unp) -> Unp {
	let r = match (a.is_nan(), b.is_nan()) {
		(true, true) => {
			if a.is_snan() && !b.is_snan() {
				*b
			} else if b.is_snan() && !a.is_snan() {
				*a
			} else if b.mant > a.mant {
				*b
			} else {
				*a
			}
		}
		(true, false) => *a,
		_ => *b,
	};
	r.quiet()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
	Add,
	Sub,
	Subr,
	Mul,
	Div,
	Divr,
}

/// An operand as (value, denormal, unsupported encoding).
type Opnd = (Unp, bool, bool);

fn binop(f: &mut Fpu, op: Op, a: Opnd, b: Opnd) -> Option<Reg> {
	let (r, flags, up) = if a.2 || b.2 {
		(INDEFINITE, IE, false)
	} else if a.0.is_nan() || b.0.is_nan() {
		let fl = if a.0.is_snan() || b.0.is_snan() { IE } else { 0 };
		(Reg::from_unp(&pick_nan(&a.0, &b.0)), fl, false)
	} else {
		let den = if a.1 || b.1 { DE } else { 0 };
		let (x, y) = if matches!(op, Op::Subr | Op::Divr) { (b.0, a.0) } else { (a.0, b.0) };
		let rc = f.rc();
		let o = match op {
			Op::Add => float::add(x, y, rc),
			Op::Sub | Op::Subr => float::sub(x, y, rc),
			Op::Mul => float::mul(x, y),
			Op::Div | Op::Divr => float::div(x, y),
		};
		let (r, fl, up) = f.finish(o);
		(r, fl | den, up)
	};
	if f.commit(flags, up) { Some(r) } else { None }
}

fn st_index(r: Register) -> usize {
	r as usize - Register::ST0 as usize
}

fn mem_read<C: FpCtx>(x: &mut C, n: usize) -> Result<[u8; 16], Fault> {
	let a = x.mem_address(n as u64)?;
	let mut b = [0u8; 16];
	x.read_bytes_at(a, &mut b[..n])?;
	Ok(b)
}

fn mem_write<C: FpCtx>(x: &mut C, data: &[u8]) -> Result<(), Fault> {
	let a = x.mem_address(data.len() as u64)?;
	x.write_bytes_at(a, data)
}

/// Reads a memory operand of FADD-style instructions as an exact value.
fn mem_operand<C: FpCtx>(x: &mut C) -> Result<Opnd, Fault> {
	let ms = x.instruction().memory_size();
	let v = x.read_operand(0)?;
	Ok(match ms {
		MemorySize::Float32 => {
			let (u, d) = float::unpack32(v as u32);
			(u, d, false)
		}
		MemorySize::Float64 => {
			let (u, d) = float::unpack64(v);
			(u, d, false)
		}
		MemorySize::Int16 => (int_unp(v as i16 as i64), false, false),
		MemorySize::Int32 => (int_unp(v as i32 as i64), false, false),
		_ => (int_unp(v as i64), false, false),
	})
}

fn int_unp(v: i64) -> Unp {
	float::from_u64(v.unsigned_abs(), v < 0)
}

fn has_mem(x: &impl FpCtx) -> bool {
	let ins = x.instruction();
	(0..ins.op_count()).any(|i| ins.op_kind(i) == OpKind::Memory)
}

/// The x87 opcode register: low three bits of the escape byte and the ModRM byte.
fn fop_of(raw: &[u8]) -> u16 {
	let Some(i) = raw.iter().position(|&b| (0xD8..=0xDF).contains(&b)) else { return 0 };
	let modrm = raw.get(i + 1).copied().unwrap_or(0);
	(((raw[i] & 7) as u16) << 8) | modrm as u16
}

pub fn exec<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	let m = x.instruction().mnemonic();
	match m {
		Mnemonic::Fnstenv | Mnemonic::Fstenv | Mnemonic::Fldenv | Mnemonic::Fnsave | Mnemonic::Fsave | Mnemonic::Frstor => {
			return super::save::env(x);
		}
		_ => {}
	}
	exec_op(x)?;
	if !is_control(m) {
		let ip = x.ip();
		let cs = x.cpu().seg[crate::CS].selector;
		let fop = fop_of(x.raw_bytes());
		let mem = has_mem(x);
		let (off, seg) = if mem { (x.effective_offset(), seg_of(x.instruction().memory_segment())) } else { (0, 0) };
		let f = &mut x.cpu().fpu;
		f.fip = ip;
		f.fcs = cs;
		f.fop = fop & 0x7FF;
		if mem {
			let sel = x.cpu().seg[seg].selector;
			let f = &mut x.cpu().fpu;
			f.fdp = off;
			f.fds = sel;
		}
	}
	Ok(())
}

/// Constants loaded by FLD1..FLDZ: (significand truncated to 64 bits, biased exponent,
/// the dropped bits are above one half).
fn constant(m: Mnemonic) -> (u64, u16, bool, bool) {
	// (truncated significand, exponent, round-to-nearest rounds up, exact)
	match m {
		Mnemonic::Fld1 => (1 << 63, 0x3FFF, false, true),
		Mnemonic::Fldl2t => (0xD49A_784B_CD1B_8AFE, 0x4000, false, false),
		Mnemonic::Fldl2e => (0xB8AA_3B29_5C17_F0BB, 0x3FFF, true, false),
		Mnemonic::Fldpi => (0xC90F_DAA2_2168_C234, 0x4000, true, false),
		Mnemonic::Fldlg2 => (0x9A20_9A84_FBCF_F798, 0x3FFD, true, false),
		Mnemonic::Fldln2 => (0xB172_17F7_D1CF_79AB, 0x3FFE, true, false),
		_ => (0, 0, false, true),
	}
}

fn exec_op<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	use Mnemonic::*;
	let ins = *x.instruction();
	let m = ins.mnemonic();
	let nops = ins.op_count();
	let reg = |i: u32| st_index(ins.op_register(i));
	match m {
		Fninit | Finit => {
			x.cpu().fpu.init();
		}
		Fnclex | Fclex => {
			x.cpu().fpu.sw &= !(0xFF | BUSY);
		}
		Fnstsw | Fstsw => {
			let v = x.cpu().fpu.status() as u64;
			x.write_operand(0, v)?;
		}
		Fnstcw | Fstcw => {
			let v = x.cpu().fpu.cw as u64;
			x.write_operand(0, v)?;
		}
		Fldcw => {
			let v = x.read_operand(0)? as u16;
			let f = &mut x.cpu().fpu;
			// bits 6, 13-15 are reserved; bit 6 reads back as one on every x87 since the 387
			f.cw = (v & 0x1F3F) | 0x40;
			f.update_es();
		}
		Fnop | Fnsetpm | Fsetpm | Fneni | Feni | Fndisi | Fdisi => {}
		Fld | Fild | Fbld => load(x, m)?,
		Fld1 | Fldl2t | Fldl2e | Fldpi | Fldlg2 | Fldln2 | Fldz => {
			let (t, e, near_up, exact) = constant(m);
			let f = &mut x.cpu().fpu;
			if !f.empty(7) && !f.overflow() {
				return Ok(());
			}
			let up = !exact
				&& match f.rc() {
					RN => near_up,
					float::RU => true,
					_ => false,
				};
			let r = if f.empty(7) { Reg { m: t + up as u64, se: e } } else { INDEFINITE };
			f.push(r);
		}
		Fst | Fstp | Fstpnce | Fist | Fistp | Fisttp | Fbstp => store(x, m)?,
		Fxch => {
			let i = if nops >= 2 { reg(1) } else { 1 };
			let f = &mut x.cpu().fpu;
			if (f.empty(0) || f.empty(i)) && !f.underflow() {
				return Ok(());
			}
			let a = if f.empty(0) { INDEFINITE } else { f.get(0) };
			let b = if f.empty(i) { INDEFINITE } else { f.get(i) };
			f.set(0, b);
			f.set(i, a);
			f.set_c1(false);
		}
		Fcmovb | Fcmove | Fcmovbe | Fcmovu | Fcmovnb | Fcmovne | Fcmovnbe | Fcmovnu => {
			let i = reg(1);
			let fl = x.cpu().rflags;
			let (cf, zf, pf) = (fl & 1 != 0, fl & 0x40 != 0, fl & 4 != 0);
			let c = match m {
				Fcmovb => cf,
				Fcmove => zf,
				Fcmovbe => cf || zf,
				Fcmovu => pf,
				Fcmovnb => !cf,
				Fcmovne => !zf,
				Fcmovnbe => !cf && !zf,
				_ => !pf,
			};
			let f = &mut x.cpu().fpu;
			if f.empty(0) || f.empty(i) {
				if f.underflow() {
					f.set(0, INDEFINITE);
				}
				return Ok(());
			}
			f.set_c1(false);
			if c {
				let v = f.get(i);
				f.set(0, v);
			}
		}
		Fadd | Faddp | Fiadd | Fsub | Fsubp | Fisub | Fsubr | Fsubrp | Fisubr | Fmul | Fmulp | Fimul | Fdiv | Fdivp | Fidiv | Fdivr | Fdivrp
		| Fidivr => {
			let op = match m {
				Fadd | Faddp | Fiadd => Op::Add,
				Fsub | Fsubp | Fisub => Op::Sub,
				Fsubr | Fsubrp | Fisubr => Op::Subr,
				Fmul | Fmulp | Fimul => Op::Mul,
				Fdiv | Fdivp | Fidiv => Op::Div,
				_ => Op::Divr,
			};
			let pop = matches!(m, Faddp | Fsubp | Fsubrp | Fmulp | Fdivp | Fdivrp);
			let (dst, src): (usize, Option<usize>) = if has_mem(x) {
				(0, None)
			} else if nops >= 2 {
				(reg(0), Some(reg(1)))
			} else {
				(1, Some(0))
			};
			let memv = if src.is_none() { Some(mem_operand(x)?) } else { None };
			let f = &mut x.cpu().fpu;
			let empty = f.empty(dst) || src.is_some_and(|s| f.empty(s));
			if empty {
				if f.underflow() {
					f.set(dst, INDEFINITE);
					if pop {
						f.pop();
					}
				}
				return Ok(());
			}
			let a = f.get(dst).unpack();
			let b = match src {
				Some(s) => f.get(s).unpack(),
				None => memv.unwrap(),
			};
			if let Some(r) = binop(f, op, a, b) {
				f.set(dst, r);
				if pop {
					f.pop();
				}
			}
		}
		Fcom | Fcomp | Fcompp | Fucom | Fucomp | Fucompp | Ficom | Ficomp | Ftst | Ftstp => {
			let unordered_ok = matches!(m, Fucom | Fucomp | Fucompp);
			let pops = match m {
				Fcomp | Fucomp | Ficomp | Ftstp => 1,
				Fcompp | Fucompp => 2,
				_ => 0,
			};
			let src: Option<usize> = if has_mem(x) || matches!(m, Ftst | Ftstp) {
				None
			} else if nops >= 2 {
				Some(reg(1))
			} else if nops == 1 {
				Some(reg(0))
			} else {
				Some(1)
			};
			let b = if matches!(m, Ftst | Ftstp) {
				(Unp::zero(false), false, false)
			} else if src.is_none() {
				mem_operand(x)?
			} else {
				(Unp::zero(false), false, false)
			};
			let f = &mut x.cpu().fpu;
			if f.empty(0) || src.is_some_and(|s| f.empty(s)) {
				if f.underflow() {
					f.set_cc(true, true, false, true);
					for _ in 0..pops {
						f.pop();
					}
				}
				return Ok(());
			}
			let a = f.get(0).unpack();
			let b = match src {
				Some(s) => f.get(s).unpack(),
				None => b,
			};
			let (ord, flags) = compare(&a, &b, unordered_ok);
			f.raise(flags);
			if f.unmasked(flags & (IE | DE)) {
				return Ok(());
			}
			let (c3, c2, c0) = match ord {
				None => (true, true, true),
				Some(Ordering::Greater) => (false, false, false),
				Some(Ordering::Less) => (false, false, true),
				Some(Ordering::Equal) => (true, false, false),
			};
			f.set_cc(c3, c2, false, c0);
			for _ in 0..pops {
				f.pop();
			}
		}
		Fcomi | Fcomip | Fucomi | Fucomip => {
			let i = reg(1);
			let pop = matches!(m, Fcomip | Fucomip);
			let f = &mut x.cpu().fpu;
			let ord = if f.empty(0) || f.empty(i) {
				if !f.underflow() {
					return Ok(());
				}
				None
			} else {
				let (ord, flags) = compare(&f.get(0).unpack(), &f.get(i).unpack(), matches!(m, Fucomi | Fucomip));
				f.raise(flags);
				if f.unmasked(flags & (IE | DE)) {
					return Ok(());
				}
				ord
			};
			f.set_c1(false);
			if pop {
				f.pop();
			}
			let v = match ord {
				None => 0x45,
				Some(Ordering::Less) => 0x01,
				Some(Ordering::Equal) => 0x40,
				Some(Ordering::Greater) => 0,
			};
			let cpu = x.cpu();
			cpu.rflags = (cpu.rflags & !0x8D5) | v;
		}
		Fxam => {
			let f = &mut x.cpu().fpu;
			let r = f.get(0);
			let sign = r.se & 0x8000 != 0;
			if f.empty(0) {
				f.set_cc(true, false, sign, true);
				return Ok(());
			}
			let (u, den, bad) = r.unpack();
			let (c3, c2, c0) = if bad {
				(false, false, false)
			} else {
				match u.kind {
					Kind::NaN => (false, false, true),
					Kind::Inf => (false, true, true),
					Kind::Zero => (true, false, false),
					Kind::Fin if den => (true, true, false),
					Kind::Fin => (false, true, false),
				}
			};
			f.set_cc(c3, c2, sign, c0);
		}
		Fabs | Fchs => {
			let f = &mut x.cpu().fpu;
			if f.empty(0) {
				if f.underflow() {
					f.set(0, INDEFINITE);
				}
				return Ok(());
			}
			let mut r = f.get(0);
			r.se = if m == Fabs { r.se & 0x7FFF } else { r.se ^ 0x8000 };
			f.set(0, r);
			f.set_c1(false);
		}
		Ffree | Ffreep => {
			let i = if nops >= 1 { reg(0) } else { 0 };
			let f = &mut x.cpu().fpu;
			let p = f.phys(i);
			f.set_tag(p, 3);
			if m == Ffreep {
				f.pop();
			}
		}
		Fincstp | Fdecstp => {
			let f = &mut x.cpu().fpu;
			f.top = if m == Fincstp { f.top.wrapping_add(1) } else { f.top.wrapping_sub(1) } & 7;
			f.set_c1(false);
		}
		Fsqrt | Frndint => {
			let f = &mut x.cpu().fpu;
			if f.empty(0) {
				if f.underflow() {
					f.set(0, INDEFINITE);
				}
				return Ok(());
			}
			let (u, den, bad) = f.get(0).unpack();
			let (r, flags, up) = if bad {
				(INDEFINITE, IE, false)
			} else if u.is_nan() {
				(Reg::from_unp(&u.quiet()), if u.is_snan() { IE } else { 0 }, false)
			} else if m == Fsqrt {
				let (r, fl, up) = f.finish(float::sqrt(u));
				(r, fl | if den { DE } else { 0 }, up)
			} else {
				let (v, inexact) = float::round_int(u, f.rc());
				let up = inexact && float::compare(&v, &u) == if u.sign { Ordering::Less } else { Ordering::Greater };
				(Reg::from_unp(&v), if inexact { PE } else { 0 } | if den { DE } else { 0 }, up)
			};
			if f.commit(flags, up) {
				f.set(0, r);
			}
		}
		Fscale => {
			let f = &mut x.cpu().fpu;
			if f.empty(0) || f.empty(1) {
				if f.underflow() {
					f.set(0, INDEFINITE);
				}
				return Ok(());
			}
			let (a, ad, abad) = f.get(0).unpack();
			let (b, bd, bbad) = f.get(1).unpack();
			let (r, flags, up) = if abad || bbad {
				(INDEFINITE, IE, false)
			} else if a.is_nan() || b.is_nan() {
				(Reg::from_unp(&pick_nan(&a, &b)), if a.is_snan() || b.is_snan() { IE } else { 0 }, false)
			} else {
				let den = if ad || bd { DE } else { 0 };
				match (a.kind, b.kind) {
					(Kind::Inf, Kind::Inf) if b.sign => (INDEFINITE, IE, false),
					(Kind::Zero, Kind::Inf) if !b.sign => (INDEFINITE, IE, false),
					(Kind::Zero, _) | (Kind::Inf, _) => (f.get(0), den, false),
					(_, Kind::Inf) => (Reg::from_unp(&if b.sign { Unp::zero(a.sign) } else { Unp::inf(a.sign) }), den, false),
					_ => {
						let n = match float::to_i64(&b, RZ, 32) {
							(Some(n), _) => n,
							_ => {
								if b.sign {
									-(1 << 30)
								} else {
									1 << 30
								}
							}
						};
						let n = n.clamp(-(1 << 30), 1 << 30) as i32;
						let mut raw = Raw::from_unp(&a);
						raw.exp += n;
						let (r, fl, up) = f.round_full(raw);
						(r, fl | den, up)
					}
				}
			};
			if f.commit(flags, up) {
				f.set(0, r);
			}
		}
		Fxtract => {
			let f = &mut x.cpu().fpu;
			if f.empty(0) {
				if f.underflow() {
					f.set(0, INDEFINITE);
					f.push(INDEFINITE);
				}
				return Ok(());
			}
			if !f.empty(7) {
				if f.overflow() {
					f.set(0, INDEFINITE);
					f.push(INDEFINITE);
				}
				return Ok(());
			}
			let (u, den, bad) = f.get(0).unpack();
			let (e, s, flags) = if bad {
				(INDEFINITE, INDEFINITE, IE)
			} else {
				match u.kind {
					Kind::NaN => {
						let q = Reg::from_unp(&u.quiet());
						(q, q, if u.is_snan() { IE } else { 0 })
					}
					Kind::Zero => (Reg::from_unp(&Unp::inf(true)), f.get(0), ZE),
					Kind::Inf => (Reg::from_unp(&Unp::inf(false)), f.get(0), 0),
					Kind::Fin => {
						let e = int_unp(u.exp as i64);
						let s = Unp { exp: 0, ..u };
						(Reg::from_unp(&e), Reg::from_unp(&s), if den { DE } else { 0 })
					}
				}
			};
			if f.commit(flags, false) {
				f.set(0, e);
				f.push(s);
			}
		}
		Fprem | Fprem1 => {
			let f = &mut x.cpu().fpu;
			if f.empty(0) || f.empty(1) {
				if f.underflow() {
					f.set(0, INDEFINITE);
				}
				return Ok(());
			}
			let (a, ad, abad) = f.get(0).unpack();
			let (b, bd, bbad) = f.get(1).unpack();
			if abad || bbad || (a.kind == Kind::Inf && !a.is_nan()) || (b.kind == Kind::Zero && !a.is_nan()) {
				if f.commit(IE, false) {
					f.set(0, INDEFINITE);
				}
				f.sw &= !C2;
				return Ok(());
			}
			if a.is_nan() || b.is_nan() {
				let fl = if a.is_snan() || b.is_snan() { IE } else { 0 };
				if f.commit(fl, false) {
					f.set(0, Reg::from_unp(&pick_nan(&a, &b)));
				}
				f.sw &= !C2;
				return Ok(());
			}
			let den = if ad || bd { DE } else { 0 };
			if a.kind == Kind::Zero || b.kind == Kind::Inf {
				f.raise(den);
				f.set_cc(false, false, false, false);
				return Ok(());
			}
			let (r, q, partial) = prem(&a, &b, m == Fprem1);
			let (reg, fl, _) = match r {
				float::Out::Raw(raw) => f.round_full(raw),
				o => f.finish(o),
			};
			if f.commit(fl | den, false) {
				f.set(0, reg);
				if partial {
					f.sw = (f.sw & !(C3 | C1 | C0)) | C2;
				} else {
					f.set_cc(q & 2 != 0, false, q & 1 != 0, q & 4 != 0);
				}
			}
		}
		Fsin | Fcos | Fsincos | Fptan | F2xm1 => {
			let f = &mut x.cpu().fpu;
			let pushes = matches!(m, Fsincos | Fptan);
			if f.empty(0) {
				if f.underflow() {
					f.set(0, INDEFINITE);
					if pushes {
						f.push(INDEFINITE);
					}
				}
				return Ok(());
			}
			if pushes && !f.empty(7) {
				if f.overflow() {
					f.set(0, INDEFINITE);
					f.push(INDEFINITE);
				}
				return Ok(());
			}
			let (u, den, bad) = f.get(0).unpack();
			if bad || u.is_nan() || (u.kind == Kind::Inf && m != F2xm1) {
				let q = if u.is_nan() && !bad { Reg::from_unp(&u.quiet()) } else { INDEFINITE };
				let fl = if bad || u.is_snan() || u.kind == Kind::Inf { IE } else { 0 };
				if f.commit(fl, false) {
					f.set(0, q);
					if pushes {
						f.push(q);
					}
				}
				f.sw &= !C2;
				return Ok(());
			}
			// the trigonometric instructions leave operands of 2^63 and up unchanged
			if m != F2xm1 && u.kind == Kind::Fin && u.exp >= 63 {
				f.sw |= C2;
				return Ok(());
			}
			let v = float::to_f64(&u);
			let den = if den { DE } else { 0 };
			let exact_zero = u.kind == Kind::Zero;
			let (r0, r1) = match m {
				Fsin => (v.sin(), None),
				Fcos => (v.cos(), None),
				Fsincos => (v.sin(), Some(v.cos())),
				Fptan => (v.tan(), Some(1.0)),
				_ => {
					if u.kind == Kind::Inf {
						(if u.sign { -1.0 } else { f64::INFINITY }, None)
					} else {
						((v * std::f64::consts::LN_2).exp_m1(), None)
					}
				}
			};
			let pe = if exact_zero || (m == F2xm1 && u.kind == Kind::Inf) { 0 } else { PE };
			f.commit(pe | den, false);
			f.sw &= !C2;
			let keep_zero = exact_zero && matches!(m, Fsin | Fptan | F2xm1 | Fsincos);
			// F2XM1 is defined for -1 <= x <= 1 only; the reference CPU leaves larger operands
			// unchanged
			let out_of_range = m == F2xm1 && u.kind == Kind::Fin && (u.exp > 0 || (u.exp == 0 && u.mant != 1 << 63));
			let r0 = if keep_zero || out_of_range { f.get(0) } else { from_host(r0) };
			match r1 {
				Some(c) if m == Fsincos => {
					f.set(0, r0);
					f.push(from_host(c));
				}
				Some(one) => {
					f.set(0, r0);
					f.push(from_host(one));
				}
				None => f.set(0, r0),
			}
		}
		Fpatan | Fyl2x | Fyl2xp1 => {
			let f = &mut x.cpu().fpu;
			if f.empty(0) || f.empty(1) {
				if f.underflow() {
					f.set(1, INDEFINITE);
					f.pop();
				}
				return Ok(());
			}
			let (a, ad, abad) = f.get(0).unpack();
			let (b, bd, bbad) = f.get(1).unpack();
			let res: Result<f64, u8> = if abad || bbad {
				Err(IE)
			} else if a.is_nan() || b.is_nan() {
				let fl = if a.is_snan() || b.is_snan() { IE } else { 0 };
				f.commit(fl, false);
				f.set(1, Reg::from_unp(&pick_nan(&a, &b)));
				f.pop();
				return Ok(());
			} else {
				let (va, vb) = (float::to_f64(&a), float::to_f64(&b));
				match m {
					Fpatan => Ok(vb.atan2(va)),
					Fyl2x => {
						if va < 0.0 || (va == 0.0 && vb == 0.0) || (va == 1.0 && vb.is_infinite()) || (va.is_infinite() && vb == 0.0) {
							Err(IE)
						} else if va == 0.0 {
							f.raise(ZE);
							Ok(if vb > 0.0 { f64::NEG_INFINITY } else { f64::INFINITY })
						} else {
							Ok(vb * va.log2())
						}
					}
					_ => {
						if va <= -1.0 {
							Err(IE)
						} else {
							Ok(vb * va.ln_1p() / std::f64::consts::LN_2)
						}
					}
				}
			};
			let den = if ad || bd { DE } else { 0 };
			match res {
				Err(fl) => {
					if f.commit(fl | den, false) {
						f.set(1, INDEFINITE);
						f.pop();
					}
				}
				Ok(v) => {
					f.commit(den | if v.is_infinite() || v == 0.0 { 0 } else { PE }, false);
					f.set(1, from_host(v));
					f.pop();
				}
			}
		}
		_ => return Err(unimplemented()),
	}
	Ok(())
}

fn from_host(v: f64) -> Reg {
	Reg::from_unp(&float::from_f64(v))
}

/// x87 compare: (ordering, None when unordered; flags). FCOM signals invalid on any NaN,
/// FUCOM only on signaling NaNs.
fn compare(a: &Opnd, b: &Opnd, quiet: bool) -> (Option<Ordering>, u8) {
	if a.2 || b.2 {
		return (None, IE);
	}
	if a.0.is_nan() || b.0.is_nan() {
		let inv = !quiet || a.0.is_snan() || b.0.is_snan();
		return (None, if inv { IE } else { 0 });
	}
	let den = if a.1 || b.1 { DE } else { 0 };
	(Some(float::compare(&a.0, &b.0)), den)
}

/// Partial remainder: (result, low three quotient bits, incomplete reduction).
fn prem(a: &Unp, b: &Unp, nearest: bool) -> (Out, u64, bool) {
	let d = a.exp - b.exp;
	let (ma, mb) = (a.mant as u128, b.mant as u128);
	let make = |mag: u128, w: i32, sign: bool| -> Out {
		if mag == 0 {
			return Out::Exact(Unp::zero(sign));
		}
		let p = 127 - mag.leading_zeros() as i32;
		Out::Raw(Raw { sign, exp: w + p, mant: mag << (127 - p) })
	};
	if d < 0 {
		if nearest && d == -1 && ma > mb {
			return (make(2 * mb - ma, a.exp - 63, !a.sign), 1, false);
		}
		return (Out::Raw(Raw::from_unp(a)), 0, false);
	}
	if d >= 64 {
		// reduce the exponent difference to between 32 and 63 in one step, as hardware does
		let k = (d & 31) | 32;
		let rem = (ma << k) % mb;
		return (make(rem, b.exp + (d - k) - 63, a.sign), 0, true);
	}
	let n = ma << d;
	let (mut q, mut rem) = ((n / mb) as u64, n % mb);
	let mut sign = a.sign;
	if nearest && (2 * rem > mb || (2 * rem == mb && q & 1 != 0)) {
		q = q.wrapping_add(1);
		rem = mb - rem;
		sign = !sign;
	}
	(make(rem, b.exp - 63, sign), q, false)
}

fn load<C: FpCtx>(x: &mut C, m: Mnemonic) -> Result<(), Fault> {
	let ins = *x.instruction();
	let mem = has_mem(x);
	// read the source before touching the stack, so a faulting load changes nothing
	let src: Option<Opnd> = if !mem {
		None
	} else {
		Some(match (m, ins.memory_size()) {
			(Mnemonic::Fld, MemorySize::Float80) => {
				let b = mem_read(x, 10)?;
				let r = Reg { m: u64::from_le_bytes(b[..8].try_into().unwrap()), se: u16::from_le_bytes([b[8], b[9]]) };
				// FLD m80 copies the bits without conversion, even for SNaNs and unsupported encodings
				let f = &mut x.cpu().fpu;
				if !f.empty(7) && !f.overflow() {
					return Ok(());
				}
				let v = if f.empty(7) { r } else { INDEFINITE };
				let den = r.se & 0x7FFF == 0 && r.m != 0;
				f.raise(if den { DE } else { 0 });
				f.push(v);
				f.set_c1(false);
				return Ok(());
			}
			(Mnemonic::Fbld, _) => {
				let b = mem_read(x, 10)?;
				let mut v: u64 = 0;
				for i in (0..9).rev() {
					v = v * 100 + ((b[i] >> 4) as u64 & 0xF) * 10 + (b[i] & 0xF) as u64;
				}
				(float::from_u64(v, b[9] & 0x80 != 0), false, false)
			}
			_ => mem_operand(x)?,
		})
	};
	let f = &mut x.cpu().fpu;
	let si = if mem { 0 } else { st_index(ins.op_register(0)) };
	if !mem && f.empty(si) {
		if f.underflow() {
			f.push(INDEFINITE);
		}
		return Ok(());
	}
	if !f.empty(7) {
		if f.overflow() {
			f.push(INDEFINITE);
		}
		return Ok(());
	}
	let r = match src {
		None => f.get(si),
		Some((u, den, _)) => {
			let mut flags = if den { DE } else { 0 };
			let mut u = u;
			if u.is_snan() {
				flags |= IE;
				u = u.quiet();
			}
			if !f.commit(flags, false) {
				return Ok(());
			}
			Reg::from_unp(&u)
		}
	};
	f.push(r);
	f.set_c1(false);
	Ok(())
}

fn store<C: FpCtx>(x: &mut C, m: Mnemonic) -> Result<(), Fault> {
	use Mnemonic::*;
	let ins = *x.instruction();
	let pop = matches!(m, Fstp | Fstpnce | Fistp | Fisttp | Fbstp);
	if !has_mem(x) {
		let i = st_index(ins.op_register(0));
		let f = &mut x.cpu().fpu;
		if m == Fstpnce {
			// D9 D8+i copies and pops without the stack underflow check
			if !f.empty(0) {
				let v = f.get(0);
				f.set(i, v);
			}
			f.pop();
			return Ok(());
		}
		if f.empty(0) {
			if f.underflow() {
				f.set(i, INDEFINITE);
				if pop {
					f.pop();
				}
			}
			return Ok(());
		}
		let v = f.get(0);
		f.set(i, v);
		f.set_c1(false);
		if pop {
			f.pop();
		}
		return Ok(());
	}
	let ms = ins.memory_size();
	let f = x.cpu().fpu.clone();
	let empty = f.empty(0);
	let (u, _den, bad) = f.get(0).unpack();
	let rc = if m == Fisttp { RZ } else { f.rc() };
	let mut flags = 0u8;
	let mut up = false;
	let mut buf = [0u8; 10];
	let n: usize;
	match (m, ms) {
		(Fst | Fstp | Fstpnce, MemorySize::Float80) => {
			n = 10;
			let r = if empty { INDEFINITE } else { f.get(0) };
			if empty {
				flags = IE | SF as u8;
			}
			buf[..8].copy_from_slice(&r.m.to_le_bytes());
			buf[8..10].copy_from_slice(&r.se.to_le_bytes());
		}
		(Fst | Fstp | Fstpnce, MemorySize::Float32 | MemorySize::Float64) => {
			let single = ms == MemorySize::Float32;
			n = if single { 4 } else { 8 };
			let (fmt, ind): (Fmt, u64) = if single { (F32, 0xFFC0_0000) } else { (F64, 0xFFF8_0000_0000_0000) };
			let bits = if empty || bad {
				flags = IE | if empty { SF as u8 } else { 0 };
				ind
			} else {
				match u.kind {
					Kind::NaN => {
						if u.is_snan() {
							flags = IE;
						}
						let q = u.quiet();
						if single { float::nan32(&q) as u64 } else { float::nan64(&q) }
					}
					Kind::Fin => {
						let q = float::round(Raw::from_unp(&u), fmt, rc);
						flags = q.flags;
						if q.tiny && f.cw & UE as u16 == 0 {
							flags |= UE;
						}
						up = q.up;
						if single { float::pack32(&q) as u64 } else { float::pack64(&q) }
					}
					_ => {
						let q = float::Rounded::special(u);
						if single { float::pack32(&q) as u64 } else { float::pack64(&q) }
					}
				}
			};
			buf[..8].copy_from_slice(&bits.to_le_bytes());
		}
		(Fbstp, _) => {
			n = 10;
			let ok = if empty || bad || matches!(u.kind, Kind::NaN | Kind::Inf) {
				None
			} else {
				let (mag, inexact) = float::to_int(&u, rc);
				if mag >= 1_000_000_000_000_000_000 {
					None
				} else {
					if inexact {
						flags |= PE;
						up = true;
					}
					Some(mag as u64)
				}
			};
			match ok {
				Some(mut v) => {
					for b in buf.iter_mut().take(9) {
						let lo = (v % 10) as u8;
						v /= 10;
						let hi = (v % 10) as u8;
						v /= 10;
						*b = (hi << 4) | lo;
					}
					buf[9] = if u.sign { 0x80 } else { 0 };
				}
				None => {
					flags = IE | if empty { SF as u8 } else { 0 };
					buf = [0, 0, 0, 0, 0, 0, 0, 0xC0, 0xFF, 0xFF];
				}
			}
		}
		_ => {
			// FIST, FISTP, FISTTP to m16, m32 or m64
			let bits = match ms {
				MemorySize::Int16 => 16,
				MemorySize::Int32 => 32,
				_ => 64,
			};
			n = bits as usize / 8;
			let v = if empty || bad {
				flags = IE | if empty { SF as u8 } else { 0 };
				None
			} else {
				let (v, inexact) = float::to_i64(&u, rc, bits);
				if v.is_none() {
					flags = IE;
				} else if inexact {
					flags = PE;
					let back = int_unp(v.unwrap());
					up = float::compare(&back, &u) == if u.sign { Ordering::Less } else { Ordering::Greater };
				}
				v
			};
			let v = v.unwrap_or(i64::MIN >> (64 - bits));
			buf[..8].copy_from_slice(&v.to_le_bytes());
		}
	}
	let f = &mut x.cpu().fpu;
	let unmasked_invalid = flags & IE != 0 && f.cw & 1 == 0;
	if !unmasked_invalid {
		mem_write(x, &buf[..n])?;
	}
	let f = &mut x.cpu().fpu;
	f.commit(flags & !(SF as u8), up);
	if flags & SF as u8 != 0 {
		f.sw |= SF;
		f.set_c1(false);
	}
	if unmasked_invalid {
		return Ok(());
	}
	if pop {
		f.pop();
	}
	Ok(())
}
