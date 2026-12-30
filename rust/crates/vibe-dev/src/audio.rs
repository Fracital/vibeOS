//! PC audio and peripheral hardware of src/dos/audioHardware.ts: the Sound Blaster 16
//! (CT1745 mixer, DSP 4.05) at 0x220, the AdLib/OPL2/OPL3 FM synth at 0x388, the PC speaker,
//! the MPU-401 at 0x330, the gameport at 0x201 and the file's own MC146818 RTC model (which
//! AudioHardware resets but never attaches; the live RTC is in memory.rs).
//!
//! Sample generation runs in f64 and lands in an f32 buffer with one rounding per `+=`,
//! exactly as the TS writes into a Float32Array, so mixed output hashes the same.
//!
//! audioHardware.ts has no exportState; `export_state` here and tests/ts/adapters/audio.mjs
//! define the same shape over the TS fields so the two compare field by field.

use std::collections::VecDeque;
use std::f64::consts::PI;

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, PhysMem};
use crate::dma::DualDma;
use crate::snapshot::{flag, num};

const TWO_PI: f64 = PI * 2.0;
const PIT_CLOCK_HZ: f64 = 1_193_182.0;
const OPL_SAMPLE_CLOCK_HZ: f64 = 49715.909;

const OPL_MULT_TABLE: [f64; 16] = [0.5, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 10.0, 12.0, 12.0, 15.0, 15.0];
const OPL_MOD_OFFSETS: [u8; 9] = [0x00, 0x01, 0x02, 0x08, 0x09, 0x0A, 0x10, 0x11, 0x12];
const OPL_CAR_OFFSETS: [u8; 9] = [0x03, 0x04, 0x05, 0x0B, 0x0C, 0x0D, 0x13, 0x14, 0x15];

const ENV_OFF: u8 = 0;
const ENV_ATTACK: u8 = 1;
const ENV_DECAY: u8 = 2;
const ENV_SUSTAIN: u8 = 3;
const ENV_RELEASE: u8 = 4;

fn f64_of(v: &Value, k: &str, d: f64) -> f64 {
	v[k].as_f64().unwrap_or(d)
}

fn u8_list(v: &Value) -> Vec<u8> {
	v.as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default()
}

/// `out[i] += x` on a Float32Array: f32 read, f64 add, one rounding to f32.
#[inline]
fn add_f32(out: &mut [f32], i: usize, x: f64) {
	out[i] = (out[i] as f64 + x) as f32;
}

#[derive(Clone, Debug)]
pub struct OplOperator {
	pub phase: f64,
	pub env_state: u8,
	pub env_level: f64,
	pub prev_out1: f64,
	pub prev_out2: f64,
	pub mult: f64,
	pub tl_gain: f64,
	pub ar: u8,
	pub dr: u8,
	pub sl_level: f64,
	pub rr: u8,
	pub egt: bool,
	pub waveform: u8,
}

impl Default for OplOperator {
	fn default() -> Self {
		OplOperator { phase: 0.0, env_state: ENV_OFF, env_level: 0.0, prev_out1: 0.0, prev_out2: 0.0, mult: 1.0, tl_gain: 1.0, ar: 0, dr: 0, sl_level: 1.0, rr: 0, egt: false, waveform: 0 }
	}
}

impl OplOperator {
	fn export(&self) -> Value {
		json!({
			"phase": self.phase,
			"envState": self.env_state,
			"envLevel": self.env_level,
			"prevOut1": self.prev_out1,
			"prevOut2": self.prev_out2,
			"mult": self.mult,
			"tlGain": self.tl_gain,
			"ar": self.ar,
			"dr": self.dr,
			"slLevel": self.sl_level,
			"rr": self.rr,
			"egt": self.egt,
			"waveform": self.waveform,
		})
	}

	fn import(&mut self, v: &Value) {
		self.phase = f64_of(v, "phase", 0.0);
		self.env_state = num(v, "envState") as u8;
		self.env_level = f64_of(v, "envLevel", 0.0);
		self.prev_out1 = f64_of(v, "prevOut1", 0.0);
		self.prev_out2 = f64_of(v, "prevOut2", 0.0);
		self.mult = f64_of(v, "mult", 1.0);
		self.tl_gain = f64_of(v, "tlGain", 1.0);
		self.ar = num(v, "ar") as u8;
		self.dr = num(v, "dr") as u8;
		self.sl_level = f64_of(v, "slLevel", 1.0);
		self.rr = num(v, "rr") as u8;
		self.egt = flag(v, "egt");
		self.waveform = num(v, "waveform") as u8;
	}

	fn key_on(&mut self) {
		self.phase = 0.0;
		self.prev_out1 = 0.0;
		self.prev_out2 = 0.0;
		if self.ar >= 15 {
			self.env_level = 1.0;
			self.env_state = ENV_DECAY;
		} else if self.ar > 0 {
			self.env_state = ENV_ATTACK;
		} else {
			self.env_state = ENV_OFF;
		}
	}

	fn key_off(&mut self) {
		if self.env_state != ENV_OFF {
			self.env_state = ENV_RELEASE;
		}
	}

	fn step_envelope(&mut self, sample_rate: f64) -> f64 {
		match self.env_state {
			ENV_ATTACK => {
				self.env_level += opl_rate_step(self.ar, sample_rate, true);
				if self.env_level >= 1.0 {
					self.env_level = 1.0;
					self.env_state = ENV_DECAY;
				}
				self.env_level
			}
			ENV_DECAY => {
				self.env_level -= opl_rate_step(self.dr, sample_rate, false);
				if self.env_level <= self.sl_level {
					self.env_level = self.sl_level;
					self.env_state = if self.egt { ENV_SUSTAIN } else { ENV_RELEASE };
				}
				self.env_level
			}
			ENV_SUSTAIN => self.env_level,
			ENV_RELEASE => {
				self.env_level -= opl_rate_step(self.rr, sample_rate, false);
				if self.env_level <= 0.0001 {
					self.env_level = 0.0;
					self.env_state = ENV_OFF;
				}
				self.env_level
			}
			_ => 0.0,
		}
	}

	fn apply_reg(&mut self, base: u8, v: u8) {
		match base {
			0x20 => {
				self.egt = v & 0x20 != 0;
				self.mult = OPL_MULT_TABLE[(v & 0x0F) as usize];
			}
			0x40 => {
				let tl = (v & 0x3F) as f64;
				self.tl_gain = 10f64.powf((-tl * 0.75) / 20.0);
			}
			0x60 => {
				self.ar = (v >> 4) & 0x0F;
				self.dr = v & 0x0F;
			}
			0x80 => {
				let sl = (v >> 4) & 0x0F;
				self.sl_level = if sl == 15 { 0.0 } else { 10f64.powf((-(sl as f64) * 3.0) / 20.0) };
				self.rr = v & 0x0F;
			}
			0xE0 => self.waveform = v & 7,
			_ => {}
		}
	}
}

#[derive(Clone, Debug)]
pub struct OplChannel {
	pub op_mod: OplOperator,
	pub op_car: OplOperator,
	pub fnum: u16,
	pub block: u8,
	pub key_on: bool,
	pub feedback: u8,
	pub additive: bool,
	pub pan_left: bool,
	pub pan_right: bool,
}

impl Default for OplChannel {
	fn default() -> Self {
		OplChannel { op_mod: OplOperator::default(), op_car: OplOperator::default(), fnum: 0, block: 0, key_on: false, feedback: 0, additive: false, pan_left: true, pan_right: true }
	}
}

impl OplChannel {
	fn export(&self) -> Value {
		json!({
			"mod": self.op_mod.export(),
			"car": self.op_car.export(),
			"fnum": self.fnum,
			"block": self.block,
			"keyOn": self.key_on,
			"feedback": self.feedback,
			"additive": self.additive,
			"panLeft": self.pan_left,
			"panRight": self.pan_right,
		})
	}

	fn import(&mut self, v: &Value) {
		self.op_mod.import(&v["mod"]);
		self.op_car.import(&v["car"]);
		self.fnum = num(v, "fnum") as u16;
		self.block = num(v, "block") as u8;
		self.key_on = flag(v, "keyOn");
		self.feedback = num(v, "feedback") as u8;
		self.additive = flag(v, "additive");
		self.pan_left = v["panLeft"].as_bool().unwrap_or(true);
		self.pan_right = v["panRight"].as_bool().unwrap_or(true);
	}
}

/// Math.sin as V8 computes it (the fdlibm algorithm). The host libm differs in the last bit
/// for about 3% of inputs, and OPL feedback carries that bit into later samples, which
/// breaks bit-exact parity of FM output with the TS synth.
fn js_sin(x: f64) -> f64 {
	let ix = fdlibm::hi(x) & 0x7fff_ffff;
	if ix <= 0x3fe9_21fb {
		return fdlibm::k_sin(x, 0.0, false);
	}
	if ix >= 0x7ff0_0000 || ix > 0x4139_21fb {
		// NaN, infinity, or past the medium reduction range: never an OPL phase
		return x.sin();
	}
	let (n, y0, y1) = fdlibm::rem_pio2(x);
	match n & 3 {
		0 => fdlibm::k_sin(y0, y1, true),
		1 => fdlibm::k_cos(y0, y1),
		2 => -fdlibm::k_sin(y0, y1, true),
		_ => -fdlibm::k_cos(y0, y1),
	}
}

mod fdlibm {
	pub fn hi(x: f64) -> i32 {
		(x.to_bits() >> 32) as i32
	}

	fn with_hi(h: u32) -> f64 {
		f64::from_bits((h as u64) << 32)
	}

	const NPIO2_HW: [i32; 32] = [
		0x3FF921FB, 0x400921FB, 0x4012D97C, 0x401921FB, 0x401F6A7A, 0x4022D97C, 0x4025FDBB, 0x402921FB, 0x402C463A, 0x402F6A7A, 0x4031475C, 0x4032D97C, 0x40346B9C, 0x4035FDBB, 0x40378FDB, 0x403921FB, 0x403AB41B, 0x403C463A, 0x403DD85A, 0x403F6A7A, 0x40407E4C, 0x4041475C, 0x4042106C, 0x4042D97C, 0x4043A28C, 0x40446B9C, 0x404534AC, 0x4045FDBB, 0x4046C6CB, 0x40478FDB, 0x404858EB, 0x404921FB,
	];

	pub fn k_sin(x: f64, y: f64, has_tail: bool) -> f64 {
		const S1: f64 = -1.666_666_666_666_663_243_48e-01;
		const S2: f64 = 8.333_333_333_322_489_461_24e-03;
		const S3: f64 = -1.984_126_982_985_794_931_34e-04;
		const S4: f64 = 2.755_731_370_707_006_767_89e-06;
		const S5: f64 = -2.505_076_025_340_686_341_95e-08;
		const S6: f64 = 1.589_690_995_211_550_102_21e-10;
		let ix = hi(x) & 0x7fff_ffff;
		if ix < 0x3e40_0000 && (x as i32) == 0 {
			return x;
		}
		let z = x * x;
		let v = z * x;
		let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
		if !has_tail { x + v * (S1 + z * r) } else { x - ((z * (0.5 * y - v * r) - y) - v * S1) }
	}

