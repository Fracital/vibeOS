//! PCI configuration space bus (src/dos/pci.ts): CONFIG_ADDRESS at 0xCF8, CONFIG_DATA at
//! 0xCFC-0xCFF, the read-only identity bytes and BAR sizing (write all ones, read the mask).
//! Config space bytes come from the snapshot; BAR sizes are fixed per device, as in pci.ts.

use serde_json::Value;

use crate::snapshot::{b64, num};

#[derive(Clone, Debug)]
pub struct Bar {
	pub off: u8,
	pub mask: u32,
	pub flags: u32,
	pub probing: bool,
}

#[derive(Clone, Debug)]
pub struct PciDevice {
	pub bus: u8,
	pub slot: u8,
	pub func: u8,
	pub config: [u8; 256],
	pub bars: Vec<Bar>,
}

/// Default PCI I/O bases and IRQ for Intel ICH AC97 (8086:2415) at slot 00:06.0.
pub const AC97_DEFAULT_NAM_BASE: u16 = 0xC500;
pub const AC97_DEFAULT_NABM_BASE: u16 = 0xC600;
pub const AC97_DEFAULT_IRQ: u8 = 11;

/// Declared QEMU/VirtIO subsystem vendor and device IDs for PIIX3 UHCI (00:01.2, 8086:7020).
pub const UHCI_SUBSYSTEM_VENDOR_ID: u16 = 0x1AF4;
pub const UHCI_SUBSYSTEM_ID: u16 = 0x1100;

/// BAR layout of the devices pci.ts creates: (slot, func, [(bar index, size, io, prefetchable)]).
fn bar_layout(slot: u8, func: u8, vendor: u16, device: u16, vram: u32) -> Vec<(u8, u32, bool, bool)> {
	match (slot, func) {
		(1, 1) => vec![(4, 16, true, false)],
		(1, 2) => vec![(4, 0x20, true, false)],
		(2, 0) => vec![(0, vram, false, true), (2, 0x1000, false, false)],
		(3, 0) => {
			if (vendor, device) == (crate::e1000::VENDOR_ID, crate::e1000::DEVICE_ID) {
				vec![(0, crate::e1000::MMIO_SIZE, false, false), (1, crate::e1000::IO_SIZE as u32, true, false)]
			} else {
				vec![(0, crate::ne2000::IO_SIZE as u32, true, false)]
			}
		}
		(4, 0) => vec![(5, crate::ahci::MMIO_SIZE, false, false)],
		(5, 0) => vec![(0, crate::vbox_vmmdev::IO_SIZE as u32, true, false), (1, crate::vbox_vmmdev::MMIO_SIZE, false, false)],
		(6, 0) => {
			if (vendor, device) == (crate::ac97::VENDOR_ID, crate::ac97::DEVICE_ID) {
				vec![
					(0, crate::ac97::NAM_IO_SIZE as u32, true, false),
					(1, crate::ac97::NABM_IO_SIZE as u32, true, false),
				]
			} else {
				vec![]
			}
		}
		(9, 0) => {
			if (vendor, device) == (crate::dc21x4::VENDOR_ID, crate::dc21x4::DEVICE_ID) {
				vec![(0, crate::dc21x4::IO_SIZE as u32, true, false)]
			} else {
				vec![]
			}
		}
		_ => vec![],
	}
}

fn read_only(off: usize) -> bool {
	off <= 3 || (0x08..=0x0B).contains(&off) || off == 0x0E || (0x2C..=0x2F).contains(&off) || off == 0x3D
}

impl PciDevice {
	fn u32_at(&self, off: usize) -> u32 {
		u32::from_le_bytes(self.config[off..off + 4].try_into().unwrap())
	}

	fn bar(&self, off: u8) -> Option<&Bar> {
		self.bars.iter().find(|b| b.off == off)
	}

