//! The HPET of src/dos/hpet.ts: 10 MHz 64-bit main counter, three comparators, legacy
//! replacement route, MMIO at 0xFED00000.
//!
//! TS callbacks:
//! - onIrq(gsi, timer): `IrqEvent::Gsi(gsi)` in the IRQ sink. vibeDos routes it: with the
//!   legacy route on, GSI 2 raises ISA IRQ 0, else a GSI under 16 raises that ISA IRQ; the
//!   GSI is always pulsed on the I/O APIC too, and the CPU wakes.
//! - onReadMainCounter(): `read_tick_ns`. vibeDos advances an enabled HPET by 100 ns on
//!   every main counter low read so busy-wait loops see it move; `Some(100.0)` reproduces
//!   that, None (the TS default) does nothing.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink};
use crate::snapshot::num;

pub const HPET_BASE: u64 = 0xFED0_0000;
pub const HPET_SIZE: u64 = 0x1000;
pub const HPET_CLK_PERIOD_FS: u32 = 100_000_000;
pub const HPET_TICK_NS: f64 = 100.0;
pub const HPET_NUM_TIMERS: usize = 3;
pub const HPET_IRQ_ROUTE_CAP: u32 = (1 << 2) | (1 << 8) | (1 << 10) | (1 << 11);
pub const HPET_GCAP_LO: u32 = (0x8086 << 16) | (1 << 15) | (1 << 13) | (((HPET_NUM_TIMERS as u32) - 1) << 8) | 1;
pub const HPET_GCAP_HI: u32 = HPET_CLK_PERIOD_FS;

const GEN_ENABLE: u32 = 1;
const GEN_LEGACY: u32 = 2;
const TN_LEVEL: u32 = 1 << 1;
const TN_INT_ENB: u32 = 1 << 2;
const TN_PERIODIC: u32 = 1 << 3;
const TN_PER_INT_CAP: u32 = 1 << 4;
const TN_SIZE_CAP: u32 = 1 << 5;
const TN_VAL_SET: u32 = 1 << 6;
const TN_32MODE: u32 = 1 << 8;
const TN_ROUTE_SHIFT: u32 = 9;
const TN_ROUTE_MASK: u32 = 0x1F << TN_ROUTE_SHIFT;
const CONF_WRITABLE: u32 = TN_LEVEL | TN_INT_ENB | TN_PERIODIC | TN_VAL_SET | TN_32MODE | TN_ROUTE_MASK;
const CONF_RO: u32 = TN_PER_INT_CAP | TN_SIZE_CAP;
const MASK32: u64 = 0xFFFF_FFFF;
const HI32: u64 = MASK32 << 32;
const MAX_PERIODIC_FIRES: u128 = 4;

const REG_GCAP: u32 = 0x000;
const REG_GEN_CONF: u32 = 0x010;
const REG_GINTR_STA: u32 = 0x020;
const REG_MAIN_CNT: u32 = 0x0F0;
const REG_TIM0: u32 = 0x100;
const TIM_STRIDE: u32 = 0x20;

#[derive(Clone, Copy, Debug)]
pub struct HpetTimer {
	pub config: u32,
	pub comparator: u64,
	pub period: u64,
	pub fsb_route: u64,
	pub val_set_pending_lo: bool,
}

impl Default for HpetTimer {
	fn default() -> Self {
		HpetTimer { config: CONF_RO, comparator: u64::MAX, period: 0, fsb_route: 0, val_set_pending_lo: false }
	}
}

fn hex64(v: u64) -> String {
	format!("{:x}", v)
}

fn parse_hex64(v: &Value, fallback: u64) -> u64 {
	match v.as_str() {
		Some(s) if !s.is_empty() => {
			let t = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
			u128::from_str_radix(t, 16).map(|x| x as u64).unwrap_or(fallback)
		}
		_ => fallback,
	}
}

