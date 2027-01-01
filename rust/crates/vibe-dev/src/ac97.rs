//! Intel ICH AC97 (8086:2415) PCI audio controller model.
//!
//! Targets Windows XP SP2/SP3's inbox WDM driver (`ac97intc.sys` / `portcls.sys`).
//! Implements:
//! - PCI identification constants (BAR0: 256B NAM I/O, BAR1: 64B NABM I/O, INTA).
//! - Native Audio Mixer (NAM, BAR0) with reset, volumes, powerdown ready bits,
//!   Variable Rate Audio (VRA), front DAC / ADC rates, and codec vendor IDs.
//! - Native Audio Bus Master (NABM, BAR1) for PCM In, PCM Out, and Mic In channels,
//!   plus Global Control, Global Status, and Codec Access Semaphore registers.
//! - 32-entry Buffer Descriptor List (BDL) DMA playback reader for 16-bit stereo PCM.

/// PCI vendor ID (Intel Corporation).
pub const VENDOR_ID: u16 = 0x8086;
/// PCI device ID (82801AA AC'97 Audio Controller).
pub const DEVICE_ID: u16 = 0x2415;
/// PCI class code: Multimedia Audio Controller (base 0x04, sub 0x01, prog-if 0x00).
pub const CLASS_CODE: u32 = 0x040100;
/// PCI revision ID.
pub const REVISION_ID: u8 = 0x01;
/// PCI subsystem vendor ID.
pub const SUBSYSTEM_VENDOR_ID: u16 = 0x8086;
/// PCI subsystem device ID.
pub const SUBSYSTEM_ID: u16 = 0x2415;
/// PCI interrupt pin (INTA# = 1).
pub const INT_PIN: u8 = 1;
/// BAR0 (NAM - Native Audio Mixer) I/O region size in bytes.
pub const NAM_IO_SIZE: u16 = 0x100;
/// BAR1 (NABM - Native Audio Bus Master) I/O region size in bytes.
pub const NABM_IO_SIZE: u16 = 0x40;

// --- NAM (Native Audio Mixer, BAR0) register offsets ---
pub const NAM_RESET: u16 = 0x00;
pub const NAM_MASTER_VOL: u16 = 0x02;
pub const NAM_AUX_OUT_VOL: u16 = 0x04;
pub const NAM_MONO_VOL: u16 = 0x06;
pub const NAM_MASTER_TONE: u16 = 0x08;
pub const NAM_PC_BEEP_VOL: u16 = 0x0A;
pub const NAM_PHONE_VOL: u16 = 0x0C;
pub const NAM_MIC_VOL: u16 = 0x0E;
pub const NAM_LINE_IN_VOL: u16 = 0x10;
pub const NAM_CD_VOL: u16 = 0x12;
pub const NAM_VIDEO_VOL: u16 = 0x14;
pub const NAM_AUX_IN_VOL: u16 = 0x16;
pub const NAM_PCM_OUT_VOL: u16 = 0x18;
pub const NAM_RECORD_SELECT: u16 = 0x1A;
pub const NAM_RECORD_GAIN: u16 = 0x1C;
pub const NAM_RECORD_GAIN_MIC: u16 = 0x1E;
pub const NAM_GENERAL_PURPOSE: u16 = 0x20;
pub const NAM_3D_CONTROL: u16 = 0x22;
pub const NAM_POWERDOWN: u16 = 0x26;
pub const NAM_EXT_AUDIO_ID: u16 = 0x28;
pub const NAM_EXT_AUDIO_CTRL: u16 = 0x2A;
pub const NAM_FRONT_DAC_RATE: u16 = 0x2C;
pub const NAM_SURROUND_DAC_RATE: u16 = 0x2E;
pub const NAM_LFE_DAC_RATE: u16 = 0x30;
pub const NAM_ADC_RATE: u16 = 0x32;
pub const NAM_MIC_ADC_RATE: u16 = 0x34;
pub const NAM_VENDOR_ID1: u16 = 0x7C;
pub const NAM_VENDOR_ID2: u16 = 0x7E;

/// Powerdown control/status ready mask: REF | ANL | DAC | ADC.
pub const NAM_POWERDOWN_READY: u16 = 0x000F;
/// Extended Audio ID bit 0: Variable Rate Audio (VRA) supported.
pub const NAM_EXT_AUDIO_VRA: u16 = 0x0001;
/// Default AC'97 fixed sample rate in Hz.
pub const DEFAULT_SAMPLE_RATE: u16 = 48_000;
/// Codec vendor ID (SigmaTel STAC9700 compatible).
pub const CODEC_VENDOR_ID1: u16 = 0x8384;
pub const CODEC_VENDOR_ID2: u16 = 0x7600;

// --- NABM (Native Audio Bus Master, BAR1) channel base offsets ---
pub const NABM_PCM_IN_BASE: u16 = 0x00;
pub const NABM_PCM_OUT_BASE: u16 = 0x10;
pub const NABM_MIC_IN_BASE: u16 = 0x20;

/// Per-channel register offsets relative to channel base.
pub const CH_BDBAR: u16 = 0x00;
pub const CH_CIV: u16 = 0x04;
pub const CH_LVI: u16 = 0x05;
pub const CH_SR: u16 = 0x06;
pub const CH_PICB: u16 = 0x08;
pub const CH_PIV: u16 = 0x0A;
pub const CH_CR: u16 = 0x0B;

/// NABM global register offsets.
pub const NABM_GLOB_CNT: u16 = 0x2C;
pub const NABM_GLOB_STA: u16 = 0x30;
pub const NABM_CAS: u16 = 0x34;

// --- Channel Status Register (SR) bits ---
/// DMA Controller Halted (read-only).
pub const SR_DCH: u16 = 1 << 0;
/// Current Equals Last Valid (read-only).
pub const SR_CELV: u16 = 1 << 1;
/// Last Valid Buffer Completion Interrupt (write-1-to-clear).
pub const SR_LVBCI: u16 = 1 << 2;
/// Buffer Completion Interrupt Status (write-1-to-clear).
pub const SR_BCIS: u16 = 1 << 3;
/// FIFO Error Interrupt (write-1-to-clear).
pub const SR_FIFOE: u16 = 1 << 4;
const SR_W1C_MASK: u16 = SR_LVBCI | SR_BCIS | SR_FIFOE;

// --- Channel Control Register (CR) bits ---
/// Run/Pause Bus Master (1 = run, 0 = pause).
pub const CR_RPBM: u8 = 1 << 0;
/// Reset Registers (self-clearing).
pub const CR_RR: u8 = 1 << 1;
/// Last Valid Buffer Interrupt Enable.
pub const CR_LVBIE: u8 = 1 << 2;
/// FIFO Error Interrupt Enable.
pub const CR_FEIE: u8 = 1 << 3;
/// Interrupt On Completion Enable.
pub const CR_IOCE: u8 = 1 << 4;

// --- Global Control (GLOB_CNT) bits ---
pub const GLOB_CNT_GIE: u32 = 1 << 0;
pub const GLOB_CNT_COLD_RESET_N: u32 = 1 << 1;
pub const GLOB_CNT_WARM_RESET: u32 = 1 << 2;
pub const GLOB_CNT_SHUTDOWN: u32 = 1 << 3;

// --- Global Status (GLOB_STA) bits ---
/// PCM In Interrupt (read-only mirror of channel 0 IRQ).
pub const GLOB_STA_PIINT: u32 = 1 << 5;
/// PCM Out Interrupt (read-only mirror of channel 1 IRQ).
pub const GLOB_STA_POINT: u32 = 1 << 6;
/// Mic In Interrupt (read-only mirror of channel 2 IRQ).
pub const GLOB_STA_MCINT: u32 = 1 << 7;
/// Primary Codec Ready.
pub const GLOB_STA_PCR: u32 = 1 << 8;
const GLOB_STA_W1C_MASK: u32 = (1 << 0) | (1 << 1) | (1 << 10) | (1 << 11);

