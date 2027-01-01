//! The USB 1.1 UHCI controller of src/dos/usbTablet.ts (Intel 82371SB PIIX3, 8086:7020, BAR4
//! I/O 0xC200, IRQ 10) with a QEMU-compatible HID absolute tablet on port 1 (0627:0001,
//! coordinates 0-32767) and a HID boot keyboard on port 2 (0627:0002, 8-byte boot report).
//!
//! The controller has no clock of its own: the machine calls `tick` (processFrame) at the same
//! points vibeDos.ts does, and host input (`set_absolute_position`, `inject_usb_key_scancode`)
//! walks a frame at once when the schedule is running, as the TS does.

use serde_json::{Value, json};

use crate::device::{DevCtx, Device, IrqSink, IrqSource, PhysMem};
use crate::snapshot::{flag, num};
use crate::usb_audio::{UAC1_EP_OUT, UsbAudio};

pub const IO_BASE: u16 = 0xC200;
pub const IO_SIZE: u16 = 0x20;
pub const DEFAULT_IRQ: u8 = 10;
pub const TABLET_MAX_COORD: i32 = 32767;
const KEYBOARD_MAX_QUEUE: usize = 64;

const REG_USBCMD: u16 = 0x00;
const REG_USBSTS: u16 = 0x02;
const REG_USBINTR: u16 = 0x04;
const REG_FRNUM: u16 = 0x06;
const REG_FRBASEADD: u16 = 0x08;
const REG_SOFMOD: u16 = 0x0C;
const REG_PORTSC1: u16 = 0x10;
const REG_PORTSC2: u16 = 0x12;
const REG_PORTSC3: u16 = 0x14;

const CMD_RS: u16 = 0x0001;
const CMD_HCRESET: u16 = 0x0002;
const CMD_GRESET: u16 = 0x0004;
const CMD_EGSM: u16 = 0x0008;
const CMD_FGR: u16 = 0x0010;

const STS_USBINT: u16 = 0x0001;
const STS_USBERRINT: u16 = 0x0002;
const STS_RD: u16 = 0x0004;
const STS_HCHALTED: u16 = 0x0020;

const INTR_TIMEOUT: u16 = 0x0001;
const INTR_RESUME: u16 = 0x0002;
const INTR_IOC: u16 = 0x0004;
const INTR_SP: u16 = 0x0008;

const PORT_CCS: u16 = 0x0001;
const PORT_CSC: u16 = 0x0002;
const PORT_PE: u16 = 0x0004;
const PORT_PEC: u16 = 0x0008;
const PORT_LINE_DPLUS: u16 = 0x0010;
const PORT_RD: u16 = 0x0040;
const PORT_ALWAYS_ONE: u16 = 0x0080;
const PORT_PR: u16 = 0x0200;
const PORT_SUSP: u16 = 0x1000;
const PORT_ATTACHED: u16 = PORT_CCS | PORT_CSC | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;

const TD_CRC_TIMEOUT: u32 = 0x0004_0000;
const TD_NAK: u32 = 0x0008_0000;
const TD_STALLED: u32 = 0x0040_0000;
const TD_ACTIVE: u32 = 0x0080_0000;
const TD_IOC: u32 = 0x0100_0000;
const TD_ISO: u32 = 0x0200_0000;
const TD_SPD: u32 = 0x2000_0000;

const PID_SETUP: u32 = 0x2D;
const PID_IN: u32 = 0x69;
const PID_OUT: u32 = 0xE1;

pub const TABLET_HID_REPORT_DESC: [u8; 74] = [
	0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00, 0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75, 0x05, 0x81, 0x01, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x00, 0x26, 0xFF, 0x7F, 0x35, 0x00, 0x46, 0xFF, 0x7F, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02, 0x05, 0x01, 0x09, 0x38, 0x15, 0x81, 0x25, 0x7F, 0x35, 0x00, 0x45, 0x00, 0x75, 0x08, 0x95, 0x01, 0x81, 0x06, 0xC0, 0xC0,
];

pub const TABLET_DEVICE_DESC: [u8; 18] = [18, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x08, 0x27, 0x06, 0x01, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x01];

pub const TABLET_HID_DESC: [u8; 9] = [9, 0x21, 0x00, 0x01, 0x00, 0x01, 0x22, TABLET_HID_REPORT_DESC.len() as u8, 0];

pub const TABLET_CONFIG_DESC: [u8; 34] = [
	9, 0x02, 34, 0, 1, 1, 0, 0xA0, 50, // configuration
	9, 0x04, 0, 0, 1, 0x03, 0x00, 0x00, 0, // interface: subclass 0 keeps Windows off the relative boot mouse path
	9, 0x21, 0x00, 0x01, 0x00, 0x01, 0x22, 74, 0, // HID
	7, 0x05, 0x81, 0x03, 8, 0, 10, // endpoint 1 IN, interrupt, 10 ms
];

pub const KEYBOARD_HID_REPORT_DESC: [u8; 63] = [
	0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x95, 0x01, 0x75, 0x08, 0x81, 0x01, 0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91, 0x02, 0x95, 0x01, 0x75, 0x03, 0x91, 0x01, 0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00, 0xC0,
];

pub const KEYBOARD_DEVICE_DESC: [u8; 18] = [18, 0x01, 0x10, 0x01, 0x00, 0x00, 0x00, 0x08, 0x27, 0x06, 0x02, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x01];

pub const KEYBOARD_HID_DESC: [u8; 9] = [9, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, KEYBOARD_HID_REPORT_DESC.len() as u8, 0];

pub const KEYBOARD_CONFIG_DESC: [u8; 34] = [
	9, 0x02, 34, 0, 1, 1, 0, 0xA0, 50, // configuration
	9, 0x04, 0, 0, 1, 0x03, 0x01, 0x01, 0, // interface: boot keyboard
	9, 0x21, 0x11, 0x01, 0x00, 0x01, 0x22, 63, 0, // HID
	7, 0x05, 0x81, 0x03, 8, 0, 10, // endpoint 1 IN, interrupt, 10 ms
];

const STRING_LANG: [u8; 4] = [4, 0x03, 0x09, 0x04];

fn string_desc(text: &str) -> Vec<u8> {
	let mut out = vec![(2 + text.len() * 2) as u8, 0x03];
	for c in text.encode_utf16() {
		out.push(c as u8);
		out.push((c >> 8) as u8);
	}
	out
}

/// PS/2 set 1 make code to HID usage (page 0x07), plain and 0xE0-extended.
fn ps2_to_hid(code: u8, extended: bool) -> u8 {
	let c = code & 0x7F;
	if extended {
		return match c {
			0x1C => 0x58,
			0x1D => 0xE4,
			0x35 => 0x54,
			0x37 => 0x46,
			0x38 => 0xE6,
			0x46 => 0x48,
			0x47 => 0x4A,
			0x48 => 0x52,
			0x49 => 0x4B,
			0x4B => 0x50,
			0x4D => 0x4F,
			0x4F => 0x4D,
			0x50 => 0x51,
			0x51 => 0x4E,
			0x52 => 0x49,
			0x53 => 0x4C,
			0x5B => 0xE3,
			0x5C => 0xE7,
			0x5D => 0x65,
			_ => 0,
		};
	}
	const NORMAL: [u8; 0x59] = [
		0x00, 0x29, 0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2D, 0x2E, 0x2A, 0x2B, // 00-0F
		0x14, 0x1A, 0x08, 0x15, 0x17, 0x1C, 0x18, 0x0C, 0x12, 0x13, 0x2F, 0x30, 0x28, 0xE0, 0x04, 0x16, // 10-1F
		0x07, 0x09, 0x0A, 0x0B, 0x0D, 0x0E, 0x0F, 0x33, 0x34, 0x35, 0xE1, 0x31, 0x1D, 0x1B, 0x06, 0x19, // 20-2F
		0x05, 0x11, 0x10, 0x36, 0x37, 0x38, 0xE5, 0x55, 0xE2, 0x2C, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0x3E, // 30-3F
		0x3F, 0x40, 0x41, 0x42, 0x43, 0x53, 0x47, 0x5F, 0x60, 0x61, 0x56, 0x5C, 0x5D, 0x5E, 0x57, 0x59, // 40-4F
		0x5A, 0x5B, 0x62, 0x63, 0x46, 0x00, 0x64, 0x44, 0x45, // 50-58
	];
	*NORMAL.get(c as usize).unwrap_or(&0)
}

/// JS Math.round: halves round toward positive infinity.
fn js_round(x: f64) -> f64 {
	let r = x.round();
	if x - r == 0.5 { r + 1.0 } else { r }
}

/// Windows normalizes the HID value to 0-65535 and takes floor(n * size / 65536) as the pixel,
/// so only a value at the pixel's center survives both truncations.
pub fn scale_to_tablet_coord(coord: f64, screen: f64) -> i32 {
	let size = screen.trunc();
	if size <= 1.0 {
		return 0;
	}
	let clamped = js_round(coord).clamp(0.0, size - 1.0);
	js_round(((clamped + 0.5) * TABLET_MAX_COORD as f64) / size).clamp(0.0, TABLET_MAX_COORD as f64) as i32
}

/// Per-port HID function state shared by the tablet and keyboard control pipes.
#[derive(Clone, Debug, Default)]
struct Ctrl {
	data: Vec<u8>,
	offset: usize,
}

pub struct UsbTablet {
	pub irq: u8,
	io_base: u16,
	remapped: bool,

	usb_cmd: u16,
	usb_sts: u16,
	usb_intr: u16,
	fr_num: u16,
	fr_base_add: u32,
	sof_mod: u8,
	port_sc1: u16,
	keyboard_enabled: bool,
	port_sc2: u16,
	audio_enabled: bool,
	port_sc3: u16,
	audio: UsbAudio,

	dev_address: u8,
	pending_address: i32,
	configuration: u8,
	idle_rate: u8,
	protocol: u8,
	ctrl: Ctrl,

	kb_dev_address: u8,
	kb_pending_address: i32,
	kb_configuration: u8,
	kb_idle_rate: u8,
	kb_protocol: u8,
	kb_leds: u8,
	kb_modifiers: u8,
	kb_pressed: Vec<u8>,
	kb_queue: std::collections::VecDeque<[u8; 8]>,
	kb_pending_e0: bool,
	kb_pending_set_report: bool,
	kb_ctrl: Ctrl,

	abs_x: i32,
	abs_y: i32,
	buttons: u8,
	wheel: i32,
	report_pending: bool,
	report_queue: std::collections::VecDeque<(i32, i32, u8, i32)>,
	// a restored position is often not where the guest cursor is (Tiny 7 saved 0, 0 with its
	// cursor at 400, 300), so the first host move after a reset or restore always reports
	resync_pending: bool,
	irq_asserted: bool,
}

impl Default for UsbTablet {
	fn default() -> Self {
		Self::new(IO_BASE, DEFAULT_IRQ)
	}
}

