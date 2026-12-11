//! Port I/O, IF/IOPL-sensitive flag instructions, control and debug registers, descriptor
//! table instructions, CPUID, MSRs, the TSC, SYSENTER/SYSEXIT and the remaining odd ones.

use iced_x86::{Mnemonic, OpKind, Register};

use super::super::*;
use crate::system::*;

impl<'a, B: Bus> Ctx<'a, B> {
	/// The TSS I/O permission bitmap check for CPL > IOPL and V86 mode.
	fn check_io(&mut self, port: u16, size: u8) -> Result<(), Fault> {
		if !self.protected() || (!self.v86() && self.cpu.sys.cpl <= self.iopl()) {
			return Ok(());
		}
		let tr = self.cpu.sys.tr;
		if tr.attr & 8 == 0 || tr.limit < 0x67 {
			return Err(self.gp(0));
		}
		let iopb = self.sys_read(tr.base + 0x66, 2)?;
		let first = iopb + (port as u64 >> 3);
		if first + 1 > tr.limit as u64 {
			return Err(self.gp(0));
		}
		let bits = self.sys_read(tr.base + first, 2)?;
		let m = ((1u64 << size) - 1) << (port & 7);
		if bits & m != 0 {
			return Err(self.gp(0));
		}
		Ok(())
	}

	pub(super) fn port_io(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		match m {
			In => {
				let size = self.op_bits(0) / 8;
				let port = if self.ins.op_kind(1) == OpKind::Register { self.gget(RDX, 16) as u16 } else { self.ins.immediate8() as u16 };
				self.check_io(port, size as u8)?;
				let v = self.bus.io_read(port, size as u8) as u64;
				self.write_op(0, v)
			}
			Out => {
				let size = self.op_bits(1) / 8;
				let port = if self.ins.op_kind(0) == OpKind::Register { self.gget(RDX, 16) as u16 } else { self.ins.immediate8() as u16 };
				self.check_io(port, size as u8)?;
				let v = self.read_op(1)?;
				self.bus.io_write(port, size as u8, v as u32);
				Ok(())
			}
			_ => {
				let size: u64 = match m {
					Insb | Outsb => 1,
					Insw | Outsw => 2,
					_ => 4,
				};
				let ins = matches!(m, Insb | Insw | Insd);
				let a = self.asz;
				let rep = self.ins.has_rep_prefix() || self.ins.has_repne_prefix();
				let port = self.gget(RDX, 16) as u16;
				self.check_io(port, size as u8)?;
				let step = if self.flag(DF) { size.wrapping_neg() } else { size };
				let src_seg = seg_index(self.ins.memory_segment());
				loop {
					if rep && self.gget(RCX, a) == 0 {
						break;
					}
					if ins {
						let di = self.gget(RDI, a);
						let d = self.linear(ES, di, size)?;
						let v = self.bus.io_read(port, size as u8) as u64;
						self.write_mem(d, size as usize, v)?;
						self.gset(RDI, a, di.wrapping_add(step) & mask(a));
					} else {
						let si = self.gget(RSI, a);
						let s = self.linear(src_seg, si, size)?;
						let v = self.read_mem(s, size as usize)?;
						self.bus.io_write(port, size as u8, v as u32);
						self.gset(RSI, a, si.wrapping_add(step) & mask(a));
					}
					if !rep {
						break;
					}
					let c = self.gget(RCX, a).wrapping_sub(1) & mask(a);
					self.gset(RCX, a, c);
					self.cpu.journal.clear();
					self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
					if c == 0 {
						break;
					}
				}
				Ok(())
			}
		}
	}

