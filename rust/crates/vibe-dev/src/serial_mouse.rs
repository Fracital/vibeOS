//! The Microsoft Serial Mouse on a COM1 8250/16550 UART (0x3F8-0x3FF, IRQ 4) and the
//! Microsoft Bus/InPort mouse (0x23C-0x23F, IRQ 5) of src/dos/serialMouse.ts, with the
//! sub-pixel accumulator and delta splitting of src/dos/mouseSync.ts they depend on.

use std::collections::VecDeque;

use serde_json::{Value, json};

use crate::device::{DevCtx, Device};
use crate::snapshot::{flag, num};

/// mouseSync.ts MAX_UNACCEL_MOUSE_STEP: Windows 1.01/3.1 MOUSE.DRV doubles any packet over
/// 3 mickeys, so host motion is cut into steps no larger than this.
pub const MAX_UNACCEL_MOUSE_STEP: i32 = 2;

/// Packet queue cap, a multiple of 3 so whole 3-byte packets drop together.
const MAX_RX_QUEUE: usize = 4095;
const MAX_INPORT_ACCUM: f64 = 4096.0;
const BDA_EQUIPMENT: usize = 0x0410;

/// SubpixelDeltaAccumulator: keeps the fractional part of scaled host deltas so slow motion
/// does not drift.
#[derive(Clone, Copy, Debug, Default)]
pub struct SubpixelDelta {
	pub rem_x: f64,
	pub rem_y: f64,
}

impl SubpixelDelta {
	pub fn add(&mut self, dx: f64, dy: f64) -> (f64, f64) {
		self.rem_x += dx;
		self.rem_y += dy;
		let ix = self.rem_x.trunc();
		let iy = self.rem_y.trunc();
		self.rem_x -= ix;
		self.rem_y -= iy;
		(ix, iy)
	}

	pub fn reset(&mut self) {
		self.rem_x = 0.0;
		self.rem_y = 0.0;
	}
}

/// splitMouseDelta: steps bounded to [-max_step, max_step] that sum to (dx, dy).
pub fn split_mouse_delta(dx: i32, dy: i32, max_step: i32) -> Vec<(i32, i32)> {
	let limit = max_step.max(1);
	let (mut rx, mut ry) = (dx, dy);
	let mut steps = Vec::new();
	while rx != 0 || ry != 0 {
		let sx = rx.clamp(-limit, limit);
		let sy = ry.clamp(-limit, limit);
		steps.push((sx, sy));
		rx -= sx;
		ry -= sy;
	}
	steps
}

fn clamp_step(v: f64, limit: f64) -> f64 {
	let n = v.trunc();
	if n > limit {
		limit
	} else if n < -limit {
		-limit
	} else {
		n
	}
}

fn r16(ram: &[u8], a: usize) -> u16 {
	u16::from_le_bytes([ram[a], ram[a + 1]])
}

fn w16(ram: &mut [u8], a: usize, v: u16) {
	ram[a..a + 2].copy_from_slice(&v.to_le_bytes());
}

#[derive(Clone, Debug)]
pub struct SerialMouse {
	pub base_port: u16,
	pub irq: u8,
	rx: VecDeque<u8>,
	dll: u8,
	dlm: u8,
	ier: u8,
	lcr: u8,
	mcr: u8,
	scr: u8,
	thre_pending: bool,
	last_buttons: u8,
	init_epoch: u32,
	pub mouse_attached: bool,
	frac: SubpixelDelta,
}

impl Default for SerialMouse {
	fn default() -> Self {
		Self::new(0x3F8, 4)
	}
}

impl SerialMouse {
	pub fn new(base_port: u16, irq: u8) -> SerialMouse {
		SerialMouse { base_port, irq, rx: VecDeque::new(), dll: 0x60, dlm: 0, ier: 0, lcr: 0x02, mcr: 0, scr: 0, thre_pending: false, last_buttons: 0, init_epoch: 0, mouse_attached: true, frac: SubpixelDelta::default() }
	}

