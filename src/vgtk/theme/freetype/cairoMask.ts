// Cairo 1.18.7 src/cairo-ft-font.c: _compute_xrender_bitmap_size,
// _fill_xrender_bitmap, _get_bitmap_surface and _render_glyph_outline.
// This is the FreeType output boundary, not the Pixman compositor.
import {ftOutlineGetCBox} from './ftoutln.js';
import {ftSmoothRender, type FtBitmap} from './ftsmooth.js';
import {ftMonoRender} from './ftraster.js';
import type {FtOutline} from './ttgload.js';

export interface CairoGlyphMask {
	format: 0 | 2 | 3; // Cairo ARGB32, A8, packed native-endian A1
	componentAlpha: boolean;
	width: number;
	height: number;
	stride: number;
	originX: number;
	originY: number;
	bytes: Uint8Array;
}

// _fill_xrender_bitmap / _get_bitmap_surface: the FreeType mono source
// uses MSB-first bytes; Cairo/pixman wasm32 A1 is LSB-first.
export function packCairoMono(bitmap: FtBitmap): CairoGlyphMask {
	if (bitmap.pixelMode !== 1) throw Error('Expected FreeType mono bitmap');
	const {width, rows: height} = bitmap;
	const stride = ((width + 31) & ~31) >> 3;
	const bytes = new Uint8Array(stride * height);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		if (bitmap.bytes[y * bitmap.pitch + (x >> 3)] & (128 >> (x & 7)))
			bytes[y * stride + (x >> 3)] |= 1 << (x & 7);
	}
	return {format: 3, componentAlpha: false, width, height, stride,
		originX: -bitmap.left || 0, originY: bitmap.top || 0, bytes};
}

export function expandCairoA1(mask: CairoGlyphMask): CairoGlyphMask {
	if (mask.format !== 3) throw Error('Expected packed Cairo A1 bitmap');
	const stride = (mask.width + 3) & ~3;
	const bytes = new Uint8Array(stride * mask.height);
	for (let y = 0; y < mask.height; y++) for (let x = 0; x < mask.width; x++) {
		if (mask.bytes[y * mask.stride + (x >> 3)] & (1 << (x & 7)))
			bytes[y * stride + x] = 255;
	}
	return {...mask, format: 2, stride, bytes};
}

export function cairoSmoothMask(outline: FtOutline, antialias: number, subpixelOrder: number,
	phaseX: number, phaseY: number, highPrecision = false, dropMode = 1): CairoGlyphMask {
	if (![0,1,2,3].includes(phaseX) || ![0,1,2,3].includes(phaseY))
		throw Error('Invalid glyph phase');
	const dx = phaseX * 16, dy = -phaseY * 16;
	const lcd = antialias === 3 || antialias === 6;
	const vertical = subpixelOrder === 3 || subpixelOrder === 4;
	const bgr = subpixelOrder === 2 || subpixelOrder === 4;
	const bbox = ftOutlineGetCBox(outline.points.map(p => ({x: p.x + dx, y: p.y + dy})));
	// Cairo short-circuits outlines with an empty pixel control box, before
	// FreeType's LCD padding. Empty outline itself is always the zero box.
	const width = ((bbox.xMax + 63) >> 6) - (bbox.xMin >> 6);
	const height = ((bbox.yMax + 63) >> 6) - (bbox.yMin >> 6);
	if (!width || !height) return {format: antialias === 1 ? 3 : lcd ? 0 : 2,
		componentAlpha: true, width: 0, height: 0, stride: 0, originX: 0, originY: 0, bytes: new Uint8Array()};
	if (antialias === 1) return packCairoMono(ftMonoRender(outline, highPrecision, dx, dy, dropMode));
	const ft = ftSmoothRender(outline, lcd ? vertical ? 'lcd-v' : 'lcd' : 'gray', dx, dy);
	const w = lcd && !vertical ? ft.width / 3 : ft.width;
	const h = lcd && vertical ? ft.rows / 3 : ft.rows;
	const stride = lcd ? w * 4 : (w + 3) & ~3;
	const bytes = new Uint8Array(stride * h);
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
		if (!lcd) bytes[y * stride + x] = ft.bytes[y * ft.pitch + x];
		else {
			const at = vertical ? y * 3 * ft.pitch + x : y * ft.pitch + x * 3;
			const step = vertical ? ft.pitch : 1;
			const a = ft.bytes[at], g = ft.bytes[at + step], b = ft.bytes[at + 2 * step];
			const p = y * stride + x * 4;
			bytes[p] = bgr ? a : b; bytes[p + 1] = g; bytes[p + 2] = bgr ? b : a; bytes[p + 3] = g;
		}
	}
	return {format: antialias === 3 ? 0 : 2, componentAlpha: antialias === 3,
		width: w, height: h, stride, originX: -ft.left || 0, originY: ft.top || 0, bytes};
}
