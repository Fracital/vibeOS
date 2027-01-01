//! The local APIC (0xFEE00000) and the I/O APIC (0xFEC00000) of src/dos/apic.ts.
//!
//! The TS classes take callbacks; here each becomes a queue on the struct that the machine
//! drains right after the access that filled it, which keeps the TS ordering because the
//! TS callbacks also ran before the access returned:
//!
//! - LocalApic onIpi(dest, mode, vector, shorthand): `LocalApic::ipis`. The machine routes
//!   each to the target APIC (vibeDos.handleIpi).
//! - LocalApic onEoi(vector): `LocalApic::eois`. The machine passes each vector to
//!   `IoApic::handle_eoi`, which may redeliver a still asserted level line.
//! - LocalApic getCr8(): the `cr8` field, which the machine keeps equal to the CPU's CR8
//!   (only nonzero in long mode) before it asks for a pending vector.
//! - LocalApic attachApicAssist(page, ram): the `assist` field; guest RAM comes in with
//!   each call that touches the page.
//! - IoApic onDeliverVector(vector, dest, destMode, deliveryMode, level):
//!   `IoApic::delivered`. vibeDos raises every delivery on the BSP's local APIC with
//!   `raise_vector(vector, level)` and wakes the CPU.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device};
use crate::hyperv::HvApicAssistPage;
use crate::snapshot::num;

pub const LOCAL_APIC_BASE: u64 = 0xFEE0_0000;
pub const LOCAL_APIC_SIZE: u64 = 0x1000;
pub const IO_APIC_BASE: u64 = 0xFEC0_0000;
pub const IO_APIC_SIZE: u64 = 0x1000;
/// Maximum number of virtual CPUs supported by the xAPIC/MADT topology.
pub const MAX_APIC_CPUS: u32 = 64;

pub const APIC_DELIVERY_FIXED: u8 = 0;
pub const APIC_DELIVERY_LOWEST: u8 = 1;
pub const APIC_DELIVERY_NMI: u8 = 4;
pub const APIC_DELIVERY_INIT: u8 = 5;
pub const APIC_DELIVERY_SIPI: u8 = 6;

pub const APIC_SHORTHAND_NONE: u8 = 0;
pub const APIC_SHORTHAND_SELF: u8 = 1;
pub const APIC_SHORTHAND_ALL_INCL: u8 = 2;
pub const APIC_SHORTHAND_ALL_EXCL: u8 = 3;

const TIMER_DIVISORS: [u32; 8] = [2, 4, 8, 16, 32, 64, 128, 1];
const TIMER_DIVISOR_SHIFTS: [u32; 8] = [1, 2, 3, 4, 5, 6, 7, 0];

/// One ICR write that the TS passed to onIpi.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ipi {
	pub dest: u8,
	pub dest_mode: u8,
	pub delivery_mode: u8,
	pub vector: u8,
	pub shorthand: u8,
}

/// The value as JS would read it: a u32 number field. TS keeps these as numbers, so a value
/// past u32 range cannot occur; the helper only clamps garbage in imported JSON.
fn u32_of(v: &Value, k: &str, default: u32) -> u32 {
	if v[k].is_null() { default } else { num(v, k) as u32 }
}

fn highest(regs: &[u32; 8]) -> i32 {
	for i in (0..8).rev() {
		let w = regs[i];
		if w != 0 {
			let vec = ((i as i32) << 5) | (31 - w.leading_zeros() as i32);
			return if vec >= 16 { vec } else { -1 };
		}
	}
	-1
}

#[derive(Clone, Debug)]
pub struct LocalApic {
	pub apic_id: u32,
	pub tpr: u32,
	pub ldr: u32,
	pub dfr: u32,
	pub svr: u32,
	pub isr: [u32; 8],
	pub tmr: [u32; 8],
	pub irr: [u32; 8],
	pub esr: u32,
	pub icr_lo: u32,
	pub icr_hi: u32,
	/// Full 32-bit x2APIC ICR destination (bits 63:32 of MSR 0x830).
	pub x2apic_icr_dest: u32,
	/// Cached copy of IA32_APIC_BASE.EXTD (bit 10) for x2APIC MSR gating.
	pub x2apic_enabled: bool,
	/// IA32_TSC_DEADLINE (MSR 0x6E0) armed for LVT timer mode 2 (TSC-Deadline).
	pub tsc_deadline: u64,
	pub lvt_timer: u32,
	pub lvt_thermal: u32,
	pub lvt_perf: u32,
	pub lvt_lint0: u32,
	pub lvt_lint1: u32,
	pub lvt_error: u32,
	pub timer_initial_count: u32,
	pub timer_current_count: u32,
	pub timer_divide_config: u32,
	/// A JS number in the TS (cycles may be fractional), so f64 keeps the same rounding.
	pub timer_cycle_accumulator: f64,
	/// The CPU's CR8 (getCr8 in the TS).
	pub cr8: u8,
	/// The Hyper-V APIC assist page, on the BSP only (vibeDos attaches it to this.apic).
	pub assist: Option<HvApicAssistPage>,
	pub ipis: Vec<Ipi>,
	pub eois: Vec<u8>,
}

