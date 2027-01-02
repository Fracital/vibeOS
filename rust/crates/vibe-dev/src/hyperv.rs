//! Hyper-V TLFS enlightenments: HyperVEnlightenments from src/dos/hyperv.ts (the 0x4000_00xx
//! CPUID leaves and synthetic MSRs) and, from src/dos/hypervisorWasm.ts, the reference TSC
//! page, the APIC assist page and the HLT idle warper.
//!
//! The TS takes clocks and APIC hooks as callbacks; here they are plain arguments or a
//! queue the machine drains:
//!
//! - performance.now() (boot time, TIME_REF_COUNT): `HyperV::new(.., boot_ms)` and the
//!   `now_ms` argument of `read_msr`.
//! - onApicTprRead(): the `apic_tpr` argument of `read_msr` (vibeDos passes the BSP local
//!   APIC's TPR register, read32(0x080)).
//! - onApicEoi(), onApicIcrWrite(lo, hi), onApicTprWrite(v): `HyperV::apic_ops`. vibeDos
//!   turns them into local APIC writes: EOI is write32(0x0B0, 0), ICR is write32(0x310, hi)
//!   then write32(0x300, lo), TPR is write32(0x080, v).

use serde_json::{Value, json};

use crate::device::Device;

pub const HV_CPUID_VENDOR_AND_MAX_FUNCTIONS: u32 = 0x4000_0000;
pub const HV_CPUID_INTERFACE: u32 = 0x4000_0001;
pub const HV_CPUID_VERSION: u32 = 0x4000_0002;
pub const HV_CPUID_FEATURES: u32 = 0x4000_0003;
pub const HV_CPUID_ENLIGHTMENT_INFO: u32 = 0x4000_0004;
pub const HV_CPUID_IMPLEMENT_LIMITS: u32 = 0x4000_0005;

pub const HV_VENDOR_EBX: u32 = 0x7263_694D;
pub const HV_VENDOR_ECX: u32 = 0x666F_736F;
pub const HV_VENDOR_EDX: u32 = 0x7648_2074;
pub const HV_INTERFACE_EAX: u32 = 0x3123_7648;
pub const HV_VERSION_BUILD: u32 = 2600;
pub const HV_VERSION_MAJOR_MINOR: u32 = 0x000A_0000;

pub const HV_PRIV_ACCESS_FREQUENCY_REGS: u32 = 1 << 11;
const HV_PRIV_ALL: u32 = 1 | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 9) | HV_PRIV_ACCESS_FREQUENCY_REGS;
const HV_MISC_GUEST_IDLE: u32 = 1 << 5;
pub const HV_MISC_FREQUENCY_REGS_AVAILABLE: u32 = 1 << 8;
const HV_MISC_DIRECT_SYNTHETIC_TIMERS: u32 = 1 << 19;
const HV_MISC_GPUP_PARAVIRT: u32 = 1 << 24;
pub const HV_REC_APIC_ACCESS_MSRS: u32 = 1 << 3;
pub const HV_REC_RELAXED_TIMING: u32 = 1 << 5;
pub const HV_REC_EX_PROCESSOR_MASKS: u32 = 1 << 11;
pub const HV_REC_NO_NONARCH_CORE_SHARING: u32 = 1 << 18;
const HV_REC_SPINLOCK_RETRIES: u32 = 0xFFF;

pub const DEFAULT_HV_TSC_FREQ_HZ: u64 = 3_000_000_000;
pub const DEFAULT_HV_APIC_FREQ_HZ: u64 = 100_000_000;

pub const HV_X64_MSR_GUEST_OS_ID: u32 = 0x4000_0000;
pub const HV_X64_MSR_HYPERCALL: u32 = 0x4000_0001;
pub const HV_X64_MSR_VP_INDEX: u32 = 0x4000_0002;
pub const HV_X64_MSR_TIME_REF_COUNT: u32 = 0x4000_0020;
pub const HV_X64_MSR_REFERENCE_TSC: u32 = 0x4000_0021;
pub const HV_X64_MSR_TSC_FREQUENCY: u32 = 0x4000_0022;
pub const HV_X64_MSR_APIC_FREQUENCY: u32 = 0x4000_0023;
pub const HV_X64_MSR_EOI: u32 = 0x4000_0070;
pub const HV_X64_MSR_ICR: u32 = 0x4000_0071;
pub const HV_X64_MSR_TPR: u32 = 0x4000_0072;
pub const HV_X64_MSR_APIC_ASSIST_PAGE: u32 = 0x4000_0073;
pub const HV_X64_MSR_STIMER0_CONFIG: u32 = 0x4000_00B0;
pub const HV_X64_MSR_STIMER0_COUNT: u32 = 0x4000_00B1;
pub const HV_X64_MSR_STIMER1_CONFIG: u32 = 0x4000_00B2;
pub const HV_X64_MSR_STIMER1_COUNT: u32 = 0x4000_00B3;
pub const HV_X64_MSR_STIMER2_CONFIG: u32 = 0x4000_00B4;
pub const HV_X64_MSR_STIMER2_COUNT: u32 = 0x4000_00B5;
pub const HV_X64_MSR_STIMER3_CONFIG: u32 = 0x4000_00B6;
pub const HV_X64_MSR_STIMER3_COUNT: u32 = 0x4000_00B7;

pub const HV_PAGE_SIZE: usize = 4096;
const HV_APIC_ASSIST_NO_EOI_BIT: u32 = 1;

/// A JS bigint as dev_trace.mjs normalizes it: a number while it is a safe integer,
/// else its decimal string. Shared by the state dumps of these classes.
pub fn jbig(v: i128) -> Value {
	const SAFE: i128 = (1 << 53) - 1;
	if (-SAFE..=SAFE).contains(&v) { json!(v as i64) } else { json!(v.to_string()) }
}

