// Feature-flagged loader for public/vibedos-wasm/vibe-font.wasm (rust/crates/vibe-font-wasm).
// Port of glyph outline bounds, scanline coverage rasterization, mono dropout control,
// and bitmap glyph scaling from src/nt/fontEngine.ts.
// Flag: localStorage['vibebox.fontWasm'] (default ON; set to '0' to opt out).

import type { BitmapGlyph, GlyphOutline, GlyphTransform, RasterGlyph } from './fontEngine';
import { loadWasmManifest, resolveVersionedWasmUrl } from './x86hle/wasmManifest';

export const FONT_WASM_FLAG = 'vibebox.fontWasm';
export const DEFAULT_FONT_WASM_URL = '/vibedos-wasm/vibe-font.wasm';

export interface VibeFontWasmExports {
	memory: WebAssembly.Memory;
	font_get_version: () => number;
	font_max_points: () => number;
	font_max_contours: () => number;
	font_max_pixels: () => number;
	font_bitmap_bits_cap: () => number;
	font_xs_ptr: () => number;
	font_ys_ptr: () => number;
	font_on_ptr: () => number;
	font_ends_ptr: () => number;
	font_bitmap_bits_ptr: () => number;
	font_alpha_ptr: () => number;
	font_out_ptr: () => number;
	font_outline_bounds: (
		nPts: number,
		scale: number,
		xx: number,
		xy: number,
		yx: number,
		yy: number,
	) => number;
	font_rasterize_outline: (
		nPts: number,
		nContours: number,
		scale: number,
		xx: number,
		xy: number,
		yx: number,
		yy: number,
		mono: number,
		embolden: number,
	) => number;
	font_bitmap_glyph_to_raster: (
		gw: number,
		gh: number,
		gleft: number,
		gtop: number,
		bitsLen: number,
		scale: number,
		embolden: number,
		shear: number,
	) => number;
}

interface CachedWasmViews {
	ex: VibeFontWasmExports;
	buf: ArrayBuffer;
	maxPoints: number;
	maxContours: number;
	maxPixels: number;
	bitsCap: number;
	alphaPtr: number;
	xs: Float32Array;
	ys: Float32Array;
	on: Uint8Array;
	ends: Uint16Array;
	bits: Uint8Array;
	memU8: Uint8Array;
	outI32: Int32Array;
}

let cachedExports: VibeFontWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedViews: CachedWasmViews | null = null;
let loadPromise: Promise<VibeFontWasmExports | null> | null = null;
let failureWarned = false;

function buildViews(ex: VibeFontWasmExports): CachedWasmViews {
	const buf = ex.memory.buffer;
	const maxPoints = ex.font_max_points() >>> 0;
	const maxContours = ex.font_max_contours() >>> 0;
	const maxPixels = ex.font_max_pixels() >>> 0;
	const bitsCap = ex.font_bitmap_bits_cap() >>> 0;
	const xsPtr = ex.font_xs_ptr() >>> 0;
	const ysPtr = ex.font_ys_ptr() >>> 0;
	const onPtr = ex.font_on_ptr() >>> 0;
	const endsPtr = ex.font_ends_ptr() >>> 0;
	const bitsPtr = ex.font_bitmap_bits_ptr() >>> 0;
	const alphaPtr = ex.font_alpha_ptr() >>> 0;
	const outPtr = ex.font_out_ptr() >>> 0;
	return {
		ex,
		buf,
		maxPoints,
		maxContours,
		maxPixels,
		bitsCap,
		alphaPtr,
		xs: new Float32Array(buf, xsPtr, maxPoints),
		ys: new Float32Array(buf, ysPtr, maxPoints),
		on: new Uint8Array(buf, onPtr, maxPoints),
		ends: new Uint16Array(buf, endsPtr, maxContours),
		bits: new Uint8Array(buf, bitsPtr, bitsCap),
		memU8: new Uint8Array(buf),
		outI32: new Int32Array(buf, outPtr, 4),
	};
}

