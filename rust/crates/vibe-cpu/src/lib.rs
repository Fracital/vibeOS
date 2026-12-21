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

mod cpuid;
mod exec;
pub mod flags;
pub mod fpu;
pub mod system;

pub const ES: usize = 0;
pub const CS: usize = 1;
pub const SS: usize = 2;
pub const DS: usize = 3;
pub const FS: usize = 4;
pub const GS: usize = 5;

/// Exception vectors.
pub mod vector {
	pub const DE: u8 = 0;
	pub const DB: u8 = 1;
	pub const BP: u8 = 3;
	pub const OF: u8 = 4;
	pub const BR: u8 = 5;
	pub const UD: u8 = 6;
	pub const NM: u8 = 7;
	pub const DF: u8 = 8;
	pub const TS: u8 = 10;
	pub const NP: u8 = 11;
	pub const SS: u8 = 12;
	pub const MF: u8 = 16;
	pub const XM: u8 = 19;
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

/// Memory, linear while paging is off and physical once CR0.PG is set. A false return is a
/// page fault; nothing may have been written then. The provided methods are the machine
/// side (ports, HLE callbacks) and default to an empty bus.
pub trait Bus {
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool;
	fn write(&mut self, addr: u64, data: &[u8]) -> bool;

	/// Reads memory without device side effects, for the undo journal; false skips journaling
	/// (MMIO, whose writes cannot be undone anyway).
	fn peek(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		self.read(addr, buf)
	}

	/// IN of `size` bytes (1, 2 or 4).
	fn io_read(&mut self, _port: u16, _size: u8) -> u32 {
		u32::MAX
	}

	fn io_write(&mut self, _port: u16, _size: u8, _value: u32) {}

	/// VMware backdoor I/O on ports 0x5658 / 0x5659 when EAX == 0x564D5868 ('VMXh').
	/// `regs` holds `[eax, ebx, ecx, edx, esi, edi]`. Returns true when handled.
	fn vmware_backdoor(&mut self, _regs: &mut [u32; 6]) -> bool {
		false
	}

	/// RDMSR of a device MSR (x2APIC 0x800-0x83F, Hyper-V 0x40000000-0x400000FF,
	/// IA32_TSC_DEADLINE); None keeps the CPU's own stored value.
	fn msr_read(&mut self, _idx: u32) -> Option<u64> {
		None
	}

	/// WRMSR of a device MSR; false stores the value in the CPU for RDMSR to return.
	fn msr_write(&mut self, _idx: u32, _value: u64) -> bool {
		false
	}

	/// Hypervisor CPUID leaf (0x40000000-0x400000FF); None falls back to the CPU's built-in table.
	fn cpuid(&mut self, _leaf: u32, _sub: u32) -> Option<[u32; 4]> {
		None
	}