// --- BDL (Buffer Descriptor List) constants ---
pub const BDL_ENTRIES: usize = 32;
pub const BDL_ENTRY_BYTES: usize = 8;
/// Interrupt On Completion flag in BDL descriptor control word.
pub const BDL_IOC: u16 = 1 << 15;
/// Buffer Underrun Policy flag in BDL descriptor control word.
pub const BDL_BUP: u16 = 1 << 14;

/// Channel index constants.
pub const CH_PCM_IN: usize = 0;
pub const CH_PCM_OUT: usize = 1;
pub const CH_MIC_IN: usize = 2;

/// Parsed 8-byte Buffer Descriptor List entry.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BdlEntry {
	pub addr: u32,
	pub samples: u16,
	pub flags: u16,
}

impl BdlEntry {
	#[inline]
	pub fn ioc(&self) -> bool {
		(self.flags & BDL_IOC) != 0
	}

	#[inline]
	pub fn bup(&self) -> bool {
		(self.flags & BDL_BUP) != 0
	}
}

/// State of a single NABM bus-master DMA channel.
#[derive(Clone, Debug)]
pub struct DmaChannel {
	pub bdbar: u32,
	pub civ: u8,
	pub lvi: u8,
	pub sr: u16,
	pub picb: u16,
	pub piv: u8,
	pub cr: u8,
	/// Byte offset consumed within the current BDL descriptor buffer.
	cur_offset: u32,
	/// Cached descriptor for `civ` while active.
	cur_bdl: BdlEntry,
	/// True when `cur_bdl` has been fetched from guest RAM for the current `civ`.
	cur_loaded: bool,
	/// Last output sample pair used when `BUP` is set on underrun.
	last_sample: [i16; 2],
}

impl Default for DmaChannel {
	fn default() -> Self {
		Self {
			bdbar: 0,
			civ: 0,
			lvi: 0,
			sr: SR_DCH,
			picb: 0,
			piv: 0,
			cr: 0,
			cur_offset: 0,
			cur_bdl: BdlEntry::default(),
			cur_loaded: false,
			last_sample: [0, 0],
		}
	}
}

impl DmaChannel {
	pub fn reset(&mut self) {
		*self = Self::default();
	}

	#[inline]
	pub fn running(&self) -> bool {
		(self.cr & CR_RPBM) != 0 && (self.sr & SR_DCH) == 0
	}

	/// True when this channel has an unmasked interrupt bit latched in `SR`.
	#[inline]
	pub fn irq_pending(&self) -> bool {
		let bcis = (self.sr & SR_BCIS) != 0 && (self.cr & CR_IOCE) != 0;
		let lvbci = (self.sr & SR_LVBCI) != 0 && (self.cr & CR_LVBIE) != 0;
		let fifoe = (self.sr & SR_FIFOE) != 0 && (self.cr & CR_FEIE) != 0;
		bcis || lvbci || fifoe
	}

	pub fn read8(&self, reg: u16) -> u8 {
		match reg {
			0x00..=0x03 => (self.bdbar >> (reg * 8)) as u8,
			CH_CIV => self.civ,
			CH_LVI => self.lvi,
			0x06 => self.sr as u8,
			0x07 => (self.sr >> 8) as u8,
			0x08 => self.picb as u8,
			0x09 => (self.picb >> 8) as u8,
			CH_PIV => self.piv,
			CH_CR => self.cr,
			_ => 0,
		}
	}

	pub fn read16(&self, reg: u16) -> u16 {
		let lo = self.read8(reg) as u16;
		let hi = self.read8(reg + 1) as u16;
		lo | (hi << 8)
	}

	pub fn read32(&self, reg: u16) -> u32 {
		let lo = self.read16(reg) as u32;
		let hi = self.read16(reg + 2) as u32;
		lo | (hi << 16)
	}

	pub fn write8(&mut self, reg: u16, val: u8) {
		match reg {
			0x00..=0x03 => {
				let sh = reg * 8;
				self.bdbar = (self.bdbar & !(0xFF << sh)) | ((val as u32) << sh);
				// ICH spec requires BDBAR to be 8-byte aligned.
				self.bdbar &= !0x7;
			}
			CH_LVI => {
				self.lvi = val & 0x1F;
				if self.lvi != self.civ {
					self.sr &= !SR_CELV;
				}
			}
			0x06 => {
				self.sr &= !(val as u16 & SR_W1C_MASK);
			}
			0x07 => {
				self.sr &= !(((val as u16) << 8) & SR_W1C_MASK);
			}
			CH_CR => {
				if (val & CR_RR) != 0 {
					self.reset();
					return;
				}
				let was_run = (self.cr & CR_RPBM) != 0;
				let now_run = (val & CR_RPBM) != 0;
				self.cr = val & (CR_RPBM | CR_LVBIE | CR_FEIE | CR_IOCE);
				if now_run && !was_run {
					self.sr &= !SR_DCH;
					self.piv = (self.civ + 1) & 0x1F;
				} else if !now_run && was_run {
					self.sr |= SR_DCH;
				}
			}
			_ => {}
		}
	}

	pub fn write16(&mut self, reg: u16, val: u16) {
		self.write8(reg, val as u8);
		self.write8(reg + 1, (val >> 8) as u8);
	}

	pub fn write32(&mut self, reg: u16, val: u32) {
		self.write16(reg, val as u16);
		self.write16(reg + 2, (val >> 16) as u16);
	}
}

/// Convert an AC'97 attenuation step (1.5 dB per step, 0 = 0 dB) to a linear multiplier.
#[inline]
fn attenuation_to_linear(steps: u8) -> f32 {
	if steps == 0 {
		return 1.0;
	}
	10.0_f32.powf(-(steps as f32) * 1.5 / 20.0)
}

/// Compute left and right linear gains from a 16-bit AC'97 volume register.
/// `mask` is `0x3F` for 6-bit master volume or `0x1F` for 5-bit PCM out volume.
#[inline]
fn volume_gains(reg: u16, mask: u8) -> (f32, f32) {
	if (reg & 0x8000) != 0 {
		return (0.0, 0.0);
	}
	let right = (reg as u8) & mask;
	let left = ((reg >> 8) as u8) & mask;
	(attenuation_to_linear(left), attenuation_to_linear(right))
}

/// Read a single 8-byte BDL entry from guest physical RAM.
fn read_bdl_entry(ram: &[u8], bdbar: u32, index: u8) -> Option<BdlEntry> {
	let off = (bdbar as usize).checked_add((index as usize) * BDL_ENTRY_BYTES)?;
	let end = off.checked_add(BDL_ENTRY_BYTES)?;
	if end > ram.len() {
		return None;
	}
	let addr = u32::from_le_bytes(ram[off..off + 4].try_into().ok()?);
	let samples = u16::from_le_bytes(ram[off + 4..off + 6].try_into().ok()?);
	let flags = u16::from_le_bytes(ram[off + 6..off + 8].try_into().ok()?);
	Some(BdlEntry { addr, samples, flags })
}

fn read_bdl_entry_ram(ram: &crate::ram::Ram, bdbar: u32, index: u8) -> Option<BdlEntry> {
	let off = (bdbar as u64).checked_add((index as u64) * (BDL_ENTRY_BYTES as u64))?;
	let mut buf = [0u8; BDL_ENTRY_BYTES];
	if !ram.read_phys(off, &mut buf) {
		return None;
	}
	let addr = u32::from_le_bytes(buf[0..4].try_into().ok()?);
	let samples = u16::from_le_bytes(buf[4..6].try_into().ok()?);
	let flags = u16::from_le_bytes(buf[6..8].try_into().ok()?);
	Some(BdlEntry { addr, samples, flags })
}

