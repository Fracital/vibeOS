// Loader and SIMD128 dispatch helpers for public/vibedos-wasm/vibe-surface.wasm
// (rust/crates/vibe-surface-wasm).
// Default: ON. Opt out with setSurfaceWasmEnabled(false) or
// globalThis.__VIBE_SURFACE_WASM__ = false.

export interface VibeSurfaceWasmExports {
	memory: WebAssembly.Memory;
	surface_scratch_u32_ptr: (minLen: number) => number;
	surface_scratch2_u32_ptr: (minLen: number) => number;
	surface_dib32_bgra_to_rgba_inplace: (
		bufPtr: number,
		span: number,
		rows: number,
		flipY: number,
		forceOpaque: number,
	) => number;
	surface_dib32_to_rgba_blit: (
		srcPtr: number,
		srcStride: number,
		srcH: number,
		srcX: number,
		srcY: number,
		dstPtr: number,
		dstStride: number,
		dstX: number,
		dstY: number,
		spanW: number,
		spanH: number,
		topDown: number,
		forceOpaque: number,
	) => number;
	surface_srccopy_opaque_inplace: (bufPtr: number, count: number) => number;
	surface_compose_over: (
		dstPtr: number,
		dstStride: number,
		dstX: number,
		dstY: number,
		srcPtr: number,
		srcStride: number,
		srcX: number,
		srcY: number,
		spanW: number,
		spanH: number,
		constAlpha: number,
		useSrcAlpha: number,
		preserveDstAlpha: number,
	) => number;
	surface_pixels_equal: (aPtr: number, bPtr: number, count: number) => number;
	surface_memfill32: (dstPtr: number, count: number, value: number) => number;
	surface_srgb8_to_linear16_lut: (srcPtr: number, dstRgba64Ptr: number, lut16Ptr: number, count: number) => number;
	surface_rgba64_lerp_round: (
		srcAPtr: number,
		srcBPtr: number,
		dstPtr: number,
		count: number,
		weightA: number,
		weightB: number,
	) => number;
	surface_fb_resize: (width: number, height: number) => number;
	surface_fb_ptr: () => number;
	surface_fb_byte_len: () => number;
	surface_fb_width: () => number;
	surface_fb_height: () => number;
	surface_fb_generation: () => number;
	surface_fb_dirty_l: () => number;
	surface_fb_dirty_t: () => number;
	surface_fb_dirty_r: () => number;
	surface_fb_dirty_b: () => number;
	surface_fb_mark_dirty: (l: number, t: number, r: number, b: number) => void;
	surface_fb_clear_dirty: () => void;
}

export interface WasmFramebufferView {
	rgba: Uint8ClampedArray;
	ptr: number;
	byteLen: number;
	width: number;
	height: number;
	generation: number;
	dirty: { left: number; top: number; right: number; bottom: number };
}

export interface SurfaceWasmStats {
	dibDirectCalls: number;
	dibDirectPixels: number;
	syncDibCalls: number;
	syncDibPixels: number;
	srccopyCalls: number;
	srccopyPixels: number;
	composeCalls: number;
	composePixels: number;
}

// Minimum pixel count where standalone WASM SIMD128 beats the JS loop after
// staging copy overhead. Tuned empirically on Node 24 / V8:
// - Contiguous blits (single TypedArray.set in/out) win starting at 4,096 px (64x64).
// - Non-contiguous sub-rects require per-row subarray/set calls, so stay in TS below
//   32,768 px or narrow spans (< 256 px wide).
export const SURFACE_WASM_DIB_MIN_PIXELS = 4096;
export const SURFACE_WASM_DIB_SUBRECT_MIN_PIXELS = 32768;
export const SURFACE_WASM_DIB_SUBRECT_MIN_SPAN = 256;
export const SURFACE_WASM_SRCCOPY_MIN_PIXELS = 16384;
export const SURFACE_WASM_COMPOSE_MIN_PIXELS = 2048;

let cachedExports: VibeSurfaceWasmExports | null = null;
let cachedMemBuf: ArrayBuffer | null = null;
let cachedMemU32: Uint32Array | null = null;
let cachedFbBuf: ArrayBuffer | null = null;
let cachedFbGen = -1;
let cachedFbPtr = 0;
let cachedFbView: Uint8ClampedArray | null = null;
let wasmEnabled = true;
let failureWarned = false;

const stats: SurfaceWasmStats = {
	dibDirectCalls: 0,
	dibDirectPixels: 0,
	syncDibCalls: 0,
	syncDibPixels: 0,
	srccopyCalls: 0,
	srccopyPixels: 0,
	composeCalls: 0,
	composePixels: 0,
};

function getMemU32(ex: VibeSurfaceWasmExports): Uint32Array {
	const buf = ex.memory.buffer;
	if (cachedMemBuf !== buf || cachedMemU32 === null) {
		cachedMemBuf = buf;
		cachedMemU32 = new Uint32Array(buf);
	}
	return cachedMemU32;
}

