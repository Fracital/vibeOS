// Complete 32-bit RGBA Software GDI Engine for the x86-32 Win32 HRT subsystem.
// Implements GDI objects (bitmaps, brushes, pens, fonts, palettes, regions),
// device contexts with SaveDC/RestoreDC state stacks, all 256 Win32 ternary ROPs,
// 2D primitives, Win95/Win2k 3D bevels (DrawEdge/DrawFrameControl), DIB decoding,
// and text through the native font engine (src/nt/fontEngine.ts), with a crisp
// 6x12 ASCII bitmap fallback until the era font tables have loaded.

import type { GuestMemory } from './memory';
import {
	wasmGdiBresenhamLine,
	wasmGdiCombineRectSets,
	wasmGdiEllipse,
	wasmGdiFillPolygon,
	wasmGdiHatchFillRect,
	wasmGdiPolyline,
	wasmGdiRoundRect,
} from './gdiWasm';
import {
	wasmSurfaceComposeOver,
	wasmSurfaceDib32ToRgbaBlit,
	wasmSurfaceSrccopyOpaque,
} from './surfaceWasm';
import {
	HOT_DIB_FLAG_BITFIELDS,
	HOT_DIB_FLAG_PRESERVE_ALPHA,
	HOT_DIB_FLAG_TOP_DOWN,
	HOT_ICON_FLAG_DI_IMAGE,
	HOT_ICON_FLAG_DI_MASK,
	HOT_ICON_FLAG_EXPLICIT_ALPHA,
	HOT_RLE_FLAG_IS_RLE4,
	HOT_RLE_FLAG_TOP_DOWN,
	hotDibDecodeRgba,
	hotDibDecodeRle,
	hotDibDrawIcon,
	hotGdiAlphaBlend,
	hotGdiRop3Blt,
	hotGdiStretchBlt,
	hotGdiTransparentBlt,
} from '../../dos/vibeHot';
import {
	FontContext,
	drawTextRun,
	encodeOutlineTextMetric,
	exportTrueType,
	fontEraForProfile,
	getGlyphOutline as engineGlyphOutline,
	loadFontBundle,
	eraAtLeast,
	type AbcWidth,
	type GlyphOutlineResult,
	type GlyphTransform,
	type LogFontSpec,
	type RealizedFont,
} from '../fontEngine';

// Stock object indices
export const WHITE_BRUSH = 0;
export const LTGRAY_BRUSH = 1;
export const GRAY_BRUSH = 2;
export const DKGRAY_BRUSH = 3;
export const BLACK_BRUSH = 4;
export const NULL_BRUSH = 5;
export const HOLLOW_BRUSH = 5;
export const WHITE_PEN = 6;
export const BLACK_PEN = 7;
export const NULL_PEN = 8;
export const OEM_FIXED_FONT = 10;
export const ANSI_FIXED_FONT = 11;
export const ANSI_VAR_FONT = 12;
export const SYSTEM_FONT = 13;
export const DEVICE_DEFAULT_FONT = 14;
export const DEFAULT_PALETTE = 15;
export const SYSTEM_FIXED_FONT = 16;
export const DEFAULT_GUI_FONT = 17;
export const DC_BRUSH = 18;
export const DC_PEN = 19;

// Standard Win32 ternary ROP codes
export const SRCCOPY = 0x00cc_0020;
export const SRCPAINT = 0x00ee_0086;
export const SRCAND = 0x0088_00c6;
export const SRCINVERT = 0x0066_0046;
export const SRCERASE = 0x0044_0328;
export const NOTSRCCOPY = 0x0033_0008;
export const NOTSRCERASE = 0x0011_00a6;
export const MERGECOPY = 0x00c0_00ca;
export const MERGEPAINT = 0x00bb_0226;
export const PATCOPY = 0x00f0_0021;
export const PATPAINT = 0x00fb_0a09;
export const PATINVERT = 0x005a_0049;
export const DSTINVERT = 0x0055_0009;
export const BLACKNESS = 0x0000_0042;
export const WHITENESS = 0x00ff_0062;

// Background modes
export const TRANSPARENT = 1;
export const OPAQUE = 2;

// Brush / Pen styles
export const BS_SOLID = 0;
export const BS_NULL = 1;
export const BS_HATCHED = 2;
export const BS_PATTERN = 3;

// Hatch brush styles
export const HS_HORIZONTAL = 0;
export const HS_VERTICAL = 1;
export const HS_FDIAGONAL = 2;
export const HS_BDIAGONAL = 3;
export const HS_CROSS = 4;
export const HS_DIAGCROSS = 5;

// Flood fill modes
export const FLOODFILLBORDER = 0;
export const FLOODFILLSURFACE = 1;

// Gradient fill modes
export const GRADIENT_FILL_RECT_H = 0;
export const GRADIENT_FILL_RECT_V = 1;
export const GRADIENT_FILL_TRIANGLE = 2;

// Region combine modes & complexity constants
export const RGN_AND = 1;
export const RGN_OR = 2;
export const RGN_XOR = 3;
export const RGN_DIFF = 4;
export const RGN_COPY = 5;

export const RGN_ERROR = 0;
export const NULLREGION = 1;
export const SIMPLEREGION = 2;
export const COMPLEXREGION = 3;

export const PS_SOLID = 0;
export const PS_DASH = 1;
export const PS_DOT = 2;
export const PS_NULL = 5;

// DrawText flags
export const DT_TOP = 0x0000;
export const DT_LEFT = 0x0000;
export const DT_CENTER = 0x0001;
export const DT_RIGHT = 0x0002;
export const DT_VCENTER = 0x0004;
export const DT_BOTTOM = 0x0008;
export const DT_WORDBREAK = 0x0010;
export const DT_SINGLELINE = 0x0020;
export const DT_NOCLIP = 0x0100;
export const DT_CALCRECT = 0x0400;
export const DT_NOPREFIX = 0x0800;
export const DT_EXPANDTABS = 0x0040;
export const DT_PATH_ELLIPSIS = 0x4000;
export const DT_END_ELLIPSIS = 0x8000;
export const DT_WORD_ELLIPSIS = 0x0004_0000;
export const ETO_GLYPH_INDEX = 0x0010;

// DrawEdge flags
export const BDR_RAISEDOUTER = 0x0001;
export const BDR_SUNKENOUTER = 0x0002;
export const BDR_RAISEDINNER = 0x0004;
export const BDR_SUNKENINNER = 0x0008;
export const EDGE_RAISED = BDR_RAISEDOUTER | BDR_RAISEDINNER;
export const EDGE_SUNKEN = BDR_SUNKENOUTER | BDR_SUNKENINNER;
export const EDGE_ETCHED = BDR_SUNKENOUTER | BDR_RAISEDINNER;
export const EDGE_BUMP = BDR_RAISEDOUTER | BDR_SUNKENINNER;

export const BF_LEFT = 0x0001;
export const BF_TOP = 0x0002;
export const BF_RIGHT = 0x0004;
export const BF_BOTTOM = 0x0008;
export const BF_RECT = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
export const BF_MIDDLE = 0x0800;
export const BF_SOFT = 0x1000;
export const BF_ADJUST = 0x2000;
export const BF_FLAT = 0x4000;
export const BF_MONO = 0x8000;

// DrawFrameControl types & states
export const DFC_CAPTION = 1;
export const DFC_MENU = 2;
export const DFC_SCROLL = 3;
export const DFC_BUTTON = 4;

export const DFCS_CAPTIONCLOSE = 0x0000;
export const DFCS_CAPTIONMIN = 0x0001;
export const DFCS_CAPTIONMAX = 0x0002;
export const DFCS_CAPTIONRESTORE = 0x0003;
export const DFCS_CAPTIONHELP = 0x0004;

export const DFCS_SCROLLUP = 0x0000;
export const DFCS_SCROLLDOWN = 0x0001;
export const DFCS_SCROLLLEFT = 0x0002;
export const DFCS_SCROLLRIGHT = 0x0003;

export const DFCS_BUTTONCHECK = 0x0000;
export const DFCS_BUTTONRADIO = 0x0004;
export const DFCS_BUTTONPUSH = 0x0010;

export const DFCS_INACTIVE = 0x0100;
export const DFCS_PUSHED = 0x0200;
export const DFCS_CHECKED = 0x0400;
export const DFCS_FLAT = 0x4000;

// Text alignment flags
export const TA_NOUPDATECP = 0;
export const TA_UPDATECP = 1;
export const TA_LEFT = 0;
export const TA_RIGHT = 2;
export const TA_CENTER = 6;
export const TA_TOP = 0;
export const TA_BOTTOM = 8;
export const TA_BASELINE = 24;

// Classic Windows 2000 system colors (COLORREF = 0x00BBGGRR)
export const WIN2K_SYS_COLORS: readonly number[] = [
	0x00c0_c0c0, // 0: COLOR_SCROLLBAR
	0x0080_8000, // 1: COLOR_BACKGROUND (teal desktop)
	0x0080_0000, // 2: COLOR_ACTIVECAPTION (navy blue)
	0x0080_8080, // 3: COLOR_INACTIVECAPTION
	0x00c8_d0d4, // 4: COLOR_MENU
	0x00ff_ffff, // 5: COLOR_WINDOW
	0x0000_0000, // 6: COLOR_WINDOWFRAME
	0x0000_0000, // 7: COLOR_MENUTEXT
	0x0000_0000, // 8: COLOR_WINDOWTEXT
	0x00ff_ffff, // 9: COLOR_CAPTIONTEXT
	0x00c8_d0d4, // 10: COLOR_ACTIVEBORDER
	0x00c8_d0d4, // 11: COLOR_INACTIVEBORDER
	0x0080_8080, // 12: COLOR_APPWORKSPACE
	0x0080_0000, // 13: COLOR_HIGHLIGHT
	0x00ff_ffff, // 14: COLOR_HIGHLIGHTTEXT
	0x00c8_d0d4, // 15: COLOR_BTNFACE / COLOR_3DFACE
	0x0080_8080, // 16: COLOR_BTNSHADOW / COLOR_3DSHADOW
	0x0080_8080, // 17: COLOR_GRAYTEXT
	0x0000_0000, // 18: COLOR_BTNTEXT
	0x00c8_d0d4, // 19: COLOR_INACTIVECAPTIONTEXT
	0x00ff_ffff, // 20: COLOR_BTNHIGHLIGHT / COLOR_3DHILIGHT
	0x0000_0000, // 21: COLOR_3DDKSHADOW
	0x00df_dfdf, // 22: COLOR_3DLIGHT
	0x0000_0000, // 23: COLOR_INFOTEXT
	0x00e1_ffff, // 24: COLOR_INFOBK
	0x00c8_d0d4, // 25: unused
	0x00ff_0000, // 26: COLOR_HOTLIGHT
	0x00d0_8410, // 27: COLOR_GRADIENTACTIVECAPTION
	0x00c0_b4a6, // 28: COLOR_GRADIENTINACTIVECAPTION
	0x0080_0000, // 29: COLOR_MENUHILIGHT
	0x00c8_d0d4, // 30: COLOR_MENUBAR
];

export interface GdiRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface GdiPoint {
	x: number;
	y: number;
}

export interface GdiTriVertex {
	x: number;
	y: number;
	red: number;
	green: number;
	blue: number;
	alpha?: number;
}

export interface GdiGradientRect {
	upperLeft: number;
	lowerRight: number;
}

export interface GdiTextExtentEx {
	fitCount: number;
	dx: number[];
	width: number;
	height: number;
}

export interface GdiSurface {
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
	u32?: Uint32Array;
	dirty: boolean;
}

export interface GdiBitfields {
	rMask: number;
	gMask: number;
	bMask: number;
}

export interface GdiBitmap {
	handle: number;
	kind: 'bitmap';
	surface: GdiSurface;
	bpp: number;
	stock: boolean;
	dibBitsAddr?: number;
	dibPalette?: Uint32Array;
	dibTopDown?: boolean;
	dibBitfields?: GdiBitfields;
}

export interface GdiBrush {
	handle: number;
	kind: 'brush';
	colorRef: number; // 0x00BBGGRR, or -1 for hollow/null
	style: number;
	hatch: number;
	pattern?: GdiSurface;
	patternMono?: boolean;
	stock: boolean;
}

export interface GdiPen {
	handle: number;
	kind: 'pen';
	colorRef: number; // 0x00BBGGRR, or -1 for null
	style: number;
	width: number;
	stock: boolean;
}

export interface GdiFont {
	handle: number;
	kind: 'font';
	height: number;
	width: number;
	weight: number;
	italic: boolean;
	underline: boolean;
	strikeOut?: boolean;
	faceName: string;
	stock: boolean;
	// raw LOGFONT fields; lfHeight keeps its sign (negative selects the em height)
	lfHeight?: number;
	escapement?: number;
	orientation?: number;
	charSet?: number;
	outPrecision?: number;
	clipPrecision?: number;
	quality?: number;
	pitchAndFamily?: number;
}

export interface GdiLogFontExtra {
	escapement?: number;
	orientation?: number;
	charSet?: number;
	outPrecision?: number;
	clipPrecision?: number;
	quality?: number;
	pitchAndFamily?: number;
}

export interface GdiPalette {
	handle: number;
	kind: 'palette';
	entries: Uint32Array;
	stock: boolean;
}

export interface GdiRegion {
	handle: number;
	kind: 'region';
	rects: GdiRect[];
	stock: boolean;
}

export type GdiObject =
	| GdiBitmap
	| GdiBrush
	| GdiPen
	| GdiFont
	| GdiPalette
	| GdiRegion;

export interface GdiDcSavedState {
	curX: number;
	curY: number;
	textColor: number;
	bkColor: number;
	bkMode: number;
	textAlign: number;
	rop2: number;
	mapMode: number;
	selectedBitmap: number;
	selectedBrush: number;
	selectedPen: number;
	selectedFont: number;
	selectedPalette: number;
	clipRect: GdiRect | null;
	clipRects: GdiRect[] | null;
	viewportOrgX: number;
	viewportOrgY: number;
	windowOrgX: number;
	windowOrgY: number;
}

export interface GdiDc {
	hdc: number;
	hwnd: number;
	isMemoryDc: boolean;
	windowSurface: GdiSurface | null;
	curX: number;
	curY: number;
	textColor: number;
	bkColor: number;
	bkMode: number;
	textAlign: number;
	rop2: number;
	mapMode: number;
	selectedBitmap: number;
	selectedBrush: number;
	selectedPen: number;
	selectedFont: number;
	selectedPalette: number;
	clipRect: GdiRect | null;
	clipRects: GdiRect[] | null;
	viewportOrgX: number;
	viewportOrgY: number;
	windowOrgX: number;
	windowOrgY: number;
	stateStack: GdiDcSavedState[];
}

function getSurfaceU32(surface: GdiSurface): Uint32Array {
	const existing = surface.u32;
	if (existing && existing.buffer === surface.rgba.buffer && existing.byteOffset === surface.rgba.byteOffset) {
		return existing;
	}
	const u32 = new Uint32Array(surface.rgba.buffer, surface.rgba.byteOffset, surface.width * surface.height);
	surface.u32 = u32;
	return u32;
}

function packRgba(r: number, g: number, b: number): number {
	return ((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | 0xff00_0000) >>> 0;
}

function isHatchForeground(hatch: number, x: number, y: number): boolean {
	const mx = x & 7;
	const my = y & 7;
	switch (hatch) {
		case HS_HORIZONTAL:
			return my === 0;
		case HS_VERTICAL:
			return mx === 0;
		case HS_FDIAGONAL:
			return mx === my;
		case HS_BDIAGONAL:
			return ((mx + my) & 7) === 7;
		case HS_CROSS:
			return mx === 0 || my === 0;
		case HS_DIAGCROSS:
			return mx === my || ((mx + my) & 7) === 7;
		default:
			return true;
	}
}

function mergeXIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
	if (intervals.length <= 1) return intervals;
	intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const out: Array<[number, number]> = [intervals[0]];
	for (let i = 1; i < intervals.length; i++) {
		const prev = out[out.length - 1];
		const cur = intervals[i];
		if (cur[0] <= prev[1]) {
			if (cur[1] > prev[1]) prev[1] = cur[1];
		} else {
			out.push([cur[0], cur[1]]);
		}
	}
	return out;
}

function combineIntervalSets(
	a: ReadonlyArray<[number, number]>,
	b: ReadonlyArray<[number, number]>,
	mode: number,
): Array<[number, number]> {
	const xs: number[] = [];
	for (let i = 0; i < a.length; i++) {
		xs.push(a[i][0], a[i][1]);
	}
	for (let i = 0; i < b.length; i++) {
		xs.push(b[i][0], b[i][1]);
	}
	if (xs.length < 2) return [];
	xs.sort((u, v) => u - v);

	const inSet = (set: ReadonlyArray<[number, number]>, mid: number): boolean => {
		for (let i = 0; i < set.length; i++) {
			if (mid >= set[i][0] && mid < set[i][1]) return true;
		}
		return false;
	};

	const out: Array<[number, number]> = [];
	for (let i = 0; i + 1 < xs.length; i++) {
		const x0 = xs[i];
		const x1 = xs[i + 1];
		if (x0 >= x1) continue;
		const mid = (x0 + x1) * 0.5;
		const inA = inSet(a, mid);
		const inB = inSet(b, mid);
		let keep = false;
		if (mode === RGN_AND) keep = inA && inB;
		else if (mode === RGN_OR) keep = inA || inB;
		else if (mode === RGN_XOR) keep = inA !== inB;
		else if (mode === RGN_DIFF) keep = inA && !inB;
		if (keep) {
			if (out.length > 0 && out[out.length - 1][1] === x0) {
				out[out.length - 1][1] = x1;
			} else {
				out.push([x0, x1]);
			}
		}
	}
	return out;
}

function combineRectSets(
	src1: ReadonlyArray<GdiRect>,
	src2: ReadonlyArray<GdiRect>,
	mode: number,
): GdiRect[] {
	const wasmResult = wasmGdiCombineRectSets(src1, src2, mode);
	if (wasmResult !== undefined) return wasmResult;
	if (mode === RGN_COPY) {
		return src1.filter((r) => r.left < r.right && r.top < r.bottom).map((r) => ({ ...r }));
	}
	const ys: number[] = [];
	for (let i = 0; i < src1.length; i++) {
		if (src1[i].left < src1[i].right && src1[i].top < src1[i].bottom) {
			ys.push(src1[i].top, src1[i].bottom);
		}
	}
	for (let i = 0; i < src2.length; i++) {
		if (src2[i].left < src2[i].right && src2[i].top < src2[i].bottom) {
			ys.push(src2[i].top, src2[i].bottom);
		}
	}
	if (ys.length < 2) return [];
	ys.sort((u, v) => u - v);

	const uniqueYs: number[] = [ys[0]];
	for (let i = 1; i < ys.length; i++) {
		if (ys[i] !== uniqueYs[uniqueYs.length - 1]) uniqueYs.push(ys[i]);
	}

	interface YBand {
		top: number;
		bottom: number;
		spans: Array<[number, number]>;
	}
	const bands: YBand[] = [];
	for (let i = 0; i + 1 < uniqueYs.length; i++) {
		const y0 = uniqueYs[i];
		const y1 = uniqueYs[i + 1];
		if (y0 >= y1) continue;
		const aIntervals: Array<[number, number]> = [];
		for (let j = 0; j < src1.length; j++) {
			const r = src1[j];
			if (r.left < r.right && r.top <= y0 && r.bottom >= y1) {
				aIntervals.push([r.left, r.right]);
			}
		}
		const bIntervals: Array<[number, number]> = [];
		for (let j = 0; j < src2.length; j++) {
			const r = src2[j];
			if (r.left < r.right && r.top <= y0 && r.bottom >= y1) {
				bIntervals.push([r.left, r.right]);
			}
		}
		const spans = combineIntervalSets(mergeXIntervals(aIntervals), mergeXIntervals(bIntervals), mode);
		if (spans.length === 0) continue;

		// Coalesce vertically adjacent bands that share identical X spans
		const prev = bands.length > 0 ? bands[bands.length - 1] : null;
		if (prev && prev.bottom === y0 && prev.spans.length === spans.length) {
			let same = true;
			for (let k = 0; k < spans.length; k++) {
				if (prev.spans[k][0] !== spans[k][0] || prev.spans[k][1] !== spans[k][1]) {
					same = false;
					break;
				}
			}
			if (same) {
				prev.bottom = y1;
				continue;
			}
		}
		bands.push({ top: y0, bottom: y1, spans });
	}

	const result: GdiRect[] = [];
	for (let i = 0; i < bands.length; i++) {
		const band = bands[i];
		for (let j = 0; j < band.spans.length; j++) {
			result.push({
				left: band.spans[j][0],
				top: band.top,
				right: band.spans[j][1],
				bottom: band.bottom,
			});
		}
	}
	return result;
}

function getRegionComplexity(rects: ReadonlyArray<GdiRect>): number {
	if (rects.length === 0) return NULLREGION;
	if (rects.length === 1) return SIMPLEREGION;
	return COMPLEXREGION;
}

function getRectsBoundingBox(rects: ReadonlyArray<GdiRect>): GdiRect {
	if (rects.length === 0) return { left: 0, top: 0, right: 0, bottom: 0 };
	let left = rects[0].left;
	let top = rects[0].top;
	let right = rects[0].right;
	let bottom = rects[0].bottom;
	for (let i = 1; i < rects.length; i++) {
		if (rects[i].left < left) left = rects[i].left;
		if (rects[i].top < top) top = rects[i].top;
		if (rects[i].right > right) right = rects[i].right;
		if (rects[i].bottom > bottom) bottom = rects[i].bottom;
	}
	return { left, top, right, bottom };
}

export function createSurface(width: number, height: number, fillColorRef = 0x00ff_ffff): GdiSurface {
	const w = Math.min(4096, Math.max(1, width | 0));
	const h = Math.min(4096, Math.max(1, height | 0));
	const rgba = new Uint8ClampedArray(w * h * 4);
	const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, w * h);
	u32.fill(((fillColorRef & 0x00ff_ffff) | 0xff00_0000) >>> 0);
	return { width: w, height: h, rgba, u32, dirty: true };
}

export function colorRefToRgb(colorRef: number): [number, number, number] {
	return [colorRef & 0xff, (colorRef >>> 8) & 0xff, (colorRef >>> 16) & 0xff];
}

export function rgbToColorRef(r: number, g: number, b: number): number {
	return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

// Evaluate any of the 256 Win32 ternary ROPs on one 8-bit channel.
// In Win32 ROPs, the high byte of the upper word ((rop >>> 16) & 0xff) is the
// 8-bit truth table indexed by ((P << 2) | (S << 1) | D) for each bit position.
function evalTernaryRopByte(ropIndex: number, dst: number, src: number, pat: number): number {
	let out = 0;
	for (let bit = 0; bit < 8; bit++) {
		const p = (pat >>> bit) & 1;
		const s = (src >>> bit) & 1;
		const d = (dst >>> bit) & 1;
		const idx = (p << 2) | (s << 1) | d;
		if ((ropIndex >>> idx) & 1) {
			out |= 1 << bit;
		}
	}
	return out;
}

// Crisp 5x9 ASCII glyphs placed inside a 6x12 cell (1px horizontal gap, 1px top pad, 2px descender pad).
// Covers full printable ASCII 0x20..0x7E (95 characters). Each entry has 9 rows of 5 bits (MSB on left).
const FONT_5X9: Record<number, readonly number[]> = {
	0x20: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' '
	0x21: [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04, 0x00, 0x00], // '!'
	0x22: [0x0a, 0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // '"'
	0x23: [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a, 0x00, 0x00], // '#'
	0x24: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04, 0x00, 0x00], // '$'
	0x25: [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03, 0x00, 0x00], // '%'
	0x26: [0x08, 0x14, 0x14, 0x08, 0x15, 0x12, 0x0d, 0x00, 0x00], // '&'
	0x27: [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // '''
	0x28: [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02, 0x00, 0x00], // '('
	0x29: [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08, 0x00, 0x00], // ')'
	0x2a: [0x00, 0x0a, 0x04, 0x1f, 0x04, 0x0a, 0x00, 0x00, 0x00], // '*'
	0x2b: [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00, 0x00, 0x00], // '+'
	0x2c: [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08, 0x00], // ','
	0x2d: [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x00], // '-'
	0x2e: [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c, 0x00, 0x00], // '.'
	0x2f: [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10, 0x00, 0x00], // '/'
	0x30: [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e, 0x00, 0x00], // '0'
	0x31: [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e, 0x00, 0x00], // '1'
	0x32: [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f, 0x00, 0x00], // '2'
	0x33: [0x1f, 0x01, 0x02, 0x0e, 0x01, 0x11, 0x0e, 0x00, 0x00], // '3'
	0x34: [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02, 0x00, 0x00], // '4'
	0x35: [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e, 0x00, 0x00], // '5'
	0x36: [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e, 0x00, 0x00], // '6'
	0x37: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08, 0x00, 0x00], // '7'
	0x38: [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e, 0x00, 0x00], // '8'
	0x39: [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c, 0x00, 0x00], // '9'
	0x3a: [0x00, 0x00, 0x04, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00], // ':'
	0x3b: [0x00, 0x00, 0x04, 0x00, 0x00, 0x04, 0x04, 0x08, 0x00], // ';'
	0x3c: [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02, 0x00, 0x00], // '<'
	0x3d: [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00, 0x00, 0x00], // '='
	0x3e: [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08, 0x00, 0x00], // '>'
	0x3f: [0x0e, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04, 0x00, 0x00], // '?'
	0x40: [0x0e, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0e, 0x00, 0x00], // '@'
	0x41: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11, 0x00, 0x00], // 'A'
	0x42: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e, 0x00, 0x00], // 'B'
	0x43: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e, 0x00, 0x00], // 'C'
	0x44: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c, 0x00, 0x00], // 'D'
	0x45: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f, 0x00, 0x00], // 'E'
	0x46: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10, 0x00, 0x00], // 'F'
	0x47: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f, 0x00, 0x00], // 'G'
	0x48: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11, 0x00, 0x00], // 'H'
	0x49: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e, 0x00, 0x00], // 'I'
	0x4a: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c, 0x00, 0x00], // 'J'
	0x4b: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11, 0x00, 0x00], // 'K'
	0x4c: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f, 0x00, 0x00], // 'L'
	0x4d: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11, 0x00, 0x00], // 'M'
	0x4e: [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x00, 0x00], // 'N'
	0x4f: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e, 0x00, 0x00], // 'O'
	0x50: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10, 0x00, 0x00], // 'P'
	0x51: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d, 0x00, 0x00], // 'Q'
	0x52: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11, 0x00, 0x00], // 'R'
	0x53: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e, 0x00, 0x00], // 'S'
	0x54: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x00], // 'T'
	0x55: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e, 0x00, 0x00], // 'U'
	0x56: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04, 0x00, 0x00], // 'V'
	0x57: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11, 0x00, 0x00], // 'W'
	0x58: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11, 0x00, 0x00], // 'X'
	0x59: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04, 0x00, 0x00], // 'Y'
	0x5a: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f, 0x00, 0x00], // 'Z'
	0x5b: [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e, 0x00, 0x00], // '['
	0x5c: [0x10, 0x10, 0x08, 0x04, 0x02, 0x01, 0x01, 0x00, 0x00], // '\'
	0x5d: [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e, 0x00, 0x00], // ']'
	0x5e: [0x04, 0x0a, 0x11, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // '^'
	0x5f: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f, 0x00], // '_'
	0x60: [0x08, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // '`'
	0x61: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f, 0x00, 0x00], // 'a'
	0x62: [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x1e, 0x00, 0x00], // 'b'
	0x63: [0x00, 0x00, 0x0e, 0x10, 0x10, 0x11, 0x0e, 0x00, 0x00], // 'c'
	0x64: [0x01, 0x01, 0x0d, 0x13, 0x11, 0x11, 0x0f, 0x00, 0x00], // 'd'
	0x65: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e, 0x00, 0x00], // 'e'
	0x66: [0x06, 0x09, 0x08, 0x1c, 0x08, 0x08, 0x08, 0x00, 0x00], // 'f'
	0x67: [0x00, 0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x0e, 0x00], // 'g'
	0x68: [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x11, 0x00, 0x00], // 'h'
	0x69: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e, 0x00, 0x00], // 'i'
	0x6a: [0x02, 0x00, 0x06, 0x02, 0x02, 0x02, 0x12, 0x0c, 0x00], // 'j'
	0x6b: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12, 0x00, 0x00], // 'k'
	0x6c: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e, 0x00, 0x00], // 'l'
	0x6d: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x11, 0x11, 0x00, 0x00], // 'm'
	0x6e: [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11, 0x00, 0x00], // 'n'
	0x6f: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e, 0x00, 0x00], // 'o'
	0x70: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x00], // 'p'
	0x71: [0x00, 0x00, 0x0d, 0x13, 0x11, 0x0f, 0x01, 0x01, 0x00], // 'q'
	0x72: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10, 0x00, 0x00], // 'r'
	0x73: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e, 0x00, 0x00], // 's'
	0x74: [0x08, 0x08, 0x1c, 0x08, 0x08, 0x09, 0x06, 0x00, 0x00], // 't'
	0x75: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d, 0x00, 0x00], // 'u'
	0x76: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04, 0x00, 0x00], // 'v'
	0x77: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a, 0x00, 0x00], // 'w'
	0x78: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x00, 0x00], // 'x'
	0x79: [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c, 0x00], // 'y'
	0x7a: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f, 0x00, 0x00], // 'z'
	0x7b: [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02, 0x00, 0x00], // '{'
	0x7c: [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x00], // '|'
	0x7d: [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08, 0x00, 0x00], // '}'
	0x7e: [0x00, 0x08, 0x15, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00], // '~'
};

const FALLBACK_GLYPH_5X9: readonly number[] = [0x1f, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1f, 0x00, 0x00];

export const FONT_CELL_W = 6;
export const FONT_CELL_H = 12;

interface RasterizedText {
	width: number;
	height: number;
	ascent: number;
	alpha: Uint8Array;
}

interface CachedFontMetrics {
	tmHeight: number;
	tmAscent: number;
	tmDescent: number;
	tmAveCharWidth: number;
	tmMaxCharWidth: number;
}

