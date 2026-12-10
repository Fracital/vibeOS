// Native TypeScript win32k.sys kernel-mode Shadow SSDT (0x1000+) engine.
// Executes NtUser* and NtGdi* syscalls directly against native RGBA surfaces and 1:1 host input
// for both the kernel-less NT runtime and vibeDOS INT 2Eh / SYSENTER offload.

import { NtStatus } from '../types';

export type Win32kOsVersion = 'nt50' | 'nt51' | 'nt61';

export type Win32kSyscallName =
	| 'NtGdiBitBlt'
	| 'NtGdiCombineRgn'
	| 'NtGdiCreateCompatibleBitmap'
	| 'NtGdiCreateCompatibleDC'
	| 'NtGdiCreateRectRgn'
	| 'NtGdiCreateSolidBrush'
	| 'NtGdiDeleteObjectApp'
	| 'NtGdiExtTextOutW'
	| 'NtGdiFlush'
	| 'NtGdiGetPixel'
	| 'NtGdiPatBlt'
	| 'NtGdiPolyPatBlt'
	| 'NtGdiSelectBitmap'
	| 'NtGdiSelectBrush'
	| 'NtGdiSelectFont'
	| 'NtGdiSelectPen'
	| 'NtGdiSetPixel'
	| 'NtGdiStretchBlt'
	| 'NtUserBeginPaint'
	| 'NtUserCreateWindowEx'
	| 'NtUserDestroyWindow'
	| 'NtUserEndPaint'
	| 'NtUserGetAsyncKeyState'
	| 'NtUserGetCursorPos'
	| 'NtUserGetDC'
	| 'NtUserGetForegroundWindow'
	| 'NtUserGetMessage'
	| 'NtUserMoveWindow'
	| 'NtUserPeekMessage'
	| 'NtUserPostMessage'
	| 'NtUserRegisterClassExWOW'
	| 'NtUserReleaseCapture'
	| 'NtUserReleaseDC'
	| 'NtUserSetCapture'
	| 'NtUserSetCursorPos'
	| 'NtUserSetWindowPos'
	| 'NtUserShowWindow'
	| 'NtUserSystemParametersInfo';

// Windows 2000 (NT 5.0 x86) Shadow SSDT numbers (0x1000+).
export const WIN32K_SSDT_NT50: Readonly<Record<number, Win32kSyscallName>> = {
	0x100d: 'NtGdiBitBlt',
	0x1027: 'NtGdiCombineRgn',
	0x1030: 'NtGdiCreateCompatibleBitmap',
	0x1031: 'NtGdiCreateCompatibleDC',
	0x1049: 'NtGdiCreateRectRgn',
	0x104b: 'NtGdiCreateSolidBrush',
	0x1054: 'NtGdiDeleteObjectApp',
	0x107d: 'NtGdiExtTextOutW',
	0x1082: 'NtGdiFlush',
	0x10a7: 'NtGdiGetPixel',
	0x10df: 'NtGdiPatBlt',
	0x10e4: 'NtGdiPolyPatBlt',
	0x10f0: 'NtGdiSelectBitmap',
	0x10f1: 'NtGdiSelectBrush',
	0x10f3: 'NtGdiSelectFont',
	0x10f4: 'NtGdiSelectPen',
	0x1105: 'NtGdiSetPixel',
	0x110f: 'NtGdiStretchBlt',
	0x1131: 'NtUserBeginPaint',
	0x1151: 'NtUserCreateWindowEx',
	0x115d: 'NtUserDestroyWindow',
	0x116d: 'NtUserEndPaint',
	0x1177: 'NtUserGetAsyncKeyState',
	0x1186: 'NtUserGetDC',
	0x118b: 'NtUserGetForegroundWindow',
	0x1192: 'NtUserGetMessage',
	0x11b7: 'NtUserMoveWindow',
	0x11be: 'NtUserPeekMessage',
	0x11c3: 'NtUserPostMessage',
	0x11d3: 'NtUserRegisterClassExWOW',
	0x11e0: 'NtUserReleaseDC',
	0x11eb: 'NtUserSetCapture',
	0x1200: 'NtUserSetWindowPos',
	0x120c: 'NtUserShowWindow',
	0x1215: 'NtUserSystemParametersInfo',
	0x1240: 'NtUserGetCursorPos',
	0x1241: 'NtUserSetCursorPos',
	0x1242: 'NtUserReleaseCapture',
};

// Windows XP (NT 5.1 x86) Shadow SSDT numbers (0x1000+).
export const WIN32K_SSDT_NT51: Readonly<Record<number, Win32kSyscallName>> = {
	0x100d: 'NtGdiBitBlt',
	0x1028: 'NtGdiCombineRgn',
	0x1031: 'NtGdiCreateCompatibleBitmap',
	0x1032: 'NtGdiCreateCompatibleDC',
	0x104a: 'NtGdiCreateRectRgn',
	0x104c: 'NtGdiCreateSolidBrush',
	0x1055: 'NtGdiDeleteObjectApp',
	0x1080: 'NtGdiExtTextOutW',
	0x1085: 'NtGdiFlush',
	0x10ab: 'NtGdiGetPixel',
	0x10e5: 'NtGdiPatBlt',
	0x10ea: 'NtGdiPolyPatBlt',
	0x10f6: 'NtGdiSelectBitmap',
	0x10f7: 'NtGdiSelectBrush',
	0x10f9: 'NtGdiSelectFont',
	0x10fa: 'NtGdiSelectPen',
	0x110b: 'NtGdiSetPixel',
	0x1115: 'NtGdiStretchBlt',
	0x1136: 'NtUserBeginPaint',
	0x1157: 'NtUserCreateWindowEx',
	0x1163: 'NtUserDestroyWindow',
	0x1174: 'NtUserEndPaint',
	0x117f: 'NtUserGetAsyncKeyState',
	0x118f: 'NtUserGetDC',
	0x1194: 'NtUserGetForegroundWindow',
	0x119b: 'NtUserGetMessage',
	0x11c2: 'NtUserMoveWindow',
	0x11c9: 'NtUserPeekMessage',
	0x11ce: 'NtUserPostMessage',
	0x11df: 'NtUserRegisterClassExWOW',
	0x11ec: 'NtUserReleaseDC',
	0x11f7: 'NtUserSetCapture',
	0x120d: 'NtUserSetWindowPos',
	0x1219: 'NtUserShowWindow',
	0x1222: 'NtUserSystemParametersInfo',
	0x129a: 'NtUserGetCursorPos',
	0x129b: 'NtUserSetCursorPos',
	0x129c: 'NtUserReleaseCapture',
};

// Windows 7 (NT 6.1 x86) Shadow SSDT numbers (0x1000+).
export const WIN32K_SSDT_NT61: Readonly<Record<number, Win32kSyscallName>> = {
	0x100e: 'NtGdiBitBlt',
	0x102b: 'NtGdiCombineRgn',
	0x1035: 'NtGdiCreateCompatibleBitmap',
	0x1036: 'NtGdiCreateCompatibleDC',
	0x1051: 'NtGdiCreateRectRgn',
	0x1053: 'NtGdiCreateSolidBrush',
	0x105e: 'NtGdiDeleteObjectApp',
	0x108b: 'NtGdiExtTextOutW',
	0x1090: 'NtGdiFlush',
	0x10ba: 'NtGdiGetPixel',
	0x10f8: 'NtGdiPatBlt',
	0x10fd: 'NtGdiPolyPatBlt',
	0x110a: 'NtGdiSelectBitmap',
	0x110b: 'NtGdiSelectBrush',
	0x110d: 'NtGdiSelectFont',
	0x110e: 'NtGdiSelectPen',
	0x1120: 'NtGdiSetPixel',
	0x112b: 'NtGdiStretchBlt',
	0x1152: 'NtUserBeginPaint',
	0x1178: 'NtUserCreateWindowEx',
	0x1186: 'NtUserDestroyWindow',
	0x1199: 'NtUserEndPaint',
	0x11a5: 'NtUserGetAsyncKeyState',
	0x11b7: 'NtUserGetDC',
	0x11bd: 'NtUserGetForegroundWindow',
	0x11c6: 'NtUserGetMessage',
	0x11f4: 'NtUserMoveWindow',
	0x11fd: 'NtUserPeekMessage',
	0x1203: 'NtUserPostMessage',
	0x1219: 'NtUserRegisterClassExWOW',
	0x1227: 'NtUserReleaseDC',
	0x1236: 'NtUserSetCapture',
	0x1252: 'NtUserSetWindowPos',
	0x1260: 'NtUserShowWindow',
	0x126b: 'NtUserSystemParametersInfo',
	0x1320: 'NtUserGetCursorPos',
	0x1321: 'NtUserSetCursorPos',
	0x1322: 'NtUserReleaseCapture',
};

