// Windows graphics, display, and WDDM GPU drivers for vibeOS LiberNT.
// Covers Win16/Win9x (.drv/.vxd), NT XDDM (NT 4/2000/XP), and Vista through Windows 11 WDDM.

import { NtStatus, type NtStatusCode } from '../types';

// ---------------------------------------------------------------------------
// Shared display primitives: geometry, dirty-rect tracking, palettes, blits,
// hardware cursor (1:1 zero-drift), and RGBA scanout framebuffer.
// ---------------------------------------------------------------------------

export interface DisplayRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface RgbPaletteEntry {
	r: number;
	g: number;
	b: number;
	flags?: number;
}

export const Rop3 = {
	BLACKNESS: 0x00000042,
	NOTSRCERASE: 0x001100a6,
	NOTSRCCOPY: 0x00330008,
	SRCERASE: 0x00440328,
	DSTINVERT: 0x00550009,
	PATINVERT: 0x005a0049,
	SRCINVERT: 0x00660046,
	SRCAND: 0x008800c6,
	MERGEPAINT: 0x00bb0226,
	MERGECOPY: 0x00c000ca,
	SRCCOPY: 0x00cc0020,
	SRCPAINT: 0x00ee0086,
	PATCOPY: 0x00f00021,
	PATPAINT: 0x00fb0a09,
	WHITENESS: 0x00ff0062,
} as const;

export type Rop3Code = (typeof Rop3)[keyof typeof Rop3] | number;

