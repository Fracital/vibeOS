// Loader for public/vibedos-wasm/vibe-gdi.wasm (rust/crates/vibe-gdi-wasm).
// Default: ON. Opt out with setGdiWasmEnabled(false) or
// globalThis.__VIBE_GDI_WASM__ = false.

import type { GdiRect } from './gdi';

export interface VibeGdiWasmExports {
	memory: WebAssembly.Memory;
	gdi_alloc_i32: (len: number) => number;
	gdi_free_i32: (ptr: number, len: number) => void;
	gdi_combine_rect_sets_wasm: (
		src1Ptr: number,
		src1Count: number,
		src2Ptr: number,
		src2Count: number,
		mode: number,
		outPtr: number,
		outCap: number,
	) => number;
	gdi_region_complexity_wasm: (count: number) => number;
	gdi_rects_bbox_wasm: (rectsPtr: number, count: number, outPtr: number) => number;
	gdi_scratch_u32_ptr: (minLen: number) => number;
	gdi_scratch_pts_ptr: (minLen: number) => number;
	gdi_hatch_fill_rect_wasm: (
		fbPtr: number,
		fbLen: number,
		stride: number,
		bandY: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		hatch: number,
		fgRgba: number,
		bgRgba: number,
		opaque: number,
	) => void;
	gdi_bresenham_line_wasm: (
		fbPtr: number,
		fbLen: number,
		stride: number,
		bandY: number,
		clipL: number,
		clipT: number,
		clipR: number,
		clipB: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		rgba: number,
		width: number,
		excludeEnd: number,
	) => void;
	gdi_polyline_wasm: (
		fbPtr: number,
		fbLen: number,
		stride: number,
		bandY: number,
		clipL: number,
		clipT: number,
		clipR: number,
		clipB: number,
		ptsPtr: number,
		ptsCount: number,
		rgba: number,
		width: number,
		closed: number,
	) => void;
	gdi_ellipse_wasm: (
		fbPtr: number,
		fbLen: number,
		stride: number,
		bandY: number,
		clipL: number,
		clipT: number,
		clipR: number,
		clipB: number,
		l: number,
		t: number,
		r: number,
		b: number,
		brushRgba: number,
		hasBrush: number,
		penRgba: number,
		hasPen: number,
	) => void;
	gdi_round_rect_wasm: (
		fbPtr: number,
		fbLen: number,
		stride: number,
		bandY: number,
		clipL: number,
		clipT: number,
		clipR: number,
		clipB: number,
		l: number,
		t: number,
		r: number,
		b: number,
		elW: number,
		elH: number,
		brushRgba: number,
		hasBrush: number,
		penRgba: number,
		hasPen: number,
	) => void;
	gdi_fill_polygon_wasm: (
		fbPtr: number,
		fbLen: number,
		stride: number,
		bandY: number,
		clipL: number,
		clipT: number,
		clipR: number,
		clipB: number,
		ptsPtr: number,
		ptsCount: number,
		brushStyle: number,
		hatch: number,
		fgRgba: number,
		bgRgba: number,
		opaque: number,
	) => void;
}

let cachedExports: VibeGdiWasmExports | null = null;
let wasmEnabled = true;
let failureWarned = false;

export function setGdiWasmEnabled(enabled: boolean): void {
	wasmEnabled = enabled;
}

export function isGdiWasmEnabled(): boolean {
	const g = globalThis as { __VIBE_GDI_WASM__?: boolean };
	if (g.__VIBE_GDI_WASM__ === false) return false;
	if (g.__VIBE_GDI_WASM__ === true) return true;
	return wasmEnabled;
}

export function isGdiWasmReady(): boolean {
	return cachedExports !== null;
}

export function getGdiWasmExports(): VibeGdiWasmExports | null {
	if (!isGdiWasmEnabled()) return null;
	return cachedExports;
}

export function resetGdiWasmForTest(): void {
	cachedExports = null;
	wasmEnabled = true;
	failureWarned = false;
}