impl LocalApic {
	pub fn new(apic_id: u32) -> LocalApic {
		LocalApic {
			apic_id: apic_id & 0xFF,
			tpr: 0,
			ldr: 0,
			dfr: 0xFFFF_FFFF,
			svr: 0xFF,
			isr: [0; 8],
			tmr: [0; 8],
			irr: [0; 8],
			esr: 0,
			icr_lo: 0,
			icr_hi: 0,
			x2apic_icr_dest: 0,
			x2apic_enabled: false,
			tsc_deadline: 0,
			lvt_timer: 0x10000,
			lvt_thermal: 0x10000,
			lvt_perf: 0x10000,
			lvt_lint0: 0x10000,
			lvt_lint1: 0x10000,
			lvt_error: 0x10000,
			timer_initial_count: 0,
			timer_current_count: 0,
			timer_divide_config: 0,
			timer_cycle_accumulator: 0.0,
			cr8: 0,
			assist: None,
			ipis: Vec::new(),
			eois: Vec::new(),
		}
	}

	pub fn reset(&mut self) {
		let id = self.apic_id;
		let assist = self.assist.take();
		*self = LocalApic::new(id);
		// reset() in the TS leaves apicId and the attached page alone
		self.assist = assist;
	}

	fn sync_assist_eoi(&mut self, ram: &mut [u8]) {
		let Some(page) = self.assist.as_mut() else { return };
		if page.consume_eoi_assist(ram, None) {
			let vec = self.clear_highest_isr();
			if vec >= 0 {
				self.eois.push(vec as u8);
			}
		}
	}

	/// CPU cycles until the timer next reaches zero, or None when it cannot fire.
	pub fn next_timer_deadline_cycles(&self) -> Option<f64> {
		let mode = (self.lvt_timer >> 17) & 3;
		if self.timer_initial_count == 0 || (self.timer_current_count == 0 && mode != 1) {
			return None;
		}
		if self.lvt_timer & 0x10000 != 0 {
			return None;
		}
		if mode > 1 {
			return None;
		}
		let cur = if self.timer_current_count == 0 {
			self.timer_initial_count
		} else {
			self.timer_current_count
		};
		let d = self.timer_divisor() as f64;
		Some((cur as f64 * d - self.timer_cycle_accumulator).max(1.0))
	}

	pub fn is_enabled(&self) -> bool {
		self.svr & 0x100 != 0
	}

	#[inline]
	pub fn is_tsc_deadline_mode(&self) -> bool {
		((self.lvt_timer >> 17) & 3) == 2
	}

	/// Writes IA32_TSC_DEADLINE (MSR 0x6E0). Per Intel SDM, writes are ignored unless the LVT
	/// timer is in TSC-deadline mode (mode 2).
	pub fn write_tsc_deadline(&mut self, deadline: u64) {
		if self.is_tsc_deadline_mode() {
			self.tsc_deadline = deadline;
		} else {
			self.tsc_deadline = 0;
		}
	}

	/// Fires the LVT timer vector if TSC-deadline mode is active, armed (`tsc_deadline != 0`),
	/// and `current_tsc >= tsc_deadline`. Disarms on fire. Returns true if an interrupt was raised.
	pub fn check_tsc_deadline(&mut self, current_tsc: u64) -> bool {
		if !self.is_tsc_deadline_mode() || self.tsc_deadline == 0 || current_tsc < self.tsc_deadline {
			return false;
		}
		self.tsc_deadline = 0;
		if self.lvt_timer & 0x10000 == 0 {
			self.raise_vector(self.lvt_timer & 0xFF, false);
			return true;
		}
		false
	}

	/// Matches a logical destination byte against this APIC's LDR/DFR (Flat or Cluster model).
	#[inline]
	pub fn matches_logical(&self, dest: u8) -> bool {
		let logical_id = (self.ldr >> 24) as u8;
		if (self.dfr >> 28) == 0 {
			// Cluster model: upper nibble is cluster ID, lower nibble is logical APIC bitmask.
			(logical_id >> 4) == (dest >> 4) && ((logical_id & 0x0F) & (dest & 0x0F)) != 0
		} else {
			// Flat model (default DFR 0xFFFFFFFF): 8-bit logical destination bitmask.
			(logical_id & dest) != 0
		}
	}

	pub fn timer_divisor(&self) -> u32 {
		let code = ((self.timer_divide_config & 8) >> 1) | (self.timer_divide_config & 3);
		TIMER_DIVISORS[code as usize]
	}

	#[inline]
	pub fn timer_divisor_shift(&self) -> u32 {
		let code = ((self.timer_divide_config & 8) >> 1) | (self.timer_divide_config & 3);
		TIMER_DIVISOR_SHIFTS[code as usize]
	}

