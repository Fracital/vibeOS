//! The vibeDOS PC as one native machine: guest RAM and the physical address map, the port
//! bus, the HRT BIOS, snapshot restore and a run loop with the PIT on host time.
//!
//! This is the API the vibeBox host (CLI, window) drives:
//!
//! ```ignore
//! let mut m = Machine::restore(&vds_bytes, MachineConfig::default())?;
//! loop {
//!     m.run_until(Instant::now() + Duration::from_millis(16));
//!     let (w, h) = m.render(&mut pixels);
//!     m.key(0x1E); m.key(0x9E); // 'a' make and break, scancode set 1
//! }
//! ```

use std::collections::HashMap;
use std::time::Duration;

use crate::clock::Instant;

use serde_json::Value;
use vibe_cpu::system::{SysSeg, ATTR_DB, ATTR_G, ATTR_L};
use vibe_cpu::{Bus, Cpu, Mode, Segment};

use crate::ac97::Ac97;
use crate::acpi::{AcpiPm, AcpiPmEvent, build_acpi_tables, AcpiTableOptions};
use crate::ahci::AhciController;
use crate::apic::{
	IoApic, IoApicDelivery, Ipi, LocalApic, APIC_DELIVERY_FIXED, APIC_DELIVERY_INIT,
	APIC_DELIVERY_LOWEST, APIC_DELIVERY_NMI, APIC_DELIVERY_SIPI, APIC_SHORTHAND_ALL_EXCL,
	APIC_SHORTHAND_ALL_INCL, APIC_SHORTHAND_NONE, APIC_SHORTHAND_SELF, IO_APIC_BASE, IO_APIC_SIZE,
	LOCAL_APIC_BASE, LOCAL_APIC_SIZE,
};
use crate::audio::AudioHardware;
use crate::bios::Bios;
use crate::dc21x4::Dc21x4;
use crate::device::{DevCtx, Device, HighRamGuard, IrqEvent, IrqSink, IrqSource, PhysMem};
use crate::disk::Disk;
use crate::dma::DualDma;
use crate::e1000::E1000Nic;
use crate::guest_windows::Root;
use crate::hpet::{Hpet, HPET_BASE, HPET_SIZE};
use crate::hyperv::{
	DEFAULT_HV_TSC_FREQ_HZ, HV_PAGE_SIZE, HV_X64_MSR_APIC_ASSIST_PAGE, HV_X64_MSR_REFERENCE_TSC,
	HV_X64_MSR_TIME_REF_COUNT, HvApicAssistPage, HvApicOp, HvRefTscPage, HyperV, jbig,
	parse_u64_flex,
};
use crate::ide::{DriveOptions, IdeController};
use crate::memory::Chipset;
use crate::mouse::{ModernCursorShape, MouseEngine, MouseTargets, MouseTransport};
use crate::ne2000::Ne2000;
use crate::pci::PciBus;
use crate::ram::{Ram, RamBacking};
use crate::serial_mouse::{InPortMouse, SerialMouse};
use crate::snapshot::{self, flag, num, u32s};
use crate::svga::Svga;
use crate::usb_tablet::UsbTablet;
use crate::vbox_vmmdev::VBoxVmmDev;
use vibe_io::hid::{VmMouse, VmportRegs};
use crate::vga::Vga;
use crate::hle64::{GuestPhysMem64, Hle64Bridge, Hle64Telemetry};
use crate::display_resize::{CB_DISPLAY_RESIZE, CB_DISPLAY_RESIZE_RET, DisplayResizer};
use crate::win30_display_resize::{CB_WIN30_RESIZE, CB_WIN30_RESIZE_RET, Win30DisplayResizer};
use crate::live_rust_replace::{CB_RUST_REPLACE, LiveRustReplacer, RustReplaceTelemetry};
use crate::profiler::{Profiler, linear_pc};
use crate::ud_intercept::{UdInterceptTelemetry, UdInterceptor, UdRecord};
use crate::virtio_balloon::{BalloonController, ReclaimStats};
use crate::win32k_hle::{Win32kHle, CB_GUEST_HLE};

pub use vibe_cpu::{CS, DS, ES, FS, GS, SS};

const PIT_HZ: f64 = 1_193_182.0;

/// Pending IPI / timer state queued by `Hw` for an application processor (AP).
#[derive(Clone, Copy, Debug, Default)]
pub struct ApPending {
	pub wake: bool,
	pub init: bool,
	pub sipi: Option<u8>,
	pub nmi: bool,
}

/// Everything on the far side of the CPU: memory map, devices, disks.
pub struct Hw {
	pub ram: Ram,
	pub chip: Chipset,
	pub vga: Vga,
	pub svga: Svga,
	pub s3: crate::s3_trio64::S3Trio64,
	pub pci: PciBus,
	pub disks: HashMap<u8, Disk>,
	/// Ports read or written that no device decodes, for diagnostics.
	pub unknown_ports: std::collections::BTreeSet<u16>,
	pub reset_requested: bool,
	/// One bit per 4 KiB physical page that a JIT compiled code from (see watch_code_page).
	pub code_pages: Vec<u64>,
	/// Watched pages written since the JIT last drained them.
	pub code_writes: Vec<u32>,
	/// Primary ATA channel (0x1F0-0x1F7, 0x3F6-0x3F7, IRQ 14) over disks 0x80 and 0x81.
	pub ide: IdeController,
	/// The BSP's local APIC at 0xFEE00000.
	pub lapic: LocalApic,
	/// Application processor (AP) local APICs (index i = APIC ID i + 1).
	pub ap_lapics: Vec<LocalApic>,
	/// CPU currently executing on the bus: 0 = BSP, 1.. = AP index `active_cpu - 1`.
	pub active_cpu: usize,
	/// Pending wake / INIT / SIPI / NMI actions for each AP, drained by `Machine`.
	pub ap_pending: Vec<ApPending>,
	/// Fast flag: true when any entry in `ap_pending` has work for `Machine`.
	pub has_ap_pending: bool,
	/// Fast flag: true when any AP LAPIC has queued EOIs or IPIs for `service()`.
	pub ap_lapic_dirty: bool,
	/// Pending NMI for the BSP.
	pub bsp_nmi: bool,
	pub ioapic: IoApic,
	pub hpet: Hpet,
	pub acpi_pm: AcpiPm,
	/// Hyper-V TLFS enlightenments (CPUID 0x40000000..0x40000005, synthetic MSRs).
	pub hyperv: HyperV,
	/// Hyper-V reference TSC page (HV_X64_MSR_REFERENCE_TSC = 0x40000021).
	pub hv_ref_tsc: HvRefTscPage,
	/// COM1 Microsoft Serial Mouse (0x3F8-0x3FF, IRQ 4) for Windows 1.0/2.0/3.1/DOS.
	pub serial_mouse: SerialMouse,
	/// Microsoft Bus/InPort Mouse (0x23C-0x23F, IRQ 5).
	pub inport_mouse: InPortMouse,
	/// VMware VMMouse backdoor device (ports 0x5658 / 0x5659, magic 'VMXh').
	pub vmmouse: VmMouse,
	/// USB 1.1 UHCI controller with HID absolute tablet (BAR4 0xC200, IRQ 10).
	pub usb_tablet: UsbTablet,
	/// VirtualBox VMMDev PCI device (BAR0 0xC300, BAR1 0xFEBE0000, IRQ 9).
	pub vmm_dev: VBoxVmmDev,
	/// Realtek RTL8029AS / NE2000 Ethernet NIC (PCI BAR0 0xC100, legacy ISA 0x300, IRQ 11).
	pub ne2000: Ne2000,
	/// Intel 82540EM Gigabit Ethernet NIC (PCI 00:03.0, BAR0 0xFEBA0000, BAR1 0xC400, IRQ 11).
	pub e1000: E1000Nic,
	/// DEC 21041 (DC21x4) PCI Ethernet NIC (PCI 00:09.0, BAR0 0xC600, IRQ 11) for WinCE 5.00.
	pub dc21x4: Dc21x4,
	/// Intel ICH9 AHCI 1.2 SATA controller (PCI 00:04.0, BAR5 0xFEBF0000, IRQ 11).
	pub ahci: AhciController,
	/// Cached guest TSC synced from the active CPU for Hyper-V MSRs and TSC-deadline timers.
	pub current_tsc: u64,
	/// Dual Intel 8237A ISA DMA controller (ports 0x00-0x0F, 0x81-0x8F, 0xC0-0xDF).
	pub dma: DualDma,
	/// Sound Blaster 16 (0x220), OPL3 (0x388), MPU-401 (0x330), PC speaker and gameport (0x201).
	pub audio: AudioHardware,
	/// Intel ICH AC'97 (8086:2415) PCI audio controller (00:06.0, BAR0 NAM, BAR1 NABM, INTA#).
	pub ac97: Ac97,
	/// Nanosecond accumulator for draining active SB16 DMA playback at 44.1 kHz.
	audio_playback_ns: u64,
	/// Nanosecond accumulator for draining active AC'97 PCM Out DMA playback.
	ac97_playback_ns: u64,
	/// Fractional sample accumulator and last stereo frame for AC'97 host-rate resampling.
	ac97_resample_accum: f64,
	ac97_prev_sample: [i16; 2],
	/// Last asserted state of the AC'97 PCI IRQ line to avoid redundant edge/level raises.
	ac97_irq_asserted: bool,
	/// Virtual timestamp until which a host audio pull owns SB16/AC'97 playback draining.
	audio_host_pull_until_ns: u64,
	/// Nanosecond accumulator for 1 kHz UHCI frame processing.
	usb_frame_ns: u64,
	/// Nanosecond accumulator for periodic 8042 IRQ1/IRQ12 watchdog re-arming.
	kbd_watchdog_ns: u64,
	/// Automatic sparse chunk zero-page / VirtIO balloon memory reclaimer.
	pub balloon: BalloonController,
	/// Nanosecond accumulator for periodic ChunkedRam zero-page reclamation.
	balloon_reclaim_ns: u64,
	/// Virtual timestamp (`now_ns`) of the last 1 Hz RTC Update-Ended Interrupt (UIE, reg B bit 4).
	rtc_uie_last_ns: u64,
	/// Nanosecond accumulator for RTC Periodic Interrupt (PIE, CMOS reg B bit 6).
	rtc_pie_ns: u64,
	/// PIT Channel 2 gate (port 0x61 bit 0), armed flag, and OUT state (port 0x61 bit 5)
	/// for fast HAL/bootloader timer calibration loops.
	pit2_gate: bool,
	pit2_armed: bool,
	pit2_out: bool,
	/// Virtual nanoseconds warped during PIT Ch2 calibration polls, flushed into CPU TSC.
	pub pit_warp_tsc_ns: u64,
	/// Interrupt events the devices above raised, routed by service().
	pub irq: IrqSink,
	/// Per-IRQ-line asserted-source bitmask for shared PCI/ACPI lines (zero-cost for untagged ISA Raise/Lower).
	pub irq_sources: [u16; 16],
	/// Guest time in nanoseconds (the ACPI PM clock and DevCtx::now_ns).
	pub now_ns: u64,
	/// An interrupt was routed to the CPU: vibeDos clears cpu.halted on every I/O APIC
	/// delivery, IPI and HPET interrupt, whatever IF says, and the run loop mirrors that.
	pub wake: bool,
	/// The guest wrote SLP_EN with the soft-off sleep type.
	pub powered_off: bool,
	/// Optional external system BIOS ROM image, aliased at the top of the 4 GiB address space
	/// (`0x1_0000_0000 - rom.len() .. 0x1_0000_0000`) as well as `0xE0000..0x100000`.
	pub bios_rom: Option<Vec<u8>>,
	/// Legacy guest-to-host app launch buffer (unused; guest apps run inside the VM).
	#[allow(dead_code)]
	host_launch_buf: Vec<u8>,
	/// Legacy guest-to-host app launch queue (always empty; guest apps never bounce to host).
	pending_host_launches: Vec<String>,
	/// Per-vCPU fixed 16-byte binary packet buffers for real guest HWND client-rect sync (port 0x51C).
	hwnd_sync_bufs: std::collections::HashMap<u8, Vec<u8>>,
	/// Queued real guest HWND lifecycle and client-rect updates written to port 0x51C.
	pending_hwnd_syncs: Vec<GuestHwndSyncEvent>,
	/// Guest-readable host window and desktop shortcut bridge (ports 0x051D / 0x051E).
	pub seamless_bridge: crate::seamless_bridge::SeamlessBridge,
}

/// Binary packet emitted over port 0x51C by a real guest Win16/Win32 HWND.
/// Format (16 bytes LE): [magic=0x56, ver=1, opcode, flags, hwnd:u32, x:i16, y:i16, w:u16, h:u16].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GuestHwndSyncEvent {
	/// 1 = HWND_SYNC (geometry/state), 2 = HWND_DESTROY, 3 = HWND_META_CHUNK (8B UTF-8 payload in bytes 8..16).
	pub opcode: u8,
	/// Bit 0 = visible, bit 1 = focused, bit 2 = minimized, bit 3 = maximized.
	pub flags: u8,
	pub hwnd: u32,
	pub client_x: i16,
	pub client_y: i16,
	pub client_w: u16,
	pub client_h: u16,
}

/// Legacy I/O port for guest-to-host app launch probes (writes are ignored so apps stay in-guest).
pub const VIBEOS_HOST_LAUNCH_PORT: u16 = 0x51A;
/// Dedicated I/O port for real guest HWND client-rect sync (zero fabricated host borders).
pub const VIBEOS_HWND_SYNC_PORT: u16 = 0x51C;
/// Legacy CPUID leaf for guest-to-host app launch probes (writes are ignored so apps stay in-guest).
pub const VIBEOS_HOST_LAUNCH_CPUID_LEAF: u32 = 0x4000_0099;

impl Hw {
	pub fn r16(&self, a: usize) -> u16 {
		u16::from_le_bytes([self.ram[a], self.ram[a + 1]])
	}
	pub fn w16(&mut self, a: usize, v: u16) {
		self.ram[a..a + 2].copy_from_slice(&v.to_le_bytes());
	}
	pub fn r32(&self, a: usize) -> u32 {
		u32::from_le_bytes(self.ram[a..a + 4].try_into().unwrap())
	}
	pub fn w32(&mut self, a: usize, v: u32) {
		self.ram[a..a + 4].copy_from_slice(&v.to_le_bytes());
	}

	#[inline]
	fn a20(&self, a: u64) -> u64 {
		if self.chip.a20 { a } else { a & !0x10_0000 }
	}

	#[inline]
	fn plain_ram(&self, a: u64, n: usize) -> bool {
		let end = a + n as u64;
		end <= 0xA0000 || (a >= 0x10_0000 && end <= self.ram.len() as u64)
	}

	/// Reads `count` 512-byte sectors from `drive` directly into plain guest RAM at `addr`
	/// without an intermediate heap buffer. Returns false if `addr..addr+len` is not plain RAM.
	pub fn read_disk_into_ram(&mut self, drive: u8, lba: u64, count: u32, addr: u64) -> bool {
		let len = count as usize * 512;
		if len == 0 {
			return true;
		}
		let a = self.a20(addr);
		if !self.plain_ram(a, len) {
			return false;
		}
		let Some(disk) = self.disks.get_mut(&drive) else {
			return false;
		};
		let s = a as usize;
		disk.read_sectors(lba, count, &mut self.ram[s..s + len]);
		self.note_code_write(a, len);
		true
	}

	/// Writes `len` bytes directly from plain guest RAM at `addr` into `drive` at `lba`
	/// without an intermediate heap buffer. Returns false if `addr..addr+len` is not plain RAM.
	pub fn write_disk_from_ram(&mut self, drive: u8, lba: u64, addr: u64, len: usize) -> bool {
		if len == 0 {
			return true;
		}
		let a = self.a20(addr);
		if !self.plain_ram(a, len) {
			return false;
		}
		let Some(disk) = self.disks.get_mut(&drive) else {
			return false;
		};
		let s = a as usize;
		disk.write_sectors(lba, &self.ram[s..s + len]);
		true
	}

	#[inline]
	fn read_bios_rom_top_byte(&self, a: u64) -> Option<u8> {
		let rom = self.bios_rom.as_ref()?;
		let top = crate::ram::HIGH_RAM_BASE;
		let base = top.checked_sub(rom.len() as u64)?;
		if a >= base && a < top {
			Some(rom[(a - base) as usize])
		} else {
			None
		}
	}

	#[inline]
	pub(crate) fn svga_lfb_end(&self) -> u64 {
		let lfb = self.svga.lfb_base as u64;
		// Clamp strictly below IOAPIC/LAPIC/HPET/BIOS MMIO (0xFEC0_0000) so sparse VRAM
		// larger than 256 MiB never shadows platform interrupt or firmware regions.
		lfb.saturating_add(self.svga.vram_size()).min(IO_APIC_BASE)
	}

	fn read_byte(&mut self, a: u64) -> u8 {
		if (0xA0000..0xC0000).contains(&a) {
			if self.vga.is_s3_mmio_enabled() && crate::s3_trio64::S3Trio64::is_mmio_addr(a) {
				return self.s3.mmio_read((a - crate::s3_trio64::S3_MMIO_BASE) as u32, 1) as u8;
			}
			if a < 0xB0000 && self.svga.banked_enabled() {
				return self.svga.read_banked((a - 0xA0000) as u32);
			}
			return self.vga.read_mem(&self.ram, a as u32);
		}
		if a < self.ram.len() as u64 {
			return self.ram[a as usize];
		}
		if self.ram.is_chunked_range(a, 1) {
			let mut b = [0u8; 1];
			if self.ram.read_phys(a, &mut b) {
				return b[0];
			}
		}
		if let Some(b) = self.read_bios_rom_top_byte(a) {
			return b;
		}
		if let Some((dev, off)) = self.mmio_dev(a) {
			return self.mmio_dev_read(dev, off, 1) as u8;
		}
		let mm = self.svga.mmio_base as u64;
		if a >= mm && a < mm + crate::svga::MMIO_SIZE as u64 {
			return self.svga.mmio_read((a - mm) as u32, 1) as u8;
		}
		let lfb = self.svga.lfb_base as u64;
		if self.vga.is_s3_mmio_enabled() {
			let s3_lfb = self.vga.s3_lfb_base() as u64;
			if a >= s3_lfb && a < s3_lfb.saturating_add(crate::s3_trio64::S3_VRAM_BYTES as u64) {
				let off = (a - s3_lfb) as usize;
				return if off < self.svga.vram.len() { self.svga.vram[off] } else { 0xFF };
			}
		}
		if a >= lfb && a < self.svga_lfb_end() {
			return self.svga.lfb_read_byte(a - lfb);
		}
		0xFF
	}

	fn write_byte(&mut self, a: u64, v: u8) {
		if (0xA0000..0xC0000).contains(&a) {
			if self.vga.is_s3_mmio_enabled() && crate::s3_trio64::S3Trio64::is_mmio_addr(a) {
				self.s3.mmio_write((a - crate::s3_trio64::S3_MMIO_BASE) as u32, 1, v as u32, &mut self.svga.vram);
				return;
			}
			if a < 0xB0000 && self.svga.banked_enabled() {
				self.svga.write_banked((a - 0xA0000) as u32, v);
				return;
			}
			// Vista vga.sys/vgapnp.sys writes planar VGA memory directly to 0xA0000 while
			// bootmgr's DISPI_LFB_ENABLED (0x41) is still set; switch rendering to VGA.
			// Preserve an active orchestrated resize hold so XP's ChangeDisplaySettings probe
			// write to 0xA0000 does not disarm VRAM re-striding.
			if a < 0xB0000 && self.svga.is_lfb_enabled() {
				self.svga.io_write(0x1CE, 2, 4);
				self.svga.io_write(0x1CF, 2, 0);
				if !self.svga.is_resize_hold_active() {
					self.svga.clear_mode_switch_hold();
				}
				self.vga.enter_planar_640x480_preserving_regs();
			}
			self.vga.write_mem(&mut self.ram, a as u32, v);
			return;
		}
		if (0xF0000..0x10_0000).contains(&a) {
			// the BIOS ROM is read-only to the guest
			return;
		}
		if a < self.ram.len() as u64 {
			self.ram[a as usize] = v;
			return;
		}
		if self.ram.is_chunked_range(a, 1) {
			let _ = self.ram.write_phys(a, &[v]);
			return;
		}
		if self.read_bios_rom_top_byte(a).is_some() {
			// top-of-4G BIOS ROM alias is read-only to the guest
			return;
		}
		if let Some((dev, off)) = self.mmio_dev(a) {
			self.mmio_dev_write(dev, off, 1, v as u32);
			return;
		}
		let mm = self.svga.mmio_base as u64;
		if a >= mm && a < mm + crate::svga::MMIO_SIZE as u64 {
			self.svga.mmio_write((a - mm) as u32, 1, v as u32);
			return;
		}
		let lfb = self.svga.lfb_base as u64;
		if self.vga.is_s3_mmio_enabled() {
			let s3_lfb = self.vga.s3_lfb_base() as u64;
			if a >= s3_lfb && a < s3_lfb.saturating_add(crate::s3_trio64::S3_VRAM_BYTES as u64) {
				let off = (a - s3_lfb) as usize;
				if off < self.svga.vram.len() {
					self.svga.vram[off] = v;
				}
				return;
			}
		}
		if a >= lfb && a < self.svga_lfb_end() {
			self.svga.lfb_write((a - lfb) as u32, &[v]);
		}
	}

	fn io_read8(&mut self, port: u16) -> u8 {
		if port == 0x3F7 {
			let fdc_bit7 = self.chip.in8(0x3F7) & 0x80;
			let ide_bits = self.dev_in(0x3F7, 1).map(|v| (v as u8) & 0x7F).unwrap_or(0);
			self.service();
			return fdc_bit7 | ide_bits;
		}
		if Chipset::owns_port(port) {
			let mut v = self.chip.in8(port);
			if port == 0x61 && self.pit2_gate {
				if self.pit2_armed && !self.pit2_out {
					let ch2 = &mut self.chip.pit.ch[2];
					let reload = if ch2.reload > 0 { ch2.reload as i64 } else { 0x10000 };
					let rem = ch2.count.max(1);
					let step = ((reload + 31) / 32).max(64).min(rem);
					ch2.count -= step;
					if ch2.count <= 0 {
						ch2.count = 0;
						self.pit2_out = true;
					}
					let step_ns = ((step as f64) * 1e9 / PIT_HZ).ceil() as u64;
					self.advance_devices(step_ns, step_ns as f64 / 10.0);
					self.pit_warp_tsc_ns = self.pit_warp_tsc_ns.saturating_add(step_ns);
				}
				if self.pit2_out {
					v |= 0x20;
				} else {
					v &= !0x20;
				}
			}
			self.service();
			return v;
		}
		if (0x3B0..=0x3DF).contains(&port) {
			return self.vga.in8(port);
		}
		if port == VIBEOS_HOST_LAUNCH_PORT || port == VIBEOS_HWND_SYNC_PORT {
			return 0x56;
		}
		if port == crate::seamless_bridge::SEAMLESS_PORT_DATA {
			return self.seamless_bridge.read_data();
		}
		if port == crate::seamless_bridge::SEAMLESS_PORT_CTRL {
			return self.seamless_bridge.read_ctrl();
		}
		if let Some(v) = self.dev_in(port, 1) {
			return v as u8;
		}
		self.unknown_ports.insert(port);
		0xFF
	}

	fn io_write8(&mut self, port: u16, v: u8) {
		if Chipset::owns_port(port) {
			self.chip.out8(port, v);
			match port {
				0x43 if (v >> 6) == 2 && ((v >> 4) & 3) != 0 => {
					self.pit2_armed = true;
					self.pit2_out = false;
				}
				0x42 if !self.chip.pit.ch[2].write_high => {
					self.pit2_armed = true;
					self.pit2_out = false;
				}
				0x61 => {
					self.pit2_gate = (v & 1) != 0;
					if !self.pit2_gate {
						self.pit2_out = false;
					}
				}
				_ => {}
			}
			if self.chip.irq_out.reset {
				self.chip.irq_out.reset = false;
				self.reset_requested = true;
			}
			self.service();
			return;
		}
		if (0x3B0..=0x3DF).contains(&port) {
			self.vga.out8_ram(&self.ram, port, v);
			return;
		}
		if matches!(port, 0x80 | 0xE9 | 0xED) {
			return;
		}
		if port == VIBEOS_HOST_LAUNCH_PORT {
			self.write_host_launch_byte(v);
			return;
		}
		if port == VIBEOS_HWND_SYNC_PORT {
			self.write_hwnd_sync_byte(v);
			return;
		}
		if port == crate::seamless_bridge::SEAMLESS_PORT_DATA {
			self.seamless_bridge.write_data(v);
			return;
		}
		if port == crate::seamless_bridge::SEAMLESS_PORT_CTRL {
			self.seamless_bridge.write_ctrl(v);
			return;
		}
		if self.dev_out(port, 1, v as u32) {
			return;
		}
		self.unknown_ports.insert(port);
	}

	fn write_host_launch_byte(&mut self, _v: u8) {
		// Guest-to-host app bouncing is disabled; guest executables run inside the VM.
		self.host_launch_buf.clear();
		self.pending_host_launches.clear();
	}

	pub fn queue_host_launch(&mut self, _app_id: &str) {
		// Guest-to-host app bouncing is disabled; guest executables run inside the VM.
		self.pending_host_launches.clear();
	}

	pub fn take_host_launches(&mut self) -> Vec<String> {
		self.pending_host_launches.clear();
		Vec::new()
	}

	fn write_hwnd_sync_byte(&mut self, v: u8) {
		let vcpu = u8::try_from(self.active_cpu).unwrap_or(0);
		let buf = self.hwnd_sync_bufs.entry(vcpu).or_default();
		// Re-sync frame start on magic byte 0x56 ('V') when buffer is empty.
		if buf.is_empty() && v != 0x56 {
			return;
		}
		buf.push(v);
		if buf.len() < 16 {
			return;
		}
		let hwnd = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]);
		let valid = buf[0] == 0x56
			&& buf[1] == 1
			&& (matches!(buf[2], 1 | 2) || (buf[2] == 3 && hwnd != 0 && (buf[3] & 0xC0) == 0));
		if valid && self.pending_hwnd_syncs.len() < 64 {
			self.pending_hwnd_syncs.push(GuestHwndSyncEvent {
				opcode: buf[2],
				flags: buf[3],
				hwnd,
				client_x: i16::from_le_bytes([buf[8], buf[9]]),
				client_y: i16::from_le_bytes([buf[10], buf[11]]),
				client_w: u16::from_le_bytes([buf[12], buf[13]]),
				client_h: u16::from_le_bytes([buf[14], buf[15]]),
			});
		}
		buf.clear();
	}

	#[inline]
	pub fn has_pending_hwnd_sync(&self) -> bool {
		!self.pending_hwnd_syncs.is_empty()
	}

	pub fn take_hwnd_syncs(&mut self) -> Vec<GuestHwndSyncEvent> {
		std::mem::take(&mut self.pending_hwnd_syncs)
	}

	fn ctx(&mut self) -> (DevCtx<'_>, HighRamGuard, &mut IdeController, &mut AcpiPm) {
		let (flat, high) = self.ram.split_flat_and_high_mut();
		let guard = HighRamGuard::enter(high);
		let ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
		(ctx, guard, &mut self.ide, &mut self.acpi_pm)
	}

	fn ide_port(&self, port: u16) -> bool {
		(self.ide.base_port..=self.ide.base_port + 7).contains(&port)
			|| (self.ide.ctrl_port..=self.ide.ctrl_port + 1).contains(&port)
			|| self.ide.is_bus_master_port(port)
	}

	fn acpi_port(port: u16) -> bool {
		(crate::acpi::ACPI_PM1A_EVT_BLK..crate::acpi::ACPI_PM_TMR_BLK + crate::acpi::ACPI_PM_TMR_LEN as u16).contains(&port)
			|| port == crate::acpi::ACPI_SMI_CMD_PORT
			|| port == crate::acpi::ACPI_RESET_REG_PORT
	}

	fn serial_mouse_port(&self, port: u16) -> bool {
		(self.serial_mouse.base_port..=self.serial_mouse.base_port + 7).contains(&port)
	}

	fn inport_mouse_port(&self, port: u16) -> bool {
		(self.inport_mouse.base_port..=self.inport_mouse.base_port + 3).contains(&port)
	}

	fn usb_tablet_port(&self, port: u16) -> bool {
		let base = self.usb_tablet.io_base();
		(base..base.saturating_add(crate::usb_tablet::IO_SIZE)).contains(&port)
	}

	fn vmm_dev_port(&self, port: u16) -> bool {
		let base = self.vmm_dev.io_base;
		(base..base.saturating_add(crate::vbox_vmmdev::IO_SIZE)).contains(&port)
	}

	fn slot3_is_e1000(&self) -> bool {
		self.pci
			.device(3, 0)
			.map(|d| d.vendor_device() == (crate::e1000::VENDOR_ID, crate::e1000::DEVICE_ID))
			.unwrap_or(false)
	}

	fn slot9_is_dc21x4(&self) -> bool {
		self.pci
			.device(crate::dc21x4::PCI_SLOT, 0)
			.map(|d| d.vendor_device() == (crate::dc21x4::VENDOR_ID, crate::dc21x4::DEVICE_ID))
			.unwrap_or(false)
	}

	fn dc21x4_port(&self, port: u16) -> bool {
		let base = self.dc21x4.io_base;
		base != 0 && self.slot9_is_dc21x4() && (base..base.saturating_add(crate::dc21x4::IO_SIZE)).contains(&port)
	}

	fn e1000_port(&self, port: u16) -> bool {
		let base = self.e1000.io_base;
		base != 0 && self.slot3_is_e1000() && (base..base.saturating_add(crate::e1000::IO_SIZE)).contains(&port)
	}

	fn ne2000_port(&self, port: u16) -> bool {
		let pci_base = self.ne2000.pci_io_base();
		if !self.slot3_is_e1000() && pci_base != 0 && (pci_base..pci_base.saturating_add(crate::ne2000::IO_SIZE)).contains(&port) {
			return true;
		}
		let isa_base = self.ne2000.isa_io_base();
		isa_base != 0 && !self.slot3_is_e1000() && (isa_base..isa_base.saturating_add(crate::ne2000::IO_SIZE)).contains(&port)
	}

	fn vmware_backdoor_impl(&mut self, regs: &mut [u32; 6]) -> bool {
		let mut vr = VmportRegs {
			eax: regs[0],
			ebx: regs[1],
			ecx: regs[2],
			edx: regs[3],
			esi: regs[4],
			edi: regs[5],
			ebp: 0,
		};
		let port = (vr.edx & 0xFFFF) as u16;
		if !self.vmmouse.handle_port_io(port, &mut vr) {
			return false;
		}
		regs[0] = vr.eax;
		regs[1] = vr.ebx;
		regs[2] = vr.ecx;
		regs[3] = vr.edx;
		regs[4] = vr.esi;
		regs[5] = vr.edi;
		true
	}

	fn audio_port(&self, port: u16) -> bool {
		let sb = self.audio.sb16.base_port;
		let mp = self.audio.mpu401.base_port;
		(sb..=sb + 0x0F).contains(&port)
			|| (0x388..=0x38B).contains(&port)
			|| (mp..=mp + 1).contains(&port)
			|| port == self.audio.gameport.port
	}

	fn ac97_port(&self, port: u16) -> bool {
		let nam = self.ac97.nam_base;
		let nabm = self.ac97.nabm_base;
		(nam != 0 && (nam..nam.saturating_add(crate::ac97::NAM_IO_SIZE)).contains(&port))
			|| (nabm != 0 && (nabm..nabm.saturating_add(crate::ac97::NABM_IO_SIZE)).contains(&port))
	}

	fn ac97_irq(&self) -> u8 {
		self.pci
			.devices
			.iter()
			.find(|d| d.vendor_device() == (crate::ac97::VENDOR_ID, crate::ac97::DEVICE_ID))
			.map(|d| d.config[0x3C])
			.filter(|&irq| irq > 0 && irq < 16)
			.unwrap_or(crate::pci::AC97_DEFAULT_IRQ)
	}

	fn sync_ac97_irq(&mut self, pending: bool) {
		if pending == self.ac97_irq_asserted {
			return;
		}
		let irq = self.ac97_irq();
		self.ac97_irq_asserted = pending;
		if pending {
			self.irq.raise_from(IrqSource::Ac97, irq);
		} else {
			self.irq.lower_from(IrqSource::Ac97, irq);
		}
	}

	/// A port access on one of the Device-trait devices; None when no device decodes the
	/// port at this width (the caller splits it, as memory.ts in16/in32 do).
	fn dev_in(&mut self, port: u16, size: u8) -> Option<u32> {
		if port == self.ide.base_port {
			if let Some(v) = self.ide.read_data_fast(size) {
				return Some(v);
			}
		}
		let v = if self.ide_port(port) {
			let (mut ctx, _guard, ide_dev, _) = self.ctx();
			ide_dev.port_in(&mut ctx, port, size)
		} else if Self::acpi_port(port) {
			let (mut ctx, _guard, _, pm) = self.ctx();
			pm.port_in(&mut ctx, port, size)
		} else if self.serial_mouse_port(port) {
			let is_lsr = self.serial_mouse.is_lsr_port(port) && size == 1;
			let is_data = self.serial_mouse.is_data_port(port) && size == 1;
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			let val = self.serial_mouse.port_in(&mut ctx, port, size);
			if is_data {
				self.chip.reset_uart_lsr_polls();
			} else if is_lsr {
				let rx_ready = val.map(|b| b & 1 != 0).unwrap_or(false);
				if self.chip.record_uart_lsr_poll(rx_ready) {
					// Back off guests (such as CP/M-86) that busy-poll COM1 LSR (0x3FD) with no RX data ready.
					#[cfg(not(target_arch = "wasm32"))]
					if !self.chip.has_pending_irq()
						&& self.chip.uart_lsr_empty_polls() % crate::memory::UART_LSR_IDLE_POLL_THRESHOLD == 0
					{
						std::thread::sleep(Duration::from_micros(500));
					}
				}
			}
			val
		} else if self.inport_mouse_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.inport_mouse.port_in(&mut ctx, port, size)
		} else if self.usb_tablet_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.usb_tablet.port_in(&mut ctx, port, size)
		} else if self.vmm_dev_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.vmm_dev.port_in(&mut ctx, port, size)
		} else if self.dc21x4_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.dc21x4.port_in(&mut ctx, port, size)
		} else if self.e1000_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.e1000.port_in(&mut ctx, port, size)
		} else if self.ne2000_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.ne2000.port_in(&mut ctx, port, size)
		} else if DualDma::owns_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.dma.port_in(&mut ctx, port, size)
		} else if self.audio_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: Some(&mut self.dma), now_ns: self.now_ns };
			self.audio.port_in(&mut ctx, port, size)
		} else if self.ac97_port(port) {
			let nam = self.ac97.nam_base;
			let val = if nam != 0 && (nam..nam.saturating_add(crate::ac97::NAM_IO_SIZE)).contains(&port) {
				let off = port - nam;
				match size {
					1 => self.ac97.nam_read8(off) as u32,
					2 => self.ac97.nam_read16(off) as u32,
					4 => self.ac97.nam_read32(off),
					_ => return None,
				}
			} else {
				let off = port - self.ac97.nabm_base;
				match size {
					1 => self.ac97.nabm_read8(off) as u32,
					2 => self.ac97.nabm_read16(off) as u32,
					4 => self.ac97.nabm_read32(off),
					_ => return None,
				}
			};
			Some(val)
		} else {
			return None;
		};
		self.service();
		v
	}

	fn dev_out(&mut self, port: u16, size: u8, v: u32) -> bool {
		if port == self.ide.base_port && self.ide.write_data_fast(size, v) {
			return true;
		}
		let taken = if self.ide_port(port) {
			let (mut ctx, _guard, ide_dev, _) = self.ctx();
			ide_dev.port_out(&mut ctx, port, size, v)
		} else if Self::acpi_port(port) {
			let (mut ctx, _guard, _, pm) = self.ctx();
			pm.port_out(&mut ctx, port, size, v)
		} else if self.serial_mouse_port(port) {
			let is_data = self.serial_mouse.is_data_port(port) && size == 1;
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			let ok = self.serial_mouse.port_out(&mut ctx, port, size, v);
			if ok && is_data {
				self.chip.reset_uart_lsr_polls();
			}
			ok
		} else if self.inport_mouse_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.inport_mouse.port_out(&mut ctx, port, size, v)
		} else if self.usb_tablet_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.usb_tablet.port_out(&mut ctx, port, size, v)
		} else if self.vmm_dev_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.vmm_dev.port_out(&mut ctx, port, size, v)
		} else if self.dc21x4_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.dc21x4.port_out(&mut ctx, port, size, v)
		} else if self.e1000_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.e1000.port_out(&mut ctx, port, size, v)
		} else if self.ne2000_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.ne2000.port_out(&mut ctx, port, size, v)
		} else if DualDma::owns_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.dma.port_out(&mut ctx, port, size, v)
		} else if self.audio_port(port) {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: Some(&mut self.dma), now_ns: self.now_ns };
			self.audio.port_out(&mut ctx, port, size, v)
		} else if self.ac97_port(port) {
			let nam = self.ac97.nam_base;
			if nam != 0 && (nam..nam.saturating_add(crate::ac97::NAM_IO_SIZE)).contains(&port) {
				let off = port - nam;
				match size {
					1 => self.ac97.nam_write8(off, v as u8),
					2 => self.ac97.nam_write16(off, v as u16),
					4 => self.ac97.nam_write32(off, v),
					_ => return false,
				}
			} else {
				let off = port - self.ac97.nabm_base;
				match size {
					1 => self.ac97.nabm_write8(off, v as u8),
					2 => self.ac97.nabm_write16(off, v as u16),
					4 => self.ac97.nabm_write32(off, v),
					_ => return false,
				}
			}
			let pending = self.ac97.irq_pending();
			self.sync_ac97_irq(pending);
			true
		} else {
			return false;
		};
		self.service();
		taken
	}

	/// memory.ts onIrq: an ISA line also pulses its I/O APIC input, and while the HPET is not
	/// in legacy replacement the PIT's IRQ 0 pulses GSI 2 as the MADT override promises.
	fn ioapic_isa(&mut self, irq: u8) {
		self.ioapic.raise_irq(irq as i32);
		if !self.ioapic.is_level_triggered(irq as i32) {
			self.ioapic.lower_irq(irq as i32);
		}
		if irq == 0 && !self.hpet.is_legacy_route() {
			self.ioapic.raise_irq(2);
			if !self.ioapic.is_level_triggered(2) {
				self.ioapic.lower_irq(2);
			}
		}
	}

	fn ioapic_pulse(&mut self, gsi: u8) {
		self.ioapic.raise_irq(gsi as i32);
		self.ioapic.lower_irq(gsi as i32);
	}

	#[inline]
	pub fn active_lapic(&self) -> &LocalApic {
		if self.active_cpu == 0 {
			&self.lapic
		} else {
			&self.ap_lapics[self.active_cpu - 1]
		}
	}

	#[inline]
	pub fn active_lapic_mut(&mut self) -> &mut LocalApic {
		if self.active_cpu == 0 {
			&mut self.lapic
		} else {
			self.ap_lapic_dirty = true;
			&mut self.ap_lapics[self.active_cpu - 1]
		}
	}

	/// Fast-path aligned 32-bit Intel e1000 MDIC (0x0020) writes when MDIC_INT_EN is clear.
	/// Returns true when handled inline with zero interrupt side effect.
	#[inline]
	pub fn try_e1000_mdic_write32(&mut self, phys: u64, v: u32) -> bool {
		let base = self.e1000.mmio_base as u64;
		if base < 0x10_0000 || phys != base + 0x20 || (v & 0x2000_0000) != 0 || !self.slot3_is_e1000() {
			return false;
		}
		let (flat, high) = self.ram.split_flat_and_high_mut();
		let _guard = HighRamGuard::enter(high);
		let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
		self.e1000.write32(&mut ctx, 0x20, v);
		true
	}

	#[inline]
	pub fn active_lapic_write32(&mut self, off: u32, v: u32) {
		if self.active_cpu == 0 {
			self.lapic.write32(&mut self.ram, off, v);
		} else {
			self.ap_lapics[self.active_cpu - 1].write32(&mut self.ram, off, v);
			self.ap_lapic_dirty = true;
		}
	}

	#[inline]
	pub fn active_lapic_write_sized(&mut self, off: u32, size: u8, v: u32) {
		if self.active_cpu == 0 {
			self.lapic.write_sized(&mut self.ram, off, size, v);
		} else {
			self.ap_lapics[self.active_cpu - 1].write_sized(&mut self.ram, off, size, v);
			self.ap_lapic_dirty = true;
		}
	}

	pub fn active_lapic_write_assist_msr(&mut self, lo: u32, hi: u32) {
		let apic = if self.active_cpu == 0 {
			&mut self.lapic
		} else {
			&mut self.ap_lapics[self.active_cpu - 1]
		};
		let assist = apic.assist.get_or_insert_with(HvApicAssistPage::default);
		assist.write_msr(lo, hi, Some(&mut self.ram));
		if assist.enabled {
			let gpa = assist.gpa;
			self.note_code_write(gpa, HV_PAGE_SIZE);
		}
	}

	fn lapic_by_idx(&self, idx: usize) -> &LocalApic {
		if idx == 0 { &self.lapic } else { &self.ap_lapics[idx - 1] }
	}

	fn route_ioapic_delivery(&mut self, d: IoApicDelivery) {
		let total = 1 + self.ap_lapics.len();
		if total == 1 {
			self.lapic.raise_vector(d.vector as u32, d.level);
			self.wake = true;
			return;
		}
		let mut matches = [0usize; 64];
		let mut count = 0usize;
		for idx in 0..total.min(matches.len()) {
			let apic = self.lapic_by_idx(idx);
			let matched = if d.dest_mode == 1 {
				apic.matches_logical(d.dest)
			} else {
				d.dest == 0xFF || apic.apic_id == d.dest as u32
			};
			if matched {
				matches[count] = idx;
				count += 1;
			}
		}
		if count == 0 {
			self.lapic.raise_vector(d.vector as u32, d.level);
			self.wake = true;
			return;
		}
		if d.delivery_mode == APIC_DELIVERY_LOWEST {
			let mut best = matches[0];
			let mut best_tpr = self.lapic_by_idx(best).tpr;
			for &idx in &matches[1..count] {
				let tpr = self.lapic_by_idx(idx).tpr;
				if tpr < best_tpr {
					best = idx;
					best_tpr = tpr;
				}
			}
			self.deliver_vector_to_cpu(best, d.vector as u32, d.level);
		} else {
			for &idx in &matches[..count] {
				self.deliver_vector_to_cpu(idx, d.vector as u32, d.level);
			}
		}
	}

	fn deliver_vector_to_cpu(&mut self, idx: usize, vector: u32, level: bool) {
		if idx == 0 {
			self.lapic.raise_vector(vector, level);
			self.wake = true;
		} else {
			self.ap_lapics[idx - 1].raise_vector(vector, level);
			self.ap_pending[idx - 1].wake = true;
			self.has_ap_pending = true;
		}
	}

	fn route_ipi(&mut self, sender_idx: usize, ipi: Ipi) {
		let total = 1 + self.ap_lapics.len();
		let is_logical = ipi.dest_mode == 1;
		let mut matches = [0usize; 64];
		let mut count = 0usize;
		for idx in 0..total.min(matches.len()) {
			let targeted = match ipi.shorthand {
				APIC_SHORTHAND_SELF => idx == sender_idx,
				APIC_SHORTHAND_ALL_INCL => true,
				APIC_SHORTHAND_ALL_EXCL => idx != sender_idx,
				APIC_SHORTHAND_NONE => {
					let apic = self.lapic_by_idx(idx);
					if is_logical {
						apic.matches_logical(ipi.dest)
					} else {
						ipi.dest == 0xFF || apic.apic_id == ipi.dest as u32
					}
				}
				_ => false,
			};
			if targeted {
				matches[count] = idx;
				count += 1;
			}
		}
		if count == 0 {
			return;
		}
		if ipi.delivery_mode == APIC_DELIVERY_LOWEST {
			let mut best = matches[0];
			let mut best_tpr = self.lapic_by_idx(best).tpr;
			for &idx in &matches[1..count] {
				let tpr = self.lapic_by_idx(idx).tpr;
				if tpr < best_tpr {
					best = idx;
					best_tpr = tpr;
				}
			}
			self.deliver_vector_to_cpu(best, ipi.vector as u32, false);
			return;
		}
		for &idx in &matches[..count] {
			match ipi.delivery_mode {
				APIC_DELIVERY_INIT if idx > 0 => {
					let ap = idx - 1;
					self.ap_lapics[ap].reset();
					self.ap_pending[ap].init = true;
					self.ap_pending[ap].sipi = None;
					self.ap_pending[ap].wake = false;
					self.ap_pending[ap].nmi = false;
					self.has_ap_pending = true;
				}
				APIC_DELIVERY_SIPI if idx > 0 => {
					let ap = idx - 1;
					self.ap_pending[ap].sipi = Some(ipi.vector);
					self.ap_pending[ap].wake = true;
					self.has_ap_pending = true;
				}
				APIC_DELIVERY_NMI => {
					if idx == 0 {
						self.bsp_nmi = true;
						self.wake = true;
					} else {
						let ap = idx - 1;
						self.ap_pending[ap].nmi = true;
						self.ap_pending[ap].wake = true;
						self.has_ap_pending = true;
					}
				}
				APIC_DELIVERY_FIXED => {
					self.deliver_vector_to_cpu(idx, ipi.vector as u32, false);
				}
				_ => {}
			}
		}
	}

	/// Routes everything the devices raised since the last call: ISA lines to the 8259 pair
	/// and the I/O APIC, HPET comparators, I/O APIC deliveries and IPIs to the local APICs,
	/// local APIC EOIs back to the I/O APIC, and ACPI power events.
	#[inline]
	pub fn tick_usb_frame(&mut self) {
		let (flat, high) = self.ram.split_flat_and_high_mut();
		let _guard = HighRamGuard::enter(high);
		let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
		self.usb_tablet.process_frame(&mut ctx);
		// The 8259 PIC model clears IRR on INTA even for level-triggered PCI lines.
		// If UHCI still holds an unacknowledged interrupt and the slave PIC has neither
		// IRR nor ISR set for that line, re-assert it on the 8259 pair only (leaving the
		// level-triggered IOAPIC and KVM irqchip untouched).
		if self.usb_tablet.is_irq_asserted() {
			let usb_irq = self.usb_tablet.irq;
			if (8..16).contains(&usb_irq) {
				let bit = 1u8 << (usb_irq - 8);
				if (self.chip.pic[1].irr | self.chip.pic[1].isr) & bit == 0 {
					self.chip.pic[1].raise(usb_irq - 8);
					// Only assert the master cascade line when the slave has an unmasked pending IRQ;
					// otherwise master INTA for IRQ 2 turns into a spurious IRQ 15.
					if (self.chip.pic[1].irr & !self.chip.pic[1].imr) != 0 {
						self.chip.pic[0].raise(2);
					}
				}
			}
		}
	}

	pub fn service(&mut self) {
		if self.irq.events.is_empty()
			&& self.chip.irq_out.raise == 0
			&& self.ioapic.delivered.is_empty()
			&& self.lapic.eois.is_empty()
			&& self.lapic.ipis.is_empty()
			&& !self.ap_lapic_dirty
			&& self.acpi_pm.events.is_empty()
		{
			return;
		}
		self.service_slow();
	}

	#[inline(never)]
	fn service_slow(&mut self) {
		loop {
			let mut busy = false;
			if !self.irq.events.is_empty() {
				let mut events = std::mem::take(&mut self.irq.events);
				for e in events.drain(..) {
					busy = true;
					match e {
						IrqEvent::Raise(n) => self.chip.raise_irq(n),
						IrqEvent::RaiseFrom(src, n) => {
							if n < 16 {
								self.irq_sources[n as usize] |= 1u16 << (src as u8);
							}
							self.chip.raise_irq(n);
						}
						IrqEvent::Lower(n) => {
							self.chip.lower_irq(n);
							if self.ioapic.is_level_triggered(n as i32) {
								if n < 16 {
									self.chip.irq_out.raise &= !(1 << n);
								}
								self.ioapic.lower_irq(n as i32);
							}
						}
						IrqEvent::LowerFrom(src, n) => {
							if n < 16 {
								self.irq_sources[n as usize] &= !(1u16 << (src as u8));
								if self.irq_sources[n as usize] != 0 {
									continue;
								}
							}
							self.chip.lower_irq(n);
							if self.ioapic.is_level_triggered(n as i32) {
								if n < 16 {
									self.chip.irq_out.raise &= !(1 << n);
								}
								self.ioapic.lower_irq(n as i32);
							}
						}
						IrqEvent::Gsi(g) => {
							// Only route HPET interrupts to the 8259 PIC in legacy replacement mode
							// (GSI 2 -> IRQ 0, GSI 8 -> IRQ 8); non-legacy GSIs (e.g. 10/11) are IOAPIC-only.
							if self.hpet.is_legacy_route() {
								if g == 2 {
									self.chip.raise_irq(0);
								} else if g < 16 {
									self.chip.raise_irq(g);
								}
								self.drain_isa();
							}
							self.ioapic_pulse(g);
							self.wake = true;
						}
					}
				}
				if self.irq.events.is_empty() {
					self.irq.events = events;
				}
			}
			busy |= self.drain_isa();
			if !self.ioapic.delivered.is_empty() {
				let mut delivered = std::mem::take(&mut self.ioapic.delivered);
				for d in delivered.drain(..) {
					busy = true;
					self.route_ioapic_delivery(d);
				}
				if self.ioapic.delivered.is_empty() {
					self.ioapic.delivered = delivered;
				}
			}
			if !self.lapic.eois.is_empty() {
				let mut eois = std::mem::take(&mut self.lapic.eois);
				for v in eois.drain(..) {
					busy = true;
					self.ioapic.handle_eoi(v as u32);
				}
				if self.lapic.eois.is_empty() {
					self.lapic.eois = eois;
				}
			}
			if !self.lapic.ipis.is_empty() {
				let mut ipis = std::mem::take(&mut self.lapic.ipis);
				for ipi in ipis.drain(..) {
					busy = true;
					self.route_ipi(0, ipi);
				}
				if self.lapic.ipis.is_empty() {
					self.lapic.ipis = ipis;
				}
			}
			if self.ap_lapic_dirty {
				self.ap_lapic_dirty = false;
				let ap_count = self.ap_lapics.len();
				for i in 0..ap_count {
					if !self.ap_lapics[i].eois.is_empty() {
						let mut eois = std::mem::take(&mut self.ap_lapics[i].eois);
						for v in eois.drain(..) {
							busy = true;
							self.ioapic.handle_eoi(v as u32);
						}
						if self.ap_lapics[i].eois.is_empty() {
							self.ap_lapics[i].eois = eois;
						}
					}
					if !self.ap_lapics[i].ipis.is_empty() {
						let mut ipis = std::mem::take(&mut self.ap_lapics[i].ipis);
						for ipi in ipis.drain(..) {
							busy = true;
							self.route_ipi(i + 1, ipi);
						}
						if self.ap_lapics[i].ipis.is_empty() {
							self.ap_lapics[i].ipis = ipis;
						}
					}
				}
			}
			if !self.acpi_pm.events.is_empty() {
				let mut events = std::mem::take(&mut self.acpi_pm.events);
				for e in events.drain(..) {
					match e {
						AcpiPmEvent::PowerOff => self.powered_off = true,
						AcpiPmEvent::Reset => self.reset_requested = true,
						AcpiPmEvent::Sleep(_) => {}
					}
				}
				if self.acpi_pm.events.is_empty() {
					self.acpi_pm.events = events;
				}
			}
			if !busy {
				break;
			}
		}
	}

	fn drain_isa(&mut self) -> bool {
		let raised = std::mem::take(&mut self.chip.irq_out.raise);
		if raised == 0 {
			return false;
		}
		for irq in 0..16u8 {
			if raised & (1 << irq) != 0 {
				self.ioapic_isa(irq);
			}
		}
		true
	}

	/// Advances the timers that vibeDos.ts drives from guest time: the HPET and the ACPI PM
	/// timer by `ns`, the local APIC timer by `apic_cycles` (stepFrame ticks it with the
	/// instruction count, 10 ns per instruction).
	pub fn advance_devices(&mut self, ns: u64, apic_cycles: f64) {
		if ns == 0 && apic_cycles <= 0.0 {
			return;
		}
		self.now_ns += ns;
		if self.hpet.is_enabled() {
			self.hpet.tick_ns(&mut self.irq, ns as f64);
		}
		self.acpi_pm.clock_ns = self.now_ns as f64;
		// TMR_EN is bit 0 of PM1_EN (same bit position as ACPI_PM1_STS_TMR_STS).
		const ACPI_PM1_EN_TMR_EN: u32 = 1;
		if self.acpi_pm.pm1_en & ACPI_PM1_EN_TMR_EN != 0 {
			self.acpi_pm.read_pm_timer(&mut self.irq);
		}
		if self.lapic.timer_initial_count != 0 {
			self.lapic.tick_cycles(apic_cycles);
			if self.lapic.is_enabled() && self.lapic.pending_vector(&mut self.ram) >= 16 {
				self.wake = true;
			}
		}
		if self.lapic.check_tsc_deadline(self.current_tsc) {
			self.wake = true;
		}
		for (i, ap_lapic) in self.ap_lapics.iter_mut().enumerate() {
			if ap_lapic.timer_initial_count != 0 {
				ap_lapic.tick_cycles(apic_cycles);
				if ap_lapic.is_enabled() && ap_lapic.pending_vector(&mut self.ram) >= 16 {
					self.ap_pending[i].wake = true;
					self.has_ap_pending = true;
				}
			}
			if ap_lapic.check_tsc_deadline(self.current_tsc) {
				self.ap_pending[i].wake = true;
				self.has_ap_pending = true;
			}
		}
		if self.inport_mouse.is_listening() {
			let isr = self.chip.pic[0].isr;
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut self.ram }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.inport_mouse.tick_with_isr(&mut ctx, isr);
		}
		if self.serial_mouse.is_listening() && self.serial_mouse.has_pending_packet() {
			let isr = self.chip.pic[0].isr;
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut self.ram }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
			self.serial_mouse.tick_with_isr(&mut ctx, isr);
		}
		if self.chip.kbd_queue_len().0 > 0 {
			self.kbd_watchdog_ns = self.kbd_watchdog_ns.saturating_add(ns);
			if self.kbd_watchdog_ns >= 2_000_000 {
				self.kbd_watchdog_ns %= 2_000_000;
				self.chip.tick_8042();
			}
		} else {
			self.kbd_watchdog_ns = 0;
		}
		if self.usb_tablet.is_running() {
			self.usb_frame_ns = self.usb_frame_ns.saturating_add(ns);
			if self.usb_frame_ns >= 1_000_000 {
				self.usb_frame_ns %= 1_000_000;
				self.tick_usb_frame();
			}
		}
		if self.audio.is_recording() && ns > 0 {
			let (flat, high) = self.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: Some(&mut self.dma), now_ns: self.now_ns };
			self.audio.step_recording(&mut ctx, ns as f64 / 1e9);
		}
		if self.audio.is_playback_active() && ns > 0 && self.now_ns >= self.audio_host_pull_until_ns {
			const DRAIN_RATE_HZ: f64 = 44_100.0;
			const MAX_DRAIN_FRAMES_PER_TICK: usize = 4410;
			self.audio_playback_ns = self.audio_playback_ns.saturating_add(ns);
			let raw_frames = ((self.audio_playback_ns as f64) * DRAIN_RATE_HZ / 1e9).floor() as usize;
			if raw_frames > 0 {
				let consumed_ns = ((raw_frames as f64) * 1e9 / DRAIN_RATE_HZ).round() as u64;
				self.audio_playback_ns = self.audio_playback_ns.saturating_sub(consumed_ns);
				let frames = raw_frames.min(MAX_DRAIN_FRAMES_PER_TICK);
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: Some(&mut self.dma), now_ns: self.now_ns };
				let _ = self.audio.mix_audio_samples(&mut ctx, frames, DRAIN_RATE_HZ, None);
			}
		} else if !self.audio.is_playback_active() {
			self.audio_playback_ns = 0;
		}
		if self.ac97.channels[crate::ac97::CH_PCM_OUT].running() && ns > 0 && self.now_ns >= self.audio_host_pull_until_ns {
			let ac97_rate = (self.ac97.front_dac_rate() as f64).clamp(8_000.0, 48_000.0);
			const MAX_AC97_DRAIN_FRAMES: usize = 4800;
			self.ac97_playback_ns = self.ac97_playback_ns.saturating_add(ns);
			let raw_frames = ((self.ac97_playback_ns as f64) * ac97_rate / 1e9).floor() as usize;
			if raw_frames > 0 {
				let consumed_ns = ((raw_frames as f64) * 1e9 / ac97_rate).round() as u64;
				self.ac97_playback_ns = self.ac97_playback_ns.saturating_sub(consumed_ns);
				let frames = raw_frames.min(MAX_AC97_DRAIN_FRAMES);
				let pending = self.ac97.step_playback_sink_ram(&self.ram, frames, |_, _| {});
				self.sync_ac97_irq(pending);
			}
		} else if !self.ac97.channels[crate::ac97::CH_PCM_OUT].running() {
			self.ac97_playback_ns = 0;
		}
		if self.ram.allocated_chunk_count() > 0 {
			self.balloon_reclaim_ns = self.balloon_reclaim_ns.saturating_add(ns);
			if self.balloon_reclaim_ns >= 4_000_000_000 {
				self.balloon_reclaim_ns %= 4_000_000_000;
				self.ram.reclaim_sparse_chunks(&mut self.balloon);
			}
		}
		self.service();
	}

	/// Fires RTC periodic interrupts (`0x40`) on timer ticks and gates RTC update-ended
	/// interrupts (`0x10` UIE) to 1 Hz virtual time (`now_ns` delta >= 1_000_000_000 ns).
	pub fn tick_rtc(&mut self) -> bool {
		const RTC_UIE_PERIOD_NS: u64 = 1_000_000_000;
		let allow_uie = if self.now_ns.saturating_sub(self.rtc_uie_last_ns) >= RTC_UIE_PERIOD_NS {
			self.rtc_uie_last_ns = self.rtc_uie_last_ns.saturating_add(RTC_UIE_PERIOD_NS);
			if self.now_ns.saturating_sub(self.rtc_uie_last_ns) >= RTC_UIE_PERIOD_NS {
				self.rtc_uie_last_ns = self.now_ns;
			}
			true
		} else {
			false
		};
		self.chip.tick_rtc_with_uie(allow_uie)
	}

	/// Gates RTC update-ended interrupts (`0x10` UIE) to 1 Hz virtual time without firing PIE.
	fn tick_rtc_uie_only(&mut self) -> bool {
		if (self.chip.cmos[0x0B] & 0x10) == 0 {
			return false;
		}
		const RTC_UIE_PERIOD_NS: u64 = 1_000_000_000;
		if self.now_ns.saturating_sub(self.rtc_uie_last_ns) >= RTC_UIE_PERIOD_NS {
			self.rtc_uie_last_ns = self.rtc_uie_last_ns.saturating_add(RTC_UIE_PERIOD_NS);
			if self.now_ns.saturating_sub(self.rtc_uie_last_ns) >= RTC_UIE_PERIOD_NS {
				self.rtc_uie_last_ns = self.now_ns;
			}
			self.chip.cmos[0x0C] |= 0x80 | 0x10;
			self.chip.raise_irq(8);
			return true;
		}
		false
	}

	/// Returns the MC146818 RTC periodic interrupt period in nanoseconds, or None when PIE is off.
	fn rtc_pie_period_ns(&self) -> Option<u64> {
		if (self.chip.cmos[0x0B] & 0x40) == 0 {
			return None;
		}
		let rs = self.chip.cmos[0x0A] & 0x0F;
		if rs == 0 {
			return None;
		}
		let eff_rs = if rs <= 2 { rs + 7 } else { rs };
		let hz = (32768u64 >> (eff_rs - 1).min(15)).clamp(2, 256);
		Some(1_000_000_000 / hz)
	}

	/// Advances RTC periodic interrupts (`0x40` PIE) over `ns` at the CMOS reg A rate.
	fn tick_rtc_pie_ns(&mut self, ns: u64) {
		let Some(period_ns) = self.rtc_pie_period_ns() else {
			self.rtc_pie_ns = 0;
			return;
		};
		if ns == 0 {
			return;
		}
		self.rtc_pie_ns = self.rtc_pie_ns.saturating_add(ns);
		if self.rtc_pie_ns >= period_ns {
			self.rtc_pie_ns %= period_ns;
			self.chip.cmos[0x0C] |= 0x80 | 0x40;
			self.chip.raise_irq(8);
		}
	}

	/// The MMIO devices past the end of RAM: (region, offset).
	#[inline]
	fn mmio_dev(&self, a: u64) -> Option<(u8, u32)> {
		if a >= LOCAL_APIC_BASE && a < LOCAL_APIC_BASE + LOCAL_APIC_SIZE {
			return Some((0, (a - LOCAL_APIC_BASE) as u32));
		}
		if a >= IO_APIC_BASE && a < IO_APIC_BASE + IO_APIC_SIZE {
			return Some((1, (a - IO_APIC_BASE) as u32));
		}
		if a >= HPET_BASE && a < HPET_BASE + HPET_SIZE {
			return Some((2, (a - HPET_BASE) as u32));
		}
		let vmm_base = self.vmm_dev.mmio_base as u64;
		if a >= vmm_base && a < vmm_base + crate::vbox_vmmdev::MMIO_SIZE as u64 {
			return Some((3, (a - vmm_base) as u32));
		}
		let e1000_base = self.e1000.mmio_base as u64;
		if e1000_base >= 0x10_0000
			&& self.slot3_is_e1000()
			&& a >= e1000_base
			&& a < e1000_base + crate::e1000::MMIO_SIZE as u64
		{
			return Some((4, (a - e1000_base) as u32));
		}
		let ahci_base = self.ahci.mmio_base as u64;
		if ahci_base >= 0x10_0000
			&& self.pci.device(4, 0).is_some()
			&& a >= ahci_base
			&& a < ahci_base + crate::ahci::MMIO_SIZE as u64
		{
			return Some((5, (a - ahci_base) as u32));
		}
		None
	}

	fn mmio_dev_read(&mut self, dev: u8, off: u32, size: u8) -> u32 {
		let v = match dev {
			0 => self.active_lapic().read_sized(off, size),
			1 => self.ioapic.read_sized(off, size),
			2 => self.hpet.read_sized(&mut self.irq, off, size),
			3 => {
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
				self.vmm_dev.read(&mut ctx, 0, off as u64, size).unwrap_or(0)
			}
			4 => {
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
				self.e1000.read(&mut ctx, 0, off as u64, size).unwrap_or(0)
			}
			_ => {
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
				self.ahci.read(&mut ctx, 0, off as u64, size).unwrap_or(0)
			}
		};
		self.service();
		v
	}

	fn mmio_dev_write(&mut self, dev: u8, off: u32, size: u8, v: u32) {
		match dev {
			0 => self.active_lapic_write_sized(off, size, v),
			1 => self.ioapic.write_sized(off, size, v),
			2 => self.hpet.write_sized(&mut self.irq, off, size, v),
			3 => {
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
				self.vmm_dev.write(&mut ctx, 0, off as u64, size, v);
			}
			4 => {
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
				self.e1000.write(&mut ctx, 0, off as u64, size, v);
			}
			_ => {
				let (flat, high) = self.ram.split_flat_and_high_mut();
				let _guard = HighRamGuard::enter(high);
				let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut self.irq, dma: None, now_ns: self.now_ns };
				self.ahci.write(&mut ctx, 0, off as u64, size, v);
			}
		}
		self.service();
	}

	/// A whole access of 1, 2, 4 or 8 bytes starting inside an APIC, HPET, VMMDev, E1000 or AHCI region.
	fn mmio_dev_access(&mut self, a: u64, len: usize) -> Option<(u8, u32)> {
		let (dev, off) = self.mmio_dev(a)?;
		let end = match dev {
			0 => LOCAL_APIC_BASE + LOCAL_APIC_SIZE,
			1 => IO_APIC_BASE + IO_APIC_SIZE,
			2 => HPET_BASE + HPET_SIZE,
			3 => self.vmm_dev.mmio_base as u64 + crate::vbox_vmmdev::MMIO_SIZE as u64,
			4 => self.e1000.mmio_base as u64 + crate::e1000::MMIO_SIZE as u64,
			_ => self.ahci.mmio_base as u64 + crate::ahci::MMIO_SIZE as u64,
		};
		if !matches!(len, 1 | 2 | 4 | 8) || a + len as u64 > end {
			return None;
		}
		Some((dev, off))
	}

	/// Marks a physical page as holding compiled code: the next guest write to it is
	/// recorded in `code_writes` and the watch is dropped until the JIT sets it again.
	pub fn watch_code_page(&mut self, phys: u64) {
		let p = (phys >> 12) as usize;
		if self.code_pages.len() <= p / 64 {
			self.code_pages.resize(p / 64 + 1, 0);
		}
		self.code_pages[p / 64] |= 1 << (p % 64);
	}

	#[inline]
	fn note_code_write(&mut self, a: u64, n: usize) {
		if n == 0 || self.code_pages.is_empty() {
			return;
		}
		let end = a.saturating_add((n - 1) as u64);
		let (p0, p1) = ((a >> 12) as usize, (end >> 12) as usize);
		for p in p0..=p1 {
			if let Some(w) = self.code_pages.get_mut(p / 64) {
				if *w & (1 << (p % 64)) != 0 {
					*w &= !(1 << (p % 64));
					self.code_writes.push(p as u32);
				}
			}
		}
	}

	fn after_device_write(&mut self) {
		if let Some(m) = self.svga.take_legacy_mode() {
			if !self.svga.is_resize_hold_active() {
				self.svga.clear_mode_switch_hold();
			}
			self.vga.set_mode(&mut self.ram, m);
		}
		for (slot, func, off, base) in std::mem::take(&mut self.pci.relocated) {
			if (slot, func) == (1, 1) && off == 0x20 {
				self.ide.relocate_bus_master(base as u16);
			} else if (slot, func) == (1, 2) && off == 0x20 {
				self.usb_tablet.relocate_io_base(base as u16);
			} else if (slot, func) == (2, 0) {
				if off == 0x10 {
					self.svga.relocate_lfb(base);
				} else if off == 0x18 {
					self.svga.relocate_mmio(base);
				}
			} else if (slot, func) == (3, 0) {
				if self.slot3_is_e1000() {
					if off == 0x10 {
						self.e1000.relocate_mmio(base);
					} else if off == 0x14 {
						self.e1000.relocate_io(base as u16);
					}
				} else if off == 0x10 {
					self.ne2000.relocate_pci_base(base as u16);
				}
			} else if (slot, func) == (crate::dc21x4::PCI_SLOT, 0) && off == 0x10 {
				self.dc21x4.relocate_io_base(base as u16);
			} else if (slot, func) == (4, 0) && off == 0x24 {
				self.ahci.relocate_mmio(base);
			} else if (slot, func) == (5, 0) {
				if off == 0x10 {
					self.vmm_dev.relocate_io_base(base as u16);
				} else if off == 0x14 {
					self.vmm_dev.relocate_mmio_base(base);
				}
			} else if (slot, func) == (6, 0) {
				if off == 0x10 {
					self.ac97.nam_base = base as u16;
				} else if off == 0x14 {
					self.ac97.nabm_base = base as u16;
				}
			}
		}
	}
}

impl Bus for Hw {
	#[inline]
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		let a = self.a20(addr);
		if self.plain_ram(a, buf.len()) {
			let s = a as usize;
			buf.copy_from_slice(&self.ram[s..s + buf.len()]);
			return true;
		}
		if self.ram.is_chunked_range(a, buf.len()) && self.ram.read_phys(a, buf) {
			return true;
		}
		if a >= 0xA0000 && a + buf.len() as u64 <= 0xC0000 && (a >= 0xB0000 || !self.svga.banked_enabled()) {
			if buf.len() <= 4 && self.vga.is_s3_mmio_enabled() && crate::s3_trio64::S3Trio64::is_mmio_addr(a) {
				let v = self.s3.mmio_read((a - crate::s3_trio64::S3_MMIO_BASE) as u32, buf.len() as u8);
				let bytes = v.to_le_bytes();
				buf.copy_from_slice(&bytes[..buf.len()]);
				return true;
			}
			self.vga.read_mem_slice(&self.ram, a as u32, buf);
			return true;
		}
		if let Some((dev, off)) = self.mmio_dev_access(a, buf.len()) {
			if dev == 2 && buf.len() == 8 {
				let v = self.hpet.read64(&mut self.irq, off);
				self.service();
				buf.copy_from_slice(&v.to_le_bytes());
			} else if buf.len() == 8 {
				let lo = self.mmio_dev_read(dev, off, 4);
				let hi = self.mmio_dev_read(dev, off + 4, 4);
				buf.copy_from_slice(&(lo as u64 | (hi as u64) << 32).to_le_bytes());
			} else {
				let v = self.mmio_dev_read(dev, off, buf.len() as u8);
				buf.copy_from_slice(&v.to_le_bytes()[..buf.len()]);
			}
			return true;
		}
		let lfb = self.svga.lfb_base as u64;
		if self.vga.is_s3_mmio_enabled() {
			let s3_lfb = self.vga.s3_lfb_base() as u64;
			if a >= s3_lfb && a + buf.len() as u64 <= s3_lfb.saturating_add(crate::s3_trio64::S3_VRAM_BYTES as u64) {
				let off = (a - s3_lfb) as usize;
				if off + buf.len() <= self.svga.vram.len() {
					buf.copy_from_slice(&self.svga.vram[off..off + buf.len()]);
				} else {
					buf.fill(0xFF);
				}
				return true;
			}
		}
		if a >= lfb && a + buf.len() as u64 <= self.svga_lfb_end() {
			self.svga.lfb_read((a - lfb) as u32, buf);
			return true;
		}
		for (i, b) in buf.iter_mut().enumerate() {
			*b = self.read_byte(a + i as u64);
		}
		true
	}

	#[inline]
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		let a = self.a20(addr);
		if self.plain_ram(a, data.len()) {
			let s = a as usize;
			self.ram[s..s + data.len()].copy_from_slice(data);
			self.note_code_write(a, data.len());
			return true;
		}
		if self.ram.is_chunked_range(a, data.len()) {
			let _ = self.ram.write_phys(a, data);
			self.note_code_write(a, data.len());
			return true;
		}
		if a >= 0xA0000 && a + data.len() as u64 <= 0xC0000 && (a >= 0xB0000 || !self.svga.banked_enabled()) {
			if data.len() <= 4 && self.vga.is_s3_mmio_enabled() && crate::s3_trio64::S3Trio64::is_mmio_addr(a) {
				let mut b = [0u8; 4];
				b[..data.len()].copy_from_slice(data);
				self.s3.mmio_write((a - crate::s3_trio64::S3_MMIO_BASE) as u32, data.len() as u8, u32::from_le_bytes(b), &mut self.svga.vram);
				return true;
			}
			// Vista vga.sys/vgapnp.sys writes planar VGA memory directly to 0xA0000 while
			// bootmgr's DISPI_LFB_ENABLED (0x41) is still set; switch rendering to VGA.
			// Preserve an active orchestrated resize hold so XP's ChangeDisplaySettings probe
			// write to 0xA0000 does not disarm VRAM re-striding.
			if a < 0xB0000 && self.svga.is_lfb_enabled() {
				self.svga.io_write(0x1CE, 2, 4);
				self.svga.io_write(0x1CF, 2, 0);
				if !self.svga.is_resize_hold_active() {
					self.svga.clear_mode_switch_hold();
				}
				self.vga.enter_planar_640x480_preserving_regs();
			}
			self.vga.write_mem_slice(&mut self.ram, a as u32, data);
			return true;
		}
		if let Some((dev, off)) = self.mmio_dev_access(a, data.len()) {
			let mut b = [0u8; 8];
			b[..data.len()].copy_from_slice(data);
			if dev == 2 && data.len() == 8 {
				self.hpet.write64(off, u64::from_le_bytes(b));
				self.service();
			} else if data.len() == 8 {
				self.mmio_dev_write(dev, off, 4, u32::from_le_bytes(b[..4].try_into().unwrap()));
				self.mmio_dev_write(dev, off + 4, 4, u32::from_le_bytes(b[4..].try_into().unwrap()));
			} else {
				self.mmio_dev_write(dev, off, data.len() as u8, u32::from_le_bytes(b[..4].try_into().unwrap()));
			}
			return true;
		}
		let lfb = self.svga.lfb_base as u64;
		if self.vga.is_s3_mmio_enabled() {
			let s3_lfb = self.vga.s3_lfb_base() as u64;
			if a >= s3_lfb && a + data.len() as u64 <= s3_lfb.saturating_add(crate::s3_trio64::S3_VRAM_BYTES as u64) {
				let off = (a - s3_lfb) as usize;
				if off + data.len() <= self.svga.vram.len() {
					self.svga.vram[off..off + data.len()].copy_from_slice(data);
				}
				return true;
			}
		}
		if a >= lfb && a + data.len() as u64 <= self.svga_lfb_end() {
			self.svga.lfb_write((a - lfb) as u32, data);
			return true;
		}
		for (i, b) in data.iter().enumerate() {
			self.write_byte(a + i as u64, *b);
		}
		true
	}

	fn peek(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		let a = self.a20(addr);
		let Some(end) = a.checked_add(buf.len() as u64) else {
			return false;
		};
		if end <= self.ram.len() as u64 && !(a < 0xC0000 && end > 0xA0000) {
			buf.copy_from_slice(&self.ram[a as usize..end as usize]);
			return true;
		}
		if !(a < 0xC0000 && end > 0xA0000) && self.ram.contains_range(a, buf.len()) {
			return self.ram.read_phys(a, buf);
		}
		if let Some(rom) = self.bios_rom.as_ref() {
			let top = crate::ram::HIGH_RAM_BASE;
			if let Some(base) = top.checked_sub(rom.len() as u64) {
				if a >= base && end <= top {
					let off = (a - base) as usize;
					buf.copy_from_slice(&rom[off..off + buf.len()]);
					return true;
				}
			}
		}
		false
	}

	fn io_read(&mut self, port: u16, size: u8) -> u32 {
		// ISA POST / I/O delay ports (0x80, 0xE9, 0xED): zero-cost no-op fast path.
		if matches!(port, 0x80 | 0xE9 | 0xED) {
			return match size {
				1 => 0xFF,
				2 => 0xFFFF,
				_ => 0xFFFF_FFFF,
			};
		}
		if PciBus::owns_port(port) {
			return self.pci.io_read(port, size);
		}
		if Svga::owns_port(port) {
			return self.svga.io_read(port, size);
		}
		if port == crate::seamless_bridge::SEAMLESS_PORT_DATA && size == 4 {
			return self.seamless_bridge.read_data_dword();
		}
		if size > 1 {
			if let Some(v) = self.dev_in(port, size) {
				return v;
			}
			// memory.ts in32 splits into two in16, each decoded again
			if size == 4 {
				return self.io_read(port, 2) | self.io_read(port.wrapping_add(2), 2) << 16;
			}
		}
		let mut v = 0u32;
		for i in 0..size {
			v |= (self.io_read8(port.wrapping_add(i as u16)) as u32) << (i * 8);
		}
		v
	}

	fn io_write(&mut self, port: u16, size: u8, value: u32) {
		// ISA POST / I/O delay ports (0x80, 0xE9, 0xED): zero-cost no-op fast path.
		if matches!(port, 0x80 | 0xE9 | 0xED) {
			return;
		}
		// 1-byte writes to 0xCF9 target ACPI RESET_REG before PCI config space decodes 0xCF8..=0xCFF.
		if port == crate::acpi::ACPI_RESET_REG_PORT && size == 1 && self.dev_out(port, size, value) {
			return;
		}
		if PciBus::owns_port(port) {
			self.pci.io_write(port, size, value);
			self.after_device_write();
			return;
		}
		if Svga::owns_port(port) {
			self.svga.io_write(port, size, value);
			self.after_device_write();
			return;
		}
		if port == crate::seamless_bridge::SEAMLESS_PORT_DATA && size == 4 {
			self.seamless_bridge.write_data_dword(value);
			return;
		}
		if size > 1 {
			if self.dev_out(port, size, value) {
				return;
			}
			if size == 4 {
				self.io_write(port, 2, value & 0xFFFF);
				self.io_write(port.wrapping_add(2), 2, value >> 16);
				return;
			}
		}
		for i in 0..size {
			self.io_write8(port.wrapping_add(i as u16), (value >> (i * 8)) as u8);
		}
	}

	fn vmware_backdoor(&mut self, regs: &mut [u32; 6]) -> bool {
		self.vmware_backdoor_impl(regs)
	}
}

impl GuestPhysMem64 for Hw {
	fn size(&self) -> usize {
		self.ram.total_size().min(usize::MAX as u64) as usize
	}

	fn read_phys_bytes(&self, pa: u64, out: &mut [u8]) -> bool {
		self.ram.read_phys(pa, out)
	}

	fn write_phys_bytes(&mut self, pa: u64, data: &[u8]) -> bool {
		self.ram.write_phys(pa, data)
	}

	fn note_code_write(&mut self, pa: u64, len: usize) {
		if len > 0 {
			Hw::note_code_write(self, pa, len);
		}
	}
}

/// View over the RAM page section of a serialized VDS1 buffer so `&self` trap scrubbers
/// implementing `GuestPhysMem64` (such as `Hle64Bridge::unpatch_all_into`) can restore
/// original guest bytes in place without mutating live RAM or cloning guest memory.
struct Vds1PhysMem<'a> {
	vds: &'a mut [u8],
	ram_size: usize,
	pages: HashMap<u32, usize>,
}

impl<'a> Vds1PhysMem<'a> {
	fn new(vds: &'a mut [u8], total_ram_bytes: u64) -> Option<Self> {
		if vds.len() < 16 || &vds[0..4] != b"VDS1" {
			return None;
		}
		let meta_len = u32::from_le_bytes([vds[8], vds[9], vds[10], vds[11]]) as usize;
		let ram_sec = 12usize.checked_add(meta_len)?;
		if ram_sec.checked_add(4)? > vds.len() {
			return None;
		}
		let page_count = u32::from_le_bytes([
			vds[ram_sec],
			vds[ram_sec + 1],
			vds[ram_sec + 2],
			vds[ram_sec + 3],
		]) as usize;
		const PAGE: usize = snapshot::PAGE;
		const STRIDE: usize = 4 + PAGE;
		let mut pos = ram_sec + 4;
		let mut pages = HashMap::with_capacity(page_count.min(65_536));
		for _ in 0..page_count {
			if pos.checked_add(STRIDE).is_none_or(|end| end > vds.len()) {
				break;
			}
			let page_idx = u32::from_le_bytes([vds[pos], vds[pos + 1], vds[pos + 2], vds[pos + 3]]);
			pages.insert(page_idx, pos + 4);
			pos += STRIDE;
		}
		Some(Self {
			vds,
			ram_size: total_ram_bytes.min(usize::MAX as u64) as usize,
			pages,
		})
	}
}

impl GuestPhysMem64 for Vds1PhysMem<'_> {
	fn size(&self) -> usize {
		self.ram_size
	}

	fn read_phys_bytes(&self, pa: u64, out: &mut [u8]) -> bool {
		let mut done = 0usize;
		let mut addr = pa;
		while done < out.len() {
			let Ok(page_idx) = u32::try_from(addr >> 12) else {
				return false;
			};
			let page_off = (addr & 0xFFF) as usize;
			let take = (snapshot::PAGE - page_off).min(out.len() - done);
			if let Some(&data_pos) = self.pages.get(&page_idx) {
				out[done..done + take].copy_from_slice(&self.vds[data_pos + page_off..data_pos + page_off + take]);
			} else {
				out[done..done + take].fill(0);
			}
			done += take;
			addr = addr.saturating_add(take as u64);
		}
		true
	}

	fn write_phys_bytes(&mut self, pa: u64, data: &[u8]) -> bool {
		let mut done = 0usize;
		let mut addr = pa;
		while done < data.len() {
			let Ok(page_idx) = u32::try_from(addr >> 12) else {
				return false;
			};
			let page_off = (addr & 0xFFF) as usize;
			let take = (snapshot::PAGE - page_off).min(data.len() - done);
			if let Some(&data_pos) = self.pages.get(&page_idx) {
				self.vds[data_pos + page_off..data_pos + page_off + take].copy_from_slice(&data[done..done + take]);
			}
			done += take;
			addr = addr.saturating_add(take as u64);
		}
		true
	}
}

/// The CPU's view: hardware plus the BIOS reached through `FE 38 id` traps.
pub struct Board {
	pub hw: Hw,
	pub bios: Bios,
	/// win32k.sys entry points run as host code (`FE 38 C0`, see win32k_hle.rs)
	pub win32k: Win32kHle,
	/// 64-bit live in-VM HRT trap bridge (see hle64.rs)
	pub hle64: Hle64Bridge,
	/// Live guest display resizer (`FE 38 C1`/`C2`, see display_resize.rs)
	pub display_resize: DisplayResizer,
	/// Live guest display resizer for real-mode planar VGA Windows (`FE 38 C5`/`C6`, see win30_display_resize.rs)
	pub win30_display_resize: Win30DisplayResizer,
	/// 32-bit Windows PE32 live Rust export replacer (`FE 38 C3`, see live_rust_replace.rs)
	pub rust_replace: LiveRustReplacer,
}

impl Bus for Board {
	#[inline]
	fn read(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		self.hw.read(addr, buf)
	}
	#[inline]
	fn write(&mut self, addr: u64, data: &[u8]) -> bool {
		self.hw.write(addr, data)
	}
	fn peek(&mut self, addr: u64, buf: &mut [u8]) -> bool {
		self.hw.peek(addr, buf)
	}
	fn io_read(&mut self, port: u16, size: u8) -> u32 {
		self.hw.io_read(port, size)
	}
	fn io_write(&mut self, port: u16, size: u8, value: u32) {
		self.hw.io_write(port, size, value)
	}
	fn vmware_backdoor(&mut self, regs: &mut [u32; 6]) -> bool {
		self.hw.vmware_backdoor(regs)
	}
	fn cpuid(&mut self, leaf: u32, sub: u32) -> Option<[u32; 4]> {
		if leaf == VIBEOS_HOST_LAUNCH_CPUID_LEAF {
			self.hw.write_host_launch_byte((sub & 0xFF) as u8);
			return Some([0x5649_4245, 0x4F53_4C43, 0, 0]);
		}
		self.hw.hyperv.cpuid(leaf)
	}
	fn msr_read(&mut self, idx: u32) -> Option<u64> {
		if (0x800..=0x83F).contains(&idx) {
			if !self.hw.active_lapic().x2apic_enabled {
				return None;
			}
			if idx == 0x802 {
				// x2APIC ID MSR returns the unshifted 32-bit APIC ID.
				return Some(self.hw.active_lapic().apic_id as u64);
			}
			if idx == 0x830 {
				let apic = self.hw.active_lapic();
				let lo = apic.read32(0x300) as u64;
				let hi = apic.x2apic_icr_dest as u64;
				return Some(lo | (hi << 32));
			}
			let reg = (idx - 0x800) << 4;
			return Some(self.hw.active_lapic().read32(reg) as u64);
		}
		if idx == 0x6E0 {
			return Some(self.hw.active_lapic().tsc_deadline);
		}
		if idx == HV_X64_MSR_TIME_REF_COUNT {
			let (lo, hi) = self.hw.hyperv.read_time_ref_count_ns(self.hw.now_ns);
			return Some(lo as u64 | ((hi as u64) << 32));
		}
		if idx == HV_X64_MSR_REFERENCE_TSC {
			let (lo, hi) = self.hw.hv_ref_tsc.read_msr();
			return Some(lo as u64 | ((hi as u64) << 32));
		}
		if idx == HV_X64_MSR_APIC_ASSIST_PAGE {
			let (lo, hi) = self.hw.active_lapic().assist.as_ref().map(|a| a.read_msr()).unwrap_or((0, 0));
			return Some(lo as u64 | ((hi as u64) << 32));
		}
		if (0x4000_0000..=0x4000_00FF).contains(&idx) {
			let tpr = self.hw.active_lapic().read32(0x080);
			let vp_idx = self.hw.active_lapic().apic_id;
			let now_ms = self.hw.now_ns as f64 / 1e6;
			let cycles = self.hw.current_tsc as u32;
			if let Some((lo, hi)) = self.hw.hyperv.read_msr(idx, vp_idx, cycles, now_ms, Some(tpr)) {
				return Some(lo as u64 | ((hi as u64) << 32));
			}
		}
		None
	}
	fn msr_write(&mut self, idx: u32, value: u64) -> bool {
		let lo = value as u32;
		let hi = (value >> 32) as u32;
		if idx == 0x1B {
			self.hw.active_lapic_mut().x2apic_enabled = (value & (1 << 10)) != 0;
			return false;
		}
		if (0x800..=0x83F).contains(&idx) {
			if !self.hw.active_lapic().x2apic_enabled {
				return false;
			}
			let reg = (idx - 0x800) << 4;
			if reg == 0x300 {
				// x2APIC MSR 0x830 places the 32-bit destination APIC ID in bits 63:32.
				self.hw.active_lapic_write32(0x310, (hi & 0xFF) << 24);
				self.hw.active_lapic_mut().x2apic_icr_dest = hi;
				self.hw.active_lapic_write32(0x300, lo);
			} else {
				self.hw.active_lapic_write32(reg, lo);
			}
			self.hw.service();
			return true;
		}
		if idx == 0x6E0 {
			self.hw.active_lapic_mut().write_tsc_deadline(value);
			let now_tsc = self.hw.current_tsc;
			if self.hw.active_lapic_mut().check_tsc_deadline(now_tsc) {
				if self.hw.active_cpu == 0 {
					self.hw.wake = true;
				} else {
					let ap = self.hw.active_cpu - 1;
					self.hw.ap_pending[ap].wake = true;
					self.hw.has_ap_pending = true;
				}
			}
			return true;
		}
		if idx == HV_X64_MSR_REFERENCE_TSC {
			self.hw.hv_ref_tsc.write_msr(lo, hi, Some(&mut self.hw.ram));
			if self.hw.hv_ref_tsc.enabled {
				let gpa = self.hw.hv_ref_tsc.gpa;
				self.hw.note_code_write(gpa, HV_PAGE_SIZE);
			}
			return true;
		}
		if idx == HV_X64_MSR_APIC_ASSIST_PAGE {
			self.hw.active_lapic_write_assist_msr(lo, hi);
			return true;
		}
		if (0x4000_0000..=0x4000_00FF).contains(&idx) && self.hw.hyperv.write_msr(idx, lo, hi) {
			if !self.hw.hyperv.apic_ops.is_empty() {
				let mut ops = std::mem::take(&mut self.hw.hyperv.apic_ops);
				for op in ops.drain(..) {
					match op {
						HvApicOp::Eoi => self.hw.active_lapic_write32(0x0B0, 0),
						HvApicOp::IcrWrite(icr_lo, icr_hi) => {
							self.hw.active_lapic_write32(0x310, icr_hi);
							self.hw.active_lapic_write32(0x300, icr_lo);
						}
						HvApicOp::TprWrite(tpr) => self.hw.active_lapic_write32(0x080, tpr),
					}
				}
				if self.hw.hyperv.apic_ops.is_empty() {
					self.hw.hyperv.apic_ops = ops;
				}
				self.hw.service();
			}
			return true;
		}
		false
	}
	fn callback(&mut self, cpu: &mut Cpu, id: u8) -> bool {
		if id == CB_RUST_REPLACE && self.rust_replace.enabled {
			return self.rust_replace.callback(cpu, &mut self.hw);
		}
		if id == CB_DISPLAY_RESIZE || id == CB_DISPLAY_RESIZE_RET {
			return self.display_resize.callback(cpu, &mut self.hw, id);
		}
		if id == CB_WIN30_RESIZE || id == CB_WIN30_RESIZE_RET {
			return self.win30_display_resize.callback(cpu, &mut self.hw, id);
		}
		if id == CB_GUEST_HLE && self.win32k.enabled {
			return self.win32k.callback(cpu, &mut self.hw);
		}
		if self.hle64.is_active() && cpu.mode == Mode::Bits64 && self.hle64.handle_trap(cpu, &mut self.hw) {
			return true;
		}
		let handled = self.bios.callback(cpu, &mut self.hw, id);
		if handled {
			self.win30_display_resize.on_bios_callback(cpu, &mut self.hw);
		}
		handled
	}
}

/// Maximum virtual CPUs per guest machine (matches xAPIC/MADT 64-CPU topology).
pub const MAX_VCPUS: u32 = 64;

/// Returns the host OS logical CPU count clamped to `1..=MAX_VCPUS`.
pub fn host_cpu_count() -> u32 {
	#[cfg(not(target_arch = "wasm32"))]
	{
		std::thread::available_parallelism()
			.map(|n| n.get() as u32)
			.unwrap_or(4)
			.clamp(1, MAX_VCPUS)
	}
	#[cfg(target_arch = "wasm32")]
	{
		8
	}
}

/// Resolves a requested vCPU count (`0` = full host OS CPU pool) into `1..=MAX_VCPUS`.
#[inline]
pub fn resolve_cpu_count(requested: u32) -> u32 {
	if requested == 0 {
		host_cpu_count()
	} else {
		requested.clamp(1, MAX_VCPUS)
	}
}

pub struct MachineConfig {
	/// Disks by BIOS drive number (0x00 floppy A:, 0x80 first hard disk).
	pub disks: Vec<(u8, Disk)>,
	/// When true (default on native), ignores artificial CPU/RAM/VRAM caps and allows
	/// using the full host OS CPU pool and on-demand sparse RAM/VRAM.
	pub unrestricted_resources: bool,
	/// Optional guest vCPU count floor (`Some(0)` = `host_cpu_count()`). On snapshot restore,
	/// the snapshot's guest vCPU count is always preserved verbatim as a minimum so Windows
	/// `KPRCB[0..N-1]` structures never BSOD when resuming on a smaller host.
	pub cpu_count: Option<u32>,
	/// Optional host worker thread cap (`None` = `host_cpu_count()`). Decoupled from guest
	/// vCPU count so a 32-vCPU snapshot resumed on a 4-core host multiplexes runnable vCPUs
	/// across 4 host threads without thread thrashing.
	pub host_worker_threads: Option<u32>,
	/// Optional guest RAM size override in bytes (sparse on-demand via `ChunkedRam`).
	pub ram_size: Option<u64>,
	/// Optional SVGA VRAM size override in bytes (sparse on-demand above flat cap).
	pub vram_size: Option<u64>,
	/// When true, disable the UHCI USB keyboard on root hub port 2 (`0x12`) and bind
	/// the UAC1 USB audio device there instead (leaving keyboard input on PS/2 i8042).
	/// Defaults to false so existing snapshots and tests keep their port layout.
	pub usb_audio_port2: bool,
}

impl Default for MachineConfig {
	fn default() -> Self {
		MachineConfig {
			disks: Vec::new(),
			unrestricted_resources: cfg!(not(target_arch = "wasm32")),
			cpu_count: None,
			host_worker_threads: None,
			ram_size: None,
			vram_size: None,
			usb_audio_port2: false,
		}
	}
}

/// Configuration for cold-booting a `Machine` without a VDS1 snapshot.
pub struct ColdBootConfig {
	/// Total guest RAM in bytes (default 64 MiB; supports 64 GiB+ via sparse `ChunkedRam`).
	pub ram_size: u64,
	/// Number of virtual CPUs (default 1; `0` = full host OS CPU pool via `host_cpu_count()`).
	pub cpu_count: u32,
	/// SVGA VRAM size in bytes (default 16 MiB; supports up to 8 GiB via sparse VRAM).
	pub vram_size: u64,
	/// When true (default on native), ignores artificial CPU/RAM/VRAM caps.
	pub unrestricted_resources: bool,
	/// Optional host worker thread cap (`None` = `host_cpu_count()`).
	pub host_worker_threads: Option<u32>,
	/// Disks attached by BIOS drive number (0x00 floppy A:, 0x01 floppy B:,
	/// 0x80 primary IDE master, 0x81 primary IDE slave, 0xE0 CD-ROM ISO).
	pub disks: Vec<(u8, Disk)>,
	/// Optional system BIOS ROM image (e.g. 64 KiB, 128 KiB, or 256 KiB SeaBIOS/Bochs BIOS).
	/// Loaded at the top of the 1 MiB BIOS region (`0x100000 - min(len, 0x20000)`) and aliased
	/// at the top of 4 GiB (`0x100000000 - len`). When present, the BSP resets to real-mode
	/// `CS=0xF000, IP=0xFFF0`.
	pub bios_rom: Option<Vec<u8>>,
	/// Optional VGA Option ROM image, loaded at `0xC0000`.
	pub vga_bios_rom: Option<Vec<u8>>,
	/// Preferred boot drive when `bios_rom` is `None` (default: auto-select first attached
	/// among 0x00, 0x80, 0xE0).
	pub boot_drive: Option<u8>,
	/// Optional flat RAM cap override in bytes (`0` = platform default: 2 GiB native,
	/// 128 MiB wasm32). Bytes beyond this cap use lazy 4 MiB chunked RAM.
	pub flat_ram_cap: usize,
	/// Expose Intel 82540EM (e1000) at PCI 00:03.0 when true, or Realtek RTL8029AS (NE2000 PCI) when false.
	pub enable_e1000: bool,
	/// Expose VirtualBox VMMDev (80EE:CAFE) at PCI 00:05.0 on cold boot.
	pub enable_vmmdev: bool,
}

impl Default for ColdBootConfig {
	fn default() -> Self {
		ColdBootConfig {
			ram_size: 64 << 20,
			cpu_count: 1,
			vram_size: 16 << 20,
			unrestricted_resources: cfg!(not(target_arch = "wasm32")),
			host_worker_threads: None,
			disks: Vec::new(),
			bios_rom: None,
			vga_bios_rom: None,
			boot_drive: None,
			flat_ram_cap: 0,
			enable_e1000: true,
			enable_vmmdev: true,
		}
	}
}

impl ColdBootConfig {
	pub fn with_ram_size(mut self, bytes: u64) -> Self {
		self.ram_size = bytes;
		self
	}

	/// Sets the guest vCPU count (`0` = full host OS CPU pool via `host_cpu_count()`,
	/// otherwise clamped to `1..=MAX_VCPUS`).
	pub fn with_cpu_count(mut self, count: u32) -> Self {
		self.cpu_count = count;
		self
	}

	pub fn with_vram_size(mut self, bytes: u64) -> Self {
		self.vram_size = bytes;
		self
	}

	pub fn with_unrestricted_resources(mut self, unrestricted: bool) -> Self {
		self.unrestricted_resources = unrestricted;
		self
	}

	pub fn with_host_worker_threads(mut self, threads: u32) -> Self {
		self.host_worker_threads = Some(threads.clamp(1, MAX_VCPUS));
		self
	}

	pub fn with_disk(mut self, drive: u8, disk: Disk) -> Self {
		self.disks.push((drive, disk));
		self
	}

	pub fn with_bios_rom(mut self, rom: Vec<u8>) -> Self {
		self.bios_rom = Some(rom);
		self
	}

	pub fn with_vga_bios_rom(mut self, rom: Vec<u8>) -> Self {
		self.vga_bios_rom = Some(rom);
		self
	}

	pub fn with_boot_drive(mut self, drive: u8) -> Self {
		self.boot_drive = Some(drive);
		self
	}

	pub fn with_flat_ram_cap(mut self, cap: usize) -> Self {
		self.flat_ram_cap = cap;
		self
	}
}

#[derive(Clone, Copy, Debug, Default)]
pub struct RunStats {
	pub instructions: u64,
	pub halted: bool,
	pub elapsed: Duration,
}

struct PerfBreakdown {
	enabled: bool,
	block_exec_ns: u64,
	block_calls: u64,
	interp_fallback_ns: u64,
	interp_steps: u64,
	device_tick_ns: u64,
	hooks_ns: u64,
	hle64_ns: u64,
	hle64_traps: u64,
	irq_ns: u64,
	slice_total_ns: u64,
}

impl PerfBreakdown {
	fn from_env() -> Self {
		Self {
			enabled: std::env::var("VIBE_PERF_BREAKDOWN").is_ok_and(|v| v == "1"),
			block_exec_ns: 0,
			block_calls: 0,
			interp_fallback_ns: 0,
			interp_steps: 0,
			device_tick_ns: 0,
			hooks_ns: 0,
			hle64_ns: 0,
			hle64_traps: 0,
			irq_ns: 0,
			slice_total_ns: 0,
		}
	}
}

pub struct Machine {
	pub cpu: Cpu,
	/// Application processors (APs 1..N-1), matching `board.hw.ap_lapics`.
	pub ap_cpus: Vec<Cpu>,
	/// True while an AP is in Intel wait-for-SIPI state (after reset/INIT, before first SIPI).
	ap_wait_for_sipi: Vec<bool>,
	pub board: Board,
	/// Ring 3 `#UD` illegal instruction guard and fallback emulator.
	pub ud_intercept: UdInterceptor,
	/// One-shot flag so Win3.1 (INT 2Fh AX=1689h) and Win98 (VMPoll V86 #UD)
	/// halt until the next IRQ and then execute the idle instruction on wakeup.
	idle_halt_resume: bool,
	/// The last unimplemented instructions met (deduplicated), for the host to report.
	pub unimplemented: Vec<String>,
	/// Host time the PIT was last advanced to, and the fractional PIT clocks owed.
	pit_time: Instant,
	pit_frac: f64,
	start: Instant,
	pub total_instructions: u64,
	/// Cumulative wall-clock nanoseconds spent in active guest execution inside `run_until`,
	/// excluding `HLT` sleep intervals.
	pub busy_ns: u64,
	/// Instructions left to trace to stderr (VIBEBOX_TRACE=N).
	pub trace: u64,
	/// Log every delivered IRQ to stderr (VIBEBOX_TRACE_IRQ set).
	pub trace_irq: bool,
	/// Compiled-code runner used by every run loop (see run_slice_with), e.g. vibe-jit.
	pub executor: Option<Box<dyn BlockExecutor>>,
	/// Unified mouse router and guest cursor suppression engine.
	pub mouse_engine: MouseEngine,
	/// Host worker thread pool size (decoupled from guest vCPU count so e.g. a 32-vCPU
	/// snapshot resumed on a 4-core host multiplexes runnable vCPUs across 4 host threads).
	pub host_worker_threads: u32,
	/// Whether artificial CPU/RAM/VRAM caps are lifted for this machine.
	pub unrestricted_resources: bool,
	/// Calibrated guest TSC frequency in Hz (`3 GHz` default, or `100 MHz` for restored legacy/vibeDos snapshots).
	tsc_freq_hz: u64,
	/// Sub-cycle nanosecond remainder accumulator for exact ns-to-TSC conversion.
	tsc_rem_ns: u64,
	/// Monotonic instruction-count TSC advance already visible via `effective_tsc()`,
	/// drained out of `advance_all_tsc_ns_net()` so RDTSC never double-counts icount.
	tsc_icount_debt: u64,
	/// Host-side JIT overhead nanoseconds drained from `executor` and deducted from
	/// the next `advance_time` call so JIT warmup stalls do not tick guest clocks at 1:1.
	pending_jit_stall_ns: u64,
	/// Per-instruction cap (ns) applied in `advance_time` while JIT warmup is active
	/// (background compile, AOT decode, or cold-block interpreter fallback storms).
	pending_jit_warmup_cap_ns: Option<u64>,
	/// Optional low-overhead sampling profiler and debugger (zero cost when `enabled == false`).
	pub profiler: Profiler,
	/// Cached VIBE_PERF_BREAKDOWN=1 accounting (zero overhead when unset).
	perf_breakdown: PerfBreakdown,
}

impl Drop for Machine {
	fn drop(&mut self) {
		if self.perf_breakdown.enabled {
			let p = &self.perf_breakdown;
			eprintln!(
				"[dev-breakdown] block_exec_ms={:.3} interp_fallback_ms={:.3} device_tick_ms={:.3} hooks_ms={:.3} (hle64_ms={:.3} hle64_traps={}) irq_ms={:.3} slice_total_ms={:.3} block_calls={} interp_steps={} total_insns={} busy_ms={:.3}",
				p.block_exec_ns as f64 / 1e6,
				p.interp_fallback_ns as f64 / 1e6,
				p.device_tick_ns as f64 / 1e6,
				p.hooks_ns as f64 / 1e6,
				p.hle64_ns as f64 / 1e6,
				p.hle64_traps,
				p.irq_ns as f64 / 1e6,
				p.slice_total_ns as f64 / 1e6,
				p.block_calls,
				p.interp_steps,
				self.total_instructions,
				self.busy_ns as f64 / 1e6,
			);
		}
	}
}

/// A runner for compiled guest blocks, installed with `Machine::executor`. `execute` has the
/// contract of the `block` closure of run_slice_with.
pub trait BlockExecutor: Send {
	fn execute(&mut self, cpu: &mut Cpu, board: &mut Board, max: u64) -> Option<u64>;

	/// Returns true (and clears the flag) when the preceding `execute` stopped because the next
	/// compiled block did not fit in the remaining slice budget, so callers with `done > 0` can
	/// end the slice cleanly instead of single-stepping the tail through the interpreter.
	fn take_budget_tail_yield(&mut self) -> bool {
		false
	}

	/// Returns and clears host-side JIT overhead nanoseconds (AOT open/decode, plan, inline
	/// compile, finalize, worker install, AOT enqueue stall) accumulated since the last call.
	fn take_host_stall_ns(&mut self) -> u64 {
		0
	}

	/// Returns true while background JIT compilation has jobs in flight.
	fn jit_warmup_active(&self) -> bool {
		false
	}

	/// Flushes any batched execution counters before a caller reads summary metrics.
	fn flush_stats(&mut self) {}
}

fn seg_attr(c: &Value) -> u16 {
	let mut a = num(c, "access") as u16 & 0xFF;
	if flag(c, "is32") || flag(c, "default32") {
		a |= ATTR_DB;
	}
	if flag(c, "isLong") {
		a |= ATTR_L;
	}
	if num(c, "granularity") != 0 {
		a |= ATTR_G;
	}
	a
}

fn sys_seg(c: &Value) -> SysSeg {
	SysSeg { selector: num(c, "selector") as u16, base: num(c, "base") & 0xFFFF_FFFF, limit: num(c, "limit") as u32, attr: seg_attr(c) }
}

fn export_seg_cache(base: u64, limit: u32, attr: u16) -> Value {
	let is32 = attr & ATTR_DB != 0;
	let is_long = attr & ATTR_L != 0;
	serde_json::json!({
		"base": base & 0xFFFF_FFFF,
		"limit": limit,
		"access": attr & 0xFF,
		"is32": is32,
		"isLong": is_long,
		"default32": if is32 { 1 } else { 0 },
		"granularity": if attr & ATTR_G != 0 { 1 } else { 0 },
	})
}

fn export_sys_seg(s: &SysSeg) -> Value {
	let is32 = s.attr & ATTR_DB != 0;
	serde_json::json!({
		"selector": s.selector,
		"base": s.base & 0xFFFF_FFFF,
		"limit": s.limit,
		"access": s.attr & 0xFF,
		"type": s.attr & 0xF,
		"is32": is32,
		"default32": if is32 { 1 } else { 0 },
		"granularity": if s.attr & ATTR_G != 0 { 1 } else { 0 },
	})
}

fn export_vmmouse_json(vm: &VmMouse) -> Value {
	let snap = vm.to_snapshot();
	let absolute = snap.get(9).copied().unwrap_or(0) != 0;
	let qlen = snap.get(17..21).map(|s| u32::from_le_bytes(s.try_into().unwrap()) as usize).unwrap_or(0);
	let mut queue = Vec::with_capacity(qlen);
	if let Some(words) = snap.get(21..21 + qlen * 4) {
		for chunk in words.chunks_exact(4) {
			queue.push(u32::from_le_bytes(chunk.try_into().unwrap()));
		}
	}
	serde_json::json!({
		"enabled": vm.is_enabled(),
		"absolute": absolute,
		"status": vm.status(),
		"queue": queue,
		"lastX": vm.last_x(),
		"lastY": vm.last_y(),
		"lastButtons": vm.last_buttons(),
	})
}

fn import_vmmouse_json(vm: &mut VmMouse, v: &Value) {
	let enabled = flag(v, "enabled");
	let absolute = flag(v, "absolute");
	let status = if v["status"].is_number() {
		(num(v, "status") & 0xFFFF) as u16
	} else if enabled {
		0
	} else {
		0xFFFF
	};
	let last_x = (num(v, "lastX") & 0xFFFF) as u16;
	let last_y = (num(v, "lastY") & 0xFFFF) as u16;
	let last_buttons = (num(v, "lastButtons") & 0x07) as u8;
	let queue = u32s(v, "queue");
	let limit = queue.len().min(vibe_io::hid::vmmouse::VMMOUSE_QUEUE_MAX_WORDS);
	let mut snap = Vec::with_capacity(21 + limit * 4);
	snap.extend_from_slice(b"VMMO");
	snap.extend_from_slice(&1u32.to_le_bytes());
	snap.push(u8::from(enabled));
	snap.push(u8::from(absolute));
	snap.extend_from_slice(&status.to_le_bytes());
	snap.extend_from_slice(&last_x.to_le_bytes());
	snap.extend_from_slice(&last_y.to_le_bytes());
	snap.push(last_buttons);
	snap.extend_from_slice(&(limit as u32).to_le_bytes());
	for &w in &queue[..limit] {
		snap.extend_from_slice(&w.to_le_bytes());
	}
	if vm.from_snapshot(&snap).is_err() {
		vm.reset();
	}
}

fn export_cpu(cpu: &Cpu) -> Value {
	let regs: Vec<u32> = cpu.gpr[..8].iter().map(|&r| r as u32).collect();
	let sregs: Vec<u32> = cpu.seg[..6].iter().map(|s| s.selector as u32).collect();
	let seg_cache: Vec<Value> = (0..6)
		.map(|i| export_seg_cache(cpu.seg[i].base, cpu.seg[i].limit, cpu.sys.seg_attr[i]))
		.collect();
	let dr: Vec<u32> = cpu.sys.dr.iter().map(|&d| d as u32).collect();
	let mut msrs: Vec<Value> = vec![
		serde_json::json!([0x1Bu32, cpu.sys.apic_base as u32, (cpu.sys.apic_base >> 32) as u32]),
		serde_json::json!([0x174u32, cpu.sys.sysenter_cs as u32, (cpu.sys.sysenter_cs >> 32) as u32]),
		serde_json::json!([0x175u32, cpu.sys.sysenter_esp as u32, (cpu.sys.sysenter_esp >> 32) as u32]),
		serde_json::json!([0x176u32, cpu.sys.sysenter_eip as u32, (cpu.sys.sysenter_eip >> 32) as u32]),
		serde_json::json!([0x277u32, cpu.sys.pat as u32, (cpu.sys.pat >> 32) as u32]),
		serde_json::json!([0xC000_0080u32, cpu.sys.efer as u32, (cpu.sys.efer >> 32) as u32]),
	];
	for (&idx, &v) in &cpu.sys.msrs {
		msrs.push(serde_json::json!([idx, v as u32, (v >> 32) as u32]));
	}
	let hex = |v: u64| format!("{:x}", v);
	let mut bank = serde_json::Map::new();
	bank.insert("efer".into(), Value::String(hex(cpu.sys.efer)));
	bank.insert("star".into(), Value::String(hex(cpu.sys.star)));
	bank.insert("lstar".into(), Value::String(hex(cpu.sys.lstar)));
	bank.insert("cstar".into(), Value::String(hex(cpu.sys.cstar)));
	bank.insert("sfmask".into(), Value::String(hex(cpu.sys.sfmask)));
	bank.insert("fsBase".into(), Value::String(hex(cpu.seg[FS].base)));
	bank.insert("gsBase".into(), Value::String(hex(cpu.seg[GS].base)));
	bank.insert("kernelGsBase".into(), Value::String(hex(cpu.sys.kernel_gs_base)));
	bank.insert("apicBase".into(), Value::String(hex(cpu.sys.apic_base)));
	bank.insert("pat".into(), Value::String(hex(cpu.sys.pat)));
	for (k, msr) in [("tscAux", 0xC000_0103u32), ("miscEnable", 0x1A0), ("xss", 0xDA0)] {
		if let Some(&v) = cpu.sys.msrs.get(&msr) {
			bank.insert(k.into(), Value::String(hex(v)));
		}
	}
	let long_active = cpu.sys.efer & vibe_cpu::system::EFER_LMA != 0 && cpu.sys.seg_attr[CS] & ATTR_L != 0;
	let mut out = serde_json::json!({
		"regs": regs,
		"eip": cpu.rip & 0xFFFF_FFFF,
		"eflags": cpu.rflags & 0xFFFF_FFFF,
		"mmu": {
			"cr0": cpu.sys.cr0,
			"cr2": cpu.sys.cr2,
			"cr3": cpu.sys.cr3,
			"cr4": cpu.sys.cr4,
		},
		"gdtr": { "base": cpu.sys.gdtr.base, "limit": cpu.sys.gdtr.limit },
		"idtr": { "base": cpu.sys.idtr.base, "limit": cpu.sys.idtr.limit },
		"ldtr": export_sys_seg(&cpu.sys.ldtr),
		"tr": export_sys_seg(&cpu.sys.tr),
		"sregs": sregs,
		"segCache": seg_cache,
		"dr": dr,
		"msrs": msrs,
		"msrBank": Value::Object(bank),
		"xcr0": cpu.sys.xcr0,
		"mxcsr": cpu.fpu.mxcsr,
		"halted": cpu.sys.halted,
		"irqInhibit": cpu.sys.inhibit,
		"apicId": cpu.sys.apic_id,
		"cpuCount": cpu.sys.cpu_count,
		"cycles": effective_tsc(cpu),
		"cpl": cpu.sys.cpl,
		"longMode64Active": long_active,
	});
	if cpu.sys.long_mode() {
		let regs64: Vec<Value> = cpu.gpr.iter().map(|&r| Value::String(hex(r))).collect();
		let dr64: Vec<Value> = cpu.sys.dr.iter().map(|&d| Value::String(hex(d))).collect();
		let mut xmm_bytes = Vec::with_capacity(256);
		for i in 0..16 {
			xmm_bytes.extend_from_slice(&cpu.fpu.xmm[i].to_le_bytes());
		}
		let mut x64_obj = serde_json::json!({
			"regs": regs64,
			"rip": hex(cpu.rip),
			"rflags": hex(cpu.rflags),
			"cr0": hex(cpu.sys.cr0),
			"cr2": hex(cpu.sys.cr2),
			"cr3": hex(cpu.sys.cr3),
			"cr4": hex(cpu.sys.cr4),
			"cr8": hex(cpu.sys.cr8),
			"dr": dr64,
			"gdtr": { "base": hex(cpu.sys.gdtr.base), "limit": cpu.sys.gdtr.limit },
			"idtr": { "base": hex(cpu.sys.idtr.base), "limit": cpu.sys.idtr.limit },
			"ldtr": { "selector": cpu.sys.ldtr.selector, "base": hex(cpu.sys.ldtr.base), "limit": cpu.sys.ldtr.limit },
			"tr": { "selector": cpu.sys.tr.selector, "base": hex(cpu.sys.tr.base), "limit": cpu.sys.tr.limit },
			"es": cpu.seg[ES].selector,
			"cs": cpu.seg[CS].selector,
			"ss": cpu.seg[SS].selector,
			"ds": cpu.seg[DS].selector,
			"fs": cpu.seg[FS].selector,
			"gs": cpu.seg[GS].selector,
			"cpl": cpu.sys.cpl,
			"halted": cpu.sys.halted,
			"mxcsr": cpu.fpu.mxcsr,
			"xcr0": cpu.sys.xcr0,
			"tsc": hex(effective_tsc(cpu)),
			"xmm": xmm_bytes,
			"msr": {
				"efer": hex(cpu.sys.efer),
				"star": hex(cpu.sys.star),
				"lstar": hex(cpu.sys.lstar),
				"cstar": hex(cpu.sys.cstar),
				"fmask": hex(cpu.sys.sfmask),
				"fsBase": hex(cpu.seg[FS].base),
				"gsBase": hex(cpu.seg[GS].base),
				"kernelGsBase": hex(cpu.sys.kernel_gs_base),
				"tscAux": hex(cpu.sys.msrs.get(&0xC000_0103).copied().unwrap_or(0)),
				"apicBase": hex(cpu.sys.apic_base),
				"pat": hex(cpu.sys.pat),
				"miscEnable": hex(cpu.sys.msrs.get(&0x1A0).copied().unwrap_or(0)),
			},
		});
		if cpu.fpu.ymmh.iter().any(|&v| v != 0) {
			let mut ymmh_bytes = Vec::with_capacity(256);
			for i in 0..16 {
				ymmh_bytes.extend_from_slice(&cpu.fpu.ymmh[i].to_le_bytes());
			}
			x64_obj["ymmh"] = serde_json::json!(ymmh_bytes);
		}
		out["x64"] = x64_obj;
	}
	out
}

fn hex_or_u64(v: &Value) -> Option<u64> {
	if let Some(s) = v.as_str() {
		u64::from_str_radix(s.trim_start_matches("0x").trim_start_matches("0X"), 16).ok()
	} else {
		v.as_u64()
	}
}

fn import_cpu(cpu: &mut Cpu, c: &Value) {
	for (i, r) in snapshot::u32s(c, "regs").iter().enumerate().take(8) {
		cpu.gpr[i] = *r as u64;
	}
	cpu.rip = num(c, "eip") & 0xFFFF_FFFF;
	cpu.rflags = (num(c, "eflags") & 0xFFFF_FFFF) | 2;
	let mmu = &c["mmu"];
	cpu.sys.cr0 = num(mmu, "cr0");
	cpu.sys.cr2 = num(mmu, "cr2");
	cpu.sys.cr3 = num(mmu, "cr3");
	cpu.sys.cr4 = num(mmu, "cr4");
	cpu.sys.gdtr = SysSeg { base: num(&c["gdtr"], "base"), limit: num(&c["gdtr"], "limit") as u32, ..Default::default() };
	cpu.sys.idtr = SysSeg { base: num(&c["idtr"], "base"), limit: num(&c["idtr"], "limit") as u32, ..Default::default() };
	cpu.sys.ldtr = sys_seg(&c["ldtr"]);
	let mut tr = sys_seg(&c["tr"]);
	// the TS keeps the TSS type separately from the access byte; make the access byte agree
	tr.attr = (tr.attr & !0xF) | (num(&c["tr"], "type") as u16 & 0xF);
	cpu.sys.tr = tr;
	let sregs = snapshot::u32s(c, "sregs");
	if let Some(cache) = c["segCache"].as_array() {
		for (i, s) in cache.iter().enumerate().take(6) {
			let attr = seg_attr(s);
			cpu.seg[i] = Segment { selector: *sregs.get(i).unwrap_or(&0) as u16, base: num(s, "base") & 0xFFFF_FFFF, limit: num(s, "limit") as u32, big: attr & ATTR_DB != 0 };
			cpu.sys.seg_attr[i] = attr;
		}
	}
	let drs = snapshot::u32s(c, "dr");
	for (i, d) in drs.iter().enumerate().take(8) {
		cpu.sys.dr[i] = *d as u64;
	}
	if let Some(msrs) = c["msrs"].as_array() {
		for m in msrs {
			let idx = m[0].as_u64().unwrap_or(0) as u32;
			let v = m[1].as_u64().unwrap_or(0) | (m[2].as_u64().unwrap_or(0) << 32);
			match idx {
				0x1B => cpu.sys.apic_base = v,
				0x174 => cpu.sys.sysenter_cs = v,
				0x175 => cpu.sys.sysenter_esp = v,
				0x176 => cpu.sys.sysenter_eip = v,
				0x277 => cpu.sys.pat = v,
				0xC000_0080 => cpu.sys.efer = v,
				_ => {
					cpu.sys.msrs.insert(idx, v);
				}
			}
		}
	}
	// UnifiedMsrBank keeps EFER and the syscall, segment base, PAT and misc MSRs as hex
	// strings beside `msrs`; without EFER.NXE a PAE kernel's NX PTEs read as reserved bits
	// and the first access through one is a page fault (XP: STOP 0x0A in SwapContext)
	let bank = &c["msrBank"];
	if bank.is_object() {
		let hex = |k: &str| bank[k].as_str().and_then(|v| u64::from_str_radix(v, 16).ok());
		if let Some(v) = hex("efer") {
			cpu.sys.efer = v;
		}
		for (k, slot) in [("star", &mut cpu.sys.star), ("lstar", &mut cpu.sys.lstar), ("cstar", &mut cpu.sys.cstar), ("sfmask", &mut cpu.sys.sfmask), ("kernelGsBase", &mut cpu.sys.kernel_gs_base), ("apicBase", &mut cpu.sys.apic_base), ("pat", &mut cpu.sys.pat)] {
			if let Some(v) = hex(k) {
				*slot = v;
			}
		}
		if flag(c, "longMode64Active") || cpu.sys.efer & vibe_cpu::system::EFER_LMA != 0 {
			if let Some(v) = hex("fsBase") {
				cpu.seg[FS].base = v;
			}
			if let Some(v) = hex("gsBase") {
				cpu.seg[GS].base = v;
			}
		}
		for (k, msr) in [("tscAux", 0xC000_0103u32), ("miscEnable", 0x1A0), ("xss", 0xDA0)] {
			if let Some(v) = hex(k) {
				cpu.sys.msrs.insert(msr, v);
				if msr == 0xC000_0103 {
					cpu.sys.tsc_aux = v as u32;
				}
			}
		}
	}
	if let Some(v) = hex_or_u64(&c["xcr0"]) {
		cpu.sys.xcr0 = v;
	}
	if c["mxcsr"].is_number() {
		cpu.fpu.mxcsr = num(c, "mxcsr") as u32;
	}
	cpu.fpu.import_json(c);
	cpu.sys.halted = flag(c, "halted");
	cpu.sys.inhibit = flag(c, "irqInhibit");
	cpu.sys.apic_id = num(c, "apicId") as u32;
	cpu.sys.cpu_count = (num(c, "cpuCount") as u32).max(1);
	cpu.sys.tsc = num(c, "cycles");
	let mut cpl = num(c, "cpl") as u8;
	if flag(c, "longMode64Active") {
		let x = &c["x64"];
		if x.is_object() {
			if let Some(regs) = x["regs"].as_array() {
				for (i, r) in regs.iter().enumerate().take(16) {
					if let Some(v) = hex_or_u64(r) {
						cpu.gpr[i] = v;
					}
				}
			}
			if let Some(v) = hex_or_u64(&x["rip"]) {
				cpu.rip = v;
			}
			if let Some(v) = hex_or_u64(&x["rflags"]) {
				cpu.rflags = v | 2;
			}
			if let Some(v) = hex_or_u64(&x["cr0"]) {
				cpu.sys.cr0 = v;
			}
			if let Some(v) = hex_or_u64(&x["cr2"]) {
				cpu.sys.cr2 = v;
			}
			if let Some(v) = hex_or_u64(&x["cr3"]) {
				cpu.sys.cr3 = v;
			}
			if let Some(v) = hex_or_u64(&x["cr4"]) {
				cpu.sys.cr4 = v;
			}
			if let Some(v) = hex_or_u64(&x["cr8"]) {
				cpu.sys.cr8 = v;
			}
			if let Some(drs) = x["dr"].as_array() {
				for (i, d) in drs.iter().enumerate().take(8) {
					if let Some(v) = hex_or_u64(d) {
						cpu.sys.dr[i] = v;
					}
				}
			}
			if x["gdtr"].is_object() {
				if let Some(b) = hex_or_u64(&x["gdtr"]["base"]) {
					cpu.sys.gdtr.base = b;
				}
				if let Some(l) = x["gdtr"]["limit"].as_u64() {
					cpu.sys.gdtr.limit = l as u32;
				}
			}
			if x["idtr"].is_object() {
				if let Some(b) = hex_or_u64(&x["idtr"]["base"]) {
					cpu.sys.idtr.base = b;
				}
				if let Some(l) = x["idtr"]["limit"].as_u64() {
					cpu.sys.idtr.limit = l as u32;
				}
			}
			if x["ldtr"].is_object() {
				if let Some(s) = x["ldtr"]["selector"].as_u64() {
					cpu.sys.ldtr.selector = s as u16;
				}
				if let Some(b) = hex_or_u64(&x["ldtr"]["base"]) {
					cpu.sys.ldtr.base = b;
				}
				if let Some(l) = x["ldtr"]["limit"].as_u64() {
					cpu.sys.ldtr.limit = l as u32;
				}
			}
			if x["tr"].is_object() {
				if let Some(s) = x["tr"]["selector"].as_u64() {
					cpu.sys.tr.selector = s as u16;
				}
				if let Some(b) = hex_or_u64(&x["tr"]["base"]) {
					cpu.sys.tr.base = b;
				}
				if let Some(l) = x["tr"]["limit"].as_u64() {
					cpu.sys.tr.limit = l as u32;
				}
			}
			for (idx, k) in [(ES, "es"), (CS, "cs"), (SS, "ss"), (DS, "ds"), (FS, "fs"), (GS, "gs")] {
				if let Some(sel) = x[k].as_u64() {
					let sel = sel as u16;
					cpu.seg[idx].selector = sel;
					if idx != CS {
						let rpl = sel & 3;
						if sel & !3 == 0 {
							cpu.sys.seg_attr[idx] = 0;
						} else {
							// Match the selector's privilege level so IRETQ/RETF does not
							// falsely invalidate Ring 3 data/FS/GS segments using stale
							// 32-bit segCache DPL=0 attributes.
							cpu.sys.seg_attr[idx] = 0x93 | (rpl << 5) | ATTR_DB | ATTR_G;
						}
					}
				}
			}
			// Flat 0 base for ES/CS/SS/DS in 64-bit mode; FS/GS bases come from MSRs.
			for idx in [ES, CS, SS, DS] {
				cpu.seg[idx].base = 0;
			}
			if let Some(v) = x["cpl"].as_u64() {
				cpl = (v & 3) as u8;
			}
			if let Some(h) = x["halted"].as_bool() {
				cpu.sys.halted = h;
			}
			if x["mxcsr"].is_number() {
				cpu.fpu.mxcsr = num(x, "mxcsr") as u32;
			}
			if let Some(v) = hex_or_u64(&x["xcr0"]) {
				cpu.sys.xcr0 = v;
			}
			if let Some(v) = hex_or_u64(&x["tsc"]) {
				cpu.sys.tsc = v;
			}
			if let Some(arr) = x["xmm"].as_array()
				&& arr.len() == 256
			{
				let mut raw = [0u8; 256];
				for (i, b) in arr.iter().enumerate() {
					raw[i] = b.as_u64().unwrap_or(0) as u8;
				}
				for i in 0..16 {
					cpu.fpu.xmm[i] = u128::from_le_bytes(raw[i * 16..(i + 1) * 16].try_into().unwrap());
				}
			}
			if let Some(arr) = x["ymmh"].as_array()
				&& arr.len() == 256
			{
				let mut raw = [0u8; 256];
				for (i, b) in arr.iter().enumerate() {
					raw[i] = b.as_u64().unwrap_or(0) as u8;
				}
				for i in 0..16 {
					cpu.fpu.ymmh[i] = u128::from_le_bytes(raw[i * 16..(i + 1) * 16].try_into().unwrap());
				}
			}
			let xm = &x["msr"];
			if xm.is_object() {
				if let Some(v) = hex_or_u64(&xm["efer"]) {
					cpu.sys.efer = v;
				}
				for (k, slot) in [("star", &mut cpu.sys.star), ("lstar", &mut cpu.sys.lstar), ("cstar", &mut cpu.sys.cstar), ("fmask", &mut cpu.sys.sfmask), ("kernelGsBase", &mut cpu.sys.kernel_gs_base), ("apicBase", &mut cpu.sys.apic_base), ("pat", &mut cpu.sys.pat)] {
					if let Some(v) = hex_or_u64(&xm[k]) {
						*slot = v;
					}
				}
				if let Some(v) = hex_or_u64(&xm["fsBase"]) {
					cpu.seg[FS].base = v;
				}
				if let Some(v) = hex_or_u64(&xm["gsBase"]) {
					cpu.seg[GS].base = v;
				}
				for (k, msr) in [("tscAux", 0xC000_0103u32), ("miscEnable", 0x1A0)] {
					if let Some(v) = hex_or_u64(&xm[k]) {
						cpu.sys.msrs.insert(msr, v);
						if msr == 0xC000_0103 {
							cpu.sys.tsc_aux = v as u32;
						}
					}
				}
			}
		}
		cpu.sys.efer |= vibe_cpu::system::EFER_LMA;
		cpu.sys.seg_attr[CS] = (cpu.sys.seg_attr[CS] | ATTR_L) & !ATTR_DB;
		cpu.seg[CS].big = false;
	}
	cpu.update_mode();
	if cpu.sys.protected() && cpu.rflags & vibe_cpu::system::FLAG_VM == 0 {
		cpu.sys.cpl = cpl;
	}
	cpu.sys.flush_tlb();
}

/// Initializes a real-mode application processor (AP) after INIT or SIPI.
fn reset_ap_cpu(apic_id: u32, cpu_count: u32, sipi_vector: Option<u8>, tsc: u64) -> Cpu {
	let mut cpu = Cpu::new(Mode::Bits16);
	cpu.sys = vibe_cpu::system::System::default();
	cpu.sys.apic_id = apic_id;
	cpu.sys.cpu_count = cpu_count.max(1);
	// Intel SDM Vol 3A 10.4.4: IA32_APIC_BASE.BSP (bit 8) is set only on the BSP.
	if apic_id != 0 {
		cpu.sys.apic_base &= !(1 << 8);
	}
	cpu.sys.cr0 = vibe_cpu::system::CR0_ET;
	cpu.sys.cpl = 0;
	cpu.sys.seg_attr = [0x93, 0x9B, 0x93, 0x93, 0x93, 0x93];
	cpu.sys.tsc = tsc;
	cpu.rflags = 2;
	for s in &mut cpu.seg {
		s.selector = 0;
		s.base = 0;
		s.limit = 0xFFFF;
		s.big = false;
	}
	if let Some(vec) = sipi_vector {
		let sel = (vec as u16) << 8;
		cpu.seg[CS].selector = sel;
		cpu.seg[CS].base = (sel as u64) << 4;
		cpu.rip = 0;
		cpu.sys.halted = false;
	} else {
		cpu.seg[CS].selector = 0xF000;
		cpu.seg[CS].base = 0xF_0000;
		cpu.rip = 0xFFF0;
		cpu.sys.halted = true;
	}
	cpu.update_mode();
	cpu.sys.flush_tlb();
	cpu
}

#[inline]
fn effective_tsc(cpu: &Cpu) -> u64 {
	cpu.sys.tsc.wrapping_add(cpu.sys.icount)
}

#[inline]
fn set_effective_tsc(cpu: &mut Cpu, target_tsc: u64) {
	cpu.sys.tsc = target_tsc.wrapping_sub(cpu.sys.icount);
}

/// True when the next instruction at `CS:RIP` is `PAUSE` (`F3 90`), used in SMP mode to
/// yield a spinning vCPU's remaining quantum immediately to peer vCPUs.
#[inline]
fn next_insn_is_pause(cpu: &mut Cpu, board: &mut Board) -> bool {
	let lin = match cpu.mode {
		Mode::Bits64 => cpu.rip,
		Mode::Bits32 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF_FFFF) & 0xFFFF_FFFF,
		Mode::Bits16 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF) & 0xFFFF_FFFF,
	};
	let mut bytes = [0u8; 2];
	cpu.read_linear(board, lin, &mut bytes) && bytes == [0xF3, 0x90]
}

#[inline(never)]
fn try_win31_idle_halt(cpu: &mut Cpu, board: &mut Board, idle_halt_resume: &mut bool) -> bool {
	if board.hw.chip.has_pending_irq() || board.hw.lapic.has_pending_interrupt(&mut board.hw.ram) {
		return false;
	}
	let lin = match cpu.mode {
		Mode::Bits64 => cpu.rip,
		Mode::Bits32 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF_FFFF) & 0xFFFF_FFFF,
		Mode::Bits16 => cpu.seg[CS].base.wrapping_add(cpu.rip & 0xFFFF) & 0xFFFF_FFFF,
	};
	let mut bytes = [0u8; 2];
	if cpu.read_linear(board, lin, &mut bytes) && bytes == [0xCD, 0x2F] {
		if !*idle_halt_resume {
			*idle_halt_resume = true;
			cpu.sys.halted = true;
			return true;
		}
		*idle_halt_resume = false;
	}
	false
}

#[inline(never)]
fn try_win98_vmpoll_halt(cpu: &mut Cpu, board: &mut Board, idle_halt_resume: &mut bool) -> bool {
	if board.hw.chip.has_pending_irq() || board.hw.lapic.has_pending_interrupt(&mut board.hw.ram) {
		return false;
	}
	let saved_inhibit = cpu.sys.inhibit;
	let saved_rip = cpu.rip;
	cpu.sys.inhibit = false;
	cpu.sys.icount += 1;
	match cpu.step(board) {
		Ok(()) => return true,
		Err(f) if f.vector == vibe_cpu::vector::UD => {
			cpu.rip = saved_rip;
			cpu.sys.icount -= 1;
			cpu.sys.inhibit = saved_inhibit;
			if !*idle_halt_resume {
				*idle_halt_resume = true;
				cpu.sys.halted = true;
				return true;
			}
			*idle_halt_resume = false;
		}
		Err(_) => {
			cpu.rip = saved_rip;
			cpu.sys.icount -= 1;
			cpu.sys.inhibit = saved_inhibit;
		}
	}
	false
}

#[inline(never)]
fn try_ring3_ud_intercept(cpu: &mut Cpu, board: &mut Board, ud: &mut UdInterceptor) -> bool {
	let saved_inhibit = cpu.sys.inhibit;
	cpu.sys.inhibit = false;
	cpu.sys.icount += 1;
	match cpu.step(board) {
		Ok(()) => true,
		Err(f) if f.vector == vibe_cpu::vector::UD => {
			if ud.try_handle(cpu, board) {
				return true;
			}
			cpu.sys.icount -= 1;
			cpu.sys.inhibit = saved_inhibit;
			false
		}
		Err(_) => {
			cpu.sys.icount -= 1;
			cpu.sys.inhibit = saved_inhibit;
			false
		}
	}
}

/// Steps one instruction on `cpu`, intercepting Ring 3 `#UD` faults before vector 6 is
/// dispatched to the guest IDT, and halting on known Win3.1 / Win98 busy-idle polls.
fn step_cpu_with_ud_guard(
	cpu: &mut Cpu,
	board: &mut Board,
	ud: &mut UdInterceptor,
	unimplemented: &mut Vec<String>,
	idle_halt_resume: &mut bool,
) {
	// Win3.1 KRNL386 calls INT 2Fh AX=1689h in a tight idle loop.
	if (cpu.gpr[0] & 0xFFFF) == 0x1689
		&& (cpu.rflags & 0x200) != 0
		&& try_win31_idle_halt(cpu, board, idle_halt_resume)
	{
		return;
	}
	// Win98 without APM loops VMPoll.VXD (INT 2Fh AX=1607h BX=0018h CX=0000h) via V86 #UD.
	if (cpu.rflags & 0x20000) != 0
		&& (cpu.rflags & 0x200) != 0
		&& (cpu.gpr[0] & 0xFFFF) == 0x1607
		&& (cpu.gpr[3] & 0xFFFF) == 0x0018
		&& (cpu.gpr[1] & 0xFFFF) == 0
		&& try_win98_vmpoll_halt(cpu, board, idle_halt_resume)
	{
		return;
	}
	if (cpu.seg[CS].selector & 3) == 3 && try_ring3_ud_intercept(cpu, board, ud) {
		return;
	}
	if !cpu.run_step(board) {
		if let Some(u) = cpu.sys.unimplemented.take() {
			if !unimplemented.contains(&u) {
				unimplemented.push(u);
			}
		}
	}
}

/// Parses an El Torito boot record from a 2048-byte-sector ISO image attached as `disk`,
/// returning `(boot_drive, init_cs, init_ip, load_phys, payload)`.
fn try_load_el_torito(disk: &mut Disk) -> Option<(u8, u16, u16, usize, Vec<u8>)> {
	const ISO_SECTOR: u64 = 2048;
	if disk.size_bytes() < 18 * ISO_SECTOR {
		return None;
	}
	// Boot Record Volume Descriptor sits at ISO sector 17 (LBA 68 in 512-byte sectors).
	let mut brvd = [0u8; 2048];
	disk.read_sectors(17 * 4, 4, &mut brvd);
	if brvd[0] != 0x00 || &brvd[1..6] != b"CD001" || brvd[6] != 0x01 {
		return None;
	}
	if &brvd[7..30] != b"EL TORITO SPECIFICATION" {
		return None;
	}
	let catalog_lba = u32::from_le_bytes(brvd[0x47..0x4B].try_into().ok()?) as u64;
	if catalog_lba * ISO_SECTOR + ISO_SECTOR > disk.size_bytes() {
		return None;
	}
	let mut cat = [0u8; 2048];
	disk.read_sectors(catalog_lba * 4, 4, &mut cat);
	// Validation entry: header ID 0x01, key bytes 0x55 0xAA at offsets 30..32.
	if cat[0] != 0x01 || cat[30] != 0x55 || cat[31] != 0xAA {
		return None;
	}
	// Initial/Default entry at offset 32: boot indicator 0x88.
	let entry = &cat[32..64];
	if entry[0] != 0x88 {
		return None;
	}
	let media_type = entry[1] & 0x0F;
	let load_seg = {
		let s = u16::from_le_bytes([entry[2], entry[3]]);
		if s == 0 { 0x07C0 } else { s }
	};
	let sector_count = u16::from_le_bytes([entry[6], entry[7]]).max(1) as usize;
	let load_rba = u32::from_le_bytes(entry[8..12].try_into().ok()?) as u64;
	let load_phys = (load_seg as usize) << 4;
	let (init_cs, init_ip) = if load_seg == 0x07C0 { (0x0000, 0x7C00) } else { (load_seg, 0x0000) };
	let boot_drive = match media_type {
		0 => 0xE0,
		1..=3 => 0x00,
		4 => 0x80,
		_ => return None,
	};
	let byte_len = sector_count * 512;
	let mut payload = vec![0u8; byte_len];
	disk.read_sectors(load_rba * 4, sector_count as u32, &mut payload);
	Some((boot_drive, init_cs, init_ip, load_phys, payload))
}

/// Loads the initial real-mode boot payload (El Torito ISO or 512-byte MBR / floppy boot sector)
/// from `requested_drive`. Returns `(boot_drive, init_cs, init_ip, load_phys, payload)`.
fn load_cold_boot_payload(
	disks: &mut HashMap<u8, Disk>,
	requested_drive: u8,
) -> Result<(u8, u16, u16, usize, Vec<u8>), String> {
	let disk = disks
		.get_mut(&requested_drive)
		.ok_or_else(|| format!("boot drive {:#04x} is not attached", requested_drive))?;
	if requested_drive == 0xE0 {
		disk.sector_size = 2048;
		if let Some(el) = try_load_el_torito(disk) {
			return Ok(el);
		}
	}
	if disk.size_bytes() < 512 {
		return Err(format!("boot disk {:#04x} is smaller than 512 bytes", requested_drive));
	}
	let mut sector = vec![0u8; 512];
	disk.read_sectors(0, 1, &mut sector);
	let has_boot_sig = sector[510] == 0x55 && sector[511] == 0xAA;
	let total_size = disk.size_bytes();
	// Early 160/180/320/360 KiB PC/86-DOS floppies predate the 0x55AA signature.
	let is_legacy_floppy = requested_drive < 0x80
		&& matches!(total_size, 163_840 | 184_320 | 327_680 | 368_640)
		&& matches!(sector[0], 0xEB | 0xE9 | 0xFA | 0xFC | 0x31 | 0x33 | 0xB8 | 0xBC | 0xEA);
	if !has_boot_sig && !is_legacy_floppy {
		return Err(format!(
			"boot sector on drive {:#04x} missing 0x55AA signature (found {:02X} {:02X})",
			requested_drive, sector[510], sector[511]
		));
	}
	let boot_drive = if requested_drive == 0xE0 { 0x80 } else { requested_drive };
	Ok((boot_drive, 0x0000, 0x7C00, 0x7C00, sector))
}

/// Summary of IDE drive 0 state found in a snapshot when no primary HDD (`0x80`) is attached.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissingPrimaryHddWarning {
	pub cow_sectors: usize,
	pub device_dirty_sectors: usize,
	pub has_drive0_geometry: bool,
}

impl MissingPrimaryHddWarning {
	pub fn format_message(&self) -> String {
		format!(
			"[vibebox] WARNING: snapshot has IDE drive 0 state (deviceDirtySectors={}, cowSectors={}, geometry={}) but no primary HDD (0x80) is attached; dirty sector overlays and ide.attach_drive(0) were skipped. Pass --vext <path|url> (or --disk 0=<path>) or invoke the preset name to avoid a guest BSOD.",
			self.device_dirty_sectors, self.cow_sectors, self.has_drive0_geometry
		)
	}
}

/// Detects when a VDS1 snapshot carries IDE drive 0 dirty sectors or CHS geometry
/// while no primary HDD (`0x80`) is present in `disks`.
pub fn detect_missing_primary_hdd(
	meta: &Value,
	pre_drives: Option<&[snapshot::ParsedIdeDrive]>,
	has_primary_hdd: bool,
) -> Option<MissingPrimaryHddWarning> {
	if has_primary_hdd {
		return None;
	}
	let drive0 = meta["ide"]["drives"].get(0).filter(|v| v.is_object());
	let (meta_cow, meta_dirty) = drive0.map_or((0, 0), |d0| {
		(
			d0["cowSectors"].as_array().map_or(0, Vec::len),
			d0["deviceDirtySectors"].as_array().map_or(0, Vec::len),
		)
	});
	let (pre_cow, pre_dirty) = pre_drives
		.and_then(|d| d.first())
		.map_or((0, 0), |pd| (pd.cow.len(), pd.device_dirty.len()));
	let cow_sectors = pre_cow.max(meta_cow);
	let device_dirty_sectors = pre_dirty.max(meta_dirty);
	let has_drive0_geometry = drive0.is_some_and(|d0| {
		num(d0, "currentCylinders") > 0
			&& num(d0, "currentHeads") > 0
			&& num(d0, "currentSpt") > 0
	});
	if cow_sectors == 0 && device_dirty_sectors == 0 && !has_drive0_geometry {
		return None;
	}
	Some(MissingPrimaryHddWarning { cow_sectors, device_dirty_sectors, has_drive0_geometry })
}

impl Machine {
	/// Reboots the guest from cold while preserving all attached disks (including dirty overlay
	/// sectors written before reset), PCI device configuration, BIOS/VGA/ACPI ROM regions,
	/// RAM/VRAM sizes, CPU count, and JIT executor.
	pub fn reboot_preserving_disks(&mut self) -> Result<(), String> {
		let ram_size = self.board.hw.ram.total_size();
		let vram_size = self.board.hw.svga.vram.len() as u64;
		let cpu_count = 1 + self.ap_cpus.len() as u32;
		let disks: Vec<(u8, Disk)> = self.board.hw.disks.iter().map(|(&drv, d)| (drv, d.clone())).collect();
		let bios_rom = self.board.hw.bios_rom.clone();
		let pci_state = self.board.hw.pci.export_state();
		let prev_usb_kb_enabled = self.board.hw.usb_tablet.is_keyboard_enabled();
		let prev_usb_audio_enabled = self.board.hw.usb_tablet.is_audio_enabled();
		let ebda_copy = if self.board.hw.ram.len() >= 0xA0000 {
			Some(self.board.hw.ram[0x9FC00..0xA0000].to_vec())
		} else {
			None
		};
		let rom_copy = if self.board.hw.ram.len() >= 0xF0000 {
			Some(self.board.hw.ram[0xC0000..0xF0000].to_vec())
		} else {
			None
		};
		let cfg = ColdBootConfig {
			ram_size,
			cpu_count,
			vram_size,
			disks,
			bios_rom,
			boot_drive: Some(0x80),
			..Default::default()
		};
		let mut fresh = Machine::boot_cold(cfg)?;
		fresh.board.hw.pci.import_state(&pci_state, vram_size as u32);
		// Preserve USB port configuration (keyboard vs UAC1 audio on port 2) across guest reboots.
		fresh.board.hw.usb_tablet.set_keyboard_enabled(prev_usb_kb_enabled);
		fresh.board.hw.usb_tablet.set_audio_enabled(prev_usb_audio_enabled);
		if let Some(ebda) = ebda_copy {
			if fresh.board.hw.ram.len() >= 0xA0000 {
				// Preserve the fresh ACPI 2.0 RSDP written by boot_cold() at 0x9FC10 so
				// a reboot never leaves stale RSDT/XSDT pointers in the EBDA.
				const RSDP_OFF: usize = 0x9FC10;
				const RSDP_LEN: usize = 36;
				let mut fresh_rsdp = [0u8; RSDP_LEN];
				fresh_rsdp.copy_from_slice(&fresh.board.hw.ram[RSDP_OFF..RSDP_OFF + RSDP_LEN]);
				fresh.board.hw.ram[0x9FC00..0xA0000].copy_from_slice(&ebda);
				if &fresh_rsdp[..8] == b"RSD PTR " {
					fresh.board.hw.ram[RSDP_OFF..RSDP_OFF + RSDP_LEN].copy_from_slice(&fresh_rsdp);
				}
			}
		}
		if let Some(rom) = rom_copy {
			if fresh.board.hw.ram.len() >= 0xF0000 {
				fresh.board.hw.ram[0xC0000..0xF0000].copy_from_slice(&rom);
			}
		}
		fresh.executor = self.executor.take();
		fresh.mouse_engine.router.host_dom_cursor_active = self.mouse_engine.router.host_dom_cursor_active;
		fresh.board.hw.svga.set_host_dom_cursor_active(fresh.mouse_engine.router.host_dom_cursor_active);
		fresh.board.bios.host_dom_cursor_active = fresh.mouse_engine.router.host_dom_cursor_active;
		*self = fresh;
		Ok(())
	}

	/// Cold-boots a fresh PC from either an external BIOS ROM (`CS=0xF000, IP=0xFFF0`) or a
	/// bootable floppy/HDD/CD-ROM disk using the built-in HRT BIOS (`0x7C00` MBR / El Torito
	/// loader), with no VDS1 snapshot required.
	pub fn boot_cold(cfg: ColdBootConfig) -> Result<Machine, String> {
		let ram_size = cfg.ram_size.max(crate::ram::MIN_RAM_SIZE);
		let mut ram = Ram::try_zeroed_with_flat_cap(ram_size, cfg.flat_ram_cap)?;
		let vram_size = cfg.vram_size.max(16 << 20).next_power_of_two();
		let mut svga = Svga::with_vram_bytes(vram_size);
		let mut vga = Vga::new();
		let mut chip = Chipset::new_u64(ram.total_size());
		let mut pci = PciBus::new();
		let mut bios = Bios::default();

		let mut disks: HashMap<u8, Disk> = cfg.disks.into_iter().collect();

		// Populate CMOS floppy drive type byte (0x10: high nibble = drive 0, low nibble = drive 1).
		let fd0_type = disks.get(&0x00).map(|d| d.geometry.drive_type & 0x0F).unwrap_or(0);
		let fd1_type = disks.get(&0x01).map(|d| d.geometry.drive_type & 0x0F).unwrap_or(0);
		chip.cmos[0x10] = (fd0_type << 4) | fd1_type;

		// Populate CMOS hard disk type bytes (0x12 + extended types 0x19/0x1A) so legacy
		// AT drivers such as Windows NT 3.51 Atdisk.sys detect primary IDE drives 0x80/0x81.
		// Type 0x0F in CMOS 0x12 directs readers to extended type 47 (FDPT at INT 41h/46h).
		let hdd0 = disks.contains_key(&0x80);
		let hdd1 = disks.contains_key(&0x81);
		chip.cmos[0x12] = ((if hdd0 { 0x0F } else { 0x00 }) << 4) | (if hdd1 { 0x0F } else { 0x00 });
		chip.cmos[0x19] = if hdd0 { 47 } else { 0 };
		chip.cmos[0x1A] = if hdd1 { 47 } else { 0 };
		let csum: u16 = chip.cmos[0x10..=0x2D].iter().map(|&b| b as u16).sum();
		chip.cmos[0x2E] = (csum >> 8) as u8;
		chip.cmos[0x2F] = csum as u8;

		// Attach HDDs 0x80 and 0x81 to the primary ATA/IDE channel, sharing backing sectors with INT 13h.
		let mut ide = IdeController::default();
		for slot in 0..2u8 {
			if let Some(d) = disks.get(&(0x80 + slot)) {
				let read_only = d.read_only;
				ide.attach_drive(slot as usize, Box::new(d.clone()), DriveOptions { read_only, ..Default::default() });
			}
		}

		let cpu_count = resolve_cpu_count(cfg.cpu_count);
		let host_worker_threads = cfg.host_worker_threads.unwrap_or_else(host_cpu_count).clamp(1, MAX_VCPUS);
		let mut cpu = reset_ap_cpu(0, cpu_count, None, 0);
		cpu.sys.halted = false;

		// Populate standard PCI devices matching src/dos/pci.ts slot conventions:
		// host bridge (00:00.0), PIIX3 ISA/IDE/UHCI (00:01.0-2), SVGA (00:02.0),
		// E1000 NIC (00:03.0), and VirtualBox VMMDev (00:05.0).
		pci.populate_standard_devices(
			vram_size.min(crate::svga::MAX_FLAT_VRAM_NATIVE as u64) as u32,
			cfg.enable_e1000,
			false,
			cfg.enable_vmmdev,
		);

		let bios_rom = if let Some(rom) = cfg.bios_rom {
			if rom.len() < 16 {
				return Err(format!("BIOS ROM too small ({} bytes, need at least 16)", rom.len()));
			}
			// Initialize VGA text mode 03h first so 0xB8000 is ready for minimal ROMs.
			vga.set_mode(&mut ram, 0x03);
			if let Some(vrom) = cfg.vga_bios_rom.as_ref() {
				let vlen = vrom.len().min(0x20000);
				ram[0xC0000..0xC0000 + vlen].copy_from_slice(&vrom[..vlen]);
			}
			// Map the trailing up to 128 KiB of the BIOS ROM into 0xE0000..0x100000.
			let copy_len = rom.len().min(0x20000);
			let src_off = rom.len() - copy_len;
			let dst_off = 0x10_0000 - copy_len;
			ram[dst_off..0x10_0000].copy_from_slice(&rom[src_off..]);

			// Real-mode hardware reset vector: CS=0xF000 (base 0xF0000), IP=0xFFF0, IF=0.
			cpu.seg[CS].selector = 0xF000;
			cpu.seg[CS].base = 0xF_0000;
			cpu.rip = 0xFFF0;
			cpu.rflags = 0x0002;
			cpu.update_mode();
			cpu.sys.flush_tlb();
			Some(rom)
		} else {
			// HRT BIOS cold boot: install IVT, BDA, VGA mode 03h, and ROM stubs, then load MBR/El Torito.
			bios.install(&mut ram, &mut vga, &disks);
			let run_vga_rom_init = if let Some(vrom) = cfg.vga_bios_rom.as_ref() {
				let vlen = vrom.len().min(0x20000);
				ram[0xC0000..0xC0000 + vlen].copy_from_slice(&vrom[..vlen]);
				vlen >= 6 && vrom[0] == 0x55 && vrom[1] == 0xAA
			} else {
				false
			};

			let requested_drive = cfg
				.boot_drive
				.or_else(|| [0x00u8, 0x80, 0xE0].into_iter().find(|d| disks.contains_key(d)))
				.or_else(|| disks.keys().copied().min())
				.ok_or_else(|| "cold boot requires either a BIOS ROM or a bootable disk".to_string())?;

			let (boot_drive, init_cs, init_ip, load_phys, payload) = load_cold_boot_payload(&mut disks, requested_drive)?;
			let end = load_phys.checked_add(payload.len()).ok_or_else(|| "boot payload address overflow".to_string())?;
			if end > ram.len() {
				return Err(format!("boot payload ({} bytes at {:#x}) exceeds flat RAM", payload.len(), load_phys));
			}
			ram[load_phys..end].copy_from_slice(&payload);

			// Install ACPI 2.0 tables (RSDP/RSDT/XSDT/FADT/MADT/HPET/FACS/DSDT) for HRT BIOS boots.
			const ACPI2_RSDP_ROM_PHYS: usize = 0x000F_A000;
			const ACPI2_TABLES_ROM_PHYS: usize = 0x000F_A100;
			const ACPI2_RSDP_EBDA_PHYS: usize = 0x0009_FC10;
			let acpi_bundle = build_acpi_tables(&AcpiTableOptions {
				acpi_base: ACPI2_TABLES_ROM_PHYS as u32,
				rsdp_addr: ACPI2_RSDP_ROM_PHYS as u32,
				cpu_count: Some(cpu_count as f64),
				io_apic_id: Some(cpu_count),
				lapic_addr: Some(LOCAL_APIC_BASE as u32),
				io_apic_addr: Some(IO_APIC_BASE as u32),
				hpet_addr: Some(HPET_BASE as u32),
			});
			if ACPI2_RSDP_ROM_PHYS + acpi_bundle.rsdp.len() <= 0x10_0000 {
				ram[ACPI2_RSDP_ROM_PHYS..ACPI2_RSDP_ROM_PHYS + acpi_bundle.rsdp.len()].copy_from_slice(&acpi_bundle.rsdp);
			}
			if ACPI2_RSDP_EBDA_PHYS + acpi_bundle.rsdp.len() <= 0xA_0000 {
				ram[ACPI2_RSDP_EBDA_PHYS..ACPI2_RSDP_EBDA_PHYS + acpi_bundle.rsdp.len()].copy_from_slice(&acpi_bundle.rsdp);
			}
			if ACPI2_TABLES_ROM_PHYS + acpi_bundle.reclaim_blob.len() <= 0x10_0000 {
				ram[ACPI2_TABLES_ROM_PHYS..ACPI2_TABLES_ROM_PHYS + acpi_bundle.reclaim_blob.len()].copy_from_slice(&acpi_bundle.reclaim_blob);
			}
			crate::acpi::install_rsdt_fadt_v1(
				&mut ram,
				acpi_bundle.addresses.rsdt as usize,
				acpi_bundle.addresses.facs,
				acpi_bundle.addresses.dsdt,
				ACPI2_TABLES_ROM_PHYS + acpi_bundle.total_size as usize,
			);
			crate::acpi::install_mp_table(&mut ram, cpu_count);

			// When a VGA Option ROM is staged under the HRT BIOS, run C000:0003 first
			// via a real-mode trampoline at F000:F300 so IVT[0x10] points at real x86
			// option-ROM code (not the FE 38 10 stub) and BDA video fields are populated.
			if run_vga_rom_init {
				const VGA_INIT_TRAMPOLINE_OFF: usize = 0xF300;
				let ip_b = init_ip.to_le_bytes();
				let cs_b = init_cs.to_le_bytes();
				let tramp: [u8; 28] = [
					0x52,                         // push dx (preserve boot_drive)
					0x31, 0xC0,                   // xor ax, ax
					0x8E, 0xD8,                   // mov ds, ax
					0x8E, 0xC0,                   // mov es, ax
					0xB8, 0x10, 0x00,             // mov ax, 0x0010 (PCI BDF 00:02.0)
					0x9A, 0x03, 0x00, 0x00, 0xC0, // lcall 0xC000:0x0003
					0x5A,                         // pop dx
					0x31, 0xC0,                   // xor ax, ax
					0x8E, 0xD8,                   // mov ds, ax
					0x8E, 0xC0,                   // mov es, ax
					0xFB,                         // sti
					0xEA, ip_b[0], ip_b[1], cs_b[0], cs_b[1], // ljmp init_cs:init_ip
				];
				let at = 0xF0000 + VGA_INIT_TRAMPOLINE_OFF;
				ram[at..at + tramp.len()].copy_from_slice(&tramp);
				cpu.seg[CS].selector = 0xF000;
				cpu.seg[CS].base = 0xF_0000;
				cpu.rip = VGA_INIT_TRAMPOLINE_OFF as u64;
			} else {
				cpu.seg[CS].selector = init_cs;
				cpu.seg[CS].base = (init_cs as u64) << 4;
				cpu.rip = init_ip as u64;
			}
			cpu.gpr[4] = 0x7C00; // SP
			cpu.gpr[2] = boot_drive as u64; // DL = boot drive
			cpu.rflags = 0x0202; // IF=1
			cpu.update_mode();
			cpu.sys.flush_tlb();
			None
		};

		vga.dac_dirty = true;
		vga.dirty = true;
		svga.dirty = true;
		svga.dirty_y0 = 0;
		svga.dirty_y1 = svga.yres;
		svga.display_dirty = true;
		svga.display_dirty_y0 = 0;
		svga.display_dirty_y1 = svga.yres;

		let ap_count = cpu_count.saturating_sub(1) as usize;
		let mut ap_lapics = Vec::with_capacity(ap_count);
		let mut ap_cpus = Vec::with_capacity(ap_count);
		let mut ap_wait_for_sipi = Vec::with_capacity(ap_count);
		for i in 0..ap_count {
			let apic_id = (i + 1) as u32;
			ap_lapics.push(LocalApic::new(apic_id));
			ap_cpus.push(reset_ap_cpu(apic_id, cpu_count, None, 0));
			ap_wait_for_sipi.push(true);
		}
		let ap_pending = vec![ApPending::default(); ap_count];
		let lapic = LocalApic::new(0);
		let ioapic = IoApic::new(cpu_count);
		let mut hpet = Hpet::new();
		hpet.read_tick_ns = Some(crate::hpet::HPET_TICK_NS);
		let mut acpi_pm = AcpiPm::new(0.0);
		// Leave read_tick_ns unset: in real-time runs (run_until/run_frame), adding 280 ns
		// per PM_TMR read inflated tiny10's 125 ms calibration window by +26.2% (25.95 ms),
		// calibrating HalpTscFrequency to 2.378 GHz instead of 3.000 GHz (80.75 Hz IT).
		acpi_pm.read_tick_ns = None;
		let mut hyperv = HyperV::new(Some(cpu_count as f64), Some(cpu_count as f64), true, 0.0);
		// Match CPUID 0x15/0x16, Hyper-V default, and INT 15h AH=86h at 3 GHz. Using 100 MHz
		// let tight 125 ms PM_TMR calibration loops (450-1050 MIPS) swamp wall-clock TSC and
		// calibrate HalpTscFrequency to 1.15 GHz (leaving idle clocks 11.3x slow at 5.6 Hz).
		const COLD_BOOT_TSC_FREQ_HZ: u64 = DEFAULT_HV_TSC_FREQ_HZ;
		hyperv.tsc_freq_hz = COLD_BOOT_TSC_FREQ_HZ;
		let hv_ref_tsc = HvRefTscPage::new(COLD_BOOT_TSC_FREQ_HZ as f64, 0);
		let serial_mouse = SerialMouse::default();
		let inport_mouse = InPortMouse::default();
		let vmmouse = VmMouse::new();
		let usb_tablet = UsbTablet::default();
		let vmm_dev = VBoxVmmDev::default();
		let ne2000 = Ne2000::default();
		let e1000 = E1000Nic::default();
		let dc21x4 = Dc21x4::default();
		let ahci = AhciController::default();
		let dma = DualDma::new();
		let audio = AudioHardware::new(0.0);
		let mut ac97 = Ac97::new();
		ac97.nam_base = crate::pci::AC97_DEFAULT_NAM_BASE;
		ac97.nabm_base = crate::pci::AC97_DEFAULT_NABM_BASE;

		let mut hw = Hw {
			ram,
			chip,
			vga,
			svga,
			s3: crate::s3_trio64::S3Trio64::new(),
			pci,
			disks,
			unknown_ports: Default::default(),
			reset_requested: false,
			code_pages: Vec::new(),
			code_writes: Vec::new(),
			ide,
			lapic,
			ap_lapics,
			active_cpu: 0,
			ap_pending,
			has_ap_pending: false,
			ap_lapic_dirty: false,
			bsp_nmi: false,
			ioapic,
			hpet,
			acpi_pm,
			hyperv,
			hv_ref_tsc,
			serial_mouse,
			inport_mouse,
			vmmouse,
			usb_tablet,
			vmm_dev,
			ne2000,
			e1000,
			dc21x4,
			ahci,
			current_tsc: 0,
			dma,
			audio,
			ac97,
			audio_playback_ns: 0,
			ac97_playback_ns: 0,
			ac97_resample_accum: 0.0,
			ac97_prev_sample: [0, 0],
			ac97_irq_asserted: false,
			audio_host_pull_until_ns: 0,
			usb_frame_ns: 0,
			kbd_watchdog_ns: 0,
			balloon: BalloonController::default(),
			balloon_reclaim_ns: 0,
			rtc_uie_last_ns: 0,
			rtc_pie_ns: 0,
			pit2_gate: false,
			pit2_armed: false,
			pit2_out: false,
			pit_warp_tsc_ns: 0,
			irq: IrqSink::default(),
			irq_sources: [0; 16],
			now_ns: 0,
			wake: false,
			powered_off: false,
			bios_rom,
			host_launch_buf: Vec::new(),
			pending_host_launches: Vec::new(),
			hwnd_sync_bufs: std::collections::HashMap::new(),
			pending_hwnd_syncs: Vec::new(),
			seamless_bridge: crate::seamless_bridge::SeamlessBridge::new(),
		};
		hw.service();
		let now = Instant::now();
		Ok(Machine {
			cpu,
			ap_cpus,
			ap_wait_for_sipi,
			board: Board {
				hw,
				bios,
				win32k: Win32kHle::default(),
				hle64: Hle64Bridge::new(),
				display_resize: DisplayResizer::default(),
				win30_display_resize: Win30DisplayResizer::default(),
				rust_replace: LiveRustReplacer::new(),
			},
			ud_intercept: UdInterceptor::new(),
			profiler: Profiler::new(),
			perf_breakdown: PerfBreakdown::from_env(),
			idle_halt_resume: false,
			unimplemented: Vec::new(),
			pit_time: now,
			pit_frac: 0.0,
			start: now,
			total_instructions: 0,
			busy_ns: 0,
			trace: std::env::var("VIBEBOX_TRACE").ok().and_then(|s| s.parse().ok()).unwrap_or(0),
			trace_irq: std::env::var_os("VIBEBOX_TRACE_IRQ").is_some(),
			executor: None,
			mouse_engine: MouseEngine::default(),
			host_worker_threads,
			unrestricted_resources: cfg.unrestricted_resources,
			tsc_freq_hz: COLD_BOOT_TSC_FREQ_HZ,
			tsc_rem_ns: 0,
			tsc_icount_debt: 0,
			pending_jit_stall_ns: 0,
			pending_jit_warmup_cap_ns: None,
		})
	}

	/// Restores a VDS1 snapshot (already brotli-decoded).
	pub fn restore(vds: &[u8], cfg: MachineConfig) -> Result<Machine, String> {
		Self::restore_inner(vds, None, cfg)
	}

	/// Serializes the running machine into a VDS1 snapshot (uncompressed; wrap with brotli for
	/// `.vsnap.br` files). Captures CPU, guest RAM, SVGA VRAM, VGA planes, chipset, PCI, BIOS,
	/// IDE, Local APIC, I/O APIC, HPET, and ACPI PM.
	pub fn save(&self) -> Result<Vec<u8>, String> {
		use base64::Engine;
		let hw = &self.board.hw;
		let mut bios_json = self.board.bios.export_state();
		let mut extra_drives: Vec<u8> = hw.disks.keys().copied().filter(|&d| d != 0x80 && d != 0x81).collect();
		extra_drives.sort_unstable();
		let mut extra_dirty = Vec::new();
		for d in extra_drives {
			if let Some(disk) = hw.disks.get(&d) {
				let sectors = disk.overlay_sectors();
				if !sectors.is_empty() {
					let encoded: Vec<Value> = sectors
						.into_iter()
						.map(|(lba, data)| {
							serde_json::json!({
								"lba": lba,
								"dataB64": base64::engine::general_purpose::STANDARD.encode(data),
							})
						})
						.collect();
					extra_dirty.push(serde_json::json!({
						"drive": d,
						"sectors": encoded,
					}));
				}
			}
		}
		if let Some(obj) = bios_json.as_object_mut() {
			obj.insert("extraDiskDirtySectors".into(), Value::Array(extra_dirty));
		}
		// Keep machine, hyperv, and hvRefTscPage TSC metadata in sync on save so a
		// single-field update (e.g. KVM tsc_khz or manual override) never writes a
		// skewed snapshot that dilates guest monotonic clocks on restore.
		let tsc_freq_hz = if self.tsc_freq_hz > 0 {
			self.tsc_freq_hz
		} else if hw.hyperv.tsc_freq_hz > 0 {
			hw.hyperv.tsc_freq_hz
		} else if hw.hv_ref_tsc.tsc_freq_hz.is_finite() && hw.hv_ref_tsc.tsc_freq_hz > 0.0 {
			hw.hv_ref_tsc.tsc_freq_hz.floor() as u64
		} else {
			DEFAULT_HV_TSC_FREQ_HZ
		};
		let mut hyperv_json = hw.hyperv.export();
		if hw.hyperv.tsc_freq_hz != tsc_freq_hz {
			#[cfg(not(target_arch = "wasm32"))]
			eprintln!(
				"[tsc-guard] save: hyperv.tscFreqHz ({}) != machine.tscFreqHz ({}); syncing snapshot metadata",
				hw.hyperv.tsc_freq_hz, tsc_freq_hz
			);
			if let Some(obj) = hyperv_json.as_object_mut() {
				obj.insert("tscFreqHz".into(), serde_json::json!(tsc_freq_hz));
			}
		}
		let mut hv_ref_tsc_json = hw.hv_ref_tsc.export();
		let target_ref_hz = (tsc_freq_hz as f64).floor().max(10_000_001.0);
		let expected_scale = HvRefTscPage::compute_tsc_scale(target_ref_hz);
		if hw.hv_ref_tsc.tsc_freq_hz != target_ref_hz
			|| hw.hv_ref_tsc.tsc_scale.abs_diff(expected_scale) > 1
		{
			#[cfg(not(target_arch = "wasm32"))]
			eprintln!(
				"[tsc-guard] save: hvRefTscPage (tscFreqHz={}, tscScale={}) != machine.tscFreqHz ({}, expected tscScale={}); syncing snapshot metadata",
				hw.hv_ref_tsc.tsc_freq_hz, hw.hv_ref_tsc.tsc_scale, target_ref_hz, expected_scale
			);
			if let Some(obj) = hv_ref_tsc_json.as_object_mut() {
				obj.insert("tscFreqHz".into(), serde_json::json!(target_ref_hz));
				obj.insert("tscScale".into(), jbig(expected_scale as i128));
			}
		}
		let meta = serde_json::json!({
			"version": 1,
			"machine": {
				"cpuCount": self.cpu.sys.cpu_count,
				"guestTimeNs": hw.now_ns,
				"tscFreqHz": tsc_freq_hz,
			},
			"cpu": export_cpu(&self.cpu),
			"apCpus": self.ap_cpus.iter().map(export_cpu).collect::<Vec<_>>(),
			"memory": hw.chip.export_u64(hw.ram.total_size()),
			"vga": hw.vga.export_state(),
			"svga": hw.svga.export_state(),
			"pci": hw.pci.export_state(),
			"bios": bios_json,
			"ide": hw.ide.export(),
			"apic": hw.lapic.export(),
			"apApics": hw.ap_lapics.iter().map(LocalApic::export).collect::<Vec<_>>(),
			"ioApic": hw.ioapic.export(),
			"hpet": hw.hpet.export(),
			"acpiPm": hw.acpi_pm.export(),
			"hyperv": hyperv_json,
			"hvRefTscPage": hv_ref_tsc_json,
			"hvApicAssistPage": hw.lapic.assist.as_ref().map_or_else(|| HvApicAssistPage::default().export(), |a| a.export()),
			"serialMouse": hw.serial_mouse.export(),
			"inPortMouse": hw.inport_mouse.export(),
			"vmmouse": export_vmmouse_json(&hw.vmmouse),
			"usbTablet": hw.usb_tablet.export(),
			"vmmDev": hw.vmm_dev.export(),
			"ne2000": hw.ne2000.export(),
			"e1000": hw.e1000.export(),
			"dc21x4": hw.dc21x4.export(),
			"ahci": hw.ahci.export(),
			"dma": hw.dma.export(),
			"audio": hw.audio.export(),
			"ac97": hw.ac97.export_state(),
		});
		let mut vds = snapshot::serialize_ram(&meta, &hw.ram, &hw.svga.vram, &hw.vga.planes)?;
		self.board.rust_replace.scrub_vds1_snapshot(&mut vds);
		if self.board.hle64.active_trap_count() > 0
			|| self.board.win32k.has_active_traps()
			|| self.board.display_resize.has_active_traps()
			|| self.board.win30_display_resize.has_active_traps()
		{
			if let Some(mut vds_mem) = Vds1PhysMem::new(&mut vds, hw.ram.total_size()) {
				self.board.hle64.unpatch_all_into(&mut vds_mem);
				self.board.win32k.unpatch_all_into(&mut vds_mem);
				self.board.display_resize.unpatch_all_into(&mut vds_mem);
				self.board.win30_display_resize.unpatch_all_into(&mut vds_mem);
			}
		}
		Ok(vds)
	}

	/// Restores a VDS1 snapshot whose guest RAM is already laid out flat (vibebox's cached
	/// `.ram` image, ramSize bytes floored at 0x110000, page idx at idx * 4096). The RAM
	/// pages in `vds` are skipped, so restore cost no longer grows with guest memory.
	pub fn restore_with_ram(vds: &[u8], ram: RamBacking, cfg: MachineConfig) -> Result<Machine, String> {
		Self::restore_inner(vds, Some(ram), cfg)
	}

	fn restore_inner(vds: &[u8], backing: Option<RamBacking>, cfg: MachineConfig) -> Result<Machine, String> {
		let has_backing = backing.is_some();
		let snap = snapshot::parse_for_restore(vds, |raw_ram| {
			let snap_ram_size = raw_ram.max(crate::ram::MIN_RAM_SIZE);
			let ram_size_u64 = cfg.ram_size.unwrap_or(snap_ram_size).max(snap_ram_size).max(crate::ram::MIN_RAM_SIZE);
			has_backing && ram_size_u64 == snap_ram_size
		})?;
		let meta = &snap.meta;
		let snap_ram_size = snap.ram_size.max(crate::ram::MIN_RAM_SIZE);
		let ram_size_u64 = cfg.ram_size.unwrap_or(snap_ram_size).max(snap_ram_size).max(crate::ram::MIN_RAM_SIZE);
		let mut ram = match backing {
			Some(b) if ram_size_u64 == snap_ram_size => Ram::open(b, ram_size_u64 as usize)?,
			_ => {
				let mut ram = Ram::try_zeroed(ram_size_u64)?;
				// page copies run on rayon's pool: each 4 KiB page of guest RAM has at most one
				// source page, so the chunks are disjoint
				let flat_pages = ram.len() / snapshot::PAGE;
				let mut src: Vec<Option<&[u8]>> = vec![None; flat_pages];
				let mut spill: Vec<(u64, &[u8])> = Vec::new();
				for (idx, data) in &snap.ram {
					let page_idx = *idx as usize;
					if page_idx < flat_pages {
						src[page_idx] = Some(*data);
					} else {
						let pa = (*idx as u64) * (snapshot::PAGE as u64);
						if !ram.contains_range(pa, data.len()) {
							return Err(format!("RAM page {} out of bounds", idx));
						}
						spill.push((pa, *data));
					}
				}
				use rayon::prelude::*;
				ram.par_chunks_mut(snapshot::PAGE).zip(src.par_iter()).for_each(|(page, s)| {
					if let Some(s) = s {
						page.copy_from_slice(s);
					}
				});
				for (pa, data) in spill {
					if !ram.write_phys(pa, data) {
						return Err(format!("failed to write chunked RAM page at 0x{:x}", pa));
					}
				}
				ram
			}
		};
		let max_vram_page = snap.vram.iter().map(|p| p.0 as usize + 1).max().unwrap_or(0) * snapshot::PAGE;
		let vram_size = cfg
			.vram_size
			.unwrap_or(max_vram_page as u64)
			.max(max_vram_page as u64)
			.max(16 << 20)
			.next_power_of_two();
		let mut svga = Svga::with_vram_bytes(vram_size);
		svga.import_state(&meta["svga"]);
		for (idx, data) in &snap.vram {
			let off = *idx as usize * snapshot::PAGE;
			if off + snapshot::PAGE <= svga.vram.len() {
				svga.vram[off..off + snapshot::PAGE].copy_from_slice(data);
			} else {
				svga.lfb_write(off as u32, data);
			}
		}
		let mut vga = Vga::new();
		vga.import_state(&meta["vga"]);
		for p in 0..4 {
			vga.planes[p].fill(0);
		}
		for (idx, data) in &snap.vga_planes {
			let plane = (*idx >> 4) as usize;
			let sub = (*idx & 0xF) as usize;
			if plane < 4 {
				vga.planes[plane][sub * snapshot::PAGE..(sub + 1) * snapshot::PAGE].copy_from_slice(data);
			}
		}
		vga.sync_bda(&ram);
		// Ensure VGA DAC and full SVGA/VGA dirty state are always synced and dirty after restore.
		if svga.is_enabled() && svga.bpp == 8 {
			svga.load_vga_dac(&vga.dac);
		}
		vga.dac_dirty = true;
		vga.dirty = true;
		svga.dirty = true;
		svga.dirty_y0 = 0;
		svga.dirty_y1 = svga.yres;
		svga.display_dirty = true;
		svga.display_dirty_y0 = 0;
		svga.display_dirty_y1 = svga.yres;
		let mut chip = Chipset::new_u64(ram.total_size());
		chip.import(&meta["memory"]);
		let mut pci = PciBus::new();
		pci.import_state(&meta["pci"], svga.vram.len() as u32);
		let mut bios = Bios::default();
		bios.import_state(&meta["bios"]);
		let mut disks: HashMap<u8, Disk> = cfg.disks.into_iter().collect();
		#[cfg(not(target_arch = "wasm32"))]
		if let Some(warn) = detect_missing_primary_hdd(meta, snap.ide_drives.as_deref(), disks.contains_key(&0x80)) {
			eprintln!("{}", warn.format_message());
		}
		if let Some(extra) = meta["bios"]["extraDiskDirtySectors"].as_array() {
			for e in extra {
				let d = num(e, "drive") as u8;
				if let Some(disk) = disks.get_mut(&d) {
					disk.apply_dirty(&e["sectors"]);
				}
			}
		}
		if let Some(ref pre_drives) = snap.ide_drives {
			for (i, d) in pre_drives.iter().enumerate() {
				if let Some(disk) = disks.get_mut(&(0x80 + i as u8)) {
					disk.apply_dirty_parsed(&d.cow);
					disk.apply_dirty_parsed(&d.device_dirty);
				}
			}
		} else if let Some(drives) = meta["ide"]["drives"].as_array() {
			for (i, d) in drives.iter().enumerate() {
				if let Some(disk) = disks.get_mut(&(0x80 + i as u8)) {
					disk.apply_dirty(&d["cowSectors"]);
					disk.apply_dirty(&d["deviceDirtySectors"]);
				}
			}
		}
		let mut cpu = Cpu::new(Mode::Bits16);
		import_cpu(&mut cpu, &meta["cpu"]);
		if cpu.mode != Mode::Bits64 {
			pci.ensure_ac97();
			if crate::dc21x4::is_wince_dc21x4_only_guest(&chip, &ram) {
				pci.ensure_dc21x4();
			}
		}
		// Sync CMOS RTC, KUSER_SHARED_DATA.SystemTime, or BDA 0x046C to live host UTC on legacy
		// guests, or anchor NT 6.0+ guests to their snapshot clock so restore never trips idle timers.
		let wall_sync = crate::snapshot::resync_wall_clock_on_restore(
			&mut ram,
			&mut chip.cmos,
			cpu.sys.cr0,
			cpu.sys.cr3,
			cpu.sys.cr4,
			cpu.sys.efer,
		);
		chip.rtc_offset_ms = wall_sync.rtc_offset_ms;
		#[cfg(not(target_arch = "wasm32"))]
		if std::env::var_os("VIBE_CLOCK_DEBUG").is_some() {
			eprintln!(
				"[clock-resync] preserved={} nt_major={:?} rtc_offset_s={:.1} cmos={} kuser={} bda={} cr0={:#x} cr3={:#x} cr4={:#x} efer={:#x}",
				wall_sync.preserved_snapshot_clock,
				wall_sync.nt_major,
				wall_sync.rtc_offset_ms as f64 / 1000.0,
				wall_sync.cmos_updated,
				wall_sync.kuser_patched,
				wall_sync.bda_updated,
				cpu.sys.cr0,
				cpu.sys.cr3,
				cpu.sys.cr4,
				cpu.sys.efer
			);
		}
		let _ = wall_sync;

		// vibeDos attachDiskImage: hard disks 0x80 and 0x81 are also the IDE master and slave,
		// sharing sectors with INT 13h
		let mut ide = IdeController::default();
		for slot in 0..2u8 {
			if let Some(d) = disks.get(&(0x80 + slot)) {
				let read_only = d.read_only;
				ide.attach_drive(slot as usize, Box::new(d.clone()), DriveOptions { read_only, ..Default::default() });
			}
		}
		if meta["ide"].is_object() {
			ide.import_with_preloaded(&meta["ide"], snap.ide_drives.as_deref(), true);
		}
		let mut lapic = LocalApic::new(0);
		if meta["apic"].is_object() {
			lapic.import(&meta["apic"]);
		}
		lapic.x2apic_enabled = (cpu.sys.apic_base & (1 << 10)) != 0;
		let ap_cpu_states = meta["apCpus"].as_array();
		let ap_apic_states = meta["apApics"].as_array();
		let meta_cpu_count = num(&meta["machine"], "cpuCount") as u32;
		// Preserve the snapshot's guest vCPU count verbatim as a floor so resuming a high-core
		// snapshot (e.g. 32 vCPUs) on a smaller host (e.g. 4 cores) never shrinks KPRCB tables.
		let snapshot_cpu_count = cpu
			.sys
			.cpu_count
			.max(meta_cpu_count)
			.max(1 + ap_cpu_states.map_or(0, |a| a.len()) as u32)
			.clamp(1, MAX_VCPUS);
		let cpu_count = match cfg.cpu_count {
			Some(req) => resolve_cpu_count(req).max(snapshot_cpu_count),
			None => snapshot_cpu_count,
		};
		let host_worker_threads = cfg.host_worker_threads.unwrap_or_else(host_cpu_count).clamp(1, MAX_VCPUS);
		cpu.sys.cpu_count = cpu_count;
		let ap_count = cpu_count.saturating_sub(1) as usize;
		if meta["hvApicAssistPage"].is_object() {
			let mut assist = HvApicAssistPage::default();
			assist.import_state(&meta["hvApicAssistPage"]);
			if assist.enabled || assist.armed || assist.armed_count > 0 || assist.fast_eoi_count > 0 {
				lapic.assist = Some(assist);
			}
		}
		let mut ap_lapics = Vec::with_capacity(ap_count);
		let mut ap_cpus = Vec::with_capacity(ap_count);
		let mut ap_wait_for_sipi = Vec::with_capacity(ap_count);
		for i in 0..ap_count {
			let apic_id = (i + 1) as u32;
			let mut ap_lapic = LocalApic::new(apic_id);
			if let Some(v) = ap_apic_states.and_then(|a| a.get(i)).filter(|v| v.is_object()) {
				ap_lapic.import(v);
			}
			let (ap_cpu, wait_sipi) = if let Some(v) = ap_cpu_states.and_then(|a| a.get(i)).filter(|v| v.is_object()) {
				let mut ap = Cpu::new(Mode::Bits16);
				import_cpu(&mut ap, v);
				ap.sys.apic_id = apic_id;
				ap.sys.cpu_count = cpu_count;
				let waiting = ap.sys.halted && !ap.sys.protected() && !ap_lapic.is_enabled();
				(ap, waiting)
			} else {
				(reset_ap_cpu(apic_id, cpu_count, None, cpu.sys.tsc), true)
			};
			ap_lapic.x2apic_enabled = (ap_cpu.sys.apic_base & (1 << 10)) != 0;
			ap_lapics.push(ap_lapic);
			ap_cpus.push(ap_cpu);
			ap_wait_for_sipi.push(wait_sipi);
		}
		let ap_pending = vec![ApPending::default(); ap_count];
		let mut ioapic = IoApic::new(cpu_count);
		if meta["ioApic"].is_object() {
			ioapic.import(&meta["ioApic"]);
		}
		let mut hpet = Hpet::new();
		if meta["hpet"].is_object() {
			hpet.import(&meta["hpet"]);
		}
		let hpet_uninitialized = hpet.gen_conf == 0
			&& hpet.main_counter == 0
			&& hpet.int_status == 0
			&& hpet.timers.iter().all(|t| t.comparator == u64::MAX && t.period == 0);
		if hpet_uninitialized
			&& cpu.sys.protected()
			&& (cpu.sys.cr0 & 0x8000_0000) != 0
			&& lapic.is_enabled()
			&& (lapic.lvt_timer & 0x10000) != 0
			&& chip.pic[0].imr == 0xFF
			&& (ioapic.redir_lo[2] & 0x10000) == 0
			&& (ioapic.redir_lo[2] & 0xFF) >= 0x30
			&& (chip.cmos[0x0B] & 0x40) == 0
			&& chip.pit.ch[0].reload == 0x10000
		{
			// Legacy Windows snapshots predating HPET serialization left HPET disabled while
			// HAL still expects Timer 0 legacy-route interrupts on IOAPIC GSI 2 at 64 Hz.
			hpet.write32(0x100, (1 << 2) | (1 << 3) | (1 << 6) | (1 << 8));
			hpet.write64(0x108, 156_250);
			hpet.write32(0x010, 3);
		}
		hpet.read_tick_ns = Some(crate::hpet::HPET_TICK_NS);
		let guest_time_ns = num(&meta["machine"], "guestTimeNs");
		let mut acpi_pm = AcpiPm::new(guest_time_ns as f64);
		if meta["acpiPm"].is_object() {
			acpi_pm.import(&meta["acpiPm"]);
		}
		acpi_pm.read_tick_ns = None;
		let mut hyperv = HyperV::new(Some(cpu_count as f64), Some(cpu_count as f64), true, 0.0);
		if meta["hyperv"].is_object() {
			hyperv.import_state(&meta["hyperv"]);
		}
		let explicit_machine_hz = parse_u64_flex(&meta["machine"]["tscFreqHz"]).filter(|&hz| hz > 0);
		let explicit_hyperv_hz = parse_u64_flex(&meta["hyperv"]["tscFreqHz"]).filter(|&hz| hz > 0);
		let explicit_ref_hz = parse_u64_flex(&meta["hvRefTscPage"]["tscFreqHz"]).filter(|&hz| hz > 0);
		let bsp_cycles = effective_tsc(&cpu);
		let tsc_freq_hz = if let Some(hz) = explicit_machine_hz {
			hz
		} else if let Some(hz) = explicit_hyperv_hz.filter(|&hz| hz != DEFAULT_HV_TSC_FREQ_HZ) {
			hz
		} else if let Some(hz) = explicit_ref_hz.filter(|&hz| hz != DEFAULT_HV_TSC_FREQ_HZ) {
			hz
		} else if (guest_time_ns > 0 && bsp_cycles > 0 && (bsp_cycles as u128) * 2 < (guest_time_ns as u128))
			|| (guest_time_ns == 0 && !meta["hyperv"].is_object() && bsp_cycles >= 1_000_000)
		{
			// vibeDos-booted and 100 MHz-calibrated snapshots run TSC at 1 cycle / 10 ns.
			100_000_000
		} else {
			DEFAULT_HV_TSC_FREQ_HZ
		};
		if hyperv.tsc_freq_hz != tsc_freq_hz {
			#[cfg(not(target_arch = "wasm32"))]
			if explicit_hyperv_hz.is_some()
				|| meta["hyperv"]["tscFreqHz"].is_number()
				|| meta["hyperv"]["tscFreqHz"].is_string()
			{
				eprintln!(
					"[tsc-guard] restore: hyperv.tscFreqHz ({}) != machine.tscFreqHz ({}); syncing hyperv",
					hyperv.tsc_freq_hz, tsc_freq_hz
				);
			}
			hyperv.tsc_freq_hz = tsc_freq_hz;
		}
		let mut hv_ref_tsc = HvRefTscPage::new(tsc_freq_hz as f64, 0);
		if meta["hvRefTscPage"].is_object() {
			hv_ref_tsc.import_state(&meta["hvRefTscPage"]);
		}
		let target_ref_hz = (tsc_freq_hz as f64).floor().max(10_000_001.0);
		let expected_scale = HvRefTscPage::compute_tsc_scale(target_ref_hz);
		let raw_ref_scale_mismatch = meta["hvRefTscPage"].is_object()
			&& parse_u64_flex(&meta["hvRefTscPage"]["tscScale"])
				.is_some_and(|s| s.abs_diff(expected_scale) > 1);
		if hv_ref_tsc.tsc_freq_hz != target_ref_hz
			|| hv_ref_tsc.tsc_scale.abs_diff(expected_scale) > 1
			|| raw_ref_scale_mismatch
		{
			#[cfg(not(target_arch = "wasm32"))]
			if meta["hvRefTscPage"].is_object() {
				eprintln!(
					"[tsc-guard] restore: hvRefTscPage (tscFreqHz={}, tscScale={}) != machine.tscFreqHz ({}, expected tscScale={}); syncing hvRefTscPage",
					hv_ref_tsc.tsc_freq_hz, hv_ref_tsc.tsc_scale, target_ref_hz, expected_scale
				);
			}
			if hv_ref_tsc.enabled {
				if bsp_cycles > 0 {
					hv_ref_tsc.recalibrate_preserving_time(target_ref_hz, bsp_cycles, Some(&mut ram));
				} else {
					hv_ref_tsc.recalibrate(target_ref_hz, None, Some(&mut ram));
				}
			} else {
				hv_ref_tsc.tsc_freq_hz = target_ref_hz;
				hv_ref_tsc.tsc_scale = expected_scale;
			}
		}
		let mut serial_mouse = SerialMouse::default();
		let serial_explicit = meta["serialMouse"].is_object() && meta["serialMouse"]["mouseAttached"].is_boolean();
		if meta["serialMouse"].is_object() {
			serial_mouse.import(&meta["serialMouse"]);
		}
		let mut inport_mouse = InPortMouse::default();
		let inport_explicit = meta["inPortMouse"].is_object() && meta["inPortMouse"]["mouseAttached"].is_boolean();
		if meta["inPortMouse"].is_object() {
			inport_mouse.import(&meta["inPortMouse"]);
		}
		let mut vmmouse = VmMouse::new();
		if meta["vmmouse"].is_object() {
			import_vmmouse_json(&mut vmmouse, &meta["vmmouse"]);
		}
		let mut usb_tablet = UsbTablet::default();
		if meta["usbTablet"].is_object() {
			usb_tablet.import(&meta["usbTablet"]);
		}
		if cfg.usb_audio_port2 {
			let was_p2_susp = usb_tablet.is_port_suspended(2);
			usb_tablet.set_keyboard_enabled(false);
			usb_tablet.set_audio_enabled(true);
			if was_p2_susp {
				usb_tablet.signal_resume_detect(2);
			}
		}
		let mut vmm_dev = VBoxVmmDev::default();
		if meta["vmmDev"].is_object() {
			vmm_dev.import(&meta["vmmDev"]);
		}
		let mut ne2000 = Ne2000::default();
		if meta["ne2000"].is_object() {
			ne2000.import(&meta["ne2000"]);
		} else if meta["nic"].is_object() && meta["nicModel"].as_str() != Some("e1000") {
			// Legacy TypeScript VDS1 snapshots (win95.vds.br, win98.vds.br) save NE2000 state
			// under `nic` (with `nicModel: "ne2k"`) instead of `ne2000`.
			ne2000.import(&meta["nic"]);
		}
		// WinCE 3.0's ISA NE2000 registry entry uses I/O base 0x0320 and IRQ 10 instead of 0x300/11.
		if !meta["ne2000"]["isaBase"].is_number() && crate::ne2000::is_wince3_isa_ne2000_guest(&chip, &ram) {
			ne2000.relocate_isa_base(crate::ne2000::WINCE3_ISA_IO_BASE);
			ne2000.set_irq(crate::ne2000::WINCE3_IRQ);
		}
		let mut e1000 = E1000Nic::default();
		if meta["e1000"].is_object() {
			e1000.import(&meta["e1000"]);
		} else if meta["nic"].is_object() && meta["nicModel"].as_str() == Some("e1000") {
			// Legacy VDS1 snapshots may store Intel 82540EM state under `nic` with `nicModel: "e1000"`.
			e1000.import(&meta["nic"]);
		}
		let mut dc21x4 = Dc21x4::default();
		if meta["dc21x4"].is_object() {
			dc21x4.import(&meta["dc21x4"]);
		}
		let mut ahci = AhciController::default();
		if meta["ahci"].is_object() {
			ahci.import_with_preloaded(&meta["ahci"], snap.ahci_cow.as_deref());
		}
		let mut dma = DualDma::new();
		if meta["dma"].is_object() {
			dma.import(&meta["dma"]);
		}
		let mut audio = AudioHardware::new(guest_time_ns as f64 / 1000.0);
		if meta["audio"].is_object() {
			audio.import(&meta["audio"]);
		}
		// Strip VBoxVmmDev (80EE:CAFE) from PCI config space unless Guest Additions already
		// negotiated with it, so Windows never raises "Found New Hardware: Base System Device".
		let vmmdev_active = vmm_dev.guest_filter_mask != 0 || vmm_dev.guest_interface_version != 0 || vmm_dev.additions_major != 0;
		if !vmmdev_active {
			pci.remove_vmmdev();
		}
		// Disable legacy COM1 Serial Mouse ('M' PnP) and InPort Bus Mouse (0x23C signature) on
		// NT/modern Windows guests unless explicitly attached or already actively listening.
		let is_nt_or_modern = (cpu.sys.cr0 & 0x8000_0001 == 0x8000_0001)
			&& (chip.aux_reporting() || (lapic.svr & 0x100 != 0) || (acpi_pm.pm1_cnt & 1 != 0) || (cpu.sys.cr4 & 0x20 != 0) || cpu.mode == Mode::Bits64);
		if is_nt_or_modern {
			if !serial_explicit && !serial_mouse.is_listening() {
				serial_mouse.set_mouse_attached(false);
			}
			if !inport_explicit && !inport_mouse.is_listening() {
				inport_mouse.set_mouse_attached(false);
			}
		}
		let mut ac97 = Ac97::new();
		ac97.nam_base = crate::pci::AC97_DEFAULT_NAM_BASE;
		ac97.nabm_base = crate::pci::AC97_DEFAULT_NABM_BASE;
		if meta["ac97"].is_object() {
			ac97.import_state(&meta["ac97"]);
		}
		// Sync relocated PCI BARs for IDE Bus Master (1:1 BAR4), USB UHCI (1:2 BAR4), VBoxVmmDev (5:0 BAR0/BAR1), and AC97 (6:0 BAR0/BAR1)
		for dev in &pci.devices {
			if (dev.slot, dev.func) == (1, 1) {
				if let Some(base) = dev.bar_base(0x20) {
					ide.relocate_bus_master(base as u16);
				}
			} else if (dev.slot, dev.func) == (1, 2) {
				if let Some(base) = dev.bar_base(0x20) {
					usb_tablet.relocate_io_base(base as u16);
				}
			} else if (dev.slot, dev.func) == (3, 0) {
				if dev.vendor_device() == (crate::e1000::VENDOR_ID, crate::e1000::DEVICE_ID) {
					if let Some(base) = dev.bar_base(0x10) {
						e1000.relocate_mmio(base);
					}
					if let Some(base) = dev.bar_base(0x14) {
						e1000.relocate_io(base as u16);
					}
				} else {
					if let Some(base) = dev.bar_base(0x10) {
						ne2000.relocate_pci_base(base as u16);
					}
					// Sync NE2000 IRQ from PCI Interrupt Line (offset 0x3C) when the guest routed
					// slot 3 to a different IRQ line (for example win95.vds.br has 0x3C=10 vs
					// legacy nic.irq=11). Skip when WinCE 3.0 ISA override already moved isa_base.
					let pci_irq = dev.config[0x3C];
					if (1..=15).contains(&pci_irq)
						&& ne2000.isa_io_base() == crate::ne2000::ISA_IO_BASE
						&& ne2000.irq != pci_irq
					{
						ne2000.set_irq(pci_irq);
					}
				}
			} else if (dev.slot, dev.func) == (crate::dc21x4::PCI_SLOT, 0) {
				if let Some(base) = dev.bar_base(0x10) {
					dc21x4.relocate_io_base(base as u16);
				}
			} else if (dev.slot, dev.func) == (4, 0) {
				if let Some(base) = dev.bar_base(0x24) {
					ahci.relocate_mmio(base);
				}
			} else if (dev.slot, dev.func) == (5, 0) {
				if let Some(base) = dev.bar_base(0x10) {
					vmm_dev.relocate_io_base(base as u16);
				}
				if let Some(base) = dev.bar_base(0x14) {
					vmm_dev.relocate_mmio_base(base);
				}
			} else if (dev.slot, dev.func) == (6, 0) {
				if let Some(base) = dev.bar_base(0x10) {
					ac97.nam_base = base as u16;
				}
				if let Some(base) = dev.bar_base(0x14) {
					ac97.nabm_base = base as u16;
				}
			}
		}

		let ac97_irq_asserted = ac97.irq_pending();
		let mut hw = Hw {
			ram,
			chip,
			vga,
			svga,
			s3: crate::s3_trio64::S3Trio64::new(),
			pci,
			disks,
			unknown_ports: Default::default(),
			reset_requested: false,
			code_pages: Vec::new(),
			code_writes: Vec::new(),
			ide,
			lapic,
			ap_lapics,
			active_cpu: 0,
			ap_pending,
			has_ap_pending: false,
			ap_lapic_dirty: false,
			bsp_nmi: false,
			ioapic,
			hpet,
			acpi_pm,
			hyperv,
			hv_ref_tsc,
			serial_mouse,
			inport_mouse,
			vmmouse,
			usb_tablet,
			vmm_dev,
			ne2000,
			e1000,
			dc21x4,
			ahci,
			current_tsc: bsp_cycles,
			dma,
			audio,
			ac97,
			audio_playback_ns: 0,
			ac97_playback_ns: 0,
			ac97_resample_accum: 0.0,
			ac97_prev_sample: [0, 0],
			ac97_irq_asserted,
			audio_host_pull_until_ns: 0,
			usb_frame_ns: 0,
			kbd_watchdog_ns: 0,
			balloon: BalloonController::default(),
			balloon_reclaim_ns: 0,
			rtc_uie_last_ns: guest_time_ns,
			rtc_pie_ns: 0,
			pit2_gate: false,
			pit2_armed: false,
			pit2_out: false,
			pit_warp_tsc_ns: 0,
			irq: IrqSink::default(),
			irq_sources: [0; 16],
			now_ns: guest_time_ns,
			wake: false,
			powered_off: false,
			bios_rom: None,
			host_launch_buf: Vec::new(),
			pending_host_launches: Vec::new(),
			hwnd_sync_bufs: std::collections::HashMap::new(),
			pending_hwnd_syncs: Vec::new(),
			seamless_bridge: crate::seamless_bridge::SeamlessBridge::new(),
		};
		if hw.serial_mouse.is_mouse_attached() {
			hw.serial_mouse.attach_bda(&mut hw.ram);
		}
		if cfg.usb_audio_port2 {
			hw.usb_tablet.sync_irq(&mut hw.irq);
		}
		// Clear stuck modifier keys (Shift/Ctrl/Alt) in BDA 0x0417/0x0418 and sanitize
		// out-of-bounds BDA keyboard ring pointers (0x041A/0x041C vs 0x0480/0x0482).
		if hw.ram.len() >= 0x500 {
			hw.ram[0x0417] &= 0xF0;
			hw.ram[0x0418] = 0;
			let kbd_start = hw.r16(0x0480);
			let kbd_end = hw.r16(0x0482);
			if kbd_start >= 0x1E && kbd_end > kbd_start && kbd_end <= 0x100 && (kbd_end - kbd_start) >= 4 {
				let head = hw.r16(0x041A);
				let tail = hw.r16(0x041C);
				let bad = head < kbd_start
					|| head >= kbd_end
					|| tail < kbd_start
					|| tail >= kbd_end
					|| ((head - kbd_start) & 1) != 0
					|| ((tail - kbd_start) & 1) != 0;
				if bad {
					hw.w16(0x041A, kbd_start);
					hw.w16(0x041C, kbd_start);
				}
			}
		}
		// repairSnapshotInterruptState: a BSP halted with IF set and every AP idle is between
		// interrupts, so stale in-service bits would block lower IRQs forever
		let aps_idle = meta["apCpus"].as_array().map(|a| a.iter().all(|c| flag(c, "halted") || flag(c, "terminated"))).unwrap_or(true);
		let idle = cpu.sys.halted && cpu.rflags & 0x200 != 0 && aps_idle;
		hw.chip.repair_after_restore(idle);
		if idle {
			hw.lapic.isr = [0; 8];
		}
		let mut active_vecs = [0u32; 8];
		for i in 0..8 {
			active_vecs[i] = hw.lapic.irr[i] | hw.lapic.isr[i];
			for ap in &hw.ap_lapics {
				active_vecs[i] |= ap.irr[i] | ap.isr[i];
			}
		}
		hw.ioapic.repair_orphaned_remote_irr(&active_vecs);
		if hw.ide.is_irq_pending() && (hw.chip.pic[1].irr & 0x40 == 0) && (hw.chip.pic[1].isr & 0x40 == 0) {
			hw.chip.raise_irq(14);
		}
		hw.service();
		// Win98 (and Win9x) snapshots can be saved with PS/2 aux disabled/unreported even though
		// VMOUSE.VXD / USER.EXE is live; auto-enable PS/2 aux so mouse input works immediately.
		if !hw.chip.aux_enabled()
			&& !hw.chip.aux_reporting()
			&& !hw.serial_mouse.is_listening()
			&& !hw.inport_mouse.is_listening()
			&& !hw.vmmouse.is_absolute_active()
			&& (hw.vmm_dev.mouse_features & 1) == 0
			&& !hw.usb_tablet.is_active()
		{
			let (sw, sh) = if hw.svga.is_enabled() {
				(hw.svga.xres.max(1), hw.svga.yres.max(1))
			} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
				(hw.vga.width as u32, hw.vga.height as u32)
			} else {
				(640u32, 480u32)
			};
			if let Some(target) = crate::guest_mouse_sync::detect_guest_kernel_mouse(&hw.ram, sw, sh, true) {
				if target.kind == crate::guest_mouse_sync::GuestKernelMouseKind::Win16User && target.addr >= 0x100_000 {
					hw.chip.set_aux_state(true, true, Some(true));
				}
			}
		}
		bios.refresh_rom_stubs(&mut hw.ram);
		let mut rust_replace = LiveRustReplacer::new();
		rust_replace.on_restore(&cpu, &mut hw);
		let hle64_env = std::env::var("VIBEBOX_HLE64").ok();
		let mut hle64 = if matches!(hle64_env.as_deref(), Some("nt52")) {
			Hle64Bridge::new_nt52()
		} else {
			Hle64Bridge::new()
		};
		// Opt-in or NT 5.2 x64 (winxp-x64): use Hle64TrapTable::new_nt52() so hot ntdll.dll
		// pages stay untouched while safe kernel/cursor traps can run.
		if matches!(hle64_env.as_deref(), Some("1") | Some("nt52"))
			&& cpu.mode == Mode::Bits64
			&& cpu.sys.cr3 != 0
			&& (cpu.sys.cr0 & 0x8000_0001) == 0x8000_0001
		{
			hle64.auto_discover_and_patch(&mut hw, cpu.sys.cr3);
		}
		let mut display_resize = DisplayResizer::default();
		display_resize.prewarm_on_restore(&cpu, &mut hw);
		let mut win32k = Win32kHle::default();
		win32k.on_restore(&cpu, &mut hw);
		let mut win30_display_resize = Win30DisplayResizer::default();
		win30_display_resize.on_restore(&cpu, &mut hw);
		let now = Instant::now();
		Ok(Machine {
			cpu,
			ap_cpus,
			ap_wait_for_sipi,
			board: Board { hw, bios, win32k, hle64, display_resize, win30_display_resize, rust_replace },
			ud_intercept: UdInterceptor::new(),
			profiler: Profiler::new(),
			perf_breakdown: PerfBreakdown::from_env(),
			idle_halt_resume: false,
			unimplemented: Vec::new(),
			pit_time: now,
			pit_frac: 0.0,
			start: now,
			total_instructions: 0,
			busy_ns: 0,
			trace: std::env::var("VIBEBOX_TRACE").ok().and_then(|s| s.parse().ok()).unwrap_or(0),
			trace_irq: std::env::var_os("VIBEBOX_TRACE_IRQ").is_some(),
			executor: None,
			mouse_engine: MouseEngine::default(),
			host_worker_threads,
			unrestricted_resources: cfg.unrestricted_resources,
			tsc_freq_hz,
			tsc_rem_ns: 0,
			tsc_icount_debt: 0,
			pending_jit_stall_ns: 0,
			pending_jit_warmup_cap_ns: None,
		})
	}

	/// Pops the oldest transmitted Ethernet frame from the active guest NIC (DC21x4, E1000, or NE2000).
	pub fn poll_net_tx(&mut self) -> Option<Vec<u8>> {
		if !self.board.hw.dc21x4.tx_frames.is_empty() {
			return Some(self.board.hw.dc21x4.tx_frames.remove(0));
		}
		if !self.board.hw.e1000.tx_frames.is_empty() {
			return Some(self.board.hw.e1000.tx_frames.remove(0));
		}
		if !self.board.hw.ne2000.tx_frames.is_empty() {
			return Some(self.board.hw.ne2000.tx_frames.remove(0));
		}
		None
	}

	/// Delivers an inbound Ethernet frame into the active guest NIC (DC21x4 if PCI 00:09.0 is
	/// 1011:0014, E1000 if PCI 00:03.0 is 8086:100E, otherwise NE2000). Returns true if accepted.
	pub fn push_net_rx(&mut self, frame: &[u8]) -> bool {
		let hw = &mut self.board.hw;
		let accepted = if hw.slot9_is_dc21x4() {
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut hw.irq, dma: None, now_ns: hw.now_ns };
			hw.dc21x4.receive_frame(&mut ctx, frame)
		} else if hw.slot3_is_e1000() {
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut hw.irq, dma: None, now_ns: hw.now_ns };
			hw.e1000.receive_frame(&mut ctx, frame, false)
		} else {
			hw.ne2000.receive_frame(&mut hw.irq, frame, false)
		};
		hw.service();
		accepted
	}

	/// Total guest virtual CPUs (BSP + APs), preserved verbatim across snapshot restores.
	#[inline]
	pub fn guest_cpu_count(&self) -> u32 {
		(1 + self.ap_cpus.len()) as u32
	}

	/// Number of guest vCPUs currently runnable (non-halted or with deliverable IRQ/NMI).
	pub fn active_runnable_vcpus(&mut self) -> u32 {
		let mut count = 0u32;
		if !self.cpu.sys.halted || self.board.hw.bsp_nmi || (self.cpu.interruptible() && self.irq_pending()) {
			count += 1;
		}
		for i in 0..self.ap_cpus.len() {
			if self.ap_is_runnable(i) {
				count += 1;
			}
		}
		count
	}

	/// Host worker concurrency for the current runnable set: `min(active_runnable_vcpus, host_worker_threads)`.
	/// Guarantees zero thread thrashing when resuming a high-vCPU snapshot on a smaller host.
	pub fn effective_host_workers(&mut self) -> u32 {
		self.active_runnable_vcpus().min(self.host_worker_threads.max(1))
	}

	/// Returns the calibrated guest TSC frequency in Hz.
	pub fn tsc_freq_hz(&self) -> u64 {
		self.tsc_freq_hz
	}

	/// Updates `self.tsc_freq_hz`, `hyperv.tsc_freq_hz`, and `hv_ref_tsc` (including
	/// `tsc_scale` and guest RAM page recalibration when enabled) so all guest time
	/// sources stay locked to the same frequency.
	pub fn set_tsc_freq_hz(&mut self, hz: u64) {
		if hz == 0 {
			return;
		}
		self.tsc_freq_hz = hz;
		self.board.hw.hyperv.tsc_freq_hz = hz;
		let target_ref_hz = (hz as f64).floor().max(10_000_001.0);
		let expected_scale = HvRefTscPage::compute_tsc_scale(target_ref_hz);
		if self.board.hw.hv_ref_tsc.tsc_freq_hz != target_ref_hz
			|| self.board.hw.hv_ref_tsc.tsc_scale.abs_diff(expected_scale) > 1
		{
			if self.board.hw.hv_ref_tsc.enabled {
				let cur_tsc = effective_tsc(&self.cpu);
				if cur_tsc > 0 {
					self.board.hw.hv_ref_tsc.recalibrate_preserving_time(target_ref_hz, cur_tsc, Some(&mut self.board.hw.ram));
				} else {
					self.board.hw.hv_ref_tsc.recalibrate(target_ref_hz, None, Some(&mut self.board.hw.ram));
				}
			} else {
				self.board.hw.hv_ref_tsc.tsc_freq_hz = target_ref_hz;
				self.board.hw.hv_ref_tsc.tsc_scale = expected_scale;
			}
		}
	}

	/// Records monotonic `icount` TSC advance from an executed slice so the next
	/// `advance_all_tsc_ns_net()` absorbs it instead of double-counting retired instructions
	/// on top of wall/virtual time during guest TSC calibration loops.
	#[inline]
	fn record_tsc_icount(&mut self, before: u64, after: u64, max_done: u64) {
		if after >= before {
			let delta = after - before;
			if delta <= max_done.saturating_add(1) {
				let cap = self.tsc_freq_hz / 4;
				self.tsc_icount_debt = self.tsc_icount_debt.saturating_add(delta).min(cap);
				return;
			}
		}
		// Guest wrote IA32_TSC (WRMSR 0x10) or jumped non-linearly: drop stale credit.
		self.tsc_icount_debt = 0;
	}

	/// Converts elapsed guest/host nanoseconds to TSC cycles at `self.tsc_freq_hz`,
	/// keeping any sub-cycle remainder in `self.tsc_rem_ns`, and applies it uniformly to BSP and APs.
	#[inline]
	fn advance_all_tsc_ns(&mut self, ns: u64) {
		if ns == 0 {
			return;
		}
		let total = (ns as u128) * (self.tsc_freq_hz as u128) + (self.tsc_rem_ns as u128);
		let cycles = (total / 1_000_000_000) as u64;
		self.tsc_rem_ns = (total % 1_000_000_000) as u64;
		let next_tsc = effective_tsc(&self.cpu).wrapping_add(cycles);
		set_effective_tsc(&mut self.cpu, next_tsc);
		self.board.hw.current_tsc = next_tsc;
		for ap in &mut self.ap_cpus {
			set_effective_tsc(ap, next_tsc);
		}
	}

	/// Like `advance_all_tsc_ns`, but subtracts `self.tsc_icount_debt` (never negative)
	/// so RDTSC stays monotonic and locked to `self.tsc_freq_hz` across busy loops.
	#[inline]
	fn advance_all_tsc_ns_net(&mut self, ns: u64) {
		if ns == 0 {
			return;
		}
		let total = (ns as u128) * (self.tsc_freq_hz as u128) + (self.tsc_rem_ns as u128);
		let cycles = (total / 1_000_000_000) as u64;
		self.tsc_rem_ns = (total % 1_000_000_000) as u64;
		let net = if cycles >= self.tsc_icount_debt {
			let rem = cycles - self.tsc_icount_debt;
			self.tsc_icount_debt = 0;
			rem
		} else {
			self.tsc_icount_debt -= cycles;
			0
		};
		if net == 0 {
			return;
		}
		let next_tsc = effective_tsc(&self.cpu).wrapping_add(net);
		set_effective_tsc(&mut self.cpu, next_tsc);
		self.board.hw.current_tsc = next_tsc;
		for ap in &mut self.ap_cpus {
			set_effective_tsc(ap, next_tsc);
		}
	}

	/// Records host-side JIT overhead and warmup activity for the next `advance_time` step.
	/// During active warmup, guest time is also capped at 10 ns/instruction (matching
	/// `run_instructions`) so cold-block setup and interpreter fallback storms do not expire
	/// guest watchdog/PLM timers.
	#[inline]
	fn record_jit_stall(&mut self, stall_ns: u64, warmup: bool, vcpu_done: u64) {
		const JIT_WARMUP_NS_PER_INSN: u64 = 10;
		if stall_ns > 0 {
			self.pending_jit_stall_ns = self.pending_jit_stall_ns.saturating_add(stall_ns);
		}
		if warmup || stall_ns > 0 {
			let cap = vcpu_done.saturating_mul(JIT_WARMUP_NS_PER_INSN);
			self.pending_jit_warmup_cap_ns = Some(
				self.pending_jit_warmup_cap_ns
					.unwrap_or(0)
					.saturating_add(cap),
			);
		} else if let Some(prev) = self.pending_jit_warmup_cap_ns {
			let cap = vcpu_done.saturating_mul(JIT_WARMUP_NS_PER_INSN);
			self.pending_jit_warmup_cap_ns = Some(prev.saturating_add(cap));
		}
	}

	/// Advances the PIT, RTC, TSC, HPET, ACPI PM and local APIC timers to host time `now`.
	/// Clamps single-step host time deltas to 100 ms so post-restore pauses or backgrounded
	/// tabs never inject multi-second TSC or timer spikes, and deducts host JIT stall time
	/// drained from `executor`. Returns the effective elapsed ns applied to guest timers.
	fn advance_time(&mut self, now: Instant) -> u64 {
		let raw_dt = now.saturating_duration_since(self.pit_time);
		if raw_dt.is_zero() {
			return 0;
		}
		self.pit_time = now;
		let raw_ns = raw_dt.as_nanos().min(u64::MAX as u128) as u64;
		let stall_ns = std::mem::take(&mut self.pending_jit_stall_ns);
		let warmup_cap_ns = self.pending_jit_warmup_cap_ns.take();
		let mut eff_ns = raw_ns.saturating_sub(stall_ns);
		if let Some(cap_ns) = warmup_cap_ns {
			eff_ns = eff_ns.min(cap_ns);
		}
		let dt = Duration::from_nanos(eff_ns).min(Duration::from_millis(100));
		let dt_ns = dt.as_nanos() as u64;
		if dt_ns == 0 {
			return 0;
		}
		let ticks_f = dt.as_secs_f64() * PIT_HZ + self.pit_frac;
		let ticks = ticks_f.floor() as i64;
		self.pit_frac = ticks_f - ticks as f64;
		self.advance_all_tsc_ns_net(dt_ns);
		if ticks > 0 {
			// fire channel 0 once per elapsed period, at most a few times per call so a stalled
			// host does not queue a burst the guest can only see as one IRQ anyway
			let mut left = ticks;
			let mut fired = 0;
			while left > 0 {
				let hw = &mut self.board.hw;
				let step = left.min(hw.chip.pit.ticks_to_fire());
				left -= step;
				if hw.chip.pit.tick(step) {
					hw.chip.raise_irq(0);
					hw.tick_rtc_uie_only();
					fired += 1;
					if fired >= 4 {
						// drop the rest of the backlog
						let rest = left % hw.chip.pit.ticks_to_fire().max(1);
						hw.chip.pit.tick(rest);
						break;
					}
				}
			}
		}
		self.board.hw.tick_rtc_pie_ns(dt_ns);
		self.board.hw.advance_devices(dt_ns, dt_ns as f64 / 10.0);
		dt_ns
	}

	/// The CPU's CR8 as the local APIC sees it (getCr8: long mode only).
	/// In 32-bit/non-long mode, leave `lapic.cr8` alone because `LocalApic` keeps it
	/// synced with MMIO TPR[7:4] writes and snapshot imports for `effective_tpr_class()`.
	fn sync_cr8(&mut self) {
		if self.cpu.mode == Mode::Bits64 {
			let cr8 = (self.cpu.sys.cr8 & 0xF) as u8;
			self.board.hw.lapic.cr8 = cr8;
			self.board.hw.lapic.set_tpr_from_cr8(cr8 as u32);
		}
	}

	/// Fast check for whether the 8259 pair, local APIC IRR, or Hyper-V assist page could
	/// have a pending interrupt, avoiding the 8-word IRR scan on every block boundary.
	#[inline]
	fn has_any_irq_candidate(&self) -> bool {
		let hw = &self.board.hw;
		if ((hw.chip.pic[0].irr & !hw.chip.pic[0].imr) | (hw.chip.pic[1].irr & !hw.chip.pic[1].imr)) != 0 {
			return true;
		}
		if hw.lapic.assist.as_ref().is_some_and(|a| a.enabled && a.armed) {
			return true;
		}
		if hw.lapic.is_enabled() {
			let irr = &hw.lapic.irr;
			if (irr[0] | irr[1] | irr[2] | irr[3] | irr[4] | irr[5] | irr[6] | irr[7]) != 0 {
				return true;
			}
		}
		false
	}

	/// An unmasked interrupt is waiting at the local APIC or the 8259 pair.
	#[inline]
	fn irq_pending(&mut self) -> bool {
		if !self.has_any_irq_candidate() {
			return false;
		}
		self.sync_cr8();
		let hw = &mut self.board.hw;
		hw.chip.has_pending_irq() || hw.lapic.has_pending_interrupt(&mut hw.ram)
	}

	/// Cpu16.deliverPendingIrq: a local APIC vector of 16 or above goes first, then the 8259.
	#[inline]
	fn deliver_irq(&mut self) -> bool {
		if self.board.hw.bsp_nmi {
			self.board.hw.bsp_nmi = false;
			self.cpu.sys.halted = false;
			self.cpu.interrupt(&mut self.board, 2);
			return true;
		}
		if !self.has_any_irq_candidate() || !self.cpu.interruptible() {
			return false;
		}
		self.deliver_irq_slow()
	}

	#[cold]
	fn deliver_irq_slow(&mut self) -> bool {
		self.sync_cr8();
		let apic_vec = {
			let hw = &mut self.board.hw;
			hw.lapic.take_pending_vector(&mut hw.ram)
		};
		if apic_vec >= 16 {
			if self.trace_irq {
				eprintln!("apic vec {:02X} at {:04X}:{:X} icount {}", apic_vec, self.cpu.seg[CS].selector, self.cpu.rip, self.total_instructions);
			}
			self.cpu.sys.halted = false;
			self.cpu.interrupt(&mut self.board, apic_vec as u8);
			return true;
		}
		if !self.board.hw.chip.has_pending_irq() {
			return false;
		}
		if let Some(v) = self.board.hw.chip.ack_irq() {
			if self.trace_irq {
				eprintln!("irq vec {:02X} at {:04X}:{:04X} sp {:04X}:{:04X} isr {:02X}/{:02X} icount {}", v, self.cpu.seg[CS].selector, self.cpu.rip, self.cpu.seg[SS].selector, self.cpu.gpr[4] as u16, self.board.hw.chip.pic[0].isr, self.board.hw.chip.pic[1].isr, self.total_instructions);
			}
			self.cpu.interrupt(&mut self.board, v);
			return true;
		}
		false
	}

	/// Adaptive instruction batch size for run loops: up to 262,144 when no short timer
	/// is armed and no device IRQ is pending, clamping to the nearest PIT, HPET, LAPIC, or
	/// USB tablet deadline down to the 4,096 base slice.
	#[inline]
	fn adaptive_slice(&self) -> u64 {
		const BASE_SLICE: u64 = 4096;
		// 524,288 insns is ~2.9 ms at 180 MIPS (well under 15.6 ms NT tick / 16.6 ms frame),
		// halving BudgetJmpCacheTooBig exits in idle ACPI PM polling loops.
		const BURST_SLICE: u64 = 524_288;
		let any_interruptible = self.cpu.interruptible()
			|| (!self.ap_cpus.is_empty() && self.ap_cpus.iter().any(|ap| ap.interruptible()));
		if (any_interruptible && self.has_any_irq_candidate())
			|| self.board.hw.wake
			|| !self.board.hw.irq.events.is_empty()
		{
			return BASE_SLICE;
		}
		let hw = &self.board.hw;
		let mut slice = BURST_SLICE;
		if let Some(c) = hw.lapic.next_timer_deadline_cycles() {
			if c < BASE_SLICE as f64 {
				return BASE_SLICE;
			}
			slice = slice.min(c as u64);
		}
		if !hw.ap_lapics.is_empty() {
			for ap_lapic in &hw.ap_lapics {
				if let Some(c) = ap_lapic.next_timer_deadline_cycles() {
					if c < BASE_SLICE as f64 {
						return BASE_SLICE;
					}
					slice = slice.min(c as u64);
				}
			}
		}
		if let Some(hpet_ns) = hw.hpet.next_deadline_ns() {
			let hpet_instrs = (hpet_ns / 10.0) as u64;
			if hpet_instrs < BASE_SLICE {
				return BASE_SLICE;
			}
			slice = slice.min(hpet_instrs);
		}
		let pit_ticks = hw.chip.pit.ticks_to_fire();
		if pit_ticks > 0 {
			let pit_instrs = (pit_ticks as u64).saturating_mul(1000);
			if pit_instrs < BASE_SLICE {
				return BASE_SLICE;
			}
			slice = slice.min(pit_instrs);
		}
		// Only clamp BURST_SLICE (262,144) to 1 ms UHCI frame boundaries when USB has pending
		// reports, IRQ, control work, or buffered audio; otherwise idle USB caps every NT 6.x
		// guest slice to <= 99,999 (budget_avg ~35k).
		if hw.usb_tablet.is_running() && hw.usb_tablet.has_pending_work() {
			let usb_instrs = 1_000_000u64.saturating_sub(hw.usb_frame_ns) / 10;
			slice = slice.min(usb_instrs.max(BASE_SLICE));
		}
		slice.max(BASE_SLICE)
	}

	/// Applies queued INIT, SIPI, NMI, and wake events from `Hw::ap_pending` to `ap_cpus`.
	fn apply_ap_pending(&mut self) {
		if !self.board.hw.has_ap_pending {
			return;
		}
		self.board.hw.has_ap_pending = false;
		let cpu_count = self.cpu.sys.cpu_count;
		let bsp_tsc = effective_tsc(&self.cpu);
		for i in 0..self.ap_cpus.len() {
			let p = std::mem::take(&mut self.board.hw.ap_pending[i]);
			if p.init {
				self.ap_cpus[i] = reset_ap_cpu((i + 1) as u32, cpu_count, None, bsp_tsc);
				self.ap_wait_for_sipi[i] = true;
			}
			if let Some(vec) = p.sipi {
				// Per Intel SDM Vol 3A, ignore a second SIPI once the AP has left wait-for-SIPI
				// and entered protected/long mode, while still delivering any queued NMI or wake.
				if self.ap_wait_for_sipi[i] {
					self.ap_cpus[i] = reset_ap_cpu((i + 1) as u32, cpu_count, Some(vec), bsp_tsc);
					self.ap_wait_for_sipi[i] = false;
					continue;
				}
			}
			if self.ap_wait_for_sipi[i] {
				continue;
			}
			if p.nmi {
				self.board.hw.ap_pending[i].nmi = true;
				self.board.hw.has_ap_pending = true;
				self.ap_cpus[i].sys.halted = false;
			}
			if p.wake {
				self.ap_cpus[i].sys.halted = false;
			}
		}
	}

	#[inline]
	fn ap_has_irq_candidate(&self, i: usize) -> bool {
		if self.ap_wait_for_sipi[i] {
			return false;
		}
		let apic = &self.board.hw.ap_lapics[i];
		if apic.assist.as_ref().is_some_and(|a| a.enabled && a.armed) {
			return true;
		}
		if apic.is_enabled() {
			let irr = &apic.irr;
			if (irr[0] | irr[1] | irr[2] | irr[3] | irr[4] | irr[5] | irr[6] | irr[7]) != 0 {
				return true;
			}
		}
		false
	}

	fn ap_has_deliverable_irq(&mut self, i: usize) -> bool {
		if self.ap_wait_for_sipi[i] {
			return false;
		}
		if self.board.hw.ap_pending[i].nmi {
			return true;
		}
		if !self.ap_cpus[i].interruptible() || !self.ap_has_irq_candidate(i) {
			return false;
		}
		if self.ap_cpus[i].mode == Mode::Bits64 {
			self.board.hw.ap_lapics[i].cr8 = (self.ap_cpus[i].sys.cr8 & 0xF) as u8;
		}
		let hw = &mut self.board.hw;
		hw.ap_lapics[i].has_pending_interrupt(&mut hw.ram)
	}

	fn ap_is_runnable(&mut self, i: usize) -> bool {
		if self.ap_wait_for_sipi[i] {
			return false;
		}
		!self.ap_cpus[i].sys.halted || self.ap_has_deliverable_irq(i)
	}

	fn any_ap_runnable(&mut self) -> bool {
		for i in 0..self.ap_cpus.len() {
			if self.ap_is_runnable(i) {
				return true;
			}
		}
		false
	}

	#[inline]
	fn all_cpus_halted(&mut self) -> bool {
		if self.board.hw.wake {
			self.board.hw.wake = false;
			self.cpu.sys.halted = false;
		}
		if !self.ap_cpus.is_empty() {
			self.apply_ap_pending();
		}
		let bsp_idle = self.cpu.sys.halted && !self.board.hw.bsp_nmi && !(self.cpu.interruptible() && self.irq_pending());
		if !bsp_idle {
			return false;
		}
		self.ap_cpus.is_empty() || !self.any_ap_runnable()
	}

	fn deliver_ap_irq(&mut self, i: usize) -> bool {
		if self.ap_wait_for_sipi[i] {
			return false;
		}
		if std::mem::take(&mut self.board.hw.ap_pending[i].nmi) {
			self.ap_cpus[i].sys.halted = false;
			self.ap_cpus[i].interrupt(&mut self.board, 2);
			return true;
		}
		if !self.ap_cpus[i].interruptible() || !self.ap_has_irq_candidate(i) {
			return false;
		}
		if self.ap_cpus[i].mode == Mode::Bits64 {
			self.board.hw.ap_lapics[i].cr8 = (self.ap_cpus[i].sys.cr8 & 0xF) as u8;
		}
		let apic_vec = {
			let hw = &mut self.board.hw;
			hw.ap_lapics[i].take_pending_vector(&mut hw.ram)
		};
		if !self.board.hw.ap_lapics[i].eois.is_empty() {
			self.board.hw.ap_lapic_dirty = true;
			self.board.hw.service();
		}
		if apic_vec >= 16 {
			if self.trace_irq {
				eprintln!("ap{} apic vec {:02X} at {:04X}:{:X} icount {}", i + 1, apic_vec, self.ap_cpus[i].seg[CS].selector, self.ap_cpus[i].rip, self.total_instructions);
			}
			self.ap_cpus[i].sys.halted = false;
			self.ap_cpus[i].interrupt(&mut self.board, apic_vec as u8);
			return true;
		}
		false
	}

	fn run_ap_slice(&mut self, i: usize, n: u64, ex: &mut Option<Box<dyn BlockExecutor>>, mut interp_miss: Option<&mut u64>) -> u64 {
		let mut done = 0;
		self.board.hw.active_cpu = i + 1;
		while done < n {
			if self.board.hw.powered_off {
				self.ap_cpus[i].sys.halted = true;
				break;
			}
			if self.ap_cpus[i].sys.halted {
				if !self.deliver_ap_irq(i) {
					break;
				}
			} else if self.ap_cpus[i].interruptible() || self.board.hw.ap_pending[i].nmi {
				self.deliver_ap_irq(i);
			}
			if self.board.hle64.is_active() && self.ap_cpus[i].mode == Mode::Bits64 {
				let trap_rip = self.ap_cpus[i].rip;
				let t_h = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
				let handled = self.board.hle64.handle_trap(&mut self.ap_cpus[i], &mut self.board.hw);
				if let Some(t) = t_h {
					let el = t.elapsed().as_nanos() as u64;
					self.perf_breakdown.hooks_ns = self.perf_breakdown.hooks_ns.saturating_add(el);
					self.perf_breakdown.hle64_ns = self.perf_breakdown.hle64_ns.saturating_add(el);
				}
				if handled {
					if self.perf_breakdown.enabled {
						self.perf_breakdown.hle64_traps = self.perf_breakdown.hle64_traps.saturating_add(1);
					}
					done += 1;
					continue;
				}
				if let Some(va) = self.board.hle64.temporarily_unpatch(&mut self.board.hw, trap_rip) {
					// Execute the real guest instruction once on decline so patched UD2 never faults on APs.
					let mut ap_idle_resume = false;
					let t_i = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
					step_cpu_with_ud_guard(
						&mut self.ap_cpus[i],
						&mut self.board,
						&mut self.ud_intercept,
						&mut self.unimplemented,
						&mut ap_idle_resume,
					);
					if let Some(t) = t_i {
						self.perf_breakdown.interp_fallback_ns = self.perf_breakdown.interp_fallback_ns.saturating_add(t.elapsed().as_nanos() as u64);
						self.perf_breakdown.interp_steps = self.perf_breakdown.interp_steps.saturating_add(1);
					}
					self.board.hle64.repatch_trap(&mut self.board.hw, va);
					done += 1;
					if self.ap_cpus[i].sys.exit == Some(vibe_cpu::system::Exit::Reset) {
						self.board.hw.reset_requested = true;
					}
					if self.ap_cpus[i].sys.halted
						|| self.board.hw.reset_requested
						|| self.board.hw.wake
						|| self.board.hw.bsp_nmi
						|| self.board.hw.has_ap_pending
					{
						break;
					}
					continue;
				}
			}
			if let Some(executor) = ex.as_mut() {
				let max = n - done;
				let t_b = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
				let res = executor.execute(&mut self.ap_cpus[i], &mut self.board, max);
				if let Some(t) = t_b {
					self.perf_breakdown.block_exec_ns = self.perf_breakdown.block_exec_ns.saturating_add(t.elapsed().as_nanos() as u64);
					self.perf_breakdown.block_calls = self.perf_breakdown.block_calls.saturating_add(1);
				}
				if let Some(k) = res {
					debug_assert!(k >= 1 && k <= max, "ap block retired {} of {}", k, max);
					done += k.clamp(1, max);
					let yield_tail = executor.take_budget_tail_yield();
					if self.ap_cpus[i].sys.exit == Some(vibe_cpu::system::Exit::Reset) {
						self.board.hw.reset_requested = true;
					}
					if yield_tail
						|| self.ap_cpus[i].sys.halted
						|| self.board.hw.reset_requested
						|| self.board.hw.wake
						|| self.board.hw.bsp_nmi
						|| self.board.hw.has_ap_pending
					{
						break;
					}
					continue;
				}
				if executor.take_budget_tail_yield() && done > 0 {
					break;
				}
				if let Some(cnt) = interp_miss.as_deref_mut() {
					*cnt = cnt.saturating_add(1);
				}
			}
			let is_pause = next_insn_is_pause(&mut self.ap_cpus[i], &mut self.board);
			let mut ap_idle_resume = false;
			if self.board.hw.ap_lapics[i].is_tsc_deadline_mode()
				|| self.board.hw.hyperv.guest_os_id_lo != 0
				|| self.board.hw.hyperv.guest_os_id_hi != 0
			{
				self.board.hw.current_tsc = effective_tsc(&self.ap_cpus[i]);
			}
			let t_i = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
			step_cpu_with_ud_guard(
				&mut self.ap_cpus[i],
				&mut self.board,
				&mut self.ud_intercept,
				&mut self.unimplemented,
				&mut ap_idle_resume,
			);
			if let Some(t) = t_i {
				self.perf_breakdown.interp_fallback_ns = self.perf_breakdown.interp_fallback_ns.saturating_add(t.elapsed().as_nanos() as u64);
				self.perf_breakdown.interp_steps = self.perf_breakdown.interp_steps.saturating_add(1);
			}
			done += 1;
			if self.ap_cpus[i].sys.exit == Some(vibe_cpu::system::Exit::Reset) {
				self.board.hw.reset_requested = true;
			}
			if is_pause
				|| self.ap_cpus[i].sys.halted
				|| self.board.hw.reset_requested
				|| self.board.hw.wake
				|| self.board.hw.bsp_nmi
				|| self.board.hw.has_ap_pending
			{
				break;
			}
		}
		self.board.hw.active_cpu = 0;
		self.total_instructions += done;
		done
	}

	fn sync_warp_tsc(&mut self) {
		let warp_ns = std::mem::take(&mut self.board.hw.pit_warp_tsc_ns);
		if warp_ns > 0 {
			self.advance_all_tsc_ns(warp_ns);
		}
	}

	fn smp_has_pending_irq_or_ipi(&mut self) -> bool {
		let hw = &self.board.hw;
		if hw.bsp_nmi
			|| hw.has_ap_pending
			|| hw.ap_lapic_dirty
			|| !hw.irq.events.is_empty()
			|| !hw.lapic.ipis.is_empty()
		{
			return true;
		}
		if self.irq_pending() {
			return true;
		}
		for i in 0..self.ap_cpus.len() {
			if self.ap_wait_for_sipi[i] {
				continue;
			}
			if self.board.hw.ap_pending[i].nmi || !self.board.hw.ap_lapics[i].ipis.is_empty() {
				return true;
			}
			if self.ap_has_irq_candidate(i) {
				if self.ap_cpus[i].mode == Mode::Bits64 {
					self.board.hw.ap_lapics[i].cr8 = (self.ap_cpus[i].sys.cr8 & 0xF) as u8;
				}
				let hw = &mut self.board.hw;
				if hw.ap_lapics[i].has_pending_interrupt(&mut hw.ram) {
					return true;
				}
			}
		}
		false
	}

	fn run_slice_smp_mode(&mut self, n: u64, advance_virtual_devices: bool) -> u64 {
		let t_slice = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
		let mut ex = self.executor.take();
		let mut total_done = 0u64;
		let mut slice_interp = 0u64;
		let mut slice_vcpu_done = 0u64;
		while total_done < n {
			if self.board.hw.powered_off
				|| self.board.hw.reset_requested
			{
				break;
			}
			self.apply_ap_pending();
			let any_ap_active = self.any_ap_runnable();
			if self.board.hw.wake {
				self.board.hw.wake = false;
				self.cpu.sys.halted = false;
			}
			let bsp_active = !self.cpu.sys.halted || self.board.hw.bsp_nmi || (self.cpu.interruptible() && self.irq_pending());
			if !bsp_active && !any_ap_active {
				break;
			}
			let rem = n - total_done;
			if !any_ap_active {
				self.board.hw.active_cpu = 0;
				let tsc_before = effective_tsc(&self.cpu);
				let (done, yielded_tail) = match ex.as_mut() {
					Some(executor) => self.run_slice_with_tail(rem, |cpu, board, max| {
						let r = executor.execute(cpu, board, max);
						if !advance_virtual_devices && r.is_none() {
							slice_interp = slice_interp.saturating_add(1);
						}
						(r, executor.take_budget_tail_yield())
					}),
					None => (self.run_slice_with(rem, |_, _, _| None), false),
				};
				total_done += done;
				slice_vcpu_done = slice_vcpu_done.saturating_add(done);
				let bsp_eff = effective_tsc(&self.cpu);
				for ap in &mut self.ap_cpus {
					set_effective_tsc(ap, bsp_eff);
				}
				self.record_tsc_icount(tsc_before, bsp_eff, done);
				let t_dev = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
				if advance_virtual_devices {
					let step = done.max(1);
					self.advance_all_tsc_ns_net(done * 10);
					self.board.hw.advance_devices(done * 10, step as f64);
				}
				self.sync_warp_tsc();
				if let Some(t) = t_dev {
					self.perf_breakdown.device_tick_ns = self.perf_breakdown.device_tick_ns.saturating_add(t.elapsed().as_nanos() as u64);
				}
				self.apply_ap_pending();
				// Break out on a budget-tail yield instead of looping back with a tiny tail
				// that triggers repeated early:budget_tail_skip interpreter steps in vibe-jit.
				if (yielded_tail && total_done > 0) || (done == 0 && !self.any_ap_runnable()) {
					break;
				}
				continue;
			}
			// Avoid collapsing to tiny slices whenever IF=0 (spinlocks/syscalls/interrupt
			// handlers); only tighten to 1024 when an IRQ, NMI, or IPI is actually pending.
			let any_non_interruptible = (!self.cpu.sys.halted && !self.cpu.interruptible())
				|| self.ap_cpus.iter().enumerate().any(|(i, ap)| {
					!self.ap_wait_for_sipi[i] && !ap.sys.halted && !ap.interruptible()
				});
			let quantum = if any_non_interruptible {
				if self.smp_has_pending_irq_or_ipi() { 1024 } else { 8192 }
			} else if self.smp_has_pending_irq_or_ipi() {
				8192
			} else {
				// Match adaptive_slice() BURST_SLICE (524_288) when IF=1 and no IRQ/IPI is pending.
				524_288
			};
			let slice = rem.min(quantum);
			let base_eff_tsc = effective_tsc(&self.cpu);

			self.board.hw.active_cpu = 0;
			let (bsp_done, bsp_yielded_tail) = if bsp_active {
				match ex.as_mut() {
					Some(executor) => self.run_slice_with_tail(slice, |cpu, board, max| {
						let r = executor.execute(cpu, board, max);
						if !advance_virtual_devices && r.is_none() {
							slice_interp = slice_interp.saturating_add(1);
						}
						(r, executor.take_budget_tail_yield())
					}),
					None => (self.run_slice_with(slice, |_, _, _| None), false),
				}
			} else {
				(0, false)
			};
			let mut round_max_tsc = effective_tsc(&self.cpu);
			let mut round_instrs = bsp_done;
			let mut max_vcpu_done = bsp_done;
			self.apply_ap_pending();

			let ap_count = self.ap_cpus.len();
			for i in 0..ap_count {
				self.apply_ap_pending();
				if !self.ap_is_runnable(i) {
					continue;
				}
				// Advance each AP to round_max_tsc (not base_eff_tsc) so sequentially
				// executed vCPUs never observe TSC go backwards within the same SMP round
				// (which triggers MILERR_QPC_TIME_WENT_BACKWARD 0x8898009b in Windows DWM).
				let ap_eff = round_max_tsc.max(effective_tsc(&self.ap_cpus[i]));
				set_effective_tsc(&mut self.ap_cpus[i], ap_eff);
				let ap_done = self.run_ap_slice(
					i,
					slice,
					&mut ex,
					if advance_virtual_devices { None } else { Some(&mut slice_interp) },
				);
				let after_eff = effective_tsc(&self.ap_cpus[i]);
				if after_eff > round_max_tsc {
					round_max_tsc = after_eff;
				}
				round_instrs += ap_done;
				if ap_done > max_vcpu_done {
					max_vcpu_done = ap_done;
				}
				if !self.board.hw.ap_lapics[i].eois.is_empty() || !self.board.hw.ap_lapics[i].ipis.is_empty() {
					self.board.hw.ap_lapic_dirty = true;
					self.board.hw.service();
				}
			}
			self.board.hw.active_cpu = 0;
			// Keep every vCPU on a single synchronized monotonic TSC so Windows SMP
			// watchdogs (CLOCK_WATCHDOG_TIMEOUT / DPC_WATCHDOG_VIOLATION) never see skew.
			set_effective_tsc(&mut self.cpu, round_max_tsc);
			for ap in &mut self.ap_cpus {
				set_effective_tsc(ap, round_max_tsc);
			}
			// Because APs chain from round_max_tsc, the round TSC advance equals
			// round_instrs (not max_vcpu_done); pass round_instrs so tsc_icount_debt
			// absorbs all retired instructions without resetting to 0.
			self.record_tsc_icount(base_eff_tsc, round_max_tsc, round_instrs);
			self.apply_ap_pending();

			total_done += round_instrs;
			slice_vcpu_done = slice_vcpu_done.saturating_add(max_vcpu_done);
			let t_dev = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
			if advance_virtual_devices {
				let time_cycles = max_vcpu_done.max(1);
				self.advance_all_tsc_ns_net(time_cycles * 10);
				self.board.hw.advance_devices(time_cycles * 10, time_cycles as f64);
			}
			self.board.hw.current_tsc = effective_tsc(&self.cpu);
			self.sync_warp_tsc();
			if let Some(t) = t_dev {
				self.perf_breakdown.device_tick_ns = self.perf_breakdown.device_tick_ns.saturating_add(t.elapsed().as_nanos() as u64);
			}
			if round_instrs == 0 || (bsp_yielded_tail && total_done > 0 && n.saturating_sub(total_done) <= 256) {
				break;
			}
		}
		self.board.hw.active_cpu = 0;
		let (slice_stall_ns, slice_warmup) = match ex.as_mut() {
			Some(executor) => (executor.take_host_stall_ns(), executor.jit_warmup_active()),
			None => (0, false),
		};
		self.executor = ex;
		if !advance_virtual_devices && self.executor.is_some() {
			self.record_jit_stall(slice_stall_ns, slice_warmup || slice_interp >= 64, slice_vcpu_done);
		}
		let t_hook = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
		if self.board.win32k.enabled {
			self.board.win32k.poll(&self.cpu, &mut self.board.hw, total_done);
			self.flush_win32k_ring();
		}
		if self.board.display_resize.is_active() {
			self.board.display_resize.poll(&self.cpu, &mut self.board.hw, total_done);
		}
		if self.board.win30_display_resize.is_active() {
			self.board.win30_display_resize.poll(&self.cpu, &mut self.board.hw, total_done);
		}
		if self.board.win30_display_resize.has_active_planar_size() {
			self.board.win30_display_resize.sync_planar_mode(&self.cpu, &mut self.board.hw);
		}
		if self.board.rust_replace.enabled {
			self.board.rust_replace.poll_smp(&self.cpu, &self.ap_cpus, &mut self.board.hw, total_done);
		}
		if let Some(t) = t_hook {
			self.perf_breakdown.hooks_ns = self.perf_breakdown.hooks_ns.saturating_add(t.elapsed().as_nanos() as u64);
		}
		if let Some(t) = t_slice {
			self.perf_breakdown.slice_total_ns = self.perf_breakdown.slice_total_ns.saturating_add(t.elapsed().as_nanos() as u64);
		}
		total_done
	}

	/// Runs up to `n` instructions (or until all CPUs halt with nothing to wake them), through
	/// the installed block executor when there is one.
	fn run_slice(&mut self, n: u64) -> u64 {
		self.run_slice_mode(n, true)
	}

	/// Runs up to `n` instructions without advancing virtual device clocks, for wall-clock loops.
	pub fn run_slice_realtime(&mut self, n: u64) -> u64 {
		self.run_slice_mode(n, false)
	}

	fn run_slice_mode(&mut self, n: u64, advance_virtual_devices: bool) -> u64 {
		if !self.ap_cpus.is_empty() {
			return self.run_slice_smp_mode(n, advance_virtual_devices);
		}
		let prof_t0 = if self.profiler.enabled { Some(Instant::now()) } else { None };
		let t_slice = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
		let tsc_before = effective_tsc(&self.cpu);
		let mut slice_interp = 0u64;
		let done = match self.executor.take() {
			Some(mut ex) => {
				let done = self.run_slice_with_impl(n, |cpu, board, max| {
					let r = ex.execute(cpu, board, max);
					if !advance_virtual_devices && r.is_none() {
						slice_interp = slice_interp.saturating_add(1);
					}
					(r, ex.take_budget_tail_yield())
				});
				let stall_ns = ex.take_host_stall_ns();
				let warmup = ex.jit_warmup_active();
				self.executor = Some(ex);
				if !advance_virtual_devices {
					self.record_jit_stall(stall_ns, warmup || slice_interp >= 64, done);
				}
				done
			}
			None => self.run_slice_with(n, |_, _, _| None),
		};
		let tsc_after = effective_tsc(&self.cpu);
		self.record_tsc_icount(tsc_before, tsc_after, done);
		if let Some(t0) = prof_t0 {
			let elapsed_ns = t0.elapsed().as_nanos() as u64;
			self.profiler.record_slice(&self.cpu, self.total_instructions, done, elapsed_ns, self.cpu.sys.halted);
			if self.profiler.has_breakpoints {
				let pc = linear_pc(&self.cpu);
				self.profiler.check_breakpoint(pc);
			}
		}
		let t_dev = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
		if advance_virtual_devices {
			// stepFrame's guest clock: 10 ns per instruction for the HPET and the PM timer, and
			// the local APIC timer counts instructions
			self.advance_all_tsc_ns_net(done * 10);
			self.board.hw.current_tsc = effective_tsc(&self.cpu);
			self.board.hw.advance_devices(done * 10, done as f64);
		}
		self.sync_warp_tsc();
		if let Some(t) = t_dev {
			self.perf_breakdown.device_tick_ns = self.perf_breakdown.device_tick_ns.saturating_add(t.elapsed().as_nanos() as u64);
		}
		let t_hook = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
		if self.board.win32k.enabled {
			self.board.win32k.poll(&self.cpu, &mut self.board.hw, done);
			self.flush_win32k_ring();
		}
		if self.board.display_resize.is_active() {
			self.board.display_resize.poll(&self.cpu, &mut self.board.hw, done);
		}
		if self.board.win30_display_resize.is_active() {
			self.board.win30_display_resize.poll(&self.cpu, &mut self.board.hw, done);
		}
		if self.board.win30_display_resize.has_active_planar_size() {
			self.board.win30_display_resize.sync_planar_mode(&self.cpu, &mut self.board.hw);
		}
		if self.board.rust_replace.enabled {
			self.board.rust_replace.poll_smp(&self.cpu, &self.ap_cpus, &mut self.board.hw, done);
		}
		if let Some(t) = t_hook {
			self.perf_breakdown.hooks_ns = self.perf_breakdown.hooks_ns.saturating_add(t.elapsed().as_nanos() as u64);
		}
		if let Some(t) = t_slice {
			self.perf_breakdown.slice_total_ns = self.perf_breakdown.slice_total_ns.saturating_add(t.elapsed().as_nanos() as u64);
		}
		done
	}

	/// Guest time a halted CPU skips to: the nearest of the PIT, RTC PIE, any local APIC timer
	/// deadline (BSP or AP), and any interrupt-enabled HPET comparator deadline.
	fn halt_wait_ns(&self) -> f64 {
		let hw = &self.board.hw;
		let pit = (hw.chip.pit.ticks_to_fire() as f64 - self.pit_frac).max(0.0) * 1e9 / PIT_HZ;
		let mut ns = pit;
		if let Some(period_ns) = hw.rtc_pie_period_ns() {
			let rem = period_ns.saturating_sub(hw.rtc_pie_ns).max(1_000);
			ns = ns.min(rem as f64);
		}
		if let Some(c) = hw.lapic.next_timer_deadline_cycles() {
			ns = ns.min((c * 10.0).max(1000.0));
		}
		for ap_lapic in &hw.ap_lapics {
			if let Some(c) = ap_lapic.next_timer_deadline_cycles() {
				ns = ns.min((c * 10.0).max(1000.0));
			}
		}
		if let Some(hpet_ns) = hw.hpet.next_deadline_ns() {
			ns = ns.min(hpet_ns.max(1000.0));
		}
		ns
	}

	/// Advances the HPET, PM timer and local APIC timer across `ns` of halted time.
	fn idle_devices(&mut self, ns: u64) {
		let t_dev = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
		self.board.hw.advance_devices(ns, ns as f64 / 10.0);
		if let Some(t) = t_dev {
			self.perf_breakdown.device_tick_ns = self.perf_breakdown.device_tick_ns.saturating_add(t.elapsed().as_nanos() as u64);
		}
	}

	/// The core run loop with a pluggable block runner: before each instruction boundary it
	/// delivers pending IRQs and wakes HLT exactly as the interpreter path does, then calls
	/// `block` with the CPU, the bus and the instructions left in the slice (`max`, at least
	/// 1). `block` returns Some(k) with 1 <= k <= max after running compiled code, or None
	/// to fall back to one interpreter step (cold code, a fault to deliver, anything it does
	/// not handle). Stopping at `max` keeps slice ends, and so every timer tick between
	/// slices, on the same instruction as an interpreter-only run. Faults raised inside compiled code
	/// should leave RIP at the faulting instruction and return None, so the interpreter
	/// re-executes it and delivers the exception through the IDT.
	pub fn run_slice_with<F: FnMut(&mut Cpu, &mut Board, u64) -> Option<u64>>(&mut self, n: u64, mut block: F) -> u64 {
		self.run_slice_with_impl(n, |cpu, board, max| (block(cpu, board, max), false))
	}

	fn run_slice_with_impl<F: FnMut(&mut Cpu, &mut Board, u64) -> (Option<u64>, bool)>(&mut self, n: u64, block: F) -> u64 {
		self.run_slice_with_tail(n, block).0
	}

	fn run_slice_with_tail<F: FnMut(&mut Cpu, &mut Board, u64) -> (Option<u64>, bool)>(&mut self, n: u64, mut block: F) -> (u64, bool) {
		let mut done = 0;
		let mut yielded_tail = false;
		let is_smp = !self.ap_cpus.is_empty();
		let hle64_active = self.board.hle64.is_active();
		let perf = self.perf_breakdown.enabled;
		let mut trace_on = self.trace > 0;
		while done < n {
			if self.board.hw.powered_off {
				self.cpu.sys.halted = true;
				break;
			}
			if self.board.hw.wake {
				self.board.hw.wake = false;
				self.cpu.sys.halted = false;
			}
			if self.cpu.sys.halted {
				let t_irq = if perf { Some(Instant::now()) } else { None };
				let woke = self.deliver_irq();
				if let Some(t) = t_irq {
					self.perf_breakdown.irq_ns = self.perf_breakdown.irq_ns.saturating_add(t.elapsed().as_nanos() as u64);
				}
				if !woke {
					break;
				}
			} else if self.cpu.interruptible() {
				let t_irq = if perf { Some(Instant::now()) } else { None };
				self.deliver_irq();
				if let Some(t) = t_irq {
					self.perf_breakdown.irq_ns = self.perf_breakdown.irq_ns.saturating_add(t.elapsed().as_nanos() as u64);
				}
			}
			if trace_on {
				self.trace -= 1;
				trace_on = self.trace > 0;
				let d = self.cpu.describe(&mut self.board);
				let g = &self.cpu.gpr;
				eprintln!("{} ax={:04X} bx={:04X} cx={:04X} dx={:04X} si={:04X} di={:04X} bp={:04X} sp={:04X} ds={:04X} es={:04X} ss={:04X} fl={:04X}", d, g[0] as u16, g[3] as u16, g[1] as u16, g[2] as u16, g[6] as u16, g[7] as u16, g[5] as u16, g[4] as u16, self.cpu.seg[DS].selector, self.cpu.seg[ES].selector, self.cpu.seg[SS].selector, self.cpu.rflags as u16);
			}
			if hle64_active && self.cpu.mode == Mode::Bits64 {
				let trap_rip = self.cpu.rip;
				let t_h = if perf { Some(Instant::now()) } else { None };
				let handled = self.board.hle64.handle_trap(&mut self.cpu, &mut self.board.hw);
				if let Some(t) = t_h {
					let el = t.elapsed().as_nanos() as u64;
					self.perf_breakdown.hooks_ns = self.perf_breakdown.hooks_ns.saturating_add(el);
					self.perf_breakdown.hle64_ns = self.perf_breakdown.hle64_ns.saturating_add(el);
				}
				if handled {
					if perf {
						self.perf_breakdown.hle64_traps = self.perf_breakdown.hle64_traps.saturating_add(1);
					}
					done += 1;
					continue;
				}
				if let Some(va) = self.board.hle64.temporarily_unpatch(&mut self.board.hw, trap_rip) {
					// Execute the real guest instruction once on decline so the patched UD2 trap opcode never faults.
					let t_i = if perf { Some(Instant::now()) } else { None };
					step_cpu_with_ud_guard(
						&mut self.cpu,
						&mut self.board,
						&mut self.ud_intercept,
						&mut self.unimplemented,
						&mut self.idle_halt_resume,
					);
					if let Some(t) = t_i {
						self.perf_breakdown.interp_fallback_ns = self.perf_breakdown.interp_fallback_ns.saturating_add(t.elapsed().as_nanos() as u64);
						self.perf_breakdown.interp_steps = self.perf_breakdown.interp_steps.saturating_add(1);
					}
					self.board.hle64.repatch_trap(&mut self.board.hw, va);
					done += 1;
					if self.cpu.sys.exit == Some(vibe_cpu::system::Exit::Reset) {
						self.board.hw.reset_requested = true;
					}
					if (is_smp && (self.cpu.sys.halted || self.board.hw.has_ap_pending))
						|| self.board.hw.reset_requested
					{
						break;
					}
					continue;
				}
			}
			if !trace_on {
				let max = n - done;
				let t_b = if perf { Some(Instant::now()) } else { None };
				let (res, yield_tail) = block(&mut self.cpu, &mut self.board, max);
				if let Some(t) = t_b {
					self.perf_breakdown.block_exec_ns = self.perf_breakdown.block_exec_ns.saturating_add(t.elapsed().as_nanos() as u64);
					self.perf_breakdown.block_calls = self.perf_breakdown.block_calls.saturating_add(1);
				}
				if let Some(k) = res {
					debug_assert!(k >= 1 && k <= max, "block retired {} of {}", k, max);
					done += k.clamp(1, max);
					if self.cpu.sys.exit == Some(vibe_cpu::system::Exit::Reset) {
						self.board.hw.reset_requested = true;
					}
					if yield_tail {
						yielded_tail = true;
						break;
					}
					if (is_smp && (self.cpu.sys.halted || self.board.hw.has_ap_pending))
						|| self.board.hw.reset_requested
					{
						break;
					}
					continue;
				}
				if yield_tail && done > 0 {
					yielded_tail = true;
					break;
				}
			}
			let is_pause = is_smp && next_insn_is_pause(&mut self.cpu, &mut self.board);
			if self.board.hw.lapic.is_tsc_deadline_mode()
				|| self.board.hw.hyperv.guest_os_id_lo != 0
				|| self.board.hw.hyperv.guest_os_id_hi != 0
			{
				self.board.hw.current_tsc = effective_tsc(&self.cpu);
			}
			let t_i = if perf { Some(Instant::now()) } else { None };
			step_cpu_with_ud_guard(
				&mut self.cpu,
				&mut self.board,
				&mut self.ud_intercept,
				&mut self.unimplemented,
				&mut self.idle_halt_resume,
			);
			if let Some(t) = t_i {
				self.perf_breakdown.interp_fallback_ns = self.perf_breakdown.interp_fallback_ns.saturating_add(t.elapsed().as_nanos() as u64);
				self.perf_breakdown.interp_steps = self.perf_breakdown.interp_steps.saturating_add(1);
			}
			done += 1;
			if self.cpu.sys.exit == Some(vibe_cpu::system::Exit::Reset) {
				self.board.hw.reset_requested = true;
			}
			if is_pause
				|| (is_smp && (self.cpu.sys.halted || self.board.hw.has_ap_pending))
				|| self.board.hw.reset_requested
			{
				break;
			}
		}
		self.total_instructions += done;
		(done, yielded_tail)
	}

	/// Runs the guest in real time until `deadline`, sleeping while it is halted.
	pub fn run_until(&mut self, deadline: Instant) -> RunStats {
		let t0 = Instant::now();
		let mut instr = 0;
		loop {
			let now = Instant::now();
			self.advance_time(now);
			if now >= deadline {
				break;
			}
			if self.all_cpus_halted() {
				// sleep to the next timer interrupt or the deadline
				// wasm32 has no thread sleep: hand the rest of the slice back to the page
				#[cfg(target_arch = "wasm32")]
				break;
				#[cfg(not(target_arch = "wasm32"))]
				{
					let wake = now + Duration::from_secs_f64(self.halt_wait_ns() / 1e9);
					let until = wake.min(deadline);
					if until > now {
						std::thread::sleep(until - now);
					}
					continue;
				}
			}
			let slice = self.adaptive_slice();
			let slice_t0 = Instant::now();
			instr += self.run_slice_realtime(slice);
			self.busy_ns = self.busy_ns.saturating_add(slice_t0.elapsed().as_nanos() as u64);
			if self.board.hw.reset_requested {
				break;
			}
		}
		let all_halted = self.cpu.sys.halted && self.ap_cpus.iter().all(|ap| ap.sys.halted);
		RunStats { instructions: instr, halted: all_halted, elapsed: t0.elapsed() }
	}

	/// Runs in real time until `deadline` or `max` instructions, whichever comes first, and
	/// returns as soon as the guest halts with nothing pending instead of sleeping. This is the
	/// slice a browser frame runs (vibe-wasm), where the host cannot block.
	pub fn run_frame(&mut self, max: u64, deadline: Instant) -> RunStats {
		let t0 = Instant::now();
		let instr = self.run_frame_inner(max, t0, deadline);
		let all_halted = self.cpu.sys.halted && self.ap_cpus.iter().all(|ap| ap.sys.halted);
		RunStats { instructions: instr, halted: all_halted, elapsed: t0.elapsed() }
	}

	/// Same loop as `run_frame`, taking a relative duration so callers avoid a second
	/// `Instant::now()` / `elapsed()` pair across the WASM/JS clock boundary.
	pub fn run_frame_for(&mut self, max: u64, budget: Duration) -> u64 {
		if max == 0 || budget.is_zero() {
			return 0;
		}
		let t0 = Instant::now();
		let deadline = t0 + budget;
		self.run_frame_inner(max, t0, deadline)
	}

	fn run_frame_inner(&mut self, max: u64, t0: Instant, deadline: Instant) -> u64 {
		const BASE_SLICE: u64 = 4096;
		let budget = deadline.saturating_duration_since(t0);
		let clock_check_batch: u64 = if budget <= Duration::from_millis(8) {
			4096
		} else if cfg!(target_arch = "wasm32") || budget <= Duration::from_millis(16) {
			8192
		} else {
			65_536
		};
		if self.board.hw.powered_off {
			return 0;
		}
		let mut instr = 0;
		let mut since_clock = 0u64;
		let mut warp_rounds = 0u8;
		self.advance_time(t0);
		if t0 >= deadline {
			return 0;
		}
		while instr < max {
			if since_clock >= clock_check_batch {
				let now = Instant::now();
				self.advance_time(now);
				since_clock = 0;
				if now >= deadline {
					break;
				}
			}
			if self.all_cpus_halted() {
				// On wasm32, return immediately to the JS event loop on HLT with no pending IRQ
				// so idle desktops do not burn CPU on synthetic timer wakeups. Keep the accelerated
				// warp loop while a display resize is active so 18.2 Hz PIT guests finish quickly.
				let resize_active = self.board.display_resize.is_active() || self.board.win30_display_resize.is_active();
				#[cfg(target_arch = "wasm32")]
				if !resize_active {
					break;
				}
				// Warp short HLT timer waits (up to 20 ms, 8 rounds/frame; widened to 100 ms,
				// 48 rounds/frame while a display resize is active so 18.2 Hz PIT guests do not
				// stall waiting for real-time ticks between resize steps) when not blocked in
				// BIOS ROM INT 16h keyboard wait. Loop without calling Instant::now() on every
				// warp round to limit WASM to JS clock crossings.
				let in_bios_kbd_wait = !self.cpu.sys.protected() && self.cpu.seg[CS].selector == 0xF000;
				let max_warp_rounds = if resize_active { 48 } else { 8 };
				let max_warp_ns = if resize_active { 100_000_000.0 } else { 20_000_000.0 };
				let mut woke = false;
				while !self.board.hw.powered_off
					&& self.cpu.interruptible()
					&& !in_bios_kbd_wait
					&& warp_rounds < max_warp_rounds
				{
					let wait = self.halt_wait_ns();
					if wait > max_warp_ns {
						break;
					}
					let wait_ns = wait.ceil().max(1.0) as u64;
					let pit_wait = self.board.hw.chip.pit.ticks_to_fire();
					let t = ((wait * PIT_HZ / 1e9).ceil() as i64).clamp(1, pit_wait);
					let hw = &mut self.board.hw;
					if hw.chip.pit.tick(t) {
						hw.chip.raise_irq(0);
						hw.tick_rtc();
					}
					self.advance_all_tsc_ns(wait_ns);
					self.idle_devices(wait_ns);
					warp_rounds += 1;
					if !self.all_cpus_halted() {
						woke = true;
						break;
					}
				}
				if woke {
					continue;
				}
				break;
			}
			let rem = max - instr;
			let batch_rem = clock_check_batch.saturating_sub(since_clock).max(1);
			let slice = if rem <= BASE_SLICE { rem.min(batch_rem) } else { self.adaptive_slice().min(rem).min(batch_rem) };
			let k = self.run_slice_realtime(slice);
			instr += k;
			since_clock = since_clock.saturating_add(k);
			if self.board.hw.reset_requested {
				break;
			}
		}
		if since_clock >= clock_check_batch {
			self.advance_time(Instant::now());
		}
		instr
	}

	/// Runs a fixed number of instructions on virtual time (one PIT clock per 1000 guest
	/// instructions plus warps across HLT), for headless captures and benchmarks.
	pub fn run_instructions(&mut self, n: u64) -> RunStats {
		let t0 = Instant::now();
		let mut done = 0;
		while done < n {
			let slice = self.adaptive_slice();
			let slice_t0 = Instant::now();
			let k = self.run_slice((n - done).min(slice));
			self.busy_ns = self.busy_ns.saturating_add(slice_t0.elapsed().as_nanos() as u64);
			done += k;
			let t_dev = if self.perf_breakdown.enabled { Some(Instant::now()) } else { None };
			let pit_ticks = (k / 1000).max(1) as i64;
			let hw = &mut self.board.hw;
			if hw.chip.pit.tick(pit_ticks) {
				hw.chip.raise_irq(0);
				hw.tick_rtc();
				hw.service();
			}
			if let Some(t) = t_dev {
				self.perf_breakdown.device_tick_ns = self.perf_breakdown.device_tick_ns.saturating_add(t.elapsed().as_nanos() as u64);
			}
			if self.all_cpus_halted() {
				// warp to the next timer interrupt (PIT, local APIC or HPET)
				let wait = self.halt_wait_ns();
				let wait_ns = wait.ceil().max(1.0) as u64;
				let pit_wait = self.board.hw.chip.pit.ticks_to_fire();
				let t = ((wait * PIT_HZ / 1e9).ceil() as i64).clamp(1, pit_wait);
				let hw = &mut self.board.hw;
				if hw.chip.pit.tick(t) {
					hw.chip.raise_irq(0);
					hw.tick_rtc();
				}
				self.advance_all_tsc_ns(wait_ns);
				self.idle_devices(wait_ns);
				done += 1;
			}
			if self.board.hw.reset_requested {
				break;
			}
		}
		let all_halted = self.cpu.sys.halted && self.ap_cpus.iter().all(|ap| ap.sys.halted);
		RunStats { instructions: done, halted: all_halted, elapsed: t0.elapsed() }
	}

	/// Runs a pass of the transparent zero-page / VirtIO balloon sparse chunk reclaimer
	/// on `ChunkedRam`, returning reclamation statistics.
	pub fn reclaim_ram_chunks(&mut self) -> ReclaimStats {
		let hw = &mut self.board.hw;
		hw.ram.reclaim_sparse_chunks(&mut hw.balloon)
	}

	/// Renders the visible screen (SVGA when its DISPI mode is enabled, else VGA) into `out`
	/// as R, G, B, A bytes per pixel; returns (width, height).
	/// Advances the win32k GPU command frame boundary so `GpuCmdRing::overflowed` never wedges
	/// permanently across frames.
	pub fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		self.board.win32k.begin_gpu_frame();
		let hw = &mut self.board.hw;
		if hw.vga.is_s3_mmio_enabled() {
			return hw.s3.render_with_crtc_cursor(
				&hw.svga.vram,
				&hw.vga.dac,
				&hw.vga.crtc_regs,
				&hw.vga.s3_crtc,
				hw.svga.host_dom_cursor_active,
				out,
			);
		}
		if hw.svga.is_active_for_render() {
			hw.svga.tick_mode_switch_hold();
			if hw.vga.dac_dirty && hw.svga.active_bpp() == 8 {
				hw.svga.load_vga_dac(&hw.vga.dac);
				hw.vga.dac_dirty = false;
			}
			return hw.svga.render(out);
		}
		let ms = if !hw.vga.is_text_mode() && !hw.vga.dirty && !hw.vga.full_dirty && !hw.vga.dac_dirty {
			0.0
		} else {
			self.start.elapsed().as_secs_f64() * 1000.0
		};
		hw.vga.render(&hw.ram, ms, out)
	}

	/// Resets the win32k 2D GPU command ring for the next frame.
	pub fn begin_gpu_frame(&mut self) {
		self.board.win32k.begin_gpu_frame();
	}

	/// Drains validated win32k 2D GPU commands emitted since the last frame boundary.
	pub fn take_gpu_cmds(&mut self) -> Vec<crate::gpu_cmd::GpuCmd2d> {
		self.board.win32k.take_gpu_cmds()
	}

	/// A scancode byte (set 1, with 0xE0 prefixes as separate bytes) from the host keyboard.
	pub fn key(&mut self, scancode: u8) {
		if self.board.win32k.enabled && self.board.win32k.is_keyboard_trapped() {
			// win32k takes the key as a record (win32k_hle.rs); one key per batch rings the guest
			self.board.win32k.push_scancode(scancode);
			self.flush_win32k_ring();
			self.cpu.sys.halted = false;
			return;
		}
		if self.board.hw.usb_tablet.is_keyboard_active() {
			let hw = &mut self.board.hw;
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx { mem: PhysMem { ram: flat }, irq: &mut hw.irq, dma: None, now_ns: hw.now_ns };
			hw.usb_tablet.inject_usb_key_scancode(&mut ctx, scancode, false);
			hw.service();
			self.cpu.sys.halted = false;
			return;
		}
		self.board.hw.chip.push_scancode(scancode);
		self.board.hw.service();
		self.cpu.sys.halted = false;
	}

	fn flush_win32k_ring(&mut self) {
		if self.board.win32k.ring.is_empty() {
			return;
		}
		for b in std::mem::take(&mut self.board.win32k.ring) {
			self.board.hw.chip.push_scancode(b);
		}
		self.board.hw.service();
	}

	pub fn hle64_telemetry(&self) -> Hle64Telemetry {
		self.board.hle64.telemetry()
	}

	pub fn rust_replace_telemetry(&self) -> RustReplaceTelemetry {
		self.board.rust_replace.telemetry()
	}

	pub fn ud_intercepted_count(&self) -> u64 {
		self.ud_intercept.ud_intercepted_count
	}

	pub fn ud_forwarded_count(&self) -> u64 {
		self.ud_intercept.ud_forwarded_count
	}

	pub fn last_intercepted_ud(&self) -> &[UdRecord] {
		self.ud_intercept.last_intercepted_opcodes()
	}

	pub fn ud_telemetry(&self) -> UdInterceptTelemetry {
		self.ud_intercept.telemetry()
	}

	/// True while win32k's mouse reader is trapped and the guest's PS/2 mouse reports, so
	/// mouse_abs places the pointer exactly.
	pub fn win32k_mouse_active(&self) -> bool {
		self.board.win32k.enabled && self.board.win32k.is_input_trapped() && self.board.hw.chip.aux_reporting()
	}

	/// The pointer at (x, y) with `buttons` (bit 0 left, 1 right, 2 middle) and a wheel delta in
	/// WHEEL_DELTA units, through win32k's raw input (win32k_hle.rs). False when that path is not
	/// available; the caller then sends PS/2 motion.
	pub fn mouse_abs(&mut self, x: i32, y: i32, buttons: u8, wheel: i32) -> bool {
		if !self.win32k_mouse_active() {
			return false;
		}
		let (w, h) = if self.board.hw.svga.is_enabled() { (self.board.hw.svga.xres as u32, self.board.hw.svga.yres as u32) } else { (640, 480) };
		self.board.win32k.push_mouse(x, y, buttons, wheel, w, h);
		// one zero packet completes win32k's pending mouse read; its records are replaced
		if self.board.hw.chip.kbd_queue_len().1 == 0 {
			self.board.hw.chip.push_mouse(0, 0, 0);
		}
		self.board.hw.service();
		self.cpu.sys.halted = false;
		true
	}

	/// Seeds SVGA's preferred display size, synthetic EDID, and dynamic VBE ROM modes
	/// (0x0160/0x0161) without triggering an in-guest resize. Used for cold boots and
	/// snapshot rebakes so Explorer wakes already at the target resolution.
	pub fn seed_display_size(&mut self, w: u32, h: u32) -> (u32, u32) {
		if w == 0 || h == 0 {
			return self.board.hw.svga.preferred_display_size();
		}
		let aligned_w = (w / 8 * 8).clamp(640, 2560);
		let aligned_h = (h / 2 * 2).clamp(480, 1600);
		let hw = &mut self.board.hw;
		let (sw, sh) = hw.svga.set_preferred_display_size(aligned_w, aligned_h);
		hw.svga.sync_dynamic_vbe_rom_modes(&mut hw.ram);
		(sw, sh)
	}

	/// Requests a live guest display resize to `width` x `height`. Updates SVGA EDID and
	/// dynamic VBE modes (0x0160/0x0161), fires VBoxVmmDev display-change events if Guest
	/// Additions are listening, and otherwise arms the in-guest `DisplayResizer` so Windows
	/// guests without Guest Additions switch resolution live.
	pub fn request_display_resize(&mut self, width: u32, height: u32) -> (u32, u32) {
		if width == 0 || height == 0 {
			return self.board.hw.svga.preferred_display_size();
		}
		let aligned_w = (width / 8 * 8).clamp(640, 2560);
		let aligned_h = (height / 2 * 2).clamp(480, 1600);
		let hw = &mut self.board.hw;
		// WinCE guests (unique PIC vector bases 0x40/0x48) use fixed display drivers with no
		// SVGA/VMMDev dynamic resize support; return actual current dimensions untouched.
		if crate::display_resize::is_wince_guest(hw) {
			return if hw.vga.is_s3_mmio_enabled() {
				(hw.s3.width.max(1), hw.s3.height.max(1))
			} else if hw.svga.is_enabled() {
				(hw.svga.xres.max(1), hw.svga.yres.max(1))
			} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
				(hw.vga.width as u32, hw.vga.height as u32)
			} else {
				hw.vga.text_pixel_size()
			};
		}
		if !self.cpu.sys.protected() && !hw.svga.is_enabled() && hw.vga.is_text_mode() {
			let (tw, th) = hw.vga.resize_text_mode(&mut hw.ram, width, height);
			self.board.bios.sync_mouse_bounds_to_video_mode(&hw.vga, &hw.svga);
			return (tw, th);
		}
		// Real-mode planar VGA guests (Win1.01/2.03/3.0): resolve before mutating SVGA/EDID/
		// VMMDev so fixed guests like Win1.01 return their real VGA dimensions cleanly.
		if !self.cpu.sys.protected() && !hw.svga.is_enabled() && hw.vga.is_planar_mode() {
			if let Some((rw, rh)) = self.board.win30_display_resize.request(&self.cpu, hw, width, height) {
				return (rw, rh);
			}
			return (hw.vga.width.max(1) as u32, hw.vga.height.max(1) as u32);
		}
		// Fixed non-SVGA protected-mode guests (e.g. NT 3.1 640x480 planar VGA): return actual
		// VGA dimensions without mutating preferred_display_size, EDID, or VMMDev state.
		if self.cpu.sys.protected() && !hw.svga.is_enabled() && !hw.vga.is_text_mode() {
			return (hw.vga.width.max(1) as u32, hw.vga.height.max(1) as u32);
		}
		// Fast-return current dimensions on duplicate resize requests (no redundant EDID/ROM/
		// VMMDev IRQ).
		if hw.svga.is_enabled()
			&& hw.svga.xres == aligned_w
			&& hw.svga.yres == aligned_h
			&& hw.svga.preferred_display_size() == (aligned_w, aligned_h)
			&& !self.board.display_resize.is_active()
		{
			return (hw.svga.xres, hw.svga.yres);
		}
		// Do not mutate preferred_display_size / dynamic VBE ROM modes while an earlier
		// ChangeDisplaySettings call is in-flight, or vbemp.sys reads the old ScreenStride
		// while BIOS INT 10h 4F02h sets the new xres.
		let (w, h) = if self.cpu.sys.protected() && self.cpu.sys.paging() && self.board.display_resize.is_in_flight() {
			(aligned_w, aligned_h)
		} else {
			let (w, h) = hw.svga.set_preferred_display_size(aligned_w, aligned_h);
			hw.svga.sync_dynamic_vbe_rom_modes(&mut hw.ram);
			(w, h)
		};
		let bpp = if hw.svga.is_enabled() && (hw.svga.bpp == 8 || hw.svga.bpp >= 16) { hw.svga.bpp } else { 32 };
		hw.vmm_dev.set_display_change_request(&mut hw.irq, w, h, bpp, 0);
		if self.cpu.sys.protected()
			&& hw.svga.is_enabled()
			&& (hw.vmm_dev.guest_filter_mask & crate::vbox_vmmdev::EVENT_DISPLAY_CHANGE_REQUEST) == 0
		{
			if self.cpu.sys.paging() {
				self.board.display_resize.request(hw, w, h, bpp);
			} else if hw.svga.bpp == 8 {
				// Windows 3.1 Standard Mode (16-bit protected mode, no paging, SVGA256.DRV 8bpp).
				let w31 = w.min(2048);
				let h31 = h.min(1600);
				if self.board.display_resize.request_win31(&self.cpu, hw, w31, h31) {
					return (w31, h31);
				}
			}
		}
		(w, h)
	}

	/// Drains host app IDs queued by the guest via port 0x51A or CPUID leaf 0x40000099.
	pub fn take_host_launches(&mut self) -> Vec<String> {
		self.board.hw.take_host_launches()
	}

	/// Updates host-mirrored seamless mode state, windows, and shortcuts for guest ports 0x051D/0x051E.
	pub fn update_seamless_state(
		&mut self,
		enabled: bool,
		windows: Vec<crate::seamless_bridge::HostWindowEntry>,
		shortcuts: Vec<crate::seamless_bridge::HostShortcutEntry>,
	) {
		let br = &mut self.board.hw.seamless_bridge;
		br.set_enabled(enabled);
		br.set_windows(windows);
		br.set_shortcuts(shortcuts);
	}

	/// Drains Guest -> Host seamless commands queued via ports 0x051D/0x051E.
	pub fn take_seamless_cmds(&mut self) -> Vec<crate::seamless_bridge::SeamlessGuestCmd> {
		self.board.hw.seamless_bridge.take_cmds()
	}

	fn screen_dimensions(&self) -> (u32, u32) {
		let hw = &self.board.hw;
		if hw.vga.is_s3_mmio_enabled() {
			(hw.s3.width.max(1), hw.s3.height.max(1))
		} else if hw.svga.is_enabled() {
			(hw.svga.xres.max(1), hw.svga.yres.max(1))
		} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
			(hw.vga.width as u32, hw.vga.height as u32)
		} else {
			hw.vga.text_pixel_size()
		}
	}

	/// Sets whether the host DOM cursor is active (suppresses SVGA hw cursor and guest cursors)
	/// or inactive (raw capture / Pointer Lock: restores guest cursor bitmaps and SVGA hw cursor).
	pub fn set_host_dom_cursor_active(&mut self, active: bool, root: Option<&Root>) {
		let was_special = self.mouse_engine.wince_gpe_cursor.is_suppressed()
			|| self.mouse_engine.reactos_cursor.is_suppressed()
			|| self.mouse_engine.kolibri_cursor.is_suppressed()
			|| self.mouse_engine.winnt35_cursor.is_suppressed()
			|| self.mouse_engine.winnt31_cursor.is_suppressed();
		let hw = &mut self.board.hw;
		self.mouse_engine.set_host_dom_cursor_active_ram(active, &mut hw.svga, &mut hw.ram, root);
		for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
			hw.note_code_write(pa, len);
		}
		let svga_en = hw.svga.is_enabled();
		self.board.bios.set_host_dom_cursor_active(active, &mut hw.ram, &mut hw.vga, svga_en);
		let now_special = self.mouse_engine.wince_gpe_cursor.is_suppressed()
			|| self.mouse_engine.reactos_cursor.is_suppressed()
			|| self.mouse_engine.kolibri_cursor.is_suppressed()
			|| self.mouse_engine.winnt35_cursor.is_suppressed()
			|| self.mouse_engine.winnt31_cursor.is_suppressed();
		if active && !was_special && now_special {
			self.nudge_erase_baked_cursor();
		}
	}

	pub fn host_dom_cursor_active(&self) -> bool {
		self.mouse_engine.host_dom_cursor_active()
	}

	/// Returns true when any guest cursor suppressor has actively blanked or hidden
	/// the guest software cursor.
	pub fn is_guest_cursor_suppressed(&self) -> bool {
		self.mouse_engine.is_guest_cursor_suppressed()
	}

	/// Enables or disables legacy COM1 Serial Mouse ('M' PnP) and InPort Bus Mouse (0x23C).
	pub fn set_legacy_mice_attached(&mut self, attached: bool) {
		self.board.hw.serial_mouse.set_mouse_attached(attached);
		self.board.hw.inport_mouse.set_mouse_attached(attached);
	}

	/// Feeds mono signed 16-bit PCM samples captured from the host microphone into the SB16 ADC.
	pub fn push_mic_pcm(&mut self, samples: &[i16], sample_rate: u32) {
		self.board.hw.audio.push_mic_pcm(samples, sample_rate);
	}

	/// True when the guest has an active unpaused SB16 ADC DMA recording transfer.
	pub fn is_audio_recording(&self) -> bool {
		self.board.hw.audio.is_recording()
	}

	/// Mixes SB16 DMA/DAC, OPL3 FM, and PC speaker into interleaved stereo `f32` samples.
	pub fn mix_audio_samples(&mut self, frames: usize, sample_rate: f64) -> Vec<f32> {
		let hw = &mut self.board.hw;
		hw.audio_host_pull_until_ns = hw.now_ns.saturating_add(500_000_000);
		hw.audio_playback_ns = 0;
		let rate = if sample_rate.is_finite() && sample_rate > 0.0 {
			sample_rate.clamp(4000.0, 192_000.0)
		} else {
			44_100.0
		};
		let clamped_frames = frames.min(16_384);
		let p61 = hw.chip.in8(0x61);
		let ch2_reload = if hw.chip.pit.ch[2].reload > 0 {
			hw.chip.pit.ch[2].reload as u32
		} else {
			0x10000
		};
		let mut out = {
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut ctx = DevCtx {
				mem: PhysMem { ram: flat },
				irq: &mut hw.irq,
				dma: Some(&mut hw.dma),
				now_ns: hw.now_ns,
			};
			hw.audio.mix_audio_samples(&mut ctx, clamped_frames, rate, Some((p61, ch2_reload)))
		};
		if hw.ac97.channels[crate::ac97::CH_PCM_OUT].running() && clamped_frames > 0 {
			hw.ac97_playback_ns = 0;
			let ac97_rate = hw.ac97.front_dac_rate().clamp(8_000, 48_000) as f64;
			if (ac97_rate - rate).abs() < 1.0 {
				hw.ac97_resample_accum = 0.0;
				let mut idx = 0usize;
				let pending = hw.ac97.step_playback_sink_ram(&hw.ram, clamped_frames, |l, r| {
					if idx + 1 < out.len() {
						out[idx] = (out[idx] + (l as f32 / 32_768.0)).clamp(-1.0, 1.0);
						out[idx + 1] = (out[idx + 1] + (r as f32 / 32_768.0)).clamp(-1.0, 1.0);
						idx += 2;
					}
				});
				hw.sync_ac97_irq(pending);
			} else {
				let exact = (clamped_frames as f64) * ac97_rate / rate + hw.ac97_resample_accum;
				let src_frames = exact.floor().max(0.0) as usize;
				hw.ac97_resample_accum = exact - src_frames as f64;
				let mut ac97_pcm = Vec::with_capacity(src_frames * 2);
				let pending = hw.ac97.step_playback_ram(&hw.ram, src_frames, &mut ac97_pcm);
				let got = ac97_pcm.len() / 2;
				let prev = hw.ac97_prev_sample;
				if got > 0 {
					let ratio = (got as f64) / (clamped_frames as f64);
					for i in 0..clamped_frames {
						let pos = (i as f64) * ratio;
						let idx0 = (pos.floor() as usize).min(got - 1);
						let idx1 = (idx0 + 1).min(got - 1);
						let frac = (pos - pos.floor()) as f32;
						let l0 = ac97_pcm[idx0 * 2] as f32;
						let r0 = ac97_pcm[idx0 * 2 + 1] as f32;
						let l1 = ac97_pcm[idx1 * 2] as f32;
						let r1 = ac97_pcm[idx1 * 2 + 1] as f32;
						let l = (l0 + (l1 - l0) * frac) / 32_768.0;
						let r = (r0 + (r1 - r0) * frac) / 32_768.0;
						let dst_i = i * 2;
						if dst_i + 1 < out.len() {
							out[dst_i] = (out[dst_i] + l).clamp(-1.0, 1.0);
							out[dst_i + 1] = (out[dst_i + 1] + r).clamp(-1.0, 1.0);
						}
					}
					hw.ac97_prev_sample = [ac97_pcm[(got - 1) * 2], ac97_pcm[(got - 1) * 2 + 1]];
				} else if prev != [0, 0] {
					let l = prev[0] as f32 / 32_768.0;
					let r = prev[1] as f32 / 32_768.0;
					for i in 0..clamped_frames {
						let dst_i = i * 2;
						if dst_i + 1 < out.len() {
							out[dst_i] = (out[dst_i] + l).clamp(-1.0, 1.0);
							out[dst_i + 1] = (out[dst_i + 1] + r).clamp(-1.0, 1.0);
						}
					}
				}
				hw.sync_ac97_irq(pending);
			}
		} else if !hw.ac97.channels[crate::ac97::CH_PCM_OUT].running() {
			hw.ac97_playback_ns = 0;
			hw.ac97_resample_accum = 0.0;
			hw.ac97_prev_sample = [0, 0];
		}
		if hw.usb_tablet.is_audio_enabled() && hw.usb_tablet.audio().buffered_samples() > 0 && clamped_frames > 0 {
			let muted = hw.usb_tablet.audio().mute;
			let vol_db = hw.usb_tablet.audio().volume_db256 as f32 / 256.0;
			let gain = if muted { 0.0 } else { 10.0f32.powf(vol_db / 20.0).clamp(0.0, 1.0) };
			let usb_pcm = hw.usb_tablet.audio_mut().drain_pcm_i16(clamped_frames * 2);
			if gain > 0.0 {
				for (dst, src) in out.iter_mut().zip(usb_pcm.iter()) {
					*dst = (*dst + ((*src as f32 / 32_768.0) * gain)).clamp(-1.0, 1.0);
				}
			}
		}
		hw.service();
		out
	}

	/// Returns the single active mouse transport selected by priority.
	pub fn mouse_transport(&self) -> MouseTransport {
		let hw = &self.board.hw;
		self.mouse_engine.router.select_transport_with_vmmouse(&hw.chip, &hw.serial_mouse, &hw.inport_mouse, &hw.usb_tablet, &hw.vmm_dev, &self.board.win32k, Some(&hw.vmmouse))
	}

	/// Unified absolute mouse movement in guest pixels (x, y) with PS/2 button mask (bits 0..2).
	pub fn mouse_move_abs(&mut self, x: f64, y: f64, buttons: u8) -> MouseTransport {
		let (screen_w, screen_h) = self.screen_dimensions();
		self.board.bios.sync_mouse_bounds_to_video_mode(&self.board.hw.vga, &self.board.hw.svga);
		let tr = {
			let hw = &mut self.board.hw;
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut targets = MouseTargets {
				ram: flat,
				irq: &mut hw.irq,
				now_ns: hw.now_ns,
				chip: &mut hw.chip,
				svga: &mut hw.svga,
				serial_mouse: &mut hw.serial_mouse,
				inport_mouse: &mut hw.inport_mouse,
				usb_tablet: &mut hw.usb_tablet,
				vmm_dev: &mut hw.vmm_dev,
				bios: &mut self.board.bios,
				win32k: &mut self.board.win32k,
				screen_w,
				screen_h,
			};
			self.mouse_engine.router.move_abs_with_vmmouse(&mut targets, Some(&mut hw.vmmouse), x, y, buttons)
		};
		if matches!(tr, MouseTransport::Int33 | MouseTransport::None) {
			self.finish_int33_mouse_update();
		}
		self.board.hw.service();
		self.cpu.sys.halted = false;
		tr
	}

	/// Unified relative mouse movement (dx right, dy down) with PS/2 button mask (bits 0..2).
	pub fn mouse_move_rel(&mut self, dx: f64, dy: f64, buttons: u8) -> MouseTransport {
		let (screen_w, screen_h) = self.screen_dimensions();
		self.board.bios.sync_mouse_bounds_to_video_mode(&self.board.hw.vga, &self.board.hw.svga);
		let tr = {
			let hw = &mut self.board.hw;
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut targets = MouseTargets {
				ram: flat,
				irq: &mut hw.irq,
				now_ns: hw.now_ns,
				chip: &mut hw.chip,
				svga: &mut hw.svga,
				serial_mouse: &mut hw.serial_mouse,
				inport_mouse: &mut hw.inport_mouse,
				usb_tablet: &mut hw.usb_tablet,
				vmm_dev: &mut hw.vmm_dev,
				bios: &mut self.board.bios,
				win32k: &mut self.board.win32k,
				screen_w,
				screen_h,
			};
			self.mouse_engine.router.move_rel_with_vmmouse(&mut targets, Some(&mut hw.vmmouse), dx, dy, buttons)
		};
		if matches!(tr, MouseTransport::Int33 | MouseTransport::None) {
			self.finish_int33_mouse_update();
		}
		self.board.hw.service();
		self.cpu.sys.halted = false;
		tr
	}

	/// Unified button state change without movement.
	pub fn mouse_button(&mut self, buttons: u8) -> MouseTransport {
		let (screen_w, screen_h) = self.screen_dimensions();
		self.board.bios.sync_mouse_bounds_to_video_mode(&self.board.hw.vga, &self.board.hw.svga);
		let tr = {
			let hw = &mut self.board.hw;
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut targets = MouseTargets {
				ram: flat,
				irq: &mut hw.irq,
				now_ns: hw.now_ns,
				chip: &mut hw.chip,
				svga: &mut hw.svga,
				serial_mouse: &mut hw.serial_mouse,
				inport_mouse: &mut hw.inport_mouse,
				usb_tablet: &mut hw.usb_tablet,
				vmm_dev: &mut hw.vmm_dev,
				bios: &mut self.board.bios,
				win32k: &mut self.board.win32k,
				screen_w,
				screen_h,
			};
			self.mouse_engine.router.set_buttons_with_vmmouse(&mut targets, Some(&mut hw.vmmouse), buttons)
		};
		if matches!(tr, MouseTransport::Int33 | MouseTransport::None) {
			self.finish_int33_mouse_update();
		}
		self.board.hw.service();
		self.cpu.sys.halted = false;
		tr
	}

	fn finish_int33_mouse_update(&mut self) {
		let svga_en = self.board.hw.svga.is_enabled();
		self.board.bios.draw_mouse_cursor(&mut self.board.hw.ram, &mut self.board.hw.vga, svga_en);
		let event_mask = self.board.bios.pending_mouse_event_mask;
		if event_mask == 0 || self.cpu.sys.protected() {
			self.board.bios.pending_mouse_event_mask = 0;
			return;
		}
		self.board.bios.pending_mouse_event_mask = 0;
		let user_seg = self.board.bios.mouse.user_seg;
		let user_off = self.board.bios.mouse.user_off;
		if user_seg == 0 && user_off == 0 {
			return;
		}
		// Install a one-byte HRT sentinel return target in BIOS ROM (F000:EFA0 -> RETF).
		const SENTINEL_SEG: u16 = 0xF000;
		const SENTINEL_OFF: u16 = 0xEFA0;
		let sentinel_pa = ((SENTINEL_SEG as usize) << 4) + SENTINEL_OFF as usize;
		if sentinel_pa + 4 <= self.board.hw.ram.len() {
			self.board.hw.ram[sentinel_pa] = 0xFE;
			self.board.hw.ram[sentinel_pa + 1] = 0x38;
			self.board.hw.ram[sentinel_pa + 2] = crate::bios::CB_RETF_SENTINEL;
			self.board.hw.ram[sentinel_pa + 3] = 0xCB; // retf
		}
		let saved_gpr = self.cpu.gpr;
		let saved_seg = self.cpu.seg;
		let saved_rip = self.cpu.rip;
		let saved_rflags = self.cpu.rflags;
		let saved_halted = self.cpu.sys.halted;

		// Push far return address (SENTINEL_SEG:SENTINEL_OFF) onto the guest real-mode stack.
		let sp = (self.cpu.gpr[4] as u16).wrapping_sub(4);
		self.cpu.gpr[4] = (self.cpu.gpr[4] & !0xFFFF) | sp as u64;
		let ss_base = self.cpu.seg[SS].base as usize;
		let stk = ss_base.wrapping_add(sp as usize);
		if stk + 4 <= self.board.hw.ram.len() {
			self.board.hw.ram[stk..stk + 2].copy_from_slice(&SENTINEL_OFF.to_le_bytes());
			self.board.hw.ram[stk + 2..stk + 4].copy_from_slice(&SENTINEL_SEG.to_le_bytes());
		}

		// Microsoft Mouse ABI: AX=eventMask, BX=buttons, CX=x, DX=y, SI=mickeyX, DI=mickeyY.
		self.cpu.gpr[0] = (self.cpu.gpr[0] & !0xFFFF) | event_mask as u64;
		self.cpu.gpr[3] = (self.cpu.gpr[3] & !0xFFFF) | self.board.bios.mouse.buttons as u64;
		self.cpu.gpr[1] = (self.cpu.gpr[1] & !0xFFFF) | (self.board.bios.mouse.x as u16) as u64;
		self.cpu.gpr[2] = (self.cpu.gpr[2] & !0xFFFF) | (self.board.bios.mouse.y as u16) as u64;
		self.cpu.gpr[6] = (self.cpu.gpr[6] & !0xFFFF) | (self.board.bios.mouse.mickey_x as i16 as u16) as u64;
		self.cpu.gpr[7] = (self.cpu.gpr[7] & !0xFFFF) | (self.board.bios.mouse.mickey_y as i16 as u16) as u64;
		self.cpu.seg[CS].selector = user_seg;
		self.cpu.seg[CS].base = (user_seg as u64) << 4;
		self.cpu.rip = user_off as u64;
		self.cpu.sys.halted = false;

		for _ in 0..10_000 {
			if self.cpu.seg[CS].selector == SENTINEL_SEG && (self.cpu.rip as u16) == SENTINEL_OFF {
				break;
			}
			let _ = self.cpu.step(&mut self.board);
			if self.cpu.sys.halted {
				break;
			}
		}

		self.cpu.gpr = saved_gpr;
		self.cpu.seg = saved_seg;
		self.cpu.rip = saved_rip;
		self.cpu.rflags = saved_rflags;
		self.cpu.sys.halted = saved_halted;
	}

	/// Unified mouse wheel notches (positive down toward user).
	pub fn mouse_wheel(&mut self, notches: i32) -> bool {
		let (screen_w, screen_h) = self.screen_dimensions();
		let ok = {
			let hw = &mut self.board.hw;
			let (flat, high) = hw.ram.split_flat_and_high_mut();
			let _guard = HighRamGuard::enter(high);
			let mut targets = MouseTargets {
				ram: flat,
				irq: &mut hw.irq,
				now_ns: hw.now_ns,
				chip: &mut hw.chip,
				svga: &mut hw.svga,
				serial_mouse: &mut hw.serial_mouse,
				inport_mouse: &mut hw.inport_mouse,
				usb_tablet: &mut hw.usb_tablet,
				vmm_dev: &mut hw.vmm_dev,
				bios: &mut self.board.bios,
				win32k: &mut self.board.win32k,
				screen_w,
				screen_h,
			};
			self.mouse_engine.router.wheel_with_vmmouse(&mut targets, Some(&mut hw.vmmouse), notches)
		};
		if ok {
			self.board.hw.service();
			self.cpu.sys.halted = false;
			return true;
		}
		// Fallback for guests without IntelliMouse 4-byte wheel, USB tablet, or Win32k HRT input
		// (e.g. Windows 1.x/2.x/3.x Progman, Win95, DOS): synthesize Up/Down arrow key strokes.
		if notches != 0 {
			let steps = notches.unsigned_abs().clamp(1, 3);
			let make = if notches < 0 { 0x48u8 } else { 0x50u8 };
			let brk = make | 0x80;
			for _ in 0..steps {
				self.key(0xE0);
				self.key(make);
				self.key(0xE0);
				self.key(brk);
			}
			self.board.hw.service();
			self.cpu.sys.halted = false;
			return true;
		}
		false
	}

	/// Returns the active live guest cursor bitmap in straight-alpha RGBA with hotspot and monotonic `seq`.
	pub fn active_cursor_bitmap(&self) -> Option<crate::mouse::GuestCursorBitmap> {
		self.mouse_engine.active_cursor_bitmap(Some(&self.board.hw.svga.hw_cursor))
	}

	/// Polls guest cursor suppression (modern CURSOR+ACON blanking, NT4/2k/XP bitmap blanking, and legacy queue hiding).
	/// Skipped during real-mode, pre-paging early boot, and text-mode frames where no
	/// Windows win32k guest cursor exists.
	pub fn poll_cursor_suppression(&mut self, root: Option<&Root>) -> Option<ModernCursorShape> {
		let cr3 = self.cpu.sys.cr3 as u32;
		let pae = (self.cpu.sys.cr4 & 0x20) != 0;
		self.poll_cursor_suppression_with_cpu(root, cr3, pae)
	}

	/// Polls guest cursor suppression with explicit CPU paging context (`cpu_cr3`, `cpu_pae`).
	pub fn poll_cursor_suppression_with_cpu(
		&mut self,
		root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<ModernCursorShape> {
		let hw = &mut self.board.hw;
		if !self.cpu.sys.protected() || !self.cpu.sys.paging() {
			// Real-mode Win16 (e.g. win30 `win /r`) still needs DISPLAY.DRV cursor suppression
			// polled until locked, instead of dropping out unconditionally after tick 0.
			if !hw.svga.is_enabled()
				&& !hw.vga.is_text_mode()
				&& self.mouse_engine.host_dom_cursor_active()
				&& !self.mouse_engine.win16_cursor.is_blanked()
			{
				let sw = (hw.vga.width as u32).max(1);
				let sh = (hw.vga.height as u32).max(1);
				let mut gsync = crate::guest_mouse_sync::GuestKernelMouseSync::default();
				if gsync.detect(&hw.ram, sw, sh) {
					if let Some(target) = gsync.target() {
						if target.kind == crate::guest_mouse_sync::GuestKernelMouseKind::Win16User {
							let _ = self.mouse_engine.poll_win16_real_mode_cursor(&mut hw.ram, target.addr);
							for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
								hw.note_code_write(pa, len);
							}
						}
					}
				}
			}
			return None;
		}
		if !hw.svga.is_enabled() && hw.vga.is_text_mode() {
			return None;
		}
		let out = self.mouse_engine.poll_cursor_suppression_ram(&mut hw.ram, root, cpu_cr3, cpu_pae);
		for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
			hw.note_code_write(pa, len);
		}
		out
	}

	/// Sends a single 1-pixel nudge across the active transport (including PS/2) once a guest
	/// cursor shape has been blanked/suppressed so the guest erases any stale cursor baked into
	/// the restored framebuffer on tick 0 (works identically in native vibebox and browser WASM).
	pub fn nudge_erase_baked_cursor(&mut self) {
		if !self.mouse_engine.host_dom_cursor_active() {
			return;
		}
		let (w, h) = {
			let hw = &self.board.hw;
			if hw.svga.is_enabled() {
				(hw.svga.xres, hw.svga.yres)
			} else if !hw.vga.is_text_mode() && hw.vga.width > 0 && hw.vga.height > 0 {
				(hw.vga.width as u32, hw.vga.height as u32)
			} else {
				return;
			}
		};
		if w == 0 || h == 0 {
			return;
		}
		let cx = (w / 2) as f64;
		let cy = (h / 2) as f64;
		let nx = if cx >= 1.0 { cx - 1.0 } else { (cx + 1.0).min((w - 1) as f64) };
		match self.mouse_transport() {
			MouseTransport::Win32kHle
			| MouseTransport::VBoxVmmDev
			| MouseTransport::VmMouse
			| MouseTransport::UsbTablet => {
				self.mouse_move_abs(nx, cy, 0);
			}
			MouseTransport::Ps2Aux => {
				if self.mouse_engine.router.wince_mode() {
					// +/-1 px pair stays below WinCE's 2x-accel threshold (6 px), has zero net shift,
					// and guarantees GPE::CursorOff() runs even if MovePointer skips zero-delta packets.
					if self.board.hw.chip.aux_reporting() {
						self.board.hw.chip.push_mouse(1, 0, 0);
						self.board.hw.chip.push_mouse(-1, 0, 0);
						self.cpu.sys.halted = false;
					}
				} else {
					self.mouse_move_rel(1.0, 0.0, 0);
				}
			}
			MouseTransport::SerialMouse
			| MouseTransport::InPortMouse => {
				self.mouse_move_rel(1.0, 0.0, 0);
			}
			MouseTransport::None | MouseTransport::Int33 => {}
		}
	}

	/// Synchronously completes guest cursor suppression right after snapshot restore (tick 0)
	/// so no guest cursor pixels are drawn before the first frame.
	pub fn suppress_cursors_immediately(&mut self, root: Option<&Root>) -> Option<ModernCursorShape> {
		let cr3 = self.cpu.sys.cr3 as u32;
		let pae = (self.cpu.sys.cr4 & 0x20) != 0;
		self.suppress_cursors_immediately_with_cpu(root, cr3, pae)
	}

	/// Synchronously completes guest cursor suppression with explicit CPU paging context (`cpu_cr3`, `cpu_pae`).
	pub fn suppress_cursors_immediately_with_cpu(
		&mut self,
		root: Option<&Root>,
		cpu_cr3: u32,
		cpu_pae: bool,
	) -> Option<ModernCursorShape> {
		let hw = &mut self.board.hw;
		if !self.cpu.sys.protected() || !self.cpu.sys.paging() {
			if !hw.vga.is_text_mode() && self.mouse_engine.host_dom_cursor_active() {
				let sw = if hw.vga.is_s3_mmio_enabled() {
					hw.s3.width.max(1)
				} else if hw.svga.is_enabled() {
					hw.svga.xres.max(1)
				} else {
					(hw.vga.width as u32).max(1)
				};
				let sh = if hw.vga.is_s3_mmio_enabled() {
					hw.s3.height.max(1)
				} else if hw.svga.is_enabled() {
					hw.svga.yres.max(1)
				} else {
					(hw.vga.height as u32).max(1)
				};
				let mut gsync = crate::guest_mouse_sync::GuestKernelMouseSync::default();
				let target = if gsync.detect(&hw.ram, sw, sh) {
					gsync.target()
				} else {
					None
				};
				if let Some(target) = target {
					if target.kind == crate::guest_mouse_sync::GuestKernelMouseKind::Win16User {
						let _ = self.mouse_engine.poll_win16_real_mode_cursor(&mut hw.ram, target.addr);
						for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
							hw.note_code_write(pa, len);
						}
						if self.mouse_engine.win16_cursor.is_blanked() {
							self.nudge_erase_baked_cursor();
						}
					}
				}
			}
			return None;
		}
		if !hw.svga.is_enabled() && hw.vga.is_text_mode() {
			return None;
		}
		let out = self.mouse_engine.suppress_cursors_immediately_ram(&mut hw.ram, root, cpu_cr3, cpu_pae);
		for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
			hw.note_code_write(pa, len);
		}
		if self.mouse_engine.host_dom_cursor_active()
			&& (self.mouse_engine.win16_cursor.is_blanked()
				|| self.mouse_engine.nt_logical_cursor.is_suppressed()
				|| self.mouse_engine.winnt35_cursor.is_suppressed()
				|| self.mouse_engine.wince_gpe_cursor.is_suppressed()
				|| self.mouse_engine.reactos_cursor.is_suppressed()
				|| self.mouse_engine.kolibri_cursor.is_suppressed()
				|| self.mouse_engine.winnt31_cursor.is_suppressed()
				|| self.mouse_engine.modern_cursor.is_suppressed())
		{
			self.nudge_erase_baked_cursor();
		}
		out
	}

	/// Polls real-mode Win16 cursor blanking/restoration when `GuestKernelMouseSync` has located `ptCursor`.
	pub fn poll_win16_real_mode_cursor(&mut self, pt_cursor_pa: usize) {
		let hw = &mut self.board.hw;
		if !hw.svga.is_enabled() && hw.vga.is_text_mode() {
			return;
		}
		let _ = self.mouse_engine.poll_win16_real_mode_cursor(&mut hw.ram, pt_cursor_pa);
		for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
			hw.note_code_write(pa, len);
		}
	}

	/// Neutralizes `DISPLAY.DRV` cursor drawing on Win16/Win9x without modifying `USER.EXE` RAM.
	pub fn sync_win16_display_cursor(&mut self, pt_cursor_pa: usize) -> bool {
		let hw = &mut self.board.hw;
		if !hw.svga.is_enabled() && hw.vga.is_text_mode() {
			return false;
		}
		let ldtr_base = self.cpu.sys.ldtr.base as u32;
		let cr0 = self.cpu.sys.cr0 as u32;
		let cr3 = self.cpu.sys.cr3 as u32;
		let cr4 = self.cpu.sys.cr4 as u32;
		// Pass full `Ram` (via `sync_win16_display_cursor_ram`) so Win98 page tables (`0x0c67_6000`)
		// and LDT (`0x0d03_6000`) above the 128 MiB wasm32 flat slice are readable.
		let out = self.mouse_engine.sync_win16_display_cursor_ram(&mut hw.ram, pt_cursor_pa, ldtr_base, cr0, cr3, cr4);
		for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
			hw.note_code_write(pa, len);
		}
		out
	}

	/// Polls Win16/Win9x cursor blanking/restoration (both real-mode 1.0/2.0/3.0 and protected-mode 3.1/95/98/ME).
	pub fn poll_win16_cursor(&mut self, pt_cursor_pa: usize) {
		let hw = &mut self.board.hw;
		if !hw.svga.is_enabled() && hw.vga.is_text_mode() {
			return;
		}
		if !self.cpu.sys.protected() {
			let _ = self.mouse_engine.poll_win16_real_mode_cursor(&mut hw.ram, pt_cursor_pa);
		} else {
			let ldtr_base = self.cpu.sys.ldtr.base as u32;
			let cr0 = self.cpu.sys.cr0 as u32;
			let cr3 = self.cpu.sys.cr3 as u32;
			let cr4 = self.cpu.sys.cr4 as u32;
			let _ = self.mouse_engine.poll_win16_protected_cursor_ram(&mut hw.ram, pt_cursor_pa, ldtr_base, cr0, cr3, cr4);
		}
		for (pa, len) in self.mouse_engine.take_dirty_code_writes() {
			hw.note_code_write(pa, len);
		}
	}

	/// Relative mouse motion (dx right, dy down in host terms) and buttons (bit 0 left,
	/// bit 1 right, bit 2 middle), routed through the unified single-device mouse engine.
	pub fn mouse(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.mouse_move_rel(dx as f64, dy as f64, buttons);
	}

	/// The 80x25 (or current size) text screen as lines, for tests and logs.
	pub fn text_screen(&self) -> String {
		let hw = &self.board.hw;
		let (cols, rows) = (hw.vga.text_cols as usize, hw.vga.text_rows as usize);
		let start_chars = ((hw.vga.crtc_regs[0x0C] as usize) << 8) | (hw.vga.crtc_regs[0x0D] as usize);
		let mut s = String::new();
		for r in 0..rows {
			let mut line = String::new();
			for c in 0..cols {
				let off = ((start_chars + r * cols + c) * 2) & 0x7FFF;
				let ch = hw.ram[0xB8000 + off];
				line.push(if (0x20..0x7F).contains(&ch) { ch as char } else { ' ' });
			}
			s.push_str(line.trim_end());
			s.push('\n');
		}
		s
	}

	pub fn elapsed(&self) -> Duration {
		self.start.elapsed()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn vds1_machine_save_and_restore_roundtrip() {
		let ram_size = 0x20_0000usize; // 2 MiB
		let mut ram = vec![0u8; ram_size];
		ram[0x7C00] = 0xEB;
		ram[0x7C01] = 0xFE;
		ram[0x10_1234] = 0x42;
		let vram = vec![0u8; 16 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let seed_meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0x1111_2222u32, 0x3333_4444u32, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [],
				"halted": false,
				"irqInhibit": false,
				"apicId": 0,
				"cpuCount": 1,
				"cycles": 123456,
				"cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {},
			"svga": { "lfbBase": 0xE000_0000u32, "mmioBase": 0xFEBF_1000u32, "currentVbeMode": 0x118 },
			"pci": { "configAddress": 0, "devices": [] },
			"bios": {},
			"hpet": { "genConf": 1 },
			"acpiPm": { "pm1En": 0x0100 },
		});
		let seed_vds = snapshot::serialize(&seed_meta, &ram, &vram, &planes).unwrap();
		let mut m1 = Machine::restore(&seed_vds, MachineConfig::default()).unwrap();
		m1.board.hw.svga.hw_cursor.visible = true;
		m1.board.hw.svga.hw_cursor.x = 320;
		m1.board.hw.svga.hw_cursor.y = 240;

		let saved = m1.save().unwrap();
		let m2 = Machine::restore(&saved, MachineConfig::default()).unwrap();
		assert_eq!(m2.cpu.gpr[0] as u32, 0x1111_2222);
		assert_eq!(m2.cpu.gpr[1] as u32, 0x3333_4444);
		assert_eq!(m2.cpu.rip, 0x7C00);
		assert_eq!(m2.board.hw.ram[0x7C00], 0xEB);
		assert_eq!(m2.board.hw.ram[0x10_1234], 0x42);
		assert_eq!(m2.board.hw.svga.mmio_base, 0xFEBF_1000);
		assert_eq!(m2.board.hw.svga.current_vbe_mode, 0x118);
		assert!(m2.board.hw.svga.hw_cursor.visible);
		assert_eq!(m2.board.hw.svga.hw_cursor.x, 320);
		assert_eq!(m2.board.hw.svga.hw_cursor.y, 240);
		assert_eq!(m2.board.hw.hpet.export()["genConf"], 1);
		assert_eq!(m2.board.hw.acpi_pm.export()["pm1En"], 0x0100);
	}

	#[test]
	fn nt_restore_strips_vmmdev_pci_and_disables_legacy_mice() {
		use base64::Engine;
		let ram_size = 0x20_0000usize;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 16 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let mut vmm_cfg = [0u8; 256];
		vmm_cfg[0..2].copy_from_slice(&0x80EEu16.to_le_bytes());
		vmm_cfg[2..4].copy_from_slice(&0xCAFEu16.to_le_bytes());
		vmm_cfg[0x0A] = 0x80;
		vmm_cfg[0x0B] = 0x08;
		let mut vga_cfg = [0u8; 256];
		vga_cfg[0..2].copy_from_slice(&0x1234u16.to_le_bytes());
		vga_cfg[2..4].copy_from_slice(&0x1111u16.to_le_bytes());
		let seed_meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": 0x8000_0011u32, "cr2": 0, "cr3": 0x1000, "cr4": 0x20 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [],
				"halted": false,
				"irqInhibit": false,
				"apicId": 0,
				"cpuCount": 1,
				"cycles": 100,
				"cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {},
			"svga": { "lfbBase": 0xE000_0000u32, "mmioBase": 0xFEBF_1000u32, "currentVbeMode": 0x118 },
			"pci": {
				"configAddress": 0,
				"devices": [
					{ "bus": 0, "slot": 2, "func": 0, "config": base64::engine::general_purpose::STANDARD.encode(vga_cfg), "probingBars": [] },
					{ "bus": 0, "slot": 5, "func": 0, "config": base64::engine::general_purpose::STANDARD.encode(vmm_cfg), "probingBars": [] },
				]
			},
			"bios": {},
		});
		let seed_vds = snapshot::serialize(&seed_meta, &ram, &vram, &planes).unwrap();
		let mut m = Machine::restore(&seed_vds, MachineConfig::default()).unwrap();

		// VBoxVmmDev (80EE:CAFE) is stripped from PCI config space when Guest Additions are inactive
		assert!(m.board.hw.pci.device(2, 0).is_some(), "VGA must remain on PCI bus");
		assert!(m.board.hw.pci.device(5, 0).is_none(), "VBoxVmmDev 80EE:CAFE must be stripped");

		// Legacy COM1 Serial Mouse and InPort Mouse are disabled for NT/modern guests
		assert!(!m.board.hw.serial_mouse.is_mouse_attached());
		assert!(!m.board.hw.inport_mouse.is_mouse_attached());
		// COM1 MSR = 0, DTR/RTS rise does not enqueue 'M', loopback still works
		assert_eq!(m.board.hw.io_read(0x3FE, 1), 0x00);
		m.board.hw.io_write(0x3FC, 1, 0x0B);
		assert_eq!(m.board.hw.io_read(0x3FD, 1) & 1, 0);
		m.board.hw.io_write(0x3FC, 1, 0x10);
		m.board.hw.io_write(0x3F8, 1, 0xA5);
		assert_eq!(m.board.hw.io_read(0x3F8, 1), 0xA5);
		// InPort ID port returns 0xFF instead of 0xDE/0x12
		assert_eq!(m.board.hw.io_read(0x23E, 1), 0xFF);
		assert_eq!(m.board.hw.io_read(0x23E, 1), 0xFF);
	}

	#[test]
	fn boot_unlockers_pit2_calibration_hpet_deadline_acpi_pm_and_bios_waits() {
		let ram_size = 0x20_0000usize;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 16 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let seed_meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [],
				"halted": false,
				"irqInhibit": false,
				"apicId": 0,
				"cpuCount": 1,
				"cycles": 1000,
				"cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {},
			"svga": { "lfbBase": 0xE000_0000u32, "mmioBase": 0xFEBF_1000u32 },
			"pci": { "configAddress": 0, "devices": [] },
			"bios": {},
		});
		let seed_vds = snapshot::serialize(&seed_meta, &ram, &vram, &planes).unwrap();
		let mut disk_img = vec![0u8; 512 * 16];
		for (i, b) in disk_img.iter_mut().enumerate() {
			*b = (i.wrapping_mul(37) ^ 0xA5) as u8;
		}
		let cfg = MachineConfig {
			disks: vec![(0x80, Disk::new(Box::new(crate::disk::MemSource(disk_img.clone())), 0x80, false))],
			..Default::default()
		};
		let mut m = Machine::restore(&seed_vds, cfg).unwrap();

		// 1. PIT Channel 2 calibration on port 0x61 completes in <= 32 polls and sets bit 5.
		m.board.hw.io_write(0x61, 1, 0x01); // Gate high, speaker off
		m.board.hw.io_write(0x43, 1, 0xB0); // Ch2, lo/hi, mode 0
		m.board.hw.io_write(0x42, 1, 0x9C); // 11932 (~10 ms)
		m.board.hw.io_write(0x42, 1, 0x2E);
		let t0_ns = m.board.hw.now_ns;
		let mut polls = 0;
		while polls < 64 {
			polls += 1;
			if m.board.hw.io_read(0x61, 1) & 0x20 != 0 {
				break;
			}
		}
		assert!(polls <= 32, "PIT Ch2 calibration should finish in <= 32 polls, took {polls}");
		assert!(m.board.hw.now_ns - t0_ns >= 9_900_000, "PIT Ch2 calibration must advance virtual time ~10 ms");

		// 2. ACPI PM_TMR runs at 1x (3.579545 MHz) under advance_devices without double-counting.
		m.board.hw.acpi_pm.read_tick_ns = None;
		let pm0 = m.board.hw.io_read(crate::acpi::ACPI_PM_TMR_BLK, 4);
		m.board.hw.advance_devices(1_000_000_000, 0.0);
		let pm1 = m.board.hw.io_read(crate::acpi::ACPI_PM_TMR_BLK, 4);
		let delta = pm1.wrapping_sub(pm0);
		assert!((delta as i64 - 3_579_545).abs() <= 2, "expected ~3579545 PM_TMR ticks/s, got {delta}");

		// 3. HPET exact HLT deadline (no 1 ms clamp when no comparator is interrupt-enabled).
		m.board.hw.hpet.write32(0x010, 1); // GEN_ENABLE, no TN_INT_ENB
		let wait_no_int = m.halt_wait_ns();
		assert!(wait_no_int > 5_000_000.0, "free-running HPET must not clamp HLT wait to 1 ms: {wait_no_int}");
		m.board.hw.hpet.write32(0x100, 1 << 2); // Timer 0 TN_INT_ENB
		let mc = m.board.hw.hpet.main_counter;
		m.board.hw.hpet.write64(0x108, mc + 2000); // 200 us ahead
		let wait_exact = m.halt_wait_ns();
		assert!((wait_exact - 200_000.0).abs() <= 200.0, "expected ~200 us HPET deadline, got {wait_exact}");

		// 4. INT 13h direct RAM multi-sector read (AH=02h) + missing-drive AH=15h instant probe.
		m.cpu.gpr[0] = 0x0204; // AH=02h, AL=4 sectors
		m.cpu.gpr[1] = 0x0001; // CH=0, CL=1
		m.cpu.gpr[2] = 0x0080; // DH=0, DL=0x80
		m.cpu.gpr[3] = 0x2000; // BX=0x2000
		m.cpu.seg[ES].selector = 0;
		m.cpu.seg[ES].base = 0;
		m.board.bios.callback(&mut m.cpu, &mut m.board.hw, crate::bios::CB_INT13);
		assert_eq!((m.cpu.gpr[0] >> 8) as u8, 0);
		assert_eq!(&m.board.hw.ram[0x2000..0x2000 + 2048], &disk_img[0..2048]);

		m.cpu.gpr[0] = 0x1500; // AH=15h Get Disk Type on missing drive 0x81
		m.cpu.gpr[2] = 0x0081;
		m.board.bios.callback(&mut m.cpu, &mut m.board.hw, crate::bios::CB_INT13);
		assert_eq!((m.cpu.gpr[0] >> 8) as u8, 0);
		assert_eq!(m.cpu.rflags & 1, 0);

		// 5. INT 15h AH=86h advances virtual time + TSC without wall-clock stall; AH=83h sets flag bit 7.
		let tsc0 = m.cpu.sys.tsc;
		let ns0 = m.board.hw.now_ns;
		m.cpu.gpr[0] = 0x8600;
		m.cpu.gpr[1] = 0x0001; // CX:DX = 0x0001_86A0 = 100,000 us = 100 ms
		m.cpu.gpr[2] = 0x86A0;
		m.board.bios.callback(&mut m.cpu, &mut m.board.hw, crate::bios::CB_INT15);
		assert_eq!(m.cpu.rflags & 1, 0);
		assert_eq!(m.board.hw.now_ns - ns0, 100_000_000);
		assert_eq!(m.cpu.sys.tsc - tsc0, 300_000_000);

		m.board.hw.ram[0x3000] = 0x00;
		m.cpu.gpr[0] = 0x8300;
		m.cpu.gpr[1] = 0x0000;
		m.cpu.gpr[2] = 0x2710; // 10 ms
		m.cpu.gpr[3] = 0x3000;
		m.board.bios.callback(&mut m.cpu, &mut m.board.hw, crate::bios::CB_INT15);
		assert_eq!(m.cpu.rflags & 1, 0);
		assert_eq!(m.board.hw.ram[0x3000] & 0x80, 0x80);
	}

	#[test]
	fn adaptive_slice_cursor_skip_and_direct_dma_fast_paths() {
		let ram_size = 0x20_0000usize;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 16 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let seed_meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [],
				"halted": false,
				"irqInhibit": false,
				"apicId": 0,
				"cpuCount": 1,
				"cycles": 1000,
				"cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {},
			"svga": { "lfbBase": 0xE000_0000u32, "mmioBase": 0xFEBF_1000u32 },
			"pci": { "configAddress": 0, "devices": [] },
			"bios": {},
		});
		let seed_vds = snapshot::serialize(&seed_meta, &ram, &vram, &planes).unwrap();
		let mut disk_img = vec![0u8; 512 * 32];
		for (i, b) in disk_img.iter_mut().enumerate() {
			*b = (i.wrapping_mul(29) ^ 0x5A) as u8;
		}
		let cfg = MachineConfig {
			disks: vec![(0x80, Disk::new(Box::new(crate::disk::MemSource(disk_img.clone())), 0x80, false))],
			..Default::default()
		};
		let mut m = Machine::restore(&seed_vds, cfg).unwrap();

		// 1. Adaptive slice bursts to 524,288 with no short timers and no pending IRQs.
		assert_eq!(m.adaptive_slice(), 524_288);

		// Short HPET deadline (< 40.96 us) drops slice back to 4,096.
		m.board.hw.hpet.write32(0x010, 1);
		m.board.hw.hpet.write32(0x100, 1 << 2);
		let mc = m.board.hw.hpet.main_counter;
		m.board.hw.hpet.write64(0x108, mc + 200); // 20 us
		assert_eq!(m.adaptive_slice(), 4096);
		m.board.hw.hpet.write32(0x010, 0);
		assert_eq!(m.adaptive_slice(), 524_288);

		// Masked PIC IRQ does not stall burst slicing; unmasked PIC IRQ drops slice to 4,096.
		m.board.hw.chip.pic[0].imr = 0xFF;
		m.board.hw.chip.pic[0].irr |= 1;
		assert_eq!(m.adaptive_slice(), 524_288);
		m.board.hw.chip.pic[0].imr = 0x00;
		assert_eq!(m.adaptive_slice(), 4096);
		m.board.hw.chip.pic[0].irr = 0;

		// 2. Real-mode / text-mode skips poll_cursor_suppression cleanly.
		assert!(m.poll_cursor_suppression(None).is_none());

		// 3. IDE Bus Master READ DMA direct-to-RAM fast path (16 sectors = 8 KiB).
		let prdt_addr = 0x10000usize;
		let dst_addr = 0x20000u32;
		m.board.hw.ram[prdt_addr..prdt_addr + 4].copy_from_slice(&dst_addr.to_le_bytes());
		m.board.hw.ram[prdt_addr + 4..prdt_addr + 8].copy_from_slice(&(0x8000_0000u32 | 8192).to_le_bytes());
		let bm = m.board.hw.ide.bm_io_base;
		m.board.hw.io_write(bm + 4, 4, prdt_addr as u32);
		m.board.hw.io_write(0x1F6, 1, 0xE0); // Master, LBA
		m.board.hw.io_write(0x1F2, 1, 16);   // 16 sectors
		m.board.hw.io_write(0x1F3, 1, 4);    // LBA 4
		m.board.hw.io_write(0x1F4, 1, 0);
		m.board.hw.io_write(0x1F5, 1, 0);
		m.board.hw.io_write(0x1F7, 1, 0xC8); // READ DMA
		m.board.hw.io_write(bm, 1, 0x09);    // Start DMA (to memory)
		assert_eq!(&m.board.hw.ram[dst_addr as usize..dst_addr as usize + 8192], &disk_img[4 * 512..20 * 512]);

		// 4. Hyper-V CPUID leaves and fast-path synthetic MSRs wired through Board.
		let hv0 = m.board.cpuid(0x4000_0000, 0).expect("HV leaf 0x40000000");
		assert_eq!(hv0[1], crate::hyperv::HV_VENDOR_EBX);
		assert_eq!(hv0[2], crate::hyperv::HV_VENDOR_ECX);
		assert_eq!(hv0[3], crate::hyperv::HV_VENDOR_EDX);

		m.board.hw.now_ns = 123_400;
		let t0 = m.board.msr_read(HV_X64_MSR_TIME_REF_COUNT).unwrap();
		assert_eq!(t0, 1234);
		let t1 = m.board.msr_read(HV_X64_MSR_TIME_REF_COUNT).unwrap();
		assert_eq!(t1, 1235);

		// Reference TSC page population via HV_X64_MSR_REFERENCE_TSC (0x40000021).
		let ref_gpa = 0x30000u64;
		assert!(m.board.msr_write(HV_X64_MSR_REFERENCE_TSC, ref_gpa | 1));
		assert_eq!(m.board.msr_read(HV_X64_MSR_REFERENCE_TSC), Some(ref_gpa | 1));
		assert_eq!(m.board.hw.r32(ref_gpa as usize), 1);

		// Fast MSR APIC TPR / EOI / APIC assist page.
		assert!(m.board.msr_write(crate::hyperv::HV_X64_MSR_TPR, 0x40));
		assert_eq!(m.board.msr_read(crate::hyperv::HV_X64_MSR_TPR), Some(0x40));
		assert!(m.board.msr_write(crate::hyperv::HV_X64_MSR_EOI, 0));
		assert_eq!(m.board.hw.hyperv.eoi_count, 1);

		let assist_gpa = 0x31000u64;
		assert!(m.board.msr_write(HV_X64_MSR_APIC_ASSIST_PAGE, assist_gpa | 1));
		assert_eq!(m.board.msr_read(HV_X64_MSR_APIC_ASSIST_PAGE), Some(assist_gpa | 1));
		assert!(m.board.hw.lapic.assist.as_ref().unwrap().enabled);

		// 5. ISA POST delay port (0x80) is a zero-cost no-op without recording unknown ports.
		m.board.hw.unknown_ports.clear();
		m.board.io_write(0x80, 1, 0xAA);
		assert_eq!(m.board.io_read(0x80, 1), 0xFF);
		assert!(!m.board.hw.unknown_ports.contains(&0x80));
	}

	#[test]
	fn smp_init_sipi_ipi_and_snapshot_roundtrip() {
		let ram = vec![0u8; 2 * 1024 * 1024];
		let vram = vec![0u8; 64 * 1024];
		let planes = [vec![0u8; 64 * 1024], vec![0u8; 64 * 1024], vec![0u8; 64 * 1024], vec![0u8; 64 * 1024]];
		let meta = serde_json::json!({
			"version": 1,
			"machine": { "cpuCount": 2, "guestTimeNs": 0 },
			"cpu": {
				"apicId": 0,
				"cpuCount": 2,
				"cs": 0,
				"ip": 0x7000,
				"sp": 0x6000,
				"eflags": 0x0002,
				"halted": true
			},
			"memory": { "ramSize": ram.len(), "a20Enabled": true },
			"vga": {},
			"svga": {},
			"pci": {},
			"bios": {},
			"apic": { "apicId": 0, "svr": 0x1FF }
		});
		let vds = snapshot::serialize(&meta, &ram, &vram, &planes).expect("serialize");
		let mut m = Machine::restore(&vds, MachineConfig::default()).expect("restore");
		assert_eq!(m.ap_cpus.len(), 1);
		assert_eq!(m.board.hw.ap_lapics.len(), 1);
		assert!(m.ap_cpus[0].sys.halted);
		assert_eq!(m.ap_cpus[0].sys.apic_id, 1);

		// Real-mode AP trampoline at physical 0x8000 (SIPI vector 0x08 -> CS=0x0800, IP=0):
		//   mov ax, 0x0000; mov ds, ax; mov word ptr [0x5000], 0xCAFE; hlt
		let trampoline: &[u8] = &[
			0xB8, 0x00, 0x00, // mov ax, 0
			0x8E, 0xD8,       // mov ds, ax
			0xC7, 0x06, 0x00, 0x50, 0xFE, 0xCA, // mov word [0x5000], 0xCAFE
			0xF4,             // hlt
		];
		m.board.hw.ram[0x8000..0x8000 + trampoline.len()].copy_from_slice(trampoline);

		// BSP sends INIT then SIPI (vector 0x08) to APIC ID 1.
		m.board.hw.active_cpu = 0;
		m.board.hw.mmio_dev_write(0, 0x310, 4, 1 << 24);
		m.board.hw.mmio_dev_write(0, 0x300, 4, 0x0000_4500); // INIT assert
		m.apply_ap_pending();
		assert!(m.ap_cpus[0].sys.halted);

		m.board.hw.mmio_dev_write(0, 0x310, 4, 1 << 24);
		m.board.hw.mmio_dev_write(0, 0x300, 4, 0x0000_4608); // SIPI vector 0x08
		m.run_slice(256);

		assert_eq!(m.board.hw.r16(0x5000), 0xCAFE);
		assert!(m.ap_cpus[0].sys.halted);

		// Fixed IPI from BSP to AP 1 raises vector 0x55 in AP 1's LAPIC and wakes AP 1.
		m.board.hw.ap_lapics[0].svr = 0x1FF;
		m.board.hw.mmio_dev_write(0, 0x310, 4, 1 << 24);
		m.board.hw.mmio_dev_write(0, 0x300, 4, 0x0000_4055); // Fixed vector 0x55
		m.apply_ap_pending();
		assert!(!m.ap_cpus[0].sys.halted);
		assert_eq!(m.board.hw.ap_lapics[0].irr[0x55 >> 5] & (1 << (0x55 & 31)), 1 << (0x55 & 31));

		// Snapshot save/restore preserves AP CPU and AP LAPIC state.
		m.ap_cpus[0].gpr[0] = 0x1234_5678;
		let saved = m.save().expect("save");
		let m2 = Machine::restore(&saved, MachineConfig::default()).expect("restore 2");
		assert_eq!(m2.ap_cpus.len(), 1);
		assert_eq!(m2.ap_cpus[0].gpr[0] as u32, 0x1234_5678);
		assert_eq!(m2.board.hw.ap_lapics[0].svr, 0x1FF);
	}

	#[test]
	fn cold_boot_mbr_executes_at_7c00_and_writes_vga_text_without_snapshot() {
		// Synthetic 512-byte MBR boot sector (0x55 0xAA) executed purely in Rust vibe-dev:
		//   mov ax, 0xB800; mov es, ax
		//   mov word ptr es:[0], 0x0F56 ('V')
		//   mov word ptr es:[2], 0x0F49 ('I')
		//   mov word ptr es:[4], 0x0F42 ('B')
		//   mov word ptr es:[6], 0x0F45 ('E')
		//   mov ah, 0x02; xor bh, bh; mov dx, 0x0004; int 0x10 (set cursor to row 0, col 4)
		//   mov ax, 0x0E21; int 0x10 (HRT BIOS teletype '!')
		//   cli; hlt
		let mut mbr = vec![0u8; 512];
		let code: &[u8] = &[
			0xB8, 0x00, 0xB8, // mov ax, 0xB800
			0x8E, 0xC0, // mov es, ax
			0x26, 0xC7, 0x06, 0x00, 0x00, b'V', 0x0F, // mov word es:[0], 0x0F56
			0x26, 0xC7, 0x06, 0x02, 0x00, b'I', 0x0F, // mov word es:[2], 0x0F49
			0x26, 0xC7, 0x06, 0x04, 0x00, b'B', 0x0F, // mov word es:[4], 0x0F42
			0x26, 0xC7, 0x06, 0x06, 0x00, b'E', 0x0F, // mov word es:[6], 0x0F45
			0xB4, 0x02, // mov ah, 0x02 (set cursor pos)
			0x31, 0xDB, // xor bx, bx (page 0)
			0xBA, 0x04, 0x00, // mov dx, 0x0004 (row 0, col 4)
			0xCD, 0x10, // int 0x10
			0xB8, b'!', 0x0E, // mov ax, 0x0E21 (INT 10h teletype '!')
			0xCD, 0x10, // int 0x10
			0xFA, // cli
			0xF4, // hlt
		];
		mbr[..code.len()].copy_from_slice(code);
		mbr[510] = 0x55;
		mbr[511] = 0xAA;

		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot MBR");

		assert_eq!(m.cpu.seg[CS].selector, 0x0000);
		assert_eq!(m.cpu.rip, 0x7C00);
		assert_eq!(m.cpu.gpr[4] as u16, 0x7C00);
		assert_eq!(m.cpu.gpr[2] as u8, 0x80);

		let stats = m.run_instructions(256);
		assert!(stats.halted, "MBR should halt cleanly");
		assert!(stats.instructions > 0);

		// Verify direct VGA text buffer writes at 0xB8000..0xB8008 plus INT 10h teletype '!' at col 4.
		assert_eq!(
			&m.board.hw.ram[0xB8000..0xB8008],
			&[b'V', 0x0F, b'I', 0x0F, b'B', 0x0F, b'E', 0x0F]
		);
		let screen = m.text_screen();
		assert!(screen.starts_with("VIBE!"), "unexpected text screen: {:?}", screen.lines().next());
		assert!(
			m.board.bios.console_output.contains('!'),
			"expected INT 10h teletype '!' in console output, got {:?}",
			m.board.bios.console_output
		);
	}

	#[test]
	fn cold_boot_bios_rom_starts_at_f000_fff0_and_loads_vga_rom() {
		// Synthetic 64 KiB BIOS ROM mapped at 0xF0000..0x100000 and aliased at 0xFFFF0000..0x100000000.
		let mut rom = vec![0x90u8; 64 * 1024];
		// Reset vector at F000:FFF0 -> far jmp F000:0000.
		rom[0xFFF0..0xFFF5].copy_from_slice(&[0xEA, 0x00, 0x00, 0x00, 0xF0]);
		// Entry at F000:0000: write "BIOS" to VGA text buffer 0xB8000 and halt.
		let entry: &[u8] = &[
			0xB8, 0x00, 0xB8, // mov ax, 0xB800
			0x8E, 0xC0, // mov es, ax
			0x26, 0xC7, 0x06, 0x00, 0x00, b'B', 0x0A,
			0x26, 0xC7, 0x06, 0x02, 0x00, b'I', 0x0A,
			0x26, 0xC7, 0x06, 0x04, 0x00, b'O', 0x0A,
			0x26, 0xC7, 0x06, 0x06, 0x00, b'S', 0x0A,
			0xFA, // cli
			0xF4, // hlt
		];
		rom[..entry.len()].copy_from_slice(entry);

		// Synthetic VGA Option ROM header at 0xC0000.
		let vga_rom = vec![0x55, 0xAA, 0x40, 0xEB, 0x00, 0xCB];

		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_bios_rom(rom)
				.with_vga_bios_rom(vga_rom.clone()),
		)
		.expect("cold boot BIOS ROM");

		assert_eq!(m.cpu.seg[CS].selector, 0xF000);
		assert_eq!(m.cpu.seg[CS].base, 0xF_0000);
		assert_eq!(m.cpu.rip, 0xFFF0);
		assert_eq!(&m.board.hw.ram[0xC0000..0xC0000 + vga_rom.len()], &vga_rom[..]);

		// Top-of-4G alias at 0xFFFF_FFF0 exposes the same reset vector bytes.
		let mut top_vec = [0u8; 5];
		assert!(m.board.read(0xFFFF_FFF0, &mut top_vec));
		assert_eq!(top_vec, [0xEA, 0x00, 0x00, 0x00, 0xF0]);

		let stats = m.run_instructions(256);
		assert!(stats.halted, "BIOS ROM should halt cleanly");
		assert_eq!(
			&m.board.hw.ram[0xB8000..0xB8008],
			&[b'B', 0x0A, b'I', 0x0A, b'O', 0x0A, b'S', 0x0A]
		);
		assert!(m.text_screen().starts_with("BIOS"));
	}

	#[test]
	fn cold_boot_large_chunked_ram_over_2gib_and_disk_geometry_autodetect() {
		// 1.44 MiB floppy (0x00) with boot signature + 10 MiB HDD (0x80) on a 4 GiB machine
		// with a 4 MiB flat cap so chunked RAM above flat and above 4 GiB are exercised cleanly.
		let mut floppy = vec![0u8; 1_474_560];
		floppy[0] = 0xFA; // cli
		floppy[1] = 0xF4; // hlt
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let hdd = vec![0u8; 10 * 1024 * 1024];

		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let hd0 = Disk::new(Box::new(crate::disk::MemSource(hdd)), 0x80, false);
		assert_eq!(fd0.geometry.drive_type, 4); // 1.44 MiB
		assert_eq!(fd0.geometry.sectors_per_track, 18);
		assert_eq!(hd0.geometry.sectors_per_track, 63);

		let four_gib = 4u64 << 30;
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(four_gib)
				.with_flat_ram_cap(4 << 20)
				.with_disk(0x00, fd0)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot 4 GiB");

		assert_eq!(m.board.hw.ram.total_size(), four_gib);
		assert_eq!(m.board.hw.ram.len(), 4 << 20);
		assert_eq!(m.board.hw.chip.cmos[0x10], 0x40); // floppy A = 1.44M
		// High RAM above 4 GiB = 4 GiB - 3.5 GiB = 512 MiB = 8192 * 64 KiB blocks (0x002000).
		let high_blocks = (m.board.hw.chip.cmos[0x5B] as u32)
			| ((m.board.hw.chip.cmos[0x5C] as u32) << 8)
			| ((m.board.hw.chip.cmos[0x5D] as u32) << 16);
		assert_eq!(high_blocks, (512 << 20) / 65536);

		// Bus read/write above 2 GiB (0x9000_0000) and above 4 GiB (0x1_0000_1000).
		let pat = [0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC, 0xDE, 0xF0];
		assert!(m.board.write(0x9000_0000, &pat));
		assert!(m.board.write(0x1_0000_1000, &pat));
		let mut out1 = [0u8; 8];
		let mut out2 = [0u8; 8];
		assert!(m.board.read(0x9000_0000, &mut out1));
		assert!(m.board.read(0x1_0000_1000, &mut out2));
		assert_eq!(out1, pat);
		assert_eq!(out2, pat);
		assert_eq!(m.board.hw.ram.allocated_chunk_count(), 2);

		// Execute the floppy boot sector.
		let stats = m.run_instructions(16);
		assert!(stats.halted);
	}

	#[test]
	fn smp_tsc_sync_pause_yield_lowest_ipi_and_balloon_reclaim() {
		// 3-vCPU cold-boot machine with a 4 MiB flat cap so ChunkedRam reclamation is also tested.
		let mut mbr = vec![0u8; 512 * 16];
		// BSP at 0000:7C00: NOP; NOP; HLT
		mbr[0] = 0x90;
		mbr[1] = 0x90;
		mbr[2] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;

		let hd0 = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_flat_ram_cap(4 << 20)
				.with_cpu_count(3)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot 3-vCPU");

		// 1. Simulate large BSP icount skew before waking AP 1 via INIT + SIPI.
		m.cpu.sys.icount = 50_000_000;
		m.cpu.sys.tsc = 1_000_000;
		// Trampoline at 0x0000_8000 (vector 0x08): PAUSE (F3 90); HLT (F4)
		m.board.hw.ram[0x8000..0x8003].copy_from_slice(&[0xF3, 0x90, 0xF4]);

		// Send INIT then SIPI(0x08) to AP 1.
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, (APIC_DELIVERY_INIT as u32) << 8);
		m.board.hw.service();
		m.apply_ap_pending();
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, ((APIC_DELIVERY_SIPI as u32) << 8) | 0x08);
		m.board.hw.service();
		m.apply_ap_pending();

		// AP 1 effective TSC must match BSP effective TSC despite AP icount == 0.
		assert_eq!(effective_tsc(&m.ap_cpus[0]), effective_tsc(&m.cpu));

		// 2. PAUSE on AP 1 yields its slice after 1 instruction instead of spinning the full quantum.
		let mut no_ex = None;
		let ap_done = m.run_ap_slice(0, 2048, &mut no_ex, None);
		assert_eq!(ap_done, 1, "PAUSE must yield AP slice immediately");
		assert_eq!(m.ap_cpus[0].rip, 2);

		// 3. Lowest-priority IPI with ALL_EXCL delivers ONLY to the single lowest-TPR AP.
		m.board.hw.ap_lapics[0].svr = 0x1FF;
		m.board.hw.ap_lapics[1].svr = 0x1FF;
		m.board.hw.ap_lapics[0].tpr = 0x40;
		m.board.hw.ap_lapics[1].tpr = 0x10; // AP 2 has lower TPR
		m.board.hw.lapic.write32(
			&mut m.board.hw.ram,
			0x300,
			((APIC_SHORTHAND_ALL_EXCL as u32) << 18) | ((APIC_DELIVERY_LOWEST as u32) << 8) | 0x55,
		);
		m.board.hw.service();
		assert_eq!(m.board.hw.ap_lapics[0].irr[0x55 >> 5] & (1 << (0x55 & 31)), 0);
		assert_ne!(m.board.hw.ap_lapics[1].irr[0x55 >> 5] & (1 << (0x55 & 31)), 0);

		// 4. Transparent zero-page reclamation via BalloonController frees zeroed ChunkedRam chunks.
		let pa = 8u64 << 20; // inside chunked region (above 4 MiB flat cap)
		assert!(m.board.write(pa, &[0xAB, 0xCD]));
		assert_eq!(m.board.hw.ram.allocated_chunk_count(), 1);
		assert!(m.board.write(pa, &[0x00, 0x00]));
		let stats = m.reclaim_ram_chunks();
		assert_eq!(stats.zero_chunks_freed, 1);
		assert_eq!(m.board.hw.ram.allocated_chunk_count(), 0);
	}

	#[test]
	fn unrestricted_32_vcpu_16gib_sparse_ram_and_4core_snapshot_resume() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0x90;
		mbr[1] = 0xF4; // HLT
		mbr[510] = 0x55;
		mbr[511] = 0xAA;

		// 1. Cold-boot a 32-vCPU, 16 GiB sparse ChunkedRam, 4 GiB sparse VRAM machine.
		let sixteen_gib = 16u64 << 30;
		let four_gib_vram = 4u64 << 30;
		let hd0 = Disk::new(Box::new(crate::disk::MemSource(mbr.clone())), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(sixteen_gib)
				.with_flat_ram_cap(4 << 20)
				.with_vram_size(four_gib_vram)
				.with_cpu_count(32)
				.with_host_worker_threads(4)
				.with_unrestricted_resources(true)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot 32-vCPU 16 GiB sparse machine");

		assert_eq!(m.guest_cpu_count(), 32);
		assert_eq!(m.ap_cpus.len(), 31);
		assert_eq!(m.board.hw.ioapic.io_apic_id, 32);
		assert_eq!(m.board.hw.ram.total_size(), sixteen_gib);
		assert_eq!(m.board.hw.ram.allocated_chunk_count(), 0);
		assert_eq!(m.board.hw.svga.vram_size(), four_gib_vram);
		assert_eq!(m.board.hw.svga.allocated_sparse_vram_chunks(), 0);
		assert_eq!(m.host_worker_threads, 4);
		assert!(m.unrestricted_resources);

		// Touch 1 byte near 15 GiB: allocates exactly 1 sparse 4 MiB chunk.
		let high_pa = crate::ram::HIGH_RAM_BASE + (11u64 << 30);
		assert!(m.board.write(high_pa, &[0x5A, 0xA5]));
		let mut out = [0u8; 2];
		assert!(m.board.read(high_pa, &mut out));
		assert_eq!(out, [0x5A, 0xA5]);
		assert_eq!(m.board.hw.ram.allocated_chunk_count(), 1);

		// Verify MADT builds cleanly for 64 vCPUs without panicking.
		let acpi = crate::acpi::build_acpi_tables(&crate::acpi::AcpiTableOptions {
			cpu_count: Some(MAX_VCPUS as f64),
			..Default::default()
		});
		assert_eq!(crate::acpi::acpi_checksum(&acpi.madt), 0);

		// 2. cpus == 0 resolves to host_cpu_count().
		assert_eq!(resolve_cpu_count(0), host_cpu_count());
		assert!(host_cpu_count() >= 1 && host_cpu_count() <= MAX_VCPUS);

		// 3. Save a 32-vCPU snapshot and resume it on a simulated 4-core host:
		// all 32 guest vCPUs are preserved verbatim while host workers cap at 4.
		let hd_snap = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let snap_src = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_flat_ram_cap(4 << 20)
				.with_cpu_count(32)
				.with_disk(0x80, hd_snap),
		)
		.expect("cold boot 32-vCPU snapshot source");
		let vds = snap_src.save().expect("save 32-vCPU snapshot");
		let mut resumed = Machine::restore(
			&vds,
			MachineConfig {
				host_worker_threads: Some(4),
				cpu_count: Some(4), // even if caller asks for 4, snapshot's 32 guest vCPUs are preserved
				..Default::default()
			},
		)
		.expect("restore 32-vCPU snapshot on 4-core host");
		assert_eq!(resumed.guest_cpu_count(), 32);
		assert_eq!(resumed.host_worker_threads, 4);
		assert!(resumed.effective_host_workers() <= 4);
	}

	#[test]
	fn rtc_uie_fires_at_1hz_virtual_time_while_pie_ticks_normally() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let hd0 = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot");

		// Enable UIE (0x10) only.
		let hw = &mut m.board.hw;
		hw.chip.cmos[0x0B] = 0x12;
		hw.chip.cmos[0x0C] = 0;

		// Before 1s virtual time, tick_rtc must NOT fire UIE.
		for _ in 0..20 {
			hw.now_ns += 15_625_000;
			assert!(!hw.tick_rtc(), "UIE must not fire before 1s virtual time");
			assert_eq!(hw.chip.cmos[0x0C], 0);
		}

		// Crossing 1s fires UIE exactly once.
		hw.now_ns = 1_010_000_000;
		assert!(hw.tick_rtc(), "UIE must fire at >= 1s virtual time");
		assert_eq!(hw.chip.cmos[0x0C], 0x90);

		// Reading CMOS 0x0C clears flags; next tick at 1.025s must NOT fire again.
		hw.chip.cmos[0x0C] = 0;
		hw.now_ns = 1_025_000_000;
		assert!(!hw.tick_rtc(), "UIE must wait until 2.0s virtual time");
		assert_eq!(hw.chip.cmos[0x0C], 0);

		// Crossing 2s fires UIE once more.
		hw.now_ns = 2_000_000_000;
		assert!(hw.tick_rtc(), "UIE must fire again at 2.0s virtual time");
		assert_eq!(hw.chip.cmos[0x0C], 0x90);

		// PIE (0x40) continues to fire on every tick even within < 1s.
		hw.chip.cmos[0x0B] = 0x42;
		hw.chip.cmos[0x0C] = 0;
		hw.now_ns += 15_625_000;
		assert!(hw.tick_rtc(), "PIE must fire on timer ticks");
		assert_eq!(hw.chip.cmos[0x0C], 0xC0);
	}

	#[test]
	fn vmmouse_backdoor_cpu_exec_irq12_and_vds1_snapshot_roundtrip() {
		// Protected-mode 32-bit guest code executing VMMouse handshake over IN EAX, DX (0x5658):
		// 1. GETVERSION (ECX=10)
		// 2. ENABLE (ECX=41, EBX=0x45414552)
		// 3. DATA (ECX=39, EBX=1) -> reads 'JUB4'
		// 4. REQUEST_ABSOLUTE (ECX=41, EBX=0x53424152)
		// 5. HLT
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let hd0 = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot");

		// Switch CPU to flat 32-bit protected mode at 0x10000 and enable PS/2 AUX reporting.
		m.cpu.sys.cr0 |= vibe_cpu::system::CR0_PE;
		m.cpu.mode = Mode::Bits32;
		m.cpu.sys.seg_attr = [0x93 | vibe_cpu::system::ATTR_DB; 6];
		m.cpu.sys.seg_attr[CS] = 0x9B | vibe_cpu::system::ATTR_DB;
		for i in 0..6 {
			m.cpu.seg[i].selector = 0x08;
			m.cpu.seg[i].base = 0;
			m.cpu.seg[i].limit = 0xFFFF_FFFF;
		}
		m.cpu.refresh_flat_segs();
		m.board.hw.chip.set_aux_state(true, true, Some(true));

		// Write 32-bit machine code at 0x10000:
		// mov edx, 0x5658
		// mov eax, 0x564D5868; mov ecx, 10; in eax, dx
		// mov eax, 0x564D5868; mov ebx, 0x45414552; mov ecx, 41; in eax, dx
		// mov eax, 0x564D5868; mov ebx, 1; mov ecx, 39; in eax, dx; mov edi, eax
		// mov eax, 0x564D5868; mov ebx, 0x53424152; mov ecx, 41; in eax, dx
		// hlt
		let mut code = Vec::new();
		// mov edx, 0x5658
		code.extend_from_slice(&[0xBA]);
		code.extend_from_slice(&0x5658u32.to_le_bytes());
		// GETVERSION
		code.extend_from_slice(&[0xB8]);
		code.extend_from_slice(&0x564D_5868u32.to_le_bytes());
		code.extend_from_slice(&[0xB9]);
		code.extend_from_slice(&10u32.to_le_bytes());
		code.push(0xED);
		// ENABLE
		code.extend_from_slice(&[0xB8]);
		code.extend_from_slice(&0x564D_5868u32.to_le_bytes());
		code.extend_from_slice(&[0xBB]);
		code.extend_from_slice(&0x4541_4552u32.to_le_bytes());
		code.extend_from_slice(&[0xB9]);
		code.extend_from_slice(&41u32.to_le_bytes());
		code.push(0xED);
		// DATA(1) -> EDI
		code.extend_from_slice(&[0xB8]);
		code.extend_from_slice(&0x564D_5868u32.to_le_bytes());
		code.extend_from_slice(&[0xBB]);
		code.extend_from_slice(&1u32.to_le_bytes());
		code.extend_from_slice(&[0xB9]);
		code.extend_from_slice(&39u32.to_le_bytes());
		code.push(0xED);
		code.extend_from_slice(&[0x89, 0xC7]); // mov edi, eax
		// REQUEST_ABSOLUTE
		code.extend_from_slice(&[0xB8]);
		code.extend_from_slice(&0x564D_5868u32.to_le_bytes());
		code.extend_from_slice(&[0xBB]);
		code.extend_from_slice(&0x5342_4152u32.to_le_bytes());
		code.extend_from_slice(&[0xB9]);
		code.extend_from_slice(&41u32.to_le_bytes());
		code.push(0xED);
		// hlt
		code.push(0xF4);

		m.board.write(0x10000, &code);
		m.cpu.rip = 0x10000;
		for _ in 0..32 {
			if m.cpu.sys.halted {
				break;
			}
			assert!(m.cpu.run_step(&mut m.board));
		}
		assert!(m.cpu.sys.halted);
		assert_eq!(m.cpu.gpr[7] as u32, vibe_io::hid::vmmouse::VMMOUSE_VERSION_ID);
		assert!(m.board.hw.vmmouse.is_absolute_active());
		assert_eq!(m.mouse_transport(), MouseTransport::VmMouse);

		// Move mouse and press left button: queues 4 words + PS/2 doorbell (IRQ12).
		assert_eq!(m.mouse_move_abs(250.0, 150.0, 1), MouseTransport::VmMouse);
		assert_eq!(m.board.hw.vmmouse.queue_len(), 4);
		assert_eq!(m.board.hw.chip.kbd_queue_len().1, 3);
		assert_ne!(m.board.hw.chip.pic[1].irr & 0x10, 0);

		// Save VDS1 snapshot and restore it, verifying VMMouse state and queue survive verbatim.
		let vds = m.save().expect("save vds1 with vmmouse");
		let mut restored = Machine::restore(&vds, MachineConfig::default()).expect("restore vds1 with vmmouse");
		assert_eq!(restored.mouse_transport(), MouseTransport::VmMouse);
		assert_eq!(restored.board.hw.vmmouse.queue_len(), 4);

		// Execute ABSPOINTER_STATUS and ABSPOINTER_DATA via CPU IN EAX, DX on the restored machine.
		let read_code = [
			0xBA, 0x58, 0x56, 0x00, 0x00, // mov edx, 0x5658
			0xB8, 0x68, 0x58, 0x4D, 0x56, // mov eax, 'VMXh'
			0xBB, 0x04, 0x00, 0x00, 0x00, // mov ebx, 4
			0xB9, 0x27, 0x00, 0x00, 0x00, // mov ecx, 39 (DATA)
			0xED, // in eax, dx
			0xF4, // hlt
		];
		restored.cpu.sys.halted = false;
		restored.board.write(0x10200, &read_code);
		restored.cpu.rip = 0x10200;
		for _ in 0..16 {
			if restored.cpu.sys.halted {
				break;
			}
			assert!(restored.cpu.run_step(&mut restored.board));
		}
		assert!(restored.cpu.sys.halted);
		assert_eq!(restored.cpu.gpr[0] as u32, vibe_io::hid::vmmouse::VMMOUSE_LEFT_BUTTON);
		assert_eq!(restored.cpu.gpr[3] as u32, vibe_io::hid::scale_to_vmmouse_coord(250.0, 720) as u32);
		assert_eq!(restored.cpu.gpr[1] as u32, vibe_io::hid::scale_to_vmmouse_coord(150.0, 400) as u32);
		assert_eq!(restored.cpu.gpr[2] as u32, 0);
	}

	#[test]
	fn win95_snapshot_restores_vmmouse_and_processes_abs_moves() {
		let snap = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
			.parent()
			.unwrap()
			.parent()
			.unwrap()
			.join("public/vibedos-states/win95.vds.br");
		if !snap.exists() {
			return;
		}
		let raw = std::fs::read(&snap).unwrap();
		let mut vds = Vec::new();
		use std::io::Read;
		brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).unwrap();
		let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

		assert_eq!(m.mouse_transport(), MouseTransport::VmMouse);
		assert!(m.board.hw.vmmouse.is_absolute_active());
		assert_eq!(m.mouse_move_abs(320.0, 240.0, 0), MouseTransport::VmMouse);
		assert_eq!(m.board.hw.vmmouse.queue_len(), 4);
		assert_eq!(m.board.hw.chip.kbd_queue_len().1, 3);

		// Let Win95 take IRQ12 and drain the VMMouse queue over port 0x5658.
		for _ in 0..10 {
			m.run_instructions(200_000);
			if m.board.hw.vmmouse.queue_len() == 0 && m.board.hw.chip.kbd_queue_len().1 == 0 {
				break;
			}
		}
		assert_eq!(m.board.hw.vmmouse.queue_len(), 0, "Win95 VMMouse driver should drain queue via port 0x5658");
		assert_eq!(m.board.hw.chip.kbd_queue_len().1, 0, "Win95 PS/2 AUX doorbell should be drained");
	}

	#[test]
	fn restored_100mhz_snapshot_preserves_100mhz_tsc_and_smp_ap_sync() {
		let ram_size = 0x20_0000usize;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 4 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		// tiny10/tiny11-style 100 MHz snapshot: ~1 cycle per 10 ns of guestTimeNs.
		let meta = serde_json::json!({
			"version": 1,
			"machine": { "cpuCount": 2, "guestTimeNs": 160_000_000_000u64 },
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [],
				"halted": false,
				"irqInhibit": false,
				"apicId": 0,
				"cpuCount": 2,
				"cycles": 16_000_000_000u64,
				"cpl": 0,
			},
			"apCpus": [{
				"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0],
				"eip": 0x7C00u32,
				"eflags": 0x202u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF },
				"idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0],
				"msrs": [],
				"halted": true,
				"irqInhibit": false,
				"apicId": 1,
				"cpuCount": 2,
				"cycles": 16_000_000_000u64,
				"cpl": 0,
			}],
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {},
			"svga": {},
			"pci": {},
			"bios": {},
			"apic": { "apicId": 0, "svr": 0x1FF },
		});
		let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
		let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();
		assert_eq!(m.tsc_freq_hz, 100_000_000);
		assert_eq!(m.board.hw.hv_ref_tsc.tsc_freq_hz, 100_000_000.0);

		// Simulate icount divergence between BSP and AP before advance_time.
		m.cpu.sys.icount = 5000;
		m.ap_cpus[0].sys.icount = 1200;
		let before_bsp = effective_tsc(&m.cpu);
		let next_now = m.pit_time + Duration::from_millis(50);
		m.advance_time(next_now);
		// 50 ms at 100 MHz = 5,000,000 cycles (not 150,000,000 at 3 GHz).
		assert_eq!(effective_tsc(&m.cpu) - before_bsp, 5_000_000);
		assert_eq!(effective_tsc(&m.ap_cpus[0]), effective_tsc(&m.cpu));

		// Round-trip save/restore preserves 100 MHz tscFreqHz.
		let saved = m.save().unwrap();
		let m2 = Machine::restore(&saved, MachineConfig::default()).unwrap();
		assert_eq!(m2.tsc_freq_hz, 100_000_000);
	}

	#[test]
	fn cold_boot_tsc_absorbs_icount_without_double_counting() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(1)
				.with_disk(0x00, fd0),
		)
		.expect("cold boot floppy");
		assert_eq!(m.tsc_freq_hz, DEFAULT_HV_TSC_FREQ_HZ);
		assert_eq!(m.board.hw.hyperv.tsc_freq_hz, DEFAULT_HV_TSC_FREQ_HZ);

		// Simulate a 125 ms tight PM_TMR calibration loop retiring 131M instructions (1.05 GIPS).
		let t0 = effective_tsc(&m.cpu);
		let simulated_icount = 131_000_000u64;
		m.cpu.sys.icount = m.cpu.sys.icount.wrapping_add(simulated_icount);
		m.record_tsc_icount(t0, effective_tsc(&m.cpu), simulated_icount);
		m.advance_all_tsc_ns_net(125_000_000);
		// Total RDTSC delta must equal 125 ms at 3 GHz (375,000,000), not 506,000,000.
		assert_eq!(effective_tsc(&m.cpu) - t0, 375_000_000);
		assert_eq!(m.tsc_icount_debt, 0);

		// A backwards jump (WRMSR 0x10 reset) drops stale icount credit.
		m.record_tsc_icount(500, 1000, 500);
		assert_eq!(m.tsc_icount_debt, 500);
		m.record_tsc_icount(1000, 0, 1);
		assert_eq!(m.tsc_icount_debt, 0);
	}

	#[test]
	fn service_slow_raise_then_lower_level_irq_stays_lowered() {
		let mut m = Machine::restore(
			&snapshot::serialize(
				&serde_json::json!({
					"version": 1,
					"cpu": {
						"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0], "eip": 0x7C00u32, "eflags": 0x202u32,
						"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
						"gdtr": { "base": 0, "limit": 0xFFFF }, "idtr": { "base": 0, "limit": 0x3FF },
						"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
						"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
						"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x9B },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
				],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0], "msrs": [],
						"halted": false, "irqInhibit": false, "apicId": 0, "cpuCount": 1, "cycles": 0, "cpl": 0,
					},
					"memory": { "ramSize": 0x20_0000usize, "a20Enabled": true },
					"vga": {}, "svga": {}, "pci": {}, "bios": {},
					"ioApic": {
						"redirLo": [0x10000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x80A1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
						"redirHi": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
					},
				}),
				&vec![0u8; 0x20_0000],
				&vec![0u8; 4 << 20],
				&[vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]],
			).unwrap(),
			MachineConfig::default(),
		).unwrap();

		m.board.hw.irq.raise(10);
		m.board.hw.irq.lower(10);
		m.board.hw.service();
		assert_eq!(m.board.hw.chip.irq_out.raise & (1 << 10), 0);
		assert_eq!(m.board.hw.lapic.irr[0xA1 >> 5] & (1 << (0xA1 & 31)), 0);
	}

	#[test]
	fn shared_pci_irq_sources_hold_line_until_last_deassert() {
		let mut m = Machine::restore(
			&snapshot::serialize(
				&serde_json::json!({
					"version": 1,
					"cpu": {
						"regs": [0, 0, 0, 0, 0x7C00u32, 0, 0, 0], "eip": 0x7C00u32, "eflags": 0x202u32,
						"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
						"gdtr": { "base": 0, "limit": 0xFFFF }, "idtr": { "base": 0, "limit": 0x3FF },
						"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
						"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
						"sregs": [0, 0, 0, 0, 0, 0],
						"segCache": [
							{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
							{ "base": 0, "limit": 0xFFFF, "access": 0x9B },
							{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
							{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
							{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
							{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
						],
						"dr": [0, 0, 0, 0, 0, 0, 0, 0], "msrs": [],
						"halted": false, "irqInhibit": false, "apicId": 0, "cpuCount": 1, "cycles": 0, "cpl": 0,
					},
					"memory": { "ramSize": 0x20_0000usize, "a20Enabled": true },
					"vga": {}, "svga": {}, "pci": {}, "bios": {},
					"ioApic": {
						"redirLo": [0x10000, 0, 0, 0, 0, 0, 0, 0, 0, 0x80A1, 0, 0x80A2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
						"redirHi": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
					},
				}),
				&vec![0u8; 0x20_0000],
				&vec![0u8; 4 << 20],
				&[vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]],
			).unwrap(),
			MachineConfig::default(),
		).unwrap();

		// IRQ 9: AcpiSci + VmmDev
		m.board.hw.irq.raise_from(IrqSource::AcpiSci, 9);
		m.board.hw.irq.raise_from(IrqSource::VmmDev, 9);
		m.board.hw.irq.lower_from(IrqSource::AcpiSci, 9);
		m.board.hw.service();
		assert_eq!(m.board.hw.irq_sources[9], 1u16 << (IrqSource::VmmDev as u8));
		m.board.hw.irq.lower_from(IrqSource::VmmDev, 9);
		m.board.hw.service();
		assert_eq!(m.board.hw.irq_sources[9], 0);
		assert_eq!(m.board.hw.chip.irq_out.raise & (1 << 9), 0);

		// IRQ 11: Ac97 + Ahci
		m.board.hw.irq.raise_from(IrqSource::Ac97, 11);
		m.board.hw.irq.raise_from(IrqSource::Ahci, 11);
		m.board.hw.irq.lower_from(IrqSource::Ac97, 11);
		m.board.hw.service();
		assert_eq!(m.board.hw.irq_sources[11], 1u16 << (IrqSource::Ahci as u8));
		m.board.hw.irq.lower_from(IrqSource::Ahci, 11);
		m.board.hw.service();
		assert_eq!(m.board.hw.irq_sources[11], 0);
		assert_eq!(m.board.hw.chip.irq_out.raise & (1 << 11), 0);
	}

	#[test]
	fn run_until_advances_devices_by_wall_time_when_not_halted() {
		let ram_size = 0x20_0000usize;
		let mut ram = vec![0u8; ram_size];
		// Tight non-halted spin loop at 0000:7C00: CLI; JMP $
		ram[0x7C00] = 0xFA;
		ram[0x7C01] = 0xEB;
		ram[0x7C02] = 0xFE;
		let vram = vec![0u8; 4 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7000u32, 0, 0, 0], "eip": 0x7C00u32, "eflags": 0x002u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF }, "idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x9B },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
				],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0], "msrs": [],
				"halted": false, "irqInhibit": false, "apicId": 0, "cpuCount": 1, "cycles": 0, "cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {}, "svga": {}, "pci": {}, "bios": {},
			"hpet": { "genConf": 3 },
		});
		let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
		let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

		// Sync pit_time to start of run_until, then run 40 ms of real time while non-halted.
		m.pit_time = Instant::now();
		let t0 = Instant::now();
		let st = m.run_until(t0 + Duration::from_millis(40));
		let wall_ns = st.elapsed.as_nanos() as u64;
		assert!(!st.halted);
		assert!(st.instructions > 0);
		assert!(
			m.board.hw.now_ns >= 30_000_000 && m.board.hw.now_ns <= wall_ns.saturating_add(20_000_000),
			"wall-time now_ns={} expected near wall_ns={} (instructions={})",
			m.board.hw.now_ns, wall_ns, st.instructions
		);
		let hpet_ns = m.board.hw.hpet.main_counter * 100;
		assert!(
			(hpet_ns as i64 - m.board.hw.now_ns as i64).abs() <= 1000,
			"HPET {} ns diverged from now_ns {} ns", hpet_ns, m.board.hw.now_ns
		);

		// Deterministic run_instructions still advances virtual time at exact 10 ns/instruction.
		let ns_before = m.board.hw.now_ns;
		let st2 = m.run_instructions(10_000);
		assert_eq!(st2.instructions, 10_000);
		assert_eq!(m.board.hw.now_ns - ns_before, 100_000);
	}

	#[test]
	fn advance_time_deducts_jit_stall_and_caps_warmup_slices() {
		struct StallExecutor {
			stall_ns: u64,
			warmup: bool,
			sleep_ms: u64,
		}
		impl BlockExecutor for StallExecutor {
			fn execute(&mut self, _cpu: &mut Cpu, _board: &mut Board, max: u64) -> Option<u64> {
				if self.sleep_ms > 0 {
					let ms = std::mem::take(&mut self.sleep_ms);
					std::thread::sleep(Duration::from_millis(ms));
				}
				Some(max.min(1000))
			}
			fn take_host_stall_ns(&mut self) -> u64 {
				std::mem::take(&mut self.stall_ns)
			}
			fn jit_warmup_active(&self) -> bool {
				self.warmup
			}
		}

		let ram_size = 0x20_0000usize;
		let mut ram = vec![0u8; ram_size];
		ram[0x7C00] = 0xFA;
		ram[0x7C01] = 0xEB;
		ram[0x7C02] = 0xFE;
		let vram = vec![0u8; 4 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7000u32, 0, 0, 0], "eip": 0x7C00u32, "eflags": 0x002u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF }, "idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x9B },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
				],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0], "msrs": [],
				"halted": false, "irqInhibit": false, "apicId": 0, "cpuCount": 1, "cycles": 0, "cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {}, "svga": {}, "pci": {}, "bios": {},
			"hpet": { "genConf": 3 },
		});
		let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
		let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();

		// 1. Direct advance_time deduction: 60 ms raw - 50 ms stall = 10 ms guest advance.
		m.record_jit_stall(50_000_000, false, 0);
		let next = m.pit_time + Duration::from_millis(60);
		let eff = m.advance_time(next);
		assert_eq!(eff, 0, "stall_ns > 0 caps vcpu_done=0 slice to 0 ns");
		assert_eq!(m.board.hw.now_ns, 0);

		m.record_jit_stall(50_000_000, false, 5_000_000);
		let next2 = m.pit_time + Duration::from_millis(60);
		let eff2 = m.advance_time(next2);
		assert_eq!(eff2, 10_000_000);
		assert_eq!(m.board.hw.now_ns, 10_000_000);

		// Excess stall credit is dropped cleanly so future ticks resume at 1:1.
		m.record_jit_stall(200_000_000, false, 10_000_000);
		let next3 = m.pit_time + Duration::from_millis(10);
		assert_eq!(m.advance_time(next3), 0);
		let next4 = m.pit_time + Duration::from_millis(15);
		assert_eq!(m.advance_time(next4), 15_000_000);
		assert_eq!(m.board.hw.now_ns, 25_000_000);

		// 2. Warmup slice through run_until: 20 ms host wall sleep with 1000 retired insns
		// under active background compile only advances guest timers by <= 10 us/slice.
		m.board.hw.now_ns = 0;
		m.executor = Some(Box::new(StallExecutor { stall_ns: 0, warmup: true, sleep_ms: 20 }));
		m.pit_time = Instant::now();
		let t0 = Instant::now();
		let st = m.run_until(t0 + Duration::from_millis(30));
		assert!(st.instructions > 0);
		let expected_cap = st.instructions.saturating_mul(10);
		assert!(
			m.board.hw.now_ns <= expected_cap,
			"warmup now_ns={} exceeded 10 ns/insn cap {} (insns={})",
			m.board.hw.now_ns, expected_cap, st.instructions
		);
	}

	#[test]
	fn restore_recovers_missing_hpet_for_legacy_ioapic_windows_snapshots() {
		let ram_size = 0x20_0000usize;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 4 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let mut ioapic_redir = vec![0x100FFu32; 24];
		ioapic_redir[2] = 0x8D1; // GSI 2 unmasked -> IDT 0xD1 (Win7/10 HalpClockInterrupt)
		let meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7000u32, 0, 0, 0], "eip": 0x7C00u32, "eflags": 0x202u32,
				"mmu": { "cr0": 0x8001_003Bu32, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF }, "idtr": { "base": 0, "limit": 0x7FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x9B },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
				],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0], "msrs": [],
				"halted": false, "irqInhibit": false, "apicId": 0, "cpuCount": 1, "cycles": 0, "cpl": 0,
			},
			"memory": {
				"ramSize": ram_size, "a20Enabled": true,
				"picMaster": { "imr": 0xFF, "irr": 0, "isr": 0 },
				"pit": { "channels": [{ "reload": 0x10000, "count": 0x8000, "mode": 3, "accessMode": 3 }] },
			},
			"vga": {}, "svga": {}, "pci": {}, "bios": {},
			"apic": { "svr": 0x11F, "lvtTimer": 0x300FD },
			"ioApic": { "redirLo": ioapic_redir, "redirHi": vec![0u32; 24] },
		});
		let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
		let m = Machine::restore(&vds, MachineConfig::default()).unwrap();
		assert_eq!(m.board.hw.hpet.gen_conf, 3);
		assert_eq!(m.board.hw.hpet.timers[0].period, 156_250);
		assert_eq!(m.board.hw.hpet.next_deadline_ns(), Some(15_625_000.0));

		// PIC-mode or reprogrammed-PIT snapshots must NOT synthesize HPET.
		let mut pic_meta = meta.clone();
		pic_meta["memory"]["picMaster"]["imr"] = serde_json::json!(0x00);
		let vds_pic = snapshot::serialize(&pic_meta, &ram, &vram, &planes).unwrap();
		let m_pic = Machine::restore(&vds_pic, MachineConfig::default()).unwrap();
		assert_eq!(m_pic.board.hw.hpet.gen_conf, 0);
	}

	#[test]
	fn advance_time_fires_rtc_pie_at_cmos_rate_independently_of_pit() {
		let ram_size = 0x20_0000usize;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 4 << 20];
		let planes = [vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536], vec![0u8; 65536]];
		let meta = serde_json::json!({
			"version": 1,
			"cpu": {
				"regs": [0, 0, 0, 0, 0x7000u32, 0, 0, 0], "eip": 0x7C00u32, "eflags": 0x202u32,
				"mmu": { "cr0": 0x10, "cr2": 0, "cr3": 0, "cr4": 0 },
				"gdtr": { "base": 0, "limit": 0xFFFF }, "idtr": { "base": 0, "limit": 0x3FF },
				"ldtr": { "selector": 0, "base": 0, "limit": 0, "access": 0 },
				"tr": { "selector": 0, "base": 0, "limit": 0, "access": 0, "type": 0 },
				"sregs": [0, 0, 0, 0, 0, 0],
				"segCache": [
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x9B },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
					{ "base": 0, "limit": 0xFFFF, "access": 0x93 },
				],
				"dr": [0, 0, 0, 0, 0, 0, 0, 0], "msrs": [],
				"halted": false, "irqInhibit": false, "apicId": 0, "cpuCount": 1, "cycles": 0, "cpl": 0,
			},
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"vga": {}, "svga": {}, "pci": {}, "bios": {},
		});
		let vds = snapshot::serialize(&meta, &ram, &vram, &planes).unwrap();
		let mut m = Machine::restore(&vds, MachineConfig::default()).unwrap();
		m.board.hw.chip.cmos[0x0A] = 0x2A; // 64 Hz (15.625 ms)
		m.board.hw.chip.cmos[0x0B] = 0x42; // PIE enabled
		m.board.hw.chip.cmos[0x0C] = 0x00;

		// Advance 20 ms (< 54.9 ms PIT period): RTC PIE must fire without waiting for PIT.
		let next_now = m.pit_time + Duration::from_millis(20);
		m.advance_time(next_now);
		assert_eq!(m.board.hw.chip.cmos[0x0C] & 0xC0, 0xC0);
	}

	#[test]
	fn smp_if0_quantum_scales_without_pending_ipi_and_tightens_with_ipi() {
		let mut mbr = vec![0u8; 512 * 16];
		// BSP at 0000:7C00: CLI; MOV CX, 500; loop: NOP; DEC CX; JNZ loop; HLT
		mbr[0] = 0xFA; // CLI
		mbr[1] = 0xB9; // MOV CX, imm16
		mbr[2..4].copy_from_slice(&500u16.to_le_bytes());
		mbr[4] = 0x90; // NOP
		mbr[5] = 0x49; // DEC CX
		mbr[6] = 0x75; // JNZ -4 (offset 4)
		mbr[7] = 0xFC;
		mbr[8] = 0xF4; // HLT
		mbr[510] = 0x55;
		mbr[511] = 0xAA;

		let hd0 = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(2)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot 2-vCPU");
		m.board.hw.chip.pic[0].imr = 0xFF;
		m.board.hw.chip.pic[1].imr = 0xFF;

		// AP 1 at 0x0000_8000: CLI; JMP $ (active with IF=0)
		m.board.hw.ram[0x8000..0x8003].copy_from_slice(&[0xFA, 0xEB, 0xFE]);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, (APIC_DELIVERY_INIT as u32) << 8);
		m.board.hw.service();
		m.apply_ap_pending();
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, ((APIC_DELIVERY_SIPI as u32) << 8) | 0x08);
		m.board.hw.service();
		m.apply_ap_pending();

		assert!(!m.smp_has_pending_irq_or_ipi());
		// One SMP round with quantum 2048 runs the full 1503-insn CLI loop to HLT on BSP.
		m.run_slice_smp_mode(4096, false);
		assert!(m.cpu.sys.halted, "BSP should finish IF=0 loop within 2048-insn quantum");

		// Send an IPI to AP 1 while AP 1 has IF=0: smp_has_pending_irq_or_ipi() must detect it.
		m.board.hw.ap_lapics[0].svr = 0x1FF;
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, ((APIC_DELIVERY_FIXED as u32) << 8) | 0x55);
		m.board.hw.service();
		assert!(m.smp_has_pending_irq_or_ipi());
	}

	#[test]
	fn save_and_restore_preserves_hyperv_assist_tsc_and_extra_disk_dirty() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy.clone())), 0x00, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(1)
				.with_disk(0x00, fd0),
		)
		.expect("cold boot floppy");

		m.tsc_freq_hz = 100_000_000;
		m.board.hw.hyperv.tsc_freq_hz = 100_000_000;
		m.board.hw.hyperv.write_msr(crate::hyperv::HV_X64_MSR_GUEST_OS_ID, 0xDEAD_BEEF, 0xCAFE_BABE);
		let _ = m.board.hw.hyperv.read_time_ref_count_ns(70_000);
		m.board.hw.hv_ref_tsc.recalibrate(100_000_000.0, Some(-12), None);
		m.board.hw.hv_ref_tsc.write_msr(0x4001, 0, Some(&mut m.board.hw.ram));
		m.board.hw.active_lapic_write_assist_msr(0x5001, 0);
		m.board.hw.disks.get_mut(&0x00).unwrap().write_sectors(4, &[0x5A; 512]);

		let vds = m.save().expect("save snapshot");
		let fd0_clean = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let mut cfg2 = MachineConfig::default();
		cfg2.disks.push((0x00, fd0_clean));
		let mut m2 = Machine::restore(&vds, cfg2).expect("restore snapshot");

		assert_eq!(m2.tsc_freq_hz, 100_000_000);
		assert_eq!(m2.board.hw.hyperv.tsc_freq_hz, 100_000_000);
		assert_eq!(m2.board.hw.hyperv.guest_os_id_lo, 0xDEAD_BEEF);
		assert_eq!(m2.board.hw.hyperv.guest_os_id_hi, 0xCAFE_BABE);
		assert_eq!(m2.board.hw.hyperv.last_time_ref_ticks, 700);
		assert!(m2.board.hw.hv_ref_tsc.enabled);
		assert_eq!(m2.board.hw.hv_ref_tsc.gpa, 0x4000);
		assert_eq!(m2.board.hw.hv_ref_tsc.tsc_offset, -12);
		let assist = m2.board.hw.lapic.assist.as_ref().expect("assist page must roundtrip");
		assert!(assist.enabled);
		assert_eq!(assist.gpa, 0x5000);

		let mut sec4 = [0u8; 512];
		m2.board.hw.disks.get_mut(&0x00).unwrap().read_sectors(4, 1, &mut sec4);
		assert_eq!(sec4, [0x5A; 512]);
	}

	#[test]
	fn tsc_freq_save_restore_roundtrip_and_mismatch_guard() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[0] = 0xF4;
		floppy[510] = 0x55;
		floppy[511] = 0xAA;

		for hz in [100_000_000u64, 3_459_000_000u64] {
			let expected_scale = HvRefTscPage::compute_tsc_scale(hz as f64);
			let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy.clone())), 0x00, false);
			let mut m = Machine::boot_cold(
				ColdBootConfig::default()
					.with_ram_size(16 << 20)
					.with_cpu_count(1)
					.with_disk(0x00, fd0),
			)
			.expect("cold boot floppy");

			// Clean roundtrip with all three fields set consistently.
			m.tsc_freq_hz = hz;
			m.board.hw.hyperv.tsc_freq_hz = hz;
			m.board.hw.hv_ref_tsc.recalibrate(hz as f64, Some(-7), None);
			m.board.hw.hv_ref_tsc.write_msr(0x4001, 0, Some(&mut m.board.hw.ram));
			let vds_clean = m.save().expect("save clean snapshot");
			let m_clean = Machine::restore(&vds_clean, MachineConfig::default()).expect("restore clean");
			assert_eq!(m_clean.tsc_freq_hz, hz);
			assert_eq!(m_clean.board.hw.hyperv.tsc_freq_hz, hz);
			assert_eq!(m_clean.board.hw.hv_ref_tsc.tsc_freq_hz, hz as f64);
			assert_eq!(m_clean.board.hw.hv_ref_tsc.tsc_scale, expected_scale);

			// Save guard: desync hyperv and hvRefTscPage back to 3 GHz, save must write consistent metadata.
			m.board.hw.hyperv.tsc_freq_hz = DEFAULT_HV_TSC_FREQ_HZ;
			m.board.hw.hv_ref_tsc.recalibrate(DEFAULT_HV_TSC_FREQ_HZ as f64, Some(-7), None);
			let vds_guarded = m.save().expect("save desynced snapshot");
			let snap = snapshot::parse(&vds_guarded).expect("parse guarded snapshot");
			assert_eq!(snap.meta["machine"]["tscFreqHz"].as_u64(), Some(hz));
			assert_eq!(snap.meta["hyperv"]["tscFreqHz"].as_u64(), Some(hz));
			assert_eq!(snap.meta["hvRefTscPage"]["tscFreqHz"].as_f64(), Some(hz as f64));
			assert_eq!(parse_u64_flex(&snap.meta["hvRefTscPage"]["tscScale"]), Some(expected_scale));
			let m_guarded = Machine::restore(&vds_guarded, MachineConfig::default()).expect("restore guarded");
			assert_eq!(m_guarded.tsc_freq_hz, hz);
			assert_eq!(m_guarded.board.hw.hyperv.tsc_freq_hz, hz);
			assert_eq!(m_guarded.board.hw.hv_ref_tsc.tsc_freq_hz, hz as f64);
			assert_eq!(m_guarded.board.hw.hv_ref_tsc.tsc_scale, expected_scale);

			// Restore guard: snapshot has machine.tscFreqHz = hz while hyperv and hvRefTscPage are stale 3 GHz.
			let stale_3g_scale = HvRefTscPage::compute_tsc_scale(DEFAULT_HV_TSC_FREQ_HZ as f64);
			let mut meta = snap.meta.clone();
			meta["hyperv"]["tscFreqHz"] = serde_json::json!(DEFAULT_HV_TSC_FREQ_HZ);
			meta["hvRefTscPage"]["tscFreqHz"] = serde_json::json!(DEFAULT_HV_TSC_FREQ_HZ as f64);
			meta["hvRefTscPage"]["tscScale"] = jbig(stale_3g_scale as i128);
			let vds_stale = snapshot::serialize(&meta, &m.board.hw.ram, &m.board.hw.svga.vram, &m.board.hw.vga.planes)
				.expect("serialize stale snapshot");
			let m_fixed = Machine::restore(&vds_stale, MachineConfig::default()).expect("restore stale");
			assert_eq!(m_fixed.tsc_freq_hz, hz);
			assert_eq!(m_fixed.board.hw.hyperv.tsc_freq_hz, hz);
			assert_eq!(m_fixed.board.hw.hv_ref_tsc.tsc_freq_hz, hz as f64);
			assert_eq!(m_fixed.board.hw.hv_ref_tsc.tsc_scale, expected_scale);
			let mut page_scale_bytes = [0u8; 8];
			assert!(m_fixed.board.hw.ram.read_phys(0x4008, &mut page_scale_bytes));
			assert_eq!(u64::from_le_bytes(page_scale_bytes), expected_scale);
		}

		// Restore fallback: missing machine.tscFreqHz with non-default hyperv.tscFreqHz = 3459 MHz.
		let ram_size = 16usize << 20;
		let ram = vec![0u8; ram_size];
		let vram = vec![0u8; 0];
		let planes = [vec![], vec![], vec![], vec![]];
		let meta_3459 = serde_json::json!({
			"version": 1,
			"machine": { "cpuCount": 1, "guestTimeNs": 500_000_000_000u64 },
			"cpu": { "mode": "64", "rip": 0x1000, "rflags": 0x202, "cycles": 1_500_000_000_000u64 },
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"hyperv": { "tscFreqHz": 3_459_000_000u64 },
			"hvRefTscPage": {
				"enabled": false,
				"tscFreqHz": DEFAULT_HV_TSC_FREQ_HZ as f64,
				"tscScale": jbig(HvRefTscPage::compute_tsc_scale(DEFAULT_HV_TSC_FREQ_HZ as f64) as i128),
				"tscSequence": 1,
				"tscOffset": 0,
				"msr": [0, 0],
			},
		});
		let vds_3459 = snapshot::serialize(&meta_3459, &ram, &vram, &planes).unwrap();
		let m_3459 = Machine::restore(&vds_3459, MachineConfig::default()).unwrap();
		assert_eq!(m_3459.tsc_freq_hz, 3_459_000_000);
		assert_eq!(m_3459.board.hw.hyperv.tsc_freq_hz, 3_459_000_000);
		assert_eq!(m_3459.board.hw.hv_ref_tsc.tsc_freq_hz, 3_459_000_000.0);
		assert_eq!(m_3459.board.hw.hv_ref_tsc.tsc_scale, HvRefTscPage::compute_tsc_scale(3_459_000_000.0));

		// Restore fallback: missing machine.tscFreqHz, default hyperv.tscFreqHz = 3 GHz,
		// and low cycles/ns ratio (like legacy tiny11) infers 100 MHz and syncs all three fields.
		let meta_100m = serde_json::json!({
			"version": 1,
			"machine": { "cpuCount": 1, "guestTimeNs": 445_000_000_000u64 },
			"cpu": { "mode": "64", "rip": 0x1000, "rflags": 0x202, "cycles": 23_700_000_000u64 },
			"memory": { "ramSize": ram_size, "a20Enabled": true },
			"hyperv": { "tscFreqHz": DEFAULT_HV_TSC_FREQ_HZ },
			"hvRefTscPage": {
				"enabled": false,
				"tscFreqHz": DEFAULT_HV_TSC_FREQ_HZ as f64,
				"tscScale": jbig(HvRefTscPage::compute_tsc_scale(DEFAULT_HV_TSC_FREQ_HZ as f64) as i128),
				"tscSequence": 1,
				"tscOffset": 0,
				"msr": [0, 0],
			},
		});
		let vds_100m = snapshot::serialize(&meta_100m, &ram, &vram, &planes).unwrap();
		let m_100m = Machine::restore(&vds_100m, MachineConfig::default()).unwrap();
		assert_eq!(m_100m.tsc_freq_hz, 100_000_000);
		assert_eq!(m_100m.board.hw.hyperv.tsc_freq_hz, 100_000_000);
		assert_eq!(m_100m.board.hw.hv_ref_tsc.tsc_freq_hz, 100_000_000.0);
		assert_eq!(m_100m.board.hw.hv_ref_tsc.tsc_scale, HvRefTscPage::compute_tsc_scale(100_000_000.0));
	}

	#[test]
	fn set_tsc_freq_hz_syncs_machine_hyperv_and_ref_tsc_page() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[0] = 0xF4;
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(1)
				.with_disk(0x00, fd0),
		)
		.expect("cold boot floppy");

		m.set_tsc_freq_hz(100_000_000);
		m.board.hw.hv_ref_tsc.write_msr(0x4001, 0, Some(&mut m.board.hw.ram));
		assert_eq!(m.tsc_freq_hz(), 100_000_000);
		assert_eq!(m.board.hw.hyperv.tsc_freq_hz, 100_000_000);
		assert_eq!(m.board.hw.hv_ref_tsc.tsc_freq_hz, 100_000_000.0);
		assert_eq!(m.board.hw.hv_ref_tsc.tsc_scale, HvRefTscPage::compute_tsc_scale(100_000_000.0));

		let new_hz = 3_459_000_000u64;
		let expected_scale = HvRefTscPage::compute_tsc_scale(new_hz as f64);
		m.set_tsc_freq_hz(new_hz);
		assert_eq!(m.tsc_freq_hz(), new_hz);
		assert_eq!(m.board.hw.hyperv.tsc_freq_hz, new_hz);
		assert_eq!(m.board.hw.hv_ref_tsc.tsc_freq_hz, new_hz as f64);
		assert_eq!(m.board.hw.hv_ref_tsc.tsc_scale, expected_scale);
		let mut page_scale_bytes = [0u8; 8];
		assert!(m.board.hw.ram.read_phys(0x4008, &mut page_scale_bytes));
		assert_eq!(u64::from_le_bytes(page_scale_bytes), expected_scale);

		// Zero is ignored.
		m.set_tsc_freq_hz(0);
		assert_eq!(m.tsc_freq_hz(), new_hz);
		assert_eq!(m.board.hw.hyperv.tsc_freq_hz, new_hz);
	}

	#[test]
	fn host_launch_port_and_cpuid() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[0] = 0xF4; // HLT
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(1)
				.with_disk(0x00, fd0),
		)
		.expect("cold boot floppy");

		assert_eq!(m.board.io_read(VIBEOS_HOST_LAUNCH_PORT, 1), 0x56);
		for &b in b"claude\n" {
			m.board.io_write(VIBEOS_HOST_LAUNCH_PORT, 1, b as u32);
		}
		assert!(
			m.take_host_launches().is_empty(),
			"port 0x51A writes must be ignored so guest apps never bounce to the host UI"
		);

		for &b in b"vapp-audacity\0" {
			let res = m.board.cpuid(VIBEOS_HOST_LAUNCH_CPUID_LEAF, b as u32);
			assert_eq!(res, Some([0x5649_4245, 0x4F53_4C43, 0, 0]));
		}
		assert!(
			m.take_host_launches().is_empty(),
			"CPUID 0x40000099 writes must be ignored so guest apps never bounce to the host UI"
		);
	}

	#[test]
	fn acpi_0xcf9_reset_not_shadowed_by_pci_config_address() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[0] = 0xF4; // HLT
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(1)
				.with_disk(0x00, fd0),
		)
		.expect("cold boot floppy");

		// Register a PCI host bridge at 0:0.0 and verify 0xCF8/0xCFC PCI config accesses remain untouched.
		let mut config = [0u8; 256];
		config[0..2].copy_from_slice(&0x8086u16.to_le_bytes());
		config[2..4].copy_from_slice(&0x1237u16.to_le_bytes());
		m.board.hw.pci.devices.push(crate::pci::PciDevice {
			bus: 0,
			slot: 0,
			func: 0,
			config,
			bars: Vec::new(),
		});
		m.board.io_write(0xCF8, 4, 0x8000_0000);
		assert_eq!(m.board.hw.pci.config_address, 0x8000_0000);
		assert_eq!(m.board.io_read(0xCF8, 4), 0x8000_0000);
		assert_eq!(m.board.io_read(0xCFC, 4), 0x1237_8086);
		m.board.io_write(0xCF8, 4, 0x8000_003C);
		m.board.io_write(0xCFC, 1, 0x0B);
		assert_eq!(m.board.io_read(0xCFC, 1), 0x0B);
		m.board.io_write(0xCF8, 4, 0x8000_0000);

		// 1-byte write 0x02 or 0x04 to 0xCF9 must not reset and must not corrupt pci.config_address.
		m.board.io_write(0xCF9, 1, 0x02);
		m.board.io_write(0xCF9, 1, 0x04);
		assert!(!m.board.hw.reset_requested);
		assert_eq!(m.board.hw.pci.config_address, 0x8000_0000);

		// 1-byte write 0x06 (or 0x0E) to 0xCF9 triggers ACPI reset.
		m.board.io_write(0xCF9, 1, 0x06);
		assert!(m.board.hw.reset_requested);
		assert_eq!(m.board.hw.pci.config_address, 0x8000_0000);

		m.board.hw.reset_requested = false;
		m.board.io_write(0xCF9, 1, 0x0E);
		assert!(m.board.hw.reset_requested);
	}

	#[test]
	fn sb16_dma_playback_drains_on_advance_devices_and_fires_irq5() {
		let mut floppy = vec![0u8; 1440 * 1024];
		floppy[0] = 0xF4;
		floppy[510] = 0x55;
		floppy[511] = 0xAA;
		let fd0 = Disk::new(Box::new(crate::disk::MemSource(floppy)), 0x00, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(1)
				.with_disk(0x00, fd0),
		)
		.expect("cold boot floppy");

		// Unmask IRQ 5 on master PIC (bit 5).
		let imr = m.board.hw.chip.pic[0].imr;
		m.board.hw.chip.pic[0].imr = imr & !(1 << 5);
		m.board.hw.chip.pic[0].irr = 0;

		// Program DMA channel 1 for single-cycle read from physical address 0x2000 (256 bytes).
		m.board.hw.ram[0x2000..0x2100].fill(0xA0);
		m.board.io_write(0x0A, 1, 0x05); // mask ch 1
		m.board.io_write(0x0C, 1, 0x00); // clear flip-flop
		m.board.io_write(0x0B, 1, 0x49); // single, increment, read (mem->dev), ch 1
		m.board.io_write(0x02, 1, 0x00); // base lo
		m.board.io_write(0x02, 1, 0x20); // base hi (0x2000)
		m.board.io_write(0x83, 1, 0x00); // page 0
		m.board.io_write(0x03, 1, 0xFF); // count lo (255 -> 256 bytes)
		m.board.io_write(0x03, 1, 0x00); // count hi
		m.board.io_write(0x0A, 1, 0x01); // unmask ch 1

		// Program SB16 DSP: speaker on, 22050 Hz, 8-bit single-cycle DMA of 64 samples.
		m.board.io_write(0x22C, 1, 0xD1);
		m.board.io_write(0x22C, 1, 0x41);
		m.board.io_write(0x22C, 1, (22050 >> 8) as u32);
		m.board.io_write(0x22C, 1, (22050 & 0xFF) as u32);
		m.board.io_write(0x22C, 1, 0xC0); // 8-bit single-cycle DMA output
		m.board.io_write(0x22C, 1, 0x00); // unsigned mono
		m.board.io_write(0x22C, 1, 63);   // length - 1
		m.board.io_write(0x22C, 1, 0);

		assert!(m.board.hw.audio.is_playback_active());
		// Advance 20 ms of virtual time (~441 DSP samples at 22050 Hz): completes the 64-sample block and raises IRQ 5.
		m.board.hw.advance_devices(20_000_000, 2_000_000.0);
		assert!(!m.board.hw.audio.is_playback_active());
		assert_ne!(m.board.hw.chip.pic[0].irr & (1 << 5), 0, "SB16 DMA completion must raise IRQ 5");
	}

	#[test]
	fn cold_boot_populates_standard_pci_and_acpi_tables() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(2)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");

		// Verify standard PCI devices exist at expected BDFs.
		assert_eq!(m.board.hw.pci.device(0, 0).map(|d| d.vendor_device()), Some((0x8086, 0x1237)));
		assert_eq!(m.board.hw.pci.device(1, 0).map(|d| d.vendor_device()), Some((0x8086, 0x7000)));
		assert_eq!(m.board.hw.pci.device(1, 1).map(|d| d.vendor_device()), Some((0x8086, 0x7010)));
		assert_eq!(m.board.hw.pci.device(1, 2).map(|d| d.vendor_device()), Some((0x8086, 0x7020)));
		assert_eq!(m.board.hw.pci.device(2, 0).map(|d| d.vendor_device()), Some((0x1234, 0x1111)));
		assert_eq!(m.board.hw.pci.device(3, 0).map(|d| d.vendor_device()), Some((crate::e1000::VENDOR_ID, crate::e1000::DEVICE_ID)));
		assert_eq!(m.board.hw.pci.device(5, 0).map(|d| d.vendor_device()), Some((crate::vbox_vmmdev::VENDOR_ID, crate::vbox_vmmdev::DEVICE_ID)));

		// Verify ACPI 2.0 RSDP signature and checksum at both ROM (0xFA000) and EBDA (0x9FC10).
		for &rsdp_pa in &[0x000F_A000usize, 0x0009_FC10usize] {
			let rsdp = &m.board.hw.ram[rsdp_pa..rsdp_pa + 36];
			assert_eq!(&rsdp[..8], b"RSD PTR ");
			assert_eq!(crate::acpi::acpi_checksum(&rsdp[..20]), 0);
			assert_eq!(crate::acpi::acpi_checksum(rsdp), 0);
		}
		// Verify RSDT signature at the pointer stored in RSDP.
		let rsdt_pa = u32::from_le_bytes(m.board.hw.ram[0xFA010..0xFA014].try_into().unwrap()) as usize;
		assert_eq!(&m.board.hw.ram[rsdt_pa..rsdt_pa + 4], b"RSDT");
	}

	#[test]
	fn x2apic_extd_gating_id_icr_and_tsc_deadline_work() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_cpu_count(2)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");

		// x2APIC MSRs must be gated off until IA32_APIC_BASE.EXTD (bit 10) is set.
		assert_eq!(m.board.msr_read(0x802), None);
		assert!(!m.board.msr_write(0x830, 0x0000_0001_0000_0040));

		// Enable x2APIC via MSR 0x1B (EXTD = 1 << 10, EN = 1 << 11).
		let _ = m.board.msr_write(0x1B, 0xFEE0_0D00);
		assert!(m.board.hw.lapic.x2apic_enabled);

		// MSR 0x802 returns unshifted 32-bit APIC ID.
		m.board.hw.lapic.apic_id = 7;
		assert_eq!(m.board.msr_read(0x802), Some(7));
		// xAPIC MMIO 0x020 stays shifted by 24.
		assert_eq!(m.board.hw.lapic.read32(0x020), 7 << 24);

		// MSR 0x830 encodes full 32-bit destination in bits 63:32.
		assert!(m.board.msr_write(0x830, (0x0001_0203u64 << 32) | 0x0000_0042));
		let icr = m.board.msr_read(0x830).unwrap();
		assert_eq!(icr >> 32, 0x0001_0203);
		assert_eq!(icr & 0xFF, 0x42);

		// Reset apic_id for TSC-deadline test.
		m.board.hw.lapic.apic_id = 0;
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x0F0, 0x1FF); // enable LAPIC
		// Program LVT timer in TSC-deadline mode (mode 2 = 2 << 17), vector 0x55, unmasked.
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x320, (2 << 17) | 0x55);
		m.board.hw.current_tsc = 1_000;
		assert!(m.board.msr_write(0x6E0, 5_000));
		assert_eq!(m.board.msr_read(0x6E0), Some(5_000));

		// Before deadline: no vector raised.
		m.board.hw.current_tsc = 4_999;
		m.board.hw.advance_devices(100, 10.0);
		assert_eq!(m.board.hw.lapic.irr[(0x55 >> 5) as usize] & (1 << (0x55 & 31)), 0);

		// At deadline: vector 0x55 raised and deadline disarmed.
		m.board.hw.current_tsc = 5_000;
		m.board.hw.advance_devices(100, 10.0);
		assert_ne!(m.board.hw.lapic.irr[(0x55 >> 5) as usize] & (1 << (0x55 & 31)), 0);
		assert_eq!(m.board.msr_read(0x6E0), Some(0));

		// Changing LVT timer mode disarms pending TSC deadline.
		assert!(m.board.msr_write(0x6E0, 9_000));
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x320, 0x55);
		assert_eq!(m.board.msr_read(0x6E0), Some(0));
	}

	#[test]
	fn sparse_vram_mmio_above_flat_cap_is_reachable_without_shadowing_ioapic() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_vram_size(512 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");

		assert_eq!(m.board.hw.svga.vram.len(), 256 << 20);
		assert_eq!(m.board.hw.svga.vram_size(), 512 << 20);

		// Address 260 MiB into LFB (above 256 MiB flat buffer, below 0xFEC0_0000).
		let addr = m.board.hw.svga.lfb_base as u64 + (260u64 << 20);
		assert!(addr < IO_APIC_BASE);
		let pat = [0x12u8, 0x34, 0x56, 0x78];
		assert!(m.board.write(addr, &pat));
		let mut got = [0u8; 4];
		assert!(m.board.read(addr, &mut got));
		assert_eq!(got, pat);
		assert_eq!(m.board.hw.read_byte(addr + 2), 0x56);

		// IOAPIC at 0xFEC0_0000 must remain reachable and not shadowed by sparse VRAM.
		m.board.write(IO_APIC_BASE, &0x01u32.to_le_bytes()); // select version register
		let mut ver_buf = [0u8; 4];
		assert!(m.board.read(IO_APIC_BASE + 0x10, &mut ver_buf));
		assert_eq!(u32::from_le_bytes(ver_buf), 0x0017_0011);
	}

	#[test]
	fn wired_nic_and_ahci_bar_relocation_and_vds1_roundtrip() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");

		// Add AHCI at 00:04.0 so we can test both E1000 and AHCI BAR decoding + relocation.
		m.board.hw.pci.populate_standard_devices(16 << 20, true, true, true);

		// E1000 MMIO default base reads STATUS register (nonzero link-up).
		let mut status_buf = [0u8; 4];
		assert!(m.board.read(crate::e1000::DEFAULT_MMIO_BASE as u64 + 0x08, &mut status_buf));
		assert_ne!(u32::from_le_bytes(status_buf), 0xFFFF_FFFF);

		// AHCI MMIO default base reads CAP register.
		let mut cap_buf = [0u8; 4];
		assert!(m.board.read(crate::ahci::DEFAULT_MMIO_BASE as u64, &mut cap_buf));
		assert_ne!(u32::from_le_bytes(cap_buf), 0xFFFF_FFFF);

		// Relocate E1000 BAR0 (MMIO) to 0xFEB0_0000 and BAR1 (I/O) to 0xC800 via PCI config space.
		let e1000_bar0_addr = 0x8000_0000u32 | (3 << 11) | 0x10;
		m.board.io_write(0xCF8, 4, e1000_bar0_addr);
		m.board.io_write(0xCFC, 4, 0xFEB0_0000);
		assert_eq!(m.board.hw.e1000.mmio_base, 0xFEB0_0000);

		let e1000_bar1_addr = 0x8000_0000u32 | (3 << 11) | 0x14;
		m.board.io_write(0xCF8, 4, e1000_bar1_addr);
		m.board.io_write(0xCFC, 4, 0xC801);
		assert_eq!(m.board.hw.e1000.io_base, 0xC800);

		// Relocate AHCI BAR5 (0x24) to 0xFEBC_0000.
		let ahci_bar5_addr = 0x8000_0000u32 | (4 << 11) | 0x24;
		m.board.io_write(0xCF8, 4, ahci_bar5_addr);
		m.board.io_write(0xCFC, 4, 0xFEBC_0000);
		assert_eq!(m.board.hw.ahci.mmio_base, 0xFEBC_0000);

		// Mutate device state and verify VDS1 save/restore roundtrip preserves it.
		m.board.hw.e1000.tx_frames.push(vec![1, 2, 3, 4]);
		m.board.hw.ne2000.pstart = 0x4C;
		let vds = m.save().expect("save vds");
		let m2 = Machine::restore(&vds, MachineConfig::default()).expect("restore vds");
		assert_eq!(m2.board.hw.e1000.mmio_base, 0xFEB0_0000);
		assert_eq!(m2.board.hw.e1000.io_base, 0xC800);
		assert_eq!(m2.board.hw.ahci.mmio_base, 0xFEBC_0000);
		assert_eq!(m2.board.hw.ne2000.pstart, 0x4C);
	}

	#[test]
	fn legacy_nic_key_restores_ne2000_state() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");
		let vds = m.save().expect("save vds");
		let snap = snapshot::parse(&vds).expect("parse vds");
		let mut meta = snap.meta.clone();
		let obj = meta.as_object_mut().expect("meta object");
		let mut nic = obj.remove("ne2000").expect("ne2000 key");
		nic["cr"] = serde_json::json!(0x12);
		nic["pstart"] = serde_json::json!(0x4C);
		nic["pstop"] = serde_json::json!(0x80);
		nic["bnry"] = serde_json::json!(0x4C);
		nic["curr"] = serde_json::json!(0x4D);
		nic["imr"] = serde_json::json!(0x1B);
		nic["dcr"] = serde_json::json!(0x49);
		nic["rcr"] = serde_json::json!(0x0C);
		nic["irq"] = serde_json::json!(11);
		obj.insert("nicModel".to_string(), serde_json::json!("ne2k"));
		obj.insert("nic".to_string(), nic);
		let legacy_vds = snapshot::serialize_ram(&meta, &m.board.hw.ram, &m.board.hw.svga.vram, &m.board.hw.vga.planes)
			.expect("serialize legacy vds");
		let m2 = Machine::restore(&legacy_vds, MachineConfig::default()).expect("restore legacy vds");
		assert_eq!(m2.board.hw.ne2000.cr, 0x12);
		assert_eq!(m2.board.hw.ne2000.pstart, 0x4C);
		assert_eq!(m2.board.hw.ne2000.pstop, 0x80);
		assert_eq!(m2.board.hw.ne2000.imr, 0x1B);
		assert_eq!(m2.board.hw.ne2000.dcr, 0x49);
		assert_eq!(m2.board.hw.ne2000.rcr, 0x0C);
		assert_eq!(m2.board.hw.ne2000.irq, 11);
	}

	#[test]
	fn ne2000_irq_syncs_from_pci_interrupt_line_on_restore() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut boot_cfg = ColdBootConfig::default()
			.with_ram_size(8 << 20)
			.with_disk(0x80, disk);
		boot_cfg.enable_e1000 = false;
		let mut m = Machine::boot_cold(boot_cfg).expect("cold boot");
		// Simulate Win95 routing PCI slot 3 (RTL8029) Interrupt Line (0x3C) to IRQ 10
		// while legacy snapshot metadata still carries nic.irq = 11.
		for dev in &mut m.board.hw.pci.devices {
			if (dev.slot, dev.func) == (3, 0) {
				dev.config[0x3C] = 10;
			}
		}
		m.board.hw.ne2000.set_irq(11);
		let vds = m.save().expect("save vds");
		let m2 = Machine::restore(&vds, MachineConfig::default()).expect("restore vds");
		assert_eq!(m2.board.hw.ne2000.irq, 10);

		let repo = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
		let load = |rel: &str| -> Option<Machine> {
			use std::io::Read;
			let p = repo.join(rel);
			if !p.exists() {
				return None;
			}
			let raw = std::fs::read(&p).ok()?;
			let mut buf = Vec::new();
			brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut buf).ok()?;
			Machine::restore(&buf, MachineConfig::default()).ok()
		};
		// Rebuilt win95.vds.br and win98.vds.br place Intel e1000 (8086:100E) at slot 3
		// with ne2000.irq = 11; older RTL8029 (10EC:8029) snapshots sync from config[0x3C].
		let expected_irq = |m: &Machine| -> u8 {
			if let Some(dev) = m.board.hw.pci.device(3, 0) {
				if dev.vendor_device() != (crate::e1000::VENDOR_ID, crate::e1000::DEVICE_ID)
					&& (1..=15).contains(&dev.config[0x3C])
				{
					return dev.config[0x3C];
				}
			}
			crate::ne2000::DEFAULT_IRQ
		};
		if let Some(m95) = load("public/vibedos-states/win95.vds.br") {
			assert_eq!(m95.board.hw.ne2000.irq, expected_irq(&m95));
		}
		if let Some(m98) = load("public/vibedos-states/win98.vds.br") {
			assert_eq!(m98.board.hw.ne2000.irq, expected_irq(&m98));
		}
	}

	#[test]
	fn legacy_nic_key_restores_e1000_state() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");
		let vds = m.save().expect("save vds");
		let snap = snapshot::parse(&vds).expect("parse vds");
		let mut meta = snap.meta.clone();
		let obj = meta.as_object_mut().expect("meta object");
		let mut nic = obj.remove("e1000").expect("e1000 key");
		nic["irq"] = serde_json::json!(10);
		nic["ioAddr"] = serde_json::json!(0x2800);
		obj.insert("nicModel".to_string(), serde_json::json!("e1000"));
		obj.insert("nic".to_string(), nic);
		let legacy_vds = snapshot::serialize_ram(&meta, &m.board.hw.ram, &m.board.hw.svga.vram, &m.board.hw.vga.planes)
			.expect("serialize legacy e1000 vds");
		let m2 = Machine::restore(&legacy_vds, MachineConfig::default()).expect("restore legacy e1000 vds");
		assert_eq!(m2.board.hw.e1000.irq, 10);
		assert_eq!(m2.board.hw.e1000.export()["ioAddr"], 0x2800);
		// PCI BAR1 (default 0xC400 = 50176) wins over snapshot ioBase during BAR sync.
		assert_eq!(m2.board.hw.e1000.io_base, crate::e1000::DEFAULT_IO_BASE);
	}

	#[test]
	fn hwnd_sync_per_vcpu_interleaved_and_resync() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");

		let encode = |opcode: u8, flags: u8, hwnd: u32, x: i16, y: i16, w: u16, h: u16| -> [u8; 16] {
			let mut pkt = [0u8; 16];
			pkt[0] = 0x56;
			pkt[1] = 1;
			pkt[2] = opcode;
			pkt[3] = flags;
			pkt[4..8].copy_from_slice(&hwnd.to_le_bytes());
			pkt[8..10].copy_from_slice(&x.to_le_bytes());
			pkt[10..12].copy_from_slice(&y.to_le_bytes());
			pkt[12..14].copy_from_slice(&w.to_le_bytes());
			pkt[14..16].copy_from_slice(&h.to_le_bytes());
			pkt
		};

		let pkt0 = encode(1, 0x03, 0x0001_0042, 120, -40, 640, 480);
		let pkt1 = encode(2, 0x00, 0x0002_0099, 10, 20, 320, 240);

		// Leading torn junk bytes before magic 0x56 are dropped on both vCPUs.
		m.board.hw.active_cpu = 0;
		for &junk in &[0x00u8, 0xFF, 0x12, 0x55] {
			m.board.io_write(VIBEOS_HWND_SYNC_PORT, 1, junk as u32);
		}
		m.board.hw.active_cpu = 1;
		for &junk in &[0xAAu8, 0x01] {
			m.board.io_write(VIBEOS_HWND_SYNC_PORT, 1, junk as u32);
		}

		// Interleave byte writes between vCPU 0 and vCPU 1.
		for i in 0..16 {
			m.board.hw.active_cpu = 0;
			m.board.io_write(VIBEOS_HWND_SYNC_PORT, 1, pkt0[i] as u32);
			m.board.hw.active_cpu = 1;
			m.board.io_write(VIBEOS_HWND_SYNC_PORT, 1, pkt1[i] as u32);
		}

		let events = m.board.hw.take_hwnd_syncs();
		assert_eq!(events.len(), 2);
		assert_eq!(
			events[0],
			GuestHwndSyncEvent {
				opcode: 1,
				flags: 0x03,
				hwnd: 0x0001_0042,
				client_x: 120,
				client_y: -40,
				client_w: 640,
				client_h: 480,
			}
		);
		assert_eq!(
			events[1],
			GuestHwndSyncEvent {
				opcode: 2,
				flags: 0x00,
				hwnd: 0x0002_0099,
				client_x: 10,
				client_y: 20,
				client_w: 320,
				client_h: 240,
			}
		);
		assert!(!m.board.hw.has_pending_hwnd_sync());
	}

	#[test]
	fn usb_audio_port2_config_enables_uac1_on_restore() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");
		let vds = m.save().expect("save");

		let restored_default = Machine::restore(&vds, MachineConfig::default()).expect("restore default");
		assert!(!restored_default.board.hw.usb_tablet.is_audio_on_port2());
		assert!(!restored_default.board.hw.usb_tablet.is_audio_enabled());
		assert!(restored_default.board.hw.usb_tablet.is_keyboard_enabled());

		let mut cfg = MachineConfig::default();
		cfg.usb_audio_port2 = true;
		let restored_uac1 = Machine::restore(&vds, cfg).expect("restore with usb_audio_port2");
		assert!(restored_uac1.board.hw.usb_tablet.is_audio_on_port2());
		assert!(restored_uac1.board.hw.usb_tablet.is_audio_enabled());
		assert!(!restored_uac1.board.hw.usb_tablet.is_keyboard_enabled());
		assert_eq!(restored_uac1.board.hw.usb_tablet.audio().configuration, 0);
	}

	#[test]
	fn usb_audio_uac1_mixes_into_host_output_and_respects_mute() {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(8 << 20)
				.with_disk(0x80, disk),
		)
		.expect("cold boot");
		m.board.hw.usb_tablet.set_keyboard_enabled(false);
		m.board.hw.usb_tablet.set_audio_enabled(true);
		m.board.hw.usb_tablet.audio_mut().configuration = 1;
		m.board.hw.usb_tablet.audio_mut().alt_setting = 1;
		// Push 2 stereo frames of +16384 / -16384 PCM (0.5 / -0.5 f32 at 0 dB).
		let mut pcm = Vec::new();
		for sample in [16_384i16, -16_384, 16_384, -16_384] {
			pcm.extend_from_slice(&sample.to_le_bytes());
		}
		m.board.hw.usb_tablet.audio_mut().consume_iso_out(&pcm);
		let mixed = m.mix_audio_samples(2, 48_000.0);
		assert_eq!(mixed.len(), 4);
		assert!((mixed[0] - 0.5).abs() < 0.01, "left sample expected ~0.5, got {}", mixed[0]);
		assert!((mixed[1] + 0.5).abs() < 0.01, "right sample expected ~-0.5, got {}", mixed[1]);
		assert_eq!(m.board.hw.usb_tablet.audio().buffered_samples(), 0);

		// Muted UAC1 stream still drains buffered PCM but contributes silence.
		m.board.hw.usb_tablet.audio_mut().mute = true;
		m.board.hw.usb_tablet.audio_mut().consume_iso_out(&pcm);
		let muted = m.mix_audio_samples(2, 48_000.0);
		assert!(muted.iter().all(|&s| s.abs() < 1e-6), "muted output should be silent: {muted:?}");
		assert_eq!(m.board.hw.usb_tablet.audio().buffered_samples(), 0);
	}

	#[test]
	fn detect_missing_primary_hdd_warns_for_meta_preloaded_and_geometry() {
		let empty_meta = serde_json::json!({ "ide": { "drives": [null] } });
		assert_eq!(detect_missing_primary_hdd(&empty_meta, None, false), None);

		let zero_meta = serde_json::json!({
			"ide": {
				"drives": [{
					"currentCylinders": 0,
					"currentHeads": 0,
					"currentSpt": 0,
					"cowSectors": [],
					"deviceDirtySectors": []
				}]
			}
		});
		assert_eq!(detect_missing_primary_hdd(&zero_meta, None, false), None);

		// Non-streamed JSON path: dirty sectors directly in meta.
		let meta_with_dirty = serde_json::json!({
			"ide": {
				"drives": [{
					"currentCylinders": 16383,
					"currentHeads": 16,
					"currentSpt": 63,
					"cowSectors": [{ "lba": 1, "dataB64": "" }],
					"deviceDirtySectors": [
						{ "lba": 2, "dataB64": "" },
						{ "lba": 3, "dataB64": "" }
					]
				}]
			}
		});
		assert_eq!(detect_missing_primary_hdd(&meta_with_dirty, None, true), None);
		let warn = detect_missing_primary_hdd(&meta_with_dirty, None, false).expect("expected warning");
		assert_eq!(
			warn,
			MissingPrimaryHddWarning {
				cow_sectors: 1,
				device_dirty_sectors: 2,
				has_drive0_geometry: true,
			}
		);
		let msg = warn.format_message();
		assert!(msg.contains("deviceDirtySectors=2"), "msg: {msg}");
		assert!(msg.contains("cowSectors=1"), "msg: {msg}");
		assert!(msg.contains("--vext <path|url>"), "msg: {msg}");
		assert!(msg.contains("preset name"), "msg: {msg}");
		assert!(msg.is_ascii(), "warning must use plain ASCII: {msg}");

		// Streamed path (parse_meta_fast clears JSON arrays and fills snap.ide_drives).
		let streamed_meta = serde_json::json!({
			"ide": {
				"drives": [{
					"currentCylinders": 1000,
					"currentHeads": 16,
					"currentSpt": 63,
					"cowSectors": [],
					"deviceDirtySectors": []
				}]
			}
		});
		let pre = vec![snapshot::ParsedIdeDrive {
			cow: Vec::new(),
			device_dirty: vec![snapshot::ParsedSector {
				lba: 0,
				data: snapshot::SectorPayload::Fixed([0u8; 512]),
			}],
		}];
		let streamed_warn =
			detect_missing_primary_hdd(&streamed_meta, Some(&pre), false).expect("expected streamed warning");
		assert_eq!(
			streamed_warn,
			MissingPrimaryHddWarning {
				cow_sectors: 0,
				device_dirty_sectors: 1,
				has_drive0_geometry: true,
			}
		);

		// Geometry-only drive 0 metadata still warns when 0x80 is absent.
		let geom_only_warn = detect_missing_primary_hdd(&streamed_meta, None, false).expect("expected geom warning");
		assert_eq!(
			geom_only_warn,
			MissingPrimaryHddWarning {
				cow_sectors: 0,
				device_dirty_sectors: 0,
				has_drive0_geometry: true,
			}
		);
	}

	#[test]
	fn smp_round_chains_ap_tsc_monotonically_from_bsp() {
		let mut mbr = vec![0u8; 512 * 16];
		mbr[0] = 0xF4;
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let hd0 = Disk::new(Box::new(crate::disk::MemSource(mbr)), 0x80, false);
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(16 << 20)
				.with_cpu_count(2)
				.with_disk(0x80, hd0),
		)
		.expect("cold boot 2-vCPU");

		// BSP at 0x0000_7000: 16 NOPs; RDTSC; MOV [0x9000], EAX; HLT
		let bsp_base = 0x7000usize;
		let mut bsp_code = vec![0x90u8; 16];
		// 0F 31 = RDTSC; 66 A3 00 90 = mov word [0x9000], eax? No, use 32-bit addr/op prefix:
		// 66 67 A3 00 90 00 00 = mov dword [0x9000], eax; F4 = hlt
		bsp_code.extend_from_slice(&[0x0F, 0x31, 0x66, 0x67, 0xA3, 0x00, 0x90, 0x00, 0x00, 0xF4]);
		m.board.hw.ram[bsp_base..bsp_base + bsp_code.len()].copy_from_slice(&bsp_code);
		m.cpu.seg[CS].selector = 0;
		m.cpu.seg[CS].base = 0;
		m.cpu.seg[CS].limit = 0xFFFF;
		m.cpu.seg[DS].selector = 0;
		m.cpu.seg[DS].base = 0;
		m.cpu.seg[DS].limit = 0xFFFF;
		m.cpu.rip = bsp_base as u64;
		m.cpu.rflags = 0x202;
		m.cpu.sys.halted = false;
		m.cpu.sys.tsc = 1_000_000;
		m.cpu.sys.icount = 0;

		// AP 0 at 0x0000_8000: RDTSC; MOV dword [0x9004], EAX; HLT
		let ap_code = [0x0F, 0x31, 0x66, 0x67, 0xA3, 0x04, 0x90, 0x00, 0x00, 0xF4];
		m.board.hw.ram[0x8000..0x8000 + ap_code.len()].copy_from_slice(&ap_code);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, (APIC_DELIVERY_INIT as u32) << 8);
		m.board.hw.service();
		m.apply_ap_pending();
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x310, 1 << 24);
		m.board.hw.lapic.write32(&mut m.board.hw.ram, 0x300, ((APIC_DELIVERY_SIPI as u32) << 8) | 0x08);
		m.board.hw.service();
		m.apply_ap_pending();
		m.ap_cpus[0].seg[DS].base = 0;
		m.ap_cpus[0].seg[DS].limit = 0xFFFF;

		let _ = m.run_slice_smp_mode(4096, false);
		let bsp_tsc = u32::from_le_bytes(m.board.hw.ram[0x9000..0x9004].try_into().unwrap());
		let ap_tsc = u32::from_le_bytes(m.board.hw.ram[0x9004..0x9008].try_into().unwrap());
		assert!(bsp_tsc >= 1_000_016, "unexpected BSP RDTSC: {bsp_tsc}");
		assert!(
			ap_tsc >= bsp_tsc,
			"AP RDTSC ({ap_tsc}) must never rewind below BSP RDTSC ({bsp_tsc}) within the same SMP round"
		);
	}

	#[test]
	fn a0000_write_and_legacy_mode_preserve_resize_hold_until_cleared() {
		use crate::svga::{
			DISPI_DATA_PORT, DISPI_ENABLED, DISPI_INDEX_BPP, DISPI_INDEX_ENABLE,
			DISPI_INDEX_LEGACY_MODE, DISPI_INDEX_PORT, DISPI_INDEX_XRES, DISPI_INDEX_YRES,
			DISPI_LFB_ENABLED,
		};
		let mut rom = vec![0x90u8; 0x10000];
		rom[0xFFF0] = 0xF4;
		let mut m = Machine::boot_cold(
			ColdBootConfig::default()
				.with_ram_size(4 << 20)
				.with_bios_rom(rom),
		)
		.expect("cold boot");
		let write_dispi = |hw: &mut Hw, idx: u16, val: u16| {
			hw.svga.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			hw.svga.io_write(DISPI_DATA_PORT, 2, val as u32);
		};
		// Commit 800x600x32 LFB mode and paint a pixel.
		write_dispi(&mut m.board.hw, DISPI_INDEX_ENABLE, 0);
		write_dispi(&mut m.board.hw, DISPI_INDEX_XRES, 800);
		write_dispi(&mut m.board.hw, DISPI_INDEX_YRES, 600);
		write_dispi(&mut m.board.hw, DISPI_INDEX_BPP, 32);
		write_dispi(&mut m.board.hw, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		m.board.hw.svga.lfb_write(4 * (120 * 800 + 80), &[0x98, 0x4E, 0x00, 0x00]);
		let mut fb = Vec::new();
		assert_eq!(m.render(&mut fb), (800, 600));

		// Simulate XP ChangeDisplaySettings sequence under resize hold:
		// 1) 4-byte write to 0xA0000 while LFB is enabled
		// 2) DISPI_INDEX_LEGACY_MODE = 0x03 + after_device_write()
		// 3) Re-enable 912x688x32 without DISPI_NOCLEARMEM
		m.board.hw.svga.set_resize_hold(true);
		m.board.hw.write(0xA0000, &[0, 0, 0, 0]);
		assert!(m.board.hw.svga.is_resize_hold_active());
		assert!(m.board.hw.svga.is_active_for_render());
		assert_eq!(m.board.hw.svga.active_size(), (800, 600));

		write_dispi(&mut m.board.hw, DISPI_INDEX_LEGACY_MODE, 0x03);
		m.board.hw.after_device_write();
		assert!(m.board.hw.svga.is_resize_hold_active());
		assert!(m.board.hw.svga.is_active_for_render());

		write_dispi(&mut m.board.hw, DISPI_INDEX_XRES, 912);
		write_dispi(&mut m.board.hw, DISPI_INDEX_YRES, 688);
		write_dispi(&mut m.board.hw, DISPI_INDEX_BPP, 32);
		write_dispi(&mut m.board.hw, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED);
		assert_eq!(m.render(&mut fb), (912, 688));
		assert_eq!(fb[120 * 912 + 80], 0xFF98_4E00);

		// Outside resize hold, 0xA0000 write clears hold and hands rendering back to planar VGA
		// (preserving Vista vga.sys/vgapnp.sys boot behavior).
		m.board.hw.svga.set_resize_hold(false);
		m.board.hw.write_byte(0xA0000, 0xFF);
		assert!(!m.board.hw.svga.is_active_for_render());
		assert_eq!(m.board.hw.vga.mode, 0x12);
	}
}