	pub fn set_mouse_attached(&mut self, attached: bool) {
		self.mouse_attached = attached;
		if !attached {
			self.rx.clear();
			self.frac.reset();
		}
	}

	pub fn is_mouse_attached(&self) -> bool {
		self.mouse_attached
	}

	/// The BDA side of attachToMemory: the COM port base and a serial count of at least one
	/// in the equipment word, which DOS mouse drivers check before probing the UART.
	pub fn attach_bda(&self, ram: &mut [u8]) {
		if self.base_port == 0x3F8 {
			w16(ram, 0x400, 0x3F8);
		} else if self.base_port == 0x2F8 {
			w16(ram, 0x402, 0x2F8);
		}
		let eq = r16(ram, BDA_EQUIPMENT);
		if (eq >> 9) & 7 == 0 {
			w16(ram, BDA_EQUIPMENT, (eq & !0x0E00) | (1 << 9));
		}
	}

	pub fn reset(&mut self) {
		self.rx.clear();
		self.dll = 0x60;
		self.dlm = 0;
		self.ier = 0;
		self.lcr = 0x02;
		self.mcr = 0;
		self.scr = 0;
		self.thre_pending = false;
		self.last_buttons = 0;
		self.frac.reset();
	}

	pub fn is_listening(&self) -> bool {
		self.mouse_attached && (self.ier & 1 != 0)
	}

	pub fn has_pending_packet(&self) -> bool {
		!self.rx.is_empty()
	}

	pub fn is_lsr_port(&self, port: u16) -> bool {
		port == self.base_port.wrapping_add(5)
	}

	pub fn is_data_port(&self, port: u16) -> bool {
		port == self.base_port && self.lcr & 0x80 == 0
	}

	pub fn init_epoch(&self) -> u32 {
		self.init_epoch
	}

	pub fn reset_fraction(&mut self) {
		self.frac.reset();
	}

	fn enqueue_rx(&mut self, b: u8) {
		if self.rx.len() >= MAX_RX_QUEUE {
			self.rx.pop_front();
		}
		self.rx.push_back(b);
	}

	fn enqueue_packet(&mut self, b0: u8, b1: u8, b2: u8) {
		while self.rx.len() + 3 > MAX_RX_QUEUE {
			// Preserve any partial in-flight 3-byte packet (or 'M' byte) at the front plus the
			// next byte already visible to LSR polling, and drop the oldest complete queued packet.
			let rem = self.rx.len() % 3;
			let skip = if rem > 0 { rem } else { 3 };
			if self.rx.len() >= skip + 3 {
				self.rx.drain(skip..skip + 3);
			} else {
				break;
			}
		}
		self.rx.extend([b0, b1, b2]);
	}

	/// Re-raises IRQ 4 while unread RX bytes remain and the previous ISR is not in service.
	pub fn tick_with_isr(&mut self, ctx: &mut DevCtx, pic_master_isr: u8) {
		if !self.is_listening() || self.rx.is_empty() || self.mcr & 0x08 == 0 {
			return;
		}
		if self.irq < 8 && pic_master_isr & (1 << self.irq) != 0 {
			return;
		}
		ctx.irq.raise(self.irq);
	}

	/// OUT2 (MCR bit 3) gates the UART interrupt output to the PIC on PC hardware.
	fn update_irq(&self, ctx: &mut DevCtx) {
		let rda = self.ier & 1 != 0 && !self.rx.is_empty();
		let thre = self.ier & 2 != 0 && self.thre_pending;
		if self.mcr & 0x08 != 0 && (rda || thre) {
			ctx.irq.raise(self.irq);
		} else {
			ctx.irq.lower(self.irq);
		}
	}