	pub(super) fn flag_ops(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		let prot = self.protected();
		let v86 = self.v86();
		let iopl = self.iopl();
		let cpl = self.cpu.sys.cpl;
		match m {
			Cli | Sti => {
				if (v86 && iopl < 3) || (prot && !v86 && cpl > iopl) {
					return Err(self.gp(0));
				}
				if m == Cli {
					self.cpu.rflags &= !IF;
				} else {
					if self.cpu.rflags & IF == 0 {
						self.cpu.sys.inhibit = true;
					}
					self.cpu.rflags |= IF;
				}
				Ok(())
			}
			Hlt => {
				if prot && cpl != 0 {
					return Err(self.gp(0));
				}
				self.cpu.sys.halted = true;
				Ok(())
			}
			Pushf | Pushfd | Pushfq => {
				if v86 && iopl < 3 {
					return Err(self.gp(0));
				}
				let size = (-self.ins.stack_pointer_increment()) as usize;
				let v = self.cpu.rflags & !(FLAG_VM | FLAG_RF) & 0x003F_FFFF;
				self.push(v | 2, size)
			}
			_ => {
				if v86 && iopl < 3 {
					return Err(self.gp(0));
				}
				let size = self.ins.stack_pointer_increment() as usize;
				let v = self.pop(size)?;
				let mut msk = CF | PF | AF | ZF | SF | TF | DF | OF | FLAG_NT;
				if size >= 4 {
					msk |= FLAG_AC | FLAG_ID;
				}
				if !prot {
					msk |= IF | IOPL_MASK;
				} else if v86 {
					msk |= IF;
				} else {
					if cpl == 0 {
						msk |= IOPL_MASK;
					}
					if cpl <= iopl {
						msk |= IF;
					}
				}
				self.cpu.rflags = (self.cpu.rflags & !msk) | (v & msk) | 2;
				if size >= 4 {
					self.cpu.rflags &= !FLAG_RF;
				}
				Ok(())
			}
		}
	}

	fn need_cpl0(&mut self) -> Result<(), Fault> {
		if self.protected() && (self.v86() || self.cpu.sys.cpl != 0) {
			return Err(self.gp(0));
		}
		Ok(())
	}

	pub(super) fn write_cr0(&mut self, v: u64) {
		let old = self.cpu.sys.cr0;
		let v = v | CR0_ET;
		self.cpu.sys.cr0 = v;
		if (old ^ v) & (CR0_PG | CR0_WP | CR0_PE) != 0 {
			self.cpu.sys.flush_tlb();
		}
		if v & CR0_PG != 0 && old & CR0_PG == 0 && self.cpu.sys.efer & EFER_LME != 0 {
			self.cpu.sys.efer |= EFER_LMA;
		}
		if v & CR0_PG == 0 {
			self.cpu.sys.efer &= !EFER_LMA;
		}
		if v & CR0_PE == 0 {
			self.cpu.sys.cpl = 0;
		}
		self.cpu.update_mode();
	}

	pub(super) fn mov_control(&mut self, r0: Register, r1: Register) -> Result<(), Fault> {
		self.need_cpl0()?;
		if r0.is_tr() || r1.is_tr() {
			if r1.is_tr() {
				self.reg_set(r0, 0);
			}
			return Ok(());
		}
		if r1.is_cr() || r1.is_dr() {
			let v = if r1.is_cr() {
				match r1 {
					Register::CR0 => self.cpu.sys.cr0,
					Register::CR2 => self.cpu.sys.cr2,
					Register::CR3 => self.cpu.sys.cr3,
					Register::CR4 => self.cpu.sys.cr4,
					Register::CR8 => self.cpu.sys.cr8,
					_ => return Err(fault(vector::UD)),
				}
			} else {
				let i = r1.number() - Register::DR0.number();
				match i {
					4 => self.cpu.sys.dr[6],
					5 => self.cpu.sys.dr[7],
					_ => self.cpu.sys.dr[i.min(7)],
				}
			};
			let (idx, _) = Self::reg_loc(r0);
			let bits = if self.is64() { 64 } else { 32 };
			self.gset(idx, bits, v);
			return Ok(());
		}
		let (idx, _) = Self::reg_loc(r1);
		let v = self.gget(idx, if self.is64() { 64 } else { 32 });
		if r0.is_dr() {
			let i = r0.number() - Register::DR0.number();
			let i = match i {
				4 => 6,
				5 => 7,
				_ => i.min(7),
			};
			self.cpu.sys.dr[i] = v;
			return Ok(());
		}
		match r0 {
			Register::CR0 => self.write_cr0(v),
			Register::CR2 => self.cpu.sys.cr2 = v,
			Register::CR3 => {
				self.cpu.sys.cr3 = v;
				self.cpu.sys.flush_tlb();
			}
			Register::CR4 => {
				self.cpu.sys.cr4 = v;
				self.cpu.sys.flush_tlb();
			}
			Register::CR8 => self.cpu.sys.cr8 = v & 0xF,
			_ => return Err(fault(vector::UD)),
		}
		Ok(())
	}