/// APIC accesses the TS made through its callbacks, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HvApicOp {
	Eoi,
	IcrWrite(u32, u32),
	TprWrite(u32),
}

#[derive(Clone, Debug)]
pub struct HyperV {
	pub max_vcpus: u32,
	pub max_logical_processors: u32,
	pub gpu_paravirt: bool,
	pub tsc_freq_hz: u64,
	pub apic_freq_hz: u64,
	pub guest_os_id_lo: u32,
	pub guest_os_id_hi: u32,
	pub hypercall_lo: u32,
	pub hypercall_hi: u32,
	pub icr_lo: u32,
	pub icr_hi: u32,
	pub tpr: u32,
	pub eoi_count: u32,
	pub boot_time_ms: f64,
	pub last_time_ref_ticks: u64,
	pub stimer_config: [u64; 4],
	pub stimer_count: [u64; 4],
	/// Whether the APIC callbacks are wired (all three are in vibeDos); without them EOI,
	/// ICR and TPR writes only update the local copies, as in the TS.
	pub apic_hooks: bool,
	pub apic_ops: Vec<HvApicOp>,
}

impl HyperV {
	/// `max_vcpus`/`max_lp` are the TS options (defaults 8 and max_vcpus); `boot_ms` is the
	/// clock reading the TS takes in its constructor.
	pub fn new(max_vcpus: Option<f64>, max_lp: Option<f64>, gpu_paravirt: bool, boot_ms: f64) -> HyperV {
		let mv = max_vcpus.unwrap_or(8.0).floor().max(1.0) as u32;
		let ml = (max_lp.unwrap_or(mv as f64).floor()).max(mv as f64) as u32;
		HyperV {
			max_vcpus: mv,
			max_logical_processors: ml,
			gpu_paravirt,
			tsc_freq_hz: DEFAULT_HV_TSC_FREQ_HZ,
			apic_freq_hz: DEFAULT_HV_APIC_FREQ_HZ,
			guest_os_id_lo: 0,
			guest_os_id_hi: 0,
			hypercall_lo: 0,
			hypercall_hi: 0,
			icr_lo: 0,
			icr_hi: 0,
			tpr: 0,
			eoi_count: 0,
			boot_time_ms: boot_ms,
			last_time_ref_ticks: 0,
			stimer_config: [0; 4],
			stimer_count: [0; 4],
			apic_hooks: true,
			apic_ops: Vec::new(),
		}
	}

	pub fn reset(&mut self) {
		self.guest_os_id_lo = 0;
		self.guest_os_id_hi = 0;
		self.hypercall_lo = 0;
		self.hypercall_hi = 0;
		self.icr_lo = 0;
		self.icr_hi = 0;
		self.tpr = 0;
		self.eoi_count = 0;
		self.last_time_ref_ticks = 0;
		self.stimer_config = [0; 4];
		self.stimer_count = [0; 4];
	}

	/// EAX, EBX, ECX, EDX of a hypervisor leaf, or None outside 0x4000_0000..=0x4000_0005.
	pub fn cpuid(&self, leaf: u32) -> Option<[u32; 4]> {
		Some(match leaf {
			HV_CPUID_VENDOR_AND_MAX_FUNCTIONS => [HV_CPUID_IMPLEMENT_LIMITS, HV_VENDOR_EBX, HV_VENDOR_ECX, HV_VENDOR_EDX],
			HV_CPUID_INTERFACE => [HV_INTERFACE_EAX, 0, 0, 0],
			HV_CPUID_VERSION => [HV_VERSION_BUILD, HV_VERSION_MAJOR_MINOR, 0, 0],
			HV_CPUID_FEATURES => {
				let edx = HV_MISC_GUEST_IDLE
					| HV_MISC_FREQUENCY_REGS_AVAILABLE
					| HV_MISC_DIRECT_SYNTHETIC_TIMERS
					| if self.gpu_paravirt { HV_MISC_GPUP_PARAVIRT } else { 0 };
				[HV_PRIV_ALL, 0, 0, edx]
			}
			HV_CPUID_ENLIGHTMENT_INFO => [
				HV_REC_APIC_ACCESS_MSRS | HV_REC_RELAXED_TIMING | HV_REC_EX_PROCESSOR_MASKS | HV_REC_NO_NONARCH_CORE_SHARING,
				HV_REC_SPINLOCK_RETRIES,
				0,
				0,
			],
			HV_CPUID_IMPLEMENT_LIMITS => [self.max_vcpus, self.max_logical_processors, 0, 0],
			_ => return None,
		})
	}

	/// The partition reference counter in 100 ns ticks, never going backwards.
	pub fn read_time_ref_count(&mut self, now_ms: f64, cycles: u32) -> (u32, u32) {
		let elapsed = (now_ms - self.boot_time_ms).max(0.0);
		let wall = (elapsed * 10_000.0).floor() as u64;
		let cand = wall + cycles as u64;
		if cand > self.last_time_ref_ticks {
			self.last_time_ref_ticks = cand;
		} else {
			self.last_time_ref_ticks += 1;
		}
		(self.last_time_ref_ticks as u32, (self.last_time_ref_ticks >> 32) as u32)
	}

	/// Integer fast path for virtual-clock 100 ns partition reference counter reads.
	#[inline]
	pub fn read_time_ref_count_ns(&mut self, now_ns: u64) -> (u32, u32) {
		let cand = now_ns / 100;
		if cand > self.last_time_ref_ticks {
			self.last_time_ref_ticks = cand;
		} else {
			self.last_time_ref_ticks += 1;
		}
		(self.last_time_ref_ticks as u32, (self.last_time_ref_ticks >> 32) as u32)
	}

