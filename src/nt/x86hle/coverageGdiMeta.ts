// gdi32 metafile (WMF and EMF) and path exports, plus a few gdi32 leftovers
// (PlgBlt, CreatePolyPolygonRgn, GetCharacterPlacementW, ScriptString*).
//
// Drawing calls on a DC (MoveToEx, LineTo, Rectangle, TextOut, BitBlt ...)
// belong to the shared GDI engine in win32Hle.ts and cannot be shadowed here.
// A metafile DC is therefore a real memory DC with a 32bpp bitmap selected:
// the engine draws into it, and CloseMetaFile / CloseEnhMetaFile turn the
// touched pixels (the bitmap starts filled with a key color, RGB(1, 253, 2))
// into raster records (a mask with SRCAND and the image with SRCPAINT, or one
// SRCCOPY when the area is fully covered). A drawing in exactly the key color
// is lost.
// Vector records come only from what this pack sees directly: metafiles
// played into a metafile DC (PlayMetaFile, PlayEnhMetaFile) are copied as
// vector records. The bits are always a well-formed header, records and EOF.
//
// Playback (PlayMetaFile, PlayEnhMetaFile, the Enum and Record variants)
// parses the records and issues the matching gdi32 calls through callHle,
// with the metafile's own window and viewport mapping applied here because
// the engine keeps only origins. The engine does not keep the DC's viewport
// extent (SetViewportExtEx), so a WMF that sets a window extent without a
// viewport extent of its own plays at 1:1.
//
// Paths: the engine has no path state, and segments drawn through the shared
// MoveToEx / LineTo / PolyBezierTo / Rectangle handlers inside a BeginPath
// bracket are drawn at once and not captured. The bracket state here holds
// the segments of the calls this pack owns (ArcTo, CloseFigure, figures from
// WidenPath); StrokePath, FillPath, PathToRegion, SelectClipPath, GetPath and
// WidenPath work on those. SelectClipPath with no captured segment leaves the
// clip unchanged instead of clipping everything away.

import { CoverageCall, def, defConst } from './apiCoverageCore';

const G32 = 'gdi32.dll';
const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_DATA = 13;
const ERROR_CAN_NOT_COMPLETE = 1003;
const SRCCOPY = 0x00cc_0020;
const SRCAND = 0x0088_00c6;
const SRCPAINT = 0x00ee_0086;
const GDI_ERROR = 0xffff_ffff;

// pixels per millimetre of the reference device (96 DPI) for WMF mapping modes
const WMF_DEV_PER_MM = 96 / 25.4;

// ---------------------------------------------------------------------------
// little-endian byte helpers

class ByteWriter {
	private buf = new Uint8Array(256);
	len = 0;
	private grow(n: number): void {
		if (this.len + n <= this.buf.length) return;
		let cap = this.buf.length * 2;
		while (cap < this.len + n) cap *= 2;
		const nb = new Uint8Array(cap);
		nb.set(this.buf.subarray(0, this.len));
		this.buf = nb;
	}
	u8(v: number): void {
		this.grow(1);
		this.buf[this.len++] = v & 0xff;
	}
	u16(v: number): void {
		this.grow(2);
		this.buf[this.len++] = v & 0xff;
		this.buf[this.len++] = (v >>> 8) & 0xff;
	}
	u32(v: number): void {
		this.grow(4);
		for (let i = 0; i < 4; i++) this.buf[this.len++] = (v >>> (i * 8)) & 0xff;
	}
	f32(v: number): void {
		const b = new Uint8Array(new Float32Array([v]).buffer);
		this.bytes(b);
	}
	bytes(b: Uint8Array): void {
		this.grow(b.length);
		this.buf.set(b, this.len);
		this.len += b.length;
	}
	pad(align: number): void {
		while (this.len % align) this.u8(0);
	}
	setU32(off: number, v: number): void {
		for (let i = 0; i < 4; i++) this.buf[off + i] = (v >>> (i * 8)) & 0xff;
	}
	setU16(off: number, v: number): void {
		this.buf[off] = v & 0xff;
		this.buf[off + 1] = (v >>> 8) & 0xff;
	}
	result(): Uint8Array {
		return this.buf.slice(0, this.len);
	}
}

const dv = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
const s16 = (v: number): number => (v << 16) >> 16;
const clamp16 = (v: number): number => Math.max(-32768, Math.min(32767, Math.round(v)));

// size of a packed DIB header (BITMAPINFOHEADER or BITMAPCOREHEADER plus color table)
function dibHeaderSize(b: Uint8Array, off: number, usage: number): number {
	if (off + 4 > b.length) return 0;
	const v = dv(b);
	const biSize = v.getUint32(off, true);
	if (biSize === 12) {
		const bpp = v.getUint16(off + 10, true);
		return 12 + (bpp <= 8 ? (1 << bpp) * 3 : 0);
	}
	if (off + 40 > b.length) return 0;
	const bpp = v.getUint16(off + 14, true);
	const comp = v.getUint32(off + 16, true);
	const clrUsed = v.getUint32(off + 32, true);
	let colors = bpp <= 8 ? clrUsed || 1 << bpp : clrUsed;
	const entry = usage === 1 ? 2 : 4; // DIB_PAL_COLORS: WORD indices
	let extra = 0;
	if (biSize === 40 && comp === 3) extra = 12; // BI_BITFIELDS masks follow the header
	if (bpp > 8 && comp === 3) colors = 0;
	return biSize + extra + colors * entry;
}

function dibImageSize(b: Uint8Array, off: number): number {
	const v = dv(b);
	const biSize = v.getUint32(off, true);
	const w = biSize === 12 ? v.getUint16(off + 4, true) : Math.abs(v.getInt32(off + 4, true));
	const h = biSize === 12 ? v.getUint16(off + 6, true) : Math.abs(v.getInt32(off + 8, true));
	const bpp = biSize === 12 ? v.getUint16(off + 10, true) : v.getUint16(off + 14, true);
	const sizeImage = biSize >= 40 ? v.getUint32(off + 20, true) : 0;
	const comp = biSize >= 40 ? v.getUint32(off + 16, true) : 0;
	if (sizeImage && (comp === 1 || comp === 2)) return sizeImage; // RLE
	return (((w * bpp + 31) >>> 5) << 2) * h;
}

// ---------------------------------------------------------------------------
// mapping: logical -> world transform (EMF) -> window/viewport -> outer

// millimetres per logical unit of the fixed mapping modes MM_LOMETRIC .. MM_TWIPS
const FIXED_MM: Record<number, number> = { 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 };

class Xform {
	mapMode = 1;
	wox = 0;
	woy = 0;
	wex = 1;
	wey = 1;
	vox = 0;
	voy = 0;
	vex = 1;
	vey = 1;
	world: number[] = [1, 0, 0, 1, 0, 0];
	// final = page * (sx, sy) + (dx, dy): maps the reference device onto the target
	outer: number[] = [1, 1, 0, 0];
	devX: number;
	devY: number;
	// a WMF window extent with no viewport extent of its own plays at 1:1 (the
	// engine drops the viewport extent the caller set on the DC)
	wmf: boolean;
	viewportSet = false;

	constructor(devPerMmX: number, devPerMmY: number, wmf: boolean) {
		this.devX = devPerMmX;
		this.devY = devPerMmY;
		this.wmf = wmf;
	}

	clone(): Xform {
		const x = new Xform(this.devX, this.devY, this.wmf);
		Object.assign(x, this);
		x.world = [...this.world];
		x.outer = [...this.outer];
		return x;
	}

	setMapMode(m: number): void {
		this.mapMode = m;
		const mm = FIXED_MM[m];
		if (m === 1) {
			this.wex = this.wey = this.vex = this.vey = 1;
		} else if (mm !== undefined) {
			this.wex = this.wey = 1;
			this.vex = mm * this.devX;
			this.vey = -mm * this.devY;
		} else if (m === 7) {
			// MM_ISOTROPIC starts from the MM_LOMETRIC extents
			this.wex = this.wey = 1;
			this.vex = 0.1 * this.devX;
			this.vey = -0.1 * this.devY;
		}
	}

	private scalable(): boolean {
		return this.mapMode === 7 || this.mapMode === 8;
	}

	setWindowExt(x: number, y: number): void {
		if (!this.scalable() || x === 0 || y === 0) return;
		this.wex = x;
		this.wey = y;
		this.iso();
	}

	setViewportExt(x: number, y: number): void {
		if (!this.scalable() || x === 0 || y === 0) return;
		this.vex = x;
		this.vey = y;
		this.viewportSet = true;
		this.iso();
	}

	private iso(): void {
		if (this.mapMode !== 7) return;
		const kx = Math.abs(this.vex / this.wex);
		const ky = Math.abs(this.vey / this.wey);
		const k = Math.min(kx, ky);
		this.vex = Math.sign(this.vex) * k * Math.abs(this.wex);
		this.vey = Math.sign(this.vey) * k * Math.abs(this.wey);
	}

	private pageScale(): [number, number] {
		if (this.wmf && this.scalable() && !this.viewportSet) return [1, 1];
		return [this.vex / this.wex, this.vey / this.wey];
	}

	ptF(x: number, y: number): [number, number] {
		const w = this.world;
		const wx = x * w[0] + y * w[2] + w[4];
		const wy = x * w[1] + y * w[3] + w[5];
		const [kx, ky] = this.pageScale();
		const px = (wx - this.wox) * kx + this.vox;
		const py = (wy - this.woy) * ky + this.voy;
		return [px * this.outer[0] + this.outer[2], py * this.outer[1] + this.outer[3]];
	}

	pt(x: number, y: number): [number, number] {
		const [a, b] = this.ptF(x, y);
		return [Math.round(a), Math.round(b)];
	}

	// signed scale of a logical length along x and y
	kx(): number {
		const w = this.world;
		return Math.hypot(w[0], w[1]) * this.pageScale()[0] * this.outer[0];
	}

	ky(): number {
		const w = this.world;
		return Math.hypot(w[2], w[3]) * this.pageScale()[1] * this.outer[1];
	}
}

// ---------------------------------------------------------------------------
// drawing targets: the DC (Player) or a metafile being written (WmfWriter,
// EmfWriter). Coordinates reaching a canvas are already mapped.

interface LogFont {
	height: number;
	width: number;
	escapement: number;
	orientation: number;
	weight: number;
	italic: number;
	underline: number;
	strikeOut: number;
	charSet: number;
	outPrecision: number;
	clipPrecision: number;
	quality: number;
	pitchAndFamily: number;
	face: string;
}

interface Dib {
	bytes: Uint8Array; // BITMAPINFO followed by the bits
	headerSize: number;
	usage: number;
}

type AttrKind =
	| 'bkColor'
	| 'bkMode'
	| 'textColor'
	| 'rop2'
	| 'polyFill'
	| 'stretchMode'
	| 'textAlign'
	| 'charExtra'
	| 'mapperFlags'
	| 'arcDir';

type ObjKind = 'pen' | 'brush' | 'font' | 'palette' | 'region' | 'null';

interface Canvas {
	attr(kind: AttrKind, v: number): Promise<void>;
	moveTo(x: number, y: number): Promise<void>;
	lineTo(x: number, y: number): Promise<void>;
	shape(kind: 'rect' | 'ellipse', l: number, t: number, r: number, b: number): Promise<void>;
	roundRect(l: number, t: number, r: number, b: number, w: number, h: number): Promise<void>;
	arc(kind: 'arc' | 'pie' | 'chord', box: number[], xs: number, ys: number, xe: number, ye: number): Promise<void>;
	poly(closed: boolean, pts: number[]): Promise<void>;
	polyPoly(closed: boolean, polys: number[][]): Promise<void>;
	text(x: number, y: number, s: string, options: number, rect: number[] | null, dx: number[] | null): Promise<void>;
	patBlt(x: number, y: number, w: number, h: number, rop: number): Promise<void>;
	dib(d: number[], s: number[], dib: Dib, rop: number): Promise<void>;
	setPixel(x: number, y: number, color: number): Promise<void>;
	floodFill(x: number, y: number, color: number, mode: number): Promise<void>;
	createPen(style: number, width: number, color: number): Promise<number>;
	createBrush(style: number, color: number, hatch: number): Promise<number>;
	createDibBrush(dib: Dib): Promise<number>;
	createFont(lf: LogFont): Promise<number>;
	createPalette(entries: number[]): Promise<number>;
	createRegion(rects: number[]): Promise<number>;
	createNull(): Promise<number>;
	select(obj: number, kind: ObjKind): Promise<void>;
	selectStock(index: number): Promise<void>;
	del(obj: number, kind: ObjKind): Promise<void>;
	selectPalette(obj: number): Promise<void>;
	realizePalette(): Promise<void>;
	saveDc(): Promise<void>;
	restoreDc(n: number): Promise<void>;
	clip(kind: 'intersect' | 'exclude', l: number, t: number, r: number, b: number): Promise<void>;
	selectClipRgn(rgn: number, mode: number): Promise<void>;
	rgnOp(kind: 'fill' | 'frame' | 'invert' | 'paint', rgn: number, brush: number, w: number, h: number): Promise<void>;
}

const norm = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a]);

// writes a flat point list as POINT[] into a scratch buffer
function putPoints(c: CoverageCall, pts: number[]): number {
	const p = c.scratch(pts.length * 4);
	for (let i = 0; i < pts.length; i++) c.mem.writeU32(p + i * 4, pts[i] >>> 0);
	return p;
}

function putBytes(c: CoverageCall, b: Uint8Array): number {
	const p = c.scratch(b.length);
	c.mem.writeBytes(p, b);
	return p;
}

function rgnDataBytes(rects: number[]): Uint8Array {
	const w = new ByteWriter();
	const n = rects.length / 4;
	let [l, t, r, b] = [0, 0, 0, 0];
	for (let i = 0; i < n; i++) {
		const [rl, rt, rr, rb] = rects.slice(i * 4, i * 4 + 4);
		if (i === 0) [l, t, r, b] = [rl, rt, rr, rb];
		else [l, t, r, b] = [Math.min(l, rl), Math.min(t, rt), Math.max(r, rr), Math.max(b, rb)];
	}
	w.u32(32);
	w.u32(1); // RDH_RECTANGLES
	w.u32(n);
	w.u32(n * 16);
	[l, t, r, b].forEach((v) => w.u32(v));
	for (const v of rects) w.u32(v);
	return w.result();
}

function logFontWBytes(lf: LogFont): Uint8Array {
	const w = new ByteWriter();
	[lf.height, lf.width, lf.escapement, lf.orientation, lf.weight].forEach((v) => w.u32(v));
	[
		lf.italic,
		lf.underline,
		lf.strikeOut,
		lf.charSet,
		lf.outPrecision,
		lf.clipPrecision,
		lf.quality,
		lf.pitchAndFamily,
	].forEach((v) => w.u8(v));
	for (let i = 0; i < 32; i++) w.u16(i < lf.face.length && i < 31 ? lf.face.charCodeAt(i) : 0);
	return w.result();
}

// draws on a real DC through the engine
class Player implements Canvas {
	readonly c: CoverageCall;
	readonly hdc: number;
	private readonly created = new Set<number>();
	private savedLevel = 0;

	constructor(c: CoverageCall, hdc: number) {
		this.c = c;
		this.hdc = hdc;
	}

	private call(fn: string, args: number[]): Promise<number> {
		return this.c.callHle(G32, fn, args);
	}

	// playback runs between SaveDC and RestoreDC, and objects the records
	// created are deleted at the end, as Windows does
	async begin(): Promise<void> {
		this.savedLevel = await this.call('SaveDC', [this.hdc]);
	}

	async end(): Promise<void> {
		if (this.savedLevel > 0) await this.call('RestoreDC', [this.hdc, this.savedLevel]);
		for (const h of this.created) await this.call('DeleteObject', [h]);
		this.created.clear();
	}

	async attr(kind: AttrKind, v: number): Promise<void> {
		const fn = {
			bkColor: 'SetBkColor',
			bkMode: 'SetBkMode',
			textColor: 'SetTextColor',
			rop2: 'SetROP2',
			polyFill: 'SetPolyFillMode',
			stretchMode: 'SetStretchBltMode',
			textAlign: 'SetTextAlign',
			charExtra: 'SetTextCharacterExtra',
			mapperFlags: 'SetMapperFlags',
			arcDir: 'SetArcDirection',
		}[kind];
		await this.call(fn, [this.hdc, v]);
	}

	async moveTo(x: number, y: number): Promise<void> {
		await this.call('MoveToEx', [this.hdc, x, y, 0]);
	}

	async lineTo(x: number, y: number): Promise<void> {
		await this.call('LineTo', [this.hdc, x, y]);
	}

	async shape(kind: 'rect' | 'ellipse', l: number, t: number, r: number, b: number): Promise<void> {
		const [x0, x1] = norm(l, r);
		const [y0, y1] = norm(t, b);
		await this.call(kind === 'rect' ? 'Rectangle' : 'Ellipse', [this.hdc, x0, y0, x1, y1]);
	}

	async roundRect(l: number, t: number, r: number, b: number, w: number, h: number): Promise<void> {
		const [x0, x1] = norm(l, r);
		const [y0, y1] = norm(t, b);
		await this.call('RoundRect', [this.hdc, x0, y0, x1, y1, Math.abs(w), Math.abs(h)]);
	}

