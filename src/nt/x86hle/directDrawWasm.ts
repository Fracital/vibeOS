// Loader for public/vibedos-wasm/vibe-ddraw.wasm (rust/crates/vibe-ddraw-wasm).
// Default: ON. Opt out with setDirectDrawWasmEnabled(false) or
// globalThis.__VIBE_DDRAW_WASM__ = false.

import type { DdBlitOptions, DdBlitSurface, DdPixelFormat, DdRect } from './directDraw';
import type { GuestMemory } from './memory';

export interface VibeDdWasmExports {
	memory: WebAssembly.Memory;
	dd_alloc: (len: number) => number;
	dd_free: (ptr: number, len: number) => void;
	dd_alloc_u32: (len: number) => number;
	dd_free_u32: (ptr: number, len: number) => void;
	dd_alloc_i32: (len: number) => number;
	dd_free_i32: (ptr: number, len: number) => void;
	dd_pixel_format_for_bpp_wasm: (bpp: number, outPfPtr: number) => void;
	dd_codec_to_rgb_wasm: (
		raw: number,
		bpp: number,
		rMask: number,
		gMask: number,
		bMask: number,
		palPtr: number,
		hasPal: number,
	) => number;
	dd_codec_from_rgb_wasm: (
		rgb: number,
		bpp: number,
		rMask: number,
		gMask: number,
		bMask: number,
		palPtr: number,
		hasPal: number,
	) => number;
	dd_blit_wasm: (
		memPtr: number,
		memLen: number,
		paramsPtr: number,
		dstPalPtr: number,
		srcPalPtr: number,
		outRectPtr: number,
	) => number;
	dd_fill_wasm: (
		memPtr: number,
		memLen: number,
		dstWidth: number,
		dstHeight: number,
		dstPitch: number,
		dstPixelAddr: number,
		dstBpp: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		raw: number,
		outRectPtr: number,
	) => number;
}

let cachedExports: VibeDdWasmExports | null = null;
let wasmEnabled = true;
let failureWarned = false;

export function setDirectDrawWasmEnabled(enabled: boolean): void {
	wasmEnabled = enabled;
}

export function isDirectDrawWasmEnabled(): boolean {
	const g = globalThis as { __VIBE_DDRAW_WASM__?: boolean };
	if (g.__VIBE_DDRAW_WASM__ === false) return false;
	if (g.__VIBE_DDRAW_WASM__ === true) return true;
	return wasmEnabled;
}

export function isDirectDrawWasmReady(): boolean {
	return cachedExports !== null;
}

export function getDirectDrawWasmExports(): VibeDdWasmExports | null {
	if (!isDirectDrawWasmEnabled()) return null;
	return cachedExports;
}

export function resetDirectDrawWasmForTest(): void {
	cachedExports = null;
	wasmEnabled = true;
	failureWarned = false;
}