#[derive(Clone, Debug, Default)]
pub struct Hpet {
	pub gen_conf: u32,
	pub int_status: u32,
	pub main_counter: u64,
	/// A JS number in the TS; tick deltas may be fractional nanoseconds.
	pub ns_remainder: f64,
	pub timers: [HpetTimer; HPET_NUM_TIMERS],
	/// See the module comment (onReadMainCounter).
	pub read_tick_ns: Option<f64>,
	/// Guest time of the last Device::tick, for turning ctx.now_ns into a delta.
	last_now_ns: Option<u64>,
}

impl Hpet {
	pub fn new() -> Hpet {
		Hpet::default()
	}

	pub fn reset(&mut self) {
		self.gen_conf = 0;
		self.int_status = 0;
		self.main_counter = 0;
		self.ns_remainder = 0.0;
		self.timers = [HpetTimer::default(); HPET_NUM_TIMERS];
		self.last_now_ns = None;
	}

	pub fn is_enabled(&self) -> bool {
		self.gen_conf & GEN_ENABLE != 0
	}

	pub fn is_legacy_route(&self) -> bool {
		self.gen_conf & GEN_LEGACY != 0
	}

	pub fn timer_gsi(&self, index: usize) -> u8 {
		if self.is_legacy_route() {
			if index == 0 {
				return 2;
			}
			if index == 1 {
				return 8;
			}
		}
		((self.timers[index].config & TN_ROUTE_MASK) >> TN_ROUTE_SHIFT) as u8
	}

	/// Nanoseconds until the earliest interrupt-enabled comparator fires, or None when HPET is
	/// disabled or no comparator has TN_INT_ENB set.
	pub fn next_deadline_ns(&self) -> Option<f64> {
		if !self.is_enabled() {
			return None;
		}
		let mut best: Option<f64> = None;
		for t in &self.timers {
			if t.config & TN_INT_ENB == 0 {
				continue;
			}
			let mask = if t.config & TN_32MODE != 0 { MASK32 } else { u64::MAX };
			let m = mask as u128;
			let cmp = (t.comparator & mask) as u128;
			let curr = (self.main_counter & mask) as u128;
			let dist = (cmp.wrapping_sub(curr).wrapping_sub(1) & m) + 1;
			let ns = (dist as f64 * HPET_TICK_NS - self.ns_remainder).max(HPET_TICK_NS);
			best = Some(match best {
				Some(b) => b.min(ns),
				None => ns,
			});
		}
		best
	}

	/// Advances the main counter by `delta_ns` and fires every comparator it crossed.
	pub fn tick_ns(&mut self, irq: &mut IrqSink, delta_ns: f64) {
		if !self.is_enabled() || !(delta_ns > 0.0) {
			return;
		}
		let total = self.ns_remainder + delta_ns;
		let ticks = (total / HPET_TICK_NS).floor();
		self.ns_remainder = total - ticks * HPET_TICK_NS;
		if ticks <= 0.0 {
			return;
		}
		let ticks = ticks as u64;
		let old = self.main_counter;
		let new = old.wrapping_add(ticks);
		self.main_counter = new;
		for i in 0..HPET_NUM_TIMERS {
			self.update_timer(irq, i, old, new, ticks);
		}
	}

	fn update_timer(&mut self, irq: &mut IrqSink, i: usize, old: u64, new: u64, delta: u64) {
		let t = self.timers[i];
		let mask = if t.config & TN_32MODE != 0 { MASK32 } else { u64::MAX };
		let periodic = t.config & TN_PERIODIC != 0;
		let enabled = t.config & TN_INT_ENB != 0;
		let level = t.config & TN_LEVEL != 0;
		let cmp = t.comparator & mask;
		let prev = old & mask;
		let curr = new & mask;
		if !did_cross(prev, curr, cmp, delta, mask) {
			return;
		}
		let period = t.period & mask;
		if !periodic || period == 0 {
			if enabled {
				self.fire(irq, i, level);
			}
			return;
		}
		// periodic boundaries crossed in (prev, prev + delta]; bigint math in the TS, so u128
		let m = mask as u128;
		let dist = ((cmp as u128).wrapping_sub(prev as u128).wrapping_sub(1) & m) + 1;
		let remaining = (delta as u128).saturating_sub(dist);
		let fires = 1 + remaining / period as u128;
		self.timers[i].comparator = ((cmp as u128 + fires * period as u128) & m) as u64;
		if !enabled {
			return;
		}
		for _ in 0..fires.min(MAX_PERIODIC_FIRES) {
			self.fire(irq, i, level);
		}
	}