	pub fn k_cos(x: f64, y: f64) -> f64 {
		const C1: f64 = 4.166_666_666_666_660_190_37e-02;
		const C2: f64 = -1.388_888_888_887_410_957_49e-03;
		const C3: f64 = 2.480_158_728_947_672_941_78e-05;
		const C4: f64 = -2.755_731_435_139_066_330_35e-07;
		const C5: f64 = 2.087_572_321_298_174_827_90e-09;
		const C6: f64 = -1.135_964_755_778_819_482_65e-11;
		let ix = hi(x) & 0x7fff_ffff;
		if ix < 0x3e40_0000 && (x as i32) == 0 {
			return 1.0;
		}
		let z = x * x;
		let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
		if ix < 0x3FD3_3333 {
			return 1.0 - (0.5 * z - (z * r - x * y));
		}
		let qx = if ix > 0x3fe9_0000 { 0.28125 } else { with_hi((ix - 0x0020_0000) as u32) };
		let hz = 0.5 * z - qx;
		let a = 1.0 - qx;
		a - (hz - (z * r - x * y))
	}

	/// Argument reduction by pi/2 for |x| up to 2^19 * pi/2: (quadrant, head, tail).
	pub fn rem_pio2(x: f64) -> (i32, f64, f64) {
		const INVPIO2: f64 = 6.366_197_723_675_813_824_33e-01;
		const PIO2_1: f64 = 1.570_796_326_734_125_614_17e+00;
		const PIO2_1T: f64 = 6.077_100_506_506_192_249_32e-11;
		const PIO2_2: f64 = 6.077_100_506_303_965_976_60e-11;
		const PIO2_2T: f64 = 2.022_266_248_795_950_631_54e-21;
		const PIO2_3: f64 = 2.022_266_248_711_166_455_80e-21;
		const PIO2_3T: f64 = 8.478_427_660_368_899_569_97e-32;
		let hx = hi(x);
		let ix = hx & 0x7fff_ffff;
		if ix <= 0x3fe9_21fb {
			return (0, x, 0.0);
		}
		if ix < 0x4002_d97c {
			let near = ix == 0x3ff9_21fb;
			if hx > 0 {
				let mut z = x - PIO2_1;
				if !near {
					let y0 = z - PIO2_1T;
					return (1, y0, (z - y0) - PIO2_1T);
				}
				z -= PIO2_2;
				let y0 = z - PIO2_2T;
				return (1, y0, (z - y0) - PIO2_2T);
			}
			let mut z = x + PIO2_1;
			if !near {
				let y0 = z + PIO2_1T;
				return (-1, y0, (z - y0) + PIO2_1T);
			}
			z += PIO2_2;
			let y0 = z + PIO2_2T;
			return (-1, y0, (z - y0) + PIO2_2T);
		}
		let t = x.abs();
		let n = (t * INVPIO2 + 0.5) as i32;
		let fnn = n as f64;
		let mut r = t - fnn * PIO2_1;
		let mut w = fnn * PIO2_1T;
		let mut y0;
		if n < 32 && ix != NPIO2_HW[(n - 1) as usize] {
			y0 = r - w;
		} else {
			let j = ix >> 20;
			y0 = r - w;
			let mut i = j - ((hi(y0) >> 20) & 0x7ff);
			if i > 16 {
				let t = r;
				w = fnn * PIO2_2;
				r = t - w;
				w = fnn * PIO2_2T - ((t - r) - w);
				y0 = r - w;
				i = j - ((hi(y0) >> 20) & 0x7ff);
				if i > 49 {
					let t = r;
					w = fnn * PIO2_3;
					r = t - w;
					w = fnn * PIO2_3T - ((t - r) - w);
					y0 = r - w;
				}
			}
		}
		let y1 = (r - y0) - w;
		if hx < 0 { (-n, -y0, -y1) } else { (n, y0, y1) }
	}
}

fn eval_waveform(phase: f64, ws: u8, opl3: bool) -> f64 {
	let p = phase - phase.floor();
	let w = if opl3 { ws & 7 } else { ws & 3 };
	match w {
		0 => js_sin(p * TWO_PI),
		1 => {
			if p < 0.5 {
				js_sin(p * TWO_PI)
			} else {
				0.0
			}
		}
		2 => js_sin(p * TWO_PI).abs(),
		3 => {
			if p < 0.25 {
				js_sin(p * TWO_PI)
			} else if (0.5..0.75).contains(&p) {
				js_sin((p - 0.5) * TWO_PI)
			} else {
				0.0
			}
		}
		4 => {
			if p < 0.5 {
				js_sin(p * TWO_PI * 2.0)
			} else {
				0.0
			}
		}
		5 => {
			if p < 0.5 {
				js_sin(p * TWO_PI * 2.0).abs()
			} else {
				0.0
			}
		}
		6 => {
			if p < 0.5 {
				1.0
			} else {
				-1.0
			}
		}
		_ => {
			if p < 0.5 {
				1.0 - p * 2.0
			} else {
				-(p - 0.5) * 2.0
			}
		}
	}
}

/// 4-bit envelope rate to a per-sample step: rate 15 is instant, rate 1 takes seconds,
/// approximating YM3812/YMF262 envelope times.
fn opl_rate_step(rate: u8, sample_rate: f64, attack: bool) -> f64 {
	if rate == 0 {
		return 0.0;
	}
	if rate >= 15 {
		return 1.0;
	}
	let base = if attack { 2.8 } else { 6.0 };
	let dur = base / 2f64.powi(rate as i32 - 1);
	(1.0 / (dur * sample_rate).max(1.0)).min(1.0)
}

#[derive(Clone, Debug)]
pub struct Opl3 {
	pub regs: [[u8; 256]; 2],
	pub channels: Vec<OplChannel>,
	index_bank0: u8,
	index_bank1: u8,
	pub opl3_mode: bool,
	timer1_preset: u8,
	timer2_preset: u8,
	timer1_running: bool,
	timer2_running: bool,
	timer1_masked: bool,
	timer2_masked: bool,
	timer1_accum_us: f64,
	timer2_accum_us: f64,
	status: u8,
	last_clock_us: f64,
}

impl Opl3 {
	/// `now_us` is the TS nowMicros() at construction.
	pub fn new(now_us: f64) -> Opl3 {
		Opl3 {
			regs: [[0; 256]; 2],
			channels: vec![OplChannel::default(); 18],
			index_bank0: 0,
			index_bank1: 0,
			opl3_mode: false,
			timer1_preset: 0,
			timer2_preset: 0,
			timer1_running: false,
			timer2_running: false,
			timer1_masked: false,
			timer2_masked: false,
			timer1_accum_us: 0.0,
			timer2_accum_us: 0.0,
			status: 0,
			last_clock_us: now_us,
		}
	}

	pub fn reset(&mut self, now_us: f64) {
		*self = Opl3::new(now_us);
	}

	pub fn advance_timers(&mut self, delta_us: f64) {
		if delta_us <= 0.0 {
			return;
		}
		if self.timer1_running {
			let period = (256.0 - self.timer1_preset as f64) * 80.0;
			self.timer1_accum_us += delta_us;
			if self.timer1_accum_us >= period {
				self.timer1_accum_us %= period;
				if !self.timer1_masked {
					self.status |= 0xC0;
				}
			}
		}
		if self.timer2_running {
			let period = (256.0 - self.timer2_preset as f64) * 320.0;
			self.timer2_accum_us += delta_us;
			if self.timer2_accum_us >= period {
				self.timer2_accum_us %= period;
				if !self.timer2_masked {
					self.status |= 0xA0;
				}
			}
		}
	}

	fn sync_clock(&mut self, now_us: f64, bonus: f64) {
		let delta = (now_us - self.last_clock_us).max(0.0);
		self.last_clock_us = now_us;
		self.advance_timers(delta + bonus);
	}

	/// AdLib detection polls status about 35 times as an 80 us delay; 10 us per poll while
	/// a timer runs satisfies tight loops and still reads pre-overflow right after start.
	pub fn read_status(&mut self, now_us: f64) -> u8 {
		let bonus = if self.timer1_running || self.timer2_running { 10.0 } else { 0.0 };
		self.sync_clock(now_us, bonus);
		self.status & 0xE0
	}

	pub fn in8(&mut self, port: u16, now_us: f64) -> u8 {
		if port & 3 == 0 { self.read_status(now_us) } else { 0 }
	}

	pub fn out8(&mut self, port: u16, v: u8, now_us: f64) {
		match port & 3 {
			0 => self.index_bank0 = v,
			1 => self.write_register(0, self.index_bank0, v, now_us),
			2 => self.index_bank1 = v,
			_ => self.write_register(1, self.index_bank1, v, now_us),
		}
	}

	pub fn write_register(&mut self, bank: usize, r: u8, v: u8, now_us: f64) {
		let b = bank & 1;
		self.regs[b][r as usize] = v;
		if b == 0 {
			match r {
				0x02 => {
					self.timer1_preset = v;
					return;
				}
				0x03 => {
					self.timer2_preset = v;
					return;
				}
				0x04 => {
					self.sync_clock(now_us, 0.0);
					if v & 0x80 != 0 {
						self.status = 0;
						return;
					}
					self.timer1_masked = v & 0x40 != 0;
					self.timer2_masked = v & 0x20 != 0;
					let t1 = v & 1 != 0;
					let t2 = v & 2 != 0;
					if t1 && !self.timer1_running {
						self.timer1_accum_us = 0.0;
					}
					if t2 && !self.timer2_running {
						self.timer2_accum_us = 0.0;
					}
					self.timer1_running = t1;
					self.timer2_running = t2;
					return;
				}
				_ => {}
			}
		} else if r == 0x05 {
			self.opl3_mode = v & 1 != 0;
			return;
		}
		let base = r & 0xE0;
		let slot = r & 0x1F;
		if matches!(base, 0x20 | 0x40 | 0x60 | 0x80 | 0xE0) {
			if let Some(op) = self.find_operator(b, slot) {
				op.apply_reg(base, v);
			}
			return;
		}
		let local = (r & 0x0F) as usize;
		if local < 9 {
			let opl3 = self.opl3_mode;
			let ch = &mut self.channels[b * 9 + local];
			if (0xA0..=0xA8).contains(&r) {
				ch.fnum = (ch.fnum & 0x300) | v as u16;
			} else if (0xB0..=0xB8).contains(&r) {
				ch.fnum = (ch.fnum & 0x0FF) | (((v & 3) as u16) << 8);
				ch.block = (v >> 2) & 7;
				let next = v & 0x20 != 0;
				if next && !ch.key_on {
					ch.op_mod.key_on();
					ch.op_car.key_on();
				} else if !next && ch.key_on {
					ch.op_mod.key_off();
					ch.op_car.key_off();
				}
				ch.key_on = next;
			} else if (0xC0..=0xC8).contains(&r) {
				ch.additive = v & 1 != 0;
				ch.feedback = (v >> 1) & 7;
				if opl3 {
					ch.pan_left = v & 0x10 != 0;
					ch.pan_right = v & 0x20 != 0;
				} else {
					ch.pan_left = true;
					ch.pan_right = true;
				}
			}
		}
	}

