// vibeDOS CGA/EGA/VGA video hardware controller and RGBA framebuffer renderer.

import { getDriverWasm } from './driverWasm';
import {
	BDA_ACTIVE_PAGE,
	BDA_CRTC_PORT,
	BDA_CURSOR_POS,
	BDA_CURSOR_SHAPE,
	BDA_VIDEO_CHAR_HEIGHT,
	BDA_VIDEO_COLS,
	BDA_VIDEO_MODE,
	BDA_VIDEO_PAGE_OFF,
	BDA_VIDEO_PAGE_SIZE,
	BDA_VIDEO_ROWS_MINUS1,
	DosMemory,
	type VideoMemoryDevice,
} from './memory';

export interface VideoFrame {
	width: number;
	height: number;
	mode: number;
	rgba: Uint8ClampedArray;
}

// Standard 16-color EGA/VGA text palette (6-bit DAC values scaled to 8-bit)
const EGA_PALETTE_16: ReadonlyArray<[number, number, number]> = [
	[0x00, 0x00, 0x00], // 0 Black
	[0x00, 0x00, 0xAA], // 1 Blue
	[0x00, 0xAA, 0x00], // 2 Green
	[0x00, 0xAA, 0xAA], // 3 Cyan
	[0xAA, 0x00, 0x00], // 4 Red
	[0xAA, 0x00, 0xAA], // 5 Magenta
	[0xAA, 0x55, 0x00], // 6 Brown
	[0xAA, 0xAA, 0xAA], // 7 Light Gray
	[0x55, 0x55, 0x55], // 8 Dark Gray
	[0x55, 0x55, 0xFF], // 9 Light Blue
	[0x55, 0xFF, 0x55], // 10 Light Green
	[0x55, 0xFF, 0xFF], // 11 Light Cyan
	[0xFF, 0x55, 0x55], // 12 Light Red
	[0xFF, 0x55, 0xFF], // 13 Light Magenta
	[0xFF, 0xFF, 0x55], // 14 Yellow
	[0xFF, 0xFF, 0xFF], // 15 White
];