	pub fn read_msr(&mut self, msr: u32, vp_index: u32, cycles: u32, now_ms: f64, apic_tpr: Option<u32>) -> Option<(u32, u32)> {
		Some(match msr {
			HV_X64_MSR_GUEST_OS_ID => (self.guest_os_id_lo, self.guest_os_id_hi),
			HV_X64_MSR_HYPERCALL => (self.hypercall_lo, self.hypercall_hi),
			HV_X64_MSR_VP_INDEX => (vp_index, 0),
			HV_X64_MSR_TIME_REF_COUNT => self.read_time_ref_count(now_ms, cycles),
			HV_X64_MSR_TSC_FREQUENCY => (self.tsc_freq_hz as u32, (self.tsc_freq_hz >> 32) as u32),
			HV_X64_MSR_APIC_FREQUENCY => (self.apic_freq_hz as u32, (self.apic_freq_hz >> 32) as u32),
			HV_X64_MSR_EOI => (0, 0),
			HV_X64_MSR_ICR => (self.icr_lo, self.icr_hi),
			HV_X64_MSR_TPR => (if self.apic_hooks { apic_tpr.unwrap_or(self.tpr) } else { self.tpr }, 0),
			HV_X64_MSR_STIMER0_CONFIG..=HV_X64_MSR_STIMER3_COUNT => {
				let idx = ((msr - HV_X64_MSR_STIMER0_CONFIG) >> 1) as usize;
				let v = if msr & 1 == 0 { self.stimer_config[idx] } else { self.stimer_count[idx] };
				(v as u32, (v >> 32) as u32)
			}
			_ => return None,
		})
	}

	pub fn write_msr(&mut self, msr: u32, lo: u32, hi: u32) -> bool {
		match msr {
			HV_X64_MSR_GUEST_OS_ID => {
				self.guest_os_id_lo = lo;
				self.guest_os_id_hi = hi;
			}
			HV_X64_MSR_HYPERCALL => {
				self.hypercall_lo = lo;
				self.hypercall_hi = hi;
			}
			// read-only synthetic MSRs take writes without effect
			HV_X64_MSR_VP_INDEX
			| HV_X64_MSR_TIME_REF_COUNT
			| HV_X64_MSR_TSC_FREQUENCY
			| HV_X64_MSR_APIC_FREQUENCY => {}
			HV_X64_MSR_EOI => {
				self.eoi_count = self.eoi_count.wrapping_add(1);
				if self.apic_hooks {
					self.apic_ops.push(HvApicOp::Eoi);
				}
			}
			HV_X64_MSR_ICR => {
				self.icr_lo = lo;
				self.icr_hi = hi;
				if self.apic_hooks {
					self.apic_ops.push(HvApicOp::IcrWrite(lo, hi));
				}
			}
			HV_X64_MSR_TPR => {
				self.tpr = lo & 0xFF;
				if self.apic_hooks {
					self.apic_ops.push(HvApicOp::TprWrite(self.tpr));
				}
			}
			HV_X64_MSR_STIMER0_CONFIG..=HV_X64_MSR_STIMER3_COUNT => {
				let idx = ((msr - HV_X64_MSR_STIMER0_CONFIG) >> 1) as usize;
				let val = ((hi as u64) << 32) | lo as u64;
				if msr & 1 == 0 {
					self.stimer_config[idx] = val;
				} else {
					self.stimer_count[idx] = val;
				}
			}
			_ => return false,
		}
		true
	}

	pub fn import_state(&mut self, v: &Value) {
		self.guest_os_id_lo = v["guestOsIdLo"].as_u64().unwrap_or(0) as u32;
		self.guest_os_id_hi = v["guestOsIdHi"].as_u64().unwrap_or(0) as u32;
		self.hypercall_lo = v["hypercallLo"].as_u64().unwrap_or(0) as u32;
		self.hypercall_hi = v["hypercallHi"].as_u64().unwrap_or(0) as u32;
		self.icr_lo = v["icrLo"].as_u64().unwrap_or(0) as u32;
		self.icr_hi = v["icrHi"].as_u64().unwrap_or(0) as u32;
		self.tpr = (v["tpr"].as_u64().unwrap_or(0) as u32) & 0xFF;
		self.eoi_count = v["eoiCount"].as_u64().unwrap_or(0) as u32;
		if let Some(hz) = parse_u64_flex(&v["tscFreqHz"]).filter(|&hz| hz > 0) {
			self.tsc_freq_hz = hz;
		}
		if let Some(hz) = v["apicFreqHz"].as_u64().filter(|&hz| hz > 0) {
			self.apic_freq_hz = hz;
		}
		if let Some(ticks) = v["lastTimeRefTicks"]
			.as_u64()
			.or_else(|| v["lastTimeRefTicks"].as_str().and_then(|s| s.parse::<u64>().ok()))
			.or_else(|| v["timeRefTicks"].as_str().and_then(|s| u64::from_str_radix(s, 16).ok()))
		{
			self.last_time_ref_ticks = ticks;
		}
		if let Some(cfg) = v["stimerConfig"].as_array() {
			for (i, slot) in self.stimer_config.iter_mut().enumerate() {
				*slot = cfg.get(i).and_then(|x| x.as_u64()).unwrap_or(0);
			}
		}
		if let Some(cnt) = v["stimerCount"].as_array() {
			for (i, slot) in self.stimer_count.iter_mut().enumerate() {
				*slot = cnt.get(i).and_then(|x| x.as_u64()).unwrap_or(0);
			}
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"maxVcpus": self.max_vcpus,
			"maxLogicalProcessors": self.max_logical_processors,
			"gpuParavirt": self.gpu_paravirt,
			"tscFreqHz": self.tsc_freq_hz,
			"apicFreqHz": self.apic_freq_hz,
			"guestOsIdLo": self.guest_os_id_lo,
			"guestOsIdHi": self.guest_os_id_hi,
			"hypercallLo": self.hypercall_lo,
			"hypercallHi": self.hypercall_hi,
			"icrLo": self.icr_lo,
			"icrHi": self.icr_hi,
			"tpr": self.tpr,
			"eoiCount": self.eoi_count,
			"timeRefTicks": format!("{:x}", self.last_time_ref_ticks),
			"lastTimeRefTicks": jbig(self.last_time_ref_ticks as i128),
			"stimerConfig": self.stimer_config.to_vec(),
			"stimerCount": self.stimer_count.to_vec(),
		})
	}
}

