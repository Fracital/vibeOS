//! The chipset devices of src/dos/memory.ts: the 8259 PIC pair, the 8253/8254 PIT, the 8042
//! keyboard and PS/2 aux controller, port 0x61, the MC146818 CMOS/RTC, the 82077AA floppy
//! controller stub and the A20 gate. Guest RAM itself lives in the machine.

use std::collections::VecDeque;

use serde_json::Value;

use crate::snapshot::{bytes, flag, num};

#[derive(Clone, Debug, Default)]
pub struct Pic {
	pub imr: u8,
	pub irr: u8,
	pub isr: u8,
	pub vector_base: u8,
	icw_step: u8,
	icw4_needed: bool,
	read_isr: bool,
}

impl Pic {
	pub fn new(vector_base: u8) -> Pic {
		Pic { vector_base, ..Default::default() }
	}

	pub fn raise(&mut self, irq: u8) {
		self.irr |= 1 << irq;
	}

	pub fn lower(&mut self, irq: u8) {
		self.irr &= !(1 << irq);
	}

	pub fn has_pending(&self) -> bool {
		let pending = self.irr & !self.imr;
		if pending == 0 {
			return false;
		}
		if self.isr == 0 {
			return true;
		}
		(pending & pending.wrapping_neg()) < (self.isr & self.isr.wrapping_neg())
	}

	/// Acknowledges the highest-priority pending IRQ: moves it from IRR to ISR.
	pub fn ack(&mut self) -> Option<u8> {
		let pending = self.irr & !self.imr;
		if pending == 0 {
			return None;
		}
		for i in 0..8 {
			let bit = 1u8 << i;
			if self.isr & bit != 0 {
				return None;
			}
			if pending & bit != 0 {
				self.irr &= !bit;
				self.isr |= bit;
				return Some(i);
			}
		}
		None
	}

	pub fn write_command(&mut self, v: u8) {
		if v & 0x10 != 0 {
			self.icw_step = 1;
			self.icw4_needed = v & 1 != 0;
			self.imr = 0;
			self.isr = 0;
			return;
		}
		if v & 0x18 == 0 {
			match (v >> 5) & 7 {
				1 => {
					for i in 0..8 {
						if self.isr & (1 << i) != 0 {
							self.isr &= !(1 << i);
							break;
						}
					}
				}
				3 => self.isr &= !(1 << (v & 7)),
				_ => {}
			}
			return;
		}
		if v & 0x18 == 0x08 && v & 2 != 0 {
			self.read_isr = v & 1 != 0;
		}
	}

	pub fn write_data(&mut self, v: u8) {
		match self.icw_step {
			1 => {
				self.vector_base = v & 0xF8;
				self.icw_step = 2;
			}
			2 => self.icw_step = if self.icw4_needed { 3 } else { 0 },
			3 => self.icw_step = 0,
			_ => self.imr = v,
		}
	}

	pub fn read_command(&self) -> u8 {
		if self.read_isr { self.isr } else { self.irr }
	}

	pub fn in_icw(&self) -> bool {
		self.icw_step != 0
	}

	pub fn import(&mut self, v: &Value) {
		self.imr = num(v, "imr") as u8;
		self.irr = num(v, "irr") as u8;
		self.isr = num(v, "isr") as u8;
		self.vector_base = num(v, "vectorBase") as u8;
		self.icw_step = num(v, "icwStep") as u8;
		self.icw4_needed = flag(v, "icw4Needed");
		self.read_isr = flag(v, "readIsr");
	}

	pub fn export(&self) -> Value {
		serde_json::json!({
			"imr": self.imr,
			"irr": self.irr,
			"isr": self.isr,
			"vectorBase": self.vector_base,
			"icwStep": self.icw_step,
			"icw4Needed": self.icw4_needed,
			"readIsr": self.read_isr,
		})
	}
}

#[derive(Clone, Debug)]
pub struct PitChannel {
	pub reload: u32,
	pub count: i64,
	pub mode: u8,
	pub access: u8,
	pub latched: Option<u16>,
	pub latched_status: Option<u8>,
	pub read_high: bool,
	pub write_high: bool,
	pub fired: bool,
}

impl Default for PitChannel {
	fn default() -> Self {
		PitChannel { reload: 0x10000, count: 0xFFFF, mode: 3, access: 3, latched: None, latched_status: None, read_high: false, write_high: false, fired: false }
	}
}

#[derive(Clone, Debug, Default)]
pub struct Pit {
	pub ch: [PitChannel; 3],
}

impl Pit {
	fn advance(&mut self, i: usize, cycles: i64) -> bool {
		let c = &mut self.ch[i];
		if c.mode == 0 {
			c.count -= cycles;
			if c.count <= 0 {
				let wrap = c.count.rem_euclid(0x10000);
				c.count = if wrap == 0 { 0x10000 } else { wrap };
				if !c.fired {
					c.fired = true;
					return true;
				}
			}
			return false;
		}
		let reload = if c.reload > 0 { c.reload as i64 } else { 0x10000 };
		c.count -= cycles;
		if c.count <= 0 {
			c.count = reload + (c.count % reload);
			if c.count <= 0 {
				c.count = reload;
			}
			return true;
		}
		false
	}

	/// Advances all channels by `ticks` PIT clocks (1.193182 MHz); true if channel 0 fired.
	pub fn tick(&mut self, ticks: i64) -> bool {
		self.advance(1, ticks);
		self.advance(2, ticks);
		self.advance(0, ticks)
	}

	/// PIT clocks until channel 0 fires next.
	pub fn ticks_to_fire(&self) -> i64 {
		let c = &self.ch[0];
		if c.mode == 0 && c.fired {
			return 0x10000;
		}
		if c.count > 0 { c.count } else if c.reload > 0 { c.reload as i64 } else { 0x10000 }
	}

	pub fn write_control(&mut self, v: u8) {
		let i = (v >> 6) as usize & 3;
		if i == 3 {
			// Intel 8254 Read-Back Command: bit 5 = 0 latches count, bit 4 = 0 latches status.
			// Windows CE 7.0/8.0 OAL sends 0xC2 (both) and reads status first, then count lo/hi.
			for j in 0..3 {
				if v & (2 << j) != 0 {
					if v & 0x10 == 0 && self.ch[j].latched_status.is_none() {
						let c = &self.ch[j];
						let out_bit = if c.mode == 0 && !c.fired { 0 } else { 0x80 };
						let null_count = if c.write_high { 0x40 } else { 0 };
						let status = out_bit | null_count | ((c.access & 3) << 4) | ((c.mode & 7) << 1);
						self.ch[j].latched_status = Some(status);
					}
					if v & 0x20 == 0 && self.ch[j].latched.is_none() {
						self.advance(j, 17);
						self.ch[j].latched = Some(self.ch[j].count as u16);
						self.ch[j].read_high = false;
					}
				}
			}
			return;
		}
		let access = (v >> 4) & 3;
		if access == 0 {
			self.advance(i, 17);
			let c = &mut self.ch[i];
			c.latched = Some(c.count as u16);
			c.read_high = false;
			return;
		}
		let c = &mut self.ch[i];
		c.access = access;
		c.mode = (v >> 1) & 7;
		c.latched = None;
		c.latched_status = None;
		c.read_high = false;
		c.write_high = false;
		c.fired = false;
	}

	pub fn write_channel(&mut self, i: usize, v: u8) {
		let c = &mut self.ch[i];
		let v = v as u32;
		let load = |c: &mut PitChannel| {
			c.count = if c.reload == 0 { 0x10000 } else { c.reload as i64 };
			c.fired = false;
		};
		match c.access {
			1 => {
				c.reload = (c.reload & 0xFF00) | v;
				load(c);
			}
			2 => {
				c.reload = (c.reload & 0x00FF) | (v << 8);
				load(c);
			}
			_ => {
				if !c.write_high {
					c.reload = (c.reload & 0xFF00) | v;
					c.write_high = true;
				} else {
					c.reload = (c.reload & 0x00FF) | (v << 8);
					load(c);
					c.write_high = false;
				}
			}
		}
	}

	pub fn read_channel(&mut self, i: usize) -> u8 {
		if let Some(status) = self.ch[i].latched_status.take() {
			return status;
		}
		if self.ch[i].latched.is_none() && !self.ch[i].read_high {
			self.advance(i, 17);
		}
		let c = &mut self.ch[i];
		let val = c.latched.unwrap_or(c.count as u16);
		match c.access {
			1 => {
				c.latched = None;
				val as u8
			}
			2 => {
				c.latched = None;
				(val >> 8) as u8
			}
			_ => {
				if !c.read_high {
					c.read_high = true;
					val as u8
				} else {
					c.read_high = false;
					c.latched = None;
					(val >> 8) as u8
				}
			}
		}
	}

	pub fn import(&mut self, v: &Value) {
		if let Some(chs) = v["channels"].as_array() {
			for (i, s) in chs.iter().enumerate().take(3) {
				let c = &mut self.ch[i];
				c.reload = num(s, "reload") as u32;
				c.count = s["count"].as_f64().unwrap_or(0.0) as i64;
				c.mode = num(s, "mode") as u8;
				c.access = num(s, "accessMode") as u8;
				c.latched = s["latched"].as_u64().map(|x| x as u16);
				c.read_high = flag(s, "readHigh");
				c.write_high = flag(s, "writeHigh");
				c.fired = if c.mode == 0 {
					s["outHigh"].as_bool().unwrap_or(false)
				} else {
					false
				};
			}
		}
	}

	pub fn export(&self) -> Value {
		let channels: Vec<Value> = self
			.ch
			.iter()
			.map(|c| {
				serde_json::json!({
					"reload": c.reload,
					"count": c.count,
					"mode": c.mode,
					"accessMode": c.access,
					"latched": c.latched,
					"readHigh": c.read_high,
					"writeHigh": c.write_high,
					"outHigh": !(c.mode == 0 && !c.fired),
				})
			})
			.collect();
		serde_json::json!({ "channels": channels })
	}
}

/// Interrupt lines raised by the chipset during a port access, for the machine to route.
#[derive(Default)]
pub struct IrqOut {
	pub raise: u16,
	pub reset: bool,
}

#[derive(Clone, Copy, Debug)]
struct KbdEntry {
	byte: u8,
	aux: bool,
}

