// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-iexplore.wasm
// Default-ON, opt-out via localStorage['vibebox.iexploreWasm'] === '0'.

export const IEXPLORE_WASM_FLAG = 'vibebox.iexploreWasm';
export const DEFAULT_IEXPLORE_WASM_URL = '/vibedos-wasm/vibe-iexplore.wasm';

export interface IexploreWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	ie_version: () => number;
	ie_in_ptr: () => number;
	ie_meta_ptr: () => number;
	ie_out_ptr: () => number;
	ie_chrome_ptr: () => number;
	ie_canonicalize_url: (len: number) => number;
	ie_build_proxy_url: (prefixLen: number, urlLen: number) => number;
	ie_classify_zone: (len: number) => number;
	ie_allow_inline_render: (len: number, zone: number) => number;
	ie_set_compat_mode: (mode: number) => void;
	ie_get_compat_mode: () => number;
	ie_get_user_agent: (mode: number) => number;
	ie_get_x_ua_compatible: (mode: number) => number;
	ie_history_reset: () => void;
	ie_history_navigate: (len: number) => void;
	ie_stop: () => void;
	ie_is_loading: () => number;
	ie_can_go_back: () => number;
	ie_can_go_forward: () => number;
	ie_history_back: () => number;
	ie_history_forward: () => number;
	ie_favorites_reset: () => void;
	ie_favorites_add: (titleLen: number, urlLen: number) => number;
	ie_favorites_count: () => number;
	ie_render_chrome: (w: number, h: number, progressPct: number, loading: number) => number;
}

let cachedExports: IexploreWasmExports | null = null;
let cachedMemory: WebAssembly.Memory | null = null;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function isIexploreWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(IEXPLORE_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors in restricted contexts
	}
	return true;
}

export function resetIexploreWasmForTest(): void {
	cachedExports = null;
	cachedMemory = null;
}

export async function initIexploreWasmFromBytes(
	bytes: BufferSource,
): Promise<IexploreWasmExports | null> {
	if (!isIexploreWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	if (imports.length !== 0) {
		throw new Error(`vibe-iexplore.wasm expected zero imports, got ${imports.length}`);
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as IexploreWasmExports;
	cachedMemory = cachedExports.memory;
	return cachedExports;
}

export async function initIexploreWasmFromUrl(
	url: string = DEFAULT_IEXPLORE_WASM_URL,
): Promise<IexploreWasmExports | null> {
	if (!isIexploreWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initIexploreWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getIexploreWasmExports(): IexploreWasmExports | null {
	return cachedExports;
}

export function ieCanonicalizeUrl(raw: string): string {
	if (!cachedExports || !cachedMemory) return raw;
	const b = encoder.encode(raw);
	new Uint8Array(cachedMemory.buffer, cachedExports.ie_in_ptr(), b.length).set(b);
	const n = cachedExports.ie_canonicalize_url(b.length);
	return decoder.decode(new Uint8Array(cachedMemory.buffer, cachedExports.ie_out_ptr(), n));
}

export function ieBuildStompUrl(prefix: string, url: string): string {
	if (!cachedExports || !cachedMemory) return `${prefix}${encodeURIComponent(url)}`;
	const p = encoder.encode(prefix);
	const u = encoder.encode(url);
	new Uint8Array(cachedMemory.buffer, cachedExports.ie_meta_ptr(), p.length).set(p);
	new Uint8Array(cachedMemory.buffer, cachedExports.ie_in_ptr(), u.length).set(u);
	const n = cachedExports.ie_build_proxy_url(p.length, u.length);
	return decoder.decode(new Uint8Array(cachedMemory.buffer, cachedExports.ie_out_ptr(), n));
}