/// The TS class has no port or MMIO decode; the impl lets the harness and machine dumps
/// carry its state like any other device.
impl Device for HyperV {
	fn name(&self) -> &'static str {
		"hyperv"
	}

	fn export_state(&self) -> Value {
		self.export()
	}
}

fn page_in(ram: &[u8], off: u64, len: usize) -> Option<usize> {
	let o = usize::try_from(off).ok()?;
	if o.checked_add(len)? > ram.len() { None } else { Some(o) }
}

/// HV_X64_MSR_REFERENCE_TSC: a guest page from which RDTSC converts to 100 ns time.
#[derive(Clone, Debug)]
pub struct HvRefTscPage {
	pub enabled: bool,
	pub gpa: u64,
	pub tsc_sequence: u32,
	pub tsc_scale: u64,
	pub tsc_offset: i64,
	pub tsc_freq_hz: f64,
	msr_lo: u32,
	msr_hi: u32,
}

impl HvRefTscPage {
	pub fn new(tsc_freq_hz: f64, tsc_offset_100ns: i64) -> HvRefTscPage {
		let hz = tsc_freq_hz.floor().max(10_000_001.0);
		HvRefTscPage { enabled: false, gpa: 0, tsc_sequence: 1, tsc_scale: Self::compute_tsc_scale(hz), tsc_offset: tsc_offset_100ns, tsc_freq_hz: hz, msr_lo: 0, msr_hi: 0 }
	}

	/// round(10_000_000 * 2^64 / hz), per the TLFS.
	pub fn compute_tsc_scale(tsc_freq_hz: f64) -> u64 {
		let hz = tsc_freq_hz.floor().max(10_000_001.0) as u128;
		(((10_000_000u128 << 64) + (hz >> 1)) / hz) as u64
	}

	pub fn reset(&mut self) {
		self.enabled = false;
		self.gpa = 0;
		self.msr_lo = 0;
		self.msr_hi = 0;
		self.tsc_sequence = 1;
		self.tsc_scale = Self::compute_tsc_scale(self.tsc_freq_hz);
		self.tsc_offset = 0;
	}

	pub fn read_msr(&self) -> (u32, u32) {
		(self.msr_lo, self.msr_hi)
	}

	pub fn write_msr(&mut self, lo: u32, hi: u32, ram: Option<&mut [u8]>) {
		self.msr_lo = lo;
		self.msr_hi = hi;
		self.enabled = lo & 1 != 0;
		self.gpa = (((hi as u64) << 32) | lo as u64) & !0xFFF;
		if let (true, Some(ram)) = (self.enabled, ram) {
			if self.tsc_sequence == 0 || self.tsc_sequence == 0xFFFF_FFFF {
				self.tsc_sequence = 1;
			}
			self.write_to_guest(ram, None);
		}
	}

	pub fn recalibrate(&mut self, tsc_freq_hz: f64, tsc_offset_100ns: Option<i64>, ram: Option<&mut [u8]>) {
		self.tsc_freq_hz = tsc_freq_hz.floor().max(10_000_001.0);
		self.tsc_scale = Self::compute_tsc_scale(self.tsc_freq_hz);
		self.tsc_offset = tsc_offset_100ns.unwrap_or(self.tsc_offset);
		let mut next = self.tsc_sequence.wrapping_add(1);
		if next == 0 || next == 0xFFFF_FFFF {
			next = 1;
		}
		self.tsc_sequence = next;
		if let (true, Some(ram)) = (self.enabled, ram) {
			self.write_to_guest(ram, None);
		}
	}

	/// Recalibrates `tsc_freq_hz`/`tsc_scale` while adjusting `tsc_offset` so
	/// `reference_time_100ns(current_tsc)` stays continuous instead of jumping backward.
	pub fn recalibrate_preserving_time(&mut self, tsc_freq_hz: f64, current_tsc: u64, ram: Option<&mut [u8]>) {
		let old_ref = self.reference_time_100ns(current_tsc);
		let hz = tsc_freq_hz.floor().max(10_000_001.0);
		let new_scale = Self::compute_tsc_scale(hz);
		let new_scaled = ((current_tsc as u128 * new_scale as u128) >> 64) as u64 as i64;
		let new_offset = old_ref.wrapping_sub(new_scaled);
		self.recalibrate(hz, Some(new_offset), ram);
	}

	pub fn invalidate(&mut self, ram: Option<&mut [u8]>) {
		self.tsc_sequence = 0;
		if let (true, Some(ram)) = (self.enabled, ram) {
			self.write_to_guest(ram, None);
		}
	}

	pub fn write_to_guest(&self, ram: &mut [u8], base: Option<u64>) -> bool {
		let Some(o) = page_in(ram, base.unwrap_or(self.gpa), HV_PAGE_SIZE) else { return false };
		let p = &mut ram[o..o + HV_PAGE_SIZE];
		p.fill(0);
		p[0..4].copy_from_slice(&self.tsc_sequence.to_le_bytes());
		p[8..16].copy_from_slice(&self.tsc_scale.to_le_bytes());
		p[16..24].copy_from_slice(&self.tsc_offset.to_le_bytes());
		true
	}