export function setSurfaceWasmEnabled(enabled: boolean): void {
	wasmEnabled = enabled;
}

export function isSurfaceWasmEnabled(): boolean {
	const g = globalThis as { __VIBE_SURFACE_WASM__?: boolean };
	if (g.__VIBE_SURFACE_WASM__ === false) return false;
	if (g.__VIBE_SURFACE_WASM__ === true) return true;
	return wasmEnabled;
}

export function isSurfaceWasmReady(): boolean {
	return cachedExports !== null;
}

export function getSurfaceWasmExports(): VibeSurfaceWasmExports | null {
	if (!isSurfaceWasmEnabled()) return null;
	return cachedExports;
}

export function getSurfaceWasmStats(): Readonly<SurfaceWasmStats> {
	return { ...stats };
}

export function resetSurfaceWasmStats(): void {
	stats.dibDirectCalls = 0;
	stats.dibDirectPixels = 0;
	stats.syncDibCalls = 0;
	stats.syncDibPixels = 0;
	stats.srccopyCalls = 0;
	stats.srccopyPixels = 0;
	stats.composeCalls = 0;
	stats.composePixels = 0;
}

export function resetSurfaceWasmForTest(): void {
	cachedExports = null;
	cachedMemBuf = null;
	cachedMemU32 = null;
	cachedFbBuf = null;
	cachedFbGen = -1;
	cachedFbPtr = 0;
	cachedFbView = null;
	wasmEnabled = true;
	failureWarned = false;
	resetSurfaceWasmStats();
}

/**
 * Returns a zero-copy `Uint8ClampedArray` view over the WASM-owned 16-byte-aligned
 * composed RGBA8888 framebuffer (`surface_fb_ptr`, `surface_fb_byte_len`).
 * Automatically re-slices whenever `ex.memory.buffer` grows or `surface_fb_generation()`
 * advances on resize so callers never hold a detached or stale view.
 */
export function getWasmFramebufferView(): WasmFramebufferView | null {
	const ex = getSurfaceWasmExports();
	if (!ex || typeof ex.surface_fb_ptr !== 'function') return null;
	const ptr = ex.surface_fb_ptr() >>> 0;
	const byteLen = ex.surface_fb_byte_len() >>> 0;
	const width = ex.surface_fb_width() >>> 0;
	const height = ex.surface_fb_height() >>> 0;
	if (ptr === 0 || byteLen === 0 || width === 0 || height === 0) return null;
	const generation = ex.surface_fb_generation() >>> 0;
	const buf = ex.memory.buffer;
	if (
		cachedFbView === null ||
		cachedFbBuf !== buf ||
		cachedFbGen !== generation ||
		cachedFbPtr !== ptr ||
		cachedFbView.byteLength !== byteLen
	) {
		cachedFbBuf = buf;
		cachedFbGen = generation;
		cachedFbPtr = ptr;
		cachedFbView = new Uint8ClampedArray(buf, ptr, byteLen);
	}
	return {
		rgba: cachedFbView,
		ptr,
		byteLen,
		width,
		height,
		generation,
		dirty: {
			left: ex.surface_fb_dirty_l() | 0,
			top: ex.surface_fb_dirty_t() | 0,
			right: ex.surface_fb_dirty_r() | 0,
			bottom: ex.surface_fb_dirty_b() | 0,
		},
	};
}

export function initSurfaceWasmFromBytesSync(bytes: ArrayBuffer | Uint8Array): VibeSurfaceWasmExports {
	const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const mod = new WebAssembly.Module(buf as BufferSource);
	const instance = new WebAssembly.Instance(mod, {});
	cachedExports = instance.exports as unknown as VibeSurfaceWasmExports;
	cachedMemBuf = null;
	cachedMemU32 = null;
	failureWarned = false;
	return cachedExports;
}

export async function initSurfaceWasmFromBytes(bytes: ArrayBuffer | Uint8Array): Promise<VibeSurfaceWasmExports> {
	const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const { instance } = await WebAssembly.instantiate(buf as BufferSource, {});
	cachedExports = instance.exports as unknown as VibeSurfaceWasmExports;
	cachedMemBuf = null;
	cachedMemU32 = null;
	failureWarned = false;
	return cachedExports;
}

