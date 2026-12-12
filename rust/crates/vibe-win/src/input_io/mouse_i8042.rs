//! Full Rust implementation of `mouse.dll`, `mouclass.sys`, `i8042prt.sys`,
//! and the Single-Cursor Synchronizer.
//!
//! Covers:
//! - `I8042Controller`: PS/2 keyboard + auxiliary mouse port state machine, command/response
//!   queue (`0xFF` reset, `0xF2` ID, `0xF3` sample rate IntelliMouse `200-100-80` wheel knock
//!   and `200-200-80` 5-button knock, `0xF4` enable reporting, `0xE8` resolution), exact 3-byte
//!   and 4-byte PS/2 packet encoder/decoder, and packet-aligned overflow eviction.
//! - `MouseCursorEngine`: 1:1 linear (acceleration-free) absolute & relative pointer integrator,
//!   aspect-ratio-preserving viewport-to-guest coordinate mapper, and click/double-click/wheel/
//!   XButton Win32 message generator.
//! - `SingleCursorPolicy`: guarantees at most one cursor (host OR guest, never both) is visible.

use std::collections::VecDeque;

// ---------------------------------------------------------------------------
// i8042 status & command constants
// ---------------------------------------------------------------------------

pub const I8042_STAT_OBF: u8 = 0x01;
pub const I8042_STAT_IBF: u8 = 0x02;
pub const I8042_STAT_SYS: u8 = 0x04;
pub const I8042_STAT_A2: u8 = 0x08;
pub const I8042_STAT_AUX_OBF: u8 = 0x20;
pub const I8042_STAT_TIMEOUT: u8 = 0x40;
pub const I8042_STAT_PARITY: u8 = 0x80;

pub const I8042_CCB_IRQ1: u8 = 0x01;
pub const I8042_CCB_IRQ12: u8 = 0x02;
pub const I8042_CCB_SYS: u8 = 0x04;
pub const I8042_CCB_DISABLE_KBD: u8 = 0x10;
pub const I8042_CCB_DISABLE_AUX: u8 = 0x20;
pub const I8042_CCB_TRANSLATE: u8 = 0x40;

pub const PS2_ACK: u8 = 0xFA;
pub const PS2_RESEND: u8 = 0xFE;
pub const PS2_SELF_TEST_OK: u8 = 0xAA;

/// PS/2 mouse protocol mode determined by IntelliMouse knock sequences.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Ps2MouseMode {
    /// Standard 3-byte PS/2 mouse (Device ID `0x00`).
    Standard = 0x00,
    /// Microsoft IntelliMouse with scroll wheel, 4-byte packets (Device ID `0x03`).
    IntelliMouseWheel = 0x03,
    /// Microsoft IntelliMouse Explorer with wheel + buttons 4 & 5, 4-byte packets (Device ID `0x04`).
    IntelliMouseExplorer = 0x04,
}

impl Ps2MouseMode {
    pub const fn device_id(self) -> u8 {
        self as u8
    }

    pub const fn packet_size(self) -> usize {
        match self {
            Self::Standard => 3,
            Self::IntelliMouseWheel | Self::IntelliMouseExplorer => 4,
        }
    }
}

/// Mouse button state bitmask.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MouseButtons {
    pub left: bool,
    pub right: bool,
    pub middle: bool,
    pub x1: bool,
    pub x2: bool,
}

impl MouseButtons {
    pub const fn to_wparam_flags(self) -> u32 {
        (if self.left { MK_LBUTTON } else { 0 })
            | (if self.right { MK_RBUTTON } else { 0 })
            | (if self.middle { MK_MBUTTON } else { 0 })
            | (if self.x1 { MK_XBUTTON1 } else { 0 })
            | (if self.x2 { MK_XBUTTON2 } else { 0 })
    }
}

/// Decoded/encoded PS/2 mouse movement packet.
/// Note: `dy_ps2` uses PS/2 convention (+Y is UP). Use `from_screen_delta` / `dy_screen()`
/// to convert to/from screen coordinates (+Y is DOWN).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Ps2MousePacket {
    pub buttons: MouseButtons,
    pub dx: i16,
    pub dy_ps2: i16,
    pub dz: i8,
    pub x_overflow: bool,
    pub y_overflow: bool,
}

impl Ps2MousePacket {
    /// Constructs a PS/2 packet from screen-space deltas (+X right, +Y down).
    pub fn from_screen_delta(buttons: MouseButtons, dx: i16, dy_screen: i16, dz: i8) -> Self {
        Self {
            buttons,
            dx,
            dy_ps2: dy_screen.saturating_neg(),
            dz,
            x_overflow: dx < -256 || dx > 255,
            y_overflow: dy_screen < -255 || dy_screen > 256,
        }
    }

    /// Returns screen-space vertical delta (+Y down).
    pub const fn dy_screen(self) -> i16 {
        self.dy_ps2.saturating_neg()
    }