	fn load_ldt(&mut self, sel: u16) -> Result<(), Fault> {
		if sel & !3 == 0 {
			self.cpu.sys.ldtr = SysSeg { selector: sel, ..Default::default() };
			return Ok(());
		}
		if sel & 4 != 0 {
			return Err(self.gp((sel & !3) as u32));
		}
		let (d, addr) = self.fetch_desc(sel)?;
		if d.is_segment() || d.typ() != 2 {
			return Err(self.gp((sel & !3) as u32));
		}
		if !d.present() {
			return Err(self.fault_code(vector::NP, (sel & !3) as u32));
		}
		let mut base = d.base;
		if self.cpu.sys.long_mode() {
			base |= self.sys_read(addr + 8, 4)? << 32;
		}
		self.cpu.sys.ldtr = SysSeg { selector: sel, base, limit: d.limit, attr: d.attr };
		Ok(())
	}

	fn load_tr(&mut self, sel: u16) -> Result<(), Fault> {
		if sel & !3 == 0 || sel & 4 != 0 {
			return Err(self.gp((sel & !3) as u32));
		}
		let (d, addr) = self.fetch_desc(sel)?;
		if d.is_segment() || !matches!(d.typ(), 1 | 9) {
			return Err(self.gp((sel & !3) as u32));
		}
		if !d.present() {
			return Err(self.fault_code(vector::NP, (sel & !3) as u32));
		}
		let mut base = d.base;
		if self.cpu.sys.long_mode() {
			base |= self.sys_read(addr + 8, 4)? << 32;
		}
		// mark the TSS busy
		self.sys_write(addr + 5, 1, (d.attr as u64 & 0xFF) | 2)?;
		self.cpu.sys.tr = SysSeg { selector: sel, base, limit: d.limit, attr: d.attr | 2 };
		Ok(())
	}

	pub(super) fn desc_ops(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		let osz = self.ins.memory_size().size();
		match m {
			Lgdt | Lidt => {
				self.need_cpl0()?;
				let bsz = if self.is64() { 8 } else { 4 };
				let a = self.mem_lin(2 + bsz as u64)?;
				let limit = self.read_mem(a, 2)? as u32;
				let mut base = self.read_mem(a + 2, bsz)?;
				if !self.is64() && matches!(self.ins.code(), iced_x86::Code::Lgdt_m1632_16 | iced_x86::Code::Lidt_m1632_16) {
					base &= 0x00FF_FFFF;
				}
				let t = SysSeg { selector: 0, base, limit, attr: 0 };
				if m == Lgdt {
					self.cpu.sys.gdtr = t;
				} else {
					self.cpu.sys.idtr = t;
				}
				let _ = osz;
				Ok(())
			}
			Sgdt | Sidt => {
				let t = if m == Sgdt { self.cpu.sys.gdtr } else { self.cpu.sys.idtr };
				let bsz = if self.is64() { 8 } else { 4 };
				let a = self.mem_lin(2 + bsz as u64)?;
				self.write_mem(a, 2, t.limit as u64)?;
				self.write_mem(a + 2, bsz, t.base)
			}
			Lldt | Ltr => {
				if !self.protected() || self.v86() {
					return Err(fault(vector::UD));
				}
				self.need_cpl0()?;
				let sel = self.read_op(0)? as u16;
				if m == Lldt { self.load_ldt(sel) } else { self.load_tr(sel) }
			}
			Sldt | Str => {
				if !self.protected() || self.v86() {
					return Err(fault(vector::UD));
				}
				let v = if m == Sldt { self.cpu.sys.ldtr.selector } else { self.cpu.sys.tr.selector } as u64;
				self.write_op(0, v)
			}
			Smsw => {
				let v = self.cpu.sys.cr0 & if self.ins.op_kind(0) == OpKind::Register { u64::MAX } else { 0xFFFF };
				self.write_op(0, v)
			}
			Lmsw => {
				self.need_cpl0()?;
				let v = self.read_op(0)? & 0xF;
				let cr0 = self.cpu.sys.cr0;
				// LMSW sets PE but never clears it
				let n = (cr0 & !0xE) | v | (cr0 & CR0_PE);
				self.write_cr0(n);
				Ok(())
			}
			Clts => {
				self.need_cpl0()?;
				self.cpu.sys.cr0 &= !CR0_TS;
				Ok(())
			}
			Invlpg => {
				self.need_cpl0()?;
				let a = self.mem_lin(1)?;
				self.cpu.sys.flush_page(a);
				Ok(())
			}
			Wbinvd | Invd => self.need_cpl0(),
			Clflush | Clflushopt => Ok(()),
			Lar | Lsl | Verr | Verw => {
				if !self.protected() || self.v86() {
					return Err(fault(vector::UD));
				}
				let sel = self.read_op(if matches!(m, Verr | Verw) { 0 } else { 1 })? as u16;
				let res = if sel & !3 == 0 { None } else { self.fetch_desc(sel).ok() };
				let cpl = self.cpu.sys.cpl;
				let rpl = (sel & 3) as u8;
				let ok = match res {
					None => None,
					Some((d, _)) => {
						let priv_ok = (d.is_code() && d.conforming()) || rpl.max(cpl) <= d.dpl();
						let type_ok = match m {
							Lar => d.is_segment() || matches!(d.typ(), 1 | 2 | 3 | 4 | 5 | 9 | 0xB | 0xC),
							Lsl => d.is_segment() || matches!(d.typ(), 1 | 2 | 3 | 9 | 0xB),
							Verr => d.is_segment() && d.readable(),
							_ => d.writable_data(),
						};
						if priv_ok && type_ok { Some(d) } else { None }
					}
				};
				match ok {
					None => {
						self.set_flags(ZF, 0);
						Ok(())
					}
					Some(d) => {
						self.set_flags(ZF, ZF);
						match m {
							Lar => self.write_op(0, (d.raw >> 32) & 0x00F0_FF00),
							Lsl => self.write_op(0, d.limit as u64),
							_ => Ok(()),
						}
					}
				}
			}
			_ => {
				// ARPL
				if !self.protected() || self.v86() {
					return Err(fault(vector::UD));
				}
				let d = self.read_op(0)?;
				let s = self.read_op(1)?;
				if d & 3 < s & 3 {
					self.write_op(0, (d & !3) | (s & 3))?;
					self.set_flags(ZF, ZF);
				} else {
					self.set_flags(ZF, 0);
				}
				Ok(())
			}
		}
	}

