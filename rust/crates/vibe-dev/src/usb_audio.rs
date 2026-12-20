//! Minimal USB Audio Class 1.0 (UAC1) speaker function for UHCI (16-bit stereo PCM, 44.1/48 kHz).
//!
//! Exposes a standard UAC1 AudioControl interface (Input Terminal -> Feature Unit -> Speaker Output
//! Terminal) and an AudioStreaming interface with alt 0 (zero-bandwidth) and alt 1 (isochronous OUT
//! endpoint 0x02, Type I PCM). Windows XP ships `usbaudio.sys` in `sp3.cab` and `wdma_usb.inf` in
//! `C:\WINDOWS\inf\`, so it can enumerate this device without third-party drivers.

use std::collections::VecDeque;

use serde_json::{Value, json};

use crate::snapshot::{flag, num};

pub const UAC1_VENDOR_ID: u16 = 0x0627;
pub const UAC1_PRODUCT_ID: u16 = 0x0003;

pub const UAC1_IF_AC: u8 = 0;
pub const UAC1_IF_AS: u8 = 1;
pub const UAC1_EP_OUT: u8 = 0x02;
pub const UAC1_UNIT_IT: u8 = 1;
pub const UAC1_UNIT_FU: u8 = 2;
pub const UAC1_UNIT_OT: u8 = 3;

pub const UAC1_SAMPLE_RATE_44K: u32 = 44_100;
pub const UAC1_SAMPLE_RATE_48K: u32 = 48_000;
pub const UAC1_DEFAULT_SAMPLE_RATE: u32 = UAC1_SAMPLE_RATE_48K;
pub const UAC1_MAX_PACKET_SIZE: u16 = 192; // 48 samples/ms * 2 ch * 2 bytes

const UAC1_CS_MUTE: u8 = 0x01;
const UAC1_CS_VOLUME: u8 = 0x02;
const UAC1_CS_SAMPLING_FREQ: u8 = 0x01;

const UAC1_REQ_SET_CUR: u8 = 0x01;
const UAC1_REQ_GET_CUR: u8 = 0x81;
const UAC1_REQ_SET_MIN: u8 = 0x02;
const UAC1_REQ_GET_MIN: u8 = 0x82;
const UAC1_REQ_SET_MAX: u8 = 0x03;
const UAC1_REQ_GET_MAX: u8 = 0x83;
const UAC1_REQ_SET_RES: u8 = 0x04;
const UAC1_REQ_GET_RES: u8 = 0x84;

const UAC1_VOL_MIN_DB256: i16 = -64 * 256; // -64 dB
const UAC1_VOL_MAX_DB256: i16 = 0; // 0 dB
const UAC1_VOL_RES_DB256: i16 = 256; // 1 dB step

// Cap buffered host PCM at 1 second of 48 kHz stereo (interleaved i16 samples).
const MAX_PCM_SAMPLES: usize = 48_000 * 2;

const STRING_LANG: [u8; 4] = [4, 0x03, 0x09, 0x04];

pub const UAC1_DEVICE_DESC: [u8; 18] = [
	18,
	0x01, // DEVICE
	0x10, 0x01, // bcdUSB 1.10
	0x00, 0x00, 0x00, // class/subclass/protocol defined on interfaces
	8, // bMaxPacketSize0
	(UAC1_VENDOR_ID & 0xFF) as u8, (UAC1_VENDOR_ID >> 8) as u8,
	(UAC1_PRODUCT_ID & 0xFF) as u8, (UAC1_PRODUCT_ID >> 8) as u8,
	0x00, 0x01, // bcdDevice 1.00
	1, 2, 3, // iManufacturer, iProduct, iSerialNumber
	1, // bNumConfigurations
];

/// UAC1 AudioControl total length: Header(9) + IT(12) + FU(10) + OT(9) = 40 bytes.
pub const UAC1_AC_TOTAL_LEN: usize = 40;
/// Full configuration descriptor length = 113 bytes.
pub const UAC1_CONFIG_TOTAL_LEN: usize = 9 + 9 + UAC1_AC_TOTAL_LEN + 9 + 9 + 7 + 14 + 9 + 7;