struct TdResult {
	completed: bool,
	link: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UsbTarget {
	Tablet,
	Keyboard,
	Audio,
}

fn rd32(mem: &PhysMem<'_>, a: u64) -> u32 {
	if a > u32::MAX as u64 {
		return 0xFFFF_FFFF;
	}
	mem.r32(a as u32)
}

fn wr32(mem: &mut PhysMem<'_>, a: u64, v: u32) {
	if a <= u32::MAX as u64 {
		mem.w32(a as u32, v);
	}
}

fn copy_out(mem: &mut PhysMem<'_>, buf: u32, src: &[u8]) {
	if !src.is_empty() {
		mem.write(buf, src);
	}
}

impl UsbTablet {
	pub fn new(io_base: u16, irq: u8) -> UsbTablet {
		UsbTablet {
			irq,
			io_base: io_base & 0xFFE0,
			remapped: false,
			usb_cmd: 0,
			usb_sts: STS_HCHALTED,
			usb_intr: 0,
			fr_num: 0,
			fr_base_add: 0,
			sof_mod: 0x40,
			port_sc1: PORT_ATTACHED,
			keyboard_enabled: true,
			port_sc2: PORT_ATTACHED,
			audio_enabled: false,
			port_sc3: PORT_ALWAYS_ONE,
			audio: UsbAudio::new(),
			dev_address: 0,
			pending_address: -1,
			configuration: 0,
			idle_rate: 0,
			protocol: 1,
			ctrl: Ctrl::default(),
			kb_dev_address: 0,
			kb_pending_address: -1,
			kb_configuration: 0,
			kb_idle_rate: 0,
			kb_protocol: 1,
			kb_leds: 0,
			kb_modifiers: 0,
			kb_pressed: Vec::new(),
			kb_queue: Default::default(),
			kb_pending_e0: false,
			kb_pending_set_report: false,
			kb_ctrl: Ctrl::default(),
			abs_x: 0,
			abs_y: 0,
			buttons: 0,
			wheel: 0,
			report_pending: false,
			report_queue: Default::default(),
			resync_pending: true,
			irq_asserted: false,
		}
	}

	pub fn io_base(&self) -> u16 {
		self.io_base
	}

	/// BAR4 moved. Bases under 0x100 would shadow the legacy chipset ports, so they are ignored.
	pub fn relocate_io_base(&mut self, new_base: u16) {
		let aligned = new_base & 0xFFE0;
		if aligned < 0x100 || aligned == self.io_base {
			return;
		}
		self.io_base = aligned;
		self.remapped = true;
	}

	pub fn reset_device(&mut self) {
		self.dev_address = 0;
		self.pending_address = -1;
		self.configuration = 0;
		self.idle_rate = 0;
		self.protocol = 1;
		self.ctrl = Ctrl::default();
		self.report_pending = false;
		self.report_queue.clear();
		self.resync_pending = true;
	}

	#[inline]
	pub fn is_irq_asserted(&self) -> bool {
		self.irq_asserted
	}

	pub fn reset_keyboard_device(&mut self) {
		self.kb_dev_address = 0;
		self.kb_pending_address = -1;
		self.kb_configuration = 0;
		self.kb_idle_rate = 0;
		self.kb_protocol = 1;
		self.kb_leds = 0;
		self.kb_modifiers = 0;
		self.kb_pressed.clear();
		self.kb_queue.clear();
		self.kb_pending_e0 = false;
		self.kb_pending_set_report = false;
		self.kb_ctrl = Ctrl::default();
	}

	fn port2_default(&self) -> u16 {
		if self.keyboard_enabled || self.audio_enabled { PORT_ATTACHED } else { PORT_ALWAYS_ONE }
	}

	fn port3_default(&self) -> u16 {
		if self.audio_enabled && self.keyboard_enabled { PORT_ATTACHED } else { PORT_ALWAYS_ONE }
	}

	/// Returns true when UAC1 audio is bound to PIIX3 root hub port 2 (`REG_PORTSC2`, `0x12`),
	/// which happens when audio is enabled and the USB keyboard is disabled. When both are
	/// enabled, the keyboard keeps port 2 and audio stays on legacy port 3 (`0x14`).
	#[inline]
	pub fn is_audio_on_port2(&self) -> bool {
		self.audio_enabled && !self.keyboard_enabled
	}

	pub fn reset_audio_device(&mut self) {
		self.audio.reset();
	}

	pub fn set_audio_enabled(&mut self, enabled: bool) {
		if enabled == self.audio_enabled {
			return;
		}
		let was_port_susp = if self.keyboard_enabled {
			self.port_sc3 & PORT_SUSP != 0
		} else {
			self.port_sc2 & PORT_SUSP != 0
		};
		self.audio_enabled = enabled;
		self.reset_audio_device();
		if self.keyboard_enabled {
			self.port_sc3 = if enabled { PORT_ATTACHED } else { PORT_CSC | PORT_ALWAYS_ONE };
			if enabled && was_port_susp {
				self.port_sc3 |= PORT_RD;
			}
		} else {
			self.port_sc2 = if enabled { PORT_ATTACHED } else { PORT_CSC | PORT_ALWAYS_ONE };
			if enabled && was_port_susp {
				self.port_sc2 |= PORT_RD;
			}
			self.port_sc3 = PORT_ALWAYS_ONE;
		}
		// Latch Resume Detect on hot-plug attach when the controller is suspended or the
		// target root port was selectively suspended so usbuhci.sys wakes and polls PORT_CSC.
		let host_suspended = self.fr_base_add != 0 && (self.usb_cmd & CMD_EGSM != 0 || self.usb_cmd & CMD_RS == 0);
		if enabled && (was_port_susp || host_suspended) {
			self.usb_sts |= STS_RD;
		}
	}

	#[inline]
	pub fn is_port_suspended(&self, port: u8) -> bool {
		match port {
			1 => self.port_sc1 & PORT_SUSP != 0,
			2 => self.port_sc2 & PORT_SUSP != 0,
			3 => self.port_sc3 & PORT_SUSP != 0,
			_ => false,
		}
	}

	/// Latches Resume Detect on a root port (1..=3) and `USBSTS.RD` without asserting an IRQ.
	pub fn signal_resume_detect(&mut self, port: u8) {
		match port {
			1 => self.port_sc1 |= PORT_RD,
			2 => self.port_sc2 |= PORT_RD,
			3 => self.port_sc3 |= PORT_RD,
			_ => return,
		}
		self.usb_sts |= STS_RD;
	}

	/// Drives the controller's IRQ line to match pending `USBSTS & USBINTR` bits.
	pub fn sync_irq(&mut self, irq: &mut IrqSink) {
		self.update_irq(irq, false);
	}

	pub fn is_audio_enabled(&self) -> bool {
		self.audio_enabled
	}

	pub fn is_audio_configured(&self) -> bool {
		let port_pe = if self.is_audio_on_port2() {
			self.port_sc2 & PORT_PE != 0
		} else {
			self.port_sc3 & PORT_PE != 0
		};
		self.audio_enabled && self.audio.configuration != 0 && port_pe
	}

	pub fn audio(&self) -> &UsbAudio {
		&self.audio
	}

	pub fn audio_mut(&mut self) -> &mut UsbAudio {
		&mut self.audio
	}

	pub fn reset(&mut self) {
		self.usb_cmd = 0;
		self.usb_sts = STS_HCHALTED;
		self.usb_intr = 0;
		self.fr_num = 0;
		self.fr_base_add = 0;
		self.sof_mod = 0x40;
		self.port_sc1 = PORT_ATTACHED;
		self.port_sc2 = self.port2_default();
		self.port_sc3 = self.port3_default();
		self.irq_asserted = false;
		self.reset_device();
		self.reset_keyboard_device();
		self.reset_audio_device();
	}

	pub fn set_keyboard_enabled(&mut self, enabled: bool) {
		if enabled == self.keyboard_enabled {
			return;
		}
		self.keyboard_enabled = enabled;
		self.reset_keyboard_device();
		if self.audio_enabled {
			self.reset_audio_device();
			self.port_sc2 = PORT_ATTACHED;
			self.port_sc3 = if enabled { PORT_ATTACHED } else { PORT_ALWAYS_ONE };
		} else {
			self.port_sc2 = if enabled { PORT_ATTACHED } else { PORT_CSC | PORT_ALWAYS_ONE };
		}
	}

	pub fn is_keyboard_enabled(&self) -> bool {
		self.keyboard_enabled
	}

	pub fn is_keyboard_configured(&self) -> bool {
		self.keyboard_enabled && self.kb_configuration != 0 && self.port_sc2 & PORT_PE != 0
	}

	pub fn is_keyboard_active(&self) -> bool {
		let suspended = self.fr_base_add != 0 && (self.usb_cmd & CMD_EGSM != 0 || self.port_sc2 & PORT_SUSP != 0);
		(self.is_running() || suspended) && self.is_keyboard_configured()
	}

	/// Raises UHCI Resume Detect (`STS_RD` + `PORT_RD`) when host input arrives while the guest
	/// placed the controller in global suspend or suspended the target root port.
	fn wake_from_suspend(&mut self, irq: &mut IrqSink, port: u8) {
		if self.fr_base_add == 0 {
			return;
		}
		let port_suspended = if port == 1 {
			self.port_sc1 & PORT_SUSP != 0
		} else {
			self.port_sc2 & PORT_SUSP != 0
		};
		let host_suspended = self.usb_cmd & CMD_EGSM != 0 || self.usb_cmd & CMD_RS == 0;
		if !port_suspended && !host_suspended {
			return;
		}
		if port == 1 && self.port_sc1 & PORT_SUSP != 0 {
			self.port_sc1 |= PORT_RD;
		} else if port == 2 && self.port_sc2 & PORT_SUSP != 0 {
			self.port_sc2 |= PORT_RD;
		}
		self.usb_sts |= STS_RD;
		self.update_irq(irq, true);
	}

	pub fn keyboard_device_address(&self) -> u8 {
		self.kb_dev_address
	}

	pub fn keyboard_leds(&self) -> u8 {
		self.kb_leds & 0x1F
	}

	pub fn keyboard_report_bytes(&self) -> [u8; 8] {
		let mut out = [0u8; 8];
		out[0] = self.kb_modifiers;
		if self.kb_pressed.len() > 6 {
			// boot keyboard rule: more than six keys fill every slot with ErrorRollOver
			out[2..].fill(0x01);
		} else {
			out[2..2 + self.kb_pressed.len()].copy_from_slice(&self.kb_pressed);
		}
		out
	}

	/// A PS/2 set 1 scancode byte from the host keyboard (0xE0 prefixes as separate bytes).
	pub fn inject_usb_key_scancode(&mut self, ctx: &mut DevCtx, scancode: u8, extended: bool) {
		if !self.keyboard_enabled {
			return;
		}
		if !extended && scancode == 0xE0 {
			self.kb_pending_e0 = true;
			return;
		}
		let ext = extended || self.kb_pending_e0;
		self.kb_pending_e0 = false;
		if scancode == 0xE1 {
			return;
		}
		let brk = scancode & 0x80 != 0;
		let usage = ps2_to_hid(scancode, ext);
		if usage == 0 {
			return;
		}
		let mut changed = false;
		if (0xE0..=0xE7).contains(&usage) {
			let bit = 1u8 << (usage - 0xE0);
			let next = if brk { self.kb_modifiers & !bit } else { self.kb_modifiers | bit };
			if next != self.kb_modifiers {
				self.kb_modifiers = next;
				changed = true;
			}
		} else if brk {
			if let Some(i) = self.kb_pressed.iter().position(|&k| k == usage) {
				self.kb_pressed.remove(i);
				changed = true;
			}
		} else if !self.kb_pressed.contains(&usage) {
			self.kb_pressed.push(usage);
			changed = true;
		}
		if changed {
			if self.kb_queue.len() >= KEYBOARD_MAX_QUEUE {
				self.kb_queue.pop_front();
			}
			let r = self.keyboard_report_bytes();
			self.kb_queue.push_back(r);
			if self.is_running() && self.fr_base_add != 0 && self.port_sc2 & PORT_SUSP == 0 {
				// Windows usbuhci.sys schedules the keyboard interrupt IN endpoint every 8 frames;
				// walk up to 8 frames so the report lands in the active TD immediately.
				for _ in 0..8 {
					self.process_frame(ctx);
					if self.kb_queue.is_empty() {
						break;
					}
				}
			} else if self.is_keyboard_configured() {
				self.wake_from_suspend(ctx.irq, 2);
			}
		}
	}