	/// Host motion as 3-byte Microsoft packets (buttons bit 0 left, bit 1 right), split into
	/// small steps for short pure-motion deltas so the guest driver never applies its acceleration,
	/// and emitted directly without heap allocation or delaying button edges behind 2px micro-steps.
	pub fn on_pointer_move(&mut self, ctx: &mut DevCtx, dx: f64, dy: f64, buttons: u8, max_step: f64) {
		const MAX_SERIAL_UNACCEL_PACKETS: i32 = 12;
		if !self.mouse_attached {
			return;
		}
		let prev = self.last_buttons;
		let btn = buttons & 3;
		let (ix, iy) = self.frac.add(dx, dy);
		if ix == 0.0 && iy == 0.0 && btn == prev {
			return;
		}
		self.last_buttons = btn;
		let mut rx = ix as i32;
		let mut ry = iy as i32;
		if rx == 0 && ry == 0 {
			let b0 = 0x40 | ((btn & 1) << 5) | (((btn >> 1) & 1) << 4);
			self.enqueue_packet(b0, 0, 0);
			self.update_irq(ctx);
			return;
		}
		let unaccel = (max_step.trunc() as i32).clamp(1, 127);
		let max_delta = rx.abs().max(ry.abs());
		// On a button edge or long sweep, step up to 127 per packet so the click lands at the
		// exact destination without queuing dozens of 2px micro-packets in front of it.
		let limit = if btn != prev || max_delta > unaccel * MAX_SERIAL_UNACCEL_PACKETS {
			127
		} else {
			unaccel
		};
		while rx != 0 || ry != 0 {
			let sx = rx.clamp(-limit, limit);
			let sy = ry.clamp(-limit, limit);
			rx -= sx;
			ry -= sy;
			let sb = if rx == 0 && ry == 0 { btn } else { prev };
			let bx = sx as u8;
			let by = sy as u8;
			let b0 = 0x40 | ((sb & 1) << 5) | (((sb >> 1) & 1) << 4) | (((by >> 6) & 3) << 2) | ((bx >> 6) & 3);
			self.enqueue_packet(b0, bx & 0x3F, by & 0x3F);
		}
		self.update_irq(ctx);
	}

	pub fn in8(&mut self, ctx: &mut DevCtx, port: u16) -> u8 {
		let reg = port.wrapping_sub(self.base_port) & 7;
		let dlab = self.lcr & 0x80 != 0;
		match reg {
			0 => {
				if dlab {
					return self.dll;
				}
				let b = self.rx.pop_front().unwrap_or(0);
				self.update_irq(ctx);
				b
			}
			1 => {
				if dlab {
					self.dlm
				} else {
					self.ier
				}
			}
			2 => {
				if self.ier & 1 != 0 && !self.rx.is_empty() {
					return 0x04;
				}
				if self.ier & 2 != 0 && self.thre_pending {
					self.thre_pending = false;
					self.update_irq(ctx);
					return 0x02;
				}
				0x01
			}
			3 => self.lcr,
			4 => self.mcr,
			5 => 0x60 | (!self.rx.is_empty()) as u8,
			6 => {
				if self.mcr & 0x10 != 0 {
					let m = self.mcr;
					return if m & 2 != 0 { 0x10 } else { 0 } | if m & 1 != 0 { 0x20 } else { 0 } | if m & 4 != 0 { 0x40 } else { 0 } | if m & 8 != 0 { 0x80 } else { 0 };
				}
				if self.mouse_attached { 0x30 } else { 0x00 }
			}
			_ => self.scr,
		}
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) {
		let reg = port.wrapping_sub(self.base_port) & 7;
		let dlab = self.lcr & 0x80 != 0;
		match reg {
			0 => {
				if dlab {
					self.dll = v;
				} else if self.mcr & 0x10 != 0 {
					self.enqueue_rx(v);
					self.update_irq(ctx);
				} else {
					self.thre_pending = true;
					self.update_irq(ctx);
				}
			}
			1 => {
				if dlab {
					self.dlm = v;
				} else {
					let prev = self.ier;
					self.ier = v & 0x0F;
					if self.ier & 2 != 0 && prev & 2 == 0 {
						self.thre_pending = true;
					}
					self.update_irq(ctx);
				}
			}
			2 => {
				if v & 2 != 0 {
					self.rx.clear();
					self.update_irq(ctx);
				}
			}
			3 => self.lcr = v,
			4 => {
				let prev = self.mcr;
				self.mcr = v & 0x1F;
				let was = prev & 3 == 3;
				let now = self.mcr & 3 == 3;
				let rts_rose = prev & 2 == 0 && self.mcr & 2 != 0;
				// the mouse answers 'M' when DTR/RTS power it up, which is how drivers find it
				if self.mouse_attached && ((!was && now) || rts_rose) {
					self.rx.clear();
					self.frac.reset();
					self.init_epoch += 1;
					self.enqueue_rx(0x4D);
				}
				self.update_irq(ctx);
			}
			7 => self.scr = v,
			_ => {}
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"rxQueue": self.rx.iter().copied().collect::<Vec<u8>>(),
			"dll": self.dll,
			"dlm": self.dlm,
			"ier": self.ier,
			"lcr": self.lcr,
			"mcr": self.mcr,
			"scr": self.scr,
			"threIntPending": self.thre_pending,
			"lastButtons": self.last_buttons & 3,
			"mouseAttached": self.mouse_attached,
		})
	}

	pub fn import(&mut self, s: &Value) {
		self.rx = s["rxQueue"].as_array().map(|a| a.iter().map(|b| b.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default();
		self.dll = num(s, "dll") as u8;
		self.dlm = num(s, "dlm") as u8;
		self.ier = num(s, "ier") as u8;
		self.lcr = num(s, "lcr") as u8;
		self.mcr = num(s, "mcr") as u8;
		self.scr = num(s, "scr") as u8;
		self.thre_pending = flag(s, "threIntPending");
		self.last_buttons = num(s, "lastButtons") as u8 & 3;
		if let Some(attached) = s["mouseAttached"].as_bool() {
			self.mouse_attached = attached;
		}
		self.frac.reset();
		self.init_epoch += 1;
	}
}

impl Device for SerialMouse {
	fn name(&self) -> &'static str {
		"serialMouse"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(self.base_port, self.base_port + 7)]
	}

	fn port_in(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		if size != 1 {
			return None;
		}
		Some(self.in8(ctx, port) as u32)
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		if size != 1 {
			return false;
		}
		self.out8(ctx, port, value as u8);
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}

