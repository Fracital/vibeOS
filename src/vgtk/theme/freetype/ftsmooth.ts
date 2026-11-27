// FreeType 2.13.3 src/smooth/ftsmooth.c: ft_smooth_render,
// ft_smooth_raster_overlap/lcd/lcdv. The staged build uses Harmony
// subpixel geometry (-21, 0, 21), not the ClearType FIR filter.
import {grayRaster} from './ftgrays.js';
import {ftOutlineGetCBox} from './ftoutln.js';
import type {FtOutline, FtPoint} from './ttgload.js';

export interface FtBitmap {
	width: number;
	rows: number;
	pitch: number;
	left: number;
	top: number;
	pixelMode: 1 | 2 | 5 | 6; // FT_PIXEL_MODE_MONO, GRAY, LCD, LCD_V
	bytes: Uint8Array;
}

function translate(points: readonly FtPoint[], x: number, y: number): FtPoint[] {
	return points.map(p => ({x: p.x + x, y: p.y + y, tag: p.tag}));
}

// ft_glyphslot_preset_bitmap (ftobjs.c), gray and Harmony LCD modes.
export function ftSmoothRender(outline: FtOutline, mode: 'gray' | 'lcd' | 'lcd-v' = 'gray',
	dx = 0, dy = 0): FtBitmap {
	const points = translate(outline.points, dx, dy);
	const bbox = ftOutlineGetCBox(points);
	if (mode === 'lcd') { bbox.xMin -= 21; bbox.xMax += 21; }
	if (mode === 'lcd-v') { bbox.yMin -= 21; bbox.yMax += 21; }
	const left = bbox.xMin >> 6, bottom = bbox.yMin >> 6;
	const right = (bbox.xMax + 63) >> 6, top = (bbox.yMax + 63) >> 6;
	const width = right - left, height = top - bottom;
	const shifted = translate(points, -64 * left, -64 * bottom);
	if (mode === 'gray') {
		let bytes: Uint8Array;
		if (outline.overlap) {
			// ft_smooth_overlap_spans averages 4x4 samples, rounding each
			// sample before accumulation and saturating 256 to 255.
			const over = grayRaster(shifted.map(p => ({x: p.x * 4, y: p.y * 4, tag: p.tag})),
				outline.contours, width * 4, height * 4);
			bytes = new Uint8Array(width * height);
			for (let y = 0; y < height * 4; y++) for (let x = 0; x < width * 4; x++) {
				const index = (y >> 2) * width + (x >> 2);
				const sum = bytes[index] + ((over[y * width * 4 + x] + 8) >> 4);
				bytes[index] = sum - (sum >> 8);
			}
		} else bytes = grayRaster(shifted, outline.contours, width, height);
		return {width, rows: height, pitch: width, left, top, pixelMode: 2, bytes};
	}
	const pixelWidth = mode === 'lcd' ? width * 3 : width;
	const rows = mode === 'lcd-v' ? height * 3 : height;
	const pitch = mode === 'lcd' ? (pixelWidth + 3) & ~3 : pixelWidth;
	const bytes = new Uint8Array(pitch * rows);
	for (let channel = 0; channel < 3; channel++) {
		const shift = 21 * (1 - channel);
		const sub = grayRaster(translate(shifted, mode === 'lcd' ? shift : 0, mode === 'lcd-v' ? -shift : 0),
			outline.contours, width, height);
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			const offset = mode === 'lcd' ? y * pitch + 3 * x + channel : (3 * y + channel) * pitch + x;
			bytes[offset] = sub[y * width + x];
		}
	}
	return {width: pixelWidth, rows, pitch, left, top, pixelMode: mode === 'lcd' ? 5 : 6, bytes};
}