	pub fn is_running(&self) -> bool {
		self.usb_cmd & CMD_RS != 0 && self.usb_cmd & CMD_EGSM == 0
	}

	pub fn is_configured(&self) -> bool {
		self.configuration != 0 && self.port_sc1 & PORT_PE != 0
	}

	/// The guest enumerated and configured the tablet and the schedule runs (or is suspended).
	pub fn is_active(&self) -> bool {
		let suspended = self.fr_base_add != 0 && (self.usb_cmd & CMD_EGSM != 0 || self.port_sc1 & PORT_SUSP != 0);
		(self.is_running() || suspended) && self.is_configured()
	}

	pub fn device_address(&self) -> u8 {
		self.dev_address
	}

	pub fn is_report_pending(&self) -> bool {
		self.report_pending
	}

	/// True when UHCI has queued HID/audio/control work that needs 1 ms SOF frame pacing.
	pub fn has_pending_work(&self) -> bool {
		// Exclude resync_pending: import() sets it true unconditionally and only
		// set_absolute_position() clears it, never process_frame(), which kept every
		// restored NT 6.x snapshot clamped at budget_max=99,999.
		self.report_pending
			|| !self.kb_queue.is_empty()
			|| self.irq_asserted
			|| self.pending_address >= 0
			|| self.kb_pending_address >= 0
			|| self.kb_pending_set_report
			|| (self.audio_enabled && self.audio.buffered_samples() > 0)
	}

	pub fn abs_coords(&self) -> (i32, i32) {
		(self.abs_x, self.abs_y)
	}

	/// Triggers a USB port connect-status-change on port 1 so the guest UHCI driver
	/// re-enumerates the HID absolute tablet cleanly.
	pub fn reconnect_tablet(&mut self) {
		self.reset_device();
		self.port_sc1 = PORT_ATTACHED;
	}

	pub fn report_bytes(&self) -> [u8; 6] {
		[self.buttons & 7, self.abs_x as u8, (self.abs_x >> 8) as u8, self.abs_y as u8, (self.abs_y >> 8) as u8, self.wheel as u8]
	}

	/// Host pointer at (x, y) on a screen of the given size, buttons bit 0 left, 1 right, 2 middle.
	pub fn set_absolute_position(&mut self, ctx: &mut DevCtx, x: f64, y: f64, screen_w: f64, screen_h: f64, buttons: u8, wheel: f64) {
		let nx = scale_to_tablet_coord(x, screen_w);
		let ny = scale_to_tablet_coord(y, screen_h);
		let btn = buttons & 7;
		let wh = wheel.trunc().clamp(-127.0, 127.0) as i32;
		let (prev_x, prev_y, prev_btn) = self
			.report_queue
			.back()
			.map(|&(qx, qy, qb, _)| (qx, qy, qb))
			.unwrap_or((self.abs_x, self.abs_y, self.buttons));
		let changed = self.resync_pending || nx != prev_x || ny != prev_y || btn != prev_btn || wh != 0;
		self.resync_pending = false;
		if !changed {
			return;
		}
		let was_pending = self.report_pending;
		if !self.report_pending {
			self.abs_x = nx;
			self.abs_y = ny;
			self.buttons = btn;
			self.wheel = wh;
			self.report_pending = true;
		} else if self.report_queue.is_empty() && btn == self.buttons && wh == 0 {
			self.abs_x = nx;
			self.abs_y = ny;
		} else if let Some(tail) = self.report_queue.back_mut().filter(|t| t.2 == btn && wh == 0 && t.3 == 0) {
			tail.0 = nx;
			tail.1 = ny;
		} else {
			if self.report_queue.len() >= 32 {
				// Preserve button-down edges when the queue is full: evict oldest pure motion,
				// then wheel-only, then non-button-down before falling back to pop_front.
				let mut prev = self.buttons;
				let mut motion_idx = None;
				let mut wheel_idx = None;
				let mut non_down_idx = None;
				for (i, &(_, _, b, w)) in self.report_queue.iter().enumerate() {
					if b == prev {
						if w == 0 && motion_idx.is_none() {
							motion_idx = Some(i);
							break;
						}
						if wheel_idx.is_none() {
							wheel_idx = Some(i);
						}
					} else if b & !prev == 0 && non_down_idx.is_none() {
						non_down_idx = Some(i);
					}
					prev = b;
				}
				if let Some(i) = motion_idx.or(wheel_idx) {
					self.report_queue.remove(i);
				} else if btn == prev {
					// Do not evict a button edge for an incoming wheel-only report.
					return;
				} else if let Some(i) = non_down_idx {
					self.report_queue.remove(i);
				} else {
					self.report_queue.pop_front();
				}
			}
			self.report_queue.push_back((nx, ny, btn, wh));
		}
		if self.is_running() && self.fr_base_add != 0 && self.port_sc1 & PORT_SUSP == 0 {
			// Windows usbuhci.sys schedules the 10 ms interrupt IN endpoint every 8 frames;
			// walk up to 8 frames on an idle->pending transition or button edge so clicks are
			// never delayed behind a queued motion report.
			if !was_pending || btn != prev_btn {
				for _ in 0..8 {
					self.process_frame(ctx);
					if !self.report_pending {
						break;
					}
				}
			}
		} else if self.is_configured() {
			self.wake_from_suspend(ctx.irq, 1);
		}
	}

	fn update_irq(&mut self, irq: &mut IrqSink, reassert: bool) {
		let mut want = self.usb_sts & STS_USBINT != 0 && self.usb_intr & (INTR_IOC | INTR_SP) != 0;
		want |= self.usb_sts & STS_USBERRINT != 0 && self.usb_intr & INTR_TIMEOUT != 0;
		want |= self.usb_sts & STS_RD != 0 && self.usb_intr & INTR_RESUME != 0;
		if want {
			if reassert || !self.irq_asserted {
				self.irq_asserted = true;
				irq.raise_from(IrqSource::Uhci, self.irq);
			}
		} else if self.irq_asserted {
			self.irq_asserted = false;
			irq.lower_from(IrqSource::Uhci, self.irq);
		}
	}

	/// Decodes an 8-byte SETUP packet into the reply staged on the control pipe; false stalls.
	fn setup(&mut self, mem: &PhysMem<'_>, buf: u32, keyboard: bool) -> bool {
		let mut pkt = [0u8; 8];
		mem.read(buf, &mut pkt);
		let req_type = (pkt[0] >> 5) & 3;
		let req = pkt[1];
		let w_value = pkt[2] as u16 | (pkt[3] as u16) << 8;
		let w_length = (pkt[6] as usize) | (pkt[7] as usize) << 8;
		if keyboard {
			self.kb_ctrl = Ctrl::default();
			self.kb_pending_set_report = false;
		} else {
			self.ctrl = Ctrl::default();
		}
		let reply = |d: &[u8]| -> Vec<u8> { d[..d.len().min(w_length)].to_vec() };
		let mut out: Option<Vec<u8>> = None;
		let ok = match req_type {
			0 => match req {
				0x00 => {
					out = Some(reply(&[0, 0]));
					true
				}
				0x01 | 0x03 | 0x0B => true,
				0x05 => {
					if keyboard {
						self.kb_pending_address = (w_value & 0x7F) as i32;
					} else {
						self.pending_address = (w_value & 0x7F) as i32;
					}
					true
				}
				0x06 => {
					let ty = (w_value >> 8) as u8;
					let idx = w_value as u8;
					let src: Option<Vec<u8>> = match (ty, keyboard) {
						(0x01, false) => Some(TABLET_DEVICE_DESC.to_vec()),
						(0x01, true) => Some(KEYBOARD_DEVICE_DESC.to_vec()),
						(0x02, false) => Some(TABLET_CONFIG_DESC.to_vec()),
						(0x02, true) => Some(KEYBOARD_CONFIG_DESC.to_vec()),
						(0x03, _) => match idx {
							0 => Some(STRING_LANG.to_vec()),
							1 => Some(string_desc("vibeDOS")),
							2 => Some(string_desc(if keyboard { "vibeDOS USB Keyboard" } else { "QEMU USB Tablet" })),
							3 => Some(string_desc(if keyboard { "43" } else { "42" })),
							_ => None,
						},
						(0x21, false) => Some(TABLET_HID_DESC.to_vec()),
						(0x21, true) => Some(KEYBOARD_HID_DESC.to_vec()),
						(0x22, false) => Some(TABLET_HID_REPORT_DESC.to_vec()),
						(0x22, true) => Some(KEYBOARD_HID_REPORT_DESC.to_vec()),
						_ => None,
					};
					match src {
						Some(s) => {
							out = Some(reply(&s));
							true
						}
						None => false,
					}
				}
				0x08 => {
					out = Some(reply(&[if keyboard { self.kb_configuration } else { self.configuration }]));
					true
				}
				0x09 => {
					if keyboard {
						self.kb_configuration = w_value as u8;
					} else {
						self.configuration = w_value as u8;
						if self.configuration != 0 {
							self.report_pending = true;
						}
					}
					true
				}
				0x0A => {
					out = Some(reply(&[0]));
					true
				}
				_ => false,
			},
			1 => match req {
				0x01 => {
					out = Some(if keyboard { reply(&self.keyboard_report_bytes()) } else { reply(&self.report_bytes()) });
					true
				}
				0x02 => {
					out = Some(reply(&[if keyboard { self.kb_idle_rate } else { self.idle_rate }]));
					true
				}
				0x03 => {
					out = Some(reply(&[if keyboard { self.kb_protocol } else { self.protocol }]));
					true
				}
				0x09 => {
					// the keyboard's LED output report follows in the OUT data stage
					if keyboard {
						self.kb_pending_set_report = true;
					}
					true
				}
				0x0A => {
					if keyboard {
						self.kb_idle_rate = (w_value >> 8) as u8;
					} else {
						self.idle_rate = (w_value >> 8) as u8;
					}
					true
				}
				0x0B => {
					if keyboard {
						self.kb_protocol = w_value as u8;
					} else {
						self.protocol = w_value as u8;
					}
					true
				}
				_ => false,
			},
			_ => false,
		};
		if let Some(d) = out {
			if keyboard {
				self.kb_ctrl.data = d;
			} else {
				self.ctrl.data = d;
			}
		}
		ok
	}