	fn rdmsr(&mut self, idx: u32) -> u64 {
		let s = &self.cpu.sys;
		match idx {
			0x10 => s.tsc.wrapping_add(s.icount),
			0x1B => s.apic_base,
			0x174 => s.sysenter_cs,
			0x175 => s.sysenter_esp,
			0x176 => s.sysenter_eip,
			0x277 => s.pat,
			0xC000_0080 => s.efer,
			0xC000_0081 => s.star,
			0xC000_0082 => s.lstar,
			0xC000_0083 => s.cstar,
			0xC000_0084 => s.sfmask,
			0xC000_0100 => self.cpu.seg[FS].base,
			0xC000_0101 => self.cpu.seg[GS].base,
			0xC000_0102 => s.kernel_gs_base,
			_ => *s.msrs.get(&idx).unwrap_or(&0),
		}
	}

	fn wrmsr(&mut self, idx: u32, v: u64) {
		let s = &mut self.cpu.sys;
		match idx {
			0x10 => s.tsc = v.wrapping_sub(s.icount),
			0x1B => s.apic_base = v,
			0x174 => s.sysenter_cs = v & 0xFFFF,
			0x175 => s.sysenter_esp = v,
			0x176 => s.sysenter_eip = v,
			0x277 => s.pat = v,
			0xC000_0080 => {
				let lma = s.efer & EFER_LMA;
				s.efer = (v & !EFER_LMA) | lma;
			}
			0xC000_0081 => s.star = v,
			0xC000_0082 => s.lstar = v,
			0xC000_0083 => s.cstar = v,
			0xC000_0084 => s.sfmask = v,
			0xC000_0100 => self.cpu.seg[FS].base = v,
			0xC000_0101 => self.cpu.seg[GS].base = v,
			0xC000_0102 => s.kernel_gs_base = v,
			_ => {
				s.msrs.insert(idx, v);
			}
		}
	}

