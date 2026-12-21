// Feature-flagged loader for public/vibedos-wasm/vibe-dwm.wasm (rust/crates/vibe-dwm-wasm).
// Port of pure pixel, gradient, 3D bevel, and Aero gloss compositor kernels from
// src/nt/x86hle/dwmCompositor.ts.
// Flag: localStorage['vibebox.dwmWasm'] (default ON; set to '0' to opt out).

import type { GdiSurface } from './gdi';
import { loadWasmManifest, resolveVersionedWasmUrl } from './wasmManifest';

export const DWM_WASM_FLAG = 'vibebox.dwmWasm';
export const DEFAULT_DWM_WASM_URL = '/vibedos-wasm/vibe-dwm.wasm';

export interface DwmRgbaColor {
	r: number;
	g: number;
	b: number;
	a: number;
}

export interface VibeDwmWasmExports {
	memory: WebAssembly.Memory;
	dwm_get_version: () => number;
	dwm_buf_ptr: () => number;
	dwm_buf_cap: () => number;
	dwm_lerp_color: (c0: number, c1: number, t: number) => number;
	dwm_blend_pixel: (bufW: number, bufH: number, x: number, y: number, rgba: number) => void;
	dwm_fill_rect: (
		bufW: number,
		bufH: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		rgba: number,
	) => void;
	dwm_fill_vertical_gradient: (
		bufW: number,
		bufH: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		topRgba: number,
		botRgba: number,
		cornerRadius: number,
	) => void;
	dwm_fill_horizontal_gradient: (
		bufW: number,
		bufH: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		leftRgba: number,
		rightRgba: number,
	) => void;
	dwm_stroke_rect: (
		bufW: number,
		bufH: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		rgba: number,
	) => void;
	dwm_draw_bevel_3d: (
		bufW: number,
		bufH: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		outerTL: number,
		innerTL: number,
		outerBR: number,
		innerBR: number,
	) => void;
	dwm_draw_aero_gloss_rect: (
		bufW: number,
		bufH: number,
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		topRgba: number,
		botRgba: number,
		borderRgba: number,
		cornerRadius: number,
	) => void;
}

let cachedExports: VibeDwmWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedMemView: Uint8Array | null = null;
let cachedBufPtr = 0;
let cachedBufCap = 0;
let loadPromise: Promise<VibeDwmWasmExports | null> | null = null;
let failureWarned = false;

function bindExports(ex: VibeDwmWasmExports): VibeDwmWasmExports {
	cachedExports = ex;
	cachedBufPtr = ex.dwm_buf_ptr() >>> 0;
	cachedBufCap = ex.dwm_buf_cap() >>> 0;
	cachedMemView = new Uint8Array(ex.memory.buffer);
	failureWarned = false;
	return ex;
}

function getMemView(ex: VibeDwmWasmExports): Uint8Array {
	if (!cachedMemView || cachedMemView.buffer !== ex.memory.buffer) {
		cachedMemView = new Uint8Array(ex.memory.buffer);
	}
	return cachedMemView;
}

export function isDwmWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(DWM_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

export function getDwmWasmExports(): VibeDwmWasmExports | null {
	if (!isDwmWasmEnabled()) return null;
	return cachedExports;
}

export function resetDwmWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	cachedMemView = null;
	cachedBufPtr = 0;
	cachedBufCap = 0;
	loadPromise = null;
	failureWarned = false;
}

export async function initDwmWasmFromBytes(bytes: BufferSource): Promise<VibeDwmWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	return bindExports(instance.exports as unknown as VibeDwmWasmExports);
}

export async function initDwmWasmFromUrl(
	url = DEFAULT_DWM_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibeDwmWasmExports | null> {
	if (!isDwmWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibeDwmWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-dwm.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				return bindExports(instance.exports as unknown as VibeDwmWasmExports);
			}
			return await initDwmWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-dwm.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		}
	})();
	return loadPromise;
}

