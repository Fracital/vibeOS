// Complete 32-bit RGBA Software GDI Engine for the x86-32 Win32 HLE subsystem.
// Implements GDI objects (bitmaps, brushes, pens, fonts, palettes, regions),
// device contexts with SaveDC/RestoreDC state stacks, all 256 Win32 ternary ROPs,
// 2D primitives, Win95/Win2k 3D bevels (DrawEdge/DrawFrameControl), DIB decoding,
// and crisp 6x12 ASCII bitmap font rendering.

import type { GuestMemory } from './memory';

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
	0x00c0_c0c0, // 4: COLOR_MENU
	0x00ff_ffff, // 5: COLOR_WINDOW
	0x0000_0000, // 6: COLOR_WINDOWFRAME
	0x0000_0000, // 7: COLOR_MENUTEXT
	0x0000_0000, // 8: COLOR_WINDOWTEXT
	0x00ff_ffff, // 9: COLOR_CAPTIONTEXT
	0x00c0_c0c0, // 10: COLOR_ACTIVEBORDER
	0x00c0_c0c0, // 11: COLOR_INACTIVEBORDER
	0x0080_8080, // 12: COLOR_APPWORKSPACE
	0x0080_0000, // 13: COLOR_HIGHLIGHT
	0x00ff_ffff, // 14: COLOR_HIGHLIGHTTEXT
	0x00c0_c0c0, // 15: COLOR_BTNFACE / COLOR_3DFACE
	0x0080_8080, // 16: COLOR_BTNSHADOW / COLOR_3DSHADOW
	0x0080_8080, // 17: COLOR_GRAYTEXT
	0x0000_0000, // 18: COLOR_BTNTEXT
	0x00c0_c0c0, // 19: COLOR_INACTIVECAPTIONTEXT
	0x00ff_ffff, // 20: COLOR_BTNHIGHLIGHT / COLOR_3DHILIGHT
	0x0000_0000, // 21: COLOR_3DDKSHADOW
	0x00df_dfdf, // 22: COLOR_3DLIGHT
	0x0000_0000, // 23: COLOR_INFOTEXT
	0x00e1_ffff, // 24: COLOR_INFOBK
	0x00c0_c0c0, // 25: unused
	0x00ff_0000, // 26: COLOR_HOTLIGHT
	0x00d0_8410, // 27: COLOR_GRADIENTACTIVECAPTION
	0x00c0_b4a6, // 28: COLOR_GRADIENTINACTIVECAPTION
	0x0080_0000, // 29: COLOR_MENUHILIGHT
	0x00c0_c0c0, // 30: COLOR_MENUBAR
];

export interface GdiRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface GdiSurface {
	width: number;
	height: number;
	rgba: Uint8ClampedArray;
	dirty: boolean;
}

export interface GdiBitmap {
	handle: number;
	kind: 'bitmap';
	surface: GdiSurface;
	bpp: number;
	stock: boolean;
	dibBitsAddr?: number;
}

export interface GdiBrush {
	handle: number;
	kind: 'brush';
	colorRef: number; // 0x00BBGGRR, or -1 for hollow/null
	style: number;
	hatch: number;
	pattern?: GdiSurface;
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
	faceName: string;
	stock: boolean;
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
	viewportOrgX: number;
	viewportOrgY: number;
	windowOrgX: number;
	windowOrgY: number;
	stateStack: GdiDcSavedState[];
}