	pub fn read8(&self, off: u8) -> u8 {
		if let Some(b) = self.bar(off & 0xFC) {
			if b.probing {
				return ((b.mask | b.flags) >> ((off & 3) * 8)) as u8;
			}
		}
		self.config[off as usize]
	}

	/// Writes one byte; returns a relocated BAR (offset, new base) if a BAR moved.
	pub fn write8(&mut self, off: u8, v: u8) -> Option<(u8, u32)> {
		let o = off as usize;
		if read_only(o) {
			return None;
		}
		if (0x10..0x28).contains(&o) {
			let bo = off & 0xFC;
			self.bar(bo)?;
			let cur = self.u32_at(bo as usize);
			let sh = (off & 3) * 8;
			let next = (cur & !(0xFF << sh)) | ((v as u32) << sh);
			return self.write32(bo, next);
		}
		self.config[o] = v;
		None
	}

	pub fn write32(&mut self, off: u8, v: u32) -> Option<(u8, u32)> {
		let off = off & 0xFC;
		let o = off as usize;
		if (0x10..0x28).contains(&o) {
			let idx = self.bars.iter().position(|b| b.off == off)?;
			let b = &mut self.bars[idx];
			if v == 0xFFFF_FFFF || v & b.mask == b.mask {
				b.probing = true;
				return None;
			}
			b.probing = false;
			let aligned = v & b.mask;
			let enc = aligned | b.flags;
			self.config[o..o + 4].copy_from_slice(&enc.to_le_bytes());
			return Some((off, aligned));
		}
		for i in 0..4 {
			if !read_only(o + i) {
				self.config[o + i] = (v >> (i * 8)) as u8;
			}
		}
		None
	}

	/// Current base of the BAR at `off`.
	pub fn bar_base(&self, off: u8) -> Option<u32> {
		let b = self.bar(off)?;
		Some(self.u32_at(off as usize) & b.mask)
	}

	pub fn vendor_device(&self) -> (u16, u16) {
		let vendor = u16::from_le_bytes([self.config[0], self.config[1]]);
		let device = u16::from_le_bytes([self.config[2], self.config[3]]);
		(vendor, device)
	}
}

pub struct PciBus {
	pub config_address: u32,
	pub devices: Vec<PciDevice>,
	/// BARs the guest moved since the machine last looked: (slot, func, bar offset, base).
	pub relocated: Vec<(u8, u8, u8, u32)>,
}

impl PciBus {
	pub fn new() -> PciBus {
		PciBus { config_address: 0, devices: Vec::new(), relocated: Vec::new() }
	}

	fn push_device_spec(
		&mut self,
		slot: u8,
		func: u8,
		vendor: u16,
		device: u16,
		revision: u8,
		class_code: u8,
		subclass: u8,
		prog_if: u8,
		header_type: u8,
		command: u16,
		status: u16,
		subsys_vendor: u16,
		subsys_id: u16,
		irq_line: u8,
		irq_pin: u8,
		bar_defs: &[(u8, u32, u32, bool, bool)],
	) -> &mut PciDevice {
		let mut config = [0u8; 256];
		config[0..2].copy_from_slice(&vendor.to_le_bytes());
		config[2..4].copy_from_slice(&device.to_le_bytes());
		config[4..6].copy_from_slice(&command.to_le_bytes());
		config[6..8].copy_from_slice(&status.to_le_bytes());
		config[0x08] = revision;
		config[0x09] = prog_if;
		config[0x0A] = subclass;
		config[0x0B] = class_code;
		config[0x0E] = header_type;
		config[0x2C..0x2E].copy_from_slice(&subsys_vendor.to_le_bytes());
		config[0x2E..0x30].copy_from_slice(&subsys_id.to_le_bytes());
		config[0x3C] = irq_line;
		config[0x3D] = irq_pin;
		let mut bars = Vec::with_capacity(bar_defs.len());
		for &(idx, base, size, is_io, prefetchable) in bar_defs {
			let off = 0x10 + idx * 4;
			let mask = !(size - 1);
			let flags = if is_io { 1 } else if prefetchable { 8 } else { 0 };
			let enc = (base & mask) | flags;
			config[off as usize..off as usize + 4].copy_from_slice(&enc.to_le_bytes());
			bars.push(Bar { off, mask, flags, probing: false });
		}
		self.devices.push(PciDevice { bus: 0, slot, func, config, bars });
		self.devices.last_mut().unwrap()
	}

