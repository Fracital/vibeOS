//! Instruction semantics: fetch, decode (iced-x86), operand access through segmentation and
//! the journaled [`Bus`], and one handler per mnemonic group.
//!
//! Where the architecture leaves a result undefined (16-bit SHLD/SHRD counts above 16, BSF
//! and BSR of zero, flags marked undefined) the code follows what the reference host CPU
//! does, since vibe-cpu-diff compares against it; undefined flags are masked by the tests.

use iced_x86::{Code, ConditionCode, Decoder, DecoderError, DecoderOptions, Instruction, InstructionInfoFactory, Mnemonic, OpAccess, OpKind, Register};

use crate::flags::*;
use crate::system::{Access, CR0_PG};
use crate::{vector, Bus, Cpu, Fault, Mode, CS, DS, ES, FS, GS, SS};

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

/// EFLAGS bits POPF may change at CPL 3 with IOPL 0 (IF and IOPL are silently kept).
const POPF_MASK16: u64 = CF | PF | AF | ZF | SF | TF | DF | OF | 0x4000;
const POPF_MASK32: u64 = POPF_MASK16 | 0x4_0000 | 0x20_0000;

fn fault(v: u8) -> Fault {
	Fault::new(v)
}

fn unimplemented() -> Fault {
	Fault { vector: vector::UD, unimplemented: true }
}

fn ip_mask(mode: Mode) -> u64 {
	match mode {
		Mode::Bits16 => 0xFFFF,
		Mode::Bits32 => 0xFFFF_FFFF,
		Mode::Bits64 => u64::MAX,
	}
}

fn canonical(a: u64) -> bool {
	let top = (a as i64) >> 47;
	top == 0 || top == -1
}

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