export function createSurface(width: number, height: number, fillColorRef = 0x00ff_ffff): GdiSurface {
	const w = Math.min(4096, Math.max(1, width | 0));
	const h = Math.min(4096, Math.max(1, height | 0));
	const rgba = new Uint8ClampedArray(w * h * 4);
	const r = fillColorRef & 0xff;
	const g = (fillColorRef >>> 8) & 0xff;
	const b = (fillColorRef >>> 16) & 0xff;
	for (let i = 0; i < rgba.length; i += 4) {
		rgba[i] = r;
		rgba[i + 1] = g;
		rgba[i + 2] = b;
		rgba[i + 3] = 255;
	}
	return { width: w, height: h, rgba, dirty: true };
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

export class GdiEngine {
	private readonly objects = new Map<number, GdiObject>();
	private readonly dcs = new Map<number, GdiDc>();
	private readonly sysColorBrushes = new Map<number, number>();
	private nextGdiHandle = 0x0003_0100;
	private nextDcHandle = 0x0004_0010;
	readonly defaultBitmapHandle: number;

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

		const stockFonts: Array<[number, string, number]> = [
			[OEM_FIXED_FONT, 'Terminal', 12],
			[ANSI_FIXED_FONT, 'Courier', 12],
			[ANSI_VAR_FONT, 'MS Sans Serif', 12],
			[SYSTEM_FONT, 'System', 12],
			[DEVICE_DEFAULT_FONT, 'System', 12],
			[SYSTEM_FIXED_FONT, 'Fixedsys', 12],
			[DEFAULT_GUI_FONT, 'MS Shell Dlg', 12],
		];
		for (const [id, faceName, height] of stockFonts) {
			const handle = (0x8000_0000 | id) >>> 0;
			this.objects.set(handle, {
				handle,
				kind: 'font',
				height,
				width: FONT_CELL_W,
				weight: 400,
				italic: false,
				underline: false,
				faceName,
				stock: true,
			});
		}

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

	getSysColor(index: number): number {
		if (index >= 0 && index < WIN2K_SYS_COLORS.length) {
			return WIN2K_SYS_COLORS[index];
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
		if (obj && obj.kind === 'bitmap') {
			pattern = {
				width: obj.surface.width,
				height: obj.surface.height,
				rgba: new Uint8ClampedArray(obj.surface.rgba),
				dirty: false,
			};
		}
		this.objects.set(handle, {
			handle,
			kind: 'brush',
			colorRef: 0x0080_8080,
			style: BS_PATTERN,
			hatch: 0,
			pattern,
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
			faceName: faceName || 'MS Sans Serif',
			stock: false,
		});
		return handle;
	}

	createCompatibleBitmap(_hdc: number, width: number, height: number): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'bitmap',
			surface: createSurface(Math.max(1, width | 0), Math.max(1, height | 0), 0x0000_0000),
			bpp: 32,
			stock: false,
		});
		return handle;
	}

	createBitmap(width: number, height: number, _planes: number, bpp: number, bits?: Uint8Array): number {
		const w = Math.max(1, width | 0);
		const h = Math.max(1, height | 0);
		const surface = createSurface(w, h, 0x0000_0000);
		if (bits && bits.length > 0) {
			if (bpp === 1) {
				const stride = ((w + 15) >>> 4) * 2;
				for (let y = 0; y < h; y++) {
					for (let x = 0; x < w; x++) {
						const byteOff = y * stride + (x >>> 3);
						const bit = byteOff < bits.length ? (bits[byteOff] >>> (7 - (x & 7))) & 1 : 0;
						const v = bit ? 255 : 0;
						const off = (y * w + x) * 4;
						surface.rgba[off] = v;
						surface.rgba[off + 1] = v;
						surface.rgba[off + 2] = v;
						surface.rgba[off + 3] = 255;
					}
				}
			} else if (bpp === 24 || bpp === 32) {
				const bytesPerPx = bpp >>> 3;
				const stride = ((w * bytesPerPx + 1) & ~1);
				for (let y = 0; y < h; y++) {
					for (let x = 0; x < w; x++) {
						const srcOff = y * stride + x * bytesPerPx;
						if (srcOff + 2 >= bits.length) continue;
						const off = (y * w + x) * 4;
						surface.rgba[off] = bits[srcOff + 2];
						surface.rgba[off + 1] = bits[srcOff + 1];
						surface.rgba[off + 2] = bits[srcOff];
						surface.rgba[off + 3] = 255;
					}
				}
			}
		}
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'bitmap',
			surface,
			bpp: bpp || 32,
			stock: false,
		});
		return handle;
	}

	createBitmapFromSurface(surface: GdiSurface, bpp = 32, dibBitsAddr?: number): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'bitmap',
			surface,
			bpp,
			stock: false,
			dibBitsAddr,
		});
		return handle;
	}

	createPalette(entries: Uint32Array): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'palette',
			entries,
			stock: false,
		});
		return handle;
	}

	createRectRgn(left: number, top: number, right: number, bottom: number): number {
		const handle = this.allocHandle();
		this.objects.set(handle, {
			handle,
			kind: 'region',
			rects: [{ left: left | 0, top: top | 0, right: right | 0, bottom: bottom | 0 }],
			stock: false,
		});
		return handle;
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
				dc.clipRect = obj.rects.length > 0 ? { ...obj.rects[0] } : null;
				return 2; // SIMPLEREGION
			}
		}
	}

	selectClipRgn(hdc: number, hrgn: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0;
		if (hrgn === 0) {
			dc.clipRect = null;
			return 2; // SIMPLEREGION
		}
		const obj = this.objects.get(hrgn >>> 0);
		if (!obj || obj.kind !== 'region') return 0;
		dc.clipRect = obj.rects.length > 0 ? { ...obj.rects[0] } : null;
		return 2;
	}

	intersectClipRect(hdc: number, left: number, top: number, right: number, bottom: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0;
		const r: GdiRect = { left: left | 0, top: top | 0, right: right | 0, bottom: bottom | 0 };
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
		return dc.clipRect.left < dc.clipRect.right && dc.clipRect.top < dc.clipRect.bottom ? 2 : 1; // SIMPLEREGION : NULLREGION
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
		const obj = this.getObject(brushHandle !== undefined ? brushHandle : dc.selectedBrush);
		if (!obj || obj.kind !== 'brush') return null;
		return obj;
	}

	private getPenObj(dc: GdiDc): GdiPen | null {
		const obj = this.getObject(dc.selectedPen);
		if (!obj || obj.kind !== 'pen' || obj.colorRef < 0 || obj.style === PS_NULL) return null;
		return obj;
	}

	private sampleBrushPixel(brush: GdiBrush | null, x: number, y: number): [number, number, number] {
		if (!brush || brush.colorRef < 0) return [0, 0, 0];
		if (brush.style === BS_PATTERN && brush.pattern) {
			const pw = brush.pattern.width;
			const ph = brush.pattern.height;
			const px = ((x % pw) + pw) % pw;
			const py = ((y % ph) + ph) % ph;
			const off = (py * pw + px) * 4;
			return [brush.pattern.rgba[off], brush.pattern.rgba[off + 1], brush.pattern.rgba[off + 2]];
		}
		return colorRefToRgb(brush.colorRef);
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
		if (px < clip.left || px >= clip.right || py < clip.top || py >= clip.bottom) {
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
		for (let i = 0; i < points.length - 1; i++) {
			this.drawBresenhamLine(
				surface,
				clip,
				this.tx(dc, points[i].x),
				this.ty(dc, points[i].y),
				this.tx(dc, points[i + 1].x),
				this.ty(dc, points[i + 1].y),
				r,
				g,
				b,
				pen.width,
				i < points.length - 2,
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
		const brush = this.getBrushObj(dc);
		if (brush && brush.colorRef >= 0 && brush.style !== BS_NULL && pts.length >= 3) {
			let minY = pts[0].y;
			let maxY = pts[0].y;
			for (let i = 1; i < pts.length; i++) {
				if (pts[i].y < minY) minY = pts[i].y;
				if (pts[i].y > maxY) maxY = pts[i].y;
			}
			const yStart = Math.max(clip.top, minY);
			const yEnd = Math.min(clip.bottom - 1, maxY);
			const intersections: number[] = [];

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
					for (let x = x0; x < x1; x++) {
						const [r, g, b] = this.sampleBrushPixel(brush, x, y);
						const off = (y * surface.width + x) * 4;
						surface.rgba[off] = r;
						surface.rgba[off + 1] = g;
						surface.rgba[off + 2] = b;
						surface.rgba[off + 3] = 255;
					}
				}
			}
			surface.dirty = true;
		}

		// Outline with current pen
		const pen = this.getPenObj(dc);
		if (pen) {
			const [r, g, b] = colorRefToRgb(pen.colorRef);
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
		for (let y = y0; y < y1; y++) {
			let off = (y * surface.width + x0) * 4;
			for (let x = x0; x < x1; x++) {
				surface.rgba[off] = r;
				surface.rgba[off + 1] = g;
				surface.rgba[off + 2] = b;
				surface.rgba[off + 3] = 255;
				off += 4;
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
		const l = this.tx(dc, left);
		const t = this.ty(dc, top);
		const r = this.tx(dc, right);
		const b = this.ty(dc, bottom);
		if (brush.style === BS_PATTERN && brush.pattern) {
			const x0 = Math.max(clip.left, l);
			const y0 = Math.max(clip.top, t);
			const x1 = Math.min(clip.right, r);
			const y1 = Math.min(clip.bottom, b);
			for (let y = y0; y < y1; y++) {
				for (let x = x0; x < x1; x++) {
					const [cr, cg, cb] = this.sampleBrushPixel(brush, x, y);
					const off = (y * surface.width + x) * 4;
					surface.rgba[off] = cr;
					surface.rgba[off + 1] = cg;
					surface.rgba[off + 2] = cb;
					surface.rgba[off + 3] = 255;
				}
			}
			surface.dirty = true;
		} else {
			const [cr, cg, cb] = colorRefToRgb(brush.colorRef);
			this.fillSurfaceRect(surface, clip, l, t, r, b, cr, cg, cb);
		}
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
		for (let y = y0; y < y1; y++) {
			let off = (y * surface.width + x0) * 4;
			for (let x = x0; x < x1; x++) {
				surface.rgba[off] = 255 - surface.rgba[off];
				surface.rgba[off + 1] = 255 - surface.rgba[off + 1];
				surface.rgba[off + 2] = 255 - surface.rgba[off + 2];
				surface.rgba[off + 3] = 255;
				off += 4;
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
			const [cr, cg, cb] = colorRefToRgb(brush.colorRef);
			this.fillSurfaceRect(surface, clip, l, t, r, b, cr, cg, cb);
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

	// -------------------------------------------------------------------------
	// Blitting: BitBlt, StretchBlt, PatBlt, TransparentBlt, DIBs
	// -------------------------------------------------------------------------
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

		// Fast paths for common ROPs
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
		if (ropU === PATCOPY) {
			return this.fillRect(hdcDst, dx, dy, dx + w, dy + h, dstDc.selectedBrush);
		}

		const srcDc = hdcSrc !== 0 ? this.dcs.get(hdcSrc >>> 0) : undefined;
		const srcSurface = srcDc ? this.getActiveSurface(srcDc) : null;
		const srcOx = srcDc ? this.tx(srcDc, sx) : sx | 0;
		const srcOy = srcDc ? this.ty(srcDc, sy) : sy | 0;

		// Handle overlapping self-blits safely by snapshotting source rows when srcSurface === dstSurface
		const srcData = srcSurface === dstSurface && srcSurface ? new Uint8ClampedArray(srcSurface.rgba) : srcSurface?.rgba ?? null;
		const brush = this.getBrushObj(dstDc);

		if (ropU === SRCCOPY && srcSurface && srcData) {
			for (let row = 0; row < h; row++) {
				const dRow = y + row;
				const sRow = srcOy + row;
				if (dRow < clip.top || dRow >= clip.bottom || sRow < 0 || sRow >= srcSurface.height) continue;
				for (let col = 0; col < w; col++) {
					const dCol = x + col;
					const sCol = srcOx + col;
					if (dCol < clip.left || dCol >= clip.right || sCol < 0 || sCol >= srcSurface.width) continue;
					const sOff = (sRow * srcSurface.width + sCol) * 4;
					const dOff = (dRow * dstSurface.width + dCol) * 4;
					dstSurface.rgba[dOff] = srcData[sOff];
					dstSurface.rgba[dOff + 1] = srcData[sOff + 1];
					dstSurface.rgba[dOff + 2] = srcData[sOff + 2];
					dstSurface.rgba[dOff + 3] = 255;
				}
			}
			dstSurface.dirty = true;
			return true;
		}

		// General ternary ROP evaluator for all remaining ROPs
		for (let row = 0; row < h; row++) {
			const dRow = y + row;
			if (dRow < clip.top || dRow >= clip.bottom) continue;
			const sRow = srcOy + row;
			const srcRowValid = srcSurface !== null && sRow >= 0 && sRow < srcSurface.height;
			for (let col = 0; col < w; col++) {
				const dCol = x + col;
				if (dCol < clip.left || dCol >= clip.right) continue;
				const sCol = srcOx + col;
				const dOff = (dRow * dstSurface.width + dCol) * 4;
				const dr = dstSurface.rgba[dOff];
				const dg = dstSurface.rgba[dOff + 1];
				const db = dstSurface.rgba[dOff + 2];

				let sr = 0;
				let sg = 0;
				let sb = 0;
				if (srcRowValid && srcSurface && srcData && sCol >= 0 && sCol < srcSurface.width) {
					const sOff = (sRow * srcSurface.width + sCol) * 4;
					sr = srcData[sOff];
					sg = srcData[sOff + 1];
					sb = srcData[sOff + 2];
				}
				const [pr, pg, pb] = this.sampleBrushPixel(brush, dCol, dRow);

				dstSurface.rgba[dOff] = evalTernaryRopByte(ropIdx, dr, sr, pr);
				dstSurface.rgba[dOff + 1] = evalTernaryRopByte(ropIdx, dg, sg, pg);
				dstSurface.rgba[dOff + 2] = evalTernaryRopByte(ropIdx, db, sb, pb);
				dstSurface.rgba[dOff + 3] = 255;
			}
		}
		dstSurface.dirty = true;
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

		const srcDc = hdcSrc !== 0 ? this.dcs.get(hdcSrc >>> 0) : undefined;
		const srcSurface = srcDc ? this.getActiveSurface(srcDc) : null;
		const srcData = srcSurface === dstSurface && srcSurface ? new Uint8ClampedArray(srcSurface.rgba) : srcSurface?.rgba ?? null;
		const srcX0 = srcDc ? this.tx(srcDc, sw < 0 ? sx + sw : sx) : sx | 0;
		const srcY0 = srcDc ? this.ty(srcDc, sh < 0 ? sy + sh : sy) : sy | 0;
		const absSw = Math.max(1, Math.abs(sw | 0));
		const absSh = Math.max(1, Math.abs(sh | 0));

		const ropU = rop >>> 0;
		const ropIdx = (ropU >>> 16) & 0xff;
		const brush = this.getBrushObj(dstDc);

		for (let row = 0; row < absDh; row++) {
			const dRow = dstY0 + row;
			if (dRow < clip.top || dRow >= clip.bottom) continue;
			const mappedRow = Math.floor((row * absSh) / absDh);
			const sRow = srcY0 + (flipY ? absSh - 1 - mappedRow : mappedRow);
			const sRowValid = srcSurface !== null && sRow >= 0 && sRow < srcSurface.height;

			for (let col = 0; col < absDw; col++) {
				const dCol = dstX0 + col;
				if (dCol < clip.left || dCol >= clip.right) continue;
				const mappedCol = Math.floor((col * absSw) / absDw);
				const sCol = srcX0 + (flipX ? absSw - 1 - mappedCol : mappedCol);

				let sr = 0;
				let sg = 0;
				let sb = 0;
				if (sRowValid && srcSurface && srcData && sCol >= 0 && sCol < srcSurface.width) {
					const sOff = (sRow * srcSurface.width + sCol) * 4;
					sr = srcData[sOff];
					sg = srcData[sOff + 1];
					sb = srcData[sOff + 2];
				}

				const dOff = (dRow * dstSurface.width + dCol) * 4;
				if (ropU === SRCCOPY) {
					dstSurface.rgba[dOff] = sr;
					dstSurface.rgba[dOff + 1] = sg;
					dstSurface.rgba[dOff + 2] = sb;
					dstSurface.rgba[dOff + 3] = 255;
				} else {
					const [pr, pg, pb] = this.sampleBrushPixel(brush, dCol, dRow);
					dstSurface.rgba[dOff] = evalTernaryRopByte(ropIdx, dstSurface.rgba[dOff], sr, pr);
					dstSurface.rgba[dOff + 1] = evalTernaryRopByte(ropIdx, dstSurface.rgba[dOff + 1], sg, pg);
					dstSurface.rgba[dOff + 2] = evalTernaryRopByte(ropIdx, dstSurface.rgba[dOff + 2], sb, pb);
					dstSurface.rgba[dOff + 3] = 255;
				}
			}
		}
		dstSurface.dirty = true;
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
		const [tr, tg, tb] = colorRefToRgb(crTransparent & 0x00ff_ffff);
		const dstX0 = this.tx(dstDc, dx);
		const dstY0 = this.ty(dstDc, dy);
		const srcX0 = this.tx(srcDc, sx);
		const srcY0 = this.ty(srcDc, sy);

		for (let row = 0; row < dh; row++) {
			const dRow = dstY0 + row;
			if (dRow < clip.top || dRow >= clip.bottom) continue;
			const sRow = srcY0 + Math.floor((row * sh) / dh);
			if (sRow < 0 || sRow >= srcSurface.height) continue;
			for (let col = 0; col < dw; col++) {
				const dCol = dstX0 + col;
				if (dCol < clip.left || dCol >= clip.right) continue;
				const sCol = srcX0 + Math.floor((col * sw) / dw);
				if (sCol < 0 || sCol >= srcSurface.width) continue;
				const sOff = (sRow * srcSurface.width + sCol) * 4;
				const sr = srcSurface.rgba[sOff];
				const sg = srcSurface.rgba[sOff + 1];
				const sb = srcSurface.rgba[sOff + 2];
				if (sr === tr && sg === tg && sb === tb) continue;
				const dOff = (dRow * dstSurface.width + dCol) * 4;
				dstSurface.rgba[dOff] = sr;
				dstSurface.rgba[dOff + 1] = sg;
				dstSurface.rgba[dOff + 2] = sb;
				dstSurface.rgba[dOff + 3] = 255;
			}
		}
		dstSurface.dirty = true;
		return true;
	}

	// Decode a Windows DIB (BITMAPINFOHEADER + optional palette + pixel bits) into a GdiSurface.
	decodeDib(
		mem: GuestMemory,
		bmiAddr: number,
		bitsAddr: number,
	): GdiSurface | null {
		if (bmiAddr === 0 || bitsAddr === 0) return null;
		const biSize = mem.readU32(bmiAddr);
		if (biSize < 12) return null;

		let width: number;
		let rawHeight: number;
		let bpp: number;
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
			clrUsed = mem.readU32(bmiAddr + 32);
			paletteOffset = bmiAddr + biSize;
		}

		const height = Math.abs(rawHeight);
		const topDown = rawHeight < 0;
		if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;

		const paletteCount = bpp <= 8 ? (clrUsed > 0 ? clrUsed : 1 << bpp) : 0;
		const palette = new Uint8Array(paletteCount * 3);
		const entrySize = biSize === 12 ? 3 : 4;
		for (let i = 0; i < paletteCount; i++) {
			const pAddr = paletteOffset + i * entrySize;
			palette[i * 3] = mem.readU8(pAddr + 2); // R
			palette[i * 3 + 1] = mem.readU8(pAddr + 1); // G
			palette[i * 3 + 2] = mem.readU8(pAddr); // B
		}

		const stride = (((width * bpp + 31) >>> 5) << 2);
		const surface = createSurface(width, height, 0x0000_0000);
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const dst = surface.rgba;
		const baseBits = bitsAddr >>> 0;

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
			const pal32 = new Uint32Array(256);
			for (let i = 0; i < 256; i++) {
				if (i < paletteCount) {
					pal32[i] = (palette[i * 3] | (palette[i * 3 + 1] << 8) | (palette[i * 3 + 2] << 16) | 0xff00_0000) >>> 0;
				} else {
					pal32[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
				}
			}
			const dstU32 = new Uint32Array(dst.buffer, dst.byteOffset, width * height);
			for (let row = 0; row < height; row++) {
				const srcRow = topDown ? row : height - 1 - row;
				const rowAddr = (baseBits + srcRow * stride) >>> 0;
				let dIdx = row * width;
				for (let col = 0; col < width; col++, dIdx++) {
					const off = rowAddr + col;
					dstU32[dIdx] = off < memLen ? pal32[memU8[off]] : 0xff00_0000;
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
				} else if (bpp === 16) {
					const px = mem.readU16(rowAddr + col * 2);
					r = ((px >>> 10) & 0x1f) * 8;
					g = ((px >>> 5) & 0x1f) * 8;
					b = (px & 0x1f) * 8;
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
		let clrUsed = 0;

		if (biSize === 12) {
			width = view.getUint16(4, true);
			rawHeight = view.getUint16(6, true);
			bpp = view.getUint16(10, true);
		} else {
			width = view.getInt32(4, true);
			rawHeight = view.getInt32(8, true);
			bpp = view.getUint16(14, true);
			clrUsed = view.getUint32(32, true);
		}

		const height = Math.abs(rawHeight);
		const topDown = rawHeight < 0;
		if (width <= 0 || height <= 0 || width > 4096 || height > 4096) return null;

		const paletteCount = bpp <= 8 ? (clrUsed > 0 ? clrUsed : 1 << bpp) : 0;
		const entrySize = biSize === 12 ? 3 : 4;
		const palette = new Uint8Array(paletteCount * 3);
		for (let i = 0; i < paletteCount; i++) {
			const off = biSize + i * entrySize;
			if (off + 2 >= bytes.length) break;
			palette[i * 3] = bytes[off + 2];
			palette[i * 3 + 1] = bytes[off + 1];
			palette[i * 3 + 2] = bytes[off];
		}

		const bitsOffset = biSize + paletteCount * entrySize;
		const stride = (((width * bpp + 31) >>> 5) << 2);
		const surface = createSurface(width, height, 0x0000_0000);

		for (let row = 0; row < height; row++) {
			const srcRow = topDown ? row : height - 1 - row;
			const rowOff = bitsOffset + srcRow * stride;
			if (rowOff >= bytes.length) continue;
			for (let col = 0; col < width; col++) {
				let r = 0;
				let g = 0;
				let b = 0;
				if (bpp === 1) {
					const bo = rowOff + (col >>> 3);
					const idx = bo < bytes.length ? (bytes[bo] >>> (7 - (col & 7))) & 1 : 0;
					if (idx < paletteCount) {
						r = palette[idx * 3];
						g = palette[idx * 3 + 1];
						b = palette[idx * 3 + 2];
					} else {
						r = g = b = idx ? 255 : 0;
					}
				} else if (bpp === 4) {
					const bo = rowOff + (col >>> 1);
					const byte = bo < bytes.length ? bytes[bo] : 0;
					const idx = (col & 1) === 0 ? (byte >>> 4) & 0x0f : byte & 0x0f;
					if (idx < paletteCount) {
						r = palette[idx * 3];
						g = palette[idx * 3 + 1];
						b = palette[idx * 3 + 2];
					}
				} else if (bpp === 8) {
					const bo = rowOff + col;
					const idx = bo < bytes.length ? bytes[bo] : 0;
					if (idx < paletteCount) {
						r = palette[idx * 3];
						g = palette[idx * 3 + 1];
						b = palette[idx * 3 + 2];
					} else {
						r = g = b = idx;
					}
				} else if (bpp === 16) {
					const bo = rowOff + col * 2;
					if (bo + 1 < bytes.length) {
						const px = view.getUint16(bo, true);
						r = ((px >>> 10) & 0x1f) * 8;
						g = ((px >>> 5) & 0x1f) * 8;
						b = (px & 0x1f) * 8;
					}
				} else if (bpp === 24) {
					const bo = rowOff + col * 3;
					if (bo + 2 < bytes.length) {
						b = bytes[bo];
						g = bytes[bo + 1];
						r = bytes[bo + 2];
					}
				} else if (bpp === 32) {
					const bo = rowOff + col * 4;
					if (bo + 2 < bytes.length) {
						b = bytes[bo];
						g = bytes[bo + 1];
						r = bytes[bo + 2];
					}
				}
				const dOff = (row * width + col) * 4;
				surface.rgba[dOff] = r;
				surface.rgba[dOff + 1] = g;
				surface.rgba[dOff + 2] = b;
				surface.rgba[dOff + 3] = 255;
			}
		}
		return surface;
	}

	// Fast zero-allocation direct DIB -> surface SRCCOPY path for 1:1 32bpp/24bpp/8bpp blits.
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
	): number {
		if ((rop >>> 0) !== SRCCOPY || dw <= 0 || dh <= 0 || dw !== sw || dh !== sh) return -1;
		if (bmiAddr === 0 || bitsAddr === 0) return -1;
		const dstDc = this.dcs.get(hdc >>> 0);
		if (!dstDc) return -1;
		const dstSurface = this.getActiveSurface(dstDc);
		if (!dstSurface) return -1;

		const biSize = mem.readU32(bmiAddr);
		if (biSize < 40) return -1;
		const dibW = mem.readI32(bmiAddr + 4);
		const rawH = mem.readI32(bmiAddr + 8);
		const bpp = mem.readU16(bmiAddr + 14);
		const comp = mem.readU32(bmiAddr + 16);
		if (comp !== 0 || (bpp !== 32 && bpp !== 24 && bpp !== 8)) return -1;
		const dibH = Math.abs(rawH);
		const topDown = rawH < 0;
		if (dibW <= 0 || dibH <= 0 || dibW > 4096 || dibH > 4096) return -1;

		const clip = this.getClipBounds(dstDc, dstSurface);
		const dstX0 = this.tx(dstDc, dx);
		const dstY0 = this.ty(dstDc, dy);

		// Compute clipped iteration range [colStart..colEnd) x [rowStart..rowEnd)
		const colStart = Math.max(0, clip.left - dstX0, -sx);
		const colEnd = Math.min(dw, clip.right - dstX0, dibW - sx);
		const rowStart = Math.max(0, clip.top - dstY0, -sy);
		const rowEnd = Math.min(dh, clip.bottom - dstY0, dibH - sy);
		if (colStart >= colEnd || rowStart >= rowEnd) {
			dstSurface.dirty = true;
			return dibH;
		}

		const stride = (((dibW * bpp + 31) >>> 5) << 2);
		const baseBits = bitsAddr >>> 0;
		const memU8 = mem.u8;
		const memLen = memU8.length;
		const dstW = dstSurface.width;
		const dstRgba = dstSurface.rgba;

		if (bpp === 32) {
			const aligned = (baseBits & 3) === 0 && (stride & 3) === 0 && baseBits + dibH * stride <= memLen;
			if (aligned) {
				const memU32 = mem.u32;
				const dstU32 = new Uint32Array(dstRgba.buffer, dstRgba.byteOffset, dstW * dstSurface.height);
				const baseU32 = baseBits >>> 2;
				const strideU32 = stride >>> 2;
				const span = colEnd - colStart;
				for (let row = rowStart; row < rowEnd; row++) {
					const sRow = sy + row;
					const memRow = topDown ? sRow : dibH - 1 - sRow;
					let sIdx = baseU32 + memRow * strideU32 + (sx + colStart);
					let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
					const dEnd = dIdx + span;
					for (; dIdx < dEnd; dIdx++, sIdx++) {
						const px = memU32[sIdx];
						dstU32[dIdx] = ((px & 0x0000_ff00) | ((px & 0x00ff_0000) >>> 16) | ((px & 0x0000_00ff) << 16) | 0xff00_0000) >>> 0;
					}
				}
				dstSurface.dirty = true;
				return dibH;
			}
			for (let row = rowStart; row < rowEnd; row++) {
				const sRow = sy + row;
				const memRow = topDown ? sRow : dibH - 1 - sRow;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dOff = ((dstY0 + row) * dstW + (dstX0 + colStart)) * 4;
				for (let col = colStart; col < colEnd; col++, dOff += 4) {
					const off = rowAddr + ((sx + col) << 2);
					if (off + 2 < memLen) {
						dstRgba[dOff] = memU8[off + 2];
						dstRgba[dOff + 1] = memU8[off + 1];
						dstRgba[dOff + 2] = memU8[off];
					}
					dstRgba[dOff + 3] = 255;
				}
			}
			dstSurface.dirty = true;
			return dibH;
		}

		if (bpp === 24) {
			for (let row = rowStart; row < rowEnd; row++) {
				const sRow = sy + row;
				const memRow = topDown ? sRow : dibH - 1 - sRow;
				const rowAddr = (baseBits + memRow * stride) >>> 0;
				let dOff = ((dstY0 + row) * dstW + (dstX0 + colStart)) * 4;
				for (let col = colStart; col < colEnd; col++, dOff += 4) {
					const off = rowAddr + (sx + col) * 3;
					if (off + 2 < memLen) {
						dstRgba[dOff] = memU8[off + 2];
						dstRgba[dOff + 1] = memU8[off + 1];
						dstRgba[dOff + 2] = memU8[off];
					}
					dstRgba[dOff + 3] = 255;
				}
			}
			dstSurface.dirty = true;
			return dibH;
		}

		// 8bpp paletted
		const clrUsed = mem.readU32(bmiAddr + 32);
		const paletteCount = clrUsed > 0 ? Math.min(256, clrUsed) : 256;
		const paletteOffset = (bmiAddr + biSize) >>> 0;
		const pal32 = new Uint32Array(256);
		for (let i = 0; i < 256; i++) {
			if (i < paletteCount && paletteOffset + i * 4 + 2 < memLen) {
				const pOff = paletteOffset + i * 4;
				pal32[i] = (memU8[pOff + 2] | (memU8[pOff + 1] << 8) | (memU8[pOff] << 16) | 0xff00_0000) >>> 0;
			} else {
				pal32[i] = (i | (i << 8) | (i << 16) | 0xff00_0000) >>> 0;
			}
		}
		const dstU32 = new Uint32Array(dstRgba.buffer, dstRgba.byteOffset, dstW * dstSurface.height);
		for (let row = rowStart; row < rowEnd; row++) {
			const sRow = sy + row;
			const memRow = topDown ? sRow : dibH - 1 - sRow;
			const rowAddr = (baseBits + memRow * stride) >>> 0;
			let dIdx = (dstY0 + row) * dstW + (dstX0 + colStart);
			for (let col = colStart; col < colEnd; col++, dIdx++) {
				const off = rowAddr + (sx + col);
				dstU32[dIdx] = off < memLen ? pal32[memU8[off]] : 0xff00_0000;
			}
		}
		dstSurface.dirty = true;
		return dibH;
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
	): number {
		const fastLines = this.tryFastDirectDibBlit(hdc, dx, dy, dw, dh, sx, sy, sw, sh, mem, bitsAddr, bmiAddr, rop);
		if (fastLines >= 0) return fastLines;
		const dibSurface = this.decodeDib(mem, bmiAddr, bitsAddr);
		if (!dibSurface) return 0;
		const tmpDc = this.createCompatibleDc(hdc);
		const tmpBmp = this.createBitmapFromSurface(dibSurface, 32);
		this.selectObject(tmpDc, tmpBmp);
		this.stretchBlt(hdc, dx, dy, dw, dh, tmpDc, sx, sy, sw, sh, rop);
		this.deleteDc(tmpDc);
		this.deleteObject(tmpBmp);
		return dibSurface.height;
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
	): number {
		const fastLines = this.tryFastDirectDibBlit(hdc, dx, dy, w, h, sx, sy, w, h, mem, bitsAddr, bmiAddr, SRCCOPY);
		if (fastLines >= 0) return Math.min(h, fastLines);
		const dibSurface = this.decodeDib(mem, bmiAddr, bitsAddr);
		if (!dibSurface) return 0;
		const tmpDc = this.createCompatibleDc(hdc);
		const tmpBmp = this.createBitmapFromSurface(dibSurface, 32);
		this.selectObject(tmpDc, tmpBmp);
		this.bitBlt(hdc, dx, dy, w, h, tmpDc, sx, sy, SRCCOPY);
		this.deleteDc(tmpDc);
		this.deleteObject(tmpBmp);
		return Math.min(h, dibSurface.height);
	}

	// -------------------------------------------------------------------------
	// Text rendering & metrics (crisp 6x12 bitmap font)
	// -------------------------------------------------------------------------
	private getFontCellMetrics(dc: GdiDc): { charW: number; charH: number; bold: boolean; underline: boolean } {
		const obj = this.getObject(dc.selectedFont);
		if (obj && obj.kind === 'font') {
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

	getTextExtent(hdc: number, text: string): { cx: number; cy: number } {
		const dc = this.dcs.get(hdc >>> 0);
		const m = dc ? this.getFontCellMetrics(dc) : { charW: FONT_CELL_W, charH: FONT_CELL_H };
		return { cx: text.length * m.charW, cy: m.charH };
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
	} {
		const dc = this.dcs.get(hdc >>> 0);
		const m = dc ? this.getFontCellMetrics(dc) : { charW: FONT_CELL_W, charH: FONT_CELL_H, bold: false };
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
			tmWeight: m.bold ? 700 : 400,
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
	): void {
		const m = this.getFontCellMetrics(dc);
		const scale = m.charH >= 24 ? 2 : 1;
		const totalW = text.length * m.charW;
		const [fgR, fgG, fgB] = colorRefToRgb(dc.textColor);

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

		let px = this.tx(dc, x);
		let py = this.ty(dc, y);
		const horiz = dc.textAlign & (TA_CENTER | TA_RIGHT);
		if (horiz === TA_RIGHT) px -= ext.cx;
		else if (horiz === TA_CENTER) px -= Math.floor(ext.cx / 2);

		const vert = dc.textAlign & (TA_BOTTOM | TA_BASELINE);
		if (vert === TA_BOTTOM) py -= ext.cy;
		else if (vert === TA_BASELINE) py -= Math.floor(ext.cy * 0.8);

		this.renderTextRun(surface, clip, dc, px, py, text);
		return true;
	}

	extTextOut(
		hdc: number,
		x: number,
		y: number,
		options: number,
		rect: GdiRect | null,
		text: string,
	): boolean {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return false;
		const surface = this.getActiveSurface(dc);
		if (!surface) return false;
		let clip = this.getClipBounds(dc, surface);

		const ETO_OPAQUE = 0x0002;
		const ETO_CLIPPED = 0x0004;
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
			this.renderTextRun(surface, clip, dc, this.tx(dc, x), this.ty(dc, y), text);
		}
		return true;
	}

	drawText(hdc: number, rawText: string, rect: GdiRect, format: number): number {
		const dc = this.dcs.get(hdc >>> 0);
		if (!dc) return 0;
		const surface = this.getActiveSurface(dc);
		if (!surface) return 0;

		const noPrefix = (format & DT_NOPREFIX) !== 0;
		const singleLine = (format & DT_SINGLELINE) !== 0;
		const calcRect = (format & DT_CALCRECT) !== 0;
		const m = this.getFontCellMetrics(dc);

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
		const lines: Array<{ text: string; underlineIdx: number }> = [];

		for (const rl of rawLines) {
			const parsed = parseLine(rl);
			if (!singleLine && (format & DT_WORDBREAK) !== 0 && rectW >= m.charW) {
				const maxChars = Math.max(1, Math.floor(rectW / m.charW));
				let rem = parsed.text;
				let first = true;
				while (rem.length > maxChars) {
					let split = rem.lastIndexOf(' ', maxChars);
					if (split <= 0) split = maxChars;
					lines.push({
						text: rem.slice(0, split).trimEnd(),
						underlineIdx: first && parsed.underlineIdx < split ? parsed.underlineIdx : -1,
					});
					rem = rem.slice(split).trimStart();
					first = false;
				}
				lines.push({ text: rem, underlineIdx: first ? parsed.underlineIdx : -1 });
			} else {
				lines.push(parsed);
			}
		}

		let maxLineW = 0;
		for (const l of lines) {
			maxLineW = Math.max(maxLineW, l.text.length * m.charW);
		}
		const totalH = lines.length * m.charH;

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
			startY = this.ty(dc, rect.top) + Math.floor((rect.bottom - rect.top - m.charH) / 2);
		} else if (singleLine && (format & DT_BOTTOM) !== 0) {
			startY = this.ty(dc, rect.bottom) - m.charH;
		}

		for (let i = 0; i < lines.length; i++) {
			const l = lines[i];
			const lw = l.text.length * m.charW;
			let startX = this.tx(dc, rect.left);
			if (format & DT_CENTER) {
				startX = this.tx(dc, rect.left) + Math.floor((rect.right - rect.left - lw) / 2);
			} else if (format & DT_RIGHT) {
				startX = this.tx(dc, rect.right) - lw;
			}
			this.renderTextRun(surface, clip, dc, startX, startY + i * m.charH, l.text, l.underlineIdx);
		}

		return totalH;
	}
}