	/// Advances the timer by `cycles` CPU cycles (LocalApic.tick).
	pub fn tick_cycles(&mut self, cycles: f64) {
		if !(cycles > 0.0) || self.timer_initial_count == 0 {
			return;
		}
		let mode = (self.lvt_timer >> 17) & 3;
		if mode > 1 {
			return;
		}
		if self.timer_current_count == 0 {
			if mode != 1 {
				return;
			}
			// Periodic mode with a non-zero initial count auto-reloads instead of stalling at 0.
			self.timer_current_count = self.timer_initial_count;
		}
		let shift = self.timer_divisor_shift();
		let d_int = 1u64 << shift;
		let total = self.timer_cycle_accumulator + cycles;
		let (ticks, rem) = if total >= 0.0 && total < 9_223_372_036_854_775_808.0 {
			let whole = total as u64;
			if whole as f64 == total {
				((whole >> shift) as f64, (whole & (d_int - 1)) as f64)
			} else {
				let d = d_int as f64;
				let t = (total * (1.0 / d)).floor();
				(t, total - t * d)
			}
		} else {
			let d = d_int as f64;
			let t = (total * (1.0 / d)).floor();
			(t, total - t * d)
		};
		self.timer_cycle_accumulator = rem;
		if ticks <= 0.0 {
			return;
		}
		let cur = self.timer_current_count as f64;
		if ticks < cur {
			self.timer_current_count = (cur - ticks) as u32;
			return;
		}
		if self.lvt_timer & 0x10000 == 0 {
			self.raise_vector(self.lvt_timer & 0xFF, false);
		}
		if mode == 1 {
			// periodic: reload and carry the ticks past zero into the next period
			let remaining = ticks - cur;
			let m = remaining % self.timer_initial_count as f64;
			self.timer_current_count = (self.timer_initial_count as f64 - m) as u32;
			return;
		}
		self.timer_current_count = 0;
		self.timer_cycle_accumulator = 0.0;
	}

	pub fn raise_vector(&mut self, vector: u32, level: bool) {
		let vec = vector & 0xFF;
		if vec < 16 {
			return;
		}
		let idx = (vec >> 5) as usize;
		let mask = 1u32 << (vec & 31);
		self.irr[idx] |= mask;
		if level {
			self.tmr[idx] |= mask;
		} else {
			self.tmr[idx] &= !mask;
		}
	}

	pub fn set_tpr_from_cr8(&mut self, cr8: u32) {
		self.tpr = (cr8 & 0xF) << 4;
		self.cr8 = (cr8 & 0xF) as u8;
	}

	pub fn cr8_from_tpr(&self) -> u32 {
		(self.tpr >> 4) & 0xF
	}

	fn effective_tpr_class(&self) -> u32 {
		// CR8 aliases APIC.TPR[7:4]; read CR8 directly to match LocalApic.getEffectiveTprClass
		// in src/dos/apic.ts (where getCr8 is always wired) so lowering CR8 is never shadowed
		// by a stale MMIO TPR write.
		(self.cr8 as u32) & 0xF
	}

	/// The vector the CPU would take next, or -1 (getPendingVector).
	pub fn pending_vector(&mut self, ram: &mut [u8]) -> i32 {
		self.sync_assist_eoi(ram);
		if !self.is_enabled() {
			return -1;
		}
		let vec = highest(&self.irr);
		if vec < 16 {
			return -1;
		}
		let hi = highest(&self.isr);
		let isr_pri = if hi >= 16 { (hi >> 4) as u32 } else { 0 };
		let min = self.effective_tpr_class().max(isr_pri);
		if (vec >> 4) as u32 <= min {
			return -1;
		}
		vec
	}

	pub fn has_pending_interrupt(&mut self, ram: &mut [u8]) -> bool {
		self.pending_vector(ram) >= 16
	}

	/// Priority class (`vector >> 4`, `1..=15`) of the highest pending IRR vector when the
	/// Local APIC is enabled, or `0` when disabled or empty. Used by JIT `MOV CR8, r64` to skip
	/// exiting the block when lowering CR8 cannot unmask any pending LAPIC interrupt.
	pub fn highest_irr_class(&self) -> u32 {
		if !self.is_enabled() {
			return 0;
		}
		let vec = highest(&self.irr);
		if vec < 16 { 0 } else { (vec >> 4) as u32 }
	}

	pub fn acknowledge_vector(&mut self, vector: u32) -> bool {
		let vec = vector & 0xFF;
		if vec < 16 {
			return false;
		}
		let idx = (vec >> 5) as usize;
		let mask = 1u32 << (vec & 31);
		if self.irr[idx] & mask == 0 {
			return false;
		}
		self.irr[idx] &= !mask;
		self.isr[idx] |= mask;
		true
	}

	/// Moves the pending vector from IRR to ISR and returns it, or -1 (takePendingVector).
	pub fn take_pending_vector(&mut self, ram: &mut [u8]) -> i32 {
		let vec = self.pending_vector(ram);
		if vec < 16 {
			return -1;
		}
		self.acknowledge_vector(vec as u32);
		let idx = (vec >> 5) as usize;
		let mask = 1u32 << (vec & 31);
		if let Some(page) = self.assist.as_mut() {
			// edge-triggered interrupts may skip the EOI trap through NoEOIRequired
			if self.tmr[idx] & mask == 0 {
				page.arm_no_eoi(ram, None);
			}
		}
		vec
	}

	fn ppr(&self) -> u32 {
		let hi = highest(&self.isr);
		let isr_class = if hi >= 16 { (hi >> 4) as u32 } else { 0 };
		let tpr_class = self.effective_tpr_class();
		if tpr_class >= isr_class {
			return if tpr_class > ((self.tpr >> 4) & 0xF) { tpr_class << 4 } else { self.tpr };
		}
		isr_class << 4
	}

