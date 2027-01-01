//! The device model shared by every port of a src/dos device: the `Device` trait, the
//! context a device sees while it handles an access, and `DeviceBus`, which decodes port and
//! MMIO addresses to devices the way DosMemory's registerIoPortRange and registerMmio do.
//!
//! Width rules follow memory.ts exactly, because guests depend on them: a 16-bit IN to a
//! device that has no 16-bit handler becomes two 8-bit INs on port and port + 1 (each decoded
//! again, so the high byte may land on a different device), and a 32-bit access becomes two
//! 16-bit ones. MMIO splits the same way into bytes. A device signals "no handler at this
//! width" by returning None (reads) or false (writes).

use std::cell::Cell;

use serde_json::Value;

use crate::ram::HighRamView;

thread_local! {
	static ACTIVE_HIGH_RAM: Cell<Option<HighRamView>> = const { Cell::new(None) };
}

/// Scoped RAII guard that binds `Ram::high` (`ChunkedRam`) to `PhysMem` for the duration of a
/// bus-mastering device call without changing `PhysMem`'s public struct layout.
pub(crate) struct HighRamGuard {
	prev: Option<HighRamView>,
}

impl HighRamGuard {
	#[inline]
	pub(crate) fn enter(view: Option<HighRamView>) -> HighRamGuard {
		let prev = ACTIVE_HIGH_RAM.with(|cell| cell.replace(view));
		HighRamGuard { prev }
	}
}

impl Drop for HighRamGuard {
	#[inline]
	fn drop(&mut self) {
		ACTIVE_HIGH_RAM.with(|cell| cell.set(self.prev));
	}
}

/// Device tag for shared level-triggered PCI/ACPI IRQ lines (IRQ 9 and IRQ 11).
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IrqSource {
	Other = 0,
	AcpiSci = 1,
	VmmDev = 2,
	Ac97 = 3,
	E1000 = 4,
	Ne2000 = 5,
	Ahci = 6,
	Dc21x4 = 7,
	Uhci = 8,
}

/// One interrupt request line event, in the order the device produced it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IrqEvent {
	/// memory.raiseIrq(n): the ISA line goes to the 8259 pair and pulses the I/O APIC pin.
	Raise(u8),
	/// memory.lowerIrq(n).
	Lower(u8),
	/// Source-tagged raise for shared level-triggered PCI/ACPI lines.
	RaiseFrom(IrqSource, u8),
	/// Source-tagged lower; line drops only once every asserting source lowers.
	LowerFrom(IrqSource, u8),
	/// A pulse straight on an I/O APIC input (GSI), for devices wired past the 8259.
	Gsi(u8),
}

/// Interrupt lines asserted during one access, for the machine to route after it returns.
#[derive(Default, Debug)]
pub struct IrqSink {
	pub events: Vec<IrqEvent>,
}

impl IrqSink {
	pub fn raise(&mut self, irq: u8) {
		self.events.push(IrqEvent::Raise(irq));
	}
	pub fn lower(&mut self, irq: u8) {
		self.events.push(IrqEvent::Lower(irq));
	}
	pub fn raise_from(&mut self, src: IrqSource, irq: u8) {
		self.events.push(IrqEvent::RaiseFrom(src, irq));
	}
	pub fn lower_from(&mut self, src: IrqSource, irq: u8) {
		self.events.push(IrqEvent::LowerFrom(src, irq));
	}
	pub fn gsi(&mut self, gsi: u8) {
		self.events.push(IrqEvent::Gsi(gsi));
	}
}

/// Guest physical memory as a bus-mastering device sees it (readPhys8 / writePhys8 in TS):
/// plain RAM, reads past the end return 0xFF and writes past the end are dropped.
pub struct PhysMem<'a> {
	pub ram: &'a mut [u8],
}

