//! x87, MMX, SSE (through SSE4.2, AES and PCLMULQDQ) and the FXSAVE/XSAVE state images.
//!
//! The x87 registers keep the raw 80-bit format and arithmetic goes through a software
//! float (fpu/float.rs) that rounds once to the precision and rounding controls, so loads,
//! stores, context saves and results are bit exact; only the transcendental instructions
//! compute through f64. MMX registers alias the significands of the physical x87
//! registers as on hardware. Anything not handled yet raises #UD with the unimplemented
//! flag so the run loop reports it.

use iced_x86::{CpuidFeature, EncodingKind, Instruction, Mnemonic, OpKind, Register};

use crate::system::{CR0_NE, CR0_TS, CR4_OSFXSR};
use crate::{vector, Cpu, Fault};

mod avx;
mod crypto;
pub mod float;
mod save;
mod simd;
mod sse;
mod x87;

pub(crate) const CR4_OSXMMEXCPT: u64 = 1 << 10;
pub(crate) const CR4_OSXSAVE: u64 = 1 << 18;

/// What fpu::exec needs from the decode context, so this module does not reach into exec's
/// private state.
pub trait FpCtx {
	fn instruction(&self) -> &Instruction;
	fn cpu(&mut self) -> &mut Cpu;
	fn read_operand(&mut self, i: u32) -> Result<u64, Fault>;
	fn write_operand(&mut self, i: u32, v: u64) -> Result<(), Fault>;
	/// Linear address of the memory operand, checked for `size` bytes.
	fn mem_address(&mut self, size: u64) -> Result<u64, Fault>;
	fn read_bytes_at(&mut self, lin: u64, out: &mut [u8]) -> Result<(), Fault>;
	fn write_bytes_at(&mut self, lin: u64, data: &[u8]) -> Result<(), Fault>;
	/// Address-size-wrapped effective address offset (for FNSTENV/FSAVE data pointers).
	fn effective_offset(&self) -> u64;
	fn register_get(&self, r: Register) -> u64;
	fn register_set(&mut self, r: Register, v: u64);
	/// The instruction's bytes, prefixes included (for the x87 opcode register).
	fn raw_bytes(&self) -> &[u8];
	/// Offset of the instruction in CS (the x87 instruction pointer).
	fn ip(&self) -> u64;
	/// Address size in bits (16, 32 or 64).
	fn address_bits(&self) -> u32;
	/// Linear address of `size` bytes at `off` in segment `seg`, with limit checks.
	fn linear_address(&mut self, seg: usize, off: u64, size: u64) -> Result<u64, Fault>;
}

/// One physical x87 register in the 80-bit extended format.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Reg {
	/// Significand with the explicit integer bit; also the MMX register.
	pub m: u64,
	/// Sign and biased exponent.
	pub se: u16,
}

#[derive(Clone)]
pub struct Fpu {
	/// Physical registers R0..R7; ST(i) is R[(top + i) & 7] and MMi is R[i].m.
	pub st: [Reg; 8],
	pub top: u8,
	/// Two bits per physical register: 0 valid, 1 zero, 2 special, 3 empty.
	pub tag: u16,
	pub cw: u16,
	/// Status word without TOP (bits 11-13 come from `top`).
	pub sw: u16,
	pub fip: u64,
	pub fcs: u16,
	pub fdp: u64,
	pub fds: u16,
	pub fop: u16,
	pub xmm: [u128; 16],
	/// Bits 255:128 of YMM0..15, kept for XSAVE and VEX.128 zeroing.
	pub ymmh: [u128; 16],
	pub mxcsr: u32,
}

impl Default for Fpu {
	fn default() -> Fpu {
		Fpu {
			st: [Reg::default(); 8],
			top: 0,
			tag: 0xFFFF,
			cw: 0x037F,
			sw: 0,
			fip: 0,
			fcs: 0,
			fdp: 0,
			fds: 0,
			fop: 0,
			xmm: [0; 16],
			ymmh: [0; 16],
			mxcsr: 0x1F80,
		}
	}
}