pub const UAC1_CONFIG_DESC: [u8; UAC1_CONFIG_TOTAL_LEN] = [
	// Standard Configuration Descriptor (9)
	9, 0x02,
	UAC1_CONFIG_TOTAL_LEN as u8, (UAC1_CONFIG_TOTAL_LEN >> 8) as u8,
	2, // bNumInterfaces (AC=0, AS=1)
	1, // bConfigurationValue
	0, // iConfiguration
	0x80, // bmAttributes: bus-powered
	50, // bMaxPower: 100 mA

	// Interface 0: AudioControl (9)
	9, 0x04,
	UAC1_IF_AC, 0, // bInterfaceNumber, bAlternateSetting
	0, // bNumEndpoints
	0x01, 0x01, 0x00, // AUDIO / AUDIOCONTROL / protocol 0
	0, // iInterface

	// Class-Specific AC Interface Header Descriptor (9)
	9, 0x24, 0x01, // CS_INTERFACE / HEADER
	0x00, 0x01, // bcdADC 1.00
	UAC1_AC_TOTAL_LEN as u8, (UAC1_AC_TOTAL_LEN >> 8) as u8,
	1, // bInCollection
	UAC1_IF_AS, // baInterfaceNr(1)

	// AC Input Terminal Descriptor: USB Streaming (12)
	12, 0x24, 0x02, // CS_INTERFACE / INPUT_TERMINAL
	UAC1_UNIT_IT,
	0x01, 0x01, // wTerminalType: USB Streaming (0x0101)
	0, // bAssocTerminal
	2, // bNrChannels: stereo
	0x03, 0x00, // wChannelConfig: Left Front | Right Front
	0, // iChannelNames
	0, // iTerminal

	// AC Feature Unit Descriptor: Mute + Volume on master channel (10)
	10, 0x24, 0x06, // CS_INTERFACE / FEATURE_UNIT
	UAC1_UNIT_FU,
	UAC1_UNIT_IT, // bSourceID
	1, // bControlSize
	0x03, // bmaControls(0): master Mute | Volume
	0x00, // bmaControls(1): left
	0x00, // bmaControls(2): right
	0, // iFeature

	// AC Output Terminal Descriptor: Speaker (9)
	9, 0x24, 0x03, // CS_INTERFACE / OUTPUT_TERMINAL
	UAC1_UNIT_OT,
	0x01, 0x03, // wTerminalType: Speaker (0x0301)
	0, // bAssocTerminal
	UAC1_UNIT_FU, // bSourceID
	0, // iTerminal

	// Interface 1, Alt 0: AudioStreaming zero-bandwidth (9)
	9, 0x04,
	UAC1_IF_AS, 0, // bInterfaceNumber, bAlternateSetting
	0, // bNumEndpoints
	0x01, 0x02, 0x00, // AUDIO / AUDIOSTREAMING / protocol 0
	0, // iInterface

	// Interface 1, Alt 1: AudioStreaming active (9)
	9, 0x04,
	UAC1_IF_AS, 1, // bInterfaceNumber, bAlternateSetting
	1, // bNumEndpoints
	0x01, 0x02, 0x00, // AUDIO / AUDIOSTREAMING / protocol 0
	0, // iInterface

	// Class-Specific AS Interface Descriptor: AS_GENERAL (7)
	7, 0x24, 0x01, // CS_INTERFACE / AS_GENERAL
	UAC1_UNIT_IT, // bTerminalLink
	1, // bDelay (1 ms)
	0x01, 0x00, // wFormatTag: PCM (0x0001)

	// Class-Specific AS Type I Format Descriptor: 2 ch, 16-bit, 44.1 / 48 kHz (14)
	14, 0x24, 0x02, // CS_INTERFACE / FORMAT_TYPE
	0x01, // FORMAT_TYPE_I
	2, // bNrChannels
	2, // bSubframeSize
	16, // bBitResolution
	2, // bSamFreqType: 2 discrete rates
	0x44, 0xAC, 0x00, // 44100 Hz
	0x80, 0xBB, 0x00, // 48000 Hz

	// Standard AS Isochronous Audio Data Endpoint Descriptor (9)
	9, 0x05,
	UAC1_EP_OUT, // EP 2 OUT
	0x09, // bmAttributes: Isochronous | Adaptive
	(UAC1_MAX_PACKET_SIZE & 0xFF) as u8, (UAC1_MAX_PACKET_SIZE >> 8) as u8,
	1, // bInterval: 1 ms
	0, // bRefresh
	0, // bSynchAddress

	// Class-Specific AS Isochronous Audio Data Endpoint Descriptor (7)
	7, 0x25, 0x01, // CS_ENDPOINT / EP_GENERAL
	0x01, // bmAttributes: Sampling Frequency control
	0, // bLockDelayUnits
	0x00, 0x00, // wLockDelay
];