const SSDT_BY_VERSION: Readonly<Record<Win32kOsVersion, Readonly<Record<number, Win32kSyscallName>>>> = {
	nt50: WIN32K_SSDT_NT50,
	nt51: WIN32K_SSDT_NT51,
	nt61: WIN32K_SSDT_NT61,
};

function buildReverseTable(
	table: Readonly<Record<number, Win32kSyscallName>>,
): ReadonlyMap<Win32kSyscallName, number> {
	const map = new Map<Win32kSyscallName, number>();
	for (const [idStr, name] of Object.entries(table)) {
		map.set(name, Number(idStr));
	}
	return map;
}

const REVERSE_SSDT_BY_VERSION: Readonly<Record<Win32kOsVersion, ReadonlyMap<Win32kSyscallName, number>>> = {
	nt50: buildReverseTable(WIN32K_SSDT_NT50),
	nt51: buildReverseTable(WIN32K_SSDT_NT51),
	nt61: buildReverseTable(WIN32K_SSDT_NT61),
};

export function getShadowSyscallName(osVersion: Win32kOsVersion, syscallId: number): Win32kSyscallName | null {
	return SSDT_BY_VERSION[osVersion][syscallId] ?? null;
}

export function getShadowSyscallId(osVersion: Win32kOsVersion, name: Win32kSyscallName): number | null {
	return REVERSE_SSDT_BY_VERSION[osVersion].get(name) ?? null;
}

// Standard Win32 window messages.
export const Win32Msg = {
	WM_NULL: 0x0000,
	WM_CREATE: 0x0001,
	WM_DESTROY: 0x0002,
	WM_MOVE: 0x0003,
	WM_SIZE: 0x0005,
	WM_ACTIVATE: 0x0006,
	WM_SETFOCUS: 0x0007,
	WM_KILLFOCUS: 0x0008,
	WM_PAINT: 0x000f,
	WM_CLOSE: 0x0010,
	WM_QUIT: 0x0012,
	WM_SHOWWINDOW: 0x0018,
	WM_NCHITTEST: 0x0084,
	WM_KEYDOWN: 0x0100,
	WM_KEYUP: 0x0101,
	WM_MOUSEMOVE: 0x0200,
	WM_LBUTTONDOWN: 0x0201,
	WM_LBUTTONUP: 0x0202,
	WM_RBUTTONDOWN: 0x0204,
	WM_RBUTTONUP: 0x0205,
	WM_MOUSEHOVER: 0x02a1,
	WM_MOUSELEAVE: 0x02a3,
} as const;

export const Win32ShowCmd = {
	SW_HIDE: 0,
	SW_SHOWNORMAL: 1,
	SW_SHOWMINIMIZED: 2,
	SW_SHOWMAXIMIZED: 3,
	SW_SHOWNOACTIVATE: 4,
	SW_SHOW: 5,
	SW_MINIMIZE: 6,
	SW_RESTORE: 9,
} as const;

export const Win32SwpFlags = {
	SWP_NOSIZE: 0x0001,
	SWP_NOMOVE: 0x0002,
	SWP_NOZORDER: 0x0004,
	SWP_NOACTIVATE: 0x0010,
	SWP_SHOWWINDOW: 0x0040,
	SWP_HIDEWINDOW: 0x0080,
} as const;

export const Win32PeekFlags = {
	PM_NOREMOVE: 0x0000,
	PM_REMOVE: 0x0001,
} as const;

export const Win32Rop = {
	SRCCOPY: 0x00cc0020,
	SRCPAINT: 0x00ee0086,
	SRCAND: 0x008800c6,
	SRCINVERT: 0x00660046,
	DSTINVERT: 0x00550009,
	PATCOPY: 0x00f00021,
	PATINVERT: 0x005a0049,
	BLACKNESS: 0x00000042,
	WHITENESS: 0x00ff0062,
} as const;

export const Win32RgnMode = {
	RGN_AND: 1,
	RGN_OR: 2,
	RGN_XOR: 3,
	RGN_DIFF: 4,
	RGN_COPY: 5,
} as const;

export const Win32RgnType = {
	ERROR: 0,
	NULLREGION: 1,
	SIMPLEREGION: 2,
	COMPLEXREGION: 3,
} as const;

export const Win32Spi = {
	SPI_GETBEEP: 0x0001,
	SPI_GETMOUSE: 0x0003,
	SPI_GETWORKAREA: 0x0030,
	SPI_GETMOUSEHOVERTIME: 0x0066,
	SPI_GETWHEELSCROLLLINES: 0x0068,
	SPI_GETFONTSMOOTHING: 0x004a,
	SPI_GETDRAGFULLWINDOWS: 0x0026,
	SPI_GETFLATMENU: 0x1022,
} as const;

export interface Win32Point {
	x: number;
	y: number;
}

export interface Win32Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Win32Message {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
	time: number;
	pt: Win32Point;
}

export interface Win32PaintStruct {
	hdc: number;
	fErase: boolean;
	rcPaint: Win32Rect;
}

export interface Win32WindowClass {
	atom: number;
	className: string;
	style: number;
	wndProc: number;
	hInstance: number;
	hIcon: number;
	hCursor: number;
	hbrBackground: number;
}

export interface Win32TextDrawRecord {
	hdc: number;
	x: number;
	y: number;
	text: string;
	color: number;
	options: number;
	clipRect: Win32Rect | null;
}

export interface Win32Surface {
	width: number;
	height: number;
	pixels: Uint8ClampedArray;
}

export interface Win32kWindow {
	hwnd: number;
	className: string;
	classAtom: number;
	title: string;
	style: number;
	exStyle: number;
	x: number;
	y: number;
	width: number;
	height: number;
	parent: number;
	visible: boolean;
	enabled: boolean;
	zOrder: number;
	surface: Win32Surface;
	invalidRect: Win32Rect | null;
	needsPaint: boolean;
	dcHandle: number;
}

export interface GdiBitmapObject {
	kind: 'bitmap';
	handle: number;
	surface: Win32Surface;
	bitsPerPixel: number;
}

export interface GdiBrushObject {
	kind: 'brush';
	handle: number;
	color: number; // COLORREF 0x00BBGGRR
	stock: boolean;
}

export interface GdiPenObject {
	kind: 'pen';
	handle: number;
	color: number;
	width: number;
	style: number;
	stock: boolean;
}

export interface GdiFontObject {
	kind: 'font';
	handle: number;
	faceName: string;
	height: number;
	weight: number;
	stock: boolean;
}

export interface GdiRegionObject {
	kind: 'region';
	handle: number;
	rects: Win32Rect[];
}

export type GdiObject =
	| GdiBitmapObject
	| GdiBrushObject
	| GdiPenObject
	| GdiFontObject
	| GdiRegionObject;

export interface GdiDeviceContext {
	handle: number;
	hwnd: number;
	isMemory: boolean;
	selectedBitmap: number;
	selectedBrush: number;
	selectedPen: number;
	selectedFont: number;
	clipRegion: number;
	textColor: number;
	bkColor: number;
	bkMode: number;
}

export interface PolyPatBltEntry {
	x: number;
	y: number;
	width: number;
	height: number;
	hBrush: number;
}

export interface GuestMemoryView {
	readU8(addr: number): number;
	readU16(addr: number): number;
	readU32(addr: number): number;
	readI32(addr: number): number;
	writeU8(addr: number, value: number): void;
	writeU16(addr: number, value: number): void;
	writeU32(addr: number, value: number): void;
	writeI32(addr: number, value: number): void;
	readUtf16(addr: number, charCount?: number): string;
	writeUtf16(addr: number, text: string, maxChars?: number): void;
}