	fn find_operator(&mut self, bank: usize, slot: u8) -> Option<&mut OplOperator> {
		for c in 0..9 {
			if OPL_MOD_OFFSETS[c] == slot {
				return Some(&mut self.channels[bank * 9 + c].op_mod);
			}
			if OPL_CAR_OFFSETS[c] == slot {
				return Some(&mut self.channels[bank * 9 + c].op_car);
			}
		}
		None
	}

	/// Mixes 2-operator FM output into interleaved stereo `out`.
	pub fn render_stereo(&mut self, out: &mut [f32], frames: usize, sample_rate: f64, gain_l: f64, gain_r: f64) {
		let active = if self.opl3_mode { 18 } else { 9 };
		let opl3 = self.opl3_mode;
		for f in 0..frames {
			let mut sum_l = 0.0f64;
			let mut sum_r = 0.0f64;
			for ch in self.channels.iter_mut().take(active) {
				let mod_env = ch.op_mod.step_envelope(sample_rate);
				let car_env = ch.op_car.step_envelope(sample_rate);
				if mod_env == 0.0 && car_env == 0.0 {
					continue;
				}
				let base_freq = (ch.fnum as f64 * OPL_SAMPLE_CLOCK_HZ) / (1u32 << (20 - ch.block)) as f64;
				let mod_inc = (base_freq * ch.op_mod.mult) / sample_rate;
				let car_inc = (base_freq * ch.op_car.mult) / sample_rate;
				let fb_scale = if ch.feedback > 0 { 2f64.powi(ch.feedback as i32 - 7) } else { 0.0 };
				let fb_mod = fb_scale * (ch.op_mod.prev_out1 + ch.op_mod.prev_out2) * 0.5;
				let mod_out = eval_waveform(ch.op_mod.phase + fb_mod, ch.op_mod.waveform, opl3) * mod_env * ch.op_mod.tl_gain;
				ch.op_mod.prev_out2 = ch.op_mod.prev_out1;
				ch.op_mod.prev_out1 = mod_out;
				ch.op_mod.phase = (ch.op_mod.phase + mod_inc) % 1.0;
				let sample = if ch.additive {
					let car_out = eval_waveform(ch.op_car.phase, ch.op_car.waveform, opl3) * car_env * ch.op_car.tl_gain;
					(mod_out + car_out) * 0.5
				} else {
					let pm = mod_out * 0.5;
					eval_waveform(ch.op_car.phase + pm, ch.op_car.waveform, opl3) * car_env * ch.op_car.tl_gain
				};
				ch.op_car.phase = (ch.op_car.phase + car_inc) % 1.0;
				let scaled = sample * 0.22;
				if !opl3 || ch.pan_left {
					sum_l += scaled;
				}
				if !opl3 || ch.pan_right {
					sum_r += scaled;
				}
			}
			add_f32(out, f * 2, sum_l * gain_l);
			add_f32(out, f * 2 + 1, sum_r * gain_r);
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"regs": [self.regs[0].to_vec(), self.regs[1].to_vec()],
			"channels": self.channels.iter().map(|c| c.export()).collect::<Vec<_>>(),
			"indexBank0": self.index_bank0,
			"indexBank1": self.index_bank1,
			"opl3Mode": self.opl3_mode,
			"timer1Preset": self.timer1_preset,
			"timer2Preset": self.timer2_preset,
			"timer1Running": self.timer1_running,
			"timer2Running": self.timer2_running,
			"timer1Masked": self.timer1_masked,
			"timer2Masked": self.timer2_masked,
			"timer1AccumUs": self.timer1_accum_us,
			"timer2AccumUs": self.timer2_accum_us,
			"statusReg": self.status,
			"lastClockUs": self.last_clock_us,
		})
	}

	pub fn import(&mut self, v: &Value) {
		for b in 0..2 {
			let r = u8_list(&v["regs"][b]);
			for (d, s) in self.regs[b].iter_mut().zip(r) {
				*d = s;
			}
		}
		if let Some(a) = v["channels"].as_array() {
			for (c, s) in self.channels.iter_mut().zip(a) {
				c.import(s);
			}
		}
		self.index_bank0 = num(v, "indexBank0") as u8;
		self.index_bank1 = num(v, "indexBank1") as u8;
		self.opl3_mode = flag(v, "opl3Mode");
		self.timer1_preset = num(v, "timer1Preset") as u8;
		self.timer2_preset = num(v, "timer2Preset") as u8;
		self.timer1_running = flag(v, "timer1Running");
		self.timer2_running = flag(v, "timer2Running");
		self.timer1_masked = flag(v, "timer1Masked");
		self.timer2_masked = flag(v, "timer2Masked");
		self.timer1_accum_us = f64_of(v, "timer1AccumUs", 0.0);
		self.timer2_accum_us = f64_of(v, "timer2AccumUs", 0.0);
		self.status = num(v, "statusReg") as u8;
		self.last_clock_us = f64_of(v, "lastClockUs", 0.0);
	}
}

const MIC_RING_CAP: usize = 65536;
const MIC_RING_MASK: usize = MIC_RING_CAP - 1;

#[derive(Clone, Debug)]
pub struct Sb16 {
	pub base_port: u16,
	pub irq: u8,
	pub dma8: u8,
	pub dma16: u8,
	mixer_addr: u8,
	pub mixer_regs: [u8; 256],
	irq_status: u8,
	reset_state: u8,
	read_queue: VecDeque<u8>,
	active_cmd: u8,
	expected_params: u8,
	param_buf: Vec<u8>,
	test_reg: u8,
	pub speaker_on: bool,
	pub sample_rate: f64,
	pub input_sample_rate: f64,
	pub dma_active: bool,
	pub dma16_active: bool,
	pub dma_auto_init: bool,
	pub dma_exit_auto_init: bool,
	pub dma_paused8: bool,
	pub dma_paused16: bool,
	pub dma_signed: bool,
	pub dma_stereo: bool,
	pub dma_block_size: i64,
	pub dma_remaining: i64,
	silence_remaining: i64,
	dma_sample_accum: f64,
	current_left: f64,
	current_right: f64,
	direct_dac_level: f64,
	prev_left: f64,
	prev_right: f64,
	out_left: f64,
	out_right: f64,
	gate: f64,
	streaming: bool,
	pub adc_active: bool,
	pub adc16_active: bool,
	pub adc_auto_init: bool,
	pub adc_exit_auto_init: bool,
	pub adc_signed: bool,
	pub adc_stereo: bool,
	pub adc_block_size: i64,
	pub adc_remaining: i64,
	adc_sample_accum: f64,
	mic_ring: Vec<i16>,
	mic_head: usize,
	mic_tail: usize,
	mic_count: usize,
	mic_frac: f64,
	mic_sample_rate: f64,
}

impl Default for Sb16 {
	fn default() -> Self {
		Self::new(0x220, 5, 1, 5)
	}
}

impl Sb16 {
	pub fn new(base_port: u16, irq: u8, dma8: u8, dma16: u8) -> Sb16 {
		let mut s = Sb16 {
			base_port,
			irq,
			dma8,
			dma16,
			mixer_addr: 0,
			mixer_regs: [0; 256],
			irq_status: 0,
			reset_state: 0,
			read_queue: VecDeque::new(),
			active_cmd: 0,
			expected_params: 0,
			param_buf: Vec::new(),
			test_reg: 0,
			speaker_on: false,
			sample_rate: 22050.0,
			input_sample_rate: 22050.0,
			dma_active: false,
			dma16_active: false,
			dma_auto_init: false,
			dma_exit_auto_init: false,
			dma_paused8: false,
			dma_paused16: false,
			dma_signed: false,
			dma_stereo: false,
			dma_block_size: 0x800,
			dma_remaining: 0,
			silence_remaining: 0,
			dma_sample_accum: 0.0,
			current_left: 0.0,
			current_right: 0.0,
			direct_dac_level: 0.0,
			prev_left: 0.0,
			prev_right: 0.0,
			out_left: 0.0,
			out_right: 0.0,
			gate: 0.0,
			streaming: false,
			adc_active: false,
			adc16_active: false,
			adc_auto_init: false,
			adc_exit_auto_init: false,
			adc_signed: false,
			adc_stereo: false,
			adc_block_size: 0x800,
			adc_remaining: 0,
			adc_sample_accum: 0.0,
			mic_ring: vec![0; MIC_RING_CAP],
			mic_head: 0,
			mic_tail: 0,
			mic_count: 0,
			mic_frac: 0.0,
			mic_sample_rate: 48000.0,
		};
		s.reset_mixer();
		s.reset_dsp();
		s
	}

	pub fn reset_mixer(&mut self) {
		self.mixer_regs = [0; 256];
		self.mixer_addr = 0;
		// SB Pro 4-bit volumes at 0xCC and SB16 5-bit volumes at 0xF8: full scale
		self.mixer_regs[0x04] = 0xCC;
		self.mixer_regs[0x0A] = 0x06; // SBPro Mic level
		self.mixer_regs[0x0C] = 0x00; // SBPro Input filter/source (Mic)
		self.mixer_regs[0x22] = 0xCC;
		self.mixer_regs[0x26] = 0xCC;
		for r in 0x30..=0x35 {
			self.mixer_regs[r] = 0xF8;
		}
		self.mixer_regs[0x3A] = 0xF8; // SB16 Mic volume
		self.mixer_regs[0x3D] = 0x01; // SB16 Input Switch L (Mic enabled)
		self.mixer_regs[0x3E] = 0x01; // SB16 Input Switch R (Mic enabled)
		self.mixer_regs[0x3F] = 0x00; // SB16 Input Gain L (1x)
		self.mixer_regs[0x40] = 0x00; // SB16 Input Gain R (1x)
		self.mixer_regs[0x43] = 0x01; // SB16 Mic AGC enabled
		self.sync_irq_dma_mixer_regs();
	}

	fn sync_irq_dma_mixer_regs(&mut self) {
		self.mixer_regs[0x80] = match self.irq {
			2 | 9 => 0x01,
			7 => 0x04,
			10 => 0x08,
			_ => 0x02,
		};
		let mut m = match self.dma8 {
			0 => 0x01,
			1 => 0x02,
			3 => 0x08,
			_ => 0,
		};
		m |= match self.dma16 {
			5 => 0x20,
			6 => 0x40,
			7 => 0x80,
			_ => 0,
		};
		self.mixer_regs[0x81] = m;
	}