pub struct Chipset {
	pub pic: [Pic; 2],
	pub pit: Pit,
	pub a20: bool,
	kbd_queue: VecDeque<KbdEntry>,
	aux_count: usize,
	aux_pkt_rem: u8,
	/// True when the tail complete aux packet in `kbd_queue` is a pure-motion packet
	/// (same buttons as the preceding packet, dz == 0 on IntelliMouse) safe to coalesce into.
	aux_tail_coalescible: bool,
	kbd_last: u8,
	kbd_last_aux: bool,
	kbd_pending: u8,
	kbd_expect: u8,
	pub kbd_command: u8,
	aux_enabled: bool,
	aux_reporting: bool,
	aux_sample_rate: u8,
	aux_resolution: u8,
	aux_scaling21: bool,
	aux_remote: bool,
	aux_expect: u8,
	aux_buttons: u8,
	/// 3 once the guest knocked sample rates 200, 100, 80 (IntelliMouse: 4-byte packets, wheel)
	aux_device_id: u8,
	aux_rates: [u8; 3],
	port61: u8,
	refresh: u8,
	cmos_index: u8,
	pub cmos: [u8; 128],
	/// Signed millisecond offset added to host wall clock when serving CMOS RTC reads.
	/// Set on snapshot restore for NT 6.0+ guests so CMOS time stays continuous with the
	/// snapshot instead of jumping forward by hours/days and tripping armed idle timers.
	pub rtc_offset_ms: i64,
	fdc_dor: u8,
	fdc_ccr: u8,
	fdc_cmd: u8,
	fdc_param_expected: usize,
	fdc_params: Vec<u8>,
	fdc_result: VecDeque<u8>,
	fdc_sense: VecDeque<(u8, u8)>,
	fdc_cyl: [u8; 4],
	/// IRQ lines asserted since the machine last collected them.
	pub irq_out: IrqOut,
	/// Optional lock-free SPSC paravirt input ringbuffer (disabled when `paravirt_input_gpa` is `None`).
	pub paravirt_input: crate::paravirt_input::ParavirtInputRing,
	pub paravirt_input_gpa: Option<u64>,
	/// Consecutive empty UART 0x3FD (LSR) reads observed without RX data ready.
	/// Used to detect idle busy-poll loops (such as CP/M-86 spinning on COM1 LSR).
	pub uart_lsr_empty_polls: u32,
}

/// Threshold of consecutive empty UART 0x3FD (LSR) polls before flagging an idle spin loop.
pub const UART_LSR_IDLE_POLL_THRESHOLD: u32 = 64;

fn to_bcd(n: u32) -> u8 {
	((((n / 10) % 10) << 4) | (n % 10)) as u8
}

/// Local wall clock (seconds, minutes, hours, weekday 0=Sunday, day, month, year)
/// for an explicit Unix epoch millisecond timestamp.
fn local_time_from_wall_ms(wall_ms: u64) -> (u32, u32, u32, u32, u32, u32, u32) {
	let secs = (wall_ms / 1000) as i64;
	let off = utc_offset_secs();
	let t = secs + off;
	let days = t.div_euclid(86400);
	let sod = t.rem_euclid(86400);
	let (h, m, s) = (sod / 3600, (sod / 60) % 60, sod % 60);
	let wd = (days + 4).rem_euclid(7);
	// civil from days (Howard Hinnant)
	let z = days + 719468;
	let era = z.div_euclid(146097);
	let doe = z - era * 146097;
	let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
	let y = yoe + era * 400;
	let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
	let mp = (5 * doy + 2) / 153;
	let d = doy - (153 * mp + 2) / 5 + 1;
	let mo = if mp < 10 { mp + 3 } else { mp - 9 };
	let y = if mo <= 2 { y + 1 } else { y };
	(s as u32, m as u32, h as u32, wd as u32, d as u32, mo as u32, y as u32)
}

/// Local wall clock (seconds, minutes, hours, weekday 0=Sunday, day, month, year).
pub fn local_time_pub() -> (u32, u32, u32, u32, u32, u32, u32) {
	local_time_from_wall_ms(crate::clock::wall_ms())
}

fn utc_offset_secs() -> i64 {
	// TZ offset from /etc/localtime is not worth a dependency; honor a plain TZ like "UTC-2"
	// is rare, so the host clock is treated as UTC unless VIBEBOX_UTC_OFFSET is set
	std::env::var("VIBEBOX_UTC_OFFSET").ok().and_then(|s| s.parse::<i64>().ok()).map(|h| h * 3600).unwrap_or(0)
}

impl Default for Chipset {
	fn default() -> Self {
		Self::new(16 << 20)
	}
}

impl Chipset {
	pub fn new(ram_size: usize) -> Chipset {
		Self::new_u64(ram_size as u64)
	}

	pub fn new_u64(ram_size: u64) -> Chipset {
		let mut c = Chipset {
			pic: [Pic::new(0x08), Pic::new(0x70)],
			pit: Pit::default(),
			a20: true,
			kbd_queue: VecDeque::new(),
			aux_count: 0,
			aux_pkt_rem: 0,
			aux_tail_coalescible: false,
			kbd_last: 0,
			kbd_last_aux: false,
			kbd_pending: 0,
			kbd_expect: 0,
			kbd_command: 0x45,
			aux_enabled: false,
			aux_reporting: false,
			aux_sample_rate: 100,
			aux_resolution: 2,
			aux_scaling21: false,
			aux_remote: false,
			aux_expect: 0,
			aux_buttons: 0,
			aux_device_id: 0,
			aux_rates: [0; 3],
			port61: 0,
			refresh: 0,
			cmos_index: 0,
			cmos: [0; 128],
			rtc_offset_ms: 0,
			fdc_dor: 0x0C,
			fdc_ccr: 0,
			fdc_cmd: 0,
			fdc_param_expected: 0,
			fdc_params: Vec::new(),
			fdc_result: VecDeque::new(),
			fdc_sense: VecDeque::new(),
			fdc_cyl: [0; 4],
			irq_out: IrqOut::default(),
			paravirt_input: crate::paravirt_input::ParavirtInputRing::new(),
			paravirt_input_gpa: None,
			uart_lsr_empty_polls: 0,
		};
		c.cmos[0x0A] = 0x26;
		c.cmos[0x0B] = 0x02;
		c.cmos[0x0D] = 0x80;
		c.cmos[0x10] = 0x40;
		c.cmos[0x14] = 0x25;
		c.cmos[0x15] = 0x80;
		c.cmos[0x16] = 0x02;
		let below_4g = ram_size.min(crate::ram::PCI_HOLE_START);
		let ext_kb = (below_4g.saturating_sub(0x100000) / 1024).min(0xFFFF);
		c.cmos[0x17] = ext_kb as u8;
		c.cmos[0x18] = (ext_kb >> 8) as u8;
		c.cmos[0x30] = ext_kb as u8;
		c.cmos[0x31] = (ext_kb >> 8) as u8;
		let blocks = (below_4g.saturating_sub(16 << 20) / 65536).min(0xFFFF);
		c.cmos[0x34] = blocks as u8;
		c.cmos[0x35] = (blocks >> 8) as u8;
		// QEMU/SeaBIOS CMOS registers 0x5B..0x5D: RAM above 4 GiB in 64 KiB blocks.
		let high_blocks = (ram_size.saturating_sub(crate::ram::PCI_HOLE_START) / 65536).min(0xFF_FFFF);
		c.cmos[0x5B] = high_blocks as u8;
		c.cmos[0x5C] = (high_blocks >> 8) as u8;
		c.cmos[0x5D] = (high_blocks >> 16) as u8;
		c
	}

	fn sync_slave_cascade(&mut self) {
		if self.pic[1].has_pending() {
			self.pic[0].irr |= 4;
		} else {
			self.pic[0].irr &= !4;
		}
	}

	pub fn raise_irq(&mut self, irq: u8) {
		// the machine also pulses this ISA line on the I/O APIC (memory.ts onIrq)
		if irq < 16 {
			self.irq_out.raise |= 1 << irq;
		}
		if irq < 8 {
			self.pic[0].raise(irq);
		} else if irq < 16 {
			self.pic[1].raise(irq - 8);
			self.sync_slave_cascade();
		}
	}

	pub fn lower_irq(&mut self, irq: u8) {
		if irq < 8 {
			self.pic[0].lower(irq);
		} else if irq < 16 {
			self.pic[1].lower(irq - 8);
			self.sync_slave_cascade();
		}
	}

	/// An unmasked IRQ of higher priority than anything in service is waiting.
	pub fn has_pending_irq(&self) -> bool {
		let m = &self.pic[0];
		let mut pending = m.irr & !m.imr;
		if self.pic[1].has_pending() {
			if m.imr & 4 == 0 {
				pending |= 4;
			}
		} else {
			pending &= !4;
		}
		if pending == 0 {
			return false;
		}
		if m.isr == 0 {
			return true;
		}
		(pending & pending.wrapping_neg()) < (m.isr & m.isr.wrapping_neg())
	}

	/// INTA cycle: the vector of the highest-priority pending IRQ, cascading through IRQ 2.
	pub fn ack_irq(&mut self) -> Option<u8> {
		self.sync_slave_cascade();
		let irq = self.pic[0].ack()?;
		if irq == 2 {
			match self.pic[1].ack() {
				Some(s) => {
					self.sync_slave_cascade();
					return Some(self.pic[1].vector_base.wrapping_add(s));
				}
				None => {
					// spurious slave interrupt: IRQ 15 vector without setting ISR
					self.pic[0].isr &= !4;
					return Some(self.pic[1].vector_base.wrapping_add(7));
				}
			}
		}
		Some(self.pic[0].vector_base.wrapping_add(irq))
	}

	fn fully_masked(&self) -> bool {
		self.pic[0].imr == 0xFF && self.pic[1].imr == 0xFF
	}

	fn kbd_irq_deliverable(&self) -> bool {
		self.kbd_command & 0x10 == 0 && self.kbd_command & 1 != 0 && (self.fully_masked() || self.pic[0].imr & 2 == 0)
	}

	fn aux_irq_deliverable(&self) -> bool {
		self.kbd_command & 2 != 0 && (self.fully_masked() || (self.pic[0].imr & 4 == 0 && self.pic[1].imr & 0x10 == 0))
	}

	fn raise_8042(&mut self, aux: bool) {
		if aux {
			if self.kbd_command & 2 != 0 {
				self.raise_irq(12);
			}
		} else if self.kbd_command & 1 != 0 && self.kbd_command & 0x10 == 0 {
			self.raise_irq(1);
		}
	}

	/// Re-arms IRQ 1 or IRQ 12 when an unread byte sits at the head of the 8042 output buffer.
	/// In APIC mode (both 8259 PICs masked), legacy PIC IRR bits stay latched forever, so this
	/// pulses the I/O APIC line only when no pending raise for that line is already queued.
	pub fn tick_8042(&mut self) {
		let Some(head) = self.kbd_queue.front().copied() else {
			return;
		};
		let apic_mode = self.fully_masked();
		if head.aux {
			let line_idle = if apic_mode {
				self.irq_out.raise & (1 << 12) == 0
			} else {
				self.pic[1].irr & 0x10 == 0 && self.pic[1].isr & 0x10 == 0
			};
			if self.aux_irq_deliverable() && line_idle {
				self.raise_8042(true);
			}
		} else {
			let line_idle = if apic_mode {
				self.irq_out.raise & (1 << 1) == 0
			} else {
				self.pic[0].irr & 2 == 0 && self.pic[0].isr & 2 == 0
			};
			if self.kbd_irq_deliverable() && line_idle {
				self.raise_8042(false);
			}
		}
	}

	fn aux_byte_count(&self) -> usize {
		self.aux_count
	}

	fn aux_packet_len(&self) -> usize {
		if self.aux_device_id == 3 { 4 } else { 3 }
	}

	fn aux_queue_limit(&self) -> usize {
		// Both caps are multiples of 12 (divisible by both 3-byte and 4-byte PS/2 packets).
		if self.aux_irq_deliverable() { 4092 } else { 48 }
	}

