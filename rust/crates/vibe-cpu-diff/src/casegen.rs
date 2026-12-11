//! Case generation. Every iced-x86 `Code` that is valid in a mode, user-mode safe and
//! supported by the reference CPU is a candidate; a case is one instance of it with random
//! registers (ModRM, SIB, REX/VEX register fields and immediates are randomized by building
//! the bytes from the opcode table and keeping the first decode that yields the target
//! Code), random input state, and memory operands steered into mapped pages.
//!
//! Each case runs one instruction followed by a block of `ud2`. Branch targets land in that
//! block, so a JIT engine that runs on past the instruction stops at the same address the
//! reference reports.

use std::collections::BTreeMap;

use iced_x86::{
	Code, CpuidFeature, Decoder, DecoderOptions, Encoder, EncodingKind, FlowControl, Formatter, Instruction, IntelFormatter,
	MandatoryPrefix, Mnemonic, OpCodeOperandKind, OpCodeTableKind, OpKind, Register,
};

use crate::case::{Case, FpuIn, Page};
use crate::layout::*;
use crate::prng::{page_seed, Rng};

pub const CLASSES: &[&str] = &["alu", "shift", "muldiv", "bit", "string", "stack", "flow", "x87", "mmx", "sse", "avx", "bmi", "prefix", "edge", "long"];

/// The general-purpose integer classes; the synthetic classes draw their Codes from these.
pub const INT_CLASSES: &[&str] = &["alu", "shift", "muldiv", "bit", "string", "stack", "flow", "bmi"];

/// How a case is built from its Code.
///
/// - `Prefix`: one to three extra legacy prefixes in front (segment overrides, redundant
///   0x66/0x67, F2/F3 on non-string instructions) and in 64-bit mode sometimes a REX byte
///   before them, which the CPU ignores because it is not adjacent to the opcode.
/// - `Edge`: registers from the boundary-value table, shift counts around the operand
///   width, and memory operands that straddle a page boundary (the next page unmapped
///   half the time) or, in 16-bit mode, the 64 KiB segment limit.
/// - `Long`: 64-bit only; a REX prefix on three cases in four and RIP-relative memory
///   operands on half, so REX.B/X/R, SPL..DIL against AH..BH and RIP wrap get coverage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Variant {
	Plain,
	Prefix,
	Edge,
	Long,
}

pub fn variant_of(class: &str) -> Variant {
	match class {
		"prefix" => Variant::Prefix,
		"edge" => Variant::Edge,
		"long" => Variant::Long,
		_ => Variant::Plain,
	}
}

/// FS and GS base for 64-bit cases with an FS or GS override.
pub const FSGS64_BASE: u64 = 0x0000_4000_0000_0000;

/// Bytes of `ud2` placed after the instruction; branch targets are even offsets inside it.
pub const UD2_BLOCK: usize = 64;

const ALLOWED_FEATURES: &[CpuidFeature] = &[
	CpuidFeature::INTEL8086,
	CpuidFeature::INTEL186,
	CpuidFeature::INTEL286,
	CpuidFeature::INTEL386,
	CpuidFeature::INTEL486,
	CpuidFeature::X64,
	CpuidFeature::CMOV,
	CpuidFeature::CX8,
	CpuidFeature::CMPXCHG16B,
	CpuidFeature::FPU,
	CpuidFeature::FPU287,
	CpuidFeature::FPU387,
	CpuidFeature::MMX,
	CpuidFeature::SSE,
	CpuidFeature::SSE2,
	CpuidFeature::SSE3,
	CpuidFeature::SSSE3,
	CpuidFeature::SSE4_1,
	CpuidFeature::SSE4_2,
	CpuidFeature::SSE4A,
	CpuidFeature::POPCNT,
	CpuidFeature::LZCNT,
	CpuidFeature::BMI1,
	CpuidFeature::BMI2,
	CpuidFeature::ADX,
	CpuidFeature::MOVBE,
	CpuidFeature::AVX,
	CpuidFeature::AVX2,
	CpuidFeature::FMA,
	CpuidFeature::F16C,
	CpuidFeature::AES,
	CpuidFeature::PCLMULQDQ,
	CpuidFeature::SHA,
	CpuidFeature::MULTIBYTENOP,
	CpuidFeature::PAUSE,
];

fn mnemonic_excluded(m: Mnemonic) -> bool {
	use Mnemonic::*;
	matches!(
		m,
		Int | Int1 | Int3 | Into | Syscall | Sysenter | Sysexit | Sysret | Hlt | In | Insb | Insw | Insd | Out | Outsb | Outsw | Outsd | Cli
			| Sti | Ud0 | Ud1 | Ud2 | Iret | Iretd | Iretq | Retf | Lds | Les | Lfs | Lgs | Lss | Bound | Arpl | Lar | Lsl | Verr
			| Verw | Sgdt | Sidt | Sldt | Str | Smsw | Lmsw | Cpuid | Rdtsc | Rdtscp | Rdpmc | Xgetbv | Monitor | Mwait | Jmpe
			| Fnstenv | Fstenv | Fnsave | Fsave | Frstor | Fldenv | Xbegin | Xend | Xabort | Xtest | Enter | Prefetchw | Loadall
			| Fxsave | Fxsave64 | Fxrstor | Fxrstor64 | Fsetpm | Fneni | Fndisi | Feni | Fdisi
	)
}