/// Intel ICH AC'97 (8086:2415) PCI audio controller.
#[derive(Clone, Debug)]
pub struct Ac97 {
	/// NAM (BAR0) 16-bit mixer registers indexed by `offset / 2`.
	nam: [u16; (NAM_IO_SIZE as usize) / 2],
	/// NABM (BAR1) DMA channels: PCM In (0), PCM Out (1), Mic In (2).
	pub channels: [DmaChannel; 3],
	/// NABM Global Control register (`0x2C`).
	pub glob_cnt: u32,
	/// NABM Global Status register (`0x30`, excluding dynamic channel IRQ bits).
	glob_sta_latched: u32,
	/// Codec Access Semaphore (`0x34`).
	pub cas: u8,
	/// Assigned BAR0 I/O base (managed by PCI bus).
	pub nam_base: u16,
	/// Assigned BAR1 I/O base (managed by PCI bus).
	pub nabm_base: u16,
}

impl Default for Ac97 {
	fn default() -> Self {
		Self::new()
	}
}

impl Ac97 {
	pub fn new() -> Self {
		let mut dev = Self {
			nam: [0u16; (NAM_IO_SIZE as usize) / 2],
			channels: [DmaChannel::default(), DmaChannel::default(), DmaChannel::default()],
			glob_cnt: GLOB_CNT_COLD_RESET_N,
			glob_sta_latched: GLOB_STA_PCR,
			cas: 0,
			nam_base: 0,
			nabm_base: 0,
		};
		dev.reset_mixer();
		dev
	}

	/// Reset the controller (cold reset of both mixer and bus master state).
	pub fn reset(&mut self) {
		self.reset_mixer();
		for ch in &mut self.channels {
			ch.reset();
		}
		self.glob_cnt = GLOB_CNT_COLD_RESET_N;
		self.glob_sta_latched = GLOB_STA_PCR;
		self.cas = 0;
	}

	/// Reset the NAM mixer registers to AC'97 power-on defaults.
	pub fn reset_mixer(&mut self) {
		self.nam.fill(0);
		self.set_nam_raw(NAM_MASTER_VOL, 0x8000);
		self.set_nam_raw(NAM_AUX_OUT_VOL, 0x8000);
		self.set_nam_raw(NAM_MONO_VOL, 0x8000);
		self.set_nam_raw(NAM_MASTER_TONE, 0x0F0F);
		self.set_nam_raw(NAM_PC_BEEP_VOL, 0x0000);
		self.set_nam_raw(NAM_PHONE_VOL, 0x8008);
		self.set_nam_raw(NAM_MIC_VOL, 0x8008);
		self.set_nam_raw(NAM_LINE_IN_VOL, 0x8808);
		self.set_nam_raw(NAM_CD_VOL, 0x8808);
		self.set_nam_raw(NAM_VIDEO_VOL, 0x8808);
		self.set_nam_raw(NAM_AUX_IN_VOL, 0x8808);
		self.set_nam_raw(NAM_PCM_OUT_VOL, 0x8808);
		self.set_nam_raw(NAM_RECORD_SELECT, 0x0000);
		self.set_nam_raw(NAM_RECORD_GAIN, 0x8000);
		self.set_nam_raw(NAM_RECORD_GAIN_MIC, 0x8000);
		self.set_nam_raw(NAM_GENERAL_PURPOSE, 0x0000);
		self.set_nam_raw(NAM_3D_CONTROL, 0x0000);
		self.set_nam_raw(NAM_POWERDOWN, NAM_POWERDOWN_READY);
		self.set_nam_raw(NAM_EXT_AUDIO_ID, NAM_EXT_AUDIO_VRA);
		self.set_nam_raw(NAM_EXT_AUDIO_CTRL, 0x0000);
		self.set_nam_raw(NAM_FRONT_DAC_RATE, DEFAULT_SAMPLE_RATE);
		self.set_nam_raw(NAM_SURROUND_DAC_RATE, DEFAULT_SAMPLE_RATE);
		self.set_nam_raw(NAM_LFE_DAC_RATE, DEFAULT_SAMPLE_RATE);
		self.set_nam_raw(NAM_ADC_RATE, DEFAULT_SAMPLE_RATE);
		self.set_nam_raw(NAM_MIC_ADC_RATE, DEFAULT_SAMPLE_RATE);
		self.set_nam_raw(NAM_VENDOR_ID1, CODEC_VENDOR_ID1);
		self.set_nam_raw(NAM_VENDOR_ID2, CODEC_VENDOR_ID2);
	}

	#[inline]
	fn nam_raw(&self, reg: u16) -> u16 {
		let idx = ((reg & 0xFE) / 2) as usize;
		if idx < self.nam.len() { self.nam[idx] } else { 0 }
	}

	#[inline]
	fn set_nam_raw(&mut self, reg: u16, val: u16) {
		let idx = ((reg & 0xFE) / 2) as usize;
		if idx < self.nam.len() {
			self.nam[idx] = val;
		}
	}

	/// Current front DAC playback sample rate in Hz.
	#[inline]
	pub fn front_dac_rate(&self) -> u16 {
		self.nam_raw(NAM_FRONT_DAC_RATE)
	}

	/// Current ADC capture sample rate in Hz.
	#[inline]
	pub fn adc_rate(&self) -> u16 {
		self.nam_raw(NAM_ADC_RATE)
	}

	/// True when Variable Rate Audio (VRA) is enabled in Extended Audio Control.
	#[inline]
	pub fn vra_enabled(&self) -> bool {
		(self.nam_raw(NAM_EXT_AUDIO_CTRL) & NAM_EXT_AUDIO_VRA) != 0
	}

	/// Combined left/right PCM Out playback gains (master * PCM out).
	pub fn playback_gains(&self) -> (f32, f32) {
		let (ml, mr) = volume_gains(self.nam_raw(NAM_MASTER_VOL), 0x3F);
		let (pl, pr) = volume_gains(self.nam_raw(NAM_PCM_OUT_VOL), 0x1F);
		(ml * pl, mr * pr)
	}

	/// Read the live Global Status register including dynamic channel IRQ bits and PCR.
	pub fn glob_sta(&self) -> u32 {
		let mut sta = self.glob_sta_latched | GLOB_STA_PCR;
		if self.channels[CH_PCM_IN].irq_pending() {
			sta |= GLOB_STA_PIINT;
		}
		if self.channels[CH_PCM_OUT].irq_pending() {
			sta |= GLOB_STA_POINT;
		}
		if self.channels[CH_MIC_IN].irq_pending() {
			sta |= GLOB_STA_MCINT;
		}
		sta
	}

	/// True when any DMA channel has an unmasked interrupt pending (asserts INTA#).
	pub fn irq_pending(&self) -> bool {
		self.channels[CH_PCM_IN].irq_pending()
			|| self.channels[CH_PCM_OUT].irq_pending()
			|| self.channels[CH_MIC_IN].irq_pending()
	}

	// --- NAM (BAR0) I/O accessors ---

	pub fn nam_read16(&self, offset: u16) -> u16 {
		let reg = offset & 0xFE;
		match reg {
			NAM_POWERDOWN => (self.nam_raw(NAM_POWERDOWN) & !NAM_POWERDOWN_READY) | NAM_POWERDOWN_READY,
			NAM_EXT_AUDIO_ID => NAM_EXT_AUDIO_VRA,
			NAM_VENDOR_ID1 => CODEC_VENDOR_ID1,
			NAM_VENDOR_ID2 => CODEC_VENDOR_ID2,
			_ => self.nam_raw(reg),
		}
	}

