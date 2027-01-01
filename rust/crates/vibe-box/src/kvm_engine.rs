//! Hardware-accelerated `--engine=kvm` backend implementing [`crate::engine::Engine`].
//!
//! Reuses `vibe_dev::machine::Machine` for VDS1 snapshot load/save, disk/SVGA/PS2/PIC/PIT
//! emulation, and text/framebuffer rendering while executing guest x86 code directly on host
//! silicon through [`crate::kvm_backend::KvmSession`].

#![cfg_attr(not(all(target_os = "linux", target_arch = "x86_64")), allow(dead_code))]

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use vibe_cpu::Bus;
use vibe_dev::guest_mouse_sync::{GuestKernelMouseKind, GuestKernelMouseSync, SyncAction};
use vibe_dev::guest_windows::{self, Root};
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
use vibe_dev::hyperv;
use vibe_dev::machine::Machine;
use vibe_dev::modern_mouse_sync::{ModernMouseSync, ModernSyncAction};
use vibe_dev::mouse::{ModernCursorShape, MouseTransport};
use vibe_dev::ram::PCI_HOLE_START;

use crate::engine::{CpuState, Engine, EngineProfileProbe, RunStats};
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
use crate::kvm_backend::{abi, KvmExit, KvmSession};

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn mouse_trace_enabled() -> bool {
	static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
	*ENABLED.get_or_init(|| std::env::var_os("VIBE_KVM_MOUSE_TRACE").is_some())
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn irq_trace_enabled() -> bool {
	static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
	*ENABLED.get_or_init(|| {
		std::env::var("VIBE_IRQ_TRACE").map(|v| v == "1").unwrap_or(false)
	})
}

/// Unused 8-bit I/O port used by KVM to trap BIOS ROM `FE 38 <id>` HRT callbacks
/// in real-mode guests (Windows 3.1, Windows 3.0, MS-DOS) without triggering `#UD`.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const KVM_HLE_CB_PORT: u16 = 0xF9;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const BIOS_ROM_START: usize = 0x000F_0000;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const BIOS_ROM_END: usize = 0x0010_0000;

/// Returns true if `(off, id)` matches a vibe-dev BIOS ROM HRT callback slot at `F000:off`:
/// either the regular callback table at `F000:(0x1000 + id * 8)` or one of the dedicated
/// interrupt ROM stubs (`INT 08h/09h/10h/13h/74h`).
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn is_known_bios_cb_trap(off: usize, id: u8) -> bool {
	if (0x1000..0x1800).contains(&off) && (off & 7) == 0 && (id as usize) * 8 == off - 0x1000 {
		return true;
	}
	matches!(
		(off, id),
		(0xE987, 0x09) | (0xEC6D, 0x13) | (0xEF5B, 0x34) | (0xF065, 0x10) | (0xFEA5, 0x08)
	)
}

/// Rewrites `FE 38 <id>` HRT callback opcodes in physical BIOS ROM `0xF0000..0xFFFFF` to
/// `90 E6 F9` (`nop; out 0xF9, al`) for both non-paged guests (`CR0.PG == 0`) and paged guests
/// (`CR0.PG == 1`, e.g. Win95/Win98 V86 BIOS stubs and WinCE). Only vibe-dev's known BIOS ROM
/// callback slots are rewritten. On real x86 silicon under KVM, `FE 38` raises `#UD` (`INT 06h`),
/// which points to `F000:11F8` (`FE 38 3F CF`), wedging the guest in an infinite `#UD` loop.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn patch_bios_hle_traps(ram: &mut [u8], enable: bool) -> HashMap<u64, u8> {
	let mut traps = HashMap::new();
	if !enable || ram.len() < BIOS_ROM_START + 3 {
		return traps;
	}
	let end = BIOS_ROM_END.min(ram.len()).saturating_sub(2);
	let mut addr = BIOS_ROM_START;
	while addr < end {
		if ram[addr] == 0xFE && ram[addr + 1] == 0x38 {
			let off = addr - BIOS_ROM_START;
			let id = ram[addr + 2];
			if is_known_bios_cb_trap(off, id) {
				ram[addr] = 0x90; // nop
				ram[addr + 1] = 0xE6; // out imm8, al
				ram[addr + 2] = KVM_HLE_CB_PORT as u8;
				traps.insert(addr as u64, id);
				addr += 3;
				continue;
			}
		}
		addr += 1;
	}
	traps
}

/// Restores original `FE 38 <id>` HRT callback opcodes at every address patched by
/// `patch_bios_hle_traps`. Called around VDS1 `save()` so serialized snapshots stay
/// compatible with Rust+JIT, legacy TS, and browser WASM engines.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn restore_bios_hle_traps(ram: &mut [u8], traps: &HashMap<u64, u8>) {
	for (&addr, &id) in traps {
		let a = addr as usize;
		if a + 3 <= ram.len() {
			ram[a] = 0xFE;
			ram[a + 1] = 0x38;
			ram[a + 2] = id;
		}
	}
}

/// In legacy 8259 PIC mode (LAPIC software-disabled and PIC unmasked), Linux KVM's
/// `kvm_apic_accept_pic_intr` drops all 8259 PIC interrupts if `LVT0` is masked (`0x10000`).
/// Restore Virtual Wire ExtINT (`0x0700`) so PIC guests (`win95`, `win98`, `winme`, `winnt4`)
/// receive PIT/keyboard/mouse/IDE interrupts cleanly without affecting APIC-mode guests.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn effective_kvm_lvt_lint0(lvt_lint0: u32, svr: u32, pic0_imr: u8, pic1_imr: u8) -> u32 {
	let lapic_sw_enabled = (svr & 0x100) != 0;
	let pic_active = pic0_imr != 0xFF || pic1_imr != 0xFF;
	if !lapic_sw_enabled && pic_active && (lvt_lint0 & 0x1_0000) != 0 {
		0x0000_0700
	} else {
		lvt_lint0
	}
}

/// Copies vibe-dev's modeled PIT channel fields into a Linux `struct kvm_pit_channel_state`
/// buffer returned by `KVM_GET_PIT2`, writing live `count` (falling back to `reload` when
/// `count <= 0`) and preserving `count_latched`, `status_latched`, `status`, `read_state`,
/// `write_state`, `write_latch`, `bcd`, `gate`, and `count_load_time`.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn apply_pit_channel_to_kvm(dst: &mut [u8; 24], ch: &vibe_dev::memory::PitChannel) {
	// In 8254/KVM ABI, reload/count 0 represents full-scale 65536 (0x10000).
	let count = if ch.count > 0 {
		(ch.count as u64).min(0x10000) as u32
	} else if ch.reload == 0 {
		0x10000
	} else {
		ch.reload.min(0x10000)
	};
	dst[0..4].copy_from_slice(&count.to_le_bytes());
	if let Some(latched) = ch.latched {
		dst[4..6].copy_from_slice(&latched.to_le_bytes());
		dst[6] = match ch.access & 3 {
			1 => 1,
			2 => 2,
			_ if ch.read_high => 2,
			_ => 3,
		};
	}
	if matches!(ch.access, 1..=3) {
		dst[12] = ch.access;
	}
	dst[13] = match ch.mode & 7 {
		6 => 2,
		7 => 3,
		m => m,
	};
}

/// Identifies Windows CE guests (CE 2.11 through Compact 2013) by their unique PIC vector bases
/// (`0x40`/`0x48`), verified across all 7 CE snapshots with zero overlap with DOS/Win16/9x/NT.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn is_wince_guest(m: &Machine) -> bool {
	m.board.hw.chip.pic[0].vector_base == 0x40 && m.board.hw.chip.pic[1].vector_base == 0x48
}

/// Hyper-V enlightenments only apply to protected-mode non-WinCE guests; real-mode DOS/Win16
/// and Windows CE predate or ignore Hyper-V CPUID leaves and synthetic MSRs.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn should_enable_hyperv(m: &Machine) -> bool {
	(m.cpu.sys.cr0 & 1) != 0 && !is_wince_guest(m)
}

/// Returns true if armed 32-bit display-resize entry addresses fall inside Windows 2000's
/// `USER32.dll` image base (`0x77E1_0000..0x77E6_0000`), where dynamic resize BSODs at `0x80066B8E`.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn is_win2k_resize_target(entry_vas: &[u64], is_64bit: bool) -> bool {
	!is_64bit && entry_vas.iter().any(|&va| (0x77E1_0000..0x77E6_0000).contains(&va))
}

/// Sanitizes segment registers for hardware VM-entry requirements:
/// - In real mode (`CR0.PE == 0`), synthesizes a valid busy 32-bit TSS (`type=11`, `limit>=0x67`,
///   `present=1`, `s=0`, `unusable=0`) when `tr` is unusable/absent/invalid, and normalizes
///   conforming code segments (`cs.type_ == 0x0F` -> `0x0B`, `0x0E` -> `0x0A`, e.g. Win3.0).
/// - In Virtual-8086 mode (`CR0.PE == 1 && EFLAGS.VM == 1`), normalizes all six segment
///   descriptors to Intel VT-x requirements (`type=3`, `dpl=3`, `present=1`, `s=1`, `db=0`,
///   `g=0`, `limit=0xFFFF`, `unusable=0`).
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn sanitize_kvm_sregs(sregs: &mut abi::KvmSregs, rflags: u64) {
	if (sregs.cr0 & 1) == 0 {
		if sregs.tr.unusable != 0 || sregs.tr.present == 0 || !matches!(sregs.tr.type_, 3 | 11) {
			sregs.tr.type_ = 11;
			sregs.tr.s = 0;
			sregs.tr.dpl = 0;
			sregs.tr.present = 1;
			sregs.tr.db = 0;
			sregs.tr.g = 0;
			sregs.tr.l = 0;
			sregs.tr.avl = 0;
			sregs.tr.unusable = 0;
			sregs.tr.padding = 0;
			if sregs.tr.limit < 0x67 {
				sregs.tr.limit = 0x67;
			}
		}
		if matches!(sregs.cs.type_, 0x0E | 0x0F) {
			sregs.cs.type_ &= !0x04;
			sregs.cs.present = 1;
			sregs.cs.unusable = 0;
		}
	} else if (rflags & 0x2_0000) != 0 {
		for seg in [
			&mut sregs.es,
			&mut sregs.cs,
			&mut sregs.ss,
			&mut sregs.ds,
			&mut sregs.fs,
			&mut sregs.gs,
		] {
			seg.limit = 0xFFFF;
			seg.type_ = 3;
			seg.s = 1;
			seg.dpl = 3;
			seg.present = 1;
			seg.db = 0;
			seg.g = 0;
			seg.l = 0;
			seg.avl = 0;
			seg.unusable = 0;
			seg.padding = 0;
		}
	}
}