	fn clear_highest_isr(&mut self) -> i32 {
		for i in (0..8).rev() {
			let w = self.isr[i];
			if w != 0 {
				let bit = 31 - w.leading_zeros();
				self.isr[i] = w & !(1 << bit);
				return ((i as i32) << 5) | bit as i32;
			}
		}
		-1
	}

	pub fn read32(&self, offset: u32) -> u32 {
		let reg = offset & 0xFF0;
		if (0x100..=0x170).contains(&reg) {
			return self.isr[((reg - 0x100) >> 4) as usize];
		}
		if (0x180..=0x1F0).contains(&reg) {
			return self.tmr[((reg - 0x180) >> 4) as usize];
		}
		if (0x200..=0x270).contains(&reg) {
			return self.irr[((reg - 0x200) >> 4) as usize];
		}
		match reg {
			0x020 => (self.apic_id & 0xFF) << 24,
			0x030 => 0x0005_0014,
			0x080 => self.tpr,
			0x0A0 => self.ppr(),
			0x0D0 => self.ldr,
			0x0E0 => self.dfr,
			0x0F0 => self.svr,
			0x280 => self.esr,
			0x300 => self.icr_lo,
			0x310 => self.icr_hi,
			0x320 => self.lvt_timer,
			0x330 => self.lvt_thermal,
			0x340 => self.lvt_perf,
			0x350 => self.lvt_lint0,
			0x360 => self.lvt_lint1,
			0x370 => self.lvt_error,
			0x380 => self.timer_initial_count,
			0x390 => self.timer_current_count,
			0x3E0 => self.timer_divide_config,
			_ => 0,
		}
	}

	pub fn write32(&mut self, ram: &mut [u8], offset: u32, v: u32) {
		match offset & 0xFF0 {
			0x020 => self.apic_id = (v >> 24) & 0xFF,
			0x080 => {
				self.tpr = v & 0xFF;
				self.cr8 = ((v >> 4) & 0xF) as u8;
			}
			0x0B0 => {
				if let Some(page) = self.assist.as_mut() {
					page.disarm(ram, None);
				}
				let vec = self.clear_highest_isr();
				if vec >= 0 {
					self.eois.push(vec as u8);
				}
			}
			0x0D0 => self.ldr = v & 0xFF00_0000,
			0x0E0 => self.dfr = v | 0x0FFF_FFFF,
			0x0F0 => self.svr = v & 0x1FFF,
			0x280 => self.esr = 0,
			0x300 => {
				// delivery status (bit 12) reads clear so guests polling ICR see it delivered
				self.icr_lo = v & !(1 << 12);
				let vector = (v & 0xFF) as u8;
				let mode = ((v >> 8) & 7) as u8;
				let dest_mode = ((v >> 11) & 1) as u8;
				let shorthand = ((v >> 18) & 3) as u8;
				let dest = ((self.icr_hi >> 24) & 0xFF) as u8;
				// INIT level de-assert carries no IPI
				let deassert = mode == APIC_DELIVERY_INIT && (v >> 14) & 3 == 2;
				if !deassert {
					self.ipis.push(Ipi { dest, dest_mode, delivery_mode: mode, vector, shorthand });
				}
			}
			0x310 => {
				self.icr_hi = v & 0xFF00_0000;
				self.x2apic_icr_dest = v >> 24;
			}
			0x320 => {
				// Changing the LVT timer mode disarms IA32_TSC_DEADLINE per Intel SDM Vol 3A.
				if ((self.lvt_timer ^ v) & (3 << 17)) != 0 {
					self.tsc_deadline = 0;
				}
				self.lvt_timer = v;
			}
			0x330 => self.lvt_thermal = v,
			0x340 => self.lvt_perf = v,
			0x350 => self.lvt_lint0 = v,
			0x360 => self.lvt_lint1 = v,
			0x370 => self.lvt_error = v,
			0x380 => {
				self.timer_initial_count = v;
				self.timer_current_count = v;
				self.timer_cycle_accumulator = 0.0;
			}
			0x3E0 => self.timer_divide_config = v & 0x0B,
			_ => {}
		}
	}

	pub fn read_sized(&self, offset: u32, size: u8) -> u32 {
		let w = self.read32(offset & !3);
		let s = (offset & 3) * 8;
		match size {
			1 => (w >> s) & 0xFF,
			2 => (w >> s) & 0xFFFF,
			_ => w,
		}
	}

	pub fn write_sized(&mut self, ram: &mut [u8], offset: u32, size: u8, v: u32) {
		if size == 4 {
			self.write32(ram, offset, v);
			return;
		}
		// write8/write16 merge into the aligned register through a read, as the TS does
		let aligned = offset & !3;
		let s = (offset & 3) * 8;
		let m: u32 = if size == 1 { 0xFF } else { 0xFFFF };
		let cur = self.read32(aligned);
		let next = (cur & !(m.wrapping_shl(s))) | ((v & m).wrapping_shl(s));
		self.write32(ram, aligned, next);
	}

