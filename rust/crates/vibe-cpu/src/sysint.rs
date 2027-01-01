//! Far control transfers and interrupts: far JMP/CALL through code segments and call
//! gates, RETF and IRET with privilege changes and V86 entry and exit, INT n and the
//! delivery of exceptions and IRQs through the real-mode IVT or the protected-mode IDT.

use iced_x86::{Code, OpKind};

use super::super::*;
use super::Event;
use crate::system::*;

impl<'a, B: Bus> Ctx<'a, B> {
	fn operand_bytes_far(&self) -> usize {
		match self.ins.op_kind(0) {
			OpKind::FarBranch16 => 2,
			OpKind::FarBranch32 => 4,
			_ => match self.ins.memory_size().size() {
				4 => 2,
				6 => 4,
				_ => 8,
			},
		}
	}

	#[cold]
	#[inline(never)]
	pub(in crate::exec) fn far_jmp_call(&mut self, call: bool) -> Result<(), Fault> {
		let osz = self.operand_bytes_far();
		let (sel, off) = match self.ins.op_kind(0) {
			OpKind::FarBranch16 => (self.ins.far_branch_selector(), self.ins.far_branch16() as u64),
			OpKind::FarBranch32 => (self.ins.far_branch_selector(), self.ins.far_branch32() as u64),
			_ => {
				let n = self.ins.memory_size().size();
				let a = self.mem_lin(n as u64)?;
				let off = self.read_mem(a, n - 2)?;
				let sel = self.read_mem(a.wrapping_add(n as u64 - 2), 2)? as u16;
				(sel, off)
			}
		};
		self.far_transfer(sel, off, call, osz)
	}

	pub(super) fn far_transfer(&mut self, sel: u16, off: u64, call: bool, osz: usize) -> Result<(), Fault> {
		if !self.protected() || self.v86() {
			if call {
				let cs = self.cpu.seg[CS].selector as u64;
				self.push(cs, osz)?;
				let ret = self.next;
				self.push(ret, osz)?;
			}
			self.load_real(CS, sel);
			self.next = off & mask(osz as u32 * 8);
			return Ok(());
		}
		if sel & !3 == 0 {
			return Err(self.gp(0));
		}
		let (d, addr) = self.fetch_desc(sel)?;
		let code = (sel & !3) as u32;
		let cpl = self.cpu.sys.cpl;
		let rpl = (sel & 3) as u8;
		if d.is_code() {
			if d.conforming() {
				if d.dpl() > cpl {
					return Err(self.gp(code));
				}
			} else if rpl > cpl || d.dpl() != cpl {
				return Err(self.gp(code));
			}
			if !d.present() {
				return Err(self.fault_code(vector::NP, code));
			}
			if self.cpu.sys.long_mode() && d.attr & ATTR_L != 0 {
				if d.attr & ATTR_DB != 0 {
					return Err(self.gp(code));
				}
				if !canonical(off) {
					return Err(self.gp(0));
				}
			} else if off > d.limit as u64 {
				return Err(self.gp(0));
			}
			if call {
				let cs = self.cpu.seg[CS].selector as u64;
				self.push(cs, osz)?;
				let ret = self.next;
				self.push(ret, osz)?;
			}
			self.set_accessed(&d, addr)?;
			self.set_seg(CS, (sel & !3) | cpl as u16, d.base, d.limit, d.attr);
			self.next = off;
			return Ok(());
		}
		if d.is_segment() {
			return Err(self.gp(code));
		}
		match d.typ() {
			4 | 0xC => self.call_gate(&d, sel, call),
			// IA-32e mode has no task switching, and a busy TSS, an LDT or an interrupt gate
			// is never a far branch target
			_ if self.cpu.sys.long_mode() || !matches!(d.typ(), 1 | 5 | 9) => Err(self.gp(code)),
			// task gates and available TSS targets (hardware task switching) are not implemented
			_ => Err(unimplemented()),
		}
	}