impl PhysMem<'_> {
	#[inline]
	pub fn r8(&self, a: u32) -> u8 {
		if let Some(&b) = self.ram.get(a as usize) {
			return b;
		}
		ACTIVE_HIGH_RAM.with(|cell| {
			if let Some(view) = cell.get() {
				let mut b = [0u8; 1];
				// SAFETY: `HighRamGuard` outlives this call and `view` is disjoint from `self.ram`.
				if unsafe { view.read(a as u64, &mut b) } {
					return b[0];
				}
			}
			0xFF
		})
	}
	#[inline]
	pub fn w8(&mut self, a: u32, v: u8) {
		if let Some(b) = self.ram.get_mut(a as usize) {
			*b = v;
			return;
		}
		ACTIVE_HIGH_RAM.with(|cell| {
			if let Some(view) = cell.get() {
				// SAFETY: `HighRamGuard` outlives this call and `view` is disjoint from `self.ram`.
				let _ = unsafe { view.write(a as u64, &[v]) };
			}
		});
	}
	pub fn r16(&self, a: u32) -> u16 {
		self.r8(a) as u16 | (self.r8(a.wrapping_add(1)) as u16) << 8
	}
	pub fn r32(&self, a: u32) -> u32 {
		self.r16(a) as u32 | (self.r16(a.wrapping_add(2)) as u32) << 16
	}
	pub fn w16(&mut self, a: u32, v: u16) {
		self.w8(a, v as u8);
		self.w8(a.wrapping_add(1), (v >> 8) as u8);
	}
	pub fn w32(&mut self, a: u32, v: u32) {
		self.w16(a, v as u16);
		self.w16(a.wrapping_add(2), (v >> 16) as u16);
	}
	pub fn read(&self, a: u32, buf: &mut [u8]) {
		let s = a as usize;
		if let Some(end) = s.checked_add(buf.len()) {
			if end <= self.ram.len() {
				buf.copy_from_slice(&self.ram[s..end]);
				return;
			}
		}
		let ok = ACTIVE_HIGH_RAM.with(|cell| {
			if let Some(view) = cell.get() {
				// SAFETY: `HighRamGuard` outlives this call and `view` is disjoint from `self.ram`.
				return unsafe { view.read(a as u64, buf) };
			}
			false
		});
		if ok {
			return;
		}
		for (i, b) in buf.iter_mut().enumerate() {
			*b = self.r8(a.wrapping_add(i as u32));
		}
	}
	pub fn write(&mut self, a: u32, data: &[u8]) {
		let s = a as usize;
		if let Some(end) = s.checked_add(data.len()) {
			if end <= self.ram.len() {
				self.ram[s..end].copy_from_slice(data);
				return;
			}
		}
		let ok = ACTIVE_HIGH_RAM.with(|cell| {
			if let Some(view) = cell.get() {
				// SAFETY: `HighRamGuard` outlives this call and `view` is disjoint from `self.ram`.
				return unsafe { view.write(a as u64, data) };
			}
			false
		});
		if ok {
			return;
		}
		for (i, b) in data.iter().enumerate() {
			self.w8(a.wrapping_add(i as u32), *b);
		}
	}
}

/// What a device may touch while it handles an access or a tick.
pub struct DevCtx<'a> {
	pub mem: PhysMem<'a>,
	pub irq: &'a mut IrqSink,
	/// The 8237 pair, for ISA DMA devices (Sound Blaster, floppy).
	pub dma: Option<&'a mut crate::dma::DualDma>,
	/// Guest time in nanoseconds since machine start.
	pub now_ns: u64,
}

/// A port of one src/dos device. Every method has a default that does nothing, so a device
/// implements only what the TS class has (an IoPortHandler without in16 keeps the default
/// None here and the bus splits the access).
pub trait Device: AsAny {
	/// Short stable name, also the key of its state in machine dumps.
	fn name(&self) -> &'static str;

	/// Port ranges the device decodes, inclusive, in registration order.
	fn ports(&self) -> Vec<(u16, u16)> {
		Vec::new()
	}

	/// MMIO regions (base, size) the device decodes.
	fn mmio(&self) -> Vec<(u64, u64)> {
		Vec::new()
	}

	/// IN of `size` (1, 2 or 4) bytes. None: no handler at this width.
	fn port_in(&mut self, _ctx: &mut DevCtx, _port: u16, _size: u8) -> Option<u32> {
		None
	}

	/// OUT of `size` bytes. False: no handler at this width.
	fn port_out(&mut self, _ctx: &mut DevCtx, _port: u16, _size: u8, _value: u32) -> bool {
		false
	}