	/// Populates standard vibeDOS PCI devices matching `src/dos/pci.ts` slot conventions:
	/// i440FX host bridge (00:00.0), PIIX3 ISA (00:01.0), PIIX3 IDE (00:01.1), PIIX3 UHCI
	/// (00:01.2), Bochs/QEMU SVGA (00:02.0), optional E1000 or RTL8029 NIC (00:03.0),
	/// optional ICH9 AHCI (00:04.0), and optional VirtualBox VMMDev (00:05.0).
	pub fn populate_standard_devices(
		&mut self,
		vram_bytes: u32,
		enable_e1000: bool,
		enable_ahci: bool,
		enable_vmmdev: bool,
	) {
		self.devices.clear();
		let bar_vram = vram_bytes.max(16 << 20).min(crate::svga::MAX_FLAT_VRAM_NATIVE as u32).next_power_of_two();
		// 00:00.0: Intel 82441FX (i440FX) Host Bridge
		self.push_device_spec(0, 0, 0x8086, 0x1237, 0x02, 0x06, 0x00, 0x00, 0x00, 0x0006, 0x0200, 0x8086, 0x1237, 0, 0, &[]);
		// 00:01.0: Intel 82371SB (PIIX3) ISA Bridge (multi-function)
		self.push_device_spec(1, 0, 0x8086, 0x7000, 0x00, 0x06, 0x01, 0x00, 0x80, 0x0007, 0x0200, 0x8086, 0x7000, 0, 0, &[]);
		// 00:01.1: Intel 82371SB (PIIX3) IDE Controller (BMIDE at BAR4 0xC000)
		// Match QEMU subsystem ID 0x1AF4:0x1100 so Win2k matches PCI\VEN_8086&DEV_7010&SUBSYS_11001AF4&REV_00.
		let ide = self.push_device_spec(1, 1, 0x8086, 0x7010, 0x00, 0x01, 0x01, 0x80, 0x00, 0x0001, 0x0280, 0x1AF4, 0x1100, 0, 0, &[(4, 0xC000, 16, true, false)]);
		// PIIX3 IDETIM (0x40 primary, 0x42 secondary): set bit 15 (0x8000 IDE Decode Enable)
		// on primary (ide.rs wires primary only) so Win2k intelide.sys/pciidex.sys enumerates disk instead of STOP 0x7B.
		ide.config[0x40..0x44].copy_from_slice(&[0x00, 0x80, 0x00, 0x00]);
		// 00:01.2: Intel 82371SB (PIIX3) USB 1.1 UHCI Controller (BAR4 0xC200, IRQ 10)
		let uhci = self.push_device_spec(
			1,
			2,
			0x8086,
			0x7020,
			0x01,
			0x0C,
			0x03,
			0x00,
			0x00,
			0x0005,
			0x0280,
			UHCI_SUBSYSTEM_VENDOR_ID,
			UHCI_SUBSYSTEM_ID,
			10,
			4,
			&[(4, crate::usb_tablet::IO_BASE as u32, crate::usb_tablet::IO_SIZE as u32, true, false)],
		);
		uhci.config[0x60] = 0x10; // SBRN: USB 1.0/1.1 release number
		uhci.config[0xC0] = 0x00; // LEGSUP low
		uhci.config[0xC1] = 0x20; // LEGSUP high: PIRQD enabled, legacy SMI off
		// 00:02.0: Bochs/QEMU VBE VGA adapter (BAR0 LFB, BAR2 MMIO)
		self.push_device_spec(
			2,
			0,
			0x1234,
			0x1111,
			0x02,
			0x03,
			0x00,
			0x00,
			0x00,
			0x0003,
			0x0000,
			0x1AF4,
			0x1100,
			0,
			0,
			&[
				(0, crate::svga::LFB_BASE_DEFAULT, bar_vram, false, true),
				(2, crate::svga::MMIO_BASE_DEFAULT, crate::svga::MMIO_SIZE, false, false),
			],
		);
		// 00:03.0: Intel 82540EM (E1000) or Realtek RTL8029AS (NE2000 PCI) Ethernet NIC
		if enable_e1000 {
			self.push_device_spec(
				3,
				0,
				crate::e1000::VENDOR_ID,
				crate::e1000::DEVICE_ID,
				crate::e1000::REVISION_ID,
				0x02,
				0x00,
				0x00,
				0x00,
				0x0007,
				0x0200,
				crate::e1000::SUBSYSTEM_VENDOR_ID,
				crate::e1000::SUBSYSTEM_ID,
				crate::e1000::DEFAULT_IRQ,
				1,
				&[
					(0, crate::e1000::DEFAULT_MMIO_BASE, crate::e1000::MMIO_SIZE, false, false),
					(1, crate::e1000::DEFAULT_IO_BASE as u32, crate::e1000::IO_SIZE as u32, true, false),
				],
			);
		} else {
			self.push_device_spec(
				3,
				0,
				0x10EC,
				0x8029,
				0x00,
				0x02,
				0x00,
				0x00,
				0x00,
				0x0001,
				0x0200,
				0x1AF4,
				0x1100,
				crate::ne2000::DEFAULT_IRQ,
				1,
				&[(0, crate::ne2000::PCI_IO_BASE as u32, crate::ne2000::IO_SIZE as u32, true, false)],
			);
		}
		// 00:04.0: Intel ICH9 AHCI 1.2 SATA Controller
		if enable_ahci {
			self.push_device_spec(
				4,
				0,
				crate::ahci::VENDOR_ID,
				crate::ahci::DEVICE_ID,
				0x02,
				0x01,
				0x06,
				0x01,
				0x00,
				0x0007,
				0x0200,
				crate::ahci::VENDOR_ID,
				crate::ahci::DEVICE_ID,
				crate::ahci::DEFAULT_IRQ,
				1,
				&[(5, crate::ahci::DEFAULT_MMIO_BASE, crate::ahci::MMIO_SIZE, false, false)],
			);
		}
		// 00:05.0: VirtualBox VMMDev (0x80EE:0xCAFE)
		if enable_vmmdev {
			self.push_device_spec(
				5,
				0,
				crate::vbox_vmmdev::VENDOR_ID,
				crate::vbox_vmmdev::DEVICE_ID,
				0x00,
				0x08,
				0x80,
				0x00,
				0x00,
				0x0007,
				0x0200,
				crate::vbox_vmmdev::VENDOR_ID,
				crate::vbox_vmmdev::DEVICE_ID,
				crate::vbox_vmmdev::DEFAULT_IRQ,
				1,
				&[
					(0, crate::vbox_vmmdev::DEFAULT_IO_BASE as u32, crate::vbox_vmmdev::IO_SIZE as u32, true, false),
					(1, crate::vbox_vmmdev::DEFAULT_MMIO_BASE, crate::vbox_vmmdev::MMIO_SIZE, false, false),
				],
			);
		}
		// 00:06.0: Intel 82801AA (ICH) AC'97 Audio Controller (8086:2415, class 0x040100, INTA#)
		self.push_device_spec(
			6,
			0,
			crate::ac97::VENDOR_ID,
			crate::ac97::DEVICE_ID,
			crate::ac97::REVISION_ID,
			((crate::ac97::CLASS_CODE >> 16) & 0xFF) as u8,
			((crate::ac97::CLASS_CODE >> 8) & 0xFF) as u8,
			(crate::ac97::CLASS_CODE & 0xFF) as u8,
			0x00,
			0x0005, // IO Space + Bus Master enable
			0x0290, // Fast back-to-back + Medium devsel + Capabilities list
			crate::ac97::SUBSYSTEM_VENDOR_ID,
			crate::ac97::SUBSYSTEM_ID,
			AC97_DEFAULT_IRQ,
			crate::ac97::INT_PIN,
			&[
				(0, AC97_DEFAULT_NAM_BASE as u32, crate::ac97::NAM_IO_SIZE as u32, true, false),
				(1, AC97_DEFAULT_NABM_BASE as u32, crate::ac97::NABM_IO_SIZE as u32, true, false),
			],
		);
	}