	async arc(
		kind: 'arc' | 'pie' | 'chord',
		box: number[],
		xs: number,
		ys: number,
		xe: number,
		ye: number
	): Promise<void> {
		const flipX = box[0] > box[2];
		const flipY = box[1] > box[3];
		const [x0, x1] = norm(box[0], box[2]);
		const [y0, y1] = norm(box[1], box[3]);
		// a mirrored mapping reverses the sweep: swap the radial points
		if (flipX !== flipY) [xs, ys, xe, ye] = [xe, ye, xs, ys];
		const fn = kind === 'arc' ? 'Arc' : kind === 'pie' ? 'Pie' : 'Chord';
		await this.call(fn, [this.hdc, x0, y0, x1, y1, xs, ys, xe, ye]);
	}

	async poly(closed: boolean, pts: number[]): Promise<void> {
		if (pts.length < 4) return;
		const p = putPoints(this.c, pts);
		await this.call(closed ? 'Polygon' : 'Polyline', [this.hdc, p, pts.length / 2]);
		this.c.mem.heapFree(p);
	}

	async polyPoly(closed: boolean, polys: number[][]): Promise<void> {
		const flat = polys.flat();
		if (flat.length < 4) return;
		const p = putPoints(this.c, flat);
		const counts = putPoints(
			this.c,
			polys.map((q) => q.length / 2)
		);
		await this.call(closed ? 'PolyPolygon' : 'PolyPolyline', [this.hdc, p, counts, polys.length]);
		this.c.mem.heapFree(p);
		this.c.mem.heapFree(counts);
	}

	async text(
		x: number,
		y: number,
		s: string,
		options: number,
		rect: number[] | null,
		dx: number[] | null
	): Promise<void> {
		const str = this.c.scratch((s.length + 1) * 2);
		this.c.mem.writeWString(str, s, s.length + 1);
		const rc = rect ? putPoints(this.c, rect) : 0;
		const pdx = dx && dx.length >= s.length ? putPoints(this.c, dx.slice(0, s.length)) : 0;
		await this.call('ExtTextOutW', [this.hdc, x, y, options & ~0x2000, rc, str, s.length, pdx]);
		this.c.mem.heapFree(str);
		if (rc) this.c.mem.heapFree(rc);
		if (pdx) this.c.mem.heapFree(pdx);
	}

	async patBlt(x: number, y: number, w: number, h: number, rop: number): Promise<void> {
		await this.call('PatBlt', [this.hdc, x, y, w, h, rop]);
	}

	async dib(d: number[], s: number[], dib: Dib, rop: number): Promise<void> {
		const p = putBytes(this.c, dib.bytes);
		await this.call('StretchDIBits', [
			this.hdc,
			d[0],
			d[1],
			d[2],
			d[3],
			s[0],
			s[1],
			s[2],
			s[3],
			p + dib.headerSize,
			p,
			dib.usage,
			rop,
		]);
		this.c.mem.heapFree(p);
	}

	async setPixel(x: number, y: number, color: number): Promise<void> {
		await this.call('SetPixel', [this.hdc, x, y, color]);
	}

	async floodFill(x: number, y: number, color: number, mode: number): Promise<void> {
		await this.call('ExtFloodFill', [this.hdc, x, y, color, mode]);
	}

	private keep(h: number): number {
		if (h !== 0) this.created.add(h);
		return h;
	}

	async createPen(style: number, width: number, color: number): Promise<number> {
		return this.keep(await this.call('CreatePen', [style, width, color]));
	}

	async createBrush(style: number, color: number, hatch: number): Promise<number> {
		const lb = putPoints(this.c, [style, color, hatch]);
		const h = await this.call('CreateBrushIndirect', [lb]);
		this.c.mem.heapFree(lb);
		return this.keep(h);
	}

	async createDibBrush(dib: Dib): Promise<number> {
		const p = putBytes(this.c, dib.bytes);
		const h = await this.call('CreateDIBPatternBrushPt', [p, dib.usage]);
		this.c.mem.heapFree(p);
		return this.keep(h);
	}

	async createFont(lf: LogFont): Promise<number> {
		const p = putBytes(this.c, logFontWBytes(lf));
		const h = await this.call('CreateFontIndirectW', [p]);
		this.c.mem.heapFree(p);
		return this.keep(h);
	}

	async createPalette(entries: number[]): Promise<number> {
		const p = this.c.scratch(4 + entries.length * 4);
		this.c.mem.writeU16(p, 0x300);
		this.c.mem.writeU16(p + 2, entries.length);
		entries.forEach((e, i) => this.c.mem.writeU32(p + 4 + i * 4, e >>> 0));
		const h = await this.call('CreatePalette', [p]);
		this.c.mem.heapFree(p);
		return this.keep(h);
	}

	async createRegion(rects: number[]): Promise<number> {
		const b = rgnDataBytes(rects);
		const p = putBytes(this.c, b);
		const h = await this.call('ExtCreateRegion', [0, b.length, p]);
		this.c.mem.heapFree(p);
		return this.keep(h);
	}

	async createNull(): Promise<number> {
		return 0;
	}

	async select(obj: number, kind: ObjKind): Promise<void> {
		if (obj === 0 || kind === 'null') return;
		if (kind === 'region') await this.call('SelectClipRgn', [this.hdc, obj]);
		else if (kind === 'palette') await this.call('SelectPalette', [this.hdc, obj, 0]);
		else await this.call('SelectObject', [this.hdc, obj]);
	}

	async selectStock(index: number): Promise<void> {
		const h = await this.call('GetStockObject', [index]);
		if (h !== 0) await this.call('SelectObject', [this.hdc, h]);
	}

	async del(obj: number): Promise<void> {
		if (obj === 0) return;
		this.created.delete(obj);
		await this.call('DeleteObject', [obj]);
	}

	async selectPalette(obj: number): Promise<void> {
		if (obj !== 0) await this.call('SelectPalette', [this.hdc, obj, 0]);
	}

	async realizePalette(): Promise<void> {
		await this.call('RealizePalette', [this.hdc]);
	}

	async saveDc(): Promise<void> {
		await this.call('SaveDC', [this.hdc]);
	}

	async restoreDc(n: number): Promise<void> {
		await this.call('RestoreDC', [this.hdc, n]);
	}

	async clip(kind: 'intersect' | 'exclude', l: number, t: number, r: number, b: number): Promise<void> {
		const [x0, x1] = norm(l, r);
		const [y0, y1] = norm(t, b);
		await this.call(kind === 'intersect' ? 'IntersectClipRect' : 'ExcludeClipRect', [this.hdc, x0, y0, x1, y1]);
	}

	async selectClipRgn(rgn: number, mode: number): Promise<void> {
		await this.call('ExtSelectClipRgn', [this.hdc, rgn, mode]);
	}

	async rgnOp(
		kind: 'fill' | 'frame' | 'invert' | 'paint',
		rgn: number,
		brush: number,
		w: number,
		h: number
	): Promise<void> {
		if (rgn === 0) return;
		if (kind === 'fill') await this.call('FillRgn', [this.hdc, rgn, brush]);
		else if (kind === 'frame') await this.call('FrameRgn', [this.hdc, rgn, brush, w, h]);
		else if (kind === 'invert') await this.call('InvertRgn', [this.hdc, rgn]);
		else await this.call('PaintRgn', [this.hdc, rgn]);
	}
}

// stock objects as WMF creates (a WMF has no stock object selection)
const STOCK_BRUSH: Record<number, [number, number]> = {
	0: [0, 0xffffff],
	1: [0, 0xc0c0c0],
	2: [0, 0x808080],
	3: [0, 0x404040],
	4: [0, 0],
	5: [1, 0],
	18: [0, 0xffffff],
};
const STOCK_PEN: Record<number, [number, number]> = { 6: [0, 0xffffff], 7: [0, 0], 8: [5, 0], 19: [0, 0] };
const STOCK_FONT: Record<number, string> = {
	10: 'Terminal',
	11: 'Courier',
	12: 'MS Sans Serif',
	13: 'System',
	14: 'System',
	16: 'Fixedsys',
	17: 'MS Shell Dlg',
};

const defaultFont = (face: string): LogFont => ({
	height: 0,
	width: 0,
	escapement: 0,
	orientation: 0,
	weight: 400,
	italic: 0,
	underline: 0,
	strikeOut: 0,
	charSet: 0,
	outPrecision: 0,
	clipPrecision: 0,
	quality: 0,
	pitchAndFamily: 0,
	face,
});

const ansiBytes = (s: string): number[] => [...s].map((ch) => (ch.charCodeAt(0) < 256 ? ch.charCodeAt(0) : 0x3f));

// writes WMF records; object ids are WMF object table slots
class WmfWriter implements Canvas {
	private body = new ByteWriter();
	private slots: boolean[] = [];
	private stock = new Map<number, number>();
	maxRecord = 3;

	record(fn: number, words: number[], extra?: Uint8Array | number[]): void {
		const ex = extra ? (extra instanceof Uint8Array ? extra : Uint8Array.from(extra)) : new Uint8Array(0);
		const size = 3 + words.length + ((ex.length + 1) >> 1);
		this.maxRecord = Math.max(this.maxRecord, size);
		this.body.u32(size);
		this.body.u16(fn);
		for (const w of words) this.body.u16(w & 0xffff);
		this.body.bytes(ex);
		if (ex.length & 1) this.body.u8(0);
	}

	private alloc(): number {
		let i = this.slots.indexOf(false);
		if (i < 0) i = this.slots.length;
		this.slots[i] = true;
		return i;
	}

	get objects(): number {
		return this.slots.length;
	}

	get empty(): boolean {
		return this.body.len === 0;
	}

	// METAHEADER (mtType 1 memory, 2 disk), the records, META_EOF
	bits(mtType = 1): Uint8Array {
		const w = new ByteWriter();
		const words = 9 + this.body.len / 2 + 3;
		w.u16(mtType);
		w.u16(9);
		w.u16(0x300);
		w.u32(words);
		w.u16(this.slots.length);
		w.u32(this.maxRecord);
		w.u16(0);
		w.bytes(this.body.result());
		w.u32(3);
		w.u16(0);
		return w.result();
	}

	async attr(kind: AttrKind, v: number): Promise<void> {
		const lo = v & 0xffff;
		const hi = (v >>> 16) & 0xffff;
		if (kind === 'bkColor') this.record(0x0201, [lo, hi]);
		else if (kind === 'bkMode') this.record(0x0102, [lo]);
		else if (kind === 'textColor') this.record(0x0209, [lo, hi]);
		else if (kind === 'rop2') this.record(0x0104, [lo]);
		else if (kind === 'polyFill') this.record(0x0106, [lo]);
		else if (kind === 'stretchMode') this.record(0x0107, [lo]);
		else if (kind === 'textAlign') this.record(0x012e, [lo, hi]);
		else if (kind === 'charExtra') this.record(0x0108, [lo]);
		else if (kind === 'mapperFlags') this.record(0x0231, [lo, hi]);
	}

	async moveTo(x: number, y: number): Promise<void> {
		this.record(0x0214, [y, x]);
	}

	async lineTo(x: number, y: number): Promise<void> {
		this.record(0x0213, [y, x]);
	}

	async shape(kind: 'rect' | 'ellipse', l: number, t: number, r: number, b: number): Promise<void> {
		this.record(kind === 'rect' ? 0x041b : 0x0418, [b, r, t, l]);
	}

	async roundRect(l: number, t: number, r: number, b: number, w: number, h: number): Promise<void> {
		this.record(0x061c, [h, w, b, r, t, l]);
	}

	async arc(
		kind: 'arc' | 'pie' | 'chord',
		box: number[],
		xs: number,
		ys: number,
		xe: number,
		ye: number
	): Promise<void> {
		const fn = kind === 'arc' ? 0x0817 : kind === 'pie' ? 0x081a : 0x0830;
		this.record(fn, [ye, xe, ys, xs, box[3], box[2], box[1], box[0]]);
	}

	async poly(closed: boolean, pts: number[]): Promise<void> {
		if (pts.length < 4) return;
		this.record(closed ? 0x0324 : 0x0325, [pts.length / 2, ...pts.map(clamp16)]);
	}

	async polyPoly(closed: boolean, polys: number[][]): Promise<void> {
		if (!closed) {
			for (const p of polys) await this.poly(false, p);
			return;
		}
		this.record(0x0538, [polys.length, ...polys.map((p) => p.length / 2), ...polys.flat().map(clamp16)]);
	}

	async text(
		x: number,
		y: number,
		s: string,
		options: number,
		rect: number[] | null,
		dx: number[] | null
	): Promise<void> {
		const opts = options & 0x0006 & (rect ? 0xffff : 0);
		const words = [y, x, s.length, opts];
		if (opts) words.push(...rect!.map(clamp16));
		const str = ansiBytes(s);
		if (str.length & 1) str.push(0);
		const tail = [...str];
		if (dx && dx.length >= s.length)
			for (let i = 0; i < s.length; i++) tail.push(dx[i] & 0xff, (dx[i] >> 8) & 0xff);
		this.record(0x0a32, words, tail);
	}

	async patBlt(x: number, y: number, w: number, h: number, rop: number): Promise<void> {
		this.record(0x061d, [rop & 0xffff, rop >>> 16, h, w, y, x]);
	}

	async dib(d: number[], s: number[], dib: Dib, rop: number): Promise<void> {
		this.record(
			0x0f43,
			[rop & 0xffff, rop >>> 16, dib.usage, s[3], s[2], s[1], s[0], d[3], d[2], d[1], d[0]],
			dib.bytes
		);
	}

	async setPixel(x: number, y: number, color: number): Promise<void> {
		this.record(0x041f, [color & 0xffff, color >>> 16, y, x]);
	}

	async floodFill(x: number, y: number, color: number, mode: number): Promise<void> {
		this.record(0x0548, [mode, color & 0xffff, color >>> 16, y, x]);
	}

	async createPen(style: number, width: number, color: number): Promise<number> {
		this.record(0x02fa, [style, clamp16(width), 0, color & 0xffff, color >>> 16]);
		return this.alloc();
	}

	async createBrush(style: number, color: number, hatch: number): Promise<number> {
		this.record(0x02fc, [style, color & 0xffff, color >>> 16, hatch]);
		return this.alloc();
	}

	async createDibBrush(dib: Dib): Promise<number> {
		this.record(0x0142, [5, dib.usage], dib.bytes);
		return this.alloc();
	}

	async createFont(lf: LogFont): Promise<number> {
		const face = ansiBytes(lf.face.slice(0, 31));
		while (face.length < 32) face.push(0);
		this.record(0x02fb, [lf.height, lf.width, lf.escapement, lf.orientation, lf.weight].map(clamp16), [
			lf.italic,
			lf.underline,
			lf.strikeOut,
			lf.charSet,
			lf.outPrecision,
			lf.clipPrecision,
			lf.quality,
			lf.pitchAndFamily,
			...face,
		]);
		return this.alloc();
	}

	async createPalette(entries: number[]): Promise<number> {
		this.record(0x00f7, [0x300, entries.length, ...entries.flatMap((e) => [e & 0xffff, e >>> 16])]);
		return this.alloc();
	}

	async createRegion(): Promise<number> {
		return this.createNull();
	}

	// keeps an object table slot where the WMF cannot express the object
	async createNull(): Promise<number> {
		return this.createBrush(1, 0, 0);
	}

	async select(obj: number): Promise<void> {
		this.record(0x012d, [obj]);
	}

	async selectStock(index: number): Promise<void> {
		let slot = this.stock.get(index);
		if (slot === undefined) {
			if (STOCK_BRUSH[index]) slot = await this.createBrush(STOCK_BRUSH[index][0], STOCK_BRUSH[index][1], 0);
			else if (STOCK_PEN[index]) slot = await this.createPen(STOCK_PEN[index][0], 0, STOCK_PEN[index][1]);
			else if (STOCK_FONT[index]) slot = await this.createFont(defaultFont(STOCK_FONT[index]));
			else return;
			this.stock.set(index, slot);
		}
		await this.select(slot);
	}

	async del(obj: number): Promise<void> {
		this.record(0x01f0, [obj]);
		this.slots[obj] = false;
	}

	async selectPalette(obj: number): Promise<void> {
		this.record(0x0234, [obj]);
	}

	async realizePalette(): Promise<void> {
		this.record(0x0035, []);
	}

	async saveDc(): Promise<void> {
		this.record(0x001e, []);
	}

	async restoreDc(n: number): Promise<void> {
		this.record(0x0127, [n]);
	}

	async clip(kind: 'intersect' | 'exclude', l: number, t: number, r: number, b: number): Promise<void> {
		this.record(kind === 'intersect' ? 0x0416 : 0x0415, [b, r, t, l]);
	}

	async selectClipRgn(rgn: number): Promise<void> {
		if (rgn === 0) this.record(0x012c, [0]);
	}

	async rgnOp(): Promise<void> {}
}

// writes EMF records; object ids are EMF handle table indices (0 is the metafile)
class EmfWriter implements Canvas {
	private body = new ByteWriter();
	private handles: boolean[] = [true];
	records = 0;
	private bl = Infinity;
	private bt = Infinity;
	private br = -Infinity;
	private bb = -Infinity;

	private rec(type: number, fill: (w: ByteWriter) => void): void {
		const start = this.body.len;
		this.body.u32(type);
		this.body.u32(0);
		fill(this.body);
		this.body.pad(4);
		this.body.setU32(start + 4, this.body.len - start);
		this.records++;
	}

