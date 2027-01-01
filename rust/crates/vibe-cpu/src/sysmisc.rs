//! Port I/O, IF/IOPL-sensitive flag instructions, control and debug registers, descriptor
//! table instructions, CPUID, MSRs, the TSC, SYSENTER/SYSEXIT and the remaining odd ones.

use iced_x86::{Mnemonic, OpKind, Register};

use super::super::*;
use crate::system::*;

const MSR_TSC_ADJUST: u32 = 0x3B;
const MSR_SPEC_CTRL: u32 = 0x48;
const MSR_PRED_CMD: u32 = 0x49;
const MSR_BIOS_SIGN_ID: u32 = 0x8B;
const MSR_MTRRCAP: u32 = 0xFE;
const MSR_ARCH_CAPABILITIES: u32 = 0x10A;
const MSR_MCG_CAP: u32 = 0x179;
const MSR_MISC_ENABLE: u32 = 0x1A0;
const MSR_MTRR_DEF_TYPE: u32 = 0x2FF;
const MSR_TSC_DEADLINE: u32 = 0x6E0;
const MSR_TSC_AUX: u32 = 0xC000_0103;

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
				if matches!(port, 0x5658 | 0x5659) && self.gget(RAX, 32) as u32 == 0x564D_5868 {
					let mut regs = [
						self.gget(RAX, 32) as u32,
						self.gget(RBX, 32) as u32,
						self.gget(RCX, 32) as u32,
						self.gget(RDX, 32) as u32,
						self.gget(RSI, 32) as u32,
						self.gget(RDI, 32) as u32,
					];
					if self.bus.vmware_backdoor(&mut regs) {
						self.gset(RAX, 32, regs[0] as u64);
						self.gset(RBX, 32, regs[1] as u64);
						self.gset(RCX, 32, regs[2] as u64);
						self.gset(RDX, 32, regs[3] as u64);
						self.gset(RSI, 32, regs[4] as u64);
						self.gset(RDI, 32, regs[5] as u64);
						return Ok(());
					}
				}
				// Allow Ring-3 Win16/Win32 HWND client-rect sync to read port 0x51C (returns 0x56 magic).
				if port == 0x051C && size == 1 {
					let v = self.bus.io_read(port, 1) as u64;
					return self.write_op(0, v);
				}
				self.check_io(port, size as u8)?;
				let v = self.bus.io_read(port, size as u8) as u64;
				self.write_op(0, v)
			}
			Out => {
				let size = self.op_bits(1) / 8;
				let port = if self.ins.op_kind(0) == OpKind::Register { self.gget(RDX, 16) as u16 } else { self.ins.immediate8() as u16 };
				if matches!(port, 0x5658 | 0x5659) && size == 4 && self.gget(RAX, 32) as u32 == 0x564D_5868 {
					let mut regs = [
						self.gget(RAX, 32) as u32,
						self.gget(RBX, 32) as u32,
						self.gget(RCX, 32) as u32,
						self.gget(RDX, 32) as u32,
						self.gget(RSI, 32) as u32,
						self.gget(RDI, 32) as u32,
					];
					if self.bus.vmware_backdoor(&mut regs) {
						self.gset(RAX, 32, regs[0] as u64);
						self.gset(RBX, 32, regs[1] as u64);
						self.gset(RCX, 32, regs[2] as u64);
						self.gset(RDX, 32, regs[3] as u64);
						self.gset(RSI, 32, regs[4] as u64);
						self.gset(RDI, 32, regs[5] as u64);
						return Ok(());
					}
				}
				// Allow Ring-3 Win16/Win32 HWND client-rect sync to write packets to port 0x51C.
				if port == 0x051C && size == 1 {
					let v = self.read_op(1)?;
					self.bus.io_write(port, 1, v as u32);
					return Ok(());
				}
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
				// Allow Ring-3 Win16/Win32 HWND client-rect sync to use INSB/OUTSB on port 0x51C.
				if !(port == 0x051C && size == 1) {
					self.check_io(port, size as u8)?;
				}
				let df = self.flag(DF);
				let step = if df { size.wrapping_neg() } else { size };
				let src_seg = seg_index(self.ins.memory_segment());
				let paging = self.cpu.sys.cr0 & CR0_PG != 0;
				let can_bulk = rep && !df;
				loop {
					let count = if rep { self.gget(RCX, a) } else { 1 };
					if rep && count == 0 {
						break;
					}
					if can_bulk && count >= 2 {
						if self.io_string_rep_bulk(ins, size, a, port, src_seg, paging)? {
							break;
						}
						let rem = self.gget(RCX, a);
						if rem == 0 {
							break;
						}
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

	/// Bulk page-slice executor for forward REP INS / REP OUTS (byte, word, dword).
	/// Translates once per 4 KiB page and transfers up to a full page per bus write/read
	/// while preserving exact architectural RCX/RDI/RSI state on page faults.
	#[inline(never)]
	fn io_string_rep_bulk(
		&mut self,
		ins: bool,
		size: u64,
		a: u32,
		port: u16,
		src_seg: usize,
		paging: bool,
	) -> Result<bool, Fault> {
		let mut bulk_buf = [0u8; 4096];
		loop {
			let count = self.gget(RCX, a);
			if count == 0 {
				return Ok(true);
			}
			if count < 2 {
				return Ok(false);
			}
			if ins {
				let di = self.gget(RDI, a);
				let d_lin = self.linear(ES, di, size)?;
				let d_phys = if paging { self.xlate(d_lin, Access::Write)? } else { d_lin };
				let chunk_elems = count.min(self.max_chunk_elems(ES, di, d_lin, size, a));
				if chunk_elems < 2 {
					return Ok(false);
				}
				let chunk_bytes = (chunk_elems * size) as usize;
				let end_phys = d_phys + chunk_bytes as u64 - 1;
				if Self::is_mmio_phys(d_phys) || Self::is_mmio_phys(end_phys) {
					return Ok(false);
				}
				let mut probe = [0u8; 1];
				if !self.bus.peek(d_phys, &mut probe) || !self.bus.peek(end_phys, &mut probe) {
					return Ok(false);
				}
				match size {
					1 => {
						for byte in &mut bulk_buf[..chunk_bytes] {
							*byte = self.bus.io_read(port, 1) as u8;
						}
					}
					2 => {
						for slot in bulk_buf[..chunk_bytes].chunks_exact_mut(2) {
							let w = self.bus.io_read(port, 2) as u16;
							slot.copy_from_slice(&w.to_le_bytes());
						}
					}
					_ => {
						for slot in bulk_buf[..chunk_bytes].chunks_exact_mut(4) {
							let d = self.bus.io_read(port, 4);
							slot.copy_from_slice(&d.to_le_bytes());
						}
					}
				}
				if !self.bus.write(d_phys, &bulk_buf[..chunk_bytes]) {
					return Err(fault(vector::PF));
				}
				self.gset(RDI, a, di.wrapping_add(chunk_elems * size) & mask(a));
				let c = count - chunk_elems;
				self.gset(RCX, a, c);
				self.cpu.journal.clear();
				self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
				if c == 0 {
					return Ok(true);
				}
			} else {
				let si = self.gget(RSI, a);
				let s_lin = self.linear(src_seg, si, size)?;
				let s_phys = if paging { self.xlate(s_lin, Access::Read)? } else { s_lin };
				let chunk_elems = count.min(self.max_chunk_elems(src_seg, si, s_lin, size, a));
				if chunk_elems < 2 {
					return Ok(false);
				}
				let chunk_bytes = (chunk_elems * size) as usize;
				let end_phys = s_phys + chunk_bytes as u64 - 1;
				if Self::is_mmio_phys(s_phys) || Self::is_mmio_phys(end_phys) {
					return Ok(false);
				}
				if !self.bus.read(s_phys, &mut bulk_buf[..chunk_bytes]) {
					return Ok(false);
				}
				match size {
					1 => {
						for &byte in &bulk_buf[..chunk_bytes] {
							self.bus.io_write(port, 1, byte as u32);
						}
					}
					2 => {
						for slot in bulk_buf[..chunk_bytes].chunks_exact(2) {
							let w = u16::from_le_bytes([slot[0], slot[1]]);
							self.bus.io_write(port, 2, w as u32);
						}
					}
					_ => {
						for slot in bulk_buf[..chunk_bytes].chunks_exact(4) {
							let d = u32::from_le_bytes([slot[0], slot[1], slot[2], slot[3]]);
							self.bus.io_write(port, 4, d);
						}
					}
				}
				self.gset(RSI, a, si.wrapping_add(chunk_elems * size) & mask(a));
				let c = count - chunk_elems;
				self.gset(RCX, a, c);
				self.cpu.journal.clear();
				self.cpu.checkpoint = Some((self.cpu.gpr, self.ip, self.cpu.rflags));
				if c == 0 {
					return Ok(true);
				}
			}
		}
	}

	pub(super) fn flag_ops(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		let prot = self.protected();
		let v86 = self.v86();
		let iopl = self.iopl();
		let cpl = self.cpu.sys.cpl;
		let vme = self.cpu.sys.cr4 & CR4_VME != 0;
		let pvi = self.cpu.sys.cr4 & CR4_PVI != 0;
		match m {
			Cli | Sti => {
				if v86 && iopl < 3 {
					if !vme {
						return Err(self.gp(0));
					}
					if m == Cli {
						self.cpu.rflags &= !FLAG_VIF;
					} else {
						if self.cpu.rflags & (FLAG_VIP | TF) != 0 {
							return Err(self.gp(0));
						}
						self.cpu.rflags |= FLAG_VIF;
					}
					return Ok(());
				}
				if prot && !v86 && cpl > iopl {
					if cpl == 3 && pvi {
						if m == Cli {
							self.cpu.rflags &= !FLAG_VIF;
						} else {
							if self.cpu.rflags & FLAG_VIP != 0 {
								return Err(self.gp(0));
							}
							self.cpu.rflags |= FLAG_VIF;
						}
						return Ok(());
					}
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
				let size = (-self.ins.stack_pointer_increment()) as usize;
				if v86 && iopl < 3 {
					if !vme || size != 2 {
						return Err(self.gp(0));
					}
					let mut v = (self.cpu.rflags & 0xFFFF) | 2;
					v = (v & !IF) | IOPL_MASK | if self.cpu.rflags & FLAG_VIF != 0 { IF } else { 0 };
					return self.push(v, 2);
				}
				let v = self.cpu.rflags & !(FLAG_VM | FLAG_RF) & 0x003F_FFFF;
				self.push(v | 2, size)
			}
			_ => {
				let size = self.ins.stack_pointer_increment() as usize;
				if v86 && iopl < 3 {
					if !vme || size != 2 {
						return Err(self.gp(0));
					}
					let v = self.pop(2)?;
					if (v & TF != 0) || ((self.cpu.rflags & FLAG_VIP != 0) && (v & IF != 0)) {
						return Err(self.gp(0));
					}
					let msk = CF | PF | AF | ZF | SF | DF | OF | FLAG_NT;
					let vif = if v & IF != 0 { FLAG_VIF } else { 0 };
					self.cpu.rflags = (self.cpu.rflags & !(msk | FLAG_VIF)) | (v & msk) | vif | 2;
					return Ok(());
				}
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

	/// Models the 486/Pentium instruction prefetch queue across `mov cr0, r32` when a 32-bit
	/// kernel enables paging without identity-mapping the immediately following jump (Windows CE
	/// 2.0 `KernelStart` executes `mov cr0, eax; jmp ebx` into `0x80203d78`). Only fires when the
	/// next instruction is unmapped under the new page tables and is a jump to a mapped target.
	fn prefetch_jmp_after_enable_paging(&mut self) {
		let cs_base = self.cpu.seg[CS].base;
		let lin = cs_base.wrapping_add(self.next) & 0xFFFF_FFFF;
		let saved_cr2 = self.cpu.sys.cr2;
		if self.cpu.sys.translate(self.bus, lin, Access::Fetch, 0).is_ok() {
			return;
		}
		self.cpu.sys.cr2 = saved_cr2;
		let mut op = [0u8; 5];
		if !self.bus.read(lin, &mut op[..2]) {
			return;
		}
		let target = if op[0] == 0xFF && (0xE0..=0xE7).contains(&op[1]) {
			let reg = (op[1] & 7) as usize;
			self.gget(reg, 32)
		} else if op[0] == 0xEB {
			self.next.wrapping_add(2).wrapping_add(op[1] as i8 as i64 as u64) & 0xFFFF_FFFF
		} else if op[0] == 0xE9 && self.bus.read(lin, &mut op[..5]) {
			let disp = i32::from_le_bytes([op[1], op[2], op[3], op[4]]) as i64 as u64;
			self.next.wrapping_add(5).wrapping_add(disp) & 0xFFFF_FFFF
		} else {
			return;
		};
		if target > self.cpu.seg[CS].limit as u64 {
			return;
		}
		let target_lin = cs_base.wrapping_add(target) & 0xFFFF_FFFF;
		if self.cpu.sys.translate(self.bus, target_lin, Access::Fetch, 0).is_ok() {
			self.next = target;
		} else {
			self.cpu.sys.cr2 = saved_cr2;
		}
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
			Register::CR0 => {
				let old_cr0 = self.cpu.sys.cr0;
				self.write_cr0(v);
				if old_cr0 & CR0_PG == 0
					&& self.cpu.sys.cr0 & CR0_PG != 0
					&& self.cpu.mode == Mode::Bits32
					&& self.cpu.sys.efer & EFER_LMA == 0
					&& self.cpu.sys.cpl == 0
				{
					self.prefetch_jmp_after_enable_paging();
				}
			}
			Register::CR2 => self.cpu.sys.cr2 = v,
			Register::CR3 => {
				// with CR4.PCIDE, bit 63 asks to keep the TLB and is not stored; the TLB has no
				// PCID tags, so non-global entries are dropped either way
				let v = if self.cpu.sys.cr4 & CR4_PCIDE != 0 { v & !(1 << 63) } else { v };
				self.cpu.sys.cr3 = v;
				self.cpu.sys.flush_tlb_nonglobal();
			}
			Register::CR4 => {
				let old = self.cpu.sys.cr4;
				self.cpu.sys.cr4 = v;
				// paging-mode bits change how every entry was walked; clearing PGE drops the
				// global pages too
				if (old ^ v) & (CR4_PSE | CR4_PAE | CR4_PGE | CR4_PCIDE | CR4_SMEP | CR4_SMAP) != 0 {
					self.cpu.sys.flush_tlb();
				}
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
			Wbinvd | Wbnoinvd | Invd => self.need_cpl0(),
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
							// Preserve bits 16..19 (limit_hi) alongside access/AVL/D/G: Win95 KRNL386.EXE
							// reads LAR, toggles AVL (bit 12 after >> 8), and writes CX back to LDT[sel]+5..6.
							Lar => self.write_op(0, (d.raw >> 32) & 0x00FF_FF00),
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

	/// MSRs the machine models (x2APIC registers 0x800-0x83F, the Hyper-V range
	/// 0x40000000-0x400000FF, IA32_TSC_DEADLINE) go to the bus first.
	fn device_msr(idx: u32) -> bool {
		matches!(idx, 0x800..=0x83F | 0x4000_0000..=0x4000_00FF | MSR_TSC_DEADLINE)
	}

	fn rdmsr(&mut self, idx: u32) -> u64 {
		if Self::device_msr(idx) {
			if let Some(v) = self.bus.msr_read(idx) {
				return v;
			}
		}
		let s = &self.cpu.sys;
		// read-only capability MSRs and the reset values of the stored ones, as the vibeDOS
		// MSR bank reports them
		let stored = |d: u64| *s.msrs.get(&idx).unwrap_or(&d);
		match idx {
			0x10 => s.tsc.wrapping_add(s.icount),
			0x1B => s.apic_base,
			MSR_TSC_ADJUST => stored(0),
			MSR_PRED_CMD => 0,
			MSR_BIOS_SIGN_ID => stored(0xEA_0000_0000),
			MSR_MTRRCAP => 0x508,
			MSR_ARCH_CAPABILITIES => 0x13B,
			MSR_MCG_CAP => 0,
			0x174 => s.sysenter_cs,
			0x175 => s.sysenter_esp,
			0x176 => s.sysenter_eip,
			MSR_MISC_ENABLE => stored(0x4_0081),
			0x277 => s.pat,
			MSR_MTRR_DEF_TYPE => stored(0xC06),
			0xC000_0080 => s.efer,
			0xC000_0081 => s.star,
			0xC000_0082 => s.lstar,
			0xC000_0083 => s.cstar,
			0xC000_0084 => s.sfmask,
			0xC000_0100 => self.cpu.seg[FS].base,
			0xC000_0101 => self.cpu.seg[GS].base,
			0xC000_0102 => s.kernel_gs_base,
			MSR_TSC_AUX => s.tsc_aux as u64,
			// x2APIC MSRs must not return cached values when bus.msr_read declines (EXTD == 0).
			0x800..=0x83F => 0,
			_ => stored(0),
		}
	}

	fn wrmsr(&mut self, idx: u32, v: u64) {
		if Self::device_msr(idx) {
			if self.bus.msr_write(idx, v) || (0x800..=0x83F).contains(&idx) {
				return;
			}
		}
		if idx == 0x1B {
			// Notify the board so x2APIC MSR gating stays synced with IA32_APIC_BASE.EXTD.
			let _ = self.bus.msr_write(0x1B, v);
		}
		let s = &mut self.cpu.sys;
		match idx {
			0x10 => {
				let old_tsc = s.tsc.wrapping_add(s.icount);
				let old_adj = *s.msrs.get(&MSR_TSC_ADJUST).unwrap_or(&0);
				s.msrs.insert(MSR_TSC_ADJUST, old_adj.wrapping_add(v.wrapping_sub(old_tsc)));
				s.tsc = v.wrapping_sub(s.icount);
			}
			0x1B => s.apic_base = v,
			MSR_TSC_ADJUST => {
				let old_adj = *s.msrs.get(&MSR_TSC_ADJUST).unwrap_or(&0);
				let delta = v.wrapping_sub(old_adj);
				s.tsc = s.tsc.wrapping_add(delta);
				s.msrs.insert(MSR_TSC_ADJUST, v);
			}
			// IBRS, STIBP and SSBD
			MSR_SPEC_CTRL => {
				s.msrs.insert(idx, v & 7);
			}
			// writing 0 before CPUID leaf 1 is how software asks for the microcode revision
			MSR_BIOS_SIGN_ID => {
				s.msrs.insert(idx, if v == 0 { 0xEA_0000_0000 } else { v });
			}
			MSR_PRED_CMD | MSR_MTRRCAP | MSR_ARCH_CAPABILITIES | MSR_MCG_CAP => {}
			0x174 => s.sysenter_cs = v & 0xFFFF,
			0x175 => s.sysenter_esp = v,
			0x176 => s.sysenter_eip = v,
			0x277 => s.pat = v,
			MSR_MTRR_DEF_TYPE => {
				s.msrs.insert(idx, v & 0xCFF);
			}
			0xC000_0080 => {
				let lma = s.efer & EFER_LMA;
				s.efer = (v & (EFER_SCE | EFER_LME | EFER_NXE)) | lma;
			}
			0xC000_0081 => s.star = v,
			0xC000_0082 => s.lstar = v,
			0xC000_0083 => s.cstar = v,
			0xC000_0084 => s.sfmask = v & 0xFFFF_FFFF,
			0xC000_0100 => self.cpu.seg[FS].base = v,
			0xC000_0101 => self.cpu.seg[GS].base = v,
			0xC000_0102 => s.kernel_gs_base = v,
			MSR_TSC_AUX => {
				s.tsc_aux = v as u32;
				s.msrs.insert(idx, v & 0xFFFF_FFFF);
			}
			_ => {
				s.msrs.insert(idx, v);
			}
		}
		if matches!(idx, 0xC000_0100 | 0xC000_0101) {
			self.cpu.refresh_flat_segs();
		}
	}

	fn tsc_aux(&self) -> u64 {
		self.cpu.sys.tsc_aux as u64
	}

	/// SYSCALL from 64-bit mode (to IA32_LSTAR) or compatibility mode (to IA32_CSTAR, the
	/// entry WOW64 uses on AMD); legacy modes raise #UD as on Intel.
	fn syscall(&mut self) -> Result<(), Fault> {
		let s = &self.cpu.sys;
		if s.efer & EFER_SCE == 0 || !s.long_mode() || self.v86() || !self.protected() {
			return Err(fault(vector::UD));
		}
		let target = if self.is64() { s.lstar } else { s.cstar };
		if !canonical(target) {
			return Err(self.gp(0));
		}
		let kcs = ((s.star >> 32) & 0xFFFC) as u16;
		let fmask = s.sfmask;
		self.cpu.gpr[RCX] = self.next;
		self.cpu.gpr[11] = self.cpu.rflags & !FLAG_RF;
		self.cpu.rflags = (self.cpu.rflags & !fmask & !FLAG_RF) | 2;
		self.cpu.sys.cpl = 0;
		self.set_seg(SS, kcs.wrapping_add(8), 0, 0xFFFF_FFFF, 0xC93);
		self.set_seg(CS, kcs, 0, 0xFFFF_FFFF, 0xA9B);
		self.next = target;
		Ok(())
	}

	/// SYSRET: REX.W returns to 64-bit code at RCX, otherwise to compatibility mode at ECX.
	fn sysret(&mut self, wide: bool) -> Result<(), Fault> {
		let s = &self.cpu.sys;
		if s.efer & EFER_SCE == 0 || !self.is64() {
			return Err(fault(vector::UD));
		}
		if s.cpl != 0 {
			return Err(self.gp(0));
		}
		let rcx = self.cpu.gpr[RCX];
		if wide && !canonical(rcx) {
			return Err(self.gp(0));
		}
		let base = ((s.star >> 48) & 0xFFFF) as u16;
		self.cpu.rflags = (self.cpu.gpr[11] & 0x3C_7FD7) | 2;
		self.cpu.sys.cpl = 3;
		self.set_seg(SS, base.wrapping_add(8) | 3, 0, 0xFFFF_FFFF, 0xCF3);
		if wide {
			self.set_seg(CS, base.wrapping_add(16) | 3, 0, 0xFFFF_FFFF, 0xAFB);
			self.next = rcx;
		} else {
			self.set_seg(CS, base | 3, 0, 0xFFFF_FFFF, 0xCFB);
			self.next = rcx & 0xFFFF_FFFF;
		}
		Ok(())
	}

	/// INVPCID type 0 (one address), 1 (one PCID), 2 (everything) or 3 (all but global). The
	/// TLB holds only the current address space, so types 1 and 3 drop the non-global
	/// entries whichever PCID they name.
	fn invpcid(&mut self) -> Result<(), Fault> {
		if self.v86() {
			return Err(fault(vector::UD));
		}
		self.need_cpl0()?;
		let typ = self.read_op(0)?;
		let a = self.mem_lin(16)?;
		let pcid = self.read_mem(a, 8)?;
		let lin = self.read_mem(a.wrapping_add(8), 8)?;
		if typ > 3 || pcid >> 12 != 0 {
			return Err(self.gp(0));
		}
		if typ <= 1 && pcid != 0 && self.cpu.sys.cr4 & CR4_PCIDE == 0 {
			return Err(self.gp(0));
		}
		match typ {
			0 => {
				if self.is64() && !canonical(lin) {
					return Err(self.gp(0));
				}
				self.cpu.sys.flush_page(lin);
			}
			2 => self.cpu.sys.flush_tlb(),
			_ => self.cpu.sys.flush_tlb_nonglobal(),
		}
		Ok(())
	}

	/// RDFSBASE, RDGSBASE, WRFSBASE and WRGSBASE: 64-bit mode with CR4.FSGSBASE only.
	fn fsgsbase(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		if !self.is64() || self.cpu.sys.cr4 & CR4_FSGSBASE == 0 {
			return Err(fault(vector::UD));
		}
		let s = if matches!(m, Rdfsbase | Wrfsbase) { FS } else { GS };
		match m {
			Rdfsbase | Rdgsbase => {
				let v = self.cpu.seg[s].base;
				self.write_op(0, v)
			}
			_ => {
				let v = self.read_op(0)?;
				if !canonical(v) {
					return Err(self.gp(0));
				}
				self.cpu.seg[s].base = v;
				Ok(())
			}
		}
	}

	pub(super) fn misc_ops(&mut self, m: Mnemonic) -> Result<(), Fault> {
		use Mnemonic::*;
		match m {
			Cpuid => {
				let leaf = self.gget(RAX, 32) as u32;
				let sub = self.gget(RCX, 32) as u32;
				let [a, b, c, d] = if (0x4000_0000..=0x4000_00FF).contains(&leaf) {
					self.bus.cpuid(leaf, sub).unwrap_or_else(|| crate::cpuid::query(self.cpu, leaf, sub))
				} else {
					crate::cpuid::query(self.cpu, leaf, sub)
				};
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
					let aux = self.tsc_aux();
					self.gset(RCX, 32, aux);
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
				// only CR4.PCE opens the performance counters to CPL 3 and V86 mode
				let pce = self.cpu.sys.cr4 & (1 << 8) != 0;
				if self.protected() && (self.cpu.sys.cpl != 0 || self.v86()) && !pce {
					return Err(self.gp(0));
				}
				self.gset(RAX, 32, 0);
				self.gset(RDX, 32, 0);
				Ok(())
			}
			Sysenter => {
				let cs = self.cpu.sys.sysenter_cs as u16;
				if !self.protected() || cs & !3 == 0 {
					return Err(self.gp(0));
				}
				// in long mode SYSENTER enters 64-bit code with the full ESP and EIP MSRs
				let long = self.cpu.sys.long_mode();
				let width = if long { u64::MAX } else { 0xFFFF_FFFF };
				self.cpu.rflags &= !(FLAG_VM | IF | FLAG_RF);
				self.cpu.sys.cpl = 0;
				self.set_seg(SS, (cs & !3) + 8, 0, 0xFFFF_FFFF, 0xC93);
				self.set_seg(CS, cs & !3, 0, 0xFFFF_FFFF, if long { 0xA9B } else { 0xC9B });
				self.cpu.gpr[RSP] = self.cpu.sys.sysenter_esp & width;
				self.next = self.cpu.sys.sysenter_eip & width;
				Ok(())
			}
			Sysexit | Sysexitq => {
				let cs = self.cpu.sys.sysenter_cs as u16;
				if !self.protected() || self.v86() || self.cpu.sys.cpl != 0 || cs & !3 == 0 {
					return Err(self.gp(0));
				}
				// REX.W SYSEXIT returns to 64-bit code at SYSENTER_CS + 32
				let wide = m == Sysexitq;
				if wide && (!canonical(self.cpu.gpr[RCX]) || !canonical(self.cpu.gpr[RDX])) {
					return Err(self.gp(0));
				}
				self.cpu.sys.cpl = 3;
				if wide {
					self.set_seg(SS, ((cs & !3) + 40) | 3, 0, 0xFFFF_FFFF, 0xCF3);
					self.set_seg(CS, ((cs & !3) + 32) | 3, 0, 0xFFFF_FFFF, 0xAFB);
					self.cpu.gpr[RSP] = self.cpu.gpr[RCX];
					self.next = self.cpu.gpr[RDX];
				} else {
					self.set_seg(SS, ((cs & !3) + 24) | 3, 0, 0xFFFF_FFFF, 0xCF3);
					self.set_seg(CS, ((cs & !3) + 16) | 3, 0, 0xFFFF_FFFF, 0xCFB);
					self.cpu.gpr[RSP] = self.gget(RCX, 32);
					self.next = self.gget(RDX, 32);
				}
				Ok(())
			}
			Syscall => self.syscall(),
			Sysret | Sysretq => self.sysret(m == Sysretq),
			Swapgs => {
				if !self.is64() {
					return Err(fault(vector::UD));
				}
				if self.cpu.sys.cpl != 0 {
					return Err(self.gp(0));
				}
				std::mem::swap(&mut self.cpu.seg[GS].base, &mut self.cpu.sys.kernel_gs_base);
				Ok(())
			}
			Stac | Clac => {
				if self.v86() || (self.protected() && self.cpu.sys.cpl != 0) {
					return Err(fault(vector::UD));
				}
				self.set_flags(FLAG_AC, if m == Stac { FLAG_AC } else { 0 });
				Ok(())
			}
			Invpcid => self.invpcid(),
			Rdfsbase | Rdgsbase | Wrfsbase | Wrgsbase => self.fsgsbase(m),
			Xgetbv => {
				if self.cpu.sys.cr4 & (1 << 18) == 0 {
					return Err(fault(vector::UD));
				}
				// ECX=1 is XINUSE; nothing tracks the init state, so every enabled component is in use
				let x = match self.gget(RCX, 32) {
					0 | 1 => self.cpu.sys.xcr0,
					_ => return Err(self.gp(0)),
				};
				self.gset(RAX, 32, x & 0xFFFF_FFFF);
				self.gset(RDX, 32, x >> 32);
				Ok(())
			}
			Xsetbv => {
				if self.cpu.sys.cr4 & (1 << 18) == 0 {
					return Err(fault(vector::UD));
				}
				self.need_cpl0()?;
				if self.gget(RCX, 32) != 0 {
					return Err(self.gp(0));
				}
				let v = self.gget(RAX, 32) | (self.gget(RDX, 32) << 32);
				// Bit 0 (x87) must stay set, bits above AVX (2) are unsupported, and AVX requires SSE (bit 1).
				if v & 1 == 0 || v & !7 != 0 || (v & 4 != 0 && v & 2 == 0) {
					return Err(self.gp(0));
				}
				self.cpu.sys.xcr0 = v;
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
				// a 0x66 prefix gives 16-bit pushes in every mode, 64-bit included
				let osz = match self.ins.code() {
					iced_x86::Code::Enterw_imm16_imm8 => 2,
					iced_x86::Code::Enterq_imm16_imm8 => 8,
					_ => 4,
				};
				let sb = self.stack_bits();
				let bp = self.gget(RBP, sb);
				let sp0 = self.gget(RSP, sb);
				// the stores are not undone by a later fault (the host leaves them in memory),
				// so each is committed; the registers still roll back
				self.push(bp, osz)?;
				self.cpu.journal.clear();
				let frame = self.gget(RSP, sb);
				if level > 0 {
					let mut tbp = bp;
					for _ in 1..level {
						tbp = tbp.wrapping_sub(osz as u64) & mask(sb);
						let a = self.linear(SS, tbp, osz as u64)?;
						let v = self.read_mem(a, osz)?;
						self.push(v, osz)?;
						self.cpu.journal.clear();
					}
					self.push(frame, osz)?;
					self.cpu.journal.clear();
				}
				let sp = self.gget(RSP, sb).wrapping_sub(size) & mask(sb);
				// ENTER ends with a write check of the new top of stack, so a frame that runs
				// into an unmapped page faults here rather than at its first use
				let a = self.linear(SS, sp, osz as u64)?;
				let mut cur = [0u8; 8];
				let probe = if self.cpu.sys.cr0 & CR0_PG != 0 { self.write_paged(a, &[]).map(|_| ()) } else { self.read_bytes(a, &mut cur[..osz]) };
				if let Err(e) = probe {
					self.gset(RSP, sb, sp0);
					return Err(e);
				}
				self.gset(RBP, (osz * 8) as u32, frame);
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
			Rdpid => {
				let aux = self.tsc_aux();
				self.write_op(0, aux)
			}
			Monitor => Ok(()),
			Mwait => {
				self.cpu.sys.halted = true;
				Ok(())
			}
			_ => Err(fault(vector::UD)),
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	struct FlatBus(Vec<u8>);
	impl Bus for FlatBus {
		fn read(&mut self, a: u64, b: &mut [u8]) -> bool {
			let s = a as usize;
			if s + b.len() > self.0.len() {
				return false;
			}
			b.copy_from_slice(&self.0[s..s + b.len()]);
			true
		}
		fn write(&mut self, a: u64, d: &[u8]) -> bool {
			let s = a as usize;
			if s + d.len() > self.0.len() {
				return false;
			}
			self.0[s..s + d.len()].copy_from_slice(d);
			true
		}
	}

	#[test]
	fn tsc_adjust_applies_to_rdtsc_rdtscp_and_msr10() {
		let mut bus = FlatBus(vec![0u8; 0x10000]);
		let mut cpu = Cpu::new(Mode::Bits64);
		cpu.sys.cr0 = CR0_PE | CR0_ET;
		cpu.sys.cpl = 0;
		cpu.sys.tsc = 1000;
		cpu.sys.icount = 0;
		cpu.rip = 0x1000;

		// wrmsr(0x3B, 500)
		bus.write(0x1000, &[0x0F, 0x30]);
		cpu.gpr[RCX] = 0x3B;
		cpu.gpr[RAX] = 500;
		cpu.gpr[RDX] = 0;
		cpu.step(&mut bus).unwrap();
		// icount does not increment inside Cpu::step, so effective TSC = 1000 + 500 = 1500
		let t_after_adj = cpu.sys.tsc.wrapping_add(cpu.sys.icount);
		assert_eq!(t_after_adj, 1500);

		// rdmsr(0x3B) returns 500
		bus.write(cpu.rip, &[0x0F, 0x32]);
		cpu.gpr[RCX] = 0x3B;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.gpr[RAX] | (cpu.gpr[RDX] << 32), 500);

		// rdmsr(0x10) returns effective TSC
		bus.write(cpu.rip, &[0x0F, 0x32]);
		cpu.gpr[RCX] = 0x10;
		cpu.step(&mut bus).unwrap();
		let msr10 = cpu.gpr[RAX] | (cpu.gpr[RDX] << 32);
		assert_eq!(msr10, 1500);

		// rdtsc returns effective TSC
		bus.write(cpu.rip, &[0x0F, 0x31]);
		cpu.step(&mut bus).unwrap();
		let rdtsc_val = cpu.gpr[RAX] | (cpu.gpr[RDX] << 32);
		assert_eq!(rdtsc_val, 1500);

		// rdtscp returns effective TSC
		bus.write(cpu.rip, &[0x0F, 0x01, 0xF9]);
		cpu.step(&mut bus).unwrap();
		let rdtscp_val = cpu.gpr[RAX] | (cpu.gpr[RDX] << 32);
		assert_eq!(rdtscp_val, 1500);

		// wrmsr(0x10, 2000) updates TSC and shifts IA32_TSC_ADJUST by delta (2000 - 1500 = +500)
		bus.write(cpu.rip, &[0x0F, 0x30]);
		cpu.gpr[RCX] = 0x10;
		cpu.gpr[RAX] = 2000;
		cpu.gpr[RDX] = 0;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.sys.tsc.wrapping_add(cpu.sys.icount), 2000);
		assert_eq!(*cpu.sys.msrs.get(&0x3B).unwrap(), 1000);
	}

	#[test]
	fn mov_cr0_pg_prefetches_following_jmp_when_unmapped() {
		let mut bus = FlatBus(vec![0u8; 0x20000]);
		let mut cpu = Cpu::new(Mode::Bits32);
		cpu.sys.cr0 = CR0_PE | CR0_ET;
		cpu.sys.cpl = 0;
		cpu.seg[CS].base = 0;
		cpu.seg[CS].limit = 0xFFFF_FFFF;
		cpu.sys.seg_attr[CS] |= ATTR_DB;
		cpu.update_mode();

		// Page directory at 0x10000, page table at 0x11000 mapping only 0x80002000 -> 0x00002000
		// PDE index for 0x80000000 is 0x200 (byte offset 0x800). PDE 0 (0x00000000) stays empty.
		let pd = 0x10000u64;
		let pt = 0x11000u64;
		bus.write(pd + 0x800, &((pt as u32) | 0x03).to_le_bytes());
		bus.write(pt + 0x008, &0x0000_2003u32.to_le_bytes());
		cpu.sys.cr3 = pd;

		// At 0x1000 (unmapped after PG=1): mov cr0, eax; jmp ebx
		bus.write(0x1000, &[0x0F, 0x22, 0xC0, 0xFF, 0xE3]);
		cpu.rip = 0x1000;
		cpu.gpr[RAX] = CR0_PG | CR0_PE | CR0_ET | (1 << 16);
		cpu.gpr[RBX] = 0x8000_2000;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.rip, 0x8000_2000);
		assert_ne!(cpu.sys.cr0 & CR0_PG, 0);

		// When the next instruction IS identity-mapped, leave RIP pointing at it normally.
		bus.write(pd, &((pt as u32) | 0x03).to_le_bytes());
		bus.write(pt + 0x004, &0x0000_1003u32.to_le_bytes());
		cpu.sys.cr0 = CR0_PE | CR0_ET;
		cpu.sys.flush_tlb();
		cpu.rip = 0x1000;
		cpu.step(&mut bus).unwrap();
		assert_eq!(cpu.rip, 0x1003);
	}
}