	pub fn export(&self) -> Value {
		let mut obj = json!({
			"apicId": self.apic_id,
			"tpr": self.tpr,
			"ldr": self.ldr,
			"dfr": self.dfr,
			"svr": self.svr,
			"isr": self.isr.to_vec(),
			"tmr": self.tmr.to_vec(),
			"irr": self.irr.to_vec(),
			"esr": self.esr,
			"icrLo": self.icr_lo,
			"icrHi": self.icr_hi,
			"lvtTimer": self.lvt_timer,
			"lvtThermal": self.lvt_thermal,
			"lvtPerf": self.lvt_perf,
			"lvtLint0": self.lvt_lint0,
			"lvtLint1": self.lvt_lint1,
			"lvtError": self.lvt_error,
			"timerInitialCount": self.timer_initial_count,
			"timerCurrentCount": self.timer_current_count,
			"timerDivideConfig": self.timer_divide_config,
			"timerCycleAccumulator": self.timer_cycle_accumulator,
		});
		if let Some(map) = obj.as_object_mut() {
			// Omit x2APIC / TSC-deadline keys at default values to stay byte-identical with TS apic.ts.
			if self.x2apic_icr_dest != (self.icr_hi >> 24) {
				map.insert("x2apicIcrDest".into(), json!(self.x2apic_icr_dest));
			}
			if self.x2apic_enabled {
				map.insert("x2apicEnabled".into(), json!(true));
			}
			if self.tsc_deadline != 0 {
				map.insert("tscDeadline".into(), json!(self.tsc_deadline));
			}
		}
		obj
	}

	pub fn import(&mut self, v: &Value) {
		self.apic_id = u32_of(v, "apicId", 0) & 0xFF;
		self.tpr = u32_of(v, "tpr", 0) & 0xFF;
		self.cr8 = ((self.tpr >> 4) & 0xF) as u8;
		self.ldr = u32_of(v, "ldr", 0);
		self.dfr = u32_of(v, "dfr", 0xFFFF_FFFF);
		self.svr = u32_of(v, "svr", 0xFF);
		for i in 0..8 {
			self.isr[i] = v["isr"][i].as_u64().unwrap_or(0) as u32;
			self.tmr[i] = v["tmr"][i].as_u64().unwrap_or(0) as u32;
			self.irr[i] = v["irr"][i].as_u64().unwrap_or(0) as u32;
		}
		self.esr = u32_of(v, "esr", 0);
		self.icr_lo = u32_of(v, "icrLo", 0);
		self.icr_hi = u32_of(v, "icrHi", 0);
		self.x2apic_icr_dest = if v["x2apicIcrDest"].is_number() {
			u32_of(v, "x2apicIcrDest", 0)
		} else {
			self.icr_hi >> 24
		};
		self.x2apic_enabled = v["x2apicEnabled"].as_bool().unwrap_or(false);
		self.tsc_deadline = v["tscDeadline"].as_u64().unwrap_or(0);
		self.lvt_timer = u32_of(v, "lvtTimer", 0x10000);
		self.lvt_thermal = u32_of(v, "lvtThermal", 0x10000);
		self.lvt_perf = u32_of(v, "lvtPerf", 0x10000);
		self.lvt_lint0 = u32_of(v, "lvtLint0", 0x10000);
		self.lvt_lint1 = u32_of(v, "lvtLint1", 0x10000);
		self.lvt_error = u32_of(v, "lvtError", 0x10000);
		self.timer_initial_count = u32_of(v, "timerInitialCount", 0);
		self.timer_current_count = u32_of(v, "timerCurrentCount", 0);
		self.timer_divide_config = u32_of(v, "timerDivideConfig", 0) & 0x0B;
		self.timer_cycle_accumulator = v["timerCycleAccumulator"].as_f64().unwrap_or(0.0).max(0.0);
		if ((self.lvt_timer >> 17) & 3) == 1 && self.timer_initial_count != 0 && self.timer_current_count == 0 {
			// Ensure periodic timers restored at count 0 reload so callers checking current_count != 0 tick them.
			self.timer_current_count = self.timer_initial_count;
		}
	}
}

impl Device for LocalApic {
	fn name(&self) -> &'static str {
		"localApic"
	}

	fn mmio(&self) -> Vec<(u64, u64)> {
		vec![(LOCAL_APIC_BASE, LOCAL_APIC_SIZE)]
	}

	fn read(&mut self, _ctx: &mut DevCtx, _region: usize, offset: u64, size: u8) -> Option<u32> {
		Some(self.read_sized(offset as u32, size))
	}

	fn write(&mut self, ctx: &mut DevCtx, _region: usize, offset: u64, size: u8, value: u32) -> bool {
		self.write_sized(ctx.mem.ram, offset as u32, size, value);
		true
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}

/// One redirection entry the TS passed to onDeliverVector.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IoApicDelivery {
	pub vector: u8,
	pub dest: u8,
	pub dest_mode: u8,
	pub delivery_mode: u8,
	pub level: bool,
}

pub const IOAPIC_ENTRIES: usize = 24;

#[derive(Clone, Debug)]
pub struct IoApic {
	pub io_apic_id: u32,
	pub reg_sel: u32,
	pub redir_lo: [u32; IOAPIC_ENTRIES],
	pub redir_hi: [u32; IOAPIC_ENTRIES],
	pub irq_line_state: u32,
	pub remote_irr: u32,
	pub delivered: Vec<IoApicDelivery>,
}