	private incl(...pts: number[]): void {
		for (let i = 0; i + 1 < pts.length; i += 2) {
			this.bl = Math.min(this.bl, pts[i]);
			this.br = Math.max(this.br, pts[i]);
			this.bt = Math.min(this.bt, pts[i + 1]);
			this.bb = Math.max(this.bb, pts[i + 1]);
		}
	}

	private boundsOf(pts: number[]): number[] {
		const xs = pts.filter((_, i) => i % 2 === 0);
		const ys = pts.filter((_, i) => i % 2 === 1);
		const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
		this.incl(...b);
		return b;
	}

	private alloc(): number {
		let i = this.handles.indexOf(false);
		if (i < 0) i = this.handles.length;
		this.handles[i] = true;
		return i;
	}

	get bounds(): number[] {
		return this.bl > this.br ? [0, 0, -1, -1] : [this.bl, this.bt, this.br, this.bb];
	}

	// ENHMETAHEADER, the records, EMR_EOF. frame is in .01 mm; device is the
	// reference device in pixels; description is "app\0title" without the final NULs
	bits(frame: number[] | null, description: string, device: [number, number]): Uint8Array {
		const bounds = this.bounds;
		const mm: [number, number] = [Math.round(device[0] / WMF_DEV_PER_MM), Math.round(device[1] / WMF_DEV_PER_MM)];
		const fr =
			frame ??
			(bounds[2] < bounds[0]
				? [0, 0, -1, -1]
				: bounds.map((v, i) => Math.round(((i === 3 || i === 2 ? v + 1 : v) * 100) / WMF_DEV_PER_MM)));
		const desc = description ? `${description}\0\0` : '';
		const descBytes = (desc.length * 2 + 3) & ~3;
		const headerSize = 108 + descBytes;
		const eofSize = 20;
		const total = headerSize + this.body.len + eofSize;
		const w = new ByteWriter();
		w.u32(1);
		w.u32(headerSize);
		bounds.forEach((v) => w.u32(v));
		fr.forEach((v) => w.u32(v));
		w.u32(0x464d_4520); // ' EMF'
		w.u32(0x10000);
		w.u32(total);
		w.u32(this.records + 2);
		w.u16(this.handles.length);
		w.u16(0);
		w.u32(desc.length);
		w.u32(desc ? 108 : 0);
		w.u32(0);
		w.u32(device[0]);
		w.u32(device[1]);
		w.u32(mm[0]);
		w.u32(mm[1]);
		w.u32(0);
		w.u32(0);
		w.u32(0);
		w.u32(mm[0] * 1000);
		w.u32(mm[1] * 1000);
		for (let i = 0; i < desc.length; i++) w.u16(desc.charCodeAt(i));
		w.pad(4);
		w.bytes(this.body.result());
		w.u32(14);
		w.u32(eofSize);
		w.u32(0);
		w.u32(16);
		w.u32(eofSize);
		return w.result();
	}

	async attr(kind: AttrKind, v: number): Promise<void> {
		const type = {
			bkColor: 25,
			bkMode: 18,
			textColor: 24,
			rop2: 20,
			polyFill: 19,
			stretchMode: 21,
			textAlign: 22,
			charExtra: 0,
			mapperFlags: 16,
			arcDir: 57,
		}[kind];
		if (type) this.rec(type, (w) => w.u32(v));
	}

	async moveTo(x: number, y: number): Promise<void> {
		this.rec(27, (w) => (w.u32(x), w.u32(y)));
	}

	async lineTo(x: number, y: number): Promise<void> {
		this.incl(x, y);
		this.rec(54, (w) => (w.u32(x), w.u32(y)));
	}

	async shape(kind: 'rect' | 'ellipse', l: number, t: number, r: number, b: number): Promise<void> {
		this.incl(l, t, r, b);
		this.rec(kind === 'rect' ? 43 : 42, (w) => [l, t, r, b].forEach((v) => w.u32(v)));
	}

	async roundRect(l: number, t: number, r: number, b: number, cw: number, ch: number): Promise<void> {
		this.incl(l, t, r, b);
		this.rec(44, (w) => [l, t, r, b, cw, ch].forEach((v) => w.u32(v)));
	}

	async arc(
		kind: 'arc' | 'pie' | 'chord',
		box: number[],
		xs: number,
		ys: number,
		xe: number,
		ye: number
	): Promise<void> {
		this.incl(...box);
		this.rec(kind === 'arc' ? 45 : kind === 'pie' ? 47 : 46, (w) =>
			[...box, xs, ys, xe, ye].forEach((v) => w.u32(v))
		);
	}

	async poly(closed: boolean, pts: number[]): Promise<void> {
		if (pts.length < 4) return;
		const b = this.boundsOf(pts);
		this.rec(closed ? 3 : 4, (w) => {
			b.forEach((v) => w.u32(v));
			w.u32(pts.length / 2);
			pts.forEach((v) => w.u32(v));
		});
	}

	async polyPoly(closed: boolean, polys: number[][]): Promise<void> {
		const flat = polys.flat();
		if (flat.length < 4) return;
		const b = this.boundsOf(flat);
		this.rec(closed ? 8 : 7, (w) => {
			b.forEach((v) => w.u32(v));
			w.u32(polys.length);
			w.u32(flat.length / 2);
			polys.forEach((p) => w.u32(p.length / 2));
			flat.forEach((v) => w.u32(v));
		});
	}

	async text(
		x: number,
		y: number,
		s: string,
		options: number,
		rect: number[] | null,
		dx: number[] | null
	): Promise<void> {
		this.incl(x, y);
		if (rect) this.incl(...rect);
		const strBytes = (s.length * 2 + 3) & ~3;
		const hasDx = dx !== null && dx.length >= s.length;
		this.rec(84, (w) => {
			const b = rect ?? [x, y, x, y];
			b.forEach((v) => w.u32(v));
			w.u32(1); // GM_COMPATIBLE
			w.f32(0);
			w.f32(0);
			w.u32(x);
			w.u32(y);
			w.u32(s.length);
			w.u32(76);
			w.u32(options);
			(rect ?? [0, 0, -1, -1]).forEach((v) => w.u32(v));
			w.u32(hasDx ? 76 + strBytes : 0);
			for (let i = 0; i < s.length; i++) w.u16(s.charCodeAt(i));
			w.pad(4);
			if (hasDx) for (let i = 0; i < s.length; i++) w.u32(dx![i]);
		});
	}

	async patBlt(x: number, y: number, cw: number, ch: number, rop: number): Promise<void> {
		this.incl(x, y, x + cw - 1, y + ch - 1);
		this.rec(76, (w) => {
			[x, y, x + cw - 1, y + ch - 1, x, y, cw, ch, rop, 0, 0].forEach((v) => w.u32(v));
			[1, 0, 0, 1, 0, 0].forEach((v) => w.f32(v));
			[0, 0, 0, 0, 0, 0].forEach((v) => w.u32(v));
		});
	}

	async dib(d: number[], s: number[], dib: Dib, rop: number): Promise<void> {
		this.incl(d[0], d[1], d[0] + d[2] - 1, d[1] + d[3] - 1);
		const cbBits = dib.bytes.length - dib.headerSize;
		this.rec(81, (w) => {
			[d[0], d[1], d[0] + d[2] - 1, d[1] + d[3] - 1, d[0], d[1], s[0], s[1], s[2], s[3]].forEach((v) => w.u32(v));
			[80, dib.headerSize, 80 + dib.headerSize, cbBits, dib.usage, rop, d[2], d[3]].forEach((v) => w.u32(v));
			w.bytes(dib.bytes);
		});
	}

	async setPixel(x: number, y: number, color: number): Promise<void> {
		this.incl(x, y);
		this.rec(15, (w) => [x, y, color].forEach((v) => w.u32(v)));
	}

	async floodFill(x: number, y: number, color: number, mode: number): Promise<void> {
		this.rec(53, (w) => [x, y, color, mode].forEach((v) => w.u32(v)));
	}

	async createPen(style: number, width: number, color: number): Promise<number> {
		const ih = this.alloc();
		this.rec(38, (w) => [ih, style, width, 0, color].forEach((v) => w.u32(v)));
		return ih;
	}

	async createBrush(style: number, color: number, hatch: number): Promise<number> {
		const ih = this.alloc();
		this.rec(39, (w) => [ih, style, color, hatch].forEach((v) => w.u32(v)));
		return ih;
	}

	async createDibBrush(dib: Dib): Promise<number> {
		const ih = this.alloc();
		this.rec(94, (w) => {
			[ih, dib.usage, 32, dib.headerSize, 32 + dib.headerSize, dib.bytes.length - dib.headerSize].forEach((v) =>
				w.u32(v)
			);
			w.bytes(dib.bytes);
		});
		return ih;
	}

	async createFont(lf: LogFont): Promise<number> {
		const ih = this.alloc();
		this.rec(82, (w) => {
			w.u32(ih);
			w.bytes(logFontWBytes(lf));
		});
		return ih;
	}

	async createPalette(entries: number[]): Promise<number> {
		const ih = this.alloc();
		this.rec(49, (w) => {
			w.u32(ih);
			w.u16(0x300);
			w.u16(entries.length);
			entries.forEach((e) => w.u32(e));
		});
		return ih;
	}

	async createRegion(): Promise<number> {
		return this.createNull();
	}

	async createNull(): Promise<number> {
		return this.createBrush(1, 0, 0);
	}

	async select(obj: number): Promise<void> {
		this.rec(37, (w) => w.u32(obj));
	}

	async selectStock(index: number): Promise<void> {
		this.rec(37, (w) => w.u32((0x8000_0000 | index) >>> 0));
	}

	async del(obj: number): Promise<void> {
		this.rec(40, (w) => w.u32(obj));
		this.handles[obj] = false;
	}

	async selectPalette(obj: number): Promise<void> {
		this.rec(48, (w) => w.u32(obj));
	}

	async realizePalette(): Promise<void> {
		this.rec(52, () => {});
	}

	async saveDc(): Promise<void> {
		this.rec(33, () => {});
	}

	async restoreDc(n: number): Promise<void> {
		this.rec(34, (w) => w.u32(n));
	}

	async clip(kind: 'intersect' | 'exclude', l: number, t: number, r: number, b: number): Promise<void> {
		this.rec(kind === 'intersect' ? 30 : 29, (w) => [l, t, r, b].forEach((v) => w.u32(v)));
	}

	async selectClipRgn(rgn: number, mode: number): Promise<void> {
		if (rgn === 0) this.rec(75, (w) => (w.u32(0), w.u32(mode)));
	}

	async rgnOp(): Promise<void> {}
}

// ---------------------------------------------------------------------------
// record interpreter shared by WMF and EMF playback and conversion

const latin1 = (b: Uint8Array): string => {
	let s = '';
	for (const x of b) s += String.fromCharCode(x);
	return s;
};

function flattenBezier(p0: number[], p1: number[], p2: number[], p3: number[]): number[] {
	const out: number[] = [];
	const n = 16;
	for (let i = 1; i <= n; i++) {
		const t = i / n;
		const u = 1 - t;
		const a = u * u * u;
		const b = 3 * u * u * t;
		const c = 3 * u * t * t;
		const d = t * t * t;
		out.push(a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]);
	}
	return out;
}

class Interp {
	xf: Xform;
	private stack: Xform[] = [];
	readonly canvas: Canvas;
	private objs: Array<number | undefined> = [];
	private kinds: ObjKind[] = [];
	// guest HANDLETABLE mirrored for Enum callbacks (Player only)
	guestTable = 0;
	private readonly c: CoverageCall;
	// logical current position, needed for the EMF "To" records and ArcTo
	private cur: [number, number] = [0, 0];

	constructor(c: CoverageCall, canvas: Canvas, xf: Xform) {
		this.c = c;
		this.canvas = canvas;
		this.xf = xf;
	}

	private setObj(i: number, obj: number, kind: ObjKind): void {
		this.objs[i] = obj;
		this.kinds[i] = kind;
		if (this.guestTable !== 0) this.c.mem.writeU32(this.guestTable + i * 4, obj);
	}

	private obj(i: number): number {
		if (this.guestTable !== 0 && this.canvas instanceof Player) return this.c.mem.readU32(this.guestTable + i * 4);
		return this.objs[i] ?? 0;
	}

	private freeSlot(): number {
		for (let i = 0; i < this.objs.length; i++) if (this.objs[i] === undefined) return i;
		return this.objs.length;
	}

	private async select(i: number): Promise<void> {
		if (this.objs[i] === undefined && !(this.guestTable !== 0 && this.canvas instanceof Player)) return;
		await this.canvas.select(this.obj(i), this.kinds[i] ?? 'brush');
	}

	private async deleteIdx(i: number): Promise<void> {
		if (this.objs[i] === undefined) return;
		await this.canvas.del(this.obj(i), this.kinds[i] ?? 'brush');
		this.objs[i] = undefined;
		if (this.guestTable !== 0) this.c.mem.writeU32(this.guestTable + i * 4, 0);
	}

	// objects still in the table (the Player deletes its own at end())
	async releaseAll(): Promise<void> {
		if (this.canvas instanceof Player) return;
		for (let i = 0; i < this.objs.length; i++) if (this.objs[i] !== undefined) await this.deleteIdx(i);
	}

	private pt(x: number, y: number): [number, number] {
		return this.xf.pt(x, y);
	}

	private pts(flat: number[]): number[] {
		const out: number[] = [];
		for (let i = 0; i + 1 < flat.length; i += 2) out.push(...this.pt(flat[i], flat[i + 1]));
		return out;
	}

	private box(l: number, t: number, r: number, b: number): number[] {
		return [...this.pt(l, t), ...this.pt(r, b)];
	}

	// x, y, w, h in logical units to device x, y, w, h
	private area(x: number, y: number, w: number, h: number): number[] {
		const [x0, y0] = this.pt(x, y);
		const [x1, y1] = this.pt(x + w, y + h);
		return [x0, y0, x1 - x0, y1 - y0];
	}

	private lenX(v: number): number {
		return Math.round(v * Math.abs(this.xf.kx()));
	}

	private lenY(v: number): number {
		return Math.round(v * Math.abs(this.xf.ky()));
	}

	private penWidth(w: number): number {
		return w === 0 ? 0 : Math.max(1, this.lenX(w));
	}

	private scaleFont(lf: LogFont): LogFont {
		return { ...lf, height: this.lenY(lf.height), width: this.lenX(lf.width) };
	}

	private async saveDc(): Promise<void> {
		this.stack.push(this.xf.clone());
		await this.canvas.saveDc();
	}

	private async restoreDc(n: number): Promise<void> {
		const target = n < 0 ? this.stack.length + n : n - 1;
		if (target >= 0 && target < this.stack.length) {
			this.xf = this.stack[target];
			this.stack.length = target;
		}
		await this.canvas.restoreDc(n);
	}

	private async moveTo(x: number, y: number): Promise<void> {
		this.cur = [x, y];
		await this.canvas.moveTo(...this.pt(x, y));
	}

	private async lineTo(x: number, y: number): Promise<void> {
		this.cur = [x, y];
		await this.canvas.lineTo(...this.pt(x, y));
	}

	// ---- WMF ----------------------------------------------------------------

