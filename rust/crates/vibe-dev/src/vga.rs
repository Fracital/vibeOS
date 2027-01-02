//! VGA controller (port of src/dos/vga.ts): CGA, EGA and VGA registers, the four 64 KiB
//! planes with their read latch and write modes 0-3, the DAC, and the RGBA renderer for
//! text modes, CGA 04h/05h/06h, planar 0Dh/0Eh/10h/12h and mode 13h (chained and mode X).
//!
//! Guest RAM is passed in as one slice indexed by physical address. Text cells live at
//! 0xB8000 (0xB0000 for mode 07h) and the BIOS data area fields (cursor at 0x450, cursor
//! shape at 0x460, character height at 0x485) are read from it, as vga.ts does.

use base64::Engine;
use serde_json::{Value, json};

use crate::snapshot::{b64, bytes, flag, num};

const BDA_VIDEO_MODE: usize = 0x0449;
const BDA_VIDEO_COLS: usize = 0x044A;
const BDA_VIDEO_PAGE_SIZE: usize = 0x044C;
const BDA_VIDEO_PAGE_OFF: usize = 0x044E;
const BDA_CURSOR_POS: usize = 0x0450;
const BDA_CURSOR_SHAPE: usize = 0x0460;
const BDA_ACTIVE_PAGE: usize = 0x0462;
const BDA_CRTC_PORT: usize = 0x0463;
const BDA_VIDEO_ROWS_MINUS1: usize = 0x0484;
const BDA_VIDEO_CHAR_HEIGHT: usize = 0x0485;

const OPAQUE_BLACK: u32 = 0xFF00_0000;
const CURSOR_BLINK_HALF_PERIOD_MS: f64 = 533.0;
/// Number of consecutive frames to hold the last valid frame during brief VGA blanking
/// (SR01 bit 5 screen-off, DAC mask == 0, or ATC PAS == 0 palette reprogramming) so
/// Windows 2000/9x palette updates and mode transitions do not flash black or garbled colors.
const MAX_BLANK_HOLD_FRAMES: u8 = 4;
const MAX_ATTR_HOLD_FRAMES: u8 = 12;
const VGA_MAX_DIRTY_ROWS: usize = 1024;
pub const VGA_DIRTY_ROW_WORDS: usize = VGA_MAX_DIRTY_ROWS / 64;
const VGA_MAX_TEXT_ROWS: usize = 64;

/// Standard 16-color EGA/VGA text palette, 8 bits per channel.
const EGA_PALETTE_16: [[u8; 3]; 16] = [
	[0x00, 0x00, 0x00],
	[0x00, 0x00, 0xAA],
	[0x00, 0xAA, 0x00],
	[0x00, 0xAA, 0xAA],
	[0xAA, 0x00, 0x00],
	[0xAA, 0x00, 0xAA],
	[0xAA, 0x55, 0x00],
	[0xAA, 0xAA, 0xAA],
	[0x55, 0x55, 0x55],
	[0x55, 0x55, 0xFF],
	[0x55, 0xFF, 0x55],
	[0x55, 0xFF, 0xFF],
	[0xFF, 0x55, 0x55],
	[0xFF, 0x55, 0xFF],
	[0xFF, 0xFF, 0x55],
	[0xFF, 0xFF, 0xFF],
];

const fn rgba(r: u8, g: u8, b: u8) -> u32 {
	OPAQUE_BLACK | ((b as u32) << 16) | ((g as u32) << 8) | r as u32
}

const fn ega_palette_u32() -> [u32; 16] {
	let mut out = [0u32; 16];
	let mut i = 0;
	while i < 16 {
		out[i] = rgba(EGA_PALETTE_16[i][0], EGA_PALETTE_16[i][1], EGA_PALETTE_16[i][2]);
		i += 1;
	}
	out
}

const EGA_PALETTE_16_U32: [u32; 16] = ega_palette_u32();

/// 1 KiB lookup table that spreads the 8 bits of one planar byte into 8 four-bit nibbles
/// (MSB pixel 0 in bits 0..3, LSB pixel 7 in bits 28..31) so four planes combine via OR.
const fn build_planar_nibble_lut() -> [u32; 256] {
	let mut lut = [0u32; 256];
	let mut byte = 0usize;
	while byte < 256 {
		let mut v = 0u32;
		let mut bit = 0usize;
		while bit < 8 {
			if (byte & (0x80 >> bit)) != 0 {
				v |= 1u32 << (bit * 4);
			}
			bit += 1;
		}
		lut[byte] = v;
		byte += 1;
	}
	lut
}

static PLANAR_NIBBLE_LUT: [u32; 256] = build_planar_nibble_lut();