fn kind_name(k: OpCodeOperandKind) -> String {
	format!("{k:?}")
}

/// Instruction class of a Code, or None when it is not generated.
pub fn classify(code: Code) -> Option<&'static str> {
	let op = code.op_code();
	let feats = code.cpuid_features();
	let m = code.mnemonic();
	let kinds: Vec<String> = op.op_kinds().iter().map(|k| kind_name(*k)).collect();
	if feats.contains(&CpuidFeature::FPU) || feats.contains(&CpuidFeature::FPU287) || feats.contains(&CpuidFeature::FPU387) {
		return Some("x87");
	}
	if kinds.iter().any(|k| k.starts_with("mm_")) {
		return Some("mmx");
	}
	if feats.iter().any(|f| matches!(f, CpuidFeature::BMI1 | CpuidFeature::BMI2 | CpuidFeature::ADX | CpuidFeature::LZCNT | CpuidFeature::POPCNT)) {
		return Some("bmi");
	}
	if op.encoding() == EncodingKind::VEX {
		return Some("avx");
	}
	if kinds.iter().any(|k| k.starts_with("xmm")) || feats.iter().any(|f| matches!(f, CpuidFeature::SSE | CpuidFeature::SSE2 | CpuidFeature::SSE3)) {
		return Some("sse");
	}
	if code.is_string_instruction() {
		return Some("string");
	}
	if code.flow_control() != FlowControl::Next {
		return Some("flow");
	}
	if code.is_stack_instruction() {
		return Some("stack");
	}
	use Mnemonic::*;
	Some(match m {
		Rol | Ror | Rcl | Rcr | Shl | Sal | Shr | Sar | Shld | Shrd => "shift",
		Mul | Imul | Div | Idiv => "muldiv",
		Bt | Bts | Btr | Btc | Bsf | Bsr => "bit",
		_ => "alu",
	})
}

/// True when the Code can be generated in `mode`.
pub fn eligible(code: Code, mode: u8) -> bool {
	if code == Code::INVALID || code.mnemonic() == Mnemonic::INVALID {
		return false;
	}
	let op = code.op_code();
	if !op.is_instruction() {
		return false;
	}
	let in_mode = match mode {
		16 => op.mode16() && op.amd_decoder16(),
		32 => op.mode32() && op.amd_decoder32(),
		_ => op.mode64() && op.amd_decoder64(),
	};
	if !in_mode || !op.cpl3() || op.is_privileged() || op.is_input_output() || op.is_save_restore() || op.must_be_cpl0() {
		return false;
	}
	if !matches!(op.encoding(), EncodingKind::Legacy | EncodingKind::VEX) {
		return false;
	}
	if !code.cpuid_features().iter().all(|f| ALLOWED_FEATURES.contains(f)) {
		return false;
	}
	// bswap with a 16-bit operand is undefined; hardware and emulators legitimately differ
	if mnemonic_excluded(code.mnemonic()) || matches!(code, Code::Bswap_r16) {
		return false;
	}
	let name = format!("{code:?}");
	if name.contains("ptr16") || name.contains("_m1616") || name.contains("_m1632") || name.contains("_m1664") {
		return false;
	}
	for k in op.op_kinds() {
		let n = kind_name(*k);
		if n.starts_with("seg_reg") || n.starts_with("k_") || n.starts_with("kp1") || n.starts_with("zmm") || n.starts_with("tmm")
			|| n.starts_with("bnd") || n.starts_with("cr_") || n.starts_with("dr_") || n.starts_with("tr_") || n.starts_with("mem_vsib")
			|| n.starts_with("farbr") || n.starts_with("xbegin") || n == "mem_mpx" || n == "mem_mib" || n == "sibmem"
			|| matches!(n.as_str(), "es" | "cs" | "ss" | "ds" | "fs" | "gs")
		{
			return false;
		}
	}
	classify(code).is_some()
}

/// Codes per class for a mode.
pub fn code_table(mode: u8) -> BTreeMap<&'static str, Vec<Code>> {
	let mut t: BTreeMap<&'static str, Vec<Code>> = BTreeMap::new();
	for code in Code::values() {
		if eligible(code, mode) {
			t.entry(classify(code).unwrap()).or_default().push(code);
		}
	}
	t
}

/// Builds instruction bytes for `code` with random register fields. Returns the decoded
/// instruction and its bytes, or None after `tries` misses.
pub fn encode_random(code: Code, mode: u8, rip: u64, rng: &mut Rng, tries: u32) -> Option<(Instruction, Vec<u8>)> {
	encode_random_rex(code, mode, rip, rng, tries, false)
}

