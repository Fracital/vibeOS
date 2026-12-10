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

// Compact 8x8 font bitmaps for printable ASCII (0x20..0x7E), expanded to 8x16 VGA glyphs.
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
	width = 640;
	height = 400;
	textCols = 80;
	textRows = 25;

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
	dirty = true;
	private readonly dac32 = new Uint32Array(256);
	private readonly pal16 = new Uint32Array(16);
	private dacWriteIndex = 0;
	private dacWriteComp = 0;
	private dacReadIndex = 0;
	private dacReadComp = 0;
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

	private rgbaBuffer = new Uint8ClampedArray(640 * 400 * 4);
	private rgba32 = new Uint32Array(this.rgbaBuffer.buffer);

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

	getAttrPalette(index: number): number {
		return this.attrPalette[index & 0x0F];
	}

	setAttrPalette(index: number, value: number): void {
		this.attrPalette[index & 0x0F] = value & 0x3F;
		this.dirty = true;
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
		this.resetRegisters();

		switch (m) {
			case 0x00:
			case 0x01:
				this.textCols = 40;
				this.textRows = 25;
				this.width = 320;
				this.height = 400;
				this.applyModePreset(VGA_PRESET_TEXT_80X25);
				break;
			case 0x02:
			case 0x03:
			case 0x07:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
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
				this.width = 640;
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
		this.dirty = true;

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
	}

	// Memory-mapped VRAM access (0xA0000..0xBFFFF)
	readMem(physAddr: number): number {
		if (physAddr >= 0xA0000 && physAddr < 0xB0000 && (this.isPlanarMode() || this.isUnchained256())) {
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
		return this.memory.ram[physAddr];
	}

	writeMem(physAddr: number, value: number): void {
		const v = value & 0xFF;
		this.dirty = true;
		if (physAddr >= 0xA0000 && physAddr < 0xB0000 && (this.isPlanarMode() || this.isUnchained256())) {
			const off = physAddr - 0xA0000;
			const mapMask = this.seqRegs[2] & 0x0F;
			const writeMode = this.gcRegs[5] & 3;
			const setReset = this.gcRegs[0] & 0x0F;
			const enableSetReset = this.gcRegs[1] & 0x0F;
			const rotateCount = this.gcRegs[3] & 7;
			const aluOp = (this.gcRegs[3] >> 3) & 3;
			const bitMask = this.gcRegs[8];

			const rotated = rotateCount === 0
				? v
				: (((v >>> rotateCount) | (v << (8 - rotateCount))) & 0xFF);

			for (let p = 0; p < 4; p++) {
				if ((mapMask & (1 << p)) === 0) continue;
				const latchByte = this.latch[p];
				if (writeMode === 1) {
					this.planes[p][off] = latchByte;
					continue;
				}

				let dataByte: number;
				let mask = bitMask;
				if (writeMode === 0) {
					if ((enableSetReset & (1 << p)) !== 0) {
						dataByte = (setReset & (1 << p)) ? 0xFF : 0x00;
					} else {
						dataByte = rotated;
					}
				} else if (writeMode === 2) {
					dataByte = (v & (1 << p)) ? 0xFF : 0x00;
				} else {
					// Write mode 3: rotated CPU byte ANDed with bitMask forms effective mask
					mask = rotated & bitMask;
					dataByte = (setReset & (1 << p)) ? 0xFF : 0x00;
				}

				// Apply logical operation between dataByte and latchByte
				if (aluOp === 1) dataByte &= latchByte;
				else if (aluOp === 2) dataByte |= latchByte;
				else if (aluOp === 3) dataByte ^= latchByte;

				this.planes[p][off] = ((dataByte & mask) | (latchByte & ~mask)) & 0xFF;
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
			case 0x3D4: return this.crtcIndex;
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
					} else {
						this.attrRegs[idx] = v;
					}
					this.dirty = true;
				}
				this.attrFlipFlop = !this.attrFlipFlop;
				return;
			}
			case 0x3C2: this.miscOutput = v; this.dirty = true; return;
			case 0x3C4: this.seqIndex = v & 7; return;
			case 0x3C5: this.seqRegs[this.seqIndex & 7] = v; this.dirty = true; return;
			case 0x3C6: this.dacMask = v; this.dirty = true; return;
			case 0x3C7: this.dacReadIndex = v; this.dacReadComp = 0; return;
			case 0x3C8: this.dacWriteIndex = v; this.dacWriteComp = 0; return;
			case 0x3C9: {
				this.dac[this.dacWriteIndex * 3 + this.dacWriteComp] = v & 0x3F;
				this.dacDirty = true;
				this.dirty = true;
				this.dacWriteComp++;
				if (this.dacWriteComp === 3) {
					this.dacWriteComp = 0;
					this.dacWriteIndex = (this.dacWriteIndex + 1) & 0xFF;
				}
				return;
			}
			case 0x3CE: this.gcIndex = v & 15; return;
			case 0x3CF: this.gcRegs[this.gcIndex & 15] = v; return;
			case 0x3D4: this.crtcIndex = v & 31; return;
			case 0x3D5: this.crtcRegs[this.crtcIndex & 31] = v; this.dirty = true; return;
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
		if (bh === 0) this.cgaBackground = bl & 0x0F;
		else if (bh === 1) this.cgaPalette = bl & 1;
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
		const dac = this.dac;
		const dac32 = this.dac32;
		for (let i = 0; i < 256; i++) {
			const di = i * 3;
			const r = dac6To8(dac[di]);
			const g = dac6To8(dac[di + 1]);
			const b = dac6To8(dac[di + 2]);
			dac32[i] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
		}
		return dac32;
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

	renderRgba(target?: Uint8ClampedArray | Uint8Array): VideoFrame {
		this.blinkTick++;
		this.dirty = false;

		if (this.mode === 0x13) {
			const mask = this.dacMask;
			const dac32 = this.refreshDac32();
			if (this.isUnchained256()) {
				// Mode X unchained 256-color planar VGA (320x200 or 320x400)
				const startAddr = ((this.crtcRegs[0x0C] << 8) | this.crtcRegs[0x0D]) & 0xFFFF;
				const targetH = (this.crtcRegs[0x09] & 0x1F) === 0 ? 400 : 200;
				this.width = 320;
				this.height = targetH;
				const { out, out32, copyToUnaligned } = this.resolveRenderTarget(320, targetH, target);
				const p0 = this.planes[0];
				const p1 = this.planes[1];
				const p2 = this.planes[2];
				const p3 = this.planes[3];
				for (let y = 0; y < targetH; y++) {
					const rowBase = startAddr + y * 80;
					let dst = y * 320;
					for (let bx = 0; bx < 80; bx++) {
						const off = (rowBase + bx) & 0xFFFF;
						out32[dst++] = dac32[p0[off] & mask];
						out32[dst++] = dac32[p1[off] & mask];
						out32[dst++] = dac32[p2[off] & mask];
						out32[dst++] = dac32[p3[off] & mask];
					}
				}
				if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
				return { width: 320, height: targetH, mode: this.mode, rgba: out };
			}

			// 320x200 256-color linear VGA (Chain-4 = 1)
			this.width = 320;
			this.height = 200;
			const { out, out32, copyToUnaligned } = this.resolveRenderTarget(320, 200, target);
			const ram = this.memory.ram;
			const wasm = getDriverWasm();
			if (wasm !== null) {
				wasm.blitPal8Span(ram, 0xA0000, dac32, out32, 0, 64000, mask);
			} else {
				for (let i = 0; i < 64000; i++) {
					out32[i] = dac32[ram[0xA0000 + i] & mask];
				}
			}
			if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
			return { width: 320, height: 200, mode: this.mode, rgba: out };
		}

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

		const dac32 = this.refreshDac32();

		if (this.isPlanarMode()) {
			// EGA/VGA 16-color planar (0Dh/0Eh/10h/12h)
			const stride = w >> 3;
			const startAddr = ((this.crtcRegs[0x0C] << 8) | this.crtcRegs[0x0D]) & 0xFFFF;
			const planeEnable = this.attrRegs[0x12] & 0x0F;
			const colorSelect = (this.attrRegs[0x14] & 0x0C) << 4;
			const mask = this.dacMask;
			const pal16 = this.pal16;
			for (let c = 0; c < 16; c++) {
				const dacIdx = ((this.attrPalette[c & planeEnable] & 0x3F) | colorSelect) & mask;
				pal16[c] = dac32[dacIdx];
			}
			const wasm = getDriverWasm();
			if (wasm !== null) {
				wasm.blitVgaPlanar4Frame(this.planes, startAddr, h * stride, pal16, out32);
			} else {
				const plane0 = this.planes[0];
				const plane1 = this.planes[1];
				const plane2 = this.planes[2];
				const plane3 = this.planes[3];
				for (let y = 0; y < h; y++) {
					const rowOff = (startAddr + y * stride) & 0xFFFF;
					let dst = y * w;
					for (let bx = 0; bx < stride; bx++) {
						const off = (rowOff + bx) & 0xFFFF;
						const p0 = plane0[off];
						const p1 = plane1[off];
						const p2 = plane2[off];
						const p3 = plane3[off];
						for (let bit = 7; bit >= 0; bit--) {
							const colorIdx =
								((p0 >> bit) & 1) |
								(((p1 >> bit) & 1) << 1) |
								(((p2 >> bit) & 1) << 2) |
								(((p3 >> bit) & 1) << 3);
							out32[dst++] = pal16[colorIdx];
						}
					}
				}
			}
			if (copyToUnaligned !== null) copyToUnaligned.set(this.rgbaBuffer);
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		// Text modes (00h..03h, 07h)
		const cols = this.textCols;
		const rows = this.textRows;
		const ram = this.memory.ram;
		const page = ram[BDA_ACTIVE_PAGE] & 7;
		const curCol = ram[BDA_CURSOR_POS + page * 2];
		const curRow = ram[BDA_CURSOR_POS + page * 2 + 1];
		const curStart = ram[BDA_CURSOR_SHAPE + 1] & 0x1F;
		const curHidden = (ram[BDA_CURSOR_SHAPE + 1] & 0x20) !== 0;
		const showCursor = !curHidden && ((this.blinkTick >> 4) & 1) === 0;
		const dacMask = this.dacMask;

		for (let row = 0; row < rows; row++) {
			for (let col = 0; col < cols; col++) {
				const cellAddr = 0xB8000 + (row * cols + col) * 2;
				const ch = ram[cellAddr];
				const attr = ram[cellAddr + 1];
				const fg32 = dac32[((this.attrPalette[attr & 0x0F] & 0x3F) & dacMask)];
				const bg32 = dac32[((this.attrPalette[(attr >> 4) & 0x0F] & 0x3F) & dacMask)];
				const glyph = FONT_8X8[ch] ?? FONT_8X8[0x20];
				const isCursor = showCursor && row === curRow && col === curCol;
				const cursorRowStart = Math.min(14, curStart * 2);

				for (let gy = 0; gy < 16; gy++) {
					const bits = glyph[gy >> 1];
					const py = row * 16 + gy;
					const cursorLine = isCursor && gy >= cursorRowStart;
					let dst = py * w + col * 8;
					if (cursorLine) {
						out32[dst++] = fg32;
						out32[dst++] = fg32;
						out32[dst++] = fg32;
						out32[dst++] = fg32;
						out32[dst++] = fg32;
						out32[dst++] = fg32;
						out32[dst++] = fg32;
						out32[dst++] = fg32;
					} else {
						out32[dst++] = (bits & 0x80) ? fg32 : bg32;
						out32[dst++] = (bits & 0x40) ? fg32 : bg32;
						out32[dst++] = (bits & 0x20) ? fg32 : bg32;
						out32[dst++] = (bits & 0x10) ? fg32 : bg32;
						out32[dst++] = (bits & 0x08) ? fg32 : bg32;
						out32[dst++] = (bits & 0x04) ? fg32 : bg32;
						out32[dst++] = (bits & 0x02) ? fg32 : bg32;
						out32[dst++] = (bits & 0x01) ? fg32 : bg32;
					}
				}
			}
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
		this.dirty = true;
		const needed = Math.max(1, this.width * this.height * 4);
		if (this.rgbaBuffer.length !== needed) {
			this.rgbaBuffer = new Uint8ClampedArray(needed);
			this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
		}
	}
}