impl IoApic {
	pub fn new(id: u32) -> IoApic {
		IoApic { io_apic_id: id & 0xFF, reg_sel: 0, redir_lo: [0x10000; IOAPIC_ENTRIES], redir_hi: [0; IOAPIC_ENTRIES], irq_line_state: 0, remote_irr: 0, delivered: Vec::new() }
	}

	pub fn reset(&mut self) {
		self.reg_sel = 0;
		self.redir_lo = [0x10000; IOAPIC_ENTRIES];
		self.redir_hi = [0; IOAPIC_ENTRIES];
		self.irq_line_state = 0;
		self.remote_irr = 0;
	}

	fn deliver(&mut self, gsi: usize) {
		let lo = self.redir_lo[gsi];
		let hi = self.redir_hi[gsi];
		self.delivered.push(IoApicDelivery { vector: (lo & 0xFF) as u8, dest: ((hi >> 24) & 0xFF) as u8, dest_mode: ((lo >> 11) & 1) as u8, delivery_mode: ((lo >> 8) & 7) as u8, level: (lo >> 15) & 1 == 1 });
	}

	pub fn set_irq_level(&mut self, gsi: i32, high: bool) {
		if gsi < 0 || gsi as usize >= IOAPIC_ENTRIES {
			return;
		}
		let g = gsi as usize;
		let bit = 1u32 << g;
		let was_high = self.irq_line_state & bit != 0;
		if !high {
			self.irq_line_state &= !bit;
			return;
		}
		self.irq_line_state |= bit;
		let lo = self.redir_lo[g];
		if lo & 0x10000 != 0 {
			return;
		}
		if (lo >> 15) & 1 == 0 {
			// edge: only a low-to-high transition delivers
			if was_high {
				return;
			}
			self.deliver(g);
			return;
		}
		// level: remote IRR holds off redelivery until the EOI
		if self.remote_irr & bit != 0 {
			return;
		}
		self.remote_irr |= bit;
		self.redir_lo[g] |= 1 << 14;
		self.deliver(g);
	}

	pub fn is_level_triggered(&self, gsi: i32) -> bool {
		if gsi < 0 || gsi as usize >= IOAPIC_ENTRIES {
			return false;
		}
		(self.redir_lo[gsi as usize] >> 15) & 1 == 1
	}

	pub fn raise_irq(&mut self, gsi: i32) {
		self.set_irq_level(gsi, true);
	}

	pub fn lower_irq(&mut self, gsi: i32) {
		self.set_irq_level(gsi, false);
	}

	pub fn handle_eoi(&mut self, vector: u32) {
		let vec = vector & 0xFF;
		for g in 0..IOAPIC_ENTRIES {
			let bit = 1u32 << g;
			if self.remote_irr & bit == 0 {
				continue;
			}
			let lo = self.redir_lo[g];
			if lo & 0xFF != vec {
				continue;
			}
			self.remote_irr &= !bit;
			self.redir_lo[g] &= !(1 << 14);
			let level = (lo >> 15) & 1 == 1;
			let unmasked = lo & 0x10000 == 0;
			if level && unmasked && self.irq_line_state & bit != 0 {
				self.remote_irr |= bit;
				self.redir_lo[g] |= 1 << 14;
				self.deliver(g);
			}
		}
	}

	fn read_indirect(&self, sel: u32) -> u32 {
		match sel {
			0x00 | 0x02 => (self.io_apic_id & 0xFF) << 24,
			// version 0x11, 24 redirection entries
			0x01 => 0x0017_0011,
			0x10..=0x3F => {
				let idx = ((sel - 0x10) >> 1) as usize;
				if idx >= IOAPIC_ENTRIES {
					return 0;
				}
				if sel & 1 == 0 {
					let remote = ((self.remote_irr >> idx) & 1) << 14;
					(self.redir_lo[idx] & !(1 << 14)) | remote
				} else {
					self.redir_hi[idx]
				}
			}
			_ => 0,
		}
	}

	fn write_indirect(&mut self, sel: u32, v: u32) {
		if sel == 0 {
			self.io_apic_id = (v >> 24) & 0xFF;
			return;
		}
		if !(0x10..=0x3F).contains(&sel) {
			return;
		}
		let idx = ((sel - 0x10) >> 1) as usize;
		if idx >= IOAPIC_ENTRIES {
			return;
		}
		if sel & 1 != 0 {
			self.redir_hi[idx] = v & 0xFF00_0000;
			return;
		}
		let bit = 1u32 << idx;
		let level = (v >> 15) & 1 == 1;
		if !level {
			self.remote_irr &= !bit;
		}
		let remote = ((self.remote_irr >> idx) & 1) << 14;
		// delivery status (12) and remote IRR (14) are read-only
		self.redir_lo[idx] = (v & !((1 << 12) | (1 << 14))) | remote;
		// unmasking a level line that is already asserted delivers at once
		if level && self.redir_lo[idx] & 0x10000 == 0 && self.irq_line_state & bit != 0 && self.remote_irr & bit == 0 {
			self.remote_irr |= bit;
			self.redir_lo[idx] |= 1 << 14;
			self.deliver(idx);
		}
	}