export async function initGdiWasmFromBytes(bytes: ArrayBuffer | Uint8Array): Promise<VibeGdiWasmExports> {
	const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const { instance } = await WebAssembly.instantiate(buf as BufferSource, {});
	cachedExports = instance.exports as unknown as VibeGdiWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initGdiWasmFromUrl(url = '/vibedos-wasm/vibe-gdi.wasm'): Promise<VibeGdiWasmExports | null> {
	if (!isGdiWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	try {
		const res = await fetch(url);
		if (!res.ok) {
			if (!failureWarned) {
				failureWarned = true;
				console.warn(`[vibe-gdi.wasm] HTTP ${res.status} loading ${url}, falling back to TS`);
			}
			return null;
		}
		if (
			typeof WebAssembly.instantiateStreaming === 'function' &&
			res.headers?.get?.('content-type')?.includes('application/wasm')
		) {
			const { instance } = await WebAssembly.instantiateStreaming(res, {});
			cachedExports = instance.exports as unknown as VibeGdiWasmExports;
			failureWarned = false;
			return cachedExports;
		}
		return await initGdiWasmFromBytes(await res.arrayBuffer());
	} catch (err) {
		if (!failureWarned) {
			failureWarned = true;
			const msg = err instanceof Error ? err.message : String(err);
			console.warn(`[vibe-gdi.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
		}
		return null;
	}
}

function packRects(ex: VibeGdiWasmExports, rects: ReadonlyArray<GdiRect>): { ptr: number; len: number } {
	const count = rects.length;
	if (count === 0) return { ptr: 0, len: 0 };
	const len = count * 4;
	const ptr = ex.gdi_alloc_i32(len) >>> 0;
	const view = new Int32Array(ex.memory.buffer, ptr, len);
	for (let i = 0; i < count; i++) {
		const r = rects[i];
		const base = i * 4;
		view[base] = r.left | 0;
		view[base + 1] = r.top | 0;
		view[base + 2] = r.right | 0;
		view[base + 3] = r.bottom | 0;
	}
	return { ptr, len };
}

function unpackRects(ex: VibeGdiWasmExports, ptr: number, count: number): GdiRect[] {
	if (count === 0) return [];
	const view = new Int32Array(ex.memory.buffer, ptr, count * 4);
	const out: GdiRect[] = new Array(count);
	for (let i = 0; i < count; i++) {
		const base = i * 4;
		out[i] = {
			left: view[base],
			top: view[base + 1],
			right: view[base + 2],
			bottom: view[base + 3],
		};
	}
	return out;
}

export function wasmGdiCombineRectSets(
	src1: ReadonlyArray<GdiRect>,
	src2: ReadonlyArray<GdiRect>,
	mode: number,
): GdiRect[] | undefined {
	const ex = getGdiWasmExports();
	if (!ex) return undefined;

	const s1 = packRects(ex, src1);
	const s2 = packRects(ex, src2);
	const initialCap = Math.max(16, (src1.length + src2.length) * 4);
	let outCap = initialCap;
	let outLen = outCap * 4;
	let outPtr = ex.gdi_alloc_i32(outLen) >>> 0;
	try {
		const n = ex.gdi_combine_rect_sets_wasm(
			s1.ptr,
			src1.length,
			s2.ptr,
			src2.length,
			mode | 0,
			outPtr,
			outCap,
		) >>> 0;
		if (n === 0) return [];
		if (n > outCap) {
			ex.gdi_free_i32(outPtr, outLen);
			outCap = n;
			outLen = n * 4;
			outPtr = ex.gdi_alloc_i32(outLen) >>> 0;
			ex.gdi_combine_rect_sets_wasm(
				s1.ptr,
				src1.length,
				s2.ptr,
				src2.length,
				mode | 0,
				outPtr,
				outCap,
			);
		}
		return unpackRects(ex, outPtr, n);
	} finally {
		if (outPtr !== 0) ex.gdi_free_i32(outPtr, outLen);
		if (s2.ptr !== 0) ex.gdi_free_i32(s2.ptr, s2.len);
		if (s1.ptr !== 0) ex.gdi_free_i32(s1.ptr, s1.len);
	}
}

export function wasmGdiRegionComplexity(count: number): number | undefined {
	const ex = getGdiWasmExports();
	if (!ex) return undefined;
	return ex.gdi_region_complexity_wasm(count >>> 0) | 0;
}

export function wasmGdiRectsBoundingBox(
	rects: ReadonlyArray<GdiRect>,
): { bbox: GdiRect; complexity: number } | undefined {
	const ex = getGdiWasmExports();
	if (!ex) return undefined;
	const r = packRects(ex, rects);
	const outPtr = ex.gdi_alloc_i32(4) >>> 0;
	try {
		const complexity = ex.gdi_rects_bbox_wasm(r.ptr, rects.length, outPtr) | 0;
		const out = new Int32Array(ex.memory.buffer, outPtr, 4);
		return {
			bbox: { left: out[0], top: out[1], right: out[2], bottom: out[3] },
			complexity,
		};
	} finally {
		ex.gdi_free_i32(outPtr, 4);
		if (r.ptr !== 0) ex.gdi_free_i32(r.ptr, r.len);
	}
}

function stageBandIn(
	ex: VibeGdiWasmExports,
	dstU32: Uint32Array,
	stride: number,
	bandY0: number,
	bandY1: number,
): { ptr: number; start: number; len: number } | null {
	if (bandY0 >= bandY1 || stride <= 0) return null;
	const start = bandY0 * stride;
	const len = (bandY1 - bandY0) * stride;
	if (start < 0 || start + len > dstU32.length || len === 0) return null;
	const ptr = ex.gdi_scratch_u32_ptr(len) >>> 0;
	if (ptr === 0) return null;
	new Uint32Array(ex.memory.buffer, ptr, len).set(dstU32.subarray(start, start + len));
	return { ptr, start, len };
}

function stageBandOut(
	ex: VibeGdiWasmExports,
	dstU32: Uint32Array,
	staged: { ptr: number; start: number; len: number },
): void {
	dstU32.set(new Uint32Array(ex.memory.buffer, staged.ptr, staged.len), staged.start);
}

export function wasmGdiHatchFillRect(
	dstU32: Uint32Array,
	stride: number,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	hatch: number,
	fgRgba: number,
	bgRgba: number,
	opaque: boolean,
): boolean {
	const ex = getGdiWasmExports();
	if (!ex || typeof ex.gdi_hatch_fill_rect_wasm !== 'function') return false;
	const staged = stageBandIn(ex, dstU32, stride, y0, y1);
	if (!staged) return false;
	ex.gdi_hatch_fill_rect_wasm(
		staged.ptr,
		staged.len,
		stride | 0,
		y0 | 0,
		x0 | 0,
		y0 | 0,
		x1 | 0,
		y1 | 0,
		hatch | 0,
		fgRgba >>> 0,
		bgRgba >>> 0,
		opaque ? 1 : 0,
	);
	stageBandOut(ex, dstU32, staged);
	return true;
}

export function wasmGdiBresenhamLine(
	dstU32: Uint32Array,
	stride: number,
	clip: GdiRect,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	rgba: number,
	width: number,
	excludeEnd: boolean,
): boolean {
	const ex = getGdiWasmExports();
	if (!ex || typeof ex.gdi_bresenham_line_wasm !== 'function') return false;
	const pad = Math.max(1, width | 0);
	const bandY0 = Math.max(clip.top, Math.min(y0 | 0, y1 | 0) - pad);
	const bandY1 = Math.min(clip.bottom, Math.max(y0 | 0, y1 | 0) + pad + 1);
	if (bandY0 >= bandY1) return true;
	const staged = stageBandIn(ex, dstU32, stride, bandY0, bandY1);
	if (!staged) return false;
	ex.gdi_bresenham_line_wasm(
		staged.ptr,
		staged.len,
		stride | 0,
		bandY0 | 0,
		clip.left | 0,
		clip.top | 0,
		clip.right | 0,
		clip.bottom | 0,
		x0 | 0,
		y0 | 0,
		x1 | 0,
		y1 | 0,
		rgba >>> 0,
		width | 0,
		excludeEnd ? 1 : 0,
	);
	stageBandOut(ex, dstU32, staged);
	return true;
}

export function wasmGdiPolyline(
	dstU32: Uint32Array,
	stride: number,
	clip: GdiRect,
	pts: ReadonlyArray<{ x: number; y: number }>,
	rgba: number,
	width: number,
	closed: boolean,
): boolean {
	const ex = getGdiWasmExports();
	if (!ex || typeof ex.gdi_polyline_wasm !== 'function' || pts.length < 2) return false;
	let minY = pts[0].y | 0;
	let maxY = minY;
	for (let i = 1; i < pts.length; i++) {
		const py = pts[i].y | 0;
		if (py < minY) minY = py;
		if (py > maxY) maxY = py;
	}
	const pad = Math.max(1, width | 0);
	const bandY0 = Math.max(clip.top, minY - pad);
	const bandY1 = Math.min(clip.bottom, maxY + pad + 1);
	if (bandY0 >= bandY1) return true;

	const ptsPtr = ex.gdi_scratch_pts_ptr(pts.length * 2) >>> 0;
	if (ptsPtr === 0) return false;
	const staged = stageBandIn(ex, dstU32, stride, bandY0, bandY1);
	if (!staged) return false;

	const ptsView = new Int32Array(ex.memory.buffer, ptsPtr, pts.length * 2);
	for (let i = 0; i < pts.length; i++) {
		ptsView[i * 2] = pts[i].x | 0;
		ptsView[i * 2 + 1] = pts[i].y | 0;
	}
	ex.gdi_polyline_wasm(
		staged.ptr,
		staged.len,
		stride | 0,
		bandY0 | 0,
		clip.left | 0,
		clip.top | 0,
		clip.right | 0,
		clip.bottom | 0,
		ptsPtr,
		pts.length,
		rgba >>> 0,
		width | 0,
		closed ? 1 : 0,
	);
	stageBandOut(ex, dstU32, staged);
	return true;
}

export function wasmGdiEllipse(
	dstU32: Uint32Array,
	stride: number,
	clip: GdiRect,
	l: number,
	t: number,
	r: number,
	b: number,
	brushRgba: number | null,
	penRgba: number | null,
): boolean {
	const ex = getGdiWasmExports();
	if (!ex || typeof ex.gdi_ellipse_wasm !== 'function') return false;
	const y0 = Math.max(clip.top, t | 0);
	const y1 = Math.min(clip.bottom, b | 0);
	if (y0 >= y1 || Math.max(clip.left, l | 0) >= Math.min(clip.right, r | 0)) return true;
	if (brushRgba === null && penRgba === null) return true;
	const staged = stageBandIn(ex, dstU32, stride, y0, y1);
	if (!staged) return false;
	ex.gdi_ellipse_wasm(
		staged.ptr,
		staged.len,
		stride | 0,
		y0 | 0,
		clip.left | 0,
		clip.top | 0,
		clip.right | 0,
		clip.bottom | 0,
		l | 0,
		t | 0,
		r | 0,
		b | 0,
		(brushRgba ?? 0) >>> 0,
		brushRgba !== null ? 1 : 0,
		(penRgba ?? 0) >>> 0,
		penRgba !== null ? 1 : 0,
	);
	stageBandOut(ex, dstU32, staged);
	return true;
}

export function wasmGdiRoundRect(
	dstU32: Uint32Array,
	stride: number,
	clip: GdiRect,
	l: number,
	t: number,
	r: number,
	b: number,
	elWidth: number,
	elHeight: number,
	brushRgba: number | null,
	penRgba: number | null,
): boolean {
	const ex = getGdiWasmExports();
	if (!ex || typeof ex.gdi_round_rect_wasm !== 'function') return false;
	const y0 = Math.max(clip.top, t | 0);
	const y1 = Math.min(clip.bottom, b | 0);
	if (y0 >= y1 || Math.max(clip.left, l | 0) >= Math.min(clip.right, r | 0)) return true;
	if (brushRgba === null && penRgba === null) return true;
	const staged = stageBandIn(ex, dstU32, stride, y0, y1);
	if (!staged) return false;
	ex.gdi_round_rect_wasm(
		staged.ptr,
		staged.len,
		stride | 0,
		y0 | 0,
		clip.left | 0,
		clip.top | 0,
		clip.right | 0,
		clip.bottom | 0,
		l | 0,
		t | 0,
		r | 0,
		b | 0,
		elWidth | 0,
		elHeight | 0,
		(brushRgba ?? 0) >>> 0,
		brushRgba !== null ? 1 : 0,
		(penRgba ?? 0) >>> 0,
		penRgba !== null ? 1 : 0,
	);
	stageBandOut(ex, dstU32, staged);
	return true;
}

export function wasmGdiFillPolygon(
	dstU32: Uint32Array,
	stride: number,
	clip: GdiRect,
	pts: ReadonlyArray<{ x: number; y: number }>,
	brushStyle: number,
	hatch: number,
	fgRgba: number,
	bgRgba: number,
	opaque: boolean,
): boolean {
	const ex = getGdiWasmExports();
	if (!ex || typeof ex.gdi_fill_polygon_wasm !== 'function' || pts.length < 3) return false;
	let minY = pts[0].y | 0;
	let maxY = minY;
	for (let i = 1; i < pts.length; i++) {
		const py = pts[i].y | 0;
		if (py < minY) minY = py;
		if (py > maxY) maxY = py;
	}
	const yStart = Math.max(clip.top, minY);
	const yEnd = Math.min(clip.bottom - 1, maxY);
	if (yStart > yEnd) return true;

	const ptsPtr = ex.gdi_scratch_pts_ptr(pts.length * 2) >>> 0;
	if (ptsPtr === 0) return false;
	const staged = stageBandIn(ex, dstU32, stride, yStart, yEnd + 1);
	if (!staged) return false;

	const ptsView = new Int32Array(ex.memory.buffer, ptsPtr, pts.length * 2);
	for (let i = 0; i < pts.length; i++) {
		ptsView[i * 2] = pts[i].x | 0;
		ptsView[i * 2 + 1] = pts[i].y | 0;
	}
	ex.gdi_fill_polygon_wasm(
		staged.ptr,
		staged.len,
		stride | 0,
		yStart | 0,
		clip.left | 0,
		clip.top | 0,
		clip.right | 0,
		clip.bottom | 0,
		ptsPtr,
		pts.length,
		brushStyle | 0,
		hatch | 0,
		fgRgba >>> 0,
		bgRgba >>> 0,
		opaque ? 1 : 0,
	);
	stageBandOut(ex, dstU32, staged);
	return true;
}