/// MXCSR bits that may be set (DAZ included); others raise #GP on LDMXCSR and FXRSTOR.
pub const MXCSR_MASK: u32 = 0xFFFF;

/// MXCSR.MM (bit 17): AMD's misaligned SSE mode, which lets legacy SSE instructions take
/// unaligned 16-byte operands.
pub(crate) const MXCSR_MM: u32 = 1 << 17;

/// The MXCSR_MASK the CPU reports in FXSAVE: AMD adds the MM bit.
pub(crate) fn mxcsr_mask(cpu: &Cpu) -> u32 {
	if cpu.amd { MXCSR_MASK | MXCSR_MM } else { MXCSR_MASK }
}

impl Fpu {
	pub fn status(&self) -> u16 {
		(self.sw & !0x3800) | ((self.top as u16 & 7) << 11)
	}

	pub fn init(&mut self) {
		self.cw = 0x037F;
		self.sw = 0;
		self.top = 0;
		self.tag = 0xFFFF;
		self.fip = 0;
		self.fcs = 0;
		self.fdp = 0;
		self.fds = 0;
		self.fop = 0;
	}

	/// Restores the x87 and SSE registers from a vibeDOS snapshot's meta.cpu object. The
	/// TypeScript CPU exports `simd` (the FXSAVE mirror: xmmBytes, stBytes relative to TOP,
	/// fcw, fsw and the abridged ftw) and `mxcsr`, and in long mode an `x64` block whose
	/// xmm and mxcsr are the live ones.
	pub fn import_json(&mut self, c: &serde_json::Value) {
		let bytes = |v: &serde_json::Value| -> Option<Vec<u8>> { v.as_array().map(|a| a.iter().map(|b| b.as_u64().unwrap_or(0) as u8).collect()) };
		let set_xmm = |xmm: &mut [u128; 16], b: &[u8]| {
			for (r, chunk) in b.chunks(16).take(16).enumerate() {
				let mut v = [0u8; 16];
				v[..chunk.len()].copy_from_slice(chunk);
				xmm[r] = u128::from_le_bytes(v);
			}
		};
		if let Some(m) = c["mxcsr"].as_u64() {
			self.mxcsr = m as u32 & MXCSR_MASK;
		}
		let s = &c["simd"];
		if s.is_object() {
			if let Some(b) = bytes(&s["xmmBytes"]) {
				set_xmm(&mut self.xmm, &b);
			}
			if let Some(v) = s["fcw"].as_u64() {
				self.cw = v as u16;
			}
			if let Some(v) = s["fsw"].as_u64() {
				self.sw = v as u16 & !0x3800;
				self.top = ((v >> 11) & 7) as u8;
			}
			let ftw = s["ftw"].as_u64().unwrap_or(0) as u8;
			if let Some(b) = bytes(&s["stBytes"]) {
				for i in 0..8 {
					let o = i * 16;
					if o + 10 > b.len() {
						break;
					}
					let p = (self.top as usize + i) & 7;
					self.st[p] = Reg { m: u64::from_le_bytes(b[o..o + 8].try_into().unwrap()), se: u16::from_le_bytes([b[o + 8], b[o + 9]]) };
				}
			}
			self.set_abridged_tag(ftw);
		}
		let x = &c["x64"];
		let long = c["longMode64Active"].as_bool().unwrap_or(false);
		if x.is_object() && long {
			if let Some(b) = bytes(&x["xmm"]) {
				set_xmm(&mut self.xmm, &b);
			}
			if let Some(m) = x["mxcsr"].as_u64() {
				self.mxcsr = m as u32 & MXCSR_MASK;
			}
		}
	}
}

fn unimplemented() -> Fault {
	Fault { vector: vector::UD, unimplemented: true }
}

pub(crate) fn fault(v: u8) -> Fault {
	Fault::new(v)
}

pub(crate) fn gp0<C: FpCtx>(x: &mut C) -> Fault {
	x.cpu().sys.error = Some(0);
	Fault::new(vector::GP)
}

