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
