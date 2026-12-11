//! The vibeDOS PC as one native machine: guest RAM and the physical address map, the port
//! bus, the HLE BIOS, snapshot restore and a run loop with the PIT on host time.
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

use crate::bios::Bios;
use crate::disk::Disk;
use crate::memory::Chipset;
use crate::pci::PciBus;
use crate::ram::{Ram, RamBacking};
use crate::snapshot::{self, flag, num};
use crate::svga::Svga;
use crate::vga::Vga;

pub use vibe_cpu::{CS, DS, ES, FS, GS, SS};

const PIT_HZ: f64 = 1_193_182.0;

/// Everything on the far side of the CPU: memory map, devices, disks.
pub struct Hw {
	pub ram: Ram,
	pub chip: Chipset,
	pub vga: Vga,
	pub svga: Svga,
	pub pci: PciBus,
	pub disks: HashMap<u8, Disk>,
	/// Ports read or written that no device decodes, for diagnostics.
	pub unknown_ports: std::collections::BTreeSet<u16>,
	pub reset_requested: bool,
	/// One bit per 4 KiB physical page that a JIT compiled code from (see watch_code_page).
	pub code_pages: Vec<u64>,
	/// Watched pages written since the JIT last drained them.
	pub code_writes: Vec<u32>,
}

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

	fn read_byte(&mut self, a: u64) -> u8 {
		if (0xA0000..0xC0000).contains(&a) {
			if a < 0xB0000 && self.svga.banked_enabled() {
				return self.svga.read_banked((a - 0xA0000) as u32);
			}
			return self.vga.read_mem(&self.ram, a as u32);
		}
		if (a as usize) < self.ram.len() {
			return self.ram[a as usize];
		}
		let lfb = self.svga.lfb_base as u64;
		if a >= lfb && a < lfb + self.svga.vram.len() as u64 {
			return self.svga.vram[(a - lfb) as usize];
		}
		let mm = self.svga.mmio_base as u64;
		if a >= mm && a < mm + crate::svga::MMIO_SIZE as u64 {
			return self.svga.mmio_read((a - mm) as u32, 1) as u8;
		}
		0xFF
	}

	fn write_byte(&mut self, a: u64, v: u8) {
		if (0xA0000..0xC0000).contains(&a) {
			if a < 0xB0000 && self.svga.banked_enabled() {
				self.svga.write_banked((a - 0xA0000) as u32, v);
				return;
			}
			self.vga.write_mem(&mut self.ram, a as u32, v);
			return;
		}
		if (0xF0000..0x10_0000).contains(&a) {
			// the BIOS ROM is read-only to the guest
			return;
		}
		if (a as usize) < self.ram.len() {
			self.ram[a as usize] = v;
			return;
		}
		let lfb = self.svga.lfb_base as u64;
		if a >= lfb && a < lfb + self.svga.vram.len() as u64 {
			self.svga.lfb_write((a - lfb) as u32, &[v]);
			return;
		}
		let mm = self.svga.mmio_base as u64;
		if a >= mm && a < mm + crate::svga::MMIO_SIZE as u64 {
			self.svga.mmio_write((a - mm) as u32, 1, v as u32);
		}
	}

	fn io_read8(&mut self, port: u16) -> u8 {
		if Chipset::owns_port(port) {
			return self.chip.in8(port);
		}
		if (0x3B0..=0x3DF).contains(&port) {
			return self.vga.in8(port);
		}
		self.unknown_ports.insert(port);
		0xFF
	}

	fn io_write8(&mut self, port: u16, v: u8) {
		if Chipset::owns_port(port) {
			self.chip.out8(port, v);
			if self.chip.irq_out.reset {
				self.chip.irq_out.reset = false;
				self.reset_requested = true;
			}
			return;
		}
		if (0x3B0..=0x3DF).contains(&port) {
			self.vga.out8_ram(&self.ram, port, v);
			return;
		}
		if matches!(port, 0x80 | 0xE9 | 0xED) {
			return;
		}
		self.unknown_ports.insert(port);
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
		if self.code_pages.is_empty() {
			return;
		}
		let (p0, p1) = ((a >> 12) as usize, ((a + n as u64 - 1) >> 12) as usize);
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
			self.vga.set_mode(&mut self.ram, m);
		}
		for (slot, func, off, base) in std::mem::take(&mut self.pci.relocated) {
			if (slot, func) == (2, 0) {
				if off == 0x10 {
					self.svga.relocate_lfb(base);
				} else if off == 0x18 {
					self.svga.relocate_mmio(base);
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
		let lfb = self.svga.lfb_base as u64;
		if a >= lfb && a + buf.len() as u64 <= lfb + self.svga.vram.len() as u64 {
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
		let lfb = self.svga.lfb_base as u64;
		if a >= lfb && a + data.len() as u64 <= lfb + self.svga.vram.len() as u64 {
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
		let end = a as usize + buf.len();
		if end <= self.ram.len() && !(a < 0xC0000 && end > 0xA0000) {
			buf.copy_from_slice(&self.ram[a as usize..end]);
			return true;
		}
		false
	}

	fn io_read(&mut self, port: u16, size: u8) -> u32 {
		if PciBus::owns_port(port) {
			return self.pci.io_read(port, size);
		}
		if Svga::owns_port(port) {
			return self.svga.io_read(port, size);
		}
		let mut v = 0u32;
		for i in 0..size {
			v |= (self.io_read8(port.wrapping_add(i as u16)) as u32) << (i * 8);
		}
		v
	}

	fn io_write(&mut self, port: u16, size: u8, value: u32) {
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
		for i in 0..size {
			self.io_write8(port.wrapping_add(i as u16), (value >> (i * 8)) as u8);
		}
	}
}

/// The CPU's view: hardware plus the BIOS reached through `FE 38 id` traps.
pub struct Board {
	pub hw: Hw,
	pub bios: Bios,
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
	fn callback(&mut self, cpu: &mut Cpu, id: u8) -> bool {
		self.bios.callback(cpu, &mut self.hw, id)
	}
}

#[derive(Default)]
pub struct MachineConfig {
	/// Disks by BIOS drive number (0x00 floppy A:, 0x80 first hard disk).
	pub disks: Vec<(u8, Disk)>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct RunStats {
	pub instructions: u64,
	pub halted: bool,
	pub elapsed: Duration,
}

pub struct Machine {
	pub cpu: Cpu,
	pub board: Board,
	/// The last unimplemented instructions met (deduplicated), for the host to report.
	pub unimplemented: Vec<String>,
	/// Host time the PIT was last advanced to, and the fractional PIT clocks owed.
	pit_time: Instant,
	pit_frac: f64,
	start: Instant,
	pub total_instructions: u64,
	/// Instructions left to trace to stderr (VIBEBOX_TRACE=N).
	pub trace: u64,
	/// Log every delivered IRQ to stderr (VIBEBOX_TRACE_IRQ set).
	pub trace_irq: bool,
	/// Compiled-code runner used by every run loop (see run_slice_with), e.g. vibe-jit.
	pub executor: Option<Box<dyn BlockExecutor>>,
}

/// A runner for compiled guest blocks, installed with `Machine::executor`. `execute` has the
/// contract of the `block` closure of run_slice_with.
pub trait BlockExecutor: Send {
	fn execute(&mut self, cpu: &mut Cpu, board: &mut Board, max: u64) -> Option<u64>;
}

fn seg_attr(c: &Value) -> u16 {
	let mut a = num(c, "access") as u16 & 0xFF;
	if flag(c, "is32") {
		a |= ATTR_DB;
	}
	if num(c, "granularity") != 0 {
		a |= ATTR_G;
	}
	a
}

fn sys_seg(c: &Value) -> SysSeg {
	SysSeg { selector: num(c, "selector") as u16, base: num(c, "base") & 0xFFFF_FFFF, limit: num(c, "limit") as u32, attr: seg_attr(c) }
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
	if c["xcr0"].is_number() {
		cpu.sys.xcr0 = num(c, "xcr0");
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
	if flag(c, "longMode64Active") {
		cpu.sys.efer |= vibe_cpu::system::EFER_LMA;
		cpu.sys.seg_attr[CS] |= ATTR_L;
	}
	cpu.update_mode();
	if cpu.sys.protected() && cpu.rflags & vibe_cpu::system::FLAG_VM == 0 {
		cpu.sys.cpl = num(c, "cpl") as u8;
	}
	cpu.sys.flush_tlb();
}

impl Machine {
	/// Restores a VDS1 snapshot (already brotli-decoded).
	pub fn restore(vds: &[u8], cfg: MachineConfig) -> Result<Machine, String> {
		Self::restore_inner(vds, None, cfg)
	}

	/// Restores a VDS1 snapshot whose guest RAM is already laid out flat (vibebox's cached
	/// `.ram` image, ramSize bytes floored at 0x110000, page idx at idx * 4096). The RAM
	/// pages in `vds` are skipped, so restore cost no longer grows with guest memory.
	pub fn restore_with_ram(vds: &[u8], ram: RamBacking, cfg: MachineConfig) -> Result<Machine, String> {
		Self::restore_inner(vds, Some(ram), cfg)
	}

	fn restore_inner(vds: &[u8], backing: Option<RamBacking>, cfg: MachineConfig) -> Result<Machine, String> {
		let snap = snapshot::parse(vds)?;
		let meta = &snap.meta;
		let ram_size = (num(&meta["memory"], "ramSize") as usize).max(0x11_0000);
		let ram = match backing {
			Some(b) => Ram::open(b, ram_size)?,
			None => {
				let mut ram = Ram::zeroed(ram_size);
				for (idx, data) in &snap.ram {
					let off = *idx as usize * snapshot::PAGE;
					if off + snapshot::PAGE > ram.len() {
						return Err(format!("RAM page {} out of bounds", idx));
					}
					ram[off..off + snapshot::PAGE].copy_from_slice(data);
				}
				ram
			}
		};
		let max_vram_page = snap.vram.iter().map(|p| p.0 as usize + 1).max().unwrap_or(0) * snapshot::PAGE;
		let vram_size = max_vram_page.max(16 << 20).next_power_of_two();
		let mut svga = Svga::new(vram_size);
		svga.import_state(&meta["svga"]);
		for (idx, data) in &snap.vram {
			let off = *idx as usize * snapshot::PAGE;
			svga.vram[off..off + snapshot::PAGE].copy_from_slice(data);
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
		let mut chip = Chipset::new(ram_size);
		chip.import(&meta["memory"]);
		let mut pci = PciBus::new();
		pci.import_state(&meta["pci"], vram_size as u32);
		let mut bios = Bios::default();
		bios.import_state(&meta["bios"]);
		let mut disks: HashMap<u8, Disk> = cfg.disks.into_iter().collect();
		if let Some(extra) = meta["bios"]["extraDiskDirtySectors"].as_array() {
			for e in extra {
				let d = num(e, "drive") as u8;
				if let Some(disk) = disks.get_mut(&d) {
					disk.apply_dirty(&e["sectors"]);
				}
			}
		}
		if let Some(drives) = meta["ide"]["drives"].as_array() {
			for (i, d) in drives.iter().enumerate() {
				if let Some(disk) = disks.get_mut(&(0x80 + i as u8)) {
					disk.apply_dirty(&d["cowSectors"]);
					disk.apply_dirty(&d["deviceDirtySectors"]);
				}
			}
		}
		let mut cpu = Cpu::new(Mode::Bits16);
		import_cpu(&mut cpu, &meta["cpu"]);

		let mut hw = Hw { ram, chip, vga, svga, pci, disks, unknown_ports: Default::default(), reset_requested: false, code_pages: Vec::new(), code_writes: Vec::new() };
		// repairSnapshotInterruptState: a BSP halted with IF set and every AP idle is between
		// interrupts, so stale in-service bits would block lower IRQs forever
		let aps_idle = meta["apCpus"].as_array().map(|a| a.iter().all(|c| flag(c, "halted") || flag(c, "terminated"))).unwrap_or(true);
		let idle = cpu.sys.halted && cpu.rflags & 0x200 != 0 && aps_idle;
		hw.chip.repair_after_restore(idle);
		let now = Instant::now();
		Ok(Machine { cpu, board: Board { hw, bios }, unimplemented: Vec::new(), pit_time: now, pit_frac: 0.0, start: now, total_instructions: 0, trace: std::env::var("VIBEBOX_TRACE").ok().and_then(|s| s.parse().ok()).unwrap_or(0), trace_irq: std::env::var_os("VIBEBOX_TRACE_IRQ").is_some(), executor: None })
	}

	/// Advances the PIT (and the RTC and TSC with it) to host time `now`.
	fn advance_time(&mut self, now: Instant) {
		let dt = now.saturating_duration_since(self.pit_time);
		if dt.is_zero() {
			return;
		}
		self.pit_time = now;
		let ticks_f = dt.as_secs_f64() * PIT_HZ + self.pit_frac;
		let ticks = ticks_f.floor() as i64;
		self.pit_frac = ticks_f - ticks as f64;
		self.cpu.sys.tsc = self.cpu.sys.tsc.wrapping_add(dt.as_nanos() as u64 * 3);
		if ticks <= 0 {
			return;
		}
		let chip = &mut self.board.hw.chip;
		// fire channel 0 once per elapsed period, at most a few times per call so a stalled
		// host does not queue a burst the guest can only see as one IRQ anyway
		let mut left = ticks;
		let mut fired = 0;
		while left > 0 {
			let step = left.min(chip.pit.ticks_to_fire());
			left -= step;
			if chip.pit.tick(step) {
				chip.raise_irq(0);
				chip.tick_rtc();
				fired += 1;
				if fired >= 4 {
					// drop the rest of the backlog
					let rest = left % chip.pit.ticks_to_fire().max(1);
					chip.pit.tick(rest);
					break;
				}
			}
		}
	}

	fn deliver_irq(&mut self) -> bool {
		if !self.cpu.interruptible() || !self.board.hw.chip.has_pending_irq() {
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

	/// Runs up to `n` instructions (or until the CPU halts with nothing to wake it), through
	/// the installed block executor when there is one.
	fn run_slice(&mut self, n: u64) -> u64 {
		match self.executor.take() {
			Some(mut ex) => {
				let done = self.run_slice_with(n, |cpu, board, max| ex.execute(cpu, board, max));
				self.executor = Some(ex);
				done
			}
			None => self.run_slice_with(n, |_, _, _| None),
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
		let mut done = 0;
		while done < n {
			if self.cpu.sys.halted {
				if !self.deliver_irq() {
					break;
				}
			} else if self.cpu.interruptible() {
				self.deliver_irq();
			}
			if self.trace > 0 {
				self.trace -= 1;
				let d = self.cpu.describe(&mut self.board);
				let g = &self.cpu.gpr;
				eprintln!("{} ax={:04X} bx={:04X} cx={:04X} dx={:04X} si={:04X} di={:04X} bp={:04X} sp={:04X} ds={:04X} es={:04X} ss={:04X} fl={:04X}", d, g[0] as u16, g[3] as u16, g[1] as u16, g[2] as u16, g[6] as u16, g[7] as u16, g[5] as u16, g[4] as u16, self.cpu.seg[DS].selector, self.cpu.seg[ES].selector, self.cpu.seg[SS].selector, self.cpu.rflags as u16);
			}
			if self.trace == 0 {
				let max = n - done;
				if let Some(k) = block(&mut self.cpu, &mut self.board, max) {
					debug_assert!(k >= 1 && k <= max, "block retired {} of {}", k, max);
					done += k.clamp(1, max);
					if self.board.hw.reset_requested || self.cpu.sys.exit == Some(vibe_cpu::system::Exit::Reset) {
						break;
					}
					continue;
				}
			}
			if !self.cpu.run_step(&mut self.board) {
				if let Some(u) = self.cpu.sys.unimplemented.take() {
					if !self.unimplemented.contains(&u) {
						self.unimplemented.push(u);
					}
				}
			}
			done += 1;
			if self.board.hw.reset_requested || self.cpu.sys.exit == Some(vibe_cpu::system::Exit::Reset) {
				break;
			}
		}
		self.total_instructions += done;
		done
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
			if self.cpu.sys.halted && !(self.cpu.interruptible() && self.board.hw.chip.has_pending_irq()) {
				// sleep to the next PIT interrupt or the deadline
				// wasm32 has no thread sleep: hand the rest of the slice back to the page
				#[cfg(target_arch = "wasm32")]
				break;
				#[cfg(not(target_arch = "wasm32"))]
				{
					let ticks = self.board.hw.chip.pit.ticks_to_fire() as f64 - self.pit_frac;
					let wake = now + Duration::from_secs_f64((ticks / PIT_HZ).max(0.0));
					let until = wake.min(deadline);
					if until > now {
						std::thread::sleep(until - now);
					}
					continue;
				}
			}
			instr += self.run_slice(4096);
			if self.board.hw.reset_requested {
				break;
			}
		}
		RunStats { instructions: instr, halted: self.cpu.sys.halted, elapsed: t0.elapsed() }
	}

	/// Runs in real time until `deadline` or `max` instructions, whichever comes first, and
	/// returns as soon as the guest halts with nothing pending instead of sleeping. This is the
	/// slice a browser frame runs (vibe-wasm), where the host cannot block.
	pub fn run_frame(&mut self, max: u64, deadline: Instant) -> RunStats {
		let t0 = Instant::now();
		let mut instr = 0;
		while instr < max {
			let now = Instant::now();
			self.advance_time(now);
			if now >= deadline {
				break;
			}
			if self.cpu.sys.halted && !(self.cpu.interruptible() && self.board.hw.chip.has_pending_irq()) {
				break;
			}
			instr += self.run_slice((max - instr).min(4096));
			if self.board.hw.reset_requested {
				break;
			}
		}
		RunStats { instructions: instr, halted: self.cpu.sys.halted, elapsed: t0.elapsed() }
	}

	/// Runs a fixed number of instructions on virtual time (one PIT clock per 1000 guest
	/// instructions plus warps across HLT), for headless captures and benchmarks.
	pub fn run_instructions(&mut self, n: u64) -> RunStats {
		let t0 = Instant::now();
		let mut done = 0;
		while done < n {
			let k = self.run_slice((n - done).min(4096));
			done += k;
			let pit_ticks = (k / 1000).max(1) as i64;
			let chip = &mut self.board.hw.chip;
			if chip.pit.tick(pit_ticks) {
				chip.raise_irq(0);
				chip.tick_rtc();
			}
			if self.cpu.sys.halted && !(self.cpu.interruptible() && chip.has_pending_irq()) {
				// warp to the next timer interrupt
				let t = chip.pit.ticks_to_fire();
				if chip.pit.tick(t) {
					chip.raise_irq(0);
					chip.tick_rtc();
				}
				done += 1;
			}
			if self.board.hw.reset_requested {
				break;
			}
		}
		RunStats { instructions: done, halted: self.cpu.sys.halted, elapsed: t0.elapsed() }
	}

	/// Renders the visible screen (SVGA when its DISPI mode is enabled, else VGA) into `out`
	/// as R, G, B, A bytes per pixel; returns (width, height).
	pub fn render(&mut self, out: &mut Vec<u32>) -> (u32, u32) {
		let hw = &mut self.board.hw;
		if hw.svga.is_enabled() {
			if hw.vga.dac_dirty && hw.svga.bpp == 8 {
				hw.svga.load_vga_dac(&hw.vga.dac);
				hw.vga.dac_dirty = false;
			}
			return hw.svga.render(out);
		}
		let ms = self.start.elapsed().as_secs_f64() * 1000.0;
		hw.vga.render(&hw.ram, ms, out)
	}

	/// A scancode byte (set 1, with 0xE0 prefixes as separate bytes) from the host keyboard.
	pub fn key(&mut self, scancode: u8) {
		self.board.hw.chip.push_scancode(scancode);
		self.cpu.sys.halted = false;
	}

	/// Relative PS/2 mouse motion (dx right, dy down in host terms) and buttons (bit 0 left,
	/// bit 1 right, bit 2 middle).
	pub fn mouse(&mut self, dx: i32, dy: i32, buttons: u8) {
		self.board.hw.chip.push_mouse(dx, -dy, buttons);
	}

	/// The 80x25 (or current size) text screen as lines, for tests and logs.
	pub fn text_screen(&self) -> String {
		let hw = &self.board.hw;
		let (cols, rows) = (hw.vga.text_cols as usize, hw.vga.text_rows as usize);
		let mut s = String::new();
		for r in 0..rows {
			let mut line = String::new();
			for c in 0..cols {
				let ch = hw.ram[0xB8000 + (r * cols + c) * 2];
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