#[derive(Clone, Debug)]
pub struct InPortMouse {
	pub base_port: u16,
	pub irq: u8,
	addr: u8,
	mode: u8,
	id_toggle: bool,
	accum_dx: f64,
	accum_dy: f64,
	homing_active: bool,
	after_home: Option<(f64, f64, u8)>,
	buttons: u8,
	last_latched_buttons: u8,
	latched_status: u8,
	latched_dx: u8,
	latched_dy: u8,
	pub mouse_attached: bool,
	frac: SubpixelDelta,
}

impl Default for InPortMouse {
	fn default() -> Self {
		Self::new(0x23C, 5)
	}
}

impl InPortMouse {
	pub fn new(base_port: u16, irq: u8) -> InPortMouse {
		InPortMouse { base_port, irq, addr: 0, mode: 0, id_toggle: false, accum_dx: 0.0, accum_dy: 0.0, homing_active: false, after_home: None, buttons: 0, last_latched_buttons: 0, latched_status: 0, latched_dx: 0, latched_dy: 0, mouse_attached: true, frac: SubpixelDelta::default() }
	}

	pub fn set_mouse_attached(&mut self, attached: bool) {
		self.mouse_attached = attached;
		if !attached {
			self.reset();
		}
	}

	pub fn is_mouse_attached(&self) -> bool {
		self.mouse_attached
	}

	pub fn reset(&mut self) {
		let (b, i, attached) = (self.base_port, self.irq, self.mouse_attached);
		*self = InPortMouse::new(b, i);
		self.mouse_attached = attached;
	}

	pub fn is_listening(&self) -> bool {
		self.mouse_attached && (self.mode & 0x19 != 0)
	}

	pub fn reset_fraction(&mut self) {
		self.frac.reset();
	}

	fn status_byte(moved: bool, now: u8, prev: u8) -> u8 {
		let ch = now ^ prev;
		(if moved { 0x40 } else { 0 }) | if ch & 1 != 0 { 0x20 } else { 0 } | if ch & 4 != 0 { 0x10 } else { 0 } | if ch & 2 != 0 { 0x08 } else { 0 } | if now & 1 != 0 { 0x04 } else { 0 } | if now & 4 != 0 { 0x02 } else { 0 } | if now & 2 != 0 { 0x01 } else { 0 }
	}