	fn execute_td(&mut self, mem: &mut PhysMem<'_>, td: u64) -> TdResult {
		let link = rd32(mem, td);
		let ctrl = rd32(mem, td + 4);
		if ctrl & TD_ACTIVE == 0 {
			return TdResult { completed: true, link };
		}
		let token = rd32(mem, td + 8);
		let buf = rd32(mem, td + 12);
		let pid = token & 0xFF;
		let dev = ((token >> 8) & 0x7F) as u8;
		let endpt = (token >> 15) & 0x0F;
		let raw_max = (token >> 21) & 0x7FF;
		let max_len = if raw_max == 0x7FF { 0 } else { raw_max as usize + 1 };

		let p1 = self.port_sc1 & PORT_PE != 0;
		let p2_kb = self.keyboard_enabled && self.port_sc2 & PORT_PE != 0;
		let p_audio = if self.is_audio_on_port2() {
			self.port_sc2 & PORT_PE != 0
		} else {
			self.audio_enabled && self.port_sc3 & PORT_PE != 0
		};
		let target = if p1 && dev == self.dev_address {
			UsbTarget::Tablet
		} else if p2_kb && dev == self.kb_dev_address {
			UsbTarget::Keyboard
		} else if p_audio && dev == self.audio.dev_address {
			UsbTarget::Audio
		} else {
			// nobody answers: CRC/timeout error
			wr32(mem, td + 4, (ctrl & !(TD_ACTIVE | 0x7FF)) | TD_CRC_TIMEOUT | 0x7FF);
			self.usb_sts |= STS_USBERRINT;
			if ctrl & TD_IOC != 0 {
				self.usb_sts |= STS_USBINT;
			}
			return TdResult { completed: true, link };
		};

		let mut act = 0usize;
		let mut stalled = false;
		let mut nak = false;
		if target == UsbTarget::Audio {
			if endpt == 0 {
				if pid == PID_SETUP {
					let mut pkt = [0u8; 8];
					mem.read(buf, &mut pkt);
					if self.audio.setup(&pkt) {
						act = 8.min(max_len);
					} else {
						stalled = true;
					}
				} else if pid == PID_IN {
					if let Some(data) = self.audio.ctrl_in(max_len) {
						if !data.is_empty() {
							copy_out(mem, buf, &data);
						}
						act = data.len();
					} else {
						stalled = true;
					}
				} else if pid == PID_OUT {
					if max_len > 0 {
						let mut data = vec![0u8; max_len];
						mem.read(buf, &mut data);
						self.audio.ctrl_out(&data);
					}
					act = max_len;
				} else {
					stalled = true;
				}
			} else if endpt == UAC1_EP_OUT as u32 && pid == PID_OUT {
				// Isochronous OUT never NAKs; consume the frame even if not in alt 1 so TDs retire cleanly.
				if max_len > 0 && self.audio.is_streaming() {
					let mut pcm = vec![0u8; max_len];
					mem.read(buf, &mut pcm);
					self.audio.consume_iso_out(&pcm);
				}
				act = max_len;
			} else {
				stalled = true;
			}
		} else {
			let keyboard = target == UsbTarget::Keyboard;
			if endpt == 0 {
				if pid == PID_SETUP {
					if self.setup(mem, buf, keyboard) {
						act = 8.min(max_len);
					} else {
						stalled = true;
					}
				} else if pid == PID_IN {
					let pending = if keyboard { self.kb_pending_address } else { self.pending_address };
					if pending >= 0 && max_len == 0 {
						// status stage of SET_ADDRESS
						if keyboard {
							self.kb_dev_address = pending as u8;
							self.kb_pending_address = -1;
						} else {
							self.dev_address = pending as u8;
							self.pending_address = -1;
						}
					} else {
						let c = if keyboard { &mut self.kb_ctrl } else { &mut self.ctrl };
						let avail = c.data.len().saturating_sub(c.offset);
						let n = avail.min(max_len);
						if n > 0 {
							copy_out(mem, buf, &c.data[c.offset..c.offset + n]);
						}
						c.offset += n;
						act = n;
					}
				} else if pid == PID_OUT {
					if keyboard && self.kb_pending_set_report && max_len > 0 {
						self.kb_leds = mem.r8(buf) & 0x1F;
						self.kb_pending_set_report = false;
					}
					act = max_len;
				} else {
					stalled = true;
				}
			} else if endpt == 1 && pid == PID_IN {
				if keyboard {
					if self.kb_configuration == 0 || self.kb_queue.is_empty() {
						nak = true;
					} else {
						let r = self.kb_queue.pop_front().unwrap();
						let n = r.len().min(max_len);
						copy_out(mem, buf, &r[..n]);
						act = n;
					}
				} else if self.configuration == 0 || !self.report_pending {
					nak = true;
				} else {
					let r = self.report_bytes();
					let n = r.len().min(max_len);
					copy_out(mem, buf, &r[..n]);
					self.wheel = 0;
					if let Some((nx, ny, nb, nw)) = self.report_queue.pop_front() {
						self.abs_x = nx;
						self.abs_y = ny;
						self.buttons = nb;
						self.wheel = nw;
						self.report_pending = true;
					} else {
						self.report_pending = false;
					}
					act = n;
				}
			} else {
				stalled = true;
			}
		}

		if nak && ctrl & TD_ISO == 0 {
			if ctrl & TD_NAK == 0 {
				wr32(mem, td + 4, ctrl | TD_NAK);
			}
			return TdResult { completed: false, link };
		}
		let enc = if act > 0 { ((act - 1) & 0x7FF) as u32 } else { 0x7FF };
		let mut next = (ctrl & !(TD_ACTIVE | TD_NAK | 0x7FF)) | enc;
		if stalled && ctrl & TD_ISO == 0 {
			next |= TD_STALLED;
			self.usb_sts |= STS_USBERRINT;
		}
		wr32(mem, td + 4, next);
		let short = pid == PID_IN && act < max_len && ctrl & TD_SPD != 0;
		if ctrl & TD_IOC != 0 || short {
			self.usb_sts |= STS_USBINT;
		}
		TdResult { completed: true, link }
	}

	/// Walks the frame list entry for FRNUM (one 1 ms frame) and advances FRNUM.
	pub fn process_frame(&mut self, ctx: &mut DevCtx) {
		if !self.is_running() || self.fr_base_add == 0 {
			return;
		}
		let mem = &mut ctx.mem;
		let idx = (self.fr_num & 0x3FF) as u64;
		let mut ptr = rd32(mem, self.fr_base_add as u64 + idx * 4);
		let mut steps = 0;
		while ptr & 1 == 0 && steps < 256 {
			steps += 1;
			let addr = (ptr & 0xFFFF_FFF0) as u64;
			if ptr & 2 != 0 {
				let horiz = rd32(mem, addr);
				let mut qh_addr = addr;
				let mut elem = rd32(mem, qh_addr + 4);
				let mut qh_steps = 0;
				while elem & 1 == 0 && qh_steps < 64 {
					qh_steps += 1;
					if elem & 2 != 0 {
						qh_addr = (elem & 0xFFFF_FFF0) as u64;
						elem = rd32(mem, qh_addr + 4);
						continue;
					}
					let r = self.execute_td(mem, (elem & 0xFFFF_FFF0) as u64);
					if !r.completed {
						break;
					}
					elem = r.link;
					wr32(mem, qh_addr + 4, elem);
				}
				ptr = horiz;
			} else {
				ptr = self.execute_td(mem, addr).link;
			}
		}
		self.fr_num = (self.fr_num + 1) & 0x7FF;
		// Re-assert IRQ when any interrupt status bit remains pending so level-triggered
		// IOAPIC never deadlocks after remote_irr prevented delivery before LAPIC EOI.
		let pending_irq_sts = (self.usb_sts & (STS_USBINT | STS_USBERRINT | STS_RD)) != 0;
		self.update_irq(ctx.irq, pending_irq_sts);
	}

	fn reg_offset(&self, port: u16) -> u16 {
		port.wrapping_sub(self.io_base) & 0x1F
	}

	pub fn in8(&mut self, port: u16) -> u8 {
		let off = self.reg_offset(port);
		if off == REG_SOFMOD {
			return self.sof_mod;
		}
		let w = self.in16(port & !1);
		if off & 1 == 0 { w as u8 } else { (w >> 8) as u8 }
	}

	/// Byte writes go through a 16-bit read-modify-write, as in the TS (so a byte write to
	/// USBSTS writes back the other byte's set bits and clears them too).
	pub fn out8(&mut self, irq: &mut IrqSink, port: u16, v: u8) {
		let off = self.reg_offset(port);
		if off == REG_SOFMOD {
			self.sof_mod = v;
			return;
		}
		let aligned = port & !1;
		let cur = self.in16(aligned);
		let next = if off & 1 == 0 { (cur & 0xFF00) | v as u16 } else { (cur & 0x00FF) | (v as u16) << 8 };
		self.out16(irq, aligned, next);
	}

	pub fn in16(&mut self, port: u16) -> u16 {
		match self.reg_offset(port) {
			REG_USBCMD => self.usb_cmd,
			REG_USBSTS => self.usb_sts,
			REG_USBINTR => self.usb_intr,
			REG_FRNUM => self.fr_num & 0x7FF,
			REG_FRBASEADD => self.fr_base_add as u16,
			0x0A => (self.fr_base_add >> 16) as u16,
			REG_SOFMOD => self.sof_mod as u16,
			REG_PORTSC1 => self.port_sc1 | PORT_ALWAYS_ONE,
			REG_PORTSC2 => self.port_sc2 | PORT_ALWAYS_ONE,
			REG_PORTSC3 if self.audio_enabled && self.keyboard_enabled => self.port_sc3 | PORT_ALWAYS_ONE,
			_ => 0xFFFF,
		}
	}

	/// PORTSC write: CSC/PEC are write-one-to-clear, PE/PR/SUSP read-write, and the falling
	/// edge of PR resets the attached function to address 0. Returns the new value and whether
	/// the reset edge happened.
	fn port_write(cur: u16, v: u16) -> (u16, bool) {
		let prev_reset = cur & PORT_PR != 0;
		let next_reset = v & PORT_PR != 0;
		let mut next = cur & !(v & (PORT_CSC | PORT_PEC));
		let prev_pe = next & PORT_PE != 0;
		let want_pe = v & PORT_PE != 0 && !next_reset;
		if want_pe {
			next |= PORT_PE;
		} else {
			next &= !PORT_PE;
		}
		if prev_pe != want_pe {
			next |= PORT_PEC;
		}
		if next_reset {
			next |= PORT_PR;
			next &= !PORT_PE;
		} else {
			next &= !PORT_PR;
		}
		if v & PORT_SUSP != 0 {
			next |= PORT_SUSP;
		} else {
			next &= !(PORT_SUSP | PORT_RD);
		}
		(next | PORT_CCS | PORT_LINE_DPLUS | PORT_ALWAYS_ONE, prev_reset && !next_reset)
	}