	pub fn reset_dsp(&mut self) {
		self.read_queue.clear();
		self.active_cmd = 0;
		self.expected_params = 0;
		self.param_buf.clear();
		self.speaker_on = false;
		self.dma_active = false;
		self.dma16_active = false;
		self.dma_auto_init = false;
		self.dma_exit_auto_init = false;
		self.dma_paused8 = false;
		self.dma_paused16 = false;
		self.dma_signed = false;
		self.dma_stereo = false;
		self.dma_remaining = 0;
		self.silence_remaining = 0;
		self.dma_sample_accum = 0.0;
		self.current_left = 0.0;
		self.current_right = 0.0;
		self.direct_dac_level = 0.0;
		self.streaming = false;
		self.adc_active = false;
		self.adc16_active = false;
		self.adc_auto_init = false;
		self.adc_exit_auto_init = false;
		self.adc_signed = false;
		self.adc_stereo = false;
		self.adc_remaining = 0;
		self.adc_sample_accum = 0.0;
		self.irq_status = 0;
	}

	pub fn is_recording(&self) -> bool {
		if !self.adc_active {
			return false;
		}
		let paused = if self.adc16_active { self.dma_paused16 } else { self.dma_paused8 };
		!paused
	}

	pub fn push_mic_pcm(&mut self, samples: &[i16], sample_rate: u32) {
		if samples.is_empty() {
			return;
		}
		if sample_rate > 0 {
			self.mic_sample_rate = (sample_rate as f64).clamp(4000.0, 192000.0);
		}
		if self.mic_ring.len() != MIC_RING_CAP {
			self.mic_ring.resize(MIC_RING_CAP, 0);
		}
		for &s in samples {
			if self.mic_count >= MIC_RING_CAP {
				self.mic_head = (self.mic_head + 1) & MIC_RING_MASK;
				self.mic_count -= 1;
				self.mic_frac = 0.0;
			}
			self.mic_ring[self.mic_tail] = s;
			self.mic_tail = (self.mic_tail + 1) & MIC_RING_MASK;
			self.mic_count += 1;
		}
	}

	pub fn clear_mic_buffer(&mut self) {
		self.mic_head = 0;
		self.mic_tail = 0;
		self.mic_count = 0;
		self.mic_frac = 0.0;
	}

	pub fn mic_input_gain(&self) -> (f64, f64) {
		let mic_vol = ((self.mixer_regs[0x3A] >> 3) & 0x1F) as f64 / 31.0;
		let en_l = (self.mixer_regs[0x3D] & 0x01) != 0;
		let en_r = (self.mixer_regs[0x3E] & 0x01) != 0;
		let gain_l = if en_l { mic_vol * (1u32 << ((self.mixer_regs[0x3F] >> 6) & 0x03)) as f64 } else { 0.0 };
		let gain_r = if en_r { mic_vol * (1u32 << ((self.mixer_regs[0x40] >> 6) & 0x03)) as f64 } else { 0.0 };
		(gain_l, gain_r)
	}

	fn pull_resampled_mic_sample(&mut self) -> f64 {
		if self.mic_count == 0 {
			return 0.0;
		}
		let s0 = self.mic_ring[self.mic_head] as f64;
		let s1 = if self.mic_count > 1 { self.mic_ring[(self.mic_head + 1) & MIC_RING_MASK] as f64 } else { s0 };
		let sample = s0 + (s1 - s0) * self.mic_frac;
		let step_f = self.mic_sample_rate / self.input_sample_rate.max(1.0);
		self.mic_frac += step_f;
		let step = self.mic_frac.floor() as usize;
		self.mic_frac -= step as f64;
		if step >= self.mic_count {
			self.mic_head = self.mic_tail;
			self.mic_count = 0;
			self.mic_frac = 0.0;
		} else if step > 0 {
			self.mic_head = (self.mic_head + step) & MIC_RING_MASK;
			self.mic_count -= step;
		}
		sample
	}

	fn encode8(sample: f64, signed: bool) -> u8 {
		let clamped = sample.round().clamp(-32768.0, 32767.0) as i32;
		if signed {
			(clamped >> 8) as i8 as u8
		} else {
			((clamped >> 8) + 128).clamp(0, 255) as u8
		}
	}

	fn encode16(sample: f64, signed: bool) -> u16 {
		let clamped = sample.round().clamp(-32768.0, 32767.0) as i32;
		if signed {
			(clamped as i16) as u16
		} else {
			(clamped + 32768).clamp(0, 65535) as u16
		}
	}

	fn vol(&self, r: usize) -> f64 {
		((self.mixer_regs[r] >> 3) & 0x1F) as f64 / 31.0
	}

	pub fn master_volume(&self) -> (f64, f64) {
		(self.vol(0x30), self.vol(0x31))
	}

	pub fn voice_volume(&self) -> (f64, f64) {
		(self.vol(0x32), self.vol(0x33))
	}

	pub fn fm_volume(&self) -> (f64, f64) {
		(self.vol(0x34), self.vol(0x35))
	}

	pub fn irq_status(&self) -> u8 {
		self.irq_status
	}

	fn trigger_irq(&mut self, is16: bool, irq: &mut IrqSink) {
		self.irq_status |= if is16 { 2 } else { 1 };
		irq.raise(self.irq);
	}

	pub fn in8(&mut self, port: u16, opl: &mut Opl3, now_us: f64) -> u8 {
		let off = port.wrapping_sub(self.base_port) & 0x0F;
		match off {
			0..=3 => opl.in8(off, now_us),
			4 => self.mixer_addr,
			5 => self.read_mixer(self.mixer_addr),
			8 | 9 => opl.in8(off & 1, now_us),
			0x0A => self.read_queue.pop_front().unwrap_or(0xAA),
			0x0C => 0x7F,
			0x0E => {
				// read-buffer status, and the 8-bit IRQ acknowledge
				self.irq_status &= !1;
				if self.read_queue.is_empty() { 0x7F } else { 0xFF }
			}
			0x0F => {
				self.irq_status &= !2;
				0xFF
			}
			_ => 0xFF,
		}
	}

	pub fn out8(&mut self, port: u16, v: u8, opl: &mut Opl3, now_us: f64, irq: &mut IrqSink) {
		let off = port.wrapping_sub(self.base_port) & 0x0F;
		match off {
			0..=3 => opl.out8(off, v, now_us),
			4 => self.mixer_addr = v,
			5 => self.write_mixer(self.mixer_addr, v),
			6 => {
				if v & 1 != 0 {
					self.reset_state = 1;
				} else if self.reset_state == 1 {
					self.reset_state = 0;
					self.reset_dsp();
					self.read_queue.push_back(0xAA);
				}
			}
			8 | 9 => opl.out8(off & 1, v, now_us),
			0x0C => self.dsp_write(v, irq),
			_ => {}
		}
	}

	fn read_mixer(&self, r: u8) -> u8 {
		if r == 0x82 {
			return 0x20 | (self.irq_status & 7);
		}
		self.mixer_regs[r as usize]
	}

	fn write_mixer(&mut self, r: u8, v: u8) {
		if r == 0 {
			self.reset_mixer();
			return;
		}
		self.mixer_regs[r as usize] = v;
		// SB Pro 4-bit volume registers mirror into the SB16 5-bit pairs
		let mirror = |m: &mut [u8; 256], l: usize| {
			m[l] = (v & 0xF0) | ((v & 0x10) >> 1);
			m[l + 1] = ((v & 0x0F) << 4) | ((v & 0x01) << 3);
		};
		match r {
			0x04 => mirror(&mut self.mixer_regs, 0x32),
			0x0A => {
				let lvl = v & 0x07;
				self.mixer_regs[0x3A] = (lvl << 5) | if lvl != 0 { 0x18 } else { 0 };
			}
			0x0C => {
				let src = (v >> 1) & 0x03;
				match src {
					1 => {
						self.mixer_regs[0x3D] = 0x04;
						self.mixer_regs[0x3E] = 0x02;
					}
					3 => {
						self.mixer_regs[0x3D] = 0x10;
						self.mixer_regs[0x3E] = 0x08;
					}
					_ => {
						self.mixer_regs[0x3D] = 0x01;
						self.mixer_regs[0x3E] = 0x01;
					}
				}
			}
			0x22 => mirror(&mut self.mixer_regs, 0x30),
			0x26 => mirror(&mut self.mixer_regs, 0x34),
			0x3A => self.mixer_regs[0x0A] = (v >> 5) & 0x07,
			0x80 => {
				if v & 1 != 0 {
					self.irq = 2;
				} else if v & 2 != 0 {
					self.irq = 5;
				} else if v & 4 != 0 {
					self.irq = 7;
				} else if v & 8 != 0 {
					self.irq = 10;
				}
			}
			0x81 => {
				if v & 1 != 0 {
					self.dma8 = 0;
				} else if v & 2 != 0 {
					self.dma8 = 1;
				} else if v & 8 != 0 {
					self.dma8 = 3;
				}
				if v & 0x20 != 0 {
					self.dma16 = 5;
				} else if v & 0x40 != 0 {
					self.dma16 = 6;
				} else if v & 0x80 != 0 {
					self.dma16 = 7;
				}
			}
			_ => {}
		}
	}

	fn dsp_write(&mut self, v: u8, irq: &mut IrqSink) {
		if self.expected_params > 0 {
			self.param_buf.push(v);
			self.expected_params -= 1;
			if self.expected_params == 0 {
				let params = std::mem::take(&mut self.param_buf);
				self.execute(self.active_cmd, &params, irq);
				self.active_cmd = 0;
			}
			return;
		}
		let need = match v {
			0xB0..=0xCF => 3,
			0x10 | 0x40 | 0xE0 | 0xE4 => 1,
			0x14 | 0x24 | 0x41 | 0x42 | 0x48 | 0x80 => 2,
			_ => 0,
		};
		if need == 0 {
			self.execute(v, &[], irq);
			return;
		}
		self.active_cmd = v;
		self.expected_params = need;
		self.param_buf.clear();
	}

