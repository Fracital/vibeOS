// Loads public/vibedos-wasm/vibe-hot.wasm (rust/crates/vibe-hot) with zero imports
// and exposes synchronous C-ABI wrappers for streaming RFC 7932 Brotli decode and
// bulk 32bpp RGBA GDI raster kernels. Callers keep their TypeScript implementation
// as fallback while the module is loading or if WebAssembly instantiation fails.

export interface VibeHotExports {
	memory: WebAssembly.Memory;
	hot_alloc(len: number): number;
	hot_free(ptr: number, len: number): void;
	hot_alloc_u32(len: number): number;
	hot_free_u32(ptr: number, len: number): void;
	hot_brotli_open(len: number): number;
	hot_brotli_in_ptr(job: number): number;
	hot_brotli_pull(job: number): number;
	hot_brotli_out_ptr(job: number): number;
	hot_brotli_status(job: number): number;
	hot_brotli_close(job: number): void;
	hot_gdi_alpha_blend(
		dst: number,
		dstSpan: number,
		dstRows: number,
		src: number,
		srcW: number,
		srcH: number,
		rowStart: number,
		colStart: number,
		dw: number,
		dh: number,
		sw: number,
		sh: number,
		srcOriginX: number,
		srcOriginY: number,
		sca: number,
		flags: number,
	): void;
	hot_gdi_rop3_blt(
		dst: number,
		src: number,
		count: number,
		ropIdx: number,
		solidPatRgb: number,
		flags: number,
	): void;
	hot_gdi_stretch_blt(
		dst: number,
		dstSpan: number,
		dstRows: number,
		src: number,
		srcW: number,
		srcH: number,
		rowStart: number,
		colStart: number,
		absDw: number,
		absDh: number,
		absSw: number,
		absSh: number,
		srcOriginX: number,
		srcOriginY: number,
		ropIdx: number,
		solidPatRgb: number,
		flags: number,
	): void;
	hot_gdi_transparent_blt(
		dst: number,
		dstSpan: number,
		dstRows: number,
		src: number,
		srcW: number,
		srcH: number,
		rowStart: number,
		colStart: number,
		dw: number,
		dh: number,
		sw: number,
		sh: number,
		srcOriginX: number,
		srcOriginY: number,
		keyRgb24: number,
	): void;
}

let cachedExports: VibeHotExports | null = null;
let loadPromise: Promise<VibeHotExports | null> | null = null;
let disabled = false;

// Reusable u32 scratch buffers in WASM linear memory so bulk GDI blits do zero per-call allocs.
let gdiDstPtr = 0;
let gdiDstCap = 0;
let gdiSrcPtr = 0;
let gdiSrcCap = 0;

// Minimum pixel count before crossing the JS-to-WASM copy boundary.
const HOT_GDI_ALPHA_MIN_PIXELS = 256;
const HOT_GDI_ROP3_GENERAL_MIN_PIXELS = 64;
const HOT_GDI_ROP3_FAST_MIN_PIXELS = 1024;
const HOT_GDI_STRETCH_MIN_PIXELS = 512;
const HOT_GDI_TRANSPARENT_MIN_PIXELS = 512;

function ensureGdiScratch(ex: VibeHotExports, dstPixels: number, srcPixels: number): boolean {
	if (dstPixels > gdiDstCap) {
		const nextCap = Math.max(dstPixels, gdiDstCap === 0 ? 4096 : gdiDstCap * 2);
		if (gdiDstPtr !== 0) {
			ex.hot_free_u32(gdiDstPtr, gdiDstCap);
			gdiDstPtr = 0;
			gdiDstCap = 0;
		}
		const p = ex.hot_alloc_u32(nextCap) >>> 0;
		if (p === 0) return false;
		gdiDstPtr = p;
		gdiDstCap = nextCap;
	}
	if (srcPixels > gdiSrcCap) {
		const nextCap = Math.max(srcPixels, gdiSrcCap === 0 ? 4096 : gdiSrcCap * 2);
		if (gdiSrcPtr !== 0) {
			ex.hot_free_u32(gdiSrcPtr, gdiSrcCap);
			gdiSrcPtr = 0;
			gdiSrcCap = 0;
		}
		const p = ex.hot_alloc_u32(nextCap) >>> 0;
		if (p === 0) return false;
		gdiSrcPtr = p;
		gdiSrcCap = nextCap;
	}
	return true;
}