	pub fn out16(&mut self, irq: &mut IrqSink, port: u16, v: u16) {
		match self.reg_offset(port) {
			REG_USBCMD => {
				if v & CMD_HCRESET != 0 {
					let was_asserted = self.irq_asserted;
					self.reset();
					if was_asserted {
						irq.lower_from(IrqSource::Uhci, self.irq);
					}
					return;
				}
				if v & CMD_GRESET != 0 {
					self.reset_device();
					self.reset_keyboard_device();
					self.reset_audio_device();
					self.port_sc1 = PORT_ATTACHED;
					self.port_sc2 = self.port2_default();
					self.port_sc3 = self.port3_default();
				}
				self.usb_cmd = v & !CMD_HCRESET;
				if self.usb_cmd & CMD_RS != 0 && self.usb_cmd & CMD_EGSM == 0 {
					self.usb_sts &= !STS_HCHALTED;
				} else {
					self.usb_sts |= STS_HCHALTED;
				}
				if self.usb_cmd & CMD_FGR != 0 {
					self.usb_sts |= STS_RD;
					self.update_irq(irq, false);
				}
			}
			REG_USBSTS => {
				self.usb_sts &= !(v & 0x1F);
				self.update_irq(irq, false);
			}
			REG_USBINTR => {
				self.usb_intr = v & 0x0F;
				self.update_irq(irq, false);
			}
			REG_FRNUM => self.fr_num = v & 0x7FF,
			REG_FRBASEADD => self.fr_base_add = (self.fr_base_add & 0xFFFF_0000) | (v as u32 & 0xF000),
			0x0A => self.fr_base_add = (self.fr_base_add & 0x0000_F000) | (v as u32) << 16,
			REG_SOFMOD => self.sof_mod = v as u8,
			REG_PORTSC1 => {
				let (next, edge) = Self::port_write(self.port_sc1, v);
				if edge {
					self.reset_device();
				}
				self.port_sc1 = next;
			}
			REG_PORTSC2 => {
				if self.is_audio_on_port2() {
					let (next, edge) = Self::port_write(self.port_sc2, v);
					if edge {
						self.reset_audio_device();
					}
					self.port_sc2 = next;
				} else if !self.keyboard_enabled {
					// nothing attached on port 2: only the change bits clear
					self.port_sc2 = (self.port_sc2 & !(v & (PORT_CSC | PORT_PEC))) | PORT_ALWAYS_ONE;
					return;
				} else {
					let (next, edge) = Self::port_write(self.port_sc2, v);
					if edge {
						self.reset_keyboard_device();
					}
					self.port_sc2 = next;
				}
			}
			REG_PORTSC3 => {
				if !(self.audio_enabled && self.keyboard_enabled) {
					return;
				}
				let (next, edge) = Self::port_write(self.port_sc3, v);
				if edge {
					self.reset_audio_device();
				}
				self.port_sc3 = next;
			}
			_ => {}
		}
	}

	pub fn in32(&mut self, port: u16) -> u32 {
		if self.reg_offset(port) == REG_FRBASEADD {
			return self.fr_base_add;
		}
		self.in16(port) as u32 | (self.in16(port.wrapping_add(2)) as u32) << 16
	}

	pub fn out32(&mut self, irq: &mut IrqSink, port: u16, v: u32) {
		if self.reg_offset(port) == REG_FRBASEADD {
			self.fr_base_add = v & 0xFFFF_F000;
			return;
		}
		self.out16(irq, port, v as u16);
		self.out16(irq, port.wrapping_add(2), (v >> 16) as u16);
	}

	pub fn export(&self) -> Value {
		let mut obj = json!({
			"ioBase": self.io_base,
			"usbCmd": self.usb_cmd,
			"usbSts": self.usb_sts,
			"usbIntr": self.usb_intr,
			"frNum": self.fr_num & 0x7FF,
			"frBaseAdd": self.fr_base_add,
			"sofMod": self.sof_mod,
			"portSc1": self.port_sc1,
			"devAddress": self.dev_address & 0x7F,
			"pendingAddress": self.pending_address,
			"configuration": self.configuration,
			"idleRate": self.idle_rate,
			"protocol": self.protocol,
			"absX": self.abs_x & 0x7FFF,
			"absY": self.abs_y & 0x7FFF,
			"buttons": self.buttons & 7,
			"wheel": self.wheel,
			"reportPending": self.report_pending,
			"keyboardEnabled": self.keyboard_enabled,
			"portSc2": self.port_sc2,
			"kbDevAddress": self.kb_dev_address & 0x7F,
			"kbPendingAddress": self.kb_pending_address,
			"kbConfiguration": self.kb_configuration,
			"kbIdleRate": self.kb_idle_rate,
			"kbProtocol": self.kb_protocol,
			"kbLeds": self.kb_leds & 0x1F,
			"kbModifiers": self.kb_modifiers,
			"kbPressedKeys": self.kb_pressed,
			"kbReportQueue": self.kb_queue.iter().map(|r| r.to_vec()).collect::<Vec<_>>(),
		});
		if self.audio_enabled {
			obj["audioEnabled"] = json!(true);
			obj["portSc3"] = json!(self.port_sc3);
			obj["audio"] = self.audio.export();
		}
		obj
	}

	/// importState: missing fields take the TS defaults, null resets the controller.
	pub fn import(&mut self, v: &Value) {
		if !v.is_object() {
			self.reset();
			return;
		}
		let or = |k: &str, d: u64| if v[k].is_null() { d } else { num(v, k) };
		let target = or("ioBase", IO_BASE as u64) as u16 & 0xFFE0;
		if target >= 0x100 && target != self.io_base {
			self.io_base = target;
			self.remapped = true;
		}
		self.usb_cmd = or("usbCmd", 0) as u16;
		self.usb_sts = or("usbSts", STS_HCHALTED as u64) as u16;
		self.usb_intr = or("usbIntr", 0) as u16;
		self.fr_num = or("frNum", 0) as u16 & 0x7FF;
		self.fr_base_add = or("frBaseAdd", 0) as u32;
		self.sof_mod = or("sofMod", 0x40) as u8;
		self.port_sc1 = or("portSc1", PORT_ATTACHED as u64) as u16;
		self.dev_address = or("devAddress", 0) as u8 & 0x7F;
		let signed = |k: &str| v[k].as_i64().or_else(|| v[k].as_f64().map(|f| f as i64)).map(|x| x as i32).unwrap_or(-1);
		self.pending_address = signed("pendingAddress");
		self.configuration = or("configuration", 0) as u8;
		self.idle_rate = or("idleRate", 0) as u8;
		self.protocol = or("protocol", 1) as u8;
		self.abs_x = or("absX", 0) as i32 & 0x7FFF;
		self.abs_y = or("absY", 0) as i32 & 0x7FFF;
		self.buttons = or("buttons", 0) as u8 & 7;
		self.wheel = v["wheel"].as_i64().unwrap_or(0) as i32;
		self.report_pending = flag(v, "reportPending");
		self.resync_pending = true;
		self.ctrl = Ctrl::default();
		self.keyboard_enabled = v["keyboardEnabled"].as_bool().unwrap_or(true);
		self.audio_enabled = flag(v, "audioEnabled");
		self.port_sc2 = or("portSc2", self.port2_default() as u64) as u16;
		self.kb_dev_address = or("kbDevAddress", 0) as u8 & 0x7F;
		self.kb_pending_address = signed("kbPendingAddress");
		self.kb_configuration = or("kbConfiguration", 0) as u8;
		self.kb_idle_rate = or("kbIdleRate", 0) as u8;
		self.kb_protocol = or("kbProtocol", 1) as u8;
		self.kb_leds = or("kbLeds", 0) as u8 & 0x1F;
		self.kb_modifiers = or("kbModifiers", 0) as u8;
		self.kb_pressed = v["kbPressedKeys"].as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default();
		self.kb_queue.clear();
		if let Some(a) = v["kbReportQueue"].as_array() {
			for r in a.iter().skip(a.len().saturating_sub(KEYBOARD_MAX_QUEUE)) {
				let mut buf = [0u8; 8];
				if let Some(b) = r.as_array() {
					for (d, s) in buf.iter_mut().zip(b) {
						*d = s.as_u64().unwrap_or(0) as u8;
					}
				}
				self.kb_queue.push_back(buf);
			}
		}
		self.kb_pending_e0 = false;
		self.kb_pending_set_report = false;
		self.kb_ctrl = Ctrl::default();
		self.port_sc3 = or("portSc3", self.port3_default() as u64) as u16;
		self.audio.import(&v["audio"]);
		self.irq_asserted = false;
	}
}

impl Device for UsbTablet {
	fn name(&self) -> &'static str {
		"usbTablet"
	}

	fn ports(&self) -> Vec<(u16, u16)> {
		if self.io_base == 0 { Vec::new() } else { vec![(self.io_base, self.io_base + IO_SIZE - 1)] }
	}

	fn port_in(&mut self, _ctx: &mut DevCtx, port: u16, size: u8) -> Option<u32> {
		Some(match size {
			1 => self.in8(port) as u32,
			2 => self.in16(port) as u32,
			_ => self.in32(port),
		})
	}

	fn port_out(&mut self, ctx: &mut DevCtx, port: u16, size: u8, value: u32) -> bool {
		match size {
			1 => self.out8(ctx.irq, port, value as u8),
			2 => self.out16(ctx.irq, port, value as u16),
			_ => self.out32(ctx.irq, port, value),
		}
		true
	}

	/// processFrame, which vibeDos.ts runs once per run slice and per PIT interrupt.
	fn tick(&mut self, ctx: &mut DevCtx) {
		if self.is_running() {
			self.process_frame(ctx);
		}
	}

	fn export_state(&self) -> Value {
		self.export()
	}

	fn import_state(&mut self, v: &Value) {
		self.import(v);
	}