	/// ((tsc * scale) >> 64) + offset, the guest's formula.
	pub fn reference_time_100ns(&self, tsc: u64) -> i64 {
		let scaled = ((tsc as u128 * self.tsc_scale as u128) >> 64) as u64;
		(scaled as i64).wrapping_add(self.tsc_offset)
	}

	pub fn export(&self) -> Value {
		json!({
			"enabled": self.enabled,
			"gpa": jbig(self.gpa as i128),
			"tscSequence": self.tsc_sequence,
			"tscScale": jbig(self.tsc_scale as i128),
			"tscOffset": jbig(self.tsc_offset as i128),
			"tscFreqHz": self.tsc_freq_hz,
			"msr": [self.msr_lo, self.msr_hi],
		})
	}

	pub fn import_state(&mut self, v: &Value) {
		let msr_lo = v["msr"]
			.get(0)
			.and_then(|x| x.as_u64())
			.or_else(|| v["msrLo"].as_u64())
			.unwrap_or(0) as u32;
		let msr_hi = v["msr"]
			.get(1)
			.and_then(|x| x.as_u64())
			.or_else(|| v["msrHi"].as_u64())
			.unwrap_or(0) as u32;
		self.msr_lo = msr_lo;
		self.msr_hi = msr_hi;
		self.enabled = v["enabled"].as_bool().unwrap_or((msr_lo & 1) != 0);
		self.gpa = parse_u64_flex(&v["gpa"])
			.unwrap_or_else(|| (((msr_hi as u64) << 32) | msr_lo as u64) & !0xFFF);
		if let Some(hz) = v["tscFreqHz"]
			.as_f64()
			.filter(|&hz| hz.is_finite() && hz > 0.0)
			.or_else(|| parse_u64_flex(&v["tscFreqHz"]).filter(|&hz| hz > 0).map(|hz| hz as f64))
		{
			self.tsc_freq_hz = hz.floor().max(10_000_001.0);
		}
		self.tsc_sequence = v["tscSequence"].as_u64().unwrap_or(1) as u32;
		let expected_scale = Self::compute_tsc_scale(self.tsc_freq_hz);
		self.tsc_scale = parse_u64_flex(&v["tscScale"])
			.filter(|&s| s > 0 && s.abs_diff(expected_scale) <= 1)
			.unwrap_or(expected_scale);
		self.tsc_offset = parse_i64_flex(&v["tscOffset"]).unwrap_or(0);
	}
}

/// HV_X64_MSR_APIC_ASSIST_PAGE: the NoEOIRequired fast path that lets the guest skip the
/// EOI trap for edge-triggered interrupts.
#[derive(Clone, Debug, Default)]
pub struct HvApicAssistPage {
	pub enabled: bool,
	pub gpa: u64,
	pub armed: bool,
	pub armed_count: u32,
	pub fast_eoi_count: u32,
	msr_lo: u32,
	msr_hi: u32,
}

impl HvApicAssistPage {
	pub fn reset(&mut self) {
		*self = HvApicAssistPage::default();
	}

	pub fn read_msr(&self) -> (u32, u32) {
		(self.msr_lo, self.msr_hi)
	}

	pub fn write_msr(&mut self, lo: u32, hi: u32, ram: Option<&mut [u8]>) {
		self.msr_lo = lo;
		self.msr_hi = hi;
		self.enabled = lo & 1 != 0;
		self.gpa = (((hi as u64) << 32) | lo as u64) & !0xFFF;
		self.armed = false;
		if let (true, Some(ram)) = (self.enabled, ram) {
			if let Some(o) = page_in(ram, self.gpa, HV_PAGE_SIZE) {
				ram[o..o + HV_PAGE_SIZE].fill(0);
			}
		}
	}

	fn word(&self, ram: &[u8], base: Option<u64>) -> Option<(usize, u32)> {
		let o = page_in(ram, base.unwrap_or(self.gpa), 4)?;
		Some((o, u32::from_le_bytes(ram[o..o + 4].try_into().unwrap())))
	}

	pub fn arm_no_eoi(&mut self, ram: &mut [u8], base: Option<u64>) -> bool {
		if !self.enabled {
			return false;
		}
		let Some((o, cur)) = self.word(ram, base) else { return false };
		ram[o..o + 4].copy_from_slice(&(cur | HV_APIC_ASSIST_NO_EOI_BIT).to_le_bytes());
		self.armed = true;
		self.armed_count = self.armed_count.wrapping_add(1);
		true
	}

	/// True when the guest cleared NoEOIRequired instead of writing the EOI register.
	pub fn consume_eoi_assist(&mut self, ram: &[u8], base: Option<u64>) -> bool {
		if !self.enabled || !self.armed {
			return false;
		}
		let Some((_, cur)) = self.word(ram, base) else { return false };
		if cur & HV_APIC_ASSIST_NO_EOI_BIT == 0 {
			self.armed = false;
			self.fast_eoi_count = self.fast_eoi_count.wrapping_add(1);
			return true;
		}
		false
	}