	pub fn nam_write16(&mut self, offset: u16, val: u16) {
		let reg = offset & 0xFE;
		match reg {
			NAM_RESET => {
				self.reset_mixer();
			}
			NAM_EXT_AUDIO_ID | NAM_VENDOR_ID1 | NAM_VENDOR_ID2 => {
				// Read-only codec identification registers.
			}
			NAM_POWERDOWN => {
				let upper = val & 0xFF00;
				self.set_nam_raw(NAM_POWERDOWN, upper | NAM_POWERDOWN_READY);
			}
			NAM_EXT_AUDIO_CTRL => {
				let ctrl = val & NAM_EXT_AUDIO_VRA;
				self.set_nam_raw(NAM_EXT_AUDIO_CTRL, ctrl);
				if ctrl == 0 {
					self.set_nam_raw(NAM_FRONT_DAC_RATE, DEFAULT_SAMPLE_RATE);
					self.set_nam_raw(NAM_SURROUND_DAC_RATE, DEFAULT_SAMPLE_RATE);
					self.set_nam_raw(NAM_LFE_DAC_RATE, DEFAULT_SAMPLE_RATE);
					self.set_nam_raw(NAM_ADC_RATE, DEFAULT_SAMPLE_RATE);
					self.set_nam_raw(NAM_MIC_ADC_RATE, DEFAULT_SAMPLE_RATE);
				}
			}
			NAM_FRONT_DAC_RATE
			| NAM_SURROUND_DAC_RATE
			| NAM_LFE_DAC_RATE
			| NAM_ADC_RATE
			| NAM_MIC_ADC_RATE => {
				if self.vra_enabled() {
					let rate = val.clamp(8_000, DEFAULT_SAMPLE_RATE);
					self.set_nam_raw(reg, rate);
				}
			}
			NAM_MASTER_VOL | NAM_AUX_OUT_VOL | NAM_MONO_VOL => {
				self.set_nam_raw(reg, val & 0xBF3F);
			}
			NAM_PCM_OUT_VOL
			| NAM_MIC_VOL
			| NAM_LINE_IN_VOL
			| NAM_CD_VOL
			| NAM_VIDEO_VOL
			| NAM_AUX_IN_VOL
			| NAM_PHONE_VOL => {
				self.set_nam_raw(reg, val);
			}
			_ => {
				self.set_nam_raw(reg, val);
			}
		}
	}

	pub fn nam_read8(&self, offset: u16) -> u8 {
		let word = self.nam_read16(offset & 0xFE);
		if (offset & 1) == 0 { word as u8 } else { (word >> 8) as u8 }
	}

	pub fn nam_write8(&mut self, offset: u16, val: u8) {
		let reg = offset & 0xFE;
		let cur = self.nam_read16(reg);
		let next = if (offset & 1) == 0 {
			(cur & 0xFF00) | (val as u16)
		} else {
			(cur & 0x00FF) | ((val as u16) << 8)
		};
		self.nam_write16(reg, next);
	}

	pub fn nam_read32(&self, offset: u16) -> u32 {
		let lo = self.nam_read16(offset) as u32;
		let hi = self.nam_read16(offset + 2) as u32;
		lo | (hi << 16)
	}

	pub fn nam_write32(&mut self, offset: u16, val: u32) {
		self.nam_write16(offset, val as u16);
		self.nam_write16(offset + 2, (val >> 16) as u16);
	}

	// --- NABM (BAR1) I/O accessors ---

	pub fn nabm_read8(&mut self, offset: u16) -> u8 {
		let off = offset & 0x3F;
		match off {
			0x00..=0x0F => self.channels[CH_PCM_IN].read8(off),
			0x10..=0x1F => self.channels[CH_PCM_OUT].read8(off - NABM_PCM_OUT_BASE),
			0x20..=0x2B => self.channels[CH_MIC_IN].read8(off - NABM_MIC_IN_BASE),
			0x2C..=0x2F => (self.glob_cnt >> ((off - NABM_GLOB_CNT) * 8)) as u8,
			0x30..=0x33 => (self.glob_sta() >> ((off - NABM_GLOB_STA) * 8)) as u8,
			NABM_CAS => {
				let prev = self.cas;
				self.cas = 1;
				prev
			}
			_ => 0,
		}
	}

	pub fn nabm_read16(&mut self, offset: u16) -> u16 {
		let off = offset & 0x3F;
		match off {
			0x00..=0x0E => self.channels[CH_PCM_IN].read16(off),
			0x10..=0x1E => self.channels[CH_PCM_OUT].read16(off - NABM_PCM_OUT_BASE),
			0x20..=0x2A => self.channels[CH_MIC_IN].read16(off - NABM_MIC_IN_BASE),
			0x2C | 0x2E => (self.glob_cnt >> ((off - NABM_GLOB_CNT) * 8)) as u16,
			0x30 | 0x32 => (self.glob_sta() >> ((off - NABM_GLOB_STA) * 8)) as u16,
			NABM_CAS => self.nabm_read8(off) as u16,
			_ => {
				let lo = self.nabm_read8(off) as u16;
				let hi = self.nabm_read8(off.wrapping_add(1)) as u16;
				lo | (hi << 8)
			}
		}
	}

	pub fn nabm_read32(&mut self, offset: u16) -> u32 {
		let off = offset & 0x3F;
		match off {
			0x00..=0x0C => self.channels[CH_PCM_IN].read32(off),
			0x10..=0x1C => self.channels[CH_PCM_OUT].read32(off - NABM_PCM_OUT_BASE),
			0x20..=0x28 => self.channels[CH_MIC_IN].read32(off - NABM_MIC_IN_BASE),
			NABM_GLOB_CNT => self.glob_cnt,
			NABM_GLOB_STA => self.glob_sta(),
			NABM_CAS => self.nabm_read8(off) as u32,
			_ => {
				let lo = self.nabm_read16(off) as u32;
				let hi = self.nabm_read16(off.wrapping_add(2)) as u32;
				lo | (hi << 16)
			}
		}
	}

	pub fn nabm_write8(&mut self, offset: u16, val: u8) {
		let off = offset & 0x3F;
		match off {
			0x00..=0x0F => self.channels[CH_PCM_IN].write8(off, val),
			0x10..=0x1F => self.channels[CH_PCM_OUT].write8(off - NABM_PCM_OUT_BASE, val),
			0x20..=0x2B => self.channels[CH_MIC_IN].write8(off - NABM_MIC_IN_BASE, val),
			0x2C..=0x2F => {
				let sh = (off - NABM_GLOB_CNT) * 8;
				let next = (self.glob_cnt & !(0xFF << sh)) | ((val as u32) << sh);
				self.set_glob_cnt(next);
			}
			0x30..=0x33 => {
				let sh = (off - NABM_GLOB_STA) * 8;
				self.glob_sta_latched &= !(((val as u32) << sh) & GLOB_STA_W1C_MASK);
			}
			NABM_CAS => {
				self.cas = val & 1;
			}
			_ => {}
		}
	}

	pub fn nabm_write16(&mut self, offset: u16, val: u16) {
		let off = offset & 0x3F;
		match off {
			0x00..=0x0E => self.channels[CH_PCM_IN].write16(off, val),
			0x10..=0x1E => self.channels[CH_PCM_OUT].write16(off - NABM_PCM_OUT_BASE, val),
			0x20..=0x2A => self.channels[CH_MIC_IN].write16(off - NABM_MIC_IN_BASE, val),
			0x2C | 0x2E => {
				let sh = (off - NABM_GLOB_CNT) * 8;
				let next = (self.glob_cnt & !(0xFFFF << sh)) | ((val as u32) << sh);
				self.set_glob_cnt(next);
			}
			0x30 | 0x32 => {
				let sh = (off - NABM_GLOB_STA) * 8;
				self.glob_sta_latched &= !(((val as u32) << sh) & GLOB_STA_W1C_MASK);
			}
			NABM_CAS => {
				self.cas = (val as u8) & 1;
			}
			_ => {
				self.nabm_write8(off, val as u8);
				self.nabm_write8(off.wrapping_add(1), (val >> 8) as u8);
			}
		}
	}

