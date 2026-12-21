// Feature-flagged loader for public/vibedos-wasm/vibe-ico.wasm (rust/crates/vibe-ico-wasm).
// Port of ICO/CUR/DIB+AND-mask decoding and ICONDIR/GRPICONDIR entry selection
// from src/nt/x86hle/resources.ts and src/nt/x86hle/peIconExtractor.ts.
// Flag: localStorage['vibebox.icoWasm'] (default ON; set to '0' to opt out).

import type { DecodedBitmap, DecodedCursor } from './resources';
import { loadWasmManifest, resolveVersionedWasmUrl } from './wasmManifest';

export const ICO_WASM_FLAG = 'vibebox.icoWasm';
export const DEFAULT_ICO_WASM_URL = '/vibedos-wasm/vibe-ico.wasm';

const DECODE_ERR = 0;
const DECODE_OK_RGBA = 1;
const DECODE_OK_PNG = 2;
const DECODE_FALLBACK = 3;

export interface VibeIcoWasmExports {
	memory: WebAssembly.Memory;
	ico_get_version: () => number;
	ico_in_buf_ptr: () => number;
	ico_in_buf_cap: () => number;
	ico_out_rgba_ptr: () => number;
	ico_out_rgba_cap: () => number;
	ico_dir_entries_ptr: () => number;
	ico_out_width: () => number;
	ico_out_height: () => number;
	ico_out_bit_count: () => number;
	ico_out_hotspot_x: () => number;
	ico_out_hotspot_y: () => number;
	ico_out_format: () => number;
	ico_out_has_explicit_alpha: () => number;
	ico_decode_icon_payload: (inLen: number) => number;
	ico_decode_cursor_payload: (inLen: number) => number;
	ico_decode_icon_dib_with_mask: (inLen: number) => number;
	ico_decode_dib_to_rgba: (inLen: number, isIconXorMask: number) => number;
	ico_parse_icondir: (inLen: number) => number;
	ico_parse_grpicondir: (inLen: number) => number;
	ico_select_best_dir_entry: (count: number, desiredSize: number, maxBitCount: number) => number;
}

export interface IcoDirEntry {
	width: number;
	height: number;
	colorCount: number;
	bitCount: number;
	idOrPlanes: number;
	dataSize: number;
	dataOffset: number;
	originalIndex: number;
}

let cachedExports: VibeIcoWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<VibeIcoWasmExports | null> | null = null;
let failureWarned = false;

export function isIcoWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(ICO_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

export function getIcoWasmExports(): VibeIcoWasmExports | null {
	if (!isIcoWasmEnabled()) return null;
	return cachedExports;
}

export function resetIcoWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	loadPromise = null;
	failureWarned = false;
}

export async function initIcoWasmFromBytes(bytes: BufferSource): Promise<VibeIcoWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	cachedExports = instance.exports as unknown as VibeIcoWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initIcoWasmFromUrl(
	url = DEFAULT_ICO_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibeIcoWasmExports | null> {
	if (!isIcoWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibeIcoWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-ico.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				cachedExports = instance.exports as unknown as VibeIcoWasmExports;
				failureWarned = false;
				return cachedExports;
			}
			return await initIcoWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-ico.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		}
	})();
	return loadPromise;
}

function copyRgbaOut(ex: VibeIcoWasmExports, width: number, height: number): Uint8ClampedArray {
	const rgbaLen = width * height * 4;
	const outPtr = ex.ico_out_rgba_ptr() >>> 0;
	const rgba = new Uint8ClampedArray(rgbaLen);
	rgba.set(new Uint8Array(ex.memory.buffer, outPtr, rgbaLen));
	return rgba;
}

export function wasmDecodeIconPayload(data: Uint8Array): DecodedBitmap | null | undefined {
	const ex = getIcoWasmExports();
	if (!ex) return undefined;
	const cap = ex.ico_in_buf_cap() >>> 0;
	if (data.byteLength > cap) return undefined;
	const inPtr = ex.ico_in_buf_ptr() >>> 0;
	if (data.byteLength > 0) {
		new Uint8Array(ex.memory.buffer, inPtr, data.byteLength).set(data);
	}
	const status = ex.ico_decode_icon_payload(data.byteLength >>> 0) >>> 0;
	if (status === DECODE_FALLBACK) return undefined;
	if (status === DECODE_ERR) return null;

	const width = ex.ico_out_width() >>> 0;
	const height = ex.ico_out_height() >>> 0;
	if (status === DECODE_OK_PNG) {
		return {
			width,
			height,
			rgba: new Uint8ClampedArray(0),
			format: 'png',
			pngBytes: data.slice(),
		};
	}
	if (status === DECODE_OK_RGBA) {
		return {
			width,
			height,
			rgba: copyRgbaOut(ex, width, height),
			format: 'rgba',
		};
	}
	return undefined;
}