	/// InPortMouse.tick: re-raises IRQ 5 while motion or button changes remain unlatched.
	/// `pic_master_isr` is memory.picMaster.isr: no new IRQ while the previous ISR runs.
	pub fn tick_with_isr(&mut self, ctx: &mut DevCtx, pic_master_isr: u8) {
		if !self.mouse_attached {
			return;
		}
		if self.mode & 0x20 != 0 || self.mode & 0x19 == 0 {
			return;
		}
		if self.accum_dx == 0.0 && self.accum_dy == 0.0 && self.after_home.is_none() && self.buttons == self.last_latched_buttons {
			return;
		}
		if self.irq < 8 && pic_master_isr & (1 << self.irq) != 0 {
			return;
		}
		ctx.irq.raise(self.irq);
	}

	/// Queues a top-left corner homing sweep kept separate from any immediately following
	/// target move so the two deltas never cancel inside `accum_dx`/`accum_dy`.
	pub fn on_homing_move(&mut self, ctx: &mut DevCtx, dx: f64, dy: f64, buttons: u8) {
		if !self.mouse_attached {
			return;
		}
		let btn = buttons & 7;
		let (ix, iy) = self.frac.add(dx, dy);
		self.accum_dx = clamp_step(ix, MAX_INPORT_ACCUM);
		self.accum_dy = clamp_step(iy, MAX_INPORT_ACCUM);
		self.homing_active = self.accum_dx != 0.0 || self.accum_dy != 0.0;
		self.after_home = None;
		self.buttons = btn;
		if self.mode & 0x20 == 0 {
			let sx = clamp_step(self.accum_dx, 127.0);
			let sy = clamp_step(self.accum_dy, 127.0);
			self.latched_status = Self::status_byte(sx != 0.0 || sy != 0.0, btn, self.last_latched_buttons);
			self.latched_dx = sx as i32 as u8;
			self.latched_dy = sy as i32 as u8;
		}
		if self.mode & 0x19 != 0 {
			ctx.irq.raise(self.irq);
		}
	}

	pub fn on_pointer_move(&mut self, ctx: &mut DevCtx, dx: f64, dy: f64, buttons: u8) {
		if !self.mouse_attached {
			return;
		}
		let btn = buttons & 7;
		let (ix, iy) = self.frac.add(dx, dy);
		if self.homing_active {
			let (px, py, _) = self.after_home.unwrap_or((0.0, 0.0, btn));
			let nx = clamp_step(px + ix, MAX_INPORT_ACCUM);
			let ny = clamp_step(py + iy, MAX_INPORT_ACCUM);
			self.after_home = Some((nx, ny, btn));
			if self.mode & 0x19 != 0 {
				ctx.irq.raise(self.irq);
			}
			return;
		}
		self.accum_dx = clamp_step(self.accum_dx + ix, MAX_INPORT_ACCUM);
		self.accum_dy = clamp_step(self.accum_dy + iy, MAX_INPORT_ACCUM);
		self.buttons = btn;
		if self.mode & 0x20 == 0 {
			// not held: expose a signed 8-bit step capped to [-127, 127] so Windows 1.0x/2.0x bus
			// mouse drivers move promptly without overflowing a single latch byte
			let sx = clamp_step(self.accum_dx, 127.0);
			let sy = clamp_step(self.accum_dy, 127.0);
			self.latched_status = Self::status_byte(sx != 0.0 || sy != 0.0, btn, self.last_latched_buttons);
			self.latched_dx = sx as i32 as u8;
			self.latched_dy = sy as i32 as u8;
		}
		if self.mode & 0x19 != 0 {
			ctx.irq.raise(self.irq);
		}
	}

