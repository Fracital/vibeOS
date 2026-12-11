//! vibe-cpu: an x86 interpreter for the vibeOS runtime.
//!
//! The state is 64-bit native; 32-bit and 16-bit code are modes of it, selected by the
//! code segment ([`Mode`]). Decoding is iced-x86; this crate implements the semantics,
//! one instruction per [`Cpu::step`], checked against the host CPU by vibe-cpu-diff (the
//! fixtures in tests/fixtures are host CPU results).
//!
//! Faults are precise: a faulting instruction leaves registers and memory as they were
//! before it (memory writes are journaled and undone), except that completed iterations
//! of a REP string instruction stay committed, as on hardware.
//!
//! Scope so far: the general-purpose integer instruction set (ALU, shifts and rotates,
//! multiply and divide, bit operations, BCD adjust, string instructions, stack and control
//! flow, BMI1, BMI2, ADX, LZCNT, POPCNT, MOVBE, CRC32). Anything else raises #UD with
//! [`Fault::unimplemented`] set.

mod exec;
pub mod flags;

pub const ES: usize = 0;
pub const CS: usize = 1;
pub const SS: usize = 2;
pub const DS: usize = 3;
pub const FS: usize = 4;
pub const GS: usize = 5;

/// Exception vectors.
pub mod vector {
	pub const DE: u8 = 0;
	pub const UD: u8 = 6;
	pub const SS: u8 = 12;
	pub const GP: u8 = 13;
	pub const PF: u8 = 14;
	pub const AC: u8 = 17;
}

/// Code segment size: 16-bit protected (or real mode with base = selector * 16), 32-bit
/// protected or compatibility mode, and 64-bit long mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
	Bits16,
	Bits32,
	Bits64,
}

impl Mode {
	pub fn bitness(self) -> u32 {
		match self {
			Mode::Bits16 => 16,
			Mode::Bits32 => 32,
			Mode::Bits64 => 64,
		}
	}
}

/// A loaded segment register (the hidden descriptor cache). In 64-bit mode only the FS and
/// GS bases are used.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Segment {
	pub selector: u16,
	pub base: u64,
	/// Byte-granular limit (already scaled when the descriptor is page granular).
	pub limit: u32,
	/// D/B bit: 32-bit stack pointer for SS.
	pub big: bool,
}

/// Linear memory. A false return is a page fault; nothing may have been written then.
pub trait Bus {
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool;
	fn write(&mut self, addr: u64, data: &[u8]) -> bool;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fault {
	pub vector: u8,
	/// The instruction decoded but this interpreter does not implement it.
	pub unimplemented: bool,
}

impl Fault {
	pub fn new(vector: u8) -> Fault {
		Fault { vector, unimplemented: false }
	}
}

#[derive(Clone)]
pub struct Cpu {
	/// RAX, RCX, RDX, RBX, RSP, RBP, RSI, RDI, R8..R15.
	pub gpr: [u64; 16],
	pub rip: u64,
	pub rflags: u64,
	pub mode: Mode,
	/// ES, CS, SS, DS, FS, GS.
	pub seg: [Segment; 6],
	/// Follow AMD where vendors differ: 0x66 on 64-bit near branches gives a 16-bit operand
	/// size, and an F2/F3 prefix picks the LOOPE/LOOPNE condition.
	pub amd: bool,
	journal: Vec<(u64, u8)>,
	/// State after the last completed iteration of a REP string instruction.
	checkpoint: Option<([u64; 16], u64, u64)>,
}

impl Cpu {
	pub fn new(mode: Mode) -> Cpu {
		Cpu { gpr: [0; 16], rip: 0, rflags: 0x202, mode, seg: [Segment::default(); 6], amd: false, journal: Vec::new(), checkpoint: None }
	}

	/// Executes one instruction (a whole REP string instruction counts as one).
	pub fn step<B: Bus>(&mut self, bus: &mut B) -> Result<(), Fault> {
		let saved = (self.gpr, self.rip, self.rflags);
		self.journal.clear();
		self.checkpoint = None;
		let r = exec::step(self, bus);
		if r.is_err() {
			self.undo(bus);
			// a REP string instruction keeps its finished iterations: exec commits each one by
			// clearing the journal and recording a checkpoint
			let c = self.checkpoint.take().unwrap_or(saved);
			self.gpr = c.0;
			self.rip = c.1;
			self.rflags = c.2;
		}
		self.journal.clear();
		r
	}

	fn undo<B: Bus>(&mut self, bus: &mut B) {
		while let Some((a, b)) = self.journal.pop() {
			bus.write(a, &[b]);
		}
	}
}