function buildCssFont(font: GdiFont): { css: string; px: number } {
	const px = Math.max(8, Math.min(160, font.height > 0 ? font.height : FONT_CELL_H));
	const safeFace = (font.faceName || 'MS Sans Serif')
		.replace(/["';\\\r\n]/g, '')
		.trim() || 'MS Sans Serif';
	const lower = safeFace.toLowerCase();
	let stack: string;
	if (
		lower.includes('mono') ||
		lower.includes('courier') ||
		lower.includes('consolas') ||
		lower.includes('fixedsys') ||
		lower.includes('terminal') ||
		lower.includes('lucida console')
	) {
		stack = `"${safeFace}", "Liberation Mono", "DejaVu Sans Mono", monospace`;
	} else if (
		!lower.includes('sans') &&
		(lower.includes('serif') ||
			lower.includes('times') ||
			lower.includes('georgia') ||
			lower.includes('cambria') ||
			lower.includes('palatino'))
	) {
		stack = `"${safeFace}", "Liberation Serif", "DejaVu Serif", serif`;
	} else if (lower.includes('comic')) {
		stack = `"${safeFace}", "Comic Neue", cursive`;
	} else if (lower.includes('emoji')) {
		stack = `"${safeFace}", "Noto Color Emoji", "Apple Color Emoji", emoji`;
	} else if (
		lower === 'symbol' ||
		lower.startsWith('wingdings') ||
		lower === 'webdings' ||
		lower === 'marlett'
	) {
		stack = `"${safeFace}", "Segoe UI Symbol", "DejaVu Sans", sans-serif`;
	} else {
		stack = `"${safeFace}", "Liberation Sans", "DejaVu Sans", sans-serif`;
	}
	const italic = font.italic ? 'italic ' : '';
	const weight = font.weight >= 600 ? 'bold ' : '';
	return { css: `${italic}${weight}${px}px ${stack}`, px };
}

export class GdiEngine {
	private readonly objects = new Map<number, GdiObject>();
	private readonly dcs = new Map<number, GdiDc>();
	private readonly sysColorBrushes = new Map<number, number>();
	private readonly sysColors: number[] = [...WIN2K_SYS_COLORS];
	private nextGdiHandle = 0x0003_0100;
	private nextDcHandle = 0x0004_0010;
	readonly defaultBitmapHandle: number;
	private textCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
	private textCanvasCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
	private textCanvasUnavailable = false;
	private readonly fontMetricsCache = new Map<string, CachedFontMetrics>();
	private readonly textRasterCache = new Map<string, RasterizedText>();
	// Forces 1-bit aliased alpha thresholding for era-authentic non-smoothed guests (e.g. WinCE 1.0).
	public crispAliasedText = false;
	private scratchColMap = new Int32Array(0);
	private scratchU32 = new Uint32Array(0);
	// native font engine state: era, private fonts, realized font cache
	readonly fonts = new FontContext();

	private ensureScratchColMap(len: number): Int32Array {
		if (this.scratchColMap.length < len) {
			this.scratchColMap = new Int32Array(Math.max(len, 1024));
		}
		return this.scratchColMap;
	}

	private snapshotSurfaceRectU32(
		srcU32: Uint32Array,
		srcW: number,
		sx: number,
		sy: number,
		w: number,
		h: number,
	): Uint32Array {
		const need = w * h;
		if (this.scratchU32.length < need) {
			this.scratchU32 = new Uint32Array(Math.max(need, 4096));
		}
		const dst = this.scratchU32;
		for (let r = 0; r < h; r++) {
			const sOff = (sy + r) * srcW + sx;
			dst.set(srcU32.subarray(sOff, sOff + w), r * w);
		}
		return dst;
	}

	private snapshotSurfaceU32(srcU32: Uint32Array): Uint32Array {
		const need = srcU32.length;
		if (this.scratchU32.length < need) {
			this.scratchU32 = new Uint32Array(need);
		}
		this.scratchU32.set(srcU32, 0);
		return this.scratchU32;
	}

	constructor() {
		// Pre-register GDI stock objects at handles (0x8000_0000 | stockId)
		const stockBrushes: Array<[number, number, number]> = [
			[WHITE_BRUSH, 0x00ff_ffff, BS_SOLID],
			[LTGRAY_BRUSH, 0x00c0_c0c0, BS_SOLID],
			[GRAY_BRUSH, 0x0080_8080, BS_SOLID],
			[DKGRAY_BRUSH, 0x0040_4040, BS_SOLID],
			[BLACK_BRUSH, 0x0000_0000, BS_SOLID],
			[NULL_BRUSH, -1, BS_NULL],
			[DC_BRUSH, 0x00ff_ffff, BS_SOLID],
		];
		for (const [id, colorRef, style] of stockBrushes) {
			const handle = (0x8000_0000 | id) >>> 0;
			this.objects.set(handle, { handle, kind: 'brush', colorRef, style, hatch: 0, stock: true });
		}

		const stockPens: Array<[number, number, number]> = [
			[WHITE_PEN, 0x00ff_ffff, PS_SOLID],
			[BLACK_PEN, 0x0000_0000, PS_SOLID],
			[NULL_PEN, -1, PS_NULL],
			[DC_PEN, 0x0000_0000, PS_SOLID],
		];
		for (const [id, colorRef, style] of stockPens) {
			const handle = (0x8000_0000 | id) >>> 0;
			this.objects.set(handle, { handle, kind: 'pen', colorRef, style, width: 1, stock: true });
		}

		// stock fonts as Windows realizes them: raster cell heights, DEFAULT_GUI_FONT at 8 pt
		const stockFonts: Array<[number, string, number, number, number, number]> = [
			[OEM_FIXED_FONT, 'Terminal', 12, 400, 255, 0x31],
			[ANSI_FIXED_FONT, 'Courier', 13, 400, 0, 0x31],
			[ANSI_VAR_FONT, 'MS Sans Serif', 13, 400, 0, 0x22],
			[SYSTEM_FONT, 'System', 16, 700, 0, 0x22],
			[DEVICE_DEFAULT_FONT, 'System', 16, 700, 0, 0x22],
			[SYSTEM_FIXED_FONT, 'Fixedsys', 15, 400, 0, 0x31],
			[DEFAULT_GUI_FONT, 'MS Shell Dlg', -11, 400, 0, 0x22],
		];
		for (const [id, faceName, lfHeight, weight, charSet, pitchAndFamily] of stockFonts) {
			const handle = (0x8000_0000 | id) >>> 0;
			this.objects.set(handle, {
				handle,
				kind: 'font',
				height: Math.abs(lfHeight),
				width: FONT_CELL_W,
				weight,
				italic: false,
				underline: false,
				faceName,
				stock: true,
				lfHeight,
				charSet,
				pitchAndFamily,
			});
		}
		void this.fontsReady();

		const palHandle = (0x8000_0000 | DEFAULT_PALETTE) >>> 0;
		this.objects.set(palHandle, {
			handle: palHandle,
			kind: 'palette',
			entries: new Uint32Array(20),
			stock: true,
		});

		// Default 1x1 monochrome bitmap for newly created memory DCs
		const bmpHandle = (0x8000_0000 | 0xff) >>> 0;
		this.defaultBitmapHandle = bmpHandle;
		this.objects.set(bmpHandle, {
			handle: bmpHandle,
			kind: 'bitmap',
			surface: createSurface(1, 1, 0x0000_0000),
			bpp: 1,
			stock: true,
		});

		// Pre-create system color brushes (handles 0x8001_0000 | colorIdx)
		for (let i = 0; i < WIN2K_SYS_COLORS.length; i++) {
			const h = (0x8001_0000 | i) >>> 0;
			this.objects.set(h, {
				handle: h,
				kind: 'brush',
				colorRef: WIN2K_SYS_COLORS[i],
				style: BS_SOLID,
				hatch: 0,
				stock: true,
			});
			this.sysColorBrushes.set(i, h);
		}
	}

	private allocHandle(): number {
		const h = this.nextGdiHandle;
		this.nextGdiHandle = (this.nextGdiHandle + 4) >>> 0;
		return h;
	}

	private allocDcHandle(): number {
		const h = this.nextDcHandle;
		this.nextDcHandle = (this.nextDcHandle + 4) >>> 0;
		return h;
	}

	// resolves once the era font tables this engine needs are decoded; the HRT
	// awaits it before guest code runs so the first GetTextExtentPoint32 already
	// measures with the Windows font
	fontsReady(): Promise<void> {
		const era = this.fonts.era;
		const groups: Promise<void>[] = [loadFontBundle('classic'), loadFontBundle('core')];
		if (eraAtLeast(era, 'win2k')) groups.push(loadFontBundle('xp'));
		if (eraAtLeast(era, 'win7')) groups.push(loadFontBundle('modern'));
		// a failed table fetch leaves the bitmap fallback in place rather than failing the app
		return Promise.all(groups).then(
			() => undefined,
			() => undefined,
		);
	}

	setCompatProfile(profile: string): void {
		const era = fontEraForProfile(profile);
		this.fonts.setEra(era);
		void this.fontsReady();
		for (let i = 0; i < WIN2K_SYS_COLORS.length; i++) {
			this.sysColors[i] = WIN2K_SYS_COLORS[i];
		}
		if (profile === 'win11') {
			// Windows 11 Mica light surface (#f3f3f3), fluent blue highlight (#0067c0)
			this.sysColors[2] = 0x00f3_f3f3; // COLOR_ACTIVECAPTION
			this.sysColors[4] = 0x00f9_f9f9; // COLOR_MENU
			this.sysColors[10] = 0x00d0_d0d0; // COLOR_ACTIVEBORDER
			this.sysColors[11] = 0x00f3_f3f3; // COLOR_INACTIVEBORDER
			this.sysColors[13] = 0x00c0_6700; // COLOR_HIGHLIGHT (#0067c0)
			this.sysColors[15] = 0x00f3_f3f3; // COLOR_BTNFACE / COLOR_3DFACE (#f3f3f3)
			this.sysColors[16] = 0x00a0_a0a0; // COLOR_BTNSHADOW / COLOR_3DSHADOW (#a0a0a0)
			this.sysColors[21] = 0x0069_6969; // COLOR_3DDKSHADOW (#696969)
			this.sysColors[22] = 0x00e5_e5e5; // COLOR_3DLIGHT (#e5e5e5)
			this.sysColors[27] = 0x00f3_f3f3; // COLOR_GRADIENTACTIVECAPTION
			this.sysColors[29] = 0x00c0_6700; // COLOR_MENUHILIGHT
			this.sysColors[30] = 0x00f3_f3f3; // COLOR_MENUBAR
		} else if (profile === 'win10' || profile === 'win81' || profile === 'win7') {
			// Modern Windows (7 / 8.1 / 10) light gray dialog face (#f0f0f0) and softer 3D edges
			const highlight = profile === 'win10' ? 0x00d7_7800 : 0x00ff_9933;
			const activeCaption = profile === 'win10' ? 0x00d7_7800 : 0x00d1_b499;
			const gradCaption = profile === 'win10' ? 0x00d7_7800 : 0x00ea_d1b9;
			this.sysColors[2] = activeCaption; // COLOR_ACTIVECAPTION
			this.sysColors[4] = 0x00f0_f0f0; // COLOR_MENU
			this.sysColors[10] = 0x00b4_b4b4; // COLOR_ACTIVEBORDER
			this.sysColors[11] = 0x00fc_f7f4; // COLOR_INACTIVEBORDER
			this.sysColors[13] = highlight; // COLOR_HIGHLIGHT
			this.sysColors[15] = 0x00f0_f0f0; // COLOR_BTNFACE / COLOR_3DFACE (#f0f0f0)
			this.sysColors[16] = 0x00a0_a0a0; // COLOR_BTNSHADOW / COLOR_3DSHADOW (#a0a0a0)
			this.sysColors[21] = 0x0069_6969; // COLOR_3DDKSHADOW (#696969)
			this.sysColors[22] = 0x00e3_e3e3; // COLOR_3DLIGHT (#e3e3e3)
			this.sysColors[27] = gradCaption; // COLOR_GRADIENTACTIVECAPTION
			this.sysColors[29] = highlight; // COLOR_MENUHILIGHT
			this.sysColors[30] = 0x00f0_f0f0; // COLOR_MENUBAR
		} else if (profile === 'winxp') {
			// Authentic Windows XP Luna dialog face (#ece9d8) and Luna blue titlebar (#0054e3)
			this.sysColors[2] = 0x00e3_5400; // COLOR_ACTIVECAPTION (#0054e3)
			this.sysColors[4] = 0x00d8_e9ec; // COLOR_MENU
			this.sysColors[13] = 0x00c5_6a31; // COLOR_HIGHLIGHT (#316ac5)
			this.sysColors[15] = 0x00d8_e9ec; // COLOR_BTNFACE / COLOR_3DFACE (#ece9d8)
			this.sysColors[16] = 0x0099_a8ac; // COLOR_BTNSHADOW / COLOR_3DSHADOW (#aca899)
			this.sysColors[21] = 0x0064_6f71; // COLOR_3DDKSHADOW (#716f64)
			this.sysColors[22] = 0x00e2_eff1; // COLOR_3DLIGHT (#f1efe2)
			this.sysColors[27] = 0x00ff_953d; // COLOR_GRADIENTACTIVECAPTION (#3d95ff)
			this.sysColors[29] = 0x00c5_6a31; // COLOR_MENUHILIGHT
			this.sysColors[30] = 0x00d8_e9ec; // COLOR_MENUBAR
		} else if (
			profile === 'win31' ||
			profile === 'win95' ||
			profile === 'win98' ||
			profile === 'winme' ||
			profile === 'winnt4'
		) {
			// Classic Windows 3.1 / 95 / 98 / ME / NT 4.0 silver-gray (#c0c0c0) and navy (#000080)
			this.sysColors[2] = 0x0080_0000; // COLOR_ACTIVECAPTION (#000080)
			this.sysColors[3] = 0x0080_8080; // COLOR_INACTIVECAPTION (#808080)
			this.sysColors[4] = 0x00c0_c0c0; // COLOR_MENU (#c0c0c0)
			this.sysColors[5] = 0x00ff_ffff; // COLOR_WINDOW (#ffffff)
			this.sysColors[13] = 0x0080_0000; // COLOR_HIGHLIGHT (#000080)
			this.sysColors[15] = 0x00c0_c0c0; // COLOR_BTNFACE / COLOR_3DFACE (#c0c0c0)
			this.sysColors[16] = 0x0080_8080; // COLOR_BTNSHADOW / COLOR_3DSHADOW (#808080)
			this.sysColors[21] = 0x0000_0000; // COLOR_3DDKSHADOW (#000000)
			this.sysColors[22] = 0x00df_dfdf; // COLOR_3DLIGHT (#dfdfdf)
			this.sysColors[27] =
				profile === 'win98' || profile === 'winme' ? 0x00d0_8410 : 0x0080_0000; // COLOR_GRADIENTACTIVECAPTION
			this.sysColors[29] = 0x0080_0000; // COLOR_MENUHILIGHT
			this.sysColors[30] = 0x00c0_c0c0; // COLOR_MENUBAR
		}
		for (let i = 0; i < this.sysColors.length; i++) {
			const h = this.sysColorBrushes.get(i);
			if (h === undefined) continue;
			const obj = this.objects.get(h);
			if (obj && obj.kind === 'brush') {
				obj.colorRef = this.sysColors[i];
			}
		}
	}

	getSysColor(index: number): number {
		if (index >= 0 && index < this.sysColors.length) {
			return this.sysColors[index];
		}
		return 0x00c0_c0c0;
	}

	getSysColorBrush(index: number): number {
		return this.sysColorBrushes.get(index) ?? 0;
	}

	getStockObject(index: number): number {
		const h = (0x8000_0000 | (index & 0xff)) >>> 0;
		return this.objects.has(h) ? h : 0;
	}

	getObject(handle: number): GdiObject | undefined {
		const u = handle >>> 0;
		const obj = this.objects.get(u);
		if (obj) return obj;
		// Win32 allows (COLOR_* + 1) as a brush handle in WNDCLASS.hbrBackground / FillRect
		if (u >= 1 && u <= WIN2K_SYS_COLORS.length) {
			const sysBrush = this.sysColorBrushes.get(u - 1);
			if (sysBrush !== undefined) return this.objects.get(sysBrush);
		}
		return undefined;
	}

	getDc(hdc: number): GdiDc | undefined {
		return this.dcs.get(hdc >>> 0);
	}

	getActiveSurface(dc: GdiDc): GdiSurface | null {
		if (dc.isMemoryDc) {
			const bmp = this.objects.get(dc.selectedBitmap);
			if (bmp && bmp.kind === 'bitmap') return bmp.surface;
			return null;
		}
		return dc.windowSurface;
	}

	private isMonoDc(dc: GdiDc | undefined): boolean {
		if (!dc || !dc.isMemoryDc) return false;
		const bmp = this.objects.get(dc.selectedBitmap);
		return bmp !== undefined && bmp.kind === 'bitmap' && bmp.bpp === 1;
	}

	rebindWindowSurface(hwnd: number, surface: GdiSurface): void {
		for (const dc of this.dcs.values()) {
			if (!dc.isMemoryDc && dc.hwnd === hwnd) {
				dc.windowSurface = surface;
			}
		}
	}

	createWindowDc(hwnd: number, surface: GdiSurface): number {
		const hdc = this.allocDcHandle();
		this.dcs.set(hdc, {
			hdc,
			hwnd,
			isMemoryDc: false,
			windowSurface: surface,
			curX: 0,
			curY: 0,
			textColor: 0x0000_0000,
			bkColor: 0x00ff_ffff,
			bkMode: OPAQUE,
			textAlign: TA_LEFT | TA_TOP,
			rop2: 13, // R2_COPYPEN
			mapMode: 1, // MM_TEXT
			selectedBitmap: this.defaultBitmapHandle,
			selectedBrush: (0x8000_0000 | WHITE_BRUSH) >>> 0,
			selectedPen: (0x8000_0000 | BLACK_PEN) >>> 0,
			selectedFont: (0x8000_0000 | SYSTEM_FONT) >>> 0,
			selectedPalette: (0x8000_0000 | DEFAULT_PALETTE) >>> 0,
			clipRect: null,
			clipRects: null,
			viewportOrgX: 0,
			viewportOrgY: 0,
			windowOrgX: 0,
			windowOrgY: 0,
			stateStack: [],
		});
		return hdc;
	}

	createCompatibleDc(_refHdc: number): number {
		const hdc = this.allocDcHandle();
		this.dcs.set(hdc, {
			hdc,
			hwnd: 0,
			isMemoryDc: true,
			windowSurface: null,
			curX: 0,
			curY: 0,
			textColor: 0x0000_0000,
			bkColor: 0x00ff_ffff,
			bkMode: OPAQUE,
			textAlign: TA_LEFT | TA_TOP,
			rop2: 13,
			mapMode: 1,
			selectedBitmap: this.defaultBitmapHandle,
			selectedBrush: (0x8000_0000 | WHITE_BRUSH) >>> 0,
			selectedPen: (0x8000_0000 | BLACK_PEN) >>> 0,
			selectedFont: (0x8000_0000 | SYSTEM_FONT) >>> 0,
			selectedPalette: (0x8000_0000 | DEFAULT_PALETTE) >>> 0,
			clipRect: null,
			clipRects: null,
			viewportOrgX: 0,
			viewportOrgY: 0,
			windowOrgX: 0,
			windowOrgY: 0,
			stateStack: [],
		});
		return hdc;
	}

	deleteDc(hdc: number): boolean {
		return this.dcs.delete(hdc >>> 0);
	}

	saveDc(hdc: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0;
		dc.stateStack.push({
			curX: dc.curX,
			curY: dc.curY,
			textColor: dc.textColor,
			bkColor: dc.bkColor,
			bkMode: dc.bkMode,
			textAlign: dc.textAlign,
			rop2: dc.rop2,
			mapMode: dc.mapMode,
			selectedBitmap: dc.selectedBitmap,
			selectedBrush: dc.selectedBrush,
			selectedPen: dc.selectedPen,
			selectedFont: dc.selectedFont,
			selectedPalette: dc.selectedPalette,
			clipRect: dc.clipRect ? { ...dc.clipRect } : null,
			clipRects: dc.clipRects ? dc.clipRects.map((r) => ({ ...r })) : null,
			viewportOrgX: dc.viewportOrgX,
			viewportOrgY: dc.viewportOrgY,
			windowOrgX: dc.windowOrgX,
			windowOrgY: dc.windowOrgY,
		});
		return dc.stateStack.length;
	}

	restoreDc(hdc: number, savedDc: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc || dc.stateStack.length === 0) return false;
		let idx: number;
		if (savedDc < 0) {
			idx = dc.stateStack.length + savedDc;
		} else if (savedDc > 0) {
			idx = savedDc - 1;
		} else {
			return false;
		}
		if (idx < 0 || idx >= dc.stateStack.length) return false;
		const snap = dc.stateStack[idx];
		dc.stateStack.length = idx;
		dc.curX = snap.curX;
		dc.curY = snap.curY;
		dc.textColor = snap.textColor;
		dc.bkColor = snap.bkColor;
		dc.bkMode = snap.bkMode;
		dc.textAlign = snap.textAlign;
		dc.rop2 = snap.rop2;
		dc.mapMode = snap.mapMode;
		dc.selectedBitmap = snap.selectedBitmap;
		dc.selectedBrush = snap.selectedBrush;
		dc.selectedPen = snap.selectedPen;
		dc.selectedFont = snap.selectedFont;
		dc.selectedPalette = snap.selectedPalette;
		dc.clipRect = snap.clipRect ? { ...snap.clipRect } : null;
		dc.clipRects = snap.clipRects ? snap.clipRects.map((r) => ({ ...r })) : null;
		dc.viewportOrgX = snap.viewportOrgX;
		dc.viewportOrgY = snap.viewportOrgY;
		dc.windowOrgX = snap.windowOrgX;
		dc.windowOrgY = snap.windowOrgY;
		return true;
	}

	createSolidBrush(colorRef: number): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'brush',
			colorRef: colorRef & 0x00ff_ffff,
			style: BS_SOLID,
			hatch: 0,
			stock: false,
		});
		return handle;
	}

	createHatchBrush(hatch: number, colorRef: number): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'brush',
			colorRef: colorRef & 0x00ff_ffff,
			style: BS_HATCHED,
			hatch,
			stock: false,
		});
		return handle;
	}

	createPatternBrush(hBitmap: number): number {
		const obj = this.objects.get(hBitmap >>> 0);
		const handle = this.allocHandle();
		let pattern: GdiSurface | undefined;
		let patternMono = false;
		if (obj && obj.kind === 'bitmap') {
			pattern = {
				width: obj.surface.width,
				height: obj.surface.height,
				rgba: new Uint8ClampedArray(obj.surface.rgba),
				dirty: false,
			};
			patternMono = obj.bpp === 1;
		}
		this.objects.set(handle, {
			handle,
			kind: 'brush',
			colorRef: 0x0080_8080,
			style: BS_PATTERN,
			hatch: 0,
			pattern,
			patternMono,
			stock: false,
		});
		return handle;
	}

	createPen(style: number, width: number, colorRef: number): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'pen',
			colorRef: style === PS_NULL ? -1 : colorRef & 0x00ff_ffff,
			style,
			width: Math.max(1, width | 0),
			stock: false,
		});
		return handle;
	}

	createFont(
		height: number,
		width: number,
		weight: number,
		italic: boolean,
		underline: boolean,
		faceName: string,
		strikeOut = false,
		extra: GdiLogFontExtra = {},
	): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'font',
			height: height !== 0 ? Math.abs(height | 0) : FONT_CELL_H,
			width: width > 0 ? width | 0 : FONT_CELL_W,
			weight,
			italic,
			underline,
			strikeOut,
			faceName: faceName,
			stock: false,
			lfHeight: height | 0,
			escapement: extra.escapement ?? 0,
			orientation: extra.orientation ?? 0,
			charSet: extra.charSet ?? 1,
			outPrecision: extra.outPrecision ?? 0,
			clipPrecision: extra.clipPrecision ?? 0,
			quality: extra.quality ?? 0,
			pitchAndFamily: extra.pitchAndFamily ?? 0,
		});
		return handle;
	}

	createCompatibleBitmap(hdc: number, width: number, height: number): number {
		const refDc = hdc !== 0 ? this.dcs.get(hdc >>> 0) : undefined;
		const bpp = this.isMonoDc(refDc) ? 1 : 32;
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'bitmap',
			surface: createSurface(Math.max(1, width | 0), Math.max(1, height | 0), 0x0000_0000),
			bpp,
			stock: false,
		});
		return handle;
	}

	createBitmap(width: number, height: number, planes: number, bpp: number, bits?: Uint8Array): number {
		const w = Math.max(1, width | 0);
		const h = Math.max(1, height | 0);
		const cPlanes = planes | 0;
		const cBits = bpp | 0;
		const isMono = cBits === 1 && (cPlanes === 1 || cPlanes === 0);
		const effectiveBpp = isMono ? 1 : (cBits * Math.max(1, cPlanes)) || 32;
		const surface = createSurface(w, h, 0x0000_0000);
		if (bits && bits.length > 0) {
			const dstU32 = getSurfaceU32(surface);
			const bitsLen = bits.length;
			if (isMono) {
				const stride = ((w + 15) >>> 4) * 2;
				for (let y = 0; y < h; y++) {
					const rowSrc = y * stride;
					const rowDst = y * w;
					for (let x = 0; x < w; x++) {
						const byteOff = rowSrc + (x >>> 3);
						const bit = byteOff < bitsLen ? (bits[byteOff] >>> (7 - (x & 7))) & 1 : 0;
						dstU32[rowDst + x] = bit ? 0xffff_ffff : 0xff00_0000;
					}
				}
			} else if (cBits === 16) {
				const stride = ((w * 2 + 1) & ~1);
				for (let y = 0; y < h; y++) {
					const rowSrc = y * stride;
					const rowDst = y * w;
					for (let x = 0; x < w; x++) {
						const srcOff = rowSrc + (x << 1);
						if (srcOff + 1 >= bitsLen) break;
						const px = bits[srcOff] | (bits[srcOff + 1] << 8);
						const r5 = (px >>> 10) & 0x1f;
						const g5 = (px >>> 5) & 0x1f;
						const b5 = px & 0x1f;
						const r = (r5 << 3) | (r5 >>> 2);
						const g = (g5 << 3) | (g5 >>> 2);
						const b = (b5 << 3) | (b5 >>> 2);
						dstU32[rowDst + x] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
					}
				}
			} else if (cBits === 32) {
				const stride = w << 2;
				for (let y = 0; y < h; y++) {
					const rowSrc = y * stride;
					const rowDst = y * w;
					for (let x = 0; x < w; x++) {
						const srcOff = rowSrc + (x << 2);
						if (srcOff + 2 >= bitsLen) break;
						const a = srcOff + 3 < bitsLen ? bits[srcOff + 3] : 255;
						dstU32[rowDst + x] = (bits[srcOff + 2] | (bits[srcOff + 1] << 8) | (bits[srcOff] << 16) | (a << 24)) >>> 0;
					}
				}
			} else if (cBits === 24) {
				const stride = ((w * 3 + 1) & ~1);
				for (let y = 0; y < h; y++) {
					const rowSrc = y * stride;
					const rowDst = y * w;
					for (let x = 0; x < w; x++) {
						const srcOff = rowSrc + x * 3;
						if (srcOff + 2 >= bitsLen) break;
						dstU32[rowDst + x] = (bits[srcOff + 2] | (bits[srcOff + 1] << 8) | (bits[srcOff] << 16) | 0xff00_0000) >>> 0;
					}
				}
			}
		}
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'bitmap',
			surface,
			bpp: effectiveBpp,
			stock: false,
		});
		return handle;
	}

	setBitmapBits(hbm: number, bits: Uint8Array): number {
		const obj = this.getObject(hbm);
		if (!obj || obj.kind !== 'bitmap' || bits.length === 0) return 0;
		const surface = obj.surface;
		const w = surface.width;
		const h = surface.height;
		const bpp = obj.bpp || 32;
		const stride = bpp === 1 ? ((w + 15) >>> 4) * 2 : ((w * (bpp >>> 3) + 1) & ~1);
		const dstU32 = getSurfaceU32(surface);
		const bitsLen = bits.length;
		if (bpp === 1) {
			for (let y = 0; y < h; y++) {
				const rowSrc = y * stride;
				const rowDst = y * w;
				for (let x = 0; x < w; x++) {
					const byteOff = rowSrc + (x >>> 3);
					if (byteOff >= bitsLen) break;
					const bit = (bits[byteOff] >>> (7 - (x & 7))) & 1;
					dstU32[rowDst + x] = bit ? 0xffff_ffff : 0xff00_0000;
				}
			}
		} else if (bpp === 16) {
			for (let y = 0; y < h; y++) {
				const rowSrc = y * stride;
				const rowDst = y * w;
				for (let x = 0; x < w; x++) {
					const srcOff = rowSrc + (x << 1);
					if (srcOff + 1 >= bitsLen) break;
					const px = bits[srcOff] | (bits[srcOff + 1] << 8);
					const r5 = (px >>> 10) & 0x1f;
					const g5 = (px >>> 5) & 0x1f;
					const b5 = px & 0x1f;
					const r = (r5 << 3) | (r5 >>> 2);
					const g = (g5 << 3) | (g5 >>> 2);
					const b = (b5 << 3) | (b5 >>> 2);
					dstU32[rowDst + x] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
				}
			}
		} else if (bpp === 32) {
			for (let y = 0; y < h; y++) {
				const rowSrc = y * stride;
				const rowDst = y * w;
				for (let x = 0; x < w; x++) {
					const srcOff = rowSrc + (x << 2);
					if (srcOff + 2 >= bitsLen) break;
					const a = srcOff + 3 < bitsLen ? bits[srcOff + 3] : 255;
					dstU32[rowDst + x] = (bits[srcOff + 2] | (bits[srcOff + 1] << 8) | (bits[srcOff] << 16) | (a << 24)) >>> 0;
				}
			}
		} else if (bpp === 24) {
			for (let y = 0; y < h; y++) {
				const rowSrc = y * stride;
				const rowDst = y * w;
				for (let x = 0; x < w; x++) {
					const srcOff = rowSrc + x * 3;
					if (srcOff + 2 >= bitsLen) break;
					dstU32[rowDst + x] = (bits[srcOff + 2] | (bits[srcOff + 1] << 8) | (bits[srcOff] << 16) | 0xff00_0000) >>> 0;
				}
			}
		}
		surface.dirty = true;
		return Math.min(bits.length, stride * h);
	}

	getBitmapBits(hbm: number, maxBytes: number): Uint8Array | null {
		const obj = this.getObject(hbm);
		if (!obj || obj.kind !== 'bitmap') return null;
		const surface = obj.surface;
		const w = surface.width;
		const h = surface.height;
		const bpp = obj.bpp || 32;
		const stride = bpp === 1 ? ((w + 15) >>> 4) * 2 : ((w * (bpp >>> 3) + 1) & ~1);
		const total = stride * h;
		const outLen = Math.min(total, Math.max(0, maxBytes | 0));
		const out = new Uint8Array(outLen);
		const srcU32 = getSurfaceU32(surface);
		if (bpp === 1) {
			for (let y = 0; y < h; y++) {
				const rowDst = y * stride;
				const rowSrc = y * w;
				for (let x = 0; x < w; x++) {
					const dstOff = rowDst + (x >>> 3);
					if (dstOff >= outLen) break;
					if ((srcU32[rowSrc + x] & 0x00ff_ffff) !== 0) {
						out[dstOff] |= 1 << (7 - (x & 7));
					}
				}
			}
		} else if (bpp === 16) {
			for (let y = 0; y < h; y++) {
				const rowDst = y * stride;
				const rowSrc = y * w;
				for (let x = 0; x < w; x++) {
					const dstOff = rowDst + (x << 1);
					if (dstOff + 1 >= outLen) break;
					const px = srcU32[rowSrc + x];
					const v = (((px & 0xff) >>> 3) << 10) | ((((px >>> 8) & 0xff) >>> 3) << 5) | (((px >>> 16) & 0xff) >>> 3);
					out[dstOff] = v & 0xff;
					out[dstOff + 1] = (v >>> 8) & 0xff;
				}
			}
		} else if (bpp === 32) {
			for (let y = 0; y < h; y++) {
				const rowDst = y * stride;
				const rowSrc = y * w;
				for (let x = 0; x < w; x++) {
					const dstOff = rowDst + (x << 2);
					if (dstOff + 2 >= outLen) break;
					const px = srcU32[rowSrc + x];
					out[dstOff] = (px >>> 16) & 0xff;
					out[dstOff + 1] = (px >>> 8) & 0xff;
					out[dstOff + 2] = px & 0xff;
					if (dstOff + 3 < outLen) {
						out[dstOff + 3] = (px >>> 24) & 0xff;
					}
				}
			}
		} else if (bpp === 24) {
			for (let y = 0; y < h; y++) {
				const rowDst = y * stride;
				const rowSrc = y * w;
				for (let x = 0; x < w; x++) {
					const dstOff = rowDst + x * 3;
					if (dstOff + 2 >= outLen) break;
					const px = srcU32[rowSrc + x];
					out[dstOff] = (px >>> 16) & 0xff;
					out[dstOff + 1] = (px >>> 8) & 0xff;
					out[dstOff + 2] = px & 0xff;
				}
			}
		}
		return out;
	}

	createBitmapFromSurface(
		surface: GdiSurface,
		bpp = 32,
		dibBitsAddr?: number,
		dibPalette?: Uint32Array,
		dibTopDown?: boolean,
		dibBitfields?: GdiBitfields,
	): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'bitmap',
			surface,
			bpp,
			stock: false,
			dibBitsAddr,
			dibPalette,
			dibTopDown,
			dibBitfields,
		});
		return handle;
	}

	createPalette(entries: Uint32Array): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'palette',
			entries: new Uint32Array(entries),
			stock: false,
		});
		return handle;
	}

	setPaletteEntries(hpal: number, iStart: number, entries: Uint32Array): number {
		const obj = this.getObject(hpal);
		if (!obj || obj.kind !== 'palette') return 0;
		const start = Math.max(0, iStart >>> 0);
		const count = Math.min(entries.length, Math.max(0, obj.entries.length - start));
		for (let i = 0; i < count; i++) {
			obj.entries[start + i] = entries[i];
		}
		return count;
	}

	animatePalette(hpal: number, iStart: number, entries: Uint32Array): boolean {
		const obj = this.getObject(hpal);
		if (!obj || obj.kind !== 'palette') return false;
		const start = Math.max(0, iStart >>> 0);
		const count = Math.min(entries.length, Math.max(0, obj.entries.length - start));
		for (let i = 0; i < count; i++) {
			obj.entries[start + i] = entries[i];
		}
		return true;
	}

	getPaletteEntries(hpal: number, iStart: number, cEntries: number): Uint32Array | null {
		const obj = this.getObject(hpal);
		if (!obj || obj.kind !== 'palette') return null;
		const start = Math.max(0, iStart >>> 0);
		const count = Math.min(cEntries >>> 0, Math.max(0, obj.entries.length - start));
		return obj.entries.slice(start, start + count);
	}

	getNearestPaletteIndex(hpal: number, colorRef: number): number {
		const obj = this.getObject(hpal);
		if (!obj || obj.kind !== 'palette' || obj.entries.length === 0) {
			return 0xffff_ffff; // CLR_INVALID
		}
		const r = colorRef & 0xff;
		const g = (colorRef >>> 8) & 0xff;
		const b = (colorRef >>> 16) & 0xff;
		let bestIdx = 0;
		let bestDist = 0x7fff_ffff;
		const entries = obj.entries;
		for (let i = 0; i < entries.length; i++) {
			const e = entries[i];
			const dr = r - (e & 0xff);
			const dg = g - ((e >>> 8) & 0xff);
			const db = b - ((e >>> 16) & 0xff);
			const dist = dr * dr + dg * dg + db * db;
			if (dist < bestDist) {
				bestDist = dist;
				bestIdx = i;
				if (dist === 0) break;
			}
		}
		return bestIdx;
	}

	resizePalette(hpal: number, cEntries: number): boolean {
		const obj = this.getObject(hpal);
		if (!obj || obj.kind !== 'palette') return false;
		const nextLen = Math.min(256, Math.max(0, cEntries >>> 0));
		const next = new Uint32Array(nextLen);
		next.set(obj.entries.subarray(0, Math.min(obj.entries.length, nextLen)));
		obj.entries = next;
		return true;
	}

	// SetDIBColorTable: rgbQuads contains raw Win32 RGBQUAD uint32 values (B, G, R, 0).
	// Stores packed ABGR (0xFF000000 | (b<<16) | (g<<8) | r) in bmp.dibPalette.
	setDibColorTable(hdc: number, iStart: number, rgbQuads: Uint32Array): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0;
		const obj = this.getObject(dc.selectedBitmap);
		if (!obj || obj.kind !== 'bitmap') return 0;
		if (!obj.dibPalette) {
			obj.dibPalette = new Uint32Array(256);
		}
		const start = Math.max(0, iStart >>> 0);
		const count = Math.min(rgbQuads.length, Math.max(0, obj.dibPalette.length - start));
		for (let i = 0; i < count; i++) {
			const quad = rgbQuads[i];
			const b = quad & 0xff;
			const g = (quad >>> 8) & 0xff;
			const r = (quad >>> 16) & 0xff;
			obj.dibPalette[start + i] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
		}
		return count;
	}

	// GetDIBColorTable: returns raw Win32 RGBQUAD uint32 values (B, G, R, 0).
	getDibColorTable(hdc: number, iStart: number, cEntries: number): Uint32Array | null {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return null;
		const obj = this.getObject(dc.selectedBitmap);
		if (!obj || obj.kind !== 'bitmap' || !obj.dibPalette) return null;
		const start = Math.max(0, iStart >>> 0);
		const count = Math.min(cEntries >>> 0, Math.max(0, obj.dibPalette.length - start));
		const out = new Uint32Array(count);
		for (let i = 0; i < count; i++) {
			const abgr = obj.dibPalette[start + i];
			const r = abgr & 0xff;
			const g = (abgr >>> 8) & 0xff;
			const b = (abgr >>> 16) & 0xff;
			out[i] = (b | (g << 8) | (r << 16)) >>> 0;
		}
		return out;
	}

	// Copy guest DIB section pixel memory (dibBitsAddr) into the bitmap's RGBA surface.
	// Optional sub-rect (subX, subY, subW, subH) limits decoding to the region actually read.
	syncDibSectionBitmap(
		hbm: number,
		mem: GuestMemory,
		dc?: GdiDc,
		subX?: number,
		subY?: number,
		subW?: number,
		subH?: number,
	): boolean {
		const obj = this.getObject(hbm);
		if (!obj || obj.kind !== 'bitmap' || !obj.dibBitsAddr) return false;

		const surface = obj.surface;
		const width = surface.width;
		const height = surface.height;
		const bpp = obj.bpp || 32;
		const topDown = obj.dibTopDown === true;
		const strideBpp = bpp === 15 ? 16 : bpp;
		const stride = (((width * strideBpp + 31) >>> 5) << 2);
		const baseBits = obj.dibBitsAddr >>> 0;
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const dstU32 = getSurfaceU32(surface);

		let rx0 = 0;
		let ry0 = 0;
		let rx1 = width;
		let ry1 = height;
		let isSubRect = false;
		if (subX !== undefined && subY !== undefined && subW !== undefined && subH !== undefined) {
			rx0 = Math.max(0, subX | 0);
			ry0 = Math.max(0, subY | 0);
			rx1 = Math.min(width, (subX | 0) + (subW | 0));
			ry1 = Math.min(height, (subY | 0) + (subH | 0));
			if (rx0 >= rx1 || ry0 >= ry1) return true;
			isSubRect = rx0 > 0 || ry0 > 0 || rx1 < width || ry1 < height;
		}

		// Fast 32-bit word path for aligned 32bpp non-bitfield DIBSections (Qt5 QImage backing stores).
		if (bpp === 32 && !obj.dibBitfields && (baseBits & 3) === 0 && (stride & 3) === 0 && baseBits + height * stride <= memLen) {
			const memU32 = mem.u32;
			const baseU32 = baseBits >>> 2;
			const strideU32 = stride >>> 2;
			if (
				!wasmSurfaceDib32ToRgbaBlit(
					memU32,
					baseU32,
					strideU32,
					height,
					rx0,
					ry0,
					dstU32,
					width,
					rx0,
					ry0,
					rx1 - rx0,
					ry1 - ry0,
					topDown,
					false,
				)
			) {
				for (let row = ry0; row < ry1; row++) {
					const memRow = topDown ? row : height - 1 - row;
					let sIdx = baseU32 + memRow * strideU32 + rx0;
					let dIdx = row * width + rx0;
					const dEnd = row * width + rx1;
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						const px = memU32[sIdx];
						dstU32[dIdx] = ((px & 0xff00_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16)) >>> 0;
					}
				}
			}
			surface.dirty = true;
			return true;
		}

		const srcBytes = baseBits < memLen
			? memU8.subarray(baseBits, Math.min(memLen, baseBits + height * stride))
			: new Uint8Array(0);

		if (!isSubRect && (bpp === 32 || bpp === 24 || bpp === 16 || bpp === 15)) {
			const bf = (bpp === 32 || bpp === 16) ? obj.dibBitfields : undefined;
			let dibFlags = topDown ? HOT_DIB_FLAG_TOP_DOWN : 0;
			if (bf) {
				dibFlags |= HOT_DIB_FLAG_BITFIELDS;
			} else if (bpp === 32) {
				dibFlags |= HOT_DIB_FLAG_PRESERVE_ALPHA;
			}
			if (
				hotDibDecodeRgba(
					dstU32,
					srcBytes,
					width,
					height,
					bpp,
					stride,
					null,
					bf ? bf.rMask : 0,
					bf ? bf.gMask : 0,
					bf ? bf.bMask : 0,
					0,
					dibFlags,
				) > 0
			) {
				surface.dirty = true;
				return true;
			}
		}

		if (bpp === 32) {
			const bf = obj.dibBitfields;
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + (col << 2);
					if (off + 3 < memLen) {
						if (bf) {
							const px = (memU8[off] | (memU8[off + 1] << 8) | (memU8[off + 2] << 16) | (memU8[off + 3] << 24)) >>> 0;
							const r = GdiEngine.extractBitfieldChannel(px, bf.rMask);
							const g = GdiEngine.extractBitfieldChannel(px, bf.gMask);
							const b = GdiEngine.extractBitfieldChannel(px, bf.bMask);
							dstU32[dIdx] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
						} else {
							// Preserve byte 3 (alpha) so 32bpp ARGB DIBSections work with AlphaBlend(AC_SRC_ALPHA).
							// BitBlt/StretchBlt to window DCs forces opaque alpha (0xFF) for BGRX surfaces.
							dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | (memU8[off + 3] << 24)) >>> 0;
						}
					} else {
						dstU32[dIdx] = 0xff00_0000;
					}
				}
			}
			surface.dirty = true;
			return true;
		}

		if (bpp === 24) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + col * 3;
					if (off + 2 < memLen) {
						dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | 0xff00_0000) >>> 0;
					} else {
						dstU32[dIdx] = 0xff00_0000;
					}
				}
			}
			surface.dirty = true;
			return true;
		}

		if (bpp === 16 || bpp === 15) {
			const bf = bpp === 16 ? obj.dibBitfields : undefined;
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + (col << 1);
					if (off + 1 < memLen) {
						const px = memU8[off] | (memU8[off + 1] << 8);
						let r: number;
						let g: number;
						let b: number;
						if (bf) {
							r = GdiEngine.extractBitfieldChannel(px, bf.rMask);
							g = GdiEngine.extractBitfieldChannel(px, bf.gMask);
							b = GdiEngine.extractBitfieldChannel(px, bf.bMask);
						} else {
							const r5 = (px >>> 10) & 0x1f;
							const g5 = (px >>> 5) & 0x1f;
							const b5 = px & 0x1f;
							r = (r5 << 3) | (r5 >>> 2);
							g = (g5 << 3) | (g5 >>> 2);
							b = (b5 << 3) | (b5 >>> 2);
						}
						dstU32[dIdx] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
					} else {
						dstU32[dIdx] = 0xff00_0000;
					}
				}
			}
			surface.dirty = true;
			return true;
		}

		// Paletted (8bpp / 4bpp / 1bpp): prefer bmp.dibPalette, fall back to dc.selectedPalette, else grayscale.
		let pal32: Uint32Array;
		if (obj.dibPalette) {
			pal32 = obj.dibPalette;
		} else {
			pal32 = new Uint32Array(256);
			const palObj = dc ? this.getObject(dc.selectedPalette) : undefined;
			if (palObj && palObj.kind === 'palette' && palObj.entries.length > 0) {
				for (let i = 0; i < 256; i++) {
					if (i < palObj.entries.length) {
						pal32[i] = ((palObj.entries[i] & 0x00ff_ffff) | 0xff00_0000) >>> 0;
					} else {
						pal32[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
					}
				}
			} else {
				for (let i = 0; i < 256; i++) {
					pal32[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
				}
			}
		}

		if (
			(bpp === 8 || bpp === 4 || bpp === 1) &&
			hotDibDecodeRgba(
				dstU32,
				srcBytes,
				width,
				height,
				bpp,
				stride,
				pal32,
				0,
				0,
				0,
				0,
				topDown ? HOT_DIB_FLAG_TOP_DOWN : 0,
			) > 0
		) {
			surface.dirty = true;
			return true;
		}

		if (bpp === 8) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + col;
					dstU32[dIdx] = off < memLen ? pal32[memU8[off]] : 0xff00_0000;
				}
			}
		} else if (bpp === 4) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + (col >>> 1);
					const byte = off < memLen ? memU8[off] : 0;
					const idx = (col & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					dstU32[dIdx] = pal32[idx];
				}
			}
		} else if (bpp === 1) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + (col >>> 3);
					const byte = off < memLen ? memU8[off] : 0;
					const idx = (byte >>> (7 - (col & 7))) & 1;
					dstU32[dIdx] = pal32[idx];
				}
			}
		}
		surface.dirty = true;
		return true;
	}

	// Copy guest DIB section pixel memory (dibBitsAddr) into the selected bitmap's RGBA surface.
	syncDibSection(
		hdc: number,
		mem: GuestMemory,
		subX?: number,
		subY?: number,
		subW?: number,
		subH?: number,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		return this.syncDibSectionBitmap(dc.selectedBitmap, mem, dc, subX, subY, subW, subH);
	}

	// Write a DIB section bitmap's RGBA surface back to guest memory (dibBitsAddr) so GDI drawing
	// on a DIB section persists across subsequent syncDibSection() calls and direct pvBits reads.
	flushDibSectionBitmapToMem(hbm: number, mem: GuestMemory): boolean {
		const obj = this.getObject(hbm);
		if (!obj || obj.kind !== 'bitmap' || !obj.dibBitsAddr) return false;

		const surface = obj.surface;
		const width = surface.width;
		const height = surface.height;
		const bpp = obj.bpp || 32;
		const topDown = obj.dibTopDown === true;
		const stride = (((width * bpp + 31) >>> 5) << 2);
		const baseBits = obj.dibBitsAddr >>> 0;
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const srcU32 = getSurfaceU32(surface);

		if (bpp === 32) {
			const bf = obj.dibBitfields;
			if (!bf && (baseBits & 3) === 0 && (stride & 3) === 0 && baseBits + height * stride <= memLen) {
				const memU32 = mem.u32;
				const baseU32 = baseBits >>> 2;
				const strideU32 = stride >>> 2;
				for (let row = 0; row < height; row++) {
					const memRow = topDown ? row : height - 1 - row;
					let sIdx = row * width;
					let dIdx = baseU32 + memRow * strideU32;
					const sEnd = sIdx + width;
					for (; sIdx < sEnd; sIdx++, dIdx++) {
						const px = srcU32[sIdx];
						memU32[dIdx] = ((px & 0xff00_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16)) >>> 0;
					}
				}
				return true;
			}
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				if (rowAddr + width * 4 > memLen) continue;
				let sIdx = row * width;
				for (let col = 0; col < width; col++, sIdx++) {
					const px = srcU32[sIdx];
					const off = rowAddr + (col << 2);
					if (bf) {
						const v =
							(GdiEngine.packBitfieldChannel(px & 0xff, bf.rMask) |
								GdiEngine.packBitfieldChannel((px >>> 8) & 0xff, bf.gMask) |
								GdiEngine.packBitfieldChannel((px >>> 16) & 0xff, bf.bMask)) >>>
							0;
						memU8[off] = v & 0xff;
						memU8[off + 1] = (v >>> 8) & 0xff;
						memU8[off + 2] = (v >>> 16) & 0xff;
						memU8[off + 3] = (v >>> 24) & 0xff;
					} else {
						memU8[off] = (px >>> 16) & 0xff;
						memU8[off + 1] = (px >>> 8) & 0xff;
						memU8[off + 2] = px & 0xff;
						memU8[off + 3] = (px >>> 24) & 0xff;
					}
				}
			}
			return true;
		}

		if (bpp === 24) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				if (rowAddr + width * 3 > memLen) continue;
				let sIdx = row * width;
				for (let col = 0; col < width; col++, sIdx++) {
					const px = srcU32[sIdx];
					const off = rowAddr + col * 3;
					memU8[off] = (px >>> 16) & 0xff;
					memU8[off + 1] = (px >>> 8) & 0xff;
					memU8[off + 2] = px & 0xff;
				}
			}
			return true;
		}

		if (bpp === 16 || bpp === 15) {
			const bf = bpp === 16 ? obj.dibBitfields : undefined;
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				if (rowAddr + width * 2 > memLen) continue;
				let sIdx = row * width;
				for (let col = 0; col < width; col++, sIdx++) {
					const px = srcU32[sIdx];
					let v: number;
					if (bf) {
						v =
							(GdiEngine.packBitfieldChannel(px & 0xff, bf.rMask) |
								GdiEngine.packBitfieldChannel((px >>> 8) & 0xff, bf.gMask) |
								GdiEngine.packBitfieldChannel((px >>> 16) & 0xff, bf.bMask)) &
							0xffff;
					} else {
						const r5 = (px & 0xff) >>> 3;
						const g5 = ((px >>> 8) & 0xff) >>> 3;
						const b5 = ((px >>> 16) & 0xff) >>> 3;
						v = (r5 << 10) | (g5 << 5) | b5;
					}
					const off = rowAddr + (col << 1);
					memU8[off] = v & 0xff;
					memU8[off + 1] = (v >>> 8) & 0xff;
				}
			}
			return true;
		}

		const pal = obj.dibPalette;
		const maxIdx = bpp === 1 ? 2 : bpp === 4 ? 16 : 256;
		let lastPx = -1;
		let lastIdx = 0;
		const nearestIndex = (px: number): number => {
			if (px === lastPx) return lastIdx;
			const r = px & 0xff;
			const g = (px >>> 8) & 0xff;
			const b = (px >>> 16) & 0xff;
			let best = 0;
			if (!pal) {
				best = bpp === 1 ? (r + g + b >= 384 ? 1 : 0) : Math.min(maxIdx - 1, Math.round((r * 77 + g * 150 + b * 29) >>> 8));
			} else {
				let bestDist = 0x7fff_ffff;
				for (let i = 0; i < maxIdx; i++) {
					const p = pal[i];
					const dr = r - (p & 0xff);
					const dg = g - ((p >>> 8) & 0xff);
					const db = b - ((p >>> 16) & 0xff);
					const dist = dr * dr + dg * dg + db * db;
					if (dist === 0) {
						best = i;
						break;
					}
					if (dist < bestDist) {
						bestDist = dist;
						best = i;
					}
				}
			}
			lastPx = px;
			lastIdx = best;
			return best;
		};

		if (bpp === 8) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				if (rowAddr + width > memLen) continue;
				let sIdx = row * width;
				for (let col = 0; col < width; col++, sIdx++) {
					memU8[rowAddr + col] = nearestIndex(srcU32[sIdx]);
				}
			}
		} else if (bpp === 4) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				if (rowAddr + stride > memLen) continue;
				memU8.fill(0, rowAddr, rowAddr + stride);
				let sIdx = row * width;
				for (let col = 0; col < width; col++, sIdx++) {
					const idx = nearestIndex(srcU32[sIdx]) & 0x0f;
					const off = rowAddr + (col >>> 1);
					if ((col & 1) === 0) memU8[off] = (memU8[off] & 0x0f) | (idx << 4);
					else memU8[off] = (memU8[off] & 0xf0) | idx;
				}
			}
		} else if (bpp === 1) {
			for (let row = 0; row < height; row++) {
				const memRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				if (rowAddr + stride > memLen) continue;
				memU8.fill(0, rowAddr, rowAddr + stride);
				let sIdx = row * width;
				for (let col = 0; col < width; col++, sIdx++) {
					if (nearestIndex(srcU32[sIdx]) & 1) {
						memU8[rowAddr + (col >>> 3)] |= 1 << (7 - (col & 7));
					}
				}
			}
		}
		return true;
	}

	flushDibSectionToMem(hdc: number, mem: GuestMemory): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		return this.flushDibSectionBitmapToMem(dc.selectedBitmap, mem);
	}

	// Build a 256-entry packed ABGR palette from a BITMAPINFO header (used by CreateDIBSection).
	buildDibPaletteFromBmi(mem: GuestMemory, bmiAddr: number, usage = 0, hdc = 0): Uint32Array | undefined {
		if (bmiAddr === 0) return undefined;
		const biSize = mem.readU32(bmiAddr);
		if (biSize < 12) return undefined;
		const bpp = biSize === 12 ? mem.readU16(bmiAddr + 10) : mem.readU16(bmiAddr + 14);
		if (bpp > 8) return undefined;
		const clrUsed = biSize >= 40 ? mem.readU32(bmiAddr + 32) : 0;
		const maxEntries = 1 << bpp;
		const paletteCount = clrUsed > 0 ? Math.min(maxEntries, clrUsed) : maxEntries;
		const paletteOffset = (bmiAddr + biSize) >>> 0;
		const entrySize = biSize === 12 ? 3 : 4;
		const dc = hdc !== 0 ? this.dcs.get(hdc >>> 0) : undefined;
		const pal = this.resolveDibPalette32(mem, paletteOffset, paletteCount, entrySize, 256, bpp, usage, dc);
		return pal;
	}

	createRectRgn(left: number, top: number, right: number, bottom: number): number {
		const handle = this.allocHandle();
		const l = Math.min(left | 0, right | 0);
		const t = Math.min(top | 0, bottom | 0);
		const r = Math.max(left | 0, right | 0);
		const b = Math.max(top | 0, bottom | 0);
		this.objects.set(handle, {
			handle,
			kind: 'region',
			rects: l < r && t < b ? [{ left: l, top: t, right: r, bottom: b }] : [],
			stock: false,
		});
		return handle;
	}

	setRectRgn(hrgn: number, left: number, top: number, right: number, bottom: number): boolean {
		const obj = this.objects.get(hrgn >>> 0);
		if (!obj || obj.kind !== 'region') return false;
		const l = Math.min(left | 0, right | 0);
		const t = Math.min(top | 0, bottom | 0);
		const r = Math.max(left | 0, right | 0);
		const b = Math.max(top | 0, bottom | 0);
		obj.rects = l < r && t < b ? [{ left: l, top: t, right: r, bottom: b }] : [];
		return true;
	}

	combineRgn(dest: number, src1: number, src2: number, mode: number): number {
		const destObj = this.objects.get(dest >>> 0);
		const src1Obj = this.objects.get(src1 >>> 0);
		if (!destObj || destObj.kind !== 'region' || !src1Obj || src1Obj.kind !== 'region') {
			return RGN_ERROR;
		}
		if (mode === RGN_COPY) {
			destObj.rects = combineRectSets(src1Obj.rects, [], RGN_COPY);
			return getRegionComplexity(destObj.rects);
		}
		if (mode !== RGN_AND && mode !== RGN_OR && mode !== RGN_XOR && mode !== RGN_DIFF) {
			return RGN_ERROR;
		}
		const src2Obj = this.objects.get(src2 >>> 0);
		if (!src2Obj || src2Obj.kind !== 'region') {
			return RGN_ERROR;
		}
		destObj.rects = combineRectSets(src1Obj.rects, src2Obj.rects, mode);
		return getRegionComplexity(destObj.rects);
	}

	fillRgn(hdc: number, hrgn: number, hbrush: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const rgnObj = this.objects.get(hrgn >>> 0);
		if (!rgnObj || rgnObj.kind !== 'region') return false;
		for (let i = 0; i < rgnObj.rects.length; i++) {
			const r = rgnObj.rects[i];
			this.fillRect(hdc, r.left, r.top, r.right, r.bottom, hbrush);
		}
		return true;
	}

	deleteObject(handle: number): boolean {
		const obj = this.objects.get(handle >>> 0);
		if (!obj) return false;
		if (!obj.stock) {
			this.objects.delete(handle >>> 0);
		}
		return true;
	}

	selectObject(hdc: number, hObj: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		const obj = this.getObject(hObj);
		if (!dc || !obj) return 0;
		switch (obj.kind) {
			case 'brush': {
				const prev = dc.selectedBrush;
				dc.selectedBrush = obj.handle;
				return prev;
			}
			case 'pen': {
				const prev = dc.selectedPen;
				dc.selectedPen = obj.handle;
				return prev;
			}
			case 'font': {
				const prev = dc.selectedFont;
				dc.selectedFont = obj.handle;
				return prev;
			}
			case 'bitmap': {
				if (!dc.isMemoryDc) return 0;
				const prev = dc.selectedBitmap;
				dc.selectedBitmap = obj.handle;
				return prev;
			}
			case 'palette': {
				const prev = dc.selectedPalette;
				dc.selectedPalette = obj.handle;
				return prev;
			}
			case 'region': {
				return this.applyRegionToDcClip(dc, obj.rects);
			}
		}
	}

	private applyRegionToDcClip(dc: GdiDc, rects: ReadonlyArray<GdiRect>): number {
		if (rects.length === 0) {
			dc.clipRect = { left: 0, top: 0, right: 0, bottom: 0 };
			dc.clipRects = [];
			return NULLREGION;
		}
		if (rects.length === 1) {
			dc.clipRect = { ...rects[0] };
			dc.clipRects = null;
			return SIMPLEREGION;
		}
		dc.clipRect = getRectsBoundingBox(rects);
		dc.clipRects = rects.map((r) => ({ ...r }));
		return COMPLEXREGION;
	}

	selectClipRgn(hdc: number, hrgn: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return RGN_ERROR;
		if (hrgn === 0) {
			dc.clipRect = null;
			dc.clipRects = null;
			return SIMPLEREGION;
		}
		const obj = this.objects.get(hrgn >>> 0);
		if (!obj || obj.kind !== 'region') return RGN_ERROR;
		return this.applyRegionToDcClip(dc, obj.rects);
	}

	intersectClipRect(hdc: number, left: number, top: number, right: number, bottom: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return RGN_ERROR;
		const r: GdiRect = { left: left | 0, top: top | 0, right: right | 0, bottom: bottom | 0 };
		if (dc.clipRects) {
			const next = combineRectSets(dc.clipRects, [r], RGN_AND);
			return this.applyRegionToDcClip(dc, next);
		}
		if (!dc.clipRect) {
			dc.clipRect = r;
		} else {
			dc.clipRect = {
				left: Math.max(dc.clipRect.left, r.left),
				top: Math.max(dc.clipRect.top, r.top),
				right: Math.min(dc.clipRect.right, r.right),
				bottom: Math.min(dc.clipRect.bottom, r.bottom),
			};
		}
		return dc.clipRect.left < dc.clipRect.right && dc.clipRect.top < dc.clipRect.bottom ? SIMPLEREGION : NULLREGION;
	}

	excludeClipRect(hdc: number, left: number, top: number, right: number, bottom: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return RGN_ERROR;
		const surface = this.getActiveSurface(dc);
		if (!surface) return RGN_ERROR;
		const exL = Math.min(this.tx(dc, left), this.tx(dc, right));
		const exT = Math.min(this.ty(dc, top), this.ty(dc, bottom));
		const exR = Math.max(this.tx(dc, left), this.tx(dc, right));
		const exB = Math.max(this.ty(dc, top), this.ty(dc, bottom));
		const currentRects: GdiRect[] = dc.clipRects
			? dc.clipRects
			: dc.clipRect
				? [dc.clipRect]
				: [{ left: 0, top: 0, right: surface.width, bottom: surface.height }];
		if (exL >= exR || exT >= exB) {
			return getRegionComplexity(currentRects);
		}
		const next = combineRectSets(currentRects, [{ left: exL, top: exT, right: exR, bottom: exB }], RGN_DIFF);
		return this.applyRegionToDcClip(dc, next);
	}

	lpToDp(hdc: number, points: GdiPoint[]): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		for (let i = 0; i < points.length; i++) {
			points[i].x = this.tx(dc, points[i].x);
			points[i].y = this.ty(dc, points[i].y);
		}
		return true;
	}

	dpToLp(hdc: number, points: GdiPoint[]): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		for (let i = 0; i < points.length; i++) {
			points[i].x = (points[i].x | 0) - dc.viewportOrgX + dc.windowOrgX;
			points[i].y = (points[i].y | 0) - dc.viewportOrgY + dc.windowOrgY;
		}
		return true;
	}

	offsetViewportOrgEx(hdc: number, dx: number, dy: number): { prevX: number; prevY: number } | null {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return null;
		const prevX = dc.viewportOrgX;
		const prevY = dc.viewportOrgY;
		dc.viewportOrgX = (dc.viewportOrgX + (dx | 0)) | 0;
		dc.viewportOrgY = (dc.viewportOrgY + (dy | 0)) | 0;
		return { prevX, prevY };
	}

	offsetWindowOrgEx(hdc: number, dx: number, dy: number): { prevX: number; prevY: number } | null {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return null;
		const prevX = dc.windowOrgX;
		const prevY = dc.windowOrgY;
		dc.windowOrgX = (dc.windowOrgX + (dx | 0)) | 0;
		dc.windowOrgY = (dc.windowOrgY + (dy | 0)) | 0;
		return { prevX, prevY };
	}

	// -------------------------------------------------------------------------
	// Coordinate & clipping helpers
	// -------------------------------------------------------------------------
	private tx(dc: GdiDc, x: number): number {
		return (x | 0) - dc.windowOrgX + dc.viewportOrgX;
	}

	private ty(dc: GdiDc, y: number): number {
		return (y | 0) - dc.windowOrgY + dc.viewportOrgY;
	}

	private getClipBounds(dc: GdiDc, surface: GdiSurface): GdiRect {
		if (!dc.clipRect) {
			return { left: 0, top: 0, right: surface.width, bottom: surface.height };
		}
		return {
			left: Math.max(0, dc.clipRect.left),
			top: Math.max(0, dc.clipRect.top),
			right: Math.min(surface.width, dc.clipRect.right),
			bottom: Math.min(surface.height, dc.clipRect.bottom),
		};
	}

	private plotPixelClipped(surface: GdiSurface, clip: GdiRect, x: number, y: number, r: number, g: number, b: number): void {
		if (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom) return;
		const off = (y * surface.width + x) * 4;
		surface.rgba[off] = r;
		surface.rgba[off + 1] = g;
		surface.rgba[off + 2] = b;
		surface.rgba[off + 3] = 255;
		surface.dirty = true;
	}

	private getBrushRgb(dc: GdiDc, brushHandle?: number): [number, number, number] | null {
		const obj = this.getObject(brushHandle !== undefined ? brushHandle : dc.selectedBrush);
		if (!obj || obj.kind !== 'brush' || obj.colorRef < 0 || obj.style === BS_NULL) return null;
		return colorRefToRgb(obj.colorRef);
	}

	private getBrushObj(dc: GdiDc, brushHandle?: number): GdiBrush | null {
		let handle = brushHandle !== undefined ? brushHandle >>> 0 : dc.selectedBrush;
		if (brushHandle !== undefined && handle >= 1 && handle <= WIN2K_SYS_COLORS.length) {
			handle = this.getSysColorBrush(handle - 1);
		}
		const obj = this.getObject(handle);
		if (!obj || obj.kind !== 'brush') return null;
		return obj;
	}

	private getPenObj(dc: GdiDc): GdiPen | null {
		const obj = this.getObject(dc.selectedPen);
		if (!obj || obj.kind !== 'pen' || obj.colorRef < 0 || obj.style === PS_NULL) return null;
		return obj;
	}

	private isClippedOut(dc: GdiDc, x: number, y: number): boolean {
		const rects = dc.clipRects;
		if (!rects) return false;
		for (let i = 0; i < rects.length; i++) {
			const r = rects[i];
			if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return false;
		}
		return true;
	}

	private sampleBrushPixel(brush: GdiBrush | null, x: number, y: number, dc?: GdiDc): [number, number, number] {
		if (!brush || brush.colorRef < 0) return [0, 0, 0];
		if (brush.style === BS_PATTERN && brush.pattern) {
			const pw = brush.pattern.width;
			const ph = brush.pattern.height;
			const px = ((x % pw) + pw) % pw;
			const py = ((y % ph) + ph) % ph;
			const off = (py * pw + px) * 4;
			if (brush.patternMono && dc) {
				// Win32 GDI 1-bpp monochrome pattern brush: 0 (black) maps to dc.textColor, 1 (white) maps to dc.bkColor
				const isZero =
					brush.pattern.rgba[off] === 0 &&
					brush.pattern.rgba[off + 1] === 0 &&
					brush.pattern.rgba[off + 2] === 0;
				return colorRefToRgb(isZero ? dc.textColor : dc.bkColor);
			}
			return [brush.pattern.rgba[off], brush.pattern.rgba[off + 1], brush.pattern.rgba[off + 2]];
		}
		if (brush.style === BS_HATCHED) {
			if (isHatchForeground(brush.hatch, x, y)) {
				return colorRefToRgb(brush.colorRef);
			}
			return colorRefToRgb(dc ? dc.bkColor : 0x00ff_ffff);
		}
		return colorRefToRgb(brush.colorRef);
	}

	private fillSpanWithBrush(
		dc: GdiDc,
		surface: GdiSurface,
		dstU32: Uint32Array,
		brush: GdiBrush,
		y: number,
		x0: number,
		x1: number,
	): void {
		if (x0 >= x1 || brush.colorRef < 0 || brush.style === BS_NULL) return;
		const rowOff = y * surface.width;
		const hasComplexClip = dc.clipRects !== null;

		if (brush.style === BS_PATTERN && brush.pattern) {
			const pat = brush.pattern;
			const pw = pat.width;
			const ph = pat.height;
			const patU32 = getSurfaceU32(pat);
			const py = ((y % ph) + ph) % ph;
			const patRowOff = py * pw;
			if (brush.patternMono) {
				const fgPacked = ((dc.textColor & 0x00ff_ffff) | 0xff00_0000) >>> 0;
				const bgPacked = ((dc.bkColor & 0x00ff_ffff) | 0xff00_0000) >>> 0;
				if (!hasComplexClip) {
					let px = ((x0 % pw) + pw) % pw;
					for (let x = x0; x < x1; x++) {
						const isZero = (patU32[patRowOff + px] & 0x00ff_ffff) === 0;
						dstU32[rowOff + x] = isZero ? fgPacked : bgPacked;
						if (++px === pw) px = 0;
					}
				} else {
					for (let x = x0; x < x1; x++) {
						if (this.isClippedOut(dc, x, y)) continue;
						const px = ((x % pw) + pw) % pw;
						const isZero = (patU32[patRowOff + px] & 0x00ff_ffff) === 0;
						dstU32[rowOff + x] = isZero ? fgPacked : bgPacked;
					}
				}
			} else if (!hasComplexClip) {
				let px = ((x0 % pw) + pw) % pw;
				for (let x = x0; x < x1; x++) {
					dstU32[rowOff + x] = (patU32[patRowOff + px] | 0xff00_0000) >>> 0;
					if (++px === pw) px = 0;
				}
			} else {
				for (let x = x0; x < x1; x++) {
					if (this.isClippedOut(dc, x, y)) continue;
					const px = ((x % pw) + pw) % pw;
					dstU32[rowOff + x] = (patU32[patRowOff + px] | 0xff00_0000) >>> 0;
				}
			}
			return;
		}

		if (brush.style === BS_HATCHED) {
			const fgPacked = ((brush.colorRef & 0x00ff_ffff) | 0xff00_0000) >>> 0;
			const opaque = dc.bkMode !== TRANSPARENT;
			const bgPacked = ((dc.bkColor & 0x00ff_ffff) | 0xff00_0000) >>> 0;
			for (let x = x0; x < x1; x++) {
				if (hasComplexClip && this.isClippedOut(dc, x, y)) continue;
				if (isHatchForeground(brush.hatch, x, y)) {
					dstU32[rowOff + x] = fgPacked;
				} else if (opaque) {
					dstU32[rowOff + x] = bgPacked;
				}
			}
			return;
		}

		const solidPacked = ((brush.colorRef & 0x00ff_ffff) | 0xff00_0000) >>> 0;
		if (!hasComplexClip) {
			dstU32.fill(solidPacked, rowOff + x0, rowOff + x1);
		} else {
			const rects = dc.clipRects!;
			for (let i = 0; i < rects.length; i++) {
				const cr = rects[i];
				if (y < cr.top || y >= cr.bottom) continue;
				const sx0 = x0 > cr.left ? x0 : cr.left;
				const sx1 = x1 < cr.right ? x1 : cr.right;
				if (sx0 < sx1) {
					dstU32.fill(solidPacked, rowOff + sx0, rowOff + sx1);
				}
			}
		}
	}

	private fillPolygonDevice(
		dc: GdiDc,
		surface: GdiSurface,
		clip: GdiRect,
		pts: ReadonlyArray<GdiPoint>,
	): void {
		const brush = this.getBrushObj(dc);
		if (!brush || brush.colorRef < 0 || brush.style === BS_NULL || pts.length < 3) return;
		let minY = pts[0].y;
		let maxY = pts[0].y;
		for (let i = 1; i < pts.length; i++) {
			if (pts[i].y < minY) minY = pts[i].y;
			if (pts[i].y > maxY) maxY = pts[i].y;
		}
		const yStart = Math.max(clip.top, minY);
		const yEnd = Math.min(clip.bottom - 1, maxY);
		if (yStart > yEnd) return;

		const intersections: number[] = [];
		const dstU32 = getSurfaceU32(surface);

		if (dc.clipRects === null && (brush.style === BS_SOLID || brush.style === BS_HATCHED)) {
			const fgPacked = ((brush.colorRef & 0x00ff_ffff) | 0xff00_0000) >>> 0;
			const bgPacked = ((dc.bkColor & 0x00ff_ffff) | 0xff00_0000) >>> 0;
			if (
				wasmGdiFillPolygon(
					dstU32,
					surface.width,
					clip,
					pts,
					brush.style,
					brush.hatch,
					fgPacked,
					bgPacked,
					dc.bkMode !== TRANSPARENT,
				)
			) {
				surface.dirty = true;
				return;
			}
		}

		for (let y = yStart; y <= yEnd; y++) {
			intersections.length = 0;
			const fy = y + 0.5;
			for (let i = 0; i < pts.length; i++) {
				const p1 = pts[i];
				const p2 = pts[(i + 1) % pts.length];
				if ((p1.y <= fy && p2.y > fy) || (p2.y <= fy && p1.y > fy)) {
					const t = (fy - p1.y) / (p2.y - p1.y);
					intersections.push(p1.x + t * (p2.x - p1.x));
				}
			}
			intersections.sort((a, b) => a - b);
			for (let i = 0; i + 1 < intersections.length; i += 2) {
				const x0 = Math.max(clip.left, Math.ceil(intersections[i]));
				const x1 = Math.min(clip.right, Math.floor(intersections[i + 1]) + 1);
				if (x0 < x1) {
					this.fillSpanWithBrush(dc, surface, dstU32, brush, y, x0, x1);
				}
			}
		}
		surface.dirty = true;
	}

	// -------------------------------------------------------------------------
	// Pixels & Lines
	// -------------------------------------------------------------------------
	setPixel(hdc: number, x: number, y: number, colorRef: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0xffff_ffff;
		const surface = this.getActiveSurface(dc);
		if (!surface) return 0xffff_ffff;
		const px = this.tx(dc, x);
		const py = this.ty(dc, y);
		const clip = this.getClipBounds(dc, surface);
		if (px < clip.left || px >= clip.right || py < clip.top || py >= clip.bottom || this.isClippedOut(dc, px, py)) {
			return 0xffff_ffff;
		}
		const c = colorRef & 0x00ff_ffff;
		const [r, g, b] = colorRefToRgb(c);
		this.plotPixelClipped(surface, clip, px, py, r, g, b);
		return c;
	}

	getPixel(hdc: number, x: number, y: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0xffff_ffff;
		const surface = this.getActiveSurface(dc);
		if (!surface) return 0xffff_ffff;
		const px = this.tx(dc, x);
		const py = this.ty(dc, y);
		if (px < 0 || px >= surface.width || py < 0 || py >= surface.height) {
			return 0xffff_ffff;
		}
		const off = (py * surface.width + px) * 4;
		return rgbToColorRef(surface.rgba[off], surface.rgba[off + 1], surface.rgba[off + 2]);
	}

	moveToEx(hdc: number, x: number, y: number): { prevX: number; prevY: number } | null {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return null;
		const prevX = dc.curX;
		const prevY = dc.curY;
		dc.curX = x | 0;
		dc.curY = y | 0;
		return { prevX, prevY };
	}

	private drawBresenhamLine(
		surface: GdiSurface,
		clip: GdiRect,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		r: number,
		g: number,
		b: number,
		width = 1,
		excludeEnd = false,
	): void {
		let cx = x0 | 0;
		let cy = y0 | 0;
		const ex = x1 | 0;
		const ey = y1 | 0;
		const rgba = packRgba(r, g, b);
		if (wasmGdiBresenhamLine(getSurfaceU32(surface), surface.width, clip, cx, cy, ex, ey, rgba, width, excludeEnd)) {
			surface.dirty = true;
			return;
		}
		const dx = Math.abs(ex - cx);
		const dy = Math.abs(ey - cy);
		const sx = cx < ex ? 1 : -1;
		const sy = cy < ey ? 1 : -1;
		let err = dx - dy;
		const half = Math.floor(width / 2);

		while (true) {
			if (excludeEnd && cx === ex && cy === ey) break;
			if (width <= 1) {
				this.plotPixelClipped(surface, clip, cx, cy, r, g, b);
			} else {
				for (let wy = -half; wy < width - half; wy++) {
					for (let wx = -half; wx < width - half; wx++) {
						this.plotPixelClipped(surface, clip, cx + wx, cy + wy, r, g, b);
					}
				}
			}
			if (cx === ex && cy === ey) break;
			const e2 = err * 2;
			if (e2 > -dy) {
				err -= dy;
				cx += sx;
			}
			if (e2 < dx) {
				err += dx;
				cy += sy;
			}
		}
	}

	lineTo(hdc: number, x: number, y: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const pen = this.getPenObj(dc);
		if (pen) {
			const [r, g, b] = colorRefToRgb(pen.colorRef);
			const clip = this.getClipBounds(dc, surface);
			this.drawBresenhamLine(
				surface,
				clip,
				this.tx(dc, dc.curX),
				this.ty(dc, dc.curY),
				this.tx(dc, x),
				this.ty(dc, y),
				r,
				g,
				b,
				pen.width,
				true,
			);
		}
		dc.curX = x | 0;
		dc.curY = y | 0;
		return true;
	}

	polyline(hdc: number, points: ReadonlyArray<{ x: number; y: number }>): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc || points.length < 2) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const pen = this.getPenObj(dc);
		if (!pen) return true;
		const [r, g, b] = colorRefToRgb(pen.colorRef);
		const clip = this.getClipBounds(dc, surface);
		const devPts = points.map((p) => ({ x: this.tx(dc, p.x), y: this.ty(dc, p.y) }));
		if (wasmGdiPolyline(getSurfaceU32(surface), surface.width, clip, devPts, packRgba(r, g, b), pen.width, false)) {
			surface.dirty = true;
			return true;
		}
		for (let i = 0; i < devPts.length - 1; i++) {
			this.drawBresenhamLine(
				surface,
				clip,
				devPts[i].x,
				devPts[i].y,
				devPts[i + 1].x,
				devPts[i + 1].y,
				r,
				g,
				b,
				pen.width,
				i < devPts.length - 2,
			);
		}
		return true;
	}

	polygon(hdc: number, points: ReadonlyArray<{ x: number; y: number }>): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc || points.length < 2) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const pts = points.map((p) => ({ x: this.tx(dc, p.x), y: this.ty(dc, p.y) }));

		// Scanline fill with current brush
		this.fillPolygonDevice(dc, surface, clip, pts);

		// Outline with current pen
		const pen = this.getPenObj(dc);
		if (pen) {
			const [r, g, b] = colorRefToRgb(pen.colorRef);
			if (wasmGdiPolyline(getSurfaceU32(surface), surface.width, clip, pts, packRgba(r, g, b), pen.width, true)) {
				surface.dirty = true;
				return true;
			}
			for (let i = 0; i < pts.length; i++) {
				const p1 = pts[i];
				const p2 = pts[(i + 1) % pts.length];
				this.drawBresenhamLine(surface, clip, p1.x, p1.y, p2.x, p2.y, r, g, b, pen.width, false);
			}
		}
		return true;
	}

	// -------------------------------------------------------------------------
	// Rectangles, RoundRect, Ellipse, Bevels
	// -------------------------------------------------------------------------
	private fillSurfaceRect(
		surface: GdiSurface,
		clip: GdiRect,
		left: number,
		top: number,
		right: number,
		bottom: number,
		r: number,
		g: number,
		b: number,
	): void {
		const x0 = Math.max(clip.left, Math.min(left, right));
		const y0 = Math.max(clip.top, Math.min(top, bottom));
		const x1 = Math.min(clip.right, Math.max(left, right));
		const y1 = Math.min(clip.bottom, Math.max(top, bottom));
		if (x0 >= x1 || y0 >= y1) return;
		const dstU32 = getSurfaceU32(surface);
		const packed = packRgba(r, g, b);
		const w = surface.width;
		if (x0 === 0 && x1 === w) {
			dstU32.fill(packed, y0 * w, y1 * w);
		} else {
			for (let y = y0; y < y1; y++) {
				const rowOff = y * w;
				dstU32.fill(packed, rowOff + x0, rowOff + x1);
			}
		}
		surface.dirty = true;
	}

	fillRect(hdc: number, left: number, top: number, right: number, bottom: number, hBrush: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const brush = this.getBrushObj(dc, hBrush);
		if (!brush || brush.colorRef < 0 || brush.style === BS_NULL) return true;
		const clip = this.getClipBounds(dc, surface);
		const l = Math.min(this.tx(dc, left), this.tx(dc, right));
		const t = Math.min(this.ty(dc, top), this.ty(dc, bottom));
		const r = Math.max(this.tx(dc, left), this.tx(dc, right));
		const b = Math.max(this.ty(dc, top), this.ty(dc, bottom));
		const x0 = Math.max(clip.left, l);
		const y0 = Math.max(clip.top, t);
		const x1 = Math.min(clip.right, r);
		const y1 = Math.min(clip.bottom, b);
		if (x0 >= x1 || y0 >= y1) return true;

		if (brush.style === BS_SOLID && !dc.clipRects) {
			const [cr, cg, cb] = colorRefToRgb(brush.colorRef);
			this.fillSurfaceRect(surface, clip, l, t, r, b, cr, cg, cb);
		} else if (brush.style === BS_HATCHED && !dc.clipRects) {
			const dstU32 = getSurfaceU32(surface);
			const fgPacked = ((brush.colorRef & 0x00ff_ffff) | 0xff00_0000) >>> 0;
			const bgPacked = ((dc.bkColor & 0x00ff_ffff) | 0xff00_0000) >>> 0;
			if (
				!wasmGdiHatchFillRect(
					dstU32,
					surface.width,
					x0,
					y0,
					x1,
					y1,
					brush.hatch,
					fgPacked,
					bgPacked,
					dc.bkMode !== TRANSPARENT,
				)
			) {
				for (let y = y0; y < y1; y++) {
					this.fillSpanWithBrush(dc, surface, dstU32, brush, y, x0, x1);
				}
			}
			surface.dirty = true;
		} else {
			const dstU32 = getSurfaceU32(surface);
			for (let y = y0; y < y1; y++) {
				this.fillSpanWithBrush(dc, surface, dstU32, brush, y, x0, x1);
			}
			surface.dirty = true;
		}
		return true;
	}

	drawFocusRect(hdc: number, left: number, top: number, right: number, bottom: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);
		const x0 = Math.min(l, r);
		const y0 = Math.min(t, b);
		const x1 = Math.max(l, r);
		const y1 = Math.max(t, b);
		if (x0 >= x1 || y0 >= y1) return true;

		const dstU32 = getSurfaceU32(surface);
		const w = surface.width;
		const xorPx = (x: number, y: number): void => {
			if (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom) return;
			if (((x + y) & 1) !== 0) return;
			if (this.isClippedOut(dc, x, y)) return;
			const idx = y * w + x;
			dstU32[idx] = ((dstU32[idx] ^ 0x00ff_ffff) | 0xff00_0000) >>> 0;
		};

		// Top and bottom edges
		for (let x = x0; x < x1; x++) {
			xorPx(x, y0);
			if (y1 - 1 > y0) xorPx(x, y1 - 1);
		}
		// Left and right edges excluding corners so no corner is XORed twice
		for (let y = y0 + 1; y < y1 - 1; y++) {
			xorPx(x0, y);
			if (x1 - 1 > x0) xorPx(x1 - 1, y);
		}
		surface.dirty = true;
		return true;
	}

	frameRect(hdc: number, left: number, top: number, right: number, bottom: number, hBrush: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const rgb = this.getBrushRgb(dc, hBrush);
		if (!rgb) return true;
		const clip = this.getClipBounds(dc, surface);
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);
		if (r <= l || b <= t) return true;
		const [cr, cg, cb] = rgb;
		this.fillSurfaceRect(surface, clip, l, t, r, t + 1, cr, cg, cb);
		this.fillSurfaceRect(surface, clip, l, b - 1, r, b, cr, cg, cb);
		this.fillSurfaceRect(surface, clip, l, t, l + 1, b, cr, cg, cb);
		this.fillSurfaceRect(surface, clip, r - 1, t, r, b, cr, cg, cb);
		return true;
	}

	invertRect(hdc: number, left: number, top: number, right: number, bottom: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const x0 = Math.max(clip.left, this.tx(dc, left));
		const y0 = Math.max(clip.top, this.ty(dc, top));
		const x1 = Math.min(clip.right, this.tx(dc, right));
		const y1 = Math.min(clip.bottom, this.ty(dc, bottom));
		if (x0 >= x1 || y0 >= y1) return true;
		const dstU32 = getSurfaceU32(surface);
		const w = surface.width;
		const span = x1 - x0;
		for (let y = y0; y < y1; y++) {
			let idx = y * w + x0;
			const end = idx + span;
			for (; idx < end; idx++) {
				dstU32[idx] = ((dstU32[idx] ^ 0x00ff_ffff) | 0xff00_0000) >>> 0;
			}
		}
		surface.dirty = true;
		return true;
	}

	rectangle(hdc: number, left: number, top: number, right: number, bottom: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);

		const brush = this.getBrushObj(dc);
		if (brush && brush.colorRef >= 0 && brush.style !== BS_NULL) {
			this.fillRect(hdc, left, top, right, bottom, dc.selectedBrush);
		}
		const pen = this.getPenObj(dc);
		if (pen && r > l && b > t) {
			const [cr, cg, cb] = colorRefToRgb(pen.colorRef);
			const w = Math.max(1, pen.width);
			this.fillSurfaceRect(surface, clip, l, t, r, t + w, cr, cg, cb);
			this.fillSurfaceRect(surface, clip, l, b - w, r, b, cr, cg, cb);
			this.fillSurfaceRect(surface, clip, l, t, l + w, b, cr, cg, cb);
			this.fillSurfaceRect(surface, clip, r - w, t, r, b, cr, cg, cb);
		}
		return true;
	}

	roundRect(
		hdc: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		elWidth: number,
		elHeight: number,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);
		const w = r - l;
		const h = b - t;
		if (w <= 0 || h <= 0) return true;

		const rx = Math.max(0, Math.min(Math.floor(elWidth / 2), Math.floor(w / 2)));
		const ry = Math.max(0, Math.min(Math.floor(elHeight / 2), Math.floor(h / 2)));

		const inside = (x: number, y: number): boolean => {
			if (x < l || x >= r || y < t || y >= b) return false;
			let dx = 0;
			let dy = 0;
			if (x < l + rx) dx = l + rx - x;
			else if (x >= r - rx) dx = x - (r - 1 - rx);
			if (y < t + ry) dy = t + ry - y;
			else if (y >= b - ry) dy = y - (b - 1 - ry);
			if (dx === 0 || dy === 0) return true;
			if (rx === 0 || ry === 0) return true;
			return (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1.05;
		};

		const brush = this.getBrushObj(dc);
		const pen = this.getPenObj(dc);
		const x0 = Math.max(clip.left, l);
		const y0 = Math.max(clip.top, t);
		const x1 = Math.min(clip.right, r);
		const y1 = Math.min(clip.bottom, b);

		const brushRgb = brush && brush.colorRef >= 0 && brush.style !== BS_NULL ? colorRefToRgb(brush.colorRef) : null;
		const penRgb = pen ? colorRefToRgb(pen.colorRef) : null;

		const brushPacked = brushRgb ? packRgba(brushRgb[0], brushRgb[1], brushRgb[2]) : null;
		const penPacked = penRgb ? packRgba(penRgb[0], penRgb[1], penRgb[2]) : null;
		if (wasmGdiRoundRect(getSurfaceU32(surface), surface.width, clip, l, t, r, b, elWidth, elHeight, brushPacked, penPacked)) {
			surface.dirty = true;
			return true;
		}

		for (let y = y0; y < y1; y++) {
			for (let x = x0; x < x1; x++) {
				if (!inside(x, y)) continue;
				const isEdge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
				if (isEdge && penRgb) {
					this.plotPixelClipped(surface, clip, x, y, penRgb[0], penRgb[1], penRgb[2]);
				} else if (brushRgb) {
					this.plotPixelClipped(surface, clip, x, y, brushRgb[0], brushRgb[1], brushRgb[2]);
				}
			}
		}
		return true;
	}

	ellipse(hdc: number, left: number, top: number, right: number, bottom: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);
		const cx = (l + r - 1) / 2;
		const cy = (t + b - 1) / 2;
		const rx = Math.max(0.5, (r - l) / 2);
		const ry = Math.max(0.5, (b - t) / 2);

		const inside = (x: number, y: number): boolean => {
			const dx = (x - cx) / rx;
			const dy = (y - cy) / ry;
			return dx * dx + dy * dy <= 1.0;
		};

		const brush = this.getBrushObj(dc);
		const pen = this.getPenObj(dc);
		const brushRgb = brush && brush.colorRef >= 0 && brush.style !== BS_NULL ? colorRefToRgb(brush.colorRef) : null;
		const penRgb = pen ? colorRefToRgb(pen.colorRef) : null;

		const brushPacked = brushRgb ? packRgba(brushRgb[0], brushRgb[1], brushRgb[2]) : null;
		const penPacked = penRgb ? packRgba(penRgb[0], penRgb[1], penRgb[2]) : null;
		if (wasmGdiEllipse(getSurfaceU32(surface), surface.width, clip, l, t, r, b, brushPacked, penPacked)) {
			surface.dirty = true;
			return true;
		}

		const x0 = Math.max(clip.left, l);
		const y0 = Math.max(clip.top, t);
		const x1 = Math.min(clip.right, r);
		const y1 = Math.min(clip.bottom, b);

		for (let y = y0; y < y1; y++) {
			for (let x = x0; x < x1; x++) {
				if (!inside(x, y)) continue;
				const isEdge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
				if (isEdge && penRgb) {
					this.plotPixelClipped(surface, clip, x, y, penRgb[0], penRgb[1], penRgb[2]);
				} else if (brushRgb) {
					this.plotPixelClipped(surface, clip, x, y, brushRgb[0], brushRgb[1], brushRgb[2]);
				}
			}
		}
		return true;
	}

	private computeArcPoints(
		dc: GdiDc,
		left: number,
		top: number,
		right: number,
		bottom: number,
		xStart: number,
		yStart: number,
		xEnd: number,
		yEnd: number,
	): { cx: number; cy: number; arcPts: GdiPoint[] } | null {
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);
		const x0 = Math.min(l, r);
		const y0 = Math.min(t, b);
		const x1 = Math.max(l, r);
		const y1 = Math.max(t, b);
		if (x1 <= x0 || y1 <= y0) return null;

		const cx = (x0 + x1 - 1) * 0.5;
		const cy = (y0 + y1 - 1) * 0.5;
		const rx = Math.max(0.5, (x1 - x0 - 1) * 0.5);
		const ry = Math.max(0.5, (y1 - y0 - 1) * 0.5);

		const sx = this.tx(dc, xStart);
		const sy = this.ty(dc, yStart);
		const ex = this.tx(dc, xEnd);
		const ey = this.ty(dc, yEnd);

		const twoPi = Math.PI * 2;
		let startAngle = Math.atan2(-(sy - cy) / ry, (sx - cx) / rx);
		if (startAngle < 0) startAngle += twoPi;
		let endAngle = Math.atan2(-(ey - cy) / ry, (ex - cx) / rx);
		if (endAngle < 0) endAngle += twoPi;

		let sweep = endAngle - startAngle;
		if (Math.abs(sweep) < 1e-6) {
			sweep = twoPi;
		} else if (sweep < 0) {
			sweep += twoPi;
		}

		const steps = Math.min(4096, Math.max(16, Math.ceil(sweep * Math.max(rx, ry) * 1.5)));
		const arcPts: GdiPoint[] = new Array(steps + 1);
		for (let i = 0; i <= steps; i++) {
			const angle = startAngle + (sweep * i) / steps;
			arcPts[i] = {
				x: Math.round(cx + rx * Math.cos(angle)),
				y: Math.round(cy - ry * Math.sin(angle)),
			};
		}
		return { cx: Math.round(cx), cy: Math.round(cy), arcPts };
	}

	arc(
		hdc: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		xStart: number,
		yStart: number,
		xEnd: number,
		yEnd: number,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const geom = this.computeArcPoints(dc, left, top, right, bottom, xStart, yStart, xEnd, yEnd);
		if (!geom) return true;
		const pen = this.getPenObj(dc);
		if (!pen) return true;
		const [r, g, b] = colorRefToRgb(pen.colorRef);
		const clip = this.getClipBounds(dc, surface);
		const { arcPts } = geom;
		for (let i = 0; i < arcPts.length - 1; i++) {
			this.drawBresenhamLine(
				surface,
				clip,
				arcPts[i].x,
				arcPts[i].y,
				arcPts[i + 1].x,
				arcPts[i + 1].y,
				r,
				g,
				b,
				pen.width,
				i < arcPts.length - 2,
			);
		}
		return true;
	}

	chord(
		hdc: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		xStart: number,
		yStart: number,
		xEnd: number,
		yEnd: number,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const geom = this.computeArcPoints(dc, left, top, right, bottom, xStart, yStart, xEnd, yEnd);
		if (!geom) return true;
		const clip = this.getClipBounds(dc, surface);
		const { arcPts } = geom;

		this.fillPolygonDevice(dc, surface, clip, arcPts);

		const pen = this.getPenObj(dc);
		if (pen) {
			const [r, g, b] = colorRefToRgb(pen.colorRef);
			for (let i = 0; i < arcPts.length - 1; i++) {
				this.drawBresenhamLine(
					surface,
					clip,
					arcPts[i].x,
					arcPts[i].y,
					arcPts[i + 1].x,
					arcPts[i + 1].y,
					r,
					g,
					b,
					pen.width,
					false,
				);
			}
			const first = arcPts[0];
			const last = arcPts[arcPts.length - 1];
			this.drawBresenhamLine(surface, clip, last.x, last.y, first.x, first.y, r, g, b, pen.width, false);
		}
		return true;
	}

	pie(
		hdc: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		xStart: number,
		yStart: number,
		xEnd: number,
		yEnd: number,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const geom = this.computeArcPoints(dc, left, top, right, bottom, xStart, yStart, xEnd, yEnd);
		if (!geom) return true;
		const clip = this.getClipBounds(dc, surface);
		const { cx, cy, arcPts } = geom;

		const wedgePts: GdiPoint[] = [{ x: cx, y: cy }, ...arcPts];
		this.fillPolygonDevice(dc, surface, clip, wedgePts);

		const pen = this.getPenObj(dc);
		if (pen) {
			const [r, g, b] = colorRefToRgb(pen.colorRef);
			for (let i = 0; i < arcPts.length - 1; i++) {
				this.drawBresenhamLine(
					surface,
					clip,
					arcPts[i].x,
					arcPts[i].y,
					arcPts[i + 1].x,
					arcPts[i + 1].y,
					r,
					g,
					b,
					pen.width,
					false,
				);
			}
			const first = arcPts[0];
			const last = arcPts[arcPts.length - 1];
			this.drawBresenhamLine(surface, clip, cx, cy, first.x, first.y, r, g, b, pen.width, false);
			this.drawBresenhamLine(surface, clip, cx, cy, last.x, last.y, r, g, b, pen.width, false);
		}
		return true;
	}

	private flattenCubicBezier(
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		x2: number,
		y2: number,
		x3: number,
		y3: number,
		out: GdiPoint[],
		depth = 0,
	): void {
		const ux = 3 * x1 - 2 * x0 - x3;
		const uy = 3 * y1 - 2 * y0 - y3;
		const vx = 3 * x2 - 2 * x3 - x0;
		const vy = 3 * y2 - 2 * y3 - y0;
		const d2 = Math.max(ux * ux, vx * vx) + Math.max(uy * uy, vy * vy);
		if (d2 <= 4.0 || depth >= 10) {
			out.push({ x: Math.round(x3), y: Math.round(y3) });
			return;
		}
		const x01 = (x0 + x1) * 0.5;
		const y01 = (y0 + y1) * 0.5;
		const x12 = (x1 + x2) * 0.5;
		const y12 = (y1 + y2) * 0.5;
		const x23 = (x2 + x3) * 0.5;
		const y23 = (y2 + y3) * 0.5;
		const x012 = (x01 + x12) * 0.5;
		const y012 = (y01 + y12) * 0.5;
		const x123 = (x12 + x23) * 0.5;
		const y123 = (y12 + y23) * 0.5;
		const x0123 = (x012 + x123) * 0.5;
		const y0123 = (y012 + y123) * 0.5;
		this.flattenCubicBezier(x0, y0, x01, y01, x012, y012, x0123, y0123, out, depth + 1);
		this.flattenCubicBezier(x0123, y0123, x123, y123, x23, y23, x3, y3, out, depth + 1);
	}

	private drawCubicBezierChain(dc: GdiDc, surface: GdiSurface, points: ReadonlyArray<GdiPoint>): void {
		const pen = this.getPenObj(dc);
		if (!pen) return;
		const [r, g, b] = colorRefToRgb(pen.colorRef);
		const clip = this.getClipBounds(dc, surface);
		const poly: GdiPoint[] = [{ x: this.tx(dc, points[0].x), y: this.ty(dc, points[0].y) }];
		for (let i = 0; i + 3 < points.length; i += 3) {
			const x0 = this.tx(dc, points[i].x);
			const y0 = this.ty(dc, points[i].y);
			const x1 = this.tx(dc, points[i + 1].x);
			const y1 = this.ty(dc, points[i + 1].y);
			const x2 = this.tx(dc, points[i + 2].x);
			const y2 = this.ty(dc, points[i + 2].y);
			const x3 = this.tx(dc, points[i + 3].x);
			const y3 = this.ty(dc, points[i + 3].y);
			this.flattenCubicBezier(x0, y0, x1, y1, x2, y2, x3, y3, poly, 0);
		}
		for (let i = 0; i < poly.length - 1; i++) {
			this.drawBresenhamLine(
				surface,
				clip,
				poly[i].x,
				poly[i].y,
				poly[i + 1].x,
				poly[i + 1].y,
				r,
				g,
				b,
				pen.width,
				i < poly.length - 2,
			);
		}
	}

	polyBezier(hdc: number, points: ReadonlyArray<GdiPoint>): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc || points.length < 4 || (points.length - 1) % 3 !== 0) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		this.drawCubicBezierChain(dc, surface, points);
		return true;
	}

	polyBezierTo(hdc: number, points: ReadonlyArray<GdiPoint>): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc || points.length < 3 || points.length % 3 !== 0) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const chain: GdiPoint[] = [{ x: dc.curX, y: dc.curY }, ...points];
		this.drawCubicBezierChain(dc, surface, chain);
		const last = points[points.length - 1];
		dc.curX = last.x | 0;
		dc.curY = last.y | 0;
		return true;
	}

	floodFill(hdc: number, x: number, y: number, crColor: number): boolean {
		return this.extFloodFill(hdc, x, y, crColor, FLOODFILLBORDER);
	}

	extFloodFill(hdc: number, x: number, y: number, crColor: number, fillType: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const sx = this.tx(dc, x);
		const sy = this.ty(dc, y);
		if (sx < clip.left || sx >= clip.right || sy < clip.top || sy >= clip.bottom || this.isClippedOut(dc, sx, sy)) {
			return false;
		}

		const brush = this.getBrushObj(dc);
		if (!brush || brush.colorRef < 0 || brush.style === BS_NULL) return true;

		const dstU32 = getSurfaceU32(surface);
		const w = surface.width;
		const targetRgb = crColor & 0x00ff_ffff;
		const seedRgb = dstU32[sy * w + sx] & 0x00ff_ffff;
		const isSurface = fillType === FLOODFILLSURFACE;
		if (isSurface ? seedRgb !== targetRgb : seedRgb === targetRgb) {
			return false;
		}

		const clipW = clip.right - clip.left;
		const clipH = clip.bottom - clip.top;
		if (clipW <= 0 || clipH <= 0) return false;

		const visited = new Uint8Array(clipW * clipH);
		const hasComplexClip = dc.clipRects !== null;
		const matches = (px: number, py: number): boolean => {
			const vIdx = (py - clip.top) * clipW + (px - clip.left);
			if (visited[vIdx]) return false;
			if (hasComplexClip && this.isClippedOut(dc, px, py)) return false;
			const rgb = dstU32[py * w + px] & 0x00ff_ffff;
			return isSurface ? rgb === targetRgb : rgb !== targetRgb;
		};

		const stack: number[] = [sx, sy];
		while (stack.length >= 2) {
			const cy = stack.pop()!;
			const cx = stack.pop()!;
			if (!matches(cx, cy)) continue;

			let lx = cx;
			while (lx > clip.left && matches(lx - 1, cy)) lx--;
			let rx = cx;
			while (rx + 1 < clip.right && matches(rx + 1, cy)) rx++;

			const vRowOff = (cy - clip.top) * clipW - clip.left;
			for (let px = lx; px <= rx; px++) {
				visited[vRowOff + px] = 1;
			}
			this.fillSpanWithBrush(dc, surface, dstU32, brush, cy, lx, rx + 1);

			if (cy > clip.top) {
				let inRun = false;
				for (let px = lx; px <= rx; px++) {
					if (matches(px, cy - 1)) {
						if (!inRun) {
							stack.push(px, cy - 1);
							inRun = true;
						}
					} else {
						inRun = false;
					}
				}
			}
			if (cy + 1 < clip.bottom) {
				let inRun = false;
				for (let px = lx; px <= rx; px++) {
					if (matches(px, cy + 1)) {
						if (!inRun) {
							stack.push(px, cy + 1);
							inRun = true;
						}
					} else {
						inRun = false;
					}
				}
			}
		}

		surface.dirty = true;
		return true;
	}

	gradientFill(
		hdc: number,
		vertices: ReadonlyArray<GdiTriVertex>,
		rects: ReadonlyArray<GdiGradientRect>,
		mode: number,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		if (mode !== GRADIENT_FILL_RECT_H && mode !== GRADIENT_FILL_RECT_V) return false;

		const clip = this.getClipBounds(dc, surface);
		const dstU32 = getSurfaceU32(surface);
		const w = surface.width;
		const hasComplexClip = dc.clipRects !== null;

		for (let i = 0; i < rects.length; i++) {
			const gr = rects[i];
			if (
				gr.upperLeft < 0 ||
				gr.upperLeft >= vertices.length ||
				gr.lowerRight < 0 ||
				gr.lowerRight >= vertices.length
			) {
				continue;
			}
			const v0 = vertices[gr.upperLeft];
			const v1 = vertices[gr.lowerRight];
			const x0 = this.tx(dc, v0.x);
			const y0 = this.ty(dc, v0.y);
			const x1 = this.tx(dc, v1.x);
			const y1 = this.ty(dc, v1.y);

			const left = Math.min(x0, x1);
			const right = Math.max(x0, x1);
			const top = Math.min(y0, y1);
			const bottom = Math.max(y0, y1);
			const cx0 = Math.max(clip.left, left);
			const cx1 = Math.min(clip.right, right);
			const cy0 = Math.max(clip.top, top);
			const cy1 = Math.min(clip.bottom, bottom);
			if (cx0 >= cx1 || cy0 >= cy1) continue;

			const r0 = (v0.red >>> 8) & 0xff;
			const g0 = (v0.green >>> 8) & 0xff;
			const b0 = (v0.blue >>> 8) & 0xff;
			const r1 = (v1.red >>> 8) & 0xff;
			const g1 = (v1.green >>> 8) & 0xff;
			const b1 = (v1.blue >>> 8) & 0xff;

			if (mode === GRADIENT_FILL_RECT_H) {
				const dx = x1 - x0;
				const denom = Math.abs(dx) > 1 ? (dx > 0 ? dx - 1 : dx + 1) : 1;
				const span = cx1 - cx0;
				const rowBuf = new Uint32Array(span);
				for (let j = 0; j < span; j++) {
					const x = cx0 + j;
					const rawT = dx === 0 ? 0 : (x - x0) / denom;
					const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
					const cr = Math.round(r0 + (r1 - r0) * t);
					const cg = Math.round(g0 + (g1 - g0) * t);
					const cb = Math.round(b0 + (b1 - b0) * t);
					rowBuf[j] = packRgba(cr, cg, cb);
				}
				if (!hasComplexClip) {
					for (let y = cy0; y < cy1; y++) {
						dstU32.set(rowBuf, y * w + cx0);
					}
				} else {
					for (let y = cy0; y < cy1; y++) {
						const rowOff = y * w;
						for (let j = 0; j < span; j++) {
							const x = cx0 + j;
							if (!this.isClippedOut(dc, x, y)) {
								dstU32[rowOff + x] = rowBuf[j];
							}
						}
					}
				}
			} else {
				const dy = y1 - y0;
				const denom = Math.abs(dy) > 1 ? (dy > 0 ? dy - 1 : dy + 1) : 1;
				for (let y = cy0; y < cy1; y++) {
					const rawT = dy === 0 ? 0 : (y - y0) / denom;
					const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
					const cr = Math.round(r0 + (r1 - r0) * t);
					const cg = Math.round(g0 + (g1 - g0) * t);
					const cb = Math.round(b0 + (b1 - b0) * t);
					const packed = packRgba(cr, cg, cb);
					const rowOff = y * w;
					if (!hasComplexClip) {
						dstU32.fill(packed, rowOff + cx0, rowOff + cx1);
					} else {
						for (let x = cx0; x < cx1; x++) {
							if (!this.isClippedOut(dc, x, y)) {
								dstU32[rowOff + x] = packed;
							}
						}
					}
				}
			}
		}
		surface.dirty = true;
		return true;
	}

	// Win95/Win2k 3D bevels (raised, sunken, etched, bump)
	drawEdge(hdc: number, rect: GdiRect, edge: number, flags: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);

		let l = this.tx(dc, rect.left);
		let t = this.ty(dc, rect.top);
		let r = this.tx(dc, rect.right);
		let b = this.ty(dc, rect.bottom);

		const cHi = colorRefToRgb(this.getSysColor(20)); // COLOR_3DHILIGHT (white)
		const cLt = colorRefToRgb(this.getSysColor(22)); // COLOR_3DLIGHT
		const cFace = colorRefToRgb(this.getSysColor(15)); // COLOR_3DFACE
		const cSh = colorRefToRgb(this.getSysColor(16)); // COLOR_3DSHADOW
		const cDk = colorRefToRgb(this.getSysColor(21)); // COLOR_3DDKSHADOW

		const drawRing = (tl: [number, number, number], br: [number, number, number]): void => {
			if (r <= l || b <= t) return;
			if (flags & BF_TOP) this.fillSurfaceRect(surface, clip, l, t, r, t + 1, tl[0], tl[1], tl[2]);
			if (flags & BF_LEFT) this.fillSurfaceRect(surface, clip, l, t, l + 1, b, tl[0], tl[1], tl[2]);
			if (flags & BF_BOTTOM) this.fillSurfaceRect(surface, clip, l, b - 1, r, b, br[0], br[1], br[2]);
			if (flags & BF_RIGHT) this.fillSurfaceRect(surface, clip, r - 1, t, r, b, br[0], br[1], br[2]);
			if (flags & BF_LEFT) l++;
			if (flags & BF_TOP) t++;
			if (flags & BF_RIGHT) r--;
			if (flags & BF_BOTTOM) b--;
		};

		if (flags & BF_FLAT) {
			drawRing(cSh, cSh);
		} else {
			if (edge & BDR_RAISEDOUTER) {
				drawRing((flags & BF_SOFT) ? cHi : cLt, cDk);
			} else if (edge & BDR_SUNKENOUTER) {
				drawRing(cSh, cHi);
			}
			if (edge & BDR_RAISEDINNER) {
				drawRing((flags & BF_SOFT) ? cLt : cHi, cSh);
			} else if (edge & BDR_SUNKENINNER) {
				drawRing(cDk, cLt);
			}
		}

		if (flags & BF_MIDDLE) {
			this.fillSurfaceRect(surface, clip, l, t, r, b, cFace[0], cFace[1], cFace[2]);
		}

		if (flags & BF_ADJUST) {
			rect.left = l - dc.viewportOrgX + dc.windowOrgX;
			rect.top = t - dc.viewportOrgY + dc.windowOrgY;
			rect.right = r - dc.viewportOrgX + dc.windowOrgX;
			rect.bottom = b - dc.viewportOrgY + dc.windowOrgY;
		}
		return true;
	}

	drawFrameControl(hdc: number, rect: GdiRect, type: number, state: number): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const pushed = (state & DFCS_PUSHED) !== 0;
		const checked = (state & DFCS_CHECKED) !== 0;

		if (type === DFC_BUTTON && (state & 0x1f) === DFCS_BUTTONPUSH) {
			this.drawEdge(hdc, { ...rect }, pushed ? EDGE_SUNKEN : EDGE_RAISED, BF_RECT | BF_MIDDLE);
			return true;
		}

		if (type === DFC_BUTTON && (state & 0x1f) === DFCS_BUTTONCHECK) {
			this.drawEdge(hdc, { ...rect }, EDGE_SUNKEN, BF_RECT);
			const l = this.tx(dc, rect.left) + 2;
			const t = this.ty(dc, rect.top) + 2;
			const r = this.tx(dc, rect.right) - 2;
			const b = this.ty(dc, rect.bottom) - 2;
			this.fillSurfaceRect(surface, clip, l, t, r, b, 255, 255, 255);
			if (checked) {
				const mx = Math.floor((l + r) / 2);
				const my = Math.floor((t + b) / 2);
				this.drawBresenhamLine(surface, clip, l + 1, my, mx, b - 2, 0, 0, 0, 1);
				this.drawBresenhamLine(surface, clip, mx, b - 2, r - 2, t + 1, 0, 0, 0, 1);
			}
			return true;
		}

		if (type === DFC_CAPTION || type === DFC_SCROLL) {
			this.drawEdge(hdc, { ...rect }, pushed ? EDGE_SUNKEN : EDGE_RAISED, BF_RECT | BF_MIDDLE);
			const l = this.tx(dc, rect.left);
			const t = this.ty(dc, rect.top);
			const r = this.tx(dc, rect.right);
			const b = this.ty(dc, rect.bottom);
			const cx = Math.floor((l + r) / 2);
			const cy = Math.floor((t + b) / 2);
			const sub = state & 0x0f;
			if (type === DFC_CAPTION && sub === DFCS_CAPTIONCLOSE) {
				this.drawBresenhamLine(surface, clip, cx - 3, cy - 3, cx + 3, cy + 3, 0, 0, 0, 1);
				this.drawBresenhamLine(surface, clip, cx + 3, cy - 3, cx - 3, cy + 3, 0, 0, 0, 1);
			} else if (type === DFC_SCROLL) {
				const c = (state & DFCS_INACTIVE) ? 128 : 0;
				if (sub === DFCS_SCROLLUP) {
					this.drawBresenhamLine(surface, clip, cx, cy - 2, cx - 3, cy + 1, c, c, c, 1);
					this.drawBresenhamLine(surface, clip, cx, cy - 2, cx + 3, cy + 1, c, c, c, 1);
				} else if (sub === DFCS_SCROLLDOWN) {
					this.drawBresenhamLine(surface, clip, cx, cy + 2, cx - 3, cy - 1, c, c, c, 1);
					this.drawBresenhamLine(surface, clip, cx, cy + 2, cx + 3, cy - 1, c, c, c, 1);
				} else if (sub === DFCS_SCROLLLEFT) {
					this.drawBresenhamLine(surface, clip, cx - 2, cy, cx + 1, cy - 3, c, c, c, 1);
					this.drawBresenhamLine(surface, clip, cx - 2, cy, cx + 1, cy + 3, c, c, c, 1);
				} else if (sub === DFCS_SCROLLRIGHT) {
					this.drawBresenhamLine(surface, clip, cx + 2, cy, cx - 1, cy - 3, c, c, c, 1);
					this.drawBresenhamLine(surface, clip, cx + 2, cy, cx - 1, cy + 3, c, c, c, 1);
				}
			}
			return true;
		}

		// Default button-like frame
		this.drawEdge(hdc, { ...rect }, pushed ? EDGE_SUNKEN : EDGE_RAISED, BF_RECT | BF_MIDDLE);
		return true;
	}

	/**
	 * Render a classic 3D toolbar button background for uxtheme!DrawThemeBackground
	 * (Toolbar / TP_BUTTON). Clears the full button rect so shifted (+1,+1) icons
	 * never leave stale pixels underneath, draws raised/sunken bevels, and fills
	 * checked buttons (TS_CHECKED=5, TS_HOTCHECKED=6) with the classic 50% dither
	 * checkerboard alternating COLOR_3DFACE and COLOR_3DHILIGHT.
	 */
	drawThemeToolbarButton(hdc: number, rect: GdiRect, stateId: number, clipRect?: GdiRect | null): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		let clip = this.getClipBounds(dc, surface);
		if (clipRect) {
			clip = {
				left: Math.max(clip.left, this.tx(dc, clipRect.left)),
				top: Math.max(clip.top, this.ty(dc, clipRect.top)),
				right: Math.min(clip.right, this.tx(dc, clipRect.right)),
				bottom: Math.min(clip.bottom, this.ty(dc, clipRect.bottom)),
			};
		}

		const l = this.tx(dc, rect.left);
		const t = this.ty(dc, rect.top);
		const r = this.tx(dc, rect.right);
		const b = this.ty(dc, rect.bottom);
		if (r <= l || b <= t) return true;

		const cHi = colorRefToRgb(this.getSysColor(20)); // COLOR_3DHILIGHT
		const cFace = colorRefToRgb(this.getSysColor(15)); // COLOR_3DFACE
		const cSh = colorRefToRgb(this.getSysColor(16)); // COLOR_3DSHADOW
		const cDk: [number, number, number] = [0, 0, 0];

		const isPressed = stateId === 3; // TS_PRESSED
		const isChecked = stateId === 5 || stateId === 6; // TS_CHECKED | TS_HOTCHECKED

		if (isPressed || isChecked) {
			// Sunken 3D bevel matching mspaint's classic toolbar button frame
			this.fillSurfaceRect(surface, clip, l, t, r, b, cHi[0], cHi[1], cHi[2]);
			this.fillSurfaceRect(surface, clip, l, t, r - 1, b - 1, cDk[0], cDk[1], cDk[2]);
			this.fillSurfaceRect(surface, clip, l + 1, t + 1, r - 1, b - 1, cFace[0], cFace[1], cFace[2]);
			this.fillSurfaceRect(surface, clip, l + 1, t + 1, r - 2, b - 2, cSh[0], cSh[1], cSh[2]);
			if (isChecked) {
				const x0 = Math.max(clip.left, l + 2);
				const y0 = Math.max(clip.top, t + 2);
				const x1 = Math.min(clip.right, r - 2);
				const y1 = Math.min(clip.bottom, b - 2);
				const dstU32 = getSurfaceU32(surface);
				const w = surface.width;
				const facePacked = ((this.getSysColor(15) & 0x00ff_ffff) | 0xff00_0000) >>> 0;
				const hiPacked = ((this.getSysColor(20) & 0x00ff_ffff) | 0xff00_0000) >>> 0;
				for (let y = y0; y < y1; y++) {
					const rowOff = y * w;
					for (let x = x0; x < x1; x++) {
						dstU32[rowOff + x] = ((x + y) & 1) === 0 ? facePacked : hiPacked;
					}
				}
				surface.dirty = true;
			} else {
				this.fillSurfaceRect(surface, clip, l + 2, t + 2, r - 2, b - 2, cFace[0], cFace[1], cFace[2]);
			}
		} else {
			// Raised 3D bevel matching mspaint's classic toolbar button frame
			this.fillSurfaceRect(surface, clip, l, t, r, b, cDk[0], cDk[1], cDk[2]);
			this.fillSurfaceRect(surface, clip, l, t, r - 1, b - 1, cHi[0], cHi[1], cHi[2]);
			this.fillSurfaceRect(surface, clip, l + 1, t + 1, r - 1, b - 1, cSh[0], cSh[1], cSh[2]);
			this.fillSurfaceRect(surface, clip, l + 1, t + 1, r - 2, b - 2, cFace[0], cFace[1], cFace[2]);
		}
		return true;
	}

	// -------------------------------------------------------------------------
	// Blitting: BitBlt, StretchBlt, PatBlt, TransparentBlt, DIBs
	// -------------------------------------------------------------------------
	// Fused single-pass SRCCOPY directly from an aligned 32bpp guest DIBSection
	// into a window surface, skipping the intermediate bitmap surface decode+copy.
	// Returns null when the fast path does not apply so the caller falls back to
	// syncDibSection + bitBlt.
	bitBltFromDibDirect(
		hdcDst: number,
		dx: number,
		dy: number,
		cx: number,
		cy: number,
		hdcSrc: number,
		sx: number,
		sy: number,
		rop: number,
		mem: GuestMemory,
	): boolean | null {
		if ((rop >>> 0) !== SRCCOPY || hdcSrc === 0 || hdcSrc === hdcDst) return null;
		const dstDc = this.dcs.get(hdcDst >>> 0);
		if (!dstDc || dstDc.isMemoryDc || dstDc.clipRects !== null) return null;
		const srcDc = this.dcs.get(hdcSrc >>> 0);
		if (!srcDc || this.isMonoDc(srcDc) || this.isMonoDc(dstDc)) return null;
		const srcObj = this.getObject(srcDc.selectedBitmap);
		if (!srcObj || srcObj.kind !== 'bitmap' || !srcObj.dibBitsAddr) return null;
		if ((srcObj.bpp || 32) !== 32 || srcObj.dibBitfields) return null;

		const srcW = srcObj.surface.width;
		const srcH = srcObj.surface.height;
		const baseBits = srcObj.dibBitsAddr >>> 0;
		const stride = srcW << 2;
		if ((baseBits & 3) !== 0 || baseBits + srcH * stride > mem.u8.length) return null;

		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return false;
		const w = cx | 0;
		const h = cy | 0;
		if (w <= 0 || h <= 0) return true;

		const clip = this.getClipBounds(dstDc, dstSurface);
		const x = this.tx(dstDc, dx);
		const y = this.ty(dstDc, dy);
		const srcOx = this.tx(srcDc, sx);
		const srcOy = this.ty(srcDc, sy);

		const rowStart = Math.max(0, clip.top - y, -srcOy);
		const rowEnd = Math.min(h, clip.bottom - y, srcH - srcOy);
		const colStart = Math.max(0, clip.left - x, -srcOx);
		const colEnd = Math.min(w, clip.right - x, srcW - srcOx);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const dstU32 = getSurfaceU32(dstSurface);
		const dstW = dstSurface.width;
		const memU32 = mem.u32;
		const baseU32 = baseBits >>> 2;
		const topDown = srcObj.dibTopDown === true;
		const span = colEnd - colStart;
		const dstCol0 = x + colStart;
		const srcCol0 = srcOx + colStart;

		if (
			!wasmSurfaceDib32ToRgbaBlit(
				memU32,
				baseU32,
				srcW,
				srcH,
				srcCol0,
				srcOy + rowStart,
				dstU32,
				dstW,
				dstCol0,
				y + rowStart,
				span,
				rowEnd - rowStart,
				topDown,
				true,
			)
		) {
			for (let row = rowStart; row < rowEnd; row++) {
				const sRow = srcOy + row;
				const memRow = topDown ? sRow : srcH - 1 - sRow;
				let sIdx = baseU32 + memRow * srcW + srcCol0;
				let dIdx = (y + row) * dstW + dstCol0;
				const dEnd = dIdx + span;
				for (; dIdx < dEnd; dIdx++, sIdx++) {
					const px = memU32[sIdx];
					dstU32[dIdx] = (((px & 0x0000_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16)) | 0xff00_0000) >>> 0;
				}
			}
		}
		dstSurface.dirty = true;
		return true;
	}

	bitBlt(
		hdcDst: number,
		dx: number,
		dy: number,
		cx: number,
		cy: number,
		hdcSrc: number,
		sx: number,
		sy: number,
		rop: number,
	): boolean {
		const dstDc = this.dcs.get(hdcDst >>> 0);
		if (!dstDc) return false;
		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return false;
		const clip = this.getClipBounds(dstDc, dstSurface);

		const x = this.tx(dstDc, dx);
		const y = this.ty(dstDc, dy);
		const w = cx | 0;
		const h = cy | 0;
		if (w <= 0 || h <= 0) return true;

		const ropU = rop >>> 0;
		const ropIdx = (ropU >>> 16) & 0xff;
		const hasComplexClip = dstDc.clipRects !== null;

		// Fast paths for common ROPs (when no complex region clipping is active)
		if (!hasComplexClip) {
			if (ropU === BLACKNESS) {
				this.fillSurfaceRect(dstSurface, clip, x, y, x + w, y + h, 0, 0, 0);
				return true;
			}
			if (ropU === WHITENESS) {
				this.fillSurfaceRect(dstSurface, clip, x, y, x + w, y + h, 255, 255, 255);
				return true;
			}
			if (ropU === DSTINVERT) {
				return this.invertRect(hdcDst, dx, dy, dx + w, dy + h);
			}
		}
		if (ropU === PATCOPY) {
			return this.fillRect(hdcDst, dx, dy, dx + w, dy + h, dstDc.selectedBrush);
		}

		const srcDc = hdcSrc !== 0 ? this.dcs.get(hdcSrc >>> 0) : undefined;
		const srcSurface = srcDc ? this.getActiveSurface(srcDc) : null;
		const srcMono = this.isMonoDc(srcDc);
		const dstMono = this.isMonoDc(dstDc);
		const needsMonoConv = srcDc !== undefined && srcMono !== dstMono;
		const srcOx = srcDc ? this.tx(srcDc, sx) : sx | 0;
		const srcOy = srcDc ? this.ty(srcDc, sy) : sy | 0;
		const brush = this.getBrushObj(dstDc);
		const isPatternBrush =
			brush !== null && ((brush.style === BS_PATTERN && brush.pattern !== undefined) || brush.style === BS_HATCHED);
		const solidPatRgb = brush && brush.colorRef >= 0 ? brush.colorRef & 0x00ff_ffff : 0;

		// Pre-clamp destination rect against clip bounds outside all loops
		const rowStart = Math.max(0, clip.top - y);
		const rowEnd = Math.min(h, clip.bottom - y);
		const colStart = Math.max(0, clip.left - x);
		const colEnd = Math.min(w, clip.right - x);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const dstU32 = getSurfaceU32(dstSurface);
		const dstW = dstSurface.width;

		// Fast path: PATINVERT (D ^ P) with solid brush
		if (!hasComplexClip && ropU === PATINVERT && !isPatternBrush) {
			const span = colEnd - colStart;
			const rows = rowEnd - rowStart;
			if (!hotGdiRop3Blt(dstU32, dstW, x + colStart, y + rowStart, span, rows, null, 0, 0, 0, ropIdx, solidPatRgb, false)) {
				for (let row = rowStart; row < rowEnd; row++) {
					let dIdx = (y + row) * dstW + (x + colStart);
					const dEnd = dIdx + span;
					for (; dIdx < dEnd; dIdx++) {
						dstU32[dIdx] = ((dstU32[dIdx] ^ solidPatRgb) | 0xff00_0000) >>> 0;
					}
				}
			}
			dstSurface.dirty = true;
			return true;
		}

		if (!hasComplexClip && ropU === SRCCOPY && srcSurface && !needsMonoConv) {
			const sRowStart = Math.max(rowStart, -srcOy);
			const sRowEnd = Math.min(rowEnd, srcSurface.height - srcOy);
			const sColStart = Math.max(colStart, -srcOx);
			const sColEnd = Math.min(colEnd, srcSurface.width - srcOx);
			if (sRowStart < sRowEnd && sColStart < sColEnd) {
				const span = sColEnd - sColStart;
				const srcW = srcSurface.width;
				if (srcSurface === dstSurface) {
					// Zero-allocation overlapping self-blit using copyWithin in safe row order
					const dy = y - srcOy;
					if (dy === 0 && x === srcOx) return true;
					if (dy > 0) {
						for (let row = sRowEnd - 1; row >= sRowStart; row--) {
							const dOff = (y + row) * dstW + (x + sColStart);
							const sOff = (srcOy + row) * srcW + (srcOx + sColStart);
							dstU32.copyWithin(dOff, sOff, sOff + span);
						}
					} else {
						for (let row = sRowStart; row < sRowEnd; row++) {
							const dOff = (y + row) * dstW + (x + sColStart);
							const sOff = (srcOy + row) * srcW + (srcOx + sColStart);
							dstU32.copyWithin(dOff, sOff, sOff + span);
						}
					}
				} else if (dstDc.isMemoryDc) {
					// Memory-to-memory SRCCOPY preserves 32bpp alpha for offscreen AlphaBlend composition
					const srcU32 = getSurfaceU32(srcSurface);
					for (let row = sRowStart; row < sRowEnd; row++) {
						const dOff = (y + row) * dstW + (x + sColStart);
						const sOff = (srcOy + row) * srcW + (srcOx + sColStart);
						dstU32.set(srcU32.subarray(sOff, sOff + span), dOff);
					}
				} else {
					// Window/display SRCCOPY forces opaque alpha (0xFF) so 32bpp BGRX DIBSections never turn invisible
					const srcU32 = getSurfaceU32(srcSurface);
					const sRows = sRowEnd - sRowStart;
					if (
						!wasmSurfaceSrccopyOpaque(
							srcU32,
							srcW,
							srcOx + sColStart,
							srcOy + sRowStart,
							dstU32,
							dstW,
							x + sColStart,
							y + sRowStart,
							span,
							sRows,
						) &&
						!hotGdiRop3Blt(dstU32, dstW, x + sColStart, y + sRowStart, span, sRows, srcU32, srcW, srcOx + sColStart, srcOy + sRowStart, ropIdx, 0, false)
					) {
						for (let row = sRowStart; row < sRowEnd; row++) {
							let dIdx = (y + row) * dstW + (x + sColStart);
							let sIdx = (srcOy + row) * srcW + (srcOx + sColStart);
							const dEnd = dIdx + span;
							for (; dIdx < dEnd; dIdx++, sIdx++) {
								dstU32[dIdx] = (srcU32[sIdx] | 0xff00_0000) >>> 0;
							}
						}
					}
				}
				dstSurface.dirty = true;
			}
			return true;
		}

		// Fast 32-bit paths for common binary source ROPs when clipped region lies inside srcSurface
		if (
			!hasComplexClip &&
			srcSurface &&
			!needsMonoConv &&
			srcOy + rowStart >= 0 &&
			srcOy + rowEnd <= srcSurface.height &&
			srcOx + colStart >= 0 &&
			srcOx + colEnd <= srcSurface.width &&
			(ropU === SRCPAINT ||
				ropU === SRCAND ||
				ropU === SRCINVERT ||
				ropU === NOTSRCCOPY ||
				ropU === SRCERASE ||
				ropU === NOTSRCERASE ||
				ropU === MERGEPAINT ||
				(ropU === MERGECOPY && !isPatternBrush))
		) {
			const srcW = srcSurface.width;
			const span = colEnd - colStart;
			const rows = rowEnd - rowStart;
			if (hotGdiRop3Blt(dstU32, dstW, x + colStart, y + rowStart, span, rows, getSurfaceU32(srcSurface), srcW, srcOx + colStart, srcOy + rowStart, ropIdx, solidPatRgb, false)) {
				dstSurface.dirty = true;
				return true;
			}
			const isSelf = srcSurface === dstSurface;
			const srcU32 = isSelf
				? this.snapshotSurfaceRectU32(dstU32, srcW, srcOx + colStart, srcOy + rowStart, span, rows)
				: getSurfaceU32(srcSurface);
			const sStride = isSelf ? span : srcW;
			for (let row = rowStart; row < rowEnd; row++) {
				let dIdx = (y + row) * dstW + (x + colStart);
				let sIdx = isSelf ? (row - rowStart) * sStride : (srcOy + row) * srcW + (srcOx + colStart);
				const dEnd = dIdx + span;
				if (ropU === SRCINVERT) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((dstU32[dIdx] ^ srcU32[sIdx]) | 0xff00_0000) >>> 0;
					}
				} else if (ropU === SRCAND) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((dstU32[dIdx] & srcU32[sIdx]) | 0xff00_0000) >>> 0;
					}
				} else if (ropU === SRCPAINT) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((dstU32[dIdx] | srcU32[sIdx]) | 0xff00_0000) >>> 0;
					}
				} else if (ropU === NOTSRCCOPY) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((~srcU32[sIdx]) | 0xff00_0000) >>> 0;
					}
				} else if (ropU === SRCERASE) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((srcU32[sIdx] & ~dstU32[dIdx]) | 0xff00_0000) >>> 0;
					}
				} else if (ropU === NOTSRCERASE) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((~(dstU32[dIdx] | srcU32[sIdx])) | 0xff00_0000) >>> 0;
					}
				} else if (ropU === MERGEPAINT) {
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((dstU32[dIdx] | ~srcU32[sIdx]) | 0xff00_0000) >>> 0;
					}
				} else {
					// MERGECOPY (S & P)
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						dstU32[dIdx] = ((srcU32[sIdx] & solidPatRgb) | 0xff00_0000) >>> 0;
					}
				}
			}
			dstSurface.dirty = true;
			return true;
		}

		// Bulk WASM ternary ROP3 fast path for any solid-pattern ROP when source is null or in-bounds
		if (
			!hasComplexClip &&
			!needsMonoConv &&
			!isPatternBrush &&
			(srcSurface === null ||
				(srcOy + rowStart >= 0 &&
					srcOy + rowEnd <= srcSurface.height &&
					srcOx + colStart >= 0 &&
					srcOx + colEnd <= srcSurface.width))
		) {
			const span = colEnd - colStart;
			const rows = rowEnd - rowStart;
			if (
				hotGdiRop3Blt(
					dstU32,
					dstW,
					x + colStart,
					y + rowStart,
					span,
					rows,
					srcSurface ? getSurfaceU32(srcSurface) : null,
					srcSurface ? srcSurface.width : 0,
					srcOx + colStart,
					srcOy + rowStart,
					ropIdx,
					solidPatRgb,
					ropU === SRCCOPY && dstDc.isMemoryDc,
				)
			) {
				dstSurface.dirty = true;
				return true;
			}
		}

		// Handle overlapping self-blits safely for general ternary ROP fallback using reusable scratch buffer
		const srcData = srcSurface === dstSurface && srcSurface
			? new Uint8ClampedArray(this.snapshotSurfaceU32(dstU32).buffer, 0, srcSurface.rgba.length)
			: srcSurface?.rgba ?? null;
		const solidPr = solidPatRgb & 0xff;
		const solidPg = (solidPatRgb >>> 8) & 0xff;
		const solidPb = (solidPatRgb >>> 16) & 0xff;
		const srcBkR = srcDc ? srcDc.bkColor & 0xff : 0;
		const srcBkG = srcDc ? (srcDc.bkColor >>> 8) & 0xff : 0;
		const srcBkB = srcDc ? (srcDc.bkColor >>> 16) & 0xff : 0;
		const dstTextR = dstDc.textColor & 0xff;
		const dstTextG = (dstDc.textColor >>> 8) & 0xff;
		const dstTextB = (dstDc.textColor >>> 16) & 0xff;
		const dstBkR = dstDc.bkColor & 0xff;
		const dstBkG = (dstDc.bkColor >>> 8) & 0xff;
		const dstBkB = (dstDc.bkColor >>> 16) & 0xff;

		// Match the !needsMonoConv SRCCOPY fast path: when a source-only SRCCOPY lies
		// completely outside the source bitmap (e.g. CE 1.0 shell32.exe blitting a 1x1
		// default mono stock bitmap after SelectObject(hdc, NULL)), leave destination intact.
		if (
			ropU === SRCCOPY &&
			srcSurface !== null &&
			(srcOx + colEnd <= 0 || srcOx + colStart >= srcSurface.width || srcOy + rowEnd <= 0 || srcOy + rowStart >= srcSurface.height)
		) {
			return true;
		}

		// General ternary ROP evaluator for all remaining ROPs
		let wrote = false;
		for (let row = rowStart; row < rowEnd; row++) {
			const dRow = y + row;
			const sRow = srcOy + row;
			const srcRowValid = srcSurface !== null && sRow >= 0 && sRow < srcSurface.height;
			for (let col = colStart; col < colEnd; col++) {
				const dCol = x + col;
				if (hasComplexClip && this.isClippedOut(dstDc, dCol, dRow)) continue;
				wrote = true;
				const sCol = srcOx + col;
				const dOff = (dRow * dstW + dCol) * 4;
				const dr = dstSurface.rgba[dOff];
				const dg = dstSurface.rgba[dOff + 1];
				const db = dstSurface.rgba[dOff + 2];

				let sr = 0;
				let sg = 0;
				let sb = 0;
				let sa = 255;
				if (srcRowValid && srcSurface && srcData && sCol >= 0 && sCol < srcSurface.width) {
					const sOff = (sRow * srcSurface.width + sCol) * 4;
					sr = srcData[sOff];
					sg = srcData[sOff + 1];
					sb = srcData[sOff + 2];
					sa = srcData[sOff + 3];
				}
				if (needsMonoConv) {
					if (dstMono) {
						// Win32 GDI color -> 1-bpp mono: src === srcDc.bkColor maps to white (1), all other pixels to black (0)
						const v = sr === srcBkR && sg === srcBkG && sb === srcBkB ? 255 : 0;
						sr = v;
						sg = v;
						sb = v;
					} else if (sr === 0 && sg === 0 && sb === 0) {
						// Win32 GDI 1-bpp mono -> color: 0 (black) maps to dstDc.textColor
						sr = dstTextR;
						sg = dstTextG;
						sb = dstTextB;
					} else {
						// Win32 GDI 1-bpp mono -> color: 1 (white) maps to dstDc.bkColor
						sr = dstBkR;
						sg = dstBkG;
						sb = dstBkB;
					}
					sa = 255;
				}
				let pr = solidPr;
				let pg = solidPg;
				let pb = solidPb;
				if (isPatternBrush) {
					[pr, pg, pb] = this.sampleBrushPixel(brush, dCol, dRow, dstDc);
				}

				dstSurface.rgba[dOff] = evalTernaryRopByte(ropIdx, dr, sr, pr);
				dstSurface.rgba[dOff + 1] = evalTernaryRopByte(ropIdx, dg, sg, pg);
				dstSurface.rgba[dOff + 2] = evalTernaryRopByte(ropIdx, db, sb, pb);
				dstSurface.rgba[dOff + 3] = ropU === SRCCOPY && dstDc.isMemoryDc && !needsMonoConv ? sa : 255;
			}
		}
		if (wrote) dstSurface.dirty = true;
		return true;
	}

	patBlt(hdc: number, x: number, y: number, w: number, h: number, rop: number): boolean {
		return this.bitBlt(hdc, x, y, w, h, 0, 0, 0, rop);
	}

	stretchBlt(
		hdcDst: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
		hdcSrc: number,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		rop: number,
	): boolean {
		if (dw === sw && dh === sh && dw > 0 && dh > 0) {
			return this.bitBlt(hdcDst, dx, dy, dw, dh, hdcSrc, sx, sy, rop);
		}
		const dstDc = this.dcs.get(hdcDst >>> 0);
		if (!dstDc) return false;
		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return false;
		const clip = this.getClipBounds(dstDc, dstSurface);

		const absDw = Math.abs(dw | 0);
		const absDh = Math.abs(dh | 0);
		if (absDw === 0 || absDh === 0) return true;

		const dstX0 = this.tx(dstDc, dw < 0 ? dx + dw : dx);
		const dstY0 = this.ty(dstDc, dh < 0 ? dy + dh : dy);
		const flipX = (dw < 0) !== (sw < 0);
		const flipY = (dh < 0) !== (sh < 0);

		const rowStart = Math.max(0, clip.top - dstY0);
		const rowEnd = Math.min(absDh, clip.bottom - dstY0);
		const colStart = Math.max(0, clip.left - dstX0);
		const colEnd = Math.min(absDw, clip.right - dstX0);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const srcDc = hdcSrc !== 0 ? this.dcs.get(hdcSrc >>> 0) : undefined;
		const srcSurface = srcDc ? this.getActiveSurface(srcDc) : null;
		const srcMono = this.isMonoDc(srcDc);
		const dstMono = this.isMonoDc(dstDc);
		const needsMonoConv = srcDc !== undefined && srcMono !== dstMono;
		const srcX0 = srcDc ? this.tx(srcDc, sw < 0 ? sx + sw : sx) : sx | 0;
		const srcY0 = srcDc ? this.ty(srcDc, sh < 0 ? sy + sh : sy) : sy | 0;
		const absSw = Math.max(1, Math.abs(sw | 0));
		const absSh = Math.max(1, Math.abs(sh | 0));

		const ropU = rop >>> 0;
		const ropIdx = (ropU >>> 16) & 0xff;
		const hasComplexClip = dstDc.clipRects !== null;
		const brush = this.getBrushObj(dstDc);
		const span = colEnd - colStart;
		const rows = rowEnd - rowStart;
		const dstW = dstSurface.width;
		const srcW = srcSurface ? srcSurface.width : 0;
		const isPatternBrush =
			brush !== null && ((brush.style === BS_PATTERN && brush.pattern !== undefined) || brush.style === BS_HATCHED);
		const solidPatRgb = brush && brush.colorRef >= 0 ? brush.colorRef & 0x00ff_ffff : 0;

		if (!hasComplexClip && !needsMonoConv && (ropU === SRCCOPY || !isPatternBrush)) {
			if (
				hotGdiStretchBlt(
					getSurfaceU32(dstSurface),
					dstW,
					dstX0 + colStart,
					dstY0 + rowStart,
					span,
					rows,
					srcSurface ? getSurfaceU32(srcSurface) : null,
					srcW,
					srcSurface ? srcSurface.height : 0,
					rowStart,
					colStart,
					absDw,
					absDh,
					absSw,
					absSh,
					srcX0,
					srcY0,
					flipX,
					flipY,
					ropIdx,
					solidPatRgb,
					ropU === SRCCOPY && dstDc.isMemoryDc,
				)
			) {
				dstSurface.dirty = true;
				return true;
			}
		}

		// Precompute horizontal source column mapping once per StretchBlt call using reusable scratch buffer
		const srcColMap = this.ensureScratchColMap(span);
		let allColsInBounds = srcSurface !== null;
		for (let i = 0; i < span; i++) {
			const col = colStart + i;
			const mappedCol = Math.floor((col * absSw) / absDw);
			const sCol = srcX0 + (flipX ? absSw - 1 - mappedCol : mappedCol);
			srcColMap[i] = sCol;
			if (sCol < 0 || sCol >= srcW) allColsInBounds = false;
		}

		if (!hasComplexClip && ropU === SRCCOPY && !needsMonoConv) {
			const dstU32 = getSurfaceU32(dstSurface);
			const srcU32 = srcSurface
				? srcSurface === dstSurface
					? this.snapshotSurfaceU32(dstU32)
					: getSurfaceU32(srcSurface)
				: null;
			const alphaMask = dstDc.isMemoryDc ? 0 : 0xff00_0000;
			for (let row = rowStart; row < rowEnd; row++) {
				const dRowOff = (dstY0 + row) * dstW + (dstX0 + colStart);
				const mappedRow = Math.floor((row * absSh) / absDh);
				const sRow = srcY0 + (flipY ? absSh - 1 - mappedRow : mappedRow);
				if (!srcSurface || !srcU32 || sRow < 0 || sRow >= srcSurface.height) {
					dstU32.fill(0xff00_0000, dRowOff, dRowOff + span);
					continue;
				}
				const sRowOff = sRow * srcW;
				if (allColsInBounds) {
					for (let i = 0; i < span; i++) {
						dstU32[dRowOff + i] = (srcU32[sRowOff + srcColMap[i]] | alphaMask) >>> 0;
					}
				} else {
					for (let i = 0; i < span; i++) {
						const sCol = srcColMap[i];
						dstU32[dRowOff + i] =
							sCol >= 0 && sCol < srcW ? ((srcU32[sRowOff + sCol] | alphaMask) >>> 0) : 0xff00_0000;
					}
				}
			}
			dstSurface.dirty = true;
			return true;
		}

		const srcData = srcSurface === dstSurface && srcSurface
			? new Uint8ClampedArray(this.snapshotSurfaceU32(getSurfaceU32(dstSurface)).buffer, 0, srcSurface.rgba.length)
			: srcSurface?.rgba ?? null;
		const solidPr = solidPatRgb & 0xff;
		const solidPg = (solidPatRgb >>> 8) & 0xff;
		const solidPb = (solidPatRgb >>> 16) & 0xff;
		const srcBkR = srcDc ? srcDc.bkColor & 0xff : 0;
		const srcBkG = srcDc ? (srcDc.bkColor >>> 8) & 0xff : 0;
		const srcBkB = srcDc ? (srcDc.bkColor >>> 16) & 0xff : 0;
		const dstTextR = dstDc.textColor & 0xff;
		const dstTextG = (dstDc.textColor >>> 8) & 0xff;
		const dstTextB = (dstDc.textColor >>> 16) & 0xff;
		const dstBkR = dstDc.bkColor & 0xff;
		const dstBkG = (dstDc.bkColor >>> 8) & 0xff;
		const dstBkB = (dstDc.bkColor >>> 16) & 0xff;

		let wrote = false;
		for (let row = rowStart; row < rowEnd; row++) {
			const dRow = dstY0 + row;
			const mappedRow = Math.floor((row * absSh) / absDh);
			const sRow = srcY0 + (flipY ? absSh - 1 - mappedRow : mappedRow);
			const sRowValid = srcSurface !== null && sRow >= 0 && sRow < srcSurface.height;

			for (let i = 0; i < span; i++) {
				const dCol = dstX0 + colStart + i;
				if (hasComplexClip && this.isClippedOut(dstDc, dCol, dRow)) continue;
				wrote = true;
				const sCol = srcColMap[i];

				let sr = 0;
				let sg = 0;
				let sb = 0;
				let sa = 255;
				if (sRowValid && srcSurface && srcData && sCol >= 0 && sCol < srcW) {
					const sOff = (sRow * srcW + sCol) * 4;
					sr = srcData[sOff];
					sg = srcData[sOff + 1];
					sb = srcData[sOff + 2];
					sa = srcData[sOff + 3];
				}
				if (needsMonoConv) {
					if (dstMono) {
						const v = sr === srcBkR && sg === srcBkG && sb === srcBkB ? 255 : 0;
						sr = v;
						sg = v;
						sb = v;
					} else if (sr === 0 && sg === 0 && sb === 0) {
						sr = dstTextR;
						sg = dstTextG;
						sb = dstTextB;
					} else {
						sr = dstBkR;
						sg = dstBkG;
						sb = dstBkB;
					}
					sa = 255;
				}

				const dOff = (dRow * dstW + dCol) * 4;
				let pr = solidPr;
				let pg = solidPg;
				let pb = solidPb;
				if (isPatternBrush) {
					[pr, pg, pb] = this.sampleBrushPixel(brush, dCol, dRow, dstDc);
				}
				dstSurface.rgba[dOff] = evalTernaryRopByte(ropIdx, dstSurface.rgba[dOff], sr, pr);
				dstSurface.rgba[dOff + 1] = evalTernaryRopByte(ropIdx, dstSurface.rgba[dOff + 1], sg, pg);
				dstSurface.rgba[dOff + 2] = evalTernaryRopByte(ropIdx, dstSurface.rgba[dOff + 2], sb, pb);
				dstSurface.rgba[dOff + 3] = ropU === SRCCOPY && dstDc.isMemoryDc && !needsMonoConv ? sa : 255;
			}
		}
		if (wrote) dstSurface.dirty = true;
		return true;
	}

	transparentBlt(
		hdcDst: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
		hdcSrc: number,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		crTransparent: number,
	): boolean {
		const dstDc = this.dcs.get(hdcDst >>> 0);
		const srcDc = this.dcs.get(hdcSrc >>> 0);
		if (!dstDc || !srcDc) return false;
		const dstSurface = this.getActiveSurface(dstDc);
		const srcSurface = this.getActiveSurface(srcDc);
		if (!dstSurface || !srcSurface) return false;
		if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return true;

		const clip = this.getClipBounds(dstDc, dstSurface);
		const keyRgb24 = crTransparent & 0x00ff_ffff;
		const dstX0 = this.tx(dstDc, dx);
		const dstY0 = this.ty(dstDc, dy);
		const srcX0 = this.tx(srcDc, sx);
		const srcY0 = this.ty(srcDc, sy);

		const dstU32 = getSurfaceU32(dstSurface);
		const dstW = dstSurface.width;
		const srcW = srcSurface.width;

		// Fast 1:1 unstretched path with pre-clamped source and destination bounds
		const hasComplexClip = dstDc.clipRects !== null;
		if (!hasComplexClip) {
			const tRowStart = Math.max(0, clip.top - dstY0);
			const tRowEnd = Math.min(dh, clip.bottom - dstY0);
			const tColStart = Math.max(0, clip.left - dstX0);
			const tColEnd = Math.min(dw, clip.right - dstX0);
			if (tRowStart >= tRowEnd || tColStart >= tColEnd) return true;
			if (
				hotGdiTransparentBlt(
					dstU32,
					dstW,
					dstX0 + tColStart,
					dstY0 + tRowStart,
					tColEnd - tColStart,
					tRowEnd - tRowStart,
					getSurfaceU32(srcSurface),
					srcW,
					srcSurface.height,
					tRowStart,
					tColStart,
					dw,
					dh,
					sw,
					sh,
					srcX0,
					srcY0,
					keyRgb24,
				)
			) {
				dstSurface.dirty = true;
				return true;
			}
		}
		if (!hasComplexClip && dw === sw && dh === sh) {
			const rowStart = Math.max(0, clip.top - dstY0, -srcY0);
			const rowEnd = Math.min(dh, clip.bottom - dstY0, srcSurface.height - srcY0);
			const colStart = Math.max(0, clip.left - dstX0, -srcX0);
			const colEnd = Math.min(dw, clip.right - dstX0, srcW - srcX0);
			if (rowStart < rowEnd && colStart < colEnd) {
				const span = colEnd - colStart;
				const rows = rowEnd - rowStart;
				const isSelf = srcSurface === dstSurface;
				const srcU32 = isSelf
					? this.snapshotSurfaceRectU32(dstU32, srcW, srcX0 + colStart, srcY0 + rowStart, span, rows)
					: getSurfaceU32(srcSurface);
				const sStride = isSelf ? span : srcW;
				let wrote = false;
				for (let row = rowStart; row < rowEnd; row++) {
					let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
					let sIdx = isSelf ? (row - rowStart) * sStride : (srcY0 + row) * srcW + (srcX0 + colStart);
					const dEnd = dIdx + span;
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						const px = srcU32[sIdx];
						if ((px & 0x00ff_ffff) !== keyRgb24) {
							dstU32[dIdx] = (px | 0xff00_0000) >>> 0;
							wrote = true;
						}
					}
				}
				if (wrote) dstSurface.dirty = true;
			}
			return true;
		}

		const rowStart = Math.max(0, clip.top - dstY0);
		const rowEnd = Math.min(dh, clip.bottom - dstY0);
		const colStart = Math.max(0, clip.left - dstX0);
		const colEnd = Math.min(dw, clip.right - dstX0);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const span = colEnd - colStart;
		const srcColMap = this.ensureScratchColMap(span);
		for (let i = 0; i < span; i++) {
			srcColMap[i] = srcX0 + Math.floor(((colStart + i) * sw) / dw);
		}
		const srcU32 = srcSurface === dstSurface ? this.snapshotSurfaceU32(dstU32) : getSurfaceU32(srcSurface);

		let wrote = false;
		for (let row = rowStart; row < rowEnd; row++) {
			const sRow = srcY0 + Math.floor((row * sh) / dh);
			if (sRow < 0 || sRow >= srcSurface.height) continue;
			const dRow = dstY0 + row;
			const dRowOff = dRow * dstW + (dstX0 + colStart);
			const sRowOff = sRow * srcW;
			for (let i = 0; i < span; i++) {
				if (hasComplexClip && this.isClippedOut(dstDc, dstX0 + colStart + i, dRow)) continue;
				const sCol = srcColMap[i];
				if (sCol < 0 || sCol >= srcW) continue;
				const px = srcU32[sRowOff + sCol];
				if ((px & 0x00ff_ffff) !== keyRgb24) {
					dstU32[dRowOff + i] = (px | 0xff00_0000) >>> 0;
					wrote = true;
				}
			}
		}
		if (wrote) dstSurface.dirty = true;
		return true;
	}

	alphaBlend(
		hdcDst: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
		hdcSrc: number,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		sourceConstantAlpha = 255,
		alphaFormat = 0,
	): boolean {
		const sca = sourceConstantAlpha & 0xff;
		const useSrcAlpha = (alphaFormat & 0x01) !== 0; // AC_SRC_ALPHA
		if (sca === 0) return true;
		if (sca === 255 && !useSrcAlpha) {
			return this.stretchBlt(hdcDst, dx, dy, dw, dh, hdcSrc, sx, sy, sw, sh, SRCCOPY);
		}
		const dstDc = this.dcs.get(hdcDst >>> 0);
		const srcDc = this.dcs.get(hdcSrc >>> 0);
		if (!dstDc || !srcDc) return false;
		const dstSurface = this.getActiveSurface(dstDc);
		const srcSurface = this.getActiveSurface(srcDc);
		if (!dstSurface || !srcSurface) return false;
		if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return true;

		const clip = this.getClipBounds(dstDc, dstSurface);
		const hasComplexClip = dstDc.clipRects !== null;
		const dstX0 = this.tx(dstDc, dx);
		const dstY0 = this.ty(dstDc, dy);
		const srcX0 = this.tx(srcDc, sx);
		const srcY0 = this.ty(srcDc, sy);

		const rowStart = Math.max(0, clip.top - dstY0);
		const rowEnd = Math.min(dh, clip.bottom - dstY0);
		const colStart = Math.max(0, clip.left - dstX0);
		const colEnd = Math.min(dw, clip.right - dstX0);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const span = colEnd - colStart;
		const rows = rowEnd - rowStart;
		const dstU32 = getSurfaceU32(dstSurface);
		const dstW = dstSurface.width;
		const srcW = srcSurface.width;
		const preserveDstAlpha = dstDc.isMemoryDc;

		if (
			!hasComplexClip &&
			srcSurface !== dstSurface &&
			dw === sw &&
			dh === sh &&
			srcX0 + colStart >= 0 &&
			srcX0 + colEnd <= srcW &&
			srcY0 + rowStart >= 0 &&
			srcY0 + rowEnd <= srcSurface.height &&
			wasmSurfaceComposeOver(
				dstU32,
				dstW,
				dstX0 + colStart,
				dstY0 + rowStart,
				getSurfaceU32(srcSurface),
				srcW,
				srcX0 + colStart,
				srcY0 + rowStart,
				span,
				rows,
				sca,
				useSrcAlpha,
				preserveDstAlpha,
			)
		) {
			dstSurface.dirty = true;
			return true;
		}

		if (
			!hasComplexClip &&
			hotGdiAlphaBlend(
				dstU32,
				dstW,
				dstX0 + colStart,
				dstY0 + rowStart,
				span,
				rows,
				getSurfaceU32(srcSurface),
				srcW,
				srcSurface.height,
				rowStart,
				colStart,
				dw,
				dh,
				sw,
				sh,
				srcX0,
				srcY0,
				sca,
				useSrcAlpha,
				preserveDstAlpha,
			)
		) {
			dstSurface.dirty = true;
			return true;
		}

		const srcColMap = this.ensureScratchColMap(span);
		for (let i = 0; i < span; i++) {
			srcColMap[i] = srcX0 + Math.floor(((colStart + i) * sw) / dw);
		}

		const srcU32 = srcSurface === dstSurface ? this.snapshotSurfaceU32(dstU32) : getSurfaceU32(srcSurface);
		const invSca = 255 - sca;
		let wrote = false;

		if (useSrcAlpha && sca === 255) {
			for (let row = rowStart; row < rowEnd; row++) {
				const sRow = srcY0 + Math.floor((row * sh) / dh);
				if (sRow < 0 || sRow >= srcSurface.height) continue;
				const dRow = dstY0 + row;
				const dRowOff = dRow * dstW + (dstX0 + colStart);
				const sRowOff = sRow * srcW;
				for (let i = 0; i < span; i++) {
					if (hasComplexClip && this.isClippedOut(dstDc, dstX0 + colStart + i, dRow)) continue;
					const sCol = srcColMap[i];
					if (sCol < 0 || sCol >= srcW) continue;
					const sp = srcU32[sRowOff + sCol];
					if (sp === 0) continue;
					const sa = (sp >>> 24) & 0xff;
					const sr = sp & 0xff;
					const sg = (sp >>> 8) & 0xff;
					const sb = (sp >>> 16) & 0xff;
					const dp = dstU32[dRowOff + i];
					const dr = dp & 0xff;
					const dg = (dp >>> 8) & 0xff;
					const db = (dp >>> 16) & 0xff;
					const invA = 255 - sa;
					const r = Math.min(255, sr + (((dr * invA + 127) / 255) | 0));
					const g = Math.min(255, sg + (((dg * invA + 127) / 255) | 0));
					const b = Math.min(255, sb + (((db * invA + 127) / 255) | 0));
					const a = preserveDstAlpha ? Math.min(255, sa + ((((dp >>> 24) & 0xff) * invA + 127) / 255 | 0)) : 255;
					dstU32[dRowOff + i] = ((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | ((a & 0xff) << 24)) >>> 0;
					wrote = true;
				}
			}
		} else if (useSrcAlpha) {
			for (let row = rowStart; row < rowEnd; row++) {
				const sRow = srcY0 + Math.floor((row * sh) / dh);
				if (sRow < 0 || sRow >= srcSurface.height) continue;
				const dRow = dstY0 + row;
				const dRowOff = dRow * dstW + (dstX0 + colStart);
				const sRowOff = sRow * srcW;
				for (let i = 0; i < span; i++) {
					if (hasComplexClip && this.isClippedOut(dstDc, dstX0 + colStart + i, dRow)) continue;
					const sCol = srcColMap[i];
					if (sCol < 0 || sCol >= srcW) continue;
					const sp = srcU32[sRowOff + sCol];
					if (sp === 0) continue;
					const sa = (sp >>> 24) & 0xff;
					const sr = sp & 0xff;
					const sg = (sp >>> 8) & 0xff;
					const sb = (sp >>> 16) & 0xff;
					const dp = dstU32[dRowOff + i];
					const dr = dp & 0xff;
					const dg = (dp >>> 8) & 0xff;
					const db = (dp >>> 16) & 0xff;
					const effA = ((sa * sca + 127) / 255) | 0;
					const invEffA = 255 - effA;
					const r = Math.min(255, ((sr * sca + dr * invEffA + 127) / 255) | 0);
					const g = Math.min(255, ((sg * sca + dg * invEffA + 127) / 255) | 0);
					const b = Math.min(255, ((sb * sca + db * invEffA + 127) / 255) | 0);
					const a = preserveDstAlpha ? Math.min(255, effA + ((((dp >>> 24) & 0xff) * invEffA + 127) / 255 | 0)) : 255;
					dstU32[dRowOff + i] = ((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | ((a & 0xff) << 24)) >>> 0;
					wrote = true;
				}
			}
		} else {
			for (let row = rowStart; row < rowEnd; row++) {
				const sRow = srcY0 + Math.floor((row * sh) / dh);
				if (sRow < 0 || sRow >= srcSurface.height) continue;
				const dRow = dstY0 + row;
				const dRowOff = dRow * dstW + (dstX0 + colStart);
				const sRowOff = sRow * srcW;
				for (let i = 0; i < span; i++) {
					if (hasComplexClip && this.isClippedOut(dstDc, dstX0 + colStart + i, dRow)) continue;
					const sCol = srcColMap[i];
					if (sCol < 0 || sCol >= srcW) continue;
					const sp = srcU32[sRowOff + sCol];
					const dp = dstU32[dRowOff + i];
					const r = (((sp & 0xff) * sca + (dp & 0xff) * invSca + 127) / 255) | 0;
					const g = ((((sp >>> 8) & 0xff) * sca + ((dp >>> 8) & 0xff) * invSca + 127) / 255) | 0;
					const b = ((((sp >>> 16) & 0xff) * sca + ((dp >>> 16) & 0xff) * invSca + 127) / 255) | 0;
					dstU32[dRowOff + i] = ((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | 0xff00_0000) >>> 0;
					wrote = true;
				}
			}
		}
		if (wrote) dstSurface.dirty = true;
		return true;
	}

	// Win32 MaskBlt: combines destination, source, and pattern using MAKEROP4(fore, back).
	// Where the 1bpp mask pixel is 1 (non-black), applies foreRop ((rop >>> 16) & 0xff);
	// where the mask pixel is 0 (black), applies backRop ((rop >>> 24) & 0xff).
	maskBlt(
		hdcDst: number,
		dx: number,
		dy: number,
		cx: number,
		cy: number,
		hdcSrc: number,
		sx: number,
		sy: number,
		hbmMask: number,
		xMask: number,
		yMask: number,
		rop: number,
	): boolean {
		const ropU = rop >>> 0;
		const foreRopIdx = (ropU >>> 16) & 0xff;
		const backRopIdx = (ropU >>> 24) & 0xff;
		if (hbmMask === 0) {
			return this.bitBlt(hdcDst, dx, dy, cx, cy, hdcSrc, sx, sy, (foreRopIdx << 16) >>> 0);
		}
		const maskObj = this.getObject(hbmMask);
		if (!maskObj || maskObj.kind !== 'bitmap') {
			return this.bitBlt(hdcDst, dx, dy, cx, cy, hdcSrc, sx, sy, (foreRopIdx << 16) >>> 0);
		}
		const dstDc = this.dcs.get(hdcDst >>> 0);
		if (!dstDc) return false;
		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return false;
		const clip = this.getClipBounds(dstDc, dstSurface);
		const hasComplexClip = dstDc.clipRects !== null;

		const x = this.tx(dstDc, dx);
		const y = this.ty(dstDc, dy);
		const w = cx | 0;
		const h = cy | 0;
		if (w <= 0 || h <= 0) return true;

		const rowStart = Math.max(0, clip.top - y);
		const rowEnd = Math.min(h, clip.bottom - y);
		const colStart = Math.max(0, clip.left - x);
		const colEnd = Math.min(w, clip.right - x);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const srcDc = hdcSrc !== 0 ? this.dcs.get(hdcSrc >>> 0) : undefined;
		const srcSurface = srcDc ? this.getActiveSurface(srcDc) : null;
		const srcMono = this.isMonoDc(srcDc);
		const dstMono = this.isMonoDc(dstDc);
		const needsMonoConv = srcDc !== undefined && srcMono !== dstMono;
		const srcOx = srcDc ? this.tx(srcDc, sx) : sx | 0;
		const srcOy = srcDc ? this.ty(srcDc, sy) : sy | 0;
		const srcData = srcSurface === dstSurface && srcSurface ? new Uint8ClampedArray(srcSurface.rgba) : srcSurface?.rgba ?? null;
		const maskSurf = maskObj.surface;
		const maskData = maskSurf.rgba;
		const maskW = maskSurf.width;
		const maskH = maskSurf.height;
		const mx0 = xMask | 0;
		const my0 = yMask | 0;

		const brush = this.getBrushObj(dstDc);
		const isPatternBrush =
			brush !== null && ((brush.style === BS_PATTERN && brush.pattern !== undefined) || brush.style === BS_HATCHED);
		const solidPatRgb = brush && brush.colorRef >= 0 ? brush.colorRef & 0x00ff_ffff : 0;
		const solidPr = solidPatRgb & 0xff;
		const solidPg = (solidPatRgb >>> 8) & 0xff;
		const solidPb = (solidPatRgb >>> 16) & 0xff;
		const srcBkR = srcDc ? srcDc.bkColor & 0xff : 0;
		const srcBkG = srcDc ? (srcDc.bkColor >>> 8) & 0xff : 0;
		const srcBkB = srcDc ? (srcDc.bkColor >>> 16) & 0xff : 0;
		const dstTextR = dstDc.textColor & 0xff;
		const dstTextG = (dstDc.textColor >>> 8) & 0xff;
		const dstTextB = (dstDc.textColor >>> 16) & 0xff;
		const dstBkR = dstDc.bkColor & 0xff;
		const dstBkG = (dstDc.bkColor >>> 8) & 0xff;
		const dstBkB = (dstDc.bkColor >>> 16) & 0xff;
		const dstW = dstSurface.width;

		for (let row = rowStart; row < rowEnd; row++) {
			const dRow = y + row;
			const sRow = srcOy + row;
			const mRow = my0 + row;
			const srcRowValid = srcSurface !== null && sRow >= 0 && sRow < srcSurface.height;
			const maskRowValid = mRow >= 0 && mRow < maskH;
			for (let col = colStart; col < colEnd; col++) {
				const dCol = x + col;
				if (hasComplexClip && this.isClippedOut(dstDc, dCol, dRow)) continue;
				const sCol = srcOx + col;
				const mCol = mx0 + col;
				let maskBit = 1;
				if (maskRowValid && mCol >= 0 && mCol < maskW) {
					const mOff = (mRow * maskW + mCol) * 4;
					maskBit = maskData[mOff] === 0 && maskData[mOff + 1] === 0 && maskData[mOff + 2] === 0 ? 0 : 1;
				}
				const activeRop = maskBit !== 0 ? foreRopIdx : backRopIdx;
				if (activeRop === 0xaa) continue; // NOP (D)

				const dOff = (dRow * dstW + dCol) * 4;
				const dr = dstSurface.rgba[dOff];
				const dg = dstSurface.rgba[dOff + 1];
				const db = dstSurface.rgba[dOff + 2];

				let sr = 0;
				let sg = 0;
				let sb = 0;
				let sa = 255;
				if (srcRowValid && srcSurface && srcData && sCol >= 0 && sCol < srcSurface.width) {
					const sOff = (sRow * srcSurface.width + sCol) * 4;
					sr = srcData[sOff];
					sg = srcData[sOff + 1];
					sb = srcData[sOff + 2];
					sa = srcData[sOff + 3];
				}
				if (needsMonoConv) {
					if (dstMono) {
						const v = sr === srcBkR && sg === srcBkG && sb === srcBkB ? 255 : 0;
						sr = v;
						sg = v;
						sb = v;
					} else if (sr === 0 && sg === 0 && sb === 0) {
						sr = dstTextR;
						sg = dstTextG;
						sb = dstTextB;
					} else {
						sr = dstBkR;
						sg = dstBkG;
						sb = dstBkB;
					}
				}
				let pr = solidPr;
				let pg = solidPg;
				let pb = solidPb;
				if (isPatternBrush) {
					[pr, pg, pb] = this.sampleBrushPixel(brush, dCol, dRow, dstDc);
				}

				dstSurface.rgba[dOff] = evalTernaryRopByte(activeRop, dr, sr, pr);
				dstSurface.rgba[dOff + 1] = evalTernaryRopByte(activeRop, dg, sg, pg);
				dstSurface.rgba[dOff + 2] = evalTernaryRopByte(activeRop, db, sb, pb);
				// a SRCCOPY between 32 bpp memory bitmaps copies the fourth byte too: shell32
				// lays the shortcut arrow over an icon this way, with the arrow's alpha cleared
				// for a target icon that has none, and an opaque 255 made the target vanish
				dstSurface.rgba[dOff + 3] = activeRop === 0xcc && dstDc.isMemoryDc && !needsMonoConv ? sa : 255;
			}
		}
		dstSurface.dirty = true;
		return true;
	}

	// Composite a Win32 icon (XOR color surface + optional 1bpp AND mask surface, or 32bpp straight ARGB)
	// honoring DI_MASK (0x01), DI_IMAGE (0x02), DI_NORMAL (0x03), and optional hbrFlickerFreeDraw.
	drawIconSurface(
		hdcDst: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
		colorSurface: GdiSurface,
		maskSurface: GdiSurface | null,
		hasExplicitAlpha: boolean,
		diFlags = 3,
		hbrFlickerFreeDraw = 0,
	): boolean {
		const dstDc = this.dcs.get(hdcDst >>> 0);
		if (!dstDc) return false;
		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return false;

		const outW = dw > 0 ? dw | 0 : colorSurface.width;
		const outH = dh > 0 ? dh | 0 : colorSurface.height;
		if (outW <= 0 || outH <= 0) return true;

		if (hbrFlickerFreeDraw !== 0) {
			this.fillRect(hdcDst, dx, dy, dx + outW, dy + outH, hbrFlickerFreeDraw);
		}

		const clip = this.getClipBounds(dstDc, dstSurface);
		const hasComplexClip = dstDc.clipRects !== null;
		const dstX0 = this.tx(dstDc, dx);
		const dstY0 = this.ty(dstDc, dy);

		const rowStart = Math.max(0, clip.top - dstY0);
		const rowEnd = Math.min(outH, clip.bottom - dstY0);
		const colStart = Math.max(0, clip.left - dstX0);
		const colEnd = Math.min(outW, clip.right - dstX0);
		if (rowStart >= rowEnd || colStart >= colEnd) return true;

		const flags = diFlags & 0x03;
		const drawMask = (flags & 0x01) !== 0; // DI_MASK
		const drawImage = (flags & 0x02) !== 0; // DI_IMAGE
		if (!drawMask && !drawImage) return true;

		const sw = colorSurface.width;
		const sh = colorSurface.height;
		const colorRgba = colorSurface.rgba;
		const maskRgba = maskSurface ? maskSurface.rgba : null;
		const mw = maskSurface ? maskSurface.width : 0;
		const mh = maskSurface ? maskSurface.height : 0;
		const dstRgba = dstSurface.rgba;
		const dstW = dstSurface.width;

		if (!hasComplexClip) {
			const iconFlags =
				(drawMask ? HOT_ICON_FLAG_DI_MASK : 0) |
				(drawImage ? HOT_ICON_FLAG_DI_IMAGE : 0) |
				(hasExplicitAlpha ? HOT_ICON_FLAG_EXPLICIT_ALPHA : 0);
			if (
				hotDibDrawIcon(
					getSurfaceU32(dstSurface),
					dstW,
					dstX0 + colStart,
					dstY0 + rowStart,
					colEnd - colStart,
					rowEnd - rowStart,
					getSurfaceU32(colorSurface),
					sw,
					sh,
					maskSurface ? getSurfaceU32(maskSurface) : null,
					mw,
					mh,
					rowStart,
					colStart,
					outW,
					outH,
					iconFlags,
				)
			) {
				dstSurface.dirty = true;
				return true;
			}
		}

		for (let row = rowStart; row < rowEnd; row++) {
			const dRow = dstY0 + row;
			const sRow = Math.floor((row * sh) / outH);
			const mRow = maskSurface ? Math.floor((row * mh) / outH) : 0;
			for (let col = colStart; col < colEnd; col++) {
				const dCol = dstX0 + col;
				if (hasComplexClip && this.isClippedOut(dstDc, dCol, dRow)) continue;
				const sCol = Math.floor((col * sw) / outW);
				const cOff = (sRow * sw + sCol) * 4;
				const dOff = (dRow * dstW + dCol) * 4;

				const sr = colorRgba[cOff];
				const sg = colorRgba[cOff + 1];
				const sb = colorRgba[cOff + 2];
				const sa = colorRgba[cOff + 3];

				if (drawMask && !drawImage) {
					// DI_MASK only: draw monochrome AND mask (white = transparent, black = opaque)
					let v = 0;
					if (maskRgba) {
						const mCol = Math.floor((col * mw) / outW);
						const mOff = (mRow * mw + mCol) * 4;
						v = maskRgba[mOff] === 0 && maskRgba[mOff + 1] === 0 && maskRgba[mOff + 2] === 0 ? 0 : 255;
					} else if (hasExplicitAlpha) {
						v = sa === 0 ? 255 : 0;
					}
					dstRgba[dOff] = v;
					dstRgba[dOff + 1] = v;
					dstRgba[dOff + 2] = v;
					dstRgba[dOff + 3] = 255;
				} else if (!drawMask && drawImage) {
					// DI_IMAGE only: copy XOR color bitmap without applying AND mask
					dstRgba[dOff] = sr;
					dstRgba[dOff + 1] = sg;
					dstRgba[dOff + 2] = sb;
					dstRgba[dOff + 3] = 255;
				} else if (hasExplicitAlpha) {
					// DI_NORMAL with 32bpp straight ARGB icon: blend straight RGBA over destination
					if (sa === 0) continue;
					if (sa === 255) {
						dstRgba[dOff] = sr;
						dstRgba[dOff + 1] = sg;
						dstRgba[dOff + 2] = sb;
						dstRgba[dOff + 3] = 255;
					} else {
						const inv = 255 - sa;
						dstRgba[dOff] = ((sr * sa + dstRgba[dOff] * inv + 127) / 255) | 0;
						dstRgba[dOff + 1] = ((sg * sa + dstRgba[dOff + 1] * inv + 127) / 255) | 0;
						dstRgba[dOff + 2] = ((sb * sa + dstRgba[dOff + 2] * inv + 127) / 255) | 0;
						dstRgba[dOff + 3] = 255;
					}
				} else if (maskRgba) {
					// DI_NORMAL with AND + XOR masks: Win32 exact formula (dst & andMask) ^ xorColor
					const mCol = Math.floor((col * mw) / outW);
					const mOff = (mRow * mw + mCol) * 4;
					const andIsOne = maskRgba[mOff] !== 0 || maskRgba[mOff + 1] !== 0 || maskRgba[mOff + 2] !== 0;
					if (andIsOne) {
						if (sr !== 0 || sg !== 0 || sb !== 0) {
							dstRgba[dOff] = dstRgba[dOff] ^ sr;
							dstRgba[dOff + 1] = dstRgba[dOff + 1] ^ sg;
							dstRgba[dOff + 2] = dstRgba[dOff + 2] ^ sb;
							dstRgba[dOff + 3] = 255;
						}
					} else {
						dstRgba[dOff] = sr;
						dstRgba[dOff + 1] = sg;
						dstRgba[dOff + 2] = sb;
						dstRgba[dOff + 3] = 255;
					}
				} else {
					// Fallback: no mask and no alpha (opaque copy)
					dstRgba[dOff] = sr;
					dstRgba[dOff + 1] = sg;
					dstRgba[dOff + 2] = sb;
					dstRgba[dOff + 3] = 255;
				}
			}
		}
		dstSurface.dirty = true;
		return true;
	}

	// Resolve DIB color table into packed ABGR (0xFF000000 | (b<<16) | (g<<8) | r).
	// Supports DIB_RGB_COLORS (0: RGBQUAD/RGBTRIPLE) and DIB_PAL_COLORS (1: uint16 indices into dc.selectedPalette).
	private resolveDibPalette32(
		mem: GuestMemory,
		paletteOffset: number,
		paletteCount: number,
		entrySize: number,
		tableSize: number,
		bpp: number,
		usage: number,
		dc?: GdiDc,
	): Uint32Array {
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const pal32 = new Uint32Array(tableSize);

		if (usage === 1) {
			// DIB_PAL_COLORS: bmiColors is an array of uint16 indices into dc.selectedPalette
			const palObj = dc ? this.getObject(dc.selectedPalette) : undefined;
			const palEntries = palObj && palObj.kind === 'palette' ? palObj.entries : null;
			for (let i = 0; i < tableSize; i++) {
				if (i < paletteCount && paletteOffset + i * 2 + 1 < memLen) {
					const pOff = paletteOffset + i * 2;
					const palIdx = memU8[pOff] | (memU8[pOff + 1] << 8);
					if (palEntries && palIdx < palEntries.length) {
						pal32[i] = ((palEntries[palIdx] & 0x00ff_ffff) | 0xff00_0000) >>> 0;
					} else {
						pal32[i] = 0xff00_0000;
					}
				} else if (bpp === 1) {
					pal32[i] = i ? 0xffff_ffff : 0xff00_0000;
				} else {
					pal32[i] = 0xff00_0000;
				}
			}
			return pal32;
		}

		// DIB_RGB_COLORS (0): bmiColors is RGBQUAD (4B: B,G,R,0) or RGBTRIPLE (3B: B,G,R)
		for (let i = 0; i < tableSize; i++) {
			if (i < paletteCount && paletteOffset + i * entrySize + 2 < memLen) {
				const pOff = paletteOffset + i * entrySize;
				pal32[i] = (memU8[pOff + 2] | (memU8[pOff + 1] << 8) | (memU8[pOff] << 16) | 0xff00_0000) >>> 0;
			} else if (bpp === 8) {
				pal32[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
			} else if (bpp === 1) {
				pal32[i] = i ? 0xffff_ffff : 0xff00_0000;
			} else {
				pal32[i] = 0xff00_0000;
			}
		}
		return pal32;
	}

	private static extractBitfieldChannel(px: number, mask: number): number {
		if (mask === 0) return 0;
		let shift = 0;
		let m = mask >>> 0;
		while ((m & 1) === 0) {
			m >>>= 1;
			shift++;
		}
		const val = ((px >>> 0) & (mask >>> 0)) >>> shift;
		if (m === 255) return val & 0xff;
		if (m === 31) return ((val << 3) | (val >>> 2)) & 0xff;
		if (m === 63) return ((val << 2) | (val >>> 4)) & 0xff;
		return Math.floor((val * 255 + (m >>> 1)) / m) & 0xff;
	}

	private static packBitfieldChannel(val8: number, mask: number): number {
		if (mask === 0) return 0;
		let shift = 0;
		let m = mask >>> 0;
		while ((m & 1) === 0) {
			m >>>= 1;
			shift++;
		}
		const scaled = m >= 255 ? (val8 & 0xff) : Math.round(((val8 & 0xff) * m) / 255);
		return ((scaled & m) << shift) >>> 0;
	}

	// Decode BI_RLE8 (isRle4=false) or BI_RLE4 (isRle4=true) compressed DIB pixel stream.
	private decodeRleDib(
		srcBytes: Uint8Array,
		srcOffset: number,
		srcEnd: number,
		width: number,
		height: number,
		topDown: boolean,
		isRle4: boolean,
		pal32: Uint32Array,
		maxSrcLen?: number,
	): GdiSurface {
		const surface = createSurface(width, height, 0x0000_0000);
		const dstU32 = getSurfaceU32(surface);

		const availLen = Math.max(0, srcEnd - srcOffset);
		const capLen =
			maxSrcLen && maxSrcLen > 0
				? Math.min(availLen, maxSrcLen)
				: Math.min(availLen, Math.max(65536, width * height * 4));
		const rleFlags =
			(topDown ? HOT_RLE_FLAG_TOP_DOWN : 0) |
			(isRle4 ? HOT_RLE_FLAG_IS_RLE4 : 0);
		const srcSlice = capLen > 0 ? srcBytes.subarray(srcOffset, srcOffset + capLen) : new Uint8Array(0);
		const consumed = hotDibDecodeRle(dstU32, srcSlice, pal32, width, height, rleFlags);
		if (consumed >= 0 && (capLen === availLen || consumed < capLen)) {
			return surface;
		}
		if (consumed >= 0) {
			dstU32.fill(0xff00_0000);
		}

		const palMask = isRle4 ? 0x0f : 0xff;
		let x = 0;
		let y = 0;
		let pos = srcOffset;

		const putPx = (px: number, py: number, colorIdx: number): void => {
			if (px < 0 || px >= width || py < 0 || py >= height) return;
			const dstRow = topDown ? py : height - 1 - py;
			dstU32[dstRow * width + px] = pal32[colorIdx & palMask];
		};

		while (pos + 1 < srcEnd && y < height) {
			const b0 = srcBytes[pos++];
			const b1 = srcBytes[pos++];
			if (b0 > 0) {
				if (isRle4) {
					const hi = (b1 >>> 4) & 0x0f;
					const lo = b1 & 0x0f;
					for (let i = 0; i < b0; i++) {
						putPx(x, y, (i & 1) === 0 ? hi : lo);
						x++;
					}
				} else {
					const col = pal32[b1];
					const dstRow = topDown ? y : height - 1 - y;
					if (dstRow >= 0 && dstRow < height) {
						const rowBase = dstRow * width;
						for (let i = 0; i < b0; i++) {
							if (x >= 0 && x < width) dstU32[rowBase + x] = col;
							x++;
						}
					} else {
						x += b0;
					}
				}
			} else if (b1 === 0) {
				// End of line
				x = 0;
				y++;
			} else if (b1 === 1) {
				// End of bitmap
				break;
			} else if (b1 === 2) {
				// Delta
				if (pos + 1 >= srcEnd) break;
				x += srcBytes[pos++];
				y += srcBytes[pos++];
			} else {
				// Absolute mode: b1 literal pixels, word-aligned
				const count = b1;
				if (isRle4) {
					const numBytes = (count + 1) >>> 1;
					for (let i = 0; i < count; i++) {
						const byteIdx = pos + (i >>> 1);
						if (byteIdx >= srcEnd) break;
						const byte = srcBytes[byteIdx];
						const idx = (i & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
						putPx(x, y, idx);
						x++;
					}
					pos += numBytes;
					if ((numBytes & 1) !== 0) pos++;
				} else {
					for (let i = 0; i < count; i++) {
						if (pos >= srcEnd) break;
						putPx(x, y, srcBytes[pos++]);
						x++;
					}
					if ((count & 1) !== 0) pos++;
				}
			}
		}
		return surface;
	}

	// Decode a Windows DIB (BITMAPINFOHEADER + optional palette + pixel bits) into a GdiSurface.
	decodeDib(
		mem: GuestMemory,
		bmiAddr: number,
		bitsAddr: number,
		usage = 0,
		hdc = 0,
	): GdiSurface | null {
		if (bmiAddr === 0 || bitsAddr === 0) return null;
		const biSize = mem.readU32(bmiAddr);
		if (biSize < 12) return null;

		let width: number;
		let rawHeight: number;
		let bpp: number;
		let comp = 0;
		let sizeImage = 0;
		let clrUsed = 0;
		let paletteOffset: number;

		if (biSize === 12) {
			// BITMAPCOREHEADER
			width = mem.readU16(bmiAddr + 4);
			rawHeight = mem.readU16(bmiAddr + 6);
			bpp = mem.readU16(bmiAddr + 10);
			paletteOffset = bmiAddr + 12;
		} else {
			width = mem.readI32(bmiAddr + 4);
			rawHeight = mem.readI32(bmiAddr + 8);
			bpp = mem.readU16(bmiAddr + 14);
			comp = mem.readU32(bmiAddr + 16);
			sizeImage = mem.readU32(bmiAddr + 20);
			clrUsed = mem.readU32(bmiAddr + 32);
			paletteOffset = bmiAddr + biSize;
		}

		const height = Math.abs(rawHeight);
		const topDown = rawHeight < 0;
		if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;

		const paletteCount = bpp <= 8 ? (clrUsed > 0 ? Math.min(256, clrUsed) : 1 << bpp) : 0;
		const entrySize = biSize === 12 ? 3 : 4;
		const dc = hdc !== 0 ? this.dcs.get(hdc >>> 0) : undefined;
		const pal32 = bpp <= 8
			? this.resolveDibPalette32(mem, paletteOffset >>> 0, paletteCount, entrySize, Math.max(256, 1 << bpp), bpp, usage, dc)
			: null;

		const memU8 = mem.u8;
		const memLen = memU8.length;
		const baseBits = bitsAddr >>> 0;

		// BI_RLE8 (1) and BI_RLE4 (2)
		if ((comp === 1 || comp === 2) && pal32) {
			return this.decodeRleDib(
				memU8,
				baseBits,
				memLen,
				width,
				height,
				topDown,
				comp === 2,
				pal32,
				sizeImage > 0 ? sizeImage : undefined,
			);
		}

		const strideBpp = bpp === 15 ? 16 : bpp;
		const stride = (((width * strideBpp + 31) >>> 5) << 2);
		const surface = createSurface(width, height, 0x0000_0000);
		const dst = surface.rgba;
		const dstU32 = getSurfaceU32(surface);
		const srcBytes = baseBits < memLen
			? memU8.subarray(baseBits, Math.min(memLen, baseBits + height * stride))
			: new Uint8Array(0);

		// BI_BITFIELDS (3) for 16bpp / 32bpp
		if (comp === 3 && (bpp === 16 || bpp === 32)) {
			const maskBase = biSize >= 52 ? (bmiAddr + 40) >>> 0 : (bmiAddr + biSize) >>> 0;
			const rMask = mem.readU32(maskBase) || (bpp === 16 ? 0x7c00 : 0x00ff_0000);
			const gMask = mem.readU32(maskBase + 4) || (bpp === 16 ? 0x03e0 : 0x0000_ff00);
			const bMask = mem.readU32(maskBase + 8) || (bpp === 16 ? 0x001f : 0x0000_00ff);
			const bfFlags = (topDown ? HOT_DIB_FLAG_TOP_DOWN : 0) | HOT_DIB_FLAG_BITFIELDS;
			if (
				hotDibDecodeRgba(dstU32, srcBytes, width, height, bpp, stride, null, rMask, gMask, bMask, 0, bfFlags) > 0
			) {
				return surface;
			}
			for (let row = 0; row < height; row++) {
				const srcRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + srcRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const px = bpp === 16 ? mem.readU16(rowAddr + (col << 1)) : mem.readU32(rowAddr + (col << 2));
					const r = GdiEngine.extractBitfieldChannel(px, rMask);
					const g = GdiEngine.extractBitfieldChannel(px, gMask);
					const b = GdiEngine.extractBitfieldChannel(px, bMask);
					dstU32[dIdx] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
				}
			}
			return surface;
		}

		if (
			(bpp === 1 || bpp === 4 || bpp === 8 || bpp === 15 || bpp === 16 || bpp === 24 || bpp === 32) &&
			hotDibDecodeRgba(
				dstU32,
				srcBytes,
				width,
				height,
				bpp,
				stride,
				pal32,
				0,
				0,
				0,
				0,
				topDown ? HOT_DIB_FLAG_TOP_DOWN : 0,
			) > 0
		) {
			return surface;
		}

		const palette = new Uint8Array(paletteCount * 3);
		if (pal32) {
			for (let i = 0; i < paletteCount; i++) {
				const abgr = pal32[i];
				palette[i * 3] = abgr & 0xff;
				palette[i * 3 + 1] = (abgr >>> 8) & 0xff;
				palette[i * 3 + 2] = (abgr >>> 16) & 0xff;
			}
		}

		if (bpp === 32) {
			const dstU32 = new Uint32Array(dst.buffer, dst.byteOffset, width * height);
			const aligned = (baseBits & 3) === 0 && (stride & 3) === 0 && baseBits + height * stride <= memLen;
			if (aligned) {
				const memU32 = mem.u32;
				const baseU32 = baseBits >>> 2;
				const strideU32 = stride >>> 2;
				for (let row = 0; row < height; row++) {
					const srcRow = topDown ? row : height - 1 - row;
					let sIdx = baseU32 + srcRow * strideU32;
					let dIdx = row * width;
					const end = dIdx + width;
					for (; dIdx < end; dIdx++, sIdx++) {
						const px = memU32[sIdx];
						dstU32[dIdx] = ((px & 0x0000_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16) | 0xff00_0000) >>> 0;
					}
				}
				return surface;
			}
			for (let row = 0; row < height; row++) {
				const srcRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + srcRow * stride) >>> 0;
				let dOff = row * width * 4;
				for (let col = 0; col < width; col++, dOff += 4) {
					const off = rowAddr + (col << 2);
					if (off + 2 < memLen) {
						dst[dOff] = memU8[off + 2];
						dst[dOff + 1] = memU8[off + 1];
						dst[dOff + 2] = memU8[off];
					}
					dst[dOff + 3] = 255;
				}
			}
			return surface;
		}

		if (bpp === 24) {
			const dstU32 = getSurfaceU32(surface);
			const inBounds = baseBits + height * stride <= memLen;
			if (inBounds) {
				for (let row = 0; row < height; row++) {
					const srcRow = topDown ? row : height - 1 - row;
					let off = (baseBits + srcRow * stride) >>> 0;
					let dIdx = row * width;
					const end = dIdx + width;
					for (; dIdx < end; dIdx++, off += 3) {
						dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | 0xff00_0000) >>> 0;
					}
				}
				return surface;
			}
			for (let row = 0; row < height; row++) {
				const srcRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + srcRow * stride) >>> 0;
				let dOff = row * width * 4;
				for (let col = 0; col < width; col++, dOff += 4) {
					const off = rowAddr + col * 3;
					if (off + 2 < memLen) {
						dst[dOff] = memU8[off + 2];
						dst[dOff + 1] = memU8[off + 1];
						dst[dOff + 2] = memU8[off];
					}
					dst[dOff + 3] = 255;
				}
			}
			return surface;
		}

		if (bpp === 8) {
			const palOut = pal32 ?? new Uint32Array(256);
			const dstU32 = new Uint32Array(dst.buffer, dst.byteOffset, width * height);
			for (let row = 0; row < height; row++) {
				const srcRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + srcRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + col;
					dstU32[dIdx] = off < memLen ? palOut[memU8[off]] : 0xff00_0000;
				}
			}
			return surface;
		}

		for (let row = 0; row < height; row++) {
			const srcRow = topDown ? row : height - 1 - row;
			const rowAddr = (baseBits + srcRow * stride) >>> 0;
			for (let col = 0; col < width; col++) {
				let r = 0;
				let g = 0;
				let b = 0;
				if (bpp === 1) {
					const bo = rowAddr + (col >>> 3);
					const byte = bo < memLen ? memU8[bo] : 0;
					const idx = (byte >>> (7 - (col & 7))) & 1;
					if (idx < paletteCount) {
						r = palette[idx * 3];
						g = palette[idx * 3 + 1];
						b = palette[idx * 3 + 2];
					} else {
						r = g = b = idx ? 255 : 0;
					}
				} else if (bpp === 4) {
					const bo = rowAddr + (col >>> 1);
					const byte = bo < memLen ? memU8[bo] : 0;
					const idx = (col & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					if (idx < paletteCount) {
						r = palette[idx * 3];
						g = palette[idx * 3 + 1];
						b = palette[idx * 3 + 2];
					}
				} else if (bpp === 16 || bpp === 15) {
					const px = mem.readU16(rowAddr + col * 2);
					const r5 = (px >>> 10) & 0x1f;
					const g5 = (px >>> 5) & 0x1f;
					const b5 = px & 0x1f;
					r = (r5 << 3) | (r5 >>> 2);
					g = (g5 << 3) | (g5 >>> 2);
					b = (b5 << 3) | (b5 >>> 2);
				}
				const dOff = (row * width + col) * 4;
				dst[dOff] = r;
				dst[dOff + 1] = g;
				dst[dOff + 2] = b;
				dst[dOff + 3] = 255;
			}
		}
		return surface;
	}

	// Decode raw DIB bytes (e.g. RT_BITMAP resource) into a GdiSurface.
	decodeDibBytes(bytes: Uint8Array): GdiSurface | null {
		if (bytes.length < 16) return null;
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const biSize = view.getUint32(0, true);
		if (biSize < 12 || biSize > bytes.length) return null;

		let width: number;
		let rawHeight: number;
		let bpp: number;
		let comp = 0;
		let clrUsed = 0;

		if (biSize === 12) {
			width = view.getUint16(4, true);
			rawHeight = view.getUint16(6, true);
			bpp = view.getUint16(10, true);
		} else {
			width = view.getInt32(4, true);
			rawHeight = view.getInt32(8, true);
			bpp = view.getUint16(14, true);
			comp = view.getUint32(16, true);
			clrUsed = view.getUint32(32, true);
		}

		const height = Math.abs(rawHeight);
		const topDown = rawHeight < 0;
		if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;

		const paletteCount = bpp <= 8 ? (clrUsed > 0 ? Math.min(256, clrUsed) : 1 << bpp) : 0;
		const entrySize = biSize === 12 ? 3 : 4;
		const pal32 = new Uint32Array(256);
		for (let i = 0; i < 256; i++) {
			if (i < paletteCount) {
				const off = biSize + i * entrySize;
				if (off + 2 < bytes.length) {
					pal32[i] = (bytes[off + 2] | (bytes[off + 1] << 8) | (bytes[off] << 16) | 0xff00_0000) >>> 0;
				} else {
					pal32[i] = 0xff00_0000;
				}
			} else if (bpp === 1) {
				pal32[i] = i ? 0xffff_ffff : 0xff00_0000;
			} else if (bpp === 8) {
				pal32[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
			} else {
				pal32[i] = 0xff00_0000;
			}
		}

		let bitsOffset = biSize + paletteCount * entrySize;
		if (comp === 3 && biSize === 40 && (bpp === 16 || bpp === 32)) {
			bitsOffset += 12;
		}

		// BI_RLE8 (1) and BI_RLE4 (2)
		if (comp === 1 || comp === 2) {
			return this.decodeRleDib(bytes, bitsOffset, bytes.length, width, height, topDown, comp === 2, pal32);
		}

		const strideBpp = bpp === 15 ? 16 : bpp;
		const stride = (((width * strideBpp + 31) >>> 5) << 2);
		const surface = createSurface(width, height, 0x0000_0000);
		const dstU32 = getSurfaceU32(surface);
		const hasFullBytes = bitsOffset + height * stride <= bytes.length;

		// BI_BITFIELDS (3) for 16bpp / 32bpp
		if (comp === 3 && (bpp === 16 || bpp === 32)) {
			const maskBase = biSize >= 52 ? 40 : biSize;
			const rMask = maskBase + 12 <= bytes.length ? view.getUint32(maskBase, true) : (bpp === 16 ? 0x7c00 : 0x00ff_0000);
			const gMask = maskBase + 12 <= bytes.length ? view.getUint32(maskBase + 4, true) : (bpp === 16 ? 0x03e0 : 0x0000_ff00);
			const bMask = maskBase + 12 <= bytes.length ? view.getUint32(maskBase + 8, true) : (bpp === 16 ? 0x001f : 0x0000_00ff);
			if (
				hasFullBytes &&
				hotDibDecodeRgba(
					dstU32,
					bytes.subarray(bitsOffset, bitsOffset + height * stride),
					width,
					height,
					bpp,
					stride,
					null,
					rMask,
					gMask,
					bMask,
					0,
					(topDown ? HOT_DIB_FLAG_TOP_DOWN : 0) | HOT_DIB_FLAG_BITFIELDS,
				) > 0
			) {
				return surface;
			}
			for (let row = 0; row < height; row++) {
				const srcRow = topDown ? row : height - 1 - row;
				const rowOff = bitsOffset + srcRow * stride;
				if (rowOff >= bytes.length) continue;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const bo = rowOff + col * (bpp >>> 3);
					if (bo + (bpp >>> 3) > bytes.length) continue;
					const px = bpp === 16 ? view.getUint16(bo, true) : view.getUint32(bo, true);
					const r = GdiEngine.extractBitfieldChannel(px, rMask);
					const g = GdiEngine.extractBitfieldChannel(px, gMask);
					const b = GdiEngine.extractBitfieldChannel(px, bMask);
					dstU32[dIdx] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
				}
			}
			return surface;
		}

		if (
			hasFullBytes &&
			(bpp === 1 || bpp === 4 || bpp === 8 || bpp === 15 || bpp === 16 || bpp === 24 || bpp === 32) &&
			hotDibDecodeRgba(
				dstU32,
				bytes.subarray(bitsOffset, bitsOffset + height * stride),
				width,
				height,
				bpp,
				stride,
				bpp <= 8 ? pal32 : null,
				0,
				0,
				0,
				0,
				topDown ? HOT_DIB_FLAG_TOP_DOWN : 0,
			) > 0
		) {
			return surface;
		}

		for (let row = 0; row < height; row++) {
			const srcRow = topDown ? row : height - 1 - row;
			const rowOff = bitsOffset + srcRow * stride;
			if (rowOff >= bytes.length) continue;
			const dRow = row * width;
			for (let col = 0; col < width; col++) {
				if (bpp === 1) {
					const bo = rowOff + (col >>> 3);
					const idx = bo < bytes.length ? (bytes[bo] >>> (7 - (col & 7))) & 1 : 0;
					dstU32[dRow + col] = pal32[idx];
				} else if (bpp === 4) {
					const bo = rowOff + (col >>> 1);
					const byte = bo < bytes.length ? bytes[bo] : 0;
					const idx = (col & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					dstU32[dRow + col] = pal32[idx];
				} else if (bpp === 8) {
					const bo = rowOff + col;
					const idx = bo < bytes.length ? bytes[bo] : 0;
					dstU32[dRow + col] = pal32[idx];
				} else if (bpp === 16 || bpp === 15) {
					const bo = rowOff + col * 2;
					if (bo + 1 < bytes.length) {
						const px = view.getUint16(bo, true);
						const r5 = (px >>> 10) & 0x1f;
						const g5 = (px >>> 5) & 0x1f;
						const b5 = px & 0x1f;
						const r = (r5 << 3) | (r5 >>> 2);
						const g = (g5 << 3) | (g5 >>> 2);
						const b = (b5 << 3) | (b5 >>> 2);
						dstU32[dRow + col] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
					}
				} else if (bpp === 24) {
					const bo = rowOff + col * 3;
					if (bo + 2 < bytes.length) {
						dstU32[dRow + col] = (bytes[bo + 2] | (bytes[bo + 1] << 8) | (bytes[bo] << 16) | 0xff00_0000) >>> 0;
					}
				} else if (bpp === 32) {
					const bo = rowOff + col * 4;
					if (bo + 2 < bytes.length) {
						dstU32[dRow + col] = (bytes[bo + 2] | (bytes[bo + 1] << 8) | (bytes[bo] << 16) | 0xff00_0000) >>> 0;
					}
				}
			}
		}
		return surface;
	}

	// SetDIBits: copy scanlines from a DIB (1/4/8/16/24/32bpp, BI_RGB/BI_RLE4/BI_RLE8/BI_BITFIELDS)
	// into an existing bitmap object, honoring DIB_PAL_COLORS and flushing DIB sections back to memory.
	setDibits(
		hdc: number,
		hbm: number,
		startScan: number,
		cScanLines: number,
		mem: GuestMemory,
		bitsAddr: number,
		bmiAddr: number,
		usage = 0,
	): number {
		const obj = this.getObject(hbm);
		if (!obj || obj.kind !== 'bitmap' || bitsAddr === 0 || bmiAddr === 0) return 0;
		const biSize = mem.readU32(bmiAddr);
		if (biSize < 12) return 0;
		const dibW = biSize === 12 ? mem.readU16(bmiAddr + 4) : mem.readI32(bmiAddr + 4);
		const rawH = biSize === 12 ? mem.readU16(bmiAddr + 6) : mem.readI32(bmiAddr + 8);
		const dibH = Math.abs(rawH);
		const topDown = rawH < 0;
		const comp = biSize >= 40 ? mem.readU32(bmiAddr + 16) : 0;
		if (dibW <= 0 || dibH <= 0) return 0;

		const surf = obj.surface;
		const dstW = surf.width;
		const dstH = surf.height;
		const start = Math.max(0, startScan | 0);
		const count = Math.min(Math.max(0, cScanLines | 0), Math.max(0, dstH - start));
		if (count === 0) return 0;

		// Full decode handles RLE4/RLE8/BITFIELDS and all uncompressed bit depths cleanly.
		if (comp !== 0 || (start === 0 && count >= dibH)) {
			const srcBpp = biSize === 12 ? mem.readU16(bmiAddr + 10) : mem.readU16(bmiAddr + 14);
			// Zero-allocation single-pass fast path for uncompressed 32bpp BI_RGB full transfers.
			if (comp === 0 && srcBpp === 32) {
				const copyW = Math.min(dstW, dibW);
				const copyH = Math.min(dstH, dibH);
				const keepAlpha = (obj.bpp ?? 32) === 32;
				const alphaOr = keepAlpha ? 0 : 0xff00_0000;
				const dstU32 = getSurfaceU32(surf);
				const baseBits = bitsAddr >>> 0;
				const rowBytes = dibW << 2;
				const memU8 = mem.u8;
				const memLen = memU8.length;
				if ((baseBits & 3) === 0 && baseBits + dibH * rowBytes <= memLen) {
					const memU32 = mem.u32;
					const baseU32 = baseBits >>> 2;
					for (let row = 0; row < copyH; row++) {
						const memRow = topDown ? row : dibH - 1 - row;
						let sIdx = baseU32 + memRow * dibW;
						let dIdx = row * dstW;
						const dEnd = dIdx + copyW;
						for (; dIdx < dEnd; dIdx++, sIdx++) {
							const px = memU32[sIdx];
							dstU32[dIdx] = ((px & 0xff00_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16) | alphaOr) >>> 0;
						}
					}
				} else {
					for (let row = 0; row < copyH; row++) {
						const memRow = topDown ? row : dibH - 1 - row;
						const rowAddr = (baseBits + memRow * rowBytes) >>> 0;
						let dIdx = row * dstW;
						for (let col = 0; col < copyW; col++, dIdx++) {
							const off = rowAddr + (col << 2);
							if (off + 3 < memLen) {
								const a = keepAlpha ? memU8[off + 3] : 255;
								dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | (a << 24)) >>> 0;
							}
						}
					}
				}
				surf.dirty = true;
				if (obj.dibBitsAddr) this.flushDibSectionBitmapToMem(hbm, mem);
				return copyH;
			}
			const decoded = this.decodeDib(mem, bmiAddr, bitsAddr, usage, hdc);
			if (!decoded) return 0;
			const copyW = Math.min(dstW, decoded.width);
			const copyH = Math.min(dstH, decoded.height);
			const srcU32 = getSurfaceU32(decoded);
			const dstU32 = getSurfaceU32(surf);
			for (let row = 0; row < copyH; row++) {
				dstU32.set(srcU32.subarray(row * decoded.width, row * decoded.width + copyW), row * dstW);
			}
			surf.dirty = true;
			if (obj.dibBitsAddr) this.flushDibSectionBitmapToMem(hbm, mem);
			return copyH;
		}

		// Banded uncompressed transfer (startScan > 0 or partial cScanLines)
		const bpp = biSize === 12 ? mem.readU16(bmiAddr + 10) : mem.readU16(bmiAddr + 14);
		const clrUsed = biSize >= 40 ? mem.readU32(bmiAddr + 32) : 0;
		const paletteCount = bpp <= 8 ? (clrUsed > 0 ? Math.min(256, clrUsed) : 1 << bpp) : 0;
		const entrySize = biSize === 12 ? 3 : 4;
		const dc = hdc !== 0 ? this.dcs.get(hdc >>> 0) : undefined;
		const pal32 = bpp <= 8
			? this.resolveDibPalette32(mem, (bmiAddr + biSize) >>> 0, paletteCount, entrySize, Math.max(256, 1 << bpp), bpp, usage, dc)
			: null;
		const stride = (((dibW * bpp + 31) >>> 5) << 2);
		const copyW = Math.min(dstW, dibW);
		const baseBits = bitsAddr >>> 0;
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const dstU32 = getSurfaceU32(surf);

		for (let i = 0; i < count; i++) {
			const dstY = topDown ? start + i : dstH - 1 - (start + i);
			if (dstY < 0 || dstY >= dstH) continue;
			const rowAddr = (baseBits + i * stride) >>> 0;
			const dRow = dstY * dstW;
			if (bpp === 32) {
				for (let col = 0; col < copyW; col++) {
					const off = rowAddr + (col << 2);
					if (off + 2 < memLen) {
						dstU32[dRow + col] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | 0xff00_0000) >>> 0;
					}
				}
			} else if (bpp === 24) {
				for (let col = 0; col < copyW; col++) {
					const off = rowAddr + col * 3;
					if (off + 2 < memLen) {
						dstU32[dRow + col] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | 0xff00_0000) >>> 0;
					}
				}
			} else if (bpp === 16) {
				for (let col = 0; col < copyW; col++) {
					const off = rowAddr + (col << 1);
					if (off + 1 < memLen) {
						const px = memU8[off] | (memU8[off + 1] << 8);
						const r5 = (px >>> 10) & 0x1f;
						const g5 = (px >>> 5) & 0x1f;
						const b5 = px & 0x1f;
						const r = (r5 << 3) | (r5 >>> 2);
						const g = (g5 << 3) | (g5 >>> 2);
						const b = (b5 << 3) | (b5 >>> 2);
						dstU32[dRow + col] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
					}
				}
			} else if (bpp === 8 && pal32) {
				for (let col = 0; col < copyW; col++) {
					const off = rowAddr + col;
					dstU32[dRow + col] = off < memLen ? pal32[memU8[off]] : 0xff00_0000;
				}
			} else if (bpp === 4 && pal32) {
				for (let col = 0; col < copyW; col++) {
					const off = rowAddr + (col >>> 1);
					const byte = off < memLen ? memU8[off] : 0;
					const idx = (col & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					dstU32[dRow + col] = pal32[idx];
				}
			} else if (bpp === 1 && pal32) {
				for (let col = 0; col < copyW; col++) {
					const off = rowAddr + (col >>> 3);
					const byte = off < memLen ? memU8[off] : 0;
					const idx = (byte >>> (7 - (col & 7))) & 1;
					dstU32[dRow + col] = pal32[idx];
				}
			}
		}
		surf.dirty = true;
		if (obj.dibBitsAddr) this.flushDibSectionBitmapToMem(hbm, mem);
		return count;
	}

	// Fast zero-allocation direct DIB -> surface SRCCOPY path for 1:1 uncompressed blits (1/4/8/16/24/32bpp).
	// Honors Windows GDI bottom-up YSrc (measured from bottom of DIB when biHeight > 0) and
	// SetDIBitsToDevice banding parameters (startScan, cScanLines).
	private tryFastDirectDibBlit(
		hdc: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		mem: GuestMemory,
		bitsAddr: number,
		bmiAddr: number,
		rop: number,
		startScan = 0,
		cScanLines?: number,
		usage = 0,
	): number {
		if ((rop >>> 0) !== SRCCOPY || dw <= 0 || dh <= 0 || dw !== sw || dh !== sh) return -1;
		if (bmiAddr === 0 || bitsAddr === 0) return -1;
		const dstDc = this.dcs.get(hdc >>> 0);
		if (!dstDc) return -1;
		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return -1;

		const biSize = mem.readU32(bmiAddr);
		if (biSize < 12) return -1;

		let dibW: number;
		let rawH: number;
		let bpp: number;
		let comp = 0;
		let clrUsed = 0;
		let paletteOffset: number;
		let entrySize: number;

		if (biSize === 12) {
			// BITMAPCOREHEADER
			dibW = mem.readU16(bmiAddr + 4);
			rawH = mem.readU16(bmiAddr + 6);
			bpp = mem.readU16(bmiAddr + 10);
			paletteOffset = (bmiAddr + 12) >>> 0;
			entrySize = 3;
		} else {
			if (biSize < 40) return -1;
			dibW = mem.readI32(bmiAddr + 4);
			rawH = mem.readI32(bmiAddr + 8);
			bpp = mem.readU16(bmiAddr + 14);
			comp = mem.readU32(bmiAddr + 16);
			clrUsed = mem.readU32(bmiAddr + 32);
			paletteOffset = (bmiAddr + biSize) >>> 0;
			entrySize = 4;
		}

		if (comp !== 0 || (bpp !== 32 && bpp !== 24 && bpp !== 16 && bpp !== 8 && bpp !== 4 && bpp !== 1)) return -1;
		const dibH = Math.abs(rawH);
		const topDown = rawH < 0;
		if (dibW <= 0 || dibH <= 0 || dibW > 4096 || dibH > 4096) return -1;

		const scanStart = startScan >>> 0;
		const scanCount = cScanLines !== undefined ? (cScanLines >>> 0) : dibH;
		if (scanCount === 0) return 0;

		const minScan = scanStart;
		const maxScan = Math.min(dibH, scanStart + scanCount);
		if (minScan >= maxScan) return 0;

		const clip = this.getClipBounds(dstDc, dstSurface);
		const dstX0 = this.tx(dstDc, dx);
		const dstY0 = this.ty(dstDc, dy);

		// Compute clipped iteration range [colStart..colEnd) x [rowStart..rowEnd).
		// For top-down DIBs (rawH < 0): scanLine = sy + row (0 = top of DIB).
		// For bottom-up DIBs (rawH > 0): scanLine = sy + (dh - 1 - row) (0 = bottom of DIB).
		// Buffer row in lpvBits is scanLine - scanStart, valid when minScan <= scanLine < maxScan.
		const colStart = Math.max(0, clip.left - dstX0, -sx);
		const colEnd = Math.min(dw, clip.right - dstX0, dibW - sx);
		const rowStart = topDown
			? Math.max(0, clip.top - dstY0, minScan - sy)
			: Math.max(0, clip.top - dstY0, sy + dh - maxScan);
		const rowEnd = topDown
			? Math.min(dh, clip.bottom - dstY0, maxScan - sy)
			: Math.min(dh, clip.bottom - dstY0, sy + dh - minScan);
		const overlapLines = Math.max(0, Math.min(sy + dh, maxScan) - Math.max(sy, minScan));
		if (colStart >= colEnd || rowStart >= rowEnd) {
			return overlapLines;
		}

		const stride = (((dibW * bpp + 31) >>> 5) << 2);
		const baseBits = bitsAddr >>> 0;
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const dstW = dstSurface.width;
		const bandRows = maxScan - scanStart;

		if (bpp === 32) {
			// into a memory DC the fourth byte lands unchanged, as GDI copies 32 bpp DIB rows
			// into a 32 bpp DIB section: comctl32 stores icon alpha in its image list this way
			// and AlphaBlends it back out, so forcing it opaque drew every icon on black
			const keepAlpha = dstDc.isMemoryDc === true;
			const alphaOr = keepAlpha ? 0 : 0xff00_0000;
			const aligned = (baseBits & 3) === 0 && (stride & 3) === 0 && baseBits + bandRows * stride <= memLen;
			if (aligned) {
				const memU32 = mem.u32;
				const dstU32 = getSurfaceU32(dstSurface);
				const baseU32 = baseBits >>> 2;
				const strideU32 = stride >>> 2;
				const span = colEnd - colStart;
				const rows = rowEnd - rowStart;
				if (
					!keepAlpha &&
					scanStart === 0 &&
					bandRows === dibH &&
					wasmSurfaceDib32ToRgbaBlit(
						memU32,
						baseU32,
						strideU32,
						dibH,
						sx + colStart,
						topDown ? sy + rowStart : dibH - (sy + dh) + rowStart,
						dstU32,
						dstW,
						dstX0 + colStart,
						dstY0 + rowStart,
						span,
						rows,
						topDown,
						true,
					)
				) {
					dstSurface.dirty = true;
					return overlapLines;
				}
				for (let row = rowStart; row < rowEnd; row++) {
					const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
					const memRow = scanLine - scanStart;
					let sIdx = baseU32 + memRow * strideU32 + (sx + colStart);
					let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
					const dEnd = dIdx + span;
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						const px = memU32[sIdx];
						dstU32[dIdx] = ((px & 0xff00_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16) | alphaOr) >>> 0;
					}
				}
				dstSurface.dirty = true;
				return overlapLines;
			}
			const dstU32 = getSurfaceU32(dstSurface);
			for (let row = rowStart; row < rowEnd; row++) {
				const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
				const memRow = scanLine - scanStart;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
				for (let col = colStart; col < colEnd; col++, dIdx++) {
					const off = rowAddr + ((sx + col) << 2);
					if (off + 3 < memLen) {
						const a = keepAlpha ? memU8[off + 3] : 255;
						dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | (a << 24)) >>> 0;
					} else {
						dstU32[dIdx] = (dstU32[dIdx] | 0xff00_0000) >>> 0;
					}
				}
			}
			dstSurface.dirty = true;
			return overlapLines;
		}

		if (bpp === 24) {
			const dstU32 = getSurfaceU32(dstSurface);
			const inBounds = baseBits + bandRows * stride <= memLen;
			if (inBounds) {
				const span = colEnd - colStart;
				for (let row = rowStart; row < rowEnd; row++) {
					const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
					const memRow = scanLine - scanStart;
					let off = (baseBits + memRow * stride + (sx + colStart) * 3) >>> 0;
					let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
					const dEnd = dIdx + span;
					for (; dIdx < dEnd; dIdx++, off += 3) {
						dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | 0xff00_0000) >>> 0;
					}
				}
				dstSurface.dirty = true;
				return overlapLines;
			}
			for (let row = rowStart; row < rowEnd; row++) {
				const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
				const memRow = scanLine - scanStart;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
				for (let col = colStart; col < colEnd; col++, dIdx++) {
					const off = rowAddr + (sx + col) * 3;
					if (off + 2 < memLen) {
						dstU32[dIdx] = (memU8[off + 2] | (memU8[off + 1] << 8) | (memU8[off] << 16) | 0xff00_0000) >>> 0;
					} else {
						dstU32[dIdx] = (dstU32[dIdx] | 0xff00_0000) >>> 0;
					}
				}
			}
			dstSurface.dirty = true;
			return overlapLines;
		}

		if (bpp === 16) {
			const dstU32 = getSurfaceU32(dstSurface);
			for (let row = rowStart; row < rowEnd; row++) {
				const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
				const memRow = scanLine - scanStart;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
				for (let col = colStart; col < colEnd; col++, dIdx++) {
					const off = rowAddr + ((sx + col) << 1);
					if (off + 1 < memLen) {
						const px = memU8[off] | (memU8[off + 1] << 8);
						const r5 = (px >>> 10) & 0x1f;
						const g5 = (px >>> 5) & 0x1f;
						const b5 = px & 0x1f;
						const r = (r5 << 3) | (r5 >>> 2);
						const g = (g5 << 3) | (g5 >>> 2);
						const b = (b5 << 3) | (b5 >>> 2);
						dstU32[dIdx] = (r | (g << 8) | (b << 16) | 0xff00_0000) >>> 0;
					} else {
						dstU32[dIdx] = 0xff00_0000;
					}
				}
			}
			dstSurface.dirty = true;
			return overlapLines;
		}

		if (bpp === 8) {
			const paletteCount = clrUsed > 0 ? Math.min(256, clrUsed) : 256;
			const pal32 = this.resolveDibPalette32(mem, paletteOffset, paletteCount, entrySize, 256, 8, usage, dstDc);
			const dstU32 = getSurfaceU32(dstSurface);
			for (let row = rowStart; row < rowEnd; row++) {
				const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
				const memRow = scanLine - scanStart;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
				for (let col = colStart; col < colEnd; col++, dIdx++) {
					const off = rowAddr + (sx + col);
					dstU32[dIdx] = off < memLen ? pal32[memU8[off]] : 0xff00_0000;
				}
			}
			dstSurface.dirty = true;
			return overlapLines;
		}

		// 4bpp or 1bpp paletted
		const maxEntries = 1 << bpp;
		const paletteCount = clrUsed > 0 ? Math.min(maxEntries, clrUsed) : maxEntries;
		const pal32 = this.resolveDibPalette32(mem, paletteOffset, paletteCount, entrySize, maxEntries, bpp, usage, dstDc);
		const dstU32 = getSurfaceU32(dstSurface);
		if (bpp === 4) {
			for (let row = rowStart; row < rowEnd; row++) {
				const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
				const memRow = scanLine - scanStart;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
				for (let col = colStart; col < colEnd; col++, dIdx++) {
					const sCol = sx + col;
					const off = rowAddr + (sCol >>> 1);
					const byte = off < memLen ? memU8[off] : 0;
					const idx = (sCol & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					dstU32[dIdx] = pal32[idx];
				}
			}
		} else {
			for (let row = rowStart; row < rowEnd; row++) {
				const scanLine = topDown ? sy + row : sy + (dh - 1 - row);
				const memRow = scanLine - scanStart;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
				for (let col = colStart; col < colEnd; col++, dIdx++) {
					const sCol = sx + col;
					const off = rowAddr + (sCol >>> 3);
					const byte = off < memLen ? memU8[off] : 0;
					const idx = (byte >>> (7 - (sCol & 7))) & 1;
					dstU32[dIdx] = pal32[idx];
				}
			}
		}
		dstSurface.dirty = true;
		return overlapLines;
	}

	stretchDiBits(
		hdc: number,
		dx: number,
		dy: number,
		dw: number,
		dh: number,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		mem: GuestMemory,
		bitsAddr: number,
		bmiAddr: number,
		rop: number,
		usage = 0,
	): number {
		if (dw === 0 || dh === 0 || sw === 0 || sh === 0) return 0;
		const fastLines = this.tryFastDirectDibBlit(
			hdc,
			dx,
			dy,
			dw,
			dh,
			sx,
			sy,
			sw,
			sh,
			mem,
			bitsAddr,
			bmiAddr,
			rop,
			0,
			undefined,
			usage,
		);
		if (fastLines >= 0) return fastLines;
		const dibSurface = this.decodeDib(mem, bmiAddr, bitsAddr, usage, hdc);
		if (!dibSurface) return 0;
		const biSize = mem.readU32(bmiAddr);
		const rawH = biSize === 12 ? mem.readU16(bmiAddr + 6) : mem.readI32(bmiAddr + 8);
		const topDown = rawH < 0;
		// decodeDib produces a top-down surface; bottom-up DIBs measure sy from the bottom edge.
		const srcY = topDown ? sy : dibSurface.height - (sy + sh);
		const tmpDc = this.createCompatibleDc(hdc);
		const tmpBmp = this.createBitmapFromSurface(dibSurface, 32);
		this.selectObject(tmpDc, tmpBmp);
		this.stretchBlt(hdc, dx, dy, dw, dh, tmpDc, sx, srcY, sw, sh, rop);
		this.deleteDc(tmpDc);
		this.deleteObject(tmpBmp);
		return Math.min(Math.abs(sh), dibSurface.height);
	}

	setDiBitsToDevice(
		hdc: number,
		dx: number,
		dy: number,
		w: number,
		h: number,
		sx: number,
		sy: number,
		mem: GuestMemory,
		bitsAddr: number,
		bmiAddr: number,
		startScan?: number,
		cScanLines?: number,
		usage = 0,
	): number {
		if (w <= 0 || h <= 0) return 0;
		const fastLines = this.tryFastDirectDibBlit(
			hdc,
			dx,
			dy,
			w,
			h,
			sx,
			sy,
			w,
			h,
			mem,
			bitsAddr,
			bmiAddr,
			SRCCOPY,
			startScan ?? 0,
			cScanLines,
			usage,
		);
		if (fastLines >= 0) return fastLines;
		const dibSurface = this.decodeDib(mem, bmiAddr, bitsAddr, usage, hdc);
		if (!dibSurface) return 0;
		const biSize = mem.readU32(bmiAddr);
		const rawH = biSize === 12 ? mem.readU16(bmiAddr + 6) : mem.readI32(bmiAddr + 8);
		const topDown = rawH < 0;
		const srcY = topDown ? sy : dibSurface.height - (sy + h);
		const tmpDc = this.createCompatibleDc(hdc);
		const tmpBmp = this.createBitmapFromSurface(dibSurface, 32);
		this.selectObject(tmpDc, tmpBmp);
		this.bitBlt(hdc, dx, dy, w, h, tmpDc, sx, srcY, SRCCOPY);
		this.deleteDc(tmpDc);
		this.deleteObject(tmpBmp);
		return Math.min(h, dibSurface.height);
	}

	// -------------------------------------------------------------------------
	// Text rendering & metrics (Browser Canvas2D rasterizer + 6x12 Node fallback)
	// -------------------------------------------------------------------------
	private getSelectedFont(dc: GdiDc): GdiFont | null {
		const obj = this.getObject(dc.selectedFont);
		return obj && obj.kind === 'font' ? obj : null;
	}

	private ensureTextCanvas(
		minW: number,
		minH: number,
	): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null {
		if (this.textCanvasUnavailable) return null;
		const reqW = Math.min(2048, Math.max(256, minW | 0));
		const reqH = Math.min(512, Math.max(64, minH | 0));
		if (this.textCanvas && this.textCanvasCtx) {
			if (this.textCanvas.width < reqW) this.textCanvas.width = reqW;
			if (this.textCanvas.height < reqH) this.textCanvas.height = reqH;
			return this.textCanvasCtx;
		}
		try {
			if (typeof OffscreenCanvas !== 'undefined') {
				const canvas = new OffscreenCanvas(reqW, reqH);
				const ctx = canvas.getContext('2d', { willReadFrequently: true });
				if (ctx) {
					this.textCanvas = canvas;
					this.textCanvasCtx = ctx;
					return ctx;
				}
			}
			if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
				const canvas = document.createElement('canvas');
				canvas.width = reqW;
				canvas.height = reqH;
				const ctx = canvas.getContext('2d', { willReadFrequently: true });
				if (ctx) {
					this.textCanvas = canvas;
					this.textCanvasCtx = ctx;
					return ctx;
				}
			}
		} catch {
			// Fall back to built-in 6x12 bitmap font in headless environments.
		}
		this.textCanvasUnavailable = true;
		return null;
	}

	private measureCanvasFont(font: GdiFont): CachedFontMetrics | null {
		const ctx = this.ensureTextCanvas(1, 1);
		if (!ctx) return null;
		const { css, px } = buildCssFont(font);
		const cached = this.fontMetricsCache.get(css);
		if (cached) return cached;

		ctx.font = css;
		ctx.textBaseline = 'alphabetic';
		const sample = ctx.measureText('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
		const wideSample = ctx.measureText('W');
		const rawAscent =
			typeof sample.fontBoundingBoxAscent === 'number' && sample.fontBoundingBoxAscent > 0
				? sample.fontBoundingBoxAscent
				: typeof sample.actualBoundingBoxAscent === 'number' && sample.actualBoundingBoxAscent > 0
					? sample.actualBoundingBoxAscent
					: px * 0.8;
		const rawDescent =
			typeof sample.fontBoundingBoxDescent === 'number' && sample.fontBoundingBoxDescent > 0
				? sample.fontBoundingBoxDescent
				: typeof sample.actualBoundingBoxDescent === 'number' && sample.actualBoundingBoxDescent > 0
					? sample.actualBoundingBoxDescent
					: px * 0.25;
		const tmAscent = Math.max(1, Math.ceil(rawAscent));
		const tmDescent = Math.max(1, Math.ceil(rawDescent));
		const tmHeight = Math.max(px, tmAscent + tmDescent);
		const tmAveCharWidth = Math.max(4, Math.ceil(sample.width / 52));
		const tmMaxCharWidth = Math.max(tmAveCharWidth, Math.ceil(wideSample.width));

		const metrics: CachedFontMetrics = {
			tmHeight,
			tmAscent,
			tmDescent,
			tmAveCharWidth,
			tmMaxCharWidth,
		};
		if (this.fontMetricsCache.size >= 256) {
			const oldest = this.fontMetricsCache.keys().next().value;
			if (oldest !== undefined) this.fontMetricsCache.delete(oldest);
		}
		this.fontMetricsCache.set(css, metrics);
		return metrics;
	}

	private rasterizeTextCanvas(font: GdiFont, text: string): RasterizedText | null {
		if (text.length === 0) return null;
		const fm = this.measureCanvasFont(font);
		if (!fm) return null;
		const { css } = buildCssFont(font);
		const crisp = this.crispAliasedText || (font.quality ?? 0) === 3;
		const cacheable = text.length <= 128;
		const cacheKey = cacheable ? `${crisp ? '1' : '0'}\0${css}\0${text}` : '';
		if (cacheable) {
			const hit = this.textRasterCache.get(cacheKey);
			if (hit) {
				// Refresh LRU order.
				this.textRasterCache.delete(cacheKey);
				this.textRasterCache.set(cacheKey, hit);
				return hit;
			}
		}

		const ctx = this.ensureTextCanvas(1, 1);
		if (!ctx) return null;
		ctx.font = css;
		ctx.textBaseline = 'alphabetic';
		const measured = ctx.measureText(text);
		const visualW = Math.max(
			measured.width,
			typeof measured.actualBoundingBoxRight === 'number' ? measured.actualBoundingBoxRight : 0,
		);
		const padRight = font.italic ? 3 : 1;
		const w = Math.min(2048, Math.max(1, Math.ceil(visualW) + padRight));
		const h = Math.min(512, Math.max(1, fm.tmHeight));
		const drawCtx = this.ensureTextCanvas(w, h);
		if (!drawCtx) return null;

		drawCtx.clearRect(0, 0, w, h);
		drawCtx.font = css;
		drawCtx.textBaseline = 'alphabetic';
		drawCtx.textAlign = 'left';
		drawCtx.fillStyle = '#ffffff';
		drawCtx.fillText(text, 0, fm.tmAscent);

		const img = drawCtx.getImageData(0, 0, w, h).data;
		const alpha = new Uint8Array(w * h);
		if (crisp) {
			for (let i = 0; i < alpha.length; i++) {
				alpha[i] = img[i * 4 + 3] >= 128 ? 255 : 0;
			}
		} else {
			for (let i = 0; i < alpha.length; i++) {
				alpha[i] = img[i * 4 + 3];
			}
		}

		const raster: RasterizedText = {
			width: w,
			height: h,
			ascent: fm.tmAscent,
			alpha,
		};
		if (cacheable) {
			if (this.textRasterCache.size >= 1024) {
				const oldest = this.textRasterCache.keys().next().value;
				if (oldest !== undefined) this.textRasterCache.delete(oldest);
			}
			this.textRasterCache.set(cacheKey, raster);
		}
		return raster;
	}

	private getFontCellMetrics(dc: GdiDc): { charW: number; charH: number; bold: boolean; underline: boolean } {
		const obj = this.getSelectedFont(dc);
		if (obj) {
			const scale = obj.height >= 20 ? 2 : 1;
			return {
				charW: FONT_CELL_W * scale,
				charH: FONT_CELL_H * scale,
				bold: obj.weight >= 600,
				underline: obj.underline,
			};
		}
		return { charW: FONT_CELL_W, charH: FONT_CELL_H, bold: false, underline: false };
	}

	// -------------------------------------------------------------------------
	// Native font engine bridge
	// -------------------------------------------------------------------------
	fontToLogFont(font: GdiFont): LogFontSpec {
		return {
			// fonts restored from snapshots taken before lfHeight existed carry the cell height
			height: font.lfHeight ?? (font.stock ? font.height : -font.height),
			width: font.width !== FONT_CELL_W ? font.width : 0,
			escapement: font.escapement ?? 0,
			orientation: font.orientation ?? 0,
			weight: font.weight,
			italic: font.italic,
			underline: font.underline,
			strikeOut: font.strikeOut === true,
			charSet: font.charSet ?? 1,
			outPrecision: font.outPrecision ?? 0,
			clipPrecision: font.clipPrecision ?? 0,
			// Force NONANTIALIASED_QUALITY (3) on the native fontEngine path when crispAliasedText is enabled.
			quality: this.crispAliasedText ? 3 : (font.quality ?? 0),
			pitchAndFamily: font.pitchAndFamily ?? 0,
			faceName: font.faceName,
		};
	}

	private realizeDcFont(dc: GdiDc): RealizedFont | null {
		const font = this.getSelectedFont(dc);
		if (!font) return null;
		return this.fonts.realize(this.fontToLogFont(font));
	}

	getRealizedFont(hdc: number): RealizedFont | null {
		const dc = this.dcs.get(hdc >>> 0);
		return dc ? this.realizeDcFont(dc) : null;
	}

	getCharWidths(hdc: number, first: number, last: number): number[] {
		const out: number[] = [];
		const rf = this.getRealizedFont(hdc);
		for (let c = first; c <= last; c++) {
			out.push(rf ? rf.charAdvance(c) : Math.max(1, this.getTextExtent(hdc, String.fromCharCode(c)).cx));
		}
		return out;
	}

	getCharAbcWidths(hdc: number, codes: readonly number[], isIndex: boolean): AbcWidth[] {
		const rf = this.getRealizedFont(hdc);
		return codes.map((c) => {
			if (!rf) return { a: 0, b: Math.max(1, this.getTextExtent(hdc, String.fromCharCode(c)).cx), c: 0 };
			if (isIndex) return rf.abc(c);
			const r = rf.resolve(c);
			return r.font.abc(r.gid);
		});
	}

	getGlyphIndices(hdc: number, text: string): number[] {
		const rf = this.getRealizedFont(hdc);
		const out: number[] = [];
		for (let i = 0; i < text.length; i++) {
			const c = text.charCodeAt(i);
			out.push(rf ? rf.glyphIndex(c) : c >= 0x20 ? c : 0);
		}
		return out;
	}

	getGlyphOutline(hdc: number, code: number, format: number, isIndex: boolean, matrix: GlyphTransform | null): GlyphOutlineResult | null {
		const rf = this.getRealizedFont(hdc);
		return rf ? engineGlyphOutline(rf, code, format, isIndex, matrix) : null;
	}

	getOutlineTextMetricsBytes(hdc: number, wide: boolean): Uint8Array | null {
		const rf = this.getRealizedFont(hdc);
		return rf ? encodeOutlineTextMetric(rf, wide) : null;
	}

	getKerningPairs(hdc: number): Array<{ first: number; second: number; amount: number }> {
		return this.getRealizedFont(hdc)?.kerningPairs() ?? [];
	}

	getTextFaceName(hdc: number): string {
		const rf = this.getRealizedFont(hdc);
		if (rf) return rf.faceName;
		const dc = this.dcs.get(hdc >>> 0);
		return (dc && this.getSelectedFont(dc)?.faceName) || 'System';
	}

	getFontData(hdc: number): Uint8Array | null {
		const rf = this.getRealizedFont(hdc);
		return rf ? exportTrueType(rf.face) : null;
	}

	getTextExtent(hdc: number, text: string): { cx: number; cy: number } {
		const dc = this.dcs.get(hdc >>> 0);
		if (dc) {
			const rf = this.realizeDcFont(dc);
			if (rf) return { cx: rf.measure(text).width, cy: rf.tm.tmHeight };
			const font = this.getSelectedFont(dc);
			if (font) {
				const fm = this.measureCanvasFont(font);
				const ctx = fm ? this.ensureTextCanvas(1, 1) : null;
				if (fm && ctx) {
					if (text.length === 0) return { cx: 0, cy: fm.tmHeight };
					ctx.font = buildCssFont(font).css;
					const measured = ctx.measureText(text);
					const visualW = Math.max(
						measured.width,
						typeof measured.actualBoundingBoxRight === 'number' ? measured.actualBoundingBoxRight : 0,
					);
					return { cx: Math.ceil(visualW) + (font.italic ? 2 : 0), cy: fm.tmHeight };
				}
			}
		}
		const m = dc ? this.getFontCellMetrics(dc) : { charW: FONT_CELL_W, charH: FONT_CELL_H };
		return { cx: text.length * m.charW, cy: m.charH };
	}

	getTextExtentExPoint(hdc: number, text: string, maxExtent: number): GdiTextExtentEx {
		const dc = this.dcs.get(hdc >>> 0);
		if (dc) {
			const rf = this.realizeDcFont(dc);
			if (rf) {
				const { advances } = rf.measure(text);
				const dx: number[] = new Array(text.length);
				let acc = 0;
				let fitCount = 0;
				for (let i = 0; i < advances.length; i++) {
					acc += advances[i];
					dx[i] = acc;
					if (maxExtent < 0 || acc <= maxExtent) fitCount = i + 1;
				}
				return { fitCount, dx, width: acc, height: rf.tm.tmHeight };
			}
			const font = this.getSelectedFont(dc);
			if (font) {
				const fm = this.measureCanvasFont(font);
				const ctx = fm ? this.ensureTextCanvas(1, 1) : null;
				if (fm && ctx) {
					ctx.font = buildCssFont(font).css;
					const dx: number[] = new Array(text.length);
					let fitCount = 0;
					let acc = 0;
					for (let i = 0; i < text.length; i++) {
						acc += ctx.measureText(text[i]).width;
						const cumW = Math.ceil(acc);
						dx[i] = cumW;
						if (maxExtent < 0 || cumW <= maxExtent) fitCount = i + 1;
					}
					return { fitCount, dx, width: Math.ceil(acc), height: fm.tmHeight };
				}
			}
		}
		const m = dc ? this.getFontCellMetrics(dc) : { charW: FONT_CELL_W, charH: FONT_CELL_H };
		const dx: number[] = new Array(text.length);
		let fitCount = 0;
		for (let i = 0; i < text.length; i++) {
			const cumW = (i + 1) * m.charW;
			dx[i] = cumW;
			if (maxExtent < 0 || cumW <= maxExtent) {
				fitCount = i + 1;
			}
		}
		return {
			fitCount,
			dx,
			width: text.length * m.charW,
			height: m.charH,
		};
	}

	getTextMetrics(hdc: number): {
		tmHeight: number;
		tmAscent: number;
		tmDescent: number;
		tmInternalLeading: number;
		tmExternalLeading: number;
		tmAveCharWidth: number;
		tmMaxCharWidth: number;
		tmWeight: number;
		tmItalic: boolean;
		tmUnderlined: boolean;
		faceName: string;
	} {
		const dc = this.dcs.get(hdc >>> 0);
		const rf = dc ? this.realizeDcFont(dc) : null;
		if (rf) return { ...rf.tm };
		const font = dc ? this.getSelectedFont(dc) : null;
		if (font) {
			const fm = this.measureCanvasFont(font);
			if (fm) {
				return {
					tmHeight: fm.tmHeight,
					tmAscent: fm.tmAscent,
					tmDescent: fm.tmDescent,
					tmInternalLeading: Math.max(0, fm.tmHeight - font.height),
					tmExternalLeading: 0,
					tmAveCharWidth: fm.tmAveCharWidth,
					tmMaxCharWidth: fm.tmMaxCharWidth,
					tmWeight: font.weight || 400,
					tmItalic: font.italic,
					tmUnderlined: font.underline,
					faceName: font.faceName,
				};
			}
		}
		const m = dc ? this.getFontCellMetrics(dc) : { charW: FONT_CELL_W, charH: FONT_CELL_H, bold: false, underline: false };
		const tmHeight = m.charH;
		const tmDescent = Math.max(2, Math.floor(tmHeight / 5));
		return {
			tmHeight,
			tmAscent: tmHeight - tmDescent,
			tmDescent,
			tmInternalLeading: 1,
			tmExternalLeading: 0,
			tmAveCharWidth: m.charW,
			tmMaxCharWidth: m.charW,
			tmWeight: font ? (font.weight || (m.bold ? 700 : 400)) : 400,
			tmItalic: font?.italic ?? false,
			tmUnderlined: font?.underline ?? false,
			faceName: font?.faceName ?? 'MS Sans Serif',
		};
	}

	private renderTextRun(
		surface: GdiSurface,
		clip: GdiRect,
		dc: GdiDc,
		startX: number,
		startY: number,
		text: string,
		underlineIndex = -1,
		dx: readonly number[] | null = null,
		glyphIndices = false,
	): void {
		if (text.length === 0) return;
		const [fgR, fgG, fgB] = colorRefToRgb(dc.textColor);
		const rf = this.realizeDcFont(dc);
		if (rf) {
			if (dc.bkMode === OPAQUE) {
				let w = 0;
				if (dx) for (let i = 0; i < text.length; i++) w += dx[i] ?? 0;
				else w = glyphIndices ? [...text].reduce((a, ch) => a + rf.glyphAdvance(ch.charCodeAt(0)), 0) : rf.measure(text).width;
				const [bgR, bgG, bgB] = colorRefToRgb(dc.bkColor);
				this.fillSurfaceRect(surface, clip, startX, startY, startX + w, startY + rf.tm.tmHeight, bgR, bgG, bgB);
			}
			drawTextRun(surface, clip, rf, startX, startY, text, {
				color: [fgR, fgG, fgB],
				dx,
				glyphIndices,
				underlineIndex,
			});
			surface.dirty = true;
			return;
		}
		const font = this.getSelectedFont(dc);

		// Real browser Canvas2D font rasterizer path
		if (font) {
			const raster = this.rasterizeTextCanvas(font, text);
			if (raster) {
				if (dc.bkMode === OPAQUE) {
					const [bgR, bgG, bgB] = colorRefToRgb(dc.bkColor);
					this.fillSurfaceRect(
						surface,
						clip,
						startX,
						startY,
						startX + raster.width,
						startY + raster.height,
						bgR,
						bgG,
						bgB,
					);
				}

				const x0 = Math.max(clip.left, startX);
				const y0 = Math.max(clip.top, startY);
				const x1 = Math.min(clip.right, startX + raster.width);
				const y1 = Math.min(clip.bottom, startY + raster.height);
				const rgba = surface.rgba;
				const surfW = surface.width;
				const alpha = raster.alpha;
				const rw = raster.width;

				for (let dy = y0; dy < y1; dy++) {
					const sy = dy - startY;
					const srcRow = sy * rw;
					const dstRow = dy * surfW;
					for (let dx = x0; dx < x1; dx++) {
						const a = alpha[srcRow + (dx - startX)];
						if (a === 0) continue;
						const off = (dstRow + dx) * 4;
						if (a === 255) {
							rgba[off] = fgR;
							rgba[off + 1] = fgG;
							rgba[off + 2] = fgB;
							rgba[off + 3] = 255;
						} else {
							const inv = 255 - a;
							rgba[off] = (fgR * a + rgba[off] * inv + 127) / 255;
							rgba[off + 1] = (fgG * a + rgba[off + 1] * inv + 127) / 255;
							rgba[off + 2] = (fgB * a + rgba[off + 2] * inv + 127) / 255;
							rgba[off + 3] = 255;
						}
					}
				}

				const uy = startY + Math.min(raster.height - 1, raster.ascent + 2);
				if (font.underline) {
					this.fillSurfaceRect(surface, clip, startX, uy, startX + raster.width, uy + 1, fgR, fgG, fgB);
				} else if (underlineIndex >= 0 && underlineIndex < text.length) {
					const ctx = this.ensureTextCanvas(1, 1);
					if (ctx) {
						ctx.font = buildCssFont(font).css;
						const ux = startX + Math.floor(ctx.measureText(text.slice(0, underlineIndex)).width);
						const uw = Math.max(4, Math.ceil(ctx.measureText(text[underlineIndex]).width));
						this.fillSurfaceRect(surface, clip, ux, uy, ux + uw, uy + 1, fgR, fgG, fgB);
					}
				}
				surface.dirty = true;
				return;
			}
		}

		// Headless fallback before the font tables load: crisp 5x9 bitmap font inside a 6x12 cell
		const m = this.getFontCellMetrics(dc);
		const scale = m.charH >= 24 ? 2 : 1;
		const totalW = text.length * m.charW;

		if (dc.bkMode === OPAQUE && totalW > 0) {
			const [bgR, bgG, bgB] = colorRefToRgb(dc.bkColor);
			this.fillSurfaceRect(surface, clip, startX, startY, startX + totalW, startY + m.charH, bgR, bgG, bgB);
		}

		let penX = startX;
		for (let i = 0; i < text.length; i++) {
			const code = text.charCodeAt(i);
			const glyph = FONT_5X9[code] ?? FONT_5X9[text.toUpperCase().charCodeAt(i)] ?? FALLBACK_GLYPH_5X9;
			for (let row = 0; row < 9; row++) {
				const bits = glyph[row];
				if (bits === 0) continue;
				for (let col = 0; col < 5; col++) {
					if ((bits & (0x10 >>> col)) === 0) continue;
					const baseX = penX + col * scale;
					const baseY = startY + (row + 1) * scale;
					for (let sy = 0; sy < scale; sy++) {
						for (let sx = 0; sx < scale; sx++) {
							this.plotPixelClipped(surface, clip, baseX + sx, baseY + sy, fgR, fgG, fgB);
							if (m.bold) {
								this.plotPixelClipped(surface, clip, baseX + sx + 1, baseY + sy, fgR, fgG, fgB);
							}
						}
					}
				}
			}
			if (m.underline || i === underlineIndex) {
				const uy = startY + m.charH - 2;
				this.fillSurfaceRect(surface, clip, penX, uy, penX + m.charW - 1, uy + 1, fgR, fgG, fgB);
			}
			penX += m.charW;
		}
		surface.dirty = true;
	}

	textOut(hdc: number, x: number, y: number, text: string): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		const clip = this.getClipBounds(dc, surface);
		const ext = this.getTextExtent(hdc, text);
		const tm = this.getTextMetrics(hdc);

		const updateCp = (dc.textAlign & TA_UPDATECP) !== 0;
		const anchorX = updateCp ? dc.curX : x;
		const anchorY = updateCp ? dc.curY : y;
		let px = this.tx(dc, anchorX);
		let py = this.ty(dc, anchorY);
		const horiz = dc.textAlign & (TA_CENTER | TA_RIGHT);
		if (horiz === TA_RIGHT) px -= ext.cx;
		else if (horiz === TA_CENTER) px -= Math.floor(ext.cx / 2);

		const vert = dc.textAlign & (TA_BOTTOM | TA_BASELINE);
		if (vert === TA_BOTTOM) py -= tm.tmHeight;
		else if (vert === TA_BASELINE) py -= tm.tmAscent;

		this.renderTextRun(surface, clip, dc, px, py, text);
		if (updateCp) {
			if (horiz === TA_RIGHT) dc.curX -= ext.cx;
			else if (horiz === TA_CENTER) dc.curX += Math.floor(ext.cx / 2);
			else dc.curX += ext.cx;
		}
		return true;
	}

	extTextOut(
		hdc: number,
		x: number,
		y: number,
		options: number,
		rect: GdiRect | null,
		text: string,
		dx: readonly number[] | null = null,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		let clip = this.getClipBounds(dc, surface);

		const ETO_OPAQUE = 0x0002;
		const ETO_CLIPPED = 0x0004;
		const glyphIndices = (options & ETO_GLYPH_INDEX) !== 0;
		if (rect) {
			const rl = this.tx(dc, rect.left);
			const rt = this.ty(dc, rect.top);
			const rr = this.tx(dc, rect.right);
			const rb = this.ty(dc, rect.bottom);
			if (options & ETO_OPAQUE) {
				const [bgR, bgG, bgB] = colorRefToRgb(dc.bkColor);
				this.fillSurfaceRect(surface, clip, rl, rt, rr, rb, bgR, bgG, bgB);
			}
			if (options & ETO_CLIPPED) {
				clip = {
					left: Math.max(clip.left, rl),
					top: Math.max(clip.top, rt),
					right: Math.min(clip.right, rr),
					bottom: Math.min(clip.bottom, rb),
				};
			}
		}

		if (text.length > 0) {
			const rf = this.realizeDcFont(dc);
			let cx: number;
			if (dx) cx = dx.slice(0, text.length).reduce((a, b) => a + b, 0);
			else if (rf && glyphIndices) cx = [...text].reduce((a, ch) => a + rf.glyphAdvance(ch.charCodeAt(0)), 0);
			else cx = this.getTextExtent(hdc, text).cx;
			const tm = this.getTextMetrics(hdc);
			const updateCp = (dc.textAlign & TA_UPDATECP) !== 0;
			const anchorX = updateCp ? dc.curX : x;
			const anchorY = updateCp ? dc.curY : y;
			let px = this.tx(dc, anchorX);
			let py = this.ty(dc, anchorY);
			const horiz = dc.textAlign & (TA_CENTER | TA_RIGHT);
			if (horiz === TA_RIGHT) px -= cx;
			else if (horiz === TA_CENTER) px -= Math.floor(cx / 2);

			const vert = dc.textAlign & (TA_BOTTOM | TA_BASELINE);
			if (vert === TA_BOTTOM) py -= tm.tmHeight;
			else if (vert === TA_BASELINE) py -= tm.tmAscent;

			// with an opaque rectangle the cell background is already painted
			const savedMode = dc.bkMode;
			if (rect && options & ETO_OPAQUE) dc.bkMode = TRANSPARENT;
			this.renderTextRun(surface, clip, dc, px, py, text, -1, dx, glyphIndices);
			dc.bkMode = savedMode;
			if (updateCp) {
				if (horiz === TA_RIGHT) dc.curX -= cx;
				else if (horiz === TA_CENTER) dc.curX += Math.floor(cx / 2);
				else dc.curX += cx;
			}
		}
		return true;
	}

	// expands tabs to the next multiple of eight average character widths
	private expandTabs(hdc: number, text: string, avgCharW: number): string {
		if (!text.includes('\t')) return text;
		const stop = Math.max(1, avgCharW * 8);
		const spaceW = Math.max(1, this.getTextExtent(hdc, ' ').cx);
		let out = '';
		for (const ch of text) {
			if (ch !== '\t') {
				out += ch;
				continue;
			}
			const w = this.getTextExtent(hdc, out).cx;
			const target = (Math.floor(w / stop) + 1) * stop;
			out += ' '.repeat(Math.max(1, Math.round((target - w) / spaceW)));
		}
		return out;
	}

	private ellipsize(hdc: number, text: string, maxW: number, path: boolean): string {
		if (this.getTextExtent(hdc, text).cx <= maxW) return text;
		const dots = '...';
		if (path) {
			const cut = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'));
			if (cut > 0) {
				const tail = text.slice(cut);
				let head = text.slice(0, cut);
				while (head.length > 0 && this.getTextExtent(hdc, head + dots + tail).cx > maxW) head = head.slice(0, -1);
				if (head.length > 0) return head + dots + tail;
			}
		}
		let t = text;
		while (t.length > 0 && this.getTextExtent(hdc, t + dots).cx > maxW) t = t.slice(0, -1);
		return t + dots;
	}

	drawText(hdc: number, rawText: string, rect: GdiRect, format: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0;
		const surface = this.getActiveSurface(dc);
		if (!surface) return 0;

		const noPrefix = (format & DT_NOPREFIX) !== 0;
		const singleLine = (format & DT_SINGLELINE) !== 0;
		const calcRect = (format & DT_CALCRECT) !== 0;
		const tm = this.getTextMetrics(hdc);
		const lineH = tm.tmHeight;
		const avgCharW = Math.max(1, tm.tmAveCharWidth);

		// Parse '&' mnemonics
		const parseLine = (line: string): { text: string; underlineIdx: number } => {
			if (noPrefix) return { text: line, underlineIdx: -1 };
			let out = '';
			let underlineIdx = -1;
			for (let i = 0; i < line.length; i++) {
				if (line[i] === '&' && i + 1 < line.length) {
					if (line[i + 1] === '&') {
						out += '&';
						i++;
					} else {
						if (underlineIdx === -1) underlineIdx = out.length;
					}
				} else {
					out += line[i];
				}
			}
			return { text: out, underlineIdx };
		};

		const rawLines = singleLine
			? [rawText.replace(/\r?\n/g, ' ')]
			: rawText.split(/\r?\n/);

		const rectW = Math.max(0, rect.right - rect.left);
		const lines: Array<{ text: string; underlineIdx: number; width: number }> = [];

		for (const rl of rawLines) {
			const parsed = parseLine(rl);
			if ((format & DT_EXPANDTABS) !== 0) parsed.text = this.expandTabs(hdc, parsed.text, avgCharW);
			if (!singleLine && (format & DT_WORDBREAK) !== 0 && rectW >= avgCharW) {
				let rem = parsed.text;
				let first = true;
				while (rem.length > 0 && this.getTextExtent(hdc, rem).cx > rectW) {
					const fit = this.getTextExtentExPoint(hdc, rem, rectW).fitCount;
					const maxChars = Math.max(1, fit);
					if (maxChars >= rem.length) break;
					let split = rem.lastIndexOf(' ', maxChars);
					if (split <= 0) split = maxChars;
					const seg = rem.slice(0, split).trimEnd();
					lines.push({
						text: seg,
						underlineIdx: first && parsed.underlineIdx < split ? parsed.underlineIdx : -1,
						width: this.getTextExtent(hdc, seg).cx,
					});
					rem = rem.slice(split).trimStart();
					first = false;
				}
				lines.push({
					text: rem,
					underlineIdx: first ? parsed.underlineIdx : -1,
					width: this.getTextExtent(hdc, rem).cx,
				});
			} else {
				let text = parsed.text;
				if ((format & (DT_END_ELLIPSIS | DT_PATH_ELLIPSIS | DT_WORD_ELLIPSIS)) !== 0 && rectW > 0) {
					text = this.ellipsize(hdc, text, rectW, (format & DT_PATH_ELLIPSIS) !== 0);
				}
				lines.push({
					text,
					underlineIdx: text === parsed.text ? parsed.underlineIdx : -1,
					width: this.getTextExtent(hdc, text).cx,
				});
			}
		}

		let maxLineW = 0;
		for (const l of lines) {
			maxLineW = Math.max(maxLineW, l.width);
		}
		const totalH = lines.length * lineH;

		if (calcRect) {
			rect.right = rect.left + maxLineW;
			rect.bottom = rect.top + totalH;
			return totalH;
		}

		let clip = this.getClipBounds(dc, surface);
		if ((format & DT_NOCLIP) === 0) {
			clip = {
				left: Math.max(clip.left, this.tx(dc, rect.left)),
				top: Math.max(clip.top, this.ty(dc, rect.top)),
				right: Math.min(clip.right, this.tx(dc, rect.right)),
				bottom: Math.min(clip.bottom, this.ty(dc, rect.bottom)),
			};
		}

		let startY = this.ty(dc, rect.top);
		if (singleLine && (format & DT_VCENTER) !== 0) {
			startY = this.ty(dc, rect.top) + Math.floor((rect.bottom - rect.top - lineH) / 2);
		} else if ((format & DT_BOTTOM) !== 0) {
			startY = this.ty(dc, rect.bottom) - (singleLine ? lineH : totalH);
		}

		for (let i = 0; i < lines.length; i++) {
			const l = lines[i];
			let startX = this.tx(dc, rect.left);
			if (format & DT_CENTER) {
				startX = this.tx(dc, rect.left) + Math.floor((rect.right - rect.left - l.width) / 2);
			} else if (format & DT_RIGHT) {
				startX = this.tx(dc, rect.right) - l.width;
			}
			this.renderTextRun(surface, clip, dc, startX, startY + i * lineH, l.text, l.underlineIdx);
		}

		return totalH;
	}
}