	fn fire(&mut self, irq: &mut IrqSink, i: usize, level: bool) {
		if level {
			self.int_status |= 1 << i;
		}
		irq.gsi(self.timer_gsi(i));
	}

	fn timer_reg(off: u32) -> Option<(usize, u32)> {
		if off < REG_TIM0 {
			return None;
		}
		let rel = off - REG_TIM0;
		let idx = (rel / TIM_STRIDE) as usize;
		if idx < HPET_NUM_TIMERS { Some((idx, rel % TIM_STRIDE)) } else { None }
	}

	pub fn read32(&mut self, irq: &mut IrqSink, offset: u32) -> u32 {
		let off = offset & 0xFFC;
		match off {
			REG_GCAP => return HPET_GCAP_LO,
			0x004 => return HPET_GCAP_HI,
			REG_GEN_CONF => return self.gen_conf,
			REG_GINTR_STA => return self.int_status,
			0x014 | 0x024 => return 0,
			REG_MAIN_CNT => {
				if let Some(d) = self.read_tick_ns {
					if self.is_enabled() {
						self.tick_ns(irq, d);
					}
				}
				return self.main_counter as u32;
			}
			0x0F4 => return (self.main_counter >> 32) as u32,
			_ => {}
		}
		let Some((idx, reg)) = Self::timer_reg(off) else { return 0 };
		let t = &self.timers[idx];
		match reg {
			0x00 => t.config,
			0x04 => HPET_IRQ_ROUTE_CAP,
			0x08 => t.comparator as u32,
			0x0C => (t.comparator >> 32) as u32,
			0x10 => t.fsb_route as u32,
			0x14 => (t.fsb_route >> 32) as u32,
			_ => 0,
		}
	}

	pub fn write32(&mut self, offset: u32, v: u32) {
		let off = offset & 0xFFC;
		match off {
			REG_GEN_CONF => {
				self.gen_conf = v & (GEN_ENABLE | GEN_LEGACY);
				return;
			}
			REG_GINTR_STA => {
				// write 1 to clear
				self.int_status &= !v;
				return;
			}
			REG_MAIN_CNT => {
				self.main_counter = (self.main_counter & HI32) | v as u64;
				return;
			}
			0x0F4 => {
				self.main_counter = (self.main_counter & MASK32) | ((v as u64) << 32);
				return;
			}
			_ => {}
		}
		let Some((idx, reg)) = Self::timer_reg(off) else { return };
		let mc = self.main_counter;
		let t = &mut self.timers[idx];
		match reg {
			0x00 => write_config(t, v),
			0x08 => write_cmp_lo(t, mc, v),
			0x0C => write_cmp_hi(t, v),
			0x10 => t.fsb_route = (t.fsb_route & HI32) | v as u64,
			0x14 => t.fsb_route = (t.fsb_route & MASK32) | ((v as u64) << 32),
			_ => {}
		}
	}

	pub fn read64(&mut self, irq: &mut IrqSink, offset: u32) -> u64 {
		let off = offset & 0xFFF;
		let lo = self.read32(irq, off) as u64;
		let hi = self.read32(irq, off + 4) as u64;
		lo | (hi << 32)
	}