	fn call_gate(&mut self, g: &Descriptor, sel: u16, call: bool) -> Result<(), Fault> {
		let cpl = self.cpu.sys.cpl;
		let rpl = (sel & 3) as u8;
		let code = (sel & !3) as u32;
		if g.dpl() < cpl.max(rpl) {
			return Err(self.gp(code));
		}
		if !g.present() {
			return Err(self.fault_code(vector::NP, code));
		}
		let gate32 = g.typ() == 0xC;
		let gsz = if gate32 { 4 } else { 2 };
		let gsel = g.gate_selector();
		let goff = if gate32 { g.gate_offset() } else { g.gate_offset() & 0xFFFF };
		if gsel & !3 == 0 {
			return Err(self.gp(0));
		}
		let (cd, caddr) = self.fetch_desc(gsel)?;
		let ccode = (gsel & !3) as u32;
		if !cd.is_code() || cd.dpl() > cpl {
			return Err(self.gp(ccode));
		}
		if !cd.present() {
			return Err(self.fault_code(vector::NP, ccode));
		}
		self.set_accessed(&cd, caddr)?;
		if call && !cd.conforming() && cd.dpl() < cpl {
			let new = cd.dpl();
			let (nss, nesp) = self.tss_stack(new)?;
			let old_ss = self.cpu.seg[SS].selector as u64;
			let osb = self.stack_bits();
			let old_esp = self.gget(RSP, osb);
			let nparams = g.gate_params() as usize;
			let mut params = [0u64; 32];
			for (i, p) in params.iter_mut().enumerate().take(nparams) {
				let a = self.linear(SS, old_esp.wrapping_add((i * gsz) as u64) & mask(osb), gsz as u64)?;
				*p = self.read_mem(a, gsz)?;
			}
			let old_cs = self.cpu.seg[CS].selector as u64;
			self.cpu.sys.cpl = new;
			self.load_sreg(SS, nss)?;
			let nsb = self.stack_bits();
			self.gset(RSP, nsb, nesp);
			self.push(old_ss, gsz)?;
			self.push(old_esp, gsz)?;
			for i in (0..nparams).rev() {
				self.push(params[i], gsz)?;
			}
			self.push(old_cs, gsz)?;
			let ret = self.next;
			self.push(ret, gsz)?;
			self.set_seg(CS, (gsel & !3) | new as u16, cd.base, cd.limit, cd.attr);
			self.cpu.sys.cpl = new;
		} else {
			if call {
				let cs = self.cpu.seg[CS].selector as u64;
				self.push(cs, gsz)?;
				let ret = self.next;
				self.push(ret, gsz)?;
			}
			self.set_seg(CS, (gsel & !3) | cpl as u16, cd.base, cd.limit, cd.attr);
		}
		self.next = goff;
		Ok(())
	}

	/// SS:ESP for privilege level `dpl` from the current TSS.
	pub(super) fn tss_stack(&mut self, dpl: u8) -> Result<(u16, u64), Fault> {
		let tr = self.cpu.sys.tr;
		let ts = (tr.selector & !3) as u32;
		if tr.attr & 8 != 0 {
			let off = 4 + dpl as u64 * 8;
			if off + 5 > tr.limit as u64 {
				return Err(self.fault_code(vector::TS, ts));
			}
			let esp = self.sys_read(tr.base + off, 4)?;
			let ss = self.sys_read(tr.base + off + 4, 2)? as u16;
			Ok((ss, esp))
		} else {
			let off = 2 + dpl as u64 * 4;
			if off + 3 > tr.limit as u64 {
				return Err(self.fault_code(vector::TS, ts));
			}
			let sp = self.sys_read(tr.base + off, 2)?;
			let ss = self.sys_read(tr.base + off + 2, 2)? as u16;
			Ok((ss, sp))
		}
	}

	fn check_return_cs(&mut self, cs: u16) -> Result<Descriptor, Fault> {
		let cpl = self.cpu.sys.cpl;
		let rpl = (cs & 3) as u8;
		let code = (cs & !3) as u32;
		if cs & !3 == 0 || rpl < cpl {
			return Err(self.gp(code));
		}
		let (d, addr) = self.fetch_desc(cs)?;
		if !d.is_code() {
			return Err(self.gp(code));
		}
		if self.cpu.sys.long_mode() && d.attr & ATTR_L != 0 && d.attr & ATTR_DB != 0 {
			return Err(self.gp(code));
		}
		if (d.conforming() && d.dpl() > rpl) || (!d.conforming() && d.dpl() != rpl) {
			return Err(self.gp(code));
		}
		if !d.present() {
			return Err(self.fault_code(vector::NP, code));
		}
		self.set_accessed(&d, addr)?;
		Ok(d)
	}

