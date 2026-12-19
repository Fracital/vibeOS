//! Hardware-accelerated `--engine=kvm` backend implementing [`crate::engine::Engine`].
//!
//! Reuses `vibe_dev::machine::Machine` for VDS1 snapshot load/save, disk/SVGA/PS2/PIC/PIT
//! emulation, and text/framebuffer rendering while executing guest x86 code directly on host
//! silicon through [`crate::kvm_backend::KvmSession`].

#![cfg_attr(not(all(target_os = "linux", target_arch = "x86_64")), allow(dead_code))]

use std::time::Instant;

use vibe_cpu::Bus;
use vibe_dev::machine::Machine;
use vibe_dev::ram::PCI_HOLE_START;

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
use crate::kvm_backend::{abi, KvmExit, KvmSession};

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn seg_to_kvm(seg: vibe_cpu::Segment, attr: u16) -> abi::KvmSegment {
	abi::KvmSegment {
		base: seg.base,
		limit: seg.limit,
		selector: seg.selector,
		type_: (attr & 0x0F) as u8,
		s: ((attr >> 4) & 1) as u8,
		dpl: ((attr >> 5) & 3) as u8,
		present: ((attr >> 7) & 1) as u8,
		avl: ((attr >> 8) & 1) as u8,
		l: ((attr >> 9) & 1) as u8,
		db: ((attr >> 10) & 1) as u8,
		g: ((attr >> 11) & 1) as u8,
		unusable: if (attr & 0x80) == 0 { 1 } else { 0 },
		padding: 0,
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn kvm_to_seg(k: abi::KvmSegment) -> (vibe_cpu::Segment, u16) {
	let attr = (k.type_ as u16 & 0x0F)
		| ((k.s as u16 & 1) << 4)
		| ((k.dpl as u16 & 3) << 5)
		| ((k.present as u16 & 1) << 7)
		| ((k.avl as u16 & 1) << 8)
		| ((k.l as u16 & 1) << 9)
		| ((k.db as u16 & 1) << 10)
		| ((k.g as u16 & 1) << 11);
	let seg = vibe_cpu::Segment {
		selector: k.selector,
		base: k.base,
		limit: k.limit,
		big: k.db != 0,
	};
	(seg, attr)
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn sys_seg_to_kvm(s: vibe_cpu::system::SysSeg) -> abi::KvmSegment {
	abi::KvmSegment {
		base: s.base,
		limit: s.limit,
		selector: s.selector,
		type_: (s.attr & 0x0F) as u8,
		s: ((s.attr >> 4) & 1) as u8,
		dpl: ((s.attr >> 5) & 3) as u8,
		present: ((s.attr >> 7) & 1) as u8,
		avl: ((s.attr >> 8) & 1) as u8,
		l: ((s.attr >> 9) & 1) as u8,
		db: ((s.attr >> 10) & 1) as u8,
		g: ((s.attr >> 11) & 1) as u8,
		unusable: if (s.attr & 0x80) == 0 { 1 } else { 0 },
		padding: 0,
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn kvm_to_sys_seg(k: abi::KvmSegment) -> vibe_cpu::system::SysSeg {
	let attr = (k.type_ as u16 & 0x0F)
		| ((k.s as u16 & 1) << 4)
		| ((k.dpl as u16 & 3) << 5)
		| ((k.present as u16 & 1) << 7)
		| ((k.avl as u16 & 1) << 8)
		| ((k.l as u16 & 1) << 9)
		| ((k.db as u16 & 1) << 10)
		| ((k.g as u16 & 1) << 11);
	vibe_cpu::system::SysSeg {
		selector: k.selector,
		base: k.base,
		limit: k.limit,
		attr,
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub struct KvmEngine {
	pub m: Machine,
	kvm: KvmSession,
	io_exits: u64,
	mmio_exits: u64,
	hlt_exits: u64,
	other_exits: u64,
	mapped_bytes: u64,
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl KvmEngine {
	pub fn new(mut m: Machine) -> Result<Self, String> {
		let mut kvm = KvmSession::new()?;
		let mapped_bytes = Self::map_machine_ram(&mut kvm, &mut m)?;
		let mut eng = Self {
			m,
			kvm,
			io_exits: 0,
			mmio_exits: 0,
			hlt_exits: 0,
			other_exits: 0,
			mapped_bytes,
		};
		eng.sync_cpu_to_kvm()?;
		Ok(eng)
	}

	fn map_machine_ram(kvm: &mut KvmSession, m: &mut Machine) -> Result<u64, String> {
		let ram_len = (m.board.hw.ram.len() as u64).min(PCI_HOLE_START) & !0xFFF;
		if ram_len == 0 {
			return Err("guest RAM is empty".into());
		}
		let ptr = m.board.hw.ram.as_mut_ptr() as u64;
		unsafe {
			kvm.map_user_memory(0, 0, ram_len, ptr)?;
		}
		Ok(ram_len)
	}

	pub fn sync_cpu_to_kvm(&mut self) -> Result<(), String> {
		let c = &self.m.cpu;
		let mut sregs = self.kvm.get_sregs()?;
		sregs.es = seg_to_kvm(c.seg[0], c.sys.seg_attr[0]);
		sregs.cs = seg_to_kvm(c.seg[1], c.sys.seg_attr[1]);
		sregs.ss = seg_to_kvm(c.seg[2], c.sys.seg_attr[2]);
		sregs.ds = seg_to_kvm(c.seg[3], c.sys.seg_attr[3]);
		sregs.fs = seg_to_kvm(c.seg[4], c.sys.seg_attr[4]);
		sregs.gs = seg_to_kvm(c.seg[5], c.sys.seg_attr[5]);
		sregs.tr = sys_seg_to_kvm(c.sys.tr);
		sregs.ldt = sys_seg_to_kvm(c.sys.ldtr);
		sregs.gdt = abi::KvmDtable {
			base: c.sys.gdtr.base,
			limit: c.sys.gdtr.limit.min(u16::MAX as u32) as u16,
			padding: [0; 3],
		};
		sregs.idt = abi::KvmDtable {
			base: c.sys.idtr.base,
			limit: c.sys.idtr.limit.min(u16::MAX as u32) as u16,
			padding: [0; 3],
		};
		sregs.cr0 = c.sys.cr0;
		sregs.cr2 = c.sys.cr2;
		sregs.cr3 = c.sys.cr3;
		sregs.cr4 = c.sys.cr4;
		sregs.efer = c.sys.efer;
		// Keep NE/ET sane and preserve real/protected mode from snapshot.
		self.kvm.set_sregs(&sregs)?;

		let regs = abi::KvmRegs {
			rax: c.gpr[0],
			rcx: c.gpr[1],
			rdx: c.gpr[2],
			rbx: c.gpr[3],
			rsp: c.gpr[4],
			rbp: c.gpr[5],
			rsi: c.gpr[6],
			rdi: c.gpr[7],
			r8: c.gpr[8],
			r9: c.gpr[9],
			r10: c.gpr[10],
			r11: c.gpr[11],
			r12: c.gpr[12],
			r13: c.gpr[13],
			r14: c.gpr[14],
			r15: c.gpr[15],
			rip: c.rip,
			rflags: c.rflags | 0x2,
		};
		self.kvm.set_regs(&regs)?;
		Ok(())
	}

	pub fn sync_kvm_to_cpu(&mut self) -> Result<(), String> {
		let regs = self.kvm.get_regs()?;
		let sregs = self.kvm.get_sregs()?;
		let c = &mut self.m.cpu;
		c.gpr[0] = regs.rax;
		c.gpr[1] = regs.rcx;
		c.gpr[2] = regs.rdx;
		c.gpr[3] = regs.rbx;
		c.gpr[4] = regs.rsp;
		c.gpr[5] = regs.rbp;
		c.gpr[6] = regs.rsi;
		c.gpr[7] = regs.rdi;
		c.gpr[8] = regs.r8;
		c.gpr[9] = regs.r9;
		c.gpr[10] = regs.r10;
		c.gpr[11] = regs.r11;
		c.gpr[12] = regs.r12;
		c.gpr[13] = regs.r13;
		c.gpr[14] = regs.r14;
		c.gpr[15] = regs.r15;
		c.rip = regs.rip;
		c.rflags = regs.rflags;

		for (i, ks) in [sregs.es, sregs.cs, sregs.ss, sregs.ds, sregs.fs, sregs.gs]
			.into_iter()
			.enumerate()
		{
			let (seg, attr) = kvm_to_seg(ks);
			c.seg[i] = seg;
			c.sys.seg_attr[i] = attr;
		}
		c.sys.tr = kvm_to_sys_seg(sregs.tr);
		c.sys.ldtr = kvm_to_sys_seg(sregs.ldt);
		c.sys.gdtr.base = sregs.gdt.base;
		c.sys.gdtr.limit = sregs.gdt.limit as u32;
		c.sys.idtr.base = sregs.idt.base;
		c.sys.idtr.limit = sregs.idt.limit as u32;
		c.sys.cr0 = sregs.cr0;
		c.sys.cr2 = sregs.cr2;
		c.sys.cr3 = sregs.cr3;
		c.sys.cr4 = sregs.cr4;
		c.sys.efer = sregs.efer;
		Ok(())
	}

	fn handle_exit(&mut self, exit: KvmExit) -> bool {
		match exit {
			KvmExit::IoIn { port, size, count, data_offset } => {
				self.io_exits += 1;
				let unit = (size as usize).clamp(1, 4);
				let total = unit.saturating_mul(count as usize);
				if let Some(buf) = self.kvm.run_io_data_mut(data_offset, total) {
					for chunk in buf.chunks_mut(unit) {
						let v = self.m.board.hw.io_read(port, unit as u8);
						let bytes = v.to_le_bytes();
						chunk.copy_from_slice(&bytes[..unit]);
					}
				}
				false
			}
			KvmExit::IoOut { port, size, count, data_offset } => {
				self.io_exits += 1;
				let unit = (size as usize).clamp(1, 4);
				let total = unit.saturating_mul(count as usize);
				// Copy out to avoid overlapping &mut borrows on self.
				let mut tmp = vec![0u8; total];
				if let Some(buf) = self.kvm.run_io_data_mut(data_offset, total) {
					tmp.copy_from_slice(buf);
				}
				for chunk in tmp.chunks(unit) {
					let mut b = [0u8; 4];
					b[..unit].copy_from_slice(chunk);
					self.m.board.hw.io_write(port, unit as u8, u32::from_le_bytes(b));
				}
				false
			}
			KvmExit::MmioRead { phys_addr, len } => {
				self.mmio_exits += 1;
				let n = (len as usize).min(8);
				let mut buf = [0u8; 8];
				let _ = self.m.board.hw.read(phys_addr, &mut buf[..n]);
				self.kvm.complete_mmio_read(&buf[..n]);
				false
			}
			KvmExit::MmioWrite { phys_addr, len, data } => {
				self.mmio_exits += 1;
				let n = (len as usize).min(8);
				let _ = self.m.board.hw.write(phys_addr, &data[..n]);
				false
			}
			KvmExit::Hlt => {
				self.hlt_exits += 1;
				true
			}
			KvmExit::Shutdown | KvmExit::InternalError | KvmExit::Other(_) => {
				self.other_exits += 1;
				true
			}
		}
	}

	fn run_budget(&mut self, max_exits: u64, deadline: Option<Instant>) -> RunStats {
		let t0 = Instant::now();
		let mut exits = 0u64;
		let mut halted = false;
		while exits < max_exits {
			if let Some(dl) = deadline {
				if Instant::now() >= dl {
					break;
				}
			}
			match self.kvm.run_once() {
				Ok(exit) => {
					exits += 1;
					if self.handle_exit(exit) {
						halted = true;
						break;
					}
					if exits & 0xFF == 0 {
						self.m.board.hw.service();
					}
				}
				Err(e) => {
					eprintln!("[kvm] KVM_RUN error: {e}");
					halted = true;
					break;
				}
			}
		}
		let _ = self.sync_kvm_to_cpu();
		RunStats {
			instructions: exits,
			elapsed: t0.elapsed(),
			halted,
		}
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl Engine for KvmEngine {
	fn name(&self) -> &'static str {
		"kvm"
	}

	fn run(&mut self, n: u64) -> RunStats {
		let budget = (n / 1000).clamp(1, 50_000);
		self.run_budget(budget, None)
	}

	fn run_until(&mut self, deadline: Instant) -> RunStats {
		self.run_budget(u64::MAX, Some(deadline))
	}

	fn key(&mut self, scancode: u8) {
		self.m.key(scancode);
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.m.mouse(dx, dy, buttons);
	}

	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		self.m.mouse_move_abs(x as f64, y as f64, buttons);
	}

	fn mouse_wheel(&mut self, notches: i32) {
		self.m.mouse_wheel(notches);
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		self.m.render(out)
	}

	fn cpu_state(&mut self) -> CpuState {
		let _ = self.sync_kvm_to_cpu();
		let c = &self.m.cpu;
		CpuState {
			ip: c.rip,
			regs: [
				c.gpr[0], c.gpr[1], c.gpr[2], c.gpr[3], c.gpr[4], c.gpr[5], c.gpr[6], c.gpr[7],
			],
			sregs: [
				c.seg[0].selector,
				c.seg[1].selector,
				c.seg[2].selector,
				c.seg[3].selector,
				c.seg[4].selector,
				c.seg[5].selector,
			],
		}
	}

	fn text_screen(&mut self) -> String {
		self.m.text_screen()
	}

	fn save(&mut self) -> Option<Vec<u8>> {
		let _ = self.sync_kvm_to_cpu();
		self.m.save().ok()
	}

	fn load(&mut self, vds: &[u8]) -> Result<(), String> {
		let cfg = vibe_dev::machine::MachineConfig::default();
		let m = Machine::restore(vds, cfg).map_err(|e| format!("vds load: {e:?}"))?;
		self.m = m;
		self.mapped_bytes = Self::map_machine_ram(&mut self.kvm, &mut self.m)?;
		self.sync_cpu_to_kvm()
	}

	fn extra_stats(&mut self) -> String {
		format!(
			"kvm_ram={}MiB io_exits={} mmio_exits={} hlt_exits={} other_exits={}",
			self.mapped_bytes / (1024 * 1024),
			self.io_exits,
			self.mmio_exits,
			self.hlt_exits,
			self.other_exits,
		)
	}

	fn profile_probe(&mut self) -> EngineProfileProbe {
		let _ = self.sync_kvm_to_cpu();
		let c = &self.m.cpu;
		EngineProfileProbe {
			rip: c.rip,
			cr3: c.sys.cr3,
			cpl: c.sys.cpl,
			is_protected: (c.sys.cr0 & 1) != 0,
			is_64bit: (c.sys.efer & (1 << 10)) != 0,
			guest_ram_mb: self.mapped_bytes as f64 / (1024.0 * 1024.0),
			svga_enabled: self.m.board.hw.svga.is_enabled(),
			jit_enabled: false,
			..Default::default()
		}
	}
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub struct KvmEngine;

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
impl KvmEngine {
	pub fn new(_m: Machine) -> Result<Self, String> {
		Err("--engine=kvm requires linux x86_64".into())
	}
}
