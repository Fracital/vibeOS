//! The dual Intel 8237A DMA controller of src/dos/dma.ts: master on ports 0x00-0x0F (8-bit
//! channels 0-3), slave on 0xC0-0xDF at even ports (16-bit channels 4-7), page registers on
//! 0x81-0x8F.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, PhysMem};
use crate::snapshot::{flag, num};

pub const TRANSFER_VERIFY: u8 = 0;
pub const TRANSFER_WRITE: u8 = 1;
pub const TRANSFER_READ: u8 = 2;
pub const MODE_SINGLE: u8 = 1;
pub const MODE_CASCADE: u8 = 3;

#[derive(Clone, Debug)]
pub struct DmaChannel {
	pub channel: u8,
	pub is16: bool,
	pub base_addr: u16,
	pub current_addr: u16,
	pub base_count: u16,
	pub current_count: u16,
	pub page: u8,
	pub masked: bool,
	pub request: bool,
	pub transfer_type: u8,
	pub auto_init: bool,
	pub decrement: bool,
	pub mode: u8,
	pub tc_reached: bool,
}

impl DmaChannel {
	fn new(channel: u8) -> DmaChannel {
		DmaChannel {
			channel,
			is16: channel >= 4,
			base_addr: 0,
			current_addr: 0,
			base_count: 0,
			current_count: 0,
			page: 0,
			masked: true,
			request: false,
			transfer_type: TRANSFER_VERIFY,
			auto_init: false,
			decrement: false,
			mode: if channel == 4 { MODE_CASCADE } else { MODE_SINGLE },
			tc_reached: false,
		}
	}

	fn export(&self) -> Value {
		json!({
			"channel": self.channel,
			"is16Bit": self.is16,
			"baseAddr": self.base_addr,
			"currentAddr": self.current_addr,
			"baseCount": self.base_count,
			"currentCount": self.current_count,
			"page": self.page,
			"masked": self.masked,
			"request": self.request,
			"transferType": self.transfer_type,
			"autoInit": self.auto_init,
			"decrement": self.decrement,
			"mode": self.mode,
			"tcReached": self.tc_reached,
		})
	}

	fn import(&mut self, v: &Value) {
		self.base_addr = num(v, "baseAddr") as u16;
		self.current_addr = num(v, "currentAddr") as u16;
		self.base_count = num(v, "baseCount") as u16;
		self.current_count = num(v, "currentCount") as u16;
		self.page = num(v, "page") as u8;
		self.masked = flag(v, "masked");
		self.request = flag(v, "request");
		self.transfer_type = num(v, "transferType") as u8 & 3;
		self.auto_init = flag(v, "autoInit");
		self.decrement = flag(v, "decrement");
		self.mode = num(v, "mode") as u8 & 3;
		self.tc_reached = flag(v, "tcReached");
	}

	/// Steps one transfer unit; true when the count wrapped past zero (terminal count).
	fn advance(&mut self) -> bool {
		self.current_addr = if self.decrement { self.current_addr.wrapping_sub(1) } else { self.current_addr.wrapping_add(1) };
		if self.current_count == 0 {
			self.tc_reached = true;
			if self.auto_init {
				self.current_addr = self.base_addr;
				self.current_count = self.base_count;
			} else {
				self.current_count = 0xFFFF;
			}
			return true;
		}
		self.current_count -= 1;
		false
	}

	fn phys(&self) -> u32 {
		if self.is16 { ((self.page as u32 & 0xFE) << 16) | ((self.current_addr as u32) << 1) } else { ((self.page as u32) << 16) | self.current_addr as u32 }
	}
}

#[derive(Clone, Debug)]
pub struct Dma8237 {
	pub channels: [DmaChannel; 4],
	pub flip_flop: bool,
	pub command: u8,
	pub status: u8,
	pub temp: u8,
}

impl Dma8237 {
	fn new(slave: bool) -> Dma8237 {
		let b = if slave { 4 } else { 0 };
		Dma8237 { channels: [DmaChannel::new(b), DmaChannel::new(b + 1), DmaChannel::new(b + 2), DmaChannel::new(b + 3)], flip_flop: false, command: 0, status: 0, temp: 0 }
	}

	fn master_clear(&mut self) {
		self.flip_flop = false;
		self.command = 0;
		self.status = 0;
		self.temp = 0;
		for c in self.channels.iter_mut() {
			c.masked = true;
			c.request = false;
			c.tc_reached = false;
		}
	}

	fn reset(&mut self) {
		self.master_clear();
		for c in self.channels.iter_mut() {
			let ch = c.channel;
			*c = DmaChannel::new(ch);
		}
	}