	pub fn import_state(&mut self, v: &Value, vram: u32) {
		self.config_address = num(v, "configAddress") as u32;
		self.devices.clear();
		if let Some(devs) = v["devices"].as_array() {
			for d in devs {
				let (bus, slot, func) = (num(d, "bus") as u8, num(d, "slot") as u8, num(d, "func") as u8);
				let mut config = [0u8; 256];
				let raw = b64(&d["config"]);
				let n = raw.len().min(256);
				config[..n].copy_from_slice(&raw[..n]);
				let probing: Vec<u64> = d["probingBars"].as_array().map(|a| a.iter().filter_map(|x| x.as_u64()).collect()).unwrap_or_default();
				let vendor = u16::from_le_bytes([config[0], config[1]]);
				let device = u16::from_le_bytes([config[2], config[3]]);
				// Re-stamp the declared UHCI subsystem ID (1AF4:1100) so older snapshots
				// carrying stale 8086:7020 bytes still match Windows XP's registry binding.
				if bus == 0 && slot == 1 && func == 2 && vendor == 0x8086 && device == 0x7020 {
					config[0x2C..0x2E].copy_from_slice(&UHCI_SUBSYSTEM_VENDOR_ID.to_le_bytes());
					config[0x2E..0x30].copy_from_slice(&UHCI_SUBSYSTEM_ID.to_le_bytes());
				}
				let bars = bar_layout(slot, func, vendor, device, vram)
					.into_iter()
					.map(|(i, size, io, pf)| {
						let off = 0x10 + i * 4;
						Bar { off, mask: !(size - 1), flags: if io { 1 } else if pf { 8 } else { 0 }, probing: probing.contains(&(off as u64)) }
					})
					.collect();
				self.devices.push(PciDevice { bus, slot, func, config, bars });
			}
		}
	}

