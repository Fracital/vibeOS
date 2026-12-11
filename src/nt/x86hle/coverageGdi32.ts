// gdi32 exports without another handler in the Win32 HLE: DC attribute
// get/set pairs the GDI engine does not keep (poly fill mode, arc direction,
// character extra, graphics mode and world transform), color and palette
// queries, region constructors from rectangle lists, poly-line variants over
// the existing primitives, and the printer and color management queries.
//
// The engine draws in MM_TEXT with 1:1 extents (SetViewportExtEx and
// SetWindowExtEx report 1x1 as well), so the extent queries answer the same.

import { CoverageCall, def, defConst } from './apiCoverageCore';

const G32 = 'gdi32.dll';
const aw = (stem: string): string[] => [`${stem}A`, `${stem}W`];
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INVALID_HANDLE = 6;

// per-DC attributes the engine has no field for
interface DcExtra {
	polyFill: number;
	arcDir: number;
	charExtra: number;
	graphicsMode: number;
	mapperFlags: number;
	dcBrush: number;
	dcPen: number;
	xform: [number, number, number, number, number, number];
}
const extras = new Map<number, DcExtra>();
const extra = (hdc: number): DcExtra => {
	let e = extras.get(hdc);
	if (!e)
		extras.set(
			hdc,
			(e = {
				polyFill: 1,
				arcDir: 1,
				charExtra: 0,
				graphicsMode: 1,
				mapperFlags: 0,
				dcBrush: 0xffffff,
				dcPen: 0,
				xform: [1, 0, 0, 1, 0, 0],
			})
		);
	return e;
};
const validDc = (c: CoverageCall, hdc: number): boolean => c.host.gdi.getDc(hdc) !== undefined;

const swapAttr = (
	c: CoverageCall,
	key: 'polyFill' | 'arcDir' | 'charExtra' | 'graphicsMode' | 'mapperFlags' | 'dcBrush' | 'dcPen',
	valid: (v: number) => boolean
): void => {
	const hdc = c.arg(0);
	const v = c.arg(1);
	if (!validDc(c, hdc) || !valid(v)) return c.fail(ERROR_INVALID_PARAMETER);
	const e = extra(hdc);
	const prev = e[key];
	e[key] = v;
	c.ret(prev);
};

// ALTERNATE 1, WINDING 2
def(G32, 'SetPolyFillMode', 2, (c) => swapAttr(c, 'polyFill', (v) => v === 1 || v === 2));
def(G32, 'GetPolyFillMode', 1, (c) => c.ret(validDc(c, c.arg(0)) ? extra(c.arg(0)).polyFill : 0));
// AD_COUNTERCLOCKWISE 1, AD_CLOCKWISE 2
def(G32, 'SetArcDirection', 2, (c) => swapAttr(c, 'arcDir', (v) => v === 1 || v === 2));
def(G32, 'GetArcDirection', 1, (c) => c.ret(validDc(c, c.arg(0)) ? extra(c.arg(0)).arcDir : 0));
def(G32, 'SetTextCharacterExtra', 2, (c) => swapAttr(c, 'charExtra', () => true));
def(G32, 'GetTextCharacterExtra', 1, (c) => c.ret(validDc(c, c.arg(0)) ? extra(c.arg(0)).charExtra : 0x8000_0000));
// GM_COMPATIBLE 1, GM_ADVANCED 2
def(G32, 'SetGraphicsMode', 2, (c) => swapAttr(c, 'graphicsMode', (v) => v === 1 || v === 2));
def(G32, 'GetGraphicsMode', 1, (c) => c.ret(validDc(c, c.arg(0)) ? extra(c.arg(0)).graphicsMode : 0));
def(G32, 'SetMapperFlags', 2, (c) => swapAttr(c, 'mapperFlags', () => true));
def(G32, 'SetDCBrushColor', 2, (c) => swapAttr(c, 'dcBrush', () => true));
def(G32, 'GetDCBrushColor', 1, (c) => c.ret(validDc(c, c.arg(0)) ? extra(c.arg(0)).dcBrush : 0xffff_ffff));
def(G32, 'SetDCPenColor', 2, (c) => swapAttr(c, 'dcPen', () => true));
def(G32, 'GetDCPenColor', 1, (c) => c.ret(validDc(c, c.arg(0)) ? extra(c.arg(0)).dcPen : 0xffff_ffff));
def(G32, 'SetTextJustification', 3, (c) => c.ret(validDc(c, c.arg(0)) ? 1 : 0));