    /// Encodes this packet into 3 or 4 PS/2 wire bytes according to `mode`.
    pub fn encode(self, mode: Ps2MouseMode) -> Vec<u8> {
        let x_ovf = self.x_overflow || self.dx < -256 || self.dx > 255;
        let y_ovf = self.y_overflow || self.dy_ps2 < -256 || self.dy_ps2 > 255;
        let dx_clamped = self.dx.clamp(-256, 255);
        let dy_clamped = self.dy_ps2.clamp(-256, 255);

        let mut b0: u8 = 0x08; // bit 3 is always 1 in PS/2 packets
        if self.buttons.left {
            b0 |= 0x01;
        }
        if self.buttons.right {
            b0 |= 0x02;
        }
        if self.buttons.middle {
            b0 |= 0x04;
        }
        if dx_clamped < 0 {
            b0 |= 0x10;
        }
        if dy_clamped < 0 {
            b0 |= 0x20;
        }
        if x_ovf {
            b0 |= 0x40;
        }
        if y_ovf {
            b0 |= 0x80;
        }

        let b1 = (dx_clamped as i16 & 0xFF) as u8;
        let b2 = (dy_clamped as i16 & 0xFF) as u8;

        match mode {
            Ps2MouseMode::Standard => vec![b0, b1, b2],
            Ps2MouseMode::IntelliMouseWheel => vec![b0, b1, b2, self.dz as u8],
            Ps2MouseMode::IntelliMouseExplorer => {
                let z4 = (self.dz.clamp(-8, 7) as u8) & 0x0F;
                let mut b3 = z4;
                if self.buttons.x1 {
                    b3 |= 0x10;
                }
                if self.buttons.x2 {
                    b3 |= 0x20;
                }
                vec![b0, b1, b2, b3]
            }
        }
    }

    /// Decodes a 3-byte or 4-byte PS/2 wire packet according to `mode`.
    pub fn decode(bytes: &[u8], mode: Ps2MouseMode) -> Option<Self> {
        let needed = mode.packet_size();
        if bytes.len() < needed {
            return None;
        }
        let b0 = bytes[0];
        if (b0 & 0x08) == 0 {
            return None;
        }
        let b1 = bytes[1];
        let b2 = bytes[2];

        let dx = if (b0 & 0x10) != 0 {
            (b1 as i16) - 256
        } else {
            b1 as i16
        };
        let dy_ps2 = if (b0 & 0x20) != 0 {
            (b2 as i16) - 256
        } else {
            b2 as i16
        };

        let mut buttons = MouseButtons {
            left: (b0 & 0x01) != 0,
            right: (b0 & 0x02) != 0,
            middle: (b0 & 0x04) != 0,
            x1: false,
            x2: false,
        };

        let dz = match mode {
            Ps2MouseMode::Standard => 0,
            Ps2MouseMode::IntelliMouseWheel => bytes[3] as i8,
            Ps2MouseMode::IntelliMouseExplorer => {
                let b3 = bytes[3];
                buttons.x1 = (b3 & 0x10) != 0;
                buttons.x2 = (b3 & 0x20) != 0;
                let raw4 = b3 & 0x0F;
                if (raw4 & 0x08) != 0 {
                    (raw4 | 0xF0) as i8
                } else {
                    raw4 as i8
                }
            }
        };

        Some(Self {
            buttons,
            dx,
            dy_ps2,
            dz,
            x_overflow: (b0 & 0x40) != 0,
            y_overflow: (b0 & 0x80) != 0,
        })
    }
}