/// [`encode_random`], with `force_rex` putting a REX prefix on every 64-bit legacy encoding.
pub fn encode_random_rex(code: Code, mode: u8, rip: u64, rng: &mut Rng, tries: u32, force_rex: bool) -> Option<(Instruction, Vec<u8>)> {
	let op = code.op_code();
	let kinds: Vec<String> = op.op_kinds().iter().map(|k| kind_name(*k)).collect();
	let reg_only = kinds.iter().any(|k| k.ends_with("_rm") || k == "r16_reg_mem" || k == "r32_reg_mem" || k == "r64_reg_mem");
	let mem_only = kinds.iter().any(|k| k == "mem" || k == "mem_offs");
	let or_mem = kinds.iter().any(|k| k.ends_with("_or_mem"));
	let embedded = kinds.iter().any(|k| k.ends_with("_opcode"));
	let uses_vvvv = kinds.iter().any(|k| k.ends_with("_vvvv"));
	let nregs = if mode == 64 { 16 } else { 8 };
	for _ in 0..tries {
		let mut b: Vec<u8> = Vec::with_capacity(24);
		let osz = op.operand_size();
		let asz = op.address_size();
		let need66 = (osz == 16 && mode != 16) || (osz == 32 && mode == 16);
		let need67 = (asz == 16 && mode == 32) || (asz == 32 && mode != 32) || (asz == 16 && mode == 64);
		let modrm = |rng: &mut Rng| -> u8 {
			let mut md = (rng.below(4)) as u8;
			if reg_only || (or_mem && !mem_only && rng.chance(1, 2)) {
				md = 3;
			} else if mem_only || or_mem {
				md = rng.below(3) as u8;
			}
			let mut reg = rng.below(8) as u8;
			let mut rm = rng.below(8) as u8;
			if op.is_group() {
				reg = op.group_index() as u8;
			}
			if op.is_rm_group() {
				md = 3;
				rm = op.rm_group_index() as u8;
			}
			(md << 6) | (reg << 3) | rm
		};
		match op.encoding() {
			EncodingKind::Legacy => {
				if need67 {
					b.push(0x67);
				}
				if need66 && op.mandatory_prefix() != MandatoryPrefix::P66 {
					b.push(0x66);
				}
				match op.mandatory_prefix() {
					MandatoryPrefix::P66 => b.push(0x66),
					MandatoryPrefix::PF3 => b.push(0xF3),
					MandatoryPrefix::PF2 => b.push(0xF2),
					_ => {}
				}
				if mode == 64 {
					let w = op.w() == 1 || (osz == 64 && !op.default_op_size64() && !op.force_op_size64());
					if w || force_rex || rng.chance(1, 2) {
						b.push(0x40 | if w { 8 } else { 0 } | (rng.below(8) as u8));
					}
				}
				match op.table() {
					OpCodeTableKind::T0F => b.push(0x0F),
					OpCodeTableKind::T0F38 => b.extend_from_slice(&[0x0F, 0x38]),
					OpCodeTableKind::T0F3A => b.extend_from_slice(&[0x0F, 0x3A]),
					_ => {}
				}
				let oc = op.op_code();
				if op.op_code_len() == 2 {
					b.push((oc >> 8) as u8);
				}
				let mut last = oc as u8;
				if embedded {
					last |= rng.below(8) as u8;
				}
				b.push(last);
			}
			EncodingKind::VEX => {
				let rxb: u8 = if mode == 64 { rng.below(8) as u8 } else { 7 };
				let mmmmm: u8 = match op.table() {
					OpCodeTableKind::T0F => 1,
					OpCodeTableKind::T0F38 => 2,
					OpCodeTableKind::T0F3A => 3,
					_ => 1,
				};
				let w = if op.is_wig() || (mode != 64 && op.is_wig32()) { rng.below(2) as u8 } else { op.w() as u8 };
				let l = if op.is_lig() { rng.below(2) as u8 } else { op.l() as u8 };
				let vvvv = if uses_vvvv { rng.below(nregs) as u8 } else { 0 };
				let pp: u8 = match op.mandatory_prefix() {
					MandatoryPrefix::P66 => 1,
					MandatoryPrefix::PF3 => 2,
					MandatoryPrefix::PF2 => 3,
					_ => 0,
				};
				if need67 {
					b.push(0x67);
				}
				b.push(0xC4);
				b.push((rxb << 5) | mmmmm);
				b.push((w << 7) | ((!vvvv & 0xF) << 3) | (l << 2) | pp);
				b.push(op.op_code() as u8);
			}
			_ => return None,
		}
		b.push(modrm(rng));
		for _ in 0..12 {
			b.push(rng.byte());
		}
		let mut d = Decoder::with_ip(mode as u32, &b, rip, DecoderOptions::NONE);
		let ins = d.decode();
		if ins.code() == code && !ins.has_lock_prefix() {
			let len = ins.len();
			b.truncate(len);
			return Some((ins, b));
		}
	}
	None
}

fn addr_mask(asz: u32) -> u64 {
	match asz {
		16 => 0xFFFF,
		32 => 0xFFFF_FFFF,
		_ => u64::MAX,
	}
}

fn reg_index(r: Register) -> Option<usize> {
	let f = r.full_register();
	let i = match f {
		Register::RAX => 0,
		Register::RCX => 1,
		Register::RDX => 2,
		Register::RBX => 3,
		Register::RSP => 4,
		Register::RBP => 5,
		Register::RSI => 6,
		Register::RDI => 7,
		Register::R8 => 8,
		Register::R9 => 9,
		Register::R10 => 10,
		Register::R11 => 11,
		Register::R12 => 12,
		Register::R13 => 13,
		Register::R14 => 14,
		Register::R15 => 15,
		_ => {
			// in 16/32-bit modes full_register of EAX is RAX as well; anything else is not a GPR
			return None;
		}
	};
	Some(i)
}