	pub fn export_state(&self) -> Value {
		use base64::Engine;
		let devices: Vec<Value> = self
			.devices
			.iter()
			.map(|d| {
				let probing: Vec<u8> = d.bars.iter().filter(|b| b.probing).map(|b| b.off).collect();
				serde_json::json!({
					"bus": d.bus,
					"slot": d.slot,
					"func": d.func,
					"config": base64::engine::general_purpose::STANDARD.encode(d.config),
					"probingBars": probing,
				})
			})
			.collect();
		serde_json::json!({
			"configAddress": self.config_address,
			"devices": devices,
		})
	}

	pub fn device(&self, slot: u8, func: u8) -> Option<&PciDevice> {
		self.devices.iter().find(|d| d.bus == 0 && d.slot == slot && d.func == func)
	}

	/// Removes VirtualBox VMMDev (0x80EE:0xCAFE) from PCI config space so Windows guests
	/// without Guest Additions never raise "Found New Hardware: Base System Device" popups.
	pub fn remove_vmmdev(&mut self) -> bool {
		let before = self.devices.len();
		self.devices.retain(|d| d.vendor_device() != (crate::vbox_vmmdev::VENDOR_ID, crate::vbox_vmmdev::DEVICE_ID));
		self.devices.len() != before
	}

	/// Ensures Intel ICH AC'97 (8086:2415) is present at slot 00:06.0 after restoring
	/// older snapshots whose serialized PCI table predates AC'97.
	pub fn ensure_ac97(&mut self) -> bool {
		if self.devices.iter().any(|d| {
			(d.bus == 0 && d.slot == 6 && d.func == 0)
				|| d.vendor_device() == (crate::ac97::VENDOR_ID, crate::ac97::DEVICE_ID)
		}) {
			return false;
		}
		self.push_device_spec(
			6,
			0,
			crate::ac97::VENDOR_ID,
			crate::ac97::DEVICE_ID,
			crate::ac97::REVISION_ID,
			((crate::ac97::CLASS_CODE >> 16) & 0xFF) as u8,
			((crate::ac97::CLASS_CODE >> 8) & 0xFF) as u8,
			(crate::ac97::CLASS_CODE & 0xFF) as u8,
			0x00,
			0x0005, // IO Space + Bus Master enable
			0x0290, // Fast back-to-back + Medium devsel + Capabilities list
			crate::ac97::SUBSYSTEM_VENDOR_ID,
			crate::ac97::SUBSYSTEM_ID,
			AC97_DEFAULT_IRQ,
			crate::ac97::INT_PIN,
			&[
				(0, AC97_DEFAULT_NAM_BASE as u32, crate::ac97::NAM_IO_SIZE as u32, true, false),
				(1, AC97_DEFAULT_NABM_BASE as u32, crate::ac97::NABM_IO_SIZE as u32, true, false),
			],
		);
		true
	}