pub(crate) fn step<B: Bus>(cpu: &mut Cpu, bus: &mut B) -> Result<(), Fault> {
	let ip = cpu.rip & ip_mask(cpu.mode);
	let mut lin = cpu.seg[CS].base.wrapping_add(ip);
	if cpu.mode != Mode::Bits64 {
		lin &= 0xFFFF_FFFF;
	}
	let mut buf = [0u8; 15];
	let mut n = 0usize;
	// with paging on, the first untranslatable page of the fetch window (raised only if the
	// instruction actually extends into it)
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
			while n < 15 && bus.read(pa.wrapping_add(n as u64), &mut buf[n..n + 1]) {
				n += 1;
			}
			break;
		}
		n += chunk;
	}
	// the HLE callback trap FE 38 id (FE /7 is otherwise undefined)
	if n >= 3 && buf[0] == 0xFE && buf[1] == 0x38 {
		cpu.rip = ip.wrapping_add(3) & ip_mask(cpu.mode);
		return if bus.callback(cpu, buf[2]) { Ok(()) } else { Err(fault(vector::UD)) };
	}
	// AMD decodes 0x66-prefixed near branches in 64-bit mode with a 16-bit operand size
	let opts = if cpu.amd { DecoderOptions::AMD } else { DecoderOptions::NONE };
	let mut dec = Decoder::with_ip(cpu.mode.bitness(), &buf[..n], ip, opts);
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
	let next = ip.wrapping_add(ins.len() as u64) & ip_mask(cpu.mode);
	let mut x = Ctx { cpu, bus, ins, asz, next, ip, ea: std::cell::Cell::new(None), raw: buf };
	x.exec()?;
	x.cpu.rip = x.next;
	Ok(())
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

	fn gget(&self, idx: usize, bits: u32) -> u64 {
		self.cpu.gpr[idx] & mask(bits)
	}

	fn gset(&mut self, idx: usize, bits: u32, v: u64) {
		let r = &mut self.cpu.gpr[idx];
		*r = match bits {
			8 => (*r & !0xFF) | (v & 0xFF),
			16 => (*r & !0xFFFF) | (v & 0xFFFF),
			32 => v & 0xFFFF_FFFF,
			_ => v,
		};
	}

	fn reg_loc(r: Register) -> (usize, bool) {
		match r {
			Register::AH | Register::CH | Register::DH | Register::BH => (r as usize - Register::AH as usize, true),
			_ => (r.full_register().number(), false),
		}
	}

	fn reg_get(&self, r: Register) -> u64 {
		let (i, hi) = Self::reg_loc(r);
		if hi {
			return (self.cpu.gpr[i] >> 8) & 0xFF;
		}
		self.gget(i, r.size() as u32 * 8)
	}

	fn reg_set(&mut self, r: Register, v: u64) {
		let (i, hi) = Self::reg_loc(r);
		if hi {
			self.cpu.gpr[i] = (self.cpu.gpr[i] & !0xFF00) | ((v & 0xFF) << 8);
			return;
		}
		self.gset(i, r.size() as u32 * 8, v);
	}

	// ---- flags ----

	fn set_flags(&mut self, m: u64, v: u64) {
		self.cpu.rflags = (self.cpu.rflags & !m) | (v & m);
	}

	fn flag(&self, f: u64) -> bool {
		self.cpu.rflags & f != 0
	}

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

	/// Linear address of `size` bytes at `off` in segment `seg`, with limit and canonical checks.
	fn linear(&self, seg: usize, off: u64, size: u64) -> Result<u64, Fault> {
		let stack_fault = if seg == SS { vector::SS } else { vector::GP };
		if self.is64() {
			let base = if seg == FS || seg == GS { self.cpu.seg[seg].base } else { 0 };
			let a = base.wrapping_add(off);
			if !canonical(a) || !canonical(a.wrapping_add(size.max(1) - 1)) {
				return Err(fault(stack_fault));
			}
			return Ok(a);
		}
		let s = &self.cpu.seg[seg];
		let attr = self.cpu.sys.seg_attr[seg];
		if self.cpu.sys.protected() && self.cpu.rflags & crate::system::FLAG_VM == 0 && attr & crate::system::ATTR_P == 0 {
			return Err(fault(stack_fault));
		}
		let end = off.checked_add(size.max(1) - 1).ok_or_else(|| fault(stack_fault))?;
		if attr & 0x1C == 0x14 {
			let upper = if s.big { 0xFFFF_FFFFu64 } else { 0xFFFFu64 };
			if off <= s.limit as u64 || end > upper {
				return Err(fault(stack_fault));
			}
		} else if end > s.limit as u64 {
			return Err(fault(stack_fault));
		}
		Ok(s.base.wrapping_add(off) & 0xFFFF_FFFF)
	}

	fn read_bytes(&mut self, lin: u64, out: &mut [u8]) -> Result<(), Fault> {
		if self.cpu.sys.cr0 & CR0_PG != 0 {
			return self.read_paged(lin, out);
		}
		if self.bus.read(lin, out) { Ok(()) } else { Err(fault(vector::PF)) }
	}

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
			for (i, b) in old.iter().enumerate() {
				self.cpu.journal.push((lin.wrapping_add(i as u64), *b));
			}
		}
		Ok(())
	}

	fn read_mem(&mut self, lin: u64, size: usize) -> Result<u64, Fault> {
		let mut b = [0u8; 8];
		self.read_bytes(lin, &mut b[..size])?;
		Ok(u64::from_le_bytes(b))
	}

	fn write_mem(&mut self, lin: u64, size: usize, v: u64) -> Result<(), Fault> {
		self.write_bytes(lin, &v.to_le_bytes()[..size])
	}

	/// Effective address (segment offset) of the memory operand, wrapped to the address size.
	fn ea(&self) -> u64 {
		if let Some(a) = self.ea.get() {
			return a;
		}
		let a = self.ea_now();
		self.ea.set(Some(a));
		a
	}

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

	fn mem_lin(&self, size: u64) -> Result<u64, Fault> {
		self.linear(seg_index(self.ins.memory_segment()), self.ea(), size)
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

	fn stack_bits(&self) -> u32 {
		if self.is64() {
			64
		} else if self.cpu.seg[SS].big {
			32
		} else {
			16
		}
	}

	fn push(&mut self, v: u64, size: usize) -> Result<(), Fault> {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb).wrapping_sub(size as u64) & mask(sb);
		let a = self.linear(SS, sp, size as u64)?;
		self.write_mem(a, size, v)?;
		self.gset(RSP, sb, sp);
		Ok(())
	}

	fn pop(&mut self, size: usize) -> Result<u64, Fault> {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb);
		let a = self.linear(SS, sp, size as u64)?;
		let v = self.read_mem(a, size)?;
		self.gset(RSP, sb, sp.wrapping_add(size as u64) & mask(sb));
		Ok(v)
	}

	// ---- control transfer ----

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

	fn exec(&mut self) -> Result<(), Fault> {
		let code = self.ins.code();
		// code segments are never writable: a CS override on a stored operand is #GP, raised
		// before any memory access (and so before a page fault); real and V86 mode segments
		// have no type, so DOS code storing through CS: works there
		if !self.is64() && self.ins.segment_prefix() == Register::CS && self.cpu.sys.protected() && self.cpu.rflags & crate::system::FLAG_VM == 0 {
			let info = InstructionInfoFactory::new().info(&self.ins).used_memory().to_vec();
			if info.iter().any(|m| m.segment() == Register::CS && matches!(m.access(), OpAccess::Write | OpAccess::ReadWrite | OpAccess::CondWrite | OpAccess::ReadCondWrite)) {
				return Err(fault(vector::GP));
			}
		}
		if let Some(r) = self.sys_exec() {
			return r;
		}
		if code.is_string_instruction() {
			return self.string();
		}
		use Mnemonic::*;
		match self.ins.mnemonic() {
			Add | Adc | Sub | Sbb | Cmp | And | Or | Xor | Test => self.alu2(),
			Inc | Dec | Neg | Not => self.alu1(),
			Mov => {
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
				let t = if self.ins.op_kind(0) == OpKind::Register || self.ins.op_kind(0) == OpKind::Memory {
					self.read_op(0)?
				} else {
					self.ins.near_branch_target()
				};
				self.branch(t)
			}
			Call => {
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
				let size = (-self.ins.stack_pointer_increment()) as usize;
				let v = self.read_op(0)?;
				self.push(v, size)
			}
			Pop => {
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
			Pushf | Pushfd | Pushfq => {
				let size = (-self.ins.stack_pointer_increment()) as usize;
				let v = self.cpu.rflags & 0x00FC_FFFF;
				self.push(v, size)
			}
			Popf | Popfd | Popfq => {
				let size = self.ins.stack_pointer_increment() as usize;
				let v = self.pop(size)?;
				self.set_flags(if size == 2 { POPF_MASK16 } else { POPF_MASK32 }, v);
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
			_ => self.fp_or_unimplemented(),
		}
	}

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
		let mut bulk_buf = [0u8; 4096];
		let mut stos_filled = 0usize;
		loop {
			let count = if rep { self.gget(RCX, a) } else { 1 };
			if rep && count == 0 {
				break;
			}
			let si = self.gget(RSI, a);
			let di = self.gget(RDI, a);
			// Bulk page-chunk fast path for forward REP MOVS / REP STOS on RAM pages.
			if rep && !df && count >= 2 {
				match m {
					Stosb | Stosw | Stosd | Stosq => {
						let d_lin = self.linear(ES, di, size)?;
						let d_phys = if paging { self.xlate(d_lin, Access::Write)? } else { d_lin };
						let chunk_elems = count.min(self.max_chunk_elems(ES, di, d_lin, size, a));
						if chunk_elems >= 2 {
							let chunk_bytes = (chunk_elems * size) as usize;
							let mut probe = [0u8; 1];
							if self.bus.peek(d_phys, &mut probe) {
								if chunk_bytes > stos_filled {
									let v = self.gget(RAX, bits);
									match size {
										1 => bulk_buf[stos_filled..chunk_bytes].fill(v as u8),
										2 => {
											let pat = (v as u16).to_le_bytes();
											if pat == [0, 0] {
												bulk_buf[stos_filled..chunk_bytes].fill(0);
											} else {
												for c in bulk_buf[stos_filled..chunk_bytes].chunks_exact_mut(2) {
													c.copy_from_slice(&pat);
												}
											}
										}
										4 => {
											let pat = (v as u32).to_le_bytes();
											if pat == [0; 4] {
												bulk_buf[stos_filled..chunk_bytes].fill(0);
											} else {
												for c in bulk_buf[stos_filled..chunk_bytes].chunks_exact_mut(4) {
													c.copy_from_slice(&pat);
												}
											}
										}
										_ => {
											let pat = v.to_le_bytes();
											if pat == [0; 8] {
												bulk_buf[stos_filled..chunk_bytes].fill(0);
											} else {
												for c in bulk_buf[stos_filled..chunk_bytes].chunks_exact_mut(8) {
													c.copy_from_slice(&pat);
												}
											}
										}
									}
									stos_filled = chunk_bytes;
								}
								if self.bus.write(d_phys, &bulk_buf[..chunk_bytes]) {
									self.gset(RDI, wbits, di.wrapping_add(chunk_bytes as u64) & mask(a));
									let c = count - chunk_elems;
									self.gset(RCX, wbits, c);
									self.cpu.journal.clear();
									self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
									if c == 0 {
										break;
									}
									continue;
								}
							}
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
						if chunk_elems >= 2 {
							let chunk_bytes = (chunk_elems * size) as usize;
							// Forward overlap (s_phys < d_phys < s_phys + chunk_bytes) repeats
							// earlier elements in element-by-element order; keep slow path there.
							let no_hazard = d_phys <= s_phys || d_phys >= s_phys.wrapping_add(chunk_bytes as u64);
							let mut probe = [0u8; 1];
							if no_hazard && self.bus.peek(s_phys, &mut probe) && self.bus.peek(d_phys, &mut probe) {
								let slice = &mut bulk_buf[..chunk_bytes];
								if self.bus.read(s_phys, slice) && self.bus.write(d_phys, slice) {
									self.gset(RSI, wbits, si.wrapping_add(chunk_bytes as u64) & mask(a));
									self.gset(RDI, wbits, di.wrapping_add(chunk_bytes as u64) & mask(a));
									let c = count - chunk_elems;
									self.gset(RCX, wbits, c);
									self.cpu.journal.clear();
									self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
									if c == 0 {
										break;
									}
									continue;
								}
							}
						}
					}
					_ => {}
				}
			}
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