	pub fn write64(&mut self, offset: u32, v: u64) {
		let off = offset & 0xFFF;
		match off {
			REG_GEN_CONF | REG_GINTR_STA => self.write32(off, v as u32),
			REG_MAIN_CNT => self.main_counter = v,
			_ => {
				let Some((idx, reg)) = Self::timer_reg(off) else { return };
				let mc = self.main_counter;
				let t = &mut self.timers[idx];
				match reg {
					0x00 => write_config(t, v as u32),
					0x08 => write_cmp64(t, mc, v),
					0x10 => t.fsb_route = v,
					_ => {}
				}
			}
		}
	}

	pub fn read_sized(&mut self, irq: &mut IrqSink, offset: u32, size: u8) -> u32 {
		match size {
			1 => (self.read32(irq, offset & !3) >> ((offset & 3) * 8)) & 0xFF,
			// read16 shifts by (offset & 2) in the TS, unlike the APIC
			2 => (self.read32(irq, offset & !3) >> ((offset & 2) * 8)) & 0xFFFF,
			_ => self.read32(irq, offset),
		}
	}

	pub fn write_sized(&mut self, irq: &mut IrqSink, offset: u32, size: u8, v: u32) {
		match size {
			1 => {
				let a = offset & !3;
				let s = (offset & 3) * 8;
				let cur = self.read32(irq, a);
				self.write32(a, (cur & !(0xFF << s)) | ((v & 0xFF) << s));
			}
			2 => {
				let a = offset & !3;
				let s = (offset & 2) * 8;
				let cur = self.read32(irq, a);
				self.write32(a, (cur & !(0xFFFF << s)) | ((v & 0xFFFF) << s));
			}
			_ => self.write32(offset, v),
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"genConf": self.gen_conf,
			"intStatus": self.int_status,
			"mainCounter": hex64(self.main_counter),
			"nsRemainder": self.ns_remainder,
			"timers": self.timers.iter().map(|t| json!({
				"config": t.config,
				"comparator": hex64(t.comparator),
				"period": hex64(t.period),
				"fsbRoute": hex64(t.fsb_route),
				"valSetPendingLo": t.val_set_pending_lo,
			})).collect::<Vec<_>>(),
		})
	}

	pub fn import(&mut self, v: &Value) {
		if v.is_null() {
			self.reset();
			return;
		}
		self.gen_conf = num(v, "genConf") as u32 & (GEN_ENABLE | GEN_LEGACY);
		self.int_status = num(v, "intStatus") as u32;
		self.main_counter = parse_hex64(&v["mainCounter"], 0);
		self.ns_remainder = v["nsRemainder"].as_f64().filter(|x| x.is_finite()).map(|x| x.max(0.0)).unwrap_or(0.0);
		for i in 0..HPET_NUM_TIMERS {
			let s = &v["timers"][i];
			self.timers[i] = if s.is_object() {
				HpetTimer {
					config: (num(s, "config") as u32 & CONF_WRITABLE) | CONF_RO,
					comparator: parse_hex64(&s["comparator"], u64::MAX),
					period: parse_hex64(&s["period"], 0),
					fsb_route: parse_hex64(&s["fsbRoute"], 0),
					val_set_pending_lo: crate::snapshot::flag(s, "valSetPendingLo"),
				}
			} else {
				HpetTimer::default()
			};
		}
	}
}

fn did_cross(prev: u64, curr: u64, cmp: u64, delta: u64, mask: u64) -> bool {
	if delta as u128 >= mask as u128 + 1 {
		return true;
	}
	if curr > prev {
		return cmp > prev && cmp <= curr;
	}
	if curr < prev {
		return cmp > prev || cmp <= curr;
	}
	false
}

fn write_config(t: &mut HpetTimer, v: u32) {
	let next = (v & CONF_WRITABLE) | CONF_RO;
	t.config = next;
	if next & TN_VAL_SET != 0 {
		t.val_set_pending_lo = false;
	}
	if next & TN_32MODE != 0 {
		t.comparator &= MASK32;
		t.period &= MASK32;
	}
}