function getViews(): CachedWasmViews | null {
	if (!isFontWasmEnabled()) return null;
	const ex = cachedExports;
	if (!ex) return null;
	if (!cachedViews || cachedViews.ex !== ex || cachedViews.buf !== ex.memory.buffer) {
		cachedViews = buildViews(ex);
	}
	return cachedViews;
}

export function isFontWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(FONT_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

export function getFontWasmExports(): VibeFontWasmExports | null {
	if (!isFontWasmEnabled()) return null;
	return cachedExports;
}

export function resetFontWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	cachedViews = null;
	loadPromise = null;
	failureWarned = false;
}

export async function initFontWasmFromBytes(bytes: BufferSource): Promise<VibeFontWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	cachedExports = instance.exports as unknown as VibeFontWasmExports;
	cachedViews = buildViews(cachedExports);
	failureWarned = false;
	return cachedExports;
}

export async function initFontWasmFromUrl(
	url = DEFAULT_FONT_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibeFontWasmExports | null> {
	if (!isFontWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibeFontWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-font.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				cachedExports = instance.exports as unknown as VibeFontWasmExports;
				cachedViews = buildViews(cachedExports);
				failureWarned = false;
				return cachedExports;
			}
			return await initFontWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-font.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		}
	})();
	return loadPromise;
}

export function wasmOutlineBounds(
	o: GlyphOutline,
	scale: number,
	tf: GlyphTransform,
): { left: number; top: number; right: number; bottom: number } | undefined {
	const v = getViews();
	if (!v) return undefined;
	const nPts = o.xs.length;
	if (nPts === 0 || nPts > v.maxPoints || o.ys.length < nPts) return undefined;
	v.xs.set(o.xs);
	v.ys.set(o.ys);
	const ok = v.ex.font_outline_bounds(nPts >>> 0, scale, tf.xx, tf.xy, tf.yx, tf.yy);
	if (ok === 0) return undefined;
	return {
		left: v.outI32[0],
		right: v.outI32[1],
		top: v.outI32[2],
		bottom: v.outI32[3],
	};
}

export function wasmRasterizeOutline(
	o: GlyphOutline,
	scale: number,
	tf: GlyphTransform,
	mono: boolean,
	embolden: number,
): RasterGlyph | undefined {
	const v = getViews();
	if (!v) return undefined;
	const nPts = o.xs.length;
	const nContours = o.ends.length;
	if (
		nPts === 0 ||
		nPts > v.maxPoints ||
		nContours > v.maxContours ||
		o.ys.length < nPts ||
		o.on.length < nPts ||
		embolden < 0
	) {
		return undefined;
	}
	v.xs.set(o.xs);
	v.ys.set(o.ys);
	v.on.set(o.on);
	v.ends.set(o.ends);
	const ok = v.ex.font_rasterize_outline(
		nPts >>> 0,
		nContours >>> 0,
		scale,
		tf.xx,
		tf.xy,
		tf.yx,
		tf.yy,
		mono ? 1 : 0,
		embolden | 0,
	);
	if (ok === 0) return undefined;
	const w = v.outI32[0];
	const h = v.outI32[1];
	const left = v.outI32[2];
	const top = v.outI32[3];
	const alpha = v.memU8.slice(v.alphaPtr, v.alphaPtr + w * h);
	return { w, h, left, top, alpha };
}

export function wasmBitmapGlyphToRaster(
	g: BitmapGlyph,
	scale: number,
	embolden: number,
	shear: number,
): RasterGlyph | undefined {
	const v = getViews();
	if (!v) return undefined;
	if (g.bits.byteLength > v.bitsCap || embolden < 0) return undefined;
	v.bits.set(g.bits);
	const ok = v.ex.font_bitmap_glyph_to_raster(
		g.w | 0,
		g.h | 0,
		g.left | 0,
		g.top | 0,
		g.bits.byteLength >>> 0,
		scale,
		embolden | 0,
		shear,
	);
	if (ok === 0) return undefined;
	const w = v.outI32[0];
	const h = v.outI32[1];
	const left = v.outI32[2];
	const top = v.outI32[3];
	const alpha = v.memU8.slice(v.alphaPtr, v.alphaPtr + w * h);
	return { w, h, left, top, alpha };
}