	fn add_sp(&mut self, n: u64) {
		let sb = self.stack_bits();
		let sp = self.gget(RSP, sb).wrapping_add(n);
		self.gset(RSP, sb, sp);
	}

	pub(super) fn retf(&mut self) -> Result<(), Fault> {
		let osz = match self.ins.code() {
			Code::Retfw | Code::Retfw_imm16 => 2,
			Code::Retfd | Code::Retfd_imm16 => 4,
			_ => 8,
		};
		let imm = if matches!(self.ins.code(), Code::Retfw_imm16 | Code::Retfd_imm16 | Code::Retfq_imm16) { self.ins.immediate16() as u64 } else { 0 };
		let ip = self.pop(osz)?;
		let cs = self.pop(osz)? as u16;
		if !self.protected() || self.v86() {
			self.add_sp(imm);
			self.load_real(CS, cs);
			self.next = ip & mask(osz as u32 * 8);
			return Ok(());
		}
		let d = self.check_return_cs(cs)?;
		if self.cpu.sys.long_mode() && d.attr & ATTR_L != 0 {
			if !canonical(ip) {
				return Err(self.gp(0));
			}
		} else if ip > d.limit as u64 {
			return Err(self.gp(0));
		}
		let rpl = (cs & 3) as u8;
		if rpl == self.cpu.sys.cpl {
			self.add_sp(imm);
			self.set_seg(CS, cs, d.base, d.limit, d.attr);
			self.next = ip;
			return Ok(());
		}
		self.add_sp(imm);
		let nsp = self.pop(osz)?;
		let nss = self.pop(osz)? as u16;
		self.cpu.sys.cpl = rpl;
		self.set_seg(CS, cs, d.base, d.limit, d.attr);
		if self.cpu.sys.long_mode() && d.attr & ATTR_L != 0 && rpl < 3 && nss & !3 == 0 {
			self.set_seg(SS, nss, 0, 0, 0);
		} else {
			self.load_sreg(SS, nss)?;
		}
		let sb = self.stack_bits();
		self.gset(RSP, sb, nsp);
		self.add_sp(imm);
		self.invalidate_data_segs();
		self.next = ip;
		Ok(())
	}

	/// Reads bit `v` of the 32-byte TSS Interrupt Redirection Bitmap immediately preceding
	/// the IOPB (`tr.base + iopb - 32`). Returns `true` if the interrupt must go to the V86
	/// monitor (bit is 1 or TSS/bitmap is invalid), `false` if redirected to the V86 IVT.
	fn vme_irb_redirected(&mut self, v: u8) -> Result<bool, Fault> {
		let tr = self.cpu.sys.tr;
		if tr.attr & 8 == 0 || tr.limit < 0x67 {
			return Ok(true);
		}
		let iopb = self.sys_read(tr.base + 0x66, 2)?;
		if iopb < 32 {
			return Ok(true);
		}
		let byte_off = (iopb - 32) + (v as u64 >> 3);
		if byte_off > tr.limit as u64 {
			return Ok(true);
		}
		let b = self.sys_read(tr.base + byte_off, 1)?;
		Ok((b & (1 << (v & 7))) != 0)
	}