	fn read_reg(&mut self, reg: u8) -> u8 {
		let r = reg & 0x0F;
		if r < 8 {
			let ch = &self.channels[(r >> 1) as usize];
			let val = if r & 1 == 1 { ch.current_count } else { ch.current_addr };
			let out = if self.flip_flop { (val >> 8) as u8 } else { val as u8 };
			self.flip_flop = !self.flip_flop;
			return out;
		}
		match r {
			0x08 => {
				// bits 0-3 terminal count (cleared by the read), bits 4-7 request pending
				let mut st = 0u8;
				for (i, c) in self.channels.iter_mut().enumerate() {
					if c.tc_reached {
						st |= 1 << i;
						c.tc_reached = false;
					}
					if c.request {
						st |= 1 << (i + 4);
					}
				}
				self.status = st & 0xF0;
				st
			}
			0x0D => self.temp,
			0x0F => {
				let mut m = 0;
				for (i, c) in self.channels.iter().enumerate() {
					if c.masked {
						m |= 1 << i;
					}
				}
				m
			}
			_ => 0xFF,
		}
	}

	fn write_reg(&mut self, reg: u8, v: u8) {
		let r = reg & 0x0F;
		if r < 8 {
			let ff = self.flip_flop;
			let ch = &mut self.channels[(r >> 1) as usize];
			let count = r & 1 == 1;
			let v = v as u16;
			if !ff {
				if count {
					ch.base_count = (ch.base_count & 0xFF00) | v;
					ch.current_count = (ch.current_count & 0xFF00) | v;
				} else {
					ch.base_addr = (ch.base_addr & 0xFF00) | v;
					ch.current_addr = (ch.current_addr & 0xFF00) | v;
				}
			} else if count {
				ch.base_count = (ch.base_count & 0x00FF) | (v << 8);
				ch.current_count = (ch.current_count & 0x00FF) | (v << 8);
				ch.tc_reached = false;
			} else {
				ch.base_addr = (ch.base_addr & 0x00FF) | (v << 8);
				ch.current_addr = (ch.current_addr & 0x00FF) | (v << 8);
			}
			self.flip_flop = !self.flip_flop;
			return;
		}
		match r {
			0x08 => self.command = v,
			0x09 => self.channels[(v & 3) as usize].request = v & 4 != 0,
			0x0A => self.channels[(v & 3) as usize].masked = v & 4 != 0,
			0x0B => {
				let ch = &mut self.channels[(v & 3) as usize];
				ch.transfer_type = (v >> 2) & 3;
				ch.auto_init = v & 0x10 != 0;
				ch.decrement = v & 0x20 != 0;
				ch.mode = (v >> 6) & 3;
			}
			0x0C => self.flip_flop = false,
			0x0D => self.master_clear(),
			0x0E => {
				for c in self.channels.iter_mut() {
					c.masked = false;
				}
			}
			0x0F => {
				for (i, c) in self.channels.iter_mut().enumerate() {
					c.masked = (v >> i) & 1 != 0;
				}
			}
			_ => {}
		}
	}

	fn export(&self) -> Value {
		json!({
			"flipFlop": self.flip_flop,
			"command": self.command,
			"status": self.status,
			"temp": self.temp,
			"channels": self.channels.iter().map(|c| c.export()).collect::<Vec<_>>(),
		})
	}

	fn import(&mut self, v: &Value) {
		self.flip_flop = flag(v, "flipFlop");
		self.command = num(v, "command") as u8;
		self.status = num(v, "status") as u8;
		self.temp = num(v, "temp") as u8;
		if let Some(a) = v["channels"].as_array() {
			for (c, s) in self.channels.iter_mut().zip(a) {
				c.import(s);
			}
		}
	}
}

/// Page port to channel on the IBM PC/AT.
fn page_channel(port: u16) -> Option<usize> {
	Some(match port & 0xFF {
		0x87 => 0,
		0x83 => 1,
		0x81 => 2,
		0x82 => 3,
		0x8F => 4,
		0x8B => 5,
		0x89 => 6,
		0x8A => 7,
		_ => return None,
	})
}

#[derive(Clone, Debug)]
pub struct DualDma {
	pub master: Dma8237,
	pub slave: Dma8237,
	pub page_latch: [u8; 16],
}

impl Default for DualDma {
	fn default() -> Self {
		Self::new()
	}
}

impl DualDma {
	pub fn new() -> DualDma {
		DualDma { master: Dma8237::new(false), slave: Dma8237::new(true), page_latch: [0; 16] }
	}

	pub fn reset(&mut self) {
		self.master.reset();
		self.slave.reset();
		self.page_latch = [0; 16];
	}

	pub fn channel(&mut self, ch: usize) -> &mut DmaChannel {
		let i = ch & 7;
		if i < 4 { &mut self.master.channels[i] } else { &mut self.slave.channels[i - 4] }
	}

	pub fn channel_ref(&self, ch: usize) -> &DmaChannel {
		let i = ch & 7;
		if i < 4 { &self.master.channels[i] } else { &self.slave.channels[i - 4] }
	}

	pub fn is_masked(&self, ch: usize) -> bool {
		self.channel_ref(ch).masked
	}

	pub fn is_auto_init(&self, ch: usize) -> bool {
		self.channel_ref(ch).auto_init
	}

	pub fn is_terminal_count(&self, ch: usize) -> bool {
		self.channel_ref(ch).tc_reached
	}