	pub fn nabm_write32(&mut self, offset: u16, val: u32) {
		let off = offset & 0x3F;
		match off {
			0x00..=0x0C => self.channels[CH_PCM_IN].write32(off, val),
			0x10..=0x1C => self.channels[CH_PCM_OUT].write32(off - NABM_PCM_OUT_BASE, val),
			0x20..=0x28 => self.channels[CH_MIC_IN].write32(off - NABM_MIC_IN_BASE, val),
			NABM_GLOB_CNT => self.set_glob_cnt(val),
			NABM_GLOB_STA => {
				self.glob_sta_latched &= !(val & GLOB_STA_W1C_MASK);
			}
			NABM_CAS => {
				self.cas = (val as u8) & 1;
			}
			_ => {
				self.nabm_write16(off, val as u16);
				self.nabm_write16(off.wrapping_add(2), (val >> 16) as u16);
			}
		}
	}

	fn set_glob_cnt(&mut self, val: u32) {
		let prev = self.glob_cnt;
		if (val & GLOB_CNT_COLD_RESET_N) == 0 && (prev & GLOB_CNT_COLD_RESET_N) != 0 {
			self.reset();
			return;
		}
		if (val & GLOB_CNT_WARM_RESET) != 0 {
			// Warm reset wakes the codec without wiping mixer settings.
			self.glob_sta_latched |= GLOB_STA_PCR;
			self.glob_cnt = (val & !GLOB_CNT_WARM_RESET) | GLOB_CNT_COLD_RESET_N;
			return;
		}
		self.glob_cnt = val;
	}

	/// Advance PCM Out DMA playback by `frames` 16-bit stereo frames.
	///
	/// Reads interleaved little-endian `[L, R]` `i16` samples from guest physical `ram`
	/// using the 32-entry Buffer Descriptor List at `channels[CH_PCM_OUT].bdbar`, applies
	/// Master and PCM Out mixer gains/mute, appends the resulting stereo samples (`frames * 2`
	/// entries) to `out_pcm`, updates `CIV`, `PICB`, `PIV`, and `SR` (`BCIS`, `LVBCI`,
	/// `CELV`, `DCH`), and returns `true` if the IRQ line (INTA#) should be asserted.
	/// Add zero-alloc sink callback so idle drains skip Vec allocation and aligned mixes write directly.
	pub fn step_playback_sink(&mut self, ram: &[u8], frames: usize, mut sink: impl FnMut(i16, i16)) -> bool {
		let (gain_l, gain_r) = self.playback_gains();
		let ch = &mut self.channels[CH_PCM_OUT];

		if !ch.running() || frames == 0 {
			return self.irq_pending();
		}

		let mut frames_left = frames;
		while frames_left > 0 && ch.running() {
			if !ch.cur_loaded {
				match read_bdl_entry(ram, ch.bdbar, ch.civ) {
					Some(entry) => {
						ch.cur_bdl = entry;
						ch.cur_offset = 0;
						ch.picb = entry.samples;
						ch.piv = (ch.civ + 1) & 0x1F;
						ch.cur_loaded = true;
					}
					None => {
						ch.sr |= SR_DCH | SR_FIFOE;
						break;
					}
				}
			}

			// Handle empty descriptor by completing immediately.
			if ch.picb == 0 {
				Self::complete_pcm_out_buffer(ch, ram);
				continue;
			}

			// Consume 1 stereo frame (2 x 16-bit samples = 4 bytes) when available.
			if ch.picb >= 2 {
				let byte_addr = match ch.cur_bdl.addr.checked_add(ch.cur_offset) {
					Some(a) => a as usize,
					None => {
						ch.sr |= SR_DCH | SR_FIFOE;
						break;
					}
				};
				let (raw_l, raw_r) = if byte_addr + 4 <= ram.len() {
					let l = i16::from_le_bytes([ram[byte_addr], ram[byte_addr + 1]]);
					let r = i16::from_le_bytes([ram[byte_addr + 2], ram[byte_addr + 3]]);
					(l, r)
				} else {
					ch.sr |= SR_FIFOE;
					if ch.cur_bdl.bup() {
						(ch.last_sample[0], ch.last_sample[1])
					} else {
						(0, 0)
					}
				};

				let out_l = ((raw_l as f32) * gain_l).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
				let out_r = ((raw_r as f32) * gain_r).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
				ch.last_sample = [out_l, out_r];
				sink(out_l, out_r);

				ch.cur_offset += 4;
				ch.picb -= 2;
				frames_left -= 1;

				if ch.picb == 0 {
					Self::complete_pcm_out_buffer(ch, ram);
				}
			} else {
				// Odd trailing single sample in descriptor: advance to next descriptor cleanly.
				ch.picb = 0;
				Self::complete_pcm_out_buffer(ch, ram);
			}
		}

		// Pad any remaining requested frames after halt with silence or last sample per BUP.
		if frames_left > 0 {
			let [pad_l, pad_r] = if ch.cur_bdl.bup() { ch.last_sample } else { [0, 0] };
			for _ in 0..frames_left {
				sink(pad_l, pad_r);
			}
		}

		self.irq_pending()
	}

	pub fn step_playback(&mut self, ram: &[u8], frames: usize, out_pcm: &mut Vec<i16>) -> bool {
		self.step_playback_sink(ram, frames, |l, r| {
			out_pcm.push(l);
			out_pcm.push(r);
		})
	}

	/// Full-`Ram` variant of [`Self::step_playback_sink`] so BDL entries and DMA PCM buffers
	/// at `PA >= 128 MiB` (`ChunkedRam` on `wasm32`) play back instead of reading zeros.
	pub fn step_playback_sink_ram(&mut self, ram: &crate::ram::Ram, frames: usize, mut sink: impl FnMut(i16, i16)) -> bool {
		let (gain_l, gain_r) = self.playback_gains();
		let ch = &mut self.channels[CH_PCM_OUT];

		if !ch.running() || frames == 0 {
			return self.irq_pending();
		}

		let mut frames_left = frames;
		while frames_left > 0 && ch.running() {
			if !ch.cur_loaded {
				match read_bdl_entry_ram(ram, ch.bdbar, ch.civ) {
					Some(entry) => {
						ch.cur_bdl = entry;
						ch.cur_offset = 0;
						ch.picb = entry.samples;
						ch.piv = (ch.civ + 1) & 0x1F;
						ch.cur_loaded = true;
					}
					None => {
						ch.sr |= SR_DCH | SR_FIFOE;
						break;
					}
				}
			}

			if ch.picb == 0 {
				Self::complete_pcm_out_buffer_ram(ch, ram);
				continue;
			}

			if ch.picb >= 2 {
				let byte_addr = match ch.cur_bdl.addr.checked_add(ch.cur_offset) {
					Some(a) => a as u64,
					None => {
						ch.sr |= SR_DCH | SR_FIFOE;
						break;
					}
				};
				let mut sample = [0u8; 4];
				let (raw_l, raw_r) = if ram.read_phys(byte_addr, &mut sample) {
					let l = i16::from_le_bytes([sample[0], sample[1]]);
					let r = i16::from_le_bytes([sample[2], sample[3]]);
					(l, r)
				} else {
					ch.sr |= SR_FIFOE;
					if ch.cur_bdl.bup() {
						(ch.last_sample[0], ch.last_sample[1])
					} else {
						(0, 0)
					}
				};

				let out_l = ((raw_l as f32) * gain_l).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
				let out_r = ((raw_r as f32) * gain_r).round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
				ch.last_sample = [out_l, out_r];
				sink(out_l, out_r);

				ch.cur_offset += 4;
				ch.picb -= 2;
				frames_left -= 1;

				if ch.picb == 0 {
					Self::complete_pcm_out_buffer_ram(ch, ram);
				}
			} else {
				ch.picb = 0;
				Self::complete_pcm_out_buffer_ram(ch, ram);
			}
		}

		if frames_left > 0 {
			let [pad_l, pad_r] = if ch.cur_bdl.bup() { ch.last_sample } else { [0, 0] };
			for _ in 0..frames_left {
				sink(pad_l, pad_r);
			}
		}

		self.irq_pending()
	}

	/// Full-`Ram` variant of [`Self::step_playback`].
	pub fn step_playback_ram(&mut self, ram: &crate::ram::Ram, frames: usize, out_pcm: &mut Vec<i16>) -> bool {
		self.step_playback_sink_ram(ram, frames, |l, r| {
			out_pcm.push(l);
			out_pcm.push(r);
		})
	}

