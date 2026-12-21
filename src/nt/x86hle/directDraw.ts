// ddraw.dll for the Win32 HLE: IDirectDraw 1/2/4/7, IDirectDrawSurface 1/2/3/4/7,
// IDirectDrawClipper and IDirectDrawPalette over guest-memory surfaces. Surfaces keep their
// pixels in guest memory (Lock hands the pointer to the game), GetDC wraps that memory in a
// DIB section so GDI drawing lands in the surface, and writes to the primary surface are
// copied into the target window's framebuffer for the rect that changed.

import type { X86Cpu } from './cpu';
import type { GdiEngine } from './gdi';
import { createSurface } from './gdi';
import type { GuestMemory } from './memory';
import { wasmDdBlit, wasmDdFill } from './directDrawWasm';

export interface DirectDrawWindowTarget {
	hwnd: number;
	width: number;
	height: number;
	framebuffer: Uint8ClampedArray;
	clientX: number;
	clientY: number;
}

export interface DirectDrawHost {
	mem: GuestMemory;
	gdi: GdiEngine;
	readArg(cpu: X86Cpu, index: number): number;
	returnStdcall(cpu: X86Cpu, value: number, argc: number): void;
	registerThunk(name: string): number;
	desktopMode(): { width: number; height: number; bpp: number };
	// hwnd 0 picks the first visible top-level window of the process
	windowTarget(hwnd: number): DirectDrawWindowTarget | null;
	resizeWindowClient(hwnd: number, width: number, height: number, toOrigin: boolean): void;
	markWindowDirty(hwnd: number): void;
	callGuestStdcall(cpu: X86Cpu, proc: number, args: number[]): Promise<number>;
}

export const DD_OK = 0;
const E_NOINTERFACE = 0x8000_4002;
const DDERR_INVALIDPARAMS = 0x8007_0057;
const DDERR_UNSUPPORTED = 0x8000_4001;
const DDERR_INVALIDOBJECT = 0x8876_0082;
const DDERR_NOPALETTEATTACHED = 0x8876_0068;
const DDERR_NOCLIPPERATTACHED = 0x8876_00cd;
const DDERR_NOCOLORKEY = 0x8876_00d7;
const DDERR_NOTFOUND = 0x8876_00ff;
const DDERR_NOTLOCKED = 0x8876_0248;

const DDSD_CAPS = 0x1;
const DDSD_HEIGHT = 0x2;
const DDSD_WIDTH = 0x4;
const DDSD_PITCH = 0x8;
const DDSD_BACKBUFFERCOUNT = 0x20;
const DDSD_LPSURFACE = 0x800;
const DDSD_PIXELFORMAT = 0x1000;
const DDSD_CKDESTBLT = 0x4000;
const DDSD_CKSRCBLT = 0x1_0000;
const DDSD_REFRESHRATE = 0x4_0000;

const DDSCAPS_BACKBUFFER = 0x4;
const DDSCAPS_COMPLEX = 0x8;
const DDSCAPS_FLIP = 0x10;
const DDSCAPS_FRONTBUFFER = 0x20;
const DDSCAPS_OFFSCREENPLAIN = 0x40;
const DDSCAPS_PALETTE = 0x100;
const DDSCAPS_PRIMARYSURFACE = 0x200;
const DDSCAPS_SYSTEMMEMORY = 0x800;
const DDSCAPS_VIDEOMEMORY = 0x4000;
const DDSCAPS_VISIBLE = 0x8000;
const DDSCAPS_LOCALVIDMEM = 0x1000_0000;

const DDPF_PALETTEINDEXED8 = 0x20;
const DDPF_RGB = 0x40;

const DDSCL_FULLSCREEN = 0x1;
const DDSCL_EXCLUSIVE = 0x10;

const DDBLT_COLORFILL = 0x400;
const DDBLT_DDFX = 0x800;
const DDBLT_KEYDEST = 0x2000;
const DDBLT_KEYDESTOVERRIDE = 0x4000;
const DDBLT_KEYSRC = 0x8000;
const DDBLT_KEYSRCOVERRIDE = 0x1_0000;
const DDBLT_ROP = 0x2_0000;
const DDBLTFX_MIRRORLEFTRIGHT = 0x2;
const DDBLTFX_MIRRORUPDOWN = 0x4;
const DDBLTFAST_SRCCOLORKEY = 0x1;
const DDBLTFAST_DESTCOLORKEY = 0x2;

const DDCKEY_DESTBLT = 0x2;
const DDCKEY_SRCBLT = 0x8;

// interface method tables in vtable order, each with its stdcall argument count
// (including this); later versions append to the earlier table
const UNKNOWN_METHODS: Array<[string, number]> = [
	['QueryInterface', 3],
	['AddRef', 1],
	['Release', 1],
];
const DD1_METHODS: Array<[string, number]> = [
	...UNKNOWN_METHODS,
	['Compact', 1],
	['CreateClipper', 4],
	['CreatePalette', 5],
	['CreateSurface', 4],
	['DuplicateSurface', 3],
	['EnumDisplayModes', 5],
	['EnumSurfaces', 5],
	['FlipToGDISurface', 1],
	['GetCaps', 3],
	['GetDisplayMode', 2],
	['GetFourCCCodes', 3],
	['GetGDISurface', 2],
	['GetMonitorFrequency', 2],
	['GetScanLine', 2],
	['GetVerticalBlankStatus', 2],
	['Initialize', 2],
	['RestoreDisplayMode', 1],
	['SetCooperativeLevel', 3],
	['SetDisplayMode', 4],
	['WaitForVerticalBlank', 3],
];
const DD2_METHODS: Array<[string, number]> = [
	...DD1_METHODS.map(([n, a]): [string, number] => (n === 'SetDisplayMode' ? [n, 6] : [n, a])),
	['GetAvailableVidMem', 4],
];
const DD4_METHODS: Array<[string, number]> = [
	...DD2_METHODS,
	['GetSurfaceFromDC', 3],
	['RestoreAllSurfaces', 1],
	['TestCooperativeLevel', 1],
	['GetDeviceIdentifier', 3],
];
const DD7_METHODS: Array<[string, number]> = [...DD4_METHODS, ['StartModeTest', 4], ['EvaluateMode', 3]];

const DDS1_METHODS: Array<[string, number]> = [
	...UNKNOWN_METHODS,
	['AddAttachedSurface', 2],
	['AddOverlayDirtyRect', 2],
	['Blt', 6],
	['BltBatch', 4],
	['BltFast', 6],
	['DeleteAttachedSurface', 3],
	['EnumAttachedSurfaces', 3],
	['EnumOverlayZOrders', 4],
	['Flip', 3],
	['GetAttachedSurface', 3],
	['GetBltStatus', 2],
	['GetCaps', 2],
	['GetClipper', 2],
	['GetColorKey', 3],
	['GetDC', 2],
	['GetFlipStatus', 2],
	['GetOverlayPosition', 3],
	['GetPalette', 2],
	['GetPixelFormat', 2],
	['GetSurfaceDesc', 2],
	['Initialize', 3],
	['IsLost', 1],
	['Lock', 5],
	['ReleaseDC', 2],
	['Restore', 1],
	['SetClipper', 2],
	['SetColorKey', 3],
	['SetOverlayPosition', 3],
	['SetPalette', 2],
	['Unlock', 2],
	['UpdateOverlay', 6],
	['UpdateOverlayDisplay', 2],
	['UpdateOverlayZOrder', 3],
];
const DDS2_METHODS: Array<[string, number]> = [...DDS1_METHODS, ['GetDDInterface', 2], ['PageLock', 2], ['PageUnlock', 2]];
const DDS3_METHODS: Array<[string, number]> = [...DDS2_METHODS, ['SetSurfaceDesc', 3]];
const DDS4_METHODS: Array<[string, number]> = [
	...DDS3_METHODS,
	['SetPrivateData', 5],
	['GetPrivateData', 4],
	['FreePrivateData', 2],
	['GetUniquenessValue', 2],
	['ChangeUniquenessValue', 1],
];
const DDS7_METHODS: Array<[string, number]> = [
	...DDS4_METHODS,
	['SetPriority', 2],
	['GetPriority', 2],
	['SetLOD', 2],
	['GetLOD', 2],
];
const CLIPPER_METHODS: Array<[string, number]> = [
	...UNKNOWN_METHODS,
	['GetClipList', 4],
	['GetHWnd', 2],
	['Initialize', 3],
	['IsClipListChanged', 2],
	['SetClipList', 3],
	['SetHWnd', 3],
];
const PALETTE_METHODS: Array<[string, number]> = [
	...UNKNOWN_METHODS,
	['GetCaps', 2],
	['GetEntries', 5],
	['Initialize', 4],
	['SetEntries', 5],
];

type IfaceKind = 'dd' | 'dds' | 'clipper' | 'palette';

const INTERFACES: Record<string, { kind: IfaceKind; version: number; methods: Array<[string, number]> }> = {
	IDirectDraw: { kind: 'dd', version: 1, methods: DD1_METHODS },
	IDirectDraw2: { kind: 'dd', version: 2, methods: DD2_METHODS },
	IDirectDraw4: { kind: 'dd', version: 4, methods: DD4_METHODS },
	IDirectDraw7: { kind: 'dd', version: 7, methods: DD7_METHODS },
	IDirectDrawSurface: { kind: 'dds', version: 1, methods: DDS1_METHODS },
	IDirectDrawSurface2: { kind: 'dds', version: 2, methods: DDS2_METHODS },
	IDirectDrawSurface3: { kind: 'dds', version: 3, methods: DDS3_METHODS },
	IDirectDrawSurface4: { kind: 'dds', version: 4, methods: DDS4_METHODS },
	IDirectDrawSurface7: { kind: 'dds', version: 7, methods: DDS7_METHODS },
	IDirectDrawClipper: { kind: 'clipper', version: 1, methods: CLIPPER_METHODS },
	IDirectDrawPalette: { kind: 'palette', version: 1, methods: PALETTE_METHODS },
};