	pub fn disarm(&mut self, ram: &mut [u8], base: Option<u64>) {
		self.armed = false;
		if !self.enabled {
			return;
		}
		if let Some((o, cur)) = self.word(ram, base) {
			ram[o..o + 4].copy_from_slice(&(cur & !HV_APIC_ASSIST_NO_EOI_BIT).to_le_bytes());
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"enabled": self.enabled,
			"gpa": jbig(self.gpa as i128),
			"armed": self.armed,
			"armedCount": self.armed_count,
			"fastEoiCount": self.fast_eoi_count,
			"msr": [self.msr_lo, self.msr_hi],
		})
	}

	pub fn import_state(&mut self, v: &Value) {
		let msr_lo = v["msr"]
			.get(0)
			.and_then(|x| x.as_u64())
			.or_else(|| v["msrLo"].as_u64())
			.unwrap_or(0) as u32;
		let msr_hi = v["msr"]
			.get(1)
			.and_then(|x| x.as_u64())
			.or_else(|| v["msrHi"].as_u64())
			.unwrap_or(0) as u32;
		self.msr_lo = msr_lo;
		self.msr_hi = msr_hi;
		self.enabled = v["enabled"].as_bool().unwrap_or((msr_lo & 1) != 0);
		self.gpa = parse_u64_flex(&v["gpa"])
			.unwrap_or_else(|| (((msr_hi as u64) << 32) | msr_lo as u64) & !0xFFF);
		self.armed = v["armed"].as_bool().unwrap_or(false);
		self.armed_count = v["armedCount"].as_u64().unwrap_or(0) as u32;
		self.fast_eoi_count = v["fastEoiCount"].as_u64().unwrap_or(0) as u32;
	}
}

pub(crate) fn parse_u64_flex(v: &Value) -> Option<u64> {
	if let Some(n) = v.as_u64() {
		return Some(n);
	}
	if let Some(f) = v.as_f64().filter(|f| f.is_finite() && *f >= 0.0) {
		return Some(f.floor() as u64);
	}
	let s = v.as_str()?.trim();
	if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
		return u64::from_str_radix(hex, 16).ok();
	}
	s.parse::<u64>().ok().or_else(|| u64::from_str_radix(s, 16).ok())
}

fn parse_i64_flex(v: &Value) -> Option<i64> {
	if let Some(n) = v.as_i64() {
		return Some(n);
	}
	let s = v.as_str()?.trim();
	if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
		return i64::from_str_radix(hex, 16).ok();
	}
	s.parse::<i64>().ok().or_else(|| i64::from_str_radix(s, 16).ok())
}

/// Timer deadlines in ns from now; None (or negative, NaN, infinite) means no deadline.
#[derive(Clone, Copy, Debug, Default)]
pub struct TimerDeadlines {
	pub pit_ns: Option<f64>,
	pub rtc_ns: Option<f64>,
	pub hpet_ns: Option<f64>,
	pub lapic_ns: Option<f64>,
	pub external_ns: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HltWarpDecision {
	pub can_warp: bool,
	pub warp_ns: f64,
	pub warp_cycles: f64,
	/// "pit", "rtc", "hpet", "lapic", "external", "clamp" or "none".
	pub source: &'static str,
	pub clamped: bool,
}

/// HltIdleWarper: on HLT with interrupts enabled, jump guest time to the next timer
/// deadline, capped so input stays responsive.
#[derive(Clone, Debug)]
pub struct HltIdleWarper {
	pub cpu_hz: f64,
	pub max_warp_ns: f64,
	pub min_warp_ns: f64,
	pub input_cooldown_ns: f64,
	pub input_max_warp_ns: f64,
	pub total_warps: u64,
	pub total_warped_ns: f64,
	pub total_warped_cycles: f64,
	pub clamped_warps: u64,
	last_input_ns: f64,
}

impl HltIdleWarper {
	pub fn new(cpu_hz: Option<f64>, max_warp_ns: Option<f64>, min_warp_ns: Option<f64>, input_cooldown_ns: Option<f64>, input_max_warp_ns: Option<f64>) -> HltIdleWarper {
		HltIdleWarper {
			cpu_hz: cpu_hz.unwrap_or(1e9).max(1.0),
			max_warp_ns: max_warp_ns.unwrap_or(8e6).max(1.0),
			min_warp_ns: min_warp_ns.unwrap_or(1e3).max(0.0),
			input_cooldown_ns: input_cooldown_ns.unwrap_or(2e6).max(0.0),
			input_max_warp_ns: input_max_warp_ns.unwrap_or(1e6).max(1.0),
			total_warps: 0,
			total_warped_ns: 0.0,
			total_warped_cycles: 0.0,
			clamped_warps: 0,
			last_input_ns: f64::NEG_INFINITY,
		}
	}

	pub fn notify_input(&mut self, now_ns: f64) {
		self.last_input_ns = now_ns;
	}

	pub fn reset(&mut self) {
		self.total_warps = 0;
		self.total_warped_ns = 0.0;
		self.total_warped_cycles = 0.0;
		self.clamped_warps = 0;
		self.last_input_ns = f64::NEG_INFINITY;
	}

	/// `now_ns` defaults to infinity in the TS, which disables the input window.
	pub fn compute_warp(&mut self, interrupt_flag: bool, d: &TimerDeadlines, pending_irq: bool, now_ns: f64) -> HltWarpDecision {
		let none = HltWarpDecision { can_warp: false, warp_ns: 0.0, warp_cycles: 0.0, source: "none", clamped: false };
		if !interrupt_flag || pending_irq {
			return none;
		}
		let mut best = f64::INFINITY;
		let mut source = "clamp";
		for (name, v) in [("pit", d.pit_ns), ("rtc", d.rtc_ns), ("hpet", d.hpet_ns), ("lapic", d.lapic_ns), ("external", d.external_ns)] {
			if let Some(v) = v {
				if v.is_finite() && v >= 0.0 && v < best {
					best = v;
					source = name;
				}
			}
		}
		let since = now_ns - self.last_input_ns;
		let in_input = now_ns.is_finite() && self.last_input_ns.is_finite() && since >= 0.0 && since <= self.input_cooldown_ns;
		let cap = if in_input { self.max_warp_ns.min(self.input_max_warp_ns) } else { self.max_warp_ns };
		let mut clamped = false;
		let mut warp = best;
		if !warp.is_finite() || warp > cap {
			warp = cap;
			clamped = true;
			if !best.is_finite() {
				source = "clamp";
			}
		}
		if warp < self.min_warp_ns {
			return none;
		}
		let cycles = ((warp * self.cpu_hz) / 1e9).floor();
		self.total_warps += 1;
		self.total_warped_ns += warp;
		self.total_warped_cycles += cycles;
		if clamped {
			self.clamped_warps += 1;
		}
		HltWarpDecision { can_warp: true, warp_ns: warp, warp_cycles: cycles, source, clamped }
	}