	// rec: one record (rdSize, rdFunction, rdParm[]) as bytes
	async wmf(rec: Uint8Array): Promise<void> {
		const v = dv(rec);
		const words = Math.min(v.getUint32(0, true), rec.length >> 1);
		const fn = v.getUint16(4, true);
		const n = words - 3;
		const P = (i: number): number => (i < n ? v.getUint16(6 + i * 2, true) : 0);
		const S = (i: number): number => s16(P(i));
		const L = (i: number): number => (P(i) | (P(i + 1) << 16)) >>> 0;
		const cv = this.canvas;
		const xf = this.xf;
		const dibAt = (i: number, usage: number): Dib | null => {
			const off = 6 + i * 2;
			if (off + 12 > rec.length) return null;
			const hs = dibHeaderSize(rec, off, usage);
			if (hs === 0) return null;
			return {
				bytes: rec.slice(off, Math.min(rec.length, off + hs + dibImageSize(rec, off))),
				headerSize: hs,
				usage,
			};
		};
		switch (fn) {
			case 0x0201:
				return cv.attr('bkColor', L(0));
			case 0x0102:
				return cv.attr('bkMode', P(0));
			case 0x0103:
				xf.setMapMode(P(0));
				return;
			case 0x0104:
				return cv.attr('rop2', P(0));
			case 0x0106:
				return cv.attr('polyFill', P(0));
			case 0x0107:
				return cv.attr('stretchMode', P(0));
			case 0x0108:
				return cv.attr('charExtra', S(0));
			case 0x0209:
				return cv.attr('textColor', L(0));
			case 0x012e:
				return cv.attr('textAlign', P(0));
			case 0x0231:
				return cv.attr('mapperFlags', L(0));
			case 0x020b:
				xf.wox = S(1);
				xf.woy = S(0);
				return;
			case 0x020c:
				return xf.setWindowExt(S(1), S(0));
			case 0x020d:
				xf.vox = S(1);
				xf.voy = S(0);
				return;
			case 0x020e:
				return xf.setViewportExt(S(1), S(0));
			case 0x020f:
				xf.wox += S(1);
				xf.woy += S(0);
				return;
			case 0x0211:
				xf.vox += S(1);
				xf.voy += S(0);
				return;
			case 0x0410:
				if (S(2) && S(0)) xf.setWindowExt((xf.wex * S(3)) / S(2), (xf.wey * S(1)) / S(0));
				return;
			case 0x0412:
				if (S(2) && S(0)) xf.setViewportExt((xf.vex * S(3)) / S(2), (xf.vey * S(1)) / S(0));
				return;
			case 0x0213:
				return this.lineTo(S(1), S(0));
			case 0x0214:
				return this.moveTo(S(1), S(0));
			case 0x0415:
			case 0x0416: {
				const b = this.box(S(3), S(2), S(1), S(0));
				return cv.clip(fn === 0x0416 ? 'intersect' : 'exclude', b[0], b[1], b[2], b[3]);
			}
			case 0x0817:
			case 0x081a:
			case 0x0830: {
				const kind = fn === 0x0817 ? 'arc' : fn === 0x081a ? 'pie' : 'chord';
				const [xs, ys] = this.pt(S(3), S(2));
				const [xe, ye] = this.pt(S(1), S(0));
				return cv.arc(kind, this.box(S(7), S(6), S(5), S(4)), xs, ys, xe, ye);
			}
			case 0x0418:
			case 0x041b: {
				const b = this.box(S(3), S(2), S(1), S(0));
				return cv.shape(fn === 0x041b ? 'rect' : 'ellipse', b[0], b[1], b[2], b[3]);
			}
			case 0x061c: {
				const b = this.box(S(5), S(4), S(3), S(2));
				return cv.roundRect(b[0], b[1], b[2], b[3], this.lenX(S(1)), this.lenY(S(0)));
			}
			case 0x0419:
				return cv.floodFill(...this.pt(S(3), S(2)), L(0), 0);
			case 0x0548:
				return cv.floodFill(...this.pt(S(4), S(3)), L(1), P(0));
			case 0x061d: {
				const a = this.area(S(5), S(4), S(3), S(2));
				return cv.patBlt(a[0], a[1], a[2], a[3], L(0));
			}
			case 0x001e:
				return this.saveDc();
			case 0x0127:
				return this.restoreDc(S(0));
			case 0x041f:
				return cv.setPixel(...this.pt(S(3), S(2)), L(0));
			case 0x0521: {
				const count = P(0);
				const sw = (count + 1) >> 1;
				const s = latin1(rec.subarray(8, 8 + count));
				return cv.text(...this.pt(S(2 + sw), S(1 + sw)), s, 0, null, null);
			}
			case 0x0a32: {
				const count = P(2);
				const opts = P(3);
				let i = 4;
				let rect: number[] | null = null;
				if (opts & 0x0006) {
					rect = this.box(S(4), S(5), S(6), S(7));
					i = 8;
				}
				const s = latin1(rec.subarray(6 + i * 2, 6 + i * 2 + count));
				const dxAt = i + ((count + 1) >> 1);
				let dx: number[] | null = null;
				if (count > 0 && dxAt + count <= n) {
					dx = [];
					for (let k = 0; k < count; k++) dx.push(this.lenX(S(dxAt + k)));
				}
				return cv.text(...this.pt(S(1), S(0)), s, opts, rect, dx);
			}
			case 0x0324:
			case 0x0325: {
				const cnt = P(0);
				const flat: number[] = [];
				for (let k = 0; k < cnt * 2; k++) flat.push(S(1 + k));
				return cv.poly(fn === 0x0324, this.pts(flat));
			}
			case 0x0538: {
				const np = P(0);
				let k = 1 + np;
				const polys: number[][] = [];
				for (let p = 0; p < np; p++) {
					const flat: number[] = [];
					for (let j = 0; j < P(1 + p) * 2; j++) flat.push(S(k++));
					polys.push(this.pts(flat));
				}
				return cv.polyPoly(true, polys);
			}
			case 0x012d:
				return this.select(P(0));
			case 0x01f0:
				return this.deleteIdx(P(0));
			case 0x0234:
				return cv.selectPalette(this.obj(P(0)));
			case 0x0035:
				return cv.realizePalette();
			case 0x00f7: {
				const entries: number[] = [];
				for (let k = 0; k < P(1); k++) entries.push(L(2 + k * 2));
				const slot = this.freeSlot();
				return this.setObj(slot, await cv.createPalette(entries), 'palette');
			}
			case 0x02fa: {
				const slot = this.freeSlot();
				return this.setObj(slot, await cv.createPen(P(0), this.penWidth(S(1)), L(3)), 'pen');
			}
			case 0x02fc: {
				const slot = this.freeSlot();
				const style = P(0) <= 2 ? P(0) : 0;
				return this.setObj(slot, await cv.createBrush(style, L(1), P(3)), 'brush');
			}
			case 0x02fb: {
				const b = rec.subarray(6);
				const fv = dv(b);
				const g = (o: number): number => (o + 2 <= b.length ? fv.getInt16(o, true) : 0);
				const u = (o: number): number => (o < b.length ? b[o] : 0);
				const face = latin1(b.subarray(18, Math.min(b.length, 50))).split('\0')[0];
				const lf: LogFont = {
					height: g(0),
					width: g(2),
					escapement: g(4),
					orientation: g(6),
					weight: g(8),
					italic: u(10),
					underline: u(11),
					strikeOut: u(12),
					charSet: u(13),
					outPrecision: u(14),
					clipPrecision: u(15),
					quality: u(16),
					pitchAndFamily: u(17),
					face,
				};
				const slot = this.freeSlot();
				return this.setObj(slot, await cv.createFont(this.scaleFont(lf)), 'font');
			}
			case 0x0142: {
				const dib = dibAt(2, P(0) === 3 ? 0 : P(1));
				const slot = this.freeSlot();
				const h = dib ? await cv.createDibBrush(dib) : await cv.createBrush(0, 0x808080, 0);
				return this.setObj(slot, h, 'brush');
			}
			case 0x01f9: {
				// a BITMAP16 pattern brush: kept as a gray brush so later slots line up
				const slot = this.freeSlot();
				return this.setObj(slot, await cv.createBrush(0, 0x808080, 0), 'brush');
			}
			case 0x06ff: {
				const slot = this.freeSlot();
				return this.setObj(slot, await cv.createNull(), 'null');
			}
			case 0x012c: {
				const i = P(0);
				const rgn = this.kinds[i] === 'region' ? this.obj(i) : 0;
				return cv.selectClipRgn(rgn, 5);
			}
			case 0x0228:
				return this.kinds[P(0)] === 'region'
					? cv.rgnOp('fill', this.obj(P(0)), this.obj(P(1)), 0, 0)
					: undefined;
			case 0x0429:
				return this.kinds[P(0)] === 'region'
					? cv.rgnOp('frame', this.obj(P(0)), this.obj(P(1)), this.lenX(S(3)), this.lenY(S(2)))
					: undefined;
			case 0x012a:
			case 0x012b:
				return this.kinds[P(0)] === 'region'
					? cv.rgnOp(fn === 0x012a ? 'invert' : 'paint', this.obj(P(0)), 0, 0, 0)
					: undefined;
			case 0x0940:
			case 0x0922: {
				// with a DIB: rop, ySrc, xSrc, h, w, yDst, xDst, DIB; without: an extra reserved word
				if (fn === 0x0940 && n > 9) {
					const dib = dibAt(8, 0);
					if (!dib) return;
					return cv.dib(this.area(S(7), S(6), S(5), S(4)), [S(3), S(2), S(5), S(4)], dib, L(0));
				}
				if (n === 9) {
					const a = this.area(S(8), S(7), S(6), S(5));
					return cv.patBlt(a[0], a[1], a[2], a[3], L(0));
				}
				return;
			}
			case 0x0b41:
			case 0x0b23: {
				if (fn === 0x0b41 && n > 11) {
					const dib = dibAt(10, 0);
					if (!dib) return;
					return cv.dib(this.area(S(9), S(8), S(7), S(6)), [S(5), S(4), S(3), S(2)], dib, L(0));
				}
				if (n === 11) {
					const a = this.area(S(10), S(9), S(8), S(7));
					return cv.patBlt(a[0], a[1], a[2], a[3], L(0));
				}
				return;
			}
			case 0x0f43: {
				const dib = dibAt(11, P(2));
				if (!dib) return;
				return cv.dib(this.area(S(10), S(9), S(8), S(7)), [S(6), S(5), S(4), S(3)], dib, L(0));
			}
			case 0x0d33: {
				const dib = dibAt(9, P(0));
				if (!dib) return;
				return cv.dib(this.area(S(8), S(7), S(6), S(5)), [S(4), S(3), S(6), S(5)], dib, SRCCOPY);
			}
			default:
				// META_ESCAPE, palette animation, SETRELABS, SETTEXTJUSTIFICATION and
				// OFFSETCLIPRGN change nothing the engine draws differently
				return;
		}
	}

	// ---- EMF ----------------------------------------------------------------

	private async polyTo(dev: number[]): Promise<void> {
		for (let i = 0; i + 1 < dev.length; i += 2)
			await this.canvas.lineTo(Math.round(dev[i]), Math.round(dev[i + 1]));
	}

	private bezierDev(logical: number[], from: number[] | null): number[] {
		const p = this.pts(logical);
		const out: number[] = [];
		let start = from ? this.xf.ptF(from[0], from[1]) : [p[0], p[1]];
		let i = from ? 0 : 2;
		if (!from) out.push(p[0], p[1]);
		for (; i + 5 < p.length + 0; i += 6) {
			out.push(
				...flattenBezier(start, [p[i], p[i + 1]], [p[i + 2], p[i + 3]], [p[i + 4], p[i + 5]]).map(Math.round)
			);
			start = [p[i + 4], p[i + 5]];
		}
		return out;
	}

	private async arcTo(box: number[], xs: number, ys: number, xe: number, ye: number, ccw: boolean): Promise<void> {
		const pts = arcPts(box, xs, ys, xe, ye, ccw);
		await this.lineTo(pts[0], pts[1]);
		for (let i = 2; i + 1 < pts.length; i += 2) await this.lineTo(pts[i], pts[i + 1]);
	}

	private rgnRects(rec: Uint8Array, off: number, cb: number, mapped: boolean): number[] {
		if (cb < 32 || off + cb > rec.length) return [];
		const v = dv(rec);
		const n = v.getUint32(off + 8, true);
		const hs = v.getUint32(off, true) || 32;
		const out: number[] = [];
		for (let i = 0; i < n && off + hs + i * 16 + 16 <= rec.length; i++) {
			const o = off + hs + i * 16;
			const r = [0, 4, 8, 12].map((k) => v.getInt32(o + k, true));
			if (mapped) out.push(...this.box(r[0], r[1], r[2], r[3]));
			else {
				const ox = this.xf.outer;
				out.push(
					...[r[0] * ox[0] + ox[2], r[1] * ox[1] + ox[3], r[2] * ox[0] + ox[2], r[3] * ox[1] + ox[3]].map(
						Math.round
					)
				);
			}
		}
		return out;
	}

	private emfDib(
		rec: Uint8Array,
		offBmi: number,
		cbBmi: number,
		offBits: number,
		cbBits: number,
		usage: number
	): Dib | null {
		if (cbBmi === 0 || offBmi + cbBmi > rec.length || offBits + cbBits > rec.length) return null;
		const bytes = new Uint8Array(cbBmi + cbBits);
		bytes.set(rec.subarray(offBmi, offBmi + cbBmi), 0);
		bytes.set(rec.subarray(offBits, offBits + cbBits), cbBmi);
		return { bytes, headerSize: cbBmi, usage };
	}

	private arcDirCcw = true;