const EGA_PALETTE_16_U32 = new Uint32Array(
	EGA_PALETTE_16.map(([r, g, b]) => (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0),
);

// Authentic IBM VGA 8x16 BIOS font bitmaps for printable ASCII (0x20..0x7E) and
// common CP437 control symbols. Expanded at module init into a flat 256x16 table
// with full CP437 box-drawing and block-element glyphs (0xB0..0xDF).
const FONT_8X16_GLYPHS: Record<number, readonly number[]> = {
	0x01: [0x00, 0x00, 0x7E, 0x81, 0xA5, 0x81, 0x81, 0xBD, 0x99, 0x81, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x02: [0x00, 0x00, 0x7E, 0xFF, 0xDB, 0xFF, 0xFF, 0xC3, 0xE7, 0xFF, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x07: [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x3C, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x10: [0x00, 0x00, 0x40, 0x60, 0x70, 0x7C, 0x7E, 0x7C, 0x70, 0x60, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x11: [0x00, 0x00, 0x04, 0x0C, 0x1C, 0x7C, 0xFC, 0x7C, 0x1C, 0x0C, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x18: [0x00, 0x00, 0x18, 0x3C, 0x7E, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x19: [0x00, 0x00, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x7E, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x1A: [0x00, 0x00, 0x00, 0x00, 0x18, 0x0C, 0xFE, 0x0C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x1B: [0x00, 0x00, 0x00, 0x00, 0x30, 0x60, 0xFE, 0x60, 0x30, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x1E: [0x00, 0x00, 0x00, 0x00, 0x18, 0x3C, 0x3C, 0x7E, 0x7E, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x1F: [0x00, 0x00, 0x00, 0x00, 0xFF, 0x7E, 0x7E, 0x3C, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x20: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x21: [0x00, 0x00, 0x18, 0x3C, 0x3C, 0x3C, 0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00],
	0x22: [0x00, 0x66, 0x66, 0x66, 0x24, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x23: [0x00, 0x00, 0x00, 0x6C, 0x6C, 0xFE, 0x6C, 0x6C, 0x6C, 0xFE, 0x6C, 0x6C, 0x00, 0x00, 0x00, 0x00],
	0x24: [0x18, 0x18, 0x7C, 0xC6, 0xC2, 0xC0, 0x7C, 0x06, 0x06, 0x86, 0xC6, 0x7C, 0x18, 0x18, 0x00, 0x00],
	0x25: [0x00, 0x00, 0x00, 0x00, 0xC2, 0xC6, 0x0C, 0x18, 0x30, 0x60, 0xC6, 0x86, 0x00, 0x00, 0x00, 0x00],
	0x26: [0x00, 0x00, 0x38, 0x6C, 0x6C, 0x38, 0x76, 0xDC, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00],
	0x27: [0x00, 0x30, 0x30, 0x30, 0x60, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x28: [0x00, 0x00, 0x0C, 0x18, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x18, 0x0C, 0x00, 0x00, 0x00, 0x00],
	0x29: [0x00, 0x00, 0x30, 0x18, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00],
	0x2A: [0x00, 0x00, 0x00, 0x00, 0x00, 0x66, 0x3C, 0xFF, 0x3C, 0x66, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x2B: [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x7E, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x2C: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x18, 0x30, 0x00, 0x00, 0x00],
	0x2D: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFE, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x2E: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00],
	0x2F: [0x00, 0x00, 0x00, 0x00, 0x02, 0x06, 0x0C, 0x18, 0x30, 0x60, 0xC0, 0x80, 0x00, 0x00, 0x00, 0x00],
	0x30: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xCE, 0xDE, 0xF6, 0xE6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x31: [0x00, 0x00, 0x18, 0x38, 0x78, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x7E, 0x00, 0x00, 0x00, 0x00],
	0x32: [0x00, 0x00, 0x7C, 0xC6, 0x06, 0x0C, 0x18, 0x30, 0x60, 0xC0, 0xC6, 0xFE, 0x00, 0x00, 0x00, 0x00],
	0x33: [0x00, 0x00, 0x7C, 0xC6, 0x06, 0x06, 0x3C, 0x06, 0x06, 0x06, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x34: [0x00, 0x00, 0x0C, 0x1C, 0x3C, 0x6C, 0xCC, 0xFE, 0x0C, 0x0C, 0x0C, 0x1E, 0x00, 0x00, 0x00, 0x00],
	0x35: [0x00, 0x00, 0xFE, 0xC0, 0xC0, 0xC0, 0xFC, 0x06, 0x06, 0x06, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x36: [0x00, 0x00, 0x38, 0x60, 0xC0, 0xC0, 0xFC, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x37: [0x00, 0x00, 0xFE, 0xC6, 0x06, 0x06, 0x0C, 0x18, 0x30, 0x30, 0x30, 0x30, 0x00, 0x00, 0x00, 0x00],
	0x38: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x39: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0x7E, 0x06, 0x06, 0x06, 0x0C, 0x78, 0x00, 0x00, 0x00, 0x00],
	0x3A: [0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x3B: [0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x18, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00],
	0x3C: [0x00, 0x00, 0x00, 0x06, 0x0C, 0x18, 0x30, 0x60, 0x30, 0x18, 0x0C, 0x06, 0x00, 0x00, 0x00, 0x00],
	0x3D: [0x00, 0x00, 0x00, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x3E: [0x00, 0x00, 0x00, 0x60, 0x30, 0x18, 0x0C, 0x06, 0x0C, 0x18, 0x30, 0x60, 0x00, 0x00, 0x00, 0x00],
	0x3F: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0x0C, 0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00],
	0x40: [0x00, 0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xDE, 0xDE, 0xDE, 0xDC, 0xC0, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x41: [0x00, 0x00, 0x10, 0x38, 0x6C, 0xC6, 0xC6, 0xFE, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x42: [0x00, 0x00, 0xFC, 0x66, 0x66, 0x66, 0x7C, 0x66, 0x66, 0x66, 0x66, 0xFC, 0x00, 0x00, 0x00, 0x00],
	0x43: [0x00, 0x00, 0x3C, 0x66, 0xC2, 0xC0, 0xC0, 0xC0, 0xC0, 0xC2, 0x66, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x44: [0x00, 0x00, 0xF8, 0x6C, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x6C, 0xF8, 0x00, 0x00, 0x00, 0x00],
	0x45: [0x00, 0x00, 0xFE, 0x66, 0x62, 0x68, 0x78, 0x68, 0x60, 0x62, 0x66, 0xFE, 0x00, 0x00, 0x00, 0x00],
	0x46: [0x00, 0x00, 0xFE, 0x66, 0x62, 0x68, 0x78, 0x68, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00],
	0x47: [0x00, 0x00, 0x3C, 0x66, 0xC2, 0xC0, 0xC0, 0xDE, 0xC6, 0xC6, 0x66, 0x3A, 0x00, 0x00, 0x00, 0x00],
	0x48: [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xFE, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x49: [0x00, 0x00, 0x3C, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x4A: [0x00, 0x00, 0x1E, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0xCC, 0xCC, 0xCC, 0x78, 0x00, 0x00, 0x00, 0x00],
	0x4B: [0x00, 0x00, 0xE6, 0x66, 0x66, 0x6C, 0x78, 0x78, 0x6C, 0x66, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00],
	0x4C: [0x00, 0x00, 0xF0, 0x60, 0x60, 0x60, 0x60, 0x60, 0x60, 0x62, 0x66, 0xFE, 0x00, 0x00, 0x00, 0x00],
	0x4D: [0x00, 0x00, 0xC6, 0xEE, 0xFE, 0xFE, 0xD6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x4E: [0x00, 0x00, 0xC6, 0xE6, 0xF6, 0xFE, 0xDE, 0xCE, 0xC6, 0xC6, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x4F: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x50: [0x00, 0x00, 0xFC, 0x66, 0x66, 0x66, 0x7C, 0x60, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00],
	0x51: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xD6, 0xDE, 0x7C, 0x0E, 0x00, 0x00, 0x00],
	0x52: [0x00, 0x00, 0xFC, 0x66, 0x66, 0x66, 0x7C, 0x6C, 0x66, 0x66, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00],
	0x53: [0x00, 0x00, 0x7C, 0xC6, 0xC6, 0x60, 0x38, 0x0C, 0x06, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x54: [0x00, 0x00, 0x7E, 0x7E, 0x5A, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x55: [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x56: [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x6C, 0x38, 0x10, 0x00, 0x00, 0x00, 0x00],
	0x57: [0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xD6, 0xD6, 0xD6, 0xFE, 0xEE, 0x6C, 0x00, 0x00, 0x00, 0x00],
	0x58: [0x00, 0x00, 0xC6, 0xC6, 0x6C, 0x7C, 0x38, 0x38, 0x7C, 0x6C, 0xC6, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x59: [0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x5A: [0x00, 0x00, 0xFE, 0xC6, 0x86, 0x0C, 0x18, 0x30, 0x60, 0xC2, 0xC6, 0xFE, 0x00, 0x00, 0x00, 0x00],
	0x5B: [0x00, 0x00, 0x3C, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x30, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x5C: [0x00, 0x00, 0x00, 0x80, 0xC0, 0xE0, 0x70, 0x38, 0x1C, 0x0E, 0x06, 0x02, 0x00, 0x00, 0x00, 0x00],
	0x5D: [0x00, 0x00, 0x3C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x5E: [0x10, 0x38, 0x6C, 0xC6, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x5F: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0x00, 0x00],
	0x60: [0x30, 0x30, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x61: [0x00, 0x00, 0x00, 0x00, 0x00, 0x78, 0x0C, 0x7C, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00],
	0x62: [0x00, 0x00, 0xE0, 0x60, 0x60, 0x78, 0x6C, 0x66, 0x66, 0x66, 0x66, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x63: [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0xC0, 0xC0, 0xC0, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x64: [0x00, 0x00, 0x1C, 0x0C, 0x0C, 0x3C, 0x6C, 0xCC, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00],
	0x65: [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0xFE, 0xC0, 0xC0, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x66: [0x00, 0x00, 0x38, 0x6C, 0x64, 0x60, 0xF0, 0x60, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00],
	0x67: [0x00, 0x00, 0x00, 0x00, 0x00, 0x76, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0x7C, 0x0C, 0xCC, 0x78, 0x00],
	0x68: [0x00, 0x00, 0xE0, 0x60, 0x60, 0x6C, 0x76, 0x66, 0x66, 0x66, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00],
	0x69: [0x00, 0x00, 0x18, 0x18, 0x00, 0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x6A: [0x00, 0x00, 0x06, 0x06, 0x00, 0x0E, 0x06, 0x06, 0x06, 0x06, 0x06, 0x06, 0x66, 0x66, 0x3C, 0x00],
	0x6B: [0x00, 0x00, 0xE0, 0x60, 0x60, 0x66, 0x6C, 0x78, 0x78, 0x6C, 0x66, 0xE6, 0x00, 0x00, 0x00, 0x00],
	0x6C: [0x00, 0x00, 0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00, 0x00, 0x00, 0x00],
	0x6D: [0x00, 0x00, 0x00, 0x00, 0x00, 0xEC, 0xFE, 0xD6, 0xD6, 0xD6, 0xD6, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x6E: [0x00, 0x00, 0x00, 0x00, 0x00, 0xDC, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x00, 0x00, 0x00, 0x00],
	0x6F: [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x70: [0x00, 0x00, 0x00, 0x00, 0x00, 0xDC, 0x66, 0x66, 0x66, 0x66, 0x66, 0x7C, 0x60, 0x60, 0xF0, 0x00],
	0x71: [0x00, 0x00, 0x00, 0x00, 0x00, 0x76, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0x7C, 0x0C, 0x0C, 0x1E, 0x00],
	0x72: [0x00, 0x00, 0x00, 0x00, 0x00, 0xDC, 0x76, 0x66, 0x60, 0x60, 0x60, 0xF0, 0x00, 0x00, 0x00, 0x00],
	0x73: [0x00, 0x00, 0x00, 0x00, 0x00, 0x7C, 0xC6, 0x60, 0x38, 0x0C, 0xC6, 0x7C, 0x00, 0x00, 0x00, 0x00],
	0x74: [0x00, 0x00, 0x10, 0x30, 0x30, 0xFC, 0x30, 0x30, 0x30, 0x30, 0x36, 0x1C, 0x00, 0x00, 0x00, 0x00],
	0x75: [0x00, 0x00, 0x00, 0x00, 0x00, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0xCC, 0x76, 0x00, 0x00, 0x00, 0x00],
	0x76: [0x00, 0x00, 0x00, 0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x00, 0x00, 0x00, 0x00],
	0x77: [0x00, 0x00, 0x00, 0x00, 0x00, 0xC6, 0xC6, 0xD6, 0xD6, 0xD6, 0xFE, 0x6C, 0x00, 0x00, 0x00, 0x00],
	0x78: [0x00, 0x00, 0x00, 0x00, 0x00, 0xC6, 0x6C, 0x38, 0x38, 0x38, 0x6C, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x79: [0x00, 0x00, 0x00, 0x00, 0x00, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0xC6, 0x7E, 0x06, 0x0C, 0xF8, 0x00],
	0x7A: [0x00, 0x00, 0x00, 0x00, 0x00, 0xFE, 0xCC, 0x18, 0x30, 0x60, 0xC6, 0xFE, 0x00, 0x00, 0x00, 0x00],
	0x7B: [0x00, 0x00, 0x0E, 0x18, 0x18, 0x18, 0x70, 0x18, 0x18, 0x18, 0x18, 0x0E, 0x00, 0x00, 0x00, 0x00],
	0x7C: [0x00, 0x00, 0x18, 0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00],
	0x7D: [0x00, 0x00, 0x70, 0x18, 0x18, 0x18, 0x0E, 0x18, 0x18, 0x18, 0x18, 0x70, 0x00, 0x00, 0x00, 0x00],
	0x7E: [0x00, 0x00, 0x76, 0xDC, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0xF9: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0xFA: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0xFE: [0x00, 0x00, 0x00, 0x00, 0x00, 0x7E, 0x7E, 0x7E, 0x7E, 0x7E, 0x7E, 0x00, 0x00, 0x00, 0x00, 0x00],
};

// CP437 box-drawing descriptors for 0xB3..0xDA: [up, right, down, left] where 0=none, 1=single, 2=double.
const CP437_BOX_DEFS: ReadonlyArray<readonly [number, number, number, number]> = [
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

function fillBoxGlyph(
	dst: Uint8Array,
	off: number,
	height: number,
	up: number,
	right: number,
	down: number,
	left: number,
): void {
	const midTop = height === 16 ? 7 : 3;
	const midBot = height === 16 ? 8 : 4;
	const dblTop0 = height === 16 ? 5 : 2;
	const dblTop1 = height === 16 ? 6 : 2;
	const dblBot0 = height === 16 ? 9 : 5;
	const dblBot1 = height === 16 ? 10 : 5;
	const horizTop = left === 2 || right === 2 ? dblTop0 : midTop;
	const horizBot = left === 2 || right === 2 ? dblBot1 : midBot;
	const leftMask = up === 2 || down === 2 ? 0xE0 : 0xF8;
	const rightMask = up === 2 || down === 2 ? 0x07 : 0x1F;

	for (let y = 0; y < height; y++) {
		let row = 0;
		if (up === 1 && y <= horizBot) row |= 0x18;
		if (up === 2) {
			if (y <= horizTop) row |= 0x66;
			else if (y <= horizBot) {
				if (left !== 2) row |= 0x60;
				if (right !== 2) row |= 0x06;
			}
		}
		if (down === 1 && y >= horizTop) row |= 0x18;
		if (down === 2) {
			if (y >= horizBot) row |= 0x66;
			else if (y >= horizTop) {
				if (left !== 2) row |= 0x60;
				if (right !== 2) row |= 0x06;
			}
		}
		if (left === 1 && y >= midTop && y <= midBot) row |= leftMask;
		if (left === 2 && ((y >= dblTop0 && y <= dblTop1) || (y >= dblBot0 && y <= dblBot1))) {
			row |= (up === 2 || down === 2) ? 0xFC : 0xF8;
			if (up === 0 && down === 0) row |= 0xFF;
		}
		if (right === 1 && y >= midTop && y <= midBot) row |= rightMask;
		if (right === 2 && ((y >= dblTop0 && y <= dblTop1) || (y >= dblBot0 && y <= dblBot1))) {
			row |= (up === 2 || down === 2) ? 0x3F : 0x1F;
			if (up === 0 && down === 0) row |= 0xFF;
		}
		if (left === 1 && right === 1 && y >= midTop && y <= midBot) row = 0xFF;
		if (left === 2 && right === 2 && ((y >= dblTop0 && y <= dblTop1) || (y >= dblBot0 && y <= dblBot1))) {
			row = 0xFF;
		}
		dst[off + y] = row;
	}
}

function buildFontTable(height: 8 | 16): Uint8Array {
	const table = new Uint8Array(256 * height);
	if (height === 16) {
		for (const [codeStr, rows] of Object.entries(FONT_8X16_GLYPHS)) {
			const code = Number(codeStr);
			const base = code << 4;
			for (let y = 0; y < 16; y++) table[base + y] = rows[y] ?? 0;
		}
		// Shade blocks 0xB0..0xB2
		for (let y = 0; y < 16; y++) {
			table[(0xB0 << 4) + y] = (y & 3) === 0 ? 0x22 : (y & 3) === 2 ? 0x88 : 0x00;
			table[(0xB1 << 4) + y] = (y & 1) === 0 ? 0x55 : 0xAA;
			table[(0xB2 << 4) + y] = (y & 3) === 0 ? 0xDD : (y & 3) === 2 ? 0x77 : 0xFF;
		}
		// Block elements 0xDB..0xDF
		for (let y = 0; y < 16; y++) {
			table[(0xDB << 4) + y] = 0xFF;
			table[(0xDC << 4) + y] = y >= 8 ? 0xFF : 0x00;
			table[(0xDD << 4) + y] = 0xF0;
			table[(0xDE << 4) + y] = 0x0F;
			table[(0xDF << 4) + y] = y < 8 ? 0xFF : 0x00;
		}
	} else {
		for (const [codeStr, rows] of Object.entries(FONT_8X8)) {
			const code = Number(codeStr);
			const base = code << 3;
			for (let y = 0; y < 8; y++) table[base + y] = rows[y] ?? 0;
		}
		for (let y = 0; y < 8; y++) {
			table[(0xDB << 3) + y] = 0xFF;
			table[(0xDC << 3) + y] = y >= 4 ? 0xFF : 0x00;
			table[(0xDD << 3) + y] = 0xF0;
			table[(0xDE << 3) + y] = 0x0F;
			table[(0xDF << 3) + y] = y < 4 ? 0xFF : 0x00;
		}
	}
	for (let i = 0; i < CP437_BOX_DEFS.length; i++) {
		const [u, r, d, l] = CP437_BOX_DEFS[i];
		fillBoxGlyph(table, (0xB3 + i) * height, height, u, r, d, l);
	}
	return table;
}

// Compact 8x8 font bitmaps for printable ASCII (0x20..0x7E) used in 80x50 8x8 text mode.
const FONT_8X8: Record<number, readonly number[]> = {
	0x20: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x21: [0x18, 0x18, 0x18, 0x18, 0x18, 0x00, 0x18, 0x00],
	0x22: [0x66, 0x66, 0x24, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x23: [0x6C, 0x6C, 0xFE, 0x6C, 0xFE, 0x6C, 0x6C, 0x00],
	0x24: [0x18, 0x3E, 0x60, 0x3C, 0x06, 0x7C, 0x18, 0x00],
	0x25: [0x00, 0xC6, 0xCC, 0x18, 0x30, 0x66, 0xC6, 0x00],
	0x26: [0x38, 0x6C, 0x38, 0x76, 0xDC, 0xCC, 0x76, 0x00],
	0x27: [0x18, 0x18, 0x30, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x28: [0x0C, 0x18, 0x30, 0x30, 0x30, 0x18, 0x0C, 0x00],
	0x29: [0x30, 0x18, 0x0C, 0x0C, 0x0C, 0x18, 0x30, 0x00],
	0x2A: [0x00, 0x66, 0x3C, 0xFF, 0x3C, 0x66, 0x00, 0x00],
	0x2B: [0x00, 0x18, 0x18, 0x7E, 0x18, 0x18, 0x00, 0x00],
	0x2C: [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x30],
	0x2D: [0x00, 0x00, 0x00, 0x7E, 0x00, 0x00, 0x00, 0x00],
	0x2E: [0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x18, 0x00],
	0x2F: [0x06, 0x0C, 0x18, 0x30, 0x60, 0xC0, 0x80, 0x00],
	0x30: [0x3C, 0x66, 0x6E, 0x76, 0x66, 0x66, 0x3C, 0x00],
	0x31: [0x18, 0x38, 0x18, 0x18, 0x18, 0x18, 0x7E, 0x00],
	0x32: [0x3C, 0x66, 0x06, 0x1C, 0x30, 0x60, 0x7E, 0x00],
	0x33: [0x3C, 0x66, 0x06, 0x1C, 0x06, 0x66, 0x3C, 0x00],
	0x34: [0x1C, 0x3C, 0x6C, 0xCC, 0xFE, 0x0C, 0x0C, 0x00],
	0x35: [0x7E, 0x60, 0x7C, 0x06, 0x06, 0x66, 0x3C, 0x00],
	0x36: [0x3C, 0x60, 0x7C, 0x66, 0x66, 0x66, 0x3C, 0x00],
	0x37: [0x7E, 0x06, 0x0C, 0x18, 0x30, 0x30, 0x30, 0x00],
	0x38: [0x3C, 0x66, 0x66, 0x3C, 0x66, 0x66, 0x3C, 0x00],
	0x39: [0x3C, 0x66, 0x66, 0x3E, 0x06, 0x0C, 0x38, 0x00],
	0x3A: [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x00, 0x00],
	0x3B: [0x00, 0x18, 0x18, 0x00, 0x18, 0x18, 0x30, 0x00],
	0x3C: [0x0C, 0x18, 0x30, 0x60, 0x30, 0x18, 0x0C, 0x00],
	0x3D: [0x00, 0x00, 0x7E, 0x00, 0x7E, 0x00, 0x00, 0x00],
	0x3E: [0x30, 0x18, 0x0C, 0x06, 0x0C, 0x18, 0x30, 0x00],
	0x3F: [0x3C, 0x66, 0x06, 0x1C, 0x18, 0x00, 0x18, 0x00],
	0x40: [0x3C, 0x66, 0x6E, 0x6A, 0x6E, 0x60, 0x3C, 0x00],
	0x41: [0x18, 0x3C, 0x66, 0x66, 0x7E, 0x66, 0x66, 0x00],
	0x42: [0x7C, 0x66, 0x66, 0x7C, 0x66, 0x66, 0x7C, 0x00],
	0x43: [0x3C, 0x66, 0x60, 0x60, 0x60, 0x66, 0x3C, 0x00],
	0x44: [0x78, 0x6C, 0x66, 0x66, 0x66, 0x6C, 0x78, 0x00],
	0x45: [0x7E, 0x60, 0x60, 0x7C, 0x60, 0x60, 0x7E, 0x00],
	0x46: [0x7E, 0x60, 0x60, 0x7C, 0x60, 0x60, 0x60, 0x00],
	0x47: [0x3C, 0x66, 0x60, 0x6E, 0x66, 0x66, 0x3E, 0x00],
	0x48: [0x66, 0x66, 0x66, 0x7E, 0x66, 0x66, 0x66, 0x00],
	0x49: [0x3C, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00],
	0x4A: [0x1E, 0x0C, 0x0C, 0x0C, 0x6C, 0x6C, 0x38, 0x00],
	0x4B: [0x66, 0x6C, 0x78, 0x70, 0x78, 0x6C, 0x66, 0x00],
	0x4C: [0x60, 0x60, 0x60, 0x60, 0x60, 0x60, 0x7E, 0x00],
	0x4D: [0xC6, 0xEE, 0xFE, 0xD6, 0xC6, 0xC6, 0xC6, 0x00],
	0x4E: [0x66, 0x76, 0x7E, 0x7E, 0x6E, 0x66, 0x66, 0x00],
	0x4F: [0x3C, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x00],
	0x50: [0x7C, 0x66, 0x66, 0x7C, 0x60, 0x60, 0x60, 0x00],
	0x51: [0x3C, 0x66, 0x66, 0x66, 0x6A, 0x6C, 0x36, 0x00],
	0x52: [0x7C, 0x66, 0x66, 0x7C, 0x6C, 0x66, 0x66, 0x00],
	0x53: [0x3C, 0x66, 0x60, 0x3C, 0x06, 0x66, 0x3C, 0x00],
	0x54: [0x7E, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00],
	0x55: [0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x00],
	0x56: [0x66, 0x66, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x00],
	0x57: [0xC6, 0xC6, 0xC6, 0xD6, 0xFE, 0xEE, 0xC6, 0x00],
	0x58: [0x66, 0x66, 0x3C, 0x18, 0x3C, 0x66, 0x66, 0x00],
	0x59: [0x66, 0x66, 0x66, 0x3C, 0x18, 0x18, 0x18, 0x00],
	0x5A: [0x7E, 0x06, 0x0C, 0x18, 0x30, 0x60, 0x7E, 0x00],
	0x5B: [0x3C, 0x30, 0x30, 0x30, 0x30, 0x30, 0x3C, 0x00],
	0x5C: [0xC0, 0x60, 0x30, 0x18, 0x0C, 0x06, 0x02, 0x00],
	0x5D: [0x3C, 0x0C, 0x0C, 0x0C, 0x0C, 0x0C, 0x3C, 0x00],
	0x5E: [0x10, 0x38, 0x6C, 0xC6, 0x00, 0x00, 0x00, 0x00],
	0x5F: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF],
	0x60: [0x30, 0x18, 0x0C, 0x00, 0x00, 0x00, 0x00, 0x00],
	0x61: [0x00, 0x00, 0x3C, 0x06, 0x3E, 0x66, 0x3E, 0x00],
	0x62: [0x60, 0x60, 0x7C, 0x66, 0x66, 0x66, 0x7C, 0x00],
	0x63: [0x00, 0x00, 0x3C, 0x60, 0x60, 0x60, 0x3C, 0x00],
	0x64: [0x06, 0x06, 0x3E, 0x66, 0x66, 0x66, 0x3E, 0x00],
	0x65: [0x00, 0x00, 0x3C, 0x66, 0x7E, 0x60, 0x3C, 0x00],
	0x66: [0x1C, 0x30, 0x7C, 0x30, 0x30, 0x30, 0x30, 0x00],
	0x67: [0x00, 0x00, 0x3E, 0x66, 0x66, 0x3E, 0x06, 0x3C],
	0x68: [0x60, 0x60, 0x7C, 0x66, 0x66, 0x66, 0x66, 0x00],
	0x69: [0x18, 0x00, 0x38, 0x18, 0x18, 0x18, 0x3C, 0x00],
	0x6A: [0x0C, 0x00, 0x1C, 0x0C, 0x0C, 0x0C, 0x6C, 0x38],
	0x6B: [0x60, 0x60, 0x66, 0x6C, 0x78, 0x6C, 0x66, 0x00],
	0x6C: [0x38, 0x18, 0x18, 0x18, 0x18, 0x18, 0x3C, 0x00],
	0x6D: [0x00, 0x00, 0xCC, 0xFE, 0xD6, 0xC6, 0xC6, 0x00],
	0x6E: [0x00, 0x00, 0x7C, 0x66, 0x66, 0x66, 0x66, 0x00],
	0x6F: [0x00, 0x00, 0x3C, 0x66, 0x66, 0x66, 0x3C, 0x00],
	0x70: [0x00, 0x00, 0x7C, 0x66, 0x66, 0x7C, 0x60, 0x60],
	0x71: [0x00, 0x00, 0x3E, 0x66, 0x66, 0x3E, 0x06, 0x06],
	0x72: [0x00, 0x00, 0x7C, 0x66, 0x60, 0x60, 0x60, 0x00],
	0x73: [0x00, 0x00, 0x3E, 0x60, 0x3C, 0x06, 0x7C, 0x00],
	0x74: [0x30, 0x30, 0x7C, 0x30, 0x30, 0x30, 0x1C, 0x00],
	0x75: [0x00, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3E, 0x00],
	0x76: [0x00, 0x00, 0x66, 0x66, 0x66, 0x3C, 0x18, 0x00],
	0x77: [0x00, 0x00, 0xC6, 0xD6, 0xFE, 0xEE, 0xC6, 0x00],
	0x78: [0x00, 0x00, 0x66, 0x3C, 0x18, 0x3C, 0x66, 0x00],
	0x79: [0x00, 0x00, 0x66, 0x66, 0x66, 0x3E, 0x06, 0x3C],
	0x7A: [0x00, 0x00, 0x7E, 0x0C, 0x18, 0x30, 0x7E, 0x00],
	0x7B: [0x0E, 0x18, 0x18, 0x70, 0x18, 0x18, 0x0E, 0x00],
	0x7C: [0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x00],
	0x7D: [0x70, 0x18, 0x18, 0x0E, 0x18, 0x18, 0x70, 0x00],
	0x7E: [0x76, 0xDC, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	0xB0: [0x55, 0x00, 0xAA, 0x00, 0x55, 0x00, 0xAA, 0x00],
	0xB1: [0x55, 0xAA, 0x55, 0xAA, 0x55, 0xAA, 0x55, 0xAA],
	0xB2: [0xFF, 0xAA, 0xFF, 0x55, 0xFF, 0xAA, 0xFF, 0x55],
	0xB3: [0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18],
	0xC4: [0x00, 0x00, 0x00, 0xFF, 0x00, 0x00, 0x00, 0x00],
	0xDB: [0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
};

const FONT_8X16 = buildFontTable(16);
const FONT_8X8_FLAT = buildFontTable(8);
const CURSOR_BLINK_HALF_PERIOD_MS = 533;

// Default EGA/VGA Attribute Controller palette (maps 4-bit color 0..15 to 6-bit EGA RGBRGB DAC index).
// Index 6 maps to 0x14 (Brown #AA5500), indices 8..15 map to 0x38..0x3F (Dark Gray .. White).
const DEFAULT_EGA_ATTR_PALETTE: ReadonlyArray<number> = [
	0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x14, 0x07,
	0x38, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0x3E, 0x3F,
];

function dac6To8(v: number): number {
	const c = v & 0x3F;
	return (c << 2) | (c >> 4);
}

function loadVga256Dac(dac: Uint8Array): void {
	// 0..15: EGA 16 colors (stored as 6-bit 0..63)
	for (let i = 0; i < 16; i++) {
		dac[i * 3] = EGA_PALETTE_16[i][0] >> 2;
		dac[i * 3 + 1] = EGA_PALETTE_16[i][1] >> 2;
		dac[i * 3 + 2] = EGA_PALETTE_16[i][2] >> 2;
	}
	// 16..31: 16-step grayscale
	for (let i = 0; i < 16; i++) {
		const g = Math.round((i * 63) / 15);
		dac[(16 + i) * 3] = g;
		dac[(16 + i) * 3 + 1] = g;
		dac[(16 + i) * 3 + 2] = g;
	}
	// 32..255: 6x6x6 RGB cube + remaining ramp
	let idx = 32;
	for (let r = 0; r < 6 && idx < 256; r++) {
		for (let g = 0; g < 6 && idx < 256; g++) {
			for (let b = 0; b < 6 && idx < 256; b++) {
				dac[idx * 3] = Math.round((r * 63) / 5);
				dac[idx * 3 + 1] = Math.round((g * 63) / 5);
				dac[idx * 3 + 2] = Math.round((b * 63) / 5);
				idx++;
			}
		}
	}
}

function loadEgaDac(dac: Uint8Array): void {
	loadVga256Dac(dac);
	// 0..63: Standard 64-color EGA RGBRGB palette (bit5=r, bit4=g, bit3=b, bit2=R, bit1=G, bit0=B).
	// Ensures EGA Attribute Controller values (e.g. 0x14 brown, 0x38..0x3F bright colors) render accurately.
	for (let i = 0; i < 64; i++) {
		dac[i * 3] = ((i & 0x04) ? 42 : 0) + ((i & 0x20) ? 21 : 0);
		dac[i * 3 + 1] = ((i & 0x02) ? 42 : 0) + ((i & 0x10) ? 21 : 0);
		dac[i * 3 + 2] = ((i & 0x01) ? 42 : 0) + ((i & 0x08) ? 21 : 0);
	}
}

function buildDefaultDac(): Uint8Array {
	const dac = new Uint8Array(256 * 3);
	loadEgaDac(dac);
	return dac;
}

// Standard IBM VGA BIOS register tables for text and planar/linear graphics modes.
// Ensures guest OS video drivers (e.g. Windows 9x/ME VDD.VXD) reading 0x3C4/3C5, 0x3CE/3CF,
// 0x3D4/3D5, 0x3C0/3C1, and 0x3CC see valid mode parameters instead of zeroed registers.
interface VgaModeRegPreset {
	misc: number;
	seq: readonly number[];
	gc: readonly number[];
	crtc: readonly number[];
	attr10to14: readonly number[];
}

const VGA_PRESET_TEXT_80X25: VgaModeRegPreset = {
	misc: 0x67,
	seq: [0x03, 0x00, 0x03, 0x00, 0x02],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x0E, 0x00, 0xFF],
	crtc: [
		0x5F, 0x4F, 0x50, 0x82, 0x55, 0x81, 0xBF, 0x1F,
		0x00, 0x4F, 0x0D, 0x0E, 0x00, 0x00, 0x00, 0x00,
		0x9C, 0x8E, 0x8F, 0x28, 0x1F, 0x96, 0xB9, 0xA3, 0xFF,
	],
	attr10to14: [0x0C, 0x00, 0x0F, 0x08, 0x00],
};

const VGA_PRESET_PLANAR_640X480: VgaModeRegPreset = {
	misc: 0xE3,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [
		0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0x0B, 0x3E,
		0x00, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0xEA, 0x8C, 0xDF, 0x28, 0x00, 0xE7, 0x04, 0xE3, 0xFF,
	],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const VGA_PRESET_PLANAR_640X350: VgaModeRegPreset = {
	misc: 0xA3,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [
		0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0xBF, 0x1F,
		0x00, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x83, 0x85, 0x5D, 0x28, 0x0F, 0x63, 0xBA, 0xE3, 0xFF,
	],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const VGA_PRESET_PLANAR_320X200: VgaModeRegPreset = {
	misc: 0x63,
	seq: [0x03, 0x09, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [
		0x2D, 0x27, 0x28, 0x90, 0x2B, 0x80, 0xBF, 0x1F,
		0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x9C, 0x8E, 0x8F, 0x14, 0x00, 0x96, 0xB9, 0xE3, 0xFF,
	],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const VGA_PRESET_PLANAR_640X200: VgaModeRegPreset = {
	misc: 0x63,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x06],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x0F, 0xFF],
	crtc: [
		0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0xBF, 0x1F,
		0x00, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x9C, 0x8E, 0x8F, 0x28, 0x00, 0x96, 0xB9, 0xE3, 0xFF,
	],
	attr10to14: [0x01, 0x00, 0x0F, 0x00, 0x00],
};

const VGA_PRESET_MODE13: VgaModeRegPreset = {
	misc: 0x63,
	seq: [0x03, 0x01, 0x0F, 0x00, 0x0E],
	gc: [0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x05, 0x0F, 0xFF],
	crtc: [
		0x5F, 0x4F, 0x50, 0x82, 0x54, 0x80, 0xBF, 0x1F,
		0x00, 0x41, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x9C, 0x8E, 0x8F, 0x28, 0x40, 0x96, 0xB9, 0xA3, 0xFF,
	],
	attr10to14: [0x41, 0x00, 0x0F, 0x00, 0x00],
};

export class VgaController implements VideoMemoryDevice {
	private readonly memory: DosMemory;

	mode = 0x03;
	width = 720;
	height = 400;
	textCols = 80;
	textRows = 25;
	private dynamicTextRows: number | null = null;

	// 4 EGA/VGA 64KB video planes (used by planar modes 0Dh/0Eh/10h/12h)
	readonly planes: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
		new Uint8Array(65536),
		new Uint8Array(65536),
		new Uint8Array(65536),
		new Uint8Array(65536),
	];
	// 4-byte EGA/VGA read latch
	private readonly latch = new Uint8Array(4);

	// 256-entry 6-bit VGA DAC palette (R, G, B in 0..63)
	readonly dac = buildDefaultDac();
	dacDirty = true;
	private dac32Dirty = true;
	dirty = true;
	private readonly dac32 = new Uint32Array(256);
	private readonly pal16 = new Uint32Array(16);

	// Dirty-region tracking for incremental planar mode (0Dh/0Eh/10h/12h) rendering
	private planarDirtyMinOff = 0;
	private planarDirtyMaxOff = 0xFFFF;
	private prevPlanarMode = -1;
	private prevPlanarStartAddr = -1;
	private prevPlanarRowStride = -1;
	private prevPlanarPaletteGen = -1;
	private prevPlanarLineCompare = -1;
	private prevPlanarPelPan = -1;
	private prevPlanarPpm = false;
	private prevPlanarTargetBuffer: ArrayBufferLike | null = null;
	private prevPlanarTargetOffset = -1;
	lastPlanarDirtyY0 = 0;
	lastPlanarDirtyY1 = 0;
	private dacWriteIndex = 0;
	private dacWriteComp = 0;
	private dacReadIndex = 0;
	private dacReadComp = 0;
	private dacState = 0;
	private dacMask = 0xFF;

	// EGA/VGA registers
	private miscOutput = 0x67;
	private seqIndex = 0;
	readonly seqRegs = new Uint8Array(8);
	private gcIndex = 0;
	readonly gcRegs = new Uint8Array(16);
	private crtcIndex = 0;
	readonly crtcRegs = new Uint8Array(32);
	private attrIndex = 0;
	private attrFlipFlop = false;
	private readonly attrPalette = new Uint8Array(16);
	private readonly attrRegs = new Uint8Array(32);
	private cgaPalette = 1;
	private cgaIntensity = 1;
	private cgaBackground = 0;
	private statusToggle = 0;
	private blinkTick = 0;

	private rgbaBuffer = new Uint8ClampedArray(720 * 400 * 4);
	private rgba32 = new Uint32Array(this.rgbaBuffer.buffer);

	// Dirty-cell tracking for v86-style incremental text rendering
	private prevTextCells = new Uint16Array(0);
	private prevTextCols = 0;
	private prevTextRows = 0;
	private prevCharWidth = 0;
	private prevCharHeight = 0;
	private prevLge = false;
	private prevBlinkEnabled = false;
	private prevBlinkOn = false;
	private customFontLoaded = false;
	private fontGen = 1;
	private prevFontGen = 0;
	private prevStartAddr = -1;
	private prevVramBase = -1;
	private prevCursorPos = -1;
	private prevCursorVisible = false;
	private prevCursorStart = -1;
	private prevCursorEnd = -1;
	private paletteGen = 1;
	private prevPaletteGen = 0;
	private readonly prevTextPal16 = new Uint32Array(16);
	private readonly prevPlanarPal16 = new Uint32Array(16);
	private prevTargetBuffer: ArrayBufferLike | null = null;
	private prevTargetOffset = -1;
	private lastBdaCursorCol = 0;
	private lastBdaCursorRow = 0;
	private lastBdaCursorStart = 0x0D;
	private lastBdaCursorEnd = 0x0E;
	lastTextRedrawnCells = 0;
	lastTextDirtyY0 = 0;
	lastTextDirtyY1 = 0;

	constructor(memory: DosMemory) {
		this.memory = memory;
		this.resetRegisters();
		this.setMode(0x03);
	}

	private resetRegisters(): void {
		this.dacMask = 0xFF;
		this.miscOutput = 0x67;
		this.seqRegs.fill(0);
		this.seqRegs[2] = 0x0F; // Map Mask: all 4 planes enabled
		this.gcRegs.fill(0);
		this.gcRegs[8] = 0xFF;  // Bit Mask: all 8 bits enabled
		this.crtcRegs.fill(0);
		this.attrRegs.fill(0);
		this.attrRegs[0x12] = 0x0F; // Color Plane Enable: all 4 planes
		this.attrFlipFlop = false;
		for (let i = 0; i < 16; i++) {
			this.attrPalette[i] = DEFAULT_EGA_ATTR_PALETTE[i];
		}
	}

	isPlanarMode(): boolean {
		return this.mode === 0x0D || this.mode === 0x0E || this.mode === 0x10 || this.mode === 0x12;
	}

	isTextMode(): boolean {
		return this.mode <= 0x03 || this.mode === 0x07;
	}

	private isUnchained256(): boolean {
		return this.mode === 0x13 && (this.seqRegs[4] & 0x08) === 0;
	}

	private isTextFontPlaneAccess(): boolean {
		if (!this.isTextMode()) return false;
		const memMap = (this.gcRegs[6] >> 2) & 3;
		return memMap === 0 || memMap === 1;
	}

	private loadDefaultFontIntoPlane2(): void {
		const plane2 = this.planes[2];
		plane2.fill(0, 0, 8192);
		for (let ch = 0; ch < 256; ch++) {
			const srcBase = ch << 4;
			const dstBase = ch << 5;
			for (let y = 0; y < 16; y++) {
				plane2[dstBase + y] = FONT_8X16[srcBase + y];
			}
		}
		this.customFontLoaded = false;
		this.fontGen++;
	}

	getAttrPalette(index: number): number {
		return this.attrPalette[index & 0x0F];
	}

	setAttrPalette(index: number, value: number): void {
		this.attrPalette[index & 0x0F] = value & 0x3F;
		this.paletteGen++;
		this.dirty = true;
	}

	private invalidateTextCache(): void {
		this.prevTextCols = 0;
		this.prevTextRows = 0;
		this.prevTargetBuffer = null;
		this.prevTargetOffset = -1;
	}

	private getTextCharHeight(): number {
		const crtcMaxScan = (this.crtcRegs[0x09] & 0x1F) + 1;
		if (this.customFontLoaded && crtcMaxScan > 0 && crtcMaxScan <= 32) {
			return crtcMaxScan;
		}
		if (crtcMaxScan > 0 && crtcMaxScan <= 16) {
			return crtcMaxScan <= 8 ? 8 : 16;
		}
		const bdaCharH = this.memory.ram[BDA_VIDEO_CHAR_HEIGHT];
		if (bdaCharH > 0 && bdaCharH <= 8) return 8;
		return 16;
	}

	private getTextCharWidth(charHeight: number): number {
		// Sequencer Clocking Mode (3C4h index 1) bit 0: 1 = 8-dot, 0 = 9-dot.
		// 80x50 8x8 mode uses 8-dot cells (640x400); 80x25 defaults to 9-dot (720x400).
		if ((this.seqRegs[1] & 0x01) !== 0) return 8;
		if (!this.customFontLoaded && charHeight <= 8) return 8;
		return 9;
	}

	private syncTextDimensions(): { cols: number; rows: number; charWidth: number; charHeight: number } {
		const cols = this.textCols || 80;
		const charHeight = this.getTextCharHeight();
		const charWidth = this.getTextCharWidth(charHeight);
		const rows = this.dynamicTextRows !== null
			? Math.max(1, Math.min(60, this.dynamicTextRows))
			: this.customFontLoaded
				? Math.max(1, Math.min(60, Math.floor(400 / charHeight)))
				: (charHeight <= 8 ? 50 : 25);
		this.textRows = rows;
		const nextW = cols * charWidth;
		const nextH = rows * charHeight;
		if (this.width !== nextW || this.height !== nextH) {
			this.width = nextW;
			this.height = nextH;
			this.invalidateTextCache();
		}
		return { cols, rows, charWidth, charHeight };
	}

	resizeTextMode(targetW: number, targetH: number): { width: number; height: number } {
		if (!this.isTextMode()) {
			return { width: this.width, height: this.height };
		}
		const charHeight = Math.max(8, this.getTextCharHeight());
		const charWidth = Math.max(8, this.getTextCharWidth(charHeight));
		const oldCols = Math.max(1, this.textCols);
		const oldRows = Math.max(1, this.textRows);
		let newCols = Math.max(80, Math.min(160, Math.floor(targetW / charWidth)));
		let newRows = Math.max(25, Math.min(60, Math.floor(targetH / charHeight)));
		while (newCols * newRows * 2 > 0x8000 && newRows > 25) newRows--;
		while (newCols * newRows * 2 > 0x8000 && newCols > 80) newCols--;

		const ram = this.memory.ram;
		if (newCols !== oldCols || newRows !== oldRows) {
			const vramBase = (this.mode === 0x07 || ((this.gcRegs[6] >> 2) & 3) === 2) ? 0xB0000 : 0xB8000;
			const oldBytes = Math.min(0x8000, oldCols * oldRows * 2);
			const oldBuf = ram.slice(vramBase, vramBase + oldBytes);
			const newCells = newCols * newRows;
			for (let i = 0; i < newCells; i++) {
				ram[vramBase + i * 2] = 0x20;
				ram[vramBase + i * 2 + 1] = 0x07;
			}
			const copyRows = Math.min(oldRows, newRows);
			const copyCols = Math.min(oldCols, newCols);
			for (let r = 0; r < copyRows; r++) {
				const srcOff = r * oldCols * 2;
				const dstOff = vramBase + r * newCols * 2;
				ram.set(oldBuf.subarray(srcOff, srcOff + copyCols * 2), dstOff);
			}
		}

		this.textCols = newCols;
		this.textRows = newRows;
		this.dynamicTextRows = newRows;
		this.width = newCols * charWidth;
		this.height = newRows * charHeight;

		ram[BDA_VIDEO_COLS] = newCols & 0xFF;
		ram[BDA_VIDEO_COLS + 1] = (newCols >> 8) & 0xFF;
		const pageSize = Math.min(0x8000, newCols * newRows * 2);
		ram[BDA_VIDEO_PAGE_SIZE] = pageSize & 0xFF;
		ram[BDA_VIDEO_PAGE_SIZE + 1] = (pageSize >> 8) & 0xFF;
		ram[BDA_VIDEO_ROWS_MINUS1] = (newRows - 1) & 0xFF;
		for (let p = 0; p < 8; p++) {
			const off = BDA_CURSOR_POS + p * 2;
			ram[off] = Math.min(newCols - 1, ram[off]);
			ram[off + 1] = Math.min(newRows - 1, ram[off + 1]);
		}
		const page = ram[BDA_ACTIVE_PAGE] & 7;
		const curCol = ram[BDA_CURSOR_POS + page * 2];
		const curRow = ram[BDA_CURSOR_POS + page * 2 + 1];
		this.lastBdaCursorCol = curCol;
		this.lastBdaCursorRow = curRow;
		const pos = (curRow * newCols + curCol) & 0xFFFF;
		this.crtcRegs[0x0E] = (pos >> 8) & 0xFF;
		this.crtcRegs[0x0F] = pos & 0xFF;
		this.crtcRegs[0x01] = Math.min(255, newCols - 1);
		this.crtcRegs[0x13] = Math.min(255, Math.floor(newCols / 2));

		const needed = Math.max(1, this.width * this.height * 4);
		if (this.rgbaBuffer.length !== needed) {
			this.rgbaBuffer = new Uint8ClampedArray(needed);
			this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
		}
		this.invalidateTextCache();
		this.dirty = true;
		return { width: this.width, height: this.height };
	}

	getOverscanColor(): number {
		return this.attrRegs[0x11];
	}

	setOverscanColor(value: number): void {
		this.attrRegs[0x11] = value & 0xFF;
		this.dirty = true;
	}

	private applyModePreset(preset: VgaModeRegPreset): void {
		this.miscOutput = preset.misc;
		for (let i = 0; i < preset.seq.length; i++) this.seqRegs[i] = preset.seq[i];
		for (let i = 0; i < preset.gc.length; i++) this.gcRegs[i] = preset.gc[i];
		for (let i = 0; i < preset.crtc.length; i++) this.crtcRegs[i] = preset.crtc[i];
		for (let i = 0; i < preset.attr10to14.length; i++) this.attrRegs[0x10 + i] = preset.attr10to14[i];
	}

	setMode(rawMode: number): void {
		const clearVram = (rawMode & 0x80) === 0;
		const m = rawMode & 0x7F;
		this.mode = m;
		this.dynamicTextRows = null;
		this.resetRegisters();

		switch (m) {
			case 0x00:
			case 0x01:
				this.textCols = 40;
				this.textRows = 25;
				this.width = 360;
				this.height = 400;
				this.applyModePreset(VGA_PRESET_TEXT_80X25);
				this.seqRegs[1] = 0x08;
				this.crtcRegs[0x01] = 0x27;
				this.crtcRegs[0x13] = 0x14;
				break;
			case 0x02:
			case 0x03:
			case 0x07:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 720;
				this.height = 400;
				this.applyModePreset(VGA_PRESET_TEXT_80X25);
				break;
			case 0x04:
			case 0x05:
				this.textCols = 40;
				this.textRows = 25;
				this.width = 320;
				this.height = 200;
				break;
			case 0x06:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 200;
				break;
			case 0x0D:
				this.textCols = 40;
				this.textRows = 25;
				this.width = 320;
				this.height = 200;
				this.applyModePreset(VGA_PRESET_PLANAR_320X200);
				break;
			case 0x0E:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 200;
				this.applyModePreset(VGA_PRESET_PLANAR_640X200);
				break;
			case 0x10:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 350;
				this.applyModePreset(VGA_PRESET_PLANAR_640X350);
				break;
			case 0x12:
				this.textCols = 80;
				this.textRows = 30;
				this.width = 640;
				this.height = 480;
				this.applyModePreset(VGA_PRESET_PLANAR_640X480);
				break;
			case 0x13:
				this.textCols = 40;
				this.textRows = 25;
				this.width = 320;
				this.height = 200;
				this.applyModePreset(VGA_PRESET_MODE13);
				break;
			default:
				this.mode = 0x03;
				this.textCols = 80;
				this.textRows = 25;
				this.width = 720;
				this.height = 400;
				this.applyModePreset(VGA_PRESET_TEXT_80X25);
				break;
		}

		if (this.mode === 0x13) {
			loadVga256Dac(this.dac);
			for (let i = 0; i < 16; i++) this.attrPalette[i] = i;
		} else {
			loadEgaDac(this.dac);
			for (let i = 0; i < 16; i++) this.attrPalette[i] = DEFAULT_EGA_ATTR_PALETTE[i];
		}
		this.dacDirty = true;
		this.dac32Dirty = true;
		this.paletteGen++;
		this.dirty = true;
		this.planarDirtyMinOff = 0;
		this.planarDirtyMaxOff = 0xFFFF;
		this.prevPlanarMode = -1;
		this.invalidateTextCache();

		// CGA Color Select defaults: bright white foreground (15) in mode 06h, palette 1 high-intensity in 04h/05h
		this.cgaBackground = this.mode === 0x06 ? 15 : 0;
		this.cgaPalette = 1;
		this.cgaIntensity = 1;

		if (this.rgbaBuffer.length !== this.width * this.height * 4) {
			this.rgbaBuffer = new Uint8ClampedArray(this.width * this.height * 4);
			this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
		}

		if (clearVram) {
			for (let p = 0; p < 4; p++) this.planes[p].fill(0);
			this.memory.ram.fill(0, 0xA0000, 0xC0000);
			if (this.mode <= 0x03 || this.mode === 0x07) {
				// Fill text VRAM with spaces and light-gray-on-black attribute (0x07)
				for (let i = 0; i < this.textCols * this.textRows; i++) {
					this.memory.ram[0xB8000 + i * 2] = 0x20;
					this.memory.ram[0xB8000 + i * 2 + 1] = 0x07;
				}
			}
		}
		if (this.isTextMode()) {
			this.loadDefaultFontIntoPlane2();
		} else {
			this.customFontLoaded = false;
		}

		// Sync BDA video fields
		this.memory.ram[BDA_VIDEO_MODE] = this.mode;
		this.memory.ram[BDA_VIDEO_COLS] = this.textCols & 0xFF;
		this.memory.ram[BDA_VIDEO_COLS + 1] = (this.textCols >> 8) & 0xFF;
		const pageSize = this.mode <= 0x03 ? this.textCols * this.textRows * 2 : 0x4000;
		this.memory.ram[BDA_VIDEO_PAGE_SIZE] = pageSize & 0xFF;
		this.memory.ram[BDA_VIDEO_PAGE_SIZE + 1] = (pageSize >> 8) & 0xFF;
		this.memory.ram[BDA_VIDEO_PAGE_OFF] = 0;
		this.memory.ram[BDA_VIDEO_PAGE_OFF + 1] = 0;
		this.memory.ram[BDA_ACTIVE_PAGE] = 0;
		this.memory.ram[BDA_CRTC_PORT] = 0xD4;
		this.memory.ram[BDA_CRTC_PORT + 1] = 0x03;
		this.memory.ram[BDA_VIDEO_ROWS_MINUS1] = this.textRows - 1;
		this.memory.ram[BDA_VIDEO_CHAR_HEIGHT] = 16;
		this.memory.ram[BDA_VIDEO_CHAR_HEIGHT + 1] = 0;
		for (let p = 0; p < 8; p++) {
			this.memory.ram[BDA_CURSOR_POS + p * 2] = 0;
			this.memory.ram[BDA_CURSOR_POS + p * 2 + 1] = 0;
		}
		this.memory.ram[BDA_CURSOR_SHAPE] = 0x0E;
		this.memory.ram[BDA_CURSOR_SHAPE + 1] = 0x0D;
		this.lastBdaCursorCol = 0;
		this.lastBdaCursorRow = 0;
		this.lastBdaCursorStart = 0x0D;
		this.lastBdaCursorEnd = 0x0E;
	}

	// Memory-mapped VRAM access (0xA0000..0xBFFFF)
	readMem(physAddr: number): number {
		if (physAddr >= 0xA0000 && physAddr < 0xB0000) {
			if (this.isTextFontPlaneAccess()) {
				const off = physAddr - 0xA0000;
				const mapSelect = this.gcRegs[4] & 3;
				return this.planes[mapSelect][off];
			}
			if (this.isPlanarMode() || this.isUnchained256()) {
				const off = physAddr - 0xA0000;
				for (let p = 0; p < 4; p++) {
					this.latch[p] = this.planes[p][off];
				}
				const readMode = (this.gcRegs[5] >> 3) & 1;
				if (readMode === 0) {
					const mapSelect = this.gcRegs[4] & 3;
					return this.latch[mapSelect];
				}
				// Read mode 1: color compare
				const colorCompare = this.gcRegs[2] & 0x0F;
				const colorDontCare = this.gcRegs[7] & 0x0F;
				let result = 0xFF;
				for (let p = 0; p < 4; p++) {
					if ((colorDontCare & (1 << p)) !== 0) {
						const expected = (colorCompare & (1 << p)) ? 0xFF : 0x00;
						result &= ~(this.latch[p] ^ expected);
					}
				}
				return result & 0xFF;
			}
		}
		return this.memory.ram[physAddr];
	}

	writeMem(physAddr: number, value: number): void {
		const v = value & 0xFF;
		this.dirty = true;
		if (physAddr >= 0xA0000 && physAddr < 0xB0000 && this.isTextFontPlaneAccess()) {
			const off = physAddr - 0xA0000;
			const mapMask = this.seqRegs[2] & 0x0F;
			if ((mapMask & 1) !== 0) this.planes[0][off] = v;
			if ((mapMask & 2) !== 0) this.planes[1][off] = v;
			if ((mapMask & 4) !== 0) {
				this.planes[2][off] = v;
				this.customFontLoaded = true;
				this.fontGen++;
			}
			if ((mapMask & 8) !== 0) this.planes[3][off] = v;
			return;
		}
		if (physAddr >= 0xA0000 && physAddr < 0xB0000 && (this.isPlanarMode() || this.isUnchained256())) {
			const off = physAddr - 0xA0000;
			if (off < this.planarDirtyMinOff) this.planarDirtyMinOff = off;
			if (off > this.planarDirtyMaxOff) this.planarDirtyMaxOff = off;

			const mapMask = this.seqRegs[2] & 0x0F;
			if (mapMask === 0) return;

			const writeMode = this.gcRegs[5] & 3;
			const p0 = this.planes[0];
			const p1 = this.planes[1];
			const p2 = this.planes[2];
			const p3 = this.planes[3];
			const latch = this.latch;
			const bitMask = this.gcRegs[8];

			// Fast path 1: Write Mode 1 (latch copy) or bitMask == 0 in any mode (pure latch writeback).
			if (writeMode === 1 || bitMask === 0) {
				if (mapMask === 0x0F) {
					p0[off] = latch[0];
					p1[off] = latch[1];
					p2[off] = latch[2];
					p3[off] = latch[3];
				} else {
					if ((mapMask & 1) !== 0) p0[off] = latch[0];
					if ((mapMask & 2) !== 0) p1[off] = latch[1];
					if ((mapMask & 4) !== 0) p2[off] = latch[2];
					if ((mapMask & 8) !== 0) p3[off] = latch[3];
				}
				return;
			}

			const setReset = this.gcRegs[0] & 0x0F;
			const enableSetReset = this.gcRegs[1] & 0x0F;
			const rotateCount = this.gcRegs[3] & 7;
			const aluOp = (this.gcRegs[3] >> 3) & 3;

			// Fast path 2: Write Mode 0 with no rotate, no set/reset, full bitMask (common direct/AND/OR/XOR blits).
			if (writeMode === 0 && rotateCount === 0 && enableSetReset === 0 && bitMask === 0xFF) {
				if (aluOp === 0) {
					if (mapMask === 0x0F) {
						p0[off] = v;
						p1[off] = v;
						p2[off] = v;
						p3[off] = v;
					} else {
						if ((mapMask & 1) !== 0) p0[off] = v;
						if ((mapMask & 2) !== 0) p1[off] = v;
						if ((mapMask & 4) !== 0) p2[off] = v;
						if ((mapMask & 8) !== 0) p3[off] = v;
					}
					return;
				}
				if (aluOp === 1) {
					if ((mapMask & 1) !== 0) p0[off] = v & latch[0];
					if ((mapMask & 2) !== 0) p1[off] = v & latch[1];
					if ((mapMask & 4) !== 0) p2[off] = v & latch[2];
					if ((mapMask & 8) !== 0) p3[off] = v & latch[3];
					return;
				}
				if (aluOp === 2) {
					if ((mapMask & 1) !== 0) p0[off] = v | latch[0];
					if ((mapMask & 2) !== 0) p1[off] = v | latch[1];
					if ((mapMask & 4) !== 0) p2[off] = v | latch[2];
					if ((mapMask & 8) !== 0) p3[off] = v | latch[3];
					return;
				}
				// aluOp === 3 (XOR)
				if ((mapMask & 1) !== 0) p0[off] = v ^ latch[0];
				if ((mapMask & 2) !== 0) p1[off] = v ^ latch[1];
				if ((mapMask & 4) !== 0) p2[off] = v ^ latch[2];
				if ((mapMask & 8) !== 0) p3[off] = v ^ latch[3];
				return;
			}

			const rotated = rotateCount === 0
				? v
				: (((v >>> rotateCount) | (v << (8 - rotateCount))) & 0xFF);

			// Write Mode 3: rotated CPU byte ANDed with bitMask forms effective mask;
			// Set/Reset is expanded to all 4 planes, combined with latches via ALU op, then masked.
			if (writeMode === 3) {
				const mask = rotated & bitMask;
				const invMask = (~mask) & 0xFF;
				if (aluOp === 0) {
					if ((mapMask & 1) !== 0) p0[off] = ((setReset & 1) !== 0 ? mask : 0) | (latch[0] & invMask);
					if ((mapMask & 2) !== 0) p1[off] = ((setReset & 2) !== 0 ? mask : 0) | (latch[1] & invMask);
					if ((mapMask & 4) !== 0) p2[off] = ((setReset & 4) !== 0 ? mask : 0) | (latch[2] & invMask);
					if ((mapMask & 8) !== 0) p3[off] = ((setReset & 8) !== 0 ? mask : 0) | (latch[3] & invMask);
				} else if (aluOp === 1) {
					if ((mapMask & 1) !== 0) p0[off] = (setReset & 1) !== 0 ? latch[0] : (latch[0] & invMask);
					if ((mapMask & 2) !== 0) p1[off] = (setReset & 2) !== 0 ? latch[1] : (latch[1] & invMask);
					if ((mapMask & 4) !== 0) p2[off] = (setReset & 4) !== 0 ? latch[2] : (latch[2] & invMask);
					if ((mapMask & 8) !== 0) p3[off] = (setReset & 8) !== 0 ? latch[3] : (latch[3] & invMask);
				} else if (aluOp === 2) {
					if ((mapMask & 1) !== 0) p0[off] = (setReset & 1) !== 0 ? (latch[0] | mask) : latch[0];
					if ((mapMask & 2) !== 0) p1[off] = (setReset & 2) !== 0 ? (latch[1] | mask) : latch[1];
					if ((mapMask & 4) !== 0) p2[off] = (setReset & 4) !== 0 ? (latch[2] | mask) : latch[2];
					if ((mapMask & 8) !== 0) p3[off] = (setReset & 8) !== 0 ? (latch[3] | mask) : latch[3];
				} else {
					if ((mapMask & 1) !== 0) p0[off] = (setReset & 1) !== 0 ? (latch[0] ^ mask) : latch[0];
					if ((mapMask & 2) !== 0) p1[off] = (setReset & 2) !== 0 ? (latch[1] ^ mask) : latch[1];
					if ((mapMask & 4) !== 0) p2[off] = (setReset & 4) !== 0 ? (latch[2] ^ mask) : latch[2];
					if ((mapMask & 8) !== 0) p3[off] = (setReset & 8) !== 0 ? (latch[3] ^ mask) : latch[3];
				}
				return;
			}

			const invMask = (~bitMask) & 0xFF;
			for (let p = 0; p < 4; p++) {
				const bit = 1 << p;
				if ((mapMask & bit) === 0) continue;
				const latchByte = latch[p];

				let dataByte: number;
				if (writeMode === 0) {
					if ((enableSetReset & bit) !== 0) {
						dataByte = (setReset & bit) !== 0 ? 0xFF : 0x00;
					} else {
						dataByte = rotated;
					}
				} else {
					// Write Mode 2: CPU bit p expanded to 8 bits (no rotation, no set/reset)
					dataByte = (v & bit) !== 0 ? 0xFF : 0x00;
				}

				// Apply logical operation between dataByte and latchByte
				if (aluOp === 1) dataByte &= latchByte;
				else if (aluOp === 2) dataByte |= latchByte;
				else if (aluOp === 3) dataByte ^= latchByte;

				this.planes[p][off] = (dataByte & bitMask) | (latchByte & invMask);
			}
			return;
		}
		this.memory.ram[physAddr] = v;
	}

	// I/O port handlers (0x3B0..0x3DF)
	in8(port: number): number {
		switch (port) {
			case 0x3BA:
			case 0x3DA: {
				this.attrFlipFlop = false;
				this.statusToggle = (this.statusToggle + 1) & 3;
				// Toggle vertical retrace (bit 3) and display enable (bit 0) so VSync loops never hang.
				return this.statusToggle === 0 ? 0x09 : 0x00;
			}
			case 0x3C0: return this.attrIndex;
			case 0x3C1: {
				const idx = this.attrIndex & 0x1F;
				return idx < 16 ? this.attrPalette[idx] : this.attrRegs[idx];
			}
			case 0x3C4: return this.seqIndex;
			case 0x3C5: return this.seqRegs[this.seqIndex & 7];
			case 0x3C6: return this.dacMask;
			case 0x3C7: return this.dacState;
			case 0x3C8: return this.dacWriteIndex & 0xFF;
			case 0x3C9: {
				const val = this.dac[this.dacReadIndex * 3 + this.dacReadComp];
				this.dacReadComp++;
				if (this.dacReadComp === 3) {
					this.dacReadComp = 0;
					this.dacReadIndex = (this.dacReadIndex + 1) & 0xFF;
				}
				return val;
			}
			case 0x3CA: return 0x00;
			case 0x3CC: return this.miscOutput;
			case 0x3CE: return this.gcIndex;
			case 0x3CF: return this.gcRegs[this.gcIndex & 15];
			case 0x3B4:
			case 0x3D4: return this.crtcIndex;
			case 0x3B5:
			case 0x3D5: return this.crtcRegs[this.crtcIndex & 31];
			default: return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		switch (port) {
			case 0x3C0: {
				if (!this.attrFlipFlop) {
					this.attrIndex = v & 0x3F;
				} else {
					const idx = this.attrIndex & 0x1F;
					if (idx < 16) {
						this.attrPalette[idx] = v & 0x3F;
						this.paletteGen++;
					} else {
						this.attrRegs[idx] = v;
						if (idx === 0x10 || idx === 0x12 || idx === 0x14) this.paletteGen++;
					}
					this.dirty = true;
				}
				this.attrFlipFlop = !this.attrFlipFlop;
				return;
			}
			case 0x3C2: this.miscOutput = v; this.dirty = true; return;
			case 0x3C4: this.seqIndex = v & 7; return;
			case 0x3C5: {
				const idx = this.seqIndex & 7;
				this.seqRegs[idx] = v;
				if (idx === 1 && this.isTextMode()) {
					this.syncTextDimensions();
				} else if (idx === 3) {
					this.fontGen++;
				}
				this.dirty = true;
				return;
			}
			case 0x3C6: this.dacMask = v; this.paletteGen++; this.dirty = true; return;
			case 0x3C7: this.dacReadIndex = v; this.dacReadComp = 0; this.dacState = 0x03; return;
			case 0x3C8: this.dacWriteIndex = v; this.dacWriteComp = 0; this.dacState = 0x00; return;
			case 0x3C9: {
				this.dac[this.dacWriteIndex * 3 + this.dacWriteComp] = v & 0x3F;
				this.dacDirty = true;
				this.dac32Dirty = true;
				this.paletteGen++;
				this.dirty = true;
				this.dacWriteComp++;
				if (this.dacWriteComp === 3) {
					this.dacWriteComp = 0;
					this.dacWriteIndex = (this.dacWriteIndex + 1) & 0xFF;
				}
				return;
			}
			case 0x3CE: this.gcIndex = v & 15; return;
			case 0x3CF: {
				const idx = this.gcIndex & 15;
				this.gcRegs[idx] = v;
				if (idx === 6) this.dirty = true;
				return;
			}
			case 0x3B4:
			case 0x3D4: this.crtcIndex = v & 31; return;
			case 0x3B5:
			case 0x3D5: {
				const idx = this.crtcIndex & 31;
				this.crtcRegs[idx] = v;
				if (idx === 0x09 && this.isTextMode()) {
					this.syncTextDimensions();
				} else if (idx === 0x0A || idx === 0x0B) {
					this.lastBdaCursorStart = this.memory.ram[BDA_CURSOR_SHAPE + 1];
					this.lastBdaCursorEnd = this.memory.ram[BDA_CURSOR_SHAPE];
				} else if (idx === 0x0E || idx === 0x0F) {
					const page = this.memory.ram[BDA_ACTIVE_PAGE] & 7;
					this.lastBdaCursorCol = this.memory.ram[BDA_CURSOR_POS + page * 2];
					this.lastBdaCursorRow = this.memory.ram[BDA_CURSOR_POS + page * 2 + 1];
				}
				this.dirty = true;
				return;
			}
			case 0x3D9: {
				this.cgaBackground = v & 0x0F;
				this.cgaIntensity = (v >> 4) & 1;
				this.cgaPalette = (v >> 5) & 1;
				this.dirty = true;
				return;
			}
		}
	}

	setCgaPalette(bh: number, bl: number): void {
		if (bh === 0) {
			this.cgaBackground = bl & 0x0F;
			this.cgaIntensity = (bl >> 4) & 1;
		} else if (bh === 1) {
			this.cgaPalette = bl & 1;
		}
		this.dirty = true;
	}

	plotPixel(x: number, y: number, color: number): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
		this.dirty = true;
		const xorMode = (color & 0x80) !== 0;
		const c = color & 0x7F;

		if (this.mode === 0x13) {
			const addr = 0xA0000 + y * 320 + x;
			this.memory.ram[addr] = xorMode ? (this.memory.ram[addr] ^ (color & 0xFF)) : (color & 0xFF);
			return;
		}
		if (this.mode === 0x06) {
			const bank = (y & 1) ? 0x2000 : 0x0000;
			const addr = 0xB8000 + bank + (y >> 1) * 80 + (x >> 3);
			const bit = 0x80 >> (x & 7);
			if (xorMode) {
				if (c & 1) this.memory.ram[addr] ^= bit;
			} else if (c & 1) {
				this.memory.ram[addr] |= bit;
			} else {
				this.memory.ram[addr] &= ~bit;
			}
			return;
		}
		if (this.mode === 0x04 || this.mode === 0x05) {
			const bank = (y & 1) ? 0x2000 : 0x0000;
			const addr = 0xB8000 + bank + (y >> 1) * 80 + (x >> 2);
			const shift = (3 - (x & 3)) * 2;
			const mask = 0x03 << shift;
			const val = (c & 0x03) << shift;
			if (xorMode) {
				this.memory.ram[addr] ^= val;
			} else {
				this.memory.ram[addr] = (this.memory.ram[addr] & ~mask) | val;
			}
			return;
		}
		if (this.isPlanarMode()) {
			const stride = this.width >> 3;
			const off = y * stride + (x >> 3);
			const bit = 0x80 >> (x & 7);
			for (let p = 0; p < 4; p++) {
				const pOn = (c & (1 << p)) !== 0;
				if (xorMode) {
					if (pOn) this.planes[p][off] ^= bit;
				} else if (pOn) {
					this.planes[p][off] |= bit;
				} else {
					this.planes[p][off] &= ~bit;
				}
			}
		}
	}

	readPixel(x: number, y: number): number {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
		if (this.mode === 0x13) {
			return this.memory.ram[0xA0000 + y * 320 + x];
		}
		if (this.mode === 0x06) {
			const bank = (y & 1) ? 0x2000 : 0x0000;
			const addr = 0xB8000 + bank + (y >> 1) * 80 + (x >> 3);
			const bit = 0x80 >> (x & 7);
			return (this.memory.ram[addr] & bit) ? 1 : 0;
		}
		if (this.mode === 0x04 || this.mode === 0x05) {
			const bank = (y & 1) ? 0x2000 : 0x0000;
			const addr = 0xB8000 + bank + (y >> 1) * 80 + (x >> 2);
			const shift = (3 - (x & 3)) * 2;
			return (this.memory.ram[addr] >> shift) & 0x03;
		}
		if (this.isPlanarMode()) {
			const stride = this.width >> 3;
			const off = y * stride + (x >> 3);
			const bit = 0x80 >> (x & 7);
			let color = 0;
			for (let p = 0; p < 4; p++) {
				if (this.planes[p][off] & bit) color |= 1 << p;
			}
			return color;
		}
		return 0;
	}

	private refreshDac32(): Uint32Array {
		// Always scan the 256-entry 6-bit DAC so direct writes (e.g. BIOS INT 10h AX=1010h/1012h)
		// cannot leave dac32 or planar/text palette caches stale.
		const dac = this.dac;
		const dac32 = this.dac32;
		let changed = this.dac32Dirty;
		for (let i = 0; i < 256; i++) {
			const di = i * 3;
			const r = dac6To8(dac[di]);
			const g = dac6To8(dac[di + 1]);
			const b = dac6To8(dac[di + 2]);
			const col = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
			if (dac32[i] !== col) {
				dac32[i] = col;
				changed = true;
			}
		}
		this.dac32Dirty = false;
		if (changed) {
			this.paletteGen++;
		}
		return dac32;
	}

	private resolvePal16(prevPal16: Uint32Array): Uint32Array {
		const dac = this.dac;
		const planeEnable = this.attrRegs[0x12] & 0x0F;
		const p54s = (this.attrRegs[0x10] & 0x80) !== 0;
		const colorSelectHi = (this.attrRegs[0x14] & 0x0C) << 4;
		const colorSelectFull = (this.attrRegs[0x14] & 0x0F) << 4;
		const dacMask = this.dacMask;
		const pal16 = this.pal16;
		let palChanged = false;
		for (let c = 0; c < 16; c++) {
			const rawAttr = this.attrPalette[c & planeEnable] & 0x3F;
			const dacIdx = (p54s ? ((rawAttr & 0x0F) | colorSelectFull) : (rawAttr | colorSelectHi)) & dacMask;
			const di = dacIdx * 3;
			const col32 = (0xFF000000 | (dac6To8(dac[di + 2]) << 16) | (dac6To8(dac[di + 1]) << 8) | dac6To8(dac[di])) >>> 0;
			pal16[c] = col32;
			if (prevPal16[c] !== col32) {
				prevPal16[c] = col32;
				palChanged = true;
			}
		}
		if (palChanged) {
			this.paletteGen++;
		}
		return pal16;
	}

	private resolveRenderTarget(
		w: number,
		h: number,
		target?: Uint8ClampedArray | Uint8Array,
	): { out: Uint8ClampedArray; out32: Uint32Array; copyToUnaligned: Uint8ClampedArray | null } {
		const pixelCount = w * h;
		const needed = pixelCount * 4;
		if (target && target.length >= needed) {
			const view =
				target instanceof Uint8ClampedArray
					? (target.length === needed ? target : target.subarray(0, needed))
					: new Uint8ClampedArray(target.buffer, target.byteOffset, needed);
			if ((view.byteOffset & 3) === 0) {
				return {
					out: view,
					out32: new Uint32Array(view.buffer, view.byteOffset, pixelCount),
					copyToUnaligned: null,
				};
			}
			if (this.rgbaBuffer.length !== needed) {
				this.rgbaBuffer = new Uint8ClampedArray(needed);
				this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
			}
			return { out: view, out32: this.rgba32, copyToUnaligned: view };
		}
		if (this.rgbaBuffer.length !== needed) {
			this.rgbaBuffer = new Uint8ClampedArray(needed);
			this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
		}
		return { out: this.rgbaBuffer, out32: this.rgba32, copyToUnaligned: null };
	}

	renderRgba(target?: Uint8ClampedArray | Uint8Array, nowMs?: number): VideoFrame {
		this.blinkTick++;
		this.dirty = false;

		// SEQ[1] bit 5 (Screen Disable): blank video output to opaque black.
		if ((this.seqRegs[1] & 0x20) !== 0) {
			if (this.isTextMode()) {
				this.syncTextDimensions();
			}
			this.invalidateTextCache();
			this.prevPlanarMode = -1;
			const w = this.width;
			const h = this.height;
			const { out, out32, copyToUnaligned } = this.resolveRenderTarget(w, h, target);
			out32.fill(0xFF000000);
			if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		if (this.mode === 0x13) {
			this.invalidateTextCache();
			const mask = this.dacMask;
			const dac32 = this.refreshDac32();
			const startAddr = ((this.crtcRegs[0x0C] << 8) | this.crtcRegs[0x0D]) & 0xFFFF;
			const lineCompare =
				this.crtcRegs[0x18] |
				((this.crtcRegs[0x07] & 0x10) << 4) |
				((this.crtcRegs[0x09] & 0x40) << 3);
			const maxScan = (this.crtcRegs[0x09] & 0x1F) + 1;
			const scanDouble = (this.crtcRegs[0x09] & 0x80) !== 0 ? 2 : 1;
			const scanDiv = Math.max(1, maxScan * scanDouble);
			const splitRow = Math.floor((lineCompare + 1) / scanDiv);
			const pelPan = (this.attrRegs[0x13] & 0x07) >> 1;
			const ppm = (this.attrRegs[0x10] & 0x20) !== 0;

			if (this.isUnchained256()) {
				// Mode X unchained 256-color planar VGA (320x200, 320x240, 320x400, 320x480)
				const vDispEnd =
					(this.crtcRegs[0x12] |
						((this.crtcRegs[0x07] & 0x02) << 7) |
						((this.crtcRegs[0x07] & 0x40) << 3)) + 1;
				const computedH = Math.floor(vDispEnd / scanDiv);
				const targetH =
					computedH >= 100 && computedH <= 600
						? computedH
						: ((this.crtcRegs[0x09] & 0x1F) === 0 ? 400 : 200);
				const rowStride = this.crtcRegs[0x13] > 0 ? this.crtcRegs[0x13] * 2 : 80;
				this.width = 320;
				this.height = targetH;
				const { out, out32, copyToUnaligned } = this.resolveRenderTarget(320, targetH, target);
				const p0 = this.planes[0];
				const p1 = this.planes[1];
				const p2 = this.planes[2];
				const p3 = this.planes[3];
				for (let y = 0; y < targetH; y++) {
					const inSplit = y >= splitRow;
					const rowBase = inSplit ? (y - splitRow) * rowStride : startAddr + y * rowStride;
					const activePan = inSplit && ppm ? 0 : pelPan;
					let dst = y * 320;
					if (activePan === 0) {
						for (let bx = 0; bx < 80; bx++) {
							const off = (rowBase + bx) & 0xFFFF;
							out32[dst++] = dac32[p0[off] & mask];
							out32[dst++] = dac32[p1[off] & mask];
							out32[dst++] = dac32[p2[off] & mask];
							out32[dst++] = dac32[p3[off] & mask];
						}
					} else {
						for (let x = 0; x < 320; x++) {
							const srcX = x + activePan;
							const off = (rowBase + (srcX >> 2)) & 0xFFFF;
							out32[dst++] = dac32[this.planes[srcX & 3][off] & mask];
						}
					}
				}
				if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
				return { width: 320, height: targetH, mode: this.mode, rgba: out };
			}

			// 320x200 256-color linear VGA (Chain-4 = 1)
			const rowStride = this.crtcRegs[0x13] > 0 ? this.crtcRegs[0x13] * 8 : 320;
			this.width = 320;
			this.height = 200;
			const { out, out32, copyToUnaligned } = this.resolveRenderTarget(320, 200, target);
			const ram = this.memory.ram;
			if (startAddr === 0 && rowStride === 320 && splitRow >= 200 && pelPan === 0) {
				const wasm = getDriverWasm();
				if (wasm !== null) {
					wasm.blitPal8Span(ram, 0xA0000, dac32, out32, 0, 64000, mask);
				} else if (mask === 0xFF) {
					for (let i = 0; i < 64000; i++) {
						out32[i] = dac32[ram[0xA0000 + i]];
					}
				} else {
					for (let i = 0; i < 64000; i++) {
						out32[i] = dac32[ram[0xA0000 + i] & mask];
					}
				}
			} else {
				const baseBytes = startAddr * 4;
				for (let y = 0; y < 200; y++) {
					const inSplit = y >= splitRow;
					const rowBase = inSplit ? (y - splitRow) * rowStride : baseBytes + y * rowStride;
					const activePan = inSplit && ppm ? 0 : pelPan;
					let dst = y * 320;
					for (let x = 0; x < 320; x++) {
						const off = (rowBase + x + activePan) & 0xFFFF;
						out32[dst++] = dac32[ram[0xA0000 + off] & mask];
					}
				}
			}
			if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
			return { width: 320, height: 200, mode: this.mode, rgba: out };
		}

		if (this.isTextMode()) {
			// Text modes (00h..03h, 07h): authentic IBM VGA 9x16 (720x400) or 8x8 (640x400)
			// with LGE 9th-column duplication (0xC0..0xDF), CRTC cursor, blink/bright BG,
			// custom Plane 2 fonts, and dirty-cell diffing.
			const { cols, rows, charWidth, charHeight } = this.syncTextDimensions();
			const tw = this.width;
			const th = this.height;
			const { out, out32, copyToUnaligned } = this.resolveRenderTarget(tw, th, target);

			const pal16 = this.resolvePal16(this.prevTextPal16);

			const ram = this.memory.ram;
			const page = ram[BDA_ACTIVE_PAGE] & 7;
			const bdaCol = ram[BDA_CURSOR_POS + page * 2];
			const bdaRow = ram[BDA_CURSOR_POS + page * 2 + 1];
			const bdaEnd = ram[BDA_CURSOR_SHAPE];
			const bdaStart = ram[BDA_CURSOR_SHAPE + 1];

			// Sync BIOS BDA cursor writes into hardware CRTC cursor registers when BDA changed.
			if (bdaCol !== this.lastBdaCursorCol || bdaRow !== this.lastBdaCursorRow) {
				this.lastBdaCursorCol = bdaCol;
				this.lastBdaCursorRow = bdaRow;
				const pos = (bdaRow * cols + bdaCol) & 0xFFFF;
				this.crtcRegs[0x0E] = (pos >> 8) & 0xFF;
				this.crtcRegs[0x0F] = pos & 0xFF;
			}
			if (bdaStart !== this.lastBdaCursorStart || bdaEnd !== this.lastBdaCursorEnd) {
				this.lastBdaCursorStart = bdaStart;
				this.lastBdaCursorEnd = bdaEnd;
				const hidden = bdaStart & 0x20;
				let s = bdaStart & 0x1F;
				let e = bdaEnd & 0x1F;
				if (charHeight === 16 && s <= 7 && e <= 7 && (s > 0 || e > 0)) {
					s = Math.min(15, s * 2);
					e = Math.min(15, e * 2 + 1);
				}
				this.crtcRegs[0x0A] = hidden | (s & 0x1F);
				this.crtcRegs[0x0B] = e & 0x1F;
			}

			const startAddr = ((this.crtcRegs[0x0C] << 8) | this.crtcRegs[0x0D]) & 0xFFFF;
			const crtcCurPos = ((this.crtcRegs[0x0E] << 8) | this.crtcRegs[0x0F]) & 0xFFFF;
			const curStartReg = this.crtcRegs[0x0A];
			const curEndReg = this.crtcRegs[0x0B];
			const curHidden = (curStartReg & 0x20) !== 0;
			const curStart = curStartReg & 0x1F;
			const curEnd = curEndReg & 0x1F;
			const clockMs =
				nowMs !== undefined
					? nowMs
					: typeof performance !== 'undefined'
						? performance.now()
						: Date.now();
			const blinkOn = (Math.floor(clockMs / CURSOR_BLINK_HALF_PERIOD_MS) & 1) === 0;
			const totalCells = cols * rows;
			const curCell = crtcCurPos - startAddr;
			const curVisible =
				!curHidden && blinkOn && curStart <= curEnd && curCell >= 0 && curCell < totalCells;

			const lge = (this.attrRegs[0x10] & 0x04) !== 0;
			const blinkEnabled = (this.attrRegs[0x10] & 0x08) !== 0;
			const vramBase = this.mode === 0x07 || ((this.gcRegs[6] >> 2) & 3) === 2 ? 0xB0000 : 0xB8000;
			const targetBuf = copyToUnaligned !== null ? this.rgbaBuffer.buffer : out.buffer;
			const targetOff = copyToUnaligned !== null ? 0 : out.byteOffset;

			const fullRedraw =
				this.prevTextCells.length !== totalCells ||
				this.prevTextCols !== cols ||
				this.prevTextRows !== rows ||
				this.prevCharWidth !== charWidth ||
				this.prevCharHeight !== charHeight ||
				this.prevLge !== lge ||
				this.prevBlinkEnabled !== blinkEnabled ||
				this.prevFontGen !== this.fontGen ||
				this.prevStartAddr !== startAddr ||
				this.prevVramBase !== vramBase ||
				this.prevPaletteGen !== this.paletteGen ||
				this.prevTargetBuffer !== targetBuf ||
				this.prevTargetOffset !== targetOff;

			if (this.prevTextCells.length !== totalCells) {
				this.prevTextCells = new Uint16Array(totalCells);
			}

			const cursorChanged =
				curCell !== this.prevCursorPos ||
				curVisible !== this.prevCursorVisible ||
				curStart !== this.prevCursorStart ||
				curEnd !== this.prevCursorEnd;
			const blinkPhaseChanged = blinkEnabled && blinkOn !== this.prevBlinkOn;
			const oldCurCell = this.prevCursorVisible ? this.prevCursorPos : -1;
			const newCurCell = curVisible ? curCell : -1;

			const prevCells = this.prevTextCells;
			const usePlane2Font = this.customFontLoaded;
			const fontPlane = this.planes[2];
			const seq3 = this.seqRegs[3];
			const slotB = ((seq3 & 0x03) << 1) | ((seq3 & 0x10) >> 4);
			const slotA = ((seq3 & 0x0C) >> 1) | ((seq3 & 0x20) >> 5);
			const mapBaseB = ((slotB & 3) * 0x4000) + ((slotB & 4) !== 0 ? 0x2000 : 0);
			const mapBaseA = ((slotA & 3) * 0x4000) + ((slotA & 4) !== 0 ? 0x2000 : 0);
			const font = charHeight === 16 ? FONT_8X16 : FONT_8X8_FLAT;
			const fontShift = charHeight === 16 ? 4 : 3;
			let redrawn = 0;
			let dirtyY0 = th;
			let dirtyY1 = 0;

			for (let row = 0; row < rows; row++) {
				const rowCellBase = row * cols;
				const rowPixelY = row * charHeight;
				for (let col = 0; col < cols; col++) {
					const cellIdx = rowCellBase + col;
					const cellAddr = vramBase + (((startAddr + cellIdx) * 2) & 0x7FFF);
					const ch = ram[cellAddr];
					const attr = ram[cellAddr + 1];
					const cellWord = (attr << 8) | ch;
					const cellBlinks = blinkEnabled && (attr & 0x80) !== 0;

					if (
						!fullRedraw &&
						prevCells[cellIdx] === cellWord &&
						(!blinkPhaseChanged || !cellBlinks) &&
						(!cursorChanged || (cellIdx !== oldCurCell && cellIdx !== newCurCell))
					) {
						continue;
					}

					prevCells[cellIdx] = cellWord;
					redrawn++;
					if (rowPixelY < dirtyY0) dirtyY0 = rowPixelY;
					if (rowPixelY + charHeight > dirtyY1) dirtyY1 = rowPixelY + charHeight;

					const fg32 = pal16[attr & 0x0F];
					const bg32 = pal16[blinkEnabled ? ((attr >> 4) & 0x07) : ((attr >> 4) & 0x0F)];
					const glyphFg32 = cellBlinks && !blinkOn ? bg32 : fg32;
					const glyphOff = usePlane2Font
						? (((attr & 0x08) !== 0 ? mapBaseA : mapBaseB) + (ch << 5))
						: (ch << fontShift);
					const isCursor = curVisible && cellIdx === curCell;
					const dup9 = charWidth === 9 && lge && ch >= 0xC0 && ch <= 0xDF;
					const colPixelX = col * charWidth;

					for (let gy = 0; gy < charHeight; gy++) {
						let dst = (rowPixelY + gy) * tw + colPixelX;
						if (isCursor && gy >= curStart && gy <= curEnd) {
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							out32[dst++] = fg32;
							if (charWidth === 9) out32[dst] = fg32;
						} else {
							const bits = usePlane2Font
								? fontPlane[(glyphOff + gy) & 0xFFFF]
								: font[glyphOff + gy];
							out32[dst++] = (bits & 0x80) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x40) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x20) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x10) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x08) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x04) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x02) ? glyphFg32 : bg32;
							out32[dst++] = (bits & 0x01) ? glyphFg32 : bg32;
							if (charWidth === 9) {
								out32[dst] = dup9 && (bits & 0x01) ? glyphFg32 : bg32;
							}
						}
					}
				}
			}

			this.prevTextCols = cols;
			this.prevTextRows = rows;
			this.prevCharWidth = charWidth;
			this.prevCharHeight = charHeight;
			this.prevLge = lge;
			this.prevBlinkEnabled = blinkEnabled;
			this.prevBlinkOn = blinkOn;
			this.prevFontGen = this.fontGen;
			this.prevStartAddr = startAddr;
			this.prevVramBase = vramBase;
			this.prevPaletteGen = this.paletteGen;
			this.prevCursorPos = curCell;
			this.prevCursorVisible = curVisible;
			this.prevCursorStart = curStart;
			this.prevCursorEnd = curEnd;
			this.prevTargetBuffer = targetBuf;
			this.prevTargetOffset = targetOff;
			this.lastTextRedrawnCells = redrawn;
			this.lastTextDirtyY0 = redrawn > 0 ? dirtyY0 : 0;
			this.lastTextDirtyY1 = redrawn > 0 ? dirtyY1 : 0;

			if (copyToUnaligned !== null && redrawn > 0) copyToUnaligned.set(this.rgbaBuffer);
			return { width: tw, height: th, mode: this.mode, rgba: out };
		}

		this.invalidateTextCache();
		const w = this.width;
		const h = this.height;
		const { out, out32, copyToUnaligned } = this.resolveRenderTarget(w, h, target);

		if (this.mode === 0x06) {
			// 640x200 2-color CGA high-res: background is black, foreground is 0x3D9 bits 0..3 (default bright white 15)
			const fg = EGA_PALETTE_16_U32[this.cgaBackground & 0x0F];
			const bg = EGA_PALETTE_16_U32[0];
			const ram = this.memory.ram;
			for (let y = 0; y < 200; y++) {
				const bank = (y & 1) ? 0x2000 : 0x0000;
				const rowBase = 0xB8000 + bank + (y >> 1) * 80;
				let dst = y * 640;
				for (let bx = 0; bx < 80; bx++) {
					const byte = ram[rowBase + bx];
					out32[dst++] = (byte & 0x80) ? fg : bg;
					out32[dst++] = (byte & 0x40) ? fg : bg;
					out32[dst++] = (byte & 0x20) ? fg : bg;
					out32[dst++] = (byte & 0x10) ? fg : bg;
					out32[dst++] = (byte & 0x08) ? fg : bg;
					out32[dst++] = (byte & 0x04) ? fg : bg;
					out32[dst++] = (byte & 0x02) ? fg : bg;
					out32[dst++] = (byte & 0x01) ? fg : bg;
				}
			}
			if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		if (this.mode === 0x04 || this.mode === 0x05) {
			// 320x200 4-color CGA (respects 0x3D9 background, intensity bit 4, and palette bit 5)
			const hi = this.cgaIntensity ? 8 : 0;
			const pal = this.mode === 0x05
				? [this.cgaBackground, 3 | hi, 4 | hi, 7 | hi]
				: this.cgaPalette === 1
					? [this.cgaBackground, 3 | hi, 5 | hi, 7 | hi]
					: [this.cgaBackground, 2 | hi, 4 | hi, 6 | hi];
			const c0 = EGA_PALETTE_16_U32[pal[0] & 0x0F];
			const c1 = EGA_PALETTE_16_U32[pal[1] & 0x0F];
			const c2 = EGA_PALETTE_16_U32[pal[2] & 0x0F];
			const c3 = EGA_PALETTE_16_U32[pal[3] & 0x0F];
			const cgaColors = [c0, c1, c2, c3];
			const ram = this.memory.ram;
			for (let y = 0; y < 200; y++) {
				const bank = (y & 1) ? 0x2000 : 0x0000;
				const rowBase = 0xB8000 + bank + (y >> 1) * 80;
				let dst = y * 320;
				for (let bx = 0; bx < 80; bx++) {
					const byte = ram[rowBase + bx];
					out32[dst++] = cgaColors[(byte >> 6) & 3];
					out32[dst++] = cgaColors[(byte >> 4) & 3];
					out32[dst++] = cgaColors[(byte >> 2) & 3];
					out32[dst++] = cgaColors[byte & 3];
				}
			}
			if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		if (this.isPlanarMode()) {
			// EGA/VGA 16-color planar (0Dh/0Eh/10h/12h)
			const stride = w >> 3;
			const crtcOffset = this.crtcRegs[0x13];
			const rowStride = crtcOffset > 0 ? crtcOffset * 2 : stride;
			const startAddr = ((this.crtcRegs[0x0C] << 8) | this.crtcRegs[0x0D]) & 0xFFFF;
			const lineCompare =
				this.crtcRegs[0x18] |
				((this.crtcRegs[0x07] & 0x10) << 4) |
				((this.crtcRegs[0x09] & 0x40) << 3);
			const maxScan = (this.crtcRegs[0x09] & 0x1F) + 1;
			const scanDouble = (this.crtcRegs[0x09] & 0x80) !== 0 ? 2 : 1;
			const scanDiv = Math.max(1, maxScan * scanDouble);
			const splitRow = Math.floor((lineCompare + 1) / scanDiv);
			const pelPan = this.attrRegs[0x13] & 0x07;
			const ppm = (this.attrRegs[0x10] & 0x20) !== 0;

			const pal16 = this.resolvePal16(this.prevPlanarPal16);

			const targetBuf = copyToUnaligned !== null ? this.rgbaBuffer.buffer : out.buffer;
			const targetOff = copyToUnaligned !== null ? 0 : out.byteOffset;
			const fullRedraw =
				this.prevPlanarMode !== this.mode ||
				this.prevPlanarStartAddr !== startAddr ||
				this.prevPlanarRowStride !== rowStride ||
				this.prevPlanarPaletteGen !== this.paletteGen ||
				this.prevPlanarLineCompare !== lineCompare ||
				this.prevPlanarPelPan !== pelPan ||
				this.prevPlanarPpm !== ppm ||
				this.prevPlanarTargetBuffer !== targetBuf ||
				this.prevPlanarTargetOffset !== targetOff;

			let y0 = 0;
			let y1 = h;
			if (!fullRedraw) {
				if (this.planarDirtyMinOff > this.planarDirtyMaxOff) {
					this.lastPlanarDirtyY0 = 0;
					this.lastPlanarDirtyY1 = 0;
					return { width: w, height: h, mode: this.mode, rgba: out };
				}
				// Convert dirty VRAM byte range to scanline bounds (handles 64 KiB wrap-around safely).
				if (startAddr === 0 && splitRow >= h && rowStride > 0) {
					y0 = Math.max(0, Math.min(h, Math.floor(this.planarDirtyMinOff / rowStride)));
					y1 = Math.max(y0, Math.min(h, Math.floor(this.planarDirtyMaxOff / rowStride) + 1));
				}
			}

			this.planarDirtyMinOff = 0x10000;
			this.planarDirtyMaxOff = -1;
			this.prevPlanarMode = this.mode;
			this.prevPlanarStartAddr = startAddr;
			this.prevPlanarRowStride = rowStride;
			this.prevPlanarPaletteGen = this.paletteGen;
			this.prevPlanarLineCompare = lineCompare;
			this.prevPlanarPelPan = pelPan;
			this.prevPlanarPpm = ppm;
			this.prevPlanarTargetBuffer = targetBuf;
			this.prevPlanarTargetOffset = targetOff;
			this.lastPlanarDirtyY0 = y0;
			this.lastPlanarDirtyY1 = y1;

			if (y1 > y0) {
				const rowsToBlit = y1 - y0;
				const wasm = getDriverWasm();
				if (wasm !== null && rowStride === stride && splitRow >= h && pelPan === 0) {
					const sliceStartAddr = (startAddr + y0 * stride) & 0xFFFF;
					const sliceOut = y0 === 0 && y1 === h ? out32 : out32.subarray(y0 * w, y1 * w);
					wasm.blitVgaPlanar4Frame(this.planes, sliceStartAddr, rowsToBlit * stride, pal16, sliceOut);
				} else {
					const plane0 = this.planes[0];
					const plane1 = this.planes[1];
					const plane2 = this.planes[2];
					const plane3 = this.planes[3];
					for (let y = y0; y < y1; y++) {
						const inSplit = y >= splitRow;
						const rowOff = (inSplit ? (y - splitRow) * rowStride : startAddr + y * rowStride) & 0xFFFF;
						const activePan = inSplit && ppm ? 0 : pelPan;
						let dst = y * w;
						if (activePan === 0) {
							for (let bx = 0; bx < stride; bx++) {
								const off = (rowOff + bx) & 0xFFFF;
								const p0 = plane0[off];
								const p1 = plane1[off];
								const p2 = plane2[off];
								const p3 = plane3[off];
								out32[dst++] = pal16[((p0 >> 7) & 1) | (((p1 >> 7) & 1) << 1) | (((p2 >> 7) & 1) << 2) | (((p3 >> 7) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 6) & 1) | (((p1 >> 6) & 1) << 1) | (((p2 >> 6) & 1) << 2) | (((p3 >> 6) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 5) & 1) | (((p1 >> 5) & 1) << 1) | (((p2 >> 5) & 1) << 2) | (((p3 >> 5) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 4) & 1) | (((p1 >> 4) & 1) << 1) | (((p2 >> 4) & 1) << 2) | (((p3 >> 4) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 3) & 1) | (((p1 >> 3) & 1) << 1) | (((p2 >> 3) & 1) << 2) | (((p3 >> 3) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 2) & 1) | (((p1 >> 2) & 1) << 1) | (((p2 >> 2) & 1) << 2) | (((p3 >> 2) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 1) & 1) | (((p1 >> 1) & 1) << 1) | (((p2 >> 1) & 1) << 2) | (((p3 >> 1) & 1) << 3)];
								out32[dst++] = pal16[(p0 & 1) | ((p1 & 1) << 1) | ((p2 & 1) << 2) | ((p3 & 1) << 3)];
							}
						} else {
							const rShift = 8 - activePan;
							for (let bx = 0; bx < stride; bx++) {
								const off0 = (rowOff + bx) & 0xFFFF;
								const off1 = (rowOff + bx + 1) & 0xFFFF;
								const p0 = ((plane0[off0] << activePan) | (plane0[off1] >>> rShift)) & 0xFF;
								const p1 = ((plane1[off0] << activePan) | (plane1[off1] >>> rShift)) & 0xFF;
								const p2 = ((plane2[off0] << activePan) | (plane2[off1] >>> rShift)) & 0xFF;
								const p3 = ((plane3[off0] << activePan) | (plane3[off1] >>> rShift)) & 0xFF;
								out32[dst++] = pal16[((p0 >> 7) & 1) | (((p1 >> 7) & 1) << 1) | (((p2 >> 7) & 1) << 2) | (((p3 >> 7) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 6) & 1) | (((p1 >> 6) & 1) << 1) | (((p2 >> 6) & 1) << 2) | (((p3 >> 6) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 5) & 1) | (((p1 >> 5) & 1) << 1) | (((p2 >> 5) & 1) << 2) | (((p3 >> 5) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 4) & 1) | (((p1 >> 4) & 1) << 1) | (((p2 >> 4) & 1) << 2) | (((p3 >> 4) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 3) & 1) | (((p1 >> 3) & 1) << 1) | (((p2 >> 3) & 1) << 2) | (((p3 >> 3) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 2) & 1) | (((p1 >> 2) & 1) << 1) | (((p2 >> 2) & 1) << 2) | (((p3 >> 2) & 1) << 3)];
								out32[dst++] = pal16[((p0 >> 1) & 1) | (((p1 >> 1) & 1) << 1) | (((p2 >> 1) & 1) << 2) | (((p3 >> 1) & 1) << 3)];
								out32[dst++] = pal16[(p0 & 1) | ((p1 & 1) << 1) | ((p2 & 1) << 2) | ((p3 & 1) << 3)];
							}
						}
					}
				}
			}
			if (copyToUnaligned !== null && y1 > y0) copyToUnaligned.set(this.rgbaBuffer);
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
		return { width: w, height: h, mode: this.mode, rgba: out };
	}

	exportState(): {
		mode: number;
		width: number;
		height: number;
		textCols: number;
		textRows: number;
		latch: number[];
		dac: Uint8Array;
		dacWriteIndex: number;
		dacWriteComp: number;
		dacReadIndex: number;
		dacReadComp: number;
		dacMask: number;
		miscOutput: number;
		seqIndex: number;
		seqRegs: number[];
		gcIndex: number;
		gcRegs: number[];
		crtcIndex: number;
		crtcRegs: number[];
		attrIndex: number;
		attrFlipFlop: boolean;
		attrPalette: number[];
		attrRegs: number[];
		cgaPalette: number;
		cgaIntensity: number;
		cgaBackground: number;
		statusToggle: number;
		blinkTick: number;
	} {
		return {
			mode: this.mode & 0xFF,
			width: this.width,
			height: this.height,
			textCols: this.textCols,
			textRows: this.textRows,
			latch: Array.from(this.latch),
			dac: new Uint8Array(this.dac),
			dacWriteIndex: this.dacWriteIndex & 0xFF,
			dacWriteComp: this.dacWriteComp,
			dacReadIndex: this.dacReadIndex & 0xFF,
			dacReadComp: this.dacReadComp,
			dacMask: this.dacMask & 0xFF,
			miscOutput: this.miscOutput & 0xFF,
			seqIndex: this.seqIndex & 0xFF,
			seqRegs: Array.from(this.seqRegs),
			gcIndex: this.gcIndex & 0xFF,
			gcRegs: Array.from(this.gcRegs),
			crtcIndex: this.crtcIndex & 0xFF,
			crtcRegs: Array.from(this.crtcRegs),
			attrIndex: this.attrIndex & 0xFF,
			attrFlipFlop: this.attrFlipFlop,
			attrPalette: Array.from(this.attrPalette),
			attrRegs: Array.from(this.attrRegs),
			cgaPalette: this.cgaPalette,
			cgaIntensity: this.cgaIntensity,
			cgaBackground: this.cgaBackground,
			statusToggle: this.statusToggle,
			blinkTick: this.blinkTick,
		};
	}

	importState(state: ReturnType<VgaController['exportState']>): void {
		this.mode = state.mode & 0xFF;
		this.width = state.width;
		this.height = state.height;
		this.textCols = state.textCols;
		this.textRows = state.textRows;
		this.dynamicTextRows = this.isTextMode() && this.textRows > 25 && this.getTextCharHeight() > 8 ? this.textRows : null;
		for (let i = 0; i < 4; i++) this.latch[i] = (state.latch[i] ?? 0) & 0xFF;
		this.dac.set(state.dac.subarray(0, Math.min(this.dac.length, state.dac.length)));
		this.dacWriteIndex = state.dacWriteIndex & 0xFF;
		this.dacWriteComp = state.dacWriteComp;
		this.dacReadIndex = state.dacReadIndex & 0xFF;
		this.dacReadComp = state.dacReadComp;
		this.dacMask = state.dacMask & 0xFF;
		this.miscOutput = state.miscOutput & 0xFF;
		this.seqIndex = state.seqIndex & 0xFF;
		for (let i = 0; i < this.seqRegs.length; i++) this.seqRegs[i] = (state.seqRegs[i] ?? 0) & 0xFF;
		this.gcIndex = state.gcIndex & 0xFF;
		for (let i = 0; i < this.gcRegs.length; i++) this.gcRegs[i] = (state.gcRegs[i] ?? 0) & 0xFF;
		this.crtcIndex = state.crtcIndex & 0xFF;
		for (let i = 0; i < this.crtcRegs.length; i++) this.crtcRegs[i] = (state.crtcRegs[i] ?? 0) & 0xFF;
		this.attrIndex = state.attrIndex & 0xFF;
		this.attrFlipFlop = Boolean(state.attrFlipFlop);
		for (let i = 0; i < this.attrPalette.length; i++) this.attrPalette[i] = (state.attrPalette[i] ?? 0) & 0xFF;
		for (let i = 0; i < this.attrRegs.length; i++) this.attrRegs[i] = (state.attrRegs[i] ?? 0) & 0xFF;
		this.cgaPalette = state.cgaPalette;
		this.cgaIntensity = state.cgaIntensity;
		this.cgaBackground = state.cgaBackground;
		this.statusToggle = state.statusToggle;
		this.blinkTick = state.blinkTick;
		this.dacDirty = true;
		this.dac32Dirty = true;
		this.paletteGen++;
		this.dirty = true;
		this.planarDirtyMinOff = 0;
		this.planarDirtyMaxOff = 0xFFFF;
		this.prevPlanarMode = -1;
		this.invalidateTextCache();
		const page = this.memory.ram[BDA_ACTIVE_PAGE] & 7;
		this.lastBdaCursorCol = this.memory.ram[BDA_CURSOR_POS + page * 2];
		this.lastBdaCursorRow = this.memory.ram[BDA_CURSOR_POS + page * 2 + 1];
		this.lastBdaCursorStart = this.memory.ram[BDA_CURSOR_SHAPE + 1];
		this.lastBdaCursorEnd = this.memory.ram[BDA_CURSOR_SHAPE];
		const needed = Math.max(1, this.width * this.height * 4);
		if (this.rgbaBuffer.length !== needed) {
			this.rgbaBuffer = new Uint8ClampedArray(needed);
			this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
		}
	}
}
