// Feature-flagged loader for public/vibedos-wasm/vibe-vkmap.wasm (rust/crates/vibe-vkmap-wasm).
// Port of Win32 US-QWERTY key mapping helpers in src/nt/x86hle/win32Hle.ts.
// Flag: localStorage['vibebox.vkmapWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from './wasmManifest';

export const VKMAP_WASM_FLAG = 'vibebox.vkmapWasm';
export const DEFAULT_VKMAP_WASM_URL = '/vibedos-wasm/vibe-vkmap.wasm';

export interface VibeVkmapWasmExports {
	memory: WebAssembly.Memory;
	vkmap_get_version: () => number;
	vkmap_map_virtual_key_us: (uCode: number, uMapType: number) => number;
	vkmap_translate_vk_to_us_char: (vk: number, shiftDown: number, capsOn: number) => number;
	vkmap_get_key_name: (scan: number, isExt: number) => number;
	vkmap_key_name_ptr: () => number;
}

let cachedExports: VibeVkmapWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<VibeVkmapWasmExports | null> | null = null;
let failureWarned = false;

export function isVkmapWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(VKMAP_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

export function getVkmapWasmExports(): VibeVkmapWasmExports | null {
	if (!isVkmapWasmEnabled()) return null;
	return cachedExports;
}

export function resetVkmapWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	loadPromise = null;
	failureWarned = false;
}

export async function initVkmapWasmFromBytes(bytes: BufferSource): Promise<VibeVkmapWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	cachedExports = instance.exports as unknown as VibeVkmapWasmExports;
	failureWarned = false;
	return cachedExports;
}

export async function initVkmapWasmFromUrl(
	url = DEFAULT_VKMAP_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<VibeVkmapWasmExports | null> {
	if (!isVkmapWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	if (loadPromise) return loadPromise;
	loadPromise = (async (): Promise<VibeVkmapWasmExports | null> => {
		try {
			const manifest = await loadWasmManifest(resolveUrl);
			const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
			const res = await fetch(resolved);
			if (!res.ok) {
				if (!failureWarned) {
					failureWarned = true;
					console.warn(`[vibe-vkmap.wasm] HTTP ${res.status} loading ${resolved}, falling back to TS`);
				}
				return null;
			}
			if (
				typeof WebAssembly.instantiateStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				const { instance } = await WebAssembly.instantiateStreaming(res, {});
				cachedExports = instance.exports as unknown as VibeVkmapWasmExports;
				failureWarned = false;
				return cachedExports;
			}
			return await initVkmapWasmFromBytes(await res.arrayBuffer());
		} catch (err) {
			if (!failureWarned) {
				failureWarned = true;
				const msg = err instanceof Error ? err.message : String(err);
				console.warn(`[vibe-vkmap.wasm] failed to initialize from ${url} (${msg}), falling back to TS`);
			}
			return null;
		}
	})();
	return loadPromise;
}

export function wasmMapVirtualKeyUs(uCode: number, uMapType: number): number | undefined {
	const ex = getVkmapWasmExports();
	if (!ex) return undefined;
	return ex.vkmap_map_virtual_key_us(uCode >>> 0, uMapType >>> 0) >>> 0;
}

export function wasmTranslateVkToUsChar(
	vk: number,
	shiftDown: boolean,
	capsOn: boolean,
): string | null | undefined {
	const ex = getVkmapWasmExports();
	if (!ex) return undefined;
	const ch = ex.vkmap_translate_vk_to_us_char(vk >>> 0, shiftDown ? 1 : 0, capsOn ? 1 : 0);
	return ch < 0 ? null : String.fromCharCode(ch);
}

export function wasmGetKeyName(scan: number, isExt: boolean): string | undefined {
	const ex = getVkmapWasmExports();
	if (!ex) return undefined;
	const len = ex.vkmap_get_key_name(scan >>> 0, isExt ? 1 : 0) >>> 0;
	if (len === 0) return '';
	const ptr = ex.vkmap_key_name_ptr() >>> 0;
	const mem = new Uint8Array(ex.memory.buffer, ptr, len);
	let out = '';
	for (let i = 0; i < len; i++) {
		out += String.fromCharCode(mem[i]);
	}
	return out;
}
