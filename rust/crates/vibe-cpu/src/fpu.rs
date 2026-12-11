//! x87, MMX and SSE register state and execution. The x87 stack holds f64 values (the
//! 80-bit extended format is converted on load and store), which is what the vibeDOS
//! TypeScript CPU does too. Execution is grown group by group; anything not handled yet
//! raises #UD with the unimplemented flag so the run loop reports it.

use iced_x86::{Instruction, Mnemonic, Register};

use crate::{Cpu, Fault};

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
}

#[derive(Clone)]
pub struct Fpu {
	/// Physical registers R0..R7; ST(i) is R[(top + i) & 7].
	pub st: [f64; 8],
	/// MMX view of the registers (kept apart from the f64 values).
	pub mmx: [u64; 8],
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
	pub mxcsr: u32,
}

impl Default for Fpu {
	fn default() -> Fpu {
		Fpu { st: [0.0; 8], mmx: [0; 8], top: 0, tag: 0xFFFF, cw: 0x037F, sw: 0, fip: 0, fcs: 0, fdp: 0, fds: 0, fop: 0, xmm: [0; 16], mxcsr: 0x1F80 }
	}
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
}

fn unimplemented() -> Fault {
	Fault { vector: crate::vector::UD, unimplemented: true }
}

pub(crate) fn exec<C: FpCtx>(x: &mut C) -> Result<(), Fault> {
	use Mnemonic::*;
	let m = x.instruction().mnemonic();
	match m {
		Fninit => {
			x.cpu().fpu.init();
			Ok(())
		}
		Fnstsw => {
			let v = x.cpu().fpu.status() as u64;
			x.write_operand(0, v)
		}
		Fnstcw => {
			let v = x.cpu().fpu.cw as u64;
			x.write_operand(0, v)
		}
		Fldcw => {
			let v = x.read_operand(0)? as u16;
			x.cpu().fpu.cw = v;
			Ok(())
		}
		Fnclex => {
			x.cpu().fpu.sw &= 0x7F00;
			Ok(())
		}
		_ => Err(unimplemented()),
	}
}