	/// MMIO read at `offset` into the region `region` (index into `mmio()`). None at width
	/// 2 or 4 splits the access into bytes; None at width 1 reads 0xFF.
	fn read(&mut self, _ctx: &mut DevCtx, _region: usize, _offset: u64, _size: u8) -> Option<u32> {
		None
	}

	fn write(&mut self, _ctx: &mut DevCtx, _region: usize, _offset: u64, _size: u8, _value: u32) -> bool {
		false
	}

	/// Advances device time to `ctx.now_ns` (timers, sample clocks, delayed interrupts).
	fn tick(&mut self, _ctx: &mut DevCtx) {}

	/// The TS exportState() shape, so states compare field by field and VDS1 metadata loads.
	fn export_state(&self) -> Value {
		Value::Null
	}

	fn import_state(&mut self, _v: &Value) {}

	/// True when the decode map (ports() or mmio()) changed, for example a PCI BAR moved.
	fn take_remap(&mut self) -> bool {
		false
	}
}

/// Downcasting for the machine, which feeds host input to concrete devices
/// (`bus.get::<UsbTablet>()`).
pub trait AsAny {
	fn as_any(&self) -> &dyn std::any::Any;
	fn as_any_mut(&mut self) -> &mut dyn std::any::Any;
}

impl<T: std::any::Any> AsAny for T {
	fn as_any(&self) -> &dyn std::any::Any {
		self
	}
	fn as_any_mut(&mut self) -> &mut dyn std::any::Any {
		self
	}
}

const NO_DEV: u16 = u16::MAX;

struct Region {
	base: u64,
	end: u64,
	dev: u16,
	index: usize,
}

/// Port and MMIO decode for a set of devices. Earlier registrations win on overlap, as in
/// DosMemory.findIoHandler.
pub struct DeviceBus {
	pub devices: Vec<Box<dyn Device>>,
	port_map: Vec<u16>,
	regions: Vec<Region>,
}

impl Default for DeviceBus {
	fn default() -> Self {
		Self::new()
	}
}

impl DeviceBus {
	pub fn new() -> DeviceBus {
		DeviceBus { devices: Vec::new(), port_map: vec![NO_DEV; 0x10000], regions: Vec::new() }
	}

	pub fn add(&mut self, dev: Box<dyn Device>) -> usize {
		self.devices.push(dev);
		self.remap();
		self.devices.len() - 1
	}

	/// Rebuilds the decode tables from every device's ports() and mmio().
	pub fn remap(&mut self) {
		self.port_map.fill(NO_DEV);
		self.regions.clear();
		for (i, d) in self.devices.iter().enumerate() {
			for (s, e) in d.ports() {
				for p in s..=e {
					if self.port_map[p as usize] == NO_DEV {
						self.port_map[p as usize] = i as u16;
					}
				}
			}
			for (index, (base, size)) in d.mmio().into_iter().enumerate() {
				self.regions.push(Region { base, end: base + size, dev: i as u16, index });
			}
		}
	}

	/// Remaps if any device reported a decode change.
	pub fn check_remap(&mut self) {
		let mut any = false;
		for d in self.devices.iter_mut() {
			any |= d.take_remap();
		}
		if any {
			self.remap();
		}
	}

	pub fn owns_port(&self, port: u16) -> bool {
		self.port_map[port as usize] != NO_DEV
	}

