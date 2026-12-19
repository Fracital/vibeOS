//! Instruction semantics: fetch, decode (iced-x86), operand access through segmentation and
//! the journaled [`Bus`], and one handler per mnemonic group.
//!
//! Where the architecture leaves a result undefined (16-bit SHLD/SHRD counts above 16, BSF
//! and BSR of zero, flags marked undefined) the code follows what the reference host CPU
//! does, since vibe-cpu-diff compares against it; undefined flags are masked by the tests.

use iced_x86::{
	Code, ConditionCode, Decoder, DecoderError, DecoderOptions, EncodingKind, Instruction, InstructionInfoFactory,
	Mnemonic, OpAccess, OpKind, Register,
};

use crate::flags::*;
use crate::fpu::{CR4_OSXSAVE, MXCSR_MM};
use crate::system::{
	Access, ATTR_P, CR0_EM, CR0_PG, CR0_TS, CR4_OSFXSR, CR4_SMAP, CR4_SMEP, CR4_TSD, FLAG_AC, FLAG_ID, FLAG_NT,
	FLAG_RF, FLAG_VM, IOPL_MASK,
};
use crate::{
	vector, AluOp, BitCountOp, BtOp, Bus, CodePageCache, Cpu, FastEntry, FastOp, Fault, Mode, MulDivOp, ShiftOp,
	SseBinOp, SseMovKind, Width, CS, DS, ES, FS, GS, ICACHE_SIZE, SS,
};

#[path = "sysexec.rs"]
mod sysexec;
pub(crate) use sysexec::{deliver, describe, load_segment, Event};

const RAX: usize = 0;
const RCX: usize = 1;
const RDX: usize = 2;
const RBX: usize = 3;
const RSP: usize = 4;
const RBP: usize = 5;
const RSI: usize = 6;
const RDI: usize = 7;

/// Bitmasks for verifying `len` (0..=15) instruction bytes packed into `(lo: u64, hi: u64)`.
const LEN_MASK: [(u64, u64); 16] = [
	(0, 0),
	(0x0000_0000_0000_00FF, 0),
	(0x0000_0000_0000_FFFF, 0),
	(0x0000_0000_00FF_FFFF, 0),
	(0x0000_0000_FFFF_FFFF, 0),
	(0x0000_00FF_FFFF_FFFF, 0),
	(0x0000_FFFF_FFFF_FFFF, 0),
	(0x00FF_FFFF_FFFF_FFFF, 0),
	(0xFFFF_FFFF_FFFF_FFFF, 0),
	(0xFFFF_FFFF_FFFF_FFFF, 0x0000_0000_0000_00FF),
	(0xFFFF_FFFF_FFFF_FFFF, 0x0000_0000_0000_FFFF),
	(0xFFFF_FFFF_FFFF_FFFF, 0x0000_0000_00FF_FFFF),
	(0xFFFF_FFFF_FFFF_FFFF, 0x0000_0000_FFFF_FFFF),
	(0xFFFF_FFFF_FFFF_FFFF, 0x0000_00FF_FFFF_FFFF),
	(0xFFFF_FFFF_FFFF_FFFF, 0x0000_FFFF_FFFF_FFFF),
	(0xFFFF_FFFF_FFFF_FFFF, 0x00FF_FFFF_FFFF_FFFF),
];

#[cold]
#[inline(never)]
fn fault(v: u8) -> Fault {
	Fault::new(v)
}

#[cold]
#[inline(never)]
fn unimplemented() -> Fault {
	Fault { vector: vector::UD, unimplemented: true }
}

#[inline(always)]
fn ip_mask(mode: Mode) -> u64 {
	match mode {
		Mode::Bits16 => 0xFFFF,
		Mode::Bits32 => 0xFFFF_FFFF,
		Mode::Bits64 => u64::MAX,
	}
}

#[inline(always)]
fn canonical(a: u64) -> bool {
	(a.wrapping_add(1u64 << 47) >> 48) == 0
}

#[inline(always)]
fn seg_index(r: Register) -> usize {
	match r {
		Register::ES => ES,
		Register::CS => CS,
		Register::SS => SS,
		Register::FS => FS,
		Register::GS => GS,
		_ => DS,
	}
}

#[inline(always)]
fn is_imm(k: OpKind) -> bool {
	matches!(
		k,
		OpKind::Immediate8
			| OpKind::Immediate8_2nd
			| OpKind::Immediate16
			| OpKind::Immediate32
			| OpKind::Immediate64
			| OpKind::Immediate8to16
			| OpKind::Immediate8to32
			| OpKind::Immediate8to64
			| OpKind::Immediate32to64
	)
}

/// Address size of the instruction: the mode's default, toggled by a 0x67 prefix.
#[inline]
fn address_size(bytes: &[u8], mode: Mode) -> u32 {
	let mut toggled = false;
	for &b in bytes {
		match b {
			0x67 => toggled = true,
			0x66 | 0xF0 | 0xF2 | 0xF3 | 0x2E | 0x36 | 0x3E | 0x26 | 0x64 | 0x65 => {}
			0x40..=0x4F if mode == Mode::Bits64 => {}
			_ => break,
		}
	}
	match (mode, toggled) {
		(Mode::Bits16, false) | (Mode::Bits32, true) => 16,
		(Mode::Bits64, false) => 64,
		_ => 32,
	}
}

#[cold]
#[inline(never)]
fn fetch_slow<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, buf: &mut [u8; 15]) -> Result<(usize, Option<u64>), Fault> {
	let mut n = 0usize;
	let mut fetch_fault: Option<u64> = None;
	while n < 15 {
		let a = lin.wrapping_add(n as u64);
		let chunk = (15 - n).min(0x1000 - (a & 0xFFF) as usize);
		let pa = if cpu.sys.cr0 & CR0_PG != 0 {
			let cpl = cpu.sys.cpl;
			match cpu.sys.translate(bus, a, Access::Fetch, cpl) {
				Ok(p) => p,
				Err(f) => {
					if n == 0 {
						return Err(f);
					}
					fetch_fault = Some(a);
					break;
				}
			}
		} else {
			a
		};
		if !bus.read(pa, &mut buf[n..n + chunk]) {
			// the tail may sit on an unmapped page; fetch byte by byte up to it
			let mut k = 0usize;
			while n < 15 && bus.read(pa.wrapping_add(k as u64), &mut buf[n..n + 1]) {
				n += 1;
				k += 1;
			}
			break;
		}
		n += chunk;
	}
	Ok((n, fetch_fault))
}

#[cold]
#[inline(never)]
fn decode_slow<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	buf: &[u8],
	ip: u64,
	fetch_fault: Option<u64>,
) -> Result<(Instruction, u32), Fault> {
	let opts = if cpu.amd { DecoderOptions::AMD } else { DecoderOptions::NONE };
	let mut dec = Decoder::with_ip(cpu.mode.bitness(), buf, ip, opts);
	let ins = dec.decode();
	if ins.is_invalid() {
		if dec.last_error() == DecoderError::NoMoreBytes {
			if let Some(a) = fetch_fault {
				let cpl = cpu.sys.cpl;
				if let Err(f) = cpu.sys.translate(bus, a, Access::Fetch, cpl) {
					return Err(f);
				}
			}
			return Err(fault(vector::PF));
		}
		return Err(fault(vector::UD));
	}
	let asz = address_size(&buf[..ins.len()], cpu.mode);
	Ok((ins, asz))
}

const NO_REG: u8 = 0xFF;

const WIDTH_BITS: [u32; 4] = [8, 16, 32, 64];
const WIDTH_BYTES: [usize; 4] = [1, 2, 4, 8];
const WIDTH_MASK: [u64; 4] = [0xFF, 0xFFFF, 0xFFFF_FFFF, u64::MAX];

#[inline(always)]
fn width_of_bytes(n: usize) -> Option<Width> {
	match n {
		1 => Some(Width::W8),
		2 => Some(Width::W16),
		4 => Some(Width::W32),
		8 => Some(Width::W64),
		_ => None,
	}
}

#[inline(always)]
fn width_of_size(size: u8) -> Width {
	match size {
		2 => Width::W16,
		4 => Width::W32,
		_ => Width::W64,
	}
}

#[inline]
fn gpr_fast(r: Register) -> Option<(u8, Width)> {
	if !r.is_gpr() {
		return None;
	}
	match r {
		Register::AH => Some((16, Width::W8)),
		Register::CH => Some((17, Width::W8)),
		Register::DH => Some((18, Width::W8)),
		Register::BH => Some((19, Width::W8)),
		_ => Some((r.full_register().number() as u8, width_of_bytes(r.size())?)),
	}
}

#[inline]
fn mem_fast(ins: &Instruction) -> Option<(u8, u8, u8, u8, u64)> {
	let base_r = ins.memory_base();
	let (base, idx, scale_shift, disp) = if base_r == Register::RIP || base_r == Register::EIP {
		(NO_REG, NO_REG, 0u8, ins.memory_displacement64())
	} else {
		let base = if base_r == Register::None {
			NO_REG
		} else {
			let (b, _) = gpr_fast(base_r)?;
			if b >= 16 {
				return None;
			}
			b
		};
		let idx_r = ins.memory_index();
		let idx = if idx_r == Register::None {
			NO_REG
		} else {
			let (i, _) = gpr_fast(idx_r)?;
			if i >= 16 {
				return None;
			}
			i
		};
		let scale = ins.memory_index_scale();
		let scale_shift = match scale {
			1 => 0,
			2 => 1,
			4 => 2,
			8 => 3,
			_ => return None,
		};
		(base, idx, scale_shift, ins.memory_displacement64())
	};
	Some((seg_index(ins.memory_segment()) as u8, base, idx, scale_shift, disp))
}

#[inline]
fn is_far_ins(ins: &Instruction) -> bool {
	match ins.op_kind(0) {
		OpKind::FarBranch16 | OpKind::FarBranch32 => true,
		OpKind::Memory => matches!(
			ins.memory_size(),
			iced_x86::MemorySize::SegPtr16 | iced_x86::MemorySize::SegPtr32 | iced_x86::MemorySize::SegPtr64
		),
		_ => false,
	}
}

#[inline]
fn may_touch_seg(ins: &Instruction) -> bool {
	use Mnemonic::*;
	match ins.mnemonic() {
		Mov => {
			(ins.op_kind(0) == OpKind::Register && !ins.op_register(0).is_gpr())
				|| (ins.op_kind(1) == OpKind::Register && !ins.op_register(1).is_gpr())
		}
		Pop => ins.op_kind(0) == OpKind::Register && ins.op_register(0).is_segment_register(),
		Lds | Les | Lss | Lfs | Lgs | Retf | Int | Int3 | Into | Int1 | Iret | Iretd | Iretq | Lmsw
		| Sysenter | Sysexit | Sysexitq | Syscall | Sysret | Sysretq | Swapgs | Wrfsbase | Wrgsbase
		| Wrmsr => true,
		Call | Jmp => is_far_ins(ins),
		_ => false,
	}
}

#[inline]
fn xmm_fast(r: Register) -> Option<u8> {
	if r.is_xmm() {
		Some((r as usize - Register::XMM0 as usize) as u8)
	} else {
		None
	}
}

#[inline]
fn xmm_or_ymm_fast(r: Register) -> Option<(u8, bool)> {
	if r.is_xmm() {
		Some(((r as usize - Register::XMM0 as usize) as u8, false))
	} else if r.is_ymm() {
		Some(((r as usize - Register::YMM0 as usize) as u8, true))
	} else {
		None
	}
}

#[inline]
fn sse_bin_op(m: Mnemonic) -> Option<SseBinOp> {
	use Mnemonic::*;
	Some(match m {
		Pxor | Xorps | Xorpd | Vpxor | Vxorps | Vxorpd => SseBinOp::Xor,
		Por | Orps | Orpd | Vpor | Vorps | Vorpd => SseBinOp::Or,
		Pand | Andps | Andpd | Vpand | Vandps | Vandpd => SseBinOp::And,
		Pandn | Andnps | Andnpd | Vpandn | Vandnps | Vandnpd => SseBinOp::Andn,
		Pcmpeqb | Vpcmpeqb => SseBinOp::Pcmpeqb,
		Pcmpeqw | Vpcmpeqw => SseBinOp::Pcmpeqw,
		Pcmpeqd | Vpcmpeqd => SseBinOp::Pcmpeqd,
		Pcmpeqq | Vpcmpeqq => SseBinOp::Pcmpeqq,
		Paddb | Vpaddb => SseBinOp::Paddb,
		Paddw | Vpaddw => SseBinOp::Paddw,
		Paddd | Vpaddd => SseBinOp::Paddd,
		Paddq | Vpaddq => SseBinOp::Paddq,
		Psubb | Vpsubb => SseBinOp::Psubb,
		Psubw | Vpsubw => SseBinOp::Psubw,
		Psubd | Vpsubd => SseBinOp::Psubd,
		Psubq | Vpsubq => SseBinOp::Psubq,
		Punpcklbw | Vpunpcklbw => SseBinOp::Punpcklbw,
		Punpcklwd | Vpunpcklwd => SseBinOp::Punpcklwd,
		Punpckldq | Unpcklps | Vpunpckldq | Vunpcklps => SseBinOp::Punpckldq,
		Punpcklqdq | Unpcklpd | Vpunpcklqdq | Vunpcklpd => SseBinOp::Punpcklqdq,
		Punpckhbw | Vpunpckhbw => SseBinOp::Punpckhbw,
		Punpckhwd | Vpunpckhwd => SseBinOp::Punpckhwd,
		Punpckhdq | Unpckhps | Vpunpckhdq | Vunpckhps => SseBinOp::Punpckhdq,
		Punpckhqdq | Unpckhpd | Vpunpckhqdq | Vunpckhpd => SseBinOp::Punpckhqdq,
		_ => return None,
	})
}