export function createGuestMemory(buffer: Uint8Array): GuestMemoryView {
	const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	return {
		readU8(addr: number): number {
			return buffer[addr >>> 0] ?? 0;
		},
		readU16(addr: number): number {
			return view.getUint16(addr >>> 0, true);
		},
		readU32(addr: number): number {
			return view.getUint32(addr >>> 0, true);
		},
		readI32(addr: number): number {
			return view.getInt32(addr >>> 0, true);
		},
		writeU8(addr: number, value: number): void {
			buffer[addr >>> 0] = value & 0xff;
		},
		writeU16(addr: number, value: number): void {
			view.setUint16(addr >>> 0, value & 0xffff, true);
		},
		writeU32(addr: number, value: number): void {
			view.setUint32(addr >>> 0, value >>> 0, true);
		},
		writeI32(addr: number, value: number): void {
			view.setInt32(addr >>> 0, value | 0, true);
		},
		readUtf16(addr: number, charCount?: number): string {
			const base = addr >>> 0;
			const chars: number[] = [];
			if (charCount != null) {
				for (let i = 0; i < charCount; i++) {
					const pos = base + i * 2;
					if (pos + 2 > buffer.byteLength) break;
					const code = view.getUint16(pos, true);
					if (code === 0) break;
					chars.push(code);
				}
			} else {
				for (let pos = base; pos + 2 <= buffer.byteLength; pos += 2) {
					const code = view.getUint16(pos, true);
					if (code === 0) break;
					chars.push(code);
				}
			}
			return String.fromCharCode(...chars);
		},
		writeUtf16(addr: number, text: string, maxChars?: number): void {
			const base = addr >>> 0;
			const limit = maxChars != null ? Math.min(text.length, maxChars) : text.length;
			for (let i = 0; i < limit; i++) {
				view.setUint16(base + i * 2, text.charCodeAt(i), true);
			}
			if (maxChars == null || limit < maxChars) {
				view.setUint16(base + limit * 2, 0, true);
			}
		},
	};
}

export interface ShadowSyscallResult {
	handled: boolean;
	status: number;
	syscallName: Win32kSyscallName | null;
}

export interface Win32kOptions {
	screenWidth?: number;
	screenHeight?: number;
	workArea?: Win32Rect;
	canvasContext?: CanvasRenderingContext2D | null;
	onFlush?: (surface: Win32Surface, hwnd: number) => void;
	nowMs?: () => number;
}

function createSurface(width: number, height: number): Win32Surface {
	const w = Math.max(1, width | 0);
	const h = Math.max(1, height | 0);
	return {
		width: w,
		height: h,
		pixels: new Uint8ClampedArray(w * h * 4),
	};
}

function colorRefToRgba(colorRef: number): [number, number, number, number] {
	const r = colorRef & 0xff;
	const g = (colorRef >>> 8) & 0xff;
	const b = (colorRef >>> 16) & 0xff;
	return [r, g, b, 255];
}