	fn take_remap(&mut self) -> bool {
		std::mem::take(&mut self.remapped)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::device::PhysMem;

	fn write_u32(ram: &mut [u8], addr: usize, val: u32) {
		ram[addr..addr + 4].copy_from_slice(&val.to_le_bytes());
	}

	fn read_u32(ram: &[u8], addr: usize) -> u32 {
		u32::from_le_bytes(ram[addr..addr + 4].try_into().unwrap())
	}

	fn setup_uhci_tablet_in_ram(ram: &mut [u8], tab: &mut UsbTablet, irq: &mut IrqSink, td_slot: usize) -> (usize, usize) {
		let frbase = 0x1000usize;
		let qh = 0x2000usize;
		let td = 0x2100usize;
		let buf = 0x2200usize;
		// Terminate all 1024 frame list entries except td_slot.
		for i in 0..1024 {
			write_u32(ram, frbase + i * 4, 1);
		}
		write_u32(ram, frbase + td_slot * 4, (qh as u32) | 2);
		// QH: horiz = terminate, elem = td
		write_u32(ram, qh, 1);
		write_u32(ram, qh + 4, td as u32);
		// TD: interrupt IN on dev 1, ep 1, max_len = 8 (encoded 7), ACTIVE | IOC | SPD
		write_u32(ram, td, 1);
		write_u32(ram, td + 4, TD_ACTIVE | TD_IOC | TD_SPD | 0x7FF);
		let token = PID_IN | (1 << 8) | (1 << 15) | (7 << 21);
		write_u32(ram, td + 8, token);
		write_u32(ram, td + 12, buf as u32);

		// Configure UHCI registers + tablet at dev_address = 1, configuration = 1.
		tab.out32(irq, IO_BASE + REG_FRBASEADD, frbase as u32);
		tab.out16(irq, IO_BASE + REG_USBINTR, INTR_IOC | INTR_SP | INTR_TIMEOUT);
		tab.out16(irq, IO_BASE + REG_PORTSC1, PORT_PE | PORT_CSC);
		tab.out16(irq, IO_BASE + REG_USBCMD, CMD_RS);
		tab.dev_address = 1;
		tab.configuration = 1;
		tab.resync_pending = false;
		(td, buf)
	}

	#[test]
	fn tablet_scaling_matches_windows_mouhid_win32k_exact() {
		for size in [640u32, 800, 1024, 1280, 1366, 1920] {
			for x in 0..size {
				let hid = scale_to_tablet_coord(x as f64, size as f64) as u32;
				assert!(hid <= TABLET_MAX_COORD as u32);
				// Windows mouhid.sys normalizes 0..32767 -> 0..65535, win32k computes (n * size) >> 16.
				let mou = (hid * 65535) / 32767;
				let px = (mou * size) >> 16;
				assert_eq!(px, x, "off-by-one at size={size} x={x} hid={hid} mou={mou} px={px}");
			}
		}
	}

	#[test]
	fn tablet_hid_report_descriptor_matches_absolute_mouse() {
		assert_eq!(TABLET_HID_REPORT_DESC.len(), 74);
		assert_eq!(&TABLET_HID_REPORT_DESC[0..6], &[0x05, 0x01, 0x09, 0x02, 0xA1, 0x01]);
		// Logical max 32767 (0x7FFF) for X/Y and Input (Data, Var, Abs) = 0x81, 0x02
		assert_eq!(&TABLET_HID_REPORT_DESC[40..43], &[0x26, 0xFF, 0x7F]);
		assert_eq!(&TABLET_HID_REPORT_DESC[52..54], &[0x81, 0x02]);
		// Wheel: Usage 0x38, Logical Min -127, Max 127, Input (Data, Var, Rel) = 0x81, 0x06
		assert_eq!(&TABLET_HID_REPORT_DESC[56..62], &[0x09, 0x38, 0x15, 0x81, 0x25, 0x7F]);
		assert_eq!(&TABLET_HID_REPORT_DESC[70..72], &[0x81, 0x06]);
		// Interface descriptor must use subclass 0, protocol 0 (non-boot) so Windows parses HID report desc.
		assert_eq!(TABLET_CONFIG_DESC[14..17], [0x03, 0x00, 0x00]);
	}

	#[test]
	fn tablet_control_pipe_enumeration_and_hid_requests() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		// GET_DESCRIPTOR(HID_REPORT = 0x22)
		ram[0x400..0x408].copy_from_slice(&[0x81, 0x06, 0x00, 0x22, 0x00, 0x00, 74, 0x00]);
		assert!(tab.setup(&PhysMem { ram: &mut ram }, 0x400, false));
		assert_eq!(tab.ctrl.data.as_slice(), &TABLET_HID_REPORT_DESC);

		// SET_IDLE (rate = 5)
		ram[0x400..0x408].copy_from_slice(&[0x21, 0x0A, 0x00, 0x05, 0x00, 0x00, 0x00, 0x00]);
		assert!(tab.setup(&PhysMem { ram: &mut ram }, 0x400, false));
		assert_eq!(tab.idle_rate, 5);

		// SET_CONFIGURATION(1)
		ram[0x400..0x408].copy_from_slice(&[0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
		assert!(tab.setup(&PhysMem { ram: &mut ram }, 0x400, false));
		assert_eq!(tab.configuration, 1);
		assert!(tab.is_report_pending());

		// GET_REPORT
		ram[0x400..0x408].copy_from_slice(&[0xA1, 0x01, 0x00, 0x01, 0x00, 0x00, 6, 0x00]);
		assert!(tab.setup(&PhysMem { ram: &mut ram }, 0x400, false));
		assert_eq!(tab.ctrl.data.len(), 6);
	}

	#[test]
	fn tablet_interrupt_in_delivers_within_8_frame_schedule_and_encodes_wheel() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		// Put the interrupt IN TD 6 frames ahead (matching Windows usbuhci.sys 8-frame schedule).
		let (td, buf) = setup_uhci_tablet_in_ram(&mut ram, &mut tab, &mut irq, 6);
		assert!(tab.is_active());

		// When no report is pending, executing the TD at slot 6 NAKs and leaves TD_ACTIVE set.
		tab.fr_num = 6;
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		let ctrl_nak = read_u32(&ram, td + 4);
		assert_ne!(ctrl_nak & TD_ACTIVE, 0);
		assert_ne!(ctrl_nak & TD_NAK, 0);

		// Reset fr_num to 0 (6 frames before slot 6) and send an absolute move + wheel.
		tab.fr_num = 0;
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.set_absolute_position(&mut ctx, 512.0, 384.0, 1024.0, 768.0, 0x01, -2.0);
		}
		assert!(!tab.is_report_pending());
		let ctrl_done = read_u32(&ram, td + 4);
		assert_eq!(ctrl_done & TD_ACTIVE, 0);
		assert_eq!(ctrl_done & TD_NAK, 0);
		assert_eq!(ctrl_done & 0x7FF, 5); // 6 bytes transferred -> ActLen = 5
		assert_ne!(tab.usb_sts & STS_USBINT, 0);

		let expected_x = scale_to_tablet_coord(512.0, 1024.0) as u16;
		let expected_y = scale_to_tablet_coord(384.0, 768.0) as u16;
		assert_eq!(ram[buf], 0x01);
		assert_eq!(u16::from_le_bytes([ram[buf + 1], ram[buf + 2]]), expected_x);
		assert_eq!(u16::from_le_bytes([ram[buf + 3], ram[buf + 4]]), expected_y);
		assert_eq!(ram[buf + 5] as i8, -2);
		assert_eq!(tab.wheel, 0);
	}

	#[test]
	fn tablet_skips_frame_walk_when_pending_and_preserves_button_edges_at_cap() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		// Wire an empty frame list so report_pending stays true.
		let fl = 0x1000usize;
		for i in 0..1024 {
			ram[fl + i * 4..fl + i * 4 + 4].copy_from_slice(&1u32.to_le_bytes());
		}
		tab.usb_cmd = CMD_RS;
		tab.fr_base_add = fl as u32;
		tab.fr_num = 0;
		tab.port_sc1 = PORT_CCS | PORT_PE | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;
		tab.configuration = 1;
		tab.report_pending = true;