	pub fn read32(&self, offset: u32) -> u32 {
		match offset & 0xFF0 {
			0x00 => self.reg_sel & 0xFF,
			0x10 => self.read_indirect(self.reg_sel),
			_ => 0,
		}
	}

	pub fn write32(&mut self, offset: u32, v: u32) {
		match offset & 0xFF0 {
			0x00 => self.reg_sel = v & 0xFF,
			0x10 => self.write_indirect(self.reg_sel, v),
			_ => {}
		}
	}

	pub fn read_sized(&self, offset: u32, size: u8) -> u32 {
		let w = self.read32(offset & !3);
		let s = (offset & 3) * 8;
		match size {
			1 => (w >> s) & 0xFF,
			2 => (w >> s) & 0xFFFF,
			_ => w,
		}
	}

	pub fn write_sized(&mut self, offset: u32, size: u8, v: u32) {
		if size == 4 {
			self.write32(offset, v);
			return;
		}
		let aligned = offset & !3;
		let s = (offset & 3) * 8;
		let m: u32 = if size == 1 { 0xFF } else { 0xFFFF };
		let cur = self.read32(aligned);
		self.write32(aligned, (cur & !(m.wrapping_shl(s))) | ((v & m).wrapping_shl(s)));
	}

	pub fn export(&self) -> Value {
		json!({
			"ioApicId": self.io_apic_id,
			"regSel": self.reg_sel,
			"redirLo": self.redir_lo.to_vec(),
			"redirHi": self.redir_hi.to_vec(),
			"irqLineState": self.irq_line_state,
			"remoteIrr": self.remote_irr,
		})
	}

	pub fn import(&mut self, v: &Value) {
		self.io_apic_id = u32_of(v, "ioApicId", 0) & 0xFF;
		self.reg_sel = u32_of(v, "regSel", 0) & 0xFF;
		for i in 0..IOAPIC_ENTRIES {
			self.redir_lo[i] = v["redirLo"][i].as_u64().map(|x| x as u32).unwrap_or(0x10000);
			self.redir_hi[i] = v["redirHi"][i].as_u64().unwrap_or(0) as u32;
		}
		self.irq_line_state = u32_of(v, "irqLineState", 0);
		self.remote_irr = u32_of(v, "remoteIrr", 0);
	}

	/// Clears orphaned level-triggered `remote_irr` bits (and mirrored bit 14 of `redir_lo`)
	/// for any GSI whose vector is not currently set in `active_vecs` (the OR of every LAPIC's
	/// IRR and ISR bitmaps). Without this, a snapshot captured with a stale `remote_irr` bit
	/// (such as winxp-x64 GSI 10 / UHCI vector 0x51) wedges that shared PCI GSI forever because
	/// no EOI can ever arrive. Returns the bitmask of GSIs cleared.
	pub fn repair_orphaned_remote_irr(&mut self, active_vecs: &[u32; 8]) -> u32 {
		let mut cleared = 0u32;
		for g in 0..IOAPIC_ENTRIES {
			let bit = 1u32 << g;
			let lo = self.redir_lo[g];
			if self.remote_irr & bit == 0 && (lo & (1 << 14)) == 0 {
				continue;
			}
			let vec = (lo & 0xFF) as usize;
			let in_flight = (active_vecs[vec >> 5] & (1u32 << (vec & 31))) != 0;
			if !in_flight {
				self.remote_irr &= !bit;
				self.redir_lo[g] &= !(1 << 14);
				cleared |= bit;
			}
		}
		cleared
	}
}