	pub(super) fn misc_ops(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		match m {
			Cpuid => {
				let leaf = self.gget(RAX, 32) as u32;
				let sub = self.gget(RCX, 32) as u32;
				let [a, b, c, d] = crate::cpuid::query(self.cpu, leaf, sub);
				self.gset(RAX, 32, a as u64);
				self.gset(RBX, 32, b as u64);
				self.gset(RCX, 32, c as u64);
				self.gset(RDX, 32, d as u64);
				Ok(())
			}
			Rdtsc | Rdtscp => {
				if self.cpu.sys.cr4 & CR4_TSD != 0 && self.protected() && self.cpu.sys.cpl != 0 {
					return Err(self.gp(0));
				}
				let t = self.cpu.sys.tsc.wrapping_add(self.cpu.sys.icount);
				self.gset(RAX, 32, t & 0xFFFF_FFFF);
				self.gset(RDX, 32, t >> 32);
				if m == Rdtscp {
					self.gset(RCX, 32, 0);
				}
				Ok(())
			}
			Rdmsr | Wrmsr => {
				self.need_cpl0()?;
				let idx = self.gget(RCX, 32) as u32;
				if m == Rdmsr {
					let v = self.rdmsr(idx);
					self.gset(RAX, 32, v & 0xFFFF_FFFF);
					self.gset(RDX, 32, v >> 32);
				} else {
					let v = self.gget(RAX, 32) | (self.gget(RDX, 32) << 32);
					self.wrmsr(idx, v);
				}
				Ok(())
			}
			Rdpmc => {
				self.gset(RAX, 32, 0);
				self.gset(RDX, 32, 0);
				Ok(())
			}
			Sysenter => {
				let cs = self.cpu.sys.sysenter_cs as u16;
				if !self.protected() || cs & !3 == 0 {
					return Err(self.gp(0));
				}
				self.cpu.rflags &= !(FLAG_VM | IF | FLAG_RF);
				self.cpu.sys.cpl = 0;
				self.set_seg(CS, cs & !3, 0, 0xFFFF_FFFF, 0xC9B);
				self.set_seg(SS, (cs & !3) + 8, 0, 0xFFFF_FFFF, 0xC93);
				self.cpu.gpr[RSP] = self.cpu.sys.sysenter_esp & 0xFFFF_FFFF;
				self.next = self.cpu.sys.sysenter_eip & 0xFFFF_FFFF;
				Ok(())
			}
			Sysexit => {
				let cs = self.cpu.sys.sysenter_cs as u16;
				if !self.protected() || self.v86() || self.cpu.sys.cpl != 0 || cs & !3 == 0 {
					return Err(self.gp(0));
				}
				self.cpu.sys.cpl = 3;
				self.set_seg(CS, ((cs & !3) + 16) | 3, 0, 0xFFFF_FFFF, 0xCFB);
				self.set_seg(SS, ((cs & !3) + 24) | 3, 0, 0xFFFF_FFFF, 0xCF3);
				self.cpu.gpr[RSP] = self.gget(RCX, 32);
				self.next = self.gget(RDX, 32);
				Ok(())
			}
			Syscall | Sysret | Swapgs => Err(unimplemented()),
			Xgetbv => {
				let x = self.cpu.sys.xcr0;
				self.gset(RAX, 32, x & 0xFFFF_FFFF);
				self.gset(RDX, 32, x >> 32);
				Ok(())
			}
			Xsetbv => {
				self.need_cpl0()?;
				self.cpu.sys.xcr0 = self.gget(RAX, 32) | (self.gget(RDX, 32) << 32) | 1;
				Ok(())
			}
			Bound => {
				let bits = self.op_bits(0);
				let n = (bits / 8) as u64;
				let idx = sext(self.read_op(0)?, bits);
				let a = self.mem_lin(n * 2)?;
				let lo = sext(self.read_mem(a, n as usize)?, bits);
				let hi = sext(self.read_mem(a + n, n as usize)?, bits);
				if idx < lo || idx > hi {
					return Err(fault(vector::BR));
				}
				Ok(())
			}
			Enter => {
				let size = self.ins.immediate16() as u64;
				let level = (self.ins.immediate8_2nd() & 31) as u64;
				let osz = if self.is64() { 8 } else if self.ins.code() == iced_x86::Code::Enterw_imm16_imm8 { 2 } else { 4 };
				let sb = self.stack_bits();
				let bp = self.gget(RBP, sb);
				self.push(bp, osz)?;
				let frame = self.gget(RSP, sb);
				if level > 0 {
					let mut tbp = bp;
					for _ in 1..level {
						tbp = tbp.wrapping_sub(osz as u64) & mask(sb);
						let a = self.linear(SS, tbp, osz as u64)?;
						let v = self.read_mem(a, osz)?;
						self.push(v, osz)?;
					}
					self.push(frame, osz)?;
				}
				self.gset(RBP, (osz * 8) as u32, frame);
				let sp = self.gget(RSP, sb).wrapping_sub(size) & mask(sb);
				self.gset(RSP, sb, sp);
				Ok(())
			}
			Rdrand | Rdseed => {
				let bits = self.op_bits(0);
				let t = self.cpu.sys.icount.wrapping_mul(0x9E37_79B9_7F4A_7C15).rotate_left(17);
				self.write_op(0, t & mask(bits))?;
				self.set_flags(ARITH, CF);
				Ok(())
			}
			Rdpid => self.write_op(0, 0),
			Monitor => Ok(()),
			Mwait => {
				self.cpu.sys.halted = true;
				Ok(())
			}
			_ => Err(fault(vector::UD)),
		}
	}
}