/// Index of XMM/YMM register `r`.
pub(crate) fn xmm_index(r: Register) -> Option<usize> {
	if r.is_xmm() {
		Some(r as usize - Register::XMM0 as usize)
	} else if r.is_ymm() {
		Some(r as usize - Register::YMM0 as usize)
	} else {
		None
	}
}

pub(crate) fn mm_index(r: Register) -> Option<usize> {
	if r.is_mm() { Some(r as usize - Register::MM0 as usize) } else { None }
}

pub(crate) fn seg_of(r: Register) -> usize {
	match r {
		Register::ES => crate::ES,
		Register::CS => crate::CS,
		Register::SS => crate::SS,
		Register::FS => crate::FS,
		Register::GS => crate::GS,
		_ => crate::DS,
	}
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Unit {
	X87,
	Mmx,
	Sse,
	Avx,
	Fxsr,
	Xsave,
}

fn unit_of(ins: &Instruction) -> Unit {
	use Mnemonic::*;
	match ins.mnemonic() {
		Fxsave | Fxsave64 | Fxrstor | Fxrstor64 => return Unit::Fxsr,
		Xsave | Xsave64 | Xrstor | Xrstor64 | Xsaveopt | Xsaveopt64 | Xsavec | Xsavec64 | Xsaves | Xsaves64 | Xrstors | Xrstors64 => {
			return Unit::Xsave;
		}
		Ldmxcsr | Stmxcsr => return Unit::Sse,
		Emms => return Unit::Mmx,
		_ => {}
	}
	if ins.encoding() == EncodingKind::VEX {
		return Unit::Avx;
	}
	let regs = (0..ins.op_count()).filter(|&i| ins.op_kind(i) == OpKind::Register).map(|i| ins.op_register(i));
	let (mut mm, mut xmm, mut st) = (false, false, false);
	for r in regs {
		mm |= r.is_mm();
		xmm |= r.is_xmm();
		st |= matches!(r, Register::ST0 | Register::ST1 | Register::ST2 | Register::ST3 | Register::ST4 | Register::ST5 | Register::ST6 | Register::ST7);
	}
	if xmm {
		return Unit::Sse;
	}
	if mm {
		return Unit::Mmx;
	}
	let x87 = ins.cpuid_features().iter().any(|f| matches!(f, CpuidFeature::FPU | CpuidFeature::FPU287 | CpuidFeature::FPU287XL_ONLY | CpuidFeature::FPU387 | CpuidFeature::FPU387SL_ONLY));
	if st || x87 {
		return Unit::X87;
	}
	Unit::Sse
}

pub(crate) fn exec<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	let unit = unit_of(x.instruction());
	let m = x.instruction().mnemonic();
	let (cr0, cr4) = (x.cpu().sys.cr0, x.cpu().sys.cr4);
	match unit {
		Unit::Sse if cr4 & CR4_OSFXSR == 0 && m != Mnemonic::Movnti => return Err(fault(vector::UD)),
		Unit::Xsave | Unit::Avx if cr4 & CR4_OSXSAVE == 0 => return Err(fault(vector::UD)),
		Unit::Avx if x.cpu().sys.xcr0 & 6 != 6 => return Err(fault(vector::UD)),
		_ => {}
	}
	// Windows switches FPU contexts lazily: the first FP, MMX or SSE instruction of a thread
	// after a switch faults with #NM and the handler restores that thread's state
	if cr0 & CR0_TS != 0 {
		return Err(fault(vector::NM));
	}
	// a pending unmasked x87 exception is delivered by the next waiting x87 or MMX instruction
	let waits = match unit {
		Unit::Mmx => true,
		Unit::X87 => !x87::is_control(m),
		_ => false,
	};
	if waits && x.cpu().fpu.sw & 0x80 != 0 && cr0 & CR0_NE != 0 {
		return Err(fault(vector::MF));
	}
	match unit {
		Unit::X87 => x87::exec(x),
		Unit::Fxsr | Unit::Xsave => save::exec(x),
		Unit::Mmx | Unit::Sse => sse::exec(x),
		Unit::Avx => avx::exec(x),
	}
}
