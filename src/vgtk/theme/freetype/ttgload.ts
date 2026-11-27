// FreeType 2.13.3 src/truetype/ttgload.c: TT_Load_Glyph_Header,
// TT_Load_Simple_Glyph, TT_Load_Composite_Glyph,
// TT_Process_Composite_Component, tt_loader_set_pp, TT_Load_Glyph.
// Unscaled, unhinted static TrueType outlines only.
import type {TTInterpreter} from './ttinterp.js';
import type {SfntFace, SfntReader} from './ttload.js';
import {ttFaceGetMetrics} from './ttmtx.js';
import {ttFaceGetLocation} from './ttpload.js';
import {ftMulFix, ftDivFix} from './ftcalc.js';

export interface FtPoint { x: number; y: number; tag: number }
export interface FtOutline {
	points: FtPoint[];
	contours: number[];
	instructions: Uint8Array;
	advance: number;
	origin: number;
	overlap: boolean;
	flags?: number;
	phantoms?: FtPoint[];
}
const ARGS_ARE_WORDS = 1, ARGS_ARE_XY_VALUES = 2, WE_HAVE_A_SCALE = 8,
	MORE_COMPONENTS = 32, WE_HAVE_AN_XY_SCALE = 64, WE_HAVE_A_2X2 = 128,
	WE_HAVE_INSTR = 256, USE_MY_METRICS = 512, OVERLAP_COMPOUND = 1024,
	SCALED_COMPONENT_OFFSET = 2048;

class Cursor {
	at = 10;
	constructor(readonly data: SfntReader) {}
	u8(): number { return this.data.u8(this.at++); }
	i8(): number { return this.data.i8(this.at++); }
	u16(): number { const v = this.data.u16(this.at); this.at += 2; return v; }
	i16(): number { const v = this.data.i16(this.at); this.at += 2; return v; }
	instructions(): Uint8Array {
		const count = this.u16();
		const result = this.data.sub(this.at, count).bytes;
		this.at += count;
		return result;
	}
}

function ttLoadSimpleGlyph(c: Cursor, count: number, result: FtOutline): void {
	let last = -1;
	for (let i = 0; i < count; i++) {
		const end = c.u16();
		if (end <= last) throw Error('Invalid contour endpoints');
		result.contours.push(end);
		last = end;
	}
	result.instructions = c.instructions();
	const n = last + 1, flags: number[] = [];
	while (flags.length < n) {
		const flag = c.u8();
		const repeat = flag & 8 ? c.u8() : 0;
		if (flags.length + repeat + 1 > n) throw Error('Invalid repeated point flag');
		for (let i = 0; i <= repeat; i++) flags.push(flag);
	}
	result.overlap = Boolean(flags[0] & 64);
	let x = 0, y = 0;
	for (const flag of flags) {
		x += flag & 2 ? c.u8() * (flag & 16 ? 1 : -1) : flag & 16 ? 0 : c.i16();
		result.points.push({x, y: 0, tag: flag & 1});
	}
	for (let i = 0; i < n; i++) {
		const flag = flags[i];
		y += flag & 4 ? c.u8() * (flag & 32 ? 1 : -1) : flag & 32 ? 0 : c.i16();
		result.points[i].y = y;
	}
}

function ttLoadCompositeGlyph(face: SfntFace, c: Cursor, result: FtOutline, stack: Set<number>, xScale: number, yScale: number, vm?: TTInterpreter): void {
	let flags = 0, first = true;
	do {
		flags = c.u16();
		const index = c.u16();
		const xyArgs = Boolean(flags & ARGS_ARE_XY_VALUES);
		const words = Boolean(flags & ARGS_ARE_WORDS);
		const arg1 = words ? (xyArgs ? c.i16() : c.u16()) : (xyArgs ? c.i8() : c.u8());
		const arg2 = words ? (xyArgs ? c.i16() : c.u16()) : (xyArgs ? c.i8() : c.u8());
		let xx = 65536, yy = 65536, xy = 0, yx = 0;
		if (flags & WE_HAVE_A_SCALE) xx = yy = c.i16() * 4;
		else if (flags & WE_HAVE_AN_XY_SCALE) { xx = c.i16() * 4; yy = c.i16() * 4; }
		else if (flags & WE_HAVE_A_2X2) { xx = c.i16() * 4; yx = c.i16() * 4; xy = c.i16() * 4; yy = c.i16() * 4; }
		const child = loadTruetypeGlyph(face, index, stack, xScale, yScale, vm);
		if (flags & USE_MY_METRICS) { result.origin = child.origin; result.advance = child.advance; result.phantoms=child.phantoms; }
		if (first && flags & OVERLAP_COMPOUND) result.overlap = true;
		first = false;
		result.overlap ||= child.overlap;
		if (!child.points.length) continue;
		const transformed = child.points.map(p => ({
			x: ftMulFix(p.x, xx) + ftMulFix(p.y, xy),
			y: ftMulFix(p.x, yx) + ftMulFix(p.y, yy), tag: p.tag,
		}));
		let dx = arg1, dy = arg2;
		if (!xyArgs) {
			const a = result.points[arg1], b = transformed[arg2];
			if (!a || !b) throw Error('Invalid composite point attachment');
			dx = a.x - b.x; dy = a.y - b.y;
		} else if ((flags & SCALED_COMPONENT_OFFSET) && (xx !== 65536 || yy !== 65536 || xy || yx)) {
			// FT_Hypot (CORDIC) is not yet ported. Never approximate it.
			throw Error('Scaled composite offset not implemented');
		} else {
			dx = ftMulFix(dx, xScale);
			dy = ftMulFix(dy, yScale);
			if(vm && (flags&4))dy=(dy+32)&-64;
		}
		const base = result.points.length;
		for (const point of transformed) result.points.push({x: point.x + dx, y: point.y + dy, tag: point.tag});
		for (const end of child.contours) result.contours.push(base + end);
	} while (flags & MORE_COMPONENTS);
	if (flags & WE_HAVE_INSTR) result.instructions = c.instructions();
}