	/// Current 24-bit address: 16-bit channels shift the word address left by one inside a
	/// 128 KiB aligned page.
	pub fn physical_address(&self, ch: usize) -> u32 {
		self.channel_ref(ch).phys()
	}

	/// Bytes left before terminal count, the current unit included.
	pub fn remaining_bytes(&self, ch: usize) -> u32 {
		let c = self.channel_ref(ch);
		let units = c.current_count as u32 + 1;
		if c.is16 { units * 2 } else { units }
	}

	pub fn read_page(&self, port: u16) -> u8 {
		match page_channel(port) {
			Some(ch) => self.channel_ref(ch).page,
			None => self.page_latch[(port & 0xF) as usize],
		}
	}

	pub fn write_page(&mut self, port: u16, v: u8) {
		self.page_latch[(port & 0xF) as usize] = v;
		if let Some(ch) = page_channel(port) {
			self.channel(ch).page = v;
		}
	}

	/// Memory to device (Sound Blaster playback): up to `count` bytes, stopping early when a
	/// channel without auto-init reaches terminal count.
	pub fn read_channel_bytes(&mut self, ch: usize, count: usize, mem: &PhysMem) -> Vec<u8> {
		let c = self.channel(ch);
		if c.masked || count == 0 {
			return Vec::new();
		}
		let mut out = Vec::with_capacity(count);
		while out.len() < count {
			let phys = c.phys();
			out.push(mem.r8(phys));
			if c.is16 && out.len() < count {
				out.push(mem.r8(phys.wrapping_add(1)));
			}
			if c.advance() && !c.auto_init {
				break;
			}
		}
		out
	}

	/// Memory to device into a caller-provided slice, stopping early when a channel without
	/// auto-init reaches terminal count.
	pub fn read_channel_into(&mut self, ch: usize, out: &mut [u8], mem: &PhysMem) -> usize {
		let c = self.channel(ch);
		if c.masked || out.is_empty() {
			return 0;
		}
		let mut n = 0;
		while n < out.len() {
			let phys = c.phys();
			out[n] = mem.r8(phys);
			n += 1;
			if c.is16 && n < out.len() {
				out[n] = mem.r8(phys.wrapping_add(1));
				n += 1;
			}
			if c.advance() && !c.auto_init {
				break;
			}
		}
		n
	}

	/// Device to memory (floppy read, SB16 record); returns the bytes transferred.
	pub fn write_channel_bytes(&mut self, ch: usize, data: &[u8], mem: &mut PhysMem) -> usize {
		let c = self.channel(ch);
		if c.masked || data.is_empty() {
			return 0;
		}
		let mut n = 0;
		while n < data.len() {
			let phys = c.phys();
			let lo = data[n];
			n += 1;
			mem.w8(phys, lo);
			if c.is16 {
				let hi = if n < data.len() {
					n += 1;
					data[n - 1]
				} else {
					0
				};
				mem.w8(phys.wrapping_add(1), hi);
			}
			if c.advance() && !c.auto_init {
				break;
			}
		}
		n
	}

	pub fn in8(&mut self, port: u16) -> u8 {
		match port {
			0x00..=0x0F => self.master.read_reg(port as u8),
			0x81..=0x8F => self.read_page(port),
			0xC0..=0xDF => {
				if port & 1 != 0 {
					0xFF
				} else {
					self.slave.read_reg(((port - 0xC0) >> 1) as u8)
				}
			}
			_ => 0xFF,
		}
	}

	pub fn out8(&mut self, port: u16, v: u8) {
		match port {
			0x00..=0x0F => self.master.write_reg(port as u8, v),
			0x81..=0x8F => self.write_page(port, v),
			0xC0..=0xDF => {
				if port & 1 == 0 {
					self.slave.write_reg(((port - 0xC0) >> 1) as u8, v);
				}
			}
			_ => {}
		}
	}

	pub fn owns_port(port: u16) -> bool {
		matches!(port, 0x00..=0x0F | 0x81..=0x8F | 0xC0..=0xDF)
	}

	pub fn export(&self) -> Value {
		json!({
			"master": self.master.export(),
			"slave": self.slave.export(),
			"pageLatch": self.page_latch.to_vec(),
		})
	}

	pub fn import(&mut self, v: &Value) {
		self.master.import(&v["master"]);
		self.slave.import(&v["slave"]);
		if let Some(a) = v["pageLatch"].as_array() {
			for (d, s) in self.page_latch.iter_mut().zip(a) {
				*d = s.as_u64().unwrap_or(0) as u8;
			}
		}
	}
}

impl Device for DualDma {
	fn name(&self) -> &'static str {
		"dma"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(0x00, 0x0F), (0x81, 0x8F), (0xC0, 0xDF)]
	}

	fn port_in(&mut self, _ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		if size != 1 {
			return None;
		}
		Some(self.in8(port) as u32)
	}

	fn port_out(&mut self, _ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		if size != 1 {
			return false;
		}
		self.out8(port, value as u8);
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}
