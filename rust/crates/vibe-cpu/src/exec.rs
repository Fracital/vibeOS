//! Instruction semantics: fetch, decode (iced-x86), operand access through segmentation and
//! the journaled [`Bus`], and one handler per mnemonic group.
//!
//! Where the architecture leaves a result undefined (16-bit SHLD/SHRD counts above 16, BSF
//! and BSR of zero, flags marked undefined) the code follows what the reference host CPU
//! does, since vibe-cpu-diff compares against it; undefined flags are masked by the tests.

use iced_x86::{Code, ConditionCode, Decoder, DecoderError, DecoderOptions, Instruction, InstructionInfoFactory, Mnemonic, OpAccess, OpKind, Register};

use crate::flags::*;
use crate::system::{Access, ATTR_P, CR0_PG, CR4_SMAP, CR4_SMEP, FLAG_AC};
use crate::{vector, Bus, CodePageCache, Cpu, DecodedEntry, FastOp, Fault, Mode, CS, DS, ES, FS, GS, ICACHE_SIZE, SS};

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

#[inline]
fn gpr_fast(r: Register) -> Option<(u8, u8)> {
	if !r.is_gpr() || matches!(r, Register::AH | Register::CH | Register::DH | Register::BH) {
		return None;
	}
	Some((r.full_register().number() as u8, (r.size() as u8) * 8))
}

#[inline]
fn mem_fast(ins: &Instruction) -> Option<(u8, u8, u8, u8, i32)> {
	let base_r = ins.memory_base();
	let (base, idx, scale, disp64) = if base_r == Register::RIP || base_r == Register::EIP {
		(NO_REG, NO_REG, 1u8, ins.memory_displacement64())
	} else {
		let base = if base_r == Register::None {
			NO_REG
		} else {
			gpr_fast(base_r)?.0
		};
		let idx_r = ins.memory_index();
		let idx = if idx_r == Register::None {
			NO_REG
		} else {
			gpr_fast(idx_r)?.0
		};
		(base, idx, ins.memory_index_scale() as u8, ins.memory_displacement64())
	};
	let disp = disp64 as i32;
	if (disp as i64 as u64) != disp64 {
		return None;
	}
	Some((seg_index(ins.memory_segment()) as u8, base, idx, scale, disp))
}