const DD_IFACE_BY_VERSION: Record<number, string> = { 1: 'IDirectDraw', 2: 'IDirectDraw2', 4: 'IDirectDraw4', 7: 'IDirectDraw7' };
const DDS_IFACE_BY_VERSION: Record<number, string> = {
	1: 'IDirectDrawSurface',
	2: 'IDirectDrawSurface2',
	3: 'IDirectDrawSurface3',
	4: 'IDirectDrawSurface4',
	7: 'IDirectDrawSurface7',
};

// IIDs as the first 8 bytes (Data1, Data2, Data3) plus the 8 tail bytes in hex
const IID_TO_IFACE: Record<string, string> = {
	'00000000-0000-0000-c000000000000046': 'IUnknown',
	'6c14db80-a733-11ce-a5210020af0be560': 'IDirectDraw',
	'b3a6f3e0-2b43-11cf-a2de00aa00b93356': 'IDirectDraw2',
	'9c59509a-39bd-11d1-8c4a00c04fd930c5': 'IDirectDraw4',
	'15e65ec0-3b9c-11d2-b92f00609797ea5b': 'IDirectDraw7',
	'6c14db81-a733-11ce-a5210020af0be560': 'IDirectDrawSurface',
	'57805885-6eec-11cf-9441a82303c10e27': 'IDirectDrawSurface2',
	'da044e00-69b2-11d0-a1d500aa00b8dfbb': 'IDirectDrawSurface3',
	'0b2b8630-ad35-11d0-8ea600609797ea5b': 'IDirectDrawSurface4',
	'06675a80-3b9b-11d2-b92f00609797ea5b': 'IDirectDrawSurface7',
	'6c14db84-a733-11ce-a5210020af0be560': 'IDirectDrawPalette',
	'6c14db85-a733-11ce-a5210020af0be560': 'IDirectDrawClipper',
};

export interface DdPixelFormat {
	bpp: number;
	rMask: number;
	gMask: number;
	bMask: number;
}

interface DdState {
	refCount: number;
	hwnd: number;
	coopFlags: number;
	mode: { width: number; height: number; bpp: number } | null;
	primary: DdSurface | null;
	ifaces: Map<number, number>;
}

interface DdColorKey {
	lo: number;
	hi: number;
}

interface DdSurface {
	refCount: number;
	dd: DdState;
	width: number;
	height: number;
	pf: DdPixelFormat;
	pitch: number;
	pixelAddr: number;
	rawAlloc: number;
	caps: number;
	isPrimary: boolean;
	attached: DdSurface[];
	srcKey: DdColorKey | null;
	destKey: DdColorKey | null;
	clipper: DdClipper | null;
	palette: DdPalette | null;
	dcHandle: number;
	dcBitmap: number;
	lockRect: DdRect | null;
	uniqueness: number;
	ifaces: Map<number, number>;
}

interface DdClipper {
	refCount: number;
	ifaces: Map<number, number>;
	hwnd: number;
	clipRects: DdRect[] | null;
}

interface DdPalette {
	refCount: number;
	ifaces: Map<number, number>;
	caps: number;
	// 0x00BBGGRR per entry, the PALETTEENTRY byte order without peFlags
	entries: Uint32Array;
	users: Set<DdSurface>;
}

export interface DdRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

interface IfaceRecord {
	kind: IfaceKind;
	version: number;
	target: DdState | DdSurface | DdClipper | DdPalette;
}

export function ddPixelFormatForBpp(bpp: number): DdPixelFormat {
	if (bpp === 16) return { bpp, rMask: 0xf800, gMask: 0x07e0, bMask: 0x001f };
	if (bpp === 15) return { bpp: 16, rMask: 0x7c00, gMask: 0x03e0, bMask: 0x001f };
	if (bpp === 24 || bpp === 32) return { bpp, rMask: 0xff_0000, gMask: 0x00_ff00, bMask: 0x00_00ff };
	return { bpp: 8, rMask: 0, gMask: 0, bMask: 0 };
}

function maskShift(mask: number): number {
	if (mask === 0) return 0;
	let s = 0;
	while (((mask >>> s) & 1) === 0) s++;
	return s;
}

function maskBits(mask: number): number {
	let m = mask >>> maskShift(mask);
	let n = 0;
	while (m & 1) {
		n++;
		m >>>= 1;
	}
	return n;
}

// converts between a surface's raw pixel values and 0x00RRGGBB
export class DdPixelCodec {
	readonly bpp: number;
	private readonly rs: number;
	private readonly gs: number;
	private readonly bs: number;
	private readonly rb: number;
	private readonly gb: number;
	private readonly bb: number;
	private readonly pf: DdPixelFormat;
	palette: Uint32Array | null;

	constructor(pf: DdPixelFormat, palette: Uint32Array | null) {
		this.pf = pf;
		this.bpp = pf.bpp;
		this.rs = maskShift(pf.rMask);
		this.gs = maskShift(pf.gMask);
		this.bs = maskShift(pf.bMask);
		this.rb = maskBits(pf.rMask);
		this.gb = maskBits(pf.gMask);
		this.bb = maskBits(pf.bMask);
		this.palette = palette;
	}

	private expand(v: number, bits: number): number {
		if (bits >= 8) return v >>> (bits - 8);
		return ((v << (8 - bits)) | (v >>> Math.max(0, 2 * bits - 8))) & 0xff;
	}

	toRgb(raw: number): number {
		if (this.bpp === 8) {
			const e = this.palette ? this.palette[raw & 0xff] : (raw & 0xff) * 0x01_0101;
			return ((e & 0xff) << 16) | (e & 0xff00) | ((e >>> 16) & 0xff);
		}
		if (this.bpp >= 24 && this.pf.rMask === 0xff_0000) return raw & 0xff_ffff;
		const r = this.expand((raw & this.pf.rMask) >>> this.rs, this.rb);
		const g = this.expand((raw & this.pf.gMask) >>> this.gs, this.gb);
		const b = this.expand((raw & this.pf.bMask) >>> this.bs, this.bb);
		return (r << 16) | (g << 8) | b;
	}

	fromRgb(rgb: number): number {
		const r = (rgb >>> 16) & 0xff;
		const g = (rgb >>> 8) & 0xff;
		const b = rgb & 0xff;
		if (this.bpp === 8) {
			const pal = this.palette;
			if (!pal) return (r * 77 + g * 150 + b * 29) >>> 8;
			let best = 0;
			let bestD = Infinity;
			for (let i = 0; i < 256; i++) {
				const e = pal[i];
				const dr = (e & 0xff) - r;
				const dg = ((e >>> 8) & 0xff) - g;
				const db = ((e >>> 16) & 0xff) - b;
				const d = dr * dr + dg * dg + db * db;
				if (d < bestD) {
					bestD = d;
					best = i;
					if (d === 0) break;
				}
			}
			return best;
		}
		if (this.bpp >= 24 && this.pf.rMask === 0xff_0000) return rgb & 0xff_ffff;
		return (
			((((r >>> (8 - Math.min(8, this.rb))) << this.rs) & this.pf.rMask) |
				(((g >>> (8 - Math.min(8, this.gb))) << this.gs) & this.pf.gMask) |
				(((b >>> (8 - Math.min(8, this.bb))) << this.bs) & this.pf.bMask)) >>>
			0
		);
	}

	// the bits a color key compares: RGB channels only, so alpha garbage in X8R8G8B8 is ignored
	get keyMask(): number {
		return keyMaskOf(this.pf);
	}
}

// pixel accessors over guest memory for one surface layout
interface PixelView {
	read(addr: number): number;
	write(addr: number, v: number): void;
}

function pixelView(mem: GuestMemory, bpp: number): PixelView {
	const u8 = mem.u8;
	if (bpp === 32) {
		const u32 = mem.u32;
		return {
			read: (a) => ((a & 3) === 0 ? u32[a >>> 2] : u8[a] | (u8[a + 1] << 8) | (u8[a + 2] << 16) | (u8[a + 3] << 24)) >>> 0,
			write: (a, v) => {
				if ((a & 3) === 0) u32[a >>> 2] = v;
				else {
					u8[a] = v;
					u8[a + 1] = v >>> 8;
					u8[a + 2] = v >>> 16;
					u8[a + 3] = v >>> 24;
				}
			},
		};
	}
	if (bpp === 24) {
		return {
			read: (a) => u8[a] | (u8[a + 1] << 8) | (u8[a + 2] << 16),
			write: (a, v) => {
				u8[a] = v;
				u8[a + 1] = v >>> 8;
				u8[a + 2] = v >>> 16;
			},
		};
	}
	if (bpp === 16) {
		const u16 = mem.u16;
		return {
			read: (a) => ((a & 1) === 0 ? u16[a >>> 1] : u8[a] | (u8[a + 1] << 8)),
			write: (a, v) => {
				if ((a & 1) === 0) u16[a >>> 1] = v;
				else {
					u8[a] = v;
					u8[a + 1] = v >>> 8;
				}
			},
		};
	}
	return { read: (a) => u8[a], write: (a, v) => (u8[a] = v) };
}

export interface DdBlitOptions {
	srcKey?: DdColorKey | null;
	destKey?: DdColorKey | null;
	mirrorX?: boolean;
	mirrorY?: boolean;
}

export interface DdBlitSurface {
	width: number;
	height: number;
	pitch: number;
	pixelAddr: number;
	pf: DdPixelFormat;
	palette: Uint32Array | null;
}

function keyMaskOf(pf: DdPixelFormat): number {
	return pf.bpp === 8 ? 0xff : (pf.rMask | pf.gMask | pf.bMask) >>> 0;
}