/// Output queue entry tagged by source port (keyboard vs auxiliary mouse) and packet boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct OutEntry {
    byte: u8,
    is_aux: bool,
    /// Non-zero for movement packet bytes (records the packet length 3 or 4); 0 for command replies.
    packet_len: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingControllerWrite {
    None,
    WriteCcb,
    WriteAux,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingMouseArg {
    None,
    SampleRate,
    Resolution,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingKbdArg {
    None,
    Leds,
    ScancodeSet,
    Typematic,
}

/// Complete Intel 8042 PS/2 keyboard + auxiliary mouse controller (`i8042prt.sys`).
#[derive(Debug, Clone)]
pub struct I8042Controller {
    pub ccb: u8,
    pub kbd_scanning: bool,
    pub kbd_leds: u8,
    pub kbd_scancode_set: u8,
    pub mouse_mode: Ps2MouseMode,
    pub mouse_reporting: bool,
    pub mouse_remote_mode: bool,
    pub mouse_scaling_2_1: bool,
    pub mouse_sample_rate: u8,
    pub mouse_resolution: u8,
    sample_rate_history: [u8; 3],
    pending_ctrl: PendingControllerWrite,
    pending_mouse_arg: PendingMouseArg,
    pending_kbd_arg: PendingKbdArg,
    out_queue: VecDeque<OutEntry>,
    pub max_aux_packet_bytes: usize,
    pub evicted_packets: u64,
    pub irq1_count: u64,
    pub irq12_count: u64,
}

impl Default for I8042Controller {
    fn default() -> Self {
        Self::new()
    }
}

impl I8042Controller {
    pub fn new() -> Self {
        Self {
            ccb: I8042_CCB_IRQ1 | I8042_CCB_IRQ12 | I8042_CCB_SYS | I8042_CCB_TRANSLATE,
            kbd_scanning: true,
            kbd_leds: 0,
            kbd_scancode_set: 2,
            mouse_mode: Ps2MouseMode::Standard,
            mouse_reporting: false,
            mouse_remote_mode: false,
            mouse_scaling_2_1: false,
            mouse_sample_rate: 100,
            mouse_resolution: 2, // 4 counts/mm
            sample_rate_history: [0; 3],
            pending_ctrl: PendingControllerWrite::None,
            pending_mouse_arg: PendingMouseArg::None,
            pending_kbd_arg: PendingKbdArg::None,
            out_queue: VecDeque::new(),
            max_aux_packet_bytes: 64,
            evicted_packets: 0,
            irq1_count: 0,
            irq12_count: 0,
        }
    }

    /// Reads port `0x64` (status register).
    pub fn read_status(&self) -> u8 {
        let mut status = if (self.ccb & I8042_CCB_SYS) != 0 {
            I8042_STAT_SYS
        } else {
            0
        };
        if let Some(front) = self.out_queue.front() {
            status |= I8042_STAT_OBF;
            if front.is_aux {
                status |= I8042_STAT_AUX_OBF;
            }
        }
        status
    }

    /// Reads port `0x60` (data register).
    pub fn read_data(&mut self) -> Option<u8> {
        self.out_queue.pop_front().map(|e| e.byte)
    }

    /// Returns number of bytes currently waiting in the output buffer.
    pub fn pending_bytes(&self) -> usize {
        self.out_queue.len()
    }

    /// Writes port `0x64` (controller command register).
    pub fn write_command(&mut self, cmd: u8) {
        match cmd {
            0x20 => self.push_ctrl_reply(self.ccb),
            0x60 => self.pending_ctrl = PendingControllerWrite::WriteCcb,
            0xA7 => self.ccb |= I8042_CCB_DISABLE_AUX,
            0xA8 => self.ccb &= !I8042_CCB_DISABLE_AUX,
            0xA9 => self.push_ctrl_reply(0x00), // aux interface test OK
            0xAA => {
                self.ccb |= I8042_CCB_SYS;
                self.push_ctrl_reply(0x55); // controller self-test OK
            }
            0xAB => self.push_ctrl_reply(0x00), // keyboard interface test OK
            0xAD => self.ccb |= I8042_CCB_DISABLE_KBD,
            0xAE => self.ccb &= !I8042_CCB_DISABLE_KBD,
            0xD4 => self.pending_ctrl = PendingControllerWrite::WriteAux,
            _ => {}
        }
    }

    /// Writes port `0x60` (data port: goes to controller arg, aux mouse, or keyboard).
    pub fn write_data(&mut self, data: u8) {
        match self.pending_ctrl {
            PendingControllerWrite::WriteCcb => {
                self.pending_ctrl = PendingControllerWrite::None;
                self.ccb = data;
            }
            PendingControllerWrite::WriteAux => {
                self.pending_ctrl = PendingControllerWrite::None;
                self.handle_aux_byte(data);
            }
            PendingControllerWrite::None => {
                self.handle_kbd_byte(data);
            }
        }
    }

    fn push_ctrl_reply(&mut self, byte: u8) {
        self.out_queue.push_back(OutEntry {
            byte,
            is_aux: false,
            packet_len: 0,
        });
    }

    fn push_kbd_reply(&mut self, byte: u8) {
        self.out_queue.push_back(OutEntry {
            byte,
            is_aux: false,
            packet_len: 0,
        });
        if (self.ccb & I8042_CCB_IRQ1) != 0 {
            self.irq1_count += 1;
        }
    }

    fn push_aux_reply(&mut self, byte: u8) {
        self.out_queue.push_back(OutEntry {
            byte,
            is_aux: true,
            packet_len: 0,
        });
        if (self.ccb & I8042_CCB_IRQ12) != 0 {
            self.irq12_count += 1;
        }
    }

    fn handle_kbd_byte(&mut self, data: u8) {
        match self.pending_kbd_arg {
            PendingKbdArg::Leds => {
                self.pending_kbd_arg = PendingKbdArg::None;
                self.kbd_leds = data & 0x07;
                self.push_kbd_reply(PS2_ACK);
                return;
            }
            PendingKbdArg::ScancodeSet => {
                self.pending_kbd_arg = PendingKbdArg::None;
                self.push_kbd_reply(PS2_ACK);
                if data == 0 {
                    self.push_kbd_reply(self.kbd_scancode_set);
                } else if (1..=3).contains(&data) {
                    self.kbd_scancode_set = data;
                }
                return;
            }
            PendingKbdArg::Typematic => {
                self.pending_kbd_arg = PendingKbdArg::None;
                self.push_kbd_reply(PS2_ACK);
                return;
            }
            PendingKbdArg::None => {}
        }

        match data {
            0xED => {
                self.pending_kbd_arg = PendingKbdArg::Leds;
                self.push_kbd_reply(PS2_ACK);
            }
            0xEE => self.push_kbd_reply(0xEE),
            0xF0 => {
                self.pending_kbd_arg = PendingKbdArg::ScancodeSet;
                self.push_kbd_reply(PS2_ACK);
            }
            0xF2 => {
                self.push_kbd_reply(PS2_ACK);
                self.push_kbd_reply(0xAB);
                self.push_kbd_reply(0x83);
            }
            0xF3 => {
                self.pending_kbd_arg = PendingKbdArg::Typematic;
                self.push_kbd_reply(PS2_ACK);
            }
            0xF4 => {
                self.kbd_scanning = true;
                self.push_kbd_reply(PS2_ACK);
            }
            0xF5 => {
                self.kbd_scanning = false;
                self.push_kbd_reply(PS2_ACK);
            }
            0xF6 => {
                self.kbd_scanning = true;
                self.push_kbd_reply(PS2_ACK);
            }
            0xFF => {
                self.kbd_scanning = true;
                self.kbd_leds = 0;
                self.push_kbd_reply(PS2_ACK);
                self.push_kbd_reply(PS2_SELF_TEST_OK);
            }
            _ => self.push_kbd_reply(PS2_ACK),
        }
    }

    fn handle_aux_byte(&mut self, data: u8) {
        match self.pending_mouse_arg {
            PendingMouseArg::SampleRate => {
                self.pending_mouse_arg = PendingMouseArg::None;
                self.mouse_sample_rate = data;
                self.sample_rate_history[0] = self.sample_rate_history[1];
                self.sample_rate_history[1] = self.sample_rate_history[2];
                self.sample_rate_history[2] = data;

                // IntelliMouse magic knock sequences:
                // 200, 100, 80 -> Wheel mouse (Device ID 0x03)
                // 200, 200, 80 -> 5-button Explorer mouse (Device ID 0x04)
                if self.sample_rate_history == [200, 100, 80] {
                    self.mouse_mode = Ps2MouseMode::IntelliMouseWheel;
                } else if self.sample_rate_history == [200, 200, 80] {
                    self.mouse_mode = Ps2MouseMode::IntelliMouseExplorer;
                }
                self.push_aux_reply(PS2_ACK);
                return;
            }
            PendingMouseArg::Resolution => {
                self.pending_mouse_arg = PendingMouseArg::None;
                self.mouse_resolution = data & 0x03;
                self.push_aux_reply(PS2_ACK);
                return;
            }
            PendingMouseArg::None => {}
        }

        match data {
            0xE6 => {
                self.mouse_scaling_2_1 = false;
                self.push_aux_reply(PS2_ACK);
            }
            0xE7 => {
                self.mouse_scaling_2_1 = true;
                self.push_aux_reply(PS2_ACK);
            }
            0xE8 => {
                self.pending_mouse_arg = PendingMouseArg::Resolution;
                self.push_aux_reply(PS2_ACK);
            }
            0xE9 => {
                // Status Request: ACK + 3 status bytes
                let mut s0 = 0u8;
                if self.mouse_remote_mode {
                    s0 |= 0x40;
                }
                if self.mouse_reporting {
                    s0 |= 0x20;
                }
                if self.mouse_scaling_2_1 {
                    s0 |= 0x10;
                }
                self.push_aux_reply(PS2_ACK);
                self.push_aux_reply(s0);
                self.push_aux_reply(self.mouse_resolution);
                self.push_aux_reply(self.mouse_sample_rate);
            }
            0xEA => {
                self.mouse_remote_mode = false;
                self.push_aux_reply(PS2_ACK);
            }
            0xF0 => {
                self.mouse_remote_mode = true;
                self.push_aux_reply(PS2_ACK);
            }
            0xF2 => {
                self.push_aux_reply(PS2_ACK);
                self.push_aux_reply(self.mouse_mode.device_id());
            }
            0xF3 => {
                self.pending_mouse_arg = PendingMouseArg::SampleRate;
                self.push_aux_reply(PS2_ACK);
            }
            0xF4 => {
                self.mouse_reporting = true;
                self.push_aux_reply(PS2_ACK);
            }
            0xF5 => {
                self.mouse_reporting = false;
                self.push_aux_reply(PS2_ACK);
            }
            0xF6 => {
                self.mouse_sample_rate = 100;
                self.mouse_resolution = 2;
                self.mouse_scaling_2_1 = false;
                self.mouse_reporting = false;
                self.mouse_remote_mode = false;
                self.push_aux_reply(PS2_ACK);
            }
            0xFF => {
                self.mouse_mode = Ps2MouseMode::Standard;
                self.mouse_sample_rate = 100;
                self.mouse_resolution = 2;
                self.mouse_scaling_2_1 = false;
                self.mouse_reporting = false;
                self.mouse_remote_mode = false;
                self.sample_rate_history = [0; 3];
                self.push_aux_reply(PS2_ACK);
                self.push_aux_reply(PS2_SELF_TEST_OK);
                self.push_aux_reply(0x00);
            }
            _ => self.push_aux_reply(PS2_RESEND),
        }
    }

    /// Injects a keyboard scancode byte into the controller output queue.
    pub fn inject_keyboard_byte(&mut self, byte: u8) -> bool {
        if !self.kbd_scanning || (self.ccb & I8042_CCB_DISABLE_KBD) != 0 {
            return false;
        }
        self.push_kbd_reply(byte);
        true
    }

    /// Injects a PS/2 mouse movement packet with packet-aligned overflow eviction.
    /// If the auxiliary packet bytes in the output queue would exceed `max_aux_packet_bytes`,
    /// whole oldest packets (3 or 4 bytes) are evicted so byte alignment is never broken.
    pub fn inject_mouse_packet(&mut self, packet: Ps2MousePacket) -> bool {
        if !self.mouse_reporting || (self.ccb & I8042_CCB_DISABLE_AUX) != 0 {
            return false;
        }
        let encoded = packet.encode(self.mouse_mode);
        let pkt_len = encoded.len();

        while self.count_aux_packet_bytes() + pkt_len > self.max_aux_packet_bytes {
            if !self.evict_oldest_aux_packet() {
                break;
            }
        }

        for b in encoded {
            self.out_queue.push_back(OutEntry {
                byte: b,
                is_aux: true,
                packet_len: pkt_len as u8,
            });
        }
        if (self.ccb & I8042_CCB_IRQ12) != 0 {
            self.irq12_count += 1;
        }
        true
    }

    fn count_aux_packet_bytes(&self) -> usize {
        self.out_queue
            .iter()
            .filter(|e| e.is_aux && e.packet_len > 0)
            .count()
    }

    /// Evicts one complete oldest mouse movement packet from `out_queue`, keeping all
    /// remaining packets strictly aligned on packet boundaries.
    fn evict_oldest_aux_packet(&mut self) -> bool {
        let Some(first_idx) = self
            .out_queue
            .iter()
            .position(|e| e.is_aux && e.packet_len > 0)
        else {
            return false;
        };
        let pkt_len = self.out_queue[first_idx].packet_len as usize;
        let mut removed = 0usize;
        let mut i = first_idx;
        while removed < pkt_len && i < self.out_queue.len() {
            if self.out_queue[i].is_aux && self.out_queue[i].packet_len > 0 {
                self.out_queue.remove(i);
                removed += 1;
            } else {
                i += 1;
            }
        }
        if removed > 0 {
            self.evicted_packets += 1;
            true
        } else {
            false
        }
    }
}

// ---------------------------------------------------------------------------
// mouclass.sys MOUSE_INPUT_DATA & Win32 mouse messages
// ---------------------------------------------------------------------------

pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_RBUTTONDBLCLK: u32 = 0x0206;
pub const WM_MBUTTONDOWN: u32 = 0x0207;
pub const WM_MBUTTONUP: u32 = 0x0208;
pub const WM_MBUTTONDBLCLK: u32 = 0x0209;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_XBUTTONDOWN: u32 = 0x020B;
pub const WM_XBUTTONUP: u32 = 0x020C;
pub const WM_XBUTTONDBLCLK: u32 = 0x020D;
pub const WM_MOUSEHWHEEL: u32 = 0x020E;

pub const MK_LBUTTON: u32 = 0x0001;
pub const MK_RBUTTON: u32 = 0x0002;
pub const MK_SHIFT: u32 = 0x0004;
pub const MK_CONTROL: u32 = 0x0008;
pub const MK_MBUTTON: u32 = 0x0010;
pub const MK_XBUTTON1: u32 = 0x0020;
pub const MK_XBUTTON2: u32 = 0x0040;

pub const XBUTTON1: u16 = 0x0001;
pub const XBUTTON2: u16 = 0x0002;
pub const WHEEL_DELTA: i16 = 120;

/// `mouclass.sys` `MOUSE_INPUT_DATA` packet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MouseInputData {
    pub unit_id: u16,
    pub flags: u16,
    pub button_flags: u16,
    pub button_data: i16,
    pub last_x: i32,
    pub last_y: i32,
    pub extra_information: u32,
}

/// Win32 mouse message emitted by `MouseCursorEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MouseMessage {
    pub msg: u32,
    pub wparam: u32,
    pub lparam: u32,
    pub x: i32,
    pub y: i32,
}