	pub fn export(&self) -> Value {
		json!({
			"totalWarps": self.total_warps,
			"totalWarpedNs": self.total_warped_ns,
			"totalWarpedCycles": self.total_warped_cycles,
			"clampedWarps": self.clamped_warps,
		})
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn cpuid_advertises_frequency_regs_and_boot_enlightenments() {
		let hv = HyperV::new(Some(4.0), Some(4.0), true, 0.0);
		let feat = hv.cpuid(HV_CPUID_FEATURES).expect("features leaf");
		assert_ne!(feat[0] & HV_PRIV_ACCESS_FREQUENCY_REGS, 0, "EAX bit 11 AccessFrequencyRegs");
		assert_ne!(feat[3] & HV_MISC_FREQUENCY_REGS_AVAILABLE, 0, "EDX bit 8 FrequencyRegsAvailable");

		let rec = hv.cpuid(HV_CPUID_ENLIGHTMENT_INFO).expect("enlightenment info leaf");
		assert_ne!(rec[0] & HV_REC_APIC_ACCESS_MSRS, 0);
		assert_ne!(rec[0] & HV_REC_RELAXED_TIMING, 0);
		assert_ne!(rec[0] & HV_REC_EX_PROCESSOR_MASKS, 0);
		assert_ne!(rec[0] & HV_REC_NO_NONARCH_CORE_SHARING, 0);
		assert_eq!(rec[1], HV_REC_SPINLOCK_RETRIES);
	}

	#[test]
	fn frequency_msrs_return_configured_hz_and_ignore_writes() {
		let mut hv = HyperV::new(Some(4.0), Some(4.0), true, 0.0);
		let tsc = hv.read_msr(HV_X64_MSR_TSC_FREQUENCY, 0, 0, 0.0, None).unwrap();
		let apic = hv.read_msr(HV_X64_MSR_APIC_FREQUENCY, 0, 0, 0.0, None).unwrap();
		assert_eq!(((tsc.1 as u64) << 32) | tsc.0 as u64, DEFAULT_HV_TSC_FREQ_HZ);
		assert_eq!(((apic.1 as u64) << 32) | apic.0 as u64, DEFAULT_HV_APIC_FREQ_HZ);

		// Read-only synthetic MSRs absorb writes without changing reported frequencies.
		assert!(hv.write_msr(HV_X64_MSR_TSC_FREQUENCY, 0x1234, 0x5678));
		assert!(hv.write_msr(HV_X64_MSR_APIC_FREQUENCY, 0x9ABC, 0xDEF0));
		assert_eq!(hv.read_msr(HV_X64_MSR_TSC_FREQUENCY, 0, 0, 0.0, None), Some(tsc));
		assert_eq!(hv.read_msr(HV_X64_MSR_APIC_FREQUENCY, 0, 0, 0.0, None), Some(apic));

		// Verify 64-bit split for frequencies above 4 GHz.
		hv.tsc_freq_hz = 5_000_000_000;
		let hi_tsc = hv.read_msr(HV_X64_MSR_TSC_FREQUENCY, 0, 0, 0.0, None).unwrap();
		assert_eq!(((hi_tsc.1 as u64) << 32) | hi_tsc.0 as u64, 5_000_000_000);
	}

	#[test]
	fn eoi_tpr_icr_and_apic_assist_fast_paths() {
		let mut hv = HyperV::new(Some(2.0), Some(2.0), true, 0.0);
		assert!(hv.write_msr(HV_X64_MSR_EOI, 0, 0));
		assert!(hv.write_msr(HV_X64_MSR_TPR, 0x50, 0));
		assert!(hv.write_msr(HV_X64_MSR_ICR, 0x0000_4041, 0x0100_0000));
		assert_eq!(hv.eoi_count, 1);
		assert_eq!(hv.read_msr(HV_X64_MSR_TPR, 0, 0, 0.0, Some(0x50)), Some((0x50, 0)));
		assert_eq!(hv.read_msr(HV_X64_MSR_ICR, 0, 0, 0.0, None), Some((0x0000_4041, 0x0100_0000)));
		assert_eq!(hv.apic_ops, vec![HvApicOp::Eoi, HvApicOp::TprWrite(0x50), HvApicOp::IcrWrite(0x0000_4041, 0x0100_0000)]);

		let mut ram = vec![0u8; 0x4000];
		let mut assist = HvApicAssistPage::default();
		assist.write_msr(0x2001, 0, Some(&mut ram));
		assert!(assist.arm_no_eoi(&mut ram, None));
		assert_eq!(u32::from_le_bytes(ram[0x2000..0x2004].try_into().unwrap()) & 1, 1);
		// Guest clears NoEOIRequired bit instead of issuing an EOI trap.
		ram[0x2000..0x2004].copy_from_slice(&0u32.to_le_bytes());
		assert!(assist.consume_eoi_assist(&ram, None));
		assert_eq!(assist.fast_eoi_count, 1);
	}

	#[test]
	fn time_ref_count_ns_and_stimer_msrs() {
		let mut hv = HyperV::new(Some(2.0), Some(2.0), true, 0.0);
		let t0 = hv.read_time_ref_count_ns(50_000); // 500 ticks of 100ns
		let v0 = ((t0.1 as u64) << 32) | t0.0 as u64;
		assert_eq!(v0, 500);
		// Monotonic even when called at the same timestamp.
		let t1 = hv.read_time_ref_count_ns(50_000);
		let v1 = ((t1.1 as u64) << 32) | t1.0 as u64;
		assert_eq!(v1, 501);

		assert!(hv.write_msr(HV_X64_MSR_STIMER0_CONFIG, 0x0001_000B, 0x0000_0000));
		assert!(hv.write_msr(HV_X64_MSR_STIMER0_COUNT, 0x0000_2710, 0x0000_0000));
		assert_eq!(hv.read_msr(HV_X64_MSR_STIMER0_CONFIG, 0, 0, 0.0, None), Some((0x0001_000B, 0)));
		assert_eq!(hv.read_msr(HV_X64_MSR_STIMER0_COUNT, 0, 0, 0.0, None), Some((0x0000_2710, 0)));
	}

	#[test]
	fn hyperv_ref_tsc_and_apic_assist_roundtrip_export_import() {
		let mut hv = HyperV::new(Some(4.0), Some(4.0), true, 0.0);
		hv.tsc_freq_hz = 100_000_000;
		hv.write_msr(HV_X64_MSR_GUEST_OS_ID, 0x1122_3344, 0x5566_7788);
		hv.write_msr(HV_X64_MSR_STIMER0_CONFIG, 0x0001_000B, 0);
		hv.write_msr(HV_X64_MSR_STIMER0_COUNT, 0x0000_2710, 0);
		let _ = hv.read_time_ref_count_ns(50_000);
		let exported = hv.export();

		let mut hv2 = HyperV::new(Some(4.0), Some(4.0), true, 0.0);
		hv2.import_state(&exported);
		assert_eq!(hv2.guest_os_id_lo, 0x1122_3344);
		assert_eq!(hv2.guest_os_id_hi, 0x5566_7788);
		assert_eq!(hv2.tsc_freq_hz, 100_000_000);
		assert_eq!(hv2.last_time_ref_ticks, 500);
		assert_eq!(hv2.stimer_config[0], 0x0001_000B);
		assert_eq!(hv2.stimer_count[0], 0x0000_2710);

		let mut ram = vec![0u8; 0x4000];
		let mut rt = HvRefTscPage::new(100_000_000.0, -42);
		rt.write_msr(0x2001, 0, Some(&mut ram));
		let rt_json = rt.export();
		let mut rt2 = HvRefTscPage::new(DEFAULT_HV_TSC_FREQ_HZ as f64, 0);
		rt2.import_state(&rt_json);
		assert!(rt2.enabled);
		assert_eq!(rt2.gpa, 0x2000);
		assert_eq!(rt2.tsc_freq_hz, 100_000_000.0);
		assert_eq!(rt2.tsc_offset, -42);
		assert_eq!(rt2.read_msr(), (0x2001, 0));

		let mut assist = HvApicAssistPage::default();
		assist.write_msr(0x3001, 0, Some(&mut ram));
		assist.arm_no_eoi(&mut ram, None);
		let a_json = assist.export();
		let mut assist2 = HvApicAssistPage::default();
		assist2.import_state(&a_json);
		assert!(assist2.enabled);
		assert_eq!(assist2.gpa, 0x3000);
		assert!(assist2.armed);
		assert_eq!(assist2.armed_count, 1);
		assert_eq!(assist2.read_msr(), (0x3001, 0));
	}

	#[test]
	fn hyperv_and_ref_tsc_import_normalizes_float_and_mismatched_scale() {
		let mut hv = HyperV::new(Some(4.0), Some(4.0), true, 0.0);
		hv.import_state(&json!({ "tscFreqHz": 3_459_000_000.0 }));
		assert_eq!(hv.tsc_freq_hz, 3_459_000_000);
		hv.import_state(&json!({ "tscFreqHz": "100000000" }));
		assert_eq!(hv.tsc_freq_hz, 100_000_000);
		hv.import_state(&json!({ "tscFreqHz": 0 }));
		assert_eq!(hv.tsc_freq_hz, 100_000_000);
		hv.import_state(&json!({ "tscFreqHz": -50.0 }));
		assert_eq!(hv.tsc_freq_hz, 100_000_000);

		let stale_3g_scale = HvRefTscPage::compute_tsc_scale(DEFAULT_HV_TSC_FREQ_HZ as f64);
		for hz in [100_000_000u64, 3_459_000_000u64] {
			let mut rt = HvRefTscPage::new(DEFAULT_HV_TSC_FREQ_HZ as f64, 0);
			rt.import_state(&json!({
				"tscFreqHz": hz as f64,
				"tscScale": stale_3g_scale.to_string(),
				"tscSequence": 3,
				"tscOffset": 0,
			}));
			assert_eq!(rt.tsc_freq_hz, hz as f64);
			assert_eq!(rt.tsc_scale, HvRefTscPage::compute_tsc_scale(hz as f64));
		}
	}

	#[test]
	fn recalibrate_preserving_time_keeps_reference_continuous_on_freq_increase() {
		let mut rt = HvRefTscPage::new(DEFAULT_HV_TSC_FREQ_HZ as f64, 123_456);
		rt.enabled = true;
		rt.gpa = 0x1000;
		let mut ram = vec![0u8; 0x4000];
		let current_tsc = 8_589_000_000_000u64;
		let before = rt.reference_time_100ns(current_tsc);

		rt.recalibrate_preserving_time(3_459_000_000.0, current_tsc, Some(&mut ram));
		let after = rt.reference_time_100ns(current_tsc);
		assert_eq!(after, before);
		assert_eq!(rt.tsc_freq_hz, 3_459_000_000.0);
		assert_eq!(rt.tsc_scale, HvRefTscPage::compute_tsc_scale(3_459_000_000.0));
		assert!(rt.reference_time_100ns(current_tsc + 10_000) >= before);
	}
}