fn string_desc(text: &str) -> Vec<u8> {
	let mut out = vec![(2 + text.len() * 2) as u8, 0x03];
	for c in text.encode_utf16() {
		out.push(c as u8);
		out.push((c >> 8) as u8);
	}
	out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PendingCtrl {
	None,
	Mute,
	Volume,
	SampleRate,
}

#[derive(Clone, Debug)]
pub struct UsbAudio {
	pub dev_address: u8,
	pub pending_address: i32,
	pub configuration: u8,
	pub alt_setting: u8,
	pub mute: bool,
	pub volume_db256: i16,
	pub sample_rate: u32,
	ctrl_data: Vec<u8>,
	ctrl_offset: usize,
	pending_ctrl: PendingCtrl,
	pcm_samples: VecDeque<i16>,
	pub frames_received: u64,
	pub bytes_received: u64,
	pub dropped_frames: u64,
}

impl Default for UsbAudio {
	fn default() -> Self {
		Self::new()
	}
}

impl UsbAudio {
	pub fn new() -> Self {
		Self {
			dev_address: 0,
			pending_address: -1,
			configuration: 0,
			alt_setting: 0,
			mute: false,
			volume_db256: 0,
			sample_rate: UAC1_DEFAULT_SAMPLE_RATE,
			ctrl_data: Vec::new(),
			ctrl_offset: 0,
			pending_ctrl: PendingCtrl::None,
			pcm_samples: VecDeque::new(),
			frames_received: 0,
			bytes_received: 0,
			dropped_frames: 0,
		}
	}

	pub fn reset(&mut self) {
		self.dev_address = 0;
		self.pending_address = -1;
		self.configuration = 0;
		self.alt_setting = 0;
		self.mute = false;
		self.volume_db256 = 0;
		self.sample_rate = UAC1_DEFAULT_SAMPLE_RATE;
		self.ctrl_data.clear();
		self.ctrl_offset = 0;
		self.pending_ctrl = PendingCtrl::None;
		self.pcm_samples.clear();
		self.frames_received = 0;
		self.bytes_received = 0;
		self.dropped_frames = 0;
	}

	pub fn is_streaming(&self) -> bool {
		self.configuration != 0 && self.alt_setting == 1
	}

	pub fn buffered_samples(&self) -> usize {
		self.pcm_samples.len()
	}

	pub fn buffered_frames(&self) -> usize {
		self.pcm_samples.len() / 2
	}

	pub fn drain_pcm_i16(&mut self, max_samples: usize) -> Vec<i16> {
		let n = max_samples.min(self.pcm_samples.len());
		self.pcm_samples.drain(..n).collect()
	}

	/// Handles an 8-byte SETUP packet on endpoint 0. Returns `false` to stall.
	pub fn setup(&mut self, pkt: &[u8; 8]) -> bool {
		let bm_req_type = pkt[0];
		let req_type = (bm_req_type >> 5) & 3;
		let recipient = bm_req_type & 0x1F;
		let req = pkt[1];
		let w_value = u16::from_le_bytes([pkt[2], pkt[3]]);
		let w_index = u16::from_le_bytes([pkt[4], pkt[5]]);
		let w_length = u16::from_le_bytes([pkt[6], pkt[7]]) as usize;

		self.ctrl_data.clear();
		self.ctrl_offset = 0;
		self.pending_ctrl = PendingCtrl::None;

		let reply = |d: &[u8]| -> Vec<u8> { d[..d.len().min(w_length)].to_vec() };

		match req_type {
			// Standard requests
			0 => match req {
				// GET_STATUS
				0x00 => {
					self.ctrl_data = reply(&[0, 0]);
					true
				}
				// CLEAR_FEATURE / SET_FEATURE
				0x01 | 0x03 => true,
				// SET_ADDRESS
				0x05 => {
					self.pending_address = (w_value & 0x7F) as i32;
					true
				}
				// GET_DESCRIPTOR
				0x06 => {
					let ty = (w_value >> 8) as u8;
					let idx = w_value as u8;
					let src = match ty {
						0x01 => Some(UAC1_DEVICE_DESC.to_vec()),
						0x02 => Some(UAC1_CONFIG_DESC.to_vec()),
						0x03 => match idx {
							0 => Some(STRING_LANG.to_vec()),
							1 => Some(string_desc("vibeDOS")),
							2 => Some(string_desc("vibeDOS USB Audio Speaker")),
							3 => Some(string_desc("44")),
							_ => None,
						},
						_ => None,
					};
					match src {
						Some(s) => {
							self.ctrl_data = reply(&s);
							true
						}
						None => false,
					}
				}
				// GET_CONFIGURATION
				0x08 => {
					self.ctrl_data = reply(&[self.configuration]);
					true
				}
				// SET_CONFIGURATION
				0x09 => {
					self.configuration = w_value as u8;
					if self.configuration == 0 {
						self.alt_setting = 0;
					}
					true
				}
				// GET_INTERFACE
				0x0A => match w_index as u8 {
					UAC1_IF_AC => {
						self.ctrl_data = reply(&[0]);
						true
					}
					UAC1_IF_AS => {
						self.ctrl_data = reply(&[self.alt_setting]);
						true
					}
					_ => false,
				},
				// SET_INTERFACE
				0x0B => match (w_index as u8, w_value as u8) {
					(UAC1_IF_AC, 0) => true,
					(UAC1_IF_AS, alt @ (0 | 1)) => {
						self.alt_setting = alt;
						true
					}
					_ => false,
				},
				_ => false,
			},
			// UAC1 Class-Specific requests
			1 => match recipient {
				// Interface / Feature Unit control
				0x01 => {
					let unit_id = (w_index >> 8) as u8;
					let cs = (w_value >> 8) as u8;
					if unit_id != UAC1_UNIT_FU {
						return false;
					}
					match (req, cs) {
						(UAC1_REQ_GET_CUR, UAC1_CS_MUTE) => {
							self.ctrl_data = reply(&[self.mute as u8]);
							true
						}
						(UAC1_REQ_SET_CUR, UAC1_CS_MUTE) => {
							self.pending_ctrl = PendingCtrl::Mute;
							true
						}
						(UAC1_REQ_GET_CUR, UAC1_CS_VOLUME) => {
							self.ctrl_data = reply(&self.volume_db256.to_le_bytes());
							true
						}
						(UAC1_REQ_GET_MIN, UAC1_CS_VOLUME) => {
							self.ctrl_data = reply(&UAC1_VOL_MIN_DB256.to_le_bytes());
							true
						}
						(UAC1_REQ_GET_MAX, UAC1_CS_VOLUME) => {
							self.ctrl_data = reply(&UAC1_VOL_MAX_DB256.to_le_bytes());
							true
						}
						(UAC1_REQ_GET_RES, UAC1_CS_VOLUME) => {
							self.ctrl_data = reply(&UAC1_VOL_RES_DB256.to_le_bytes());
							true
						}
						(UAC1_REQ_SET_CUR | UAC1_REQ_SET_MIN | UAC1_REQ_SET_MAX | UAC1_REQ_SET_RES, UAC1_CS_VOLUME) => {
							self.pending_ctrl = if req == UAC1_REQ_SET_CUR { PendingCtrl::Volume } else { PendingCtrl::None };
							true
						}
						_ => false,
					}
				}
				// Endpoint control (sampling frequency)
				0x02 => {
					let ep = (w_index & 0xFF) as u8;
					let cs = (w_value >> 8) as u8;
					if ep != UAC1_EP_OUT || cs != UAC1_CS_SAMPLING_FREQ {
						return false;
					}
					let le3 = |hz: u32| [hz as u8, (hz >> 8) as u8, (hz >> 16) as u8];
					match req {
						UAC1_REQ_GET_CUR => {
							self.ctrl_data = reply(&le3(self.sample_rate));
							true
						}
						UAC1_REQ_GET_MIN => {
							self.ctrl_data = reply(&le3(UAC1_SAMPLE_RATE_44K));
							true
						}
						UAC1_REQ_GET_MAX => {
							self.ctrl_data = reply(&le3(UAC1_SAMPLE_RATE_48K));
							true
						}
						UAC1_REQ_GET_RES => {
							self.ctrl_data = reply(&le3(UAC1_SAMPLE_RATE_48K - UAC1_SAMPLE_RATE_44K));
							true
						}
						UAC1_REQ_SET_CUR => {
							self.pending_ctrl = PendingCtrl::SampleRate;
							true
						}
						_ => false,
					}
				}
				_ => false,
			},
			_ => false,
		}
	}

	/// Reads up to `max_len` bytes of the pending control IN stage (or commits SET_ADDRESS).
	pub fn ctrl_in(&mut self, max_len: usize) -> Option<Vec<u8>> {
		if self.pending_address >= 0 && max_len == 0 {
			self.dev_address = self.pending_address as u8;
			self.pending_address = -1;
			return Some(Vec::new());
		}
		let avail = self.ctrl_data.len().saturating_sub(self.ctrl_offset);
		let n = avail.min(max_len);
		let slice = self.ctrl_data[self.ctrl_offset..self.ctrl_offset + n].to_vec();
		self.ctrl_offset += n;
		Some(slice)
	}

	/// Consumes the OUT data stage of a pending UAC1 SET_CUR control transfer.
	pub fn ctrl_out(&mut self, data: &[u8]) {
		match self.pending_ctrl {
			PendingCtrl::None => {}
			PendingCtrl::Mute => {
				if let Some(&b) = data.first() {
					self.mute = b != 0;
				}
			}
			PendingCtrl::Volume => {
				if data.len() >= 2 {
					let raw = i16::from_le_bytes([data[0], data[1]]);
					self.volume_db256 = raw.clamp(UAC1_VOL_MIN_DB256, UAC1_VOL_MAX_DB256);
				}
			}
			PendingCtrl::SampleRate => {
				if data.len() >= 3 {
					let hz = data[0] as u32 | (data[1] as u32) << 8 | (data[2] as u32) << 16;
					self.sample_rate = if hz <= (UAC1_SAMPLE_RATE_44K + UAC1_SAMPLE_RATE_48K) / 2 {
						UAC1_SAMPLE_RATE_44K
					} else {
						UAC1_SAMPLE_RATE_48K
					};
				}
			}
		}
		self.pending_ctrl = PendingCtrl::None;
	}

	/// Consumes one isochronous OUT payload of 16-bit little-endian stereo PCM bytes.
	/// Safely ignores trailing partial bytes and caps the ring buffer at 1 second.
	pub fn consume_iso_out(&mut self, data: &[u8]) {
		self.bytes_received = self.bytes_received.saturating_add(data.len() as u64);
		let usable_bytes = data.len() & !3; // 4 bytes per stereo 16-bit frame
		if usable_bytes == 0 {
			return;
		}
		let frames = usable_bytes / 4;
		self.frames_received = self.frames_received.saturating_add(frames as u64);
		let incoming_samples = frames * 2;
		if self.pcm_samples.len() + incoming_samples > MAX_PCM_SAMPLES {
			let overflow_samples = (self.pcm_samples.len() + incoming_samples) - MAX_PCM_SAMPLES;
			let drop_samples = overflow_samples.min(self.pcm_samples.len()) & !1;
			self.pcm_samples.drain(..drop_samples);
			self.dropped_frames = self.dropped_frames.saturating_add((drop_samples / 2) as u64);
		}
		for chunk in data[..usable_bytes].chunks_exact(2) {
			let sample = i16::from_le_bytes([chunk[0], chunk[1]]);
			let out = if self.mute { 0 } else { sample };
			self.pcm_samples.push_back(out);
		}
	}

	pub fn export(&self) -> Value {
		json!({
			"devAddress": self.dev_address & 0x7F,
			"pendingAddress": self.pending_address,
			"configuration": self.configuration,
			"altSetting": self.alt_setting,
			"mute": self.mute,
			"volumeDb256": self.volume_db256,
			"sampleRate": self.sample_rate,
		})
	}

	pub fn import(&mut self, v: &Value) {
		if !v.is_object() {
			self.reset();
			return;
		}
		let or = |k: &str, d: u64| if v[k].is_null() { d } else { num(v, k) };
		let signed = |k: &str, d: i32| v[k].as_i64().or_else(|| v[k].as_f64().map(|f| f as i64)).map(|x| x as i32).unwrap_or(d);
		self.dev_address = or("devAddress", 0) as u8 & 0x7F;
		self.pending_address = signed("pendingAddress", -1);
		self.configuration = or("configuration", 0) as u8;
		self.alt_setting = or("altSetting", 0).min(1) as u8;
		self.mute = flag(v, "mute");
		self.volume_db256 = (signed("volumeDb256", 0) as i16).clamp(UAC1_VOL_MIN_DB256, UAC1_VOL_MAX_DB256);
		let sr = or("sampleRate", UAC1_DEFAULT_SAMPLE_RATE as u64) as u32;
		self.sample_rate = if sr == UAC1_SAMPLE_RATE_44K { UAC1_SAMPLE_RATE_44K } else { UAC1_SAMPLE_RATE_48K };
		self.ctrl_data.clear();
		self.ctrl_offset = 0;
		self.pending_ctrl = PendingCtrl::None;
		self.pcm_samples.clear();
		self.frames_received = 0;
		self.bytes_received = 0;
		self.dropped_frames = 0;
	}
}