	fn complete_pcm_out_buffer(ch: &mut DmaChannel, ram: &[u8]) {
		if ch.cur_bdl.ioc() {
			ch.sr |= SR_BCIS;
		}
		ch.cur_loaded = false;
		ch.cur_offset = 0;

		if ch.civ == ch.lvi {
			ch.sr |= SR_LVBCI | SR_CELV | SR_DCH;
			ch.piv = (ch.civ + 1) & 0x1F;
			return;
		}

		ch.civ = (ch.civ + 1) & 0x1F;
		ch.piv = (ch.civ + 1) & 0x1F;
		if let Some(next) = read_bdl_entry(ram, ch.bdbar, ch.civ) {
			ch.cur_bdl = next;
			ch.picb = next.samples;
			ch.cur_loaded = true;
		}
	}

	fn complete_pcm_out_buffer_ram(ch: &mut DmaChannel, ram: &crate::ram::Ram) {
		if ch.cur_bdl.ioc() {
			ch.sr |= SR_BCIS;
		}
		ch.cur_loaded = false;
		ch.cur_offset = 0;

		if ch.civ == ch.lvi {
			ch.sr |= SR_LVBCI | SR_CELV | SR_DCH;
			ch.piv = (ch.civ + 1) & 0x1F;
			return;
		}

		ch.civ = (ch.civ + 1) & 0x1F;
		ch.piv = (ch.civ + 1) & 0x1F;
		if let Some(next) = read_bdl_entry_ram(ram, ch.bdbar, ch.civ) {
			ch.cur_bdl = next;
			ch.picb = next.samples;
			ch.cur_loaded = true;
		}
	}

	/// Export AC'97 controller state for VDS1 snapshot serialization.
	pub fn export_state(&self) -> serde_json::Value {
		let channels: Vec<serde_json::Value> = self
			.channels
			.iter()
			.map(|ch| {
				serde_json::json!({
					"bdbar": ch.bdbar,
					"civ": ch.civ,
					"lvi": ch.lvi,
					"sr": ch.sr,
					"picb": ch.picb,
					"piv": ch.piv,
					"cr": ch.cr,
					"curOffset": ch.cur_offset,
					"curBdl": {
						"addr": ch.cur_bdl.addr,
						"samples": ch.cur_bdl.samples,
						"flags": ch.cur_bdl.flags,
					},
					"curLoaded": ch.cur_loaded,
					"lastSample": [ch.last_sample[0], ch.last_sample[1]],
				})
			})
			.collect();
		serde_json::json!({
			"nam": self.nam.as_slice(),
			"channels": channels,
			"globCnt": self.glob_cnt,
			"globStaLatched": self.glob_sta_latched,
			"cas": self.cas,
			"namBase": self.nam_base,
			"nabmBase": self.nabm_base,
		})
	}