function packRectU32(
	src: Uint32Array,
	srcW: number,
	x0: number,
	y0: number,
	span: number,
	rows: number,
	out: Uint32Array,
): void {
	if (span === srcW && x0 === 0) {
		const off = y0 * srcW;
		out.set(src.subarray(off, off + span * rows), 0);
		return;
	}
	for (let r = 0; r < rows; r++) {
		const sOff = (y0 + r) * srcW + x0;
		out.set(src.subarray(sOff, sOff + span), r * span);
	}
}

function unpackRectU32(
	buf: Uint32Array,
	dst: Uint32Array,
	dstW: number,
	x0: number,
	y0: number,
	span: number,
	rows: number,
): void {
	if (span === dstW && x0 === 0) {
		dst.set(buf.subarray(0, span * rows), y0 * dstW);
		return;
	}
	for (let r = 0; r < rows; r++) {
		const dOff = (y0 + r) * dstW + x0;
		dst.set(buf.subarray(r * span, (r + 1) * span), dOff);
	}
}

export function setVibeHotEnabled(enabled: boolean): void {
	disabled = !enabled;
}

export function isVibeHotReady(): boolean {
	return !disabled && cachedExports !== null;
}

export function getVibeHotExports(): VibeHotExports | null {
	return disabled ? null : cachedExports;
}

export async function initVibeHotFromBytes(bytes: Uint8Array | ArrayBuffer): Promise<VibeHotExports | null> {
	if (cachedExports) return cachedExports;
	try {
		const buf = bytes instanceof Uint8Array
			? bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
				? bytes.buffer
				: bytes.slice().buffer
			: bytes;
		const { instance } = await WebAssembly.instantiate(buf as ArrayBuffer, {});
		cachedExports = instance.exports as unknown as VibeHotExports;
		gdiDstPtr = 0;
		gdiDstCap = 0;
		gdiSrcPtr = 0;
		gdiSrcCap = 0;
		return cachedExports;
	} catch {
		return null;
	}
}

export function ensureVibeHotLoaded(url = '/vibedos-wasm/vibe-hot.wasm'): Promise<VibeHotExports | null> {
	if (disabled) return Promise.resolve(null);
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;
	if (typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
		return Promise.resolve(null);
	}
	loadPromise = (async () => {
		try {
			const res = await fetch(url);
			if (!res.ok) return null;
			const buf = await res.arrayBuffer();
			return await initVibeHotFromBytes(buf);
		} catch {
			return null;
		}
	})();
	return loadPromise;
}

// Synchronous streaming Brotli decode via vibe-hot.wasm.
// Returns null if WASM is not loaded yet or if the stream is invalid (caller falls back to JS).
export function hotBrotliDecode(input: Uint8Array): Uint8Array | null {
	if (disabled || !cachedExports) return null;
	const ex = cachedExports;
	const job = ex.hot_brotli_open(input.byteLength) >>> 0;
	if (job === 0) return null;
	try {
		const inPtr = ex.hot_brotli_in_ptr(job) >>> 0;
		new Uint8Array(ex.memory.buffer, inPtr, input.byteLength).set(input);
		const chunks: Uint8Array[] = [];
		let total = 0;
		for (;;) {
			const n = ex.hot_brotli_pull(job) >>> 0;
			if (n > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				const copy = new Uint8Array(n);
				copy.set(new Uint8Array(ex.memory.buffer, outPtr, n));
				chunks.push(copy);
				total += n;
			}
			const status = ex.hot_brotli_status(job) | 0;
			if (status === 1) break;
			if (status !== 0) return null;
		}
		if (chunks.length === 1) return chunks[0];
		const out = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			out.set(c, off);
			off += c.byteLength;
		}
		return out;
	} catch {
		return null;
	} finally {
		ex.hot_brotli_close(job);
	}
}

