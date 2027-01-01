//! Block planning (decode and support checks) and translation to Cranelift IR.

use std::mem::offset_of;

use cranelift_codegen::ir::condcodes::{FloatCC, IntCC};
use cranelift_codegen::ir::{types, AbiParam, BlockArg, ConstantData, Endianness, Function, InstBuilder, MemFlagsData, SigRef, Signature, Type, Value};
use cranelift_codegen::isa::CallConv;
use cranelift_frontend::{FunctionBuilder, FunctionBuilderContext, Variable};
use iced_x86::{
	Code, ConditionCode, Decoder, DecoderError, DecoderOptions, EncodingKind, Instruction, InstructionInfoFactory, MemorySize, Mnemonic, OpAccess,
	OpKind, Register,
};

use cranelift_codegen::ir::immediates::Imm64;
use cranelift_codegen::ir::{ExternalName, GlobalValueData, UserExternalName};

use crate::{lazy_op, JitState, JmpEntry, MemoryModel, Options, RasEntry, Slot, ARITH, CF, CS, DF, DS, ES, FS, GS, JMP_CACHE_BITS, JMP_CACHE_MASK, OF, SS, TLB_MASK, ZF};

/// Relocation namespaces: an exit's link slot (index = exit number in the block), or a
/// runtime helper (index = HELPER_*).
pub const RELOC_SLOT: u32 = 1;
pub const RELOC_HELPER: u32 = 2;
pub const HELPER_MATERIALIZE: u32 = 0;
pub const HELPER_DIV64: u32 = 1;
pub const HELPER_CRC32: u32 = 2;
pub const HELPER_PDEP_PEXT: u32 = 3;
pub const HELPER_COMI: u32 = 4;
pub const HELPER_REP_STOS: u32 = 5;
pub const HELPER_REP_MOVS: u32 = 6;
pub const HELPER_REP_SCAS: u32 = 7;
pub const HELPER_REP_CMPS: u32 = 8;
pub const HELPER_CRYPTO: u32 = 9;
pub const HELPER_PCMPSTR: u32 = 10;
pub const HELPER_X87: u32 = 11;
pub const HELPER_LOAD_SEG: u32 = 12;
pub const HELPER_VER_SEG: u32 = 13;
pub const HELPER_HLE: u32 = 14;
pub const HELPER_OUT8: u32 = 15;
pub const HELPER_IN8: u32 = 16;
pub const HELPER_OUT_N: u32 = 17;
pub const HELPER_IN_N: u32 = 18;
// Protected-mode fast-path callback IDs dispatched through HELPER_HLE (`hle_cb` in machine.rs).
const CB_GUEST_HLE: u8 = 0xC0;
const CB_RUST_REPLACE: u8 = 0xC3;
const CB_IO_IOPB: u8 = 0xEA;
const CB_MOV_DR: u8 = 0xEB;
const CB_LAR: u8 = 0xEC;
const CB_REP_OUTSW: u8 = 0xED;
const CB_REP_INSW: u8 = 0xEE;
const CB_FLUSH_TLB_ALL: u8 = 0xEF;
const CB_LTR: u8 = 0xF0;
const CB_LSL: u8 = 0xF1;
const CB_FNINIT: u8 = 0xF2;
const CB_SWAP_CR3: u8 = 0xF3;
const CB_XSAVE: u8 = 0xF4;
const CB_LLDT_NULL: u8 = 0xF5;
const CB_CPUID: u8 = 0xF6;
const CB_SWAP_CPL64: u8 = 0xF7;
const CB_SYSENTER_PM: u8 = 0xF8;
const CB_SYSEXIT_PM: u8 = 0xF9;
const CB_INVLPG_PM: u8 = 0xFA;
const CB_FAR_PM: u8 = 0xFC;
const CB_IRET_PM: u8 = 0xFD;
const CB_STI_HLT_PM: u8 = 0xFB;
const CB_INT_PM: u8 = 0xFE;

pub const X87_FLD_MEM: u32 = 0;
pub const X87_FILD: u32 = 1;
pub const X87_FLD_REG_SLOW: u32 = 2;
pub const X87_FST_MEM: u32 = 3;
pub const X87_FIST_MEM: u32 = 4;
pub const X87_FST_REG_SLOW: u32 = 5;
pub const X87_BINOP: u32 = 6;
pub const X87_COM: u32 = 7;
pub const X87_COMI: u32 = 8;
pub const X87_CONST_OVERFLOW: u32 = 9;
pub const X87_UNARY_EMPTY: u32 = 10;
pub const X87_FXCH_SLOW: u32 = 11;
pub const X87_MISC: u32 = 12;

pub const CRYPTO_AESENC: u32 = 0;
pub const CRYPTO_AESENCLAST: u32 = 1;
pub const CRYPTO_AESDEC: u32 = 2;
pub const CRYPTO_AESDECLAST: u32 = 3;
pub const CRYPTO_AESIMC: u32 = 4;
pub const CRYPTO_AESKEYGENASSIST: u32 = 5;
pub const CRYPTO_PCLMULQDQ: u32 = 6;
pub const CRYPTO_SHA256RNDS2: u32 = 7;
pub const CRYPTO_SHA256MSG1: u32 = 8;
pub const CRYPTO_SHA256MSG2: u32 = 9;

const F_CF: u8 = 1 << 0;
const F_PF: u8 = 1 << 1;
const F_AF: u8 = 1 << 2;
const F_ZF: u8 = 1 << 3;
const F_SF: u8 = 1 << 4;
const F_OF: u8 = 1 << 5;
const F_ALL: u8 = F_CF | F_PF | F_AF | F_ZF | F_SF | F_OF;

const RAX: usize = 0;
const RCX: usize = 1;
const RDX: usize = 2;
const RBX: usize = 3;
const RSP: usize = 4;
const RBP: usize = 5;
const RSI: usize = 6;
const RDI: usize = 7;

const UD: u8 = 6;
const NM: u8 = 7;
const DE: u8 = 0;
const SSF: u8 = 12;
const GP: u8 = 13;
pub(crate) const PF_VEC: u8 = 14;
const MF: u8 = 16;
const XM: u8 = 19;

const CR0_PE: u64 = 1 << 0;
const CR0_MP: u64 = 1 << 1;
const CR0_EM: u64 = 1 << 2;
const CR0_TS: u64 = 1 << 3;
const CR0_ET: u64 = 1 << 4;
const CR0_NE: u64 = 1 << 5;
const CR0_PG: u64 = 1 << 31;
const CR4_PVI: u64 = 1 << 1;
const CR4_TSD: u64 = 1 << 2;
const CR4_PSE: u64 = 1 << 4;
const CR4_PAE: u64 = 1 << 5;
const CR4_PGE: u64 = 1 << 7;
const CR4_OSFXSR: u64 = 1 << 9;
const CR4_OSXMMEXCPT: u64 = 1 << 10;
const CR4_FSGSBASE: u64 = 1 << 16;
const CR4_PCIDE: u64 = 1 << 17;
const CR4_OSXSAVE: u64 = 1 << 18;
const CR4_SMEP: u64 = 1 << 20;
const CR4_SMAP: u64 = 1 << 21;
const CR4_TLB_MASK: u64 = CR4_PSE | CR4_PAE | CR4_PGE | CR4_PCIDE | CR4_SMEP | CR4_SMAP;
const EFER_SCE: u64 = 1 << 0;
const EFER_LMA: u64 = 1 << 10;
const FLAG_TF: u64 = 0x0100;
const FLAG_IF: u64 = 0x0200;
const FLAG_NT: u64 = 1 << 14;
const FLAG_RF: u64 = 0x1_0000;
const IRETQ_CPL0_MASK: i64 = 0x003D_7FD5;
const FLAG_VM: u64 = 0x2_0000;
const FLAG_AC: u64 = 0x4_0000;
const FLAG_VIF: u64 = 1 << 19;
const FLAG_VIP: u64 = 1 << 20;

pub(crate) struct Insn {
	pub ins: Instruction,
	pub ip: u64,
	pub next: u64,
	pub asz: u32,
	/// linear page an interpreter's 15-byte fetch window would also translate
	pub probe: Option<u64>,
	/// raise this exception instead of executing (invalid opcode, UD2, fetch fault)
	pub fault: Option<u8>,
	/// inline HRT BIOS hypercall id for `0xFE 0x38 <id>` traps in machine mode
	pub hle_id: Option<u8>,
}

/// The state translate() reads: everything else comes from the plan, so a block can be
/// translated on a worker thread.
#[derive(Clone, Copy)]
pub(crate) struct TrInput {
	pub mode: u32,
	pub cs_limit: u32,
	pub cs_base: u64,
	pub ss_big: bool,
	pub flat_segs: bool,
	pub unpaged_flat: bool,
}

impl TrInput {
	pub fn of(st: &JitState) -> TrInput {
		let flat_segs = st.mode == 32
			&& st.seg_base[ES] == 0
			&& st.seg_base[SS] == 0
			&& st.seg_base[DS] == 0
			&& st.seg_min[ES] == 0
			&& st.seg_min[SS] == 0
			&& st.seg_min[DS] == 0
			&& st.seg_limit[ES] == u32::MAX
			&& st.seg_limit[SS] == u32::MAX
			&& st.seg_limit[DS] == u32::MAX;
		let unpaged_flat = (st.cr0 & (1 << 31)) == 0 && !st.mem_base.is_null() && st.mem_size > 0;
		TrInput { mode: st.mode, cs_limit: st.seg_limit[CS], cs_base: st.seg_base[CS], ss_big: st.mode != 64 && st.ss_big != 0, flat_segs, unpaged_flat }
	}
}

pub(crate) struct BasicBlock {
	pub start: u64,
	pub insns: Vec<Insn>,
	/// arithmetic flags live after each instruction (bitmask of F_CF..F_OF)
	pub live_after: Vec<u8>,
	/// arithmetic flags live on entry to this block
	pub live_in: u8,
	/// number of predecessors (BB 0 starts at 1 for external entry)
	pub preds: usize,
}

pub(crate) struct Plan {
	pub blocks: Vec<BasicBlock>,
	pub start: u64,
	/// true when any internal edge forms a loop (back-edge or self-loop)
	pub has_loop: bool,
	/// true when any join point (preds > 1) has live arithmetic flags on entry
	pub needs_lazy_vars: bool,
	/// general registers read or written by any instruction (bit per register number)
	pub touched: u16,
	pub written: u16,
	/// Second physical page when a machine-mode block's first instruction straddles 4 KiB.
	pub phys_page_2: Option<u64>,
}

impl Plan {
	pub fn find_bb(&self, ip: u64) -> Option<usize> {
		self.blocks.iter().position(|b| b.start == ip)
	}
}

// Single-block regions avoid superlinear Cranelift compile cost (4.6-7.8x faster ms/block on win2k/winnt4/winxp).
const DEFAULT_MAX_REGION_BLOCKS: usize = 1;
const DEFAULT_REGION_BACK_WINDOW: u64 = 512;
const DEFAULT_REGION_FWD_WINDOW: u64 = 1024;

pub(crate) fn max_region_blocks() -> usize {
	static V: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
	*V.get_or_init(|| std::env::var("VIBE_JIT_REGION_BLOCKS").ok().and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_MAX_REGION_BLOCKS).clamp(1, 64))
}

pub(crate) fn region_back_window() -> u64 {
	static V: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
	*V.get_or_init(|| std::env::var("VIBE_JIT_REGION_BACK").ok().and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_REGION_BACK_WINDOW))
}

pub(crate) fn region_fwd_window() -> u64 {
	static V: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
	*V.get_or_init(|| std::env::var("VIBE_JIT_REGION_FWD").ok().and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_REGION_FWD_WINDOW))
}

fn ip_mask(mode: u32) -> u64 {
	match mode {
		16 => 0xFFFF,
		32 => 0xFFFF_FFFF,
		_ => u64::MAX,
	}
}

fn mask(bits: u32) -> u64 {
	if bits >= 64 { u64::MAX } else { (1u64 << bits) - 1 }
}

/// Address size from the prefixes: the mode's default, toggled by 0x67.
fn address_size(bytes: &[u8], mode: u32) -> (u32, u8) {
	let mut toggled = false;
	let mut rex = 0;
	for &b in bytes {
		match b {
			0x67 => toggled = true,
			0x66 | 0xF0 | 0xF2 | 0xF3 | 0x2E | 0x36 | 0x3E | 0x26 | 0x64 | 0x65 => rex = 0,
			0x40..=0x4F if mode == 64 => rex = b,
			_ => break,
		}
	}
	let asz = match (mode, toggled) {
		(16, false) | (32, true) => 16,
		(64, false) => 64,
		_ => 32,
	};
	(asz, rex & 0xF)
}

fn is_gpr_op(ins: &Instruction, i: u32) -> bool {
	match ins.op_kind(i) {
		OpKind::Register => ins.op_register(i).is_gpr(),
		OpKind::Memory => true,
		OpKind::Immediate8
		| OpKind::Immediate16
		| OpKind::Immediate32
		| OpKind::Immediate64
		| OpKind::Immediate8to16
		| OpKind::Immediate8to32
		| OpKind::Immediate8to64
		| OpKind::Immediate32to64 => true,
		_ => false,
	}
}

fn gpr_ops(ins: &Instruction) -> bool {
	(0..ins.op_count()).all(|i| is_gpr_op(ins, i))
}

fn sse_scalar_mov_ok(ins: &Instruction) -> bool {
	ins.op_count() == 2
		&& ((ins.op0_kind() == OpKind::Register
			&& ins.op0_register().is_xmm()
			&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm()))
			|| (ins.op0_kind() == OpKind::Memory && ins.op1_kind() == OpKind::Register && ins.op1_register().is_xmm()))
}

fn sse_xmm_rm_ok(ins: &Instruction) -> bool {
	ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& ins.op0_register().is_xmm()
		&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
}

fn sse_mm_rm_ok(ins: &Instruction) -> bool {
	ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& ins.op0_register().is_mm()
		&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_mm())
}

fn host_has_fma() -> bool {
	#[cfg(target_arch = "x86_64")]
	{
		std::arch::is_x86_feature_detected!("fma") && std::arch::is_x86_feature_detected!("avx")
	}
	#[cfg(not(target_arch = "x86_64"))]
	{
		false
	}
}

fn host_has_sse41() -> bool {
	#[cfg(target_arch = "x86_64")]
	{
		std::arch::is_x86_feature_detected!("sse4.1")
	}
	#[cfg(not(target_arch = "x86_64"))]
	{
		false
	}
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FmaKind {
	Madd,
	Msub,
	Nmadd,
	Nmsub,
	Maddsub,
	Msubadd,
}

/// `(kind, form, single, scalar)` for FMA3 mnemonics.
fn fma_info(m: Mnemonic) -> Option<(FmaKind, u16, bool, bool)> {
	use FmaKind::*;
	use Mnemonic::*;
	Some(match m {
		Vfmadd132ps => (Madd, 132, true, false),
		Vfmadd213ps => (Madd, 213, true, false),
		Vfmadd231ps => (Madd, 231, true, false),
		Vfmadd132pd => (Madd, 132, false, false),
		Vfmadd213pd => (Madd, 213, false, false),
		Vfmadd231pd => (Madd, 231, false, false),
		Vfmadd132ss => (Madd, 132, true, true),
		Vfmadd213ss => (Madd, 213, true, true),
		Vfmadd231ss => (Madd, 231, true, true),
		Vfmadd132sd => (Madd, 132, false, true),
		Vfmadd213sd => (Madd, 213, false, true),
		Vfmadd231sd => (Madd, 231, false, true),
		Vfmsub132ps => (Msub, 132, true, false),
		Vfmsub213ps => (Msub, 213, true, false),
		Vfmsub231ps => (Msub, 231, true, false),
		Vfmsub132pd => (Msub, 132, false, false),
		Vfmsub213pd => (Msub, 213, false, false),
		Vfmsub231pd => (Msub, 231, false, false),
		Vfmsub132ss => (Msub, 132, true, true),
		Vfmsub213ss => (Msub, 213, true, true),
		Vfmsub231ss => (Msub, 231, true, true),
		Vfmsub132sd => (Msub, 132, false, true),
		Vfmsub213sd => (Msub, 213, false, true),
		Vfmsub231sd => (Msub, 231, false, true),
		Vfnmadd132ps => (Nmadd, 132, true, false),
		Vfnmadd213ps => (Nmadd, 213, true, false),
		Vfnmadd231ps => (Nmadd, 231, true, false),
		Vfnmadd132pd => (Nmadd, 132, false, false),
		Vfnmadd213pd => (Nmadd, 213, false, false),
		Vfnmadd231pd => (Nmadd, 231, false, false),
		Vfnmadd132ss => (Nmadd, 132, true, true),
		Vfnmadd213ss => (Nmadd, 213, true, true),
		Vfnmadd231ss => (Nmadd, 231, true, true),
		Vfnmadd132sd => (Nmadd, 132, false, true),
		Vfnmadd213sd => (Nmadd, 213, false, true),
		Vfnmadd231sd => (Nmadd, 231, false, true),
		Vfnmsub132ps => (Nmsub, 132, true, false),
		Vfnmsub213ps => (Nmsub, 213, true, false),
		Vfnmsub231ps => (Nmsub, 231, true, false),
		Vfnmsub132pd => (Nmsub, 132, false, false),
		Vfnmsub213pd => (Nmsub, 213, false, false),
		Vfnmsub231pd => (Nmsub, 231, false, false),
		Vfnmsub132ss => (Nmsub, 132, true, true),
		Vfnmsub213ss => (Nmsub, 213, true, true),
		Vfnmsub231ss => (Nmsub, 231, true, true),
		Vfnmsub132sd => (Nmsub, 132, false, true),
		Vfnmsub213sd => (Nmsub, 213, false, true),
		Vfnmsub231sd => (Nmsub, 231, false, true),
		Vfmaddsub132ps => (Maddsub, 132, true, false),
		Vfmaddsub213ps => (Maddsub, 213, true, false),
		Vfmaddsub231ps => (Maddsub, 231, true, false),
		Vfmaddsub132pd => (Maddsub, 132, false, false),
		Vfmaddsub213pd => (Maddsub, 213, false, false),
		Vfmaddsub231pd => (Maddsub, 231, false, false),
		Vfmsubadd132ps => (Msubadd, 132, true, false),
		Vfmsubadd213ps => (Msubadd, 213, true, false),
		Vfmsubadd231ps => (Msubadd, 231, true, false),
		Vfmsubadd132pd => (Msubadd, 132, false, false),
		Vfmsubadd213pd => (Msubadd, 213, false, false),
		Vfmsubadd231pd => (Msubadd, 231, false, false),
		_ => return None,
	})
}

fn is_vec_reg(r: Register) -> bool {
	r.is_xmm() || r.is_ymm()
}

fn is_wide_vex(ins: &Instruction) -> bool {
	(0..ins.op_count()).any(|i| match ins.op_kind(i) {
		OpKind::Register => ins.op_register(i).is_ymm(),
		OpKind::Memory => ins.memory_size().size() == 32,
		_ => false,
	})
}

fn vex_128_ok(ins: &Instruction) -> bool {
	ins.encoding() == EncodingKind::VEX
		&& (0..ins.op_count()).all(|i| match ins.op_kind(i) {
			OpKind::Register => !ins.op_register(i).is_ymm() && !ins.op_register(i).is_zmm(),
			OpKind::Memory => ins.memory_size().size() <= 16,
			_ => true,
		})
}

fn vex_ok(ins: &Instruction) -> bool {
	ins.encoding() == EncodingKind::VEX
		&& (0..ins.op_count()).all(|i| match ins.op_kind(i) {
			OpKind::Register => !ins.op_register(i).is_zmm(),
			OpKind::Memory => ins.memory_size().size() <= 32,
			_ => true,
		})
}

fn vex_3op_vec_ok(ins: &Instruction) -> bool {
	vex_ok(ins)
		&& ins.op_count() == 3
		&& ins.op0_kind() == OpKind::Register
		&& is_vec_reg(ins.op0_register())
		&& ins.op1_kind() == OpKind::Register
		&& is_vec_reg(ins.op1_register())
		&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && is_vec_reg(ins.op2_register())))
}

fn vex_2op_vec_ok(ins: &Instruction) -> bool {
	vex_ok(ins)
		&& ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& is_vec_reg(ins.op0_register())
		&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && is_vec_reg(ins.op1_register())))
}

fn is_near_rel(ins: &Instruction) -> bool {
	matches!(ins.op0_kind(), OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64)
}

fn writes_memory(ins: &Instruction) -> bool {
	let info = InstructionInfoFactory::new().info(ins).used_memory().to_vec();
	info.iter().any(|m| matches!(m.access(), OpAccess::Write | OpAccess::ReadWrite | OpAccess::CondWrite | OpAccess::ReadCondWrite))
}

/// Whether translate() handles this instruction.
fn supported(ins: &Instruction, rex: u8) -> bool {
	use Mnemonic::*;
	match ins.mnemonic() {
		// MOV r/m,Sreg reads a selector; MOV Sreg,r/m loads ES/DS/FS/GS via seg_load and SS in 16-bit real mode (CS stays interpreted)
		Mov if ins.op_count() == 2 && ins.op1_kind() == OpKind::Register && ins.op1_register().is_segment_register() => is_gpr_op(ins, 0),
		Mov if ins.op_count() == 2
			&& ins.op0_kind() == OpKind::Register
			&& matches!(ins.op0_register(), Register::ES | Register::DS | Register::FS | Register::GS | Register::SS) => is_gpr_op(ins, 1),
		// MOV r, CR0/CR2/CR3/CR4/CR8 and MOV CR8, r (KeGetCurrentIrql / KeRaiseIrql / KeLowerIrql)
		Mov if ins.op_count() == 2
			&& ins.op0_kind() == OpKind::Register
			&& ins.op1_kind() == OpKind::Register
			&& matches!(ins.op1_register(), Register::CR0 | Register::CR2 | Register::CR3 | Register::CR4 | Register::CR8)
			&& ins.op0_register().is_gpr() => true,
		Mov if ins.op_count() == 2
			&& ins.op0_kind() == OpKind::Register
			&& ins.op1_kind() == OpKind::Register
			&& matches!(ins.op0_register(), Register::CR0 | Register::CR2 | Register::CR3 | Register::CR4 | Register::CR8)
			&& ins.op1_register().is_gpr() => true,
		// MOV r32, DR0..DR7 and MOV DR0..DR7, r32 (ntoskrnl context-switch debug-register save/restore)
		Mov if is_mov_dr(ins) => true,
		Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test | Inc | Dec | Neg | Not | Mov | Movzx | Movsx | Movsxd | Lea | Xchg | Imul | Mul
		| Div | Idiv => gpr_ops(ins),
		Bswap => ins.op_register(0).size() >= 4,
		Cbw | Cwde | Cdqe | Cwd | Cdq | Cqo | Clc | Stc | Cmc | Cld | Std | Lahf | Sahf | Cli | Sti => true,
		Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs
		| Cmovns => true,
		Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns => true,
		Nop | Endbr32 | Endbr64 | Rdsspd | Rdsspq | Lfence | Mfence | Sfence | Prefetch | Prefetchw | Prefetchwt1 | Prefetchit0 | Prefetchit1 | Prefetchnta
		| Prefetcht0 | Prefetcht1 | Prefetcht2 | Clflush | Clflushopt | Reservednop => true,
		// F3 REX.B 90 runs as XCHG r8, rAX on the CPU
		Pause => rex & 1 == 0,
		Rol | Ror | Shl | Sal | Shr | Sar => {
			gpr_ops(ins) && (ins.op1_kind() == OpKind::Immediate8 || (ins.op1_kind() == OpKind::Register && ins.op1_register() == Register::CL))
		}
		Rcl | Rcr => gpr_ops(ins) && ins.op1_kind() == OpKind::Immediate8 && ins.immediate8() == 1,
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => is_near_rel(ins),
		Loop | Loope | Loopne | Jcxz | Jecxz | Jrcxz => true,
		Jmp | Call => {
			is_near_rel(ins)
				|| matches!(
					ins.code(),
					Code::Jmp_rm16
						| Code::Jmp_rm32
						| Code::Jmp_rm64
						| Code::Call_rm16
						| Code::Call_rm32
						| Code::Call_rm64
						| Code::Jmp_ptr1616
						| Code::Jmp_m1616
						| Code::Jmp_ptr1632
						| Code::Jmp_m1632
						| Code::Call_ptr1616
						| Code::Call_m1616
						| Code::Call_ptr1632
						| Code::Call_m1632
				)
		}
		Retf => matches!(ins.code(), Code::Retfw | Code::Retfw_imm16 | Code::Retfd | Code::Retfd_imm16),
		Int => ins.code() == Code::Int_imm8,
		Iret | Iretd | Iretq => matches!(ins.code(), Code::Iretw | Code::Iretd | Code::Iretq),
		Out => {
			(ins.code() == Code::Out_imm8_AL
				&& matches!(ins.immediate8(), 0x20 | 0x21 | 0xA0 | 0xA1 | 0x40..=0x43 | 0x70 | 0x71 | 0x80 | 0xED))
				|| matches!(ins.code(), Code::Out_DX_AL | Code::Out_DX_AX | Code::Out_DX_EAX)
		}
		In => {
			(ins.code() == Code::In_AL_imm8
				&& matches!(ins.immediate8(), 0x20 | 0x21 | 0xA0 | 0xA1 | 0x40..=0x43 | 0x60 | 0x61 | 0x64 | 0x70 | 0x71 | 0x80))
				|| matches!(ins.code(), Code::In_AL_DX | Code::In_AX_DX | Code::In_EAX_DX)
		}
		Xlatb => ins.code() == Code::Xlat_m8,
		Ret => matches!(ins.code(), Code::Retnw | Code::Retnd | Code::Retnq | Code::Retnw_imm16 | Code::Retnd_imm16 | Code::Retnq_imm16),
		Push if ins.op0_kind() == OpKind::Register && ins.op0_register().is_segment_register() => true,
		Pop if ins.op_count() == 1
			&& ins.op0_kind() == OpKind::Register
			&& matches!(ins.op0_register(), Register::ES | Register::DS | Register::FS | Register::GS | Register::SS) => true,
		Lds | Les | Lfs | Lgs | Lss => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& matches!(ins.op0_register().size(), 2 | 4)
				&& ins.op1_kind() == OpKind::Memory
		}
		Push | Pop => gpr_ops(ins),
		Verr | Verw => ins.op_count() == 1 && is_gpr_op(ins, 0),
		Lar | Lsl => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& matches!(ins.op0_register().size(), 2 | 4 | 8)
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_gpr()))
		}
		Smsw => ins.code() == Code::Smsw_rm16 && ins.op_count() == 1 && is_gpr_op(ins, 0),
		Lidt | Lgdt | Sidt | Sgdt => ins.op_count() == 1 && ins.op0_kind() == OpKind::Memory,
		Enter if ins.op_count() == 2 && ins.immediate8_2nd() == 0 => true,
		Pushf | Pushfd | Pushfq | Popf | Popfd | Popfq | Leave => true,
		Ud2 => true,
		Bt | Bts | Btr | Btc | Bsf | Bsr | Tzcnt | Lzcnt | Popcnt | Xadd | Cmpxchg | Movbe => gpr_ops(ins),
		Cmpxchg8b | Cmpxchg16b => true,
		Andn | Bextr | Blsi | Blsmsk | Blsr | Bzhi | Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Adcx | Adox | Crc32 => gpr_ops(ins),
		Cpuid => !ins.has_lock_prefix(),
		// iced_x86 decodes 0F 00 /2 and /3 without 0x66 as Lldt_r32m16/Lldt_r64m16
		// and Ltr_r32m16 (op0 is EAX/RAX, not AX); lldt_op/ltr_op mask raw to 16 bits.
		Lldt if ins.op_count() == 1
			&& ins.op0_kind() == OpKind::Register
			&& ins.op0_register().is_gpr()
			&& matches!(ins.op0_register().size(), 2 | 4 | 8) => true,
		Ltr if ins.op_count() == 1
			&& ins.op0_kind() == OpKind::Register
			&& ins.op0_register().is_gpr()
			&& matches!(ins.op0_register().size(), 2 | 4) => true,
		Insw | Outsw if ins.has_repe_prefix() && !ins.has_repne_prefix()
			&& matches!(ins.code(), Code::Insw_m16_DX | Code::Outsw_DX_m16) => true,
		Swapgs | Clts | Xgetbv | Stac | Clac | Rdtsc | Rdtscp | Rdpid | Rdmsr | Wrmsr | Rdfsbase | Rdgsbase | Wrfsbase | Wrgsbase | Ldmxcsr | Stmxcsr
		| Comiss | Comisd | Ucomiss | Ucomisd => true,
		Rdrand | Rdseed => {
			ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& matches!(ins.op0_register().size(), 2 | 4 | 8)
		}
		Xsave | Xsave64 | Xsaveopt | Xsaveopt64 | Xsavec | Xsavec64 | Xsaves | Xsaves64 | Xrstor | Xrstor64 | Xrstors | Xrstors64 | Fxsave | Fxsave64 | Fxrstor | Fxrstor64 => {
			ins.op_count() == 1 && ins.op0_kind() == OpKind::Memory
		}
		Syscall => true,
		Sysret | Sysretq => ins.code() == Code::Sysretq || rex & 0x8 != 0,
		Sysenter | Sysexit => true,
		Vcomiss | Vcomisd | Vucomiss | Vucomisd => vex_128_ok(ins) && vex_2op_vec_ok(ins),
		Aesenc | Aesenclast | Aesdec | Aesdeclast | Aesimc | Sha256rnds2 | Sha256msg1 | Sha256msg2 => sse_xmm_rm_ok(ins),
		Aeskeygenassist | Pclmulqdq => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vaesenc | Vaesenclast | Vaesdec | Vaesdeclast => vex_128_ok(ins) && vex_3op_vec_ok(ins),
		Vaesimc => vex_128_ok(ins) && vex_2op_vec_ok(ins),
		Vaeskeygenassist => {
			vex_128_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vpclmulqdq => {
			vex_128_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& (ins.op2_kind() == OpKind::Memory || ins.op2_register().is_xmm())
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Movaps | Movapd | Movdqa | Movups | Movupd | Movdqu | Movntps | Movntpd | Movntdq | Movntdqa | Lddqu
		| Xorps | Xorpd | Orps | Orpd | Andps | Andpd | Andnps | Andnpd => {
			ins.op_count() == 2
				&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_xmm())
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
		}
		Movnti => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Memory
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_gpr()
		}
		Movss => sse_scalar_mov_ok(ins),
		Movsd if !ins.code().is_string_instruction() => sse_scalar_mov_ok(ins),
		Addss | Subss | Mulss | Divss | Sqrtss | Minss | Maxss | Rcpss | Rsqrtss
		| Addsd | Subsd | Mulsd | Divsd | Sqrtsd | Minsd | Maxsd
		| Cvtss2sd | Cvtsd2ss => sse_xmm_rm_ok(ins),
		Cvtsi2ss | Cvtsi2sd => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_gpr()))
		}
		Cvttss2si | Cvttsd2si | Cvtss2si | Cvtsd2si => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
		}
		Pxor | Por | Pand | Pandn
		| Pcmpeqb | Pcmpeqw | Pcmpeqd
		| Pcmpgtb | Pcmpgtw | Pcmpgtd
		| Paddb | Paddw | Paddd | Paddq
		| Psubb | Psubw | Psubd | Psubq
		| Paddusb | Paddusw | Paddsb | Paddsw
		| Psubusb | Psubusw | Psubsb | Psubsw
		| Pmullw | Pmulhw | Pmulhuw | Pmulhrsw | Pmuludq | Pmaddwd | Pmaddubsw
		| Pavgb | Pavgw | Psadbw
		| Pminub | Pmaxub | Pminsw | Pmaxsw
		| Pabsb | Pabsw | Pabsd
		| Psignb | Psignw | Psignd
		| Phaddw | Phaddd | Phaddsw | Phsubw | Phsubd | Phsubsw
		| Pshufb | Packuswb | Packsswb | Packssdw
		| Punpcklbw | Punpcklwd | Punpckldq
		| Punpckhbw | Punpckhwd | Punpckhdq => sse_xmm_rm_ok(ins) || sse_mm_rm_ok(ins),
		Pcmpeqq | Pcmpgtq | Pmulld | Pmuldq
		| Pminuw | Pmaxuw | Pminud | Pmaxud | Pminsb | Pmaxsb | Pminsd | Pmaxsd
		| Packusdw
		| Punpcklqdq | Punpckhqdq
		| Unpcklps | Unpckhps | Unpcklpd | Unpckhpd
		| Movsldup | Movshdup
		| Pmovzxbw | Pmovzxbd | Pmovzxbq | Pmovzxwd | Pmovzxwq | Pmovzxdq
		| Pmovsxbw | Pmovsxbd | Pmovsxbq | Pmovsxwd | Pmovsxwq | Pmovsxdq
		| Cvtps2pd | Cvtpd2ps | Cvtdq2ps | Cvtdq2pd | Cvtps2dq | Cvtpd2dq | Cvttps2dq | Cvttpd2dq
		| Sqrtps | Sqrtpd | Rcpps | Rsqrtps | Addps | Subps | Mulps | Divps | Minps | Maxps | Addsubps | Haddps | Hsubps
		| Addpd | Subpd | Mulpd | Divpd | Minpd | Maxpd | Addsubpd | Haddpd | Hsubpd
		| Pblendvb | Blendvps | Blendvpd | Ptest => sse_xmm_rm_ok(ins),
		Emms => ins.encoding() == EncodingKind::Legacy && ins.op_count() == 0,
		Movntq => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Memory
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_mm()
		}
		Movq2dq => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_mm()
		}
		Movdq2q => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_mm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
		}
		Cvtpi2ps | Cvtpi2pd => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_mm())
		}
		Cvtps2pi | Cvttps2pi | Cvtpd2pi | Cvttpd2pi => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_mm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
		}
		Pshufw => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_mm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_mm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Palignr => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ((ins.op0_register().is_xmm() && (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm()))
					|| (ins.op0_register().is_mm() && (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_mm())))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pshufd | Pshufhw | Pshuflw | Shufps | Shufpd | Pblendw | Blendps | Blendpd | Cmpps | Cmpss | Cmppd
		| Dpps | Dppd | Mpsadbw | Insertps
		| Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Pcmpistri | Pcmpistrm => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Roundps | Roundpd | Roundss | Roundsd => {
			host_has_sse41()
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Cmpsd if !ins.code().is_string_instruction() => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pslldq | Psrldq => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Immediate8
		}
		Pmovmskb => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& ins.op1_kind() == OpKind::Register
				&& (ins.op1_register().is_xmm() || ins.op1_register().is_mm())
		}
		Movmskps | Movmskpd => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
		}
		Movhlps | Movlhps => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
		}
		Movlps | Movhps | Movlpd | Movhpd => {
			ins.op_count() == 2
				&& ((ins.op0_kind() == OpKind::Register && ins.op0_register().is_xmm() && ins.op1_kind() == OpKind::Memory)
					|| (ins.op0_kind() == OpKind::Memory && ins.op1_kind() == OpKind::Register && ins.op1_register().is_xmm()))
		}
		Pinsrw => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& (ins.op0_register().is_xmm() || ins.op0_register().is_mm())
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_gpr()))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pinsrb | Pinsrd | Pinsrq => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_gpr()))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pextrw => {
			ins.op_count() == 3
				&& (ins.op0_kind() == OpKind::Memory || (ins.op0_kind() == OpKind::Register && ins.op0_register().is_gpr()))
				&& ins.op1_kind() == OpKind::Register
				&& (ins.op1_register().is_xmm() || (ins.op1_register().is_mm() && ins.op0_kind() == OpKind::Register))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pextrb | Pextrd | Pextrq | Extractps => {
			ins.op_count() == 3
				&& (ins.op0_kind() == OpKind::Memory || (ins.op0_kind() == OpKind::Register && ins.op0_register().is_gpr()))
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vzeroupper | Vzeroall => ins.encoding() == EncodingKind::VEX && ins.op_count() == 0,
		Vmovups | Vmovupd | Vmovaps | Vmovapd | Vmovdqu | Vmovdqa | Vlddqu | Vmovntps | Vmovntpd | Vmovntdq | Vmovntdqa => {
			vex_ok(ins)
				&& ins.op_count() == 2
				&& (ins.op0_kind() == OpKind::Memory || is_vec_reg(ins.op0_register()))
				&& (ins.op1_kind() == OpKind::Memory || is_vec_reg(ins.op1_register()))
		}
		Vmovss | Vmovsd => {
			vex_128_ok(ins)
				&& ((ins.op_count() == 3
					&& ins.op0_kind() == OpKind::Register
					&& ins.op0_register().is_xmm()
					&& ins.op1_kind() == OpKind::Register
					&& ins.op1_register().is_xmm()
					&& ins.op2_kind() == OpKind::Register
					&& ins.op2_register().is_xmm())
					|| (ins.op_count() == 2
						&& ((ins.op0_kind() == OpKind::Register && ins.op0_register().is_xmm() && ins.op1_kind() == OpKind::Memory)
							|| (ins.op0_kind() == OpKind::Memory && ins.op1_kind() == OpKind::Register && ins.op1_register().is_xmm()))))
		}
		Vmovd | Vmovq => {
			vex_128_ok(ins)
				&& ins.op_count() == 2
				&& ((ins.op0_kind() == OpKind::Register
					&& ins.op0_register().is_xmm()
					&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm() || ins.op1_register().is_gpr()))
					|| (ins.op1_kind() == OpKind::Register
						&& ins.op1_register().is_xmm()
						&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_gpr())))
		}
		Vpxor | Vpor | Vpand | Vpandn | Vxorps | Vxorpd | Vorps | Vorpd | Vandps | Vandpd | Vandnps | Vandnpd
		| Vpcmpeqb | Vpcmpeqw | Vpcmpeqd | Vpcmpeqq
		| Vpcmpgtb | Vpcmpgtw | Vpcmpgtd | Vpcmpgtq
		| Vpaddb | Vpaddw | Vpaddd | Vpaddq
		| Vpsubb | Vpsubw | Vpsubd | Vpsubq
		| Vpaddusb | Vpaddusw | Vpaddsb | Vpaddsw
		| Vpsubusb | Vpsubusw | Vpsubsb | Vpsubsw
		| Vpmullw | Vpmulld | Vpmulhw | Vpmulhuw | Vpmulhrsw | Vpmuludq | Vpmuldq | Vpmaddwd | Vpmaddubsw
		| Vpavgb | Vpavgw | Vpsadbw
		| Vpminub | Vpmaxub | Vpminuw | Vpmaxuw | Vpminud | Vpmaxud
		| Vpminsb | Vpmaxsb | Vpminsw | Vpmaxsw | Vpminsd | Vpmaxsd
		| Vpshufb | Vpackuswb | Vpacksswb | Vpackssdw | Vpackusdw
		| Vpunpcklbw | Vpunpcklwd | Vpunpckldq | Vpunpcklqdq
		| Vpunpckhbw | Vpunpckhwd | Vpunpckhdq | Vpunpckhqdq
		| Vunpcklps | Vunpckhps | Vunpcklpd | Vunpckhpd
		| Vphaddw | Vphaddd | Vphaddsw | Vphsubw | Vphsubd | Vphsubsw
		| Vpsignb | Vpsignw | Vpsignd
		| Vaddps | Vsubps | Vmulps | Vdivps | Vminps | Vmaxps | Vaddsubps | Vhaddps | Vhsubps
		| Vaddpd | Vsubpd | Vmulpd | Vdivpd | Vminpd | Vmaxpd | Vaddsubpd | Vhaddpd | Vhsubpd => vex_3op_vec_ok(ins),
		Vaddss | Vsubss | Vmulss | Vdivss | Vsqrtss | Vminss | Vmaxss | Vrcpss | Vrsqrtss
		| Vaddsd | Vsubsd | Vmulsd | Vdivsd | Vsqrtsd | Vminsd | Vmaxsd
		| Vcvtss2sd | Vcvtsd2ss => {
			vex_128_ok(ins) && vex_3op_vec_ok(ins)
		}
		Vcvtsi2ss | Vcvtsi2sd => {
			vex_128_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_gpr()))
		}
		Vcvttss2si | Vcvttsd2si | Vcvtss2si | Vcvtsd2si => {
			vex_128_ok(ins)
				&& ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_xmm()))
		}
		Vmovhlps | Vmovlhps => {
			vex_128_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& ins.op2_kind() == OpKind::Register
				&& ins.op2_register().is_xmm()
		}
		Vmovlps | Vmovhps | Vmovlpd | Vmovhpd => {
			vex_128_ok(ins)
				&& ((ins.op_count() == 2
					&& ins.op0_kind() == OpKind::Memory
					&& ins.op1_kind() == OpKind::Register
					&& ins.op1_register().is_xmm())
					|| (ins.op_count() == 3
						&& ins.op0_kind() == OpKind::Register
						&& ins.op0_register().is_xmm()
						&& ins.op1_kind() == OpKind::Register
						&& ins.op1_register().is_xmm()
						&& ins.op2_kind() == OpKind::Memory))
		}
		Vsqrtps | Vsqrtpd | Vrcpps | Vrsqrtps | Vpabsb | Vpabsw | Vpabsd | Vcvtdq2ps | Vcvtps2dq | Vcvttps2dq
		| Vmovsldup | Vmovshdup => vex_2op_vec_ok(ins),
		Vcvtps2pd | Vcvtdq2pd | Vcvtpd2ps | Vcvtpd2dq | Vcvttpd2dq => vex_2op_vec_ok(ins),
		Vpmovzxbw | Vpmovzxbd | Vpmovzxbq | Vpmovzxwd | Vpmovzxwq | Vpmovzxdq
		| Vpmovsxbw | Vpmovsxbd | Vpmovsxbq | Vpmovsxwd | Vpmovsxwq | Vpmovsxdq => vex_2op_vec_ok(ins),
		Vpshufd | Vpshufhw | Vpshuflw => {
			vex_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && is_vec_reg(ins.op1_register())))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vpslldq | Vpsrldq => {
			vex_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& ins.op1_kind() == OpKind::Register
				&& is_vec_reg(ins.op1_register())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vpalignr | Vpblendw | Vblendps | Vblendpd | Vpblendd | Vshufps | Vshufpd | Vcmpps | Vcmppd | Vdpps | Vmpsadbw => {
			vex_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& ins.op1_kind() == OpKind::Register
				&& is_vec_reg(ins.op1_register())
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && is_vec_reg(ins.op2_register())))
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Vroundps | Vroundpd => {
			host_has_sse41()
				&& vex_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && is_vec_reg(ins.op1_register())))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vroundss | Vroundsd => {
			host_has_sse41()
				&& vex_128_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_xmm()))
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Vcmpss | Vcmpsd | Vdppd | Vinsertps => {
			vex_128_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_xmm()))
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Vpcmpestri | Vpcmpestri64 | Vpcmpestrm | Vpcmpestrm64 | Vpcmpistri | Vpcmpistrm => {
			vex_128_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_xmm()))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vldmxcsr | Vstmxcsr => vex_128_ok(ins) && ins.op_count() == 1 && ins.op0_kind() == OpKind::Memory,
		Vpextrb | Vpextrw | Vpextrd | Vpextrq | Vextractps => {
			vex_128_ok(ins)
				&& ins.op_count() == 3
				&& (ins.op0_kind() == OpKind::Memory || (ins.op0_kind() == OpKind::Register && ins.op0_register().is_gpr()))
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vpinsrb | Vpinsrw | Vpinsrd | Vpinsrq => {
			vex_128_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_gpr()))
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Vpblendvb | Vblendvps | Vblendvpd => {
			vex_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& ins.op1_kind() == OpKind::Register
				&& is_vec_reg(ins.op1_register())
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && is_vec_reg(ins.op2_register())))
				&& ins.op3_kind() == OpKind::Register
				&& is_vec_reg(ins.op3_register())
		}
		Vptest | Vtestps | Vtestpd => vex_2op_vec_ok(ins),
		Vbroadcastss | Vbroadcastsd | Vbroadcastf128 | Vbroadcasti128
		| Vpbroadcastb | Vpbroadcastw | Vpbroadcastd | Vpbroadcastq => {
			vex_ok(ins)
				&& ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_xmm()))
		}
		Vinsertf128 | Vinserti128 => {
			vex_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_ymm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_ymm()
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_xmm()))
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Vextractf128 | Vextracti128 => {
			vex_ok(ins)
				&& ins.op_count() == 3
				&& (ins.op0_kind() == OpKind::Memory || (ins.op0_kind() == OpKind::Register && ins.op0_register().is_xmm()))
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_ymm()
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vperm2f128 | Vperm2i128 => {
			vex_ok(ins)
				&& ins.op_count() == 4
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_ymm()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_ymm()
				&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_ymm()))
				&& ins.op3_kind() == OpKind::Immediate8
		}
		Vpsllw | Vpslld | Vpsllq | Vpsrlw | Vpsrld | Vpsrlq | Vpsraw | Vpsrad => {
			vex_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& is_vec_reg(ins.op0_register())
				&& ins.op1_kind() == OpKind::Register
				&& is_vec_reg(ins.op1_register())
				&& (ins.op2_kind() == OpKind::Immediate8 || ins.op2_kind() == OpKind::Memory || ins.op2_register().is_xmm())
		}
		Vpmovmskb | Vmovmskps | Vmovmskpd => {
			vex_ok(ins)
				&& ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& ins.op1_kind() == OpKind::Register
				&& is_vec_reg(ins.op1_register())
		}
		Psllw | Pslld | Psllq | Psrlw | Psrld | Psrlq | Psraw | Psrad => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ((ins.op0_register().is_xmm()
					&& (ins.op1_kind() == OpKind::Immediate8 || ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm()))
					|| (ins.op0_register().is_mm()
						&& (ins.op1_kind() == OpKind::Immediate8 || ins.op1_kind() == OpKind::Memory || ins.op1_register().is_mm())))
		}
		Movq | Movd => {
			ins.op_count() == 2
				&& ((ins.op0_kind() == OpKind::Register
					&& ins.op0_register().is_xmm()
					&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm() || ins.op1_register().is_gpr()))
					|| (ins.op1_kind() == OpKind::Register
						&& ins.op1_register().is_xmm()
						&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_gpr()))
					|| (ins.op0_kind() == OpKind::Register
						&& ins.op0_register().is_mm()
						&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_mm() || ins.op1_register().is_gpr()))
					|| (ins.op1_kind() == OpKind::Register
						&& ins.op1_register().is_mm()
						&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_gpr())))
		}
		Shld | Shrd => gpr_ops(ins) || ins.op2_kind() == OpKind::Register,
		Salc => true,
		Pusha | Pushad | Popa | Popad => true,
		Movsb | Movsw | Movsd | Movsq | Stosb | Stosw | Stosd | Stosq | Lodsb | Lodsw | Lodsd | Lodsq | Cmpsb | Cmpsw | Cmpsd | Cmpsq | Scasb
		| Scasw | Scasd | Scasq => ins.code().is_string_instruction(),
		m if fma_info(m).is_some() => {
			let (_, _, _, scalar) = fma_info(m).unwrap();
			host_has_fma() && vex_3op_vec_ok(ins) && (!scalar || vex_128_ok(ins))
		}
		Fld => {
			ins.op_count() == 1
				&& ((ins.op0_kind() == OpKind::Register && is_st(ins.op_register(0)))
					|| (ins.op0_kind() == OpKind::Memory
						&& matches!(ins.memory_size(), MemorySize::Float32 | MemorySize::Float64 | MemorySize::Float80)))
		}
		Fst => {
			ins.op_count() == 1
				&& ((ins.op0_kind() == OpKind::Register && is_st(ins.op_register(0)))
					|| (ins.op0_kind() == OpKind::Memory && matches!(ins.memory_size(), MemorySize::Float32 | MemorySize::Float64)))
		}
		Fstp => {
			ins.op_count() == 1
				&& ((ins.op0_kind() == OpKind::Register && is_st(ins.op_register(0)))
					|| (ins.op0_kind() == OpKind::Memory
						&& matches!(ins.memory_size(), MemorySize::Float32 | MemorySize::Float64 | MemorySize::Float80)))
		}
		Fild => {
			ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Memory
				&& matches!(ins.memory_size(), MemorySize::Int16 | MemorySize::Int32 | MemorySize::Int64)
		}
		Fist => {
			ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Memory
				&& matches!(ins.memory_size(), MemorySize::Int16 | MemorySize::Int32)
		}
		Fistp | Fisttp => {
			ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Memory
				&& matches!(ins.memory_size(), MemorySize::Int16 | MemorySize::Int32 | MemorySize::Int64)
		}
		Fiadd | Fisub | Fisubr | Fimul | Fidiv | Fidivr => {
			ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Memory
				&& matches!(ins.memory_size(), MemorySize::Int16 | MemorySize::Int32)
		}
		Fadd | Fsub | Fsubr | Fmul | Fdiv | Fdivr => {
			(ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Memory
				&& matches!(ins.memory_size(), MemorySize::Float32 | MemorySize::Float64))
				|| (ins.op_count() == 2
					&& ins.op0_kind() == OpKind::Register
					&& is_st(ins.op_register(0))
					&& ins.op1_kind() == OpKind::Register
					&& is_st(ins.op_register(1)))
		}
		Faddp | Fsubp | Fsubrp | Fmulp | Fdivp | Fdivrp => {
			(0..ins.op_count()).all(|i| ins.op_kind(i) == OpKind::Register && is_st(ins.op_register(i)))
		}
		Fchs | Fabs | Fldz | Fld1 | Fldl2t | Fldl2e | Fldpi | Fldlg2 | Fldln2
		| Fxam | Ftst | Fsqrt | Frndint | Fscale | F2xm1 | Fyl2x | Fcompp | Fucompp | Fnclex | Fclex | Fninit => ins.op_count() == 0,
		Fxch => (0..ins.op_count()).all(|i| ins.op_kind(i) == OpKind::Register && is_st(ins.op_register(i))),
		Ffree => ins.op_count() <= 1 && (0..ins.op_count()).all(|i| ins.op_kind(i) == OpKind::Register && is_st(ins.op_register(i))),
		Fcom | Fcomp => {
			(ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Memory
				&& matches!(ins.memory_size(), MemorySize::Float32 | MemorySize::Float64))
				|| (0..ins.op_count()).all(|i| ins.op_kind(i) == OpKind::Register && is_st(ins.op_register(i)))
		}
		Fucom | Fucomp => (0..ins.op_count()).all(|i| ins.op_kind(i) == OpKind::Register && is_st(ins.op_register(i))),
		Fcomi | Fcomip | Fucomi | Fucomip => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& is_st(ins.op0_register())
				&& ins.op1_kind() == OpKind::Register
				&& is_st(ins.op1_register())
		}
		Fnstsw | Fstsw => {
			ins.op_count() == 1
				&& ((ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::AX)
					|| (ins.op0_kind() == OpKind::Memory && ins.memory_size().size() == 2))
		}
		Fnstcw | Fstcw | Fldcw => ins.op_count() == 1 && ins.op0_kind() == OpKind::Memory && ins.memory_size().size() == 2,
		Wait => ins.op_count() == 0,
		_ => false,
	}
}

/// Whether vibe-jit compiles the first instruction in `bytes` in `mode` (16, 32, 64).
pub fn supports(bytes: &[u8], mode: u32, amd: bool) -> bool {
	let opts = if amd { DecoderOptions::AMD } else { DecoderOptions::NONE };
	let mut dec = Decoder::with_ip(mode, bytes, 0, opts);
	let ins = dec.decode();
	if ins.is_invalid() || ins.mnemonic() == Mnemonic::Ud2 {
		return false;
	}
	if matches!(ins.mnemonic(), Mnemonic::Syscall | Mnemonic::Sysret | Mnemonic::Sysretq | Mnemonic::Rdmsr | Mnemonic::Wrmsr) && mode != 64 {
		return false;
	}
	if (ins.mnemonic() == Mnemonic::Int && !matches!(mode, 16 | 32))
		|| (matches!(ins.mnemonic(), Mnemonic::Iret | Mnemonic::Iretd | Mnemonic::Iretq)
			&& !(matches!(mode, 16 | 32) || (mode == 64 && ins.code() == Code::Iretq)))
	{
		return false;
	}
	// 16-bit MOV CR3, r32 runs in machine mode via mov_cr() cr3_dirty exit (bootmgr thunk 0x20000:0x8ac).
	if (is_mov_cr3(&ins) && !matches!(mode, 16 | 32 | 64)) || (is_mov_cr4(&ins) && !matches!(mode, 32 | 64)) {
		return false;
	}
	if is_mov_dr(&ins) && !matches!(mode, 32 | 64) {
		return false;
	}
	if (is_mov_ss(&ins) && !matches!(mode, 16 | 32)) || (is_pop_ss(&ins) && mode != 16) {
		return false;
	}
	if matches!(ins.mnemonic(), Mnemonic::Out | Mnemonic::In) && !matches!(mode, 16 | 32 | 64) {
		return false;
	}
	let (_, rex) = address_size(&bytes[..ins.len().min(bytes.len())], mode);
	supported(&ins, rex)
}

fn is_terminator(ins: &Instruction) -> bool {
	use Mnemonic::*;
	matches!(
		ins.mnemonic(),
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg | Jmp | Call | Ret | Retf | Int | Iret | Iretd | Iretq | Loop | Loope | Loopne | Jcxz | Jecxz | Jrcxz | Lss | Lidt | Lgdt | Sidt | Sgdt
			// POPF can set TF; STI can set inhibit; SYSCALL/SYSRET/SYSENTER/SYSEXIT change CPL (TLB slot key)
			| Popf | Popfd | Popfq | Sti | Syscall | Sysret | Sysretq | Sysenter | Sysexit
	) || is_mov_cr3(ins) || is_mov_cr4(ins) || is_mov_dr7_write(ins)
}

/// True when an instruction can run safely inside the 1-instruction STI interrupt shadow
/// within the same JIT block before checking `st.irq_pending` at the block tail.
fn is_safe_sti_shadow(ins: &Instruction) -> bool {
	use Mnemonic::*;
	// Near JMP (relative or r/m) and near Jcc execute safely inside the 1-instruction STI
	// shadow; Jmp and branch2 check `st.irq_pending` right before transferring to the target.
	if ins.mnemonic() == Jmp
		&& (is_near_rel(ins) || matches!(ins.code(), Code::Jmp_rm16 | Code::Jmp_rm32 | Code::Jmp_rm64))
	{
		return true;
	}
	if matches!(
		ins.mnemonic(),
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg
	) && is_near_rel(ins)
	{
		return true;
	}
	// Near RET executes safely inside the 1-instruction STI shadow (e.g. NT `sti; ret` /
	// `sti; ret 8` spinlock release epilogues); the Ret arm checks `st.irq_pending` right
	// before transferring to the popped return address.
	if ins.mnemonic() == Ret
		&& matches!(
			ins.code(),
			Code::Retnw | Code::Retnd | Code::Retnq | Code::Retnw_imm16 | Code::Retnd_imm16 | Code::Retnq_imm16
		)
	{
		return true;
	}
	// Near CALL executes safely inside the 1-instruction STI shadow (e.g. NT
	// `KiRetireDpcList` `sti; call ecx; cli`); the Call arm checks `st.irq_pending`
	// right before transferring to the target address.
	if ins.mnemonic() == Call
		&& (is_near_rel(ins) || matches!(ins.code(), Code::Call_rm16 | Code::Call_rm32 | Code::Call_rm64))
	{
		return true;
	}
	if is_terminator(ins) || is_mov_ss(ins) || is_pop_ss(ins) || requires_seg_load(ins) {
		return false;
	}
	// Reject MOV involving CR/DR (including MOV CR8, r which changes TPR/IRQL) or segment regs.
	if ins.mnemonic() == Mov
		&& (0..ins.op_count()).any(|i| {
			ins.op_kind(i) == OpKind::Register
				&& (ins.op_register(i).is_cr()
					|| ins.op_register(i).is_dr()
					|| ins.op_register(i).is_segment_register())
		})
	{
		return false;
	}
	// `cli` inside the 1-instruction STI shadow executes atomically before any maskable
	// IRQ can be taken and clears IF (or VIF under PVI), leaving inhibit=0.
	!matches!(
		ins.mnemonic(),
		Sti
			| Hlt
			| Ud2
			| In
			| Out
			| Insb
			| Insw
			| Insd
			| Outsb
			| Outsw
			| Outsd
			| Rdmsr
			| Wrmsr
			| Lidt
			| Lgdt
			| Lldt
			| Ltr
			| Invlpg
			| Wait
			| Swapgs
			| Monitor
			| Mwait
			| Vmcall
			| Xsetbv
			| Sysexit
			| Sysexitq
			| Verr
			| Verw
			| Pushf
			| Pushfd
			| Pushfq
	)
}

fn fetch(st: &JitState, model: MemoryModel, lin: u64, buf: &mut [u8; 15]) -> usize {
	let mut n = 0usize;
	while n < 15 {
		let a = lin.wrapping_add(n as u64);
		let chunk = (15 - n).min(0x1000 - (a & 0xFFF) as usize);
		if !st.read(model, a, &mut buf[n..n + chunk]) {
			while n < 15 && st.read(model, lin.wrapping_add(n as u64), &mut buf[n..n + 1]) {
				n += 1;
			}
			break;
		}
		n += chunk;
	}
	n
}

/// Machine-mode fetch: bytes of `lin` from the block's physical page (`page_lin` maps to
/// `st.code_page`); only the first instruction may continue into the next page.
/// Returns `(bytes_read, second_phys_page)` where `second_phys_page` is `Some(p)` if the
/// next linear page was translated and resolved to a valid physical page.
fn fetch_phys(st: &JitState, page_lin: u64, lin: u64, first: bool, buf: &mut [u8; 15]) -> (usize, Option<u64>) {
	if lin < page_lin || lin >= page_lin + 0x1000 {
		return (0, None);
	}
	let off = lin - page_lin;
	let n = (15).min(0x1000 - off as usize);
	let read = st.phys_read.unwrap();
	unsafe { read(st.bus_ctx, st.code_page + off, buf.as_mut_ptr(), n as u32) };
	if n == 15 || !first {
		return (n, None);
	}
	let x = st.code_xlate.unwrap();
	let next = unsafe { x(st.bus_ctx, (page_lin + 0x1000) & if st.mode == 64 { u64::MAX } else { 0xFFFF_FFFF }) };
	if next == u64::MAX {
		return (n, None);
	}
	unsafe { read(st.bus_ctx, next, buf[n..].as_mut_ptr(), (15 - n) as u32) };
	(15, Some(next & !0xFFF))
}

fn is_mov_cr3(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Mov
		&& ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& ins.op0_register() == Register::CR3
		&& ins.op1_kind() == OpKind::Register
		&& ins.op1_register().is_gpr()
}

fn is_mov_cr4(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Mov
		&& ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& ins.op0_register() == Register::CR4
		&& ins.op1_kind() == OpKind::Register
		&& ins.op1_register().is_gpr()
}

fn is_cr4_pge_alu(ins: &Instruction) -> bool {
	matches!(ins.mnemonic(), Mnemonic::Or | Mnemonic::Xor | Mnemonic::And)
		&& ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& ins.op0_register().is_gpr()
		&& matches!(ins.op0_register().size(), 4 | 8)
		&& matches!(
			ins.op1_kind(),
			OpKind::Immediate8 | OpKind::Immediate8to32 | OpKind::Immediate8to64 | OpKind::Immediate32 | OpKind::Immediate32to64
		)
}

fn is_dr0_7(r: Register) -> bool {
	matches!(
		r,
		Register::DR0 | Register::DR1 | Register::DR2 | Register::DR3 | Register::DR4 | Register::DR5 | Register::DR6 | Register::DR7
	)
}

fn dr_reg_index(r: Register) -> u64 {
	match r {
		Register::DR0 => 0,
		Register::DR1 => 1,
		Register::DR2 => 2,
		Register::DR3 => 3,
		Register::DR4 | Register::DR6 => 6,
		Register::DR5 | Register::DR7 => 7,
		_ => unreachable!(),
	}
}

fn is_mov_dr(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Mov
		&& ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& ins.op1_kind() == OpKind::Register
		&& ((is_dr0_7(ins.op0_register()) && ins.op1_register().is_gpr() && matches!(ins.op1_register().size(), 4 | 8))
			|| (ins.op0_register().is_gpr() && matches!(ins.op0_register().size(), 4 | 8) && is_dr0_7(ins.op1_register())))
}

fn is_mov_dr7_write(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Mov
		&& ins.op_count() == 2
		&& ins.op0_kind() == OpKind::Register
		&& matches!(ins.op0_register(), Register::DR5 | Register::DR7)
		&& ins.op1_kind() == OpKind::Register
		&& ins.op1_register().is_gpr()
		&& ins.op1_register().size() == 4
}

fn is_mov_ss(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Mov && ins.op_count() == 2 && ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::SS
}

fn is_pop_ss(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Pop && ins.op_count() == 1 && ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::SS
}

fn is_invlpg_pm_ok(ins: &Instruction) -> bool {
	ins.mnemonic() == Mnemonic::Invlpg && ins.op_count() >= 1 && ins.op0_kind() == OpKind::Memory
}

fn requires_seg_load(ins: &Instruction) -> bool {
	match ins.mnemonic() {
		Mnemonic::Mov => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& matches!(ins.op0_register(), Register::ES | Register::DS | Register::FS | Register::GS)
		}
		Mnemonic::Pop => {
			ins.op_count() == 1
				&& ins.op0_kind() == OpKind::Register
				&& matches!(ins.op0_register(), Register::ES | Register::DS | Register::FS | Register::GS)
		}
		Mnemonic::Lds | Mnemonic::Les | Mnemonic::Lfs | Mnemonic::Lgs => true,
		_ => false,
	}
}

fn decode_bb(
	st: &JitState,
	opts: &Options,
	start: u64,
	page_lin: u64,
	max_insns: usize,
	info: &mut InstructionInfoFactory,
	touched: &mut u16,
	written: &mut u16,
	allow_fault_first: bool,
	phys_page_2: &mut Option<u64>,
) -> Option<Vec<Insn>> {
	let mode = st.mode;
	let im = ip_mask(mode);
	let lmask = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let dopts = if opts.amd { DecoderOptions::AMD } else { DecoderOptions::NONE };
	let mut ip = start;
	let mut after_sti_shadow = false;
	let mut after_mov_cr4 = 0u8;
	let mut mov_cr4_reg = Register::None;
	let mut insns = Vec::new();
	while insns.len() < max_insns.max(1) {
		let mut lin = st.seg_base[CS].wrapping_add(ip);
		if mode != 64 {
			lin &= 0xFFFF_FFFF;
		}
		let mut buf = [0u8; 15];
		let (n, p2) = if opts.machine {
			fetch_phys(st, page_lin, lin, allow_fault_first && insns.is_empty(), &mut buf)
		} else {
			(fetch(st, opts.memory, lin, &mut buf), None)
		};
		let mut dec = Decoder::with_ip(mode, &buf[..n], ip, dopts);
		let ins = dec.decode();
		let (asz, rex) = address_size(&buf[..ins.len().min(n)], mode);
		let next = ip.wrapping_add(ins.len() as u64) & im;
		let mut fault = None;
		if ins.is_invalid() {
			// In machine mode, 0xFE 0x38 <id> is the vibeOS HRT callback trap, not a real #UD.
			// When hle_cb is installed in 16-bit mode and the trap does not straddle a page,
			// emit an inline callback call; otherwise exit as unsupported to fall back to bus.callback.
			if opts.machine && n >= 3 && buf[0] == 0xFE && buf[1] == 0x38 {
				if st.hle_cb.is_some() && (lin & 0xFFF) + 3 <= 0x1000 {
					if mode == 16 {
						let next_hle = ip.wrapping_add(3) & im;
						insns.push(Insn { ins, ip, next: next_hle, asz, probe: None, fault: None, hle_id: Some(buf[2]) });
						ip = next_hle;
						continue;
					}
					if mode == 32 && matches!(buf[2], CB_GUEST_HLE | CB_RUST_REPLACE) {
						let next_hle = ip.wrapping_add(3) & im;
						insns.push(Insn { ins, ip, next: next_hle, asz, probe: None, fault: None, hle_id: Some(buf[2]) });
						break;
					}
				}
				if insns.is_empty() {
					return None;
				}
				break;
			}
			fault = Some(if dec.last_error() == DecoderError::NoMoreBytes { PF_VEC } else { UD });
		} else if ins.mnemonic() == Mnemonic::Ud2 {
			fault = Some(UD);
		} else if ins.mnemonic() == Mnemonic::Reservednop
			&& matches!(ins.code(), Code::Reservednop_rm16_r16_0F0D | Code::Reservednop_rm32_r32_0F0D | Code::Reservednop_rm64_r64_0F0D)
			&& ins.op0_kind() == OpKind::Register
		{
			// the 0F 0D prefetch group needs a memory operand
			fault = Some(UD);
		} else if opts.machine
			&& matches!(mode, 32 | 64)
			&& st.hle_cb.is_some()
			&& ((after_sti_shadow && (ins.mnemonic() == Mnemonic::Hlt || (mode == 32 && ins.mnemonic() == Mnemonic::Sysexit))) || is_invlpg_pm_ok(&ins))
			&& fault.is_none()
		{
			// Dedicated 32/64-bit `sti; hlt` idle fast-path, 32-bit `sti; sysexit` return fold
			// (ntoskrnl!KiSystemServiceExit), and 32/64-bit `invlpg [mem]` exit helper.
			let hlt_straddle = (lin & 0xFFF) + ins.len() as u64 > 0x1000;
			if !hlt_straddle {
				let probe = if (lin & 0xFFF) + 15 > 0x1000 { Some(((lin & !0xFFF) + 0x1000) & lmask) } else { None };
				insns.push(Insn { ins, ip, next, asz, probe, fault: None, hle_id: None });
			}
			break;
		} else if !supported(&ins, rex)
			|| (is_mov_cr3(&ins) && (!opts.machine || !matches!(mode, 16 | 32 | 64)))
			|| (is_mov_cr4(&ins) && (!opts.machine || !matches!(mode, 32 | 64)))
			|| (is_mov_dr(&ins) && (!matches!(mode, 32 | 64) || !opts.machine || st.hle_cb.is_none()))
			|| (matches!(ins.mnemonic(), Mnemonic::Syscall | Mnemonic::Sysret | Mnemonic::Sysretq) && mode != 64)
			|| (matches!(ins.mnemonic(), Mnemonic::Sysenter | Mnemonic::Sysexit) && (mode != 32 || !opts.machine || st.hle_cb.is_none()))
			|| (ins.mnemonic() == Mnemonic::Lar && (!opts.machine || st.hle_cb.is_none()))
			|| (matches!(ins.mnemonic(), Mnemonic::Insw | Mnemonic::Outsw) && (mode != 32 || !opts.machine || st.hle_cb.is_none()))
			|| (matches!(ins.mnemonic(), Mnemonic::Rdmsr | Mnemonic::Wrmsr) && (mode != 64 || !opts.machine))
			|| (ins.mnemonic() == Mnemonic::Cpuid && (!opts.machine || st.hle_cb.is_none()))
			|| (ins.mnemonic() == Mnemonic::Int && (mode == 64 || (mode == 32 && st.hle_cb.is_none())))
			|| (matches!(ins.mnemonic(), Mnemonic::Iret | Mnemonic::Iretd | Mnemonic::Iretq)
				&& ((mode == 64 && (ins.code() != Code::Iretq || st.hle_cb.is_none()))
					|| (mode == 32 && st.hle_cb.is_none())))
			|| (matches!(
				ins.code(),
				Code::Retfd | Code::Retfd_imm16 | Code::Jmp_ptr1632 | Code::Jmp_m1632 | Code::Call_ptr1632 | Code::Call_m1632
			) && (!matches!(mode, 16 | 32) || !opts.machine || st.hle_cb.is_none()))
			|| (ins.mnemonic() == Mnemonic::Lss && (!matches!(mode, 16 | 32) || !opts.machine || st.hle_cb.is_none()))
			|| (matches!(ins.mnemonic(), Mnemonic::Lidt | Mnemonic::Lgdt | Mnemonic::Sidt | Mnemonic::Sgdt) && (!opts.machine || st.hle_cb.is_none()))
			|| (is_pop_ss(&ins) && mode != 16)
			|| (is_mov_ss(&ins) && (mode == 32 && (!opts.machine || st.seg_load.is_none()) || !matches!(mode, 16 | 32)))
			|| (ins.mnemonic() == Mnemonic::Out
				&& (!matches!(mode, 16 | 32 | 64)
					|| (matches!(ins.code(), Code::Out_DX_AX | Code::Out_DX_EAX) && st.out_n_cb.is_none())
					|| (!matches!(ins.code(), Code::Out_DX_AX | Code::Out_DX_EAX) && st.out8_cb.is_none())))
			|| (ins.mnemonic() == Mnemonic::In
				&& (!matches!(mode, 16 | 32 | 64)
					|| (matches!(ins.code(), Code::In_AX_DX | Code::In_EAX_DX) && st.in_n_cb.is_none())
					|| (!matches!(ins.code(), Code::In_AX_DX | Code::In_EAX_DX) && st.in8_cb.is_none())))
			|| (requires_seg_load(&ins) && st.seg_load.is_none())
			|| (matches!(ins.mnemonic(), Mnemonic::Verr | Mnemonic::Verw) && st.seg_ver.is_none())
		{
			if insns.is_empty() {
				return None;
			}
			break;
		}
		// Machine mode allows a single instruction straddling a 4 KiB page boundary as its own
		// block when the second physical page resolves; both pages are watched for writes and
		// the second-page probe keeps #PF semantics exact.
		let ins_straddles = opts.machine && (lin & 0xFFF) + ins.len() as u64 > 0x1000;
		let is_straddle = ins_straddles && fault.is_none();
		// A straddling #UD/invalid decode on bb0 read bytes from page 2, so attach phys_page_2
		// to keep page 2 SMC-watched and exclude the fault block from AOT caching.
		if ins_straddles && fault == Some(UD) && insns.is_empty() && allow_fault_first {
			let Some(next_page) = p2.filter(|&p| p != u64::MAX) else {
				return None;
			};
			*phys_page_2 = Some(next_page & !0xFFF);
		}
		if is_straddle {
			if !insns.is_empty() {
				break;
			}
			let Some(next_page) = p2.filter(|&p| p != u64::MAX) else {
				return None;
			};
			*phys_page_2 = Some(next_page & !0xFFF);
		}
		let probe = if opts.machine && (lin & 0xFFF) + 15 > 0x1000 { Some(((lin & !0xFFF) + 0x1000) & lmask) } else { None };
		if fault.is_some() {
			if !insns.is_empty() {
				break;
			}
			if !allow_fault_first {
				return None;
			}
			insns.push(Insn { ins, ip, next, asz, probe: None, fault, hle_id: None });
			break;
		}
		if after_sti_shadow && (is_straddle || !is_safe_sti_shadow(&ins)) {
			break;
		}
		if after_mov_cr4 == 1 {
			if is_straddle || (!is_mov_cr4(&ins) && !(is_cr4_pge_alu(&ins) && ins.op0_register().full_register() == mov_cr4_reg)) {
				break;
			}
		} else if after_mov_cr4 == 2 {
			if is_straddle || !is_mov_cr4(&ins) || ins.op_register(1).full_register() != mov_cr4_reg {
				break;
			}
		}
		for r in info.info(&ins).used_registers() {
			let reg = r.register();
			if !reg.is_gpr() {
				continue;
			}
			let num = reg.full_register().number();
			if num >= 16 {
				continue;
			}
			*touched |= 1 << num;
			if matches!(r.access(), OpAccess::Write | OpAccess::ReadWrite | OpAccess::CondWrite | OpAccess::ReadCondWrite) {
				*written |= 1 << num;
			}
		}
		if matches!(ins.mnemonic(), Mnemonic::Syscall | Mnemonic::Sysret | Mnemonic::Sysretq) {
			*touched |= (1 << RCX) | (1 << 11);
			if ins.mnemonic() == Mnemonic::Syscall {
				*written |= (1 << RCX) | (1 << 11);
			}
		}
		if after_sti_shadow || after_mov_cr4 == 2 || (after_mov_cr4 == 1 && is_mov_cr4(&ins)) {
			insns.push(Insn { ins, ip, next, asz, probe, fault: None, hle_id: None });
			break;
		}
		if after_mov_cr4 == 1 {
			insns.push(Insn { ins, ip, next, asz, probe, fault: None, hle_id: None });
			after_mov_cr4 = 2;
			ip = next;
			continue;
		}
		let fold_sti_shadow = opts.machine && ins.mnemonic() == Mnemonic::Sti && !is_straddle && fault.is_none();
		let fold_mov_cr4_pair = opts.machine && matches!(mode, 32 | 64) && st.hle_cb.is_some() && is_mov_cr4(&ins) && !is_straddle && fault.is_none();
		let term = is_terminator(&ins);
		insns.push(Insn { ins, ip, next, asz, probe, fault: None, hle_id: None });
		if fold_sti_shadow {
			after_sti_shadow = true;
			ip = next;
			continue;
		}
		if fold_mov_cr4_pair {
			after_mov_cr4 = 1;
			mov_cr4_reg = ins.op_register(1).full_register();
			ip = next;
			continue;
		}
		if term || is_straddle {
			break;
		}
		ip = next;
	}
	if insns.is_empty() { None } else { Some(insns) }
}

fn bb_static_targets(bb: &BasicBlock) -> [Option<u64>; 2] {
	let Some(last) = bb.insns.last() else { return [None, None] };
	if last.fault.is_some() {
		return [None, None];
	}
	if let Some(id) = last.hle_id {
		return if matches!(id, CB_GUEST_HLE | CB_RUST_REPLACE) { [None, None] } else { [Some(last.next), None] };
	}
	use Mnemonic::*;
	match last.ins.mnemonic() {
		Jmp if is_near_rel(&last.ins) => [Some(last.ins.near_branch_target()), None],
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg | Loop | Loope | Loopne | Jcxz | Jecxz | Jrcxz => {
			[Some(last.ins.near_branch_target()), Some(last.next)]
		}
		_ if is_mov_cr3(&last.ins) || is_mov_cr4(&last.ins) || is_mov_dr7_write(&last.ins) => [None, None],
		Call | Ret | Retf | Int | Iret | Iretd | Iretq | Jmp | Popf | Popfd | Popfq | Sti | Syscall | Sysret | Sysretq | Sysenter | Sysexit | Invlpg => [None, None],
		_ => [Some(last.next), None],
	}
}

/// Decodes the block (or multi-block mini-CFG region when `opts.loops` is enabled) at `st.rip`.
/// None: its first instruction is not supported.
pub(crate) fn plan(st: &JitState, opts: &Options) -> Option<Plan> {
	let mode = st.mode;
	let im = ip_mask(mode);
	let start = st.rip & im;
	let lmask = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let page_lin = st.seg_base[CS].wrapping_add(start) & lmask & !0xFFF;
	let cs_limit = st.seg_limit[CS] as u64;
	// 16-bit machine-mode instructions expand to 4-5 Cranelift IR blocks each (segment bounds,
	// unpaged RAM hole check, SMC watch), so large superblocks cause superlinear Cranelift
	// compile latency and RSS spikes during Win16 repaints (win203/win30 resize).
	let max_total = if mode == 16 && opts.machine {
		opts.max_insns.min(16).max(1)
	} else {
		opts.max_insns.max(1)
	};
	let mut info = InstructionInfoFactory::new();
	let (mut touched, mut written) = (0u16, 0u16);
	let mut phys_page_2 = None;
	let bb0_insns = decode_bb(st, opts, start, page_lin, max_total, &mut info, &mut touched, &mut written, true, &mut phys_page_2)?;
	let mut total_insns = bb0_insns.len();
	let mut blocks = vec![BasicBlock { start, insns: bb0_insns, live_after: Vec::new(), live_in: F_ALL, preds: 0 }];
	if opts.loops && blocks[0].insns.last().unwrap().fault.is_none() && phys_page_2.is_none() {
		let max_blocks = if mode == 16 && opts.machine { max_region_blocks().min(4) } else { max_region_blocks() };
		let win_lo = start.saturating_sub(region_back_window());
		let win_hi = start.saturating_add(region_fwd_window());
		let mut bi = 0usize;
		while bi < blocks.len() && blocks.len() < max_blocks && total_insns < max_total {
			let raw_targets = bb_static_targets(&blocks[bi]);
			// Superblock order: prefer backward loop edges first, otherwise fallthrough before side branch.
			let targets = match raw_targets {
				[Some(t), Some(ft)] if t > blocks[bi].start => [Some(ft), Some(t)],
				other => other,
			};
			for t in targets.into_iter().flatten() {
				if blocks.len() >= max_blocks || total_insns >= max_total {
					break;
				}
				let valid = if mode == 64 { canonical(t) } else { t <= cs_limit };
				if !valid {
					continue;
				}
				if blocks.iter().any(|b| b.start == t) {
					continue;
				}
				if t < win_lo || t > win_hi {
					continue;
				}
				if opts.machine {
					let t_lin = st.seg_base[CS].wrapping_add(t) & lmask;
					if (t_lin & !0xFFF) != page_lin {
						continue;
					}
				}
				let rem = max_total - total_insns;
				let mut p2 = None;
				if let Some(insns) = decode_bb(st, opts, t, page_lin, rem, &mut info, &mut touched, &mut written, false, &mut p2) {
					// Reject secondary region blocks that straddle onto a second physical page:
					// Plan tracks only bb0's phys_page_2, so a straddling secondary block skips
					// SMC watching on page 2 and leaks into the AOT cache with page 2 unchecked.
					if p2.is_some() {
						continue;
					}
					total_insns += insns.len();
					blocks.push(BasicBlock { start: t, insns, live_after: Vec::new(), live_in: F_ALL, preds: 0 });
				}
			}
			bi += 1;
		}
	}
	blocks[0].preds = 1;
	let mut has_loop = false;
	if opts.loops {
		for bi in 0..blocks.len() {
			let targets = bb_static_targets(&blocks[bi]);
			for t in targets.into_iter().flatten() {
				if let Some(dst) = blocks.iter().position(|b| b.start == t) {
					blocks[dst].preds += 1;
					if dst <= bi {
						has_loop = true;
					}
				}
			}
		}
	}
	let mut succs: Vec<[Option<usize>; 2]> = Vec::with_capacity(blocks.len());
	let mut has_ext_exit: Vec<bool> = Vec::with_capacity(blocks.len());
	for bb in &blocks {
		let targets = bb_static_targets(bb);
		let mut s = [None; 2];
		let mut ext = false;
		let is_uncond_jmp = bb.insns.last().is_some_and(|i| i.ins.mnemonic() == Mnemonic::Jmp && is_near_rel(&i.ins));
		let is_cond = bb.insns.last().is_some_and(|i| {
			matches!(
				i.ins.mnemonic(),
				Mnemonic::Jo
					| Mnemonic::Jno
					| Mnemonic::Jb
					| Mnemonic::Jae
					| Mnemonic::Je
					| Mnemonic::Jne
					| Mnemonic::Jbe
					| Mnemonic::Ja
					| Mnemonic::Js
					| Mnemonic::Jns
					| Mnemonic::Jp
					| Mnemonic::Jnp
					| Mnemonic::Jl
					| Mnemonic::Jge
					| Mnemonic::Jle
					| Mnemonic::Jg
					| Mnemonic::Loop
					| Mnemonic::Loope
					| Mnemonic::Loopne
					| Mnemonic::Jcxz
					| Mnemonic::Jecxz
					| Mnemonic::Jrcxz
			)
		});
		if !is_uncond_jmp && !is_cond {
			// Dynamic/indirect/call/ret/non-branch terminator may exit the superblock.
			ext = true;
		}
		for (k, t) in targets.into_iter().enumerate() {
			match t {
				Some(addr) => match blocks.iter().position(|b| b.start == addr) {
					Some(dst) => s[k] = Some(dst),
					None => ext = true,
				},
				None => {
					if is_uncond_jmp || is_cond {
						ext = true;
					}
				}
			}
		}
		succs.push(s);
		has_ext_exit.push(ext);
	}
	// Cross-block backward fixed-point dead-flag (EFLAGS) liveness across the entire superblock.
	let mut live_in: Vec<u8> = vec![F_ALL; blocks.len()];
	let mut live_out: Vec<u8> = vec![F_ALL; blocks.len()];
	for _ in 0..8 {
		let mut changed = false;
		for bi in (0..blocks.len()).rev() {
			let mut out = if has_ext_exit[bi] { F_ALL } else { 0 };
			for dst in succs[bi].into_iter().flatten() {
				out |= live_in[dst];
			}
			live_out[bi] = out;
			let mut live = out;
			let bb = &blocks[bi];
			for i in (0..bb.insns.len()).rev() {
				if insn_can_fault(&bb.insns[i]) {
					live = F_ALL;
				} else {
					let (r, w) = insn_flag_rw(&bb.insns[i].ins);
					live = (live & !w) | r;
				}
			}
			if live != live_in[bi] {
				live_in[bi] = live;
				changed = true;
			}
		}
		if !changed {
			break;
		}
	}
	for (bi, bb) in blocks.iter_mut().enumerate() {
		let mut live = live_out[bi];
		let mut la = vec![F_ALL; bb.insns.len()];
		for i in (0..bb.insns.len()).rev() {
			la[i] = live;
			if insn_can_fault(&bb.insns[i]) {
				live = F_ALL;
			} else {
				let (r, w) = insn_flag_rw(&bb.insns[i].ins);
				live = (live & !w) | r;
			}
		}
		bb.live_after = la;
		bb.live_in = live;
	}
	let needs_lazy_vars = blocks.iter().any(|bb| bb.preds > 1 && bb.live_in != 0);
	Some(Plan { blocks, start, has_loop, needs_lazy_vars, touched, written, phys_page_2 })
}

fn cc_flags(cc: ConditionCode) -> u8 {
	use ConditionCode as C;
	match cc {
		C::o | C::no => F_OF,
		C::b | C::ae => F_CF,
		C::e | C::ne => F_ZF,
		C::be | C::a => F_CF | F_ZF,
		C::s | C::ns => F_SF,
		C::p | C::np => F_PF,
		C::l | C::ge => F_SF | F_OF,
		C::le | C::g => F_ZF | F_SF | F_OF,
		_ => F_ALL,
	}
}

/// Conservative check: returns false only for pure register/immediate instructions that
/// can never take a side exit (no memory access, no divide, no privilege/SSE/target checks).
fn insn_can_fault(insn: &Insn) -> bool {
	if insn.fault.is_some() {
		return true;
	}
	let ins = &insn.ins;
	use Mnemonic::*;
	let m = ins.mnemonic();
	if m == Lea {
		return false;
	}
	for i in 0..ins.op_count() {
		if ins.op_kind(i) == OpKind::Memory {
			return true;
		}
	}
	match m {
		Mov => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op1_kind() == OpKind::Register
				&& (matches!(ins.op0_register(), Register::CR0 | Register::CR2 | Register::CR3 | Register::CR4 | Register::CR8)
					|| ins.op0_register().is_segment_register()
					|| matches!(ins.op1_register(), Register::CR0 | Register::CR2 | Register::CR3 | Register::CR4 | Register::CR8))
		}
		Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test | Inc | Dec | Neg | Not | Movzx | Movsx | Movsxd | Xchg | Bswap | Cbw
		| Cwde | Cdqe | Cwd | Cdq | Cqo | Clc | Stc | Cmc | Cld | Std | Lahf | Sahf | Cmova | Cmovae | Cmovb | Cmovbe | Cmove
		| Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs | Cmovns | Seta | Setae | Setb | Setbe
		| Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns | Nop | Endbr32 | Endbr64 | Rdsspd | Rdsspq | Lfence
		| Mfence | Sfence | Prefetch | Prefetchw | Prefetchwt1 | Prefetchit0 | Prefetchit1 | Prefetchnta | Prefetcht0 | Prefetcht1
		| Prefetcht2 | Clflush | Clflushopt | Reservednop | Pause | Rol | Ror | Shl | Sal | Shr
		| Sar | Shld | Shrd | Imul | Mul | Bt | Bts | Btr | Btc | Bsf | Bsr | Tzcnt | Lzcnt | Popcnt | Xadd | Cmpxchg | Movbe | Salc
		| Andn | Bextr | Blsi | Blsmsk | Blsr | Bzhi | Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Adcx | Adox | Crc32 => false,
		_ => true,
	}
}

/// Returns `(flags_read, flags_unconditionally_written)` for arithmetic flags (F_CF..F_OF).
fn insn_flag_rw(ins: &Instruction) -> (u8, u8) {
	use Mnemonic::*;
	match ins.mnemonic() {
		Add | Sub | Cmp | And | Or | Xor | Test | Neg | Xadd | Cmpxchg | Andn | Bextr | Blsi | Blsmsk | Blsr | Bzhi | Popcnt | Imul
		| Mul => (0, F_ALL),
		Adc | Sbb => (F_CF, F_ALL),
		Inc | Dec => (0, F_PF | F_AF | F_ZF | F_SF | F_OF),
		Shl | Sal | Shr | Sar => {
			if ins.op1_kind() == OpKind::Immediate8 {
				let w = match ins.op0_kind() {
					OpKind::Register => ins.op0_register().size() as u32 * 8,
					_ => ins.memory_size().size() as u32 * 8,
				};
				let cmask = if w == 64 { 0x3F } else { 0x1F };
				if (ins.immediate8() & cmask) != 0 {
					return (0, F_ALL);
				}
			}
			(0, 0)
		}
		Shld | Shrd => {
			if ins.op2_kind() == OpKind::Immediate8 {
				let w = match ins.op0_kind() {
					OpKind::Register => ins.op0_register().size() as u32 * 8,
					_ => ins.memory_size().size() as u32 * 8,
				};
				let cmask = if w == 64 { 0x3F } else { 0x1F };
				if (ins.immediate8() & cmask) != 0 {
					return (0, F_ALL);
				}
			}
			(0, 0)
		}
		Rol | Ror => {
			if ins.op1_kind() == OpKind::Immediate8 {
				let w = match ins.op0_kind() {
					OpKind::Register => ins.op0_register().size() as u32 * 8,
					_ => ins.memory_size().size() as u32 * 8,
				};
				let cmask = if w == 64 { 0x3F } else { 0x1F };
				if (ins.immediate8() & cmask) != 0 {
					return (0, F_CF | F_OF);
				}
			}
			(0, 0)
		}
		Clc | Stc => (0, F_CF),
		Cmc => (F_CF, F_CF),
		Rcl | Rcr => (F_CF, F_CF | F_OF),
		Bt | Bts | Btr | Btc => (0, F_CF),
		Bsf | Bsr => (0, F_ZF),
		Verr | Verw | Lsl | Lar => (0, F_ZF),
		Tzcnt | Lzcnt => (0, F_CF | F_ZF),
		Adcx => (F_CF, F_CF),
		Adox => (F_OF, F_OF),
		Salc => (F_CF, 0),
		Sahf => (0, F_CF | F_PF | F_AF | F_ZF | F_SF),
		Lahf | Pushf | Pushfd | Pushfq | Int => (F_ALL, 0),
		Popf | Popfd | Popfq | Iret | Syscall | Sysret | Sysretq | Sysenter | Sysexit => (0, F_ALL),
		Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs
		| Cmovns | Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets
		| Setns | Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => {
			(cc_flags(ins.condition_code()), 0)
		}
		Loope | Loopne => (F_ZF, 0),
		Loop | Jcxz | Jecxz | Jrcxz | Jmp | Call | Ret | Mov | Movzx | Movsx | Movsxd | Lea | Xchg | Bswap | Not | Cbw | Cwde | Cdqe
		| Cwd | Cdq | Cqo | Cld | Std | Nop | Endbr32 | Endbr64 | Rdsspd | Rdsspq | Lfence | Mfence | Sfence | Prefetchnta | Prefetcht0 | Prefetcht1
		| Prefetcht2 | Prefetch | Prefetchw | Prefetchwt1 | Prefetchit0 | Prefetchit1 | Clflush | Clflushopt | Reservednop | Pause
		| Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Crc32 | Movbe | Xlatb | Push | Pop | Pusha | Pushad | Popa | Popad | Leave | Cli | Sti
		| Movnti | Clts | Xgetbv | Stac | Clac | Rdpid | Enter | Lds | Les | Lfs | Lgs | Cpuid
		| Movsldup | Movshdup | Vmovsldup | Vmovshdup => (0, 0),
		Ptest | Vptest | Vtestps | Vtestpd
		| Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Pcmpistri | Pcmpistrm
		| Vpcmpestri | Vpcmpestri64 | Vpcmpestrm | Vpcmpestrm64 | Vpcmpistri | Vpcmpistrm => (0, F_ALL),
		_ => (F_ALL, 0),
	}
}

// ---- translation ------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Pend {
	op: u32,
	w: u32,
	a: Value,
	b: Value,
	res: Value,
	aux: Value,
}

#[derive(Clone, Copy)]
enum Flags {
	/// arithmetic flags as the state holds them: RFLAGS plus possibly a lazy record
	Dynamic,
	/// the rflags variable is exact
	Known,
	Pending(Pend),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BaseTag {
	Reg(usize),
	Seg(usize),
	RipPage(u64),
}

#[derive(Clone, Copy)]
struct TlbCacheEntry {
	tag: BaseTag,
	/// Valid 4 KiB-aligned canonical page address (low 12 bits == 0), or invalid sentinel
	/// (`1` in 64-bit mode, `INVALID_TLB_PAGE_32` in 16/32-bit mode).
	page: Value,
	/// `host_page.wrapping_sub(page)` when `page != 1`.
	addend: Value,
	/// Last linear address and size proven to lie on `page` (when `page != 1`).
	last_lin: Value,
	last_size: usize,
}

struct SavedTlbState {
	tlb_r: Vec<TlbCacheEntry>,
	tlb_w: Vec<TlbCacheEntry>,
	seg_cache: [Option<(Value, Value, Value)>; 6],
	fs_base: Option<Value>,
	gs_base: Option<Value>,
}

struct Tr<'a, 'b> {
	b: &'a mut FunctionBuilder<'b>,
	st: Value,
	mode: u32,
	opts: Options,
	regs: [Variable; 16],
	rflags: Variable,
	lazy: [Variable; 6],
	budget: Variable,
	flags: Flags,
	plan: &'a Plan,
	tail_sig: SigRef,
	bus_sig: SigRef,
	helper_sig: Option<SigRef>,
	div_sig: Option<SigRef>,
	crc32_sig: Option<SigRef>,
	pdep_sig: Option<SigRef>,
	comi_sig: Option<SigRef>,
	rep_sig: Option<SigRef>,
	crypto_sig: Option<SigRef>,
	pcmpstr_sig: Option<SigRef>,
	x87_sig: Option<SigRef>,
	seg_sig: Option<SigRef>,
	hle_sig: Option<SigRef>,
	out8_sig: Option<SigRef>,
	in8_sig: Option<SigRef>,
	out_n_sig: Option<SigRef>,
	in_n_sig: Option<SigRef>,
	mem_base: Option<Value>,
	mem_size: Option<Value>,
	tlb_r: Option<Value>,
	tlb_w: Option<Value>,
	code_watch: Option<Value>,
	cs_limit: u64,
	cs_base: u64,
	ss_big: bool,
	flat_segs: bool,
	unpaged_flat: bool,
	rflags_dirty: bool,
	probe_sig: Option<SigRef>,
	// per block / instruction
	cur_bb: usize,
	idx: usize,
	ins: Instruction,
	ip: u64,
	next: u64,
	asz: u32,
	ea: Option<Value>,
	lin: Option<(usize, Value, u64, Value)>,
	lin_vec: u8,
	lin_tag: Option<BaseTag>,
	tlb_cache_r: Vec<TlbCacheEntry>,
	tlb_cache_w: Vec<TlbCacheEntry>,
	simd_checked: u8,
	fpu_ensured: bool,
	fs_base: Option<Value>,
	gs_base: Option<Value>,
	seg_cache: [Option<(Value, Value, Value)>; 6],
	slots: &'a mut Vec<Option<u64>>,
	cl_blocks: Vec<cranelift_codegen::ir::Block>,
	bb_entry_flags: Vec<Option<Flags>>,
	bb_entry_tlb: Vec<Option<SavedTlbState>>,
	/// side-exit blocks already built for the current BB: (instruction, vector, flag form, block)
	exits: Vec<(usize, u8, (u8, [u32; 4]), cranelift_codegen::ir::Block)>,
}

const fn off_gpr(i: usize) -> i32 {
	(offset_of!(JitState, gpr) + i * 8) as i32
}
const OFF_RIP: i32 = offset_of!(JitState, rip) as i32;
const OFF_RFLAGS: i32 = offset_of!(JitState, rflags) as i32;
const OFF_LOP: i32 = (offset_of!(JitState, lazy) + offset_of!(crate::LazyFlags, op)) as i32;
const OFF_LW: i32 = (offset_of!(JitState, lazy) + offset_of!(crate::LazyFlags, width)) as i32;
const OFF_LA: i32 = (offset_of!(JitState, lazy) + offset_of!(crate::LazyFlags, a)) as i32;
const OFF_LB: i32 = (offset_of!(JitState, lazy) + offset_of!(crate::LazyFlags, b)) as i32;
const OFF_LRES: i32 = (offset_of!(JitState, lazy) + offset_of!(crate::LazyFlags, res)) as i32;
const OFF_LAUX: i32 = (offset_of!(JitState, lazy) + offset_of!(crate::LazyFlags, aux)) as i32;
const fn off_seg_base(i: usize) -> i32 {
	(offset_of!(JitState, seg_base) + i * 8) as i32
}
const fn off_seg_min(i: usize) -> i32 {
	(offset_of!(JitState, seg_min) + i * 8) as i32
}
const fn off_seg_limit(i: usize) -> i32 {
	(offset_of!(JitState, seg_limit) + i * 4) as i32
}
const OFF_FAULT: i32 = offset_of!(JitState, fault) as i32;
const OFF_IRQ_PENDING: i32 = offset_of!(JitState, irq_pending) as i32;
const OFF_IRR_CLASS: i32 = offset_of!(JitState, irr_class) as i32;
const OFF_INHIBIT: i32 = offset_of!(JitState, inhibit) as i32;
const OFF_SEG_SEL: i32 = offset_of!(JitState, seg_sel) as i32;
const OFF_BUDGET: i32 = offset_of!(JitState, budget) as i32;
const OFF_MEM_BASE: i32 = offset_of!(JitState, mem_base) as i32;
const OFF_MEM_SIZE: i32 = offset_of!(JitState, mem_size) as i32;
const OFF_BUS_CTX: i32 = offset_of!(JitState, bus_ctx) as i32;
const OFF_BUS_READ: i32 = offset_of!(JitState, bus_read) as i32;
const OFF_BUS_WRITE: i32 = offset_of!(JitState, bus_write) as i32;
const OFF_SCRATCH: i32 = offset_of!(JitState, scratch) as i32;
const OFF_IC_SLOT: i32 = offset_of!(JitState, ic_slot) as i32;
const OFF_SLOT_RIP: i32 = offset_of!(Slot, rip) as i32;
const OFF_SLOT_LEN: i32 = offset_of!(Slot, len) as i32;
const OFF_PROBE: i32 = offset_of!(JitState, probe) as i32;
const OFF_KERNEL_GS_BASE: i32 = offset_of!(JitState, kernel_gs_base) as i32;
const OFF_TSC_BASE: i32 = offset_of!(JitState, tsc_base) as i32;
const OFF_TSC_AUX: i32 = offset_of!(JitState, tsc_aux) as i32;
const OFF_CPL: i32 = offset_of!(JitState, cpl) as i32;
const OFF_CR0: i32 = offset_of!(JitState, cr0) as i32;
const OFF_CR2: i32 = offset_of!(JitState, cr2) as i32;
const OFF_CR3: i32 = offset_of!(JitState, cr3) as i32;
const OFF_CR3_DIRTY: i32 = offset_of!(JitState, cr3_dirty) as i32;
const OFF_CR4: i32 = offset_of!(JitState, cr4) as i32;
const OFF_CR8: i32 = offset_of!(JitState, cr8) as i32;
const OFF_XCR0: i32 = offset_of!(JitState, xcr0) as i32;
const OFF_MXCSR: i32 = offset_of!(JitState, mxcsr) as i32;
const OFF_MXCSR_MASK: i32 = offset_of!(JitState, mxcsr_mask) as i32;
const OFF_XMM_PTR: i32 = offset_of!(JitState, xmm_ptr) as i32;
const OFF_YMMH_PTR: i32 = offset_of!(JitState, ymmh_ptr) as i32;
const OFF_YMM_ZERO_MASK: i32 = offset_of!(JitState, ymm_zero_mask) as i32;
const OFF_RAS: i32 = offset_of!(JitState, ras) as i32;
const OFF_RAS_ENTRY_RIP: i32 = offset_of!(RasEntry, rip) as i32;
const OFF_RAS_ENTRY_SLOT: i32 = offset_of!(RasEntry, slot) as i32;
const OFF_RAS_TOP: i32 = offset_of!(JitState, ras_top) as i32;
const _: () = assert!(OFF_LW == OFF_LOP + 4);
const _: () = assert!(std::mem::size_of::<RasEntry>() == 16);
const OFF_TLB_R: i32 = offset_of!(JitState, tlb_r) as i32;
const OFF_TLB_W: i32 = offset_of!(JitState, tlb_w) as i32;
const OFF_JMP_CACHE: i32 = offset_of!(JitState, jmp_cache) as i32;
const OFF_JMP_GEN: i32 = offset_of!(JitState, jmp_gen) as i32;
const OFF_JMP_RIP: i32 = offset_of!(JmpEntry, rip) as i32;
const OFF_JMP_F: i32 = offset_of!(JmpEntry, f) as i32;
const OFF_JMP_LEN: i32 = offset_of!(JmpEntry, len) as i32;
const OFF_JMP_ENTRY_GEN: i32 = offset_of!(JmpEntry, epoch) as i32;
const OFF_JMP_CS_BASE: i32 = offset_of!(JmpEntry, cs_base) as i32;
const OFF_CODE_WATCH: i32 = offset_of!(JitState, code_watch) as i32;
const OFF_MMX: i32 = offset_of!(JitState, mmx) as i32;
const OFF_FPU_SE: i32 = offset_of!(JitState, fpu_se) as i32;
const OFF_FPU_TAG: i32 = offset_of!(JitState, fpu_tag) as i32;
const OFF_FPU_SW: i32 = offset_of!(JitState, fpu_sw) as i32;
const OFF_FPU_CW: i32 = offset_of!(JitState, fpu_cw) as i32;
const OFF_FPU_TOP: i32 = offset_of!(JitState, fpu_top) as i32;
const OFF_MMX_WRITTEN: i32 = offset_of!(JitState, mmx_written) as i32;
const OFF_MMX_DIRTY: i32 = offset_of!(JitState, mmx_dirty) as i32;
const OFF_X87_DIRTY: i32 = offset_of!(JitState, x87_dirty) as i32;
const OFF_FPU_LOADED: i32 = offset_of!(JitState, fpu_loaded) as i32;
const OFF_FPU_SYNC: i32 = offset_of!(JitState, fpu_sync) as i32;
const OFF_EFER: i32 = offset_of!(JitState, efer) as i32;
const OFF_STAR: i32 = offset_of!(JitState, star) as i32;
const OFF_LSTAR: i32 = offset_of!(JitState, lstar) as i32;
const OFF_CSTAR: i32 = offset_of!(JitState, cstar) as i32;
const OFF_SFMASK: i32 = offset_of!(JitState, sfmask) as i32;

fn mf() -> MemFlagsData {
	MemFlagsData::trusted()
}

fn seg_index(r: Register) -> usize {
	match r {
		Register::ES => 0,
		Register::CS => 1,
		Register::SS => 2,
		Register::FS => 4,
		Register::GS => 5,
		_ => 3,
	}
}

fn reg_loc(r: Register) -> (usize, bool) {
	match r {
		Register::AH | Register::CH | Register::DH | Register::BH => (r as usize - Register::AH as usize, true),
		_ => (r.full_register().number(), false),
	}
}

fn int_ty(bytes: usize) -> Type {
	match bytes {
		1 => types::I8,
		2 => types::I16,
		4 => types::I32,
		_ => types::I64,
	}
}

#[inline]
fn lazy_sig(slot: &mut Option<SigRef>, b: &mut FunctionBuilder, make: fn() -> Signature) -> SigRef {
	*slot.get_or_insert_with(|| b.import_signature(make()))
}

fn make_helper_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s
}

fn make_div_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_crc32_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_pdep_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I64));
	s
}

fn make_comi_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I64));
	s
}

fn make_rep_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I64));
	s
}

fn make_probe_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I64));
	s
}

fn make_crypto_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s
}

fn make_pcmpstr_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	for t in [types::I64, types::I32, types::I32, types::I32, types::I64, types::I64] {
		s.params.push(AbiParam::new(t));
	}
	s.returns.push(AbiParam::new(types::I64));
	s
}

fn make_x87_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	for t in [types::I64, types::I32, types::I64, types::I64] {
		s.params.push(AbiParam::new(t));
	}
	s.returns.push(AbiParam::new(types::I64));
	s
}

fn make_seg_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_hle_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_out8_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_in8_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_out_n_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I32));
	s
}

fn make_in_n_sig() -> Signature {
	let mut s = Signature::new(CallConv::SystemV);
	s.params.push(AbiParam::new(types::I64));
	s.params.push(AbiParam::new(types::I32));
	s.params.push(AbiParam::new(types::I32));
	s.returns.push(AbiParam::new(types::I64));
	s
}

pub(crate) fn translate(
	func: &mut Function,
	fctx: &mut FunctionBuilderContext,
	frontend: cranelift_codegen::isa::TargetFrontendConfig,
	plan: &Plan,
	st: &TrInput,
	opts: &Options,
	slots: &mut Vec<Option<u64>>,
) {
	let mut b = FunctionBuilder::new(func, fctx);
	let tail_sig = b.import_signature(crate::make_tail_sig());
	let mut bus = Signature::new(CallConv::SystemV);
	for t in [types::I64, types::I64, types::I64, types::I32] {
		bus.params.push(AbiParam::new(t));
	}
	bus.returns.push(AbiParam::new(types::I32));
	let bus_sig = b.import_signature(bus);

	let entry = b.create_block();
	b.append_block_params_for_function_params(entry);
	b.switch_to_block(entry);
	let params = b.block_params(entry);
	let stv = params[0];
	let budget_p = params[1];
	let tail_p = [params[2], params[3], params[4], params[5]];
	let regs: [Variable; 16] = std::array::from_fn(|_| b.declare_var(types::I64));
	let rflags = b.declare_var(types::I64);
	let lazy: [Variable; 6] = std::array::from_fn(|_| b.declare_var(types::I64));
	let budget = b.declare_var(types::I64);
	for (i, r) in regs.iter().enumerate() {
		let v = if let Some(slot) = crate::TAIL_GPRS.iter().position(|&g| g == i) {
			tail_p[slot]
		} else if plan.touched & (1 << i) != 0 {
			b.ins().load(types::I64, mf(), stv, off_gpr(i))
		} else {
			b.ins().iconst(types::I64, 0)
		};
		b.def_var(*r, v);
	}
	let v = b.ins().load(types::I64, mf(), stv, OFF_RFLAGS);
	b.def_var(rflags, v);
	if plan.needs_lazy_vars {
		let lop = b.ins().uload32(mf(), stv, OFF_LOP);
		let lw = b.ins().uload32(mf(), stv, OFF_LW);
		b.def_var(lazy[0], lop);
		b.def_var(lazy[1], lw);
		for (i, off) in [OFF_LA, OFF_LB, OFF_LRES, OFF_LAUX].into_iter().enumerate() {
			let v = b.ins().load(types::I64, mf(), stv, off);
			b.def_var(lazy[2 + i], v);
		}
	}
	b.def_var(budget, budget_p);
	let (mem_base, mem_size) = if opts.memory == MemoryModel::Flat || st.unpaged_flat {
		(
			Some(b.ins().load(types::I64, mf().with_readonly(true), stv, OFF_MEM_BASE)),
			Some(b.ins().load(types::I64, mf().with_readonly(true), stv, OFF_MEM_SIZE)),
		)
	} else {
		(None, None)
	};
	let (tlb_r, tlb_w) = if opts.memory == MemoryModel::Callback && !st.unpaged_flat {
		(
			Some(b.ins().load(types::I64, mf(), stv, OFF_TLB_R)),
			Some(b.ins().load(types::I64, mf(), stv, OFF_TLB_W)),
		)
	} else {
		(None, None)
	};
	let code_watch = if opts.memory == MemoryModel::Callback && st.unpaged_flat && opts.machine && !opts.fastmem {
		Some(b.ins().load(types::I64, mf().with_readonly(true), stv, OFF_CODE_WATCH))
	} else {
		None
	};
	let cl_blocks: Vec<cranelift_codegen::ir::Block> = (0..plan.blocks.len()).map(|_| b.create_block()).collect();
	let bb_entry_flags: Vec<Option<Flags>> = plan
		.blocks
		.iter()
		.enumerate()
		.map(|(k, bb)| if k == 0 || bb.preds > 1 { Some(Flags::Dynamic) } else { None })
		.collect();
	let bb_entry_tlb: Vec<Option<SavedTlbState>> = (0..plan.blocks.len()).map(|_| None).collect();
	b.ins().jump(cl_blocks[0], &[]);
	let mut t = Tr {
		b: &mut b,
		st: stv,
		mode: st.mode,
		opts: *opts,
		regs,
		rflags,
		lazy,
		budget,
		flags: Flags::Dynamic,
		plan,
		tail_sig,
		bus_sig,
		helper_sig: None,
		div_sig: None,
		crc32_sig: None,
		pdep_sig: None,
		comi_sig: None,
		rep_sig: None,
		crypto_sig: None,
		pcmpstr_sig: None,
		x87_sig: None,
		seg_sig: None,
		hle_sig: None,
		out8_sig: None,
		in8_sig: None,
		out_n_sig: None,
		in_n_sig: None,
		mem_base,
		mem_size,
		tlb_r,
		tlb_w,
		code_watch,
		cs_limit: st.cs_limit as u64,
		cs_base: st.cs_base,
		ss_big: st.ss_big,
		flat_segs: st.flat_segs,
		unpaged_flat: st.unpaged_flat,
		rflags_dirty: plan.has_loop || plan.blocks.iter().any(|bb| bb.preds > 1 && bb.live_in != 0),
		probe_sig: None,
		cur_bb: 0,
		idx: 0,
		ins: Instruction::default(),
		ip: 0,
		next: 0,
		asz: 32,
		ea: None,
		lin: None,
		lin_vec: GP,
		lin_tag: None,
		tlb_cache_r: Vec::new(),
		tlb_cache_w: Vec::new(),
		simd_checked: 0,
		fpu_ensured: false,
		fs_base: None,
		gs_base: None,
		seg_cache: [None; 6],
		slots,
		cl_blocks,
		bb_entry_flags,
		bb_entry_tlb,
		exits: Vec::new(),
	};
	for bi in 0..plan.blocks.len() {
		t.cur_bb = bi;
		t.exits.clear();
		t.simd_checked = 0;
		t.fpu_ensured = false;
		// Reuse the dominating single predecessor's TLB and segment caches on forward edges
		// (preds == 1 && dst > cur_bb), so internal if/else branches skip redundant tlb_probe.
		if let Some(saved) = t.bb_entry_tlb[bi].take() {
			t.tlb_cache_r = saved.tlb_r;
			t.tlb_cache_w = saved.tlb_w;
			t.seg_cache = saved.seg_cache;
			t.fs_base = saved.fs_base;
			t.gs_base = saved.gs_base;
		} else {
			t.fs_base = None;
			t.gs_base = None;
			t.seg_cache = [None; 6];
			t.clear_tlb_cache();
		}
		t.flags = t.bb_entry_flags[bi].unwrap_or(Flags::Dynamic);
		let blk = t.cl_blocks[bi];
		t.b.switch_to_block(blk);
		let bb = &plan.blocks[bi];
		let n = bb.insns.len() as i64;
		let bv = t.b.use_var(budget);
		let bv = t.b.ins().iadd_imm_s(bv, -n);
		t.b.def_var(budget, bv);
		let mut ended = false;
		for (i, insn) in bb.insns.iter().enumerate() {
			t.idx = i;
			t.ins = insn.ins;
			t.ip = insn.ip;
			t.next = insn.next;
			t.asz = insn.asz;
			t.ea = None;
			t.lin = None;
			t.lin_vec = GP;
			t.lin_tag = None;
			if let Some(v) = insn.fault {
				t.fault_now(v);
				ended = true;
				break;
			}
			if let Some(id) = insn.hle_id {
				if matches!(id, CB_GUEST_HLE | CB_RUST_REPLACE) && t.mode == 32 {
					t.emit_pm_hle_step(id);
					ended = true;
					break;
				}
				t.hle_op(id);
				continue;
			}
			// Code segments are not writable in protected mode (non-V86); real and V86 mode
			// segments have no type, so DOS stores through CS: must succeed there. Check before
			// any memory access or straddle probe to match vibe-cpu's #GP priority over #PF.
			if !t.is64() && t.ins.memory_segment() == Register::CS && t.ins.op_count() > 0 && writes_memory(&t.ins) {
				let cr0 = t.b.ins().load(types::I64, mf(), t.st, OFF_CR0);
				let pe = t.b.ins().band_imm_s(cr0, CR0_PE as i64);
				let is_real = t.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
				let rf = t.b.use_var(t.rflags);
				let vm = t.b.ins().band_imm_s(rf, FLAG_VM as i64);
				let is_v86 = t.b.ins().icmp_imm_s(IntCC::NotEqual, vm, 0);
				let writable = t.b.ins().bor(is_real, is_v86);
				t.check(writable, GP);
			}
			if let Some(p) = insn.probe {
				t.emit_probe(p);
			}
			if t.insn() {
				ended = true;
				break;
			}
		}
		if !ended {
			let next = bb.insns.last().unwrap().next;
			if t.opts.machine
				&& bb.insns.len() >= 2
				&& bb.insns[bb.insns.len() - 2].ins.mnemonic() == Mnemonic::Sti
			{
				// Deliver pending IRQs right after the folded 1-instruction STI shadow.
				let irq_p = t.b.ins().uload32(mf(), t.st, OFF_IRQ_PENDING);
				let irq_on = t.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
				let irq_bb = t.b.create_block();
				let cont_bb = t.b.create_block();
				t.b.set_cold_block(irq_bb);
				t.b.ins().brif(irq_on, irq_bb, &[], cont_bb, &[]);
				let saved = t.flags;
				t.b.switch_to_block(irq_bb);
				let nv_irq = t.b.ins().iconst(types::I64, next as i64);
				t.store_state(nv_irq);
				let two = t.b.ins().iconst(types::I32, 2);
				t.b.ins().return_(&[two]);
				t.flags = saved;
				t.b.switch_to_block(cont_bb);
			}
			if t.opts.loops
				&& let Some(dst) = plan.find_bb(next)
			{
				t.internal_edge(dst);
			} else {
				let nv = t.b.ins().iconst(types::I64, next as i64);
				t.exit_to(nv, Some(next));
			}
		}
	}
	b.seal_all_blocks();
	b.finalize(frontend);
}

impl Tr<'_, '_> {
	/// An address patched in when the block is installed (see [`Reloc`]): compiled code
	/// holds no process addresses, so it can be compiled on a worker and cached on disk.
	fn sym(&mut self, ns: u32, index: u32) -> Value {
		let r = self.b.func.declare_imported_user_function(UserExternalName { namespace: ns, index });
		let gv = self.b.create_global_value(GlobalValueData::Symbol { name: ExternalName::user(r), offset: Imm64::new(0), colocated: false, tls: false });
		self.b.ins().symbol_value(types::I64, gv)
	}

	fn c(&mut self, v: u64) -> Value {
		self.b.ins().iconst(types::I64, v as i64)
	}

	fn is64(&self) -> bool {
		self.mode == 64
	}

	// ---- registers ----

	#[inline]
	fn is_u32_clean(&self, v: Value) -> bool {
		if self.b.func.dfg.value_type(v) != types::I64 {
			return false;
		}
		let cranelift_codegen::ir::ValueDef::Result(inst, 0) = self.b.func.dfg.value_def(v) else {
			return false;
		};
		let data = &self.b.func.dfg.insts[inst];
		match data.opcode() {
			cranelift_codegen::ir::Opcode::Uextend => {
				let arg = self.b.func.dfg.inst_args(inst)[0];
				self.b.func.dfg.value_type(arg).bits() <= 32
			}
			cranelift_codegen::ir::Opcode::Iconst => matches!(
				data,
				cranelift_codegen::ir::InstructionData::UnaryImm { imm, .. }
					if (imm.bits() as u64) <= u32::MAX as u64
			),
			_ => false,
		}
	}

	#[inline]
	fn mask_w(&mut self, v: Value, bits: u32) -> Value {
		match bits {
			64.. => v,
			// Skip ireduce+uextend when the SSA value is already zero-extended from <=32 bits;
			// otherwise emit ireduce+uextend (mov r32, r32) instead of a constant-pool band.
			32 => {
				if self.is_u32_clean(v) {
					return v;
				}
				let lo = self.b.ins().ireduce(types::I32, v);
				self.b.ins().uextend(types::I64, lo)
			}
			_ => self.b.ins().band_imm_s(v, mask(bits) as i64),
		}
	}

	fn gget(&mut self, i: usize, bits: u32) -> Value {
		let v = self.b.use_var(self.regs[i]);
		self.mask_w(v, bits)
	}

	fn gset(&mut self, i: usize, bits: u32, v: Value) {
		let nv = match bits {
			8 | 16 => {
				let old = self.b.use_var(self.regs[i]);
				let hi = self.b.ins().band_imm_s(old, !mask(bits) as i64);
				let lo = self.b.ins().band_imm_s(v, mask(bits) as i64);
				self.b.ins().bor(hi, lo)
			}
			32 => self.mask_w(v, 32),
			_ => v,
		};
		self.b.def_var(self.regs[i], nv);
		if !matches!(i, RSP | RBP | RSI | RDI | RBX | 12 | 13 | 14 | 15) {
			self.invalidate_tlb_reg(i);
		}
	}

	fn reg_get(&mut self, r: Register) -> Value {
		let (i, hi) = reg_loc(r);
		if hi {
			let v = self.b.use_var(self.regs[i]);
			let s = self.b.ins().ushr_imm_s(v, 8);
			return self.b.ins().band_imm_s(s, 0xFF);
		}
		self.gget(i, r.size() as u32 * 8)
	}

	fn reg_set(&mut self, r: Register, v: Value) {
		let (i, hi) = reg_loc(r);
		if hi {
			let old = self.b.use_var(self.regs[i]);
			let keep = self.b.ins().band_imm_s(old, !0xFF00i64);
			let lo = self.b.ins().band_imm_s(v, 0xFF);
			let sh = self.b.ins().ishl_imm_s(lo, 8);
			let nv = self.b.ins().bor(keep, sh);
			self.b.def_var(self.regs[i], nv);
			if !matches!(i, RSP | RBP | RSI | RDI | RBX | 12 | 13 | 14 | 15) {
				self.invalidate_tlb_reg(i);
			}
			return;
		}
		self.gset(i, r.size() as u32 * 8, v);
	}

	// ---- exits ----

	/// Stores the guest state (as of the current point) with `rip`.
	fn store_state(&mut self, rip: Value) {
		self.store_state_mode(rip, true);
	}

	/// Stores the guest state with `rip`. When `store_tail` is false, the 4 tail-passed GPRs
	/// and `budget` are deferred to the cold non-chaining exit block. When `store_tail` is true,
	/// all 4 tail-passed GPRs are flushed unconditionally because a predecessor block may have
	/// modified them in registers before tail-calling into this block.
	fn store_state_mode(&mut self, rip: Value, store_tail: bool) {
		for i in 0..16 {
			let is_tail = crate::TAIL_GPR_MASK & (1 << i) != 0;
			let must_store = if is_tail { store_tail } else { self.plan.written & (1 << i) != 0 };
			if must_store {
				let v = self.b.use_var(self.regs[i]);
				self.b.ins().store(mf(), v, self.st, off_gpr(i));
			}
		}
		if store_tail {
			self.b.ins().store(mf(), rip, self.st, OFF_RIP);
		}
		if self.rflags_dirty {
			let rf = self.b.use_var(self.rflags);
			self.b.ins().store(mf(), rf, self.st, OFF_RFLAGS);
		}
		match self.flags {
			Flags::Known => {
				let z = self.b.ins().iconst(types::I32, 0);
				self.b.ins().store(mf(), z, self.st, OFF_LOP);
			}
			Flags::Pending(p) => {
				let op_w = self.c((p.op as u64) | ((p.w as u64) << 32));
				self.b.ins().store(mf(), op_w, self.st, OFF_LOP);
				if p.op != lazy_op::LOGIC {
					self.b.ins().store(mf(), p.a, self.st, OFF_LA);
					self.b.ins().store(mf(), p.b, self.st, OFF_LB);
				}
				self.b.ins().store(mf(), p.res, self.st, OFF_LRES);
				if !matches!(p.op, lazy_op::LOGIC | lazy_op::ADD | lazy_op::SUB) {
					self.b.ins().store(mf(), p.aux, self.st, OFF_LAUX);
				}
			}
			Flags::Dynamic => {
				if self.plan.needs_lazy_vars {
					self.store_lazy_vars();
				}
			}
		}
		if store_tail {
			let bv = self.b.use_var(self.budget);
			self.b.ins().store(mf(), bv, self.st, OFF_BUDGET);
		}
	}

	/// Stores `rip`, all 4 deferred tail-passed GPRs, and `budget` before returning to the
	/// dispatcher. Flushes all 4 unconditionally because a predecessor block may have modified them
	/// in registers before chaining into this block.
	fn store_tail_only(&mut self, rip: Value) {
		self.b.ins().store(mf(), rip, self.st, OFF_RIP);
		for &i in &crate::TAIL_GPRS {
			let v = self.b.use_var(self.regs[i]);
			self.b.ins().store(mf(), v, self.st, off_gpr(i));
		}
		let bv = self.b.use_var(self.budget);
		self.b.ins().store(mf(), bv, self.st, OFF_BUDGET);
	}

	/// Builds the 6-register `CallConv::Tail` argument list for chaining to the next block.
	fn tail_args(&mut self) -> [Value; 6] {
		[
			self.st,
			self.b.use_var(self.budget),
			self.b.use_var(self.regs[crate::TAIL_GPRS[0]]),
			self.b.use_var(self.regs[crate::TAIL_GPRS[1]]),
			self.b.use_var(self.regs[crate::TAIL_GPRS[2]]),
			self.b.use_var(self.regs[crate::TAIL_GPRS[3]]),
		]
	}

	fn store_lazy_vars(&mut self) {
		let lop = self.b.use_var(self.lazy[0]);
		let lw = self.b.use_var(self.lazy[1]);
		let lw_hi = self.b.ins().ishl_imm_s(lw, 32);
		let op_w = self.b.ins().bor(lop, lw_hi);
		self.b.ins().store(mf(), op_w, self.st, OFF_LOP);
		for (i, off) in [OFF_LA, OFF_LB, OFF_LRES, OFF_LAUX].into_iter().enumerate() {
			let v = self.b.use_var(self.lazy[2 + i]);
			self.b.ins().store(mf(), v, self.st, off);
		}
	}

	/// Leaves the block for the current instruction with exception `vector`, unconditionally.
	fn fault_now(&mut self, vector: u8) {
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let ip = self.c(self.ip);
		self.store_state(ip);
		let v = self.b.ins().iconst(types::I32, vector as i64);
		self.b.ins().store(mf(), v, self.st, OFF_FAULT);
		let one = self.b.ins().iconst(types::I32, 1);
		self.b.ins().return_(&[one]);
	}

	/// Side exit with `vector` unless `ok` (an icmp result) holds.
	fn check(&mut self, ok: Value, vector: u8) {
		// one exit block per instruction, vector and flag form: every check of an instruction
		// leaves with the same state (nothing is committed before its last check)
		let fk = self.flags_key();
		let cached = self.exits.iter().find(|e| e.0 == self.idx && e.1 == vector && e.2 == fk).map(|e| e.3);
		let cont = self.b.create_block();
		if let Some(exit) = cached {
			self.b.ins().brif(ok, cont, &[], exit, &[]);
			self.b.switch_to_block(cont);
			return;
		}
		let exit = self.b.create_block();
		self.b.set_cold_block(exit);
		self.b.ins().brif(ok, cont, &[], exit, &[]);
		self.b.switch_to_block(exit);
		let saved = self.flags;
		self.fault_now(vector);
		self.flags = saved;
		self.exits.push((self.idx, vector, fk, exit));
		self.b.switch_to_block(cont);
	}

	fn flags_key(&self) -> (u8, [u32; 4]) {
		match self.flags {
			Flags::Dynamic => (0, [0; 4]),
			Flags::Known => (1, [0; 4]),
			Flags::Pending(p) => (2 + p.op as u8 * 8 + (p.w / 8) as u8, [p.a.as_u32(), p.b.as_u32(), p.res.as_u32(), p.aux.as_u32()]),
		}
	}

	/// Probes the 2-way set-associative `jmp_cache` in machine mode for cross-page and indirect exits.
	fn emit_jmp_cache_exit(&mut self, target: Value, static_target: Option<u64>) {
		self.emit_jmp_cache_exit_with_cs(target, static_target, false);
	}

	/// Same as `emit_jmp_cache_exit`, folding the block Key's CS base/limit into the hash
	/// and tag compare when `cs_unchanged` is true (no CS reload in the terminating instruction).
	fn emit_jmp_cache_exit_with_cs(&mut self, target: Value, static_target: Option<u64>, cs_unchanged: bool) {
		self.emit_jmp_cache_exit_full(target, static_target, cs_unchanged, None);
	}

	fn emit_jmp_cache_exit_full(&mut self, target: Value, static_target: Option<u64>, cs_unchanged: bool, ss_bit_override: Option<Value>) {
		const ENTRY_SZ: i64 = std::mem::size_of::<JmpEntry>() as i64;
		const SET_SZ: i64 = ENTRY_SZ * 2;
		const _: () = assert!(SET_SZ == 64);
		let zero = self.b.ins().iconst(types::I32, 0);
		let is64 = self.is64();
		let base = self.b.ins().load(types::I64, MemFlagsData::trusted(), self.st, OFF_JMP_CACHE);
		let (cs_base, set_ptr) = if is64 {
			// In 64-bit long mode CS.base is architecturally always 0.
			let set_ptr = if let Some(t) = static_target {
				let folded = (t ^ (t >> JMP_CACHE_BITS)) & JMP_CACHE_MASK as u64;
				self.b.ins().iadd_imm_s(base, (folded as i64) * SET_SZ)
			} else {
				let shifted = self.b.ins().ushr_imm_s(target, JMP_CACHE_BITS as i64);
				let h = self.b.ins().bxor(target, shifted);
				let set = self.b.ins().band_imm_s(h, JMP_CACHE_MASK as i64);
				let off = self.b.ins().ishl_imm_s(set, 6);
				self.b.ins().iadd(base, off)
			};
			(None, set_ptr)
		} else if cs_unchanged {
			let cs_key = (self.cs_base & 0xFFFF_FFFF) | ((self.cs_limit & 0xFFFF_FFFF) << 32);
			let cs_hash = cs_key & JMP_CACHE_MASK as u64;
			let cs_base = self.c(cs_key);
			let set_ptr = if let Some(t) = static_target {
				let folded = (t ^ (t >> JMP_CACHE_BITS) ^ cs_hash) & JMP_CACHE_MASK as u64;
				self.b.ins().iadd_imm_s(base, (folded as i64) * SET_SZ)
			} else {
				let shifted = self.b.ins().ushr_imm_s(target, JMP_CACHE_BITS as i64);
				let h0 = self.b.ins().bxor(target, shifted);
				let h = if cs_hash != 0 { self.b.ins().bxor_imm_s(h0, cs_hash as i64) } else { h0 };
				let set = self.b.ins().band_imm_s(h, JMP_CACHE_MASK as i64);
				let off = self.b.ins().ishl_imm_s(set, 6);
				self.b.ins().iadd(base, off)
			};
			(Some(cs_base), set_ptr)
		} else {
			let raw_base = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(CS));
			let base32 = self.b.ins().band_imm_s(raw_base, 0xFFFF_FFFF);
			let lim64 = self.b.ins().uload32(mf(), self.st, off_seg_limit(CS));
			let lim_hi = self.b.ins().ishl_imm_s(lim64, 32);
			let cs_base = self.b.ins().bor(base32, lim_hi);
			let h = if let Some(t) = static_target {
				let folded = t ^ (t >> JMP_CACHE_BITS);
				self.b.ins().bxor_imm_s(cs_base, folded as i64)
			} else {
				let shifted = self.b.ins().ushr_imm_s(target, JMP_CACHE_BITS as i64);
				let h0 = self.b.ins().bxor(target, shifted);
				self.b.ins().bxor(h0, cs_base)
			};
			let set = self.b.ins().band_imm_s(h, JMP_CACHE_MASK as i64);
			let off = self.b.ins().ishl_imm_s(set, 6);
			(Some(cs_base), self.b.ins().iadd(base, off))
		};
		let sgen = self.b.ins().load(types::I32, MemFlagsData::trusted(), self.st, OFF_JMP_GEN);
		let bv = self.b.use_var(self.budget);

		let chain0 = self.b.create_block();
		let try1 = self.b.create_block();
		let chain1 = self.b.create_block();
		let miss = self.b.create_block();
		self.b.set_cold_block(miss);

		// XORing elen with expected ss_big bit 31 keeps real length on match and yields >= 2^31 (> budget) on mismatch.
		let ss_bit_val = if is64 {
			None
		} else if let Some(ov) = ss_bit_override {
			Some(ov)
		} else if self.ss_big {
			Some(self.c(0x8000_0000u64))
		} else {
			None
		};

		// Way 0 (+0)
		let erip0 = self.b.ins().load(types::I64, MemFlagsData::trusted(), set_ptr, OFF_JMP_RIP);
		let egen0 = self.b.ins().load(types::I32, MemFlagsData::trusted(), set_ptr, OFF_JMP_ENTRY_GEN);
		let elen0 = self.b.ins().uload32(MemFlagsData::trusted(), set_ptr, OFF_JMP_LEN);
		let cmp_len0 = if let Some(sb) = ss_bit_val { self.b.ins().bxor(elen0, sb) } else { elen0 };
		let rip_ok0 = self.b.ins().icmp(IntCC::Equal, erip0, target);
		let gen_ok0 = self.b.ins().icmp(IntCC::Equal, egen0, sgen);
		let bud_ok0 = self.b.ins().icmp(IntCC::SignedGreaterThanOrEqual, bv, cmp_len0);
		let mut go0 = self.b.ins().band(rip_ok0, gen_ok0);
		if let Some(cb) = cs_base {
			let ecs0 = self.b.ins().load(types::I64, MemFlagsData::trusted(), set_ptr, OFF_JMP_CS_BASE);
			let cs_ok0 = self.b.ins().icmp(IntCC::Equal, ecs0, cb);
			go0 = self.b.ins().band(go0, cs_ok0);
		}
		let go0 = self.b.ins().band(go0, bud_ok0);
		self.b.ins().brif(go0, chain0, &[], try1, &[]);

		self.b.switch_to_block(chain0);
		let ef0 = self.b.ins().load(types::I64, MemFlagsData::trusted(), set_ptr, OFF_JMP_F);
		let args0 = self.tail_args();
		self.b.ins().return_call_indirect(self.tail_sig, ef0, &args0);

		// Way 1 (+ENTRY_SZ)
		self.b.switch_to_block(try1);
		let erip1 = self.b.ins().load(types::I64, MemFlagsData::trusted(), set_ptr, ENTRY_SZ as i32 + OFF_JMP_RIP);
		let egen1 = self.b.ins().load(types::I32, MemFlagsData::trusted(), set_ptr, ENTRY_SZ as i32 + OFF_JMP_ENTRY_GEN);
		let elen1 = self.b.ins().uload32(MemFlagsData::trusted(), set_ptr, ENTRY_SZ as i32 + OFF_JMP_LEN);
		let cmp_len1 = if let Some(sb) = ss_bit_val { self.b.ins().bxor(elen1, sb) } else { elen1 };
		let rip_ok1 = self.b.ins().icmp(IntCC::Equal, erip1, target);
		let gen_ok1 = self.b.ins().icmp(IntCC::Equal, egen1, sgen);
		let bud_ok1 = self.b.ins().icmp(IntCC::SignedGreaterThanOrEqual, bv, cmp_len1);
		let mut go1 = self.b.ins().band(rip_ok1, gen_ok1);
		if let Some(cb) = cs_base {
			let ecs1 = self.b.ins().load(types::I64, MemFlagsData::trusted(), set_ptr, ENTRY_SZ as i32 + OFF_JMP_CS_BASE);
			let cs_ok1 = self.b.ins().icmp(IntCC::Equal, ecs1, cb);
			go1 = self.b.ins().band(go1, cs_ok1);
		}
		let go1 = self.b.ins().band(go1, bud_ok1);
		self.b.ins().brif(go1, chain1, &[], miss, &[]);

		self.b.switch_to_block(chain1);
		let ef1 = self.b.ins().load(types::I64, MemFlagsData::trusted(), set_ptr, ENTRY_SZ as i32 + OFF_JMP_F);
		let args1 = self.tail_args();
		self.b.ins().return_call_indirect(self.tail_sig, ef1, &args1);

		self.b.switch_to_block(miss);
		self.store_tail_only(target);
		self.b.ins().return_(&[zero]);
	}

	/// Ends the block with the guest at `target`; a static target is linked through a slot.
	fn exit_to(&mut self, target: Value, static_target: Option<u64>) {
		if !self.opts.link {
			let zero = self.b.ins().iconst(types::I32, 0);
			self.store_state(target);
			self.b.ins().return_(&[zero]);
			return;
		}
		self.store_state_mode(target, false);
		self.exit_to_stored(target, static_target);
	}

	/// Emits only the slot or `jmp_cache` transfer after `store_state_mode(_, false)` already ran.
	fn exit_to_stored(&mut self, target: Value, static_target: Option<u64>) {
		let zero = self.b.ins().iconst(types::I32, 0);
		let same_page = static_target.is_some_and(|t| self.lin_page(t) == self.lin_page(self.plan.start));
		let linkable = match static_target {
			// machine mode links only inside the page: its blocks all share one translation
			Some(_) => !self.opts.machine || same_page,
			// and has no per-site inline cache, which would outlive a page table change
			None => !self.opts.machine,
		};
		if !linkable {
			if self.opts.machine {
				self.emit_jmp_cache_exit_with_cs(target, static_target, true);
			} else {
				self.store_tail_only(target);
				self.b.ins().return_(&[zero]);
			}
			return;
		}
		let sa = self.sym(RELOC_SLOT, self.slots.len() as u32);
		self.slots.push(static_target);
		let f = self.b.ins().load(types::I64, MemFlagsData::trusted(), sa, 0);
		let bv = self.b.use_var(self.budget);
		let need = self.b.ins().load(types::I64, MemFlagsData::trusted(), sa, OFF_SLOT_LEN);
		// Unlinked slots have len == u64::MAX, and bv >= 0 at exit, so unsigned >= catches both.
		let mut go = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, bv, need);
		if static_target.is_none() {
			// inline cache: the cached target must match; a miss asks the dispatcher to
			// refill this slot
			let crip = self.b.ins().load(types::I64, MemFlagsData::trusted(), sa, OFF_SLOT_RIP);
			let hit = self.b.ins().icmp(IntCC::Equal, crip, target);
			go = self.b.ins().band(go, hit);
			let chain = self.b.create_block();
			let miss = self.b.create_block();
			self.b.set_cold_block(miss);
			self.b.ins().brif(go, chain, &[], miss, &[]);
			self.b.switch_to_block(chain);
			let args = self.tail_args();
			self.b.ins().return_call_indirect(self.tail_sig, f, &args);
			self.b.switch_to_block(miss);
			self.store_tail_only(target);
			self.b.ins().store(MemFlagsData::trusted(), sa, self.st, OFF_IC_SLOT);
			self.b.ins().return_(&[zero]);
			return;
		}
		let chain = self.b.create_block();
		let ret = self.b.create_block();
		self.b.set_cold_block(ret);
		self.b.ins().brif(go, chain, &[], ret, &[]);
		self.b.switch_to_block(chain);
		let args = self.tail_args();
		self.b.ins().return_call_indirect(self.tail_sig, f, &args);
		self.b.switch_to_block(ret);
		self.store_tail_only(target);
		self.b.ins().return_(&[zero]);
	}

	fn lin_page(&self, ip: u64) -> u64 {
		let a = self.cs_base.wrapping_add(ip);
		(if self.is64() { a } else { a & 0xFFFF_FFFF }) >> 12
	}

	fn emit_probe(&mut self, lin: u64) {
		let f = self.b.ins().load(types::I64, mf(), self.st, OFF_PROBE);
		let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
		let l = self.c(lin);
		let probe_sig = lazy_sig(&mut self.probe_sig, self.b, make_probe_sig);
		self.b.ins().call_indirect(probe_sig, f, &[ctx, l]);
	}

	/// Pushes `(ret_rip, ret_slot)` onto the return address stack for CALL/RET direct chaining.
	fn push_ras(&mut self, ret: Value, size: u64) {
		if !self.opts.link || size * 8 != self.mode as u64 {
			return;
		}
		if self.opts.machine && self.lin_page(self.next) != self.lin_page(self.plan.start) {
			return;
		}
		let ret_sa = self.sym(RELOC_SLOT, self.slots.len() as u32);
		self.slots.push(Some(self.next));
		let top = self.b.ins().uload32(MemFlagsData::trusted(), self.st, OFF_RAS_TOP);
		let next_top = self.b.ins().iadd_imm_s(top, 1);
		let next_top = self.b.ins().band_imm_s(next_top, 15);
		let next_top32 = self.b.ins().ireduce(types::I32, next_top);
		self.b.ins().store(MemFlagsData::trusted(), next_top32, self.st, OFF_RAS_TOP);
		let off = self.b.ins().ishl_imm_s(next_top, 4); // sizeof(RasEntry) == 16
		let ras_base = self.b.ins().iadd_imm_s(self.st, OFF_RAS as i64);
		let ent_ptr = self.b.ins().iadd(ras_base, off);
		self.b.ins().store(MemFlagsData::trusted(), ret, ent_ptr, OFF_RAS_ENTRY_RIP);
		self.b.ins().store(MemFlagsData::trusted(), ret_sa, ent_ptr, OFF_RAS_ENTRY_SLOT);
	}

	/// Clears the return address stack so a CS switch inside Jit::run cannot alias RET slots.
	fn clear_ras(&mut self) {
		if !self.opts.link {
			return;
		}
		let z64 = self.c(0);
		let z32 = self.b.ins().iconst(types::I32, 0);
		self.b.ins().store(MemFlagsData::trusted(), z64, self.st, OFF_RAS + OFF_RAS_ENTRY_SLOT);
		self.b.ins().store(MemFlagsData::trusted(), z32, self.st, OFF_RAS_TOP);
	}

	/// Ends a RET block: checks the return address stack first (works in both flat and machine
	/// modes, including cross-page returns), falling back to the inline cache or dispatcher.
	fn exit_ret(&mut self, target: Value) {
		if !self.opts.link {
			self.exit_to(target, None);
			return;
		}
		self.store_state_mode(target, false);
		let zero = self.b.ins().iconst(types::I32, 0);
		let top = self.b.ins().uload32(MemFlagsData::trusted(), self.st, OFF_RAS_TOP);
		let off = self.b.ins().ishl_imm_s(top, 4); // sizeof(RasEntry) == 16
		let ras_base = self.b.ins().iadd_imm_s(self.st, OFF_RAS as i64);
		let ent_ptr = self.b.ins().iadd(ras_base, off);
		let pred_slot = self.b.ins().load(types::I64, MemFlagsData::trusted(), ent_ptr, OFF_RAS_ENTRY_SLOT);
		let pred_rip = self.b.ins().load(types::I64, MemFlagsData::trusted(), ent_ptr, OFF_RAS_ENTRY_RIP);
		let has_slot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pred_slot, 0);
		let rip_eq = self.b.ins().icmp(IntCC::Equal, pred_rip, target);
		let hit = self.b.ins().band(has_slot, rip_eq);
		let ras_hit = self.b.create_block();
		let ras_miss = self.b.create_block();
		self.b.set_cold_block(ras_miss);
		self.b.ins().brif(hit, ras_hit, &[], ras_miss, &[]);
		self.b.switch_to_block(ras_hit);
		// Pop the RAS entry so underflow cannot reuse it.
		let z64 = self.c(0);
		self.b.ins().store(MemFlagsData::trusted(), z64, ent_ptr, OFF_RAS_ENTRY_SLOT);
		let prev_top = self.b.ins().iadd_imm_s(top, -1);
		let prev_top = self.b.ins().band_imm_s(prev_top, 15);
		let prev_top32 = self.b.ins().ireduce(types::I32, prev_top);
		self.b.ins().store(MemFlagsData::trusted(), prev_top32, self.st, OFF_RAS_TOP);
		let f = self.b.ins().load(types::I64, MemFlagsData::trusted(), pred_slot, 0);
		let bv = self.b.use_var(self.budget);
		let need = self.b.ins().load(types::I64, MemFlagsData::trusted(), pred_slot, OFF_SLOT_LEN);
		let go = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, bv, need);
		let chain = self.b.create_block();
		let ret_disp = self.b.create_block();
		self.b.set_cold_block(ret_disp);
		self.b.ins().brif(go, chain, &[], ret_disp, &[]);
		self.b.switch_to_block(chain);
		let args = self.tail_args();
		self.b.ins().return_call_indirect(self.tail_sig, f, &args);
		self.b.switch_to_block(ret_disp);
		self.store_tail_only(target);
		self.b.ins().return_(&[zero]);

		self.b.switch_to_block(ras_miss);
		if self.opts.machine {
			self.emit_jmp_cache_exit_with_cs(target, None, true);
			return;
		}
		// Flat/non-machine fallback: inline cache on miss.
		let sa = self.sym(RELOC_SLOT, self.slots.len() as u32);
		self.slots.push(None);
		let bv = self.b.use_var(self.budget);
		let ic_f = self.b.ins().load(types::I64, MemFlagsData::trusted(), sa, 0);
		let ic_need = self.b.ins().load(types::I64, MemFlagsData::trusted(), sa, OFF_SLOT_LEN);
		let ic_has_budget = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, bv, ic_need);
		let ic_crip = self.b.ins().load(types::I64, MemFlagsData::trusted(), sa, OFF_SLOT_RIP);
		let ic_hit = self.b.ins().icmp(IntCC::Equal, ic_crip, target);
		let ic_go = self.b.ins().band(ic_has_budget, ic_hit);
		let ic_chain = self.b.create_block();
		let ic_miss = self.b.create_block();
		self.b.set_cold_block(ic_miss);
		self.b.ins().brif(ic_go, ic_chain, &[], ic_miss, &[]);
		self.b.switch_to_block(ic_chain);
		let ic_args = self.tail_args();
		self.b.ins().return_call_indirect(self.tail_sig, ic_f, &ic_args);
		self.b.switch_to_block(ic_miss);
		self.store_tail_only(target);
		self.b.ins().store(MemFlagsData::trusted(), sa, self.st, OFF_IC_SLOT);
		self.b.ins().return_(&[zero]);
	}

	/// Internal branch to another basic block in the same compiled region while budget lasts.
	fn internal_edge(&mut self, dst: usize) {
		let dst_bb = &self.plan.blocks[dst];
		let dst_blk = self.cl_blocks[dst];
		let dst_len = dst_bb.insns.len() as i64;
		let dst_start = dst_bb.start;
		let bv = self.b.use_var(self.budget);
		let more = self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, bv, dst_len);
		let out = self.b.create_block();
		self.b.set_cold_block(out);
		if dst_bb.preds == 1 {
			self.bb_entry_flags[dst] = Some(self.flags);
			if dst > self.cur_bb {
				self.bb_entry_tlb[dst] = Some(SavedTlbState {
					tlb_r: self.tlb_cache_r.clone(),
					tlb_w: self.tlb_cache_w.clone(),
					seg_cache: self.seg_cache,
					fs_base: self.fs_base,
					gs_base: self.gs_base,
				});
			}
			self.b.ins().brif(more, dst_blk, &[], out, &[]);
			self.b.switch_to_block(out);
			let s = self.c(dst_start);
			self.store_state(s);
			let zero = self.b.ins().iconst(types::I32, 0);
			self.b.ins().return_(&[zero]);
			return;
		}
		if dst_bb.live_in == 0 {
			// Destination unconditionally overwrites all arithmetic flags before any read or fault.
			self.b.ins().brif(more, dst_blk, &[], out, &[]);
			self.b.switch_to_block(out);
			let s = self.c(dst_start);
			self.store_state(s);
			let zero = self.b.ins().iconst(types::I32, 0);
			self.b.ins().return_(&[zero]);
			return;
		}
		// Join point with live flags: pack pending/known flags into lazy[0..6] on the taken edge.
		let saved_flags = self.flags;
		match self.flags {
			Flags::Pending(p) => {
				let op = self.c(p.op as u64);
				let w = self.c(p.w as u64);
				self.b.def_var(self.lazy[0], op);
				self.b.def_var(self.lazy[1], w);
				self.b.def_var(self.lazy[2], p.a);
				self.b.def_var(self.lazy[3], p.b);
				self.b.def_var(self.lazy[4], p.res);
				self.b.def_var(self.lazy[5], p.aux);
			}
			Flags::Known => {
				let z = self.c(0);
				self.b.def_var(self.lazy[0], z);
			}
			Flags::Dynamic => {}
		}
		self.flags = Flags::Dynamic;
		self.b.ins().brif(more, dst_blk, &[], out, &[]);
		self.b.switch_to_block(out);
		// Restore pre-join flag knowledge on the cold exit so store_state emits minimal stores.
		self.flags = saved_flags;
		let s = self.c(dst_start);
		self.store_state(s);
		let zero = self.b.ins().iconst(types::I32, 0);
		self.b.ins().return_(&[zero]);
	}

	/// Control transfer to a static target: internal edge, linked exit or fault.
	fn goto_static(&mut self, target: u64) {
		if !self.is64() && target > self.cs_limit {
			self.fault_now(GP);
			return;
		}
		if self.is64() && !canonical(target) {
			self.fault_now(GP);
			return;
		}
		if self.opts.loops
			&& let Some(dst) = self.plan.find_bb(target)
		{
			self.internal_edge(dst);
			return;
		}
		let t = self.c(target);
		self.exit_to(t, Some(target));
	}

	/// Checks a dynamic branch target (limit or canonical form) and exits to it.
	fn goto_dynamic(&mut self, target: Value) {
		self.check_target(target);
		self.exit_to(target, None);
	}

	fn check_target(&mut self, target: Value) {
		if self.is64() {
			let ok = self.canonical_ok(target);
			self.check(ok, GP);
		} else {
			let ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, target, self.cs_limit as i64);
			self.check(ok, GP);
		}
	}

	fn canonical_ok(&mut self, a: Value) -> Value {
		let top = self.b.ins().sshr_imm_s(a, 47);
		let t1 = self.b.ins().iadd_imm_s(top, 1);
		self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, t1, 1)
	}

	// ---- memory ----

	/// Effective address (segment offset) of the memory operand, wrapped to the address size.
	fn ea(&mut self, rsp_override: Option<Value>) -> Value {
		if let Some(v) = self.ea {
			return v;
		}
		let ins = self.ins;
		let base = ins.memory_base();
		let a = if base == Register::RIP || base == Register::EIP {
			self.c(ins.memory_displacement64())
		} else {
			let mut a = self.c(ins.memory_displacement64());
			if base != Register::None {
				let bv = match rsp_override {
					Some(v) if base.full_register() == Register::RSP => {
						self.mask_w(v, base.size() as u32 * 8)
					}
					_ => self.reg_get(base),
				};
				a = self.b.ins().iadd(a, bv);
			}
			let idx = ins.memory_index();
			if idx != Register::None {
				let iv = self.reg_get(idx);
				let s = ins.memory_index_scale();
				let iv = if s > 1 { self.b.ins().ishl_imm_s(iv, s.trailing_zeros() as i64) } else { iv };
				a = self.b.ins().iadd(a, iv);
			}
			a
		};
		let a = self.mask_w(a, self.asz);
		self.ea = Some(a);
		a
	}

	fn defer_canonical(&self) -> bool {
		self.is64() && self.opts.memory == MemoryModel::Callback && !self.unpaged_flat
	}

	fn defer_flat32_limit(&self) -> bool {
		self.mode == 32 && self.flat_segs && self.opts.memory == MemoryModel::Callback && !self.unpaged_flat
	}

	fn clear_tlb_cache(&mut self) {
		self.tlb_cache_r.clear();
		self.tlb_cache_w.clear();
		self.seg_cache = [None; 6];
	}

	fn invalidate_tlb_reg(&mut self, reg: usize) {
		let t = BaseTag::Reg(reg);
		self.tlb_cache_r.retain(|e| e.tag != t);
		self.tlb_cache_w.retain(|e| e.tag != t);
	}

	fn invalidate_tlb_seg(&mut self, seg: usize) {
		let t = BaseTag::Seg(seg);
		self.tlb_cache_r.retain(|e| e.tag != t);
		self.tlb_cache_w.retain(|e| e.tag != t);
		if seg < 6 {
			self.seg_cache[seg] = None;
		}
	}

	fn tlb_cache_lookup(&self, tag: BaseTag, is_write: bool) -> Option<TlbCacheEntry> {
		if is_write {
			self.tlb_cache_w.iter().rev().copied().find(|e| e.tag == tag)
		} else {
			self.tlb_cache_r
				.iter()
				.rev()
				.copied()
				.find(|e| e.tag == tag)
				.or_else(|| self.tlb_cache_w.iter().rev().copied().find(|e| e.tag == tag))
		}
	}

	fn invalid_tlb_page(&mut self) -> Value {
		// Keep bit 0 set so RipPage/last_lin checks (`page & 1 == 0`) stay valid in all modes.
		const INVALID_TLB_PAGE_32: u64 = 0x0000_0001_0000_0001;
		self.c(if self.is64() { 1 } else { INVALID_TLB_PAGE_32 })
	}

	fn tlb_cache_store(&mut self, entry: TlbCacheEntry, is_write: bool) {
		let cache = if is_write { &mut self.tlb_cache_w } else { &mut self.tlb_cache_r };
		if let Some(pos) = cache.iter().position(|e| e.tag == entry.tag) {
			cache.remove(pos);
		} else if cache.len() >= 8 {
			cache.remove(0);
		}
		cache.push(entry);
	}

	fn emit_tlb_cache_check(&mut self, cached: TlbCacheEntry, lin: Value, size: usize) -> Value {
		if (lin == cached.last_lin && size <= cached.last_size) || matches!(cached.tag, BaseTag::RipPage(_)) {
			let low = self.b.ins().band_imm_s(cached.page, 1);
			self.b.ins().icmp_imm_s(IntCC::Equal, low, 0)
		} else if size <= 1 {
			let lin_page = self.b.ins().band_imm_s(lin, !0xFFFi64);
			self.b.ins().icmp(IntCC::Equal, lin_page, cached.page)
		} else if size <= 4096 {
			// Unsigned range check covers both page match and crossing in one compare.
			// In 16/32-bit modes, lin is masked to 32 bits and INVALID_TLB_PAGE_32 (0x1_0000_0001)
			// is always > u32::MAX, so (lin - sentinel) cannot fall in 0..=(4096 - size).
			let delta = self.b.ins().isub(lin, cached.page);
			let checked = if self.is64() {
				let invalid = self.b.ins().ishl_imm_s(cached.page, 63);
				self.b.ins().bor(delta, invalid)
			} else {
				delta
			};
			self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, checked, (4096 - size) as i64)
		} else {
			let lin_page = self.b.ins().band_imm_s(lin, !0xFFFi64);
			let end = self.b.ins().iadd_imm_s(lin, (size - 1) as i64);
			let end_page = self.b.ins().band_imm_s(end, !0xFFFi64);
			let d0 = self.b.ins().bxor(lin_page, cached.page);
			let d1 = self.b.ins().bxor(end_page, cached.page);
			let d = self.b.ins().bor(d0, d1);
			self.b.ins().icmp_imm_s(IntCC::Equal, d, 0)
		}
	}

	fn check_canonical_slow(&mut self, lin: Value, size: usize) {
		if self.defer_flat32_limit() {
			if size > 1 {
				let ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, lin, (0xFFFF_FFFFu64 - (size - 1) as u64) as i64);
				self.check(ok, self.lin_vec);
			}
			return;
		}
		if !self.defer_canonical() {
			return;
		}
		let ok = if size <= 1 {
			self.canonical_ok(lin)
		} else {
			let ok1 = self.canonical_ok(lin);
			let end = self.b.ins().iadd_imm_s(lin, size as i64 - 1);
			let ok2 = self.canonical_ok(end);
			self.b.ins().band(ok1, ok2)
		};
		self.check(ok, self.lin_vec);
	}

	fn compute_lin_tag(&self, seg: usize, off: Value, size: u64) -> Option<BaseTag> {
		// Cache FS/GS pages across 32-bit KPCR/TEB accesses too; segment loads call invalidate_tlb_seg.
		if seg == FS || seg == GS {
			return Some(BaseTag::Seg(seg));
		}
		if seg == SS && self.ea != Some(off) {
			return Some(BaseTag::Reg(RSP));
		}
		if self.ea == Some(off) {
			let base = self.ins.memory_base();
			if matches!(base, Register::RIP | Register::EIP) {
				let disp = if self.asz < 64 { self.ins.memory_displacement64() & mask(self.asz) } else { self.ins.memory_displacement64() };
				let p0 = disp & !0xFFF;
				let p1 = disp.wrapping_add(size.saturating_sub(1)) & !0xFFF;
				if p0 == p1 {
					return Some(BaseTag::RipPage(p0));
				}
				return None;
			}
			// Flat absolute disp32/moffs32 operands (e.g. 0xFFDFF024 KPCR, 0x7FFE0000 KUSER_SHARED_DATA)
			// resolve to a fixed linear page for the whole block.
			if base == Register::None
				&& self.ins.memory_index() == Register::None
				&& (self.is64() || self.flat_segs)
				&& matches!(seg, ES | SS | DS)
			{
				let disp = if self.asz < 64 { self.ins.memory_displacement64() & mask(self.asz) } else { self.ins.memory_displacement64() };
				let p0 = disp & !0xFFF;
				let p1 = disp.wrapping_add(size.saturating_sub(1)) & !0xFFF;
				if p0 == p1 {
					return Some(BaseTag::RipPage(p0));
				}
				return None;
			}
			if base != Register::None {
				return Some(BaseTag::Reg(base.full_register().number()));
			}
		}
		None
	}

	/// Linear address of `size` bytes at `off` in `seg`, with limit or canonical checks.
	fn linear(&mut self, seg: usize, off: Value, size: u64) -> Value {
		let vector = if seg == SS { SSF } else { GP };
		if let Some((cs, co, csz, cv)) = self.lin
			&& cs == seg
			&& co == off
			&& csz == size
		{
			self.lin_vec = vector;
			self.lin_tag = self.compute_lin_tag(seg, off, size);
			return cv;
		}
		self.lin_vec = vector;
		self.lin_tag = self.compute_lin_tag(seg, off, size);
		if self.is64() {
			let a = if seg == FS || seg == GS {
				let cached = if seg == FS { self.fs_base } else { self.gs_base };
				let base = match cached {
					Some(v) => v,
					None => {
						let v = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(seg));
						if seg == FS {
							self.fs_base = Some(v);
						} else {
							self.gs_base = Some(v);
						}
						v
					}
				};
				self.b.ins().iadd(base, off)
			} else {
				if self.ea == Some(off) && matches!(self.ins.memory_base(), Register::RIP | Register::EIP) {
					let disp = if self.asz < 64 { self.ins.memory_displacement64() & mask(self.asz) } else { self.ins.memory_displacement64() };
					if canonical(disp) && canonical(disp.wrapping_add(size.saturating_sub(1))) {
						self.lin = Some((seg, off, size, off));
						return off;
					}
				}
				off
			};
			if self.defer_canonical() {
				// Paged Callback mode: every valid SW-TLB tag is a canonical 4 KiB page, so a
				// TLB or intra-block cache hit proves both `a` and `a + size - 1` are canonical.
				// Non-canonical addresses always miss and are caught in `check_canonical_slow`.
				self.lin = Some((seg, off, size, a));
				return a;
			}
			let ok = if size <= 1 {
				self.canonical_ok(a)
			} else {
				let ok1 = self.canonical_ok(a);
				let end = self.b.ins().iadd_imm_s(a, size as i64 - 1);
				let ok2 = self.canonical_ok(end);
				self.b.ins().band(ok1, ok2)
			};
			self.check(ok, vector);
			self.lin = Some((seg, off, size, a));
			return a;
		}
		if self.flat_segs && matches!(seg, ES | SS | DS) {
			if size > 1 && !self.defer_flat32_limit() {
				let ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, off, (0xFFFF_FFFFu64 - (size - 1)) as i64);
				self.check(ok, vector);
			}
			// In 32-bit paged Callback mode every valid SW-TLB tag is < 0x1_0000_0000, so
			// accesses wrapping past 0xFFFF_FFFF miss both tlb_cache and tlb_probe and trap
			// in check_canonical_slow() with the matching #GP/#SS vector.
			self.lin = Some((seg, off, size, off));
			return off;
		}
		let (min, limit, base) = if let Some(cached) = self.seg_cache.get(seg).copied().flatten() {
			cached
		} else {
			let min = self.b.ins().load(types::I64, mf(), self.st, off_seg_min(seg));
			let limit = self.b.ins().uload32(mf(), self.st, off_seg_limit(seg));
			let base = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(seg));
			if seg < 6 {
				self.seg_cache[seg] = Some((min, limit, base));
			}
			(min, limit, base)
		};
		let end = self.b.ins().iadd_imm_s(off, size as i64 - 1);
		let ok_lo = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, off, min);
		let ok_hi = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, end, limit);
		let ok = self.b.ins().band(ok_lo, ok_hi);
		self.check(ok, vector);
		let a = self.b.ins().iadd(base, off);
		let a = self.mask_w(a, 32);
		self.lin = Some((seg, off, size, a));
		a
	}

	/// Branches to `fast` iff `[lin, lin + size)` lies in plain unpaged RAM
	/// (`[0, 0xA0000)` or `[0x10_0000, mem_size)`), otherwise branches to `slow`.
	///
	/// Uses the wrapped hole-exclusion test `(lin - hole_lo) >= hole_len` paired with
	/// `lin + size <= mem_size` so Cranelift emits two macro-fused `cmp; jcc slow` pairs
	/// instead of three `setcc` flags combined with `and`/`or`.
	fn branch_unpaged_ram(
		&mut self,
		lin: Value,
		size: usize,
		fast: cranelift_codegen::ir::Block,
		slow: cranelift_codegen::ir::Block,
	) {
		debug_assert!(size > 0 && size <= 0xA0000);
		let hole_lo = 0xA0000u64 - size as u64 + 1;
		let hole_len = 0x10_0000u64 - hole_lo;
		let shifted = self.b.ins().iadd_imm_s(lin, hole_lo.wrapping_neg() as i64);
		let not_hole = self.b.ins().icmp_imm_s(IntCC::UnsignedGreaterThanOrEqual, shifted, hole_len as i64);
		let check_end = self.b.create_block();
		self.b.ins().brif(not_hole, check_end, &[], slow, &[]);
		self.b.switch_to_block(check_end);
		if self.is64() {
			let no_wrap = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, lin, (u64::MAX - size as u64) as i64);
			let check_msize = self.b.create_block();
			self.b.ins().brif(no_wrap, check_msize, &[], slow, &[]);
			self.b.switch_to_block(check_msize);
		}
		let end = self.b.ins().iadd_imm_s(lin, size as i64);
		let msize = self.mem_size.unwrap();
		let le_ram = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, end, msize);
		self.b.ins().brif(le_ram, fast, &[], slow, &[]);
	}

	/// Branches to `fast` if an unpaged write at `[lin, lin + size)` is in plain RAM and (in machine mode)
	/// does not touch a watched code page or cross a page boundary; otherwise branches to `slow`.
	fn branch_unpaged_write(&mut self, lin: Value, size: usize, fast: cranelift_codegen::ir::Block, slow: cranelift_codegen::ir::Block) {
		if !self.opts.machine || self.opts.fastmem {
			self.branch_unpaged_ram(lin, size, fast, slow);
			return;
		}
		let check_watch = self.b.create_block();
		self.branch_unpaged_ram(lin, size, check_watch, slow);
		self.b.switch_to_block(check_watch);
		let pg = self.b.ins().ushr_imm_s(lin, 12);
		let byte_idx = self.b.ins().ushr_imm_s(lin, 15);
		let cw = self.code_watch.unwrap();
		let ptr = self.b.ins().iadd(cw, byte_idx);
		let byte = self.b.ins().uload8(types::I64, mf(), ptr, 0);
		let bit = self.b.ins().band_imm_s(pg, 7);
		let shifted = self.b.ins().ushr(byte, bit);
		let masked = self.b.ins().band_imm_s(shifted, 1);
		let mut unwatched = self.b.ins().icmp_imm_s(IntCC::Equal, masked, 0);
		if size > 1 {
			let same_pg = if size <= 4096 {
				let page_off = self.b.ins().band_imm_s(lin, 0xFFF);
				self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, page_off, (4096 - size) as i64)
			} else {
				let last = self.b.ins().iadd_imm_s(lin, (size - 1) as i64);
				let end_pg = self.b.ins().ushr_imm_s(last, 12);
				self.b.ins().icmp(IntCC::Equal, pg, end_pg)
			};
			unwatched = self.b.ins().band(unwatched, same_pg);
		}
		self.b.ins().brif(unwatched, fast, &[], slow, &[]);
	}

	/// Inline software TLB probe for `MemoryModel::Callback`: returns `(addend, hit, end_page)`
	/// where `hit` is true iff the access stays within one 4 KiB page and matches the cached RAM
	/// page tag. Loading `addend` beside `tag` lets OoO issue both loads from the same 16-byte
	/// `TlbEntry` line in parallel and removes the `tlb_hit` branch dependency from the fast path.
	fn tlb_probe(&mut self, lin: Value, size: usize, is_write: bool) -> (Value, Value, Value) {
		let tlb = if is_write { self.tlb_w.unwrap() } else { self.tlb_r.unwrap() };
		let shifted = self.b.ins().ushr_imm_s(lin, 8);
		let off = self.b.ins().band_imm_s(shifted, (TLB_MASK << 4) as i64); // sizeof(TlbEntry) == 16
		let ent = self.b.ins().iadd(tlb, off);
		let tag = self.b.ins().load(types::I64, MemFlagsData::trusted(), ent, 0);
		let addend = self.b.ins().load(types::I64, MemFlagsData::trusted(), ent, 8);
		let end = if size <= 1 { lin } else { self.b.ins().iadd_imm_s(lin, (size - 1) as i64) };
		let end_page = self.b.ins().band_imm_s(end, !0xFFFi64);
		let hit = self.b.ins().icmp(IntCC::Equal, tag, end_page);
		(addend, hit, end_page)
	}

	fn mem_read(&mut self, lin: Value, size: usize) -> Value {
		let ty = int_ty(size);
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, size);
				let v = self.b.ins().load(ty, MemFlagsData::new().with_notrap(), p, 0);
				if size == 8 { v } else { self.b.ins().uextend(types::I64, v) }
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.branch_unpaged_ram(lin, size, fast, slow);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				let fv = self.b.ins().load(ty, MemFlagsData::new().with_notrap(), hp, 0);
				let fv = if size == 8 { fv } else { self.b.ins().uextend(types::I64, fv) };
				self.b.ins().jump(done, &[BlockArg::Value(fv)]);

				self.b.switch_to_block(slow);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, size as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let sv = self.b.ins().load(ty, mf(), self.st, OFF_SCRATCH);
				let sv = if size == 8 { sv } else { self.b.ins().uextend(types::I64, sv) };
				self.b.ins().jump(done, &[BlockArg::Value(sv)]);

				self.b.switch_to_block(done);
				self.b.block_params(done)[0]
			}
			MemoryModel::Callback => {
				let tag = self.lin_tag;
				let cached = tag.and_then(|t| self.tlb_cache_lookup(t, false));
				let done = self.b.create_block();
				self.b.append_block_param(done, types::I64);
				if tag.is_some() {
					self.b.append_block_param(done, types::I64);
					self.b.append_block_param(done, types::I64);
				}
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				self.b.set_cold_block(slow);
				if let Some(c) = cached {
					self.b.append_block_param(fast, types::I64);
					self.b.append_block_param(fast, types::I64);
					let cache_hit = self.emit_tlb_cache_check(c, lin, size);
					let miss_c = self.b.create_block();
					self.b.set_cold_block(miss_c);
					self.b.ins().brif(
						cache_hit,
						fast,
						&[BlockArg::Value(c.page), BlockArg::Value(c.addend)],
						miss_c,
						&[],
					);

					self.b.switch_to_block(miss_c);
					let (addend, hit, end_page) = self.tlb_probe(lin, size, false);
					self.b.ins().brif(hit, fast, &[BlockArg::Value(end_page), BlockArg::Value(addend)], slow, &[]);

					self.b.switch_to_block(fast);
					let fp = self.b.block_params(fast);
					let (page, addend) = (fp[0], fp[1]);
					let hp = self.b.ins().iadd(lin, addend);
					let fv = self.b.ins().load(ty, MemFlagsData::new().with_notrap(), hp, 0);
					let fv = if size == 8 { fv } else { self.b.ins().uextend(types::I64, fv) };
					self.b.ins().jump(done, &[BlockArg::Value(fv), BlockArg::Value(page), BlockArg::Value(addend)]);
				} else {
					let (addend, hit, end_page) = self.tlb_probe(lin, size, false);
					self.b.ins().brif(hit, fast, &[], slow, &[]);

					self.b.switch_to_block(fast);
					let hp = self.b.ins().iadd(lin, addend);
					let fv = self.b.ins().load(ty, MemFlagsData::new().with_notrap(), hp, 0);
					let fv = if size == 8 { fv } else { self.b.ins().uextend(types::I64, fv) };
					if tag.is_some() {
						self.b.ins().jump(done, &[BlockArg::Value(fv), BlockArg::Value(end_page), BlockArg::Value(addend)]);
					} else {
						self.b.ins().jump(done, &[BlockArg::Value(fv)]);
					}
				}

				self.b.switch_to_block(slow);
				self.check_canonical_slow(lin, size);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, size as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let sv = self.b.ins().load(ty, mf(), self.st, OFF_SCRATCH);
				let sv = if size == 8 { sv } else { self.b.ins().uextend(types::I64, sv) };
				if tag.is_some() {
					let (sp, sa) = match cached {
						Some(c) => (c.page, c.addend),
						None => (self.invalid_tlb_page(), self.c(0)),
					};
					self.b.ins().jump(done, &[BlockArg::Value(sv), BlockArg::Value(sp), BlockArg::Value(sa)]);
				} else {
					self.b.ins().jump(done, &[BlockArg::Value(sv)]);
				}

				self.b.switch_to_block(done);
				let params = self.b.block_params(done);
				let res = params[0];
				if let Some(t) = tag {
					let new_page = params[1];
					let new_addend = params[2];
					self.tlb_cache_store(TlbCacheEntry { tag: t, page: new_page, addend: new_addend, last_lin: lin, last_size: size }, false);
				}
				res
			}
		}
	}

	/// Reads `n_qwords * 8` bytes at linear address `lin`.
	fn mem_read_qwords(&mut self, lin: Value, n_qwords: usize) -> Vec<Value> {
		let total = n_qwords * 8;
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, total);
				(0..n_qwords)
					.map(|k| self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), p, (k * 8) as i32))
					.collect()
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				for _ in 0..n_qwords {
					self.b.append_block_param(done, types::I64);
				}
				self.branch_unpaged_ram(lin, total, fast, slow);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				let fvals: Vec<BlockArg> = (0..n_qwords)
					.map(|k| BlockArg::Value(self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, (k * 8) as i32)))
					.collect();
				self.b.ins().jump(done, &fvals);

				self.b.switch_to_block(slow);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, total as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let svals: Vec<BlockArg> = (0..n_qwords)
					.map(|k| BlockArg::Value(self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH + (k * 8) as i32)))
					.collect();
				self.b.ins().jump(done, &svals);

				self.b.switch_to_block(done);
				self.b.block_params(done).to_vec()
			}
			MemoryModel::Callback => {
				let tag = self.lin_tag;
				let cached = tag.and_then(|t| self.tlb_cache_lookup(t, false));
				let done = self.b.create_block();
				for _ in 0..n_qwords {
					self.b.append_block_param(done, types::I64);
				}
				if tag.is_some() {
					self.b.append_block_param(done, types::I64);
					self.b.append_block_param(done, types::I64);
				}
				if let Some(c) = cached {
					let cache_hit = self.emit_tlb_cache_check(c, lin, total);
					let fast_c = self.b.create_block();
					let miss_c = self.b.create_block();
					self.b.set_cold_block(miss_c);
					self.b.ins().brif(cache_hit, fast_c, &[], miss_c, &[]);

					self.b.switch_to_block(fast_c);
					let hp = self.b.ins().iadd(lin, c.addend);
					let mut fvals: Vec<BlockArg> = (0..n_qwords)
						.map(|k| BlockArg::Value(self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, (k * 8) as i32)))
						.collect();
					fvals.push(BlockArg::Value(c.page));
					fvals.push(BlockArg::Value(c.addend));
					self.b.ins().jump(done, &fvals);

					self.b.switch_to_block(miss_c);
				}
				let (addend, hit, end_page) = self.tlb_probe(lin, total, false);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let hp = self.b.ins().iadd(lin, addend);
				let mut fvals: Vec<BlockArg> = (0..n_qwords)
					.map(|k| BlockArg::Value(self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, (k * 8) as i32)))
					.collect();
				if tag.is_some() {
					fvals.push(BlockArg::Value(end_page));
					fvals.push(BlockArg::Value(addend));
				}
				self.b.ins().jump(done, &fvals);

				self.b.switch_to_block(slow);
				self.check_canonical_slow(lin, total);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, total as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let mut svals: Vec<BlockArg> = (0..n_qwords)
					.map(|k| BlockArg::Value(self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH + (k * 8) as i32)))
					.collect();
				if tag.is_some() {
					let (sp, sa) = match cached {
						Some(c) => (c.page, c.addend),
						None => (self.invalid_tlb_page(), self.c(0)),
					};
					svals.push(BlockArg::Value(sp));
					svals.push(BlockArg::Value(sa));
				}
				self.b.ins().jump(done, &svals);

				self.b.switch_to_block(done);
				let params = self.b.block_params(done);
				let res = params[..n_qwords].to_vec();
				if let Some(t) = tag {
					let new_page = params[n_qwords];
					let new_addend = params[n_qwords + 1];
					self.tlb_cache_store(TlbCacheEntry { tag: t, page: new_page, addend: new_addend, last_lin: lin, last_size: total }, false);
				}
				res
			}
		}
	}

	/// Reads 16 bytes at linear address `lin` as (lo, hi).
	fn mem_read_16(&mut self, lin: Value) -> (Value, Value) {
		let v = self.mem_read_qwords(lin, 2);
		(v[0], v[1])
	}

	/// Reads 32 bytes at linear address `lin` as (lo0, hi0, lo1, hi1).
	fn mem_read_32(&mut self, lin: Value) -> (Value, Value, Value, Value) {
		let v = self.mem_read_qwords(lin, 4);
		(v[0], v[1], v[2], v[3])
	}

	/// Writes `vals` (each `size` bytes, lowest address first) as one access.
	fn mem_write_block(&mut self, lin: Value, size: usize, vals: &[Value]) {
		let total = size * vals.len();
		let ty = int_ty(size);
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, total);
				for (k, v) in vals.iter().enumerate() {
					let nv = if size == 8 { *v } else { self.b.ins().ireduce(ty, *v) };
					self.b.ins().store(MemFlagsData::new().with_notrap(), nv, p, (k * size) as i32);
				}
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.branch_unpaged_write(lin, total, fast, slow);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				for (k, v) in vals.iter().enumerate() {
					let nv = if size == 8 { *v } else { self.b.ins().ireduce(ty, *v) };
					self.b.ins().store(MemFlagsData::new().with_notrap(), nv, hp, (k * size) as i32);
				}
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(slow);
				for (k, v) in vals.iter().enumerate() {
					let nv = if size == 8 { *v } else { self.b.ins().ireduce(ty, *v) };
					self.b.ins().store(mf(), nv, self.st, OFF_SCRATCH + (k * size) as i32);
				}
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_WRITE);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, total as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(done);
			}
			MemoryModel::Callback => {
				let tag = self.lin_tag;
				let cached = tag.and_then(|t| self.tlb_cache_lookup(t, true));
				let done = self.b.create_block();
				if tag.is_some() {
					self.b.append_block_param(done, types::I64);
					self.b.append_block_param(done, types::I64);
				}
				if let Some(c) = cached {
					let cache_hit = self.emit_tlb_cache_check(c, lin, total);
					let fast_c = self.b.create_block();
					let miss_c = self.b.create_block();
					self.b.set_cold_block(miss_c);
					self.b.ins().brif(cache_hit, fast_c, &[], miss_c, &[]);

					self.b.switch_to_block(fast_c);
					let hp = self.b.ins().iadd(lin, c.addend);
					for (k, v) in vals.iter().enumerate() {
						let nv = if size == 8 { *v } else { self.b.ins().ireduce(ty, *v) };
						self.b.ins().store(MemFlagsData::new().with_notrap(), nv, hp, (k * size) as i32);
					}
					self.b.ins().jump(done, &[BlockArg::Value(c.page), BlockArg::Value(c.addend)]);

					self.b.switch_to_block(miss_c);
				}
				let (addend, hit, end_page) = self.tlb_probe(lin, total, true);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let hp = self.b.ins().iadd(lin, addend);
				for (k, v) in vals.iter().enumerate() {
					let nv = if size == 8 { *v } else { self.b.ins().ireduce(ty, *v) };
					self.b.ins().store(MemFlagsData::new().with_notrap(), nv, hp, (k * size) as i32);
				}
				if tag.is_some() {
					self.b.ins().jump(done, &[BlockArg::Value(end_page), BlockArg::Value(addend)]);
				} else {
					self.b.ins().jump(done, &[]);
				}

				self.b.switch_to_block(slow);
				self.check_canonical_slow(lin, total);
				for (k, v) in vals.iter().enumerate() {
					let nv = if size == 8 { *v } else { self.b.ins().ireduce(ty, *v) };
					self.b.ins().store(mf(), nv, self.st, OFF_SCRATCH + (k * size) as i32);
				}
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_WRITE);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, total as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				if tag.is_some() {
					let (sp, sa) = match cached {
						Some(c) => (c.page, c.addend),
						None => (self.invalid_tlb_page(), self.c(0)),
					};
					self.b.ins().jump(done, &[BlockArg::Value(sp), BlockArg::Value(sa)]);
				} else {
					self.b.ins().jump(done, &[]);
				}

				self.b.switch_to_block(done);
				if let Some(t) = tag {
					let params = self.b.block_params(done);
					let new_page = params[0];
					let new_addend = params[1];
					self.tlb_cache_store(TlbCacheEntry { tag: t, page: new_page, addend: new_addend, last_lin: lin, last_size: total }, true);
				}
			}
		}
	}

	fn mem_write(&mut self, lin: Value, size: usize, v: Value) {
		let ty = int_ty(size);
		let nv = if size == 8 { v } else { self.b.ins().ireduce(ty, v) };
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, size);
				self.b.ins().store(MemFlagsData::new().with_notrap(), nv, p, 0);
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.branch_unpaged_write(lin, size, fast, slow);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				self.b.ins().store(MemFlagsData::new().with_notrap(), nv, hp, 0);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(slow);
				self.b.ins().store(mf(), v, self.st, OFF_SCRATCH);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_WRITE);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, size as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(done);
			}
			MemoryModel::Callback => {
				let tag = self.lin_tag;
				let cached = tag.and_then(|t| self.tlb_cache_lookup(t, true));
				let done = self.b.create_block();
				if tag.is_some() {
					self.b.append_block_param(done, types::I64);
					self.b.append_block_param(done, types::I64);
				}
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				self.b.set_cold_block(slow);
				if let Some(c) = cached {
					self.b.append_block_param(fast, types::I64);
					self.b.append_block_param(fast, types::I64);
					let cache_hit = self.emit_tlb_cache_check(c, lin, size);
					let miss_c = self.b.create_block();
					self.b.set_cold_block(miss_c);
					self.b.ins().brif(
						cache_hit,
						fast,
						&[BlockArg::Value(c.page), BlockArg::Value(c.addend)],
						miss_c,
						&[],
					);

					self.b.switch_to_block(miss_c);
					let (addend, hit, end_page) = self.tlb_probe(lin, size, true);
					self.b.ins().brif(hit, fast, &[BlockArg::Value(end_page), BlockArg::Value(addend)], slow, &[]);

					self.b.switch_to_block(fast);
					let fp = self.b.block_params(fast);
					let (page, addend) = (fp[0], fp[1]);
					let hp = self.b.ins().iadd(lin, addend);
					self.b.ins().store(MemFlagsData::new().with_notrap(), nv, hp, 0);
					self.b.ins().jump(done, &[BlockArg::Value(page), BlockArg::Value(addend)]);
				} else {
					let (addend, hit, end_page) = self.tlb_probe(lin, size, true);
					self.b.ins().brif(hit, fast, &[], slow, &[]);

					self.b.switch_to_block(fast);
					let hp = self.b.ins().iadd(lin, addend);
					self.b.ins().store(MemFlagsData::new().with_notrap(), nv, hp, 0);
					if tag.is_some() {
						self.b.ins().jump(done, &[BlockArg::Value(end_page), BlockArg::Value(addend)]);
					} else {
						self.b.ins().jump(done, &[]);
					}
				}

				self.b.switch_to_block(slow);
				self.check_canonical_slow(lin, size);
				self.b.ins().store(mf(), v, self.st, OFF_SCRATCH);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_WRITE);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, size as i64);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				if tag.is_some() {
					let (sp, sa) = match cached {
						Some(c) => (c.page, c.addend),
						None => (self.invalid_tlb_page(), self.c(0)),
					};
					self.b.ins().jump(done, &[BlockArg::Value(sp), BlockArg::Value(sa)]);
				} else {
					self.b.ins().jump(done, &[]);
				}

				self.b.switch_to_block(done);
				if let Some(t) = tag {
					let params = self.b.block_params(done);
					let new_page = params[0];
					let new_addend = params[1];
					self.tlb_cache_store(TlbCacheEntry { tag: t, page: new_page, addend: new_addend, last_lin: lin, last_size: size }, true);
				}
			}
		}
	}

	fn flat_ptr(&mut self, lin: Value, size: usize) -> Value {
		let msize = self.mem_size.unwrap();
		let lim = self.b.ins().iadd_imm_s(msize, -(size as i64));
		// a buffer smaller than the access makes lim wrap; the second compare catches it
		let ok1 = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, lin, lim);
		let ok2 = self.b.ins().icmp_imm_s(IntCC::UnsignedGreaterThanOrEqual, msize, size as i64);
		let ok = self.b.ins().band(ok1, ok2);
		self.check(ok, PF_VEC);
		let base = self.mem_base.unwrap();
		self.b.ins().iadd(base, lin)
	}

	/// Linear address of the memory operand of `size` bytes.
	fn mem_lin(&mut self, size: u64, rsp_override: Option<Value>) -> Value {
		let off = self.ea(rsp_override);
		let seg = seg_index(self.ins.memory_segment());
		self.linear(seg, off, size)
	}

	// ---- operands ----

	fn op_bits(&self, i: u32) -> u32 {
		match self.ins.op_kind(i) {
			OpKind::Register => self.ins.op_register(i).size() as u32 * 8,
			OpKind::Memory => self.ins.memory_size().size() as u32 * 8,
			OpKind::Immediate8 | OpKind::Immediate8_2nd => 8,
			OpKind::Immediate16 | OpKind::Immediate8to16 => 16,
			OpKind::Immediate32 | OpKind::Immediate8to32 => 32,
			_ => 64,
		}
	}

	fn read_op(&mut self, i: u32) -> Value {
		match self.ins.op_kind(i) {
			OpKind::Register if self.ins.op_register(i).is_segment_register() => {
				let s = seg_index(self.ins.op_register(i));
				self.b.ins().uload16(types::I64, mf(), self.st, OFF_SEG_SEL + 2 * s as i32)
			}
			OpKind::Register => self.reg_get(self.ins.op_register(i)),
			OpKind::Memory => {
				let n = self.ins.memory_size().size();
				let a = self.mem_lin(n as u64, None);
				self.mem_read(a, n)
			}
			_ => {
				let bits = self.op_bits(i);
				let v = self.ins.immediate(i) & mask(bits);
				self.c(v)
			}
		}
	}

	/// Writes operand `i`. A memory write may fault, so callers write memory before
	/// committing registers or flags.
	fn write_op(&mut self, i: u32, v: Value) {
		match self.ins.op_kind(i) {
			OpKind::Register => self.reg_set(self.ins.op_register(i), v),
			_ => {
				let n = self.ins.memory_size().size();
				let a = self.mem_lin(n as u64, None);
				self.mem_write(a, n, v);
			}
		}
	}

	// ---- stack ----

	fn stack_bits(&self) -> u32 {
		if self.is64() {
			64
		} else if self.ss_big {
			32
		} else {
			16
		}
	}


	/// Pushes `v` (size bytes); returns the new stack pointer value (not yet committed).
	fn push_val_at(&mut self, sp_in: Value, v: Value, size: u64) -> Value {
		let sb = self.stack_bits();
		let sp = self.b.ins().iadd_imm_s(sp_in, -(size as i64));
		let sp = self.mask_w(sp, sb);
		let a = self.linear(SS, sp, size);
		self.mem_write(a, size as usize, v);
		sp
	}

	fn push_val(&mut self, v: Value, size: u64) -> Value {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		self.push_val_at(sp, v, size)
	}

	fn commit_sp(&mut self, sp: Value) {
		let sb = self.stack_bits();
		self.gset(RSP, sb, sp);
	}

	/// Reads `size` bytes at the top of the stack; returns (value, new stack pointer).
	fn pop_val(&mut self, size: u64) -> (Value, Value) {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		let a = self.linear(SS, sp, size);
		let v = self.mem_read(a, size as usize);
		let nsp = self.b.ins().iadd_imm_s(sp, size as i64);
		let nsp = self.mask_w(nsp, sb);
		(v, nsp)
	}

	// ---- flags ----

	fn bit(&mut self, v: Value, n: u32) -> Value {
		let s = if n > 0 { self.b.ins().ushr_imm_s(v, n as i64) } else { v };
		self.b.ins().band_imm_s(s, 1)
	}

	fn b2i(&mut self, c: Value) -> Value {
		self.b.ins().uextend(types::I64, c)
	}

	fn zf_of(&mut self, res: Value) -> Value {
		let c = self.b.ins().icmp_imm_s(IntCC::Equal, res, 0);
		self.b2i(c)
	}

	fn sf_of(&mut self, res: Value, w: u32) -> Value {
		self.bit(res, w - 1)
	}

	fn pf_of(&mut self, res: Value) -> Value {
		let lo = self.b.ins().band_imm_s(res, 0xFF);
		let p = self.b.ins().popcnt(lo);
		let p = self.b.ins().band_imm_s(p, 1);
		self.b.ins().bxor_imm_s(p, 1)
	}

	fn pend_cf(&mut self, p: Pend) -> Value {
		use lazy_op::*;
		match p.op {
			INC | DEC => p.aux,
			LOGIC => self.c(0),
			ADD | ADC => {
				if p.w < 64 {
					let s = self.b.ins().iadd(p.a, p.b);
					let s = if p.op == ADC { self.b.ins().iadd(s, p.aux) } else { s };
					self.bit(s, p.w)
				} else {
					let lt = self.b.ins().icmp(IntCC::UnsignedLessThan, p.res, p.a);
					let lt = self.b2i(lt);
					if p.op == ADC {
						let eq = self.b.ins().icmp(IntCC::Equal, p.res, p.a);
						let eq = self.b2i(eq);
						let e = self.b.ins().band(eq, p.aux);
						self.b.ins().bor(lt, e)
					} else {
						lt
					}
				}
			}
			_ => {
				// SUB, SBB: borrow when b + borrow-in > a
				let lt = self.b.ins().icmp(IntCC::UnsignedLessThan, p.a, p.b);
				let lt = self.b2i(lt);
				if p.op == SBB {
					let eq = self.b.ins().icmp(IntCC::Equal, p.a, p.b);
					let eq = self.b2i(eq);
					let e = self.b.ins().band(eq, p.aux);
					self.b.ins().bor(lt, e)
				} else {
					lt
				}
			}
		}
	}

	fn pend_of(&mut self, p: Pend) -> Value {
		use lazy_op::*;
		match p.op {
			LOGIC => self.c(0),
			ADD | ADC | INC => {
				let x = self.b.ins().bxor(p.a, p.res);
				let y = self.b.ins().bxor(p.b, p.res);
				let z = self.b.ins().band(x, y);
				self.bit(z, p.w - 1)
			}
			_ => {
				let x = self.b.ins().bxor(p.a, p.b);
				let y = self.b.ins().bxor(p.a, p.res);
				let z = self.b.ins().band(x, y);
				self.bit(z, p.w - 1)
			}
		}
	}

	fn pend_af(&mut self, p: Pend) -> Value {
		if p.op == lazy_op::LOGIC {
			return self.c(0);
		}
		let x = self.b.ins().bxor(p.a, p.b);
		let x = self.b.ins().bxor(x, p.res);
		self.bit(x, 4)
	}

	fn set_rflags(&mut self, rf: Value) {
		self.b.def_var(self.rflags, rf);
		self.rflags_dirty = true;
	}

	/// Folds pending or dynamic flags into the rflags variable.
	fn materialize(&mut self) {
		match self.flags {
			Flags::Known => {}
			Flags::Pending(p) => {
				let cf = self.pend_cf(p);
				let pf = self.pf_of(p.res);
				let af = self.pend_af(p);
				let zf = self.zf_of(p.res);
				let sf = self.sf_of(p.res, p.w);
				let of = self.pend_of(p);
				let bits = self.pack(cf, pf, af, zf, sf, of);
				let rf = self.b.use_var(self.rflags);
				let rf = self.b.ins().band_imm_s(rf, !ARITH as i64);
				let rf = self.b.ins().bor(rf, bits);
				self.set_rflags(rf);
				self.flags = Flags::Known;
			}
			Flags::Dynamic => {
				let rf = self.b.use_var(self.rflags);
				self.b.ins().store(mf(), rf, self.st, OFF_RFLAGS);
				if self.plan.needs_lazy_vars {
					self.store_lazy_vars();
				}
				let f = self.sym(RELOC_HELPER, HELPER_MATERIALIZE);
				let helper_sig = lazy_sig(&mut self.helper_sig, self.b, make_helper_sig);
				self.b.ins().call_indirect(helper_sig, f, &[self.st]);
				let rf = self.b.ins().load(types::I64, mf(), self.st, OFF_RFLAGS);
				self.set_rflags(rf);
				if self.plan.needs_lazy_vars {
					let z = self.c(0);
					self.b.def_var(self.lazy[0], z);
				}
				self.flags = Flags::Known;
			}
		}
	}

	fn pack(&mut self, cf: Value, pf: Value, af: Value, zf: Value, sf: Value, of: Value) -> Value {
		let mut acc = cf;
		for (v, sh) in [(pf, 2), (af, 4), (zf, 6), (sf, 7), (of, 11)] {
			let s = self.b.ins().ishl_imm_s(v, sh);
			acc = self.b.ins().bor(acc, s);
		}
		acc
	}

	/// Flag bit `f` (CF, ZF, ...) as 0/1.
	fn flag(&mut self, f: u64) -> Value {
		if let Flags::Pending(p) = self.flags {
			return match f {
				CF => self.pend_cf(p),
				ZF => self.zf_of(p.res),
				crate::SF => self.sf_of(p.res, p.w),
				OF => self.pend_of(p),
				crate::PF => self.pf_of(p.res),
				_ => self.pend_af(p),
			};
		}
		self.materialize();
		let rf = self.b.use_var(self.rflags);
		self.bit(rf, f.trailing_zeros())
	}

	/// Sets the arithmetic flags to exact values (all six), discarding pending state.
	fn set_arith(&mut self, bits: Value) {
		if !matches!(self.flags, Flags::Known) {
			// non-arithmetic bits may be stale in the state only for Dynamic, where the
			// rflags variable already holds them
		}
		let rf = self.b.use_var(self.rflags);
		let rf = self.b.ins().band_imm_s(rf, !ARITH as i64);
		let rf = self.b.ins().bor(rf, bits);
		self.set_rflags(rf);
		self.flags = Flags::Known;
	}

	/// Sets one flag bit (0/1 value) in the rflags variable; flags must be Known.
	fn set_flag_bits(&mut self, f: u64, v: Value) {
		let rf = self.b.use_var(self.rflags);
		let rf = self.b.ins().band_imm_s(rf, !f as i64);
		let s = self.b.ins().ishl_imm_s(v, f.trailing_zeros() as i64);
		let rf = self.b.ins().bor(rf, s);
		self.set_rflags(rf);
	}

	fn bit_test(&mut self) {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let w = self.op_bits(0);
		let n = (w / 8) as u64;
		let off = self.read_op(1);
		let bit = self.b.ins().band_imm_s(off, (w - 1) as i64);
		let mem = if self.ins.op0_kind() == OpKind::Memory {
			let ea = self.ea(None);
			let ea = if self.ins.op1_kind() == OpKind::Register {
				// a register bit offset is signed and reaches outside the addressed operand
				let so = self.sext(off, w);
				let so = self.b.ins().sshr_imm_s(so, w.trailing_zeros() as i64);
				let so = self.b.ins().imul_imm_s(so, n as i64);
				let a = self.b.ins().iadd(ea, so);
				self.mask_w(a, self.asz)
			} else {
				ea
			};
			let seg = seg_index(self.ins.memory_segment());
			Some(self.linear(seg, ea, n))
		} else {
			None
		};
		let v = match mem {
			Some(a) => self.mem_read(a, n as usize),
			None => self.read_op(0),
		};
		let cf = self.b.ins().ushr(v, bit);
		let cf = self.b.ins().band_imm_s(cf, 1);
		if m != Bt {
			let one = self.c(1);
			let bm = self.b.ins().ishl(one, bit);
			let r = match m {
				Bts => self.b.ins().bor(v, bm),
				Btr => {
					let nb = self.b.ins().bnot(bm);
					self.b.ins().band(v, nb)
				}
				_ => self.b.ins().bxor(v, bm),
			};
			match mem {
				Some(a) => self.mem_write(a, n as usize, r),
				None => self.write_op(0, r),
			}
		}
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		if live & F_CF != 0 {
			if live & !F_CF != 0 {
				self.materialize();
			} else {
				self.flags = Flags::Known;
			}
			self.set_flag_bits(CF, cf);
		}
	}

	fn shift_double(&mut self) {
		let left = self.ins.mnemonic() == Mnemonic::Shld;
		let w = self.op_bits(0);
		let cmask = if w == 64 { 0x3F } else { 0x1F };
		let static_cnt = if self.ins.op2_kind() == OpKind::Immediate8 { Some(self.ins.immediate8() as u64 & cmask) } else { None };
		if static_cnt == Some(0) {
			let v = self.read_op(0);
			if self.ins.op0_kind() == OpKind::Register && w == 32 {
				self.write_op(0, v);
			}
			return;
		}
		let d = self.read_op(0);
		let sv = self.read_op(1);
		let c = match static_cnt {
			Some(c) => self.c(c),
			None => {
				let c = self.gget(RCX, 8);
				self.b.ins().band_imm_s(c, cmask as i64)
			}
		};
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		if static_cnt.is_none() && live != 0 {
			self.materialize();
		}
		let mk = mask(w);
		let (r, cf) = if w == 16 {
			// counts 17..31 are undefined; the host CPU (AMD Zen 4) shifts the source joined
			// with itself and clears CF
			let s16 = self.b.ins().ishl_imm_s(sv, 16);
			let t2 = self.b.ins().bor(s16, sv);
			let c16 = self.b.ins().iadd_imm_s(c, -16);
			let r_big = if left {
				let x = self.b.ins().ishl(t2, c16);
				let x = self.b.ins().ushr_imm_s(x, 16);
				self.b.ins().band_imm_s(x, 0xFFFF)
			} else {
				let x = self.b.ins().ushr(t2, c16);
				self.b.ins().band_imm_s(x, 0xFFFF)
			};
			let (r_small, cf_small) = if left {
				let d16 = self.b.ins().ishl_imm_s(d, 16);
				let t = self.b.ins().bor(d16, sv);
				let x = self.b.ins().ishl(t, c);
				let x = self.b.ins().ushr_imm_s(x, 16);
				let r = self.b.ins().band_imm_s(x, 0xFFFF);
				let c32 = self.c(32);
				let back = self.b.ins().isub(c32, c);
				let y = self.b.ins().ushr(t, back);
				(r, self.b.ins().band_imm_s(y, 1))
			} else {
				let t = self.b.ins().bor(s16, d);
				let x = self.b.ins().ushr(t, c);
				let r = self.b.ins().band_imm_s(x, 0xFFFF);
				let c1 = self.b.ins().iadd_imm_s(c, -1);
				let y = self.b.ins().ushr(t, c1);
				(r, self.b.ins().band_imm_s(y, 1))
			};
			let big = self.b.ins().icmp_imm_s(IntCC::UnsignedGreaterThan, c, 16);
			let z = self.c(0);
			(self.b.ins().select(big, r_big, r_small), self.b.ins().select(big, z, cf_small))
		} else {
			let wv = self.c(w as u64);
			let back = self.b.ins().isub(wv, c);
			if left {
				let x = self.b.ins().ishl(d, c);
				let y = self.b.ins().ushr(sv, back);
				let r = self.b.ins().bor(x, y);
				let r = self.b.ins().band_imm_s(r, mk as i64);
				let cfv = self.b.ins().ushr(d, back);
				(r, self.b.ins().band_imm_s(cfv, 1))
			} else {
				let x = self.b.ins().ushr(d, c);
				let y = self.b.ins().ishl(sv, back);
				let r = self.b.ins().bor(x, y);
				let r = self.b.ins().band_imm_s(r, mk as i64);
				let c1 = self.b.ins().iadd_imm_s(c, -1);
				let cfv = self.b.ins().ushr(d, c1);
				(r, self.b.ins().band_imm_s(cfv, 1))
			}
		};
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		if live == 0 {
			if static_cnt.is_none() {
				let zero = self.b.ins().icmp_imm_s(IntCC::Equal, c, 0);
				if self.ins.op0_kind() == OpKind::Memory {
					let saved_w = self.tlb_cache_w.clone();
					let saved_r = self.tlb_cache_r.clone();
					let saved_seg = self.seg_cache;
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, r);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
					self.tlb_cache_w = saved_w;
					self.tlb_cache_r = saved_r;
					self.seg_cache = saved_seg;
				} else {
					let nr = self.b.ins().select(zero, d, r);
					self.write_op(0, nr);
				}
			} else {
				self.write_op(0, r);
			}
			return;
		}
		let x = self.b.ins().bxor(r, d);
		let of = self.bit(x, w - 1);
		let (pf, zf, sf) = (self.pf_of(r), self.zf_of(r), self.sf_of(r, w));
		let z = self.c(0);
		let f = self.pack(cf, pf, z, zf, sf, of);
		match static_cnt {
			Some(_) => {
				self.write_op(0, r);
				self.set_arith(f);
			}
			None => {
				let zero = self.b.ins().icmp_imm_s(IntCC::Equal, c, 0);
				if self.ins.op0_kind() == OpKind::Memory {
					let saved_w = self.tlb_cache_w.clone();
					let saved_r = self.tlb_cache_r.clone();
					let saved_seg = self.seg_cache;
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, r);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
					self.tlb_cache_w = saved_w;
					self.tlb_cache_r = saved_r;
					self.seg_cache = saved_seg;
				} else {
					let nr = self.b.ins().select(zero, d, r);
					self.write_op(0, nr);
				}
				let rf = self.b.use_var(self.rflags);
				let keep = self.b.ins().band_imm_s(rf, !ARITH as i64);
				let merged = self.b.ins().bor(keep, f);
				let rf = self.b.ins().select(zero, rf, merged);
				self.set_rflags(rf);
				self.flags = Flags::Known;
			}
		}
	}

	/// MOVS, STOS, LODS, CMPS, SCAS with or without REP: an in-function loop, one iteration
	/// committed at a time, so a fault keeps the iterations before it (as on hardware).
	fn string(&mut self) {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let size = self.ins.memory_size().size() as u64;
		let bits = size as u32 * 8;
		let a = self.asz;
		let f3 = self.ins.has_repe_prefix();
		let f2 = self.ins.has_repne_prefix();
		let rep = f3 || f2;
		let compares = matches!(m, Cmpsb | Cmpsw | Cmpsd | Cmpsq | Scasb | Scasw | Scasd | Scasq);
		let src_seg = seg_index(self.ins.memory_segment());
		if compares {
			// the loop header must see one flag form on entry and on the back edge
			self.materialize();
		}
		let rf = self.b.use_var(self.rflags);
		let df = self.bit(rf, 10);
		let pos = self.c(size);
		let neg = self.c(size.wrapping_neg());
		let step = self.b.ins().select(df, neg, pos);
		// Bulk page-chunk fast path for forward REP STOS / REP MOVS / REPE|REPNE SCAS / CMPS when count >= 4.
		let bulk_stos_movs = rep && matches!(m, Stosb | Stosw | Stosd | Stosq | Movsb | Movsw | Movsd | Movsq);
		let bulk_scas_cmps = (f3 ^ f2) && matches!(m, Scasb | Scasw | Scasd | Scasq | Cmpsb | Cmpsw | Cmpsd | Cmpsq);
		if bulk_stos_movs || bulk_scas_cmps {
			let cx = self.gget(RCX, a);
			let fwd = self.b.ins().icmp_imm_s(IntCC::Equal, df, 0);
			let big = self.b.ins().icmp_imm_s(IntCC::UnsignedGreaterThanOrEqual, cx, 4);
			let go_bulk = self.b.ins().band(fwd, big);
			let bulk_blk = self.b.create_block();
			let after_bulk = self.b.create_block();
			self.b.ins().brif(go_bulk, bulk_blk, &[], after_bulk, &[]);
			self.b.switch_to_block(bulk_blk);
			let done_elems = if matches!(m, Stosb | Stosw | Stosd | Stosq) {
				let di = self.gget(RDI, a);
				let val = self.gget(RAX, bits);
				let cfg = self.b.ins().iconst(types::I32, (size | ((a as u64) << 8)) as i64);
				let f = self.sym(RELOC_HELPER, HELPER_REP_STOS);
				let rep_sig = lazy_sig(&mut self.rep_sig, self.b, make_rep_sig);
				let call = self.b.ins().call_indirect(rep_sig, f, &[self.st, di, cx, val, cfg]);
				self.b.inst_results(call)[0]
			} else if matches!(m, Movsb | Movsw | Movsd | Movsq) {
				let si = self.gget(RSI, a);
				let di = self.gget(RDI, a);
				let cfg = self.b.ins().iconst(types::I32, (size | ((a as u64) << 8) | ((src_seg as u64) << 16)) as i64);
				let f = self.sym(RELOC_HELPER, HELPER_REP_MOVS);
				let rep_sig = lazy_sig(&mut self.rep_sig, self.b, make_rep_sig);
				let call = self.b.ins().call_indirect(rep_sig, f, &[self.st, si, di, cx, cfg]);
				self.b.inst_results(call)[0]
			} else if matches!(m, Scasb | Scasw | Scasd | Scasq) {
				let di = self.gget(RDI, a);
				let val = self.gget(RAX, bits);
				let cfg = self.b.ins().iconst(types::I32, (size | ((a as u64) << 8) | ((f3 as u64) << 16)) as i64);
				let f = self.sym(RELOC_HELPER, HELPER_REP_SCAS);
				let rep_sig = lazy_sig(&mut self.rep_sig, self.b, make_rep_sig);
				let call = self.b.ins().call_indirect(rep_sig, f, &[self.st, di, cx, val, cfg]);
				self.b.inst_results(call)[0]
			} else {
				let si = self.gget(RSI, a);
				let di = self.gget(RDI, a);
				let cfg = self.b.ins().iconst(
					types::I32,
					(size | ((a as u64) << 8) | ((src_seg as u64) << 16) | ((f3 as u64) << 24)) as i64,
				);
				let f = self.sym(RELOC_HELPER, HELPER_REP_CMPS);
				let rep_sig = lazy_sig(&mut self.rep_sig, self.b, make_rep_sig);
				let call = self.b.ins().call_indirect(rep_sig, f, &[self.st, si, di, cx, cfg]);
				self.b.inst_results(call)[0]
			};
			let delta = if size == 1 { done_elems } else { self.b.ins().ishl_imm_s(done_elems, size.trailing_zeros() as i64) };
			if matches!(m, Movsb | Movsw | Movsd | Movsq | Cmpsb | Cmpsw | Cmpsd | Cmpsq) {
				let si = self.gget(RSI, a);
				let nsi = self.b.ins().iadd(si, delta);
				self.gset(RSI, a, nsi);
			}
			let di = self.gget(RDI, a);
			let ndi = self.b.ins().iadd(di, delta);
			self.gset(RDI, a, ndi);
			let ncx = self.b.ins().isub(cx, done_elems);
			self.gset(RCX, a, ncx);
			self.b.ins().jump(after_bulk, &[]);
			self.b.switch_to_block(after_bulk);
		}
		self.clear_tlb_cache();
		let head = self.b.create_block();
		let body = self.b.create_block();
		let done = self.b.create_block();
		self.b.ins().jump(head, &[]);
		self.b.switch_to_block(head);
		if rep {
			let cx = self.gget(RCX, a);
			let z = self.b.ins().icmp_imm_s(IntCC::Equal, cx, 0);
			self.b.ins().brif(z, done, &[], body, &[]);
		} else {
			self.b.ins().jump(body, &[]);
		}
		self.b.switch_to_block(body);
		let si = self.gget(RSI, a);
		let di = self.gget(RDI, a);
		let (uses_si, uses_di) = match m {
			Movsb | Movsw | Movsd | Movsq => {
				let sa = self.linear(src_seg, si, size);
				let v = self.mem_read(sa, size as usize);
				let da = self.linear(crate::ES, di, size);
				self.mem_write(da, size as usize, v);
				(true, true)
			}
			Stosb | Stosw | Stosd | Stosq => {
				let da = self.linear(crate::ES, di, size);
				let v = self.gget(RAX, bits);
				self.mem_write(da, size as usize, v);
				(false, true)
			}
			Lodsb | Lodsw | Lodsd | Lodsq => {
				let sa = self.linear(src_seg, si, size);
				let v = self.mem_read(sa, size as usize);
				self.gset(RAX, bits, v);
				(true, false)
			}
			Cmpsb | Cmpsw | Cmpsd | Cmpsq => {
				let sa = self.linear(src_seg, si, size);
				let x = self.mem_read(sa, size as usize);
				let da = self.linear(crate::ES, di, size);
				let y = self.mem_read(da, size as usize);
				self.sub_flags(x, y, bits);
				(true, true)
			}
			_ => {
				let da = self.linear(crate::ES, di, size);
				let y = self.mem_read(da, size as usize);
				let x = self.gget(RAX, bits);
				self.sub_flags(x, y, bits);
				(false, true)
			}
		};
		// a 32-bit address size in 64-bit mode writes the index registers zero-extended
		if uses_si {
			let n = self.b.ins().iadd(si, step);
			self.gset(RSI, a, n);
		}
		if uses_di {
			let n = self.b.ins().iadd(di, step);
			self.gset(RDI, a, n);
		}
		if !rep {
			self.b.ins().jump(done, &[]);
		} else {
			let cx = self.gget(RCX, a);
			let cx = self.b.ins().iadd_imm_s(cx, -1);
			self.gset(RCX, a, cx);
			let cx = self.gget(RCX, a);
			let mut more = self.b.ins().icmp_imm_s(IntCC::NotEqual, cx, 0);
			if compares {
				let rf = self.b.use_var(self.rflags);
				let zf = self.bit(rf, 6);
				let go = match (f3, f2) {
					(true, false) => self.b.ins().icmp_imm_s(IntCC::NotEqual, zf, 0),
					(false, true) => self.b.ins().icmp_imm_s(IntCC::Equal, zf, 0),
					_ => self.b.ins().iconst(types::I8, 0),
				};
				more = self.b.ins().band(more, go);
			}
			self.b.ins().brif(more, head, &[], done, &[]);
		}
		self.b.switch_to_block(done);
		self.clear_tlb_cache();
	}

	/// Exact SUB flags into the rflags variable (string compares).
	fn sub_flags(&mut self, x: Value, y: Value, w: u32) {
		let raw = self.b.ins().isub(x, y);
		let res = self.mask_w(raw, w);
		let z = self.c(0);
		let p = Pend { op: lazy_op::SUB, w, a: x, b: y, res, aux: z };
		let cf = self.pend_cf(p);
		let pf = self.pf_of(res);
		let af = self.pend_af(p);
		let zf = self.zf_of(res);
		let sf = self.sf_of(res, w);
		let of = self.pend_of(p);
		let f = self.pack(cf, pf, af, zf, sf, of);
		self.set_arith(f);
	}

	fn sext(&mut self, v: Value, w: u32) -> Value {
		if w >= 64 {
			return v;
		}
		let s = self.b.ins().ishl_imm_s(v, (64 - w) as i64);
		self.b.ins().sshr_imm_s(s, (64 - w) as i64)
	}

	/// The condition as an icmp result (I8).
	fn cond(&mut self, cc: ConditionCode) -> Value {
		use ConditionCode as C;
		if let Flags::Pending(p) = self.flags
			&& p.op == lazy_op::SUB
		{
			let signed = matches!(cc, C::l | C::ge | C::le | C::g);
			let (a, b) = if signed { (self.sext(p.a, p.w), self.sext(p.b, p.w)) } else { (p.a, p.b) };
			let icc = match cc {
				C::b => Some(IntCC::UnsignedLessThan),
				C::ae => Some(IntCC::UnsignedGreaterThanOrEqual),
				C::e => Some(IntCC::Equal),
				C::ne => Some(IntCC::NotEqual),
				C::be => Some(IntCC::UnsignedLessThanOrEqual),
				C::a => Some(IntCC::UnsignedGreaterThan),
				C::l => Some(IntCC::SignedLessThan),
				C::ge => Some(IntCC::SignedGreaterThanOrEqual),
				C::le => Some(IntCC::SignedLessThanOrEqual),
				C::g => Some(IntCC::SignedGreaterThan),
				_ => None,
			};
			if let Some(icc) = icc {
				return self.b.ins().icmp(icc, a, b);
			}
		}
		if let Flags::Pending(p) = self.flags
			&& p.op == lazy_op::LOGIC
		{
			// TEST/AND/OR/XOR always clear CF=0 and OF=0, so every non-parity condition reduces to p.res.
			match cc {
				C::o | C::b => return self.b.ins().iconst(types::I8, 0),
				C::no | C::ae => return self.b.ins().iconst(types::I8, 1),
				C::e | C::be => return self.b.ins().icmp_imm_s(IntCC::Equal, p.res, 0),
				C::ne | C::a => return self.b.ins().icmp_imm_s(IntCC::NotEqual, p.res, 0),
				C::s | C::l => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThan, s, 0);
				}
				C::ns | C::ge => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, s, 0);
				}
				C::le => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThanOrEqual, s, 0);
				}
				C::g => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThan, s, 0);
				}
				_ => {}
			}
		}
		if let Flags::Pending(p) = self.flags
			&& p.op == lazy_op::ADD
		{
			// For zero-extended w-bit operands, ADD wraps iff res <u a.
			match cc {
				C::b => return self.b.ins().icmp(IntCC::UnsignedLessThan, p.res, p.a),
				C::ae => return self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, p.res, p.a),
				C::be => {
					let c = self.b.ins().icmp(IntCC::UnsignedLessThan, p.res, p.a);
					let z = self.b.ins().icmp_imm_s(IntCC::Equal, p.res, 0);
					return self.b.ins().bor(c, z);
				}
				C::a => {
					let ge = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, p.res, p.a);
					let nz = self.b.ins().icmp_imm_s(IntCC::NotEqual, p.res, 0);
					return self.b.ins().band(ge, nz);
				}
				C::s => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThan, s, 0);
				}
				C::ns => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, s, 0);
				}
				_ => {}
			}
		}
		if let Flags::Pending(p) = self.flags
			&& p.op == lazy_op::INC
		{
			// INC wraps INT_MAX->INT_MIN iff res == sign_bit; over Z, a+1 < 0 iff a < -1 and a+1 <= 0 iff a < 0.
			match cc {
				C::o => return self.b.ins().icmp_imm_s(IntCC::Equal, p.res, (1u64 << (p.w - 1)) as i64),
				C::no => return self.b.ins().icmp_imm_s(IntCC::NotEqual, p.res, (1u64 << (p.w - 1)) as i64),
				C::s => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThan, s, 0);
				}
				C::ns => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, s, 0);
				}
				C::l => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThan, s, -1);
				}
				C::ge => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, s, -1);
				}
				C::le => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThan, s, 0);
				}
				C::g => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, s, 0);
				}
				_ => {}
			}
		}
		if let Flags::Pending(p) = self.flags
			&& p.op == lazy_op::DEC
		{
			// DEC wraps INT_MIN->INT_MAX iff res == INT_MAX; over Z, a-1 < 0 iff a <= 0 and a-1 <= 0 iff a <= 1.
			let smax = ((1u64 << (p.w - 1)) - 1) as i64;
			match cc {
				C::o => return self.b.ins().icmp_imm_s(IntCC::Equal, p.res, smax),
				C::no => return self.b.ins().icmp_imm_s(IntCC::NotEqual, p.res, smax),
				C::s => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThan, s, 0);
				}
				C::ns => {
					let s = self.sext(p.res, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, s, 0);
				}
				C::l => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThanOrEqual, s, 0);
				}
				C::ge => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThan, s, 0);
				}
				C::le => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedLessThanOrEqual, s, 1);
				}
				C::g => {
					let s = self.sext(p.a, p.w);
					return self.b.ins().icmp_imm_s(IntCC::SignedGreaterThan, s, 1);
				}
				_ => {}
			}
		}
		if let Flags::Pending(p) = self.flags
			&& matches!(cc, C::e | C::ne)
		{
			let icc = if cc == C::e { IntCC::Equal } else { IntCC::NotEqual };
			return self.b.ins().icmp_imm_s(icc, p.res, 0);
		}
		let v = match cc {
			C::o | C::no => self.flag(OF),
			C::b | C::ae => self.flag(CF),
			C::e | C::ne => self.flag(ZF),
			C::be | C::a => {
				let c = self.flag(CF);
				let z = self.flag(ZF);
				self.b.ins().bor(c, z)
			}
			C::s | C::ns => self.flag(crate::SF),
			C::p | C::np => self.flag(crate::PF),
			C::l | C::ge => {
				let s = self.flag(crate::SF);
				let o = self.flag(OF);
				self.b.ins().bxor(s, o)
			}
			_ => {
				let s = self.flag(crate::SF);
				let o = self.flag(OF);
				let x = self.b.ins().bxor(s, o);
				let z = self.flag(ZF);
				self.b.ins().bor(x, z)
			}
		};
		let negate = matches!(cc, C::no | C::ae | C::ne | C::a | C::ns | C::np | C::ge | C::g);
		self.b.ins().icmp_imm_s(if negate { IntCC::Equal } else { IntCC::NotEqual }, v, 0)
	}

	// ---- instructions ----

	/// Translates the current instruction. True when it ended the block.
	fn insn(&mut self) -> bool {
		use Mnemonic::*;
		let ins = self.ins;
		let m = ins.mnemonic();
		match m {
			Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test => self.alu2(),
			Inc | Dec | Neg | Not => self.alu1(),
			Mov if ins.op0_kind() == OpKind::Register
				&& ins.op1_kind() == OpKind::Register
				&& (matches!(ins.op0_register(), Register::CR0 | Register::CR2 | Register::CR3 | Register::CR4 | Register::CR8)
					|| matches!(ins.op1_register(), Register::CR0 | Register::CR2 | Register::CR3 | Register::CR4 | Register::CR8)) =>
			{
				if self.mov_cr() {
					return true;
				}
			}
			Mov if is_mov_dr(&ins) => {
				if self.mov_dr() {
					return true;
				}
			}
			Mov if ins.op0_kind() == OpKind::Register
				&& matches!(ins.op0_register(), Register::ES | Register::DS | Register::FS | Register::GS) =>
			{
				let sel = self.read_op(1);
				let sreg = seg_index(ins.op0_register());
				return self.load_seg_op(sreg, sel, None);
			}
			Mov if ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::SS => {
				return self.load_ss_real_mode(false);
			}
			// Route LSS and descriptor table load/store ops through hle_pm_step(CB_FAR_PM)
			// for exact fault rollback, SMC detection, and ss_big/shadow semantics.
			Lss | Lidt | Lgdt | Sidt | Sgdt => {
				if self.opts.machine {
					self.emit_pm_hle_step(CB_FAR_PM);
				} else {
					self.emit_bail_cur_ip();
				}
				return true;
			}
			Lds | Les | Lfs | Lgs => {
				let w = ins.op0_register().size();
				let seg = seg_index(ins.memory_segment());
				let ea = self.ea(None);
				let lin = self.linear(seg, ea, (w + 2) as u64);
				let off = self.mem_read(lin, w);
				let sel_lin = self.b.ins().iadd_imm_s(lin, w as i64);
				let sel = self.mem_read(sel_lin, 2);
				let sreg = match m {
					Lds => DS,
					Les => ES,
					Lfs => FS,
					Lgs => GS,
					_ => unreachable!(),
				};
				return self.load_seg_op_dst(sreg, sel, None, Some(off));
			}
			Mov | Movzx => {
				let v = self.read_op(1);
				self.write_op(0, v);
			}
			Movsx | Movsxd => {
				let bits = self.op_bits(1);
				let v = self.read_op(1);
				let v = self.sext(v, bits);
				self.write_op(0, v);
			}
			Lea => {
				let v = self.ea(None);
				self.write_op(0, v);
			}
			Xchg => {
				let a = self.read_op(0);
				let b = self.read_op(1);
				self.write_op(0, b);
				self.write_op(1, a);
			}
			Bswap => {
				let bits = self.op_bits(0);
				let v = self.read_op(0);
				let r = if bits == 64 {
					self.b.ins().bswap(v)
				} else {
					let t = self.b.ins().ireduce(types::I32, v);
					let t = self.b.ins().bswap(t);
					self.b.ins().uextend(types::I64, t)
				};
				self.write_op(0, r);
			}
			Cbw | Cwde | Cdqe => {
				let (from, to) = match m {
					Cbw => (8, 16),
					Cwde => (16, 32),
					_ => (32, 64),
				};
				let v = self.gget(RAX, from);
				let v = self.sext(v, from);
				self.gset(RAX, to, v);
			}
			Cwd | Cdq | Cqo => {
				let bits = match m {
					Cwd => 16,
					Cdq => 32,
					_ => 64,
				};
				let v = self.gget(RAX, bits);
				let s = self.sext(v, bits);
				let s = self.b.ins().sshr_imm_s(s, 63);
				self.gset(RDX, bits, s);
			}
			Clc | Stc | Cmc => {
				let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
				if live & F_CF != 0 {
					if m == Cmc || (live & !F_CF != 0) {
						self.materialize();
					} else {
						self.flags = Flags::Known;
					}
					let rf = self.b.use_var(self.rflags);
					let rf = match m {
						Clc => self.b.ins().band_imm_s(rf, !CF as i64),
						Stc => self.b.ins().bor_imm_s(rf, CF as i64),
						_ => self.b.ins().bxor_imm_s(rf, CF as i64),
					};
					self.set_rflags(rf);
				}
			}
			Cld | Std => {
				// DF is not an arithmetic flag: the rflags variable holds it in every state
				let rf = self.b.use_var(self.rflags);
				let rf = if m == Cld { self.b.ins().band_imm_s(rf, !DF as i64) } else { self.b.ins().bor_imm_s(rf, DF as i64) };
				self.set_rflags(rf);
			}
			Lahf => {
				self.materialize();
				let rf = self.b.use_var(self.rflags);
				let v = self.b.ins().band_imm_s(rf, 0xD5);
				let v = self.b.ins().bor_imm_s(v, 2);
				self.reg_set(Register::AH, v);
			}
			Sahf => {
				let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
				if live & (F_CF | F_PF | F_AF | F_ZF | F_SF) != 0 {
					if live & F_OF != 0 {
						self.materialize();
					} else {
						self.flags = Flags::Known;
					}
					let ah = self.reg_get(Register::AH);
					let ah = self.b.ins().band_imm_s(ah, 0xD5);
					let rf = self.b.use_var(self.rflags);
					let rf = self.b.ins().band_imm_s(rf, !0xD5i64);
					let rf = self.b.ins().bor(rf, ah);
					self.set_rflags(rf);
				}
			}
			Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs
			| Cmovns => {
				// the source is read (and can fault) whether or not the move happens
				let v = self.read_op(1);
				let c = self.cond(ins.condition_code());
				let old = self.read_op(0);
				let nv = self.b.ins().select(c, v, old);
				// a 32-bit destination is written (zero-extended) either way
				self.write_op(0, nv);
			}
			Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns => {
				let c = self.cond(ins.condition_code());
				let v = self.b2i(c);
				self.write_op(0, v);
			}
			Nop | Endbr32 | Endbr64 | Rdsspd | Rdsspq | Lfence | Mfence | Sfence | Prefetch | Prefetchw | Prefetchwt1 | Prefetchit0 | Prefetchit1 | Prefetchnta
			| Prefetcht0 | Prefetcht1 | Prefetcht2 | Clflush | Clflushopt | Reservednop | Pause => {}
			Cli | Sti => {
				if self.cli_sti(m == Sti) {
					return true;
				}
			}
			Rol | Ror | Shl | Sal | Shr | Sar => self.shift(),
			Rcl | Rcr => self.rotate_carry_1(),
			Imul | Mul => self.mul(),
			Bt | Bts | Btr | Btc => self.bit_test(),
			Bsf | Bsr => {
				let w = self.op_bits(0);
				let src = self.read_op(1);
				let need_zf = self.plan.blocks[self.cur_bb].live_after[self.idx] & F_ZF != 0;
				if need_zf {
					self.materialize();
				}
				let z = self.b.ins().icmp_imm_s(IntCC::Equal, src, 0);
				let r = if m == Bsf {
					self.b.ins().ctz(src)
				} else {
					let l = self.b.ins().clz(src);
					let c63 = self.c(63);
					self.b.ins().isub(c63, l)
				};
				// a zero source leaves the destination alone
				let old = self.read_op(0);
				let full_old = self.b.use_var(self.regs[reg_loc(ins.op_register(0)).0]);
				self.write_op(0, r);
				let full_new = self.b.use_var(self.regs[reg_loc(ins.op_register(0)).0]);
				let keep = self.b.ins().select(z, full_old, full_new);
				self.b.def_var(self.regs[reg_loc(ins.op_register(0)).0], keep);
				let _ = (old, w);
				if need_zf {
					let zf = self.b2i(z);
					self.set_flag_bits(ZF, zf);
				}
			}
			Tzcnt | Lzcnt | Popcnt => {
				let w = self.op_bits(0);
				let src = self.read_op(1);
				let r = match m {
					Tzcnt => {
						let v = if w < 64 { self.b.ins().bor_imm_s(src, (1u64 << w) as i64) } else { src };
						self.b.ins().ctz(v)
					}
					Lzcnt => {
						let l = self.b.ins().clz(src);
						self.b.ins().iadd_imm_s(l, -((64 - w) as i64))
					}
					_ => self.b.ins().popcnt(src),
				};
				self.write_op(0, r);
				let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
				if m == Popcnt {
					if live != 0 {
						let sz = self.zf_of(src);
						let zs = self.b.ins().ishl_imm_s(sz, 6);
						self.set_arith(zs);
					}
				} else if live & (F_CF | F_ZF) != 0 {
					let sz = self.zf_of(src);
					let rz = self.zf_of(r);
					self.materialize();
					self.set_flag_bits(CF, sz);
					self.set_flag_bits(ZF, rz);
				}
			}
			Xadd => {
				let w = self.op_bits(0);
				let d = self.read_op(0);
				let sv = self.read_op(1);
				let raw = self.b.ins().iadd(d, sv);
				let res = self.mask_w(raw, w);
				if ins.op0_kind() == OpKind::Memory {
					self.write_op(0, res);
					self.write_op(1, d);
				} else {
					self.write_op(1, d);
					self.write_op(0, res);
				}
				if self.plan.blocks[self.cur_bb].live_after[self.idx] != 0 {
					let z = self.c(0);
					self.flags = Flags::Pending(Pend { op: lazy_op::ADD, w, a: d, b: sv, res, aux: z });
				}
			}
			Cmpxchg => {
				let w = self.op_bits(0);
				let acc = self.gget(RAX, w);
				let d = self.read_op(0);
				let sv = self.read_op(1);
				let eq = self.b.ins().icmp(IntCC::Equal, acc, d);
				let raw = self.b.ins().isub(acc, d);
				let res = self.mask_w(raw, w);
				if ins.op0_kind() == OpKind::Memory {
					// the locked cycle always writes: the old value back on a mismatch
					let nv = self.b.ins().select(eq, sv, d);
					self.write_op(0, nv);
				} else {
					let i = reg_loc(ins.op_register(0)).0;
					let old = self.b.use_var(self.regs[i]);
					self.write_op(0, sv);
					let new = self.b.use_var(self.regs[i]);
					let keep = self.b.ins().select(eq, new, old);
					self.b.def_var(self.regs[i], keep);
				}
				// on a mismatch the accumulator receives the destination
				let old = self.b.use_var(self.regs[RAX]);
				let ar = match w {
					8 => Register::AL,
					16 => Register::AX,
					32 => Register::EAX,
					_ => Register::RAX,
				};
				self.reg_set(ar, d);
				let new = self.b.use_var(self.regs[RAX]);
				let keep = self.b.ins().select(eq, old, new);
				self.b.def_var(self.regs[RAX], keep);
				if self.plan.blocks[self.cur_bb].live_after[self.idx] != 0 {
					let z = self.c(0);
					self.flags = Flags::Pending(Pend { op: lazy_op::SUB, w, a: acc, b: d, res, aux: z });
				}
			}
			Cmpxchg8b | Cmpxchg16b => self.cmpxchg_wide(ins.code() == Code::Cmpxchg16b_m128),
			Andn | Bextr | Blsi | Blsmsk | Blsr | Bzhi | Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Adcx | Adox => self.bmi(),
			Crc32 => self.crc32(),
			Swapgs => {
				if !self.is64() {
					self.fault_now(UD);
					return true;
				}
				self.swapgs();
			}
			Syscall => {
				self.syscall_64();
				return true;
			}
			Sysret | Sysretq => {
				self.sysret_64();
				return true;
			}
			Sysenter => {
				if self.mode == 32 && self.opts.machine {
					self.emit_pm_hle_step(CB_SYSENTER_PM);
				} else {
					self.emit_bail_cur_ip();
				}
				return true;
			}
			Sysexit => {
				if self.mode == 32 && self.opts.machine {
					self.emit_pm_hle_step(CB_SYSEXIT_PM);
				} else {
					self.emit_bail_cur_ip();
				}
				return true;
			}
			Verr | Verw => self.ver_seg_op(m == Verw),
			Lar | Lsl => self.desc_query_op(m == Lar),
			Insw | Outsw => {
				if self.rep_iow_op(m == Outsw) {
					return true;
				}
			}
			Smsw => {
				let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
				let umip = self.b.ins().band_imm_s(cr4, 1 << 11);
				let has_umip = self.b.ins().icmp_imm_s(IntCC::NotEqual, umip, 0);
				let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
				let not_cpl0 = self.b.ins().icmp_imm_s(IntCC::NotEqual, cpl, 0);
				let blocked = self.b.ins().band(has_umip, not_cpl0);
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, blocked, 0);
				self.check(ok, GP);
				let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
				let msw = self.b.ins().band_imm_s(cr0, 0xFFFF);
				self.write_op(0, msw);
			}
			Lldt => {
				if self.lldt_op() {
					return true;
				}
			}
			Ltr => {
				if self.ltr_op() {
					return true;
				}
			}
			Clts => self.clts(),
			Xgetbv => self.xgetbv(),
			Rdrand | Rdseed => self.rdrand_op(),
			Xsave | Xsave64 | Xsaveopt | Xsaveopt64 | Xsavec | Xsavec64 | Xsaves | Xsaves64 | Xrstor | Xrstor64 | Xrstors | Xrstors64 | Fxsave | Fxsave64 | Fxrstor | Fxrstor64 => {
				if self.xsave_op() {
					return true;
				}
			}
			Stac | Clac => self.stac_clac(m == Stac),
			Rdtsc | Rdtscp => self.rdtsc(m == Rdtscp),
			Rdpid => {
				let aux = self.b.ins().uload32(mf(), self.st, OFF_TSC_AUX);
				self.write_op(0, aux);
			}
			Rdfsbase | Rdgsbase | Wrfsbase | Wrgsbase => {
				if !self.is64() {
					self.fault_now(UD);
					return true;
				}
				self.fsgsbase(m);
			}
			Ldmxcsr | Stmxcsr => self.mxcsr_op(m == Ldmxcsr, false),
			Vldmxcsr | Vstmxcsr => self.mxcsr_op(m == Vldmxcsr, true),
			Comiss | Comisd | Ucomiss | Ucomisd => self.comi(m, false),
			Vcomiss | Vcomisd | Vucomiss | Vucomisd => self.comi(m, true),
			Aesenc | Aesenclast | Aesdec | Aesdeclast | Aesimc | Aeskeygenassist | Pclmulqdq | Sha256rnds2 | Sha256msg1 | Sha256msg2 => self.simd_crypto(m, false),
			Vaesenc | Vaesenclast | Vaesdec | Vaesdeclast | Vaesimc | Vaeskeygenassist | Vpclmulqdq => self.simd_crypto(m, true),
			Movaps | Movapd | Movdqa | Movups | Movupd | Movdqu | Movntps | Movntpd | Movntdq | Movntdqa | Lddqu => {
				self.simd_mov(matches!(m, Movaps | Movapd | Movdqa | Movntps | Movntpd | Movntdq | Movntdqa), false);
			}
			Vmovaps | Vmovapd | Vmovdqa | Vmovups | Vmovupd | Vmovdqu | Vlddqu | Vmovntps | Vmovntpd | Vmovntdq | Vmovntdqa => {
				self.simd_mov(matches!(m, Vmovaps | Vmovapd | Vmovdqa | Vmovntps | Vmovntpd | Vmovntdq | Vmovntdqa), true);
			}
			Movnti => self.movnti(),
			Movss => self.sse_mov_scalar(true),
			Movsd if !ins.code().is_string_instruction() => self.sse_mov_scalar(false),
			Vmovss | Vmovsd => self.vex_mov_scalar(m == Vmovss),
			Movq | Movd => {
				if self.uses_mmx() {
					self.mmx_mov_dq(m == Movq);
				} else {
					self.simd_mov_dq(m == Movq, false);
				}
			}
			Vmovq | Vmovd => self.simd_mov_dq(m == Vmovq, true),
			Emms => self.mmx_emms(),
			Movntq => self.mmx_movntq(),
			Movq2dq => self.mmx_movq2dq(),
			Movdq2q => self.mmx_movdq2q(),
			Cvtpi2ps | Cvtpi2pd | Cvtps2pi | Cvttps2pi | Cvtpd2pi | Cvttpd2pi => self.mmx_cvt_pi(m),
			Movhlps | Movlhps => self.sse_mov_hl(m == Movhlps),
			Vmovhlps | Vmovlhps => self.vex_mov_hl(m == Vmovhlps),
			Movlps | Movhps | Movlpd | Movhpd => self.sse_mov_lh_mem(matches!(m, Movhps | Movhpd)),
			Vmovlps | Vmovhps | Vmovlpd | Vmovhpd => self.vex_mov_lh_mem(matches!(m, Vmovhps | Vmovhpd)),
			Pxor | Xorps | Xorpd | Por | Orps | Orpd | Pand | Andps | Andpd | Pandn | Andnps | Andnpd => {
				if self.uses_mmx() {
					self.mmx_bitop(m);
				} else {
					self.simd_bitop(m, false);
				}
			}
			Vpxor | Vxorps | Vxorpd | Vpor | Vorps | Vorpd | Vpand | Vandps | Vandpd | Vpandn | Vandnps | Vandnpd => {
				self.simd_bitop(m, true)
			}
			Addss | Subss | Mulss | Divss | Sqrtss | Minss | Maxss | Rcpss | Rsqrtss
			| Addsd | Subsd | Mulsd | Divsd | Sqrtsd | Minsd | Maxsd => self.sse_scalar_fp(m),
			Vaddss | Vsubss | Vmulss | Vdivss | Vsqrtss | Vminss | Vmaxss | Vrcpss | Vrsqrtss
			| Vaddsd | Vsubsd | Vmulsd | Vdivsd | Vsqrtsd | Vminsd | Vmaxsd => self.vex_scalar_fp(m),
			Cmpps | Cmpss | Cmppd => self.simd_cmp(false),
			Cmpsd if !ins.code().is_string_instruction() => self.simd_cmp(false),
			Vcmpps | Vcmpss | Vcmppd | Vcmpsd => self.simd_cmp(true),
			Cvtss2sd | Cvtsd2ss => self.sse_cvt_fp(m == Cvtss2sd, false),
			Vcvtss2sd | Vcvtsd2ss => self.sse_cvt_fp(m == Vcvtss2sd, true),
			Cvtsi2ss | Cvtsi2sd => self.sse_cvtsi2fp(m == Cvtsi2ss, false),
			Vcvtsi2ss | Vcvtsi2sd => self.sse_cvtsi2fp(m == Vcvtsi2ss, true),
			Cvttss2si | Cvttsd2si | Cvtss2si | Cvtsd2si => {
				self.sse_cvtfp2si(matches!(m, Cvttss2si | Cvtss2si), matches!(m, Cvttss2si | Cvttsd2si), false)
			}
			Vcvttss2si | Vcvttsd2si | Vcvtss2si | Vcvtsd2si => {
				self.sse_cvtfp2si(matches!(m, Vcvttss2si | Vcvtss2si), matches!(m, Vcvttss2si | Vcvttsd2si), true)
			}
			Cvtps2pd | Cvtpd2ps | Cvtdq2ps | Cvtdq2pd | Cvtps2dq | Cvtpd2dq | Cvttps2dq | Cvttpd2dq => self.simd_packed_cvt(m, false),
			Vcvtps2pd | Vcvtpd2ps | Vcvtdq2ps | Vcvtdq2pd | Vcvtps2dq | Vcvtpd2dq | Vcvttps2dq | Vcvttpd2dq => {
				self.simd_packed_cvt(m, true)
			}
			Pcmpeqb | Pcmpeqw | Pcmpeqd | Pcmpeqq
			| Pcmpgtb | Pcmpgtw | Pcmpgtd | Pcmpgtq
			| Paddb | Paddw | Paddd | Paddq
			| Psubb | Psubw | Psubd | Psubq
			| Paddusb | Paddusw | Paddsb | Paddsw
			| Psubusb | Psubusw | Psubsb | Psubsw
			| Pmullw | Pmulld
			| Pavgb | Pavgw | Pminub | Pmaxub | Pminuw | Pmaxuw | Pminud | Pmaxud
			| Pminsb | Pmaxsb | Pminsw | Pmaxsw | Pminsd | Pmaxsd
			| Packuswb | Packsswb | Packssdw | Packusdw
			| Pshufb => {
				if self.uses_mmx() {
					self.mmx_packed_int(m);
				} else {
					self.simd_packed_int(m, false);
				}
			}
			Vpcmpeqb | Vpcmpeqw | Vpcmpeqd | Vpcmpeqq
			| Vpcmpgtb | Vpcmpgtw | Vpcmpgtd | Vpcmpgtq
			| Vpaddb | Vpaddw | Vpaddd | Vpaddq
			| Vpsubb | Vpsubw | Vpsubd | Vpsubq
			| Vpaddusb | Vpaddusw | Vpaddsb | Vpaddsw
			| Vpsubusb | Vpsubusw | Vpsubsb | Vpsubsw
			| Vpmullw | Vpmulld
			| Vpavgb | Vpavgw | Vpminub | Vpmaxub | Vpminuw | Vpmaxuw | Vpminud | Vpmaxud
			| Vpminsb | Vpmaxsb | Vpminsw | Vpmaxsw | Vpminsd | Vpmaxsd
			| Vpackuswb | Vpacksswb | Vpackssdw | Vpackusdw
			| Vpshufb => self.simd_packed_int(m, true),
			Pabsb | Pabsw | Pabsd => {
				if self.uses_mmx() {
					self.mmx_pabs(m);
				} else {
					self.simd_pabs(m, false);
				}
			}
			Vpabsb | Vpabsw | Vpabsd => self.simd_pabs(m, true),
			Psignb | Psignw | Psignd => {
				if self.uses_mmx() {
					self.mmx_psign(m);
				} else {
					self.simd_psign(m, false);
				}
			}
			Vpsignb | Vpsignw | Vpsignd => self.simd_psign(m, true),
			Phaddw | Phaddd | Phaddsw | Phsubw | Phsubd | Phsubsw => {
				if self.uses_mmx() {
					self.mmx_phadd_sub(m);
				} else {
					self.simd_phadd_sub(m, false);
				}
			}
			Vphaddw | Vphaddd | Vphaddsw | Vphsubw | Vphsubd | Vphsubsw => self.simd_phadd_sub(m, true),
			Pmulhw | Pmulhuw | Pmulhrsw | Pmuludq | Pmuldq | Pmaddwd | Pmaddubsw | Psadbw => {
				if self.uses_mmx() {
					self.mmx_pmul_extra(m);
				} else {
					self.simd_pmul_extra(m, false);
				}
			}
			Vpmulhw | Vpmulhuw | Vpmulhrsw | Vpmuludq | Vpmuldq | Vpmaddwd | Vpmaddubsw | Vpsadbw => self.simd_pmul_extra(m, true),
			Pmovzxbw | Pmovzxbd | Pmovzxbq | Pmovzxwd | Pmovzxwq | Pmovzxdq
			| Pmovsxbw | Pmovsxbd | Pmovsxbq | Pmovsxwd | Pmovsxwq | Pmovsxdq => self.simd_pmovx(m, false),
			Vpmovzxbw | Vpmovzxbd | Vpmovzxbq | Vpmovzxwd | Vpmovzxwq | Vpmovzxdq
			| Vpmovsxbw | Vpmovsxbd | Vpmovsxbq | Vpmovsxwd | Vpmovsxwq | Vpmovsxdq => self.simd_pmovx(m, true),
			Pmovmskb | Movmskps | Movmskpd => {
				if self.uses_mmx() {
					self.mmx_pmovmskb();
				} else {
					self.simd_movmsk(m, false);
				}
			}
			Vpmovmskb | Vmovmskps | Vmovmskpd => self.simd_movmsk(m, true),
			Pshufw => self.mmx_pshufw(),
			Pshufd => self.simd_pshufd(false),
			Vpshufd => self.simd_pshufd(true),
			Movsldup | Movshdup => self.simd_movdup_s(m == Movshdup, false),
			Vmovsldup | Vmovshdup => self.simd_movdup_s(m == Vmovshdup, true),
			Pshuflw | Pshufhw => self.simd_pshufw_hl(m == Pshufhw, false),
			Vpshuflw | Vpshufhw => self.simd_pshufw_hl(m == Vpshufhw, true),
			Shufps => self.simd_shufps(false),
			Vshufps => self.simd_shufps(true),
			Shufpd => self.simd_shufpd(false),
			Vshufpd => self.simd_shufpd(true),
			Pslldq | Psrldq => self.simd_byte_shift(m == Pslldq, false),
			Vpslldq | Vpsrldq => self.simd_byte_shift(m == Vpslldq, true),
			Palignr => {
				if self.uses_mmx() {
					self.mmx_palignr();
				} else {
					self.simd_palignr(false);
				}
			}
			Vpalignr => self.simd_palignr(true),
			Pblendw | Blendps | Blendpd => self.simd_pblend_imm(m, false),
			Vpblendw | Vblendps | Vblendpd | Vpblendd => self.simd_pblend_imm(m, true),
			Pblendvb | Blendvps | Blendvpd => self.simd_blendv(m, false),
			Vpblendvb | Vblendvps | Vblendvpd => self.simd_blendv(m, true),
			Ptest => self.simd_ptest(m, false),
			Vptest | Vtestps | Vtestpd => self.simd_ptest(m, true),
			Punpcklbw | Punpcklwd | Punpckldq | Punpcklqdq
			| Punpckhbw | Punpckhwd | Punpckhdq | Punpckhqdq
			| Unpcklps | Unpckhps | Unpcklpd | Unpckhpd => {
				if self.uses_mmx() {
					self.mmx_punpck(m);
				} else {
					self.simd_punpck(m, false);
				}
			}
			Vpunpcklbw | Vpunpcklwd | Vpunpckldq | Vpunpcklqdq
			| Vpunpckhbw | Vpunpckhwd | Vpunpckhdq | Vpunpckhqdq
			| Vunpcklps | Vunpckhps | Vunpcklpd | Vunpckhpd => self.simd_punpck(m, true),
			Psllw | Pslld | Psllq | Psrlw | Psrld | Psrlq | Psraw | Psrad => {
				if self.uses_mmx() {
					self.mmx_pshift(m);
				} else {
					self.simd_pshift(m, false);
				}
			}
			Vpsllw | Vpslld | Vpsllq | Vpsrlw | Vpsrld | Vpsrlq | Vpsraw | Vpsrad => self.simd_pshift(m, true),
			Sqrtps | Sqrtpd | Rcpps | Rsqrtps | Addps | Subps | Mulps | Divps | Minps | Maxps | Addsubps | Haddps | Hsubps
			| Addpd | Subpd | Mulpd | Divpd | Minpd | Maxpd | Addsubpd | Haddpd | Hsubpd => self.simd_packed_fp(m, false),
			Vsqrtps | Vsqrtpd | Vrcpps | Vrsqrtps | Vaddps | Vsubps | Vmulps | Vdivps | Vminps | Vmaxps | Vaddsubps | Vhaddps | Vhsubps
			| Vaddpd | Vsubpd | Vmulpd | Vdivpd | Vminpd | Vmaxpd | Vaddsubpd | Vhaddpd | Vhsubpd => self.simd_packed_fp(m, true),
			Roundps | Roundpd | Roundss | Roundsd => self.simd_round(m, false),
			Vroundps | Vroundpd | Vroundss | Vroundsd => self.simd_round(m, true),
			Dpps | Dppd => self.simd_dp(m == Dpps, false),
			Vdpps | Vdppd => self.simd_dp(m == Vdpps, true),
			Mpsadbw => self.simd_mpsadbw(false),
			Vmpsadbw => self.simd_mpsadbw(true),
			Insertps => self.simd_insertps(false),
			Vinsertps => self.simd_insertps(true),
			Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Pcmpistri | Pcmpistrm => self.simd_pcmpstr(m, false),
			Vpcmpestri | Vpcmpestri64 | Vpcmpestrm | Vpcmpestrm64 | Vpcmpistri | Vpcmpistrm => self.simd_pcmpstr(m, true),
			Pinsrb | Pinsrw | Pinsrd | Pinsrq => {
				if self.uses_mmx() {
					self.mmx_pinsrw();
				} else {
					self.sse_pinsr(m, false);
				}
			}
			Vpinsrb | Vpinsrw | Vpinsrd | Vpinsrq => self.sse_pinsr(m, true),
			Pextrb | Pextrw | Pextrd | Pextrq | Extractps => {
				if self.uses_mmx() {
					self.mmx_pextrw();
				} else {
					self.sse_pextr(m, false);
				}
			}
			Vpextrb | Vpextrw | Vpextrd | Vpextrq | Vextractps => self.sse_pextr(m, true),
			Vbroadcastss | Vbroadcastsd | Vbroadcastf128 | Vbroadcasti128
			| Vpbroadcastb | Vpbroadcastw | Vpbroadcastd | Vpbroadcastq => self.vex_broadcast(m),
			Vinsertf128 | Vinserti128 | Vextractf128 | Vextracti128 | Vperm2f128 | Vperm2i128 => self.vex_lane128(m),
			Vzeroupper | Vzeroall => self.vex_zero(m == Vzeroall),
			_ if fma_info(m).is_some() => self.vex_fma(fma_info(m).unwrap()),
			Fld => self.x87_fld(),
			Fst | Fstp => self.x87_fst(m == Fstp),
			Fild => self.x87_fild(),
			Fist | Fistp | Fisttp => self.x87_fist(m != Fist, m == Fisttp),
			Fadd | Faddp | Fiadd | Fsub | Fsubp | Fisub | Fsubr | Fsubrp | Fisubr | Fmul | Fmulp | Fimul | Fdiv | Fdivp | Fidiv | Fdivr | Fdivrp | Fidivr => self.x87_binop(m),
			Fchs | Fabs => self.x87_unary(m == Fabs),
			Fxch => self.x87_fxch(),
			Fcom | Fcomp | Fcompp | Fucom | Fucomp | Fucompp => self.x87_com(m),
			Fcomi | Fcomip | Fucomi | Fucomip => self.x87_comi(m),
			Fnstsw | Fstsw => self.x87_fnstsw(),
			Fnstcw | Fstcw => self.x87_fnstcw(),
			Fldcw => self.x87_fldcw(),
			Fnclex | Fclex => self.x87_fnclex(),
			Fninit => self.x87_fninit(),
			Fldz | Fld1 => self.x87_const(m == Fld1),
			Fldl2t | Fldl2e | Fldpi | Fldlg2 | Fldln2 => self.x87_const_extra(m),
			Fxam => self.x87_misc(0),
			Fsqrt => self.x87_misc(1),
			Frndint => self.x87_misc(2),
			Ftst => self.x87_misc(3),
			Fscale => self.x87_misc(4),
			F2xm1 => self.x87_misc(5),
			Fyl2x => self.x87_misc(6),
			Ffree => self.x87_ffree(),
			Wait => self.x87_wait(),
			Movbe => {
				let w = self.op_bits(0).max(self.op_bits(1));
				let v = self.read_op(1);
				let r = match w {
					16 => {
						let t = self.b.ins().ireduce(types::I16, v);
						let t = self.b.ins().bswap(t);
						self.b.ins().uextend(types::I64, t)
					}
					32 => {
						let t = self.b.ins().ireduce(types::I32, v);
						let t = self.b.ins().bswap(t);
						self.b.ins().uextend(types::I64, t)
					}
					_ => self.b.ins().bswap(v),
				};
				self.write_op(0, r);
			}
			Salc => {
				let cf = self.flag(CF);
				let v = self.b.ins().ineg(cf);
				self.gset(RAX, 8, v);
			}
			Shld | Shrd => self.shift_double(),
			Pusha | Pushad => {
				let (bits, size) = if m == Pusha { (16u32, 2u64) } else { (32, 4) };
				let sb = self.stack_bits();
				let sp = self.gget(RSP, sb);
				let nsp = self.b.ins().iadd_imm_s(sp, -(8 * size as i64));
				let nsp = self.mask_w(nsp, sb);
				let osp = self.gget(RSP, bits);
				// EDI is lowest, EAX highest
				let mut vals = Vec::new();
				for i in (0..8).rev() {
					let v = if i == RSP { osp } else { self.gget(i, bits) };
					vals.push(v);
				}
				let total = 8 * size;
				let wraps = self.b.ins().icmp_imm_s(IntCC::UnsignedGreaterThan, nsp, (mask(sb) - (total - 1)) as i64);
				let one = self.b.create_block();
				let each = self.b.create_block();
				let done = self.b.create_block();
				self.b.ins().brif(wraps, each, &[], one, &[]);
				self.clear_tlb_cache();
				// one block write, so a fault writes nothing
				self.b.switch_to_block(one);
				let a = self.linear(SS, nsp, total);
				self.mem_write_block(a, size as usize, &vals);
				self.b.ins().jump(done, &[]);
				// the stack pointer wraps inside the block: element by element
				self.b.switch_to_block(each);
				self.clear_tlb_cache();
				// every limit check before the first write, so a limit fault writes nothing
				let mut addrs = Vec::new();
				for k in 0..vals.len() {
					let o = self.b.ins().iadd_imm_s(nsp, (k as u64 * size) as i64);
					let o = self.mask_w(o, sb);
					addrs.push(self.linear(SS, o, size));
				}
				for (a, v) in addrs.into_iter().zip(vals.iter()) {
					self.mem_write(a, size as usize, *v);
				}
				self.b.ins().jump(done, &[]);
				self.b.switch_to_block(done);
				self.clear_tlb_cache();
				self.gset(RSP, sb, nsp);
			}
			Popa | Popad => {
				let (bits, size) = if m == Popa { (16u32, 2u64) } else { (32, 4) };
				let sb = self.stack_bits();
				let sp = self.gget(RSP, sb);
				let mut vals = Vec::new();
				for k in 0..8u64 {
					let o = self.b.ins().iadd_imm_s(sp, (k * size) as i64);
					let o = self.mask_w(o, sb);
					let a = self.linear(SS, o, size);
					vals.push(self.mem_read(a, size as usize));
				}
				for (k, i) in (0..8).rev().enumerate() {
					if i != RSP {
						self.gset(i, bits, vals[k]);
					}
				}
				let nsp = self.b.ins().iadd_imm_s(sp, 8 * size as i64);
				let nsp = self.mask_w(nsp, sb);
				self.gset(RSP, sb, nsp);
			}
			Movsb | Movsw | Movsd | Movsq | Stosb | Stosw | Stosd | Stosq | Lodsb | Lodsw | Lodsd | Lodsq | Cmpsb | Cmpsw | Cmpsd | Cmpsq | Scasb
			| Scasw | Scasd | Scasq => self.string(),
			Div | Idiv => self.div(),
			Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => {
				let c = self.cond(ins.condition_code());
				self.branch2(c, ins.near_branch_target());
				return true;
			}
			Loop | Loope | Loopne => {
				let a = self.asz;
				let c = self.gget(RCX, a);
				let c = self.b.ins().iadd_imm_s(c, -1);
				let c = self.mask_w(c, a);
				let mut mm = m;
				if self.opts.amd && mm != Loop {
					// AMD: the last F2 or F3 prefix picks the condition
					if ins.has_repne_prefix() && !ins.has_repe_prefix() {
						mm = Loopne;
					} else if ins.has_repe_prefix() && !ins.has_repne_prefix() {
						mm = Loope;
					} else if ins.has_repe_prefix() && ins.has_repne_prefix() {
						// both present: no way to tell their order from iced; keep the opcode
					}
				}
				let nz = self.b.ins().icmp_imm_s(IntCC::NotEqual, c, 0);
				let take = match mm {
					Loope => {
						let z = self.flag(ZF);
						let z = self.b.ins().icmp_imm_s(IntCC::NotEqual, z, 0);
						self.b.ins().band(nz, z)
					}
					Loopne => {
						let z = self.flag(ZF);
						let z = self.b.ins().icmp_imm_s(IntCC::Equal, z, 0);
						self.b.ins().band(nz, z)
					}
					_ => nz,
				};
				self.gset(RCX, a, c);
				self.branch2(take, ins.near_branch_target());
				return true;
			}
			Jcxz | Jecxz | Jrcxz => {
				let c = self.gget(RCX, self.asz);
				let z = self.b.ins().icmp_imm_s(IntCC::Equal, c, 0);
				self.branch2(z, ins.near_branch_target());
				return true;
			}
			Jmp if matches!(ins.code(), Code::Jmp_ptr1616 | Code::Jmp_m1616 | Code::Jmp_ptr1632 | Code::Jmp_m1632) => return self.far_real_mode_op(),
			Jmp => {
				if is_near_rel(&ins) {
					let target = ins.near_branch_target();
					if self.opts.machine
						&& self.idx >= 1
						&& self.plan.blocks[self.cur_bb].insns[self.idx - 1].ins.mnemonic() == Sti
						&& (if self.is64() { canonical(target) } else { target <= self.cs_limit })
					{
						// Deliver pending IRQs at target right after the folded `sti; jmp` shadow.
						let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
						let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
						let irq_bb = self.b.create_block();
						let cont_bb = self.b.create_block();
						self.b.set_cold_block(irq_bb);
						self.b.ins().brif(irq_on, irq_bb, &[], cont_bb, &[]);
						let saved = self.flags;
						self.b.switch_to_block(irq_bb);
						let nv_irq = self.c(target);
						self.store_state(nv_irq);
						let two = self.b.ins().iconst(types::I32, 2);
						self.b.ins().return_(&[two]);
						self.flags = saved;
						self.b.switch_to_block(cont_bb);
					}
					self.goto_static(target);
				} else {
					let t = self.read_op(0);
					if self.opts.machine
						&& self.idx >= 1
						&& self.plan.blocks[self.cur_bb].insns[self.idx - 1].ins.mnemonic() == Sti
					{
						self.check_target(t);
						self.emit_sti_irq_exit(t);
						self.exit_to(t, None);
					} else {
						self.goto_dynamic(t);
					}
				}
				return true;
			}
			Call if matches!(ins.code(), Code::Call_ptr1616 | Code::Call_m1616 | Code::Call_ptr1632 | Code::Call_m1632) => return self.far_real_mode_op(),
			Call => {
				let size = (-ins.stack_pointer_increment()) as u64;
				let ret = self.c(self.next);
				let after_sti = self.opts.machine
					&& self.idx >= 1
					&& self.plan.blocks[self.cur_bb].insns[self.idx - 1].ins.mnemonic() == Sti;
				if is_near_rel(&ins) {
					let t = ins.near_branch_target();
					if (!self.is64() && t > self.cs_limit) || (self.is64() && !canonical(t)) {
						self.fault_now(GP);
						return true;
					}
					let sp = self.push_val(ret, size);
					self.commit_sp(sp);
					self.push_ras(ret, size);
					let tv = self.c(t);
					if after_sti {
						// Deliver pending IRQs at target right after the folded `sti; call` shadow.
						let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
						let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
						let irq_bb = self.b.create_block();
						let cont_bb = self.b.create_block();
						self.b.set_cold_block(irq_bb);
						self.b.ins().brif(irq_on, irq_bb, &[], cont_bb, &[]);
						let saved = self.flags;
						self.b.switch_to_block(irq_bb);
						self.store_state(tv);
						let two = self.b.ins().iconst(types::I32, 2);
						self.b.ins().return_(&[two]);
						self.flags = saved;
						self.b.switch_to_block(cont_bb);
					}
					self.exit_to(tv, Some(t));
				} else {
					let t = self.read_op(0);
					self.check_target(t);
					let sp = self.push_val(ret, size);
					self.commit_sp(sp);
					self.push_ras(ret, size);
					if after_sti {
						// Deliver pending IRQs at target right after the folded `sti; call` shadow.
						let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
						let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
						let irq_bb = self.b.create_block();
						let cont_bb = self.b.create_block();
						self.b.set_cold_block(irq_bb);
						self.b.ins().brif(irq_on, irq_bb, &[], cont_bb, &[]);
						let saved = self.flags;
						self.b.switch_to_block(irq_bb);
						self.store_state(t);
						let two = self.b.ins().iconst(types::I32, 2);
						self.b.ins().return_(&[two]);
						self.flags = saved;
						self.b.switch_to_block(cont_bb);
					}
					self.exit_to(t, None);
				}
				return true;
			}
			Ret => {
				let code = ins.code();
				let size = match code {
					Code::Retnw | Code::Retnw_imm16 => 2,
					Code::Retnd | Code::Retnd_imm16 => 4,
					_ => 8,
				};
				let (t, sp) = self.pop_val(size);
				self.check_target(t);
				let sp = if matches!(code, Code::Retnw_imm16 | Code::Retnd_imm16 | Code::Retnq_imm16) {
					let sb = self.stack_bits();
					let s = self.b.ins().iadd_imm_s(sp, ins.immediate16() as i64);
					self.mask_w(s, sb)
				} else {
					sp
				};
				self.commit_sp(sp);
				if self.opts.machine
					&& self.idx >= 1
					&& self.plan.blocks[self.cur_bb].insns[self.idx - 1].ins.mnemonic() == Sti
				{
					// Deliver pending IRQs at the return address right after the folded `sti; ret` shadow.
					let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
					let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
					let irq_bb = self.b.create_block();
					let cont_bb = self.b.create_block();
					self.b.set_cold_block(irq_bb);
					self.b.ins().brif(irq_on, irq_bb, &[], cont_bb, &[]);
					let saved = self.flags;
					self.b.switch_to_block(irq_bb);
					self.store_state(t);
					let two = self.b.ins().iconst(types::I32, 2);
					self.b.ins().return_(&[two]);
					self.flags = saved;
					self.b.switch_to_block(cont_bb);
				}
				self.exit_ret(t);
				return true;
			}
			Cpuid => { self.cpuid_op(); return false; }
			Rdmsr => { self.rdmsr_64_op(); return false; }
			Wrmsr => { self.wrmsr_64_op(); return false; }
			Push => {
				let size = (-ins.stack_pointer_increment()) as u64;
				let v = self.read_op(0);
				let sp = self.push_val(v, size);
				self.commit_sp(sp);
			}
			Pop if ins.op0_kind() == OpKind::Register
				&& matches!(ins.op0_register(), Register::ES | Register::DS | Register::FS | Register::GS) =>
			{
				let size = ins.stack_pointer_increment() as u64;
				let (v, sp) = self.pop_val(size);
				let sreg = seg_index(ins.op0_register());
				return self.load_seg_op(sreg, v, Some(sp));
			}
			Pop if ins.op0_kind() == OpKind::Register && ins.op0_register() == Register::SS => {
				return self.load_ss_real_mode(true);
			}
			Pop => {
				let size = ins.stack_pointer_increment() as u64;
				let (v, sp) = self.pop_val(size);
				if ins.op0_kind() == OpKind::Memory {
					// the destination address uses the incremented stack pointer
					let n = ins.memory_size().size();
					let a = self.mem_lin(n as u64, Some(sp));
					self.mem_write(a, n, v);
					self.commit_sp(sp);
				} else {
					self.commit_sp(sp);
					self.write_op(0, v);
				}
			}
			Pushf | Pushfd | Pushfq => {
				let size = (-ins.stack_pointer_increment()) as u64;
				self.materialize();
				let rf = self.b.use_var(self.rflags);
				// VM and RF read as zero; bit 1 is always set
				let v = self.b.ins().band_imm_s(rf, 0x003C_FFFF);
				let v = self.b.ins().bor_imm_s(v, 2);
				let sp = self.push_val(v, size);
				self.commit_sp(sp);
			}
			Popf | Popfd | Popfq => return self.popf_op(),
			Retf => return self.far_real_mode_op(),
			Int => return self.int_real_mode_op(),
			Iret | Iretd => return self.iret_real_mode_op(),
			Iretq => return self.iretq_64_op(),
			Hlt => return self.sti_hlt_pm_op(),
			Invlpg => return self.invlpg_pm_op(),
			Out => {
				match ins.code() {
					Code::Out_DX_AX => self.out_n_op(2),
					Code::Out_DX_EAX => self.out_n_op(4),
					_ => self.out_al_op(),
				}
				return false;
			}
			In => {
				match ins.code() {
					Code::In_AX_DX => self.in_n_op(2),
					Code::In_EAX_DX => self.in_n_op(4),
					_ => self.in_al_op(),
				}
				return false;
			}
			Xlatb => {
				let seg = seg_index(ins.memory_segment());
				let ea = self.ea(None);
				let lin = self.linear(seg, ea, 1);
				let v = self.mem_read(lin, 1);
				self.gset(RAX, 8, v);
			}
			Leave => {
				let size = match ins.code() {
					Code::Leavew => 2,
					Code::Leaved => 4,
					_ => 8,
				};
				let sb = self.stack_bits();
				let bp = self.gget(RBP, sb);
				let a = self.linear(SS, bp, size);
				let v = self.mem_read(a, size as usize);
				let nsp = self.b.ins().iadd_imm_s(bp, size as i64);
				let nsp = self.mask_w(nsp, sb);
				self.gset(RSP, sb, nsp);
				self.gset(RBP, size as u32 * 8, v);
			}
			Enter => {
				let size = match ins.code() {
					Code::Enterw_imm16_imm8 => 2u64,
					Code::Enterd_imm16_imm8 => 4u64,
					_ => 8u64,
				};
				let sb = self.stack_bits();
				let alloc = ins.immediate16() as i64;
				let bp = self.gget(RBP, size as u32 * 8);
				let frame_sp = self.push_val(bp, size);
				let nsp = if alloc != 0 {
					let t = self.b.ins().iadd_imm_s(frame_sp, -alloc);
					self.mask_w(t, sb)
				} else {
					frame_sp
				};
				self.commit_sp(nsp);
				self.gset(RBP, size as u32 * 8, frame_sp);
			}
			_ => unreachable!("vibe-jit: planned an unsupported instruction {m:?}"),
		}
		false
	}

	/// Exits with code 2 at `target` when `st.irq_pending != 0` right after a folded STI shadow.
	fn emit_sti_irq_exit(&mut self, target: Value) {
		let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
		let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
		let irq_bb = self.b.create_block();
		let cont_bb = self.b.create_block();
		self.b.set_cold_block(irq_bb);
		self.b.ins().brif(irq_on, irq_bb, &[], cont_bb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(irq_bb);
		self.store_state(target);
		let two = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[two]);
		self.flags = saved;
		self.b.switch_to_block(cont_bb);
	}

	/// Conditional branch at the end of the block.
	fn branch2(&mut self, take: Value, target: u64) {
		let after_sti = self.opts.machine
			&& self.idx >= 1
			&& self.plan.blocks[self.cur_bb].insns[self.idx - 1].ins.mnemonic() == Mnemonic::Sti;
		let target_ok = if self.is64() { canonical(target) } else { target <= self.cs_limit };
		let t_bb = if self.opts.loops { self.plan.find_bb(target) } else { None };
		let f_bb = if self.opts.loops { self.plan.find_bb(self.next) } else { None };
		// Hoist shared GPR and lazy-flag stores before brif when both arms exit externally
		// so each jcc block emits one epilogue instead of duplicating it across taken and fallthrough.
		let hoist = self.opts.link && !after_sti && target_ok && t_bb.is_none() && f_bb.is_none();
		if hoist {
			let dummy = self.c(0);
			self.store_state_mode(dummy, false);
		}
		let tb = self.b.create_block();
		let fb = self.b.create_block();
		if self.opts.loops {
			let t_back = t_bb.is_some_and(|d| d <= self.cur_bb);
			let f_back = f_bb.is_some_and(|d| d <= self.cur_bb);
			if t_back && !f_back {
				self.b.set_cold_block(fb);
			} else if f_back && !t_back {
				self.b.set_cold_block(tb);
			}
		}
		self.b.ins().brif(take, tb, &[], fb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(tb);
		if hoist {
			let tv = self.c(target);
			self.exit_to_stored(tv, Some(target));
		} else {
			if after_sti && target_ok {
				let tv = self.c(target);
				self.emit_sti_irq_exit(tv);
			}
			self.goto_static(target);
		}
		self.flags = saved;
		self.b.switch_to_block(fb);
		let next = self.next;
		if hoist {
			let nv = self.c(next);
			self.exit_to_stored(nv, Some(next));
		} else {
			if after_sti {
				let nv = self.c(next);
				self.emit_sti_irq_exit(nv);
			}
			if let Some(dst) = f_bb {
				self.internal_edge(dst);
			} else {
				let nv = self.c(next);
				self.exit_to(nv, Some(next));
			}
		}
	}

	fn alu2(&mut self) {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let w = self.op_bits(0);
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		if live == 0 && matches!(m, Cmp | Test) {
			// Dead compare/test: still touch any memory operand so faults stay precise.
			if self.ins.op0_kind() == OpKind::Memory {
				let _ = self.read_op(0);
			}
			if self.ins.op1_kind() == OpKind::Memory {
				let _ = self.read_op(1);
			}
			return;
		}
		let a = self.read_op(0);
		let b = self.read_op(1);
		let b = self.mask_w(b, w);
		let cin = if matches!(m, Adc | Sbb) { self.flag(CF) } else { self.c(0) };
		let raw = match m {
			Add | Adc => {
				let s = self.b.ins().iadd(a, b);
				if m == Adc { self.b.ins().iadd(s, cin) } else { s }
			}
			Sub | Sbb | Cmp => {
				let s = self.b.ins().isub(a, b);
				if m == Sbb { self.b.ins().isub(s, cin) } else { s }
			}
			And | Test => self.b.ins().band(a, b),
			Or => self.b.ins().bor(a, b),
			_ => self.b.ins().bxor(a, b),
		};
		let res = self.mask_w(raw, w);
		if !matches!(m, Cmp | Test) {
			self.write_op(0, res);
		}
		if live == 0 {
			return;
		}
		let op = match m {
			Add => lazy_op::ADD,
			Adc => lazy_op::ADC,
			Sub | Cmp => lazy_op::SUB,
			Sbb => lazy_op::SBB,
			_ => lazy_op::LOGIC,
		};
		self.flags = Flags::Pending(Pend { op, w, a, b, res, aux: cin });
	}

	fn alu1(&mut self) {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let w = self.op_bits(0);
		let a = self.read_op(0);
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		match m {
			Inc | Dec => {
				let raw = if m == Inc { self.b.ins().iadd_imm_s(a, 1) } else { self.b.ins().iadd_imm_s(a, -1) };
				let res = self.mask_w(raw, w);
				self.write_op(0, res);
				// INC/DEC never kill CF: if only CF (or nothing) is live, leave self.flags untouched
				// so any earlier CF producer remains intact with zero flag IR emitted here.
				if live & (F_PF | F_AF | F_ZF | F_SF | F_OF) != 0 {
					let cf = if live & F_CF == 0 { self.c(0) } else { self.flag(CF) };
					let one = self.c(1);
					let op = if m == Inc { lazy_op::INC } else { lazy_op::DEC };
					self.flags = Flags::Pending(Pend { op, w, a, b: one, res, aux: cf });
				}
			}
			Neg => {
				let raw = self.b.ins().ineg(a);
				let res = self.mask_w(raw, w);
				self.write_op(0, res);
				if live != 0 {
					let z = self.c(0);
					self.flags = Flags::Pending(Pend { op: lazy_op::SUB, w, a: z, b: a, res, aux: z });
				}
			}
			_ => {
				let r = self.b.ins().bnot(a);
				let r = self.mask_w(r, w);
				self.write_op(0, r);
			}
		}
	}

	fn rotate_carry_1(&mut self) {
		self.materialize();
		let w = self.op_bits(0);
		let v = self.read_op(0);
		let old_cf = self.flag(CF);
		let (res, new_cf, of) = if self.ins.mnemonic() == Mnemonic::Rcl {
			let ncf = self.bit(v, w - 1);
			let sh = self.b.ins().ishl_imm_s(v, 1);
			let o = self.b.ins().bor(sh, old_cf);
			let r = self.mask_w(o, w);
			let msb = self.bit(r, w - 1);
			let of = self.b.ins().bxor(ncf, msb);
			(r, ncf, of)
		} else {
			let ncf = self.bit(v, 0);
			let sh = self.b.ins().ushr_imm_s(v, 1);
			let cf_hi = self.b.ins().ishl_imm_s(old_cf, (w - 1) as i64);
			let r = self.b.ins().bor(sh, cf_hi);
			let msb = self.bit(r, w - 1);
			let next = self.bit(r, w - 2);
			let of = self.b.ins().bxor(msb, next);
			(r, ncf, of)
		};
		self.write_op(0, res);
		self.set_flag_bits(CF, new_cf);
		self.set_flag_bits(OF, of);
	}

	fn emit_pm_hle_step(&mut self, cb_id: u8) {
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		if rem != 0 {
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, rem);
			self.b.def_var(self.budget, bv);
		}
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, cb_id as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		let is_chain = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
		let chain_bb = self.b.create_block();
		let not_chain_bb = self.b.create_block();
		self.b.ins().brif(is_chain, chain_bb, &[], not_chain_bb, &[]);

		self.b.switch_to_block(chain_bb);
		if cb_id == CB_RUST_REPLACE {
			let new_rax = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RAX));
			self.b.def_var(self.regs[RAX], new_rax);
			let new_rdx = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RDX));
			self.b.def_var(self.regs[RDX], new_rdx);
		} else if cb_id == CB_GUEST_HLE {
			// Win32kHle::callback and decline() only mutate EAX, ECX, ESP, EBP, and EIP.
			let new_rax = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RAX));
			self.b.def_var(self.regs[RAX], new_rax);
			let new_rcx = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RCX));
			self.b.def_var(self.regs[RCX], new_rcx);
			let new_rbp = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RBP));
			self.b.def_var(self.regs[RBP], new_rbp);
		}
		let new_rsp = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RSP));
		self.b.def_var(self.regs[RSP], new_rsp);
		let new_rf = self.b.ins().load(types::I64, mf(), self.st, OFF_RFLAGS);
		self.b.def_var(self.rflags, new_rf);
		self.flags = Flags::Known;
		self.rflags_dirty = false;
		let new_ip = self.b.ins().load(types::I64, mf(), self.st, OFF_RIP);
		self.emit_jmp_cache_exit(new_ip, None);

		self.b.switch_to_block(not_chain_bb);
		let is_yield = self.b.ins().icmp_imm_s(IntCC::Equal, res, 2);
		let yield_bb = self.b.create_block();
		let fallback_bb = self.b.create_block();
		self.b.set_cold_block(fallback_bb);
		self.b.ins().brif(is_yield, yield_bb, &[], fallback_bb, &[]);

		self.b.switch_to_block(yield_bb);
		let code2 = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[code2]);

		self.b.switch_to_block(fallback_bb);
		if cb_id == CB_SYSEXIT_PM
			&& self.idx > 0
			&& self.plan.blocks[self.cur_bb].insns[self.idx - 1].ins.mnemonic() == Mnemonic::Sti
		{
			// Preserve the 1-instruction STI interrupt shadow if SYSEXIT falls back to the interpreter.
			let one = self.b.ins().iconst(types::I32, 1);
			self.b.ins().store(mf(), one, self.st, OFF_INHIBIT);
		}
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, 1);
		self.b.ins().store(mf(), bv, self.st, OFF_BUDGET);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);
	}

	/// Fast-exit for 32-bit CPL0 `sti; hlt` (folded in decode_bb). Sets `halted=true`,
	/// `inhibit=0`, `rip=after_hlt` via `CB_STI_HLT_PM` and yields code 2 so pending IRQs
	/// wake immediately without an `early:inhibit` interpreter step. Non-CPL0/VM86/real
	/// mode bails back to the interpreter at `hlt` with `inhibit=1`.
	fn sti_hlt_pm_op(&mut self) -> bool {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let if_bit = self.b.ins().band_imm_s(rf, FLAG_IF as i64);
		let if_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, if_bit, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let ok = self.b.ins().band(is_prot, not_v86);
		let ok = self.b.ins().band(ok, if_on);
		let ok = self.b.ins().band(ok, cpl0);
		let fast_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(ok, fast_bb, &[], bail_bb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(bail_bb);
		let one = self.b.ins().iconst(types::I32, 1);
		self.b.ins().store(mf(), one, self.st, OFF_INHIBIT);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ip);
		self.store_state(cur_ip);
		let code2 = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[code2]);
		self.flags = saved;
		self.b.switch_to_block(fast_bb);
		let nv = self.c(self.next);
		self.store_state(nv);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_STI_HLT_PM as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let _ = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let two = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[two]);
		true
	}


	/// Dedicated 32/64-bit CPL0 exit helper for `invlpg [mem]` (`0f 01 /7`).
	/// Keeps preceding NT kernel instructions inside compiled blocks instead of bailing with
	/// `BlockUnsupported`. Non-CPL0, VM86, real-mode, or failed decode bails back at `cur_ip`
	/// so the interpreter raises `#GP(0)` / `#UD` identically.
	fn invlpg_pm_op(&mut self) -> bool {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let ok = self.b.ins().band(is_prot, not_v86);
		let ok = self.b.ins().band(ok, cpl0);
		let fast_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		let done_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(ok, fast_bb, &[], bail_bb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(fast_bb);
		let cur_ip = self.c(self.ip);
		self.store_state(cur_ip);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_INVLPG_PM as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let rc = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let handled = self.b.inst_results(rc)[0];
		let is_ok = self.b.ins().icmp_imm_s(IntCC::NotEqual, handled, 0);
		self.b.ins().brif(is_ok, done_bb, &[], bail_bb, &[]);
		self.flags = saved;
		self.b.switch_to_block(done_bb);
		// Return 1 means CB_INVLPG_PM invalidated a non-code page across all covered slots
		// with jmp_gen unchanged; stay inside Jit::run instead of forcing a TrampCode2 exit.
		let is_inline = self.b.ins().icmp_imm_s(IntCC::Equal, handled, 1);
		let cont_bb = self.b.create_block();
		let exit2_bb = self.b.create_block();
		self.b.ins().brif(is_inline, cont_bb, &[], exit2_bb, &[]);
		self.b.switch_to_block(exit2_bb);
		let nv = self.c(self.next);
		self.b.ins().store(mf(), nv, self.st, OFF_RIP);
		let code2 = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[code2]);
		self.flags = saved;
		self.b.switch_to_block(cont_bb);
		let nv_c = self.c(self.next);
		self.exit_to(nv_c, Some(self.next));
		self.flags = saved;
		self.b.switch_to_block(bail_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip_b = self.c(self.ip);
		self.store_state(cur_ip_b);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);
		true
	}

	fn emit_bail_cur_ip(&mut self) {
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);
	}

	fn far_real_mode_op(&mut self) -> bool {
		if matches!(self.mode, 16 | 32)
			&& matches!(
				self.ins.code(),
				Code::Retfd | Code::Retfd_imm16 | Code::Jmp_ptr1632 | Code::Jmp_m1632 | Code::Call_ptr1632 | Code::Call_m1632
			)
		{
			// Route 16/32-bit RETFD and far 16:32 JMP/CALL through hle_pm_step(CB_FAR_PM) instead of bailing on decode.
			if self.opts.machine {
				self.emit_pm_hle_step(CB_FAR_PM);
			} else {
				self.emit_bail_cur_ip();
			}
			return true;
		}
		// Fast path for 16-bit real-mode and V86-mode far CALL/JMP/RETF (CR0.PE == 0 || RFLAGS.VM == 1).
		// Matches vibe-cpu/src/sysint.rs:43,234 (!protected() || v86()): CS.base = sel << 4, limit = 0xFFFF,
		// with no GDT/LDT lookup or CPL change. Protected mode dispatches via HELPER_HLE (CB_FAR_PM).
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let is_real = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let is_real_or_v86 = if self.mode == 16 {
			let is_v86 = self.b.ins().icmp_imm_s(IntCC::NotEqual, vm, 0);
			self.b.ins().bor(is_real, is_v86)
		} else {
			let is_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
			self.b.ins().band(is_real, is_v86)
		};
		let real_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(is_real_or_v86, real_bb, &[], bail_bb, &[]);

		let saved = self.flags;
		let saved_dirty = self.rflags_dirty;
		self.b.switch_to_block(bail_bb);
		if self.opts.machine {
			if self.mode == 16 {
				self.emit_pm_hle_step(CB_FAR_PM);
			} else {
				let is_v86 = self.b.ins().icmp_imm_s(IntCC::NotEqual, vm, 0);
				let pm_bb = self.b.create_block();
				let v86_bb = self.b.create_block();
				self.b.set_cold_block(v86_bb);
				self.b.ins().brif(is_v86, v86_bb, &[], pm_bb, &[]);

				self.b.switch_to_block(pm_bb);
				self.emit_pm_hle_step(CB_FAR_PM);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(v86_bb);
				self.emit_bail_cur_ip();
			}
		} else {
			self.emit_bail_cur_ip();
		}

		self.flags = saved;
		self.rflags_dirty = saved_dirty;
		self.b.switch_to_block(real_bb);
		let (new_ip, new_cs) = match self.ins.code() {
			Code::Retfw | Code::Retfw_imm16 => {
				let sb = self.stack_bits();
				let sp = self.gget(RSP, sb);
				let a0 = self.linear(SS, sp, 4);
				let ip = self.mem_read(a0, 2);
				let a1 = self.b.ins().iadd_imm_s(a0, 2);
				let cs = self.mem_read(a1, 2);
				let pop_bytes = 4i64 + if self.ins.code() == Code::Retfw_imm16 { self.ins.immediate16() as i64 } else { 0 };
				let nsp = self.b.ins().iadd_imm_s(sp, pop_bytes);
				let nsp = self.mask_w(nsp, sb);
				self.commit_sp(nsp);
				(ip, cs)
			}
			Code::Jmp_ptr1616 => {
				let ip = self.c(self.ins.far_branch16() as u64);
				let cs = self.c(self.ins.far_branch_selector() as u64);
				(ip, cs)
			}
			Code::Jmp_m1616 => {
				let seg = seg_index(self.ins.memory_segment());
				let ea = self.ea(None);
				let lin = self.linear(seg, ea, 4);
				let ip = self.mem_read(lin, 2);
				let a1 = self.b.ins().iadd_imm_s(lin, 2);
				let cs = self.mem_read(a1, 2);
				(ip, cs)
			}
			Code::Call_ptr1616 => {
				let ip = self.c(self.ins.far_branch16() as u64);
				let cs = self.c(self.ins.far_branch_selector() as u64);
				let old_cs = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SEG_SEL + (CS * 2) as i32);
				let sp1 = self.push_val(old_cs, 2);
				let ret_ip = self.c(self.next & 0xFFFF);
				let sp2 = self.push_val_at(sp1, ret_ip, 2);
				self.commit_sp(sp2);
				(ip, cs)
			}
			Code::Call_m1616 => {
				let seg = seg_index(self.ins.memory_segment());
				let ea = self.ea(None);
				let lin = self.linear(seg, ea, 4);
				let ip = self.mem_read(lin, 2);
				let a1 = self.b.ins().iadd_imm_s(lin, 2);
				let cs = self.mem_read(a1, 2);
				let old_cs = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SEG_SEL + (CS * 2) as i32);
				let sp1 = self.push_val(old_cs, 2);
				let ret_ip = self.c(self.next & 0xFFFF);
				let sp2 = self.push_val_at(sp1, ret_ip, 2);
				self.commit_sp(sp2);
				(ip, cs)
			}
			_ => unreachable!(),
		};
		let cs16 = self.b.ins().ireduce(types::I16, new_cs);
		self.b.ins().store(mf(), cs16, self.st, OFF_SEG_SEL + (CS * 2) as i32);
		let new_base = self.b.ins().ishl_imm_s(new_cs, 4);
		self.b.ins().store(mf(), new_base, self.st, off_seg_base(CS));
		self.clear_ras();
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		if rem != 0 {
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, rem);
			self.b.def_var(self.budget, bv);
		}
		if self.opts.machine {
			self.store_state_mode(new_ip, false);
			self.emit_jmp_cache_exit(new_ip, None);
		} else {
			self.store_state(new_ip);
			let zero = self.b.ins().iconst(types::I32, 0);
			self.b.ins().return_(&[zero]);
		}
		true
	}

	fn int_real_mode_op(&mut self) -> bool {
		if self.mode == 32 {
			if self.opts.machine {
				self.emit_pm_hle_step(CB_INT_PM);
			} else {
				self.emit_bail_cur_ip();
			}
			return true;
		}
		// Fast path for 16-bit real-mode INT imm8 (CR0.PE == 0 && RFLAGS.VM == 0 && RFLAGS.TF == 0).
		// In machine mode, protected mode routes through hle_pm_step(CB_INT_PM) to avoid TrampCode3
		// and evict_jmp_cache (e.g. Win95 INT 30h at 0x3e0); VM/TF/faults still return code 3.
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let rf_guard = self.b.use_var(self.rflags);
		let vm_tf = self.b.ins().band_imm_s(rf_guard, (FLAG_VM | FLAG_TF) as i64);
		let blocked = self.b.ins().bor(pe, vm_tf);
		let is_real = self.b.ins().icmp_imm_s(IntCC::Equal, blocked, 0);
		let real_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(is_real, real_bb, &[], bail_bb, &[]);

		let saved = self.flags;
		let saved_dirty = self.rflags_dirty;
		self.b.switch_to_block(bail_bb);
		if self.opts.machine {
			self.emit_pm_hle_step(CB_INT_PM);
		} else {
			let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, back);
			self.b.def_var(self.budget, bv);
			let cur_ip = self.c(self.ins.ip());
			self.store_state(cur_ip);
			let code3 = self.b.ins().iconst(types::I32, 3);
			self.b.ins().return_(&[code3]);
		}

		self.flags = saved;
		self.rflags_dirty = saved_dirty;
		self.b.switch_to_block(real_bb);
		self.materialize();
		let old_rf = self.b.use_var(self.rflags);
		let ivt_addr = self.c((self.ins.immediate8() as u64) * 4);
		let ent = self.mem_read(ivt_addr, 4);
		let new_ip = self.b.ins().band_imm_s(ent, 0xFFFF);
		let new_cs = self.b.ins().ushr_imm_s(ent, 16);
		let new_cs = self.b.ins().band_imm_s(new_cs, 0xFFFF);
		if self.ins.immediate8() == 0x28 {
			// Match vibe-cpu sysint.rs: when IF=1 and IVT[0x28] points to IRET (0xCF),
			// bail to the interpreter so it sets cpu.sys.halted = true cleanly.
			let if_bit = self.b.ins().band_imm_s(old_rf, FLAG_IF as i64);
			let if_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, if_bit, 0);
			let chk_bb = self.b.create_block();
			let push_bb = self.b.create_block();
			let halt_bb = self.b.create_block();
			self.b.set_cold_block(halt_bb);
			self.b.ins().brif(if_on, chk_bb, &[], push_bb, &[]);

			self.b.switch_to_block(chk_bb);
			let tgt_base = self.b.ins().ishl_imm_s(new_cs, 4);
			let tgt = self.b.ins().iadd(tgt_base, new_ip);
			let first = self.mem_read(tgt, 1);
			let is_iret = self.b.ins().icmp_imm_s(IntCC::Equal, first, 0xCF);
			self.b.ins().brif(is_iret, halt_bb, &[], push_bb, &[]);

			let saved_int_flags = self.flags;
			let saved_int_dirty = self.rflags_dirty;
			self.b.switch_to_block(halt_bb);
			if self.opts.machine {
				// Unhooked real-mode INT 28h with IF=1: ask hle_cb to either dispatch a pending
				// PIC IRQ directly in-JIT (res == 1), halt cleanly at next_ip (res == 2), or
				// decline back to the interpreter (res == 0).
				let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
				if rem != 0 {
					let bv = self.b.use_var(self.budget);
					let bv = self.b.ins().iadd_imm_s(bv, rem);
					self.b.def_var(self.budget, bv);
				}
				let next_ip = self.c(self.next & 0xFFFF);
				self.store_state(next_ip);
				let f = self.sym(RELOC_HELPER, HELPER_HLE);
				let id_v = self.b.ins().iconst(types::I32, 0x28);
				let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
				let res = self.b.inst_results(call)[0];
				let is_irq = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
				let irq_bb = self.b.create_block();
				let not_irq_bb = self.b.create_block();
				self.b.ins().brif(is_irq, irq_bb, &[], not_irq_bb, &[]);

				self.b.switch_to_block(irq_bb);
				let new_rsp = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RSP));
				self.b.def_var(self.regs[RSP], new_rsp);
				let new_rf = self.b.ins().load(types::I64, mf(), self.st, OFF_RFLAGS);
				self.b.def_var(self.rflags, new_rf);
				self.flags = Flags::Known;
				self.rflags_dirty = false;
				let irq_ip = self.b.ins().load(types::I64, mf(), self.st, OFF_RIP);
				self.emit_jmp_cache_exit(irq_ip, None);

				self.b.switch_to_block(not_irq_bb);
				let is_halt = self.b.ins().icmp_imm_s(IntCC::Equal, res, 2);
				let done_halt_bb = self.b.create_block();
				let fallback_bb = self.b.create_block();
				self.b.set_cold_block(fallback_bb);
				self.b.ins().brif(is_halt, done_halt_bb, &[], fallback_bb, &[]);

				self.b.switch_to_block(done_halt_bb);
				let code2 = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[code2]);

				self.b.switch_to_block(fallback_bb);
				let bv = self.b.use_var(self.budget);
				let bv = self.b.ins().iadd_imm_s(bv, 1);
				self.b.ins().store(mf(), bv, self.st, OFF_BUDGET);
				let cur_ip = self.c(self.ins.ip());
				self.b.ins().store(mf(), cur_ip, self.st, OFF_RIP);
				let code3 = self.b.ins().iconst(types::I32, 3);
				self.b.ins().return_(&[code3]);
			} else {
				let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
				let bv = self.b.use_var(self.budget);
				let bv = self.b.ins().iadd_imm_s(bv, back);
				self.b.def_var(self.budget, bv);
				let cur_ip = self.c(self.ins.ip());
				self.store_state(cur_ip);
				let code3 = self.b.ins().iconst(types::I32, 3);
				self.b.ins().return_(&[code3]);
			}

			self.flags = saved_int_flags;
			self.rflags_dirty = saved_int_dirty;
			self.b.switch_to_block(push_bb);
		}
		let old_cs = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SEG_SEL + (CS * 2) as i32);
		let fl16 = self.b.ins().band_imm_s(old_rf, 0xFFFF);
		let sp1 = self.push_val(fl16, 2);
		let sp2 = self.push_val_at(sp1, old_cs, 2);
		let ret_ip = self.c(self.next & 0xFFFF);
		let sp3 = self.push_val_at(sp2, ret_ip, 2);
		self.commit_sp(sp3);
		let new_rf = self.b.ins().band_imm_s(old_rf, !((FLAG_IF | FLAG_TF | FLAG_AC) as i64));
		self.set_rflags(new_rf);
		let cs16 = self.b.ins().ireduce(types::I16, new_cs);
		self.b.ins().store(mf(), cs16, self.st, OFF_SEG_SEL + (CS * 2) as i32);
		let new_base = self.b.ins().ishl_imm_s(new_cs, 4);
		self.b.ins().store(mf(), new_base, self.st, off_seg_base(CS));
		self.clear_ras();
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		if rem != 0 {
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, rem);
			self.b.def_var(self.budget, bv);
		}
		// INT imm8 clears IF and TF, so chaining directly through jmp_cache is safe.
		if self.opts.machine {
			self.store_state_mode(new_ip, false);
			self.emit_jmp_cache_exit(new_ip, None);
		} else {
			self.store_state(new_ip);
			let zero = self.b.ins().iconst(types::I32, 0);
			self.b.ins().return_(&[zero]);
		}
		true
	}

	fn iret_real_mode_op(&mut self) -> bool {
		if matches!(self.mode, 32 | 64) {
			if self.opts.machine {
				self.emit_pm_hle_step(CB_IRET_PM);
			} else {
				self.emit_bail_cur_ip();
			}
			return true;
		}
		// Fast path for 16-bit IRETW in real mode (CR0.PE == 0 && VM == 0) or V86 mode with IOPL == 3
		// (when TF == 0). Matches vibe-cpu/src/sysint.rs:536-577 while preserving IOPL in V86 mode.
		// In machine mode, yield with code 2 (Exit::Budget) only when IF rises 0->1 or TF becomes 1
		// so pending IRQs/traps deliver immediately; otherwise chain directly through jmp_cache.
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let rf_guard = self.b.use_var(self.rflags);
		let tf = self.b.ins().band_imm_s(rf_guard, FLAG_TF as i64);
		let no_tf = self.b.ins().icmp_imm_s(IntCC::Equal, tf, 0);
		let vm = self.b.ins().band_imm_s(rf_guard, FLAG_VM as i64);
		let pe_vm = self.b.ins().bor(pe, vm);
		let is_real = self.b.ins().icmp_imm_s(IntCC::Equal, pe_vm, 0);
		let mode_ok = if self.mode == 16 {
			let vm_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, vm, 0);
			let iopl = self.b.ins().band_imm_s(rf_guard, 0x3000);
			let iopl3 = self.b.ins().icmp_imm_s(IntCC::Equal, iopl, 0x3000);
			let v86_ok = self.b.ins().band(vm_on, iopl3);
			self.b.ins().bor(is_real, v86_ok)
		} else {
			is_real
		};
		let fast_ok = self.b.ins().band(mode_ok, no_tf);
		let real_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(fast_ok, real_bb, &[], bail_bb, &[]);

		let saved = self.flags;
		self.b.switch_to_block(bail_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved;
		self.b.switch_to_block(real_bb);
		self.materialize();
		let rf = self.b.use_var(self.rflags);
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		let a0 = self.linear(SS, sp, 6);
		let new_ip = self.mem_read(a0, 2);
		let a1 = self.b.ins().iadd_imm_s(a0, 2);
		let new_cs = self.mem_read(a1, 2);
		let a2 = self.b.ins().iadd_imm_s(a0, 4);
		let fl = self.mem_read(a2, 2);
		let nsp = self.b.ins().iadd_imm_s(sp, 6);
		let nsp = self.mask_w(nsp, sb);
		self.commit_sp(nsp);
		let (keep, fl16) = if self.mode == 16 {
			let vm_now = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
			let is_v86 = self.b.ins().icmp_imm_s(IntCC::NotEqual, vm_now, 0);
			let k_real = self.c(!(0xFFFFu64));
			let k_v86 = self.c(!(0xFFFFu64) | 0x3000);
			let k_mask = self.b.ins().select(is_v86, k_v86, k_real);
			let f_real = self.c(0x7FD5);
			let f_v86 = self.c(0x4FD5);
			let f_mask = self.b.ins().select(is_v86, f_v86, f_real);
			(self.b.ins().band(rf, k_mask), self.b.ins().band(fl, f_mask))
		} else {
			(self.b.ins().band_imm_s(rf, !(0xFFFFi64)), self.b.ins().band_imm_s(fl, 0x7FD5))
		};
		let new_rf = self.b.ins().bor(keep, fl16);
		let new_rf = self.b.ins().bor_imm_s(new_rf, 2);
		self.set_rflags(new_rf);
		let cs16 = self.b.ins().ireduce(types::I16, new_cs);
		self.b.ins().store(mf(), cs16, self.st, OFF_SEG_SEL + (CS * 2) as i32);
		let new_base = self.b.ins().ishl_imm_s(new_cs, 4);
		self.b.ins().store(mf(), new_base, self.st, off_seg_base(CS));
		self.clear_ras();
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		if rem != 0 {
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, rem);
			self.b.def_var(self.budget, bv);
		}
		if self.opts.machine {
			let tf_bit = self.b.ins().band_imm_s(new_rf, FLAG_TF as i64);
			let tf_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, tf_bit, 0);
			let old_if = self.b.ins().band_imm_s(rf, FLAG_IF as i64);
			let new_if = self.b.ins().band_imm_s(new_rf, FLAG_IF as i64);
			let old_if0 = self.b.ins().icmp_imm_s(IntCC::Equal, old_if, 0);
			let new_if1 = self.b.ins().icmp_imm_s(IntCC::NotEqual, new_if, 0);
			let if_rose = self.b.ins().band(old_if0, new_if1);
			let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
			let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
			let if_rose_irq = self.b.ins().band(if_rose, irq_on);
			let need_yield = self.b.ins().bor(tf_on, if_rose_irq);
			let yield_bb = self.b.create_block();
			let chain_bb = self.b.create_block();
			self.b.set_cold_block(yield_bb);
			self.b.ins().brif(need_yield, yield_bb, &[], chain_bb, &[]);

			let saved = self.flags;
			self.b.switch_to_block(yield_bb);
			self.store_state(new_ip);
			let code2 = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[code2]);

			self.flags = saved;
			self.b.switch_to_block(chain_bb);
			self.store_state_mode(new_ip, false);
			self.emit_jmp_cache_exit(new_ip, None);
		} else {
			self.store_state(new_ip);
			let zero = self.b.ins().iconst(types::I32, 0);
			self.b.ins().return_(&[zero]);
		}
		true
	}

	/// Runs XSAVE/XSAVEOPT/XSAVEC/XRSTOR/FXSAVE/FXRSTOR through `HELPER_HLE(CB_XSAVE)`
	/// so NT SwapContext stays inside compiled blocks instead of exiting to the interpreter.
	fn xsave_op(&mut self) -> bool {
		if !self.opts.machine {
			self.emit_bail_cur_ip();
			return true;
		}
		// Match vibe-cpu::fpu::exec fault ordering (#UD on missing OSXSAVE, then #NM on CR0.TS)
		// inline so expected lazy-FPU #NM traps exit with code 1 (TrampFault) instead of calling
		// HELPER_HLE(CB_XSAVE), returning code 3 (TrampCode3), and calling evict_jmp_cache(st).
		if matches!(
			self.ins.mnemonic(),
			Mnemonic::Xsave
				| Mnemonic::Xsave64
				| Mnemonic::Xsaveopt
				| Mnemonic::Xsaveopt64
				| Mnemonic::Xsavec
				| Mnemonic::Xsavec64
				| Mnemonic::Xsaves
				| Mnemonic::Xsaves64
				| Mnemonic::Xrstor
				| Mnemonic::Xrstor64
				| Mnemonic::Xrstors
				| Mnemonic::Xrstors64
		) {
			let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
			let osxs = self.b.ins().band_imm_s(cr4, CR4_OSXSAVE as i64);
			let has_osxs = self.b.ins().icmp_imm_s(IntCC::NotEqual, osxs, 0);
			self.check(has_osxs, UD);
		}
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let ts = self.b.ins().band_imm_s(cr0, CR0_TS as i64);
		let no_ts = self.b.ins().icmp_imm_s(IntCC::Equal, ts, 0);
		self.check(no_ts, NM);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_XSAVE as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		let is_ok = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
		let cont_bb = self.b.create_block();
		let slow_bb = self.b.create_block();
		self.b.set_cold_block(slow_bb);
		self.b.ins().brif(is_ok, cont_bb, &[], slow_bb, &[]);

		self.b.switch_to_block(slow_bb);
		let is_exit = self.b.ins().icmp_imm_s(IntCC::Equal, res, 2);
		let exit_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(exit_bb);
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(is_exit, exit_bb, &[], bail_bb, &[]);

		self.b.switch_to_block(exit_bb);
		let zero = self.b.ins().iconst(types::I32, 0);
		self.b.ins().return_(&[zero]);

		self.b.switch_to_block(bail_bb);
		self.emit_bail_cur_ip();

		self.b.switch_to_block(cont_bb);
		false
	}

	/// Fast path for CPL0 null-selector `LLDT r16` (hot in NT `SwapContext`);
	/// non-null descriptors, real/V86 mode, and CPL != 0 bail cleanly to the interpreter.
	fn lldt_op(&mut self) -> bool {
		if !self.opts.machine {
			let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, back);
			self.b.def_var(self.budget, bv);
			let cur_ip = self.c(self.ip);
			self.store_state(cur_ip);
			let code3 = self.b.ins().iconst(types::I32, 3);
			self.b.ins().return_(&[code3]);
			return true;
		}
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let raw = self.read_op(0);
		let sel = self.b.ins().band_imm_s(raw, 0xFFFF);
		let idx = self.b.ins().band_imm_s(sel, 0xFFFC);
		let is_null = self.b.ins().icmp_imm_s(IntCC::Equal, idx, 0);
		let ok = self.b.ins().band(is_prot, not_v86);
		let ok = self.b.ins().band(ok, cpl0);
		let ok = self.b.ins().band(ok, is_null);
		let fast_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(ok, fast_bb, &[], bail_bb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(bail_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ip);
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);
		self.flags = saved;
		self.b.switch_to_block(fast_bb);
		self.b.ins().store(mf(), sel, self.st, OFF_SCRATCH);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_LLDT_NULL as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let _ = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		false
	}

	/// Fast path for 32-bit CPL0 forward `REP INSW` / `REP OUTSW` (halaacpi.dll
	/// READ_PORT_BUFFER_USHORT / WRITE_PORT_BUFFER_USHORT, 100% of win2k cold BlockUnsupported).
	/// Bails cleanly to the interpreter on non-CPL0, VM86/TF, DF=1, segment override, or fault.
	fn rep_iow_op(&mut self, is_out: bool) -> bool {
		if !self.opts.machine || self.mode != 32 || self.asz != 32 {
			let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, back);
			self.b.def_var(self.budget, bv);
			let cur_ip = self.c(self.ip);
			self.store_state(cur_ip);
			let code3 = self.b.ins().iconst(types::I32, 3);
			self.b.ins().return_(&[code3]);
			return true;
		}
		let rf = self.b.use_var(self.rflags);
		let ptr_reg = if is_out { RSI } else { RDI };
		let cx = self.b.use_var(self.regs[RCX]);
		let dx = self.b.use_var(self.regs[RDX]);
		let ptr = self.b.use_var(self.regs[ptr_reg]);
		self.b.ins().store(mf(), rf, self.st, OFF_RFLAGS);
		self.b.ins().store(mf(), cx, self.st, off_gpr(RCX));
		self.b.ins().store(mf(), dx, self.st, off_gpr(RDX));
		self.b.ins().store(mf(), ptr, self.st, off_gpr(ptr_reg));
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id = if is_out { CB_REP_OUTSW } else { CB_REP_INSW };
		let id_v = self.b.ins().iconst(types::I32, id as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		let ncx = self.b.ins().load(types::I64, mf(), self.st, off_gpr(RCX));
		let nptr = self.b.ins().load(types::I64, mf(), self.st, off_gpr(ptr_reg));
		self.b.def_var(self.regs[RCX], ncx);
		self.b.def_var(self.regs[ptr_reg], nptr);
		let done = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, 0);
		let cont_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(done, cont_bb, &[], bail_bb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(bail_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ip);
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);
		self.flags = saved;
		self.b.switch_to_block(cont_bb);
		false
	}

	/// Fast path for 32-bit CPL0 GDT available-TSS `LTR r16` (hot in NT `SwapContext`);
	/// non-32-bit mode, LDT/null/busy selectors, and faults bail cleanly to the interpreter.
	fn ltr_op(&mut self) -> bool {
		if !self.opts.machine || self.mode != 32 {
			let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, back);
			self.b.def_var(self.budget, bv);
			let cur_ip = self.c(self.ip);
			self.store_state(cur_ip);
			let code3 = self.b.ins().iconst(types::I32, 3);
			self.b.ins().return_(&[code3]);
			return true;
		}
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let raw = self.read_op(0);
		let sel = self.b.ins().band_imm_s(raw, 0xFFFF);
		let idx = self.b.ins().band_imm_s(sel, 0xFFFC);
		let not_null = self.b.ins().icmp_imm_s(IntCC::NotEqual, idx, 0);
		let ti = self.b.ins().band_imm_s(sel, 4);
		let is_gdt = self.b.ins().icmp_imm_s(IntCC::Equal, ti, 0);
		let ok = self.b.ins().band(is_prot, not_v86);
		let ok = self.b.ins().band(ok, cpl0);
		let ok = self.b.ins().band(ok, not_null);
		let ok = self.b.ins().band(ok, is_gdt);
		let fast_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(ok, fast_bb, &[], bail_bb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(bail_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ip);
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);
		self.flags = saved;
		self.b.switch_to_block(fast_bb);
		self.b.ins().store(mf(), sel, self.st, OFF_SCRATCH);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_LTR as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		let done = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, 0);
		let cont_bb = self.b.create_block();
		self.b.ins().brif(done, cont_bb, &[], bail_bb, &[]);
		self.flags = saved;
		self.b.switch_to_block(cont_bb);
		false
	}

	/// Inline CPUID via `HELPER_HLE(CB_CPUID)` so guest feature/topology probes stay inside
	/// compiled blocks instead of exiting to the interpreter (CPL 0 and CPL 3, modes 16/32/64).
	fn cpuid_op(&mut self) {
		let rax = self.b.use_var(self.regs[RAX]);
		let rcx = self.b.use_var(self.regs[RCX]);
		self.b.ins().store(mf(), rax, self.st, off_gpr(RAX));
		self.b.ins().store(mf(), rcx, self.st, off_gpr(RCX));
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_CPUID as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let _ = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		for &r in &[RAX, RBX, RCX, RDX] {
			let v = self.b.ins().load(types::I64, mf(), self.st, off_gpr(r));
			self.b.def_var(self.regs[r], v);
		}
	}

	/// Inline 64-bit RDMSR for MSRs mirrored directly in `JitState` (SYSCALL/SYSRET MSRs,
	/// FS/GS bases, KERNEL_GS_BASE, and u32 TSC_AUX). Other MSR indices fall back to the interpreter.
	fn rdmsr_64_op(&mut self) {
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		self.check(cpl0, GP);
		let idx = self.gget(RCX, 32);
		let miss_bb = self.b.create_block();
		let hit_bb = self.b.create_block();
		self.b.append_block_param(hit_bb, types::I64);
		self.b.set_cold_block(miss_bb);

		// IA32_MCG_CAP (0x179) is read-only 0 in vibe-cpu/src/sysmisc.rs; NT 11 reads it
		// during PatchGuard/MCheck paths (avoiding TrampCode3 evict_jmp_cache wipes).
		let mcg_bb = self.b.create_block();
		let after_mcg_bb = self.b.create_block();
		let is_mcg = self.b.ins().icmp_imm_s(IntCC::Equal, idx, 0x179);
		self.b.ins().brif(is_mcg, mcg_bb, &[], after_mcg_bb, &[]);
		self.b.switch_to_block(mcg_bb);
		let z64 = self.c(0);
		self.b.ins().jump(hit_bb, &[BlockArg::Value(z64)]);
		self.b.switch_to_block(after_mcg_bb);

		let msrs: &[(i64, i32, bool)] = &[
			(0xC000_0080, OFF_EFER, false),
			(0xC000_0081, OFF_STAR, false),
			(0xC000_0082, OFF_LSTAR, false),
			(0xC000_0083, OFF_CSTAR, false),
			(0xC000_0084, OFF_SFMASK, false),
			(0xC000_0100, off_seg_base(FS), false),
			(0xC000_0101, off_seg_base(GS), false),
			(0xC000_0102, OFF_KERNEL_GS_BASE, false),
			// JitState::tsc_aux is u32; use uload32 so RDX receives 0 instead of adjacent fields.
			(0xC000_0103, OFF_TSC_AUX, true),
		];
		for &(msr, off, is_u32) in msrs {
			let match_bb = self.b.create_block();
			let next_bb = self.b.create_block();
			let eq = self.b.ins().icmp_imm_s(IntCC::Equal, idx, msr);
			self.b.ins().brif(eq, match_bb, &[], next_bb, &[]);
			self.b.switch_to_block(match_bb);
			let val = if is_u32 {
				self.b.ins().uload32(mf(), self.st, off)
			} else {
				self.b.ins().load(types::I64, mf(), self.st, off)
			};
			self.b.ins().jump(hit_bb, &[BlockArg::Value(val)]);
			self.b.switch_to_block(next_bb);
		}
		self.b.ins().jump(miss_bb, &[]);

		let saved_flags = self.flags;
		self.b.switch_to_block(miss_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved_flags;
		self.b.switch_to_block(hit_bb);
		let val = self.b.block_params(hit_bb)[0];
		let lo = self.b.ins().band_imm_s(val, 0xFFFF_FFFF);
		let hi = self.b.ins().ushr_imm_s(val, 32);
		self.gset(RAX, 32, lo);
		self.gset(RDX, 32, hi);
	}

	/// Inline 64-bit WRMSR for IA32_FS_BASE (0xC000_0100), IA32_GS_BASE (0xC000_0101), and
	/// IA32_KERNEL_GS_BASE (0xC000_0102) with canonical #GP(0) checks. All three fields are
	/// written back to `cpu` on exit in `machine.rs:3230-3232`. Other MSRs fall back to interp.
	fn wrmsr_64_op(&mut self) {
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		self.check(cpl0, GP);
		let idx = self.gget(RCX, 32);
		let lo = self.gget(RAX, 32);
		let hi = self.gget(RDX, 32);
		let hi_sh = self.b.ins().ishl_imm_s(hi, 32);
		let val = self.b.ins().bor(lo, hi_sh);
		let miss_bb = self.b.create_block();
		let hit_bb = self.b.create_block();
		let done_bb = self.b.create_block();
		self.b.set_cold_block(miss_bb);

		// IA32_PRED_CMD (0x49, IBPB) is a no-op in vibe-cpu/src/sysmisc.rs:788; NT 10/11
		// issues it on every kernel entry/context switch. Handling it inline avoids
		// TrampCode3 and evict_jmp_cache(st) wipes without flushing FS/GS bases.
		let pred_bb = self.b.create_block();
		let after_pred_bb = self.b.create_block();
		let is_pred = self.b.ins().icmp_imm_s(IntCC::Equal, idx, 0x49);
		self.b.ins().brif(is_pred, pred_bb, &[], after_pred_bb, &[]);
		self.b.switch_to_block(pred_bb);
		self.b.ins().jump(done_bb, &[]);
		self.b.switch_to_block(after_pred_bb);

		let msrs: &[(i64, i32)] = &[
			(0xC000_0100, off_seg_base(FS)),
			(0xC000_0101, off_seg_base(GS)),
			(0xC000_0102, OFF_KERNEL_GS_BASE),
		];
		for &(msr, off) in msrs {
			let match_bb = self.b.create_block();
			let next_bb = self.b.create_block();
			let eq = self.b.ins().icmp_imm_s(IntCC::Equal, idx, msr);
			self.b.ins().brif(eq, match_bb, &[], next_bb, &[]);
			self.b.switch_to_block(match_bb);
			let top = self.b.ins().sshr_imm_s(val, 47);
			let top0 = self.b.ins().icmp_imm_s(IntCC::Equal, top, 0);
			let top1 = self.b.ins().icmp_imm_s(IntCC::Equal, top, -1);
			let canon = self.b.ins().bor(top0, top1);
			self.check(canon, GP);
			self.b.ins().store(mf(), val, self.st, off);
			self.b.ins().jump(hit_bb, &[]);
			self.b.switch_to_block(next_bb);
		}
		self.b.ins().jump(miss_bb, &[]);

		let saved_flags = self.flags;
		self.b.switch_to_block(miss_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved_flags;
		self.b.switch_to_block(hit_bb);
		self.fs_base = None;
		self.gs_base = None;
		self.invalidate_tlb_seg(FS);
		self.invalidate_tlb_seg(GS);
		self.b.ins().jump(done_bb, &[]);

		self.flags = saved_flags;
		self.b.switch_to_block(done_bb);
	}

	/// Inline 64-bit IRETQ fast path for same-selector CPL 0 returns (e.g. NT 5.2 x64
	/// interrupt/DPC exits with CS/SS unchanged). Falls back to `CB_IRET_PM` for ring 0->3
	/// transitions, selector changes, non-canonical targets, or VM/TF/NT frames.
	fn iretq_64_op(&mut self) -> bool {
		if !self.opts.machine {
			self.emit_bail_cur_ip();
			return true;
		}
		self.materialize();
		let rf = self.b.use_var(self.rflags);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let vm_tf_nt = self.b.ins().band_imm_s(rf, (FLAG_VM | FLAG_TF | FLAG_NT) as i64);
		let flags_ok = self.b.ins().icmp_imm_s(IntCC::Equal, vm_tf_nt, 0);
		let pre_ok = self.b.ins().band(cpl0, flags_ok);
		let read_bb = self.b.create_block();
		let slow_bb = self.b.create_block();
		let fast_bb = self.b.create_block();
		self.b.set_cold_block(slow_bb);
		self.b.ins().brif(pre_ok, read_bb, &[], slow_bb, &[]);

		let saved_flags = self.flags;
		self.b.switch_to_block(slow_bb);
		self.emit_pm_hle_step(CB_IRET_PM);

		self.flags = saved_flags;
		self.b.switch_to_block(read_bb);
		// Read the entire 5-qword frame before mutating RSP or RFLAGS so any #PF or slow-path
		// fallback preserves architectural state exactly.
		let sp = self.gget(RSP, 64);
		let new_ip = self.mem_read(sp, 8);
		let a1 = self.b.ins().iadd_imm_s(sp, 8);
		let new_cs = self.mem_read(a1, 8);
		let a2 = self.b.ins().iadd_imm_s(sp, 16);
		let frame_rf = self.mem_read(a2, 8);
		let a3 = self.b.ins().iadd_imm_s(sp, 24);
		let new_sp = self.mem_read(a3, 8);
		let a4 = self.b.ins().iadd_imm_s(sp, 32);
		let new_ss = self.mem_read(a4, 8);

		let top = self.b.ins().sshr_imm_s(new_ip, 47);
		let top0 = self.b.ins().icmp_imm_s(IntCC::Equal, top, 0);
		let top1 = self.b.ins().icmp_imm_s(IntCC::Equal, top, -1);
		let canon = self.b.ins().bor(top0, top1);
		let cur_cs = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SEG_SEL + (CS * 2) as i32);
		let new_cs16 = self.b.ins().band_imm_s(new_cs, 0xFFFF);
		let cs_same = self.b.ins().icmp(IntCC::Equal, new_cs16, cur_cs);
		let cur_ss = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SEG_SEL + (SS * 2) as i32);
		let new_ss16 = self.b.ins().band_imm_s(new_ss, 0xFFFF);
		let ss_same = self.b.ins().icmp(IntCC::Equal, new_ss16, cur_ss);
		let f_tf_nt = self.b.ins().band_imm_s(frame_rf, (FLAG_TF | FLAG_NT) as i64);
		let f_ok = self.b.ins().icmp_imm_s(IntCC::Equal, f_tf_nt, 0);
		let ok = self.b.ins().band(canon, cs_same);
		let ok = self.b.ins().band(ok, ss_same);
		let ok = self.b.ins().band(ok, f_ok);
		self.b.ins().brif(ok, fast_bb, &[], slow_bb, &[]);

		self.flags = saved_flags;
		self.b.switch_to_block(fast_bb);
		self.commit_sp(new_sp);
		let keep = self.b.ins().band_imm_s(rf, !IRETQ_CPL0_MASK);
		let masked = self.b.ins().band_imm_s(frame_rf, IRETQ_CPL0_MASK);
		let new_rf = self.b.ins().bor(keep, masked);
		let new_rf = self.b.ins().bor_imm_s(new_rf, 2);
		self.set_rflags(new_rf);
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		if rem != 0 {
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, rem);
			self.b.def_var(self.budget, bv);
		}
		let old_if = self.b.ins().band_imm_s(rf, FLAG_IF as i64);
		let new_if = self.b.ins().band_imm_s(new_rf, FLAG_IF as i64);
		let old_if0 = self.b.ins().icmp_imm_s(IntCC::Equal, old_if, 0);
		let new_if1 = self.b.ins().icmp_imm_s(IntCC::NotEqual, new_if, 0);
		let if_rose = self.b.ins().band(old_if0, new_if1);
		let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
		let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
		let need_yield = self.b.ins().band(if_rose, irq_on);
		let yield_bb = self.b.create_block();
		let chain_bb = self.b.create_block();
		self.b.set_cold_block(yield_bb);
		self.b.ins().brif(need_yield, yield_bb, &[], chain_bb, &[]);

		self.b.switch_to_block(yield_bb);
		self.store_state(new_ip);
		let code2 = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[code2]);

		self.b.switch_to_block(chain_bb);
		self.store_state_mode(new_ip, false);
		self.emit_jmp_cache_exit(new_ip, None);
		true
	}

	fn shift(&mut self) {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let w = self.op_bits(0);
		let cmask = if w == 64 { 0x3F } else { 0x1F };
		let static_cnt = if self.ins.op1_kind() == OpKind::Immediate8 { Some(self.ins.immediate8() as u64 & cmask) } else { None };
		if static_cnt == Some(0) {
			// a count of zero changes nothing, but a 32-bit register is still written and a
			// memory operand is still read (and can fault)
			let v = self.read_op(0);
			if self.ins.op0_kind() == OpKind::Register && w == 32 {
				self.write_op(0, v);
			}
			return;
		}
		let v = self.read_op(0);
		let cnt = match static_cnt {
			Some(c) => self.c(c),
			None => {
				let c = self.gget(RCX, 8);
				self.b.ins().band_imm_s(c, cmask as i64)
			}
		};
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		let dead_flags = if matches!(m, Rol | Ror) { live & (F_CF | F_OF) == 0 } else { live == 0 };
		if dead_flags {
			let mk = mask(w);
			let wv = self.c(w as u64);
			let r = match m {
				Rol | Ror => {
					let c = self.b.ins().band_imm_s(cnt, (w - 1) as i64);
					if w == 64 {
						if m == Rol { self.b.ins().rotl(v, c) } else { self.b.ins().rotr(v, c) }
					} else {
						let back = self.b.ins().isub(wv, c);
						let (x, y) = if m == Rol {
							(self.b.ins().ishl(v, c), self.b.ins().ushr(v, back))
						} else {
							(self.b.ins().ushr(v, c), self.b.ins().ishl(v, back))
						};
						let r = self.b.ins().bor(x, y);
						self.b.ins().band_imm_s(r, mk as i64)
					}
				}
				Shl | Sal => {
					let r0 = self.b.ins().ishl(v, cnt);
					self.b.ins().band_imm_s(r0, mk as i64)
				}
				Shr => self.b.ins().ushr(v, cnt),
				_ => {
					let sv = self.sext(v, w);
					let r = self.b.ins().sshr(sv, cnt);
					self.b.ins().band_imm_s(r, mk as i64)
				}
			};
			if static_cnt.is_none() {
				if self.ins.op0_kind() == OpKind::Memory {
					let saved_w = self.tlb_cache_w.clone();
					let saved_r = self.tlb_cache_r.clone();
					let saved_seg = self.seg_cache;
					let zero = self.b.ins().icmp_imm_s(IntCC::Equal, cnt, 0);
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, r);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
					self.tlb_cache_w = saved_w;
					self.tlb_cache_r = saved_r;
					self.seg_cache = saved_seg;
				} else {
					let r = if matches!(m, Rol | Ror) && w < 64 {
						let zero = self.b.ins().icmp_imm_s(IntCC::Equal, cnt, 0);
						self.b.ins().select(zero, v, r)
					} else {
						r
					};
					self.write_op(0, r);
				}
			} else {
				self.write_op(0, r);
			}
			return;
		}
		// old flags are needed for ROL/ROR (CF/OF only) and for a zero count from CL
		if matches!(m, Rol | Ror) || static_cnt.is_none() {
			self.materialize();
		}
		let mk = mask(w);
		let wv = self.c(w as u64);
		let (res, newf, fmask) = match m {
			Rol | Ror => {
				let c = self.b.ins().band_imm_s(cnt, (w - 1) as i64);
				let r = if w == 64 {
					if m == Rol { self.b.ins().rotl(v, c) } else { self.b.ins().rotr(v, c) }
				} else {
					let back = self.b.ins().isub(wv, c);
					let (x, y) = if m == Rol {
						(self.b.ins().ishl(v, c), self.b.ins().ushr(v, back))
					} else {
						(self.b.ins().ushr(v, c), self.b.ins().ishl(v, back))
					};
					let r = self.b.ins().bor(x, y);
					self.b.ins().band_imm_s(r, mk as i64)
				};
				let msb = self.bit(r, w - 1);
				let (cf, of) = if m == Rol {
					let cf = self.b.ins().band_imm_s(r, 1);
					(cf, self.b.ins().bxor(msb, cf))
				} else {
					let nb = self.bit(r, w - 2);
					(msb, self.b.ins().bxor(msb, nb))
				};
				let ofs = self.b.ins().ishl_imm_s(of, 11);
				let f = self.b.ins().bor(cf, ofs);
				(r, f, CF | OF)
			}
			Shl | Sal => {
				let r0 = self.b.ins().ishl(v, cnt);
				let r = self.b.ins().band_imm_s(r0, mk as i64);
				let cf = if w < 64 {
					self.bit(r0, w)
				} else {
					let back = self.b.ins().isub(wv, cnt);
					let s = self.b.ins().ushr(v, back);
					self.b.ins().band_imm_s(s, 1)
				};
				let msb = self.bit(r, w - 1);
				let of = self.b.ins().bxor(msb, cf);
				let (pf, zf) = (self.pf_of(r), self.zf_of(r));
				let z = self.c(0);
				let f = self.pack(cf, pf, z, zf, msb, of);
				(r, f, ARITH)
			}
			Shr => {
				let r = self.b.ins().ushr(v, cnt);
				let c1 = self.b.ins().iadd_imm_s(cnt, -1);
				let s = self.b.ins().ushr(v, c1);
				let cf = self.b.ins().band_imm_s(s, 1);
				let of = self.bit(v, w - 1);
				let (pf, zf, sf) = (self.pf_of(r), self.zf_of(r), self.sf_of(r, w));
				let z = self.c(0);
				let f = self.pack(cf, pf, z, zf, sf, of);
				(r, f, ARITH)
			}
			_ => {
				let sv = self.sext(v, w);
				let r = self.b.ins().sshr(sv, cnt);
				let r = self.b.ins().band_imm_s(r, mk as i64);
				let c1 = self.b.ins().iadd_imm_s(cnt, -1);
				let s = self.b.ins().sshr(sv, c1);
				let cf = self.b.ins().band_imm_s(s, 1);
				let (pf, zf, sf) = (self.pf_of(r), self.zf_of(r), self.sf_of(r, w));
				let z = self.c(0);
				let f = self.pack(cf, pf, z, zf, sf, z);
				(r, f, ARITH)
			}
		};
		match static_cnt {
			Some(_) => {
				self.write_op(0, res);
				if fmask == ARITH {
					self.set_arith(newf);
				} else {
					let rf = self.b.use_var(self.rflags);
					let rf = self.b.ins().band_imm_s(rf, !fmask as i64);
					let rf = self.b.ins().bor(rf, newf);
					self.set_rflags(rf);
				}
			}
			None => {
				let zero = self.b.ins().icmp_imm_s(IntCC::Equal, cnt, 0);
				if self.ins.op0_kind() == OpKind::Memory {
					// a zero count reads the operand but does not write it back
					let saved_w = self.tlb_cache_w.clone();
					let saved_r = self.tlb_cache_r.clone();
					let saved_seg = self.seg_cache;
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, res);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
					self.tlb_cache_w = saved_w;
					self.tlb_cache_r = saved_r;
					self.seg_cache = saved_seg;
				} else {
					let r = self.b.ins().select(zero, v, res);
					self.write_op(0, r);
				}
				let rf = self.b.use_var(self.rflags);
				let keep = self.b.ins().band_imm_s(rf, !fmask as i64);
				let merged = self.b.ins().bor(keep, newf);
				let rf = self.b.ins().select(zero, rf, merged);
				self.set_rflags(rf);
				self.flags = Flags::Known;
			}
		}
	}

	fn mul(&mut self) {
		let ins = self.ins;
		let signed = ins.mnemonic() == Mnemonic::Imul;
		let live = self.plan.blocks[self.cur_bb].live_after[self.idx];
		if signed && ins.op_count() > 1 {
			let w = self.op_bits(0);
			let (a, b) = if ins.op_count() == 2 {
				(self.read_op(0), self.read_op(1))
			} else {
				let a = self.read_op(1);
				let b = self.c(ins.immediate(2) & mask(w));
				(a, b)
			};
			if live == 0 {
				let p = self.b.ins().imul(a, b);
				let r = self.mask_w(p, w);
				self.write_op(0, r);
				return;
			}
			let (r, ov) = self.smul(a, b, w);
			self.write_op(0, r);
			let (pf, zf, sf) = (self.pf_of(r), self.zf_of(r), self.sf_of(r, w));
			let z = self.c(0);
			let f = self.pack(ov, pf, z, zf, sf, ov);
			self.set_arith(f);
			return;
		}
		let w = self.op_bits(0);
		let src = self.read_op(0);
		let a = self.gget(RAX, w);
		let mk = mask(w);
		let (lo, hi, ov) = if w == 64 {
			let lo = self.b.ins().imul(a, src);
			let hi = if signed { self.b.ins().smulhi(a, src) } else { self.b.ins().umulhi(a, src) };
			let ov = if signed {
				let s = self.b.ins().sshr_imm_s(lo, 63);
				self.b.ins().icmp(IntCC::NotEqual, hi, s)
			} else {
				self.b.ins().icmp_imm_s(IntCC::NotEqual, hi, 0)
			};
			(lo, hi, self.b2i(ov))
		} else {
			let (x, y) = if signed { (self.sext(a, w), self.sext(src, w)) } else { (a, src) };
			let p = self.b.ins().imul(x, y);
			let lo = self.b.ins().band_imm_s(p, mk as i64);
			let h = if signed { self.b.ins().sshr_imm_s(p, w as i64) } else { self.b.ins().ushr_imm_s(p, w as i64) };
			let hi = self.b.ins().band_imm_s(h, mk as i64);
			let ov = if signed {
				let sl = self.sext(lo, w);
				self.b.ins().icmp(IntCC::NotEqual, p, sl)
			} else {
				self.b.ins().icmp_imm_s(IntCC::NotEqual, hi, 0)
			};
			(lo, hi, self.b2i(ov))
		};
		if w == 8 {
			let h = self.b.ins().ishl_imm_s(hi, 8);
			let ax = self.b.ins().bor(h, lo);
			self.gset(RAX, 16, ax);
		} else {
			self.gset(RAX, w, lo);
			self.gset(RDX, w, hi);
		}
		if live != 0 {
			let (pf, zf, sf) = (self.pf_of(lo), self.zf_of(lo), self.sf_of(lo, w));
			let z = self.c(0);
			let f = self.pack(ov, pf, z, zf, sf, ov);
			self.set_arith(f);
		}
	}

	/// Signed w-bit multiply: (low w bits, overflow 0/1).
	fn smul(&mut self, a: Value, b: Value, w: u32) -> (Value, Value) {
		if w == 64 {
			let lo = self.b.ins().imul(a, b);
			let hi = self.b.ins().smulhi(a, b);
			let s = self.b.ins().sshr_imm_s(lo, 63);
			let ov = self.b.ins().icmp(IntCC::NotEqual, hi, s);
			return (lo, self.b2i(ov));
		}
		let (x, y) = (self.sext(a, w), self.sext(b, w));
		let p = self.b.ins().imul(x, y);
		let lo = self.mask_w(p, w);
		let sl = self.sext(lo, w);
		let ov = self.b.ins().icmp(IntCC::NotEqual, p, sl);
		(lo, self.b2i(ov))
	}

	fn div(&mut self) {
		let signed = self.ins.mnemonic() == Mnemonic::Idiv;
		let w = self.op_bits(0);
		let src = self.read_op(0);
		if w == 64 {
			let a = self.gget(RAX, 64);
			let d = self.gget(RDX, 64);
			self.b.ins().store(mf(), a, self.st, OFF_SCRATCH);
			self.b.ins().store(mf(), d, self.st, OFF_SCRATCH + 8);
			self.b.ins().store(mf(), src, self.st, OFF_SCRATCH + 16);
			let f = self.sym(RELOC_HELPER, HELPER_DIV64);
			let s = self.b.ins().iconst(types::I32, signed as i64);
			let div_sig = lazy_sig(&mut self.div_sig, self.b, make_div_sig);
			let call = self.b.ins().call_indirect(div_sig, f, &[self.st, s]);
			let r = self.b.inst_results(call)[0];
			let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
			self.check(ok, DE);
			let q = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
			let rem = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH + 8);
			self.gset(RAX, 64, q);
			self.gset(RDX, 64, rem);
			return;
		}
		let nz = self.b.ins().icmp_imm_s(IntCC::NotEqual, src, 0);
		self.check(nz, DE);
		let mk = mask(w);
		let (nlo, nhi) = if w == 8 {
			let ax = self.gget(RAX, 16);
			let lo = self.b.ins().band_imm_s(ax, 0xFF);
			let hi = self.b.ins().ushr_imm_s(ax, 8);
			(lo, hi)
		} else {
			(self.gget(RAX, w), self.gget(RDX, w))
		};
		let h = self.b.ins().ishl_imm_s(nhi, w as i64);
		let n = self.b.ins().bor(h, nlo);
		let (q, r) = if !signed {
			let q = self.b.ins().udiv(n, src);
			let r = self.b.ins().urem(n, src);
			let ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, q, mk as i64);
			self.check(ok, DE);
			(q, r)
		} else {
			let sn = self.sext(n, 2 * w);
			let sd = self.sext(src, w);
			// sdiv traps on i64::MIN / -1; divide by 1 there and negate instead
			let m1 = self.b.ins().icmp_imm_s(IntCC::Equal, sd, -1);
			let one = self.c(1);
			let safe = self.b.ins().select(m1, one, sd);
			let q0 = self.b.ins().sdiv(sn, safe);
			let r0 = self.b.ins().srem(sn, safe);
			let neg = self.b.ins().ineg(sn);
			let q = self.b.ins().select(m1, neg, q0);
			let z = self.c(0);
			let r = self.b.ins().select(m1, z, r0);
			let lim = 1i64 << (w - 1);
			let lo_ok = self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, q, -lim);
			let hi_ok = self.b.ins().icmp_imm_s(IntCC::SignedLessThan, q, lim);
			let ok = self.b.ins().band(lo_ok, hi_ok);
			self.check(ok, DE);
			(self.b.ins().band_imm_s(q, mk as i64), self.b.ins().band_imm_s(r, mk as i64))
		};
		if w == 8 {
			let rh = self.b.ins().ishl_imm_s(r, 8);
			let ax = self.b.ins().bor(rh, q);
			self.gset(RAX, 16, ax);
		} else {
			self.gset(RAX, w, q);
			self.gset(RDX, w, r);
		}
	}

	fn cmpxchg_wide(&mut self, wide: bool) {
		if wide {
			let off = self.ea(None);
			let aligned = self.b.ins().band_imm_s(off, 15);
			let ok = self.b.ins().icmp_imm_s(IntCC::Equal, aligned, 0);
			self.check(ok, GP);
			let a = self.mem_lin(16, None);
			let (lo, hi) = self.mem_read_16(a);
			let rax = self.gget(RAX, 64);
			let rdx = self.gget(RDX, 64);
			let eq_lo = self.b.ins().icmp(IntCC::Equal, rax, lo);
			let eq_hi = self.b.ins().icmp(IntCC::Equal, rdx, hi);
			let eq = self.b.ins().band(eq_lo, eq_hi);
			let rbx = self.gget(RBX, 64);
			let rcx = self.gget(RCX, 64);
			let wlo = self.b.ins().select(eq, rbx, lo);
			let whi = self.b.ins().select(eq, rcx, hi);
			// The locked cycle always writes (new value on match, old value on mismatch).
			self.mem_write_block(a, 8, &[wlo, whi]);
			let nrax = self.b.ins().select(eq, rax, lo);
			let nrdx = self.b.ins().select(eq, rdx, hi);
			self.gset(RAX, 64, nrax);
			self.gset(RDX, 64, nrdx);
			if self.plan.blocks[self.cur_bb].live_after[self.idx] & F_ZF != 0 {
				self.materialize();
				let zf = self.b2i(eq);
				self.set_flag_bits(ZF, zf);
			}
		} else {
			let a = self.mem_lin(8, None);
			let mem = self.mem_read(a, 8);
			let lo = self.mask_w(mem, 32);
			let hi = self.b.ins().ushr_imm_s(mem, 32);
			let eax = self.gget(RAX, 32);
			let edx = self.gget(RDX, 32);
			let eq_lo = self.b.ins().icmp(IntCC::Equal, eax, lo);
			let eq_hi = self.b.ins().icmp(IntCC::Equal, edx, hi);
			let eq = self.b.ins().band(eq_lo, eq_hi);
			let ebx = self.gget(RBX, 32);
			let ecx = self.gget(RCX, 32);
			let ecx_hi = self.b.ins().ishl_imm_s(ecx, 32);
			let repl = self.b.ins().bor(ecx_hi, ebx);
			let wval = self.b.ins().select(eq, repl, mem);
			self.mem_write(a, 8, wval);
			let old_rax = self.b.use_var(self.regs[RAX]);
			let old_rdx = self.b.use_var(self.regs[RDX]);
			let nrax = self.b.ins().select(eq, old_rax, lo);
			let nrdx = self.b.ins().select(eq, old_rdx, hi);
			self.b.def_var(self.regs[RAX], nrax);
			self.b.def_var(self.regs[RDX], nrdx);
			if self.plan.blocks[self.cur_bb].live_after[self.idx] & F_ZF != 0 {
				self.materialize();
				let zf = self.b2i(eq);
				self.set_flag_bits(ZF, zf);
			}
		}
	}

	fn bmi(&mut self) {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let w = self.op_bits(0);
		let mk = mask(w);
		let z = self.c(0);
		match m {
			Andn => {
				let a = self.read_op(1);
				let b = self.read_op(2);
				let na = self.b.ins().bnot(a);
				let r = self.b.ins().band(na, b);
				let r = if w < 64 { self.b.ins().band_imm_s(r, mk as i64) } else { r };
				self.write_op(0, r);
				if self.plan.blocks[self.cur_bb].live_after[self.idx] != 0 {
					self.flags = Flags::Pending(Pend { op: lazy_op::LOGIC, w, a, b, res: r, aux: z });
				}
			}
			Bextr => {
				let src = self.read_op(1);
				let ctl = self.read_op(2);
				let start = self.b.ins().band_imm_s(ctl, 0xFF);
				let len = self.b.ins().ushr_imm_s(ctl, 8);
				let len = self.b.ins().band_imm_s(len, 0xFF);
				let s_ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThan, start, 64);
				let shifted = self.b.ins().ushr(src, start);
				let shifted = self.b.ins().select(s_ok, shifted, z);
				let l_ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThan, len, 64);
				let one = self.c(1);
				let shl = self.b.ins().ishl(one, len);
				let lm = self.b.ins().iadd_imm_s(shl, -1);
				let all = self.c(u64::MAX);
				let lm = self.b.ins().select(l_ok, lm, all);
				let r = self.b.ins().band(shifted, lm);
				let r = if w < 64 { self.b.ins().band_imm_s(r, mk as i64) } else { r };
				self.write_op(0, r);
				if self.plan.blocks[self.cur_bb].live_after[self.idx] != 0 {
					let zf = self.zf_of(r);
					let f = self.b.ins().ishl_imm_s(zf, 6);
					self.set_arith(f);
				}
			}
			Blsi | Blsmsk | Blsr => {
				let s = self.read_op(1);
				let r = match m {
					Blsi => {
						let neg = self.b.ins().ineg(s);
						self.b.ins().band(neg, s)
					}
					Blsmsk => {
						let m1 = self.b.ins().iadd_imm_s(s, -1);
						self.b.ins().bxor(m1, s)
					}
					_ => {
						let m1 = self.b.ins().iadd_imm_s(s, -1);
						self.b.ins().band(m1, s)
					}
				};
				let r = if w < 64 { self.b.ins().band_imm_s(r, mk as i64) } else { r };
				self.write_op(0, r);
				if self.plan.blocks[self.cur_bb].live_after[self.idx] != 0 {
					let cf_c = if m == Blsi {
						self.b.ins().icmp_imm_s(IntCC::NotEqual, s, 0)
					} else {
						self.b.ins().icmp_imm_s(IntCC::Equal, s, 0)
					};
					let cf = self.b2i(cf_c);
					let zf = self.zf_of(r);
					let sf = self.sf_of(r, w);
					let f = self.pack(cf, z, z, zf, sf, z);
					self.set_arith(f);
				}
			}
			Bzhi => {
				let s = self.read_op(1);
				let n = self.read_op(2);
				let n = self.b.ins().band_imm_s(n, 0xFF);
				let lt = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThan, n, w as i64);
				let one = self.c(1);
				let sh = self.b.ins().ishl(one, n);
				let m = self.b.ins().iadd_imm_s(sh, -1);
				let masked = self.b.ins().band(s, m);
				let r = self.b.ins().select(lt, masked, s);
				self.write_op(0, r);
				if self.plan.blocks[self.cur_bb].live_after[self.idx] != 0 {
					let cf = self.b.ins().select(lt, z, one);
					let zf = self.zf_of(r);
					let sf = self.sf_of(r, w);
					let f = self.pack(cf, z, z, zf, sf, z);
					self.set_arith(f);
				}
			}
			Mulx => {
				let s = self.read_op(2);
				let d = self.gget(RDX, w);
				let (lo, hi) = if w == 64 {
					(self.b.ins().imul(d, s), self.b.ins().umulhi(d, s))
				} else {
					let p = self.b.ins().imul(d, s);
					let lo = self.mask_w(p, 32);
					let hi = self.b.ins().ushr_imm_s(p, 32);
					(lo, hi)
				};
				self.write_op(1, lo);
				self.write_op(0, hi);
			}
			Pdep | Pext => {
				let s = self.read_op(1);
				let msk = self.read_op(2);
				let f = self.sym(RELOC_HELPER, HELPER_PDEP_PEXT);
				let is_pext = self.b.ins().iconst(types::I32, (m == Pext) as i64);
				let pdep_sig = lazy_sig(&mut self.pdep_sig, self.b, make_pdep_sig);
				let call = self.b.ins().call_indirect(pdep_sig, f, &[s, msk, is_pext]);
				let r = self.b.inst_results(call)[0];
				self.write_op(0, r);
			}
			Rorx => {
				let s = self.read_op(1);
				let c = (self.ins.immediate(2) as u32) & (w - 1);
				let r = if c == 0 {
					s
				} else if w == 64 {
					self.b.ins().rotr_imm_s(s, c as i64)
				} else {
					let a = self.b.ins().ushr_imm_s(s, c as i64);
					let b = self.b.ins().ishl_imm_s(s, (w - c) as i64);
					let r = self.b.ins().bor(a, b);
					self.b.ins().band_imm_s(r, mk as i64)
				};
				self.write_op(0, r);
			}
			Sarx | Shlx | Shrx => {
				let s = self.read_op(1);
				let c = self.read_op(2);
				let c = self.b.ins().band_imm_s(c, (w - 1) as i64);
				let r = match m {
					Shlx => self.b.ins().ishl(s, c),
					Shrx => self.b.ins().ushr(s, c),
					_ => {
						let sv = self.sext(s, w);
						self.b.ins().sshr(sv, c)
					}
				};
				let r = if w < 64 { self.b.ins().band_imm_s(r, mk as i64) } else { r };
				self.write_op(0, r);
			}
			_ => {
				// ADCX / ADOX
				let fl = if m == Adcx { CF } else { OF };
				let cin = self.flag(fl);
				let a = self.read_op(0);
				let b = self.read_op(1);
				let (r, cout) = if w < 64 {
					let s = self.b.ins().iadd(a, b);
					let s = self.b.ins().iadd(s, cin);
					let r = self.b.ins().band_imm_s(s, mk as i64);
					let c = self.bit(s, w);
					(r, c)
				} else {
					let s1 = self.b.ins().iadd(a, b);
					let c1 = self.b.ins().icmp(IntCC::UnsignedLessThan, s1, a);
					let r = self.b.ins().iadd(s1, cin);
					let c2 = self.b.ins().icmp(IntCC::UnsignedLessThan, r, s1);
					let c = self.b.ins().bor(c1, c2);
					(r, self.b2i(c))
				};
				self.write_op(0, r);
				let fbit = if m == Adcx { F_CF } else { F_OF };
				if self.plan.blocks[self.cur_bb].live_after[self.idx] & fbit != 0 {
					self.materialize();
					self.set_flag_bits(fl, cout);
				}
			}
		}
	}

	fn crc32(&mut self) {
		let n = (self.op_bits(1) / 8) as i64;
		let src = self.read_op(1);
		let crc = self.read_op(0);
		let crc32 = self.b.ins().ireduce(types::I32, crc);
		let nv = self.b.ins().iconst(types::I32, n);
		let f = self.sym(RELOC_HELPER, HELPER_CRC32);
		let crc32_sig = lazy_sig(&mut self.crc32_sig, self.b, make_crc32_sig);
		let call = self.b.ins().call_indirect(crc32_sig, f, &[crc32, src, nv]);
		let r = self.b.inst_results(call)[0];
		let r64 = self.b.ins().uextend(types::I64, r);
		let dst = reg_loc(self.ins.op_register(0)).0;
		self.gset(dst, 32, r64);
	}

	fn swapgs(&mut self) {
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let ok = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		self.check(ok, GP);
		let gs = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(GS));
		let kgs = self.b.ins().load(types::I64, mf(), self.st, OFF_KERNEL_GS_BASE);
		self.b.ins().store(mf(), kgs, self.st, off_seg_base(GS));
		self.b.ins().store(mf(), gs, self.st, OFF_KERNEL_GS_BASE);
		self.gs_base = Some(kgs);
		self.invalidate_tlb_seg(GS);
	}

	/// Inline 64-bit SYSCALL matching `vibe-cpu/src/sysmisc.rs`. Always exits with code 2
	/// (`Exit::Budget`) after committing state so `machine.rs` switches `TlbSlot` to CPL 0.
	fn syscall_64(&mut self) {
		let efer = self.b.ins().load(types::I64, mf(), self.st, OFF_EFER);
		let req_efer = (EFER_SCE | EFER_LMA) as i64;
		let efer_bits = self.b.ins().band_imm_s(efer, req_efer);
		let efer_ok = self.b.ins().icmp_imm_s(IntCC::Equal, efer_bits, req_efer);
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let pe_ok = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_vm = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let ud_ok = self.b.ins().band(efer_ok, pe_ok);
		let ud_ok = self.b.ins().band(ud_ok, not_vm);
		self.check(ud_ok, UD);

		let target = self.b.ins().load(types::I64, mf(), self.st, OFF_LSTAR);
		let top = self.b.ins().sshr_imm_s(target, 47);
		let top0 = self.b.ins().icmp_imm_s(IntCC::Equal, top, 0);
		let top1 = self.b.ins().icmp_imm_s(IntCC::Equal, top, -1);
		let canon = self.b.ins().bor(top0, top1);
		self.check(canon, GP);

		self.materialize();
		let flags = self.b.use_var(self.rflags);
		let star = self.b.ins().load(types::I64, mf(), self.st, OFF_STAR);
		let fmask = self.b.ins().load(types::I64, mf(), self.st, OFF_SFMASK);
		let kcs64 = self.b.ins().ushr_imm_s(star, 32);
		let kcs64 = self.b.ins().band_imm_s(kcs64, 0xFFFC);
		let kcs16 = self.b.ins().ireduce(types::I16, kcs64);
		let kss16 = self.b.ins().iadd_imm_s(kcs16, 8);

		let next_ip = self.c(self.next);
		self.b.def_var(self.regs[RCX], next_ip);
		let r11 = self.b.ins().band_imm_s(flags, !(FLAG_RF as i64));
		self.b.def_var(self.regs[11], r11);
		let not_fmask = self.b.ins().bnot(fmask);
		let new_flags = self.b.ins().band(r11, not_fmask);
		let new_flags = self.b.ins().bor_imm_s(new_flags, 2);
		self.set_rflags(new_flags);
		self.flags = Flags::Known;

		let z32 = self.b.ins().iconst(types::I32, 0);
		let z64 = self.c(0);
		let max32 = self.b.ins().iconst(types::I32, -1);
		self.b.ins().store(mf(), z32, self.st, OFF_CPL);
		self.b.ins().store(mf(), kss16, self.st, OFF_SEG_SEL + (SS * 2) as i32);
		self.b.ins().store(mf(), z64, self.st, off_seg_base(SS));
		self.b.ins().store(mf(), max32, self.st, off_seg_limit(SS));
		self.b.ins().store(mf(), kcs16, self.st, OFF_SEG_SEL + (CS * 2) as i32);
		self.b.ins().store(mf(), z64, self.st, off_seg_base(CS));
		self.b.ins().store(mf(), max32, self.st, off_seg_limit(CS));

		self.emit_cpl64_chain_or_exit(target);
	}

	/// Swaps active/peer ring-0<->ring-3 TLB slots inside Jit::run for 64-bit SYSCALL/SYSRETQ
	/// so ring transitions stay chained in compiled code instead of returning code 2.
	fn emit_cpl64_chain_or_exit(&mut self, target: Value) {
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		if rem != 0 {
			let bv = self.b.use_var(self.budget);
			let bv = self.b.ins().iadd_imm_s(bv, rem);
			self.b.def_var(self.budget, bv);
		}
		self.store_state(target);
		if !self.opts.machine {
			let code = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[code]);
			return;
		}
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_SWAP_CPL64 as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		let is_chain = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
		let chain_bb = self.b.create_block();
		let exit_bb = self.b.create_block();
		self.b.set_cold_block(exit_bb);
		self.b.ins().brif(is_chain, chain_bb, &[], exit_bb, &[]);

		self.b.switch_to_block(exit_bb);
		let code2 = self.b.ins().iconst(types::I32, 2);
		self.b.ins().return_(&[code2]);

		self.b.switch_to_block(chain_bb);
		self.emit_jmp_cache_exit(target, None);
	}

	/// Inline 64-bit SYSRET (REX.W) matching `vibe-cpu/src/sysmisc.rs`. Chains across the
	/// ring-0/ring-3 peer TLB slot when available, else exits with code 2 (`Exit::Budget`).
	fn sysret_64(&mut self) {
		let efer = self.b.ins().load(types::I64, mf(), self.st, OFF_EFER);
		let sce = self.b.ins().band_imm_s(efer, EFER_SCE as i64);
		let sce_ok = self.b.ins().icmp_imm_s(IntCC::NotEqual, sce, 0);
		self.check(sce_ok, UD);

		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl_ok = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		self.check(cpl_ok, GP);

		let rcx = self.b.use_var(self.regs[RCX]);
		let top = self.b.ins().sshr_imm_s(rcx, 47);
		let top0 = self.b.ins().icmp_imm_s(IntCC::Equal, top, 0);
		let top1 = self.b.ins().icmp_imm_s(IntCC::Equal, top, -1);
		let canon = self.b.ins().bor(top0, top1);
		self.check(canon, GP);

		let star = self.b.ins().load(types::I64, mf(), self.st, OFF_STAR);
		let base64 = self.b.ins().ushr_imm_s(star, 48);
		let base16 = self.b.ins().ireduce(types::I16, base64);
		let uss16 = self.b.ins().iadd_imm_s(base16, 8);
		let uss16 = self.b.ins().bor_imm_s(uss16, 3);
		let ucs16 = self.b.ins().iadd_imm_s(base16, 16);
		let ucs16 = self.b.ins().bor_imm_s(ucs16, 3);

		let r11 = self.b.use_var(self.regs[11]);
		let new_flags = self.b.ins().band_imm_s(r11, 0x3C_7FD7);
		let new_flags = self.b.ins().bor_imm_s(new_flags, 2);
		self.set_rflags(new_flags);
		self.flags = Flags::Known;

		let three = self.b.ins().iconst(types::I32, 3);
		let z64 = self.c(0);
		let max32 = self.b.ins().iconst(types::I32, -1);
		self.b.ins().store(mf(), three, self.st, OFF_CPL);
		self.b.ins().store(mf(), uss16, self.st, OFF_SEG_SEL + (SS * 2) as i32);
		self.b.ins().store(mf(), z64, self.st, off_seg_base(SS));
		self.b.ins().store(mf(), max32, self.st, off_seg_limit(SS));
		self.b.ins().store(mf(), ucs16, self.st, OFF_SEG_SEL + (CS * 2) as i32);
		self.b.ins().store(mf(), z64, self.st, off_seg_base(CS));
		self.b.ins().store(mf(), max32, self.st, off_seg_limit(CS));

		self.emit_cpl64_chain_or_exit(rcx);
	}

	fn hle_op(&mut self, id: u8) {
		self.materialize();
		let orig_ip = self.c(self.ip);
		self.store_state(orig_ip);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, id as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		let handled = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, 0);
		let cont = self.b.create_block();
		let miss = self.b.create_block();
		self.b.set_cold_block(miss);
		self.b.ins().brif(handled, cont, &[], miss, &[]);

		self.b.switch_to_block(miss);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.ins().store(mf(), bv, self.st, OFF_BUDGET);
		let code = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code]);

		self.b.switch_to_block(cont);
		if id == 0x1A {
			for r in [RAX, RCX, RDX] {
				let v = self.b.ins().load(types::I64, mf(), self.st, off_gpr(r));
				self.b.def_var(self.regs[r], v);
			}
		}
		self.clear_tlb_cache();
		let rf = self.b.ins().load(types::I64, mf(), self.st, OFF_RFLAGS);
		self.b.def_var(self.rflags, rf);
		self.flags = Flags::Known;
		self.rflags_dirty = false;
	}

	fn out_al_op(&mut self) {
		// Fast path for real-mode and CPL==0 (or IOPL==3) 8-bit port OUT (whitelisted in machine.rs `out8_cb`).
		// When CPL > IOPL or VM86 is active (with TF==0), route through CB_IO_IOPB so TSS IOPB-permitted
		// Ring-3/V86 ports (such as Win98 VGA OUT DX, AL) stay inside compiled code.
		let is_dx = self.ins.code() == Code::Out_DX_AL;
		let port_imm = if is_dx { 0 } else { self.ins.immediate8() };
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let iopl = self.b.ins().band_imm_s(rf, 0x3000);
		let iopl3 = self.b.ins().icmp_imm_s(IntCC::Equal, iopl, 0x3000);
		let priv_ok = self.b.ins().bor(cpl0, iopl3);
		let vm_tf = self.b.ins().band_imm_s(rf, (FLAG_VM | FLAG_TF) as i64);
		let no_vm_tf = self.b.ins().icmp_imm_s(IntCC::Equal, vm_tf, 0);
		let ok = self.b.ins().band(priv_ok, no_vm_tf);
		let fast_bb = self.b.create_block();
		let cont_bb = self.b.create_block();
		let miss_bb = self.b.create_block();
		self.b.set_cold_block(miss_bb);
		let alt_bb = if self.opts.machine { self.b.create_block() } else { miss_bb };
		self.b.ins().brif(ok, fast_bb, &[], alt_bb, &[]);

		self.b.switch_to_block(fast_bb);
		let f = self.sym(RELOC_HELPER, HELPER_OUT8);
		let port_v = if is_dx {
			let dx = self.gget(RDX, 16);
			self.b.ins().ireduce(types::I32, dx)
		} else {
			self.b.ins().iconst(types::I32, port_imm as i64)
		};
		let al = self.gget(RAX, 8);
		let val_v = self.b.ins().ireduce(types::I32, al);
		let out8_sig = lazy_sig(&mut self.out8_sig, self.b, make_out8_sig);
		let call = self.b.ins().call_indirect(out8_sig, f, &[self.st, port_v, val_v]);
		let res = self.b.inst_results(call)[0];
		let handled = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, 0);
		self.b.ins().brif(handled, cont_bb, &[], miss_bb, &[]);

		if self.opts.machine {
			let iopb_bb = self.b.create_block();
			self.b.switch_to_block(alt_bb);
			let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
			let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
			let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
			let tf = self.b.ins().band_imm_s(rf, FLAG_TF as i64);
			let no_tf = self.b.ins().icmp_imm_s(IntCC::Equal, tf, 0);
			let iopb_ok = self.b.ins().band(is_prot, no_tf);
			self.b.ins().brif(iopb_ok, iopb_bb, &[], miss_bb, &[]);

			self.b.switch_to_block(iopb_bb);
			let port64 = if is_dx {
				self.gget(RDX, 16)
			} else {
				self.b.ins().iconst(types::I64, port_imm as i64)
			};
			let val64 = self.gget(RAX, 8);
			let meta = self.b.ins().iconst(types::I64, 1i64 << 16);
			let val_hi = self.b.ins().ishl_imm_s(val64, 32);
			let packed = self.b.ins().bor(port64, meta);
			let packed = self.b.ins().bor(packed, val_hi);
			self.b.ins().store(mf(), packed, self.st, OFF_SCRATCH);
			let hf = self.sym(RELOC_HELPER, HELPER_HLE);
			let id_v = self.b.ins().iconst(types::I32, CB_IO_IOPB as i64);
			let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
			let hcall = self.b.ins().call_indirect(hle_sig, hf, &[self.st, id_v]);
			let hres = self.b.inst_results(hcall)[0];
			let hok = self.b.ins().icmp_imm_s(IntCC::NotEqual, hres, 0);
			self.b.ins().brif(hok, cont_bb, &[], miss_bb, &[]);
		}

		let saved = self.flags;
		self.b.switch_to_block(miss_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved;
		self.b.switch_to_block(cont_bb);
	}

	fn in_al_op(&mut self) {
		// Fast path for real-mode and CPL==0 (or IOPL==3) 8-bit port IN (whitelisted in machine.rs `in8_cb`).
		// When CPL > IOPL or VM86 is active (with TF==0), route through CB_IO_IOPB so TSS IOPB-permitted
		// Ring-3/V86 ports stay inside compiled code.
		let is_dx = self.ins.code() == Code::In_AL_DX;
		let port_imm = if is_dx { 0 } else { self.ins.immediate8() };
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let iopl = self.b.ins().band_imm_s(rf, 0x3000);
		let iopl3 = self.b.ins().icmp_imm_s(IntCC::Equal, iopl, 0x3000);
		let priv_ok = self.b.ins().bor(cpl0, iopl3);
		let vm_tf = self.b.ins().band_imm_s(rf, (FLAG_VM | FLAG_TF) as i64);
		let no_vm_tf = self.b.ins().icmp_imm_s(IntCC::Equal, vm_tf, 0);
		let ok = self.b.ins().band(priv_ok, no_vm_tf);
		let fast_bb = self.b.create_block();
		let cont_bb = self.b.create_block();
		self.b.append_block_param(cont_bb, types::I32);
		let miss_bb = self.b.create_block();
		self.b.set_cold_block(miss_bb);
		let alt_bb = if self.opts.machine { self.b.create_block() } else { miss_bb };
		self.b.ins().brif(ok, fast_bb, &[], alt_bb, &[]);

		self.b.switch_to_block(fast_bb);
		let f = self.sym(RELOC_HELPER, HELPER_IN8);
		let port_v = if is_dx {
			let dx = self.gget(RDX, 16);
			self.b.ins().ireduce(types::I32, dx)
		} else {
			self.b.ins().iconst(types::I32, port_imm as i64)
		};
		let in8_sig = lazy_sig(&mut self.in8_sig, self.b, make_in8_sig);
		let call = self.b.ins().call_indirect(in8_sig, f, &[self.st, port_v]);
		let res = self.b.inst_results(call)[0];
		let handled_flag = self.b.ins().band_imm_s(res, 0x100);
		let handled = self.b.ins().icmp_imm_s(IntCC::NotEqual, handled_flag, 0);
		self.b.ins().brif(handled, cont_bb, &[BlockArg::Value(res)], miss_bb, &[]);

		if self.opts.machine {
			let iopb_bb = self.b.create_block();
			let iopb_ok_bb = self.b.create_block();
			self.b.switch_to_block(alt_bb);
			let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
			let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
			let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
			let tf = self.b.ins().band_imm_s(rf, FLAG_TF as i64);
			let no_tf = self.b.ins().icmp_imm_s(IntCC::Equal, tf, 0);
			let iopb_ok = self.b.ins().band(is_prot, no_tf);
			self.b.ins().brif(iopb_ok, iopb_bb, &[], miss_bb, &[]);

			self.b.switch_to_block(iopb_bb);
			let port64 = if is_dx {
				self.gget(RDX, 16)
			} else {
				self.b.ins().iconst(types::I64, port_imm as i64)
			};
			let meta = self.b.ins().iconst(types::I64, (1i64 << 16) | (1i64 << 24));
			let packed = self.b.ins().bor(port64, meta);
			self.b.ins().store(mf(), packed, self.st, OFF_SCRATCH);
			let hf = self.sym(RELOC_HELPER, HELPER_HLE);
			let id_v = self.b.ins().iconst(types::I32, CB_IO_IOPB as i64);
			let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
			let hcall = self.b.ins().call_indirect(hle_sig, hf, &[self.st, id_v]);
			let hres = self.b.inst_results(hcall)[0];
			let hok = self.b.ins().icmp_imm_s(IntCC::NotEqual, hres, 0);
			self.b.ins().brif(hok, iopb_ok_bb, &[], miss_bb, &[]);

			self.b.switch_to_block(iopb_ok_bb);
			let in64 = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
			let in32 = self.b.ins().ireduce(types::I32, in64);
			self.b.ins().jump(cont_bb, &[BlockArg::Value(in32)]);
		}

		let saved = self.flags;
		self.b.switch_to_block(miss_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved;
		self.b.switch_to_block(cont_bb);
		let res = self.b.block_params(cont_bb)[0];
		let val64 = self.b.ins().uextend(types::I64, res);
		let val8 = self.b.ins().band_imm_s(val64, 0xFF);
		self.gset(RAX, 8, val8);
	}

	fn out_n_op(&mut self, size: u8) {
		// Fast path for real-mode and CPL==0 (or IOPL==3) 16/32-bit port OUT (whitelisted in machine.rs `out_n_cb`).
		// When CPL > IOPL or VM86 is active (with TF==0), route through CB_IO_IOPB so TSS IOPB-permitted
		// Ring-3/V86 ports (such as Win98 OUT DX, AX) stay inside compiled code.
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let iopl = self.b.ins().band_imm_s(rf, 0x3000);
		let iopl3 = self.b.ins().icmp_imm_s(IntCC::Equal, iopl, 0x3000);
		let priv_ok = self.b.ins().bor(cpl0, iopl3);
		let vm_tf = self.b.ins().band_imm_s(rf, (FLAG_VM | FLAG_TF) as i64);
		let no_vm_tf = self.b.ins().icmp_imm_s(IntCC::Equal, vm_tf, 0);
		let ok = self.b.ins().band(priv_ok, no_vm_tf);
		let fast_bb = self.b.create_block();
		let cont_bb = self.b.create_block();
		let miss_bb = self.b.create_block();
		self.b.set_cold_block(miss_bb);
		let alt_bb = if self.opts.machine { self.b.create_block() } else { miss_bb };
		self.b.ins().brif(ok, fast_bb, &[], alt_bb, &[]);

		self.b.switch_to_block(fast_bb);
		let f = self.sym(RELOC_HELPER, HELPER_OUT_N);
		let dx = self.gget(RDX, 16);
		let port_v = self.b.ins().ireduce(types::I32, dx);
		let size_v = self.b.ins().iconst(types::I32, size as i64);
		let ax = self.gget(RAX, if size == 2 { 16 } else { 32 });
		let val_v = self.b.ins().ireduce(types::I32, ax);
		let sig = lazy_sig(&mut self.out_n_sig, self.b, make_out_n_sig);
		let call = self.b.ins().call_indirect(sig, f, &[self.st, port_v, size_v, val_v]);
		let res = self.b.inst_results(call)[0];
		let handled = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, 0);
		self.b.ins().brif(handled, cont_bb, &[], miss_bb, &[]);

		if self.opts.machine {
			let iopb_bb = self.b.create_block();
			self.b.switch_to_block(alt_bb);
			let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
			let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
			let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
			let tf = self.b.ins().band_imm_s(rf, FLAG_TF as i64);
			let no_tf = self.b.ins().icmp_imm_s(IntCC::Equal, tf, 0);
			let iopb_ok = self.b.ins().band(is_prot, no_tf);
			self.b.ins().brif(iopb_ok, iopb_bb, &[], miss_bb, &[]);

			self.b.switch_to_block(iopb_bb);
			let port64 = self.gget(RDX, 16);
			let val64 = self.gget(RAX, if size == 2 { 16 } else { 32 });
			let meta = self.b.ins().iconst(types::I64, (size as i64) << 16);
			let val_hi = self.b.ins().ishl_imm_s(val64, 32);
			let packed = self.b.ins().bor(port64, meta);
			let packed = self.b.ins().bor(packed, val_hi);
			self.b.ins().store(mf(), packed, self.st, OFF_SCRATCH);
			let hf = self.sym(RELOC_HELPER, HELPER_HLE);
			let id_v = self.b.ins().iconst(types::I32, CB_IO_IOPB as i64);
			let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
			let hcall = self.b.ins().call_indirect(hle_sig, hf, &[self.st, id_v]);
			let hres = self.b.inst_results(hcall)[0];
			let hok = self.b.ins().icmp_imm_s(IntCC::NotEqual, hres, 0);
			self.b.ins().brif(hok, cont_bb, &[], miss_bb, &[]);
		}

		let saved = self.flags;
		self.b.switch_to_block(miss_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved;
		self.b.switch_to_block(cont_bb);
	}

	fn in_n_op(&mut self, size: u8) {
		// Fast path for real-mode and CPL==0 (or IOPL==3) 16/32-bit port IN (whitelisted in machine.rs `in_n_cb`).
		// When CPL > IOPL or VM86 is active (with TF==0), route through CB_IO_IOPB so TSS IOPB-permitted
		// Ring-3/V86 ports stay inside compiled code.
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let iopl = self.b.ins().band_imm_s(rf, 0x3000);
		let iopl3 = self.b.ins().icmp_imm_s(IntCC::Equal, iopl, 0x3000);
		let priv_ok = self.b.ins().bor(cpl0, iopl3);
		let vm_tf = self.b.ins().band_imm_s(rf, (FLAG_VM | FLAG_TF) as i64);
		let no_vm_tf = self.b.ins().icmp_imm_s(IntCC::Equal, vm_tf, 0);
		let ok = self.b.ins().band(priv_ok, no_vm_tf);
		let fast_bb = self.b.create_block();
		let cont_bb = self.b.create_block();
		self.b.append_block_param(cont_bb, types::I64);
		let miss_bb = self.b.create_block();
		self.b.set_cold_block(miss_bb);
		let alt_bb = if self.opts.machine { self.b.create_block() } else { miss_bb };
		self.b.ins().brif(ok, fast_bb, &[], alt_bb, &[]);

		self.b.switch_to_block(fast_bb);
		let f = self.sym(RELOC_HELPER, HELPER_IN_N);
		let dx = self.gget(RDX, 16);
		let port_v = self.b.ins().ireduce(types::I32, dx);
		let size_v = self.b.ins().iconst(types::I32, size as i64);
		let sig = lazy_sig(&mut self.in_n_sig, self.b, make_in_n_sig);
		let call = self.b.ins().call_indirect(sig, f, &[self.st, port_v, size_v]);
		let res = self.b.inst_results(call)[0];
		let handled_flag = self.b.ins().ushr_imm_s(res, 32);
		let handled = self.b.ins().icmp_imm_s(IntCC::NotEqual, handled_flag, 0);
		self.b.ins().brif(handled, cont_bb, &[BlockArg::Value(res)], miss_bb, &[]);

		if self.opts.machine {
			let iopb_bb = self.b.create_block();
			let iopb_ok_bb = self.b.create_block();
			self.b.switch_to_block(alt_bb);
			let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
			let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
			let is_prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
			let tf = self.b.ins().band_imm_s(rf, FLAG_TF as i64);
			let no_tf = self.b.ins().icmp_imm_s(IntCC::Equal, tf, 0);
			let iopb_ok = self.b.ins().band(is_prot, no_tf);
			self.b.ins().brif(iopb_ok, iopb_bb, &[], miss_bb, &[]);

			self.b.switch_to_block(iopb_bb);
			let port64 = self.gget(RDX, 16);
			let meta = self.b.ins().iconst(types::I64, ((size as i64) << 16) | (1i64 << 24));
			let packed = self.b.ins().bor(port64, meta);
			self.b.ins().store(mf(), packed, self.st, OFF_SCRATCH);
			let hf = self.sym(RELOC_HELPER, HELPER_HLE);
			let id_v = self.b.ins().iconst(types::I32, CB_IO_IOPB as i64);
			let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
			let hcall = self.b.ins().call_indirect(hle_sig, hf, &[self.st, id_v]);
			let hres = self.b.inst_results(hcall)[0];
			let hok = self.b.ins().icmp_imm_s(IntCC::NotEqual, hres, 0);
			self.b.ins().brif(hok, iopb_ok_bb, &[], miss_bb, &[]);

			self.b.switch_to_block(iopb_ok_bb);
			let in64 = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
			self.b.ins().jump(cont_bb, &[BlockArg::Value(in64)]);
		}

		let saved = self.flags;
		self.b.switch_to_block(miss_bb);
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved;
		self.b.switch_to_block(cont_bb);
		let res = self.b.block_params(cont_bb)[0];
		let bits = if size == 2 { 16 } else { 32 };
		let val32 = self.b.ins().ireduce(types::I32, res);
		let val64 = self.b.ins().uextend(types::I64, val32);
		self.gset(RAX, bits, val64);
	}

	fn load_seg_op(&mut self, sreg: usize, sel: Value, pop_sp: Option<Value>) -> bool {
		self.load_seg_op_dst(sreg, sel, pop_sp, None)
	}

	fn load_ss_real_mode(&mut self, is_pop: bool) -> bool {
		// Fast path for 16-bit real-mode MOV SS, r/m16 and POP SS (CR0.PE == 0 && RFLAGS.VM == 0
		// && RFLAGS.TF == 0). Protected mode, V86 mode, and single-stepping fall back to the
		// interpreter via exit code 3 before reading the operand or modifying SP so memory faults
		// and segment checks match the interpreter.
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let rf_guard = self.b.use_var(self.rflags);
		let vm_tf = self.b.ins().band_imm_s(rf_guard, (FLAG_VM | FLAG_TF) as i64);
		let blocked = self.b.ins().bor(pe, vm_tf);
		let is_real = self.b.ins().icmp_imm_s(IntCC::Equal, blocked, 0);
		let real_bb = self.b.create_block();
		let bail_bb = self.b.create_block();
		self.b.set_cold_block(bail_bb);
		self.b.ins().brif(is_real, real_bb, &[], bail_bb, &[]);

		let saved = self.flags;
		let saved_ea = self.ea;
		let saved_lin = self.lin;
		let saved_lin_vec = self.lin_vec;
		let saved_lin_tag = self.lin_tag;
		let saved_tlb_r = self.tlb_cache_r.clone();
		let saved_tlb_w = self.tlb_cache_w.clone();
		let saved_seg = self.seg_cache;
		let saved_fs = self.fs_base;
		let saved_gs = self.gs_base;
		self.b.switch_to_block(bail_bb);
		if !is_pop && self.opts.machine {
			// Handle 16-bit protected-mode MOV SS, r/m16 via seg_load to avoid TrampCode3 churn.
			// Faults (res != 0) bail to the interpreter for exact #GP/#SS/#NP error codes.
			let is_pm = self.b.ins().icmp_imm_s(IntCC::Equal, vm_tf, 0);
			let pm_bb = self.b.create_block();
			let pm_ok_bb = self.b.create_block();
			let pm_bail_bb = self.b.create_block();
			self.b.set_cold_block(pm_bail_bb);
			self.b.ins().brif(is_pm, pm_bb, &[], pm_bail_bb, &[]);

			self.flags = saved;
			self.b.switch_to_block(pm_bb);
			let pm_sel = self.read_op(1);
			let f = self.sym(RELOC_HELPER, HELPER_LOAD_SEG);
			let sreg_v = self.b.ins().iconst(types::I32, SS as i64);
			let sel_u16 = self.b.ins().band_imm_s(pm_sel, 0xFFFF);
			let sel32 = self.b.ins().ireduce(types::I32, sel_u16);
			let seg_sig = lazy_sig(&mut self.seg_sig, self.b, make_seg_sig);
			let call = self.b.ins().call_indirect(seg_sig, f, &[self.st, sreg_v, sel32]);
			let res = self.b.inst_results(call)[0];
			let ok = self.b.ins().icmp_imm_s(IntCC::Equal, res, 0);
			self.b.ins().brif(ok, pm_ok_bb, &[], pm_bail_bb, &[]);

			self.flags = saved;
			self.b.switch_to_block(pm_ok_bb);
			// When no deliverable IRQ is pending (NMI or maskable INTR with IF=1) and SS.big is
			// unchanged, chain directly instead of bouncing via OFF_INHIBIT=1 / code 2.
			let irq_on = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
			let nmi_bit = self.b.ins().band_imm_s(irq_on, 2);
			let nmi_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, nmi_bit, 0);
			let intr_bit = self.b.ins().band_imm_s(irq_on, 1);
			let intr_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, intr_bit, 0);
			let if_bit = self.b.ins().band_imm_s(rf_guard, FLAG_IF as i64);
			let if_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, if_bit, 0);
			let intr_deliv = self.b.ins().band(intr_on, if_on);
			let has_irq = self.b.ins().bor(nmi_on, intr_deliv);
			let no_irq = self.b.ins().icmp_imm_s(IntCC::Equal, has_irq, 0);
			let new_ss_big = self.b.ins().uload32(mf(), self.st, offset_of!(JitState, ss_big) as i32);
			let same_big = self.b.ins().icmp_imm_s(IntCC::Equal, new_ss_big, self.ss_big as i64);
			let saved_dirty = self.rflags_dirty;
			if self.mode == 16 || !self.flat_segs {
				// In 16-bit PM and 32-bit non-flat PM (flat_segs=false already emits bounds checks),
				// chain SS.big flips via jmp_cache using new_ss_big in len bit 31 instead of setting
				// OFF_INHIBIT=1 and exiting code 2 (win2k NTLDR and win98 QT_Thunk returns).
				let pm_no_irq_bb = self.b.create_block();
				let pm_same_bb = self.b.create_block();
				let pm_flip_bb = self.b.create_block();
				let pm_inh_bb = self.b.create_block();
				self.b.set_cold_block(pm_inh_bb);
				self.b.ins().brif(no_irq, pm_no_irq_bb, &[], pm_inh_bb, &[]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_inh_bb);
				let one = self.b.ins().iconst(types::I32, 1);
				self.b.ins().store(mf(), one, self.st, OFF_INHIBIT);
				let nv_inh = self.c(self.next);
				self.store_state(nv_inh);
				let two = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[two]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_no_irq_bb);
				self.invalidate_tlb_seg(SS);
				self.b.ins().brif(same_big, pm_same_bb, &[], pm_flip_bb, &[]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_same_bb);
				let nv_ch = self.c(self.next);
				self.exit_to(nv_ch, Some(self.next));

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_flip_bb);
				self.clear_ras();
				let nv_fl = self.c(self.next);
				self.store_state_mode(nv_fl, false);
				let new_ss_bit = self.b.ins().ishl_imm_s(new_ss_big, 31);
				self.emit_jmp_cache_exit_full(nv_fl, Some(self.next), true, Some(new_ss_bit));
			} else {
				// 32-bit flat_segs=true: verify SS kept flat bounds (base=0, min=0, limit=u32::MAX)
				// before chaining so a non-flat SS with D/B=1 cannot enter flat_segs=true blocks.
				let pm_no_irq_bb = self.b.create_block();
				let pm_chain_bb = self.b.create_block();
				let pm_exit_bb = self.b.create_block();
				let pm_inh_bb = self.b.create_block();
				self.b.set_cold_block(pm_inh_bb);
				self.b.set_cold_block(pm_exit_bb);
				self.b.ins().brif(no_irq, pm_no_irq_bb, &[], pm_inh_bb, &[]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_no_irq_bb);
				let ss_base = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(SS));
				let ss_min = self.b.ins().uload32(mf(), self.st, off_seg_min(SS));
				let ss_lim = self.b.ins().uload32(mf(), self.st, off_seg_limit(SS));
				let b0 = self.b.ins().icmp_imm_s(IntCC::Equal, ss_base, 0);
				let m0 = self.b.ins().icmp_imm_s(IntCC::Equal, ss_min, 0);
				let lf = self.b.ins().icmp_imm_s(IntCC::Equal, ss_lim, u32::MAX as i64);
				let ss_flat = self.b.ins().band(b0, m0);
				let ss_flat = self.b.ins().band(ss_flat, lf);
				let can_chain = self.b.ins().band(same_big, ss_flat);
				self.b.ins().brif(can_chain, pm_chain_bb, &[], pm_exit_bb, &[]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_exit_bb);
				let nv_ex = self.c(self.next);
				self.store_state(nv_ex);
				let two_ex = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[two_ex]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_inh_bb);
				let one = self.b.ins().iconst(types::I32, 1);
				self.b.ins().store(mf(), one, self.st, OFF_INHIBIT);
				let nv_inh = self.c(self.next);
				self.store_state(nv_inh);
				let two = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[two]);

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(pm_chain_bb);
				self.invalidate_tlb_seg(SS);
				let nv_ch = self.c(self.next);
				self.exit_to(nv_ch, Some(self.next));
			}

			self.flags = saved;
			self.b.switch_to_block(pm_bail_bb);
		}
		let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
		let bv = self.b.use_var(self.budget);
		let bv = self.b.ins().iadd_imm_s(bv, back);
		self.b.def_var(self.budget, bv);
		let cur_ip = self.c(self.ins.ip());
		self.store_state(cur_ip);
		let code3 = self.b.ins().iconst(types::I32, 3);
		self.b.ins().return_(&[code3]);

		self.flags = saved;
		self.ea = saved_ea;
		self.lin = saved_lin;
		self.lin_vec = saved_lin_vec;
		self.lin_tag = saved_lin_tag;
		self.tlb_cache_r = saved_tlb_r;
		self.tlb_cache_w = saved_tlb_w;
		self.seg_cache = saved_seg;
		self.fs_base = saved_fs;
		self.gs_base = saved_gs;
		self.b.switch_to_block(real_bb);
		let sel = if is_pop {
			let size = self.ins.stack_pointer_increment() as u64;
			let (v, sp) = self.pop_val(size);
			self.commit_sp(sp);
			v
		} else {
			self.read_op(1)
		};
		let sel16 = self.b.ins().band_imm_s(sel, 0xFFFF);
		let sel_i16 = self.b.ins().ireduce(types::I16, sel16);
		self.b.ins().store(mf(), sel_i16, self.st, OFF_SEG_SEL + (SS * 2) as i32);
		let new_base = self.b.ins().ishl_imm_s(sel16, 4);
		self.b.ins().store(mf(), new_base, self.st, off_seg_base(SS));
		self.invalidate_tlb_seg(SS);
		// Inside a block, the following instruction executes atomically without an IRQ check,
		// which honors the MOV SS 1-instruction interrupt shadow with zero exit overhead.
		// If MOV SS is the last instruction in this block, set inhibit and exit so the next
		// instruction still runs before any pending IRQ is delivered.
		if self.opts.machine && self.idx + 1 == self.plan.blocks[self.cur_bb].insns.len() {
			// Maskable INTR (bit 0) cannot fire with IF=0; only NMI (bit 1) or INTR with IF=1 needs inhibit.
			let irq_on = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
			let nmi_bit = self.b.ins().band_imm_s(irq_on, 2);
			let nmi_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, nmi_bit, 0);
			let intr_bit = self.b.ins().band_imm_s(irq_on, 1);
			let intr_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, intr_bit, 0);
			let if_bit = self.b.ins().band_imm_s(rf_guard, FLAG_IF as i64);
			let if_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, if_bit, 0);
			let intr_deliv = self.b.ins().band(intr_on, if_on);
			let has_irq = self.b.ins().bor(nmi_on, intr_deliv);
			let rm_inh_bb = self.b.create_block();
			let rm_chain_bb = self.b.create_block();
			self.b.set_cold_block(rm_inh_bb);
			self.b.ins().brif(has_irq, rm_inh_bb, &[], rm_chain_bb, &[]);
			let saved_rm = self.flags;
			self.b.switch_to_block(rm_inh_bb);
			let one = self.b.ins().iconst(types::I32, 1);
			self.b.ins().store(mf(), one, self.st, OFF_INHIBIT);
			let nv_inh = self.c(self.next);
			self.store_state(nv_inh);
			let two = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[two]);
			self.flags = saved_rm;
			self.b.switch_to_block(rm_chain_bb);
			let nv_ch = self.c(self.next);
			self.exit_to(nv_ch, Some(self.next));
			return true;
		}
		false
	}

	fn load_seg_op_dst(&mut self, sreg: usize, sel: Value, pop_sp: Option<Value>, dst_val: Option<Value>) -> bool {
		let f = self.sym(RELOC_HELPER, HELPER_LOAD_SEG);
		let sreg_v = self.b.ins().iconst(types::I32, sreg as i64);
		let sel_u16 = self.b.ins().band_imm_s(sel, 0xFFFF);
		let sel32 = self.b.ins().ireduce(types::I32, sel_u16);
		let seg_sig = lazy_sig(&mut self.seg_sig, self.b, make_seg_sig);
		let call = self.b.ins().call_indirect(seg_sig, f, &[self.st, sreg_v, sel32]);
		if sreg == FS {
			self.fs_base = None;
		} else if sreg == GS {
			self.gs_base = None;
		}
		self.invalidate_tlb_seg(sreg);
		let res = self.b.inst_results(call)[0];
		let ok = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, 1);
		self.check(ok, GP);
		if let Some(sp) = pop_sp {
			self.commit_sp(sp);
		}
		// Exit the block if 32-bit ES or DS lost flat bounds so subsequent blocks recompile with flat_segs=false.
		if self.flat_segs && matches!(sreg, ES | DS) {
			let stay = self.b.ins().icmp_imm_s(IntCC::Equal, res, 0);
			let cont = self.b.create_block();
			let exit_flat = self.b.create_block();
			self.b.set_cold_block(exit_flat);
			self.b.ins().brif(stay, cont, &[], exit_flat, &[]);
			self.b.switch_to_block(exit_flat);
			let saved = self.flags;
			if let Some(v) = dst_val {
				self.write_op(0, v);
			}
			let back = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
			if back != 0 {
				let bv = self.b.use_var(self.budget);
				let bv = self.b.ins().iadd_imm_s(bv, back);
				self.b.def_var(self.budget, bv);
			}
			let next_ip = self.c(self.next);
			self.store_state(next_ip);
			let code = self.b.ins().iconst(types::I32, if self.opts.machine { 2 } else { 0 });
			self.b.ins().return_(&[code]);
			self.flags = saved;
			self.b.switch_to_block(cont);
		}
		if let Some(v) = dst_val {
			self.write_op(0, v);
		}
		false
	}

	fn ver_seg_op(&mut self, is_write: bool) {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let ok = self.b.ins().band(prot, not_v86);
		self.check(ok, UD);
		let sel = self.read_op(0);
		let need_zf = self.plan.blocks[self.cur_bb].live_after[self.idx] & F_ZF != 0;
		if need_zf {
			self.materialize();
		}
		let f = self.sym(RELOC_HELPER, HELPER_VER_SEG);
		let iw = self.b.ins().iconst(types::I32, is_write as i64);
		let sel_u16 = self.b.ins().band_imm_s(sel, 0xFFFF);
		let sel32 = self.b.ins().ireduce(types::I32, sel_u16);
		let seg_sig = lazy_sig(&mut self.seg_sig, self.b, make_seg_sig);
		let call = self.b.ins().call_indirect(seg_sig, f, &[self.st, iw, sel32]);
		let zf32 = self.b.inst_results(call)[0];
		if need_zf {
			let zf = self.b.ins().uextend(types::I64, zf32);
			self.set_flag_bits(ZF, zf);
		}
	}

	fn desc_query_op(&mut self, is_lar: bool) {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let ok = self.b.ins().band(prot, not_v86);
		self.check(ok, UD);
		let sel = self.read_op(1);
		let sel_u16 = self.b.ins().band_imm_s(sel, 0xFFFF);
		let need_zf = self.plan.blocks[self.cur_bb].live_after[self.idx] & F_ZF != 0;
		if need_zf {
			self.materialize();
		}
		self.b.ins().store(mf(), sel_u16, self.st, OFF_SCRATCH);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, if is_lar { CB_LAR } else { CB_LSL } as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let zf32 = self.b.inst_results(call)[0];
		let ok_bb = self.b.create_block();
		let done_bb = self.b.create_block();
		let hit = self.b.ins().icmp_imm_s(IntCC::NotEqual, zf32, 0);
		self.b.ins().brif(hit, ok_bb, &[], done_bb, &[]);
		self.b.switch_to_block(ok_bb);
		let lim = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
		self.write_op(0, lim);
		self.b.ins().jump(done_bb, &[]);
		self.b.switch_to_block(done_bb);
		if need_zf {
			let zf = self.b.ins().uextend(types::I64, zf32);
			self.set_flag_bits(ZF, zf);
		}
	}

	fn clts(&mut self) {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let not_prot = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let ring0 = self.b.ins().band(cpl0, not_v86);
		let ok = self.b.ins().bor(not_prot, ring0);
		self.check(ok, GP);
		let new_cr0 = self.b.ins().band_imm_s(cr0, !(CR0_TS as i64));
		self.b.ins().store(mf(), new_cr0, self.st, OFF_CR0);
		self.simd_checked = 0;
		self.fpu_ensured = false;
	}

	/// Inline RDRAND/RDSEED matching vibe-cpu/src/sysmisc.rs:1126.
	fn rdrand_op(&mut self) {
		let bits = self.op_bits(0);
		let tsc_base = self.b.ins().load(types::I64, mf(), self.st, OFF_TSC_BASE);
		let bv = self.b.use_var(self.budget);
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		let t = self.b.ins().isub(tsc_base, bv);
		let t = if rem != 0 { self.b.ins().iadd_imm_s(t, -rem) } else { t };
		let mul = self.c(0x9E37_79B9_7F4A_7C15u64);
		let t = self.b.ins().imul(t, mul);
		let sh = self.c(17);
		let t = self.b.ins().rotl(t, sh);
		let v = self.mask_w(t, bits);
		self.write_op(0, v);
		self.materialize();
		let rf = self.b.use_var(self.rflags);
		let rf = self.b.ins().band_imm_s(rf, !(ARITH as i64));
		let rf = self.b.ins().bor_imm_s(rf, CF as i64);
		self.set_rflags(rf);
	}

	fn xgetbv(&mut self) {
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let osxsave = self.b.ins().band_imm_s(cr4, CR4_OSXSAVE as i64);
		let has_osxsave = self.b.ins().icmp_imm_s(IntCC::NotEqual, osxsave, 0);
		self.check(has_osxsave, UD);
		let ecx = self.gget(RCX, 32);
		let ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, ecx, 1);
		self.check(ok, GP);
		let xcr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_XCR0);
		let lo = self.mask_w(xcr0, 32);
		let hi = self.b.ins().ushr_imm_s(xcr0, 32);
		self.gset(RAX, 32, lo);
		self.gset(RDX, 32, hi);
	}

	fn stac_clac(&mut self, is_stac: bool) {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let not_prot = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let ring0 = self.b.ins().band(cpl0, not_v86);
		let ok = self.b.ins().bor(not_prot, ring0);
		self.check(ok, UD);
		let new_rf = if is_stac {
			self.b.ins().bor_imm_s(rf, FLAG_AC as i64)
		} else {
			self.b.ins().band_imm_s(rf, !(FLAG_AC as i64))
		};
		self.set_rflags(new_rf);
	}

	fn rdtsc(&mut self, rdtscp: bool) {
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let tsd = self.b.ins().band_imm_s(cr4, CR4_TSD as i64);
		let no_tsd = self.b.ins().icmp_imm_s(IntCC::Equal, tsd, 0);
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let real = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let ring0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let ok = self.b.ins().bor(no_tsd, real);
		let ok = self.b.ins().bor(ok, ring0);
		self.check(ok, GP);
		// budget was decremented by plan.insns.len() at block entry; remaining after this insn is (len - 1 - idx).
		let tsc_base = self.b.ins().load(types::I64, mf(), self.st, OFF_TSC_BASE);
		let bv = self.b.use_var(self.budget);
		let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
		let t = self.b.ins().isub(tsc_base, bv);
		let t = if rem != 0 { self.b.ins().iadd_imm_s(t, -rem) } else { t };
		let lo = self.mask_w(t, 32);
		let hi = self.b.ins().ushr_imm_s(t, 32);
		self.gset(RAX, 32, lo);
		self.gset(RDX, 32, hi);
		if rdtscp {
			let aux = self.b.ins().uload32(mf(), self.st, OFF_TSC_AUX);
			self.gset(RCX, 32, aux);
		}
	}

	fn fsgsbase(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let en = self.b.ins().band_imm_s(cr4, CR4_FSGSBASE as i64);
		let ok = self.b.ins().icmp_imm_s(IntCC::NotEqual, en, 0);
		self.check(ok, UD);
		let seg = if matches!(m, Rdfsbase | Wrfsbase) { FS } else { GS };
		match m {
			Rdfsbase | Rdgsbase => {
				let cached = if seg == FS { self.fs_base } else { self.gs_base };
				let v = match cached {
					Some(c) => c,
					None => {
						let c = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(seg));
						if seg == FS {
							self.fs_base = Some(c);
						} else {
							self.gs_base = Some(c);
						}
						c
					}
				};
				self.write_op(0, v);
			}
			_ => {
				let v = self.read_op(0);
				let can = self.canonical_ok(v);
				self.check(can, GP);
				self.b.ins().store(mf(), v, self.st, off_seg_base(seg));
				if seg == FS {
					self.fs_base = Some(v);
					self.invalidate_tlb_seg(FS);
				} else {
					self.gs_base = Some(v);
					self.invalidate_tlb_seg(GS);
				}
			}
		}
	}

	fn check_sse_enabled(&mut self) {
		if self.simd_checked & 1 != 0 {
			return;
		}
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let em = self.b.ins().band_imm_s(cr0, CR0_EM as i64);
		let no_em = self.b.ins().icmp_imm_s(IntCC::Equal, em, 0);
		self.check(no_em, UD);
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let fx = self.b.ins().band_imm_s(cr4, CR4_OSFXSR as i64);
		let has_fx = self.b.ins().icmp_imm_s(IntCC::NotEqual, fx, 0);
		self.check(has_fx, UD);
		let ts = self.b.ins().band_imm_s(cr0, CR0_TS as i64);
		let no_ts = self.b.ins().icmp_imm_s(IntCC::Equal, ts, 0);
		self.check(no_ts, NM);
		self.simd_checked |= 1;
	}

	fn check_avx_enabled(&mut self) {
		if self.simd_checked & 2 != 0 {
			return;
		}
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let em = self.b.ins().band_imm_s(cr0, CR0_EM as i64);
		let no_em = self.b.ins().icmp_imm_s(IntCC::Equal, em, 0);
		self.check(no_em, UD);
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let osxsave = self.b.ins().band_imm_s(cr4, CR4_OSXSAVE as i64);
		let has_osxsave = self.b.ins().icmp_imm_s(IntCC::NotEqual, osxsave, 0);
		self.check(has_osxsave, UD);
		let xcr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_XCR0);
		let xy = self.b.ins().band_imm_s(xcr0, 6);
		let has_xy = self.b.ins().icmp_imm_s(IntCC::Equal, xy, 6);
		self.check(has_xy, UD);
		let ts = self.b.ins().band_imm_s(cr0, CR0_TS as i64);
		let no_ts = self.b.ins().icmp_imm_s(IntCC::Equal, ts, 0);
		self.check(no_ts, NM);
		self.simd_checked |= 2;
	}

	fn check_simd_enabled(&mut self, vex: bool) {
		if vex {
			self.check_avx_enabled();
		} else {
			self.check_sse_enabled();
		}
	}

	fn mark_ymm_zero(&mut self, mask_bits: u16) {
		let cur = self.b.ins().uload16(types::I32, mf(), self.st, OFF_YMM_ZERO_MASK);
		let next = self.b.ins().bor_imm_s(cur, mask_bits as i64);
		let next16 = self.b.ins().ireduce(types::I16, next);
		self.b.ins().store(mf(), next16, self.st, OFF_YMM_ZERO_MASK);
	}

	fn mxcsr_op(&mut self, load: bool, vex: bool) {
		self.check_simd_enabled(vex);
		if load {
			let v = self.read_op(0);
			let mask = self.b.ins().uload32(mf(), self.st, OFF_MXCSR_MASK);
			let inv = self.b.ins().bnot(mask);
			let bad = self.b.ins().band(v, inv);
			let ok = self.b.ins().icmp_imm_s(IntCC::Equal, bad, 0);
			self.check(ok, GP);
			let v32 = self.b.ins().ireduce(types::I32, v);
			self.b.ins().store(mf(), v32, self.st, OFF_MXCSR);
		} else {
			let v = self.b.ins().uload32(mf(), self.st, OFF_MXCSR);
			self.write_op(0, v);
		}
	}

	fn comi(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let single = matches!(m, Comiss | Ucomiss | Vcomiss | Vucomiss);
		let quiet = matches!(m, Ucomiss | Ucomisd | Vucomiss | Vucomisd);
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let r0 = xmm_idx(self.ins.op_register(0));
		let a = if single {
			self.b.ins().uload32(mf(), xp, (r0 * 16) as i32)
		} else {
			self.b.ins().load(types::I64, mf(), xp, (r0 * 16) as i32)
		};
		let b = match self.ins.op_kind(1) {
			OpKind::Register => {
				let r1 = xmm_idx(self.ins.op_register(1));
				if single {
					self.b.ins().uload32(mf(), xp, (r1 * 16) as i32)
				} else {
					self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
				}
			}
			_ => {
				let n = if single { 4 } else { 8 };
				let addr = self.mem_lin(n as u64, None);
				self.mem_read(addr, n)
			}
		};
		let kind = self.b.ins().iconst(types::I32, (single as i64) | ((quiet as i64) << 1));
		let f = self.sym(RELOC_HELPER, HELPER_COMI);
		let comi_sig = lazy_sig(&mut self.comi_sig, self.b, make_comi_sig);
		let call = self.b.ins().call_indirect(comi_sig, f, &[self.st, a, b, kind]);
		let res = self.b.inst_results(call)[0];
		let ok = self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, res, 0);
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let xm_en = self.b.ins().band_imm_s(cr4, CR4_OSXMMEXCPT as i64);
		let has_xm = self.b.ins().icmp_imm_s(IntCC::NotEqual, xm_en, 0);
		let ok_or_xm = self.b.ins().bor(ok, has_xm);
		self.check(ok_or_xm, UD);
		self.check(ok, XM);
		self.set_arith(res);
	}

	fn simd_crypto(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let dst = xmm_idx(self.ins.op_register(0));
		let (op, src1, src2_op, imm) = match m {
			Aesenc | Aesenclast | Aesdec | Aesdeclast => {
				let op = match m {
					Aesenc => CRYPTO_AESENC,
					Aesenclast => CRYPTO_AESENCLAST,
					Aesdec => CRYPTO_AESDEC,
					_ => CRYPTO_AESDECLAST,
				};
				(op, dst, 1u32, 0u8)
			}
			Aesimc => (CRYPTO_AESIMC, 0, 1u32, 0u8),
			Aeskeygenassist => (CRYPTO_AESKEYGENASSIST, 0, 1u32, self.ins.immediate8()),
			Pclmulqdq => (CRYPTO_PCLMULQDQ, dst, 1u32, self.ins.immediate8()),
			Sha256rnds2 => (CRYPTO_SHA256RNDS2, dst, 1u32, 0u8),
			Sha256msg1 => (CRYPTO_SHA256MSG1, dst, 1u32, 0u8),
			Sha256msg2 => (CRYPTO_SHA256MSG2, dst, 1u32, 0u8),
			Vaesenc | Vaesenclast | Vaesdec | Vaesdeclast => {
				let op = match m {
					Vaesenc => CRYPTO_AESENC,
					Vaesenclast => CRYPTO_AESENCLAST,
					Vaesdec => CRYPTO_AESDEC,
					_ => CRYPTO_AESDECLAST,
				};
				(op, xmm_idx(self.ins.op_register(1)), 2u32, 0u8)
			}
			Vaesimc => (CRYPTO_AESIMC, 0, 1u32, 0u8),
			Vaeskeygenassist => (CRYPTO_AESKEYGENASSIST, 0, 1u32, self.ins.immediate8()),
			_ => (CRYPTO_PCLMULQDQ, xmm_idx(self.ins.op_register(1)), 2u32, self.ins.immediate8()),
		};
		let src2 = if self.ins.op_kind(src2_op) == OpKind::Memory {
			let a = self.mem_lin(16, None);
			if !vex {
				self.check_sse_align(a);
			}
			let (lo, hi) = self.mem_read_16(a);
			self.b.ins().store(mf(), lo, self.st, OFF_SCRATCH);
			self.b.ins().store(mf(), hi, self.st, OFF_SCRATCH + 8);
			-1i64
		} else {
			xmm_idx(self.ins.op_register(src2_op)) as i64
		};
		let op_imm = self.b.ins().iconst(types::I32, (op | ((imm as u32) << 8)) as i64);
		let dst_v = self.b.ins().iconst(types::I32, dst as i64);
		let src1_v = self.b.ins().iconst(types::I32, src1 as i64);
		let src2_v = self.b.ins().iconst(types::I32, src2);
		let f = self.sym(RELOC_HELPER, HELPER_CRYPTO);
		let crypto_sig = lazy_sig(&mut self.crypto_sig, self.b, make_crypto_sig);
		self.b.ins().call_indirect(crypto_sig, f, &[self.st, op_imm, dst_v, src1_v, src2_v]);
		if vex {
			self.mark_ymm_zero(1u16 << dst);
		}
	}

	fn cli_sti(&mut self, is_sti: bool) -> bool {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let prot = self.b.ins().icmp_imm_s(IntCC::NotEqual, pe, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let vm_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, vm, 0);
		let v86 = self.b.ins().band(prot, vm_set);
		let not_v86 = self.b.ins().bnot(v86);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let iopl = self.b.ins().ushr_imm_s(rf, 12);
		let iopl = self.b.ins().band_imm_s(iopl, 3);
		let not_prot = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl_ok = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, cpl, iopl);
		let priv_ok = self.b.ins().bor(not_prot, cpl_ok);
		let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
		let pvi = self.b.ins().band_imm_s(cr4, CR4_PVI as i64);
		let has_pvi = self.b.ins().icmp_imm_s(IntCC::NotEqual, pvi, 0);
		let is_cpl3 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 3);
		let pvi_ok = self.b.ins().band(is_cpl3, has_pvi);
		let pvi_allowed = if is_sti {
			let vip = self.b.ins().band_imm_s(rf, FLAG_VIP as i64);
			let no_vip = self.b.ins().icmp_imm_s(IntCC::Equal, vip, 0);
			self.b.ins().band(pvi_ok, no_vip)
		} else {
			pvi_ok
		};
		let allowed = self.b.ins().bor(priv_ok, pvi_allowed);
		let ok = self.b.ins().band(not_v86, allowed);
		self.check(ok, GP);
		let f_if = self.c(FLAG_IF);
		let f_vif = self.c(FLAG_VIF);
		let bit = self.b.ins().select(priv_ok, f_if, f_vif);
		let new_rf = if is_sti {
			self.b.ins().bor(rf, bit)
		} else {
			let inv = self.b.ins().bnot(bit);
			self.b.ins().band(rf, inv)
		};
		self.set_rflags(new_rf);
		if !is_sti {
			return false;
		}
		if self.opts.machine {
			if self.idx + 1 < self.plan.blocks[self.cur_bb].insns.len() {
				// A safe 1-instruction shadow (or CPL0 `hlt`) was folded after STI in decode_bb;
				// the block tail checks st.irq_pending or halts directly with inhibit=0.
				return false;
			}
			let old_if = self.b.ins().band_imm_s(rf, FLAG_IF as i64);
			let if_was_0 = self.b.ins().icmp_imm_s(IntCC::Equal, old_if, 0);
			// In 32/64-bit mode always honor the 1-instruction STI shadow on IF 0 -> 1 so a
			// mid-block IRQ never splits `sti; sysexit`. In 16-bit mode (no sysexit), skip
			// the code 2 exit when st.irq_pending is 0 (244K TrampCode2 exits at NTLDR 0x3d6).
			let need_inhibit = if self.mode == 16 {
				let irq_on = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
				let has_irq = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_on, 0);
				let t = self.b.ins().band(priv_ok, if_was_0);
				self.b.ins().band(t, has_irq)
			} else {
				self.b.ins().band(priv_ok, if_was_0)
			};
			let tb = self.b.create_block();
			let fb = self.b.create_block();
			self.b.set_cold_block(tb);
			self.b.ins().brif(need_inhibit, tb, &[], fb, &[]);
			let saved = self.flags;
			self.b.switch_to_block(tb);
			let one = self.b.ins().iconst(types::I32, 1);
			self.b.ins().store(mf(), one, self.st, OFF_INHIBIT);
			let nv = self.c(self.next);
			self.store_state(nv);
			let two = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[two]);
			self.flags = saved;
			self.b.switch_to_block(fb);
		}
		let nv = self.c(self.next);
		self.exit_to(nv, Some(self.next));
		true
	}

	fn popf_op(&mut self) -> bool {
		let size = self.ins.stack_pointer_increment() as u64;
		let (v, sp) = self.pop_val(size);
		self.materialize();
		let rf = self.b.use_var(self.rflags);
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let not_prot = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let iopl = self.b.ins().ushr_imm_s(rf, 12);
		let iopl = self.b.ins().band_imm_s(iopl, 3);
		let cpl_le_iopl = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, cpl, iopl);
		let allow_iopl = self.b.ins().bor(not_prot, cpl0);
		let allow_if = self.b.ins().bor(not_prot, cpl_le_iopl);
		let base_msk = if size == 2 { 0x4DD5u64 } else { 0x24_4DD5u64 };
		let m0 = self.c(base_msk);
		let m_iopl = self.c(base_msk | 0x3000);
		let m1 = self.b.ins().select(allow_iopl, m_iopl, m0);
		let m_if = self.b.ins().bor_imm_s(m1, FLAG_IF as i64);
		let msk = self.b.ins().select(allow_if, m_if, m1);
		let not_msk = self.b.ins().bnot(msk);
		let keep = self.b.ins().band(rf, not_msk);
		let nv = self.b.ins().band(v, msk);
		let new_rf = self.b.ins().bor(keep, nv);
		let new_rf = self.b.ins().bor_imm_s(new_rf, 2);
		let new_rf = if size >= 4 { self.b.ins().band_imm_s(new_rf, !(FLAG_RF as i64)) } else { new_rf };
		self.set_rflags(new_rf);
		self.commit_sp(sp);
		if self.opts.machine {
			let tf_bit = self.b.ins().band_imm_s(new_rf, FLAG_TF as i64);
			let tf_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, tf_bit, 0);
			let old_if = self.b.ins().band_imm_s(rf, FLAG_IF as i64);
			let new_if = self.b.ins().band_imm_s(new_rf, FLAG_IF as i64);
			let old_if0 = self.b.ins().icmp_imm_s(IntCC::Equal, old_if, 0);
			let new_if1 = self.b.ins().icmp_imm_s(IntCC::NotEqual, new_if, 0);
			let if_rose = self.b.ins().band(old_if0, new_if1);
			let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
			let irq_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
			let if_rose_irq = self.b.ins().band(if_rose, irq_on);
			let need_yield = self.b.ins().bor(tf_on, if_rose_irq);
			let tb = self.b.create_block();
			let fb = self.b.create_block();
			self.b.set_cold_block(tb);
			self.b.ins().brif(need_yield, tb, &[], fb, &[]);
			let saved = self.flags;
			self.b.switch_to_block(tb);
			let next_v = self.c(self.next);
			self.store_state(next_v);
			let two = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[two]);
			self.flags = saved;
			self.b.switch_to_block(fb);
		}
		let next_v = self.c(self.next);
		self.exit_to(next_v, Some(self.next));
		true
	}

	fn mov_dr(&mut self) -> bool {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let not_prot = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let rf = self.b.use_var(self.rflags);
		let vm = self.b.ins().band_imm_s(rf, FLAG_VM as i64);
		let not_v86 = self.b.ins().icmp_imm_s(IntCC::Equal, vm, 0);
		let ring0 = self.b.ins().band(cpl0, not_v86);
		let ok = self.b.ins().bor(not_prot, ring0);
		self.check(ok, GP);

		let r0 = self.ins.op0_register();
		let r1 = self.ins.op1_register();
		let is_write = is_dr0_7(r0);
		let dr_idx = dr_reg_index(if is_write { r0 } else { r1 });
		let meta = self.c(dr_idx | ((is_write as u64) << 4));
		let w = if self.is64() { 64 } else { 32 };
		if is_write {
			let src = reg_loc(r1).0;
			let val = self.gget(src, w);
			self.b.ins().store(mf(), val, self.st, OFF_SCRATCH);
		}
		self.b.ins().store(mf(), meta, self.st, OFF_SCRATCH + 8);
		let f = self.sym(RELOC_HELPER, HELPER_HLE);
		let id_v = self.b.ins().iconst(types::I32, CB_MOV_DR as i64);
		let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
		let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		let res = self.b.inst_results(call)[0];
		if !is_write {
			let dst = reg_loc(r0).0;
			let val = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
			self.gset(dst, w, val);
			return false;
		}
		// Exit cleanly at next_ip when DR7 enables local/global breakpoints so the dispatcher
		// immediately falls back to the interpreter for breakpoint monitoring.
		if matches!(r0, Register::DR5 | Register::DR7) {
			let stop = self.b.ins().icmp_imm_s(IntCC::Equal, res, 2);
			let stop_bb = self.b.create_block();
			let cont_bb = self.b.create_block();
			self.b.set_cold_block(stop_bb);
			self.b.ins().brif(stop, stop_bb, &[], cont_bb, &[]);

			let saved = self.flags;
			self.b.switch_to_block(stop_bb);
			let next_v = self.c(self.next);
			self.store_state(next_v);
			let code2 = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[code2]);

			self.flags = saved;
			self.b.switch_to_block(cont_bb);
			let next_v = self.c(self.next);
			self.exit_to(next_v, Some(self.next));
			return true;
		}
		false
	}

	fn mov_cr(&mut self) -> bool {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let pe = self.b.ins().band_imm_s(cr0, CR0_PE as i64);
		let not_prot = self.b.ins().icmp_imm_s(IntCC::Equal, pe, 0);
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let cpl0 = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		let ok = self.b.ins().bor(not_prot, cpl0);
		self.check(ok, GP);
		let w = if self.is64() { 64 } else { 32 };
		if self.ins.op0_register() == Register::CR2 {
			let src = reg_loc(self.ins.op_register(1)).0;
			let v = self.gget(src, w);
			self.b.ins().store(mf(), v, self.st, OFF_CR2);
			return false;
		}
		if self.ins.op0_register() == Register::CR0 {
			// Fast path when MOV CR0 only toggles CR0.MP/EM/TS (or is a no-op), hot in NT `SwapContext`
			// (0x8013f609 flips 0x80010031 <-> 0x8001003B/0x8001003F). None of MP/EM/TS affect paging,
			// TLB, or CPU mode; x87/SSE ops load OFF_CR0 fresh. Any other bit bails to the interpreter.
			let src = reg_loc(self.ins.op_register(1)).0;
			let v = self.gget(src, w);
			let new_cr0 = self.b.ins().bor_imm_s(v, CR0_ET as i64);
			let diff = self.b.ins().bxor(cr0, new_cr0);
			let other = self.b.ins().band_imm_s(diff, !((CR0_MP | CR0_EM | CR0_TS) as u64) as i64);
			let only_ts = self.b.ins().icmp_imm_s(IntCC::Equal, other, 0);
			let fast_bb = self.b.create_block();
			let bail_bb = self.b.create_block();
			self.b.set_cold_block(bail_bb);
			self.b.ins().brif(only_ts, fast_bb, &[], bail_bb, &[]);
			let saved = self.flags;
			let saved_dirty = self.rflags_dirty;
			self.b.switch_to_block(bail_bb);
			if self.opts.machine && matches!(self.mode, 16 | 32) {
				// Route CR0.PE/CR0.PG toggles (hot in win2k NTLDR BIOS thunks) through hle_pm_step
				// to avoid TrampCode3, evict_jmp_cache, and an extra interpreter single-step.
				self.emit_pm_hle_step(CB_FAR_PM);
			} else {
				let back = (self.plan.blocks[self.cur_bb].insns.len() - self.idx) as i64;
				let bv = self.b.use_var(self.budget);
				let bv = self.b.ins().iadd_imm_s(bv, back);
				self.b.def_var(self.budget, bv);
				let cur_ip = self.c(self.ip);
				self.store_state(cur_ip);
				let code3 = self.b.ins().iconst(types::I32, 3);
				self.b.ins().return_(&[code3]);
			}
			self.flags = saved;
			self.rflags_dirty = saved_dirty;
			self.b.switch_to_block(fast_bb);
			self.b.ins().store(mf(), new_cr0, self.st, OFF_CR0);
			return false;
		}
		if self.ins.op0_register() == Register::CR3 {
			let src = reg_loc(self.ins.op_register(1)).0;
			let raw = self.gget(src, w);
			let cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
			let pcide = self.b.ins().band_imm_s(cr4, CR4_PCIDE as i64);
			let pcide_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, pcide, 0);
			let cleared = self.b.ins().band_imm_s(raw, !(1u64 << 63) as i64);
			let v = self.b.ins().select(pcide_on, cleared, raw);
			// Reject reserved upper bits beyond the 52-bit architectural physical-address ceiling.
			let rsvd = self.b.ins().band_imm_s(v, 0xFFF0_0000_0000_0000u64 as i64);
			let rsvd_ok = self.b.ins().icmp_imm_s(IntCC::Equal, rsvd, 0);
			self.check(rsvd_ok, GP);
			let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
			if rem != 0 {
				let bv = self.b.use_var(self.budget);
				let bv = self.b.ins().iadd_imm_s(bv, rem);
				self.b.def_var(self.budget, bv);
			}
			let next_v = self.c(self.next);
			if self.opts.machine && matches!(self.mode, 32 | 64) {
				// Try in-place CR3 slot swap (CB_SWAP_CR3 = 0xF3) without clobbering st.cr3 on miss.
				self.b.ins().store(mf(), v, self.st, OFF_SCRATCH);
				self.store_state(next_v);
				let f = self.sym(RELOC_HELPER, HELPER_HLE);
				let id_v = self.b.ins().iconst(types::I32, CB_SWAP_CR3 as i64);
				let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
				let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
				let res = self.b.inst_results(call)[0];
				let is_swap = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
				let chain_bb = self.b.create_block();
				let exit_bb = self.b.create_block();
				self.b.set_cold_block(exit_bb);
				self.b.ins().brif(is_swap, chain_bb, &[], exit_bb, &[]);

				let saved = self.flags;
				self.b.switch_to_block(exit_bb);
				self.b.ins().store(mf(), v, self.st, OFF_CR3);
				let one = self.b.ins().iconst(types::I32, 1);
				self.b.ins().store(mf(), one, self.st, OFF_CR3_DIRTY);
				let two = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[two]);

				self.flags = saved;
				self.b.switch_to_block(chain_bb);
				self.emit_jmp_cache_exit_with_cs(next_v, Some(self.next), true);
				return true;
			}
			if self.opts.machine && self.mode == 16 {
				// Skip cr3_dirty and TrampCode2 when paging is off and CR3 is unchanged
				// (win2k NTLDR 0x03b4 runs `mov eax, cr3; mov cr3, eax` 268K times with CR0.PG == 0).
				let pg = self.b.ins().band_imm_s(cr0, CR0_PG as i64);
				let old_cr3 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR3);
				let diff_cr3 = self.b.ins().bxor(v, old_cr3);
				let nop_cond = self.b.ins().bor(pg, diff_cr3);
				let is_nop = self.b.ins().icmp_imm_s(IntCC::Equal, nop_cond, 0);
				let nop_bb = self.b.create_block();
				let dirty_bb = self.b.create_block();
				self.b.set_cold_block(dirty_bb);
				self.b.ins().brif(is_nop, nop_bb, &[], dirty_bb, &[]);

				let saved = self.flags;
				let saved_dirty = self.rflags_dirty;
				self.b.switch_to_block(nop_bb);
				self.exit_to(next_v, Some(self.next));

				self.flags = saved;
				self.rflags_dirty = saved_dirty;
				self.b.switch_to_block(dirty_bb);
				self.b.ins().store(mf(), v, self.st, OFF_CR3);
				let one = self.b.ins().iconst(types::I32, 1);
				self.b.ins().store(mf(), one, self.st, OFF_CR3_DIRTY);
				self.store_state(next_v);
				let two = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[two]);
				return true;
			}
			self.b.ins().store(mf(), v, self.st, OFF_CR3);
			let one = self.b.ins().iconst(types::I32, 1);
			self.b.ins().store(mf(), one, self.st, OFF_CR3_DIRTY);
			self.store_state(next_v);
			let two = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[two]);
			return true;
		}
		if self.ins.op0_register() == Register::CR4 {
			let src = reg_loc(self.ins.op_register(1)).0;
			let v = self.gget(src, w);
			let old_cr4 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR4);
			let rem = (self.plan.blocks[self.cur_bb].insns.len() - 1 - self.idx) as i64;
			// Fold adjacent CR4.PGE toggle pairs (KiFlushCurrentTb: mov cr4, rax; mov cr4, rcx)
			// into one global TLB flush via CB_FLUSH_TLB_ALL without changing slot_keys or exiting.
			if self.opts.machine && matches!(self.mode, 32 | 64) && self.idx + 1 < self.plan.blocks[self.cur_bb].insns.len() {
				let ins2_meta = &self.plan.blocks[self.cur_bb].insns[self.idx + 1];
				if is_mov_cr4(&ins2_meta.ins) {
					let src2 = reg_loc(ins2_meta.ins.op_register(1)).0;
					let next2 = ins2_meta.next;
					let next2_probe = ins2_meta.probe;
					let v2 = self.gget(src2, w);
					let diff1 = self.b.ins().bxor(old_cr4, v);
					let other_bits = self.b.ins().band_imm_s(diff1, !(CR4_PGE as u64) as i64);
					let only_pge = self.b.ins().icmp_imm_s(IntCC::Equal, other_bits, 0);
					let same_after = self.b.ins().icmp(IntCC::Equal, v2, old_cr4);
					let is_pair = self.b.ins().band(only_pge, same_after);
					let pair_bb = self.b.create_block();
					let slow_bb = self.b.create_block();
					let flush_cb_bb = self.b.create_block();
					let chain2_bb = self.b.create_block();
					self.b.set_cold_block(slow_bb);
					self.b.ins().brif(is_pair, pair_bb, &[], slow_bb, &[]);

					let saved = self.flags;
					self.b.switch_to_block(pair_bb);
					if let Some(p) = next2_probe {
						self.emit_probe(p);
					}
					let pge_chg = self.b.ins().band_imm_s(diff1, CR4_PGE as i64);
					let did_toggle = self.b.ins().icmp_imm_s(IntCC::NotEqual, pge_chg, 0);
					self.b.ins().brif(did_toggle, flush_cb_bb, &[], chain2_bb, &[]);

					self.flags = saved;
					self.b.switch_to_block(flush_cb_bb);
					let f = self.sym(RELOC_HELPER, HELPER_HLE);
					let id_v = self.b.ins().iconst(types::I32, CB_FLUSH_TLB_ALL as i64);
					let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
					let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
					let res = self.b.inst_results(call)[0];
					let ok = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
					self.b.ins().brif(ok, chain2_bb, &[], slow_bb, &[]);

					self.flags = saved;
					self.b.switch_to_block(slow_bb);
					self.b.ins().store(mf(), v, self.st, OFF_CR4);
					if rem != 0 {
						let bv = self.b.use_var(self.budget);
						let bv = self.b.ins().iadd_imm_s(bv, rem);
						self.b.def_var(self.budget, bv);
					}
					let next_v = self.c(self.next);
					self.store_state(next_v);
					let two = self.b.ins().iconst(types::I32, 2);
					self.b.ins().return_(&[two]);

					self.flags = saved;
					self.b.switch_to_block(chain2_bb);
					let next2_v = self.c(next2);
					self.emit_jmp_cache_exit_with_cs(next2_v, Some(next2), true);
					return true;
				}
				// Fold 3-insn CR4.PGE toggle sequences (XP ntoskrnl!KiFlushCurrentTb:
				// mov cr4, eax; or eax, 0x80; mov cr4, eax) into one CB_FLUSH_TLB_ALL call.
				if self.idx + 2 < self.plan.blocks[self.cur_bb].insns.len() {
					let ins2_meta = &self.plan.blocks[self.cur_bb].insns[self.idx + 1];
					let ins3_meta = &self.plan.blocks[self.cur_bb].insns[self.idx + 2];
					let src_full = self.ins.op_register(1).full_register();
					if is_cr4_pge_alu(&ins2_meta.ins)
						&& ins2_meta.ins.op0_register().full_register() == src_full
						&& ins2_meta.ins.op0_register().size() as u32 * 8 == w
						&& is_mov_cr4(&ins3_meta.ins)
						&& ins3_meta.ins.op_register(1).full_register() == src_full
					{
						let alu_m = ins2_meta.ins.mnemonic();
						let imm = ins2_meta.ins.immediate(1) & mask(w);
						let next2_probe = ins2_meta.probe;
						let next3 = ins3_meta.next;
						let next3_probe = ins3_meta.probe;
						let imm_v = self.c(imm);
						let raw_v2 = match alu_m {
							Mnemonic::Or => self.b.ins().bor(v, imm_v),
							Mnemonic::Xor => self.b.ins().bxor(v, imm_v),
							_ => self.b.ins().band(v, imm_v),
						};
						let v2 = self.mask_w(raw_v2, w);
						let diff1 = self.b.ins().bxor(old_cr4, v);
						let other_bits = self.b.ins().band_imm_s(diff1, !(CR4_PGE as u64) as i64);
						let only_pge = self.b.ins().icmp_imm_s(IntCC::Equal, other_bits, 0);
						let same_after = self.b.ins().icmp(IntCC::Equal, v2, old_cr4);
						let is_pair = self.b.ins().band(only_pge, same_after);
						let pair_bb = self.b.create_block();
						let slow_bb = self.b.create_block();
						let flush_cb_bb = self.b.create_block();
						let chain2_bb = self.b.create_block();
						self.b.set_cold_block(slow_bb);
						self.b.ins().brif(is_pair, pair_bb, &[], slow_bb, &[]);

						let saved = self.flags;
						self.b.switch_to_block(pair_bb);
						if let Some(p) = next2_probe {
							self.emit_probe(p);
						}
						if let Some(p) = next3_probe {
							self.emit_probe(p);
						}
						let pge_chg = self.b.ins().band_imm_s(diff1, CR4_PGE as i64);
						let did_toggle = self.b.ins().icmp_imm_s(IntCC::NotEqual, pge_chg, 0);
						self.b.ins().brif(did_toggle, flush_cb_bb, &[], chain2_bb, &[]);

						self.flags = saved;
						self.b.switch_to_block(flush_cb_bb);
						let f = self.sym(RELOC_HELPER, HELPER_HLE);
						let id_v = self.b.ins().iconst(types::I32, CB_FLUSH_TLB_ALL as i64);
						let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
						let call = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
						let res = self.b.inst_results(call)[0];
						let ok = self.b.ins().icmp_imm_s(IntCC::Equal, res, 1);
						self.b.ins().brif(ok, chain2_bb, &[], slow_bb, &[]);

						self.flags = saved;
						self.b.switch_to_block(slow_bb);
						self.b.ins().store(mf(), v, self.st, OFF_CR4);
						if rem != 0 {
							let bv = self.b.use_var(self.budget);
							let bv = self.b.ins().iadd_imm_s(bv, rem);
							self.b.def_var(self.budget, bv);
						}
						let next_v = self.c(self.next);
						self.store_state(next_v);
						let two = self.b.ins().iconst(types::I32, 2);
						self.b.ins().return_(&[two]);

						self.b.switch_to_block(chain2_bb);
						let zero_aux = self.c(0);
						self.flags = Flags::Pending(Pend { op: lazy_op::LOGIC, w, a: v, b: imm_v, res: v2, aux: zero_aux });
						self.gset(src, w, v2);
						let next3_v = self.c(next3);
						self.exit_to(next3_v, Some(next3));
						return true;
					}
				}
			}
			self.b.ins().store(mf(), v, self.st, OFF_CR4);
			let diff = self.b.ins().bxor(old_cr4, v);
			let tlb_chg = self.b.ins().band_imm_s(diff, CR4_TLB_MASK as i64);
			let need_flush = self.b.ins().icmp_imm_s(IntCC::NotEqual, tlb_chg, 0);
			if rem != 0 {
				let bv = self.b.use_var(self.budget);
				let bv = self.b.ins().iadd_imm_s(bv, rem);
				self.b.def_var(self.budget, bv);
			}
			let next_v = self.c(self.next);
			let flush_bb = self.b.create_block();
			let chain_bb = self.b.create_block();
			self.b.ins().brif(need_flush, flush_bb, &[], chain_bb, &[]);

			let saved = self.flags;
			self.b.switch_to_block(flush_bb);
			self.store_state(next_v);
			let two = self.b.ins().iconst(types::I32, 2);
			self.b.ins().return_(&[two]);

			self.flags = saved;
			self.b.switch_to_block(chain_bb);
			self.emit_jmp_cache_exit_with_cs(next_v, Some(self.next), true);
			return true;
		}
		if self.ins.op0_register() == Register::CR8 {
			let old_cr8 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR8);
			let src = reg_loc(self.ins.op_register(1)).0;
			let v = self.gget(src, w);
			let v = self.b.ins().band_imm_s(v, 0xF);
			self.b.ins().store(mf(), v, self.st, OFF_CR8);
			if self.opts.machine {
				// Exit the block when lowering CR8 only if a pending interrupt exists that can
				// now be delivered (irq_pending != 0 or highest LAPIC IRR class > new CR8).
				let lowered = self.b.ins().icmp(IntCC::UnsignedLessThan, v, old_cr8);
				let irq_p = self.b.ins().uload32(mf(), self.st, OFF_IRQ_PENDING);
				let has_irq = self.b.ins().icmp_imm_s(IntCC::NotEqual, irq_p, 0);
				let irr_c = self.b.ins().uload32(mf(), self.st, OFF_IRR_CLASS);
				let unmasked = self.b.ins().icmp(IntCC::UnsignedGreaterThan, irr_c, v);
				let need_exit = self.b.ins().bor(has_irq, unmasked);
				let do_exit = self.b.ins().band(lowered, need_exit);
				let tb = self.b.create_block();
				let fb = self.b.create_block();
				self.b.set_cold_block(tb);
				self.b.ins().brif(do_exit, tb, &[], fb, &[]);
				let saved = self.flags;
				self.b.switch_to_block(tb);
				let next_v = self.c(self.next);
				self.store_state(next_v);
				let two = self.b.ins().iconst(types::I32, 2);
				self.b.ins().return_(&[two]);
				self.flags = saved;
				self.b.switch_to_block(fb);
			}
		} else {
			let off = match self.ins.op_register(1) {
				Register::CR0 => OFF_CR0,
				Register::CR2 => OFF_CR2,
				Register::CR3 => OFF_CR3,
				Register::CR4 => OFF_CR4,
				_ => OFF_CR8,
			};
			let v = self.b.ins().load(types::I64, mf(), self.st, off);
			let dst = reg_loc(self.ins.op_register(0)).0;
			self.gset(dst, w, v);
		}
		false
	}

	fn movnti(&mut self) {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let em = self.b.ins().band_imm_s(cr0, CR0_EM as i64);
		let no_em = self.b.ins().icmp_imm_s(IntCC::Equal, em, 0);
		self.check(no_em, UD);
		let ts = self.b.ins().band_imm_s(cr0, CR0_TS as i64);
		let no_ts = self.b.ins().icmp_imm_s(IntCC::Equal, ts, 0);
		self.check(no_ts, NM);
		let v = self.read_op(1);
		self.write_op(0, v);
	}

	fn load_xmm(&mut self, r: usize) -> (Value, Value) {
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let lo = self.b.ins().load(types::I64, mf(), xp, (r * 16) as i32);
		let hi = self.b.ins().load(types::I64, mf(), xp, (r * 16 + 8) as i32);
		(lo, hi)
	}

	fn store_xmm(&mut self, r: usize, lo: Value, hi: Value) {
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		self.b.ins().store(mf(), lo, xp, (r * 16) as i32);
		self.b.ins().store(mf(), hi, xp, (r * 16 + 8) as i32);
	}

	fn check_sse_align(&mut self, lin: Value) {
		let mis = self.b.ins().band_imm_s(lin, 15);
		let aligned = self.b.ins().icmp_imm_s(IntCC::Equal, mis, 0);
		let mxcsr = self.b.ins().uload32(mf(), self.st, OFF_MXCSR);
		let mm = self.b.ins().band_imm_s(mxcsr, 1 << 17);
		let mm_ok = self.b.ins().icmp_imm_s(IntCC::NotEqual, mm, 0);
		let ok = self.b.ins().bor(aligned, mm_ok);
		self.check(ok, GP);
	}

	fn check_align16(&mut self, lin: Value) {
		let mis = self.b.ins().band_imm_s(lin, 15);
		let aligned = self.b.ins().icmp_imm_s(IntCC::Equal, mis, 0);
		self.check(aligned, GP);
	}

	fn check_align32(&mut self, lin: Value) {
		let mis = self.b.ins().band_imm_s(lin, 31);
		let aligned = self.b.ins().icmp_imm_s(IntCC::Equal, mis, 0);
		self.check(aligned, GP);
	}

	fn load_ymm_hi(&mut self, r: usize) -> (Value, Value) {
		let m = self.b.ins().uload16(types::I64, mf(), self.st, OFF_YMM_ZERO_MASK);
		let bit = self.b.ins().band_imm_s(m, 1i64 << r);
		let is_z = self.b.ins().icmp_imm_s(IntCC::NotEqual, bit, 0);
		let yp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_YMMH_PTR);
		let rlo = self.b.ins().load(types::I64, mf(), yp, (r * 16) as i32);
		let rhi = self.b.ins().load(types::I64, mf(), yp, (r * 16 + 8) as i32);
		let z = self.c(0);
		(self.b.ins().select(is_z, z, rlo), self.b.ins().select(is_z, z, rhi))
	}

	fn store_ymm_hi(&mut self, r: usize, lo: Value, hi: Value) {
		let yp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_YMMH_PTR);
		self.b.ins().store(mf(), lo, yp, (r * 16) as i32);
		self.b.ins().store(mf(), hi, yp, (r * 16 + 8) as i32);
		let m = self.b.ins().uload16(types::I32, mf(), self.st, OFF_YMM_ZERO_MASK);
		let next = self.b.ins().band_imm_s(m, !(1i64 << r));
		let next16 = self.b.ins().ireduce(types::I16, next);
		self.b.ins().store(mf(), next16, self.st, OFF_YMM_ZERO_MASK);
	}

	fn load_ymm_hi_vec(&mut self, r: usize, ty: Type) -> Value {
		let (lo, hi) = self.load_ymm_hi(r);
		self.vec_from_lohi(lo, hi, ty)
	}

	fn store_ymm_hi_vec(&mut self, r: usize, v: Value) {
		let yp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_YMMH_PTR);
		self.b.ins().store(mf(), v, yp, (r * 16) as i32);
		let m = self.b.ins().uload16(types::I32, mf(), self.st, OFF_YMM_ZERO_MASK);
		let next = self.b.ins().band_imm_s(m, !(1i64 << r));
		let next16 = self.b.ins().ireduce(types::I16, next);
		self.b.ins().store(mf(), next16, self.st, OFF_YMM_ZERO_MASK);
	}

	fn load_vec_lanes(&mut self, r: usize, ty: Type, wide: bool) -> [Value; 2] {
		let v0 = self.load_xmm_vec(r, ty);
		let v1 = if wide { self.load_ymm_hi_vec(r, ty) } else { v0 };
		[v0, v1]
	}

	fn read_src_lanes(&mut self, op: u32, ty: Type, align_bytes: usize, wide: bool) -> [Value; 2] {
		if self.ins.op_kind(op) == OpKind::Memory {
			if wide {
				let a = self.mem_lin(32, None);
				if align_bytes == 32 {
					self.check_align32(a);
				}
				let (l0, h0, l1, h1) = self.mem_read_32(a);
				[self.vec_from_lohi(l0, h0, ty), self.vec_from_lohi(l1, h1, ty)]
			} else {
				let v = self.read_src128(op, ty, align_bytes == 16);
				[v, v]
			}
		} else {
			let r = xmm_idx(self.ins.op_register(op));
			self.load_vec_lanes(r, ty, wide)
		}
	}

	fn store_vec_lanes(&mut self, r: usize, res: [Value; 2], wide: bool, vex: bool) {
		self.store_xmm_vec(r, res[0]);
		if wide {
			self.store_ymm_hi_vec(r, res[1]);
		} else if vex {
			self.mark_ymm_zero(1u16 << r);
		}
	}

	fn zero_vec(&mut self, ty: Type) -> Value {
		let zbytes = [0u8; 16];
		let zconst = self.b.func.dfg.constants.insert(ConstantData::from(&zbytes[..]));
		self.b.ins().vconst(ty, zconst)
	}

	fn ones_vec(&mut self, ty: Type) -> Value {
		let obytes = [0xFFu8; 16];
		let oconst = self.b.func.dfg.constants.insert(ConstantData::from(&obytes[..]));
		self.b.ins().vconst(ty, oconst)
	}

	fn vex_zero(&mut self, zero_all: bool) {
		self.check_avx_enabled();
		let count = if self.is64() { 16 } else { 8 };
		if zero_all {
			let z = self.c(0);
			for r in 0..count {
				self.store_xmm(r, z, z);
			}
		}
		let mask = if self.is64() { 0xFFFF } else { 0x00FF };
		self.mark_ymm_zero(mask);
	}

	fn simd_mov(&mut self, aligned: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let align_sz = if !aligned { 0 } else if wide { 32 } else { 16 };
		if self.ins.op0_kind() == OpKind::Memory {
			let r1 = xmm_idx(self.ins.op_register(1));
			let a = self.mem_lin(if wide { 32 } else { 16 }, None);
			if align_sz == 32 {
				self.check_align32(a);
			} else if align_sz == 16 {
				if vex {
					self.check_align16(a);
				} else {
					self.check_sse_align(a);
				}
			}
			let (l0, h0) = self.load_xmm(r1);
			if wide {
				let (l1, h1) = self.load_ymm_hi(r1);
				self.mem_write_block(a, 8, &[l0, h0, l1, h1]);
			} else {
				self.mem_write_block(a, 8, &[l0, h0]);
			}
		} else {
			let r0 = xmm_idx(self.ins.op_register(0));
			if self.ins.op1_kind() == OpKind::Memory {
				let a = self.mem_lin(if wide { 32 } else { 16 }, None);
				if align_sz == 32 {
					self.check_align32(a);
				} else if align_sz == 16 {
					if vex {
						self.check_align16(a);
					} else {
						self.check_sse_align(a);
					}
				}
				if wide {
					let (l0, h0, l1, h1) = self.mem_read_32(a);
					self.store_xmm(r0, l0, h0);
					self.store_ymm_hi(r0, l1, h1);
				} else {
					let (lo, hi) = self.mem_read_16(a);
					self.store_xmm(r0, lo, hi);
					if vex {
						self.mark_ymm_zero(1u16 << r0);
					}
				}
			} else {
				let r1 = xmm_idx(self.ins.op_register(1));
				let (l0, h0) = self.load_xmm(r1);
				self.store_xmm(r0, l0, h0);
				if wide {
					let (l1, h1) = self.load_ymm_hi(r1);
					self.store_ymm_hi(r0, l1, h1);
				} else if vex {
					self.mark_ymm_zero(1u16 << r0);
				}
			}
		}
	}

	fn simd_mov_dq(&mut self, quad: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let n = if quad { 8 } else { 4 };
		if self.ins.op0_kind() == OpKind::Register && self.ins.op0_register().is_xmm() {
			let r0 = xmm_idx(self.ins.op_register(0));
			let lo = match self.ins.op1_kind() {
				OpKind::Register if self.ins.op1_register().is_xmm() => {
					let r1 = xmm_idx(self.ins.op_register(1));
					let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
					self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
				}
				OpKind::Memory => {
					let a = self.mem_lin(n as u64, None);
					self.mem_read(a, n)
				}
				_ => self.read_op(1),
			};
			let z = self.c(0);
			self.store_xmm(r0, lo, z);
			if vex {
				self.mark_ymm_zero(1u16 << r0);
			}
		} else {
			let r1 = xmm_idx(self.ins.op_register(1));
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let lo = if quad {
				self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
			} else {
				self.b.ins().uload32(mf(), xp, (r1 * 16) as i32)
			};
			if self.ins.op0_kind() == OpKind::Memory {
				let a = self.mem_lin(n as u64, None);
				self.mem_write(a, n, lo);
			} else {
				self.write_op(0, lo);
			}
		}
	}

	fn sse_mov_hl(&mut self, hl: bool) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		if hl {
			let hi = self.b.ins().load(types::I64, mf(), xp, (r1 * 16 + 8) as i32);
			self.b.ins().store(mf(), hi, xp, (r0 * 16) as i32);
		} else {
			let lo = self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32);
			self.b.ins().store(mf(), lo, xp, (r0 * 16 + 8) as i32);
		}
	}

	fn vex_mov_hl(&mut self, hl: bool) {
		self.check_avx_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		let r2 = xmm_idx(self.ins.op_register(2));
		let (lo1, hi1) = self.load_xmm(r1);
		let (lo2, hi2) = self.load_xmm(r2);
		if hl {
			self.store_xmm(r0, hi2, hi1);
		} else {
			self.store_xmm(r0, lo1, lo2);
		}
		self.mark_ymm_zero(1u16 << r0);
	}

	fn sse_mov_lh_mem(&mut self, high: bool) {
		self.check_sse_enabled();
		let off_in_xmm = if high { 8 } else { 0 };
		if self.ins.op0_kind() == OpKind::Memory {
			let r1 = xmm_idx(self.ins.op_register(1));
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let v = self.b.ins().load(types::I64, mf(), xp, (r1 * 16 + off_in_xmm) as i32);
			let a = self.mem_lin(8, None);
			self.mem_write(a, 8, v);
		} else {
			let r0 = xmm_idx(self.ins.op_register(0));
			let a = self.mem_lin(8, None);
			let v = self.mem_read(a, 8);
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			self.b.ins().store(mf(), v, xp, (r0 * 16 + off_in_xmm) as i32);
		}
	}

	fn vex_mov_lh_mem(&mut self, high: bool) {
		self.check_avx_enabled();
		let off_in_xmm = if high { 8 } else { 0 };
		if self.ins.op0_kind() == OpKind::Memory {
			let r1 = xmm_idx(self.ins.op_register(1));
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let v = self.b.ins().load(types::I64, mf(), xp, (r1 * 16 + off_in_xmm) as i32);
			let a = self.mem_lin(8, None);
			self.mem_write(a, 8, v);
		} else {
			let r0 = xmm_idx(self.ins.op_register(0));
			let r1 = xmm_idx(self.ins.op_register(1));
			let a = self.mem_lin(8, None);
			let v = self.mem_read(a, 8);
			let (lo1, hi1) = self.load_xmm(r1);
			if high {
				self.store_xmm(r0, lo1, v);
			} else {
				self.store_xmm(r0, v, hi1);
			}
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn simd_bitop(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		if matches!(m, Pxor | Xorps | Xorpd | Vpxor | Vxorps | Vxorpd)
			&& self.ins.op_kind(src2_op) == OpKind::Register
			&& self.ins.op_register(src1_op) == self.ins.op_register(src2_op)
		{
			let z = self.c(0);
			self.store_xmm(r0, z, z);
			if wide {
				self.store_ymm_hi(r0, z, z);
			} else if vex {
				self.mark_ymm_zero(1u16 << r0);
			}
			return;
		}
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I64X2, wide);
		let b_lanes = self.read_src_lanes(src2_op, types::I64X2, if vex { 0 } else { 16 }, wide);
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			let (a, b) = (a_lanes[l], b_lanes[l]);
			res[l] = match m {
				Pxor | Xorps | Xorpd | Vpxor | Vxorps | Vxorpd => self.b.ins().bxor(a, b),
				Por | Orps | Orpd | Vpor | Vorps | Vorpd => self.b.ins().bor(a, b),
				Pand | Andps | Andpd | Vpand | Vandps | Vandpd => self.b.ins().band(a, b),
				_ => {
					let na = self.b.ins().bnot(a);
					self.b.ins().band(na, b)
				}
			};
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn load_xmm_vec(&mut self, r: usize, ty: Type) -> Value {
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		self.b.ins().load(ty, mf(), xp, (r * 16) as i32)
	}

	fn store_xmm_vec(&mut self, r: usize, v: Value) {
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		self.b.ins().store(mf(), v, xp, (r * 16) as i32);
	}

	fn vec_from_lohi(&mut self, lo: Value, hi: Value, ty: Type) -> Value {
		let v = self.b.ins().scalar_to_vector(types::I64X2, lo);
		let v = self.b.ins().insertlane(v, hi, 1);
		if ty == types::I64X2 {
			v
		} else {
			self.b.ins().bitcast(ty, MemFlagsData::new().with_endianness(Endianness::Little), v)
		}
	}

	fn read_src128(&mut self, op: u32, ty: Type, align_check: bool) -> Value {
		if self.ins.op_kind(op) == OpKind::Memory {
			let a = self.mem_lin(16, None);
			if align_check {
				self.check_sse_align(a);
			}
			let (lo, hi) = self.mem_read_16(a);
			self.vec_from_lohi(lo, hi, ty)
		} else {
			let r = xmm_idx(self.ins.op_register(op));
			self.load_xmm_vec(r, ty)
		}
	}

	fn read_src64_vec(&mut self, op: u32, ty: Type) -> Value {
		if self.ins.op_kind(op) == OpKind::Memory {
			let n = self.ins.memory_size().size();
			let a = self.mem_lin(n as u64, None);
			let v = self.mem_read(a, n);
			let vec64 = self.b.ins().scalar_to_vector(types::I64X2, v);
			if ty == types::I64X2 {
				vec64
			} else {
				self.b.ins().bitcast(ty, MemFlagsData::new().with_endianness(Endianness::Little), vec64)
			}
		} else {
			let r = xmm_idx(self.ins.op_register(op));
			self.load_xmm_vec(r, ty)
		}
	}

	fn read_scalar_fp(&mut self, op: u32, single: bool) -> Value {
		if self.ins.op_kind(op) == OpKind::Memory {
			let n = if single { 4 } else { 8 };
			let a = self.mem_lin(n, None);
			let v = self.mem_read(a, n as usize);
			if single {
				let v32 = self.b.ins().ireduce(types::I32, v);
				self.b.ins().bitcast(types::F32, MemFlagsData::new(), v32)
			} else {
				self.b.ins().bitcast(types::F64, MemFlagsData::new(), v)
			}
		} else {
			let r = xmm_idx(self.ins.op_register(op));
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let ty = if single { types::F32 } else { types::F64 };
			self.b.ins().load(ty, mf(), xp, (r * 16) as i32)
		}
	}

	fn write_scalar_fp(&mut self, r: usize, v: Value) {
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		self.b.ins().store(mf(), v, xp, (r * 16) as i32);
	}

	fn sse_mov_scalar(&mut self, single: bool) {
		self.check_sse_enabled();
		let n = if single { 4u64 } else { 8u64 };
		if self.ins.op0_kind() == OpKind::Memory {
			let r1 = xmm_idx(self.ins.op_register(1));
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let lo = if single {
				self.b.ins().uload32(mf(), xp, (r1 * 16) as i32)
			} else {
				self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
			};
			let a = self.mem_lin(n, None);
			self.mem_write(a, n as usize, lo);
		} else {
			let r0 = xmm_idx(self.ins.op_register(0));
			if self.ins.op1_kind() == OpKind::Memory {
				let a = self.mem_lin(n, None);
				let lo = self.mem_read(a, n as usize);
				let z = self.c(0);
				self.store_xmm(r0, lo, z);
			} else {
				let r1 = xmm_idx(self.ins.op_register(1));
				let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
				if single {
					let v32 = self.b.ins().load(types::I32, mf(), xp, (r1 * 16) as i32);
					self.b.ins().store(mf(), v32, xp, (r0 * 16) as i32);
				} else {
					let v64 = self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32);
					self.b.ins().store(mf(), v64, xp, (r0 * 16) as i32);
				}
			}
		}
	}

	fn vex_mov_scalar(&mut self, single: bool) {
		self.check_avx_enabled();
		let n = if single { 4u64 } else { 8u64 };
		if self.ins.op0_kind() == OpKind::Memory {
			let r1 = xmm_idx(self.ins.op_register(1));
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let lo = if single {
				self.b.ins().uload32(mf(), xp, (r1 * 16) as i32)
			} else {
				self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
			};
			let a = self.mem_lin(n, None);
			self.mem_write(a, n as usize, lo);
		} else if self.ins.op_count() == 2 {
			let r0 = xmm_idx(self.ins.op_register(0));
			let a = self.mem_lin(n, None);
			let lo = self.mem_read(a, n as usize);
			let z = self.c(0);
			self.store_xmm(r0, lo, z);
			self.mark_ymm_zero(1u16 << r0);
		} else {
			let r0 = xmm_idx(self.ins.op_register(0));
			let r1 = xmm_idx(self.ins.op_register(1));
			let r2 = xmm_idx(self.ins.op_register(2));
			let (lo1, hi1) = self.load_xmm(r1);
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			let lo = if single {
				let lo2 = self.b.ins().uload32(mf(), xp, (r2 * 16) as i32);
				let upper = self.b.ins().band_imm_s(lo1, !0xFFFF_FFFFi64);
				self.b.ins().bor(upper, lo2)
			} else {
				self.b.ins().load(types::I64, mf(), xp, (r2 * 16) as i32)
			};
			self.store_xmm(r0, lo, hi1);
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	/// Matches vibe-cpu `approx()` bit-for-bit on a single f32 value.
	fn approx_scalar(&mut self, fb: Value, rsq: bool) -> Value {
		let b_i32 = self.b.ins().bitcast(types::I32, MemFlagsData::new(), fb);
		let sign = self.b.ins().band_imm_s(b_i32, 0x8000_0000u32 as i32 as i64);
		let abs_b = self.b.ins().band_imm_s(b_i32, 0x7FFF_FFFFi64);
		let exp = self.b.ins().band_imm_s(b_i32, 0x7F80_0000i64);
		let is_nan = self.b.ins().icmp_imm_s(IntCC::SignedGreaterThan, abs_b, 0x7F80_0000i64);
		let is_den_zero = self.b.ins().icmp_imm_s(IntCC::Equal, exp, 0);

		let f64_v = self.b.ins().fpromote(types::F64, fb);
		let one_f64 = self.b.ins().f64const(1.0f64);
		let denom = if rsq { self.b.ins().sqrt(f64_v) } else { f64_v };
		let res_f64 = self.b.ins().fdiv(one_f64, denom);
		let res_f32 = self.b.ins().fdemote(types::F32, res_f64);
		let math = self.b.ins().bitcast(types::I32, MemFlagsData::new(), res_f32);

		let math = if rsq {
			let is_neg = self.b.ins().icmp_imm_s(IntCC::SignedLessThan, b_i32, 0);
			let qnan_indef = self.b.ins().iconst(types::I32, 0xFFC0_0000u32 as i32 as i64);
			self.b.ins().select(is_neg, qnan_indef, math)
		} else {
			let out_exp = self.b.ins().band_imm_s(math, 0x7F80_0000i64);
			let out_exp_zero = self.b.ins().icmp_imm_s(IntCC::Equal, out_exp, 0);
			self.b.ins().select(out_exp_zero, sign, math)
		};

		let zero_val = self.b.ins().bor_imm_s(sign, 0x7F80_0000i64);
		let res = self.b.ins().select(is_den_zero, zero_val, math);
		let nan_val = self.b.ins().bor_imm_s(b_i32, 0x0040_0000i64);
		let res = self.b.ins().select(is_nan, nan_val, res);
		self.b.ins().bitcast(types::F32, MemFlagsData::new(), res)
	}

	/// Matches vibe-cpu `approx()` bit-for-bit across all 4 f32 lanes of an F32X4 vector.
	fn approx_vec(&mut self, src: Value, rsq: bool) -> Value {
		let le = MemFlagsData::new().with_endianness(Endianness::Little);
		let b_i32 = self.b.ins().bitcast(types::I32X4, le, src);
		let splat32 = |this: &mut Self, v: i64| {
			let c = this.b.ins().iconst(types::I32, v);
			this.b.ins().splat(types::I32X4, c)
		};
		let sign_mask = splat32(self, 0x8000_0000u32 as i32 as i64);
		let abs_mask = splat32(self, 0x7FFF_FFFFi64);
		let exp_mask = splat32(self, 0x7F80_0000i64);
		let zero_v = self.zero_vec(types::I32X4);

		let sign = self.b.ins().band(b_i32, sign_mask);
		let abs_b = self.b.ins().band(b_i32, abs_mask);
		let exp = self.b.ins().band(b_i32, exp_mask);
		let is_nan = self.b.ins().icmp(IntCC::SignedGreaterThan, abs_b, exp_mask);
		let is_den_zero = self.b.ins().icmp(IntCC::Equal, exp, zero_v);

		let lo_f64 = self.b.ins().fvpromote_low(src);
		let b_i8 = self.b.ins().bitcast(types::I8X16, le, src);
		let hi_shuf_m = [8u8, 9, 10, 11, 12, 13, 14, 15, 8, 9, 10, 11, 12, 13, 14, 15];
		let hi_id = self.b.func.dfg.immediates.push(ConstantData::from(&hi_shuf_m[..]));
		let hi_b = self.b.ins().shuffle(b_i8, b_i8, hi_id);
		let hi_f32 = self.b.ins().bitcast(types::F32X4, le, hi_b);
		let hi_f64 = self.b.ins().fvpromote_low(hi_f32);

		let one_s = self.b.ins().f64const(1.0f64);
		let one_v = self.b.ins().splat(types::F64X2, one_s);
		let (lo_d, hi_d) = if rsq {
			(self.b.ins().sqrt(lo_f64), self.b.ins().sqrt(hi_f64))
		} else {
			(lo_f64, hi_f64)
		};
		let lo_inv = self.b.ins().fdiv(one_v, lo_d);
		let hi_inv = self.b.ins().fdiv(one_v, hi_d);
		let lo_f32_out = self.b.ins().fvdemote(lo_inv);
		let hi_f32_out = self.b.ins().fvdemote(hi_inv);
		let lo_out_b = self.b.ins().bitcast(types::I8X16, le, lo_f32_out);
		let hi_out_b = self.b.ins().bitcast(types::I8X16, le, hi_f32_out);
		let join_m = [0u8, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23];
		let join_id = self.b.func.dfg.immediates.push(ConstantData::from(&join_m[..]));
		let math_b = self.b.ins().shuffle(lo_out_b, hi_out_b, join_id);
		let math = self.b.ins().bitcast(types::I32X4, le, math_b);

		let math = if rsq {
			let is_neg = self.b.ins().icmp(IntCC::SignedLessThan, b_i32, zero_v);
			let qnan_indef = splat32(self, 0xFFC0_0000u32 as i32 as i64);
			self.b.ins().bitselect(is_neg, qnan_indef, math)
		} else {
			let out_exp = self.b.ins().band(math, exp_mask);
			let out_exp_zero = self.b.ins().icmp(IntCC::Equal, out_exp, zero_v);
			self.b.ins().bitselect(out_exp_zero, sign, math)
		};

		let zero_val = self.b.ins().bor(sign, exp_mask);
		let res = self.b.ins().bitselect(is_den_zero, zero_val, math);
		let qnan_bit = splat32(self, 0x0040_0000i64);
		let nan_val = self.b.ins().bor(b_i32, qnan_bit);
		let res = self.b.ins().bitselect(is_nan, nan_val, res);
		self.b.ins().bitcast(types::F32X4, le, res)
	}

	fn sse_scalar_fp(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let single = matches!(m, Addss | Subss | Mulss | Divss | Sqrtss | Minss | Maxss | Rcpss | Rsqrtss);
		let r0 = xmm_idx(self.ins.op_register(0));
		let fb = self.read_scalar_fp(1, single);
		let res = if matches!(m, Sqrtss | Sqrtsd) {
			self.b.ins().sqrt(fb)
		} else if matches!(m, Rcpss | Rsqrtss) {
			self.approx_scalar(fb, m == Rsqrtss)
		} else {
			let fa = self.read_scalar_fp(0, single);
			match m {
				Addss | Addsd => self.b.ins().fadd(fa, fb),
				Subss | Subsd => self.b.ins().fsub(fa, fb),
				Mulss | Mulsd => self.b.ins().fmul(fa, fb),
				Divss | Divsd => self.b.ins().fdiv(fa, fb),
				Minss | Minsd => {
					let c = self.b.ins().fcmp(FloatCC::LessThan, fa, fb);
					self.b.ins().select(c, fa, fb)
				}
				Maxss | Maxsd => {
					let c = self.b.ins().fcmp(FloatCC::GreaterThan, fa, fb);
					self.b.ins().select(c, fa, fb)
				}
				_ => unreachable!(),
			}
		};
		self.write_scalar_fp(r0, res);
	}

	fn vex_scalar_fp(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_avx_enabled();
		let single = matches!(m, Vaddss | Vsubss | Vmulss | Vdivss | Vsqrtss | Vminss | Vmaxss | Vrcpss | Vrsqrtss);
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		let fb = self.read_scalar_fp(2, single);
		let res = if matches!(m, Vsqrtss | Vsqrtsd) {
			self.b.ins().sqrt(fb)
		} else if matches!(m, Vrcpss | Vrsqrtss) {
			self.approx_scalar(fb, m == Vrsqrtss)
		} else {
			let fa = self.read_scalar_fp(1, single);
			match m {
				Vaddss | Vaddsd => self.b.ins().fadd(fa, fb),
				Vsubss | Vsubsd => self.b.ins().fsub(fa, fb),
				Vmulss | Vmulsd => self.b.ins().fmul(fa, fb),
				Vdivss | Vdivsd => self.b.ins().fdiv(fa, fb),
				Vminss | Vminsd => {
					let c = self.b.ins().fcmp(FloatCC::LessThan, fa, fb);
					self.b.ins().select(c, fa, fb)
				}
				Vmaxss | Vmaxsd => {
					let c = self.b.ins().fcmp(FloatCC::GreaterThan, fa, fb);
					self.b.ins().select(c, fa, fb)
				}
				_ => unreachable!(),
			}
		};
		if r0 != r1 {
			let (lo1, hi1) = self.load_xmm(r1);
			self.store_xmm(r0, lo1, hi1);
		}
		self.write_scalar_fp(r0, res);
		self.mark_ymm_zero(1u16 << r0);
	}

	fn simd_cmp(&mut self, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let m = self.ins.mnemonic();
		let scalar = matches!(m, Cmpss | Cmpsd | Vcmpss | Vcmpsd);
		let single = matches!(m, Cmpps | Cmpss | Vcmpps | Vcmpss);
		let pred = if vex { self.ins.immediate8() & 31 } else { self.ins.immediate8() & 7 } & 15;
		let fcc = match pred {
			0 => Some(FloatCC::Equal),
			1 => Some(FloatCC::LessThan),
			2 => Some(FloatCC::LessThanOrEqual),
			3 => Some(FloatCC::Unordered),
			4 => Some(FloatCC::NotEqual),
			5 => Some(FloatCC::UnorderedOrGreaterThanOrEqual),
			6 => Some(FloatCC::UnorderedOrGreaterThan),
			7 => Some(FloatCC::Ordered),
			8 => Some(FloatCC::UnorderedOrEqual),
			9 => Some(FloatCC::UnorderedOrLessThan),
			10 => Some(FloatCC::UnorderedOrLessThanOrEqual),
			12 => Some(FloatCC::OrderedNotEqual),
			13 => Some(FloatCC::GreaterThanOrEqual),
			14 => Some(FloatCC::GreaterThan),
			_ => None, // 11 = false, 15 = true
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		if scalar {
			let fa = self.read_scalar_fp(src1_op, single);
			let fb = self.read_scalar_fp(src2_op, single);
			let bit = match fcc {
				Some(cc) => self.b.ins().fcmp(cc, fa, fb),
				None => self.b.ins().iconst(types::I8, (pred == 15) as i64),
			};
			let b_i64 = self.b2i(bit);
			let m64 = self.b.ins().ineg(b_i64);
			if vex && r0 != xmm_idx(self.ins.op_register(1)) {
				let (lo1, hi1) = self.load_xmm(xmm_idx(self.ins.op_register(1)));
				self.store_xmm(r0, lo1, hi1);
			}
			let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
			if single {
				let m32 = self.b.ins().ireduce(types::I32, m64);
				self.b.ins().store(mf(), m32, xp, (r0 * 16) as i32);
			} else {
				self.b.ins().store(mf(), m64, xp, (r0 * 16) as i32);
			}
			if vex {
				self.mark_ymm_zero(1u16 << r0);
			}
			return;
		}
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let fty = if single { types::F32X4 } else { types::F64X2 };
		let ity = if single { types::I32X4 } else { types::I64X2 };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), fty, wide);
		let b_lanes = self.read_src_lanes(src2_op, fty, if vex { 0 } else { 16 }, wide);
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			res[l] = match fcc {
				Some(cc) => self.b.ins().fcmp(cc, a_lanes[l], b_lanes[l]),
				None if pred == 15 => self.ones_vec(ity),
				None => self.zero_vec(ity),
			};
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn round_fp_val(&mut self, raw: Value, ty: Type) -> Value {
		self.round_fp_val_mode(raw, ty, false)
	}

	fn round_fp_val_mode(&mut self, raw: Value, ty: Type, trunc_fp: bool) -> Value {
		let mxcsr = self.b.ins().uload32(mf(), self.st, OFF_MXCSR);
		let rc = self.b.ins().ushr_imm_s(mxcsr, 13);
		let rc = self.b.ins().band_imm_s(rc, 3);
		let b_rn = self.b.create_block();
		let b_not_rn = self.b.create_block();
		let b_rd = self.b.create_block();
		let b_not_rd = self.b.create_block();
		let b_ru = self.b.create_block();
		let b_rz = self.b.create_block();
		let b_done = self.b.create_block();
		self.b.append_block_param(b_done, ty);

		let is_rn = self.b.ins().icmp_imm_s(IntCC::Equal, rc, 0);
		self.b.ins().brif(is_rn, b_rn, &[], b_not_rn, &[]);

		self.b.switch_to_block(b_rn);
		let r0 = self.b.ins().nearest(raw);
		self.b.ins().jump(b_done, &[BlockArg::Value(r0)]);

		self.b.switch_to_block(b_not_rn);
		let is_rd = self.b.ins().icmp_imm_s(IntCC::Equal, rc, 1);
		self.b.ins().brif(is_rd, b_rd, &[], b_not_rd, &[]);

		self.b.switch_to_block(b_rd);
		let r1 = self.b.ins().floor(raw);
		self.b.ins().jump(b_done, &[BlockArg::Value(r1)]);

		self.b.switch_to_block(b_not_rd);
		let is_ru = self.b.ins().icmp_imm_s(IntCC::Equal, rc, 2);
		self.b.ins().brif(is_ru, b_ru, &[], b_rz, &[]);

		self.b.switch_to_block(b_ru);
		let r2 = self.b.ins().ceil(raw);
		self.b.ins().jump(b_done, &[BlockArg::Value(r2)]);

		self.b.switch_to_block(b_rz);
		let r3 = if trunc_fp { self.b.ins().trunc(raw) } else { raw };
		self.b.ins().jump(b_done, &[BlockArg::Value(r3)]);

		self.b.switch_to_block(b_done);
		self.b.block_params(b_done)[0]
	}

	fn sse_cvt_fp(&mut self, ss2sd: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let r0 = xmm_idx(self.ins.op_register(0));
		let src_op = if vex { 2 } else { 1 };
		let fb = self.read_scalar_fp(src_op, ss2sd);
		let res = if ss2sd {
			self.b.ins().fpromote(types::F64, fb)
		} else {
			self.b.ins().fdemote(types::F32, fb)
		};
		if vex {
			let r1 = xmm_idx(self.ins.op_register(1));
			if r0 != r1 {
				let (lo1, hi1) = self.load_xmm(r1);
				self.store_xmm(r0, lo1, hi1);
			}
			self.mark_ymm_zero(1u16 << r0);
		}
		self.write_scalar_fp(r0, res);
	}

	fn sse_cvtsi2fp(&mut self, single: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let r0 = xmm_idx(self.ins.op_register(0));
		let src_op = if vex { 2 } else { 1 };
		let bits = self.op_bits(src_op);
		let v = self.read_op(src_op);
		let iv = if bits == 32 { self.b.ins().ireduce(types::I32, v) } else { v };
		let dst_ty = if single { types::F32 } else { types::F64 };
		let res = self.b.ins().fcvt_from_sint(dst_ty, iv);
		if vex {
			let r1 = xmm_idx(self.ins.op_register(1));
			if r0 != r1 {
				let (lo1, hi1) = self.load_xmm(r1);
				self.store_xmm(r0, lo1, hi1);
			}
			self.mark_ymm_zero(1u16 << r0);
		}
		self.write_scalar_fp(r0, res);
	}

	fn sse_cvtfp2si(&mut self, single: bool, trunc: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let dst_bits = self.op_bits(0);
		let raw_fb = self.read_scalar_fp(1, single);
		let fb = if trunc { raw_fb } else { self.round_fp_val(raw_fb, if single { types::F32 } else { types::F64 }) };
		let (in_range, sat, indef) = match (single, dst_bits) {
			(true, 32) => {
				let lo = self.b.ins().f32const(-2147483648.0f32);
				let hi = self.b.ins().f32const(2147483648.0f32);
				let ok_lo = self.b.ins().fcmp(FloatCC::GreaterThanOrEqual, fb, lo);
				let ok_hi = self.b.ins().fcmp(FloatCC::LessThan, fb, hi);
				let sat32 = self.b.ins().fcvt_to_sint_sat(types::I32, fb);
				(self.b.ins().band(ok_lo, ok_hi), self.b.ins().uextend(types::I64, sat32), self.c(0x8000_0000))
			}
			(true, _) => {
				let lo = self.b.ins().f32const(-9223372036854775808.0f32);
				let hi = self.b.ins().f32const(9223372036854775808.0f32);
				let ok_lo = self.b.ins().fcmp(FloatCC::GreaterThanOrEqual, fb, lo);
				let ok_hi = self.b.ins().fcmp(FloatCC::LessThan, fb, hi);
				let sat64 = self.b.ins().fcvt_to_sint_sat(types::I64, fb);
				(self.b.ins().band(ok_lo, ok_hi), sat64, self.c(i64::MIN as u64))
			}
			(false, 32) => {
				let lo = self.b.ins().f64const(-2147483649.0f64);
				let hi = self.b.ins().f64const(2147483648.0f64);
				let ok_lo = self.b.ins().fcmp(FloatCC::GreaterThan, fb, lo);
				let ok_hi = self.b.ins().fcmp(FloatCC::LessThan, fb, hi);
				let sat32 = self.b.ins().fcvt_to_sint_sat(types::I32, fb);
				(self.b.ins().band(ok_lo, ok_hi), self.b.ins().uextend(types::I64, sat32), self.c(0x8000_0000))
			}
			(false, _) => {
				let lo = self.b.ins().f64const(-9223372036854775808.0f64);
				let hi = self.b.ins().f64const(9223372036854775808.0f64);
				let ok_lo = self.b.ins().fcmp(FloatCC::GreaterThanOrEqual, fb, lo);
				let ok_hi = self.b.ins().fcmp(FloatCC::LessThan, fb, hi);
				let sat64 = self.b.ins().fcvt_to_sint_sat(types::I64, fb);
				(self.b.ins().band(ok_lo, ok_hi), sat64, self.c(i64::MIN as u64))
			}
		};
		let res = self.b.ins().select(in_range, sat, indef);
		self.write_op(0, res);
	}

	fn cvt_pd2dq_lane(&mut self, src: Value, round: bool) -> Value {
		let v = if round { self.round_fp_val(src, types::F64X2) } else { src };
		let lo_f = self.b.ins().f64const(if round { -2147483648.0f64 } else { -2147483649.0f64 });
		let hi_f = self.b.ins().f64const(2147483648.0f64);
		let indef = self.b.ins().iconst(types::I32, 0x8000_0000u32 as i32 as i64);
		let mut res = self.zero_vec(types::I32X4);
		for lane in 0..2u8 {
			let f = self.b.ins().extractlane(v, lane);
			let ok_lo = self.b.ins().fcmp(if round { FloatCC::GreaterThanOrEqual } else { FloatCC::GreaterThan }, f, lo_f);
			let ok_hi = self.b.ins().fcmp(FloatCC::LessThan, f, hi_f);
			let ok = self.b.ins().band(ok_lo, ok_hi);
			let sat = self.b.ins().fcvt_to_sint_sat(types::I32, f);
			let r = self.b.ins().select(ok, sat, indef);
			res = self.b.ins().insertlane(res, r, lane);
		}
		res
	}

	fn simd_packed_cvt(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		match m {
			Cvtps2pd | Vcvtps2pd | Cvtdq2pd | Vcvtdq2pd => {
				let is_fp = matches!(m, Cvtps2pd | Vcvtps2pd);
				let ty = if is_fp { types::F32X4 } else { types::I32X4 };
				let src = if wide {
					self.read_src128(1, ty, false)
				} else {
					self.read_src64_vec(1, ty)
				};
				let mut res = [src; 2];
				for l in 0..lanes {
					let lane_src = if l == 0 {
						src
					} else {
						let bsrc = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), src);
						let shuf = [8u8, 9, 10, 11, 12, 13, 14, 15, 8, 9, 10, 11, 12, 13, 14, 15];
						let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&shuf[..]));
						let hi = self.b.ins().shuffle(bsrc, bsrc, imm_id);
						self.b.ins().bitcast(ty, MemFlagsData::new().with_endianness(Endianness::Little), hi)
					};
					res[l] = if is_fp {
						self.b.ins().fvpromote_low(lane_src)
					} else {
						let w = self.b.ins().swiden_low(lane_src);
						self.b.ins().fcvt_from_sint(types::F64X2, w)
					};
				}
				self.store_vec_lanes(r0, res, wide, vex);
			}
			Cvtpd2ps | Vcvtpd2ps | Cvtpd2dq | Vcvtpd2dq | Cvttpd2dq | Vcvttpd2dq => {
				let src = self.read_src_lanes(1, types::F64X2, if vex { 0 } else { 16 }, wide);
				let mut out_lo = [src[0]; 2];
				for l in 0..lanes {
					let v = match m {
						Cvtpd2ps | Vcvtpd2ps => self.b.ins().fvdemote(src[l]),
						Cvtpd2dq | Vcvtpd2dq => self.cvt_pd2dq_lane(src[l], true),
						_ => self.cvt_pd2dq_lane(src[l], false),
					};
					out_lo[l] = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), v);
				}
				let res = if wide {
					let lo64 = self.b.ins().extractlane(out_lo[0], 0);
					let hi64 = self.b.ins().extractlane(out_lo[1], 0);
					self.vec_from_lohi(lo64, hi64, types::I64X2)
				} else {
					out_lo[0]
				};
				self.store_xmm_vec(r0, res);
				if vex {
					self.mark_ymm_zero(1u16 << r0);
				}
			}
			Cvtdq2ps | Vcvtdq2ps => {
				let src = self.read_src_lanes(1, types::I32X4, if vex { 0 } else { 16 }, wide);
				let mut res = [src[0]; 2];
				for l in 0..lanes {
					res[l] = self.b.ins().fcvt_from_sint(types::F32X4, src[l]);
				}
				self.store_vec_lanes(r0, res, wide, vex);
			}
			Cvtps2dq | Vcvtps2dq | Cvttps2dq | Vcvttps2dq => {
				let round = matches!(m, Cvtps2dq | Vcvtps2dq);
				let src = self.read_src_lanes(1, types::F32X4, if vex { 0 } else { 16 }, wide);
				let mut res = [src[0]; 2];
				for l in 0..lanes {
					let v = if round { self.round_fp_val(src[l], types::F32X4) } else { src[l] };
					res[l] = self.b.ins().x86_cvtt2dq(types::I32X4, v);
				}
				self.store_vec_lanes(r0, res, wide, vex);
			}
			_ => unreachable!(),
		}
	}

	fn simd_pmovx(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let (from_b, to_b, signed) = match m {
			Pmovzxbw | Vpmovzxbw => (1usize, 2usize, false),
			Pmovsxbw | Vpmovsxbw => (1, 2, true),
			Pmovzxbd | Vpmovzxbd => (1, 4, false),
			Pmovsxbd | Vpmovsxbd => (1, 4, true),
			Pmovzxbq | Vpmovzxbq => (1, 8, false),
			Pmovsxbq | Vpmovsxbq => (1, 8, true),
			Pmovzxwd | Vpmovzxwd => (2, 4, false),
			Pmovsxwd | Vpmovsxwd => (2, 4, true),
			Pmovzxwq | Vpmovzxwq => (2, 8, false),
			Pmovsxwq | Vpmovsxwq => (2, 8, true),
			Pmovzxdq | Vpmovzxdq => (4, 8, false),
			Pmovsxdq | Vpmovsxdq => (4, 8, true),
			_ => unreachable!(),
		};
		let lane_in_bytes = (16 / to_b) * from_b;
		let total_in_bytes = lane_in_bytes * lanes;
		let base_ty = match from_b {
			1 => types::I8X16,
			2 => types::I16X8,
			_ => types::I32X4,
		};
		let src = if self.ins.op_kind(1) == OpKind::Memory {
			if total_in_bytes == 16 {
				self.read_src128(1, types::I8X16, false)
			} else {
				let a = self.mem_lin(total_in_bytes as u64, None);
				let v = self.mem_read(a, total_in_bytes);
				let vec64 = self.b.ins().scalar_to_vector(types::I64X2, v);
				self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), vec64)
			}
		} else {
			let r1 = xmm_idx(self.ins.op_register(1));
			self.load_xmm_vec(r1, types::I8X16)
		};
		let steps = (to_b / from_b).trailing_zeros();
		let r0 = xmm_idx(self.ins.op_register(0));
		let mut res = [src; 2];
		for l in 0..lanes {
			let lbytes = if l == 0 {
				src
			} else {
				let mut mask = [0u8; 16];
				for i in 0..lane_in_bytes {
					mask[i] = (lane_in_bytes + i) as u8;
				}
				let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
				self.b.ins().shuffle(src, src, imm_id)
			};
			let mut v = if base_ty == types::I8X16 {
				lbytes
			} else {
				self.b.ins().bitcast(base_ty, MemFlagsData::new().with_endianness(Endianness::Little), lbytes)
			};
			for _ in 0..steps {
				v = if signed { self.b.ins().swiden_low(v) } else { self.b.ins().uwiden_low(v) };
			}
			res[l] = v;
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_packed_int(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = match m {
			Pcmpeqb | Vpcmpeqb | Pcmpgtb | Vpcmpgtb | Paddb | Vpaddb | Psubb | Vpsubb | Paddusb | Vpaddusb | Paddsb | Vpaddsb
			| Psubusb | Vpsubusb | Psubsb | Vpsubsb | Pavgb | Vpavgb | Pminub | Vpminub | Pmaxub | Vpmaxub | Pminsb | Vpminsb
			| Pmaxsb | Vpmaxsb | Pshufb | Vpshufb => types::I8X16,
			Pcmpeqw | Vpcmpeqw | Pcmpgtw | Vpcmpgtw | Paddw | Vpaddw | Psubw | Vpsubw | Paddusw | Vpaddusw | Paddsw | Vpaddsw
			| Psubusw | Vpsubusw | Psubsw | Vpsubsw | Pmullw | Vpmullw | Pavgw | Vpavgw | Pminuw | Vpminuw | Pmaxuw | Vpmaxuw | Pminsw
			| Vpminsw | Pmaxsw | Vpmaxsw | Packuswb | Vpackuswb | Packsswb | Vpacksswb => types::I16X8,
			Pcmpeqd | Vpcmpeqd | Pcmpgtd | Vpcmpgtd | Paddd | Vpaddd | Psubd | Vpsubd | Pmulld | Vpmulld | Pminud | Vpminud | Pmaxud
			| Vpmaxud | Pminsd | Vpminsd | Pmaxsd | Vpmaxsd | Packssdw | Vpackssdw | Packusdw | Vpackusdw => types::I32X4,
			Pcmpeqq | Vpcmpeqq | Pcmpgtq | Vpcmpgtq | Paddq | Vpaddq | Psubq | Vpsubq => types::I64X2,
			_ => unreachable!(),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), ty, wide);
		let b_lanes = self.read_src_lanes(src2_op, ty, if vex { 0 } else { 16 }, wide);
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			let (a, b) = (a_lanes[l], b_lanes[l]);
			res[l] = match m {
				Pcmpeqb | Vpcmpeqb | Pcmpeqw | Vpcmpeqw | Pcmpeqd | Vpcmpeqd | Pcmpeqq | Vpcmpeqq => self.b.ins().icmp(IntCC::Equal, a, b),
				Pcmpgtb | Vpcmpgtb | Pcmpgtw | Vpcmpgtw | Pcmpgtd | Vpcmpgtd | Pcmpgtq | Vpcmpgtq => {
					self.b.ins().icmp(IntCC::SignedGreaterThan, a, b)
				}
				Paddb | Vpaddb | Paddw | Vpaddw | Paddd | Vpaddd | Paddq | Vpaddq => self.b.ins().iadd(a, b),
				Psubb | Vpsubb | Psubw | Vpsubw | Psubd | Vpsubd | Psubq | Vpsubq => self.b.ins().isub(a, b),
				Paddusb | Vpaddusb | Paddusw | Vpaddusw => self.b.ins().uadd_sat(a, b),
				Paddsb | Vpaddsb | Paddsw | Vpaddsw => self.b.ins().sadd_sat(a, b),
				Psubusb | Vpsubusb | Psubusw | Vpsubusw => self.b.ins().usub_sat(a, b),
				Psubsb | Vpsubsb | Psubsw | Vpsubsw => self.b.ins().ssub_sat(a, b),
				Pmullw | Vpmullw | Pmulld | Vpmulld => self.b.ins().imul(a, b),
				Pavgb | Vpavgb | Pavgw | Vpavgw => self.b.ins().avg_round(a, b),
				Pminub | Vpminub | Pminuw | Vpminuw | Pminud | Vpminud => self.b.ins().umin(a, b),
				Pmaxub | Vpmaxub | Pmaxuw | Vpmaxuw | Pmaxud | Vpmaxud => self.b.ins().umax(a, b),
				Pminsb | Vpminsb | Pminsw | Vpminsw | Pminsd | Vpminsd => self.b.ins().smin(a, b),
				Pmaxsb | Vpmaxsb | Pmaxsw | Vpmaxsw | Pmaxsd | Vpmaxsd => self.b.ins().smax(a, b),
				Packsswb | Vpacksswb | Packssdw | Vpackssdw => self.b.ins().snarrow(a, b),
				Packuswb | Vpackuswb | Packusdw | Vpackusdw => self.b.ins().unarrow(a, b),
				Pshufb | Vpshufb => self.b.ins().x86_pshufb(a, b),
				_ => unreachable!(),
			};
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_pabs(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = match m {
			Pabsb | Vpabsb => types::I8X16,
			Pabsw | Vpabsw => types::I16X8,
			_ => types::I32X4,
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let src = self.read_src_lanes(1, ty, if vex { 0 } else { 16 }, wide);
		let mut res = [src[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().iabs(src[l]);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_pmul_extra(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = match m {
			Pmaddubsw | Vpmaddubsw | Psadbw | Vpsadbw => types::I8X16,
			Pmuludq | Vpmuludq | Pmuldq | Vpmuldq => types::I64X2,
			_ => types::I16X8,
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), ty, wide);
		let b_lanes = self.read_src_lanes(src2_op, ty, if vex { 0 } else { 16 }, wide);
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			let (a, b) = (a_lanes[l], b_lanes[l]);
			res[l] = match m {
				Pmulhw | Vpmulhw | Pmulhuw | Vpmulhuw => {
					let signed = matches!(m, Pmulhw | Vpmulhw);
					let (al, bl, ah, bh) = if signed {
						(
							self.b.ins().swiden_low(a),
							self.b.ins().swiden_low(b),
							self.b.ins().swiden_high(a),
							self.b.ins().swiden_high(b),
						)
					} else {
						(
							self.b.ins().uwiden_low(a),
							self.b.ins().uwiden_low(b),
							self.b.ins().uwiden_high(a),
							self.b.ins().uwiden_high(b),
						)
					};
					let pl = self.b.ins().imul(al, bl);
					let ph = self.b.ins().imul(ah, bh);
					let pl_b = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), pl);
					let ph_b = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), ph);
					let hi_m = [2u8, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31];
					let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&hi_m[..]));
					let out_b = self.b.ins().shuffle(pl_b, ph_b, imm_id);
					self.b.ins().bitcast(types::I16X8, MemFlagsData::new().with_endianness(Endianness::Little), out_b)
				}
				Pmulhrsw | Vpmulhrsw => self.b.ins().x86_pmulhrsw(a, b),
				Pmaddubsw | Vpmaddubsw => self.b.ins().x86_pmaddubsw(b, a),
				Pmuludq | Vpmuludq => {
					let c32 = self.c(0xFFFF_FFFF);
					let m32 = self.b.ins().splat(types::I64X2, c32);
					let al = self.b.ins().band(a, m32);
					let bl = self.b.ins().band(b, m32);
					self.b.ins().imul(al, bl)
				}
				Pmuldq | Vpmuldq => {
					let c32 = self.b.ins().iconst(types::I32, 32);
					let ash = self.b.ins().ishl(a, c32);
					let bsh = self.b.ins().ishl(b, c32);
					let ax = self.b.ins().sshr(ash, c32);
					let bx = self.b.ins().sshr(bsh, c32);
					self.b.ins().imul(ax, bx)
				}
				Pmaddwd | Vpmaddwd => {
					let al = self.b.ins().swiden_low(a);
					let bl = self.b.ins().swiden_low(b);
					let ah = self.b.ins().swiden_high(a);
					let bh = self.b.ins().swiden_high(b);
					let pl = self.b.ins().imul(al, bl);
					let ph = self.b.ins().imul(ah, bh);
					let pl_b = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), pl);
					let ph_b = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), ph);
					let even_m = [0u8, 1, 2, 3, 8, 9, 10, 11, 16, 17, 18, 19, 24, 25, 26, 27];
					let odd_m = [4u8, 5, 6, 7, 12, 13, 14, 15, 20, 21, 22, 23, 28, 29, 30, 31];
					let e_id = self.b.func.dfg.immediates.push(ConstantData::from(&even_m[..]));
					let o_id = self.b.func.dfg.immediates.push(ConstantData::from(&odd_m[..]));
					let even = self.b.ins().shuffle(pl_b, ph_b, e_id);
					let odd = self.b.ins().shuffle(pl_b, ph_b, o_id);
					let even32 = self.b.ins().bitcast(types::I32X4, MemFlagsData::new().with_endianness(Endianness::Little), even);
					let odd32 = self.b.ins().bitcast(types::I32X4, MemFlagsData::new().with_endianness(Endianness::Little), odd);
					self.b.ins().iadd(even32, odd32)
				}
				Psadbw | Vpsadbw => {
					let mx = self.b.ins().umax(a, b);
					let mn = self.b.ins().umin(a, b);
					let diff = self.b.ins().isub(mx, mn);
					let lo = self.b.ins().uwiden_low(diff);
					let hi = self.b.ins().uwiden_high(diff);
					let mut out = [lo, hi];
					for w in &mut out {
						let wb = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), *w);
						let m1 = [8u8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7];
						let i1 = self.b.func.dfg.immediates.push(ConstantData::from(&m1[..]));
						let s1 = self.b.ins().shuffle(wb, wb, i1);
						let s1_16 = self.b.ins().bitcast(types::I16X8, MemFlagsData::new().with_endianness(Endianness::Little), s1);
						let sum1 = self.b.ins().iadd(*w, s1_16);
						let sum1_b = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), sum1);
						let m2 = [4u8, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3];
						let i2 = self.b.func.dfg.immediates.push(ConstantData::from(&m2[..]));
						let s2 = self.b.ins().shuffle(sum1_b, sum1_b, i2);
						let s2_16 = self.b.ins().bitcast(types::I16X8, MemFlagsData::new().with_endianness(Endianness::Little), s2);
						let sum2 = self.b.ins().iadd(sum1, s2_16);
						let sum2_b = self.b.ins().bitcast(types::I8X16, MemFlagsData::new().with_endianness(Endianness::Little), sum2);
						let m3 = [2u8, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1];
						let i3 = self.b.func.dfg.immediates.push(ConstantData::from(&m3[..]));
						let s3 = self.b.ins().shuffle(sum2_b, sum2_b, i3);
						let s3_16 = self.b.ins().bitcast(types::I16X8, MemFlagsData::new().with_endianness(Endianness::Little), s3);
						let sum3 = self.b.ins().iadd(sum2, s3_16);
						*w = sum3;
					}
					let lo16 = self.b.ins().extractlane(out[0], 0);
					let hi16 = self.b.ins().extractlane(out[1], 0);
					let lo64 = self.b.ins().uextend(types::I64, lo16);
					let hi64 = self.b.ins().uextend(types::I64, hi16);
					self.vec_from_lohi(lo64, hi64, types::I64X2)
				}
				_ => unreachable!(),
			};
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_movmsk(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let ty = match m {
			Movmskps | Vmovmskps => types::I32X4,
			Movmskpd | Vmovmskpd => types::I64X2,
			_ => types::I8X16,
		};
		let r1 = xmm_idx(self.ins.op_register(1));
		let v0 = self.load_xmm_vec(r1, ty);
		let m0 = self.b.ins().vhigh_bits(types::I32, v0);
		let m64 = if wide {
			let v1 = self.load_ymm_hi_vec(r1, ty);
			let m1 = self.b.ins().vhigh_bits(types::I32, v1);
			let sh = match ty {
				types::I32X4 => 4,
				types::I64X2 => 2,
				_ => 16,
			};
			let m1_s = self.b.ins().ishl_imm_s(m1, sh);
			let m = self.b.ins().bor(m0, m1_s);
			self.b.ins().uextend(types::I64, m)
		} else {
			self.b.ins().uextend(types::I64, m0)
		};
		self.write_op(0, m64);
	}

	fn simd_pshufd(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src_lanes(1, types::I8X16, if vex { 0 } else { 16 }, wide);
		let imm = self.ins.immediate8();
		let mut mask = [0u8; 16];
		for i in 0..4 {
			let lane = ((imm >> (2 * i)) & 3) * 4;
			for k in 0..4 {
				mask[i * 4 + k] = lane + k as u8;
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [b[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().shuffle(b[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_movdup_s(&mut self, high: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src_lanes(1, types::I8X16, if vex { 0 } else { 16 }, wide);
		let mask: [u8; 16] = if high {
			[4, 5, 6, 7, 4, 5, 6, 7, 12, 13, 14, 15, 12, 13, 14, 15]
		} else {
			[0, 1, 2, 3, 0, 1, 2, 3, 8, 9, 10, 11, 8, 9, 10, 11]
		};
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [b[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().shuffle(b[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_pshufw_hl(&mut self, high: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src_lanes(1, types::I8X16, if vex { 0 } else { 16 }, wide);
		let imm = self.ins.immediate8();
		let mut mask = [0u8; 16];
		for (i, slot) in mask.iter_mut().enumerate() {
			*slot = i as u8;
		}
		let base = if high { 8 } else { 0 };
		for i in 0..4 {
			let w = ((imm >> (2 * i)) & 3) as usize;
			mask[base + i * 2] = (base + w * 2) as u8;
			mask[base + i * 2 + 1] = (base + w * 2 + 1) as u8;
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [b[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().shuffle(b[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_shufps(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let imm = self.ins.immediate8();
		let mut mask = [0u8; 16];
		for i in 0..4 {
			let lane = ((imm >> (2 * i)) & 3) * 4;
			let src_off = if i < 2 { 0u8 } else { 16u8 };
			for k in 0..4 {
				mask[i * 4 + k] = src_off + lane + k as u8;
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().shuffle(a[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_shufpd(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let imm = self.ins.immediate8();
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			let il = if l == 0 { imm } else { imm >> 2 };
			let mut mask = [0u8; 16];
			let l0 = (il & 1) * 8;
			let l1 = 16 + ((il >> 1) & 1) * 8;
			for k in 0..8 {
				mask[k] = l0 + k as u8;
				mask[8 + k] = l1 + k as u8;
			}
			let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
			res[l] = self.b.ins().shuffle(a[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_byte_shift(&mut self, left: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = if vex { xmm_idx(self.ins.op_register(1)) } else { r0 };
		let imm = self.ins.immediate8() as usize;
		if imm >= 16 {
			let zv = self.zero_vec(types::I8X16);
			self.store_vec_lanes(r0, [zv, zv], wide, vex);
			return;
		}
		let a = self.load_vec_lanes(r1, types::I8X16, wide);
		if imm == 0 {
			self.store_vec_lanes(r0, a, wide, vex);
			return;
		}
		let zv = self.zero_vec(types::I8X16);
		let mut mask = [16u8; 16];
		for (i, slot) in mask.iter_mut().enumerate() {
			if left {
				if i >= imm {
					*slot = (i - imm) as u8;
				}
			} else if i + imm < 16 {
				*slot = (i + imm) as u8;
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().shuffle(a[l], zv, imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_palignr(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let imm = self.ins.immediate8() as usize;
		if imm >= 32 {
			let zv = self.zero_vec(types::I8X16);
			self.store_vec_lanes(r0, [zv, zv], wide, vex);
			return;
		}
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let b = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let zv = self.zero_vec(types::I8X16);
		let mut mask = [16u8; 16];
		if imm < 16 {
			for (i, slot) in mask.iter_mut().enumerate() {
				*slot = (i + imm) as u8;
			}
		} else {
			let k = imm - 16;
			for (i, slot) in mask.iter_mut().enumerate() {
				if i + k < 16 {
					*slot = (i + k) as u8;
				}
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			res[l] = if imm < 16 {
				self.b.ins().shuffle(b[l], a[l], imm_id)
			} else {
				self.b.ins().shuffle(a[l], zv, imm_id)
			};
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_pblend_imm(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let (w, count) = match m {
			Pblendw | Vpblendw => (2usize, 8usize),
			Blendps | Vblendps | Vpblendd => (4, 4),
			_ => (8, 2),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let b = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let imm = self.ins.immediate8();
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			let il = if l == 0 {
				imm
			} else {
				match m {
					Vblendps | Vpblendd => imm >> 4,
					Vblendpd => imm >> 2,
					_ => imm,
				}
			};
			let mut mask = [0u8; 16];
			for i in 0..count {
				let src_off = if (il & (1 << i)) != 0 { 16u8 } else { 0u8 };
				for k in 0..w {
					mask[i * w + k] = src_off + (i * w + k) as u8;
				}
			}
			let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
			res[l] = self.b.ins().shuffle(a[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_blendv(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = match m {
			Pblendvb | Vpblendvb => types::I8X16,
			Blendvps | Vblendvps => types::I32X4,
			_ => types::I64X2,
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op, mask_reg) = if vex { (1, 2, xmm_idx(self.ins.op_register(3))) } else { (0, 1, 0) };
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), ty, wide);
		let b = self.read_src_lanes(src2_op, ty, if vex { 0 } else { 16 }, wide);
		let mk = self.load_vec_lanes(mask_reg, ty, wide);
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().blendv(mk[l], b[l], a[l]);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_ptest(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = match m {
			Vtestps => types::I32X4,
			_ => types::I64X2,
		};
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(0)), ty, wide);
		let b = self.read_src_lanes(1, ty, if vex { 0 } else { 16 }, wide);
		let sign_mask = match m {
			Vtestps => {
				let c = self.b.ins().iconst(types::I32, 0x8000_0000u32 as i32 as i64);
				Some(self.b.ins().splat(types::I32X4, c))
			}
			Vtestpd => {
				let c = self.c(0x8000_0000_0000_0000u64);
				Some(self.b.ins().splat(types::I64X2, c))
			}
			_ => None,
		};
		let mut any_and = self.b.ins().iconst(types::I8, 0);
		let mut any_andn = self.b.ins().iconst(types::I8, 0);
		for l in 0..lanes {
			let mut av = a[l];
			let mut bv = b[l];
			if let Some(sm) = sign_mask {
				av = self.b.ins().band(av, sm);
				bv = self.b.ins().band(bv, sm);
			}
			let and_v = self.b.ins().band(av, bv);
			let not_a = self.b.ins().bnot(av);
			let andn_v = self.b.ins().band(not_a, bv);
			let t1 = self.b.ins().vany_true(and_v);
			let t2 = self.b.ins().vany_true(andn_v);
			any_and = self.b.ins().bor(any_and, t1);
			any_andn = self.b.ins().bor(any_andn, t2);
		}
		let zf_c = self.b.ins().icmp_imm_s(IntCC::Equal, any_and, 0);
		let cf_c = self.b.ins().icmp_imm_s(IntCC::Equal, any_andn, 0);
		let zf = self.b2i(zf_c);
		let cf = self.b2i(cf_c);
		let zf_s = self.b.ins().ishl_imm_s(zf, 6);
		let f = self.b.ins().bor(cf, zf_s);
		self.set_arith(f);
	}

	fn simd_punpck(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let (w, high) = match m {
			Punpcklbw | Vpunpcklbw => (1usize, false),
			Punpcklwd | Vpunpcklwd => (2, false),
			Punpckldq | Vpunpckldq | Unpcklps | Vunpcklps => (4, false),
			Punpcklqdq | Vpunpcklqdq | Unpcklpd | Vunpcklpd => (8, false),
			Punpckhbw | Vpunpckhbw => (1, true),
			Punpckhwd | Vpunpckhwd => (2, true),
			Punpckhdq | Vpunpckhdq | Unpckhps | Vunpckhps => (4, true),
			Punpckhqdq | Vpunpckhqdq | Unpckhpd | Vunpckhpd => (8, true),
			_ => unreachable!(),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let half = 16 / w / 2;
		let base = if high { half } else { 0 };
		let mut mask = [0u8; 16];
		for i in 0..half {
			let off = (base + i) * w;
			for k in 0..w {
				mask[2 * i * w + k] = (off + k) as u8;
				mask[(2 * i + 1) * w + k] = (16 + off + k) as u8;
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			res[l] = self.b.ins().shuffle(a[l], b[l], imm_id);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_pshift(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let (ty, bits, kind) = match m {
			Psllw | Vpsllw => (types::I16X8, 16u64, 0u8),
			Pslld | Vpslld => (types::I32X4, 32, 0),
			Psllq | Vpsllq => (types::I64X2, 64, 0),
			Psrlw | Vpsrlw => (types::I16X8, 16, 1),
			Psrld | Vpsrld => (types::I32X4, 32, 1),
			Psrlq | Vpsrlq => (types::I64X2, 64, 1),
			Psraw | Vpsraw => (types::I16X8, 16, 2),
			Psrad | Vpsrad => (types::I32X4, 32, 2),
			_ => unreachable!(),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let src1_op = if vex { 1 } else { 0 };
		let cnt_op = if vex { 2 } else { 1 };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), ty, wide);
		if self.ins.op_kind(cnt_op) == OpKind::Immediate8 {
			let c = self.ins.immediate8() as u64;
			if c >= bits && kind != 2 {
				let zv = self.zero_vec(ty);
				self.store_vec_lanes(r0, [zv, zv], wide, vex);
				return;
			}
			let amt = if c >= bits { bits - 1 } else { c };
			let amt_v = self.b.ins().iconst(types::I32, amt as i64);
			let mut res = [a_lanes[0]; 2];
			for l in 0..lanes {
				res[l] = match kind {
					0 => self.b.ins().ishl(a_lanes[l], amt_v),
					1 => self.b.ins().ushr(a_lanes[l], amt_v),
					_ => self.b.ins().sshr(a_lanes[l], amt_v),
				};
			}
			self.store_vec_lanes(r0, res, wide, vex);
		} else {
			let count = if self.ins.op_kind(cnt_op) == OpKind::Memory {
				let a = self.mem_lin(16, None);
				if !vex {
					self.check_sse_align(a);
				}
				let (lo, _) = self.mem_read_16(a);
				lo
			} else {
				let r1 = xmm_idx(self.ins.op_register(cnt_op));
				let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
				self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
			};
			let in_range = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThan, count, bits as i64);
			let c32 = self.b.ins().ireduce(types::I32, count);
			let mut res = [a_lanes[0]; 2];
			for l in 0..lanes {
				let a = a_lanes[l];
				res[l] = if kind == 2 {
					let max_c = self.b.ins().iconst(types::I32, (bits - 1) as i64);
					let clamped = self.b.ins().select(in_range, c32, max_c);
					self.b.ins().sshr(a, clamped)
				} else {
					let shifted = if kind == 0 {
						self.b.ins().ishl(a, c32)
					} else {
						self.b.ins().ushr(a, c32)
					};
					let in_range_i64 = self.b2i(in_range);
					let m64 = self.b.ins().ineg(in_range_i64);
					let mvec = self.b.ins().splat(types::I64X2, m64);
					let mvec = self.b.ins().bitcast(ty, MemFlagsData::new().with_endianness(Endianness::Little), mvec);
					self.b.ins().band(shifted, mvec)
				};
			}
			self.store_vec_lanes(r0, res, wide, vex);
		}
	}

	fn simd_packed_fp(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let single = matches!(
			m,
			Sqrtps
				| Rcpps | Rsqrtps | Addps | Subps | Mulps | Divps | Minps | Maxps | Addsubps | Haddps | Hsubps
				| Vsqrtps | Vrcpps | Vrsqrtps | Vaddps | Vsubps | Vmulps | Vdivps | Vminps | Vmaxps | Vaddsubps | Vhaddps | Vhsubps
		);
		let ty = if single { types::F32X4 } else { types::F64X2 };
		let r0 = xmm_idx(self.ins.op_register(0));
		if matches!(m, Sqrtps | Sqrtpd | Vsqrtps | Vsqrtpd | Rcpps | Rsqrtps | Vrcpps | Vrsqrtps) {
			let b = self.read_src_lanes(1, ty, if vex { 0 } else { 16 }, wide);
			let mut res = [b[0]; 2];
			for l in 0..lanes {
				res[l] = match m {
					Sqrtps | Sqrtpd | Vsqrtps | Vsqrtpd => self.b.ins().sqrt(b[l]),
					Rcpps | Vrcpps => self.approx_vec(b[l], false),
					_ => self.approx_vec(b[l], true),
				};
			}
			self.store_vec_lanes(r0, res, wide, vex);
			return;
		}
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src_lanes(src2_op, ty, if vex { 0 } else { 16 }, wide);
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), ty, wide);
		let le = MemFlagsData::new().with_endianness(Endianness::Little);
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			res[l] = match m {
				Addps | Addpd | Vaddps | Vaddpd => self.b.ins().fadd(a[l], b[l]),
				Subps | Subpd | Vsubps | Vsubpd => self.b.ins().fsub(a[l], b[l]),
				Mulps | Mulpd | Vmulps | Vmulpd => self.b.ins().fmul(a[l], b[l]),
				Divps | Divpd | Vdivps | Vdivpd => self.b.ins().fdiv(a[l], b[l]),
				Minps | Minpd | Vminps | Vminpd | Maxps | Maxpd | Vmaxps | Vmaxpd => {
					let cc = if matches!(m, Minps | Minpd | Vminps | Vminpd) {
						FloatCC::LessThan
					} else {
						FloatCC::GreaterThan
					};
					let c = self.b.ins().fcmp(cc, a[l], b[l]);
					let ity = if single { types::I32X4 } else { types::I64X2 };
					let ai = self.b.ins().bitcast(ity, le, a[l]);
					let bi = self.b.ins().bitcast(ity, le, b[l]);
					let sel = self.b.ins().bitselect(c, ai, bi);
					self.b.ins().bitcast(ty, le, sel)
				}
				Addsubps | Addsubpd | Vaddsubps | Vaddsubpd => {
					let sub_v = self.b.ins().fsub(a[l], b[l]);
					let add_v = self.b.ins().fadd(a[l], b[l]);
					let sub_b = self.b.ins().bitcast(types::I8X16, le, sub_v);
					let add_b = self.b.ins().bitcast(types::I8X16, le, add_v);
					let shuf: [u8; 16] = if single {
						[0, 1, 2, 3, 20, 21, 22, 23, 8, 9, 10, 11, 28, 29, 30, 31]
					} else {
						[0, 1, 2, 3, 4, 5, 6, 7, 24, 25, 26, 27, 28, 29, 30, 31]
					};
					let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&shuf[..]));
					let out_b = self.b.ins().shuffle(sub_b, add_b, imm_id);
					self.b.ins().bitcast(ty, le, out_b)
				}
				Haddps | Haddpd | Hsubps | Hsubpd | Vhaddps | Vhaddpd | Vhsubps | Vhsubpd => {
					let ab = self.b.ins().bitcast(types::I8X16, le, a[l]);
					let bb = self.b.ins().bitcast(types::I8X16, le, b[l]);
					let (even_m, odd_m): ([u8; 16], [u8; 16]) = if single {
						(
							[0, 1, 2, 3, 8, 9, 10, 11, 16, 17, 18, 19, 24, 25, 26, 27],
							[4, 5, 6, 7, 12, 13, 14, 15, 20, 21, 22, 23, 28, 29, 30, 31],
						)
					} else {
						(
							[0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 22, 23],
							[8, 9, 10, 11, 12, 13, 14, 15, 24, 25, 26, 27, 28, 29, 30, 31],
						)
					};
					let e_id = self.b.func.dfg.immediates.push(ConstantData::from(&even_m[..]));
					let o_id = self.b.func.dfg.immediates.push(ConstantData::from(&odd_m[..]));
					let lhs_b = self.b.ins().shuffle(ab, bb, e_id);
					let rhs_b = self.b.ins().shuffle(ab, bb, o_id);
					let lhs = self.b.ins().bitcast(ty, le, lhs_b);
					let rhs = self.b.ins().bitcast(ty, le, rhs_b);
					if matches!(m, Haddps | Haddpd | Vhaddps | Vhaddpd) {
						self.b.ins().fadd(lhs, rhs)
					} else {
						self.b.ins().fsub(lhs, rhs)
					}
				}
				_ => unreachable!(),
			};
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn vex_broadcast(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_avx_enabled();
		let wide = is_wide_vex(&self.ins);
		let r0 = xmm_idx(self.ins.op_register(0));
		let w = match m {
			Vpbroadcastb => 1usize,
			Vpbroadcastw => 2,
			Vbroadcastss | Vpbroadcastd => 4,
			Vbroadcastsd | Vpbroadcastq => 8,
			_ => 16,
		};
		let (lo, hi) = if w == 16 {
			self.read_src128(1, types::I64X2, false);
			let a = self.mem_lin(16, None);
			self.mem_read_16(a)
		} else {
			let v = if self.ins.op_kind(1) == OpKind::Memory {
				let a = self.mem_lin(w as u64, None);
				self.mem_read(a, w)
			} else {
				let r1 = xmm_idx(self.ins.op_register(1));
				let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
				self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
			};
			let ty = match w {
				1 => types::I8X16,
				2 => types::I16X8,
				4 => types::I32X4,
				_ => types::I64X2,
			};
			let sv = if w == 8 { v } else { self.b.ins().ireduce(int_ty(w), v) };
			let lane = self.b.ins().splat(ty, sv);
			let lane64 = if ty == types::I64X2 {
				lane
			} else {
				self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), lane)
			};
			(self.b.ins().extractlane(lane64, 0), self.b.ins().extractlane(lane64, 1))
		};
		self.store_xmm(r0, lo, hi);
		if wide {
			self.store_ymm_hi(r0, lo, hi);
		} else {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn vex_lane128(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_avx_enabled();
		let imm = self.ins.immediate8();
		match m {
			Vinsertf128 | Vinserti128 => {
				let r0 = xmm_idx(self.ins.op_register(0));
				let r1 = xmm_idx(self.ins.op_register(1));
				let (a_l0, a_h0) = self.load_xmm(r1);
				let (a_l1, a_h1) = self.load_ymm_hi(r1);
				let (b_lo, b_hi) = if self.ins.op_kind(2) == OpKind::Memory {
					let a = self.mem_lin(16, None);
					self.mem_read_16(a)
				} else {
					self.load_xmm(xmm_idx(self.ins.op_register(2)))
				};
				if imm & 1 == 0 {
					self.store_xmm(r0, b_lo, b_hi);
					self.store_ymm_hi(r0, a_l1, a_h1);
				} else {
					self.store_xmm(r0, a_l0, a_h0);
					self.store_ymm_hi(r0, b_lo, b_hi);
				}
			}
			Vextractf128 | Vextracti128 => {
				let r1 = xmm_idx(self.ins.op_register(1));
				let (lo, hi) = if imm & 1 == 0 { self.load_xmm(r1) } else { self.load_ymm_hi(r1) };
				if self.ins.op0_kind() == OpKind::Memory {
					let a = self.mem_lin(16, None);
					self.mem_write_block(a, 8, &[lo, hi]);
				} else {
					let r0 = xmm_idx(self.ins.op_register(0));
					self.store_xmm(r0, lo, hi);
					self.mark_ymm_zero(1u16 << r0);
				}
			}
			_ => {
				// Vperm2f128 | Vperm2i128
				let r0 = xmm_idx(self.ins.op_register(0));
				let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(1)), types::I64X2, true);
				let b = self.read_src_lanes(2, types::I64X2, 0, true);
				let zv = self.zero_vec(types::I64X2);
				let src = [a[0], a[1], b[0], b[1]];
				let sel = |c: u8| if c & 8 != 0 { zv } else { src[(c & 3) as usize] };
				let res = [sel(imm), sel(imm >> 4)];
				self.store_vec_lanes(r0, res, true, true);
			}
		}
	}

	fn sse_pinsr(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let r0 = xmm_idx(self.ins.op_register(0));
		let (n, lmask) = match m {
			Pinsrb | Vpinsrb => (1usize, 15usize),
			Pinsrw | Vpinsrw => (2, 7),
			Pinsrd | Vpinsrd => (4, 3),
			_ => (8, 1),
		};
		let imm_op = if vex { self.ins.immediate8() } else { self.ins.immediate8() };
		let lane = (imm_op as usize) & lmask;
		let src_op = if vex { 2 } else { 1 };
		let v = if self.ins.op_kind(src_op) == OpKind::Memory {
			let a = self.mem_lin(n as u64, None);
			self.mem_read(a, n)
		} else {
			self.read_op(src_op)
		};
		if vex {
			let r1 = xmm_idx(self.ins.op_register(1));
			if r0 != r1 {
				let (lo1, hi1) = self.load_xmm(r1);
				self.store_xmm(r0, lo1, hi1);
			}
		}
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let val = if n == 8 { v } else { self.b.ins().ireduce(int_ty(n), v) };
		self.b.ins().store(mf(), val, xp, (r0 * 16 + lane * n) as i32);
		if vex {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn sse_pextr(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let r1 = xmm_idx(self.ins.op_register(1));
		let (n, lmask) = match m {
			Pextrb | Vpextrb => (1usize, 15usize),
			Pextrw | Vpextrw => (2, 7),
			Pextrd | Vpextrd | Extractps | Vextractps => (4, 3),
			_ => (8, 1),
		};
		let lane = (self.ins.immediate8() as usize) & lmask;
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let off = (r1 * 16 + lane * n) as i32;
		let v = match n {
			1 => self.b.ins().uload8(types::I64, mf(), xp, off),
			2 => self.b.ins().uload16(types::I64, mf(), xp, off),
			4 => self.b.ins().uload32(mf(), xp, off),
			_ => self.b.ins().load(types::I64, mf(), xp, off),
		};
		if self.ins.op0_kind() == OpKind::Memory {
			let a = self.mem_lin(n as u64, None);
			self.mem_write(a, n, v);
		} else {
			self.write_op(0, v);
		}
	}

	// ---- Wave 13B: MMX, FMA3, and remaining SSE/AVX ops ----

	fn uses_mmx(&self) -> bool {
		(0..self.ins.op_count()).any(|i| self.ins.op_kind(i) == OpKind::Register && self.ins.op_register(i).is_mm())
	}

	fn ensure_fpu_loaded(&mut self) {
		if self.fpu_ensured {
			return;
		}
		self.fpu_ensured = true;
		let loaded = self.b.ins().uload8(types::I32, mf(), self.st, OFF_FPU_LOADED);
		let is_loaded = self.b.ins().icmp_imm_s(IntCC::NotEqual, loaded, 0);
		let need_sync = self.b.create_block();
		let ready = self.b.create_block();
		self.b.set_cold_block(need_sync);
		self.b.ins().brif(is_loaded, ready, &[], need_sync, &[]);
		self.b.switch_to_block(need_sync);
		let cb = self.b.ins().load(types::I64, mf(), self.st, OFF_FPU_SYNC);
		let has_cb = self.b.ins().icmp_imm_s(IntCC::NotEqual, cb, 0);
		let do_call = self.b.create_block();
		self.b.set_cold_block(do_call);
		self.b.ins().brif(has_cb, do_call, &[], ready, &[]);
		self.b.switch_to_block(do_call);
		let helper_sig = lazy_sig(&mut self.helper_sig, self.b, make_helper_sig);
		self.b.ins().call_indirect(helper_sig, cb, &[self.st]);
		self.b.ins().jump(ready, &[]);
		self.b.switch_to_block(ready);
	}

	fn check_mmx_enabled(&mut self) {
		self.ensure_fpu_loaded();
		if self.simd_checked & 4 != 0 {
			return;
		}
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let em = self.b.ins().band_imm_s(cr0, CR0_EM as i64);
		let no_em = self.b.ins().icmp_imm_s(IntCC::Equal, em, 0);
		self.check(no_em, UD);
		let ts = self.b.ins().band_imm_s(cr0, CR0_TS as i64);
		let no_ts = self.b.ins().icmp_imm_s(IntCC::Equal, ts, 0);
		self.check(no_ts, NM);
		let sw = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_SW);
		let es = self.b.ins().band_imm_s(sw, 0x80);
		let es_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, es, 0);
		let ne = self.b.ins().band_imm_s(cr0, CR0_NE as i64);
		let ne_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, ne, 0);
		let mf_hit = self.b.ins().band(es_set, ne_set);
		let no_mf = self.b.ins().icmp_imm_s(IntCC::Equal, mf_hit, 0);
		self.check(no_mf, MF);
		self.simd_checked |= 4;
	}

	fn load_mmx(&mut self, r: usize) -> Value {
		self.b.ins().load(types::I64, mf(), self.st, OFF_MMX + (r * 8) as i32)
	}

	fn store_mmx(&mut self, r: usize, v: Value) {
		self.b.ins().store(mf(), v, self.st, OFF_MMX + (r * 8) as i32);
	}

	fn finish_mmx(&mut self, dst_mm: Option<usize>) {
		let z8 = self.b.ins().iconst(types::I8, 0);
		let z16 = self.b.ins().iconst(types::I16, 0);
		let one8 = self.b.ins().iconst(types::I8, 1);
		self.b.ins().store(mf(), z8, self.st, OFF_FPU_TOP);
		self.b.ins().store(mf(), z16, self.st, OFF_FPU_TAG);
		self.b.ins().store(mf(), one8, self.st, OFF_MMX_DIRTY);
		if let Some(r) = dst_mm {
			let cur = self.b.ins().uload8(types::I32, mf(), self.st, OFF_MMX_WRITTEN);
			let next = self.b.ins().bor_imm_s(cur, 1i64 << r);
			let next8 = self.b.ins().ireduce(types::I8, next);
			self.b.ins().store(mf(), next8, self.st, OFF_MMX_WRITTEN);
			let ffff = self.b.ins().iconst(types::I16, 0xFFFFu16 as i16 as i64);
			self.b.ins().store(mf(), ffff, self.st, OFF_FPU_SE + (r * 2) as i32);
		}
	}

	fn read_mmx_src64(&mut self, op: u32) -> Value {
		if self.ins.op_kind(op) == OpKind::Memory {
			let a = self.mem_lin(8, None);
			self.mem_read(a, 8)
		} else {
			let r = mm_idx(self.ins.op_register(op));
			self.load_mmx(r)
		}
	}

	fn mmx_emms(&mut self) {
		self.check_mmx_enabled();
		let empty_tag = self.b.ins().iconst(types::I16, 0xFFFFu16 as i16 as i64);
		let one8 = self.b.ins().iconst(types::I8, 1);
		self.b.ins().store(mf(), empty_tag, self.st, OFF_FPU_TAG);
		self.b.ins().store(mf(), one8, self.st, OFF_MMX_DIRTY);
	}

	fn mmx_mov_dq(&mut self, quad: bool) {
		self.check_mmx_enabled();
		let n = if quad { 8 } else { 4 };
		if self.ins.op0_kind() == OpKind::Register && self.ins.op0_register().is_mm() {
			let r0 = mm_idx(self.ins.op_register(0));
			let v = match self.ins.op1_kind() {
				OpKind::Register if self.ins.op1_register().is_mm() => self.load_mmx(mm_idx(self.ins.op_register(1))),
				OpKind::Memory => {
					let a = self.mem_lin(n as u64, None);
					self.mem_read(a, n)
				}
				_ => self.read_op(1),
			};
			self.store_mmx(r0, v);
			self.finish_mmx(Some(r0));
		} else {
			let r1 = mm_idx(self.ins.op_register(1));
			let v = self.load_mmx(r1);
			let v = if quad { v } else { self.mask_w(v, 32) };
			if self.ins.op0_kind() == OpKind::Memory {
				let a = self.mem_lin(n as u64, None);
				self.mem_write(a, n, v);
			} else {
				self.write_op(0, v);
			}
			self.finish_mmx(None);
		}
	}

	fn mmx_movntq(&mut self) {
		self.check_mmx_enabled();
		let r1 = mm_idx(self.ins.op_register(1));
		let v = self.load_mmx(r1);
		let a = self.mem_lin(8, None);
		self.mem_write(a, 8, v);
		self.finish_mmx(None);
	}

	fn mmx_movq2dq(&mut self) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = mm_idx(self.ins.op_register(1));
		let lo = self.load_mmx(r1);
		let z = self.c(0);
		self.store_xmm(r0, lo, z);
		self.finish_mmx(None);
	}

	fn mmx_movdq2q(&mut self) {
		self.check_sse_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		let (lo, _) = self.load_xmm(r1);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_cvt_pi(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let le = MemFlagsData::new().with_endianness(Endianness::Little);
		let uses_mm = self.uses_mmx();
		match m {
			Cvtpi2ps | Cvtpi2pd => {
				let r0 = xmm_idx(self.ins.op_register(0));
				let src64 = if self.ins.op1_kind() == OpKind::Memory {
					let a = self.mem_lin(8, None);
					self.mem_read(a, 8)
				} else {
					self.load_mmx(mm_idx(self.ins.op_register(1)))
				};
				let z = self.c(0);
				let vec32 = self.vec_from_lohi(src64, z, types::I32X4);
				if m == Cvtpi2ps {
					let res = self.b.ins().fcvt_from_sint(types::F32X4, vec32);
					let res64 = self.b.ins().bitcast(types::I64X2, le, res);
					let lo = self.b.ins().extractlane(res64, 0);
					let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
					self.b.ins().store(mf(), lo, xp, (r0 * 16) as i32);
				} else {
					let widened = self.b.ins().swiden_low(vec32);
					let res = self.b.ins().fcvt_from_sint(types::F64X2, widened);
					self.store_xmm_vec(r0, res);
				}
				if uses_mm {
					self.finish_mmx(None);
				}
			}
			Cvtps2pi | Cvttps2pi => {
				let r0 = mm_idx(self.ins.op_register(0));
				let src64 = if self.ins.op1_kind() == OpKind::Memory {
					let a = self.mem_lin(8, None);
					self.mem_read(a, 8)
				} else {
					let (lo, _) = self.load_xmm(xmm_idx(self.ins.op_register(1)));
					lo
				};
				let z = self.c(0);
				let vec_f32 = self.vec_from_lohi(src64, z, types::F32X4);
				let v = if m == Cvtps2pi { self.round_fp_val(vec_f32, types::F32X4) } else { vec_f32 };
				let out = self.b.ins().x86_cvtt2dq(types::I32X4, v);
				let out64 = self.b.ins().bitcast(types::I64X2, le, out);
				let lo = self.b.ins().extractlane(out64, 0);
				self.store_mmx(r0, lo);
				self.finish_mmx(Some(r0));
			}
			Cvtpd2pi | Cvttpd2pi => {
				let r0 = mm_idx(self.ins.op_register(0));
				let src = self.read_src128(1, types::F64X2, true);
				let out = self.cvt_pd2dq_lane(src, m == Cvtpd2pi);
				let out64 = self.b.ins().bitcast(types::I64X2, le, out);
				let lo = self.b.ins().extractlane(out64, 0);
				self.store_mmx(r0, lo);
				self.finish_mmx(Some(r0));
			}
			_ => unreachable!(),
		}
	}

	fn mmx_bitop(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let b = self.read_mmx_src64(1);
		let res = if m == Pxor && self.ins.op1_kind() == OpKind::Register && self.ins.op_register(0) == self.ins.op_register(1) {
			self.c(0)
		} else {
			let a = self.load_mmx(r0);
			match m {
				Pxor => self.b.ins().bxor(a, b),
				Por => self.b.ins().bor(a, b),
				Pand => self.b.ins().band(a, b),
				_ => {
					let na = self.b.ins().bnot(a);
					self.b.ins().band(na, b)
				}
			}
		};
		self.store_mmx(r0, res);
		self.finish_mmx(Some(r0));
	}

	fn mmx_packed_int(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let b64 = self.read_mmx_src64(1);
		let z = self.c(0);
		let lo = if matches!(m, Packsswb | Packssdw | Packuswb) {
			let ty = if m == Packssdw { types::I32X4 } else { types::I16X8 };
			let ab = self.vec_from_lohi(a64, b64, ty);
			let out = if m == Packuswb { self.b.ins().unarrow(ab, ab) } else { self.b.ins().snarrow(ab, ab) };
			let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
			self.b.ins().extractlane(out64, 0)
		} else if m == Pshufb {
			let mask64 = self.c(0x8787_8787_8787_8787u64);
			let bm = self.b.ins().band(b64, mask64);
			let av = self.vec_from_lohi(a64, z, types::I8X16);
			let bv = self.vec_from_lohi(bm, z, types::I8X16);
			let out = self.b.ins().x86_pshufb(av, bv);
			let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
			self.b.ins().extractlane(out64, 0)
		} else {
			let ty = match m {
				Pcmpeqb | Pcmpgtb | Paddb | Psubb | Paddusb | Paddsb | Psubusb | Psubsb | Pavgb | Pminub | Pmaxub => types::I8X16,
				Pcmpeqw | Pcmpgtw | Paddw | Psubw | Paddusw | Paddsw | Psubusw | Psubsw | Pmullw | Pavgw | Pminsw | Pmaxsw => types::I16X8,
				Pcmpeqd | Pcmpgtd | Paddd | Psubd => types::I32X4,
				_ => types::I64X2,
			};
			let av = self.vec_from_lohi(a64, z, ty);
			let bv = self.vec_from_lohi(b64, z, ty);
			let out = match m {
				Pcmpeqb | Pcmpeqw | Pcmpeqd => self.b.ins().icmp(IntCC::Equal, av, bv),
				Pcmpgtb | Pcmpgtw | Pcmpgtd => self.b.ins().icmp(IntCC::SignedGreaterThan, av, bv),
				Paddb | Paddw | Paddd | Paddq => self.b.ins().iadd(av, bv),
				Psubb | Psubw | Psubd | Psubq => self.b.ins().isub(av, bv),
				Paddusb | Paddusw => self.b.ins().uadd_sat(av, bv),
				Paddsb | Paddsw => self.b.ins().sadd_sat(av, bv),
				Psubusb | Psubusw => self.b.ins().usub_sat(av, bv),
				Psubsb | Psubsw => self.b.ins().ssub_sat(av, bv),
				Pmullw => self.b.ins().imul(av, bv),
				Pavgb | Pavgw => self.b.ins().avg_round(av, bv),
				Pminub => self.b.ins().umin(av, bv),
				Pmaxub => self.b.ins().umax(av, bv),
				Pminsw => self.b.ins().smin(av, bv),
				Pmaxsw => self.b.ins().smax(av, bv),
				_ => unreachable!(),
			};
			let out64 = if ty == types::I64X2 {
				out
			} else {
				self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out)
			};
			self.b.ins().extractlane(out64, 0)
		};
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_pabs(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let ty = match m {
			Pabsb => types::I8X16,
			Pabsw => types::I16X8,
			_ => types::I32X4,
		};
		let r0 = mm_idx(self.ins.op_register(0));
		let b64 = self.read_mmx_src64(1);
		let z = self.c(0);
		let bv = self.vec_from_lohi(b64, z, ty);
		let out = self.b.ins().iabs(bv);
		let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
		let lo = self.b.ins().extractlane(out64, 0);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn emit_psign_vec(&mut self, ty: Type, a: Value, b: Value) -> Value {
		let zv = self.zero_vec(ty);
		let is_neg = self.b.ins().icmp(IntCC::SignedLessThan, b, zv);
		let is_zero = self.b.ins().icmp(IntCC::Equal, b, zv);
		let neg_a = self.b.ins().ineg(a);
		let sel = self.b.ins().bitselect(is_neg, neg_a, a);
		self.b.ins().bitselect(is_zero, zv, sel)
	}

	fn simd_psign(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = match m {
			Psignb | Vpsignb => types::I8X16,
			Psignw | Vpsignw => types::I16X8,
			_ => types::I32X4,
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), ty, wide);
		let b_lanes = self.read_src_lanes(src2_op, ty, if vex { 0 } else { 16 }, wide);
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			res[l] = self.emit_psign_vec(ty, a_lanes[l], b_lanes[l]);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn mmx_psign(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let ty = match m {
			Psignb => types::I8X16,
			Psignw => types::I16X8,
			_ => types::I32X4,
		};
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let b64 = self.read_mmx_src64(1);
		let z = self.c(0);
		let av = self.vec_from_lohi(a64, z, ty);
		let bv = self.vec_from_lohi(b64, z, ty);
		let out = self.emit_psign_vec(ty, av, bv);
		let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
		let lo = self.b.ins().extractlane(out64, 0);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn emit_phadd_sub_vec(&mut self, m: Mnemonic, a: Value, b: Value) -> Value {
		use Mnemonic::*;
		let le = MemFlagsData::new().with_endianness(Endianness::Little);
		let ab = self.b.ins().bitcast(types::I8X16, le, a);
		let bb = self.b.ins().bitcast(types::I8X16, le, b);
		let is_dw = matches!(m, Phaddd | Phsubd | Vphaddd | Vphsubd);
		let (even_m, odd_m): ([u8; 16], [u8; 16]) = if is_dw {
			(
				[0, 1, 2, 3, 8, 9, 10, 11, 16, 17, 18, 19, 24, 25, 26, 27],
				[4, 5, 6, 7, 12, 13, 14, 15, 20, 21, 22, 23, 28, 29, 30, 31],
			)
		} else {
			(
				[0, 1, 4, 5, 8, 9, 12, 13, 16, 17, 20, 21, 24, 25, 28, 29],
				[2, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31],
			)
		};
		let e_id = self.b.func.dfg.immediates.push(ConstantData::from(&even_m[..]));
		let o_id = self.b.func.dfg.immediates.push(ConstantData::from(&odd_m[..]));
		let eb = self.b.ins().shuffle(ab, bb, e_id);
		let ob = self.b.ins().shuffle(ab, bb, o_id);
		let ty = if is_dw { types::I32X4 } else { types::I16X8 };
		let e = self.b.ins().bitcast(ty, le, eb);
		let o = self.b.ins().bitcast(ty, le, ob);
		match m {
			Phaddw | Vphaddw | Phaddd | Vphaddd => self.b.ins().iadd(e, o),
			Phaddsw | Vphaddsw => self.b.ins().sadd_sat(e, o),
			Phsubw | Vphsubw | Phsubd | Vphsubd => self.b.ins().isub(e, o),
			_ => self.b.ins().ssub_sat(e, o),
		}
	}

	fn simd_phadd_sub(&mut self, m: Mnemonic, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let b_lanes = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			res[l] = self.emit_phadd_sub_vec(m, a_lanes[l], b_lanes[l]);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn mmx_phadd_sub(&mut self, m: Mnemonic) {
		self.check_mmx_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let b64 = self.read_mmx_src64(1);
		let ab = self.vec_from_lohi(a64, b64, types::I8X16);
		let out = self.emit_phadd_sub_vec(m, ab, ab);
		let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
		let lo = self.b.ins().extractlane(out64, 0);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_pmul_extra(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let ty = match m {
			Pmaddubsw | Psadbw => types::I8X16,
			Pmuludq => types::I64X2,
			_ => types::I16X8,
		};
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let b64 = self.read_mmx_src64(1);
		let z = self.c(0);
		let a = self.vec_from_lohi(a64, z, ty);
		let b = self.vec_from_lohi(b64, z, ty);
		let le = MemFlagsData::new().with_endianness(Endianness::Little);
		let out = match m {
			Pmulhw | Pmulhuw => {
				let signed = m == Pmulhw;
				let (al, bl, ah, bh) = if signed {
					(self.b.ins().swiden_low(a), self.b.ins().swiden_low(b), self.b.ins().swiden_high(a), self.b.ins().swiden_high(b))
				} else {
					(self.b.ins().uwiden_low(a), self.b.ins().uwiden_low(b), self.b.ins().uwiden_high(a), self.b.ins().uwiden_high(b))
				};
				let pl = self.b.ins().imul(al, bl);
				let ph = self.b.ins().imul(ah, bh);
				let pl_b = self.b.ins().bitcast(types::I8X16, le, pl);
				let ph_b = self.b.ins().bitcast(types::I8X16, le, ph);
				let hi_m = [2u8, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31];
				let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&hi_m[..]));
				self.b.ins().shuffle(pl_b, ph_b, imm_id)
			}
			Pmulhrsw => self.b.ins().x86_pmulhrsw(a, b),
			Pmaddubsw => self.b.ins().x86_pmaddubsw(b, a),
			Pmuludq => {
				let c32 = self.c(0xFFFF_FFFF);
				let m32 = self.b.ins().splat(types::I64X2, c32);
				let al = self.b.ins().band(a, m32);
				let bl = self.b.ins().band(b, m32);
				self.b.ins().imul(al, bl)
			}
			Pmaddwd => {
				let al = self.b.ins().swiden_low(a);
				let bl = self.b.ins().swiden_low(b);
				let pl = self.b.ins().imul(al, bl);
				let pl_b = self.b.ins().bitcast(types::I8X16, le, pl);
				let even_m = [0u8, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11];
				let odd_m = [4u8, 5, 6, 7, 12, 13, 14, 15, 4, 5, 6, 7, 12, 13, 14, 15];
				let e_id = self.b.func.dfg.immediates.push(ConstantData::from(&even_m[..]));
				let o_id = self.b.func.dfg.immediates.push(ConstantData::from(&odd_m[..]));
				let es = self.b.ins().shuffle(pl_b, pl_b, e_id);
				let os = self.b.ins().shuffle(pl_b, pl_b, o_id);
				let even32 = self.b.ins().bitcast(types::I32X4, le, es);
				let odd32 = self.b.ins().bitcast(types::I32X4, le, os);
				self.b.ins().iadd(even32, odd32)
			}
			Psadbw => {
				let mx = self.b.ins().umax(a, b);
				let mn = self.b.ins().umin(a, b);
				let diff = self.b.ins().isub(mx, mn);
				let w = self.b.ins().uwiden_low(diff);
				let wb = self.b.ins().bitcast(types::I8X16, le, w);
				let m1 = [8u8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7];
				let i1 = self.b.func.dfg.immediates.push(ConstantData::from(&m1[..]));
				let s1b = self.b.ins().shuffle(wb, wb, i1);
				let s1 = self.b.ins().bitcast(types::I16X8, le, s1b);
				let sum1 = self.b.ins().iadd(w, s1);
				let sum1_b = self.b.ins().bitcast(types::I8X16, le, sum1);
				let m2 = [4u8, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3];
				let i2 = self.b.func.dfg.immediates.push(ConstantData::from(&m2[..]));
				let s2b = self.b.ins().shuffle(sum1_b, sum1_b, i2);
				let s2 = self.b.ins().bitcast(types::I16X8, le, s2b);
				let sum2 = self.b.ins().iadd(sum1, s2);
				let sum2_b = self.b.ins().bitcast(types::I8X16, le, sum2);
				let m3 = [2u8, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1];
				let i3 = self.b.func.dfg.immediates.push(ConstantData::from(&m3[..]));
				let s3b = self.b.ins().shuffle(sum2_b, sum2_b, i3);
				let s3 = self.b.ins().bitcast(types::I16X8, le, s3b);
				let sum3 = self.b.ins().iadd(sum2, s3);
				let lo16 = self.b.ins().extractlane(sum3, 0);
				let lo64 = self.b.ins().uextend(types::I64, lo16);
				self.vec_from_lohi(lo64, z, types::I64X2)
			}
			_ => unreachable!(),
		};
		let out64 = self.b.ins().bitcast(types::I64X2, le, out);
		let lo = self.b.ins().extractlane(out64, 0);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_pmovmskb(&mut self) {
		self.check_mmx_enabled();
		let r1 = mm_idx(self.ins.op_register(1));
		let a64 = self.load_mmx(r1);
		let z = self.c(0);
		let v = self.vec_from_lohi(a64, z, types::I8X16);
		let m = self.b.ins().vhigh_bits(types::I32, v);
		let m64 = self.b.ins().uextend(types::I64, m);
		let m64 = self.b.ins().band_imm_s(m64, 0xFF);
		self.write_op(0, m64);
		self.finish_mmx(None);
	}

	fn mmx_pshufw(&mut self) {
		self.check_mmx_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let b64 = self.read_mmx_src64(1);
		let imm = self.ins.immediate8();
		let z = self.c(0);
		let bv = self.vec_from_lohi(b64, z, types::I8X16);
		let mut mask = [0u8; 16];
		for i in 0..4 {
			let w = ((imm >> (2 * i)) & 3) as u8;
			mask[i * 2] = w * 2;
			mask[i * 2 + 1] = w * 2 + 1;
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let out = self.b.ins().shuffle(bv, bv, imm_id);
		let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
		let lo = self.b.ins().extractlane(out64, 0);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_palignr(&mut self) {
		self.check_mmx_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let b64 = self.read_mmx_src64(1);
		let imm = self.ins.immediate8() as usize;
		let lo = if imm >= 16 {
			self.c(0)
		} else {
			let cat = self.vec_from_lohi(b64, a64, types::I8X16);
			let zv = self.zero_vec(types::I8X16);
			let mut mask = [16u8; 16];
			for i in 0..8 {
				if i + imm < 16 {
					mask[i] = (i + imm) as u8;
				}
			}
			let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
			let out = self.b.ins().shuffle(cat, zv, imm_id);
			let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
			self.b.ins().extractlane(out64, 0)
		};
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_punpck(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let (w, high) = match m {
			Punpcklbw => (1usize, false),
			Punpcklwd => (2, false),
			Punpckldq => (4, false),
			Punpckhbw => (1, true),
			Punpckhwd => (2, true),
			_ => (4, true),
		};
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let b64 = self.read_mmx_src64(1);
		let z = self.c(0);
		let av = self.vec_from_lohi(a64, z, types::I8X16);
		let bv = self.vec_from_lohi(b64, z, types::I8X16);
		let half = 8 / w / 2;
		let base = if high { half } else { 0 };
		let mut mask = [0u8; 16];
		for i in 0..half {
			let off = (base + i) * w;
			for k in 0..w {
				mask[2 * i * w + k] = (off + k) as u8;
				mask[(2 * i + 1) * w + k] = (16 + off + k) as u8;
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let out = self.b.ins().shuffle(av, bv, imm_id);
		let out64 = self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out);
		let lo = self.b.ins().extractlane(out64, 0);
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_pshift(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_mmx_enabled();
		let (ty, bits, kind) = match m {
			Psllw => (types::I16X8, 16u64, 0u8),
			Pslld => (types::I32X4, 32, 0),
			Psllq => (types::I64X2, 64, 0),
			Psrlw => (types::I16X8, 16, 1),
			Psrld => (types::I32X4, 32, 1),
			Psrlq => (types::I64X2, 64, 1),
			Psraw => (types::I16X8, 16, 2),
			_ => (types::I32X4, 32, 2),
		};
		let r0 = mm_idx(self.ins.op_register(0));
		let a64 = self.load_mmx(r0);
		let z = self.c(0);
		let a = self.vec_from_lohi(a64, z, ty);
		let lo = if self.ins.op1_kind() == OpKind::Immediate8 {
			let c = self.ins.immediate8() as u64;
			if c >= bits && kind != 2 {
				self.c(0)
			} else {
				let amt = if c >= bits { bits - 1 } else { c };
				let amt_v = self.b.ins().iconst(types::I32, amt as i64);
				let out = match kind {
					0 => self.b.ins().ishl(a, amt_v),
					1 => self.b.ins().ushr(a, amt_v),
					_ => self.b.ins().sshr(a, amt_v),
				};
				let out64 = if ty == types::I64X2 {
					out
				} else {
					self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out)
				};
				self.b.ins().extractlane(out64, 0)
			}
		} else {
			let count = self.read_mmx_src64(1);
			let in_range = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThan, count, bits as i64);
			let c32 = self.b.ins().ireduce(types::I32, count);
			let out = if kind == 2 {
				let max_c = self.b.ins().iconst(types::I32, (bits - 1) as i64);
				let clamped = self.b.ins().select(in_range, c32, max_c);
				self.b.ins().sshr(a, clamped)
			} else {
				let shifted = if kind == 0 { self.b.ins().ishl(a, c32) } else { self.b.ins().ushr(a, c32) };
				let in_range_i64 = self.b2i(in_range);
				let m64 = self.b.ins().ineg(in_range_i64);
				let mvec = self.b.ins().splat(types::I64X2, m64);
				let mvec = self.b.ins().bitcast(ty, MemFlagsData::new().with_endianness(Endianness::Little), mvec);
				self.b.ins().band(shifted, mvec)
			};
			let out64 = if ty == types::I64X2 {
				out
			} else {
				self.b.ins().bitcast(types::I64X2, MemFlagsData::new().with_endianness(Endianness::Little), out)
			};
			self.b.ins().extractlane(out64, 0)
		};
		self.store_mmx(r0, lo);
		self.finish_mmx(Some(r0));
	}

	fn mmx_pinsrw(&mut self) {
		self.check_mmx_enabled();
		let r0 = mm_idx(self.ins.op_register(0));
		let lane = (self.ins.immediate8() as usize) & 3;
		let v = if self.ins.op1_kind() == OpKind::Memory {
			let a = self.mem_lin(2, None);
			self.mem_read(a, 2)
		} else {
			self.read_op(1)
		};
		let val = self.b.ins().ireduce(types::I16, v);
		self.b.ins().store(mf(), val, self.st, (OFF_MMX as usize + r0 * 8 + lane * 2) as i32);
		self.finish_mmx(Some(r0));
	}

	fn mmx_pextrw(&mut self) {
		self.check_mmx_enabled();
		let r1 = mm_idx(self.ins.op_register(1));
		let lane = (self.ins.immediate8() as usize) & 3;
		let off = (OFF_MMX as usize + r1 * 8 + lane * 2) as i32;
		let v = self.b.ins().uload16(types::I64, mf(), self.st, off);
		self.write_op(0, v);
		self.finish_mmx(None);
	}

	fn emit_fma_val(&mut self, kind: FmaKind, a: Value, b: Value, c: Value, single: bool) -> Value {
		match kind {
			FmaKind::Madd => self.b.ins().fma(a, b, c),
			FmaKind::Msub => {
				let nc = self.b.ins().fneg(c);
				self.b.ins().fma(a, b, nc)
			}
			FmaKind::Nmadd => {
				let na = self.b.ins().fneg(a);
				self.b.ins().fma(na, b, c)
			}
			FmaKind::Nmsub => {
				let na = self.b.ins().fneg(a);
				let nc = self.b.ins().fneg(c);
				self.b.ins().fma(na, b, nc)
			}
			FmaKind::Maddsub | FmaKind::Msubadd => {
				let le = MemFlagsData::new().with_endianness(Endianness::Little);
				let nc = self.b.ins().fneg(c);
				let add_v = self.b.ins().fma(a, b, c);
				let sub_v = self.b.ins().fma(a, b, nc);
				let add_b = self.b.ins().bitcast(types::I8X16, le, add_v);
				let sub_b = self.b.ins().bitcast(types::I8X16, le, sub_v);
				let shuf: [u8; 16] = if single {
					[0, 1, 2, 3, 20, 21, 22, 23, 8, 9, 10, 11, 28, 29, 30, 31]
				} else {
					[0, 1, 2, 3, 4, 5, 6, 7, 24, 25, 26, 27, 28, 29, 30, 31]
				};
				let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&shuf[..]));
				let out_b = if kind == FmaKind::Maddsub {
					self.b.ins().shuffle(sub_b, add_b, imm_id)
				} else {
					self.b.ins().shuffle(add_b, sub_b, imm_id)
				};
				let ty = if single { types::F32X4 } else { types::F64X2 };
				self.b.ins().bitcast(ty, le, out_b)
			}
		}
	}

	fn vex_fma(&mut self, (kind, form, single, scalar): (FmaKind, u16, bool, bool)) {
		self.check_avx_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		if scalar {
			let e0 = self.read_scalar_fp(0, single);
			let e1 = self.read_scalar_fp(1, single);
			let e2 = self.read_scalar_fp(2, single);
			let (a, b, c) = match form {
				132 => (e0, e2, e1),
				213 => (e1, e0, e2),
				_ => (e1, e2, e0),
			};
			let res = self.emit_fma_val(kind, a, b, c, single);
			// Scalar FMA keeps upper elements from destination op0 (r0), unlike VADDSS/VADDSD.
			self.write_scalar_fp(r0, res);
			self.mark_ymm_zero(1u16 << r0);
			return;
		}
		let wide = is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let ty = if single { types::F32X4 } else { types::F64X2 };
		let o0 = self.load_vec_lanes(r0, ty, wide);
		let o1 = self.load_vec_lanes(r1, ty, wide);
		let o2 = self.read_src_lanes(2, ty, 0, wide);
		let mut res = [o0[0]; 2];
		for l in 0..lanes {
			let (a, b, c) = match form {
				132 => (o0[l], o2[l], o1[l]),
				213 => (o1[l], o0[l], o2[l]),
				_ => (o1[l], o2[l], o0[l]),
			};
			res[l] = self.emit_fma_val(kind, a, b, c, single);
		}
		self.store_vec_lanes(r0, res, wide, true);
	}

	fn round_with_imm(&mut self, val: Value, ty: Type, imm: u8) -> Value {
		if imm & 4 != 0 {
			self.round_fp_val_mode(val, ty, true)
		} else {
			match imm & 3 {
				0 => self.b.ins().nearest(val),
				1 => self.b.ins().floor(val),
				2 => self.b.ins().ceil(val),
				_ => self.b.ins().trunc(val),
			}
		}
	}

	fn simd_round(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let imm = self.ins.immediate8();
		let single = matches!(m, Roundps | Roundss | Vroundps | Vroundss);
		let scalar = matches!(m, Roundss | Roundsd | Vroundss | Vroundsd);
		let r0 = xmm_idx(self.ins.op_register(0));
		if scalar {
			let src_op = if vex { 2 } else { 1 };
			let fb = self.read_scalar_fp(src_op, single);
			let fty = if single { types::F32 } else { types::F64 };
			let res = self.round_with_imm(fb, fty, imm);
			if vex {
				let r1 = xmm_idx(self.ins.op_register(1));
				if r0 != r1 {
					let (lo1, hi1) = self.load_xmm(r1);
					self.store_xmm(r0, lo1, hi1);
				}
				self.mark_ymm_zero(1u16 << r0);
			}
			self.write_scalar_fp(r0, res);
			return;
		}
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let fty = if single { types::F32X4 } else { types::F64X2 };
		let src = self.read_src_lanes(1, fty, if vex { 0 } else { 16 }, wide);
		let mut res = [src[0]; 2];
		for l in 0..lanes {
			res[l] = self.round_with_imm(src[l], fty, imm);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_dp(&mut self, single: bool, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let fty = if single { types::F32X4 } else { types::F64X2 };
		let a_lanes = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), fty, wide);
		let b_lanes = self.read_src_lanes(src2_op, fty, if vex { 0 } else { 16 }, wide);
		let imm = self.ins.immediate8();
		let le = MemFlagsData::new().with_endianness(Endianness::Little);
		let zv_f = if single { self.b.ins().f32const(0.0f32) } else { self.b.ins().f64const(0.0f64) };
		let k = if single { 4usize } else { 2usize };
		let mut res = [a_lanes[0]; 2];
		for l in 0..lanes {
			let prod = self.b.ins().fmul(a_lanes[l], b_lanes[l]);
			let mut t = [zv_f; 4];
			for (i, slot) in t.iter_mut().enumerate().take(k) {
				if imm & (0x10 << i) != 0 {
					*slot = self.b.ins().extractlane(prod, i as u8);
				}
			}
			let sum = if single {
				let s1 = self.b.ins().fadd(t[0], t[1]);
				let s2 = self.b.ins().fadd(t[2], t[3]);
				self.b.ins().fadd(s1, s2)
			} else {
				self.b.ins().fadd(t[0], t[1])
			};
			let sum_v = self.b.ins().splat(fty, sum);
			let sum_i = self.b.ins().bitcast(if single { types::I32X4 } else { types::I64X2 }, le, sum_v);
			let mut out_mask = [0u8; 16];
			let w = if single { 4 } else { 8 };
			for i in 0..k {
				if imm & (1 << i) != 0 {
					for j in 0..w {
						out_mask[i * w + j] = 0xFF;
					}
				}
			}
			let mc = self.b.func.dfg.constants.insert(ConstantData::from(&out_mask[..]));
			let mv = self.b.ins().vconst(if single { types::I32X4 } else { types::I64X2 }, mc);
			let masked = self.b.ins().band(sum_i, mv);
			res[l] = self.b.ins().bitcast(fty, le, masked);
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_mpsadbw(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let wide = vex && is_wide_vex(&self.ins);
		let lanes = if wide { 2 } else { 1 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let a = self.load_vec_lanes(xmm_idx(self.ins.op_register(src1_op)), types::I8X16, wide);
		let b = self.read_src_lanes(src2_op, types::I8X16, if vex { 0 } else { 16 }, wide);
		let imm = self.ins.immediate8();
		let zv = self.zero_vec(types::I8X16);
		let mut res = [a[0]; 2];
		for l in 0..lanes {
			let il = if l == 0 { imm } else { imm >> 3 };
			let ao = ((il >> 2) & 1) * 4;
			let bo = (il & 3) * 4;
			let mut acc = self.zero_vec(types::I16X8);
			for j in 0..4u8 {
				let mut am = [16u8; 16];
				let mut bm = [16u8; 16];
				for i in 0..8usize {
					am[i] = ao + i as u8 + j;
					bm[i] = bo + j;
				}
				let aid = self.b.func.dfg.immediates.push(ConstantData::from(&am[..]));
				let bid = self.b.func.dfg.immediates.push(ConstantData::from(&bm[..]));
				let av = self.b.ins().shuffle(a[l], zv, aid);
				let bv = self.b.ins().shuffle(b[l], zv, bid);
				let mx = self.b.ins().umax(av, bv);
				let mn = self.b.ins().umin(av, bv);
				let diff = self.b.ins().isub(mx, mn);
				let w = self.b.ins().uwiden_low(diff);
				acc = self.b.ins().iadd(acc, w);
			}
			res[l] = acc;
		}
		self.store_vec_lanes(r0, res, wide, vex);
	}

	fn simd_insertps(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let imm = self.ins.immediate8();
		let r0 = xmm_idx(self.ins.op_register(0));
		let src1_op = if vex { 1 } else { 0 };
		let src2_op = if vex { 2 } else { 1 };
		let elem = if self.ins.op_kind(src2_op) == OpKind::Memory {
			let a = self.mem_lin(4, None);
			let v = self.mem_read(a, 4);
			self.b.ins().ireduce(types::I32, v)
		} else {
			let r2 = xmm_idx(self.ins.op_register(src2_op));
			let v2 = self.load_xmm_vec(r2, types::I32X4);
			self.b.ins().extractlane(v2, (imm >> 6) & 3)
		};
		let dst_lane = (imm >> 4) & 3;
		let a_vec = self.load_xmm_vec(xmm_idx(self.ins.op_register(src1_op)), types::I32X4);
		let inserted = self.b.ins().insertlane(a_vec, elem, dst_lane);
		let out = if imm & 0x0F != 0 {
			let mut zmask = [0u8; 16];
			for i in 0..4usize {
				if imm & (1 << i) == 0 {
					for j in 0..4 {
						zmask[i * 4 + j] = 0xFF;
					}
				}
			}
			let mc = self.b.func.dfg.constants.insert(ConstantData::from(&zmask[..]));
			let mv = self.b.ins().vconst(types::I32X4, mc);
			self.b.ins().band(inserted, mv)
		} else {
			inserted
		};
		self.store_xmm_vec(r0, out);
		if vex {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn simd_pcmpstr(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let imm = self.ins.immediate8();
		let explicit = matches!(m, Pcmpestri | Pcmpestri64 | Pcmpestrm | Pcmpestrm64 | Vpcmpestri | Vpcmpestri64 | Vpcmpestrm | Vpcmpestrm64);
		let wide = matches!(m, Pcmpestri64 | Pcmpestrm64 | Vpcmpestri64 | Vpcmpestrm64);
		let mask_out = matches!(m, Pcmpestrm | Pcmpestrm64 | Pcmpistrm | Vpcmpestrm | Vpcmpestrm64 | Vpcmpistrm);
		let src1_idx = xmm_idx(self.ins.op_register(0));
		let src2_idx = if self.ins.op_kind(1) == OpKind::Memory {
			let a = self.mem_lin(16, None);
			let (lo, hi) = self.mem_read_16(a);
			self.b.ins().store(mf(), lo, self.st, OFF_SCRATCH);
			self.b.ins().store(mf(), hi, self.st, OFF_SCRATCH + 8);
			-1i64
		} else {
			xmm_idx(self.ins.op_register(1)) as i64
		};
		let (la_v, lb_v) = if explicit {
			let w = if wide { 64 } else { 32 };
			(self.gget(RAX, w), self.gget(RDX, w))
		} else {
			(self.c(0), self.c(0))
		};
		let cfg_val = (imm as u32) | ((explicit as u32) << 8) | ((wide as u32) << 9) | ((mask_out as u32) << 10);
		let cfg_v = self.b.ins().iconst(types::I32, cfg_val as i64);
		let s1_v = self.b.ins().iconst(types::I32, src1_idx as i64);
		let s2_v = self.b.ins().iconst(types::I32, src2_idx);
		let f = self.sym(RELOC_HELPER, HELPER_PCMPSTR);
		let pcmpstr_sig = lazy_sig(&mut self.pcmpstr_sig, self.b, make_pcmpstr_sig);
		let call = self.b.ins().call_indirect(pcmpstr_sig, f, &[self.st, cfg_v, s1_v, s2_v, la_v, lb_v]);
		let fl = self.b.inst_results(call)[0];
		if mask_out {
			if vex {
				self.mark_ymm_zero(1);
			}
		} else {
			let idx = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH + 16);
			self.gset(RCX, 32, idx);
		}
		self.set_arith(fl);
	}

	fn mem_read_10(&mut self, lin: Value) -> (Value, Value) {
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, 10);
				let m = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), p, 0);
				let se = self.b.ins().uload16(types::I64, MemFlagsData::new().with_notrap(), p, 8);
				(m, se)
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.b.append_block_param(done, types::I64);
				self.branch_unpaged_ram(lin, 10, fast, slow);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				let fm = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, 0);
				let fse = self.b.ins().uload16(types::I64, MemFlagsData::new().with_notrap(), hp, 8);
				self.b.ins().jump(done, &[BlockArg::Value(fm), BlockArg::Value(fse)]);

				self.b.switch_to_block(slow);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, 10);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let sm = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
				let sse = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SCRATCH + 8);
				self.b.ins().jump(done, &[BlockArg::Value(sm), BlockArg::Value(sse)]);

				self.b.switch_to_block(done);
				let p = self.b.block_params(done);
				(p[0], p[1])
			}
			MemoryModel::Callback => {
				let (addend, hit, _) = self.tlb_probe(lin, 10, false);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.b.append_block_param(done, types::I64);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let hp = self.b.ins().iadd(lin, addend);
				let fm = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, 0);
				let fse = self.b.ins().uload16(types::I64, MemFlagsData::new().with_notrap(), hp, 8);
				self.b.ins().jump(done, &[BlockArg::Value(fm), BlockArg::Value(fse)]);

				self.b.switch_to_block(slow);
				self.check_canonical_slow(lin, 10);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, 10);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let sm = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
				let sse = self.b.ins().uload16(types::I64, mf(), self.st, OFF_SCRATCH + 8);
				self.b.ins().jump(done, &[BlockArg::Value(sm), BlockArg::Value(sse)]);

				self.b.switch_to_block(done);
				let p = self.b.block_params(done);
				(p[0], p[1])
			}
		}
	}

	fn mem_write_10(&mut self, lin: Value, m: Value, se: Value) {
		let se16 = self.b.ins().ireduce(types::I16, se);
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, 10);
				self.b.ins().store(MemFlagsData::new().with_notrap(), m, p, 0);
				self.b.ins().store(MemFlagsData::new().with_notrap(), se16, p, 8);
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.branch_unpaged_write(lin, 10, fast, slow);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				self.b.ins().store(MemFlagsData::new().with_notrap(), m, hp, 0);
				self.b.ins().store(MemFlagsData::new().with_notrap(), se16, hp, 8);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(slow);
				self.b.ins().store(mf(), m, self.st, OFF_SCRATCH);
				self.b.ins().store(mf(), se16, self.st, OFF_SCRATCH + 8);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_WRITE);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, 10);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(done);
			}
			MemoryModel::Callback => {
				let (addend, hit, _) = self.tlb_probe(lin, 10, true);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let hp = self.b.ins().iadd(lin, addend);
				self.b.ins().store(MemFlagsData::new().with_notrap(), m, hp, 0);
				self.b.ins().store(MemFlagsData::new().with_notrap(), se16, hp, 8);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(slow);
				self.check_canonical_slow(lin, 10);
				self.b.ins().store(mf(), m, self.st, OFF_SCRATCH);
				self.b.ins().store(mf(), se16, self.st, OFF_SCRATCH + 8);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_WRITE);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, 10);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				self.b.ins().jump(done, &[]);

				self.b.switch_to_block(done);
			}
		}
	}

	fn check_x87_enabled(&mut self, waits: bool) {
		self.ensure_fpu_loaded();
		if self.simd_checked & 8 == 0 {
			let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
			let em_ts = self.b.ins().band_imm_s(cr0, (CR0_EM | CR0_TS) as i64);
			let ok = self.b.ins().icmp_imm_s(IntCC::Equal, em_ts, 0);
			self.check(ok, NM);
			self.simd_checked |= 8;
		}
		if waits && self.simd_checked & 16 == 0 {
			let sw = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_SW);
			let es = self.b.ins().band_imm_s(sw, 0x80);
			let es_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, es, 0);
			let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
			let ne = self.b.ins().band_imm_s(cr0, CR0_NE as i64);
			let ne_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, ne, 0);
			let mf_hit = self.b.ins().band(es_set, ne_set);
			let no_mf = self.b.ins().icmp_imm_s(IntCC::Equal, mf_hit, 0);
			self.check(no_mf, MF);
			self.simd_checked |= 16;
		}
	}

	fn call_x87(&mut self, op: u32, arg0: Value, arg1: Value) -> Value {
		let op_v = self.b.ins().iconst(types::I32, op as i64);
		let f = self.sym(RELOC_HELPER, HELPER_X87);
		let x87_sig = lazy_sig(&mut self.x87_sig, self.b, make_x87_sig);
		let call = self.b.ins().call_indirect(x87_sig, f, &[self.st, op_v, arg0, arg1]);
		self.b.inst_results(call)[0]
	}

	fn x87_load_reg(&mut self, phys: Value) -> (Value, Value) {
		let off_m = self.b.ins().ishl_imm_s(phys, 3);
		let p_m = self.b.ins().iadd(self.st, off_m);
		let m = self.b.ins().load(types::I64, mf(), p_m, OFF_MMX);
		let off_se = self.b.ins().ishl_imm_s(phys, 1);
		let p_se = self.b.ins().iadd(self.st, off_se);
		let se = self.b.ins().uload16(types::I32, mf(), p_se, OFF_FPU_SE);
		(m, se)
	}

	fn x87_store_reg(&mut self, phys: Value, m: Value, se: Value) {
		let off_m = self.b.ins().ishl_imm_s(phys, 3);
		let p_m = self.b.ins().iadd(self.st, off_m);
		self.b.ins().store(mf(), m, p_m, OFF_MMX);
		let off_se = self.b.ins().ishl_imm_s(phys, 1);
		let p_se = self.b.ins().iadd(self.st, off_se);
		let se16 = self.b.ins().ireduce(types::I16, se);
		self.b.ins().store(mf(), se16, p_se, OFF_FPU_SE);
	}

	fn x87_reg_class(&mut self, m: Value, se: Value) -> Value {
		let e = self.b.ins().band_imm_s(se, 0x7FFF);
		let e_zero = self.b.ins().icmp_imm_s(IntCC::Equal, e, 0);
		let m_zero = self.b.ins().icmp_imm_s(IntCC::Equal, m, 0);
		let is_zero = self.b.ins().band(e_zero, m_zero);
		let e_max = self.b.ins().icmp_imm_s(IntCC::Equal, e, 0x7FFF);
		let m_hi_clear = self.b.ins().icmp_imm_s(IntCC::SignedGreaterThanOrEqual, m, 0);
		let sp = self.b.ins().bor(e_zero, e_max);
		let is_special = self.b.ins().bor(sp, m_hi_clear);
		let c0 = self.b.ins().iconst(types::I32, 0);
		let c1 = self.b.ins().iconst(types::I32, 1);
		let c2 = self.b.ins().iconst(types::I32, 2);
		let t = self.b.ins().select(is_special, c2, c0);
		self.b.ins().select(is_zero, c1, t)
	}

	fn x87_set_tag_bits(&mut self, tag: Value, phys: Value, bits: Value) -> Value {
		let sh = self.b.ins().ishl_imm_s(phys, 1);
		let three = self.b.ins().iconst(types::I32, 3);
		let clr = self.b.ins().ishl(three, sh);
		let nclr = self.b.ins().bnot(clr);
		let kept = self.b.ins().band(tag, nclr);
		let put = self.b.ins().ishl(bits, sh);
		self.b.ins().bor(kept, put)
	}

	fn x87_tag_is_empty(&mut self, tag: Value, phys: Value) -> Value {
		let sh = self.b.ins().ishl_imm_s(phys, 1);
		let t = self.b.ins().ushr(tag, sh);
		let t2 = self.b.ins().band_imm_s(t, 3);
		self.b.ins().icmp_imm_s(IntCC::Equal, t2, 3)
	}

	fn x87_clear_c1(&mut self) {
		let sw = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_SW);
		let nsw = self.b.ins().band_imm_s(sw, !0x0200i64);
		let nsw16 = self.b.ins().ireduce(types::I16, nsw);
		self.b.ins().store(mf(), nsw16, self.st, OFF_FPU_SW);
	}

	fn x87_mark_dirty(&mut self) {
		let one = self.b.ins().iconst(types::I8, 1);
		self.b.ins().store(mf(), one, self.st, OFF_X87_DIRTY);
	}

	fn x87_fld(&mut self) {
		self.check_x87_enabled(true);
		if self.ins.op0_kind() == OpKind::Memory {
			let ms = self.ins.memory_size();
			let (fmt, arg0, arg1) = match ms {
				MemorySize::Float80 => {
					let a = self.mem_lin(10, None);
					let (m, se) = self.mem_read_10(a);
					(2u32, m, se)
				}
				MemorySize::Float32 => {
					let a = self.mem_lin(4, None);
					let v = self.mem_read(a, 4);
					(0u32, v, self.c(0))
				}
				_ => {
					let a = self.mem_lin(8, None);
					let v = self.mem_read(a, 8);
					(1u32, v, self.c(0))
				}
			};
			self.call_x87(X87_FLD_MEM | (fmt << 4), arg0, arg1);
			self.simd_checked &= !(4 | 16);
			return;
		}
		let si = st_idx(self.ins.op_register(0));
		let top = self.b.ins().uload8(types::I64, mf(), self.st, OFF_FPU_TOP);
		let tag = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_TAG);
		let psrc = if si == 0 {
			top
		} else {
			let sum = self.b.ins().iadd_imm_s(top, si as i64);
			self.b.ins().band_imm_s(sum, 7)
		};
		let nt_raw = self.b.ins().iadd_imm_s(top, 7);
		let new_top = self.b.ins().band_imm_s(nt_raw, 7);
		let psrc32 = self.b.ins().ireduce(types::I32, psrc);
		let new_top32 = self.b.ins().ireduce(types::I32, new_top);
		let src_empty = self.x87_tag_is_empty(tag, psrc32);
		let dst_empty = self.x87_tag_is_empty(tag, new_top32);
		let dst_full = self.b.ins().bxor_imm_s(dst_empty, 1);
		let slow_cond = self.b.ins().bor(src_empty, dst_full);
		let fast = self.b.create_block();
		let slow = self.b.create_block();
		let done = self.b.create_block();
		self.b.set_cold_block(slow);
		self.b.ins().brif(slow_cond, slow, &[], fast, &[]);

		self.b.switch_to_block(fast);
		let (m, se) = self.x87_load_reg(psrc);
		let cls = self.x87_reg_class(m, se);
		self.x87_store_reg(new_top, m, se);
		let new_tag = self.x87_set_tag_bits(tag, new_top32, cls);
		let new_tag16 = self.b.ins().ireduce(types::I16, new_tag);
		self.b.ins().store(mf(), new_tag16, self.st, OFF_FPU_TAG);
		let new_top8 = self.b.ins().ireduce(types::I8, new_top);
		self.b.ins().store(mf(), new_top8, self.st, OFF_FPU_TOP);
		self.x87_clear_c1();
		self.x87_mark_dirty();
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(slow);
		let z = self.c(0);
		self.call_x87(X87_FLD_REG_SLOW | ((si as u32) << 8), z, z);
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(done);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_fst(&mut self, pop: bool) {
		self.check_x87_enabled(true);
		if self.ins.op0_kind() == OpKind::Memory {
			let ms = self.ins.memory_size();
			let (fmt, n) = match ms {
				MemorySize::Float32 => (0u32, 4usize),
				MemorySize::Float64 => (1u32, 8usize),
				_ => (2u32, 10usize),
			};
			let z = self.c(0);
			let res = self.call_x87(X87_FST_MEM | (fmt << 4) | ((pop as u32) << 16), z, z);
			self.x87_commit_mem_store(res, n);
			return;
		}
		let i = st_idx(self.ins.op_register(0));
		let top = self.b.ins().uload8(types::I64, mf(), self.st, OFF_FPU_TOP);
		let top32 = self.b.ins().ireduce(types::I32, top);
		let tag = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_TAG);
		let src_empty = self.x87_tag_is_empty(tag, top32);
		let fast = self.b.create_block();
		let slow = self.b.create_block();
		let done = self.b.create_block();
		self.b.set_cold_block(slow);
		self.b.ins().brif(src_empty, slow, &[], fast, &[]);

		self.b.switch_to_block(fast);
		let (m, se) = self.x87_load_reg(top);
		let pi = if i == 0 {
			top
		} else {
			let sum = self.b.ins().iadd_imm_s(top, i as i64);
			self.b.ins().band_imm_s(sum, 7)
		};
		let pi32 = self.b.ins().ireduce(types::I32, pi);
		let cls = self.x87_reg_class(m, se);
		self.x87_store_reg(pi, m, se);
		let mut new_tag = self.x87_set_tag_bits(tag, pi32, cls);
		if pop {
			let three = self.b.ins().iconst(types::I32, 3);
			new_tag = self.x87_set_tag_bits(new_tag, top32, three);
			let nt_raw = self.b.ins().iadd_imm_s(top, 1);
			let nt = self.b.ins().band_imm_s(nt_raw, 7);
			let nt8 = self.b.ins().ireduce(types::I8, nt);
			self.b.ins().store(mf(), nt8, self.st, OFF_FPU_TOP);
		}
		let new_tag16 = self.b.ins().ireduce(types::I16, new_tag);
		self.b.ins().store(mf(), new_tag16, self.st, OFF_FPU_TAG);
		self.x87_clear_c1();
		self.x87_mark_dirty();
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(slow);
		let z = self.c(0);
		self.call_x87(X87_FST_REG_SLOW | ((i as u32) << 8) | ((pop as u32) << 16), z, z);
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(done);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_commit_mem_store(&mut self, res: Value, n: usize) {
		let v0 = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
		let v1 = if n == 10 { Some(self.b.ins().uload16(types::I64, mf(), self.st, OFF_SCRATCH + 8)) } else { None };
		let ui_s = self.b.ins().ushr_imm_s(res, 40);
		let ui = self.b.ins().band_imm_s(ui_s, 1);
		let do_write = self.b.ins().icmp_imm_s(IntCC::Equal, ui, 0);
		let wr = self.b.create_block();
		let commit = self.b.create_block();
		self.b.ins().brif(do_write, wr, &[], commit, &[]);

		let saved_w = self.tlb_cache_w.clone();
		let saved_r = self.tlb_cache_r.clone();
		let saved_seg = self.seg_cache;
		self.b.switch_to_block(wr);
		let lin = self.mem_lin(n as u64, None);
		if let Some(se) = v1 {
			self.mem_write_10(lin, v0, se);
		} else {
			self.mem_write(lin, n, v0);
		}
		self.b.ins().jump(commit, &[]);

		self.b.switch_to_block(commit);
		self.tlb_cache_w = saved_w;
		self.tlb_cache_r = saved_r;
		self.seg_cache = saved_seg;
		let sw16 = self.b.ins().ireduce(types::I16, res);
		let tag_s = self.b.ins().ushr_imm_s(res, 16);
		let tag16 = self.b.ins().ireduce(types::I16, tag_s);
		let top_s = self.b.ins().ushr_imm_s(res, 32);
		let top8 = self.b.ins().ireduce(types::I8, top_s);
		self.b.ins().store(mf(), sw16, self.st, OFF_FPU_SW);
		self.b.ins().store(mf(), tag16, self.st, OFF_FPU_TAG);
		self.b.ins().store(mf(), top8, self.st, OFF_FPU_TOP);
		self.x87_mark_dirty();
		self.simd_checked &= !(4 | 16);
	}

	fn x87_fild(&mut self) {
		self.check_x87_enabled(true);
		let n = self.ins.memory_size().size();
		let fmt = match n {
			2 => 0u32,
			4 => 1u32,
			_ => 2u32,
		};
		let lin = self.mem_lin(n as u64, None);
		let v = self.mem_read(lin, n);
		let z = self.c(0);
		self.call_x87(X87_FILD | (fmt << 4), v, z);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_fist(&mut self, pop: bool, trunc: bool) {
		self.check_x87_enabled(true);
		let n = self.ins.memory_size().size();
		let fmt = match n {
			2 => 0u32,
			4 => 1u32,
			_ => 2u32,
		};
		let z = self.c(0);
		let op = X87_FIST_MEM | (fmt << 4) | ((pop as u32) << 16) | ((trunc as u32) << 19);
		let res = self.call_x87(op, z, z);
		self.x87_commit_mem_store(res, n);
	}

	fn x87_binop(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_x87_enabled(true);
		let is_int = matches!(m, Fiadd | Fisub | Fisubr | Fimul | Fidiv | Fidivr);
		let subop = match m {
			Fadd | Faddp | Fiadd => 0u32,
			Fsub | Fsubp | Fisub => 1u32,
			Fsubr | Fsubrp | Fisubr => 2u32,
			Fmul | Fmulp | Fimul => 3u32,
			Fdiv | Fdivp | Fidiv => 4u32,
			_ => 5u32,
		};
		let pop = matches!(m, Faddp | Fsubp | Fsubrp | Fmulp | Fdivp | Fdivrp);
		let has_mem = self.ins.op_count() > 0 && self.ins.op0_kind() == OpKind::Memory;
		let (dst, src, fmt, arg0) = if has_mem {
			let n = self.ins.memory_size().size();
			let fmt = if is_int {
				if n == 2 { 2u32 } else { 3u32 }
			} else if n == 4 {
				0u32
			} else {
				1u32
			};
			let lin = self.mem_lin(n as u64, None);
			let v = self.mem_read(lin, n);
			(0usize, 0usize, fmt, v)
		} else {
			let nops = self.ins.op_count();
			let (d, s) = if nops >= 2 { (st_idx(self.ins.op_register(0)), st_idx(self.ins.op_register(1))) } else { (1, 0) };
			(d, s, 0u32, self.c(0))
		};
		let z = self.c(0);
		let op = X87_BINOP
			| (subop << 4)
			| ((dst as u32) << 8)
			| ((src as u32) << 12)
			| ((pop as u32) << 16)
			| ((has_mem as u32) << 17)
			| (fmt << 20);
		self.call_x87(op, arg0, z);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_com(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_x87_enabled(true);
		let quiet = matches!(m, Fucom | Fucomp | Fucompp);
		let pops = match m {
			Fcomp | Fucomp => 1u32,
			Fcompp | Fucompp => 2u32,
			_ => 0u32,
		};
		let has_mem = self.ins.op_count() > 0 && self.ins.op0_kind() == OpKind::Memory;
		let (src, fmt, arg0) = if has_mem {
			let n = self.ins.memory_size().size();
			let fmt = if n == 4 { 0u32 } else { 1u32 };
			let lin = self.mem_lin(n as u64, None);
			let v = self.mem_read(lin, n);
			(0usize, fmt, v)
		} else {
			let nops = self.ins.op_count();
			let s = if nops >= 2 {
				st_idx(self.ins.op_register(1))
			} else if nops == 1 {
				st_idx(self.ins.op_register(0))
			} else {
				1
			};
			(s, 0u32, self.c(0))
		};
		let z = self.c(0);
		let op = X87_COM | (pops << 4) | ((src as u32) << 8) | ((has_mem as u32) << 17) | ((quiet as u32) << 18) | (fmt << 20);
		self.call_x87(op, arg0, z);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_comi(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_x87_enabled(true);
		self.materialize();
		let i = if self.ins.op_count() >= 2 { st_idx(self.ins.op_register(1)) } else { 1 };
		let pop = matches!(m, Fcomip | Fucomip);
		let quiet = matches!(m, Fucomi | Fucomip);
		let z = self.c(0);
		let op = X87_COMI | ((i as u32) << 8) | ((pop as u32) << 16) | ((quiet as u32) << 18);
		let res = self.call_x87(op, z, z);
		let update = self.b.ins().icmp_imm_s(IntCC::NotEqual, res, -1i64);
		let rf = self.b.use_var(self.rflags);
		let kept = self.b.ins().band_imm_s(rf, !ARITH as i64);
		let updated = self.b.ins().bor(kept, res);
		let final_rf = self.b.ins().select(update, updated, rf);
		self.set_rflags(final_rf);
		self.flags = Flags::Known;
		self.simd_checked &= !(4 | 16);
	}

	fn x87_const(&mut self, is_one: bool) {
		self.check_x87_enabled(true);
		let top = self.b.ins().uload8(types::I64, mf(), self.st, OFF_FPU_TOP);
		let tag = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_TAG);
		let nt_raw = self.b.ins().iadd_imm_s(top, 7);
		let new_top = self.b.ins().band_imm_s(nt_raw, 7);
		let new_top32 = self.b.ins().ireduce(types::I32, new_top);
		let is_empty7 = self.x87_tag_is_empty(tag, new_top32);
		let fast = self.b.create_block();
		let slow = self.b.create_block();
		let done = self.b.create_block();
		self.b.set_cold_block(slow);
		self.b.ins().brif(is_empty7, fast, &[], slow, &[]);

		self.b.switch_to_block(fast);
		let m = self.c(if is_one { 1u64 << 63 } else { 0 });
		let se = self.b.ins().iconst(types::I32, if is_one { 0x3FFF } else { 0 });
		self.x87_store_reg(new_top, m, se);
		let cls = self.b.ins().iconst(types::I32, if is_one { 0 } else { 1 });
		let new_tag = self.x87_set_tag_bits(tag, new_top32, cls);
		let new_tag16 = self.b.ins().ireduce(types::I16, new_tag);
		self.b.ins().store(mf(), new_tag16, self.st, OFF_FPU_TAG);
		let new_top8 = self.b.ins().ireduce(types::I8, new_top);
		self.b.ins().store(mf(), new_top8, self.st, OFF_FPU_TOP);
		self.x87_mark_dirty();
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(slow);
		let z = self.c(0);
		self.call_x87(X87_CONST_OVERFLOW, z, z);
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(done);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_const_extra(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_x87_enabled(true);
		let cid = match m {
			Fldl2t => 1u32,
			Fldl2e => 2u32,
			Fldpi => 3u32,
			Fldlg2 => 4u32,
			_ => 5u32,
		};
		let z = self.c(0);
		self.call_x87(X87_CONST_OVERFLOW | (cid << 4), z, z);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_misc(&mut self, subop: u32) {
		self.check_x87_enabled(true);
		let z = self.c(0);
		self.call_x87(X87_MISC | (subop << 4), z, z);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_unary(&mut self, is_abs: bool) {
		self.check_x87_enabled(true);
		let top = self.b.ins().uload8(types::I64, mf(), self.st, OFF_FPU_TOP);
		let top32 = self.b.ins().ireduce(types::I32, top);
		let tag = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_TAG);
		let is_empty = self.x87_tag_is_empty(tag, top32);
		let fast = self.b.create_block();
		let slow = self.b.create_block();
		let done = self.b.create_block();
		self.b.set_cold_block(slow);
		self.b.ins().brif(is_empty, slow, &[], fast, &[]);

		self.b.switch_to_block(fast);
		let off_se = self.b.ins().ishl_imm_s(top, 1);
		let p_se = self.b.ins().iadd(self.st, off_se);
		let se = self.b.ins().uload16(types::I32, mf(), p_se, OFF_FPU_SE);
		let nse = if is_abs { self.b.ins().band_imm_s(se, 0x7FFF) } else { self.b.ins().bxor_imm_s(se, 0x8000) };
		let nse16 = self.b.ins().ireduce(types::I16, nse);
		self.b.ins().store(mf(), nse16, p_se, OFF_FPU_SE);
		self.x87_clear_c1();
		self.x87_mark_dirty();
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(slow);
		let z = self.c(0);
		self.call_x87(X87_UNARY_EMPTY, z, z);
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(done);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_fxch(&mut self) {
		self.check_x87_enabled(true);
		let i = if self.ins.op_count() >= 2 { st_idx(self.ins.op_register(1)) } else { 1 };
		let top = self.b.ins().uload8(types::I64, mf(), self.st, OFF_FPU_TOP);
		let top32 = self.b.ins().ireduce(types::I32, top);
		let tag = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_TAG);
		let pi = if i == 0 {
			top
		} else {
			let sum = self.b.ins().iadd_imm_s(top, i as i64);
			self.b.ins().band_imm_s(sum, 7)
		};
		let pi32 = self.b.ins().ireduce(types::I32, pi);
		let empty0 = self.x87_tag_is_empty(tag, top32);
		let emptyi = self.x87_tag_is_empty(tag, pi32);
		let any_empty = self.b.ins().bor(empty0, emptyi);
		let fast = self.b.create_block();
		let slow = self.b.create_block();
		let done = self.b.create_block();
		self.b.set_cold_block(slow);
		self.b.ins().brif(any_empty, slow, &[], fast, &[]);

		self.b.switch_to_block(fast);
		let (ma, sea) = self.x87_load_reg(top);
		let (mb, seb) = self.x87_load_reg(pi);
		self.x87_store_reg(top, mb, seb);
		self.x87_store_reg(pi, ma, sea);
		let clsa = self.x87_reg_class(mb, seb);
		let clsb = self.x87_reg_class(ma, sea);
		let t1 = self.x87_set_tag_bits(tag, top32, clsa);
		let t2 = self.x87_set_tag_bits(t1, pi32, clsb);
		let t2_16 = self.b.ins().ireduce(types::I16, t2);
		self.b.ins().store(mf(), t2_16, self.st, OFF_FPU_TAG);
		self.x87_clear_c1();
		self.x87_mark_dirty();
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(slow);
		let z = self.c(0);
		self.call_x87(X87_FXCH_SLOW | ((i as u32) << 8), z, z);
		self.b.ins().jump(done, &[]);

		self.b.switch_to_block(done);
		self.simd_checked &= !(4 | 16);
	}

	fn x87_ffree(&mut self) {
		self.check_x87_enabled(true);
		let i = if self.ins.op_count() >= 1 { st_idx(self.ins.op_register(0)) } else { 0 };
		let top = self.b.ins().uload8(types::I32, mf(), self.st, OFF_FPU_TOP);
		let p = if i == 0 {
			top
		} else {
			let sum = self.b.ins().iadd_imm_s(top, i as i64);
			self.b.ins().band_imm_s(sum, 7)
		};
		let tag = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_TAG);
		let three = self.b.ins().iconst(types::I32, 3);
		let ntag = self.x87_set_tag_bits(tag, p, three);
		let ntag16 = self.b.ins().ireduce(types::I16, ntag);
		self.b.ins().store(mf(), ntag16, self.st, OFF_FPU_TAG);
		self.x87_mark_dirty();
	}

	fn x87_fnstsw(&mut self) {
		self.check_x87_enabled(false);
		let sw = self.b.ins().uload16(types::I64, mf(), self.st, OFF_FPU_SW);
		let top = self.b.ins().uload8(types::I64, mf(), self.st, OFF_FPU_TOP);
		let sw_keep = self.b.ins().band_imm_s(sw, !0x3800i64);
		let top_masked = self.b.ins().band_imm_s(top, 7);
		let top_sh = self.b.ins().ishl_imm_s(top_masked, 11);
		let val = self.b.ins().bor(sw_keep, top_sh);
		self.write_op(0, val);
	}

	fn x87_fnstcw(&mut self) {
		self.check_x87_enabled(false);
		let cw = self.b.ins().uload16(types::I64, mf(), self.st, OFF_FPU_CW);
		self.write_op(0, cw);
	}

	fn x87_fldcw(&mut self) {
		self.check_x87_enabled(false);
		let v = self.read_op(0);
		let masked = self.b.ins().band_imm_s(v, 0x1F3F);
		let cw = self.b.ins().bor_imm_s(masked, 0x40);
		let cw16 = self.b.ins().ireduce(types::I16, cw);
		self.b.ins().store(mf(), cw16, self.st, OFF_FPU_CW);
		let cw32 = self.b.ins().ireduce(types::I32, cw);
		let sw = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_SW);
		let ncw = self.b.ins().bnot(cw32);
		let pending = self.b.ins().band(sw, ncw);
		let pending6 = self.b.ins().band_imm_s(pending, 0x3F);
		let es_on = self.b.ins().icmp_imm_s(IntCC::NotEqual, pending6, 0);
		let sw_clr = self.b.ins().band_imm_s(sw, !0x8080i64);
		let sw_set = self.b.ins().bor_imm_s(sw, 0x8080u16 as i16 as i64);
		let nsw = self.b.ins().select(es_on, sw_set, sw_clr);
		let nsw16 = self.b.ins().ireduce(types::I16, nsw);
		self.b.ins().store(mf(), nsw16, self.st, OFF_FPU_SW);
		self.x87_mark_dirty();
		self.simd_checked &= !(4 | 16);
	}

	fn x87_fnclex(&mut self) {
		self.check_x87_enabled(false);
		let sw = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_SW);
		let nsw = self.b.ins().band_imm_s(sw, !0x80FFi64);
		let nsw16 = self.b.ins().ireduce(types::I16, nsw);
		self.b.ins().store(mf(), nsw16, self.st, OFF_FPU_SW);
		self.x87_mark_dirty();
	}

	fn x87_fninit(&mut self) {
		// Match vibe-cpu::fpu::exec (CR0.TS -> #NM) before modifying FPU state.
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let ts = self.b.ins().band_imm_s(cr0, CR0_TS as i64);
		let no_ts = self.b.ins().icmp_imm_s(IntCC::Equal, ts, 0);
		self.check(no_ts, NM);
		self.ensure_fpu_loaded();
		let cw = self.b.ins().iconst(types::I16, 0x037F);
		let zero16 = self.b.ins().iconst(types::I16, 0);
		let zero8 = self.b.ins().iconst(types::I8, 0);
		let tag = self.b.ins().iconst(types::I16, 0xFFFFu16 as i16 as i64);
		self.b.ins().store(mf(), cw, self.st, OFF_FPU_CW);
		self.b.ins().store(mf(), zero16, self.st, OFF_FPU_SW);
		self.b.ins().store(mf(), zero8, self.st, OFF_FPU_TOP);
		self.b.ins().store(mf(), tag, self.st, OFF_FPU_TAG);
		self.x87_mark_dirty();
		self.simd_checked &= !(4 | 16);
		if self.opts.machine {
			// fpu_writeback does not overwrite fip/fcs/fdp/fds/fop, so clear them on cpu.fpu.
			let f = self.sym(RELOC_HELPER, HELPER_HLE);
			let id_v = self.b.ins().iconst(types::I32, CB_FNINIT as i64);
			let hle_sig = lazy_sig(&mut self.hle_sig, self.b, make_hle_sig);
			let _ = self.b.ins().call_indirect(hle_sig, f, &[self.st, id_v]);
		}
	}

	fn x87_wait(&mut self) {
		let cr0 = self.b.ins().load(types::I64, mf(), self.st, OFF_CR0);
		let ts_mp = self.b.ins().band_imm_s(cr0, (CR0_TS | CR0_MP) as i64);
		let both = self.b.ins().icmp_imm_s(IntCC::Equal, ts_mp, (CR0_TS | CR0_MP) as i64);
		let no_nm = self.b.ins().bxor_imm_s(both, 1);
		self.check(no_nm, NM);
		if self.simd_checked & 16 == 0 {
			let sw = self.b.ins().uload16(types::I32, mf(), self.st, OFF_FPU_SW);
			let es = self.b.ins().band_imm_s(sw, 0x80);
			let es_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, es, 0);
			let ne = self.b.ins().band_imm_s(cr0, CR0_NE as i64);
			let ne_set = self.b.ins().icmp_imm_s(IntCC::NotEqual, ne, 0);
			let mf_hit = self.b.ins().band(es_set, ne_set);
			let no_mf = self.b.ins().icmp_imm_s(IntCC::Equal, mf_hit, 0);
			self.check(no_mf, MF);
			self.simd_checked |= 16;
		}
	}
}

fn is_st(r: Register) -> bool {
	matches!(r, Register::ST0 | Register::ST1 | Register::ST2 | Register::ST3 | Register::ST4 | Register::ST5 | Register::ST6 | Register::ST7)
}

fn st_idx(r: Register) -> usize {
	r as usize - Register::ST0 as usize
}

fn xmm_idx(r: Register) -> usize {
	if r.is_ymm() { r as usize - Register::YMM0 as usize } else { r as usize - Register::XMM0 as usize }
}

fn mm_idx(r: Register) -> usize {
	r as usize - Register::MM0 as usize
}

fn canonical(a: u64) -> bool {
	let top = (a as i64) >> 47;
	top == 0 || top == -1
}