	fn execute(&mut self, cmd: u8, p: &[u8], irq: &mut IrqSink) {
		let p0 = *p.first().unwrap_or(&0) as i64;
		let p1 = *p.get(1).unwrap_or(&0) as i64;
		let p2 = *p.get(2).unwrap_or(&0) as i64;
		if (0xB0..=0xCF).contains(&cmd) {
			let is16 = cmd < 0xC0;
			let is_adc = cmd & 0x08 != 0;
			let len = ((p2 << 8) | p1) + 1;
			if is_adc {
				self.adc16_active = is16;
				self.adc_active = true;
				self.adc_auto_init = cmd & 4 != 0;
				self.adc_exit_auto_init = false;
				if is16 {
					self.dma_paused16 = false;
				} else {
					self.dma_paused8 = false;
				}
				self.adc_stereo = p0 & 0x20 != 0;
				self.adc_signed = p0 & 0x10 != 0;
				self.adc_block_size = len;
				self.adc_remaining = len;
				self.adc_sample_accum = 0.0;
			} else {
				self.dma16_active = is16;
				self.dma_active = true;
				self.dma_auto_init = cmd & 4 != 0;
				self.dma_exit_auto_init = false;
				if is16 {
					self.dma_paused16 = false;
				} else {
					self.dma_paused8 = false;
				}
				self.dma_stereo = p0 & 0x20 != 0;
				self.dma_signed = p0 & 0x10 != 0;
				self.dma_block_size = len;
				self.dma_remaining = len;
				self.speaker_on = true;
			}
			return;
		}
		match cmd {
			0x10 => self.direct_dac_level = (p0 - 128) as f64 / 128.0,
			0x14 => {
				let len = ((p1 << 8) | p0) + 1;
				self.start_8bit(false);
				self.dma_block_size = len;
				self.dma_remaining = len;
			}
			0x1C | 0x90 => {
				self.start_8bit(true);
				self.dma_remaining = self.dma_block_size;
			}
			0x91 => {
				self.start_8bit(false);
				self.dma_remaining = self.dma_block_size;
			}
			0x20 => {
				let raw = self.pull_resampled_mic_sample();
				let (gl, gr) = self.mic_input_gain();
				let g = gl.max(gr);
				self.read_queue.push_back(Self::encode8(raw * g, false));
			}
			0x24 => {
				let len = ((p1 << 8) | p0) + 1;
				self.start_8bit_adc(false);
				self.adc_block_size = len;
				self.adc_remaining = len;
			}
			0x2C | 0x98 => {
				self.start_8bit_adc(true);
				self.adc_block_size = self.dma_block_size;
				self.adc_remaining = self.dma_block_size;
			}
			0x99 => {
				self.start_8bit_adc(false);
				self.adc_block_size = self.dma_block_size;
				self.adc_remaining = self.dma_block_size;
			}
			0x40 => {
				let tc = p0 as f64;
				let rate = (1_000_000.0 / (256.0 - tc).max(1.0)).round().clamp(4000.0, 48000.0);
				self.sample_rate = rate;
				self.input_sample_rate = rate;
			}
			0x41 => self.sample_rate = (((p0 << 8) | p1) as f64).clamp(4000.0, 48000.0),
			0x42 => self.input_sample_rate = (((p0 << 8) | p1) as f64).clamp(4000.0, 48000.0),
			0x48 => self.dma_block_size = ((p1 << 8) | p0) + 1,
			0x80 => self.silence_remaining = ((p1 << 8) | p0) + 1,
			0xD0 => self.dma_paused8 = true,
			0xD1 => self.speaker_on = true,
			0xD3 => self.speaker_on = false,
			0xD4 => self.dma_paused8 = false,
			0xD5 => self.dma_paused16 = true,
			0xD6 => self.dma_paused16 = false,
			0xD8 => self.read_queue.push_back(if self.speaker_on { 0xFF } else { 0 }),
			0xD9 => {
				if self.dma16_active {
					self.dma_exit_auto_init = true;
				}
				if self.adc_active && self.adc16_active {
					self.adc_exit_auto_init = true;
				}
			}
			0xDA => {
				if !self.dma16_active {
					self.dma_exit_auto_init = true;
				}
				if self.adc_active && !self.adc16_active {
					self.adc_exit_auto_init = true;
				}
			}
			0xE0 => self.read_queue.push_back(!(p0 as u8)),
			0xE1 => {
				self.read_queue.push_back(0x04);
				self.read_queue.push_back(0x05);
			}
			0xE4 => self.test_reg = p0 as u8,
			0xE8 => self.read_queue.push_back(self.test_reg),
			0xF2 => self.trigger_irq(false, irq),
			0xF3 => self.trigger_irq(true, irq),
			_ => {}
		}
	}

	fn start_8bit(&mut self, auto_init: bool) {
		self.dma16_active = false;
		self.dma_active = true;
		self.dma_auto_init = auto_init;
		self.dma_exit_auto_init = false;
		self.dma_paused8 = false;
		self.dma_stereo = false;
		self.dma_signed = false;
	}

	fn start_8bit_adc(&mut self, auto_init: bool) {
		self.adc16_active = false;
		self.adc_active = true;
		self.adc_auto_init = auto_init;
		self.adc_exit_auto_init = false;
		self.dma_paused8 = false;
		self.adc_stereo = false;
		self.adc_signed = false;
		self.adc_sample_accum = 0.0;
	}

	fn decode8(&self, b: u8) -> f64 {
		if self.dma_signed { (b as i8) as f64 / 128.0 } else { (b as f64 - 128.0) / 128.0 }
	}

	fn decode16(&self, lo: u8, hi: u8) -> f64 {
		let u = lo as u16 | (hi as u16) << 8;
		if self.dma_signed { (u as i16) as f64 / 32768.0 } else { (u as f64 - 32768.0) / 32768.0 }
	}

	/// Advances SB16 ADC DMA recording by `elapsed_sec`, writing resampled PCM from the mic ring
	/// into guest RAM via ISA DMA and raising the SB16 IRQ at block completion.
	pub fn step_recording(&mut self, elapsed_sec: f64, mut dma: Option<&mut DualDma>, mem: &mut PhysMem, irq: &mut IrqSink) {
		if !self.adc_active || elapsed_sec <= 0.0 {
			return;
		}
		let paused = if self.adc16_active { self.dma_paused16 } else { self.dma_paused8 };
		if paused || dma.is_none() {
			return;
		}
		let rate = self.input_sample_rate.max(1.0);
		self.adc_sample_accum += rate * elapsed_sec;
		while self.adc_sample_accum >= 1.0 && self.adc_active {
			self.adc_sample_accum -= 1.0;
			self.push_adc_frame(dma.as_deref_mut().unwrap(), mem, irq);
		}
	}

	fn push_adc_frame(&mut self, dma: &mut DualDma, mem: &mut PhysMem, irq: &mut IrqSink) {
		let ch = if self.adc16_active { self.dma16 } else { self.dma8 } as usize;
		if dma.is_masked(ch) {
			return;
		}
		let samples = if self.adc_stereo { 2 } else { 1 };
		let raw = self.pull_resampled_mic_sample();
		let (gl, gr) = self.mic_input_gain();
		let mut buf = [0u8; 4];
		let len = if self.adc16_active {
			if self.adc_stereo {
				let l = Self::encode16(raw * gl, self.adc_signed);
				let r = Self::encode16(raw * gr, self.adc_signed);
				buf[0] = l as u8;
				buf[1] = (l >> 8) as u8;
				buf[2] = r as u8;
				buf[3] = (r >> 8) as u8;
				4
			} else {
				let m = Self::encode16(raw * gl.max(gr), self.adc_signed);
				buf[0] = m as u8;
				buf[1] = (m >> 8) as u8;
				2
			}
		} else if self.adc_stereo {
			buf[0] = Self::encode8(raw * gl, self.adc_signed);
			buf[1] = Self::encode8(raw * gr, self.adc_signed);
			2
		} else {
			buf[0] = Self::encode8(raw * gl.max(gr), self.adc_signed);
			1
		};

		if dma.write_channel_bytes(ch, &buf[..len], mem) == 0 {
			return;
		}
		self.adc_remaining -= samples as i64;
		if self.adc_remaining <= 0 {
			let is16 = self.adc16_active;
			self.trigger_irq(is16, irq);
			if self.adc_auto_init && !self.adc_exit_auto_init {
				self.adc_remaining = self.adc_block_size;
			} else {
				self.adc_active = false;
				self.adc_exit_auto_init = false;
				self.adc_remaining = 0;
			}
		}
	}

	/// True while SB16 DMA playback or silence timer is running and unpaused.
	pub fn is_dma_playback_active(&self) -> bool {
		if self.silence_remaining > 0 {
			return true;
		}
		let paused = if self.dma16_active { self.dma_paused16 } else { self.dma_paused8 };
		self.dma_active && !paused
	}

	/// Pulls DMA samples at the DSP rate and mixes them into `out`. `dma` None is the TS
	/// case of an AudioHardware attached without a DMA controller: no playback.
	pub fn render_stereo(&mut self, out: &mut [f32], frames: usize, out_rate: f64, mut dma: Option<&mut DualDma>, mem: &mut PhysMem, irq: &mut IrqSink) {
		if self.adc_active && frames > 0 {
			self.step_recording(frames as f64 / out_rate.max(1.0), dma.as_deref_mut(), mem, irq);
		}
		let (ml, mr) = self.master_volume();
		let (vl, vr) = self.voice_volume();
		let gain_l = ml * vl;
		let gain_r = mr * vr;
		let ratio = self.sample_rate.max(1.0) / out_rate.max(1.0);
		let rate = out_rate.max(1.0);
		let gate_step = 1.0 / (0.002 * rate);
		let hold_decay = (-1.0 / (0.005 * rate)).exp();
		for f in 0..frames {
			let mut have_source = false;
			let mut src_l = 0.0;
			let mut src_r = 0.0;
			if self.silence_remaining > 0 {
				self.dma_sample_accum += ratio;
				while self.dma_sample_accum >= 1.0 && self.silence_remaining > 0 {
					self.dma_sample_accum -= 1.0;
					self.silence_remaining -= 1;
					if self.silence_remaining == 0 {
						self.trigger_irq(false, irq);
					}
				}
				self.streaming = false;
			} else {
				let paused = if self.dma16_active { self.dma_paused16 } else { self.dma_paused8 };
				if self.dma_active && !paused && dma.is_some() {
					if !self.streaming {
						self.streaming = true;
						self.current_left = self.out_left;
						self.current_right = self.out_right;
						self.prev_left = self.out_left;
						self.prev_right = self.out_right;
					}
					self.dma_sample_accum += ratio;
					while self.dma_sample_accum >= 1.0 && self.dma_active {
						self.dma_sample_accum -= 1.0;
						self.prev_left = self.current_left;
						self.prev_right = self.current_right;
						self.pull_frame(dma.as_deref_mut().unwrap(), mem, irq);
					}
					let t = self.dma_sample_accum.min(1.0);
					src_l = self.prev_left + (self.current_left - self.prev_left) * t;
					src_r = self.prev_right + (self.current_right - self.prev_right) * t;
					have_source = true;
				} else {
					self.streaming = false;
					if self.direct_dac_level != 0.0 {
						src_l = self.direct_dac_level;
						src_r = self.direct_dac_level;
						have_source = true;
					}
				}
			}
			if have_source {
				self.out_left = src_l;
				self.out_right = src_r;
			} else {
				self.out_left *= hold_decay;
				self.out_right *= hold_decay;
			}
			if self.speaker_on {
				self.gate = (self.gate + gate_step).min(1.0);
			} else {
				self.gate = (self.gate - gate_step).max(0.0);
			}
			if self.gate > 0.0 {
				add_f32(out, f * 2, self.out_left * self.gate * gain_l);
				add_f32(out, f * 2 + 1, self.out_right * self.gate * gain_r);
			}
		}
	}