impl MouseMessage {
    pub const fn pack_lparam(x: i32, y: i32) -> u32 {
        ((x as i16 as u16) as u32) | (((y as i16 as u16) as u32) << 16)
    }
}

/// Mouse button identifier for click / double-click detection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Right,
    Middle,
    X1,
    X2,
}

// ---------------------------------------------------------------------------
// Viewport-to-Guest aspect-ratio coordinate mapper
// ---------------------------------------------------------------------------

/// Rectangle in host viewport coordinates (pixels).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ViewportRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Maps host viewport coordinates to guest framebuffer coordinates with exact
/// letterbox/pillarbox aspect-ratio preservation so host and guest cursors never diverge.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ViewportMapper {
    pub host_width: f64,
    pub host_height: f64,
    pub guest_width: u32,
    pub guest_height: u32,
}

impl ViewportMapper {
    pub fn new(host_width: f64, host_height: f64, guest_width: u32, guest_height: u32) -> Self {
        Self {
            host_width: host_width.max(1.0),
            host_height: host_height.max(1.0),
            guest_width: guest_width.max(1),
            guest_height: guest_height.max(1),
        }
    }

    /// Computes the aspect-ratio-preserving destination rectangle of the guest screen
    /// inside the host viewport (centered with letterboxing or pillarboxing).
    pub fn content_rect(&self) -> ViewportRect {
        let gw = self.guest_width as f64;
        let gh = self.guest_height as f64;
        let scale = (self.host_width / gw).min(self.host_height / gh);
        let draw_w = gw * scale;
        let draw_h = gh * scale;
        let offset_x = (self.host_width - draw_w) * 0.5;
        let offset_y = (self.host_height - draw_h) * 0.5;
        ViewportRect {
            x: offset_x,
            y: offset_y,
            width: draw_w,
            height: draw_h,
        }
    }