	/// Restore AC'97 controller state from a VDS1 snapshot JSON object.
	///
	/// Resets to power-on defaults first and keeps defaults for omitted fields,
	/// so old or partial snapshots restore cleanly. `Ac97` owns no live host
	/// audio backend handle, so no stale host handles can survive import.
	pub fn import_state(&mut self, v: &serde_json::Value) {
		let prev_nam_base = self.nam_base;
		let prev_nabm_base = self.nabm_base;
		self.reset();
		self.nam_base = prev_nam_base;
		self.nabm_base = prev_nabm_base;

		if !v.is_object() {
			return;
		}
		if let Some(arr) = v.get("nam").and_then(|x| x.as_array()) {
			for (i, item) in arr.iter().enumerate().take(self.nam.len()) {
				if let Some(val) = item.as_u64() {
					self.nam[i] = val as u16;
				}
			}
		}
		// Keep powerdown ready bits and read-only codec IDs consistent after import.
		let pd = self.nam_raw(NAM_POWERDOWN);
		self.set_nam_raw(NAM_POWERDOWN, pd | NAM_POWERDOWN_READY);
		self.set_nam_raw(NAM_EXT_AUDIO_ID, NAM_EXT_AUDIO_VRA);
		self.set_nam_raw(NAM_VENDOR_ID1, CODEC_VENDOR_ID1);
		self.set_nam_raw(NAM_VENDOR_ID2, CODEC_VENDOR_ID2);

		if let Some(arr) = v.get("channels").and_then(|x| x.as_array()) {
			for (i, item) in arr.iter().enumerate().take(self.channels.len()) {
				let ch = &mut self.channels[i];
				if let Some(x) = item.get("bdbar").and_then(|x| x.as_u64()) {
					ch.bdbar = (x as u32) & !0x7;
				}
				if let Some(x) = item.get("civ").and_then(|x| x.as_u64()) {
					ch.civ = (x as u8) & 0x1F;
				}
				if let Some(x) = item.get("lvi").and_then(|x| x.as_u64()) {
					ch.lvi = (x as u8) & 0x1F;
				}
				if let Some(x) = item.get("sr").and_then(|x| x.as_u64()) {
					ch.sr = x as u16;
				}
				if let Some(x) = item.get("picb").and_then(|x| x.as_u64()) {
					ch.picb = x as u16;
				}
				if let Some(x) = item.get("piv").and_then(|x| x.as_u64()) {
					ch.piv = (x as u8) & 0x1F;
				}
				if let Some(x) = item.get("cr").and_then(|x| x.as_u64()) {
					ch.cr = (x as u8) & (CR_RPBM | CR_LVBIE | CR_FEIE | CR_IOCE);
				}
				if let Some(x) = item.get("curOffset").and_then(|x| x.as_u64()) {
					ch.cur_offset = x as u32;
				}
				if let Some(bdl) = item.get("curBdl").and_then(|x| x.as_object()) {
					if let Some(x) = bdl.get("addr").and_then(|x| x.as_u64()) {
						ch.cur_bdl.addr = x as u32;
					}
					if let Some(x) = bdl.get("samples").and_then(|x| x.as_u64()) {
						ch.cur_bdl.samples = x as u16;
					}
					if let Some(x) = bdl.get("flags").and_then(|x| x.as_u64()) {
						ch.cur_bdl.flags = x as u16;
					}
				}
				if let Some(x) = item.get("curLoaded").and_then(|x| x.as_bool()) {
					ch.cur_loaded = x;
				}
				if let Some(ls) = item.get("lastSample").and_then(|x| x.as_array()) {
					if let Some(l) = ls.first().and_then(|x| x.as_i64()) {
						ch.last_sample[0] = l.clamp(i16::MIN as i64, i16::MAX as i64) as i16;
					}
					if let Some(r) = ls.get(1).and_then(|x| x.as_i64()) {
						ch.last_sample[1] = r.clamp(i16::MIN as i64, i16::MAX as i64) as i16;
					}
				}
			}
		}

		if let Some(x) = v.get("globCnt").and_then(|x| x.as_u64()) {
			self.glob_cnt = x as u32;
		}
		if let Some(x) = v.get("globStaLatched").and_then(|x| x.as_u64()) {
			self.glob_sta_latched = (x as u32) | GLOB_STA_PCR;
		}
		if let Some(x) = v.get("cas").and_then(|x| x.as_u64()) {
			self.cas = (x as u8) & 1;
		}
		if let Some(x) = v.get("namBase").and_then(|x| x.as_u64()) {
			self.nam_base = x as u16;
		}
		if let Some(x) = v.get("nabmBase").and_then(|x| x.as_u64()) {
			self.nabm_base = x as u16;
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn write_bdl(ram: &mut [u8], bdbar: u32, index: usize, addr: u32, samples: u16, flags: u16) {
		let off = bdbar as usize + index * BDL_ENTRY_BYTES;
		ram[off..off + 4].copy_from_slice(&addr.to_le_bytes());
		ram[off + 4..off + 6].copy_from_slice(&samples.to_le_bytes());
		ram[off + 6..off + 8].copy_from_slice(&flags.to_le_bytes());
	}

	fn write_pcm(ram: &mut [u8], addr: u32, samples: &[i16]) {
		let off = addr as usize;
		for (i, s) in samples.iter().enumerate() {
			ram[off + i * 2..off + i * 2 + 2].copy_from_slice(&s.to_le_bytes());
		}
	}

	#[test]
	fn pci_constants_match_ich_ac97() {
		assert_eq!(VENDOR_ID, 0x8086);
		assert_eq!(DEVICE_ID, 0x2415);
		assert_eq!(CLASS_CODE, 0x040100);
		assert_eq!(NAM_IO_SIZE, 256);
		assert_eq!(NABM_IO_SIZE, 64);
		assert_eq!(INT_PIN, 1);
	}

	#[test]
	fn nam_codec_ready_and_reset() {
		let mut dev = Ac97::new();
		// Codec ready bits are always asserted in powerdown status and GLOB_STA.
		assert_eq!(dev.nam_read16(NAM_POWERDOWN) & NAM_POWERDOWN_READY, NAM_POWERDOWN_READY);
		assert_ne!(dev.nabm_read32(NABM_GLOB_STA) & GLOB_STA_PCR, 0);
		assert_eq!(dev.nam_read16(NAM_VENDOR_ID1), CODEC_VENDOR_ID1);
		assert_eq!(dev.nam_read16(NAM_VENDOR_ID2), CODEC_VENDOR_ID2);

		// Writing powerdown clears nothing in the ready nibble.
		dev.nam_write16(NAM_POWERDOWN, 0x3F00);
		assert_eq!(dev.nam_read16(NAM_POWERDOWN), 0x3F0F);

		// Unmute master and PCM out, then reset via NAM_RESET.
		dev.nam_write16(NAM_MASTER_VOL, 0x0000);
		dev.nam_write16(NAM_PCM_OUT_VOL, 0x0000);
		assert_eq!(dev.nam_read16(NAM_MASTER_VOL), 0x0000);

		dev.nam_write16(NAM_RESET, 0x1234);
		assert_eq!(dev.nam_read16(NAM_MASTER_VOL), 0x8000);
		assert_eq!(dev.nam_read16(NAM_PCM_OUT_VOL), 0x8808);
		assert_eq!(dev.front_dac_rate(), DEFAULT_SAMPLE_RATE);
		assert_eq!(dev.adc_rate(), DEFAULT_SAMPLE_RATE);
	}

	#[test]
	fn nam_vra_sample_rate_programming() {
		let mut dev = Ac97::new();
		assert_ne!(dev.nam_read16(NAM_EXT_AUDIO_ID) & NAM_EXT_AUDIO_VRA, 0);
		assert_eq!(dev.front_dac_rate(), 48_000);
		assert_eq!(dev.adc_rate(), 48_000);

		// With VRA disabled, writes to DAC/ADC rate registers are ignored.
		dev.nam_write16(NAM_FRONT_DAC_RATE, 44_100);
		dev.nam_write16(NAM_ADC_RATE, 22_050);
		assert_eq!(dev.front_dac_rate(), 48_000);
		assert_eq!(dev.adc_rate(), 48_000);

		// Enable VRA and program custom rates.
		dev.nam_write16(NAM_EXT_AUDIO_CTRL, NAM_EXT_AUDIO_VRA);
		dev.nam_write16(NAM_FRONT_DAC_RATE, 44_100);
		dev.nam_write16(NAM_ADC_RATE, 22_050);
		assert_eq!(dev.front_dac_rate(), 44_100);
		assert_eq!(dev.adc_rate(), 22_050);

		// Disabling VRA locks rates back to 48000 Hz.
		dev.nam_write16(NAM_EXT_AUDIO_CTRL, 0);
		assert_eq!(dev.front_dac_rate(), 48_000);
		assert_eq!(dev.adc_rate(), 48_000);
	}

	#[test]
	fn nabm_bdl_dma_playback_and_irq() {
		let mut dev = Ac97::new();
		let mut ram = vec![0u8; 64 * 1024];

		// Unmute Master and PCM Out for unity gain.
		dev.nam_write16(NAM_MASTER_VOL, 0x0000);
		dev.nam_write16(NAM_PCM_OUT_VOL, 0x0000);

		let bdbar: u32 = 0x1000;
		let buf0: u32 = 0x2000;
		let buf1: u32 = 0x3000;
		let pcm0: [i16; 4] = [1000, -1000, 2000, -2000]; // 2 stereo frames
		let pcm1: [i16; 4] = [3000, -3000, 4000, -4000]; // 2 stereo frames

		write_pcm(&mut ram, buf0, &pcm0);
		write_pcm(&mut ram, buf1, &pcm1);
		write_bdl(&mut ram, bdbar, 0, buf0, 4, BDL_IOC);
		write_bdl(&mut ram, bdbar, 1, buf1, 4, BDL_IOC);

		// Program PCM Out channel: BDBAR, LVI=1, CR=RPBM|IOCE|LVBIE.
		dev.nabm_write32(NABM_PCM_OUT_BASE + CH_BDBAR, bdbar);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_LVI, 1);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_CR, CR_RPBM | CR_IOCE | CR_LVBIE);

		// Step 1 frame: still inside buffer 0, PICB should drop from 4 to 2.
		let mut out = Vec::new();
		let irq = dev.step_playback(&ram, 1, &mut out);
		assert!(!irq);
		assert_eq!(out, vec![1000, -1000]);
		assert_eq!(dev.nabm_read8(NABM_PCM_OUT_BASE + CH_CIV), 0);
		assert_eq!(dev.nabm_read16(NABM_PCM_OUT_BASE + CH_PICB), 2);
		assert_eq!(dev.nabm_read8(NABM_PCM_OUT_BASE + CH_PIV), 1);

		// Step 1 more frame: completes buffer 0, asserts BCIS + IRQ, advances CIV to 1.
		let irq = dev.step_playback(&ram, 1, &mut out);
		assert!(irq);
		assert_eq!(out, vec![1000, -1000, 2000, -2000]);
		assert_eq!(dev.nabm_read8(NABM_PCM_OUT_BASE + CH_CIV), 1);
		assert_eq!(dev.nabm_read16(NABM_PCM_OUT_BASE + CH_PICB), 4);
		let sr = dev.nabm_read16(NABM_PCM_OUT_BASE + CH_SR);
		assert_ne!(sr & SR_BCIS, 0);
		assert_eq!(sr & SR_LVBCI, 0);
		assert_eq!(sr & SR_DCH, 0);
		assert_ne!(dev.nabm_read32(NABM_GLOB_STA) & GLOB_STA_POINT, 0);

		// Write-1-to-clear BCIS clears IRQ.
		dev.nabm_write16(NABM_PCM_OUT_BASE + CH_SR, SR_BCIS);
		assert!(!dev.irq_pending());
		assert_eq!(dev.nabm_read32(NABM_GLOB_STA) & GLOB_STA_POINT, 0);

		// Step 3 frames: finishes buffer 1 (2 frames), sets LVBCI|CELV|DCH, pads last frame with silence.
		let irq = dev.step_playback(&ram, 3, &mut out);
		assert!(irq);
		assert_eq!(
			out,
			vec![1000, -1000, 2000, -2000, 3000, -3000, 4000, -4000, 0, 0]
		);
		let sr = dev.nabm_read16(NABM_PCM_OUT_BASE + CH_SR);
		assert_ne!(sr & SR_BCIS, 0);
		assert_ne!(sr & SR_LVBCI, 0);
		assert_ne!(sr & SR_CELV, 0);
		assert_ne!(sr & SR_DCH, 0);
		assert_eq!(dev.nabm_read8(NABM_PCM_OUT_BASE + CH_CIV), 1);
		assert_eq!(dev.nabm_read16(NABM_PCM_OUT_BASE + CH_PICB), 0);

		// Clear LVBCI and BCIS via W1C; IRQ deasserts.
		dev.nabm_write16(NABM_PCM_OUT_BASE + CH_SR, SR_LVBCI | SR_BCIS);
		assert!(!dev.irq_pending());
	}