// Bulk GDI AlphaBlend via vibe-hot.wasm. Returns true if handled, false to fall back to TS.
export function hotGdiAlphaBlend(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array,
	srcW: number,
	srcH: number,
	rowStart: number,
	colStart: number,
	dw: number,
	dh: number,
	sw: number,
	sh: number,
	srcX0: number,
	srcY0: number,
	sca: number,
	useSrcAlpha: boolean,
	preserveDstAlpha: boolean,
): boolean {
	if (disabled || !cachedExports || !cachedExports.hot_gdi_alpha_blend) return false;
	const dstPixels = span * rows;
	if (dstPixels < HOT_GDI_ALPHA_MIN_PIXELS) return false;

	const rawMinCol = srcX0 + Math.floor((colStart * sw) / dw);
	const rawMaxCol = srcX0 + Math.floor(((colStart + span - 1) * sw) / dw);
	const rawMinRow = srcY0 + Math.floor((rowStart * sh) / dh);
	const rawMaxRow = srcY0 + Math.floor(((rowStart + rows - 1) * sh) / dh);
	const cMin = Math.max(0, rawMinCol);
	const cMax = Math.min(srcW - 1, rawMaxCol);
	const rMin = Math.max(0, rawMinRow);
	const rMax = Math.min(srcH - 1, rawMaxRow);
	if (cMin > cMax || rMin > rMax) return true;

	const cropW = cMax - cMin + 1;
	const cropH = rMax - rMin + 1;
	const srcPixels = cropW * cropH;
	const ex = cachedExports;
	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	const memBuf = ex.memory.buffer;
	const dstScratch = new Uint32Array(memBuf, gdiDstPtr, dstPixels);
	const srcScratch = new Uint32Array(memBuf, gdiSrcPtr, srcPixels);
	packRectU32(dstU32, dstW, dstX, dstY, span, rows, dstScratch);
	packRectU32(srcU32, srcW, cMin, rMin, cropW, cropH, srcScratch);

	const flags = (useSrcAlpha ? 1 : 0) | (preserveDstAlpha ? 2 : 0);
	ex.hot_gdi_alpha_blend(
		gdiDstPtr,
		span,
		rows,
		gdiSrcPtr,
		cropW,
		cropH,
		rowStart,
		colStart,
		dw,
		dh,
		sw,
		sh,
		srcX0 - cMin,
		srcY0 - rMin,
		sca & 0xff,
		flags,
	);
	unpackRectU32(new Uint32Array(ex.memory.buffer, gdiDstPtr, dstPixels), dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Bulk 1:1 GDI BitBlt / PatBlt for all 256 Win32 ternary ROP3 codes with a solid brush.
// Returns true if handled, false to fall back to TS.
export function hotGdiRop3Blt(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array | null,
	srcW: number,
	srcX: number,
	srcY: number,
	ropIdx: number,
	solidPatRgb: number,
	preserveSrcAlpha: boolean,
): boolean {
	if (disabled || !cachedExports || !cachedExports.hot_gdi_rop3_blt) return false;
	const count = span * rows;
	const r = ropIdx & 0xff;
	const isFastRop =
		r === 0xcc ||
		r === 0xee ||
		r === 0x88 ||
		r === 0x66 ||
		r === 0x33 ||
		r === 0x44 ||
		r === 0x11 ||
		r === 0xbb ||
		r === 0xc0 ||
		r === 0x5a ||
		r === 0xf0 ||
		r === 0x55 ||
		r === 0x00 ||
		r === 0xff;
	if (count < (isFastRop ? HOT_GDI_ROP3_FAST_MIN_PIXELS : HOT_GDI_ROP3_GENERAL_MIN_PIXELS)) {
		return false;
	}

	const ex = cachedExports;
	const hasSrc = srcU32 !== null;
	if (!ensureGdiScratch(ex, count, hasSrc ? count : 0)) return false;

	const memBuf = ex.memory.buffer;
	const dstScratch = new Uint32Array(memBuf, gdiDstPtr, count);
	// Write-only ROPs do not depend on destination pixels, so skip copying dst into WASM.
	const writeOnly = r === 0x00 || r === 0xff || r === 0xf0 || r === 0xcc || r === 0x33 || r === 0xc0;
	if (!writeOnly) {
		packRectU32(dstU32, dstW, dstX, dstY, span, rows, dstScratch);
	}
	if (hasSrc) {
		const srcScratch = new Uint32Array(memBuf, gdiSrcPtr, count);
		packRectU32(srcU32, srcW, srcX, srcY, span, rows, srcScratch);
	}
	const flags = (preserveSrcAlpha ? 1 : 0) | (hasSrc ? 2 : 0);
	ex.hot_gdi_rop3_blt(gdiDstPtr, hasSrc ? gdiSrcPtr : 0, count, r, solidPatRgb & 0x00ff_ffff, flags);
	unpackRectU32(new Uint32Array(ex.memory.buffer, gdiDstPtr, count), dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Bulk GDI StretchBlt (SRCCOPY and all 256 solid-pattern ROP3 codes, with flip X/Y).
// Returns true if handled, false to fall back to TS.
export function hotGdiStretchBlt(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array | null,
	srcW: number,
	srcH: number,
	rowStart: number,
	colStart: number,
	absDw: number,
	absDh: number,
	absSw: number,
	absSh: number,
	srcX0: number,
	srcY0: number,
	flipX: boolean,
	flipY: boolean,
	ropIdx: number,
	solidPatRgb: number,
	preserveDstAlpha: boolean,
): boolean {
	if (disabled || !cachedExports || !cachedExports.hot_gdi_stretch_blt) return false;
	const dstPixels = span * rows;
	const r = ropIdx & 0xff;
	if (dstPixels < (r === 0xcc ? HOT_GDI_STRETCH_MIN_PIXELS : HOT_GDI_ROP3_GENERAL_MIN_PIXELS)) {
		return false;
	}

	let cropW = 0;
	let cropH = 0;
	let cMin = 0;
	let rMin = 0;
	let hasSrcCrop = false;
	if (srcU32 !== null && srcW > 0 && srcH > 0) {
		const mc0 = Math.floor((colStart * absSw) / absDw);
		const mc1 = Math.floor(((colStart + span - 1) * absSw) / absDw);
		const scA = srcX0 + (flipX ? absSw - 1 - mc0 : mc0);
		const scB = srcX0 + (flipX ? absSw - 1 - mc1 : mc1);
		const mr0 = Math.floor((rowStart * absSh) / absDh);
		const mr1 = Math.floor(((rowStart + rows - 1) * absSh) / absDh);
		const srA = srcY0 + (flipY ? absSh - 1 - mr0 : mr0);
		const srB = srcY0 + (flipY ? absSh - 1 - mr1 : mr1);
		cMin = Math.max(0, Math.min(scA, scB));
		const cMax = Math.min(srcW - 1, Math.max(scA, scB));
		rMin = Math.max(0, Math.min(srA, srB));
		const rMax = Math.min(srcH - 1, Math.max(srA, srB));
		if (cMin <= cMax && rMin <= rMax) {
			cropW = cMax - cMin + 1;
			cropH = rMax - rMin + 1;
			hasSrcCrop = true;
		}
	}

	const srcPixels = hasSrcCrop ? cropW * cropH : 0;
	const ex = cachedExports;
	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	const memBuf = ex.memory.buffer;
	const dstScratch = new Uint32Array(memBuf, gdiDstPtr, dstPixels);
	if (r !== 0xcc) {
		packRectU32(dstU32, dstW, dstX, dstY, span, rows, dstScratch);
	}
	if (hasSrcCrop && srcU32 !== null) {
		const srcScratch = new Uint32Array(memBuf, gdiSrcPtr, srcPixels);
		packRectU32(srcU32, srcW, cMin, rMin, cropW, cropH, srcScratch);
	}

	const flags =
		(flipX ? 1 : 0) |
		(flipY ? 2 : 0) |
		(preserveDstAlpha ? 4 : 0) |
		(hasSrcCrop ? 8 : 0);
	ex.hot_gdi_stretch_blt(
		gdiDstPtr,
		span,
		rows,
		hasSrcCrop ? gdiSrcPtr : 0,
		cropW,
		cropH,
		rowStart,
		colStart,
		absDw,
		absDh,
		absSw,
		absSh,
		srcX0 - cMin,
		srcY0 - rMin,
		r,
		solidPatRgb & 0x00ff_ffff,
		flags,
	);
	unpackRectU32(new Uint32Array(ex.memory.buffer, gdiDstPtr, dstPixels), dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Bulk GDI TransparentBlt via vibe-hot.wasm. Returns true if handled, false to fall back to TS.
export function hotGdiTransparentBlt(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array,
	srcW: number,
	srcH: number,
	rowStart: number,
	colStart: number,
	dw: number,
	dh: number,
	sw: number,
	sh: number,
	srcX0: number,
	srcY0: number,
	keyRgb24: number,
): boolean {
	if (disabled || !cachedExports || !cachedExports.hot_gdi_transparent_blt) return false;
	const dstPixels = span * rows;
	if (dstPixels < HOT_GDI_TRANSPARENT_MIN_PIXELS) return false;

	const rawMinCol = srcX0 + Math.floor((colStart * sw) / dw);
	const rawMaxCol = srcX0 + Math.floor(((colStart + span - 1) * sw) / dw);
	const rawMinRow = srcY0 + Math.floor((rowStart * sh) / dh);
	const rawMaxRow = srcY0 + Math.floor(((rowStart + rows - 1) * sh) / dh);
	const cMin = Math.max(0, rawMinCol);
	const cMax = Math.min(srcW - 1, rawMaxCol);
	const rMin = Math.max(0, rawMinRow);
	const rMax = Math.min(srcH - 1, rawMaxRow);
	if (cMin > cMax || rMin > rMax) return true;

	const cropW = cMax - cMin + 1;
	const cropH = rMax - rMin + 1;
	const srcPixels = cropW * cropH;
	const ex = cachedExports;
	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	const memBuf = ex.memory.buffer;
	const dstScratch = new Uint32Array(memBuf, gdiDstPtr, dstPixels);
	const srcScratch = new Uint32Array(memBuf, gdiSrcPtr, srcPixels);
	packRectU32(dstU32, dstW, dstX, dstY, span, rows, dstScratch);
	packRectU32(srcU32, srcW, cMin, rMin, cropW, cropH, srcScratch);

	ex.hot_gdi_transparent_blt(
		gdiDstPtr,
		span,
		rows,
		gdiSrcPtr,
		cropW,
		cropH,
		rowStart,
		colStart,
		dw,
		dh,
		sw,
		sh,
		srcX0 - cMin,
		srcY0 - rMin,
		keyRgb24 & 0x00ff_ffff,
	);
	unpackRectU32(new Uint32Array(ex.memory.buffer, gdiDstPtr, dstPixels), dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Eagerly warm vibe-hot.wasm in browser and Web Worker contexts.
if (typeof self !== 'undefined' && typeof fetch === 'function' && typeof location !== 'undefined' && /^https?:/.test(location.protocol)) {
	void ensureVibeHotLoaded();
}