	pub fn in8(&mut self, port: u16) -> u8 {
		if !self.mouse_attached {
			return 0xFF;
		}
		match port.wrapping_sub(self.base_port) & 3 {
			0 => self.addr,
			1 => match self.addr & 7 {
				0 => self.latched_status,
				1 => self.latched_dx,
				2 => self.latched_dy,
				7 => self.mode,
				_ => 0,
			},
			2 => {
				// the InPort signature alternates 0xDE and 0x12
				self.id_toggle = !self.id_toggle;
				if self.id_toggle { 0xDE } else { 0x12 }
			}
			_ => 0,
		}
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) {
		if !self.mouse_attached {
			return;
		}
		let reg = port.wrapping_sub(self.base_port) & 3;
		if reg == 0 {
			if v & 0x80 != 0 {
				self.reset();
			} else {
				self.addr = v & 7;
			}
			return;
		}
		if reg == 1 && self.addr & 7 == 7 {
			let prev_hold = self.mode & 0x20 != 0;
			let next_hold = v & 0x20 != 0;
			if !prev_hold && next_hold {
				let sx = clamp_step(self.accum_dx, 127.0);
				let sy = clamp_step(self.accum_dy, 127.0);
				self.latched_status = Self::status_byte(sx != 0.0 || sy != 0.0, self.buttons, self.last_latched_buttons);
				self.last_latched_buttons = self.buttons;
				self.latched_dx = sx as i32 as u8;
				self.latched_dy = sy as i32 as u8;
				self.accum_dx -= sx;
				self.accum_dy -= sy;
				if self.accum_dx == 0.0 && self.accum_dy == 0.0 && self.homing_active {
					self.homing_active = false;
					if let Some((tx, ty, tb)) = self.after_home.take() {
						self.accum_dx = tx;
						self.accum_dy = ty;
						self.buttons = tb;
					}
				}
			}
			self.mode = v;
			// drivers probe the IRQ line in timer/test mode: 0x16 asserts it, 0x10 or 0x00
			// drops it so PIC IRR polling sees IRQ 5 cleanly. No re-raise on HOLD release:
			// Windows 1.01 MOUSE.DRV EOIs and STIs first, and an immediate IRQ would nest.
			if v & 0x10 != 0 && v & 7 >= 6 {
				ctx.irq.raise(self.irq);
			} else if v & 7 == 0 && self.irq < 8 {
				// TS clears picMaster.irr directly; lowerIrq on a master line does the same
				ctx.irq.lower(self.irq);
			}
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"addrReg": self.addr & 7,
			"modeReg": self.mode,
			"idToggle": self.id_toggle,
			"accumDx": self.accum_dx,
			"accumDy": self.accum_dy,
			"homingActive": self.homing_active,
			"afterHome": self.after_home.map(|(x, y, b)| json!([x, y, b])),
			"buttons": self.buttons & 7,
			"lastLatchedButtons": self.last_latched_buttons & 7,
			"latchedStatus": self.latched_status,
			"latchedDx": self.latched_dx,
			"latchedDy": self.latched_dy,
			"mouseAttached": self.mouse_attached,
		})
	}

	pub fn import(&mut self, s: &Value) {
		self.addr = num(s, "addrReg") as u8 & 7;
		self.mode = num(s, "modeReg") as u8;
		self.id_toggle = flag(s, "idToggle");
		self.accum_dx = s["accumDx"].as_f64().unwrap_or(0.0);
		self.accum_dy = s["accumDy"].as_f64().unwrap_or(0.0);
		self.buttons = num(s, "buttons") as u8 & 7;
		self.last_latched_buttons = num(s, "lastLatchedButtons") as u8 & 7;
		self.latched_status = num(s, "latchedStatus") as u8;
		self.latched_dx = num(s, "latchedDx") as u8;
		self.latched_dy = num(s, "latchedDy") as u8;
		if let Some(attached) = s["mouseAttached"].as_bool() {
			self.mouse_attached = attached;
		}
		self.homing_active = flag(s, "homingActive");
		self.after_home = s["afterHome"].as_array().and_then(|arr| {
			if arr.len() == 3 {
				Some((arr[0].as_f64()?, arr[1].as_f64()?, arr[2].as_u64()? as u8 & 7))
			} else {
				None
			}
		});
		self.frac.reset();
	}
}