// XFORM is six FLOATs: eM11 eM12 eM21 eM22 eDx eDy
const readXform = (c: CoverageCall, p: number): DcExtra['xform'] =>
	[0, 4, 8, 12, 16, 20].map((o) => c.mem.readF32(p + o)) as DcExtra['xform'];
const writeXform = (c: CoverageCall, p: number, x: DcExtra['xform']): void =>
	x.forEach((v, i) => c.mem.writeF32(p + i * 4, v));
const mulXform = (a: DcExtra['xform'], b: DcExtra['xform']): DcExtra['xform'] => [
	a[0] * b[0] + a[1] * b[2],
	a[0] * b[1] + a[1] * b[3],
	a[2] * b[0] + a[3] * b[2],
	a[2] * b[1] + a[3] * b[3],
	a[4] * b[0] + a[5] * b[2] + b[4],
	a[4] * b[1] + a[5] * b[3] + b[5],
];
def(G32, 'SetWorldTransform', 2, (c) => {
	const hdc = c.arg(0);
	if (!validDc(c, hdc) || c.arg(1) === 0 || extra(hdc).graphicsMode !== 2) return c.fail(ERROR_INVALID_PARAMETER);
	extra(hdc).xform = readXform(c, c.arg(1));
	c.ok();
});
def(G32, 'GetWorldTransform', 2, (c) => {
	if (!validDc(c, c.arg(0)) || c.arg(1) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	writeXform(c, c.arg(1), extra(c.arg(0)).xform);
	c.ok();
});
// MWT_IDENTITY 1, MWT_LEFTMULTIPLY 2, MWT_RIGHTMULTIPLY 3
def(G32, 'ModifyWorldTransform', 3, (c) => {
	const hdc = c.arg(0);
	if (!validDc(c, hdc) || extra(hdc).graphicsMode !== 2) return c.fail(ERROR_INVALID_PARAMETER);
	const e = extra(hdc);
	const mode = c.arg(2);
	if (mode === 1) e.xform = [1, 0, 0, 1, 0, 0];
	else if (mode === 2) e.xform = mulXform(readXform(c, c.arg(1)), e.xform);
	else if (mode === 3) e.xform = mulXform(e.xform, readXform(c, c.arg(1)));
	else return c.fail(ERROR_INVALID_PARAMETER);
	c.ok();
});
def(G32, 'CombineTransform', 3, (c) => {
	if (c.arg(0) === 0 || c.arg(1) === 0 || c.arg(2) === 0) return c.ret(0);
	writeXform(c, c.arg(0), mulXform(readXform(c, c.arg(1)), readXform(c, c.arg(2))));
	c.ok();
});

const putSize = (c: CoverageCall, p: number, cx: number, cy: number): void => {
	if (p === 0) return;
	c.mem.writeU32(p, cx >>> 0);
	c.mem.writeU32(p + 4, cy >>> 0);
};
def(G32, ['GetViewportExtEx', 'GetWindowExtEx'], 2, (c) => {
	if (!validDc(c, c.arg(0))) return c.ret(0);
	putSize(c, c.arg(1), 1, 1);
	c.ok();
});
def(G32, 'ScaleViewportExtEx', 6, (c) => {
	if (!validDc(c, c.arg(0))) return c.ret(0);
	putSize(c, c.arg(5), 1, 1);
	c.ok();
});
def(G32, 'GetAspectRatioFilterEx', 2, (c) => {
	putSize(c, c.arg(1), 0, 0);
	c.ok();
});
def(G32, 'GetBitmapDimensionEx', 2, (c) => {
	putSize(c, c.arg(1), 0, 0);
	c.ok();
});
def(G32, 'SetBitmapDimensionEx', 4, (c) => {
	putSize(c, c.arg(3), 0, 0);
	c.ok();
});
def(G32, 'GetCurrentPositionEx', 2, (c) => {
	const dc = c.host.gdi.getDc(c.arg(0));
	if (!dc || c.arg(1) === 0) return c.ret(0);
	c.mem.writeU32(c.arg(1), dc.curX >>> 0);
	c.mem.writeU32(c.arg(1) + 4, dc.curY >>> 0);
	c.ok();
});
def(G32, 'GetBrushOrgEx', 2, (c) => {
	if (!validDc(c, c.arg(0)) || c.arg(1) === 0) return c.ret(0);
	const o = c.host.brushOrgs.get(c.arg(0)) ?? { x: 0, y: 0 };
	c.mem.writeU32(c.arg(1), o.x >>> 0);
	c.mem.writeU32(c.arg(1) + 4, o.y >>> 0);
	c.ok();
});
def(G32, 'FixBrushOrgEx', 4, (c) => c.ok());

// a 32-bit display: every COLORREF is exact; PALETTEINDEX values go through the palette
def(G32, 'GetNearestColor', 2, (c) => {
	if (!validDc(c, c.arg(0))) return c.ret(0xffff_ffff);
	c.ret(c.arg(1) & 0x00ff_ffff);
});
def(G32, 'UpdateColors', 1, (c) => c.ok());

// 6x6x6 color cube plus a gray ramp, the layout of the halftone palette
def(G32, 'CreateHalftonePalette', 1, async (c) => {
	const lp = c.scratch(4 + 256 * 4);
	c.mem.writeU16(lp, 0x300);
	c.mem.writeU16(lp + 2, 256);
	let i = 0;
	const put = (r: number, g: number, b: number): void => {
		c.mem.writeU8(lp + 4 + i * 4, r);
		c.mem.writeU8(lp + 5 + i * 4, g);
		c.mem.writeU8(lp + 6 + i * 4, b);
		c.mem.writeU8(lp + 7 + i * 4, 0);
		i++;
	};
	for (let r = 0; r < 6; r++) for (let g = 0; g < 6; g++) for (let b = 0; b < 6; b++) put(r * 51, g * 51, b * 51);
	while (i < 256) {
		const v = Math.round(((i - 216) * 255) / 39);
		put(v, v, v);
	}
	const h = await c.callHle('gdi32.dll', 'CreatePalette', [lp]);
	c.mem.heapFree(lp);
	c.ret(h);
});

// LOGBRUSH: lbStyle, lbColor, lbHatch; the cosmetic or geometric pen draws with its color and width
def(G32, 'ExtCreatePen', 5, async (c) => {
	const lb = c.arg(2);
	if (lb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const style = c.arg(0) & 0xf;
	const width = c.arg(0) & 0x0001_0000 ? c.argI(1) : 1;
	c.ret(await c.callHle('gdi32.dll', 'CreatePen', [style === 7 ? 0 : style, width, c.mem.readU32(lb + 4)]));
});

def(G32, 'GetTextCharset', 1, async (c) => {
	const tm = c.scratch(64);
	const ok = await c.callHle('gdi32.dll', 'GetTextMetricsA', [c.arg(0), tm]);
	const cs = ok ? c.mem.readU8(tm + 52) : 1;
	c.mem.heapFree(tm);
	c.ret(ok ? cs : 1); // DEFAULT_CHARSET on failure
});
// FONTSIGNATURE: fsUsb[4], fsCsb[2]; ANSI fonts set fsCsb bit 0 (Latin 1)
def(G32, 'GetTextCharsetInfo', 3, async (c) => {
	const tm = c.scratch(64);
	await c.callHle('gdi32.dll', 'GetTextMetricsA', [c.arg(0), tm]);
	const cs = c.mem.readU8(tm + 52);
	c.mem.heapFree(tm);
	if (c.arg(1) !== 0) {
		c.mem.zero(c.arg(1), 24);
		c.mem.writeU32(c.arg(1) + 16, cs === 0 ? 1 : cs === 2 ? 0x8000_0000 : 0);
	}
	c.ret(cs);
});
// no DBCS, ligatures or glyph reordering in the fonts the engine renders
def(G32, 'GetFontLanguageInfo', 1, (c) => c.ret(0));
def(G32, 'GetRasterizerCaps', 2, (c) => {
	const p = c.arg(0);
	if (p === 0 || c.arg(1) < 6) return c.ret(0);
	c.mem.writeU16(p, 6);
	c.mem.writeU16(p + 2, 3); // TT_AVAILABLE | TT_ENABLED
	c.mem.writeU16(p + 4, 0x0409);
	c.ok();
});
def(G32, aw('GetCharWidthFloat'), 4, async (c) => {
	const [hdc, first, last, out] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (out === 0 || last < first) return c.fail(ERROR_INVALID_PARAMETER);
	const n = last - first + 1;
	const tmp = c.scratch(n * 4);
	const ok = await c.callHle('gdi32.dll', 'GetCharWidth32W', [hdc, first, last, tmp]);
	for (let i = 0; i < n; i++) c.mem.writeF32(out + i * 4, c.mem.readI32(tmp + i * 4));
	c.mem.heapFree(tmp);
	c.ret(ok);
});

// ---------------------------------------------------------------------------
// regions and clipping

// clip region as the DC's clip rectangle; 0 when the DC is unclipped
def(G32, 'GetClipRgn', 2, async (c) => {
	const dc = c.host.gdi.getDc(c.arg(0));
	if (!dc) return c.ret(-1);
	const r = dc.clipRect;
	if (!r) return c.ret(0);
	await c.callHle('gdi32.dll', 'SetRectRgn', [c.arg(1), r.left, r.top, r.right, r.bottom]);
	c.ret(1);
});
// SYSRGN 4: the visible area of the window, in screen coordinates
def(G32, 'GetRandomRgn', 3, async (c) => {
	const dc = c.host.gdi.getDc(c.arg(0));
	if (!dc) return c.ret(-1);
	if (c.arg(2) === 4 && dc.hwnd !== 0) {
		const rc = c.scratch(16);
		await c.callHle('user32.dll', 'GetWindowRect', [dc.hwnd, rc]);
		await c.callHle('gdi32.dll', 'SetRectRgn', [
			c.arg(1),
			c.mem.readU32(rc),
			c.mem.readU32(rc + 4),
			c.mem.readU32(rc + 8),
			c.mem.readU32(rc + 12),
		]);
		c.mem.heapFree(rc);
		return c.ret(1);
	}
	const r = dc.clipRect;
	if (!r) return c.ret(0);
	await c.callHle('gdi32.dll', 'SetRectRgn', [c.arg(1), r.left, r.top, r.right, r.bottom]);
	c.ret(1);
});
// RGN_AND 1, RGN_OR 2, RGN_XOR 3, RGN_DIFF 4, RGN_COPY 5
def(G32, 'ExtSelectClipRgn', 3, async (c) => {
	const [hdc, hrgn, mode] = [c.arg(0), c.arg(1), c.arg(2)];
	if (mode === 5 || hrgn === 0) return c.ret(await c.callHle('gdi32.dll', 'SelectClipRgn', [hdc, hrgn]));
	const dc = c.host.gdi.getDc(hdc);
	if (!dc) return c.ret(0);
	const cur = dc.clipRect;
	if (!cur) {
		if (mode === 1 || mode === 2 || mode === 3)
			return c.ret(await c.callHle('gdi32.dll', 'SelectClipRgn', [hdc, hrgn]));
		return c.ret(2);
	}
	const tmp = await c.callHle('gdi32.dll', 'CreateRectRgn', [cur.left, cur.top, cur.right, cur.bottom]);
	await c.callHle('gdi32.dll', 'CombineRgn', [tmp, tmp, hrgn, mode]);
	const r = await c.callHle('gdi32.dll', 'SelectClipRgn', [hdc, tmp]);
	await c.callHle('gdi32.dll', 'DeleteObject', [tmp]);
	c.ret(r);
});
def(G32, 'OffsetClipRgn', 3, async (c) => {
	const dc = c.host.gdi.getDc(c.arg(0));
	if (!dc) return c.ret(0);
	const r = dc.clipRect;
	if (!r) return c.ret(1); // NULLREGION
	const rgn = await c.callHle('gdi32.dll', 'CreateRectRgn', [
		r.left + c.argI(1),
		r.top + c.argI(2),
		r.right + c.argI(1),
		r.bottom + c.argI(2),
	]);
	const res = await c.callHle('gdi32.dll', 'SelectClipRgn', [c.arg(0), rgn]);
	await c.callHle('gdi32.dll', 'DeleteObject', [rgn]);
	c.ret(res);
});

// RGNDATA: header (dwSize, iType, nCount, nRgnSize, rcBound) then nCount RECTs
def(G32, 'ExtCreateRegion', 3, async (c) => {
	const p = c.arg(2);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const hdrSize = c.mem.readU32(p) || 32;
	const n = c.mem.readU32(p + 8);
	const rgn = await c.callHle('gdi32.dll', 'CreateRectRgn', [0, 0, 0, 0]);
	for (let i = 0; i < n; i++) {
		const r = p + hdrSize + i * 16;
		const part = await c.callHle('gdi32.dll', 'CreateRectRgn', [
			c.mem.readU32(r),
			c.mem.readU32(r + 4),
			c.mem.readU32(r + 8),
			c.mem.readU32(r + 12),
		]);
		await c.callHle('gdi32.dll', 'CombineRgn', [rgn, rgn, part, 2]);
		await c.callHle('gdi32.dll', 'DeleteObject', [part]);
	}
	c.ret(rgn);
});
// the engine keeps regions as rectangle lists: an ellipse becomes horizontal bands
const ellipticRgn = async (c: CoverageCall, l: number, t: number, r: number, b: number): Promise<number> => {
	const rgn = await c.callHle('gdi32.dll', 'CreateRectRgn', [0, 0, 0, 0]);
	const cx = (l + r) / 2;
	const cy = (t + b) / 2;
	const rx = (r - l) / 2;
	const ry = (b - t) / 2;
	if (rx <= 0 || ry <= 0) return rgn;
	for (let y = t; y < b; y++) {
		const dy = (y + 0.5 - cy) / ry;
		const half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
		const x0 = Math.round(cx - half);
		const x1 = Math.round(cx + half);
		if (x1 <= x0) continue;
		const band = await c.callHle('gdi32.dll', 'CreateRectRgn', [x0, y, x1, y + 1]);
		await c.callHle('gdi32.dll', 'CombineRgn', [rgn, rgn, band, 2]);
		await c.callHle('gdi32.dll', 'DeleteObject', [band]);
	}
	return rgn;
};
def(G32, 'CreateEllipticRgn', 4, async (c) => c.ret(await ellipticRgn(c, c.argI(0), c.argI(1), c.argI(2), c.argI(3))));
def(G32, 'CreateEllipticRgnIndirect', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	c.ret(await ellipticRgn(c, c.mem.readI32(p), c.mem.readI32(p + 4), c.mem.readI32(p + 8), c.mem.readI32(p + 12)));
});

const rgnBox = async (c: CoverageCall, hrgn: number): Promise<number> => {
	const rc = c.scratch(16);
	await c.callHle('gdi32.dll', 'GetRgnBox', [hrgn, rc]);
	return rc;
};
def(G32, 'PaintRgn', 2, async (c) => {
	const dc = c.host.gdi.getDc(c.arg(0));
	if (!dc) return c.ret(0);
	const br = await c.callHle('gdi32.dll', 'GetCurrentObject', [c.arg(0), 2]); // OBJ_BRUSH
	c.ret(await c.callHle('gdi32.dll', 'FillRgn', [c.arg(0), c.arg(1), br]));
});
def(G32, 'InvertRgn', 2, async (c) => {
	const rc = await rgnBox(c, c.arg(1));
	const r = await c.callHle('user32.dll', 'InvertRect', [c.arg(0), rc]);
	c.mem.heapFree(rc);
	c.ret(r);
});
def(G32, 'FrameRgn', 5, async (c) => {
	const rc = await rgnBox(c, c.arg(1));
	const r = await c.callHle('user32.dll', 'FrameRect', [c.arg(0), rc, c.arg(2)]);
	c.mem.heapFree(rc);
	c.ret(r);
});

// ---------------------------------------------------------------------------
// poly-line variants over MoveToEx, LineTo, Polyline, Polygon and PolyBezierTo

def(G32, 'PolylineTo', 3, async (c) => {
	const [hdc, pts, n] = [c.arg(0), c.arg(1), c.argI(2)];
	for (let i = 0; i < n; i++) {
		if (
			!(await c.callHle('gdi32.dll', 'LineTo', [hdc, c.mem.readU32(pts + i * 8), c.mem.readU32(pts + i * 8 + 4)]))
		)
			return c.ret(0);
	}
	c.ok();
});
const polyPoly =
	(target: 'Polyline' | 'Polygon') =>
	async (c: CoverageCall): Promise<void> => {
		const [hdc, pts, counts, n] = [c.arg(0), c.arg(1), c.arg(2), c.argI(3)];
		let p = pts;
		for (let i = 0; i < n; i++) {
			const k = c.mem.readU32(counts + i * 4);
			await c.callHle('gdi32.dll', target, [hdc, p, k]);
			p += k * 8;
		}
		c.ok();
	};
def(G32, 'PolyPolyline', 4, polyPoly('Polyline'));
def(G32, 'PolyPolygon', 4, polyPoly('Polygon'));
// PT_CLOSEFIGURE 1, PT_LINETO 2, PT_BEZIERTO 4, PT_MOVETO 6
def(G32, 'PolyDraw', 4, async (c) => {
	const [hdc, pts, types, n] = [c.arg(0), c.arg(1), c.arg(2), c.argI(3)];
	let start = { x: 0, y: 0 };
	for (let i = 0; i < n; i++) {
		const t = c.mem.readU8(types + i);
		const x = c.mem.readU32(pts + i * 8);
		const y = c.mem.readU32(pts + i * 8 + 4);
		if ((t & 6) === 6) {
			await c.callHle('gdi32.dll', 'MoveToEx', [hdc, x, y, 0]);
			start = { x, y };
		} else if ((t & 6) === 2) {
			await c.callHle('gdi32.dll', 'LineTo', [hdc, x, y]);
		} else if ((t & 6) === 4 && i + 2 < n) {
			await c.callHle('gdi32.dll', 'PolyBezierTo', [hdc, pts + i * 8, 3]);
			i += 2;
		}
		if (t & 1) await c.callHle('gdi32.dll', 'LineTo', [hdc, start.x, start.y]);
	}
	c.ok();
});

// ---------------------------------------------------------------------------
// bitmaps, devices and color management

// BITMAP: bmType, bmWidth, bmHeight, bmWidthBytes, bmPlanes (WORD), bmBitsPixel (WORD), bmBits
def(G32, 'CreateBitmapIndirect', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.ret(
		await c.callHle('gdi32.dll', 'CreateBitmap', [
			c.mem.readU32(p + 4),
			c.mem.readU32(p + 8),
			c.mem.readU16(p + 16),
			c.mem.readU16(p + 18),
			c.mem.readU32(p + 20),
		])
	);
});
def(G32, 'CreateDiscardableBitmap', 3, async (c) =>
	c.ret(await c.callHle('gdi32.dll', 'CreateCompatibleBitmap', [c.arg(0), c.arg(1), c.arg(2)]))
);
def(G32, 'CreateDIBPatternBrush', 2, async (c) => {
	const p = await c.callHle('kernel32.dll', 'GlobalLock', [c.arg(0)]);
	if (p === 0) return c.fail(ERROR_INVALID_HANDLE);
	c.ret(await c.callHle('gdi32.dll', 'CreateDIBPatternBrushPt', [p, c.arg(1)]));
});
def(G32, ['ResetDCA', 'ResetDCW'], 2, (c) => c.ret(c.arg(0)));
// no driver escapes are supported here
def(G32, 'ExtEscape', 6, (c) => c.ret(0));
def(G32, 'SetMiterLimit', 3, (c) => {
	if (c.arg(2) !== 0) c.mem.writeF32(c.arg(2), 10);
	c.ok();
});
def(G32, 'GetMiterLimit', 2, (c) => {
	if (c.arg(1) !== 0) c.mem.writeF32(c.arg(1), 10);
	c.ok();
});
def(G32, 'GetDeviceGammaRamp', 2, (c) => {
	const p = c.arg(1);
	if (p === 0) return c.ret(0);
	for (let ch = 0; ch < 3; ch++) for (let i = 0; i < 256; i++) c.mem.writeU16(p + (ch * 256 + i) * 2, i * 257);
	c.ok();
});
def(G32, 'SetDeviceGammaRamp', 2, (c) => c.ok());
def(G32, 'SetColorAdjustment', 2, (c) => c.ok());
def(G32, 'GetColorAdjustment', 2, (c) => {
	const p = c.arg(1);
	if (p === 0) return c.ret(0);
	c.mem.zero(p, 24);
	c.mem.writeU16(p, 24);
	c.mem.writeU16(p + 6, 0); // ILLUMINANT_DEVICE_DEFAULT
	c.mem.writeU16(p + 8, 10000);
	c.mem.writeU16(p + 10, 10000);
	c.mem.writeU16(p + 12, 10000);
	c.mem.writeU16(p + 16, 10000);
	c.ok();
});
// ICM_OFF 1, ICM_ON 2, ICM_QUERY 3
def(G32, 'SetICMMode', 2, (c) => c.ret(1));
def(G32, aw('GetICMProfile'), 3, (c) => {
	const path = 'C:\\Windows\\System32\\spool\\drivers\\color\\sRGB Color Space Profile.icm';
	const pcb = c.arg(1);
	if (pcb === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const have = c.mem.readU32(pcb);
	c.mem.writeU32(pcb, path.length + 1);
	if (c.arg(2) === 0 || have <= path.length) return c.fail(122);
	c.putStr(c.arg(2), path, have);
	c.ok();
});
def(G32, aw('CreateColorSpace'), 1, (c) => c.ret(0x6a50_0001));
def(G32, 'DeleteColorSpace', 1, (c) => c.ok());
def(G32, 'SetColorSpace', 2, (c) => c.ret(c.arg(1)));
def(G32, 'GetColorSpace', 1, (c) => c.ret(0x6a50_0001));
def(G32, 'SetMagicColors', 3, (c) => c.ok());
defConst(G32, 'GdiGetBatchLimit', 0, 20);
def(G32, 'GdiComment', 3, (c) => c.ok());
// DCB_RESET: no bounds accumulation
def(G32, 'SetBoundsRect', 3, (c) => c.ret(1));
def(G32, 'GetBoundsRect', 3, (c) => {
	if (c.arg(1) !== 0) c.mem.zero(c.arg(1), 16);
	c.ret(1);
});

// stock pens and solid brushes in the order EnumObjects reports them for a display DC
const ENUM_COLORS = [
	0x000000, 0xffffff, 0x800000, 0x008000, 0x000080, 0x808000, 0x800080, 0x008080, 0xc0c0c0, 0x808080, 0xff0000,
	0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff,
];
def(G32, 'EnumObjects', 4, async (c) => {
	const [, type, proc, lp] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (proc === 0 || (type !== 1 && type !== 2)) return c.ret(0);
	const obj = c.scratch(16);
	let last = 1;
	for (const rgb of ENUM_COLORS) {
		const cr = ((rgb & 0xff) << 16) | (rgb & 0xff00) | (rgb >> 16);
		c.mem.zero(obj, 16);
		if (type === 1) {
			c.mem.writeU32(obj, 0); // PS_SOLID, width 1
			c.mem.writeU32(obj + 4, 1);
			c.mem.writeU32(obj + 12, cr);
		} else {
			c.mem.writeU32(obj, 0); // BS_SOLID
			c.mem.writeU32(obj + 4, cr);
		}
		last = await c.callGuest(proc, [obj, lp]);
		if (last === 0) break;
	}
	c.mem.heapFree(obj);
	c.ret(last);
});
