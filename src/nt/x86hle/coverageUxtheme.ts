// uxtheme.dll exports that no other handler takes: buffered painting on a real
// 32-bit DIB section, parent background painting through WM_ERASEBKGND and
// WM_PRINTCLIENT, window themes and attributes, theme icons, the part and
// property queries, and the Windows 7 panning feedback.
//
// The theme handles and their class lists are the ones OpenThemeData in
// liberntDlls.ts hands out. The theme has no compiled property records, so a
// part counts as defined when DrawThemeBackground has a drawing for it, its
// backgrounds are opaque, and BOOL and INT property queries find no property.

import { CoverageCall, def } from './apiCoverageCore';

const UX = 'uxtheme.dll';
const G32 = 'gdi32.dll';
const U32 = 'user32.dll';
const S_OK = 0;
const E_FAIL = 0x8000_4005;
const E_HANDLE = 0x8007_0006;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
// HRESULT_FROM_WIN32(ERROR_NOT_FOUND): the theme has no such property
const E_PROP_ID_UNSUPPORTED = 0x8007_0490;
const E_INVALID_WINDOW = 0x8007_0578;

const free = (c: CoverageCall, ...ptrs: number[]): void => {
	for (const p of ptrs) if (p !== 0) c.mem.heapFree(p);
};

interface ThemesView {
	themeClassList(h: number): string | undefined;
	windowThemes: Map<number, number>;
}
const themes = (c: CoverageCall): ThemesView => (c.host as unknown as { libernt: ThemesView }).libernt;
const themeClass = (c: CoverageCall, h: number): string | undefined => themes(c).themeClassList(h)?.toLowerCase();

const rectAt = (c: CoverageCall, p: number): [number, number, number, number] => [
	c.mem.readI32(p),
	c.mem.readI32(p + 4),
	c.mem.readI32(p + 8),
	c.mem.readI32(p + 12),
];

// ---------------------------------------------------------------------------
// part and property queries

// the class and part pairs DrawThemeBackground draws (the toolbar button parts,
// the push button, the Start button and the taskbar parts)
function partDrawn(cls: string, part: number): boolean {
	if (cls.includes('toolbar')) return part >= 1 && part <= 4;
	if (cls.includes('button')) return part === 1;
	return /start|taskbar|traynotify|taskband|clock/.test(cls);
}

// IsThemePartDefined(hTheme, iPartId, iStateId): iStateId must be 0
def(UX, 'IsThemePartDefined', 3, (c) => {
	const cls = themeClass(c, c.arg(0));
	if (cls === undefined) return c.fail(E_HANDLE);
	if (c.arg(2) !== 0) return c.fail(E_INVALIDARG);
	c.ret(partDrawn(cls, c.argI(1)) ? 1 : 0);
});

// every drawn background fills its whole rectangle
def(UX, 'IsThemeBackgroundPartiallyTransparent', 3, (c) => {
	if (themeClass(c, c.arg(0)) === undefined) return c.fail(E_HANDLE);
	c.ret(0);
});

// GetThemeBool/GetThemeInt(hTheme, iPartId, iStateId, iPropId, pVal)
def(UX, ['GetThemeBool', 'GetThemeInt'], 5, (c) => {
	if (themeClass(c, c.arg(0)) === undefined) return c.ret(E_HANDLE);
	if (c.arg(4) === 0) return c.ret(E_INVALIDARG);
	c.ret(E_PROP_ID_UNSUPPORTED);
});

