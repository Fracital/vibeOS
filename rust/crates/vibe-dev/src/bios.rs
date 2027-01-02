//! The HRT PC BIOS of src/dos/bios.ts: interrupt services reached through the `FE 38 id`
//! trap in the ROM stubs that the snapshot's RAM already holds (INT 08h/09h/10h/11h/12h/
//! 13h/15h/16h/1Ah/1Ch/33h/74h and the default IRET). Each handler reads and writes the
//! guest registers directly; results that the stub's IRET would overwrite (CF, ZF) are
//! patched into the stacked FLAGS, as DOSBox callbacks do.

use serde_json::Value;
use vibe_cpu::{Cpu, ES, SS};

use crate::machine::Hw;
use crate::snapshot::num;
use crate::svga::Svga;
use crate::vga::Vga;

pub const CB_INT08: u8 = 0x08;
pub const CB_INT09: u8 = 0x09;
pub const CB_INT10: u8 = 0x10;
pub const CB_INT11: u8 = 0x11;
pub const CB_INT12: u8 = 0x12;
pub const CB_INT13: u8 = 0x13;
pub const CB_INT15: u8 = 0x15;
pub const CB_INT16: u8 = 0x16;
pub const CB_INT1A: u8 = 0x1A;
pub const CB_INT1C: u8 = 0x1C;
pub const CB_INT33: u8 = 0x33;
pub const CB_INT74: u8 = 0x34;
pub const CB_RETF_SENTINEL: u8 = 0x3E;
pub const CB_DEFAULT_IRET: u8 = 0x3F;

const BIOS_ROM_SEG: u32 = 0xF000;
const INT10_PORT_TABLE_OFF: u32 = 0xF100;
const VBE_OEM_STR_OFF: u32 = 0xF200;
const VBE_MODE_LIST_OFF: u32 = 0xF220;
const VBE_OEM_STR_BYTES: &[u8] = b"Bochs VBE\0";
const INT74_CB_PTR_OFF: u32 = 0xEF80;
const INT74_ROM_OFF: u32 = 0xEF40;
const BIOS_ROM_FONT16_OFF: u32 = 0x8000;

/// Populates the HRT VBE OEM string (F000:F200) and 0xFFFF-terminated mode list (F000:F220)
/// so INT 10h AX=4F00h never points into option-ROM machine code at C000:0100/C000:0140.
fn ensure_vbe_rom_tables(ram: &mut [u8]) {
	let oem_phys = ((BIOS_ROM_SEG << 4) + VBE_OEM_STR_OFF) as usize;
	let list_phys = ((BIOS_ROM_SEG << 4) + VBE_MODE_LIST_OFF) as usize;
	let list_len = (VBE_MODES.len() + 1) * 2;
	if ram.len() < list_phys + list_len {
		return;
	}
	if &ram[oem_phys..oem_phys + VBE_OEM_STR_BYTES.len()] != VBE_OEM_STR_BYTES {
		ram[oem_phys..oem_phys + VBE_OEM_STR_BYTES.len()].copy_from_slice(VBE_OEM_STR_BYTES);
	}
	let term_phys = list_phys + VBE_MODES.len() * 2;
	if ram[term_phys..term_phys + 2] != [0xFF, 0xFF] {
		for (i, m) in VBE_MODES.iter().enumerate() {
			let at = list_phys + i * 2;
			ram[at..at + 2].copy_from_slice(&m.0.to_le_bytes());
		}
		ram[term_phys..term_phys + 2].copy_from_slice(&0xFFFFu16.to_le_bytes());
	}
}

/// Populates the HRT 8x16 VGA font table at F000:8000 (0xF8000..0xF8FFF) so
/// INT 10h AX=1130h never points at unpopulated F000:FA6E (which overflows past
/// 0xFFFFF into HMA code when guests copy 256 * 16 bytes into VGA plane 2).
fn ensure_vga_font16_rom_table(ram: &mut [u8]) {
	let phys = ((BIOS_ROM_SEG << 4) + BIOS_ROM_FONT16_OFF) as usize;
	let font = &crate::vga::FONT_8X16;
	if let Some(dst) = ram.get_mut(phys..phys + font.len()) {
		if dst != font {
			dst.copy_from_slice(font);
		}
	}
}

const BDA_EQUIPMENT: usize = 0x410;
const BDA_MEM_KB: usize = 0x413;
const BDA_KBD_SHIFT1: usize = 0x417;
const BDA_KBD_SHIFT2: usize = 0x418;
const BDA_KBD_HEAD: usize = 0x41A;
const BDA_KBD_TAIL: usize = 0x41C;
const BDA_VIDEO_MODE: usize = 0x449;
const BDA_VIDEO_COLS: usize = 0x44A;
const BDA_CURSOR_POS: usize = 0x450;
const BDA_CURSOR_SHAPE: usize = 0x460;
const BDA_ACTIVE_PAGE: usize = 0x462;
const BDA_TIMER_TICKS: usize = 0x46C;
const BDA_TIMER_MIDNIGHT: usize = 0x470;
const BDA_EBDA_SEG: usize = 0x40E;
const BDA_KBD_BUF_PTR_START: usize = 0x480;
const BDA_KBD_BUF_PTR_END: usize = 0x482;
const BDA_KBD_SHIFT3: usize = 0x496;
const BDA_KBD_E1_PREFIX: u8 = 0x01;
const BDA_KBD_E0_PREFIX: u8 = 0x02;

const SCANCODE_TO_ASCII: [u8; 0x59] = {
	let mut t = [0u8; 0x59];
	let pairs: [(usize, u8); 56] = [
		(0x01, 0x1B), (0x02, b'1'), (0x03, b'2'), (0x04, b'3'), (0x05, b'4'), (0x06, b'5'), (0x07, b'6'), (0x08, b'7'),
		(0x09, b'8'), (0x0A, b'9'), (0x0B, b'0'), (0x0C, b'-'), (0x0D, b'='), (0x0E, 0x08), (0x0F, 0x09), (0x10, b'q'),
		(0x11, b'w'), (0x12, b'e'), (0x13, b'r'), (0x14, b't'), (0x15, b'y'), (0x16, b'u'), (0x17, b'i'), (0x18, b'o'),
		(0x19, b'p'), (0x1A, b'['), (0x1B, b']'), (0x1C, 0x0D), (0x1E, b'a'), (0x1F, b's'), (0x20, b'd'), (0x21, b'f'),
		(0x22, b'g'), (0x23, b'h'), (0x24, b'j'), (0x25, b'k'), (0x26, b'l'), (0x27, b';'), (0x28, b'\''), (0x29, b'`'),
		(0x2B, b'\\'), (0x2C, b'z'), (0x2D, b'x'), (0x2E, b'c'), (0x2F, b'v'), (0x30, b'b'), (0x31, b'n'), (0x32, b'm'),
		(0x33, b','), (0x34, b'.'), (0x35, b'/'), (0x37, b'*'), (0x39, b' '), (0x4A, b'-'), (0x4E, b'+'), (0x00, 0),
	];
	let mut i = 0;
	while i < pairs.len() {
		t[pairs[i].0] = pairs[i].1;
		i += 1;
	}
	t
};

const SCANCODE_TO_ASCII_SHIFTED: [u8; 0x59] = {
	let mut t = [0u8; 0x59];
	let pairs: [(usize, u8); 56] = [
		(0x01, 0x1B), (0x02, b'!'), (0x03, b'@'), (0x04, b'#'), (0x05, b'$'), (0x06, b'%'), (0x07, b'^'), (0x08, b'&'),
		(0x09, b'*'), (0x0A, b'('), (0x0B, b')'), (0x0C, b'_'), (0x0D, b'+'), (0x0E, 0x08), (0x0F, 0x00), (0x10, b'Q'),
		(0x11, b'W'), (0x12, b'E'), (0x13, b'R'), (0x14, b'T'), (0x15, b'Y'), (0x16, b'U'), (0x17, b'I'), (0x18, b'O'),
		(0x19, b'P'), (0x1A, b'{'), (0x1B, b'}'), (0x1C, 0x0D), (0x1E, b'A'), (0x1F, b'S'), (0x20, b'D'), (0x21, b'F'),
		(0x22, b'G'), (0x23, b'H'), (0x24, b'J'), (0x25, b'K'), (0x26, b'L'), (0x27, b':'), (0x28, b'"'), (0x29, b'~'),
		(0x2B, b'|'), (0x2C, b'Z'), (0x2D, b'X'), (0x2E, b'C'), (0x2F, b'V'), (0x30, b'B'), (0x31, b'N'), (0x32, b'M'),
		(0x33, b'<'), (0x34, b'>'), (0x35, b'?'), (0x37, b'*'), (0x39, b' '), (0x4A, b'-'), (0x4E, b'+'), (0x00, 0),
	];
	let mut i = 0;
	while i < pairs.len() {
		t[pairs[i].0] = pairs[i].1;
		i += 1;
	}
	t
};

fn to_bcd(n: u32) -> u8 {
	((((n / 10) % 10) << 4) | (n % 10)) as u8
}

// ---- register access in the Cpu16 style of bios.ts ----

fn r16(c: &Cpu, i: usize) -> u16 {
	c.gpr[i] as u16
}
fn set16(c: &mut Cpu, i: usize, v: u16) {
	c.gpr[i] = (c.gpr[i] & !0xFFFF) | v as u64;
}
fn lo(c: &Cpu, i: usize) -> u8 {
	c.gpr[i] as u8
}
fn hi(c: &Cpu, i: usize) -> u8 {
	(c.gpr[i] >> 8) as u8
}
fn set_lo(c: &mut Cpu, i: usize, v: u8) {
	c.gpr[i] = (c.gpr[i] & !0xFF) | v as u64;
}
fn set_hi(c: &mut Cpu, i: usize, v: u8) {
	c.gpr[i] = (c.gpr[i] & !0xFF00) | ((v as u64) << 8);
}
const AX: usize = 0;
const CX: usize = 1;
const DX: usize = 2;
const BX: usize = 3;
const SP: usize = 4;
const BP: usize = 5;
const SI: usize = 6;
const DI: usize = 7;

/// Serialized INT 33h driver state size returned by AX=0015h (CuteMouse 1.9 layout).
pub const INT33_SAVE_STATE_SIZE: usize = 160;
const INT33_SAVE_MAGIC: [u8; 4] = *b"CT19";
pub const INT33_WHEEL_API_MAGIC: u16 = 0x574D; // 'WM'
pub const INT33_WHEEL_API_CAPS: u16 = 0x0001;  // bit 0 = vertical wheel supported
pub const INT33_CTM_MS_VERSION: u16 = 0x0705;  // CuteMouse 1.9 reported MS version 7.05
pub const INT33_ADVANCED_FUNCS_MASK: u16 = 0b0110_0100_0000_1100; // 26h, 27h, 2Ah, 31h, 32h

#[derive(Clone, Debug)]
pub struct MouseState {
	pub x: i32,
	pub y: i32,
	pub buttons: u8,
	pub wheel_delta: i8,
	pub min_x: i32,
	pub max_x: i32,
	pub min_y: i32,
	pub max_y: i32,
	pub cursor_visible: i32,
	pub cursor_type: u8,
	pub start_scan: u16,
	pub end_scan: u16,
	pub hotspot_x: i16,
	pub hotspot_y: i16,
	pub screen_mask: [u16; 16],
	pub cursor_mask: [u16; 16],
	pub mickey_x: i32,
	pub mickey_y: i32,
	pub mickey8_x: u16,
	pub mickey8_y: u16,
	pub double_speed: u16,
	pub rounderr_x: i32,
	pub rounderr_y: i32,
	pub user_mask: u16,
	pub user_seg: u16,
	pub user_off: u16,
	pub disabled: bool,
	pub display_page: u8,
	pub update_left: i32,
	pub update_top: i32,
	pub update_right: i32,
	pub update_bottom: i32,
	pub press_count: [u16; 3],
	pub release_count: [u16; 3],
	pub last_press_x: [i32; 3],
	pub last_press_y: [i32; 3],
	pub last_release_x: [i32; 3],
	pub last_release_y: [i32; 3],
}

const CTM_DEFAULT_SCREEN_MASK: [u16; 16] = [
	0b0011_1111_1111_1111, 0b0001_1111_1111_1111,
	0b0000_1111_1111_1111, 0b0000_0111_1111_1111,
	0b0000_0011_1111_1111, 0b0000_0001_1111_1111,
	0b0000_0000_1111_1111, 0b0000_0000_0111_1111,
	0b0000_0000_0011_1111, 0b0000_0000_0001_1111,
	0b0000_0001_1111_1111, 0b0000_0000_1111_1111,
	0b0011_0000_1111_1111, 0b1111_1000_0111_1111,
	0b1111_1000_0111_1111, 0b1111_1100_1111_1111,
];

const CTM_DEFAULT_CURSOR_MASK: [u16; 16] = [
	0b0000_0000_0000_0000, 0b0100_0000_0000_0000,
	0b0110_0000_0000_0000, 0b0111_0000_0000_0000,
	0b0111_1000_0000_0000, 0b0111_1100_0000_0000,
	0b0111_1110_0000_0000, 0b0111_1111_0000_0000,
	0b0111_1111_1000_0000, 0b0111_1100_0000_0000,
	0b0110_1100_0000_0000, 0b0100_0110_0000_0000,
	0b0000_0110_0000_0000, 0b0000_0011_0000_0000,
	0b0000_0011_0000_0000, 0b0000_0000_0000_0000,
];

impl Default for MouseState {
	fn default() -> Self {
		MouseState {
			x: 0,
			y: 0,
			buttons: 0,
			wheel_delta: 0,
			min_x: 0,
			max_x: 639,
			min_y: 0,
			max_y: 199,
			cursor_visible: -1,
			cursor_type: 0,
			start_scan: 0x77FF,
			end_scan: 0x7700,
			hotspot_x: 0,
			hotspot_y: 0,
			screen_mask: CTM_DEFAULT_SCREEN_MASK,
			cursor_mask: CTM_DEFAULT_CURSOR_MASK,
			mickey_x: 0,
			mickey_y: 0,
			mickey8_x: 8,
			mickey8_y: 16,
			double_speed: 64,
			rounderr_x: 0,
			rounderr_y: 0,
			user_mask: 0,
			user_seg: 0,
			user_off: 0,
			disabled: false,
			display_page: 0,
			update_left: 0,
			update_top: 0,
			update_right: -1,
			update_bottom: -1,
			press_count: [0; 3],
			release_count: [0; 3],
			last_press_x: [0; 3],
			last_press_y: [0; 3],
			last_release_x: [0; 3],
			last_release_y: [0; 3],
		}
	}
}

pub struct Bios {
	pub last_disk_status: u8,
	pub current_vbe_mode: u16,
	pub console_output: String,
	pub mouse: MouseState,
	/// When true, the host DOM renders the cursor and INT 33h never writes a text-cell block into VRAM.
	pub host_dom_cursor_active: bool,
	mouse_custom_bounds: bool,
	cursor_drawn: bool,
	cursor_drawn_cell: Option<usize>,
	cursor_saved_attr: u8,
	/// Pending INT 33h AX=000Ch user callback event mask queued by mouse movement or button edges.
	pub pending_mouse_event_mask: u16,
	pub ps2_handler_seg: u16,
	pub ps2_handler_off: u16,
	pub ps2_packet_size: usize,
	pub ps2_packet_buf: Vec<u8>,
	/// Callback ids that hit no handler, for diagnostics.
	pub unknown_callbacks: Vec<u8>,
}

impl Default for Bios {
	fn default() -> Self {
		Bios {
			last_disk_status: 0,
			current_vbe_mode: 3,
			console_output: String::new(),
			mouse: MouseState::default(),
			host_dom_cursor_active: true,
			mouse_custom_bounds: false,
			cursor_drawn: false,
			cursor_drawn_cell: None,
			cursor_saved_attr: 0,
			pending_mouse_event_mask: 0,
			ps2_handler_seg: 0,
			ps2_handler_off: 0,
			ps2_packet_size: 3,
			ps2_packet_buf: Vec::new(),
			unknown_callbacks: Vec::new(),
		}
	}
}

impl Bios {
	pub fn import_state(&mut self, v: &Value) {
		self.last_disk_status = num(v, "lastDiskStatus") as u8;
		self.current_vbe_mode = num(v, "currentVbeMode") as u16;
		self.console_output = v["consoleOutput"].as_str().unwrap_or("").to_string();
		self.ps2_handler_seg = num(v, "ps2HandlerSeg") as u16;
		self.ps2_handler_off = num(v, "ps2HandlerOff") as u16;
		self.ps2_packet_size = (num(v, "ps2PacketSize") as usize).clamp(1, 8);
		if v["ps2PacketSize"].is_null() {
			self.ps2_packet_size = 3;
		}
		self.ps2_packet_buf = crate::snapshot::bytes(v, "ps2PacketBuf");
		let m = &v["mouse"];
		if m.is_object() {
			let arr_u16 = |k: &str| -> [u16; 3] {
				let mut out = [0u16; 3];
				if let Some(a) = m[k].as_array() {
					for i in 0..3 {
						if let Some(n) = a.get(i).and_then(|x| x.as_u64()) {
							out[i] = n as u16;
						}
					}
				}
				out
			};
			let arr_i32 = |k: &str| -> [i32; 3] {
				let mut out = [0i32; 3];
				if let Some(a) = m[k].as_array() {
					for i in 0..3 {
						if let Some(n) = a.get(i).and_then(|x| x.as_i64()) {
							out[i] = n as i32;
						}
					}
				}
				out
			};
			self.mouse = MouseState {
				x: m["x"].as_i64().unwrap_or(0) as i32,
				y: m["y"].as_i64().unwrap_or(0) as i32,
				buttons: num(m, "buttons") as u8,
				wheel_delta: m["wheelDelta"].as_i64().unwrap_or(0) as i8,
				min_x: m["minX"].as_i64().unwrap_or(0) as i32,
				max_x: m["maxX"].as_i64().unwrap_or(639) as i32,
				min_y: m["minY"].as_i64().unwrap_or(0) as i32,
				max_y: m["maxY"].as_i64().unwrap_or(199) as i32,
				cursor_visible: m["cursorVisible"].as_i64().unwrap_or(-1) as i32,
				cursor_type: m["cursorType"].as_u64().unwrap_or(0) as u8,
				start_scan: m["startScan"].as_u64().unwrap_or(0x77FF) as u16,
				end_scan: m["endScan"].as_u64().unwrap_or(0x7700) as u16,
				hotspot_x: m["hotspotX"].as_i64().unwrap_or(0) as i16,
				hotspot_y: m["hotspotY"].as_i64().unwrap_or(0) as i16,
				screen_mask: CTM_DEFAULT_SCREEN_MASK,
				cursor_mask: CTM_DEFAULT_CURSOR_MASK,
				mickey_x: m["mickeyX"].as_i64().unwrap_or(0) as i32,
				mickey_y: m["mickeyY"].as_i64().unwrap_or(0) as i32,
				mickey8_x: m["mickey8X"].as_u64().unwrap_or(8).max(1) as u16,
				mickey8_y: m["mickey8Y"].as_u64().unwrap_or(16).max(1) as u16,
				double_speed: m["doubleSpeed"].as_u64().unwrap_or(64) as u16,
				rounderr_x: m["rounderrX"].as_i64().unwrap_or(0) as i32,
				rounderr_y: m["rounderrY"].as_i64().unwrap_or(0) as i32,
				user_mask: num(m, "userMask") as u16,
				user_seg: num(m, "userSeg") as u16,
				user_off: num(m, "userOff") as u16,
				disabled: m["disabled"].as_bool().unwrap_or(false),
				display_page: m["displayPage"].as_u64().unwrap_or(0) as u8,
				update_left: 0,
				update_top: 0,
				update_right: -1,
				update_bottom: -1,
				press_count: arr_u16("pressCount"),
				release_count: arr_u16("releaseCount"),
				last_press_x: arr_i32("lastPressX"),
				last_press_y: arr_i32("lastPressY"),
				last_release_x: arr_i32("lastReleaseX"),
				last_release_y: arr_i32("lastReleaseY"),
			};
		}
		self.cursor_drawn = false;
		self.cursor_drawn_cell = None;
		self.pending_mouse_event_mask = 0;
	}