fn classify_fast_op(ins: &Instruction) -> FastOp {
	use Mnemonic::*;
	let m = ins.mnemonic();
	match m {
		Add | Sub | Cmp | And | Or | Xor | Test => {
			let op = match m {
				Add => 0,
				Sub => 1,
				Cmp => 2,
				And => 3,
				Or => 4,
				Xor => 5,
				_ => 6,
			};
			let k0 = ins.op_kind(0);
			let k1 = ins.op_kind(1);
			match (k0, k1) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some((dst, bits)), Some((src, sb))) = (gpr_fast(ins.op_register(0)), gpr_fast(ins.op_register(1))) {
						if bits == sb {
							return FastOp::AluRR { op, dst, src, bits };
						}
					}
				}
				(OpKind::Register, k) if is_imm(k) => {
					if let Some((dst, bits)) = gpr_fast(ins.op_register(0)) {
						let imm = ins.immediate(1) & mask(bits as u32);
						return FastOp::AluRI { op, dst, bits, imm };
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some((dst, bits)), Some((seg, base, idx, scale, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
						if ins.memory_size().size() as u8 * 8 == bits {
							return FastOp::AluRM { op, dst, bits, seg, base, idx, scale, disp };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((src, bits)), Some((seg, base, idx, scale, disp))) = (gpr_fast(ins.op_register(1)), mem_fast(ins)) {
						// CS: writes in non-64-bit protected mode must raise #GP via Generic.
						if (seg as usize != CS || op == 2 || op == 6) && ins.memory_size().size() as u8 * 8 == bits {
							return FastOp::AluMR { op, src, bits, seg, base, idx, scale, disp };
						}
					}
				}
				(OpKind::Memory, k) if is_imm(k) => {
					if let Some((seg, base, idx, scale, disp)) = mem_fast(ins) {
						let bits = (ins.memory_size().size() as u8).wrapping_mul(8);
						if matches!(bits, 8 | 16 | 32 | 64) && (seg as usize != CS || op == 2 || op == 6) {
							let m = mask(bits as u32);
							let imm64 = ins.immediate(1) & m;
							let imm = imm64 as i32;
							if ((imm as i64 as u64) & m) == imm64 {
								return FastOp::AluMI { op, bits, seg, base, idx, scale, disp, imm };
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Inc | Dec => {
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, bits)) = gpr_fast(ins.op_register(0)) {
					return FastOp::IncDecR { inc: m == Inc, dst, bits };
				}
			}
			FastOp::Generic
		}
		Mov => {
			let k0 = ins.op_kind(0);
			let k1 = ins.op_kind(1);
			match (k0, k1) {
				(OpKind::Register, OpKind::Register) => {
					if let (Some((dst, bits)), Some((src, sb))) = (gpr_fast(ins.op_register(0)), gpr_fast(ins.op_register(1))) {
						if bits == sb {
							return FastOp::MovRR { dst, src, bits };
						}
					}
				}
				(OpKind::Register, k) if is_imm(k) => {
					if let Some((dst, bits)) = gpr_fast(ins.op_register(0)) {
						let imm = ins.immediate(1) & mask(bits as u32);
						return FastOp::MovRI { dst, bits, imm };
					}
				}
				(OpKind::Register, OpKind::Memory) => {
					if let (Some((dst, bits)), Some((seg, base, idx, scale, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
						if ins.memory_size().size() as u8 * 8 == bits {
							return FastOp::MovRM { dst, bits, seg, base, idx, scale, disp };
						}
					}
				}
				(OpKind::Memory, OpKind::Register) => {
					if let (Some((src, bits)), Some((seg, base, idx, scale, disp))) = (gpr_fast(ins.op_register(1)), mem_fast(ins)) {
						if seg as usize != CS && ins.memory_size().size() as u8 * 8 == bits {
							return FastOp::MovMR { src, bits, seg, base, idx, scale, disp };
						}
					}
				}
				(OpKind::Memory, k) if is_imm(k) => {
					if let Some((seg, base, idx, scale, disp)) = mem_fast(ins) {
						let bits = (ins.memory_size().size() as u8).wrapping_mul(8);
						if seg as usize != CS && matches!(bits, 8 | 16 | 32 | 64) {
							let m = mask(bits as u32);
							let imm64 = ins.immediate(1) & m;
							let imm = imm64 as i32;
							if ((imm as i64 as u64) & m) == imm64 {
								return FastOp::MovMI { bits, seg, base, idx, scale, disp, imm };
							}
						}
					}
				}
				_ => {}
			}
			FastOp::Generic
		}
		Movzx => {
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, dst_bits)) = gpr_fast(ins.op_register(0)) {
					match ins.op_kind(1) {
						OpKind::Register => {
							if let Some((src, src_bits)) = gpr_fast(ins.op_register(1)) {
								return FastOp::MovzxRR { dst, src, dst_bits, src_bits };
							}
						}
						OpKind::Memory => {
							if let Some((seg, base, idx, scale, disp)) = mem_fast(ins) {
								let src_bits = (ins.memory_size().size() as u8).wrapping_mul(8);
								if matches!(src_bits, 8 | 16) {
									return FastOp::MovzxRM { dst, dst_bits, src_bits, seg, base, idx, scale, disp };
								}
							}
						}
						_ => {}
					}
				}
			}
			FastOp::Generic
		}
		Nop | Pause | Endbr32 | Endbr64 => FastOp::Nop,
		Lea => {
			if ins.op_kind(0) == OpKind::Register {
				if let (Some((dst, bits)), Some((_, base, idx, scale, disp))) = (gpr_fast(ins.op_register(0)), mem_fast(ins)) {
					return FastOp::Lea { dst, bits, base, idx, scale, disp };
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
			if matches!(ins.op_kind(0), OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64) {
				return FastOp::JmpRel { target: ins.near_branch_target() };
			}
			FastOp::Generic
		}
		Call => {
			if matches!(ins.op_kind(0), OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64) {
				let size = (-ins.stack_pointer_increment()) as u8;
				if matches!(size, 2 | 4 | 8) {
					return FastOp::CallRel { size, target: ins.near_branch_target() };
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
		Push => {
			if ins.op_kind(0) == OpKind::Register {
				if let Some((src, _)) = gpr_fast(ins.op_register(0)) {
					let size = (-ins.stack_pointer_increment()) as u8;
					if matches!(size, 2 | 4 | 8) {
						return FastOp::PushR { src, size };
					}
				}
			}
			FastOp::Generic
		}
		Pop => {
			if ins.op_kind(0) == OpKind::Register {
				if let Some((dst, _)) = gpr_fast(ins.op_register(0)) {
					let size = ins.stack_pointer_increment() as u8;
					if matches!(size, 2 | 4 | 8) {
						return FastOp::PopR { dst, size };
					}
				}
			}
			FastOp::Generic
		}
		_ => FastOp::Generic,
	}
}

#[inline(always)]
fn gget_cpu(cpu: &Cpu, idx: usize, bits: u32) -> u64 {
	cpu.gpr[idx] & mask(bits)
}

#[inline(always)]
fn gset_cpu(cpu: &mut Cpu, idx: usize, bits: u32, v: u64) {
	let r = &mut cpu.gpr[idx];
	*r = match bits {
		8 => (*r & !0xFF) | (v & 0xFF),
		16 => (*r & !0xFFFF) | (v & 0xFFFF),
		32 => v & 0xFFFF_FFFF,
		_ => v,
	};
}

#[inline(always)]
fn ea_fast(cpu: &Cpu, base: u8, idx: u8, scale: u8, disp: i32, asz: u32) -> u64 {
	let mut a = disp as i64 as u64;
	if base != NO_REG {
		a = a.wrapping_add(cpu.gpr[base as usize]);
	}
	if idx != NO_REG {
		a = a.wrapping_add(cpu.gpr[idx as usize].wrapping_mul(scale as u64));
	}
	a & mask(asz)
}

#[inline(always)]
fn linear_fast(cpu: &Cpu, seg: usize, off: u64, size: u64) -> Result<u64, Fault> {
	if cpu.mode == Mode::Bits64 {
		let base = if seg >= FS { cpu.seg[seg].base } else { 0 };
		let a = base.wrapping_add(off);
		let end = a.wrapping_add(size.saturating_sub(1));
		if ((a.wrapping_add(1u64 << 47)) | (end.wrapping_add(1u64 << 47))) >> 48 == 0 {
			return Ok(a);
		}
		return Err(fault(if seg == SS { vector::SS } else { vector::GP }));
	}
	let s = &cpu.seg[seg];
	let attr = cpu.sys.seg_attr[seg];
	if s.base == 0 && s.limit == 0xFFFF_FFFF && (attr & ATTR_P != 0) && (attr & 0x1C != 0x14) {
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
fn alu_compute(op: u8, a: u64, b: u64, bits: u32) -> (u64, u64) {
	match op {
		0 => add(a, b, 0, bits),
		1 | 2 => sub(a, b, 0, bits),
		3 | 6 => {
			let r = a & b;
			(r, logic(r, bits))
		}
		4 => {
			let r = a | b;
			(r, logic(r, bits))
		}
		_ => {
			let r = a ^ b;
			(r, logic(r, bits))
		}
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

#[inline(always)]
fn exec_fast<B: Bus>(cpu: &mut Cpu, bus: &mut B, fast: FastOp, asz: u32, next: u64) -> Result<(), Fault> {
	match fast {
		FastOp::AluRR { op, dst, src, bits } => {
			let bits = bits as u32;
			let a = gget_cpu(cpu, dst as usize, bits);
			let b = gget_cpu(cpu, src as usize, bits);
			let (r, f) = alu_compute(op, a, b, bits);
			if op != 2 && op != 6 {
				gset_cpu(cpu, dst as usize, bits, r);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluRI { op, dst, bits, imm } => {
			let bits = bits as u32;
			let a = gget_cpu(cpu, dst as usize, bits);
			let (r, f) = alu_compute(op, a, imm, bits);
			if op != 2 && op != 6 {
				gset_cpu(cpu, dst as usize, bits, r);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluRM { op, dst, bits, seg, base, idx, scale, disp } => {
			let bits = bits as u32;
			let size = (bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let b = read_mem_fast(cpu, bus, lin, size)?;
			let a = gget_cpu(cpu, dst as usize, bits);
			let (r, f) = alu_compute(op, a, b, bits);
			if op != 2 && op != 6 {
				gset_cpu(cpu, dst as usize, bits, r);
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluMR { op, src, bits, seg, base, idx, scale, disp } => {
			let bits = bits as u32;
			let size = (bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let a = read_mem_fast(cpu, bus, lin, size)?;
			let b = gget_cpu(cpu, src as usize, bits);
			let (r, f) = alu_compute(op, a, b, bits);
			if op != 2 && op != 6 {
				write_mem_fast(cpu, bus, lin, size, r)?;
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::AluMI { op, bits, seg, base, idx, scale, disp, imm } => {
			let bits = bits as u32;
			let size = (bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let a = read_mem_fast(cpu, bus, lin, size)?;
			let b = (imm as i64 as u64) & mask(bits);
			let (r, f) = alu_compute(op, a, b, bits);
			if op != 2 && op != 6 {
				write_mem_fast(cpu, bus, lin, size, r)?;
			}
			cpu.rflags = (cpu.rflags & !ARITH) | (f & ARITH);
			cpu.rip = next;
			Ok(())
		}
		FastOp::IncDecR { inc, dst, bits } => {
			let bits = bits as u32;
			let a = gget_cpu(cpu, dst as usize, bits);
			let (r, f) = if inc { add(a, 1, 0, bits) } else { sub(a, 1, 0, bits) };
			gset_cpu(cpu, dst as usize, bits, r);
			let m = ARITH & !CF;
			cpu.rflags = (cpu.rflags & !m) | (f & m);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovRR { dst, src, bits } => {
			let bits = bits as u32;
			let v = gget_cpu(cpu, src as usize, bits);
			gset_cpu(cpu, dst as usize, bits, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovRI { dst, bits, imm } => {
			gset_cpu(cpu, dst as usize, bits as u32, imm);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovRM { dst, bits, seg, base, idx, scale, disp } => {
			let bits = bits as u32;
			let size = (bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size)?;
			gset_cpu(cpu, dst as usize, bits, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovMR { src, bits, seg, base, idx, scale, disp } => {
			let bits = bits as u32;
			let size = (bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let v = gget_cpu(cpu, src as usize, bits);
			write_mem_fast(cpu, bus, lin, size, v)?;
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovMI { bits, seg, base, idx, scale, disp, imm } => {
			let bits = bits as u32;
			let size = (bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let v = (imm as i64 as u64) & mask(bits);
			write_mem_fast(cpu, bus, lin, size, v)?;
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovzxRR { dst, src, dst_bits, src_bits } => {
			let v = gget_cpu(cpu, src as usize, src_bits as u32);
			gset_cpu(cpu, dst as usize, dst_bits as u32, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::MovzxRM { dst, dst_bits, src_bits, seg, base, idx, scale, disp } => {
			let size = (src_bits >> 3) as usize;
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			let lin = linear_fast(cpu, seg as usize, off, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size)?;
			gset_cpu(cpu, dst as usize, dst_bits as u32, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::Lea { dst, bits, base, idx, scale, disp } => {
			let off = ea_fast(cpu, base, idx, scale, disp, asz);
			gset_cpu(cpu, dst as usize, bits as u32, off);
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
		FastOp::CallRel { size, target } => {
			branch_ok(cpu, target)?;
			let sb = if cpu.mode == Mode::Bits64 { 64 } else if cpu.seg[SS].big { 32 } else { 16 };
			let sp = gget_cpu(cpu, RSP, sb).wrapping_sub(size as u64) & mask(sb);
			let lin = linear_fast(cpu, SS, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, next)?;
			gset_cpu(cpu, RSP, sb, sp);
			cpu.rip = target;
			Ok(())
		}
		FastOp::RetNear { size, imm16 } => {
			let sb = if cpu.mode == Mode::Bits64 { 64 } else if cpu.seg[SS].big { 32 } else { 16 };
			let sp = gget_cpu(cpu, RSP, sb);
			let lin = linear_fast(cpu, SS, sp, size as u64)?;
			let target = read_mem_fast(cpu, bus, lin, size as usize)?;
			branch_ok(cpu, target)?;
			let new_sp = sp.wrapping_add(size as u64).wrapping_add(imm16 as u64) & mask(sb);
			gset_cpu(cpu, RSP, sb, new_sp);
			cpu.rip = target;
			Ok(())
		}
		FastOp::PushR { src, size } => {
			let sb = if cpu.mode == Mode::Bits64 { 64 } else if cpu.seg[SS].big { 32 } else { 16 };
			let v = gget_cpu(cpu, src as usize, size as u32 * 8);
			let sp = gget_cpu(cpu, RSP, sb).wrapping_sub(size as u64) & mask(sb);
			let lin = linear_fast(cpu, SS, sp, size as u64)?;
			write_mem_fast(cpu, bus, lin, size as usize, v)?;
			gset_cpu(cpu, RSP, sb, sp);
			cpu.rip = next;
			Ok(())
		}
		FastOp::PopR { dst, size } => {
			let sb = if cpu.mode == Mode::Bits64 { 64 } else if cpu.seg[SS].big { 32 } else { 16 };
			let sp = gget_cpu(cpu, RSP, sb);
			let lin = linear_fast(cpu, SS, sp, size as u64)?;
			let v = read_mem_fast(cpu, bus, lin, size as usize)?;
			gset_cpu(cpu, RSP, sb, sp.wrapping_add(size as u64) & mask(sb));
			gset_cpu(cpu, dst as usize, size as u32 * 8, v);
			cpu.rip = next;
			Ok(())
		}
		FastOp::Nop => {
			cpu.rip = next;
			Ok(())
		}
		FastOp::Generic => unreachable!(),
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
fn step_generic<B: Bus>(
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
	let fast = classify_fast_op(&ins);
	cpu.icache[slot] = DecodedEntry {
		ip,
		raw_lo: lo,
		raw_hi: hi,
		fast,
		asz: asz as u8,
		mode_amd,
		len,
		ins,
	};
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
	let mut buf = [0u8; 15];
	if (lin & 0xFFF) <= 0xFF1 {
		// Fast path: all 15 bytes live inside one 4 KiB page.
		let pa = if cpu.sys.cr0 & CR0_PG != 0 {
			let vpn = lin >> 12;
			let cpl = cpu.sys.cpl;
			let cpl_smep = cpl | (((cpu.sys.cr4 & CR4_SMEP != 0) as u8) << 2);
			let cc = cpu.code_cache;
			if cc.vpn == vpn && cc.flush_seq == cpu.sys.tlb_flush_seq && cc.cpl_smep == cpl_smep {
				cc.phys | (lin & 0xFFF)
			} else {
				let p = cpu.sys.translate(bus, lin, Access::Fetch, cpl)?;
				cpu.code_cache = CodePageCache {
					vpn,
					phys: p & !0xFFF,
					flush_seq: cpu.sys.tlb_flush_seq,
					cpl_smep,
				};
				p
			}
		} else {
			lin
		};
		if bus.read(pa, &mut buf) {
			// the HLE callback trap FE 38 id (FE /7 is otherwise undefined)
			if buf[0] == 0xFE && buf[1] == 0x38 {
				return step_hle(cpu, bus, ip, mask_ip, buf[2]);
			}
			let lo = u64::from_le_bytes([buf[0], buf[1], buf[2], buf[3], buf[4], buf[5], buf[6], buf[7]]);
			let hi = u64::from_le_bytes([buf[8], buf[9], buf[10], buf[11], buf[12], buf[13], buf[14], 0]);
			let mode_amd = (cpu.mode as u8) | ((cpu.amd as u8) << 2) | 0x80;
			let slot = ((ip as usize) ^ ((ip as usize) >> 11)) & (ICACHE_SIZE - 1);
			let e = &cpu.icache[slot];
			let (mlo, mhi) = LEN_MASK[(e.len as usize) & 15];
			if e.mode_amd == mode_amd
				&& e.ip == ip
				&& ((lo ^ e.raw_lo) & mlo) == 0
				&& ((hi ^ e.raw_hi) & mhi) == 0
			{
				let fast = e.fast;
				let asz = e.asz as u32;
				let next = ip.wrapping_add(e.len as u64) & mask_ip;
				if !matches!(fast, FastOp::Generic) {
					return exec_fast(cpu, bus, fast, asz, next);
				}
				let ins = e.ins;
				return step_generic(cpu, bus, ins, asz, ip, next, buf);
			}
			let (fast, ins, asz, len) = decode_and_cache(cpu, slot, ip, mode_amd, &buf, lo, hi)?;
			let next = ip.wrapping_add(len as u64) & mask_ip;
			if !matches!(fast, FastOp::Generic) {
				return exec_fast(cpu, bus, fast, asz, next);
			}
			return step_generic(cpu, bus, ins, asz, ip, next, buf);
		}
	}
	let (n, fetch_fault) = fetch_slow(cpu, bus, lin, &mut buf)?;
	if n >= 3 && buf[0] == 0xFE && buf[1] == 0x38 {
		return step_hle(cpu, bus, ip, mask_ip, buf[2]);
	}
	let (ins, asz) = decode_slow(cpu, bus, &buf[..n], ip, fetch_fault)?;
	let next = ip.wrapping_add(ins.len() as u64) & mask_ip;
	step_generic(cpu, bus, ins, asz, ip, next, buf)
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
		// Flat 32-bit zero-base 4 GiB segment fast path: skips CR0/VM/expand-down/base-add.
		let s = &self.cpu.seg[seg];
		let attr = self.cpu.sys.seg_attr[seg];
		if s.base == 0 && s.limit == 0xFFFF_FFFF && (attr & ATTR_P != 0) && (attr & 0x1C != 0x14) {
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
		let mut bulk_buf = [0u8; 4096];
		let mut stos_filled = if matches!(m, Stosb | Stosw | Stosd | Stosq) && self.gget(RAX, bits) == 0 {
			4096
		} else {
			0
		};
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
					if chunk_bytes > stos_filled {
						let v = self.gget(RAX, bits);
						match size {
							1 => bulk_buf[stos_filled..chunk_bytes].fill(v as u8),
							2 => {
								let pat = (v as u16).to_le_bytes();
								for c in bulk_buf[stos_filled..chunk_bytes].chunks_exact_mut(2) {
									c.copy_from_slice(&pat);
								}
							}
							4 => {
								let pat = (v as u32).to_le_bytes();
								for c in bulk_buf[stos_filled..chunk_bytes].chunks_exact_mut(4) {
									c.copy_from_slice(&pat);
								}
							}
							_ => {
								let pat = v.to_le_bytes();
								for c in bulk_buf[stos_filled..chunk_bytes].chunks_exact_mut(8) {
									c.copy_from_slice(&pat);
								}
							}
						}
						stos_filled = chunk_bytes;
					}
					if !self.bus.write(d_phys, &bulk_buf[..chunk_bytes]) {
						return Ok(false);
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
					let slice = &mut bulk_buf[..chunk_bytes];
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
					if Self::is_mmio_phys(d_phys) {
						return Ok(false);
					}
					let chunk_elems = count.min(self.max_chunk_elems(ES, di, d_lin, size, a));
					if chunk_elems < 2 {
						return Ok(false);
					}
					let chunk_bytes = (chunk_elems * size) as usize;
					let mut probe = [0u8; 1];
					if !self.bus.peek(d_phys, &mut probe) {
						return Ok(false);
					}
					let slice = &mut bulk_buf[..chunk_bytes];
					if !self.bus.read(d_phys, slice) {
						return Ok(false);
					}
					let target = self.gget(RAX, bits);
					let stop_idx = match size {
						1 => {
							let t = target as u8;
							if f2 {
								slice.iter().position(|&b| b == t)
							} else {
								slice.iter().position(|&b| b != t)
							}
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
					if Self::is_mmio_phys(s_phys) || Self::is_mmio_phys(d_phys) {
						return Ok(false);
					}
					let max_half = 2048 / size;
					let chunk_elems = count
						.min(max_half)
						.min(self.max_chunk_elems(src_seg, si, s_lin, size, a))
						.min(self.max_chunk_elems(ES, di, d_lin, size, a));
					if chunk_elems < 2 {
						return Ok(false);
					}
					let chunk_bytes = (chunk_elems * size) as usize;
					let mut probe = [0u8; 1];
					if !self.bus.peek(s_phys, &mut probe) || !self.bus.peek(d_phys, &mut probe) {
						return Ok(false);
					}
					let (src_half, dst_half) = bulk_buf.split_at_mut(2048);
					let src_slice = &mut src_half[..chunk_bytes];
					let dst_slice = &mut dst_half[..chunk_bytes];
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
