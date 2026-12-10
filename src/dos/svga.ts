// vibeDOS Bochs VBE DISPI SVGA adapter and 16 MiB Linear Framebuffer at 0xE0000000.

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

	private readonly palette: Uint8Array;
	private rgbaBuffer: Uint8ClampedArray | null = null;
	dirty = false;

	constructor(vramSize = SVGA_VRAM_SIZE, lfbBase = SVGA_LFB_BASE) {
		this.vramSize = vramSize;
		this.vram = new Uint8Array(vramSize);
		this.lfbBase = lfbBase >>> 0;
		this.palette = buildDefaultPalette();
		this.recomputeVirtHeight();
	}

	attachToMemory(memory: DosMemory, lfbBase = this.lfbBase): void {
		this.lfbBase = lfbBase >>> 0;
		memory.registerIoPortRange(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_IOPORT_DATA, this);
		memory.registerMmio(this.lfbBase, this.vramSize, this);
	}

	relocateLfb(memory: DosMemory, newBase: number): void {
		const nextBase = newBase >>> 0;
		if (nextBase === this.lfbBase) return;
		memory.unregisterMmio(this.lfbBase);
		this.lfbBase = nextBase;
		memory.registerMmio(this.lfbBase, this.vramSize, this);
	}

	isEnabled(): boolean {
		return (this.enableFlags & VBE_DISPI_ENABLED) !== 0;
	}

	isLfbEnabled(): boolean {
		return (this.enableFlags & (VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED)) === (VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED);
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

	setPaletteEntry(index: number, r: number, g: number, b: number): void {
		const i = (index & 0xFF) * 3;
		this.palette[i] = r & 0xFF;
		this.palette[i + 1] = g & 0xFF;
		this.palette[i + 2] = b & 0xFF;
		this.dirty = true;
	}

	setPalette(rgbTriplets: Uint8Array): void {
		const len = Math.min(this.palette.length, rgbTriplets.length);
		this.palette.set(rgbTriplets.subarray(0, len), 0);
		this.dirty = true;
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
					this.virtWidth = Math.max(this.xres, this.virtWidth);
					this.xOffset = 0;
					this.yOffset = 0;
					this.bank = 0;
					this.recomputeVirtHeight();
					if ((v & VBE_DISPI_NOCLEARMEM) === 0) {
						const visibleBytes = Math.min(
							this.vramSize,
							this.virtWidth * this.yres * this.bytesPerPixel(),
						);
						this.vram.fill(0, 0, visibleBytes);
					}
					this.dirty = true;
				}
				break;
			}
			case VBE_DISPI_INDEX_BANK: {
				const maxBanks = Math.max(1, Math.floor(this.vramSize / 65536));
				this.bank = v % maxBanks;
				break;
			}
			case VBE_DISPI_INDEX_VIRT_WIDTH:
				this.virtWidth = Math.max(this.xres, Math.min(VBE_DISPI_MAX_XRES, v));
				this.recomputeVirtHeight();
				this.dirty = true;
				break;
			case VBE_DISPI_INDEX_VIRT_HEIGHT:
				this.recomputeVirtHeight();
				if (v >= this.yres && v <= this.virtHeight) {
					this.virtHeight = v;
				}
				break;
			case VBE_DISPI_INDEX_X_OFFSET:
				this.xOffset = v;
				this.dirty = true;
				break;
			case VBE_DISPI_INDEX_Y_OFFSET:
				this.yOffset = v;
				this.dirty = true;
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
			this.vram[off] = value & 0xFF;
			this.dirty = true;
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
		this.vram[off] = value & 0xFF;
		this.vram[off + 1] = (value >> 8) & 0xFF;
		this.dirty = true;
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
		this.vram[off] = v & 0xFF;
		this.vram[off + 1] = (v >>> 8) & 0xFF;
		this.vram[off + 2] = (v >>> 16) & 0xFF;
		this.vram[off + 3] = (v >>> 24) & 0xFF;
		this.dirty = true;
	}

	// Banked 64 KiB window helpers for legacy 0xA0000 access
	readBanked(offset16: number): number {
		const addr = this.bank * 65536 + (offset16 & 0xFFFF);
		return addr < this.vramSize ? this.vram[addr] : 0xFF;
	}

	writeBanked(offset16: number, value: number): void {
		const addr = this.bank * 65536 + (offset16 & 0xFFFF);
		if (addr < this.vramSize) {
			this.vram[addr] = value & 0xFF;
			this.dirty = true;
		}
	}

	// Convert LFB VRAM (8/15/16/24/32 bpp) to RGBA Uint8ClampedArray
	renderRgba(target?: Uint8ClampedArray): SvgaFrame {
		const width = this.xres;
		const height = this.yres;
		const needed = width * height * 4;
		let out: Uint8ClampedArray;
		if (target && target.length >= needed) {
			out = target;
		} else {
			if (!this.rgbaBuffer || this.rgbaBuffer.length !== needed) {
				this.rgbaBuffer = new Uint8ClampedArray(needed);
			}
			out = this.rgbaBuffer;
		}

		const bpp = this.bpp;
		const bytesPerPx = this.bytesPerPixel();
		const stride = Math.max(width, this.virtWidth) * bytesPerPx;
		const xOffBytes = this.xOffset * bytesPerPx;
		const vram = this.vram;
		const vramSize = this.vramSize;

		if (bpp === 32) {
			for (let y = 0; y < height; y++) {
				const rowSrc = (y + this.yOffset) * stride + xOffBytes;
				let dst = y * width * 4;
				for (let x = 0; x < width; x++) {
					const src = rowSrc + x * 4;
					if (src + 3 < vramSize) {
						out[dst] = vram[src + 2];     // R
						out[dst + 1] = vram[src + 1]; // G
						out[dst + 2] = vram[src];     // B
						out[dst + 3] = 255;
					} else {
						out[dst] = 0;
						out[dst + 1] = 0;
						out[dst + 2] = 0;
						out[dst + 3] = 255;
					}
					dst += 4;
				}
			}
		} else if (bpp === 24) {
			for (let y = 0; y < height; y++) {
				const rowSrc = (y + this.yOffset) * stride + xOffBytes;
				let dst = y * width * 4;
				for (let x = 0; x < width; x++) {
					const src = rowSrc + x * 3;
					if (src + 2 < vramSize) {
						out[dst] = vram[src + 2];     // R
						out[dst + 1] = vram[src + 1]; // G
						out[dst + 2] = vram[src];     // B
						out[dst + 3] = 255;
					} else {
						out[dst] = 0;
						out[dst + 1] = 0;
						out[dst + 2] = 0;
						out[dst + 3] = 255;
					}
					dst += 4;
				}
			}
		} else if (bpp === 16) {
			for (let y = 0; y < height; y++) {
				const rowSrc = (y + this.yOffset) * stride + xOffBytes;
				let dst = y * width * 4;
				for (let x = 0; x < width; x++) {
					const src = rowSrc + x * 2;
					if (src + 1 < vramSize) {
						const px = vram[src] | (vram[src + 1] << 8);
						const r5 = (px >> 11) & 0x1F;
						const g6 = (px >> 5) & 0x3F;
						const b5 = px & 0x1F;
						out[dst] = (r5 << 3) | (r5 >> 2);
						out[dst + 1] = (g6 << 2) | (g6 >> 4);
						out[dst + 2] = (b5 << 3) | (b5 >> 2);
						out[dst + 3] = 255;
					} else {
						out[dst] = 0;
						out[dst + 1] = 0;
						out[dst + 2] = 0;
						out[dst + 3] = 255;
					}
					dst += 4;
				}
			}
		} else if (bpp === 15) {
			for (let y = 0; y < height; y++) {
				const rowSrc = (y + this.yOffset) * stride + xOffBytes;
				let dst = y * width * 4;
				for (let x = 0; x < width; x++) {
					const src = rowSrc + x * 2;
					if (src + 1 < vramSize) {
						const px = vram[src] | (vram[src + 1] << 8);
						const r5 = (px >> 10) & 0x1F;
						const g5 = (px >> 5) & 0x1F;
						const b5 = px & 0x1F;
						out[dst] = (r5 << 3) | (r5 >> 2);
						out[dst + 1] = (g5 << 3) | (g5 >> 2);
						out[dst + 2] = (b5 << 3) | (b5 >> 2);
						out[dst + 3] = 255;
					} else {
						out[dst] = 0;
						out[dst + 1] = 0;
						out[dst + 2] = 0;
						out[dst + 3] = 255;
					}
					dst += 4;
				}
			}
		} else {
			// 8 bpp paletted
			const pal = this.palette;
			for (let y = 0; y < height; y++) {
				const rowSrc = (y + this.yOffset) * stride + xOffBytes;
				let dst = y * width * 4;
				for (let x = 0; x < width; x++) {
					const src = rowSrc + x;
					const ci = src < vramSize ? vram[src] * 3 : 0;
					out[dst] = pal[ci];
					out[dst + 1] = pal[ci + 1];
					out[dst + 2] = pal[ci + 2];
					out[dst + 3] = 255;
					dst += 4;
				}
			}
		}

		this.dirty = false;
		return { width, height, bpp, rgba: out };
	}
}