	fn pull_frame(&mut self, dma: &mut DualDma, mem: &PhysMem, irq: &mut IrqSink) {
		let ch = if self.dma16_active { self.dma16 } else { self.dma8 } as usize;
		let samples = if self.dma_stereo { 2 } else { 1 };
		let need = if self.dma16_active { samples * 2 } else { samples };
		let mut b = [0u8; 4];
		let len = dma.read_channel_into(ch, &mut b[..need], mem);
		if len == 0 {
			return;
		}
		if self.dma16_active {
			let left = if len >= 2 { self.decode16(b[0], b[1]) } else { 0.0 };
			let right = if self.dma_stereo && len >= 4 { self.decode16(b[2], b[3]) } else { left };
			self.current_left = left;
			self.current_right = right;
		} else {
			let left = self.decode8(b[0]);
			let right = if self.dma_stereo && len >= 2 { self.decode8(b[1]) } else { left };
			self.current_left = left;
			self.current_right = right;
		}
		self.dma_remaining -= samples as i64;
		if self.dma_remaining <= 0 {
			let is16 = self.dma16_active;
			self.trigger_irq(is16, irq);
			if self.dma_auto_init && !self.dma_exit_auto_init {
				self.dma_remaining = self.dma_block_size;
			} else {
				self.dma_active = false;
				self.dma_exit_auto_init = false;
				self.dma_remaining = 0;
			}
		}
	}

	pub fn export(&self) -> Value {
		let mut out = json!({
			"basePort": self.base_port,
			"irq": self.irq,
			"dma8": self.dma8,
			"dma16": self.dma16,
			"mixerAddr": self.mixer_addr,
			"mixerRegs": self.mixer_regs.to_vec(),
			"irqStatus": self.irq_status,
			"resetState": self.reset_state,
			"readQueue": self.read_queue.iter().copied().collect::<Vec<u8>>(),
			"activeCmd": self.active_cmd,
			"expectedParams": self.expected_params,
			"paramBuf": self.param_buf,
			"testReg": self.test_reg,
			"speakerOn": self.speaker_on,
			"sampleRate": self.sample_rate,
			"inputSampleRate": self.input_sample_rate,
			"dmaActive": self.dma_active,
			"dma16Active": self.dma16_active,
			"dmaAutoInit": self.dma_auto_init,
			"dmaExitAutoInit": self.dma_exit_auto_init,
			"dmaPaused8": self.dma_paused8,
			"dmaPaused16": self.dma_paused16,
			"dmaSigned": self.dma_signed,
			"dmaStereo": self.dma_stereo,
			"dmaBlockSize": self.dma_block_size,
			"dmaRemaining": self.dma_remaining,
			"silenceRemaining": self.silence_remaining,
			"dmaSampleAccum": self.dma_sample_accum,
			"currentLeft": self.current_left,
			"currentRight": self.current_right,
			"directDacLevel": self.direct_dac_level,
		});
		if let Some(m) = out.as_object_mut() {
			m.insert("prevLeft".into(), json!(self.prev_left));
			m.insert("prevRight".into(), json!(self.prev_right));
			m.insert("outLeft".into(), json!(self.out_left));
			m.insert("outRight".into(), json!(self.out_right));
			m.insert("gate".into(), json!(self.gate));
			m.insert("streaming".into(), json!(self.streaming));
			m.insert("adcActive".into(), json!(self.adc_active));
			m.insert("adc16Active".into(), json!(self.adc16_active));
			m.insert("adcAutoInit".into(), json!(self.adc_auto_init));
			m.insert("adcExitAutoInit".into(), json!(self.adc_exit_auto_init));
			m.insert("adcSigned".into(), json!(self.adc_signed));
			m.insert("adcStereo".into(), json!(self.adc_stereo));
			m.insert("adcBlockSize".into(), json!(self.adc_block_size));
			m.insert("adcRemaining".into(), json!(self.adc_remaining));
			m.insert("adcSampleAccum".into(), json!(self.adc_sample_accum));
		}
		out
	}

	pub fn import(&mut self, v: &Value) {
		self.irq = num(v, "irq") as u8;
		self.dma8 = num(v, "dma8") as u8;
		self.dma16 = num(v, "dma16") as u8;
		self.mixer_addr = num(v, "mixerAddr") as u8;
		for (d, s) in self.mixer_regs.iter_mut().zip(u8_list(&v["mixerRegs"])) {
			*d = s;
		}
		self.irq_status = num(v, "irqStatus") as u8;
		self.reset_state = num(v, "resetState") as u8;
		self.read_queue = u8_list(&v["readQueue"]).into();
		self.active_cmd = num(v, "activeCmd") as u8;
		self.expected_params = num(v, "expectedParams") as u8;
		self.param_buf = u8_list(&v["paramBuf"]);
		self.test_reg = num(v, "testReg") as u8;
		self.speaker_on = flag(v, "speakerOn");
		self.sample_rate = f64_of(v, "sampleRate", 22050.0);
		self.input_sample_rate = f64_of(v, "inputSampleRate", 22050.0);
		self.dma_active = flag(v, "dmaActive");
		self.dma16_active = flag(v, "dma16Active");
		self.dma_auto_init = flag(v, "dmaAutoInit");
		self.dma_exit_auto_init = flag(v, "dmaExitAutoInit");
		self.dma_paused8 = flag(v, "dmaPaused8");
		self.dma_paused16 = flag(v, "dmaPaused16");
		self.dma_signed = flag(v, "dmaSigned");
		self.dma_stereo = flag(v, "dmaStereo");
		self.dma_block_size = v["dmaBlockSize"].as_i64().unwrap_or(0x800);
		self.dma_remaining = v["dmaRemaining"].as_i64().unwrap_or(0);
		self.silence_remaining = v["silenceRemaining"].as_i64().unwrap_or(0);
		self.dma_sample_accum = f64_of(v, "dmaSampleAccum", 0.0);
		self.current_left = f64_of(v, "currentLeft", 0.0);
		self.current_right = f64_of(v, "currentRight", 0.0);
		self.direct_dac_level = f64_of(v, "directDacLevel", 0.0);
		self.prev_left = f64_of(v, "prevLeft", self.current_left);
		self.prev_right = f64_of(v, "prevRight", self.current_right);
		self.out_left = f64_of(v, "outLeft", self.current_left);
		self.out_right = f64_of(v, "outRight", self.current_right);
		let default_gate = if self.speaker_on && (self.dma_active || self.dma16_active) { 1.0 } else { 0.0 };
		self.gate = f64_of(v, "gate", default_gate);
		self.streaming = if v["streaming"].is_boolean() { flag(v, "streaming") } else { self.dma_active || self.dma16_active };
		self.adc_active = flag(v, "adcActive");
		self.adc16_active = flag(v, "adc16Active");
		self.adc_auto_init = flag(v, "adcAutoInit");
		self.adc_exit_auto_init = flag(v, "adcExitAutoInit");
		self.adc_signed = flag(v, "adcSigned");
		self.adc_stereo = flag(v, "adcStereo");
		self.adc_block_size = v["adcBlockSize"].as_i64().unwrap_or(0x800);
		self.adc_remaining = v["adcRemaining"].as_i64().unwrap_or(0);
		self.adc_sample_accum = f64_of(v, "adcSampleAccum", 0.0);
	}
}

#[derive(Clone, Debug)]
pub struct PcSpeaker {
	pub enabled: bool,
	pub frequency_hz: f64,
	pub gain: f64,
	phase: f64,
}

impl Default for PcSpeaker {
	fn default() -> Self {
		PcSpeaker { enabled: false, frequency_hz: 0.0, gain: 0.18, phase: 0.0 }
	}
}

impl PcSpeaker {
	pub fn reset(&mut self) {
		self.enabled = false;
		self.frequency_hz = 0.0;
		self.phase = 0.0;
	}

	pub fn set_frequency(&mut self, hz: f64) {
		self.frequency_hz = if hz.is_finite() && hz > 0.0 { hz } else { 0.0 };
	}

	pub fn set_enabled(&mut self, on: bool) {
		self.enabled = on;
	}

	/// syncFromMemory: `port61` is what memory.in8(0x61) returned (that read toggles the
	/// refresh bit, so the machine must make it through the chipset) and `ch2_reload` is
	/// memory.pit.channels[2].reload.
	pub fn sync(&mut self, port61: u8, ch2_reload: u32) {
		let on = port61 & 3 == 3;
		self.enabled = on;
		if !on {
			return;
		}
		let reload = if ch2_reload > 0 { ch2_reload } else { 0x10000 };
		self.frequency_hz = PIT_CLOCK_HZ / reload as f64;
	}

	pub fn render_stereo(&mut self, out: &mut [f32], frames: usize, sample_rate: f64) {
		if !self.enabled || self.frequency_hz < 20.0 || self.frequency_hz > 20000.0 {
			return;
		}
		let inc = self.frequency_hz / sample_rate.max(1.0);
		for f in 0..frames {
			let s = if self.phase < 0.5 { self.gain } else { -self.gain };
			add_f32(out, f * 2, s);
			add_f32(out, f * 2 + 1, s);
			self.phase = (self.phase + inc) % 1.0;
		}
	}

	pub fn export(&self) -> Value {
		json!({ "enabled": self.enabled, "frequencyHz": self.frequency_hz, "gain": self.gain, "phase": self.phase })
	}

	pub fn import(&mut self, v: &Value) {
		self.enabled = flag(v, "enabled");
		self.frequency_hz = f64_of(v, "frequencyHz", 0.0);
		self.gain = f64_of(v, "gain", 0.18);
		self.phase = f64_of(v, "phase", 0.0);
	}
}

#[derive(Clone, Debug)]
pub struct Mpu401 {
	pub base_port: u16,
	pub uart_mode: bool,
	/// Bytes the guest sent to the MIDI out port; the host drains them.
	pub tx_buffer: Vec<u8>,
	rx: VecDeque<u8>,
}

impl Default for Mpu401 {
	fn default() -> Self {
		Mpu401 { base_port: 0x330, uart_mode: false, tx_buffer: Vec::new(), rx: VecDeque::new() }
	}
}

impl Mpu401 {
	pub fn reset(&mut self) {
		self.uart_mode = false;
		self.rx.clear();
		self.tx_buffer.clear();
	}

	pub fn in8(&mut self, port: u16) -> u8 {
		if port.wrapping_sub(self.base_port) & 1 == 0 {
			return self.rx.pop_front().unwrap_or(0);
		}
		// status: bit 7 clear when data is waiting, bit 6 clear when ready for a command
		if self.rx.is_empty() { 0xBF } else { 0x3F }
	}

	pub fn out8(&mut self, port: u16, v: u8) {
		if port.wrapping_sub(self.base_port) & 1 == 0 {
			self.tx_buffer.push(v);
			return;
		}
		match v {
			0xFF => {
				self.uart_mode = false;
				self.rx.clear();
				self.rx.push_back(0xFE);
			}
			0x3F => {
				self.uart_mode = true;
				self.rx.push_back(0xFE);
			}
			_ => {
				if !self.uart_mode {
					self.rx.push_back(0xFE);
				}
			}
		}
	}

	pub fn export(&self) -> Value {
		json!({ "uartMode": self.uart_mode, "txBuffer": self.tx_buffer, "rxQueue": self.rx.iter().copied().collect::<Vec<u8>>() })
	}

	pub fn import(&mut self, v: &Value) {
		self.uart_mode = flag(v, "uartMode");
		self.tx_buffer = u8_list(&v["txBuffer"]);
		self.rx = u8_list(&v["rxQueue"]).into();
	}
}