	pub(super) fn soft_int(&mut self, v: u8) -> Result<(), Fault> {
		if self.v86() {
			let vme = self.cpu.sys.cr4 & CR4_VME != 0;
			let iopl = self.iopl();
			if vme && !self.vme_irb_redirected(v)? {
				// VME Method 5: redirect INT n directly through the V86 real-mode IVT.
				let ent = self.read_mem(v as u64 * 4, 4)?;
				let mut fl = (self.cpu.rflags & 0xFFFF) | 2;
				if iopl < 3 {
					fl = (fl & !IF) | IOPL_MASK | if self.cpu.rflags & FLAG_VIF != 0 { IF } else { 0 };
				}
				let cs = self.cpu.seg[CS].selector as u64;
				let ret_ip = self.next & 0xFFFF;
				self.push(fl, 2)?;
				self.push(cs, 2)?;
				self.push(ret_ip, 2)?;
				self.cpu.rflags &= !(TF | FLAG_AC | FLAG_RF);
				if iopl < 3 {
					self.cpu.rflags &= !FLAG_VIF;
				} else {
					self.cpu.rflags &= !IF;
				}
				self.load_real(CS, (ent >> 16) as u16);
				self.next = ent & 0xFFFF;
				return Ok(());
			}
			if iopl < 3 {
				return Err(self.gp(0));
			}
		}
		if v == 0x28 && !self.protected() && (self.cpu.rflags & IF) != 0 {
			// DOS / Win2.03 / Win3.0 idle loops spin on INT 28h; when unhooked (IVT[0x28] -> IRET
			// 0xCF) and IF=1, halt until the next IRQ instead of burning 100% CPU.
			let idt = self.cpu.sys.idtr;
			let ivt_addr = idt.base.wrapping_add(0x28 * 4) & 0xFFFF_FFFF;
			if let Ok(ent) = self.read_mem(ivt_addr, 4) {
				let target = (((ent >> 16) & 0xFFFF) << 4) + (ent & 0xFFFF);
				if self.read_mem(target, 1).ok() == Some(0xCF) {
					self.cpu.sys.halted = true;
					return Ok(());
				}
			}
		}
		self.interrupt(v, Event::Software)
	}