impl Device for IoApic {
	fn name(&self) -> &'static str {
		"ioApic"
	}

	fn mmio(&self) -> Vec<(u64, u64)> {
		vec![(IO_APIC_BASE, IO_APIC_SIZE)]
	}

	fn read(&mut self, _ctx: &mut DevCtx, _region: usize, offset: u64, size: u8) -> Option<u32> {
		Some(self.read_sized(offset as u32, size))
	}

	fn write(&mut self, _ctx: &mut DevCtx, _region: usize, offset: u64, size: u8, value: u32) -> bool {
		self.write_sized(offset as u32, size, value);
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

	#[test]
	fn periodic_timer_reloads_when_current_is_zero() {
		let mut lapic = LocalApic::new(0);
		lapic.svr = 0x1FF;
		// Mode 1 (periodic), unmasked, vector 0x40, divisor 1 (code 0x0B).
		lapic.lvt_timer = (1 << 17) | 0x40;
		lapic.timer_divide_config = 0x0B;
		lapic.timer_initial_count = 100;
		lapic.timer_current_count = 0;

		assert_eq!(lapic.next_timer_deadline_cycles(), Some(100.0));
		lapic.tick_cycles(40.0);
		assert_eq!(lapic.timer_current_count, 60);
		assert_eq!(lapic.irr, [0; 8]);
		lapic.tick_cycles(60.0);
		assert_eq!(lapic.timer_current_count, 100);
		assert_ne!(lapic.irr[2] & 1, 0, "periodic timer should raise vector 0x40");
	}

	#[test]
	fn periodic_timer_import_reloads_zero_current_count() {
		let mut lapic = LocalApic::new(0);
		lapic.import(&json!({
			"lvtTimer": (1u32 << 17) | 0x40,
			"timerInitialCount": 500,
			"timerCurrentCount": 0,
			"timerDivideConfig": 0x0B,
		}));
		assert_eq!(lapic.timer_current_count, 500);
	}

	#[test]
	fn oneshot_timer_never_reloads_when_current_is_zero() {
		let mut lapic = LocalApic::new(0);
		lapic.svr = 0x1FF;
		// Mode 0 (one-shot), unmasked, vector 0x41.
		lapic.lvt_timer = 0x41;
		lapic.timer_divide_config = 0x0B;
		lapic.timer_initial_count = 100;
		lapic.timer_current_count = 0;

		assert_eq!(lapic.next_timer_deadline_cycles(), None);
		lapic.tick_cycles(150.0);
		assert_eq!(lapic.timer_current_count, 0);
		assert_eq!(lapic.irr, [0; 8]);

		lapic.import(&json!({
			"lvtTimer": 0x41,
			"timerInitialCount": 500,
			"timerCurrentCount": 0,
			"timerDivideConfig": 0x0B,
		}));
		assert_eq!(lapic.timer_current_count, 0);
	}

	#[test]
	fn masked_periodic_timer_has_no_deadline() {
		let mut lapic = LocalApic::new(0);
		lapic.lvt_timer = (1 << 17) | 0x10000 | 0xFD;
		lapic.timer_divide_config = 0x0B;
		lapic.timer_initial_count = 100;
		lapic.timer_current_count = 0;
		assert_eq!(lapic.next_timer_deadline_cycles(), None);
	}

	#[test]
	fn repair_orphaned_remote_irr_unblocks_only_unmatched_gsis() {
		let mut ioapic = IoApic::new(1);
		ioapic.import(&json!({
			"ioApicId": 1,
			"regSel": 0x24,
			"redirLo": [0x100FF, 0x971, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0xD1, 0xA9B1, 0xA951, 0x100FF, 0x100FF, 0x100FF, 0x991, 0x981, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF, 0x100FF],
			"redirHi": [0, 0x01000000, 0, 0, 0, 0, 0, 0, 0xFF000000u32, 0x01000000, 0x01000000, 0, 0, 0, 0x01000000, 0x01000000, 0, 0, 0, 0, 0, 0, 0, 0],
			"irqLineState": 0,
			"remoteIrr": (1u32 << 9) | (1u32 << 10),
		}));
		// While remote_irr bit 10 is stuck, raising GSI 10 (USB UHCI) delivers nothing.
		ioapic.raise_irq(10);
		assert!(ioapic.delivered.is_empty());
		ioapic.lower_irq(10);

		// Keep vector 0xB1 (GSI 9) marked in-flight; vector 0x51 (GSI 10) is orphaned.
		let mut active = [0u32; 8];
		active[0xB1 >> 5] |= 1u32 << (0xB1 & 31);
		assert_eq!(ioapic.repair_orphaned_remote_irr(&active), 1u32 << 10);
		assert_eq!(ioapic.remote_irr, 1u32 << 9);
		assert_eq!(ioapic.redir_lo[10] & (1 << 14), 0);

		// Raising GSI 10 now delivers vector 0x51 immediately.
		ioapic.raise_irq(10);
		assert_eq!(ioapic.delivered.len(), 1);
		assert_eq!(ioapic.delivered[0].vector, 0x51);
	}

	#[test]
	fn tpr_and_cr8_stay_synced_for_masking() {
		let mut lapic = LocalApic::new(0);
		let mut ram = [0u8; 64];
		lapic.svr = 0x1FF;
		lapic.raise_vector(0x55, false);
		assert_eq!(lapic.pending_vector(&mut ram), 0x55);

		// 32-bit Windows MMIO TPR write masks vectors <= class 5.
		lapic.write32(&mut ram, 0x080, 0x50);
		assert_eq!(lapic.tpr, 0x50);
		assert_eq!(lapic.cr8, 5);
		assert_eq!(lapic.pending_vector(&mut ram), -1);
		assert_eq!(lapic.read32(0x0A0), 0x50);

		// Raising vector 0x65 passes class 5.
		lapic.raise_vector(0x65, false);
		assert_eq!(lapic.pending_vector(&mut ram), 0x65);

		// Lowering TPR via MMIO unmasks vector 0x55 again.
		lapic.write32(&mut ram, 0x080, 0x40);
		assert_eq!(lapic.cr8, 4);
		assert_eq!(lapic.pending_vector(&mut ram), 0x65);

		// Writing CR8 updates TPR and masks both 0x55 and 0x65.
		lapic.set_tpr_from_cr8(7);
		assert_eq!(lapic.tpr, 0x70);
		assert_eq!(lapic.cr8, 7);
		assert_eq!(lapic.pending_vector(&mut ram), -1);

		// Snapshot import syncs cr8 from tpr.
		lapic.import(&json!({ "svr": 0x1FF, "tpr": 0x30 }));
		assert_eq!(lapic.tpr, 0x30);
		assert_eq!(lapic.cr8, 3);

		// Reset clears both tpr and cr8.
		lapic.reset();
		assert_eq!(lapic.tpr, 0);
		assert_eq!(lapic.cr8, 0);
	}
}