	/// Drops one complete `pkt_len`-byte PS/2 mouse packet from `kbd_queue` without disturbing
	/// `kbd_queue[0]`, any partial in-flight packet being read by the guest, or keyboard bytes.
	/// Prefers evicting the oldest pure-motion packet (same buttons as previous packet, dz == 0)
	/// so button edges survive queue saturation.
	fn evict_oldest_aux_packet(&mut self, pkt_len: usize) -> bool {
		let aux_count = self.aux_byte_count();
		let skip = if self.aux_pkt_rem > 0 { self.aux_pkt_rem as usize } else { pkt_len };
		if aux_count < skip + pkt_len {
			return false;
		}
		// Collect positions of all aux entries after `skip` in-flight/head bytes.
		let mut aux_indices = Vec::new();
		let mut seen_aux = 0usize;
		let mut prev_buttons: Option<u8> = None;
		for (i, e) in self.kbd_queue.iter().enumerate() {
			if !e.aux {
				continue;
			}
			if seen_aux == 0 && self.aux_pkt_rem == 0 && (e.byte & 0xC8) == 0x08 {
				prev_buttons = Some(e.byte & 7);
			}
			if seen_aux >= skip {
				aux_indices.push((i, e.byte));
			}
			seen_aux += 1;
		}
		if aux_indices.len() < pkt_len {
			return false;
		}
		let mut chosen_start: Option<usize> = None;
		let mut fallback_start: Option<usize> = None;
		let mut off = 0usize;
		while off + pkt_len <= aux_indices.len() {
			let b0 = aux_indices[off].1;
			let is_motion_pkt = (b0 & 0xC8) == 0x08;
			if is_motion_pkt {
				if fallback_start.is_none() {
					fallback_start = Some(off);
				}
				let btn = b0 & 7;
				let wheel_zero = pkt_len < 4 || aux_indices[off + 3].1 == 0;
				if prev_buttons == Some(btn) && wheel_zero {
					chosen_start = Some(off);
					break;
				}
				prev_buttons = Some(btn);
				off += pkt_len;
			} else {
				// Do not drop or step across non-packet command responses (e.g. 0xFA/0xAA/0x00).
				off += 1;
			}
		}
		let Some(start) = chosen_start.or(fallback_start) else {
			return false;
		};
		for &(idx, _) in aux_indices[start..start + pkt_len].iter().rev() {
			self.kbd_queue.remove(idx);
		}
		self.aux_count = self.aux_count.saturating_sub(pkt_len);
		if start + pkt_len == aux_indices.len() {
			self.aux_tail_coalescible = false;
		}
		true
	}

	fn make_aux_room(&mut self, pkt_len: usize) {
		let limit = self.aux_queue_limit();
		while self.aux_byte_count() + pkt_len > limit {
			if !self.evict_oldest_aux_packet(pkt_len) {
				break;
			}
		}
	}

	/// Attempts to coalesce `(dx, dy)` into the pending tail pure-motion PS/2 packet when
	/// the aux queue is full, clamping to `[-127, 127]` so signed 8-bit drivers never wrap.
	/// Returns any remaining `(rx, ry)` that did not fit.
	fn coalesce_aux_motion(&mut self, dx: i32, dy: i32, buttons: u8) -> (i32, i32) {
		let pkt_len = self.aux_packet_len();
		if !self.aux_tail_coalescible || self.aux_count < self.aux_pkt_rem as usize + pkt_len {
			return (dx, dy);
		}
		let mut tail_indices = [0usize; 4];
		let mut found = 0usize;
		for (i, e) in self.kbd_queue.iter().enumerate().rev() {
			if e.aux {
				tail_indices[pkt_len - 1 - found] = i;
				found += 1;
				if found == pkt_len {
					break;
				}
			}
		}
		if found != pkt_len {
			self.aux_tail_coalescible = false;
			return (dx, dy);
		}
		let b0 = self.kbd_queue[tail_indices[0]].byte;
		let b1 = self.kbd_queue[tail_indices[1]].byte;
		let b2 = self.kbd_queue[tail_indices[2]].byte;
		let b3 = if pkt_len == 4 { self.kbd_queue[tail_indices[3]].byte } else { 0 };
		if (b0 & 0xC8) != 0x08 || (b0 & 7) != (buttons & 7) || (pkt_len == 4 && b3 != 0) {
			self.aux_tail_coalescible = false;
			return (dx, dy);
		}
		let ox = if (b0 & 0x10) != 0 { (b1 as i32) - 256 } else { b1 as i32 };
		let oy = if (b0 & 0x20) != 0 { (b2 as i32) - 256 } else { b2 as i32 };
		let nx = (ox + dx).clamp(-127, 127);
		let ny = (oy + dy).clamp(-127, 127);
		let ax = nx - ox;
		let ay = ny - oy;
		if ax == 0 && ay == 0 {
			return (dx, dy);
		}
		let nb0 = 0x08 | (buttons & 7) | if nx < 0 { 0x10 } else { 0 } | if ny < 0 { 0x20 } else { 0 };
		self.kbd_queue[tail_indices[0]].byte = nb0;
		self.kbd_queue[tail_indices[1]].byte = nx as u8;
		self.kbd_queue[tail_indices[2]].byte = ny as u8;
		(dx - ax, dy - ay)
	}

	fn enqueue(&mut self, byte: u8, aux: bool) {
		let e = KbdEntry { byte, aux };
		if self.kbd_queue.is_empty() {
			self.kbd_queue.push_back(e);
			if aux {
				self.aux_count += 1;
			}
			self.raise_8042(aux);
			return;
		}
		let apic_mode = self.fully_masked();
		if !aux && self.kbd_command & 0x10 == 0 {
			let idx = if !self.aux_irq_deliverable() {
				// keyboard bytes must not starve behind aux bytes nobody reads
				self.kbd_queue.iter().position(|q| q.aux).unwrap_or(self.kbd_queue.len())
			} else {
				// Do not starve keyboard bytes behind queued aux homing packets, while keeping
				// any partial in-flight 3- or 4-byte PS/2 packet intact at the front.
				let _pkt_len = if self.aux_device_id == 3 { 4 } else { 3 };
				let skip = self.aux_pkt_rem as usize;
				let mut aux_skipped = 0usize;
				let mut pos = 0usize;
				while pos < self.kbd_queue.len() {
					if self.kbd_queue[pos].aux {
						if aux_skipped >= skip {
							break;
						}
						aux_skipped += 1;
					}
					pos += 1;
				}
				pos
			};
			self.kbd_queue.insert(idx, e);
			if idx == 0 || (!self.kbd_queue[0].aux && (apic_mode || (self.pic[0].irr & 2 == 0 && self.pic[0].isr & 2 == 0))) {
				self.raise_8042(false);
			} else if self.kbd_queue[0].aux && (apic_mode || (self.pic[1].irr & 0x10 == 0 && self.pic[1].isr & 0x10 == 0)) {
				self.raise_8042(true);
			}
			return;
		}
		if aux && !self.kbd_irq_deliverable() {
			let idx = self.kbd_queue.iter().position(|q| !q.aux).unwrap_or(self.kbd_queue.len());
			self.kbd_queue.insert(idx, e);
			self.aux_count += 1;
			if idx == 0 || apic_mode || (self.pic[1].irr & 0x10 == 0 && self.pic[1].isr & 0x10 == 0) {
				self.raise_8042(true);
			}
			return;
		}
		self.kbd_queue.push_back(e);
		if aux {
			self.aux_count += 1;
		}
		let head_aux = self.kbd_queue[0].aux;
		if !aux && !head_aux && (apic_mode || (self.pic[0].irr & 2 == 0 && self.pic[0].isr & 2 == 0)) {
			self.raise_8042(false);
		} else if aux && head_aux && (apic_mode || (self.pic[1].irr & 0x10 == 0 && self.pic[1].isr & 0x10 == 0)) {
			self.raise_8042(true);
		}
	}

	/// Translates a PS/2 Set 1 make/break scancode (0x01..0x58, or extended 0xE0-prefixed)
	/// into Set 2 when the i8042 command byte has translation disabled (bit 6 == 0, e.g. WinCE 4.2-8.0).
	fn set1_to_set2_code(code: u8) -> u8 {
		const SET1_TO_SET2: [u8; 0x59] = [
			0x00, 0x76, 0x16, 0x1E, 0x26, 0x25, 0x2E, 0x36, // 0x00..0x07 (Esc, 1..6)
			0x3D, 0x3E, 0x46, 0x45, 0x4E, 0x55, 0x66, 0x0D, // 0x08..0x0F (7..=, Backspace, Tab)
			0x15, 0x1D, 0x24, 0x2D, 0x2C, 0x35, 0x3C, 0x43, // 0x10..0x17 (Q..I)
			0x44, 0x4D, 0x54, 0x5B, 0x5A, 0x14, 0x1C, 0x1B, // 0x18..0x1F (O..Enter, LCtrl, A, S)
			0x23, 0x2B, 0x34, 0x33, 0x3B, 0x42, 0x4B, 0x4C, // 0x20..0x27 (D..;)
			0x52, 0x0E, 0x12, 0x5D, 0x1A, 0x22, 0x21, 0x2A, // 0x28..0x2F (' ` LShift \ Z..V)
			0x32, 0x31, 0x3A, 0x41, 0x49, 0x4A, 0x59, 0x7C, // 0x30..0x37 (B../, RShift, KP*)
			0x11, 0x29, 0x58, 0x05, 0x06, 0x04, 0x0C, 0x03, // 0x38..0x3F (LAlt, Space, Caps, F1..F5)
			0x0B, 0x83, 0x0A, 0x01, 0x09, 0x77, 0x7E, 0x6C, // 0x40..0x47 (F6..F10, Num, Scroll, Home/KP7)
			0x75, 0x7D, 0x7B, 0x6B, 0x73, 0x74, 0x79, 0x69, // 0x48..0x4F (Up..End/KP1)
			0x72, 0x7A, 0x70, 0x71, 0x00, 0x00, 0x61, 0x78, // 0x50..0x57 (Down..Del, F11)
			0x07,                                           // 0x58 (F12)
		];
		match code {
			0x5B => 0x1F, // Left Win
			0x5C => 0x27, // Right Win
			0x5D => 0x2F, // Apps / Menu
			c if (c as usize) < SET1_TO_SET2.len() => SET1_TO_SET2[c as usize],
			c => c,
		}
	}

	/// A make or break scancode from the host keyboard (set 1).
	/// When i8042 Set 1 translation is off (`kbd_command & 0x40 == 0`), translates incoming
	/// Set 1 make/break bytes to Set 2 (using `0xF0` break prefix) so guests such as
	/// Windows CE 4.2-8.0 decode keys properly.
	pub fn push_scancode(&mut self, sc: u8) {
		if (self.kbd_command & 0x40) != 0 {
			self.enqueue(sc, false);
			return;
		}
		if sc == 0xE0 {
			self.enqueue(0xE0, false);
			return;
		}
		let is_break = (sc & 0x80) != 0;
		let make = sc & 0x7F;
		let s2 = Self::set1_to_set2_code(make);
		if s2 == 0 {
			self.enqueue(sc, false);
			return;
		}
		if is_break {
			self.enqueue(0xF0, false);
		}
		self.enqueue(s2, false);
	}

