// Feature-flagged loader for public/vibedos-wasm/vibe-pngenc.wasm (rust/crates/vibe-pngenc-wasm).
// Port of PNG / zlib / CRC32 / Adler32 / base64 helpers in src/nt/x86hle/win32Hle.ts.
// Flag: localStorage['vibebox.pngencWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from './wasmManifest';

export const PNGENC_WASM_FLAG = 'vibebox.pngencWasm';
export const DEFAULT_PNGENC_WASM_URL = '/vibedos-wasm/vibe-pngenc.wasm';

export interface VibePngencWasmExports {
	memory: WebAssembly.Memory;
	pngenc_get_version: () => number;
	pngenc_rgba_buf_ptr: () => number;
	pngenc_rgba_buf_cap: () => number;
	pngenc_png_buf_ptr: () => number;
	pngenc_png_buf_cap: () => number;
	pngenc_b64_buf_ptr: () => number;
	pngenc_b64_buf_cap: () => number;
	pngenc_crc32: (offset: number, len: number) => number;
	pngenc_adler32: (offset: number, len: number) => number;
	pngenc_base64_from_rgba_buf: (len: number) => number;
	pngenc_encode_rgba_slice_to_b64: (
		rgbaLen: number,
		srcW: number,
		srcH: number,
		sx: number,
		sy: number,
		sw: number,
		sh: number,
		hasMask: number,
		maskColor: number,
		mapBtnFaceTransparent: number,
		btnFaceColorRef: number,
	) => number;
}

let cachedExports: VibePngencWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<VibePngencWasmExports | null> | null = null;
let failureWarned = false;

export function isPngencWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(PNGENC_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

export function getPngencWasmExports(): VibePngencWasmExports | null {
	if (!isPngencWasmEnabled()) return null;
	return cachedExports;
}

export function resetPngencWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	loadPromise = null;
	failureWarned = false;
}

export async function initPngencWasmFromBytes(bytes: BufferSource): Promise<VibePngencWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	cachedExports = instance.exports as unknown as VibePngencWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initPngencWasmFromUrl(
	url = DEFAULT_PNGENC_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibePngencWasmExports | null> {
	if (!isPngencWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibePngencWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-pngenc.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				cachedExports = instance.exports as unknown as VibePngencWasmExports;
				failureWarned = false;
				return cachedExports;
			}
			return await initPngencWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-pngenc.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		}
	})();
	return loadPromise;
}

function readAscii(mem: Uint8Array, ptr: number, len: number): string {
	const chunk = 0x8000;
	let out = '';
	for (let i = 0; i < len; i += chunk) {
		out += String.fromCharCode(...mem.subarray(ptr + i, ptr + Math.min(i + chunk, len)));
	}
	return out;
}

export function wasmBytesToBase64(bytes: Uint8Array): string | undefined {
	const ex = getPngencWasmExports();
	if (!ex) return undefined;
	if (bytes.byteLength === 0) return '';
	const cap = ex.pngenc_rgba_buf_cap() >>> 0;
	if (bytes.byteLength > cap) return undefined;
	const inPtr = ex.pngenc_rgba_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, inPtr, bytes.byteLength).set(bytes);
	const outLen = ex.pngenc_base64_from_rgba_buf(bytes.byteLength >>> 0) >>> 0;
	if (outLen === 0) return undefined;
	const outPtr = ex.pngenc_b64_buf_ptr() >>> 0;
	return readAscii(new Uint8Array(ex.memory.buffer), outPtr, outLen);
}

export function wasmRgbaSliceToPngDataUrl(
	rgba: Uint8ClampedArray,
	srcW: number,
	srcH: number,
	sx: number,
	sy: number,
	sw: number,
	sh: number,
	maskColor: number | null,
	mapBtnFaceTransparent: boolean,
	btnFaceColorRef: number,
): string | undefined {
	const ex = getPngencWasmExports();
	if (!ex) return undefined;
	const cap = ex.pngenc_rgba_buf_cap() >>> 0;
	if (rgba.byteLength > cap) return undefined;
	const inPtr = ex.pngenc_rgba_buf_ptr() >>> 0;
	new Uint8Array(ex.memory.buffer, inPtr, rgba.byteLength).set(rgba);
	const b64Len = ex.pngenc_encode_rgba_slice_to_b64(
		rgba.byteLength >>> 0,
		srcW | 0,
		srcH | 0,
		sx | 0,
		sy | 0,
		sw | 0,
		sh | 0,
		maskColor !== null ? 1 : 0,
		maskColor !== null ? maskColor >>> 0 : 0,
		mapBtnFaceTransparent ? 1 : 0,
		btnFaceColorRef >>> 0,
	) >>> 0;
	if (b64Len === 0) return undefined;
	const outPtr = ex.pngenc_b64_buf_ptr() >>> 0;
	return `data:image/png;base64,${readAscii(new Uint8Array(ex.memory.buffer), outPtr, b64Len)}`;
}