function intersect(a: DdRect, b: DdRect): DdRect | null {
	const r = {
		left: Math.max(a.left, b.left),
		top: Math.max(a.top, b.top),
		right: Math.min(a.right, b.right),
		bottom: Math.min(a.bottom, b.bottom),
	};
	return r.left < r.right && r.top < r.bottom ? r : null;
}

// copies srcRect of src onto dstRect of dst, stretching with nearest-neighbour sampling,
// converting pixel formats when they differ and honouring source and destination color
// keys; dstRect is clipped against clip (in dst coordinates) without moving the mapping
export function ddBlit(
	mem: GuestMemory,
	dst: DdBlitSurface,
	dstRect: DdRect,
	src: DdBlitSurface,
	srcRect: DdRect,
	clip: DdRect,
	opts: DdBlitOptions = {},
): DdRect | null {
	const wasmResult = wasmDdBlit(mem, dst, dstRect, src, srcRect, clip, opts);
	if (wasmResult !== undefined) return wasmResult;
	const dw = dstRect.right - dstRect.left;
	const dh = dstRect.bottom - dstRect.top;
	const sw = srcRect.right - srcRect.left;
	const sh = srcRect.bottom - srcRect.top;
	if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return null;
	const srcBounds = { left: 0, top: 0, right: src.width, bottom: src.height };
	const c = intersect(intersect(dstRect, clip) ?? { left: 0, top: 0, right: 0, bottom: 0 }, {
		left: 0,
		top: 0,
		right: dst.width,
		bottom: dst.height,
	});
	if (!c) return null;
	const sameFormat =
		dst.pf.bpp === src.pf.bpp &&
		dst.pf.rMask === src.pf.rMask &&
		dst.pf.gMask === src.pf.gMask &&
		dst.pf.bMask === src.pf.bMask &&
		(dst.pf.bpp !== 8 || dst.palette === src.palette || !dst.palette || !src.palette);
	const srcMask = keyMaskOf(src.pf);
	const dstMask = keyMaskOf(dst.pf);
	const sk = opts.srcKey;
	const skLo = sk ? (sk.lo & srcMask) >>> 0 : 0;
	const skHi = sk ? (Math.max(sk.lo, sk.hi) & srcMask) >>> 0 : 0;
	const dk = opts.destKey;
	const unscaledFast = sw === dw && sh === dh && !opts.mirrorX && !opts.mirrorY;
	// sprite and tile blits: same format, no stretch, optional source key; this runs hundreds of
	// times a frame, so it indexes the typed arrays directly
	if (sameFormat && unscaledFast && !dk && (src.pf.bpp === 16 || src.pf.bpp === 32)) {
		const shift = src.pf.bpp === 32 ? 2 : 1;
		const align = (1 << shift) - 1;
		if (((src.pixelAddr | src.pitch | dst.pixelAddr | dst.pitch) & align) === 0) {
			const arr = shift === 2 ? mem.u32 : mem.u16;
			const sx0 = srcRect.left + (c.left - dstRect.left);
			const x0 = Math.max(c.left, c.left - sx0);
			const x1 = Math.min(c.right, c.right - (sx0 + (c.right - c.left) - src.width));
			const sStride = src.pitch >>> shift;
			const dStride = dst.pitch >>> shift;
			const sBase = src.pixelAddr >>> shift;
			const dBase = dst.pixelAddr >>> shift;
			const dxs = srcRect.left - dstRect.left;
			const selfOverlapDown =
				src.pixelAddr === dst.pixelAddr &&
				(dstRect.top > srcRect.top || (dstRect.top === srcRect.top && dstRect.left > srcRect.left));
			const yStart = selfOverlapDown ? c.bottom - 1 : c.top;
			const yEnd = selfOverlapDown ? c.top - 1 : c.bottom;
			const yStep = selfOverlapDown ? -1 : 1;
			for (let y = yStart; y !== yEnd; y += yStep) {
				const sy = srcRect.top + (y - dstRect.top);
				if (sy < 0 || sy >= src.height) continue;
				const si0 = sBase + sy * sStride + x0 + dxs;
				const di0 = dBase + y * dStride + x0;
				const count = x1 - x0;
				if (!sk) {
					if (count > 0) arr.copyWithin(di0, si0, si0 + count);
					continue;
				}
				if (selfOverlapDown && si0 < di0) {
					for (let i = count - 1; i >= 0; i--) {
						const v = arr[si0 + i];
						const k = (v & srcMask) >>> 0;
						if (k < skLo || k > skHi) arr[di0 + i] = v;
					}
				} else {
					for (let i = 0; i < count; i++) {
						const v = arr[si0 + i];
						const k = (v & srcMask) >>> 0;
						if (k < skLo || k > skHi) arr[di0 + i] = v;
					}
				}
			}
			return c;
		}
	}
	const sv = pixelView(mem, src.pf.bpp);
	const dv = sameFormat ? sv : pixelView(mem, dst.pf.bpp);
	const sBytes = src.pf.bpp >>> 3;
	const dBytes = dst.pf.bpp >>> 3;
	const sCodec = sameFormat ? null : new DdPixelCodec(src.pf, src.palette);
	const dCodec = sameFormat ? null : new DdPixelCodec(dst.pf, dst.palette);
	const dkLo = dk ? (dk.lo & dstMask) >>> 0 : 0;
	const dkHi = dk ? (Math.max(dk.lo, dk.hi) & dstMask) >>> 0 : 0;
	const u8 = mem.u8;
	const unscaled = sw === dw && sh === dh && !opts.mirrorX && !opts.mirrorY;
	for (let y = c.top; y < c.bottom; y++) {
		let sy = srcRect.top + (unscaled ? y - dstRect.top : Math.floor(((y - dstRect.top) * sh) / dh));
		if (opts.mirrorY) sy = srcRect.bottom - 1 - (sy - srcRect.top);
		if (sy < srcBounds.top || sy >= srcBounds.bottom) continue;
		const sRow = src.pixelAddr + sy * src.pitch;
		const dRow = dst.pixelAddr + y * dst.pitch;
		if (unscaled && sameFormat && !sk && !dk) {
			const sx0 = srcRect.left + (c.left - dstRect.left);
			const sx1 = Math.min(srcBounds.right, sx0 + (c.right - c.left));
			if (sx1 <= Math.max(0, sx0)) continue;
			const lead = Math.max(0, -sx0);
			const from = sRow + (sx0 + lead) * sBytes;
			u8.copyWithin(dRow + (c.left + lead) * dBytes, from, sRow + sx1 * sBytes);
			continue;
		}
		for (let x = c.left; x < c.right; x++) {
			let sx = srcRect.left + (unscaled ? x - dstRect.left : Math.floor(((x - dstRect.left) * sw) / dw));
			if (opts.mirrorX) sx = srcRect.right - 1 - (sx - srcRect.left);
			if (sx < 0 || sx >= srcBounds.right) continue;
			const raw = sv.read(sRow + sx * sBytes);
			if (sk) {
				const k = (raw & srcMask) >>> 0;
				if (k >= skLo && k <= skHi) continue;
			}
			const dAddr = dRow + x * dBytes;
			if (dk) {
				const k = (dv.read(dAddr) & dstMask) >>> 0;
				if (k < dkLo || k > dkHi) continue;
			}
			dv.write(dAddr, sameFormat ? raw : dCodec!.fromRgb(sCodec!.toRgb(raw)));
		}
	}
	return c;
}

export function ddFill(mem: GuestMemory, dst: DdBlitSurface, rect: DdRect, raw: number): DdRect | null {
	const wasmResult = wasmDdFill(mem, dst, rect, raw);
	if (wasmResult !== undefined) return wasmResult;
	const c = intersect(rect, { left: 0, top: 0, right: dst.width, bottom: dst.height });
	if (!c) return null;
	const v = pixelView(mem, dst.pf.bpp);
	const bytes = dst.pf.bpp >>> 3;
	const u8 = mem.u8;
	for (let y = c.top; y < c.bottom; y++) {
		const row = dst.pixelAddr + y * dst.pitch;
		if (y > c.top) {
			const first = dst.pixelAddr + c.top * dst.pitch + c.left * bytes;
			u8.copyWithin(row + c.left * bytes, first, first + (c.right - c.left) * bytes);
			continue;
		}
		for (let x = c.left; x < c.right; x++) v.write(row + x * bytes, raw);
	}
	return c;
}

const DISPLAY_MODES: ReadonlyArray<[number, number]> = [
	[320, 200],
	[320, 240],
	[640, 400],
	[640, 480],
	[800, 600],
	[1024, 768],
	[1280, 1024],
];

export class DirectDrawRuntime {
	private readonly host: DirectDrawHost;
	private readonly vtables = new Map<string, number>();
	private readonly ifaces = new Map<number, IfaceRecord>();
	private readonly methodArgs = new Map<string, number>();
	private vblankToggle = false;

	constructor(host: DirectDrawHost) {
		this.host = host;
		for (const [iface, def] of Object.entries(INTERFACES)) {
			for (const [name, argc] of def.methods) this.methodArgs.set(`${iface}::${name}`, argc);
		}
	}

	private get mem(): GuestMemory {
		return this.host.mem;
	}