const EDGE: &[u64] = &[
	0,
	1,
	2,
	0x7F,
	0x80,
	0xFF,
	0x7FFF,
	0x8000,
	0xFFFF,
	0x7FFF_FFFF,
	0x8000_0000,
	0xFFFF_FFFF,
	0x7FFF_FFFF_FFFF_FFFF,
	0x8000_0000_0000_0000,
	u64::MAX,
	0xFFFF_FFFF_FFFF_FF80,
];

fn rand_value(rng: &mut Rng, mode: u8) -> u64 {
	let v = match rng.below(8) {
		0 | 1 => rng.below(256),
		2 | 3 => *rng.pick(EDGE),
		4 => rng.next() & 0xFFFF,
		_ => rng.next(),
	};
	if mode == 64 { v } else { v & 0xFFFF_FFFF }
}

const F64S: &[u64] = &[
	0x0000_0000_0000_0000,
	0x8000_0000_0000_0000,
	0x3FF0_0000_0000_0000,
	0xBFF8_0000_0000_0000,
	0x4000_0000_0000_0000,
	0x7FF0_0000_0000_0000,
	0xFFF0_0000_0000_0000,
	0x7FF8_0000_0000_0000,
	0x0000_0000_0000_0001,
	0x4059_0000_0000_0000,
	0x41DF_FFFF_FFC0_0000,
	0xC1E0_0000_0000_0000,
	0x3FE0_0000_0000_0000,
	0x400921FB54442D18,
	0x43E0_0000_0000_0000,
	0x3E70_0000_0000_0000,
];

const F32S: &[u32] = &[
	0, 0x8000_0000, 0x3F80_0000, 0xBFC0_0000, 0x4000_0000, 0x7F80_0000, 0xFF80_0000, 0x7FC0_0000, 1, 0x42C8_0000, 0x4F00_0000, 0xCF00_0000,
	0x3F00_0000, 0x4049_0FDB, 0x5F00_0000, 0x3380_0000,
];

fn rand_vec(rng: &mut Rng, nregs: usize) -> Vec<u8> {
	let mut v = vec![0u8; nregs * 32];
	for chunk in v.chunks_mut(8) {
		let x: u64 = match rng.below(4) {
			0 => *rng.pick(F64S),
			1 => (*rng.pick(F32S) as u64) | ((*rng.pick(F32S) as u64) << 32),
			2 => rng.below(65536) * 0x0001_0001_0001_0001 & rng.next(),
			_ => rng.next(),
		};
		chunk.copy_from_slice(&x.to_le_bytes());
	}
	v
}

/// Data region base for a mode and address size; addresses are linear.
fn data_region(mode: u8, asz: u32, absolute: bool) -> (u64, u64) {
	match mode {
		16 if asz == 16 => (SEG16_BASE, DATA16),
		16 => (SEG16_BASE, DATA16),
		32 => (0, DATA_LOW),
		_ if asz == 32 || absolute => (0, DATA_LOW),
		_ => (0, DATA64),
	}
}

pub struct Built {
	pub case: Case,
	pub text: String,
}

pub fn format_ins(ins: &Instruction) -> String {
	let mut f = IntelFormatter::new();
	let mut s = String::new();
	f.format(ins, &mut s);
	s
}

fn page_of(a: u64) -> u64 {
	a & !0xFFF
}

/// Turns one decoded instruction (and its bytes) into a runnable case: registers, steered
/// memory, stack, branch targets, vector and x87 state, and the page list.
pub fn materialize(id: u64, mode: u8, rip: u64, ins: Instruction, bytes: Vec<u8>, rng: &mut Rng, source: &str) -> Option<Built> {
	materialize_v(id, mode, rip, ins, bytes, rng, source, Variant::Plain)
}

/// Puts extra prefixes in front of an encoded instruction (the `Prefix` variant). Returns
/// None when the result is not a valid, eligible integer instruction.
pub fn add_prefixes(bytes: &[u8], mode: u8, rip: u64, rng: &mut Rng) -> Option<(Instruction, Vec<u8>)> {
	const POOL: &[u8] = &[0x26, 0x2E, 0x36, 0x3E, 0x64, 0x65, 0x64, 0x65, 0x66, 0x67, 0xF2, 0xF3];
	let mut b: Vec<u8> = Vec::with_capacity(16);
	if mode == 64 && rng.chance(1, 4) {
		b.push(0x40 | rng.below(16) as u8);
	}
	for _ in 0..1 + rng.below(3) {
		b.push(*rng.pick(POOL));
	}
	b.extend_from_slice(bytes);
	if b.len() > 15 {
		return None;
	}
	let mut d = Decoder::with_ip(mode as u32, &b, rip, DecoderOptions::NONE);
	let ins = d.decode();
	if ins.is_invalid() || ins.len() != b.len() || ins.has_lock_prefix() || !eligible(ins.code(), mode) || !classify(ins.code()).is_some_and(|c| INT_CLASSES.contains(&c)) {
		return None;
	}
	Some((ins, b))
}