#[derive(Clone, Debug)]
pub struct Gameport {
	pub port: u16,
	/// -1.0 to 1.0, stored as f32 like the TS Float32Array.
	axes: [f32; 4],
	buttons_mask: u8,
	trigger_us: f64,
	triggered: bool,
	synthetic_us: f64,
	use_synthetic: bool,
}

impl Default for Gameport {
	fn default() -> Self {
		Gameport { port: 0x201, axes: [0.0; 4], buttons_mask: 0, trigger_us: 0.0, triggered: false, synthetic_us: 0.0, use_synthetic: false }
	}
}

impl Gameport {
	/// axes: up to 4 values in [-1, 1]; buttons: 4-bit pressed mask.
	pub fn set_gamepad_state(&mut self, axes: &[f64], buttons: u8) {
		for i in 0..4 {
			let v = axes.get(i).copied().unwrap_or(0.0);
			let v = if v.is_finite() { v } else { 0.0 };
			self.axes[i] = v.clamp(-1.0, 1.0) as f32;
		}
		self.buttons_mask = buttons & 0x0F;
	}

	/// The RC discharge time of one axis: 24.2 us centered left to about 1124 us.
	pub fn axis_discharge_us(&self, i: usize) -> f64 {
		let norm = (self.axes[i & 3] as f64 + 1.0) * 0.5;
		24.2 + norm * 1100.0
	}

	/// Switches to a deterministic clock (tests, cycle-counted stepping).
	pub fn advance_time_us(&mut self, delta: f64) {
		if !self.use_synthetic {
			self.use_synthetic = true;
			self.synthetic_us = if self.triggered { self.trigger_us } else { 0.0 };
		}
		self.synthetic_us += delta.max(0.0);
	}

	fn time(&self, now_us: f64) -> f64 {
		if self.use_synthetic { self.synthetic_us } else { now_us }
	}

	pub fn trigger(&mut self, now_us: f64) {
		self.triggered = true;
		self.trigger_us = self.time(now_us);
	}

	pub fn read_status(&mut self, now_us: f64) -> u8 {
		// buttons are active low in bits 4-7
		let mut v = (!self.buttons_mask & 0x0F) << 4;
		if self.triggered {
			let elapsed = (self.time(now_us) - self.trigger_us).max(0.0);
			let mut any = false;
			for i in 0..4 {
				if elapsed < self.axis_discharge_us(i) {
					v |= 1 << i;
					any = true;
				}
			}
			if !any {
				self.triggered = false;
			}
		}
		v
	}

	pub fn export(&self) -> Value {
		json!({
			"axes": self.axes.iter().map(|a| *a as f64).collect::<Vec<f64>>(),
			"buttonsMask": self.buttons_mask,
			"triggerUs": self.trigger_us,
			"triggered": self.triggered,
			"syntheticUs": self.synthetic_us,
			"useSyntheticClock": self.use_synthetic,
		})
	}

	pub fn import(&mut self, v: &Value) {
		if let Some(a) = v["axes"].as_array() {
			for (d, s) in self.axes.iter_mut().zip(a) {
				*d = s.as_f64().unwrap_or(0.0) as f32;
			}
		}
		self.buttons_mask = num(v, "buttonsMask") as u8;
		self.trigger_us = f64_of(v, "triggerUs", 0.0);
		self.triggered = flag(v, "triggered");
		self.synthetic_us = f64_of(v, "syntheticUs", 0.0);
		self.use_synthetic = flag(v, "useSyntheticClock");
	}
}

fn to_bcd(n: u32) -> u8 {
	let v = n % 100;
	(((v / 10) << 4) | (v % 10)) as u8
}

/// Wall clock fields for the RTC: seconds, minutes, hours, weekday (0 Sunday), day of month,
/// month (1-12), full year.
#[derive(Clone, Copy, Debug)]
pub struct RtcTime {
	pub sec: u32,
	pub min: u32,
	pub hour: u32,
	pub wday: u32,
	pub day: u32,
	pub month: u32,
	pub year: u32,
}

impl RtcTime {
	pub fn now() -> RtcTime {
		let (sec, min, hour, wday, day, month, year) = crate::memory::local_time_pub();
		RtcTime { sec, min, hour, wday, day, month, year }
	}
}

#[derive(Clone, Debug)]
pub struct Mc146818Rtc {
	pub cmos: [u8; 128],
	index: u8,
	periodic_accum_ms: f64,
	update_accum_ms: f64,
}

impl Default for Mc146818Rtc {
	fn default() -> Self {
		let mut r = Mc146818Rtc { cmos: [0; 128], index: 0, periodic_accum_ms: 0.0, update_accum_ms: 0.0 };
		r.reset();
		r
	}
}

impl Mc146818Rtc {
	pub fn reset(&mut self) {
		self.cmos = [0; 128];
		self.index = 0;
		self.periodic_accum_ms = 0.0;
		self.update_accum_ms = 0.0;
		self.cmos[0x0A] = 0x26;
		self.cmos[0x0B] = 0x02;
		self.cmos[0x0C] = 0x00;
		self.cmos[0x0D] = 0x80;
	}

	pub fn in8(&mut self, port: u16, t: RtcTime) -> u8 {
		if port & 0xFF == 0x71 { self.read_register(self.index, t) } else { 0xFF }
	}

	pub fn out8(&mut self, port: u16, v: u8) {
		match port & 0xFF {
			0x70 => self.index = v & 0x7F,
			0x71 => self.write_register(self.index, v),
			_ => {}
		}
	}

	pub fn read_register(&mut self, reg: u8, t: RtcTime) -> u8 {
		let r = reg & 0x7F;
		let sb = self.cmos[0x0B];
		let binary = sb & 4 != 0;
		let h24 = sb & 2 != 0;
		let enc = |n: u32| if binary { n as u8 } else { to_bcd(n) };
		if r <= 9 || r == 0x32 {
			return match r {
				0x00 => enc(t.sec),
				0x02 => enc(t.min),
				0x04 => {
					if h24 {
						enc(t.hour)
					} else {
						let pm = if t.hour >= 12 { 0x80 } else { 0 };
						let h12 = if t.hour % 12 == 0 { 12 } else { t.hour % 12 };
						enc(h12) | pm
					}
				}
				0x06 => enc(t.wday + 1),
				0x07 => enc(t.day),
				0x08 => enc(t.month),
				0x09 => enc(t.year % 100),
				0x32 => enc(t.year / 100),
				_ => self.cmos[r as usize],
			};
		}
		if r == 0x0C {
			// reading status C clears the pending interrupt flags
			let v = self.cmos[0x0C];
			self.cmos[0x0C] = 0;
			return v;
		}
		if r == 0x0D {
			return 0x80;
		}
		self.cmos[r as usize]
	}

	pub fn write_register(&mut self, reg: u8, v: u8) {
		let r = reg & 0x7F;
		match r {
			0x0C | 0x0D => {}
			0x0A => self.cmos[0x0A] = v & 0x7F,
			_ => self.cmos[r as usize] = v,
		}
	}

	pub fn periodic_rate_hz(&self) -> f64 {
		match self.cmos[0x0A] & 0x0F {
			0 => 0.0,
			1 => 256.0,
			2 => 128.0,
			rs => (32768u32 >> (rs - 1)) as f64,
		}
	}

	/// Advances the periodic and update-ended timers; raises IRQ 8 through `irq` when enabled.
	pub fn tick(&mut self, elapsed_ms: f64, mut irq: Option<&mut IrqSink>) -> bool {
		if elapsed_ms <= 0.0 {
			return false;
		}
		let mut raised = false;
		let sb = self.cmos[0x0B];
		let rate = self.periodic_rate_hz();
		if rate > 0.0 {
			let period = 1000.0 / rate;
			self.periodic_accum_ms += elapsed_ms;
			if self.periodic_accum_ms >= period {
				self.periodic_accum_ms %= period;
				self.cmos[0x0C] |= 0x40;
				if sb & 0x40 != 0 {
					self.cmos[0x0C] |= 0x80;
					if let Some(i) = irq.as_deref_mut() {
						i.raise(8);
					}
					raised = true;
				}
			}
		}
		self.update_accum_ms += elapsed_ms;
		if self.update_accum_ms >= 1000.0 {
			self.update_accum_ms %= 1000.0;
			self.cmos[0x0C] |= 0x10;
			if sb & 0x10 != 0 {
				self.cmos[0x0C] |= 0x80;
				if let Some(i) = irq.as_deref_mut() {
					i.raise(8);
				}
				raised = true;
			}
		}
		raised
	}

	pub fn export(&self) -> Value {
		json!({ "cmos": self.cmos.to_vec(), "index": self.index, "periodicAccumMs": self.periodic_accum_ms, "updateAccumMs": self.update_accum_ms })
	}

	pub fn import(&mut self, v: &Value) {
		for (d, s) in self.cmos.iter_mut().zip(u8_list(&v["cmos"])) {
			*d = s;
		}
		self.index = num(v, "index") as u8;
		self.periodic_accum_ms = f64_of(v, "periodicAccumMs", 0.0);
		self.update_accum_ms = f64_of(v, "updateAccumMs", 0.0);
	}
}

/// AudioHardware: the SB16 at 0x220 (with the OPL3 also on 0x228/0x229), the OPL3 at
/// 0x388, the MPU-401 at 0x330 and the gameport at 0x201, decoded in that order.
///
/// Nothing advances on `tick`: the TS model only moves DSP playback when the host audio
/// path pulls samples (`mix_audio_samples`), and OPL timers and the gameport read the clock
/// (ctx.now_ns) when the guest touches their ports.
#[derive(Clone, Debug)]
pub struct AudioHardware {
	pub opl3: Opl3,
	pub sb16: Sb16,
	pub speaker: PcSpeaker,
	pub mpu401: Mpu401,
	pub gameport: Gameport,
	pub rtc: Mc146818Rtc,
}

impl Default for AudioHardware {
	fn default() -> Self {
		Self::new(0.0)
	}
}

fn now_us(ctx: &DevCtx) -> f64 {
	ctx.now_ns as f64 / 1000.0
}

impl AudioHardware {
	/// `now_us`: guest time at construction, the OPL timer reference.
	pub fn new(now_us: f64) -> AudioHardware {
		AudioHardware { opl3: Opl3::new(now_us), sb16: Sb16::default(), speaker: PcSpeaker::default(), mpu401: Mpu401::default(), gameport: Gameport::default(), rtc: Mc146818Rtc::default() }
	}

	pub fn reset(&mut self, now_us: f64) {
		self.opl3.reset(now_us);
		self.sb16.reset_mixer();
		self.sb16.reset_dsp();
		self.speaker.reset();
		self.mpu401.reset();
		self.rtc.reset();
	}

	pub fn push_mic_pcm(&mut self, samples: &[i16], sample_rate: u32) {
		self.sb16.push_mic_pcm(samples, sample_rate);
	}

	pub fn is_recording(&self) -> bool {
		self.sb16.is_recording()
	}

	pub fn is_playback_active(&self) -> bool {
		self.sb16.is_dma_playback_active()
	}

	pub fn step_recording(&mut self, ctx: &mut DevCtx, elapsed_sec: f64) {
		self.sb16.step_recording(elapsed_sec, ctx.dma.as_deref_mut(), &mut ctx.mem, ctx.irq);
	}

