//! Hardware-accelerated `--engine=kvm` backend implementing [`crate::engine::Engine`].
//!
//! Reuses `vibe_dev::machine::Machine` for VDS1 snapshot load/save, disk/SVGA/PS2/PIC/PIT
//! emulation, and text/framebuffer rendering while executing guest x86 code directly on host
//! silicon through [`crate::kvm_backend::KvmSession`].

#![cfg_attr(not(all(target_os = "linux", target_arch = "x86_64")), allow(dead_code))]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use vibe_cpu::Bus;
use vibe_dev::machine::Machine;
use vibe_dev::ram::PCI_HOLE_START;

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
use crate::kvm_backend::{abi, KvmExit, KvmSession};

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const SYNC_MSRS: [u32; 8] = [
	abi::MSR_IA32_SYSENTER_CS,
	abi::MSR_IA32_SYSENTER_ESP,
	abi::MSR_IA32_SYSENTER_EIP,
	abi::MSR_STAR,
	abi::MSR_LSTAR,
	abi::MSR_CSTAR,
	abi::MSR_SFMASK,
	abi::MSR_KERNEL_GS_BASE,
];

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
fn fpu_to_kvm(f: &vibe_cpu::fpu::Fpu) -> abi::KvmFpu {
	let mut kf = abi::KvmFpu {
		fcw: f.cw,
		fsw: f.status(),
		ftwx: compact_ftag(f.tag),
		pad1: 0,
		last_opcode: f.fop,
		last_ip: f.fip,
		last_dp: f.fdp,
		mxcsr: f.mxcsr,
		pad2: 0,
		..abi::KvmFpu::default()
	};
	for i in 0..8 {
		kf.fpr[i][0..8].copy_from_slice(&f.st[i].m.to_le_bytes());
		kf.fpr[i][8..10].copy_from_slice(&f.st[i].se.to_le_bytes());
	}
	for i in 0..16 {
		kf.xmm[i] = f.xmm[i].to_le_bytes();
	}
	kf
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn kvm_to_fpu(kf: &abi::KvmFpu, f: &mut vibe_cpu::fpu::Fpu) {
	f.cw = kf.fcw;
	f.top = ((kf.fsw >> 11) & 7) as u8;
	f.sw = kf.fsw & !0x3800;
	f.tag = expand_ftag(kf.ftwx);
	f.fop = kf.last_opcode;
	f.fip = kf.last_ip;
	f.fdp = kf.last_dp;
	f.mxcsr = kf.mxcsr;
	for i in 0..8 {
		let mut m = [0u8; 8];
		let mut se = [0u8; 2];
		m.copy_from_slice(&kf.fpr[i][0..8]);
		se.copy_from_slice(&kf.fpr[i][8..10]);
		f.st[i].m = u64::from_le_bytes(m);
		f.st[i].se = u16::from_le_bytes(se);
	}
	for i in 0..16 {
		f.xmm[i] = u128::from_le_bytes(kf.xmm[i]);
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn compact_ftag(tag: u16) -> u8 {
	let mut ftwx = 0u8;
	for i in 0..8 {
		if ((tag >> (i * 2)) & 3) != 3 {
			ftwx |= 1 << i;
		}
	}
	ftwx
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn expand_ftag(ftwx: u8) -> u16 {
	let mut tag = 0u16;
	for i in 0..8 {
		if (ftwx & (1 << i)) == 0 {
			tag |= 3 << (i * 2);
		}
	}
	tag
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const HIGH_RAM_GUEST_BASE: u64 = 0x1_0000_0000;

/// Enables Invariant TSC (`CPUID 0x8000_0007` EDX bit 8) so Windows HAL uses native 0-exit
/// `RDTSC` instead of polling the ACPI PM timer port `0x608`.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn tune_cpuid(entries: &mut Vec<abi::KvmCpuidEntry2>) {
	const LEAF_APM: u32 = 0x8000_0007;
	const INVARIANT_TSC_BIT: u32 = 1 << 8;
	if let Some(entry) = entries.iter_mut().find(|e| e.function == LEAF_APM) {
		entry.edx |= INVARIANT_TSC_BIT;
	} else {
		entries.push(abi::KvmCpuidEntry2 {
			function: LEAF_APM,
			edx: INVARIANT_TSC_BIT,
			..Default::default()
		});
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub struct KvmEngine {
	pub m: Machine,
	kvm: KvmSession,
	io_exits: u64,
	mmio_exits: u64,
	hlt_exits: u64,
	interrupted_exits: u64,
	other_exits: u64,
	guest_cycles: u64,
	mapped_ram_ptr: usize,
	mapped_bytes: u64,
	mapped_high_bytes: u64,
	hugepage_ram: bool,
	mapped_vram: Option<(u64, u64, usize)>,
	host_cursor_active: bool,
	cpu_dirty: bool,
	timer_stop: Arc<AtomicBool>,
	timer_thread: Option<JoinHandle<()>>,
	last_irq_asserted: u16,
	disk_bases: Vec<(u8, bool, u32, Arc<std::sync::Mutex<vibe_dev::disk::DiskData>>)>,
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
struct SharedKvmDiskBase(Arc<std::sync::Mutex<vibe_dev::disk::DiskData>>);

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl vibe_dev::disk::SectorSource for SharedKvmDiskBase {
	fn size_bytes(&self) -> u64 {
		self.0.lock().unwrap_or_else(|e| e.into_inner()).source.size_bytes()
	}

	fn read_at(&mut self, offset: u64, out: &mut [u8]) {
		self.0.lock().unwrap_or_else(|e| e.into_inner()).source.read_at(offset, out);
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl Drop for KvmEngine {
	fn drop(&mut self) {
		self.timer_stop.store(true, Ordering::Release);
		if let Some(h) = self.timer_thread.take() {
			let _ = h.join();
		}
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl KvmEngine {
	pub fn new(mut m: Machine) -> Result<Self, String> {
		// Disarm host-only UD2 traps before KVM_RUN so 64-bit guests never take unhandled #UD BSODs.
		let _ = m.board.hle64.detach_all(&mut m.board.hw);
		m.board.display_resize.disarm_all(&mut m.board.hw);
		let mut kvm = KvmSession::new()?;
		if let Ok(mut cpuid) = kvm.get_supported_cpuid() {
			if !cpuid.is_empty() {
				tune_cpuid(&mut cpuid);
				let _ = kvm.set_cpuid2(&cpuid);
			}
		}
		let (mapped_ram_ptr, mapped_bytes, mapped_high_bytes, hugepage_ram) =
			Self::map_machine_ram(&mut kvm, &mut m, 0, 0)?;
		let mapped_vram = Self::map_svga_vram(&mut kvm, &mut m, None)?;
		// When in-kernel PIT2 delivers timer IRQs directly with 0 exits, relax the watchdog
		// thread to 125 Hz (8 ms) to avoid 875 forced EINTR VM-exits per second.
		let tick_interval = if kvm.has_pit2() {
			Duration::from_millis(8)
		} else {
			Duration::from_millis(1)
		};
		let timer_stop = Arc::new(AtomicBool::new(false));
		let timer_thread = {
			let stop = Arc::clone(&timer_stop);
			let imm = kvm.immediate_exit_handle();
			std::thread::Builder::new()
				.name("vibebox-kvm-tick".into())
				.spawn(move || {
					while !stop.load(Ordering::Acquire) {
						std::thread::sleep(tick_interval);
						if stop.load(Ordering::Acquire) {
							break;
						}
						imm.request();
					}
				})
				.ok()
		};
		let mut disk_bases: Vec<_> = m
			.board
			.hw
			.disks
			.iter()
			.map(|(&drv, d)| (drv, d.read_only, d.sector_size, Arc::clone(&d.data)))
			.collect();
		disk_bases.sort_by_key(|(drv, _, _, _)| *drv);
		let mut eng = Self {
			m,
			kvm,
			io_exits: 0,
			mmio_exits: 0,
			hlt_exits: 0,
			interrupted_exits: 0,
			other_exits: 0,
			guest_cycles: 0,
			mapped_ram_ptr,
			mapped_bytes,
			mapped_high_bytes,
			hugepage_ram,
			mapped_vram,
			host_cursor_active: false,
			cpu_dirty: false,
			timer_stop,
			timer_thread,
			last_irq_asserted: 0,
			disk_bases,
		};
		eng.sync_cpu_to_kvm()?;
		Ok(eng)
	}

	fn map_machine_ram(
		kvm: &mut KvmSession,
		m: &mut Machine,
		prev_low_len: u64,
		prev_high_len: u64,
	) -> Result<(usize, u64, u64, bool), String> {
		let total_len = m.board.hw.ram.len() as u64;
		let ram_len = total_len.min(PCI_HOLE_START) & !0xFFF;
		if ram_len == 0 {
			return Err("guest RAM is empty".into());
		}
		let high_len = total_len.saturating_sub(PCI_HOLE_START) & !0xFFF;
		if prev_low_len != 0 && prev_low_len != ram_len {
			let _ = kvm.unmap_user_memory(0, 0);
		}
		if prev_high_len != 0 && prev_high_len != high_len {
			let _ = kvm.unmap_user_memory(2, HIGH_RAM_GUEST_BASE);
		}
		let ptr = m.board.hw.ram.as_mut_ptr();
		let hugepage = crate::kvm_backend::advise_hugepage(ptr, total_len as usize);
		unsafe {
			kvm.map_user_memory(0, 0, ram_len, ptr as u64)?;
		}
		let mapped_high = if high_len > 0 {
			let high_ptr = unsafe { ptr.add(PCI_HOLE_START as usize) };
			match unsafe { kvm.map_user_memory(2, HIGH_RAM_GUEST_BASE, high_len, high_ptr as u64) } {
				Ok(()) => high_len,
				Err(_) => 0,
			}
		} else {
			0
		};
		Ok((ptr as usize, ram_len, mapped_high, hugepage))
	}

	fn map_svga_vram(
		kvm: &mut KvmSession,
		m: &mut Machine,
		prev: Option<(u64, u64, usize)>,
	) -> Result<Option<(u64, u64, usize)>, String> {
		let svga = &mut m.board.hw.svga;
		let lfb_base = svga.lfb_base as u64;
		let vram_len = (svga.vram.len() as u64) & !0xFFF;
		if lfb_base == 0 || vram_len == 0 || (lfb_base & 0xFFF) != 0 {
			if let Some((old_pa, _, _)) = prev {
				let _ = kvm.unmap_user_memory(1, old_pa);
			}
			return Ok(None);
		}
		let ptr = svga.vram.as_mut_ptr();
		let _ = crate::kvm_backend::advise_hugepage(ptr, vram_len as usize);
		let next = (lfb_base, vram_len, ptr as usize);
		if prev == Some(next) {
			return Ok(prev);
		}
		if let Some((old_pa, _, _)) = prev {
			let _ = kvm.unmap_user_memory(1, old_pa);
		}
		match unsafe { kvm.map_user_memory(1, lfb_base, vram_len, ptr as u64) } {
			Ok(()) => Ok(Some(next)),
			Err(e) => {
				eprintln!(
					"[kvm] map_svga_vram(lfb=0x{lfb_base:x}, len=0x{vram_len:x}, ptr=0x{:x}) failed: {e}",
					ptr as usize
				);
				Ok(None)
			}
		}
	}

	/// Ensures slot 0 (guest RAM) and slot 1 (SVGA VRAM) still match their stable backing buffers.
	fn ensure_memory_slots(&mut self) {
		let cur_ram_ptr = self.m.board.hw.ram.as_ptr() as usize;
		let total_len = self.m.board.hw.ram.len() as u64;
		let cur_ram_len = total_len.min(PCI_HOLE_START) & !0xFFF;
		let cur_high_len = total_len.saturating_sub(PCI_HOLE_START) & !0xFFF;
		if cur_ram_ptr != self.mapped_ram_ptr
			|| cur_ram_len != self.mapped_bytes
			|| cur_high_len != self.mapped_high_bytes
		{
			if let Ok((p, l, h, hp)) = Self::map_machine_ram(
				&mut self.kvm,
				&mut self.m,
				self.mapped_bytes,
				self.mapped_high_bytes,
			) {
				self.mapped_ram_ptr = p;
				self.mapped_bytes = l;
				self.mapped_high_bytes = h;
				self.hugepage_ram = hp;
			}
		}
		let cur_vram = {
			let s = &self.m.board.hw.svga;
			let base = s.lfb_base as u64;
			let len = (s.vram.len() as u64) & !0xFFF;
			if base != 0 && len != 0 && (base & 0xFFF) == 0 {
				Some((base, len, s.vram.as_ptr() as usize))
			} else {
				None
			}
		};
		if cur_vram != self.mapped_vram {
			if let Ok(mapped) = Self::map_svga_vram(&mut self.kvm, &mut self.m, self.mapped_vram) {
				self.mapped_vram = mapped;
			}
		}
	}

	fn service_and_inject_irqs(&mut self) {
		self.m.board.hw.service();
		if self.kvm.has_irqchip() {
			let pic_mask = self.m.board.hw.chip.pic[0].irr as u16
				| ((self.m.board.hw.chip.pic[1].irr as u16) << 8);
			if pic_mask != 0 {
				for irq in 0..16u32 {
					if (pic_mask & (1u16 << irq)) != 0 {
						// Pulse 0 -> 1 on every raised ISA IRQ and clear userspace IRR so
						// KVM's in-kernel irqchip (which owns IRR/ISR/EOI) never misses a
						// subsequent IDE IRQ 14 or PS/2 IRQ 1/12.
						let _ = self.kvm.irq_line(irq, 0);
						let _ = self.kvm.irq_line(irq, 1);
					}
				}
				self.m.board.hw.chip.pic[0].irr = 0;
				self.m.board.hw.chip.pic[1].irr = 0;
				self.last_irq_asserted = pic_mask;
			}
		} else if self.kvm.ready_for_interrupt_injection() && self.m.board.hw.chip.has_pending_irq() {
			if let Some(vec) = self.m.board.hw.chip.ack_irq() {
				let _ = self.kvm.interrupt(vec as u32);
			}
		}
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
		sregs.cr8 = c.sys.cr8;
		sregs.efer = c.sys.efer;
		if c.sys.apic_base != 0 {
			sregs.apic_base = c.sys.apic_base;
		}
		// Keep NE/ET sane and preserve real/protected/long mode from snapshot.
		self.kvm.set_sregs(&sregs)?;

		let base_msrs = [
			abi::KvmMsrEntry { index: abi::MSR_IA32_SYSENTER_CS, reserved: 0, data: c.sys.sysenter_cs },
			abi::KvmMsrEntry { index: abi::MSR_IA32_SYSENTER_ESP, reserved: 0, data: c.sys.sysenter_esp },
			abi::KvmMsrEntry { index: abi::MSR_IA32_SYSENTER_EIP, reserved: 0, data: c.sys.sysenter_eip },
			abi::KvmMsrEntry { index: abi::MSR_STAR, reserved: 0, data: c.sys.star },
			abi::KvmMsrEntry { index: abi::MSR_LSTAR, reserved: 0, data: c.sys.lstar },
			abi::KvmMsrEntry { index: abi::MSR_CSTAR, reserved: 0, data: c.sys.cstar },
			abi::KvmMsrEntry { index: abi::MSR_SFMASK, reserved: 0, data: c.sys.sfmask },
			abi::KvmMsrEntry { index: abi::MSR_KERNEL_GS_BASE, reserved: 0, data: c.sys.kernel_gs_base },
		];
		// Skip the 5 64-bit syscall/GS MSRs when long mode is inactive (e.g. 32-bit Windows XP).
		let msr_count = if (c.sys.efer & (1 << 8)) != 0 { base_msrs.len() } else { 3 };
		let _ = self.kvm.set_msrs(&base_msrs[..msr_count]);

		let kfpu = fpu_to_kvm(&c.fpu);
		let _ = self.kvm.set_fpu(&kfpu);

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

	/// Lightweight GPR/RIP/segment-selector sync for probes and breakpoints.
	/// Uses `KVM_CAP_SYNC_REGS` for zero-syscall reads when supported by the host kernel.
	fn sync_kvm_to_cpu_light(&mut self) -> Result<(), String> {
		let (regs, sregs) = if self.kvm.has_sync_regs() {
			(self.kvm.read_sync_regs(), self.kvm.read_sync_sregs())
		} else {
			(self.kvm.get_regs()?, self.kvm.get_sregs()?)
		};
		let c = &mut self.m.cpu;
		c.gpr[0] = regs.rax;
		c.gpr[1] = regs.rcx;
		c.gpr[2] = regs.rdx;
		c.gpr[3] = regs.rbx;
		c.gpr[4] = regs.rsp;
		c.gpr[5] = regs.rbp;
		c.gpr[6] = regs.rsi;
		c.gpr[7] = regs.rdi;
		c.rip = regs.rip;
		c.rflags = regs.rflags;
		for (i, ks) in [sregs.es, sregs.cs, sregs.ss, sregs.ds, sregs.fs, sregs.gs]
			.into_iter()
			.enumerate()
		{
			c.seg[i].selector = ks.selector;
		}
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
		c.sys.cr8 = sregs.cr8;
		c.sys.efer = sregs.efer;
		c.sys.apic_base = sregs.apic_base;

		let msr_count = if (c.sys.efer & (1 << 8)) != 0 { SYNC_MSRS.len() } else { 3 };
		if let Ok(msrs) = self.kvm.get_msrs(&SYNC_MSRS[..msr_count]) {
			for m in msrs {
				match m.index {
					abi::MSR_IA32_SYSENTER_CS => c.sys.sysenter_cs = m.data,
					abi::MSR_IA32_SYSENTER_ESP => c.sys.sysenter_esp = m.data,
					abi::MSR_IA32_SYSENTER_EIP => c.sys.sysenter_eip = m.data,
					abi::MSR_STAR => c.sys.star = m.data,
					abi::MSR_LSTAR => c.sys.lstar = m.data,
					abi::MSR_CSTAR => c.sys.cstar = m.data,
					abi::MSR_SFMASK => c.sys.sfmask = m.data,
					abi::MSR_KERNEL_GS_BASE => c.sys.kernel_gs_base = m.data,
					_ => {}
				}
			}
		}

		if let Ok(kfpu) = self.kvm.get_fpu() {
			kvm_to_fpu(&kfpu, &mut c.fpu);
		}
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
				// Fast-path dummy POST / I/O delay ports without touching device emulation.
				if port == 0x80 || port == 0xED {
					return false;
				}
				let unit = (size as usize).clamp(1, 4);
				let max_bytes = (64 * 1024 / unit) * unit;
				let total = unit.saturating_mul(count as usize).min(max_bytes);
				if let Some(buf) = self.kvm.run_io_data(data_offset, total) {
					for chunk in buf.chunks(unit) {
						let mut b = [0u8; 4];
						b[..unit].copy_from_slice(chunk);
						self.m.board.hw.io_write(port, unit as u8, u32::from_le_bytes(b));
					}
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
				self.service_and_inject_irqs();
				if !self.m.board.hw.chip.has_pending_irq() && self.last_irq_asserted == 0 {
					std::thread::sleep(Duration::from_micros(50));
				}
				false
			}
			KvmExit::Interrupted => {
				self.interrupted_exits += 1;
				self.service_and_inject_irqs();
				false
			}
			KvmExit::Shutdown | KvmExit::InternalError | KvmExit::Other(_) => {
				self.other_exits += 1;
				true
			}
		}
	}

	fn run_budget(&mut self, max_exits: u64, deadline: Option<Instant>) -> RunStats {
		struct VcpuTidGuard(crate::kvm_backend::KvmImmediateExit);
		impl Drop for VcpuTidGuard {
			fn drop(&mut self) {
				self.0.detach_thread();
			}
		}
		let _imm_guard = VcpuTidGuard(self.kvm.immediate_exit_handle());
		_imm_guard.0.attach_current_thread();
		self.ensure_memory_slots();
		let t0 = Instant::now();
		let mut exits = 0u64;
		let mut cycles = 0u64;
		let mut halted = false;
		let sync_mask = if self.kvm.has_sync_regs() {
			abi::KVM_SYNC_X86_REGS | abi::KVM_SYNC_X86_SREGS
		} else {
			0
		};
		while exits < max_exits {
			if (exits & 0x3F) == 0 {
				if let Some(dl) = deadline {
					if Instant::now() >= dl {
						break;
					}
				}
			}
			if sync_mask != 0 {
				self.kvm.set_sync_valid_regs(sync_mask);
			}
			let t_enter = unsafe { std::arch::x86_64::_rdtsc() };
			let run_res = self.kvm.run_once();
			let t_exit = unsafe { std::arch::x86_64::_rdtsc() };
			cycles = cycles.saturating_add(t_exit.wrapping_sub(t_enter));
			match run_res {
				Ok(exit) => {
					exits += 1;
					let check_clock = matches!(exit, KvmExit::Hlt | KvmExit::Interrupted);
					if self.handle_exit(exit) {
						halted = true;
						break;
					}
					if check_clock {
						if let Some(dl) = deadline {
							if Instant::now() >= dl {
								break;
							}
						}
					}
					if self.m.board.hw.has_pending_coexec_apps() {
						break;
					}
					let irq_pending = self.m.board.hw.chip.pic[0].irr != 0
						|| self.m.board.hw.chip.pic[1].irr != 0
						|| self.m.board.hw.chip.irq_out.raise != 0;
					if irq_pending || (exits & 0x3F == 0) {
						self.service_and_inject_irqs();
					}
				}
				Err(e) => {
					eprintln!("[kvm] KVM_RUN error: {e}");
					halted = true;
					break;
				}
			}
		}
		self.guest_cycles = self.guest_cycles.saturating_add(cycles);
		self.cpu_dirty = true;
		RunStats {
			instructions: cycles.max(exits),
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
		self.kvm.immediate_exit_handle().request();
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.m.mouse(dx, dy, buttons);
		self.kvm.immediate_exit_handle().request();
	}

	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		self.m.mouse_move_abs(x as f64, y as f64, buttons);
		self.kvm.immediate_exit_handle().request();
	}

	fn mouse_wheel(&mut self, notches: i32) {
		self.m.mouse_wheel(notches);
		self.kvm.immediate_exit_handle().request();
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		if self.mapped_vram.is_some() {
			// Bare-metal guest writes hit mapped VRAM directly without triggering MMIO exits.
			let svga = &mut self.m.board.hw.svga;
			svga.dirty = true;
			svga.dirty_y0 = 0;
			svga.dirty_y1 = svga.yres;
		}
		self.m.render(out)
	}

	fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		self.m.request_display_resize(width, height)
	}

	fn cursor_name(&self) -> Option<&'static str> {
		if !self.host_cursor_active {
			return None;
		}
		Some("default")
	}

	fn set_host_cursor_active(&mut self, active: bool) {
		self.host_cursor_active = active;
		self.m.set_host_dom_cursor_active(active, None);
	}

	fn take_coexec_apps(&mut self) -> Vec<String> {
		self.m.take_coexec_apps()
	}

	fn cpu_state(&mut self) -> CpuState {
		if self.cpu_dirty {
			let _ = self.sync_kvm_to_cpu_light();
		}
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
		if self.cpu_dirty {
			let _ = self.sync_kvm_to_cpu();
			self.cpu_dirty = false;
		}
		self.m.save().ok()
	}

	fn load(&mut self, vds: &[u8]) -> Result<(), String> {
		let mut cfg = vibe_dev::machine::MachineConfig::default();
		cfg.unrestricted_resources = self.m.unrestricted_resources;
		cfg.host_worker_threads = Some(self.m.host_worker_threads);
		for &(drive, read_only, sector_size, ref data) in &self.disk_bases {
			let mut disk = vibe_dev::disk::Disk::new(
				Box::new(SharedKvmDiskBase(Arc::clone(data))),
				drive,
				read_only,
			);
			disk.sector_size = sector_size;
			cfg.disks.push((drive, disk));
		}
		for (&drive, disk) in &self.m.board.hw.disks {
			if !self.disk_bases.iter().any(|(d, _, _, _)| *d == drive) {
				let mut fresh = vibe_dev::disk::Disk::new(
					Box::new(SharedKvmDiskBase(Arc::clone(&disk.data))),
					drive,
					disk.read_only,
				);
				fresh.sector_size = disk.sector_size;
				cfg.disks.push((drive, fresh));
			}
		}
		let mut m = Machine::restore(vds, cfg).map_err(|e| format!("vds load: {e:?}"))?;
		let _ = m.board.hle64.detach_all(&mut m.board.hw);
		m.board.display_resize.disarm_all(&mut m.board.hw);
		self.m = m;
		let (p, l, h, hp) = Self::map_machine_ram(
			&mut self.kvm,
			&mut self.m,
			self.mapped_bytes,
			self.mapped_high_bytes,
		)?;
		self.mapped_ram_ptr = p;
		self.mapped_bytes = l;
		self.mapped_high_bytes = h;
		self.hugepage_ram = hp;
		self.mapped_vram = Self::map_svga_vram(&mut self.kvm, &mut self.m, self.mapped_vram)?;
		self.guest_cycles = 0;
		self.last_irq_asserted = 0;
		self.cpu_dirty = false;
		self.sync_cpu_to_kvm()
	}

	fn extra_stats(&mut self) -> String {
		let vram_mb = self.mapped_vram.map(|(_, l, _)| l / (1024 * 1024)).unwrap_or(0);
		format!(
			"kvm_ram={}MiB high_ram={}MiB vram={}MiB irqchip={} pit2={} noexit=0x{:x} hugepage={} sync_regs={} tsc_khz={} guest_cycles={} io_exits={} mmio_exits={} hlt_exits={} intr_exits={} other_exits={}",
			self.mapped_bytes / (1024 * 1024),
			self.mapped_high_bytes / (1024 * 1024),
			vram_mb,
			u8::from(self.kvm.has_irqchip()),
			u8::from(self.kvm.has_pit2()),
			self.kvm.disabled_exits(),
			u8::from(self.hugepage_ram),
			u8::from(self.kvm.has_sync_regs()),
			self.kvm.tsc_khz(),
			self.guest_cycles,
			self.io_exits,
			self.mmio_exits,
			self.hlt_exits,
			self.interrupted_exits,
			self.other_exits,
		)
	}

	fn profile_probe(&mut self) -> EngineProfileProbe {
		if self.cpu_dirty {
			let _ = self.sync_kvm_to_cpu();
			self.cpu_dirty = false;
		}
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

#[cfg(all(test, target_os = "linux", target_arch = "x86_64"))]
mod tests {
	use super::*;

	#[test]
	fn tune_cpuid_enables_invariant_tsc() {
		let mut entries = Vec::new();
		tune_cpuid(&mut entries);
		assert_eq!(entries.len(), 1);
		assert_eq!(entries[0].function, 0x8000_0007);
		assert_ne!(entries[0].edx & (1 << 8), 0);

		let mut existing = vec![abi::KvmCpuidEntry2 {
			function: 0x8000_0007,
			edx: 0x1,
			..Default::default()
		}];
		tune_cpuid(&mut existing);
		assert_eq!(existing.len(), 1);
		assert_eq!(existing[0].edx, 0x101);
	}
}