impl Device for InPortMouse {
	fn name(&self) -> &'static str {
		"inPortMouse"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		vec![(self.base_port, self.base_port + 3)]
	}

	fn port_in(&mut self, _ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		if size != 1 {
			return None;
		}
		Some(self.in8(port) as u32)
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		if size != 1 {
			return false;
		}
		self.out8(ctx, port, value as u8);
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::device::{IrqSink, PhysMem};

	fn test_ctx<'a>(ram: &'a mut [u8], irq: &'a mut IrqSink) -> DevCtx<'a> {
		DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns: 0 }
	}

	#[test]
	fn serial_mouse_left_click_sets_left_bit_never_right() {
		let mut ram = vec![0u8; 64];
		let mut irq = IrqSink::default();
		let mut mouse = SerialMouse::default();

		{
			let mut ctx = test_ctx(&mut ram, &mut irq);
			mouse.out8(&mut ctx, 0x3F8 + 4, 0x0B); // DTR + RTS + OUT2
			let _ = mouse.in8(&mut ctx, 0x3F8); // drain 'M'
			mouse.out8(&mut ctx, 0x3F8 + 1, 0x01); // enable RDA IRQ

			// Left button down (buttons = 1)
			mouse.on_pointer_move(&mut ctx, 0.0, 0.0, 1, MAX_UNACCEL_MOUSE_STEP as f64);
			let b0 = mouse.in8(&mut ctx, 0x3F8);
			let b1 = mouse.in8(&mut ctx, 0x3F8);
			let b2 = mouse.in8(&mut ctx, 0x3F8);
			assert_eq!(b0 & 0x40, 0x40, "sync bit must be set");
			assert_eq!(b0 & 0x20, 0x20, "left button bit (0x20) must be set on buttons=1");
			assert_eq!(b0 & 0x10, 0x00, "right button bit (0x10) must be clear on buttons=1");
			assert_eq!((b1, b2), (0, 0));

			// Left button up (buttons = 0)
			mouse.on_pointer_move(&mut ctx, 0.0, 0.0, 0, MAX_UNACCEL_MOUSE_STEP as f64);
			let up0 = mouse.in8(&mut ctx, 0x3F8);
			let _ = mouse.in8(&mut ctx, 0x3F8);
			let _ = mouse.in8(&mut ctx, 0x3F8);
			assert_eq!(up0, 0x40, "both buttons must be clear on release");

			// Right button down (buttons = 2)
			mouse.on_pointer_move(&mut ctx, 0.0, 0.0, 2, MAX_UNACCEL_MOUSE_STEP as f64);
			let rb0 = mouse.in8(&mut ctx, 0x3F8);
			assert_eq!(rb0 & 0x10, 0x10, "right button bit (0x10) must be set on buttons=2");
			assert_eq!(rb0 & 0x20, 0x00, "left button bit (0x20) must be clear on buttons=2");
		}
	}

	#[test]
	fn inport_mouse_left_click_sets_left_bit_never_right() {
		let mut ram = vec![0u8; 64];
		let mut irq = IrqSink::default();
		let mut mouse = InPortMouse::default();

		{
			let mut ctx = test_ctx(&mut ram, &mut irq);
			// Select mode register (addr 7) and enable data interrupt without HOLD
			mouse.out8(&mut ctx, 0x23C, 0x07);
			mouse.out8(&mut ctx, 0x23D, 0x08);
			// Select status register (addr 0)
			mouse.out8(&mut ctx, 0x23C, 0x00);

			// Left button down (buttons = 1)
			mouse.on_pointer_move(&mut ctx, 0.0, 0.0, 1);
			let status = mouse.in8(0x23D);
			assert_eq!(status & 0x04, 0x04, "InPort left button bit (0x04) must be set on buttons=1");
			assert_eq!(status & 0x20, 0x20, "InPort left changed bit (0x20) must be set");
			assert_eq!(status & 0x01, 0x00, "InPort right button bit (0x01) must be clear on buttons=1");
			assert_eq!(status & 0x08, 0x00, "InPort right changed bit (0x08) must be clear on buttons=1");

			// Latch on HOLD 0->1, then release HOLD and verify right button (buttons = 2)
			mouse.out8(&mut ctx, 0x23C, 0x07);
			mouse.out8(&mut ctx, 0x23D, 0x28);
			mouse.out8(&mut ctx, 0x23D, 0x08);
			mouse.out8(&mut ctx, 0x23C, 0x00);
			mouse.on_pointer_move(&mut ctx, 0.0, 0.0, 2);
			let rstatus = mouse.in8(0x23D);
			assert_eq!(rstatus & 0x01, 0x01, "InPort right button bit (0x01) must be set on buttons=2");
			assert_eq!(rstatus & 0x04, 0x00, "InPort left button bit (0x04) must be clear on buttons=2");
		}
	}

	#[test]
	fn serial_mouse_on_pointer_move_delivers_button_edge_without_2px_backlog() {
		let mut ram = vec![0u8; 64];
		let mut irq = IrqSink::default();
		let mut mouse = SerialMouse::default();
		{
			let mut ctx = test_ctx(&mut ram, &mut irq);
			mouse.out8(&mut ctx, 0x3F8 + 4, 0x0B);
			let _ = mouse.in8(&mut ctx, 0x3F8);
			mouse.out8(&mut ctx, 0x3F8 + 1, 0x01);
			mouse.on_pointer_move(&mut ctx, 100.0, 0.0, 1, MAX_UNACCEL_MOUSE_STEP as f64);
			assert_eq!(mouse.rx.len(), 3, "move+click must emit a single 3-byte packet");
			let b0 = mouse.in8(&mut ctx, 0x3F8);
			let b1 = mouse.in8(&mut ctx, 0x3F8);
			let b2 = mouse.in8(&mut ctx, 0x3F8);
			assert_eq!(b0 & 0x20, 0x20);
			let dx = ((((b0 & 0x03) << 6) | (b1 & 0x3F)) as i8) as i32;
			let dy = (((((b0 >> 2) & 0x03) << 6) | (b2 & 0x3F)) as i8) as i32;
			assert_eq!((dx, dy), (100, 0));
		}
	}

	#[test]
	fn inport_mouse_homing_does_not_cancel_target_move() {
		let mut ram = vec![0u8; 64];
		let mut irq = IrqSink::default();
		let mut mouse = InPortMouse::default();
		{
			let mut ctx = test_ctx(&mut ram, &mut irq);
			mouse.out8(&mut ctx, 0x23C, 0x07);
			mouse.out8(&mut ctx, 0x23D, 0x08);
			mouse.on_homing_move(&mut ctx, -200.0, -150.0, 0);
			mouse.on_pointer_move(&mut ctx, 42.0, 24.0, 0);

			let mut home_x = 0i32;
			let mut home_y = 0i32;
			for _ in 0..2 {
				mouse.out8(&mut ctx, 0x23C, 0x07);
				mouse.out8(&mut ctx, 0x23D, 0x28);
				mouse.out8(&mut ctx, 0x23C, 0x01);
				home_x += mouse.in8(0x23D) as i8 as i32;
				mouse.out8(&mut ctx, 0x23C, 0x02);
				home_y += mouse.in8(0x23D) as i8 as i32;
				mouse.out8(&mut ctx, 0x23C, 0x07);
				mouse.out8(&mut ctx, 0x23D, 0x08);
			}
			assert_eq!((home_x, home_y), (-200, -150), "homing sweep must drain intact first");

			mouse.out8(&mut ctx, 0x23C, 0x07);
			mouse.out8(&mut ctx, 0x23D, 0x28);
			mouse.out8(&mut ctx, 0x23C, 0x01);
			let tx = mouse.in8(0x23D) as i8 as i32;
			mouse.out8(&mut ctx, 0x23C, 0x02);
			let ty = mouse.in8(0x23D) as i8 as i32;
			assert_eq!((tx, ty), (42, 24), "target move must stay separate from homing sweep");
		}
	}
}