function loadTruetypeGlyph(face: SfntFace, glyph: number, stack: Set<number>, xScale: number, yScale: number, vm?: TTInterpreter): FtOutline {
	if (stack.has(glyph) || stack.size >= 64) throw Error('Recursive TrueType composite');
	stack.add(glyph);
	try {
		const data = ttFaceGetLocation(face, glyph), metrics = ttFaceGetMetrics(face, glyph);
		const result: FtOutline = {points: [], contours: [], instructions: new Uint8Array(),
			advance: metrics.advance, origin: -metrics.bearing, overlap: false};
		const count = data.bytes.length ? data.i16(0) : 0;
		const origin = (data.bytes.length ? data.i16(2) : 0) - metrics.bearing;
		result.origin = ftMulFix(origin, xScale);
		result.advance = ftMulFix(origin + metrics.advance, xScale) - result.origin;
		const p3x=vm?.grayClearType?Math.trunc(metrics.advance/2):0;
		const rawPhantoms:FtPoint[]=[{x:origin,y:0,tag:0},{x:origin+metrics.advance,y:0,tag:0},
			{x:p3x,y:face.typoAscender,tag:0},{x:p3x,y:face.typoDescender,tag:0}];
		if(vm)result.phantoms=rawPhantoms.map(p=>({...p,x:ftMulFix(p.x,xScale),y:ftMulFix(p.y,yScale)}));
		if (!count) return result;
		const c = new Cursor(data);
		if (count > 0) {
			ttLoadSimpleGlyph(c, count, result);
			const raw=result.points.map(p=>({...p}));
			for (const point of result.points) {
				point.x = ftMulFix(point.x, xScale);
				point.y = ftMulFix(point.y, yScale);
			}
			if(vm){
				const points=[...result.points,...result.phantoms!.map(p=>({...p}))];
				vm.hint(points,[...raw,...rawPhantoms],result.contours,result.instructions);
				if(!vm.backward)result.phantoms=points.slice(-4);
			}
		} else if (count === -1) {
			ttLoadCompositeGlyph(face, c, result, stack, xScale, yScale, vm);
			if(vm&&result.instructions.length&&result.points.length){
				for(const p of result.points)p.tag&=~24;
				const points=[...result.points,...result.phantoms!.map(p=>({...p}))];
				vm.hint(points,points.map(p=>({...p})),result.contours,result.instructions,true);
				if(!vm.backward)result.phantoms=points.slice(-4);
			}
		}
		else throw Error('Invalid TrueType contour count');
		if(vm&&result.phantoms){result.origin=result.phantoms[0].x;result.advance=result.phantoms[1].x-result.origin;}
		return result;
	} finally { stack.delete(glyph); }
}

export function ttLoadGlyph(face: SfntFace, glyph: number, xScale = 65536, yScale = xScale): FtOutline {
	const result = loadTruetypeGlyph(face, glyph, new Set(), xScale, yScale);
	// TT_Load_Glyph translates the whole recursively loaded outline once.
	for (const point of result.points) point.x -= result.origin;
	return result;
}

// FT_Request_Metrics (src/base/ftobjs.c), nominal size in 26.6 pixels.
// FT_LOAD_NO_HINTING selects the unrounded size metrics in ttdriver.c.
export function ttNominalScale(face: SfntFace, pixelSize26: number): number {
	if (!Number.isSafeInteger(pixelSize26) || pixelSize26 < 64 || pixelSize26 > 0xffff * 64)
		throw Error('Invalid FreeType nominal pixel size');
	return ftDivFix(pixelSize26, face.unitsPerEm);
}

// Native v40 hinted loader. The interpreter must be prepared for the size and mode.
export function ttLoadHintedGlyph(face:SfntFace,glyph:number,vm:TTInterpreter):FtOutline {
	vm.beginGlyph();
	const g=loadTruetypeGlyph(face,glyph,new Set(),vm.scale,vm.scale,vm);
	for(const p of g.points)p.x-=g.origin;
	g.flags=vm.outlineFlags()|(g.overlap?64:0);
	return g;
}