	/// mixAudioSamples: SB16 DMA or direct DAC, OPL3 FM and the PC speaker as interleaved
	/// stereo clamped to [-1, 1]. `speaker` is (port 0x61 as read through the chipset, PIT
	/// channel 2 reload), the two values syncFromMemory reads; None leaves the speaker as is
	/// (the TS case with no memory attached).
	pub fn mix_audio_samples(&mut self, ctx: &mut DevCtx, frames: usize, rate: f64, speaker: Option<(u8, u32)>) -> Vec<f32> {
		let mut out = vec![0f32; frames * 2];
		if frames == 0 {
			return out;
		}
		self.sb16.render_stereo(&mut out, frames, rate, ctx.dma.as_deref_mut(), &mut ctx.mem, ctx.irq);
		let (ml, mr) = self.sb16.master_volume();
		let (fl, fr) = self.sb16.fm_volume();
		self.opl3.render_stereo(&mut out, frames, rate, ml * fl, mr * fr);
		if let Some((p61, reload)) = speaker {
			self.speaker.sync(p61, reload);
		}
		self.speaker.render_stereo(&mut out, frames, rate);
		for s in out.iter_mut() {
			if *s > 1.0 {
				*s = 1.0;
			} else if *s < -1.0 {
				*s = -1.0;
			}
		}
		out
	}

	pub fn in8(&mut self, ctx: &mut DevCtx, port: u16) -> Option<u8> {
		let t = now_us(ctx);
		let sb = self.sb16.base_port;
		if (sb..=sb + 0x0F).contains(&port) {
			return Some(self.sb16.in8(port, &mut self.opl3, t));
		}
		if (0x388..=0x38B).contains(&port) {
			return Some(self.opl3.in8(port, t));
		}
		let mp = self.mpu401.base_port;
		if (mp..=mp + 1).contains(&port) {
			return Some(self.mpu401.in8(port));
		}
		if port == self.gameport.port {
			return Some(self.gameport.read_status(t));
		}
		None
	}

	pub fn out8(&mut self, ctx: &mut DevCtx, port: u16, v: u8) -> bool {
		let t = now_us(ctx);
		let sb = self.sb16.base_port;
		if (sb..=sb + 0x0F).contains(&port) {
			self.sb16.out8(port, v, &mut self.opl3, t, ctx.irq);
		} else if (0x388..=0x38B).contains(&port) {
			self.opl3.out8(port, v, t);
		} else if (self.mpu401.base_port..=self.mpu401.base_port + 1).contains(&port) {
			self.mpu401.out8(port, v);
		} else if port == self.gameport.port {
			self.gameport.trigger(t);
		} else {
			return false;
		}
		true
	}

	pub fn export(&self) -> Value {
		json!({
			"opl3": self.opl3.export(),
			"sb16": self.sb16.export(),
			"speaker": self.speaker.export(),
			"mpu401": self.mpu401.export(),
			"gameport": self.gameport.export(),
			"rtc": self.rtc.export(),
		})
	}

	pub fn import(&mut self, v: &Value) {
		self.opl3.import(&v["opl3"]);
		self.sb16.import(&v["sb16"]);
		self.speaker.import(&v["speaker"]);
		self.mpu401.import(&v["mpu401"]);
		self.gameport.import(&v["gameport"]);
		self.rtc.import(&v["rtc"]);
	}
}

impl Device for AudioHardware {
	fn name(&self) -> &'static str {
		"audio"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		let sb = self.sb16.base_port;
		let mp = self.mpu401.base_port;
		vec![(sb, sb + 0x0F), (0x388, 0x38B), (mp, mp + 1), (self.gameport.port, self.gameport.port)]
	}

	fn port_in(&mut self, ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		if size != 1 {
			return None;
		}
		self.in8(ctx, port).map(|v| v as u32)
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		if size != 1 {
			return false;
		}
		self.out8(ctx, port, value as u8)
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}
}

#[cfg(test)]
mod sb16_adc_tests {
	use super::*;

	fn program_dma8_write(dma: &mut DualDma, addr: u32, len: u16, auto_init: bool) {
		dma.out8(0x0A, 0x05); // mask ch1
		dma.out8(0x0C, 0x00); // clear flip-flop
		dma.out8(0x0B, (if auto_init { 0x54 } else { 0x44 }) | 1); // write to RAM, ch1
		dma.out8(0x02, (addr & 0xFF) as u8);
		dma.out8(0x02, ((addr >> 8) & 0xFF) as u8);
		dma.out8(0x83, ((addr >> 16) & 0xFF) as u8);
		let cnt = len.saturating_sub(1);
		dma.out8(0x03, (cnt & 0xFF) as u8);
		dma.out8(0x03, ((cnt >> 8) & 0xFF) as u8);
		dma.out8(0x0A, 0x01); // unmask ch1
	}

	fn program_dma16_write(dma: &mut DualDma, addr: u32, words: u16, auto_init: bool) {
		dma.out8(0xD4, 0x05); // mask ch5 (ch1 on slave)
		dma.out8(0xD8, 0x00); // clear flip-flop
		dma.out8(0xD6, (if auto_init { 0x54 } else { 0x44 }) | 1); // write to RAM, ch5
		let word_addr = (addr >> 1) & 0xFFFF;
		dma.out8(0xC4, (word_addr & 0xFF) as u8);
		dma.out8(0xC4, ((word_addr >> 8) & 0xFF) as u8);
		dma.out8(0x8B, ((addr >> 16) & 0xFE) as u8);
		let cnt = words.saturating_sub(1);
		dma.out8(0xC6, (cnt & 0xFF) as u8);
		dma.out8(0xC6, ((cnt >> 8) & 0xFF) as u8);
		dma.out8(0xD4, 0x01); // unmask ch5
	}

	#[test]
	fn sb16_direct_adc_0x20_returns_mic_samples_and_silence() {
		let mut sb = Sb16::default();
		let mut opl = Opl3::new(0.0);
		let mut irq = IrqSink::default();

		// Empty ring returns 0x80 silence
		sb.out8(0x22C, 0x20, &mut opl, 0.0, &mut irq);
		assert_eq!(sb.in8(0x22A, &mut opl, 0.0), 0x80);

		// Push samples at matching 22050 Hz
		sb.push_mic_pcm(&[16384, -16384], 22050);
		sb.out8(0x22C, 0x20, &mut opl, 0.0, &mut irq);
		let s0 = sb.in8(0x22A, &mut opl, 0.0);
		sb.out8(0x22C, 0x20, &mut opl, 0.0, &mut irq);
		let s1 = sb.in8(0x22A, &mut opl, 0.0);
		assert!((s0 as i32 - 192).abs() <= 2, "expected ~192, got {}", s0);
		assert!((s1 as i32 - 64).abs() <= 2, "expected ~64, got {}", s1);
	}

	#[test]
	fn sb16_single_cycle_8bit_dma_adc_0x24_resamples_and_raises_irq() {
		let mut sb = Sb16::default();
		let mut opl = Opl3::new(0.0);
		let mut dma = DualDma::new();
		let mut ram = vec![0u8; 0x40000];
		let mut irq = IrqSink::default();

		// Set input rate via time constant 0x40 (11025 Hz: tc = 165 -> ~10989 Hz)
		sb.out8(0x22C, 0x40, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, 165, &mut opl, 0.0, &mut irq);
		assert!((sb.input_sample_rate - 10989.0).abs() <= 10.0);

		// Push 48 kHz constant positive signal
		let mic = vec![20000i16; 4800];
		sb.push_mic_pcm(&mic, 48000);

		let dst = 0x10000u32;
		let count = 64u16;
		program_dma8_write(&mut dma, dst, count, false);

		// Command 0x24: single-cycle 8-bit DMA ADC, count - 1
		sb.out8(0x22C, 0x24, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, ((count - 1) & 0xFF) as u8, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, (((count - 1) >> 8) & 0xFF) as u8, &mut opl, 0.0, &mut irq);
		assert!(sb.is_recording());

		{
			let mut mem = PhysMem { ram: &mut ram };
			sb.step_recording(0.02, Some(&mut dma), &mut mem, &mut irq);
		}
		assert!(!sb.is_recording());
		assert_eq!(sb.irq_status() & 1, 1);
		assert!(!irq.events.is_empty());
		let expected = ((20000i32 >> 8) + 128) as u8;
		for i in 0..count as usize {
			assert!((ram[dst as usize + i] as i32 - expected as i32).abs() <= 2);
		}
	}

	#[test]
	fn sb16_8bit_and_16bit_dma_adc_0xc8_and_0xb8_write_pcm_and_fire_irq() {
		let mut sb = Sb16::default();
		let mut opl = Opl3::new(0.0);
		let mut dma = DualDma::new();
		let mut ram = vec![0u8; 0x40000];
		let mut irq = IrqSink::default();

		// Set input sample rate to 22050 Hz via 0x42
		sb.out8(0x22C, 0x42, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, (22050 >> 8) as u8, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, (22050 & 0xFF) as u8, &mut opl, 0.0, &mut irq);

		// 1) 0xC8 single-cycle 8-bit signed mono ADC
		let mic = vec![-12800i16; 2048];
		sb.push_mic_pcm(&mic, 22050);
		let dst8 = 0x12000u32;
		program_dma8_write(&mut dma, dst8, 32, false);
		sb.out8(0x22C, 0xC8, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, 0x10, &mut opl, 0.0, &mut irq); // signed mono
		sb.out8(0x22C, 31, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, 0, &mut opl, 0.0, &mut irq);
		{
			let mut mem = PhysMem { ram: &mut ram };
			sb.step_recording(0.01, Some(&mut dma), &mut mem, &mut irq);
		}
		assert_eq!(sb.irq_status() & 1, 1);
		assert_eq!(ram[dst8 as usize] as i8, -50);

		// Ack 8-bit IRQ
		let _ = sb.in8(0x22E, &mut opl, 0.0);
		assert_eq!(sb.irq_status() & 1, 0);

		// 2) 0xB8 single-cycle 16-bit signed mono ADC on DMA channel 5
		sb.clear_mic_buffer();
		let mic16 = vec![12345i16; 2048];
		sb.push_mic_pcm(&mic16, 22050);
		let dst16 = 0x20000u32;
		program_dma16_write(&mut dma, dst16, 32, false);
		sb.out8(0x22C, 0xB8, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, 0x10, &mut opl, 0.0, &mut irq); // signed mono
		sb.out8(0x22C, 31, &mut opl, 0.0, &mut irq);
		sb.out8(0x22C, 0, &mut opl, 0.0, &mut irq);
		{
			let mut mem = PhysMem { ram: &mut ram };
			sb.step_recording(0.01, Some(&mut dma), &mut mem, &mut irq);
		}
		assert_eq!(sb.irq_status() & 2, 2);
		let sample = i16::from_le_bytes([ram[dst16 as usize], ram[dst16 as usize + 1]]);
		assert!((sample - 12345).abs() <= 2, "expected ~12345, got {}", sample);
	}
}