function rgbaToColorRef(r: number, g: number, b: number): number {
	return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

function normalizeRect(r: Win32Rect): Win32Rect | null {
	const left = Math.min(r.left, r.right) | 0;
	const right = Math.max(r.left, r.right) | 0;
	const top = Math.min(r.top, r.bottom) | 0;
	const bottom = Math.max(r.top, r.bottom) | 0;
	if (left >= right || top >= bottom) return null;
	return { left, top, right, bottom };
}

function intersectRect(a: Win32Rect, b: Win32Rect): Win32Rect | null {
	const left = Math.max(a.left, b.left);
	const top = Math.max(a.top, b.top);
	const right = Math.min(a.right, b.right);
	const bottom = Math.min(a.bottom, b.bottom);
	if (left >= right || top >= bottom) return null;
	return { left, top, right, bottom };
}

function subtractRect(a: Win32Rect, b: Win32Rect): Win32Rect[] {
	const inter = intersectRect(a, b);
	if (!inter) return [a];
	const out: Win32Rect[] = [];
	if (inter.top > a.top) {
		out.push({ left: a.left, top: a.top, right: a.right, bottom: inter.top });
	}
	if (inter.bottom < a.bottom) {
		out.push({ left: a.left, top: inter.bottom, right: a.right, bottom: a.bottom });
	}
	if (inter.left > a.left) {
		out.push({ left: a.left, top: inter.top, right: inter.left, bottom: inter.bottom });
	}
	if (inter.right < a.right) {
		out.push({ left: inter.right, top: inter.top, right: a.right, bottom: inter.bottom });
	}
	return out;
}

function applyRopChannel(src: number, dst: number, pat: number, rop: number): number {
	switch (rop) {
		case Win32Rop.SRCCOPY:
			return src;
		case Win32Rop.PATCOPY:
			return pat;
		case Win32Rop.BLACKNESS:
			return 0;
		case Win32Rop.WHITENESS:
			return 255;
		case Win32Rop.DSTINVERT:
			return ~dst & 0xff;
		case Win32Rop.PATINVERT:
			return (dst ^ pat) & 0xff;
		case Win32Rop.SRCINVERT:
			return (dst ^ src) & 0xff;
		case Win32Rop.SRCPAINT:
			return (dst | src) & 0xff;
		case Win32Rop.SRCAND:
			return (dst & src) & 0xff;
		default:
			return src;
	}
}

export class Win32kKernel {
	readonly screenWidth: number;
	readonly screenHeight: number;
	readonly workArea: Win32Rect;
	readonly screenSurface: Win32Surface;

	// Kernel-owned 1:1 host cursor state (no relative mouse simulation).
	gptCursorAsync: Win32Point = { x: 0, y: 0 };
	ptCursor: Win32Point = { x: 0, y: 0 };
	hwndMouseHover = 0;
	hwndCapture = 0;
	hwndActive = 0;
	hwndFocus = 0;
	hwndForeground = 0;

	// Async key state table: bit 0x80 = currently down, bit 0x01 = pressed since last query.
	readonly keyState = new Uint8Array(256);

	// Recorded text draw operations for inspection and Canvas2D sync.
	readonly textDrawLog: Win32TextDrawRecord[] = [];

	private readonly canvasContext: CanvasRenderingContext2D | null;
	private readonly onFlush: ((surface: Win32Surface, hwnd: number) => void) | null;
	private readonly nowMs: () => number;

	private nextHwnd = 0x00010010;
	private nextAtom = 0xc001;
	private nextGdiHandle = 0x01000010;
	private nextZOrder = 1;

	private readonly classesByName = new Map<string, Win32WindowClass>();
	private readonly classesByAtom = new Map<number, Win32WindowClass>();
	private readonly windows = new Map<number, Win32kWindow>();
	private readonly dcs = new Map<number, GdiDeviceContext>();
	private readonly gdiObjects = new Map<number, GdiObject>();
	private readonly messageQueue: Win32Message[] = [];

	private readonly stockBrushWhite: number;
	private readonly stockBrushBlack: number;
	private readonly stockPenBlack: number;
	private readonly stockFontSystem: number;
	private readonly screenDcHandle: number;

	private flushCount = 0;
	private mouseHoverTimeMs = 400;
	private wheelScrollLines = 3;
	private fontSmoothing = 1;
	private dragFullWindows = 1;
	private flatMenu = 1;

	constructor(options: Win32kOptions = {}) {
		this.screenWidth = options.screenWidth ?? 1024;
		this.screenHeight = options.screenHeight ?? 768;
		this.workArea = options.workArea ?? {
			left: 0,
			top: 0,
			right: this.screenWidth,
			bottom: this.screenHeight - 26,
		};
		this.canvasContext = options.canvasContext ?? null;
		this.onFlush = options.onFlush ?? null;
		this.nowMs = options.nowMs ?? (() => Date.now());
		this.screenSurface = createSurface(this.screenWidth, this.screenHeight);

		this.stockBrushWhite = this.allocGdiObject({
			kind: 'brush',
			handle: 0,
			color: 0x00ffffff,
			stock: true,
		});
		this.stockBrushBlack = this.allocGdiObject({
			kind: 'brush',
			handle: 0,
			color: 0x00000000,
			stock: true,
		});
		this.stockPenBlack = this.allocGdiObject({
			kind: 'pen',
			handle: 0,
			color: 0x00000000,
			width: 1,
			style: 0,
			stock: true,
		});
		this.stockFontSystem = this.allocGdiObject({
			kind: 'font',
			handle: 0,
			faceName: 'Open Sans',
			height: 14,
			weight: 400,
			stock: true,
		});

		this.screenDcHandle = this.allocDc(0, false);
	}

	private allocGdiObject<T extends GdiObject>(obj: T): number {
		const handle = this.nextGdiHandle;
		this.nextGdiHandle += 4;
		obj.handle = handle;
		this.gdiObjects.set(handle, obj);
		return handle;
	}

	private allocDc(hwnd: number, isMemory: boolean): number {
		const handle = this.nextGdiHandle;
		this.nextGdiHandle += 4;
		this.dcs.set(handle, {
			handle,
			hwnd,
			isMemory,
			selectedBitmap: 0,
			selectedBrush: this.stockBrushWhite,
			selectedPen: this.stockPenBlack,
			selectedFont: this.stockFontSystem,
			clipRegion: 0,
			textColor: 0x00000000,
			bkColor: 0x00ffffff,
			bkMode: 2, // OPAQUE
		});
		return handle;
	}

	getFlushCount(): number {
		return this.flushCount;
	}

	getWindow(hwnd: number): Win32kWindow | null {
		return this.windows.get(hwnd) ?? null;
	}

	getDc(hdc: number): GdiDeviceContext | null {
		return this.dcs.get(hdc) ?? null;
	}

	getGdiObject(handle: number): GdiObject | null {
		return this.gdiObjects.get(handle) ?? null;
	}

	getSurfaceForDc(hdc: number): Win32Surface | null {
		const dc = this.dcs.get(hdc);
		if (!dc) return null;
		if (dc.selectedBitmap !== 0) {
			const bmp = this.gdiObjects.get(dc.selectedBitmap);
			if (bmp && bmp.kind === 'bitmap') return bmp.surface;
		}
		if (dc.hwnd !== 0) {
			const win = this.windows.get(dc.hwnd);
			if (win) return win.surface;
		}
		return this.screenSurface;
	}

	// Host input bridge: updates kernel cursor 1:1 and generates WM_NCHITTEST, WM_MOUSEMOVE,
	// WM_MOUSELEAVE, and WM_MOUSEHOVER without any relative mouse emulation.
	updateHostPointer(x: number, y: number, buttons = 0): number {
		const cx = Math.max(0, Math.min(this.screenWidth - 1, x | 0));
		const cy = Math.max(0, Math.min(this.screenHeight - 1, y | 0));
		this.gptCursorAsync = { x: cx, y: cy };
		this.ptCursor = { x: cx, y: cy };

		const targetHwnd = this.hwndCapture !== 0 ? this.hwndCapture : this.hitTestWindow(cx, cy);
		const prevHover = this.hwndMouseHover;

		if (prevHover !== targetHwnd) {
			if (prevHover !== 0 && this.windows.has(prevHover)) {
				this.NtUserPostMessage(prevHover, Win32Msg.WM_MOUSELEAVE, 0, 0);
			}
			this.hwndMouseHover = targetHwnd;
			if (targetHwnd !== 0) {
				const clientLParam = this.makeClientLParam(targetHwnd, cx, cy);
				this.NtUserPostMessage(targetHwnd, Win32Msg.WM_MOUSEHOVER, buttons & 0xffff, clientLParam);
			}
		}

		if (targetHwnd !== 0) {
			const screenLParam = ((cy & 0xffff) << 16) | (cx & 0xffff);
			this.NtUserPostMessage(targetHwnd, Win32Msg.WM_NCHITTEST, 0, screenLParam);
			const clientLParam = this.makeClientLParam(targetHwnd, cx, cy);
			this.NtUserPostMessage(targetHwnd, Win32Msg.WM_MOUSEMOVE, buttons & 0xffff, clientLParam);
		}
		return targetHwnd;
	}

	setHostKeyState(vk: number, down: boolean, postToFocus = false): void {
		const code = vk & 0xff;
		if (down) {
			this.keyState[code] = 0x81;
			if (postToFocus && this.hwndFocus !== 0) {
				this.NtUserPostMessage(this.hwndFocus, Win32Msg.WM_KEYDOWN, code, 1);
			}
		} else {
			this.keyState[code] &= ~0x80;
			if (postToFocus && this.hwndFocus !== 0) {
				this.NtUserPostMessage(this.hwndFocus, Win32Msg.WM_KEYUP, code, 1);
			}
		}
	}

	hitTestWindow(x: number, y: number): number {
		let bestHwnd = 0;
		let bestZ = -1;
		for (const win of this.windows.values()) {
			if (!win.visible) continue;
			if (x >= win.x && x < win.x + win.width && y >= win.y && y < win.y + win.height) {
				if (win.zOrder > bestZ) {
					bestZ = win.zOrder;
					bestHwnd = win.hwnd;
				}
			}
		}
		return bestHwnd;
	}

	private makeClientLParam(hwnd: number, screenX: number, screenY: number): number {
		const win = this.windows.get(hwnd);
		const cx = win ? screenX - win.x : screenX;
		const cy = win ? screenY - win.y : screenY;
		return (((cy & 0xffff) << 16) | (cx & 0xffff)) >>> 0;
	}

	// --- NtUser* Window Manager ---

	NtUserRegisterClassExWOW(params: {
		className: string;
		style?: number;
		wndProc?: number;
		hInstance?: number;
		hIcon?: number;
		hCursor?: number;
		hbrBackground?: number;
	}): number {
		const key = params.className.toLowerCase();
		const existing = this.classesByName.get(key);
		if (existing) return existing.atom;
		const atom = this.nextAtom++;
		const cls: Win32WindowClass = {
			atom,
			className: params.className,
			style: params.style ?? 0,
			wndProc: params.wndProc ?? 0,
			hInstance: params.hInstance ?? 0,
			hIcon: params.hIcon ?? 0,
			hCursor: params.hCursor ?? 0,
			hbrBackground: params.hbrBackground ?? this.stockBrushWhite,
		};
		this.classesByName.set(key, cls);
		this.classesByAtom.set(atom, cls);
		return atom;
	}

	NtUserCreateWindowEx(params: {
		exStyle?: number;
		className: string | number;
		title?: string;
		style?: number;
		x?: number;
		y?: number;
		width?: number;
		height?: number;
		parent?: number;
	}): number {
		let cls: Win32WindowClass | undefined;
		if (typeof params.className === 'number') {
			cls = this.classesByAtom.get(params.className);
		} else {
			cls = this.classesByName.get(params.className.toLowerCase());
		}
		const classAtom = cls ? cls.atom : this.NtUserRegisterClassExWOW({
			className: typeof params.className === 'string' ? params.className : `Class_${params.className}`,
		});
		const className = cls ? cls.className : String(params.className);

		const hwnd = this.nextHwnd;
		this.nextHwnd += 0x10;
		const width = Math.max(1, (params.width ?? 320) | 0);
		const height = Math.max(1, (params.height ?? 240) | 0);
		const style = params.style ?? 0;
		const visible = (style & 0x10000000) !== 0; // WS_VISIBLE
		const dcHandle = this.allocDc(hwnd, false);

		const win: Win32kWindow = {
			hwnd,
			className,
			classAtom,
			title: params.title ?? '',
			style,
			exStyle: params.exStyle ?? 0,
			x: (params.x ?? 0) | 0,
			y: (params.y ?? 0) | 0,
			width,
			height,
			parent: params.parent ?? 0,
			visible,
			enabled: true,
			zOrder: this.nextZOrder++,
			surface: createSurface(width, height),
			invalidRect: { left: 0, top: 0, right: width, bottom: height },
			needsPaint: true,
			dcHandle,
		};
		this.windows.set(hwnd, win);

		if (visible) {
			this.hwndActive = hwnd;
			this.hwndFocus = hwnd;
			this.hwndForeground = hwnd;
		}
		this.NtUserPostMessage(hwnd, Win32Msg.WM_CREATE, 0, 0);
		return hwnd;
	}

	NtUserDestroyWindow(hwnd: number): boolean {
		const win = this.windows.get(hwnd);
		if (!win) return false;
		this.NtUserPostMessage(hwnd, Win32Msg.WM_DESTROY, 0, 0);
		this.dcs.delete(win.dcHandle);
		this.windows.delete(hwnd);
		if (this.hwndMouseHover === hwnd) this.hwndMouseHover = 0;
		if (this.hwndCapture === hwnd) this.hwndCapture = 0;
		if (this.hwndActive === hwnd) this.hwndActive = 0;
		if (this.hwndFocus === hwnd) this.hwndFocus = 0;
		if (this.hwndForeground === hwnd) this.hwndForeground = 0;
		return true;
	}

	NtUserShowWindow(hwnd: number, showCmd: number): boolean {
		const win = this.windows.get(hwnd);
		if (!win) return false;
		const wasVisible = win.visible;
		if (showCmd === Win32ShowCmd.SW_HIDE) {
			win.visible = false;
		} else {
			win.visible = true;
			win.zOrder = this.nextZOrder++;
			if (showCmd !== Win32ShowCmd.SW_SHOWNOACTIVATE) {
				this.hwndActive = hwnd;
				this.hwndFocus = hwnd;
				this.hwndForeground = hwnd;
			}
			win.needsPaint = true;
			win.invalidRect = { left: 0, top: 0, right: win.width, bottom: win.height };
		}
		this.NtUserPostMessage(hwnd, Win32Msg.WM_SHOWWINDOW, win.visible ? 1 : 0, 0);
		return wasVisible;
	}

	NtUserMoveWindow(hwnd: number, x: number, y: number, width: number, height: number, repaint = true): boolean {
		const win = this.windows.get(hwnd);
		if (!win) return false;
		const newW = Math.max(1, width | 0);
		const newH = Math.max(1, height | 0);
		const resized = newW !== win.width || newH !== win.height;
		win.x = x | 0;
		win.y = y | 0;
		win.width = newW;
		win.height = newH;
		if (resized) {
			win.surface = createSurface(newW, newH);
			this.NtUserPostMessage(hwnd, Win32Msg.WM_SIZE, 0, ((newH & 0xffff) << 16) | (newW & 0xffff));
		}
		this.NtUserPostMessage(hwnd, Win32Msg.WM_MOVE, 0, ((win.y & 0xffff) << 16) | (win.x & 0xffff));
		if (repaint) {
			win.needsPaint = true;
			win.invalidRect = { left: 0, top: 0, right: win.width, bottom: win.height };
		}
		return true;
	}

	NtUserSetWindowPos(
		hwnd: number,
		_hwndInsertAfter: number,
		x: number,
		y: number,
		cx: number,
		cy: number,
		flags: number,
	): boolean {
		const win = this.windows.get(hwnd);
		if (!win) return false;
		if ((flags & Win32SwpFlags.SWP_NOMOVE) === 0) {
			win.x = x | 0;
			win.y = y | 0;
		}
		if ((flags & Win32SwpFlags.SWP_NOSIZE) === 0) {
			const newW = Math.max(1, cx | 0);
			const newH = Math.max(1, cy | 0);
			if (newW !== win.width || newH !== win.height) {
				win.width = newW;
				win.height = newH;
				win.surface = createSurface(newW, newH);
			}
		}
		if ((flags & Win32SwpFlags.SWP_NOZORDER) === 0) {
			win.zOrder = this.nextZOrder++;
		}
		if ((flags & Win32SwpFlags.SWP_SHOWWINDOW) !== 0) {
			win.visible = true;
		} else if ((flags & Win32SwpFlags.SWP_HIDEWINDOW) !== 0) {
			win.visible = false;
		}
		if ((flags & Win32SwpFlags.SWP_NOACTIVATE) === 0 && win.visible) {
			this.hwndActive = hwnd;
			this.hwndFocus = hwnd;
			this.hwndForeground = hwnd;
		}
		return true;
	}

	NtUserBeginPaint(hwnd: number): Win32PaintStruct | null {
		const win = this.windows.get(hwnd);
		if (!win) return null;
		const rcPaint = win.invalidRect ?? { left: 0, top: 0, right: win.width, bottom: win.height };
		win.needsPaint = false;
		win.invalidRect = null;
		return {
			hdc: win.dcHandle,
			fErase: true,
			rcPaint,
		};
	}

	NtUserEndPaint(hwnd: number, _paintStruct?: Win32PaintStruct): boolean {
		const win = this.windows.get(hwnd);
		if (!win) return false;
		this.presentSurface(win.surface, hwnd);
		return true;
	}

	NtUserGetDC(hwnd: number): number {
		if (hwnd === 0) return this.screenDcHandle;
		const win = this.windows.get(hwnd);
		return win ? win.dcHandle : 0;
	}

	NtUserReleaseDC(hwnd: number, hdc: number): number {
		if (hwnd === 0 && hdc === this.screenDcHandle) return 1;
		const win = this.windows.get(hwnd);
		if (!win || win.dcHandle !== hdc) return 0;
		return 1;
	}

	NtUserPostMessage(hwnd: number, message: number, wParam: number, lParam: number): boolean {
		this.messageQueue.push({
			hwnd,
			message: message >>> 0,
			wParam: wParam >>> 0,
			lParam: lParam >>> 0,
			time: this.nowMs() >>> 0,
			pt: { x: this.ptCursor.x, y: this.ptCursor.y },
		});
		return true;
	}

	NtUserPeekMessage(
		hwndFilter = 0,
		msgFilterMin = 0,
		msgFilterMax = 0,
		removeFlags: number = Win32PeekFlags.PM_REMOVE,
	): Win32Message | null {
		for (let i = 0; i < this.messageQueue.length; i++) {
			const msg = this.messageQueue[i];
			if (hwndFilter !== 0 && msg.hwnd !== hwndFilter) continue;
			if (msgFilterMin !== 0 || msgFilterMax !== 0) {
				if (msg.message < msgFilterMin || msg.message > msgFilterMax) continue;
			}
			if ((removeFlags & Win32PeekFlags.PM_REMOVE) !== 0) {
				this.messageQueue.splice(i, 1);
			}
			return msg;
		}
		// Synthesize WM_PAINT on demand if a matching window needs repainting.
		for (const win of this.windows.values()) {
			if (!win.visible || !win.needsPaint) continue;
			if (hwndFilter !== 0 && win.hwnd !== hwndFilter) continue;
			if (msgFilterMin !== 0 || msgFilterMax !== 0) {
				if (Win32Msg.WM_PAINT < msgFilterMin || Win32Msg.WM_PAINT > msgFilterMax) continue;
			}
			return {
				hwnd: win.hwnd,
				message: Win32Msg.WM_PAINT,
				wParam: 0,
				lParam: 0,
				time: this.nowMs() >>> 0,
				pt: { x: this.ptCursor.x, y: this.ptCursor.y },
			};
		}
		return null;
	}

	NtUserGetMessage(hwndFilter = 0, msgFilterMin = 0, msgFilterMax = 0): { status: number; msg: Win32Message | null } {
		const msg = this.NtUserPeekMessage(hwndFilter, msgFilterMin, msgFilterMax, Win32PeekFlags.PM_REMOVE);
		if (!msg) return { status: 0, msg: null };
		if (msg.message === Win32Msg.WM_QUIT) return { status: 0, msg };
		return { status: 1, msg };
	}

	NtUserGetCursorPos(): Win32Point {
		return { x: this.gptCursorAsync.x, y: this.gptCursorAsync.y };
	}

	NtUserSetCursorPos(x: number, y: number): boolean {
		this.updateHostPointer(x, y);
		return true;
	}

	NtUserGetAsyncKeyState(vk: number): number {
		const code = vk & 0xff;
		const state = this.keyState[code];
		this.keyState[code] = state & 0x80; // Clear transient pressed bit after read.
		let result = 0;
		if ((state & 0x80) !== 0) result |= 0x8000;
		if ((state & 0x01) !== 0) result |= 0x0001;
		return result;
	}

	NtUserSystemParametersInfo(uiAction: number, _uiParam: number): { ok: boolean; value: number | Win32Rect } {
		switch (uiAction) {
			case Win32Spi.SPI_GETWORKAREA:
				return { ok: true, value: { ...this.workArea } };
			case Win32Spi.SPI_GETMOUSEHOVERTIME:
				return { ok: true, value: this.mouseHoverTimeMs };
			case Win32Spi.SPI_GETWHEELSCROLLLINES:
				return { ok: true, value: this.wheelScrollLines };
			case Win32Spi.SPI_GETFONTSMOOTHING:
				return { ok: true, value: this.fontSmoothing };
			case Win32Spi.SPI_GETDRAGFULLWINDOWS:
				return { ok: true, value: this.dragFullWindows };
			case Win32Spi.SPI_GETFLATMENU:
				return { ok: true, value: this.flatMenu };
			case Win32Spi.SPI_GETBEEP:
				return { ok: true, value: 1 };
			default:
				return { ok: false, value: 0 };
		}
	}

	NtUserGetForegroundWindow(): number {
		return this.hwndForeground;
	}

	NtUserSetCapture(hwnd: number): number {
		const prev = this.hwndCapture;
		if (hwnd === 0 || this.windows.has(hwnd)) {
			this.hwndCapture = hwnd;
		}
		return prev;
	}

	NtUserReleaseCapture(): boolean {
		this.hwndCapture = 0;
		return true;
	}

	// --- NtGdi* Surface, DC, Brush, Pen, Font, Region, Bitmap Engine ---

	NtGdiCreateCompatibleDC(_hdc: number): number {
		return this.allocDc(0, true);
	}

	NtGdiCreateCompatibleBitmap(_hdc: number, width: number, height: number): number {
		return this.allocGdiObject({
			kind: 'bitmap',
			handle: 0,
			surface: createSurface(width, height),
			bitsPerPixel: 32,
		});
	}

	NtGdiCreateSolidBrush(colorRef: number): number {
		return this.allocGdiObject({
			kind: 'brush',
			handle: 0,
			color: colorRef & 0x00ffffff,
			stock: false,
		});
	}

	NtGdiCreateRectRgn(left: number, top: number, right: number, bottom: number): number {
		const norm = normalizeRect({ left, top, right, bottom });
		return this.allocGdiObject({
			kind: 'region',
			handle: 0,
			rects: norm ? [norm] : [],
		});
	}

	NtGdiCombineRgn(hrgnDst: number, hrgnSrc1: number, hrgnSrc2: number, mode: number): number {
		const dst = this.gdiObjects.get(hrgnDst);
		const src1 = this.gdiObjects.get(hrgnSrc1);
		if (!dst || dst.kind !== 'region' || !src1 || src1.kind !== 'region') {
			return Win32RgnType.ERROR;
		}
		if (mode === Win32RgnMode.RGN_COPY) {
			dst.rects = src1.rects.map((r) => ({ ...r }));
			return this.classifyRegion(dst.rects);
		}
		const src2 = this.gdiObjects.get(hrgnSrc2);
		if (!src2 || src2.kind !== 'region') return Win32RgnType.ERROR;

		let result: Win32Rect[] = [];
		if (mode === Win32RgnMode.RGN_AND) {
			for (const a of src1.rects) {
				for (const b of src2.rects) {
					const inter = intersectRect(a, b);
					if (inter) result.push(inter);
				}
			}
		} else if (mode === Win32RgnMode.RGN_OR) {
			result = [...src1.rects.map((r) => ({ ...r })), ...src2.rects.map((r) => ({ ...r }))];
		} else if (mode === Win32RgnMode.RGN_DIFF) {
			result = src1.rects.map((r) => ({ ...r }));
			for (const b of src2.rects) {
				const next: Win32Rect[] = [];
				for (const a of result) {
					next.push(...subtractRect(a, b));
				}
				result = next;
			}
		} else if (mode === Win32RgnMode.RGN_XOR) {
			let only1 = src1.rects.map((r) => ({ ...r }));
			for (const b of src2.rects) {
				const next: Win32Rect[] = [];
				for (const a of only1) next.push(...subtractRect(a, b));
				only1 = next;
			}
			let only2 = src2.rects.map((r) => ({ ...r }));
			for (const a of src1.rects) {
				const next: Win32Rect[] = [];
				for (const b of only2) next.push(...subtractRect(b, a));
				only2 = next;
			}
			result = [...only1, ...only2];
		} else {
			return Win32RgnType.ERROR;
		}

		dst.rects = result;
		return this.classifyRegion(dst.rects);
	}

	private classifyRegion(rects: Win32Rect[]): number {
		if (rects.length === 0) return Win32RgnType.NULLREGION;
		if (rects.length === 1) return Win32RgnType.SIMPLEREGION;
		return Win32RgnType.COMPLEXREGION;
	}

	NtGdiSelectBitmap(hdc: number, hBitmap: number): number {
		const dc = this.dcs.get(hdc);
		const bmp = this.gdiObjects.get(hBitmap);
		if (!dc || !bmp || bmp.kind !== 'bitmap') return 0;
		const prev = dc.selectedBitmap;
		dc.selectedBitmap = hBitmap;
		return prev;
	}

	NtGdiSelectBrush(hdc: number, hBrush: number): number {
		const dc = this.dcs.get(hdc);
		const brush = this.gdiObjects.get(hBrush);
		if (!dc || !brush || brush.kind !== 'brush') return 0;
		const prev = dc.selectedBrush;
		dc.selectedBrush = hBrush;
		return prev;
	}

	NtGdiSelectPen(hdc: number, hPen: number): number {
		const dc = this.dcs.get(hdc);
		const pen = this.gdiObjects.get(hPen);
		if (!dc || !pen || pen.kind !== 'pen') return 0;
		const prev = dc.selectedPen;
		dc.selectedPen = hPen;
		return prev;
	}

	NtGdiSelectFont(hdc: number, hFont: number): number {
		const dc = this.dcs.get(hdc);
		const font = this.gdiObjects.get(hFont);
		if (!dc || !font || font.kind !== 'font') return 0;
		const prev = dc.selectedFont;
		dc.selectedFont = hFont;
		return prev;
	}

	NtGdiDeleteObjectApp(handle: number): boolean {
		if (this.dcs.has(handle)) {
			if (handle === this.screenDcHandle) return false;
			this.dcs.delete(handle);
			return true;
		}
		const obj = this.gdiObjects.get(handle);
		if (!obj) return false;
		if ('stock' in obj && obj.stock) return true;
		this.gdiObjects.delete(handle);
		return true;
	}

	NtGdiSetPixel(hdc: number, x: number, y: number, colorRef: number): number {
		const surface = this.getSurfaceForDc(hdc);
		if (!surface) return 0xffffffff;
		const px = x | 0;
		const py = y | 0;
		if (px < 0 || py < 0 || px >= surface.width || py >= surface.height) return 0xffffffff;
		const [r, g, b, a] = colorRefToRgba(colorRef);
		const idx = (py * surface.width + px) * 4;
		surface.pixels[idx] = r;
		surface.pixels[idx + 1] = g;
		surface.pixels[idx + 2] = b;
		surface.pixels[idx + 3] = a;
		return colorRef & 0x00ffffff;
	}

	NtGdiGetPixel(hdc: number, x: number, y: number): number {
		const surface = this.getSurfaceForDc(hdc);
		if (!surface) return 0xffffffff;
		const px = x | 0;
		const py = y | 0;
		if (px < 0 || py < 0 || px >= surface.width || py >= surface.height) return 0xffffffff;
		const idx = (py * surface.width + px) * 4;
		return rgbaToColorRef(surface.pixels[idx], surface.pixels[idx + 1], surface.pixels[idx + 2]);
	}

	private getBrushRgba(hdc: number, overrideBrush?: number): [number, number, number, number] {
		const dc = this.dcs.get(hdc);
		const brushHandle = overrideBrush ?? (dc ? dc.selectedBrush : this.stockBrushWhite);
		const obj = this.gdiObjects.get(brushHandle);
		if (obj && obj.kind === 'brush') return colorRefToRgba(obj.color);
		return [255, 255, 255, 255];
	}

	NtGdiPatBlt(hdc: number, x: number, y: number, width: number, height: number, rop: number): boolean {
		const surface = this.getSurfaceForDc(hdc);
		if (!surface) return false;
		const [pr, pg, pb] = this.getBrushRgba(hdc);
		const x0 = Math.max(0, x | 0);
		const y0 = Math.max(0, y | 0);
		const x1 = Math.min(surface.width, (x + width) | 0);
		const y1 = Math.min(surface.height, (y + height) | 0);

		for (let py = y0; py < y1; py++) {
			let idx = (py * surface.width + x0) * 4;
			for (let px = x0; px < x1; px++) {
				surface.pixels[idx] = applyRopChannel(0, surface.pixels[idx], pr, rop);
				surface.pixels[idx + 1] = applyRopChannel(0, surface.pixels[idx + 1], pg, rop);
				surface.pixels[idx + 2] = applyRopChannel(0, surface.pixels[idx + 2], pb, rop);
				surface.pixels[idx + 3] = 255;
				idx += 4;
			}
		}
		return true;
	}

	NtGdiPolyPatBlt(hdc: number, rop: number, entries: PolyPatBltEntry[]): boolean {
		const surface = this.getSurfaceForDc(hdc);
		if (!surface) return false;
		for (const entry of entries) {
			const [pr, pg, pb] = this.getBrushRgba(hdc, entry.hBrush || undefined);
			const x0 = Math.max(0, entry.x | 0);
			const y0 = Math.max(0, entry.y | 0);
			const x1 = Math.min(surface.width, (entry.x + entry.width) | 0);
			const y1 = Math.min(surface.height, (entry.y + entry.height) | 0);
			for (let py = y0; py < y1; py++) {
				let idx = (py * surface.width + x0) * 4;
				for (let px = x0; px < x1; px++) {
					surface.pixels[idx] = applyRopChannel(0, surface.pixels[idx], pr, rop);
					surface.pixels[idx + 1] = applyRopChannel(0, surface.pixels[idx + 1], pg, rop);
					surface.pixels[idx + 2] = applyRopChannel(0, surface.pixels[idx + 2], pb, rop);
					surface.pixels[idx + 3] = 255;
					idx += 4;
				}
			}
		}
		return true;
	}

	NtGdiBitBlt(
		hdcDst: number,
		xDst: number,
		yDst: number,
		width: number,
		height: number,
		hdcSrc: number,
		xSrc: number,
		ySrc: number,
		rop: number,
	): boolean {
		const dst = this.getSurfaceForDc(hdcDst);
		if (!dst) return false;
		if (
			rop === Win32Rop.PATCOPY ||
			rop === Win32Rop.BLACKNESS ||
			rop === Win32Rop.WHITENESS ||
			rop === Win32Rop.DSTINVERT ||
			rop === Win32Rop.PATINVERT
		) {
			return this.NtGdiPatBlt(hdcDst, xDst, yDst, width, height, rop);
		}
		const src = this.getSurfaceForDc(hdcSrc);
		if (!src) return false;
		const [pr, pg, pb] = this.getBrushRgba(hdcDst);

		const w = width | 0;
		const h = height | 0;
		for (let row = 0; row < h; row++) {
			const dy = (yDst | 0) + row;
			const sy = (ySrc | 0) + row;
			if (dy < 0 || dy >= dst.height || sy < 0 || sy >= src.height) continue;
			for (let col = 0; col < w; col++) {
				const dx = (xDst | 0) + col;
				const sx = (xSrc | 0) + col;
				if (dx < 0 || dx >= dst.width || sx < 0 || sx >= src.width) continue;
				const dIdx = (dy * dst.width + dx) * 4;
				const sIdx = (sy * src.width + sx) * 4;
				dst.pixels[dIdx] = applyRopChannel(src.pixels[sIdx], dst.pixels[dIdx], pr, rop);
				dst.pixels[dIdx + 1] = applyRopChannel(src.pixels[sIdx + 1], dst.pixels[dIdx + 1], pg, rop);
				dst.pixels[dIdx + 2] = applyRopChannel(src.pixels[sIdx + 2], dst.pixels[dIdx + 2], pb, rop);
				dst.pixels[dIdx + 3] = 255;
			}
		}
		return true;
	}

	NtGdiStretchBlt(
		hdcDst: number,
		xDst: number,
		yDst: number,
		wDst: number,
		hDst: number,
		hdcSrc: number,
		xSrc: number,
		ySrc: number,
		wSrc: number,
		hSrc: number,
		rop: number,
	): boolean {
		const dst = this.getSurfaceForDc(hdcDst);
		const src = this.getSurfaceForDc(hdcSrc);
		if (!dst || !src || wDst <= 0 || hDst <= 0 || wSrc <= 0 || hSrc <= 0) return false;
		const [pr, pg, pb] = this.getBrushRgba(hdcDst);

		for (let row = 0; row < hDst; row++) {
			const dy = (yDst | 0) + row;
			const sy = (ySrc | 0) + Math.floor((row * hSrc) / hDst);
			if (dy < 0 || dy >= dst.height || sy < 0 || sy >= src.height) continue;
			for (let col = 0; col < wDst; col++) {
				const dx = (xDst | 0) + col;
				const sx = (xSrc | 0) + Math.floor((col * wSrc) / wDst);
				if (dx < 0 || dx >= dst.width || sx < 0 || sx >= src.width) continue;
				const dIdx = (dy * dst.width + dx) * 4;
				const sIdx = (sy * src.width + sx) * 4;
				dst.pixels[dIdx] = applyRopChannel(src.pixels[sIdx], dst.pixels[dIdx], pr, rop);
				dst.pixels[dIdx + 1] = applyRopChannel(src.pixels[sIdx + 1], dst.pixels[dIdx + 1], pg, rop);
				dst.pixels[dIdx + 2] = applyRopChannel(src.pixels[sIdx + 2], dst.pixels[dIdx + 2], pb, rop);
				dst.pixels[dIdx + 3] = 255;
			}
		}
		return true;
	}

	NtGdiExtTextOutW(
		hdc: number,
		x: number,
		y: number,
		options: number,
		clipRect: Win32Rect | null,
		text: string,
	): boolean {
		const dc = this.dcs.get(hdc);
		const surface = this.getSurfaceForDc(hdc);
		if (!dc || !surface) return false;

		// ETO_OPAQUE (0x0002): fill clipRect with background color.
		if ((options & 0x0002) !== 0 && clipRect) {
			const [br, bg, bb] = colorRefToRgba(dc.bkColor);
			const x0 = Math.max(0, clipRect.left | 0);
			const y0 = Math.max(0, clipRect.top | 0);
			const x1 = Math.min(surface.width, clipRect.right | 0);
			const y1 = Math.min(surface.height, clipRect.bottom | 0);
			for (let py = y0; py < y1; py++) {
				let idx = (py * surface.width + x0) * 4;
				for (let px = x0; px < x1; px++) {
					surface.pixels[idx] = br;
					surface.pixels[idx + 1] = bg;
					surface.pixels[idx + 2] = bb;
					surface.pixels[idx + 3] = 255;
					idx += 4;
				}
			}
		}

		// Draw directly to Canvas2D if attached; also log for deterministic testing.
		if (this.canvasContext) {
			const [r, g, b] = colorRefToRgba(dc.textColor);
			this.canvasContext.fillStyle = `rgb(${r}, ${g}, ${b})`;
			this.canvasContext.fillText(text, x, y + 12);
		}
		this.textDrawLog.push({
			hdc,
			x: x | 0,
			y: y | 0,
			text,
			color: dc.textColor,
			options,
			clipRect: clipRect ? { ...clipRect } : null,
		});
		return true;
	}

	NtGdiFlush(): boolean {
		this.flushCount++;
		this.presentSurface(this.screenSurface, 0);
		return true;
	}

	private presentSurface(surface: Win32Surface, hwnd: number): void {
		if (this.canvasContext && typeof ImageData !== 'undefined') {
			const pixels = new Uint8ClampedArray(surface.pixels);
			const img = new ImageData(pixels, surface.width, surface.height);
			this.canvasContext.putImageData(img, 0, 0);
		}
		if (this.onFlush) {
			this.onFlush(surface, hwnd);
		}
	}

	// --- Hypervisor INT 2Eh / SYSENTER Shadow SSDT Dispatcher ---

	dispatchShadowSyscall(
		osVersion: Win32kOsVersion,
		syscallId: number,
		args: readonly number[],
		guestMem?: GuestMemoryView,
	): ShadowSyscallResult {
		if (syscallId < 0x1000) {
			return { handled: false, status: NtStatus.STATUS_NOT_IMPLEMENTED, syscallName: null };
		}
		const name = getShadowSyscallName(osVersion, syscallId);
		if (!name) {
			return { handled: false, status: NtStatus.STATUS_NOT_IMPLEMENTED, syscallName: null };
		}

		const a = (i: number): number => args[i] ?? 0;

		switch (name) {
			case 'NtGdiCreateCompatibleDC':
				return { handled: true, status: this.NtGdiCreateCompatibleDC(a(0)), syscallName: name };
			case 'NtGdiCreateCompatibleBitmap':
				return { handled: true, status: this.NtGdiCreateCompatibleBitmap(a(0), a(1), a(2)), syscallName: name };
			case 'NtGdiCreateSolidBrush':
				return { handled: true, status: this.NtGdiCreateSolidBrush(a(0)), syscallName: name };
			case 'NtGdiCreateRectRgn':
				return { handled: true, status: this.NtGdiCreateRectRgn(a(0), a(1), a(2), a(3)), syscallName: name };
			case 'NtGdiCombineRgn':
				return { handled: true, status: this.NtGdiCombineRgn(a(0), a(1), a(2), a(3)), syscallName: name };
			case 'NtGdiSelectBitmap':
				return { handled: true, status: this.NtGdiSelectBitmap(a(0), a(1)), syscallName: name };
			case 'NtGdiSelectBrush':
				return { handled: true, status: this.NtGdiSelectBrush(a(0), a(1)), syscallName: name };
			case 'NtGdiSelectPen':
				return { handled: true, status: this.NtGdiSelectPen(a(0), a(1)), syscallName: name };
			case 'NtGdiSelectFont':
				return { handled: true, status: this.NtGdiSelectFont(a(0), a(1)), syscallName: name };
			case 'NtGdiDeleteObjectApp':
				return { handled: true, status: this.NtGdiDeleteObjectApp(a(0)) ? 1 : 0, syscallName: name };
			case 'NtGdiGetPixel':
				return { handled: true, status: this.NtGdiGetPixel(a(0), a(1), a(2)), syscallName: name };
			case 'NtGdiSetPixel':
				return { handled: true, status: this.NtGdiSetPixel(a(0), a(1), a(2), a(3)), syscallName: name };
			case 'NtGdiPatBlt':
				return {
					handled: true,
					status: this.NtGdiPatBlt(a(0), a(1), a(2), a(3), a(4), a(5)) ? 1 : 0,
					syscallName: name,
				};
			case 'NtGdiPolyPatBlt': {
				const hdc = a(0);
				const rop = a(1);
				const pPoly = a(2);
				const count = a(3);
				const entries: PolyPatBltEntry[] = [];
				if (guestMem && pPoly !== 0) {
					for (let i = 0; i < count; i++) {
						const off = pPoly + i * 20;
						entries.push({
							x: guestMem.readI32(off),
							y: guestMem.readI32(off + 4),
							width: guestMem.readI32(off + 8),
							height: guestMem.readI32(off + 12),
							hBrush: guestMem.readU32(off + 16),
						});
					}
				}
				return {
					handled: true,
					status: this.NtGdiPolyPatBlt(hdc, rop, entries) ? 1 : 0,
					syscallName: name,
				};
			}
			case 'NtGdiBitBlt':
				return {
					handled: true,
					status: this.NtGdiBitBlt(a(0), a(1), a(2), a(3), a(4), a(5), a(6), a(7), a(8)) ? 1 : 0,
					syscallName: name,
				};
			case 'NtGdiStretchBlt':
				return {
					handled: true,
					status: this.NtGdiStretchBlt(a(0), a(1), a(2), a(3), a(4), a(5), a(6), a(7), a(8), a(9), a(10)) ? 1 : 0,
					syscallName: name,
				};
			case 'NtGdiExtTextOutW': {
				const hdc = a(0);
				const x = a(1);
				const y = a(2);
				const options = a(3);
				const pRect = a(4);
				const pStr = a(5);
				const count = a(6);
				let clipRect: Win32Rect | null = null;
				if (guestMem && pRect !== 0) {
					clipRect = {
						left: guestMem.readI32(pRect),
						top: guestMem.readI32(pRect + 4),
						right: guestMem.readI32(pRect + 8),
						bottom: guestMem.readI32(pRect + 12),
					};
				}
				const text = guestMem && pStr !== 0 ? guestMem.readUtf16(pStr, count > 0 ? count : undefined) : '';
				return {
					handled: true,
					status: this.NtGdiExtTextOutW(hdc, x, y, options, clipRect, text) ? 1 : 0,
					syscallName: name,
				};
			}
			case 'NtGdiFlush':
				return { handled: true, status: this.NtGdiFlush() ? 1 : 0, syscallName: name };
			case 'NtUserRegisterClassExWOW': {
				// args: [pWndClassEx, pClassNameUnicode, ...]
				const pWndClass = a(0);
				const pClassName = a(1);
				let className = `WinClass_${pClassName.toString(16)}`;
				let style = 0;
				let wndProc = 0;
				if (guestMem && pClassName !== 0) {
					// Support both direct UTF-16 string pointer and UNICODE_STRING {Length, MaxLength, Buffer}.
					const maybeLen = guestMem.readU16(pClassName);
					const maybeBuf = guestMem.readU32(pClassName + 4);
					if (maybeLen > 0 && maybeLen < 512 && maybeBuf >= 0x100) {
						className = guestMem.readUtf16(maybeBuf, maybeLen >>> 1);
					} else {
						className = guestMem.readUtf16(pClassName);
					}
				}
				if (guestMem && pWndClass !== 0) {
					style = guestMem.readU32(pWndClass + 4);
					wndProc = guestMem.readU32(pWndClass + 8);
				}
				return {
					handled: true,
					status: this.NtUserRegisterClassExWOW({ className, style, wndProc }),
					syscallName: name,
				};
			}
			case 'NtUserCreateWindowEx': {
				// args: [exStyle, pClassName, pWindowName, style, x, y, width, height, hwndParent]
				const exStyle = a(0);
				const pClass = a(1);
				const pTitle = a(2);
				const style = a(3);
				const x = a(4);
				const y = a(5);
				const width = a(6);
				const height = a(7);
				const parent = a(8);
				const className =
					pClass < 0x10000
						? pClass
						: guestMem
							? guestMem.readUtf16(pClass)
							: `Class_${pClass}`;
				const title = guestMem && pTitle !== 0 ? guestMem.readUtf16(pTitle) : '';
				return {
					handled: true,
					status: this.NtUserCreateWindowEx({ exStyle, className, title, style, x, y, width, height, parent }),
					syscallName: name,
				};
			}
			case 'NtUserDestroyWindow':
				return { handled: true, status: this.NtUserDestroyWindow(a(0)) ? 1 : 0, syscallName: name };
			case 'NtUserShowWindow':
				return { handled: true, status: this.NtUserShowWindow(a(0), a(1)) ? 1 : 0, syscallName: name };
			case 'NtUserMoveWindow':
				return {
					handled: true,
					status: this.NtUserMoveWindow(a(0), a(1), a(2), a(3), a(4), a(5) !== 0) ? 1 : 0,
					syscallName: name,
				};
			case 'NtUserSetWindowPos':
				return {
					handled: true,
					status: this.NtUserSetWindowPos(a(0), a(1), a(2), a(3), a(4), a(5), a(6)) ? 1 : 0,
					syscallName: name,
				};
			case 'NtUserBeginPaint': {
				const ps = this.NtUserBeginPaint(a(0));
				if (!ps) return { handled: true, status: 0, syscallName: name };
				const pPaint = a(1);
				if (guestMem && pPaint !== 0) {
					guestMem.writeU32(pPaint, ps.hdc);
					guestMem.writeU32(pPaint + 4, ps.fErase ? 1 : 0);
					guestMem.writeI32(pPaint + 8, ps.rcPaint.left);
					guestMem.writeI32(pPaint + 12, ps.rcPaint.top);
					guestMem.writeI32(pPaint + 16, ps.rcPaint.right);
					guestMem.writeI32(pPaint + 20, ps.rcPaint.bottom);
				}
				return { handled: true, status: ps.hdc, syscallName: name };
			}
			case 'NtUserEndPaint':
				return { handled: true, status: this.NtUserEndPaint(a(0)) ? 1 : 0, syscallName: name };
			case 'NtUserGetDC':
				return { handled: true, status: this.NtUserGetDC(a(0)), syscallName: name };
			case 'NtUserReleaseDC':
				return { handled: true, status: this.NtUserReleaseDC(a(0), a(1)), syscallName: name };
			case 'NtUserPostMessage':
				return {
					handled: true,
					status: this.NtUserPostMessage(a(0), a(1), a(2), a(3)) ? 1 : 0,
					syscallName: name,
				};
			case 'NtUserPeekMessage': {
				const pMsg = a(0);
				const msg = this.NtUserPeekMessage(a(1), a(2), a(3), a(4));
				if (!msg) return { handled: true, status: 0, syscallName: name };
				if (guestMem && pMsg !== 0) {
					this.writeGuestMsg(guestMem, pMsg, msg);
				}
				return { handled: true, status: 1, syscallName: name };
			}
			case 'NtUserGetMessage': {
				const pMsg = a(0);
				const res = this.NtUserGetMessage(a(1), a(2), a(3));
				if (res.msg && guestMem && pMsg !== 0) {
					this.writeGuestMsg(guestMem, pMsg, res.msg);
				}
				return { handled: true, status: res.status, syscallName: name };
			}
			case 'NtUserGetCursorPos': {
				const pPoint = a(0);
				const pt = this.NtUserGetCursorPos();
				if (guestMem && pPoint !== 0) {
					guestMem.writeI32(pPoint, pt.x);
					guestMem.writeI32(pPoint + 4, pt.y);
				}
				return { handled: true, status: 1, syscallName: name };
			}
			case 'NtUserSetCursorPos':
				return { handled: true, status: this.NtUserSetCursorPos(a(0), a(1)) ? 1 : 0, syscallName: name };
			case 'NtUserGetAsyncKeyState':
				return { handled: true, status: this.NtUserGetAsyncKeyState(a(0)), syscallName: name };
			case 'NtUserSystemParametersInfo': {
				const res = this.NtUserSystemParametersInfo(a(0), a(1));
				const pvParam = a(2);
				if (res.ok && guestMem && pvParam !== 0) {
					if (typeof res.value === 'number') {
						guestMem.writeU32(pvParam, res.value);
					} else {
						guestMem.writeI32(pvParam, res.value.left);
						guestMem.writeI32(pvParam + 4, res.value.top);
						guestMem.writeI32(pvParam + 8, res.value.right);
						guestMem.writeI32(pvParam + 12, res.value.bottom);
					}
				}
				return { handled: true, status: res.ok ? 1 : 0, syscallName: name };
			}
			case 'NtUserGetForegroundWindow':
				return { handled: true, status: this.NtUserGetForegroundWindow(), syscallName: name };
			case 'NtUserSetCapture':
				return { handled: true, status: this.NtUserSetCapture(a(0)), syscallName: name };
			case 'NtUserReleaseCapture':
				return { handled: true, status: this.NtUserReleaseCapture() ? 1 : 0, syscallName: name };
		}
	}

	private writeGuestMsg(guestMem: GuestMemoryView, ptr: number, msg: Win32Message): void {
		guestMem.writeU32(ptr, msg.hwnd);
		guestMem.writeU32(ptr + 4, msg.message);
		guestMem.writeU32(ptr + 8, msg.wParam);
		guestMem.writeU32(ptr + 12, msg.lParam);
		guestMem.writeU32(ptr + 16, msg.time);
		guestMem.writeI32(ptr + 20, msg.pt.x);
		guestMem.writeI32(ptr + 24, msg.pt.y);
	}
}