/// Converts a KVM 4 KiB-page dirty bitmap into merged, disjoint display row spans `(y0, y1)` so
/// sparse top-and-bottom writes do not collapse into a single full-frame band.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn collect_dirty_vram_row_spans(
	bitmap: &[u8],
	yres: u32,
	stride: usize,
	base_off: usize,
) -> Vec<(u32, u32)> {
	let mut spans: Vec<(u32, u32)> = Vec::new();
	let max_y = yres as usize;
	let stride = stride.max(1);
	let mut run_start: Option<usize> = None;
	let mut run_end = 0usize;

	let mut push_run = |p0: usize, p1_excl: usize| {
		let d_start = (p0 * 4096).saturating_sub(base_off);
		let d_end = (p1_excl * 4096).saturating_sub(base_off);
		let y0 = (d_start / stride).min(max_y) as u32;
		let y1 = ((d_end + stride - 1) / stride).min(max_y) as u32;
		if y1 > y0 {
			if let Some(last) = spans.last_mut() {
				if y0 <= last.1 {
					last.1 = last.1.max(y1);
					return;
				}
			}
			spans.push((y0, y1));
		}
	};

	for (byte_idx, &orig_byte) in bitmap.iter().enumerate() {
		let mut b = orig_byte;
		while b != 0 {
			let bit = b.trailing_zeros() as usize;
			let page = byte_idx * 8 + bit;
			match run_start {
				Some(_p0) if page == run_end => {
					run_end += 1;
				}
				Some(p0) => {
					push_run(p0, run_end);
					run_start = Some(page);
					run_end = page + 1;
				}
				None => {
					run_start = Some(page);
					run_end = page + 1;
				}
			}
			b &= b - 1;
		}
	}
	if let Some(p0) = run_start {
		push_run(p0, run_end);
	}
	spans
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn format_resize_exit_delta(
	before_ports: &HashMap<u16, u64>,
	after_ports: &HashMap<u16, u64>,
	d_mmio: u64,
	d_hlt: u64,
	d_intr: u64,
) -> String {
	let mut deltas: Vec<(u16, u64)> = after_ports
		.iter()
		.filter_map(|(&port, &after)| {
			let before = before_ports.get(&port).copied().unwrap_or(0);
			let diff = after.saturating_sub(before);
			(diff > 0).then_some((port, diff))
		})
		.collect();
	deltas.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
	deltas.truncate(8);
	let ports = deltas
		.iter()
		.map(|(p, c)| format!("0x{p:x}:{c}"))
		.collect::<Vec<_>>()
		.join(",");
	format!("mmio={d_mmio} hlt={d_hlt} intr={d_intr} ports=[{ports}]")
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const MSR_IA32_TSC: u32 = 0x10;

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

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[derive(Clone, Copy, Debug, Default)]
struct KvmHypervCaps {
	enabled: bool,
	time: bool,
	vapic: bool,
	vp_index: bool,
}

/// Enables Invariant TSC (`CPUID 0x8000_0007` EDX bit 8) so Windows HAL uses native 0-exit
/// `RDTSC` instead of polling the ACPI PM timer port `0x608`, and optionally injects Hyper-V
/// TLFS CPUID leaves (`0x4000_0000..=0x4000_0005`) gated by the host KVM capabilities.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn tune_cpuid(
	entries: &mut Vec<abi::KvmCpuidEntry2>,
	hv: Option<(&hyperv::HyperV, KvmHypervCaps)>,
) {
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

	let Some((hyperv_dev, caps)) = hv else { return };
	if !caps.enabled {
		return;
	}

	const HV_PRIV_TIME_REF_COUNT: u32 = 1 << 1;
	const HV_PRIV_APIC_ACCESS: u32 = 1 << 4;
	const HV_PRIV_VP_INDEX: u32 = 1 << 6;
	const HV_PRIV_REFERENCE_TSC: u32 = 1 << 9;

	for leaf in hyperv::HV_CPUID_VENDOR_AND_MAX_FUNCTIONS..=hyperv::HV_CPUID_IMPLEMENT_LIMITS {
		let Some(mut regs) = hyperv_dev.cpuid(leaf) else { continue };
		if leaf == hyperv::HV_CPUID_FEATURES {
			if !caps.time {
				regs[0] &= !(HV_PRIV_TIME_REF_COUNT | HV_PRIV_REFERENCE_TSC);
			}
			if !caps.vapic {
				regs[0] &= !HV_PRIV_APIC_ACCESS;
			}
			if !caps.vp_index {
				regs[0] &= !HV_PRIV_VP_INDEX;
			}
		} else if leaf == hyperv::HV_CPUID_ENLIGHTMENT_INFO && !caps.vapic {
			regs[0] &= !hyperv::HV_REC_APIC_ACCESS_MSRS;
		}
		if let Some(entry) = entries.iter_mut().find(|e| e.function == leaf && e.index == 0) {
			entry.eax = regs[0];
			entry.ebx = regs[1];
			entry.ecx = regs[2];
			entry.edx = regs[3];
		} else {
			entries.push(abi::KvmCpuidEntry2 {
				function: leaf,
				index: 0,
				flags: 0,
				eax: regs[0],
				ebx: regs[1],
				ecx: regs[2],
				edx: regs[3],
				padding: [0; 3],
			});
		}
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
struct GuestPerfCounters {
	cycles_fd: i32,
	insns_fd: i32,
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl GuestPerfCounters {
	fn open_one(config: u64) -> i32 {
		let attr = abi::PerfEventAttr {
			type_: abi::PERF_TYPE_HARDWARE,
			size: std::mem::size_of::<abi::PerfEventAttr>() as u32,
			config,
			flags: abi::PERF_ATTR_FLAG_DISABLED
				| abi::PERF_ATTR_FLAG_EXCLUDE_HV
				| abi::PERF_ATTR_FLAG_EXCLUDE_HOST,
			..Default::default()
		};
		let fd = unsafe {
			abi::syscall(
				abi::SYS_PERF_EVENT_OPEN,
				&attr as *const abi::PerfEventAttr,
				0i32,  // calling thread
				-1i32, // any CPU
				-1i32, // standalone
				abi::PERF_FLAG_FD_CLOEXEC,
			)
		};
		if fd < 0 { -1 } else { fd as i32 }
	}

	fn try_open() -> Self {
		let cycles_fd = Self::open_one(abi::PERF_COUNT_HW_CPU_CYCLES);
		let insns_fd = Self::open_one(abi::PERF_COUNT_HW_INSTRUCTIONS);
		Self { cycles_fd, insns_fd }
	}

	#[inline]
	fn has_hw_cycles(&self) -> bool {
		self.cycles_fd >= 0
	}

	#[inline]
	fn has_hw_insns(&self) -> bool {
		self.insns_fd >= 0
	}

	#[inline]
	fn begin(&self) {
		for fd in [self.cycles_fd, self.insns_fd] {
			if fd >= 0 {
				unsafe {
					let _ = abi::ioctl(fd, abi::PERF_EVENT_IOC_RESET, 0u64);
					let _ = abi::ioctl(fd, abi::PERF_EVENT_IOC_ENABLE, 0u64);
				}
			}
		}
	}

	#[inline]
	fn end(&self) -> (Option<u64>, Option<u64>) {
		let read_fd = |fd: i32| -> Option<u64> {
			if fd < 0 {
				return None;
			}
			unsafe {
				let _ = abi::ioctl(fd, abi::PERF_EVENT_IOC_DISABLE, 0u64);
			}
			let mut val = 0u64;
			let n = unsafe {
				abi::read(fd, (&mut val as *mut u64).cast::<std::ffi::c_void>(), 8)
			};
			if n == 8 { Some(val) } else { None }
		};
		(read_fd(self.cycles_fd), read_fd(self.insns_fd))
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl Drop for GuestPerfCounters {
	fn drop(&mut self) {
		for fd in [self.cycles_fd, self.insns_fd] {
			if fd >= 0 {
				unsafe {
					let _ = abi::close(fd);
				}
			}
		}
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const IO_LOW_PORTS: usize = 0x800;

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub struct KvmEngine {
	pub m: Machine,
	kvm: KvmSession,
	perf: GuestPerfCounters,
	io_exits: u64,
	io_low_counts: Box<[u64; IO_LOW_PORTS]>,
	io_port_counts: HashMap<u16, u64>,
	cached_cmos_index: Option<u8>,
	mmio_page_counts: HashMap<u64, u64>,
	mmio_exits: u64,
	hlt_exits: u64,
	interrupted_exits: u64,
	other_exits: u64,
	guest_cycles: u64,
	guest_insns: u64,
	mapped_ram_ptr: usize,
	mapped_bytes: u64,
	mapped_high_bytes: u64,
	hugepage_ram: bool,
	mapped_vram: Option<(u64, u64, usize)>,
	vram_dirty_log: bool,
	vram_dirty_log_errors: u8,
	vram_dirty_bitmap: Vec<u8>,
	vram_force_full: bool,
	host_cursor_active: bool,
	legacy_root_scan_enabled: bool,
	guest_mouse_sync: GuestKernelMouseSync,
	modern_mouse_sync: ModernMouseSync,
	windows_root: Option<Root>,
	last_root_scan: Option<Instant>,
	legacy_root_scan_misses: u32,
	last_cursor_poll: Option<Instant>,
	last_cursor_shape: Option<ModernCursorShape>,
	last_mouse: Option<(i32, i32)>,
	needs_cursor_erase_nudge: bool,
	last_buttons: u8,
	cpu_dirty: bool,
	timer_stop: Arc<AtomicBool>,
	timer_gate: Arc<(Mutex<bool>, Condvar)>,
	timer_thread: Option<JoinHandle<()>>,
	resize_fast_tick: Arc<AtomicBool>,
	drag_fast_tick: Arc<AtomicBool>,
	last_irq_asserted: u16,
	deferred_irq_mask: u16,
	kvm_usb_irq_asserted: bool,
	usb_enum_deadline: Option<Instant>,
	last_usb_frame: Instant,
	last_rtc_tick: Instant,
	rtc_pie_accum_ns: u64,
	rtc_uie_accum_ns: u64,
	last_8042_tick: Instant,
	host_clock_start: Instant,
	host_clock_base_ns: u64,
	io_trace_enabled: bool,
	io_trace_logged: u32,
	io_trace_dumped_64: bool,
	bios_cb_traps: HashMap<u64, u8>,
	fatal_exit: Option<String>,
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
		{
			let (lock, cv) = &*self.timer_gate;
			let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
			*active = false;
			cv.notify_all();
		}
		if let Some(h) = self.timer_thread.take() {
			let _ = h.join();
		}
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
impl KvmEngine {
	pub fn new(mut m: Machine) -> Result<Self, String> {
		// Disarm host-only UD2 / FE 38 xx traps before KVM_RUN so guests never take unhandled #UD BSODs.
		let _ = m.board.hle64.detach_all(&mut m.board.hw);
		m.board.display_resize.disarm_all(&mut m.board.hw);
		m.board.rust_replace.disable_and_disarm(&mut m.board.hw);
		m.board.win32k.set_enabled(&mut m.board.hw, false);
		let bios_cb_traps = patch_bios_hle_traps(&mut m.board.hw.ram, true);
		// KVM advances acpi_pm.clock_ns from real monotonic host elapsed time;
		// disable the 280 ns software-interpreter read tick so KeStallExecutionProcessor
		// does not spin 10x longer in IN 0x608 exit loops.
		m.board.hw.acpi_pm.read_tick_ns = None;
		let mut kvm = KvmSession::new()?;
		let use_hyperv = should_enable_hyperv(&m);
		if use_hyperv && kvm.tsc_khz() > 0 {
			m.board.hw.hyperv.tsc_freq_hz = (kvm.tsc_khz() as u64).saturating_mul(1000);
		}
		let hv_caps = KvmHypervCaps {
			enabled: use_hyperv && kvm.has_hyperv(),
			time: use_hyperv && kvm.has_hyperv_time(),
			vapic: use_hyperv && kvm.has_hyperv_vapic(),
			vp_index: use_hyperv && kvm.has_hyperv_vp_index(),
		};
		if let Ok(mut cpuid) = kvm.get_supported_cpuid() {
			if !cpuid.is_empty() {
				tune_cpuid(
					&mut cpuid,
					if use_hyperv { Some((&m.board.hw.hyperv, hv_caps)) } else { None },
				);
				let _ = kvm.set_cpuid2(&cpuid);
			}
		}
		let (mapped_ram_ptr, mapped_bytes, mapped_high_bytes, hugepage_ram) =
			Self::map_machine_ram(&mut kvm, &mut m, 0, 0)?;
		let (mapped_vram, vram_dirty_log, vram_dirty_bitmap) =
			Self::map_svga_vram(&mut kvm, &mut m, None)?;
		// In-kernel PIT2 handles timer IRQs directly, but keep a ~62.5 Hz (16 ms) watchdog
		// fallback so idle guests with masked/stopped LAPIC or PIT timers still get timely
		// 8042/USB/IDE service ticks instead of stalling at 10 exits/sec.
		let tick_interval = if kvm.has_pit2() {
			Duration::from_millis(16)
		} else {
			Duration::from_millis(1)
		};
		let timer_stop = Arc::new(AtomicBool::new(false));
		let timer_gate = Arc::new((Mutex::new(false), Condvar::new()));
		let resize_fast_tick = Arc::new(AtomicBool::new(false));
		let drag_fast_tick = Arc::new(AtomicBool::new(false));
		let timer_thread = {
			let stop = Arc::clone(&timer_stop);
			let gate = Arc::clone(&timer_gate);
			let fast_tick = Arc::clone(&resize_fast_tick);
			let drag_tick = Arc::clone(&drag_fast_tick);
			let imm = kvm.immediate_exit_handle();
			std::thread::Builder::new()
				.name("vibebox-kvm-tick".into())
				.spawn(move || {
					let (lock, cv) = &*gate;
					loop {
						let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
						while !*active && !stop.load(Ordering::Acquire) {
							active = cv.wait(active).unwrap_or_else(|e| e.into_inner());
						}
						if stop.load(Ordering::Acquire) {
							break;
						}
						let interval = if fast_tick.load(Ordering::Acquire) {
							Duration::from_millis(2)
						} else if drag_tick.load(Ordering::Acquire) {
							Duration::from_millis(4)
						} else {
							tick_interval
						};
						let (next, timed_out) = cv
							.wait_timeout(active, interval)
							.unwrap_or_else(|e| e.into_inner());
						if stop.load(Ordering::Acquire) {
							break;
						}
						if timed_out.timed_out() && *next {
							imm.request();
						}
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
		let host_clock_base_ns = m
			.board
			.hw
			.now_ns
			.max(m.board.hw.acpi_pm.clock_ns.max(0.0) as u64);
		let io_trace_enabled = std::env::var("VIBE_KVM_IO_TRACE")
			.map(|v| v == "1")
			.unwrap_or(false);
		// Coalesce VGA 64 KB window (0xA0000..0xB0000) writes so planar clears and
		// mode-switch fills batch in the KVM ring page instead of exiting per write.
		if kvm.has_coalesced_mmio() {
			let _ = kvm.register_coalesced_mmio(0xA0000, 0x10000);
		}
		// Defer cursor suppression full-RAM scans until a host window explicitly calls
		// set_host_cursor_active(true) so headless init stays fast (~10-50 ms instead of 3-14 s).
		let mut guest_mouse_sync = GuestKernelMouseSync::default();
		if is_wince_guest(&m) {
			m.mouse_engine.set_skip_nt_cursor_scan(true);
			m.mouse_engine.router.set_wince_mode(true);
			m.board.hw.chip.align_wince_aux_phase_if_needed();
			guest_mouse_sync.set_disabled(true);
		}
		let mut eng = Self {
			m,
			kvm,
			perf: GuestPerfCounters::try_open(),
			io_exits: 0,
			io_low_counts: Box::new([0u64; IO_LOW_PORTS]),
			io_port_counts: HashMap::new(),
			cached_cmos_index: None,
			mmio_page_counts: HashMap::new(),
			mmio_exits: 0,
			hlt_exits: 0,
			interrupted_exits: 0,
			other_exits: 0,
			guest_cycles: 0,
			guest_insns: 0,
			mapped_ram_ptr,
			mapped_bytes,
			mapped_high_bytes,
			hugepage_ram,
			mapped_vram,
			vram_dirty_log,
			vram_dirty_log_errors: 0,
			vram_dirty_bitmap,
			vram_force_full: true,
			host_cursor_active: false,
			legacy_root_scan_enabled: true,
			guest_mouse_sync,
			modern_mouse_sync: ModernMouseSync::new(),
			windows_root: None,
			last_root_scan: None,
			legacy_root_scan_misses: 0,
			last_cursor_poll: None,
			last_cursor_shape: None,
			last_mouse: None,
			needs_cursor_erase_nudge: false,
			last_buttons: 0,
			cpu_dirty: false,
			timer_stop,
			timer_gate,
			timer_thread,
			resize_fast_tick,
			drag_fast_tick,
			last_irq_asserted: 0,
			deferred_irq_mask: 0,
			kvm_usb_irq_asserted: false,
			usb_enum_deadline: None,
			last_usb_frame: Instant::now(),
			last_rtc_tick: Instant::now(),
			rtc_pie_accum_ns: 0,
			rtc_uie_accum_ns: 0,
			last_8042_tick: Instant::now(),
			host_clock_start: Instant::now(),
			host_clock_base_ns,
			io_trace_enabled,
			io_trace_logged: 0,
			io_trace_dumped_64: false,
			bios_cb_traps,
			fatal_exit: None,
			disk_bases,
		};
		eng.sync_cpu_to_kvm()?;
		eng.sync_platform_state_to_kvm();
		Ok(eng)
	}

	fn map_machine_ram(
		kvm: &mut KvmSession,
		m: &mut Machine,
		prev_low_len: u64,
		prev_high_len: u64,
	) -> Result<(usize, u64, u64, bool), String> {
		const VGA_HOLE_START: u64 = 0x000A_0000;
		const VGA_HOLE_END: u64 = 0x000C_0000;
		let total_len = m.board.hw.ram.len() as u64;
		let ram_len = total_len.min(PCI_HOLE_START) & !0xFFF;
		if ram_len == 0 {
			return Err("guest RAM is empty".into());
		}
		let high_len = total_len.saturating_sub(PCI_HOLE_START) & !0xFFF;
		// Linux KVM rejects changing userspace_addr on a live memslot with EINVAL,
		// so unmap existing slots before re-registering even when lengths match.
		if prev_low_len != 0 {
			let _ = kvm.unmap_user_memory(0, 0);
			let _ = kvm.unmap_user_memory(3, VGA_HOLE_END);
		}
		if prev_high_len != 0 {
			let _ = kvm.unmap_user_memory(2, HIGH_RAM_GUEST_BASE);
		}
		let ptr = m.board.hw.ram.as_mut_ptr();
		let hugepage = crate::kvm_backend::advise_hugepage(ptr, total_len as usize);
		// Carve out 0xA0000..0xC0000 so legacy planar VGA / text-mode / BSOD writes trap as MMIO.
		let below_vga = ram_len.min(VGA_HOLE_START);
		unsafe {
			kvm.map_user_memory(0, 0, below_vga, ptr as u64)?;
		}
		if ram_len > VGA_HOLE_END {
			let above_ptr = unsafe { ptr.add(VGA_HOLE_END as usize) };
			unsafe {
				kvm.map_user_memory(3, VGA_HOLE_END, ram_len - VGA_HOLE_END, above_ptr as u64)?;
			}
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
	) -> Result<(Option<(u64, u64, usize)>, bool, Vec<u8>), String> {
		let svga = &mut m.board.hw.svga;
		let lfb_base = svga.lfb_base as u64;
		let vram_len = (svga.vram.len() as u64) & !0xFFF;
		if lfb_base == 0 || vram_len == 0 || (lfb_base & 0xFFF) != 0 {
			if let Some((old_pa, _, _)) = prev {
				let _ = kvm.unmap_user_memory(1, old_pa);
			}
			return Ok((None, false, Vec::new()));
		}
		let ptr = svga.vram.as_mut_ptr();
		let _ = crate::kvm_backend::advise_hugepage(ptr, vram_len as usize);
		let next = (lfb_base, vram_len, ptr as usize);
		if let Some((old_pa, _, _)) = prev {
			let _ = kvm.unmap_user_memory(1, old_pa);
		}
		let pages = (vram_len as usize) / 4096;
		let bm_len = ((pages + 63) / 64) * 8;
		if unsafe {
			kvm.map_user_memory_with_flags(
				1,
				lfb_base,
				vram_len,
				ptr as u64,
				abi::KVM_MEM_LOG_DIRTY_PAGES,
			)
		}
		.is_ok()
		{
			return Ok((Some(next), true, vec![0u8; bm_len]));
		}
		match unsafe { kvm.map_user_memory(1, lfb_base, vram_len, ptr as u64) } {
			Ok(()) => Ok((Some(next), false, Vec::new())),
			Err(e) => {
				eprintln!(
					"[kvm] map_svga_vram(lfb=0x{lfb_base:x}, len=0x{vram_len:x}, ptr=0x{:x}) failed: {e}",
					ptr as usize
				);
				Ok((None, false, Vec::new()))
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
			if let Ok((mapped, dirty_log, bitmap)) =
				Self::map_svga_vram(&mut self.kvm, &mut self.m, self.mapped_vram)
			{
				self.mapped_vram = mapped;
				self.vram_dirty_log = dirty_log;
				self.vram_dirty_bitmap = bitmap;
				self.vram_force_full = true;
			}
		}
	}

	fn tick_usb_tablet(&mut self) {
		let usb = &self.m.board.hw.usb_tablet;
		if !usb.is_running() {
			self.last_usb_frame = Instant::now();
			self.usb_enum_deadline = None;
			return;
		}
		let all_configured = usb.is_configured()
			&& (!usb.is_keyboard_enabled() || usb.is_keyboard_configured());
		if all_configured {
			self.usb_enum_deadline = None;
		} else if self.usb_enum_deadline.is_none() {
			self.usb_enum_deadline = Some(Instant::now() + Duration::from_secs(3));
		}
		let enumerating = !all_configured
			&& self
				.usb_enum_deadline
				.is_some_and(|deadline| Instant::now() < deadline);
		// Tick at 1 ms only during initial enumeration, pending HID reports, or active
		// isochronous USB audio streaming. Once idle or unconfigured past the enumeration
		// window, relax to 8 ms (1 frame/tick) so KVM does not hammer UHCI 0xc202 exits.
		let busy = enumerating
			|| usb.is_report_pending()
			|| (usb.is_audio_enabled() && usb.audio().is_streaming());
		let interval = if busy {
			Duration::from_millis(1)
		} else {
			Duration::from_millis(8)
		};
		let elapsed = self.last_usb_frame.elapsed();
		if elapsed < interval {
			return;
		}
		let frames = if busy {
			(elapsed.as_millis() as usize).clamp(1, 4)
		} else {
			1
		};
		self.last_usb_frame = Instant::now();
		for _ in 0..frames {
			self.m.board.hw.tick_usb_frame();
		}
	}

	fn tick_rtc(&mut self) {
		let now = Instant::now();
		let dt_ns = now
			.duration_since(self.last_rtc_tick)
			.as_nanos()
			.min(100_000_000) as u64;
		self.last_rtc_tick = now;
		if dt_ns == 0 {
			return;
		}
		let cmos_b = self.m.board.hw.chip.cmos[0x0B];
		let mut fire = 0u8;
		if (cmos_b & 0x40) != 0 {
			let rs = self.m.board.hw.chip.cmos[0x0A] & 0x0F;
			if rs != 0 {
				let eff_rs = if rs <= 2 { rs + 7 } else { rs };
				let hz = (32768u64 >> (eff_rs - 1).min(15)).clamp(2, 256);
				let period_ns = 1_000_000_000 / hz;
				self.rtc_pie_accum_ns = self.rtc_pie_accum_ns.saturating_add(dt_ns);
				if self.rtc_pie_accum_ns >= period_ns {
					self.rtc_pie_accum_ns %= period_ns;
					fire |= 0x40;
				}
			}
		} else {
			self.rtc_pie_accum_ns = 0;
		}
		if (cmos_b & 0x10) != 0 {
			self.rtc_uie_accum_ns = self.rtc_uie_accum_ns.saturating_add(dt_ns);
			if self.rtc_uie_accum_ns >= 1_000_000_000 {
				self.rtc_uie_accum_ns %= 1_000_000_000;
				fire |= 0x10;
			}
		} else {
			self.rtc_uie_accum_ns = 0;
		}
		if fire != 0 {
			self.m.board.hw.chip.cmos[0x0C] |= 0x80 | fire;
			self.m.board.hw.chip.raise_irq(8);
		}
	}

	fn service_and_inject_irqs(&mut self) {
		self.tick_usb_tablet();
		self.tick_rtc();
		let need_8042 = self.last_8042_tick.elapsed() >= Duration::from_millis(16);
		let need_inport = self.m.board.hw.inport_mouse.is_listening();
		let need_serial = self.m.board.hw.serial_mouse.is_listening()
			&& self.m.board.hw.serial_mouse.has_pending_packet();
		let mut kvm_pic_isr = 0u16;
		let mut synced_pic_isr = false;
		if self.kvm.has_irqchip() && (need_8042 || need_inport || need_serial) {
			if let Ok(ic0) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_PIC_MASTER) {
				self.m.board.hw.chip.pic[0].imr = ic0.chip[2];
				self.m.board.hw.chip.pic[0].isr = ic0.chip[3];
				kvm_pic_isr |= ic0.chip[3] as u16;
				synced_pic_isr = true;
			}
			if need_8042 {
				if let Ok(ic1) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_PIC_SLAVE) {
					self.m.board.hw.chip.pic[1].imr = ic1.chip[2];
					self.m.board.hw.chip.pic[1].isr = ic1.chip[3];
					kvm_pic_isr |= (ic1.chip[3] as u16) << 8;
				}
			}
		}
		if need_8042 {
			self.last_8042_tick = Instant::now();
			self.m.board.hw.chip.tick_8042();
		}
		self.m.board.hw.service();
		if self.kvm.has_irqchip() {
			let usb_irq = self.m.board.hw.usb_tablet.irq as u32;
			let usb_irq_now = self.m.board.hw.usb_tablet.is_irq_asserted();
			if self.kvm_usb_irq_asserted && !usb_irq_now {
				let _ = self.kvm.irq_line(usb_irq, 0);
				self.kvm_usb_irq_asserted = false;
			}
			let pic_mask = self.m.board.hw.chip.pic[0].irr as u16
				| ((self.m.board.hw.chip.pic[1].irr as u16) << 8);
			if pic_mask != 0 {
				let legacy_pic_mode = !(self.m.board.hw.chip.pic[0].imr == 0xFF
					&& self.m.board.hw.chip.pic[1].imr == 0xFF);
				if legacy_pic_mode && !synced_pic_isr {
					if let Ok(ic0) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_PIC_MASTER) {
						self.m.board.hw.chip.pic[0].imr = ic0.chip[2];
						self.m.board.hw.chip.pic[0].isr = ic0.chip[3];
						kvm_pic_isr |= ic0.chip[3] as u16;
					}
					if let Ok(ic1) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_PIC_SLAVE) {
						self.m.board.hw.chip.pic[1].imr = ic1.chip[2];
						self.m.board.hw.chip.pic[1].isr = ic1.chip[3];
						kvm_pic_isr |= (ic1.chip[3] as u16) << 8;
					}
				} else if legacy_pic_mode && !need_8042 && (pic_mask >> 8) != 0 {
					if let Ok(ic1) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_PIC_SLAVE) {
						self.m.board.hw.chip.pic[1].imr = ic1.chip[2];
						self.m.board.hw.chip.pic[1].isr = ic1.chip[3];
						kvm_pic_isr |= (ic1.chip[3] as u16) << 8;
					}
				}
				if mouse_trace_enabled() && (pic_mask & (1u16 << 12)) != 0 {
					eprintln!(
						"[kvm-mouse-trace] inject irq12 pic_mask=0x{pic_mask:04x} kvm_pic_isr=0x{kvm_pic_isr:04x}"
					);
				}
				let mut deferred_mask = 0u16;
				for irq in 0..16u32 {
					// Skip cascade IRQ 2 under in-kernel irqchip: in APIC mode GSI 2 is
					// overridden to the PIT timer input on IOAPIC pin 2, so pulsing it on
					// slave interrupts (such as PS/2 IRQ 12) injects spurious timer IRQs.
					if irq == 2 {
						continue;
					}
					let bit = 1u16 << irq;
					if (pic_mask & bit) != 0 {
						if irq == usb_irq {
							// UHCI INT#A is level-triggered: assert only on 0 -> 1 so
							// tick_usb_frame() never re-pulses an unacknowledged line.
							if usb_irq_now && !self.kvm_usb_irq_asserted {
								let _ = self.kvm.irq_line(irq, 1);
								self.kvm_usb_irq_asserted = true;
							}
							continue;
						}
						if legacy_pic_mode && (kvm_pic_isr & bit) != 0 {
							deferred_mask |= bit;
							continue;
						}
						// Edge-triggered pulse 1 -> 0 so KVM's in-kernel irqchip latches the
						// edge without leaving the line held high across nested EOIs.
						let _ = self.kvm.irq_line(irq, 1);
						let _ = self.kvm.irq_line(irq, 0);
					}
				}
				self.m.board.hw.chip.pic[0].irr = (deferred_mask & 0xFF) as u8;
				self.m.board.hw.chip.pic[1].irr = (deferred_mask >> 8) as u8;
				self.deferred_irq_mask = deferred_mask;
				self.last_irq_asserted = pic_mask & !deferred_mask;
			} else {
				self.deferred_irq_mask = 0;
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
		// Keep NE/ET sane and sanitize real-mode / V86 segment descriptors for Intel VT-x/SVM.
		sanitize_kvm_sregs(&mut sregs, c.rflags);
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
		let tsc_val = c.sys.tsc.wrapping_add(c.sys.icount);
		let _ = self.kvm.set_msrs(&[abi::KvmMsrEntry {
			index: MSR_IA32_TSC,
			reserved: 0,
			data: tsc_val,
		}]);

		let kfpu = fpu_to_kvm(&c.fpu);
		let _ = self.kvm.set_fpu(&kfpu);
		if self.kvm.has_xcrs() && c.sys.xcr0 != 0 {
			let mut xcrs = abi::KvmXcrs::default();
			xcrs.nr_xcrs = 1;
			xcrs.xcrs[0] = abi::KvmXcr {
				xcr: 0,
				reserved: 0,
				value: c.sys.xcr0 | 1,
			};
			self.kvm
				.set_xcrs(&xcrs)
				.map_err(|e| format!("failed to restore xcr0={:#x}: {e}", c.sys.xcr0))?;
		} else if c.sys.xcr0 > 1 {
			return Err(format!(
				"cannot restore xcr0={:#x}: KVM_CAP_XCRS is unavailable",
				c.sys.xcr0
			));
		}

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
		if self.kvm.has_mp_state() {
			let mp = if c.sys.halted {
				abi::KVM_MP_STATE_HALTED
			} else {
				abi::KVM_MP_STATE_RUNNABLE
			};
			let _ = self.kvm.set_mp_state(mp);
		}
		Ok(())
	}

	fn format_restore_irq_trace(&self) -> String {
		let c = &self.m.cpu;
		let a = &self.m.board.hw.lapic;
		let ioapic = &self.m.board.hw.ioapic;
		let pit0 = &self.m.board.hw.chip.pit.ch[0];
		let if_flag = (c.rflags >> 9) & 1;
		let lvt_mode = (a.lvt_timer >> 17) & 3;
		let lvt_mask = (a.lvt_timer >> 16) & 1;
		let cmos = &self.m.board.hw.chip.cmos;
		format!(
			"[restore-irq-trace] IF={} cr8=0x{:x} tpr=0x{:x} halted={} rip=0x{:x} cr3=0x{:x} lvt_timer=0x{:08x}(m{}:msk{}) tmr_init=0x{:x} tmr_cur=0x{:x} pit0=r{}:c{}:m{}:a{}:l{:?} pic_imr=0x{:02x}/0x{:02x} cmos=a:0x{:02x},b:0x{:02x},c:0x{:02x} ioapic=r0:{:08x}:{:08x},r1:{:08x}:{:08x},r2:{:08x}:{:08x},r8:{:08x}:{:08x},r12:{:08x}:{:08x}",
			if_flag,
			c.sys.cr8,
			a.tpr,
			u8::from(c.sys.halted),
			c.rip,
			c.sys.cr3,
			a.lvt_timer,
			lvt_mode,
			lvt_mask,
			a.timer_initial_count,
			a.timer_current_count,
			pit0.reload,
			pit0.count,
			pit0.mode,
			pit0.access,
			pit0.latched,
			self.m.board.hw.chip.pic[0].imr,
			self.m.board.hw.chip.pic[1].imr,
			cmos[0x0A],
			cmos[0x0B],
			cmos[0x0C],
			ioapic.redir_hi[0],
			ioapic.redir_lo[0],
			ioapic.redir_hi[1],
			ioapic.redir_lo[1],
			ioapic.redir_hi[2],
			ioapic.redir_lo[2],
			ioapic.redir_hi[8],
			ioapic.redir_lo[8],
			ioapic.redir_hi[12],
			ioapic.redir_lo[12],
		)
	}

	/// Capability-gated restore sync of in-kernel irqchip (PIC/IOAPIC), LAPIC, PIT2, MP state,
	/// KVM clock, and Hyper-V MSRs. Preserves host `count_load_time`/`gate`/`flags`/`status` on
	/// PIT2 and never clears pending vCPU interrupts/NMIs via `KVM_SET_VCPU_EVENTS`.
	/// Logs and continues cleanly if any optional ioctl is unsupported by the host kernel.
	fn sync_platform_state_to_kvm(&mut self) {
		if irq_trace_enabled() {
			eprintln!("{}", self.format_restore_irq_trace());
		}
		if self.kvm.has_irqchip() {
			if self.m.board.hw.chip.pic[0].imr == 0xFF && self.m.board.hw.chip.pic[1].imr == 0xFF {
				// In APIC mode legacy 8259 IRR bits are stale leftovers; pulsing them
				// into KVM's IOAPIC fires phantom IRQ1 (empty queue -> 12k i8042prt spin).
				self.m.board.hw.chip.pic[0].irr = 0;
				self.m.board.hw.chip.pic[1].irr = 0;
			}
			for (idx, chip_id) in [
				(0usize, abi::KVM_IRQCHIP_PIC_MASTER),
				(1usize, abi::KVM_IRQCHIP_PIC_SLAVE),
			] {
				if let Ok(mut ic) = self.kvm.get_irqchip(chip_id) {
					let p = &self.m.board.hw.chip.pic[idx];
					let p_meta = p.export();
					let read_isr = p_meta["readIsr"].as_bool().unwrap_or(false);
					let icw4_needed = p_meta["icw4Needed"].as_bool().unwrap_or(false);
					// Offsets verified against struct kvm_pic_state on Linux x86_64.
					ic.chip[0] = p.irr; // last_irr
					ic.chip[1] = p.irr;
					ic.chip[2] = p.imr;
					ic.chip[3] = p.isr;
					ic.chip[5] = p.vector_base;
					ic.chip[6] = u8::from(read_isr); // read_reg_select
					ic.chip[13] = u8::from(icw4_needed); // init4
					if let Err(e) = self.kvm.set_irqchip(&ic) {
						eprintln!("[kvm] optional sync skipped: {e}");
					}
				}
			}
			if let Ok(mut ic) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_IOAPIC) {
				let ioapic = &self.m.board.hw.ioapic;
				if mouse_trace_enabled() {
					let a = &self.m.board.hw.lapic;
					eprintln!(
						"[kvm-mouse-trace] restore pic0_imr=0x{:02x} pic1_imr=0x{:02x} ioapic_line=0x{:06x} redir1={:08x}:{:08x} redir12={:08x}:{:08x} lapic_id={} tpr=0x{:x} svr=0x{:x} ldr=0x{:x} dfr=0x{:x}",
						self.m.board.hw.chip.pic[0].imr,
						self.m.board.hw.chip.pic[1].imr,
						ioapic.irq_line_state,
						ioapic.redir_hi[1],
						ioapic.redir_lo[1],
						ioapic.redir_hi[12],
						ioapic.redir_lo[12],
						a.apic_id,
						a.tpr,
						a.svr,
						a.ldr,
						a.dfr,
					);
				}
				// Offsets verified against struct kvm_ioapic_state on Linux x86_64.
				// Reconcile UHCI's level-triggered line bit with live usb_tablet state so a
				// stale snapshot irq_line_state bit cannot wedge KVM IOAPIC in an IRQ 10 storm.
				let usb_irq = self.m.board.hw.usb_tablet.irq as u32;
				let usb_asserted = self.m.board.hw.usb_tablet.is_irq_asserted();
				let mut line_state = ioapic.irq_line_state;
				if usb_irq < 24 {
					if usb_asserted {
						line_state |= 1u32 << usb_irq;
					} else {
						line_state &= !(1u32 << usb_irq);
					}
				}
				ic.chip[8..12].copy_from_slice(&ioapic.reg_sel.to_le_bytes());
				ic.chip[12..16].copy_from_slice(&ioapic.io_apic_id.to_le_bytes());
				ic.chip[16..20].copy_from_slice(&line_state.to_le_bytes());
				for i in 0..24 {
					let off = 24 + i * 8;
					ic.chip[off..off + 4].copy_from_slice(&ioapic.redir_lo[i].to_le_bytes());
					ic.chip[off + 4..off + 8].copy_from_slice(&ioapic.redir_hi[i].to_le_bytes());
				}
				if let Err(e) = self.kvm.set_irqchip(&ic) {
					eprintln!("[kvm] optional sync skipped: {e}");
				}
				self.kvm_usb_irq_asserted = usb_asserted;
				let _ = self.kvm.irq_line(usb_irq, if usb_asserted { 1 } else { 0 });
			}
			if let Ok(mut lapic) = self.kvm.get_lapic() {
				let a = &self.m.board.hw.lapic;
				let put = |buf: &mut [u8; 1024], off: usize, val: u32| {
					buf[off..off + 4].copy_from_slice(&val.to_le_bytes());
				};
				put(&mut lapic.regs, 0x020, a.apic_id << 24);
				put(&mut lapic.regs, 0x080, a.tpr);
				put(&mut lapic.regs, 0x0D0, a.ldr);
				put(&mut lapic.regs, 0x0E0, a.dfr);
				put(&mut lapic.regs, 0x0F0, a.svr);
				for i in 0..8 {
					put(&mut lapic.regs, 0x100 + i * 16, a.isr[i]);
					put(&mut lapic.regs, 0x180 + i * 16, a.tmr[i]);
					put(&mut lapic.regs, 0x200 + i * 16, a.irr[i]);
				}
				put(&mut lapic.regs, 0x280, a.esr);
				put(&mut lapic.regs, 0x300, a.icr_lo);
				put(&mut lapic.regs, 0x310, a.icr_hi);
				put(&mut lapic.regs, 0x320, a.lvt_timer);
				put(&mut lapic.regs, 0x330, a.lvt_thermal);
				put(&mut lapic.regs, 0x340, a.lvt_perf);
				let lvt_lint0 = effective_kvm_lvt_lint0(
					a.lvt_lint0,
					a.svr,
					self.m.board.hw.chip.pic[0].imr,
					self.m.board.hw.chip.pic[1].imr,
				);
				put(&mut lapic.regs, 0x350, lvt_lint0);
				put(&mut lapic.regs, 0x360, a.lvt_lint1);
				put(&mut lapic.regs, 0x370, a.lvt_error);
				put(&mut lapic.regs, 0x380, a.timer_initial_count);
				put(&mut lapic.regs, 0x390, a.timer_current_count);
				put(&mut lapic.regs, 0x3E0, a.timer_divide_config);
				if let Err(e) = self.kvm.set_lapic(&lapic) {
					eprintln!("[kvm] optional sync skipped: {e}");
				}
			}
		}
		if self.kvm.has_pit_state2() {
			if let Ok(mut pit) = self.kvm.get_pit2() {
				for i in 0..3 {
					apply_pit_channel_to_kvm(
						&mut pit.channels[i],
						&self.m.board.hw.chip.pit.ch[i],
					);
				}
				if let Err(e) = self.kvm.set_pit2(&pit) {
					eprintln!("[kvm] optional sync skipped: {e}");
				}
			}
		}
		if self.kvm.has_mp_state() {
			let mp = if self.m.cpu.sys.halted {
				abi::KVM_MP_STATE_HALTED
			} else {
				abi::KVM_MP_STATE_RUNNABLE
			};
			if let Err(e) = self.kvm.set_mp_state(mp) {
				eprintln!("[kvm] optional sync skipped: {e}");
			}
		}
		if self.kvm.has_adjust_clock() {
			let clock_ns = if self.m.board.hw.now_ns != 0 {
				self.m.board.hw.now_ns
			} else {
				self.guest_cycles
			};
			let clock = abi::KvmClockData {
				clock: clock_ns,
				..Default::default()
			};
			if let Err(e) = self.kvm.set_clock(&clock) {
				eprintln!("[kvm] optional sync skipped: {e}");
			}
		}
		self.sync_hyperv_msrs_to_kvm();
		if std::env::var("VIBE_USB_RECONNECT").ok().as_deref() == Some("1")
			&& (self.m.board.hw.ioapic.redir_lo[12] & 0x1_0000) != 0
			&& !self.m.board.hw.usb_tablet.is_active()
		{
			self.m.board.hw.usb_tablet.reconnect_tablet();
			if mouse_trace_enabled() {
				eprintln!(
					"[kvm-mouse-trace] usb_tablet.reconnect_tablet() is_running={} is_active={}",
					self.m.board.hw.usb_tablet.is_running(),
					self.m.board.hw.usb_tablet.is_active(),
				);
			}
		}
	}

	/// Capability-gated readback of in-kernel irqchip (PIC/IOAPIC), LAPIC, PIT2, and Hyper-V MSRs
	/// into `self.m.board.hw` before serializing a VDS1 snapshot so saved guests preserve live
	/// interrupt routing (e.g. IOAPIC redir1/redir12, IMR, LAPIC timers/SVR).
	fn sync_platform_state_from_kvm(&mut self) {
		if self.kvm.has_irqchip() {
			for (idx, chip_id) in [
				(0usize, abi::KVM_IRQCHIP_PIC_MASTER),
				(1usize, abi::KVM_IRQCHIP_PIC_SLAVE),
			] {
				if let Ok(ic) = self.kvm.get_irqchip(chip_id) {
					let p = &mut self.m.board.hw.chip.pic[idx];
					let mut p_meta = p.export();
					p_meta["irr"] = serde_json::json!(ic.chip[1]);
					p_meta["imr"] = serde_json::json!(ic.chip[2]);
					p_meta["isr"] = serde_json::json!(ic.chip[3]);
					p_meta["vectorBase"] = serde_json::json!(ic.chip[5]);
					p_meta["readIsr"] = serde_json::json!(ic.chip[6] != 0);
					p_meta["icw4Needed"] = serde_json::json!(ic.chip[13] != 0);
					p.import(&p_meta);
				}
			}
			if let Ok(ic) = self.kvm.get_irqchip(abi::KVM_IRQCHIP_IOAPIC) {
				let ioapic = &mut self.m.board.hw.ioapic;
				let get_u32 = |buf: &[u8], off: usize| -> u32 {
					u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
				};
				ioapic.reg_sel = get_u32(&ic.chip, 8);
				ioapic.io_apic_id = get_u32(&ic.chip, 12);
				// Never persist transient edge-triggered IRQ line latches into VDS1 snapshots.
				ioapic.irq_line_state = 0;
				for i in 0..24 {
					let off = 24 + i * 8;
					ioapic.redir_lo[i] = get_u32(&ic.chip, off);
					ioapic.redir_hi[i] = get_u32(&ic.chip, off + 4);
				}
			}
			if let Ok(lapic) = self.kvm.get_lapic() {
				let a = &mut self.m.board.hw.lapic;
				let get = |buf: &[u8; 1024], off: usize| -> u32 {
					u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
				};
				a.apic_id = get(&lapic.regs, 0x020) >> 24;
				a.tpr = get(&lapic.regs, 0x080);
				a.ldr = get(&lapic.regs, 0x0D0);
				a.dfr = get(&lapic.regs, 0x0E0);
				a.svr = get(&lapic.regs, 0x0F0);
				for i in 0..8 {
					// Clear transient mid-exit ISR/IRR bits so cold restore never stalls LAPIC delivery.
					a.isr[i] = 0;
					a.tmr[i] = get(&lapic.regs, 0x180 + i * 16);
					a.irr[i] = 0;
				}
				a.esr = get(&lapic.regs, 0x280);
				a.icr_lo = get(&lapic.regs, 0x300);
				a.icr_hi = get(&lapic.regs, 0x310);
				a.lvt_timer = get(&lapic.regs, 0x320);
				a.lvt_thermal = get(&lapic.regs, 0x330);
				a.lvt_perf = get(&lapic.regs, 0x340);
				a.lvt_lint0 = get(&lapic.regs, 0x350);
				a.lvt_lint1 = get(&lapic.regs, 0x360);
				a.lvt_error = get(&lapic.regs, 0x370);
				a.timer_initial_count = get(&lapic.regs, 0x380);
				let cur = get(&lapic.regs, 0x390);
				a.timer_current_count = if cur != 0 { cur } else { a.timer_initial_count };
				a.timer_divide_config = get(&lapic.regs, 0x3E0);
			}
		}
		if self.kvm.has_pit_state2() {
			if let Ok(pit) = self.kvm.get_pit2() {
				for (i, src) in pit.channels.iter().enumerate() {
					let ch = &mut self.m.board.hw.chip.pit.ch[i];
					let count = u32::from_le_bytes([src[0], src[1], src[2], src[3]]);
					ch.count = if count == 0 { 0x10000 } else { count as i64 };
					let count_latched = src[6];
					if count_latched != 0 {
						ch.latched = Some(u16::from_le_bytes([src[4], src[5]]));
						ch.read_high = count_latched == 2;
					} else {
						ch.latched = None;
						ch.read_high = false;
					}
					if matches!(src[12], 1..=3) {
						ch.access = src[12];
					}
					ch.mode = src[13] & 7;
				}
			}
		}
		self.sync_hyperv_msrs_from_kvm();
	}

	/// Capability-gated push of writable Hyper-V synthetic MSRs into KVM.
	/// Read-only MSRs (`VP_INDEX`, `TIME_REF_COUNT`, `TSC_FREQUENCY`, `APIC_FREQUENCY`) and
	/// write-only `EOI` are handled in-kernel by KVM and read back in `sync_hyperv_msrs_from_kvm`.
	fn sync_hyperv_msrs_to_kvm(&mut self) {
		if !self.kvm.has_hyperv() || !should_enable_hyperv(&self.m) {
			return;
		}
		let hv = &self.m.board.hw.hyperv;
		let mut entries = Vec::with_capacity(4);
		entries.push(abi::KvmMsrEntry {
			index: hyperv::HV_X64_MSR_GUEST_OS_ID,
			reserved: 0,
			data: ((hv.guest_os_id_hi as u64) << 32) | hv.guest_os_id_lo as u64,
		});
		entries.push(abi::KvmMsrEntry {
			index: hyperv::HV_X64_MSR_HYPERCALL,
			reserved: 0,
			data: ((hv.hypercall_hi as u64) << 32) | hv.hypercall_lo as u64,
		});
		if self.kvm.has_hyperv_time() {
			let (lo, hi) = self.m.board.hw.hv_ref_tsc.read_msr();
			entries.push(abi::KvmMsrEntry {
				index: hyperv::HV_X64_MSR_REFERENCE_TSC,
				reserved: 0,
				data: ((hi as u64) << 32) | lo as u64,
			});
		}
		if self.kvm.has_hyperv_vapic() {
			entries.push(abi::KvmMsrEntry {
				index: hyperv::HV_X64_MSR_TPR,
				reserved: 0,
				data: hv.tpr as u64,
			});
		}
		for entry in entries {
			if let Err(e) = self.kvm.set_msrs(&[entry]) {
				eprintln!("[kvm] optional hyperv msr 0x{:x} write skipped: {e}", entry.index);
			}
		}
	}

	/// Capability-gated pull of Hyper-V synthetic MSRs back into `Machine`.
	/// Queries each optional MSR individually because `KVM_GET_MSRS` stops at the first
	/// unsupported index in a batch.
	fn sync_hyperv_msrs_from_kvm(&mut self) {
		if !self.kvm.has_hyperv() || !should_enable_hyperv(&self.m) {
			return;
		}
		let mut indices = Vec::with_capacity(8);
		indices.push(hyperv::HV_X64_MSR_GUEST_OS_ID);
		indices.push(hyperv::HV_X64_MSR_HYPERCALL);
		if self.kvm.has_hyperv_vp_index() {
			indices.push(hyperv::HV_X64_MSR_VP_INDEX);
		}
		if self.kvm.has_hyperv_time() {
			indices.push(hyperv::HV_X64_MSR_TIME_REF_COUNT);
			indices.push(hyperv::HV_X64_MSR_REFERENCE_TSC);
			indices.push(hyperv::HV_X64_MSR_TSC_FREQUENCY);
			indices.push(hyperv::HV_X64_MSR_APIC_FREQUENCY);
		}
		if self.kvm.has_hyperv_vapic() {
			indices.push(hyperv::HV_X64_MSR_TPR);
			indices.push(hyperv::HV_X64_MSR_EOI);
		}
		for idx in indices {
			let Ok(res) = self.kvm.get_msrs(&[idx]) else { continue };
			let Some(entry) = res.first() else { continue };
			let lo = entry.data as u32;
			let hi = (entry.data >> 32) as u32;
			match entry.index {
				hyperv::HV_X64_MSR_GUEST_OS_ID => {
					self.m.board.hw.hyperv.guest_os_id_lo = lo;
					self.m.board.hw.hyperv.guest_os_id_hi = hi;
				}
				hyperv::HV_X64_MSR_HYPERCALL => {
					self.m.board.hw.hyperv.hypercall_lo = lo;
					self.m.board.hw.hyperv.hypercall_hi = hi;
				}
				hyperv::HV_X64_MSR_TIME_REF_COUNT => {
					self.m.board.hw.hyperv.last_time_ref_ticks = entry.data;
				}
				hyperv::HV_X64_MSR_REFERENCE_TSC => {
					self.m.board.hw.hv_ref_tsc.write_msr(lo, hi, None);
				}
				hyperv::HV_X64_MSR_TSC_FREQUENCY if entry.data > 0 => {
					self.m.board.hw.hyperv.tsc_freq_hz = entry.data;
				}
				hyperv::HV_X64_MSR_APIC_FREQUENCY if entry.data > 0 => {
					self.m.board.hw.hyperv.apic_freq_hz = entry.data;
				}
				hyperv::HV_X64_MSR_TPR => {
					self.m.board.hw.hyperv.tpr = lo & 0xFF;
				}
				// VP_INDEX and EOI are read-only/write-only in KVM; keep local HyperV state intact.
				hyperv::HV_X64_MSR_VP_INDEX | hyperv::HV_X64_MSR_EOI => {}
				_ => {}
			}
		}
	}

	/// Reads up to 16 guest bytes at `va` using guest page translation (preserving CR2),
	/// falling back to direct RAM addressing when translation fails.
	fn read_guest_bytes16(&mut self, va: u64) -> ([u8; 16], usize, Option<u64>) {
		let saved_cr2 = self.m.cpu.sys.cr2;
		let mut out = [0u8; 16];
		let mut read_len = 0usize;
		let mut first_pa = None;
		for (i, slot) in out.iter_mut().enumerate() {
			let cur_va = va.wrapping_add(i as u64);
			let pa = match self.m.cpu.sys.translate(
				&mut self.m.board.hw,
				cur_va,
				vibe_cpu::system::Access::Read,
				0,
			) {
				Ok(p) => p,
				Err(_) => {
					let off = cur_va as usize;
					if off < self.m.board.hw.ram.len() {
						off as u64
					} else {
						break;
					}
				}
			};
			if i == 0 {
				first_pa = Some(pa);
			}
			let idx = pa as usize;
			if idx < self.m.board.hw.ram.len() {
				*slot = self.m.board.hw.ram[idx];
				read_len += 1;
			} else {
				let mut b = [0u8; 1];
				if self.m.board.hw.read(pa, &mut b) {
					*slot = b[0];
					read_len += 1;
				} else {
					break;
				}
			}
		}
		self.m.cpu.sys.cr2 = saved_cr2;
		(out, read_len, first_pa)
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

	/// Fast GPR/RIP/RFLAGS + minimal sregs sync for intermediate `run_resize_kvm_until_ret` hits.
	/// Avoids full FPU/MSR/Hyper-V ioctl bursts while keeping `cpl`, `mode`, `cr3`, and segment
	/// bases (`fs`/`gs` TEB pointers) exact for `display_resize::callback`.
	fn sync_kvm_regs_only(&mut self) -> Result<(), String> {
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
		c.sys.cr0 = sregs.cr0;
		c.sys.cr2 = sregs.cr2;
		c.sys.cr3 = sregs.cr3;
		c.sys.cr4 = sregs.cr4;
		c.sys.efer = sregs.efer;
		if sregs.cs.db == 0 && (sregs.efer & (1 << 10)) == 0 {
			c.sys.ldtr = kvm_to_sys_seg(sregs.ldt);
			c.sys.gdtr.base = sregs.gdt.base;
			c.sys.gdtr.limit = sregs.gdt.limit as u32;
		}
		let in_pmode = (sregs.cr0 & 1) != 0 && (regs.rflags & (1 << 17)) == 0;
		c.sys.cpl = if in_pmode { (sregs.cs.selector & 3) as u8 } else { 0 };
		c.mode = if (sregs.efer & (1 << 10)) != 0 && sregs.cs.l != 0 {
			vibe_cpu::Mode::Bits64
		} else if sregs.cs.db != 0 {
			vibe_cpu::Mode::Bits32
		} else {
			vibe_cpu::Mode::Bits16
		};
		c.sys.halted = false;
		Ok(())
	}

	/// Pushes segment registers plus GPR/RIP/RFLAGS back to KVM without overwriting
	/// GDTR/LDTR/TR/CR/FPU/MSRs (used when Win16 `CB_DISPLAY_RESIZE_RET` mutates CS/DS/ES).
	fn sync_segs_and_regs_to_kvm(&mut self) -> Result<(), String> {
		let mut sregs = self.kvm.get_sregs()?;
		let c = &self.m.cpu;
		sregs.es = seg_to_kvm(c.seg[0], c.sys.seg_attr[0]);
		sregs.cs = seg_to_kvm(c.seg[1], c.sys.seg_attr[1]);
		sregs.ss = seg_to_kvm(c.seg[2], c.sys.seg_attr[2]);
		sregs.ds = seg_to_kvm(c.seg[3], c.sys.seg_attr[3]);
		sregs.fs = seg_to_kvm(c.seg[4], c.sys.seg_attr[4]);
		sregs.gs = seg_to_kvm(c.seg[5], c.sys.seg_attr[5]);
		sanitize_kvm_sregs(&mut sregs, c.rflags);
		self.kvm.set_sregs(&sregs)?;
		self.sync_regs_to_kvm_only()
	}

	/// Fast GPR/RIP/RFLAGS-only push back to KVM for intermediate `run_resize_kvm_until_ret` hits.
	/// `display_resize::callback` only mutates GPRs, RIP, and RFLAGS during `CB_DISPLAY_RESIZE_RET`,
	/// so skipping sregs/FPU/MSR/MP-state saves 6+ ioctls per hit.
	fn sync_regs_to_kvm_only(&mut self) -> Result<(), String> {
		let c = &self.m.cpu;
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
		self.kvm.set_regs(&regs)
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
		let in_pmode = (sregs.cr0 & 1) != 0 && (regs.rflags & (1 << 17)) == 0;
		c.sys.cpl = if in_pmode { (sregs.cs.selector & 3) as u8 } else { 0 };
		c.mode = if (sregs.efer & (1 << 10)) != 0 && sregs.cs.l != 0 {
			vibe_cpu::Mode::Bits64
		} else if sregs.cs.db != 0 {
			vibe_cpu::Mode::Bits32
		} else {
			vibe_cpu::Mode::Bits16
		};
		c.sys.halted = false;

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
		if let Ok(msrs) = self.kvm.get_msrs(&[MSR_IA32_TSC]) {
			if let Some(m) = msrs.first() {
				c.sys.tsc = m.data.wrapping_sub(c.sys.icount);
			}
		}

		if let Ok(kfpu) = self.kvm.get_fpu() {
			kvm_to_fpu(&kfpu, &mut c.fpu);
		}
		if self.kvm.has_xcrs() {
			let xcrs = self.kvm.get_xcrs().map_err(|e| {
				eprintln!("[kvm] failed to read xcrs: {e}");
				format!("failed to read xcrs: {e}")
			})?;
			let n = (xcrs.nr_xcrs as usize).min(abi::KVM_MAX_XCRS);
			if let Some(xcr0) = xcrs.xcrs[..n].iter().find(|e| e.xcr == 0) {
				c.sys.xcr0 = xcr0.value;
			} else {
				eprintln!("[kvm] KVM_GET_XCRS response missing XCR0 (nr_xcrs={})", xcrs.nr_xcrs);
				return Err("KVM_GET_XCRS response missing XCR0".to_string());
			}
		}
		if self.kvm.has_pit_state2() {
			if let Ok(pit) = self.kvm.get_pit2() {
				for (i, src) in pit.channels.iter().enumerate() {
					let ch = &mut self.m.board.hw.chip.pit.ch[i];
					let count = u32::from_le_bytes([src[0], src[1], src[2], src[3]]);
					ch.count = if count == 0 { 0x10000 } else { count as i64 };
					let count_latched = src[6];
					if count_latched != 0 {
						ch.latched = Some(u16::from_le_bytes([src[4], src[5]]));
						ch.read_high = count_latched == 2;
					} else {
						ch.latched = None;
						ch.read_high = false;
					}
					if matches!(src[12], 1..=3) {
						ch.access = src[12];
					}
					ch.mode = src[13] & 7;
				}
			}
		}
		self.sync_hyperv_msrs_from_kvm();
		Ok(())
	}

	/// Advances `hw.now_ns` and `acpi_pm.clock_ns` with monotonic host elapsed time so
	/// `KeStallExecutionProcessor` and `i8042prt.sys` see real PM_TMR progression in KVM mode.
	#[inline]
	fn sync_acpi_pm_clock(&mut self) {
		let elapsed_ns = self.host_clock_start.elapsed().as_nanos().min(u64::MAX as u128) as u64;
		let host_ns = self.host_clock_base_ns.saturating_add(elapsed_ns);
		if host_ns > self.m.board.hw.now_ns {
			self.m.board.hw.now_ns = host_ns;
		}
		let clock = self.m.board.hw.now_ns as f64;
		if clock > self.m.board.hw.acpi_pm.clock_ns {
			self.m.board.hw.acpi_pm.clock_ns = clock;
		}
	}

	fn current_guest_rip(&self) -> u64 {
		if self.kvm.has_sync_regs() {
			self.kvm.read_sync_regs().rip
		} else {
			self.kvm.get_regs().map(|r| r.rip).unwrap_or(0)
		}
	}

	#[inline]
	fn flush_coalesced_mmio(&mut self) {
		let hw = &mut self.m.board.hw;
		let _ = self.kvm.drain_coalesced_mmio(|phys_addr, data| {
			let _ = hw.write(phys_addr, data);
		});
	}

	#[inline]
	fn record_io_port(&mut self, port: u16) {
		let idx = port as usize;
		if idx < IO_LOW_PORTS {
			self.io_low_counts[idx] += 1;
		} else {
			*self.io_port_counts.entry(port).or_insert(0) += 1;
		}
	}

	fn clear_io_port_counts(&mut self) {
		self.io_low_counts.fill(0);
		self.io_port_counts.clear();
	}

	fn snapshot_io_port_counts(&self) -> HashMap<u16, u64> {
		let mut out = self.io_port_counts.clone();
		for (port, &count) in self.io_low_counts.iter().enumerate() {
			if count > 0 {
				out.insert(port as u16, count);
			}
		}
		out
	}

	fn handle_vmware_backdoor(&mut self) -> Option<u32> {
		let mut kregs = self.kvm.get_regs().ok()?;
		if mouse_trace_enabled() {
			eprintln!(
				"[kvm-mouse-trace] vmmouse IN/OUT port=0x{:x} eax=0x{:08x} ebx=0x{:08x} ecx=0x{:08x} rip=0x{:x}",
				kregs.rdx & 0xFFFF,
				kregs.rax as u32,
				kregs.rbx as u32,
				kregs.rcx as u32,
				kregs.rip
			);
		}
		if kregs.rax as u32 != 0x564D_5868 {
			return None;
		}
		let mut regs = [
			kregs.rax as u32,
			kregs.rbx as u32,
			kregs.rcx as u32,
			kregs.rdx as u32,
			kregs.rsi as u32,
			kregs.rdi as u32,
		];
		if !self.m.board.hw.vmware_backdoor(&mut regs) {
			if mouse_trace_enabled() {
				eprintln!("[kvm-mouse-trace] vmmouse rejected cmd=0x{:x}", regs[2] & 0xFFFF);
			}
			return None;
		}
		if mouse_trace_enabled() {
			eprintln!(
				"[kvm-mouse-trace] vmmouse out eax=0x{:08x} ebx=0x{:08x} ecx=0x{:08x} edx=0x{:08x}",
				regs[0], regs[1], regs[2], regs[3]
			);
		}
		kregs.rax = regs[0] as u64;
		kregs.rbx = regs[1] as u64;
		kregs.rcx = regs[2] as u64;
		kregs.rdx = regs[3] as u64;
		kregs.rsi = regs[4] as u64;
		kregs.rdi = regs[5] as u64;
		if let Err(err) = self.kvm.set_regs(&kregs) {
			eprintln!("[kvm-mouse] warning: set_regs failed after vmware_backdoor: {err}");
		}
		Some(regs[0])
	}

	fn handle_bios_cb_exit(&mut self) {
		let Ok(regs) = self.kvm.get_regs() else { return };
		let Ok(mut sregs) = self.kvm.get_sregs() else { return };
		let is_vmpoll_idle = (regs.rax & 0xFFFF) == 0x1607
			&& (regs.rbx & 0xFFFF) == 0x0018
			&& (regs.rcx & 0xFFFF) == 0x0000;
		// Sync paging control registers and flush vibe-cpu's software TLB before both
		// trap lookup and bios.callback. Win95/Win98 V86 BIOS stubs at 0xF000:xxxx match
		// bios_cb_traps directly (identity-mapped ROM), so previously c.sys.cr3/cr4 stayed
		// stale and INT 13h read_linear/write_linear/set_cf hit wrong pages or faulted.
		let saved_cr2 = self.m.cpu.sys.cr2;
		let paging_changed = self.m.cpu.sys.cr0 != sregs.cr0
			|| self.m.cpu.sys.cr3 != sregs.cr3
			|| self.m.cpu.sys.cr4 != sregs.cr4
			|| self.m.cpu.sys.efer != sregs.efer;
		self.m.cpu.sys.cr0 = sregs.cr0;
		self.m.cpu.sys.cr3 = sregs.cr3;
		self.m.cpu.sys.cr4 = sregs.cr4;
		self.m.cpu.sys.efer = sregs.efer;
		if paging_changed || (sregs.cr0 & 0x8000_0000) != 0 {
			self.m.cpu.sys.flush_tlb();
		}
		// On KVM_EXIT_IO for `90 E6 F9` (`nop; out 0xF9, al`), `regs.rip` points at the
		// `out` instruction itself (`stub_phys + 1`). KVM advances RIP past `E6 F9` on resume.
		let stub_va = sregs.cs.base.wrapping_add(regs.rip).wrapping_sub(1);
		let id = if let Some(&id) = self.bios_cb_traps.get(&stub_va) {
			id
		} else if (sregs.cr0 & 0x8000_0000) != 0 {
			let pa = self.m.cpu.sys.translate(
				&mut self.m.board.hw,
				stub_va,
				vibe_cpu::system::Access::Read,
				0,
			);
			self.m.cpu.sys.cr2 = saved_cr2;
			match pa.ok().and_then(|p| self.bios_cb_traps.get(&p).copied()) {
				Some(id) => id,
				None => return,
			}
		} else {
			return;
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
		let orig_segs = [sregs.es, sregs.cs, sregs.ss, sregs.ds, sregs.fs, sregs.gs];
		for (i, ks) in orig_segs.into_iter().enumerate() {
			let (seg, attr) = kvm_to_seg(ks);
			c.seg[i] = seg;
			c.sys.seg_attr[i] = attr;
		}
		c.sys.cr0 = sregs.cr0;
		c.sys.efer = sregs.efer;
		c.sys.cpl = if (sregs.cr0 & 1) != 0 && (regs.rflags & (1 << 17)) == 0 {
			(sregs.cs.selector & 3) as u8
		} else {
			0
		};
		c.mode = if (sregs.efer & (1 << 10)) != 0 && sregs.cs.l != 0 {
			vibe_cpu::Mode::Bits64
		} else if sregs.cs.db != 0 {
			vibe_cpu::Mode::Bits32
		} else {
			vibe_cpu::Mode::Bits16
		};
		c.sys.halted = false;
		let _ = self.m.board.bios.callback(&mut self.m.cpu, &mut self.m.board.hw, id);
		self.m.cpu.sys.cr2 = saved_cr2;

		let c = &self.m.cpu;
		let mut new_regs = regs;
		new_regs.rax = c.gpr[0];
		new_regs.rcx = c.gpr[1];
		new_regs.rdx = c.gpr[2];
		new_regs.rbx = c.gpr[3];
		new_regs.rsp = c.gpr[4];
		new_regs.rbp = c.gpr[5];
		new_regs.rsi = c.gpr[6];
		new_regs.rdi = c.gpr[7];
		new_regs.rip = c.rip;
		new_regs.rflags = c.rflags | 0x2;
		let _ = self.kvm.set_regs(&new_regs);

		let seg_changed = (0..6).any(|i| c.seg[i].selector != orig_segs[i].selector);
		if seg_changed {
			sregs.es = seg_to_kvm(c.seg[0], c.sys.seg_attr[0]);
			sregs.cs = seg_to_kvm(c.seg[1], c.sys.seg_attr[1]);
			sregs.ss = seg_to_kvm(c.seg[2], c.sys.seg_attr[2]);
			sregs.ds = seg_to_kvm(c.seg[3], c.sys.seg_attr[3]);
			sregs.fs = seg_to_kvm(c.seg[4], c.sys.seg_attr[4]);
			sregs.gs = seg_to_kvm(c.seg[5], c.sys.seg_attr[5]);
			let _ = self.kvm.set_sregs(&sregs);
		}
		self.cpu_dirty = false;
		// Back off Win95/98/ME VMPoll idle calls when no IRQ is pending so KVM does not spin at full GHz.
		if is_vmpoll_idle
			&& self.m.board.hw.chip.pic[0].irr == 0
			&& self.m.board.hw.chip.pic[1].irr == 0
			&& self.m.board.hw.chip.irq_out.raise == 0
			&& !self.m.board.hw.usb_tablet.is_irq_asserted()
			&& self.last_irq_asserted == 0
		{
			std::thread::sleep(Duration::from_millis(2));
		}
	}

	fn handle_exit(&mut self, exit: KvmExit) -> bool {
		self.flush_coalesced_mmio();
		match exit {
			KvmExit::IoIn { port, size, count, data_offset } => {
				self.io_exits += 1;
				self.record_io_port(port);
				let unit = (size as usize).clamp(1, 4);
				let trace = self.io_trace_enabled
					&& self.io_trace_logged < 20
					&& matches!(port, 0x608..=0x60B | 0x60 | 0x64 | 0x1f6 | 0x1f7);
				if matches!(port, 0x5658 | 0x5659) && mouse_trace_enabled() {
					eprintln!("[kvm-mouse-trace] IoIn port=0x{port:x} unit={unit} count={count}");
				}
				if matches!(port, 0x5658 | 0x5659) && count == 1 && unit == 4 {
					if let Some(eax) = self.handle_vmware_backdoor() {
						if let Some(buf) = self.kvm.run_io_data_mut(data_offset, 4) {
							buf.copy_from_slice(&eax.to_le_bytes());
						}
						return false;
					}
				}
				if !trace && count == 1 {
					if port == 0x608 && unit == 4 {
						self.sync_acpi_pm_clock();
						let v = self
							.m
							.board
							.hw
							.acpi_pm
							.read_pm_timer(&mut self.m.board.hw.irq);
						if let Some(buf) = self.kvm.run_io_data_mut(data_offset, 4) {
							buf.copy_from_slice(&v.to_le_bytes());
						}
						return false;
					}
					if unit == 1 {
						if port == 0x71 {
							if let Some(reg) = self.cached_cmos_index {
								let fast_val = match reg {
									0x0C => {
										let v = self.m.board.hw.chip.cmos[0x0C];
										self.m.board.hw.chip.cmos[0x0C] = 0;
										Some(v)
									}
									0x00 | 0x02 | 0x04 | 0x06 | 0x07 | 0x08 | 0x09 | 0x0A
									| 0x32 | 0x37 => None,
									r => Some(self.m.board.hw.chip.cmos[(r & 0x7F) as usize]),
								};
								if let Some(v) = fast_val {
									if let Some(buf) = self.kvm.run_io_data_mut(data_offset, 1) {
										buf[0] = v;
									}
									return false;
								}
							}
						}
						let ide_irq_before = self.m.board.hw.ide.is_irq_pending();
						if let Some(v) = self.m.board.hw.ide.read_reg_fast(port) {
							if ide_irq_before
								&& !self.m.board.hw.ide.is_irq_pending()
								&& self.kvm.has_irqchip()
							{
								let ide_irq = self.m.board.hw.ide.irq as u32;
								let _ = self.kvm.irq_line(ide_irq, 0);
								self.last_irq_asserted &= !(1u16 << ide_irq);
							}
							if let Some(buf) = self.kvm.run_io_data_mut(data_offset, 1) {
								buf[0] = v;
							}
							return false;
						}
					}
				}
				if port <= 0x60B && port.saturating_add(unit as u16) > 0x608 {
					self.sync_acpi_pm_clock();
				}
				let total = unit.saturating_mul(count as usize);
				let mut first_val = 0u32;
				let ide_irq_before = self.m.board.hw.ide.is_irq_pending();
				if let Some(buf) = self.kvm.run_io_data_mut(data_offset, total) {
					for (i, chunk) in buf.chunks_mut(unit).enumerate() {
						let v = self.m.board.hw.io_read(port, unit as u8);
						if trace && i == 0 {
							first_val = v;
						}
						let bytes = v.to_le_bytes();
						chunk.copy_from_slice(&bytes[..unit]);
					}
				}
				if ide_irq_before
					&& !self.m.board.hw.ide.is_irq_pending()
					&& self.kvm.has_irqchip()
				{
					let ide_irq = self.m.board.hw.ide.irq as u32;
					let _ = self.kvm.irq_line(ide_irq, 0);
					self.last_irq_asserted &= !(1u16 << ide_irq);
				}
				if trace {
					let rip = self.current_guest_rip();
					self.io_trace_logged += 1;
					eprintln!(
						"[kvm-io-trace] #{} IN port=0x{:x} size={} val=0x{:x} rip=0x{:x}",
						self.io_trace_logged, port, unit, first_val, rip
					);
				}
				if mouse_trace_enabled() && port == 0x60 {
					let mut val = 0u32;
					if let Some(buf) = self.kvm.run_io_data(data_offset, unit) {
						let mut b = [0u8; 4];
						b[..unit].copy_from_slice(buf);
						val = u32::from_le_bytes(b);
					}
					eprintln!(
						"[kvm-mouse-trace] IN port=0x60 val=0x{val:02x} rip=0x{:x}",
						self.current_guest_rip()
					);
				}
				if self.io_trace_enabled && !self.io_trace_dumped_64 && port == 0x64 {
					self.io_trace_dumped_64 = true;
					let rip = self.current_guest_rip();
					let _ = self.sync_kvm_to_cpu();
					let (bytes, len, pa) = self.read_guest_bytes16(rip);
					let mut hex = String::with_capacity(len * 3);
					for b in &bytes[..len] {
						if !hex.is_empty() {
							hex.push(' ');
						}
						hex.push_str(&format!("{b:02x}"));
					}
					eprintln!(
						"[kvm-io-trace] 0x64-rip-bytes rip=0x{rip:x} pa={pa:?} len={len} bytes={hex}"
					);
				}
				false
			}
			KvmExit::IoOut { port, size, count, data_offset } => {
				self.io_exits += 1;
				self.record_io_port(port);
				// Fast-path dummy POST / I/O delay ports without touching device emulation.
				if port == 0x80 || port == 0xED {
					return false;
				}
				if port == KVM_HLE_CB_PORT && !self.bios_cb_traps.is_empty() {
					self.handle_bios_cb_exit();
					return false;
				}
				let unit = (size as usize).clamp(1, 4);
				let max_bytes = (64 * 1024 / unit) * unit;
				let total = unit.saturating_mul(count as usize).min(max_bytes);
				if matches!(port, 0x5658 | 0x5659) && mouse_trace_enabled() {
					eprintln!("[kvm-mouse-trace] IoOut port=0x{port:x} unit={unit} count={count}");
				}
				if matches!(port, 0x5658 | 0x5659) && count == 1 && unit == 4 {
					if self.handle_vmware_backdoor().is_some() {
						return false;
					}
				}
				let trace = self.io_trace_enabled
					&& self.io_trace_logged < 20
					&& matches!(port, 0x608..=0x60B | 0x60 | 0x64 | 0x1f6 | 0x1f7);
				if !trace && unit == 1 && count == 1 {
					if let Some(buf) = self.kvm.run_io_data(data_offset, 1) {
						if port == 0x70 {
							let val = buf[0];
							self.cached_cmos_index = Some(val & 0x7F);
							self.m.board.hw.chip.out8(0x70, val);
							return false;
						}
						if port == 0x71 {
							self.m.board.hw.chip.out8(0x71, buf[0]);
							return false;
						}
						if self.m.board.hw.ide.write_reg_fast(port, buf[0]) {
							return false;
						}
					}
				}
				let mut first_val = 0u32;
				let usb_base = self.m.board.hw.usb_tablet.io_base();
				let usb_irq_before = self.m.board.hw.usb_tablet.is_irq_asserted();
				if let Some(buf) = self.kvm.run_io_data(data_offset, total) {
					for (i, chunk) in buf.chunks(unit).enumerate() {
						let mut b = [0u8; 4];
						b[..unit].copy_from_slice(chunk);
						let v = u32::from_le_bytes(b);
						if trace && i == 0 {
							first_val = v;
						}
						self.m.board.hw.io_write(port, unit as u8, v);
					}
				}
				if usb_irq_before
					&& port >= usb_base
					&& port < usb_base.saturating_add(0x20)
					&& !self.m.board.hw.usb_tablet.is_irq_asserted()
					&& self.kvm.has_irqchip()
				{
					// UHCI INT#A is level-triggered: lower KVM's line as soon as the guest clears USBSTS.
					let usb_irq = self.m.board.hw.usb_tablet.irq as u32;
					let _ = self.kvm.irq_line(usb_irq, 0);
					self.kvm_usb_irq_asserted = false;
				}
				if trace {
					let rip = self.current_guest_rip();
					self.io_trace_logged += 1;
					eprintln!(
						"[kvm-io-trace] #{} OUT port=0x{:x} size={} val=0x{:x} rip=0x{:x}",
						self.io_trace_logged, port, unit, first_val, rip
					);
				}
				false
			}
			KvmExit::MmioRead { phys_addr, len } => {
				self.mmio_exits += 1;
				*self.mmio_page_counts.entry(phys_addr & !0xFFF).or_insert(0) += 1;
				let n = (len as usize).min(8);
				let mut buf = [0u8; 8];
				let _ = self.m.board.hw.read(phys_addr, &mut buf[..n]);
				self.kvm.complete_mmio_read(&buf[..n]);
				false
			}
			KvmExit::MmioWrite { phys_addr, len, data } => {
				self.mmio_exits += 1;
				*self.mmio_page_counts.entry(phys_addr & !0xFFF).or_insert(0) += 1;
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
			KvmExit::Debug { exception, pc, dr6, dr7 } => {
				if let Some((ret_va, is_64bit)) =
					self.m.board.display_resize.in_flight_kvm_ret_va()
				{
					if (dr6 & 1) != 0 || pc == ret_va {
						if let Err(e) = self.sync_kvm_regs_only() {
							eprintln!("[kvm] deferred resize DR0 reg read failed: {e}");
							return false;
						}
						let expected_cr3 = self
							.m
							.board
							.display_resize
							.in_flight_kvm_ret_ctx()
							.map(|(cr3, _, _)| cr3)
							.unwrap_or(0);
						let cr3_ok = expected_cr3 == 0 || self.m.cpu.sys.cr3 == expected_cr3;
						let ctx_ok = self.m.cpu.sys.cpl == 3
							&& (self.m.cpu.mode == vibe_cpu::Mode::Bits64) == is_64bit
							&& cr3_ok;
						if ctx_ok {
							let segs_before = [
								self.m.cpu.seg[0].selector,
								self.m.cpu.seg[1].selector,
								self.m.cpu.seg[2].selector,
								self.m.cpu.seg[3].selector,
							];
							self.m.board.display_resize.callback(
								&mut self.m.cpu,
								&mut self.m.board.hw,
								vibe_dev::display_resize::CB_DISPLAY_RESIZE_RET,
							);
							let segs_changed = [
								self.m.cpu.seg[0].selector,
								self.m.cpu.seg[1].selector,
								self.m.cpu.seg[2].selector,
								self.m.cpu.seg[3].selector,
							] != segs_before;
							let sync_res = if segs_changed {
								self.sync_segs_and_regs_to_kvm()
							} else {
								self.sync_regs_to_kvm_only()
							};
							if let Err(e) = sync_res {
								eprintln!("[kvm] deferred resize DR0 reg write failed: {e}");
							}
							match self.m.board.display_resize.in_flight_kvm_ret_va() {
								Some((next_va, _)) if next_va == ret_va => {}
								_ => {
									let _ = self.kvm.set_hw_exec_breakpoint(None);
									if !self.m.board.display_resize.is_in_flight() {
										self.m.board.display_resize.disarm_all(&mut self.m.board.hw);
									}
									self.vram_force_full = true;
								}
							}
							return false;
						}
						eprintln!(
							"[kvm] deferred resize DR0 hit outside target context (pc=0x{pc:x} cpl={} mode={:?} cr3=0x{:x} exp_cr3=0x{expected_cr3:x} dr6=0x{dr6:x} dr7=0x{dr7:x} exc={exception})",
							self.m.cpu.sys.cpl, self.m.cpu.mode, self.m.cpu.sys.cr3
						);
						return false;
					}
				}
				eprintln!(
					"[kvm] debug exit: exception={exception} pc=0x{pc:x} dr6=0x{dr6:x} dr7=0x{dr7:x}"
				);
				false
			}
			KvmExit::Interrupted => {
				self.interrupted_exits += 1;
				self.service_and_inject_irqs();
				false
			}
			KvmExit::FailEntry { hardware_entry_failure_reason, cpu } => {
				self.other_exits += 1;
				let _ = self.sync_kvm_to_cpu_light();
				let reason_str = crate::kvm_backend::decode_fail_entry_reason(hardware_entry_failure_reason);
				let msg = format!(
					"KVM_EXIT_FAIL_ENTRY cpu={cpu} reason={reason_str} rip=0x{:x} rflags=0x{:x} cr0=0x{:x} cs=0x{:x}(attr=0x{:x}) tr=0x{:x}(attr=0x{:x})",
					self.m.cpu.rip,
					self.m.cpu.rflags,
					self.m.cpu.sys.cr0,
					self.m.cpu.seg[1].selector,
					self.m.cpu.sys.seg_attr[1],
					self.m.cpu.sys.tr.selector,
					self.m.cpu.sys.tr.attr,
				);
				if self.fatal_exit.is_none() {
					eprintln!("[kvm] fatal exit: {msg}");
					self.fatal_exit = Some(msg);
				}
				true
			}
			KvmExit::InternalError { suberror, ndata, data } => {
				self.other_exits += 1;
				let _ = self.sync_kvm_to_cpu_light();
				let sub_name = crate::kvm_backend::decode_internal_error_suberror(suberror);
				let n = (ndata as usize).min(data.len());
				let msg = format!(
					"KVM_EXIT_INTERNAL_ERROR suberror={suberror}({sub_name}) ndata={ndata} data={:x?} rip=0x{:x} rflags=0x{:x} cr0=0x{:x}",
					&data[..n],
					self.m.cpu.rip,
					self.m.cpu.rflags,
					self.m.cpu.sys.cr0,
				);
				if self.fatal_exit.is_none() {
					eprintln!("[kvm] fatal exit: {msg}");
					self.fatal_exit = Some(msg);
				}
				true
			}
			KvmExit::Shutdown => {
				self.other_exits += 1;
				let _ = self.sync_kvm_to_cpu_light();
				let msg = format!(
					"KVM_EXIT_SHUTDOWN (triple fault) rip=0x{:x} rflags=0x{:x} cr0=0x{:x} cs=0x{:x}",
					self.m.cpu.rip,
					self.m.cpu.rflags,
					self.m.cpu.sys.cr0,
					self.m.cpu.seg[1].selector,
				);
				if self.fatal_exit.is_none() {
					eprintln!("[kvm] fatal exit: {msg}");
					self.fatal_exit = Some(msg);
				}
				true
			}
			KvmExit::Other(reason) => {
				self.other_exits += 1;
				let _ = self.sync_kvm_to_cpu_light();
				let msg = format!(
					"KVM exit reason={reason} rip=0x{:x} rflags=0x{:x} cr0=0x{:x}",
					self.m.cpu.rip,
					self.m.cpu.rflags,
					self.m.cpu.sys.cr0,
				);
				if self.fatal_exit.is_none() {
					eprintln!("[kvm] fatal exit: {msg}");
					self.fatal_exit = Some(msg);
				}
				true
			}
		}
	}

	fn run_budget(&mut self, max_exits: u64, deadline: Option<Instant>) -> RunStats {
		let t0 = Instant::now();
		if self.fatal_exit.is_some() {
			if let Some(dl) = deadline {
				let rem = dl.saturating_duration_since(Instant::now());
				if !rem.is_zero() {
					std::thread::sleep(rem.min(Duration::from_millis(10)));
				}
			}
			return RunStats {
				instructions: 0,
				elapsed: t0.elapsed(),
				halted: true,
			};
		}
		struct VcpuTidGuard {
			imm: crate::kvm_backend::KvmImmediateExit,
			gate: Arc<(Mutex<bool>, Condvar)>,
		}
		impl Drop for VcpuTidGuard {
			fn drop(&mut self) {
				let (lock, cv) = &*self.gate;
				let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
				*active = false;
				cv.notify_one();
				self.imm.detach_thread();
			}
		}
		let _imm_guard = VcpuTidGuard {
			imm: self.kvm.immediate_exit_handle(),
			gate: Arc::clone(&self.timer_gate),
		};
		_imm_guard.imm.attach_current_thread();
		{
			let (lock, cv) = &*self.timer_gate;
			let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
			*active = true;
			cv.notify_one();
		}
		self.ensure_memory_slots();
		let mut exits = 0u64;
		let mut rdtsc_cycles = 0u64;
		let mut halted = false;
		let sync_mask = if self.kvm.has_sync_regs() {
			abi::KVM_SYNC_X86_REGS | abi::KVM_SYNC_X86_SREGS
		} else {
			0
		};
		let use_hw_perf = self.perf.has_hw_cycles() || self.perf.has_hw_insns();
		if use_hw_perf {
			self.perf.begin();
		}
		self.service_and_inject_irqs();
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
			let t_enter = if !self.perf.has_hw_cycles() {
				unsafe { std::arch::x86_64::_rdtsc() }
			} else {
				0
			};
			let run_res = self.kvm.run_once();
			let t_exit = if !self.perf.has_hw_cycles() {
				unsafe { std::arch::x86_64::_rdtsc() }
			} else {
				0
			};
			match run_res {
				Ok(exit) => {
					exits += 1;
					let is_idle_or_fatal = matches!(
						exit,
						KvmExit::Hlt
							| KvmExit::Interrupted
							| KvmExit::FailEntry { .. }
							| KvmExit::InternalError { .. }
							| KvmExit::Shutdown
							| KvmExit::Other(_)
					);
					if !self.perf.has_hw_cycles() && !is_idle_or_fatal {
						rdtsc_cycles = rdtsc_cycles.saturating_add(t_exit.wrapping_sub(t_enter));
					}
					let already_serviced = matches!(exit, KvmExit::Hlt | KvmExit::Interrupted);
					let check_clock = already_serviced || (exits & 0x3F) == 0;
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
					if self.m.board.hw.has_pending_hwnd_sync() {
						break;
					}
					if !already_serviced {
						let pending_mask = self.m.board.hw.chip.pic[0].irr as u16
							| ((self.m.board.hw.chip.pic[1].irr as u16) << 8);
						let new_irq_pending = (pending_mask & !self.deferred_irq_mask) != 0
							|| self.m.board.hw.chip.irq_out.raise != 0;
						if new_irq_pending
							|| (self.deferred_irq_mask != 0 && (exits & 0x3F) == 0)
							|| (exits & 0xFF) == 0
						{
							self.service_and_inject_irqs();
						}
					}
				}
				Err(e) => {
					eprintln!("[kvm] KVM_RUN error: {e}");
					if self.fatal_exit.is_none() {
						self.fatal_exit = Some(format!("KVM_RUN error: {e}"));
					}
					halted = true;
					break;
				}
			}
		}
		let (hw_cycles, hw_insns) = if use_hw_perf { self.perf.end() } else { (None, None) };
		let cycles = hw_cycles.unwrap_or(rdtsc_cycles);
		// Never report synthetic RDTSC cycles as guest instructions/MIPS when hardware
		// instruction counters are unavailable.
		let insns = if self.fatal_exit.is_some() {
			0
		} else {
			hw_insns.unwrap_or(0)
		};
		self.guest_cycles = self.guest_cycles.saturating_add(cycles);
		self.guest_insns = self.guest_insns.saturating_add(hw_insns.unwrap_or(0));
		self.cpu_dirty = true;
		RunStats {
			instructions: insns,
			elapsed: t0.elapsed(),
			halted,
		}
	}

	fn run_resize_kvm_until_ret(
		&mut self,
		ret_va: u64,
		is_64bit: bool,
		deadline: Instant,
	) -> Result<(u64, u32, bool), String> {
		struct VcpuTidGuard {
			imm: crate::kvm_backend::KvmImmediateExit,
			gate: Arc<(Mutex<bool>, Condvar)>,
			fast_tick: Arc<AtomicBool>,
		}
		impl Drop for VcpuTidGuard {
			fn drop(&mut self) {
				self.fast_tick.store(false, Ordering::Release);
				let (lock, cv) = &*self.gate;
				let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
				*active = false;
				cv.notify_one();
				self.imm.detach_thread();
			}
		}

		let _imm_guard = VcpuTidGuard {
			imm: self.kvm.immediate_exit_handle(),
			gate: Arc::clone(&self.timer_gate),
			fast_tick: Arc::clone(&self.resize_fast_tick),
		};
		_imm_guard.imm.attach_current_thread();
		self.resize_fast_tick.store(true, Ordering::Release);
		{
			let (lock, cv) = &*self.timer_gate;
			let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
			*active = true;
			cv.notify_one();
		}

		self.ensure_memory_slots();
		self.sync_cpu_to_kvm()?;
		self.kvm.set_hw_exec_breakpoint(Some(ret_va))?;
		self.m.board.display_resize.unpatch_ret_for_kvm(&mut self.m.board.hw);
		self.service_and_inject_irqs();

		let trace_resize = std::env::var_os("VIBE_RESIZE_TRACE").is_some();
		let before_mmio_pages = trace_resize.then(|| self.mmio_page_counts.clone());
		let before_trace = trace_resize.then(|| {
			(
				self.snapshot_io_port_counts(),
				self.mmio_exits,
				self.hlt_exits,
				self.interrupted_exits,
			)
		});
		let mut run_once_ns = 0u128;
		let mut handle_exit_ns = 0u128;
		let mut ret_cb_ns = 0u128;
		let mut exits = 0u64;
		let mut ret_hits = 0u32;
		let mut halted = false;
		let mut loop_err: Option<String> = None;
		let sync_mask = if self.kvm.has_sync_regs() {
			abi::KVM_SYNC_X86_REGS | abi::KVM_SYNC_X86_SREGS
		} else {
			0
		};

		loop {
			if (exits & 0x3F) == 0 && Instant::now() >= deadline {
				break;
			}
			if sync_mask != 0 {
				self.kvm.set_sync_valid_regs(sync_mask);
			}
			let t_run = trace_resize.then(Instant::now);
			let run_res = self.kvm.run_once();
			if let Some(t) = t_run {
				run_once_ns = run_once_ns.saturating_add(t.elapsed().as_nanos());
			}
			match run_res {
				Ok(KvmExit::Debug { pc, dr6, dr7, exception }) => {
					exits += 1;
					if (dr6 & 1) != 0 || pc == ret_va {
						if let Err(e) = self.sync_kvm_regs_only() {
							loop_err = Some(e);
							break;
						}
						let expected_cr3 = self
							.m
							.board
							.display_resize
							.in_flight_kvm_ret_ctx()
							.map(|(cr3, _, _)| cr3)
							.unwrap_or(0);
						let cr3_ok = expected_cr3 == 0 || self.m.cpu.sys.cr3 == expected_cr3;
						let ctx_ok = self.m.cpu.sys.cpl == 3
							&& (self.m.cpu.mode == vibe_cpu::Mode::Bits64) == is_64bit
							&& cr3_ok;
						if !ctx_ok {
							eprintln!(
								"[kvm] resize DR0 hit outside target context (pc=0x{pc:x} cpl={} mode={:?} cr3=0x{:x} exp_cr3=0x{expected_cr3:x} dr6=0x{dr6:x} dr7=0x{dr7:x} exc={exception})",
								self.m.cpu.sys.cpl, self.m.cpu.mode, self.m.cpu.sys.cr3
							);
							break;
						}
						ret_hits += 1;
						let segs_before = [
							self.m.cpu.seg[0].selector,
							self.m.cpu.seg[1].selector,
							self.m.cpu.seg[2].selector,
							self.m.cpu.seg[3].selector,
						];
						let t_cb = trace_resize.then(Instant::now);
						self.m.board.display_resize.callback(
							&mut self.m.cpu,
							&mut self.m.board.hw,
							vibe_dev::display_resize::CB_DISPLAY_RESIZE_RET,
						);
						if let Some(t) = t_cb {
							ret_cb_ns = ret_cb_ns.saturating_add(t.elapsed().as_nanos());
						}
						let segs_changed = [
							self.m.cpu.seg[0].selector,
							self.m.cpu.seg[1].selector,
							self.m.cpu.seg[2].selector,
							self.m.cpu.seg[3].selector,
						] != segs_before;
						let sync_res = if segs_changed {
							self.sync_segs_and_regs_to_kvm()
						} else {
							self.sync_regs_to_kvm_only()
						};
						if let Err(e) = sync_res {
							loop_err = Some(e);
							break;
						}
						match self.m.board.display_resize.in_flight_kvm_ret_va() {
							Some((next_va, _)) if next_va == ret_va => {}
							_ => break,
						}
					} else {
						eprintln!(
							"[kvm] resize unexpected debug exit: exception={exception} pc=0x{pc:x} dr6=0x{dr6:x} dr7=0x{dr7:x}"
						);
						break;
					}
				}
				Ok(exit) => {
					exits += 1;
					let already_serviced = matches!(exit, KvmExit::Hlt | KvmExit::Interrupted);
					let check_clock = already_serviced || (exits & 0x3F) == 0;
					let t_ex = trace_resize.then(Instant::now);
					let did_halt = self.handle_exit(exit);
					if let Some(t) = t_ex {
						handle_exit_ns = handle_exit_ns.saturating_add(t.elapsed().as_nanos());
					}
					if did_halt {
						halted = true;
						break;
					}
					if check_clock && Instant::now() >= deadline {
						break;
					}
					if !already_serviced {
						let pending_mask = self.m.board.hw.chip.pic[0].irr as u16
							| ((self.m.board.hw.chip.pic[1].irr as u16) << 8);
						let new_irq_pending = (pending_mask & !self.deferred_irq_mask) != 0
							|| self.m.board.hw.chip.irq_out.raise != 0;
						if new_irq_pending
							|| (self.deferred_irq_mask != 0 && (exits & 0x3F) == 0)
							|| (exits & 0xFF) == 0
						{
							self.service_and_inject_irqs();
						}
					}
				}
				Err(e) => {
					eprintln!("[kvm] resize KVM_RUN error: {e}");
					halted = true;
					break;
				}
			}
		}

		let still_in_flight = self.m.board.display_resize.in_flight_kvm_ret_va().is_some();
		if loop_err.is_some() {
			// Falling back to the interpreter: drop DR0 and re-arm FE 38 C2 so the
			// interpreter catches the return trap instead of running unpatched bytes.
			let _ = self.kvm.set_hw_exec_breakpoint(None);
			self.m.board.display_resize.repatch_ret_after_kvm(&mut self.m.board.hw);
		} else if !still_in_flight {
			let _ = self.kvm.set_hw_exec_breakpoint(None);
		}
		let _ = self.sync_kvm_to_cpu();
		self.cpu_dirty = false;
		if let Some((before_ports, b_mmio, b_hlt, b_intr)) = before_trace {
			let after_ports = self.snapshot_io_port_counts();
			let breakdown = format_resize_exit_delta(
				&before_ports,
				&after_ports,
				self.mmio_exits.saturating_sub(b_mmio),
				self.hlt_exits.saturating_sub(b_hlt),
				self.interrupted_exits.saturating_sub(b_intr),
			);
			let mut mmio_top: Vec<(u64, u64)> = before_mmio_pages
				.map(|bm| {
					self.mmio_page_counts
						.iter()
						.filter_map(|(&page, &cnt)| {
							let d = cnt.saturating_sub(bm.get(&page).copied().unwrap_or(0));
							(d > 0).then_some((page, d))
						})
						.collect()
				})
				.unwrap_or_default();
			mmio_top.sort_by(|a, b| b.1.cmp(&a.1));
			let mmio_str = mmio_top
				.iter()
				.take(6)
				.map(|(p, d)| format!("0x{p:x}:{d}"))
				.collect::<Vec<_>>()
				.join(",");
			let run_once_ms = run_once_ns as f64 / 1_000_000.0;
			let handle_exit_ms = handle_exit_ns as f64 / 1_000_000.0;
			let ret_cb_ms = ret_cb_ns as f64 / 1_000_000.0;
			eprintln!(
				"[resize-trace] kvm_until_ret va=0x{ret_va:x} exits={exits} ret_hits={ret_hits} halted={halted} rip=0x{:x} run_once_ms={run_once_ms:.2} handle_exit_ms={handle_exit_ms:.2} ret_cb_ms={ret_cb_ms:.2} {breakdown} mmio_pages=[{mmio_str}]",
				self.m.cpu.rip
			);
		}
		if let Some(e) = loop_err {
			return Err(e);
		}
		Ok((exits, ret_hits, halted))
	}

	fn run_resize_kvm_until_entry(
		&mut self,
		entry_vas: &[u64],
		is_64bit: bool,
		deadline: Instant,
	) -> Result<(u64, u32, bool), String> {
		struct VcpuTidGuard {
			imm: crate::kvm_backend::KvmImmediateExit,
			gate: Arc<(Mutex<bool>, Condvar)>,
			fast_tick: Arc<AtomicBool>,
		}
		impl Drop for VcpuTidGuard {
			fn drop(&mut self) {
				self.fast_tick.store(false, Ordering::Release);
				let (lock, cv) = &*self.gate;
				let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
				*active = false;
				cv.notify_one();
				self.imm.detach_thread();
			}
		}

		let _imm_guard = VcpuTidGuard {
			imm: self.kvm.immediate_exit_handle(),
			gate: Arc::clone(&self.timer_gate),
			fast_tick: Arc::clone(&self.resize_fast_tick),
		};
		_imm_guard.imm.attach_current_thread();
		self.resize_fast_tick.store(true, Ordering::Release);
		{
			let (lock, cv) = &*self.timer_gate;
			let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
			*active = true;
			cv.notify_one();
		}

		self.ensure_memory_slots();
		self.sync_cpu_to_kvm()?;
		self.kvm.set_hw_exec_breakpoints(entry_vas)?;
		self.m.board.display_resize.unpatch_entries_for_kvm(&mut self.m.board.hw);
		self.service_and_inject_irqs();

		let trace_resize = std::env::var_os("VIBE_RESIZE_TRACE").is_some();
		let before_trace = trace_resize.then(|| {
			(
				self.snapshot_io_port_counts(),
				self.mmio_exits,
				self.hlt_exits,
				self.interrupted_exits,
			)
		});
		let mut exits = 0u64;
		let mut entry_hits = 0u32;
		let mut halted = false;
		let mut loop_err: Option<String> = None;
		let sync_mask = if self.kvm.has_sync_regs() {
			abi::KVM_SYNC_X86_REGS | abi::KVM_SYNC_X86_SREGS
		} else {
			0
		};

		loop {
			if (exits & 0x3F) == 0 && Instant::now() >= deadline {
				break;
			}
			if sync_mask != 0 {
				self.kvm.set_sync_valid_regs(sync_mask);
			}
			match self.kvm.run_once() {
				Ok(KvmExit::Debug { pc, dr6, dr7, exception }) => {
					exits += 1;
					let matched = (dr6 & 0xF) != 0 || entry_vas.contains(&pc);
					if matched {
						if let Err(e) = self.sync_kvm_to_cpu() {
							loop_err = Some(e);
							break;
						}
						let ctx_ok = self.m.cpu.sys.cpl == 3
							&& (self.m.cpu.mode == vibe_cpu::Mode::Bits64) == is_64bit;
						if !ctx_ok {
							eprintln!(
								"[kvm] resize entry DR hit outside target context (pc=0x{pc:x} cpl={} mode={:?} dr6=0x{dr6:x} dr7=0x{dr7:x} exc={exception})",
								self.m.cpu.sys.cpl, self.m.cpu.mode
							);
							break;
						}
						entry_hits += 1;
						// on_entry_trap computes trap_va = cpu.rip - 3 assuming the 3-byte
						// FE 38 C1 trap executed; DR0..DR3 exits BEFORE execution (rip == pc).
						// Advance cpu.rip (not linear pc) so 16-bit PM (cs.base != 0, Win3.1) stays valid.
						self.m.cpu.rip = self.m.cpu.rip.wrapping_add(3);
						self.m.board.display_resize.callback(
							&mut self.m.cpu,
							&mut self.m.board.hw,
							vibe_dev::display_resize::CB_DISPLAY_RESIZE,
						);
						if let Err(e) = self.sync_cpu_to_kvm() {
							loop_err = Some(e);
							break;
						}
						break;
					} else {
						eprintln!(
							"[kvm] resize entry unexpected debug exit: exception={exception} pc=0x{pc:x} dr6=0x{dr6:x} dr7=0x{dr7:x}"
						);
						break;
					}
				}
				Ok(exit) => {
					exits += 1;
					let check_clock =
						matches!(exit, KvmExit::Hlt | KvmExit::Interrupted) || (exits & 0x3F) == 0;
					if self.handle_exit(exit) {
						halted = true;
						break;
					}
					if check_clock && Instant::now() >= deadline {
						break;
					}
					let irq_pending = self.m.board.hw.chip.pic[0].irr != 0
						|| self.m.board.hw.chip.pic[1].irr != 0
						|| self.m.board.hw.chip.irq_out.raise != 0;
					if check_clock || irq_pending {
						self.service_and_inject_irqs();
					}
				}
				Err(e) => {
					eprintln!("[kvm] resize entry KVM_RUN error: {e}");
					halted = true;
					break;
				}
			}
		}

		let _ = self.kvm.set_hw_exec_breakpoints(&[]);
		if entry_hits == 0 {
			self.m.board.display_resize.repatch_entries_after_kvm(&mut self.m.board.hw);
		}
		if loop_err.is_none() {
			if let Err(e) = self.sync_kvm_to_cpu() {
				loop_err = Some(e);
			}
		}
		self.cpu_dirty = false;
		if let Some((before_ports, b_mmio, b_hlt, b_intr)) = before_trace {
			let after_ports = self.snapshot_io_port_counts();
			let breakdown = format_resize_exit_delta(
				&before_ports,
				&after_ports,
				self.mmio_exits.saturating_sub(b_mmio),
				self.hlt_exits.saturating_sub(b_hlt),
				self.interrupted_exits.saturating_sub(b_intr),
			);
			eprintln!(
				"[resize-trace] kvm_until_entry vas={entry_vas:x?} exits={exits} entry_hits={entry_hits} halted={halted} rip=0x{:x} {breakdown}",
				self.m.cpu.rip
			);
		}
		if let Some(e) = loop_err {
			return Err(e);
		}
		Ok((exits, entry_hits, halted))
	}

	fn screen_dimensions(&self) -> (u32, u32) {
		let hw = &self.m.board.hw;
		if hw.svga.is_enabled() {
			(hw.svga.xres.max(1), hw.svga.yres.max(1))
		} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
			(hw.vga.width as u32, hw.vga.height as u32)
		} else {
			let w = (hw.vga.text_cols as u32 * 8).max(640);
			let h = (hw.vga.text_rows as u32 * 16).max(400);
			(w, h)
		}
	}

	/// Enables or disables legacy `guest_windows::detect` and NT cursor RAM scans
	/// (skipping unsupported guests such as WinCE, ReactOS, NT 3.1/3.51, and DOS/BSD/Linux).
	pub fn set_legacy_root_scan_enabled(&mut self, enabled: bool) {
		self.legacy_root_scan_enabled = enabled;
		let skip_wince = is_wince_guest(&self.m);
		let skip_legacy = !enabled || skip_wince;
		self.m.mouse_engine.set_skip_nt_cursor_scan(skip_legacy);
		// Keep full-RAM scan enabled for NT 3.1 (WinNt31Gpsi) even when guest_windows::detect is skipped.
		self.guest_mouse_sync.set_skip_full_scan(skip_wince);
		self.guest_mouse_sync.set_disabled(skip_wince);
	}

	fn reset_cursor_tracking(&mut self) {
		self.guest_mouse_sync = GuestKernelMouseSync::default();
		let skip_wince = is_wince_guest(&self.m);
		let skip_legacy = skip_wince || !self.legacy_root_scan_enabled;
		self.m.mouse_engine.set_skip_nt_cursor_scan(skip_legacy);
		self.guest_mouse_sync.set_skip_full_scan(skip_wince);
		self.guest_mouse_sync.set_disabled(skip_wince);
		self.modern_mouse_sync = ModernMouseSync::new();
		self.windows_root = None;
		self.last_root_scan = None;
		self.legacy_root_scan_misses = 0;
		self.last_cursor_poll = None;
		self.last_cursor_shape = None;
		self.last_buttons = 0;
	}

	/// Polls guest cursor suppression (modern CURSOR+ACON blanking and legacy NT queue hiding)
	/// and caches the current guest cursor shape for `cursor_name()`.
	fn poll_guest_cursor_suppression(&mut self) {
		if !self.host_cursor_active {
			return;
		}
		if !self.m.host_dom_cursor_active() {
			self.m.set_host_dom_cursor_active(true, self.windows_root.as_ref());
		}
		if !self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode() {
			return;
		}
		let (sw, sh) = self.screen_dimensions();
		if self.guest_mouse_sync.target().is_none() {
			let _ = self.guest_mouse_sync.detect(&self.m.board.hw.ram, sw, sh);
		}
		let was_suppressed = self.m.is_guest_cursor_suppressed();
		if let Some(target) = self.guest_mouse_sync.target() {
			if target.kind == GuestKernelMouseKind::Win16User {
				self.m.poll_win16_cursor(target.addr);
				if !was_suppressed && self.m.is_guest_cursor_suppressed() {
					self.needs_cursor_erase_nudge = true;
				}
				if !self.m.cpu.sys.protected() {
					self.maybe_nudge_erase_baked_cursor(sw, sh);
					return;
				}
			}
		}
		if !self.m.cpu.sys.protected() || !self.m.cpu.sys.paging() {
			self.maybe_nudge_erase_baked_cursor(sw, sh);
			return;
		}
		let now = Instant::now();
		if self.last_cursor_poll.is_some_and(|t| now.duration_since(t) < Duration::from_millis(16)) {
			return;
		}
		let (w_i32, h_i32) = (sw as i32, sh as i32);
		if let Some(root) = self.windows_root {
			let resized = root.width != w_i32 || root.height != h_i32;
			if resized || !guest_windows::validate(&self.m.board.hw.ram, &root) {
				self.windows_root = None;
				// Defer rescanning on resize instead of running a synchronous full-RAM detect inside render().
				self.last_root_scan = if resized { Some(now) } else { None };
			}
		}
		let skip_legacy_root_scan = !self.legacy_root_scan_enabled
			|| self.m.cpu.sys.long_mode()
			|| self.m.mouse_engine.modern_cursor.is_located();
		let scan_backoff = if !self.m.is_guest_cursor_suppressed() && self.legacy_root_scan_misses < 3 {
			Duration::from_secs(2)
		} else {
			Duration::from_secs(15)
		};
		if !skip_legacy_root_scan
			&& self.windows_root.is_none()
			&& self.last_root_scan.map_or(true, |t| now.duration_since(t) >= scan_backoff)
		{
			self.last_root_scan = Some(Instant::now());
			if let Some(root) = guest_windows::detect(&self.m.board.hw.ram, w_i32, h_i32, false) {
				self.windows_root = Some(root);
				self.legacy_root_scan_misses = 0;
				self.m.set_host_dom_cursor_active(self.host_cursor_active, self.windows_root.as_ref());
			} else {
				self.legacy_root_scan_misses = self.legacy_root_scan_misses.saturating_add(1);
			}
		}
		let allow_cursor_suppress_poll = self.legacy_root_scan_enabled
			|| self.windows_root.is_some()
			|| self.m.mouse_engine.router.wince_mode()
			|| self.m.mouse_engine.winnt31_cursor.is_suppressed()
			|| self.m.mouse_engine.winnt35_cursor.is_suppressed()
			|| self.m.mouse_engine.modern_cursor.is_located()
			|| self.guest_mouse_sync.target().is_some_and(|t| {
				matches!(
					t.kind,
					GuestKernelMouseKind::WinNt31Gpsi | GuestKernelMouseKind::WinNt4User
				)
			});
		if allow_cursor_suppress_poll {
			let was_suppressed = self.m.is_guest_cursor_suppressed();
			let cr3 = self.m.cpu.sys.cr3 as u32;
			let pae = (self.m.cpu.sys.cr4 & 0x20) != 0;
			if let Some(shape) = self.m.mouse_engine.poll_cursor_suppression_ram(
				&mut self.m.board.hw.ram,
				self.windows_root.as_ref(),
				cr3,
				pae,
			) {
				if shape.name.is_some() || self.last_cursor_shape.is_none() {
					self.last_cursor_shape = Some(shape);
				}
			}
			if !was_suppressed && self.m.is_guest_cursor_suppressed() {
				self.needs_cursor_erase_nudge = true;
			}
		}
		self.maybe_nudge_erase_baked_cursor(sw, sh);
		self.last_cursor_poll = Some(Instant::now());
	}

	/// Nudges the guest pointer by 1 pixel once after snapshot restore/cursor blanking so
	/// DISPLAY.DRV / win32k erases any stale software cursor baked into the restored framebuffer.
	fn maybe_nudge_erase_baked_cursor(&mut self, sw: u32, sh: u32) {
		if !self.needs_cursor_erase_nudge || !self.host_cursor_active {
			return;
		}
		if !self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode() {
			return;
		}
		if self.last_mouse.is_some() {
			self.needs_cursor_erase_nudge = false;
			return;
		}
		let cursor_blanked = self.m.is_guest_cursor_suppressed();
		let transport = self.m.mouse_transport();
		let has_abs_transport = transport.is_absolute();
		// Keep armed until cursor suppression activates or an absolute transport exists.
		// Never inject boot-time corner mouse_abs packets on unblanked Ps2Aux guests
		// (e.g. WinCE): with last_x == None this emits homing + corner bursts into kbd_queue.
		if !cursor_blanked && !has_abs_transport {
			return;
		}
		self.needs_cursor_erase_nudge = false;
		let saved_last = self.last_mouse;
		if cursor_blanked {
			self.m.nudge_erase_baked_cursor();
		} else {
			// Guest cursor sprite is not blanked (e.g. ReactOS): park at bottom-right
			// corner so no phantom arrow sits in the dead center of the desktop.
			self.mouse_abs((sw.saturating_sub(1)) as i32, (sh.saturating_sub(1)) as i32, 0);
		}
		self.last_mouse = saved_last;
	}
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const KVM_WAKE_CTRL_BREAK: u8 = 0x9D;

/// Returns a single wake scancode for nudging an idle Windows desktop out of
/// NtUserGetMessage during display resize. Emits only Left Ctrl break (0x9D),
/// never make (0x1D), so exiting the resize loop early cannot leave Left Ctrl
/// stuck down in the guest (which turns typed text into Ctrl+<key> and clicks
/// into Ctrl+Click).
fn next_kvm_resize_wake_scancode(wake_sent: bool, kbd_queue_len: usize) -> Option<u8> {
	if !wake_sent && kbd_queue_len == 0 {
		Some(KVM_WAKE_CTRL_BREAK)
	} else {
		None
	}
}

impl Engine for KvmEngine {
	fn name(&self) -> &'static str {
		"kvm"
	}

	fn run(&mut self, n: u64) -> RunStats {
		if self.needs_cursor_erase_nudge && self.host_cursor_active {
			self.poll_guest_cursor_suppression();
		}
		let budget = (n / 1000).clamp(1, 50_000);
		self.run_budget(budget, None)
	}

	fn run_until(&mut self, deadline: Instant) -> RunStats {
		if self.needs_cursor_erase_nudge && self.host_cursor_active {
			self.poll_guest_cursor_suppression();
		}
		self.run_budget(u64::MAX, Some(deadline))
	}

	fn key(&mut self, scancode: u8) {
		self.m.key(scancode);
		self.kvm.immediate_exit_handle().request();
	}

	fn mouse_rel(&mut self, dx: i32, dy: i32, buttons: u8) {
		let btn = buttons & 7;
		self.drag_fast_tick.store(btn != 0, Ordering::Release);
		let tr = self.m.mouse_move_rel(dx as f64, dy as f64, buttons);
		if self.m.board.hw.usb_tablet.is_active() {
			self.m.board.hw.tick_usb_frame();
			self.m.board.hw.service();
		}
		if mouse_trace_enabled() {
			let c = &self.m.board.hw.chip;
			eprintln!(
				"[kvm-mouse-trace] rel dx={dx} dy={dy} btn={buttons} tr={tr:?} kbd_cmd=0x{:02x} aux_en={} aux_rep={} usb_active={} pic1_irr=0x{:02x}",
				c.kbd_command,
				c.aux_enabled(),
				c.aux_reporting(),
				self.m.board.hw.usb_tablet.is_active(),
				c.pic[1].irr,
			);
		}
		self.kvm.immediate_exit_handle().request();
	}

	fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8) {
		if self.host_cursor_active && !self.m.host_dom_cursor_active() {
			self.m.set_host_dom_cursor_active(true, self.windows_root.as_ref());
		}
		if self.last_cursor_poll.is_none() {
			self.poll_guest_cursor_suppression();
		}
		let (sw, sh) = self.screen_dimensions();
		let cx = x.clamp(0, (sw - 1) as i32);
		let cy = y.clamp(0, (sh - 1) as i32);
		let btn = buttons & 7;
		self.drag_fast_tick.store(btn != 0, Ordering::Release);
		let btn_changed = btn != self.last_buttons;
		self.last_mouse = Some((cx, cy));
		self.last_buttons = btn;

		let transport = self.m.mouse_transport();
		if matches!(transport, MouseTransport::Win32kHle | MouseTransport::VBoxVmmDev | MouseTransport::VmMouse | MouseTransport::UsbTablet) {
			let tr = self.m.mouse_move_abs(cx as f64, cy as f64, btn);
			if self.m.board.hw.usb_tablet.is_active() {
				self.m.board.hw.tick_usb_frame();
				self.m.board.hw.service();
			}
			if mouse_trace_enabled() {
				let c = &self.m.board.hw.chip;
				eprintln!(
					"[kvm-mouse-trace] abs x={cx} y={cy} btn={btn} tr={tr:?} kbd_cmd=0x{:02x} aux_en={} aux_rep={} usb_active={} pic1_irr=0x{:02x}",
					c.kbd_command,
					c.aux_enabled(),
					c.aux_reporting(),
					self.m.board.hw.usb_tablet.is_active(),
					c.pic[1].irr,
				);
			}
			self.kvm.immediate_exit_handle().request();
			return;
		}

		if !self.m.mouse_engine.router.wince_mode()
			&& (self.m.board.hw.svga.is_enabled() || !self.m.board.hw.vga.is_text_mode())
		{
			let pair_hint = self.m.mouse_engine.modern_cursor.pair_pa().map(|pa| {
				(pa, self.m.mouse_engine.modern_cursor.ptr_bytes())
			});
			let modern_action = {
				let hw = &mut self.m.board.hw;
				self.modern_mouse_sync.sync_move(
					&mut hw.ram,
					&mut hw.irq,
					hw.now_ns,
					&mut hw.usb_tablet,
					&mut hw.vmm_dev,
					cx as f64,
					cy as f64,
					sw,
					sh,
					btn,
					0.0,
					pair_hint,
				)
			};
			match modern_action {
				ModernSyncAction::VmmDevAbsolute { .. } => {
					if btn_changed && self.m.board.hw.chip.aux_reporting() {
						self.m.board.hw.chip.push_mouse(0, 0, btn);
					}
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					self.m.board.hw.service();
					self.m.cpu.sys.halted = false;
					self.kvm.immediate_exit_handle().request();
					return;
				}
				ModernSyncAction::UsbTabletAbsolute { .. } => {
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					self.m.board.hw.tick_usb_frame();
					self.m.board.hw.service();
					self.m.cpu.sys.halted = false;
					self.kvm.immediate_exit_handle().request();
					return;
				}
				ModernSyncAction::DirectRamWithNudge { dx, dy } => {
					if dx != 0 || dy != 0 || btn_changed {
						self.m.mouse_move_rel(dx as f64, dy as f64, btn);
					}
					self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
					if mouse_trace_enabled() {
						eprintln!("[kvm-mouse-trace] modern-sync abs x={cx} y={cy} btn={btn} nudge=({dx},{dy})");
					}
					self.kvm.immediate_exit_handle().request();
					return;
				}
				ModernSyncAction::Fallback => {}
			}

			let skip_legacy_sync = self.m.cpu.sys.long_mode()
				|| (self.m.board.hw.ram.len() >= 1024 * 1024 * 1024
					&& !self.guest_mouse_sync.detect(&self.m.board.hw.ram, sw, sh));
			if !skip_legacy_sync {
				match self.guest_mouse_sync.apply(&mut self.m.board.hw.ram, cx, cy, sw, sh) {
					SyncAction::SyncedWithNudge { dx, dy } => {
						if dx != 0 || dy != 0 || btn_changed {
							self.m.mouse_move_rel(dx as f64, dy as f64, btn);
						}
						self.m.mouse_engine.router.set_last_pos(cx as f64, cy as f64);
						if mouse_trace_enabled() {
							eprintln!("[kvm-mouse-trace] guest-sync abs x={cx} y={cy} btn={btn} nudge=({dx},{dy})");
						}
						self.kvm.immediate_exit_handle().request();
						return;
					}
					SyncAction::Fallback => {}
				}
			}
		}

		let tr = self.m.mouse_move_abs(cx as f64, cy as f64, btn);
		if mouse_trace_enabled() {
			let c = &self.m.board.hw.chip;
			eprintln!(
				"[kvm-mouse-trace] abs x={cx} y={cy} btn={btn} tr={tr:?} kbd_cmd=0x{:02x} aux_en={} aux_rep={} usb_active={} pic1_irr=0x{:02x}",
				c.kbd_command,
				c.aux_enabled(),
				c.aux_reporting(),
				self.m.board.hw.usb_tablet.is_active(),
				c.pic[1].irr,
			);
		}
		self.kvm.immediate_exit_handle().request();
	}

	fn mouse_wheel(&mut self, notches: i32) {
		self.m.mouse_wheel(notches);
		self.kvm.immediate_exit_handle().request();
	}

	fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		self.poll_guest_cursor_suppression();
		if self.mapped_vram.is_some() && self.m.board.hw.svga.is_active_for_render() {
			if self.vram_force_full || !self.vram_dirty_log {
				if self.vram_dirty_log {
					let _ = self.kvm.get_dirty_log(1, &mut self.vram_dirty_bitmap);
				}
				let svga = &mut self.m.board.hw.svga;
				svga.dirty = true;
				svga.dirty_y0 = 0;
				svga.dirty_y1 = svga.yres;
				self.vram_force_full = false;
			} else if self.kvm.get_dirty_log(1, &mut self.vram_dirty_bitmap).is_ok() {
				self.vram_dirty_log_errors = 0;
				let (yres, stride, base_off, was_dirty, prev_y0, prev_y1) = {
					let svga = &self.m.board.hw.svga;
					let bpp_bytes = (svga.bpp.max(8) / 8) as usize;
					let stride = (svga.virt_width.max(svga.xres) as usize * bpp_bytes).max(1);
					let base_off = (svga.y_offset as usize) * stride
						+ (svga.x_offset as usize) * bpp_bytes;
					(svga.yres, stride, base_off, svga.dirty, svga.dirty_y0, svga.dirty_y1)
				};
				let spans = collect_dirty_vram_row_spans(
					&self.vram_dirty_bitmap,
					yres,
					stride,
					base_off,
				);
				if spans.len() > 1 && !was_dirty {
					let mut res = (0, 0);
					for &(y0, y1) in &spans {
						let svga = &mut self.m.board.hw.svga;
						svga.dirty = true;
						svga.dirty_y0 = y0;
						svga.dirty_y1 = y1;
						res = self.m.render(out);
					}
					return res;
				} else if let Some(&(first_y0, _)) = spans.first() {
					let last_y1 = spans.last().map(|s| s.1).unwrap_or(first_y0);
					let y0 = if was_dirty { prev_y0.min(first_y0) } else { first_y0 };
					let y1 = if was_dirty { prev_y1.max(last_y1) } else { last_y1 };
					let svga = &mut self.m.board.hw.svga;
					svga.dirty = true;
					svga.dirty_y0 = y0;
					svga.dirty_y1 = y1;
				}
			} else {
				self.vram_dirty_log_errors = self.vram_dirty_log_errors.saturating_add(1);
				if self.vram_dirty_log_errors >= 3 {
					self.vram_dirty_log = false;
				}
				let svga = &mut self.m.board.hw.svga;
				svga.dirty = true;
				svga.dirty_y0 = 0;
				svga.dirty_y1 = svga.yres;
			}
		}
		self.m.render(out)
	}

	fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		if self.cpu_dirty {
			let _ = self.sync_kvm_to_cpu();
			self.cpu_dirty = false;
		}
		let aligned = self.m.request_display_resize(width, height);
		if self.m.board.display_resize.is_active() {
			if self
				.m
				.board
				.display_resize
				.armed_entry_kvm_vas()
				.is_some_and(|(vas, is_64)| is_win2k_resize_target(&vas, is_64))
			{
				self.m.board.display_resize.disarm_all(&mut self.m.board.hw);
				let svga = &self.m.board.hw.svga;
				eprintln!(
					"[kvm] display resize skipped for Win2000 (NT 5.0) to avoid 0x80066B8E BSOD; staying at {}x{}",
					svga.xres, svga.yres
				);
				return (svga.xres, svga.yres);
			}
			const DISCOVER_SLICE_INSNS: u64 = 4_000;
			const SLICE_INSNS: u64 = 250_000;
			const MAX_RESIZE_INSNS: u64 = 120_000_000;
			const MAX_RESIZE_TIME: Duration = Duration::from_millis(2000);
			const SHELL_STEP_WALL_TIMEOUT: Duration = Duration::from_millis(250);
			const MAX_CPL0_STUCK_TIME: Duration = Duration::from_millis(350);
			const SHELL_STEP_TIMEOUT_INSNS_COMPAT: u64 = 25_000_000;
			const IN_FLIGHT_TIMEOUT_INSNS_COMPAT: u64 = 4_000_000_000;
			const KVM_ENTRY_SLICE: Duration = Duration::from_millis(50);
			const MAX_KVM_ENTRY_MISSES: u32 = 4;
			const MAX_KVM_ENTRY_ATTEMPTS: u32 = 8;
			let t0 = Instant::now();
			let deadline = t0 + MAX_RESIZE_TIME;
			let mut executed = 0u64;
			let mut kvm_exits = 0u64;
			let mut kvm_entry_hits = 0u32;
			let mut kvm_entry_attempts = 0u32;
			let mut kvm_entry_misses = 0u32;
			let mut kvm_ret_hits = 0u32;
			let mut used_kvm = false;
			let mut kvm_failed = false;
			let mut kvm_wake_sent = false;
			let mut step_ret_va: Option<u64> = None;
			let mut step_started_at = t0;
			let mut shell_step_timeout_sent = false;
			let mut cpl0_stuck_since: Option<Instant> = None;
			let mut aborted_in_flight = false;

			while self.m.board.display_resize.is_active() && Instant::now() < deadline {
				if let Some((ret_va, is_64bit)) =
					self.m.board.display_resize.in_flight_kvm_ret_va()
				{
					cpl0_stuck_since = None;
					if step_ret_va != Some(ret_va) {
						step_ret_va = Some(ret_va);
						step_started_at = Instant::now();
						shell_step_timeout_sent = false;
					}
					if !kvm_failed {
						let call_deadline = if !shell_step_timeout_sent {
							(step_started_at + SHELL_STEP_WALL_TIMEOUT).min(deadline)
						} else {
							deadline
						};
						match self.run_resize_kvm_until_ret(ret_va, is_64bit, call_deadline) {
							Ok((exits, hits, halted)) => {
								used_kvm = true;
								kvm_exits = kvm_exits.saturating_add(exits);
								kvm_ret_hits = kvm_ret_hits.saturating_add(hits);
								if hits > 0 {
									step_started_at = Instant::now();
									shell_step_timeout_sent = false;
								}
								if halted {
									break;
								}
								if hits == 0
									&& !shell_step_timeout_sent
									&& self.m.board.display_resize.is_in_flight()
									&& step_started_at.elapsed() >= SHELL_STEP_WALL_TIMEOUT
								{
									shell_step_timeout_sent = true;
									// Matches SHELL_STEP_TIMEOUT_INSTRS (25M) in display_resize.rs:
									// aborts ShellRealign immediately at 250 ms while giving
									// ChangeDisplay the full 2 s call deadline.
									self.m.board.display_resize.poll(
										&self.m.cpu,
										&mut self.m.board.hw,
										SHELL_STEP_TIMEOUT_INSNS_COMPAT,
									);
									if !self.m.board.display_resize.is_active() {
										aborted_in_flight = true;
										let _ = self.kvm.set_hw_exec_breakpoint(None);
										break;
									}
								}
								continue;
							}
							Err(e) => {
								eprintln!("[kvm] resize DR0 run failed, falling back to interpreter: {e}");
								kvm_failed = true;
							}
						}
					}
				}
				if !self.m.board.display_resize.is_in_flight() {
					if self.m.cpu.sys.cpl == 0 {
						let since = *cpl0_stuck_since.get_or_insert_with(Instant::now);
						if since.elapsed() >= MAX_CPL0_STUCK_TIME
							|| (kvm_entry_misses >= MAX_KVM_ENTRY_MISSES
								&& t0.elapsed() >= MAX_CPL0_STUCK_TIME)
						{
							eprintln!(
								"[kvm] resize aborting: guest stuck at CPL=0 for {:.1} ms (entry_misses={kvm_entry_misses})",
								t0.elapsed().as_secs_f64() * 1e3
							);
							break;
						}
					} else {
						cpl0_stuck_since = None;
					}
				}
				if !kvm_failed
					&& kvm_entry_misses < MAX_KVM_ENTRY_MISSES
					&& kvm_entry_attempts < MAX_KVM_ENTRY_ATTEMPTS
				{
					self.m.board.display_resize.refresh_hooks_if_mapped(&self.m.cpu, &mut self.m.board.hw);
					if let Some((entry_vas, is_64bit)) =
						self.m.board.display_resize.armed_entry_kvm_vas()
					{
						if is_win2k_resize_target(&entry_vas, is_64bit) {
							self.m.board.display_resize.disarm_all(&mut self.m.board.hw);
							let svga = &self.m.board.hw.svga;
							eprintln!(
								"[kvm] display resize skipped for Win2000 (NT 5.0) to avoid 0x80066B8E BSOD; staying at {}x{}",
								svga.xres, svga.yres
							);
							return (svga.xres, svga.yres);
						}
						// An idle Windows desktop sits blocked in NtUserGetMessage until a
						// message arrives; inject only Left Ctrl break (0x9D) once (1 byte so
						// i8042 never double-pulses IRQ1, never Shift/StickyKeys, and never
						// leaves Left Ctrl stuck down on early resize exit).
						if let Some(sc) = next_kvm_resize_wake_scancode(
							kvm_wake_sent,
							self.m.board.hw.chip.kbd_queue_len().0,
						) {
							self.m.board.hw.chip.push_scancode(sc);
							self.m.board.hw.service();
							kvm_wake_sent = true;
						}
						kvm_entry_attempts += 1;
						let entry_deadline = (Instant::now() + KVM_ENTRY_SLICE).min(deadline);
						match self.run_resize_kvm_until_entry(&entry_vas, is_64bit, entry_deadline) {
							Ok((exits, hits, halted)) => {
								used_kvm = true;
								kvm_exits = kvm_exits.saturating_add(exits);
								kvm_entry_hits = kvm_entry_hits.saturating_add(hits);
								if hits == 0 {
									kvm_entry_misses += 1;
								}
								if halted {
									break;
								}
								if hits > 0 {
									continue;
								}
								if kvm_entry_misses < MAX_KVM_ENTRY_MISSES {
									continue;
								}
							}
							Err(e) => {
								eprintln!(
									"[kvm] resize entry DR run failed, falling back to interpreter: {e}"
								);
								kvm_failed = true;
							}
						}
					}
				}
				if !self.m.board.display_resize.is_in_flight()
					&& kvm_entry_misses >= MAX_KVM_ENTRY_MISSES
					&& self.m.cpu.sys.cpl == 0
					&& t0.elapsed() >= MAX_CPL0_STUCK_TIME
				{
					eprintln!(
						"[kvm] resize aborting interpreter fallback: guest stuck at CPL=0 for {:.1} ms (entry_misses={kvm_entry_misses})",
						t0.elapsed().as_secs_f64() * 1e3
					);
					break;
				}
				if executed >= MAX_RESIZE_INSNS {
					break;
				}
				let slice = if !kvm_failed
					&& kvm_entry_misses < MAX_KVM_ENTRY_MISSES
					&& kvm_entry_attempts < MAX_KVM_ENTRY_ATTEMPTS
				{
					DISCOVER_SLICE_INSNS
				} else {
					SLICE_INSNS
				};
				let st = self.m.run_instructions(slice);
				executed = executed.saturating_add(st.instructions.max(1));
			}

			// KVM DR0 execution never increments display_resize.in_flight_instrs, so force a
			// wall-clock timeout abort here when a call wedges past the 2 s deadline (or hits
			// MAX_RESIZE_INSNS). Clear DR0 so no spurious debug exit fires when the guest returns.
			if !aborted_in_flight
				&& self.m.board.display_resize.is_active()
				&& self.m.board.display_resize.is_in_flight()
			{
				let _ = self.m.board.display_resize.mark_in_flight_timeout();
				self.m.board.display_resize.poll(
					&self.m.cpu,
					&mut self.m.board.hw,
					IN_FLIGHT_TIMEOUT_INSNS_COMPAT,
				);
				if !kvm_failed {
					let _ = self.kvm.set_hw_exec_breakpoint(None);
				}
			}

			let still_active = self.m.board.display_resize.is_active();
			let in_flight = self.m.board.display_resize.is_in_flight();
			if !in_flight {
				self.m.board.display_resize.disarm_all(&mut self.m.board.hw);
			}
			self.m.board.rust_replace.disable_and_disarm(&mut self.m.board.hw);
			self.m.board.win32k.set_enabled(&mut self.m.board.hw, false);
			let (cur_w, cur_h) = (self.m.board.hw.svga.xres, self.m.board.hw.svga.yres);
			eprintln!(
				"[kvm] display resize {width}x{height} -> {cur_w}x{cur_h} (interp={executed} insns, kvm={used_kvm} exits={kvm_exits} entry_hits={kvm_entry_hits} ret_hits={kvm_ret_hits}, {:.1} ms, active={still_active}, in_flight={in_flight})",
				t0.elapsed().as_secs_f64() * 1e3
			);
			const WATCH_VA: u64 = 0x8053_6C20;
			let (rip_bytes, rip_len, rip_pa) = self.read_guest_bytes16(self.m.cpu.rip);
			let looks_ud_or_trap = rip_len >= 2
				&& ((rip_bytes[0] == 0x0F && rip_bytes[1] == 0x0B)
					|| (rip_bytes[0] == 0xFE && rip_bytes[1] == 0x38));
			let looks_stop_8e = (self.m.cpu.gpr[0] & 0xFFFF_FFFF) == 0x8E
				|| (self.m.cpu.gpr[1] & 0xFFFF_FFFF) == 0x8E;
			if still_active || in_flight || looks_ud_or_trap || looks_stop_8e {
				let (watch_bytes, watch_len, watch_pa) = self.read_guest_bytes16(WATCH_VA);
				let fmt_bytes = |buf: &[u8], len: usize| -> String {
					if len == 0 {
						return "<unreadable>".into();
					}
					buf[..len].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ")
				};
				eprintln!(
					"[kvm] resize diag: rip=0x{:x} (pa={rip_pa:?}) bytes=[{}] watch=0x{WATCH_VA:x} (pa={watch_pa:?}) bytes=[{}] rax=0x{:x} rcx=0x{:x} cs=0x{:x} cr3=0x{:x} ud_or_trap={looks_ud_or_trap} stop_8e_hint={looks_stop_8e}",
					self.m.cpu.rip,
					fmt_bytes(&rip_bytes, rip_len),
					fmt_bytes(&watch_bytes, watch_len),
					self.m.cpu.gpr[0],
					self.m.cpu.gpr[1],
					self.m.cpu.seg[1].selector,
					self.m.cpu.sys.cr3,
				);
			}
			self.ensure_memory_slots();
			let _ = self.sync_cpu_to_kvm();
			self.cpu_dirty = false;
		} else if self.m.board.win30_display_resize.is_active() {
			const WIN30_SLICE_INSNS: u64 = 250_000;
			const MAX_WIN30_RESIZE_INSNS: u64 = 60_000_000;
			const MAX_WIN30_RESIZE_TIME: Duration = Duration::from_millis(2000);
			let t0 = Instant::now();
			let deadline = t0 + MAX_WIN30_RESIZE_TIME;
			let mut executed = 0u64;
			while self.m.board.win30_display_resize.is_active()
				&& executed < MAX_WIN30_RESIZE_INSNS
				&& Instant::now() < deadline
			{
				let st = self.m.run_instructions(WIN30_SLICE_INSNS);
				executed = executed.saturating_add(st.instructions.max(1));
			}
			let still_active = self.m.board.win30_display_resize.is_active();
			let (cur_w, cur_h) = (self.m.board.hw.vga.width, self.m.board.hw.vga.height);
			eprintln!(
				"[kvm] win30 display resize {width}x{height} -> {cur_w}x{cur_h} (interp={executed} insns, {:.1} ms, active={still_active})",
				t0.elapsed().as_secs_f64() * 1e3
			);
			self.m.board.hw.vga.dirty = true;
			self.m.board.hw.vga.full_dirty = true;
			self.ensure_memory_slots();
			let _ = self.sync_cpu_to_kvm();
			self.cpu_dirty = false;
		}
		// Force a full SVGA upload on the next render so changes written outside KVM dirty tracking
		// (interpreter slices, mode switch, or stride/offset updates) never leave a black frame.
		self.vram_force_full = true;
		let svga = &mut self.m.board.hw.svga;
		svga.dirty = true;
		svga.dirty_y0 = 0;
		svga.dirty_y1 = svga.yres;
		aligned
	}

	fn cursor_name(&self) -> Option<&'static str> {
		if let Some(shape) = self.last_cursor_shape.as_ref() {
			if let Some(name) = shape.name {
				return Some(match name {
					"arrow" => "default",
					"ibeam" | "text" => "text",
					"wait" => "wait",
					"appstarting" | "progress" => "progress",
					"cross" | "crosshair" => "crosshair",
					"hand" | "pointer" => "pointer",
					"no" | "not-allowed" => "not-allowed",
					"sizeall" | "move" => "move",
					"sizenwse" | "nwse-resize" => "nwse-resize",
					"sizenesw" | "nesw-resize" => "nesw-resize",
					"sizewe" | "ew-resize" => "ew-resize",
					"sizens" | "ns-resize" => "ns-resize",
					"help" => "help",
					_ => "default",
				});
			}
		}
		if !self.host_cursor_active {
			return None;
		}
		Some("default")
	}

	fn cursor_bitmap(&self) -> Option<vibe_dev::mouse::GuestCursorBitmap> {
		self.m.active_cursor_bitmap()
	}

	fn set_host_cursor_active(&mut self, active: bool) {
		let turned_on = active && !self.host_cursor_active;
		self.host_cursor_active = active;
		if is_wince_guest(&self.m) {
			return;
		}
		self.m.set_host_dom_cursor_active(active, self.windows_root.as_ref());
		if turned_on {
			self.needs_cursor_erase_nudge = true;
		}
		if turned_on && self.m.cpu.sys.protected() && self.m.cpu.sys.paging() {
			let (sw, sh) = self.screen_dimensions();
			if sw > 0 && sh > 0 {
				self.m.mouse_engine.router.set_last_pos((sw / 2) as f64, (sh / 2) as f64);
			}
			let cr3 = self.m.cpu.sys.cr3 as u32;
			let pae = (self.m.cpu.sys.cr4 & 0x20) != 0;
			if let Some(shape) = self.m.mouse_engine.suppress_cursors_immediately_ram(
				&mut self.m.board.hw.ram,
				self.windows_root.as_ref(),
				cr3,
				pae,
			) {
				if shape.name.is_some() || self.last_cursor_shape.is_none() {
					self.last_cursor_shape = Some(shape);
				}
			}
		}
		if turned_on {
			self.poll_guest_cursor_suppression();
		}
	}

	fn is_guest_cursor_suppressed(&self) -> bool {
		self.m.is_guest_cursor_suppressed()
			|| (!self.m.board.hw.svga.is_enabled() && self.m.board.hw.vga.is_text_mode())
	}

	fn take_hwnd_syncs(&mut self) -> Vec<vibe_dev::machine::GuestHwndSyncEvent> {
		self.m.board.hw.take_hwnd_syncs()
	}

	fn update_seamless_state(
		&mut self,
		enabled: bool,
		windows: Vec<vibe_dev::seamless_bridge::HostWindowEntry>,
		shortcuts: Vec<vibe_dev::seamless_bridge::HostShortcutEntry>,
	) {
		self.m.update_seamless_state(enabled, windows, shortcuts);
	}

	fn take_seamless_cmds(&mut self) -> Vec<vibe_dev::seamless_bridge::SeamlessGuestCmd> {
		self.m.take_seamless_cmds()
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
		if self.m.board.hw.vga.is_text_mode() && !self.m.board.hw.svga.is_enabled() {
			self.m.text_screen()
		} else {
			String::new()
		}
	}

	fn save(&mut self) -> Option<Vec<u8>> {
		if self.cpu_dirty {
			let _ = self.sync_kvm_to_cpu();
			self.cpu_dirty = false;
		}
		self.sync_acpi_pm_clock();
		self.sync_platform_state_from_kvm();
		restore_bios_hle_traps(&mut self.m.board.hw.ram, &self.bios_cb_traps);
		let saved = self.m.save().ok();
		self.bios_cb_traps = patch_bios_hle_traps(&mut self.m.board.hw.ram, true);
		saved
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
		m.board.rust_replace.disable_and_disarm(&mut m.board.hw);
		m.board.win32k.set_enabled(&mut m.board.hw, false);
		self.bios_cb_traps = patch_bios_hle_traps(&mut m.board.hw.ram, true);
		self.fatal_exit = None;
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
		let (mapped_vram, vram_dirty_log, vram_dirty_bitmap) =
			Self::map_svga_vram(&mut self.kvm, &mut self.m, self.mapped_vram)?;
		self.mapped_vram = mapped_vram;
		self.vram_dirty_log = vram_dirty_log;
		self.vram_dirty_log_errors = 0;
		self.vram_dirty_bitmap = vram_dirty_bitmap;
		self.vram_force_full = true;
		self.reset_cursor_tracking();
		let skip_wince = is_wince_guest(&self.m);
		self.m.mouse_engine.router.set_wince_mode(skip_wince);
		if skip_wince {
			self.m.board.hw.chip.align_wince_aux_phase_if_needed();
		}
		self.needs_cursor_erase_nudge = self.host_cursor_active;
		if self.host_cursor_active && self.m.cpu.sys.protected() && self.m.cpu.sys.paging() {
			if !skip_wince {
				let (sw, sh) = self.screen_dimensions();
				if sw > 0 && sh > 0 {
					self.m.mouse_engine.router.set_last_pos((sw / 2) as f64, (sh / 2) as f64);
				}
			}
			let cr3 = self.m.cpu.sys.cr3 as u32;
			let pae = (self.m.cpu.sys.cr4 & 0x20) != 0;
			if let Some(shape) = self.m.mouse_engine.suppress_cursors_immediately_ram(
				&mut self.m.board.hw.ram,
				self.windows_root.as_ref(),
				cr3,
				pae,
			) {
				self.last_cursor_shape = Some(shape);
			}
			if skip_wince && self.m.is_guest_cursor_suppressed() {
				self.m.nudge_erase_baked_cursor();
			}
		}
		self.guest_cycles = 0;
		self.guest_insns = 0;
		self.clear_io_port_counts();
		self.cached_cmos_index = None;
		self.last_irq_asserted = 0;
		self.deferred_irq_mask = 0;
		self.kvm_usb_irq_asserted = false;
		self.usb_enum_deadline = None;
		self.last_rtc_tick = Instant::now();
		self.rtc_pie_accum_ns = 0;
		self.rtc_uie_accum_ns = 0;
		self.last_8042_tick = Instant::now();
		self.host_clock_start = Instant::now();
		self.host_clock_base_ns = self
			.m
			.board
			.hw
			.now_ns
			.max(self.m.board.hw.acpi_pm.clock_ns.max(0.0) as u64);
		self.cpu_dirty = false;
		self.m.board.hw.acpi_pm.read_tick_ns = None;
		self.sync_cpu_to_kvm()?;
		self.sync_platform_state_to_kvm();
		Ok(())
	}

	fn reboot(&mut self) -> Result<(), String> {
		self.m.reboot_preserving_disks()?;
		let _ = self.m.board.hle64.detach_all(&mut self.m.board.hw);
		self.m.board.display_resize.disarm_all(&mut self.m.board.hw);
		self.m.board.rust_replace.disable_and_disarm(&mut self.m.board.hw);
		self.m.board.win32k.set_enabled(&mut self.m.board.hw, false);
		self.bios_cb_traps = patch_bios_hle_traps(&mut self.m.board.hw.ram, true);
		self.fatal_exit = None;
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
		let (mapped_vram, vram_dirty_log, vram_dirty_bitmap) =
			Self::map_svga_vram(&mut self.kvm, &mut self.m, self.mapped_vram)?;
		self.mapped_vram = mapped_vram;
		self.vram_dirty_log = vram_dirty_log;
		self.vram_dirty_log_errors = 0;
		self.vram_dirty_bitmap = vram_dirty_bitmap;
		self.vram_force_full = true;
		self.reset_cursor_tracking();
		let skip_wince = is_wince_guest(&self.m);
		self.m.mouse_engine.router.set_wince_mode(skip_wince);
		if skip_wince {
			self.m.board.hw.chip.align_wince_aux_phase_if_needed();
		}
		self.needs_cursor_erase_nudge = self.host_cursor_active;
		if self.host_cursor_active && self.m.cpu.sys.protected() && self.m.cpu.sys.paging() {
			if !skip_wince {
				let (sw, sh) = self.screen_dimensions();
				if sw > 0 && sh > 0 {
					self.m.mouse_engine.router.set_last_pos((sw / 2) as f64, (sh / 2) as f64);
				}
			}
			let cr3 = self.m.cpu.sys.cr3 as u32;
			let pae = (self.m.cpu.sys.cr4 & 0x20) != 0;
			if let Some(shape) = self.m.mouse_engine.suppress_cursors_immediately_ram(
				&mut self.m.board.hw.ram,
				self.windows_root.as_ref(),
				cr3,
				pae,
			) {
				self.last_cursor_shape = Some(shape);
			}
			if skip_wince && self.m.is_guest_cursor_suppressed() {
				self.m.nudge_erase_baked_cursor();
			}
		}
		self.guest_cycles = 0;
		self.guest_insns = 0;
		self.clear_io_port_counts();
		self.cached_cmos_index = None;
		self.last_irq_asserted = 0;
		self.deferred_irq_mask = 0;
		self.kvm_usb_irq_asserted = false;
		self.usb_enum_deadline = None;
		self.last_rtc_tick = Instant::now();
		self.rtc_pie_accum_ns = 0;
		self.rtc_uie_accum_ns = 0;
		self.last_8042_tick = Instant::now();
		self.host_clock_start = Instant::now();
		self.host_clock_base_ns = self
			.m
			.board
			.hw
			.now_ns
			.max(self.m.board.hw.acpi_pm.clock_ns.max(0.0) as u64);
		self.cpu_dirty = false;
		self.m.board.hw.acpi_pm.read_tick_ns = None;
		self.sync_cpu_to_kvm()?;
		self.sync_platform_state_to_kvm();
		Ok(())
	}

	fn extra_stats(&mut self) -> String {
		let vram_mb = self.mapped_vram.map(|(_, l, _)| l / (1024 * 1024)).unwrap_or(0);
		let perf_src = if self.perf.has_hw_insns() {
			"hw"
		} else if self.perf.has_hw_cycles() {
			"hw-cycles-no-insns"
		} else {
			"rdtsc-no-hw-insns"
		};
		let mut top_io = String::new();
		let all_ports = self.snapshot_io_port_counts();
		if !all_ports.is_empty() {
			let mut ports: Vec<(u16, u64)> = all_ports.into_iter().collect();
			ports.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
			ports.truncate(8);
			top_io.push_str(" io_top=");
			for (i, (p, c)) in ports.iter().enumerate() {
				if i > 0 {
					top_io.push(',');
				}
				use std::fmt::Write;
				let _ = write!(&mut top_io, "0x{p:x}:{c}");
			}
		}
		format!(
			"kvm_ram={}MiB high_ram={}MiB vram={}MiB irqchip={} pit2={} hyperv={} hv_time={} hv_vapic={} noexit=0x{:x} hugepage={} sync_regs={} tsc_khz={} perf={} guest_cycles={} guest_insns={} io_exits={} mmio_exits={} hlt_exits={} intr_exits={} other_exits={}{top_io}",
			self.mapped_bytes / (1024 * 1024),
			self.mapped_high_bytes / (1024 * 1024),
			vram_mb,
			u8::from(self.kvm.has_irqchip()),
			u8::from(self.kvm.has_pit2()),
			u8::from(self.kvm.has_hyperv()),
			u8::from(self.kvm.has_hyperv_time()),
			u8::from(self.kvm.has_hyperv_vapic()),
			self.kvm.disabled_exits(),
			u8::from(self.hugepage_ram),
			u8::from(self.kvm.has_sync_regs()),
			self.kvm.tsc_khz(),
			perf_src,
			self.guest_cycles,
			self.guest_insns,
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
		tune_cpuid(&mut entries, None);
		assert_eq!(entries.len(), 1);
		assert_eq!(entries[0].function, 0x8000_0007);
		assert_ne!(entries[0].edx & (1 << 8), 0);

		let mut existing = vec![abi::KvmCpuidEntry2 {
			function: 0x8000_0007,
			edx: 0x1,
			..Default::default()
		}];
		tune_cpuid(&mut existing, None);
		assert_eq!(existing.len(), 1);
		assert_eq!(existing[0].edx, 0x101);
	}

	#[test]
	fn tune_cpuid_wires_hyperv_leaves_and_masks_missing_caps() {
		let hv = hyperv::HyperV::new(Some(2.0), Some(2.0), true, 0.0);
		let mut entries = Vec::new();
		let caps = KvmHypervCaps {
			enabled: true,
			time: false,
			vapic: false,
			vp_index: true,
		};
		tune_cpuid(&mut entries, Some((&hv, caps)));
		let vendor = entries
			.iter()
			.find(|e| e.function == hyperv::HV_CPUID_VENDOR_AND_MAX_FUNCTIONS)
			.expect("vendor leaf");
		assert_eq!(vendor.eax, hyperv::HV_CPUID_IMPLEMENT_LIMITS);
		assert_eq!(vendor.ebx, hyperv::HV_VENDOR_EBX);
		assert_eq!(vendor.ecx, hyperv::HV_VENDOR_ECX);
		assert_eq!(vendor.edx, hyperv::HV_VENDOR_EDX);

		let feat = entries
			.iter()
			.find(|e| e.function == hyperv::HV_CPUID_FEATURES)
			.expect("features leaf");
		assert_eq!(feat.eax & (1 << 1), 0, "time ref count masked when !caps.time");
		assert_eq!(feat.eax & (1 << 9), 0, "ref tsc masked when !caps.time");
		assert_eq!(feat.eax & (1 << 4), 0, "apic access masked when !caps.vapic");
		assert_ne!(feat.eax & (1 << 6), 0, "vp index kept when caps.vp_index");

		let rec = entries
			.iter()
			.find(|e| e.function == hyperv::HV_CPUID_ENLIGHTMENT_INFO)
			.expect("enlightenment info leaf");
		assert_eq!(rec.eax & hyperv::HV_REC_APIC_ACCESS_MSRS, 0);
	}

	#[test]
	fn apply_pit_channel_preserves_kernel_timing_fields_and_full_scale_count() {
		let mut dst = [0u8; 24];
		dst[4..6].copy_from_slice(&0x1234u16.to_le_bytes());
		dst[6] = 2; // count_latched
		dst[7] = 1; // status_latched
		dst[8] = 0x36; // status
		dst[9] = 3; // read_state
		dst[10] = 3; // write_state
		dst[11] = 0xAB; // write_latch
		dst[12] = 3; // rw_mode
		dst[13] = 2; // mode
		dst[14] = 0; // bcd
		dst[15] = 1; // gate
		let load_time: i64 = 987_654_321;
		dst[16..24].copy_from_slice(&load_time.to_le_bytes());

		let ch = vibe_dev::memory::PitChannel {
			reload: 0x10000,
			count: 0x4000,
			mode: 6, // alias for mode 2
			access: 0, // invalid rw_mode should leave dst[12] intact
			latched: None,
			latched_status: None,
			read_high: false,
			write_high: false,
			fired: false,
		};
		apply_pit_channel_to_kvm(&mut dst, &ch);
		assert_eq!(u32::from_le_bytes([dst[0], dst[1], dst[2], dst[3]]), 0x4000);
		assert_eq!(u16::from_le_bytes([dst[4], dst[5]]), 0x1234);
		assert_eq!(dst[6], 2);
		assert_eq!(dst[7], 1);
		assert_eq!(dst[8], 0x36);
		assert_eq!(dst[9], 3);
		assert_eq!(dst[10], 3);
		assert_eq!(dst[11], 0xAB);
		assert_eq!(dst[12], 3);
		assert_eq!(dst[13], 2);
		assert_eq!(dst[14], 0);
		assert_eq!(dst[15], 1);
		assert_eq!(
			i64::from_le_bytes([dst[16], dst[17], dst[18], dst[19], dst[20], dst[21], dst[22], dst[23]]),
			load_time
		);

		let ch_zero = vibe_dev::memory::PitChannel {
			reload: 0,
			count: 0,
			mode: 7, // alias for mode 3
			access: 3,
			latched: Some(0x55AA),
			latched_status: None,
			read_high: false,
			write_high: false,
			fired: false,
		};
		apply_pit_channel_to_kvm(&mut dst, &ch_zero);
		assert_eq!(u32::from_le_bytes([dst[0], dst[1], dst[2], dst[3]]), 0x10000);
		assert_eq!(u16::from_le_bytes([dst[4], dst[5]]), 0x55AA);
		assert_eq!(dst[13], 3);
	}

	#[test]
	fn format_resize_exit_delta_sorts_and_filters_unchanged_ports() {
		let mut before = HashMap::new();
		before.insert(0x608u16, 100);
		before.insert(0x64u16, 50);
		before.insert(0x80u16, 10);
		let mut after = HashMap::new();
		after.insert(0x608u16, 600);
		after.insert(0x64u16, 250);
		after.insert(0x80u16, 10);
		after.insert(0x60u16, 75);
		let s = format_resize_exit_delta(&before, &after, 4, 2, 1);
		assert_eq!(s, "mmio=4 hlt=2 intr=1 ports=[0x608:500,0x64:200,0x60:75]");
	}

	#[test]
	fn resize_wake_scancode_never_leaves_modifier_stuck() {
		// Non-empty queue must not inject a wake byte.
		assert_eq!(next_kvm_resize_wake_scancode(false, 1), None);

		// Empty queue emits only a break scancode (0x9D, Left Ctrl release) once,
		// so exiting the resize loop after any slice never leaves Left Ctrl held down.
		let mut wake_sent = false;
		let mut ctrl_down = false;
		let mut emitted = Vec::new();
		for _slice in 0..4 {
			if let Some(sc) = next_kvm_resize_wake_scancode(wake_sent, 0) {
				wake_sent = true;
				emitted.push(sc);
				assert_ne!(sc & 0x80, 0, "wake scancode 0x{sc:02X} must be a break code");
				if sc == 0x1D {
					ctrl_down = true;
				} else if sc == 0x9D {
					ctrl_down = false;
				}
			}
			assert!(!ctrl_down, "Left Ctrl must not remain stuck after resize slice");
		}
		assert_eq!(emitted, vec![0x9D]);
	}

	#[test]
	fn effective_kvm_lvt_lint0_enables_extint_for_legacy_pic_only() {
		// Legacy 8259 PIC mode with masked LVT0 must become Virtual Wire ExtINT (0x0700).
		assert_eq!(effective_kvm_lvt_lint0(0x0001_0000, 0xFF, 0x00, 0x00), 0x0000_0700);
		assert_eq!(effective_kvm_lvt_lint0(0x0001_0000, 0x00, 0xE8, 0xFF), 0x0000_0700);

		// APIC mode (LAPIC software-enabled or both PICs masked) must stay unchanged.
		assert_eq!(effective_kvm_lvt_lint0(0x0001_0000, 0x1FF, 0xFF, 0xFF), 0x0001_0000);
		assert_eq!(effective_kvm_lvt_lint0(0x0001_0000, 0xFF, 0xFF, 0xFF), 0x0001_0000);
		assert_eq!(effective_kvm_lvt_lint0(0x0001_0000, 0x1FF, 0x00, 0x00), 0x0001_0000);

		// Explicitly unmasked LVT0 stays untouched.
		assert_eq!(effective_kvm_lvt_lint0(0x0000_0700, 0xFF, 0x00, 0x00), 0x0000_0700);
		assert_eq!(effective_kvm_lvt_lint0(0x0000_00F0, 0xFF, 0x00, 0x00), 0x0000_00F0);
	}

	#[test]
	fn patch_bios_hle_traps_rewrites_known_stubs_when_enabled() {
		let mut ram = vec![0u8; BIOS_ROM_END];
		// Callback table slot for CB_DEFAULT_IRET (0x3F) at F000:11F8.
		let default_iret = BIOS_ROM_START + 0x11F8;
		ram[default_iret..default_iret + 4].copy_from_slice(&[0xFE, 0x38, 0x3F, 0xCF]);
		// Dedicated INT 74h (IRQ12 PS/2 mouse) stub trap at F000:EF5B.
		let int74 = BIOS_ROM_START + 0xEF5B;
		ram[int74..int74 + 3].copy_from_slice(&[0xFE, 0x38, 0x34]);
		// Unrelated FE 38 sequence outside known BIOS stub slots must stay untouched.
		let noise = BIOS_ROM_START + 0x2003;
		ram[noise..noise + 3].copy_from_slice(&[0xFE, 0x38, 0x99]);

		// Disabled call leaves BIOS ROM untouched.
		let disabled_traps = patch_bios_hle_traps(&mut ram, false);
		assert!(disabled_traps.is_empty());
		assert_eq!(&ram[default_iret..default_iret + 3], &[0xFE, 0x38, 0x3F]);

		// Enabled call rewrites known BIOS traps to `90 E6 F9` (`nop; out 0xF9, al`) for both
		// non-paged and paged guests (Win95/Win98 V86 BIOS stubs and WinCE).
		let traps = patch_bios_hle_traps(&mut ram, true);
		assert_eq!(traps.len(), 2);
		assert_eq!(traps.get(&(default_iret as u64)), Some(&0x3F));
		assert_eq!(traps.get(&(int74 as u64)), Some(&0x34));
		assert_eq!(&ram[default_iret..default_iret + 4], &[0x90, 0xE6, KVM_HLE_CB_PORT as u8, 0xCF]);
		assert_eq!(&ram[int74..int74 + 3], &[0x90, 0xE6, KVM_HLE_CB_PORT as u8]);
		assert_eq!(&ram[noise..noise + 3], &[0xFE, 0x38, 0x99]);

		// Restore reverts patched slots back to `FE 38 <id>` for non-KVM snapshots.
		restore_bios_hle_traps(&mut ram, &traps);
		assert_eq!(&ram[default_iret..default_iret + 4], &[0xFE, 0x38, 0x3F, 0xCF]);
		assert_eq!(&ram[int74..int74 + 3], &[0xFE, 0x38, 0x34]);
		assert_eq!(&ram[noise..noise + 3], &[0xFE, 0x38, 0x99]);
	}

	#[test]
	fn apply_pit_channel_to_kvm_sets_count_latched() {
		let mut ch = vibe_dev::memory::PitChannel::default();
		ch.access = 3;
		ch.latched = Some(0x1234);
		ch.read_high = false;
		let mut dst = [0u8; 24];
		apply_pit_channel_to_kvm(&mut dst, &ch);
		assert_eq!(u16::from_le_bytes([dst[4], dst[5]]), 0x1234);
		assert_eq!(dst[6], 3);
		ch.read_high = true;
		apply_pit_channel_to_kvm(&mut dst, &ch);
		assert_eq!(dst[6], 2);
		ch.access = 1;
		apply_pit_channel_to_kvm(&mut dst, &ch);
		assert_eq!(dst[6], 1);
	}

	#[test]
	fn is_win2k_resize_target_matches_nt50_user32_range() {
		assert!(is_win2k_resize_target(&[0x77E1_1234], false));
		assert!(!is_win2k_resize_target(&[0x77E1_1234], true));
		assert!(!is_win2k_resize_target(&[0x7E41_1234], false));
		assert!(!is_win2k_resize_target(&[0x77E7_1234], false));
	}

	#[test]
	fn sanitize_kvm_sregs_fixes_real_mode_tr_cs_and_v86_segments() {
		// Real mode with zero/unusable TR and conforming CS (Win3.0 cs_acc=0x009f).
		let mut rm = abi::KvmSregs::default();
		rm.cr0 = 0;
		rm.tr.unusable = 1;
		rm.tr.present = 0;
		rm.tr.type_ = 0;
		rm.tr.limit = 0;
		rm.cs.type_ = 0x0F;
		rm.cs.present = 1;
		sanitize_kvm_sregs(&mut rm, 0x246);
		assert_eq!(rm.tr.type_, 11);
		assert_eq!(rm.tr.present, 1);
		assert_eq!(rm.tr.s, 0);
		assert_eq!(rm.tr.unusable, 0);
		assert_eq!(rm.tr.limit, 0x67);
		assert_eq!(rm.cs.type_, 0x0B);

		// Virtual-8086 mode (Win98 eflags=0x23246, cs.type_=11).
		let mut v86 = abi::KvmSregs::default();
		v86.cr0 = 0x8000_0011;
		v86.cs.type_ = 11;
		v86.cs.dpl = 0;
		v86.cs.db = 1;
		v86.cs.g = 1;
		v86.cs.limit = 0xFFFF_FFFF;
		v86.ds.type_ = 2;
		sanitize_kvm_sregs(&mut v86, 0x23246);
		for seg in [v86.es, v86.cs, v86.ss, v86.ds, v86.fs, v86.gs] {
			assert_eq!(seg.type_, 3);
			assert_eq!(seg.s, 1);
			assert_eq!(seg.dpl, 3);
			assert_eq!(seg.present, 1);
			assert_eq!(seg.db, 0);
			assert_eq!(seg.g, 0);
			assert_eq!(seg.limit, 0xFFFF);
			assert_eq!(seg.unusable, 0);
		}

		// Regular protected mode (VM=0) must remain untouched.
		let mut pm = abi::KvmSregs::default();
		pm.cr0 = 0x8000_0011;
		pm.cs.type_ = 11;
		pm.cs.dpl = 0;
		pm.cs.db = 1;
		pm.cs.g = 1;
		pm.cs.limit = 0xFFFF_FFFF;
		sanitize_kvm_sregs(&mut pm, 0x202);
		assert_eq!(pm.cs.type_, 11);
		assert_eq!(pm.cs.dpl, 0);
		assert_eq!(pm.cs.db, 1);
		assert_eq!(pm.cs.limit, 0xFFFF_FFFF);
	}

	#[test]
	fn collect_dirty_vram_row_spans_preserves_sparse_gaps() {
		// 1024x768 32bpp -> stride = 4096 bytes (1 page per row).
		let mut bitmap = vec![0u8; 96]; // 768 pages
		// Page 0 (row 0), page 1 (row 1), and page 767 (row 767).
		bitmap[0] = 0b0000_0011;
		bitmap[95] = 0b1000_0000;
		let spans = collect_dirty_vram_row_spans(&bitmap, 768, 4096, 0);
		assert_eq!(spans, vec![(0, 2), (767, 768)]);
	}
}