	/// Enables the 4 KiB SPSC paravirt input ringbuffer at guest physical address `gpa`.
	/// Initializes the ring header in `ram` before storing `gpa` so out-of-bounds addresses
	/// leave paravirt input disabled.
	pub fn enable_paravirt_input(&mut self, ram: &mut [u8], gpa: u64) -> Result<(), &'static str> {
		self.paravirt_input.write_header_to_ram(ram, gpa)?;
		self.paravirt_input_gpa = Some(gpa);
		Ok(())
	}

	/// Pushes an absolute mouse event into the paravirt input ring when enabled and raises
	/// IRQ 12 via `raise_8042(true)` when `needs_irq()` is true.
	pub fn push_paravirt_mouse(&mut self, ram: &mut [u8], x: u16, y: u16, buttons: u8, wheel: i8) -> bool {
		let Some(gpa) = self.paravirt_input_gpa else {
			return false;
		};
		let pushed = self.paravirt_input.push_mouse_event(ram, gpa, x, y, buttons, wheel);
		if pushed && self.paravirt_input.needs_irq(ram, gpa) {
			self.raise_8042(true);
		}
		pushed
	}

	/// Pushes a keyboard scancode event into the paravirt input ring when enabled and raises
	/// IRQ 1 via `raise_8042(false)` when `needs_irq()` is true.
	pub fn push_paravirt_key(&mut self, ram: &mut [u8], scancode: u8, pressed: bool, extended: bool) -> bool {
		let Some(gpa) = self.paravirt_input_gpa else {
			return false;
		};
		let pushed = self.paravirt_input.push_key_event(ram, gpa, scancode, pressed, extended);
		if pushed && self.paravirt_input.needs_irq(ram, gpa) {
			self.raise_8042(false);
		}
		pushed
	}

	/// A PS/2 mouse movement packet (dx right, dy up), split into steps of at most 255.
	/// Strictly packet-atomic (3 bytes, or 4 on IntelliMouse): never enqueues or drops partial
	/// packet bytes. When the aux queue is full, coalesces consecutive pure-motion packets with
	/// the same button state (clamped to `[-127, 127]`) instead of overflowing or dropping.
	pub fn push_mouse(&mut self, dx: i32, dy: i32, buttons: u8) {
		let prev = self.aux_buttons;
		self.aux_buttons = buttons & 7;
		if !self.aux_enabled || !self.aux_reporting {
			return;
		}
		let is_edge = prev != self.aux_buttons;
		let pkt_len = self.aux_packet_len();
		let limit = self.aux_queue_limit();
		// Only coalesce when the queue is full so normal unaccelerated micro-packets (2px),
		// homing separation, and [-127, 127] packet boundaries stay intact.
		let (mut rx, mut ry) = if !is_edge
			&& self.aux_tail_coalescible
			&& (dx != 0 || dy != 0)
			&& self.aux_byte_count() + pkt_len > limit
		{
			let rem = self.coalesce_aux_motion(dx, dy, self.aux_buttons);
			if rem.0 == 0 && rem.1 == 0 {
				return;
			}
			rem
		} else {
			(dx, dy)
		};
		loop {
			let sx = rx.clamp(-127, 127);
			let sy = ry.clamp(-127, 127);
			rx -= sx;
			ry -= sy;
			let last = rx == 0 && ry == 0;
			let b = if last { self.aux_buttons } else { prev };
			let b0 = 0x08 | (b & 7) | if sx < 0 { 0x10 } else { 0 } | if sy < 0 { 0x20 } else { 0 };
			self.make_aux_room(pkt_len);
			if self.aux_byte_count() + pkt_len > limit {
				// Never push partial PS/2 bytes or exceed the packet-aligned queue cap.
				self.aux_tail_coalescible = false;
				return;
			}
			self.enqueue(b0, true);
			self.enqueue(sx as u8, true);
			self.enqueue(sy as u8, true);
			if pkt_len == 4 {
				self.enqueue(0, true);
			}
			if last {
				self.aux_tail_coalescible = !is_edge;
				break;
			}
		}
	}

	/// One IntelliMouse wheel packet per up to 8 notches: `z` > 0 scrolls toward the user (down).
	/// False when the guest never switched the mouse to the wheel protocol.
	pub fn push_mouse_wheel(&mut self, z: i32, buttons: u8) -> bool {
		if !self.aux_enabled || !self.aux_reporting || self.aux_device_id != 3 {
			return false;
		}
		self.aux_buttons = buttons & 7;
		self.aux_tail_coalescible = false;
		let limit = self.aux_queue_limit();
		let mut left = z;
		while left != 0 {
			let step = left.clamp(-8, 7);
			left -= step;
			self.make_aux_room(4);
			if self.aux_byte_count() + 4 > limit {
				return false;
			}
			self.enqueue(0x08 | self.aux_buttons, true);
			self.enqueue(0, true);
			self.enqueue(0, true);
			self.enqueue(step as u8, true);
		}
		true
	}

	/// Bytes waiting in the 8042 output queue, and how many of them came from the mouse.
	pub fn kbd_queue_len(&self) -> (usize, usize) {
		(self.kbd_queue.len(), self.aux_count)
	}

	/// The PS/2 mouse protocol: 0 for 3-byte packets, 3 for IntelliMouse 4-byte packets.
	pub fn aux_device_id(&self) -> u8 {
		self.aux_device_id
	}

	pub fn set_aux_device_id(&mut self, id: u8) {
		self.aux_device_id = if id == 3 { 3 } else { 0 };
	}

	pub fn aux_reporting(&self) -> bool {
		self.aux_enabled && self.aux_reporting
	}

	pub fn set_aux_state(&mut self, enabled: bool, reporting: bool, irq12: Option<bool>) {
		self.aux_enabled = enabled;
		self.aux_reporting = reporting;
		if enabled {
			self.kbd_command &= !0x20;
		} else {
			self.kbd_command |= 0x20;
		}
		match irq12 {
			Some(true) => self.kbd_command |= 2,
			Some(false) => self.kbd_command &= !2,
			None => {}
		}
	}

	pub fn aux_enabled(&self) -> bool {
		self.aux_enabled
	}

	/// Repairs the `wince3.vds.br` mid-packet PS/2 state where slave PIC IRQ12 (`0x10`) is
	/// latched with an empty `kbd_queue` (`auxDeviceId == 0`, `lastByte == 0`, `lastIsAux`).
	/// Enqueues three zero bytes so the stale IRQ12 read completes a full 3-byte packet and
	/// subsequent packets stay byte-aligned.
	pub fn align_wince_aux_phase_if_needed(&mut self) -> bool {
		if self.aux_device_id == 0
			&& self.aux_enabled
			&& self.aux_reporting
			&& self.kbd_last == 0
			&& self.kbd_last_aux
			&& self.kbd_queue.is_empty()
			&& (self.pic[1].irr & 0x10) != 0
		{
			self.aux_tail_coalescible = false;
			self.enqueue(0, true);
			self.enqueue(0, true);
			self.enqueue(0, true);
			return true;
		}
		// Flush stale complete 4-byte IntelliMouse packets captured in WinCE 4.2/5.0/6.0 snapshots
		// (4..48 bytes full, e.g. wince600.vds.br carries 4 stale bytes) so the cursor stays centered.
		// Preserve shorter/in-flight queues such as wince800's 3-byte packet (lastByte == 0x08).
		if self.aux_device_id == 3
			&& self.aux_enabled
			&& self.aux_reporting
			&& self.aux_count >= 4
			&& (self.aux_count % 4) == 0
			&& self.aux_pkt_rem == 0
		{
			self.kbd_queue.retain(|e| !e.aux);
			self.aux_count = 0;
			self.aux_tail_coalescible = false;
			self.pic[1].irr &= !0x10;
			self.sync_slave_cascade();
			return true;
		}
		false
	}

	/// See repairInterruptStateAfterRestore in memory.ts: drop stale in-service bits when the
	/// CPU was idle at capture, and re-raise IRQ 1/12 for a byte already waiting.
	pub fn repair_after_restore(&mut self, cpu_idle: bool) {
		if cpu_idle {
			self.pic[0].isr = 0;
			self.pic[1].isr = 0;
		}
		self.sync_slave_cascade();
		if self.kbd_pending >= 0xF0 {
			self.kbd_pending = 0;
		}
		if let Some(h) = self.kbd_queue.front().copied() {
			if h.aux {
				if self.pic[1].irr & 0x10 == 0 && self.pic[1].isr & 0x10 == 0 {
					self.raise_8042(true);
				}
			} else if self.pic[0].irr & 2 == 0 && self.pic[0].isr & 2 == 0 {
				self.raise_8042(false);
			}
		}
	}

	fn aux_byte(&mut self, v: u8) {
		self.aux_tail_coalescible = false;
		if self.aux_expect != 0 {
			let cmd = self.aux_expect;
			self.aux_expect = 0;
			// Reset (0xFF) aborts an interrupted parameter phase instead of being consumed as data.
			if v != 0xFF {
				if cmd == 0xF3 {
					self.aux_sample_rate = v;
					self.aux_rates = [self.aux_rates[1], self.aux_rates[2], v];
					if self.aux_rates == [200, 100, 80] {
						self.aux_device_id = 3;
					}
				} else if cmd == 0xE8 {
					self.aux_resolution = v & 3;
				}
				self.enqueue(0xFA, true);
				return;
			}
		}
		match v {
			0xFF => {
				self.aux_reporting = false;
				self.aux_device_id = 0;
				self.aux_rates = [0; 3];
				self.aux_sample_rate = 100;
				self.aux_resolution = 2;
				self.aux_scaling21 = false;
				self.aux_remote = false;
				// Flush any unread stale mouse packets so i8042prt reads 0xFA/0xAA/0x00 cleanly.
				self.kbd_queue.retain(|e| !e.aux);
				self.aux_count = 0;
				self.enqueue(0xFA, true);
				self.enqueue(0xAA, true);
				self.enqueue(0x00, true);
			}
			0xF6 => {
				self.aux_reporting = false;
				self.aux_sample_rate = 100;
				self.aux_resolution = 2;
				self.aux_scaling21 = false;
				self.aux_remote = false;
				self.enqueue(0xFA, true);
			}
			0xF5 => {
				self.aux_reporting = false;
				self.enqueue(0xFA, true);
			}
			0xF4 => {
				self.aux_reporting = true;
				self.enqueue(0xFA, true);
			}
			0xF3 | 0xE8 => {
				self.aux_expect = v;
				self.enqueue(0xFA, true);
			}
			0xF2 => {
				self.enqueue(0xFA, true);
				self.enqueue(self.aux_device_id, true);
			}
			0xF0 => {
				self.aux_remote = true;
				self.enqueue(0xFA, true);
			}
			0xEA => {
				self.aux_remote = false;
				self.enqueue(0xFA, true);
			}
			0xEB => {
				self.enqueue(0xFA, true);
				self.enqueue(0x08 | (self.aux_buttons & 7), true);
				self.enqueue(0, true);
				self.enqueue(0, true);
				if self.aux_device_id == 3 {
					self.enqueue(0, true);
				}
			}
			0xE9 => {
				let st = if self.aux_remote { 0x40 } else { 0 } | if self.aux_reporting { 0x20 } else { 0 } | if self.aux_scaling21 { 0x10 } else { 0 } | (self.aux_buttons & 7);
				self.enqueue(0xFA, true);
				self.enqueue(st, true);
				self.enqueue(self.aux_resolution, true);
				self.enqueue(self.aux_sample_rate, true);
			}
			0xE7 => {
				self.aux_scaling21 = true;
				self.enqueue(0xFA, true);
			}
			0xE6 => {
				self.aux_scaling21 = false;
				self.enqueue(0xFA, true);
			}
			_ => self.enqueue(0xFA, true),
		}
	}

	/// Records a UART 0x3FD (LSR) status read. Returns `true` once consecutive empty
	/// polls reach `UART_LSR_IDLE_POLL_THRESHOLD`, signaling callers to yield/throttle
	/// busy-poll guests such as CP/M-86.
	pub fn record_uart_lsr_poll(&mut self, rx_ready: bool) -> bool {
		if rx_ready {
			self.uart_lsr_empty_polls = 0;
			false
		} else {
			self.uart_lsr_empty_polls = self.uart_lsr_empty_polls.saturating_add(1);
			self.uart_lsr_empty_polls >= UART_LSR_IDLE_POLL_THRESHOLD
		}
	}

	/// Resets the consecutive empty UART 0x3FD (LSR) poll counter.
	pub fn reset_uart_lsr_polls(&mut self) {
		self.uart_lsr_empty_polls = 0;
	}

	/// Returns the number of consecutive empty UART 0x3FD (LSR) polls.
	pub fn uart_lsr_empty_polls(&self) -> u32 {
		self.uart_lsr_empty_polls
	}

	/// Ports this chipset decodes.
	pub fn owns_port(port: u16) -> bool {
		matches!(port, 0x20 | 0x21 | 0xA0 | 0xA1 | 0x40..=0x43 | 0x60 | 0x61 | 0x64 | 0x70 | 0x71 | 0x92 | 0x3F0..=0x3F5 | 0x3F7)
	}

	pub fn in8(&mut self, port: u16) -> u8 {
		match port {
			0x20 => self.pic[0].read_command(),
			0x21 => self.pic[0].imr,
			0xA0 => self.pic[1].read_command(),
			0xA1 => self.pic[1].imr,
			0x40..=0x42 => self.pit.read_channel((port - 0x40) as usize),
			0x60 => {
				if let Some(e) = self.kbd_queue.pop_front() {
					if e.aux {
						self.aux_count = self.aux_count.saturating_sub(1);
						let pkt_len = self.aux_packet_len() as u8;
						if self.aux_pkt_rem == 0 {
							self.aux_pkt_rem = pkt_len.saturating_sub(1);
						} else {
							self.aux_pkt_rem = self.aux_pkt_rem.saturating_sub(1);
						}
						if self.aux_count == 0 || self.aux_count <= self.aux_pkt_rem as usize {
							self.aux_tail_coalescible = false;
						}
					}
					self.kbd_last = e.byte;
					self.kbd_last_aux = e.aux;
					if !self.kbd_queue.is_empty() {
						// Do not split an active polled multi-byte AUX response (e.g. reset 0xFA/0xAA/0x00)
						// by pulling a trailing keyboard byte in front of the remaining AUX bytes.
						if self.kbd_queue[0].aux && !self.aux_irq_deliverable() && !e.aux {
							if let Some(k) = self.kbd_queue.iter().position(|q| !q.aux) {
								if k > 0 {
									let e = self.kbd_queue.remove(k).unwrap();
									self.kbd_queue.push_front(e);
								}
							}
						} else if !self.kbd_queue[0].aux && !self.kbd_irq_deliverable() && e.aux {
							if let Some(k) = self.kbd_queue.iter().position(|q| q.aux) {
								if k > 0 {
									let e = self.kbd_queue.remove(k).unwrap();
									self.kbd_queue.push_front(e);
								}
							}
						}
						let a = self.kbd_queue[0].aux;
						if (a && self.aux_irq_deliverable()) || (!a && self.kbd_irq_deliverable()) {
							self.raise_8042(a);
						}
					}
				}
				self.kbd_last
			}
			0x61 => {
				self.refresh ^= 0x10;
				(self.port61 & !0x10) | self.refresh
			}
			0x64 => {
				let has = !self.kbd_queue.is_empty();
				let aux = has && self.kbd_queue[0].aux;
				(has as u8) | if aux { 0x20 } else { 0 } | 0x14
			}
			0x71 => self.read_cmos(self.cmos_index),
			0x92 => {
				if self.a20 {
					2
				} else {
					0
				}
			}
			0x3F0..=0x3F7 => self.fdc_read(port),
			_ => 0xFF,
		}
	}

	pub fn out8(&mut self, port: u16, v: u8) {
		match port {
			0x20 => self.pic[0].write_command(v),
			0x21 => {
				self.pic[0].write_data(v);
				self.tick_8042();
			}
			0xA0 => {
				self.pic[1].write_command(v);
				self.sync_slave_cascade();
			}
			0xA1 => {
				self.pic[1].write_data(v);
				self.sync_slave_cascade();
				self.tick_8042();
			}
			0x40..=0x42 => self.pit.write_channel((port - 0x40) as usize, v),
			0x43 => self.pit.write_control(v),
			0x60 => self.kbd_data_write(v),
			0x61 => self.port61 = v,
			0x64 => self.kbd_command_write(v),
			0x70 => self.cmos_index = v & 0x7F,
			0x71 => self.cmos[self.cmos_index as usize] = v,
			0x92 => {
				self.a20 = v & 2 != 0;
				if v & 1 != 0 {
					self.irq_out.reset = true;
				}
			}
			0x3F0..=0x3F7 => self.fdc_write(port, v),
			_ => {}
		}
	}

	fn kbd_data_write(&mut self, v: u8) {
		let cmd = self.kbd_pending;
		self.kbd_pending = 0;
		match cmd {
			0x60 => {
				self.kbd_command = v;
				self.aux_enabled = v & 0x20 == 0;
				if let Some(h) = self.kbd_queue.front().copied() {
					self.raise_8042(h.aux);
				}
				return;
			}
			0xD1 => {
				self.a20 = v & 2 != 0;
				return;
			}
			0xD2 => {
				self.enqueue(v, false);
				return;
			}
			0xD3 => {
				self.enqueue(v, true);
				return;
			}
			0xD4 => {
				// Writing to the auxiliary device enables the aux clock (clears command bit 5),
				// matching real 8042 hardware so i8042prt reset/init works even after 0xA7.
				self.aux_enabled = true;
				self.kbd_command &= !0x20;
				self.aux_byte(v);
				return;
			}
			_ => {}
		}
		if self.kbd_expect != 0 {
			let p = self.kbd_expect;
			self.kbd_expect = 0;
			self.enqueue(0xFA, false);
			if p == 0xF0 && v == 0 {
				self.enqueue(0x02, false);
			}
			return;
		}
		match v {
			0xFF => {
				// Clear stale keyboard bytes and expected-parameter state while keeping aux entries.
				self.kbd_queue.retain(|e| e.aux);
				self.kbd_expect = 0;
				self.enqueue(0xFA, false);
				self.enqueue(0xAA, false);
			}
			0xF2 => {
				self.enqueue(0xFA, false);
				self.enqueue(0xAB, false);
				let id = if self.kbd_command & 0x40 != 0 { 0x41 } else { 0x83 };
				self.enqueue(id, false);
			}
			0xEE => self.enqueue(0xEE, false),
			0xED | 0xF0 | 0xF3 => {
				self.kbd_expect = v;
				self.enqueue(0xFA, false);
			}
			_ => self.enqueue(0xFA, false),
		}
	}

	fn kbd_command_write(&mut self, v: u8) {
		self.kbd_pending = 0;
		if v & 0xF0 == 0xF0 && v & 1 == 0 {
			self.irq_out.reset = true;
			return;
		}
		match v {
			0x20 => {
				let c = self.kbd_command;
				self.enqueue(c, false);
			}
			0xC0 => self.enqueue(0x80, false),
			0xD0 => {
				let o = 1 | if self.a20 { 2 } else { 0 };
				self.enqueue(o, false);
			}
			0x60 | 0xD1 | 0xD2 | 0xD3 | 0xD4 => self.kbd_pending = v,
			0xA7 => {
				self.aux_enabled = false;
				self.kbd_command |= 0x20;
			}
			0xA8 => {
				self.aux_enabled = true;
				self.kbd_command &= !0x20;
				if self.kbd_queue.front().is_some_and(|q| q.aux) {
					self.raise_8042(true);
				}
			}
			0xA9 | 0xAB => self.enqueue(0, false),
			0xAA => self.enqueue(0x55, false),
			0xAD => self.kbd_command |= 0x10,
			0xAE => {
				self.kbd_command &= !0x10;
				if let Some(h) = self.kbd_queue.front().copied() {
					if !h.aux {
						self.raise_8042(false);
					} else if self.kbd_command & 0x20 == 0 {
						self.raise_8042(true);
					}
				}
			}
			0xDD => self.a20 = false,
			0xDF => self.a20 = true,
			_ => {}
		}
	}

	fn fdc_irq(&mut self) {
		if self.fdc_dor & 8 != 0 {
			self.raise_irq(6);
		}
	}

	fn fdc_reset(&mut self) {
		self.fdc_cmd = 0;
		self.fdc_param_expected = 0;
		self.fdc_params.clear();
		self.fdc_result.clear();
		self.fdc_sense.clear();
		self.fdc_cyl = [0; 4];
		for d in 0..4 {
			self.fdc_sense.push_back((0xC0 | d, 0));
		}
		self.fdc_irq();
	}

	fn fdc_read(&mut self, port: u16) -> u8 {
		match port {
			0x3F2 => self.fdc_dor,
			0x3F4 => {
				if !self.fdc_result.is_empty() {
					0xD0
				} else if self.fdc_param_expected > 0 {
					0x90
				} else {
					0x80
				}
			}
			0x3F5 => self.fdc_result.pop_front().unwrap_or(0),
			0x3F7 => 0x00,
			_ => 0,
		}
	}

	fn fdc_write(&mut self, port: u16, v: u8) {
		match port {
			0x3F2 => {
				let prev = self.fdc_dor & 4 != 0;
				let next = v & 4 != 0;
				self.fdc_dor = v;
				if !prev && next {
					self.fdc_reset();
				} else if !next {
					self.fdc_cmd = 0;
					self.fdc_param_expected = 0;
					self.fdc_params.clear();
					self.fdc_result.clear();
				}
			}
			0x3F4 => {
				if v & 0x80 != 0 {
					self.fdc_reset();
				}
			}
			0x3F5 => self.fdc_data(v),
			0x3F7 => self.fdc_ccr = v,
			_ => {}
		}
	}

	fn fdc_data(&mut self, v: u8) {
		if self.fdc_param_expected > 0 {
			self.fdc_params.push(v);
			if self.fdc_params.len() >= self.fdc_param_expected {
				let cmd = self.fdc_cmd;
				let params = std::mem::take(&mut self.fdc_params);
				self.fdc_param_expected = 0;
				self.fdc_exec(cmd, &params);
			}
			return;
		}
		self.fdc_result.clear();
		self.fdc_params.clear();
		self.fdc_cmd = v;
		match v & 0x1F {
			0x03 | 0x0F => self.fdc_param_expected = 2,
			0x04 | 0x07 => self.fdc_param_expected = 1,
			0x13 => self.fdc_param_expected = 3,
			_ => self.fdc_exec(v, &[]),
		}
	}

	fn fdc_exec(&mut self, cmd: u8, p: &[u8]) {
		match cmd & 0x1F {
			0x08 => match self.fdc_sense.pop_front() {
				Some((st0, pcn)) => {
					self.fdc_result.push_back(st0);
					self.fdc_result.push_back(pcn);
				}
				None => self.fdc_result.push_back(0x80),
			},
			0x10 => self.fdc_result.push_back(0x90),
			0x03 | 0x13 => {}
			0x07 => {
				let d = p[0] & 3;
				self.fdc_cyl[d as usize] = 0;
				self.fdc_sense.push_back((0x20 | d, 0));
				self.fdc_irq();
			}
			0x0F => {
				let d = p[0] & 3;
				self.fdc_cyl[d as usize] = p[1];
				self.fdc_sense.push_back((0x20 | d, p[1]));
				self.fdc_irq();
			}
			0x04 => {
				let d = p[0] & 3;
				let trk0 = if d == 0 && self.fdc_cyl[0] == 0 { 0x10 } else { 0 };
				self.fdc_result.push_back(0x28 | trk0 | (p[0] & 7));
			}
			0x0E => {
				for _ in 0..10 {
					self.fdc_result.push_back(0);
				}
			}
			0x14 => self.fdc_result.push_back(if cmd & 0x80 != 0 { 0x10 } else { 0 }),
			_ => self.fdc_result.push_back(0x80),
		}
	}

	/// Periodic or update-ended RTC interrupt (IRQ 8) when enabled in status register B.
	/// `allow_uie` gates UIE (`0x10`) to 1 Hz virtual time while PIE (`0x40`) fires on timer ticks.
	pub fn tick_rtc_with_uie(&mut self, allow_uie: bool) -> bool {
		let b = self.cmos[0x0B];
		let mut f = 0;
		if b & 0x40 != 0 {
			f |= 0x40;
		}
		if allow_uie && (b & 0x10 != 0) {
			f |= 0x10;
		}
		if f != 0 {
			self.cmos[0x0C] |= 0x80 | f;
			self.raise_irq(8);
			return true;
		}
		false
	}

	/// Periodic or update-ended RTC interrupt (IRQ 8) when enabled in status register B.
	pub fn tick_rtc(&mut self) -> bool {
		self.tick_rtc_with_uie(true)
	}

	fn read_cmos(&mut self, reg: u8) -> u8 {
		let now_ms = (crate::clock::wall_ms() as i128 + self.rtc_offset_ms as i128).max(0) as u64;
		let (s, m, h, wd, d, mo, y) = local_time_from_wall_ms(now_ms);
		match reg {
			0x00 => to_bcd(s),
			0x02 => to_bcd(m),
			0x04 => to_bcd(h),
			0x06 => wd as u8 + 1,
			0x07 => to_bcd(d),
			0x08 => to_bcd(mo),
			0x09 => to_bcd(y % 100),
			0x0A => {
				let ms = (now_ms % 1000) as u32;
				(self.cmos[0x0A] & 0x7F) | if ms >= 985 { 0x80 } else { 0 }
			}
			0x0C => {
				let v = self.cmos[0x0C];
				self.cmos[0x0C] = 0;
				v
			}
			0x32 | 0x37 => to_bcd(y / 100),
			_ => self.cmos[reg as usize & 0x7F],
		}
	}

	pub fn import(&mut self, v: &Value) {
		self.a20 = flag(v, "a20Enabled");
		self.pic[0].import(&v["picMaster"]);
		self.pic[1].import(&v["picSlave"]);
		self.pit.import(&v["pit"]);
		let k = &v["kbd"];
		self.kbd_queue.clear();
		self.aux_count = 0;
		self.aux_tail_coalescible = false;
		if let Some(q) = k["queue"].as_array() {
			for e in q {
				let aux = flag(e, "isAux");
				if aux {
					self.aux_count += 1;
				}
				self.kbd_queue.push_back(KbdEntry { byte: num(e, "byte") as u8, aux });
			}
		}
		self.kbd_last = num(k, "lastByte") as u8;
		self.kbd_last_aux = flag(k, "lastIsAux");
		self.kbd_pending = num(k, "pendingCommand") as u8;
		self.kbd_expect = num(k, "expectParam") as u8;
		self.kbd_command = num(k, "commandByte") as u8;
		self.aux_enabled = flag(k, "auxEnabled");
		self.aux_reporting = flag(k, "auxReporting");
		self.aux_sample_rate = num(k, "auxSampleRate") as u8;
		self.aux_resolution = num(k, "auxResolution") as u8;
		self.aux_scaling21 = flag(k, "auxScaling21");
		self.aux_remote = flag(k, "auxRemoteMode");
		self.aux_expect = num(k, "auxExpectParam") as u8;
		self.aux_buttons = num(k, "auxButtons") as u8;
		self.aux_device_id = if num(k, "auxDeviceId") as u8 == 3 { 3 } else { 0 };
		self.port61 = num(v, "port61") as u8;
		self.refresh = num(v, "refreshToggle") as u8;
		self.cmos_index = num(v, "cmosIndex") as u8 & 0x7F;
		let cm = bytes(v, "cmosRam");
		for (i, b) in cm.iter().enumerate().take(128) {
			self.cmos[i] = *b;
		}
		let f = &v["fdc"];
		self.fdc_dor = num(f, "dor") as u8;
		self.fdc_ccr = num(f, "ccr") as u8;
		self.fdc_cmd = num(f, "cmd") as u8;
		self.fdc_param_expected = num(f, "paramExpected") as usize;
		self.fdc_params = bytes(f, "params");
		self.fdc_result = bytes(f, "result").into();
		self.fdc_sense.clear();
		if let Some(s) = f["senseQueue"].as_array() {
			for e in s {
				let a = e[0].as_u64().unwrap_or(0) as u8;
				let b = e[1].as_u64().unwrap_or(0) as u8;
				self.fdc_sense.push_back((a, b));
			}
		}
		let cyl = bytes(f, "cyl");
		for i in 0..4 {
			self.fdc_cyl[i] = *cyl.get(i).unwrap_or(&0);
		}
	}

	pub fn export(&self, ram_size: usize) -> Value {
		self.export_u64(ram_size as u64)
	}

	pub fn export_u64(&self, ram_size: u64) -> Value {
		let kbd_queue: Vec<Value> = self.kbd_queue.iter().map(|e| serde_json::json!({ "byte": e.byte, "isAux": e.aux })).collect();
		let sense: Vec<Value> = self.fdc_sense.iter().map(|&(a, b)| serde_json::json!([a, b])).collect();
		serde_json::json!({
			"ramSize": ram_size,
			"a20Enabled": self.a20,
			"picMaster": self.pic[0].export(),
			"picSlave": self.pic[1].export(),
			"pit": self.pit.export(),
			"kbd": {
				"queue": kbd_queue,
				"lastByte": self.kbd_last,
				"lastIsAux": self.kbd_last_aux,
				"pendingCommand": self.kbd_pending,
				"expectParam": self.kbd_expect,
				"commandByte": self.kbd_command,
				"auxEnabled": self.aux_enabled,
				"auxReporting": self.aux_reporting,
				"auxSampleRate": self.aux_sample_rate,
				"auxResolution": self.aux_resolution,
				"auxScaling21": self.aux_scaling21,
				"auxRemoteMode": self.aux_remote,
				"auxExpectParam": self.aux_expect,
				"auxButtons": self.aux_buttons,
				"auxDeviceId": self.aux_device_id,
			},
			"port61": self.port61,
			"refreshToggle": self.refresh,
			"cmosIndex": self.cmos_index,
			"cmosRam": self.cmos.to_vec(),
			"fdc": {
				"dor": self.fdc_dor,
				"ccr": self.fdc_ccr,
				"cmd": self.fdc_cmd,
				"paramExpected": self.fdc_param_expected,
				"params": self.fdc_params,
				"result": self.fdc_result.iter().copied().collect::<Vec<u8>>(),
				"senseQueue": sense,
				"cyl": self.fdc_cyl.to_vec(),
			},
		})
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn poll_byte(chip: &mut Chipset) -> (u8, bool) {
		let st = chip.in8(0x64);
		assert_ne!(st & 0x01, 0, "expected output buffer full (OBF)");
		let aux = st & 0x20 != 0;
		(chip.in8(0x60), aux)
	}

	#[test]
	fn i8042_tick_apic_mode_skips_redundant_and_masked_raises() {
		let mut chip = Chipset::new(16 << 20);
		chip.out8(0x21, 0xFF);
		chip.out8(0xA1, 0xFF);
		// With default commandByte 0x45 (AUX_INT=0), tick_8042 must not pulse IRQ12.
		chip.out8(0x64, 0xD3);
		chip.out8(0x60, 0x5A);
		chip.irq_out.raise = 0;
		chip.tick_8042();
		assert_eq!(chip.irq_out.raise & (1 << 12), 0);

		// Enable AUX_INT=1; tick_8042 re-arms when irq_out is drained and skips when already pending.
		chip.set_aux_state(true, false, Some(true));
		chip.irq_out.raise = 0;
		chip.pic[1].irr = 0;
		chip.tick_8042();
		assert_ne!(chip.irq_out.raise & (1 << 12), 0);
		assert_ne!(chip.pic[1].irr & 0x10, 0);
		chip.pic[1].irr = 0;
		chip.tick_8042();
		assert_eq!(chip.pic[1].irr & 0x10, 0, "redundant tick_8042 skipped while IRQ12 raise is still pending");
	}

	#[test]
	fn i8042_enable_kbd_raises_waiting_aux_when_aux_enabled() {
		let mut chip = Chipset::new(16 << 20);
		chip.out8(0x21, 0xFF);
		chip.out8(0xA1, 0xFF);
		chip.set_aux_state(true, false, Some(true));
		chip.out8(0x64, 0xAD); // disable kbd
		chip.out8(0x64, 0xD3);
		chip.out8(0x60, 0xAA);
		chip.irq_out.raise = 0;
		chip.out8(0x64, 0xAE); // enable kbd with AUX head and aux enabled (cmd & 0x20 == 0)
		assert_ne!(chip.irq_out.raise & (1 << 12), 0);

		// With AUX disabled (0xA7), 0xAE must not raise IRQ12.
		chip.out8(0x64, 0xA7);
		chip.irq_out.raise = 0;
		chip.out8(0x64, 0xAE);
		assert_eq!(chip.irq_out.raise & (1 << 12), 0);
	}

	#[test]
	fn i8042_aux_reset_aborts_pending_param_and_preserves_polled_response() {
		let mut chip = Chipset::new(16 << 20);
		// Start 0xF3 (set sample rate) then interrupt with 0xFF (reset).
		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xF3);
		assert_eq!(poll_byte(&mut chip), (0xFA, true));

		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xFF);
		// Queue a keyboard scancode behind the reset reply while AUX_INT=0.
		chip.kbd_queue.push_back(KbdEntry { byte: 0x1C, aux: false });

		assert_eq!(poll_byte(&mut chip), (0xFA, true));
		assert_eq!(poll_byte(&mut chip), (0xAA, true));
		assert_eq!(poll_byte(&mut chip), (0x00, true));
		assert_eq!(poll_byte(&mut chip), (0x1C, false));
	}

	#[test]
	fn i8042prt_ps2_mouse_init_sequence_succeeds() {
		let mut chip = Chipset::new(16 << 20);
		chip.out8(0x64, 0x20);
		assert_eq!(poll_byte(&mut chip), (0x45, false));

		chip.out8(0x64, 0xA8); // enable aux
		chip.out8(0x64, 0xA9); // test aux port
		assert_eq!(poll_byte(&mut chip), (0x00, false));

		chip.out8(0x64, 0xD3); // aux loopback
		chip.out8(0x60, 0x5A);
		assert_eq!(poll_byte(&mut chip), (0x5A, true));

		chip.out8(0x64, 0xD4); // reset mouse
		chip.out8(0x60, 0xFF);
		assert_eq!(poll_byte(&mut chip), (0xFA, true));
		assert_eq!(poll_byte(&mut chip), (0xAA, true));
		assert_eq!(poll_byte(&mut chip), (0x00, true));

		// IntelliMouse knock: 200, 100, 80 -> device ID 3.
		for rate in [200u8, 100, 80] {
			chip.out8(0x64, 0xD4);
			chip.out8(0x60, 0xF3);
			assert_eq!(poll_byte(&mut chip), (0xFA, true));
			chip.out8(0x64, 0xD4);
			chip.out8(0x60, rate);
			assert_eq!(poll_byte(&mut chip), (0xFA, true));
		}
		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xF2);
		assert_eq!(poll_byte(&mut chip), (0xFA, true));
		assert_eq!(poll_byte(&mut chip), (0x03, true));

		// Enable IRQ12 in command byte and enable data reporting.
		chip.out8(0x64, 0x60);
		chip.out8(0x60, 0x47);
		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xF4);
		assert_eq!(poll_byte(&mut chip), (0xFA, true));
		assert!(chip.aux_reporting());
		assert_eq!(chip.aux_device_id(), 3);
	}

	#[test]
	fn i8042_d4_enables_aux_and_reset_flushes_stale_aux_bytes() {
		let mut chip = Chipset::new(16 << 20);
		chip.set_aux_state(true, true, Some(false));
		// Queue a stale mouse movement packet and disable aux via 0xA7.
		chip.push_mouse(5, -3, 1);
		chip.out8(0x64, 0xA7);
		assert!(!chip.aux_enabled());
		assert_ne!(chip.kbd_command & 0x20, 0);

		// Sending 0xD4 + 0xFF must re-enable aux clock and flush stale movement bytes before 0xFA/0xAA/0x00.
		chip.out8(0x64, 0xD4);
		chip.out8(0x60, 0xFF);
		assert!(chip.aux_enabled());
		assert_eq!(chip.kbd_command & 0x20, 0);
		assert_eq!(poll_byte(&mut chip), (0xFA, true));
		assert_eq!(poll_byte(&mut chip), (0xAA, true));
		assert_eq!(poll_byte(&mut chip), (0x00, true));
		assert_eq!(chip.in8(0x64) & 0x01, 0);
	}

	#[test]
	fn pic_slave_cascade_delivers_when_master_irr2_was_cleared() {
		let mut chip = Chipset::new(16 << 20);
		chip.pic[0].vector_base = 0x40;
		chip.pic[1].vector_base = 0x48;
		chip.pic[0].imr = 0xD0; // IRQ 0,1,2,3,5 unmasked
		chip.pic[1].imr = 0x6E; // IRQ 8, 12 unmasked
		// Simulate stale state where slave IRR has IRQ 12 (0x10) pending while master IRR2 is 0.
		chip.pic[0].irr = 0;
		chip.pic[1].irr = 0x10;
		assert!(chip.has_pending_irq());
		assert_eq!(chip.ack_irq(), Some(0x4C)); // vector 0x48 + 4 (IRQ 12)
	}

	#[test]
	fn pit_read_back_0xc2_returns_status_then_count_lo_hi() {
		let mut pit = Pit::default();
		// Program channel 0: lo/hi (access=3), mode 3, binary (0x36).
		pit.write_control(0x36);
		pit.write_channel(0, 0x34);
		// Only low byte written: null count bit (bit 6) must be set.
		pit.write_control(0xC2);
		let status_loading = pit.read_channel(0);
		assert_eq!(status_loading & 0x40, 0x40);
		assert_eq!(status_loading, 0xF6);
		// Reprogram channel 0 and load both bytes (0x1234).
		pit.write_control(0x36);
		assert!(pit.ch[0].latched_status.is_none());
		assert!(pit.ch[0].latched.is_none());
		pit.write_channel(0, 0x34);
		pit.write_channel(0, 0x12);
		// 8254 Read-Back Command 0xC2: latch status and count for channel 0.
		pit.write_control(0xC2);
		let status = pit.read_channel(0);
		assert_eq!(status & 0x40, 0);
		assert_eq!(status, 0xB6);
		let lo = pit.read_channel(0);
		let hi = pit.read_channel(0);
		assert_eq!((lo, hi), (0x23, 0x12)); // 0x1234 - 17 = 0x1223
	}

	#[test]
	fn pic_masked_slave_irq12_does_not_assert_cascade_or_spurious_irq15() {
		let mut chip = Chipset::new(16 << 20);
		chip.pic[0].vector_base = 0x40;
		chip.pic[1].vector_base = 0x48;
		chip.out8(0x21, 0x00); // master unmasked (including cascade IRQ 2)
		chip.out8(0xA1, 0xFF); // all slave IRQs masked

		// Masked IRQ 12 must not assert master IRQ 2 or trigger spurious IRQ 15.
		chip.raise_irq(12);
		assert_ne!(chip.pic[1].irr & 0x10, 0);
		assert_eq!(chip.pic[0].irr & 4, 0);
		assert!(!chip.has_pending_irq());
		assert_eq!(chip.ack_irq(), None);

		// Unmasking IRQ 12 asserts cascade IRQ 2; re-masking via 0xA1 clears cascade IRQ 2.
		chip.out8(0xA1, 0xEF);
		assert_ne!(chip.pic[0].irr & 4, 0);
		assert!(chip.has_pending_irq());
		chip.out8(0xA1, 0xFF);
		assert_eq!(chip.pic[0].irr & 4, 0);
		assert!(!chip.has_pending_irq());
		assert_eq!(chip.ack_irq(), None);

		// Lowering the only unmasked slave IRQ clears cascade even when a masked slave IRQ remains.
		chip.raise_irq(8); // masked
		chip.out8(0xA1, 0xEF); // unmask IRQ 12 only
		chip.raise_irq(12);
		assert_ne!(chip.pic[0].irr & 4, 0);
		chip.lower_irq(12);
		assert_ne!(chip.pic[1].irr & 0x01, 0);
		assert_eq!(chip.pic[0].irr & 4, 0);
		assert_eq!(chip.ack_irq(), None);

		// In-service slave IRQ 12 blocks a re-raised IRQ 12: master cascade must stay low
		// until slave EOI (otherwise master EOI before slave EOI triggers spurious IRQ 15).
		chip.lower_irq(8);
		chip.out8(0xA1, 0xEF);
		chip.raise_irq(12);
		assert_eq!(chip.ack_irq(), Some(0x4C)); // IRQ 12 now in service on slave + IRQ 2 on master
		chip.raise_irq(12); // re-raised while IRQ 12 is still in service
		assert_eq!(chip.pic[0].irr & 4, 0);
		chip.out8(0x20, 0x20); // master EOI before slave EOI
		assert!(!chip.has_pending_irq());
		assert_eq!(chip.ack_irq(), None); // must NOT return spurious IRQ 15 (0x4F)
		chip.out8(0xA0, 0x20); // slave EOI releases cascade for the pending IRQ 12
		assert_ne!(chip.pic[0].irr & 4, 0);
		assert_eq!(chip.ack_irq(), Some(0x4C));
	}

	#[test]
	fn i8042_disabled_kbd_port_suppresses_irq1_until_reenabled() {
		let mut chip = Chipset::new(16 << 20);
		chip.out8(0x21, 0x00);
		chip.out8(0xA1, 0x00);
		chip.kbd_command = 0x47; // IRQ1 + IRQ12 enabled
		chip.set_aux_state(true, true, Some(true));
		chip.out8(0x64, 0xAD); // disable keyboard interface (bit 4 = 0x10)
		assert_ne!(chip.kbd_command & 0x10, 0);

		chip.irq_out.raise = 0;
		chip.push_scancode(0x1E);
		assert_eq!(chip.pic[0].irr & 2, 0);
		assert_eq!(chip.irq_out.raise & 2, 0);
		chip.tick_8042();
		assert_eq!(chip.pic[0].irr & 2, 0);

		// Aux bytes must jump ahead of disabled keyboard bytes and still fire IRQ 12.
		chip.push_mouse(1, 0, 0);
		assert_ne!(chip.pic[1].irr & 0x10, 0);
		for _ in 0..3 {
			let (_, aux) = poll_byte(&mut chip);
			assert!(aux);
		}
		// Remaining disabled keyboard byte must still not raise IRQ 1.
		chip.pic[0].irr = 0;
		chip.irq_out.raise = 0;
		chip.tick_8042();
		assert_eq!(chip.pic[0].irr & 2, 0);

		// Re-enabling keyboard (0xAE) raises IRQ 1 and drains the queued scancode cleanly.
		chip.out8(0x64, 0xAE);
		assert_ne!(chip.pic[0].irr & 2, 0);
		assert_eq!(poll_byte(&mut chip), (0x1E, false));
	}

	#[test]
	fn i8042_keyboard_not_starved_behind_aux_homing_packets() {
		let mut chip = Chipset::new(16 << 20);
		chip.out8(0x21, 0x00);
		chip.out8(0xA1, 0x00);
		chip.kbd_command = 0x47;
		chip.set_aux_device_id(3); // 4-byte IntelliMouse packets
		chip.set_aux_state(true, true, Some(true));

		for i in 0..11 {
			chip.push_mouse(i + 1, 0, 0);
		}
		assert_eq!(chip.kbd_queue_len(), (44, 44));

		// Aligned queue: scancode jumps ahead of all 44 queued aux bytes without splitting any packet.
		chip.push_scancode(0x1E);
		assert_eq!(chip.kbd_queue_len(), (45, 44));
		assert_ne!(chip.pic[0].irr & 2, 0);
		assert_eq!(poll_byte(&mut chip), (0x1E, false));
		assert_eq!(chip.kbd_queue_len(), (44, 44));

		// Mid-packet: reading 1 byte leaves 3 in-flight bytes; next scancode must follow those 3 bytes
		// and precede the remaining 40 homing bytes.
		let (_, aux0) = poll_byte(&mut chip);
		assert!(aux0);
		assert_eq!(chip.kbd_queue_len(), (43, 43));
		chip.push_scancode(0x9E);
		assert_eq!(chip.kbd_queue_len(), (44, 43));
		for _ in 0..3 {
			assert!(poll_byte(&mut chip).1);
		}
		assert_eq!(poll_byte(&mut chip), (0x9E, false));
		assert_eq!(chip.kbd_queue_len(), (40, 40));
		for _ in 0..40 {
			assert!(poll_byte(&mut chip).1);
		}
		assert_eq!(chip.kbd_queue_len(), (0, 0));
	}

	#[test]
	fn pit_mode0_fires_once_and_wraps_modulo_65536() {
		let mut pit = Pit::default();
		pit.write_control(0x30); // ch 0, lo/hi, mode 0
		pit.write_channel(0, 0x10);
		pit.write_channel(0, 0x00);
		// Before terminal count: OUT bit 7 is 0.
		pit.write_control(0xE2);
		assert_eq!(pit.read_channel(0) & 0x80, 0);

		assert!(!pit.tick(10));
		assert_eq!(pit.ch[0].count, 6);
		assert!(pit.tick(10));
		assert_eq!(pit.ch[0].count, 0xFFFC);
		assert!(!pit.tick(0x10000));
		// After terminal count: OUT bit 7 is 1.
		pit.write_control(0xE2);
		assert_eq!(pit.read_channel(0) & 0x80, 0x80);
	}

	fn read_all_ps2_packets(chip: &mut Chipset, pkt_len: usize) -> Vec<(i32, i32, u8, i8)> {
		let mut raw = Vec::new();
		while chip.kbd_queue_len().0 > 0 {
			let b = chip.in8(0x60);
			raw.push(b);
		}
		assert_eq!(raw.len() % pkt_len, 0, "aux stream must be strictly packet-aligned");
		raw.chunks_exact(pkt_len)
			.map(|c| {
				assert_eq!(c[0] & 0x08, 0x08, "PS/2 sync bit 3 must stay set");
				let dx = if (c[0] & 0x10) != 0 { (c[1] as i32) - 256 } else { c[1] as i32 };
				let dy = if (c[0] & 0x20) != 0 { (c[2] as i32) - 256 } else { c[2] as i32 };
				let dz = if pkt_len == 4 { c[3] as i8 } else { 0 };
				(dx, dy, c[0] & 7, dz)
			})
			.collect()
	}

	#[test]
	fn push_mouse_coalesces_motion_flood_and_preserves_button_edges() {
		let mut chip = Chipset::new(16 << 20);
		// Keep IRQ12 masked so queue hits the 48-byte (16 x 3-byte packet) cap under flood.
		chip.out8(0xA1, 0xFF);
		chip.kbd_command = 0x45;
		chip.set_aux_state(true, true, Some(false));

		// Press left button, then flood 60 small pure-motion packets while holding it.
		chip.push_mouse(0, 0, 1);
		for _ in 0..60 {
			chip.push_mouse(2, -1, 1);
		}
		// Queue must stay packet-aligned and within the 48-byte cap (no overflow, no eviction of edge).
		assert_eq!(chip.kbd_queue_len(), (48, 48));
		// Release left button; queue stays strictly 3-byte aligned at 48 bytes.
		chip.push_mouse(0, 0, 0);
		assert_eq!(chip.kbd_queue_len(), (48, 48));

		let pkts = read_all_ps2_packets(&mut chip, 3);
		assert_eq!(pkts.len(), 16);
		// Initial press packet preserved at the front.
		assert_eq!(pkts[0], (0, 0, 1, 0));
		// Final release packet preserved at the end.
		assert_eq!(pkts[15], (0, 0, 0, 0));
		// Every packet stays strictly inside [-127, 127].
		for (dx, dy, _, _) in &pkts {
			assert!((-127..=127).contains(dx));
			assert!((-127..=127).contains(dy));
		}
		// One pure-motion packet (2, -1) was evicted to make room for the release edge;
		// the remaining 14 motion packets stay coalesced and preserve sign/ratio.
		let sum_x: i32 = pkts.iter().map(|p| p.0).sum();
		let sum_y: i32 = pkts.iter().map(|p| p.1).sum();
		assert_eq!((sum_x, sum_y), (118, -59));
	}

	#[test]
	fn push_mouse_is_packet_atomic_under_full_queue() {
		let mut chip = Chipset::new(16 << 20);
		// Keep IRQ12 masked so queue uses the smaller 48-byte (16 x 3-byte packet) cap.
		chip.out8(0xA1, 0xFF);
		chip.kbd_command = 0x45;
		chip.set_aux_state(true, true, Some(false));

		// Fill with alternating button edges so eviction must stay packet-aligned.
		for i in 0..30 {
			let btn = (i & 1) as u8;
			chip.push_mouse(1, 0, btn);
			assert_eq!(chip.kbd_queue_len().1 % 3, 0);
			assert!(chip.kbd_queue_len().1 <= 48);
		}

		let pkts = read_all_ps2_packets(&mut chip, 3);
		assert_eq!(pkts.len(), 16);
	}

	#[test]
	fn push_mouse_coalesces_4byte_intellimouse_without_touching_wheel() {
		let mut chip = Chipset::new(16 << 20);
		// Keep IRQ12 masked so queue uses the 48-byte (12 x 4-byte packet) cap.
		chip.out8(0xA1, 0xFF);
		chip.kbd_command = 0x45;
		chip.set_aux_device_id(3);
		chip.set_aux_state(true, true, Some(false));

		// Fill with 10 pure-motion packets, then a wheel packet, then 3 more motion packets.
		for _ in 0..10 {
			chip.push_mouse(1, 0, 0);
		}
		assert!(chip.push_mouse_wheel(2, 0));
		chip.push_mouse(3, 2, 0);
		chip.push_mouse(4, -5, 0);
		chip.push_mouse(1, 1, 0);
		assert_eq!(chip.kbd_queue_len(), (48, 48));

		let pkts = read_all_ps2_packets(&mut chip, 4);
		assert_eq!(pkts.len(), 12);
		assert_eq!(pkts[10], (0, 0, 0, 2), "wheel packet must remain intact");
		assert_eq!(pkts[11], (8, -2, 0, 0), "motion packets after wheel coalesce cleanly");
	}

	#[test]
	fn pit_out_bit_parity_across_modes_0_2_3_and_snapshot_roundtrip() {
		let mut pit = Pit::default();
		// Mode 0 before firing (reload 0x40 > read-back advance of 17 ticks): out_bit (0x80) must be 0.
		pit.write_control(0x30);
		pit.write_channel(0, 0x40);
		pit.write_channel(0, 0x00);
		pit.write_control(0xC2);
		let s0_low = pit.read_channel(0);
		assert_eq!(s0_low & 0x80, 0);
		let _ = (pit.read_channel(0), pit.read_channel(0));
		assert_eq!(pit.export()["channels"][0]["outHigh"], serde_json::json!(false));

		// Mode 0 after firing: out_bit must be 0x80 and survive export/import.
		pit.ch[0].fired = true;
		let exported = pit.export();
		assert_eq!(exported["channels"][0]["outHigh"], serde_json::json!(true));
		let mut restored = Pit::default();
		restored.import(&exported);
		restored.write_control(0xC2);
		assert_eq!(restored.read_channel(0) & 0x80, 0x80);

		// Modes 2 and 3 always report out_bit = 0x80 (matching memory.ts outHigh !== false).
		for mode in [2u8, 3u8] {
			let mut p = Pit::default();
			p.write_control(0x30 | (mode << 1));
			p.write_channel(0, 0x34);
			p.write_channel(0, 0x12);
			p.write_control(0xC2);
			assert_eq!(p.read_channel(0) & 0x80, 0x80, "mode {mode} out_bit");
			let exp = p.export();
			assert_eq!(exp["channels"][0]["outHigh"], serde_json::json!(true));
			let mut imp = Pit::default();
			imp.import(&exp);
			imp.write_control(0xC2);
			assert_eq!(imp.read_channel(0) & 0x80, 0x80, "mode {mode} restored out_bit");
		}
	}

	#[test]
	fn align_wince_aux_phase_pads_only_interrupted_3byte_packet() {
		let mut chip = Chipset::new(16 << 20);
		chip.set_aux_state(true, true, Some(true));
		chip.kbd_last = 0;
		chip.kbd_last_aux = true;
		chip.pic[1].irr = 0x10;
		assert!(chip.align_wince_aux_phase_if_needed());
		assert_eq!(chip.kbd_queue_len(), (3, 3));
		// Second call sees non-empty queue and does nothing.
		assert!(!chip.align_wince_aux_phase_if_needed());
		assert_eq!(chip.in8(0x60), 0);
		assert_eq!(chip.in8(0x60), 0);
		assert_eq!(chip.in8(0x60), 0);

		// Aligned snapshot with IRR12 clear must not be padded.
		chip.kbd_last = 0;
		chip.kbd_last_aux = true;
		chip.pic[1].irr = 0;
		assert!(!chip.align_wince_aux_phase_if_needed());
		assert_eq!(chip.kbd_queue_len(), (0, 0));

		// IntelliMouse (aux_device_id == 3) must not be padded.
		chip.set_aux_device_id(3);
		chip.pic[1].irr = 0x10;
		assert!(!chip.align_wince_aux_phase_if_needed());
		assert_eq!(chip.kbd_queue_len(), (0, 0));
	}

	#[test]
	fn push_scancode_translates_set1_to_set2_when_translation_disabled() {
		let mut chip = Chipset::new(16 << 20);
		// Translation enabled (bit 6 = 1): raw Set 1 bytes pass through unchanged.
		chip.kbd_command = 0x47;
		chip.push_scancode(0x1E); // 'A' make (Set 1)
		chip.push_scancode(0x9E); // 'A' break (Set 1)
		assert_eq!(chip.in8(0x60), 0x1E);
		assert_eq!(chip.in8(0x60), 0x9E);

		// Translation disabled (bit 6 = 0, e.g. WinCE CEPC): translate Set 1 -> Set 2.
		chip.kbd_command = 0x07;
		chip.push_scancode(0x1E); // 'A' make -> 0x1C
		chip.push_scancode(0x9E); // 'A' break -> 0xF0, 0x1C
		assert_eq!(chip.in8(0x60), 0x1C);
		assert_eq!(chip.in8(0x60), 0xF0);
		assert_eq!(chip.in8(0x60), 0x1C);

		// Extended prefix key (e.g. Right Arrow: 0xE0 0x4D make, 0xE0 0xCD break).
		chip.push_scancode(0xE0);
		chip.push_scancode(0x4D);
		chip.push_scancode(0xE0);
		chip.push_scancode(0xCD);
		assert_eq!(chip.in8(0x60), 0xE0);
		assert_eq!(chip.in8(0x60), 0x74);
		assert_eq!(chip.in8(0x60), 0xE0);
		assert_eq!(chip.in8(0x60), 0xF0);
		assert_eq!(chip.in8(0x60), 0x74);
	}

	#[test]
	fn align_wince_aux_phase_flushes_stale_intellimouse_queue_and_preserves_inflight_3byte() {
		let mut chip = Chipset::new(16 << 20);
		chip.set_aux_state(true, true, Some(true));
		chip.set_aux_device_id(3);
		// Queue 4 complete 4-byte IntelliMouse packets (16 bytes, aux_pkt_rem == 0) -> stale, flush.
		for _ in 0..4 {
			chip.push_mouse(1, 0, 0);
		}
		assert_eq!(chip.kbd_queue_len(), (16, 16));
		assert!(chip.align_wince_aux_phase_if_needed());
		assert_eq!(chip.kbd_queue_len(), (0, 0));

		// In-flight 3-byte packet (non-multiple of 4) must be preserved.
		chip.set_aux_device_id(0);
		chip.push_mouse(1, 0, 0);
		assert_eq!(chip.kbd_queue_len(), (3, 3));
		assert!(!chip.align_wince_aux_phase_if_needed());
		assert_eq!(chip.kbd_queue_len(), (3, 3));
	}
}