fn write_cmp64(t: &mut HpetTimer, main_counter: u64, value: u64) {
	let is32 = t.config & TN_32MODE != 0;
	let mask = if is32 { MASK32 } else { u64::MAX };
	let v = value & mask;
	if t.config & TN_PERIODIC == 0 {
		t.comparator = v;
		t.config &= !TN_VAL_SET;
		t.val_set_pending_lo = false;
		return;
	}
	if t.config & TN_VAL_SET != 0 {
		t.comparator = v;
		t.period = v;
		t.config &= !TN_VAL_SET;
		t.val_set_pending_lo = false;
	} else {
		t.period = v;
		if t.comparator == u64::MAX {
			t.comparator = main_counter.wrapping_add(v) & mask;
		}
	}
}

fn write_cmp_lo(t: &mut HpetTimer, main_counter: u64, value: u32) {
	let v = value as u64;
	if t.config & TN_32MODE != 0 {
		write_cmp64(t, main_counter, v);
		return;
	}
	if t.config & TN_PERIODIC == 0 {
		t.comparator = (t.comparator & HI32) | v;
		t.config &= !TN_VAL_SET;
		t.val_set_pending_lo = false;
		return;
	}
	if t.config & TN_VAL_SET != 0 {
		if !t.val_set_pending_lo {
			t.comparator = (t.comparator & HI32) | v;
			t.period = (t.period & HI32) | v;
			t.val_set_pending_lo = true;
		} else {
			// a second low write without the high half sets the period
			t.config &= !TN_VAL_SET;
			t.val_set_pending_lo = false;
			t.period = (t.period & HI32) | v;
		}
	} else {
		t.period = (t.period & HI32) | v;
	}
}

fn write_cmp_hi(t: &mut HpetTimer, value: u32) {
	if t.config & TN_32MODE != 0 {
		return;
	}
	let v = (value as u64) << 32;
	if t.config & TN_PERIODIC == 0 {
		t.comparator = (t.comparator & MASK32) | v;
		t.config &= !TN_VAL_SET;
		t.val_set_pending_lo = false;
		return;
	}
	if t.config & TN_VAL_SET != 0 {
		t.comparator = (t.comparator & MASK32) | v;
		t.period = (t.period & MASK32) | v;
		t.config &= !TN_VAL_SET;
		t.val_set_pending_lo = false;
	} else {
		t.period = (t.period & MASK32) | v;
	}
}

impl Device for Hpet {
	fn name(&self) -> &'static str {
		"hpet"
	}

	fn mmio(&self) -> Vec<(u64, u64)> {
		vec![(HPET_BASE, HPET_SIZE)]
	}

	fn read(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8) -> Option<u32> {
		Some(self.read_sized(ctx.irq, offset as u32, size))
	}

	fn write(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8, value: u32) -> bool {
		self.write_sized(ctx.irq, offset as u32, size, value);
		true
	}

	/// Advances by the guest time since the previous tick (the first tick only records it).
	fn tick(&mut self, ctx: &mut DevCtx) {
		if let Some(last) = self.last_now_ns {
			if ctx.now_ns > last {
				self.tick_ns(ctx.irq, (ctx.now_ns - last) as f64);
			}
		}
		self.last_now_ns = Some(ctx.now_ns);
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

	#[test]
	fn next_deadline_ns_tracks_exact_comparator() {
		let mut hpet = Hpet::new();
		let mut irq = IrqSink::default();
		assert_eq!(hpet.next_deadline_ns(), None);
		hpet.write32(REG_GEN_CONF, GEN_ENABLE);
		assert_eq!(hpet.next_deadline_ns(), None);

		hpet.write32(REG_TIM0, TN_INT_ENB | (10 << TN_ROUTE_SHIFT));
		hpet.write64(REG_TIM0 + 0x08, 2500);
		assert_eq!(hpet.next_deadline_ns(), Some(250_000.0));

		hpet.tick_ns(&mut irq, 100_050.0);
		assert_eq!(hpet.next_deadline_ns(), Some(149_950.0));
	}
}