    /// Returns true if host coordinate `(hx, hy)` lies inside the active guest display area
    /// (excluding letterbox/pillarbox bars).
    pub fn contains_host_point(&self, hx: f64, hy: f64) -> bool {
        let r = self.content_rect();
        hx >= r.x && hx <= r.x + r.width && hy >= r.y && hy <= r.y + r.height
    }

    /// Maps host viewport pixel `(hx, hy)` to guest pixel `(gx, gy)` using 1:1 linear scaling,
    /// clamped to `[0, guest_width - 1] x [0, guest_height - 1]`.
    pub fn host_to_guest(&self, hx: f64, hy: f64) -> (i32, i32) {
        let r = self.content_rect();
        let norm_x = ((hx - r.x) / r.width).clamp(0.0, 1.0);
        let norm_y = ((hy - r.y) / r.height).clamp(0.0, 1.0);
        let max_x = (self.guest_width - 1) as f64;
        let max_y = (self.guest_height - 1) as f64;
        let gx = (norm_x * max_x).round() as i32;
        let gy = (norm_y * max_y).round() as i32;
        (gx, gy)
    }

    /// Maps guest pixel `(gx, gy)` back to host viewport coordinates `(hx, hy)`.
    pub fn guest_to_host(&self, gx: i32, gy: i32) -> (f64, f64) {
        let r = self.content_rect();
        let max_x = (self.guest_width.saturating_sub(1)).max(1) as f64;
        let max_y = (self.guest_height.saturating_sub(1)).max(1) as f64;
        let nx = (gx.clamp(0, self.guest_width as i32 - 1) as f64) / max_x;
        let ny = (gy.clamp(0, self.guest_height as i32 - 1) as f64) / max_y;
        (r.x + nx * r.width, r.y + ny * r.height)
    }
}

