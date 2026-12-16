//! Block planning (decode and support checks) and translation to Cranelift IR.

use std::mem::offset_of;

use cranelift_codegen::ir::condcodes::{FloatCC, IntCC};
use cranelift_codegen::ir::{types, AbiParam, BlockArg, ConstantData, Endianness, Function, InstBuilder, MemFlagsData, SigRef, Signature, Type, Value};
use cranelift_codegen::isa::CallConv;
use cranelift_frontend::{FunctionBuilder, FunctionBuilderContext, Variable};
use iced_x86::{
	Code, ConditionCode, Decoder, DecoderError, DecoderOptions, EncodingKind, Instruction, InstructionInfoFactory, Mnemonic, OpAccess, OpKind,
	Register,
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
const PF_VEC: u8 = 14;
const XM: u8 = 19;

const CR0_PE: u64 = 1 << 0;
const CR0_EM: u64 = 1 << 2;
const CR0_TS: u64 = 1 << 3;
const CR4_TSD: u64 = 1 << 2;
const CR4_OSFXSR: u64 = 1 << 9;
const CR4_OSXMMEXCPT: u64 = 1 << 10;
const CR4_FSGSBASE: u64 = 1 << 16;
const CR4_OSXSAVE: u64 = 1 << 18;

/// EFLAGS bits POPF may change at CPL 3 with IOPL 0.
const POPF_MASK16: u64 = 0x0001 | 0x0004 | 0x0010 | 0x0040 | 0x0080 | 0x0100 | 0x0400 | 0x0800 | 0x4000;
const POPF_MASK32: u64 = POPF_MASK16 | 0x4_0000 | 0x20_0000;

pub(crate) struct Insn {
	pub ins: Instruction,
	pub ip: u64,
	pub next: u64,
	pub asz: u32,
	/// linear page an interpreter's 15-byte fetch window would also translate
	pub probe: Option<u64>,
	/// raise this exception instead of executing (invalid opcode, UD2, fetch fault)
	pub fault: Option<u8>,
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
		TrInput { mode: st.mode, cs_limit: st.seg_limit[CS], cs_base: st.seg_base[CS], ss_big: st.ss_big != 0, flat_segs, unpaged_flat }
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
}

impl Plan {
	pub fn find_bb(&self, ip: u64) -> Option<usize> {
		self.blocks.iter().position(|b| b.start == ip)
	}
}

const MAX_REGION_BLOCKS: usize = 6;
const REGION_BACK_WINDOW: u64 = 128;
const REGION_FWD_WINDOW: u64 = 256;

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

fn vex_128_ok(ins: &Instruction) -> bool {
	ins.encoding() == EncodingKind::VEX
		&& (0..ins.op_count()).all(|i| match ins.op_kind(i) {
			OpKind::Register => !ins.op_register(i).is_ymm() && !ins.op_register(i).is_zmm(),
			OpKind::Memory => ins.memory_size().size() <= 16,
			_ => true,
		})
}

fn vex_3op_xmm_ok(ins: &Instruction) -> bool {
	vex_128_ok(ins)
		&& ins.op_count() == 3
		&& ins.op0_kind() == OpKind::Register
		&& ins.op0_register().is_xmm()
		&& ins.op1_kind() == OpKind::Register
		&& ins.op1_register().is_xmm()
		&& (ins.op2_kind() == OpKind::Memory || (ins.op2_kind() == OpKind::Register && ins.op2_register().is_xmm()))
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
		// MOV r/m,Sreg reads a selector; MOV Sreg,r/m (a segment load) stays interpreted
		Mov if ins.op_count() == 2 && ins.op1_kind() == OpKind::Register && ins.op1_register().is_segment_register() => is_gpr_op(ins, 0),
		// MOV r, CR0/CR4/CR8 and MOV CR8, r (KeGetCurrentIrql / KeRaiseIrql / KeLowerIrql)
		Mov if ins.op_count() == 2
			&& ins.op0_kind() == OpKind::Register
			&& ins.op1_kind() == OpKind::Register
			&& matches!(ins.op1_register(), Register::CR0 | Register::CR4 | Register::CR8)
			&& ins.op0_register().is_gpr() => true,
		Mov if ins.op_count() == 2
			&& ins.op0_kind() == OpKind::Register
			&& ins.op1_kind() == OpKind::Register
			&& ins.op0_register() == Register::CR8
			&& ins.op1_register().is_gpr() => true,
		Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test | Inc | Dec | Neg | Not | Mov | Movzx | Movsx | Movsxd | Lea | Xchg | Imul | Mul
		| Div | Idiv => gpr_ops(ins),
		Bswap => ins.op_register(0).size() >= 4,
		Cbw | Cwde | Cdqe | Cwd | Cdq | Cqo | Clc | Stc | Cmc | Cld | Std | Lahf | Sahf => true,
		Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs
		| Cmovns => true,
		Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns => true,
		Nop | Endbr32 | Endbr64 | Lfence | Mfence | Sfence | Prefetchnta | Prefetcht0 | Prefetcht1 | Prefetcht2 | Reservednop => true,
		// F3 REX.B 90 runs as XCHG r8, rAX on the CPU
		Pause => rex & 1 == 0,
		Rol | Ror | Shl | Sal | Shr | Sar => {
			gpr_ops(ins) && (ins.op1_kind() == OpKind::Immediate8 || (ins.op1_kind() == OpKind::Register && ins.op1_register() == Register::CL))
		}
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => is_near_rel(ins),
		Loop | Loope | Loopne | Jcxz | Jecxz | Jrcxz => true,
		Jmp | Call => {
			is_near_rel(ins)
				|| matches!(ins.code(), Code::Jmp_rm16 | Code::Jmp_rm32 | Code::Jmp_rm64 | Code::Call_rm16 | Code::Call_rm32 | Code::Call_rm64)
		}
		Ret => matches!(ins.code(), Code::Retnw | Code::Retnd | Code::Retnq | Code::Retnw_imm16 | Code::Retnd_imm16 | Code::Retnq_imm16),
		Push if ins.op0_kind() == OpKind::Register && ins.op0_register().is_segment_register() => true,
		Push | Pop => gpr_ops(ins),
		Pushf | Pushfd | Pushfq | Popf | Popfd | Popfq | Leave => true,
		Ud2 => true,
		Bt | Bts | Btr | Btc | Bsf | Bsr | Tzcnt | Lzcnt | Popcnt | Xadd | Cmpxchg | Movbe => gpr_ops(ins),
		Cmpxchg8b | Cmpxchg16b => true,
		Andn | Bextr | Blsi | Blsmsk | Blsr | Bzhi | Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Adcx | Adox | Crc32 => gpr_ops(ins),
		Swapgs | Rdtsc | Rdtscp | Rdfsbase | Rdgsbase | Wrfsbase | Wrgsbase | Ldmxcsr | Stmxcsr | Comiss | Comisd | Ucomiss | Ucomisd => true,
		Movaps | Movapd | Movdqa | Movups | Movupd | Movdqu | Xorps | Xorpd | Orps | Orpd | Andps | Andpd | Andnps | Andnpd => {
			ins.op_count() == 2
				&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_xmm())
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
		}
		Movss => sse_scalar_mov_ok(ins),
		Movsd if !ins.code().is_string_instruction() => sse_scalar_mov_ok(ins),
		Addss | Subss | Mulss | Divss | Sqrtss | Minss | Maxss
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
		| Pmullw | Pmulld
		| Pavgb | Pavgw | Pminub | Pmaxub | Pminsw | Pmaxsw | Pminsd | Pmaxsd
		| Pshufb | Packuswb | Packsswb | Packssdw | Packusdw
		| Pmovzxbw | Pmovzxbd | Pmovzxwd | Pmovsxbw | Pmovsxwd
		| Punpcklbw | Punpcklwd | Punpckldq | Punpcklqdq
		| Punpckhbw | Punpckhwd | Punpckhdq | Punpckhqdq
		| Unpcklps | Unpckhps | Unpcklpd | Unpckhpd
		| Cvtps2pd | Cvtpd2ps | Cvtdq2ps | Cvtdq2pd | Cvttps2dq | Cvttpd2dq
		| Addps | Subps | Mulps | Divps
		| Addpd | Subpd | Mulpd | Divpd => sse_xmm_rm_ok(ins),
		Pshufd | Pshufhw | Pshuflw | Shufps | Shufpd => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pmovmskb | Movmskps | Movmskpd => {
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
		Pinsrw | Pinsrd => {
			ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || (ins.op1_kind() == OpKind::Register && ins.op1_register().is_gpr()))
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Pextrw | Pextrd => {
			ins.op_count() == 3
				&& (ins.op0_kind() == OpKind::Memory || (ins.op0_kind() == OpKind::Register && ins.op0_register().is_gpr()))
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vzeroupper => ins.encoding() == EncodingKind::VEX && ins.op_count() == 0,
		Vmovups | Vmovupd | Vmovaps | Vmovapd | Vmovdqu | Vmovdqa => {
			vex_128_ok(ins)
				&& ins.op_count() == 2
				&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_xmm())
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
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
		| Vpcmpeqb | Vpcmpeqw | Vpcmpeqd
		| Vpaddb | Vpaddw | Vpaddd | Vpaddq
		| Vpsubb | Vpsubw | Vpsubd | Vpsubq
		| Vpunpcklbw | Vpunpcklwd | Vpunpckldq | Vpunpcklqdq
		| Vpunpckhbw | Vpunpckhwd | Vpunpckhdq | Vpunpckhqdq
		| Vaddss | Vsubss | Vmulss | Vdivss
		| Vaddsd | Vsubsd | Vmulsd | Vdivsd
		| Vaddps | Vsubps | Vmulps | Vdivps
		| Vaddpd | Vsubpd | Vmulpd | Vdivpd => vex_3op_xmm_ok(ins),
		Vpshufd => {
			vex_128_ok(ins)
				&& ins.op_count() == 3
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
				&& ins.op2_kind() == OpKind::Immediate8
		}
		Vpmovmskb => {
			vex_128_ok(ins)
				&& ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_gpr()
				&& ins.op1_kind() == OpKind::Register
				&& ins.op1_register().is_xmm()
		}
		Psllw | Pslld | Psllq | Psrlw | Psrld | Psrlq | Psraw | Psrad => {
			ins.op_count() == 2
				&& ins.op0_kind() == OpKind::Register
				&& ins.op0_register().is_xmm()
				&& (ins.op1_kind() == OpKind::Immediate8 || ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm())
		}
		Movq | Movd => {
			ins.op_count() == 2
				&& ((ins.op0_kind() == OpKind::Register
					&& ins.op0_register().is_xmm()
					&& (ins.op1_kind() == OpKind::Memory || ins.op1_register().is_xmm() || ins.op1_register().is_gpr()))
					|| (ins.op1_kind() == OpKind::Register
						&& ins.op1_register().is_xmm()
						&& (ins.op0_kind() == OpKind::Memory || ins.op0_register().is_gpr())))
		}
		Shld | Shrd => gpr_ops(ins) || ins.op2_kind() == OpKind::Register,
		Salc => true,
		Pusha | Pushad | Popa | Popad => true,
		Movsb | Movsw | Movsd | Movsq | Stosb | Stosw | Stosd | Stosq | Lodsb | Lodsw | Lodsd | Lodsq | Cmpsb | Cmpsw | Cmpsd | Cmpsq | Scasb
		| Scasw | Scasd | Scasq => ins.code().is_string_instruction(),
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
	let (_, rex) = address_size(&bytes[..ins.len().min(bytes.len())], mode);
	supported(&ins, rex)
}

fn is_terminator(ins: &Instruction) -> bool {
	use Mnemonic::*;
	matches!(
		ins.mnemonic(),
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg | Jmp | Call | Ret | Loop | Loope | Loopne | Jcxz | Jecxz | Jrcxz
			// POPF can set TF; ending the block keeps the next instruction at a boundary
			| Popf | Popfd | Popfq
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
fn fetch_phys(st: &JitState, page_lin: u64, lin: u64, first: bool, buf: &mut [u8; 15]) -> usize {
	if lin < page_lin || lin >= page_lin + 0x1000 {
		return 0;
	}
	let off = lin - page_lin;
	let n = (15).min(0x1000 - off as usize);
	let read = st.phys_read.unwrap();
	unsafe { read(st.bus_ctx, st.code_page + off, buf.as_mut_ptr(), n as u32) };
	if n == 15 || !first {
		return n;
	}
	let x = st.code_xlate.unwrap();
	let next = unsafe { x(st.bus_ctx, (page_lin + 0x1000) & if st.mode == 64 { u64::MAX } else { 0xFFFF_FFFF }) };
	if next == u64::MAX {
		return n;
	}
	unsafe { read(st.bus_ctx, next, buf[n..].as_mut_ptr(), (15 - n) as u32) };
	15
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
) -> Option<Vec<Insn>> {
	let mode = st.mode;
	let im = ip_mask(mode);
	let lmask = if mode == 64 { u64::MAX } else { 0xFFFF_FFFF };
	let dopts = if opts.amd { DecoderOptions::AMD } else { DecoderOptions::NONE };
	let mut ip = start;
	let mut insns = Vec::new();
	while insns.len() < max_insns.max(1) {
		let mut lin = st.seg_base[CS].wrapping_add(ip);
		if mode != 64 {
			lin &= 0xFFFF_FFFF;
		}
		let mut buf = [0u8; 15];
		let n = if opts.machine { fetch_phys(st, page_lin, lin, allow_fault_first && insns.is_empty(), &mut buf) } else { fetch(st, opts.memory, lin, &mut buf) };
		let mut dec = Decoder::with_ip(mode, &buf[..n], ip, dopts);
		let ins = dec.decode();
		let (asz, rex) = address_size(&buf[..ins.len().min(n)], mode);
		let next = ip.wrapping_add(ins.len() as u64) & im;
		let mut fault = None;
		if ins.is_invalid() {
			fault = Some(if dec.last_error() == DecoderError::NoMoreBytes { PF_VEC } else { UD });
		} else if ins.mnemonic() == Mnemonic::Ud2 {
			fault = Some(UD);
		} else if ins.mnemonic() == Mnemonic::Reservednop
			&& matches!(ins.code(), Code::Reservednop_rm16_r16_0F0D | Code::Reservednop_rm32_r32_0F0D | Code::Reservednop_rm64_r64_0F0D)
			&& ins.op0_kind() == OpKind::Register
		{
			// the 0F 0D prefetch group needs a memory operand
			fault = Some(UD);
		} else if !supported(&ins, rex) || (opts.machine && matches!(ins.mnemonic(), Mnemonic::Popf | Mnemonic::Popfd | Mnemonic::Popfq)) {
			if insns.is_empty() {
				return None;
			}
			break;
		} else if mode != 64 && ins.memory_segment() == Register::CS && ins.op_count() > 0 && writes_memory(&ins) {
			// code segments are never writable
			fault = Some(GP);
		}
		// machine mode keeps every block on one physical page (the write watch and the
		// recorded code bytes are per page): an instruction crossing the end stays interpreted
		if opts.machine && fault.is_none() && (lin & 0xFFF) + ins.len() as u64 > 0x1000 {
			if insns.is_empty() {
				return None;
			}
			break;
		}
		let probe = if opts.machine && (lin & 0xFFF) + 15 > 0x1000 { Some(((lin & !0xFFF) + 0x1000) & lmask) } else { None };
		if fault.is_some() {
			if !insns.is_empty() {
				break;
			}
			if !allow_fault_first {
				return None;
			}
			insns.push(Insn { ins, ip, next, asz, probe: None, fault });
			break;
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
		let term = is_terminator(&ins);
		insns.push(Insn { ins, ip, next, asz, probe, fault: None });
		if term {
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
	use Mnemonic::*;
	match last.ins.mnemonic() {
		Jmp if is_near_rel(&last.ins) => [Some(last.ins.near_branch_target()), None],
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg | Loop | Loope | Loopne | Jcxz | Jecxz | Jrcxz => {
			[Some(last.ins.near_branch_target()), Some(last.next)]
		}
		Call | Ret | Jmp | Popf | Popfd | Popfq => [None, None],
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
	let max_total = opts.max_insns.max(1);
	let mut info = InstructionInfoFactory::new();
	let (mut touched, mut written) = (0u16, 0u16);
	let bb0_insns = decode_bb(st, opts, start, page_lin, max_total, &mut info, &mut touched, &mut written, true)?;
	let mut total_insns = bb0_insns.len();
	let mut blocks = vec![BasicBlock { start, insns: bb0_insns, live_after: Vec::new(), live_in: F_ALL, preds: 0 }];
	if opts.loops && blocks[0].insns.last().unwrap().fault.is_none() {
		let win_lo = start.saturating_sub(REGION_BACK_WINDOW);
		let win_hi = start.saturating_add(REGION_FWD_WINDOW);
		let mut bi = 0usize;
		while bi < blocks.len() {
			let targets = bb_static_targets(&blocks[bi]);
			for t in targets.into_iter().flatten() {
				let valid = if mode == 64 { canonical(t) } else { t <= cs_limit };
				if !valid {
					continue;
				}
				if blocks.iter().any(|b| b.start == t) {
					continue;
				}
				if blocks.len() >= MAX_REGION_BLOCKS || total_insns >= max_total {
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
				if let Some(insns) = decode_bb(st, opts, t, page_lin, rem, &mut info, &mut touched, &mut written, false) {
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
	for bb in &mut blocks {
		let mut live = F_ALL;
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
	Some(Plan { blocks, start, has_loop, needs_lazy_vars, touched, written })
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
				&& (ins.op0_register() == Register::CR8
					|| matches!(ins.op1_register(), Register::CR0 | Register::CR4 | Register::CR8))
		}
		Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test | Inc | Dec | Neg | Not | Movzx | Movsx | Movsxd | Xchg | Bswap | Cbw
		| Cwde | Cdqe | Cwd | Cdq | Cqo | Clc | Stc | Cmc | Cld | Std | Lahf | Sahf | Cmova | Cmovae | Cmovb | Cmovbe | Cmove
		| Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs | Cmovns | Seta | Setae | Setb | Setbe
		| Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns | Nop | Endbr32 | Endbr64 | Lfence
		| Mfence | Sfence | Prefetchnta | Prefetcht0 | Prefetcht1 | Prefetcht2 | Reservednop | Pause | Rol | Ror | Shl | Sal | Shr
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
		Bt | Bts | Btr | Btc => (0, F_CF),
		Bsf | Bsr => (0, F_ZF),
		Tzcnt | Lzcnt => (0, F_CF | F_ZF),
		Adcx => (F_CF, F_CF),
		Adox => (F_OF, F_OF),
		Salc => (F_CF, 0),
		Sahf => (0, F_CF | F_PF | F_AF | F_ZF | F_SF),
		Lahf | Pushf | Pushfd | Pushfq => (F_ALL, 0),
		Popf | Popfd | Popfq => (0, F_ALL),
		Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp | Cmovs
		| Cmovns | Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets
		| Setns | Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => {
			(cc_flags(ins.condition_code()), 0)
		}
		Loope | Loopne => (F_ZF, 0),
		Loop | Jcxz | Jecxz | Jrcxz | Jmp | Call | Ret | Mov | Movzx | Movsx | Movsxd | Lea | Xchg | Bswap | Not | Cbw | Cwde | Cdqe
		| Cwd | Cdq | Cqo | Cld | Std | Nop | Endbr32 | Endbr64 | Lfence | Mfence | Sfence | Prefetchnta | Prefetcht0 | Prefetcht1
		| Prefetcht2 | Reservednop | Pause | Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Crc32 | Movbe | Push | Pop | Pusha
		| Pushad | Popa | Popad | Leave => (0, 0),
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
	helper_sig: SigRef,
	div_sig: SigRef,
	crc32_sig: SigRef,
	pdep_sig: SigRef,
	comi_sig: SigRef,
	rep_sig: SigRef,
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
	probe_sig: SigRef,
	// per block / instruction
	cur_bb: usize,
	idx: usize,
	ins: Instruction,
	ip: u64,
	next: u64,
	asz: u32,
	ea: Option<Value>,
	slots: &'a mut Vec<Option<u64>>,
	cl_blocks: Vec<cranelift_codegen::ir::Block>,
	bb_entry_flags: Vec<Option<Flags>>,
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
const OFF_CR4: i32 = offset_of!(JitState, cr4) as i32;
const OFF_CR8: i32 = offset_of!(JitState, cr8) as i32;
const OFF_XCR0: i32 = offset_of!(JitState, xcr0) as i32;
const OFF_MXCSR: i32 = offset_of!(JitState, mxcsr) as i32;
const OFF_MXCSR_MASK: i32 = offset_of!(JitState, mxcsr_mask) as i32;
const OFF_XMM_PTR: i32 = offset_of!(JitState, xmm_ptr) as i32;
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
const OFF_CODE_WATCH: i32 = offset_of!(JitState, code_watch) as i32;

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
	let mut tail = Signature::new(CallConv::Tail);
	tail.params.push(AbiParam::new(types::I64));
	tail.returns.push(AbiParam::new(types::I32));
	let tail_sig = b.import_signature(tail);
	let mut bus = Signature::new(CallConv::SystemV);
	for t in [types::I64, types::I64, types::I64, types::I32] {
		bus.params.push(AbiParam::new(t));
	}
	bus.returns.push(AbiParam::new(types::I32));
	let bus_sig = b.import_signature(bus);
	let mut helper = Signature::new(CallConv::SystemV);
	helper.params.push(AbiParam::new(types::I64));
	let helper_sig = b.import_signature(helper);
	let mut div = Signature::new(CallConv::SystemV);
	div.params.push(AbiParam::new(types::I64));
	div.params.push(AbiParam::new(types::I32));
	div.returns.push(AbiParam::new(types::I32));
	let div_sig = b.import_signature(div);
	let mut crc32 = Signature::new(CallConv::SystemV);
	crc32.params.push(AbiParam::new(types::I32));
	crc32.params.push(AbiParam::new(types::I64));
	crc32.params.push(AbiParam::new(types::I32));
	crc32.returns.push(AbiParam::new(types::I32));
	let crc32_sig = b.import_signature(crc32);
	let mut pdep = Signature::new(CallConv::SystemV);
	pdep.params.push(AbiParam::new(types::I64));
	pdep.params.push(AbiParam::new(types::I64));
	pdep.params.push(AbiParam::new(types::I32));
	pdep.returns.push(AbiParam::new(types::I64));
	let pdep_sig = b.import_signature(pdep);
	let mut comi = Signature::new(CallConv::SystemV);
	comi.params.push(AbiParam::new(types::I64));
	comi.params.push(AbiParam::new(types::I64));
	comi.params.push(AbiParam::new(types::I64));
	comi.params.push(AbiParam::new(types::I32));
	comi.returns.push(AbiParam::new(types::I64));
	let comi_sig = b.import_signature(comi);
	let mut rep_s = Signature::new(CallConv::SystemV);
	rep_s.params.push(AbiParam::new(types::I64));
	rep_s.params.push(AbiParam::new(types::I64));
	rep_s.params.push(AbiParam::new(types::I64));
	rep_s.params.push(AbiParam::new(types::I64));
	rep_s.params.push(AbiParam::new(types::I32));
	rep_s.returns.push(AbiParam::new(types::I64));
	let rep_sig = b.import_signature(rep_s);
	let mut probe = Signature::new(CallConv::SystemV);
	probe.params.push(AbiParam::new(types::I64));
	probe.params.push(AbiParam::new(types::I64));
	let probe_sig = b.import_signature(probe);

	let entry = b.create_block();
	b.append_block_params_for_function_params(entry);
	b.switch_to_block(entry);
	let stv = b.block_params(entry)[0];
	let regs: [Variable; 16] = std::array::from_fn(|_| b.declare_var(types::I64));
	let rflags = b.declare_var(types::I64);
	let lazy: [Variable; 6] = std::array::from_fn(|_| b.declare_var(types::I64));
	let budget = b.declare_var(types::I64);
	for (i, r) in regs.iter().enumerate() {
		let v = if plan.touched & (1 << i) != 0 { b.ins().load(types::I64, mf(), stv, off_gpr(i)) } else { b.ins().iconst(types::I64, 0) };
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
	let v = b.ins().load(types::I64, mf(), stv, OFF_BUDGET);
	b.def_var(budget, v);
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
			Some(b.ins().load(types::I64, mf().with_readonly(true), stv, OFF_TLB_R)),
			Some(b.ins().load(types::I64, mf().with_readonly(true), stv, OFF_TLB_W)),
		)
	} else {
		(None, None)
	};
	let code_watch = if opts.memory == MemoryModel::Callback && st.unpaged_flat && opts.machine {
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
		helper_sig,
		div_sig,
		crc32_sig,
		pdep_sig,
		comi_sig,
		rep_sig,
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
		rflags_dirty: plan.has_loop || plan.blocks.len() > 1,
		probe_sig,
		cur_bb: 0,
		idx: 0,
		ins: Instruction::default(),
		ip: 0,
		next: 0,
		asz: 32,
		ea: None,
		slots,
		cl_blocks,
		bb_entry_flags,
		exits: Vec::new(),
	};
	for bi in 0..plan.blocks.len() {
		t.cur_bb = bi;
		t.exits.clear();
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
			if let Some(v) = insn.fault {
				t.fault_now(v);
				ended = true;
				break;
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

	fn gget(&mut self, i: usize, bits: u32) -> Value {
		let v = self.b.use_var(self.regs[i]);
		if bits >= 64 { v } else { self.b.ins().band_imm_s(v, mask(bits) as i64) }
	}

	fn gset(&mut self, i: usize, bits: u32, v: Value) {
		let nv = match bits {
			8 | 16 => {
				let old = self.b.use_var(self.regs[i]);
				let hi = self.b.ins().band_imm_s(old, !mask(bits) as i64);
				let lo = self.b.ins().band_imm_s(v, mask(bits) as i64);
				self.b.ins().bor(hi, lo)
			}
			32 => self.b.ins().band_imm_s(v, 0xFFFF_FFFF),
			_ => v,
		};
		self.b.def_var(self.regs[i], nv);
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
			return;
		}
		self.gset(i, r.size() as u32 * 8, v);
	}

	// ---- exits ----

	/// Stores the guest state (as of the current point) with `rip`.
	fn store_state(&mut self, rip: Value) {
		for i in 0..16 {
			if self.plan.written & (1 << i) != 0 {
				let v = self.b.use_var(self.regs[i]);
				self.b.ins().store(mf(), v, self.st, off_gpr(i));
			}
		}
		self.b.ins().store(mf(), rip, self.st, OFF_RIP);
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
		let bv = self.b.use_var(self.budget);
		self.b.ins().store(mf(), bv, self.st, OFF_BUDGET);
	}

	fn store_lazy_vars(&mut self) {
		let lop = self.b.use_var(self.lazy[0]);
		let lop = self.b.ins().ireduce(types::I32, lop);
		self.b.ins().store(mf(), lop, self.st, OFF_LOP);
		let lw = self.b.use_var(self.lazy[1]);
		let lw = self.b.ins().ireduce(types::I32, lw);
		self.b.ins().store(mf(), lw, self.st, OFF_LW);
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

	/// Probes the direct-mapped `jmp_cache` in machine mode for cross-page and indirect exits.
	fn emit_jmp_cache_exit(&mut self, target: Value, static_target: Option<u64>) {
		let zero = self.b.ins().iconst(types::I32, 0);
		let off = if let Some(t) = static_target {
			let idx = (t ^ (t >> JMP_CACHE_BITS)) & JMP_CACHE_MASK;
			self.c(idx << 5)
		} else {
			let shifted = self.b.ins().ushr_imm_s(target, JMP_CACHE_BITS as i64);
			let h = self.b.ins().bxor(target, shifted);
			let idx = self.b.ins().band_imm_s(h, JMP_CACHE_MASK as i64);
			self.b.ins().ishl_imm_s(idx, 5) // sizeof(JmpEntry) == 32
		};
		let base = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_JMP_CACHE);
		let ent = self.b.ins().iadd(base, off);
		let erip = self.b.ins().load(types::I64, mf(), ent, OFF_JMP_RIP);
		let egen = self.b.ins().load(types::I64, mf(), ent, OFF_JMP_ENTRY_GEN);
		let sgen = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_JMP_GEN);
		let elen = self.b.ins().load(types::I64, mf(), ent, OFF_JMP_LEN);
		let bv = self.b.use_var(self.budget);
		let rip_ok = self.b.ins().icmp(IntCC::Equal, erip, target);
		let gen_ok = self.b.ins().icmp(IntCC::Equal, egen, sgen);
		let bud_ok = self.b.ins().icmp(IntCC::SignedGreaterThanOrEqual, bv, elen);
		let go = self.b.ins().band(rip_ok, gen_ok);
		let go = self.b.ins().band(go, bud_ok);
		let chain = self.b.create_block();
		let miss = self.b.create_block();
		self.b.set_cold_block(miss);
		self.b.ins().brif(go, chain, &[], miss, &[]);
		self.b.switch_to_block(chain);
		let ef = self.b.ins().load(types::I64, mf(), ent, OFF_JMP_F);
		self.b.ins().return_call_indirect(self.tail_sig, ef, &[self.st]);
		self.b.switch_to_block(miss);
		self.b.ins().return_(&[zero]);
	}

	/// Ends the block with the guest at `target`; a static target is linked through a slot.
	fn exit_to(&mut self, target: Value, static_target: Option<u64>) {
		self.store_state(target);
		let zero = self.b.ins().iconst(types::I32, 0);
		if !self.opts.link {
			self.b.ins().return_(&[zero]);
			return;
		}
		let same_page = static_target.is_some_and(|t| self.lin_page(t) == self.lin_page(self.plan.start));
		let linkable = match static_target {
			// machine mode links only inside the page: its blocks all share one translation
			Some(_) => !self.opts.machine || same_page,
			// and has no per-site inline cache, which would outlive a page table change
			None => !self.opts.machine,
		};
		if !linkable {
			if self.opts.machine {
				self.emit_jmp_cache_exit(target, static_target);
			} else {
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
			self.b.ins().return_call_indirect(self.tail_sig, f, &[self.st]);
			self.b.switch_to_block(miss);
			self.b.ins().store(MemFlagsData::trusted(), sa, self.st, OFF_IC_SLOT);
			self.b.ins().return_(&[zero]);
			return;
		}
		let chain = self.b.create_block();
		let ret = self.b.create_block();
		self.b.set_cold_block(ret);
		self.b.ins().brif(go, chain, &[], ret, &[]);
		self.b.switch_to_block(chain);
		self.b.ins().return_call_indirect(self.tail_sig, f, &[self.st]);
		self.b.switch_to_block(ret);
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
		self.b.ins().call_indirect(self.probe_sig, f, &[ctx, l]);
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
		let top = self.b.ins().uload32(mf(), self.st, OFF_RAS_TOP);
		let next_top = self.b.ins().iadd_imm_s(top, 1);
		let next_top = self.b.ins().band_imm_s(next_top, 15);
		let next_top32 = self.b.ins().ireduce(types::I32, next_top);
		self.b.ins().store(mf(), next_top32, self.st, OFF_RAS_TOP);
		let off = self.b.ins().ishl_imm_s(next_top, 4); // sizeof(RasEntry) == 16
		let ras_base = self.b.ins().iadd_imm_s(self.st, OFF_RAS as i64);
		let ent_ptr = self.b.ins().iadd(ras_base, off);
		self.b.ins().store(mf(), ret, ent_ptr, OFF_RAS_ENTRY_RIP);
		self.b.ins().store(mf(), ret_sa, ent_ptr, OFF_RAS_ENTRY_SLOT);
	}

	/// Ends a RET block: checks the return address stack first (works in both flat and machine
	/// modes, including cross-page returns), falling back to the inline cache or dispatcher.
	fn exit_ret(&mut self, target: Value) {
		if !self.opts.link {
			self.exit_to(target, None);
			return;
		}
		self.store_state(target);
		let zero = self.b.ins().iconst(types::I32, 0);
		let top = self.b.ins().uload32(mf(), self.st, OFF_RAS_TOP);
		let off = self.b.ins().ishl_imm_s(top, 4); // sizeof(RasEntry) == 16
		let ras_base = self.b.ins().iadd_imm_s(self.st, OFF_RAS as i64);
		let ent_ptr = self.b.ins().iadd(ras_base, off);
		let pred_slot = self.b.ins().load(types::I64, mf(), ent_ptr, OFF_RAS_ENTRY_SLOT);
		let pred_rip = self.b.ins().load(types::I64, mf(), ent_ptr, OFF_RAS_ENTRY_RIP);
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
		self.b.ins().store(mf(), z64, ent_ptr, OFF_RAS_ENTRY_SLOT);
		let prev_top = self.b.ins().iadd_imm_s(top, -1);
		let prev_top = self.b.ins().band_imm_s(prev_top, 15);
		let prev_top32 = self.b.ins().ireduce(types::I32, prev_top);
		self.b.ins().store(mf(), prev_top32, self.st, OFF_RAS_TOP);
		let f = self.b.ins().load(types::I64, MemFlagsData::trusted(), pred_slot, 0);
		let bv = self.b.use_var(self.budget);
		let need = self.b.ins().load(types::I64, MemFlagsData::trusted(), pred_slot, OFF_SLOT_LEN);
		let go = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, bv, need);
		let chain = self.b.create_block();
		let ret_disp = self.b.create_block();
		self.b.set_cold_block(ret_disp);
		self.b.ins().brif(go, chain, &[], ret_disp, &[]);
		self.b.switch_to_block(chain);
		self.b.ins().return_call_indirect(self.tail_sig, f, &[self.st]);
		self.b.switch_to_block(ret_disp);
		self.b.ins().return_(&[zero]);

		self.b.switch_to_block(ras_miss);
		if self.opts.machine {
			self.emit_jmp_cache_exit(target, None);
			return;
		}
		// Flat/non-machine fallback: inline cache on miss.
		let sa = self.sym(RELOC_SLOT, self.slots.len() as u32);
		self.slots.push(None);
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
		self.b.ins().return_call_indirect(self.tail_sig, ic_f, &[self.st]);
		self.b.switch_to_block(ic_miss);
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
						let m = mask(base.size() as u32 * 8);
						self.b.ins().band_imm_s(v, m as i64)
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
		let a = if self.asz < 64 { self.b.ins().band_imm_s(a, mask(self.asz) as i64) } else { a };
		self.ea = Some(a);
		a
	}

	/// Linear address of `size` bytes at `off` in `seg`, with limit or canonical checks.
	fn linear(&mut self, seg: usize, off: Value, size: u64) -> Value {
		let vector = if seg == SS { SSF } else { GP };
		if self.is64() {
			let a = if seg == FS || seg == GS {
				let base = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(seg));
				self.b.ins().iadd(base, off)
			} else {
				off
			};
			let ok = if size <= 1 {
				self.canonical_ok(a)
			} else {
				let ok1 = self.canonical_ok(a);
				let end = self.b.ins().iadd_imm_s(a, size as i64 - 1);
				let ok2 = self.canonical_ok(end);
				self.b.ins().band(ok1, ok2)
			};
			self.check(ok, vector);
			return a;
		}
		if self.flat_segs && matches!(seg, ES | SS | DS) {
			if size > 1 {
				let ok = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, off, (0xFFFF_FFFFu64 - (size - 1)) as i64);
				self.check(ok, vector);
			}
			return off;
		}
		let min = self.b.ins().load(types::I64, mf(), self.st, off_seg_min(seg));
		let limit = self.b.ins().uload32(mf(), self.st, off_seg_limit(seg));
		let end = self.b.ins().iadd_imm_s(off, size as i64 - 1);
		let ok_lo = self.b.ins().icmp(IntCC::UnsignedGreaterThanOrEqual, off, min);
		let ok_hi = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, end, limit);
		let ok = self.b.ins().band(ok_lo, ok_hi);
		self.check(ok, vector);
		let base = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(seg));
		let a = self.b.ins().iadd(base, off);
		self.b.ins().band_imm_s(a, 0xFFFF_FFFF)
	}

	/// Checks whether `[lin, lin + size)` lies in plain unpaged RAM (`< 0xA0000` or `0x10_0000..mem_size`).
	fn unpaged_ram_ok(&mut self, lin: Value, size: usize) -> Value {
		let end = self.b.ins().iadd_imm_s(lin, size as i64);
		let in_low = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, end, 0xA0000);
		let ge_hi = self.b.ins().icmp_imm_s(IntCC::UnsignedGreaterThanOrEqual, lin, 0x10_0000);
		let msize = self.mem_size.unwrap();
		let le_ram = self.b.ins().icmp(IntCC::UnsignedLessThanOrEqual, end, msize);
		let in_high = self.b.ins().band(ge_hi, le_ram);
		let in_ram = self.b.ins().bor(in_low, in_high);
		if !self.is64() {
			return in_ram;
		}
		let no_wrap = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThanOrEqual, lin, (u64::MAX - size as u64) as i64);
		self.b.ins().band(no_wrap, in_ram)
	}

	/// Branches to `fast` if an unpaged write at `[lin, lin + size)` is in plain RAM and (in machine mode)
	/// does not touch a watched code page or cross a page boundary; otherwise branches to `slow`.
	fn branch_unpaged_write(&mut self, lin: Value, size: usize, fast: cranelift_codegen::ir::Block, slow: cranelift_codegen::ir::Block) {
		let ok = self.unpaged_ram_ok(lin, size);
		if !self.opts.machine {
			self.b.ins().brif(ok, fast, &[], slow, &[]);
			return;
		}
		let check_watch = self.b.create_block();
		self.b.ins().brif(ok, check_watch, &[], slow, &[]);
		self.b.switch_to_block(check_watch);
		let pg = self.b.ins().ushr_imm_s(lin, 12);
		let byte_idx = self.b.ins().ushr_imm_s(pg, 3);
		let cw = self.code_watch.unwrap();
		let ptr = self.b.ins().iadd(cw, byte_idx);
		let byte = self.b.ins().uload8(types::I64, mf(), ptr, 0);
		let bit = self.b.ins().band_imm_s(pg, 7);
		let shifted = self.b.ins().ushr(byte, bit);
		let masked = self.b.ins().band_imm_s(shifted, 1);
		let mut unwatched = self.b.ins().icmp_imm_s(IntCC::Equal, masked, 0);
		if size > 1 {
			let last = self.b.ins().iadd_imm_s(lin, (size - 1) as i64);
			let end_pg = self.b.ins().ushr_imm_s(last, 12);
			let same_pg = self.b.ins().icmp(IntCC::Equal, pg, end_pg);
			unwatched = self.b.ins().band(unwatched, same_pg);
		}
		self.b.ins().brif(unwatched, fast, &[], slow, &[]);
	}

	/// Inline software TLB probe for `MemoryModel::Callback`: returns `(ent, hit)` where `hit`
	/// is true iff the access stays within one 4 KiB page and matches the cached RAM page tag.
	fn tlb_probe(&mut self, lin: Value, size: usize, is_write: bool) -> (Value, Value) {
		let tlb = if is_write { self.tlb_w.unwrap() } else { self.tlb_r.unwrap() };
		let shifted = self.b.ins().ushr_imm_s(lin, 8);
		let off = self.b.ins().band_imm_s(shifted, (TLB_MASK << 4) as i64); // sizeof(TlbEntry) == 16
		let ent = self.b.ins().iadd(tlb, off);
		let tag = self.b.ins().load(types::I64, mf(), ent, 0);
		let end = if size <= 1 { lin } else { self.b.ins().iadd_imm_s(lin, (size - 1) as i64) };
		let end_page = self.b.ins().band_imm_s(end, !0xFFFi64);
		let hit = self.b.ins().icmp(IntCC::Equal, tag, end_page);
		(ent, hit)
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
				let ok = self.unpaged_ram_ok(lin, size);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.b.ins().brif(ok, fast, &[], slow, &[]);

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
				let (ent, hit) = self.tlb_probe(lin, size, false);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let addend = self.b.ins().load(types::I64, mf(), ent, 8);
				let hp = self.b.ins().iadd(lin, addend);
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
		}
	}

	/// Reads 16 bytes at linear address `lin` as (lo, hi).
	fn mem_read_16(&mut self, lin: Value) -> (Value, Value) {
		match self.opts.memory {
			MemoryModel::Flat => {
				let p = self.flat_ptr(lin, 16);
				let lo = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), p, 0);
				let hi = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), p, 8);
				(lo, hi)
			}
			MemoryModel::Callback if self.unpaged_flat => {
				let ok = self.unpaged_ram_ok(lin, 16);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.b.append_block_param(done, types::I64);
				self.b.ins().brif(ok, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let base = self.mem_base.unwrap();
				let hp = self.b.ins().iadd(base, lin);
				let flo = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, 0);
				let fhi = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, 8);
				self.b.ins().jump(done, &[BlockArg::Value(flo), BlockArg::Value(fhi)]);

				self.b.switch_to_block(slow);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, 16);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let slo = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
				let shi = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH + 8);
				self.b.ins().jump(done, &[BlockArg::Value(slo), BlockArg::Value(shi)]);

				self.b.switch_to_block(done);
				let ps = self.b.block_params(done);
				(ps[0], ps[1])
			}
			MemoryModel::Callback => {
				let (ent, hit) = self.tlb_probe(lin, 16, false);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.append_block_param(done, types::I64);
				self.b.append_block_param(done, types::I64);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let addend = self.b.ins().load(types::I64, mf(), ent, 8);
				let hp = self.b.ins().iadd(lin, addend);
				let flo = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, 0);
				let fhi = self.b.ins().load(types::I64, MemFlagsData::new().with_notrap(), hp, 8);
				self.b.ins().jump(done, &[BlockArg::Value(flo), BlockArg::Value(fhi)]);

				self.b.switch_to_block(slow);
				let f = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_READ);
				let ctx = self.b.ins().load(types::I64, mf(), self.st, OFF_BUS_CTX);
				let buf = self.b.ins().iadd_imm_s(self.st, OFF_SCRATCH as i64);
				let len = self.b.ins().iconst(types::I32, 16);
				let call = self.b.ins().call_indirect(self.bus_sig, f, &[ctx, lin, buf, len]);
				let r = self.b.inst_results(call)[0];
				let ok = self.b.ins().icmp_imm_s(IntCC::Equal, r, 0);
				self.check(ok, PF_VEC);
				let slo = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH);
				let shi = self.b.ins().load(types::I64, mf(), self.st, OFF_SCRATCH + 8);
				self.b.ins().jump(done, &[BlockArg::Value(slo), BlockArg::Value(shi)]);

				self.b.switch_to_block(done);
				let ps = self.b.block_params(done);
				(ps[0], ps[1])
			}
		}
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
				let (ent, hit) = self.tlb_probe(lin, total, true);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let addend = self.b.ins().load(types::I64, mf(), ent, 8);
				let hp = self.b.ins().iadd(lin, addend);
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
				let (ent, hit) = self.tlb_probe(lin, size, true);
				let fast = self.b.create_block();
				let slow = self.b.create_block();
				let done = self.b.create_block();
				self.b.set_cold_block(slow);
				self.b.ins().brif(hit, fast, &[], slow, &[]);

				self.b.switch_to_block(fast);
				let addend = self.b.ins().load(types::I64, mf(), ent, 8);
				let hp = self.b.ins().iadd(lin, addend);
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
	fn push_val(&mut self, v: Value, size: u64) -> Value {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		let sp = self.b.ins().iadd_imm_s(sp, -(size as i64));
		let sp = if sb < 64 { self.b.ins().band_imm_s(sp, mask(sb) as i64) } else { sp };
		let a = self.linear(SS, sp, size);
		self.mem_write(a, size as usize, v);
		sp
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
		let nsp = if sb < 64 { self.b.ins().band_imm_s(nsp, mask(sb) as i64) } else { nsp };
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
				self.b.ins().call_indirect(self.helper_sig, f, &[self.st]);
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
				if self.asz < 64 { self.b.ins().band_imm_s(a, mask(self.asz) as i64) } else { a }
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
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, r);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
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
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, r);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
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
				let call = self.b.ins().call_indirect(self.rep_sig, f, &[self.st, di, cx, val, cfg]);
				self.b.inst_results(call)[0]
			} else if matches!(m, Movsb | Movsw | Movsd | Movsq) {
				let si = self.gget(RSI, a);
				let di = self.gget(RDI, a);
				let cfg = self.b.ins().iconst(types::I32, (size | ((a as u64) << 8) | ((src_seg as u64) << 16)) as i64);
				let f = self.sym(RELOC_HELPER, HELPER_REP_MOVS);
				let call = self.b.ins().call_indirect(self.rep_sig, f, &[self.st, si, di, cx, cfg]);
				self.b.inst_results(call)[0]
			} else if matches!(m, Scasb | Scasw | Scasd | Scasq) {
				let di = self.gget(RDI, a);
				let val = self.gget(RAX, bits);
				let cfg = self.b.ins().iconst(types::I32, (size | ((a as u64) << 8) | ((f3 as u64) << 16)) as i64);
				let f = self.sym(RELOC_HELPER, HELPER_REP_SCAS);
				let call = self.b.ins().call_indirect(self.rep_sig, f, &[self.st, di, cx, val, cfg]);
				self.b.inst_results(call)[0]
			} else {
				let si = self.gget(RSI, a);
				let di = self.gget(RDI, a);
				let cfg = self.b.ins().iconst(
					types::I32,
					(size | ((a as u64) << 8) | ((src_seg as u64) << 16) | ((f3 as u64) << 24)) as i64,
				);
				let f = self.sym(RELOC_HELPER, HELPER_REP_CMPS);
				let call = self.b.ins().call_indirect(self.rep_sig, f, &[self.st, si, di, cx, cfg]);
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
	}

	/// Exact SUB flags into the rflags variable (string compares).
	fn sub_flags(&mut self, x: Value, y: Value, w: u32) {
		let raw = self.b.ins().isub(x, y);
		let res = if w < 64 { self.b.ins().band_imm_s(raw, mask(w) as i64) } else { raw };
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
				&& (ins.op0_register() == Register::CR8
					|| matches!(ins.op1_register(), Register::CR0 | Register::CR4 | Register::CR8)) =>
			{
				self.mov_cr();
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
			Nop | Endbr32 | Endbr64 | Lfence | Mfence | Sfence | Prefetchnta | Prefetcht0 | Prefetcht1 | Prefetcht2 | Reservednop | Pause => {}
			Rol | Ror | Shl | Sal | Shr | Sar => self.shift(),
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
				let res = if w < 64 { self.b.ins().band_imm_s(raw, mask(w) as i64) } else { raw };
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
				let res = if w < 64 { self.b.ins().band_imm_s(raw, mask(w) as i64) } else { raw };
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
			Rdtsc | Rdtscp => self.rdtsc(m == Rdtscp),
			Rdfsbase | Rdgsbase | Wrfsbase | Wrgsbase => {
				if !self.is64() {
					self.fault_now(UD);
					return true;
				}
				self.fsgsbase(m);
			}
			Ldmxcsr | Stmxcsr => self.mxcsr_op(m == Ldmxcsr),
			Comiss | Comisd | Ucomiss | Ucomisd => self.comi(m),
			Movaps | Movapd | Movdqa | Movups | Movupd | Movdqu => self.simd_mov128(matches!(m, Movaps | Movapd | Movdqa), false),
			Vmovaps | Vmovapd | Vmovdqa | Vmovups | Vmovupd | Vmovdqu => self.simd_mov128(matches!(m, Vmovaps | Vmovapd | Vmovdqa), true),
			Movss => self.sse_mov_scalar(true),
			Movsd if !ins.code().is_string_instruction() => self.sse_mov_scalar(false),
			Vmovss | Vmovsd => self.vex_mov_scalar(m == Vmovss),
			Movq | Movd => self.simd_mov_dq(m == Movq, false),
			Vmovq | Vmovd => self.simd_mov_dq(m == Vmovq, true),
			Movhlps | Movlhps => self.sse_mov_hl(m == Movhlps),
			Movlps | Movhps | Movlpd | Movhpd => self.sse_mov_lh_mem(matches!(m, Movhps | Movhpd)),
			Pxor | Xorps | Xorpd | Por | Orps | Orpd | Pand | Andps | Andpd | Pandn | Andnps | Andnpd => self.sse_bitop(m),
			Vpxor | Vxorps | Vxorpd | Vpor | Vorps | Vorpd | Vpand | Vandps | Vandpd | Vpandn | Vandnps | Vandnpd => self.vex_bitop(m),
			Addss | Subss | Mulss | Divss | Sqrtss | Minss | Maxss
			| Addsd | Subsd | Mulsd | Divsd | Sqrtsd | Minsd | Maxsd => self.sse_scalar_fp(m),
			Vaddss | Vsubss | Vmulss | Vdivss | Vaddsd | Vsubsd | Vmulsd | Vdivsd => self.vex_scalar_fp(m),
			Cvtss2sd | Cvtsd2ss => self.sse_cvt_fp(m == Cvtss2sd),
			Cvtsi2ss | Cvtsi2sd => self.sse_cvtsi2fp(m == Cvtsi2ss),
			Cvttss2si | Cvttsd2si | Cvtss2si | Cvtsd2si => self.sse_cvtfp2si(matches!(m, Cvttss2si | Cvtss2si), matches!(m, Cvttss2si | Cvttsd2si)),
			Cvtps2pd | Cvtpd2ps | Cvtdq2ps | Cvtdq2pd | Cvttps2dq | Cvttpd2dq => self.sse_packed_cvt(m),
			Pcmpeqb | Pcmpeqw | Pcmpeqd
			| Pcmpgtb | Pcmpgtw | Pcmpgtd
			| Paddb | Paddw | Paddd | Paddq
			| Psubb | Psubw | Psubd | Psubq
			| Paddusb | Paddusw | Paddsb | Paddsw
			| Psubusb | Psubusw | Psubsb | Psubsw
			| Pmullw | Pmulld
			| Pavgb | Pavgw | Pminub | Pmaxub | Pminsw | Pmaxsw | Pminsd | Pmaxsd
			| Packuswb | Packsswb | Packssdw | Packusdw
			| Pshufb => self.simd_packed_int(m, false),
			Vpcmpeqb | Vpcmpeqw | Vpcmpeqd
			| Vpaddb | Vpaddw | Vpaddd | Vpaddq
			| Vpsubb | Vpsubw | Vpsubd | Vpsubq => self.simd_packed_int(m, true),
			Pmovzxbw | Pmovzxbd | Pmovzxwd | Pmovsxbw | Pmovsxwd => self.sse_pmovx(m),
			Pmovmskb | Movmskps | Movmskpd => self.simd_movmsk(m, false),
			Vpmovmskb => self.simd_movmsk(m, true),
			Pshufd => self.simd_pshufd(false),
			Vpshufd => self.simd_pshufd(true),
			Pshuflw | Pshufhw => self.sse_pshufw_hl(m == Pshufhw),
			Shufps => self.sse_shufps(),
			Shufpd => self.sse_shufpd(),
			Punpcklbw | Punpcklwd | Punpckldq | Punpcklqdq
			| Punpckhbw | Punpckhwd | Punpckhdq | Punpckhqdq
			| Unpcklps | Unpckhps | Unpcklpd | Unpckhpd => self.simd_punpck(m, false),
			Vpunpcklbw | Vpunpcklwd | Vpunpckldq | Vpunpcklqdq
			| Vpunpckhbw | Vpunpckhwd | Vpunpckhdq | Vpunpckhqdq => self.simd_punpck(m, true),
			Psllw | Pslld | Psllq | Psrlw | Psrld | Psrlq | Psraw | Psrad => self.sse_pshift(m),
			Addps | Subps | Mulps | Divps | Addpd | Subpd | Mulpd | Divpd => self.simd_packed_fp(m, false),
			Vaddps | Vsubps | Vmulps | Vdivps | Vaddpd | Vsubpd | Vmulpd | Vdivpd => self.simd_packed_fp(m, true),
			Pinsrw | Pinsrd => self.sse_pinsr(m == Pinsrw),
			Pextrw | Pextrd => self.sse_pextr(m == Pextrw),
			Vzeroupper => self.vex_zeroupper(),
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
				let nsp = if sb < 64 { self.b.ins().band_imm_s(nsp, mask(sb) as i64) } else { nsp };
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
				// one block write, so a fault writes nothing
				self.b.switch_to_block(one);
				let a = self.linear(SS, nsp, total);
				self.mem_write_block(a, size as usize, &vals);
				self.b.ins().jump(done, &[]);
				// the stack pointer wraps inside the block: element by element
				self.b.switch_to_block(each);
				// every limit check before the first write, so a limit fault writes nothing
				let mut addrs = Vec::new();
				for k in 0..vals.len() {
					let o = self.b.ins().iadd_imm_s(nsp, (k as u64 * size) as i64);
					let o = self.b.ins().band_imm_s(o, mask(sb) as i64);
					addrs.push(self.linear(SS, o, size));
				}
				for (a, v) in addrs.into_iter().zip(vals.iter()) {
					self.mem_write(a, size as usize, *v);
				}
				self.b.ins().jump(done, &[]);
				self.b.switch_to_block(done);
				self.gset(RSP, sb, nsp);
			}
			Popa | Popad => {
				let (bits, size) = if m == Popa { (16u32, 2u64) } else { (32, 4) };
				let sb = self.stack_bits();
				let sp = self.gget(RSP, sb);
				let mut vals = Vec::new();
				for k in 0..8u64 {
					let o = self.b.ins().iadd_imm_s(sp, (k * size) as i64);
					let o = if sb < 64 { self.b.ins().band_imm_s(o, mask(sb) as i64) } else { o };
					let a = self.linear(SS, o, size);
					vals.push(self.mem_read(a, size as usize));
				}
				for (k, i) in (0..8).rev().enumerate() {
					if i != RSP {
						self.gset(i, bits, vals[k]);
					}
				}
				let nsp = self.b.ins().iadd_imm_s(sp, 8 * size as i64);
				let nsp = if sb < 64 { self.b.ins().band_imm_s(nsp, mask(sb) as i64) } else { nsp };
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
				let c = if a < 64 { self.b.ins().band_imm_s(c, mask(a) as i64) } else { c };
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
			Jmp => {
				if is_near_rel(&ins) {
					self.goto_static(ins.near_branch_target());
				} else {
					let t = self.read_op(0);
					self.goto_dynamic(t);
				}
				return true;
			}
			Call => {
				let size = (-ins.stack_pointer_increment()) as u64;
				let ret = self.c(self.next);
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
					self.exit_to(tv, Some(t));
				} else {
					let t = self.read_op(0);
					self.check_target(t);
					let sp = self.push_val(ret, size);
					self.commit_sp(sp);
					self.push_ras(ret, size);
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
					if sb < 64 { self.b.ins().band_imm_s(s, mask(sb) as i64) } else { s }
				} else {
					sp
				};
				self.commit_sp(sp);
				self.exit_ret(t);
				return true;
			}
			Push => {
				let size = (-ins.stack_pointer_increment()) as u64;
				let v = self.read_op(0);
				let sp = self.push_val(v, size);
				self.commit_sp(sp);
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
			Popf | Popfd | Popfq => {
				let size = ins.stack_pointer_increment() as u64;
				let (v, sp) = self.pop_val(size);
				self.materialize();
				let mk = if size == 2 { POPF_MASK16 } else { POPF_MASK32 };
				let rf = self.b.use_var(self.rflags);
				let keep = self.b.ins().band_imm_s(rf, !mk as i64);
				let nv = self.b.ins().band_imm_s(v, mk as i64);
				let rf = self.b.ins().bor(keep, nv);
				self.set_rflags(rf);
				self.commit_sp(sp);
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
				let nsp = if sb < 64 { self.b.ins().band_imm_s(nsp, mask(sb) as i64) } else { nsp };
				self.gset(RSP, sb, nsp);
				self.gset(RBP, size as u32 * 8, v);
			}
			_ => unreachable!("vibe-jit: planned an unsupported instruction {m:?}"),
		}
		false
	}

	/// Conditional branch at the end of the block.
	fn branch2(&mut self, take: Value, target: u64) {
		let tb = self.b.create_block();
		let fb = self.b.create_block();
		if self.opts.loops {
			let t_back = self.plan.find_bb(target).is_some_and(|d| d <= self.cur_bb);
			let f_back = self.plan.find_bb(self.next).is_some_and(|d| d <= self.cur_bb);
			if t_back && !f_back {
				self.b.set_cold_block(fb);
			} else if f_back && !t_back {
				self.b.set_cold_block(tb);
			}
		}
		self.b.ins().brif(take, tb, &[], fb, &[]);
		let saved = self.flags;
		self.b.switch_to_block(tb);
		self.goto_static(target);
		self.flags = saved;
		self.b.switch_to_block(fb);
		let next = self.next;
		if self.opts.loops
			&& let Some(dst) = self.plan.find_bb(next)
		{
			self.internal_edge(dst);
		} else {
			let nv = self.c(next);
			self.exit_to(nv, Some(next));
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
		let b = if w < 64 { self.b.ins().band_imm_s(b, mask(w) as i64) } else { b };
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
		let res = if w < 64 { self.b.ins().band_imm_s(raw, mask(w) as i64) } else { raw };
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
				let res = if w < 64 { self.b.ins().band_imm_s(raw, mask(w) as i64) } else { raw };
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
				let res = if w < 64 { self.b.ins().band_imm_s(raw, mask(w) as i64) } else { raw };
				self.write_op(0, res);
				if live != 0 {
					let z = self.c(0);
					self.flags = Flags::Pending(Pend { op: lazy_op::SUB, w, a: z, b: a, res, aux: z });
				}
			}
			_ => {
				let r = self.b.ins().bnot(a);
				let r = if w < 64 { self.b.ins().band_imm_s(r, mask(w) as i64) } else { r };
				self.write_op(0, r);
			}
		}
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
					let zero = self.b.ins().icmp_imm_s(IntCC::Equal, cnt, 0);
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, r);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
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
					let wr = self.b.create_block();
					let done = self.b.create_block();
					self.b.ins().brif(zero, done, &[], wr, &[]);
					self.b.switch_to_block(wr);
					self.write_op(0, res);
					self.b.ins().jump(done, &[]);
					self.b.switch_to_block(done);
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
				let r = if w < 64 { self.b.ins().band_imm_s(p, mask(w) as i64) } else { p };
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
		let lo = self.b.ins().band_imm_s(p, mask(w) as i64);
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
			let call = self.b.ins().call_indirect(self.div_sig, f, &[self.st, s]);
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
			let lo = self.b.ins().band_imm_s(mem, 0xFFFF_FFFF);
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
					let lo = self.b.ins().band_imm_s(p, 0xFFFF_FFFF);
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
				let call = self.b.ins().call_indirect(self.pdep_sig, f, &[s, msk, is_pext]);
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
		let call = self.b.ins().call_indirect(self.crc32_sig, f, &[crc32, src, nv]);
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
		let lo = self.b.ins().band_imm_s(t, 0xFFFF_FFFF);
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
				let v = self.b.ins().load(types::I64, mf(), self.st, off_seg_base(seg));
				self.write_op(0, v);
			}
			_ => {
				let v = self.read_op(0);
				let can = self.canonical_ok(v);
				self.check(can, GP);
				self.b.ins().store(mf(), v, self.st, off_seg_base(seg));
			}
		}
	}

	fn check_sse_enabled(&mut self) {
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
	}

	fn check_avx_enabled(&mut self) {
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

	fn mxcsr_op(&mut self, load: bool) {
		self.check_sse_enabled();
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

	fn comi(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let single = matches!(m, Comiss | Ucomiss);
		let quiet = matches!(m, Ucomiss | Ucomisd);
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let r0 = self.ins.op_register(0) as usize - Register::XMM0 as usize;
		let a = if single {
			self.b.ins().uload32(mf(), xp, (r0 * 16) as i32)
		} else {
			self.b.ins().load(types::I64, mf(), xp, (r0 * 16) as i32)
		};
		let b = match self.ins.op_kind(1) {
			OpKind::Register => {
				let r1 = self.ins.op_register(1) as usize - Register::XMM0 as usize;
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
		let call = self.b.ins().call_indirect(self.comi_sig, f, &[self.st, a, b, kind]);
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

	fn mov_cr(&mut self) {
		let cpl = self.b.ins().uload32(mf(), self.st, OFF_CPL);
		let ok = self.b.ins().icmp_imm_s(IntCC::Equal, cpl, 0);
		self.check(ok, GP);
		let w = if self.is64() { 64 } else { 32 };
		if self.ins.op0_register() == Register::CR8 {
			let src = reg_loc(self.ins.op_register(1)).0;
			let v = self.gget(src, w);
			let v = self.b.ins().band_imm_s(v, 0xF);
			self.b.ins().store(mf(), v, self.st, OFF_CR8);
		} else {
			let off = match self.ins.op_register(1) {
				Register::CR0 => OFF_CR0,
				Register::CR4 => OFF_CR4,
				_ => OFF_CR8,
			};
			let v = self.b.ins().load(types::I64, mf(), self.st, off);
			let dst = reg_loc(self.ins.op_register(0)).0;
			self.gset(dst, w, v);
		}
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

	fn vex_zeroupper(&mut self) {
		self.check_avx_enabled();
		let mask = if self.is64() { 0xFFFF } else { 0x00FF };
		self.mark_ymm_zero(mask);
	}

	fn simd_mov128(&mut self, aligned: bool, vex: bool) {
		self.check_simd_enabled(vex);
		if self.ins.op0_kind() == OpKind::Memory {
			let r1 = xmm_idx(self.ins.op_register(1));
			let a = self.mem_lin(16, None);
			if aligned {
				if vex {
					self.check_align16(a);
				} else {
					self.check_sse_align(a);
				}
			}
			let (lo, hi) = self.load_xmm(r1);
			self.mem_write_block(a, 8, &[lo, hi]);
		} else {
			let r0 = xmm_idx(self.ins.op_register(0));
			let (lo, hi) = if self.ins.op1_kind() == OpKind::Memory {
				let a = self.mem_lin(16, None);
				if aligned {
					if vex {
						self.check_align16(a);
					} else {
						self.check_sse_align(a);
					}
				}
				self.mem_read_16(a)
			} else {
				let r1 = xmm_idx(self.ins.op_register(1));
				self.load_xmm(r1)
			};
			self.store_xmm(r0, lo, hi);
			if vex {
				self.mark_ymm_zero(1u16 << r0);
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

	fn sse_bitop(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		if matches!(m, Pxor | Xorps | Xorpd)
			&& self.ins.op1_kind() == OpKind::Register
			&& self.ins.op_register(1) == self.ins.op_register(0)
		{
			let z = self.c(0);
			self.store_xmm(r0, z, z);
			return;
		}
		let (slo, shi) = if self.ins.op1_kind() == OpKind::Memory {
			let a = self.mem_lin(16, None);
			self.check_sse_align(a);
			self.mem_read_16(a)
		} else {
			let r1 = xmm_idx(self.ins.op_register(1));
			self.load_xmm(r1)
		};
		let (dlo, dhi) = self.load_xmm(r0);
		let (lo, hi) = match m {
			Pxor | Xorps | Xorpd => (self.b.ins().bxor(dlo, slo), self.b.ins().bxor(dhi, shi)),
			Por | Orps | Orpd => (self.b.ins().bor(dlo, slo), self.b.ins().bor(dhi, shi)),
			Pand | Andps | Andpd => (self.b.ins().band(dlo, slo), self.b.ins().band(dhi, shi)),
			_ => {
				let ndlo = self.b.ins().bnot(dlo);
				let ndhi = self.b.ins().bnot(dhi);
				(self.b.ins().band(ndlo, slo), self.b.ins().band(ndhi, shi))
			}
		};
		self.store_xmm(r0, lo, hi);
	}

	fn vex_bitop(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_avx_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		if matches!(m, Vpxor | Vxorps | Vxorpd)
			&& self.ins.op2_kind() == OpKind::Register
			&& self.ins.op_register(1) == self.ins.op_register(2)
		{
			let z = self.c(0);
			self.store_xmm(r0, z, z);
			self.mark_ymm_zero(1u16 << r0);
			return;
		}
		let (slo, shi) = if self.ins.op2_kind() == OpKind::Memory {
			let a = self.mem_lin(16, None);
			self.mem_read_16(a)
		} else {
			let r2 = xmm_idx(self.ins.op_register(2));
			self.load_xmm(r2)
		};
		let (dlo, dhi) = self.load_xmm(r1);
		let (lo, hi) = match m {
			Vpxor | Vxorps | Vxorpd => (self.b.ins().bxor(dlo, slo), self.b.ins().bxor(dhi, shi)),
			Vpor | Vorps | Vorpd => (self.b.ins().bor(dlo, slo), self.b.ins().bor(dhi, shi)),
			Vpand | Vandps | Vandpd => (self.b.ins().band(dlo, slo), self.b.ins().band(dhi, shi)),
			_ => {
				let ndlo = self.b.ins().bnot(dlo);
				let ndhi = self.b.ins().bnot(dhi);
				(self.b.ins().band(ndlo, slo), self.b.ins().band(ndhi, shi))
			}
		};
		self.store_xmm(r0, lo, hi);
		self.mark_ymm_zero(1u16 << r0);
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

	fn sse_scalar_fp(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let single = matches!(m, Addss | Subss | Mulss | Divss | Sqrtss | Minss | Maxss);
		let r0 = xmm_idx(self.ins.op_register(0));
		let fb = self.read_scalar_fp(1, single);
		let res = if matches!(m, Sqrtss | Sqrtsd) {
			self.b.ins().sqrt(fb)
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
		let single = matches!(m, Vaddss | Vsubss | Vmulss | Vdivss);
		let r0 = xmm_idx(self.ins.op_register(0));
		let r1 = xmm_idx(self.ins.op_register(1));
		let fb = self.read_scalar_fp(2, single);
		let fa = self.read_scalar_fp(1, single);
		let res = match m {
			Vaddss | Vaddsd => self.b.ins().fadd(fa, fb),
			Vsubss | Vsubsd => self.b.ins().fsub(fa, fb),
			Vmulss | Vmulsd => self.b.ins().fmul(fa, fb),
			Vdivss | Vdivsd => self.b.ins().fdiv(fa, fb),
			_ => unreachable!(),
		};
		if r0 != r1 {
			let (lo1, hi1) = self.load_xmm(r1);
			self.store_xmm(r0, lo1, hi1);
		}
		self.write_scalar_fp(r0, res);
		self.mark_ymm_zero(1u16 << r0);
	}

	fn sse_cvt_fp(&mut self, ss2sd: bool) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let fb = self.read_scalar_fp(1, ss2sd);
		let res = if ss2sd {
			self.b.ins().fpromote(types::F64, fb)
		} else {
			self.b.ins().fdemote(types::F32, fb)
		};
		self.write_scalar_fp(r0, res);
	}

	fn sse_cvtsi2fp(&mut self, single: bool) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let bits = self.op_bits(1);
		let v = self.read_op(1);
		let iv = if bits == 32 { self.b.ins().ireduce(types::I32, v) } else { v };
		let dst_ty = if single { types::F32 } else { types::F64 };
		let res = self.b.ins().fcvt_from_sint(dst_ty, iv);
		self.write_scalar_fp(r0, res);
	}

	fn sse_cvtfp2si(&mut self, single: bool, trunc: bool) {
		self.check_sse_enabled();
		let dst_bits = self.op_bits(0);
		let raw_fb = self.read_scalar_fp(1, single);
		let fb = if trunc {
			raw_fb
		} else {
			let mxcsr = self.b.ins().uload32(mf(), self.st, OFF_MXCSR);
			let rc = self.b.ins().ushr_imm_s(mxcsr, 13);
			let rc = self.b.ins().band_imm_s(rc, 3);
			let ty = if single { types::F32 } else { types::F64 };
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
			let r0 = self.b.ins().nearest(raw_fb);
			self.b.ins().jump(b_done, &[BlockArg::Value(r0)]);

			self.b.switch_to_block(b_not_rn);
			let is_rd = self.b.ins().icmp_imm_s(IntCC::Equal, rc, 1);
			self.b.ins().brif(is_rd, b_rd, &[], b_not_rd, &[]);

			self.b.switch_to_block(b_rd);
			let r1 = self.b.ins().floor(raw_fb);
			self.b.ins().jump(b_done, &[BlockArg::Value(r1)]);

			self.b.switch_to_block(b_not_rd);
			let is_ru = self.b.ins().icmp_imm_s(IntCC::Equal, rc, 2);
			self.b.ins().brif(is_ru, b_ru, &[], b_rz, &[]);

			self.b.switch_to_block(b_ru);
			let r2 = self.b.ins().ceil(raw_fb);
			self.b.ins().jump(b_done, &[BlockArg::Value(r2)]);

			self.b.switch_to_block(b_rz);
			self.b.ins().jump(b_done, &[BlockArg::Value(raw_fb)]);

			self.b.switch_to_block(b_done);
			self.b.block_params(b_done)[0]
		};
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

	fn sse_packed_cvt(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let res = match m {
			Cvtps2pd => {
				let src = self.read_src64_vec(1, types::F32X4);
				self.b.ins().fvpromote_low(src)
			}
			Cvtpd2ps => {
				let src = self.read_src128(1, types::F64X2, true);
				self.b.ins().fvdemote(src)
			}
			Cvtdq2ps => {
				let src = self.read_src128(1, types::I32X4, true);
				self.b.ins().fcvt_from_sint(types::F32X4, src)
			}
			Cvtdq2pd => {
				let src = self.read_src64_vec(1, types::I32X4);
				let wide = self.b.ins().swiden_low(src);
				self.b.ins().fcvt_from_sint(types::F64X2, wide)
			}
			Cvttps2dq => {
				let src = self.read_src128(1, types::F32X4, true);
				self.b.ins().x86_cvtt2dq(types::I32X4, src)
			}
			Cvttpd2dq => {
				let src = self.read_src128(1, types::F64X2, true);
				let x = self.b.ins().x86_cvtt2dq(types::I64X2, src);
				let zbytes = [0u8; 16];
				let zconst = self.b.func.dfg.constants.insert(ConstantData::from(&zbytes[..]));
				let zv = self.b.ins().vconst(types::I64X2, zconst);
				self.b.ins().snarrow(x, zv)
			}
			_ => unreachable!(),
		};
		self.store_xmm_vec(r0, res);
	}

	fn sse_pmovx(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let res = match m {
			Pmovzxbw => {
				let v = self.read_src64_vec(1, types::I8X16);
				self.b.ins().uwiden_low(v)
			}
			Pmovsxbw => {
				let v = self.read_src64_vec(1, types::I8X16);
				self.b.ins().swiden_low(v)
			}
			Pmovzxwd => {
				let v = self.read_src64_vec(1, types::I16X8);
				self.b.ins().uwiden_low(v)
			}
			Pmovsxwd => {
				let v = self.read_src64_vec(1, types::I16X8);
				self.b.ins().swiden_low(v)
			}
			Pmovzxbd => {
				let v = self.read_src64_vec(1, types::I8X16);
				let w = self.b.ins().uwiden_low(v);
				self.b.ins().uwiden_low(w)
			}
			_ => unreachable!(),
		};
		self.store_xmm_vec(r0, res);
	}

	fn simd_packed_int(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let ty = match m {
			Pcmpeqb | Vpcmpeqb | Pcmpgtb | Paddb | Vpaddb | Psubb | Vpsubb | Paddusb | Paddsb | Psubusb | Psubsb | Pavgb | Pminub
			| Pmaxub | Pshufb => types::I8X16,
			Pcmpeqw | Vpcmpeqw | Pcmpgtw | Paddw | Vpaddw | Psubw | Vpsubw | Paddusw | Paddsw | Psubusw | Psubsw | Pmullw | Pavgw
			| Pminsw | Pmaxsw | Packuswb | Packsswb => types::I16X8,
			Pcmpeqd | Vpcmpeqd | Pcmpgtd | Paddd | Vpaddd | Psubd | Vpsubd | Pmulld | Pminsd | Pmaxsd | Packssdw | Packusdw => {
				types::I32X4
			}
			Paddq | Vpaddq | Psubq | Vpsubq => types::I64X2,
			_ => unreachable!(),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src128(src2_op, ty, !vex);
		let a = self.load_xmm_vec(xmm_idx(self.ins.op_register(src1_op)), ty);
		let res = match m {
			Pcmpeqb | Vpcmpeqb | Pcmpeqw | Vpcmpeqw | Pcmpeqd | Vpcmpeqd => self.b.ins().icmp(IntCC::Equal, a, b),
			Pcmpgtb | Pcmpgtw | Pcmpgtd => self.b.ins().icmp(IntCC::SignedGreaterThan, a, b),
			Paddb | Vpaddb | Paddw | Vpaddw | Paddd | Vpaddd | Paddq | Vpaddq => self.b.ins().iadd(a, b),
			Psubb | Vpsubb | Psubw | Vpsubw | Psubd | Vpsubd | Psubq | Vpsubq => self.b.ins().isub(a, b),
			Paddusb | Paddusw => self.b.ins().uadd_sat(a, b),
			Paddsb | Paddsw => self.b.ins().sadd_sat(a, b),
			Psubusb | Psubusw => self.b.ins().usub_sat(a, b),
			Psubsb | Psubsw => self.b.ins().ssub_sat(a, b),
			Pmullw | Pmulld => self.b.ins().imul(a, b),
			Pavgb | Pavgw => self.b.ins().avg_round(a, b),
			Pminub => self.b.ins().umin(a, b),
			Pmaxub => self.b.ins().umax(a, b),
			Pminsw | Pminsd => self.b.ins().smin(a, b),
			Pmaxsw | Pmaxsd => self.b.ins().smax(a, b),
			Packsswb => self.b.ins().snarrow(a, b),
			Packssdw => self.b.ins().snarrow(a, b),
			Packuswb => self.b.ins().unarrow(a, b),
			Packusdw => self.b.ins().unarrow(a, b),
			Pshufb => self.b.ins().x86_pshufb(a, b),
			_ => unreachable!(),
		};
		self.store_xmm_vec(r0, res);
		if vex {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn simd_movmsk(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let ty = match m {
			Movmskps => types::I32X4,
			Movmskpd => types::I64X2,
			_ => types::I8X16,
		};
		let r1 = xmm_idx(self.ins.op_register(1));
		let v = self.load_xmm_vec(r1, ty);
		let m32 = self.b.ins().vhigh_bits(types::I32, v);
		let m64 = self.b.ins().uextend(types::I64, m32);
		self.write_op(0, m64);
	}

	fn simd_pshufd(&mut self, vex: bool) {
		self.check_simd_enabled(vex);
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src128(1, types::I8X16, !vex);
		let imm = self.ins.immediate8();
		let mut mask = [0u8; 16];
		for i in 0..4 {
			let lane = ((imm >> (2 * i)) & 3) * 4;
			for k in 0..4 {
				mask[i * 4 + k] = lane + k as u8;
			}
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let res = self.b.ins().shuffle(b, b, imm_id);
		self.store_xmm_vec(r0, res);
		if vex {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn sse_pshufw_hl(&mut self, high: bool) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src128(1, types::I8X16, true);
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
		let res = self.b.ins().shuffle(b, b, imm_id);
		self.store_xmm_vec(r0, res);
	}

	fn sse_shufps(&mut self) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src128(1, types::I8X16, true);
		let a = self.load_xmm_vec(r0, types::I8X16);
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
		let res = self.b.ins().shuffle(a, b, imm_id);
		self.store_xmm_vec(r0, res);
	}

	fn sse_shufpd(&mut self) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let b = self.read_src128(1, types::I8X16, true);
		let a = self.load_xmm_vec(r0, types::I8X16);
		let imm = self.ins.immediate8();
		let mut mask = [0u8; 16];
		let l0 = (imm & 1) * 8;
		let l1 = 16 + ((imm >> 1) & 1) * 8;
		for k in 0..8 {
			mask[k] = l0 + k as u8;
			mask[8 + k] = l1 + k as u8;
		}
		let imm_id = self.b.func.dfg.immediates.push(ConstantData::from(&mask[..]));
		let res = self.b.ins().shuffle(a, b, imm_id);
		self.store_xmm_vec(r0, res);
	}

	fn simd_punpck(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let (w, high) = match m {
			Punpcklbw | Vpunpcklbw => (1usize, false),
			Punpcklwd | Vpunpcklwd => (2, false),
			Punpckldq | Vpunpckldq | Unpcklps => (4, false),
			Punpcklqdq | Vpunpcklqdq | Unpcklpd => (8, false),
			Punpckhbw | Vpunpckhbw => (1, true),
			Punpckhwd | Vpunpckhwd => (2, true),
			Punpckhdq | Vpunpckhdq | Unpckhps => (4, true),
			Punpckhqdq | Vpunpckhqdq | Unpckhpd => (8, true),
			_ => unreachable!(),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src128(src2_op, types::I8X16, !vex);
		let a = self.load_xmm_vec(xmm_idx(self.ins.op_register(src1_op)), types::I8X16);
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
		let res = self.b.ins().shuffle(a, b, imm_id);
		self.store_xmm_vec(r0, res);
		if vex {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn sse_pshift(&mut self, m: Mnemonic) {
		use Mnemonic::*;
		self.check_sse_enabled();
		let (ty, bits, kind) = match m {
			Psllw => (types::I16X8, 16u64, 0u8),
			Pslld => (types::I32X4, 32, 0),
			Psllq => (types::I64X2, 64, 0),
			Psrlw => (types::I16X8, 16, 1),
			Psrld => (types::I32X4, 32, 1),
			Psrlq => (types::I64X2, 64, 1),
			Psraw => (types::I16X8, 16, 2),
			Psrad => (types::I32X4, 32, 2),
			_ => unreachable!(),
		};
		let r0 = xmm_idx(self.ins.op_register(0));
		if self.ins.op1_kind() == OpKind::Immediate8 {
			let c = self.ins.immediate8() as u64;
			if c >= bits && kind != 2 {
				let z = self.c(0);
				self.store_xmm(r0, z, z);
				return;
			}
			let amt = if c >= bits { bits - 1 } else { c };
			let a = self.load_xmm_vec(r0, ty);
			let amt_v = self.b.ins().iconst(types::I32, amt as i64);
			let res = match kind {
				0 => self.b.ins().ishl(a, amt_v),
				1 => self.b.ins().ushr(a, amt_v),
				_ => self.b.ins().sshr(a, amt_v),
			};
			self.store_xmm_vec(r0, res);
		} else {
			let count = if self.ins.op1_kind() == OpKind::Memory {
				let a = self.mem_lin(16, None);
				self.check_sse_align(a);
				let (lo, _) = self.mem_read_16(a);
				lo
			} else {
				let r1 = xmm_idx(self.ins.op_register(1));
				let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
				self.b.ins().load(types::I64, mf(), xp, (r1 * 16) as i32)
			};
			let a = self.load_xmm_vec(r0, ty);
			let in_range = self.b.ins().icmp_imm_s(IntCC::UnsignedLessThan, count, bits as i64);
			let c32 = self.b.ins().ireduce(types::I32, count);
			let res = if kind == 2 {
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
			self.store_xmm_vec(r0, res);
		}
	}

	fn simd_packed_fp(&mut self, m: Mnemonic, vex: bool) {
		use Mnemonic::*;
		self.check_simd_enabled(vex);
		let single = matches!(m, Addps | Subps | Mulps | Divps | Vaddps | Vsubps | Vmulps | Vdivps);
		let ty = if single { types::F32X4 } else { types::F64X2 };
		let r0 = xmm_idx(self.ins.op_register(0));
		let (src1_op, src2_op) = if vex { (1, 2) } else { (0, 1) };
		let b = self.read_src128(src2_op, ty, !vex);
		let a = self.load_xmm_vec(xmm_idx(self.ins.op_register(src1_op)), ty);
		let res = match m {
			Addps | Addpd | Vaddps | Vaddpd => self.b.ins().fadd(a, b),
			Subps | Subpd | Vsubps | Vsubpd => self.b.ins().fsub(a, b),
			Mulps | Mulpd | Vmulps | Vmulpd => self.b.ins().fmul(a, b),
			Divps | Divpd | Vdivps | Vdivpd => self.b.ins().fdiv(a, b),
			_ => unreachable!(),
		};
		self.store_xmm_vec(r0, res);
		if vex {
			self.mark_ymm_zero(1u16 << r0);
		}
	}

	fn sse_pinsr(&mut self, word: bool) {
		self.check_sse_enabled();
		let r0 = xmm_idx(self.ins.op_register(0));
		let n = if word { 2 } else { 4 };
		let lane = (self.ins.immediate8() as usize) & if word { 7 } else { 3 };
		let v = if self.ins.op1_kind() == OpKind::Memory {
			let a = self.mem_lin(n as u64, None);
			self.mem_read(a, n)
		} else {
			self.read_op(1)
		};
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let val = self.b.ins().ireduce(if word { types::I16 } else { types::I32 }, v);
		self.b.ins().store(mf(), val, xp, (r0 * 16 + lane * n) as i32);
	}

	fn sse_pextr(&mut self, word: bool) {
		self.check_sse_enabled();
		let r1 = xmm_idx(self.ins.op_register(1));
		let n = if word { 2 } else { 4 };
		let lane = (self.ins.immediate8() as usize) & if word { 7 } else { 3 };
		let xp = self.b.ins().load(types::I64, mf().with_readonly(true), self.st, OFF_XMM_PTR);
		let v = if word {
			self.b.ins().uload16(types::I64, mf(), xp, (r1 * 16 + lane * 2) as i32)
		} else {
			self.b.ins().uload32(mf(), xp, (r1 * 16 + lane * 4) as i32)
		};
		if self.ins.op0_kind() == OpKind::Memory {
			let a = self.mem_lin(n as u64, None);
			self.mem_write(a, n, v);
		} else {
			self.write_op(0, v);
		}
	}
}

fn xmm_idx(r: Register) -> usize {
	r as usize - Register::XMM0 as usize
}

fn canonical(a: u64) -> bool {
	let top = (a as i64) >> 47;
	top == 0 || top == -1
}
