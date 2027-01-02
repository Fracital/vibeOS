// vibeDOS Bochs VBE DISPI SVGA adapter and 16 MiB Linear Framebuffer at 0xE0000000.

import { getDriverWasm } from './driverWasm';
import type { DosMemory, IoPortHandler, MmioHandler } from './memory';

export const VBE_DISPI_IOPORT_INDEX = 0x01CE;
export const VBE_DISPI_IOPORT_DATA = 0x01CF;

export const VBE_DISPI_INDEX_ID = 0x00;
export const VBE_DISPI_INDEX_XRES = 0x01;
export const VBE_DISPI_INDEX_YRES = 0x02;
export const VBE_DISPI_INDEX_BPP = 0x03;
export const VBE_DISPI_INDEX_ENABLE = 0x04;
export const VBE_DISPI_INDEX_BANK = 0x05;
export const VBE_DISPI_INDEX_VIRT_WIDTH = 0x06;
export const VBE_DISPI_INDEX_VIRT_HEIGHT = 0x07;
export const VBE_DISPI_INDEX_X_OFFSET = 0x08;
export const VBE_DISPI_INDEX_Y_OFFSET = 0x09;
export const VBE_DISPI_INDEX_VIDEO_MEMORY_64K = 0x0A;
export const VBE_DISPI_INDEX_LEGACY_MODE = 0x0B;
const SVGA_DISABLE_HOLD_FRAMES = 4;
export const VBE_DISPI_INDEX_CURRENT_VBE_MODE = 0x0C;
export const VBE_DISPI_INDEX_LFB_LO = 0x0D;
export const VBE_DISPI_INDEX_LFB_HI = 0x0E;

export const VBE_DISPI_ID0 = 0xB0C0;
export const VBE_DISPI_ID5 = 0xB0C5;

export const VBE_DISPI_DISABLED = 0x00;
export const VBE_DISPI_ENABLED = 0x01;
export const VBE_DISPI_GETCAPS = 0x02;
export const VBE_DISPI_8BIT_DAC = 0x20;
export const VBE_DISPI_LFB_ENABLED = 0x40;
export const VBE_DISPI_NOCLEARMEM = 0x80;

export const VBE_DISPI_MAX_XRES = 2560;
export const VBE_DISPI_MAX_YRES = 1600;
export const VBE_DISPI_MAX_BPP = 32;

export const SVGA_LFB_BASE = 0xE0000000;
export const SVGA_VRAM_SIZE = 16 * 1024 * 1024; // 16 MiB
export const SVGA_VRAM_64K_BANKS = SVGA_VRAM_SIZE / 65536; // 256
export const SVGA_MMIO_BASE = 0xFEBD0000;
export const SVGA_MMIO_SIZE = 0x1000; // 4 KiB QEMU stdvga BAR2 (EDID + DISPI MMIO)

export const VBE_DYNAMIC_MODE_16BPP = 0x0160;
export const VBE_DYNAMIC_MODE_32BPP = 0x0161;
export const VBE_DYNAMIC_MODE_32BPP_ALT = 0x0162;
export const VBE_DEFAULT_PREFERRED_WIDTH = 1280;
export const VBE_DEFAULT_PREFERRED_HEIGHT = 720;

export function buildSyntheticEdid(width: number, height: number): Uint8Array {
	const w = Math.max(320, Math.min(4095, Math.round(width)));
	const h = Math.max(200, Math.min(4095, Math.round(height)));
	const edid = new Uint8Array(128);

	// Header: 00 FF FF FF FF FF FF 00
	edid[0] = 0x00;
	for (let i = 1; i <= 6; i++) edid[i] = 0xFF;
	edid[7] = 0x00;

	// Manufacturer ID "VBE" (V=22, B=2, E=5 -> 0x5845 big-endian)
	edid[8] = 0x58;
	edid[9] = 0x45;
	// Product code (little-endian)
	edid[10] = 0x01;
	edid[11] = 0x00;
	// Serial number (little-endian)
	edid[12] = 0x01;
	edid[13] = 0x00;
	edid[14] = 0x00;
	edid[15] = 0x00;
	// Week 1, Year 2026 (2026 - 1990 = 36)
	edid[16] = 1;
	edid[17] = 36;
	// EDID version 1.3
	edid[18] = 1;
	edid[19] = 3;

	// Basic display parameters: digital input, physical size (cm at ~96 DPI), gamma 2.20
	edid[20] = 0x80;
	edid[21] = Math.max(1, Math.min(255, Math.round((w * 2.54) / 96)));
	edid[22] = Math.max(1, Math.min(255, Math.round((h * 2.54) / 96)));
	edid[23] = 120; // (2.20 * 100) - 100
	edid[24] = 0x0A; // RGB color display + preferred timing in 1st DTD

	// Standard sRGB chromaticity coordinates (bytes 25..34)
	const chroma = [0xEE, 0x91, 0xA3, 0x54, 0x4C, 0x99, 0x26, 0x0F, 0x50, 0x54];
	edid.set(chroma, 25);

	// Established timings (640x480, 800x600, 1024x768, 1280x1024)
	edid[35] = 0xBF;
	edid[36] = 0xEF;
	edid[37] = 0x00;

	// Standard timings (8 x 2 bytes, bytes 38..53)
	const stdTimings = [
		0xD1, 0xC0, // 1920x1080 @ 60Hz (16:9)
		0xA9, 0xC0, // 1600x900  @ 60Hz (16:9)
		0x95, 0x00, // 1440x900  @ 60Hz (16:10)
		0x81, 0x80, // 1280x1024 @ 60Hz (5:4)
		0x81, 0x00, // 1280x800  @ 60Hz (16:10)
		0x81, 0xC0, // 1280x720  @ 60Hz (16:9)
		0x61, 0x40, // 1024x768  @ 60Hz (4:3)
		0x45, 0x40, // 800x600   @ 60Hz (4:3)
	];
	edid.set(stdTimings, 38);

	// Descriptor 1 (bytes 54..71): Preferred Timing Descriptor for w x h @ 60Hz
	const hBlank = 160;
	const vBlank = 30;
	const hSyncOffset = 48;
	const hSyncWidth = 32;
	const vSyncOffset = 3;
	const vSyncWidth = 6;
	const pixelClock10kHz = Math.max(
		1,
		Math.min(0xFFFF, Math.round(((w + hBlank) * (h + vBlank) * 60) / 10000)),
	);
	const hImageMm = Math.max(1, Math.min(4095, Math.round((w * 25.4) / 96)));
	const vImageMm = Math.max(1, Math.min(4095, Math.round((h * 25.4) / 96)));

	edid[54] = pixelClock10kHz & 0xFF;
	edid[55] = (pixelClock10kHz >>> 8) & 0xFF;
	edid[56] = w & 0xFF;
	edid[57] = hBlank & 0xFF;
	edid[58] = (((w >>> 8) & 0x0F) << 4) | ((hBlank >>> 8) & 0x0F);
	edid[59] = h & 0xFF;
	edid[60] = vBlank & 0xFF;
	edid[61] = (((h >>> 8) & 0x0F) << 4) | ((vBlank >>> 8) & 0x0F);
	edid[62] = hSyncOffset & 0xFF;
	edid[63] = hSyncWidth & 0xFF;
	edid[64] = ((vSyncOffset & 0x0F) << 4) | (vSyncWidth & 0x0F);
	edid[65] =
		(((hSyncOffset >>> 8) & 0x03) << 6) |
		(((hSyncWidth >>> 8) & 0x03) << 4) |
		(((vSyncOffset >>> 4) & 0x03) << 2) |
		((vSyncWidth >>> 4) & 0x03);
	edid[66] = hImageMm & 0xFF;
	edid[67] = vImageMm & 0xFF;
	edid[68] = (((hImageMm >>> 8) & 0x0F) << 4) | ((vImageMm >>> 8) & 0x0F);
	edid[69] = 0; // Horizontal border
	edid[70] = 0; // Vertical border
	edid[71] = 0x1E; // Non-interlaced, digital separate sync, +HSync, +VSync

	// Descriptor 2 (bytes 72..89): Monitor Range Limits (tag 0xFD)
	edid.set([
		0x00, 0x00, 0x00, 0xFD, 0x00,
		50, 75,   // Min/Max vertical rate (Hz)
		30, 120,  // Min/Max horizontal rate (kHz)
		30,       // Max pixel clock (300 MHz = 30 * 10 MHz)
		0x00,     // No secondary GTF
		0x0A, 0x20, 0x20, 0x20, 0x20, 0x20, 0x20,
	], 72);

	// Descriptor 3 (bytes 90..107): Monitor Name (tag 0xFC, 13-byte ASCII payload)
	const monitorName = 'vibeBox Display';
	edid[90] = 0x00;
	edid[91] = 0x00;
	edid[92] = 0x00;
	edid[93] = 0xFC;
	edid[94] = 0x00;
	for (let i = 0; i < 13; i++) {
		if (i < monitorName.length) {
			edid[95 + i] = monitorName.charCodeAt(i) & 0x7F;
		} else if (i === monitorName.length) {
			edid[95 + i] = 0x0A;
		} else {
			edid[95 + i] = 0x20;
		}
	}

	// Descriptor 4 (bytes 108..125): Dummy descriptor (tag 0x10)
	edid[108] = 0x00;
	edid[109] = 0x00;
	edid[110] = 0x00;
	edid[111] = 0x10;
	edid[112] = 0x00;

	// Extension flag = 0
	edid[126] = 0;

	// Byte 127: checksum so sum(edid[0..127]) % 256 === 0
	let sum = 0;
	for (let i = 0; i < 127; i++) sum += edid[i];
	edid[127] = (256 - (sum & 0xFF)) & 0xFF;

	return edid;
}

export interface SvgaFrame {
	width: number;
	height: number;
	bpp: number;
	rgba: Uint8ClampedArray;
}