// ---------------------------------------------------------------------------
// Single-Cursor Policy (NEVER show both host and guest cursor at once)
// ---------------------------------------------------------------------------

/// Rendering ownership of the pointer cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CursorOwner {
    /// Only the host OS cursor is visible; guest cursor drawing is suppressed.
    HostOnly,
    /// Only the guest cursor is rendered; host OS cursor is hidden.
    GuestOnly,
    /// Neither cursor is visible (e.g., FPS pointer lock while guest hides cursor).
    Hidden,
}

/// Guarantees that at most ONE cursor (host OR guest, never both) is rendered at any time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SingleCursorPolicy {
    pub pointer_inside_viewport: bool,
    pub pointer_locked: bool,
    pub guest_cursor_visible: bool,
    pub use_guest_rendered_cursor: bool,
    host_visible: bool,
    guest_visible: bool,
}

impl Default for SingleCursorPolicy {
    fn default() -> Self {
        Self::new()
    }
}

impl SingleCursorPolicy {
    pub fn new() -> Self {
        let mut p = Self {
            pointer_inside_viewport: false,
            pointer_locked: false,
            guest_cursor_visible: true,
            use_guest_rendered_cursor: true,
            host_visible: true,
            guest_visible: false,
        };
        p.reconcile();
        p
    }

    pub fn set_pointer_inside(&mut self, inside: bool) {
        self.pointer_inside_viewport = inside;
        self.reconcile();
    }

    pub fn set_pointer_locked(&mut self, locked: bool) {
        self.pointer_locked = locked;
        self.reconcile();
    }

    pub fn set_guest_cursor_visible(&mut self, visible: bool) {
        self.guest_cursor_visible = visible;
        self.reconcile();
    }

    pub fn set_use_guest_rendered_cursor(&mut self, use_guest: bool) {
        self.use_guest_rendered_cursor = use_guest;
        self.reconcile();
    }

    fn reconcile(&mut self) {
        if self.pointer_locked {
            // Pointer lock: host cursor is always hidden; guest cursor shown only if guest wants it.
            self.host_visible = false;
            self.guest_visible = self.guest_cursor_visible;
        } else if !self.pointer_inside_viewport {
            // Outside guest display: show host cursor, hide guest cursor.
            self.host_visible = true;
            self.guest_visible = false;
        } else if self.use_guest_rendered_cursor {
            // Inside guest display with guest-rendered cursor: hide host cursor.
            self.host_visible = false;
            self.guest_visible = self.guest_cursor_visible;
        } else {
            // Direct host-cursor mode: show host cursor only if guest cursor is visible.
            self.host_visible = self.guest_cursor_visible;
            self.guest_visible = false;
        }
        debug_assert!(self.invariant_holds());
    }

    pub const fn host_cursor_visible(&self) -> bool {
        self.host_visible
    }

    pub const fn guest_cursor_visible(&self) -> bool {
        self.guest_visible
    }

    /// Strict single-cursor invariant: host and guest cursors are NEVER both visible.
    pub const fn invariant_holds(&self) -> bool {
        !(self.host_visible && self.guest_visible)
    }

    pub const fn owner(&self) -> CursorOwner {
        match (self.host_visible, self.guest_visible) {
            (true, false) => CursorOwner::HostOnly,
            (false, true) => CursorOwner::GuestOnly,
            (false, false) => CursorOwner::Hidden,
            (true, true) => CursorOwner::GuestOnly, // unreachable by invariant
        }
    }
}

// ---------------------------------------------------------------------------
// MouseCursorEngine (1:1 linear integrator + click/dblclick/wheel/XButton)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default)]
struct LastClick {
    time_ms: u64,
    x: i32,
    y: i32,
    valid: bool,
}

/// 1:1 linear (acceleration-free) mouse pointer engine with viewport mapping,
/// double-click detection, wheel/XButton messages, and single-cursor policy.
#[derive(Debug, Clone)]
pub struct MouseCursorEngine {
    pub mapper: ViewportMapper,
    pub policy: SingleCursorPolicy,
    /// Exact subpixel position in guest coordinates (no pointer acceleration applied).
    pos_x: f64,
    pos_y: f64,
    pub buttons: MouseButtons,
    pub double_click_time_ms: u64,
    pub double_click_radius: i32,
    last_clicks: [LastClick; 5],
}

impl MouseCursorEngine {
    pub fn new(host_width: f64, host_height: f64, guest_width: u32, guest_height: u32) -> Self {
        Self {
            mapper: ViewportMapper::new(host_width, host_height, guest_width, guest_height),
            policy: SingleCursorPolicy::new(),
            pos_x: (guest_width as f64) * 0.5,
            pos_y: (guest_height as f64) * 0.5,
            buttons: MouseButtons::default(),
            double_click_time_ms: 500,
            double_click_radius: 4,
            last_clicks: [LastClick::default(); 5],
        }
    }

    pub fn position(&self) -> (i32, i32) {
        let max_x = (self.mapper.guest_width.saturating_sub(1)) as f64;
        let max_y = (self.mapper.guest_height.saturating_sub(1)) as f64;
        (
            self.pos_x.clamp(0.0, max_x).round() as i32,
            self.pos_y.clamp(0.0, max_y).round() as i32,
        )
    }