	pub fn export_state(&self) -> Value {
		serde_json::json!({
			"lastDiskStatus": self.last_disk_status,
			"currentVbeMode": self.current_vbe_mode,
			"consoleOutput": self.console_output,
			"ps2HandlerSeg": self.ps2_handler_seg,
			"ps2HandlerOff": self.ps2_handler_off,
			"ps2PacketSize": self.ps2_packet_size,
			"ps2PacketBuf": self.ps2_packet_buf,
			"mouse": {
				"x": self.mouse.x,
				"y": self.mouse.y,
				"buttons": self.mouse.buttons,
				"wheelDelta": self.mouse.wheel_delta,
				"minX": self.mouse.min_x,
				"maxX": self.mouse.max_x,
				"minY": self.mouse.min_y,
				"maxY": self.mouse.max_y,
				"cursorVisible": self.mouse.cursor_visible,
				"cursorType": self.mouse.cursor_type,
				"startScan": self.mouse.start_scan,
				"endScan": self.mouse.end_scan,
				"hotspotX": self.mouse.hotspot_x,
				"hotspotY": self.mouse.hotspot_y,
				"mickeyX": self.mouse.mickey_x,
				"mickeyY": self.mouse.mickey_y,
				"mickey8X": self.mouse.mickey8_x,
				"mickey8Y": self.mouse.mickey8_y,
				"doubleSpeed": self.mouse.double_speed,
				"rounderrX": self.mouse.rounderr_x,
				"rounderrY": self.mouse.rounderr_y,
				"userMask": self.mouse.user_mask,
				"userSeg": self.mouse.user_seg,
				"userOff": self.mouse.user_off,
				"disabled": self.mouse.disabled,
				"displayPage": self.mouse.display_page,
				"pressCount": self.mouse.press_count,
				"releaseCount": self.mouse.release_count,
				"lastPressX": self.mouse.last_press_x,
				"lastPressY": self.mouse.last_press_y,
				"lastReleaseX": self.mouse.last_release_x,
				"lastReleaseY": self.mouse.last_release_y,
			},
		})
	}

	pub fn is_host_dom_cursor_active(&self) -> bool {
		self.host_dom_cursor_active
	}

	pub fn is_cursor_drawn_by_guest(&self) -> bool {
		!self.host_dom_cursor_active && self.mouse.cursor_visible >= 0
	}

	pub fn set_host_dom_cursor_active(&mut self, active: bool, ram: &mut [u8], vga: &mut Vga, svga_enabled: bool) {
		if self.host_dom_cursor_active == active {
			if active {
				self.erase_mouse_cursor(ram, vga);
			}
			return;
		}
		self.host_dom_cursor_active = active;
		if active {
			self.erase_mouse_cursor(ram, vga);
		} else if self.mouse.cursor_visible >= 0 {
			self.draw_mouse_cursor(ram, vga, svga_enabled);
		}
	}

	pub fn sync_mouse_bounds_to_video_mode(&mut self, vga: &Vga, svga: &Svga) {
		if self.mouse_custom_bounds {
			return;
		}
		let m = &mut self.mouse;
		m.min_x = 0;
		m.min_y = 0;
		if !svga.is_enabled() && vga.is_text_mode() {
			m.max_x = (vga.text_cols.max(1) as i32 * 8 - 1).max(639);
			m.max_y = (vga.text_rows.max(1) as i32 * 8 - 1).max(199);
		} else {
			let sw = if svga.is_enabled() { svga.xres } else { vga.width } as i32;
			let sh = if svga.is_enabled() { svga.yres } else { vga.height } as i32;
			m.max_x = (sw - 1).max(639);
			m.max_y = (sh - 1).max(199);
		}
		m.x = m.x.clamp(m.min_x, m.max_x);
		m.y = m.y.clamp(m.min_y, m.max_y);
	}

	pub fn erase_mouse_cursor(&mut self, ram: &mut [u8], vga: &mut Vga) {
		if let Some(cell) = self.cursor_drawn_cell.take() {
			if self.cursor_drawn {
				let attr_addr = 0xB8000 + cell * 2 + 1;
				if attr_addr < ram.len() {
					ram[attr_addr] = self.cursor_saved_attr;
					vga.dirty = true;
				}
			}
		}
		self.cursor_drawn = false;
	}

	/// Draws the INT 33h text-mode inverted-cell block cursor ONLY when host_dom_cursor_active is false.
	/// When host_dom_cursor_active is true, guarantees zero VRAM writes into 0xB8000.
	pub fn draw_mouse_cursor(&mut self, ram: &mut [u8], vga: &mut Vga, svga_enabled: bool) {
		if self.host_dom_cursor_active || self.mouse.cursor_visible < 0 {
			self.erase_mouse_cursor(ram, vga);
			return;
		}
		if svga_enabled || !vga.is_text_mode() {
			self.erase_mouse_cursor(ram, vga);
			return;
		}
		let cols = vga.text_cols.max(1) as usize;
		let rows = vga.text_rows.max(1) as usize;
		let col = (self.mouse.x / 8).clamp(0, cols as i32 - 1) as usize;
		let row = (self.mouse.y / 8).clamp(0, rows as i32 - 1) as usize;
		let cell = row * cols + col;
		if self.cursor_drawn && self.cursor_drawn_cell == Some(cell) {
			return;
		}
		self.erase_mouse_cursor(ram, vga);
		let attr_addr = 0xB8000 + cell * 2 + 1;
		if attr_addr < ram.len() {
			self.cursor_saved_attr = ram[attr_addr];
			ram[attr_addr] = self.cursor_saved_attr ^ 0x77;
			self.cursor_drawn = true;
			self.cursor_drawn_cell = Some(cell);
			vga.dirty = true;
		}
	}

	/// Updates INT 33h mouse coordinates, button press/release counters, mickey deltas,
	/// and queues any matching AX=000Ch user callback event mask.
	pub fn update_mouse_state(&mut self, x: f64, y: f64, screen_w: u32, screen_h: u32, buttons: u8) -> u16 {
		let m = &mut self.mouse;
		let max_x = m.max_x.max(m.min_x);
		let max_y = m.max_y.max(m.min_y);
		let mapped_x = if screen_w > 1 {
			let span = (max_x - m.min_x) as f64;
			m.min_x as f64 + (x.clamp(0.0, (screen_w - 1) as f64) / (screen_w - 1) as f64) * span
		} else {
			x
		};
		let mapped_y = if screen_h > 1 {
			let span = (max_y - m.min_y) as f64;
			m.min_y as f64 + (y.clamp(0.0, (screen_h - 1) as f64) / (screen_h - 1) as f64) * span
		} else {
			y
		};
		let clamped_x = (mapped_x.round() as i32).clamp(m.min_x, max_x);
		let clamped_y = (mapped_y.round() as i32).clamp(m.min_y, max_y);
		let new_buttons = buttons & 0x07;

		let dx = clamped_x - m.x;
		let dy = clamped_y - m.y;
		m.mickey_x = m.mickey_x.saturating_add(dx);
		m.mickey_y = m.mickey_y.saturating_add(dy);

		let mut event_mask: u16 = 0;
		if dx != 0 || dy != 0 {
			event_mask |= 0x0001;
		}
		for b in 0..3 {
			let bit = 1u8 << b;
			let was_down = (m.buttons & bit) != 0;
			let is_down = (new_buttons & bit) != 0;
			if !was_down && is_down {
				m.press_count[b] = m.press_count[b].wrapping_add(1);
				m.last_press_x[b] = clamped_x;
				m.last_press_y[b] = clamped_y;
				event_mask |= match b { 0 => 0x0002, 1 => 0x0008, _ => 0x0020 };
			} else if was_down && !is_down {
				m.release_count[b] = m.release_count[b].wrapping_add(1);
				m.last_release_x[b] = clamped_x;
				m.last_release_y[b] = clamped_y;
				event_mask |= match b { 0 => 0x0004, 1 => 0x0010, _ => 0x0040 };
			}
		}

		m.x = clamped_x;
		m.y = clamped_y;
		m.buttons = new_buttons;

		if (event_mask & m.user_mask) != 0 && (m.user_seg != 0 || m.user_off != 0) {
			self.pending_mouse_event_mask |= event_mask & m.user_mask;
		}
		event_mask
	}

	/// The INT 74h ROM stub of bios.ts, rewritten on every restore as PcBios.importState does:
	/// states saved before its EOI-ordering fix carry a stub that sends EOI and calls the HRT
	/// callback without reading 0x64/0x60 first, so the 8042 queue fills, the guest's mouse
	/// driver never sees a byte and the pointer is dead (Windows 3.1 and 9x VMOUSE trap the
	/// reads in V86 mode and need them).
	pub fn refresh_rom_stubs(&self, ram: &mut [u8]) {
		let ptr = INT74_CB_PTR_OFF as u16;
		let stub: [u8; 62] = [
			0x50, 0x53, 0x51, 0x52, // push ax, bx, cx, dx
			0x56, 0x57, 0x55, // push si, di, bp
			0x1E, 0x06, // push ds, es
			0xE4, 0x64, // in al, 0x64
			0x24, 0x21, // and al, 0x21 (OBF + AUX)
			0x3C, 0x21, // cmp al, 0x21
			0x75, 0x1D, // jne eoi_only
			0xE4, 0x60, // in al, 0x60
			0x50, // push ax (the byte survives the EOI)
			0xB0, 0x20, // mov al, 0x20
			0xE6, 0xA0, // out 0xA0, al
			0xE6, 0x20, // out 0x20, al
			0x58, // pop ax
			0xFE, 0x38, CB_INT74, // HRT callback: consumes AL, CF=1 with a full packet and a handler
			0x73, 0x14, // jnc done
			0x50, 0x53, 0x51, 0x52, // push status, dx, dy, z
			0x2E, 0xFF, 0x1E, ptr as u8, (ptr >> 8) as u8, // call far cs:[INT74_CB_PTR_OFF]
			0x83, 0xC4, 0x08, // add sp, 8
			0xEB, 0x06, // jmp short done
			0xB0, 0x20, // eoi_only: mov al, 0x20
			0xE6, 0xA0, // out 0xA0, al
			0xE6, 0x20, // out 0x20, al
			0x07, 0x1F, // done: pop es, ds
			0x5D, 0x5F, 0x5E, // pop bp, di, si
			0x5A, 0x59, 0x5B, 0x58, // pop dx, cx, bx, ax
			0xCF, // iret
		];
		let at = ((BIOS_ROM_SEG << 4) + INT74_ROM_OFF) as usize;
		if let Some(dst) = ram.get_mut(at..at + stub.len()) {
			dst.copy_from_slice(&stub);
		}
	}

	/// Populates the IVT, BIOS Data Area (BDA), VGA mode 03h text buffer, and HRT BIOS ROM
	/// stubs at `0xF0000..0xFFFFF` for a cold-booted machine without an external BIOS ROM.
	pub fn install(
		&mut self,
		ram: &mut [u8],
		vga: &mut crate::vga::Vga,
		disks: &std::collections::HashMap<u8, crate::disk::Disk>,
	) {
		if ram.len() < 0x10_0000 {
			return;
		}
		let write_rom = |ram: &mut [u8], off: u32, bytes: &[u8]| {
			let phys = ((BIOS_ROM_SEG << 4) + (off & 0xFFFF)) as usize;
			if let Some(dst) = ram.get_mut(phys..phys + bytes.len()) {
				dst.copy_from_slice(bytes);
			}
		};
		let set_ivt = |ram: &mut [u8], vec: u8, seg: u16, off: u16| {
			let base = (vec as usize) * 4;
			ram[base..base + 2].copy_from_slice(&off.to_le_bytes());
			ram[base + 2..base + 4].copy_from_slice(&seg.to_le_bytes());
		};
		let install_cb = |ram: &mut [u8], vec: u8, cb_id: u8| {
			let off = 0x1000u32 + (cb_id as u32) * 8;
			let stub = [0xFE, 0x38, cb_id, 0xCF];
			write_rom(ram, off, &stub);
			set_ivt(ram, vec, BIOS_ROM_SEG as u16, off as u16);
		};

		// Default IRET stub for all 256 interrupt vectors.
		let def_off = 0x1000u32 + (CB_DEFAULT_IRET as u32) * 8;
		write_rom(ram, def_off, &[0xFE, 0x38, CB_DEFAULT_IRET, 0xCF]);
		for vec in 0..=255u8 {
			set_ivt(ram, vec, BIOS_ROM_SEG as u16, def_off as u16);
		}

		// Default specific-EOI stubs for unclaimed hardware IRQs (2-7, 8-11, 13-15).
		const HWIRQ_DEFAULT_ROM_OFF: u32 = 0xF400;
		const HWIRQ_DEFAULT_STUB_SIZE: u32 = 16;
		const HWIRQ_IRQS: [u8; 13] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15];
		for irq in HWIRQ_IRQS {
			let off = HWIRQ_DEFAULT_ROM_OFF + (irq as u32) * HWIRQ_DEFAULT_STUB_SIZE;
			if irq < 8 {
				write_rom(ram, off, &[0x50, 0xB0, 0x60 | irq, 0xE6, 0x20, 0x58, 0xCF]);
				set_ivt(ram, 0x08 + irq, BIOS_ROM_SEG as u16, off as u16);
			} else {
				write_rom(
					ram,
					off,
					&[0x50, 0xB0, 0x60 | (irq - 8), 0xE6, 0xA0, 0xB0, 0x62, 0xE6, 0x20, 0x58, 0xCF],
				);
				set_ivt(ram, 0x70 + (irq - 8), BIOS_ROM_SEG as u16, off as u16);
			}
		}

		// INT 08h (IRQ 0): HRT tick update, EOI, INT 1Ch, IRET.
		const INT08_ROM_OFF: u32 = 0xFEA5;
		write_rom(ram, INT08_ROM_OFF, &[0xFE, 0x38, CB_INT08, 0x50, 0xB0, 0x20, 0xE6, 0x20, 0x58, 0xCD, 0x1C, 0xCF]);
		set_ivt(ram, 0x08, BIOS_ROM_SEG as u16, INT08_ROM_OFF as u16);

		// INT 09h (IRQ 1): HRT scancode translate/enqueue, EOI, IRET.
		const INT09_ROM_OFF: u32 = 0xE987;
		write_rom(ram, INT09_ROM_OFF, &[0xFE, 0x38, CB_INT09, 0x50, 0xB0, 0x20, 0xE6, 0x20, 0x58, 0xCF]);
		set_ivt(ram, 0x09, BIOS_ROM_SEG as u16, INT09_ROM_OFF as u16);

		// INT 10h: HRT video BIOS + real OUT DX, AX loop for port table at cs:[0xF100].
		const INT10_ROM_OFF: u32 = 0xF065;
		write_rom(
			ram,
			INT10_ROM_OFF,
			&[
				0xFE, 0x38, CB_INT10,
				0x2E, 0x83, 0x3E, 0x00, 0xF1, 0x00,
				0x74, 0x1A,
				0x50, 0x52, 0x56,
				0xBE, 0x00, 0xF1,
				0x2E, 0x8B, 0x14,
				0x85, 0xD2,
				0x74, 0x0A,
				0x2E, 0x8B, 0x44, 0x02,
				0xEF,
				0x83, 0xC6, 0x04,
				0xEB, 0xEF,
				0x5E, 0x5A, 0x58,
				0xCF,
			],
		);
		write_rom(ram, INT10_PORT_TABLE_OFF, &[0, 0]);
		ensure_vbe_rom_tables(ram);
		ensure_vga_font16_rom_table(ram);
		set_ivt(ram, 0x10, BIOS_ROM_SEG as u16, INT10_ROM_OFF as u16);

		install_cb(ram, 0x11, CB_INT11);
		install_cb(ram, 0x12, CB_INT12);

		// INT 13h: FDC DOR poke for floppy 0 + HRT INT 13h + IRET.
		const INT13_ROM_OFF: u32 = 0xEC59;
		write_rom(
			ram,
			INT13_ROM_OFF,
			&[
				0xF6, 0xC2, 0x80,
				0x75, 0x0F,
				0x80, 0xFA, 0x00,
				0x75, 0x0A,
				0x50, 0x52,
				0xB0, 0x1C,
				0xBA, 0xF2, 0x03,
				0xEE,
				0x5A, 0x58,
				0xFE, 0x38, CB_INT13,
				0xCF,
			],
		);
		set_ivt(ram, 0x13, BIOS_ROM_SEG as u16, INT13_ROM_OFF as u16);