const EGA_PALETTE_16: ReadonlyArray<[number, number, number]> = [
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

function buildDefaultPalette(): Uint8Array {
	const pal = new Uint8Array(256 * 3);
	for (let i = 0; i < 16; i++) {
		pal[i * 3] = EGA_PALETTE_16[i][0];
		pal[i * 3 + 1] = EGA_PALETTE_16[i][1];
		pal[i * 3 + 2] = EGA_PALETTE_16[i][2];
	}
	// 16..31: 16-step grayscale ramp
	for (let i = 0; i < 16; i++) {
		const g = Math.round((i * 255) / 15);
		const idx = 16 + i;
		pal[idx * 3] = g;
		pal[idx * 3 + 1] = g;
		pal[idx * 3 + 2] = g;
	}
	// 32..247: 6x6x6 RGB cube
	let idx = 32;
	for (let r = 0; r < 6 && idx < 256; r++) {
		for (let g = 0; g < 6 && idx < 256; g++) {
			for (let b = 0; b < 6 && idx < 256; b++) {
				pal[idx * 3] = Math.round((r * 255) / 5);
				pal[idx * 3 + 1] = Math.round((g * 255) / 5);
				pal[idx * 3 + 2] = Math.round((b * 255) / 5);
				idx++;
			}
		}
	}
	return pal;
}

export class BochsSvga implements IoPortHandler, MmioHandler {
	readonly vram: Uint8Array;
	readonly vramSize: number;
	lfbBase: number;
	mmioBase: number;

	private indexReg = 0;
	private dispiId = VBE_DISPI_ID5;
	private xres = 640;
	private yres = 480;
	private bpp = 32;
	private enableFlags = VBE_DISPI_DISABLED;
	private bank = 0;
	private virtWidth = 640;
	private virtHeight = 480;
	private xOffset = 0;
	private yOffset = 0;
	private currentVbeMode = 0x0003;
	private hasCommittedMode = false;
	private disableHoldFrames = 0;
	private resizeHoldActive = false;
	private committedXres = 640;
	private committedYres = 480;
	private committedBpp = 32;
	private committedVirtWidth = 640;
	private committedXOffset = 0;
	private committedYOffset = 0;
	onLegacyVgaMode?: (mode: number) => void;

	private readonly palette: Uint8Array;
	private readonly palette32 = new Uint32Array(256);
	private readonly vram32: Uint32Array | null;
	private rgbaBuffer: Uint8ClampedArray | null = null;
	private rgba32: Uint32Array | null = null;
	dirty = false;
	dirtyY0 = 0;
	dirtyY1 = 0;

	// When true, the host DOM owns cursor rendering so any hardware cursor overlay is suppressed
	// while still tracking cursor geometry/hotspot for instant restoration on game capture.
	hostDomCursorActive = true;
	private hwCursorVisible = false;
	private hwCursorX = 0;
	private hwCursorY = 0;
	private hwCursorHotX = 0;
	private hwCursorHotY = 0;
	private hwCursorWidth = 0;
	private hwCursorHeight = 0;
	private hwCursorRgba: Uint8Array | null = null;
	private hwCursorRevision = 0;
	private preferredWidth = VBE_DEFAULT_PREFERRED_WIDTH;
	private preferredHeight = VBE_DEFAULT_PREFERRED_HEIGHT;
	private edid: Uint8Array;
	private attachedMemory: DosMemory | null = null;
	private vbeRomMemory: DosMemory | null = null;
	private readonly mmioHandler: MmioHandler;

	constructor(vramSize = SVGA_VRAM_SIZE, lfbBase = SVGA_LFB_BASE, mmioBase = SVGA_MMIO_BASE) {
		this.vramSize = vramSize;
		this.vram = new Uint8Array(vramSize);
		this.vram32 = (vramSize & 3) === 0 ? new Uint32Array(this.vram.buffer) : null;
		this.lfbBase = lfbBase >>> 0;
		this.mmioBase = mmioBase >>> 0;
		this.palette = buildDefaultPalette();
		this.rebuildPalette32();
		this.recomputeVirtHeight();
		this.edid = buildSyntheticEdid(this.preferredWidth, this.preferredHeight);
		this.mmioHandler = {
			read8: (offset) => this.readBar2Mmio8(offset),
			write8: (offset, value) => this.writeBar2Mmio8(offset, value),
			read16: (offset) => this.readBar2Mmio16(offset),
			write16: (offset, value) => this.writeBar2Mmio16(offset, value),
			read32: (offset) => this.readBar2Mmio32(offset),
			write32: (offset, value) => this.writeBar2Mmio32(offset, value),
		};
	}

	private rebuildPalette32(): void {
		const pal = this.palette;
		const pal32 = this.palette32;
		for (let i = 0; i < 256; i++) {
			const off = i * 3;
			pal32[i] = (0xFF000000 | (pal[off + 2] << 16) | (pal[off + 1] << 8) | pal[off]) >>> 0;
		}
	}

	attachToMemory(memory: DosMemory, lfbBase = this.lfbBase, mmioBase = this.mmioBase): void {
		this.attachedMemory = memory;
		this.lfbBase = lfbBase >>> 0;
		this.mmioBase = mmioBase >>> 0;
		memory.registerIoPortRange(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_IOPORT_DATA, this);
		memory.registerMmio(this.lfbBase, this.vramSize, this);
		memory.registerMmio(this.mmioBase, SVGA_MMIO_SIZE, this.mmioHandler);
	}

	relocateLfb(memory: DosMemory, newBase: number): void {
		const nextBase = newBase >>> 0;
		if (nextBase < 0x100000 || nextBase === this.lfbBase) return;
		memory.unregisterMmio(this.lfbBase);
		this.lfbBase = nextBase;
		memory.registerMmio(this.lfbBase, this.vramSize, this);
	}

	relocateMmio(memory: DosMemory, newBase: number): void {
		const nextBase = (newBase & ~0xFFF) >>> 0;
		// Never map MMIO over low RAM / IVT (e.g. BAR2 === 0 restored from older snapshots).
		if (nextBase < 0x100000 || nextBase === this.mmioBase) return;
		memory.unregisterMmio(this.mmioBase);
		this.mmioBase = nextBase;
		memory.registerMmio(this.mmioBase, SVGA_MMIO_SIZE, this.mmioHandler);
	}

	bindRealModeVbeRom(memory: DosMemory): void {
		this.vbeRomMemory = memory;
		this.syncDynamicVbeRomModes();
	}

	getEdid(): Uint8Array {
		return this.edid;
	}

	private syncDynamicVbeRomModes(): void {
		const mem = this.vbeRomMemory ?? this.attachedMemory;
		if (!mem) return;
		const { width, height } = this.getPreferredDisplaySize();
		const romBase = 0xC0000 + 0x0200;
		for (let i = 0; i < 64; i++) {
			const phys = romBase + i * 16;
			const mode = mem.readPhys8(phys) | (mem.readPhys8(phys + 1) << 8);
			if (mode === 0) break;
			if (
				mode === VBE_DYNAMIC_MODE_16BPP ||
				mode === VBE_DYNAMIC_MODE_32BPP ||
				mode === VBE_DYNAMIC_MODE_32BPP_ALT
			) {
				const bpp = mode === VBE_DYNAMIC_MODE_16BPP ? 16 : 32;
				writeRealModeVbeModeDesc(mem, phys, { mode, width, height, bpp });
			}
		}
	}

	// QEMU stdvga BAR2 4 KiB MMIO layout:
	// 0x000..0x3FF: live 128-byte EDID blob (zero-padded)
	// 0x500..0x51F: Bochs VBE DISPI 16-bit registers (index = (off - 0x500) >> 1)
	// 0x600..0x603: QEMU extended register (little-endian marker 0x1E1E1E1E)
	private readBar2Mmio8(offset: number): number {
		const off = offset & 0xFFF;
		if (off < 0x400) {
			return off < this.edid.length ? this.edid[off] : 0;
		}
		if (off >= 0x500 && off < 0x520) {
			const idx = (off - 0x500) >>> 1;
			const val = this.readDispiReg(idx);
			return (off & 1) === 0 ? (val & 0xFF) : ((val >>> 8) & 0xFF);
		}
		if (off >= 0x600 && off < 0x604) {
			return 0x1E;
		}
		return 0;
	}

	private writeBar2Mmio8(offset: number, value: number): void {
		const off = offset & 0xFFF;
		if (off >= 0x500 && off < 0x520) {
			const idx = (off - 0x500) >>> 1;
			if ((off & 1) === 0) {
				const hi = this.readDispiReg(idx) & 0xFF00;
				this.writeDispiReg(idx, hi | (value & 0xFF));
			} else {
				const lo = this.readDispiReg(idx) & 0x00FF;
				this.writeDispiReg(idx, lo | ((value & 0xFF) << 8));
			}
		}
	}

	private readBar2Mmio16(offset: number): number {
		const off = offset & 0xFFF;
		if (off >= 0x500 && off < 0x520 && (off & 1) === 0) {
			return this.readDispiReg((off - 0x500) >>> 1) & 0xFFFF;
		}
		return this.readBar2Mmio8(off) | (this.readBar2Mmio8((off + 1) & 0xFFF) << 8);
	}

	private writeBar2Mmio16(offset: number, value: number): void {
		const off = offset & 0xFFF;
		if (off >= 0x500 && off < 0x520 && (off & 1) === 0) {
			this.writeDispiReg((off - 0x500) >>> 1, value & 0xFFFF);
			return;
		}
		this.writeBar2Mmio8(off, value & 0xFF);
		this.writeBar2Mmio8((off + 1) & 0xFFF, (value >>> 8) & 0xFF);
	}

	private readBar2Mmio32(offset: number): number {
		const off = offset & 0xFFF;
		if (off === 0x600) return 0x1E1E1E1E;
		return (
			this.readBar2Mmio16(off) |
			(this.readBar2Mmio16((off + 2) & 0xFFF) << 16)
		) >>> 0;
	}

	private writeBar2Mmio32(offset: number, value: number): void {
		const off = offset & 0xFFF;
		this.writeBar2Mmio16(off, value & 0xFFFF);
		this.writeBar2Mmio16((off + 2) & 0xFFF, (value >>> 16) & 0xFFFF);
	}

	isEnabled(): boolean {
		return (this.enableFlags & VBE_DISPI_ENABLED) !== 0;
	}

	isActiveForRender(): boolean {
		return this.isEnabled() || (this.hasCommittedMode && (this.disableHoldFrames > 0 || this.resizeHoldActive));
	}

	tickModeSwitchHold(): void {
		if (!this.isEnabled() && !this.resizeHoldActive && this.disableHoldFrames > 0) {
			this.disableHoldFrames--;
		}
	}

	setResizeHold(active: boolean): void {
		this.resizeHoldActive = active;
		if (active && this.hasCommittedMode && !this.isEnabled()) {
			this.disableHoldFrames = Math.max(this.disableHoldFrames, SVGA_DISABLE_HOLD_FRAMES);
		}
	}

	isResizeHoldActive(): boolean {
		return this.resizeHoldActive && this.hasCommittedMode;
	}

	clearModeSwitchHold(): void {
		this.disableHoldFrames = 0;
		this.resizeHoldActive = false;
		this.hasCommittedMode = false;
	}

	private commitGeometry(): void {
		this.committedXres = this.xres;
		this.committedYres = this.yres;
		this.committedBpp = this.bpp;
		this.committedVirtWidth = this.virtWidth;
		this.committedXOffset = this.xOffset;
		this.committedYOffset = this.yOffset;
		this.hasCommittedMode = true;
		this.disableHoldFrames = 0;
	}

	private activeGeometry(): {
		width: number;
		height: number;
		bpp: number;
		virtWidth: number;
		xOffset: number;
		yOffset: number;
	} {
		if (this.hasCommittedMode) {
			return {
				width: this.committedXres,
				height: this.committedYres,
				bpp: this.committedBpp,
				virtWidth: this.committedVirtWidth,
				xOffset: this.committedXOffset,
				yOffset: this.committedYOffset,
			};
		}
		return {
			width: this.xres,
			height: this.yres,
			bpp: this.bpp,
			virtWidth: this.virtWidth,
			xOffset: this.xOffset,
			yOffset: this.yOffset,
		};
	}

	getActiveMode(): {
		enabled: boolean;
		lfbEnabled: boolean;
		width: number;
		height: number;
		bpp: number;
		virtWidth: number;
		virtHeight: number;
		xOffset: number;
		yOffset: number;
		bank: number;
	} {
		const g = this.activeGeometry();
		return {
			enabled: this.isActiveForRender(),
			lfbEnabled: this.isLfbEnabled(),
			width: g.width,
			height: g.height,
			bpp: g.bpp,
			virtWidth: g.virtWidth,
			virtHeight: this.virtHeight,
			xOffset: g.xOffset,
			yOffset: g.yOffset,
			bank: this.bank,
		};
	}

	private sampleResizeFillPixel(oldW: number, oldH: number, oldStride: number, bppBytes: number): Uint8Array | null {
		if (oldW <= 0 || oldH <= 0 || bppBytes <= 0 || bppBytes > 4) return null;
		const sampleX = (oldW - 1) * bppBytes;
		const fracs = [0.1, 0.25, 0.4, 0.55, 0.7];
		const samples: Uint8Array[] = [];
		for (let i = 0; i < fracs.length; i++) {
			const sy = Math.min(oldH - 1, Math.floor(oldH * fracs[i]));
			const off = sy * oldStride + sampleX;
			if (off + bppBytes > this.vramSize) continue;
			samples.push(this.vram.slice(off, off + bppBytes));
		}
		if (samples.length === 0) return null;
		let best: Uint8Array | null = null;
		let bestCount = 0;
		for (let i = 0; i < samples.length; i++) {
			const cand = samples[i];
			let count = 0;
			for (let j = 0; j < samples.length; j++) {
				const other = samples[j];
				let eq = true;
				for (let k = 0; k < bppBytes; k++) {
					if (cand[k] !== other[k]) {
						eq = false;
						break;
					}
				}
				if (eq) count++;
			}
			if (count > bestCount) {
				bestCount = count;
				best = cand;
			}
		}
		return bestCount >= 3 ? best : null;
	}

	private fillVramPixelSpan(start: number, end: number, px: Uint8Array, bppBytes: number): void {
		if (end <= start || bppBytes <= 0) return;
		if (bppBytes === 4 && this.vram32 && (start & 3) === 0 && (end & 3) === 0) {
			const u32 = (px[0] | (px[1] << 8) | (px[2] << 16) | (px[3] << 24)) >>> 0;
			this.vram32.fill(u32, start >>> 2, end >>> 2);
			return;
		}
		if (bppBytes === 2) {
			const b0 = px[0];
			const b1 = px[1];
			for (let p = start; p + 1 < end; p += 2) {
				this.vram[p] = b0;
				this.vram[p + 1] = b1;
			}
			return;
		}
		for (let p = start; p + bppBytes <= end; p += bppBytes) {
			for (let k = 0; k < bppBytes; k++) {
				this.vram[p + k] = px[k];
			}
		}
	}

	private pixelsEqual(off: number, px: Uint8Array, bppBytes: number): boolean {
		for (let k = 0; k < bppBytes; k++) {
			if (this.vram[off + k] !== px[k]) return false;
		}
		return true;
	}

	private countRowBgMatches(rowStart: number, width: number, bppBytes: number, bg: Uint8Array): number {
		let matches = 0;
		const samples = 8;
		for (let s = 1; s <= samples; s++) {
			const x = Math.min(width - 1, Math.floor((width * s) / (samples + 1)));
			const off = rowStart + x * bppBytes;
			if (off + bppBytes <= this.vramSize && this.pixelsEqual(off, bg, bppBytes)) {
				matches++;
			}
		}
		return matches;
	}

	private findBottomTaskbarBandHeight(
		oldW: number,
		oldH: number,
		oldStride: number,
		bppBytes: number,
		solidBg: Uint8Array,
	): number {
		// Only detect a classic bottom-docked taskbar (24..64 px) sitting cleanly on a solid desktop.
		const maxScan = Math.min(64, oldH - 1);
		let bandH = 0;
		for (let dy = 0; dy < maxScan; dy++) {
			const y = oldH - 1 - dy;
			const rowStart = y * oldStride;
			const bgMatches = this.countRowBgMatches(rowStart, oldW, bppBytes, solidBg);
			if (bgMatches <= 2) {
				bandH++;
			} else {
				break;
			}
		}
		if (bandH < 24 || bandH >= maxScan) return 0;
		// Verify the row directly above the band is predominantly solid desktop background.
		const aboveStart = (oldH - bandH - 1) * oldStride;
		if (this.countRowBgMatches(aboveStart, oldW, bppBytes, solidBg) < 6) return 0;
		return bandH;
	}

	private restrideCommittedVramForResize(): boolean {
		if (
			!this.resizeHoldActive ||
			!this.hasCommittedMode ||
			this.committedBpp !== this.bpp ||
			(this.bpp !== 15 && this.bpp !== 16 && this.bpp !== 24 && this.bpp !== 32) ||
			this.committedXOffset !== 0 ||
			this.committedYOffset !== 0
		) {
			return false;
		}
		const bppBytes = this.bytesPerPixel();
		if (bppBytes === 0) return false;
		const oldW = this.committedXres;
		const oldH = this.committedYres;
		const oldVirtW = Math.max(this.committedVirtWidth, oldW);
		const newW = this.xres;
		const newH = this.yres;
		const newVirtW = Math.max(this.virtWidth, newW);
		if (oldW <= 0 || oldH <= 0 || newW <= 0 || newH <= 0) return false;
		const oldStride = oldVirtW * bppBytes;
		const newStride = newVirtW * bppBytes;
		const oldEnd = oldStride * oldH;
		const newEnd = newStride * newH;
		if (oldEnd > this.vramSize || newEnd > this.vramSize) return false;
		const copyH = Math.min(oldH, newH);
		const copyBytes = Math.min(oldW, newW) * bppBytes;
		const visBytes = newW * bppBytes;
		// Sample desktop background pixel along the old right edge before row copies mutate VRAM.
		// Using a majority solid color avoids black L-borders and avoids stretching the tray clock
		// or taskbar bottom bevel across newly exposed right/bottom margins during resize.
		const solidBg = this.sampleResizeFillPixel(oldW, oldH, oldStride, bppBytes);
		// When growing vertically on a solid desktop, clear the old bottom-docked taskbar band
		// so Explorer never exposes a stale taskbar strip above the newly positioned Luna bar.
		const clearOldTaskbarH =
			newH > oldH && solidBg !== null
				? this.findBottomTaskbarBandHeight(oldW, oldH, oldStride, bppBytes, solidBg)
				: 0;
		const keepH = clearOldTaskbarH > 0 ? Math.max(0, copyH - clearOldTaskbarH) : copyH;
		const edgePx = copyBytes >= bppBytes ? new Uint8Array(bppBytes) : null;
		if (newStride >= oldStride) {
			// Growing (or same) stride: reverse row order prevents overwriting unread rows.
			for (let y = keepH - 1; y >= 0; y--) {
				const src = y * oldStride;
				const dst = y * newStride;
				if (src !== dst) {
					this.vram.copyWithin(dst, src, src + copyBytes);
				}
				if (copyBytes < visBytes) {
					if (solidBg !== null) {
						this.fillVramPixelSpan(dst + copyBytes, dst + visBytes, solidBg, bppBytes);
					} else if (edgePx !== null) {
						const edgeOff = dst + copyBytes - bppBytes;
						for (let k = 0; k < bppBytes; k++) edgePx[k] = this.vram[edgeOff + k];
						this.fillVramPixelSpan(dst + copyBytes, dst + visBytes, edgePx, bppBytes);
					} else {
						this.vram.fill(0, dst + copyBytes, dst + visBytes);
					}
				}
				if (visBytes < newStride) {
					this.vram.fill(0, dst + visBytes, dst + newStride);
				}
			}
		} else {
			// Shrinking stride: forward row order guarantees dst + newStride <= (y + 1) * oldStride.
			for (let y = 0; y < keepH; y++) {
				const src = y * oldStride;
				const dst = y * newStride;
				if (src !== dst) {
					this.vram.copyWithin(dst, src, src + copyBytes);
				}
				if (copyBytes < visBytes) {
					if (solidBg !== null) {
						this.fillVramPixelSpan(dst + copyBytes, dst + visBytes, solidBg, bppBytes);
					} else if (edgePx !== null) {
						const edgeOff = dst + copyBytes - bppBytes;
						for (let k = 0; k < bppBytes; k++) edgePx[k] = this.vram[edgeOff + k];
						this.fillVramPixelSpan(dst + copyBytes, dst + visBytes, edgePx, bppBytes);
					} else {
						this.vram.fill(0, dst + copyBytes, dst + visBytes);
					}
				}
				if (visBytes < newStride) {
					this.vram.fill(0, dst + visBytes, dst + newStride);
				}
			}
		}
		if (keepH < newH) {
			if (solidBg !== null) {
				for (let y = keepH; y < newH; y++) {
					const dst = y * newStride;
					this.fillVramPixelSpan(dst, dst + visBytes, solidBg, bppBytes);
					if (visBytes < newStride) {
						this.vram.fill(0, dst + visBytes, dst + newStride);
					}
				}
			} else if (keepH > 0) {
				const lastRowStart = (keepH - 1) * newStride;
				for (let y = keepH; y < newH; y++) {
					const dst = y * newStride;
					this.vram.copyWithin(dst, lastRowStart, lastRowStart + visBytes);
					if (visBytes < newStride) {
						this.vram.fill(0, dst + visBytes, dst + newStride);
					}
				}
			} else {
				this.vram.fill(0, keepH * newStride, newEnd);
			}
		}
		return true;
	}

	isLfbEnabled(): boolean {
		return (this.enableFlags & (VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED)) === (VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED);
	}

	// Match rust/crates/vibe-dev/src/svga.rs banked_enabled(): keep 0xA0000 routed to banked
	// SVGA when LFB is off, for <=8bpp modes (Win3.1/FreeGEM write banked 0xA0000 with 0x41),
	// or when a non-zero bank is selected. High-bpp LFB modes at bank 0 route to planar VGA
	// so Windows vga.sys/vgapnp.sys clearing 0xA0000 never zeroes the top 64 KiB of the LFB.
	isBankedEnabled(): boolean {
		return this.isEnabled() && (!this.isLfbEnabled() || this.bpp <= 8 || this.bank !== 0);
	}

	setPreferredDisplaySize(width: number, height: number): { width: number; height: number } {
		const w = Math.max(320, Math.min(VBE_DISPI_MAX_XRES, Math.round(width / 2) * 2));
		const h = Math.max(200, Math.min(VBE_DISPI_MAX_YRES, Math.round(height / 2) * 2));
		this.preferredWidth = w;
		this.preferredHeight = h;
		this.edid = buildSyntheticEdid(w, h);
		this.syncDynamicVbeRomModes();
		return { width: w, height: h };
	}

	getPreferredDisplaySize(): { width: number; height: number } {
		return {
			width: this.preferredWidth || VBE_DEFAULT_PREFERRED_WIDTH,
			height: this.preferredHeight || VBE_DEFAULT_PREFERRED_HEIGHT,
		};
	}

	getMode(): {
		enabled: boolean;
		lfbEnabled: boolean;
		width: number;
		height: number;
		bpp: number;
		virtWidth: number;
		virtHeight: number;
		xOffset: number;
		yOffset: number;
		bank: number;
	} {
		return {
			enabled: this.isEnabled(),
			lfbEnabled: this.isLfbEnabled(),
			width: this.xres,
			height: this.yres,
			bpp: this.bpp,
			virtWidth: this.virtWidth,
			virtHeight: this.virtHeight,
			xOffset: this.xOffset,
			yOffset: this.yOffset,
			bank: this.bank,
		};
	}

	private markFullDirty(): void {
		this.dirty = true;
		this.dirtyY0 = 0;
		this.dirtyY1 = this.yres;
	}

	private markDirtyRange(off: number, len: number): void {
		this.dirty = true;
		const bytesPerPx = this.bytesPerPixel();
		const stride = Math.max(this.xres, this.virtWidth) * bytesPerPx;
		if (stride <= 0) {
			this.dirtyY0 = 0;
			this.dirtyY1 = this.yres;
			return;
		}
		const xOffBytes = this.xOffset * bytesPerPx;
		const yStart = Math.floor((off - xOffBytes) / stride) - this.yOffset;
		const yEnd = Math.floor((off + len - 1 - xOffBytes) / stride) - this.yOffset + 1;
		if (yEnd <= 0 || yStart >= this.yres) return;
		const cy0 = yStart < 0 ? 0 : yStart;
		const cy1 = yEnd > this.yres ? this.yres : yEnd;
		if (cy0 < this.dirtyY0) this.dirtyY0 = cy0;
		if (cy1 > this.dirtyY1) this.dirtyY1 = cy1;
	}

	setPaletteEntry(index: number, r: number, g: number, b: number): void {
		const idx = index & 0xFF;
		const r8 = r & 0xFF;
		const g8 = g & 0xFF;
		const b8 = b & 0xFF;
		const i = idx * 3;
		this.palette[i] = r8;
		this.palette[i + 1] = g8;
		this.palette[i + 2] = b8;
		this.palette32[idx] = (0xFF000000 | (b8 << 16) | (g8 << 8) | r8) >>> 0;
		this.markFullDirty();
	}

	setPalette(rgbTriplets: Uint8Array): void {
		const len = Math.min(this.palette.length, rgbTriplets.length);
		this.palette.set(rgbTriplets.subarray(0, len), 0);
		this.rebuildPalette32();
		this.markFullDirty();
	}

	setHostDomCursorActive(active: boolean): void {
		const next = Boolean(active);
		if (this.hostDomCursorActive === next) return;
		this.hostDomCursorActive = next;
		if (this.hwCursorVisible && this.hwCursorRgba !== null) {
			this.markFullDirty();
		}
	}

	isHostDomCursorActive(): boolean {
		return this.hostDomCursorActive;
	}

	setHardwareCursor(
		visible: boolean,
		width = 0,
		height = 0,
		hotX = 0,
		hotY = 0,
		rgba: Uint8Array | null = null,
	): void {
		this.hwCursorVisible = Boolean(visible);
		this.hwCursorWidth = Math.max(0, Math.trunc(width));
		this.hwCursorHeight = Math.max(0, Math.trunc(height));
		this.hwCursorHotX = Math.trunc(hotX);
		this.hwCursorHotY = Math.trunc(hotY);
		this.hwCursorRgba = rgba ? new Uint8Array(rgba) : null;
		this.hwCursorRevision++;
		if (!this.hostDomCursorActive) {
			this.markFullDirty();
		}
	}

	moveHardwareCursor(x: number, y: number): void {
		const nx = Math.trunc(x);
		const ny = Math.trunc(y);
		if (nx === this.hwCursorX && ny === this.hwCursorY) return;
		this.hwCursorX = nx;
		this.hwCursorY = ny;
		if (!this.hostDomCursorActive && this.hwCursorVisible && this.hwCursorRgba !== null) {
			this.markFullDirty();
		}
	}

	getHardwareCursorState(): {
		visible: boolean;
		x: number;
		y: number;
		hotX: number;
		hotY: number;
		width: number;
		height: number;
		suppressed: boolean;
		hasBitmap: boolean;
		revision: number;
	} {
		return {
			visible: this.hwCursorVisible,
			x: this.hwCursorX,
			y: this.hwCursorY,
			hotX: this.hwCursorHotX,
			hotY: this.hwCursorHotY,
			width: this.hwCursorWidth,
			height: this.hwCursorHeight,
			suppressed: this.hostDomCursorActive,
			hasBitmap: this.hwCursorRgba !== null && this.hwCursorWidth > 0 && this.hwCursorHeight > 0,
			revision: this.hwCursorRevision,
		};
	}

	getHardwareCursorBitmap(): {
		visible: boolean;
		width: number;
		height: number;
		hotX: number;
		hotY: number;
		revision: number;
		rgba: Uint8Array | null;
	} {
		return {
			visible: this.hwCursorVisible,
			width: this.hwCursorWidth,
			height: this.hwCursorHeight,
			hotX: this.hwCursorHotX,
			hotY: this.hwCursorHotY,
			revision: this.hwCursorRevision,
			rgba: this.hwCursorRgba,
		};
	}

	private compositeHardwareCursor(
		out32: Uint32Array,
		width: number,
		startY: number,
		endY: number,
	): void {
		const rgba = this.hwCursorRgba;
		if (this.hostDomCursorActive || !this.hwCursorVisible || !rgba) return;
		const cw = this.hwCursorWidth;
		const ch = this.hwCursorHeight;
		if (cw <= 0 || ch <= 0 || rgba.length < cw * ch * 4) return;
		const originX = this.hwCursorX - this.hwCursorHotX;
		const originY = this.hwCursorY - this.hwCursorHotY;
		const y0 = Math.max(startY, originY);
		const y1 = Math.min(endY, originY + ch);
		const x0 = Math.max(0, originX);
		const x1 = Math.min(width, originX + cw);
		for (let dy = y0; dy < y1; dy++) {
			const sy = dy - originY;
			const rowDst = dy * width;
			const rowSrc = sy * cw;
			for (let dx = x0; dx < x1; dx++) {
				const sx = dx - originX;
				const off = (rowSrc + sx) * 4;
				const a = rgba[off + 3];
				if (a === 0) continue;
				const r = rgba[off];
				const g = rgba[off + 1];
				const b = rgba[off + 2];
				if (a === 255) {
					out32[rowDst + dx] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
				} else {
					const bg = out32[rowDst + dx];
					const bgR = bg & 0xFF;
					const bgG = (bg >>> 8) & 0xFF;
					const bgB = (bg >>> 16) & 0xFF;
					const inv = 255 - a;
					const outR = (r * a + bgR * inv) >> 8;
					const outG = (g * a + bgG * inv) >> 8;
					const outB = (b * a + bgB * inv) >> 8;
					out32[rowDst + dx] = (0xFF000000 | (outB << 16) | (outG << 8) | outR) >>> 0;
				}
			}
		}
	}

	private bytesPerPixel(): number {
		switch (this.bpp) {
			case 8: return 1;
			case 15:
			case 16: return 2;
			case 24: return 3;
			case 32: return 4;
			default: return 1;
		}
	}

	private recomputeVirtHeight(): void {
		const pitch = Math.max(1, this.virtWidth * this.bytesPerPixel());
		this.virtHeight = Math.max(this.yres, Math.floor(this.vramSize / pitch));
	}

	private readDispiReg(index: number): number {
		const getCaps = (this.enableFlags & VBE_DISPI_GETCAPS) !== 0;
		switch (index) {
			case VBE_DISPI_INDEX_ID: return this.dispiId;
			case VBE_DISPI_INDEX_XRES: return getCaps ? VBE_DISPI_MAX_XRES : this.xres;
			case VBE_DISPI_INDEX_YRES: return getCaps ? VBE_DISPI_MAX_YRES : this.yres;
			case VBE_DISPI_INDEX_BPP: return getCaps ? VBE_DISPI_MAX_BPP : this.bpp;
			case VBE_DISPI_INDEX_ENABLE: return this.enableFlags;
			case VBE_DISPI_INDEX_BANK: return this.bank;
			case VBE_DISPI_INDEX_VIRT_WIDTH: return this.virtWidth;
			case VBE_DISPI_INDEX_VIRT_HEIGHT: return this.virtHeight;
			case VBE_DISPI_INDEX_X_OFFSET: return this.xOffset;
			case VBE_DISPI_INDEX_Y_OFFSET: return this.yOffset;
			case VBE_DISPI_INDEX_VIDEO_MEMORY_64K: return Math.floor(this.vramSize / 65536);
			case VBE_DISPI_INDEX_CURRENT_VBE_MODE: return this.currentVbeMode & 0xFFFF;
			case VBE_DISPI_INDEX_LFB_LO: return this.lfbBase & 0xFFFF;
			case VBE_DISPI_INDEX_LFB_HI: return (this.lfbBase >>> 16) & 0xFFFF;
			default: return 0;
		}
	}

	private writeDispiReg(index: number, value: number): void {
		const v = value & 0xFFFF;
		switch (index) {
			case VBE_DISPI_INDEX_ID:
				if (v >= VBE_DISPI_ID0 && v <= VBE_DISPI_ID5) {
					this.dispiId = v;
				}
				break;
			case VBE_DISPI_INDEX_XRES:
				if (!this.isEnabled() && v > 0 && v <= VBE_DISPI_MAX_XRES) {
					this.xres = v;
					this.virtWidth = v;
					this.recomputeVirtHeight();
				}
				break;
			case VBE_DISPI_INDEX_YRES:
				if (!this.isEnabled() && v > 0 && v <= VBE_DISPI_MAX_YRES) {
					this.yres = v;
					this.recomputeVirtHeight();
				}
				break;
			case VBE_DISPI_INDEX_BPP:
				if (!this.isEnabled() && (v === 4 || v === 8 || v === 15 || v === 16 || v === 24 || v === 32)) {
					this.bpp = v;
					this.recomputeVirtHeight();
				}
				break;
			case VBE_DISPI_INDEX_ENABLE: {
				const wasEnabled = this.isEnabled();
				this.enableFlags = v;
				if (!wasEnabled && (v & VBE_DISPI_ENABLED) !== 0) {
					const virtW = Math.max(this.xres, this.virtWidth);
					const sameCommitted =
						this.hasCommittedMode &&
						this.committedXres === this.xres &&
						this.committedYres === this.yres &&
						this.committedBpp === this.bpp &&
						this.committedVirtWidth === virtW;
					this.virtWidth = virtW;
					this.xOffset = 0;
					this.yOffset = 0;
					this.bank = 0;
					this.recomputeVirtHeight();
					// Under an orchestrated resize hold, preserve VRAM verbatim on same-mode
					// re-enable and re-stride row-by-row on same-bpp geometry changes so XP never
					// flashes 95-100% black or shows diagonal stride shear while repainting.
					if ((v & VBE_DISPI_NOCLEARMEM) === 0 && !(this.resizeHoldActive && sameCommitted)) {
						const restrided = this.restrideCommittedVramForResize();
						if (!restrided) {
							const visibleBytes = Math.min(
								this.vramSize,
								this.virtWidth * this.yres * this.bytesPerPixel(),
							);
							this.vram.fill(0, 0, visibleBytes);
						}
					}
					this.commitGeometry();
					this.markFullDirty();
				} else if (wasEnabled && (v & VBE_DISPI_ENABLED) === 0) {
					this.disableHoldFrames = SVGA_DISABLE_HOLD_FRAMES;
				}
				break;
			}
			case VBE_DISPI_INDEX_BANK: {
				const maxBanks = Math.max(1, Math.floor(this.vramSize / 65536));
				this.bank = v % maxBanks;
				break;
			}
			case VBE_DISPI_INDEX_VIRT_WIDTH: {
				const maxVirtW = Math.min(0xFFFF, Math.floor(this.vramSize / Math.max(1, this.bytesPerPixel())));
				this.virtWidth = Math.max(this.xres, Math.min(maxVirtW, v));
				this.recomputeVirtHeight();
				if (this.isEnabled()) {
					this.committedVirtWidth = this.virtWidth;
				}
				this.markFullDirty();
				break;
			}
			case VBE_DISPI_INDEX_VIRT_HEIGHT:
				this.recomputeVirtHeight();
				if (v >= this.yres && v <= this.virtHeight) {
					this.virtHeight = v;
				}
				break;
			case VBE_DISPI_INDEX_X_OFFSET:
				this.xOffset = v;
				if (this.isEnabled()) {
					this.committedXOffset = this.xOffset;
				}
				this.markFullDirty();
				break;
			case VBE_DISPI_INDEX_Y_OFFSET:
				this.yOffset = v;
				if (this.isEnabled()) {
					this.committedYOffset = this.yOffset;
				}
				this.markFullDirty();
				break;
			case VBE_DISPI_INDEX_LEGACY_MODE:
				this.enableFlags &= ~VBE_DISPI_ENABLED;
				if (!this.isResizeHoldActive()) {
					this.disableHoldFrames = 0;
					this.hasCommittedMode = false;
				} else {
					this.disableHoldFrames = Math.max(this.disableHoldFrames, SVGA_DISABLE_HOLD_FRAMES);
				}
				this.bank = 0;
				this.xOffset = 0;
				this.yOffset = 0;
				this.onLegacyVgaMode?.(v & 0xFF);
				break;
			case VBE_DISPI_INDEX_CURRENT_VBE_MODE:
				this.currentVbeMode = v & 0xFFFF;
				break;
			default:
				break;
		}
	}

	// IoPortHandler implementation for 0x01CE / 0x01CF
	in8(port: number): number {
		if (port === VBE_DISPI_IOPORT_INDEX) return this.indexReg & 0xFF;
		if (port === VBE_DISPI_IOPORT_DATA) return this.readDispiReg(this.indexReg) & 0xFF;
		return 0xFF;
	}

	out8(port: number, value: number): void {
		if (port === VBE_DISPI_IOPORT_INDEX) {
			this.indexReg = value & 0xFF;
		} else if (port === VBE_DISPI_IOPORT_DATA) {
			this.writeDispiReg(this.indexReg, value & 0xFF);
		}
	}

	in16(port: number): number {
		if (port === VBE_DISPI_IOPORT_INDEX) return this.indexReg & 0xFFFF;
		if (port === VBE_DISPI_IOPORT_DATA) return this.readDispiReg(this.indexReg) & 0xFFFF;
		return 0xFFFF;
	}

	out16(port: number, value: number): void {
		if (port === VBE_DISPI_IOPORT_INDEX) {
			this.indexReg = value & 0xFFFF;
		} else if (port === VBE_DISPI_IOPORT_DATA) {
			this.writeDispiReg(this.indexReg, value & 0xFFFF);
		}
	}

	// MmioHandler implementation for Linear Framebuffer (LFB)
	read8(offset: number): number {
		const off = offset >>> 0;
		return off < this.vramSize ? this.vram[off] : 0xFF;
	}

	write8(offset: number, value: number): void {
		const off = offset >>> 0;
		if (off < this.vramSize) {
			const b = value & 0xFF;
			if (this.vram[off] !== b) {
				this.vram[off] = b;
				this.markDirtyRange(off, 1);
			}
		}
	}

	read16(offset: number): number {
		const off = offset >>> 0;
		if (off + 1 >= this.vramSize) return 0xFFFF;
		return this.vram[off] | (this.vram[off + 1] << 8);
	}

	write16(offset: number, value: number): void {
		const off = offset >>> 0;
		if (off + 1 >= this.vramSize) return;
		const b0 = value & 0xFF;
		const b1 = (value >> 8) & 0xFF;
		if (this.vram[off] !== b0 || this.vram[off + 1] !== b1) {
			this.vram[off] = b0;
			this.vram[off + 1] = b1;
			this.markDirtyRange(off, 2);
		}
	}

	read32(offset: number): number {
		const off = offset >>> 0;
		if (off + 3 >= this.vramSize) return 0xFFFFFFFF;
		return (
			this.vram[off] |
			(this.vram[off + 1] << 8) |
			(this.vram[off + 2] << 16) |
			(this.vram[off + 3] << 24)
		) >>> 0;
	}

	write32(offset: number, value: number): void {
		const off = offset >>> 0;
		if (off + 3 >= this.vramSize) return;
		const v = value >>> 0;
		const b0 = v & 0xFF;
		const b1 = (v >>> 8) & 0xFF;
		const b2 = (v >>> 16) & 0xFF;
		const b3 = (v >>> 24) & 0xFF;
		if (
			this.vram[off] !== b0 ||
			this.vram[off + 1] !== b1 ||
			this.vram[off + 2] !== b2 ||
			this.vram[off + 3] !== b3
		) {
			this.vram[off] = b0;
			this.vram[off + 1] = b1;
			this.vram[off + 2] = b2;
			this.vram[off + 3] = b3;
			this.markDirtyRange(off, 4);
		}
	}

	// Banked 64 KiB window helpers for legacy 0xA0000 access
	readBanked(offset16: number): number {
		const addr = this.bank * 65536 + (offset16 & 0xFFFF);
		return addr < this.vramSize ? this.vram[addr] : 0xFF;
	}

	writeBanked(offset16: number, value: number): void {
		const addr = this.bank * 65536 + (offset16 & 0xFFFF);
		if (addr < this.vramSize) {
			const b = value & 0xFF;
			if (this.vram[addr] !== b) {
				this.vram[addr] = b;
				this.markDirtyRange(addr, 1);
			}
		}
	}

	// Convert LFB VRAM (8/15/16/24/32 bpp) to RGBA Uint8ClampedArray using packed Uint32Array writes.
	// Optional yStart/yEnd restrict conversion to a dirty scanline band [yStart, yEnd).
	renderRgba(target?: Uint8ClampedArray | Uint8Array, yStart?: number, yEnd?: number): SvgaFrame {
		const geom = this.activeGeometry();
		const width = geom.width;
		const height = geom.height;
		const startY = yStart !== undefined ? Math.max(0, Math.min(height, yStart | 0)) : 0;
		const endY = yEnd !== undefined ? Math.max(startY, Math.min(height, yEnd | 0)) : height;
		const pixelCount = width * height;
		const needed = pixelCount * 4;
		let out: Uint8ClampedArray;
		let out32: Uint32Array;
		let copyToUnaligned: Uint8ClampedArray | null = null;

		if (target && target.length >= needed) {
			const view =
				target instanceof Uint8ClampedArray
					? (target.length === needed ? target : target.subarray(0, needed))
					: new Uint8ClampedArray(target.buffer, target.byteOffset, needed);
			if ((view.byteOffset & 3) === 0) {
				out = view;
				out32 = new Uint32Array(view.buffer, view.byteOffset, pixelCount);
			} else {
				if (!this.rgbaBuffer || this.rgbaBuffer.length !== needed) {
					this.rgbaBuffer = new Uint8ClampedArray(needed);
					this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
				}
				out = view;
				out32 = this.rgba32!;
				copyToUnaligned = view;
			}
		} else {
			if (!this.rgbaBuffer || this.rgbaBuffer.length !== needed) {
				this.rgbaBuffer = new Uint8ClampedArray(needed);
				this.rgba32 = new Uint32Array(this.rgbaBuffer.buffer);
			}
			out = this.rgbaBuffer;
			out32 = this.rgba32!;
		}

		const bpp = geom.bpp;
		const bytesPerPx = bpp === 15 || bpp === 16 ? 2 : bpp === 24 ? 3 : bpp === 32 ? 4 : 1;
		const stride = Math.max(width, geom.virtWidth) * bytesPerPx;
		const xOffBytes = geom.xOffset * bytesPerPx;
		const yOffset = geom.yOffset;
		const vram = this.vram;
		const vramSize = this.vramSize;
		const wasm = getDriverWasm();
		const bandRows = endY - startY;
		const bandPixels = bandRows * width;

		if (bpp === 32) {
			const vram32 = this.vram32;
			if (vram32 !== null && (stride & 3) === 0 && (xOffBytes & 3) === 0) {
				const stride32 = stride >>> 2;
				const xOff32 = xOffBytes >>> 2;
				const vramLen32 = vram32.length;
				const bandSrc32 = (startY + yOffset) * stride32 + xOff32;
				if (
					wasm !== null &&
					bandPixels > 0 &&
					stride32 === width &&
					xOff32 === 0 &&
					bandSrc32 >= 0 &&
					bandSrc32 + bandPixels <= vramLen32
				) {
					wasm.blitSvga32Span(vram32, bandSrc32, out32, startY * width, bandPixels);
				} else {
					for (let y = startY; y < endY; y++) {
						const rowSrc32 = (y + yOffset) * stride32 + xOff32;
						let dst = y * width;
						if (rowSrc32 >= 0 && rowSrc32 + width <= vramLen32) {
							if (wasm !== null) {
								wasm.blitSvga32Span(vram32, rowSrc32, out32, dst, width);
							} else {
								for (let x = 0; x < width; x++) {
									const px = vram32[rowSrc32 + x];
									out32[dst++] = (0xFF000000 | ((px & 0xFF) << 16) | (px & 0xFF00) | ((px >>> 16) & 0xFF)) >>> 0;
								}
							}
						} else {
							for (let x = 0; x < width; x++) {
								const s = rowSrc32 + x;
								if (s >= 0 && s < vramLen32) {
									const px = vram32[s];
									out32[dst++] = (0xFF000000 | ((px & 0xFF) << 16) | (px & 0xFF00) | ((px >>> 16) & 0xFF)) >>> 0;
								} else {
									out32[dst++] = 0xFF000000;
								}
							}
						}
					}
				}
			} else {
				for (let y = startY; y < endY; y++) {
					const rowSrc = (y + yOffset) * stride + xOffBytes;
					let dst = y * width;
					for (let x = 0; x < width; x++) {
						const src = rowSrc + x * 4;
						if (src + 3 < vramSize) {
							out32[dst++] = (0xFF000000 | (vram[src] << 16) | (vram[src + 1] << 8) | vram[src + 2]) >>> 0;
						} else {
							out32[dst++] = 0xFF000000;
						}
					}
				}
			}
		} else if (bpp === 24) {
			const bandSrc = (startY + yOffset) * stride + xOffBytes;
			if (
				wasm !== null &&
				bandPixels > 0 &&
				stride === width * 3 &&
				xOffBytes === 0 &&
				bandSrc >= 0 &&
				bandSrc + bandPixels * 3 <= vramSize
			) {
				wasm.blitSvga24Span(vram, bandSrc, out32, startY * width, bandPixels);
			} else {
				for (let y = startY; y < endY; y++) {
					const rowSrc = (y + yOffset) * stride + xOffBytes;
					let dst = y * width;
					if (wasm !== null && rowSrc >= 0 && rowSrc + width * 3 <= vramSize) {
						wasm.blitSvga24Span(vram, rowSrc, out32, dst, width);
					} else {
						for (let x = 0; x < width; x++) {
							const src = rowSrc + x * 3;
							if (src + 2 < vramSize) {
								out32[dst++] = (0xFF000000 | (vram[src] << 16) | (vram[src + 1] << 8) | vram[src + 2]) >>> 0;
							} else {
								out32[dst++] = 0xFF000000;
							}
						}
					}
				}
			}
		} else if (bpp === 16) {
			const bandSrc = (startY + yOffset) * stride + xOffBytes;
			if (
				wasm !== null &&
				bandPixels > 0 &&
				stride === width * 2 &&
				xOffBytes === 0 &&
				bandSrc >= 0 &&
				bandSrc + bandPixels * 2 <= vramSize
			) {
				wasm.blitSvga16Span(vram, bandSrc, out32, startY * width, bandPixels);
			} else {
				for (let y = startY; y < endY; y++) {
					const rowSrc = (y + yOffset) * stride + xOffBytes;
					let dst = y * width;
					if (wasm !== null && rowSrc >= 0 && rowSrc + width * 2 <= vramSize) {
						wasm.blitSvga16Span(vram, rowSrc, out32, dst, width);
					} else {
						for (let x = 0; x < width; x++) {
							const src = rowSrc + x * 2;
							if (src + 1 < vramSize) {
								const px = vram[src] | (vram[src + 1] << 8);
								const r5 = (px >> 11) & 0x1F;
								const g6 = (px >> 5) & 0x3F;
								const b5 = px & 0x1F;
								const r = (r5 << 3) | (r5 >> 2);
								const g = (g6 << 2) | (g6 >> 4);
								const b = (b5 << 3) | (b5 >> 2);
								out32[dst++] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
							} else {
								out32[dst++] = 0xFF000000;
							}
						}
					}
				}
			}
		} else if (bpp === 15) {
			for (let y = startY; y < endY; y++) {
				const rowSrc = (y + yOffset) * stride + xOffBytes;
				let dst = y * width;
				for (let x = 0; x < width; x++) {
					const src = rowSrc + x * 2;
					if (src + 1 < vramSize) {
						const px = vram[src] | (vram[src + 1] << 8);
						const r5 = (px >> 10) & 0x1F;
						const g5 = (px >> 5) & 0x1F;
						const b5 = px & 0x1F;
						const r = (r5 << 3) | (r5 >> 2);
						const g = (g5 << 3) | (g5 >> 2);
						const b = (b5 << 3) | (b5 >> 2);
						out32[dst++] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
					} else {
						out32[dst++] = 0xFF000000;
					}
				}
			}
		} else {
			// 8 bpp paletted
			const pal32 = this.palette32;
			const bandSrc = (startY + yOffset) * stride + xOffBytes;
			if (
				wasm !== null &&
				bandPixels > 0 &&
				stride === width &&
				xOffBytes === 0 &&
				bandSrc >= 0 &&
				bandSrc + bandPixels <= vramSize
			) {
				wasm.blitPal8Span(vram, bandSrc, pal32, out32, startY * width, bandPixels);
			} else {
				for (let y = startY; y < endY; y++) {
					const rowSrc = (y + yOffset) * stride + xOffBytes;
					let dst = y * width;
					if (wasm !== null && rowSrc >= 0 && rowSrc + width <= vramSize) {
						wasm.blitPal8Span(vram, rowSrc, pal32, out32, dst, width);
					} else {
						for (let x = 0; x < width; x++) {
							const src = rowSrc + x;
							out32[dst++] = src < vramSize ? pal32[vram[src]] : 0xFF000000;
						}
					}
				}
			}
		}

		if (!this.hostDomCursorActive && this.hwCursorVisible && this.hwCursorRgba !== null) {
			this.compositeHardwareCursor(out32, width, startY, endY);
		}

		if (copyToUnaligned !== null && this.rgbaBuffer !== null) {
			const byteStart = startY * width * 4;
			const byteEnd = endY * width * 4;
			copyToUnaligned.set(this.rgbaBuffer.subarray(byteStart, byteEnd), byteStart);
		}

		this.dirty = false;
		this.dirtyY0 = height;
		this.dirtyY1 = 0;
		return { width, height, bpp, rgba: out };
	}

	exportState(): {
		lfbBase: number;
		indexReg: number;
		dispiId: number;
		xres: number;
		yres: number;
		bpp: number;
		enableFlags: number;
		bank: number;
		virtWidth: number;
		virtHeight: number;
		xOffset: number;
		yOffset: number;
		palette: Uint8Array;
		// optional: snapshots before 2026-12-11 lacked the VBE mode number, the BAR2 base and
		// EDID size, and the guest driver's hardware cursor
		currentVbeMode?: number;
		mmioBase?: number;
		preferredWidth?: number;
		preferredHeight?: number;
		hwCursor?: {
			visible: boolean;
			x: number;
			y: number;
			hotX: number;
			hotY: number;
			width: number;
			height: number;
			rgba: Uint8Array | null;
		};
	} {
		return {
			lfbBase: this.lfbBase >>> 0,
			indexReg: this.indexReg & 0xFFFF,
			dispiId: this.dispiId & 0xFFFF,
			xres: this.xres,
			yres: this.yres,
			bpp: this.bpp,
			enableFlags: this.enableFlags & 0xFFFF,
			bank: this.bank & 0xFFFF,
			virtWidth: this.virtWidth,
			virtHeight: this.virtHeight,
			xOffset: this.xOffset,
			yOffset: this.yOffset,
			palette: new Uint8Array(this.palette),
			currentVbeMode: this.currentVbeMode & 0xFFFF,
			mmioBase: this.mmioBase >>> 0,
			preferredWidth: this.preferredWidth,
			preferredHeight: this.preferredHeight,
			hwCursor: {
				visible: this.hwCursorVisible,
				x: this.hwCursorX,
				y: this.hwCursorY,
				hotX: this.hwCursorHotX,
				hotY: this.hwCursorHotY,
				width: this.hwCursorWidth,
				height: this.hwCursorHeight,
				rgba: this.hwCursorRgba ? new Uint8Array(this.hwCursorRgba) : null,
			},
		};
	}

	importState(state: ReturnType<BochsSvga['exportState']>, memory?: DosMemory): void {
		if (memory && (state.lfbBase >>> 0) !== this.lfbBase) {
			this.relocateLfb(memory, state.lfbBase >>> 0);
		} else {
			this.lfbBase = state.lfbBase >>> 0;
		}
		this.indexReg = state.indexReg & 0xFFFF;
		this.dispiId = state.dispiId & 0xFFFF;
		this.xres = state.xres;
		this.yres = state.yres;
		this.bpp = state.bpp;
		this.enableFlags = state.enableFlags & 0xFFFF;
		this.bank = state.bank & 0xFFFF;
		this.virtWidth = state.virtWidth;
		this.virtHeight = state.virtHeight;
		this.xOffset = state.xOffset;
		this.yOffset = state.yOffset;
		this.palette.set(state.palette.subarray(0, Math.min(this.palette.length, state.palette.length)));
		this.currentVbeMode = (state.currentVbeMode ?? 0x0003) & 0xFFFF;
		// the PCI restore already moved BAR2 when the snapshot had it programmed
		if (memory && typeof state.mmioBase === 'number') this.relocateMmio(memory, state.mmioBase);
		if (typeof state.preferredWidth === 'number' && typeof state.preferredHeight === 'number') {
			this.setPreferredDisplaySize(state.preferredWidth, state.preferredHeight);
		}
		const cur = state.hwCursor;
		if (cur) {
			this.setHardwareCursor(cur.visible, cur.width, cur.height, cur.hotX, cur.hotY, cur.rgba);
			this.hwCursorX = Math.trunc(cur.x);
			this.hwCursorY = Math.trunc(cur.y);
		} else {
			this.setHardwareCursor(false);
		}
		this.resizeHoldActive = false;
		if (this.isEnabled()) {
			this.commitGeometry();
		} else {
			this.disableHoldFrames = 0;
			this.hasCommittedMode = false;
		}
		this.rebuildPalette32();
		this.markFullDirty();
	}
}

export interface RealModeVbeModeDesc {
	mode: number;
	width: number;
	height: number;
	bpp: number;
}

function writeRealModeVbeModeDesc(
	memory: DosMemory,
	tblPhys: number,
	m: RealModeVbeModeDesc,
): void {
	const writeRomU16 = (phys: number, val: number): void => {
		memory.writeRom8(phys, val & 0xFF);
		memory.writeRom8(phys + 1, (val >>> 8) & 0xFF);
	};
	const bpp = m.bpp;
	const bytesPerPixel = (bpp + 7) >> 3;
	const pitch = m.width * bytesPerPixel;
	const memModel = bpp === 8 ? 4 : 6;
	let rSz = 0, rPos = 0, gSz = 0, gPos = 0, bSz = 0, bPos = 0;
	if (bpp === 15) {
		rSz = 5; rPos = 10; gSz = 5; gPos = 5; bSz = 5; bPos = 0;
	} else if (bpp === 16) {
		rSz = 5; rPos = 11; gSz = 6; gPos = 5; bSz = 5; bPos = 0;
	} else if (bpp === 24 || bpp === 32) {
		rSz = 8; rPos = 16; gSz = 8; gPos = 8; bSz = 8; bPos = 0;
	}
	writeRomU16(tblPhys + 0, m.mode);
	writeRomU16(tblPhys + 2, m.width);
	writeRomU16(tblPhys + 4, m.height);
	memory.writeRom8(tblPhys + 6, bpp & 0xFF);
	memory.writeRom8(tblPhys + 7, memModel);
	writeRomU16(tblPhys + 8, pitch);
	memory.writeRom8(tblPhys + 10, rSz);
	memory.writeRom8(tblPhys + 11, rPos);
	memory.writeRom8(tblPhys + 12, gSz);
	memory.writeRom8(tblPhys + 13, gPos);
	memory.writeRom8(tblPhys + 14, bSz);
	memory.writeRom8(tblPhys + 15, bPos);
}

// Install a pure 16-bit 8086 VBE 2.0 + legacy VGA mode-set INT 10h handler in the C000:0000
// VGA Option ROM and point IVT[0x10] at it. Windows 7+ vgapnp.sys / videoprt.sys execute
// INT 10h inside hal!x86BiosCall (a software real-mode x86 emulator) which rejects the custom
// FE 38 HRT trap opcode. Handling VBE (AX=4F00..4F08) and core VGA calls in real 8086 code
// via Bochs DISPI I/O ports (0x01CE/0x01CF) lets vgapnp.sys probe and set true-color VBE LFB
// modes while delegating other INT 10h functions (teletype, cursor, fonts) to the prior vector.
export function installRealModeVbeRom(
	memory: DosMemory,
	modes: ReadonlyArray<RealModeVbeModeDesc>,
	svga?: BochsSvga,
): void {
	const ROM_SEG = 0xC000;
	const ROM_PHYS = ROM_SEG << 4;
	const MODE_TABLE_OFF = 0x0200;
	const HANDLER_OFF = 0x0600;

	// Save existing IVT[0x10] target for fallback delegation.
	const origOff = memory.read16(0x10 * 4);
	const origSeg = memory.read16(0x10 * 4 + 2);
	// Avoid self-chaining if called more than once on the same memory instance.
	const hasOrigFallback = !(origSeg === ROM_SEG && origOff === HANDLER_OFF);

	// Write 16-byte mode descriptor table at C000:0200 (terminated by mode=0x0000).
	let tblPhys = ROM_PHYS + MODE_TABLE_OFF;
	const pref = svga ? svga.getPreferredDisplaySize() : null;
	for (const m of modes) {
		const resolved =
			pref &&
			(m.mode === VBE_DYNAMIC_MODE_16BPP ||
				m.mode === VBE_DYNAMIC_MODE_32BPP ||
				m.mode === VBE_DYNAMIC_MODE_32BPP_ALT)
				? { mode: m.mode, width: pref.width, height: pref.height, bpp: m.bpp }
				: m;
		writeRealModeVbeModeDesc(memory, tblPhys, resolved);
		tblPhys += 16;
	}
	memory.writeRom8(tblPhys, 0x00);
	memory.writeRom8(tblPhys + 1, 0x00);
	svga?.bindRealModeVbeRom(memory);

	// Minimal 16-bit 8086 emitter with automatic rel16 label resolution.
	const code: number[] = [];
	const labels = new Map<string, number>();
	const fixups: Array<{ pos: number; target: string }> = [];

	const emit = (...bytes: number[]): void => {
		for (const b of bytes) code.push(b & 0xFF);
	};
	const emit16 = (v: number): void => {
		code.push(v & 0xFF, (v >>> 8) & 0xFF);
	};
	const label = (name: string): void => {
		labels.set(name, code.length);
	};
	const jmp = (target: string): void => {
		emit(0xE9);
		fixups.push({ pos: code.length, target });
		emit16(0);
	};
	const jccLong = (invOpcode: number, target: string): void => {
		// Emit inverted short branch over a 3-byte near JMP (pure 8086, unlimited range).
		emit(invOpcode, 0x03, 0xE9);
		fixups.push({ pos: code.length, target });
		emit16(0);
	};
	const je = (target: string): void => jccLong(0x75, target);
	const jne = (target: string): void => jccLong(0x74, target);
	const jbe = (target: string): void => jccLong(0x77, target);

	// Helper: emit OUT 0x01CE, idx; OUT 0x01CF, valImm16 (clobbers AX, DX).
	const emitDispiWriteImm = (idx: number, val: number): void => {
		emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX); // MOV DX, 0x01CE
		emit(0xB8); emit16(idx);                    // MOV AX, idx
		emit(0xEF);                                 // OUT DX, AX
		emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);  // MOV DX, 0x01CF
		emit(0xB8); emit16(val);                    // MOV AX, val
		emit(0xEF);                                 // OUT DX, AX
	};
	// Helper: emit OUT 0x01CE, idx; IN AX, 0x01CF (clobbers AX, DX).
	const emitDispiRead = (idx: number): void => {
		emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
		emit(0xB8); emit16(idx);
		emit(0xEF);
		emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
		emit(0xED); // IN AX, DX
	};

	// --- Entry point (C000:0600) ---
	emit(0x80, 0xFC, 0x4F); je('vbe_dispatch');  // CMP AH, 0x4F
	emit(0x80, 0xFC, 0x00); je('legacy_set');    // CMP AH, 0x00
	emit(0x80, 0xFC, 0x0F); je('legacy_get');    // CMP AH, 0x0F
	emit(0x80, 0xFC, 0x1A); je('dcc_func');      // CMP AH, 0x1A
	emit(0x80, 0xFC, 0x12); je('alt_select');    // CMP AH, 0x12
	emit(0x80, 0xFC, 0x10); je('palette_func');  // CMP AH, 0x10

	label('fallback');
	if (hasOrigFallback) {
		emit(0xEA); emit16(origOff); emit16(origSeg); // JMP FAR origSeg:origOff
	} else {
		emit(0xCF); // IRET
	}

	// --- AH=0x00: Set legacy VGA mode (AL) ---
	label('legacy_set');
	emit(0x50, 0x53, 0x52); // PUSH AX, BX, DX
	emit(0x89, 0xC3);       // MOV BX, AX (save AL in BL)
	emitDispiWriteImm(VBE_DISPI_INDEX_ENABLE, VBE_DISPI_DISABLED);
	// Update current VBE mode = AL & 0x7F
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_CURRENT_VBE_MODE);
	emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x89, 0xD8);       // MOV AX, BX
	emit(0x25); emit16(0x007F);
	emit(0xEF);
	// Trigger vga.setMode(AL) via DISPI extension register 0x0B
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_LEGACY_MODE);
	emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x89, 0xD8);       // MOV AX, BX
	emit(0x25); emit16(0x00FF);
	emit(0xEF);
	emit(0x5A, 0x5B, 0x58, 0xCF); // POP DX, BX, AX; IRET

	// --- AH=0x0F: Get current video mode from BDA ---
	label('legacy_get');
	emit(0x1E);             // PUSH DS
	emit(0xB8); emit16(0x0040);
	emit(0x8E, 0xD8);       // MOV DS, AX
	emit(0xA0); emit16(0x0049);       // MOV AL, [0049h]
	emit(0x8A, 0x26); emit16(0x004A); // MOV AH, [004Ah]
	emit(0x8A, 0x3E); emit16(0x0062); // MOV BH, [0062h]
	emit(0x1F, 0xCF);       // POP DS; IRET

	// --- AH=0x1A: Get Display Combination Code ---
	label('dcc_func');
	emit(0x3C, 0x00); jne('fallback'); // CMP AL, 0
	emit(0xB0, 0x1A);                  // MOV AL, 0x1A
	emit(0xBB); emit16(0x0008);        // MOV BX, 0x0008 (VGA color analog)
	emit(0xCF);                        // IRET

	// --- AH=0x12 / BL=0x10: Get EGA/VGA Info ---
	label('alt_select');
	emit(0x80, 0xFB, 0x10); jne('fallback'); // CMP BL, 0x10
	emit(0xBB); emit16(0x0003);              // BH=0 (color), BL=3 (256 KiB)
	emit(0xB9); emit16(0x0009);              // CH=0, CL=9
	emit(0xCF);                              // IRET

	// --- AH=0x10: Palette / DAC functions ---
	label('palette_func');
	emit(0x3C, 0x10); je('pal_set_one');
	emit(0x3C, 0x12); je('pal_set_block');
	emit(0x3C, 0x15); je('pal_get_one');
	emit(0x3C, 0x03); jbe('pal_nop');
	jmp('fallback');

	label('pal_nop');
	emit(0xCF); // IRET

	label('pal_set_one'); // BX=reg, DH=R, CH=G, CL=B
	emit(0x50, 0x52);                   // PUSH AX, DX
	emit(0x88, 0xF4);                   // MOV AH, DH (save R in AH)
	emit(0xBA); emit16(0x03C8);
	emit(0x88, 0xD8); emit(0xEE);       // MOV AL, BL; OUT 0x3C8, AL
	emit(0xBA); emit16(0x03C9);
	emit(0x88, 0xE0); emit(0xEE);       // MOV AL, AH (R); OUT 0x3C9, AL
	emit(0x88, 0xE8); emit(0xEE);       // MOV AL, CH (G); OUT 0x3C9, AL
	emit(0x88, 0xC8); emit(0xEE);       // MOV AL, CL (B); OUT 0x3C9, AL
	emit(0x5A, 0x58, 0xCF);             // POP DX, AX; IRET

	label('pal_get_one'); // BX=reg -> DH=R, CH=G, CL=B
	emit(0x50);                         // PUSH AX
	emit(0x88, 0xD0);                   // MOV AL, DL (preserve DL in AH? save DX low)
	emit(0x52);                         // PUSH DX
	emit(0xBA); emit16(0x03C7);
	emit(0x88, 0xD8); emit(0xEE);       // MOV AL, BL; OUT 0x3C7, AL
	emit(0xBA); emit16(0x03C9);
	emit(0xEC); emit(0x88, 0xC4);       // IN AL, 0x3C9; MOV AH, AL (R)
	emit(0xEC); emit(0x88, 0xC5);       // IN AL, 0x3C9; MOV CH, AL (G)
	emit(0xEC); emit(0x88, 0xC1);       // IN AL, 0x3C9; MOV CL, AL (B)
	emit(0x5A);                         // POP DX (restore DL)
	emit(0x88, 0xE6);                   // MOV DH, AH (R)
	emit(0x58, 0xCF);                   // POP AX; IRET

	label('pal_set_block'); // BX=start, CX=count, ES:DX=table
	emit(0x50, 0x51, 0x52, 0x56);       // PUSH AX, CX, DX, SI
	emit(0x89, 0xD6);                   // MOV SI, DX
	emit(0xBA); emit16(0x03C8);
	emit(0x88, 0xD8); emit(0xEE);       // MOV AL, BL; OUT 0x3C8, AL
	emit(0xBA); emit16(0x03C9);
	emit(0x85, 0xC9); je('pal_blk_done'); // TEST CX, CX; JZ done
	label('pal_blk_loop');
	emit(0x26, 0x8A, 0x04, 0xEE, 0x46); // MOV AL, ES:[SI]; OUT DX, AL; INC SI
	emit(0x26, 0x8A, 0x04, 0xEE, 0x46); // MOV AL, ES:[SI]; OUT DX, AL; INC SI
	emit(0x26, 0x8A, 0x04, 0xEE, 0x46); // MOV AL, ES:[SI]; OUT DX, AL; INC SI
	emit(0x49);                         // DEC CX
	jne('pal_blk_loop');
	label('pal_blk_done');
	emit(0x5E, 0x5A, 0x59, 0x58, 0xCF); // POP SI, DX, CX, AX; IRET

	// --- AH=0x4F: VBE 2.0 dispatch ---
	label('vbe_dispatch');
	emit(0x3C, 0x00); je('vbe_4f00');
	emit(0x3C, 0x01); je('vbe_4f01');
	emit(0x3C, 0x02); je('vbe_4f02');
	emit(0x3C, 0x03); je('vbe_4f03');
	emit(0x3C, 0x05); je('vbe_4f05');
	emit(0x3C, 0x07); je('vbe_4f07');
	emit(0x3C, 0x08); je('vbe_4f08');
	emit(0x3C, 0x15); je('fallback'); // VBE/DDC EDID handled by BIOS at F000:F065
	label('vbe_fail');
	emit(0xB8); emit16(0x014F);
	emit(0xCF);

	// --- AX=0x4F00: Get VBE Controller Info -> ES:DI ---
	label('vbe_4f00');
	emit(0x51, 0x52, 0x57); // PUSH CX, DX, DI
	// Check if ES:[DI] == "VBE2" -> zero 512 bytes (256 words), else 256 bytes (128 words).
	emit(0xB9); emit16(128);
	emit(0x26, 0x81, 0x3D); emit16(0x4256); jne('vbe_4f00_zero'); // "VB"
	emit(0x26, 0x81, 0x7D, 0x02); emit16(0x3245); jne('vbe_4f00_zero'); // "E2"
	emit(0xB9); emit16(256);
	label('vbe_4f00_zero');
	emit(0x57);             // PUSH DI
	emit(0xFC);             // CLD
	emit(0x31, 0xC0);       // XOR AX, AX
	emit(0xF3, 0xAB);       // REP STOSW
	emit(0x5F);             // POP DI
	// Signature "VESA"
	emit(0x26, 0xC7, 0x45, 0x00); emit16(0x4556); // "VE"
	emit(0x26, 0xC7, 0x45, 0x02); emit16(0x4153); // "SA"
	// VbeVersion = 0x0200
	emit(0x26, 0xC7, 0x45, 0x04); emit16(0x0200);
	// OemStringPtr = C000:0100
	emit(0x26, 0xC7, 0x45, 0x06); emit16(0x0100);
	emit(0x26, 0xC7, 0x45, 0x08); emit16(ROM_SEG);
	// VideoModePtr = C000:0140
	emit(0x26, 0xC7, 0x45, 0x0E); emit16(0x0140);
	emit(0x26, 0xC7, 0x45, 0x10); emit16(ROM_SEG);
	// TotalMemory (64 KiB blocks) from DISPI reg 0x0A
	emitDispiRead(VBE_DISPI_INDEX_VIDEO_MEMORY_64K);
	emit(0x26, 0x89, 0x45, 0x12);
	// OemSoftwareRev + VBE 2.0 string pointers
	emit(0x26, 0xC7, 0x45, 0x14); emit16(0x0200);
	emit(0x26, 0xC7, 0x45, 0x16); emit16(0x0100);
	emit(0x26, 0xC7, 0x45, 0x18); emit16(ROM_SEG);
	emit(0x26, 0xC7, 0x45, 0x1A); emit16(0x0100);
	emit(0x26, 0xC7, 0x45, 0x1C); emit16(ROM_SEG);
	emit(0x26, 0xC7, 0x45, 0x1E); emit16(0x0100);
	emit(0x26, 0xC7, 0x45, 0x20); emit16(ROM_SEG);
	emit(0x5F, 0x5A, 0x59); // POP DI, DX, CX
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// --- AX=0x4F01: Get VBE Mode Info (CX=mode) -> ES:DI (256 bytes) ---
	label('vbe_4f01');
	emit(0x53, 0x51, 0x52, 0x56, 0x57); // PUSH BX, CX, DX, SI, DI
	emit(0x89, 0xCB);                   // MOV BX, CX
	emit(0x81, 0xE3); emit16(0x3FFF);   // AND BX, 0x3FFF
	emit(0xBE); emit16(MODE_TABLE_OFF); // MOV SI, MODE_TABLE_OFF
	label('vbe_4f01_scan');
	emit(0x2E, 0x8B, 0x04);             // MOV AX, CS:[SI]
	emit(0x85, 0xC0); je('vbe_4f01_nf');
	emit(0x39, 0xD8); je('vbe_4f01_hit');
	emit(0x83, 0xC6, 16);               // ADD SI, 16
	jmp('vbe_4f01_scan');

	label('vbe_4f01_nf');
	emit(0x5F, 0x5E, 0x5A, 0x59, 0x5B);
	emit(0xB8); emit16(0x014F);
	emit(0xCF);

	label('vbe_4f01_hit');
	// Zero 256 bytes at ES:DI
	emit(0x57, 0xFC, 0x31, 0xC0);       // PUSH DI; CLD; XOR AX, AX
	emit(0xB9); emit16(128);
	emit(0xF3, 0xAB, 0x5F);             // REP STOSW; POP DI
	// Fixed attributes
	emit(0x26, 0xC7, 0x45, 0x00); emit16(0x009B); // ModeAttributes (supported+color+gfx+LFB)
	emit(0x26, 0xC7, 0x45, 0x02); emit16(0x0007); // WinAAttributes=7, WinBAttributes=0
	emit(0x26, 0xC7, 0x45, 0x04); emit16(64);     // WinGranularity
	emit(0x26, 0xC7, 0x45, 0x06); emit16(64);     // WinSize
	emit(0x26, 0xC7, 0x45, 0x08); emit16(0xA000); // WinASegment
	// BytesPerScanLine (+0x10 and +0x32)
	emit(0x2E, 0x8B, 0x44, 0x08);       // MOV AX, CS:[SI+8]
	emit(0x26, 0x89, 0x45, 0x10);
	emit(0x26, 0x89, 0x45, 0x32);
	// XResolution (+0x12), YResolution (+0x14)
	emit(0x2E, 0x8B, 0x44, 0x02); emit(0x26, 0x89, 0x45, 0x12);
	emit(0x2E, 0x8B, 0x44, 0x04); emit(0x26, 0x89, 0x45, 0x14);
	// XCharSize=8, YCharSize=16
	emit(0x26, 0xC7, 0x45, 0x16); emit16(0x1008);
	// NumberOfPlanes=1, BitsPerPixel=CS:[SI+6]
	emit(0xB0, 0x01, 0x2E, 0x8A, 0x64, 0x06);
	emit(0x26, 0x89, 0x45, 0x18);
	// NumberOfBanks=1, MemoryModel=CS:[SI+7]
	emit(0xB0, 0x01, 0x2E, 0x8A, 0x64, 0x07);
	emit(0x26, 0x89, 0x45, 0x1A);
	// BankSize=0, NumberOfImagePages=1, Reserved_page=1
	emit(0x26, 0xC7, 0x45, 0x1C); emit16(0x0100);
	emit(0x26, 0xC6, 0x45, 0x1E, 0x01);
	// Red/Green/Blue mask & pos (+0x1F..+0x24 and VBE 3.0 linear copies +0x36..+0x3B)
	emit(0x2E, 0x8B, 0x44, 0x0A); emit(0x26, 0x89, 0x45, 0x1F); emit(0x26, 0x89, 0x45, 0x36);
	emit(0x2E, 0x8B, 0x44, 0x0C); emit(0x26, 0x89, 0x45, 0x21); emit(0x26, 0x89, 0x45, 0x38);
	emit(0x2E, 0x8B, 0x44, 0x0E); emit(0x26, 0x89, 0x45, 0x23); emit(0x26, 0x89, 0x45, 0x3A);
	// RsvdMaskSize / RsvdFieldPosition for 15bpp (1@15) and 32bpp (8@24)
	emit(0x2E, 0x80, 0x7C, 0x06, 15); jne('vbe_4f01_rsvd32');
	emit(0x26, 0xC7, 0x45, 0x25); emit16(0x0F01);
	emit(0x26, 0xC7, 0x45, 0x3C); emit16(0x0F01);
	jmp('vbe_4f01_lfb');
	label('vbe_4f01_rsvd32');
	emit(0x2E, 0x80, 0x7C, 0x06, 32); jne('vbe_4f01_lfb');
	emit(0x26, 0xC7, 0x45, 0x25); emit16(0x1808);
	emit(0x26, 0xC7, 0x45, 0x3C); emit16(0x1808);
	label('vbe_4f01_lfb');
	emit(0x26, 0xC7, 0x45, 0x34); emit16(0x0101); // Bnk/LinNumberOfImagePages
	// PhysBasePtr (+0x28..+0x2B) from DISPI LFB_LO / LFB_HI
	emitDispiRead(VBE_DISPI_INDEX_LFB_LO);
	emit(0x26, 0x89, 0x45, 0x28);
	emitDispiRead(VBE_DISPI_INDEX_LFB_HI);
	emit(0x26, 0x89, 0x45, 0x2A);
	emit(0x5F, 0x5E, 0x5A, 0x59, 0x5B);
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// --- AX=0x4F02: Set VBE Mode (BX=mode|flags) ---
	label('vbe_4f02');
	emit(0x53, 0x51, 0x52, 0x56);       // PUSH BX, CX, DX, SI
	emit(0x89, 0xD9);                   // MOV CX, BX (save flags)
	emit(0x81, 0xE3); emit16(0x3FFF);   // AND BX, 0x3FFF
	emit(0x81, 0xFB); emit16(0x0003); je('vbe_4f02_text');
	emit(0xBE); emit16(MODE_TABLE_OFF);
	label('vbe_4f02_scan');
	emit(0x2E, 0x8B, 0x04);
	emit(0x85, 0xC0); je('vbe_4f02_nf');
	emit(0x39, 0xD8); je('vbe_4f02_hit');
	emit(0x83, 0xC6, 16);
	jmp('vbe_4f02_scan');

	label('vbe_4f02_nf');
	emit(0x5E, 0x5A, 0x59, 0x5B);
	emit(0xB8); emit16(0x014F);
	emit(0xCF);

	label('vbe_4f02_text');
	emitDispiWriteImm(VBE_DISPI_INDEX_ENABLE, VBE_DISPI_DISABLED);
	emitDispiWriteImm(VBE_DISPI_INDEX_CURRENT_VBE_MODE, 0x0003);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_LEGACY_MODE);
	emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0xB8); emit16(0x0003);
	emit(0xF7, 0xC1); emit16(0x8000); je('vbe_4f02_text_out');
	emit(0x0D); emit16(0x0080);
	label('vbe_4f02_text_out');
	emit(0xEF);
	emit(0x5E, 0x5A, 0x59, 0x5B);
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	label('vbe_4f02_hit');
	emitDispiWriteImm(VBE_DISPI_INDEX_ENABLE, VBE_DISPI_DISABLED);
	// XRES
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_XRES); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x2E, 0x8B, 0x44, 0x02); emit(0xEF);
	// YRES
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_YRES); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x2E, 0x8B, 0x44, 0x04); emit(0xEF);
	// BPP
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_BPP); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x31, 0xC0, 0x2E, 0x8A, 0x44, 0x06); emit(0xEF);
	// ENABLE | LFB_ENABLED | (noClear ? NOCLEARMEM : 0)
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_ENABLE); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0xB8); emit16(VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED);
	emit(0xF7, 0xC1); emit16(0x8000); je('vbe_4f02_en_out');
	emit(0x0D); emit16(VBE_DISPI_NOCLEARMEM);
	label('vbe_4f02_en_out');
	emit(0xEF);
	// Store CURRENT_VBE_MODE = BX
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_CURRENT_VBE_MODE); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x89, 0xD8); emit(0xEF);
	emit(0x5E, 0x5A, 0x59, 0x5B);
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// --- AX=0x4F03: Get Current VBE Mode -> BX ---
	label('vbe_4f03');
	emit(0x52); // PUSH DX
	emitDispiRead(VBE_DISPI_INDEX_CURRENT_VBE_MODE);
	emit(0x89, 0xC3); // MOV BX, AX
	emit(0x5A);       // POP DX
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// --- AX=0x4F05: Display Window Control (BL=0, BH=0 set / BH=1 get, DX=bank) ---
	label('vbe_4f05');
	emit(0x80, 0xFB, 0x00); jne('vbe_fail');
	emit(0x80, 0xFF, 0x00); je('vbe_4f05_set');
	emit(0x80, 0xFF, 0x01); je('vbe_4f05_get');
	jmp('vbe_fail');

	label('vbe_4f05_set');
	emit(0x52, 0x51); // PUSH DX, CX
	emit(0x89, 0xD1); // MOV CX, DX (bank)
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_BANK); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x89, 0xC8); emit(0xEF);
	emit(0x59, 0x5A);
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	label('vbe_4f05_get');
	emitDispiRead(VBE_DISPI_INDEX_BANK);
	emit(0x89, 0xC2); // MOV DX, AX
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// --- AX=0x4F07: Get/Set Display Start (CX=x, DX=y) ---
	label('vbe_4f07');
	emit(0x80, 0xFB, 0x00); je('vbe_4f07_set');
	emit(0x80, 0xFB, 0x80); je('vbe_4f07_set');
	emit(0x80, 0xFB, 0x01); je('vbe_4f07_get');
	jmp('vbe_fail');

	label('vbe_4f07_set');
	emit(0x52, 0x53); // PUSH DX, BX
	emit(0x89, 0xD3); // MOV BX, DX (y)
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_X_OFFSET); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x89, 0xC8); emit(0xEF); // AX = CX
	emit(0xBA); emit16(VBE_DISPI_IOPORT_INDEX);
	emit(0xB8); emit16(VBE_DISPI_INDEX_Y_OFFSET); emit(0xEF);
	emit(0xBA); emit16(VBE_DISPI_IOPORT_DATA);
	emit(0x89, 0xD8); emit(0xEF); // AX = BX (y)
	emit(0x5B, 0x5A);
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	label('vbe_4f07_get');
	emitDispiRead(VBE_DISPI_INDEX_X_OFFSET);
	emit(0x89, 0xC1); // MOV CX, AX
	emitDispiRead(VBE_DISPI_INDEX_Y_OFFSET);
	emit(0x89, 0xC2); // MOV DX, AX
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// --- AX=0x4F08: Get/Set DAC Palette Format ---
	label('vbe_4f08');
	emit(0xB7, 0x06); // MOV BH, 6 (6-bit DAC)
	emit(0xB8); emit16(0x004F);
	emit(0xCF);

	// Resolve near jump fixups.
	for (const f of fixups) {
		const targetPos = labels.get(f.target);
		if (targetPos === undefined) {
			throw new Error(`Real-mode VBE ROM missing label: ${f.target}`);
		}
		const rel = (targetPos - (f.pos + 2)) & 0xFFFF;
		code[f.pos] = rel & 0xFF;
		code[f.pos + 1] = (rel >>> 8) & 0xFF;
	}

	// Copy code into VGA Option ROM at C000:0600 and update IVT[0x10].
	const codePhys = ROM_PHYS + HANDLER_OFF;
	for (let i = 0; i < code.length; i++) {
		memory.writeRom8(codePhys + i, code[i]);
	}
	memory.setInterruptVector(0x10, ROM_SEG, HANDLER_OFF);
}
