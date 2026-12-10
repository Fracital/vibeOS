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
	private preferredWidth = 0;
	private preferredHeight = 0;

	constructor(vramSize = SVGA_VRAM_SIZE, lfbBase = SVGA_LFB_BASE) {
		this.vramSize = vramSize;
		this.vram = new Uint8Array(vramSize);
		this.vram32 = (vramSize & 3) === 0 ? new Uint32Array(this.vram.buffer) : null;
		this.lfbBase = lfbBase >>> 0;
		this.palette = buildDefaultPalette();
		this.rebuildPalette32();
		this.recomputeVirtHeight();
	}

	private rebuildPalette32(): void {
		const pal = this.palette;
		const pal32 = this.palette32;
		for (let i = 0; i < 256; i++) {
			const off = i * 3;
			pal32[i] = (0xFF000000 | (pal[off + 2] << 16) | (pal[off + 1] << 8) | pal[off]) >>> 0;
		}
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

	setPreferredDisplaySize(width: number, height: number): { width: number; height: number } {
		const w = Math.max(320, Math.min(VBE_DISPI_MAX_XRES, Math.round(width / 8) * 8));
		const h = Math.max(200, Math.min(VBE_DISPI_MAX_YRES, Math.round(height / 8) * 8));
		this.preferredWidth = w;
		this.preferredHeight = h;
		return { width: w, height: h };
	}

	getPreferredDisplaySize(): { width: number; height: number } {
		return {
			width: this.preferredWidth || this.xres,
			height: this.preferredHeight || this.yres,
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
		const stride = Math.max(this.xres, this.virtWidth) * this.bytesPerPixel();
		if (stride <= 0) {
			this.dirtyY0 = 0;
			this.dirtyY1 = this.yres;
			return;
		}
		const yStart = Math.floor(off / stride) - this.yOffset;
		const yEnd = Math.floor((off + len - 1) / stride) - this.yOffset + 1;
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
					this.markFullDirty();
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
				this.markFullDirty();
				break;
			case VBE_DISPI_INDEX_VIRT_HEIGHT:
				this.recomputeVirtHeight();
				if (v >= this.yres && v <= this.virtHeight) {
					this.virtHeight = v;
				}
				break;
			case VBE_DISPI_INDEX_X_OFFSET:
				this.xOffset = v;
				this.markFullDirty();
				break;
			case VBE_DISPI_INDEX_Y_OFFSET:
				this.yOffset = v;
				this.markFullDirty();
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
		const width = this.xres;
		const height = this.yres;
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

		const bpp = this.bpp;
		const bytesPerPx = this.bytesPerPixel();
		const stride = Math.max(width, this.virtWidth) * bytesPerPx;
		const xOffBytes = this.xOffset * bytesPerPx;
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
				const bandSrc32 = (startY + this.yOffset) * stride32 + xOff32;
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
						const rowSrc32 = (y + this.yOffset) * stride32 + xOff32;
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
					const rowSrc = (y + this.yOffset) * stride + xOffBytes;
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
			const bandSrc = (startY + this.yOffset) * stride + xOffBytes;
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
					const rowSrc = (y + this.yOffset) * stride + xOffBytes;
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
			const bandSrc = (startY + this.yOffset) * stride + xOffBytes;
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
					const rowSrc = (y + this.yOffset) * stride + xOffBytes;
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
				const rowSrc = (y + this.yOffset) * stride + xOffBytes;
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
			const bandSrc = (startY + this.yOffset) * stride + xOffBytes;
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
					const rowSrc = (y + this.yOffset) * stride + xOffBytes;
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
		this.rebuildPalette32();
		this.markFullDirty();
	}
}