		let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
		// Push button down, button up, then 40 wheel-only reports.
		tab.set_absolute_position(&mut ctx, 100.0, 100.0, 1024.0, 768.0, 1, 0.0);
		tab.set_absolute_position(&mut ctx, 100.0, 100.0, 1024.0, 768.0, 0, 0.0);
		for i in 0..40 {
			tab.set_absolute_position(&mut ctx, 100.0 + i as f64, 100.0, 1024.0, 768.0, 0, -1.0);
		}
		assert_eq!(tab.fr_num, 16, "only the 2 button edges should walk up to 8 UHCI frames each");
		assert_eq!(tab.report_queue.len(), 32);
		assert_eq!(tab.report_queue[0].2, 1, "button-down edge must be preserved");
		assert_eq!(tab.report_queue[1].2, 0, "button-up edge must be preserved");
	}

	#[test]
	fn tablet_reconnect_triggers_port_csc_and_resets_address() {
		let mut tab = UsbTablet::default();
		tab.dev_address = 2;
		tab.configuration = 1;
		tab.port_sc1 = PORT_CCS | PORT_PE | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;
		tab.reconnect_tablet();
		assert_eq!(tab.dev_address, 0);
		assert_eq!(tab.configuration, 0);
		assert_ne!(tab.port_sc1 & PORT_CSC, 0);
		assert_eq!(tab.port_sc1 & PORT_PE, 0);
	}

	#[test]
	fn usb_keyboard_delivers_within_8_frame_schedule() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();

		// Wire an 8-frame interrupt IN TD at slot 6 for the keyboard device at address 2.
		let fl = 0x1000usize;
		let qh = 0x2000usize;
		let td = 0x3000usize;
		let buf = 0x4000usize;
		for i in 0..1024 {
			ram[fl + i * 4..fl + i * 4 + 4].copy_from_slice(&1u32.to_le_bytes());
		}
		ram[fl + 6 * 4..fl + 6 * 4 + 4].copy_from_slice(&((qh as u32) | 2).to_le_bytes());
		ram[qh..qh + 4].copy_from_slice(&1u32.to_le_bytes());
		ram[qh + 4..qh + 8].copy_from_slice(&(td as u32).to_le_bytes());
		ram[td..td + 4].copy_from_slice(&1u32.to_le_bytes());
		ram[td + 4..td + 8].copy_from_slice(&(TD_ACTIVE | TD_IOC).to_le_bytes());
		let token = (7u32 << 21) | (1u32 << 15) | (2u32 << 8) | (PID_IN as u32);
		ram[td + 8..td + 12].copy_from_slice(&token.to_le_bytes());
		ram[td + 12..td + 16].copy_from_slice(&(buf as u32).to_le_bytes());

		tab.usb_cmd = CMD_RS;
		tab.usb_sts = 0;
		tab.usb_intr = INTR_IOC;
		tab.fr_base_add = fl as u32;
		tab.fr_num = 0;
		tab.port_sc2 = PORT_CCS | PORT_PE | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;
		tab.kb_dev_address = 2;
		tab.kb_configuration = 1;
		assert!(tab.is_keyboard_active());

		// Inject 'a' make scancode (0x1E -> HID 0x04) from frame 0; slot 6 is reached immediately.
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.inject_usb_key_scancode(&mut ctx, 0x1E, false);
		}
		assert!(tab.kb_queue.is_empty());
		assert_eq!(read_u32(&ram, td + 4) & TD_ACTIVE, 0);
		assert_eq!(read_u32(&ram, td + 4) & 0x7FF, 7);
		assert_eq!(ram[buf..buf + 8], [0, 0, 0x04, 0, 0, 0, 0, 0]);
		assert_ne!(tab.usb_sts & STS_USBINT, 0);
	}

	#[test]
	fn tablet_and_keyboard_signal_remote_wakeup_when_suspended() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		setup_uhci_tablet_in_ram(&mut ram, &mut tab, &mut irq, 0);

		// Enable keyboard on port 2 as well.
		tab.port_sc2 = PORT_CCS | PORT_PE | PORT_SUSP | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;
		tab.kb_dev_address = 2;
		tab.kb_configuration = 1;

		// Guest puts controller in Global Suspend + Port 1 suspend with INTR_RESUME enabled.
		tab.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_IOC | INTR_RESUME);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC1, PORT_PE | PORT_SUSP);
		tab.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_EGSM);
		assert!(!tab.is_running());
		assert!(tab.is_active(), "configured tablet in UHCI suspend must stay active for wakeup");
		assert!(tab.is_keyboard_active(), "configured keyboard in UHCI suspend must stay active for wakeup");

		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.set_absolute_position(&mut ctx, 100.0, 200.0, 1024.0, 768.0, 1, 0.0);
		}
		assert_ne!(tab.usb_sts & STS_RD, 0);
		assert_ne!(tab.port_sc1 & PORT_RD, 0);
		assert!(tab.is_report_pending());
		assert!(irq.events.iter().any(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));

		// Clear status/port RD and test keyboard wakeup on port 2.
		tab.out16(&mut irq, IO_BASE + REG_USBSTS, STS_RD);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC2, PORT_PE | PORT_SUSP);
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.inject_usb_key_scancode(&mut ctx, 0x1E, false);
		}
		assert_ne!(tab.usb_sts & STS_RD, 0);
		assert_ne!(tab.port_sc2 & PORT_RD, 0);
		assert!(!tab.kb_queue.is_empty());
		assert!(irq.events.iter().any(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));
	}

	#[test]
	fn per_port_selective_suspend_triggers_resume_detect_while_controller_runs() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		setup_uhci_tablet_in_ram(&mut ram, &mut tab, &mut irq, 0);

		tab.port_sc2 = PORT_CCS | PORT_PE | PORT_SUSP | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;
		tab.kb_dev_address = 2;
		tab.kb_configuration = 1;
		tab.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_IOC | INTR_RESUME);
		assert!(tab.is_running());

		// Port 2 is selectively suspended while controller stays running: keyboard input must raise RD.
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.inject_usb_key_scancode(&mut ctx, 0x1E, false);
		}
		assert_ne!(tab.usb_sts & STS_RD, 0);
		assert_ne!(tab.port_sc2 & PORT_RD, 0);
		assert_eq!(tab.kb_queue.len(), 1);
		assert!(irq.events.iter().any(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));

		// Clear RD, unsuspend port 2, selectively suspend port 1: tablet move must raise RD.
		tab.out16(&mut irq, IO_BASE + REG_USBSTS, STS_RD);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC2, PORT_PE);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC1, PORT_PE | PORT_SUSP);
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.set_absolute_position(&mut ctx, 120.0, 240.0, 1024.0, 768.0, 1, 0.0);
		}
		assert_ne!(tab.usb_sts & STS_RD, 0);
		assert_ne!(tab.port_sc1 & PORT_RD, 0);
		assert!(tab.is_report_pending());
		assert!(irq.events.iter().any(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));
	}

	#[test]
	fn usb_audio_uac1_enumeration_controls_and_iso_out_td() {
		use crate::usb_audio::{
			UAC1_AC_TOTAL_LEN, UAC1_CONFIG_DESC, UAC1_CONFIG_TOTAL_LEN, UAC1_DEVICE_DESC,
			UAC1_EP_OUT, UAC1_SAMPLE_RATE_44K, UAC1_SAMPLE_RATE_48K, UAC1_UNIT_FU,
		};

		// Verify config descriptor wTotalLength and AC header wTotalLength match exact byte slices.
		assert_eq!(u16::from_le_bytes([UAC1_CONFIG_DESC[2], UAC1_CONFIG_DESC[3]]) as usize, UAC1_CONFIG_TOTAL_LEN);
		assert_eq!(u16::from_le_bytes([UAC1_CONFIG_DESC[23], UAC1_CONFIG_DESC[24]]) as usize, UAC1_AC_TOTAL_LEN);
		assert_eq!(UAC1_DEVICE_DESC[4..7], [0x00, 0x00, 0x00]); // interface-defined class

		let mut tab = UsbTablet::default();
		let mut irq = IrqSink::default();
		// Disabled by default so existing UHCI 2-port behavior is untouched.
		assert!(!tab.is_audio_enabled());
		assert_eq!(tab.in16(IO_BASE + REG_PORTSC3), 0xFFFF);

		tab.set_audio_enabled(true);
		assert_ne!(tab.in16(IO_BASE + REG_PORTSC3) & PORT_CCS, 0);
		assert_ne!(tab.in16(IO_BASE + REG_PORTSC3) & PORT_CSC, 0);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC3, PORT_PE | PORT_CSC);
		assert_ne!(tab.port_sc3 & PORT_PE, 0);

		let mut ram = vec![0u8; 0x10000];
		let fl = 0x1000usize;
		let td = 0x2000usize;
		let buf = 0x3000usize;
		for i in 0..1024 {
			write_u32(&mut ram, fl + i * 4, 1);
		}
		tab.out32(&mut irq, IO_BASE + REG_FRBASEADD, fl as u32);
		tab.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_IOC | INTR_TIMEOUT);
		tab.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_RS);

		// Helper to execute one SETUP/IN/OUT TD through UHCI directly on frame 0.
		let run_td = |tab: &mut UsbTablet, ram: &mut [u8], irq: &mut IrqSink, pid: u32, dev: u8, ep: u32, max_len: usize, iso: bool| -> u32 {
			tab.fr_num = 0;
			write_u32(ram, fl, td as u32);
			write_u32(ram, td, 1);
			let ctrl = TD_ACTIVE | TD_IOC | if iso { TD_ISO } else { 0 } | 0x7FF;
			write_u32(ram, td + 4, ctrl);
			let enc_len = if max_len == 0 { 0x7FF } else { (max_len - 1) as u32 };
			let token = pid | ((dev as u32) << 8) | (ep << 15) | (enc_len << 21);
			write_u32(ram, td + 8, token);
			write_u32(ram, td + 12, buf as u32);
			let mut ctx = DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
			read_u32(ram, td + 4)
		};

		// Keep tablet at addr 1, keyboard at addr 2 so audio can be enumerated at addr 0 -> 3.
		tab.dev_address = 1;
		tab.kb_dev_address = 2;

		// 1. GET_DESCRIPTOR(DEVICE) at addr 0
		ram[buf..buf + 8].copy_from_slice(&[0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 18, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 0, 0, 8, false) & TD_STALLED, 0);
		let st = run_td(&mut tab, &mut ram, &mut irq, PID_IN, 0, 0, 18, false);
		assert_eq!(st & TD_ACTIVE, 0);
		assert_eq!(st & 0x7FF, 17);
		assert_eq!(&ram[buf..buf + 18], &UAC1_DEVICE_DESC);

		// 2. GET_DESCRIPTOR(CONFIGURATION) full 113 bytes
		ram[buf..buf + 8].copy_from_slice(&[0x80, 0x06, 0x00, 0x02, 0x00, 0x00, UAC1_CONFIG_TOTAL_LEN as u8, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 0, 0, 8, false) & TD_STALLED, 0);
		let st = run_td(&mut tab, &mut ram, &mut irq, PID_IN, 0, 0, UAC1_CONFIG_TOTAL_LEN, false);
		assert_eq!(st & 0x7FF, (UAC1_CONFIG_TOTAL_LEN - 1) as u32);
		assert_eq!(&ram[buf..buf + UAC1_CONFIG_TOTAL_LEN], &UAC1_CONFIG_DESC);

		// 3. SET_ADDRESS(3) + status stage
		ram[buf..buf + 8].copy_from_slice(&[0x00, 0x05, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 0, 0, 8, false) & TD_STALLED, 0);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_IN, 0, 0, 0, false) & TD_STALLED, 0);
		assert_eq!(tab.audio().dev_address, 3);

		// 4. SET_CONFIGURATION(1) + SET_INTERFACE(if=1, alt=1) + GET_INTERFACE(if=1)
		ram[buf..buf + 8].copy_from_slice(&[0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 3, 0, 8, false) & TD_STALLED, 0);
		assert!(tab.is_audio_configured());
		assert!(!tab.audio().is_streaming());

		ram[buf..buf + 8].copy_from_slice(&[0x01, 0x0B, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 3, 0, 8, false) & TD_STALLED, 0);
		assert!(tab.audio().is_streaming());

		ram[buf..buf + 8].copy_from_slice(&[0x81, 0x0A, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 3, 0, 8, false) & TD_STALLED, 0);
		let st = run_td(&mut tab, &mut ram, &mut irq, PID_IN, 3, 0, 1, false);
		assert_eq!(st & 0x7FF, 0);
		assert_eq!(ram[buf], 1);

		// 5. UAC1 Feature Unit controls: Volume GET_MIN/MAX/RES/SET_CUR and Mute SET_CUR
		ram[buf..buf + 8].copy_from_slice(&[0xA1, 0x82, 0x00, 0x02, 0x00, UAC1_UNIT_FU, 0x02, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 3, 0, 8, false) & TD_STALLED, 0);
		run_td(&mut tab, &mut ram, &mut irq, PID_IN, 3, 0, 2, false);
		assert_eq!(i16::from_le_bytes([ram[buf], ram[buf + 1]]), -64 * 256);

		ram[buf..buf + 8].copy_from_slice(&[0x21, 0x01, 0x00, 0x02, 0x00, UAC1_UNIT_FU, 0x02, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 3, 0, 8, false) & TD_STALLED, 0);
		ram[buf..buf + 2].copy_from_slice(&(-12i16 * 256).to_le_bytes());
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_OUT, 3, 0, 2, false) & TD_STALLED, 0);
		assert_eq!(tab.audio().volume_db256, -12 * 256);

		// 6. UAC1 Endpoint sampling frequency control: default 48 kHz -> switch to 44.1 kHz
		assert_eq!(tab.audio().sample_rate, UAC1_SAMPLE_RATE_48K);
		ram[buf..buf + 8].copy_from_slice(&[0x22, 0x01, 0x00, 0x01, UAC1_EP_OUT, 0x00, 0x03, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 3, 0, 8, false) & TD_STALLED, 0);
		ram[buf..buf + 3].copy_from_slice(&[0x44, 0xAC, 0x00]); // 44100 Hz
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_OUT, 3, 0, 3, false) & TD_STALLED, 0);
		assert_eq!(tab.audio().sample_rate, UAC1_SAMPLE_RATE_44K);

		// 7. Isochronous OUT TD on EP 2 consumes stereo 16-bit PCM cleanly
		let samples: [i16; 8] = [100, -100, 2000, -2000, 32000, -32000, 1, -1];
		for (i, s) in samples.iter().enumerate() {
			ram[buf + i * 2..buf + i * 2 + 2].copy_from_slice(&s.to_le_bytes());
		}
		let st = run_td(&mut tab, &mut ram, &mut irq, PID_OUT, 3, UAC1_EP_OUT as u32, 16, true);
		assert_eq!(st & TD_ACTIVE, 0);
		assert_ne!(st & TD_ISO, 0);
		assert_eq!(st & TD_STALLED, 0);
		assert_eq!(st & 0x7FF, 15); // 16 bytes transferred -> ActLen = 15
		assert_eq!(tab.audio().frames_received, 4);
		assert_eq!(tab.audio().bytes_received, 16);
		assert_eq!(tab.audio_mut().drain_pcm_i16(16), samples.to_vec());

		// 8. Export/import round-trip preserves audioEnabled and UAC1 settings
		let exported = tab.export();
		let mut restored = UsbTablet::default();
		restored.import(&exported);
		assert!(restored.is_audio_enabled());
		assert_eq!(restored.audio().dev_address, 3);
		assert_eq!(restored.audio().sample_rate, UAC1_SAMPLE_RATE_44K);
		assert_eq!(restored.audio().volume_db256, -12 * 256);
		assert!(restored.audio().is_streaming());
	}

	#[test]
	fn uhci_process_frame_suppresses_spurious_irq_reassert_and_lowers_on_w1c_and_hcreset() {
		let mut tab = UsbTablet::default();
		let mut ram = vec![0u8; 0x10000];
		let mut irq = IrqSink::default();
		let (td, _buf) = setup_uhci_tablet_in_ram(&mut ram, &mut tab, &mut irq, 0);

		// Idle frame with no active TD should not emit spurious Lower(10) events.
		tab.fr_num = 1;
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		assert!(irq.events.is_empty(), "idle frame must not spam IrqEvent::Lower");

		// Frame 0 completes a TD with IOC, raising IRQ 10 once.
		tab.fr_num = 0;
		tab.report_pending = true;
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		assert_ne!(tab.usb_sts & STS_USBINT, 0);
		assert_eq!(irq.events.len(), 1);
		assert!(matches!(irq.events[0], crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10)));

		// Subsequent frames with STS_USBINT still latched re-assert IRQ 10 so level-triggered
		// IOAPIC never deadlocks after remote_irr prevented delivery before LAPIC EOI
		// (matches tests/mouse_reliability.rs).
		irq.events.clear();
		for f in 1..=3 {
			tab.fr_num = f;
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		assert_eq!(irq.events.len(), 3, "pending STS_USBINT must reassert IRQ each frame for level IOAPIC");
		assert!(irq.events.iter().all(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));

		// W1C clear on USBSTS (0xC202) lowers IRQ 10 once, and subsequent idle frames emit no IRQ.
		irq.events.clear();
		tab.out16(&mut irq, IO_BASE + REG_USBSTS, STS_USBINT);
		assert_eq!(tab.usb_sts & STS_USBINT, 0);
		assert_eq!(irq.events.len(), 1);
		assert!(matches!(irq.events[0], crate::device::IrqEvent::LowerFrom(IrqSource::Uhci, 10)));
		irq.events.clear();
		for f in 4..=6 {
			tab.fr_num = f;
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		assert!(irq.events.is_empty(), "cleared USBSTS must emit no IRQ on subsequent frames");

		// HCRESET while IRQ is asserted must lower IRQ 10 cleanly and emit no follow-up IRQ.
		write_u32(&mut ram, 0x2004, td as u32);
		write_u32(&mut ram, td + 4, TD_ACTIVE | TD_IOC | 0x7FF);
		tab.fr_num = 0;
		tab.report_pending = true;
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		assert_eq!(irq.events.len(), 1);
		assert!(matches!(irq.events[0], crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10)));
		irq.events.clear();
		tab.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_HCRESET);
		assert_eq!(irq.events.len(), 1);
		assert!(matches!(irq.events[0], crate::device::IrqEvent::LowerFrom(IrqSource::Uhci, 10)));
		irq.events.clear();
		{
			let mut ctx = DevCtx { mem: PhysMem { ram: &mut ram }, irq: &mut irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
		}
		assert!(irq.events.is_empty(), "post-HCRESET frame must emit no IRQ");
	}

	#[test]
	fn usb_audio_uac1_binds_port2_when_keyboard_disabled() {
		use crate::usb_audio::UAC1_DEVICE_DESC;

		let mut tab = UsbTablet::default();
		let mut irq = IrqSink::default();
		assert!(!tab.is_audio_on_port2());

		// PIIX3 only probes ports 1 (0x10) and 2 (0x12). With keyboard disabled, audio binds port 2.
		tab.set_keyboard_enabled(false);
		tab.set_audio_enabled(true);
		assert!(tab.is_audio_on_port2());
		assert_ne!(tab.in16(IO_BASE + REG_PORTSC2) & PORT_CCS, 0);
		assert_ne!(tab.in16(IO_BASE + REG_PORTSC2) & PORT_CSC, 0);
		assert_eq!(tab.in16(IO_BASE + REG_PORTSC3), 0xFFFF);

		// Port 2 reset falling edge resets the audio function to address 0.
		tab.audio_mut().dev_address = 5;
		tab.out16(&mut irq, IO_BASE + REG_PORTSC2, PORT_PR | PORT_CSC);
		assert_eq!(tab.audio().dev_address, 5);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC2, PORT_PE);
		assert_eq!(tab.audio().dev_address, 0);
		assert_ne!(tab.port_sc2 & PORT_PE, 0);

		let mut ram = vec![0u8; 0x10000];
		let fl = 0x1000usize;
		let td = 0x2000usize;
		let buf = 0x3000usize;
		for i in 0..1024 {
			write_u32(&mut ram, fl + i * 4, 1);
		}
		tab.out32(&mut irq, IO_BASE + REG_FRBASEADD, fl as u32);
		tab.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_IOC | INTR_TIMEOUT);
		tab.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_RS);
		tab.dev_address = 1;

		let run_td = |tab: &mut UsbTablet, ram: &mut [u8], irq: &mut IrqSink, pid: u32, dev: u8, max_len: usize| -> u32 {
			tab.fr_num = 0;
			write_u32(ram, fl, td as u32);
			write_u32(ram, td, 1);
			write_u32(ram, td + 4, TD_ACTIVE | TD_IOC | 0x7FF);
			let enc_len = if max_len == 0 { 0x7FF } else { (max_len - 1) as u32 };
			write_u32(ram, td + 8, pid | ((dev as u32) << 8) | (enc_len << 21));
			write_u32(ram, td + 12, buf as u32);
			let mut ctx = DevCtx { mem: PhysMem { ram }, irq, dma: None, now_ns: 0 };
			tab.process_frame(&mut ctx);
			read_u32(ram, td + 4)
		};

		// GET_DESCRIPTOR(DEVICE) through port 2.
		ram[buf..buf + 8].copy_from_slice(&[0x80, 0x06, 0x00, 0x01, 0x00, 0x00, 18, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 0, 8) & TD_STALLED, 0);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_IN, 0, 18) & 0x7FF, 17);
		assert_eq!(&ram[buf..buf + 18], &UAC1_DEVICE_DESC);

		// SET_ADDRESS(2) + SET_CONFIGURATION(1).
		ram[buf..buf + 8].copy_from_slice(&[0x00, 0x05, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 0, 8) & TD_STALLED, 0);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_IN, 0, 0) & TD_STALLED, 0);
		assert_eq!(tab.audio().dev_address, 2);

		ram[buf..buf + 8].copy_from_slice(&[0x00, 0x09, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
		assert_eq!(run_td(&mut tab, &mut ram, &mut irq, PID_SETUP, 2, 8) & TD_STALLED, 0);
		assert!(tab.is_audio_configured());

		// Import without explicit portSc2 must still default portSc2 to attached when audioEnabled && !keyboardEnabled.
		let mut snap = tab.export();
		snap.as_object_mut().unwrap().remove("portSc2");
		let mut restored = UsbTablet::default();
		restored.import(&snap);
		assert!(restored.is_audio_on_port2());
		assert_ne!(restored.in16(IO_BASE + REG_PORTSC2) & PORT_CCS, 0);
		assert_eq!(restored.in16(IO_BASE + REG_PORTSC3), 0xFFFF);
	}

	#[test]
	fn usb_audio_hotplug_on_restored_uhci_sets_port_csc_clears_pe_and_signals_rd_when_suspended() {
		// Case 1: running UHCI controller with port 2 enabled (keyboard attached).
		let mut tab = UsbTablet::default();
		let mut irq = IrqSink::default();
		tab.out32(&mut irq, IO_BASE + REG_FRBASEADD, 0x1000);
		tab.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_IOC | INTR_RESUME);
		tab.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_RS);
		tab.out16(&mut irq, IO_BASE + REG_PORTSC2, PORT_PE | PORT_CSC);
		assert_ne!(tab.port_sc2 & PORT_PE, 0);
		assert_eq!(tab.port_sc2 & PORT_CSC, 0);
		assert_eq!(tab.usb_sts & STS_RD, 0);

		let snap = tab.export();
		let mut restored = UsbTablet::default();
		restored.import(&snap);
		restored.set_keyboard_enabled(false);
		restored.set_audio_enabled(true);
		assert!(restored.is_audio_on_port2());
		assert_ne!(restored.port_sc2 & PORT_CCS, 0);
		assert_ne!(restored.port_sc2 & PORT_CSC, 0);
		assert_eq!(restored.port_sc2 & PORT_PE, 0);
		assert_eq!(restored.usb_sts & STS_RD, 0);

		// Case 2: globally suspended UHCI controller (CMD_EGSM) with INTR_RESUME enabled.
		let mut susp = UsbTablet::default();
		susp.out32(&mut irq, IO_BASE + REG_FRBASEADD, 0x1000);
		susp.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_RESUME);
		susp.out16(&mut irq, IO_BASE + REG_PORTSC2, PORT_PE | PORT_SUSP | PORT_CSC);
		susp.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_EGSM);
		let susp_snap = susp.export();

		let mut restored_susp = UsbTablet::default();
		let mut irq2 = IrqSink::default();
		restored_susp.import(&susp_snap);
		let was_p2_susp = restored_susp.is_port_suspended(2);
		assert!(was_p2_susp);
		restored_susp.set_keyboard_enabled(false);
		restored_susp.set_audio_enabled(true);
		if was_p2_susp {
			restored_susp.signal_resume_detect(2);
		}
		restored_susp.sync_irq(&mut irq2);

		assert_ne!(restored_susp.port_sc2 & PORT_CCS, 0);
		assert_ne!(restored_susp.port_sc2 & PORT_CSC, 0);
		assert_eq!(restored_susp.port_sc2 & PORT_PE, 0);
		assert_ne!(restored_susp.port_sc2 & PORT_RD, 0);
		assert_ne!(restored_susp.usb_sts & STS_RD, 0);
		assert!(irq2.events.iter().any(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));

		// Case 3: direct set_audio_enabled(true) on a selectively suspended port 2 (keyboard already off).
		let mut sel = UsbTablet::default();
		sel.set_keyboard_enabled(false);
		sel.out32(&mut irq, IO_BASE + REG_FRBASEADD, 0x1000);
		sel.out16(&mut irq, IO_BASE + REG_USBINTR, INTR_RESUME);
		sel.out16(&mut irq, IO_BASE + REG_USBCMD, CMD_RS);
		sel.port_sc2 = PORT_CCS | PORT_PE | PORT_SUSP | PORT_LINE_DPLUS | PORT_ALWAYS_ONE;
		sel.set_audio_enabled(true);
		let mut irq3 = IrqSink::default();
		sel.sync_irq(&mut irq3);
		assert_ne!(sel.port_sc2 & PORT_CSC, 0);
		assert_eq!(sel.port_sc2 & PORT_PE, 0);
		assert_ne!(sel.port_sc2 & PORT_RD, 0);
		assert_ne!(sel.usb_sts & STS_RD, 0);
		assert!(irq3.events.iter().any(|e| matches!(e, crate::device::IrqEvent::RaiseFrom(IrqSource::Uhci, 10))));

		// Case 4: uninitialized halted controller (frBaseAdd == 0, usbCmd == 0, like winxp snapshot).
		let mut halted = UsbTablet::default();
		halted.set_keyboard_enabled(false);
		halted.set_audio_enabled(true);
		assert_ne!(halted.port_sc2 & PORT_CSC, 0);
		assert_eq!(halted.port_sc2 & PORT_PE, 0);
		assert_eq!(halted.usb_sts & STS_RD, 0);
	}
}