export async function initDirectDrawWasmFromBytes(bytes: ArrayBuffer | Uint8Array): Promise<VibeDdWasmExports> {
	const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	const { instance } = await WebAssembly.instantiate(buf as BufferSource, {});
	cachedExports = instance.exports as unknown as VibeDdWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initDirectDrawWasmFromUrl(url = '/vibedos-wasm/vibe-ddraw.wasm'): Promise<VibeDdWasmExports | null> {
	if (!isDirectDrawWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	try {
		const res = await fetch(url);
		if (!res.ok) {
			if (!failureWarned) {
				failureWarned = true;
				console.warn(`[vibe-ddraw.wasm] HTTP ${res.status} loading ${url}, falling back to TS`);
			}
			return null;
		}
		if (
			typeof WebAssembly.instantiateStreaming === 'function' &&
			res.headers?.get?.('content-type')?.includes('application/wasm')
		) {
			const { instance } = await WebAssembly.instantiateStreaming(res, {});
			cachedExports = instance.exports as unknown as VibeDdWasmExports;
			failureWarned = false;
			return cachedExports;
		}
		return await initDirectDrawWasmFromBytes(await res.arrayBuffer());
	} catch (err) {
		if (!failureWarned) {
			failureWarned = true;
			const msg = err instanceof Error ? err.message : String(err);
			console.warn(`[vibe-ddraw.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
		}
		return null;
	}
}

export function wasmDdPixelFormatForBpp(bpp: number): DdPixelFormat | null {
	const ex = getDirectDrawWasmExports();
	if (!ex) return null;
	const outPtr = ex.dd_alloc_u32(4) >>> 0;
	try {
		ex.dd_pixel_format_for_bpp_wasm(bpp >>> 0, outPtr);
		const out = new Uint32Array(ex.memory.buffer, outPtr, 4);
		return { bpp: out[0], rMask: out[1], gMask: out[2], bMask: out[3] };
	} finally {
		ex.dd_free_u32(outPtr, 4);
	}
}

function withOptionalPalette<T>(
	ex: VibeDdWasmExports,
	pal: Uint32Array | null,
	fn: (ptr: number, hasPal: number) => T,
): T {
	if (!pal) return fn(0, 0);
	const ptr = ex.dd_alloc_u32(256) >>> 0;
	try {
		const view = new Uint32Array(ex.memory.buffer, ptr, 256);
		view.fill(0);
		view.set(pal.length > 256 ? pal.subarray(0, 256) : pal);
		return fn(ptr, 1);
	} finally {
		ex.dd_free_u32(ptr, 256);
	}
}

export function wasmDdCodecToRgb(raw: number, pf: DdPixelFormat, palette: Uint32Array | null): number | null {
	const ex = getDirectDrawWasmExports();
	if (!ex) return null;
	return withOptionalPalette(
		ex,
		palette,
		(palPtr, hasPal) =>
			ex.dd_codec_to_rgb_wasm(raw >>> 0, pf.bpp >>> 0, pf.rMask >>> 0, pf.gMask >>> 0, pf.bMask >>> 0, palPtr, hasPal) >>> 0,
	);
}

export function wasmDdCodecFromRgb(rgb: number, pf: DdPixelFormat, palette: Uint32Array | null): number | null {
	const ex = getDirectDrawWasmExports();
	if (!ex) return null;
	return withOptionalPalette(
		ex,
		palette,
		(palPtr, hasPal) =>
			ex.dd_codec_from_rgb_wasm(rgb >>> 0, pf.bpp >>> 0, pf.rMask >>> 0, pf.gMask >>> 0, pf.bMask >>> 0, palPtr, hasPal) >>> 0,
	);
}

function writeBackDirtyRect(
	mem: Pick<GuestMemory, 'u8'>,
	wasmMem: Uint8Array,
	memPtr: number,
	base: number,
	dst: DdBlitSurface,
	out: DdRect,
): void {
	const bppBytes = dst.pf.bpp === 15 ? 2 : dst.pf.bpp >>> 3;
	if (bppBytes <= 0 || dst.pitch <= 0 || out.right <= out.left || out.bottom <= out.top) {
		return;
	}
	const leftByte = Math.max(0, out.left) * bppBytes;
	const rightByte = Math.min(dst.width, out.right) * bppBytes;
	const rowCopyLen = rightByte - leftByte;
	if (rowCopyLen <= 0) return;

	const top = Math.max(0, out.top);
	const bottom = Math.min(dst.height, out.bottom);
	const dstRelBase = dst.pixelAddr - base;
	for (let y = top; y < bottom; y++) {
		const rowOff = y * dst.pitch + leftByte;
		const srcOff = memPtr + dstRelBase + rowOff;
		const dstOff = dst.pixelAddr + rowOff;
		mem.u8.set(wasmMem.subarray(srcOff, srcOff + rowCopyLen), dstOff);
	}
}

function surfaceSpan(s: DdBlitSurface): [number, number] {
	if (s.height <= 0 || s.width <= 0) return [0, 0];
	const end = s.pixelAddr + s.height * s.pitch;
	return [s.pixelAddr, end];
}

export function wasmDdBlit(
	mem: Pick<GuestMemory, 'u8'>,
	dst: DdBlitSurface,
	dstRect: DdRect,
	src: DdBlitSurface,
	srcRect: DdRect,
	clip: DdRect,
	opts: DdBlitOptions = {},
): DdRect | null | undefined {
	const ex = getDirectDrawWasmExports();
	if (!ex) return undefined;
	const [dStart, dEnd] = surfaceSpan(dst);
	const [sStart, sEnd] = surfaceSpan(src);
	const base = Math.min(dStart, sStart);
	const end = Math.max(dEnd, sEnd);
	const spanLen = end - base;
	if (base < 0 || end > mem.u8.length || spanLen <= 0) return undefined;

	const memPtr = ex.dd_alloc(spanLen) >>> 0;
	const paramsPtr = ex.dd_alloc_i32(33) >>> 0;
	const outRectPtr = ex.dd_alloc_i32(4) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, memPtr, spanLen).set(mem.u8.subarray(base, end));
		let flags = 0;
		if (opts.srcKey) flags |= 1;
		if (opts.destKey) flags |= 2;
		if (opts.mirrorX) flags |= 4;
		if (opts.mirrorY) flags |= 8;
		if (dst.palette) flags |= 16;
		if (src.palette) flags |= 32;
		const params = new Int32Array(ex.memory.buffer, paramsPtr, 33);
		params[0] = dst.width | 0;
		params[1] = dst.height | 0;
		params[2] = dst.pitch | 0;
		params[3] = (dst.pixelAddr - base) | 0;
		params[4] = dst.pf.bpp | 0;
		params[5] = dst.pf.rMask | 0;
		params[6] = dst.pf.gMask | 0;
		params[7] = dst.pf.bMask | 0;
		params[8] = src.width | 0;
		params[9] = src.height | 0;
		params[10] = src.pitch | 0;
		params[11] = (src.pixelAddr - base) | 0;
		params[12] = src.pf.bpp | 0;
		params[13] = src.pf.rMask | 0;
		params[14] = src.pf.gMask | 0;
		params[15] = src.pf.bMask | 0;
		params[16] = dstRect.left | 0;
		params[17] = dstRect.top | 0;
		params[18] = dstRect.right | 0;
		params[19] = dstRect.bottom | 0;
		params[20] = srcRect.left | 0;
		params[21] = srcRect.top | 0;
		params[22] = srcRect.right | 0;
		params[23] = srcRect.bottom | 0;
		params[24] = clip.left | 0;
		params[25] = clip.top | 0;
		params[26] = clip.right | 0;
		params[27] = clip.bottom | 0;
		params[28] = flags | 0;
		params[29] = (opts.srcKey?.lo ?? 0) | 0;
		params[30] = (opts.srcKey?.hi ?? 0) | 0;
		params[31] = (opts.destKey?.lo ?? 0) | 0;
		params[32] = (opts.destKey?.hi ?? 0) | 0;

		const hit = withOptionalPalette(ex, dst.palette, (dstPalPtr) =>
			withOptionalPalette(ex, src.palette, (srcPalPtr) =>
				ex.dd_blit_wasm(memPtr, spanLen, paramsPtr, dstPalPtr, srcPalPtr, outRectPtr),
			),
		);
		if (hit === 0) return null;
		const out = new Int32Array(ex.memory.buffer, outRectPtr, 4);
		const outRect: DdRect = { left: out[0], top: out[1], right: out[2], bottom: out[3] };
		writeBackDirtyRect(mem, new Uint8Array(ex.memory.buffer), memPtr, base, dst, outRect);
		return outRect;
	} finally {
		ex.dd_free_i32(outRectPtr, 4);
		ex.dd_free_i32(paramsPtr, 33);
		ex.dd_free(memPtr, spanLen);
	}
}

export function wasmDdFill(
	mem: Pick<GuestMemory, 'u8'>,
	dst: DdBlitSurface,
	rect: DdRect,
	raw: number,
): DdRect | null | undefined {
	const ex = getDirectDrawWasmExports();
	if (!ex) return undefined;
	const [dStart, dEnd] = surfaceSpan(dst);
	const spanLen = dEnd - dStart;
	if (dStart < 0 || dEnd > mem.u8.length || spanLen <= 0) return undefined;

	const memPtr = ex.dd_alloc(spanLen) >>> 0;
	const outRectPtr = ex.dd_alloc_i32(4) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, memPtr, spanLen).set(mem.u8.subarray(dStart, dEnd));
		const hit = ex.dd_fill_wasm(
			memPtr,
			spanLen,
			dst.width | 0,
			dst.height | 0,
			dst.pitch | 0,
			0,
			dst.pf.bpp >>> 0,
			rect.left | 0,
			rect.top | 0,
			rect.right | 0,
			rect.bottom | 0,
			raw >>> 0,
			outRectPtr,
		);
		if (hit === 0) return null;
		const out = new Int32Array(ex.memory.buffer, outRectPtr, 4);
		const outRect: DdRect = { left: out[0], top: out[1], right: out[2], bottom: out[3] };
		writeBackDirtyRect(mem, new Uint8Array(ex.memory.buffer), memPtr, dStart, dst, outRect);
		return outRect;
	} finally {
		ex.dd_free_i32(outRectPtr, 4);
		ex.dd_free(memPtr, spanLen);
	}
}