    /// Moves pointer to an absolute host viewport position, mapping cleanly through the
    /// letterboxed/pillarboxed content rect and updating `SingleCursorPolicy`.
    pub fn move_host_absolute(&mut self, hx: f64, hy: f64) -> MouseMessage {
        let inside = self.mapper.contains_host_point(hx, hy);
        self.policy.set_pointer_inside(inside);
        let (gx, gy) = self.mapper.host_to_guest(hx, hy);
        self.pos_x = gx as f64;
        self.pos_y = gy as f64;
        MouseMessage {
            msg: WM_MOUSEMOVE,
            wparam: self.buttons.to_wparam_flags(),
            lparam: MouseMessage::pack_lparam(gx, gy),
            x: gx,
            y: gy,
        }
    }

    /// Integrates a 1:1 linear (acceleration-free) relative delta in guest pixels.
    pub fn move_relative(&mut self, dx: f64, dy: f64) -> MouseMessage {
        let max_x = (self.mapper.guest_width.saturating_sub(1)) as f64;
        let max_y = (self.mapper.guest_height.saturating_sub(1)) as f64;
        self.pos_x = (self.pos_x + dx).clamp(0.0, max_x);
        self.pos_y = (self.pos_y + dy).clamp(0.0, max_y);
        let (gx, gy) = self.position();
        MouseMessage {
            msg: WM_MOUSEMOVE,
            wparam: self.buttons.to_wparam_flags(),
            lparam: MouseMessage::pack_lparam(gx, gy),
            x: gx,
            y: gy,
        }
    }

    /// Handles a mouse button press or release at `now_ms`, detecting double clicks.
    pub fn button_event(&mut self, button: MouseButton, down: bool, now_ms: u64) -> MouseMessage {
        let (gx, gy) = self.position();
        let slot = match button {
            MouseButton::Left => {
                self.buttons.left = down;
                0
            }
            MouseButton::Right => {
                self.buttons.right = down;
                1
            }
            MouseButton::Middle => {
                self.buttons.middle = down;
                2
            }
            MouseButton::X1 => {
                self.buttons.x1 = down;
                3
            }
            MouseButton::X2 => {
                self.buttons.x2 = down;
                4
            }
        };

        let mut is_dblclk = false;
        if down {
            let prev = self.last_clicks[slot];
            if prev.valid
                && now_ms.saturating_sub(prev.time_ms) <= self.double_click_time_ms
                && (gx - prev.x).abs() <= self.double_click_radius
                && (gy - prev.y).abs() <= self.double_click_radius
            {
                is_dblclk = true;
                // Consume the double click so a 3rd rapid click starts fresh.
                self.last_clicks[slot].valid = false;
            } else {
                self.last_clicks[slot] = LastClick {
                    time_ms: now_ms,
                    x: gx,
                    y: gy,
                    valid: true,
                };
            }
        }

        let (msg, extra_hi) = match (button, down, is_dblclk) {
            (MouseButton::Left, true, false) => (WM_LBUTTONDOWN, 0u16),
            (MouseButton::Left, true, true) => (WM_LBUTTONDBLCLK, 0),
            (MouseButton::Left, false, _) => (WM_LBUTTONUP, 0),
            (MouseButton::Right, true, false) => (WM_RBUTTONDOWN, 0),
            (MouseButton::Right, true, true) => (WM_RBUTTONDBLCLK, 0),
            (MouseButton::Right, false, _) => (WM_RBUTTONUP, 0),
            (MouseButton::Middle, true, false) => (WM_MBUTTONDOWN, 0),
            (MouseButton::Middle, true, true) => (WM_MBUTTONDBLCLK, 0),
            (MouseButton::Middle, false, _) => (WM_MBUTTONUP, 0),
            (MouseButton::X1, true, false) => (WM_XBUTTONDOWN, XBUTTON1),
            (MouseButton::X1, true, true) => (WM_XBUTTONDBLCLK, XBUTTON1),
            (MouseButton::X1, false, _) => (WM_XBUTTONUP, XBUTTON1),
            (MouseButton::X2, true, false) => (WM_XBUTTONDOWN, XBUTTON2),
            (MouseButton::X2, true, true) => (WM_XBUTTONDBLCLK, XBUTTON2),
            (MouseButton::X2, false, _) => (WM_XBUTTONUP, XBUTTON2),
        };

        let wparam = self.buttons.to_wparam_flags() | ((extra_hi as u32) << 16);
        MouseMessage {
            msg,
            wparam,
            lparam: MouseMessage::pack_lparam(gx, gy),
            x: gx,
            y: gy,
        }
    }