	/// Attaches a DEC 21041 (DC21x4, 1011:0014) PCI Ethernet controller at slot 00:09.0
	/// for unmodified Windows CE 5.00 (`dc21x4.dll`) snapshots.
	pub fn ensure_dc21x4(&mut self) -> bool {
		if self.devices.iter().any(|d| {
			(d.bus == 0 && d.slot == crate::dc21x4::PCI_SLOT && d.func == 0)
				|| d.vendor_device() == (crate::dc21x4::VENDOR_ID, crate::dc21x4::DEVICE_ID)
		}) {
			return false;
		}
		self.push_device_spec(
			crate::dc21x4::PCI_SLOT,
			0,
			crate::dc21x4::VENDOR_ID,
			crate::dc21x4::DEVICE_ID,
			crate::dc21x4::REVISION_ID,
			0x02,
			0x00,
			0x00,
			0x00,
			0x0005,
			0x0280,
			crate::dc21x4::SUBSYSTEM_VENDOR_ID,
			crate::dc21x4::SUBSYSTEM_ID,
			crate::dc21x4::DEFAULT_IRQ,
			1,
			&[(0, crate::dc21x4::DEFAULT_IO_BASE as u32, crate::dc21x4::IO_SIZE as u32, true, false)],
		);
		true
	}

	fn target(&mut self, port: u16) -> Option<(usize, u8)> {
		let a = self.config_address;
		if a & 0x8000_0000 == 0 {
			return None;
		}
		let (bus, slot, func) = (((a >> 16) & 0xFF) as u8, ((a >> 11) & 0x1F) as u8, ((a >> 8) & 7) as u8);
		let idx = self.devices.iter().position(|d| d.bus == bus && d.slot == slot && d.func == func)?;
		let off = ((a & 0xFC) as u16 + (port - 0xCFC)) as u8;
		Some((idx, off))
	}

	pub fn owns_port(port: u16) -> bool {
		(0xCF8..=0xCFF).contains(&port)
	}

	pub fn io_read(&mut self, port: u16, size: u8) -> u32 {
		if (0xCF8..=0xCFB).contains(&port) {
			let sh = (port - 0xCF8) * 8;
			return (self.config_address >> sh) & if size >= 4 { u32::MAX } else { (1u32 << (size * 8)) - 1 };
		}
		let mut v = 0u32;
		for i in 0..size {
			let b = match self.target(port + i as u16) {
				Some((d, off)) => self.devices[d].read8(off),
				None => 0xFF,
			};
			v |= (b as u32) << (i * 8);
		}
		v
	}