export async function initSurfaceWasmFromUrl(
	url = '/vibedos-wasm/vibe-surface.wasm',
): Promise<VibeSurfaceWasmExports | null> {
	if (!isSurfaceWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	try {
		const res = await fetch(url);
		if (!res.ok) {
			if (!failureWarned) {
				failureWarned = true;
				console.warn(`[vibe-surface.wasm] HTTP ${res.status} loading ${url}, falling back to TS`);
			}
			return null;
		}
		if (
			typeof WebAssembly.instantiateStreaming === 'function' &&
			res.headers?.get?.('content-type')?.includes('application/wasm')
		) {
			const { instance } = await WebAssembly.instantiateStreaming(res, {});
			cachedExports = instance.exports as unknown as VibeSurfaceWasmExports;
			cachedMemBuf = null;
			cachedMemU32 = null;
			failureWarned = false;
			return cachedExports;
		}
		return await initSurfaceWasmFromBytes(await res.arrayBuffer());
	} catch (err) {
		if (!failureWarned) {
			failureWarned = true;
			const msg = err instanceof Error ? err.message : String(err);
			console.warn(`[vibe-surface.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
		}
		return null;
	}
}

/**
 * Fused 32bpp BGRA/BGRX guest DIBSection -> RGBA8888 surface blit via SIMD128 WASM.
 * Handles both `bitBltFromDibDirect` (`forceOpaque = true`) and `syncDibSectionBitmap`
 * (`forceOpaque = false`), including top-down, bottom-up, and arbitrary sub-rects.
 * Returns `true` when executed in WASM, `false` to fall back to TypeScript.
 */
export function wasmSurfaceDib32ToRgbaBlit(
	srcU32: Uint32Array,
	srcBaseU32: number,
	srcStrideU32: number,
	srcH: number,
	srcCol0: number,
	srcRow0: number,
	dstU32: Uint32Array,
	dstStrideU32: number,
	dstCol0: number,
	dstRow0: number,
	span: number,
	rows: number,
	topDown: boolean,
	forceOpaque: boolean,
): boolean {
	const total = span * rows;
	if (total < SURFACE_WASM_DIB_MIN_PIXELS) return false;
	const fullSrcContig = span === srcStrideU32 && srcCol0 === 0;
	const fullDstContig = span === dstStrideU32 && dstCol0 === 0;
	if (
		(!fullSrcContig || !fullDstContig) &&
		(total < SURFACE_WASM_DIB_SUBRECT_MIN_PIXELS || span < SURFACE_WASM_DIB_SUBRECT_MIN_SPAN)
	) {
		return false;
	}
	const ex = getSurfaceWasmExports();
	if (!ex) return false;

	const ptr = ex.surface_scratch_u32_ptr(total) >>> 0;
	if (ptr === 0) return false;
	const scratchOff = ptr >>> 2;
	const wasmU32 = getMemU32(ex);

	if (fullSrcContig && topDown) {
		const sOff = srcBaseU32 + srcRow0 * srcStrideU32;
		wasmU32.set(srcU32.subarray(sOff, sOff + total), scratchOff);
		ex.surface_dib32_bgra_to_rgba_inplace(ptr, span, rows, 0, forceOpaque ? 1 : 0);
	} else if (fullSrcContig && !topDown) {
		const firstMemRow = srcH - 1 - (srcRow0 + rows - 1);
		const sOff = srcBaseU32 + firstMemRow * srcStrideU32;
		wasmU32.set(srcU32.subarray(sOff, sOff + total), scratchOff);
		ex.surface_dib32_bgra_to_rgba_inplace(ptr, span, rows, 1, forceOpaque ? 1 : 0);
	} else {
		// Sub-rect: pack rows in top-down destination order so WASM transforms flat in 1 pass.
		for (let r = 0; r < rows; r++) {
			const sRow = srcRow0 + r;
			const memRow = topDown ? sRow : srcH - 1 - sRow;
			const sOff = srcBaseU32 + memRow * srcStrideU32 + srcCol0;
			wasmU32.set(srcU32.subarray(sOff, sOff + span), scratchOff + r * span);
		}
		ex.surface_dib32_bgra_to_rgba_inplace(ptr, span, rows, 0, forceOpaque ? 1 : 0);
	}

	const outU32 = getMemU32(ex);
	if (fullDstContig) {
		dstU32.set(outU32.subarray(scratchOff, scratchOff + total), dstRow0 * dstStrideU32);
	} else {
		for (let r = 0; r < rows; r++) {
			const dOff = (dstRow0 + r) * dstStrideU32 + dstCol0;
			const rOff = scratchOff + r * span;
			dstU32.set(outU32.subarray(rOff, rOff + span), dOff);
		}
	}

	if (forceOpaque) {
		stats.dibDirectCalls += 1;
		stats.dibDirectPixels += total;
	} else {
		stats.syncDibCalls += 1;
		stats.syncDibPixels += total;
	}
	return true;
}

/**
 * Window-DC SRCCOPY with opaque alpha fold (`dst = src | 0xff00_0000`) via SIMD128 WASM.
 * Returns `true` when executed in WASM, `false` to fall back to TypeScript.
 */
export function wasmSurfaceSrccopyOpaque(
	srcU32: Uint32Array,
	srcStrideU32: number,
	srcCol0: number,
	srcRow0: number,
	dstU32: Uint32Array,
	dstStrideU32: number,
	dstCol0: number,
	dstRow0: number,
	span: number,
	rows: number,
): boolean {
	const total = span * rows;
	if (total < SURFACE_WASM_SRCCOPY_MIN_PIXELS) return false;
	const ex = getSurfaceWasmExports();
	if (!ex) return false;

	const ptr = ex.surface_scratch_u32_ptr(total) >>> 0;
	if (ptr === 0) return false;
	const scratchOff = ptr >>> 2;
	const wasmU32 = getMemU32(ex);

	if (span === srcStrideU32 && srcCol0 === 0) {
		const sOff = srcRow0 * srcStrideU32;
		wasmU32.set(srcU32.subarray(sOff, sOff + total), scratchOff);
	} else {
		for (let r = 0; r < rows; r++) {
			const sOff = (srcRow0 + r) * srcStrideU32 + srcCol0;
			wasmU32.set(srcU32.subarray(sOff, sOff + span), scratchOff + r * span);
		}
	}

	ex.surface_srccopy_opaque_inplace(ptr, total);

	const outU32 = getMemU32(ex);
	if (span === dstStrideU32 && dstCol0 === 0) {
		dstU32.set(outU32.subarray(scratchOff, scratchOff + total), dstRow0 * dstStrideU32);
	} else {
		for (let r = 0; r < rows; r++) {
			const dOff = (dstRow0 + r) * dstStrideU32 + dstCol0;
			const rOff = scratchOff + r * span;
			dstU32.set(outU32.subarray(rOff, rOff + span), dOff);
		}
	}

	stats.srccopyCalls += 1;
	stats.srccopyPixels += total;
	return true;
}

/**
 * 1:1 window surface and layered `prcDirty` Porter-Duff source-over composition via WASM.
 * Returns `true` when executed in WASM, `false` to fall back to TypeScript.
 */
export function wasmSurfaceComposeOver(
	dstU32: Uint32Array,
	dstStrideU32: number,
	dstCol0: number,
	dstRow0: number,
	srcU32: Uint32Array,
	srcStrideU32: number,
	srcCol0: number,
	srcRow0: number,
	span: number,
	rows: number,
	constAlpha: number,
	useSrcAlpha: boolean,
	preserveDstAlpha: boolean,
): boolean {
	const total = span * rows;
	if (total < SURFACE_WASM_COMPOSE_MIN_PIXELS) return false;
	const ex = getSurfaceWasmExports();
	if (!ex) return false;

	const dstPtr = ex.surface_scratch_u32_ptr(total) >>> 0;
	const srcPtr = ex.surface_scratch2_u32_ptr(total) >>> 0;
	if (dstPtr === 0 || srcPtr === 0) return false;
	const dstScratchOff = dstPtr >>> 2;
	const srcScratchOff = srcPtr >>> 2;
	const wasmU32 = getMemU32(ex);

	if (span === dstStrideU32 && dstCol0 === 0) {
		const dOff = dstRow0 * dstStrideU32;
		wasmU32.set(dstU32.subarray(dOff, dOff + total), dstScratchOff);
	} else {
		for (let r = 0; r < rows; r++) {
			const dOff = (dstRow0 + r) * dstStrideU32 + dstCol0;
			wasmU32.set(dstU32.subarray(dOff, dOff + span), dstScratchOff + r * span);
		}
	}

	if (span === srcStrideU32 && srcCol0 === 0) {
		const sOff = srcRow0 * srcStrideU32;
		wasmU32.set(srcU32.subarray(sOff, sOff + total), srcScratchOff);
	} else {
		for (let r = 0; r < rows; r++) {
			const sOff = (srcRow0 + r) * srcStrideU32 + srcCol0;
			wasmU32.set(srcU32.subarray(sOff, sOff + span), srcScratchOff + r * span);
		}
	}

	ex.surface_compose_over(
		dstPtr,
		span,
		0,
		0,
		srcPtr,
		span,
		0,
		0,
		span,
		rows,
		constAlpha & 0xff,
		useSrcAlpha ? 1 : 0,
		preserveDstAlpha ? 1 : 0,
	);

	const outU32 = getMemU32(ex);
	if (span === dstStrideU32 && dstCol0 === 0) {
		dstU32.set(outU32.subarray(dstScratchOff, dstScratchOff + total), dstRow0 * dstStrideU32);
	} else {
		for (let r = 0; r < rows; r++) {
			const dOff = (dstRow0 + r) * dstStrideU32 + dstCol0;
			const rOff = dstScratchOff + r * span;
			dstU32.set(outU32.subarray(rOff, rOff + span), dOff);
		}
	}

	stats.composeCalls += 1;
	stats.composePixels += total;
	return true;
}