	/// Enters the handler for vector `v`. For a software interrupt the return address is the
	/// next instruction; for an exception it is the faulting one (CS:RIP when called from
	/// deliver); for an IRQ the next instruction not yet executed.
	pub(super) fn interrupt(&mut self, v: u8, ev: Event) -> Result<(), Fault> {
		let ret_ip = match ev {
			Event::Software => self.next,
			_ => self.ip,
		};
		let flags_image = self.cpu.rflags;
		if !self.protected() {
			let idt = self.cpu.sys.idtr;
			let ent = self.read_mem(idt.base.wrapping_add(v as u64 * 4) & 0xFFFF_FFFF, 4)?;
			let cs = self.cpu.seg[CS].selector as u64;
			self.push(flags_image & 0xFFFF, 2)?;
			self.push(cs, 2)?;
			self.push(ret_ip & 0xFFFF, 2)?;
			self.cpu.rflags &= !(IF | TF | FLAG_AC);
			self.load_real(CS, (ent >> 16) as u16);
			self.next = ent & 0xFFFF;
			return Ok(());
		}
		if self.cpu.sys.long_mode() {
			return self.interrupt64(v, ev, ret_ip);
		}
		let ext = if matches!(ev, Event::Software) { 0 } else { 1 };
		let vcode = v as u32 * 8 + 2 + ext;
		let idt = self.cpu.sys.idtr;
		if v as u64 * 8 + 7 > idt.limit as u64 {
			return Err(self.gp(vcode));
		}
		let raw = self.sys_read(idt.base + v as u64 * 8, 8)?;
		let g = Descriptor::parse(raw);
		let cpl = self.cpu.sys.cpl;
		if g.is_segment() || !matches!(g.typ(), 5 | 6 | 7 | 0xE | 0xF) {
			return Err(self.gp(vcode));
		}
		if matches!(ev, Event::Software) && g.dpl() < cpl {
			return Err(self.gp(vcode));
		}
		if !g.present() {
			return Err(self.fault_code(vector::NP, vcode));
		}
		if g.typ() == 5 {
			return Err(unimplemented());
		}
		let gate32 = g.typ() & 8 != 0;
		let gsz = if gate32 { 4 } else { 2 };
		let sel = g.gate_selector();
		let off = if gate32 { g.gate_offset() } else { g.gate_offset() & 0xFFFF };
		if sel & !3 == 0 {
			return Err(self.gp(ext));
		}
		let (cd, caddr) = self.fetch_desc(sel)?;
		let ccode = (sel & !3) as u32 + ext;
		if !cd.is_code() || cd.dpl() > cpl {
			return Err(self.gp(ccode));
		}
		if !cd.present() {
			return Err(self.fault_code(vector::NP, ccode));
		}
		self.set_accessed(&cd, caddr)?;
		let from_v86 = self.v86();
		let new_cpl;
		if (!cd.conforming() && cd.dpl() < cpl) || from_v86 {
			if from_v86 && cd.dpl() != 0 {
				return Err(self.gp(ccode));
			}
			new_cpl = cd.dpl();
			let (nss, nesp) = self.tss_stack(new_cpl)?;
			let old_ss = self.cpu.seg[SS].selector as u64;
			let old_esp = self.cpu.gpr[RSP] & 0xFFFF_FFFF;
			let old_segs = [GS, FS, DS, ES].map(|s| self.cpu.seg[s].selector as u64);
			self.cpu.sys.cpl = new_cpl;
			self.cpu.rflags &= !FLAG_VM;
			self.load_sreg(SS, nss)?;
			let nsb = self.stack_bits();
			self.gset(RSP, nsb, nesp);
			if from_v86 {
				for s in old_segs {
					self.push(s, gsz)?;
				}
			}
			self.push(old_ss, gsz)?;
			self.push(old_esp, gsz)?;
			if from_v86 {
				for s in [DS, ES, FS, GS] {
					self.set_seg(s, 0, 0, 0, 0);
				}
			}
		} else {
			new_cpl = cpl;
		}
		let old_cs = self.cpu.seg[CS].selector as u64;
		self.push(flags_image & if gate32 { 0xFFFF_FFFF } else { 0xFFFF }, gsz)?;
		self.push(old_cs, gsz)?;
		self.push(ret_ip, gsz)?;
		if let Event::Exception(e) = ev {
			if has_error_code(v) {
				self.push(e.unwrap_or(0) as u64, gsz)?;
			}
		}
		self.set_seg(CS, (sel & !3) | new_cpl as u16, cd.base, cd.limit, cd.attr);
		self.cpu.sys.cpl = new_cpl;
		self.cpu.rflags &= !(TF | FLAG_NT | FLAG_RF | FLAG_VM);
		if g.typ() & 1 == 0 {
			self.cpu.rflags &= !IF;
		}
		self.cpu.update_mode();
		self.next = off;
		Ok(())
	}