	/// The first device of concrete type T.
	pub fn get<T: 'static>(&mut self) -> Option<&mut T> {
		// (**d): Box<dyn Device> is itself Any, so a plain d.as_any_mut() would downcast the box
		self.devices.iter_mut().find_map(|d| (**d).as_any_mut().downcast_mut::<T>())
	}

	pub fn get_ref<T: 'static>(&self) -> Option<&T> {
		self.devices.iter().find_map(|d| (**d).as_any().downcast_ref::<T>())
	}

	fn dev_at(&self, port: u16) -> Option<usize> {
		let d = self.port_map[port as usize];
		if d == NO_DEV { None } else { Some(d as usize) }
	}

	/// memory.ts in8: a decoded port without an 8-bit handler, or no device, reads 0xFF.
	pub fn in8(&mut self, ctx: &mut DevCtx, port: u16) -> Option<u8> {
		let d = self.dev_at(port)?;
		Some(self.devices[d].port_in(ctx, port, 1).map(|v| v as u8).unwrap_or(0xFF))
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) -> bool {
		let Some(d) = self.dev_at(port) else { return false };
		self.devices[d].port_out(ctx, port, 1, v as u32);
		true
	}

	/// A 16 or 32-bit IN to a port this bus decodes at that width; None means the caller
	/// splits it (memory.ts in16 falls back to two in8 through the whole port decode).
	pub fn in_wide(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		let d = self.dev_at(port)?;
		let mask = if size == 2 { 0xFFFF } else { 0xFFFF_FFFF };
		self.devices[d].port_in(ctx, port, size).map(|v| v & mask)
	}

	pub fn out_wide(&mut self, ctx: &mut DevCtx, port: u16, size: u8, v: u32) -> bool {
		let Some(d) = self.dev_at(port) else { return false };
		self.devices[d].port_out(ctx, port, size, v)
	}

	fn region_at(&self, addr: u64) -> Option<&Region> {
		self.regions.iter().find(|r| addr >= r.base && addr < r.end)
	}

	pub fn owns_addr(&self, addr: u64) -> bool {
		self.region_at(addr).is_some()
	}

	/// memory.ts read8/16/32 on an MMIO region. A byte read in a region always answers
	/// (0xFF without a handler); a wide read answers only when it fits the region and the
	/// device has a handler at that width. None: the caller splits it into byte reads, each
	/// decoded again, with RAM behind bytes that fall outside every region.
	pub fn mmio_read(&mut self, ctx: &mut DevCtx, addr: u64, size: u8) -> Option<u32> {
		let (dev, index, base, end) = {
			let r = self.region_at(addr)?;
			(r.dev as usize, r.index, r.base, r.end)
		};
		if size == 1 {
			return Some(self.devices[dev].read(ctx, index, addr - base, 1).unwrap_or(0xFF) & 0xFF);
		}
		if addr + size as u64 > end {
			return None;
		}
		self.devices[dev].read(ctx, index, addr - base, size).map(|v| if size == 2 { v & 0xFFFF } else { v })
	}

	/// The write side of mmio_read: false means not taken whole (split it, or plain RAM).
	pub fn mmio_write(&mut self, ctx: &mut DevCtx, addr: u64, size: u8, v: u32) -> bool {
		let (dev, index, base, end) = match self.region_at(addr) {
			Some(r) => (r.dev as usize, r.index, r.base, r.end),
			None => return false,
		};
		if size == 1 {
			self.devices[dev].write(ctx, index, addr - base, 1, v & 0xFF);
			return true;
		}
		addr + size as u64 <= end && self.devices[dev].write(ctx, index, addr - base, size, v)
	}

	pub fn tick(&mut self, ctx: &mut DevCtx) {
		for d in self.devices.iter_mut() {
			d.tick(ctx);
		}
	}

	/// Every device's exportState, keyed by name.
	pub fn export_state(&self) -> Value {
		let mut m = serde_json::Map::new();
		for d in &self.devices {
			m.insert(d.name().to_string(), d.export_state());
		}
		Value::Object(m)
	}
}

/// Splits a wide access for a device whose TS class has only in8/out8 handlers, when the
/// device wants to answer the whole width itself (rare: most return None and let the bus split).
pub fn split_in(size: u8, port: u16, mut f: impl FnMut(u16) -> u8) -> u32 {
	let mut v = 0;
	for i in 0..size as u16 {
		v |= (f(port.wrapping_add(i)) as u32) << (i * 8);
	}
	v
}

/// JSON helpers for export_state: TS numbers are f64, so integers go out as plain numbers.
pub fn jbytes(b: &[u8]) -> Value {
	Value::Array(b.iter().map(|x| Value::from(*x)).collect())
}

pub fn jwords(b: &[u16]) -> Value {
	Value::Array(b.iter().map(|x| Value::from(*x)).collect())
}

pub fn jdwords(b: &[u32]) -> Value {
	Value::Array(b.iter().map(|x| Value::from(*x)).collect())
}