export function clampRect(rect: DisplayRect, maxWidth: number, maxHeight: number): DisplayRect | null {
	const x1 = Math.max(0, Math.min(maxWidth, Math.trunc(rect.x)));
	const y1 = Math.max(0, Math.min(maxHeight, Math.trunc(rect.y)));
	const x2 = Math.max(0, Math.min(maxWidth, Math.trunc(rect.x + rect.width)));
	const y2 = Math.max(0, Math.min(maxHeight, Math.trunc(rect.y + rect.height)));
	if (x2 <= x1 || y2 <= y1) return null;
	return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function rectsOverlapOrTouch(a: DisplayRect, b: DisplayRect): boolean {
	return (
		a.x <= b.x + b.width &&
		b.x <= a.x + a.width &&
		a.y <= b.y + b.height &&
		b.y <= a.y + a.height
	);
}

function unionRects(a: DisplayRect, b: DisplayRect): DisplayRect {
	const x1 = Math.min(a.x, b.x);
	const y1 = Math.min(a.y, b.y);
	const x2 = Math.max(a.x + a.width, b.x + b.width);
	const y2 = Math.max(a.y + a.height, b.y + b.height);
	return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export class DirtyRectTracker {
	private width: number;
	private height: number;
	private rects: DisplayRect[] = [];
	private readonly maxRects: number;

	constructor(width: number, height: number, maxRects = 32) {
		this.width = Math.max(1, width);
		this.height = Math.max(1, height);
		this.maxRects = Math.max(1, maxRects);
	}

	resize(width: number, height: number): void {
		this.width = Math.max(1, width);
		this.height = Math.max(1, height);
		this.rects = [{ x: 0, y: 0, width: this.width, height: this.height }];
	}

	mark(rect: DisplayRect): void {
		const clamped = clampRect(rect, this.width, this.height);
		if (!clamped) return;

		let candidate = clamped;
		let merged = true;
		while (merged) {
			merged = false;
			for (let i = 0; i < this.rects.length; i++) {
				if (rectsOverlapOrTouch(candidate, this.rects[i])) {
					candidate = unionRects(candidate, this.rects[i]);
					this.rects.splice(i, 1);
					merged = true;
					break;
				}
			}
		}

		this.rects.push(candidate);

		// Collapse to bounding box when rect count grows past the threshold.
		if (this.rects.length > this.maxRects) {
			let bound = this.rects[0];
			for (let i = 1; i < this.rects.length; i++) {
				bound = unionRects(bound, this.rects[i]);
			}
			this.rects = [bound];
		}
	}

	markFull(): void {
		this.rects = [{ x: 0, y: 0, width: this.width, height: this.height }];
	}

	peek(): DisplayRect[] {
		return this.rects.map((r) => ({ ...r }));
	}

	isDirty(): boolean {
		return this.rects.length > 0;
	}

	getBoundingRect(): DisplayRect | null {
		if (this.rects.length === 0) return null;
		let bound = this.rects[0];
		for (let i = 1; i < this.rects.length; i++) {
			bound = unionRects(bound, this.rects[i]);
		}
		return bound;
	}

	consume(): DisplayRect[] {
		const out = this.rects;
		this.rects = [];
		return out;
	}

	clear(): void {
		this.rects = [];
	}
}

// Standard 16-color VGA / Windows 3.1 system palette.
export const VGA_16_PALETTE: readonly RgbPaletteEntry[] = [
	{ r: 0x00, g: 0x00, b: 0x00 }, // 0 black
	{ r: 0x80, g: 0x00, b: 0x00 }, // 1 maroon
	{ r: 0x00, g: 0x80, b: 0x00 }, // 2 green
	{ r: 0x80, g: 0x80, b: 0x00 }, // 3 olive
	{ r: 0x00, g: 0x00, b: 0x80 }, // 4 navy
	{ r: 0x80, g: 0x00, b: 0x80 }, // 5 purple
	{ r: 0x00, g: 0x80, b: 0x80 }, // 6 teal
	{ r: 0xc0, g: 0xc0, b: 0xc0 }, // 7 silver
	{ r: 0x80, g: 0x80, b: 0x80 }, // 8 gray
	{ r: 0xff, g: 0x00, b: 0x00 }, // 9 red
	{ r: 0x00, g: 0xff, b: 0x00 }, // 10 lime
	{ r: 0xff, g: 0xff, b: 0x00 }, // 11 yellow
	{ r: 0x00, g: 0x00, b: 0xff }, // 12 blue
	{ r: 0xff, g: 0x00, b: 0xff }, // 13 fuchsia
	{ r: 0x00, g: 0xff, b: 0xff }, // 14 aqua
	{ r: 0xff, g: 0xff, b: 0xff }, // 15 white
];

export function createDefault256Palette(): RgbPaletteEntry[] {
	const pal: RgbPaletteEntry[] = [];
	for (let i = 0; i < 16; i++) {
		pal.push({ ...VGA_16_PALETTE[i] });
	}
	// 6x6x6 RGB cube for indices 16..231.
	const steps = [0x00, 0x33, 0x66, 0x99, 0xcc, 0xff];
	for (let r = 0; r < 6; r++) {
		for (let g = 0; g < 6; g++) {
			for (let b = 0; b < 6; b++) {
				pal.push({ r: steps[r], g: steps[g], b: steps[b] });
			}
		}
	}
	// 24-level grayscale ramp for indices 232..255.
	for (let i = 0; i < 24; i++) {
		const v = Math.round((i / 23) * 255);
		pal.push({ r: v, g: v, b: v });
	}
	return pal;
}

export function packRgba32(r: number, g: number, b: number, a = 255): number {
	return ((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

export function unpackRgba32(pixel: number): [number, number, number, number] {
	return [pixel & 0xff, (pixel >>> 8) & 0xff, (pixel >>> 16) & 0xff, (pixel >>> 24) & 0xff];
}

export class RgbaFramebuffer {
	width: number;
	height: number;
	stride: number;
	rgba: Uint8ClampedArray;
	u32: Uint32Array;
	readonly dirty: DirtyRectTracker;

	constructor(width: number, height: number) {
		this.width = Math.max(1, width);
		this.height = Math.max(1, height);
		this.stride = this.width * 4;
		const buf = new ArrayBuffer(this.width * this.height * 4);
		this.rgba = new Uint8ClampedArray(buf);
		this.u32 = new Uint32Array(buf);
		this.dirty = new DirtyRectTracker(this.width, this.height);
	}

	resize(width: number, height: number): void {
		const w = Math.max(1, Math.trunc(width));
		const h = Math.max(1, Math.trunc(height));
		if (w === this.width && h === this.height) return;
		this.width = w;
		this.height = h;
		this.stride = w * 4;
		const buf = new ArrayBuffer(w * h * 4);
		this.rgba = new Uint8ClampedArray(buf);
		this.u32 = new Uint32Array(buf);
		this.dirty.resize(w, h);
	}

	clear(rgba32 = packRgba32(0, 0, 0, 255)): void {
		this.u32.fill(rgba32 >>> 0);
		this.dirty.markFull();
	}

	setPixel(x: number, y: number, r: number, g: number, b: number, a = 255): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
		this.u32[y * this.width + x] = packRgba32(r, g, b, a) >>> 0;
		this.dirty.mark({ x, y, width: 1, height: 1 });
	}

	getPixel(x: number, y: number): [number, number, number, number] {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return [0, 0, 0, 0];
		return unpackRgba32(this.u32[y * this.width + x]);
	}

	fillRect(rect: DisplayRect, r: number, g: number, b: number, a = 255): void {
		const c = clampRect(rect, this.width, this.height);
		if (!c) return;
		const packed = packRgba32(r, g, b, a) >>> 0;
		for (let row = 0; row < c.height; row++) {
			const start = (c.y + row) * this.width + c.x;
			this.u32.fill(packed, start, start + c.width);
		}
		this.dirty.mark(c);
	}
}

// Fast 32-bit row-oriented RGBA blit with optional source-key transparency and overlap safety.
export function blitRgbaFast(
	dst: RgbaFramebuffer,
	dstX: number,
	dstY: number,
	src: RgbaFramebuffer,
	srcX: number,
	srcY: number,
	width: number,
	height: number,
	options?: { rop?: Rop3Code; colorKey?: number; patternRgba?: number; alphaBlend?: boolean },
): DisplayRect | null {
	let sx = Math.trunc(srcX);
	let sy = Math.trunc(srcY);
	let dx = Math.trunc(dstX);
	let dy = Math.trunc(dstY);
	let w = Math.trunc(width);
	let h = Math.trunc(height);

	if (dx < 0) {
		sx -= dx;
		w += dx;
		dx = 0;
	}
	if (dy < 0) {
		sy -= dy;
		h += dy;
		dy = 0;
	}
	if (sx < 0) {
		dx -= sx;
		w += sx;
		sx = 0;
	}
	if (sy < 0) {
		dy -= sy;
		h += sy;
		sy = 0;
	}
	w = Math.min(w, dst.width - dx, src.width - sx);
	h = Math.min(h, dst.height - dy, src.height - sy);
	if (w <= 0 || h <= 0) return null;

	const rop = options?.rop ?? Rop3.SRCCOPY;
	const hasKey = options?.colorKey !== undefined;
	const colorKey = (options?.colorKey ?? 0) >>> 0;
	const pat = (options?.patternRgba ?? packRgba32(255, 255, 255, 255)) >>> 0;
	const alphaBlend = options?.alphaBlend === true;

	// Fast path: opaque SRCCOPY with TypedArray row copies.
	if (rop === Rop3.SRCCOPY && !hasKey && !alphaBlend) {
		const sameBuffer = dst.u32 === src.u32;
		const reverseY = sameBuffer && dy > sy;
		for (let i = 0; i < h; i++) {
			const row = reverseY ? h - 1 - i : i;
			const srcOff = (sy + row) * src.width + sx;
			const dstOff = (dy + row) * dst.width + dx;
			if (sameBuffer) {
				dst.u32.copyWithin(dstOff, srcOff, srcOff + w);
			} else {
				dst.u32.set(src.u32.subarray(srcOff, srcOff + w), dstOff);
			}
		}
		const rect: DisplayRect = { x: dx, y: dy, width: w, height: h };
		dst.dirty.mark(rect);
		return rect;
	}

	const reverseY = dst.u32 === src.u32 && dy > sy;
	for (let i = 0; i < h; i++) {
		const row = reverseY ? h - 1 - i : i;
		const srcRow = (sy + row) * src.width + sx;
		const dstRow = (dy + row) * dst.width + dx;
		for (let col = 0; col < w; col++) {
			const sp = src.u32[srcRow + col];
			if (hasKey && (sp & 0x00ffffff) === (colorKey & 0x00ffffff)) continue;

			if (alphaBlend) {
				const sa = (sp >>> 24) & 0xff;
				if (sa === 0) continue;
				if (sa === 255) {
					dst.u32[dstRow + col] = sp;
					continue;
				}
				const dp = dst.u32[dstRow + col];
				const inv = 255 - sa;
				const r = (((sp & 0xff) * sa + (dp & 0xff) * inv) / 255) | 0;
				const g = ((((sp >>> 8) & 0xff) * sa + ((dp >>> 8) & 0xff) * inv) / 255) | 0;
				const b = ((((sp >>> 16) & 0xff) * sa + ((dp >>> 16) & 0xff) * inv) / 255) | 0;
				dst.u32[dstRow + col] = packRgba32(r, g, b, 255) >>> 0;
				continue;
			}

			const dp = dst.u32[dstRow + col];
			let out = sp;
			switch (rop) {
				case Rop3.BLACKNESS:
					out = 0xff000000;
					break;
				case Rop3.WHITENESS:
					out = 0xffffffff;
					break;
				case Rop3.PATCOPY:
					out = pat;
					break;
				case Rop3.DSTINVERT:
					out = ((~dp) & 0x00ffffff) | 0xff000000;
					break;
				case Rop3.NOTSRCCOPY:
					out = ((~sp) & 0x00ffffff) | 0xff000000;
					break;
				case Rop3.SRCINVERT:
					out = ((sp ^ dp) & 0x00ffffff) | 0xff000000;
					break;
				case Rop3.SRCPAINT:
					out = ((sp | dp) & 0x00ffffff) | 0xff000000;
					break;
				case Rop3.SRCAND:
					out = ((sp & dp) & 0x00ffffff) | 0xff000000;
					break;
				case Rop3.PATINVERT:
					out = ((pat ^ dp) & 0x00ffffff) | 0xff000000;
					break;
				default:
					out = sp;
					break;
			}
			dst.u32[dstRow + col] = out >>> 0;
		}
	}

	const rect: DisplayRect = { x: dx, y: dy, width: w, height: h };
	dst.dirty.mark(rect);
	return rect;
}

export type HardwareCursorFormat = 'monochrome' | 'color-rgba' | 'color-bgra' | 'masked-color';

export interface HardwareCursorShape {
	width: number;
	height: number;
	xHot: number;
	yHot: number;
	format: HardwareCursorFormat;
	pitch: number;
	// For monochrome: top half is AND mask, bottom half is XOR mask (1bpp).
	// For color-rgba / color-bgra / masked-color: 32bpp pixel buffer.
	pixels: Uint8Array;
}

export interface HardwareCursorState {
	visible: boolean;
	// Exact 1:1 scanout integer coordinates (zero acceleration, zero drift).
	x: number;
	y: number;
	xHot: number;
	yHot: number;
	shape: HardwareCursorShape | null;
	generation: number;
}

export type CursorChangeListener = (state: Readonly<HardwareCursorState>) => void;

export class HardwareCursorController {
	private state: HardwareCursorState = {
		visible: false,
		x: 0,
		y: 0,
		xHot: 0,
		yHot: 0,
		shape: null,
		generation: 0,
	};
	private readonly listeners = new Set<CursorChangeListener>();

	getState(): HardwareCursorState {
		return {
			...this.state,
			shape: this.state.shape
				? { ...this.state.shape, pixels: new Uint8Array(this.state.shape.pixels) }
				: null,
		};
	}

	onChange(listener: CursorChangeListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(): void {
		this.state.generation++;
		const snap = this.getState();
		for (const listener of this.listeners) {
			listener(snap);
		}
	}

	setPosition(x: number, y: number, visible?: boolean): void {
		// Enforce 1:1 integer pixel alignment so guest and host cursors never drift.
		this.state.x = Math.trunc(x);
		this.state.y = Math.trunc(y);
		if (visible !== undefined) {
			this.state.visible = visible;
		}
		this.emit();
	}

	setVisible(visible: boolean): void {
		this.state.visible = visible;
		this.emit();
	}

	setShape(shape: HardwareCursorShape | null): void {
		if (!shape) {
			this.state.shape = null;
			this.state.visible = false;
			this.emit();
			return;
		}
		this.state.shape = {
			...shape,
			pixels: new Uint8Array(shape.pixels),
		};
		this.state.xHot = Math.trunc(shape.xHot);
		this.state.yHot = Math.trunc(shape.yHot);
		this.emit();
	}

	// Composites the hardware cursor directly into a destination RGBA framebuffer.
	compositeInto(dst: RgbaFramebuffer): DisplayRect | null {
		if (!this.state.visible || !this.state.shape) return null;
		const shape = this.state.shape;
		const originX = this.state.x - shape.xHot;
		const originY = this.state.y - shape.yHot;

		const bounds = clampRect(
			{ x: originX, y: originY, width: shape.width, height: shape.height },
			dst.width,
			dst.height,
		);
		if (!bounds) return null;

		if (shape.format === 'monochrome') {
			const andBytesPerRow = shape.pitch > 0 ? shape.pitch : Math.ceil(shape.width / 8);
			const xorOffset = andBytesPerRow * shape.height;
			for (let py = 0; py < shape.height; py++) {
				const dy = originY + py;
				if (dy < 0 || dy >= dst.height) continue;
				for (let px = 0; px < shape.width; px++) {
					const dx = originX + px;
					if (dx < 0 || dx >= dst.width) continue;
					const byteIdx = py * andBytesPerRow + (px >>> 3);
					const bitMask = 0x80 >>> (px & 7);
					const andBit = (shape.pixels[byteIdx] & bitMask) !== 0 ? 1 : 0;
					const xorBit = (shape.pixels[xorOffset + byteIdx] & bitMask) !== 0 ? 1 : 0;
					const idx = dy * dst.width + dx;
					if (andBit === 0 && xorBit === 0) {
						dst.u32[idx] = 0xff000000;
					} else if (andBit === 0 && xorBit === 1) {
						dst.u32[idx] = 0xffffffff;
					} else if (andBit === 1 && xorBit === 1) {
						dst.u32[idx] = ((~dst.u32[idx]) & 0x00ffffff) | 0xff000000;
					}
					// andBit === 1 && xorBit === 0 leaves destination pixel transparent.
				}
			}
			dst.dirty.mark(bounds);
			return bounds;
		}

		const isBgra = shape.format === 'color-bgra';
		const isMasked = shape.format === 'masked-color';
		const rowPitch = shape.pitch > 0 ? shape.pitch : shape.width * 4;
		for (let py = 0; py < shape.height; py++) {
			const dy = originY + py;
			if (dy < 0 || dy >= dst.height) continue;
			for (let px = 0; px < shape.width; px++) {
				const dx = originX + px;
				if (dx < 0 || dx >= dst.width) continue;
				const off = py * rowPitch + px * 4;
				const c0 = shape.pixels[off] ?? 0;
				const c1 = shape.pixels[off + 1] ?? 0;
				const c2 = shape.pixels[off + 2] ?? 0;
				const a = shape.pixels[off + 3] ?? 255;
				const r = isBgra ? c2 : c0;
				const g = c1;
				const b = isBgra ? c0 : c2;
				const idx = dy * dst.width + dx;

				if (isMasked) {
					if (a === 0xff) {
						// Mask bit set: XOR against destination.
						const dp = dst.u32[idx];
						const sr = r ^ (dp & 0xff);
						const sg = g ^ ((dp >>> 8) & 0xff);
						const sb = b ^ ((dp >>> 16) & 0xff);
						dst.u32[idx] = packRgba32(sr, sg, sb, 255) >>> 0;
					} else {
						dst.u32[idx] = packRgba32(r, g, b, 255) >>> 0;
					}
					continue;
				}

				if (a === 0) continue;
				if (a === 255) {
					dst.u32[idx] = packRgba32(r, g, b, 255) >>> 0;
				} else {
					const dp = dst.u32[idx];
					const inv = 255 - a;
					const nr = ((r * a + (dp & 0xff) * inv) / 255) | 0;
					const ng = ((g * a + ((dp >>> 8) & 0xff) * inv) / 255) | 0;
					const nb = ((b * a + ((dp >>> 16) & 0xff) * inv) / 255) | 0;
					dst.u32[idx] = packRgba32(nr, ng, nb, 255) >>> 0;
				}
			}
		}
		dst.dirty.mark(bounds);
		return bounds;
	}
}

export interface PresentFrameEvent {
	driver: string;
	width: number;
	height: number;
	stride: number;
	rgba: Uint8ClampedArray;
	dirtyRects: DisplayRect[];
	vsyncCount: number;
	timestampMs: number;
	cursor: HardwareCursorState;
}

export type PresentHook = (event: PresentFrameEvent) => void;

// ---------------------------------------------------------------------------
// Driver catalog metadata covering Win16/Win9x, NT XDDM, and WDDM.
// ---------------------------------------------------------------------------

export type DisplayDriverEra = 'win16' | 'win9x' | 'nt-xddm' | 'wddm';
export type DisplayDriverModel =
	| 'win16-drv'
	| 'win9x-vxd'
	| 'xddm-port'
	| 'xddm-miniport'
	| 'xddm-gdi-dll'
	| 'xddm-dxg'
	| 'wddm-kernel'
	| 'wddm-vmm'
	| 'wddm-kmd'
	| 'wddm-kmdod';

export interface DisplayDriverDescriptor {
	name: string;
	era: DisplayDriverEra;
	model: DisplayDriverModel;
	windowsVersions: string[];
	description: string;
	capabilities: string[];
}

export const DISPLAY_GPU_DRIVERS: readonly DisplayDriverDescriptor[] = [
	// Win16 / Win9x Display Drivers
	{
		name: 'vga.drv',
		era: 'win16',
		model: 'win16-drv',
		windowsVersions: ['1.0', '2.0', '3.0', '3.1', '95', '98', 'ME'],
		description: 'Standard VGA 640x480 16-color planar GDI display driver',
		capabilities: ['mode-set', 'palette-16', 'bitblt-rop3', 'hw-cursor'],
	},
	{
		name: 'supervga.drv',
		era: 'win16',
		model: 'win16-drv',
		windowsVersions: ['3.1', '95', '98'],
		description: 'Super VGA 800x600 4bpp/8bpp display driver',
		capabilities: ['mode-set', 'palette-256', 'bitblt-rop3', 'hw-cursor'],
	},
	{
		name: 'svga256.drv',
		era: 'win16',
		model: 'win16-drv',
		windowsVersions: ['3.1', '95', '98'],
		description: '256-color packed-pixel SVGA display driver up to 1024x768',
		capabilities: ['mode-set', 'palette-256', 'bitblt-rop3', 'linear-fb', 'hw-cursor'],
	},
	{
		name: 's3.drv',
		era: 'win9x',
		model: 'win16-drv',
		windowsVersions: ['3.1', '95', '98', 'ME'],
		description: 'S3 Trio64 / ViRGE 2D-accelerated display driver with hardware BitBlt and cursor',
		capabilities: ['mode-set', 'palette-256', 'bitblt-rop3', 'accel-2d', 'linear-fb', 'hw-cursor'],
	},
	{
		name: 'cirrus.drv',
		era: 'win9x',
		model: 'win16-drv',
		windowsVersions: ['3.1', '95', '98', 'ME'],
		description: 'Cirrus Logic GD543x/GD5446 2D-accelerated linear framebuffer display driver',
		capabilities: ['mode-set', 'palette-256', 'bitblt-rop3', 'accel-2d', 'linear-fb', 'hw-cursor'],
	},
	{
		name: 'vdd.vxd',
		era: 'win9x',
		model: 'win9x-vxd',
		windowsVersions: ['3.1', '95', '98', 'ME'],
		description: 'Virtual Display Driver VxD for VGA register trapping and VM display virtualization',
		capabilities: ['vga-trap', 'vm-focus', 'mode-virtualization'],
	},
	{
		name: 'vflatd.vxd',
		era: 'win9x',
		model: 'win9x-vxd',
		windowsVersions: ['3.1', '95', '98', 'ME'],
		description: 'Virtual Flat Frame Buffer VxD mapping banked SVGA windows to linear apertures',
		capabilities: ['linear-aperture', 'bank-switching', 'page-fault-emulation'],
	},
	{
		name: 'ddraw.vxd',
		era: 'win9x',
		model: 'win9x-vxd',
		windowsVersions: ['95', '98', 'ME'],
		description: 'DirectDraw VxD HAL for surfaces, page flipping, color-keyed Blt, and VBlank sync',
		capabilities: ['surfaces', 'page-flip', 'colorkey-blt', 'vblank'],
	},

	// NT XDDM Drivers (NT 4 / 2000 / XP)
	{
		name: 'videoprt.sys',
		era: 'nt-xddm',
		model: 'xddm-port',
		windowsVersions: ['NT 4.0', '2000', 'XP', '2003'],
		description: 'NT Video Port Driver dispatching IOCTL_VIDEO_* requests to XDDM miniports',
		capabilities: ['ioctl-dispatch', 'vram-mapping', 'miniport-registry', 'hw-pointer'],
	},
	{
		name: 'vga.sys',
		era: 'nt-xddm',
		model: 'xddm-miniport',
		windowsVersions: ['NT 4.0', '2000', 'XP', '2003'],
		description: 'NT VGA video miniport driver (640x480x4bpp, 320x200x8bpp)',
		capabilities: ['xddm-miniport', 'vga-modes', 'color-registers'],
	},
	{
		name: 'vgapnp.sys',
		era: 'nt-xddm',
		model: 'xddm-miniport',
		windowsVersions: ['2000', 'XP', '2003'],
		description: 'NT PnP VGA fallback video miniport with ACPI/EDID child enumeration',
		capabilities: ['xddm-miniport', 'pnp', 'vga-modes', 'color-registers'],
	},
	{
		name: 'vbe.sys',
		era: 'nt-xddm',
		model: 'xddm-miniport',
		windowsVersions: ['NT 4.0', '2000', 'XP', '2003'],
		description: 'VESA BIOS Extensions 2.0/3.0 linear framebuffer miniport up to 1920x1080x32',
		capabilities: ['xddm-miniport', 'vbe-lfb', 'high-res', 'hw-pointer'],
	},
	{
		name: 'framebuf.dll',
		era: 'nt-xddm',
		model: 'xddm-gdi-dll',
		windowsVersions: ['NT 4.0', '2000', 'XP', '2003'],
		description: 'NT GDI linear framebuffer display driver DLL (DrvEnablePDEV, DrvBitBlt, DrvMovePointer)',
		capabilities: ['gdi-ddi', 'bitblt-rop3', 'hw-pointer', 'palette'],
	},
	{
		name: 'vboxvideo.sys',
		era: 'nt-xddm',
		model: 'xddm-miniport',
		windowsVersions: ['2000', 'XP', '2003'],
		description: 'VirtualBox XDDM guest video miniport with dynamic resize, VBVA dirty rects, and 1:1 pointer',
		capabilities: ['xddm-miniport', 'dynamic-resize', 'vbva-dirty-rects', 'hw-pointer'],
	},
	{
		name: 'vmx_svga.sys',
		era: 'nt-xddm',
		model: 'xddm-miniport',
		windowsVersions: ['2000', 'XP', '2003'],
		description: 'VMware SVGA-II XDDM miniport with FIFO command ring and alpha cursor',
		capabilities: ['xddm-miniport', 'svga-fifo', 'rect-copy', 'alpha-cursor'],
	},
	{
		name: 'dxg.sys',
		era: 'nt-xddm',
		model: 'xddm-dxg',
		windowsVersions: ['2000', 'XP', '2003'],
		description: 'NT DirectX Graphics Kernel (DirectDraw/Direct3D surface and flip manager for XDDM)',
		capabilities: ['ddraw-kernel', 'surfaces', 'blt', 'flip'],
	},

	// Vista / 7 / 8.1 / 10 / 11 WDDM Drivers
	{
		name: 'dxgkrnl.sys',
		era: 'wddm',
		model: 'wddm-kernel',
		windowsVersions: ['Vista', '7', '8.1', '10', '11'],
		description: 'DirectX Graphics Kernel Subsystem (WDDM 1.0-3.2 VidPN, DDI dispatch, VSync, present, cursor)',
		capabilities: ['vidpn', 'ddi-dispatch', 'vsync', 'dirty-rects', 'hw-cursor-1to1', 'present-hooks'],
	},
	{
		name: 'dxgmms1.sys',
		era: 'wddm',
		model: 'wddm-vmm',
		windowsVersions: ['Vista', '7', '8.1'],
		description: 'WDDM 1.x Video Memory Manager and DMA scheduler',
		capabilities: ['vram-segments', 'paging', 'dma-scheduler'],
	},
	{
		name: 'dxgmms2.sys',
		era: 'wddm',
		model: 'wddm-vmm',
		windowsVersions: ['10', '11'],
		description: 'WDDM 2.0-3.2 Video Memory Manager with GPUVA, residency, monitored fences, and HAGS',
		capabilities: ['gpuva', 'residency', 'monitored-fences', 'hags'],
	},
	{
		name: 'BasicDisplay.sys',
		era: 'wddm',
		model: 'wddm-kmdod',
		windowsVersions: ['8.1', '10', '11'],
		description: 'Microsoft Basic Display Driver (display-only KMDOD over GOP/VESA linear framebuffer)',
		capabilities: ['kmdod', 'vidpn', 'linear-fb', 'hw-cursor-1to1'],
	},
	{
		name: 'BasicRender.sys',
		era: 'wddm',
		model: 'wddm-kmd',
		windowsVersions: ['8.1', '10', '11'],
		description: 'Microsoft Basic Render Driver (WARP render-only WDDM software GPU)',
		capabilities: ['render-only', 'warp-raster', 'allocations', 'command-submit'],
	},
	{
		name: 'VBoxWddm.sys',
		era: 'wddm',
		model: 'wddm-kmd',
		windowsVersions: ['Vista', '7', '8.1', '10', '11'],
		description: 'VirtualBox WDDM guest display and GPU miniport with dynamic VidPN and zero-drift cursor',
		capabilities: ['vidpn', 'dynamic-resize', 'allocations', 'present', 'hw-cursor-1to1'],
	},
	{
		name: 'vgpu_wddm.sys',
		era: 'wddm',
		model: 'wddm-kmd',
		windowsVersions: ['Vista', '7', '8.1', '10', '11'],
		description: 'vibeOS paravirtual WDDM 3.1 GPU driver with 4K@120Hz VidPN, fast RGBA present hooks, and 1:1 cursor',
		capabilities: ['vidpn-4k-120', 'allocations', 'command-submit', 'present-hooks', 'dirty-rects', 'hw-cursor-1to1', 'vsync'],
	},
];

// ---------------------------------------------------------------------------
// 1. Win16 / Win9x Display Drivers (.drv and .vxd)
// ---------------------------------------------------------------------------

export interface Win16DisplayMode {
	modeId: number;
	width: number;
	height: number;
	bpp: 4 | 8 | 16 | 24 | 32;
	planar: boolean;
	linearFramebuffer: boolean;
	refreshHz: number;
}

export interface Win16DriverConfig {
	name: string;
	modes: Win16DisplayMode[];
	defaultModeId: number;
	vramBytes: number;
	accelerated2d: boolean;
}

export class Win16DisplayDriver {
	readonly name: string;
	readonly modes: readonly Win16DisplayMode[];
	readonly vramBytes: number;
	readonly accelerated2d: boolean;
	readonly cursor = new HardwareCursorController();

	private currentMode: Win16DisplayMode;
	private palette: RgbPaletteEntry[];
	private linearVram: Uint8Array;
	readonly scanout: RgbaFramebuffer;
	private enabled = false;
	private bltCount = 0;

	constructor(config: Win16DriverConfig) {
		this.name = config.name;
		this.modes = config.modes;
		this.vramBytes = config.vramBytes;
		this.accelerated2d = config.accelerated2d;
		this.currentMode =
			config.modes.find((m) => m.modeId === config.defaultModeId) ?? config.modes[0];
		this.palette = createDefault256Palette();
		this.linearVram = new Uint8Array(this.vramBytes);
		this.scanout = new RgbaFramebuffer(this.currentMode.width, this.currentMode.height);
		this.scanout.clear(packRgba32(0, 0, 0, 255));
	}

	enable(modeId?: number): Win16DisplayMode {
		this.enabled = true;
		if (modeId !== undefined) {
			return this.setMode(modeId);
		}
		return this.currentMode;
	}

	disable(): void {
		this.enabled = false;
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	getCurrentMode(): Win16DisplayMode {
		return { ...this.currentMode };
	}

	getPitch(): number {
		const m = this.currentMode;
		if (m.bpp === 4) return Math.ceil(m.width / 2);
		return m.width * (m.bpp / 8);
	}

	getLinearFramebuffer(): Uint8Array {
		return this.linearVram;
	}

	getBltCount(): number {
		return this.bltCount;
	}

	setMode(modeId: number): Win16DisplayMode {
		const found = this.modes.find((m) => m.modeId === modeId);
		if (!found) {
			throw new Error(`${this.name}: unsupported mode ${modeId}`);
		}
		this.currentMode = found;
		this.scanout.resize(found.width, found.height);
		this.linearVram.fill(0);
		this.scanout.clear(packRgba32(0, 0, 0, 255));
		return { ...found };
	}

	setPaletteEntries(startIndex: number, entries: readonly RgbPaletteEntry[]): number {
		let written = 0;
		for (let i = 0; i < entries.length; i++) {
			const idx = startIndex + i;
			if (idx < 0 || idx >= this.palette.length) continue;
			this.palette[idx] = {
				r: entries[i].r & 0xff,
				g: entries[i].g & 0xff,
				b: entries[i].b & 0xff,
				flags: entries[i].flags ?? 0,
			};
			written++;
		}
		if (this.currentMode.bpp <= 8) {
			this.flushLinearToScanout();
		}
		return written;
	}

	getPaletteEntries(startIndex: number, count: number): RgbPaletteEntry[] {
		const out: RgbPaletteEntry[] = [];
		for (let i = 0; i < count; i++) {
			const idx = startIndex + i;
			if (idx >= 0 && idx < this.palette.length) {
				out.push({ ...this.palette[idx] });
			}
		}
		return out;
	}

	writeLinearPixel(x: number, y: number, value: number): void {
		const m = this.currentMode;
		if (x < 0 || y < 0 || x >= m.width || y >= m.height) return;
		const pitch = this.getPitch();
		if (m.bpp === 4) {
			const byteIdx = y * pitch + (x >>> 1);
			if (byteIdx < this.linearVram.length) {
				const nibble = value & 0x0f;
				if ((x & 1) === 0) {
					this.linearVram[byteIdx] = (this.linearVram[byteIdx] & 0x0f) | (nibble << 4);
				} else {
					this.linearVram[byteIdx] = (this.linearVram[byteIdx] & 0xf0) | nibble;
				}
			}
			const c = this.palette[value & 0x0f];
			this.scanout.setPixel(x, y, c.r, c.g, c.b, 255);
			return;
		}
		if (m.bpp === 8) {
			const byteIdx = y * pitch + x;
			if (byteIdx < this.linearVram.length) {
				this.linearVram[byteIdx] = value & 0xff;
			}
			const c = this.palette[value & 0xff];
			this.scanout.setPixel(x, y, c.r, c.g, c.b, 255);
			return;
		}
		if (m.bpp === 16) {
			const byteIdx = y * pitch + x * 2;
			if (byteIdx + 1 < this.linearVram.length) {
				this.linearVram[byteIdx] = value & 0xff;
				this.linearVram[byteIdx + 1] = (value >>> 8) & 0xff;
			}
			const r = (((value >>> 11) & 0x1f) * 255 / 31) | 0;
			const g = (((value >>> 5) & 0x3f) * 255 / 63) | 0;
			const b = ((value & 0x1f) * 255 / 31) | 0;
			this.scanout.setPixel(x, y, r, g, b, 255);
			return;
		}
		if (m.bpp === 24) {
			const byteIdx = y * pitch + x * 3;
			const r = value & 0xff;
			const g = (value >>> 8) & 0xff;
			const b = (value >>> 16) & 0xff;
			if (byteIdx + 2 < this.linearVram.length) {
				this.linearVram[byteIdx] = b;
				this.linearVram[byteIdx + 1] = g;
				this.linearVram[byteIdx + 2] = r;
			}
			this.scanout.setPixel(x, y, r, g, b, 255);
			return;
		}
		const byteIdx = y * pitch + x * 4;
		const r = value & 0xff;
		const g = (value >>> 8) & 0xff;
		const b = (value >>> 16) & 0xff;
		const a = ((value >>> 24) & 0xff) || 255;
		if (byteIdx + 3 < this.linearVram.length) {
			this.linearVram[byteIdx] = b;
			this.linearVram[byteIdx + 1] = g;
			this.linearVram[byteIdx + 2] = r;
			this.linearVram[byteIdx + 3] = a;
		}
		this.scanout.setPixel(x, y, r, g, b, a);
	}

	flushLinearToScanout(): void {
		const m = this.currentMode;
		const pitch = this.getPitch();
		if (m.bpp === 4) {
			for (let y = 0; y < m.height; y++) {
				const rowOff = y * pitch;
				for (let x = 0; x < m.width; x++) {
					const byte = this.linearVram[rowOff + (x >>> 1)] ?? 0;
					const idx = (x & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					const c = this.palette[idx];
					this.scanout.u32[y * m.width + x] = packRgba32(c.r, c.g, c.b, 255) >>> 0;
				}
			}
			this.scanout.dirty.markFull();
			return;
		}
		if (m.bpp === 8) {
			for (let y = 0; y < m.height; y++) {
				const rowOff = y * pitch;
				for (let x = 0; x < m.width; x++) {
					const c = this.palette[this.linearVram[rowOff + x] ?? 0];
					this.scanout.u32[y * m.width + x] = packRgba32(c.r, c.g, c.b, 255) >>> 0;
				}
			}
			this.scanout.dirty.markFull();
			return;
		}
		if (m.bpp === 16) {
			for (let y = 0; y < m.height; y++) {
				const rowOff = y * pitch;
				for (let x = 0; x < m.width; x++) {
					const off = rowOff + x * 2;
					const v = (this.linearVram[off] ?? 0) | ((this.linearVram[off + 1] ?? 0) << 8);
					const r = (((v >>> 11) & 0x1f) * 255 / 31) | 0;
					const g = (((v >>> 5) & 0x3f) * 255 / 63) | 0;
					const b = ((v & 0x1f) * 255 / 31) | 0;
					this.scanout.u32[y * m.width + x] = packRgba32(r, g, b, 255) >>> 0;
				}
			}
			this.scanout.dirty.markFull();
			return;
		}
		if (m.bpp === 24) {
			for (let y = 0; y < m.height; y++) {
				const rowOff = y * pitch;
				for (let x = 0; x < m.width; x++) {
					const off = rowOff + x * 3;
					const b = this.linearVram[off] ?? 0;
					const g = this.linearVram[off + 1] ?? 0;
					const r = this.linearVram[off + 2] ?? 0;
					this.scanout.u32[y * m.width + x] = packRgba32(r, g, b, 255) >>> 0;
				}
			}
			this.scanout.dirty.markFull();
			return;
		}
		for (let y = 0; y < m.height; y++) {
			const rowOff = y * pitch;
			for (let x = 0; x < m.width; x++) {
				const off = rowOff + x * 4;
				const b = this.linearVram[off] ?? 0;
				const g = this.linearVram[off + 1] ?? 0;
				const r = this.linearVram[off + 2] ?? 0;
				this.scanout.u32[y * m.width + x] = packRgba32(r, g, b, 255) >>> 0;
			}
		}
		this.scanout.dirty.markFull();
	}

	bitBlt(
		dstX: number,
		dstY: number,
		width: number,
		height: number,
		src: RgbaFramebuffer | null,
		srcX: number,
		srcY: number,
		rop: Rop3Code = Rop3.SRCCOPY,
		patternRgba?: number,
	): DisplayRect | null {
		this.bltCount++;
		const source = src ?? this.scanout;
		return blitRgbaFast(this.scanout, dstX, dstY, source, srcX, srcY, width, height, {
			rop,
			patternRgba,
		});
	}

	setCursorShape(shape: HardwareCursorShape | null): void {
		this.cursor.setShape(shape);
	}

	moveCursor(x: number, y: number, visible = true): void {
		this.cursor.setPosition(x, y, visible);
	}
}

export interface VddVmDisplayState {
	vmId: number;
	vgaRegisters: Map<number, number>;
	mode: number;
	fullscreen: boolean;
}

// vdd.vxd: Win3.1 / Win9x Virtual Display Driver VxD.
export class VddVxdDriver {
	readonly name = 'vdd.vxd';
	private readonly vms = new Map<number, VddVmDisplayState>();
	private focusedVmId = 1;

	constructor() {
		this.createVm(1);
	}

	createVm(vmId: number): VddVmDisplayState {
		const state: VddVmDisplayState = {
			vmId,
			vgaRegisters: new Map<number, number>([
				[0x3c0, 0x00],
				[0x3c2, 0xe3],
				[0x3c4, 0x00],
				[0x3ce, 0x00],
				[0x3d4, 0x00],
			]),
			mode: 0x03,
			fullscreen: false,
		};
		this.vms.set(vmId, state);
		return state;
	}

	setFocus(vmId: number): boolean {
		if (!this.vms.has(vmId)) return false;
		this.focusedVmId = vmId;
		return true;
	}

	getFocusedVm(): number {
		return this.focusedVmId;
	}

	trapPortWrite(vmId: number, port: number, value: number): void {
		const vm = this.vms.get(vmId) ?? this.createVm(vmId);
		vm.vgaRegisters.set(port & 0xffff, value & 0xff);
	}

	trapPortRead(vmId: number, port: number): number {
		const vm = this.vms.get(vmId);
		if (!vm) return 0xff;
		return vm.vgaRegisters.get(port & 0xffff) ?? 0x00;
	}

	setVmMode(vmId: number, mode: number, fullscreen = false): void {
		const vm = this.vms.get(vmId) ?? this.createVm(vmId);
		vm.mode = mode;
		vm.fullscreen = fullscreen;
	}

	getVmState(vmId: number): VddVmDisplayState | null {
		return this.vms.get(vmId) ?? null;
	}
}

// vflatd.vxd: Virtual Flat Frame Buffer VxD mapping 64 KiB SVGA banks into a linear aperture.
export class VflatdVxdDriver {
	readonly name = 'vflatd.vxd';
	readonly bankSize: number;
	readonly totalBytes: number;
	private readonly vram: Uint8Array;
	private activeBank = 0;
	private bankSwitchCount = 0;

	constructor(totalBytes = 4 * 1024 * 1024, bankSize = 65536) {
		this.totalBytes = totalBytes;
		this.bankSize = bankSize;
		this.vram = new Uint8Array(totalBytes);
	}

	private selectBankForOffset(linearOffset: number): number {
		const bank = Math.floor(linearOffset / this.bankSize);
		if (bank !== this.activeBank) {
			this.activeBank = bank;
			this.bankSwitchCount++;
		}
		return bank;
	}

	writeLinear(offset: number, data: Uint8Array): number {
		let written = 0;
		for (let i = 0; i < data.length; i++) {
			const addr = offset + i;
			if (addr < 0 || addr >= this.totalBytes) break;
			this.selectBankForOffset(addr);
			this.vram[addr] = data[i];
			written++;
		}
		return written;
	}

	readLinear(offset: number, length: number): Uint8Array {
		const clampedLen = Math.max(0, Math.min(length, this.totalBytes - offset));
		const out = new Uint8Array(clampedLen);
		for (let i = 0; i < clampedLen; i++) {
			const addr = offset + i;
			this.selectBankForOffset(addr);
			out[i] = this.vram[addr];
		}
		return out;
	}

	getActiveBank(): number {
		return this.activeBank;
	}

	getBankSwitchCount(): number {
		return this.bankSwitchCount;
	}

	getBackingMemory(): Uint8Array {
		return this.vram;
	}
}

export interface DirectDrawSurface {
	id: number;
	width: number;
	height: number;
	isPrimary: boolean;
	framebuffer: RgbaFramebuffer;
	colorKey?: number;
	backBufferId?: number;
}

// ddraw.vxd: Win9x DirectDraw HAL VxD.
export class DdrawVxdDriver {
	readonly name = 'ddraw.vxd';
	private nextSurfaceId = 1;
	private readonly surfaces = new Map<number, DirectDrawSurface>();
	private primaryId: number | null = null;
	private vblankCount = 0;
	private flipCount = 0;

	createSurface(
		width: number,
		height: number,
		options?: { isPrimary?: boolean; withBackBuffer?: boolean; colorKey?: number },
	): DirectDrawSurface {
		const id = this.nextSurfaceId++;
		const surface: DirectDrawSurface = {
			id,
			width,
			height,
			isPrimary: options?.isPrimary === true,
			framebuffer: new RgbaFramebuffer(width, height),
			colorKey: options?.colorKey,
		};
		this.surfaces.set(id, surface);
		if (surface.isPrimary) {
			this.primaryId = id;
		}
		if (options?.withBackBuffer) {
			const back = this.createSurface(width, height, { isPrimary: false });
			surface.backBufferId = back.id;
		}
		return surface;
	}

	getSurface(id: number): DirectDrawSurface | null {
		return this.surfaces.get(id) ?? null;
	}

	getPrimarySurface(): DirectDrawSurface | null {
		return this.primaryId !== null ? this.surfaces.get(this.primaryId) ?? null : null;
	}

	destroySurface(id: number): boolean {
		const surf = this.surfaces.get(id);
		if (!surf) return false;
		if (surf.backBufferId !== undefined) {
			this.surfaces.delete(surf.backBufferId);
		}
		if (this.primaryId === id) {
			this.primaryId = null;
		}
		return this.surfaces.delete(id);
	}

	blt(
		dstId: number,
		dstX: number,
		dstY: number,
		srcId: number,
		srcRect: DisplayRect,
		options?: { useColorKey?: boolean; rop?: Rop3Code },
	): DisplayRect | null {
		const dst = this.surfaces.get(dstId);
		const src = this.surfaces.get(srcId);
		if (!dst || !src) return null;
		return blitRgbaFast(
			dst.framebuffer,
			dstX,
			dstY,
			src.framebuffer,
			srcRect.x,
			srcRect.y,
			srcRect.width,
			srcRect.height,
			{
				rop: options?.rop ?? Rop3.SRCCOPY,
				colorKey: options?.useColorKey ? src.colorKey : undefined,
			},
		);
	}

	flip(primaryId?: number): boolean {
		const targetId = primaryId ?? this.primaryId;
		if (targetId === null) return false;
		const primary = this.surfaces.get(targetId);
		if (!primary || primary.backBufferId === undefined) return false;
		const back = this.surfaces.get(primary.backBufferId);
		if (!back) return false;

		// Swap backing buffers to perform zero-copy page flip.
		const tmp = primary.framebuffer;
		primary.framebuffer = back.framebuffer;
		back.framebuffer = tmp;
		primary.framebuffer.dirty.markFull();
		this.flipCount++;
		this.vblankCount++;
		return true;
	}

	waitForVerticalBlank(): number {
		this.vblankCount++;
		return this.vblankCount;
	}

	getStats(): { vblankCount: number; flipCount: number; surfaceCount: number } {
		return {
			vblankCount: this.vblankCount,
			flipCount: this.flipCount,
			surfaceCount: this.surfaces.size,
		};
	}
}

export interface Win16DriverSuite {
	vgaDrv: Win16DisplayDriver;
	supervgaDrv: Win16DisplayDriver;
	svga256Drv: Win16DisplayDriver;
	s3Drv: Win16DisplayDriver;
	cirrusDrv: Win16DisplayDriver;
	vddVxd: VddVxdDriver;
	vflatdVxd: VflatdVxdDriver;
	ddrawVxd: DdrawVxdDriver;
}

export function createWin16DriverSuite(): Win16DriverSuite {
	const vgaDrv = new Win16DisplayDriver({
		name: 'vga.drv',
		defaultModeId: 0x12,
		vramBytes: 256 * 1024,
		accelerated2d: false,
		modes: [
			{ modeId: 0x12, width: 640, height: 480, bpp: 4, planar: true, linearFramebuffer: false, refreshHz: 60 },
			{ modeId: 0x13, width: 320, height: 200, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 70 },
		],
	});

	const supervgaDrv = new Win16DisplayDriver({
		name: 'supervga.drv',
		defaultModeId: 0x6a,
		vramBytes: 1024 * 1024,
		accelerated2d: false,
		modes: [
			{ modeId: 0x12, width: 640, height: 480, bpp: 4, planar: true, linearFramebuffer: false, refreshHz: 60 },
			{ modeId: 0x6a, width: 800, height: 600, bpp: 4, planar: true, linearFramebuffer: false, refreshHz: 60 },
			{ modeId: 0x103, width: 800, height: 600, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
		],
	});

	const svga256Drv = new Win16DisplayDriver({
		name: 'svga256.drv',
		defaultModeId: 0x101,
		vramBytes: 2 * 1024 * 1024,
		accelerated2d: false,
		modes: [
			{ modeId: 0x101, width: 640, height: 480, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x103, width: 800, height: 600, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x105, width: 1024, height: 768, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
		],
	});

	const s3Drv = new Win16DisplayDriver({
		name: 's3.drv',
		defaultModeId: 0x114,
		vramBytes: 4 * 1024 * 1024,
		accelerated2d: true,
		modes: [
			{ modeId: 0x101, width: 640, height: 480, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x103, width: 800, height: 600, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x114, width: 800, height: 600, bpp: 16, planar: false, linearFramebuffer: true, refreshHz: 75 },
			{ modeId: 0x117, width: 1024, height: 768, bpp: 16, planar: false, linearFramebuffer: true, refreshHz: 75 },
			{ modeId: 0x118, width: 1024, height: 768, bpp: 32, planar: false, linearFramebuffer: true, refreshHz: 60 },
		],
	});

	const cirrusDrv = new Win16DisplayDriver({
		name: 'cirrus.drv',
		defaultModeId: 0x111,
		vramBytes: 4 * 1024 * 1024,
		accelerated2d: true,
		modes: [
			{ modeId: 0x101, width: 640, height: 480, bpp: 8, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x111, width: 640, height: 480, bpp: 16, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x114, width: 800, height: 600, bpp: 16, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x115, width: 800, height: 600, bpp: 24, planar: false, linearFramebuffer: true, refreshHz: 60 },
			{ modeId: 0x117, width: 1024, height: 768, bpp: 16, planar: false, linearFramebuffer: true, refreshHz: 60 },
		],
	});

	return {
		vgaDrv,
		supervgaDrv,
		svga256Drv,
		s3Drv,
		cirrusDrv,
		vddVxd: new VddVxdDriver(),
		vflatdVxd: new VflatdVxdDriver(),
		ddrawVxd: new DdrawVxdDriver(),
	};
}

// ---------------------------------------------------------------------------
// 2. NT XDDM Drivers (NT 4 / 2000 / XP)
// ---------------------------------------------------------------------------

// Real Windows NT CTL_CODE(FILE_DEVICE_VIDEO = 0x23, Function, METHOD_BUFFERED, FILE_ANY_ACCESS).
export const VideoIoctl = {
	IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES: 0x00230004,
	IOCTL_VIDEO_QUERY_AVAIL_MODES: 0x00230008,
	IOCTL_VIDEO_QUERY_CURRENT_MODE: 0x0023000c,
	IOCTL_VIDEO_SET_CURRENT_MODE: 0x00230010,
	IOCTL_VIDEO_RESET_DEVICE: 0x00230014,
	IOCTL_VIDEO_MAP_VIDEO_MEMORY: 0x00230018,
	IOCTL_VIDEO_UNMAP_VIDEO_MEMORY: 0x0023001c,
	IOCTL_VIDEO_SHARE_VIDEO_MEMORY: 0x00230020,
	IOCTL_VIDEO_UNSHARE_VIDEO_MEMORY: 0x00230024,
	IOCTL_VIDEO_SET_COLOR_REGISTERS: 0x0023002c,
	IOCTL_VIDEO_SET_POINTER_POSITION: 0x00230410,
	IOCTL_VIDEO_QUERY_POINTER_POSITION: 0x00230414,
	IOCTL_VIDEO_SET_POINTER_ATTR: 0x00230418,
	IOCTL_VIDEO_QUERY_POINTER_ATTR: 0x0023041c,
	IOCTL_VIDEO_QUERY_POINTER_CAPABILITIES: 0x00230420,
	IOCTL_VIDEO_ENABLE_POINTER: 0x00230428,
	IOCTL_VIDEO_DISABLE_POINTER: 0x0023042c,
} as const;

export type VideoIoctlCode = (typeof VideoIoctl)[keyof typeof VideoIoctl];

export interface VideoModeInformation {
	modeIndex: number;
	visScreenWidth: number;
	visScreenHeight: number;
	screenStride: number;
	numberOfPlanes: number;
	bitsPerPlane: number;
	frequency: number;
	redMask: number;
	greenMask: number;
	blueMask: number;
	attributeFlags: number;
}

export interface VideoMemoryMapping {
	videoRamBase: number;
	videoRamLength: number;
	frameBufferBase: number;
	frameBufferLength: number;
	buffer: Uint8Array;
	rgba: RgbaFramebuffer;
}

export interface VideoPointerPosition {
	column: number;
	row: number;
}

export interface VideoPointerAttributes {
	flags: number;
	width: number;
	height: number;
	widthInBytes: number;
	enable: boolean;
	column: number;
	row: number;
	xHot?: number;
	yHot?: number;
	pixels: Uint8Array;
}

export interface VideoColorRegisters {
	firstEntry: number;
	entries: RgbPaletteEntry[];
}

export interface VideoIoctlResult<T = unknown> {
	status: NtStatusCode;
	data?: T;
}

export interface XddmMiniportConfig {
	name: string;
	deviceName: string;
	vramBytes: number;
	modes: VideoModeInformation[];
	supportsColorPointer: boolean;
	supportsDynamicModes?: boolean;
	pnpChildDevices?: string[];
}

function makeVideoMode(
	modeIndex: number,
	width: number,
	height: number,
	bpp: number,
	frequency = 60,
): VideoModeInformation {
	const stride = bpp === 4 ? Math.ceil(width / 2) : width * (bpp / 8);
	const isPalette = bpp <= 8;
	return {
		modeIndex,
		visScreenWidth: width,
		visScreenHeight: height,
		screenStride: stride,
		numberOfPlanes: bpp === 4 ? 4 : 1,
		bitsPerPlane: bpp === 4 ? 1 : bpp,
		frequency,
		redMask: bpp === 32 || bpp === 24 ? 0x00ff0000 : bpp === 16 ? 0xf800 : 0,
		greenMask: bpp === 32 || bpp === 24 ? 0x0000ff00 : bpp === 16 ? 0x07e0 : 0,
		blueMask: bpp === 32 || bpp === 24 ? 0x000000ff : bpp === 16 ? 0x001f : 0,
		attributeFlags: isPalette ? 0x0000000c : 0x00000004,
	};
}

export class XddmMiniportDriver {
	readonly name: string;
	readonly deviceName: string;
	readonly vramBytes: number;
	readonly supportsColorPointer: boolean;
	readonly supportsDynamicModes: boolean;
	readonly pnpChildDevices: readonly string[];
	readonly cursor = new HardwareCursorController();

	private modes: VideoModeInformation[];
	private currentMode: VideoModeInformation;
	private readonly vram: Uint8Array;
	readonly scanout: RgbaFramebuffer;
	private palette: RgbPaletteEntry[] = createDefault256Palette();
	private mapped = false;
	private readonly vramBaseAddress = 0xe0000000;
	private fifoCommands: Array<{ cmd: string; rect?: DisplayRect }> = [];

	constructor(config: XddmMiniportConfig) {
		this.name = config.name;
		this.deviceName = config.deviceName;
		this.vramBytes = config.vramBytes;
		this.supportsColorPointer = config.supportsColorPointer;
		this.supportsDynamicModes = config.supportsDynamicModes === true;
		this.pnpChildDevices = config.pnpChildDevices ?? ['Monitor0'];
		this.modes = config.modes.map((m) => ({ ...m }));
		this.currentMode = { ...this.modes[0] };
		this.vram = new Uint8Array(this.vramBytes);
		this.scanout = new RgbaFramebuffer(
			this.currentMode.visScreenWidth,
			this.currentMode.visScreenHeight,
		);
		this.scanout.clear(packRgba32(0, 0, 0, 255));
	}

	getAvailableModes(): VideoModeInformation[] {
		return this.modes.map((m) => ({ ...m }));
	}

	getCurrentMode(): VideoModeInformation {
		return { ...this.currentMode };
	}

	// VirtualBox (vboxvideo.sys) and VMware (vmx_svga.sys) allow adding dynamic host viewport modes.
	addDynamicMode(width: number, height: number, bpp = 32, frequency = 60): VideoModeInformation | null {
		if (!this.supportsDynamicModes) return null;
		const existing = this.modes.find(
			(m) =>
				m.visScreenWidth === width &&
				m.visScreenHeight === height &&
				m.bitsPerPlane * m.numberOfPlanes === bpp &&
				m.frequency === frequency,
		);
		if (existing) return { ...existing };
		const nextIndex = this.modes.reduce((max, m) => Math.max(max, m.modeIndex), 0) + 1;
		const mode = makeVideoMode(nextIndex, width, height, bpp, frequency);
		this.modes.push(mode);
		return { ...mode };
	}

	// VMware SVGA-II FIFO command submission helper for vmx_svga.sys.
	submitSvgaFifoCommand(cmd: 'SVGA_CMD_UPDATE' | 'SVGA_CMD_RECT_COPY' | 'SVGA_CMD_DEFINE_ALPHA_CURSOR', rect?: DisplayRect): void {
		this.fifoCommands.push({ cmd, rect: rect ? { ...rect } : undefined });
		if (cmd === 'SVGA_CMD_UPDATE' && rect) {
			this.scanout.dirty.mark(rect);
		}
	}

	getSvgaFifoLog(): ReadonlyArray<{ cmd: string; rect?: DisplayRect }> {
		return this.fifoCommands;
	}

	handleIoctl(ioctl: VideoIoctlCode, input?: unknown): VideoIoctlResult {
		switch (ioctl) {
			case VideoIoctl.IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES:
				return {
					status: NtStatus.STATUS_SUCCESS,
					data: {
						numModes: this.modes.length,
						modeInformationLength: 64,
					},
				};

			case VideoIoctl.IOCTL_VIDEO_QUERY_AVAIL_MODES:
				return {
					status: NtStatus.STATUS_SUCCESS,
					data: this.getAvailableModes(),
				};

			case VideoIoctl.IOCTL_VIDEO_QUERY_CURRENT_MODE:
				return {
					status: NtStatus.STATUS_SUCCESS,
					data: this.getCurrentMode(),
				};

			case VideoIoctl.IOCTL_VIDEO_SET_CURRENT_MODE: {
				const requested =
					typeof input === 'number'
						? input
						: (input as { requestedMode?: number } | undefined)?.requestedMode;
				const mode = this.modes.find((m) => m.modeIndex === requested);
				if (!mode) {
					return { status: NtStatus.STATUS_INVALID_PARAMETER };
				}
				this.currentMode = { ...mode };
				this.scanout.resize(mode.visScreenWidth, mode.visScreenHeight);
				this.scanout.clear(packRgba32(0, 0, 0, 255));
				return { status: NtStatus.STATUS_SUCCESS, data: this.getCurrentMode() };
			}

			case VideoIoctl.IOCTL_VIDEO_RESET_DEVICE:
				this.currentMode = { ...this.modes[0] };
				this.scanout.resize(this.currentMode.visScreenWidth, this.currentMode.visScreenHeight);
				this.scanout.clear(packRgba32(0, 0, 0, 255));
				this.cursor.setVisible(false);
				return { status: NtStatus.STATUS_SUCCESS };

			case VideoIoctl.IOCTL_VIDEO_MAP_VIDEO_MEMORY:
			case VideoIoctl.IOCTL_VIDEO_SHARE_VIDEO_MEMORY: {
				this.mapped = true;
				const fbLength = this.currentMode.screenStride * this.currentMode.visScreenHeight;
				const mapping: VideoMemoryMapping = {
					videoRamBase: this.vramBaseAddress,
					videoRamLength: this.vramBytes,
					frameBufferBase: this.vramBaseAddress,
					frameBufferLength: fbLength,
					buffer: this.vram,
					rgba: this.scanout,
				};
				return { status: NtStatus.STATUS_SUCCESS, data: mapping };
			}

			case VideoIoctl.IOCTL_VIDEO_UNMAP_VIDEO_MEMORY:
			case VideoIoctl.IOCTL_VIDEO_UNSHARE_VIDEO_MEMORY:
				this.mapped = false;
				return { status: NtStatus.STATUS_SUCCESS };

			case VideoIoctl.IOCTL_VIDEO_SET_COLOR_REGISTERS: {
				const req = input as VideoColorRegisters | undefined;
				if (!req || !Array.isArray(req.entries)) {
					return { status: NtStatus.STATUS_INVALID_PARAMETER };
				}
				for (let i = 0; i < req.entries.length; i++) {
					const idx = req.firstEntry + i;
					if (idx >= 0 && idx < this.palette.length) {
						this.palette[idx] = {
							r: req.entries[i].r & 0xff,
							g: req.entries[i].g & 0xff,
							b: req.entries[i].b & 0xff,
						};
					}
				}
				return { status: NtStatus.STATUS_SUCCESS, data: { updated: req.entries.length } };
			}

			case VideoIoctl.IOCTL_VIDEO_SET_POINTER_POSITION: {
				const pos = input as VideoPointerPosition | undefined;
				if (!pos || typeof pos.column !== 'number' || typeof pos.row !== 'number') {
					return { status: NtStatus.STATUS_INVALID_PARAMETER };
				}
				this.cursor.setPosition(pos.column, pos.row);
				return { status: NtStatus.STATUS_SUCCESS };
			}

			case VideoIoctl.IOCTL_VIDEO_QUERY_POINTER_POSITION: {
				const st = this.cursor.getState();
				return {
					status: NtStatus.STATUS_SUCCESS,
					data: { column: st.x, row: st.y } satisfies VideoPointerPosition,
				};
			}

			case VideoIoctl.IOCTL_VIDEO_SET_POINTER_ATTR: {
				const attr = input as VideoPointerAttributes | undefined;
				if (!attr || !attr.pixels) {
					return { status: NtStatus.STATUS_INVALID_PARAMETER };
				}
				const isColor = (attr.flags & 0x04) !== 0 && this.supportsColorPointer;
				this.cursor.setShape({
					width: attr.width,
					height: attr.height,
					xHot: attr.xHot ?? 0,
					yHot: attr.yHot ?? 0,
					format: isColor ? 'color-bgra' : 'monochrome',
					pitch: attr.widthInBytes,
					pixels: attr.pixels,
				});
				this.cursor.setPosition(attr.column, attr.row, attr.enable);
				return { status: NtStatus.STATUS_SUCCESS };
			}

			case VideoIoctl.IOCTL_VIDEO_QUERY_POINTER_ATTR: {
				const st = this.cursor.getState();
				return { status: NtStatus.STATUS_SUCCESS, data: st };
			}

			case VideoIoctl.IOCTL_VIDEO_QUERY_POINTER_CAPABILITIES:
				return {
					status: NtStatus.STATUS_SUCCESS,
					data: {
						flags: this.supportsColorPointer ? 0x00000007 : 0x00000003,
						maxWidth: 64,
						maxHeight: 64,
						hwPtrBitmapStart: 0,
						hwPtrBitmapEnd: 0,
					},
				};

			case VideoIoctl.IOCTL_VIDEO_ENABLE_POINTER:
				this.cursor.setVisible(true);
				return { status: NtStatus.STATUS_SUCCESS };

			case VideoIoctl.IOCTL_VIDEO_DISABLE_POINTER:
				this.cursor.setVisible(false);
				return { status: NtStatus.STATUS_SUCCESS };

			default:
				return { status: NtStatus.STATUS_NOT_IMPLEMENTED };
		}
	}

	isMemoryMapped(): boolean {
		return this.mapped;
	}

	getPaletteEntry(index: number): RgbPaletteEntry | null {
		return this.palette[index] ? { ...this.palette[index] } : null;
	}
}

// videoprt.sys: NT Video Port Driver managing registered XDDM miniports and IOCTLs.
export class VideoPortDriver {
	readonly name = 'videoprt.sys';
	private readonly miniports = new Map<string, XddmMiniportDriver>();
	private readonly deviceLinks = new Map<string, XddmMiniportDriver>();
	private ioctlCount = 0;

	registerMiniport(miniport: XddmMiniportDriver): void {
		this.miniports.set(miniport.name.toLowerCase(), miniport);
		this.deviceLinks.set(miniport.deviceName.toLowerCase(), miniport);
	}

	getMiniport(nameOrDevice: string): XddmMiniportDriver | null {
		const key = nameOrDevice.toLowerCase();
		return this.miniports.get(key) ?? this.deviceLinks.get(key) ?? null;
	}

	listMiniports(): XddmMiniportDriver[] {
		return Array.from(this.miniports.values());
	}

	deviceIoControl<T = unknown>(
		nameOrDevice: string,
		ioctl: VideoIoctlCode,
		input?: unknown,
	): VideoIoctlResult<T> {
		this.ioctlCount++;
		const mp = this.getMiniport(nameOrDevice);
		if (!mp) {
			return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}
		return mp.handleIoctl(ioctl, input) as VideoIoctlResult<T>;
	}

	getIoctlCount(): number {
		return this.ioctlCount;
	}
}

// framebuf.dll: NT GDI display driver sitting on top of videoprt.sys.
export class FramebufGdiDriver {
	readonly name = 'framebuf.dll';
	private readonly videoPort: VideoPortDriver;
	private activeMiniportName: string | null = null;
	private mapping: VideoMemoryMapping | null = null;
	private enabledPdev = false;

	constructor(videoPort: VideoPortDriver) {
		this.videoPort = videoPort;
	}

	drvEnablePDEV(miniportName: string, modeIndex?: number): VideoIoctlResult<VideoModeInformation> {
		const mp = this.videoPort.getMiniport(miniportName);
		if (!mp) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		this.activeMiniportName = mp.name;
		if (modeIndex !== undefined) {
			const res = this.videoPort.deviceIoControl<VideoModeInformation>(
				mp.name,
				VideoIoctl.IOCTL_VIDEO_SET_CURRENT_MODE,
				{ requestedMode: modeIndex },
			);
			if (res.status !== NtStatus.STATUS_SUCCESS) return res;
		}
		this.enabledPdev = true;
		return this.videoPort.deviceIoControl<VideoModeInformation>(
			mp.name,
			VideoIoctl.IOCTL_VIDEO_QUERY_CURRENT_MODE,
		);
	}

	drvEnableSurface(): VideoIoctlResult<VideoMemoryMapping> {
		if (!this.enabledPdev || !this.activeMiniportName) {
			return { status: NtStatus.STATUS_UNSUCCESSFUL };
		}
		const res = this.videoPort.deviceIoControl<VideoMemoryMapping>(
			this.activeMiniportName,
			VideoIoctl.IOCTL_VIDEO_MAP_VIDEO_MEMORY,
		);
		if (res.status === NtStatus.STATUS_SUCCESS && res.data) {
			this.mapping = res.data;
		}
		return res;
	}

	drvBitBlt(
		dstX: number,
		dstY: number,
		width: number,
		height: number,
		src: RgbaFramebuffer | null,
		srcX: number,
		srcY: number,
		rop: Rop3Code = Rop3.SRCCOPY,
		patternRgba?: number,
	): DisplayRect | null {
		if (!this.mapping) return null;
		const source = src ?? this.mapping.rgba;
		return blitRgbaFast(this.mapping.rgba, dstX, dstY, source, srcX, srcY, width, height, {
			rop,
			patternRgba,
		});
	}

	drvMovePointer(x: number, y: number): VideoIoctlResult {
		if (!this.activeMiniportName) return { status: NtStatus.STATUS_UNSUCCESSFUL };
		return this.videoPort.deviceIoControl(
			this.activeMiniportName,
			VideoIoctl.IOCTL_VIDEO_SET_POINTER_POSITION,
			{ column: x, row: y } satisfies VideoPointerPosition,
		);
	}

	drvSetPointerShape(attr: VideoPointerAttributes): VideoIoctlResult {
		if (!this.activeMiniportName) return { status: NtStatus.STATUS_UNSUCCESSFUL };
		return this.videoPort.deviceIoControl(
			this.activeMiniportName,
			VideoIoctl.IOCTL_VIDEO_SET_POINTER_ATTR,
			attr,
		);
	}

	drvSetPalette(firstEntry: number, entries: RgbPaletteEntry[]): VideoIoctlResult {
		if (!this.activeMiniportName) return { status: NtStatus.STATUS_UNSUCCESSFUL };
		return this.videoPort.deviceIoControl(
			this.activeMiniportName,
			VideoIoctl.IOCTL_VIDEO_SET_COLOR_REGISTERS,
			{ firstEntry, entries } satisfies VideoColorRegisters,
		);
	}

	getSurface(): RgbaFramebuffer | null {
		return this.mapping?.rgba ?? null;
	}
}

// dxg.sys: NT 2000/XP DirectX Graphics Kernel for XDDM DirectDraw/D3D surfaces.
export class DxgXddmDriver {
	readonly name = 'dxg.sys';
	private readonly ddrawCore = new DdrawVxdDriver();
	private directDrawObjects = 0;

	ddCreateDirectDrawObject(): number {
		this.directDrawObjects++;
		return this.directDrawObjects;
	}

	ddCreateSurface(
		width: number,
		height: number,
		options?: { isPrimary?: boolean; withBackBuffer?: boolean; colorKey?: number },
	): DirectDrawSurface {
		return this.ddrawCore.createSurface(width, height, options);
	}

	ddBlt(
		dstId: number,
		dstX: number,
		dstY: number,
		srcId: number,
		srcRect: DisplayRect,
		options?: { useColorKey?: boolean; rop?: Rop3Code },
	): DisplayRect | null {
		return this.ddrawCore.blt(dstId, dstX, dstY, srcId, srcRect, options);
	}

	ddFlip(primaryId?: number): boolean {
		return this.ddrawCore.flip(primaryId);
	}

	ddGetSurface(id: number): DirectDrawSurface | null {
		return this.ddrawCore.getSurface(id);
	}

	getStats(): { directDrawObjects: number; vblankCount: number; flipCount: number; surfaceCount: number } {
		return {
			directDrawObjects: this.directDrawObjects,
			...this.ddrawCore.getStats(),
		};
	}
}

export interface XddmDriverSuite {
	videoPort: VideoPortDriver;
	vgaSys: XddmMiniportDriver;
	vgapnpSys: XddmMiniportDriver;
	vbeSys: XddmMiniportDriver;
	framebufDll: FramebufGdiDriver;
	vboxvideoSys: XddmMiniportDriver;
	vmxSvgaSys: XddmMiniportDriver;
	dxgSys: DxgXddmDriver;
}

export function createXddmDriverSuite(): XddmDriverSuite {
	const videoPort = new VideoPortDriver();

	const vgaSys = new XddmMiniportDriver({
		name: 'vga.sys',
		deviceName: '\\Device\\Video0',
		vramBytes: 256 * 1024,
		supportsColorPointer: false,
		modes: [
			makeVideoMode(0, 640, 480, 4, 60),
			makeVideoMode(1, 320, 200, 8, 70),
		],
	});

	const vgapnpSys = new XddmMiniportDriver({
		name: 'vgapnp.sys',
		deviceName: '\\Device\\Video1',
		vramBytes: 256 * 1024,
		supportsColorPointer: false,
		pnpChildDevices: ['Monitor0', 'ACPI_VGA_CRT'],
		modes: [
			makeVideoMode(0, 640, 480, 4, 60),
			makeVideoMode(1, 800, 600, 4, 60),
			makeVideoMode(2, 320, 200, 8, 70),
		],
	});

	const vbeSys = new XddmMiniportDriver({
		name: 'vbe.sys',
		deviceName: '\\Device\\Video2',
		vramBytes: 32 * 1024 * 1024,
		supportsColorPointer: true,
		modes: [
			makeVideoMode(0, 640, 480, 32, 60),
			makeVideoMode(1, 800, 600, 32, 60),
			makeVideoMode(2, 1024, 768, 32, 60),
			makeVideoMode(3, 1280, 720, 32, 60),
			makeVideoMode(4, 1280, 1024, 32, 60),
			makeVideoMode(5, 1600, 900, 32, 60),
			makeVideoMode(6, 1920, 1080, 32, 60),
		],
	});

	const vboxvideoSys = new XddmMiniportDriver({
		name: 'vboxvideo.sys',
		deviceName: '\\Device\\Video3',
		vramBytes: 128 * 1024 * 1024,
		supportsColorPointer: true,
		supportsDynamicModes: true,
		modes: [
			makeVideoMode(0, 800, 600, 32, 60),
			makeVideoMode(1, 1024, 768, 32, 60),
			makeVideoMode(2, 1280, 800, 32, 60),
			makeVideoMode(3, 1920, 1080, 32, 60),
			makeVideoMode(4, 2560, 1440, 32, 60),
		],
	});

	const vmxSvgaSys = new XddmMiniportDriver({
		name: 'vmx_svga.sys',
		deviceName: '\\Device\\Video4',
		vramBytes: 128 * 1024 * 1024,
		supportsColorPointer: true,
		supportsDynamicModes: true,
		modes: [
			makeVideoMode(0, 800, 600, 32, 60),
			makeVideoMode(1, 1024, 768, 32, 60),
			makeVideoMode(2, 1280, 720, 32, 60),
			makeVideoMode(3, 1920, 1080, 32, 60),
		],
	});

	videoPort.registerMiniport(vgaSys);
	videoPort.registerMiniport(vgapnpSys);
	videoPort.registerMiniport(vbeSys);
	videoPort.registerMiniport(vboxvideoSys);
	videoPort.registerMiniport(vmxSvgaSys);

	const framebufDll = new FramebufGdiDriver(videoPort);
	const dxgSys = new DxgXddmDriver();

	return {
		videoPort,
		vgaSys,
		vgapnpSys,
		vbeSys,
		framebufDll,
		vboxvideoSys,
		vmxSvgaSys,
		dxgSys,
	};
}

// ---------------------------------------------------------------------------
// 3. Vista / 7 / 8.1 / 10 / 11 WDDM Drivers
// ---------------------------------------------------------------------------

export interface VidPnMode {
	modeId: number;
	width: number;
	height: number;
	refreshHz: 60 | 120;
	pixelFormat: 'R8G8B8A8_UNORM' | 'B8G8R8A8_UNORM';
	scanlineOrdering: 'PROGRESSIVE';
}

export const STANDARD_VIDPN_RESOLUTIONS: ReadonlyArray<readonly [number, number]> = [
	[640, 480],
	[800, 600],
	[1024, 768],
	[1280, 720],
	[1280, 800],
	[1280, 1024],
	[1366, 768],
	[1440, 900],
	[1600, 900],
	[1680, 1050],
	[1920, 1080],
	[2560, 1440],
	[3840, 2160],
];

export function buildStandardVidPnModes(
	include120Hz = true,
	maxWidth = 3840,
	maxHeight = 2160,
): VidPnMode[] {
	const modes: VidPnMode[] = [];
	let id = 1;
	const rates: Array<60 | 120> = include120Hz ? [60, 120] : [60];
	for (const [width, height] of STANDARD_VIDPN_RESOLUTIONS) {
		if (width > maxWidth || height > maxHeight) continue;
		for (const refreshHz of rates) {
			modes.push({
				modeId: id++,
				width,
				height,
				refreshHz,
				pixelFormat: 'R8G8B8A8_UNORM',
				scanlineOrdering: 'PROGRESSIVE',
			});
		}
	}
	return modes;
}

export type WddmAllocationUsage = 'primary' | 'render-target' | 'staging' | 'texture' | 'cursor';

export interface WddmAllocationCreateArgs {
	adapterName: string;
	width: number;
	height: number;
	usage: WddmAllocationUsage;
	bytesPerPixel?: number;
	segment?: 'local-vram' | 'aperture';
}

export interface WddmAllocation {
	handle: number;
	adapterName: string;
	width: number;
	height: number;
	stride: number;
	sizeBytes: number;
	usage: WddmAllocationUsage;
	segment: 'local-vram' | 'aperture';
	gpuVirtualAddress: bigint;
	resident: boolean;
	framebuffer: RgbaFramebuffer;
}

export type WddmEngineType = '3d' | 'copy' | 'video-decode' | 'overlay';

export interface WddmContext {
	handle: number;
	adapterName: string;
	engine: WddmEngineType;
	nodeOrdinal: number;
	lastSubmittedFence: number;
	completedFence: number;
	submittedCommands: number;
}

export type WddmGpuCommand =
	| { type: 'ClearColor'; allocationHandle: number; r: number; g: number; b: number; a?: number }
	| { type: 'FillRect'; allocationHandle: number; rect: DisplayRect; r: number; g: number; b: number; a?: number }
	| {
			type: 'CopyRect';
			srcAllocationHandle: number;
			dstAllocationHandle: number;
			srcX: number;
			srcY: number;
			dstX: number;
			dstY: number;
			width: number;
			height: number;
			alphaBlend?: boolean;
	  }
	| { type: 'SignalFence'; fenceValue: number };

export interface DxgkPresentArgs {
	contextHandle: number;
	srcAllocationHandle: number;
	dstAllocationHandle?: number;
	srcRect?: DisplayRect;
	dstRect?: DisplayRect;
	subRects?: DisplayRect[];
	flags?: {
		blt?: boolean;
		flip?: boolean;
		colorFill?: boolean;
		colorRgba?: number;
	};
}

export interface DxgkPointerPositionArgs {
	vidPnSourceId: number;
	x: number;
	y: number;
	visible: boolean;
}

export interface DxgkPointerShapeArgs {
	vidPnSourceId: number;
	width: number;
	height: number;
	xHot: number;
	yHot: number;
	pitch: number;
	format: HardwareCursorFormat;
	pixels: Uint8Array;
}

export interface VSyncEvent {
	adapterName: string;
	vidPnSourceId: number;
	vsyncCount: number;
	refreshHz: number;
	timestampMs: number;
}

export type VSyncListener = (event: VSyncEvent) => void;

// dxgmms1.sys (WDDM 1.x) and dxgmms2.sys (WDDM 2.0-3.2 with GPUVA & HAGS).
export class DxgmmsMemoryManager {
	readonly name: 'dxgmms1.sys' | 'dxgmms2.sys';
	readonly wddmMajor: 1 | 2;
	readonly supportsGpuVa: boolean;
	readonly supportsHags: boolean;
	readonly localVramBudgetBytes: number;
	readonly apertureBudgetBytes: number;

	private nextHandle = 1;
	private nextGpuVa = 0x100000000n;
	private localUsedBytes = 0;
	private apertureUsedBytes = 0;
	private readonly allocations = new Map<number, WddmAllocation>();
	private readonly monitoredFences = new Map<number, number>();

	constructor(
		name: 'dxgmms1.sys' | 'dxgmms2.sys',
		localVramBudgetBytes = 512 * 1024 * 1024,
		apertureBudgetBytes = 512 * 1024 * 1024,
	) {
		this.name = name;
		this.wddmMajor = name === 'dxgmms2.sys' ? 2 : 1;
		this.supportsGpuVa = name === 'dxgmms2.sys';
		this.supportsHags = name === 'dxgmms2.sys';
		this.localVramBudgetBytes = localVramBudgetBytes;
		this.apertureBudgetBytes = apertureBudgetBytes;
	}

	createAllocation(args: WddmAllocationCreateArgs): { status: NtStatusCode; allocation?: WddmAllocation } {
		const w = Math.max(1, Math.trunc(args.width));
		const h = Math.max(1, Math.trunc(args.height));
		const bpp = args.bytesPerPixel ?? 4;
		const stride = w * bpp;
		const sizeBytes = stride * h;
		const segment = args.segment ?? (args.usage === 'staging' ? 'aperture' : 'local-vram');

		if (segment === 'local-vram' && this.localUsedBytes + sizeBytes > this.localVramBudgetBytes) {
			return { status: NtStatus.STATUS_UNSUCCESSFUL };
		}
		if (segment === 'aperture' && this.apertureUsedBytes + sizeBytes > this.apertureBudgetBytes) {
			return { status: NtStatus.STATUS_UNSUCCESSFUL };
		}

		const handle = this.nextHandle++;
		const alignedSize = BigInt((sizeBytes + 0xfff) & ~0xfff);
		const gpuVirtualAddress = this.supportsGpuVa ? this.nextGpuVa : BigInt(handle) << 20n;
		if (this.supportsGpuVa) {
			this.nextGpuVa += alignedSize;
		}

		const allocation: WddmAllocation = {
			handle,
			adapterName: args.adapterName,
			width: w,
			height: h,
			stride,
			sizeBytes,
			usage: args.usage,
			segment,
			gpuVirtualAddress,
			resident: true,
			framebuffer: new RgbaFramebuffer(w, h),
		};

		if (segment === 'local-vram') {
			this.localUsedBytes += sizeBytes;
		} else {
			this.apertureUsedBytes += sizeBytes;
		}
		this.allocations.set(handle, allocation);
		return { status: NtStatus.STATUS_SUCCESS, allocation };
	}

	destroyAllocation(handle: number): NtStatusCode {
		const alloc = this.allocations.get(handle);
		if (!alloc) return NtStatus.STATUS_INVALID_HANDLE;
		if (alloc.segment === 'local-vram') {
			this.localUsedBytes = Math.max(0, this.localUsedBytes - alloc.sizeBytes);
		} else {
			this.apertureUsedBytes = Math.max(0, this.apertureUsedBytes - alloc.sizeBytes);
		}
		this.allocations.delete(handle);
		return NtStatus.STATUS_SUCCESS;
	}

	getAllocation(handle: number): WddmAllocation | null {
		return this.allocations.get(handle) ?? null;
	}

	setResidency(handle: number, resident: boolean): NtStatusCode {
		const alloc = this.allocations.get(handle);
		if (!alloc) return NtStatus.STATUS_INVALID_HANDLE;
		alloc.resident = resident;
		return NtStatus.STATUS_SUCCESS;
	}

	signalMonitoredFence(fenceId: number, value: number): void {
		const prev = this.monitoredFences.get(fenceId) ?? 0;
		if (value > prev) {
			this.monitoredFences.set(fenceId, value);
		}
	}

	getMonitoredFence(fenceId: number): number {
		return this.monitoredFences.get(fenceId) ?? 0;
	}

	getStats(): {
		allocationCount: number;
		localUsedBytes: number;
		apertureUsedBytes: number;
		supportsGpuVa: boolean;
		supportsHags: boolean;
	} {
		return {
			allocationCount: this.allocations.size,
			localUsedBytes: this.localUsedBytes,
			apertureUsedBytes: this.apertureUsedBytes,
			supportsGpuVa: this.supportsGpuVa,
			supportsHags: this.supportsHags,
		};
	}
}

export interface WddmAdapterConfig {
	name: 'BasicDisplay.sys' | 'BasicRender.sys' | 'VBoxWddm.sys' | 'vgpu_wddm.sys';
	wddmVersion: string;
	displayOnly: boolean;
	renderOnly: boolean;
	supportsDynamicVidPn: boolean;
	vidPnModes: VidPnMode[];
	defaultWidth: number;
	defaultHeight: number;
	defaultRefreshHz: 60 | 120;
}

export class WddmMiniportAdapter {
	readonly name: WddmAdapterConfig['name'];
	readonly wddmVersion: string;
	readonly displayOnly: boolean;
	readonly renderOnly: boolean;
	readonly supportsDynamicVidPn: boolean;
	readonly cursor = new HardwareCursorController();

	private vidPnModes: VidPnMode[];
	private activeMode: VidPnMode | null;
	readonly scanout: RgbaFramebuffer;
	private vsyncCount = 0;
	private lastVSyncTimestampMs = 0;
	private presentCount = 0;

	constructor(config: WddmAdapterConfig) {
		this.name = config.name;
		this.wddmVersion = config.wddmVersion;
		this.displayOnly = config.displayOnly;
		this.renderOnly = config.renderOnly;
		this.supportsDynamicVidPn = config.supportsDynamicVidPn;
		this.vidPnModes = config.vidPnModes.map((m) => ({ ...m }));
		this.activeMode = config.renderOnly
			? null
			: (this.vidPnModes.find(
					(m) =>
						m.width === config.defaultWidth &&
						m.height === config.defaultHeight &&
						m.refreshHz === config.defaultRefreshHz,
				) ?? this.vidPnModes[0] ?? null);
		this.scanout = new RgbaFramebuffer(
			this.activeMode?.width ?? config.defaultWidth,
			this.activeMode?.height ?? config.defaultHeight,
		);
		this.scanout.clear(packRgba32(0, 0, 0, 255));
	}

	enumerateVidPnModes(): VidPnMode[] {
		return this.vidPnModes.map((m) => ({ ...m }));
	}

	getActiveVidPnMode(): VidPnMode | null {
		return this.activeMode ? { ...this.activeMode } : null;
	}

	setVidPnMode(width: number, height: number, refreshHz: 60 | 120 = 60): NtStatusCode {
		if (this.renderOnly) return NtStatus.STATUS_NOT_IMPLEMENTED;
		let mode = this.vidPnModes.find(
			(m) => m.width === width && m.height === height && m.refreshHz === refreshHz,
		);
		if (!mode && this.supportsDynamicVidPn) {
			const nextId = this.vidPnModes.reduce((max, m) => Math.max(max, m.modeId), 0) + 1;
			mode = {
				modeId: nextId,
				width: Math.max(1, Math.trunc(width)),
				height: Math.max(1, Math.trunc(height)),
				refreshHz,
				pixelFormat: 'R8G8B8A8_UNORM',
				scanlineOrdering: 'PROGRESSIVE',
			};
			this.vidPnModes.push(mode);
		}
		if (!mode) return NtStatus.STATUS_INVALID_PARAMETER;
		this.activeMode = { ...mode };
		this.scanout.resize(mode.width, mode.height);
		this.scanout.clear(packRgba32(0, 0, 0, 255));
		return NtStatus.STATUS_SUCCESS;
	}

	incrementVSync(timestampMs: number): VSyncEvent {
		this.vsyncCount++;
		this.lastVSyncTimestampMs = timestampMs;
		return {
			adapterName: this.name,
			vidPnSourceId: 0,
			vsyncCount: this.vsyncCount,
			refreshHz: this.activeMode?.refreshHz ?? 60,
			timestampMs,
		};
	}

	recordPresent(): void {
		this.presentCount++;
	}

	getStats(): {
		vsyncCount: number;
		lastVSyncTimestampMs: number;
		presentCount: number;
		activeMode: VidPnMode | null;
	} {
		return {
			vsyncCount: this.vsyncCount,
			lastVSyncTimestampMs: this.lastVSyncTimestampMs,
			presentCount: this.presentCount,
			activeMode: this.getActiveVidPnMode(),
		};
	}
}

// dxgkrnl.sys: WDDM 1.0-3.2 DirectX Graphics Kernel Subsystem.
export class DxgkrnlDriver {
	readonly name = 'dxgkrnl.sys';
	readonly dxgmms1: DxgmmsMemoryManager;
	readonly dxgmms2: DxgmmsMemoryManager;

	private activeVmm: DxgmmsMemoryManager;
	private readonly adapters = new Map<string, WddmMiniportAdapter>();
	private activeAdapterName: string;
	private readonly contexts = new Map<number, WddmContext>();
	private nextContextHandle = 1;
	private readonly presentHooks = new Set<PresentHook>();
	private readonly vsyncListeners = new Set<VSyncListener>();
	private readonly pendingVSyncWaiters: Array<(ev: VSyncEvent) => void> = [];

	constructor(
		dxgmms1: DxgmmsMemoryManager,
		dxgmms2: DxgmmsMemoryManager,
		adapters: WddmMiniportAdapter[],
		defaultAdapterName = 'vgpu_wddm.sys',
	) {
		this.dxgmms1 = dxgmms1;
		this.dxgmms2 = dxgmms2;
		this.activeVmm = dxgmms2;
		for (const adapter of adapters) {
			this.adapters.set(adapter.name.toLowerCase(), adapter);
		}
		this.activeAdapterName = defaultAdapterName.toLowerCase();
	}

	useMemoryManager(version: 1 | 2): void {
		this.activeVmm = version === 1 ? this.dxgmms1 : this.dxgmms2;
	}

	getMemoryManager(): DxgmmsMemoryManager {
		return this.activeVmm;
	}

	getAdapter(name?: string): WddmMiniportAdapter | null {
		const key = (name ?? this.activeAdapterName).toLowerCase();
		return this.adapters.get(key) ?? null;
	}

	setActiveAdapter(name: string): NtStatusCode {
		const key = name.toLowerCase();
		if (!this.adapters.has(key)) return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		this.activeAdapterName = key;
		return NtStatus.STATUS_SUCCESS;
	}

	enumerateVidPnModes(adapterName?: string): VidPnMode[] {
		const adapter = this.getAdapter(adapterName);
		return adapter ? adapter.enumerateVidPnModes() : [];
	}

	setVidPnMode(
		width: number,
		height: number,
		refreshHz: 60 | 120 = 60,
		adapterName?: string,
	): NtStatusCode {
		const adapter = this.getAdapter(adapterName);
		if (!adapter) return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		return adapter.setVidPnMode(width, height, refreshHz);
	}

	// DxgkDdiCreateAllocation
	dxgkDdiCreateAllocation(args: Omit<WddmAllocationCreateArgs, 'adapterName'> & { adapterName?: string }): {
		status: NtStatusCode;
		allocation?: WddmAllocation;
	} {
		const adapter = this.getAdapter(args.adapterName);
		if (!adapter) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		return this.activeVmm.createAllocation({
			...args,
			adapterName: adapter.name,
		});
	}

	// DxgkDdiDestroyAllocation
	dxgkDdiDestroyAllocation(handle: number): NtStatusCode {
		return this.activeVmm.destroyAllocation(handle);
	}

	// DxgkDdiCreateContext
	dxgkDdiCreateContext(
		engine: WddmEngineType = '3d',
		adapterName?: string,
	): { status: NtStatusCode; context?: WddmContext } {
		const adapter = this.getAdapter(adapterName);
		if (!adapter) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		if (adapter.displayOnly && engine === '3d') {
			return { status: NtStatus.STATUS_NOT_IMPLEMENTED };
		}
		const nodeOrdinal = engine === '3d' ? 0 : engine === 'copy' ? 1 : engine === 'video-decode' ? 2 : 3;
		const context: WddmContext = {
			handle: this.nextContextHandle++,
			adapterName: adapter.name,
			engine,
			nodeOrdinal,
			lastSubmittedFence: 0,
			completedFence: 0,
			submittedCommands: 0,
		};
		this.contexts.set(context.handle, context);
		return { status: NtStatus.STATUS_SUCCESS, context };
	}

	dxgkDdiDestroyContext(contextHandle: number): NtStatusCode {
		if (!this.contexts.has(contextHandle)) return NtStatus.STATUS_INVALID_HANDLE;
		this.contexts.delete(contextHandle);
		return NtStatus.STATUS_SUCCESS;
	}

	// DxgkDdiSubmitCommand
	dxgkDdiSubmitCommand(
		contextHandle: number,
		commands: readonly WddmGpuCommand[],
		fenceValue?: number,
	): { status: NtStatusCode; completedFence: number } {
		const ctx = this.contexts.get(contextHandle);
		if (!ctx) return { status: NtStatus.STATUS_INVALID_HANDLE, completedFence: 0 };

		const targetFence = fenceValue ?? ctx.lastSubmittedFence + 1;
		ctx.lastSubmittedFence = Math.max(ctx.lastSubmittedFence, targetFence);

		for (const cmd of commands) {
			ctx.submittedCommands++;
			switch (cmd.type) {
				case 'ClearColor': {
					const alloc = this.activeVmm.getAllocation(cmd.allocationHandle);
					if (!alloc) return { status: NtStatus.STATUS_INVALID_HANDLE, completedFence: ctx.completedFence };
					alloc.framebuffer.clear(packRgba32(cmd.r, cmd.g, cmd.b, cmd.a ?? 255));
					break;
				}
				case 'FillRect': {
					const alloc = this.activeVmm.getAllocation(cmd.allocationHandle);
					if (!alloc) return { status: NtStatus.STATUS_INVALID_HANDLE, completedFence: ctx.completedFence };
					alloc.framebuffer.fillRect(cmd.rect, cmd.r, cmd.g, cmd.b, cmd.a ?? 255);
					break;
				}
				case 'CopyRect': {
					const src = this.activeVmm.getAllocation(cmd.srcAllocationHandle);
					const dst = this.activeVmm.getAllocation(cmd.dstAllocationHandle);
					if (!src || !dst) return { status: NtStatus.STATUS_INVALID_HANDLE, completedFence: ctx.completedFence };
					blitRgbaFast(
						dst.framebuffer,
						cmd.dstX,
						cmd.dstY,
						src.framebuffer,
						cmd.srcX,
						cmd.srcY,
						cmd.width,
						cmd.height,
						{ alphaBlend: cmd.alphaBlend },
					);
					break;
				}
				case 'SignalFence':
					this.activeVmm.signalMonitoredFence(contextHandle, cmd.fenceValue);
					break;
			}
		}

		ctx.completedFence = ctx.lastSubmittedFence;
		this.activeVmm.signalMonitoredFence(contextHandle, ctx.completedFence);
		return { status: NtStatus.STATUS_SUCCESS, completedFence: ctx.completedFence };
	}

	// DxgkDdiPresent
	dxgkDdiPresent(args: DxgkPresentArgs): {
		status: NtStatusCode;
		dirtyRects: DisplayRect[];
	} {
		const ctx = this.contexts.get(args.contextHandle);
		if (!ctx) return { status: NtStatus.STATUS_INVALID_HANDLE, dirtyRects: [] };

		const adapter = this.getAdapter(ctx.adapterName);
		if (!adapter) return { status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND, dirtyRects: [] };
		if (adapter.renderOnly) return { status: NtStatus.STATUS_NOT_IMPLEMENTED, dirtyRects: [] };

		const srcAlloc = this.activeVmm.getAllocation(args.srcAllocationHandle);
		if (!srcAlloc) return { status: NtStatus.STATUS_INVALID_HANDLE, dirtyRects: [] };

		const dstAlloc =
			args.dstAllocationHandle !== undefined
				? this.activeVmm.getAllocation(args.dstAllocationHandle)
				: null;
		const targetFb = dstAlloc ? dstAlloc.framebuffer : adapter.scanout;

		if (args.flags?.colorFill) {
			const rect = args.dstRect ?? { x: 0, y: 0, width: targetFb.width, height: targetFb.height };
			const [r, g, b, a] = unpackRgba32(args.flags.colorRgba ?? 0xff000000);
			targetFb.fillRect(rect, r, g, b, a);
		} else if (args.subRects && args.subRects.length > 0) {
			const offsetX = (args.dstRect?.x ?? 0) - (args.srcRect?.x ?? 0);
			const offsetY = (args.dstRect?.y ?? 0) - (args.srcRect?.y ?? 0);
			for (const sub of args.subRects) {
				blitRgbaFast(
					targetFb,
					sub.x + offsetX,
					sub.y + offsetY,
					srcAlloc.framebuffer,
					sub.x,
					sub.y,
					sub.width,
					sub.height,
				);
			}
		} else {
			const srcRect = args.srcRect ?? {
				x: 0,
				y: 0,
				width: srcAlloc.width,
				height: srcAlloc.height,
			};
			const dstX = args.dstRect?.x ?? 0;
			const dstY = args.dstRect?.y ?? 0;
			const copyW = Math.min(srcRect.width, args.dstRect?.width ?? srcRect.width);
			const copyH = Math.min(srcRect.height, args.dstRect?.height ?? srcRect.height);
			blitRgbaFast(
				targetFb,
				dstX,
				dstY,
				srcAlloc.framebuffer,
				srcRect.x,
				srcRect.y,
				copyW,
				copyH,
			);
		}

		// Mirror primary allocation into scanout when presenting to a primary allocation.
		if (dstAlloc && dstAlloc.usage === 'primary') {
			blitRgbaFast(
				adapter.scanout,
				0,
				0,
				dstAlloc.framebuffer,
				0,
				0,
				Math.min(adapter.scanout.width, dstAlloc.width),
				Math.min(adapter.scanout.height, dstAlloc.height),
			);
		}

		adapter.recordPresent();
		const dirtyRects = adapter.scanout.dirty.consume();
		const stats = adapter.getStats();

		const event: PresentFrameEvent = {
			driver: adapter.name,
			width: adapter.scanout.width,
			height: adapter.scanout.height,
			stride: adapter.scanout.stride,
			rgba: adapter.scanout.rgba,
			dirtyRects,
			vsyncCount: stats.vsyncCount,
			timestampMs: Date.now(),
			cursor: adapter.cursor.getState(),
		};

		for (const hook of this.presentHooks) {
			hook(event);
		}

		return { status: NtStatus.STATUS_SUCCESS, dirtyRects };
	}

	// DxgkDdiSetPointerPosition (1:1 zero-drift hardware cursor).
	dxgkDdiSetPointerPosition(args: DxgkPointerPositionArgs, adapterName?: string): NtStatusCode {
		const adapter = this.getAdapter(adapterName);
		if (!adapter) return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		if (adapter.renderOnly) return NtStatus.STATUS_NOT_IMPLEMENTED;
		adapter.cursor.setPosition(args.x, args.y, args.visible);
		return NtStatus.STATUS_SUCCESS;
	}

	// DxgkDdiSetPointerShape (1:1 zero-drift hardware cursor shape).
	dxgkDdiSetPointerShape(args: DxgkPointerShapeArgs, adapterName?: string): NtStatusCode {
		const adapter = this.getAdapter(adapterName);
		if (!adapter) return NtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		if (adapter.renderOnly) return NtStatus.STATUS_NOT_IMPLEMENTED;
		adapter.cursor.setShape({
			width: args.width,
			height: args.height,
			xHot: args.xHot,
			yHot: args.yHot,
			format: args.format,
			pitch: args.pitch,
			pixels: args.pixels,
		});
		return NtStatus.STATUS_SUCCESS;
	}

	onPresent(hook: PresentHook): () => void {
		this.presentHooks.add(hook);
		return () => this.presentHooks.delete(hook);
	}

	onVSync(listener: VSyncListener): () => void {
		this.vsyncListeners.add(listener);
		return () => this.vsyncListeners.delete(listener);
	}

	triggerVSync(adapterName?: string, timestampMs = Date.now()): VSyncEvent | null {
		const adapter = this.getAdapter(adapterName);
		if (!adapter) return null;
		const event = adapter.incrementVSync(timestampMs);
		for (const listener of this.vsyncListeners) {
			listener(event);
		}
		while (this.pendingVSyncWaiters.length > 0) {
			const resolve = this.pendingVSyncWaiters.shift();
			if (resolve) resolve(event);
		}
		return event;
	}

	waitForVSync(): Promise<VSyncEvent> {
		return new Promise<VSyncEvent>((resolve) => {
			this.pendingVSyncWaiters.push(resolve);
		});
	}
}

export interface WddmDriverSuite {
	dxgkrnl: DxgkrnlDriver;
	dxgmms1: DxgmmsMemoryManager;
	dxgmms2: DxgmmsMemoryManager;
	basicDisplay: WddmMiniportAdapter;
	basicRender: WddmMiniportAdapter;
	vboxWddm: WddmMiniportAdapter;
	vgpuWddm: WddmMiniportAdapter;
}

export function createWddmDriverSuite(): WddmDriverSuite {
	const dxgmms1 = new DxgmmsMemoryManager('dxgmms1.sys', 512 * 1024 * 1024, 512 * 1024 * 1024);
	const dxgmms2 = new DxgmmsMemoryManager('dxgmms2.sys', 1024 * 1024 * 1024, 1024 * 1024 * 1024);

	const basicDisplay = new WddmMiniportAdapter({
		name: 'BasicDisplay.sys',
		wddmVersion: '1.2',
		displayOnly: true,
		renderOnly: false,
		supportsDynamicVidPn: false,
		vidPnModes: buildStandardVidPnModes(false, 1920, 1080),
		defaultWidth: 1024,
		defaultHeight: 768,
		defaultRefreshHz: 60,
	});

	const basicRender = new WddmMiniportAdapter({
		name: 'BasicRender.sys',
		wddmVersion: '2.0',
		displayOnly: false,
		renderOnly: true,
		supportsDynamicVidPn: false,
		vidPnModes: [],
		defaultWidth: 1024,
		defaultHeight: 768,
		defaultRefreshHz: 60,
	});

	const vboxWddm = new WddmMiniportAdapter({
		name: 'VBoxWddm.sys',
		wddmVersion: '2.0',
		displayOnly: false,
		renderOnly: false,
		supportsDynamicVidPn: true,
		vidPnModes: buildStandardVidPnModes(true, 3840, 2160),
		defaultWidth: 1280,
		defaultHeight: 720,
		defaultRefreshHz: 60,
	});

	const vgpuWddm = new WddmMiniportAdapter({
		name: 'vgpu_wddm.sys',
		wddmVersion: '3.1',
		displayOnly: false,
		renderOnly: false,
		supportsDynamicVidPn: true,
		vidPnModes: buildStandardVidPnModes(true, 3840, 2160),
		defaultWidth: 1920,
		defaultHeight: 1080,
		defaultRefreshHz: 60,
	});

	const dxgkrnl = new DxgkrnlDriver(
		dxgmms1,
		dxgmms2,
		[basicDisplay, basicRender, vboxWddm, vgpuWddm],
		'vgpu_wddm.sys',
	);

	return {
		dxgkrnl,
		dxgmms1,
		dxgmms2,
		basicDisplay,
		basicRender,
		vboxWddm,
		vgpuWddm,
	};
}

// ---------------------------------------------------------------------------
// Unified Display & GPU Driver Suite Factory
// ---------------------------------------------------------------------------

export type DisplayDriverInstance =
	| Win16DisplayDriver
	| VddVxdDriver
	| VflatdVxdDriver
	| DdrawVxdDriver
	| VideoPortDriver
	| XddmMiniportDriver
	| FramebufGdiDriver
	| DxgXddmDriver
	| DxgkrnlDriver
	| DxgmmsMemoryManager
	| WddmMiniportAdapter;

export interface WindowsVersionDriverSelection {
	windowsVersion: string;
	era: DisplayDriverEra;
	primaryDrivers: string[];
}

export interface DisplayGpuDriverSuite {
	readonly catalog: readonly DisplayDriverDescriptor[];
	readonly win16: Win16DriverSuite;
	readonly xddm: XddmDriverSuite;
	readonly wddm: WddmDriverSuite;
	getDriver(name: string): DisplayDriverInstance | null;
	getDescriptor(name: string): DisplayDriverDescriptor | null;
	listDrivers(era?: DisplayDriverEra): DisplayDriverDescriptor[];
	selectDriversForWindows(windowsVersion: string): WindowsVersionDriverSelection;
}

export function createDisplayGpuDriverSuite(): DisplayGpuDriverSuite {
	const win16 = createWin16DriverSuite();
	const xddm = createXddmDriverSuite();
	const wddm = createWddmDriverSuite();

	const byName = new Map<string, DisplayDriverInstance>([
		['vga.drv', win16.vgaDrv],
		['supervga.drv', win16.supervgaDrv],
		['svga256.drv', win16.svga256Drv],
		['s3.drv', win16.s3Drv],
		['cirrus.drv', win16.cirrusDrv],
		['vdd.vxd', win16.vddVxd],
		['vflatd.vxd', win16.vflatdVxd],
		['ddraw.vxd', win16.ddrawVxd],
		['videoprt.sys', xddm.videoPort],
		['vga.sys', xddm.vgaSys],
		['vgapnp.sys', xddm.vgapnpSys],
		['vbe.sys', xddm.vbeSys],
		['framebuf.dll', xddm.framebufDll],
		['vboxvideo.sys', xddm.vboxvideoSys],
		['vmx_svga.sys', xddm.vmxSvgaSys],
		['dxg.sys', xddm.dxgSys],
		['dxgkrnl.sys', wddm.dxgkrnl],
		['dxgmms1.sys', wddm.dxgmms1],
		['dxgmms2.sys', wddm.dxgmms2],
		['basicdisplay.sys', wddm.basicDisplay],
		['basicrender.sys', wddm.basicRender],
		['vboxwddm.sys', wddm.vboxWddm],
		['vgpu_wddm.sys', wddm.vgpuWddm],
	]);

	const descriptorByName = new Map<string, DisplayDriverDescriptor>(
		DISPLAY_GPU_DRIVERS.map((d) => [d.name.toLowerCase(), d]),
	);

	return {
		catalog: DISPLAY_GPU_DRIVERS,
		win16,
		xddm,
		wddm,
		getDriver(name: string): DisplayDriverInstance | null {
			return byName.get(name.toLowerCase()) ?? null;
		},
		getDescriptor(name: string): DisplayDriverDescriptor | null {
			return descriptorByName.get(name.toLowerCase()) ?? null;
		},
		listDrivers(era?: DisplayDriverEra): DisplayDriverDescriptor[] {
			if (!era) return [...DISPLAY_GPU_DRIVERS];
			return DISPLAY_GPU_DRIVERS.filter((d) => d.era === era);
		},
		selectDriversForWindows(windowsVersion: string): WindowsVersionDriverSelection {
			const v = windowsVersion.trim().toLowerCase();
			if (v === '1.0' || v === '2.0' || v === '3.0') {
				return { windowsVersion, era: 'win16', primaryDrivers: ['vga.drv'] };
			}
			if (v === '3.1' || v === '3.11') {
				return {
					windowsVersion,
					era: 'win16',
					primaryDrivers: ['svga256.drv', 'vdd.vxd', 'vflatd.vxd'],
				};
			}
			if (v === '95' || v === '98' || v === 'me') {
				return {
					windowsVersion,
					era: 'win9x',
					primaryDrivers: ['s3.drv', 'vdd.vxd', 'vflatd.vxd', 'ddraw.vxd'],
				};
			}
			if (v === 'nt4' || v === 'nt 4.0') {
				return {
					windowsVersion,
					era: 'nt-xddm',
					primaryDrivers: ['videoprt.sys', 'vbe.sys', 'framebuf.dll'],
				};
			}
			if (v === '2000' || v === 'xp' || v === '2003') {
				return {
					windowsVersion,
					era: 'nt-xddm',
					primaryDrivers: ['videoprt.sys', 'vgapnp.sys', 'vbe.sys', 'vboxvideo.sys', 'framebuf.dll', 'dxg.sys'],
				};
			}
			if (v === 'vista' || v === '7' || v === '8.1') {
				wddm.dxgkrnl.useMemoryManager(1);
				return {
					windowsVersion,
					era: 'wddm',
					primaryDrivers: ['dxgkrnl.sys', 'dxgmms1.sys', 'VBoxWddm.sys', 'vgpu_wddm.sys'],
				};
			}
			wddm.dxgkrnl.useMemoryManager(2);
			return {
				windowsVersion,
				era: 'wddm',
				primaryDrivers: ['dxgkrnl.sys', 'dxgmms2.sys', 'BasicDisplay.sys', 'BasicRender.sys', 'vgpu_wddm.sys'],
			};
		},
	};
}