#[allow(clippy::too_many_arguments)]
pub fn materialize_v(id: u64, mode: u8, rip: u64, mut ins: Instruction, mut bytes: Vec<u8>, rng: &mut Rng, source: &str, variant: Variant) -> Option<Built> {
	let edge = variant == Variant::Edge;
	let mut fs_base = 0u64;
	let nregs: usize = if mode == 64 { 16 } else { 8 };
	let mut gpr = [0u64; 16];
	for g in gpr.iter_mut().take(nregs) {
		*g = rand_value(rng, mode);
	}
	if edge {
		for g in gpr.iter_mut().take(nregs) {
			if rng.chance(3, 4) {
				*g = *rng.pick(EDGE) & if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
			}
		}
	}
	let mut fixed = [false; 16];
	let seed = rng.next() as u32;
	let mut overlays: BTreeMap<u64, Vec<(u16, Vec<u8>)>> = BTreeMap::new();
	let mut need: Vec<u64> = Vec::new();
	let lin = |off: u64| if mode == 16 { SEG16_BASE + (off & 0xFFFF) } else { off };
	let m = ins.mnemonic();
	let flow = ins.flow_control();

	// stack first: rsp and rbp in the stack page (a memory operand based on rsp overrides it)
	let (stack_lin_base, stack_off) = match mode {
		64 => (0u64, STACK64 + 0x800 + rng.below(0x100) * 8),
		32 => (0, STACK32 + 0x800 + rng.below(0x100) * 4),
		_ => (SEG16_BASE, STACK16 + 0x800 + rng.below(0x100) * 2),
	};
	gpr[4] = stack_off;
	if ins.is_stack_instruction() || matches!(m, Mnemonic::Leave) {
		gpr[5] = stack_off + rng.below(0x40) * 2;
		fixed[5] = true;
	}
	fixed[4] = true;

	// string instructions: rsi and rdi in data, small counts
	if ins.is_string_instruction() || m == Mnemonic::Xlatb {
		let (base, region) = data_region(mode, 16, false);
		gpr[6] = region + 0x1000 + rng.below(0x200);
		// a source segment override to FS or GS moves SI into that segment
		let src_fsgs = ins.is_string_instruction() && matches!(ins.memory_segment(), Register::FS | Register::GS);
		if src_fsgs {
			gpr[6] = 0x1000 + (gpr[6] & 0x1FF);
			if mode == 64 {
				fs_base = FSGS64_BASE;
			}
			let sb = if mode == 64 { FSGS64_BASE } else { FS32_BASE };
			for d in [-0x1000i64, 0, 0x1000] {
				need.push(page_of(((sb + gpr[6]) as i64).wrapping_add(d) as u64));
			}
		}
		gpr[7] = region + 0x3000 + rng.below(0x200);
		if m == Mnemonic::Xlatb {
			gpr[3] = region + 0x1000 + rng.below(0x200);
			gpr[0] = (gpr[0] & !0xFF) | rng.below(256);
			fixed[3] = true;
		}
		if ins.has_rep_prefix() || ins.has_repne_prefix() {
			gpr[1] = rng.below(9);
		}
		fixed[6] = true;
		fixed[7] = true;
		fixed[1] = true;
		let regs: &[u64] = if m == Mnemonic::Xlatb { &[gpr[3]] } else if src_fsgs { &[gpr[7]] } else { &[gpr[6], gpr[7]] };
		for r in regs {
			let l = base.wrapping_add(*r);
			for d in [-0x1000i64, 0, 0x1000] {
				need.push(page_of((l as i64).wrapping_add(d) as u64));
			}
		}
	}

	// memory operand
	let mem_op = (0..ins.op_count()).any(|i| ins.op_kind(i) == OpKind::Memory);
	let mut mem_target: Option<u64> = None;
	if mem_op {
		let asz = if mode == 16 {
			if ins.memory_base().size() == 4 || ins.memory_index().size() == 4 { 32 } else { 16 }
		} else if ins.memory_base().size() == 4 || ins.memory_index().size() == 4 || (ins.memory_base() == Register::EIP) {
			32
		} else if mode == 32 {
			32
		} else {
			64
		};
		let base = ins.memory_base();
		let index = ins.memory_index();
		let scale = ins.memory_index_scale() as u64;
		let size = (ins.memory_size().size() as u64).max(1);
		let align = if rng.chance(3, 4) { 32 } else { 1 };
		let rip_rel = base == Register::RIP || base == Register::EIP;
		let absolute = base == Register::None && index == Register::None;
		let (mut lbase, mut region) = data_region(mode, asz, absolute || rip_rel);
		// FS and GS overrides: the 64 KiB LDT segment in 16/32-bit modes, FSGS64_BASE in 64-bit
		if !ins.is_string_instruction() && matches!(ins.memory_segment(), Register::FS | Register::GS) {
			if mode == 64 {
				fs_base = FSGS64_BASE;
				lbase = FSGS64_BASE;
			} else {
				lbase = FS32_BASE;
			}
			region = 0x1000;
		}
		let mut t = region + (rng.below(DATA_SPAN - 0x200) & !(align - 1)) + 0x100;
		if rip_rel {
			// a data page right after the code page keeps the displacement in range
			t = page_of(rip) + 0x1000 + (rng.below(0xE00) & !(align - 1));
		}
		if edge && !rip_rel {
			let back = rng.below(size + 1);
			t = if mode == 16 && asz == 16 && lbase == SEG16_BASE { 0x1_0000 - 1 - back } else { (t | 0xFFF) + 1 - back.max(1) };
		}
		let d = ins.memory_displacement64();
		let am = addr_mask(asz);
		if rip_rel || absolute {
			if mode == 16 && asz == 16 {
				t &= 0xFFFF;
			}
			ins.set_memory_displacement64(t);
			if absolute && mode == 64 && asz == 64 {
				ins.set_memory_displ_size(8);
				if ins.code() == Code::INVALID {
					return None;
				}
			}
			let mut enc = Encoder::new(mode as u32);
			match enc.encode(&ins, rip) {
				Ok(_) => bytes = enc.take_buffer(),
				Err(_) => return None,
			}
			let mut dec = Decoder::with_ip(mode as u32, &bytes, rip, DecoderOptions::NONE);
			ins = dec.decode();
		} else {
			let bi = reg_index(base);
			let ii = reg_index(index);
			match (bi, ii) {
				(Some(b), None) => {
					gpr[b] = t.wrapping_sub(d) & am;
					fixed[b] = true;
				}
				(None, Some(i)) => {
					let v = (t.wrapping_sub(d) & am) / scale;
					gpr[i] = v;
					t = v.wrapping_mul(scale).wrapping_add(d) & am;
					fixed[i] = true;
				}
				(Some(b), Some(i)) if b == i => {
					let v = (t.wrapping_sub(d) & am) / (1 + scale);
					gpr[b] = v;
					t = v.wrapping_mul(1 + scale).wrapping_add(d) & am;
					fixed[b] = true;
				}
				(Some(b), Some(i)) => {
					let iv = rng.below(64);
					gpr[i] = iv;
					gpr[b] = t.wrapping_sub(d).wrapping_sub(iv * scale) & am;
					fixed[b] = true;
					fixed[i] = true;
				}
				_ => return None,
			}
			// rsp may have been repointed into data: the stack region then follows it
		}
		let lt = lbase + (t & am);
		mem_target = Some(lt);
		for p in (page_of(lt.saturating_sub(16))..=page_of(lt.saturating_add(size + 16))).step_by(4096) {
			need.push(p);
		}
		// bt/bts/btr/btc with a register bit offset address memory relative to the offset
		if matches!(m, Mnemonic::Bt | Mnemonic::Bts | Mnemonic::Btr | Mnemonic::Btc) && ins.op_count() == 2 && ins.op1_kind() == OpKind::Register {
			if let Some(r) = reg_index(ins.op1_register()) {
				if !fixed[r] {
					gpr[r] = rng.below(256);
					fixed[r] = true;
				}
			}
		}
	}

	// count registers for shifts and rotates
	if matches!(m, Mnemonic::Rol | Mnemonic::Ror | Mnemonic::Rcl | Mnemonic::Rcr | Mnemonic::Shl | Mnemonic::Sal | Mnemonic::Shr | Mnemonic::Sar | Mnemonic::Shld | Mnemonic::Shrd)
		&& !fixed[1]
		&& rng.chance(3, 4)
	{
		gpr[1] = (gpr[1] & !0xFF) | rng.below(72);
	}
	if edge
		&& !fixed[1]
		&& matches!(m, Mnemonic::Rol | Mnemonic::Ror | Mnemonic::Rcl | Mnemonic::Rcr | Mnemonic::Shl | Mnemonic::Sal | Mnemonic::Shr | Mnemonic::Sar | Mnemonic::Shld | Mnemonic::Shrd | Mnemonic::Bt | Mnemonic::Bts | Mnemonic::Btr | Mnemonic::Btc)
	{
		gpr[1] = (gpr[1] & !0xFF) | *rng.pick(&[0u64, 1, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 0xFF]);
	}
	// div/idiv: a small high half keeps most cases from #DE
	if matches!(m, Mnemonic::Div | Mnemonic::Idiv) && !fixed[2] && rng.chance(3, 4) {
		gpr[2] = if rng.chance(1, 2) { 0 } else { rng.below(4) };
	}

	// branch targets inside the ud2 block
	let len = bytes.len() as u64;
	let code_end = rip + len;
	let target_off = rng.below((UD2_BLOCK / 2) as u64) * 2;
	let target = code_end + target_off;
	let ptr_mask = if mode == 64 { u64::MAX } else if mode == 32 { 0xFFFF_FFFF } else { 0xFFFF };
	let mut stack_writes: Vec<(u64, Vec<u8>)> = Vec::new();
	match flow {
		FlowControl::ConditionalBranch | FlowControl::UnconditionalBranch | FlowControl::Call => {
			let near = (0..ins.op_count()).any(|i| matches!(ins.op_kind(i), OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64));
			if near {
				ins.set_near_branch64(target);
				let mut enc = Encoder::new(mode as u32);
				match enc.encode(&ins, rip) {
					Ok(_) => bytes = enc.take_buffer(),
					Err(_) => return None,
				}
				if bytes.len() as u64 != len {
					return None;
				}
				if matches!(m, Mnemonic::Loop | Mnemonic::Loope | Mnemonic::Loopne | Mnemonic::Jcxz | Mnemonic::Jecxz | Mnemonic::Jrcxz) && rng.chance(1, 2) {
					gpr[1] = rng.below(3);
				}
			}
		}
		FlowControl::IndirectBranch | FlowControl::IndirectCall => {
			let tv = target & ptr_mask;
			if ins.op0_kind() == OpKind::Register {
				if let Some(r) = reg_index(ins.op0_register()) {
					gpr[r] = if mode == 16 { (gpr[r] & !0xFFFF) | tv } else { tv };
				}
			} else if let Some(lt) = mem_target {
				// far pointers (m16:16, m16:32, m16:64) carry a selector after the offset;
				// selector 0 makes the far transfer fault the same way on every engine
				let n = ins.memory_size().size();
				let mut b = tv.to_le_bytes()[..n.min(8)].to_vec();
				b.resize(n, 0);
				stack_writes.push((lt, b));
			}
		}
		FlowControl::Return => {
			let n = match ins.code() {
				Code::Retnw | Code::Retnw_imm16 => 2,
				Code::Retnd | Code::Retnd_imm16 => 4,
				_ => 8,
			};
			let sl = stack_lin_base + (gpr[4] & if mode == 16 { 0xFFFF } else { u64::MAX });
			stack_writes.push((sl, (target & ptr_mask).to_le_bytes()[..n].to_vec()));
		}
		_ => {}
	}

	// stack pages around rsp (and rbp for leave)
	for r in [gpr[4], gpr[5]] {
		let l = stack_lin_base + if mode == 16 { r & 0xFFFF } else if mode == 32 { r & 0xFFFF_FFFF } else { r };
		if mode == 64 && (l >> 47) != 0 {
			continue;
		}
		for dd in [-0x1000i64, 0] {
			let p = page_of((l as i64).wrapping_add(dd) as u64);
			if !page_forbidden(p) {
				need.push(p);
			}
		}
	}
	// 16-bit cases map their whole 64 KiB segment: every offset is then valid, as it is for
	// a real-mode program, and only limit violations fault
	if mode == 16 {
		for p in 0..16u64 {
			need.push(SEG16_BASE + p * 4096);
		}
	}

	// code page(s)
	let code_lin = lin(rip);
	let code_bytes_len = bytes.len() + UD2_BLOCK;
	for p in (page_of(code_lin)..=page_of(code_lin + code_bytes_len as u64)).step_by(4096) {
		need.push(p);
	}
	let mut code_blob = bytes.clone();
	for _ in 0..UD2_BLOCK / 2 {
		code_blob.extend_from_slice(&[0x0F, 0x0B]);
	}
	let mut writes: Vec<(u64, Vec<u8>)> = vec![(code_lin, code_blob)];
	writes.extend(stack_writes);

	need.sort_unstable();
	need.dedup();
	need.retain(|&p| !page_forbidden(p) && (mode == 64 || p < 0x1_0000_0000) && (p >> 47) == 0);
	// edge cases: drop the second page of a straddling access half the time, so it faults
	if edge && mode != 16 {
		if let Some(lt) = mem_target {
			let size = (ins.memory_size().size() as u64).max(1);
			let second = page_of(lt + size - 1);
			if second != page_of(lt) && rng.chance(1, 2) {
				need.retain(|&p| p != second);
			}
		}
	}
	if need.len() > MAX_PAGES {
		return None;
	}
	for (addr, data) in writes {
		for (i, byte) in data.iter().enumerate() {
			let a = addr + i as u64;
			let p = page_of(a);
			if !need.contains(&p) {
				return None;
			}
			let e = overlays.entry(p).or_default();
			let off = (a - p) as u16;
			match e.last_mut() {
				Some((o, v)) if *o as usize + v.len() == off as usize => v.push(*byte),
				_ => e.push((off, vec![*byte])),
			}
		}
	}
	let pages: Vec<Page> = need.iter().map(|&p| Page { addr: p, seed: page_seed(seed, p), overlays: overlays.remove(&p).unwrap_or_default() }).collect();

	// flags: random arithmetic flags, DF only for string instructions, AC always clear
	let mut fl = 0x202 | (rng.next() & 0x8D5);
	if ins.is_string_instruction() && rng.chance(1, 2) {
		fl |= 0x400;
	}

	let feats = ins.cpuid_features();
	let is_x87 = feats.iter().any(|f| matches!(f, CpuidFeature::FPU | CpuidFeature::FPU287 | CpuidFeature::FPU387));
	let uses_mm = (0..ins.op_count()).any(|i| ins.op_kind(i) == OpKind::Register && ins.op_register(i).is_mm());
	let uses_vec = !is_x87
		&& ((0..ins.op_count()).any(|i| ins.op_kind(i) == OpKind::Register && (ins.op_register(i).is_xmm() || ins.op_register(i).is_ymm()))
			|| feats.iter().any(|f| matches!(f, CpuidFeature::SSE | CpuidFeature::SSE2 | CpuidFeature::SSE3 | CpuidFeature::SSSE3 | CpuidFeature::SSE4_1 | CpuidFeature::SSE4_2 | CpuidFeature::AVX | CpuidFeature::AVX2 | CpuidFeature::FMA | CpuidFeature::F16C | CpuidFeature::AES | CpuidFeature::PCLMULQDQ | CpuidFeature::SHA | CpuidFeature::SSE4A)));
	let mut cmp = String::new();
	let vec = if uses_vec {
		cmp.push('v');
		let mut v = rand_vec(rng, 16);
		// x64.ts has no upper ymm halves: legacy SSE preserves them, so they start at zero
		// unless the instruction is VEX encoded and writes them
		if ins.encoding() != EncodingKind::VEX {
			for r in 0..16 {
				v[r * 32 + 16..r * 32 + 32].fill(0);
			}
		}
		Some(v)
	} else {
		None
	};
	let mxcsr = if uses_vec && rng.chance(1, 4) { 0x1F80 | ((rng.below(4) as u32) << 13) | if rng.chance(1, 4) { 0x8040 } else { 0 } } else { 0x1F80 };
	let fpu = if is_x87 {
		cmp.push('f');
		let mut st = [0u64; 8];
		for s in st.iter_mut() {
			*s = if rng.chance(1, 2) { *rng.pick(F64S) } else { (rng.next() & 0x800F_FFFF_FFFF_FFFF) | ((0x3F0 + rng.below(0x20)) << 52) };
		}
		let top = if rng.chance(1, 2) { 0 } else { rng.below(8) as u16 };
		let tw = if rng.chance(3, 4) { 0xFFu8 } else { rng.byte() };
		let cw = if rng.chance(3, 4) { 0x037F } else { 0x007F | ((rng.below(4) as u16) << 10) | ((rng.below(4) as u16) << 8) | 0x40 };
		Some(FpuIn { cw, sw: top << 11, tw, st })
	} else {
		None
	};
	let mm = if uses_mm {
		cmp.push('m');
		let mut a = [0u64; 8];
		for x in a.iter_mut() {
			*x = rand_value(rng, 64);
		}
		Some(a)
	} else {
		None
	};
	let text = format_ins(&ins);
	Some(Built {
		case: Case {
			id,
			mode,
			code: bytes,
			n: 1,
			rip,
			rflags: fl,
			gpr,
			fs_base,
			gs_base: fs_base,
			vec,
			mxcsr,
			fpu,
			mm,
			pages,
			cmp,
			codes: vec![format!("{:?}", ins.code())],
			seed,
			demand: false,
			source: source.to_string(),
		},
		text,
	})
}

