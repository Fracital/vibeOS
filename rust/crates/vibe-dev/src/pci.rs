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

/// BAR layout of the devices pci.ts creates: (slot, func, [(bar index, size, io, prefetchable)]).
fn bar_layout(slot: u8, func: u8, vram: u32) -> Vec<(u8, u32, bool, bool)> {
	match (slot, func) {
		(1, 1) => vec![(4, 16, true, false)],
		(1, 2) => vec![(4, 0x20, true, false)],
		(2, 0) => vec![(0, vram, false, true), (2, 0x1000, false, false)],
		(3, 0) => vec![(0, 0x20, true, false)],
		(4, 0) => vec![(5, 0x1000, false, false)],
		(5, 0) => vec![(0, 32, true, false), (1, 0x1000, false, false)],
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
				let bars = bar_layout(slot, func, vram)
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