export function wasmDecodeCursorPayload(data: Uint8Array): DecodedCursor | null | undefined {
	const ex = getIcoWasmExports();
	if (!ex) return undefined;
	const cap = ex.ico_in_buf_cap() >>> 0;
	if (data.byteLength > cap) return undefined;
	const inPtr = ex.ico_in_buf_ptr() >>> 0;
	if (data.byteLength > 0) {
		new Uint8Array(ex.memory.buffer, inPtr, data.byteLength).set(data);
	}
	const status = ex.ico_decode_cursor_payload(data.byteLength >>> 0) >>> 0;
	if (status === DECODE_FALLBACK) return undefined;
	if (status === DECODE_ERR) return null;

	const hotspotX = ex.ico_out_hotspot_x() >>> 0;
	const hotspotY = ex.ico_out_hotspot_y() >>> 0;
	const width = ex.ico_out_width() >>> 0;
	const height = ex.ico_out_height() >>> 0;
	if (status === DECODE_OK_PNG) {
		return {
			hotspotX,
			hotspotY,
			width,
			height,
			rgba: new Uint8ClampedArray(0),
			format: 'png',
			pngBytes: data.subarray(4).slice(),
		};
	}
	if (status === DECODE_OK_RGBA) {
		return {
			hotspotX,
			hotspotY,
			width,
			height,
			rgba: copyRgbaOut(ex, width, height),
			format: 'rgba',
		};
	}
	return undefined;
}

export function wasmDecodeIconDibWithMask(
	data: Uint8Array,
): { bitmap: DecodedBitmap; bitCount: number } | null | undefined {
	const ex = getIcoWasmExports();
	if (!ex) return undefined;
	const cap = ex.ico_in_buf_cap() >>> 0;
	if (data.byteLength > cap) return undefined;
	const inPtr = ex.ico_in_buf_ptr() >>> 0;
	if (data.byteLength > 0) {
		new Uint8Array(ex.memory.buffer, inPtr, data.byteLength).set(data);
	}
	const status = ex.ico_decode_icon_dib_with_mask(data.byteLength >>> 0) >>> 0;
	if (status === DECODE_FALLBACK) return undefined;
	if (status === DECODE_ERR) return null;
	if (status === DECODE_OK_RGBA) {
		const width = ex.ico_out_width() >>> 0;
		const height = ex.ico_out_height() >>> 0;
		const bitCount = ex.ico_out_bit_count() >>> 0;
		return {
			bitmap: {
				width,
				height,
				rgba: copyRgbaOut(ex, width, height),
				format: 'rgba',
			},
			bitCount,
		};
	}
	return undefined;
}

function readDirEntries(ex: VibeIcoWasmExports, count: number): IcoDirEntry[] {
	const ptr = ex.ico_dir_entries_ptr() >>> 0;
	const words = new Uint32Array(ex.memory.buffer, ptr, count * 8);
	const out: IcoDirEntry[] = new Array(count);
	for (let i = 0; i < count; i++) {
		const base = i * 8;
		out[i] = {
			width: words[base + 0],
			height: words[base + 1],
			colorCount: words[base + 2],
			bitCount: words[base + 3],
			idOrPlanes: words[base + 4],
			dataSize: words[base + 5],
			dataOffset: words[base + 6],
			originalIndex: words[base + 7],
		};
	}
	return out;
}

export function wasmParseIconDir(data: Uint8Array): IcoDirEntry[] | undefined {
	const ex = getIcoWasmExports();
	if (!ex) return undefined;
	const cap = ex.ico_in_buf_cap() >>> 0;
	if (data.byteLength > cap) return undefined;
	const inPtr = ex.ico_in_buf_ptr() >>> 0;
	if (data.byteLength > 0) {
		new Uint8Array(ex.memory.buffer, inPtr, data.byteLength).set(data);
	}
	const count = ex.ico_parse_icondir(data.byteLength >>> 0) >>> 0;
	return readDirEntries(ex, count);
}

export function wasmParseGrpIconDir(data: Uint8Array): IcoDirEntry[] | undefined {
	const ex = getIcoWasmExports();
	if (!ex) return undefined;
	const cap = ex.ico_in_buf_cap() >>> 0;
	if (data.byteLength > cap) return undefined;
	const inPtr = ex.ico_in_buf_ptr() >>> 0;
	if (data.byteLength > 0) {
		new Uint8Array(ex.memory.buffer, inPtr, data.byteLength).set(data);
	}
	const count = ex.ico_parse_grpicondir(data.byteLength >>> 0) >>> 0;
	return readDirEntries(ex, count);
}

export function wasmSelectBestDirEntry(
	count: number,
	desiredSize = 0,
	maxBitCount = 0,
): number | undefined {
	const ex = getIcoWasmExports();
	if (!ex) return undefined;
	return ex.ico_select_best_dir_entry(count >>> 0, desiredSize >>> 0, maxBitCount >>> 0) | 0;
}