	/// The HLE trap `FE 38 id`: RIP already points past it. False raises #UD.
	fn callback(&mut self, _cpu: &mut Cpu, _id: u8) -> bool {
		false
	}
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

pub(crate) const ICACHE_SIZE: usize = 32768;

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum Width {
	W8 = 0,
	W16 = 1,
	W32 = 2,
	W64 = 3,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum AluOp {
	Add = 0,
	Sub = 1,
	Cmp = 2,
	And = 3,
	Or = 4,
	Xor = 5,
	Test = 6,
	Adc = 7,
	Sbb = 8,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum ShiftOp {
	Shl = 0,
	Shr = 1,
	Sar = 2,
	Rol = 3,
	Ror = 4,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum BtOp {
	Bt = 0,
	Bts = 1,
	Btr = 2,
	Btc = 3,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum SseMovKind {
	Full128Aligned = 0,
	Full128Unaligned = 1,
	Low64ZeroHigh = 2,
	Low32ZeroHigh = 3,
	Low32KeepHigh = 4,
	Low64KeepHigh = 5,
	High64KeepLow = 6,
	HighToLow64 = 7,
	LowToHigh64 = 8,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum SseBinOp {
	Xor = 0,
	Or = 1,
	And = 2,
	Andn = 3,
	Pcmpeqb = 4,
	Pcmpeqw = 5,
	Pcmpeqd = 6,
	Pcmpeqq = 7,
	Paddb = 8,
	Paddw = 9,
	Paddd = 10,
	Paddq = 11,
	Psubb = 12,
	Psubw = 13,
	Psubd = 14,
	Psubq = 15,
	Punpcklbw = 16,
	Punpcklwd = 17,
	Punpckldq = 18,
	Punpcklqdq = 19,
	Punpckhbw = 20,
	Punpckhwd = 21,
	Punpckhdq = 22,
	Punpckhqdq = 23,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum BitCountOp {
	Tzcnt = 0,
	Lzcnt = 1,
	Popcnt = 2,
}

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum MulDivOp {
	Mul = 0,
	Imul = 1,
	Div = 2,
	Idiv = 3,
}

/// Pre-decoded micro-op for the hottest x86 instructions, avoiding iced-x86 metadata
/// lookups and register-save rollback overhead on the fast path.
#[derive(Clone, Copy, Default)]
pub(crate) enum FastOp {
	#[default]
	Generic,
	/// Generic instruction that may modify segment registers, CR0/CR3/CR4, mode or CPL.
	GenericSys,
	AluRR { op: AluOp, dst: u8, src: u8, w: Width },
	AluRI { op: AluOp, dst: u8, w: Width, imm: u64 },
	AluRM { op: AluOp, dst: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	AluMR { op: AluOp, src: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	AluMI { op: AluOp, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64, imm: i32 },
	IncDecR { inc: bool, dst: u8, w: Width },
	IncDecM { inc: bool, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	NegNotR { neg: bool, dst: u8, w: Width },
	NegNotM { neg: bool, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	MovRR { dst: u8, src: u8, w: Width },
	MovRI { dst: u8, w: Width, imm: u64 },
	MovRM { dst: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	MovMR { src: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	MovMI { w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64, imm: i32 },
	MovzxRR { dst: u8, src: u8, dw: Width, sw: Width },
	MovzxRM { dst: u8, dw: Width, sw: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	MovsxRR { dst: u8, src: u8, dw: Width, sw: Width },
	MovsxRM { dst: u8, dw: Width, sw: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	Lea { dst: u8, w: Width, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	ShiftRI { op: ShiftOp, dst: u8, w: Width, imm: u8 },
	ShiftRC { op: ShiftOp, dst: u8, w: Width },
	ShiftMI { op: ShiftOp, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64, imm: u8 },
	ShiftMC { op: ShiftOp, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	CmovRR { cc: u8, dst: u8, src: u8, w: Width },
	CmovRM { cc: u8, dst: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	SetccR { cc: u8, dst: u8 },
	SetccM { cc: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	XchgRR { dst: u8, src: u8, w: Width },
	XchgMR { reg: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	XaddRR { dst: u8, src: u8, w: Width },
	XaddMR { src: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	CmpxchgRR { dst: u8, src: u8, w: Width },
	CmpxchgMR { src: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	ImulRR { dst: u8, src: u8, w: Width },
	ImulRM { dst: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	ImulRRI { dst: u8, src: u8, w: Width, imm: i32 },
	MulDivR { op: MulDivOp, src: u8, w: Width },
	BtRR { op: BtOp, dst: u8, src: u8, w: Width },
	BtRI { op: BtOp, dst: u8, w: Width, bit: u8 },
	BtMI { op: BtOp, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64, bit: u8 },
	SignExtAcc { from_w: Width, to_rax: bool },
	BsfBsrRR { bsr: bool, dst: u8, src: u8, w: Width },
	BsfBsrRM { bsr: bool, dst: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	BitCountRR { op: BitCountOp, dst: u8, src: u8, w: Width },
	BitCountRM { op: BitCountOp, dst: u8, w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	BswapR { dst: u8, w: Width },
	Jcc { cc: u8, target: u64 },
	JmpRel { target: u64 },
	JmpIndR { reg: u8, w: Width },
	JmpIndM { w: Width, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	CallRel { size: u8, target: u64 },
	CallIndR { size: u8, reg: u8, w: Width },
	CallIndM { size: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	RetNear { size: u8, imm16: u16 },
	Leave { size: u8 },
	PushR { src: u8, size: u8 },
	PushI { size: u8, imm: u64 },
	PushM { size: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	PopR { dst: u8, size: u8 },
	PopM { size: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	Pushf { size: u8 },
	Popf { size: u8 },
	CliSti { sti: bool },
	MovFromCr8 { dst: u8, w64: bool },
	MovToCr8 { src: u8 },
	Swapgs,
	Rdtsc,
	FlagMod { bit: u64, set: bool },
	SseMovRR { kind: SseMovKind, dst: u8, src: u8 },
	SseMovRM { kind: SseMovKind, dst: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	SseMovMR { kind: SseMovKind, src: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	SseMovGpr { to_xmm: bool, qword: bool, xmm: u8, gpr: u8 },
	SseBinRR { op: SseBinOp, dst: u8, src: u8 },
	SseBinRM { op: SseBinOp, dst: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	SsePshufdRR { dst: u8, src: u8, imm: u8 },
	SsePshufdRM { dst: u8, imm: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	SseShiftImm { right: bool, dst: u8, imm: u8 },
	SseMovmsk { kind: u8, dst: u8, src: u8 },
	Vzero { all: bool },
	VexMovRR { wide: bool, dst: u8, src: u8 },
	VexMovRM { aligned: bool, wide: bool, dst: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	VexMovMR { aligned: bool, wide: bool, src: u8, seg: u8, base: u8, idx: u8, scale_shift: u8, disp: u64 },
	VexBinRR { op: SseBinOp, wide: bool, dst: u8, src1: u8, src2: u8 },
	Nop,
}

#[derive(Clone, Copy)]
#[repr(C, align(64))]
pub(crate) struct FastEntry {
	pub(crate) ip: u64,
	pub(crate) raw_lo: u64,
	pub(crate) raw_hi: u64,
	pub(crate) fast: FastOp,
	pub(crate) asz: u8,
	pub(crate) mode_amd: u8,
	pub(crate) len: u8,
}

impl Default for FastEntry {
	fn default() -> Self {
		FastEntry {
			ip: 0,
			raw_lo: 0,
			raw_hi: 0,
			fast: FastOp::Generic,
			asz: 0,
			mode_amd: 0,
			len: 0,
		}
	}
}

fn alloc_icache_fast() -> Box<[FastEntry; ICACHE_SIZE]> {
	vec![FastEntry::default(); ICACHE_SIZE]
		.into_boxed_slice()
		.try_into()
		.unwrap_or_else(|_| unreachable!())
}

fn alloc_icache_ins() -> Box<[iced_x86::Instruction; ICACHE_SIZE]> {
	vec![iced_x86::Instruction::default(); ICACHE_SIZE]
		.into_boxed_slice()
		.try_into()
		.unwrap_or_else(|_| unreachable!())
}

/// Direct-mapped instruction fetch micro-TLB size (power of two).
pub(crate) const CODE_TLB_SIZE: usize = 64;

#[derive(Clone, Copy)]
pub(crate) struct CodePageCache {
	/// Packed `vpn | ((cpl_smep as u64) << 52)`, or u64::MAX when invalid.
	pub(crate) tag: u64,
	/// Cached 4 KiB-aligned physical page base.
	pub(crate) phys: u64,
	/// Matches `System::tlb_flush_seq` while valid.
	pub(crate) flush_seq: u64,
}

impl Default for CodePageCache {
	fn default() -> Self {
		CodePageCache { tag: u64::MAX, phys: 0, flush_seq: 0 }
	}
}

#[derive(Clone, Copy, Default)]
struct JournalChunk {
	addr: u64,
	data: [u8; 16],
	len: u8,
}

#[derive(Clone)]
pub(crate) struct Journal {
	inline: [JournalChunk; 4],
	inline_len: u8,
	overflow: Vec<(u64, u8)>,
}

impl Default for Journal {
	fn default() -> Self {
		Journal { inline: [JournalChunk::default(); 4], inline_len: 0, overflow: Vec::new() }
	}
}

impl Journal {
	#[inline(always)]
	pub(crate) fn clear(&mut self) {
		self.inline_len = 0;
		if !self.overflow.is_empty() {
			self.overflow.clear();
		}
	}

	#[inline(always)]
	pub(crate) fn record(&mut self, addr: u64, old: &[u8]) {
		let idx = self.inline_len as usize;
		if idx < 4 && old.len() <= 16 {
			let mut data = [0u8; 16];
			data[..old.len()].copy_from_slice(old);
			self.inline[idx] = JournalChunk { addr, data, len: old.len() as u8 };
			self.inline_len = (idx + 1) as u8;
		} else {
			self.record_overflow(addr, old);
		}
	}

	#[cold]
	#[inline(never)]
	fn record_overflow(&mut self, addr: u64, old: &[u8]) {
		for (i, &b) in old.iter().enumerate() {
			self.overflow.push((addr.wrapping_add(i as u64), b));
		}
	}

	#[cold]
	#[inline(never)]
	fn undo<B: Bus>(&mut self, bus: &mut B) {
		while let Some((a, b)) = self.overflow.pop() {
			bus.write(a, &[b]);
		}
		while self.inline_len > 0 {
			self.inline_len -= 1;
			let c = self.inline[self.inline_len as usize];
			bus.write(c.addr, &c.data[..c.len as usize]);
		}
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
	/// Control registers, descriptor tables, paging and halt state for a full machine.
	pub sys: system::System,
	/// x87, MMX and SSE registers.
	pub fpu: fpu::Fpu,
	pub(crate) journal: Journal,
	/// State after the last completed iteration of a REP string instruction.
	checkpoint: Option<([u64; 16], u64, u64)>,
	/// 64-entry direct-mapped instruction fetch micro-TLB.
	pub(crate) code_cache: [CodePageCache; CODE_TLB_SIZE],
	/// Direct-mapped verified fast-op decode cache.
	pub(crate) icache_fast: Box<[FastEntry; ICACHE_SIZE]>,
	/// Cold iced-x86 Instruction storage for `FastOp::Generic` / `GenericSys` entries.
	pub(crate) icache_ins: Box<[iced_x86::Instruction; ICACHE_SIZE]>,
	/// Cached bitmask of segments (bits 0..6 for ES..GS) known to be flat 32-bit
	/// (base == 0, limit == 0xFFFF_FFFF, present, not expand-down), updated on segment loads.
	pub(crate) flat_segs_mask: u8,
}

impl Cpu {
	/// A flat protected-mode CPU at CPL 3 in `mode` (the user-mode world vibe-cpu-diff tests
	/// against). A machine overwrites `sys` from its snapshot or reset state.
	pub fn new(mode: Mode) -> Cpu {
		let mut sys = system::System::default();
		sys.cr0 = system::CR0_PE | system::CR0_ET;
		sys.cpl = 3;
		sys.seg_attr = [0xF3, 0xFB, 0xF3, 0xF3, 0xF3, 0xF3];
		// an OS that enabled SSE and AVX state (what user code on Windows and Linux sees)
		sys.cr4 |= system::CR4_OSFXSR | (1 << 10) | (1 << 18);
		sys.xcr0 = 7;
		match mode {
			Mode::Bits64 => {
				sys.efer = system::EFER_LME | system::EFER_LMA;
				sys.seg_attr[CS] |= system::ATTR_L;
			}
			Mode::Bits32 => {
				for a in sys.seg_attr.iter_mut() {
					*a |= system::ATTR_DB;
				}
			}
			Mode::Bits16 => {}
		}
		let mut cpu = Cpu {
			gpr: [0; 16],
			rip: 0,
			rflags: 0x202,
			mode,
			seg: [Segment::default(); 6],
			amd: false,
			sys,
			fpu: fpu::Fpu::default(),
			journal: Journal::default(),
			checkpoint: None,
			code_cache: [CodePageCache::default(); CODE_TLB_SIZE],
			icache_fast: alloc_icache_fast(),
			icache_ins: alloc_icache_ins(),
			flat_segs_mask: 0,
		};
		cpu.refresh_flat_segs();
		cpu
	}

	/// Recomputes the cached flat-segment mask from the current segment descriptors and mode.
	#[inline]
	pub fn refresh_flat_segs(&mut self) {
		let mut m = 0u8;
		if self.mode == Mode::Bits32 && self.rflags & system::FLAG_VM == 0 {
			for s in 0..6 {
				let seg = &self.seg[s];
				let attr = self.sys.seg_attr[s];
				if seg.base == 0
					&& seg.limit == 0xFFFF_FFFF
					&& (attr & system::ATTR_P != 0)
					&& (attr & 0x1C != 0x14)
				{
					m |= 1u8 << s;
				}
			}
		}
		self.flat_segs_mask = m;
	}

	/// True when CS, DS, ES and SS are all flat 32-bit segments (base 0, limit 4 GiB, present).
	#[inline(always)]
	pub fn is_flat32(&self) -> bool {
		const CORE_SEGS: u8 = (1 << ES) | (1 << CS) | (1 << SS) | (1 << DS);
		(self.flat_segs_mask & CORE_SEGS) == CORE_SEGS
	}

	/// Executes one instruction (a whole REP string instruction counts as one).
	#[inline]
	pub fn step<B: Bus>(&mut self, bus: &mut B) -> Result<(), Fault> {
		self.sys.error = None;
		exec::step(self, bus)
	}

	#[cold]
	#[inline(never)]
	pub(crate) fn rollback_step_nosys<B: Bus>(
		&mut self,
		bus: &mut B,
		saved: ([u64; 16], u64, u64),
	) {
		self.undo(bus);
		// a REP string instruction keeps its finished iterations: exec commits each one by
		// clearing the journal and recording a checkpoint
		let c = self.checkpoint.take().unwrap_or(saved);
		self.gpr = c.0;
		self.rip = c.1;
		self.rflags = c.2;
	}

	#[cold]
	#[inline(never)]
	pub(crate) fn rollback_step<B: Bus>(
		&mut self,
		bus: &mut B,
		saved: ([u64; 16], u64, u64),
		saved_seg: ([Segment; 6], [u16; 6], Mode, u8),
	) {
		self.rollback_step_nosys(bus, saved);
		(self.seg, self.sys.seg_attr, self.mode, self.sys.cpl) = saved_seg;
		self.refresh_flat_segs();
	}

	/// Executes one instruction with machine semantics: a fault is delivered through the
	/// IVT or IDT instead of being returned, and the interrupt shadow of STI and MOV SS lasts
	/// exactly one instruction. Returns false if the instruction was not implemented.
	#[inline]
	pub fn run_step<B: Bus>(&mut self, bus: &mut B) -> bool {
		self.sys.inhibit = false;
		self.sys.icount += 1;
		match self.step(bus) {
			Ok(()) => true,
			Err(f) => self.handle_step_fault(bus, f),
		}
	}

	#[cold]
	#[inline(never)]
	fn handle_step_fault<B: Bus>(&mut self, bus: &mut B, f: Fault) -> bool {
		let ok = !f.unimplemented;
		if f.vector == vector::UD {
			#[cfg(not(target_arch = "wasm32"))]
			{
				static LOG_UD: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
				if *LOG_UD.get_or_init(|| std::env::var_os("VIBE_LOG_UD").is_some()) {
					let desc = exec::describe(self, bus);
					eprintln!(
						"[UD] unimpl={} cpl={} mode={:?} cr0={:#x} cr4={:#x} xcr0={:#x} mxcsr={:#x} {}",
						f.unimplemented,
						self.sys.cpl,
						self.mode,
						self.sys.cr0,
						self.sys.cr4,
						self.sys.xcr0,
						self.fpu.mxcsr,
						desc
					);
				}
			}
		}
		if f.unimplemented {
			self.sys.exit = Some(system::Exit::Unimplemented);
			self.sys.unimplemented = Some(exec::describe(self, bus));
		}
		let err = self.sys.error.take();
		exec::deliver(self, bus, f.vector, exec::Event::Exception(err));
		ok
	}

	/// The instruction at CS:RIP as `CS:IP code [bytes]`, for traces and logs.
	pub fn describe<B: Bus>(&mut self, bus: &mut B) -> String {
		exec::describe(self, bus)
	}

	/// True when a maskable interrupt can be taken before the next instruction.
	pub fn interruptible(&self) -> bool {
		self.rflags & flags::IF != 0 && !self.sys.inhibit
	}

	/// Delivers an external (hardware) interrupt and wakes the CPU from HLT.
	pub fn interrupt<B: Bus>(&mut self, bus: &mut B, vector: u8) {
		self.sys.halted = false;
		self.journal.clear();
		exec::deliver(self, bus, vector, exec::Event::External);
		self.journal.clear();
	}

	/// Reads guest memory at a linear address, through paging, as a supervisor access.
	/// Unmapped bytes read as zero; returns false if any byte was unmapped.
	pub fn read_linear<B: Bus>(&mut self, bus: &mut B, lin: u64, buf: &mut [u8]) -> bool {
		let mut ok = true;
		let mut i = 0;
		while i < buf.len() {
			let a = lin.wrapping_add(i as u64);
			let n = (buf.len() - i).min(0x1000 - (a & 0xFFF) as usize);
			self.sys.supervisor = true;
			let p = self.sys.translate(bus, a, system::Access::Read, 0);
			self.sys.supervisor = false;
			match p {
				Ok(p) => {
					bus.read(p, &mut buf[i..i + n]);
				}
				Err(_) => {
					buf[i..i + n].fill(0);
					ok = false;
				}
			}
			i += n;
		}
		ok
	}

	/// Writes guest memory at a linear address, through paging, as a supervisor access.
	pub fn write_linear<B: Bus>(&mut self, bus: &mut B, lin: u64, data: &[u8]) -> bool {
		let mut ok = true;
		let mut i = 0;
		while i < data.len() {
			let a = lin.wrapping_add(i as u64);
			let n = (data.len() - i).min(0x1000 - (a & 0xFFF) as usize);
			self.sys.supervisor = true;
			let p = self.sys.translate(bus, a, system::Access::Write, 0);
			self.sys.supervisor = false;
			match p {
				Ok(p) => {
					bus.write(p, &data[i..i + n]);
				}
				Err(_) => ok = false,
			}
			i += n;
		}
		ok
	}

	/// Loads a segment register the way the current mode does (real and V86 mode: base =
	/// selector * 16), for HLE code that sets ES or DS on return.
	pub fn load_segment<B: Bus>(&mut self, bus: &mut B, sreg: usize, selector: u16) -> bool {
		exec::load_segment(self, bus, sreg, selector).is_ok()
	}

	/// Recomputes [`Cpu::mode`] and CPL from CR0, EFLAGS.VM, EFER.LMA and the CS attributes.
	pub fn update_mode(&mut self) {
		let s = &self.sys;
		self.mode = if !s.protected() || self.rflags & system::FLAG_VM != 0 {
			Mode::Bits16
		} else if s.long_mode() && s.seg_attr[CS] & system::ATTR_L != 0 {
			Mode::Bits64
		} else if s.seg_attr[CS] & system::ATTR_DB != 0 {
			Mode::Bits32
		} else {
			Mode::Bits16
		};
		if !self.sys.protected() {
			self.sys.cpl = 0;
		} else if self.rflags & system::FLAG_VM != 0 {
			self.sys.cpl = 3;
		}
		self.refresh_flat_segs();
	}

	fn undo<B: Bus>(&mut self, bus: &mut B) {
		self.journal.undo(bus);
	}
}

#[cfg(test)]
mod vmware_backdoor_tests {
	use super::*;

	struct VmPortBus {
		mem: [u8; 64],
		last_port: u16,
		calls: u32,
	}

	impl Bus for VmPortBus {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let a = addr as usize;
			if a + buf.len() > self.mem.len() {
				return false;
			}
			buf.copy_from_slice(&self.mem[a..a + buf.len()]);
			true
		}
		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			let a = addr as usize;
			if a + data.len() > self.mem.len() {
				return false;
			}
			self.mem[a..a + data.len()].copy_from_slice(data);
			true
		}
		fn vmware_backdoor(&mut self, regs: &mut [u32; 6]) -> bool {
			let port = (regs[3] & 0xFFFF) as u16;
			if regs[0] != 0x564D_5868 || !matches!(port, 0x5658 | 0x5659) {
				return false;
			}
			self.last_port = port;
			self.calls += 1;
			if (regs[2] & 0xFFFF) == 10 {
				regs[0] = 6;
				regs[1] = 0x564D_5868;
				regs[2] = 0x0001_0000;
				return true;
			}
			false
		}
	}

	#[test]
	fn vmware_backdoor_in_and_out_ring3_dispatch() {
		let mut bus = VmPortBus { mem: [0; 64], last_port: 0, calls: 0 };
		// 0: IN EAX, DX (0xED)
		// 1: OUT DX, EAX (0xEF)
		bus.mem[0] = 0xED;
		bus.mem[1] = 0xEF;

		let mut cpu = Cpu::new(Mode::Bits32);
		for s in &mut cpu.seg {
			s.limit = 0xFFFF_FFFF;
		}
		// CPL 3 with IOPL=0 (no IOPB) must still dispatch VMware backdoor.
		cpu.gpr[0] = 0x564D_5868; // EAX = 'VMXh'
		cpu.gpr[1] = 10; // ECX = CMD_GETVERSION
		cpu.gpr[2] = 0x5658; // EDX = VMPORT_PORT
		cpu.rip = 0;
		assert!(cpu.step(&mut bus).is_ok());
		assert_eq!(bus.calls, 1);
		assert_eq!(bus.last_port, 0x5658);
		assert_eq!(cpu.gpr[0] as u32, 6);
		assert_eq!(cpu.gpr[3] as u32, 0x564D_5868);
		assert_eq!(cpu.gpr[1] as u32, 0x0001_0000);

		// OUT DX, EAX on 0x5659 with 'VMXh' also dispatches.
		cpu.gpr[0] = 0x564D_5868;
		cpu.gpr[1] = 10;
		cpu.gpr[2] = 0x5659;
		cpu.rip = 1;
		assert!(cpu.step(&mut bus).is_ok());
		assert_eq!(bus.calls, 2);
		assert_eq!(bus.last_port, 0x5659);
		assert_eq!(cpu.gpr[0] as u32, 6);
		assert_eq!(cpu.gpr[3] as u32, 0x564D_5868);

		// Non-magic IN EAX, DX at CPL 3 still faults with #GP(0).
		cpu.gpr[0] = 0x1234_5678;
		cpu.gpr[2] = 0x5658;
		cpu.rip = 0;
		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::GP);
	}

	struct CoExecPortBus {
		mem: [u8; 64],
		writes: Vec<(u16, u8, u32)>,
		reads: u32,
	}

	impl Bus for CoExecPortBus {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let a = addr as usize;
			if a + buf.len() > self.mem.len() {
				return false;
			}
			buf.copy_from_slice(&self.mem[a..a + buf.len()]);
			true
		}
		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			let a = addr as usize;
			if a + data.len() > self.mem.len() {
				return false;
			}
			self.mem[a..a + data.len()].copy_from_slice(data);
			true
		}
		fn io_read(&mut self, port: u16, size: u8) -> u32 {
			if matches!(port, 0x051B | 0x051C) && size == 1 {
				self.reads += 1;
				return 0x56;
			}
			0
		}
		fn io_write(&mut self, port: u16, size: u8, value: u32) {
			self.writes.push((port, size, value));
		}
	}

	#[test]
	fn hwnd_sync_port_0x51c_allowed_and_0x51b_faults_at_ring3_iopl0() {
		let mut bus = CoExecPortBus { mem: [0; 64], writes: Vec::new(), reads: 0 };
		// 0: IN AL, DX (0xEC)
		// 1: OUT DX, AL (0xEE)
		// 2: OUT DX, EAX (0xEF) - must still #GP(0) at CPL=3, IOPL=0
		// 3: IN EAX, DX (0xED) - must still #GP(0) at CPL=3, IOPL=0
		bus.mem[0] = 0xEC;
		bus.mem[1] = 0xEE;
		bus.mem[2] = 0xEF;
		bus.mem[3] = 0xED;

		let mut cpu = Cpu::new(Mode::Bits32);
		for s in &mut cpu.seg {
			s.limit = 0xFFFF_FFFF;
		}
		cpu.sys.cr0 |= system::CR0_PE;
		cpu.sys.cpl = 3;
		cpu.rflags &= !system::IOPL_MASK;

		// Retired co-exec port 0x51B must fault with #GP(0) at CPL=3, IOPL=0.
		cpu.gpr[0] = 0;
		cpu.gpr[2] = 0x051B;
		cpu.rip = 0;
		assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);
		assert_eq!(bus.reads, 0);

		cpu.gpr[0] = b'v' as u64;
		cpu.gpr[2] = 0x051B;
		cpu.rip = 1;
		assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);
		assert!(bus.writes.is_empty());

		// Non-byte OUT DX, EAX and IN EAX, DX on 0x51B still fault with #GP(0).
		cpu.gpr[0] = 0x1234_5678;
		cpu.gpr[2] = 0x051B;
		cpu.rip = 2;
		assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);
		cpu.rip = 3;
		assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);

		// Port 0x51C byte I/O (HWND client-rect sync) succeeds at CPL=3, IOPL=0.
		cpu.gpr[0] = 0;
		cpu.gpr[2] = 0x051C;
		cpu.rip = 0;
		assert!(cpu.step(&mut bus).is_ok());
		assert_eq!(bus.reads, 1);
		assert_eq!(cpu.gpr[0] & 0xFF, 0x56);

		cpu.gpr[0] = 0x56;
		cpu.gpr[2] = 0x051C;
		cpu.rip = 1;
		assert!(cpu.step(&mut bus).is_ok());
		assert_eq!(bus.writes, vec![(0x051C, 1, 0x56)]);

		// Non-byte OUT DX, EAX on 0x51C still faults with #GP(0).
		cpu.gpr[0] = 0x1234_5678;
		cpu.gpr[2] = 0x051C;
		cpu.rip = 2;
		assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);

		// Other ports at CPL=3, IOPL=0 still fault with #GP(0).
		cpu.gpr[2] = 0x051D;
		cpu.rip = 1;
		assert_eq!(cpu.step(&mut bus).unwrap_err().vector, vector::GP);
	}
}

#[cfg(test)]
mod fastop_wave14a_tests {
	use super::*;

	struct FlatRam(Vec<u8>);

	impl Bus for FlatRam {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let a = addr as usize;
			if a + buf.len() > self.0.len() {
				return false;
			}
			buf.copy_from_slice(&self.0[a..a + buf.len()]);
			true
		}
		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			let a = addr as usize;
			if a + data.len() > self.0.len() {
				return false;
			}
			self.0[a..a + data.len()].copy_from_slice(data);
			true
		}
	}

	#[test]
	fn fast_entry_fits_one_cache_line() {
		assert_eq!(std::mem::size_of::<FastEntry>(), 64);
		assert!(std::mem::size_of::<FastOp>() <= 32);
	}

	#[test]
	fn gs_base_sse2_atomics_and_cr8_fastop_parity() {
		let mut bus = FlatRam(vec![0u8; 0x40000]);
		let mut cpu = Cpu::new(Mode::Bits64);
		cpu.sys.cpl = 0;
		cpu.seg[GS].base = 0x10000;
		cpu.seg[FS].base = 0x12000;
		cpu.gpr[4] = 0x20000; // RSP
		cpu.gpr[1] = 0x14000; // RCX

		// Write GS:[0x30] = 0xDEAD_BEEF_CAFE_BABE
		bus.write(0x10030, &0xDEAD_BEEF_CAFE_BABEu64.to_le_bytes());
		// Write aligned 16 bytes at 0x14000
		let vec_bytes: [u8; 16] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
		bus.write(0x14000, &vec_bytes);

		// Program at 0x1000:
		// 0: mov rax, gs:[0x30]           ; 65 48 8B 04 25 30 00 00 00
		// 9: movaps xmm0, [rcx]            ; 0F 28 01
		// 12: movdqu [rsp+0x20], xmm0      ; F3 0F 7F 44 24 20
		// 18: pxor xmm1, xmm1              ; 66 0F EF C9
		// 22: pcmpeqb xmm1, [rcx]          ; 66 0F 74 09
		// 26: pmovmskb edx, xmm1           ; 66 0F D7 D1
		// 30: mov r8d, 0x05                ; 41 B8 05 00 00 00
		// 36: mov cr8, r8                  ; 45 0F 22 C0
		// 40: mov r9, cr8                  ; 4D 0F 20 C1
		// 44: cli                          ; FA
		// 45: pushfq                       ; 9C
		// 46: sti                          ; FB
		// 47: popfq                        ; 9D
		// 48: lock xadd [rcx], r8          ; F0 4C 0F C1 01
		// 53: mov rax, 0x0807060504030206  ; 48 B8 06 02 03 04 05 06 07 08
		// 63: lock cmpxchg [rcx], r8       ; F0 4C 0F B1 01
		// 68: vzeroupper                   ; C5 F8 77
		let code: &[u8] = &[
			0x65, 0x48, 0x8B, 0x04, 0x25, 0x30, 0x00, 0x00, 0x00,
			0x0F, 0x28, 0x01,
			0xF3, 0x0F, 0x7F, 0x44, 0x24, 0x20,
			0x66, 0x0F, 0xEF, 0xC9,
			0x66, 0x0F, 0x74, 0x09,
			0x66, 0x0F, 0xD7, 0xD1,
			0x41, 0xB8, 0x05, 0x00, 0x00, 0x00,
			0x45, 0x0F, 0x22, 0xC0,
			0x4D, 0x0F, 0x20, 0xC1,
			0xFA,
			0x9C,
			0xFB,
			0x9D,
			0xF0, 0x4C, 0x0F, 0xC1, 0x01,
			0x48, 0xB8, 0x06, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
			0xF0, 0x4C, 0x0F, 0xB1, 0x01,
			0xC5, 0xF8, 0x77,
		];
		bus.write(0x1000, code);
		cpu.rip = 0x1000;
		cpu.fpu.ymmh[0] = 0xAA;

		// Run twice to cover both decode-miss and icache-hit FastOp paths.
		for pass in 0..2 {
			bus.write(0x14000, &vec_bytes);
			cpu.rip = 0x1000;
			cpu.rflags = 0x202;
			cpu.fpu.ymmh[0] = 0xAA;
			while cpu.rip < 0x1000 + code.len() as u64 {
				cpu.step(&mut bus).unwrap();
			}
			assert_eq!(cpu.fpu.xmm[0], u128::from_le_bytes(vec_bytes), "pass {pass} movaps");
			let mut spilled = [0u8; 16];
			bus.read(0x20020, &mut spilled);
			assert_eq!(spilled, vec_bytes, "pass {pass} movdqu");
			assert_eq!(cpu.gpr[2], 0, "pass {pass} pmovmskb");
			assert_eq!(cpu.sys.cr8, 5, "pass {pass} cr8");
			assert_eq!(cpu.gpr[9], 5, "pass {pass} mov r9, cr8");
			assert_eq!(cpu.rflags & flags::IF, 0, "pass {pass} popfq restored IF=0");
			let mut q = [0u8; 8];
			bus.read(0x14000, &mut q);
			assert_eq!(u64::from_le_bytes(q), 0x0807_0605_0403_0201, "pass {pass} cmpxchg match");
			assert_eq!(cpu.fpu.ymmh[0], 0, "pass {pass} vzeroupper");
		}
	}

	#[test]
	fn sse_unaligned_and_fault_checks_in_fastop() {
		let mut bus = FlatRam(vec![0u8; 0x10000]);
		let mut cpu = Cpu::new(Mode::Bits64);
		cpu.gpr[1] = 0x4004; // unaligned!
		// movaps xmm0, [rcx] ; 0F 28 01
		bus.write(0x1000, &[0x0F, 0x28, 0x01]);
		cpu.rip = 0x1000;
		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::GP);
		assert_eq!(cpu.sys.error, Some(0));

		// With CR0.TS set, SSE raises #NM
		cpu.sys.cr0 |= system::CR0_TS;
		cpu.gpr[1] = 0x4000;
		cpu.rip = 0x1000;
		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::NM);
	}
}

#[cfg(test)]
mod rep_io_bulk_tests {
	use super::*;

	struct PioRamBus {
		ram: Vec<u8>,
		in_fifo: std::collections::VecDeque<u32>,
		out_log: Vec<(u16, u8, u32)>,
		write_calls: usize,
		read_calls: usize,
	}

	impl PioRamBus {
		fn new(size: usize) -> Self {
			Self {
				ram: vec![0u8; size],
				in_fifo: std::collections::VecDeque::new(),
				out_log: Vec::new(),
				write_calls: 0,
				read_calls: 0,
			}
		}
	}

	impl Bus for PioRamBus {
		fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			self.read_calls += 1;
			let a = addr as usize;
			if a + buf.len() > self.ram.len() {
				return false;
			}
			buf.copy_from_slice(&self.ram[a..a + buf.len()]);
			true
		}
		fn write(&mut self, addr: u64, data: &[u8]) -> bool {
			self.write_calls += 1;
			let a = addr as usize;
			if a + data.len() > self.ram.len() {
				return false;
			}
			self.ram[a..a + data.len()].copy_from_slice(data);
			true
		}
		fn peek(&mut self, addr: u64, buf: &mut [u8]) -> bool {
			let a = addr as usize;
			if a + buf.len() > self.ram.len() {
				return false;
			}
			buf.copy_from_slice(&self.ram[a..a + buf.len()]);
			true
		}
		fn io_read(&mut self, _port: u16, _size: u8) -> u32 {
			self.in_fifo.pop_front().unwrap_or(0)
		}
		fn io_write(&mut self, port: u16, size: u8, value: u32) {
			self.out_log.push((port, size, value));
		}
	}

	fn flat_32_cpu() -> Cpu {
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cpl = 0;
		for seg in 0..6 {
			cpu.seg[seg] = Segment { base: 0, limit: 0xFFFF_FFFF, big: true, ..Default::default() };
			cpu.sys.seg_attr[seg] = 0x0093;
		}
		cpu.rflags = 0x202;
		cpu
	}

	#[test]
	fn rep_insw_and_outsw_bulk_sector_parity() {
		let mut bus = PioRamBus::new(0x10000);
		for i in 0u16..256 {
			bus.in_fifo.push_back((i.wrapping_mul(0x0103) ^ 0xA55A) as u32);
		}
		// 32-bit mode: F3 66 6D = rep insw ; F3 66 6F = rep outsw
		bus.ram[0x1000..0x1006].copy_from_slice(&[0xF3, 0x66, 0x6D, 0xF3, 0x66, 0x6F]);

		let mut cpu = flat_32_cpu();
		cpu.rip = 0x1000;
		cpu.gpr[1] = 256; // ECX
		cpu.gpr[2] = 0x01F0; // DX
		cpu.gpr[7] = 0x4000; // EDI

		bus.write_calls = 0;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[7], 0x4200);
		assert_eq!(bus.write_calls, 1, "REP INSW should coalesce into one bulk bus write");
		for i in 0u16..256 {
			let expected = i.wrapping_mul(0x0103) ^ 0xA55A;
			let got = u16::from_le_bytes([bus.ram[0x4000 + (i as usize) * 2], bus.ram[0x4000 + (i as usize) * 2 + 1]]);
			assert_eq!(got, expected);
		}

		// Now REP OUTSW the same 256 words back out to port 0x01F0
		cpu.gpr[1] = 256; // ECX
		cpu.gpr[2] = 0x01F0; // DX
		cpu.gpr[6] = 0x4000; // ESI
		bus.read_calls = 0;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[6], 0x4200);
		// 1 fetch read + 1 bulk data read (or 1 if cached)
		assert!(bus.read_calls <= 2, "REP OUTSW should coalesce into one bulk bus read, got {}", bus.read_calls);
		assert_eq!(bus.out_log.len(), 256);
		for i in 0u16..256 {
			let expected = (i.wrapping_mul(0x0103) ^ 0xA55A) as u32;
			assert_eq!(bus.out_log[i as usize], (0x01F0, 2, expected));
		}
	}

	#[test]
	fn rep_insd_and_outsd_bulk_parity() {
		let mut bus = PioRamBus::new(0x10000);
		for i in 0u32..128 {
			bus.in_fifo.push_back(0x1020_3040u32.wrapping_add(i.wrapping_mul(0x0102_0304)));
		}
		// 32-bit mode: F3 6D = rep insd ; F3 6F = rep outsd
		bus.ram[0x1000..0x1004].copy_from_slice(&[0xF3, 0x6D, 0xF3, 0x6F]);

		let mut cpu = flat_32_cpu();
		cpu.rip = 0x1000;
		cpu.gpr[1] = 128;
		cpu.gpr[2] = 0x0CF8;
		cpu.gpr[7] = 0x5000;

		bus.write_calls = 0;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[7], 0x5200);
		assert_eq!(bus.write_calls, 1);

		cpu.gpr[1] = 128;
		cpu.gpr[6] = 0x5000;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[6], 0x5200);
		assert_eq!(bus.out_log.len(), 128);
		for i in 0u32..128 {
			let expected = 0x1020_3040u32.wrapping_add(i.wrapping_mul(0x0102_0304));
			assert_eq!(bus.out_log[i as usize], (0x0CF8, 4, expected));
		}
	}

	#[test]
	fn rep_insw_outsw_page_boundary_aligned_and_unaligned() {
		// Unaligned crossing at 0x2FFF (straddles page 0x2000 and 0x3000)
		let mut bus = PioRamBus::new(0x10000);
		for i in 0u16..32 {
			bus.in_fifo.push_back((0x2000 + i) as u32);
		}
		bus.ram[0x1000..0x1006].copy_from_slice(&[0xF3, 0x66, 0x6D, 0xF3, 0x66, 0x6F]);

		let mut cpu = flat_32_cpu();
		cpu.rip = 0x1000;
		cpu.gpr[1] = 32;
		cpu.gpr[2] = 0x01F0;
		cpu.gpr[7] = 0x2FF5; // 5 words before page edge, 1 straddling word at 0x2FFF..0x3000, 26 words on page 0x3000

		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[7], 0x2FF5 + 64);
		for i in 0usize..32 {
			let off = 0x2FF5 + i * 2;
			let got = u16::from_le_bytes([bus.ram[off], bus.ram[off + 1]]);
			assert_eq!(got, 0x2000 + i as u16);
		}

		cpu.gpr[1] = 32;
		cpu.gpr[6] = 0x2FF5;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[6], 0x2FF5 + 64);
		assert_eq!(bus.out_log.len(), 32);
		for i in 0usize..32 {
			assert_eq!(bus.out_log[i], (0x01F0, 2, (0x2000 + i as u16) as u32));
		}
	}

	#[test]
	fn rep_insw_page_fault_preserves_exact_progress() {
		let mut bus = PioRamBus::new(0x20000);
		// Set up 32-bit paging: PD at 0x8000, PT0 at 0x9000.
		// Map identity pages 0x1000 (code) and 0x2000 (dest page 0), leave 0x3000 unmapped.
		bus.ram[0x8000..0x8004].copy_from_slice(&(0x9000u32 | 0x07).to_le_bytes());
		bus.ram[0x9000 + 1 * 4..0x9000 + 2 * 4].copy_from_slice(&(0x1000u32 | 0x07).to_le_bytes());
		bus.ram[0x9000 + 2 * 4..0x9000 + 3 * 4].copy_from_slice(&(0x2000u32 | 0x07).to_le_bytes());
		// Page 3 (0x3000) intentionally not present.

		for i in 0u16..16 {
			bus.in_fifo.push_back((0x7000 + i) as u32);
		}
		bus.ram[0x1000..0x1003].copy_from_slice(&[0xF3, 0x66, 0x6D]);

		let mut cpu = flat_32_cpu();
		cpu.sys.cr3 = 0x8000;
		cpu.sys.cr0 |= system::CR0_PG | system::CR0_PE;
		cpu.rip = 0x1000;
		cpu.gpr[1] = 16; // 16 words = 32 bytes
		cpu.gpr[2] = 0x01F0;
		cpu.gpr[7] = 0x2FF0; // 8 words fit on mapped page 0x2000, 9th faults at 0x3000

		let err = cpu.step(&mut bus).unwrap_err();
		assert_eq!(err.vector, vector::PF);
		assert_eq!(cpu.sys.cr2, 0x3000);
		// Architectural progress after first 8 words committed:
		assert_eq!(cpu.gpr[1], 8);
		assert_eq!(cpu.gpr[7], 0x3000);
		assert_eq!(cpu.rip, 0x1000);
		// Exactly 8 words popped from I/O port and written to 0x2FF0..0x3000:
		assert_eq!(bus.in_fifo.len(), 8);
		for i in 0usize..8 {
			let off = 0x2FF0 + i * 2;
			let got = u16::from_le_bytes([bus.ram[off], bus.ram[off + 1]]);
			assert_eq!(got, 0x7000 + i as u16);
		}
	}

	#[test]
	fn rep_insw_outsw_df_set_backward() {
		let mut bus = PioRamBus::new(0x10000);
		for i in 0u16..8 {
			bus.in_fifo.push_back((0x5000 + i) as u32);
		}
		bus.ram[0x1000..0x1006].copy_from_slice(&[0xF3, 0x66, 0x6D, 0xF3, 0x66, 0x6F]);

		let mut cpu = flat_32_cpu();
		cpu.rflags |= flags::DF;
		cpu.rip = 0x1000;
		cpu.gpr[1] = 8;
		cpu.gpr[2] = 0x01F0;
		cpu.gpr[7] = 0x4100;

		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[7], 0x4100 - 16);
		for i in 0usize..8 {
			let off = 0x4100 - i * 2;
			let got = u16::from_le_bytes([bus.ram[off], bus.ram[off + 1]]);
			assert_eq!(got, 0x5000 + i as u16);
		}

		cpu.gpr[1] = 8;
		cpu.gpr[6] = 0x4100;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[1], 0);
		assert_eq!(cpu.gpr[6], 0x4100 - 16);
		assert_eq!(bus.out_log.len(), 8);
		for i in 0usize..8 {
			assert_eq!(bus.out_log[i], (0x01F0, 2, (0x5000 + i as u16) as u32));
		}
	}
}