    /// Handles vertical (`horizontal = false`) or horizontal (`horizontal = true`) wheel notches.
    /// `notches` is multiplied by `WHEEL_DELTA` (120).
    pub fn wheel_event(&self, notches: i16, horizontal: bool) -> MouseMessage {
        let (gx, gy) = self.position();
        let delta = notches.saturating_mul(WHEEL_DELTA);
        let wparam = self.buttons.to_wparam_flags() | (((delta as u16) as u32) << 16);
        MouseMessage {
            msg: if horizontal {
                WM_MOUSEHWHEEL
            } else {
                WM_MOUSEWHEEL
            },
            wparam,
            lparam: MouseMessage::pack_lparam(gx, gy),
            x: gx,
            y: gy,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send_aux_cmd(ctrl: &mut I8042Controller, byte: u8) {
        ctrl.write_command(0xD4);
        ctrl.write_data(byte);
    }

    #[test]
    fn i8042_intellimouse_wheel_and_explorer_knocks() {
        let mut ctrl = I8042Controller::new();
        // Reset mouse: ACK, AA, 00
        send_aux_cmd(&mut ctrl, 0xFF);
        assert_eq!(ctrl.read_data(), Some(PS2_ACK));
        assert_eq!(ctrl.read_data(), Some(PS2_SELF_TEST_OK));
        assert_eq!(ctrl.read_data(), Some(0x00));

        // Wheel knock: 200, 100, 80
        for &rate in &[200u8, 100, 80] {
            send_aux_cmd(&mut ctrl, 0xF3);
            assert_eq!(ctrl.read_data(), Some(PS2_ACK));
            send_aux_cmd(&mut ctrl, rate);
            assert_eq!(ctrl.read_data(), Some(PS2_ACK));
        }
        send_aux_cmd(&mut ctrl, 0xF2);
        assert_eq!(ctrl.read_data(), Some(PS2_ACK));
        assert_eq!(ctrl.read_data(), Some(0x03));
        assert_eq!(ctrl.mouse_mode, Ps2MouseMode::IntelliMouseWheel);

        // Explorer 5-button knock: 200, 200, 80
        for &rate in &[200u8, 200, 80] {
            send_aux_cmd(&mut ctrl, 0xF3);
            assert_eq!(ctrl.read_data(), Some(PS2_ACK));
            send_aux_cmd(&mut ctrl, rate);
            assert_eq!(ctrl.read_data(), Some(PS2_ACK));
        }
        send_aux_cmd(&mut ctrl, 0xF2);
        assert_eq!(ctrl.read_data(), Some(PS2_ACK));
        assert_eq!(ctrl.read_data(), Some(0x04));
        assert_eq!(ctrl.mouse_mode, Ps2MouseMode::IntelliMouseExplorer);
    }

    #[test]
    fn ps2_packet_encode_decode_and_aligned_eviction() {
        let pkt = Ps2MousePacket::from_screen_delta(
            MouseButtons {
                left: true,
                right: false,
                middle: true,
                x1: true,
                x2: false,
            },
            -17,
            24,
            -3,
        );
        let wire = pkt.encode(Ps2MouseMode::IntelliMouseExplorer);
        assert_eq!(wire.len(), 4);
        let decoded = Ps2MousePacket::decode(&wire, Ps2MouseMode::IntelliMouseExplorer).unwrap();
        assert_eq!(decoded.dx, -17);
        assert_eq!(decoded.dy_screen(), 24);
        assert_eq!(decoded.dz, -3);
        assert!(decoded.buttons.left && decoded.buttons.middle && decoded.buttons.x1);
        assert!(!decoded.buttons.right && !decoded.buttons.x2);

        // Test packet-aligned overflow eviction (capacity 12 bytes = 3 Explorer packets).
        let mut ctrl = I8042Controller::new();
        ctrl.mouse_mode = Ps2MouseMode::IntelliMouseExplorer;
        ctrl.mouse_reporting = true;
        ctrl.max_aux_packet_bytes = 12;

        for i in 1..=5i16 {
            let p = Ps2MousePacket::from_screen_delta(MouseButtons::default(), i, 0, 0);
            assert!(ctrl.inject_mouse_packet(p));
        }
        assert_eq!(ctrl.evicted_packets, 2);
        assert_eq!(ctrl.pending_bytes(), 12);

        // Remaining 3 packets must decode cleanly with dx = 3, 4, 5 (no byte misalignment!).
        for expected_dx in 3..=5i16 {
            let mut buf = [0u8; 4];
            for slot in &mut buf {
                *slot = ctrl.read_data().unwrap();
            }
            let d = Ps2MousePacket::decode(&buf, Ps2MouseMode::IntelliMouseExplorer).unwrap();
            assert_eq!(d.dx, expected_dx);
        }
    }

    #[test]
    fn viewport_letterbox_mapping_and_single_cursor_policy() {
        // Host 1920x1080 displaying 4:3 guest 800x600 -> pillarboxed (1440x1080 centered at x=240).
        let mut engine = MouseCursorEngine::new(1920.0, 1080.0, 800, 600);
        let rect = engine.mapper.content_rect();
        assert!((rect.x - 240.0).abs() < 1e-6);
        assert!((rect.width - 1440.0).abs() < 1e-6);
        assert!((rect.height - 1080.0).abs() < 1e-6);

        // In pillarbox bar (x=100) -> outside viewport -> HostOnly
        engine.move_host_absolute(100.0, 540.0);
        assert_eq!(engine.policy.owner(), CursorOwner::HostOnly);
        assert!(engine.policy.invariant_holds());

        // Inside guest display center (x=960, y=540) -> GuestOnly & exact center
        let msg = engine.move_host_absolute(960.0, 540.0);
        assert_eq!(engine.policy.owner(), CursorOwner::GuestOnly);
        assert!(engine.policy.invariant_holds());
        assert!((msg.x - 400).abs() <= 1);
        assert!((msg.y - 300).abs() <= 1);

        // Double-click detection + XButton + Wheel
        let m1 = engine.button_event(MouseButton::Left, true, 1000);
        assert_eq!(m1.msg, WM_LBUTTONDOWN);
        let _ = engine.button_event(MouseButton::Left, false, 1050);
        let m2 = engine.button_event(MouseButton::Left, true, 1200);
        assert_eq!(m2.msg, WM_LBUTTONDBLCLK);

        let mx = engine.button_event(MouseButton::X1, true, 1300);
        assert_eq!(mx.msg, WM_XBUTTONDOWN);
        assert_eq!((mx.wparam >> 16) as u16, XBUTTON1);

        let mw = engine.wheel_event(2, false);
        assert_eq!(mw.msg, WM_MOUSEWHEEL);
        assert_eq!(((mw.wparam >> 16) as u16) as i16, 240);
    }
}