fn classify_fast_op(ins: &Instruction, mode: Mode, raw: &[u8]) -> FastOp {
	use Mnemonic::*;
	let m = ins.mnemonic();
	match m {
		Add | Sub | Cmp | And | Or | Xor | Test | Adc | Sbb => {
			let op = match m {
				Add => AluOp::Add,
				Sub => AluOp::Sub,
				Cmp => AluOp::Cmp,
				And => AluOp::And,
				Or => AluOp::Or,
				Xor => AluOp::Xor,
				Test => AluOp::Test,
				Adc => AluOp::Adc,
				_ => AluOp::Sbb,
			};
			let k0 = ins.op_kind(0);
			let k1 = ins.op_kind(1);
			match (k0, k1) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some((dst, w)), Some((src, sw))) = (gpr_fast(ins.op_register(0)), gpr_fast(ins.op_register(1))) {
						if w == sw {
							return FastOp::AluRR { op, dst, src, w };
						}
					}
				}
				(OpKind::Register, k) if is_imm(k) => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						let imm = ins.immediate(1) & WIDTH_MASK[w as usize];
						return FastOp::AluRI { op, dst, w, imm };
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some((dst, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
						if ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return FastOp::AluRM { op, dst, w, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((src, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(1)), mem_fast(ins)) {
						// CS: writes in non-64-bit protected mode must raise #GP via Generic.
						let ro = matches!(op, AluOp::Cmp | AluOp::Test);
						if (seg as usize != CS || ro) && ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return FastOp::AluMR { op, src, w, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Memory, k) if is_imm(k) => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if let Some(w) = width_of_bytes(ins.memory_size().size()) {
							let ro = matches!(op, AluOp::Cmp | AluOp::Test);
							if seg as usize != CS || ro {
								let msk = WIDTH_MASK[w as usize];
								let imm64 = ins.immediate(1) & msk;
								let imm = imm64 as i32;
								if ((imm as i64 as u64) & msk) == imm64 {
									return FastOp::AluMI { op, w, seg, base, idx, scale_shift, disp, imm };
								}
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Inc | Dec => {
			let inc = m == Inc;
			match ins.op_kind(0) {
				OpKind::Register => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						return FastOp::IncDecR { inc, dst, w };
					}
				}
				OpKind::Memory => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if seg as usize != CS {
							if let Some(w) = width_of_bytes(ins.memory_size().size()) {
								return FastOp::IncDecM { inc, w, seg, base, idx, scale_shift, disp };
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Neg | Not => {
			let neg = m == Neg;
			match ins.op_kind(0) {
				OpKind::Register => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						return FastOp::NegNotR { neg, dst, w };
					}
				}
				OpKind::Memory => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if seg as usize != CS {
							if let Some(w) = width_of_bytes(ins.memory_size().size()) {
								return FastOp::NegNotM { neg, w, seg, base, idx, scale_shift, disp };
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Mov => {
			let k0 = ins.op_kind(0);
			let k1 = ins.op_kind(1);
			match (k0, k1) {
				(OpKind::Register, OpKind::Register) => {
					let r0 = ins.op_register(0);
					let r1 = ins.op_register(1);
					if let (Some((dst, w)), Some((src, sw))) = (gpr_fast(r0), gpr_fast(r1)) {
						if w == sw {
							return FastOp::MovRR { dst, src, w };
						}
					} else if r1 == Register::CR8 {
						if let Some((dst, w)) = gpr_fast(r0) {
							if dst < 16 && matches!(w, Width::W32 | Width::W64) {
								return FastOp::MovFromCr8 { dst, w64: w == Width::W64 };
							}
						}
					} else if r0 == Register::CR8 {
						if let Some((src, w)) = gpr_fast(r1) {
							if src < 16 && matches!(w, Width::W32 | Width::W64) {
								return FastOp::MovToCr8 { src };
							}
						}
					}
				}
				(OpKind::Register, k) if is_imm(k) => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						let imm = ins.immediate(1) & WIDTH_MASK[w as usize];
						return FastOp::MovRI { dst, w, imm };
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some((dst, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
						if ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return FastOp::MovRM { dst, w, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((src, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(1)), mem_fast(ins)) {
						if seg as usize != CS && ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return FastOp::MovMR { src, w, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Memory, k) if is_imm(k) => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if seg as usize != CS {
							if let Some(w) = width_of_bytes(ins.memory_size().size()) {
								let msk = WIDTH_MASK[w as usize];
								let imm64 = ins.immediate(1) & msk;
								let imm = imm64 as i32;
								if ((imm as i64 as u64) & msk) == imm64 {
									return FastOp::MovMI { w, seg, base, idx, scale_shift, disp, imm };
								}
							}
						}
					}
				}
				_ => {}
			}
			if may_touch_seg(ins) { FastOp::GenericSys } else { FastOp::Generic }
		}
		Movzx | Movsx | Movsxd => {
			let signed = m != Movzx;
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, dw)) = gpr_fast(ins.op_register(0)) {
					match ins.op_kind(1) {
						OpKind::Register => {
							if let Some((src, sw)) = gpr_fast(ins.op_register(1)) {
								return if signed {
									FastOp::MovsxRR { dst, src, dw, sw }
								} else {
									FastOp::MovzxRR { dst, src, dw, sw }
								};
							}
						}
						OpKind::Memory => {
							if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
								if let Some(sw) = width_of_bytes(ins.memory_size().size()) {
									if matches!(sw, Width::W8 | Width::W16) || (signed && sw == Width::W32) {
										return if signed {
											FastOp::MovsxRM { dst, dw, sw, seg, base, idx, scale_shift, disp }
										} else {
											FastOp::MovzxRM { dst, dw, sw, seg, base, idx, scale_shift, disp }
										};
									}
								}
							}
						}
						_ => {}
					}
				}
			}
			FastOp::Generic
		}
		Shl | Sal | Shr | Sar | Rol | Ror => {
			let op = match m {
				Shl | Sal => ShiftOp::Shl,
				Shr => ShiftOp::Shr,
				Sar => ShiftOp::Sar,
				Rol => ShiftOp::Rol,
				_ => ShiftOp::Ror,
			};
			match (ins.op_kind(0), ins.op_kind(1)) {
				(OpKind::Register, k) if is_imm(k) => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						let cnt_mask = if w == Width::W64 { 0x3F } else { 0x1F };
						let imm = (ins.immediate(1) as u8) & cnt_mask;
						return FastOp::ShiftRI { op, dst, w, imm };
					}
				}
				(OpKind::Register, OpKind::Register) if ins.op_register(1) == Register::CL => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						return FastOp::ShiftRC { op, dst, w };
					}
				}
				(OpKind::Memory, k) if is_imm(k) => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if seg as usize != CS {
							if let Some(w) = width_of_bytes(ins.memory_size().size()) {
								let cnt_mask = if w == Width::W64 { 0x3F } else { 0x1F };
								let imm = (ins.immediate(1) as u8) & cnt_mask;
								if imm != 0 {
									return FastOp::ShiftMI { op, w, seg, base, idx, scale_shift, disp, imm };
								}
							}
						}
					}
				}
				(OpKind::Memory, OpKind::Register) if ins.op_register(1) == Register::CL => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if seg as usize != CS {
							if let Some(w) = width_of_bytes(ins.memory_size().size()) {
								return FastOp::ShiftMC { op, w, seg, base, idx, scale_shift, disp };
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp
		| Cmovs | Cmovns => {
			let cc = ins.condition_code();
			if cc != ConditionCode::None && ins.op_kind(0) == OpKind::Register {
				if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
					match ins.op_kind(1) {
						OpKind::Register => {
							if let Some((src, sw)) = gpr_fast(ins.op_register(1)) {
								if w == sw {
									return FastOp::CmovRR { cc: cc as u8, dst, src, w };
								}
							}
						}
						OpKind::Memory => {
							if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
								if ins.memory_size().size() == WIDTH_BYTES[w as usize] {
									return FastOp::CmovRM { cc: cc as u8, dst, w, seg, base, idx, scale_shift, disp };
								}
							}
						}
						_ => {}
					}
				}
			}
			FastOp::Generic
		}
		Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns => {
			let cc = ins.condition_code();
			if cc != ConditionCode::None {
				match ins.op_kind(0) {
					OpKind::Register => {
						if let Some((dst, Width::W8)) = gpr_fast(ins.op_register(0)) {
							return FastOp::SetccR { cc: cc as u8, dst };
						}
					}
					OpKind::Memory => {
						if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
							if seg as usize != CS && ins.memory_size().size() == 1 {
								return FastOp::SetccM { cc: cc as u8, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
			}
			FastOp::Generic
		}
		Xchg => {
			match (ins.op_kind(0), ins.op_kind(1)) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some((dst, w)), Some((src, sw))) = (gpr_fast(ins.op_register(0)), gpr_fast(ins.op_register(1))) {
						if w == sw {
							return FastOp::XchgRR { dst, src, w };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((reg, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(1)), mem_fast(ins)) {
						if seg as usize != CS && ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return FastOp::XchgMR { reg, w, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some((reg, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
						if seg as usize != CS && ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return FastOp::XchgMR { reg, w, seg, base, idx, scale_shift, disp };
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Xadd | Cmpxchg => {
			let is_cmpxchg = m == Cmpxchg;
			match (ins.op_kind(0), ins.op_kind(1)) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some((dst, w)), Some((src, sw))) = (gpr_fast(ins.op_register(0)), gpr_fast(ins.op_register(1))) {
						if w == sw {
							return if is_cmpxchg {
								FastOp::CmpxchgRR { dst, src, w }
							} else {
								FastOp::XaddRR { dst, src, w }
							};
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((src, w)), Some((seg, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(1)), mem_fast(ins)) {
						if seg as usize != CS && ins.memory_size().size() == WIDTH_BYTES[w as usize] {
							return if is_cmpxchg {
								FastOp::CmpxchgMR { src, w, seg, base, idx, scale_shift, disp }
							} else {
								FastOp::XaddMR { src, w, seg, base, idx, scale_shift, disp }
							};
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Mul | Div | Idiv => {
			if ins.op_count() == 1 && ins.op_kind(0) == OpKind::Register {
				if let Some((src, w)) = gpr_fast(ins.op_register(0)) {
					let op = match m {
						Mul => MulDivOp::Mul,
						Div => MulDivOp::Div,
						_ => MulDivOp::Idiv,
					};
					return FastOp::MulDivR { op, src, w };
				}
			}
			FastOp::Generic
		}
		Imul => {
			let n = ins.op_count();
			if n == 1 && ins.op_kind(0) == OpKind::Register {
				if let Some((src, w)) = gpr_fast(ins.op_register(0)) {
					return FastOp::MulDivR { op: MulDivOp::Imul, src, w };
				}
			} else if n == 2 && ins.op_kind(0) == OpKind::Register {
				if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
					if w != Width::W8 {
						match ins.op_kind(1) {
							OpKind::Register => {
								if let Some((src, sw)) = gpr_fast(ins.op_register(1)) {
									if w == sw {
										return FastOp::ImulRR { dst, src, w };
									}
								}
							}
							OpKind::Memory => {
								if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
									if ins.memory_size().size() == WIDTH_BYTES[w as usize] {
										return FastOp::ImulRM { dst, w, seg, base, idx, scale_shift, disp };
									}
								}
							}
							_ => {}
						}
					}
				}
			} else if n == 3 && ins.op_kind(0) == OpKind::Register && ins.op_kind(1) == OpKind::Register && is_imm(ins.op_kind(2)) {
				if let (Some((dst, w)), Some((src, sw))) = (gpr_fast(ins.op_register(0)), gpr_fast(ins.op_register(1))) {
					if w == sw && w != Width::W8 {
						let msk = WIDTH_MASK[w as usize];
						let imm64 = ins.immediate(2) & msk;
						let imm = imm64 as i32;
						if ((imm as i64 as u64) & msk) == imm64 {
							return FastOp::ImulRRI { dst, src, w, imm };
						}
					}
				}
			}
			FastOp::Generic
		}
		Bt | Bts | Btr | Btc => {
			let op = match m {
				Bt => BtOp::Bt,
				Bts => BtOp::Bts,
				Btr => BtOp::Btr,
				_ => BtOp::Btc,
			};
			match ins.op_kind(0) {
				OpKind::Register => {
					if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
						if w != Width::W8 {
							match ins.op_kind(1) {
								OpKind::Register => {
									if let Some((src, sw)) = gpr_fast(ins.op_register(1)) {
										if w == sw {
											return FastOp::BtRR { op, dst, src, w };
										}
									}
								}
								k if is_imm(k) => {
									let bit = (ins.immediate(1) as u8) & ((WIDTH_BITS[w as usize] - 1) as u8);
									return FastOp::BtRI { op, dst, w, bit };
								}
								_ => {}
							}
						}
					}
				}
				OpKind::Memory if is_imm(ins.op_kind(1)) => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if op == BtOp::Bt || seg as usize != CS {
							if let Some(w) = width_of_bytes(ins.memory_size().size()) {
								if w != Width::W8 {
									let bit = (ins.immediate(1) as u8) & ((WIDTH_BITS[w as usize] - 1) as u8);
									return FastOp::BtMI { op, w, seg, base, idx, scale_shift, disp, bit };
								}
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Cbw => FastOp::SignExtAcc { from_w: Width::W8, to_rax: true },
		Cwde => FastOp::SignExtAcc { from_w: Width::W16, to_rax: true },
		Cdqe => FastOp::SignExtAcc { from_w: Width::W32, to_rax: true },
		Cwd => FastOp::SignExtAcc { from_w: Width::W16, to_rax: false },
		Cdq => FastOp::SignExtAcc { from_w: Width::W32, to_rax: false },
		Cqo => FastOp::SignExtAcc { from_w: Width::W64, to_rax: false },
		Bsf | Bsr => {
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
					if w != Width::W8 {
						match ins.op_kind(1) {
							OpKind::Register => {
								if let Some((src, sw)) = gpr_fast(ins.op_register(1)) {
									if w == sw {
										return FastOp::BsfBsrRR { bsr: m == Bsr, dst, src, w };
									}
								}
							}
							OpKind::Memory => {
								if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
									if ins.memory_size().size() == WIDTH_BYTES[w as usize] {
										return FastOp::BsfBsrRM { bsr: m == Bsr, dst, w, seg, base, idx, scale_shift, disp };
									}
								}
							}
							_ => {}
						}
					}
				}
			}
			FastOp::Generic
		}
		Tzcnt | Lzcnt | Popcnt => {
			let op = match m {
				Tzcnt => BitCountOp::Tzcnt,
				Lzcnt => BitCountOp::Lzcnt,
				_ => BitCountOp::Popcnt,
			};
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
					if w != Width::W8 {
						match ins.op_kind(1) {
							OpKind::Register => {
								if let Some((src, sw)) = gpr_fast(ins.op_register(1)) {
									if w == sw {
										return FastOp::BitCountRR { op, dst, src, w };
									}
								}
							}
							OpKind::Memory => {
								if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
									if ins.memory_size().size() == WIDTH_BYTES[w as usize] {
										return FastOp::BitCountRM { op, dst, w, seg, base, idx, scale_shift, disp };
									}
								}
							}
							_ => {}
						}
					}
				}
			}
			FastOp::Generic
		}
		Bswap => {
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, w)) = gpr_fast(ins.op_register(0)) {
					if matches!(w, Width::W32 | Width::W64) {
						return FastOp::BswapR { dst, w };
					}
				}
			}
			FastOp::Generic
		}
		Clc => FastOp::FlagMod { bit: CF, set: false },
		Stc => FastOp::FlagMod { bit: CF, set: true },
		Cld => FastOp::FlagMod { bit: DF, set: false },
		Std => FastOp::FlagMod { bit: DF, set: true },
		Cli => FastOp::CliSti { sti: false },
		Sti => FastOp::CliSti { sti: true },
		Swapgs => FastOp::Swapgs,
		Rdtsc => FastOp::Rdtsc,
		Pushf | Pushfd | Pushfq => {
			let size = (-ins.stack_pointer_increment()) as u8;
			if matches!(size, 2 | 4 | 8) {
				FastOp::Pushf { size }
			} else {
				FastOp::Generic
			}
		}
		Popf | Popfd | Popfq => {
			let size = ins.stack_pointer_increment() as u8;
			if matches!(size, 2 | 4 | 8) {
				FastOp::Popf { size }
			} else {
				FastOp::Generic
			}
		}
		Nop | Endbr32 | Endbr64 | Lfence | Mfence | Sfence | Prefetchnta | Prefetcht0 | Prefetcht1 | Prefetcht2
		| Prefetch | Prefetchw => FastOp::Nop,
		Pause if mode != Mode::Bits64
			|| !raw[..ins.len()].iter().any(|&b| (0x40..=0x4F).contains(&b) && (b & 1) != 0) =>
		{
			FastOp::Nop
		}
		Lea => {
			if ins.op_kind(0) == OpKind::Register {
				if let (Some((dst, w)), Some((_, base, idx, scale_shift, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
					return FastOp::Lea { dst, w, base, idx, scale_shift, disp };
				}
			}
			FastOp::Generic
		}
		Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => {
			let cc = ins.condition_code();
			if cc != ConditionCode::None {
				return FastOp::Jcc { cc: cc as u8, target: ins.near_branch_target() };
			}
			FastOp::Generic
		}
		Jmp => {
			if is_far_ins(ins) {
				return FastOp::GenericSys;
			}
			match ins.op_kind(0) {
				OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64 => {
					FastOp::JmpRel { target: ins.near_branch_target() }
				}
				OpKind::Register => {
					if let Some((reg, w)) = gpr_fast(ins.op_register(0)) {
						if w != Width::W8 {
							return FastOp::JmpIndR { reg, w };
						}
					}
					FastOp::Generic
				}
				OpKind::Memory => {
					if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
						if let Some(w) = width_of_bytes(ins.memory_size().size()) {
							if w != Width::W8 {
								return FastOp::JmpIndM { w, seg, base, idx, scale_shift, disp };
							}
						}
					}
					FastOp::Generic
				}
				_ => FastOp::Generic,
			}
		}
		Call => {
			if is_far_ins(ins) {
				return FastOp::GenericSys;
			}
			let size = (-ins.stack_pointer_increment()) as u8;
			if matches!(size, 2 | 4 | 8) {
				match ins.op_kind(0) {
					OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64 => {
						return FastOp::CallRel { size, target: ins.near_branch_target() };
					}
					OpKind::Register => {
						if let Some((reg, w)) = gpr_fast(ins.op_register(0)) {
							if WIDTH_BYTES[w as usize] == size as usize {
								return FastOp::CallIndR { size, reg, w };
							}
						}
					}
					OpKind::Memory => {
						if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
							if ins.memory_size().size() == size as usize {
								return FastOp::CallIndM { size, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
			}
			FastOp::Generic
		}
		Ret => {
			let (size, imm16) = match ins.code() {
				Code::Retnw => (2u8, 0u16),
				Code::Retnd => (4u8, 0u16),
				Code::Retnq => (8u8, 0u16),
				Code::Retnw_imm16 => (2u8, ins.immediate16()),
				Code::Retnd_imm16 => (4u8, ins.immediate16()),
				Code::Retnq_imm16 => (8u8, ins.immediate16()),
				_ => return FastOp::Generic,
			};
			FastOp::RetNear { size, imm16 }
		}
		Leave => {
			let size = match ins.code() {
				Code::Leavew => 2u8,
				Code::Leaved => 4u8,
				Code::Leaveq => 8u8,
				_ => return FastOp::Generic,
			};
			FastOp::Leave { size }
		}
		Push => {
			let size = (-ins.stack_pointer_increment()) as u8;
			if matches!(size, 2 | 4 | 8) {
				match ins.op_kind(0) {
					OpKind::Register => {
						if ins.op_register(0).is_segment_register() {
							return FastOp::Generic;
						}
						if let Some((src, _)) = gpr_fast(ins.op_register(0)) {
							return FastOp::PushR { src, size };
						}
					}
					k if is_imm(k) => {
						return FastOp::PushI { size, imm: ins.immediate(0) };
					}
					OpKind::Memory => {
						if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
							if ins.memory_size().size() == size as usize {
								return FastOp::PushM { size, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
			}
			FastOp::Generic
		}
		Pop => {
			if ins.op_kind(0) == OpKind::Register && ins.op_register(0).is_segment_register() {
				return FastOp::GenericSys;
			}
			let size = ins.stack_pointer_increment() as u8;
			if matches!(size, 2 | 4 | 8) {
				match ins.op_kind(0) {
					OpKind::Register => {
						if let Some((dst, _)) = gpr_fast(ins.op_register(0)) {
							return FastOp::PopR { dst, size };
						}
					}
					OpKind::Memory => {
						if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
							if seg as usize != CS && ins.memory_size().size() == size as usize {
								return FastOp::PopM { size, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
			}
			FastOp::Generic
		}
		Movaps | Movapd | Movdqa | Movups | Movupd | Movdqu | Lddqu | Movntdq | Movntps | Movntpd
		| Movntdqa | Movss | Movsd | Movq | Movd | Movlps | Movlpd | Movhps | Movhpd | Movhlps
		| Movlhps
			if ins.encoding() == EncodingKind::Legacy && ins.op_count() == 2 && !ins.code().is_string_instruction() =>
		{
			let k0 = ins.op_kind(0);
			let k1 = ins.op_kind(1);
			if matches!(m, Movd | Movq) {
				let qword = m == Movq;
				let expected_w = if qword { Width::W64 } else { Width::W32 };
				match (k0, k1) {
					(OpKind::Register, OpKind::Register) => {
						let r0 = ins.op_register(0);
						let r1 = ins.op_register(1);
						if let (Some(dst), Some(src)) = (xmm_fast(r0), xmm_fast(r1)) {
							if qword {
								return FastOp::SseMovRR { kind: SseMovKind::Low64ZeroHigh, dst, src };
							}
						} else if let (Some(xmm), Some((gpr, w))) = (xmm_fast(r0), gpr_fast(r1)) {
							if w == expected_w && gpr < 16 {
								return FastOp::SseMovGpr { to_xmm: true, qword, xmm, gpr };
							}
						} else if let (Some((gpr, w)), Some(xmm)) = (gpr_fast(r0), xmm_fast(r1)) {
							if w == expected_w && gpr < 16 {
								return FastOp::SseMovGpr { to_xmm: false, qword, xmm, gpr };
							}
						}
					}
					(OpKind::Register, OpKind::Memory) => {
						if let (Some(dst), Some((seg, base, idx, scale_shift, disp))) = (xmm_fast(ins.op_register(0)), mem_fast(ins)) {
							let need = if qword { 8 } else { 4 };
							if ins.memory_size().size() == need {
								let kind = if qword { SseMovKind::Low64ZeroHigh } else { SseMovKind::Low32ZeroHigh };
								return FastOp::SseMovRM { kind, dst, seg, base, idx, scale_shift, disp };
							}
						}
					}
					(OpKind::Memory, OpKind::Register) => {
						if let (Some(src), Some((seg, base, idx, scale_shift, disp))) = (xmm_fast(ins.op_register(1)), mem_fast(ins)) {
							let need = if qword { 8 } else { 4 };
							if seg as usize != CS && ins.memory_size().size() == need {
								let kind = if qword { SseMovKind::Low64ZeroHigh } else { SseMovKind::Low32ZeroHigh };
								return FastOp::SseMovMR { kind, src, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
				return FastOp::Generic;
			}
			let mem_bytes = match m {
				Movss => 4,
				Movsd | Movlps | Movlpd | Movhps | Movhpd => 8,
				_ => 16,
			};
			let kind_rr = match m {
				Movaps | Movapd | Movdqa => Some(SseMovKind::Full128Aligned),
				Movups | Movupd | Movdqu => Some(SseMovKind::Full128Unaligned),
				Movss => Some(SseMovKind::Low32KeepHigh),
				Movsd => Some(SseMovKind::Low64KeepHigh),
				Movhlps => Some(SseMovKind::HighToLow64),
				Movlhps => Some(SseMovKind::LowToHigh64),
				_ => None,
			};
			let kind_mem = match m {
				Movaps | Movapd | Movdqa | Movntdq | Movntps | Movntpd | Movntdqa => SseMovKind::Full128Aligned,
				Movups | Movupd | Movdqu | Lddqu => SseMovKind::Full128Unaligned,
				Movss => SseMovKind::Low32ZeroHigh,
				Movsd => SseMovKind::Low64ZeroHigh,
				Movlps | Movlpd => SseMovKind::Low64KeepHigh,
				Movhps | Movhpd => SseMovKind::High64KeepLow,
				_ => return FastOp::Generic,
			};
			match (k0, k1) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some(kind), Some(dst), Some(src)) = (kind_rr, xmm_fast(ins.op_register(0)), xmm_fast(ins.op_register(1))) {
						return FastOp::SseMovRR { kind, dst, src };
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some(dst), Some((seg, base, idx, scale_shift, disp))) = (xmm_fast(ins.op_register(0)), mem_fast(ins)) {
						if ins.memory_size().size() == mem_bytes {
							return FastOp::SseMovRM { kind: kind_mem, dst, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some(src), Some((seg, base, idx, scale_shift, disp))) = (xmm_fast(ins.op_register(1)), mem_fast(ins)) {
						if seg as usize != CS && ins.memory_size().size() == mem_bytes {
							return FastOp::SseMovMR { kind: kind_mem, src, seg, base, idx, scale_shift, disp };
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Pxor | Xorps | Xorpd | Por | Orps | Orpd | Pand | Andps | Andpd | Pandn | Andnps | Andnpd
		| Pcmpeqb | Pcmpeqw | Pcmpeqd | Pcmpeqq | Paddb | Paddw | Paddd | Paddq | Psubb | Psubw
		| Psubd | Psubq | Punpcklbw | Punpcklwd | Punpckldq | Unpcklps | Punpcklqdq | Unpcklpd
		| Punpckhbw | Punpckhwd | Punpckhdq | Unpckhps | Punpckhqdq | Unpckhpd
			if ins.encoding() == EncodingKind::Legacy && ins.op_count() == 2 =>
		{
			if let (Some(op), Some(dst)) = (sse_bin_op(m), xmm_fast(ins.op_register(0))) {
				match ins.op_kind(1) {
					OpKind::Register => {
						if let Some(src) = xmm_fast(ins.op_register(1)) {
							return FastOp::SseBinRR { op, dst, src };
						}
					}
					OpKind::Memory => {
						if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
							if ins.memory_size().size() == 16 {
								return FastOp::SseBinRM { op, dst, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
			}
			FastOp::Generic
		}
		Pshufd if ins.encoding() == EncodingKind::Legacy && ins.op_count() == 3 && is_imm(ins.op_kind(2)) => {
			if let Some(dst) = xmm_fast(ins.op_register(0)) {
				let imm = ins.immediate(2) as u8;
				match ins.op_kind(1) {
					OpKind::Register => {
						if let Some(src) = xmm_fast(ins.op_register(1)) {
							return FastOp::SsePshufdRR { dst, src, imm };
						}
					}
					OpKind::Memory => {
						if let Some((seg, base, idx, scale_shift, disp)) = mem_fast(ins) {
							if ins.memory_size().size() == 16 {
								return FastOp::SsePshufdRM { dst, imm, seg, base, idx, scale_shift, disp };
							}
						}
					}
					_ => {}
				}
			}
			FastOp::Generic
		}
		Pslldq | Psrldq if ins.encoding() == EncodingKind::Legacy && ins.op_count() == 2 && is_imm(ins.op_kind(1)) => {
			if let Some(dst) = xmm_fast(ins.op_register(0)) {
				return FastOp::SseShiftImm { right: m == Psrldq, dst, imm: ins.immediate(1) as u8 };
			}
			FastOp::Generic
		}
		Pmovmskb | Movmskps | Movmskpd if ins.encoding() == EncodingKind::Legacy && ins.op_count() == 2 => {
			if let (Some((dst, w)), Some(src)) = (gpr_fast(ins.op_register(0)), xmm_fast(ins.op_register(1))) {
				if dst < 16 && matches!(w, Width::W32 | Width::W64) {
					let kind = match m {
						Pmovmskb => 0,
						Movmskps => 1,
						_ => 2,
					};
					return FastOp::SseMovmsk { kind, dst, src };
				}
			}
			FastOp::Generic
		}
		Vzeroupper | Vzeroall if ins.encoding() == EncodingKind::VEX => FastOp::Vzero { all: m == Vzeroall },
		Vmovaps | Vmovapd | Vmovdqa | Vmovups | Vmovupd | Vmovdqu | Vlddqu | Vmovntps | Vmovntpd | Vmovntdq
		| Vmovntdqa
			if ins.encoding() == EncodingKind::VEX && ins.op_count() == 2 =>
		{
			let aligned = matches!(m, Vmovaps | Vmovapd | Vmovdqa | Vmovntps | Vmovntpd | Vmovntdq | Vmovntdqa);
			match (ins.op_kind(0), ins.op_kind(1)) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some((dst, w0)), Some((src, w1))) = (xmm_or_ymm_fast(ins.op_register(0)), xmm_or_ymm_fast(ins.op_register(1))) {
						if w0 == w1 {
							return FastOp::VexMovRR { wide: w0, dst, src };
						}
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some((dst, wide)), Some((seg, base, idx, scale_shift, disp))) = (xmm_or_ymm_fast(ins.op_register(0)), mem_fast(ins)) {
						let need = if wide { 32 } else { 16 };
						if ins.memory_size().size() == need {
							return FastOp::VexMovRM { aligned, wide, dst, seg, base, idx, scale_shift, disp };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((src, wide)), Some((seg, base, idx, scale_shift, disp))) = (xmm_or_ymm_fast(ins.op_register(1)), mem_fast(ins)) {
						let need = if wide { 32 } else { 16 };
						if seg as usize != CS && ins.memory_size().size() == need {
							return FastOp::VexMovMR { aligned, wide, src, seg, base, idx, scale_shift, disp };
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Vpxor | Vxorps | Vxorpd | Vpor | Vorps | Vorpd | Vpand | Vandps | Vandpd | Vpandn | Vandnps | Vandnpd
		| Vpcmpeqb | Vpcmpeqw | Vpcmpeqd | Vpcmpeqq | Vpaddb | Vpaddw | Vpaddd | Vpaddq | Vpsubb | Vpsubw
		| Vpsubd | Vpsubq | Vpunpcklbw | Vpunpcklwd | Vpunpckldq | Vunpcklps | Vpunpcklqdq | Vunpcklpd
		| Vpunpckhbw | Vpunpckhwd | Vpunpckhdq | Vunpckhps | Vpunpckhqdq | Vunpckhpd
			if ins.encoding() == EncodingKind::VEX && ins.op_count() == 3 =>
		{
			if let (Some(op), Some((dst, w0)), Some((src1, w1)), Some((src2, w2))) = (
				sse_bin_op(m),
				xmm_or_ymm_fast(ins.op_register(0)),
				xmm_or_ymm_fast(ins.op_register(1)),
				xmm_or_ymm_fast(ins.op_register(2)),
			) {
				if w0 == w1 && w0 == w2 {
					return FastOp::VexBinRR { op, wide: w0, dst, src1, src2 };
				}
			}
			FastOp::Generic
		}
		_ => {
			if may_touch_seg(ins) { FastOp::GenericSys } else { FastOp::Generic }
		}
	}
}

#[inline(always)]
fn gget_cpu(cpu: &Cpu, idx: u8, w: Width) -> u64 {
	match w {
		Width::W8 => {
			if idx < 16 {
				cpu.gpr[(idx & 15) as usize] & 0xFF
			} else {
				(cpu.gpr[(idx & 3) as usize] >> 8) & 0xFF
			}
		}
		Width::W16 => cpu.gpr[(idx & 15) as usize] & 0xFFFF,
		Width::W32 => cpu.gpr[(idx & 15) as usize] & 0xFFFF_FFFF,
		Width::W64 => cpu.gpr[(idx & 15) as usize],
	}
}

#[inline(always)]
fn gset_cpu(cpu: &mut Cpu, idx: u8, w: Width, v: u64) {
	match w {
		Width::W8 => {
			if idx < 16 {
				let r = &mut cpu.gpr[(idx & 15) as usize];
				*r = (*r & !0xFF) | (v & 0xFF);
			} else {
				let r = &mut cpu.gpr[(idx & 3) as usize];
				*r = (*r & !0xFF00) | ((v & 0xFF) << 8);
			}
		}
		Width::W16 => {
			let r = &mut cpu.gpr[(idx & 15) as usize];
			*r = (*r & !0xFFFF) | (v & 0xFFFF);
		}
		Width::W32 => cpu.gpr[(idx & 15) as usize] = v & 0xFFFF_FFFF,
		Width::W64 => cpu.gpr[(idx & 15) as usize] = v,
	}
}

#[inline(always)]
fn ea_fast(cpu: &Cpu, base: u8, idx: u8, scale_shift: u8, disp: u64, asz: u32) -> u64 {
	let mut a = disp;
	if base < 16 {
		a = a.wrapping_add(cpu.gpr[base as usize]);
	}
	if idx < 16 {
		a = a.wrapping_add(cpu.gpr[idx as usize] << (scale_shift & 3));
	}
	if asz == 64 { a } else { a & ((1u64 << asz) - 1) }
}

#[inline(always)]
fn linear_fast(cpu: &Cpu, seg: u8, off: u64, size: u64) -> Result<u64, Fault> {
	let seg = (seg as usize).min(GS);
	if cpu.mode == Mode::Bits64 {
		let base = if seg >= FS { cpu.seg[seg].base } else { 0 };
		let a = base.wrapping_add(off);
		let end = a.wrapping_add(size.saturating_sub(1));
		if ((a.wrapping_add(1u64 << 47)) | (end.wrapping_add(1u64 << 47))) >> 48 == 0 {
			return Ok(a);
		}
		return Err(fault(if seg == SS { vector::SS } else { vector::GP }));
	}
	if (cpu.flat_segs_mask & (1u8 << seg)) != 0 {
		let end = off.wrapping_add(size.saturating_sub(1));
		if end <= 0xFFFF_FFFF && end >= off {
			return Ok(off);
		}
		return Err(fault(if seg == SS { vector::SS } else { vector::GP }));
	}
	linear_slow_cpu(cpu, seg, off, size)
}

#[cold]
#[inline(never)]
fn linear_slow_cpu(cpu: &Cpu, seg: usize, off: u64, size: u64) -> Result<u64, Fault> {
	let sf = if seg == SS { vector::SS } else { vector::GP };
	let s = &cpu.seg[seg];
	let attr = cpu.sys.seg_attr[seg];
	if cpu.sys.protected() && cpu.rflags & crate::system::FLAG_VM == 0 && attr & ATTR_P == 0 {
		return Err(fault(sf));
	}
	let end = off.checked_add(size.max(1) - 1).ok_or_else(|| fault(sf))?;
	if attr & 0x1C == 0x14 {
		let upper = if s.big { 0xFFFF_FFFFu64 } else { 0xFFFFu64 };
		if off <= s.limit as u64 || end > upper {
			return Err(fault(sf));
		}
	} else if end > s.limit as u64 {
		return Err(fault(sf));
	}
	Ok(s.base.wrapping_add(off) & 0xFFFF_FFFF)
}

#[inline(always)]
fn xlate_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, acc: Access) -> Result<u64, Fault> {
	let cpl = cpu.sys.cpl;
	if cpu.sys.cr4 & CR4_SMAP == 0 {
		return cpu.sys.translate(bus, lin, acc, cpl);
	}
	xlate_smap_cpu(cpu, bus, lin, acc, cpl)
}

#[cold]
#[inline(never)]
fn xlate_smap_cpu<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, acc: Access, cpl: u8) -> Result<u64, Fault> {
	cpu.sys.smap_ok = cpu.rflags & FLAG_AC != 0 && !(cpu.sys.supervisor && cpl == 3);
	let r = cpu.sys.translate(bus, lin, acc, cpl);
	cpu.sys.smap_ok = true;
	r
}

#[inline(always)]
fn read_mem_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, size: usize) -> Result<u64, Fault> {
	let mut b = [0u8; 8];
	if cpu.sys.cr0 & CR0_PG != 0 {
		if (lin & 0xFFF) + size as u64 <= 0x1000 {
			let pa = xlate_fast(cpu, bus, lin, Access::Read)?;
			bus.read(pa, &mut b[..size]);
		} else {
			read_mem_cross(cpu, bus, lin, &mut b[..size])?;
		}
	} else if !bus.read(lin, &mut b[..size]) {
		return Err(fault(vector::PF));
	}
	Ok(u64::from_le_bytes(b))
}

#[cold]
#[inline(never)]
fn read_mem_cross<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, out: &mut [u8]) -> Result<(), Fault> {
	let first = 0x1000 - (lin & 0xFFF) as usize;
	let p0 = xlate_fast(cpu, bus, lin, Access::Read)?;
	let p1 = xlate_fast(cpu, bus, lin.wrapping_add(first as u64), Access::Read)?;
	bus.read(p0, &mut out[..first]);
	bus.read(p1, &mut out[first..]);
	Ok(())
}

#[inline(always)]
fn write_mem_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, size: usize, v: u64) -> Result<(), Fault> {
	let bytes = v.to_le_bytes();
	let data = &bytes[..size];
	if cpu.sys.cr0 & CR0_PG != 0 {
		if (lin & 0xFFF) + size as u64 <= 0x1000 {
			let pa = xlate_fast(cpu, bus, lin, Access::Write)?;
			bus.write(pa, data);
			return Ok(());
		}
		return write_mem_cross(cpu, bus, lin, data);
	}
	if bus.write(lin, data) { Ok(()) } else { Err(fault(vector::PF)) }
}

#[cold]
#[inline(never)]
fn write_mem_cross<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, data: &[u8]) -> Result<(), Fault> {
	let first = 0x1000 - (lin & 0xFFF) as usize;
	let p0 = xlate_fast(cpu, bus, lin, Access::Write)?;
	let p1 = xlate_fast(cpu, bus, lin.wrapping_add(first as u64), Access::Write)?;
	bus.write(p0, &data[..first]);
	bus.write(p1, &data[first..]);
	Ok(())
}

#[inline(always)]
fn branch_ok(cpu: &Cpu, target: u64) -> Result<(), Fault> {
	if cpu.mode == Mode::Bits64 {
		if !canonical(target) {
			return Err(fault(vector::GP));
		}
	} else if target > cpu.seg[CS].limit as u64 {
		return Err(fault(vector::GP));
	}
	Ok(())
}

#[inline(always)]
fn alu_compute(op: AluOp, a: u64, b: u64, cf_in: u64, w: Width) -> (u64, u64) {
	let bits = WIDTH_BITS[w as usize];
	match op {
		AluOp::Add => add(a, b, 0, bits),
		AluOp::Sub | AluOp::Cmp => sub(a, b, 0, bits),
		AluOp::And | AluOp::Test => {
			let r = a & b;
			(r, logic(r, bits))
		}
		AluOp::Or => {
			let r = a | b;
			(r, logic(r, bits))
		}
		AluOp::Xor => {
			let r = a ^ b;
			(r, logic(r, bits))
		}
		AluOp::Adc => add(a, b, cf_in, bits),
		AluOp::Sbb => sub(a, b, cf_in, bits),
	}
}

#[inline(always)]
fn shift_compute(op: ShiftOp, v: u64, cnt: u64, w: Width) -> (u64, u64, u64) {
	let bits = WIDTH_BITS[w as usize];
	let m = WIDTH_MASK[w as usize];
	let msb = |x: u64| (x >> (bits - 1)) & 1;
	match op {
		ShiftOp::Shl => {
			let r = (v << cnt) & m;
			let cf = if cnt <= bits as u64 { (v >> (bits - cnt as u32)) & 1 } else { 0 };
			(r, ARITH, szp(r, bits) | cf * CF | (msb(r) ^ cf) * OF)
		}
		ShiftOp::Shr => {
			let r = if cnt >= bits as u64 { 0 } else { v >> cnt };
			let cf = if cnt - 1 >= 64 { 0 } else { (v >> (cnt - 1)) & 1 };
			(r, ARITH, szp(r, bits) | cf * CF | msb(v) * OF)
		}
		ShiftOp::Sar => {
			let sv = sext(v, bits);
			let r = ((sv >> cnt.min(63)) as u64) & m;
			let cf = ((sv >> (cnt - 1).min(63)) as u64) & 1;
			(r, ARITH, szp(r, bits) | cf * CF)
		}
		ShiftOp::Rol => {
			let c = (cnt % bits as u64) as u32;
			let r = if c == 0 { v } else { ((v << c) | (v >> (bits - c))) & m };
			let cf = r & 1;
			(r, CF | OF, cf * CF | (msb(r) ^ cf) * OF)
		}
		ShiftOp::Ror => {
			let c = (cnt % bits as u64) as u32;
			let r = if c == 0 { v } else { ((v >> c) | (v << (bits - c))) & m };
			let cf = msb(r);
			(r, CF | OF, cf * CF | (cf ^ ((r >> (bits - 2)) & 1)) * OF)
		}
	}
}

#[inline(always)]
fn stack_width(cpu: &Cpu) -> Width {
	if cpu.mode == Mode::Bits64 {
		Width::W64
	} else if cpu.seg[SS].big {
		Width::W32
	} else {
		Width::W16
	}
}

#[inline(always)]
fn cond_fast(rflags: u64, cc: u8) -> bool {
	let cf = rflags & CF != 0;
	let zf = rflags & ZF != 0;
	let sf = rflags & SF != 0;
	let of = rflags & OF != 0;
	let pf = rflags & PF != 0;
	// ConditionCode discriminants in iced-x86: None=0, o=1..g=16
	match cc {
		1 => of,
		2 => !of,
		3 => cf,
		4 => !cf,
		5 => zf,
		6 => !zf,
		7 => cf || zf,
		8 => !cf && !zf,
		9 => sf,
		10 => !sf,
		11 => pf,
		12 => !pf,
		13 => sf != of,
		14 => sf == of,
		15 => zf || sf != of,
		16 => !zf && sf == of,
		_ => true,
	}
}

#[cold]
#[inline(never)]
fn gp0_fault(cpu: &mut Cpu) -> Result<(), Fault> {
	cpu.sys.error = Some(0);
	Err(fault(vector::GP))
}

#[inline(always)]
fn check_sse_ready(cpu: &Cpu) -> Result<(), Fault> {
	if (cpu.sys.cr0 & (CR0_EM | CR0_TS)) != 0 || (cpu.sys.cr4 & CR4_OSFXSR) == 0 {
		return check_sse_fault(cpu);
	}
	Ok(())
}

#[cold]
#[inline(never)]
fn check_sse_fault(cpu: &Cpu) -> Result<(), Fault> {
	if cpu.sys.cr0 & CR0_EM != 0 || cpu.sys.cr4 & CR4_OSFXSR == 0 {
		Err(fault(vector::UD))
	} else {
		Err(fault(vector::NM))
	}
}

#[inline(always)]
fn check_avx_ready(cpu: &Cpu) -> Result<(), Fault> {
	if (cpu.sys.cr0 & (CR0_EM | CR0_TS)) != 0
		|| (cpu.sys.cr4 & CR4_OSXSAVE) == 0
		|| (cpu.sys.xcr0 & 6) != 6
	{
		return check_avx_fault(cpu);
	}
	Ok(())
}

#[cold]
#[inline(never)]
fn check_avx_fault(cpu: &Cpu) -> Result<(), Fault> {
	if cpu.sys.cr0 & CR0_EM != 0 || (cpu.sys.cr4 & CR4_OSXSAVE) == 0 || (cpu.sys.xcr0 & 6) != 6 {
		Err(fault(vector::UD))
	} else {
		Err(fault(vector::NM))
	}
}

#[inline(always)]
fn check_sse_align(cpu: &mut Cpu, lin: u64) -> Result<(), Fault> {
	if (lin & 15) != 0 && !(cpu.amd && (cpu.fpu.mxcsr & MXCSR_MM) != 0) {
		return gp0_fault(cpu);
	}
	Ok(())
}

#[inline(always)]
fn read_mem128_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64) -> Result<u128, Fault> {
	let mut b = [0u8; 16];
	if cpu.sys.cr0 & CR0_PG != 0 {
		if (lin & 0xFFF) <= 0xFF0 {
			let pa = xlate_fast(cpu, bus, lin, Access::Read)?;
			bus.read(pa, &mut b);
		} else {
			read_mem_cross(cpu, bus, lin, &mut b)?;
		}
	} else if !bus.read(lin, &mut b) {
		return Err(fault(vector::PF));
	}
	Ok(u128::from_le_bytes(b))
}

#[inline(always)]
fn write_mem128_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, v: u128) -> Result<(), Fault> {
	let bytes = v.to_le_bytes();
	if cpu.sys.cr0 & CR0_PG != 0 {
		if (lin & 0xFFF) <= 0xFF0 {
			let pa = xlate_fast(cpu, bus, lin, Access::Write)?;
			bus.write(pa, &bytes);
			return Ok(());
		}
		return write_mem_cross(cpu, bus, lin, &bytes);
	}
	if bus.write(lin, &bytes) { Ok(()) } else { Err(fault(vector::PF)) }
}

#[inline(always)]
fn read_mem256_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64) -> Result<[u128; 2], Fault> {
	let mut b = [0u8; 32];
	if cpu.sys.cr0 & CR0_PG != 0 {
		if (lin & 0xFFF) <= 0xFE0 {
			let pa = xlate_fast(cpu, bus, lin, Access::Read)?;
			bus.read(pa, &mut b);
		} else {
			read_mem_cross(cpu, bus, lin, &mut b)?;
		}
	} else if !bus.read(lin, &mut b) {
		return Err(fault(vector::PF));
	}
	Ok([
		u128::from_le_bytes(b[..16].try_into().unwrap()),
		u128::from_le_bytes(b[16..].try_into().unwrap()),
	])
}

#[inline(always)]
fn write_mem256_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, lin: u64, v: [u128; 2]) -> Result<(), Fault> {
	let mut bytes = [0u8; 32];
	bytes[..16].copy_from_slice(&v[0].to_le_bytes());
	bytes[16..].copy_from_slice(&v[1].to_le_bytes());
	if cpu.sys.cr0 & CR0_PG != 0 {
		if (lin & 0xFFF) <= 0xFE0 {
			let pa = xlate_fast(cpu, bus, lin, Access::Write)?;
			bus.write(pa, &bytes);
			return Ok(());
		}
		return write_mem_cross(cpu, bus, lin, &bytes);
	}
	if bus.write(lin, &bytes) { Ok(()) } else { Err(fault(vector::PF)) }
}

#[inline(always)]
fn sse_bin_eval(op: SseBinOp, a: u128, b: u128) -> u128 {
	match op {
		SseBinOp::Xor => a ^ b,
		SseBinOp::Or => a | b,
		SseBinOp::And => a & b,
		SseBinOp::Andn => !a & b,
		SseBinOp::Pcmpeqb => {
			let ab = a.to_le_bytes();
			let bb = b.to_le_bytes();
			let mut r = [0u8; 16];
			for i in 0..16 {
				r[i] = if ab[i] == bb[i] { 0xFF } else { 0 };
			}
			u128::from_le_bytes(r)
		}
		SseBinOp::Pcmpeqw => {
			let mut r = 0u128;
			for i in 0..8 {
				let sh = i * 16;
				if ((a >> sh) as u16) == ((b >> sh) as u16) {
					r |= 0xFFFFu128 << sh;
				}
			}
			r
		}
		SseBinOp::Pcmpeqd => {
			let mut r = 0u128;
			for i in 0..4 {
				let sh = i * 32;
				if ((a >> sh) as u32) == ((b >> sh) as u32) {
					r |= 0xFFFF_FFFFu128 << sh;
				}
			}
			r
		}
		SseBinOp::Pcmpeqq => {
			let lo = if (a as u64) == (b as u64) { u64::MAX as u128 } else { 0 };
			let hi = if ((a >> 64) as u64) == ((b >> 64) as u64) { (u64::MAX as u128) << 64 } else { 0 };
			lo | hi
		}
		SseBinOp::Paddb | SseBinOp::Psubb => {
			let ab = a.to_le_bytes();
			let bb = b.to_le_bytes();
			let mut r = [0u8; 16];
			if op == SseBinOp::Paddb {
				for i in 0..16 {
					r[i] = ab[i].wrapping_add(bb[i]);
				}
			} else {
				for i in 0..16 {
					r[i] = ab[i].wrapping_sub(bb[i]);
				}
			}
			u128::from_le_bytes(r)
		}
		SseBinOp::Paddw | SseBinOp::Psubw => {
			let mut r = 0u128;
			for i in 0..8 {
				let sh = i * 16;
				let av = (a >> sh) as u16;
				let bv = (b >> sh) as u16;
				let rv = if op == SseBinOp::Paddw { av.wrapping_add(bv) } else { av.wrapping_sub(bv) };
				r |= (rv as u128) << sh;
			}
			r
		}
		SseBinOp::Paddd | SseBinOp::Psubd => {
			let mut r = 0u128;
			for i in 0..4 {
				let sh = i * 32;
				let av = (a >> sh) as u32;
				let bv = (b >> sh) as u32;
				let rv = if op == SseBinOp::Paddd { av.wrapping_add(bv) } else { av.wrapping_sub(bv) };
				r |= (rv as u128) << sh;
			}
			r
		}
		SseBinOp::Paddq | SseBinOp::Psubq => {
			let (a0, a1) = (a as u64, (a >> 64) as u64);
			let (b0, b1) = (b as u64, (b >> 64) as u64);
			let (r0, r1) = if op == SseBinOp::Paddq {
				(a0.wrapping_add(b0), a1.wrapping_add(b1))
			} else {
				(a0.wrapping_sub(b0), a1.wrapping_sub(b1))
			};
			(r0 as u128) | ((r1 as u128) << 64)
		}
		SseBinOp::Punpcklbw | SseBinOp::Punpckhbw => {
			let ab = a.to_le_bytes();
			let bb = b.to_le_bytes();
			let base = if op == SseBinOp::Punpckhbw { 8 } else { 0 };
			let mut r = [0u8; 16];
			for i in 0..8 {
				r[2 * i] = ab[base + i];
				r[2 * i + 1] = bb[base + i];
			}
			u128::from_le_bytes(r)
		}
		SseBinOp::Punpcklwd | SseBinOp::Punpckhwd => {
			let base = if op == SseBinOp::Punpckhwd { 4 } else { 0 };
			let mut r = 0u128;
			for i in 0..4 {
				let sh = (base + i) * 16;
				r |= (((a >> sh) as u16) as u128) << (i * 32);
				r |= (((b >> sh) as u16) as u128) << (i * 32 + 16);
			}
			r
		}
		SseBinOp::Punpckldq | SseBinOp::Punpckhdq => {
			let base = if op == SseBinOp::Punpckhdq { 2 } else { 0 };
			let mut r = 0u128;
			for i in 0..2 {
				let sh = (base + i) * 32;
				r |= (((a >> sh) as u32) as u128) << (i * 64);
				r |= (((b >> sh) as u32) as u128) << (i * 64 + 32);
			}
			r
		}
		SseBinOp::Punpcklqdq => (a as u64 as u128) | ((b as u64 as u128) << 64),
		SseBinOp::Punpckhqdq => (a >> 64) | (b & !0xFFFF_FFFF_FFFF_FFFFu128),
	}
}

#[inline(always)]
fn pshufd_eval(v: u128, imm: u8) -> u128 {
	let mut r = 0u128;
	for i in 0..4 {
		let idx = ((imm >> (2 * i)) & 3) * 32;
		r |= (((v >> idx) as u32) as u128) << (i * 32);
	}
	r
}

#[cold]
#[inline(never)]
fn cli_sti_slow(cpu: &mut Cpu, sti: bool, next: u64) -> Result<(), Fault> {
	let prot = cpu.sys.protected();
	let v86 = cpu.rflags & FLAG_VM != 0;
	let iopl = ((cpu.rflags >> 12) & 3) as u8;
	let cpl = cpu.sys.cpl;
	let vme = cpu.sys.cr4 & crate::system::CR4_VME != 0;
	let pvi = cpu.sys.cr4 & crate::system::CR4_PVI != 0;
	if v86 && iopl < 3 {
		if !vme {
			return gp0_fault(cpu);
		}
		if !sti {
			cpu.rflags &= !crate::system::FLAG_VIF;
		} else {
			if cpu.rflags & (crate::system::FLAG_VIP | TF) != 0 {
				return gp0_fault(cpu);
			}
			cpu.rflags |= crate::system::FLAG_VIF;
		}
		cpu.rip = next;
		return Ok(());
	}
	if prot && !v86 && cpl > iopl {
		if cpl == 3 && pvi {
			if !sti {
				cpu.rflags &= !crate::system::FLAG_VIF;
			} else {
				if cpu.rflags & crate::system::FLAG_VIP != 0 {
					return gp0_fault(cpu);
				}
				cpu.rflags |= crate::system::FLAG_VIF;
			}
			cpu.rip = next;
			return Ok(());
		}
		return gp0_fault(cpu);
	}
	if !sti {
		cpu.rflags &= !IF;
	} else {
		if cpu.rflags & IF == 0 {
			cpu.sys.inhibit = true;
		}
		cpu.rflags |= IF;
	}
	cpu.rip = next;
	Ok(())
}

#[cold]
#[inline(never)]
fn pushf_v86_slow<B: Bus>(cpu: &mut Cpu, bus: &mut B, size: u8, next: u64) -> Result<(), Fault> {
	let iopl = ((cpu.rflags >> 12) & 3) as u8;
	let v = if iopl < 3 {
		if cpu.sys.cr4 & crate::system::CR4_VME == 0 || size != 2 {
			return gp0_fault(cpu);
		}
		let mut v = (cpu.rflags & 0xFFFF) | 2;
		v = (v & !IF) | IOPL_MASK | if cpu.rflags & crate::system::FLAG_VIF != 0 { IF } else { 0 };
		v
	} else {
		(cpu.rflags & !(FLAG_VM | FLAG_RF) & 0x003F_FFFF) | 2
	};
	let sb = stack_width(cpu);
	let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
	let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
	write_mem_fast(cpu, bus, lin, size as usize, v)?;
	gset_cpu(cpu, RSP as u8, sb, sp);
	cpu.rip = next;
	Ok(())
}

#[cold]
#[inline(never)]
fn popf_v86_slow<B: Bus>(cpu: &mut Cpu, bus: &mut B, size: u8, next: u64) -> Result<(), Fault> {
	let iopl = ((cpu.rflags >> 12) & 3) as u8;
	let sb = stack_width(cpu);
	let sp = gget_cpu(cpu, RSP as u8, sb);
	if iopl < 3 {
		if cpu.sys.cr4 & crate::system::CR4_VME == 0 || size != 2 {
			return gp0_fault(cpu);
		}
		let lin = linear_fast(cpu, SS as u8, sp, 2)?;
		let v = read_mem_fast(cpu, bus, lin, 2)?;
		if (v & TF != 0) || ((cpu.rflags & crate::system::FLAG_VIP != 0) && (v & IF != 0)) {
			return gp0_fault(cpu);
		}
		gset_cpu(cpu, RSP as u8, sb, sp.wrapping_add(2) & WIDTH_MASK[sb as usize]);
		let msk = CF | PF | AF | ZF | SF | DF | OF | FLAG_NT;
		let vif = if v & IF != 0 { crate::system::FLAG_VIF } else { 0 };
		cpu.rflags = (cpu.rflags & !(msk | crate::system::FLAG_VIF)) | (v & msk) | vif | 2;
		cpu.rip = next;
		return Ok(());
	}
	let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
	let v = read_mem_fast(cpu, bus, lin, size as usize)?;
	gset_cpu(cpu, RSP as u8, sb, sp.wrapping_add(size as u64) & WIDTH_MASK[sb as usize]);
	let mut msk = CF | PF | AF | ZF | SF | TF | DF | OF | FLAG_NT | IF;
	if size >= 4 {
		msk |= FLAG_AC | FLAG_ID;
	}
	cpu.rflags = (cpu.rflags & !msk) | (v & msk) | 2;
	if size >= 4 {
		cpu.rflags &= !FLAG_RF;
	}
	cpu.rip = next;
	Ok(())
}

#[inline(never)]
fn div_r_exec(cpu: &mut Cpu, signed: bool, src: u8, w: Width, next: u64) -> Result<(), Fault> {
	let bits = WIDTH_BITS[w as usize];
	let mk = WIDTH_MASK[w as usize];
	let s = gget_cpu(cpu, src, w);
	if s == 0 {
		return Err(fault(vector::DE));
	}
	let (nlo, nhi) = if w == Width::W8 {
		(gget_cpu(cpu, RAX as u8, Width::W8), (cpu.gpr[RAX] >> 8) & 0xFF)
	} else {
		(gget_cpu(cpu, RAX as u8, w), gget_cpu(cpu, RDX as u8, w))
	};
	let n = ((nhi as u128) << bits) | nlo as u128;
	let (q, r) = if !signed {
		let q = n / s as u128;
		if q > mk as u128 {
			return Err(fault(vector::DE));
		}
		(q as u64, (n % s as u128) as u64)
	} else {
		let sh = 128 - 2 * bits;
		let sn = ((n << sh) as i128) >> sh;
		let sd = sext(s, bits) as i128;
		let q = sn.checked_div(sd).ok_or(fault(vector::DE))?;
		let lim = 1i128 << (bits - 1);
		if q >= lim || q < -lim {
			return Err(fault(vector::DE));
		}
		((q as u64) & mk, ((sn % sd) as u64) & mk)
	};
	if w == Width::W8 {
		gset_cpu(cpu, RAX as u8, Width::W16, (r << 8) | q);
	} else {
		gset_cpu(cpu, RAX as u8, w, q);
		gset_cpu(cpu, RDX as u8, w, r);
	}
	cpu.rip = next;
	Ok(())
}

#[cold]
#[inline(never)]
fn cmpxchg_m_slow<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	lin: u64,
	size: usize,
	src: u8,
	w: Width,
	next: u64,
) -> Result<(), Fault> {
	let bits = WIDTH_BITS[w as usize];
	let acc = gget_cpu(cpu, RAX as u8, w);
	let d = read_mem_fast(cpu, bus, lin, size)?;
	let s = gget_cpu(cpu, src, w);
	let (_, f) = sub(acc, d, 0, bits);
	if acc == d {
		write_mem_fast(cpu, bus, lin, size, s)?;
	} else {
		write_mem_fast(cpu, bus, lin, size, d)?;
		gset_cpu(cpu, RAX as u8, w, d);
	}
	cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
	cpu.rip = next;
	Ok(())
}

#[cold]
#[inline(never)]
fn xadd_m_slow<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	lin: u64,
	size: usize,
	src: u8,
	w: Width,
	next: u64,
) -> Result<(), Fault> {
	let bits = WIDTH_BITS[w as usize];
	let d = read_mem_fast(cpu, bus, lin, size)?;
	let s = gget_cpu(cpu, src, w);
	let (r, f) = add(d, s, 0, bits);
	write_mem_fast(cpu, bus, lin, size, r)?;
	gset_cpu(cpu, src, w, d);
	cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
	cpu.rip = next;
	Ok(())
}

#[cold]
#[inline(never)]
fn alu_mr_slow<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	op: AluOp,
	lin: u64,
	size: usize,
	b: u64,
	cf: u64,
	w: Width,
	next: u64,
) -> Result<(), Fault> {
	let a = read_mem_fast(cpu, bus, lin, size)?;
	let (r, f) = alu_compute(op, a, b, cf, w);
	if !matches!(op, AluOp::Cmp | AluOp::Test) {
		write_mem_fast(cpu, bus, lin, size, r)?;
	}
	cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
	cpu.rip = next;
	Ok(())
}

#[cold]
#[inline(never)]
fn inc_dec_m_slow<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	inc: bool,
	lin: u64,
	size: usize,
	bits: u32,
	next: u64,
) -> Result<(), Fault> {
	let a = read_mem_fast(cpu, bus, lin, size)?;
	let (r, f) = if inc { add(a, 1, 0, bits) } else { sub(a, 1, 0, bits) };
	write_mem_fast(cpu, bus, lin, size, r)?;
	let m = ARITH & !CF;
	cpu.rflags = (cpu.rflags & !m) | (f & m);
	cpu.rip = next;
	Ok(())
}

#[inline(always)]
fn imul2_compute(a: u64, b: u64, w: Width) -> (u64, bool) {
	match w {
		Width::W16 => {
			let p = (a as i16 as i32) * (b as i16 as i32);
			let r = (p as u16) as u64;
			(r, p != (r as i16 as i32))
		}
		Width::W32 => {
			let p = (a as i32 as i64) * (b as i32 as i64);
			let r = (p as u32) as u64;
			(r, p != (r as i32 as i64))
		}
		_ => {
			let (p, ov) = (a as i64).overflowing_mul(b as i64);
			(p as u64, ov)
		}
	}
}

fn exec_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, fast: FastOp, asz: u32, next: u64) -> Result<(), Fault> {
	match fast {
		FastOp::AluRR { op, dst, src, w } => {
			let a = gget_cpu(cpu, dst, w);
			let b = gget_cpu(cpu, src, w);
			let (r, f) = alu_compute(op, a, b, cpu.rflags & CF, w);
			if !matches!(op, AluOp::Cmp | AluOp::Test) {
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluRI { op, dst, w, imm } => {
			let a = gget_cpu(cpu, dst, w);
			let (r, f) = alu_compute(op, a, imm, cpu.rflags & CF, w);
			if !matches!(op, AluOp::Cmp | AluOp::Test) {
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluRM { op, dst, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let b = read_mem_fast(cpu, bus, lin, size)?;
			let a = gget_cpu(cpu, dst, w);
			let (r, f) = alu_compute(op, a, b, cpu.rflags & CF, w);
			if !matches!(op, AluOp::Cmp | AluOp::Test) {
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluMR { op, src, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let b = gget_cpu(cpu, src, w);
			let cf = cpu.rflags & CF;
			if matches!(op, AluOp::Cmp | AluOp::Test) {
				let a = read_mem_fast(cpu, bus, lin, size)?;
				let (_, f) = alu_compute(op, a, b, cf, w);
				cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
				cpu.rip = next;
				return Ok(());
			}
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let a = u64::from_le_bytes(buf);
						let (r, f) = alu_compute(op, a, b, cf, w);
						bus.write(pa, &r.to_le_bytes()[..size]);
						cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			alu_mr_slow(cpu, bus, op, lin, size, b, cf, w, next)
		}
		FastOp::AluMI { op, w, seg, base, idx, scale_shift, disp, imm } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let b = (imm as i64 as u64) & WIDTH_MASK[w as usize];
			let cf = cpu.rflags & CF;
			if matches!(op, AluOp::Cmp | AluOp::Test) {
				let a = read_mem_fast(cpu, bus, lin, size)?;
				let (_, f) = alu_compute(op, a, b, cf, w);
				cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
				cpu.rip = next;
				return Ok(());
			}
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let a = u64::from_le_bytes(buf);
						let (r, f) = alu_compute(op, a, b, cf, w);
						bus.write(pa, &r.to_le_bytes()[..size]);
						cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			alu_mr_slow(cpu, bus, op, lin, size, b, cf, w, next)
		}
		FastOp::IncDecR { inc, dst, w } => {
			let bits = WIDTH_BITS[w as usize];
			let a = gget_cpu(cpu, dst, w);
			let (r, f) = if inc { add(a, 1, 0, bits) } else { sub(a, 1, 0, bits) };
			gset_cpu(cpu, dst, w, r);
			let m = ARITH & !CF;
			cpu.rflags = (cpu.rflags & !m) | (f & m);
			cpu.rip = next;
			Ok(())
		}
		FastOp::IncDecM { inc, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let bits = WIDTH_BITS[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let m = ARITH & !CF;
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let a = u64::from_le_bytes(buf);
						let (r, f) = if inc { add(a, 1, 0, bits) } else { sub(a, 1, 0, bits) };
						bus.write(pa, &r.to_le_bytes()[..size]);
						cpu.rflags = (cpu.rflags & !m) | (f & m);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			inc_dec_m_slow(cpu, bus, inc, lin, size, bits, next)
		}
		FastOp::NegNotR { neg, dst, w } => {
			let a = gget_cpu(cpu, dst, w);
			if neg {
				let (r, f) = sub(0, a, 0, WIDTH_BITS[w as usize]);
				gset_cpu(cpu, dst, w, r);
				cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			} else {
				gset_cpu(cpu, dst, w, !a & WIDTH_MASK[w as usize]);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovRR { dst, src, w } => {
			let v = gget_cpu(cpu, src, w);
			gset_cpu(cpu, dst, w, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovRI { dst, w, imm } => {
			gset_cpu(cpu, dst, w, imm);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovRM { dst, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size)?;
			gset_cpu(cpu, dst, w, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovMR { src, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let v = gget_cpu(cpu, src, w);
			write_mem_fast(cpu, bus, lin, size, v)?;
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovMI { w, seg, base, idx, scale_shift, disp, imm } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let v = (imm as i64 as u64) & WIDTH_MASK[w as usize];
			write_mem_fast(cpu, bus, lin, size, v)?;
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovzxRR { dst, src, dw, sw } => {
			let v = gget_cpu(cpu, src, sw);
			gset_cpu(cpu, dst, dw, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovzxRM { dst, dw, sw, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[sw as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size)?;
			gset_cpu(cpu, dst, dw, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovsxRR { dst, src, dw, sw } => {
			let v = sext(gget_cpu(cpu, src, sw), WIDTH_BITS[sw as usize]) as u64;
			gset_cpu(cpu, dst, dw, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovsxRM { dst, dw, sw, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[sw as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let v = sext(read_mem_fast(cpu, bus, lin, size)?, WIDTH_BITS[sw as usize]) as u64;
			gset_cpu(cpu, dst, dw, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::Lea { dst, w, base, idx, scale_shift, disp } => {
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			gset_cpu(cpu, dst, w, off);
			cpu.rip = next;
			Ok(())
		}
		FastOp::ShiftRI { op, dst, w, imm } => {
			let cnt = imm as u64;
			if cnt == 0 {
				if w == Width::W32 {
					cpu.gpr[(dst & 15) as usize] &= 0xFFFF_FFFF;
				}
			} else {
				let v = gget_cpu(cpu, dst, w);
				let (r, fmask, f) = shift_compute(op, v, cnt, w);
				gset_cpu(cpu, dst, w, r);
				cpu.rflags = (cpu.rflags & !fmask) | (f & fmask);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::ShiftRC { op, dst, w } => {
			let cnt = (cpu.gpr[RCX] & if w == Width::W64 { 0x3F } else { 0x1F }) as u64;
			if cnt == 0 {
				if w == Width::W32 {
					cpu.gpr[(dst & 15) as usize] &= 0xFFFF_FFFF;
				}
			} else {
				let v = gget_cpu(cpu, dst, w);
				let (r, fmask, f) = shift_compute(op, v, cnt, w);
				gset_cpu(cpu, dst, w, r);
				cpu.rflags = (cpu.rflags & !fmask) | (f & fmask);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::ShiftMI { op, w, seg, base, idx, scale_shift, disp, imm } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let cnt = imm as u64;
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let v = u64::from_le_bytes(buf) & WIDTH_MASK[w as usize];
						let (r, fmask, f) = shift_compute(op, v, cnt, w);
						bus.write(pa, &r.to_le_bytes()[..size]);
						cpu.rflags = (cpu.rflags & !fmask) | (f & fmask);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			let v = read_mem_fast(cpu, bus, lin, size)? & WIDTH_MASK[w as usize];
			let (r, fmask, f) = shift_compute(op, v, cnt, w);
			write_mem_fast(cpu, bus, lin, size, r)?;
			cpu.rflags = (cpu.rflags & !fmask) | (f & fmask);
			cpu.rip = next;
			Ok(())
		}
		FastOp::CmovRR { cc, dst, src, w } => {
			let v = gget_cpu(cpu, src, w);
			if cond_fast(cpu.rflags, cc) {
				gset_cpu(cpu, dst, w, v);
			} else if w == Width::W32 {
				cpu.gpr[(dst & 15) as usize] &= 0xFFFF_FFFF;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::CmovRM { cc, dst, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size)?;
			if cond_fast(cpu.rflags, cc) {
				gset_cpu(cpu, dst, w, v);
			} else if w == Width::W32 {
				cpu.gpr[(dst & 15) as usize] &= 0xFFFF_FFFF;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::SetccR { cc, dst } => {
			let v = cond_fast(cpu.rflags, cc) as u64;
			gset_cpu(cpu, dst, Width::W8, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SetccM { cc, seg, base, idx, scale_shift, disp } => {
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, 1)?;
			let v = cond_fast(cpu.rflags, cc) as u64;
			write_mem_fast(cpu, bus, lin, 1, v)?;
			cpu.rip = next;
			Ok(())
		}
		FastOp::XchgRR { dst, src, w } => {
			let a = gget_cpu(cpu, dst, w);
			let b = gget_cpu(cpu, src, w);
			gset_cpu(cpu, dst, w, b);
			gset_cpu(cpu, src, w, a);
			cpu.rip = next;
			Ok(())
		}
		FastOp::XaddRR { dst, src, w } => {
			let bits = WIDTH_BITS[w as usize];
			let d = gget_cpu(cpu, dst, w);
			let s = gget_cpu(cpu, src, w);
			let (r, f) = add(d, s, 0, bits);
			gset_cpu(cpu, src, w, d);
			gset_cpu(cpu, dst, w, r);
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::XaddMR { src, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let bits = WIDTH_BITS[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let d = u64::from_le_bytes(buf);
						let s = gget_cpu(cpu, src, w);
						let (r, f) = add(d, s, 0, bits);
						bus.write(pa, &r.to_le_bytes()[..size]);
						gset_cpu(cpu, src, w, d);
						cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			xadd_m_slow(cpu, bus, lin, size, src, w, next)
		}
		FastOp::CmpxchgRR { dst, src, w } => {
			let bits = WIDTH_BITS[w as usize];
			let acc = gget_cpu(cpu, RAX as u8, w);
			let d = gget_cpu(cpu, dst, w);
			let s = gget_cpu(cpu, src, w);
			let (_, f) = sub(acc, d, 0, bits);
			if acc == d {
				gset_cpu(cpu, dst, w, s);
			} else {
				gset_cpu(cpu, RAX as u8, w, d);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::CmpxchgMR { src, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let bits = WIDTH_BITS[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let acc = gget_cpu(cpu, RAX as u8, w);
						let d = u64::from_le_bytes(buf);
						let s = gget_cpu(cpu, src, w);
						let (_, f) = sub(acc, d, 0, bits);
						if acc == d {
							bus.write(pa, &s.to_le_bytes()[..size]);
						} else {
							bus.write(pa, &d.to_le_bytes()[..size]);
							gset_cpu(cpu, RAX as u8, w, d);
						}
						cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			cmpxchg_m_slow(cpu, bus, lin, size, src, w, next)
		}
		FastOp::ImulRR { dst, src, w } => {
			let a = gget_cpu(cpu, dst, w);
			let b = gget_cpu(cpu, src, w);
			let bits = WIDTH_BITS[w as usize];
			let (r, ov) = imul2_compute(a, b, w);
			gset_cpu(cpu, dst, w, r);
			let f = szp(r, bits) | if ov { CF | OF } else { 0 };
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::ImulRM { dst, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let b = read_mem_fast(cpu, bus, lin, size)?;
			let a = gget_cpu(cpu, dst, w);
			let bits = WIDTH_BITS[w as usize];
			let (r, ov) = imul2_compute(a, b, w);
			gset_cpu(cpu, dst, w, r);
			let f = szp(r, bits) | if ov { CF | OF } else { 0 };
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::ImulRRI { dst, src, w, imm } => {
			let a = gget_cpu(cpu, src, w);
			let b = imm as i64 as u64;
			let bits = WIDTH_BITS[w as usize];
			let (r, ov) = imul2_compute(a, b, w);
			gset_cpu(cpu, dst, w, r);
			let f = szp(r, bits) | if ov { CF | OF } else { 0 };
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::BtRR { op, dst, src, w } => {
			let bits = WIDTH_BITS[w as usize];
			let bit = gget_cpu(cpu, src, w) & (bits as u64 - 1);
			let v = gget_cpu(cpu, dst, w);
			let cf = (v >> bit) & 1;
			let r = match op {
				BtOp::Bt => v,
				BtOp::Bts => v | (1u64 << bit),
				BtOp::Btr => v & !(1u64 << bit),
				BtOp::Btc => v ^ (1u64 << bit),
			};
			if op != BtOp::Bt {
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rflags = (cpu.rflags & !CF) | (cf * CF);
			cpu.rip = next;
			Ok(())
		}
		FastOp::BtRI { op, dst, w, bit } => {
			let v = gget_cpu(cpu, dst, w);
			let cf = (v >> bit) & 1;
			let r = match op {
				BtOp::Bt => v,
				BtOp::Bts => v | (1u64 << bit),
				BtOp::Btr => v & !(1u64 << bit),
				BtOp::Btc => v ^ (1u64 << bit),
			};
			if op != BtOp::Bt {
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rflags = (cpu.rflags & !CF) | (cf * CF);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SignExtAcc { from_w, to_rax } => {
			if to_rax {
				let bits = WIDTH_BITS[from_w as usize];
				let v = sext(gget_cpu(cpu, RAX as u8, from_w), bits) as u64;
				let to_w = match from_w {
					Width::W8 => Width::W16,
					Width::W16 => Width::W32,
					_ => Width::W64,
				};
				gset_cpu(cpu, RAX as u8, to_w, v);
			} else {
				let bits = WIDTH_BITS[from_w as usize];
				let sign_bit = 1u64 << (bits - 1);
				let v = if (gget_cpu(cpu, RAX as u8, from_w) & sign_bit) != 0 { u64::MAX } else { 0 };
				gset_cpu(cpu, RDX as u8, from_w, v);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::BsfBsrRR { bsr, dst, src, w } => {
			let s = gget_cpu(cpu, src, w);
			if s == 0 {
				cpu.rflags |= ZF;
			} else {
				let r = if bsr { 63 - s.leading_zeros() } else { s.trailing_zeros() } as u64;
				cpu.rflags &= !ZF;
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::BswapR { dst, w } => {
			let v = gget_cpu(cpu, dst, w);
			let r = if w == Width::W64 { v.swap_bytes() } else { (v as u32).swap_bytes() as u64 };
			gset_cpu(cpu, dst, w, r);
			cpu.rip = next;
			Ok(())
		}
		FastOp::FlagMod { bit, set } => {
			if set {
				cpu.rflags |= bit;
			} else {
				cpu.rflags &= !bit;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::Jcc { cc, target } => {
			if cond_fast(cpu.rflags, cc) {
				branch_ok(cpu, target)?;
				cpu.rip = target;
			} else {
				cpu.rip = next;
			}
			Ok(())
		}
		FastOp::JmpRel { target } => {
			branch_ok(cpu, target)?;
			cpu.rip = target;
			Ok(())
		}
		FastOp::JmpIndR { reg, w } => {
			let target = gget_cpu(cpu, reg, w);
			branch_ok(cpu, target)?;
			cpu.rip = target;
			Ok(())
		}
		FastOp::JmpIndM { w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let target = read_mem_fast(cpu, bus, lin, size)?;
			branch_ok(cpu, target)?;
			cpu.rip = target;
			Ok(())
		}
		FastOp::CallRel { size, target } => {
			branch_ok(cpu, target)?;
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, next)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = target;
			Ok(())
		}
		FastOp::CallIndR { size, reg, w } => {
			let target = gget_cpu(cpu, reg, w);
			branch_ok(cpu, target)?;
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, next)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = target;
			Ok(())
		}
		FastOp::CallIndM { size, seg, base, idx, scale_shift, disp } => {
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let mlin = linear_fast(cpu, seg, off, size as u64)?;
			let target = read_mem_fast(cpu, bus, mlin, size as usize)?;
			branch_ok(cpu, target)?;
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let slin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, slin, size as usize, next)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = target;
			Ok(())
		}
		FastOp::RetNear { size, imm16 } => {
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb);
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			let target = read_mem_fast(cpu, bus, lin, size as usize)?;
			branch_ok(cpu, target)?;
			let new_sp = sp.wrapping_add(size as u64).wrapping_add(imm16 as u64) & WIDTH_MASK[sb as usize];
			gset_cpu(cpu, RSP as u8, sb, new_sp);
			cpu.rip = target;
			Ok(())
		}
		FastOp::Leave { size } => {
			let sb = stack_width(cpu);
			let bp = gget_cpu(cpu, RBP as u8, sb);
			let lin = linear_fast(cpu, SS as u8, bp, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size as usize)?;
			gset_cpu(cpu, RSP as u8, sb, bp.wrapping_add(size as u64) & WIDTH_MASK[sb as usize]);
			gset_cpu(cpu, RBP as u8, width_of_size(size), v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::PushR { src, size } => {
			let sb = stack_width(cpu);
			let v = gget_cpu(cpu, src, width_of_size(size));
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, v)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = next;
			Ok(())
		}
		FastOp::PushI { size, imm } => {
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, imm)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = next;
			Ok(())
		}
		FastOp::PushM { size, seg, base, idx, scale_shift, disp } => {
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let mlin = linear_fast(cpu, seg, off, size as u64)?;
			let v = read_mem_fast(cpu, bus, mlin, size as usize)?;
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let slin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, slin, size as usize, v)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = next;
			Ok(())
		}
		FastOp::PopR { dst, size } => {
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb);
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size as usize)?;
			gset_cpu(cpu, RSP as u8, sb, sp.wrapping_add(size as u64) & WIDTH_MASK[sb as usize]);
			gset_cpu(cpu, dst, width_of_size(size), v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::PopM { size, seg, base, idx, scale_shift, disp } => {
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb);
			let slin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			let v = read_mem_fast(cpu, bus, slin, size as usize)?;
			gset_cpu(cpu, RSP as u8, sb, sp.wrapping_add(size as u64) & WIDTH_MASK[sb as usize]);
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let r = match linear_fast(cpu, seg, off, size as u64) {
				Ok(mlin) => write_mem_fast(cpu, bus, mlin, size as usize, v),
				Err(e) => Err(e),
			};
			if let Err(e) = r {
				gset_cpu(cpu, RSP as u8, sb, sp);
				return Err(e);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::CliSti { sti } => {
			let iopl = ((cpu.rflags >> 12) & 3) as u8;
			if cpu.rflags & FLAG_VM != 0 || (cpu.sys.protected() && cpu.sys.cpl > iopl) {
				return cli_sti_slow(cpu, sti, next);
			}
			if !sti {
				cpu.rflags &= !IF;
			} else {
				if cpu.rflags & IF == 0 {
					cpu.sys.inhibit = true;
				}
				cpu.rflags |= IF;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovFromCr8 { dst, w64 } => {
			if cpu.sys.protected() && (cpu.rflags & FLAG_VM != 0 || cpu.sys.cpl != 0) {
				return gp0_fault(cpu);
			}
			gset_cpu(cpu, dst, if w64 { Width::W64 } else { Width::W32 }, cpu.sys.cr8);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovToCr8 { src } => {
			if cpu.sys.protected() && (cpu.rflags & FLAG_VM != 0 || cpu.sys.cpl != 0) {
				return gp0_fault(cpu);
			}
			cpu.sys.cr8 = cpu.gpr[(src & 15) as usize] & 0xF;
			cpu.rip = next;
			Ok(())
		}
		FastOp::NegNotM { .. }
		| FastOp::ShiftMC { .. }
		| FastOp::XchgMR { .. }
		| FastOp::MulDivR { .. }
		| FastOp::BtMI { .. }
		| FastOp::BsfBsrRM { .. }
		| FastOp::BitCountRR { .. }
		| FastOp::BitCountRM { .. }
		| FastOp::Pushf { .. }
		| FastOp::Popf { .. }
		| FastOp::Swapgs
		| FastOp::Rdtsc
		| FastOp::SseMovRR { .. }
		| FastOp::SseMovRM { .. }
		| FastOp::SseMovMR { .. }
		| FastOp::SseMovGpr { .. }
		| FastOp::SseBinRR { .. }
		| FastOp::SseBinRM { .. }
		| FastOp::SsePshufdRR { .. }
		| FastOp::SsePshufdRM { .. }
		| FastOp::SseShiftImm { .. }
		| FastOp::SseMovmsk { .. }
		| FastOp::Vzero { .. }
		| FastOp::VexMovRR { .. }
		| FastOp::VexMovRM { .. }
		| FastOp::VexMovMR { .. }
		| FastOp::VexBinRR { .. } => exec_fast_ext(cpu, bus, fast, asz, next),
		FastOp::Nop => {
			cpu.rip = next;
			Ok(())
		}
		FastOp::Generic | FastOp::GenericSys => unreachable!(),
	}
}

#[inline(never)]
fn exec_fast_ext<B: Bus>(cpu: &mut Cpu, bus: &mut B, fast: FastOp, asz: u32, next: u64) -> Result<(), Fault> {
	match fast {
		FastOp::NegNotM { neg, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let a = read_mem_fast(cpu, bus, lin, size)?;
			if neg {
				let (r, f) = sub(0, a, 0, WIDTH_BITS[w as usize]);
				write_mem_fast(cpu, bus, lin, size, r)?;
				cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			} else {
				write_mem_fast(cpu, bus, lin, size, !a & WIDTH_MASK[w as usize])?;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::ShiftMC { op, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let cnt = (cpu.gpr[RCX] & if w == Width::W64 { 0x3F } else { 0x1F }) as u64;
			let v = read_mem_fast(cpu, bus, lin, size)? & WIDTH_MASK[w as usize];
			if cnt != 0 {
				let (r, fmask, f) = shift_compute(op, v, cnt, w);
				write_mem_fast(cpu, bus, lin, size, r)?;
				cpu.rflags = (cpu.rflags & !fmask) | (f & fmask);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::XchgMR { reg, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let new_v = gget_cpu(cpu, reg, w);
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let old_v = u64::from_le_bytes(buf);
						bus.write(pa, &new_v.to_le_bytes()[..size]);
						gset_cpu(cpu, reg, w, old_v);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			let old_v = read_mem_fast(cpu, bus, lin, size)?;
			write_mem_fast(cpu, bus, lin, size, new_v)?;
			gset_cpu(cpu, reg, w, old_v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MulDivR { op, src, w } => {
			if matches!(op, MulDivOp::Div | MulDivOp::Idiv) {
				return div_r_exec(cpu, op == MulDivOp::Idiv, src, w, next);
			}
			let bits = WIDTH_BITS[w as usize];
			let mk = WIDTH_MASK[w as usize];
			let s = gget_cpu(cpu, src, w);
			let a = gget_cpu(cpu, RAX as u8, w);
			let (lo, hi, ov) = if op == MulDivOp::Mul {
				let p = a as u128 * s as u128;
				((p as u64) & mk, ((p >> bits) as u64) & mk, (p >> bits) != 0)
			} else {
				let p = sext(a, bits) as i128 * sext(s, bits) as i128;
				let lo = (p as u64) & mk;
				(lo, ((p >> bits) as u64) & mk, p != sext(lo, bits) as i128)
			};
			if w == Width::W8 {
				gset_cpu(cpu, RAX as u8, Width::W16, (hi << 8) | lo);
			} else {
				gset_cpu(cpu, RAX as u8, w, lo);
				gset_cpu(cpu, RDX as u8, w, hi);
			}
			let f = szp(lo, bits) | if ov { CF | OF } else { 0 };
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::BtMI { op, w, seg, base, idx, scale_shift, disp, bit } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			if op == BtOp::Bt {
				let v = read_mem_fast(cpu, bus, lin, size)?;
				let cf = (v >> bit) & 1;
				cpu.rflags = (cpu.rflags & !CF) | (cf * CF);
				cpu.rip = next;
				return Ok(());
			}
			if (lin & 0xFFF) + size as u64 <= 0x1000 {
				if let Some(pa) = cpu.sys.try_translate_write(lin, cpu.sys.cpl) {
					let mut buf = [0u8; 8];
					if bus.read(pa, &mut buf[..size]) {
						let v = u64::from_le_bytes(buf);
						let cf = (v >> bit) & 1;
						let r = match op {
							BtOp::Bts => v | (1u64 << bit),
							BtOp::Btr => v & !(1u64 << bit),
							BtOp::Btc => v ^ (1u64 << bit),
							BtOp::Bt => v,
						};
						bus.write(pa, &r.to_le_bytes()[..size]);
						cpu.rflags = (cpu.rflags & !CF) | (cf * CF);
						cpu.rip = next;
						return Ok(());
					}
				}
			}
			let v = read_mem_fast(cpu, bus, lin, size)?;
			let cf = (v >> bit) & 1;
			let r = match op {
				BtOp::Bts => v | (1u64 << bit),
				BtOp::Btr => v & !(1u64 << bit),
				BtOp::Btc => v ^ (1u64 << bit),
				BtOp::Bt => v,
			};
			write_mem_fast(cpu, bus, lin, size, r)?;
			cpu.rflags = (cpu.rflags & !CF) | (cf * CF);
			cpu.rip = next;
			Ok(())
		}
		FastOp::BsfBsrRM { bsr, dst, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let s = read_mem_fast(cpu, bus, lin, size)? & WIDTH_MASK[w as usize];
			if s == 0 {
				cpu.rflags |= ZF;
			} else {
				let r = if bsr { 63 - s.leading_zeros() } else { s.trailing_zeros() } as u64;
				cpu.rflags &= !ZF;
				gset_cpu(cpu, dst, w, r);
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::BitCountRR { op, dst, src, w } => {
			let bits = WIDTH_BITS[w as usize];
			let s = gget_cpu(cpu, src, w);
			let r = match op {
				BitCountOp::Tzcnt => s.trailing_zeros().min(bits) as u64,
				BitCountOp::Lzcnt => (s.leading_zeros() - (64 - bits)) as u64,
				BitCountOp::Popcnt => s.count_ones() as u64,
			};
			gset_cpu(cpu, dst, w, r);
			if op == BitCountOp::Popcnt {
				cpu.rflags = (cpu.rflags & !ARITH) | if s == 0 { ZF } else { 0 };
			} else {
				let f = if s == 0 { CF } else { 0 } | if r == 0 { ZF } else { 0 };
				cpu.rflags = (cpu.rflags & !(CF | ZF)) | f;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::BitCountRM { op, dst, w, seg, base, idx, scale_shift, disp } => {
			let size = WIDTH_BYTES[w as usize];
			let bits = WIDTH_BITS[w as usize];
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size as u64)?;
			let s = read_mem_fast(cpu, bus, lin, size)? & WIDTH_MASK[w as usize];
			let r = match op {
				BitCountOp::Tzcnt => s.trailing_zeros().min(bits) as u64,
				BitCountOp::Lzcnt => (s.leading_zeros() - (64 - bits)) as u64,
				BitCountOp::Popcnt => s.count_ones() as u64,
			};
			gset_cpu(cpu, dst, w, r);
			if op == BitCountOp::Popcnt {
				cpu.rflags = (cpu.rflags & !ARITH) | if s == 0 { ZF } else { 0 };
			} else {
				let f = if s == 0 { CF } else { 0 } | if r == 0 { ZF } else { 0 };
				cpu.rflags = (cpu.rflags & !(CF | ZF)) | f;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::Pushf { size } => {
			if cpu.rflags & FLAG_VM != 0 {
				return pushf_v86_slow(cpu, bus, size, next);
			}
			let v = (cpu.rflags & !(FLAG_VM | FLAG_RF) & 0x003F_FFFF) | 2;
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb).wrapping_sub(size as u64) & WIDTH_MASK[sb as usize];
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, v)?;
			gset_cpu(cpu, RSP as u8, sb, sp);
			cpu.rip = next;
			Ok(())
		}
		FastOp::Popf { size } => {
			if cpu.rflags & FLAG_VM != 0 {
				return popf_v86_slow(cpu, bus, size, next);
			}
			let sb = stack_width(cpu);
			let sp = gget_cpu(cpu, RSP as u8, sb);
			let lin = linear_fast(cpu, SS as u8, sp, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size as usize)?;
			gset_cpu(cpu, RSP as u8, sb, sp.wrapping_add(size as u64) & WIDTH_MASK[sb as usize]);
			let mut msk = CF | PF | AF | ZF | SF | TF | DF | OF | FLAG_NT;
			if size >= 4 {
				msk |= FLAG_AC | FLAG_ID;
			}
			if !cpu.sys.protected() {
				msk |= IF | IOPL_MASK;
			} else {
				let cpl = cpu.sys.cpl;
				let iopl = ((cpu.rflags >> 12) & 3) as u8;
				if cpl == 0 {
					msk |= IOPL_MASK;
				}
				if cpl <= iopl {
					msk |= IF;
				}
			}
			cpu.rflags = (cpu.rflags & !msk) | (v & msk) | 2;
			if size >= 4 {
				cpu.rflags &= !FLAG_RF;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::Swapgs => {
			if cpu.mode != Mode::Bits64 {
				return Err(fault(vector::UD));
			}
			if cpu.sys.cpl != 0 {
				return gp0_fault(cpu);
			}
			std::mem::swap(&mut cpu.seg[GS].base, &mut cpu.sys.kernel_gs_base);
			cpu.rip = next;
			Ok(())
		}
		FastOp::Rdtsc => {
			if cpu.sys.cr4 & CR4_TSD != 0 && cpu.sys.protected() && cpu.sys.cpl != 0 {
				return gp0_fault(cpu);
			}
			let t = cpu.sys.tsc.wrapping_add(cpu.sys.icount);
			gset_cpu(cpu, RAX as u8, Width::W32, t & 0xFFFF_FFFF);
			gset_cpu(cpu, RDX as u8, Width::W32, t >> 32);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseMovRR { kind, dst, src } => {
			check_sse_ready(cpu)?;
			let s = cpu.fpu.xmm[(src & 15) as usize];
			let d = &mut cpu.fpu.xmm[(dst & 15) as usize];
			match kind {
				SseMovKind::Full128Aligned | SseMovKind::Full128Unaligned => *d = s,
				SseMovKind::Low64ZeroHigh => *d = s & 0xFFFF_FFFF_FFFF_FFFF,
				SseMovKind::Low32KeepHigh => *d = (*d & !0xFFFF_FFFF) | (s & 0xFFFF_FFFF),
				SseMovKind::Low64KeepHigh => *d = (*d & !0xFFFF_FFFF_FFFF_FFFF) | (s & 0xFFFF_FFFF_FFFF_FFFF),
				SseMovKind::HighToLow64 => *d = (*d & !0xFFFF_FFFF_FFFF_FFFF) | (s >> 64),
				SseMovKind::LowToHigh64 => *d = (*d & 0xFFFF_FFFF_FFFF_FFFF) | (s << 64),
				SseMovKind::Low32ZeroHigh | SseMovKind::High64KeepLow => unreachable!(),
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseMovRM { kind, dst, seg, base, idx, scale_shift, disp } => {
			check_sse_ready(cpu)?;
			let size: u64 = match kind {
				SseMovKind::Full128Aligned | SseMovKind::Full128Unaligned => 16,
				SseMovKind::Low32ZeroHigh => 4,
				_ => 8,
			};
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size)?;
			match kind {
				SseMovKind::Full128Aligned => {
					check_sse_align(cpu, lin)?;
					cpu.fpu.xmm[(dst & 15) as usize] = read_mem128_fast(cpu, bus, lin)?;
				}
				SseMovKind::Full128Unaligned => {
					cpu.fpu.xmm[(dst & 15) as usize] = read_mem128_fast(cpu, bus, lin)?;
				}
				SseMovKind::Low64ZeroHigh => {
					cpu.fpu.xmm[(dst & 15) as usize] = read_mem_fast(cpu, bus, lin, 8)? as u128;
				}
				SseMovKind::Low32ZeroHigh => {
					cpu.fpu.xmm[(dst & 15) as usize] = (read_mem_fast(cpu, bus, lin, 4)? as u32) as u128;
				}
				SseMovKind::Low64KeepHigh => {
					let v = read_mem_fast(cpu, bus, lin, 8)? as u128;
					let d = &mut cpu.fpu.xmm[(dst & 15) as usize];
					*d = (*d & !0xFFFF_FFFF_FFFF_FFFF) | v;
				}
				SseMovKind::High64KeepLow => {
					let v = read_mem_fast(cpu, bus, lin, 8)? as u128;
					let d = &mut cpu.fpu.xmm[(dst & 15) as usize];
					*d = (*d & 0xFFFF_FFFF_FFFF_FFFF) | (v << 64);
				}
				_ => unreachable!(),
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseMovMR { kind, src, seg, base, idx, scale_shift, disp } => {
			check_sse_ready(cpu)?;
			let size: u64 = match kind {
				SseMovKind::Full128Aligned | SseMovKind::Full128Unaligned => 16,
				SseMovKind::Low32ZeroHigh => 4,
				_ => 8,
			};
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size)?;
			let s = cpu.fpu.xmm[(src & 15) as usize];
			match kind {
				SseMovKind::Full128Aligned => {
					check_sse_align(cpu, lin)?;
					write_mem128_fast(cpu, bus, lin, s)?;
				}
				SseMovKind::Full128Unaligned => {
					write_mem128_fast(cpu, bus, lin, s)?;
				}
				SseMovKind::Low64ZeroHigh | SseMovKind::Low64KeepHigh => {
					write_mem_fast(cpu, bus, lin, 8, s as u64)?;
				}
				SseMovKind::High64KeepLow => {
					write_mem_fast(cpu, bus, lin, 8, (s >> 64) as u64)?;
				}
				SseMovKind::Low32ZeroHigh => {
					write_mem_fast(cpu, bus, lin, 4, (s as u32) as u64)?;
				}
				_ => unreachable!(),
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseMovGpr { to_xmm, qword, xmm, gpr } => {
			check_sse_ready(cpu)?;
			if to_xmm {
				let v = cpu.gpr[(gpr & 15) as usize];
				cpu.fpu.xmm[(xmm & 15) as usize] = if qword { v as u128 } else { (v as u32) as u128 };
			} else {
				let v = cpu.fpu.xmm[(xmm & 15) as usize];
				cpu.gpr[(gpr & 15) as usize] = if qword { v as u64 } else { (v as u32) as u64 };
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseBinRR { op, dst, src } => {
			check_sse_ready(cpu)?;
			let a = cpu.fpu.xmm[(dst & 15) as usize];
			let b = cpu.fpu.xmm[(src & 15) as usize];
			cpu.fpu.xmm[(dst & 15) as usize] = sse_bin_eval(op, a, b);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseBinRM { op, dst, seg, base, idx, scale_shift, disp } => {
			check_sse_ready(cpu)?;
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, 16)?;
			check_sse_align(cpu, lin)?;
			let b = read_mem128_fast(cpu, bus, lin)?;
			let a = cpu.fpu.xmm[(dst & 15) as usize];
			cpu.fpu.xmm[(dst & 15) as usize] = sse_bin_eval(op, a, b);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SsePshufdRR { dst, src, imm } => {
			check_sse_ready(cpu)?;
			let v = cpu.fpu.xmm[(src & 15) as usize];
			cpu.fpu.xmm[(dst & 15) as usize] = pshufd_eval(v, imm);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SsePshufdRM { dst, imm, seg, base, idx, scale_shift, disp } => {
			check_sse_ready(cpu)?;
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, 16)?;
			check_sse_align(cpu, lin)?;
			let v = read_mem128_fast(cpu, bus, lin)?;
			cpu.fpu.xmm[(dst & 15) as usize] = pshufd_eval(v, imm);
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseShiftImm { right, dst, imm } => {
			check_sse_ready(cpu)?;
			let d = &mut cpu.fpu.xmm[(dst & 15) as usize];
			*d = if imm > 15 {
				0
			} else if right {
				*d >> (imm as u32 * 8)
			} else {
				*d << (imm as u32 * 8)
			};
			cpu.rip = next;
			Ok(())
		}
		FastOp::SseMovmsk { kind, dst, src } => {
			check_sse_ready(cpu)?;
			let b = cpu.fpu.xmm[(src & 15) as usize];
			let v = match kind {
				0 => {
					let bytes = b.to_le_bytes();
					let mut m = 0u64;
					for i in 0..16 {
						m |= ((bytes[i] >> 7) as u64) << i;
					}
					m
				}
				1 => {
					let mut m = 0u64;
					for i in 0..4 {
						m |= (((b >> (i * 32 + 31)) & 1) as u64) << i;
					}
					m
				}
				_ => (((b >> 63) & 1) as u64) | ((((b >> 127) & 1) as u64) << 1),
			};
			cpu.gpr[(dst & 15) as usize] = v;
			cpu.rip = next;
			Ok(())
		}
		FastOp::Vzero { all } => {
			check_avx_ready(cpu)?;
			let k = if cpu.mode == Mode::Bits64 { 16 } else { 8 };
			for r in 0..k {
				cpu.fpu.ymmh[r] = 0;
				if all {
					cpu.fpu.xmm[r] = 0;
				}
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::VexMovRR { wide, dst, src } => {
			check_avx_ready(cpu)?;
			let s0 = cpu.fpu.xmm[(src & 15) as usize];
			let s1 = if wide { cpu.fpu.ymmh[(src & 15) as usize] } else { 0 };
			cpu.fpu.xmm[(dst & 15) as usize] = s0;
			cpu.fpu.ymmh[(dst & 15) as usize] = s1;
			cpu.rip = next;
			Ok(())
		}
		FastOp::VexMovRM { aligned, wide, dst, seg, base, idx, scale_shift, disp } => {
			check_avx_ready(cpu)?;
			let size = if wide { 32u64 } else { 16u64 };
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size)?;
			if aligned && (lin & (size - 1)) != 0 {
				return gp0_fault(cpu);
			}
			if wide {
				let v = read_mem256_fast(cpu, bus, lin)?;
				cpu.fpu.xmm[(dst & 15) as usize] = v[0];
				cpu.fpu.ymmh[(dst & 15) as usize] = v[1];
			} else {
				let v = read_mem128_fast(cpu, bus, lin)?;
				cpu.fpu.xmm[(dst & 15) as usize] = v;
				cpu.fpu.ymmh[(dst & 15) as usize] = 0;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::VexMovMR { aligned, wide, src, seg, base, idx, scale_shift, disp } => {
			check_avx_ready(cpu)?;
			let size = if wide { 32u64 } else { 16u64 };
			let off = ea_fast(cpu, base, idx, scale_shift, disp, asz);
			let lin = linear_fast(cpu, seg, off, size)?;
			if aligned && (lin & (size - 1)) != 0 {
				return gp0_fault(cpu);
			}
			let s0 = cpu.fpu.xmm[(src & 15) as usize];
			if wide {
				let s1 = cpu.fpu.ymmh[(src & 15) as usize];
				write_mem256_fast(cpu, bus, lin, [s0, s1])?;
			} else {
				write_mem128_fast(cpu, bus, lin, s0)?;
			}
			cpu.rip = next;
			Ok(())
		}
		FastOp::VexBinRR { op, wide, dst, src1, src2 } => {
			check_avx_ready(cpu)?;
			let a0 = cpu.fpu.xmm[(src1 & 15) as usize];
			let b0 = cpu.fpu.xmm[(src2 & 15) as usize];
			let r0 = sse_bin_eval(op, a0, b0);
			let r1 = if wide {
				let a1 = cpu.fpu.ymmh[(src1 & 15) as usize];
				let b1 = cpu.fpu.ymmh[(src2 & 15) as usize];
				sse_bin_eval(op, a1, b1)
			} else {
				0
			};
			cpu.fpu.xmm[(dst & 15) as usize] = r0;
			cpu.fpu.ymmh[(dst & 15) as usize] = r1;
			cpu.rip = next;
			Ok(())
		}
		_ => unreachable!(),
	}
}

#[cold]
#[inline(never)]
fn step_hle<B: Bus>(cpu: &mut Cpu, bus: &mut B, ip: u64, mask_ip: u64, id: u8) -> Result<(), Fault> {
	let saved = (cpu.gpr, cpu.rip, cpu.rflags);
	let saved_seg = (cpu.seg, cpu.sys.seg_attr, cpu.mode, cpu.sys.cpl);
	cpu.journal.clear();
	cpu.checkpoint = None;
	cpu.rip = ip.wrapping_add(3) & mask_ip;
	if bus.callback(cpu, id) {
		cpu.journal.clear();
		Ok(())
	} else {
		cpu.rollback_step(bus, saved, saved_seg);
		cpu.journal.clear();
		Err(fault(vector::UD))
	}
}

#[inline(never)]
fn step_generic_nosys<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	ins: Instruction,
	asz: u32,
	ip: u64,
	next: u64,
	buf: [u8; 15],
) -> Result<(), Fault> {
	let saved = (cpu.gpr, cpu.rip, cpu.rflags);
	cpu.journal.clear();
	cpu.checkpoint = None;
	let r = {
		let mut x = Ctx { cpu, bus, ins, asz, next, ip, ea: std::cell::Cell::new(None), raw: buf };
		let r = x.exec();
		if r.is_ok() {
			x.cpu.rip = x.next;
		}
		r
	};
	if r.is_err() {
		cpu.rollback_step_nosys(bus, saved);
	}
	cpu.journal.clear();
	r
}

#[cold]
#[inline(never)]
fn step_generic_sys<B: Bus>(
	cpu: &mut Cpu,
	bus: &mut B,
	ins: Instruction,
	asz: u32,
	ip: u64,
	next: u64,
	buf: [u8; 15],
) -> Result<(), Fault> {
	let saved = (cpu.gpr, cpu.rip, cpu.rflags);
	let saved_seg = (cpu.seg, cpu.sys.seg_attr, cpu.mode, cpu.sys.cpl);
	cpu.journal.clear();
	cpu.checkpoint = None;
	let r = {
		let mut x = Ctx { cpu, bus, ins, asz, next, ip, ea: std::cell::Cell::new(None), raw: buf };
		let r = x.exec();
		if r.is_ok() {
			x.cpu.rip = x.next;
		}
		r
	};
	if r.is_err() {
		cpu.rollback_step(bus, saved, saved_seg);
	}
	cpu.journal.clear();
	r
}

#[inline(never)]
fn decode_and_cache(
	cpu: &mut Cpu,
	slot: usize,
	ip: u64,
	mode_amd: u8,
	buf: &[u8; 15],
	lo: u64,
	hi: u64,
) -> Result<(FastOp, Instruction, u32, u8), Fault> {
	let opts = if cpu.amd { DecoderOptions::AMD } else { DecoderOptions::NONE };
	let mut dec = Decoder::with_ip(cpu.mode.bitness(), buf, ip, opts);
	let ins = dec.decode();
	if ins.is_invalid() {
		return Err(fault(if dec.last_error() == DecoderError::NoMoreBytes { vector::PF } else { vector::UD }));
	}
	let len = ins.len() as u8;
	let asz = address_size(&buf[..len as usize], cpu.mode);
	let fast = classify_fast_op(&ins, cpu.mode, buf);
	cpu.icache_fast[slot] = FastEntry {
		ip,
		raw_lo: lo,
		raw_hi: hi,
		fast,
		asz: asz as u8,
		mode_amd,
		len,
	};
	if matches!(fast, FastOp::Generic | FastOp::GenericSys) {
		cpu.icache_ins[slot] = ins;
	}
	Ok((fast, ins, asz, len))
}

#[inline]
pub(crate) fn step<B: Bus>(cpu: &mut Cpu, bus: &mut B) -> Result<(), Fault> {
	let mask_ip = ip_mask(cpu.mode);
	let ip = cpu.rip & mask_ip;
	let mut lin = cpu.seg[CS].base.wrapping_add(ip);
	if cpu.mode != Mode::Bits64 {
		lin &= 0xFFFF_FFFF;
	}
	let mut buf16 = [0u8; 16];
	if (lin & 0xFFF) <= 0xFF1 {
		// Fast path: all 15 bytes live inside one 4 KiB page.
		let pa = if cpu.sys.cr0 & CR0_PG != 0 {
			let vpn = lin >> 12;
			let cpl = cpu.sys.cpl;
			let cpl_smep = cpl | (((cpu.sys.cr4 & CR4_SMEP != 0) as u8) << 2);
			let tag = vpn | ((cpl_smep as u64) << 52);
			let flush_seq = cpu.sys.tlb_flush_seq;
			let c0 = cpu.code_cache[0];
			if c0.tag == tag && c0.flush_seq == flush_seq {
				c0.phys | (lin & 0xFFF)
			} else if cpu.code_cache[1].tag == tag && cpu.code_cache[1].flush_seq == flush_seq {
				let phys = cpu.code_cache[1].phys;
				cpu.code_cache.swap(0, 1);
				phys | (lin & 0xFFF)
			} else if cpu.code_cache[2].tag == tag && cpu.code_cache[2].flush_seq == flush_seq {
				let c2 = cpu.code_cache[2];
				cpu.code_cache[2] = cpu.code_cache[1];
				cpu.code_cache[1] = c0;
				cpu.code_cache[0] = c2;
				c2.phys | (lin & 0xFFF)
			} else if cpu.code_cache[3].tag == tag && cpu.code_cache[3].flush_seq == flush_seq {
				let c3 = cpu.code_cache[3];
				cpu.code_cache[3] = cpu.code_cache[2];
				cpu.code_cache[2] = cpu.code_cache[1];
				cpu.code_cache[1] = c0;
				cpu.code_cache[0] = c3;
				c3.phys | (lin & 0xFFF)
			} else {
				let p = cpu.sys.translate(bus, lin, Access::Fetch, cpl)?;
				cpu.code_cache[3] = cpu.code_cache[2];
				cpu.code_cache[2] = cpu.code_cache[1];
				cpu.code_cache[1] = c0;
				cpu.code_cache[0] = CodePageCache {
					tag,
					phys: p & !0xFFF,
					flush_seq,
				};
				p
			}
		} else {
			lin
		};
		if bus.read(pa, &mut buf16[..15]) {
			let lo = u64::from_le_bytes(buf16[..8].try_into().unwrap());
			// the HLE callback trap FE 38 id (FE /7 is otherwise undefined)
			if (lo as u16) == 0x38FE {
				return step_hle(cpu, bus, ip, mask_ip, buf16[2]);
			}
			let mode_amd = (cpu.mode as u8) | ((cpu.amd as u8) << 2) | 0x80;
			let slot = ((ip as usize) ^ ((ip as usize) >> 15)) & (ICACHE_SIZE - 1);
			let e = &cpu.icache_fast[slot];
			if e.ip == ip && e.mode_amd == mode_amd {
				let len = (e.len as usize) & 15;
				let (mlo, mhi) = LEN_MASK[len];
				let hit = if len <= 8 {
					((lo ^ e.raw_lo) & mlo) == 0
				} else {
					let hi = u64::from_le_bytes(buf16[8..16].try_into().unwrap());
					(((lo ^ e.raw_lo) & mlo) | ((hi ^ e.raw_hi) & mhi)) == 0
				};
				if hit {
					let fast = e.fast;
					let asz = e.asz as u32;
					let next = ip.wrapping_add(e.len as u64) & mask_ip;
					return match fast {
						FastOp::Generic => {
							let ins = cpu.icache_ins[slot];
							let raw: [u8; 15] = buf16[..15].try_into().unwrap();
							step_generic_nosys(cpu, bus, ins, asz, ip, next, raw)
						}
						FastOp::GenericSys => {
							let ins = cpu.icache_ins[slot];
							let raw: [u8; 15] = buf16[..15].try_into().unwrap();
							step_generic_sys(cpu, bus, ins, asz, ip, next, raw)
						}
						_ => exec_fast(cpu, bus, fast, asz, next),
					};
				}
			}
			let hi = u64::from_le_bytes(buf16[8..16].try_into().unwrap());
			let raw: [u8; 15] = buf16[..15].try_into().unwrap();
			let (fast, ins, asz, len) = decode_and_cache(cpu, slot, ip, mode_amd, &raw, lo, hi)?;
			let next = ip.wrapping_add(len as u64) & mask_ip;
			return match fast {
				FastOp::Generic => step_generic_nosys(cpu, bus, ins, asz, ip, next, raw),
				FastOp::GenericSys => step_generic_sys(cpu, bus, ins, asz, ip, next, raw),
				_ => exec_fast(cpu, bus, fast, asz, next),
			};
		}
	}
	let mut buf = [0u8; 15];
	let (n, fetch_fault) = fetch_slow(cpu, bus, lin, &mut buf)?;
	if n >= 3 && buf[0] == 0xFE && buf[1] == 0x38 {
		return step_hle(cpu, bus, ip, mask_ip, buf[2]);
	}
	let (ins, asz) = decode_slow(cpu, bus, &buf[..n], ip, fetch_fault)?;
	let next = ip.wrapping_add(ins.len() as u64) & mask_ip;
	if may_touch_seg(&ins) {
		step_generic_sys(cpu, bus, ins, asz, ip, next, buf)
	} else {
		step_generic_nosys(cpu, bus, ins, asz, ip, next, buf)
	}
}

struct Ctx<'a, B: Bus> {
	cpu: &'a mut Cpu,
	bus: &'a mut B,
	ins: Instruction,
	asz: u32,
	/// RIP after this instruction; branches overwrite it
	next: u64,
	ip: u64,
	/// the memory operand's offset, fixed at its first use: XADD [bp+si],ebp writes EBP
	/// before the memory operand and must still store to the original address
	ea: std::cell::Cell<Option<u64>>,
	raw: [u8; 15],
}

impl<'a, B: Bus> Ctx<'a, B> {
	fn is64(&self) -> bool {
		self.cpu.mode == Mode::Bits64
	}

	/// Legacy prefix bytes and the REX byte in front of the opcode.
	fn prefixes(&self) -> impl Iterator<Item = u8> + '_ {
		self.raw[..self.ins.len()].iter().copied().take_while(move |&b| {
			matches!(b, 0x66 | 0x67 | 0xF0 | 0xF2 | 0xF3 | 0x2E | 0x36 | 0x3E | 0x26 | 0x64 | 0x65)
				|| (self.cpu.mode == Mode::Bits64 && (0x40..=0x4F).contains(&b))
		})
	}

	fn has_prefix(&self, p: u8) -> bool {
		self.prefixes().any(|b| b == p)
	}

	/// The REX byte's low nibble (W R X B), 0 without one.
	fn rex(&self) -> u8 {
		self.prefixes().last().filter(|b| (0x40..=0x4F).contains(b)).map(|b| b & 0xF).unwrap_or(0)
	}

	// ---- registers ----

	#[inline(always)]
	fn gget(&self, idx: usize, bits: u32) -> u64 {
		self.cpu.gpr[idx] & mask(bits)
	}

	#[inline(always)]
	fn gset(&mut self, idx: usize, bits: u32, v: u64) {
		let r = &mut self.cpu.gpr[idx];
		*r = match bits {
			8 => (*r & !0xFF) | (v & 0xFF),
			16 => (*r & !0xFFFF) | (v & 0xFFFF),
			32 => v & 0xFFFF_FFFF,
			_ => v,
		};
	}

	#[inline(always)]
	fn reg_loc(r: Register) -> (usize, bool) {
		match r {
			Register::AH | Register::CH | Register::DH | Register::BH => (r as usize - Register::AH as usize, true),
			_ => (r.full_register().number(), false),
		}
	}

	#[inline(always)]
	fn reg_get(&self, r: Register) -> u64 {
		let (i, hi) = Self::reg_loc(r);
		if hi {
			return (self.cpu.gpr[i] >> 8) & 0xFF;
		}
		self.gget(i, r.size() as u32 * 8)
	}

	#[inline(always)]
	fn reg_set(&mut self, r: Register, v: u64) {
		let (i, hi) = Self::reg_loc(r);
		if hi {
			self.cpu.gpr[i] = (self.cpu.gpr[i] & !0xFF00) | ((v & 0xFF) << 8);
			return;
		}
		self.gset(i, r.size() as u32 * 8, v);
	}

	// ---- flags ----

	#[inline(always)]
	fn set_flags(&mut self, m: u64, v: u64) {
		self.cpu.rflags = (self.cpu.rflags & !m) | (v & m);
	}

	#[inline(always)]
	fn flag(&self, f: u64) -> bool {
		self.cpu.rflags & f != 0
	}

	#[inline(always)]
	fn cond(&self, cc: ConditionCode) -> bool {
		let (cf, zf, sf, of, pf) = (self.flag(CF), self.flag(ZF), self.flag(SF), self.flag(OF), self.flag(PF));
		match cc {
			ConditionCode::o => of,
			ConditionCode::no => !of,
			ConditionCode::b => cf,
			ConditionCode::ae => !cf,
			ConditionCode::e => zf,
			ConditionCode::ne => !zf,
			ConditionCode::be => cf || zf,
			ConditionCode::a => !cf && !zf,
			ConditionCode::s => sf,
			ConditionCode::ns => !sf,
			ConditionCode::p => pf,
			ConditionCode::np => !pf,
			ConditionCode::l => sf != of,
			ConditionCode::ge => sf == of,
			ConditionCode::le => zf || sf != of,
			ConditionCode::g => !zf && sf == of,
			_ => true,
		}
	}

	// ---- memory ----

	#[cold]
	#[inline(never)]
	fn seg_fault(seg: usize) -> Fault {
		fault(if seg == SS { vector::SS } else { vector::GP })
	}

	/// Linear address of `size` bytes at `off` in segment `seg`, with limit and canonical checks.
	#[inline(always)]
	fn linear(&self, seg: usize, off: u64, size: u64) -> Result<u64, Fault> {
		if self.is64() {
			let base = if seg >= FS { self.cpu.seg[seg].base } else { 0 };
			let a = base.wrapping_add(off);
			let end = a.wrapping_add(size.saturating_sub(1));
			if ((a.wrapping_add(1u64 << 47)) | (end.wrapping_add(1u64 << 47))) >> 48 == 0 {
				return Ok(a);
			}
			return Err(Self::seg_fault(seg));
		}
		// Flat 32-bit zero-base 4 GiB segment fast path: single bitmask test.
		if (self.cpu.flat_segs_mask & (1u8 << seg)) != 0 {
			let end = off.wrapping_add(size.saturating_sub(1));
			if end <= 0xFFFF_FFFF && end >= off {
				return Ok(off);
			}
			return Err(Self::seg_fault(seg));
		}
		self.linear_slow(seg, off, size)
	}

	#[cold]
	#[inline(never)]
	fn linear_slow(&self, seg: usize, off: u64, size: u64) -> Result<u64, Fault> {
		let s = &self.cpu.seg[seg];
		let attr = self.cpu.sys.seg_attr[seg];
		if self.cpu.sys.protected() && self.cpu.rflags & crate::system::FLAG_VM == 0 && attr & ATTR_P == 0 {
			return Err(Self::seg_fault(seg));
		}
		let end = off.checked_add(size.max(1) - 1).ok_or_else(|| Self::seg_fault(seg))?;
		if attr & 0x1C == 0x14 {
			let upper = if s.big { 0xFFFF_FFFFu64 } else { 0xFFFFu64 };
			if off <= s.limit as u64 || end > upper {
				return Err(Self::seg_fault(seg));
			}
		} else if end > s.limit as u64 {
			return Err(Self::seg_fault(seg));
		}
		Ok(s.base.wrapping_add(off) & 0xFFFF_FFFF)
	}

	#[inline(always)]
	fn read_bytes(&mut self, lin: u64, out: &mut [u8]) -> Result<(), Fault> {
		if self.cpu.sys.cr0 & CR0_PG != 0 {
			return self.read_paged(lin, out);
		}
		if self.bus.read(lin, out) { Ok(()) } else { Err(fault(vector::PF)) }
	}

	#[inline(always)]
	fn write_bytes(&mut self, lin: u64, data: &[u8]) -> Result<(), Fault> {
		if self.cpu.sys.cr0 & CR0_PG != 0 {
			return self.write_paged(lin, data);
		}
		let mut old = [0u8; 16];
		let old = &mut old[..data.len()];
		let journaled = self.bus.peek(lin, old);
		if !self.bus.write(lin, data) {
			return Err(fault(vector::PF));
		}
		if journaled {
			self.cpu.journal.record(lin, old);
		}
		Ok(())
	}

	#[inline(always)]
	fn read_mem(&mut self, lin: u64, size: usize) -> Result<u64, Fault> {
		let mut b = [0u8; 8];
		self.read_bytes(lin, &mut b[..size])?;
		Ok(u64::from_le_bytes(b))
	}

	#[inline(always)]
	fn write_mem(&mut self, lin: u64, size: usize, v: u64) -> Result<(), Fault> {
		self.write_bytes(lin, &v.to_le_bytes()[..size])
	}

	/// Effective address (segment offset) of the memory operand, wrapped to the address size.
	#[inline(always)]
	fn ea(&self) -> u64 {
		if let Some(a) = self.ea.get() {
			return a;
		}
		let a = self.ea_now();
		self.ea.set(Some(a));
		a
	}

	#[inline(always)]
	fn ea_now(&self) -> u64 {
		let ins = &self.ins;
		let base = ins.memory_base();
		let a = if base == Register::RIP || base == Register::EIP {
			ins.memory_displacement64()
		} else {
			let mut a = ins.memory_displacement64();
			if base != Register::None {
				a = a.wrapping_add(self.reg_get(base));
			}
			let idx = ins.memory_index();
			if idx != Register::None {
				a = a.wrapping_add(self.reg_get(idx).wrapping_mul(ins.memory_index_scale() as u64));
			}
			a
		};
		a & mask(self.asz)
	}

	#[inline(always)]
	fn mem_lin(&self, size: u64) -> Result<u64, Fault> {
		self.linear(seg_index(self.ins.memory_segment()), self.ea(), size)
	}

	// ---- operands ----

	#[inline(always)]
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

	#[inline(always)]
	fn read_op(&mut self, i: u32) -> Result<u64, Fault> {
		match self.ins.op_kind(i) {
			OpKind::Register => Ok(self.reg_get(self.ins.op_register(i))),
			OpKind::Memory => {
				let n = self.ins.memory_size().size();
				let a = self.mem_lin(n as u64)?;
				self.read_mem(a, n)
			}
			k if is_imm(k) => Ok(self.ins.immediate(i)),
			_ => Err(unimplemented()),
		}
	}

	#[inline(always)]
	fn write_op(&mut self, i: u32, v: u64) -> Result<(), Fault> {
		match self.ins.op_kind(i) {
			OpKind::Register => {
				self.reg_set(self.ins.op_register(i), v);
				Ok(())
			}
			OpKind::Memory => {
				let n = self.ins.memory_size().size();
				let a = self.mem_lin(n as u64)?;
				self.write_mem(a, n, v)
			}
			_ => Err(unimplemented()),
		}
	}

	// ---- stack ----

	#[inline(always)]
	fn stack_bits(&self) -> u32 {
		if self.is64() {
			64
		} else if self.cpu.seg[SS].big {
			32
		} else {
			16
		}
	}

	#[inline(always)]
	fn push(&mut self, v: u64, size: usize) -> Result<(), Fault> {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb).wrapping_sub(size as u64) & mask(sb);
		let a = self.linear(SS, sp, size as u64)?;
		self.write_mem(a, size, v)?;
		self.gset(RSP, sb, sp);
		Ok(())
	}

	#[inline(always)]
	fn pop(&mut self, size: usize) -> Result<u64, Fault> {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		let a = self.linear(SS, sp, size as u64)?;
		let v = self.read_mem(a, size)?;
		self.gset(RSP, sb, sp.wrapping_add(size as u64) & mask(sb));
		Ok(v)
	}

	// ---- control transfer ----

	#[inline(always)]
	fn branch(&mut self, target: u64) -> Result<(), Fault> {
		match self.cpu.mode {
			Mode::Bits64 => {
				if !canonical(target) {
					return Err(fault(vector::GP));
				}
			}
			_ => {
				if target > self.cpu.seg[CS].limit as u64 {
					return Err(fault(vector::GP));
				}
			}
		}
		self.next = target;
		Ok(())
	}

	// ---- dispatch ----

	#[cold]
	#[inline(never)]
	fn check_cs_write(&self) -> Result<(), Fault> {
		let info = InstructionInfoFactory::new().info(&self.ins).used_memory().to_vec();
		if info.iter().any(|m| {
			m.segment() == Register::CS
				&& matches!(m.access(), OpAccess::Write | OpAccess::ReadWrite | OpAccess::CondWrite | OpAccess::ReadCondWrite)
		}) {
			return Err(fault(vector::GP));
		}
		Ok(())
	}

	#[inline]
	fn exec(&mut self) -> Result<(), Fault> {
		// code segments are never writable: a CS override on a stored operand is #GP, raised
		// before any memory access (and so before a page fault); real and V86 mode segments
		// have no type, so DOS code storing through CS: works there
		if self.ins.segment_prefix() == Register::CS && !self.is64() && self.cpu.sys.protected() && self.cpu.rflags & crate::system::FLAG_VM == 0 {
			self.check_cs_write()?;
		}
		let code = self.ins.code();
		use Mnemonic::*;
		match self.ins.mnemonic() {
			Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test => self.alu2(),
			Inc | Dec | Neg | Not => self.alu1(),
			Mov => {
				let k0 = self.ins.op_kind(0);
				let k1 = self.ins.op_kind(1);
				if k0 == OpKind::Register {
					let r0 = self.ins.op_register(0);
					if !r0.is_gpr() {
						let r1 = if k1 == OpKind::Register { self.ins.op_register(1) } else { Register::None };
						return self.mov_sys(r0, r1);
					}
				}
				if k1 == OpKind::Register {
					let r1 = self.ins.op_register(1);
					if !r1.is_gpr() {
						let r0 = if k0 == OpKind::Register { self.ins.op_register(0) } else { Register::None };
						return self.mov_sys(r0, r1);
					}
				}
				let v = self.read_op(1)?;
				self.write_op(0, v)
			}
			Movzx => {
				let v = self.read_op(1)?;
				self.write_op(0, v)
			}
			Movsx | Movsxd => {
				let b = self.op_bits(1);
				let v = sext(self.read_op(1)?, b) as u64;
				self.write_op(0, v)
			}
			Lea => {
				let v = self.ea();
				self.write_op(0, v)
			}
			Xchg => {
				let a = self.read_op(0)?;
				let b = self.read_op(1)?;
				self.write_op(0, b)?;
				self.write_op(1, a)
			}
			Xadd => {
				let bits = self.op_bits(0);
				let d = self.read_op(0)?;
				let s = self.read_op(1)?;
				let (r, f) = add(d, s, 0, bits);
				self.write_op(1, d)?;
				self.write_op(0, r)?;
				self.set_flags(ARITH, f);
				Ok(())
			}
			Cmpxchg => self.cmpxchg(),
			Cmpxchg8b | Cmpxchg16b => self.cmpxchg_wide(code == Code::Cmpxchg16b_m128),
			Bswap => {
				let bits = self.op_bits(0);
				let v = self.read_op(0)?;
				let r = if bits == 64 { v.swap_bytes() } else { (v as u32).swap_bytes() as u64 };
				self.write_op(0, r)
			}
			Cbw => {
				let v = sext(self.gget(RAX, 8), 8) as u64;
				self.gset(RAX, 16, v);
				Ok(())
			}
			Cwde => {
				let v = sext(self.gget(RAX, 16), 16) as u64;
				self.gset(RAX, 32, v);
				Ok(())
			}
			Cdqe => {
				let v = sext(self.gget(RAX, 32), 32) as u64;
				self.gset(RAX, 64, v);
				Ok(())
			}
			Cwd | Cdq | Cqo => {
				let bits = match self.ins.mnemonic() {
					Cwd => 16,
					Cdq => 32,
					_ => 64,
				};
				let v = if self.gget(RAX, bits) & sign(bits) != 0 { u64::MAX } else { 0 };
				self.gset(RDX, bits, v);
				Ok(())
			}
			Clc => {
				self.set_flags(CF, 0);
				Ok(())
			}
			Stc => {
				self.set_flags(CF, CF);
				Ok(())
			}
			Cmc => {
				self.cpu.rflags ^= CF;
				Ok(())
			}
			Cld => {
				self.set_flags(DF, 0);
				Ok(())
			}
			Std => {
				self.set_flags(DF, DF);
				Ok(())
			}
			Lahf => {
				let v = (self.cpu.rflags & (SF | ZF | AF | PF | CF)) | 2;
				self.cpu.gpr[RAX] = (self.cpu.gpr[RAX] & !0xFF00) | (v << 8);
				Ok(())
			}
			Sahf => {
				let ah = (self.cpu.gpr[RAX] >> 8) & 0xFF;
				self.set_flags(SF | ZF | AF | PF | CF, ah);
				Ok(())
			}
			Salc => {
				let v = if self.flag(CF) { 0xFF } else { 0 };
				self.gset(RAX, 8, v);
				Ok(())
			}
			Cmova | Cmovae | Cmovb | Cmovbe | Cmove | Cmovne | Cmovg | Cmovge | Cmovl | Cmovle | Cmovo | Cmovno | Cmovp | Cmovnp
			| Cmovs | Cmovns => {
				// the source is read (and can fault) whether or not the move happens
				let v = self.read_op(1)?;
				if self.cond(self.ins.condition_code()) {
					self.write_op(0, v)
				} else if self.op_bits(0) == 32 {
					// a 32-bit destination is written (zero-extended) either way
					let r = self.ins.op_register(0);
					let cur = self.reg_get(r);
					self.reg_set(r, cur);
					Ok(())
				} else {
					Ok(())
				}
			}
			Seta | Setae | Setb | Setbe | Sete | Setne | Setg | Setge | Setl | Setle | Seto | Setno | Setp | Setnp | Sets | Setns => {
				let v = self.cond(self.ins.condition_code()) as u64;
				self.write_op(0, v)
			}
			Daa | Das | Aaa | Aas | Aam | Aad => self.bcd(),
			Crc32 => {
				let n = self.op_bits(1) / 8;
				let src = self.read_op(1)?;
				let mut crc = self.read_op(0)? as u32;
				for i in 0..n {
					crc ^= (src >> (i * 8)) as u8 as u32;
					for _ in 0..8 {
						crc = (crc >> 1) ^ (0x82F6_3B78 & (crc & 1).wrapping_neg());
					}
				}
				let r = self.ins.op_register(0);
				let (i, _) = Self::reg_loc(r);
				self.gset(i, 32, crc as u64);
				Ok(())
			}
			Movbe => {
				let bits = self.op_bits(0).max(self.op_bits(1));
				let v = self.read_op(1)?;
				let r = match bits {
					16 => (v as u16).swap_bytes() as u64,
					32 => (v as u32).swap_bytes() as u64,
					_ => v.swap_bytes(),
				};
				self.write_op(0, r)
			}
			Xlatb => {
				let n = 1;
				let a = self.mem_lin(n)?;
				let v = self.read_mem(a, 1)?;
				self.gset(RAX, 8, v);
				Ok(())
			}
			// the 0F 0D prefetch group needs a memory operand; a register form is #UD
			Reservednop if matches!(code, Code::Reservednop_rm16_r16_0F0D | Code::Reservednop_rm32_r32_0F0D | Code::Reservednop_rm64_r64_0F0D)
				&& self.ins.op0_kind() == OpKind::Register =>
			{
				Err(fault(vector::UD))
			}
			// F3 REX.B 90 decodes as PAUSE, but the CPU runs it as XCHG r8, rAX
			Pause if self.rex() & 1 != 0 => {
				let bits = if self.rex() & 8 != 0 { 64 } else if self.has_prefix(0x66) { 16 } else { 32 };
				let (a, b) = (self.gget(RAX, bits), self.gget(8, bits));
				self.gset(RAX, bits, b);
				self.gset(8, bits, a);
				Ok(())
			}
			Wait => {
				let (cr0, sw) = (self.cpu.sys.cr0, self.cpu.fpu.sw);
				if cr0 & crate::system::CR0_TS != 0 && cr0 & crate::system::CR0_MP != 0 {
					return Err(fault(vector::NM));
				}
				// a pending unmasked x87 exception is reported at the next WAIT
				if sw & 0x80 != 0 && cr0 & crate::system::CR0_NE != 0 {
					return Err(fault(vector::MF));
				}
				Ok(())
			}
			// the 0F 0D prefetches (PREFETCHW is advertised, the reserved hints run as it does) and
			// the hint-space encodings of features CPUID leaves out: CLDEMOTE and PREFETCHIT0/1 in
			// 0F 1C and 0F 18, RDSSP in F3 0F 1E with shadow stacks off
			Nop | Pause | Reservednop | Fnop | Endbr32 | Endbr64 | Prefetchnta | Prefetcht0 | Prefetcht1 | Prefetcht2 | Lfence
			| Mfence | Sfence | Prefetch | Prefetchw | Prefetchwt1 | Prefetchit0 | Prefetchit1 | Cldemote | Rdsspd | Rdsspq => Ok(()),
			// CLWB writes a line back: only the address check is visible
			Clwb => {
				let a = self.mem_lin(1)?;
				self.read_mem(a, 1).map(|_| ())
			}
			Rol | Ror | Rcl | Rcr | Shl | Sal | Shr | Sar => self.shift(),
			Shld | Shrd => self.shift_double(),
			Mul | Imul | Div | Idiv => self.muldiv(),
			Bt | Bts | Btr | Btc => self.bit_test(),
			Bsf | Bsr => {
				let bits = self.op_bits(0);
				let src = self.read_op(1)? & mask(bits);
				if src == 0 {
					self.set_flags(ZF, ZF);
					return Ok(());
				}
				let r = if self.ins.mnemonic() == Bsf { src.trailing_zeros() } else { 63 - src.leading_zeros() } as u64;
				self.set_flags(ZF, 0);
				self.write_op(0, r)
			}
			Andn | Bextr | Blsi | Blsmsk | Blsr | Bzhi | Mulx | Pdep | Pext | Rorx | Sarx | Shlx | Shrx | Lzcnt | Tzcnt | Popcnt
			| Adcx | Adox => self.bmi(),
			Jo | Jno | Jb | Jae | Je | Jne | Jbe | Ja | Js | Jns | Jp | Jnp | Jl | Jge | Jle | Jg => {
				if self.cond(self.ins.condition_code()) {
					self.branch(self.ins.near_branch_target())?;
				}
				Ok(())
			}
			Jmp => {
				if self.is_far() {
					return self.far_jmp_call(false);
				}
				let t = if self.ins.op_kind(0) == OpKind::Register || self.ins.op_kind(0) == OpKind::Memory {
					self.read_op(0)?
				} else {
					self.ins.near_branch_target()
				};
				self.branch(t)
			}
			Call => {
				if self.is_far() {
					return self.far_jmp_call(true);
				}
				let size = (-self.ins.stack_pointer_increment()) as usize;
				let t = if self.ins.op_kind(0) == OpKind::Register || self.ins.op_kind(0) == OpKind::Memory {
					self.read_op(0)?
				} else {
					self.ins.near_branch_target()
				};
				let ret = self.next;
				self.branch(t)?;
				self.push(ret, size)
			}
			Ret => {
				let size = match code {
					Code::Retnw | Code::Retnw_imm16 => 2,
					Code::Retnd | Code::Retnd_imm16 => 4,
					_ => 8,
				};
				let t = self.pop(size)?;
				self.branch(t)?;
				if matches!(code, Code::Retnw_imm16 | Code::Retnd_imm16 | Code::Retnq_imm16) {
					let sb = self.stack_bits();
					let sp = self.gget(RSP, sb).wrapping_add(self.ins.immediate16() as u64);
					self.gset(RSP, sb, sp);
				}
				Ok(())
			}
			Loop | Loope | Loopne => {
				let a = self.asz;
				let c = self.gget(RCX, a).wrapping_sub(1) & mask(a);
				self.gset(RCX, a, c);
				let mut m = self.ins.mnemonic();
				// AMD Zen: on LOOPE/LOOPNE the last F2 or F3 prefix picks the condition
				// (F2 not equal, F3 equal), whatever the opcode says
				if self.cpu.amd && m != Loop {
					match self.prefixes().filter(|b| matches!(b, 0xF2 | 0xF3)).last() {
						Some(0xF2) => m = Loopne,
						Some(0xF3) => m = Loope,
						_ => {}
					}
				}
				let take = c != 0
					&& match m {
						Loope => self.flag(ZF),
						Loopne => !self.flag(ZF),
						_ => true,
					};
				if take {
					self.branch(self.ins.near_branch_target())?;
				}
				Ok(())
			}
			Jcxz | Jecxz | Jrcxz => {
				if self.gget(RCX, self.asz) == 0 {
					self.branch(self.ins.near_branch_target())?;
				}
				Ok(())
			}
			Push => {
				if self.ins.op_kind(0) == OpKind::Register {
					let r = self.ins.op_register(0);
					if r.is_segment_register() {
						return self.push_sreg(r);
					}
				}
				let size = (-self.ins.stack_pointer_increment()) as usize;
				let v = self.read_op(0)?;
				self.push(v, size)
			}
			Pop => {
				if self.ins.op_kind(0) == OpKind::Register {
					let r = self.ins.op_register(0);
					if r.is_segment_register() {
						return self.pop_sreg(r);
					}
				}
				let size = self.ins.stack_pointer_increment() as usize;
				let v = self.pop(size)?;
				self.write_op(0, v)
			}
			Pusha | Pushad => {
				let (bits, size) = if self.ins.mnemonic() == Pusha { (16, 2) } else { (32, 4) };
				let sp = self.gget(RSP, bits);
				for i in 0..8 {
					let v = if i == RSP { sp } else { self.gget(i, bits) };
					self.push(v, size)?;
				}
				Ok(())
			}
			Popa | Popad => {
				let (bits, size) = if self.ins.mnemonic() == Popa { (16, 2) } else { (32, 4) };
				for i in (0..8).rev() {
					let v = self.pop(size)?;
					if i != RSP {
						self.gset(i, bits, v);
					}
				}
				Ok(())
			}
			Leave => {
				let size = match code {
					Code::Leavew => 2,
					Code::Leaved => 4,
					_ => 8,
				};
				let sb = self.stack_bits();
				let bp = self.gget(RBP, sb);
				self.gset(RSP, sb, bp);
				let v = self.pop(size)?;
				self.gset(RBP, size as u32 * 8, v);
				Ok(())
			}
			Movsb | Movsw | Movsq | Stosb | Stosw | Stosd | Stosq | Lodsb | Lodsw | Lodsd | Lodsq | Cmpsb | Cmpsw | Cmpsq
			| Scasb | Scasw | Scasd | Scasq => self.string(),
			Movsd | Cmpsd if code.is_string_instruction() => self.string(),
			_ => self.sys_or_fp_cold(),
		}
	}

	#[inline(always)]
	fn alu2(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let bits = self.op_bits(0);
		let a = self.read_op(0)?;
		let b = self.read_op(1)? & mask(bits);
		let c = self.flag(CF) as u64;
		let (r, f) = match m {
			Add => add(a, b, 0, bits),
			Adc => add(a, b, c, bits),
			Sub | Cmp => sub(a, b, 0, bits),
			Sbb => sub(a, b, c, bits),
			And | Test => (a & b, logic(a & b, bits)),
			Or => (a | b, logic(a | b, bits)),
			_ => (a ^ b, logic(a ^ b, bits)),
		};
		if !matches!(m, Cmp | Test) {
			self.write_op(0, r)?;
		}
		self.set_flags(ARITH, f);
		Ok(())
	}

	#[inline(always)]
	fn alu1(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let bits = self.op_bits(0);
		let a = self.read_op(0)?;
		match self.ins.mnemonic() {
			Inc => {
				let (r, f) = add(a, 1, 0, bits);
				self.write_op(0, r)?;
				self.set_flags(ARITH & !CF, f);
			}
			Dec => {
				let (r, f) = sub(a, 1, 0, bits);
				self.write_op(0, r)?;
				self.set_flags(ARITH & !CF, f);
			}
			Neg => {
				let (r, f) = sub(0, a, 0, bits);
				self.write_op(0, r)?;
				self.set_flags(ARITH, f);
			}
			_ => self.write_op(0, !a & mask(bits))?,
		}
		Ok(())
	}

	fn acc_reg(bits: u32) -> Register {
		match bits {
			8 => Register::AL,
			16 => Register::AX,
			32 => Register::EAX,
			_ => Register::RAX,
		}
	}

	fn cmpxchg(&mut self) -> Result<(), Fault> {
		let bits = self.op_bits(0);
		let acc = self.gget(RAX, bits);
		let d = self.read_op(0)?;
		let s = self.read_op(1)?;
		let (_, f) = sub(acc, d, 0, bits);
		if acc == d {
			self.write_op(0, s)?;
		} else {
			// a memory destination is written back unchanged (the locked cycle always writes)
			if self.ins.op_kind(0) == OpKind::Memory {
				self.write_op(0, d)?;
			}
			self.reg_set(Self::acc_reg(bits), d);
		}
		self.set_flags(ARITH, f);
		Ok(())
	}

	#[cold]
	#[inline(never)]
	fn cmpxchg_wide(&mut self, wide: bool) -> Result<(), Fault> {
		let (bits, n) = if wide { (64u32, 16usize) } else { (32, 8) };
		let off = self.ea();
		if wide && off & 15 != 0 {
			return Err(self.gp(0));
		}
		let a = self.mem_lin(n as u64)?;
		let mut b = [0u8; 16];
		self.read_bytes(a, &mut b[..n])?;
		let half = n / 2;
		let lo = u64::from_le_bytes({
			let mut t = [0u8; 8];
			t[..half].copy_from_slice(&b[..half]);
			t
		});
		let hi = u64::from_le_bytes({
			let mut t = [0u8; 8];
			t[..half].copy_from_slice(&b[half..n]);
			t
		});
		if self.gget(RAX, bits) == lo && self.gget(RDX, bits) == hi {
			let mut w = [0u8; 16];
			w[..half].copy_from_slice(&self.gget(RBX, bits).to_le_bytes()[..half]);
			w[half..n].copy_from_slice(&self.gget(RCX, bits).to_le_bytes()[..half]);
			self.write_bytes(a, &w[..n])?;
			self.set_flags(ZF, ZF);
		} else {
			self.write_bytes(a, &b[..n])?;
			self.gset(RAX, bits, lo);
			self.gset(RDX, bits, hi);
			self.set_flags(ZF, 0);
		}
		Ok(())
	}

	#[cold]
	#[inline(never)]
	fn bcd(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let al = self.gget(RAX, 8);
		let ah = (self.cpu.gpr[RAX] >> 8) & 0xFF;
		let cf = self.flag(CF);
		let af = self.flag(AF);
		match self.ins.mnemonic() {
			Daa | Das => {
				let up = self.ins.mnemonic() == Daa;
				let mut v = al;
				let mut ncf = false;
				let mut naf = false;
				if (al & 0xF) > 9 || af {
					let t = if up { v + 6 } else { v.wrapping_sub(6) };
					ncf = cf || t > 0xFF;
					v = t & 0xFF;
					naf = true;
				}
				if al > 0x99 || cf {
					v = if up { v + 0x60 } else { v.wrapping_sub(0x60) } & 0xFF;
					ncf = true;
				} else if up {
					ncf = false;
				}
				self.gset(RAX, 8, v);
				let f = szp(v, 8) | if ncf { CF } else { 0 } | if naf { AF } else { 0 };
				self.set_flags(ARITH, f);
			}
			Aaa | Aas => {
				let mut ax = self.gget(RAX, 16);
				let adj = (al & 0xF) > 9 || af;
				if adj {
					if self.ins.mnemonic() == Aaa {
						ax = ax.wrapping_add(0x106);
					} else {
						ax = ax.wrapping_sub(6);
						ax = (ax & 0xFF) | ((((ax >> 8).wrapping_sub(1)) & 0xFF) << 8);
					}
				}
				ax = (ax & 0xFF0F) & 0xFFFF;
				self.gset(RAX, 16, ax);
				let f = szp(ax & 0xFF, 8) | if adj { CF | AF } else { 0 };
				self.set_flags(ARITH, f);
			}
			Aam => {
				let d = self.ins.immediate8() as u64;
				if d == 0 {
					return Err(fault(vector::DE));
				}
				let (q, r) = (al / d, al % d);
				self.gset(RAX, 16, (q << 8) | r);
				self.set_flags(ARITH, szp(r, 8));
			}
			_ => {
				let d = self.ins.immediate8() as u64;
				let v = (al + ah * d) & 0xFF;
				self.gset(RAX, 16, v);
				self.set_flags(ARITH, szp(v, 8));
			}
		}
		Ok(())
	}

	fn shift(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let bits = self.op_bits(0);
		let v = self.read_op(0)? & mask(bits);
		let cnt = self.read_op(1)? & if bits == 64 { 0x3F } else { 0x1F };
		let m = mask(bits);
		let cf_in = self.flag(CF) as u64;
		let msb = |x: u64| (x >> (bits - 1)) & 1;
		let (res, fmask, f) = match self.ins.mnemonic() {
			Rol | Ror => {
				if cnt == 0 {
					return self.rewrite_reg();
				}
				let c = (cnt % bits as u64) as u32;
				let r = if self.ins.mnemonic() == Rol {
					if c == 0 { v } else { ((v << c) | (v >> (bits - c))) & m }
				} else if c == 0 {
					v
				} else {
					((v >> c) | (v << (bits - c))) & m
				};
				let (cf, of) = if self.ins.mnemonic() == Rol {
					let cf = r & 1;
					(cf, msb(r) ^ cf)
				} else {
					(msb(r), msb(r) ^ ((r >> (bits - 2)) & 1))
				};
				(r, CF | OF, cf * CF | of * OF)
			}
			Rcl | Rcr => {
				let c = match bits {
					8 => cnt % 9,
					16 => cnt % 17,
					_ => cnt,
				} as u32;
				if c == 0 && cnt != 0 {
					// the rotate is a no-op, but the host CPU still recomputes OF from the
					// unchanged value
					let of = if self.ins.mnemonic() == Rcl { msb(v) ^ cf_in } else { msb(v) ^ ((v >> (bits - 2)) & 1) };
					self.set_flags(OF, of * OF);
					return self.rewrite_reg();
				}
				if c == 0 {
					return self.rewrite_reg();
				}
				let w = bits + 1;
				let wm: u128 = (1u128 << w) - 1;
				let full = ((cf_in as u128) << bits) | v as u128;
				let rot = if self.ins.mnemonic() == Rcl {
					((full << c) | (full >> (w - c))) & wm
				} else {
					((full >> c) | (full << (w - c))) & wm
				};
				let r = (rot as u64) & m;
				let cf = ((rot >> bits) & 1) as u64;
				let of = if self.ins.mnemonic() == Rcl { msb(r) ^ cf } else { msb(r) ^ ((r >> (bits - 2)) & 1) };
				(r, CF | OF, cf * CF | of * OF)
			}
			Shl | Sal => {
				if cnt == 0 {
					return self.rewrite_reg();
				}
				let wide = (v as u128) << cnt;
				let r = (wide as u64) & m;
				let cf = ((wide >> bits) & 1) as u64;
				(r, ARITH, szp(r, bits) | cf * CF | (msb(r) ^ cf) * OF)
			}
			Shr => {
				if cnt == 0 {
					return self.rewrite_reg();
				}
				let r = if cnt >= bits as u64 { 0 } else { v >> cnt };
				let cf = if cnt - 1 >= 64 { 0 } else { (v >> (cnt - 1)) & 1 };
				(r, ARITH, szp(r, bits) | cf * CF | msb(v) * OF)
			}
			_ => {
				if cnt == 0 {
					return self.rewrite_reg();
				}
				let sv = sext(v, bits);
				let r = ((sv >> cnt.min(63)) as u64) & m;
				let cf = ((sv >> (cnt - 1).min(63)) as u64) & 1;
				(r, ARITH, szp(r, bits) | cf * CF)
			}
		};
		self.write_op(0, res)?;
		self.set_flags(fmask, f);
		Ok(())
	}

	/// A count of zero leaves the operand alone, but a 32-bit register is still written
	/// (its upper half cleared in 64-bit mode).
	fn rewrite_reg(&mut self) -> Result<(), Fault> {
		if self.ins.op_kind(0) == OpKind::Register && self.op_bits(0) == 32 {
			let r = self.ins.op_register(0);
			let v = self.reg_get(r);
			self.reg_set(r, v);
		}
		Ok(())
	}

	fn shift_double(&mut self) -> Result<(), Fault> {
		let bits = self.op_bits(0);
		let d = self.read_op(0)? & mask(bits);
		let s = self.read_op(1)? & mask(bits);
		let c = (self.read_op(2)? & if bits == 64 { 0x3F } else { 0x1F }) as u32;
		if c == 0 {
			return self.rewrite_reg();
		}
		let m = mask(bits);
		let left = self.ins.mnemonic() == Mnemonic::Shld;
		let (r, cf) = if bits == 16 && c > 16 {
			// counts 17..31 are undefined; the host CPU (AMD Zen 4) shifts the source
			// concatenated with itself and clears CF
			let t = (s << 16) | s;
			let r = if left { ((t << (c - 16)) >> 16) & 0xFFFF } else { (t >> (c - 16)) & 0xFFFF };
			(r, 0)
		} else if bits == 16 {
			if left {
				let t = (d << 16) | s;
				(((t << c) >> 16) & 0xFFFF, (t >> (32 - c)) & 1)
			} else {
				let t = (s << 16) | d;
				((t >> c) & 0xFFFF, (t >> (c - 1)) & 1)
			}
		} else if left {
			(((d << c) | (s >> (bits - c))) & m, (d >> (bits - c)) & 1)
		} else {
			(((d >> c) | (s << (bits - c))) & m, (d >> (c - 1)) & 1)
		};
		let of = ((r ^ d) >> (bits - 1)) & 1;
		self.write_op(0, r)?;
		self.set_flags(ARITH, szp(r, bits) | cf * CF | of * OF);
		Ok(())
	}

	fn muldiv(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		if m == Imul && self.ins.op_count() > 1 {
			let bits = self.op_bits(0);
			let (a, b) = if self.ins.op_count() == 2 {
				(self.read_op(0)?, self.read_op(1)?)
			} else {
				(self.read_op(1)?, self.ins.immediate(2))
			};
			let p = sext(a, bits) as i128 * sext(b, bits) as i128;
			let r = (p as u64) & mask(bits);
			let ov = p != sext(r, bits) as i128;
			self.write_op(0, r)?;
			let f = szp(r, bits) | if ov { CF | OF } else { 0 };
			self.set_flags(ARITH, f);
			return Ok(());
		}
		let bits = self.op_bits(0);
		let src = self.read_op(0)? & mask(bits);
		let mk = mask(bits);
		match m {
			Mul | Imul => {
				let a = self.gget(RAX, bits);
				let (lo, hi, ov) = if m == Mul {
					let p = a as u128 * src as u128;
					((p as u64) & mk, ((p >> bits) as u64) & mk, (p >> bits) != 0)
				} else {
					let p = sext(a, bits) as i128 * sext(src, bits) as i128;
					let lo = (p as u64) & mk;
					((p as u64) & mk, ((p >> bits) as u64) & mk, p != sext(lo, bits) as i128)
				};
				if bits == 8 {
					self.gset(RAX, 16, (hi << 8) | lo);
				} else {
					self.gset(RAX, bits, lo);
					self.gset(RDX, bits, hi);
				}
				let f = szp(lo, bits) | if ov { CF | OF } else { 0 };
				self.set_flags(ARITH, f);
			}
			_ => {
				if src == 0 {
					return Err(fault(vector::DE));
				}
				let (nlo, nhi) = if bits == 8 {
					(self.gget(RAX, 8), (self.cpu.gpr[RAX] >> 8) & 0xFF)
				} else {
					(self.gget(RAX, bits), self.gget(RDX, bits))
				};
				let n = ((nhi as u128) << bits) | nlo as u128;
				let (q, r) = if m == Div {
					let q = n / src as u128;
					if q > mk as u128 {
						return Err(fault(vector::DE));
					}
					(q as u64, (n % src as u128) as u64)
				} else {
					// sign-extend the 2*bits dividend
					let sh = 128 - 2 * bits;
					let sn = ((n << sh) as i128) >> sh;
					let sd = sext(src, bits) as i128;
					let q = sn.checked_div(sd).ok_or(fault(vector::DE))?;
					let lim = 1i128 << (bits - 1);
					if q >= lim || q < -lim {
						return Err(fault(vector::DE));
					}
					((q as u64) & mk, ((sn % sd) as u64) & mk)
				};
				if bits == 8 {
					self.gset(RAX, 16, (r << 8) | q);
				} else {
					self.gset(RAX, bits, q);
					self.gset(RDX, bits, r);
				}
			}
		}
		Ok(())
	}

	fn bit_test(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let bits = self.op_bits(0);
		let n = bits as u64 / 8;
		let off = self.read_op(1)?;
		let bit = off & (bits as u64 - 1);
		let mem = if self.ins.op_kind(0) == OpKind::Memory {
			let ea = if is_imm(self.ins.op_kind(1)) {
				self.ea()
			} else {
				// a register bit offset is signed and reaches outside the addressed operand
				let so = sext(off, bits) >> bits.trailing_zeros();
				self.ea().wrapping_add((so as u64).wrapping_mul(n)) & mask(self.asz)
			};
			Some(self.linear(seg_index(self.ins.memory_segment()), ea, n)?)
		} else {
			None
		};
		let v = match mem {
			Some(a) => self.read_mem(a, n as usize)?,
			None => self.read_op(0)?,
		};
		let cf = (v >> bit) & 1;
		let r = match self.ins.mnemonic() {
			Bts => v | (1 << bit),
			Btr => v & !(1 << bit),
			Btc => v ^ (1 << bit),
			_ => v,
		};
		if self.ins.mnemonic() != Bt {
			match mem {
				Some(a) => self.write_mem(a, n as usize, r)?,
				None => self.write_op(0, r)?,
			}
		}
		self.set_flags(CF, cf * CF);
		Ok(())
	}

	#[cold]
	#[inline(never)]
	fn bmi(&mut self) -> Result<(), Fault> {
		use Mnemonic::*;
		let m = self.ins.mnemonic();
		let bits = self.op_bits(0);
		let mk = mask(bits);
		let msb = |x: u64| x & sign(bits) != 0;
		let sz = |r: u64| (if r & mk == 0 { ZF } else { 0 }) | if msb(r) { SF } else { 0 };
		match m {
			Andn => {
				let r = !self.read_op(1)? & self.read_op(2)? & mk;
				self.write_op(0, r)?;
				self.set_flags(CF | OF | SF | ZF, sz(r));
			}
			Bextr => {
				let src = self.read_op(1)? & mk;
				let ctl = self.read_op(2)?;
				let (start, len) = ((ctl & 0xFF) as u32, ((ctl >> 8) & 0xFF) as u32);
				let r = if start >= 64 { 0 } else { (src >> start) & if len >= 64 { u64::MAX } else { (1u64 << len) - 1 } } & mk;
				self.write_op(0, r)?;
				self.set_flags(CF | OF | ZF, if r == 0 { ZF } else { 0 });
			}
			Blsi | Blsmsk | Blsr => {
				let s = self.read_op(1)? & mk;
				let r = match m {
					Blsi => s.wrapping_neg() & s,
					Blsmsk => s.wrapping_sub(1) ^ s,
					_ => s.wrapping_sub(1) & s,
				} & mk;
				let cf = if m == Blsi { s != 0 } else { s == 0 };
				self.write_op(0, r)?;
				self.set_flags(CF | OF | SF | ZF, sz(r) | if cf { CF } else { 0 });
			}
			Bzhi => {
				let s = self.read_op(1)? & mk;
				let n = (self.read_op(2)? & 0xFF) as u32;
				let (r, cf) = if n < bits { (s & ((1u64 << n) - 1), 0) } else { (s, CF) };
				self.write_op(0, r)?;
				self.set_flags(CF | OF | SF | ZF, sz(r) | cf);
			}
			Mulx => {
				let s = self.read_op(2)? & mk;
				let p = self.gget(RDX, bits) as u128 * s as u128;
				self.write_op(1, (p as u64) & mk)?;
				self.write_op(0, ((p >> bits) as u64) & mk)?;
			}
			Pdep | Pext => {
				let s = self.read_op(1)? & mk;
				let msk = self.read_op(2)? & mk;
				let mut r = 0u64;
				let mut k = 0;
				for i in 0..bits {
					if msk >> i & 1 == 0 {
						continue;
					}
					if m == Pdep {
						r |= ((s >> k) & 1) << i;
					} else {
						r |= ((s >> i) & 1) << k;
					}
					k += 1;
				}
				self.write_op(0, r)?;
			}
			Rorx => {
				let s = self.read_op(1)? & mk;
				let c = (self.ins.immediate(2) as u32) & (bits - 1);
				let r = if c == 0 { s } else { ((s >> c) | (s << (bits - c))) & mk };
				self.write_op(0, r)?;
			}
			Sarx | Shlx | Shrx => {
				let s = self.read_op(1)? & mk;
				let c = (self.read_op(2)? as u32) & (bits - 1);
				let r = match m {
					Sarx => (sext(s, bits) >> c) as u64,
					Shlx => s << c,
					_ => s >> c,
				} & mk;
				self.write_op(0, r)?;
			}
			Lzcnt | Tzcnt | Popcnt => {
				let s = self.read_op(1)? & mk;
				let r = match m {
					Lzcnt => (s.leading_zeros() - (64 - bits)) as u64,
					Tzcnt => s.trailing_zeros().min(bits) as u64,
					_ => s.count_ones() as u64,
				};
				self.write_op(0, r)?;
				if m == Popcnt {
					self.set_flags(ARITH, if s == 0 { ZF } else { 0 });
				} else {
					self.set_flags(CF | ZF, if s == 0 { CF } else { 0 } | if r == 0 { ZF } else { 0 });
				}
			}
			_ => {
				let fl = if m == Adcx { CF } else { OF };
				let a = self.read_op(0)? & mk;
				let b = self.read_op(1)? & mk;
				let w = a as u128 + b as u128 + self.flag(fl) as u128;
				self.write_op(0, (w as u64) & mk)?;
				self.set_flags(fl, if w >> bits != 0 { fl } else { 0 });
			}
		}
		Ok(())
	}

	fn max_chunk_elems(&self, seg: usize, off: u64, lin: u64, size: u64, asz: u32) -> u64 {
		let max_page = (0x1000 - (lin & 0xFFF)) / size;
		let max_off = if self.is64() {
			mask(asz)
		} else if self.cpu.sys.seg_attr[seg] & 0x1C == 0x14 {
			let upper = if self.cpu.seg[seg].big { 0xFFFF_FFFFu64 } else { 0xFFFFu64 };
			upper.min(mask(asz))
		} else {
			(self.cpu.seg[seg].limit as u64).min(mask(asz))
		};
		let rem = max_off.saturating_sub(off);
		let max_seg = if rem == u64::MAX { u64::MAX / size } else { (rem + 1) / size };
		max_page.min(max_seg)
	}

	#[inline(always)]
	fn load_le_elem(slice: &[u8], idx: usize, size: usize) -> u64 {
		let off = idx * size;
		match size {
			1 => slice[off] as u64,
			2 => u16::from_le_bytes([slice[off], slice[off + 1]]) as u64,
			4 => u32::from_le_bytes([slice[off], slice[off + 1], slice[off + 2], slice[off + 3]]) as u64,
			_ => u64::from_le_bytes([
				slice[off], slice[off + 1], slice[off + 2], slice[off + 3],
				slice[off + 4], slice[off + 5], slice[off + 6], slice[off + 7],
			]),
		}
	}

	/// Bulk page-slice executor for forward REP STOS / MOVS / SCAS / CMPS.
	#[inline(always)]
	fn is_mmio_phys(addr: u64) -> bool {
		(addr >= 0xA0000 && addr < 0xC0000) || addr >= 0xC000_0000
	}

	/// Kept out-of-line so single-element string instructions do not allocate a 4 KiB buffer.
	/// Returns `Ok(true)` when the entire REP instruction is finished, or `Ok(false)` to
	/// continue with the single-element loop (e.g. MMIO, overlap, or 1-element page tail).
	#[inline(never)]
	fn string_rep_bulk(
		&mut self,
		m: Mnemonic,
		size: u64,
		bits: u32,
		a: u32,
		f2: bool,
		src_seg: usize,
		paging: bool,
	) -> Result<bool, Fault> {
		use Mnemonic::*;
		let wbits = a;
		let mut bulk_buf = std::mem::MaybeUninit::<[u8; 4096]>::uninit();
		let buf_ptr = bulk_buf.as_mut_ptr() as *mut u8;
		let mut stos_filled = 0usize;
		loop {
			let count = self.gget(RCX, a);
			if count == 0 {
				return Ok(true);
			}
			if count < 2 {
				return Ok(false);
			}
			let si = self.gget(RSI, a);
			let di = self.gget(RDI, a);
			match m {
				Stosb | Stosw | Stosd | Stosq => {
					let d_lin = self.linear(ES, di, size)?;
					let d_phys = if paging { self.xlate(d_lin, Access::Write)? } else { d_lin };
					let chunk_elems = count.min(self.max_chunk_elems(ES, di, d_lin, size, a));
					if chunk_elems < 2 {
						return Ok(false);
					}
					if Self::is_mmio_phys(d_phys) {
						let pat = self.gget(RAX, bits).to_le_bytes();
						let sz = size as usize;
						let mut done = 0u64;
						while done < chunk_elems {
							let off = done * size;
							if !self.bus.write(d_phys + off, &pat[..sz]) {
								break;
							}
							done += 1;
						}
						if done == 0 {
							return Ok(false);
						}
						self.gset(RDI, wbits, di.wrapping_add(done * size) & mask(a));
						let c = count - done;
						self.gset(RCX, wbits, c);
						self.cpu.journal.clear();
						self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
						if done < chunk_elems {
							return Ok(false);
						}
						if c == 0 {
							return Ok(true);
						}
						continue;
					}
					let chunk_bytes = (chunk_elems * size) as usize;
					let mut probe = [0u8; 1];
					if !self.bus.peek(d_phys, &mut probe) {
						return Ok(false);
					}
					let v = self.gget(RAX, bits);
					if v == 0 {
						static ZERO_PAGE: [u8; 4096] = [0u8; 4096];
						if !self.bus.write(d_phys, &ZERO_PAGE[..chunk_bytes]) {
							return Ok(false);
						}
					} else {
						if chunk_bytes > stos_filled {
							let mut off = stos_filled;
							// SAFETY: chunk_bytes <= 4096 (bounded by max_chunk_elems to one page)
							// and this loop only writes to buf_ptr[off..chunk_bytes].
							unsafe {
								match size {
									1 => std::ptr::write_bytes(buf_ptr.add(off), v as u8, chunk_bytes - off),
									2 => {
										let w = (v as u16) as u64;
										let pat64 = (w | (w << 16) | (w << 32) | (w << 48)).to_le();
										while off + 8 <= chunk_bytes {
											std::ptr::write_unaligned(buf_ptr.add(off) as *mut u64, pat64);
											off += 8;
										}
										let pat = (v as u16).to_le_bytes();
										while off < chunk_bytes {
											std::ptr::copy_nonoverlapping(pat.as_ptr(), buf_ptr.add(off), 2);
											off += 2;
										}
									}
									4 => {
										let d = (v as u32) as u64;
										let pat64 = (d | (d << 32)).to_le();
										while off + 8 <= chunk_bytes {
											std::ptr::write_unaligned(buf_ptr.add(off) as *mut u64, pat64);
											off += 8;
										}
										if off < chunk_bytes {
											let pat = (v as u32).to_le_bytes();
											std::ptr::copy_nonoverlapping(pat.as_ptr(), buf_ptr.add(off), 4);
										}
									}
									_ => {
										let pat64 = v.to_le();
										while off < chunk_bytes {
											std::ptr::write_unaligned(buf_ptr.add(off) as *mut u64, pat64);
											off += 8;
										}
									}
								}
							}
							stos_filled = chunk_bytes;
						}
						// SAFETY: bytes 0..stos_filled (with chunk_bytes <= stos_filled) are initialized.
						let slice = unsafe { std::slice::from_raw_parts(buf_ptr, chunk_bytes) };
						if !self.bus.write(d_phys, slice) {
							return Ok(false);
						}
					}
					self.gset(RDI, wbits, di.wrapping_add(chunk_bytes as u64) & mask(a));
					let c = count - chunk_elems;
					self.gset(RCX, wbits, c);
					self.cpu.journal.clear();
					self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
					if c == 0 {
						return Ok(true);
					}
				}
				Movsb | Movsw | Movsd | Movsq => {
					let s_lin = self.linear(src_seg, si, size)?;
					let s_phys = if paging { self.xlate(s_lin, Access::Read)? } else { s_lin };
					let d_lin = self.linear(ES, di, size)?;
					let d_phys = if paging { self.xlate(d_lin, Access::Write)? } else { d_lin };
					let chunk_elems = count
						.min(self.max_chunk_elems(src_seg, si, s_lin, size, a))
						.min(self.max_chunk_elems(ES, di, d_lin, size, a));
					if chunk_elems < 2 {
						return Ok(false);
					}
					if Self::is_mmio_phys(s_phys) || Self::is_mmio_phys(d_phys) {
						// VGA Write Mode 1 relies on each read loading the 4-plane latch
						// before the matching write stamps it; never batch read(0..N) then write(0..N).
						let sz = size as usize;
						let mut elem = [0u8; 8];
						let elem_buf = &mut elem[..sz];
						let mut done = 0u64;
						while done < chunk_elems {
							let off = done * size;
							if !self.bus.read(s_phys + off, elem_buf) || !self.bus.write(d_phys + off, elem_buf) {
								break;
							}
							done += 1;
						}
						if done == 0 {
							return Ok(false);
						}
						let done_bytes = done * size;
						self.gset(RSI, wbits, si.wrapping_add(done_bytes) & mask(a));
						self.gset(RDI, wbits, di.wrapping_add(done_bytes) & mask(a));
						let c = count - done;
						self.gset(RCX, wbits, c);
						self.cpu.journal.clear();
						self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
						if done < chunk_elems {
							return Ok(false);
						}
						if c == 0 {
							return Ok(true);
						}
						continue;
					}
					let chunk_bytes = (chunk_elems * size) as usize;
					// Forward overlap (s_phys < d_phys < s_phys + chunk_bytes) repeats
					// earlier elements in element-by-element order; keep slow path there.
					let no_hazard = d_phys <= s_phys || d_phys >= s_phys.wrapping_add(chunk_bytes as u64);
					let mut probe = [0u8; 1];
					if !no_hazard || !self.bus.peek(s_phys, &mut probe) || !self.bus.peek(d_phys, &mut probe) {
						return Ok(false);
					}
					// SAFETY: chunk_bytes <= 4096; bus.read populates slice before bus.write reads it.
					let slice = unsafe { std::slice::from_raw_parts_mut(buf_ptr, chunk_bytes) };
					if !self.bus.read(s_phys, slice) || !self.bus.write(d_phys, slice) {
						return Ok(false);
					}
					self.gset(RSI, wbits, si.wrapping_add(chunk_bytes as u64) & mask(a));
					self.gset(RDI, wbits, di.wrapping_add(chunk_bytes as u64) & mask(a));
					let c = count - chunk_elems;
					self.gset(RCX, wbits, c);
					self.cpu.journal.clear();
					self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
					if c == 0 {
						return Ok(true);
					}
				}
				Scasb | Scasw | Scasd | Scasq => {
					let d_lin = self.linear(ES, di, size)?;
					let d_phys = if paging { self.xlate(d_lin, Access::Read)? } else { d_lin };
					let chunk_elems = count.min(self.max_chunk_elems(ES, di, d_lin, size, a));
					if chunk_elems < 2 {
						return Ok(false);
					}
					let target = self.gget(RAX, bits);
					if Self::is_mmio_phys(d_phys) {
						let sz = size as usize;
						let mut elem = [0u8; 8];
						let mut done = 0u64;
						let mut stopped = false;
						let mut last_f = 0u64;
						while done < chunk_elems {
							if !self.bus.read(d_phys + done * size, &mut elem[..sz]) {
								break;
							}
							let val = u64::from_le_bytes(elem);
							let (_, f) = sub(target, val, 0, bits);
							last_f = f;
							done += 1;
							if (f2 && (f & ZF != 0)) || (!f2 && (f & ZF == 0)) {
								stopped = true;
								break;
							}
						}
						if done == 0 {
							return Ok(false);
						}
						self.set_flags(ARITH, last_f);
						self.gset(RDI, wbits, di.wrapping_add(done * size) & mask(a));
						let c = count - done;
						self.gset(RCX, wbits, c);
						self.cpu.journal.clear();
						self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
						if !stopped && done < chunk_elems {
							return Ok(false);
						}
						if stopped || c == 0 {
							return Ok(true);
						}
						continue;
					}
					let chunk_bytes = (chunk_elems * size) as usize;
					// SAFETY: chunk_bytes <= 4096; bus.read populates slice before the scan reads it.
					let slice = unsafe { std::slice::from_raw_parts_mut(buf_ptr, chunk_bytes) };
					if !self.bus.read(d_phys, slice) {
						return Ok(false);
					}
					let stop_idx = match size {
						1 => {
							let t = target as u8;
							let splat = (t as u64).wrapping_mul(0x0101_0101_0101_0101);
							let mut found = None;
							let mut i = 0usize;
							if f2 {
								while i + 8 <= chunk_bytes {
									let x = u64::from_le_bytes(slice[i..i + 8].try_into().unwrap()) ^ splat;
									let has_zero = x.wrapping_sub(0x0101_0101_0101_0101) & !x & 0x8080_8080_8080_8080;
									if has_zero != 0 {
										found = Some(i + ((has_zero.trailing_zeros() as usize) >> 3));
										break;
									}
									i += 8;
								}
								if found.is_none() {
									while i < chunk_bytes {
										if slice[i] == t {
											found = Some(i);
											break;
										}
										i += 1;
									}
								}
							} else {
								while i + 8 <= chunk_bytes {
									let x = u64::from_le_bytes(slice[i..i + 8].try_into().unwrap()) ^ splat;
									if x != 0 {
										found = Some(i + ((x.trailing_zeros() as usize) >> 3));
										break;
									}
									i += 8;
								}
								if found.is_none() {
									while i < chunk_bytes {
										if slice[i] != t {
											found = Some(i);
											break;
										}
										i += 1;
									}
								}
							}
							found
						}
						2 => {
							let pat = (target as u16).to_le_bytes();
							if f2 {
								slice.chunks_exact(2).position(|c| c == pat)
							} else {
								slice.chunks_exact(2).position(|c| c != pat)
							}
						}
						4 => {
							let pat = (target as u32).to_le_bytes();
							if f2 {
								slice.chunks_exact(4).position(|c| c == pat)
							} else {
								slice.chunks_exact(4).position(|c| c != pat)
							}
						}
						_ => {
							let pat = target.to_le_bytes();
							if f2 {
								slice.chunks_exact(8).position(|c| c == pat)
							} else {
								slice.chunks_exact(8).position(|c| c != pat)
							}
						}
					};
					let (done_elems, stopped) = match stop_idx {
						Some(idx) => ((idx + 1) as u64, true),
						None => (chunk_elems, false),
					};
					let last_val = Self::load_le_elem(slice, (done_elems - 1) as usize, size as usize);
					let (_, f) = sub(target, last_val, 0, bits);
					self.set_flags(ARITH, f);
					self.gset(RDI, wbits, di.wrapping_add(done_elems * size) & mask(a));
					let c = count - done_elems;
					self.gset(RCX, wbits, c);
					self.cpu.journal.clear();
					self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
					if stopped || c == 0 {
						return Ok(true);
					}
				}
				Cmpsb | Cmpsw | Cmpsd | Cmpsq => {
					let s_lin = self.linear(src_seg, si, size)?;
					let s_phys = if paging { self.xlate(s_lin, Access::Read)? } else { s_lin };
					let d_lin = self.linear(ES, di, size)?;
					let d_phys = if paging { self.xlate(d_lin, Access::Read)? } else { d_lin };
					let max_half = 2048 / size;
					let chunk_elems = count
						.min(max_half)
						.min(self.max_chunk_elems(src_seg, si, s_lin, size, a))
						.min(self.max_chunk_elems(ES, di, d_lin, size, a));
					if chunk_elems < 2 {
						return Ok(false);
					}
					if Self::is_mmio_phys(s_phys) || Self::is_mmio_phys(d_phys) {
						let sz = size as usize;
						let mut eb_s = [0u8; 8];
						let mut eb_d = [0u8; 8];
						let mut done = 0u64;
						let mut stopped = false;
						let mut last_f = 0u64;
						while done < chunk_elems {
							let off = done * size;
							if !self.bus.read(s_phys + off, &mut eb_s[..sz]) || !self.bus.read(d_phys + off, &mut eb_d[..sz]) {
								break;
							}
							let x = u64::from_le_bytes(eb_s);
							let y = u64::from_le_bytes(eb_d);
							let (_, f) = sub(x, y, 0, bits);
							last_f = f;
							done += 1;
							if (!f2 && (f & ZF == 0)) || (f2 && (f & ZF != 0)) {
								stopped = true;
								break;
							}
						}
						if done == 0 {
							return Ok(false);
						}
						let done_bytes = done * size;
						self.set_flags(ARITH, last_f);
						self.gset(RSI, wbits, si.wrapping_add(done_bytes) & mask(a));
						self.gset(RDI, wbits, di.wrapping_add(done_bytes) & mask(a));
						let c = count - done;
						self.gset(RCX, wbits, c);
						self.cpu.journal.clear();
						self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
						if !stopped && done < chunk_elems {
							return Ok(false);
						}
						if stopped || c == 0 {
							return Ok(true);
						}
						continue;
					}
					let chunk_bytes = (chunk_elems * size) as usize;
					// SAFETY: chunk_bytes <= 2048 so both halves are disjoint and within 4096 bytes.
					// bus.read populates both slices before the compare loop reads them.
					let (src_slice, dst_slice) = unsafe {
						(
							std::slice::from_raw_parts_mut(buf_ptr, chunk_bytes),
							std::slice::from_raw_parts_mut(buf_ptr.add(2048), chunk_bytes),
						)
					};
					if !self.bus.read(s_phys, src_slice) || !self.bus.read(d_phys, dst_slice) {
						return Ok(false);
					}
					let stop_idx = match size {
						1 => {
							if !f2 {
								// REPE CMPSB: stop at first mismatch using 8-byte word compares.
								let mut found = None;
								let mut i = 0usize;
								while i + 8 <= chunk_bytes {
									let x = u64::from_le_bytes(src_slice[i..i + 8].try_into().unwrap());
									let y = u64::from_le_bytes(dst_slice[i..i + 8].try_into().unwrap());
									let diff = x ^ y;
									if diff != 0 {
										found = Some(i + ((diff.trailing_zeros() as usize) >> 3));
										break;
									}
									i += 8;
								}
								if found.is_none() {
									while i < chunk_bytes {
										if src_slice[i] != dst_slice[i] {
											found = Some(i);
											break;
										}
										i += 1;
									}
								}
								found
							} else {
								src_slice.iter().zip(dst_slice.iter()).position(|(&x, &y)| x == y)
							}
						}
						2 => {
							if !f2 {
								src_slice.chunks_exact(2).zip(dst_slice.chunks_exact(2)).position(|(x, y)| x != y)
							} else {
								src_slice.chunks_exact(2).zip(dst_slice.chunks_exact(2)).position(|(x, y)| x == y)
							}
						}
						4 => {
							if !f2 {
								src_slice.chunks_exact(4).zip(dst_slice.chunks_exact(4)).position(|(x, y)| x != y)
							} else {
								src_slice.chunks_exact(4).zip(dst_slice.chunks_exact(4)).position(|(x, y)| x == y)
							}
						}
						_ => {
							if !f2 {
								src_slice.chunks_exact(8).zip(dst_slice.chunks_exact(8)).position(|(x, y)| x != y)
							} else {
								src_slice.chunks_exact(8).zip(dst_slice.chunks_exact(8)).position(|(x, y)| x == y)
							}
						}
					};
					let (done_elems, stopped) = match stop_idx {
						Some(idx) => ((idx + 1) as u64, true),
						None => (chunk_elems, false),
					};
					let last_idx = (done_elems - 1) as usize;
					let x_last = Self::load_le_elem(src_slice, last_idx, size as usize);
					let y_last = Self::load_le_elem(dst_slice, last_idx, size as usize);
					let (_, f) = sub(x_last, y_last, 0, bits);
					self.set_flags(ARITH, f);
					self.gset(RSI, wbits, si.wrapping_add(done_elems * size) & mask(a));
					self.gset(RDI, wbits, di.wrapping_add(done_elems * size) & mask(a));
					let c = count - done_elems;
					self.gset(RCX, wbits, c);
					self.cpu.journal.clear();
					self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
					if stopped || c == 0 {
						return Ok(true);
					}
				}
				_ => return Ok(false),
			}
		}
	}

	fn string(&mut self) -> Result<(), Fault> {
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
		let df = self.flag(DF);
		let step = if df { size.wrapping_neg() } else { size };
		// a 32-bit address size in 64-bit mode writes the index registers zero-extended
		let wbits = a;
		let paging = self.cpu.sys.cr0 & CR0_PG != 0;
		let can_bulk = rep
			&& !df
			&& matches!(
				m,
				Stosb | Stosw | Stosd | Stosq | Movsb | Movsw | Movsd | Movsq | Scasb | Scasw | Scasd | Scasq | Cmpsb | Cmpsw | Cmpsd | Cmpsq
			);
		loop {
			let count = if rep { self.gget(RCX, a) } else { 1 };
			if rep && count == 0 {
				break;
			}
			if can_bulk && count >= 2 {
				if self.string_rep_bulk(m, size, bits, a, f2, src_seg, paging)? {
					break;
				}
			}
			let count = if rep { self.gget(RCX, a) } else { 1 };
			if rep && count == 0 {
				break;
			}
			let si = self.gget(RSI, a);
			let di = self.gget(RDI, a);
			let mut uses_si = false;
			let mut uses_di = false;
			match m {
				Movsb | Movsw | Movsd | Movsq => {
					let s = self.linear(src_seg, si, size)?;
					let v = self.read_mem(s, size as usize)?;
					let d = self.linear(ES, di, size)?;
					self.write_mem(d, size as usize, v)?;
					uses_si = true;
					uses_di = true;
				}
				Stosb | Stosw | Stosd | Stosq => {
					let d = self.linear(ES, di, size)?;
					let v = self.gget(RAX, bits);
					self.write_mem(d, size as usize, v)?;
					uses_di = true;
				}
				Lodsb | Lodsw | Lodsd | Lodsq => {
					let s = self.linear(src_seg, si, size)?;
					let v = self.read_mem(s, size as usize)?;
					self.gset(RAX, bits, v);
					uses_si = true;
				}
				Cmpsb | Cmpsw | Cmpsd | Cmpsq => {
					let s = self.linear(src_seg, si, size)?;
					let x = self.read_mem(s, size as usize)?;
					let d = self.linear(ES, di, size)?;
					let y = self.read_mem(d, size as usize)?;
					let (_, f) = sub(x, y, 0, bits);
					self.set_flags(ARITH, f);
					uses_si = true;
					uses_di = true;
				}
				Scasb | Scasw | Scasd | Scasq => {
					let d = self.linear(ES, di, size)?;
					let y = self.read_mem(d, size as usize)?;
					let (_, f) = sub(self.gget(RAX, bits), y, 0, bits);
					self.set_flags(ARITH, f);
					uses_di = true;
				}
				_ => return Err(unimplemented()),
			}
			if uses_si {
				self.gset(RSI, wbits, si.wrapping_add(step) & mask(a));
			}
			if uses_di {
				self.gset(RDI, wbits, di.wrapping_add(step) & mask(a));
			}
			if !rep {
				break;
			}
			let c = count.wrapping_sub(1) & mask(a);
			self.gset(RCX, wbits, c);
			// this iteration is architecturally complete: a fault in a later one keeps it
			self.cpu.journal.clear();
			self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
			if c == 0 {
				break;
			}
			if compares && ((f3 && !self.flag(ZF)) || (f2 && self.flag(ZF))) {
				break;
			}
		}
		Ok(())
	}
}