// GetThemeBackgroundRegion(hTheme, hdc, iPartId, iStateId, pRect, pRegion):
// an opaque background's region is its rectangle
def(UX, 'GetThemeBackgroundRegion', 6, async (c) => {
	if (themeClass(c, c.arg(0)) === undefined) return c.ret(E_HANDLE);
	const [pRect, pRgn] = [c.arg(4), c.arg(5)];
	if (pRect === 0 || pRgn === 0) return c.ret(E_INVALIDARG);
	const rgn = await c.callHle(G32, 'CreateRectRgnIndirect', [pRect]);
	if (rgn === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.writeU32(pRgn, rgn);
	c.ret(S_OK);
});

// GetWindowTheme(hwnd): the theme OpenThemeData last opened for the window
def(UX, 'GetWindowTheme', 1, (c) => c.ret(themes(c).windowThemes.get(c.arg(0)) ?? 0));

// DrawThemeIcon(hTheme, hdc, iPartId, iStateId, pRect, himl, iImageIndex)
def(UX, 'DrawThemeIcon', 7, async (c) => {
	if (themeClass(c, c.arg(0)) === undefined) return c.ret(E_HANDLE);
	const [hdc, pRect, himl, index] = [c.arg(1), c.arg(4), c.arg(5), c.arg(6)];
	if (pRect === 0 || himl === 0) return c.ret(E_INVALIDARG);
	const [l, t] = rectAt(c, pRect);
	const ok = await c.callHle('comctl32.dll', 'ImageList_Draw', [himl, index, hdc, l, t, 1]); // ILD_TRANSPARENT
	c.ret(ok ? S_OK : E_FAIL);
});

// SetWindowThemeAttribute(hwnd, eAttribute, pvAttribute, cbAttribute):
// WTA_NONCLIENT takes WTA_OPTIONS { dwFlags, dwMask }; the frame is redrawn
const windowAttrs = new Map<number, number>();
def(UX, 'SetWindowThemeAttribute', 4, async (c) => {
	const [hwnd, attr, pv, cb] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (!c.host.windows.has(hwnd)) return c.ret(E_INVALID_WINDOW);
	if (attr !== 1 || pv === 0 || cb !== 8) return c.ret(E_INVALIDARG);
	const [flags, mask] = [c.mem.readU32(pv), c.mem.readU32(pv + 4)];
	windowAttrs.set(hwnd, ((windowAttrs.get(hwnd) ?? 0) & ~mask) | (flags & mask));
	// SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
	await c.callHle(U32, 'SetWindowPos', [hwnd, 0, 0, 0, 0, 0, 0x1 | 0x2 | 0x4 | 0x10 | 0x20]);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// parent background: the parent paints into the child's DC with the origin
// moved to the child's position in the parent and the clip set to the rectangle

async function paintParent(c: CoverageCall, hwnd: number, hdc: number, prc: number, flags: number): Promise<void> {
	if (!c.host.windows.has(hwnd)) return c.ret(E_HANDLE);
	const parent = await c.callHle(U32, 'GetParent', [hwnd]);
	if (parent === 0) return c.ret(S_OK);
	const pt = c.scratch(16);
	await c.callHle(U32, 'MapWindowPoints', [hwnd, parent, pt, 1]);
	const [dx, dy] = [c.mem.readI32(pt), c.mem.readI32(pt + 4)];
	const saved = await c.callHle(G32, 'SaveDC', [hdc]);
	if (prc !== 0) {
		const [l, t, r, b] = rectAt(c, prc);
		await c.callHle(G32, 'IntersectClipRect', [hdc, l, t, r, b]);
	}
	await c.callHle(G32, 'OffsetViewportOrgEx', [hdc, -dx, -dy, 0]);
	if (flags & 2) {
		// DTPB_USECTLCOLORSTATIC: the parent's static control brush fills the area
		const brush = await c.callHle(U32, 'SendMessageW', [parent, 0x0138, hdc, hwnd]); // WM_CTLCOLORSTATIC
		if (brush !== 0) {
			const r = c.scratch(16);
			await c.callHle(U32, 'GetClientRect', [parent, r]);
			await c.callHle(U32, 'FillRect', [hdc, r, brush]);
			free(c, r);
		}
	} else {
		const erased = await c.callHle(U32, 'SendMessageW', [parent, 0x0014, hdc, 0]); // WM_ERASEBKGND
		// DTPB_USEERASEBKGND stops when the parent erased
		if (!(flags & 4 && erased !== 0)) await c.callHle(U32, 'SendMessageW', [parent, 0x0318, hdc, 0x4]); // WM_PRINTCLIENT, PRF_CLIENT
	}
	await c.callHle(G32, 'RestoreDC', [hdc, saved !== 0 ? saved : 0xffff_ffff]);
	free(c, pt);
	c.ret(S_OK);
}

def(UX, 'DrawThemeParentBackground', 3, (c) => paintParent(c, c.arg(0), c.arg(1), c.arg(2), 0));
// DrawThemeParentBackgroundEx(hwnd, hdc, dwFlags, prc)
def(UX, 'DrawThemeParentBackgroundEx', 4, (c) => {
	if (c.arg(2) & ~0x7) return c.ret(E_INVALIDARG);
	return paintParent(c, c.arg(0), c.arg(1), c.arg(3), c.arg(2));
});

// ---------------------------------------------------------------------------
// buffered paint: a memory DC over a 32-bit DIB section the size of the target
// rectangle, with its window origin at the rectangle so drawing uses target
// coordinates; EndBufferedPaint copies it back

interface PaintBuffer {
	target: number;
	rect: [number, number, number, number];
	dc: number;
	bmp: number;
	old: number;
	bits: number;
	topDown: boolean;
	format: number;
}
const buffers = new Map<number, PaintBuffer>();
let nextBuffer = 0x00b9_0004;

// BeginBufferedPaint(hdcTarget, prcTarget, dwFormat, pPaintParams, phdc)
def(UX, 'BeginBufferedPaint', 5, async (c) => {
	const [target, prc, format, params, phdc] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (phdc !== 0) c.mem.writeU32(phdc, 0);
	if (target === 0 || prc === 0 || phdc === 0 || format > 3) return c.fail(E_INVALIDARG);
	const rect = rectAt(c, prc);
	const [w, h] = [rect[2] - rect[0], rect[3] - rect[1]];
	if (w <= 0 || h <= 0) return c.fail(E_INVALIDARG);
	if (params !== 0 && c.mem.readU32(params) < 16) return c.fail(E_INVALIDARG);
	const flags = params !== 0 ? c.mem.readU32(params + 4) : 0;
	const topDown = format !== 1;
	const bmi = c.scratch(44);
	c.mem.writeU32(bmi, 40);
	c.mem.writeU32(bmi + 4, w);
	c.mem.writeU32(bmi + 8, (topDown ? -h : h) >>> 0);
	c.mem.writeU16(bmi + 12, 1);
	c.mem.writeU16(bmi + 14, 32);
	const pBits = c.scratch(4);
	const dc = await c.callHle(G32, 'CreateCompatibleDC', [target]);
	const bmp = dc !== 0 ? await c.callHle(G32, 'CreateDIBSection', [dc, bmi, 0, pBits, 0, 0]) : 0;
	const bits = c.mem.readU32(pBits);
	free(c, bmi, pBits);
	if (dc === 0 || bmp === 0) {
		if (dc !== 0) await c.callHle(G32, 'DeleteDC', [dc]);
		return c.fail(E_OUTOFMEMORY);
	}
	const old = await c.callHle(G32, 'SelectObject', [dc, bmp]);
	await c.callHle(G32, 'SetWindowOrgEx', [dc, rect[0], rect[1], 0]);
	// BPPF_ERASE: start from transparent black (the DIB section starts zeroed too)
	if (flags & 1 && bits !== 0) c.mem.zero(bits, w * h * 4);
	const hb = nextBuffer;
	nextBuffer += 4;
	buffers.set(hb, { target, rect, dc, bmp, old, bits, topDown, format });
	c.mem.writeU32(phdc, dc);
	c.ret(hb);
});

// EndBufferedPaint(hBufferedPaint, fUpdateTarget)
def(UX, 'EndBufferedPaint', 2, async (c) => {
	const b = buffers.get(c.arg(0));
	if (!b) return c.ret(E_INVALIDARG);
	const [l, t, r, bt] = b.rect;
	if (c.arg(1) !== 0) await c.callHle(G32, 'BitBlt', [b.target, l, t, r - l, bt - t, b.dc, l, t, 0x00cc_0020]); // SRCCOPY
	await c.callHle(G32, 'SelectObject', [b.dc, b.old]);
	await c.callHle(G32, 'DeleteDC', [b.dc]);
	await c.callHle(G32, 'DeleteObject', [b.bmp]);
	buffers.delete(c.arg(0));
	c.ret(S_OK);
});

def(UX, 'GetBufferedPaintDC', 1, (c) => c.ret(buffers.get(c.arg(0))?.dc ?? 0));
def(UX, 'GetBufferedPaintTargetDC', 1, (c) => c.ret(buffers.get(c.arg(0))?.target ?? 0));
def(UX, 'GetBufferedPaintTargetRect', 2, (c) => {
	const b = buffers.get(c.arg(0));
	if (!b || c.arg(1) === 0) return c.ret(E_INVALIDARG);
	b.rect.forEach((v, i) => c.mem.writeU32(c.arg(1) + i * 4, v >>> 0));
	c.ret(S_OK);
});

// GetBufferedPaintBits(hBufferedPaint, ppbBuffer, pcxRow): the DIB formats only
def(UX, 'GetBufferedPaintBits', 3, (c) => {
	const b = buffers.get(c.arg(0));
	if (!b || c.arg(1) === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG);
	if (b.format === 0) return c.ret(E_FAIL);
	c.mem.writeU32(c.arg(1), b.bits);
	c.mem.writeU32(c.arg(2), b.rect[2] - b.rect[0]);
	c.ret(S_OK);
});

// the pixels of prc (target coordinates, NULL for all) as byte offsets into the bits
function eachPixel(c: CoverageCall, b: PaintBuffer, prc: number, fn: (off: number) => void): void {
	const [bl, bt, br, bb] = b.rect;
	const [w, h] = [br - bl, bb - bt];
	let [l, t, r, bot] = prc !== 0 ? rectAt(c, prc) : b.rect;
	l = Math.max(l, bl) - bl;
	t = Math.max(t, bt) - bt;
	r = Math.min(r, br) - bl;
	bot = Math.min(bot, bb) - bt;
	for (let y = t; y < bot; y++) {
		const row = b.topDown ? y : h - 1 - y;
		for (let x = l; x < r; x++) fn(b.bits + (row * w + x) * 4);
	}
}

// BufferedPaintClear(hBufferedPaint, prc): ARGB 0 over the rectangle
def(UX, 'BufferedPaintClear', 2, (c) => {
	const b = buffers.get(c.arg(0));
	if (!b) return c.ret(E_INVALIDARG);
	if (b.bits === 0) return c.ret(E_FAIL);
	eachPixel(c, b, c.arg(1), (o) => c.mem.writeU32(o, 0));
	c.ret(S_OK);
});

// BufferedPaintSetAlpha(hBufferedPaint, prc, alpha)
def(UX, 'BufferedPaintSetAlpha', 3, (c) => {
	const b = buffers.get(c.arg(0));
	if (!b) return c.ret(E_INVALIDARG);
	if (b.bits === 0) return c.ret(E_FAIL);
	const a = c.arg(2) & 0xff;
	eachPixel(c, b, c.arg(1), (o) => c.mem.writeU8(o + 3, a));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// panning feedback: an overpanned window moves with the gesture and goes back
// to where it was when the pan ends

const panning = new Map<number, { x: number; y: number }>();

async function rootOf(c: CoverageCall, hwnd: number): Promise<number> {
	return (await c.callHle(U32, 'GetAncestor', [hwnd, 2])) || hwnd; // GA_ROOT
}

async function moveTo(c: CoverageCall, hwnd: number, x: number, y: number): Promise<void> {
	// SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
	await c.callHle(U32, 'SetWindowPos', [hwnd, 0, x, y, 0, 0, 0x1 | 0x4 | 0x10]);
}

// BeginPanningFeedback(hwnd)
def(UX, 'BeginPanningFeedback', 1, async (c) => {
	if (!c.host.windows.has(c.arg(0))) return c.ret(0);
	const root = await rootOf(c, c.arg(0));
	const r = c.scratch(16);
	await c.callHle(U32, 'GetWindowRect', [root, r]);
	panning.set(root, { x: c.mem.readI32(r), y: c.mem.readI32(r + 4) });
	free(c, r);
	c.ret(1);
});

// UpdatePanningFeedback(hwnd, lTotalOverpanOffsetX, lTotalOverpanOffsetY, fInInertia)
def(UX, 'UpdatePanningFeedback', 4, async (c) => {
	if (!c.host.windows.has(c.arg(0))) return c.ret(0);
	const root = await rootOf(c, c.arg(0));
	const start = panning.get(root);
	if (!start) return c.ret(0);
	await moveTo(c, root, start.x + c.argI(1), start.y + c.argI(2));
	c.ret(1);
});

// EndPanningFeedback(hwnd, fAnimateBack)
def(UX, 'EndPanningFeedback', 2, async (c) => {
	if (!c.host.windows.has(c.arg(0))) return c.ret(0);
	const root = await rootOf(c, c.arg(0));
	const start = panning.get(root);
	if (!start) return c.ret(0);
	await moveTo(c, root, start.x, start.y);
	panning.delete(root);
	c.ret(1);
});