	async emf(rec: Uint8Array, pathHdc = 0): Promise<void> {
		if (rec.length < 8) return;
		const v = dv(rec);
		const type = v.getUint32(0, true);
		const I = (o: number): number => (o + 4 <= rec.length ? v.getInt32(o, true) : 0);
		const U = (o: number): number => (o + 4 <= rec.length ? v.getUint32(o, true) : 0);
		const F = (o: number): number => (o + 4 <= rec.length ? v.getFloat32(o, true) : 0);
		const H = (o: number): number => (o + 2 <= rec.length ? v.getInt16(o, true) : 0);
		const cv = this.canvas;
		const xf = this.xf;
		const points = (off: number, count: number, short: boolean): number[] => {
			const out: number[] = [];
			for (let i = 0; i < count * 2; i++) out.push(short ? H(off + i * 2) : I(off + i * 4));
			return out;
		};
		const pathCall = async (fn: string, args: number[] = []): Promise<void> => {
			if (pathHdc !== 0) await this.c.callHle(G32, fn, [pathHdc, ...args]);
		};
		switch (type) {
			case 2:
			case 85: {
				const p = points(28, U(24), type === 85);
				return cv.poly(false, this.bezierDev(p, null));
			}
			case 3:
			case 4:
			case 86:
			case 87:
				return cv.poly(type === 3 || type === 86, this.pts(points(28, U(24), type > 4)));
			case 5:
			case 88: {
				const p = points(28, U(24), type === 88);
				if (p.length < 6) return;
				await this.polyTo(this.bezierDev(p, this.cur));
				this.cur = [p[p.length - 2], p[p.length - 1]];
				return;
			}
			case 6:
			case 89: {
				const p = points(28, U(24), type === 89);
				for (let i = 0; i + 1 < p.length; i += 2) await this.lineTo(p[i], p[i + 1]);
				return;
			}
			case 7:
			case 8:
			case 90:
			case 91: {
				const np = U(24);
				const short = type >= 90;
				let off = 32 + np * 4;
				const polys: number[][] = [];
				for (let i = 0; i < np; i++) {
					const cnt = U(32 + i * 4);
					polys.push(this.pts(points(off, cnt, short)));
					off += cnt * (short ? 4 : 8);
				}
				return cv.polyPoly(type === 8 || type === 91, polys);
			}
			case 9:
				return xf.setWindowExt(I(8), I(12));
			case 10:
				xf.wox = I(8);
				xf.woy = I(12);
				return;
			case 11:
				return xf.setViewportExt(I(8), I(12));
			case 12:
				xf.vox = I(8);
				xf.voy = I(12);
				return;
			case 15:
				return cv.setPixel(...this.pt(I(8), I(12)), U(16));
			case 16:
				return cv.attr('mapperFlags', U(8));
			case 17:
				xf.setMapMode(U(8));
				return;
			case 18:
				return cv.attr('bkMode', U(8));
			case 19:
				return cv.attr('polyFill', U(8));
			case 20:
				return cv.attr('rop2', U(8));
			case 21:
				return cv.attr('stretchMode', U(8));
			case 22:
				return cv.attr('textAlign', U(8));
			case 24:
				return cv.attr('textColor', U(8));
			case 25:
				return cv.attr('bkColor', U(8));
			case 57:
				this.arcDirCcw = U(8) !== 2;
				return cv.attr('arcDir', U(8));
			case 27:
				return this.moveTo(I(8), I(12));
			case 54:
				return this.lineTo(I(8), I(12));
			case 29:
			case 30: {
				const b = this.box(I(8), I(12), I(16), I(20));
				return cv.clip(type === 30 ? 'intersect' : 'exclude', b[0], b[1], b[2], b[3]);
			}
			case 31:
				if (I(12) && I(20)) xf.setViewportExt((xf.vex * I(8)) / I(12), (xf.vey * I(16)) / I(20));
				return;
			case 32:
				if (I(12) && I(20)) xf.setWindowExt((xf.wex * I(8)) / I(12), (xf.wey * I(16)) / I(20));
				return;
			case 33:
				return this.saveDc();
			case 34:
				return this.restoreDc(I(8));
			case 35:
				xf.world = [8, 12, 16, 20, 24, 28].map(F);
				return;
			case 36: {
				const m = [8, 12, 16, 20, 24, 28].map(F);
				const mode = U(32);
				if (mode === 1) xf.world = [1, 0, 0, 1, 0, 0];
				else if (mode === 2) xf.world = mulXf(m, xf.world);
				else if (mode === 3) xf.world = mulXf(xf.world, m);
				else if (mode === 4) xf.world = m;
				return;
			}
			case 37: {
				const ih = U(8);
				if (ih & 0x8000_0000) return cv.selectStock(ih & 0x7fff_ffff);
				return this.select(ih);
			}
			case 38: {
				const ih = U(8);
				return this.setObj(ih, await cv.createPen(U(12), this.penWidth(I(16)), U(24)), 'pen');
			}
			case 39: {
				const style = U(12) <= 2 ? U(12) : 0;
				return this.setObj(U(8), await cv.createBrush(style, U(16), U(20)), 'brush');
			}
			case 40:
				return this.deleteIdx(U(8));
			case 41: {
				const [cx, cy, r] = [I(8), I(12), U(16)];
				const a0 = (F(20) * Math.PI) / 180;
				const sweep = (F(24) * Math.PI) / 180;
				const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 32)));
				for (let i = 0; i <= steps; i++) {
					const a = a0 + (sweep * i) / steps;
					await this.lineTo(Math.round(cx + r * Math.cos(a)), Math.round(cy - r * Math.sin(a)));
				}
				return;
			}
			case 42:
			case 43: {
				const b = this.box(I(8), I(12), I(16), I(20));
				return cv.shape(type === 43 ? 'rect' : 'ellipse', b[0], b[1], b[2], b[3]);
			}
			case 44: {
				const b = this.box(I(8), I(12), I(16), I(20));
				return cv.roundRect(b[0], b[1], b[2], b[3], this.lenX(I(24)), this.lenY(I(28)));
			}
			case 45:
			case 46:
			case 47: {
				const kind = type === 45 ? 'arc' : type === 46 ? 'chord' : 'pie';
				const [xs, ys] = this.pt(I(24), I(28));
				const [xe, ye] = this.pt(I(32), I(36));
				return cv.arc(kind, this.box(I(8), I(12), I(16), I(20)), xs, ys, xe, ye);
			}
			case 55:
				return this.arcTo([I(8), I(12), I(16), I(20)], I(24), I(28), I(32), I(36), this.arcDirCcw);
			case 48: {
				const ih = U(8);
				if (ih & 0x8000_0000) return;
				return cv.selectPalette(this.obj(ih));
			}
			case 49: {
				const n = v.getUint16(14, true);
				const entries: number[] = [];
				for (let i = 0; i < n; i++) entries.push(U(16 + i * 4));
				return this.setObj(U(8), await cv.createPalette(entries), 'palette');
			}
			case 52:
				return cv.realizePalette();
			case 53:
				return cv.floodFill(...this.pt(I(8), I(12)), U(16), U(20));
			case 56:
			case 92: {
				const cnt = U(24);
				const short = type === 92;
				const p = points(28, cnt, short);
				const typesOff = 28 + cnt * (short ? 4 : 8);
				let start = this.cur;
				for (let i = 0; i < cnt; i++) {
					const t = rec[typesOff + i] ?? 0;
					const [x, y] = [p[i * 2], p[i * 2 + 1]];
					if ((t & 6) === 6) {
						await this.moveTo(x, y);
						start = [x, y];
					} else if ((t & 6) === 4 && i + 2 < cnt) {
						const seg = p.slice(i * 2, i * 2 + 6);
						await this.polyTo(this.bezierDev(seg, this.cur));
						this.cur = [seg[4], seg[5]];
						i += 2;
					} else await this.lineTo(x, y);
					if (t & 1) await this.lineTo(start[0], start[1]);
				}
				return;
			}
			case 59:
				return pathCall('BeginPath');
			case 60:
				return pathCall('EndPath');
			case 61:
				return pathCall('CloseFigure');
			case 62:
				return pathCall('FillPath');
			case 63:
				return pathCall('StrokeAndFillPath');
			case 64:
				return pathCall('StrokePath');
			case 66:
				return pathCall('WidenPath');
			case 67:
				return pathCall('SelectClipPath', [U(8)]);
			case 68:
				return pathCall('AbortPath');
			case 71:
			case 72:
			case 73:
			case 74: {
				const dataOff = type === 71 ? 32 : type === 72 ? 40 : 28;
				const rects = this.rgnRects(rec, dataOff, U(24), true);
				if (rects.length === 0) return;
				const rgn = await cv.createRegion(rects);
				const kind = type === 71 ? 'fill' : type === 72 ? 'frame' : type === 73 ? 'invert' : 'paint';
				const brush = type === 71 || type === 72 ? this.obj(U(28)) : 0;
				await cv.rgnOp(kind, rgn, brush, this.lenX(I(32)), this.lenY(I(36)));
				return cv.del(rgn, 'region');
			}
			case 75: {
				const cb = U(8);
				const mode = U(12);
				if (cb === 0) return cv.selectClipRgn(0, mode);
				const rects = this.rgnRects(rec, 16, cb, false);
				const rgn = await cv.createRegion(rects);
				await cv.selectClipRgn(rgn, mode);
				return cv.del(rgn, 'region');
			}
			case 76:
			case 77: {
				const [x, y, w, h, rop] = [I(24), I(28), I(32), I(36), U(40)];
				const a = this.area(x, y, w, h);
				const dib = this.emfDib(rec, U(84), U(88), U(92), U(96), U(80));
				if (!dib) return cv.patBlt(a[0], a[1], a[2], a[3], rop);
				const sw = type === 77 ? I(100) : w;
				const sh = type === 77 ? I(104) : h;
				return cv.dib(a, [I(44), I(48), sw, sh], dib, rop);
			}
			case 80: {
				const dib = this.emfDib(rec, U(48), U(52), U(56), U(60), U(64));
				if (!dib) return;
				return cv.dib(this.area(I(24), I(28), I(40), I(44)), [I(32), I(36), I(40), I(44)], dib, SRCCOPY);
			}
			case 81: {
				const dib = this.emfDib(rec, U(48), U(52), U(56), U(60), U(64));
				if (!dib) return;
				return cv.dib(this.area(I(24), I(28), I(72), I(76)), [I(32), I(36), I(40), I(44)], dib, U(68));
			}
			case 82: {
				const o = 12;
				const face: number[] = [];
				for (let i = 0; i < 32; i++) {
					const ch = o + 28 + i * 2 + 2 <= rec.length ? v.getUint16(o + 28 + i * 2, true) : 0;
					if (ch === 0) break;
					face.push(ch);
				}
				const lf: LogFont = {
					height: I(o),
					width: I(o + 4),
					escapement: I(o + 8),
					orientation: I(o + 12),
					weight: I(o + 16),
					italic: rec[o + 20] ?? 0,
					underline: rec[o + 21] ?? 0,
					strikeOut: rec[o + 22] ?? 0,
					charSet: rec[o + 23] ?? 0,
					outPrecision: rec[o + 24] ?? 0,
					clipPrecision: rec[o + 25] ?? 0,
					quality: rec[o + 26] ?? 0,
					pitchAndFamily: rec[o + 27] ?? 0,
					face: String.fromCharCode(...face),
				};
				return this.setObj(U(8), await cv.createFont(this.scaleFont(lf)), 'font');
			}
			case 83:
			case 84: {
				const n = U(44);
				const offStr = U(48);
				const opts = U(52);
				let s = '';
				if (type === 84)
					for (let i = 0; i < n; i++) s += String.fromCharCode(v.getUint16(offStr + i * 2, true));
				else s = latin1(rec.subarray(offStr, offStr + n));
				const rect = opts & 0x0006 ? this.box(I(56), I(60), I(64), I(68)) : null;
				const offDx = U(72);
				let dx: number[] | null = null;
				const step = opts & 0x2000 ? 8 : 4;
				if (offDx !== 0 && offDx + n * step <= rec.length) {
					dx = [];
					for (let i = 0; i < n; i++) dx.push(this.lenX(I(offDx + i * step)));
				}
				return cv.text(...this.pt(I(36), I(40)), s, opts, rect, dx);
			}
			case 93:
			case 94: {
				const dib = this.emfDib(rec, U(16), U(20), U(24), U(28), U(12));
				const h = dib ? await cv.createDibBrush(dib) : await cv.createBrush(0, 0x808080, 0);
				return this.setObj(U(8), h, 'brush');
			}
			case 95: {
				const style = U(36) === 1 ? 5 : U(28) & 0xf;
				return this.setObj(U(8), await cv.createPen(style, this.penWidth(U(32)), U(40)), 'pen');
			}
			default:
				// header, comments, color management, brush origin, miter limit and
				// path flattening do not change what the engine draws
				return;
		}
	}
}

const mulXf = (a: number[], b: number[]): number[] => [
	a[0] * b[0] + a[1] * b[2],
	a[0] * b[1] + a[1] * b[3],
	a[2] * b[0] + a[3] * b[2],
	a[2] * b[1] + a[3] * b[3],
	a[4] * b[0] + a[5] * b[2] + b[4],
	a[4] * b[1] + a[5] * b[3] + b[5],
];

// points along an elliptic arc in logical units, start to end; counterclockwise
// as seen on a y-down device unless ccw is false
function arcPts(box: number[], xs: number, ys: number, xe: number, ye: number, ccw = true): number[] {
	const [l, r] = norm(box[0], box[2]);
	const [t, b] = norm(box[1], box[3]);
	const cx = (l + r) / 2;
	const cy = (t + b) / 2;
	const rx = Math.max(0.5, (r - l) / 2);
	const ry = Math.max(0.5, (b - t) / 2);
	const ang = (x: number, y: number): number => Math.atan2(-(y - cy) / ry, (x - cx) / rx);
	const a0 = ang(xs, ys);
	let a1 = ang(xe, ye);
	if (ccw) {
		while (a1 <= a0) a1 += Math.PI * 2;
	} else {
		while (a1 >= a0) a1 -= Math.PI * 2;
	}
	const steps = Math.max(4, Math.ceil((Math.abs(a1 - a0) / (Math.PI * 2)) * 64));
	const out: number[] = [];
	for (let i = 0; i <= steps; i++) {
		const a = a0 + ((a1 - a0) * i) / steps;
		out.push(Math.round(cx + rx * Math.cos(a)), Math.round(cy - ry * Math.sin(a)));
	}
	return out;
}

// ---------------------------------------------------------------------------
// metafile handles, metafile DCs and the VFS

interface MetaObj {
	kind: 'wmf' | 'emf';
	bits: Uint8Array;
}
const metas = new Map<number, MetaObj>();
let nextMeta = 0x2e6d_0004;
const newMeta = (kind: 'wmf' | 'emf', bits: Uint8Array): number => {
	const h = nextMeta;
	nextMeta = (nextMeta + 4) >>> 0;
	metas.set(h, { kind, bits });
	return h;
};
const metaOf = (h: number, kind: 'wmf' | 'emf'): MetaObj | undefined => {
	const m = metas.get(h);
	return m && m.kind === kind ? m : undefined;
};

interface Recorder {
	kind: 'wmf' | 'emf';
	hdc: number;
	bitmap: number;
	oldBitmap: number;
	w: number;
	h: number;
	file: string;
	wmf: WmfWriter;
	emf: EmfWriter;
	frame: number[] | null;
	description: string;
}
const recorders = new Map<number, Recorder>();

const screenSize = (c: CoverageCall): [number, number] => [
	Math.max(640, c.host.screenWidth || 1024),
	Math.max(480, c.host.screenHeight || 768),
];

async function readGuestFile(c: CoverageCall, winPath: string): Promise<Uint8Array | null> {
	try {
		return await c.host.kernel.fs.readFileBytes(c.winToPosix(c.fullPath(winPath)));
	} catch {
		return null;
	}
}

async function writeGuestFile(c: CoverageCall, winPath: string, bytes: Uint8Array): Promise<boolean> {
	try {
		await c.host.kernel.fs.writeFileBytes(c.winToPosix(c.fullPath(winPath)), bytes);
		return true;
	} catch {
		return false;
	}
}

const PLACEABLE_KEY = 0x9ac6_cdd7;

// a WMF without its placeable header, trimmed to mtSize; null when malformed
function wmfBits(b: Uint8Array): Uint8Array | null {
	if (b.length >= 22 && dv(b).getUint32(0, true) === PLACEABLE_KEY) b = b.subarray(22);
	if (b.length < 18) return null;
	const v = dv(b);
	const type = v.getUint16(0, true);
	const hs = v.getUint16(2, true);
	const ver = v.getUint16(4, true);
	if ((type !== 1 && type !== 2) || hs !== 9 || (ver !== 0x100 && ver !== 0x300)) return null;
	const size = v.getUint32(6, true) * 2;
	return b.slice(0, size >= 18 && size <= b.length ? size : b.length);
}

function emfBits(b: Uint8Array): Uint8Array | null {
	if (b.length < 88) return null;
	const v = dv(b);
	if (v.getUint32(0, true) !== 1 || v.getUint32(40, true) !== 0x464d_4520) return null;
	const size = v.getUint32(48, true);
	return b.slice(0, size >= 88 && size <= b.length ? size : b.length);
}

function* wmfRecords(bits: Uint8Array): Generator<[number, Uint8Array]> {
	const v = dv(bits);
	let off = v.getUint16(2, true) * 2;
	while (off + 6 <= bits.length) {
		const words = v.getUint32(off, true);
		const len = Math.min(bits.length - off, Math.max(3, words) * 2);
		yield [off, bits.subarray(off, off + len)];
		if (v.getUint16(off + 4, true) === 0 || words < 3) return;
		off += len;
	}
}

function* emfRecords(bits: Uint8Array): Generator<[number, Uint8Array]> {
	const v = dv(bits);
	let off = 0;
	while (off + 8 <= bits.length) {
		const type = v.getUint32(off, true);
		const size = v.getUint32(off + 4, true);
		if (size < 8 || off + size > bits.length) return;
		yield [off, bits.subarray(off, off + size)];
		if (type === 14) return;
		off += size;
	}
}

// 24bpp bottom-up DIB from a top-down RGBA reader
function dib24(w: number, h: number, px: (x: number, y: number) => number): Dib {
	const stride = (w * 3 + 3) & ~3;
	const b = new Uint8Array(40 + stride * h);
	const v = dv(b);
	v.setUint32(0, 40, true);
	v.setInt32(4, w, true);
	v.setInt32(8, h, true);
	v.setUint16(12, 1, true);
	v.setUint16(14, 24, true);
	v.setUint32(20, stride * h, true);
	for (let y = 0; y < h; y++) {
		const row = 40 + (h - 1 - y) * stride;
		for (let x = 0; x < w; x++) {
			const rgb = px(x, y);
			b[row + x * 3] = rgb & 0xff;
			b[row + x * 3 + 1] = (rgb >> 8) & 0xff;
			b[row + x * 3 + 2] = (rgb >> 16) & 0xff;
		}
	}
	return { bytes: b, headerSize: 40, usage: 0 };
}

// 1bpp bottom-up DIB with a black (0) and white (1) color table
function dib1(w: number, h: number, bit: (x: number, y: number) => boolean): Dib {
	const stride = ((w + 31) >>> 5) * 4;
	const b = new Uint8Array(48 + stride * h);
	const v = dv(b);
	v.setUint32(0, 40, true);
	v.setInt32(4, w, true);
	v.setInt32(8, h, true);
	v.setUint16(12, 1, true);
	v.setUint16(14, 1, true);
	v.setUint32(20, stride * h, true);
	v.setUint32(32, 2, true);
	v.setUint32(44, 0x00ff_ffff, true);
	for (let y = 0; y < h; y++) {
		const row = 48 + (h - 1 - y) * stride;
		for (let x = 0; x < w; x++) if (bit(x, y)) b[row + (x >> 3)] |= 0x80 >> (x & 7);
	}
	return { bytes: b, headerSize: 48, usage: 0 };
}

// RGB(1, 253, 2): a color drawings practically never use, so any other pixel was drawn
const KEY_COLOR = 0x0002_fd01;
const isKey = (px: Uint8Array, p: number): boolean => px[p] === 2 && px[p + 1] === 253 && px[p + 2] === 1;

async function createRecorder(
	c: CoverageCall,
	kind: 'wmf' | 'emf',
	file: string,
	frame: number[] | null,
	description: string
): Promise<number> {
	const hdc = await c.callHle(G32, 'CreateCompatibleDC', [0]);
	if (hdc === 0) return 0;
	let [w, h] = screenSize(c);
	if (frame && frame[2] > 0 && frame[3] > 0) {
		w = Math.min(4096, Math.max(1, Math.ceil((frame[2] * WMF_DEV_PER_MM) / 100) + 1));
		h = Math.min(4096, Math.max(1, Math.ceil((frame[3] * WMF_DEV_PER_MM) / 100) + 1));
	}
	const bitmap = await c.callHle(G32, 'CreateBitmap', [w, h, 1, 32, 0]);
	const oldBitmap = await c.callHle(G32, 'SelectObject', [hdc, bitmap]);
	// untouched pixels keep the key color; the DC's own brush stays selected
	const key = await c.callHle(G32, 'CreateSolidBrush', [KEY_COLOR]);
	const oldBrush = await c.callHle(G32, 'SelectObject', [hdc, key]);
	await c.callHle(G32, 'PatBlt', [hdc, 0, 0, w, h, 0x00f0_0021]); // PATCOPY
	await c.callHle(G32, 'SelectObject', [hdc, oldBrush]);
	await c.callHle(G32, 'DeleteObject', [key]);
	recorders.set(hdc, {
		kind,
		hdc,
		bitmap,
		oldBitmap,
		w,
		h,
		file,
		wmf: new WmfWriter(),
		emf: new EmfWriter(),
		frame,
		description,
	});
	return hdc;
}