// IBM VGA 8x16 BIOS font bitmaps for printable ASCII (0x20..0x7E) and common CP437 control
// symbols. build_font16 expands them into a flat 256x16 table with the CP437 shade, block and
// box-drawing glyphs (0xB0..0xDF) generated on top.
const FONT_8X16_GLYPHS: [(u8, [u8; 16]); 109] = [
	(0x01, [0x00, 0x00, 0x7E, 0x81, 0xA5, 0x81, 0x81, 0xBD, 0x99, 0x81, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x02, [0x00, 0x00, 0x7E, 0xFF, 0xDB, 0xFF, 0xFF, 0xC3, 0xE7, 0xFF, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x07, [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x3C, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x10, [0x00, 0x00, 0x40, 0x60, 0x70, 0x7C, 0x7E, 0x7C, 0x70, 0x60, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x11, [0x00, 0x00, 0x04, 0x0C, 0x1C, 0x7C, 0xFC, 0x7C, 0x1C, 0x0C, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x18, [0x00, 0x00, 0x18, 0x3C, 0x7E, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x19, [0x00, 0x00, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x7E, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x1A, [0x00, 0x00, 0x00, 0x00, 0x18, 0x0C, 0xFE, 0x0C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x1B, [0x00, 0x00, 0x00, 0x00, 0x30, 0x60, 0xFE, 0x60, 0x30, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x1E, [0x00, 0x00, 0x00, 0x00, 0x18, 0x3C, 0x3C, 0x7E, 0x7E, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x1F, [0x00, 0x00, 0x00, 0x00, 0xFF, 0x7E, 0x7E, 0x3C, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x20, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x21, [0x00, 0x00, 0x18, 0x3C, 0x3C, 0x3C, 0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00]),
	(0x22, [0x00, 0x66, 0x66, 0x66, 0x24, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x23, [0x00, 0x00, 0x00, 0x6C, 0x6C, 0xFE, 0x6C, 0x6C, 0x6C, 0xFE, 0x6C, 0x6C, 0x00, 0x00, 0x00, 0x00]),
	(0x24, [0x18, 0x18, 0x7C, 0xC6, 0xC2, 0xC0, 0x7C, 0x06, 0x06, 0x86, 0xC6, 0x7C, 0x18, 0x18, 0x00, 0x00]),
	(0x25, [0x00, 0x00, 0x00, 0x00, 0xC2, 0xC6, 0x0C, 0x18, 0x30, 0x60, 0xC6, 0x86, 0x00, 0x00, 0x00, 0x00]),
	(0x26, [0x00, 0x00, 0x38, 0x6C, 0x6C, 0x38, 0x76, 0xDC, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00]),
	(0x27, [0x00, 0x30, 0x30, 0x30, 0x60, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x28, [0x00, 0x00, 0x0C, 0x18, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x18, 0x0C, 0x00, 0x00, 0x00, 0x00]),
	(0x29, [0x00, 0x00, 0x30, 0x18, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00]),
	(0x2A, [0x00, 0x00, 0x00, 0x00, 0x00, 0x66, 0x3C, 0xFF, 0x3C, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x2B, [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x7E, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x2C, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x18, 0x30, 0x00, 0x00, 0x00]),
	(0x2D, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFE, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x2E, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00]),
	(0x2F, [0x00, 0x00, 0x00, 0x00, 0x02, 0x06, 0x0C, 0x18, 0x30, 0x60, 0xC0, 0x80, 0x00, 0x00, 0x00, 0x00]),
	(0x30, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xCE, 0xDE, 0xF6, 0xE6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x31, [0x00, 0x00, 0x18, 0x38, 0x78, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x7E, 0x00, 0x00, 0x00, 0x00]),
	(0x32, [0x00, 0x00, 0x7C, 0xC6, 0x06, 0x0C, 0x18, 0x30, 0x60, 0xC0, 0xC6, 0xFE, 0x00, 0x00, 0x00, 0x00]),
	(0x33, [0x00, 0x00, 0x7C, 0xC6, 0x06, 0x06, 0x3C, 0x06, 0x06, 0x06, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x34, [0x00, 0x00, 0x0C, 0x1C, 0x3C, 0x6C, 0xCC, 0xFE, 0x0C, 0x0C, 0x0C, 0x1E, 0x00, 0x00, 0x00, 0x00]),
	(0x35, [0x00, 0x00, 0xFE, 0xC0, 0xC0, 0xC0, 0xFC, 0x06, 0x06, 0x06, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x36, [0x00, 0x00, 0x38, 0x60, 0xC0, 0xC0, 0xFC, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x37, [0x00, 0x00, 0xFE, 0xC6, 0x06, 0x06, 0x0C, 0x18, 0x30, 0x30, 0x30, 0x30, 0x00, 0x00, 0x00, 0x00]),
	(0x38, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x39, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0x7E, 0x06, 0x06, 0x06, 0x0C, 0x78, 0x00, 0x00, 0x00, 0x00]),
	(0x3A, [0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x3B, [0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x18, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00]),
	(0x3C, [0x00, 0x00, 0x00, 0x06, 0x0C, 0x18, 0x30, 0x60, 0x30, 0x18, 0x0C, 0x06, 0x00, 0x00, 0x00, 0x00]),
	(0x3D, [0x00, 0x00, 0x00, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x3E, [0x00, 0x00, 0x00, 0x60, 0x30, 0x18, 0x0C, 0x06, 0x0C, 0x18, 0x30, 0x60, 0x00, 0x00, 0x00, 0x00]),
	(0x3F, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0x0C, 0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00]),
	(0x40, [0x00, 0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xDE, 0xDE, 0xDE, 0xDC, 0xC0, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x41, [0x00, 0x00, 0x10, 0x38, 0x6C, 0xC6, 0xC6, 0xFE, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x42, [0x00, 0x00, 0xFC, 0x66, 0x66, 0x66, 0x7C, 0x66, 0x66, 0x66, 0x66, 0xFC, 0x00, 0x00, 0x00, 0x00]),
	(0x43, [0x00, 0x00, 0x3C, 0x66, 0xC2, 0xC0, 0xC0, 0xC0, 0xC0, 0xC2, 0x66, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x44, [0x00, 0x00, 0xF8, 0x6C, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x6C, 0xF8, 0x00, 0x00, 0x00, 0x00]),
	(0x45, [0x00, 0x00, 0xFE, 0x66, 0x62, 0x68, 0x78, 0x68, 0x60, 0x62, 0x66, 0xFE, 0x00, 0x00, 0x00, 0x00]),
	(0x46, [0x00, 0x00, 0xFE, 0x66, 0x62, 0x68, 0x78, 0x68, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00]),
	(0x47, [0x00, 0x00, 0x3C, 0x66, 0xC2, 0xC0, 0xC0, 0xDE, 0xC6, 0xC6, 0x66, 0x3A, 0x00, 0x00, 0x00, 0x00]),
	(0x48, [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xFE, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x49, [0x00, 0x00, 0x3C, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x4A, [0x00, 0x00, 0x1E, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0xCC, 0xCC, 0xCC, 0x78, 0x00, 0x00, 0x00, 0x00]),
	(0x4B, [0x00, 0x00, 0xE6, 0x66, 0x66, 0x6C, 0x78, 0x78, 0x6C, 0x66, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00]),
	(0x4C, [0x00, 0x00, 0xF0, 0x60, 0x60, 0x60, 0x60, 0x60, 0x60, 0x62, 0x66, 0xFE, 0x00, 0x00, 0x00, 0x00]),
	(0x4D, [0x00, 0x00, 0xC6, 0xEE, 0xFE, 0xFE, 0xD6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x4E, [0x00, 0x00, 0xC6, 0xE6, 0xF6, 0xFE, 0xDE, 0xCE, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x4F, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x50, [0x00, 0x00, 0xFC, 0x66, 0x66, 0x66, 0x7C, 0x60, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00]),
	(0x51, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xD6, 0xDE, 0x7C, 0x0E, 0x00, 0x00, 0x00]),
	(0x52, [0x00, 0x00, 0xFC, 0x66, 0x66, 0x66, 0x7C, 0x6C, 0x66, 0x66, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00]),
	(0x53, [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0x60, 0x38, 0x0C, 0x06, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x54, [0x00, 0x00, 0x7E, 0x7E, 0x5A, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x55, [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x56, [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x6C, 0x38, 0x10, 0x00, 0x00, 0x00, 0x00]),
	(0x57, [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xD6, 0xD6, 0xD6, 0xFE, 0xEE, 0x6C, 0x00, 0x00, 0x00, 0x00]),
	(0x58, [0x00, 0x00, 0xC6, 0xC6, 0x6C, 0x7C, 0x38, 0x38, 0x7C, 0x6C, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x59, [0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x5A, [0x00, 0x00, 0xFE, 0xC6, 0x86, 0x0C, 0x18, 0x30, 0x60, 0xC2, 0xC6, 0xFE, 0x00, 0x00, 0x00, 0x00]),
	(0x5B, [0x00, 0x00, 0x3C, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x5C, [0x00, 0x00, 0x00, 0x80, 0xC0, 0xE0, 0x70, 0x38, 0x1C, 0x0E, 0x06, 0x02, 0x00, 0x00, 0x00, 0x00]),
	(0x5D, [0x00, 0x00, 0x3C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x5E, [0x10, 0x38, 0x6C, 0xC6, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x5F, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0x00, 0x00]),
	(0x60, [0x30, 0x30, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x61, [0x00, 0x00, 0x00, 0x00, 0x00, 0x78, 0x0C, 0x7C, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00]),
	(0x62, [0x00, 0x00, 0xE0, 0x60, 0x60, 0x78, 0x6C, 0x66, 0x66, 0x66, 0x66, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x63, [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0xC0, 0xC0, 0xC0, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x64, [0x00, 0x00, 0x1C, 0x0C, 0x0C, 0x3C, 0x6C, 0xCC, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00]),
	(0x65, [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0xFE, 0xC0, 0xC0, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x66, [0x00, 0x00, 0x38, 0x6C, 0x64, 0x60, 0xF0, 0x60, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00]),
	(0x67, [0x00, 0x00, 0x00, 0x00, 0x00, 0x76, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0x7C, 0x0C, 0xCC, 0x78, 0x00]),
	(0x68, [0x00, 0x00, 0xE0, 0x60, 0x60, 0x6C, 0x76, 0x66, 0x66, 0x66, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00]),
	(0x69, [0x00, 0x00, 0x18, 0x18, 0x00, 0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x6A, [0x00, 0x00, 0x06, 0x06, 0x00, 0x0E, 0x06, 0x06, 0x06, 0x06, 0x06, 0x06, 0x66, 0x66, 0x3C, 0x00]),
	(0x6B, [0x00, 0x00, 0xE0, 0x60, 0x60, 0x66, 0x6C, 0x78, 0x78, 0x6C, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00]),
	(0x6C, [0x00, 0x00, 0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00]),
	(0x6D, [0x00, 0x00, 0x00, 0x00, 0x00, 0xEC, 0xFE, 0xD6, 0xD6, 0xD6, 0xD6, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x6E, [0x00, 0x00, 0x00, 0x00, 0x00, 0xDC, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x00, 0x00, 0x00, 0x00]),
	(0x6F, [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x70, [0x00, 0x00, 0x00, 0x00, 0x00, 0xDC, 0x66, 0x66, 0x66, 0x66, 0x66, 0x7C, 0x60, 0x60, 0xF0, 0x00]),
	(0x71, [0x00, 0x00, 0x00, 0x00, 0x00, 0x76, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0x7C, 0x0C, 0x0C, 0x1E, 0x00]),
	(0x72, [0x00, 0x00, 0x00, 0x00, 0x00, 0xDC, 0x76, 0x66, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00]),
	(0x73, [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0x60, 0x38, 0x0C, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00]),
	(0x74, [0x00, 0x00, 0x10, 0x30, 0x30, 0xFC, 0x30, 0x30, 0x30, 0x30, 0x36, 0x1C, 0x00, 0x00, 0x00, 0x00]),
	(0x75, [0x00, 0x00, 0x00, 0x00, 0x00, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00]),
	(0x76, [0x00, 0x00, 0x00, 0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00]),
	(0x77, [0x00, 0x00, 0x00, 0x00, 0x00, 0xC6, 0xC6, 0xD6, 0xD6, 0xD6, 0xFE, 0x6C, 0x00, 0x00, 0x00, 0x00]),
	(0x78, [0x00, 0x00, 0x00, 0x00, 0x00, 0xC6, 0x6C, 0x38, 0x38, 0x38, 0x6C, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x79, [0x00, 0x00, 0x00, 0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7E, 0x06, 0x0C, 0xF8, 0x00]),
	(0x7A, [0x00, 0x00, 0x00, 0x00, 0x00, 0xFE, 0xCC, 0x18, 0x30, 0x60, 0xC6, 0xFE, 0x00, 0x00, 0x00, 0x00]),
	(0x7B, [0x00, 0x00, 0x0E, 0x18, 0x18, 0x18, 0x70, 0x18, 0x18, 0x18, 0x18, 0x0E, 0x00, 0x00, 0x00, 0x00]),
	(0x7C, [0x00, 0x00, 0x18, 0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00]),
	(0x7D, [0x00, 0x00, 0x70, 0x18, 0x18, 0x18, 0x0E, 0x18, 0x18, 0x18, 0x18, 0x70, 0x00, 0x00, 0x00, 0x00]),
	(0x7E, [0x00, 0x00, 0x76, 0xDC, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0xF9, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0xFA, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0xFE, [0x00, 0x00, 0x00, 0x00, 0x00, 0x7E, 0x7E, 0x7E, 0x7E, 0x7E, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00]),
];
const FONT_8X8_GLYPHS: [(u8, [u8; 8]); 101] = [
	(0x20, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x21, [0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x18, 0x00]),
	(0x22, [0x66, 0x66, 0x24, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x23, [0x6C, 0x6C, 0xFE, 0x6C, 0xFE, 0x6C, 0x6C, 0x00]),
	(0x24, [0x18, 0x3E, 0x60, 0x3C, 0x06, 0x7C, 0x18, 0x00]),
	(0x25, [0x00, 0xC6, 0xCC, 0x18, 0x30, 0x66, 0xC6, 0x00]),
	(0x26, [0x38, 0x6C, 0x38, 0x76, 0xDC, 0xCC, 0x76, 0x00]),
	(0x27, [0x18, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x28, [0x0C, 0x18, 0x30, 0x30, 0x30, 0x18, 0x0C, 0x00]),
	(0x29, [0x30, 0x18, 0x0C, 0x0C, 0x0C, 0x18, 0x30, 0x00]),
	(0x2A, [0x00, 0x66, 0x3C, 0xFF, 0x3C, 0x66, 0x00, 0x00]),
	(0x2B, [0x00, 0x18, 0x18, 0x7E, 0x18, 0x18, 0x00, 0x00]),
	(0x2C, [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x30]),
	(0x2D, [0x00, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x00, 0x00]),
	(0x2E, [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00]),
	(0x2F, [0x06, 0x0C, 0x18, 0x30, 0x60, 0xC0, 0x80, 0x00]),
	(0x30, [0x3C, 0x66, 0x6E, 0x76, 0x66, 0x66, 0x3C, 0x00]),
	(0x31, [0x18, 0x38, 0x18, 0x18, 0x18, 0x18, 0x7E, 0x00]),
	(0x32, [0x3C, 0x66, 0x06, 0x1C, 0x30, 0x60, 0x7E, 0x00]),
	(0x33, [0x3C, 0x66, 0x06, 0x1C, 0x06, 0x66, 0x3C, 0x00]),
	(0x34, [0x1C, 0x3C, 0x6C, 0xCC, 0xFE, 0x0C, 0x0C, 0x00]),
	(0x35, [0x7E, 0x60, 0x7C, 0x06, 0x06, 0x66, 0x3C, 0x00]),
	(0x36, [0x3C, 0x60, 0x7C, 0x66, 0x66, 0x66, 0x3C, 0x00]),
	(0x37, [0x7E, 0x06, 0x0C, 0x18, 0x30, 0x30, 0x30, 0x00]),
	(0x38, [0x3C, 0x66, 0x66, 0x3C, 0x66, 0x66, 0x3C, 0x00]),
	(0x39, [0x3C, 0x66, 0x66, 0x3E, 0x06, 0x0C, 0x38, 0x00]),
	(0x3A, [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00]),
	(0x3B, [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x30, 0x00]),
	(0x3C, [0x0C, 0x18, 0x30, 0x60, 0x30, 0x18, 0x0C, 0x00]),
	(0x3D, [0x00, 0x00, 0x7E, 0x00, 0x7E, 0x00, 0x00, 0x00]),
	(0x3E, [0x30, 0x18, 0x0C, 0x06, 0x0C, 0x18, 0x30, 0x00]),
	(0x3F, [0x3C, 0x66, 0x06, 0x1C, 0x18, 0x00, 0x18, 0x00]),
	(0x40, [0x3C, 0x66, 0x6E, 0x6A, 0x6E, 0x60, 0x3C, 0x00]),
	(0x41, [0x18, 0x3C, 0x66, 0x66, 0x7E, 0x66, 0x66, 0x00]),
	(0x42, [0x7C, 0x66, 0x66, 0x7C, 0x66, 0x66, 0x7C, 0x00]),
	(0x43, [0x3C, 0x66, 0x60, 0x60, 0x60, 0x66, 0x3C, 0x00]),
	(0x44, [0x78, 0x6C, 0x66, 0x66, 0x66, 0x6C, 0x78, 0x00]),
	(0x45, [0x7E, 0x60, 0x60, 0x7C, 0x60, 0x60, 0x7E, 0x00]),
	(0x46, [0x7E, 0x60, 0x60, 0x7C, 0x60, 0x60, 0x60, 0x00]),
	(0x47, [0x3C, 0x66, 0x60, 0x6E, 0x66, 0x66, 0x3E, 0x00]),
	(0x48, [0x66, 0x66, 0x66, 0x7E, 0x66, 0x66, 0x66, 0x00]),
	(0x49, [0x3C, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00]),
	(0x4A, [0x1E, 0x0C, 0x0C, 0x0C, 0x6C, 0x6C, 0x38, 0x00]),
	(0x4B, [0x66, 0x6C, 0x78, 0x70, 0x78, 0x6C, 0x66, 0x00]),
	(0x4C, [0x60, 0x60, 0x60, 0x60, 0x60, 0x60, 0x7E, 0x00]),
	(0x4D, [0xC6, 0xEE, 0xFE, 0xD6, 0xC6, 0xC6, 0xC6, 0x00]),
	(0x4E, [0x66, 0x76, 0x7E, 0x7E, 0x6E, 0x66, 0x66, 0x00]),
	(0x4F, [0x3C, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x00]),
	(0x50, [0x7C, 0x66, 0x66, 0x7C, 0x60, 0x60, 0x60, 0x00]),
	(0x51, [0x3C, 0x66, 0x66, 0x66, 0x6A, 0x6C, 0x36, 0x00]),
	(0x52, [0x7C, 0x66, 0x66, 0x7C, 0x6C, 0x66, 0x66, 0x00]),
	(0x53, [0x3C, 0x66, 0x60, 0x3C, 0x06, 0x66, 0x3C, 0x00]),
	(0x54, [0x7E, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00]),
	(0x55, [0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x00]),
	(0x56, [0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x00]),
	(0x57, [0xC6, 0xC6, 0xC6, 0xD6, 0xFE, 0xEE, 0xC6, 0x00]),
	(0x58, [0x66, 0x66, 0x3C, 0x18, 0x3C, 0x66, 0x66, 0x00]),
	(0x59, [0x66, 0x66, 0x66, 0x3C, 0x18, 0x18, 0x18, 0x00]),
	(0x5A, [0x7E, 0x06, 0x0C, 0x18, 0x30, 0x60, 0x7E, 0x00]),
	(0x5B, [0x3C, 0x30, 0x30, 0x30, 0x30, 0x30, 0x3C, 0x00]),
	(0x5C, [0xC0, 0x60, 0x30, 0x18, 0x0C, 0x06, 0x02, 0x00]),
	(0x5D, [0x3C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x3C, 0x00]),
	(0x5E, [0x10, 0x38, 0x6C, 0xC6, 0x00, 0x00, 0x00, 0x00]),
	(0x5F, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF]),
	(0x60, [0x30, 0x18, 0x0C, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0x61, [0x00, 0x00, 0x3C, 0x06, 0x3E, 0x66, 0x3E, 0x00]),
	(0x62, [0x60, 0x60, 0x7C, 0x66, 0x66, 0x66, 0x7C, 0x00]),
	(0x63, [0x00, 0x00, 0x3C, 0x60, 0x60, 0x60, 0x3C, 0x00]),
	(0x64, [0x06, 0x06, 0x3E, 0x66, 0x66, 0x66, 0x3E, 0x00]),
	(0x65, [0x00, 0x00, 0x3C, 0x66, 0x7E, 0x60, 0x3C, 0x00]),
	(0x66, [0x1C, 0x30, 0x7C, 0x30, 0x30, 0x30, 0x30, 0x00]),
	(0x67, [0x00, 0x00, 0x3E, 0x66, 0x66, 0x3E, 0x06, 0x3C]),
	(0x68, [0x60, 0x60, 0x7C, 0x66, 0x66, 0x66, 0x66, 0x00]),
	(0x69, [0x18, 0x00, 0x38, 0x18, 0x18, 0x18, 0x3C, 0x00]),
	(0x6A, [0x0C, 0x00, 0x1C, 0x0C, 0x0C, 0x0C, 0x6C, 0x38]),
	(0x6B, [0x60, 0x60, 0x66, 0x6C, 0x78, 0x6C, 0x66, 0x00]),
	(0x6C, [0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00]),
	(0x6D, [0x00, 0x00, 0xCC, 0xFE, 0xD6, 0xC6, 0xC6, 0x00]),
	(0x6E, [0x00, 0x00, 0x7C, 0x66, 0x66, 0x66, 0x66, 0x00]),
	(0x6F, [0x00, 0x00, 0x3C, 0x66, 0x66, 0x66, 0x3C, 0x00]),
	(0x70, [0x00, 0x00, 0x7C, 0x66, 0x66, 0x7C, 0x60, 0x60]),
	(0x71, [0x00, 0x00, 0x3E, 0x66, 0x66, 0x3E, 0x06, 0x06]),
	(0x72, [0x00, 0x00, 0x7C, 0x66, 0x60, 0x60, 0x60, 0x00]),
	(0x73, [0x00, 0x00, 0x3E, 0x60, 0x3C, 0x06, 0x7C, 0x00]),
	(0x74, [0x30, 0x30, 0x7C, 0x30, 0x30, 0x30, 0x1C, 0x00]),
	(0x75, [0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3E, 0x00]),
	(0x76, [0x00, 0x00, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x00]),
	(0x77, [0x00, 0x00, 0xC6, 0xD6, 0xFE, 0xEE, 0xC6, 0x00]),
	(0x78, [0x00, 0x00, 0x66, 0x3C, 0x18, 0x3C, 0x66, 0x00]),
	(0x79, [0x00, 0x00, 0x66, 0x66, 0x66, 0x3E, 0x06, 0x3C]),
	(0x7A, [0x00, 0x00, 0x7E, 0x0C, 0x18, 0x30, 0x7E, 0x00]),
	(0x7B, [0x0E, 0x18, 0x18, 0x70, 0x18, 0x18, 0x0E, 0x00]),
	(0x7C, [0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00]),
	(0x7D, [0x70, 0x18, 0x18, 0x0E, 0x18, 0x18, 0x70, 0x00]),
	(0x7E, [0x76, 0xDC, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
	(0xB0, [0x55, 0x00, 0xAA, 0x00, 0x55, 0x00, 0xAA, 0x00]),
	(0xB1, [0x55, 0xAA, 0x55, 0xAA, 0x55, 0xAA, 0x55, 0xAA]),
	(0xB2, [0xFF, 0xAA, 0xFF, 0x55, 0xFF, 0xAA, 0xFF, 0x55]),
	(0xB3, [0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18]),
	(0xC4, [0x00, 0x00, 0x00, 0xFF, 0x00, 0x00, 0x00, 0x00]),
	(0xDB, [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]),
];

// CP437 box-drawing descriptors for 0xB3..0xDA: [up, right, down, left], 0 none, 1 single, 2 double.
const CP437_BOX_DEFS: [[u8; 4]; 40] = [
	[1, 0, 1, 0], // 0xB3
	[1, 0, 1, 1], // 0xB4
	[1, 0, 1, 2], // 0xB5
	[2, 0, 2, 1], // 0xB6
	[0, 0, 2, 1], // 0xB7
	[0, 0, 1, 2], // 0xB8
	[2, 0, 2, 2], // 0xB9
	[2, 0, 2, 0], // 0xBA
	[0, 0, 2, 2], // 0xBB
	[2, 0, 0, 2], // 0xBC
	[2, 0, 0, 1], // 0xBD
	[1, 0, 0, 2], // 0xBE
	[0, 0, 1, 1], // 0xBF
	[1, 1, 0, 0], // 0xC0
	[1, 1, 0, 1], // 0xC1
	[0, 1, 1, 1], // 0xC2
	[1, 1, 1, 0], // 0xC3
	[0, 1, 0, 1], // 0xC4
	[1, 1, 1, 1], // 0xC5
	[1, 2, 1, 0], // 0xC6
	[2, 1, 2, 0], // 0xC7
	[2, 2, 0, 0], // 0xC8
	[0, 2, 2, 0], // 0xC9
	[2, 2, 0, 2], // 0xCA
	[0, 2, 2, 2], // 0xCB
	[2, 2, 2, 0], // 0xCC
	[0, 2, 0, 2], // 0xCD
	[2, 2, 2, 2], // 0xCE
	[1, 2, 0, 2], // 0xCF
	[2, 1, 0, 1], // 0xD0
	[0, 2, 1, 2], // 0xD1
	[0, 1, 2, 1], // 0xD2
	[2, 1, 0, 0], // 0xD3
	[1, 2, 0, 0], // 0xD4
	[0, 2, 1, 0], // 0xD5
	[0, 1, 2, 0], // 0xD6
	[2, 1, 2, 1], // 0xD7
	[1, 2, 1, 2], // 0xD8
	[1, 0, 0, 1], // 0xD9
	[0, 1, 1, 0], // 0xDA
];

const fn fill_box_glyph<const N: usize>(dst: &mut [u8; N], off: usize, height: usize, def: [u8; 4]) {
	let (up, right, down, left) = (def[0], def[1], def[2], def[3]);
	let h16 = height == 16;
	let mid_top = if h16 { 7 } else { 3 };
	let mid_bot = if h16 { 8 } else { 4 };
	let dbl_top0 = if h16 { 5 } else { 2 };
	let dbl_top1 = if h16 { 6 } else { 2 };
	let dbl_bot0 = if h16 { 9 } else { 5 };
	let dbl_bot1 = if h16 { 10 } else { 5 };
	let horiz_top = if left == 2 || right == 2 { dbl_top0 } else { mid_top };
	let horiz_bot = if left == 2 || right == 2 { dbl_bot1 } else { mid_bot };
	let vdouble = up == 2 || down == 2;
	let left_mask: u8 = if vdouble { 0xE0 } else { 0xF8 };
	let right_mask: u8 = if vdouble { 0x07 } else { 0x1F };

	let mut y = 0;
	while y < height {
		let mut row: u8 = 0;
		let in_dbl = (y >= dbl_top0 && y <= dbl_top1) || (y >= dbl_bot0 && y <= dbl_bot1);
		let in_mid = y >= mid_top && y <= mid_bot;
		if up == 1 && y <= horiz_bot {
			row |= 0x18;
		}
		if up == 2 {
			if y <= horiz_top {
				row |= 0x66;
			} else if y <= horiz_bot {
				if left != 2 {
					row |= 0x60;
				}
				if right != 2 {
					row |= 0x06;
				}
			}
		}
		if down == 1 && y >= horiz_top {
			row |= 0x18;
		}
		if down == 2 {
			if y >= horiz_bot {
				row |= 0x66;
			} else if y >= horiz_top {
				if left != 2 {
					row |= 0x60;
				}
				if right != 2 {
					row |= 0x06;
				}
			}
		}
		if left == 1 && in_mid {
			row |= left_mask;
		}
		if left == 2 && in_dbl {
			row |= if vdouble { 0xFC } else { 0xF8 };
			if up == 0 && down == 0 {
				row |= 0xFF;
			}
		}
		if right == 1 && in_mid {
			row |= right_mask;
		}
		if right == 2 && in_dbl {
			row |= if vdouble { 0x3F } else { 0x1F };
			if up == 0 && down == 0 {
				row |= 0xFF;
			}
		}
		if left == 1 && right == 1 && in_mid {
			row = 0xFF;
		}
		if left == 2 && right == 2 && in_dbl {
			row = 0xFF;
		}
		dst[off + y] = row;
		y += 1;
	}
}

const fn build_font16() -> [u8; 4096] {
	let mut t = [0u8; 4096];
	let mut i = 0;
	while i < FONT_8X16_GLYPHS.len() {
		let (code, rows) = FONT_8X16_GLYPHS[i];
		let mut y = 0;
		while y < 16 {
			t[((code as usize) << 4) + y] = rows[y];
			y += 1;
		}
		i += 1;
	}
	let mut y = 0;
	while y < 16 {
		t[(0xB0 << 4) + y] = if y & 3 == 0 { 0x22 } else if y & 3 == 2 { 0x88 } else { 0x00 };
		t[(0xB1 << 4) + y] = if y & 1 == 0 { 0x55 } else { 0xAA };
		t[(0xB2 << 4) + y] = if y & 3 == 0 { 0xDD } else if y & 3 == 2 { 0x77 } else { 0xFF };
		t[(0xDB << 4) + y] = 0xFF;
		t[(0xDC << 4) + y] = if y >= 8 { 0xFF } else { 0x00 };
		t[(0xDD << 4) + y] = 0xF0;
		t[(0xDE << 4) + y] = 0x0F;
		t[(0xDF << 4) + y] = if y < 8 { 0xFF } else { 0x00 };
		y += 1;
	}
	let mut b = 0;
	while b < CP437_BOX_DEFS.len() {
		fill_box_glyph(&mut t, (0xB3 + b) * 16, 16, CP437_BOX_DEFS[b]);
		b += 1;
	}
	t
}

const fn build_font8() -> [u8; 2048] {
	let mut t = [0u8; 2048];
	let mut i = 0;
	while i < FONT_8X8_GLYPHS.len() {
		let (code, rows) = FONT_8X8_GLYPHS[i];
		let mut y = 0;
		while y < 8 {
			t[((code as usize) << 3) + y] = rows[y];
			y += 1;
		}
		i += 1;
	}
	let mut y = 0;
	while y < 8 {
		t[(0xDB << 3) + y] = 0xFF;
		t[(0xDC << 3) + y] = if y >= 4 { 0xFF } else { 0x00 };
		t[(0xDD << 3) + y] = 0xF0;
		t[(0xDE << 3) + y] = 0x0F;
		t[(0xDF << 3) + y] = if y < 4 { 0xFF } else { 0x00 };
		y += 1;
	}
	let mut b = 0;
	while b < CP437_BOX_DEFS.len() {
		fill_box_glyph(&mut t, (0xB3 + b) * 8, 8, CP437_BOX_DEFS[b]);
		b += 1;
	}
	t
}

/// Flat 256 x 16 built-in font (the one loaded into plane 2 on a text mode set).
pub static FONT_8X16: [u8; 4096] = build_font16();
/// Flat 256 x 8 built-in font for 80x50 text.
pub static FONT_8X8: [u8; 2048] = build_font8();

// Attribute Controller palette at reset: 4-bit color to 6-bit EGA RGBRGB DAC index. Index 6
// maps to 0x14 (brown #AA5500) and 8..15 to 0x38..0x3F (dark gray to white).
const DEFAULT_EGA_ATTR_PALETTE: [u8; 16] = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x14, 0x07, 0x38, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0x3E, 0x3F];

fn dac6_to_8(v: u8) -> u8 {
	let c = v & 0x3F;
	(c << 2) | (c >> 4)
}

/// JS Math.round for the non-negative values the DAC builders use.
fn js_round(x: f64) -> u8 {
	(x + 0.5).floor() as u8
}

fn load_vga256_dac(dac: &mut [u8]) {
	for i in 0..16 {
		dac[i * 3] = EGA_PALETTE_16[i][0] >> 2;
		dac[i * 3 + 1] = EGA_PALETTE_16[i][1] >> 2;
		dac[i * 3 + 2] = EGA_PALETTE_16[i][2] >> 2;
	}
	for i in 0..16 {
		let g = js_round((i * 63) as f64 / 15.0);
		dac[(16 + i) * 3] = g;
		dac[(16 + i) * 3 + 1] = g;
		dac[(16 + i) * 3 + 2] = g;
	}
	let mut idx = 32;
	for r in 0..6 {
		for g in 0..6 {
			for b in 0..6 {
				dac[idx * 3] = js_round((r * 63) as f64 / 5.0);
				dac[idx * 3 + 1] = js_round((g * 63) as f64 / 5.0);
				dac[idx * 3 + 2] = js_round((b * 63) as f64 / 5.0);
				idx += 1;
			}
		}
	}
}

fn load_ega_dac(dac: &mut [u8]) {
	load_vga256_dac(dac);
	// 0..63 hold the 64-color EGA RGBRGB palette so Attribute Controller values such as 0x14
	// (brown) and 0x38..0x3F (bright colors) resolve to the EGA colors.
	for i in 0..64 {
		dac[i * 3] = (if i & 0x04 != 0 { 42 } else { 0 }) + (if i & 0x20 != 0 { 21 } else { 0 });
		dac[i * 3 + 1] = (if i & 0x02 != 0 { 42 } else { 0 }) + (if i & 0x10 != 0 { 21 } else { 0 });
		dac[i * 3 + 2] = (if i & 0x01 != 0 { 42 } else { 0 }) + (if i & 0x08 != 0 { 21 } else { 0 });
	}
}

// IBM VGA BIOS register tables. Guest video drivers (Windows 9x VDD.VXD among them) read the
// sequencer, graphics, CRTC and attribute registers back after a mode set and need real values.
struct ModePreset {
	misc: u8,
	seq: [u8; 5],
	gc: [u8; 9],
	crtc: [u8; 25],
	attr10to14: [u8; 5],
}

const PRESET_TEXT_80X25: ModePreset = ModePreset {
	misc: 0x67,
	seq: [0x03, 0x00, 0x03, 0x00, 0x02],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x0E, 0x00, 0xFF],
	crtc: [0x5F, 0x4F, 0x50, 0x82, 0x55, 0x81, 0xBF, 0x1F, 0x00, 0x4F, 0x0D, 0x0E, 0x00, 0x00, 0x00, 0x00, 0x9C, 0x8E, 0x8F, 0x28, 0x1F, 0x96, 0xB9, 0xA3, 0xFF],
	attr10to14: [0x0C, 0x00, 0x0F, 0x08, 0x00],
};

const PRESET_PLANAR_640X480: ModePreset = ModePreset {
	misc: 0xE3,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0x0B, 0x3E, 0x00, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xEA, 0x8C, 0xDF, 0x28, 0x00, 0xE7, 0x04, 0xE3, 0xFF],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const PRESET_PLANAR_640X350: ModePreset = ModePreset {
	misc: 0xA3,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0xBF, 0x1F, 0x00, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x83, 0x85, 0x5D, 0x28, 0x0F, 0x63, 0xBA, 0xE3, 0xFF],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const PRESET_PLANAR_320X200: ModePreset = ModePreset {
	misc: 0x63,
	seq: [0x03, 0x09, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [0x2D, 0x27, 0x28, 0x90, 0x2B, 0x80, 0xBF, 0x1F, 0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x9C, 0x8E, 0x8F, 0x14, 0x00, 0x96, 0xB9, 0xE3, 0xFF],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const PRESET_PLANAR_640X200: ModePreset = ModePreset {
	misc: 0x63,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0xBF, 0x1F, 0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x9C, 0x8E, 0x8F, 0x28, 0x00, 0x96, 0xB9, 0xE3, 0xFF],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const PRESET_MODE13: ModePreset = ModePreset {
	misc: 0x63,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x0E],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x05, 0x0F, 0xFF],
	crtc: [0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0xBF, 0x1F, 0x00, 0x41, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x9C, 0x8E, 0x8F, 0x28, 0x40, 0x96, 0xB9, 0xA3, 0xFF],
	attr10to14: [0x41, 0x00, 0x0F, 0x00, 0x00],
};

/// Resizes `out` to `n` pixels without touching the pixels a full redraw overwrites anyway.
fn size_frame(out: &mut Vec<u32>, n: usize) {
	if out.len() != n {
		out.clear();
		out.resize(n, OPAQUE_BLACK);
	}
}

/// Mode 13h parameters latched by Vga::prepare.
#[derive(Clone)]
pub struct Mode13 {
	mask: u8,
	start: usize,
	split_row: usize,
	pel_pan: usize,
	ppm: bool,
	row_stride: usize,
}

/// Text mode parameters latched by Vga::prepare.
#[derive(Clone)]
pub struct TextFrame {
	cols: usize,
	rows: usize,
	cw: usize,
	chh: usize,
	pal16: [u32; 16],
	start: usize,
	cur_cell: usize,
	cur_start: usize,
	cur_end: usize,
	lge: bool,
	blink_enabled: bool,
	blink_on: bool,
	vram_base: usize,
	use_plane2: bool,
	map_base_a: usize,
	map_base_b: usize,
}

/// What the current frame draws, fixed by Vga::prepare so any row span (a whole frame in
/// bands, or one dirty tile) converts from read-only state.
#[derive(Clone)]
pub enum FrameKind {
	Black,
	Chain4(Mode13),
	ModeX(Mode13),
	Text(TextFrame),
	Cga2 { fg: u32, bg: u32 },
	Cga4 { colors: [u32; 4] },
	Planar { pal16: [u32; 16], stride: usize, row_stride: usize, start: usize, split_row: usize, pel_pan: u32, ppm: bool },
}

pub struct Vga {
	pub mode: u8,
	pub width: u32,
	pub height: u32,
	pub text_cols: u32,
	pub text_rows: u32,
	pub planes: [Vec<u8>; 4],
	/// 256 x (R, G, B), 6 bits each.
	pub dac: Vec<u8>,
	/// Set on every DAC change. The machine copies the DAC into the SVGA palette while an
	/// 8 bpp DISPI mode is up and clears this flag (vibeDos.ts renderFrame does the same).
	pub dac_dirty: bool,
	pub dirty: bool,
	/// Set when a register, scroll, pan, palette or mode change invalidates the whole frame
	/// without writing to VRAM; consumed by Display::present() to force full dirty-tile repaint.
	pub full_dirty: bool,
	pub seq_regs: [u8; 8],
	pub gc_regs: [u8; 16],
	pub crtc_regs: [u8; 32],
	pub attr_regs: [u8; 32],
	pub attr_palette: [u8; 16],
	/// Extended S3 Trio64 CRTC registers (0x30..=0x6C) and SEQ registers (0x08, 0x10..=0x15).
	pub s3_crtc: [u8; 128],
	pub s3_seq: [u8; 32],
	/// Bumped by every render, saved in the snapshot as `blinkTick`.
	pub blink_tick: u64,

	latch: [u8; 4],
	dac_write_index: u8,
	dac_write_comp: u8,
	/// Staged (R, G) bytes for the in-progress 0x3C9 triplet; committed atomically to `dac`
	/// only when the 3rd byte (B) is written so mid-triplet renders never tear colors.
	dac_pending: [u8; 2],
	dac_read_index: u8,
	dac_read_comp: u8,
	dac_state: u8,
	dac_mask: u8,
	misc_output: u8,
	seq_index: u8,
	gc_index: u8,
	crtc_index: u8,
	attr_index: u8,
	attr_flip_flop: bool,
	/// Last atomically committed 16-entry Attribute Controller palette (committed when PAS bit 5
	/// returns to 1 on port 0x3C0, or after MAX_BLANK_HOLD_FRAMES if a guest leaves PAS == 0).
	committed_attr_palette: [u8; 16],
	attr_palette_updating: bool,
	attr_hold_frames: u8,
	blank_hold_frames: u8,
	cga_palette: u8,
	cga_intensity: u8,
	cga_background: u8,
	status_toggle: u8,
	custom_font_loaded: bool,
	/// Cached 256-entry RGBA palette for Mode 13h; refreshed only when `dac32_dirty` is set.
	cached_dac32: [u32; 256],
	dac32_dirty: bool,
	/// The frame the last prepare() latched.
	pub frame: FrameKind,

	// BDA cursor values seen at the last CRTC cursor write. render() copies the BDA cursor into
	// the CRTC only when the BDA moved since then, so a program that drives the CRTC cursor
	// directly keeps its position.
	last_bda_cursor_col: u8,
	last_bda_cursor_row: u8,
	last_bda_cursor_start: u8,
	last_bda_cursor_end: u8,
	// out8 has no RAM. A CRTC cursor write through it (or a snapshot import) records the BDA
	// baseline at the next call that has RAM, before render compares against it.
	bda_pos_pending: bool,
	bda_shape_pending: bool,
	// BDA character height (0x485) seen at the last call with RAM, for text resizing in out8.
	bda_char_height: u8,
	/// Optional host-requested dynamic text row count (set by resize_text_mode, cleared by set_mode_regs).
	dynamic_text_rows: Option<u32>,
	/// Cached hash of visible text VRAM so idle checks catch direct BIOS 0xB8000 writes.
	last_text_vram_hash: u64,
	last_text_vram_hash_valid: bool,
	/// 2-slot render cache keyed by `(ptr, cap, w, h)` + 3 sentinel pixels so unchanged VGA frames return in O(1).
	render_cache: [VgaRenderCacheSlot; 2],
	/// Decoupled per-row dirty bitset for Display::present() (1 bit per scanline).
	display_dirty_rows: [u64; VGA_DIRTY_ROW_WORDS],
	/// Set when a register, mode, palette, or non-row-tracked change invalidates all display tiles.
	display_dirty_all: bool,
	/// Cached `[lo, hi)` relative planar byte range for the last marked scanline, avoiding
	/// division on sequential writes within the same row (`hi == 0` when invalid).
	planar_cache_start: usize,
	planar_cache_stride: usize,
	planar_cache_lo: usize,
	planar_cache_hi: usize,
}

#[derive(Clone, Copy, Debug)]
struct VgaRenderCacheSlot {
	valid: bool,
	ptr: usize,
	cap: usize,
	w: u32,
	h: u32,
	mode: u8,
	s0: u32,
	s_mid: u32,
	s_last: u32,
	dirty_all: bool,
	planar_dirty_rows: [u64; VGA_DIRTY_ROW_WORDS],
	prev_cur_cell: usize,
	prev_blink_on: bool,
	text_row_hashes: [u64; VGA_MAX_TEXT_ROWS],
	text_hashes_valid: bool,
}

impl Default for VgaRenderCacheSlot {
	fn default() -> Self {
		Self {
			valid: false,
			ptr: 0,
			cap: 0,
			w: 0,
			h: 0,
			mode: 0,
			s0: 0,
			s_mid: 0,
			s_last: 0,
			dirty_all: true,
			planar_dirty_rows: [0u64; VGA_DIRTY_ROW_WORDS],
			prev_cur_cell: usize::MAX,
			prev_blink_on: false,
			text_row_hashes: [0u64; VGA_MAX_TEXT_ROWS],
			text_hashes_valid: false,
		}
	}
}

impl Default for Vga {
	fn default() -> Self {
		Self::new()
	}
}

impl Vga {
	/// A controller in mode 03h with the default font in plane 2. vga.ts also clears text
	/// VRAM and the BDA video fields here; call set_mode(ram, 3) for that on a cold start.
	pub fn new() -> Vga {
		let mut v = Vga {
			mode: 3,
			width: 720,
			height: 400,
			text_cols: 80,
			text_rows: 25,
			planes: [vec![0; 65536], vec![0; 65536], vec![0; 65536], vec![0; 65536]],
			dac: vec![0; 768],
			dac_dirty: true,
			dirty: true,
			full_dirty: true,
			seq_regs: [0; 8],
			gc_regs: [0; 16],
			crtc_regs: [0; 32],
			attr_regs: [0; 32],
			attr_palette: DEFAULT_EGA_ATTR_PALETTE,
			s3_crtc: {
				let mut regs = [0u8; 128];
				regs[0x30] = 0xE1;
				regs[0x59] = (crate::svga::LFB_BASE_DEFAULT >> 24) as u8;
				regs[0x5A] = ((crate::svga::LFB_BASE_DEFAULT >> 16) & 0xFF) as u8;
				regs
			},
			s3_seq: [0; 32],
			blink_tick: 0,
			latch: [0; 4],
			dac_write_index: 0,
			dac_write_comp: 0,
			dac_pending: [0; 2],
			dac_read_index: 0,
			dac_read_comp: 0,
			dac_state: 0,
			dac_mask: 0xFF,
			misc_output: 0x67,
			seq_index: 0,
			gc_index: 0,
			crtc_index: 0,
			attr_index: 0,
			attr_flip_flop: false,
			committed_attr_palette: DEFAULT_EGA_ATTR_PALETTE,
			attr_palette_updating: false,
			attr_hold_frames: 0,
			blank_hold_frames: 0,
			cga_palette: 1,
			cga_intensity: 1,
			cga_background: 0,
			status_toggle: 0,
			custom_font_loaded: false,
			cached_dac32: [0; 256],
			dac32_dirty: true,
			frame: FrameKind::Black,
			last_bda_cursor_col: 0,
			last_bda_cursor_row: 0,
			last_bda_cursor_start: 0x0D,
			last_bda_cursor_end: 0x0E,
			bda_pos_pending: false,
			bda_shape_pending: false,
			bda_char_height: 16,
			dynamic_text_rows: None,
			last_text_vram_hash: 0,
			last_text_vram_hash_valid: false,
			render_cache: [VgaRenderCacheSlot::default(); 2],
			display_dirty_rows: [0u64; VGA_DIRTY_ROW_WORDS],
			display_dirty_all: true,
			planar_cache_start: 0,
			planar_cache_stride: 0,
			planar_cache_lo: 0,
			planar_cache_hi: 0,
		};
		v.set_mode_regs(0x03);
		v
	}

	fn reset_registers(&mut self) {
		self.latch = [0; 4];
		self.dac_write_index = 0;
		self.dac_write_comp = 0;
		self.dac_read_index = 0;
		self.dac_read_comp = 0;
		self.dac_state = 0;
		self.dac_mask = 0xFF;
		self.misc_output = 0x67;
		self.seq_regs = [0; 8];
		self.seq_regs[2] = 0x0F;
		self.gc_regs = [0; 16];
		self.gc_regs[8] = 0xFF;
		self.crtc_regs = [0; 32];
		self.attr_regs = [0; 32];
		self.attr_regs[0x12] = 0x0F;
		self.attr_flip_flop = false;
		self.attr_palette = DEFAULT_EGA_ATTR_PALETTE;
		self.committed_attr_palette = DEFAULT_EGA_ATTR_PALETTE;
		self.attr_palette_updating = false;
		self.attr_hold_frames = 0;
		self.blank_hold_frames = 0;
		self.dac_pending = [0; 2];
	}

	fn apply_preset(&mut self, p: &ModePreset) {
		self.misc_output = p.misc;
		self.seq_regs[..5].copy_from_slice(&p.seq);
		self.gc_regs[..9].copy_from_slice(&p.gc);
		self.crtc_regs[..25].copy_from_slice(&p.crtc);
		self.attr_regs[0x10..0x15].copy_from_slice(&p.attr10to14);
	}

	fn is_register_planar_graphics(&self) -> bool {
		// Detects direct VGA register switches into planar graphics (e.g. Vista vga.sys)
		// when INT 10h AH=00h was skipped so self.mode remained 0..3.
		self.mode <= 3 && (self.gc_regs[6] & 0x01 != 0) && (self.seq_regs[4] & 0x08 == 0)
	}

	pub fn is_planar_mode(&self) -> bool {
		matches!(self.mode, 0x0D | 0x0E | 0x10 | 0x12) || self.is_register_planar_graphics()
	}

	pub fn is_text_mode(&self) -> bool {
		(self.mode <= 3 || self.mode == 7) && !self.is_register_planar_graphics()
	}

	fn is_unchained256(&self) -> bool {
		self.mode == 0x13 && self.seq_regs[4] & 0x08 == 0
	}

	pub(crate) fn invalidate_render_cache(&mut self) {
		self.planar_cache_hi = 0;
		self.display_dirty_all = true;
		for s in &mut self.render_cache {
			s.valid = false;
			s.dirty_all = true;
			s.planar_dirty_rows.fill(0);
			s.text_hashes_valid = false;
		}
	}

	#[inline]
	fn mark_render_dirty_all(&mut self) {
		self.planar_cache_hi = 0;
		self.display_dirty_all = true;
		for s in &mut self.render_cache {
			if s.valid {
				s.dirty_all = true;
			}
		}
	}

	#[inline]
	fn mark_full_dirty(&mut self) {
		self.full_dirty = true;
		self.last_text_vram_hash_valid = false;
		self.display_dirty_all = true;
		self.mark_render_dirty_all();
	}

	#[inline]
	fn mark_planar_row_dirty(&mut self, y: usize) {
		if y >= VGA_MAX_DIRTY_ROWS {
			self.mark_render_dirty_all();
			return;
		}
		let word = y >> 6;
		let bit = 1u64 << (y & 63);
		if !self.display_dirty_all {
			self.display_dirty_rows[word] |= bit;
		}
		for s in &mut self.render_cache {
			if s.valid && !s.dirty_all {
				s.planar_dirty_rows[word] |= bit;
			}
		}
	}

	#[inline]
	fn mark_planar_offset_dirty(&mut self, off: usize) {
		if self.display_dirty_all
			&& (!self.render_cache[0].valid || self.render_cache[0].dirty_all)
			&& (!self.render_cache[1].valid || self.render_cache[1].dirty_all)
		{
			return;
		}
		let row_stride = if self.crtc_regs[0x13] > 0 {
			self.crtc_regs[0x13] as usize * 2
		} else {
			(self.width as usize >> 3).max(1)
		};
		if row_stride == 0 || self.split_row() < self.height {
			self.mark_render_dirty_all();
			return;
		}
		let start = self.start_addr() as usize & 0xFFFF;
		let rel = off.wrapping_sub(start) & 0xFFFF;
		if self.planar_cache_hi > self.planar_cache_lo
			&& self.planar_cache_start == start
			&& self.planar_cache_stride == row_stride
			&& rel >= self.planar_cache_lo
			&& rel < self.planar_cache_hi
		{
			return;
		}
		let y = rel / row_stride;
		if y < self.height as usize {
			self.mark_planar_row_dirty(y);
			self.planar_cache_start = start;
			self.planar_cache_stride = row_stride;
			self.planar_cache_lo = y * row_stride;
			self.planar_cache_hi = self.planar_cache_lo + row_stride;
		}
	}

	fn is_text_font_plane_access(&self) -> bool {
		if !self.is_text_mode() || (self.gc_regs[6] & 0x01 != 0) {
			return false;
		}
		let mem_map = (self.gc_regs[6] >> 2) & 3;
		mem_map == 0 || mem_map == 1
	}

	pub(crate) fn load_default_font_into_plane2(&mut self) {
		let plane2 = &mut self.planes[2];
		plane2[..8192].fill(0);
		for ch in 0..256 {
			plane2[ch << 5..(ch << 5) + 16].copy_from_slice(&FONT_8X16[ch << 4..(ch << 4) + 16]);
		}
		self.custom_font_loaded = false;
	}

	/// True once the guest wrote plane 2 in text mode; text then renders from plane 2.
	pub fn custom_font_loaded(&self) -> bool {
		self.custom_font_loaded
	}

	pub fn dac_mask(&self) -> u8 {
		self.dac_mask
	}

	pub fn misc_output(&self) -> u8 {
		self.misc_output
	}

	pub fn set_attr_palette(&mut self, i: u8, v: u8) {
		let idx = (i & 0x0F) as usize;
		let val = v & 0x3F;
		if self.attr_palette[idx] != val || self.committed_attr_palette[idx] != val {
			self.attr_palette[idx] = val;
			self.committed_attr_palette[idx] = val;
			self.dirty = true;
			self.mark_full_dirty();
		}
	}

	pub fn get_attr_palette(&self, i: u8) -> u8 {
		self.attr_palette[(i & 0x0F) as usize]
	}

	pub fn set_overscan(&mut self, v: u8) {
		self.attr_regs[0x11] = v;
	}

	/// Returns true and clears the flag when a register, scroll, palette or mode change
	/// invalidated the entire visible frame.
	pub fn take_full_dirty(&mut self) -> bool {
		std::mem::take(&mut self.full_dirty)
	}

	/// Clears decoupled display dirty tracking after a full Display::present() invalidation.
	#[inline]
	pub fn clear_display_dirty(&mut self) {
		self.display_dirty_all = false;
		self.display_dirty_rows.fill(0);
	}

	/// Returns and clears the per-row dirty bitset for Display::present() (None if clean).
	pub fn take_display_dirty_rows(&mut self) -> Option<[u64; VGA_DIRTY_ROW_WORDS]> {
		if self.display_dirty_all {
			self.display_dirty_all = false;
			self.display_dirty_rows.fill(0);
			let mut bits = [0u64; VGA_DIRTY_ROW_WORDS];
			let h = (self.height as usize).min(VGA_MAX_DIRTY_ROWS);
			let full_words = h >> 6;
			for w in &mut bits[..full_words] {
				*w = u64::MAX;
			}
			let rem = h & 63;
			if rem > 0 && full_words < VGA_DIRTY_ROW_WORDS {
				bits[full_words] = (1u64 << rem) - 1;
			}
			return Some(bits);
		}
		if self.display_dirty_rows.iter().all(|&w| w == 0) {
			return None;
		}
		let bits = self.display_dirty_rows;
		self.display_dirty_rows.fill(0);
		Some(bits)
	}

	/// True when the last prepared frame is a planar 16-color graphics frame.
	#[inline]
	pub fn is_planar_frame(&self) -> bool {
		matches!(self.frame, FrameKind::Planar { .. })
	}

	/// Metadata for the last prepared text frame so Display::present() can hash raw text rows.
	#[inline]
	pub fn text_frame_info(&self) -> Option<(usize, usize, usize, usize, usize, usize, bool, bool)> {
		match &self.frame {
			FrameKind::Text(t) => Some((
				t.vram_base,
				t.start,
				t.cols,
				t.rows,
				t.chh,
				t.cur_cell,
				t.blink_enabled,
				t.blink_on,
			)),
			_ => None,
		}
	}

	/// Forces refresh of `cached_dac32` on the next prepare() (used when callers mutate `dac` directly).
	#[inline]
	pub fn mark_dac32_dirty(&mut self) {
		self.dac32_dirty = true;
	}

	#[inline]
	fn text_vram_hash(&self, ram: &[u8]) -> u64 {
		let vram_base: usize = if self.mode == 0x07 || (self.gc_regs[6] >> 2) & 3 == 2 { 0xB0000 } else { 0xB8000 };
		let vis = (self.text_cols.max(1) as usize * self.text_rows.max(1) as usize * 2).min(0x8000);
		let start = (self.start_addr() as usize * 2) & 0x7FFF;
		let seed = 0xCBF2_9CE4_8422_2325u64;
		if vram_base + 0x8000 > ram.len() {
			return seed;
		}
		if start + vis <= 0x8000 {
			crate::svga::hash_bytes(seed, &ram[vram_base + start..vram_base + start + vis])
		} else {
			crate::svga::hash_bytes(seed, &ram[vram_base..vram_base + 0x8000])
		}
	}

	/// Calls prepare() only when VGA state, palette, blink phase, cursor, or visible text VRAM
	/// may have changed since the previous prepare(). Returns true if prepare() ran.
	pub fn prepare_if_dirty(&mut self, ram: &[u8], now_ms: f64) -> bool {
		let screen_off = self.seq_regs[1] & 0x20 != 0;
		let dac_blanked = self.dac_mask == 0 && !self.is_text_mode();
		let blank_transition = if screen_off || dac_blanked {
			!matches!(self.frame, FrameKind::Black)
		} else {
			matches!(self.frame, FrameKind::Black)
		};
		let mut needs = self.dirty
			|| self.dac32_dirty
			|| self.attr_palette_updating
			|| self.bda_pos_pending
			|| self.bda_shape_pending
			|| blank_transition
			|| self.bda_char_height != ram[BDA_VIDEO_CHAR_HEIGHT];
		if !needs && self.is_text_mode() {
			match &self.frame {
				FrameKind::Text(t) => {
					let blink_on = ((now_ms / CURSOR_BLINK_HALF_PERIOD_MS).floor() as i64) & 1 == 0;
					let page = (ram[BDA_ACTIVE_PAGE] & 7) as usize;
					let bda_col = ram[BDA_CURSOR_POS + page * 2];
					let bda_row = ram[BDA_CURSOR_POS + page * 2 + 1];
					let bda_end = ram[BDA_CURSOR_SHAPE];
					let bda_start = ram[BDA_CURSOR_SHAPE + 1];
					needs = blink_on != t.blink_on
						|| bda_col != self.last_bda_cursor_col
						|| bda_row != self.last_bda_cursor_row
						|| bda_start != self.last_bda_cursor_start
						|| bda_end != self.last_bda_cursor_end
						|| !self.last_text_vram_hash_valid
						|| self.text_vram_hash(ram) != self.last_text_vram_hash;
				}
				_ => needs = true,
			}
		}
		if !needs {
			return false;
		}
		self.prepare_inner(ram, now_ms);
		true
	}

	pub fn get_overscan(&self) -> u8 {
		self.attr_regs[0x11]
	}

	/// Records the BDA baselines that out8 or import_state left pending. Every method that
	/// gets RAM calls this first; the machine may also call it after restoring RAM.
	#[inline]
	pub fn sync_bda(&mut self, ram: &[u8]) {
		self.bda_char_height = ram[BDA_VIDEO_CHAR_HEIGHT];
		if self.bda_pos_pending || self.bda_shape_pending {
			self.sync_bda_pending(ram);
		}
	}

	#[cold]
	fn sync_bda_pending(&mut self, ram: &[u8]) {
		if self.bda_pos_pending {
			self.bda_pos_pending = false;
			let page = (ram[BDA_ACTIVE_PAGE] & 7) as usize;
			self.last_bda_cursor_col = ram[BDA_CURSOR_POS + page * 2];
			self.last_bda_cursor_row = ram[BDA_CURSOR_POS + page * 2 + 1];
		}
		if self.bda_shape_pending {
			self.bda_shape_pending = false;
			self.last_bda_cursor_start = ram[BDA_CURSOR_SHAPE + 1];
			self.last_bda_cursor_end = ram[BDA_CURSOR_SHAPE];
		}
	}

	fn text_char_height(&self) -> u32 {
		let crtc_max_scan = (self.crtc_regs[0x09] & 0x1F) as u32 + 1;
		if self.custom_font_loaded {
			return crtc_max_scan;
		}
		if crtc_max_scan <= 16 {
			return if crtc_max_scan <= 8 { 8 } else { 16 };
		}
		let bda = self.bda_char_height;
		if bda > 0 && bda <= 8 { 8 } else { 16 }
	}

	fn text_char_width(&self, char_height: u32) -> u32 {
		// sequencer clocking mode bit 0 selects 8-dot cells (80x50 with the 8x8 font is
		// 640x400); 80x25 uses 9-dot cells (720x400)
		if self.seq_regs[1] & 0x01 != 0 {
			return 8;
		}
		if !self.custom_font_loaded && char_height <= 8 {
			return 8;
		}
		9
	}

	/// Returns `(cols, rows, char_width, char_height)` for the current VGA text mode.
	fn text_grid_geometry(&self) -> (u32, u32, u32, u32) {
		let cols = if self.text_cols == 0 { 80 } else { self.text_cols };
		let ch = self.text_char_height();
		let cw = self.text_char_width(ch);
		let rows = if let Some(dyn_rows) = self.dynamic_text_rows {
			dyn_rows.clamp(1, 60)
		} else if self.custom_font_loaded {
			(400 / ch).clamp(1, 60)
		} else if ch <= 8 {
			50
		} else {
			25
		};
		(cols, rows, cw, ch)
	}

	/// Returns the rendered pixel `(width, height)` for the current VGA text mode
	/// (accounting for 9-dot cells such as 720x400 and 774x528 rather than assuming 8px).
	pub fn text_pixel_size(&self) -> (u32, u32) {
		let (cols, rows, cw, ch) = self.text_grid_geometry();
		((cols * cw).max(1), (rows * ch).max(1))
	}

	/// Returns (cols, rows, char width, char height) and resizes the frame to match.
	fn sync_text_dimensions(&mut self) -> (u32, u32, u32, u32) {
		let (cols, rows, cw, ch) = self.text_grid_geometry();
		self.text_rows = rows;
		self.width = cols * cw;
		self.height = rows * ch;
		(cols, rows, cw, ch)
	}

	/// Dynamically resizes VGA text mode columns and rows to fit `target_w` x `target_h`,
	/// reflowing existing 0xB8000/0xB0000 cells, clamping BDA cursors, and updating BDA + CRTC.
	pub fn resize_text_mode(&mut self, ram: &mut [u8], target_w: u32, target_h: u32) -> (u32, u32) {
		if !self.is_text_mode() {
			return (self.width, self.height);
		}
		let ch = self.text_char_height().max(8);
		let cw = self.text_char_width(ch).max(8);
		let old_cols = self.text_cols.max(1);
		let old_rows = self.text_rows.max(1);
		let mut new_cols = (target_w / cw).clamp(80, 160);
		let mut new_rows = (target_h / ch).clamp(25, 60);
		// Keep page 0 strictly within the 32 KiB text VRAM aperture (16,384 cells).
		while new_cols * new_rows * 2 > 0x8000 && new_rows > 25 {
			new_rows -= 1;
		}
		while new_cols * new_rows * 2 > 0x8000 && new_cols > 80 {
			new_cols -= 1;
		}
		if new_cols != old_cols || new_rows != old_rows {
			let vram_base: usize = if self.mode == 0x07 || (self.gc_regs[6] >> 2) & 3 == 2 { 0xB0000 } else { 0xB8000 };
			let old_bytes = ((old_cols * old_rows) as usize * 2).min(0x8000);
			let mut old_buf = vec![0u8; old_bytes];
			if vram_base + old_bytes <= ram.len() {
				old_buf.copy_from_slice(&ram[vram_base..vram_base + old_bytes]);
			}
			let new_cells = (new_cols * new_rows) as usize;
			if vram_base + new_cells * 2 <= ram.len() {
				for i in 0..new_cells {
					ram[vram_base + i * 2] = 0x20;
					ram[vram_base + i * 2 + 1] = 0x07;
				}
				let copy_rows = old_rows.min(new_rows) as usize;
				let copy_cols = old_cols.min(new_cols) as usize;
				for r in 0..copy_rows {
					let src_off = r * old_cols as usize * 2;
					let dst_off = vram_base + r * new_cols as usize * 2;
					let row_bytes = copy_cols * 2;
					if src_off + row_bytes <= old_buf.len() && dst_off + row_bytes <= ram.len() {
						ram[dst_off..dst_off + row_bytes].copy_from_slice(&old_buf[src_off..src_off + row_bytes]);
					}
				}
			}
		}

		self.text_cols = new_cols;
		self.text_rows = new_rows;
		self.dynamic_text_rows = Some(new_rows);
		self.width = new_cols * cw;
		self.height = new_rows * ch;

		// Update BIOS Data Area (BDA) so DOS, COMMAND.COM, and INT 10h observe the live grid.
		if ram.len() > BDA_VIDEO_ROWS_MINUS1 {
			ram[BDA_VIDEO_COLS] = new_cols as u8;
			ram[BDA_VIDEO_COLS + 1] = (new_cols >> 8) as u8;
			let page_size = (new_cols * new_rows * 2).min(0x8000) as u16;
			ram[BDA_VIDEO_PAGE_SIZE] = page_size as u8;
			ram[BDA_VIDEO_PAGE_SIZE + 1] = (page_size >> 8) as u8;
			ram[BDA_VIDEO_ROWS_MINUS1] = (new_rows - 1) as u8;
			for p in 0..8 {
				let off = BDA_CURSOR_POS + p * 2;
				let col = (ram[off] as u32).min(new_cols - 1) as u8;
				let row = (ram[off + 1] as u32).min(new_rows - 1) as u8;
				ram[off] = col;
				ram[off + 1] = row;
			}
			let page = (ram[BDA_ACTIVE_PAGE] & 7) as usize;
			let cur_col = ram[BDA_CURSOR_POS + page * 2];
			let cur_row = ram[BDA_CURSOR_POS + page * 2 + 1];
			self.last_bda_cursor_col = cur_col;
			self.last_bda_cursor_row = cur_row;
			let pos = (cur_row as u32 * new_cols + cur_col as u32) & 0xFFFF;
			self.crtc_regs[0x0E] = (pos >> 8) as u8;
			self.crtc_regs[0x0F] = pos as u8;
		}
		self.crtc_regs[0x01] = (new_cols - 1).min(255) as u8;
		self.crtc_regs[0x13] = (new_cols / 2).min(255) as u8;
		self.dirty = true;
		self.mark_full_dirty();
		(self.width, self.height)
	}

	/// Switches a text-mode VGA state left behind by bootmgr/winload into 640x480 planar
	/// mode 0x12 while preserving the guest's active sequencer/GC write registers so
	/// direct 0xA0000 writes from bootvid.dll/vga.sys land in `planes` instead of plain RAM.
	pub fn enter_planar_640x480_preserving_regs(&mut self) {
		if !(self.mode <= 3 || self.mode == 7) {
			return;
		}
		let saved_seq2 = self.seq_regs[2];
		let saved_gc = self.gc_regs;
		self.mode = 0x12;
		(self.text_cols, self.text_rows, self.width, self.height) = (80, 30, 640, 480);
		self.dynamic_text_rows = None;
		self.apply_preset(&PRESET_PLANAR_640X480);
		if saved_seq2 != 0 {
			self.seq_regs[2] = saved_seq2;
		}
		for i in [0, 1, 2, 3, 4, 5, 7, 8] {
			self.gc_regs[i] = saved_gc[i];
		}
		for p in &mut self.planes {
			p.fill(0);
		}
		self.latch = [0; 4];
		self.dirty = true;
		self.mark_full_dirty();
		self.dac32_dirty = true;
		self.invalidate_render_cache();
	}

	/// The register, DAC and plane half of an INT 10h mode set; set_mode adds the RAM half.
	fn set_mode_regs(&mut self, raw: u8) {
		let clear_vram = raw & 0x80 == 0;
		let m = raw & 0x7F;
		self.mode = m;
		self.dynamic_text_rows = None;
		self.reset_registers();
		match m {
			0x00 | 0x01 => {
				(self.text_cols, self.text_rows, self.width, self.height) = (40, 25, 360, 400);
				self.apply_preset(&PRESET_TEXT_80X25);
				self.seq_regs[1] = 0x08;
				self.crtc_regs[0x01] = 0x27;
				self.crtc_regs[0x13] = 0x14;
			}
			0x02 | 0x03 | 0x07 => {
				(self.text_cols, self.text_rows, self.width, self.height) = (80, 25, 720, 400);
				self.apply_preset(&PRESET_TEXT_80X25);
			}
			0x04 | 0x05 => (self.text_cols, self.text_rows, self.width, self.height) = (40, 25, 320, 200),
			0x06 => (self.text_cols, self.text_rows, self.width, self.height) = (80, 25, 640, 200),
			0x0D => {
				(self.text_cols, self.text_rows, self.width, self.height) = (40, 25, 320, 200);
				self.apply_preset(&PRESET_PLANAR_320X200);
			}
			0x0E => {
				(self.text_cols, self.text_rows, self.width, self.height) = (80, 25, 640, 200);
				self.apply_preset(&PRESET_PLANAR_640X200);
			}
			0x10 => {
				(self.text_cols, self.text_rows, self.width, self.height) = (80, 25, 640, 350);
				self.apply_preset(&PRESET_PLANAR_640X350);
			}
			0x12 => {
				(self.text_cols, self.text_rows, self.width, self.height) = (80, 30, 640, 480);
				self.apply_preset(&PRESET_PLANAR_640X480);
			}
			0x13 => {
				(self.text_cols, self.text_rows, self.width, self.height) = (40, 25, 320, 200);
				self.apply_preset(&PRESET_MODE13);
			}
			_ => {
				self.mode = 0x03;
				(self.text_cols, self.text_rows, self.width, self.height) = (80, 25, 720, 400);
				self.apply_preset(&PRESET_TEXT_80X25);
			}
		}

		if self.mode == 0x13 {
			load_vga256_dac(&mut self.dac);
			for (i, a) in self.attr_palette.iter_mut().enumerate() {
				*a = i as u8;
			}
		} else {
			load_ega_dac(&mut self.dac);
			self.attr_palette = DEFAULT_EGA_ATTR_PALETTE;
		}
		self.committed_attr_palette = self.attr_palette;
		self.attr_palette_updating = false;
		self.attr_hold_frames = 0;
		self.blank_hold_frames = 0;
		self.dac_pending = [0; 2];
		self.dac_dirty = true;
		self.dac32_dirty = true;
		self.dirty = true;
		self.mark_full_dirty();
		self.last_text_vram_hash = 0;
		self.last_text_vram_hash_valid = false;
		self.invalidate_render_cache();
		self.frame = FrameKind::Black;

		// CGA color select defaults: bright white foreground in 06h, palette 1 bright in 04h/05h
		self.cga_background = if self.mode == 0x06 { 15 } else { 0 };
		self.cga_palette = 1;
		self.cga_intensity = 1;

		if clear_vram {
			for p in self.planes.iter_mut() {
				p.fill(0);
			}
		}
		if self.is_text_mode() {
			if clear_vram {
				self.load_default_font_into_plane2();
			} else {
				// Preserve plane 2 bytes for mode 0x12 -> 0x83 -> 0x92 round-trips while
				// falling back to built-in FONT_8X16 in text_span when font data is unset.
				self.custom_font_loaded = false;
			}
		} else {
			self.custom_font_loaded = false;
		}
		self.last_bda_cursor_col = 0;
		self.last_bda_cursor_row = 0;
		self.last_bda_cursor_start = 0x0D;
		self.last_bda_cursor_end = 0x0E;
		self.bda_pos_pending = false;
		self.bda_shape_pending = false;
	}

	/// INT 10h AH=00h: programs the registers for `mode` (bit 7 keeps VRAM), clears VRAM and
	/// fills the BDA video fields.
	pub fn set_mode(&mut self, ram: &mut [u8], mode: u8) {
		self.set_mode_regs(mode);
		if mode & 0x80 == 0 {
			ram[0xA0000..0xC0000].fill(0);
			if self.is_text_mode() {
				for i in 0..(self.text_cols * self.text_rows) as usize {
					ram[0xB8000 + i * 2] = 0x20;
					ram[0xB8000 + i * 2 + 1] = 0x07;
				}
			}
		}
		ram[BDA_VIDEO_MODE] = self.mode;
		ram[BDA_VIDEO_COLS] = self.text_cols as u8;
		ram[BDA_VIDEO_COLS + 1] = (self.text_cols >> 8) as u8;
		let page_size = if self.mode <= 3 { self.text_cols * self.text_rows * 2 } else { 0x4000 };
		ram[BDA_VIDEO_PAGE_SIZE] = page_size as u8;
		ram[BDA_VIDEO_PAGE_SIZE + 1] = (page_size >> 8) as u8;
		ram[BDA_VIDEO_PAGE_OFF] = 0;
		ram[BDA_VIDEO_PAGE_OFF + 1] = 0;
		ram[BDA_ACTIVE_PAGE] = 0;
		ram[BDA_CRTC_PORT] = 0xD4;
		ram[BDA_CRTC_PORT + 1] = 0x03;
		ram[BDA_VIDEO_ROWS_MINUS1] = (self.text_rows - 1) as u8;
		ram[BDA_VIDEO_CHAR_HEIGHT] = 16;
		ram[BDA_VIDEO_CHAR_HEIGHT + 1] = 0;
		ram[BDA_CURSOR_POS..BDA_CURSOR_POS + 16].fill(0);
		ram[BDA_CURSOR_SHAPE] = 0x0E;
		ram[BDA_CURSOR_SHAPE + 1] = 0x0D;
		self.bda_char_height = 16;
	}

	/// Bulk guest read in 0xA0000..0xBFFFF: copies directly from RAM in text and chained
	/// modes without per-byte register checks.
	#[inline]
	pub fn read_mem_slice(&mut self, ram: &[u8], addr: u32, buf: &mut [u8]) {
		if self.bda_pos_pending || self.bda_shape_pending {
			self.sync_bda(ram);
		}
		if addr >= 0xB0000 || (!self.is_text_font_plane_access() && !self.is_planar_mode() && !self.is_unchained256()) {
			let s = addr as usize;
			buf.copy_from_slice(&ram[s..s + buf.len()]);
			return;
		}
		for (i, b) in buf.iter_mut().enumerate() {
			*b = self.read_mem(ram, addr + i as u32);
		}
	}

	/// Bulk guest write in 0xA0000..0xBFFFF: copies directly into RAM in text and chained
	/// modes without per-byte register checks or RGBA conversion.
	#[inline]
	pub fn write_mem_slice(&mut self, ram: &mut [u8], addr: u32, data: &[u8]) {
		if self.bda_pos_pending || self.bda_shape_pending {
			self.sync_bda(ram);
		}
		self.dirty = true;
		if addr >= 0xB0000 || (!self.is_text_font_plane_access() && !self.is_planar_mode() && !self.is_unchained256()) {
			let s = addr as usize;
			ram[s..s + data.len()].copy_from_slice(data);
			return;
		}
		for (i, &b) in data.iter().enumerate() {
			self.write_mem(ram, addr + i as u32, b);
		}
	}

	/// Guest read in 0xA0000..0xBFFFF.
	pub fn read_mem(&mut self, ram: &[u8], addr: u32) -> u8 {
		self.sync_bda(ram);
		if (0xA0000..0xB0000).contains(&addr) {
			let off = (addr - 0xA0000) as usize;
			if self.is_text_font_plane_access() {
				return self.planes[(self.gc_regs[4] & 3) as usize][off];
			}
			if self.is_planar_mode() || self.is_unchained256() {
				for p in 0..4 {
					self.latch[p] = self.planes[p][off];
				}
				if (self.gc_regs[5] >> 3) & 1 == 0 {
					return self.latch[(self.gc_regs[4] & 3) as usize];
				}
				// read mode 1: color compare
				let compare = self.gc_regs[2] & 0x0F;
				let dont_care = self.gc_regs[7] & 0x0F;
				let mut result = 0xFFu8;
				for (p, l) in self.latch.iter().enumerate() {
					if dont_care & (1 << p) != 0 {
						let expected = if compare & (1 << p) != 0 { 0xFF } else { 0x00 };
						result &= !(l ^ expected);
					}
				}
				return result;
			}
		}
		ram[addr as usize]
	}

	pub fn write_mem(&mut self, ram: &mut [u8], addr: u32, v: u8) {
		self.sync_bda(ram);
		let in_a = (0xA0000..0xB0000).contains(&addr);
		if in_a && self.is_text_font_plane_access() {
			let off = (addr - 0xA0000) as usize;
			let map_mask = self.seq_regs[2] & 0x0F;
			let mut changed = false;
			for (p, plane) in self.planes.iter_mut().enumerate() {
				if map_mask & (1 << p) != 0 && plane[off] != v {
					plane[off] = v;
					changed = true;
				}
			}
			if map_mask & 4 != 0 && v != 0 {
				self.custom_font_loaded = true;
			}
			if changed {
				self.dirty = true;
				self.mark_render_dirty_all();
			}
			return;
		}
		if in_a && (self.is_planar_mode() || self.is_unchained256()) {
			self.write_planar(addr - 0xA0000, v);
			return;
		}
		let idx = addr as usize;
		if ram[idx] != v {
			ram[idx] = v;
			self.dirty = true;
		}
	}

	fn write_planar(&mut self, off: u32, v: u8) {
		let off = off as usize;
		let map_mask = self.seq_regs[2] & 0x0F;
		if map_mask == 0 {
			return;
		}
		let write_mode = self.gc_regs[5] & 3;
		let bit_mask = self.gc_regs[8];
		let latch = self.latch;
		let mut changed = false;

		// write mode 1, or a zero bit mask in any mode, writes the latches back unchanged
		if write_mode == 1 || bit_mask == 0 {
			for p in 0..4 {
				if map_mask & (1 << p) != 0 && self.planes[p][off] != latch[p] {
					self.planes[p][off] = latch[p];
					changed = true;
				}
			}
			if changed {
				self.dirty = true;
				self.mark_planar_offset_dirty(off);
			}
			return;
		}

		let set_reset = self.gc_regs[0] & 0x0F;
		let enable_set_reset = self.gc_regs[1] & 0x0F;
		let rotate = self.gc_regs[3] & 7;
		let alu = (self.gc_regs[3] >> 3) & 3;
		let rotated = v.rotate_right(rotate as u32);

		if write_mode == 3 {
			// the rotated CPU byte ANDed with the bit mask is the per-pixel mask; set/reset
			// supplies the color for all four planes
			let mask = rotated & bit_mask;
			let inv = !mask;
			for p in 0..4 {
				if map_mask & (1 << p) == 0 {
					continue;
				}
				let sr = set_reset & (1 << p) != 0;
				let l = latch[p];
				let next = match alu {
					0 => (if sr { mask } else { 0 }) | (l & inv),
					1 => {
						if sr {
							l
						} else {
							l & inv
						}
					}
					2 => {
						if sr {
							l | mask
						} else {
							l
						}
					}
					_ => {
						if sr {
							l ^ mask
						} else {
							l
						}
					}
				};
				if self.planes[p][off] != next {
					self.planes[p][off] = next;
					changed = true;
				}
			}
			if changed {
				self.dirty = true;
				self.mark_planar_offset_dirty(off);
			}
			return;
		}

		let inv_mask = !bit_mask;
		for p in 0..4 {
			let bit = 1u8 << p;
			if map_mask & bit == 0 {
				continue;
			}
			let l = latch[p];
			let mut data = if write_mode == 0 {
				if enable_set_reset & bit != 0 {
					if set_reset & bit != 0 { 0xFF } else { 0x00 }
				} else {
					rotated
				}
			} else {
				// write mode 2: CPU bit p expanded to the whole byte, no rotate, no set/reset
				if v & bit != 0 { 0xFF } else { 0x00 }
			};
			match alu {
				1 => data &= l,
				2 => data |= l,
				3 => data ^= l,
				_ => {}
			}
			let next = (data & bit_mask) | (l & inv_mask);
			if self.planes[p][off] != next {
				self.planes[p][off] = next;
				changed = true;
			}
		}
		if changed {
			self.dirty = true;
			self.mark_planar_offset_dirty(off);
		}
	}

	/// Port read in 0x3B0..0x3DF.
	pub fn in8(&mut self, port: u16) -> u8 {
		match port {
			0x3BA | 0x3DA => {
				self.attr_flip_flop = false;
				self.status_toggle = (self.status_toggle + 1) & 3;
				// alternate vertical retrace and display enable so retrace polling loops end
				if self.status_toggle == 0 { 0x09 } else { 0x00 }
			}
			0x3C0 => self.attr_index,
			0x3C1 => {
				let idx = (self.attr_index & 0x1F) as usize;
				if idx < 16 { self.attr_palette[idx] } else { self.attr_regs[idx] }
			}
			0x3C4 => self.seq_index,
			0x3C5 => {
				let idx = self.seq_index as usize;
				if idx == 0x08 || (0x10..=0x15).contains(&idx) {
					self.s3_seq[idx]
				} else {
					self.seq_regs[idx & 7]
				}
			}
			0x3C6 => self.dac_mask,
			0x3C7 => self.dac_state,
			0x3C8 => self.dac_write_index,
			0x3C9 => {
				let val = self.dac[self.dac_read_index as usize * 3 + self.dac_read_comp as usize];
				self.dac_read_comp += 1;
				if self.dac_read_comp == 3 {
					self.dac_read_comp = 0;
					self.dac_read_index = self.dac_read_index.wrapping_add(1);
				}
				val
			}
			0x3CA => 0x00,
			0x3CC => self.misc_output,
			0x3CE => self.gc_index,
			0x3CF => self.gc_regs[(self.gc_index & 15) as usize],
			0x3B4 | 0x3D4 => self.crtc_index,
			0x3B5 | 0x3D5 => {
				let idx = self.crtc_index as usize;
				if (0x30..=0x6C).contains(&idx) {
					self.s3_crtc[idx]
				} else {
					self.crtc_regs[idx & 31]
				}
			}
			_ => 0xFF,
		}
	}

	/// Port write in 0x3B0..0x3DF. A CRTC cursor write here records the BDA cursor baseline
	/// at the next call with RAM; out8_ram records it at once, as vga.ts does.
	pub fn out8(&mut self, port: u16, v: u8) {
		match port {
			0x3C0 => {
				if !self.attr_flip_flop {
					self.attr_index = v & 0x3F;
					if v & 0x20 != 0 {
						// PAS bit 5 == 1: display regains palette access, commit any staged entries
						if self.attr_palette_updating {
							self.committed_attr_palette = self.attr_palette;
							self.attr_palette_updating = false;
							self.attr_hold_frames = 0;
							self.dirty = true;
							self.mark_full_dirty();
						}
					} else if (v & 0x1F) < 16 {
						// PAS bit 5 == 0 targeting a palette register: hold committed palette
						// until the guest finishes updating all entries and sets PAS == 1.
						self.attr_palette_updating = true;
						self.attr_hold_frames = 0;
					}
				} else {
					let idx = (self.attr_index & 0x1F) as usize;
					if idx < 16 {
						let val = v & 0x3F;
						if self.attr_palette[idx] != val || self.committed_attr_palette[idx] != val {
							self.attr_palette[idx] = val;
							// Match src/dos/vga.ts: apply ATC palette writes immediately so text/mode12
							// color updates never stall behind a held committed palette.
							self.committed_attr_palette[idx] = val;
							self.dirty = true;
							self.mark_full_dirty();
						}
					} else if self.attr_regs[idx] != v {
						self.attr_regs[idx] = v;
						if matches!(idx, 0x10 | 0x12 | 0x13 | 0x14) {
							self.mark_full_dirty();
						}
						self.dirty = true;
					}
				}
				self.attr_flip_flop = !self.attr_flip_flop;
			}
			0x3C2 => {
				if self.misc_output != v {
					self.misc_output = v;
					self.dirty = true;
					self.mark_full_dirty();
				}
			}
			0x3C4 => self.seq_index = v,
			0x3C5 => {
				let raw = self.seq_index as usize;
				if raw == 0x08 || (0x10..=0x15).contains(&raw) {
					self.s3_seq[raw] = v;
				} else {
					let idx = raw & 7;
					if self.seq_regs[idx] != v {
						self.seq_regs[idx] = v;
						if idx == 1 && self.is_text_mode() {
							self.sync_text_dimensions();
						}
						if matches!(idx, 1 | 3 | 4) {
							self.mark_full_dirty();
						}
						self.dirty = true;
					}
				}
			}
			0x3C6 => {
				if self.dac_mask != v {
					self.dac_mask = v;
					self.mark_full_dirty();
					self.dirty = true;
				}
			}
			0x3C7 => {
				self.dac_read_index = v;
				self.dac_read_comp = 0;
				self.dac_state = 0x03;
			}
			0x3C8 => {
				self.dac_write_index = v;
				self.dac_write_comp = 0;
				self.dac_pending = [0; 2];
				self.dac_state = 0x00;
			}
			0x3C9 => {
				// Stage R and G until the 3rd byte (B) arrives, then commit the full RGB triplet
				// atomically so frames rendered mid-triplet never flash partial colors.
				let c = v & 0x3F;
				match self.dac_write_comp {
					0 => {
						self.dac_pending[0] = c;
						self.dac_write_comp = 1;
					}
					1 => {
						self.dac_pending[1] = c;
						self.dac_write_comp = 2;
					}
					_ => {
						let base = self.dac_write_index as usize * 3;
						let r = self.dac_pending[0];
						let g = self.dac_pending[1];
						if self.dac[base] != r || self.dac[base + 1] != g || self.dac[base + 2] != c {
							self.dac[base] = r;
							self.dac[base + 1] = g;
							self.dac[base + 2] = c;
							self.dac_dirty = true;
							self.dac32_dirty = true;
							self.dirty = true;
							self.mark_full_dirty();
						}
						self.dac_write_comp = 0;
						self.dac_write_index = self.dac_write_index.wrapping_add(1);
					}
				}
			}
			0x3CE => self.gc_index = v & 15,
			0x3CF => {
				let idx = (self.gc_index & 15) as usize;
				if self.gc_regs[idx] != v {
					self.gc_regs[idx] = v;
					if idx == 6 {
						self.dirty = true;
						self.mark_full_dirty();
					}
				}
			}
			0x3B4 | 0x3D4 => self.crtc_index = v,
			0x3B5 | 0x3D5 => {
				let raw = self.crtc_index as usize;
				if (0x30..=0x6C).contains(&raw) {
					// S3 Trio64/ViRGE datasheet lock masks: REG_LOCK1 (CR38) unlocks CR2D..=CR3F
					// on 01xx10xx (0x48, 0x5A); REG_LOCK2 (CR39) unlocks CR40..=CRFF on 101xxxxx
					// (0xA0..=0xBF, including 0xA5 and WinCE 2.0's 0xBD).
					if matches!(raw, 0x38 | 0x39)
						|| (raw <= 0x3F && (self.s3_crtc[0x38] & 0xCC) == 0x48)
						|| (raw >= 0x40 && (self.s3_crtc[0x39] & 0xE0) == 0xA0)
					{
						self.s3_crtc[raw] = v;
						self.dirty = true;
					}
				} else {
					let idx = raw & 31;
					self.crtc_regs[idx] = v;
					if idx == 0x09 && self.is_text_mode() {
						self.sync_text_dimensions();
					} else if idx == 0x0A || idx == 0x0B {
						self.bda_shape_pending = true;
					} else if idx == 0x0E || idx == 0x0F {
						self.bda_pos_pending = true;
					}
					if matches!(idx, 0x01 | 0x06 | 0x07 | 0x08 | 0x09 | 0x0C | 0x0D | 0x12 | 0x13 | 0x17 | 0x18) {
						self.mark_full_dirty();
					}
					self.dirty = true;
				}
			}
			0x3D9 => {
				let bg = v & 0x0F;
				let inten = (v >> 4) & 1;
				let pal = (v >> 5) & 1;
				if self.cga_background != bg || self.cga_intensity != inten || self.cga_palette != pal {
					self.cga_background = bg;
					self.cga_intensity = inten;
					self.cga_palette = pal;
					self.dirty = true;
					self.mark_full_dirty();
				}
			}
			_ => {}
		}
	}

	/// True when the guest enabled S3 Trio64 linear addressing and enhanced MMIO via CR58.
	/// CR38/CR39 only gate writes in `out8(0x3D5)`; CE 2.0 `DDI.dll` re-locks them after init.
	#[inline]
	pub fn is_s3_mmio_enabled(&self) -> bool {
		(self.s3_crtc[0x58] & 0x13) == 0x13
	}

	/// Physical base address of the S3 Trio64 linear framebuffer from CR59/CR5A.
	#[inline]
	pub fn s3_lfb_base(&self) -> u32 {
		((self.s3_crtc[0x59] as u32) << 24) | ((self.s3_crtc[0x5A] as u32) << 16)
	}

	/// out8 with RAM at hand: the exact vga.ts behavior for CRTC cursor writes.
	pub fn out8_ram(&mut self, ram: &[u8], port: u16, v: u8) {
		self.bda_char_height = ram[BDA_VIDEO_CHAR_HEIGHT];
		self.out8(port, v);
		self.sync_bda(ram);
	}

	pub fn set_cga_palette(&mut self, bh: u8, bl: u8) {
		if bh == 0 {
			self.cga_background = bl & 0x0F;
			self.cga_intensity = (bl >> 4) & 1;
		} else if bh == 1 {
			self.cga_palette = bl & 1;
		}
		self.dirty = true;
		self.mark_full_dirty();
	}

	/// INT 10h AH=0Ch. Bit 7 of the color XORs the pixel.
	pub fn plot_pixel(&mut self, ram: &mut [u8], x: u32, y: u32, color: u8) {
		if x >= self.width || y >= self.height {
			return;
		}
		self.sync_bda(ram);
		self.dirty = true;
		let xor = color & 0x80 != 0;
		let c = color & 0x7F;
		if self.mode == 0x13 {
			let a = 0xA0000 + (y * 320 + x) as usize;
			ram[a] = if xor { ram[a] ^ color } else { color };
			return;
		}
		if self.mode == 0x06 {
			let bank = if y & 1 != 0 { 0x2000 } else { 0 };
			let a = 0xB8000 + bank + (y as usize >> 1) * 80 + (x as usize >> 3);
			let bit = 0x80u8 >> (x & 7);
			if xor {
				if c & 1 != 0 {
					ram[a] ^= bit;
				}
			} else if c & 1 != 0 {
				ram[a] |= bit;
			} else {
				ram[a] &= !bit;
			}
			return;
		}
		if self.mode == 0x04 || self.mode == 0x05 {
			let bank = if y & 1 != 0 { 0x2000 } else { 0 };
			let a = 0xB8000 + bank + (y as usize >> 1) * 80 + (x as usize >> 2);
			let shift = (3 - (x & 3)) * 2;
			let mask = 0x03u8 << shift;
			let val = (c & 0x03) << shift;
			if xor {
				ram[a] ^= val;
			} else {
				ram[a] = (ram[a] & !mask) | val;
			}
			return;
		}
		if self.is_planar_mode() {
			let off = (y * (self.width >> 3) + (x >> 3)) as usize & 0xFFFF;
			let bit = 0x80u8 >> (x & 7);
			for (p, plane) in self.planes.iter_mut().enumerate() {
				let on = c & (1 << p) != 0;
				if xor {
					if on {
						plane[off] ^= bit;
					}
				} else if on {
					plane[off] |= bit;
				} else {
					plane[off] &= !bit;
				}
			}
			self.mark_planar_row_dirty(y as usize);
		}
	}

	/// INT 10h AH=0Dh.
	pub fn read_pixel(&mut self, ram: &[u8], x: u32, y: u32) -> u8 {
		if x >= self.width || y >= self.height {
			return 0;
		}
		if self.mode == 0x13 {
			return ram[0xA0000 + (y * 320 + x) as usize];
		}
		if self.mode == 0x06 {
			let bank = if y & 1 != 0 { 0x2000 } else { 0 };
			let a = 0xB8000 + bank + (y as usize >> 1) * 80 + (x as usize >> 3);
			return (ram[a] & (0x80 >> (x & 7)) != 0) as u8;
		}
		if self.mode == 0x04 || self.mode == 0x05 {
			let bank = if y & 1 != 0 { 0x2000 } else { 0 };
			let a = 0xB8000 + bank + (y as usize >> 1) * 80 + (x as usize >> 2);
			return (ram[a] >> ((3 - (x & 3)) * 2)) & 0x03;
		}
		if self.is_planar_mode() {
			let off = (y * (self.width >> 3) + (x >> 3)) as usize & 0xFFFF;
			let bit = 0x80u8 >> (x & 7);
			let mut color = 0;
			for (p, plane) in self.planes.iter().enumerate() {
				if plane[off] & bit != 0 {
					color |= 1 << p;
				}
			}
			return color;
		}
		0
	}

	pub fn committed_attr_palette(&self) -> &[u8; 16] {
		&self.committed_attr_palette
	}

	fn refresh_dac32(&mut self) {
		if !self.dac32_dirty {
			return;
		}
		for (i, o) in self.cached_dac32.iter_mut().enumerate() {
			*o = rgba(dac6_to_8(self.dac[i * 3]), dac6_to_8(self.dac[i * 3 + 1]), dac6_to_8(self.dac[i * 3 + 2]));
		}
		self.dac32_dirty = false;
	}

	/// The 16 attribute colors through color plane enable, P5:4 select, color select and the
	/// DAC mask, shared by text and planar modes. Resolves only the 16 referenced DAC entries.
	fn pal16(&self) -> [u32; 16] {
		let plane_enable = self.attr_regs[0x12] & 0x0F;
		let p54s = self.attr_regs[0x10] & 0x80 != 0;
		let select_hi = (self.attr_regs[0x14] & 0x0C) << 4;
		let select_full = (self.attr_regs[0x14] & 0x0F) << 4;
		let text_mode = self.is_text_mode();
		let dac_mask = if text_mode && self.dac_mask == 0 { 0xFF } else { self.dac_mask };
		// Win95 drops from SVGA into 720x400 text mode for disk errors with attr_palette
		// zeroed and attr_regs[0x10]=0x41 while keeping a valid DAC; fall back to the
		// default EGA mapping in text mode so error screens stay readable.
		let pal_src = if text_mode && plane_enable != 0 && self.committed_attr_palette == [0; 16] {
			&DEFAULT_EGA_ATTR_PALETTE
		} else {
			&self.committed_attr_palette
		};
		let mut out = [0u32; 16];
		for (c, o) in out.iter_mut().enumerate() {
			let raw = pal_src[c & plane_enable as usize] & 0x3F;
			let idx = ((if p54s { (raw & 0x0F) | select_full } else { raw | select_hi }) & dac_mask) as usize;
			*o = rgba(dac6_to_8(self.dac[idx * 3]), dac6_to_8(self.dac[idx * 3 + 1]), dac6_to_8(self.dac[idx * 3 + 2]));
		}
		out
	}

	/// Line compare in scanlines divided by the scan height, the first row of the split screen.
	fn split_row(&self) -> u32 {
		let line_compare = self.crtc_regs[0x18] as u32 | ((self.crtc_regs[0x07] as u32 & 0x10) << 4) | ((self.crtc_regs[0x09] as u32 & 0x40) << 3);
		// Line compare == 0x3FF disables split-screen wrap even if max_scan briefly still holds a text-mode height.
		if line_compare >= 0x3FF {
			return self.height.max(1024);
		}
		(line_compare + 1) / self.scan_div()
	}

	fn scan_div(&self) -> u32 {
		let max_scan = (self.crtc_regs[0x09] & 0x1F) as u32 + 1;
		let double = if self.crtc_regs[0x09] & 0x80 != 0 { 2 } else { 1 };
		(max_scan * double).max(1)
	}

	fn start_addr(&self) -> u32 {
		((self.crtc_regs[0x0C] as u32) << 8) | self.crtc_regs[0x0D] as u32
	}

	/// Renders the current mode into `out` (one u32 per pixel, bytes R, G, B, A in memory
	/// order) and returns (width, height). `now_ms` drives cursor and attribute blink. Rows
	/// convert in parallel bands (src/raster.rs).
	pub fn render(&mut self, ram: &[u8], now_ms: f64, out: &mut Vec<u32>) -> (u32, u32) {
		let dirty = self.prepare_if_dirty(ram, now_ms);
		let (w, h) = (self.width, self.height);
		let n = (w as usize).saturating_mul(h as usize);
		if n > 0 && out.len() == n {
			let ptr = out.as_ptr() as usize;
			let cap = out.capacity();
			let mode = self.mode;
			if let Some(idx) = self.render_cache.iter().position(|s| {
				s.valid
					&& s.ptr == ptr
					&& s.cap == cap
					&& s.w == w
					&& s.h == h
					&& s.mode == mode
					&& out[0] == s.s0
					&& out[n / 2] == s.s_mid
					&& out[n - 1] == s.s_last
			}) {
				if !dirty {
					if idx == 1 {
						self.render_cache.swap(0, 1);
					}
					return (w, h);
				}
				if !self.render_cache[idx].dirty_all {
					let wu = w as usize;
					let hu = h as usize;
					let mut handled_partial = false;
					match &self.frame {
						FrameKind::Planar { .. } if hu <= VGA_MAX_DIRTY_ROWS => {
							let rows = self.render_cache[idx].planar_dirty_rows;
							self.render_cache[idx].planar_dirty_rows.fill(0);
							self.planar_cache_hi = 0;
							let mut y = 0usize;
							let me = &*self;
							while y < hu {
								let wi = y >> 6;
								let bit = y & 63;
								let shifted = rows[wi] >> bit;
								if shifted == 0 {
									y = (wi + 1) << 6;
									continue;
								}
								let ry0 = y + shifted.trailing_zeros() as usize;
								if ry0 >= hu {
									break;
								}
								let mut ry1 = ry0;
								while ry1 < hu {
									let cw = ry1 >> 6;
									let cb = ry1 & 63;
									let run = (!(rows[cw] >> cb)).trailing_zeros() as usize;
									let step = run.min(64 - cb);
									ry1 = (ry1 + step).min(hu);
									if cb + step < 64 {
										break;
									}
								}
								if ry1 - ry0 <= 16 {
									for row in ry0..ry1 {
										me.span(ram, row, 0, &mut out[row * wu..(row + 1) * wu]);
									}
								} else {
									crate::raster::rows(out, wu, ry0, ry1, |row, line| me.span(ram, row, 0, line));
								}
								y = ry1;
							}
							handled_partial = true;
						}
						FrameKind::Text(t)
							if self.render_cache[idx].text_hashes_valid
								&& t.rows <= VGA_MAX_TEXT_ROWS
								&& t.vram_base + 0x8000 <= ram.len() =>
						{
							let mut dirty_mask = 0u64;
							let row_bytes = t.cols * 2;
							let cells = &ram[t.vram_base..t.vram_base + 0x8000];
							let blink_flip = t.blink_enabled && t.blink_on != self.render_cache[idx].prev_blink_on;
							let mut new_hashes = self.render_cache[idx].text_row_hashes;
							for r in 0..t.rows {
								let off = ((t.start + r * t.cols) * 2) & 0x7FFF;
								let h_row = if off + row_bytes <= 0x8000 {
									crate::svga::hash_bytes(0xCBF2_9CE4_8422_2325, &cells[off..off + row_bytes])
								} else {
									dirty_mask |= 1u64 << r;
									0
								};
								if h_row != new_hashes[r] {
									new_hashes[r] = h_row;
									dirty_mask |= 1u64 << r;
								} else if blink_flip && off + row_bytes <= 0x8000 {
									let slice = &cells[off..off + row_bytes];
									if slice.chunks_exact(2).any(|c| c[1] & 0x80 != 0) {
										dirty_mask |= 1u64 << r;
									}
								}
							}
							let prev_cur = self.render_cache[idx].prev_cur_cell;
							if prev_cur != t.cur_cell {
								if prev_cur != usize::MAX && t.cols > 0 {
									let pr = prev_cur / t.cols;
									if pr < t.rows {
										dirty_mask |= 1u64 << pr;
									}
								}
								if t.cur_cell != usize::MAX && t.cols > 0 {
									let cr = t.cur_cell / t.cols;
									if cr < t.rows {
										dirty_mask |= 1u64 << cr;
									}
								}
							}
							let me = &*self;
							let mut mask = dirty_mask;
							while mask != 0 {
								let r = mask.trailing_zeros() as usize;
								mask &= mask - 1;
								let py0 = r * t.chh;
								let py1 = ((r + 1) * t.chh).min(hu);
								for py in py0..py1 {
									me.text_span(ram, t, py, 0, &mut out[py * wu..(py + 1) * wu]);
								}
							}
							self.render_cache[idx].text_row_hashes = new_hashes;
							self.render_cache[idx].prev_cur_cell = t.cur_cell;
							self.render_cache[idx].prev_blink_on = t.blink_on;
							handled_partial = true;
						}
						_ => {}
					}
					if handled_partial {
						self.render_cache[idx].s0 = out[0];
						self.render_cache[idx].s_mid = out[n / 2];
						self.render_cache[idx].s_last = out[n - 1];
						if idx == 1 {
							self.render_cache.swap(0, 1);
						}
						return (w, h);
					}
				}
			}
		}
		size_frame(out, n);
		let me = &*self;
		if let FrameKind::Text(t) = &me.frame {
			let wu = w as usize;
			for y in 0..h as usize {
				me.text_span(ram, t, y, 0, &mut out[y * wu..(y + 1) * wu]);
			}
		} else {
			crate::raster::rows(out, w as usize, 0, h as usize, |y, line| me.span(ram, y, 0, line));
		}
		if n > 0 {
			self.planar_cache_hi = 0;
			let mut slot = VgaRenderCacheSlot {
				valid: true,
				ptr: out.as_ptr() as usize,
				cap: out.capacity(),
				w,
				h,
				mode: self.mode,
				s0: out[0],
				s_mid: out[n / 2],
				s_last: out[n - 1],
				dirty_all: false,
				planar_dirty_rows: [0u64; VGA_DIRTY_ROW_WORDS],
				prev_cur_cell: usize::MAX,
				prev_blink_on: false,
				text_row_hashes: [0u64; VGA_MAX_TEXT_ROWS],
				text_hashes_valid: false,
			};
			if let FrameKind::Text(t) = &self.frame {
				slot.prev_cur_cell = t.cur_cell;
				slot.prev_blink_on = t.blink_on;
				if t.rows <= VGA_MAX_TEXT_ROWS && t.vram_base + 0x8000 <= ram.len() {
					let cells = &ram[t.vram_base..t.vram_base + 0x8000];
					let row_bytes = t.cols * 2;
					let mut ok = true;
					for r in 0..t.rows {
						let off = ((t.start + r * t.cols) * 2) & 0x7FFF;
						if off + row_bytes <= 0x8000 {
							slot.text_row_hashes[r] = crate::svga::hash_bytes(0xCBF2_9CE4_8422_2325, &cells[off..off + row_bytes]);
						} else {
							ok = false;
							break;
						}
					}
					slot.text_hashes_valid = ok;
				}
			}
			if self.render_cache[0].valid && self.render_cache[0].ptr != slot.ptr {
				self.render_cache[1] = self.render_cache[0];
			}
			self.render_cache[0] = slot;
		}
		(w, h)
	}

	/// Converts the rectangle (x, y, w, h) of the frame fixed by the last prepare() into
	/// `out` (w pixels per row), without touching device state. The browser display calls
	/// this per dirty tile, so no full frame is ever built.
	pub fn render_rect(&self, ram: &[u8], x: u32, y: u32, w: u32, h: u32, out: &mut [u32]) {
		let wu = w as usize;
		let hu = h as usize;
		if wu == 0 || hu == 0 {
			return;
		}
		let x0 = x as usize;
		let y0 = y as usize;
		match &self.frame {
			FrameKind::Black => {
				let n = (hu * wu).min(out.len());
				out[..n].fill(OPAQUE_BLACK);
			}
			FrameKind::Text(t) => {
				for r in 0..hu {
					self.text_span(ram, t, y0 + r, x0, &mut out[r * wu..(r + 1) * wu]);
				}
			}
			_ => {
				for r in 0..hu {
					self.span(ram, y0 + r, x0, &mut out[r * wu..(r + 1) * wu]);
				}
			}
		}
	}

	/// Latches everything one frame draws from (vga.ts renderFrame up to its pixel loops):
	/// the BDA sync, blink counter, cursor mirroring, frame size and palettes. Returns the
	/// frame size; span() and render_rect() then convert any part of it.
	pub fn prepare(&mut self, ram: &[u8], now_ms: f64) -> (u32, u32) {
		// Invalidate render_cache whenever prepare() runs directly (e.g. from Display::present)
		// so a subsequent render() with the same buffer pointer and dimensions cannot return stale pixels.
		self.invalidate_render_cache();
		self.prepare_inner(ram, now_ms)
	}

	fn prepare_inner(&mut self, ram: &[u8], now_ms: f64) -> (u32, u32) {
		self.sync_bda(ram);
		self.blink_tick += 1;
		self.dirty = false;
		self.refresh_dac32();

		if self.attr_palette_updating {
			if self.attr_hold_frames < MAX_ATTR_HOLD_FRAMES {
				self.attr_hold_frames += 1;
			} else {
				// Guest left PAS == 0 across several frames; commit so palette updates are not lost.
				self.committed_attr_palette = self.attr_palette;
				self.attr_palette_updating = false;
				self.attr_hold_frames = 0;
				self.mark_full_dirty();
			}
		}

		// Sequencer clocking mode bit 5 (screen off) or DAC mask == 0 in graphics modes blanks
		// output. Hold the last valid committed frame briefly so 1-frame blanking during Windows
		// 2000/9x palette reprogramming or mode transitions does not flash black. Never hold a
		// frame whose kind does not match the active mode (for example text vs planar).
		let frame_mode_matches = match &self.frame {
			FrameKind::Text(_) => self.is_text_mode(),
			FrameKind::Planar { .. } => self.is_planar_mode(),
			FrameKind::Chain4(_) => self.mode == 0x13 && !self.is_unchained256(),
			FrameKind::ModeX(_) => self.mode == 0x13 && self.is_unchained256(),
			FrameKind::Cga2 { .. } => self.mode == 0x06,
			FrameKind::Cga4 { .. } => self.mode == 0x04 || self.mode == 0x05,
			FrameKind::Black => false,
		};
		let screen_off = self.seq_regs[1] & 0x20 != 0;
		let dac_blanked = self.dac_mask == 0 && !self.is_text_mode();
		if screen_off || dac_blanked {
			if frame_mode_matches && self.blank_hold_frames < MAX_BLANK_HOLD_FRAMES {
				self.blank_hold_frames += 1;
				return (self.width, self.height);
			}
			self.blank_hold_frames = MAX_BLANK_HOLD_FRAMES;
			if self.is_text_mode() {
				self.sync_text_dimensions();
			}
			if !matches!(self.frame, FrameKind::Black) {
				self.mark_full_dirty();
			}
			self.frame = FrameKind::Black;
			return (self.width, self.height);
		}
		if matches!(self.frame, FrameKind::Black) {
			self.mark_full_dirty();
		}
		self.blank_hold_frames = 0;
		if self.mode == 0x13 {
			return self.prepare_mode13();
		}
		if self.is_text_mode() {
			return self.prepare_text(ram, now_ms);
		}
		// the CGA renderers draw fixed 200-line frames; a snapshot with other dimensions for
		// these modes would otherwise index past the frame
		match self.mode {
			0x04 | 0x05 => (self.width, self.height) = (320, 200),
			0x06 => (self.width, self.height) = (640, 200),
			_ => {}
		}
		self.frame = match self.mode {
			0x06 => {
				// 640x200 two colors: black background, foreground from 0x3D9 bits 0..3
				FrameKind::Cga2 { fg: EGA_PALETTE_16_U32[(self.cga_background & 0x0F) as usize], bg: EGA_PALETTE_16_U32[0] }
			}
			0x04 | 0x05 => {
				// 320x200 four colors from 0x3D9: background, intensity (bit 4), palette (bit 5)
				let hi = if self.cga_intensity != 0 { 8 } else { 0 };
				let pal = if self.mode == 0x05 {
					[self.cga_background, 3 | hi, 4 | hi, 7 | hi]
				} else if self.cga_palette == 1 {
					[self.cga_background, 3 | hi, 5 | hi, 7 | hi]
				} else {
					[self.cga_background, 2 | hi, 4 | hi, 6 | hi]
				};
				FrameKind::Cga4 { colors: pal.map(|c| EGA_PALETTE_16_U32[(c & 0x0F) as usize]) }
			}
			_ if self.is_planar_mode() => {
				// EGA/VGA 16-color planar (0Dh/0Eh/10h/12h)
				if self.is_register_planar_graphics() && self.width == 720 && self.height == 400 {
					self.width = 640;
					self.height = 480;
				}
				let stride = self.width as usize >> 3;
				FrameKind::Planar {
					pal16: self.pal16(),
					stride,
					row_stride: if self.crtc_regs[0x13] > 0 { self.crtc_regs[0x13] as usize * 2 } else { stride },
					start: self.start_addr() as usize,
					split_row: self.split_row() as usize,
					pel_pan: (self.attr_regs[0x13] & 0x07) as u32,
					ppm: self.attr_regs[0x10] & 0x20 != 0,
				}
			}
			_ => FrameKind::Black,
		};
		(self.width, self.height)
	}

	fn prepare_mode13(&mut self) -> (u32, u32) {
		self.refresh_dac32();
		let p = Mode13 {
			mask: self.dac_mask,
			start: self.start_addr() as usize,
			split_row: self.split_row() as usize,
			pel_pan: ((self.attr_regs[0x13] & 0x07) >> 1) as usize,
			ppm: self.attr_regs[0x10] & 0x20 != 0,
			row_stride: 0,
		};
		if self.is_unchained256() {
			// mode X: unchained 256-color planar (320x200, 320x240, 320x400, 320x480)
			let v_disp_end = (self.crtc_regs[0x12] as u32 | ((self.crtc_regs[0x07] as u32 & 0x02) << 7) | ((self.crtc_regs[0x07] as u32 & 0x40) << 3)) + 1;
			let computed_h = v_disp_end / self.scan_div();
			let target_h = if (100..=600).contains(&computed_h) {
				computed_h
			} else if self.crtc_regs[0x09] & 0x1F == 0 {
				400
			} else {
				200
			};
			let row_stride = if self.crtc_regs[0x13] > 0 { self.crtc_regs[0x13] as usize * 2 } else { 80 };
			self.width = 320;
			self.height = target_h;
			self.frame = FrameKind::ModeX(Mode13 { row_stride, ..p });
			return (320, target_h);
		}
		// 320x200 chained (chain-4): pixels are bytes of RAM at 0xA0000
		let row_stride = if self.crtc_regs[0x13] > 0 { self.crtc_regs[0x13] as usize * 8 } else { 320 };
		self.width = 320;
		self.height = 200;
		self.frame = FrameKind::Chain4(Mode13 { row_stride, start: p.start * 4, ..p });
		(320, 200)
	}

	fn prepare_text(&mut self, ram: &[u8], now_ms: f64) -> (u32, u32) {
		let (cols, rows, cw, chh) = self.sync_text_dimensions();
		let pal16 = self.pal16();

		let page = (ram[BDA_ACTIVE_PAGE] & 7) as usize;
		let bda_col = ram[BDA_CURSOR_POS + page * 2];
		let bda_row = ram[BDA_CURSOR_POS + page * 2 + 1];
		let bda_end = ram[BDA_CURSOR_SHAPE];
		let bda_start = ram[BDA_CURSOR_SHAPE + 1];

		// the BIOS moves the cursor by writing the BDA; mirror a BDA change into the CRTC
		if bda_col != self.last_bda_cursor_col || bda_row != self.last_bda_cursor_row {
			self.last_bda_cursor_col = bda_col;
			self.last_bda_cursor_row = bda_row;
			let pos = (bda_row as u32 * cols + bda_col as u32) & 0xFFFF;
			self.crtc_regs[0x0E] = (pos >> 8) as u8;
			self.crtc_regs[0x0F] = pos as u8;
		}
		if bda_start != self.last_bda_cursor_start || bda_end != self.last_bda_cursor_end {
			self.last_bda_cursor_start = bda_start;
			self.last_bda_cursor_end = bda_end;
			let hidden = bda_start & 0x20;
			let mut s = bda_start & 0x1F;
			let mut e = bda_end & 0x1F;
			// CGA-style shapes in 0..7 scale to the 16-line cell
			if chh == 16 && s <= 7 && e <= 7 && (s > 0 || e > 0) {
				s = (s * 2).min(15);
				e = (e * 2 + 1).min(15);
			}
			self.crtc_regs[0x0A] = hidden | (s & 0x1F);
			self.crtc_regs[0x0B] = e & 0x1F;
		}

		let start = self.start_addr() as usize;
		let cur_pos = (((self.crtc_regs[0x0E] as u32) << 8) | self.crtc_regs[0x0F] as u32) as i64;
		let cur_hidden = self.crtc_regs[0x0A] & 0x20 != 0;
		let cur_start = (self.crtc_regs[0x0A] & 0x1F) as usize;
		let cur_end = (self.crtc_regs[0x0B] & 0x1F) as usize;
		let blink_on = ((now_ms / CURSOR_BLINK_HALF_PERIOD_MS).floor() as i64) & 1 == 0;
		let total = (cols * rows) as i64;
		let cur_cell = cur_pos - start as i64;
		let cur_visible = !cur_hidden && blink_on && cur_start <= cur_end && cur_cell >= 0 && cur_cell < total;

		let seq3 = self.seq_regs[3] as usize;
		let slot_b = ((seq3 & 0x03) << 1) | ((seq3 & 0x10) >> 4);
		let slot_a = ((seq3 & 0x0C) >> 1) | ((seq3 & 0x20) >> 5);
		self.frame = FrameKind::Text(TextFrame {
			cols: cols as usize,
			rows: rows as usize,
			cw: cw as usize,
			chh: chh as usize,
			pal16,
			start,
			cur_cell: if cur_visible { cur_cell as usize } else { usize::MAX },
			cur_start,
			cur_end,
			lge: self.attr_regs[0x10] & 0x04 != 0,
			blink_enabled: self.attr_regs[0x10] & 0x08 != 0,
			blink_on,
			vram_base: if self.mode == 0x07 || (self.gc_regs[6] >> 2) & 3 == 2 { 0xB0000 } else { 0xB8000 },
			use_plane2: self.custom_font_loaded,
			map_base_a: (slot_a & 3) * 0x4000 + if slot_a & 4 != 0 { 0x2000 } else { 0 },
			map_base_b: (slot_b & 3) * 0x4000 + if slot_b & 4 != 0 { 0x2000 } else { 0 },
		});
		self.last_text_vram_hash = self.text_vram_hash(ram);
		self.last_text_vram_hash_valid = true;
		(self.width, self.height)
	}

	/// Pixels x0.. of scanline y of the prepared frame into `out` (out.len() pixels). Pixels
	/// outside what the mode draws are black.
	pub fn span(&self, ram: &[u8], y: usize, x0: usize, out: &mut [u32]) {
		match &self.frame {
			FrameKind::Black => out.fill(OPAQUE_BLACK),
			FrameKind::Chain4(p) => {
				let vram = &ram[0xA0000..0xB0000];
				let in_split = y >= p.split_row;
				let row_base = if in_split { (y - p.split_row) * p.row_stride } else { p.start + y * p.row_stride };
				let pan = if in_split && p.ppm { 0 } else { p.pel_pan };
				let dac32 = &self.cached_dac32;
				for (i, px) in out.iter_mut().enumerate() {
					*px = dac32[(vram[(row_base + x0 + i + pan) & 0xFFFF] & p.mask) as usize];
				}
			}
			FrameKind::ModeX(p) => {
				let in_split = y >= p.split_row;
				let row_base = if in_split { (y - p.split_row) * p.row_stride } else { p.start + y * p.row_stride };
				let pan = if in_split && p.ppm { 0 } else { p.pel_pan };
				let dac32 = &self.cached_dac32;
				for (i, px) in out.iter_mut().enumerate() {
					let sx = x0 + i + pan;
					let off = (row_base + (sx >> 2)) & 0xFFFF;
					*px = dac32[(self.planes[sx & 3][off] & p.mask) as usize];
				}
			}
			FrameKind::Cga2 { fg, bg } => {
				let row = 0xB8000 + if y & 1 != 0 { 0x2000 } else { 0 } + (y >> 1) * 80;
				for (i, px) in out.iter_mut().enumerate() {
					let x = x0 + i;
					*px = if x >= 640 || y >= 200 {
						OPAQUE_BLACK
					} else if ram[row + (x >> 3)] & (0x80 >> (x & 7)) != 0 {
						*fg
					} else {
						*bg
					};
				}
			}
			FrameKind::Cga4 { colors } => {
				let row = 0xB8000 + if y & 1 != 0 { 0x2000 } else { 0 } + (y >> 1) * 80;
				for (i, px) in out.iter_mut().enumerate() {
					let x = x0 + i;
					*px = if x >= 320 || y >= 200 { OPAQUE_BLACK } else { colors[((ram[row + (x >> 2)] >> (6 - 2 * (x & 3))) & 3) as usize] };
				}
			}
			FrameKind::Planar { pal16, stride, row_stride, start, split_row, pel_pan, ppm } => {
				let in_split = y >= *split_row;
				let row_off = (if in_split { (y - split_row) * row_stride } else { start + y * row_stride }) & 0xFFFF;
				let pan = if in_split && *ppm { 0 } else { *pel_pan };
				let [p0, p1, p2, p3] = &self.planes;
				let end = x0 + out.len();
				if pan == 0 && (x0 & 7) == 0 && (out.len() & 7) == 0 {
					let bx0 = x0 >> 3;
					let bx_end = end >> 3;
					if bx_end <= *stride && row_off + bx_end <= 0x10000 {
						let s0 = &p0[row_off + bx0..row_off + bx_end];
						let s1 = &p1[row_off + bx0..row_off + bx_end];
						let s2 = &p2[row_off + bx0..row_off + bx_end];
						let s3 = &p3[row_off + bx0..row_off + bx_end];
						for (k, dst) in out.chunks_exact_mut(8).enumerate() {
							let b0 = s0[k];
							let b1 = s1[k];
							let b2 = s2[k];
							let b3 = s3[k];
							// Fast path for uniform 8-pixel runs (each plane byte is 0x00 or 0xFF).
							if ((b0.wrapping_add(1) | b1.wrapping_add(1) | b2.wrapping_add(1) | b3.wrapping_add(1)) & 0xFE) == 0 {
								let c = ((b0 & 1) | (b1 & 2) | (b2 & 4) | (b3 & 8)) as usize;
								dst.fill(pal16[c]);
								continue;
							}
							let packed = PLANAR_NIBBLE_LUT[b0 as usize]
								| (PLANAR_NIBBLE_LUT[b1 as usize] << 1)
								| (PLANAR_NIBBLE_LUT[b2 as usize] << 2)
								| (PLANAR_NIBBLE_LUT[b3 as usize] << 3);
							dst[0] = pal16[(packed & 0x0F) as usize];
							dst[1] = pal16[((packed >> 4) & 0x0F) as usize];
							dst[2] = pal16[((packed >> 8) & 0x0F) as usize];
							dst[3] = pal16[((packed >> 12) & 0x0F) as usize];
							dst[4] = pal16[((packed >> 16) & 0x0F) as usize];
							dst[5] = pal16[((packed >> 20) & 0x0F) as usize];
							dst[6] = pal16[((packed >> 24) & 0x0F) as usize];
							dst[7] = pal16[(packed >> 28) as usize];
						}
						return;
					}
				}
				let mut x = x0;
				let mut o = 0;
				while x < end {
					let bx = x >> 3;
					if bx >= *stride {
						out[o..].fill(OPAQUE_BLACK);
						break;
					}
					let o0 = (row_off + bx) & 0xFFFF;
					let (b0, b1, b2, b3) = if pan == 0 {
						(p0[o0], p1[o0], p2[o0], p3[o0])
					} else {
						// a pel pan shifts in the high bits of the next byte
						let o1 = (row_off + bx + 1) & 0xFFFF;
						let sh = |p: &Vec<u8>| ((p[o0] as u32) << pan | (p[o1] as u32) >> (8 - pan)) as u8;
						(sh(p0), sh(p1), sh(p2), sh(p3))
					};
					let last = 8.min(end - bx * 8);
					let packed = PLANAR_NIBBLE_LUT[b0 as usize]
						| (PLANAR_NIBBLE_LUT[b1 as usize] << 1)
						| (PLANAR_NIBBLE_LUT[b2 as usize] << 2)
						| (PLANAR_NIBBLE_LUT[b3 as usize] << 3);
					if (x & 7) == 0 && last == 8 {
						let dst = &mut out[o..o + 8];
						dst[0] = pal16[(packed & 0x0F) as usize];
						dst[1] = pal16[((packed >> 4) & 0x0F) as usize];
						dst[2] = pal16[((packed >> 8) & 0x0F) as usize];
						dst[3] = pal16[((packed >> 12) & 0x0F) as usize];
						dst[4] = pal16[((packed >> 16) & 0x0F) as usize];
						dst[5] = pal16[((packed >> 20) & 0x0F) as usize];
						dst[6] = pal16[((packed >> 24) & 0x0F) as usize];
						dst[7] = pal16[(packed >> 28) as usize];
						o += 8;
					} else {
						for i in (x & 7)..last {
							out[o] = pal16[((packed >> (i * 4)) & 0x0F) as usize];
							o += 1;
						}
					}
					x = bx * 8 + last;
				}
			}
			FrameKind::Text(t) => self.text_span(ram, t, y, x0, out),
		}
	}

	fn text_span(&self, ram: &[u8], t: &TextFrame, y: usize, x0: usize, out: &mut [u32]) {
		let row = y / t.chh;
		let gy = y % t.chh;
		if row >= t.rows {
			out.fill(OPAQUE_BLACK);
			return;
		}
		let cells = &ram[t.vram_base..t.vram_base + 0x8000];
		let font: &[u8] = if t.chh == 16 { &FONT_8X16 } else { &FONT_8X8 };
		let font_shift = if t.chh == 16 { 4 } else { 3 };
		let end = x0 + out.len();
		let mut x = x0;
		let mut o = 0;
		let mut col = x0 / t.cw;
		let mut col_x = col * t.cw;
		while x < end {
			if col >= t.cols {
				out[o..].fill(OPAQUE_BLACK);
				break;
			}
			let cell = row * t.cols + col;
			let ca = ((t.start + cell) * 2) & 0x7FFF;
			let ch = cells[ca] as usize;
			let attr = cells[ca + 1];
			let blinks = t.blink_enabled && attr & 0x80 != 0;
			let fg = t.pal16[(attr & 0x0F) as usize];
			let bg = t.pal16[(if t.blink_enabled { (attr >> 4) & 0x07 } else { attr >> 4 }) as usize];
			let gfg = if blinks && !t.blink_on { bg } else { fg };
			let cursor = cell == t.cur_cell && gy >= t.cur_start && gy <= t.cur_end;
			let dup9 = t.cw == 9 && t.lge && (0xC0..=0xDF).contains(&ch);
			let last = t.cw.min(end - col_x);
			if x == col_x && last == t.cw {
				if cursor {
					out[o..o + t.cw].fill(fg);
				} else {
					let bits = if t.use_plane2 {
						let glyph = (if attr & 0x08 != 0 { t.map_base_a } else { t.map_base_b }) + (ch << 5);
						self.planes[2][(glyph + gy) & 0xFFFF]
					} else {
						font[(ch << font_shift) + gy]
					};
					if bits == 0 {
						out[o..o + t.cw].fill(bg);
					} else {
						out[o] = if bits & 0x80 != 0 { gfg } else { bg };
						out[o + 1] = if bits & 0x40 != 0 { gfg } else { bg };
						out[o + 2] = if bits & 0x20 != 0 { gfg } else { bg };
						out[o + 3] = if bits & 0x10 != 0 { gfg } else { bg };
						out[o + 4] = if bits & 0x08 != 0 { gfg } else { bg };
						out[o + 5] = if bits & 0x04 != 0 { gfg } else { bg };
						out[o + 6] = if bits & 0x02 != 0 { gfg } else { bg };
						out[o + 7] = if bits & 0x01 != 0 { gfg } else { bg };
						if t.cw == 9 {
							out[o + 8] = if dup9 && bits & 1 != 0 { gfg } else { bg };
						}
					}
				}
				o += t.cw;
			} else {
				let bits = if t.use_plane2 {
					let glyph = (if attr & 0x08 != 0 { t.map_base_a } else { t.map_base_b }) + (ch << 5);
					self.planes[2][(glyph + gy) & 0xFFFF]
				} else {
					font[(ch << font_shift) + gy]
				};
				for p in (x - col_x)..last {
					out[o] = if cursor {
						fg
					} else if p < 8 {
						if bits & (0x80 >> p) != 0 { gfg } else { bg }
					} else if dup9 && bits & 1 != 0 {
						gfg
					} else {
						bg
					};
					o += 1;
				}
			}
			x = col_x + last;
			col += 1;
			col_x += t.cw;
		}
	}

	/// Restores `meta.vga` (the DAC is base64 in the JSON).
	pub fn import_state(&mut self, v: &Value) {
		self.mode = num(v, "mode") as u8;
		self.width = num(v, "width") as u32;
		self.height = num(v, "height") as u32;
		self.text_cols = num(v, "textCols") as u32;
		self.text_rows = num(v, "textRows") as u32;
		self.dynamic_text_rows = None;
		let latch = bytes(v, "latch");
		copy_regs(&mut self.latch, &latch);
		let dac = b64(&v["dac"]);
		let n = dac.len().min(self.dac.len());
		self.dac[..n].copy_from_slice(&dac[..n]);
		self.dac_write_index = num(v, "dacWriteIndex") as u8;
		self.dac_write_comp = (num(v, "dacWriteComp") % 3) as u8;
		self.dac_read_index = num(v, "dacReadIndex") as u8;
		self.dac_read_comp = (num(v, "dacReadComp") % 3) as u8;
		self.dac_mask = num(v, "dacMask") as u8;
		self.misc_output = num(v, "miscOutput") as u8;
		self.seq_index = num(v, "seqIndex") as u8;
		copy_regs(&mut self.seq_regs, &bytes(v, "seqRegs"));
		self.gc_index = num(v, "gcIndex") as u8;
		copy_regs(&mut self.gc_regs, &bytes(v, "gcRegs"));
		self.crtc_index = num(v, "crtcIndex") as u8;
		copy_regs(&mut self.crtc_regs, &bytes(v, "crtcRegs"));
		let s3_crtc = bytes(v, "s3Crtc");
		if s3_crtc.is_empty() {
			self.s3_crtc.fill(0);
			self.s3_crtc[0x30] = 0xE1;
			self.s3_crtc[0x59] = (crate::svga::LFB_BASE_DEFAULT >> 24) as u8;
			self.s3_crtc[0x5A] = ((crate::svga::LFB_BASE_DEFAULT >> 16) & 0xFF) as u8;
		} else {
			copy_regs(&mut self.s3_crtc, &s3_crtc);
		}
		copy_regs(&mut self.s3_seq, &bytes(v, "s3Seq"));
		self.attr_index = num(v, "attrIndex") as u8;
		self.attr_flip_flop = flag(v, "attrFlipFlop");
		copy_regs(&mut self.attr_palette, &bytes(v, "attrPalette"));
		self.committed_attr_palette = self.attr_palette;
		self.attr_palette_updating = false;
		self.attr_hold_frames = 0;
		self.blank_hold_frames = 0;
		let wi = self.dac_write_index as usize * 3;
		self.dac_pending = [self.dac[wi], self.dac[wi + 1]];
		copy_regs(&mut self.attr_regs, &bytes(v, "attrRegs"));
		self.cga_palette = num(v, "cgaPalette") as u8;
		self.cga_intensity = num(v, "cgaIntensity") as u8;
		self.cga_background = num(v, "cgaBackground") as u8;
		self.status_toggle = num(v, "statusToggle") as u8 & 3;
		self.blink_tick = num(v, "blinkTick");
		self.dac_dirty = true;
		self.dac32_dirty = true;
		self.dirty = true;
		self.mark_full_dirty();
		self.invalidate_render_cache();
		// vga.ts reads the BDA cursor baseline from the restored RAM here
		self.bda_pos_pending = true;
		self.bda_shape_pending = true;
		if self.is_text_mode() && self.text_rows > 25 && self.text_char_height() > 8 {
			self.dynamic_text_rows = Some(self.text_rows);
		}
	}

	/// The `meta.vga` object of a VDS1 snapshot, as VgaController.exportState writes it.
	pub fn export_state(&self) -> Value {
		json!({
			"mode": self.mode,
			"width": self.width,
			"height": self.height,
			"textCols": self.text_cols,
			"textRows": self.text_rows,
			"latch": self.latch,
			"dac": base64::engine::general_purpose::STANDARD.encode(&self.dac),
			"dacWriteIndex": self.dac_write_index,
			"dacWriteComp": self.dac_write_comp,
			"dacReadIndex": self.dac_read_index,
			"dacReadComp": self.dac_read_comp,
			"dacMask": self.dac_mask,
			"miscOutput": self.misc_output,
			"seqIndex": self.seq_index,
			"seqRegs": self.seq_regs,
			"gcIndex": self.gc_index,
			"gcRegs": self.gc_regs,
			"crtcIndex": self.crtc_index,
			"crtcRegs": self.crtc_regs,
			"s3Crtc": self.s3_crtc.as_slice(),
			"s3Seq": self.s3_seq.as_slice(),
			"attrIndex": self.attr_index,
			"attrFlipFlop": self.attr_flip_flop,
			"attrPalette": self.attr_palette,
			"attrRegs": self.attr_regs,
			"cgaPalette": self.cga_palette,
			"cgaIntensity": self.cga_intensity,
			"cgaBackground": self.cga_background,
			"statusToggle": self.status_toggle,
			"blinkTick": self.blink_tick,
		})
	}
}

fn copy_regs(dst: &mut [u8], src: &[u8]) {
	for (i, d) in dst.iter_mut().enumerate() {
		*d = src.get(i).copied().unwrap_or(0);
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn font_tables_hold_bios_and_generated_glyphs() {
		// 'A' from the BIOS table, a generated single horizontal line and a block element
		assert_eq!(&FONT_8X16[0x41 * 16..0x41 * 16 + 4], &[0x00, 0x00, 0x10, 0x38]);
		assert_eq!(FONT_8X16[0xC4 * 16 + 7], 0xFF);
		assert_eq!(FONT_8X16[0xC4 * 16 + 6], 0x00);
		assert_eq!(FONT_8X16[0xDC * 16 + 8], 0xFF);
		assert_eq!(FONT_8X8[0xB3 * 8], 0x18);
		assert_eq!(FONT_8X8[0xC4 * 8 + 3], 0xFF);
	}

	#[test]
	fn text_frame_renders_in_under_a_millisecond_in_release() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 3);
		for i in 0..4000 {
			ram[0xB8000 + i] = (i as u32).wrapping_mul(0x9E37_79B1).rotate_left(7) as u8;
		}
		let mut out = Vec::new();
		let rounds = 200;
		let t = std::time::Instant::now();
		for r in 0..rounds {
			vga.render(&ram, r as f64 * 100.0, &mut out);
		}
		let per_frame = t.elapsed().as_secs_f64() * 1000.0 / rounds as f64;
		eprintln!("720x400 text frame: {:.3} ms", per_frame);
		assert_eq!(out.len(), 720 * 400);
		if !cfg!(debug_assertions) {
			assert!(per_frame < 1.0, "text frame took {:.3} ms", per_frame);
		}
	}

	#[test]
	fn dac_mid_triplet_write_does_not_mutate_live_palette_until_blue_byte() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x13);
		// Set pixel (0, 0) to palette index 5
		ram[0xA0000] = 5;
		// Seed index 5 with pure blue (0, 0, 63)
		vga.out8(0x3C8, 5);
		vga.out8(0x3C9, 0);
		vga.out8(0x3C9, 0);
		vga.out8(0x3C9, 63);
		vga.dac_dirty = false;
		let mut out = Vec::new();
		vga.render(&ram, 0.0, &mut out);
		assert_eq!(out[0], rgba(0x00, 0x00, 0xFF));

		// Start writing pure red (63, 0, 0) to index 5: write R and G only (mid-triplet)
		vga.out8(0x3C8, 5);
		vga.out8(0x3C9, 63);
		assert!(!vga.dac_dirty, "R write alone must not mark DAC dirty");
		assert_eq!(&vga.dac[15..18], &[0, 0, 63], "R write alone must not mutate live DAC");
		vga.render(&ram, 16.0, &mut out);
		assert_eq!(out[0], rgba(0x00, 0x00, 0xFF), "mid-triplet render must keep previous committed color");

		vga.out8(0x3C9, 32);
		assert!(!vga.dac_dirty, "R+G writes without B must not mark DAC dirty");
		assert_eq!(&vga.dac[15..18], &[0, 0, 63], "R+G writes must not mutate live DAC");
		vga.render(&ram, 32.0, &mut out);
		assert_eq!(out[0], rgba(0x00, 0x00, 0xFF), "mid-triplet render after G must keep previous committed color");

		// 3rd byte (B) commits the entire triplet atomically
		vga.out8(0x3C9, 0);
		assert!(vga.dac_dirty, "3rd byte (B) must mark DAC dirty");
		assert_eq!(&vga.dac[15..18], &[63, 32, 0]);
		vga.render(&ram, 48.0, &mut out);
		assert_eq!(out[0], rgba(dac6_to_8(63), dac6_to_8(32), 0x00));
	}

	#[test]
	fn atc_palette_updates_immediately_matching_ts() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x12);
		// Plot color 1 at (0, 0)
		vga.plot_pixel(&mut ram, 0, 0, 1);
		let mut out = Vec::new();
		vga.render(&ram, 0.0, &mut out);
		let _initial = out[0];

		// Reset flip-flop, write index 1 with PAS == 0, change entry 1 to 0x3F (white)
		let _ = vga.in8(0x3DA);
		vga.out8(0x3C0, 0x01);
		vga.out8(0x3C0, 0x3F);
		vga.render(&ram, 16.0, &mut out);
		assert_eq!(out[0], rgba(0xFF, 0xFF, 0xFF), "ATC palette writes apply immediately to match vga.ts");
	}

	#[test]
	fn sr01_screen_off_holds_last_frame_briefly_then_blanks() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x13);
		ram[0xA0000] = 15; // white
		let mut out = Vec::new();
		vga.render(&ram, 0.0, &mut out);
		assert_eq!(out[0], rgba(0xFF, 0xFF, 0xFF));

		// Set SR01 bit 5 (screen off)
		vga.out8(0x3C4, 0x01);
		vga.out8(0x3C5, 0x21);
		// Brief blanking holds the last valid frame instead of flashing black
		vga.render(&ram, 16.0, &mut out);
		assert_eq!(out[0], rgba(0xFF, 0xFF, 0xFF));
		// Sustained blanking transitions cleanly to black
		for i in 0..MAX_BLANK_HOLD_FRAMES {
			vga.render(&ram, (i as f64 + 2.0) * 16.0, &mut out);
		}
		assert_eq!(out[0], OPAQUE_BLACK);
	}

	#[test]
	fn write_mode1_latch_to_latch_bitblt_preserves_all_planes_and_marks_dirty() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x12);

		// Seed four distinct bit patterns across planes 0..3 at offset 0x0010.
		let src_addr = 0xA0010u32;
		let dst_addr = 0xA0020u32;
		let patterns = [0xAAu8, 0x55u8, 0xF0u8, 0x0Fu8];
		for (p, &pat) in patterns.iter().enumerate() {
			vga.out8(0x3C4, 0x02);
			vga.out8(0x3C5, 1 << p);
			vga.write_mem(&mut ram, src_addr, pat);
		}

		// Configure Write Mode 1 with an arbitrary bit mask, ALU and set/reset; Mode 1 must ignore them.
		vga.out8(0x3CE, 0x00);
		vga.out8(0x3CF, 0x0F);
		vga.out8(0x3CE, 0x01);
		vga.out8(0x3CF, 0x0F);
		vga.out8(0x3CE, 0x03);
		vga.out8(0x3CF, 0x1B);
		vga.out8(0x3CE, 0x08);
		vga.out8(0x3CF, 0x00);
		vga.out8(0x3CE, 0x05);
		vga.out8(0x3CF, 0x01);
		vga.out8(0x3C4, 0x02);
		vga.out8(0x3C5, 0x0F);

		// Read source to load all 4 plane latches, then clear dirty and write destination.
		let _ = vga.read_mem(&ram, src_addr);
		vga.dirty = false;
		vga.write_mem(&mut ram, dst_addr, 0x00);

		assert!(vga.dirty, "Write Mode 1 latch copy must mark VGA dirty");
		for (p, &pat) in patterns.iter().enumerate() {
			assert_eq!(vga.planes[p][0x0020], pat, "plane {p} mismatch after Mode 1 latch copy");
		}

		// Selective Map Mask (planes 0 and 2 only) leaves planes 1 and 3 untouched at dst2.
		let dst2_addr = 0xA0030u32;
		for p in 0..4 {
			vga.planes[p][0x0030] = 0x33;
		}
		vga.out8(0x3C4, 0x02);
		vga.out8(0x3C5, 0x05);
		vga.dirty = false;
		vga.write_mem(&mut ram, dst2_addr, 0xFF);
		assert!(vga.dirty);
		assert_eq!(vga.planes[0][0x0030], patterns[0]);
		assert_eq!(vga.planes[1][0x0030], 0x33);
		assert_eq!(vga.planes[2][0x0030], patterns[2]);
		assert_eq!(vga.planes[3][0x0030], 0x33);
	}

	#[test]
	fn crtc_start_address_and_scroll_regs_invalidate_display_dirty_state() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x12);
		let mut out = Vec::new();
		vga.render(&ram, 0.0, &mut out);
		let _ = vga.take_full_dirty();
		assert!(!vga.dirty);
		assert!(!vga.full_dirty);

		// CRTC Start Address Low (CR0D) scroll by one row (80 bytes in 640x480 planar)
		vga.out8(0x3D4, 0x0D);
		vga.out8(0x3D5, 80);
		assert!(vga.dirty, "CR0D write must mark VGA dirty");
		assert!(vga.take_full_dirty(), "CR0D write must mark full_dirty");

		// CRTC Start Address High (CR0C)
		vga.dirty = false;
		vga.out8(0x3D4, 0x0C);
		vga.out8(0x3D5, 0x01);
		assert!(vga.dirty, "CR0C write must mark VGA dirty");
		assert!(vga.take_full_dirty(), "CR0C write must mark full_dirty");

		// Preset Row Scan (CR08), Offset/Stride (CR13), Line Compare (CR18), Pel Panning (AR13)
		for (reg, val) in [(0x08u8, 0x02u8), (0x13, 0x28), (0x18, 0x80)] {
			vga.dirty = false;
			vga.out8(0x3D4, reg);
			vga.out8(0x3D5, val);
			assert!(vga.dirty, "CR{reg:02X} write must mark VGA dirty");
			assert!(vga.take_full_dirty(), "CR{reg:02X} write must mark full_dirty");
		}
		vga.dirty = false;
		let _ = vga.in8(0x3DA);
		vga.out8(0x3C0, 0x33); // AR13 with PAS=1
		vga.out8(0x3C0, 0x03);
		assert!(vga.dirty, "AR13 write must mark VGA dirty");
		assert!(vga.take_full_dirty(), "AR13 write must mark full_dirty");
	}

	#[test]
	fn planar_nibble_lut_matches_bit_extraction() {
		let samples: [(u8, u8, u8, u8); 4] = [
			(0xAA, 0x55, 0xF0, 0x0F),
			(0xFF, 0x00, 0x00, 0x00),
			(0x80, 0x40, 0x20, 0x10),
			(0x01, 0x02, 0x04, 0x08),
		];
		for (b0, b1, b2, b3) in samples {
			let packed = PLANAR_NIBBLE_LUT[b0 as usize]
				| (PLANAR_NIBBLE_LUT[b1 as usize] << 1)
				| (PLANAR_NIBBLE_LUT[b2 as usize] << 2)
				| (PLANAR_NIBBLE_LUT[b3 as usize] << 3);
			for i in 0..8 {
				let s = 7 - i;
				let expected = ((b0 >> s) & 1) | (((b1 >> s) & 1) << 1) | (((b2 >> s) & 1) << 2) | (((b3 >> s) & 1) << 3);
				let got = ((packed >> (i * 4)) & 0x0F) as u8;
				assert_eq!(got, expected, "mismatch at pixel {i} for ({b0:#x}, {b1:#x}, {b2:#x}, {b3:#x})");
			}
		}
	}

	#[test]
	fn prepare_if_dirty_short_circuits_idle_frames_and_detects_direct_text_writes() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x03);
		assert!(vga.prepare_if_dirty(&ram, 0.0));
		assert!(!vga.prepare_if_dirty(&ram, 16.0), "idle text frame should short-circuit");
		// Direct 0xB8000 write (like BIOS INT 10h AH=09h) must still trigger prepare_if_dirty.
		ram[0xB8000] = b'Z';
		assert!(vga.prepare_if_dirty(&ram, 32.0));
		assert!(!vga.prepare_if_dirty(&ram, 48.0));
		// Blink transition at 533 ms must trigger prepare_if_dirty.
		assert!(vga.prepare_if_dirty(&ram, 600.0));
		assert!(!vga.prepare_if_dirty(&ram, 616.0));
	}

	#[test]
	fn mode12_to_mode03_to_mode12_renders_clean_non_striped_planar_frame() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		let mut out = Vec::new();

		// 1. Enter Mode 0x12 (640x480 planar) and paint distinct horizontal bands across all 4 planes.
		vga.set_mode(&mut ram, 0x12);
		for y in 0..480u32 {
			let color = match y {
				0..=159 => 0x0F,   // bright white (planes 0..3)
				160..=319 => 0x04, // red (plane 2 only, exercises font-load preservation)
				_ => 0x01,         // blue (plane 0)
			};
			for bx in 0..80usize {
				let off = y as usize * 80 + bx;
				for p in 0..4 {
					vga.planes[p][off] = if color & (1 << p) != 0 { 0xFF } else { 0x00 };
				}
			}
		}
		let (w1, h1) = vga.render(&ram, 0.0, &mut out);
		assert_eq!((w1, h1), (640, 480));
		let expected_white = out[0];
		let expected_red = out[200 * 640];
		let expected_blue = out[400 * 640];
		assert_ne!(expected_white, OPAQUE_BLACK);
		assert_ne!(expected_red, OPAQUE_BLACK);
		assert_ne!(expected_blue, OPAQUE_BLACK);

		// 2. Switch to MS-DOS text mode 0x83 (preserve VRAM) and back to Mode 0x92 (preserve VRAM).
		vga.set_mode(&mut ram, 0x83);
		assert_eq!((vga.width, vga.height), (720, 400));
		vga.set_mode(&mut ram, 0x92);
		let (w2, h2) = vga.render(&ram, 16.0, &mut out);
		assert_eq!((w2, h2), (640, 480));
		assert_eq!(vga.crtc_regs[0x09], 0x40, "max_scan_line restored for Mode 0x12");
		assert_eq!(vga.crtc_regs[0x13], 0x28, "offset/pitch restored to 80 bytes/row");
		assert_eq!(vga.crtc_regs[0x17], 0xE3, "mode_control restored without CGA interleaving");
		assert_eq!(vga.seq_regs[4], 0x06, "sequencer memory mode restored to unchained planar");
		assert_eq!(vga.gc_regs[5], 0x00, "GC mode register restored");
		assert_eq!(vga.gc_regs[6], 0x05, "GC misc register restored to A000 graphics");

		// Verify every single scanline matches cleanly (no horizontal striping, blackout, or plane 2 font clobber).
		for y in 0..480usize {
			let expected = match y {
				0..=159 => expected_white,
				160..=319 => expected_red,
				_ => expected_blue,
			};
			assert_eq!(out[y * 640], expected, "scanline {y} left edge mismatch after 0x12->0x83->0x92");
			assert_eq!(out[y * 640 + 320], expected, "scanline {y} center mismatch after 0x12->0x83->0x92");
		}

		// 3. Even if CRTC 0x09 momentarily holds text-mode 0x4F while line_compare is 0x3FF, no split-screen wrap occurs.
		vga.out8(0x3D4, 0x09);
		vga.out8(0x3D5, 0x4F);
		vga.out8(0x3D4, 0x18);
		vga.out8(0x3D5, 0xFF);
		let _ = vga.render(&ram, 32.0, &mut out);
		assert_eq!(out[64 * 640], expected_white, "row 64 must remain in top white band");
		assert_eq!(out[200 * 640], expected_red, "row 200 must not wrap back to row 0");
		assert_eq!(out[400 * 640], expected_blue, "row 400 must remain blue");

		// 4. GC05 write must NOT invalidate full_dirty (write/read mode toggle only),
		// while CRTC 0x17 write must mark dirty + full_dirty.
		vga.dirty = false;
		let _ = vga.take_full_dirty();
		vga.out8(0x3CE, 0x05);
		vga.out8(0x3CF, 0x02);
		assert!(!vga.take_full_dirty(), "GC05 write must not invalidate full_dirty");
		vga.dirty = false;
		vga.out8(0x3D4, 0x17);
		vga.out8(0x3D5, 0xE3);
		assert!(vga.dirty && vga.take_full_dirty(), "CRTC 0x17 write must invalidate full_dirty");
	}

	#[test]
	fn mode_switch_clears_stale_latch_dac_indices_and_render_cache() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		let mut out = Vec::new();

		// Prime Mode 12h with dirty latch, mid-triplet DAC write, and non-zero port indices.
		vga.set_mode(&mut ram, 0x12);
		vga.planes[0][0] = 0xAA;
		let _ = vga.read_mem(&ram, 0xA0000);
		assert_eq!(vga.latch[0], 0xAA);
		vga.out8(0x3C8, 7);
		vga.out8(0x3C9, 63); // mid-triplet R only
		vga.out8(0x3C4, 0x04);
		vga.out8(0x3CE, 0x06);
		vga.out8(0x3D4, 0x13);
		let _ = vga.in8(0x3DA);
		vga.out8(0x3C0, 0x14);
		vga.render(&ram, 0.0, &mut out);
		assert!(vga.render_cache[0].valid);

		// Mode switch must clear stale latch, DAC triplet state, render cache, and mark full_dirty.
		vga.set_mode(&mut ram, 0x03);
		assert_eq!(vga.latch, [0; 4]);
		assert_eq!(vga.dac_write_index, 0);
		assert_eq!(vga.dac_write_comp, 0);
		assert_eq!(vga.dac_read_index, 0);
		assert_eq!(vga.dac_read_comp, 0);
		assert_eq!(vga.dac_state, 0);
		assert!(vga.dirty);
		assert!(vga.take_full_dirty());
		assert!(!vga.render_cache[0].valid);

		// Direct prepare() after a render must invalidate render_cache so a later render() redraws.
		vga.render(&ram, 0.0, &mut out);
		assert!(vga.render_cache[0].valid);
		let _ = vga.prepare(&ram, 16.0);
		assert!(!vga.render_cache[0].valid);

		// Misc output write (0x3C2) must mark full_dirty.
		vga.dirty = false;
		let _ = vga.take_full_dirty();
		vga.out8(0x3C2, 0xE3);
		assert!(vga.dirty && vga.take_full_dirty(), "0x3C2 write must mark full_dirty");
	}

	#[test]
	fn enter_planar_640x480_preserving_regs_routes_a0000_to_planes_and_renders() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x03);
		vga.seq_regs[2] = 0x0F;
		vga.gc_regs[5] = 0x00;
		vga.gc_regs[8] = 0xFF;
		vga.enter_planar_640x480_preserving_regs();
		assert_eq!(vga.mode, 0x12);
		assert_eq!((vga.width, vga.height), (640, 480));
		assert_eq!(vga.seq_regs[2], 0x0F);
		assert_eq!(vga.gc_regs[5], 0x00);
		assert_eq!(vga.gc_regs[8], 0xFF);
		assert_eq!(vga.gc_regs[6], PRESET_PLANAR_640X480.gc[6]);
		vga.write_mem_slice(&mut ram, 0xA0000, &[0xFF; 8]);
		assert_eq!(ram[0xA0000], 0, "0xA0000 write must go to planes, not plain RAM");
		assert_eq!(vga.planes[0][0], 0xFF);
		let mut out = Vec::new();
		assert_eq!(vga.render(&ram, 0.0, &mut out), (640, 480));
		assert!(out[..64].iter().any(|&px| (px & 0x00FF_FFFF) != 0), "rendered planar frame should contain non-black pixels");
	}

	#[test]
	fn planar_dirty_rows_skip_untouched_rows_on_partial_write() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x10); // 640x350 planar
		let mut out = Vec::new();
		assert_eq!(vga.render(&ram, 0.0, &mut out), (640, 350));
		// Sentinel on row 100 col 1 (away from s_mid) proves untouched rows stay skipped.
		let sentinel_idx = 100 * 640 + 1;
		let sentinel = 0xFF55_AA33;
		out[sentinel_idx] = sentinel;

		// Write only row 5 (offset 5 * 80 = 400) via planar register write.
		vga.out8(0x3C4, 0x02);
		vga.out8(0x3C5, 0x01); // plane 0
		vga.out8(0x3CE, 0x05);
		vga.out8(0x3CF, 0x00); // write mode 0
		vga.out8(0x3CE, 0x08);
		vga.out8(0x3CF, 0xFF);
		vga.write_mem(&mut ram, 0xA0000 + 5 * 80, 0xFF);

		vga.render(&ram, 16.0, &mut out);
		assert_ne!(out[5 * 640], OPAQUE_BLACK, "dirty planar row 5 must redraw");
		assert_eq!(out[sentinel_idx], sentinel, "untouched planar row 100 must not be re-rasterized");

		// Re-writing the exact same byte must not mark dirty.
		vga.dirty = false;
		vga.write_mem(&mut ram, 0xA0000 + 5 * 80, 0xFF);
		assert!(!vga.dirty);
	}

	#[test]
	fn text_dirty_rows_skip_untouched_rows_on_cursor_blink_and_cell_write() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x03);
		ram[0xB8000] = b'A';
		ram[0xB8001] = 0x07;
		let mut out = Vec::new();
		assert_eq!(vga.render(&ram, 0.0, &mut out), (720, 400));

		// Sentinel on text row 10 (pixel row 160 col 1, away from s_mid).
		let sentinel_idx = 160 * 720 + 1;
		let sentinel = 0xFF12_3456;
		out[sentinel_idx] = sentinel;

		// Write only text row 0 and trigger a cursor blink phase change.
		ram[0xB8000] = b'B';
		vga.render(&ram, 600.0, &mut out);
		assert_eq!(out[sentinel_idx], sentinel, "untouched text row 10 must not be re-rasterized");
	}

	#[test]
	fn dac_noop_write_and_overscan_do_not_mark_dirty() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x13);
		let mut out = Vec::new();
		vga.render(&ram, 0.0, &mut out);
		let _ = vga.take_full_dirty();
		vga.dac_dirty = false;
		vga.dirty = false;

		// Re-write the exact existing RGB triplet for index 0.
		let [r, g, b] = [vga.dac[0], vga.dac[1], vga.dac[2]];
		vga.out8(0x3C8, 0);
		vga.out8(0x3C9, r);
		vga.out8(0x3C9, g);
		vga.out8(0x3C9, b);
		assert!(!vga.dac_dirty, "unchanged 0x3C9 triplet must not mark dac_dirty");
		assert!(!vga.dirty, "unchanged 0x3C9 triplet must not mark dirty");
		assert!(!vga.take_full_dirty(), "unchanged 0x3C9 triplet must not mark full_dirty");

		// Overscan is not rendered and must not dirty the frame.
		vga.set_overscan(0x12);
		assert_eq!(vga.get_overscan(), 0x12);
		assert!(!vga.dirty);
		assert!(!vga.take_full_dirty());

		// No-op attr palette write must not dirty the frame.
		let cur = vga.get_attr_palette(1);
		vga.set_attr_palette(1, cur);
		assert!(!vga.dirty);
		assert!(!vga.take_full_dirty());
	}

	#[test]
	fn text_mode_zero_attr_palette_and_zero_dac_mask_remain_readable() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x03);
		ram[0xB8000] = b'X';
		ram[0xB8001] = 0x0F; // bright white on black
		// Simulate Win95 disk-error text state: attr_palette all 0, attr_regs[0x10]=0x41.
		for i in 0..16 {
			vga.set_attr_palette(i, 0);
		}
		vga.attr_regs[0x10] = 0x41;
		vga.out8(0x3C6, 0x00); // zero dac_mask in text mode
		let mut out = Vec::new();
		assert_eq!(vga.render(&ram, 0.0, &mut out), (720, 400));
		assert!(out.iter().any(|&px| px != OPAQUE_BLACK), "text error screen must not render pure black");
	}

	#[test]
	fn text_pixel_size_matches_rendered_9dot_and_8dot_dimensions() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		let mut out = Vec::new();

		// Standard 80x25 9-dot text mode (e.g. win203 exit-to-DOS): 720x400, not 640x400.
		vga.set_mode(&mut ram, 0x03);
		assert_eq!(vga.text_pixel_size(), (720, 400));
		assert_eq!(vga.render(&ram, 0.0, &mut out), (720, 400));

		// Resized 86x33 9-dot text mode (e.g. win203 DOS box at 774x528): 774x528, not 688x528.
		assert_eq!(vga.resize_text_mode(&mut ram, 774, 528), (774, 528));
		assert_eq!((vga.text_cols, vga.text_rows), (86, 33));
		assert_eq!(vga.text_pixel_size(), (774, 528));
		assert_eq!(vga.render(&ram, 0.0, &mut out), (774, 528));

		// 80x50 8-dot text mode (seq1 bit 0 set / 8x8 font): 640x400.
		vga.set_mode(&mut ram, 0x03);
		vga.crtc_regs[0x09] = 7;
		vga.seq_regs[1] |= 0x01;
		assert_eq!(vga.text_pixel_size(), (640, 400));
		assert_eq!(vga.render(&ram, 0.0, &mut out), (640, 400));
	}

	#[test]
	fn s3_mmio_stays_enabled_after_lock_regs_relocked() {
		let mut vga = Vga::new();
		assert!(!vga.is_s3_mmio_enabled());

		// Unlock extended CRTC 0x40..=0x6C and enable LFB/MMIO via CR58.
		vga.out8(0x3D4, 0x39);
		vga.out8(0x3D5, 0xA5);
		vga.out8(0x3D4, 0x58);
		vga.out8(0x3D5, 0x13);
		assert!(vga.is_s3_mmio_enabled());

		// Re-lock CR38/CR39 (as CE 2.0 DDI.dll does after init): active state persists.
		vga.out8(0x3D4, 0x38);
		vga.out8(0x3D5, 0x00);
		vga.out8(0x3D4, 0x39);
		vga.out8(0x3D5, 0x00);
		assert!(vga.is_s3_mmio_enabled());

		// Writes to CR58 remain blocked while CR39 is locked.
		vga.out8(0x3D4, 0x58);
		vga.out8(0x3D5, 0x00);
		assert_eq!(vga.s3_crtc[0x58], 0x13);
		assert!(vga.is_s3_mmio_enabled());
	}

	#[test]
	fn s3_lock_regs_match_trio64_bitmasks() {
		let mut vga = Vga::new();

		// CR38 (REG_LOCK1): 01xx10xx unlocks CR30..=CR3F (0x48 and WinCE 2.0's 0x5A).
		for unlock in [0x48u8, 0x5A] {
			vga.out8(0x3D4, 0x38);
			vga.out8(0x3D5, unlock);
			vga.out8(0x3D4, 0x31);
			vga.out8(0x3D5, unlock ^ 0x03);
			assert_eq!(vga.s3_crtc[0x31], unlock ^ 0x03, "CR38={unlock:#x} must unlock CR31");
		}
		for lock in [0x00u8, 0x80, 0x40, 0xCC] {
			vga.s3_crtc[0x31] = 0x11;
			vga.out8(0x3D4, 0x38);
			vga.out8(0x3D5, lock);
			vga.out8(0x3D4, 0x31);
			vga.out8(0x3D5, 0x99);
			assert_eq!(vga.s3_crtc[0x31], 0x11, "CR38={lock:#x} must keep CR31 locked");
		}

		// CR39 (REG_LOCK2): 101xxxxx (0xA0..=0xBF) unlocks CR40..=CR6C including CR45..=CR4F.
		for unlock in [0xA0u8, 0xA5, 0xBD, 0xBF] {
			vga.out8(0x3D4, 0x39);
			vga.out8(0x3D5, unlock);
			for reg in 0x45u8..=0x4F {
				let val = unlock.wrapping_add(reg);
				vga.out8(0x3D4, reg);
				vga.out8(0x3D5, val);
				assert_eq!(vga.s3_crtc[reg as usize], val, "CR39={unlock:#x} must unlock CR{reg:02X}");
			}
		}
		for lock in [0x00u8, 0x50, 0x9F, 0xC0] {
			vga.s3_crtc[0x45] = 0x11;
			vga.out8(0x3D4, 0x39);
			vga.out8(0x3D5, lock);
			vga.out8(0x3D4, 0x45);
			vga.out8(0x3D5, 0x00);
			assert_eq!(vga.s3_crtc[0x45], 0x11, "CR39={lock:#x} must keep CR45 locked");
		}
	}

	#[test]
	fn s3_regs_export_import_round_trip_and_legacy_defaults() {
		let mut vga = Vga::new();
		vga.s3_crtc[0x30] = 0xE1;
		vga.s3_crtc[0x58] = 0x13;
		vga.s3_crtc[0x59] = 0xE2;
		vga.s3_crtc[0x5A] = 0x00;
		vga.s3_crtc[0x6C] = 0x55;
		vga.s3_seq[0x15] = 0x0A;
		vga.s3_seq[0x1F] = 0x7B;

		let snap = vga.export_state();
		let mut restored = Vga::new();
		restored.import_state(&snap);
		assert_eq!(restored.s3_crtc, vga.s3_crtc);
		assert_eq!(restored.s3_seq, vga.s3_seq);
		assert!(restored.is_s3_mmio_enabled());

		// Older VDS1 snapshots omit s3Crtc and s3Seq; import falls back to defaults.
		let mut legacy = snap.clone();
		if let Some(obj) = legacy.as_object_mut() {
			obj.remove("s3Crtc");
			obj.remove("s3Seq");
		}
		restored.import_state(&legacy);
		assert_eq!(restored.s3_crtc[0x30], 0xE1);
		assert_eq!(restored.s3_crtc[0x58], 0x00);
		assert_eq!(restored.s3_crtc[0x59], (crate::svga::LFB_BASE_DEFAULT >> 24) as u8);
		assert_eq!(restored.s3_crtc[0x5A], ((crate::svga::LFB_BASE_DEFAULT >> 16) & 0xFF) as u8);
		assert_eq!(restored.s3_seq, [0u8; 32]);
		assert!(!restored.is_s3_mmio_enabled());
	}

	#[test]
	fn planar_fast_path_and_dirty_row_range_cache_match_reference() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x12);
		let mut out = Vec::new();
		let (w, h) = vga.render(&ram, 0.0, &mut out);
		assert_eq!((w, h), (640, 480));
		assert!(!vga.render_cache[0].dirty_all);

		// Paint all 16 solid patterns and mixed nibbles across consecutive rows via write_mem
		// to exercise the sequential planar dirty-row cache.
		vga.gc_regs[5] = 0;
		vga.gc_regs[8] = 0xFF;
		vga.gc_regs[1] = 0;
		vga.gc_regs[3] = 0;
		for y in [10usize, 11, 25] {
			for bx in 0..80usize {
				let off = 0xA0000 + (y * 80 + bx) as u32;
				let val = if y == 10 {
					0xFF
				} else if y == 11 {
					(bx as u8).wrapping_mul(37)
				} else {
					0xAA
				};
				vga.seq_regs[2] = if y == 10 {
					(bx as u8) & 0x0F
				} else {
					0x05
				};
				vga.write_mem(&mut ram, off, val);
			}
		}
		assert_eq!(vga.render(&ram, 16.0, &mut out), (640, 480));
		// Row range cache must be cleared after render() drains planar_dirty_rows.
		assert_eq!(vga.planar_cache_hi, 0);

		let mut ref_out = vec![0u32; 640 * 480];
		for y in 0..480usize {
			let row_off = y * 80;
			let FrameKind::Planar { pal16, .. } = &vga.frame else { panic!("expected planar") };
			for bx in 0..80usize {
				let (b0, b1, b2, b3) = (
					vga.planes[0][row_off + bx],
					vga.planes[1][row_off + bx],
					vga.planes[2][row_off + bx],
					vga.planes[3][row_off + bx],
				);
				for bit in 0..8usize {
					let m = 0x80u8 >> bit;
					let c = ((b0 & m != 0) as usize)
						| (((b1 & m != 0) as usize) << 1)
						| (((b2 & m != 0) as usize) << 2)
						| (((b3 & m != 0) as usize) << 3);
					ref_out[y * 640 + bx * 8 + bit] = pal16[c];
				}
			}
		}
		assert_eq!(out, ref_out);
	}

	#[test]
	fn text_span_matches_subspan_and_blank_fill() {
		let mut ram = vec![0u8; 0x110000];
		let mut vga = Vga::new();
		vga.set_mode(&mut ram, 0x03);
		for i in 0..20usize {
			ram[0xB8000 + i * 2] = if i % 2 == 0 { b' ' } else { b'A' + (i as u8 % 26) };
			ram[0xB8000 + i * 2 + 1] = ((i as u8 % 7) << 4) | 0x0E;
		}
		let mut full = Vec::new();
		let (w, h) = vga.render(&ram, 0.0, &mut full);
		assert_eq!((w, h), (720, 400));
		let mut sub = vec![0u32; 123];
		vga.render_rect(&ram, 5, 0, 123, 1, &mut sub);
		assert_eq!(&sub[..], &full[5..128]);
	}
}