	private vtable(iface: string): number {
		let addr = this.vtables.get(iface);
		if (addr !== undefined) return addr;
		const methods = INTERFACES[iface].methods;
		addr = this.mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			this.mem.writeU32(addr + i * 4, this.host.registerThunk(`${iface}::${methods[i][0]}`));
		}
		this.vtables.set(iface, addr);
		return addr;
	}

	// one guest COM pointer per (object, interface version), as QueryInterface hands out
	private ifacePtr(target: DdState | DdSurface | DdClipper | DdPalette, iface: string): number {
		const def = INTERFACES[iface];
		const owned = target.ifaces;
		const existing = owned.get(def.version);
		if (existing !== undefined) return existing;
		const obj = this.mem.heapAlloc(8, true);
		this.mem.writeU32(obj, this.vtable(iface));
		this.ifaces.set(obj, { kind: def.kind, version: def.version, target });
		owned.set(def.version, obj);
		return obj;
	}

	private readGuid(addr: number): string {
		const m = this.mem;
		const h = (v: number, n: number) => (v >>> 0).toString(16).padStart(n, '0');
		let tail = '';
		for (let i = 0; i < 8; i++) tail += h(m.readU8(addr + 8 + i), 2);
		return `${h(m.readU32(addr), 8)}-${h(m.readU16(addr + 4), 4)}-${h(m.readU16(addr + 6), 4)}-${tail}`;
	}

	private readRect(addr: number): DdRect {
		const m = this.mem;
		return { left: m.readI32(addr), top: m.readI32(addr + 4), right: m.readI32(addr + 8), bottom: m.readI32(addr + 12) };
	}

	private fullRect(s: { width: number; height: number }): DdRect {
		return { left: 0, top: 0, right: s.width, bottom: s.height };
	}

	private currentMode(dd: DdState): { width: number; height: number; bpp: number } {
		return dd.mode ?? this.host.desktopMode();
	}

	private exclusive(dd: DdState): boolean {
		return (dd.coopFlags & (DDSCL_FULLSCREEN | DDSCL_EXCLUSIVE)) === (DDSCL_FULLSCREEN | DDSCL_EXCLUSIVE);
	}

	private writePixelFormat(addr: number, pf: DdPixelFormat): void {
		const m = this.mem;
		m.writeU32(addr, 32);
		m.writeU32(addr + 4, pf.bpp === 8 ? DDPF_RGB | DDPF_PALETTEINDEXED8 : DDPF_RGB);
		m.writeU32(addr + 8, 0);
		m.writeU32(addr + 12, pf.bpp);
		m.writeU32(addr + 16, pf.rMask);
		m.writeU32(addr + 20, pf.gMask);
		m.writeU32(addr + 24, pf.bMask);
		m.writeU32(addr + 28, 0);
	}

	private readPixelFormat(addr: number, fallback: DdPixelFormat): DdPixelFormat {
		const m = this.mem;
		const flags = m.readU32(addr + 4);
		const bpp = m.readU32(addr + 12);
		if ((flags & DDPF_PALETTEINDEXED8) !== 0 || bpp === 8) return ddPixelFormatForBpp(8);
		if ((flags & DDPF_RGB) === 0 || ![16, 24, 32].includes(bpp)) return fallback;
		const rMask = m.readU32(addr + 16);
		const gMask = m.readU32(addr + 20);
		const bMask = m.readU32(addr + 24);
		if (rMask === 0 || gMask === 0 || bMask === 0) return ddPixelFormatForBpp(bpp);
		return { bpp, rMask, gMask, bMask };
	}

	// DDSURFACEDESC and DDSURFACEDESC2 share every offset written here
	private writeSurfaceDesc(addr: number, s: DdSurface, withPointer: boolean, lockPtr = 0): void {
		const m = this.mem;
		const size = m.readU32(addr) || 108;
		for (let i = 4; i < Math.min(size, 124); i += 4) m.writeU32(addr + i, 0);
		let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PITCH | DDSD_PIXELFORMAT;
		if (s.attached.length > 0 && s.isPrimary) {
			flags |= DDSD_BACKBUFFERCOUNT;
			m.writeU32(addr + 20, s.attached.length);
		}
		if (s.srcKey) {
			flags |= DDSD_CKSRCBLT;
			m.writeU32(addr + 64, s.srcKey.lo);
			m.writeU32(addr + 68, s.srcKey.hi);
		}
		if (s.destKey) {
			flags |= DDSD_CKDESTBLT;
			m.writeU32(addr + 48, s.destKey.lo);
			m.writeU32(addr + 52, s.destKey.hi);
		}
		if (withPointer) {
			flags |= DDSD_LPSURFACE;
			m.writeU32(addr + 36, lockPtr || s.pixelAddr);
		}
		m.writeU32(addr + 4, flags);
		m.writeU32(addr + 8, s.height);
		m.writeU32(addr + 12, s.width);
		m.writeU32(addr + 16, s.pitch);
		this.writePixelFormat(addr + 72, s.pf);
		m.writeU32(addr + 104, s.caps);
	}

	private allocPixels(pitch: number, height: number): { raw: number; aligned: number } {
		const raw = this.mem.heapAlloc(Math.max(16, pitch * height + 16), true);
		return { raw, aligned: (raw + 15) & ~15 };
	}

	private newSurface(dd: DdState, width: number, height: number, pf: DdPixelFormat, caps: number): DdSurface {
		const pitch = ((width * pf.bpp + 31) >>> 5) << 2;
		const px = this.allocPixels(pitch, height);
		return {
			refCount: 1,
			dd,
			width,
			height,
			pf,
			pitch,
			pixelAddr: px.aligned,
			rawAlloc: px.raw,
			caps,
			isPrimary: false,
			attached: [],
			srcKey: null,
			destKey: null,
			clipper: null,
			palette: null,
			dcHandle: 0,
			dcBitmap: 0,
			lockRect: null,
			uniqueness: 1,
			ifaces: new Map(),
		};
	}

	private paletteOf(s: DdSurface): Uint32Array | null {
		if (s.pf.bpp !== 8) return null;
		return (s.palette ?? s.dd.primary?.palette)?.entries ?? null;
	}

	private blitView(s: DdSurface): DdBlitSurface {
		return { width: s.width, height: s.height, pitch: s.pitch, pixelAddr: s.pixelAddr, pf: s.pf, palette: this.paletteOf(s) };
	}

	// the area of the primary a game may draw on: the clipper's window client rect in windowed
	// mode, the explicit clip list when one was set, else the whole surface
	private clipRectFor(s: DdSurface): DdRect {
		const full = this.fullRect(s);
		const clip = s.clipper;
		if (!clip) return full;
		if (clip.clipRects && clip.clipRects.length > 0) {
			let u = clip.clipRects[0];
			for (const r of clip.clipRects) {
				u = { left: Math.min(u.left, r.left), top: Math.min(u.top, r.top), right: Math.max(u.right, r.right), bottom: Math.max(u.bottom, r.bottom) };
			}
			return intersect(full, u) ?? { left: 0, top: 0, right: 0, bottom: 0 };
		}
		if (s.isPrimary && clip.hwnd !== 0 && !this.exclusive(s.dd)) {
			const t = this.host.windowTarget(clip.hwnd);
			if (t) {
				return intersect(full, { left: t.clientX, top: t.clientY, right: t.clientX + t.width, bottom: t.clientY + t.height }) ?? { left: 0, top: 0, right: 0, bottom: 0 };
			}
		}
		return full;
	}

	// copies the changed rect of the primary surface into the window that shows it
	private present(s: DdSurface, rect: DdRect | null): void {
		if (!s.isPrimary || !rect) return;
		const dd = s.dd;
		const hwnd = s.clipper?.hwnd || dd.hwnd;
		let t = this.host.windowTarget(hwnd);
		if (!t) return;
		let originX = t.clientX;
		let originY = t.clientY;
		if (this.exclusive(dd)) {
			if (t.width !== s.width || t.height !== s.height) {
				this.host.resizeWindowClient(t.hwnd, s.width, s.height, true);
				t = this.host.windowTarget(t.hwnd);
				if (!t) return;
				rect = this.fullRect(s);
			}
			originX = 0;
			originY = 0;
		}
		const area = intersect(rect, { left: originX, top: originY, right: originX + t.width, bottom: originY + t.height });
		if (!area) return;
		const fb = t.framebuffer;
		const out = (fb.byteOffset & 3) === 0 ? new Uint32Array(fb.buffer, fb.byteOffset, fb.length >>> 2) : null;
		const lut = this.presentLut(s);
		const view = pixelView(this.mem, s.pf.bpp);
		const bytes = s.pf.bpp >>> 3;
		const codec = lut ? null : new DdPixelCodec(s.pf, null);
		const mem = this.mem;
		if (out && (s.pf.bpp === 16 || (s.pf.bpp === 32 && s.pf.rMask === 0xff_0000)) && ((s.pixelAddr | s.pitch) & 3) === 0) {
			const wide = s.pf.bpp === 32;
			const arr = wide ? mem.u32 : mem.u16;
			const shift = wide ? 2 : 1;
			for (let y = area.top; y < area.bottom; y++) {
				let si = ((s.pixelAddr + y * s.pitch) >>> shift) + area.left;
				let o = (y - originY) * t.width + (area.left - originX);
				const end = o + (area.right - area.left);
				if (wide) {
					for (; o < end; o++, si++) {
						const v = arr[si];
						out[o] = (0xff00_0000 | ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff)) >>> 0;
					}
				} else {
					for (; o < end; o++, si++) out[o] = lut![arr[si]];
				}
			}
			this.host.markWindowDirty(t.hwnd);
			return;
		}
		for (let y = area.top; y < area.bottom; y++) {
			const row = s.pixelAddr + y * s.pitch;
			let o = (y - originY) * t.width + (area.left - originX);
			for (let x = area.left; x < area.right; x++, o++) {
				const raw = view.read(row + x * bytes);
				let abgr: number;
				if (lut) abgr = lut[raw];
				else {
					const rgb = codec!.toRgb(raw);
					abgr = (0xff00_0000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >>> 16) & 0xff)) >>> 0;
				}
				if (out) out[o] = abgr;
				else {
					const p = o * 4;
					fb[p] = abgr & 0xff;
					fb[p + 1] = (abgr >>> 8) & 0xff;
					fb[p + 2] = (abgr >>> 16) & 0xff;
					fb[p + 3] = 255;
				}
			}
		}
		this.host.markWindowDirty(t.hwnd);
	}

	private lut16: { pf: DdPixelFormat; lut: Uint32Array } | null = null;

	// raw pixel to framebuffer RGBA for 8 and 16 bpp primaries (null: convert per pixel)
	private presentLut(s: DdSurface): Uint32Array | null {
		const toAbgr = (rgb: number) => (0xff00_0000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >>> 16) & 0xff)) >>> 0;
		if (s.pf.bpp === 8) {
			const codec = new DdPixelCodec(s.pf, this.paletteOf(s));
			const lut = new Uint32Array(256);
			for (let i = 0; i < 256; i++) lut[i] = toAbgr(codec.toRgb(i));
			return lut;
		}
		if (s.pf.bpp !== 16) return null;
		const cached = this.lut16;
		if (cached && cached.pf.rMask === s.pf.rMask && cached.pf.gMask === s.pf.gMask && cached.pf.bMask === s.pf.bMask) return cached.lut;
		const codec = new DdPixelCodec(s.pf, null);
		const lut = new Uint32Array(65536);
		for (let i = 0; i < 65536; i++) lut[i] = toAbgr(codec.toRgb(i));
		this.lut16 = { pf: s.pf, lut };
		return lut;
	}

	private touch(s: DdSurface, rect: DdRect | null): void {
		s.uniqueness = (s.uniqueness + 1) >>> 0 || 1;
		this.present(s, rect);
	}

	private releaseSurface(s: DdSurface): number {
		s.refCount = Math.max(0, s.refCount - 1);
		if (s.refCount > 0) return s.refCount;
		if (s.dcHandle !== 0) this.endDc(s);
		for (const back of s.attached) this.releaseSurface(back);
		s.attached = [];
		if (s.palette) s.palette.users.delete(s);
		if (s.dd.primary === s) s.dd.primary = null;
		this.mem.heapFree(s.rawAlloc);
		for (const ptr of s.ifaces.values()) {
			this.ifaces.delete(ptr);
			this.mem.heapFree(ptr);
		}
		s.ifaces.clear();
		return 0;
	}

	private beginDc(s: DdSurface): number {
		if (s.dcHandle !== 0) return s.dcHandle;
		const gdi = this.host.gdi;
		const palette = this.paletteOf(s);
		const dibPalette = palette
			? Uint32Array.from(palette, (e) => ((e & 0xff_ffff) | 0xff00_0000) >>> 0)
			: undefined;
		const bitfields = s.pf.bpp === 16 || s.pf.bpp === 32 ? { rMask: s.pf.rMask, gMask: s.pf.gMask, bMask: s.pf.bMask } : undefined;
		const hbm = gdi.createBitmapFromSurface(createSurface(s.width, s.height, 0), s.pf.bpp, s.pixelAddr, dibPalette, true, bitfields);
		const hdc = gdi.createCompatibleDc(0);
		gdi.selectObject(hdc, hbm);
		gdi.syncDibSection(hdc, this.mem);
		s.dcHandle = hdc;
		s.dcBitmap = hbm;
		return hdc;
	}

	private endDc(s: DdSurface): void {
		const gdi = this.host.gdi;
		gdi.flushDibSectionToMem(s.dcHandle, this.mem);
		gdi.deleteDc(s.dcHandle);
		gdi.deleteObject(s.dcBitmap);
		s.dcHandle = 0;
		s.dcBitmap = 0;
	}

	// the surface a GetDC handed out, for gdi32 calls that come back with that hdc
	surfaceForDc(hdc: number): boolean {
		for (const rec of this.ifaces.values()) {
			if (rec.kind === 'dds' && (rec.target as DdSurface).dcHandle === hdc) return true;
		}
		return false;
	}

	dispatch(cpu: X86Cpu, fn: string): Promise<void> | void {
		const sep = fn.indexOf('::');
		if (sep < 0) return this.dispatchExport(cpu, fn);
		const method = fn.slice(sep + 2);
		const argc = this.methodArgs.get(fn) ?? 1;
		const self = this.host.readArg(cpu, 0);
		const rec = this.ifaces.get(self);
		if (!rec) {
			this.host.returnStdcall(cpu, DDERR_INVALIDOBJECT, argc);
			return;
		}
		if (method === 'AddRef' || method === 'Release' || method === 'QueryInterface') {
			this.host.returnStdcall(cpu, this.unknownMethod(cpu, rec, method), argc);
			return;
		}
		switch (rec.kind) {
			case 'dd':
				return this.ddMethod(cpu, rec.target as DdState, rec.version, method, argc);
			case 'dds':
				return this.surfaceMethod(cpu, rec.target as DdSurface, rec.version, method, argc);
			case 'clipper':
				this.host.returnStdcall(cpu, this.clipperMethod(cpu, rec.target as DdClipper, method), argc);
				return;
			case 'palette':
				this.host.returnStdcall(cpu, this.paletteMethod(cpu, rec.target as DdPalette, method), argc);
				return;
		}
	}

	private unknownMethod(cpu: X86Cpu, rec: IfaceRecord, method: string): number {
		const t = rec.target as { refCount: number };
		if (method === 'AddRef') return ++t.refCount;
		if (method === 'Release') {
			if (rec.kind === 'dds') return this.releaseSurface(rec.target as DdSurface);
			t.refCount = Math.max(0, t.refCount - 1);
			if (rec.kind === 'palette' && t.refCount === 0) {
				for (const s of (rec.target as DdPalette).users) s.palette = null;
			}
			return t.refCount;
		}
		const riid = this.host.readArg(cpu, 1);
		const ppv = this.host.readArg(cpu, 2);
		if (ppv === 0 || riid === 0) return DDERR_INVALIDPARAMS;
		const want = IID_TO_IFACE[this.readGuid(riid)];
		let ptr = 0;
		if (want === 'IUnknown') ptr = this.host.readArg(cpu, 0);
		else if (want && INTERFACES[want]?.kind === rec.kind) ptr = this.ifacePtr(rec.target, want);
		this.mem.writeU32(ppv, ptr);
		if (ptr === 0) return E_NOINTERFACE;
		t.refCount++;
		return DD_OK;
	}

	private createDirectDraw(version: number): number {
		const dd: DdState = { refCount: 1, hwnd: 0, coopFlags: 0, mode: null, primary: null, ifaces: new Map() };
		return this.ifacePtr(dd, DD_IFACE_BY_VERSION[version]);
	}

	private newClipper(): number {
		return this.ifacePtr({ refCount: 1, hwnd: 0, clipRects: null, ifaces: new Map() }, 'IDirectDrawClipper');
	}

	private async enumerateDrivers(cpu: X86Cpu, cb: number, ctx: number, wide: boolean, ex: boolean): Promise<void> {
		if (cb === 0) return;
		const enc = (s: string) => {
			const p = this.mem.heapAlloc((s.length + 1) * (wide ? 2 : 1), true);
			for (let i = 0; i < s.length; i++) {
				if (wide) this.mem.writeU16(p + i * 2, s.charCodeAt(i));
				else this.mem.writeU8(p + i, s.charCodeAt(i));
			}
			return p;
		};
		const desc = enc('Primary Display Driver');
		const name = enc('display');
		await this.host.callGuestStdcall(cpu, cb, ex ? [0, desc, name, ctx, 0] : [0, desc, name, ctx]);
		this.mem.heapFree(desc);
		this.mem.heapFree(name);
	}

	private dispatchExport(cpu: X86Cpu, fn: string): Promise<void> | void {
		const h = this.host;
		switch (fn) {
			case 'DirectDrawCreate': {
				const pp = h.readArg(cpu, 1);
				if (pp === 0) return h.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				this.mem.writeU32(pp, this.createDirectDraw(1));
				return h.returnStdcall(cpu, DD_OK, 3);
			}
			case 'DirectDrawCreateEx': {
				const pp = h.readArg(cpu, 1);
				const riid = h.readArg(cpu, 2);
				if (pp === 0) return h.returnStdcall(cpu, DDERR_INVALIDPARAMS, 4);
				const want = riid !== 0 ? IID_TO_IFACE[this.readGuid(riid)] : 'IDirectDraw7';
				if (want !== 'IDirectDraw7') {
					this.mem.writeU32(pp, 0);
					return h.returnStdcall(cpu, DDERR_INVALIDPARAMS, 4);
				}
				this.mem.writeU32(pp, this.createDirectDraw(7));
				return h.returnStdcall(cpu, DD_OK, 4);
			}
			case 'DirectDrawCreateClipper': {
				const pp = h.readArg(cpu, 1);
				if (pp === 0) return h.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				this.mem.writeU32(pp, this.newClipper());
				return h.returnStdcall(cpu, DD_OK, 3);
			}
			case 'DirectDrawEnumerateA':
			case 'DirectDrawEnumerateW':
				return this.enumerateDrivers(cpu, h.readArg(cpu, 0), h.readArg(cpu, 1), fn.endsWith('W'), false).then(() =>
					h.returnStdcall(cpu, DD_OK, 2),
				);
			case 'DirectDrawEnumerateExA':
			case 'DirectDrawEnumerateExW':
				return this.enumerateDrivers(cpu, h.readArg(cpu, 0), h.readArg(cpu, 1), fn.endsWith('W'), true).then(() =>
					h.returnStdcall(cpu, DD_OK, 3),
				);
			default:
				return h.returnStdcall(cpu, DDERR_UNSUPPORTED, 0);
		}
	}

	private createSurfaces(dd: DdState, version: number, lpDesc: number): { ptr: number; err: number } {
		const m = this.mem;
		const flags = m.readU32(lpDesc + 4);
		let caps = (flags & DDSD_CAPS) !== 0 ? m.readU32(lpDesc + 104) : DDSCAPS_OFFSCREENPLAIN;
		const mode = this.currentMode(dd);
		const isPrimary = (caps & DDSCAPS_PRIMARYSURFACE) !== 0;
		let width = (flags & DDSD_WIDTH) !== 0 ? m.readU32(lpDesc + 12) : 0;
		let height = (flags & DDSD_HEIGHT) !== 0 ? m.readU32(lpDesc + 8) : 0;
		if (isPrimary) {
			width = mode.width;
			height = mode.height;
		}
		if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return { ptr: 0, err: DDERR_INVALIDPARAMS };
		const displayPf = ddPixelFormatForBpp(mode.bpp);
		const pf = !isPrimary && (flags & DDSD_PIXELFORMAT) !== 0 ? this.readPixelFormat(lpDesc + 72, displayPf) : displayPf;
		if ((caps & (DDSCAPS_SYSTEMMEMORY | DDSCAPS_VIDEOMEMORY)) === 0) caps |= DDSCAPS_VIDEOMEMORY | DDSCAPS_LOCALVIDMEM;
		if (isPrimary) caps |= DDSCAPS_VISIBLE | ((caps & DDSCAPS_FLIP) !== 0 ? DDSCAPS_FRONTBUFFER : 0);
		const s = this.newSurface(dd, width, height, pf, caps);
		s.isPrimary = isPrimary;
		if ((flags & DDSD_CKSRCBLT) !== 0) s.srcKey = { lo: m.readU32(lpDesc + 64), hi: m.readU32(lpDesc + 68) };
		if ((flags & DDSD_CKDESTBLT) !== 0) s.destKey = { lo: m.readU32(lpDesc + 48), hi: m.readU32(lpDesc + 52) };
		if (isPrimary) {
			dd.primary = s;
			const backCount = (flags & DDSD_BACKBUFFERCOUNT) !== 0 && (caps & DDSCAPS_FLIP) !== 0 ? Math.min(3, m.readU32(lpDesc + 20)) : 0;
			for (let i = 0; i < backCount; i++) {
				const backCaps = (caps & ~(DDSCAPS_PRIMARYSURFACE | DDSCAPS_FRONTBUFFER | DDSCAPS_VISIBLE)) | (i === 0 ? DDSCAPS_BACKBUFFER : 0) | DDSCAPS_FLIP | DDSCAPS_COMPLEX;
				s.attached.push(this.newSurface(dd, width, height, pf, backCaps));
			}
		}
		return { ptr: this.ifacePtr(s, DDS_IFACE_BY_VERSION[version >= 7 ? 7 : version >= 4 ? 4 : 1]), err: DD_OK };
	}

	private async enumModes(cpu: X86Cpu, dd: DdState, version: number, filter: number, ctx: number, cb: number): Promise<void> {
		if (cb === 0) return;
		const m = this.mem;
		const size = version >= 4 ? 124 : 108;
		const desc = m.heapAlloc(size, true);
		const fFlags = filter !== 0 ? m.readU32(filter + 4) : 0;
		const fW = (fFlags & DDSD_WIDTH) !== 0 ? m.readU32(filter + 12) : 0;
		const fH = (fFlags & DDSD_HEIGHT) !== 0 ? m.readU32(filter + 8) : 0;
		const fBpp = (fFlags & DDSD_PIXELFORMAT) !== 0 ? m.readU32(filter + 72 + 12) : 0;
		const desktop = this.host.desktopMode();
		outer: for (const bpp of [8, 16, 24, 32]) {
			for (const [w, h] of DISPLAY_MODES) {
				if ((fW && fW !== w) || (fH && fH !== h) || (fBpp && fBpp !== bpp)) continue;
				if (w > Math.max(desktop.width, 640) || h > Math.max(desktop.height, 480)) continue;
				for (let i = 0; i < size; i += 4) m.writeU32(desc + i, 0);
				m.writeU32(desc, size);
				m.writeU32(desc + 4, DDSD_HEIGHT | DDSD_WIDTH | DDSD_PITCH | DDSD_PIXELFORMAT | DDSD_REFRESHRATE);
				m.writeU32(desc + 8, h);
				m.writeU32(desc + 12, w);
				m.writeU32(desc + 16, ((w * bpp + 31) >>> 5) << 2);
				m.writeU32(desc + 24, 60);
				this.writePixelFormat(desc + 72, ddPixelFormatForBpp(bpp));
				const r = await this.host.callGuestStdcall(cpu, cb, [desc, ctx]);
				if (r === 0) break outer;
			}
		}
		m.heapFree(desc);
	}

	private ddMethod(cpu: X86Cpu, dd: DdState, version: number, method: string, argc: number): Promise<void> | void {
		const h = this.host;
		const m = this.mem;
		const arg = (i: number) => h.readArg(cpu, i);
		const ret = (v: number) => h.returnStdcall(cpu, v, argc);
		switch (method) {
			case 'SetCooperativeLevel':
				dd.hwnd = arg(1);
				dd.coopFlags = arg(2);
				return ret(DD_OK);
			case 'SetDisplayMode': {
				const w = arg(1);
				const hgt = arg(2);
				const bpp = arg(3);
				if (w === 0 || hgt === 0 || ![8, 15, 16, 24, 32].includes(bpp)) return ret(DDERR_INVALIDPARAMS);
				dd.mode = { width: w, height: hgt, bpp: bpp === 15 ? 16 : bpp };
				if (this.exclusive(dd) && dd.hwnd !== 0) h.resizeWindowClient(dd.hwnd, w, hgt, true);
				return ret(DD_OK);
			}
			case 'RestoreDisplayMode':
				dd.mode = null;
				return ret(DD_OK);
			case 'GetDisplayMode': {
				const p = arg(1);
				if (p === 0) return ret(DDERR_INVALIDPARAMS);
				const mode = this.currentMode(dd);
				const size = m.readU32(p) || 108;
				for (let i = 4; i < Math.min(size, 124); i += 4) m.writeU32(p + i, 0);
				m.writeU32(p + 4, DDSD_HEIGHT | DDSD_WIDTH | DDSD_PITCH | DDSD_PIXELFORMAT | DDSD_REFRESHRATE);
				m.writeU32(p + 8, mode.height);
				m.writeU32(p + 12, mode.width);
				m.writeU32(p + 16, ((mode.width * mode.bpp + 31) >>> 5) << 2);
				m.writeU32(p + 24, 60);
				this.writePixelFormat(p + 72, ddPixelFormatForBpp(mode.bpp));
				return ret(DD_OK);
			}
			case 'CreateSurface': {
				const lpDesc = arg(1);
				const pp = arg(2);
				if (lpDesc === 0 || pp === 0) return ret(DDERR_INVALIDPARAMS);
				const r = this.createSurfaces(dd, version, lpDesc);
				m.writeU32(pp, r.ptr);
				return ret(r.err);
			}
			case 'CreateClipper': {
				const pp = arg(2);
				if (pp === 0) return ret(DDERR_INVALIDPARAMS);
				m.writeU32(pp, this.newClipper());
				return ret(DD_OK);
			}
			case 'CreatePalette': {
				const flags = arg(1);
				const lpEntries = arg(2);
				const pp = arg(3);
				if (pp === 0) return ret(DDERR_INVALIDPARAMS);
				const count = (flags & 0x1) !== 0 ? 2 : (flags & 0x2) !== 0 ? 4 : (flags & 0x4) !== 0 ? 256 : (flags & 0x100) !== 0 ? 2 : 256;
				const pal: DdPalette = { refCount: 1, ifaces: new Map(), caps: flags, entries: new Uint32Array(256), users: new Set() };
				if (lpEntries !== 0) for (let i = 0; i < count; i++) pal.entries[i] = m.readU32(lpEntries + i * 4) & 0xff_ffff;
				m.writeU32(pp, this.ifacePtr(pal, 'IDirectDrawPalette'));
				return ret(DD_OK);
			}
			case 'DuplicateSurface': {
				const src = this.ifaces.get(arg(1));
				const pp = arg(2);
				if (!src || src.kind !== 'dds' || pp === 0) return ret(DDERR_INVALIDPARAMS);
				const s = src.target as DdSurface;
				const copy = this.newSurface(dd, s.width, s.height, s.pf, s.caps & ~(DDSCAPS_PRIMARYSURFACE | DDSCAPS_FRONTBUFFER | DDSCAPS_VISIBLE));
				m.u8.copyWithin(copy.pixelAddr, s.pixelAddr, s.pixelAddr + s.pitch * s.height);
				copy.srcKey = s.srcKey;
				m.writeU32(pp, this.ifacePtr(copy, DDS_IFACE_BY_VERSION[src.version]));
				return ret(DD_OK);
			}
			case 'EnumDisplayModes':
				return this.enumModes(cpu, dd, version, arg(2), arg(3), arg(4)).then(() => ret(DD_OK));
			case 'GetCaps': {
				for (const p of [arg(1), arg(2)]) {
					if (p === 0) continue;
					const size = Math.min(m.readU32(p) || 316, 380);
					for (let i = 4; i < size; i += 4) m.writeU32(p + i, 0);
					// DDCAPS_BLT | BLTCOLORFILL | BLTSTRETCH | COLORKEY | PALETTE | CANBLTSYSMEM
					m.writeU32(p + 4, 0x40 | 0x0400_0000 | 0x200 | 0x40_0000 | 0x0200_0000 | 0x8000_0000);
					m.writeU32(p + 12, 0x200 | 0x2); // DDCKEYCAPS_SRCBLT | DESTBLT
					m.writeU32(p + 16, 0x2_0000 | 0x20_0000 | 0x2 | 0x4); // stretch x/y, mirror
					m.writeU32(p + 24, 0x4 | 0x40); // DDPCAPS_8BIT | ALLOW256
					m.writeU32(p + 60, 64 << 20);
					m.writeU32(p + 64, 60 << 20);
					m.writeU32(p + 132, DDSCAPS_PRIMARYSURFACE | DDSCAPS_OFFSCREENPLAIN | DDSCAPS_FLIP | DDSCAPS_PALETTE | DDSCAPS_SYSTEMMEMORY | DDSCAPS_VIDEOMEMORY);
				}
				return ret(DD_OK);
			}
			case 'GetAvailableVidMem': {
				if (arg(2) !== 0) m.writeU32(arg(2), 64 << 20);
				if (arg(3) !== 0) m.writeU32(arg(3), 60 << 20);
				return ret(DD_OK);
			}
			case 'GetFourCCCodes':
				if (arg(1) !== 0) m.writeU32(arg(1), 0);
				return ret(DD_OK);
			case 'GetGDISurface': {
				if (arg(1) === 0) return ret(DDERR_INVALIDPARAMS);
				const p = dd.primary;
				m.writeU32(arg(1), p ? this.ifacePtr(p, DDS_IFACE_BY_VERSION[version >= 7 ? 7 : version >= 4 ? 4 : 1]) : 0);
				if (p) p.refCount++;
				return ret(p ? DD_OK : DDERR_NOTFOUND);
			}
			case 'GetMonitorFrequency':
				if (arg(1) !== 0) m.writeU32(arg(1), 60);
				return ret(DD_OK);
			case 'GetScanLine': {
				const mode = this.currentMode(dd);
				if (arg(1) !== 0) m.writeU32(arg(1), Math.floor(((performance.now() % 16.667) / 16.667) * mode.height));
				return ret(DD_OK);
			}
			case 'GetVerticalBlankStatus':
				this.vblankToggle = !this.vblankToggle;
				if (arg(1) !== 0) m.writeU32(arg(1), this.vblankToggle ? 1 : 0);
				return ret(DD_OK);
			case 'GetDeviceIdentifier': {
				const p = arg(1);
				if (p === 0) return ret(DDERR_INVALIDPARAMS);
				for (let i = 0; i < 1072; i += 4) m.writeU32(p + i, 0);
				const name = 'display';
				for (let i = 0; i < name.length; i++) m.writeU8(p + i, name.charCodeAt(i));
				return ret(DD_OK);
			}
			case 'GetSurfaceFromDC': {
				const hdc = arg(1);
				for (const rec of this.ifaces.values()) {
					if (rec.kind === 'dds' && (rec.target as DdSurface).dcHandle === hdc) {
						const s = rec.target as DdSurface;
						s.refCount++;
						if (arg(2) !== 0) m.writeU32(arg(2), this.ifacePtr(s, DDS_IFACE_BY_VERSION[version >= 7 ? 7 : 4]));
						return ret(DD_OK);
					}
				}
				return ret(DDERR_NOTFOUND);
			}
			case 'EvaluateMode':
			case 'StartModeTest':
				return ret(DDERR_UNSUPPORTED);
			case 'EnumSurfaces':
			case 'Compact':
			case 'FlipToGDISurface':
			case 'Initialize':
			case 'WaitForVerticalBlank':
			case 'RestoreAllSurfaces':
			case 'TestCooperativeLevel':
			default:
				return ret(DD_OK);
		}
	}

	private surfaceIface(s: DdSurface, version: number): number {
		return this.ifacePtr(s, DDS_IFACE_BY_VERSION[version]);
	}

	private surfaceMethod(cpu: X86Cpu, s: DdSurface, version: number, method: string, argc: number): Promise<void> | void {
		const h = this.host;
		const m = this.mem;
		const arg = (i: number) => h.readArg(cpu, i);
		const ret = (v: number) => h.returnStdcall(cpu, v, argc);
		switch (method) {
			case 'Blt': {
				const lpDst = arg(1);
				const srcRec = this.ifaces.get(arg(2));
				const lpSrc = arg(3);
				const flags = arg(4);
				const fx = arg(5);
				const dRect = lpDst !== 0 ? this.readRect(lpDst) : this.fullRect(s);
				const clip = s.clipper ? this.clipRectFor(s) : this.fullRect(s);
				let changed: DdRect | null = null;
				if ((flags & DDBLT_COLORFILL) !== 0) {
					if (fx === 0) return ret(DDERR_INVALIDPARAMS);
					const c = intersect(dRect, clip);
					changed = c ? ddFill(m, this.blitView(s), c, m.readU32(fx + 80)) : null;
				} else if ((flags & DDBLT_ROP) !== 0 && fx !== 0 && (m.readU32(fx + 8) === 0x42 || m.readU32(fx + 8) === 0xff_0062)) {
					const c = intersect(dRect, clip);
					const white = new DdPixelCodec(s.pf, this.paletteOf(s)).fromRgb(0xff_ffff);
					changed = c ? ddFill(m, this.blitView(s), c, m.readU32(fx + 8) === 0x42 ? 0 : white) : null;
				} else if (srcRec && srcRec.kind === 'dds') {
					const src = srcRec.target as DdSurface;
					const sRect = lpSrc !== 0 ? this.readRect(lpSrc) : this.fullRect(src);
					const ddfx = (flags & DDBLT_DDFX) !== 0 && fx !== 0 ? m.readU32(fx + 4) : 0;
					changed = ddBlit(m, this.blitView(s), dRect, this.blitView(src), sRect, clip, {
						srcKey:
							(flags & DDBLT_KEYSRCOVERRIDE) !== 0 && fx !== 0
								? { lo: m.readU32(fx + 92), hi: m.readU32(fx + 96) }
								: (flags & DDBLT_KEYSRC) !== 0
									? src.srcKey
									: null,
						destKey:
							(flags & DDBLT_KEYDESTOVERRIDE) !== 0 && fx !== 0
								? { lo: m.readU32(fx + 84), hi: m.readU32(fx + 88) }
								: (flags & DDBLT_KEYDEST) !== 0
									? s.destKey
									: null,
						mirrorX: (ddfx & DDBLTFX_MIRRORLEFTRIGHT) !== 0,
						mirrorY: (ddfx & DDBLTFX_MIRRORUPDOWN) !== 0,
					});
				}
				this.touch(s, changed);
				return ret(DD_OK);
			}
			case 'BltFast': {
				const x = arg(1) | 0;
				const y = arg(2) | 0;
				const srcRec = this.ifaces.get(arg(3));
				const lpSrc = arg(4);
				const trans = arg(5);
				if (!srcRec || srcRec.kind !== 'dds') return ret(DDERR_INVALIDPARAMS);
				const src = srcRec.target as DdSurface;
				const sRect = lpSrc !== 0 ? this.readRect(lpSrc) : this.fullRect(src);
				const dRect = { left: x, top: y, right: x + (sRect.right - sRect.left), bottom: y + (sRect.bottom - sRect.top) };
				const changed = ddBlit(m, this.blitView(s), dRect, this.blitView(src), sRect, this.fullRect(s), {
					srcKey: (trans & DDBLTFAST_SRCCOLORKEY) !== 0 ? src.srcKey : null,
					destKey: (trans & DDBLTFAST_DESTCOLORKEY) !== 0 ? s.destKey : null,
				});
				this.touch(s, changed);
				return ret(DD_OK);
			}
			case 'BltBatch':
				return ret(DDERR_UNSUPPORTED);
			case 'Flip': {
				const chain = [s, ...s.attached];
				if (chain.length > 1) {
					// the front buffer takes the first back buffer's pixels and the rest rotate
					const addrs = chain.map((c) => [c.pixelAddr, c.rawAlloc] as const);
					for (let i = 0; i < chain.length; i++) {
						const next = addrs[(i + 1) % chain.length];
						chain[i].pixelAddr = next[0];
						chain[i].rawAlloc = next[1];
					}
				}
				this.touch(s, this.fullRect(s));
				return ret(DD_OK);
			}
			case 'GetAttachedSurface': {
				const pp = arg(2);
				if (pp === 0) return ret(DDERR_INVALIDPARAMS);
				const want = arg(1) !== 0 ? m.readU32(arg(1)) : 0;
				const hit = s.attached.find((a) => want === 0 || (a.caps & want) === want) ?? s.attached[0];
				if (!hit) {
					m.writeU32(pp, 0);
					return ret(DDERR_NOTFOUND);
				}
				hit.refCount++;
				m.writeU32(pp, this.surfaceIface(hit, version));
				return ret(DD_OK);
			}
			case 'EnumAttachedSurfaces': {
				const ctx = arg(1);
				const cb = arg(2);
				if (cb === 0) return ret(DDERR_INVALIDPARAMS);
				return (async () => {
					const desc = m.heapAlloc(124, true);
					for (const a of s.attached) {
						m.writeU32(desc, version >= 4 ? 124 : 108);
						this.writeSurfaceDesc(desc, a, false);
						a.refCount++;
						if ((await h.callGuestStdcall(cpu, cb, [this.surfaceIface(a, version), desc, ctx])) === 0) break;
					}
					m.heapFree(desc);
					ret(DD_OK);
				})();
			}
			case 'AddAttachedSurface': {
				const other = this.ifaces.get(arg(1));
				if (!other || other.kind !== 'dds') return ret(DDERR_INVALIDPARAMS);
				const o = other.target as DdSurface;
				o.refCount++;
				s.attached.push(o);
				return ret(DD_OK);
			}
			case 'DeleteAttachedSurface': {
				const other = this.ifaces.get(arg(2));
				const o = other?.target as DdSurface | undefined;
				const i = o ? s.attached.indexOf(o) : -1;
				if (i < 0) return ret(DDERR_NOTFOUND);
				s.attached.splice(i, 1);
				this.releaseSurface(o!);
				return ret(DD_OK);
			}
			case 'Lock': {
				const lpRect = arg(1);
				const lpDesc = arg(2);
				if (lpDesc === 0) return ret(DDERR_INVALIDPARAMS);
				const r = lpRect !== 0 ? this.readRect(lpRect) : this.fullRect(s);
				s.lockRect = r;
				const ptr = s.pixelAddr + Math.max(0, r.top) * s.pitch + Math.max(0, r.left) * (s.pf.bpp >>> 3);
				this.writeSurfaceDesc(lpDesc, s, true, ptr);
				return ret(DD_OK);
			}
			case 'Unlock': {
				const r = s.lockRect;
				s.lockRect = null;
				this.touch(s, r ?? this.fullRect(s));
				return ret(r ? DD_OK : DDERR_NOTLOCKED);
			}
			case 'GetDC': {
				const p = arg(1);
				if (p === 0) return ret(DDERR_INVALIDPARAMS);
				m.writeU32(p, this.beginDc(s));
				return ret(DD_OK);
			}
			case 'ReleaseDC': {
				if (s.dcHandle !== 0) this.endDc(s);
				this.touch(s, this.fullRect(s));
				return ret(DD_OK);
			}
			case 'GetSurfaceDesc': {
				const p = arg(1);
				if (p === 0) return ret(DDERR_INVALIDPARAMS);
				this.writeSurfaceDesc(p, s, false);
				return ret(DD_OK);
			}
			case 'GetPixelFormat': {
				if (arg(1) === 0) return ret(DDERR_INVALIDPARAMS);
				this.writePixelFormat(arg(1), s.pf);
				return ret(DD_OK);
			}
			case 'GetCaps': {
				if (arg(1) === 0) return ret(DDERR_INVALIDPARAMS);
				m.writeU32(arg(1), s.caps);
				if (version >= 4) for (let i = 4; i < 16; i += 4) m.writeU32(arg(1) + i, 0);
				return ret(DD_OK);
			}
			case 'SetColorKey': {
				const flags = arg(1);
				const lpKey = arg(2);
				const key = lpKey !== 0 ? { lo: m.readU32(lpKey), hi: m.readU32(lpKey + 4) } : null;
				if ((flags & DDCKEY_SRCBLT) !== 0) s.srcKey = key;
				if ((flags & DDCKEY_DESTBLT) !== 0) s.destKey = key;
				return ret(DD_OK);
			}
			case 'GetColorKey': {
				const flags = arg(1);
				const key = (flags & DDCKEY_SRCBLT) !== 0 ? s.srcKey : (flags & DDCKEY_DESTBLT) !== 0 ? s.destKey : null;
				if (!key) return ret(DDERR_NOCOLORKEY);
				if (arg(2) !== 0) {
					m.writeU32(arg(2), key.lo);
					m.writeU32(arg(2) + 4, key.hi);
				}
				return ret(DD_OK);
			}
			case 'SetClipper': {
				const rec = this.ifaces.get(arg(1));
				s.clipper = rec && rec.kind === 'clipper' ? (rec.target as DdClipper) : null;
				return ret(DD_OK);
			}
			case 'GetClipper': {
				if (!s.clipper) return ret(DDERR_NOCLIPPERATTACHED);
				s.clipper.refCount++;
				if (arg(1) !== 0) m.writeU32(arg(1), this.ifacePtr(s.clipper, 'IDirectDrawClipper'));
				return ret(DD_OK);
			}
			case 'SetPalette': {
				const rec = this.ifaces.get(arg(1));
				if (s.palette) s.palette.users.delete(s);
				s.palette = rec && rec.kind === 'palette' ? (rec.target as DdPalette) : null;
				s.palette?.users.add(s);
				if (s.isPrimary) this.present(s, this.fullRect(s));
				return ret(DD_OK);
			}
			case 'GetPalette': {
				if (!s.palette) return ret(DDERR_NOPALETTEATTACHED);
				s.palette.refCount++;
				if (arg(1) !== 0) m.writeU32(arg(1), this.ifacePtr(s.palette, 'IDirectDrawPalette'));
				return ret(DD_OK);
			}
			case 'GetDDInterface': {
				if (arg(1) === 0) return ret(DDERR_INVALIDPARAMS);
				s.dd.refCount++;
				m.writeU32(arg(1), this.ifacePtr(s.dd, DD_IFACE_BY_VERSION[version >= 7 ? 7 : version >= 4 ? 4 : 1]));
				return ret(DD_OK);
			}
			case 'GetUniquenessValue':
				if (arg(1) !== 0) m.writeU32(arg(1), s.uniqueness);
				return ret(DD_OK);
			case 'ChangeUniquenessValue':
				s.uniqueness = (s.uniqueness + 1) >>> 0 || 1;
				return ret(DD_OK);
			case 'GetPrivateData':
				return ret(DDERR_NOTFOUND);
			case 'GetPriority':
			case 'GetLOD':
				if (arg(1) !== 0) m.writeU32(arg(1), 0);
				return ret(DD_OK);
			case 'GetOverlayPosition':
			case 'SetOverlayPosition':
			case 'UpdateOverlay':
			case 'UpdateOverlayDisplay':
			case 'UpdateOverlayZOrder':
			case 'EnumOverlayZOrders':
			case 'AddOverlayDirtyRect':
				return ret(DDERR_UNSUPPORTED);
			case 'IsLost':
			case 'Restore':
			case 'GetBltStatus':
			case 'GetFlipStatus':
			case 'Initialize':
			case 'PageLock':
			case 'PageUnlock':
			case 'SetSurfaceDesc':
			case 'SetPrivateData':
			case 'FreePrivateData':
			case 'SetPriority':
			case 'SetLOD':
			default:
				return ret(DD_OK);
		}
	}

	private clipperMethod(cpu: X86Cpu, c: DdClipper, method: string): number {
		const m = this.mem;
		const arg = (i: number) => this.host.readArg(cpu, i);
		switch (method) {
			case 'SetHWnd':
				c.hwnd = arg(2);
				return DD_OK;
			case 'GetHWnd':
				if (arg(1) !== 0) m.writeU32(arg(1), c.hwnd);
				return DD_OK;
			case 'SetClipList': {
				const rgn = arg(1);
				if (rgn === 0) {
					c.clipRects = null;
					return DD_OK;
				}
				const n = m.readU32(rgn + 8);
				c.clipRects = [];
				for (let i = 0; i < Math.min(n, 4096); i++) c.clipRects.push(this.readRect(rgn + 32 + i * 16));
				return DD_OK;
			}
			case 'GetClipList': {
				let rects = c.clipRects;
				if (!rects && c.hwnd !== 0) {
					const t = this.host.windowTarget(c.hwnd);
					rects = t ? [{ left: t.clientX, top: t.clientY, right: t.clientX + t.width, bottom: t.clientY + t.height }] : [];
				}
				if (!rects) return 0x8876_00ce; // DDERR_NOCLIPLIST
				const lpClip = arg(1) !== 0 ? this.readRect(arg(1)) : null;
				const list = lpClip ? rects.map((r) => intersect(r, lpClip)).filter((r): r is DdRect => r !== null) : rects;
				const need = 32 + list.length * 16;
				const pSize = arg(3);
				const rgn = arg(2);
				if (rgn === 0) {
					if (pSize !== 0) m.writeU32(pSize, need);
					return DD_OK;
				}
				if (pSize !== 0 && m.readU32(pSize) < need) {
					m.writeU32(pSize, need);
					return 0x8876_0230; // DDERR_REGIONTOOSMALL
				}
				m.writeU32(rgn, 32);
				m.writeU32(rgn + 4, 1);
				m.writeU32(rgn + 8, list.length);
				m.writeU32(rgn + 12, list.length * 16);
				let b = list[0] ?? { left: 0, top: 0, right: 0, bottom: 0 };
				list.forEach((r, i) => {
					b = { left: Math.min(b.left, r.left), top: Math.min(b.top, r.top), right: Math.max(b.right, r.right), bottom: Math.max(b.bottom, r.bottom) };
					m.writeU32(rgn + 32 + i * 16, r.left >>> 0);
					m.writeU32(rgn + 36 + i * 16, r.top >>> 0);
					m.writeU32(rgn + 40 + i * 16, r.right >>> 0);
					m.writeU32(rgn + 44 + i * 16, r.bottom >>> 0);
				});
				m.writeU32(rgn + 16, b.left >>> 0);
				m.writeU32(rgn + 20, b.top >>> 0);
				m.writeU32(rgn + 24, b.right >>> 0);
				m.writeU32(rgn + 28, b.bottom >>> 0);
				return DD_OK;
			}
			case 'IsClipListChanged':
				if (arg(1) !== 0) m.writeU32(arg(1), 0);
				return DD_OK;
			default:
				return DD_OK;
		}
	}

	private paletteMethod(cpu: X86Cpu, p: DdPalette, method: string): number {
		const m = this.mem;
		const arg = (i: number) => this.host.readArg(cpu, i);
		switch (method) {
			case 'GetCaps':
				if (arg(1) !== 0) m.writeU32(arg(1), p.caps);
				return DD_OK;
			case 'GetEntries': {
				const base = arg(2);
				const n = arg(3);
				const out = arg(4);
				if (out === 0 || base + n > 256) return DDERR_INVALIDPARAMS;
				for (let i = 0; i < n; i++) m.writeU32(out + i * 4, p.entries[base + i]);
				return DD_OK;
			}
			case 'SetEntries': {
				const base = arg(2);
				const n = arg(3);
				const src = arg(4);
				if (src === 0 || base + n > 256) return DDERR_INVALIDPARAMS;
				for (let i = 0; i < n; i++) p.entries[base + i] = m.readU32(src + i * 4) & 0xff_ffff;
				// palette animation recolours everything on screen at once
				for (const s of p.users) if (s.isPrimary) this.present(s, this.fullRect(s));
				return DD_OK;
			}
			default:
				return DD_OK;
		}
	}
}

export const DIRECTDRAW_EXPORT_ARGS: Readonly<Record<string, number>> = {
	DirectDrawCreate: 3,
	DirectDrawCreateEx: 4,
	DirectDrawCreateClipper: 3,
	DirectDrawEnumerateA: 2,
	DirectDrawEnumerateW: 2,
	DirectDrawEnumerateExA: 3,
	DirectDrawEnumerateExW: 3,
};