	#[test]
	fn nabm_irq_masked_when_ioce_and_lvbie_clear() {
		let mut dev = Ac97::new();
		let mut ram = vec![0u8; 32 * 1024];
		dev.nam_write16(NAM_MASTER_VOL, 0x0000);
		dev.nam_write16(NAM_PCM_OUT_VOL, 0x0000);

		let bdbar: u32 = 0x1000;
		let buf0: u32 = 0x2000;
		write_pcm(&mut ram, buf0, &[500, -500]);
		write_bdl(&mut ram, bdbar, 0, buf0, 2, BDL_IOC);

		dev.nabm_write32(NABM_PCM_OUT_BASE + CH_BDBAR, bdbar);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_LVI, 0);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_CR, CR_RPBM);

		let mut out = Vec::new();
		let irq = dev.step_playback(&ram, 1, &mut out);
		assert!(!irq);
		let sr = dev.nabm_read16(NABM_PCM_OUT_BASE + CH_SR);
		assert_ne!(sr & (SR_BCIS | SR_LVBCI | SR_DCH), 0);
		assert_eq!(dev.nabm_read32(NABM_GLOB_STA) & GLOB_STA_POINT, 0);
	}

	#[test]
	fn nabm_channel_reset_and_cas() {
		let mut dev = Ac97::new();
		dev.nabm_write32(NABM_PCM_OUT_BASE + CH_BDBAR, 0x4000);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_LVI, 7);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_CR, CR_RPBM | CR_IOCE);
		assert_eq!(dev.nabm_read32(NABM_PCM_OUT_BASE + CH_BDBAR), 0x4000);

		// Reset registers bit clears channel state and sets DCH.
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_CR, CR_RR);
		assert_eq!(dev.nabm_read32(NABM_PCM_OUT_BASE + CH_BDBAR), 0);
		assert_eq!(dev.nabm_read8(NABM_PCM_OUT_BASE + CH_LVI), 0);
		assert_eq!(dev.nabm_read16(NABM_PCM_OUT_BASE + CH_SR), SR_DCH);
		assert_eq!(dev.nabm_read8(NABM_PCM_OUT_BASE + CH_CR), 0);

		// Codec Access Semaphore read-sets bit 0; writing 0 releases it.
		assert_eq!(dev.nabm_read8(NABM_CAS), 0);
		assert_eq!(dev.nabm_read8(NABM_CAS), 1);
		dev.nabm_write8(NABM_CAS, 0);
		assert_eq!(dev.nabm_read8(NABM_CAS), 0);
	}

	#[test]
	fn export_import_round_trip_preserves_state_and_dma() {
		let mut dev = Ac97::new();
		let mut ram = vec![0u8; 64 * 1024];

		dev.nam_base = 0xD000;
		dev.nabm_base = 0xD100;
		dev.nam_write16(NAM_MASTER_VOL, 0x0402);
		dev.nam_write16(NAM_PCM_OUT_VOL, 0x0000);
		dev.nam_write16(NAM_EXT_AUDIO_CTRL, NAM_EXT_AUDIO_VRA);
		dev.nam_write16(NAM_FRONT_DAC_RATE, 44_100);
		dev.nam_write16(NAM_ADC_RATE, 22_050);

		let bdbar: u32 = 0x1000;
		let buf0: u32 = 0x2000;
		let buf1: u32 = 0x3000;
		write_pcm(&mut ram, buf0, &[1000, -1000, 2000, -2000]);
		write_pcm(&mut ram, buf1, &[3000, -3000, 4000, -4000]);
		write_bdl(&mut ram, bdbar, 0, buf0, 4, BDL_IOC | BDL_BUP);
		write_bdl(&mut ram, bdbar, 1, buf1, 4, BDL_IOC);

		dev.nabm_write32(NABM_PCM_OUT_BASE + CH_BDBAR, bdbar);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_LVI, 1);
		dev.nabm_write8(NABM_PCM_OUT_BASE + CH_CR, CR_RPBM | CR_IOCE | CR_LVBIE);
		dev.nabm_write32(NABM_GLOB_CNT, GLOB_CNT_COLD_RESET_N | GLOB_CNT_GIE);
		// Acquire CAS so it becomes 1.
		assert_eq!(dev.nabm_read8(NABM_CAS), 0);

		// Also populate non-default state on PCM In channel.
		dev.nabm_write32(NABM_PCM_IN_BASE + CH_BDBAR, 0x5000);
		dev.nabm_write8(NABM_PCM_IN_BASE + CH_LVI, 3);

		// Step 1 stereo frame so cur_offset, picb, cur_bdl, cur_loaded, last_sample are live.
		let mut before_out = Vec::new();
		assert!(!dev.step_playback(&ram, 1, &mut before_out));

		let json = dev.export_state();
		let mut restored = Ac97::new();
		restored.import_state(&json);

		assert_eq!(restored.nam_base, 0xD000);
		assert_eq!(restored.nabm_base, 0xD100);
		assert_eq!(restored.nam_read16(NAM_MASTER_VOL), 0x0402);
		assert_eq!(restored.nam_read16(NAM_PCM_OUT_VOL), 0x0000);
		assert!(restored.vra_enabled());
		assert_eq!(restored.front_dac_rate(), 44_100);
		assert_eq!(restored.adc_rate(), 22_050);
		assert_eq!(restored.glob_cnt, GLOB_CNT_COLD_RESET_N | GLOB_CNT_GIE);
		assert_eq!(restored.cas, 1);
		assert_eq!(restored.nabm_read32(NABM_PCM_IN_BASE + CH_BDBAR), 0x5000);
		assert_eq!(restored.nabm_read8(NABM_PCM_IN_BASE + CH_LVI), 3);

		let ch = &restored.channels[CH_PCM_OUT];
		assert_eq!(ch.bdbar, bdbar);
		assert_eq!(ch.civ, 0);
		assert_eq!(ch.lvi, 1);
		assert_eq!(ch.picb, 2);
		assert_eq!(ch.piv, 1);
		assert_eq!(ch.cur_offset, 4);
		assert!(ch.cur_loaded);
		assert_eq!(ch.cur_bdl, BdlEntry { addr: buf0, samples: 4, flags: BDL_IOC | BDL_BUP });
		assert_eq!(ch.last_sample, dev.channels[CH_PCM_OUT].last_sample);
		assert!(ch.last_sample[1] < 0);

		// Continue playback on both instances and verify identical output and IRQ assertion.
		let mut cont_orig = Vec::new();
		let mut cont_restored = Vec::new();
		let irq_orig = dev.step_playback(&ram, 2, &mut cont_orig);
		let irq_restored = restored.step_playback(&ram, 2, &mut cont_restored);
		assert_eq!(irq_restored, irq_orig);
		assert!(irq_restored);
		assert_eq!(cont_restored, cont_orig);
		assert_eq!(restored.nabm_read8(NABM_PCM_OUT_BASE + CH_CIV), 1);
		assert_eq!(restored.nabm_read16(NABM_PCM_OUT_BASE + CH_PICB), 2);
		assert_ne!(restored.nabm_read16(NABM_PCM_OUT_BASE + CH_SR) & SR_BCIS, 0);

		// Partial/empty object resets safely while preserving assigned BAR bases.
		restored.import_state(&serde_json::json!({}));
		assert_eq!(restored.nam_base, 0xD000);
		assert_eq!(restored.nabm_base, 0xD100);
		assert_eq!(restored.nam_read16(NAM_MASTER_VOL), 0x8000);
		assert_eq!(restored.front_dac_rate(), DEFAULT_SAMPLE_RATE);
		assert_eq!(restored.nabm_read16(NABM_PCM_OUT_BASE + CH_SR), SR_DCH);
		assert_eq!(restored.cas, 0);
	}
}