	pub fn io_write(&mut self, port: u16, size: u8, v: u32) {
		if (0xCF8..=0xCFB).contains(&port) {
			if size == 4 {
				self.config_address = v & 0x80FF_FFFC;
			} else {
				let sh = (port - 0xCF8) * 8;
				let m = ((1u32 << (size * 8)) - 1) << sh;
				self.config_address = ((self.config_address & !m) | ((v << sh) & m)) & 0x80FF_FFFC;
			}
			return;
		}
		if size == 4 && port == 0xCFC {
			if let Some((d, off)) = self.target(port) {
				if let Some((bo, base)) = self.devices[d].write32(off, v) {
					let dev = &self.devices[d];
					self.relocated.push((dev.slot, dev.func, bo, base));
				}
			}
			return;
		}
		for i in 0..size {
			if let Some((d, off)) = self.target(port + i as u16) {
				if let Some((bo, base)) = self.devices[d].write8(off, (v >> (i * 8)) as u8) {
					let dev = &self.devices[d];
					self.relocated.push((dev.slot, dev.func, bo, base));
				}
			}
		}
	}
}

impl Default for PciBus {
	fn default() -> Self {
		Self::new()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn ensure_ac97_attaches_after_import_without_duplicates() {
		let mut pci = PciBus::new();
		pci.import_state(&serde_json::json!({"configAddress": 0, "devices": []}), 0);
		assert!(pci.device(6, 0).is_none());
		assert!(pci.ensure_ac97());
		let dev = pci.device(6, 0).expect("AC97 should be attached at 00:06.0");
		assert_eq!(dev.vendor_device(), (crate::ac97::VENDOR_ID, crate::ac97::DEVICE_ID));
		assert!(!pci.ensure_ac97());
		assert_eq!(
			pci.devices.iter().filter(|d| d.vendor_device() == (crate::ac97::VENDOR_ID, crate::ac97::DEVICE_ID)).count(),
			1
		);
	}

	#[test]
	fn import_state_preserves_uhci_subsystem_id() {
		use base64::Engine;
		let mut cfg = [0u8; 256];
		cfg[0x00..0x02].copy_from_slice(&0x8086u16.to_le_bytes());
		cfg[0x02..0x04].copy_from_slice(&0x7020u16.to_le_bytes());
		// Stale snapshot subsystem ID 8086:7020 and BAR4 0xC201.
		cfg[0x20..0x24].copy_from_slice(&0xC201u32.to_le_bytes());
		cfg[0x2C..0x2E].copy_from_slice(&0x8086u16.to_le_bytes());
		cfg[0x2E..0x30].copy_from_slice(&0x7020u16.to_le_bytes());
		let state = serde_json::json!({
			"configAddress": 0,
			"devices": [{
				"bus": 0,
				"slot": 1,
				"func": 2,
				"config": base64::engine::general_purpose::STANDARD.encode(cfg),
				"probingBars": [],
			}],
		});
		let mut pci = PciBus::new();
		pci.import_state(&state, 0);
		let uhci = pci.device(1, 2).expect("UHCI should be present at 00:01.2");
		assert_eq!(uhci.vendor_device(), (0x8086, 0x7020));
		assert_eq!(u16::from_le_bytes([uhci.config[0x2C], uhci.config[0x2D]]), UHCI_SUBSYSTEM_VENDOR_ID);
		assert_eq!(u16::from_le_bytes([uhci.config[0x2E], uhci.config[0x2F]]), UHCI_SUBSYSTEM_ID);
		// Other imported bytes (e.g. BAR4) stay intact.
		assert_eq!(u32::from_le_bytes([uhci.config[0x20], uhci.config[0x21], uhci.config[0x22], uhci.config[0x23]]), 0xC201);
	}
}