	/// Long mode IDT: 16-byte gates, always a 64-bit stack frame, IST stacks.
	fn interrupt64(&mut self, v: u8, ev: Event, ret_ip: u64) -> Result<(), Fault> {
		let ext = if matches!(ev, Event::Software) { 0 } else { 1 };
		let vcode = v as u32 * 8 + 2 + ext;
		let idt = self.cpu.sys.idtr;
		if v as u64 * 16 + 15 > idt.limit as u64 {
			return Err(self.gp(vcode));
		}
		let lo = self.sys_read(idt.base + v as u64 * 16, 8)?;
		let hi = self.sys_read(idt.base + v as u64 * 16 + 8, 8)?;
		let g = Descriptor::parse(lo);
		let cpl = self.cpu.sys.cpl;
		if !matches!(g.typ(), 0xE | 0xF) || g.is_segment() {
			return Err(self.gp(vcode));
		}
		if matches!(ev, Event::Software) && g.dpl() < cpl {
			return Err(self.gp(vcode));
		}
		if !g.present() {
			return Err(self.fault_code(vector::NP, vcode));
		}
		let sel = g.gate_selector();
		let off = g.gate_offset() | (hi << 32);
		let ist = ((lo >> 32) & 7) as u64;
		if sel & !3 == 0 {
			return Err(self.gp(ext));
		}
		let (cd, caddr) = self.fetch_desc(sel)?;
		let ccode = (sel & !3) as u32 + ext;
		if !cd.is_code() || cd.dpl() > cpl || cd.attr & ATTR_L == 0 || cd.attr & ATTR_DB != 0 {
			return Err(self.gp(ccode));
		}
		if !cd.present() {
			return Err(self.fault_code(vector::NP, ccode));
		}
		if !canonical(off) {
			return Err(self.gp(0));
		}
		self.set_accessed(&cd, caddr)?;
		let old_ss = self.cpu.seg[SS].selector as u64;
		let old_rsp = self.cpu.gpr[RSP];
		let old_cs = self.cpu.seg[CS].selector as u64;
		let new_cpl = if cd.conforming() { cpl } else { cd.dpl() };
		let tr = self.cpu.sys.tr;
		let mut rsp = old_rsp;
		if new_cpl < cpl || ist != 0 {
			let off_tss = if ist != 0 { 0x24 + (ist - 1) * 8 } else { 4 + new_cpl as u64 * 8 };
			if off_tss + 7 > tr.limit as u64 {
				return Err(self.fault_code(vector::TS, (tr.selector & !3) as u32));
			}
			rsp = self.sys_read(tr.base + off_tss, 8)?;
			if !canonical(rsp) {
				return Err(self.fault_code(vector::SS, 0));
			}
			self.set_seg(SS, new_cpl as u16, 0, 0, 0x93 | ((new_cpl as u16) << 5));
		}
		rsp &= !0xF;
		self.cpu.gpr[RSP] = rsp;
		self.cpu.sys.cpl = new_cpl;
		self.set_seg(CS, (sel & !3) | new_cpl as u16, cd.base, cd.limit, cd.attr);
		self.push(old_ss, 8)?;
		self.push(old_rsp, 8)?;
		self.push(self.cpu.rflags, 8)?;
		self.push(old_cs, 8)?;
		self.push(ret_ip, 8)?;
		if let Event::Exception(e) = ev {
			if has_error_code(v) {
				self.push(e.unwrap_or(0) as u64, 8)?;
			}
		}
		self.cpu.rflags &= !(TF | FLAG_NT | FLAG_RF | FLAG_VM);
		if g.typ() & 1 == 0 {
			self.cpu.rflags &= !IF;
		}
		self.next = off;
		Ok(())
	}