/// Code address for a case: 64-bit cases alternate between a code page above 4 GiB and a low
/// one, at a random offset that sometimes puts the instruction across a page boundary.
pub fn pick_rip(mode: u8, rng: &mut Rng) -> u64 {
	let off = if rng.chance(1, 8) { 0xFF0 - rng.below(8) } else { rng.below(0x800) };
	match mode {
		64 => (if rng.chance(3, 4) { CODE64_HIGH } else { CODE64_LOW }) + off,
		32 => CODE32 + off,
		_ => CODE16 + off,
	}
}

/// Generates `count` cases for `mode` spread evenly over `classes`.
pub fn generate(mode: u8, classes: &[&str], count: usize, seed: u64, first_id: u64) -> Vec<Built> {
	let table = code_table(mode);
	let mut rng = Rng::new(seed ^ ((mode as u64) << 56));
	let mut out = Vec::with_capacity(count);
	let int_codes: Vec<Code> = INT_CLASSES.iter().filter_map(|c| table.get(c)).flatten().copied().collect();
	let picked: Vec<(&str, &Vec<Code>)> = classes
		.iter()
		.filter_map(|c| match variant_of(c) {
			Variant::Plain => table.get_key_value(c).map(|(k, v)| (*k, v)),
			Variant::Long if mode != 64 => None,
			_ => Some((*c, &int_codes)),
		})
		.collect();
	if picked.is_empty() {
		return out;
	}
	let mut id = first_id;
	let mut attempts = 0usize;
	while out.len() < count && attempts < count * 20 {
		attempts += 1;
		let (class, codes) = picked[out.len() % picked.len()];
		let code = *rng.pick(codes);
		let rip = pick_rip(mode, &mut rng);
		let variant = variant_of(class);
		let force_rex = variant == Variant::Long && rng.chance(3, 4);
		let Some((mut ins, mut bytes)) = encode_random_rex(code, mode, rip, &mut rng, 400, force_rex) else { continue };
		match variant {
			Variant::Prefix => {
				let Some((i, b)) = add_prefixes(&bytes, mode, rip, &mut rng) else { continue };
				ins = i;
				bytes = b;
			}
			Variant::Long => {
				let modrm_mem = (0..ins.op_count()).any(|i| ins.op_kind(i) == OpKind::Memory) && ins.memory_base() != Register::None;
				if modrm_mem && !ins.is_string_instruction() && rng.chance(1, 2) {
					ins.set_memory_base(Register::RIP);
					ins.set_memory_index(Register::None);
					ins.set_memory_index_scale(1);
					ins.set_memory_displ_size(8);
				}
			}
			_ => {}
		}
		if let Some(b) = materialize_v(id, mode, rip, ins, bytes, &mut rng, &format!("gen:{class}"), variant) {
			out.push(b);
			id += 1;
		}
	}
	out
}