// turns what the engine drew into raster records and frees the DC
async function finishRecorder(c: CoverageCall, rec: Recorder): Promise<void> {
	const { hdc, w, h } = rec;
	const org = c.scratch(16);
	await c.callHle(G32, 'GetWindowOrgEx', [hdc, org]);
	await c.callHle(G32, 'GetViewportOrgEx', [hdc, org + 8]);
	const offX = c.mem.readI32(org) - c.mem.readI32(org + 8);
	const offY = c.mem.readI32(org + 4) - c.mem.readI32(org + 12);
	c.mem.heapFree(org);
	const bmi = c.scratch(44);
	c.mem.writeU32(bmi, 40);
	c.mem.writeU32(bmi + 4, w);
	c.mem.writeU32(bmi + 8, -h >>> 0);
	c.mem.writeU16(bmi + 12, 1);
	c.mem.writeU16(bmi + 14, 32);
	const buf = c.scratch(w * h * 4);
	const lines = await c.callHle(G32, 'GetDIBits', [hdc, rec.bitmap, 0, h, buf, bmi, 0]);
	const px = lines > 0 ? c.mem.readBytes(buf, w * h * 4) : new Uint8Array(0);
	c.mem.heapFree(buf);
	c.mem.heapFree(bmi);
	await c.callHle(G32, 'SelectObject', [hdc, rec.oldBitmap]);
	await c.callHle(G32, 'DeleteObject', [rec.bitmap]);
	await c.callHle(G32, 'DeleteDC', [hdc]);
	recorders.delete(hdc);
	if (px.length === 0) return;
	let [x0, y0, x1, y1] = [w, h, -1, -1];
	for (let y = 0; y < h; y++) {
		const row = y * w * 4;
		for (let x = 0; x < w; x++) {
			if (isKey(px, row + x * 4)) continue;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
		}
	}
	if (x1 < 0) return;
	const bw = x1 - x0 + 1;
	const bh = y1 - y0 + 1;
	const at = (x: number, y: number): number => ((y0 + y) * w + x0 + x) * 4;
	let holes = false;
	for (let y = 0; y < bh && !holes; y++) for (let x = 0; x < bw; x++) if (isKey(px, at(x, y))) holes = true;
	// GetDIBits gives BGRA bytes; dib24 wants 0x00RRGGBB
	const image = dib24(bw, bh, (x, y) => {
		const p = at(x, y);
		return isKey(px, p) ? 0 : (px[p + 2] << 16) | (px[p + 1] << 8) | px[p];
	});
	const dest = [x0 + offX, y0 + offY, bw, bh];
	const src = [0, 0, bw, bh];
	const out: Canvas = rec.kind === 'wmf' ? rec.wmf : rec.emf;
	if (!holes) {
		await out.dib(dest, src, image, SRCCOPY);
		return;
	}
	const mask = dib1(bw, bh, (x, y) => isKey(px, at(x, y)));
	await out.dib(dest, src, mask, SRCAND);
	await out.dib(dest, src, image, SRCPAINT);
}

// ---------------------------------------------------------------------------
// playback drivers

function emfXform(bits: Uint8Array): Xform {
	const v = dv(bits);
	const devW = v.getInt32(72, true);
	const devH = v.getInt32(76, true);
	const mmW = v.getInt32(80, true);
	const mmH = v.getInt32(84, true);
	return new Xform(
		mmW > 0 && devW > 0 ? devW / mmW : WMF_DEV_PER_MM,
		mmH > 0 && devH > 0 ? devH / mmH : WMF_DEV_PER_MM,
		false
	);
}

// maps the EMF frame onto a destination rectangle
function fitFrame(xf: Xform, bits: Uint8Array, rect: number[]): void {
	const v = dv(bits);
	let [fl, ft, fr, fb] = [24, 28, 32, 36].map((o) => v.getInt32(o, true));
	[fl, fr] = [(fl * xf.devX) / 100, (fr * xf.devX) / 100];
	[ft, fb] = [(ft * xf.devY) / 100, (fb * xf.devY) / 100];
	if (fr <= fl || fb <= ft) {
		[fl, ft, fr, fb] = [8, 12, 16, 20].map((o) => v.getInt32(o, true));
		fr += 1;
		fb += 1;
	}
	const sx = fr !== fl ? (rect[2] - rect[0]) / (fr - fl) : 1;
	const sy = fb !== ft ? (rect[3] - rect[1]) / (fb - ft) : 1;
	xf.outer = [sx, sy, rect[0] - fl * sx, rect[1] - ft * sy];
}

// the canvas a DC draws on: the metafile being recorded, or the DC itself
function canvasFor(c: CoverageCall, hdc: number): { canvas: Canvas; player: Player | null } {
	const rec = recorders.get(hdc);
	if (rec) return { canvas: rec.kind === 'wmf' ? rec.wmf : rec.emf, player: null };
	const p = new Player(c, hdc);
	return { canvas: p, player: p };
}

async function playWmf(c: CoverageCall, hdc: number, bits: Uint8Array): Promise<void> {
	const { canvas, player } = canvasFor(c, hdc);
	const it = new Interp(c, canvas, new Xform(WMF_DEV_PER_MM, WMF_DEV_PER_MM, true));
	if (player) await player.begin();
	else await canvas.saveDc();
	for (const [, r] of wmfRecords(bits)) await it.wmf(r);
	await it.releaseAll();
	if (player) await player.end();
	else await canvas.restoreDc(-1);
}

async function playEmf(c: CoverageCall, hdc: number, bits: Uint8Array, rect: number[] | null): Promise<void> {
	const { canvas, player } = canvasFor(c, hdc);
	const xf = emfXform(bits);
	if (rect) fitFrame(xf, bits, rect);
	const it = new Interp(c, canvas, xf);
	if (player) await player.begin();
	else await canvas.saveDc();
	for (const [, r] of emfRecords(bits)) await it.emf(r, player ? hdc : 0);
	await it.releaseAll();
	if (player) await player.end();
	else await canvas.restoreDc(-1);
}

const readRect = (c: CoverageCall, p: number): number[] | null =>
	p === 0 ? null : [0, 4, 8, 12].map((o) => c.mem.readI32(p + o));

// interpreters behind the HANDLETABLE pointers handed to Enum callbacks
const tables = new Map<number, Interp>();

// ---------------------------------------------------------------------------
// Windows metafiles

def(G32, ['CreateMetaFileA', 'CreateMetaFileW'], 1, async (c) => {
	const file = c.arg(0) !== 0 ? c.argStr(0) : '';
	c.ret(await createRecorder(c, 'wmf', file, null, ''));
});

def(G32, 'CloseMetaFile', 1, async (c) => {
	const rec = recorders.get(c.arg(0));
	if (!rec || rec.kind !== 'wmf') return c.fail(ERROR_INVALID_HANDLE);
	await finishRecorder(c, rec);
	const bits = rec.wmf.bits(1);
	if (rec.file && !(await writeGuestFile(c, rec.file, bits))) return c.fail(ERROR_FILE_NOT_FOUND);
	c.ret(newMeta('wmf', bits));
});

def(G32, 'DeleteMetaFile', 1, (c) => {
	if (!metaOf(c.arg(0), 'wmf')) return c.fail(ERROR_INVALID_HANDLE);
	metas.delete(c.arg(0));
	c.ok();
});

def(G32, ['GetMetaFileA', 'GetMetaFileW'], 1, async (c) => {
	const raw = await readGuestFile(c, c.argStr(0));
	if (!raw) return c.fail(ERROR_FILE_NOT_FOUND);
	const bits = wmfBits(raw);
	if (!bits) return c.fail(ERROR_INVALID_DATA);
	c.ret(newMeta('wmf', bits));
});