		install_cb(ram, 0x15, CB_INT15);
		install_cb(ram, 0x16, CB_INT16);
		install_cb(ram, 0x1A, CB_INT1A);
		install_cb(ram, 0x1C, CB_INT1C);
		install_cb(ram, 0x33, CB_INT33);

		// INT 74h (IRQ 12): PS/2 mouse BIOS stub.
		self.refresh_rom_stubs(ram);
		set_ivt(ram, 0x74, BIOS_ROM_SEG as u16, INT74_ROM_OFF as u16);

		// System configuration table at F000:E6F5 for INT 15h AH=C0h.
		write_rom(ram, 0xE6F5, &[0x08, 0x00, 0xFC, 0x01, 0x00, 0x70, 0x00, 0x00, 0x00, 0x00]);
		// Fixed Disk Parameter Tables (FDPT) at IBM AT standard offsets F000:E401 (INT 41h)
		// and F000:E411 (INT 46h) so CMOS type 47 drives expose real CHS geometry.
		let install_fdpt = |ram: &mut [u8], drive: u8, rom_off: u32, vec: u8| {
			if let Some(d) = disks.get(&drive) {
				let g = d.geometry;
				let cyl = g.cylinders.min(0xFFFF) as u16;
				let heads = g.heads.min(0xFF) as u8;
				let spt = g.sectors_per_track.min(0xFF) as u8;
				let ctl = if heads > 8 { 0x08 } else { 0x00 };
				let mut fdpt = [0u8; 16];
				fdpt[0..2].copy_from_slice(&cyl.to_le_bytes());
				fdpt[2] = heads;
				fdpt[5..7].copy_from_slice(&0xFFFFu16.to_le_bytes());
				fdpt[8] = ctl;
				fdpt[12..14].copy_from_slice(&cyl.to_le_bytes());
				fdpt[14] = spt;
				write_rom(ram, rom_off, &fdpt);
				set_ivt(ram, vec, BIOS_ROM_SEG as u16, rom_off as u16);
			}
		};
		install_fdpt(ram, 0x80, 0xE401, 0x41);
		install_fdpt(ram, 0x81, 0xE411, 0x46);
		// BIOS date at F000:FFF5 and IBM AT model byte at F000:FFFE.
		write_rom(ram, 0xFFF5, b"01/01/99");
		write_rom(ram, 0xFFFE, &[0xFC]);
		// Fallback reset vector at F000:FFF0 (far jmp 0000:7C00).
		write_rom(ram, 0xFFF0, &[0xEA, 0x00, 0x7C, 0x00, 0x00]);

		// BIOS Data Area (0x0400..0x04FF).
		ram[0x0400..0x0500].fill(0);
		ram[BDA_EBDA_SEG..BDA_EBDA_SEG + 2].copy_from_slice(&0x9FC0u16.to_le_bytes());
		let floppies = (disks.contains_key(&0x00) as u16) + (disks.contains_key(&0x01) as u16);
		let mut equip: u16 = 0x0026; // FPU + PS/2 mouse + 80x25 color video
		if floppies > 0 {
			equip |= 0x0001 | ((floppies - 1) << 6);
		}
		ram[BDA_EQUIPMENT..BDA_EQUIPMENT + 2].copy_from_slice(&equip.to_le_bytes());
		ram[BDA_MEM_KB..BDA_MEM_KB + 2].copy_from_slice(&639u16.to_le_bytes());
		ram[BDA_KBD_HEAD..BDA_KBD_HEAD + 2].copy_from_slice(&0x001Eu16.to_le_bytes());
		ram[BDA_KBD_TAIL..BDA_KBD_TAIL + 2].copy_from_slice(&0x001Eu16.to_le_bytes());
		ram[BDA_KBD_BUF_PTR_START..BDA_KBD_BUF_PTR_START + 2].copy_from_slice(&0x001Eu16.to_le_bytes());
		ram[BDA_KBD_BUF_PTR_END..BDA_KBD_BUF_PTR_END + 2].copy_from_slice(&0x003Eu16.to_le_bytes());
		// Bit 4 = 101/102-key enhanced keyboard installed (read by ntdetect.com to enumerate *PNP030b).
		ram[0x0496] = 0x10;
		let hdd_count = disks.keys().filter(|&&d| (0x80..0xE0).contains(&d)).count().min(255) as u8;
		ram[0x0475] = hdd_count;