	pub(super) fn iret(&mut self) -> Result<(), Fault> {
		let osz = match self.ins.mnemonic() {
			iced_x86::Mnemonic::Iret => 2,
			iced_x86::Mnemonic::Iretd => 4,
			_ => 8,
		};
		let fmask = if osz == 2 { 0xFFFF } else { 0xFFFF_FFFF };
		if !self.protected() {
			let ip = self.pop(osz)?;
			let cs = self.pop(osz)? as u16;
			let fl = self.pop(osz)?;
			self.load_real(CS, cs);
			// Match 386+ real-mode FLAGS mask (0x7FD5 for 16-bit, 0x0027_7FD5 for 32-bit);
			// leaving bit 15 set causes Win98 WIN.COM to misidentify the CPU as an 8086.
			let rmask = if osz == 2 { 0x7FD5u64 } else { 0x0027_7FD5u64 };
			let keep = !fmask | FLAG_VM | FLAG_VIP | FLAG_VIF;
			self.cpu.rflags = (self.cpu.rflags & keep) | (fl & rmask & !keep) | 2;
			self.next = ip & mask(osz as u32 * 8);
			return Ok(());
		}
		if self.v86() {
			let iopl = self.iopl();
			let vme = self.cpu.sys.cr4 & CR4_VME != 0;
			if iopl < 3 {
				if !vme || osz != 2 {
					return Err(self.gp(0));
				}
				let ip = self.pop(2)?;
				let cs = self.pop(2)? as u16;
				let fl = self.pop(2)?;
				if (fl & TF != 0) || ((self.cpu.rflags & FLAG_VIP != 0) && (fl & IF != 0)) {
					return Err(self.gp(0));
				}
				self.load_real(CS, cs);
				let keep = !0xFFFFu64 | FLAG_VM | IOPL_MASK | IF | FLAG_VIP | FLAG_VIF;
				let vif = if fl & IF != 0 { FLAG_VIF } else { 0 };
				self.cpu.rflags = (self.cpu.rflags & keep) | (fl & 0xFFFF & !keep) | vif | 2;
				self.next = ip & 0xFFFF;
				return Ok(());
			}
			let ip = self.pop(osz)?;
			let cs = self.pop(osz)? as u16;
			let fl = self.pop(osz)?;
			self.load_real(CS, cs);
			let keep = !fmask | FLAG_VM | IOPL_MASK | FLAG_VIP | FLAG_VIF;
			self.cpu.rflags = (self.cpu.rflags & keep) | (fl & fmask & !keep) | 2;
			self.next = ip & 0xFFFF;
			return Ok(());
		}
		if self.cpu.rflags & FLAG_NT != 0 && !self.cpu.sys.long_mode() {
			return Err(unimplemented());
		}
		let cpl = self.cpu.sys.cpl;
		let ip = self.pop(osz)?;
		let cs = self.pop(osz)? as u16;
		let fl = self.pop(osz)?;
		if osz == 4 && fl & FLAG_VM != 0 && cpl == 0 && !self.cpu.sys.long_mode() {
			let esp = self.pop(4)?;
			let ss = self.pop(4)? as u16;
			let es = self.pop(4)? as u16;
			let ds = self.pop(4)? as u16;
			let fs = self.pop(4)? as u16;
			let gs = self.pop(4)? as u16;
			self.cpu.rflags = (fl & 0x003F_7FD5) | 2;
			for (s, v) in [(CS, cs), (SS, ss), (ES, es), (DS, ds), (FS, fs), (GS, gs)] {
				self.load_real(s, v);
			}
			self.cpu.gpr[RSP] = esp & 0xFFFF_FFFF;
			self.cpu.sys.cpl = 3;
			self.cpu.update_mode();
			self.next = ip & 0xFFFF;
			return Ok(());
		}
		let d = self.check_return_cs(cs)?;
		if self.cpu.sys.long_mode() && d.attr & ATTR_L != 0 {
			if !canonical(ip) {
				return Err(self.gp(0));
			}
		} else if ip > d.limit as u64 {
			return Err(self.gp(0));
		}
		let rpl = (cs & 3) as u8;
		// In 64-bit mode IRET/IRETD/IRETQ always pops SS:RSP; in compatibility or legacy
		// protected mode it pops SS:RSP only on an outer-privilege return.
		let outer = rpl > cpl || self.is64();
		let (nsp, nss) = if outer {
			let a = self.pop(osz)?;
			let b = self.pop(osz)? as u16;
			(a, b)
		} else {
			(0, 0)
		};
		let mut m = CF | PF | AF | ZF | SF | TF | DF | OF | FLAG_NT;
		if osz != 2 {
			m |= FLAG_RF | FLAG_AC | FLAG_ID;
		}
		if cpl == 0 {
			m |= IOPL_MASK;
			if osz != 2 {
				m |= FLAG_VIF | FLAG_VIP;
			}
		}
		if cpl <= self.iopl() {
			m |= IF;
		}
		self.cpu.rflags = (self.cpu.rflags & !m) | (fl & m) | 2;
		self.cpu.sys.cpl = rpl;
		self.set_seg(CS, cs, d.base, d.limit, d.attr);
		if outer {
			if self.cpu.sys.long_mode() {
				if nss & !3 == 0 {
					// Null SS is valid only when returning to 64-bit mode (not compatibility mode).
					if d.attr & ATTR_L == 0 || (nss & 3) as u8 != rpl {
						return Err(self.gp(0));
					}
					self.set_seg(SS, nss, 0, 0, 0);
				} else {
					self.load_sreg(SS, nss)?;
				}
				self.cpu.gpr[RSP] = nsp;
			} else {
				self.load_sreg(SS, nss)?;
				let sb = self.stack_bits();
				self.gset(RSP, sb, nsp);
			}
			if rpl > cpl {
				self.invalidate_data_segs();
			}
		}
		self.next = ip;
		Ok(())
	}
}

fn has_error_code(v: u8) -> bool {
	matches!(v, 8 | 10 | 11 | 12 | 13 | 14 | 17 | 21)
}