def(G32, ['CopyMetaFileA', 'CopyMetaFileW'], 2, async (c) => {
	const m = metaOf(c.arg(0), 'wmf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(1) !== 0 && !(await writeGuestFile(c, c.argStr(1), m.bits))) return c.fail(ERROR_FILE_NOT_FOUND);
	c.ret(newMeta('wmf', m.bits.slice()));
});

def(G32, 'GetMetaFileBitsEx', 3, (c) => {
	const m = metaOf(c.arg(0), 'wmf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(2) === 0) return c.ret(m.bits.length);
	const n = Math.min(c.arg(1), m.bits.length);
	c.mem.writeBytes(c.arg(2), m.bits.subarray(0, n));
	c.ret(n);
});

def(G32, 'SetMetaFileBitsEx', 2, (c) => {
	if (c.arg(1) === 0 || c.arg(0) < 18) return c.fail(ERROR_INVALID_DATA);
	const bits = wmfBits(c.mem.readBytes(c.arg(1), c.arg(0)));
	if (!bits) return c.fail(ERROR_INVALID_DATA);
	dv(bits).setUint16(0, 1, true); // a memory metafile now
	c.ret(newMeta('wmf', bits));
});

def(G32, 'PlayMetaFile', 2, async (c) => {
	const m = metaOf(c.arg(1), 'wmf');
	if (!m || (!recorders.has(c.arg(0)) && !c.host.gdi.getDc(c.arg(0)))) return c.fail(ERROR_INVALID_HANDLE);
	await playWmf(c, c.arg(0), m.bits);
	c.ok();
});

// METARECORD callbacks: proc(hdc, lpHTable, lpMR, nObj, lParam)
def(G32, 'EnumMetaFile', 4, async (c) => {
	const [hdc, hmf, proc, lParam] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const m = metaOf(hmf, 'wmf');
	if (!m || proc === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const nObj = Math.max(1, dv(m.bits).getUint16(10, true));
	const copy = putBytes(c, m.bits);
	const table = c.scratch(nObj * 4);
	const { canvas, player } = canvasFor(c, hdc);
	const it = new Interp(c, canvas, new Xform(WMF_DEV_PER_MM, WMF_DEV_PER_MM, true));
	if (player) it.guestTable = table;
	tables.set(table, it);
	if (player && hdc !== 0) await player.begin();
	let ok = 1;
	for (const [off] of wmfRecords(m.bits)) {
		if ((await c.callGuest(proc, [hdc, table, copy + off, nObj, lParam])) === 0) {
			ok = 0;
			break;
		}
	}
	if (player && hdc !== 0) await player.end();
	tables.delete(table);
	c.mem.heapFree(copy);
	c.mem.heapFree(table);
	c.ret(ok);
});

def(G32, 'PlayMetaFileRecord', 4, async (c) => {
	const [hdc, table, mr] = [c.arg(0), c.arg(1), c.arg(2)];
	if (mr === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const words = Math.max(3, Math.min(c.mem.readU32(mr), 0x0100_0000));
	const rec = c.mem.readBytes(mr, words * 2);
	let it = tables.get(table);
	if (!it) {
		it = new Interp(c, canvasFor(c, hdc).canvas, new Xform(WMF_DEV_PER_MM, WMF_DEV_PER_MM, true));
		if (it.canvas instanceof Player && table !== 0) it.guestTable = table;
		if (table !== 0) tables.set(table, it);
	}
	await it.wmf(rec);
	c.ok();
});

// ---------------------------------------------------------------------------
// enhanced metafiles

def(G32, ['CreateEnhMetaFileA', 'CreateEnhMetaFileW'], 4, async (c) => {
	const file = c.arg(1) !== 0 ? c.argStr(1) : '';
	const frame = readRect(c, c.arg(2));
	let desc = '';
	if (c.arg(3) !== 0) {
		const first = c.str(c.arg(3));
		const step = c.wide ? 2 : 1;
		const second = c.str(c.arg(3) + (first.length + 1) * step);
		desc = second ? `${first}\0${second}` : first;
	}
	c.ret(await createRecorder(c, 'emf', file, frame, desc));
});

def(G32, 'CloseEnhMetaFile', 1, async (c) => {
	const rec = recorders.get(c.arg(0));
	if (!rec || rec.kind !== 'emf') return c.fail(ERROR_INVALID_HANDLE);
	await finishRecorder(c, rec);
	const bits = rec.emf.bits(rec.frame, rec.description, screenSize(c));
	if (rec.file && !(await writeGuestFile(c, rec.file, bits))) return c.fail(ERROR_FILE_NOT_FOUND);
	c.ret(newMeta('emf', bits));
});

def(G32, 'DeleteEnhMetaFile', 1, (c) => {
	if (!metaOf(c.arg(0), 'emf')) return c.fail(ERROR_INVALID_HANDLE);
	metas.delete(c.arg(0));
	c.ok();
});

def(G32, ['GetEnhMetaFileA', 'GetEnhMetaFileW'], 1, async (c) => {
	const raw = await readGuestFile(c, c.argStr(0));
	if (!raw) return c.fail(ERROR_FILE_NOT_FOUND);
	const bits = emfBits(raw);
	if (!bits) return c.fail(ERROR_INVALID_DATA);
	c.ret(newMeta('emf', bits));
});

def(G32, ['CopyEnhMetaFileA', 'CopyEnhMetaFileW'], 2, async (c) => {
	const m = metaOf(c.arg(0), 'emf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(1) !== 0 && !(await writeGuestFile(c, c.argStr(1), m.bits))) return c.fail(ERROR_FILE_NOT_FOUND);
	c.ret(newMeta('emf', m.bits.slice()));
});

def(G32, 'GetEnhMetaFileHeader', 3, (c) => {
	const m = metaOf(c.arg(0), 'emf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE);
	const size = Math.min(dv(m.bits).getUint32(4, true), m.bits.length);
	if (c.arg(2) === 0) return c.ret(size);
	const n = Math.min(size, c.arg(1));
	c.mem.writeBytes(c.arg(2), m.bits.subarray(0, n));
	c.ret(n);
});

def(G32, 'GetEnhMetaFileBits', 3, (c) => {
	const m = metaOf(c.arg(0), 'emf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE);
	if (c.arg(2) === 0) return c.ret(m.bits.length);
	const n = Math.min(c.arg(1), m.bits.length);
	c.mem.writeBytes(c.arg(2), m.bits.subarray(0, n));
	c.ret(n);
});

def(G32, 'SetEnhMetaFileBits', 2, (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_DATA);
	const bits = emfBits(c.mem.readBytes(c.arg(1), c.arg(0)));
	if (!bits) return c.fail(ERROR_INVALID_DATA);
	c.ret(newMeta('emf', bits));
});

def(G32, ['GetEnhMetaFileDescriptionA', 'GetEnhMetaFileDescriptionW'], 3, (c) => {
	const m = metaOf(c.arg(0), 'emf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE, GDI_ERROR);
	const v = dv(m.bits);
	const n = v.getUint32(60, true);
	const off = v.getUint32(64, true);
	if (n === 0 || off === 0 || off + n * 2 > m.bits.length) return c.ret(0);
	if (c.arg(2) === 0) return c.ret(n);
	const count = Math.min(n, c.arg(1));
	for (let i = 0; i < count; i++) {
		const ch = v.getUint16(off + i * 2, true);
		if (c.wide) c.mem.writeU16(c.arg(2) + i * 2, ch);
		else c.mem.writeU8(c.arg(2) + i, ch < 256 ? ch : 0x3f);
	}
	c.ret(count);
});

// the palette sits in the EMR_EOF record (nPalEntries, offPalEntries)
def(G32, 'GetEnhMetaFilePaletteEntries', 3, (c) => {
	const m = metaOf(c.arg(0), 'emf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE, GDI_ERROR);
	let entries = 0;
	let at = 0;
	for (const [off, r] of emfRecords(m.bits)) {
		const v = dv(r);
		if (v.getUint32(0, true) === 14 && r.length >= 20) {
			entries = v.getUint32(8, true);
			at = off + v.getUint32(12, true);
		}
	}
	if (entries === 0 || at + entries * 4 > m.bits.length) return c.ret(0);
	if (c.arg(2) === 0) return c.ret(entries);
	const n = Math.min(entries, c.arg(1));
	c.mem.writeBytes(c.arg(2), m.bits.subarray(at, at + n * 4));
	c.ret(n);
});

def(G32, 'PlayEnhMetaFile', 3, async (c) => {
	const m = metaOf(c.arg(1), 'emf');
	if (!m || (!recorders.has(c.arg(0)) && !c.host.gdi.getDc(c.arg(0)))) return c.fail(ERROR_INVALID_HANDLE);
	await playEmf(c, c.arg(0), m.bits, readRect(c, c.arg(2)));
	c.ok();
});

// ENHMETARECORD callbacks: proc(hdc, lpHTable, lpEMR, nHandles, data)
def(G32, 'EnumEnhMetaFile', 5, async (c) => {
	const [hdc, hemf, proc, data] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const m = metaOf(hemf, 'emf');
	if (!m || proc === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const nHandles = Math.max(1, dv(m.bits).getUint16(56, true));
	const copy = putBytes(c, m.bits);
	const table = c.scratch(nHandles * 4);
	c.mem.writeU32(table, hemf);
	const xf = emfXform(m.bits);
	const rect = readRect(c, c.arg(4));
	if (rect) fitFrame(xf, m.bits, rect);
	const { canvas, player } = canvasFor(c, hdc);
	const it = new Interp(c, canvas, xf);
	if (player) it.guestTable = table;
	tables.set(table, it);
	if (player && hdc !== 0) await player.begin();
	let ok = 1;
	for (const [off] of emfRecords(m.bits)) {
		if ((await c.callGuest(proc, [hdc, table, copy + off, nHandles, data])) === 0) {
			ok = 0;
			break;
		}
	}
	if (player && hdc !== 0) await player.end();
	tables.delete(table);
	c.mem.heapFree(copy);
	c.mem.heapFree(table);
	c.ret(ok);
});

def(G32, 'PlayEnhMetaFileRecord', 4, async (c) => {
	const [hdc, table, mr] = [c.arg(0), c.arg(1), c.arg(2)];
	if (mr === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const size = Math.max(8, Math.min(c.mem.readU32(mr + 4), 0x0400_0000));
	const rec = c.mem.readBytes(mr, size);
	let it = tables.get(table);
	if (!it) {
		it = new Interp(c, canvasFor(c, hdc).canvas, new Xform(WMF_DEV_PER_MM, WMF_DEV_PER_MM, false));
		if (it.canvas instanceof Player && table !== 0) it.guestTable = table;
		if (table !== 0) tables.set(table, it);
	}
	await it.emf(rec, it.canvas instanceof Player ? hdc : 0);
	c.ok();
});

// EMF to WMF: records replayed into a WmfWriter, coordinates in the units of
// fnMapMode (.01 mm with the frame as window for the scalable modes)
def(G32, 'GetWinMetaFileBits', 5, async (c) => {
	const m = metaOf(c.arg(0), 'emf');
	if (!m) return c.fail(ERROR_INVALID_HANDLE);
	const mode = c.arg(3) >= 1 && c.arg(3) <= 8 ? c.arg(3) : 8;
	const xf = emfXform(m.bits);
	const w = new WmfWriter();
	const v = dv(m.bits);
	const frame = [24, 28, 32, 36].map((o) => v.getInt32(o, true));
	w.record(0x0103, [mode]);
	if (mode === 7 || mode === 8) {
		xf.outer = [100 / xf.devX, 100 / xf.devY, 0, 0];
		w.record(0x020b, [frame[1], frame[0]].map(clamp16));
		w.record(0x020c, [frame[3] - frame[1], frame[2] - frame[0]].map(clamp16));
	} else if (FIXED_MM[mode] !== undefined) {
		xf.outer = [1 / (FIXED_MM[mode] * xf.devX), -1 / (FIXED_MM[mode] * xf.devY), 0, 0];
	}
	const it = new Interp(c, w, xf);
	for (const [, r] of emfRecords(m.bits)) await it.emf(r, 0);
	await it.releaseAll();
	const bits = w.bits(1);
	if (c.arg(2) === 0) return c.ret(bits.length);
	if (c.arg(1) < bits.length) return c.fail(122); // ERROR_INSUFFICIENT_BUFFER
	c.mem.writeBytes(c.arg(2), bits);
	c.ret(bits.length);
});

// WMF to EMF; METAFILEPICT is { mm, xExt, yExt, hMF } with extents in .01 mm
def(G32, 'SetWinMetaFileBits', 4, async (c) => {
	if (c.arg(1) === 0) return c.fail(ERROR_INVALID_DATA);
	const bits = wmfBits(c.mem.readBytes(c.arg(1), c.arg(0)));
	if (!bits) return c.fail(ERROR_INVALID_DATA);
	const xf = new Xform(WMF_DEV_PER_MM, WMF_DEV_PER_MM, true);
	let frame: number[] | null = null;
	const p = c.arg(3);
	if (p !== 0) {
		const mm = c.mem.readI32(p);
		const xExt = c.mem.readI32(p + 4);
		const yExt = c.mem.readI32(p + 8);
		xf.setMapMode(mm);
		if ((mm === 7 || mm === 8) && xExt > 0 && yExt > 0) {
			xf.setViewportExt((xExt * xf.devX) / 100, (yExt * xf.devY) / 100);
			frame = [0, 0, xExt, yExt];
		}
	}
	const w = new EmfWriter();
	const it = new Interp(c, w, xf);
	for (const [, r] of wmfRecords(bits)) await it.wmf(r);
	await it.releaseAll();
	c.ret(newMeta('emf', w.bits(frame, '', screenSize(c))));
});

// ---------------------------------------------------------------------------
// regions from polygons: scanline spans, rows with equal spans merged into bands

function polyRects(polys: number[][], winding: boolean): number[] {
	const edges: Array<[number, number, number, number]> = [];
	let minY = Infinity;
	let maxY = -Infinity;
	for (const p of polys) {
		const n = p.length / 2;
		for (let i = 0; i < n; i++) {
			const j = (i + 1) % n;
			const [x0, y0, x1, y1] = [p[i * 2], p[i * 2 + 1], p[j * 2], p[j * 2 + 1]];
			if (y0 === y1) continue;
			edges.push([x0, y0, x1, y1]);
			minY = Math.min(minY, y0, y1);
			maxY = Math.max(maxY, y0, y1);
		}
	}
	const out: number[] = [];
	if (edges.length === 0) return out;
	let band: number[] = [];
	let bandTop = 0;
	const flush = (y: number): void => {
		for (let i = 0; i < band.length; i += 2) out.push(band[i], bandTop, band[i + 1], y);
	};
	for (let y = minY; y < maxY; y++) {
		const sy = y + 0.5;
		const xs: Array<[number, number]> = [];
		for (const [x0, y0, x1, y1] of edges) {
			if ((sy >= y0 && sy < y1) || (sy >= y1 && sy < y0)) {
				xs.push([x0 + ((sy - y0) * (x1 - x0)) / (y1 - y0), y1 > y0 ? 1 : -1]);
			}
		}
		xs.sort((a, b) => a[0] - b[0]);
		const spans: number[] = [];
		let wind = 0;
		for (let i = 0; i < xs.length; i++) {
			const before = wind;
			wind = winding ? wind + xs[i][1] : wind ^ 1;
			const inside = winding ? wind !== 0 : wind === 1;
			const was = winding ? before !== 0 : before === 1;
			if (inside && !was) spans.push(Math.round(xs[i][0]));
			else if (!inside && was) spans.push(Math.round(xs[i][0]));
		}
		const clean: number[] = [];
		for (let i = 0; i + 1 < spans.length; i += 2) if (spans[i + 1] > spans[i]) clean.push(spans[i], spans[i + 1]);
		if (clean.length !== band.length || clean.some((v, i) => v !== band[i])) {
			flush(y);
			band = clean;
			bandTop = y;
		}
	}
	flush(maxY);
	return out;
}

async function regionOf(c: CoverageCall, polys: number[][], winding: boolean): Promise<number> {
	const rects = polyRects(polys, winding);
	if (rects.length === 0) return c.callHle(G32, 'CreateRectRgn', [0, 0, 0, 0]);
	const b = rgnDataBytes(rects);
	const p = putBytes(c, b);
	const h = await c.callHle(G32, 'ExtCreateRegion', [0, b.length, p]);
	c.mem.heapFree(p);
	return h;
}

const readPolys = (c: CoverageCall, pts: number, counts: number, n: number): number[][] => {
	const polys: number[][] = [];
	let p = pts;
	for (let i = 0; i < n; i++) {
		const k = c.mem.readU32(counts + i * 4);
		if (k > 0x10_0000) break;
		const poly: number[] = [];
		for (let j = 0; j < k; j++) poly.push(c.mem.readI32(p + j * 8), c.mem.readI32(p + j * 8 + 4));
		polys.push(poly);
		p += k * 8;
	}
	return polys;
};

def(G32, 'CreatePolyPolygonRgn', 4, async (c) => {
	const [pts, counts, n, mode] = [c.arg(0), c.arg(1), c.argI(2), c.arg(3)];
	if (pts === 0 || counts === 0 || n <= 0 || (mode !== 1 && mode !== 2)) return c.fail(ERROR_INVALID_PARAMETER);
	c.ret(await regionOf(c, readPolys(c, pts, counts, n), mode === 2));
});

// ---------------------------------------------------------------------------
// paths (see the header: only segments of the calls in this pack are captured)

const PT_CLOSEFIGURE = 1;
const PT_LINETO = 2;
const PT_MOVETO = 6;

interface PathState {
	open: boolean;
	pts: number[];
	types: number[];
}
const paths = new Map<number, PathState>();

const validDc = (c: CoverageCall, hdc: number): boolean => c.host.gdi.getDc(hdc) !== undefined;

function pathAdd(c: CoverageCall, ps: PathState, hdc: number, pts: number[]): void {
	const last = ps.types.length - 1;
	if (last < 0 || ps.types[last] & PT_CLOSEFIGURE) {
		const dc = c.host.gdi.getDc(hdc);
		ps.pts.push(dc?.curX ?? 0, dc?.curY ?? 0);
		ps.types.push(PT_MOVETO);
	}
	for (let i = 0; i + 1 < pts.length; i += 2) {
		ps.pts.push(pts[i], pts[i + 1]);
		ps.types.push(PT_LINETO);
	}
}

// figures of a closed path as point lists, with their closed flags
function figures(ps: PathState): Array<{ pts: number[]; closed: boolean }> {
	const out: Array<{ pts: number[]; closed: boolean }> = [];
	for (let i = 0; i < ps.types.length; i++) {
		if ((ps.types[i] & 6) === PT_MOVETO || out.length === 0) out.push({ pts: [], closed: false });
		const f = out[out.length - 1];
		f.pts.push(ps.pts[i * 2], ps.pts[i * 2 + 1]);
		if (ps.types[i] & PT_CLOSEFIGURE) f.closed = true;
	}
	return out.filter((f) => f.pts.length >= 4);
}

// a path finished with EndPath, or a failure with ERROR_CAN_NOT_COMPLETE
function closedPath(c: CoverageCall, hdc: number, failValue = 0): PathState | null {
	const ps = paths.get(hdc);
	if (!ps || ps.open) {
		c.fail(ERROR_CAN_NOT_COMPLETE, failValue);
		return null;
	}
	return ps;
}

def(G32, 'BeginPath', 1, (c) => {
	if (!validDc(c, c.arg(0))) return c.fail(ERROR_INVALID_HANDLE);
	paths.set(c.arg(0), { open: true, pts: [], types: [] });
	c.ok();
});

def(G32, 'EndPath', 1, (c) => {
	const ps = paths.get(c.arg(0));
	if (!ps || !ps.open) return c.fail(ERROR_CAN_NOT_COMPLETE);
	ps.open = false;
	c.ok();
});

def(G32, 'AbortPath', 1, (c) => {
	if (!validDc(c, c.arg(0))) return c.fail(ERROR_INVALID_HANDLE);
	paths.delete(c.arg(0));
	c.ok();
});

def(G32, 'CloseFigure', 1, (c) => {
	const ps = paths.get(c.arg(0));
	if (!ps || !ps.open) return c.fail(ERROR_CAN_NOT_COMPLETE);
	const last = ps.types.length - 1;
	if (last >= 0) ps.types[last] |= PT_CLOSEFIGURE;
	c.ok();
});

// line from the current position to the arc start, then the arc; the current
// position ends on the arc end
def(G32, 'ArcTo', 9, async (c) => {
	const hdc = c.arg(0);
	if (!validDc(c, hdc)) return c.fail(ERROR_INVALID_HANDLE);
	const box = [c.argI(1), c.argI(2), c.argI(3), c.argI(4)];
	const dir = await c.callHle(G32, 'GetArcDirection', [hdc]);
	const pts = arcPts(box, c.argI(5), c.argI(6), c.argI(7), c.argI(8), dir !== 2);
	const ps = paths.get(hdc);
	if (ps && ps.open) {
		pathAdd(c, ps, hdc, pts);
	} else {
		await c.callHle(G32, 'LineTo', [hdc, pts[0], pts[1]]);
		const p = putPoints(c, pts);
		await c.callHle(G32, 'Polyline', [hdc, p, pts.length / 2]);
		c.mem.heapFree(p);
	}
	await c.callHle(G32, 'MoveToEx', [hdc, pts[pts.length - 2], pts[pts.length - 1], 0]);
	c.ok();
});

const strokeFigures = async (
	c: CoverageCall,
	hdc: number,
	figs: Array<{ pts: number[]; closed: boolean }>
): Promise<void> => {
	for (const f of figs) {
		const pts = f.closed ? [...f.pts, f.pts[0], f.pts[1]] : f.pts;
		const p = putPoints(c, pts);
		await c.callHle(G32, 'Polyline', [hdc, p, pts.length / 2]);
		c.mem.heapFree(p);
	}
};

const fillFigures = async (
	c: CoverageCall,
	hdc: number,
	figs: Array<{ pts: number[]; closed: boolean }>,
	outline: boolean
): Promise<void> => {
	if (figs.length === 0) return;
	const flat = figs.flatMap((f) => f.pts);
	const p = putPoints(c, flat);
	const counts = putPoints(
		c,
		figs.map((f) => f.pts.length / 2)
	);
	let oldPen = 0;
	if (!outline) oldPen = await c.callHle(G32, 'SelectObject', [hdc, await c.callHle(G32, 'GetStockObject', [8])]);
	await c.callHle(G32, 'PolyPolygon', [hdc, p, counts, figs.length]);
	if (!outline && oldPen !== 0) await c.callHle(G32, 'SelectObject', [hdc, oldPen]);
	c.mem.heapFree(p);
	c.mem.heapFree(counts);
};

def(G32, 'StrokePath', 1, async (c) => {
	const ps = closedPath(c, c.arg(0));
	if (!ps) return;
	await strokeFigures(c, c.arg(0), figures(ps));
	paths.delete(c.arg(0));
	c.ok();
});

def(G32, 'FillPath', 1, async (c) => {
	const ps = closedPath(c, c.arg(0));
	if (!ps) return;
	await fillFigures(c, c.arg(0), figures(ps), false);
	paths.delete(c.arg(0));
	c.ok();
});

def(G32, 'StrokeAndFillPath', 1, async (c) => {
	const ps = closedPath(c, c.arg(0));
	if (!ps) return;
	await fillFigures(c, c.arg(0), figures(ps), true);
	paths.delete(c.arg(0));
	c.ok();
});

// each segment becomes a closed quad as wide as the current pen
def(G32, 'WidenPath', 1, async (c) => {
	const hdc = c.arg(0);
	const ps = closedPath(c, hdc);
	if (!ps) return;
	const lp = c.scratch(16);
	const pen = await c.callHle(G32, 'GetCurrentObject', [hdc, 1]);
	const got = pen !== 0 ? await c.callHle(G32, 'GetObjectA', [pen, 16, lp]) : 0;
	const width = got ? Math.max(1, c.mem.readI32(lp + 4)) : 1;
	c.mem.heapFree(lp);
	const half = width / 2;
	const out: PathState = { open: false, pts: [], types: [] };
	for (const f of figures(ps)) {
		const pts = f.closed ? [...f.pts, f.pts[0], f.pts[1]] : f.pts;
		for (let i = 0; i + 3 < pts.length; i += 2) {
			const [x0, y0, x1, y1] = pts.slice(i, i + 4);
			const len = Math.hypot(x1 - x0, y1 - y0) || 1;
			const nx = (-(y1 - y0) / len) * half;
			const ny = ((x1 - x0) / len) * half;
			const quad = [x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny].map(Math.round);
			quad.forEach((v, k) => {
				if (k % 2 === 0) {
					out.pts.push(v, quad[k + 1]);
					out.types.push(k === 0 ? PT_MOVETO : k === 6 ? PT_LINETO | PT_CLOSEFIGURE : PT_LINETO);
				}
			});
		}
	}
	paths.set(hdc, out);
	c.ok();
});

// path points are logical; regions are in device units
async function pathRegion(c: CoverageCall, hdc: number, ps: PathState): Promise<number> {
	const org = c.scratch(16);
	await c.callHle(G32, 'GetWindowOrgEx', [hdc, org]);
	await c.callHle(G32, 'GetViewportOrgEx', [hdc, org + 8]);
	const dx = c.mem.readI32(org + 8) - c.mem.readI32(org);
	const dy = c.mem.readI32(org + 12) - c.mem.readI32(org + 4);
	c.mem.heapFree(org);
	const polys = figures(ps).map((f) => f.pts.map((v, i) => v + (i % 2 === 0 ? dx : dy)));
	const winding = (await c.callHle(G32, 'GetPolyFillMode', [hdc])) === 2;
	return regionOf(c, polys, winding);
}

def(G32, 'PathToRegion', 1, async (c) => {
	const ps = closedPath(c, c.arg(0));
	if (!ps) return;
	const rgn = await pathRegion(c, c.arg(0), ps);
	paths.delete(c.arg(0));
	c.ret(rgn);
});

def(G32, 'SelectClipPath', 2, async (c) => {
	const hdc = c.arg(0);
	const ps = closedPath(c, hdc);
	if (!ps) return;
	paths.delete(hdc);
	// nothing captured: the figures went through the engine's own handlers
	if (figures(ps).length === 0) return c.ok();
	const rgn = await pathRegion(c, hdc, ps);
	const r = await c.callHle(G32, 'ExtSelectClipRgn', [hdc, rgn, c.arg(1)]);
	await c.callHle(G32, 'DeleteObject', [rgn]);
	c.ret(r !== 0 ? 1 : 0);
});

def(G32, 'GetPath', 4, (c) => {
	const [hdc, lpPts, lpTypes, n] = [c.arg(0), c.arg(1), c.arg(2), c.argI(3)];
	const ps = closedPath(c, hdc, GDI_ERROR);
	if (!ps) return;
	const count = ps.types.length;
	if (n === 0) return c.ret(count);
	if (n < count || lpPts === 0 || lpTypes === 0) return c.fail(ERROR_INVALID_PARAMETER, GDI_ERROR);
	for (let i = 0; i < count; i++) {
		c.mem.writeU32(lpPts + i * 8, ps.pts[i * 2] >>> 0);
		c.mem.writeU32(lpPts + i * 8 + 4, ps.pts[i * 2 + 1] >>> 0);
		c.mem.writeU8(lpTypes + i, ps.types[i]);
	}
	c.ret(count);
});

// ---------------------------------------------------------------------------
// remaining gdi32 exports

// the engine's SetStretchBltMode keeps no state and reports COLORONCOLOR as the
// previous mode, so the query answers the same
def(G32, 'GetStretchBltMode', 1, (c) => c.ret(validDc(c, c.arg(0)) || recorders.has(c.arg(0)) ? 3 : 0));

let fontEnumeration = 0;
def(G32, 'SetFontEnumeration', 1, (c) => {
	const prev = fontEnumeration;
	fontEnumeration = c.arg(0);
	c.ret(prev);
});

// SetBitmapAttributes / ClearBitmapAttributes return the bitmap, NULL for a non-bitmap
const bitmapAttrs = new Map<number, number>();
def(G32, ['SetBitmapAttributes', 'ClearBitmapAttributes'], 2, async (c) => {
	const hbm = c.arg(0);
	if ((await c.callHle(G32, 'GetObjectType', [hbm])) !== 7) return c.fail(ERROR_INVALID_HANDLE);
	const cur = bitmapAttrs.get(hbm) ?? 0;
	bitmapAttrs.set(hbm, c.fn === 'SetBitmapAttributes' ? cur | c.arg(1) : cur & ~c.arg(1));
	c.ret(hbm);
});

// reads the bitmap selected into a DC as top-down BGRA
async function dcPixels(c: CoverageCall, hdc: number): Promise<{ w: number; h: number; px: Uint8Array } | null> {
	const hbm = await c.callHle(G32, 'GetCurrentObject', [hdc, 7]);
	if (hbm === 0) return null;
	const bmi = c.scratch(44);
	c.mem.writeU32(bmi, 40);
	await c.callHle(G32, 'GetDIBits', [hdc, hbm, 0, 0, 0, bmi, 0]);
	const w = c.mem.readI32(bmi + 4);
	const h = Math.abs(c.mem.readI32(bmi + 8));
	if (w <= 0 || h <= 0 || w * h > 16 * 1024 * 1024) {
		c.mem.heapFree(bmi);
		return null;
	}
	c.mem.writeU32(bmi + 8, -h >>> 0);
	c.mem.writeU16(bmi + 14, 32);
	c.mem.writeU32(bmi + 16, 0);
	const buf = c.scratch(w * h * 4);
	const lines = await c.callHle(G32, 'GetDIBits', [hdc, hbm, 0, h, buf, bmi, 0]);
	const px = c.mem.readBytes(buf, w * h * 4);
	c.mem.heapFree(buf);
	c.mem.heapFree(bmi);
	return lines > 0 ? { w, h, px } : null;
}

// lpPoint: upper-left, upper-right and lower-left corners of the destination
// parallelogram. Axis-aligned without a mask is a StretchBlt; anything else
// maps each destination pixel back to the source and draws through a mask.
def(G32, 'PlgBlt', 10, async (c) => {
	const [hdcDst, lp, hdcSrc, xs, ys, w, h, hbmMask, xm, ym] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.argI(3),
		c.argI(4),
		c.argI(5),
		c.argI(6),
		c.arg(7),
		c.argI(8),
		c.argI(9),
	];
	if (lp === 0 || w === 0 || h === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const p = [0, 4, 8, 12, 16, 20].map((o) => c.mem.readI32(lp + o));
	const [x0, y0, x1, y1, x2, y2] = p;
	if (hbmMask === 0 && y1 === y0 && x2 === x0) {
		return c.ret(
			await c.callHle(G32, 'StretchBlt', [hdcDst, x0, y0, x1 - x0, y2 - y0, hdcSrc, xs, ys, w, h, SRCCOPY])
		);
	}
	const src = await dcPixels(c, hdcSrc);
	if (!src) return c.fail(ERROR_INVALID_HANDLE);
	let mask: { w: number; h: number; px: Uint8Array } | null = null;
	if (hbmMask !== 0) {
		const mdc = await c.callHle(G32, 'CreateCompatibleDC', [0]);
		const old = await c.callHle(G32, 'SelectObject', [mdc, hbmMask]);
		mask = await dcPixels(c, mdc);
		await c.callHle(G32, 'SelectObject', [mdc, old]);
		await c.callHle(G32, 'DeleteDC', [mdc]);
	}
	// destination = p0 + u * (p1 - p0) + v * (p2 - p0), u and v in [0, 1)
	const [ax, ay, bx, by] = [x1 - x0, y1 - y0, x2 - x0, y2 - y0];
	const det = ax * by - ay * bx;
	if (det === 0) return c.ok();
	const x3 = x1 + bx;
	const y3 = y1 + by;
	const minX = Math.min(x0, x1, x2, x3);
	const minY = Math.min(y0, y1, y2, y3);
	const bw = Math.max(x0, x1, x2, x3) - minX;
	const bh = Math.max(y0, y1, y2, y3) - minY;
	if (bw <= 0 || bh <= 0 || bw * bh > 16 * 1024 * 1024) return c.ok();
	const covered = new Uint8Array(bw * bh);
	const color = new Int32Array(bw * bh);
	for (let y = 0; y < bh; y++) {
		for (let x = 0; x < bw; x++) {
			const dx = minX + x + 0.5 - x0;
			const dy = minY + y + 0.5 - y0;
			const u = (dx * by - dy * bx) / det;
			const v = (ax * dy - ay * dx) / det;
			if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
			const sx = Math.floor(xs + u * w);
			const sy = Math.floor(ys + v * h);
			if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) continue;
			if (mask) {
				const mx = Math.floor(xm + u * w);
				const my = Math.floor(ym + v * h);
				if (mx < 0 || my < 0 || mx >= mask.w || my >= mask.h) continue;
				if (mask.px[(my * mask.w + mx) * 4] === 0) continue;
			}
			const o = (sy * src.w + sx) * 4;
			covered[y * bw + x] = 1;
			color[y * bw + x] = (src.px[o + 2] << 16) | (src.px[o + 1] << 8) | src.px[o];
		}
	}
	const player = new Player(c, hdcDst);
	const area = [minX, minY, bw, bh];
	const whole = [0, 0, bw, bh];
	await player.dib(
		area,
		whole,
		dib1(bw, bh, (x, y) => covered[y * bw + x] === 0),
		SRCAND
	);
	await player.dib(
		area,
		whole,
		dib24(bw, bh, (x, y) => (covered[y * bw + x] ? color[y * bw + x] : 0)),
		SRCPAINT
	);
	c.ok();
});

// GCP_RESULTSW: lStructSize, lpOutString, lpOrder, lpDx, lpCaretPos, lpClass,
// lpGlyphs, nGlyphs, nMaxFit. Left-to-right placement, one glyph per character.
def(G32, 'GetCharacterPlacementW', 6, async (c) => {
	const [hdc, lpStr, n, maxExtent, res, flags] = [c.arg(0), c.arg(1), c.argI(2), c.argI(3), c.arg(4), c.arg(5)];
	if (lpStr === 0 || n < 0) return c.fail(ERROR_INVALID_PARAMETER);
	const text = c.mem.readWString(lpStr, n).slice(0, n);
	const sz = c.scratch(8);
	const one = c.scratch(4);
	const widths: number[] = [];
	const cache = new Map<number, number>();
	let height = 0;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		let wd = cache.get(code);
		if (wd === undefined) {
			c.mem.writeU16(one, code);
			await c.callHle(G32, 'GetTextExtentPoint32W', [hdc, one, 1, sz]);
			wd = c.mem.readI32(sz);
			height = Math.max(height, c.mem.readI32(sz + 4));
			cache.set(code, wd);
		}
		widths.push(wd);
	}
	if (text.length === 0) {
		await c.callHle(G32, 'GetTextExtentPoint32W', [hdc, one, 0, sz]);
		height = c.mem.readI32(sz + 4);
	}
	c.mem.heapFree(sz);
	c.mem.heapFree(one);
	let fit = text.length;
	const useMax = (flags & 0x0010_0000) !== 0 && maxExtent >= 0; // GCP_MAXEXTENT
	if (useMax) {
		let acc = 0;
		fit = 0;
		while (fit < widths.length && acc + widths[fit] <= maxExtent) acc += widths[fit++];
	}
	const total = widths.slice(0, fit).reduce((a, b) => a + b, 0);
	if (res !== 0) {
		const m = c.mem;
		const cap = Math.min(fit, m.readU32(res + 28) || fit);
		const outStr = m.readU32(res + 4);
		const order = m.readU32(res + 8);
		const dx = m.readU32(res + 12);
		const caret = m.readU32(res + 16);
		const cls = m.readU32(res + 20);
		const glyphs = m.readU32(res + 24);
		let pos = 0;
		for (let i = 0; i < cap; i++) {
			if (outStr) m.writeU16(outStr + i * 2, text.charCodeAt(i));
			if (order) m.writeU32(order + i * 4, i);
			if (dx) m.writeU32(dx + i * 4, widths[i]);
			if (caret) m.writeU32(caret + i * 4, pos);
			if (cls) m.writeU8(cls + i, 1); // GCPCLASS_LATIN
			if (glyphs) m.writeU16(glyphs + i * 2, text.charCodeAt(i));
			pos += widths[i];
		}
		if (outStr && cap < (m.readU32(res + 28) || 0)) m.writeU16(outStr + cap * 2, 0);
		m.writeU32(res + 28, cap);
		m.writeU32(res + 32, fit);
	}
	c.ret(((total & 0xffff) | ((height & 0xffff) << 16)) >>> 0);
});

// ScriptString* (usp10, also exported by gdi32): a left-to-right analysis with
// one SCRIPT_LOGATTR byte per character (fSoftBreak 1, fWhiteSpace 2,
// fCharStop 4, fWordStop 8)
const ssa = new Map<number, number>();
def(G32, 'ScriptStringAnalyse', 13, (c) => {
	const [pString, cString, ppssa] = [c.arg(1), c.argI(2), c.arg(12)];
	const E_INVALIDARG = 0x8007_0057;
	if (pString === 0 || cString <= 0 || ppssa === 0) return c.ret(E_INVALIDARG);
	// the character set argument -1 marks a Unicode string
	const wide = c.argI(4) === -1;
	const text = wide
		? c.mem.readWString(pString, cString).slice(0, cString)
		: c.mem.readCString(pString, cString).slice(0, cString);
	const attrs = c.mem.heapAlloc(Math.max(4, text.length), true);
	for (let i = 0; i < text.length; i++) {
		const space = /\s/.test(text[i]);
		const prevSpace = i > 0 && /\s/.test(text[i - 1]);
		let a = 4;
		if (space) a |= 2;
		if (prevSpace && !space) a |= 1 | 8;
		if (i === 0) a |= 8;
		c.mem.writeU8(attrs + i, a);
	}
	const obj = c.mem.heapAlloc(16, true);
	c.mem.writeU32(obj, attrs);
	c.mem.writeU32(obj + 4, text.length);
	ssa.set(obj, attrs);
	c.mem.writeU32(ppssa, obj);
	c.ret(0);
});
def(G32, 'ScriptString_pLogAttr', 1, (c) => c.ret(ssa.get(c.arg(0)) ?? 0));
def(G32, 'ScriptStringFree', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0x8007_0057);
	const obj = c.mem.readU32(p);
	const attrs = ssa.get(obj);
	if (attrs !== undefined) {
		c.mem.heapFree(attrs);
		c.mem.heapFree(obj);
		ssa.delete(obj);
	}
	c.mem.writeU32(p, 0);
	c.ret(0);
});

// GdiDrawStream(hdc, cb, GDI_DRAW_STREAM*): one visual style image part drawn into a
// rectangle. The stream is { 'Swrd' signature, 0, hDC, rcDest, 1, hImage, 9, rcClip, rcSrc,
// drawOption, left/right/top/bottom sizing margins, crTransparent }: a nine-grid of the
// source rectangle, corners at true size and the edges and center stretched, tiled (DS_TILE
// 2) or kept at true size (DS_TRUESIZE 0x20), blended with the premultiplied alpha
// (DS_TRANSPARENTALPHA 4), keyed on crTransparent (DS_TRANSPARENTCLR 8) or copied. Visual
// style uxtheme builds (ReactOS) draw every themed part this way; refusing it left the
// taskbar, buttons and headers unpainted. It returns 0 as those builds expect.
const DRAW_STREAM_SIZE = 96;
def(G32, 'GdiDrawStream', 3, async (c) => {
	const [cb, ds] = [c.arg(1), c.arg(2)];
	if (ds === 0 || cb !== DRAW_STREAM_SIZE) return c.ret(0);
	const m = c.mem;
	if (m.readU32(ds) !== 0x4472_7753 || m.readU32(ds + 4) !== 0 || m.readU32(ds + 28) !== 1 || m.readU32(ds + 36) !== 9) return c.ret(0);
	const hdc = m.readU32(ds + 8);
	const dst = { l: m.readI32(ds + 12), t: m.readI32(ds + 16), r: m.readI32(ds + 20), b: m.readI32(ds + 24) };
	const hImage = m.readU32(ds + 32);
	const src = { l: m.readI32(ds + 56), t: m.readI32(ds + 60), r: m.readI32(ds + 64), b: m.readI32(ds + 68) };
	const opt = m.readU32(ds + 72);
	let [ml, mr, mt, mb] = [m.readI32(ds + 76), m.readI32(ds + 80), m.readI32(ds + 84), m.readI32(ds + 88)];
	const crTransparent = m.readU32(ds + 92);
	if (dst.r < dst.l || dst.b < dst.t) return c.ret(0);
	const dw = dst.r - dst.l;
	const dh = dst.b - dst.t;
	if (ml + mr > dw) ml = mr = 0;
	if (mt + mb > dh) mt = mb = 0;
	const mode = (opt & 4) !== 0 ? 'alpha' : (opt & 8) !== 0 ? 'key' : 'copy';
	const sizing = (opt & 2) !== 0 ? 'tile' : (opt & 0x20) !== 0 ? 'true' : 'stretch';
	const hdcSrc = await c.callHle(G32, 'CreateCompatibleDC', [hdc]);
	if (hdcSrc === 0) return c.ret(0);
	const old = await c.callHle(G32, 'SelectObject', [hdcSrc, hImage]);
	const blt = async (x: number, y: number, w: number, h: number, sx: number, sy: number, sw: number, sh: number): Promise<void> => {
		if (w <= 0 || h <= 0 || sw <= 0 || sh <= 0) return;
		const X = dst.l + x;
		const Y = dst.t + y;
		if (mode === 'key') {
			await c.callHle(G32, 'GdiTransparentBlt', [hdc, X, Y, w, h, hdcSrc, sx, sy, sw, sh, crTransparent]);
		} else if (mode === 'alpha') {
			// AC_SRC_OVER, SourceConstantAlpha 255, AC_SRC_ALPHA
			await c.callHle(G32, 'GdiAlphaBlend', [hdc, X, Y, w, h, hdcSrc, sx, sy, sw, sh, 0x01ff_0000]);
		} else {
			await c.callHle(G32, 'StretchBlt', [hdc, X, Y, w, h, hdcSrc, sx, sy, sw, sh, 0x00cc_0020]);
		}
	};
	const sized = async (x: number, y: number, w: number, h: number, sx: number, sy: number, sw: number, sh: number): Promise<void> => {
		if (sizing !== 'tile') return blt(x, y, w, h, sx, sy, sw, sh);
		if (sw <= 0 || sh <= 0) return;
		for (let ty = 0; ty < h; ty += sh) {
			for (let tx = 0; tx < w; tx += sw) {
				const cw = Math.min(sw, w - tx);
				const ch = Math.min(sh, h - ty);
				await blt(x + tx, y + ty, cw, ch, sx, sy, cw, ch);
			}
		}
	};
	const sw = src.r - src.l;
	const sh = src.b - src.t;
	if (sizing === 'true') {
		await blt(0, 0, dw, dh, src.l, src.t, sw, sh);
	} else {
		await blt(0, 0, ml, mt, src.l, src.t, ml, mt);
		await blt(dw - mr, 0, mr, mt, src.r - mr, src.t, mr, mt);
		await blt(0, dh - mb, ml, mb, src.l, src.b - mb, ml, mb);
		await blt(dw - mr, dh - mb, mr, mb, src.r - mr, src.b - mb, mr, mb);
		const dcw = dw - ml - mr;
		const scw = sw - ml - mr;
		const dch = dh - mt - mb;
		const sch = sh - mt - mb;
		if (dcw > 0) {
			await sized(ml, 0, dcw, mt, src.l + ml, src.t, scw, mt);
			await sized(ml, dh - mb, dcw, mb, src.l + ml, src.b - mb, scw, mb);
		}
		if (dch > 0) {
			await sized(0, mt, ml, dch, src.l, src.t + mt, ml, sch);
			await sized(dw - mr, mt, mr, dch, src.r - mr, src.t + mt, mr, sch);
		}
		if (dcw > 0 && dch > 0) await sized(ml, mt, dcw, dch, src.l + ml, src.t + mt, scw, sch);
	}
	await c.callHle(G32, 'SelectObject', [hdcSrc, old]);
	await c.callHle(G32, 'DeleteDC', [hdcSrc]);
	c.ret(0);
});
// DdQueryDisplaySettingsUniqueness: the display mode never changes
defConst(G32, 'GdiEntry13', 0, 1);
// no WDDM adapter: LUID lookups and adapter handles are invalid, and Miracast is unsupported
const STATUS_INVALID_PARAMETER = 0xc000_000d;
defConst(
	G32,
	['D3DKMTOpenAdapterFromLuid', 'D3DKMTQueryAdapterInfo', 'D3DKMTCloseAdapter'],
	1,
	STATUS_INVALID_PARAMETER
);
defConst(G32, 'D3DKMTNetDispQueryMiracastDisplayDeviceSupport', 1, 0xc000_00bb);