function clampByte(v: number): number {
	return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

export function packDwmRgba(color: DwmRgbaColor): number {
	return (
		(clampByte(color.r) |
			(clampByte(color.g) << 8) |
			(clampByte(color.b) << 16) |
			(clampByte(color.a) << 24)) >>>
		0
	);
}

function copySubrectToWasm(
	src: Uint8ClampedArray,
	srcW: number,
	bx0: number,
	by0: number,
	bw: number,
	bh: number,
	wasmMem: Uint8Array,
	bufPtr: number,
): void {
	if (bx0 === 0 && bw === srcW) {
		const start = by0 * srcW * 4;
		const len = bw * bh * 4;
		wasmMem.set(src.subarray(start, start + len), bufPtr);
		return;
	}
	const srcStride = srcW * 4;
	const rowBytes = bw * 4;
	let srcOff = by0 * srcStride + bx0 * 4;
	let dstOff = bufPtr;
	for (let row = 0; row < bh; row++) {
		wasmMem.set(src.subarray(srcOff, srcOff + rowBytes), dstOff);
		srcOff += srcStride;
		dstOff += rowBytes;
	}
}

function copySubrectFromWasm(
	dst: Uint8ClampedArray,
	dstW: number,
	bx0: number,
	by0: number,
	bw: number,
	bh: number,
	wasmMem: Uint8Array,
	bufPtr: number,
): void {
	if (bx0 === 0 && bw === dstW) {
		const start = by0 * dstW * 4;
		const len = bw * bh * 4;
		dst.set(wasmMem.subarray(bufPtr, bufPtr + len), start);
		return;
	}
	const dstStride = dstW * 4;
	const rowBytes = bw * 4;
	let dstOff = by0 * dstStride + bx0 * 4;
	let srcOff = bufPtr;
	for (let row = 0; row < bh; row++) {
		dst.set(wasmMem.subarray(srcOff, srcOff + rowBytes), dstOff);
		dstOff += dstStride;
		srcOff += rowBytes;
	}
}

export function wasmDwmFillRect(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	color: DwmRgbaColor,
): boolean {
	const ex = getDwmWasmExports();
	if (!ex) return false;
	const fx0 = Math.floor(x0);
	const fy0 = Math.floor(y0);
	const fx1 = Math.floor(x1);
	const fy1 = Math.floor(y1);
	const bx0 = Math.max(0, fx0);
	const by0 = Math.max(0, fy0);
	const bx1 = Math.min(surface.width, fx1);
	const by1 = Math.min(surface.height, fy1);
	const bw = bx1 - bx0;
	const bh = by1 - by0;
	if (bw <= 0 || bh <= 0 || color.a <= 0) return true;
	const byteLen = bw * bh * 4;
	if (byteLen > cachedBufCap) return false;
	const mem = getMemView(ex);
	const needsRead = color.a < 255;
	if (needsRead) {
		copySubrectToWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	}
	ex.dwm_fill_rect(bw, bh, 0, 0, bw, bh, packDwmRgba(color));
	copySubrectFromWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	return true;
}

export function wasmDwmFillVerticalGradient(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	topColor: DwmRgbaColor,
	bottomColor: DwmRgbaColor,
	cornerRadius = 0,
): boolean {
	const ex = getDwmWasmExports();
	if (!ex) return false;
	const fx0 = Math.floor(x0);
	const fy0 = Math.floor(y0);
	const fx1 = Math.floor(x1);
	const fy1 = Math.floor(y1);
	if (fx1 <= fx0 || fy1 <= fy0) return true;
	const bx0 = Math.max(0, fx0);
	const by0 = Math.max(0, fy0);
	const bx1 = Math.min(surface.width, fx1);
	const by1 = Math.min(surface.height, fy1);
	const bw = bx1 - bx0;
	const bh = by1 - by0;
	if (bw <= 0 || bh <= 0) return true;
	const byteLen = bw * bh * 4;
	if (byteLen > cachedBufCap) return false;
	const mem = getMemView(ex);
	const needsRead = cornerRadius > 0 || topColor.a < 255 || bottomColor.a < 255;
	if (needsRead) {
		copySubrectToWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	}
	ex.dwm_fill_vertical_gradient(
		bw,
		bh,
		fx0 - bx0,
		fy0 - by0,
		fx1 - bx0,
		fy1 - by0,
		packDwmRgba(topColor),
		packDwmRgba(bottomColor),
		cornerRadius | 0,
	);
	copySubrectFromWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	return true;
}

export function wasmDwmFillHorizontalGradient(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	leftColor: DwmRgbaColor,
	rightColor: DwmRgbaColor,
): boolean {
	const ex = getDwmWasmExports();
	if (!ex) return false;
	const fx0 = Math.floor(x0);
	const fy0 = Math.floor(y0);
	const fx1 = Math.floor(x1);
	const fy1 = Math.floor(y1);
	if (fx1 <= fx0 || fy1 <= fy0) return true;
	const bx0 = Math.max(0, fx0);
	const by0 = Math.max(0, fy0);
	const bx1 = Math.min(surface.width, fx1);
	const by1 = Math.min(surface.height, fy1);
	const bw = bx1 - bx0;
	const bh = by1 - by0;
	if (bw <= 0 || bh <= 0) return true;
	const byteLen = bw * bh * 4;
	if (byteLen > cachedBufCap) return false;
	const mem = getMemView(ex);
	const needsRead = leftColor.a < 255 || rightColor.a < 255;
	if (needsRead) {
		copySubrectToWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	}
	ex.dwm_fill_horizontal_gradient(
		bw,
		bh,
		fx0 - bx0,
		fy0 - by0,
		fx1 - bx0,
		fy1 - by0,
		packDwmRgba(leftColor),
		packDwmRgba(rightColor),
	);
	copySubrectFromWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	return true;
}

export function wasmDwmStrokeRect(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	color: DwmRgbaColor,
): boolean {
	const ex = getDwmWasmExports();
	if (!ex) return false;
	const fx0 = Math.floor(x0);
	const fy0 = Math.floor(y0);
	const fx1 = Math.floor(x1);
	const fy1 = Math.floor(y1);
	if (fx1 <= fx0 || fy1 <= fy0 || color.a <= 0) return true;
	const bx0 = Math.max(0, fx0);
	const by0 = Math.max(0, fy0);
	const bx1 = Math.min(surface.width, fx1);
	const by1 = Math.min(surface.height, fy1);
	const bw = bx1 - bx0;
	const bh = by1 - by0;
	if (bw <= 0 || bh <= 0) return true;
	const byteLen = bw * bh * 4;
	if (byteLen > cachedBufCap) return false;
	const mem = getMemView(ex);
	copySubrectToWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	ex.dwm_stroke_rect(bw, bh, fx0 - bx0, fy0 - by0, fx1 - bx0, fy1 - by0, packDwmRgba(color));
	copySubrectFromWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	return true;
}

export function wasmDwmDrawBevel3D(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	outerTL: DwmRgbaColor,
	innerTL: DwmRgbaColor,
	outerBR: DwmRgbaColor,
	innerBR: DwmRgbaColor,
): boolean {
	const ex = getDwmWasmExports();
	if (!ex) return false;
	const fx0 = Math.floor(x0);
	const fy0 = Math.floor(y0);
	const fx1 = Math.floor(x1);
	const fy1 = Math.floor(y1);
	if (fx1 <= fx0 || fy1 <= fy0) return true;
	const bx0 = Math.max(0, fx0);
	const by0 = Math.max(0, fy0);
	const bx1 = Math.min(surface.width, fx1);
	const by1 = Math.min(surface.height, fy1);
	const bw = bx1 - bx0;
	const bh = by1 - by0;
	if (bw <= 0 || bh <= 0) return true;
	const byteLen = bw * bh * 4;
	if (byteLen > cachedBufCap) return false;
	const mem = getMemView(ex);
	copySubrectToWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	ex.dwm_draw_bevel_3d(
		bw,
		bh,
		fx0 - bx0,
		fy0 - by0,
		fx1 - bx0,
		fy1 - by0,
		packDwmRgba(outerTL),
		packDwmRgba(innerTL),
		packDwmRgba(outerBR),
		packDwmRgba(innerBR),
	);
	copySubrectFromWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	return true;
}

export function wasmDwmDrawAeroGlossRect(
	surface: GdiSurface,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	topColor: DwmRgbaColor,
	bottomColor: DwmRgbaColor,
	borderColor: DwmRgbaColor,
	cornerRadius: number,
): boolean {
	const ex = getDwmWasmExports();
	if (!ex) return false;
	const fx0 = Math.floor(x0);
	const fy0 = Math.floor(y0);
	const fx1 = Math.floor(x1);
	const fy1 = Math.floor(y1);
	if (fx1 <= fx0 || fy1 <= fy0) return true;
	const bx0 = Math.max(0, fx0);
	const by0 = Math.max(0, fy0);
	const bx1 = Math.min(surface.width, fx1);
	const by1 = Math.min(surface.height, fy1);
	const bw = bx1 - bx0;
	const bh = by1 - by0;
	if (bw <= 0 || bh <= 0) return true;
	const byteLen = bw * bh * 4;
	if (byteLen > cachedBufCap) return false;
	const mem = getMemView(ex);
	const needsRead =
		cornerRadius > 0 || topColor.a < 255 || bottomColor.a < 255 || borderColor.a < 255;
	if (needsRead) {
		copySubrectToWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	}
	ex.dwm_draw_aero_gloss_rect(
		bw,
		bh,
		fx0 - bx0,
		fy0 - by0,
		fx1 - bx0,
		fy1 - by0,
		packDwmRgba(topColor),
		packDwmRgba(bottomColor),
		packDwmRgba(borderColor),
		cornerRadius | 0,
	);
	copySubrectFromWasm(surface.rgba, surface.width, bx0, by0, bw, bh, mem, cachedBufPtr);
	return true;
}