		// Initialize standard 80x25 VGA color text mode 03h (clears 0xB8000 and sets BDA video fields).
		vga.set_mode(ram, 0x03);
		self.current_vbe_mode = 0x0003;
	}

	/// Dispatches a `FE 38 id` trap. Unknown ids are recorded and treated as no-ops so a
	/// snapshot with an HRT service this port lacks keeps running.
	pub fn callback(&mut self, cpu: &mut Cpu, hw: &mut Hw, id: u8) -> bool {
		match id {
			CB_INT08 => self.int08(hw),
			CB_INT09 => self.int09(hw),
			CB_INT10 => self.int10(cpu, hw),
			CB_INT11 => set16(cpu, AX, hw.r16(BDA_EQUIPMENT)),
			CB_INT12 => set16(cpu, AX, hw.r16(BDA_MEM_KB)),
			CB_INT13 => self.int13(cpu, hw),
			CB_INT15 => self.int15(cpu, hw),
			CB_INT16 => self.int16(cpu, hw),
			CB_INT1A => self.int1a(cpu, hw),
			CB_INT1C | CB_DEFAULT_IRET | CB_RETF_SENTINEL => {}
			CB_INT33 => self.int33(cpu, hw),
			CB_INT74 => self.int74(cpu, hw),
			_ => {
				if !self.unknown_callbacks.contains(&id) {
					self.unknown_callbacks.push(id);
				}
			}
		}
		true
	}

	// ---- flags of the interrupted code, on the IRET frame at SS:SP ----

	fn stacked_flag(cpu: &mut Cpu, hw: &mut Hw, bit: u64, on: bool) {
		if on {
			cpu.rflags |= bit;
		} else {
			cpu.rflags &= !bit;
		}
		let sp = (cpu.gpr[SP] as u16).wrapping_add(4) as u64;
		let lin = cpu.seg[SS].base.wrapping_add(sp);
		let mut b = [0u8; 2];
		cpu.read_linear(hw, lin, &mut b);
		let mut f = u16::from_le_bytes(b);
		if on {
			f |= bit as u16;
		} else {
			f &= !(bit as u16);
		}
		cpu.write_linear(hw, lin, &f.to_le_bytes());
	}

	fn set_cf(cpu: &mut Cpu, hw: &mut Hw, cf: bool) {
		Self::stacked_flag(cpu, hw, 1, cf);
	}

	fn set_zf(cpu: &mut Cpu, hw: &mut Hw, zf: bool) {
		Self::stacked_flag(cpu, hw, 0x40, zf);
	}

	fn es_lin(cpu: &Cpu, off: u16) -> u64 {
		cpu.seg[ES].base.wrapping_add(off as u64)
	}

	// ---- INT 08h / 09h ----

	fn int08(&mut self, hw: &mut Hw) {
		let mut t = hw.r32(BDA_TIMER_TICKS).wrapping_add(1);
		if t >= 0x18_00B0 {
			t = 0;
			hw.ram[BDA_TIMER_MIDNIGHT] = 1;
		}
		hw.w32(BDA_TIMER_TICKS, t);
	}

	fn int09(&mut self, hw: &mut Hw) {
		let sc = hw.chip.in8(0x60);
		if sc == 0xE0 {
			hw.ram[BDA_KBD_SHIFT3] |= BDA_KBD_E0_PREFIX;
			return;
		}
		if sc == 0xE1 {
			hw.ram[BDA_KBD_SHIFT3] |= BDA_KBD_E1_PREFIX;
			return;
		}
		let e0 = hw.ram[BDA_KBD_SHIFT3] & BDA_KBD_E0_PREFIX != 0;
		hw.ram[BDA_KBD_SHIFT3] &= !(BDA_KBD_E0_PREFIX | BDA_KBD_E1_PREFIX);
		let mut s1 = hw.ram[BDA_KBD_SHIFT1];
		let mut s2 = hw.ram[BDA_KBD_SHIFT2];
		match sc {
			0x2A => s1 |= 0x02,
			0xAA => s1 &= !0x02,
			0x36 => s1 |= 0x01,
			0xB6 => s1 &= !0x01,
			0x1D => {
				s1 |= 0x04;
				s2 |= 0x01;
			}
			0x9D => {
				s1 &= !0x04;
				s2 &= !0x01;
			}
			0x38 => {
				s1 |= 0x08;
				s2 |= 0x02;
			}
			0xB8 => {
				s1 &= !0x08;
				s2 &= !0x02;
			}
			0x3A => {
				if s2 & 0x40 == 0 {
					s1 ^= 0x40;
				}
				s2 |= 0x40;
			}
			0xBA => s2 &= !0x40,
			0x45 => {
				if s2 & 0x20 == 0 {
					s1 ^= 0x20;
				}
				s2 |= 0x20;
			}
			0xC5 => s2 &= !0x20,
			0x46 => {
				if s2 & 0x10 == 0 {
					s1 ^= 0x10;
				}
				s2 |= 0x10;
			}
			0xC6 => s2 &= !0x10,
			0xD2 => s2 &= !0x80,
			_ if sc & 0x80 == 0 => {
				if sc == 0x52 {
					if s2 & 0x80 == 0 {
						s1 ^= 0x80;
					}
					s2 |= 0x80;
				}
				let shifted = s1 & 3 != 0;
				let ctrl = s1 & 4 != 0;
				let alt = s1 & 8 != 0;
				let caps = s1 & 0x40 != 0;
				let un = *SCANCODE_TO_ASCII.get(sc as usize).unwrap_or(&0);
				let is_e0_nav = e0
					&& matches!(
						sc,
						0x47 | 0x48 | 0x49 | 0x4B | 0x4D | 0x4F | 0x50 | 0x51 | 0x52 | 0x53
					);
				let ascii = if alt {
					0
				} else if ctrl {
					match (un, sc) {
						(b'a'..=b'z', _) => un - 0x60,
						(_, 0x1C) => 0x0A,
						(_, 0x0E) => 0x7F,
						(_, 0x1A) => 0x1B,
						(_, 0x2B) => 0x1C,
						(_, 0x1B) => 0x1D,
						_ => 0,
					}
				} else if is_e0_nav {
					0xE0
				} else {
					let letter = un.is_ascii_lowercase();
					let use_shift = if letter { shifted != caps } else { shifted };
					if use_shift {
						let s = *SCANCODE_TO_ASCII_SHIFTED.get(sc as usize).unwrap_or(&0);
						if s != 0 || sc == 0x0F { s } else { un }
					} else {
						un
					}
				};
				self.enqueue_key(hw, sc, ascii);
			}
			_ => {}
		}
		hw.ram[BDA_KBD_SHIFT1] = s1;
		hw.ram[BDA_KBD_SHIFT2] = s2;
	}

	pub fn enqueue_key(&mut self, hw: &mut Hw, sc: u8, ascii: u8) -> bool {
		let start = hw.r16(BDA_KBD_BUF_PTR_START);
		let end = hw.r16(BDA_KBD_BUF_PTR_END);
		let head = hw.r16(BDA_KBD_HEAD);
		let tail = hw.r16(BDA_KBD_TAIL);
		let mut next = tail + 2;
		if next >= end {
			next = start;
		}
		if next == head {
			return false;
		}
		hw.w16(0x400 + tail as usize, ((sc as u16) << 8) | ascii as u16);
		hw.w16(BDA_KBD_TAIL, next);
		true
	}

	fn peek_key(&self, hw: &Hw) -> Option<u16> {
		let head = hw.r16(BDA_KBD_HEAD);
		let tail = hw.r16(BDA_KBD_TAIL);
		if head == tail { None } else { Some(hw.r16(0x400 + head as usize)) }
	}

	fn pop_key(&self, hw: &mut Hw) -> Option<u16> {
		let k = self.peek_key(hw)?;
		let start = hw.r16(BDA_KBD_BUF_PTR_START);
		let end = hw.r16(BDA_KBD_BUF_PTR_END);
		let mut head = hw.r16(BDA_KBD_HEAD) + 2;
		if head >= end {
			head = start;
		}
		hw.w16(BDA_KBD_HEAD, head);
		Some(k)
	}

	// ---- INT 10h ----

	fn int10(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let ah = hi(cpu, AX);
		let cols = hw.vga.text_cols as usize;
		let rows = hw.vga.text_rows as usize;
		let tbl = ((BIOS_ROM_SEG << 4) + INT10_PORT_TABLE_OFF) as usize;
		hw.ram[tbl] = 0;
		hw.ram[tbl + 1] = 0;
		hw.vga.dirty = true;
		match ah {
			0x00 => {
				self.erase_mouse_cursor(&mut hw.ram, &mut hw.vga);
				if hw.svga.is_enabled() {
					hw.svga.io_write(0x1CE, 2, 4);
					hw.svga.io_write(0x1CF, 2, 0);
					if !hw.svga.is_resize_hold_active() {
						hw.svga.clear_mode_switch_hold();
					}
				}
				let al = lo(cpu, AX);
				hw.vga.set_mode(&mut hw.ram, al);
				self.current_vbe_mode = (al & 0x7F) as u16;
				self.sync_mouse_bounds_to_video_mode(&hw.vga, &hw.svga);
				let mut off = tbl;
				let mut emit = |ram: &mut [u8], port: u16, idx: u8, val: u8| {
					ram[off] = port as u8;
					ram[off + 1] = (port >> 8) as u8;
					ram[off + 2] = idx;
					ram[off + 3] = val;
					off += 4;
				};
				let (seq, gc, crtc) = (hw.vga.seq_regs, hw.vga.gc_regs, hw.vga.crtc_regs);
				for (i, v) in seq.iter().enumerate().take(5) {
					emit(&mut hw.ram, 0x3C4, i as u8, *v);
				}
				for (i, v) in gc.iter().enumerate().take(9) {
					emit(&mut hw.ram, 0x3CE, i as u8, *v);
				}
				for (i, v) in crtc.iter().enumerate().take(25) {
					emit(&mut hw.ram, 0x3D4, i as u8, *v);
				}
				hw.ram[off] = 0;
				hw.ram[off + 1] = 0;
			}
			0x01 => {
				hw.ram[BDA_CURSOR_SHAPE] = lo(cpu, CX);
				hw.ram[BDA_CURSOR_SHAPE + 1] = hi(cpu, CX);
			}
			0x02 => {
				let p = (hi(cpu, BX) & 7) as usize;
				hw.ram[BDA_CURSOR_POS + p * 2] = lo(cpu, DX);
				hw.ram[BDA_CURSOR_POS + p * 2 + 1] = hi(cpu, DX);
			}
			0x03 => {
				let p = (hi(cpu, BX) & 7) as usize;
				set_lo(cpu, DX, hw.ram[BDA_CURSOR_POS + p * 2]);
				set_hi(cpu, DX, hw.ram[BDA_CURSOR_POS + p * 2 + 1]);
				set_lo(cpu, CX, hw.ram[BDA_CURSOR_SHAPE]);
				set_hi(cpu, CX, hw.ram[BDA_CURSOR_SHAPE + 1]);
			}
			0x05 => hw.ram[BDA_ACTIVE_PAGE] = lo(cpu, AX) & 7,
			0x06 | 0x07 => {
				let top = (hi(cpu, CX) as usize).min(rows - 1);
				let left = (lo(cpu, CX) as usize).min(cols - 1);
				let bottom = (hi(cpu, DX) as usize).min(rows - 1);
				let right = (lo(cpu, DX) as usize).min(cols - 1);
				scroll_window(hw, cols, ah == 6, lo(cpu, AX) as usize, hi(cpu, BX), top, left, bottom, right);
			}
			0x08 => {
				let p = (hi(cpu, BX) & 7) as usize;
				let safe_cols = cols.max(1);
				let safe_rows = rows.max(1);
				let col = (hw.ram.get(BDA_CURSOR_POS + p * 2).copied().unwrap_or(0) as usize).min(safe_cols - 1);
				let row = (hw.ram.get(BDA_CURSOR_POS + p * 2 + 1).copied().unwrap_or(0) as usize).min(safe_rows - 1);
				let a = 0xB8000usize.saturating_add(row.saturating_mul(safe_cols).saturating_add(col).saturating_mul(2));
				if let (Some(&ch), Some(&attr)) = (hw.ram.get(a), hw.ram.get(a.saturating_add(1))) {
					set_lo(cpu, AX, ch);
					set_hi(cpu, AX, attr);
				} else {
					set_lo(cpu, AX, 0x20);
					set_hi(cpu, AX, 0x07);
				}
			}
			0x09 | 0x0A => {
				let p = (hi(cpu, BX) & 7) as usize;
				let col = hw.ram[BDA_CURSOR_POS + p * 2] as usize;
				let row = hw.ram[BDA_CURSOR_POS + p * 2 + 1] as usize;
				let (ch, attr) = (lo(cpu, AX), lo(cpu, BX));
				for i in 0..r16(cpu, CX) as usize {
					let idx = row * cols + col + i;
					if idx >= cols * rows {
						break;
					}
					let a = 0xB8000 + idx * 2;
					hw.ram[a] = ch;
					if ah == 9 {
						hw.ram[a + 1] = attr;
					}
				}
			}
			0x0B => hw.vga.set_cga_palette(hi(cpu, BX), lo(cpu, BX)),
			0x0C => {
				let (x, y, c) = (r16(cpu, CX) as u32, r16(cpu, DX) as u32, lo(cpu, AX));
				hw.vga.plot_pixel(&mut hw.ram, x, y, c);
			}
			0x0D => {
				let v = hw.vga.read_pixel(&hw.ram, r16(cpu, CX) as u32, r16(cpu, DX) as u32);
				set_lo(cpu, AX, v);
			}
			0x0E => self.teletype(hw, lo(cpu, AX)),
			0x0F => {
				set_lo(cpu, AX, hw.ram[BDA_VIDEO_MODE]);
				set_hi(cpu, AX, hw.ram[BDA_VIDEO_COLS]);
				set_hi(cpu, BX, hw.ram[BDA_ACTIVE_PAGE]);
			}
			0x10 => self.int10_palette(cpu, hw),
			0x11 => {
				match lo(cpu, AX) {
					0x02 | 0x04 | 0x12 | 0x14 => {
						hw.vga.load_default_font_into_plane2();
					}
					0x30 => {
						ensure_vga_font16_rom_table(&mut hw.ram);
						set16(cpu, CX, 16);
						set_lo(cpu, DX, (rows - 1) as u8);
						cpu.load_segment(hw, ES, BIOS_ROM_SEG as u16);
						set16(cpu, BP, BIOS_ROM_FONT16_OFF as u16);
					}
					_ => {}
				}
			}
			0x12 => {
				if lo(cpu, BX) == 0x10 {
					set_hi(cpu, BX, 0);
					set_lo(cpu, BX, 3);
					set_hi(cpu, CX, 0);
					set_lo(cpu, CX, 9);
				}
			}
			0x13 => {
				let p = (hi(cpu, BX) & 7) as usize;
				let mode = lo(cpu, AX);
				let saved = (hw.ram[BDA_CURSOR_POS + p * 2], hw.ram[BDA_CURSOR_POS + p * 2 + 1]);
				hw.ram[BDA_CURSOR_POS + p * 2] = lo(cpu, DX);
				hw.ram[BDA_CURSOR_POS + p * 2 + 1] = hi(cpu, DX);
				let mut off = r16(cpu, BP);
				for _ in 0..r16(cpu, CX) {
					let mut b = [0u8];
					cpu.read_linear(hw, Self::es_lin(cpu, off), &mut b);
					off = off.wrapping_add(if mode & 2 != 0 { 2 } else { 1 });
					self.teletype(hw, b[0]);
				}
				if mode & 1 == 0 {
					hw.ram[BDA_CURSOR_POS + p * 2] = saved.0;
					hw.ram[BDA_CURSOR_POS + p * 2 + 1] = saved.1;
				}
			}
			0x1A => {
				if lo(cpu, AX) == 0 {
					set_lo(cpu, AX, 0x1A);
					set_lo(cpu, BX, 0x08);
					set_hi(cpu, BX, 0);
				}
			}
			0x4F => self.vbe(cpu, hw),
			_ => {}
		}
	}

	fn int10_palette(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let al = lo(cpu, AX);
		let dx = r16(cpu, DX);
		match al {
			0x00 => hw.vga.set_attr_palette(lo(cpu, BX) & 0xF, hi(cpu, BX) & 0x3F),
			0x01 => hw.vga.set_overscan(hi(cpu, BX)),
			0x02 => {
				let mut b = [0u8; 17];
				for (i, x) in b.iter_mut().enumerate() {
					let mut t = [0u8];
					cpu.read_linear(hw, Self::es_lin(cpu, dx.wrapping_add(i as u16)), &mut t);
					*x = t[0];
				}
				for (i, v) in b.iter().enumerate().take(16) {
					hw.vga.set_attr_palette(i as u8, *v);
				}
				hw.vga.set_overscan(b[16]);
			}
			0x07 => {
				let v = hw.vga.get_attr_palette(lo(cpu, BX) & 0xF);
				set_hi(cpu, BX, v);
			}
			0x08 => {
				let v = hw.vga.get_overscan();
				set_hi(cpu, BX, v);
			}
			0x09 => {
				for i in 0..17u16 {
					let v = if i < 16 { hw.vga.get_attr_palette(i as u8) } else { hw.vga.get_overscan() };
					cpu.write_linear(hw, Self::es_lin(cpu, dx.wrapping_add(i)), &[v]);
				}
			}
			0x10 => {
				let i = lo(cpu, BX) as usize;
				hw.vga.dac[i * 3] = hi(cpu, DX) & 0x3F;
				hw.vga.dac[i * 3 + 1] = hi(cpu, CX) & 0x3F;
				hw.vga.dac[i * 3 + 2] = lo(cpu, CX) & 0x3F;
				hw.vga.dac_dirty = true;
			}
			0x12 => {
				let start = lo(cpu, BX) as usize;
				for i in 0..r16(cpu, CX) as usize {
					let idx = (start + i) & 0xFF;
					let mut rgb = [0u8; 3];
					for (k, c) in rgb.iter_mut().enumerate() {
						let mut t = [0u8];
						cpu.read_linear(hw, Self::es_lin(cpu, dx.wrapping_add((i * 3 + k) as u16)), &mut t);
						*c = t[0] & 0x3F;
					}
					hw.vga.dac[idx * 3..idx * 3 + 3].copy_from_slice(&rgb);
				}
				hw.vga.dac_dirty = true;
			}
			0x15 => {
				let i = lo(cpu, BX) as usize;
				let (r, g, b) = (hw.vga.dac[i * 3], hw.vga.dac[i * 3 + 1], hw.vga.dac[i * 3 + 2]);
				set_hi(cpu, DX, r);
				set_hi(cpu, CX, g);
				set_lo(cpu, CX, b);
			}
			0x17 => {
				let start = lo(cpu, BX) as usize;
				for i in 0..r16(cpu, CX) as usize {
					let idx = (start + i) & 0xFF;
					let rgb = [hw.vga.dac[idx * 3], hw.vga.dac[idx * 3 + 1], hw.vga.dac[idx * 3 + 2]];
					for (k, c) in rgb.iter().enumerate() {
						cpu.write_linear(hw, Self::es_lin(cpu, dx.wrapping_add((i * 3 + k) as u16)), &[*c]);
					}
				}
			}
			_ => {}
		}
	}

	fn vbe(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		use crate::svga::*;
		let al = lo(cpu, AX);
		let di = r16(cpu, DI);
		let buf = Self::es_lin(cpu, di);
		let dispi = |hw: &mut Hw, idx: u16, v: u16| {
			hw.svga.io_write(DISPI_INDEX_PORT, 2, idx as u32);
			hw.svga.io_write(DISPI_DATA_PORT, 2, v as u32);
			if let Some(m) = hw.svga.take_legacy_mode() {
				hw.vga.set_mode(&mut hw.ram, m);
			}
		};
		match al {
			0x00 => {
				let mut sig = [0u8; 4];
				cpu.read_linear(hw, buf, &mut sig);
				let vbe2 = &sig == b"VBE2";
				let len = if vbe2 { 512 } else { 256 };
				let mut b = [0u8; 512];
				let b = &mut b[..len];
				ensure_vbe_rom_tables(&mut hw.ram);
				const VBE_OEM_PTR: u32 = (BIOS_ROM_SEG << 16) | VBE_OEM_STR_OFF;
				const VBE_MODE_LIST_PTR: u32 = (BIOS_ROM_SEG << 16) | VBE_MODE_LIST_OFF;
				b[0..4].copy_from_slice(b"VESA");
				b[4..6].copy_from_slice(&0x0200u16.to_le_bytes());
				b[6..10].copy_from_slice(&VBE_OEM_PTR.to_le_bytes());
				b[14..18].copy_from_slice(&VBE_MODE_LIST_PTR.to_le_bytes());
				b[18..20].copy_from_slice(&((hw.svga.vram.len() >> 16) as u16).to_le_bytes());
				if vbe2 {
					b[0x14..0x16].copy_from_slice(&0x0200u16.to_le_bytes());
					for o in [0x16, 0x1A, 0x1E] {
						b[o..o + 4].copy_from_slice(&VBE_OEM_PTR.to_le_bytes());
					}
				}
				cpu.write_linear(hw, buf, &b);
				set16(cpu, AX, 0x004F);
			}
			0x01 => {
				let mode = r16(cpu, CX) & 0x3FFF;
				let Some((w, h, bpp)) = vbe_mode(hw, mode) else {
					set16(cpu, AX, 0x014F);
					return;
				};
				let bypp = bpp / 8;
				let pitch = w * bypp;
				let frame = pitch * h;
				let pages = if frame > 0 { ((hw.svga.vram.len() as u32 / frame).saturating_sub(1)).min(255) } else { 0 };
				let mut b = [0u8; 256];
				b[0..2].copy_from_slice(&0x009Bu16.to_le_bytes());
				b[2] = 7;
				b[4..6].copy_from_slice(&64u16.to_le_bytes());
				b[6..8].copy_from_slice(&64u16.to_le_bytes());
				b[8..10].copy_from_slice(&0xA000u16.to_le_bytes());
				b[0x10..0x12].copy_from_slice(&(pitch as u16).to_le_bytes());
				b[0x12..0x14].copy_from_slice(&(w as u16).to_le_bytes());
				b[0x14..0x16].copy_from_slice(&(h as u16).to_le_bytes());
				b[0x16] = 8;
				b[0x17] = 16;
				b[0x18] = 1;
				b[0x19] = bpp as u8;
				b[0x1A] = 1;
				b[0x1B] = if bpp == 8 { 4 } else { 6 };
				b[0x1D] = pages as u8;
				b[0x1E] = 1;
				if bpp == 16 {
					b[0x1F..0x27].copy_from_slice(&[5, 11, 6, 5, 5, 0, 0, 0]);
				} else if bpp == 24 || bpp == 32 {
					let r = if bpp == 32 { [8, 24] } else { [0, 0] };
					b[0x1F..0x27].copy_from_slice(&[8, 16, 8, 8, 8, 0, r[0], r[1]]);
				}
				b[0x28..0x2C].copy_from_slice(&hw.svga.lfb_base.to_le_bytes());
				b[0x32..0x34].copy_from_slice(&(pitch as u16).to_le_bytes());
				cpu.write_linear(hw, buf, &b);
				set16(cpu, AX, 0x004F);
			}
			0x02 => {
				let bx = r16(cpu, BX);
				let mode = bx & 0x3FFF;
				let no_clear = bx & 0x8000 != 0;
				if mode == 3 {
					dispi(hw, DISPI_INDEX_ENABLE, 0);
					if !hw.svga.is_resize_hold_active() {
						hw.svga.clear_mode_switch_hold();
					}
					hw.vga.set_mode(&mut hw.ram, if no_clear { 0x83 } else { 3 });
					self.current_vbe_mode = 3;
					set16(cpu, AX, 0x004F);
					return;
				}
				let Some((w, h, bpp)) = vbe_mode(hw, mode) else {
					set16(cpu, AX, 0x014F);
					return;
				};
				dispi(hw, DISPI_INDEX_ENABLE, 0);
				dispi(hw, DISPI_INDEX_XRES, w as u16);
				dispi(hw, DISPI_INDEX_YRES, h as u16);
				dispi(hw, DISPI_INDEX_BPP, bpp as u16);
				dispi(hw, DISPI_INDEX_ENABLE, DISPI_ENABLED | DISPI_LFB_ENABLED | if no_clear { DISPI_NOCLEARMEM } else { 0 });
				self.current_vbe_mode = mode;
				set16(cpu, AX, 0x004F);
			}
			0x03 => {
				set16(cpu, BX, self.current_vbe_mode);
				set16(cpu, AX, 0x004F);
			}
			0x05 => {
				let (bh, bl) = (hi(cpu, BX), lo(cpu, BX));
				if bl != 0 {
					set16(cpu, AX, 0x014F);
				} else if bh == 0 {
					let d = r16(cpu, DX);
					dispi(hw, DISPI_INDEX_BANK, d);
					set16(cpu, AX, 0x004F);
				} else if bh == 1 {
					hw.svga.io_write(DISPI_INDEX_PORT, 2, DISPI_INDEX_BANK as u32);
					let v = hw.svga.io_read(DISPI_DATA_PORT, 2) as u16;
					set16(cpu, DX, v);
					set16(cpu, AX, 0x004F);
				} else {
					set16(cpu, AX, 0x014F);
				}
			}
			0x09 => {
				let bl = lo(cpu, BX);
				let count = r16(cpu, CX) as usize;
				let start = r16(cpu, DX) as usize;
				if bl == 0 || bl == 0x80 {
					for i in 0..count {
						if start + i >= 256 {
							break;
						}
						let mut e = [0u8; 4];
						cpu.read_linear(hw, buf + i as u64 * 4, &mut e);
						let (b6, g6, r6) = (e[0] & 0x3F, e[1] & 0x3F, e[2] & 0x3F);
						let idx = start + i;
						hw.vga.dac[idx * 3] = r6;
						hw.vga.dac[idx * 3 + 1] = g6;
						hw.vga.dac[idx * 3 + 2] = b6;
						hw.svga.set_palette_entry(idx as u8, (r6 << 2) | (r6 >> 4), (g6 << 2) | (g6 >> 4), (b6 << 2) | (b6 >> 4));
					}
					hw.vga.dac_dirty = false;
					set16(cpu, AX, 0x004F);
				} else if bl == 1 {
					for i in 0..count {
						if start + i >= 256 {
							break;
						}
						let idx = start + i;
						let e = [hw.vga.dac[idx * 3 + 2] & 0x3F, hw.vga.dac[idx * 3 + 1] & 0x3F, hw.vga.dac[idx * 3] & 0x3F, 0];
						cpu.write_linear(hw, buf + i as u64 * 4, &e);
					}
					set16(cpu, AX, 0x004F);
				} else {
					set16(cpu, AX, 0x014F);
				}
			}
			0x15 => {
				let bl = lo(cpu, BX);
				if bl == 0 {
					set16(cpu, BX, 0x0101);
					set16(cpu, AX, 0x004F);
				} else if bl == 1 && r16(cpu, DX) == 0 {
					let e = *hw.svga.edid();
					cpu.write_linear(hw, buf, &e);
					set16(cpu, AX, 0x004F);
				} else {
					set16(cpu, AX, 0x014F);
				}
			}
			_ => set16(cpu, AX, 0x014F),
		}
	}

	pub fn teletype(&mut self, hw: &mut Hw, ch: u8) {
		self.console_output.push(ch as char);
		if self.console_output.len() > 65536 {
			self.console_output.drain(..32768);
		}
		hw.vga.dirty = true;
		let cols = hw.vga.text_cols as usize;
		let rows = hw.vga.text_rows as usize;
		let p = (hw.ram[BDA_ACTIVE_PAGE] & 7) as usize;
		let mut col = hw.ram[BDA_CURSOR_POS + p * 2] as usize;
		let mut row = hw.ram[BDA_CURSOR_POS + p * 2 + 1] as usize;
		match ch {
			0x0D => col = 0,
			0x0A => row += 1,
			0x08 => col = col.saturating_sub(1),
			0x07 => {}
			_ => {
				if hw.vga.mode <= 3 || hw.vga.mode == 7 {
					hw.ram[0xB8000 + (row * cols + col) * 2] = ch;
				}
				col += 1;
				if col >= cols {
					col = 0;
					row += 1;
				}
			}
		}
		if row >= rows {
			scroll_window(hw, cols, true, 1, 0x07, 0, 0, rows - 1, cols - 1);
			row = rows - 1;
		}
		hw.ram[BDA_CURSOR_POS + p * 2] = col as u8;
		hw.ram[BDA_CURSOR_POS + p * 2 + 1] = row as u8;
	}

	// ---- INT 13h ----

	fn disk_fail(&mut self, cpu: &mut Cpu, hw: &mut Hw, code: u8) {
		self.last_disk_status = code;
		set_hi(cpu, AX, code);
		Self::set_cf(cpu, hw, true);
	}

	fn disk_ok(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		self.last_disk_status = 0;
		set_hi(cpu, AX, 0);
		Self::set_cf(cpu, hw, false);
	}

	fn int13(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let ah = hi(cpu, AX);
		let drive = lo(cpu, DX);
		if ah == 0 {
			self.disk_ok(cpu, hw);
			return;
		}
		if ah == 1 {
			set_lo(cpu, AX, self.last_disk_status);
			set_hi(cpu, AX, 0);
			let f = self.last_disk_status != 0;
			Self::set_cf(cpu, hw, f);
			return;
		}
		if !hw.disks.contains_key(&drive) {
			if drive == 0 {
				if ah == 8 {
					set_hi(cpu, AX, 0);
					set_lo(cpu, BX, 4);
					set_hi(cpu, CX, 79);
					set_lo(cpu, CX, 18);
					set_hi(cpu, DX, 1);
					set_lo(cpu, DX, 1);
					self.last_disk_status = 0;
					Self::set_cf(cpu, hw, false);
					return;
				}
				if ah == 0x15 {
					set_hi(cpu, AX, 2);
					Self::set_cf(cpu, hw, false);
					return;
				}
				self.disk_fail(cpu, hw, 0x80);
				return;
			}
			if ah == 0x15 {
				set_hi(cpu, AX, 0x00);
				Self::set_cf(cpu, hw, false);
				return;
			}
			self.disk_fail(cpu, hw, 0x01);
			return;
		}
		match ah {
			0x02..=0x04 => {
				let count = lo(cpu, AX) as u32;
				if count == 0 {
					set_lo(cpu, AX, 0);
					self.disk_ok(cpu, hw);
					return;
				}
				let cl = lo(cpu, CX) as u32;
				let cyl = hi(cpu, CX) as u32 | ((cl & 0xC0) << 2);
				let sector = cl & 0x3F;
				let head = hi(cpu, DX) as u32;
				let disk = hw.disks.get_mut(&drive).unwrap();
				let g = disk.geometry;
				if sector < 1 || sector > g.sectors_per_track || head >= g.heads || cyl >= g.cylinders {
					set_lo(cpu, AX, 0);
					self.disk_fail(cpu, hw, 4);
					return;
				}
				let lba = ((cyl * g.heads + head) * g.sectors_per_track + sector - 1) as u64;
				let len = count as usize * 512;
				if lba * 512 + len as u64 > disk.size_bytes() {
					set_lo(cpu, AX, 0);
					self.disk_fail(cpu, hw, 4);
					return;
				}
				let dst = ((cpu.seg[ES].selector as u64) << 4).wrapping_add(r16(cpu, BX) as u64);
				if ah == 2 {
					if cpu.sys.paging() || !hw.read_disk_into_ram(drive, lba, count, dst) {
						let mut buf = vec![0u8; len];
						hw.disks.get_mut(&drive).unwrap().read_sectors(lba, count, &mut buf);
						cpu.write_linear(hw, dst, &buf);
					}
				} else if ah == 3 {
					if hw.disks[&drive].read_only {
						set_lo(cpu, AX, 0);
						self.disk_fail(cpu, hw, 3);
						return;
					}
					if cpu.sys.paging() || !hw.write_disk_from_ram(drive, lba, dst, len) {
						let mut buf = vec![0u8; len];
						cpu.read_linear(hw, dst, &mut buf);
						hw.disks.get_mut(&drive).unwrap().write_sectors(lba, &buf);
					}
				}
				set_lo(cpu, AX, count as u8);
				self.disk_ok(cpu, hw);
			}
			0x08 => {
				let g = hw.disks[&drive].geometry;
				let max_cyl = g.cylinders.saturating_sub(1);
				set_hi(cpu, AX, 0);
				set_lo(cpu, BX, g.drive_type);
				set_hi(cpu, CX, max_cyl as u8);
				set_lo(cpu, CX, ((g.sectors_per_track & 0x3F) | ((max_cyl >> 2) & 0xC0)) as u8);
				set_hi(cpu, DX, g.heads.saturating_sub(1) as u8);
				let n = hw.disks.keys().filter(|&&d| (drive < 0x80 && d < 0x80) || ((0x80..0x90).contains(&drive) && (0x80..0x90).contains(&d))).count();
				set_lo(cpu, DX, n.max(1) as u8);
				self.last_disk_status = 0;
				Self::set_cf(cpu, hw, false);
			}
			0x10 => {
				self.last_disk_status = 0;
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x15 => {
				if drive < 0x80 {
					set_hi(cpu, AX, 2);
				} else {
					let total = hw.disks[&drive].size_bytes() / 512;
					set_hi(cpu, AX, 3);
					set16(cpu, CX, (total >> 16) as u16);
					set16(cpu, DX, total as u16);
				}
				Self::set_cf(cpu, hw, false);
			}
			0x16 => {
				if drive < 0x80 {
					self.last_disk_status = 0;
					set_hi(cpu, AX, 0);
					Self::set_cf(cpu, hw, false);
				} else {
					self.disk_fail(cpu, hw, 1);
				}
			}
			0x41 if drive >= 0x80 => {
				if r16(cpu, BX) != 0x55AA {
					self.disk_fail(cpu, hw, 1);
					return;
				}
				set16(cpu, BX, 0xAA55);
				set_hi(cpu, AX, 0x21);
				set16(cpu, CX, 1);
				self.last_disk_status = 0;
				Self::set_cf(cpu, hw, false);
			}
			0x42 | 0x43 if drive >= 0x80 => {
				let dap = ((cpu.seg[crate::machine::DS].selector as u64) << 4).wrapping_add(r16(cpu, SI) as u64);
				let mut d = [0u8; 24];
				cpu.read_linear(hw, dap, &mut d);
				if d[0] < 16 {
					self.disk_fail(cpu, hw, 1);
					return;
				}
				let count = u16::from_le_bytes([d[2], d[3]]) as u32;
				let off = u16::from_le_bytes([d[4], d[5]]) as u64;
				let seg = u16::from_le_bytes([d[6], d[7]]) as u64;
				let lba = u64::from_le_bytes(d[8..16].try_into().unwrap());
				if count == 0 {
					self.disk_ok(cpu, hw);
					return;
				}
				let total = hw.disks[&drive].size_bytes().div_ceil(512);
				if lba + count as u64 > total {
					self.disk_fail(cpu, hw, 4);
					return;
				}
				let mut lin = (seg << 4) + off;
				if seg == 0xFFFF && off == 0xFFFF && d[0] >= 24 {
					lin = u64::from_le_bytes(d[16..24].try_into().unwrap()) & 0xFFFF_FFFF;
				}
				let len = count as usize * 512;
				if ah == 0x42 {
					if cpu.sys.paging() || !hw.read_disk_into_ram(drive, lba, count, lin) {
						let mut buf = vec![0u8; len];
						hw.disks.get_mut(&drive).unwrap().read_sectors(lba, count, &mut buf);
						cpu.write_linear(hw, lin, &buf);
					}
				} else {
					if hw.disks[&drive].read_only {
						self.disk_fail(cpu, hw, 3);
						return;
					}
					if cpu.sys.paging() || !hw.write_disk_from_ram(drive, lba, lin, len) {
						let mut buf = vec![0u8; len];
						cpu.read_linear(hw, lin, &mut buf);
						hw.disks.get_mut(&drive).unwrap().write_sectors(lba, &buf);
					}
				}
				self.disk_ok(cpu, hw);
			}
			0x48 if drive >= 0x80 => {
				let base = ((cpu.seg[crate::machine::DS].selector as u64) << 4).wrapping_add(r16(cpu, SI) as u64);
				let mut s = [0u8; 2];
				cpu.read_linear(hw, base, &mut s);
				if u16::from_le_bytes(s) < 0x1A {
					self.disk_fail(cpu, hw, 1);
					return;
				}
				let disk = &hw.disks[&drive];
				let g = disk.geometry;
				let total = disk.size_bytes() / 512;
				let mut b = [0u8; 26];
				b[0..2].copy_from_slice(&0x1Au16.to_le_bytes());
				b[2..4].copy_from_slice(&2u16.to_le_bytes());
				b[4..8].copy_from_slice(&g.cylinders.to_le_bytes());
				b[8..12].copy_from_slice(&g.heads.to_le_bytes());
				b[12..16].copy_from_slice(&g.sectors_per_track.to_le_bytes());
				b[16..24].copy_from_slice(&total.to_le_bytes());
				b[24..26].copy_from_slice(&512u16.to_le_bytes());
				cpu.write_linear(hw, base, &b);
				self.disk_ok(cpu, hw);
			}
			_ => self.disk_fail(cpu, hw, 1),
		}
	}

	// ---- INT 15h ----

	fn int15(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let ax = r16(cpu, AX);
		let ah = hi(cpu, AX);
		let ram_size = hw.ram.total_size();
		let low_ram = ram_size.min(crate::ram::PCI_HOLE_START);
		if ah == 0x88 {
			set16(cpu, AX, ((low_ram.saturating_sub(0x100000)) / 1024).min(0xFC00) as u16);
			Self::set_cf(cpu, hw, false);
			return;
		}
		if ax == 0xE801 {
			let ext = low_ram.saturating_sub(0x100000) / 1024;
			let a = ext.min(15 * 1024) as u16;
			let b = (low_ram.saturating_sub(16 << 20) / 65536).min(0xFFFF) as u16;
			set16(cpu, AX, a);
			set16(cpu, BX, b);
			set16(cpu, CX, a);
			set16(cpu, DX, b);
			Self::set_cf(cpu, hw, false);
			return;
		}
		if ax == 0xE820 {
			if cpu.gpr[DX] as u32 != 0x534D_4150 || (cpu.gpr[CX] as u32) < 20 {
				set_hi(cpu, AX, 0x86);
				Self::set_cf(cpu, hw, true);
				return;
			}
			let high_end = low_ram;
			let mut e = [(0u64, 0u64, 0u32); 6];
			e[0] = (0, 0x9FC00, 1);
			e[1] = (0x9FC00, 1024, 2);
			// Omit the 0xA0000..0xFA000 VGA/option-ROM aperture, matching SeaBIOS.
			// Windows NT 3.51 HAL merges contiguous non-RAM entries (0x9FC00..0x100000) into an
			// exclusive Reserved descriptor, which blocks VGA.SYS from claiming 0xA0000..0xC0000.
			// ACPI 2.0 RSDP (0xFA000) and tables (0xFA100..0x100000) live in ROM space.
			// Expose this range as Type 3 (ACPI Reclaimable) so loaders such as Vista
			// Loader 2.1.2 find ACPI Reclaim Memory without overlapping usable RAM.
			e[2] = (0xFA000, 0x6000, 3);
			let mut e_len = 3;
			if high_end > 0x100000 {
				e[e_len] = (0x100000, high_end - 0x100000, 1);
				e_len += 1;
			}
			// Only emit the 0xE000_0000..0x1_0000_0000 PCI MMIO hole (and high RAM) when RAM
			// actually spills above 3.5 GiB. Windows NT 3.51 NTLDR includes that 512 MiB
			// Type 2 entry in reported memory ([786240 Kb] instead of [261952 Kb]).
			if ram_size > crate::ram::PCI_HOLE_START {
				e[e_len] = (crate::ram::PCI_HOLE_START, crate::ram::HIGH_RAM_BASE - crate::ram::PCI_HOLE_START, 2);
				e_len += 1;
				e[e_len] = (crate::ram::HIGH_RAM_BASE, ram_size - crate::ram::PCI_HOLE_START, 1);
				e_len += 1;
			}
			let idx = cpu.gpr[BX] as u32 as usize;
			if idx >= e_len {
				Self::set_cf(cpu, hw, true);
				return;
			}
			let (base, len, typ) = e[idx];
			let dst = (((cpu.seg[ES].selector as u64) << 4) + r16(cpu, DI) as u64) as usize;
			let mut b = [0u8; 20];
			b[0..8].copy_from_slice(&base.to_le_bytes());
			b[8..16].copy_from_slice(&len.to_le_bytes());
			b[16..20].copy_from_slice(&typ.to_le_bytes());
			hw.ram[dst..dst + 20].copy_from_slice(&b);
			cpu.gpr[AX] = 0x534D_4150;
			cpu.gpr[CX] = 20;
			cpu.gpr[BX] = if idx + 1 < e_len { idx as u64 + 1 } else { 0 };
			Self::set_cf(cpu, hw, false);
			return;
		}
		match ah {
			0xC0 => {
				cpu.load_segment(hw, ES, BIOS_ROM_SEG as u16);
				// the system configuration table bios.ts writes at F000:E6F5
				set16(cpu, BX, 0xE6F5);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0xC1 => {
				let seg = match hw.r16(BDA_EBDA_SEG) {
					0 => 0x9FC0,
					s => s,
				};
				cpu.load_segment(hw, ES, seg);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0xC2 => {
				let al = lo(cpu, AX);
				let bh = hi(cpu, BX);
				match al {
					0x00 => {
						self.ps2_packet_buf.clear();
						if bh == 1 {
							hw.chip.set_aux_state(true, true, Some(true));
						} else if bh == 0 {
							let en = hw.chip.aux_enabled();
							hw.chip.set_aux_state(en, false, None);
						}
					}
					0x01 => {
						self.ps2_packet_buf.clear();
						self.ps2_handler_seg = 0;
						self.ps2_handler_off = 0;
						self.ps2_packet_size = 3;
						hw.chip.set_aux_state(true, false, None);
						set_hi(cpu, BX, 0xAA);
						set_lo(cpu, BX, 0);
					}
					0x04 => set_hi(cpu, BX, 0),
					0x05 => {
						self.ps2_packet_size = if bh == 0 { 3 } else { (bh as usize).clamp(1, 8) };
						self.ps2_packet_buf.clear();
						let rep = hw.chip.aux_reporting();
						hw.chip.set_aux_state(true, rep, Some(true));
					}
					0x07 => {
						self.ps2_handler_seg = cpu.seg[ES].selector;
						self.ps2_handler_off = r16(cpu, BX);
						self.ps2_packet_buf.clear();
						let rep = hw.chip.aux_reporting();
						hw.chip.set_aux_state(true, rep, Some(true));
					}
					_ => {}
				}
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x83 => {
				match lo(cpu, AX) {
					0x00 => {
						// Set user event wait interval (CX:DX us, ES:BX flag byte): complete
						// immediately in virtual time so boot polling loops never stall.
						let us = ((r16(cpu, CX) as u64) << 16) | r16(cpu, DX) as u64;
						Self::advance_virtual_wait(cpu, hw, us);
						let flag_addr = Self::es_lin(cpu, r16(cpu, BX));
						let mut b = [0u8; 1];
						cpu.read_linear(hw, flag_addr, &mut b);
						b[0] |= 0x80;
						cpu.write_linear(hw, flag_addr, &b);
						set_hi(cpu, AX, 0);
						Self::set_cf(cpu, hw, false);
					}
					0x01 => {
						// Cancel user event wait interval.
						set_hi(cpu, AX, 0);
						Self::set_cf(cpu, hw, false);
					}
					_ => {
						set_hi(cpu, AX, 0x86);
						Self::set_cf(cpu, hw, true);
					}
				}
			}
			0x86 => {
				// BIOS microsecond wait (CX:DX us): advance virtual time immediately without
				// stalling host wall-clock time.
				let us = ((r16(cpu, CX) as u64) << 16) | r16(cpu, DX) as u64;
				Self::advance_virtual_wait(cpu, hw, us);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			_ => {
				set_hi(cpu, AX, 0x86);
				Self::set_cf(cpu, hw, true);
			}
		}
	}

	// ---- INT 16h / 1Ah / 33h / 74h ----

	fn legacy_key(k: u16) -> u16 {
		if (k & 0xFF) == 0xE0 && (k >> 8) != 0 {
			k & 0xFF00
		} else {
			k
		}
	}

	fn int16(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let ah = hi(cpu, AX);
		match ah {
			0x00 | 0x10 => match self.pop_key(hw) {
				Some(k) => set16(cpu, AX, if ah == 0x00 { Self::legacy_key(k) } else { k }),
				None => {
					// back to the trap, IF on so IRQ 1 can deliver a key, and wait
					cpu.rip = (cpu.rip.wrapping_sub(3)) & 0xFFFF;
					cpu.rflags |= 0x200;
					cpu.sys.halted = true;
				}
			},
			0x01 | 0x11 => match self.peek_key(hw) {
				Some(k) => {
					set16(cpu, AX, if ah == 0x01 { Self::legacy_key(k) } else { k });
					Self::set_zf(cpu, hw, false);
				}
				None => Self::set_zf(cpu, hw, true),
			},
			0x02 | 0x12 => {
				set_lo(cpu, AX, hw.ram[BDA_KBD_SHIFT1]);
				if ah == 0x12 {
					set_hi(cpu, AX, hw.ram[BDA_KBD_SHIFT1 + 1]);
				}
			}
			0x05 => {
				let ok = self.enqueue_key(hw, hi(cpu, CX), lo(cpu, CX));
				set_lo(cpu, AX, if ok { 0 } else { 1 });
			}
			_ => {}
		}
	}

	fn int1a(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let ah = hi(cpu, AX);
		match ah {
			0x00 => {
				let t = hw.r32(BDA_TIMER_TICKS);
				set16(cpu, CX, (t >> 16) as u16);
				set16(cpu, DX, t as u16);
				set_lo(cpu, AX, hw.ram[BDA_TIMER_MIDNIGHT]);
				hw.ram[BDA_TIMER_MIDNIGHT] = 0;
			}
			0x01 => {
				let t = ((r16(cpu, CX) as u32) << 16) | r16(cpu, DX) as u32;
				hw.w32(BDA_TIMER_TICKS, t);
			}
			0x02 | 0x04 => {
				let (s, m, h, _wd, d, mo, y) = crate::memory::local_time_pub();
				if ah == 2 {
					set_hi(cpu, CX, to_bcd(h));
					set_lo(cpu, CX, to_bcd(m));
					set_hi(cpu, DX, to_bcd(s));
					set_lo(cpu, DX, 0);
				} else {
					set_hi(cpu, CX, to_bcd(y / 100));
					set_lo(cpu, CX, to_bcd(y % 100));
					set_hi(cpu, DX, to_bcd(mo));
					set_lo(cpu, DX, to_bcd(d));
				}
				Self::set_cf(cpu, hw, false);
			}
			0xB1 => self.pci_bios(cpu, hw),
			_ => Self::set_cf(cpu, hw, true),
		}
	}

	/// Advances virtual device clocks, CPU TSC, and BDA 18.2 Hz ticks for BIOS wait calls
	/// (INT 15h AH=83h/86h) without blocking host wall-clock time.
	fn advance_virtual_wait(cpu: &mut Cpu, hw: &mut Hw, us: u64) {
		let capped_us = us.min(10_000_000);
		if capped_us == 0 {
			return;
		}
		let ns = capped_us * 1000;
		hw.advance_devices(ns, ns as f64 / 10.0);
		cpu.sys.tsc = cpu.sys.tsc.wrapping_add(ns.saturating_mul(3));
		let bda_ticks = (capped_us / 54_925) as u32;
		if bda_ticks > 0 {
			let mut t = hw.r32(BDA_TIMER_TICKS).wrapping_add(bda_ticks);
			if t >= 0x18_00B0 {
				t %= 0x18_00B0;
				hw.ram[BDA_TIMER_MIDNIGHT] = 1;
			}
			hw.w32(BDA_TIMER_TICKS, t);
		}
	}

	/// INT 1Ah AH=B1h: PCI BIOS 2.10 (Configuration Mechanism #1 via 0xCF8/0xCFC).
	fn pci_bios(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let al = lo(cpu, AX);
		let pci_addr = |bus: u8, df: u8, reg: u8| -> u32 {
			0x8000_0000 | ((bus as u32) << 16) | ((df as u32) << 8) | ((reg as u32) & 0xFC)
		};
		match al {
			0x01 => {
				cpu.gpr[DX] = (cpu.gpr[DX] & !0xFFFF_FFFF) | 0x2049_4350;
				set_hi(cpu, AX, 0x00);
				set_lo(cpu, AX, 0x01);
				set16(cpu, BX, 0x0210);
				set_lo(cpu, CX, 0x00);
				Self::set_cf(cpu, hw, false);
			}
			0x02 => {
				let want_vendor = r16(cpu, DX);
				let want_device = r16(cpu, CX);
				let mut idx = r16(cpu, SI);
				if want_vendor == 0xFFFF {
					set_hi(cpu, AX, 0x83);
					Self::set_cf(cpu, hw, true);
					return;
				}
				for dev in 0u8..32 {
					for fn_num in 0u8..8 {
						let df = (dev << 3) | fn_num;
						hw.pci.io_write(0xCF8, 4, pci_addr(0, df, 0));
						let id = hw.pci.io_read(0xCFC, 4);
						if (id & 0xFFFF) == 0xFFFF {
							if fn_num == 0 {
								break;
							}
							continue;
						}
						if (id & 0xFFFF) as u16 == want_vendor && ((id >> 16) & 0xFFFF) as u16 == want_device {
							if idx == 0 {
								set_hi(cpu, BX, 0);
								set_lo(cpu, BX, df);
								set_hi(cpu, AX, 0);
								Self::set_cf(cpu, hw, false);
								return;
							}
							idx -= 1;
						}
						if fn_num == 0 {
							hw.pci.io_write(0xCF8, 4, pci_addr(0, df, 0x0C));
							let hdr = (hw.pci.io_read(0xCFC, 4) >> 16) & 0xFF;
							if hdr & 0x80 == 0 {
								break;
							}
						}
					}
				}
				set_hi(cpu, AX, 0x86);
				Self::set_cf(cpu, hw, true);
			}
			0x03 => {
				let want_class = (cpu.gpr[CX] as u32) & 0x00FF_FFFF;
				let mut idx = r16(cpu, SI);
				for dev in 0u8..32 {
					for fn_num in 0u8..8 {
						let df = (dev << 3) | fn_num;
						hw.pci.io_write(0xCF8, 4, pci_addr(0, df, 0));
						let id = hw.pci.io_read(0xCFC, 4);
						if (id & 0xFFFF) == 0xFFFF {
							if fn_num == 0 {
								break;
							}
							continue;
						}
						hw.pci.io_write(0xCF8, 4, pci_addr(0, df, 0x08));
						let cc = (hw.pci.io_read(0xCFC, 4) >> 8) & 0x00FF_FFFF;
						if cc == want_class {
							if idx == 0 {
								set_hi(cpu, BX, 0);
								set_lo(cpu, BX, df);
								set_hi(cpu, AX, 0);
								Self::set_cf(cpu, hw, false);
								return;
							}
							idx -= 1;
						}
						if fn_num == 0 {
							hw.pci.io_write(0xCF8, 4, pci_addr(0, df, 0x0C));
							let hdr = (hw.pci.io_read(0xCFC, 4) >> 16) & 0xFF;
							if hdr & 0x80 == 0 {
								break;
							}
						}
					}
				}
				set_hi(cpu, AX, 0x86);
				Self::set_cf(cpu, hw, true);
			}
			0x08 => {
				let reg = lo(cpu, DI);
				hw.pci.io_write(0xCF8, 4, pci_addr(hi(cpu, BX), lo(cpu, BX), reg));
				set_lo(cpu, CX, hw.pci.io_read(0xCFC + (reg & 3) as u16, 1) as u8);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x09 => {
				let reg = lo(cpu, DI);
				hw.pci.io_write(0xCF8, 4, pci_addr(hi(cpu, BX), lo(cpu, BX), reg));
				set16(cpu, CX, hw.pci.io_read(0xCFC + (reg & 2) as u16, 2) as u16);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x0A => {
				let reg = lo(cpu, DI);
				hw.pci.io_write(0xCF8, 4, pci_addr(hi(cpu, BX), lo(cpu, BX), reg));
				cpu.gpr[CX] = (cpu.gpr[CX] & !0xFFFF_FFFF) | hw.pci.io_read(0xCFC, 4) as u64;
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x0B => {
				let reg = lo(cpu, DI);
				hw.pci.io_write(0xCF8, 4, pci_addr(hi(cpu, BX), lo(cpu, BX), reg));
				hw.pci.io_write(0xCFC + (reg & 3) as u16, 1, lo(cpu, CX) as u32);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x0C => {
				let reg = lo(cpu, DI);
				hw.pci.io_write(0xCF8, 4, pci_addr(hi(cpu, BX), lo(cpu, BX), reg));
				hw.pci.io_write(0xCFC + (reg & 2) as u16, 2, r16(cpu, CX) as u32);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			0x0D => {
				let reg = lo(cpu, DI);
				hw.pci.io_write(0xCF8, 4, pci_addr(hi(cpu, BX), lo(cpu, BX), reg));
				hw.pci.io_write(0xCFC, 4, cpu.gpr[CX] as u32);
				set_hi(cpu, AX, 0);
				Self::set_cf(cpu, hw, false);
			}
			_ => {
				set_hi(cpu, AX, 0x81);
				Self::set_cf(cpu, hw, true);
			}
		}
	}

	pub fn add_wheel_delta(&mut self, delta: i8) {
		if !self.mouse.disabled && delta != 0 {
			self.mouse.wheel_delta = self.mouse.wheel_delta.saturating_add(delta);
		}
	}

	fn int33_soft_reset(&mut self, hw: &mut Hw) {
		self.mouse_custom_bounds = false;
		self.sync_mouse_bounds_to_video_mode(&hw.vga, &hw.svga);
		self.erase_mouse_cursor(&mut hw.ram, &mut hw.vga);
		let m = &mut self.mouse;
		m.cursor_visible = -1;
		m.cursor_type = 0;
		m.start_scan = 0x77FF;
		m.end_scan = 0x7700;
		m.hotspot_x = 0;
		m.hotspot_y = 0;
		m.screen_mask = CTM_DEFAULT_SCREEN_MASK;
		m.cursor_mask = CTM_DEFAULT_CURSOR_MASK;
		m.mickey_x = 0;
		m.mickey_y = 0;
		m.mickey8_x = 8;
		m.mickey8_y = 16;
		m.double_speed = 64;
		m.rounderr_x = 0;
		m.rounderr_y = 0;
		m.wheel_delta = 0;
		m.user_mask = 0;
		m.user_seg = 0;
		m.user_off = 0;
		m.update_left = 0;
		m.update_top = 0;
		m.update_right = -1;
		m.update_bottom = -1;
		m.press_count = [0; 3];
		m.release_count = [0; 3];
		self.pending_mouse_event_mask = 0;
	}

	fn int33_save_state_bytes(&self) -> [u8; INT33_SAVE_STATE_SIZE] {
		let m = &self.mouse;
		let mut out = [0u8; INT33_SAVE_STATE_SIZE];
		let mut cur = 0usize;
		let put = |buf: &mut [u8], pos: &mut usize, bytes: &[u8]| {
			buf[*pos..*pos + bytes.len()].copy_from_slice(bytes);
			*pos += bytes.len();
		};
		put(&mut out, &mut cur, &INT33_SAVE_MAGIC);
		put(&mut out, &mut cur, &m.x.to_le_bytes());
		put(&mut out, &mut cur, &m.y.to_le_bytes());
		put(&mut out, &mut cur, &m.min_x.to_le_bytes());
		put(&mut out, &mut cur, &m.max_x.to_le_bytes());
		put(&mut out, &mut cur, &m.min_y.to_le_bytes());
		put(&mut out, &mut cur, &m.max_y.to_le_bytes());
		put(&mut out, &mut cur, &m.cursor_visible.to_le_bytes());
		put(&mut out, &mut cur, &m.mickey8_x.to_le_bytes());
		put(&mut out, &mut cur, &m.mickey8_y.to_le_bytes());
		put(&mut out, &mut cur, &m.double_speed.to_le_bytes());
		put(&mut out, &mut cur, &m.start_scan.to_le_bytes());
		put(&mut out, &mut cur, &m.end_scan.to_le_bytes());
		put(&mut out, &mut cur, &m.hotspot_x.to_le_bytes());
		put(&mut out, &mut cur, &m.hotspot_y.to_le_bytes());
		put(&mut out, &mut cur, &[m.cursor_type, m.buttons, m.wheel_delta as u8, m.disabled as u8]);
		put(&mut out, &mut cur, &m.user_mask.to_le_bytes());
		put(&mut out, &mut cur, &m.user_seg.to_le_bytes());
		put(&mut out, &mut cur, &m.user_off.to_le_bytes());
		put(&mut out, &mut cur, &[m.display_page, 0]);
		for i in 0..16 {
			put(&mut out, &mut cur, &m.screen_mask[i].to_le_bytes());
		}
		for i in 0..16 {
			put(&mut out, &mut cur, &m.cursor_mask[i].to_le_bytes());
		}
		put(&mut out, &mut cur, &m.mickey_x.to_le_bytes());
		put(&mut out, &mut cur, &m.mickey_y.to_le_bytes());
		put(&mut out, &mut cur, &m.rounderr_x.to_le_bytes());
		put(&mut out, &mut cur, &m.rounderr_y.to_le_bytes());
		for i in 0..3 {
			put(&mut out, &mut cur, &m.press_count[i].to_le_bytes());
			put(&mut out, &mut cur, &m.release_count[i].to_le_bytes());
		}
		out
	}

	fn int33_restore_state_bytes(&mut self, buf: &[u8]) -> bool {
		if buf.len() < INT33_SAVE_STATE_SIZE || buf[0..4] != INT33_SAVE_MAGIC {
			return false;
		}
		let mut cur = 4usize;
		let get_u16 = |b: &[u8], p: &mut usize| -> u16 {
			let v = u16::from_le_bytes([b[*p], b[*p + 1]]);
			*p += 2;
			v
		};
		let get_i32 = |b: &[u8], p: &mut usize| -> i32 {
			let v = i32::from_le_bytes([b[*p], b[*p + 1], b[*p + 2], b[*p + 3]]);
			*p += 4;
			v
		};
		let m = &mut self.mouse;
		m.x = get_i32(buf, &mut cur);
		m.y = get_i32(buf, &mut cur);
		m.min_x = get_i32(buf, &mut cur);
		m.max_x = get_i32(buf, &mut cur);
		m.min_y = get_i32(buf, &mut cur);
		m.max_y = get_i32(buf, &mut cur);
		m.cursor_visible = get_i32(buf, &mut cur);
		m.mickey8_x = get_u16(buf, &mut cur).max(1);
		m.mickey8_y = get_u16(buf, &mut cur).max(1);
		m.double_speed = get_u16(buf, &mut cur);
		m.start_scan = get_u16(buf, &mut cur);
		m.end_scan = get_u16(buf, &mut cur);
		m.hotspot_x = get_u16(buf, &mut cur) as i16;
		m.hotspot_y = get_u16(buf, &mut cur) as i16;
		m.cursor_type = buf[cur];
		m.buttons = buf[cur + 1] & 0x07;
		m.wheel_delta = buf[cur + 2] as i8;
		m.disabled = buf[cur + 3] != 0;
		cur += 4;
		m.user_mask = get_u16(buf, &mut cur);
		m.user_seg = get_u16(buf, &mut cur);
		m.user_off = get_u16(buf, &mut cur);
		m.display_page = buf[cur];
		cur += 2;
		for i in 0..16 {
			m.screen_mask[i] = get_u16(buf, &mut cur);
		}
		for i in 0..16 {
			m.cursor_mask[i] = get_u16(buf, &mut cur);
		}
		m.mickey_x = get_i32(buf, &mut cur);
		m.mickey_y = get_i32(buf, &mut cur);
		m.rounderr_x = get_i32(buf, &mut cur);
		m.rounderr_y = get_i32(buf, &mut cur);
		for i in 0..3 {
			m.press_count[i] = get_u16(buf, &mut cur);
			m.release_count[i] = get_u16(buf, &mut cur);
		}
		true
	}

	fn int33(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		// CuteMouse 1.9 compatible INT 33h driver with WheelAPI and zero-collision host DOM cursor suppression.
		match r16(cpu, AX) {
			0x0000 => {
				// Reset mouse driver and re-enable
				self.mouse.disabled = false;
				self.int33_soft_reset(hw);
				set16(cpu, AX, 0xFFFF);
				set16(cpu, BX, 2);
			}
			0x0001 => {
				// Show cursor (increments internal visibility counter toward 0; suppressed from VRAM when host DOM cursor is active)
				self.mouse.update_left = 0;
				self.mouse.update_top = 0;
				self.mouse.update_right = -1;
				self.mouse.update_bottom = -1;
				self.mouse.cursor_visible = (self.mouse.cursor_visible + 1).min(0);
				let svga_en = hw.svga.is_enabled();
				self.draw_mouse_cursor(&mut hw.ram, &mut hw.vga, svga_en);
			}
			0x0002 => {
				// Hide cursor
				self.mouse.cursor_visible = self.mouse.cursor_visible.saturating_sub(1);
				self.erase_mouse_cursor(&mut hw.ram, &mut hw.vga);
			}
			0x0003 => {
				// Get position, button status (BL), and signed wheel delta (BH)
				let m = &mut self.mouse;
				let wheel = m.wheel_delta as u8;
				m.wheel_delta = 0;
				set16(cpu, BX, ((wheel as u16) << 8) | (m.buttons as u16));
				set16(cpu, CX, m.x as u16);
				set16(cpu, DX, m.y as u16);
			}
			0x0004 => {
				// Set mouse position
				let cx = r16(cpu, CX) as i16 as i32;
				let dx = r16(cpu, DX) as i16 as i32;
				let max_x = self.mouse.max_x.max(self.mouse.min_x);
				let max_y = self.mouse.max_y.max(self.mouse.min_y);
				self.mouse.x = cx.clamp(self.mouse.min_x, max_x);
				self.mouse.y = dx.clamp(self.mouse.min_y, max_y);
				self.mouse.rounderr_x = 0;
				self.mouse.rounderr_y = 0;
				let svga_en = hw.svga.is_enabled();
				self.draw_mouse_cursor(&mut hw.ram, &mut hw.vga, svga_en);
			}
			0x0005 => {
				// Get button press info; BH carries signed wheel delta
				let b = (r16(cpu, BX) as usize).min(2);
				let m = &mut self.mouse;
				let wheel = m.wheel_delta as u8;
				m.wheel_delta = 0;
				set16(cpu, AX, m.buttons as u16);
				set16(cpu, BX, ((wheel as u16) << 8) | (m.press_count[b] & 0x00FF));
				set16(cpu, CX, m.last_press_x[b] as u16);
				set16(cpu, DX, m.last_press_y[b] as u16);
				m.press_count[b] = 0;
			}
			0x0006 => {
				// Get button release info; BH carries signed wheel delta
				let b = (r16(cpu, BX) as usize).min(2);
				let m = &mut self.mouse;
				let wheel = m.wheel_delta as u8;
				m.wheel_delta = 0;
				set16(cpu, AX, m.buttons as u16);
				set16(cpu, BX, ((wheel as u16) << 8) | (m.release_count[b] & 0x00FF));
				set16(cpu, CX, m.last_release_x[b] as u16);
				set16(cpu, DX, m.last_release_y[b] as u16);
				m.release_count[b] = 0;
			}
			0x0007 => {
				// Set horizontal min/max
				self.mouse_custom_bounds = true;
				let a = r16(cpu, CX) as i16 as i32;
				let b = r16(cpu, DX) as i16 as i32;
				self.mouse.min_x = a.min(b);
				self.mouse.max_x = a.max(b);
				self.mouse.x = self.mouse.x.clamp(self.mouse.min_x, self.mouse.max_x);
			}
			0x0008 => {
				// Set vertical min/max
				self.mouse_custom_bounds = true;
				let a = r16(cpu, CX) as i16 as i32;
				let b = r16(cpu, DX) as i16 as i32;
				self.mouse.min_y = a.min(b);
				self.mouse.max_y = a.max(b);
				self.mouse.y = self.mouse.y.clamp(self.mouse.min_y, self.mouse.max_y);
			}
			0x0009 => {
				// Define graphics cursor (BX=hotspot X, CX=hotspot Y, ES:DX=32-word mask bitmap)
				self.mouse.hotspot_x = r16(cpu, BX) as i16;
				self.mouse.hotspot_y = r16(cpu, CX) as i16;
				let addr = ((cpu.seg[ES].selector as usize) << 4) + r16(cpu, DX) as usize;
				if addr + 64 <= hw.ram.len() {
					for i in 0..16 {
						self.mouse.screen_mask[i] = u16::from_le_bytes([hw.ram[addr + i * 2], hw.ram[addr + i * 2 + 1]]);
						self.mouse.cursor_mask[i] = u16::from_le_bytes([hw.ram[addr + 32 + i * 2], hw.ram[addr + 32 + i * 2 + 1]]);
					}
				}
			}
			0x000A => {
				// Define text cursor (BX=0 software mask, nonzero hardware scanlines)
				self.mouse.cursor_type = if r16(cpu, BX) != 0 { 1 } else { 0 };
				self.mouse.start_scan = r16(cpu, CX);
				self.mouse.end_scan = r16(cpu, DX);
			}
			0x000B => {
				// Read motion counters (signed 16-bit mickeys since last call)
				let mx = self.mouse.mickey_x.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
				let my = self.mouse.mickey_y.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
				set16(cpu, CX, mx);
				set16(cpu, DX, my);
				self.mouse.mickey_x = 0;
				self.mouse.mickey_y = 0;
			}
			0x000C => {
				// Install user event handler (CX=mask, ES:DX=handler)
				self.mouse.user_mask = r16(cpu, CX);
				self.mouse.user_seg = cpu.seg[ES].selector;
				self.mouse.user_off = r16(cpu, DX);
			}
			0x000F => {
				// Set mickeys per 8 pixels ratio (ignore zero, per CuteMouse FOOLPROOF)
				let cx = r16(cpu, CX);
				let dx = r16(cpu, DX);
				if cx != 0 && dx != 0 {
					self.mouse.mickey8_x = cx;
					self.mouse.mickey8_y = dx;
				}
			}
			0x0010 => {
				// Define screen region for updating
				let x1 = r16(cpu, CX) as i16 as i32;
				let y1 = r16(cpu, DX) as i16 as i32;
				let x2 = r16(cpu, SI) as i16 as i32;
				let y2 = r16(cpu, DI) as i16 as i32;
				self.mouse.update_left = x1.min(x2);
				self.mouse.update_right = x1.max(x2);
				self.mouse.update_top = y1.min(y2);
				self.mouse.update_bottom = y1.max(y2);
			}
			0x0011 => {
				// CuteMouse WheelAPI check: AX='WM' (0x574D), CX=capability bits
				set16(cpu, AX, INT33_WHEEL_API_MAGIC);
				set16(cpu, BX, 0x0000);
				set16(cpu, CX, INT33_WHEEL_API_CAPS);
			}
			0x0013 => {
				// Define double-speed threshold (0 resets to default 64 mickeys/sec)
				let dx = r16(cpu, DX);
				self.mouse.double_speed = if dx == 0 { 64 } else { dx };
			}
			0x0014 => {
				// Swap user event handlers
				let old_mask = self.mouse.user_mask;
				let old_seg = self.mouse.user_seg;
				let old_off = self.mouse.user_off;
				self.mouse.user_mask = r16(cpu, CX);
				self.mouse.user_seg = cpu.seg[ES].selector;
				self.mouse.user_off = r16(cpu, DX);
				set16(cpu, CX, old_mask);
				cpu.load_segment(hw, ES, old_seg);
				set16(cpu, DX, old_off);
			}
			0x0015 => {
				// Return driver state storage requirement
				set16(cpu, BX, INT33_SAVE_STATE_SIZE as u16);
			}
			0x0016 => {
				// Save driver state to ES:DX
				let addr = ((cpu.seg[ES].selector as usize) << 4) + r16(cpu, DX) as usize;
				if addr + INT33_SAVE_STATE_SIZE <= hw.ram.len() {
					let bytes = self.int33_save_state_bytes();
					hw.ram[addr..addr + INT33_SAVE_STATE_SIZE].copy_from_slice(&bytes);
				}
			}
			0x0017 => {
				// Restore driver state from ES:DX
				let addr = ((cpu.seg[ES].selector as usize) << 4) + r16(cpu, DX) as usize;
				if addr + INT33_SAVE_STATE_SIZE <= hw.ram.len() {
					let mut buf = [0u8; INT33_SAVE_STATE_SIZE];
					buf.copy_from_slice(&hw.ram[addr..addr + INT33_SAVE_STATE_SIZE]);
					self.int33_restore_state_bytes(&buf);
					let svga_en = hw.svga.is_enabled();
					self.draw_mouse_cursor(&mut hw.ram, &mut hw.vga, svga_en);
				}
			}
			0x001A => {
				// Set mouse sensitivity (mickey ratios + double-speed threshold)
				let bx = r16(cpu, BX);
				let cx = r16(cpu, CX);
				let dx = r16(cpu, DX);
				if bx != 0 {
					self.mouse.mickey8_x = bx;
				}
				if cx != 0 {
					self.mouse.mickey8_y = cx;
				}
				self.mouse.double_speed = if dx == 0 { 64 } else { dx };
			}
			0x001B => {
				// Get mouse sensitivity
				set16(cpu, BX, self.mouse.mickey8_x);
				set16(cpu, CX, self.mouse.mickey8_y);
				set16(cpu, DX, self.mouse.double_speed);
			}
			0x001D => {
				// Define display page number
				self.mouse.display_page = r16(cpu, BX) as u8;
			}
			0x001E => {
				// Return display page number
				set16(cpu, BX, self.mouse.display_page as u16);
			}
			0x001F => {
				// Disable mouse driver
				self.mouse.disabled = true;
				self.mouse.buttons = 0;
				self.mouse.cursor_visible = -1;
				self.erase_mouse_cursor(&mut hw.ram, &mut hw.vga);
				set16(cpu, AX, 0x001F);
			}
			0x0020 => {
				// Enable mouse driver
				self.mouse.disabled = false;
				set16(cpu, AX, 0x0020);
			}
			0x0021 => {
				// Software reset (does not re-enable disabled driver)
				self.int33_soft_reset(hw);
				set16(cpu, AX, 0xFFFF);
				set16(cpu, BX, 2);
			}
			0x0023 => {
				// Get language for messages (0 = English)
				set16(cpu, BX, 0);
			}
			0x0024 => {
				// Get software version, mouse type, IRQ (CuteMouse 1.9 reports MS 7.05)
				set16(cpu, BX, INT33_CTM_MS_VERSION);
				set_hi(cpu, CX, 0x04); // PS/2
				set_lo(cpu, CX, 0x00); // IRQ 0 (PS/2)
			}
			0x0026 => {
				// Get maximum virtual coordinates
				set16(cpu, BX, if self.mouse.disabled { 1 } else { 0 });
				set16(cpu, CX, self.mouse.max_x as u16);
				set16(cpu, DX, self.mouse.max_y as u16);
			}
			0x0027 => {
				// Get screen/cursor masks and mickey counters
				let mx = self.mouse.mickey_x.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
				let my = self.mouse.mickey_y.clamp(i16::MIN as i32, i16::MAX as i32) as i16 as u16;
				set16(cpu, AX, self.mouse.start_scan);
				set16(cpu, BX, self.mouse.end_scan);
				set16(cpu, CX, mx);
				set16(cpu, DX, my);
				self.mouse.mickey_x = 0;
				self.mouse.mickey_y = 0;
			}
			0x002A => {
				// Get cursor hot spot
				let hide_cnt = if self.mouse.cursor_visible >= 0 {
					0u16
				} else {
					(-self.mouse.cursor_visible) as u16
				};
				set16(cpu, AX, hide_cnt);
				set16(cpu, BX, self.mouse.hotspot_x as u16);
				set16(cpu, CX, self.mouse.hotspot_y as u16);
				set16(cpu, DX, 0x0004); // PS/2
			}
			0x0031 => {
				// Get current minimum/maximum virtual coordinates
				set16(cpu, AX, self.mouse.min_x as u16);
				set16(cpu, BX, self.mouse.min_y as u16);
				set16(cpu, CX, self.mouse.max_x as u16);
				set16(cpu, DX, self.mouse.max_y as u16);
			}
			0x0032 => {
				// Get supported advanced functions flag
				set16(cpu, AX, INT33_ADVANCED_FUNCS_MASK);
				set16(cpu, BX, 0);
				set16(cpu, CX, 0);
				set16(cpu, DX, 0);
			}
			_ => {}
		}
	}

	fn int74(&mut self, cpu: &mut Cpu, hw: &mut Hw) {
		let byte = lo(cpu, AX);
		if self.ps2_packet_buf.is_empty() && byte & 0x08 == 0 {
			cpu.rflags &= !1;
			return;
		}
		self.ps2_packet_buf.push(byte);
		if self.ps2_packet_buf.len() < self.ps2_packet_size {
			cpu.rflags &= !1;
			return;
		}
		let b: Vec<u8> = std::mem::take(&mut self.ps2_packet_buf);
		if self.ps2_handler_seg == 0 && self.ps2_handler_off == 0 {
			cpu.rflags &= !1;
			return;
		}
		let p = ((BIOS_ROM_SEG << 4) + INT74_CB_PTR_OFF) as usize;
		hw.ram[p..p + 2].copy_from_slice(&self.ps2_handler_off.to_le_bytes());
		hw.ram[p + 2..p + 4].copy_from_slice(&self.ps2_handler_seg.to_le_bytes());
		set16(cpu, AX, b[0] as u16);
		set16(cpu, BX, *b.get(1).unwrap_or(&0) as u16);
		set16(cpu, CX, *b.get(2).unwrap_or(&0) as u16);
		set16(cpu, DX, *b.get(3).unwrap_or(&0) as u16);
		cpu.rflags |= 1;
	}
}

fn vbe_mode(hw: &Hw, mode: u16) -> Option<(u32, u32, u32)> {
	use crate::svga::*;
	if mode == VBE_DYNAMIC_MODE_16BPP
		|| mode == VBE_DYNAMIC_MODE_32BPP
		|| mode == VBE_DYNAMIC_MODE_32BPP_ALT
	{
		let (w, h) = hw.svga.preferred_display_size();
		return Some((w, h, if mode == VBE_DYNAMIC_MODE_16BPP { 16 } else { 32 }));
	}
	VBE_MODES.iter().find(|m| m.0 == mode).map(|m| (m.1, m.2, m.3))
}

/// The VBE_MODES table of bios.ts: (mode, width, height, bpp).
pub const VBE_MODES: &[(u16, u32, u32, u32)] = &[
	(0x0101, 640, 480, 8),
	(0x0103, 800, 600, 8),
	(0x0105, 1024, 768, 8),
	(0x0107, 1280, 1024, 8),
	(0x0111, 640, 480, 16),
	(0x0112, 640, 480, 24),
	(0x0114, 800, 600, 16),
	(0x0115, 800, 600, 24),
	(0x0117, 1024, 768, 16),
	(0x0118, 1024, 768, 24),
	(0x011A, 1280, 1024, 16),
	(0x011B, 1280, 1024, 24),
	(0x0140, 640, 480, 32),
	(0x0141, 800, 600, 32),
	(0x0142, 1024, 768, 32),
	(0x0143, 1280, 1024, 32),
	(0x0144, 1280, 720, 16),
	(0x0145, 1280, 720, 32),
	(0x0146, 1280, 800, 16),
	(0x0147, 1280, 800, 32),
	(0x0148, 1366, 768, 16),
	(0x0149, 1366, 768, 32),
	(0x014A, 1440, 900, 16),
	(0x014B, 1440, 900, 32),
	(0x014C, 1600, 900, 16),
	(0x014D, 1600, 900, 32),
	(0x014E, 1680, 1050, 16),
	(0x014F, 1680, 1050, 32),
	(0x0150, 1920, 1080, 16),
	(0x0151, 1920, 1080, 32),
	(0x0152, 2560, 1440, 32),
];

#[allow(clippy::too_many_arguments)]
fn scroll_window(hw: &mut Hw, cols: usize, up: bool, lines: usize, attr: u8, top: usize, left: usize, bottom: usize, right: usize) {
	let height = bottom + 1 - top.min(bottom + 1);
	let cell = |r: usize, c: usize| 0xB8000 + (r * cols + c) * 2;
	let ram = &mut hw.ram;
	if lines == 0 || lines >= height {
		for r in top..=bottom {
			for c in left..=right {
				ram[cell(r, c)] = 0x20;
				ram[cell(r, c) + 1] = attr;
			}
		}
		return;
	}
	if up {
		for r in top..=bottom - lines {
			for c in left..=right {
				let (d, s) = (cell(r, c), cell(r + lines, c));
				ram[d] = ram[s];
				ram[d + 1] = ram[s + 1];
			}
		}
		for r in bottom - lines + 1..=bottom {
			for c in left..=right {
				ram[cell(r, c)] = 0x20;
				ram[cell(r, c) + 1] = attr;
			}
		}
	} else {
		for r in (top + lines..=bottom).rev() {
			for c in left..=right {
				let (d, s) = (cell(r, c), cell(r - lines, c));
				ram[d] = ram[s];
				ram[d + 1] = ram[s + 1];
			}
		}
		for r in top..top + lines {
			for c in left..=right {
				ram[cell(r, c)] = 0x20;
				ram[cell(r, c) + 1] = attr;
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::disk::{Disk, MemSource};
	use crate::machine::{ColdBootConfig, Machine, MachineConfig};
	use std::io::Read;

	fn make_test_machine() -> Machine {
		let mut mbr = vec![0u8; 512];
		mbr[0] = 0xF4; // hlt
		mbr[510] = 0x55;
		mbr[511] = 0xAA;
		let disk = Disk::new(Box::new(MemSource(mbr)), 0x80, false);
		Machine::boot_cold(ColdBootConfig {
			disks: vec![(0x80, disk)],
			boot_drive: Some(0x80),
			..Default::default()
		})
		.expect("boot_cold")
	}

	fn call_int33(m: &mut Machine, ax: u16, bx: u16, cx: u16, dx: u16) -> (u16, u16, u16, u16) {
		set16(&mut m.cpu, AX, ax);
		set16(&mut m.cpu, BX, bx);
		set16(&mut m.cpu, CX, cx);
		set16(&mut m.cpu, DX, dx);
		m.board.bios.int33(&mut m.cpu, &mut m.board.hw);
		(r16(&m.cpu, AX), r16(&m.cpu, BX), r16(&m.cpu, CX), r16(&m.cpu, DX))
	}

	#[test]
	fn int33_zero_collision_when_host_dom_cursor_active() {
		let mut m = make_test_machine();
		assert!(m.host_dom_cursor_active());
		assert!(m.board.bios.is_host_dom_cursor_active());

		// Fill 80x25 text VRAM with a known pattern
		m.board.hw.vga.set_mode(&mut m.board.hw.ram, 0x03);
		for cell in 0..(80 * 25) {
			m.board.hw.ram[0xB8000 + cell * 2] = b'A' + (cell % 26) as u8;
			m.board.hw.ram[0xB8000 + cell * 2 + 1] = 0x1E;
		}
		let vram_before = m.board.hw.ram[0xB8000..0xB8000 + 80 * 25 * 2].to_vec();

		// Reset driver and show cursor (AX=0000, AX=0001)
		let (ax, bx, _, _) = call_int33(&mut m, 0x0000, 0, 0, 0);
		assert_eq!(ax, 0xFFFF);
		assert_eq!(bx, 2);
		call_int33(&mut m, 0x0001, 0, 0, 0);
		assert_eq!(m.board.bios.mouse.cursor_visible, 0);
		assert!(!m.board.bios.is_cursor_drawn_by_guest());

		// Set position (AX=0004) and move + click across the screen
		call_int33(&mut m, 0x0004, 0, 160, 80);
		let (_, _, cx, dx) = call_int33(&mut m, 0x0003, 0, 0, 0);
		assert_eq!((cx, dx), (160, 80));

		// Move via host absolute pointer (center of 720x400 9-dot text mode -> ~320x100 in 640x200 virtual space) with left click
		m.mouse_move_abs(360.0, 200.0, 1);
		let (_, buttons, mx, my) = call_int33(&mut m, 0x0003, 0, 0, 0);
		assert_eq!(buttons, 1);
		assert!((mx as i32 - 320).abs() <= 1, "expected ~320, got {mx}");
		assert!((my as i32 - 100).abs() <= 1, "expected ~100, got {my}");

		// AX=0005 button press info
		let (btn_mask, press_cnt, px, py) = call_int33(&mut m, 0x0005, 0, 0, 0);
		assert_eq!(btn_mask, 1);
		assert_eq!(press_cnt, 1);
		assert_eq!((px, py), (mx, my));

		// Release button at 3/4 of 720x400 (540, 300) and check AX=0006 -> ~480x150
		m.mouse_move_abs(540.0, 300.0, 0);
		let (btn_mask_r, rel_cnt, rx, ry) = call_int33(&mut m, 0x0006, 0, 0, 0);
		assert_eq!(btn_mask_r, 0);
		assert_eq!(rel_cnt, 1);
		assert!((rx as i32 - 480).abs() <= 1, "expected ~480, got {rx}");
		assert!((ry as i32 - 150).abs() <= 1, "expected ~150, got {ry}");

		// AX=000B motion counters should report positive delta and reset to 0
		let (_, _, mick_x, mick_y) = call_int33(&mut m, 0x000B, 0, 0, 0);
		assert!((mick_x as i16) > 0, "expected positive mickey_x, got {}", mick_x as i16);
		assert!((mick_y as i16) > 0, "expected positive mickey_y, got {}", mick_y as i16);
		let (_, _, mick_x2, mick_y2) = call_int33(&mut m, 0x000B, 0, 0, 0);
		assert_eq!((mick_x2, mick_y2), (0, 0));

		// Zero VRAM bytes touched while host_dom_cursor_active == true!
		assert_eq!(&m.board.hw.ram[0xB8000..0xB8000 + 80 * 25 * 2], &vram_before[..]);

		// Switching to raw capture (host_dom_cursor_active = false) draws XOR cursor at current cell
		m.set_host_dom_cursor_active(false, None);
		assert!(m.board.bios.is_cursor_drawn_by_guest());
		let col = (m.board.bios.mouse.x / 8) as usize;
		let row = (m.board.bios.mouse.y / 8) as usize;
		let attr_addr = 0xB8000 + (row * 80 + col) * 2 + 1;
		assert_eq!(m.board.hw.ram[attr_addr], 0x1E ^ 0x77);

		// Switching back to host DOM cursor cleanly restores the exact original attribute
		m.set_host_dom_cursor_active(true, None);
		assert!(!m.board.bios.is_cursor_drawn_by_guest());
		assert_eq!(&m.board.hw.ram[0xB8000..0xB8000 + 80 * 25 * 2], &vram_before[..]);
	}

	#[test]
	fn int33_user_event_handler_invoked_with_zero_vram_collision() {
		let mut m = make_test_machine();
		m.board.hw.vga.set_mode(&mut m.board.hw.ram, 0x03);
		// Set up a valid real-mode stack at 0x2000:0x0100
		m.cpu.seg[SS].selector = 0x2000;
		m.cpu.seg[SS].base = 0x20000;
		m.cpu.gpr[SP] = 0x0100;

		// Place a tiny real-mode far callback at 0x3000:0x0000:
		//   mov word ptr cs:[0x0020], ax  (2E A3 20 00)
		//   mov word ptr cs:[0x0022], cx  (2E 89 0E 22 00)
		//   mov word ptr cs:[0x0024], dx  (2E 89 16 24 00)
		//   retf                          (CB)
		let cb_pa = 0x30000usize;
		let code: [u8; 15] = [
			0x2E, 0xA3, 0x20, 0x00,
			0x2E, 0x89, 0x0E, 0x22, 0x00,
			0x2E, 0x89, 0x16, 0x24, 0x00,
			0xCB,
		];
		m.board.hw.ram[cb_pa..cb_pa + code.len()].copy_from_slice(&code);

		// Install user handler via AX=000C (ES=0x3000, DX=0x0000, CX=0x0003 move+Lpress)
		m.cpu.seg[ES].selector = 0x3000;
		m.cpu.seg[ES].base = 0x30000;
		call_int33(&mut m, 0x000C, 0, 0x0003, 0x0000);

		// Trigger movement + left press (center of 720x400 9-dot text mode -> ~320x100 virtual)
		m.mouse_move_abs(360.0, 200.0, 1);

		let got_mask = u16::from_le_bytes([m.board.hw.ram[cb_pa + 0x20], m.board.hw.ram[cb_pa + 0x21]]);
		let got_x = u16::from_le_bytes([m.board.hw.ram[cb_pa + 0x22], m.board.hw.ram[cb_pa + 0x23]]);
		let got_y = u16::from_le_bytes([m.board.hw.ram[cb_pa + 0x24], m.board.hw.ram[cb_pa + 0x25]]);
		assert_eq!(got_mask, 0x0003);
		assert!((got_x as i32 - 320).abs() <= 1, "expected ~320, got {got_x}");
		assert!((got_y as i32 - 100).abs() <= 1, "expected ~100, got {got_y}");
	}

	#[test]
	fn dos_dynamic_text_mode_resize_and_zero_pixel_corruption_on_msdos_snapshot() {
		let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
		let snap_path = repo.join("public/vibedos-states/msdos.vds.br");
		let img_path = repo.join("scripts/v86/images/msdos4.img");
		if !snap_path.exists() {
			eprintln!("skipping msdos snapshot test: {} not found", snap_path.display());
			return;
		}
		let raw = std::fs::read(&snap_path).expect("read msdos.vds.br");
		let mut vds = Vec::new();
		brotli_decompressor::Decompressor::new(&raw[..], 1 << 16).read_to_end(&mut vds).expect("brotli");
		let mut cfg = MachineConfig::default();
		if img_path.exists() {
			let disk = Disk::new(Box::new(MemSource(std::fs::read(&img_path).expect("read msdos4.img"))), 0, false);
			cfg.disks.push((0, disk));
		}
		let mut m = Machine::restore(&vds, cfg).expect("load msdos snapshot");
		assert!(!m.cpu.sys.protected());
		assert!(m.board.hw.vga.is_text_mode());
		assert_eq!((m.board.hw.vga.text_cols, m.board.hw.vga.text_rows), (80, 25));

		// Dynamically resize DOS text mode for a 1280x694 maximized vibeBox window
		let (w, h) = m.request_display_resize(1280, 694);
		assert_eq!((m.board.hw.vga.text_cols, m.board.hw.vga.text_rows), (142, 43));
		assert_eq!((w, h), (142 * 9, 43 * 16));
		assert_eq!(u16::from_le_bytes([m.board.hw.ram[0x44A], m.board.hw.ram[0x44B]]), 142);
		assert_eq!(m.board.hw.ram[0x484], 42);
		assert_eq!(u16::from_le_bytes([m.board.hw.ram[0x44C], m.board.hw.ram[0x44D]]), (142 * 43 * 2) as u16);

		// Type "dir\r" and run MS-DOS so COMMAND.COM prints at the resized 142x43 grid
		m.run_instructions(1_000_000);
		for sc in [0x20u8, 0x17, 0x13, 0x1C] {
			m.key(sc);
			m.run_instructions(20_000);
			m.key(sc | 0x80);
			m.run_instructions(20_000);
		}
		m.run_instructions(30_000_000);
		assert_eq!((m.board.hw.vga.text_cols, m.board.hw.vga.text_rows), (142, 43));
		if img_path.exists() {
			let screen = m.text_screen();
			assert!(screen.contains("File(s)"), "expected dir output on resized 142x43 screen:\n{screen}");
		}

		// Render frame before moving mouse (with INT 33h cursor explicitly enabled by a DOS app)
		call_int33(&mut m, 0x0000, 0, 0, 0);
		call_int33(&mut m, 0x0001, 0, 0, 0);
		let mut before_rgba = Vec::new();
		let (bw, bh) = m.board.hw.vga.render(&m.board.hw.ram, 0.0, &mut before_rgba);
		assert_eq!((bw, bh), (w, h));

		// Sweep mouse across the resized DOS screen with clicks
		for step in 0..20 {
			let mx = (step as f64 / 19.0) * (w - 1) as f64;
			let my = (step as f64 / 19.0) * (h - 1) as f64;
			let btn = if step % 3 == 0 { 1 } else { 0 };
			m.mouse_move_abs(mx, my, btn);
		}

		// Render frame after moving mouse: must have 0.00% pixel corruption
		let mut after_rgba = Vec::new();
		let (aw, ah) = m.board.hw.vga.render(&m.board.hw.ram, 0.0, &mut after_rgba);
		assert_eq!((aw, ah), (w, h));
		let diff_pixels = before_rgba
			.iter()
			.zip(after_rgba.iter())
			.filter(|(a, b)| a != b)
			.count();
		assert_eq!(diff_pixels, 0, "expected 0.00% pixel corruption after mouse sweep on resized MS-DOS");
	}

	#[test]
	fn int09_int16_e0_extended_arrow_and_nav_keys() {
		let mut m = make_test_machine();
		// Set up a valid real-mode stack so set_zf can patch stacked FLAGS.
		m.cpu.seg[SS].selector = 0x2000;
		m.cpu.seg[SS].base = 0x20000;
		m.cpu.gpr[SP] = 0x0100;

		let call_int16 = |m: &mut Machine, ah: u8| -> (u16, bool) {
			set_hi(&mut m.cpu, AX, ah);
			m.board.bios.int16(&mut m.cpu, &mut m.board.hw);
			let zf = (m.cpu.rflags & 0x40) != 0;
			(r16(&m.cpu, AX), zf)
		};

		let push_and_int09 = |m: &mut Machine, sc: u8| {
			m.board.hw.chip.push_scancode(sc);
			m.board.bios.int09(&mut m.board.hw);
		};

		let arrows: [u8; 4] = [0x48, 0x50, 0x4B, 0x4D]; // Up, Down, Left, Right

		for &sc in &arrows {
			// Extended make: 0xE0 prefix followed by scancode.
			push_and_int09(&mut m, 0xE0);
			assert_ne!(m.board.hw.ram[BDA_KBD_SHIFT3] & BDA_KBD_E0_PREFIX, 0);
			push_and_int09(&mut m, sc);
			assert_eq!(m.board.hw.ram[BDA_KBD_SHIFT3] & BDA_KBD_E0_PREFIX, 0);

			// Legacy peek (AH=01h) returns AL=0x00, AH=sc.
			let (legacy_peek, zf) = call_int16(&mut m, 0x01);
			assert!(!zf);
			assert_eq!(legacy_peek, (sc as u16) << 8);

			// Enhanced peek (AH=11h) returns AL=0xE0, AH=sc.
			let (enh_peek, zf) = call_int16(&mut m, 0x11);
			assert!(!zf);
			assert_eq!(enh_peek, ((sc as u16) << 8) | 0xE0);

			// Enhanced read (AH=10h) returns AL=0xE0, AH=sc.
			let (enh_read, _) = call_int16(&mut m, 0x10);
			assert_eq!(enh_read, ((sc as u16) << 8) | 0xE0);

			// Extended break clears prefix cleanly and does not enqueue.
			push_and_int09(&mut m, 0xE0);
			push_and_int09(&mut m, sc | 0x80);
			assert_eq!(m.board.hw.ram[BDA_KBD_SHIFT3] & BDA_KBD_E0_PREFIX, 0);
			let (_, empty_zf) = call_int16(&mut m, 0x11);
			assert!(empty_zf);

			// Legacy read (AH=00h) returns AL=0x00, AH=sc.
			push_and_int09(&mut m, 0xE0);
			push_and_int09(&mut m, sc);
			let (legacy_read, _) = call_int16(&mut m, 0x00);
			assert_eq!(legacy_read, (sc as u16) << 8);

			// Non-extended (no 0xE0 prefix) still returns AL=0x00 on both AH=00h and AH=10h.
			push_and_int09(&mut m, sc);
			let (numpad_enh, _) = call_int16(&mut m, 0x10);
			assert_eq!(numpad_enh, (sc as u16) << 8);
		}
	}

	#[test]
	fn int33_cutemouse_19_extensions() {
		let mut m = make_test_machine();
		m.board.hw.vga.set_mode(&mut m.board.hw.ram, 0x03);
		call_int33(&mut m, 0x0000, 0, 0, 0);

		// WheelAPI check AX=0x0011 -> AX='WM' (0x574D), CX capability bit 0
		let (ax, bx, cx, _) = call_int33(&mut m, 0x0011, 0, 0, 0);
		assert_eq!(ax, 0x574D);
		assert_eq!(bx, 0x0000);
		assert_eq!(cx, INT33_WHEEL_API_CAPS);

		// Wheel counter in BH on AX=0x0003 and cleared after read
		m.board.bios.add_wheel_delta(5);
		let (_, bx, _, _) = call_int33(&mut m, 0x0003, 0, 0, 0);
		assert_eq!((bx >> 8) as i8, 5);
		let (_, bx2, _, _) = call_int33(&mut m, 0x0003, 0, 0, 0);
		assert_eq!((bx2 >> 8) as i8, 0);

		// Wheel counter in BH on AX=0x0005 and AX=0x0006
		m.board.bios.add_wheel_delta(-3);
		let (_, bx_p, _, _) = call_int33(&mut m, 0x0005, 0, 0, 0);
		assert_eq!((bx_p >> 8) as i8, -3);
		m.board.bios.add_wheel_delta(2);
		let (_, bx_r, _, _) = call_int33(&mut m, 0x0006, 0, 0, 0);
		assert_eq!((bx_r >> 8) as i8, 2);

		// Mickey ratio (0x000F), double-speed threshold (0x0013), sensitivity (0x001B)
		call_int33(&mut m, 0x000F, 0, 12, 24);
		call_int33(&mut m, 0x0013, 0, 0, 40);
		let (_, sx, sy, ds) = call_int33(&mut m, 0x001B, 0, 0, 0);
		assert_eq!((sx, sy, ds), (12, 24, 40));

		// State save/restore (0x0015 / 0x0016 / 0x0017) using guest RAM at ES:DX = 0x1000:0x0000
		call_int33(&mut m, 0x0004, 0, 123, 77);
		let (_, sz, _, _) = call_int33(&mut m, 0x0015, 0, 0, 0);
		assert_eq!(sz as usize, INT33_SAVE_STATE_SIZE);
		m.cpu.load_segment(&mut m.board.hw, ES, 0x1000);
		call_int33(&mut m, 0x0016, sz, 0, 0x0000);

		// Disable (0x001F), soft reset (0x0021 keeps disabled), enable (0x0020)
		let (d_ax, _, _, _) = call_int33(&mut m, 0x001F, 0, 0, 0);
		assert_eq!(d_ax, 0x001F);
		assert!(m.board.bios.mouse.disabled);
		let (sr_ax, _, _, _) = call_int33(&mut m, 0x0021, 0, 0, 0);
		assert_eq!(sr_ax, 0xFFFF);
		assert!(m.board.bios.mouse.disabled);
		let (e_ax, _, _, _) = call_int33(&mut m, 0x0020, 0, 0, 0);
		assert_eq!(e_ax, 0x0020);
		assert!(!m.board.bios.mouse.disabled);

		// Restore state from ES:DX
		m.cpu.load_segment(&mut m.board.hw, ES, 0x1000);
		call_int33(&mut m, 0x0017, sz, 0, 0x0000);
		assert_eq!((m.board.bios.mouse.x, m.board.bios.mouse.y), (123, 77));
		assert_eq!((m.board.bios.mouse.mickey8_x, m.board.bios.mouse.mickey8_y, m.board.bios.mouse.double_speed), (12, 24, 40));

		// Driver info AX=0x0024 -> CuteMouse 1.9 reported MS 7.05, PS/2, IRQ 0
		let (_, ver, info_cx, _) = call_int33(&mut m, 0x0024, 0, 0, 0);
		assert_eq!(ver, 0x0705);
		assert_eq!(info_cx, 0x0400);
		assert_eq!(call_int33(&mut m, 0x0032, 0, 0, 0).0, INT33_ADVANCED_FUNCS_MASK);
	}

	#[test]
	fn int15_e820_includes_acpi_reclaimable_entry() {
		let mut m = make_test_machine();
		m.cpu.load_segment(&mut m.board.hw, ES, 0x1000);
		let dst = 0x10000usize;
		let mut entries: Vec<(u64, u64, u32)> = Vec::new();
		let mut cont: u32 = 0;
		for _ in 0..16 {
			m.cpu.gpr[AX] = 0xE820;
			m.cpu.gpr[BX] = cont as u64;
			m.cpu.gpr[CX] = 20;
			m.cpu.gpr[DX] = 0x534D_4150;
			m.cpu.gpr[DI] = 0;
			m.board.bios.int15(&mut m.cpu, &mut m.board.hw);
			assert_eq!(m.cpu.gpr[AX] as u32, 0x534D_4150);
			assert_eq!(m.cpu.gpr[CX] as u32, 20);
			let b = &m.board.hw.ram[dst..dst + 20];
			let base = u64::from_le_bytes(b[0..8].try_into().unwrap());
			let len = u64::from_le_bytes(b[8..16].try_into().unwrap());
			let typ = u32::from_le_bytes(b[16..20].try_into().unwrap());
			entries.push((base, len, typ));
			cont = m.cpu.gpr[BX] as u32;
			if cont == 0 {
				break;
			}
		}
		assert_eq!(cont, 0, "E820 loop must terminate with EBX=0");
		let acpi: Vec<_> = entries.iter().filter(|e| e.2 == 3).copied().collect();
		assert_eq!(acpi.len(), 1, "expected exactly one Type 3 ACPI Reclaimable entry");
		let (acpi_base, acpi_len, _) = acpi[0];
		assert_eq!(acpi_base, 0xFA000);
		assert_eq!(acpi_len, 0x6000);
		let acpi_end = acpi_base + acpi_len;
		for &(base, len, typ) in &entries {
			if typ == 1 {
				let end = base + len;
				assert!(
					acpi_end <= base || end <= acpi_base,
					"ACPI reclaimable region [{acpi_base:#x}, {acpi_end:#x}) overlaps usable RAM [{base:#x}, {end:#x})"
				);
			}
		}
	}

	#[test]
	fn vbe_4f01_writes_lin_bytes_per_scan_line() {
		let mut m = make_test_machine();
		m.cpu.load_segment(&mut m.board.hw, ES, 0x1000);
		let dst = 0x10000usize;
		for &(mode, expected_w, expected_bpp) in &[
			(0x0117u16, 1024u32, 16u32),
			(0x0118u16, 1024u32, 24u32),
			(0x0142u16, 1024u32, 32u32),
			(0x0141u16, 800u32, 32u32),
		] {
			m.board.hw.ram[dst..dst + 256].fill(0xAA);
			set16(&mut m.cpu, AX, 0x4F01);
			set16(&mut m.cpu, CX, mode);
			set16(&mut m.cpu, DI, 0x0000);
			m.board.bios.vbe(&mut m.cpu, &mut m.board.hw);
			assert_eq!(r16(&m.cpu, AX), 0x004F, "mode {mode:#x} failed");
			let info = &m.board.hw.ram[dst..dst + 256];
			let expected_pitch = (expected_w * (expected_bpp / 8)) as u16;
			let bytes_per_scan = u16::from_le_bytes([info[0x10], info[0x11]]);
			let lin_bytes_per_scan = u16::from_le_bytes([info[0x32], info[0x33]]);
			assert_eq!(bytes_per_scan, expected_pitch, "mode {mode:#x} BytesPerScanLine");
			assert_eq!(lin_bytes_per_scan, expected_pitch, "mode {mode:#x} LinBytesPerScanLine");
		}
	}

	#[test]
	fn cold_boot_sets_cmos_hdd_fdpt_and_omits_pci_hole_below_3_5g() {
		use crate::disk::{Disk, MemSource};
		use crate::machine::ColdBootConfig;

		let mut img = vec![0u8; 2 * 1024 * 1024];
		img[510] = 0x55;
		img[511] = 0xAA;
		let disk = Disk::new(Box::new(MemSource(img)), 0x80, false);
		let expected_geom = disk.geometry;
		let cfg = ColdBootConfig::default()
			.with_ram_size(256 << 20)
			.with_vram_size(16 << 20)
			.with_disk(0x80, disk);
		let mut m = Machine::boot_cold(cfg).expect("boot_cold");

		// CMOS 0x12/0x19 + standard checksum (0x10..=0x2D) expose HDD 0 type 47.
		assert_eq!(m.board.hw.chip.cmos[0x12], 0xF0);
		assert_eq!(m.board.hw.chip.cmos[0x19], 47);
		assert_eq!(m.board.hw.chip.cmos[0x1A], 0);
		let csum: u16 = m.board.hw.chip.cmos[0x10..=0x2D].iter().map(|&b| b as u16).sum();
		assert_eq!(
			u16::from_be_bytes([m.board.hw.chip.cmos[0x2E], m.board.hw.chip.cmos[0x2F]]),
			csum
		);

		// IVT INT 41h points to the 16-byte FDPT at F000:E401 matching drive 0x80 CHS geometry.
		let off = u16::from_le_bytes([m.board.hw.ram[0x41 * 4], m.board.hw.ram[0x41 * 4 + 1]]);
		let seg = u16::from_le_bytes([m.board.hw.ram[0x41 * 4 + 2], m.board.hw.ram[0x41 * 4 + 3]]);
		assert_eq!((seg, off), (0xF000, 0xE401));
		let fdpt_pa = ((seg as usize) << 4) + off as usize;
		let fdpt = &m.board.hw.ram[fdpt_pa..fdpt_pa + 16];
		assert_eq!(u16::from_le_bytes([fdpt[0], fdpt[1]]) as u32, expected_geom.cylinders);
		assert_eq!(fdpt[2] as u32, expected_geom.heads);
		assert_eq!(fdpt[14] as u32, expected_geom.sectors_per_track);

		// E820 at 256 MiB omits the 0xE000_0000..0x1_0000_0000 PCI hole so NT 3.51 NTLDR
		// reports 256 MiB instead of 768 MiB.
		m.cpu.load_segment(&mut m.board.hw, ES, 0x1000);
		let dst = 0x10000usize;
		let mut cont = 0u32;
		let mut seen_hole = false;
		let mut seen_vga_reserved = false;
		for _ in 0..16 {
			m.cpu.gpr[AX] = 0xE820;
			m.cpu.gpr[BX] = cont as u64;
			m.cpu.gpr[CX] = 20;
			m.cpu.gpr[DX] = 0x534D_4150;
			m.cpu.gpr[DI] = 0;
			m.board.bios.int15(&mut m.cpu, &mut m.board.hw);
			let b = &m.board.hw.ram[dst..dst + 20];
			let base = u64::from_le_bytes(b[0..8].try_into().unwrap());
			let len = u64::from_le_bytes(b[8..16].try_into().unwrap());
			if base == crate::ram::PCI_HOLE_START {
				seen_hole = true;
			}
			if base < 0xC0000 && base + len > 0xA0000 {
				seen_vga_reserved = true;
			}
			cont = m.cpu.gpr[BX] as u32;
			if cont == 0 {
				break;
			}
		}
		assert!(!seen_hole, "256 MiB E820 map must omit the 0xE000_0000 PCI hole");
		assert!(!seen_vga_reserved, "E820 map must omit the 0xA0000..0xC0000 VGA aperture");
	}
}
