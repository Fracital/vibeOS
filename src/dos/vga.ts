// vibeDOS CGA/EGA/VGA video hardware controller and RGBA framebuffer renderer.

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
	private dacWriteIndex = 0;
	private dacWriteComp = 0;
	private dacReadIndex = 0;
	private dacReadComp = 0;
	private dacMask = 0xFF;

	// EGA/VGA registers
	private miscOutput = 0x67;
	private seqIndex = 0;
	private readonly seqRegs = new Uint8Array(8);
	private gcIndex = 0;
	private readonly gcRegs = new Uint8Array(16);
	private crtcIndex = 0;
	private readonly crtcRegs = new Uint8Array(32);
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
				break;
			case 0x02:
			case 0x03:
			case 0x07:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 400;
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
				break;
			case 0x0E:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 200;
				break;
			case 0x10:
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 350;
				break;
			case 0x12:
				this.textCols = 80;
				this.textRows = 30;
				this.width = 640;
				this.height = 480;
				break;
			case 0x13:
				this.textCols = 40;
				this.textRows = 25;
				this.width = 320;
				this.height = 200;
				break;
			default:
				this.mode = 0x03;
				this.textCols = 80;
				this.textRows = 25;
				this.width = 640;
				this.height = 400;
				break;
		}

		if (this.mode === 0x13) {
			loadVga256Dac(this.dac);
			for (let i = 0; i < 16; i++) this.attrPalette[i] = i;
		} else {
			loadEgaDac(this.dac);
			for (let i = 0; i < 16; i++) this.attrPalette[i] = DEFAULT_EGA_ATTR_PALETTE[i];
		}

		// CGA Color Select defaults: bright white foreground (15) in mode 06h, palette 1 high-intensity in 04h/05h
		this.cgaBackground = this.mode === 0x06 ? 15 : 0;
		this.cgaPalette = 1;
		this.cgaIntensity = 1;

		if (this.rgbaBuffer.length !== this.width * this.height * 4) {
			this.rgbaBuffer = new Uint8ClampedArray(this.width * this.height * 4);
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
		if (physAddr >= 0xA0000 && physAddr < 0xB0000 && this.isPlanarMode()) {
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
		if (physAddr >= 0xA0000 && physAddr < 0xB0000 && this.isPlanarMode()) {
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
					this.attrIndex = v & 0x1F;
				} else {
					const idx = this.attrIndex & 0x1F;
					if (idx < 16) {
						this.attrPalette[idx] = v & 0x3F;
					} else {
						this.attrRegs[idx] = v;
					}
				}
				this.attrFlipFlop = !this.attrFlipFlop;
				return;
			}
			case 0x3C2: this.miscOutput = v; return;
			case 0x3C4: this.seqIndex = v & 7; return;
			case 0x3C5: this.seqRegs[this.seqIndex & 7] = v; return;
			case 0x3C6: this.dacMask = v; return;
			case 0x3C7: this.dacReadIndex = v; this.dacReadComp = 0; return;
			case 0x3C8: this.dacWriteIndex = v; this.dacWriteComp = 0; return;
			case 0x3C9: {
				this.dac[this.dacWriteIndex * 3 + this.dacWriteComp] = v & 0x3F;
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
			case 0x3D5: this.crtcRegs[this.crtcIndex & 31] = v; return;
			case 0x3D9: {
				this.cgaBackground = v & 0x0F;
				this.cgaIntensity = (v >> 4) & 1;
				this.cgaPalette = (v >> 5) & 1;
				return;
			}
		}
	}

	setCgaPalette(bh: number, bl: number): void {
		if (bh === 0) this.cgaBackground = bl & 0x0F;
		else if (bh === 1) this.cgaPalette = bl & 1;
	}

	plotPixel(x: number, y: number, color: number): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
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

	renderRgba(): VideoFrame {
		this.blinkTick++;
		const out = this.rgbaBuffer;
		const w = this.width;
		const h = this.height;

		if (this.mode === 0x13) {
			// 320x200 256-color linear VGA
			const mask = this.dacMask;
			for (let i = 0; i < 64000; i++) {
				const idx = this.memory.ram[0xA0000 + i] & mask;
				const di = idx * 3;
				const oi = i * 4;
				out[oi] = dac6To8(this.dac[di]);
				out[oi + 1] = dac6To8(this.dac[di + 1]);
				out[oi + 2] = dac6To8(this.dac[di + 2]);
				out[oi + 3] = 255;
			}
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		if (this.mode === 0x06) {
			// 640x200 2-color CGA high-res: background is black, foreground is 0x3D9 bits 0..3 (default bright white 15)
			const fg = EGA_PALETTE_16[this.cgaBackground & 0x0F];
			const bg = EGA_PALETTE_16[0];
			for (let y = 0; y < 200; y++) {
				const bank = (y & 1) ? 0x2000 : 0x0000;
				const rowBase = 0xB8000 + bank + (y >> 1) * 80;
				const dstRow = y * 640 * 4;
				for (let bx = 0; bx < 80; bx++) {
					const byte = this.memory.ram[rowBase + bx];
					for (let bit = 0; bit < 8; bit++) {
						const c = (byte & (0x80 >> bit)) ? fg : bg;
						const oi = dstRow + (bx * 8 + bit) * 4;
						out[oi] = c[0];
						out[oi + 1] = c[1];
						out[oi + 2] = c[2];
						out[oi + 3] = 255;
					}
				}
			}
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
			for (let y = 0; y < 200; y++) {
				const bank = (y & 1) ? 0x2000 : 0x0000;
				const rowBase = 0xB8000 + bank + (y >> 1) * 80;
				const dstRow = y * 320 * 4;
				for (let bx = 0; bx < 80; bx++) {
					const byte = this.memory.ram[rowBase + bx];
					for (let px = 0; px < 4; px++) {
						const ci = (byte >> ((3 - px) * 2)) & 3;
						const c = EGA_PALETTE_16[pal[ci] & 0x0F];
						const oi = dstRow + (bx * 4 + px) * 4;
						out[oi] = c[0];
						out[oi + 1] = c[1];
						out[oi + 2] = c[2];
						out[oi + 3] = 255;
					}
				}
			}
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		if (this.isPlanarMode()) {
			// EGA/VGA 16-color planar (0Dh/0Eh/10h/12h)
			const stride = w >> 3;
			const startAddr = ((this.crtcRegs[0x0C] << 8) | this.crtcRegs[0x0D]) & 0xFFFF;
			const planeEnable = this.attrRegs[0x12] & 0x0F;
			const colorSelect = (this.attrRegs[0x14] & 0x0C) << 4;
			const mask = this.dacMask;
			for (let y = 0; y < h; y++) {
				const rowOff = (startAddr + y * stride) & 0xFFFF;
				const dstRow = y * w * 4;
				for (let bx = 0; bx < stride; bx++) {
					const off = (rowOff + bx) & 0xFFFF;
					const p0 = this.planes[0][off];
					const p1 = this.planes[1][off];
					const p2 = this.planes[2][off];
					const p3 = this.planes[3][off];
					for (let bit = 0; bit < 8; bit++) {
						const bitMask = 0x80 >> bit;
						const colorIdx = (
							((p0 & bitMask) ? 1 : 0) |
							((p1 & bitMask) ? 2 : 0) |
							((p2 & bitMask) ? 4 : 0) |
							((p3 & bitMask) ? 8 : 0)
						) & planeEnable;
						const dacIdx = ((this.attrPalette[colorIdx] & 0x3F) | colorSelect) & mask;
						const di = dacIdx * 3;
						const oi = dstRow + (bx * 8 + bit) * 4;
						out[oi] = dac6To8(this.dac[di]);
						out[oi + 1] = dac6To8(this.dac[di + 1]);
						out[oi + 2] = dac6To8(this.dac[di + 2]);
						out[oi + 3] = 255;
					}
				}
			}
			return { width: w, height: h, mode: this.mode, rgba: out };
		}

		// Text modes (00h..03h, 07h)
		const cols = this.textCols;
		const rows = this.textRows;
		const page = this.memory.ram[BDA_ACTIVE_PAGE] & 7;
		const curCol = this.memory.ram[BDA_CURSOR_POS + page * 2];
		const curRow = this.memory.ram[BDA_CURSOR_POS + page * 2 + 1];
		const curStart = this.memory.ram[BDA_CURSOR_SHAPE + 1] & 0x1F;
		const curHidden = (this.memory.ram[BDA_CURSOR_SHAPE + 1] & 0x20) !== 0;
		const showCursor = !curHidden && ((this.blinkTick >> 4) & 1) === 0;
		const dacMask = this.dacMask;

		for (let row = 0; row < rows; row++) {
			for (let col = 0; col < cols; col++) {
				const cellAddr = 0xB8000 + (row * cols + col) * 2;
				const ch = this.memory.ram[cellAddr];
				const attr = this.memory.ram[cellAddr + 1];
				const fgDi = ((this.attrPalette[attr & 0x0F] & 0x3F) & dacMask) * 3;
				const bgDi = ((this.attrPalette[(attr >> 4) & 0x0F] & 0x3F) & dacMask) * 3;
				const fgR = dac6To8(this.dac[fgDi]);
				const fgG = dac6To8(this.dac[fgDi + 1]);
				const fgB = dac6To8(this.dac[fgDi + 2]);
				const bgR = dac6To8(this.dac[bgDi]);
				const bgG = dac6To8(this.dac[bgDi + 1]);
				const bgB = dac6To8(this.dac[bgDi + 2]);
				const glyph = FONT_8X8[ch] ?? FONT_8X8[0x20];
				const isCursor = showCursor && row === curRow && col === curCol;

				for (let gy = 0; gy < 16; gy++) {
					const bits = glyph[gy >> 1];
					const py = row * 16 + gy;
					const cursorLine = isCursor && gy >= Math.min(14, curStart * 2);
					const dstLine = (py * w + col * 8) * 4;
					for (let gx = 0; gx < 8; gx++) {
						const on = cursorLine || ((bits & (0x80 >> gx)) !== 0);
						const oi = dstLine + gx * 4;
						out[oi] = on ? fgR : bgR;
						out[oi + 1] = on ? fgG : bgG;
						out[oi + 2] = on ? fgB : bgB;
						out[oi + 3] = 255;
					}
				}
			}
		}

		return { width: w, height: h, mode: this.mode, rgba: out };
	}
}
