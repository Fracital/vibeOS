// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-iexplore.wasm
// Default-ON, opt-out via localStorage['vibebox.iexploreWasm'] === '0'.

export const IEXPLORE_WASM_FLAG = 'vibebox.iexploreWasm';
export const DEFAULT_IEXPLORE_WASM_URL = '/vibedos-wasm/vibe-iexplore.wasm';

export const IE_URL_CAP = 512;
export const IE_TITLE_CAP = 128;
export const IE_HTML_CAP = 8192;

export interface IexploreWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	ie_version: () => number;
	ie_in_ptr: () => number;
	ie_meta_ptr: () => number;
	ie_out_ptr: () => number;
	ie_html_ptr: () => number;
	ie_chrome_ptr: () => number;
	ie_canonicalize_url: (len: number) => number;
	ie_build_proxy_url: (prefixLen: number, urlLen: number) => number;
	ie_classify_zone: (len: number) => number;
	ie_allow_inline_render: (len: number, zone: number) => number;
	ie_set_compat_mode: (mode: number) => void;
	ie_get_compat_mode: () => number;
	ie_get_user_agent: (mode: number) => number;
	ie_get_x_ua_compatible: (mode: number) => number;
	ie_html_extract_title: (len: number) => number;
	ie_html_extract_compat: (len: number) => number;
	ie_html_extract_meta_description: (len: number) => number;
	ie_html_count_links: (len: number) => number;
	ie_history_reset: () => void;
	ie_history_navigate: (len: number) => void;
	ie_stop: () => void;
	ie_is_loading: () => number;
	ie_can_go_back: () => number;
	ie_can_go_forward: () => number;
	ie_history_count: () => number;
	ie_history_cursor: () => number;
	ie_history_current: () => number;
	ie_history_refresh: () => number;
	ie_history_back: () => number;
	ie_history_forward: () => number;
	ie_favorites_reset: () => void;
	ie_favorites_add: (titleLen: number, urlLen: number) => number;
	ie_favorites_remove: (idx: number) => number;
	ie_favorites_find: (urlLen: number) => number;
	ie_favorites_get_title: (idx: number) => number;
	ie_favorites_get_url: (idx: number) => number;
	ie_favorites_count: () => number;
	ie_render_chrome: (w: number, h: number, progressPct: number, loading: number) => number;
}

let cachedExports: IexploreWasmExports | null = null;
let cachedMemory: WebAssembly.Memory | null = null;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeClamped(ptr: number, text: string, cap: number): number {
	if (!cachedMemory) return 0;
	const encoded = encoder.encode(text);
	const n = Math.min(encoded.length, cap);
	new Uint8Array(cachedMemory.buffer, ptr, n).set(encoded.subarray(0, n));
	return n;
}

function readOut(len: number): string {
	if (!cachedExports || !cachedMemory || len <= 0) return '';
	return decoder.decode(new Uint8Array(cachedMemory.buffer, cachedExports.ie_out_ptr(), len));
}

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
	const n = writeClamped(cachedExports.ie_in_ptr(), raw, IE_URL_CAP);
	return readOut(cachedExports.ie_canonicalize_url(n));
}

export function ieBuildStompUrl(prefix: string, url: string): string {
	if (!cachedExports || !cachedMemory) return `${prefix}${encodeURIComponent(url)}`;
	const p = writeClamped(cachedExports.ie_meta_ptr(), prefix, IE_URL_CAP);
	const u = writeClamped(cachedExports.ie_in_ptr(), url, IE_URL_CAP);
	return readOut(cachedExports.ie_build_proxy_url(p, u));
}

export function ieClassifyZone(url: string): number {
	if (!cachedExports || !cachedMemory) return 3;
	const n = writeClamped(cachedExports.ie_in_ptr(), url, IE_URL_CAP);
	return cachedExports.ie_classify_zone(n);
}

export function ieGetUserAgent(mode: number): string {
	if (!cachedExports || !cachedMemory) return '';
	return readOut(cachedExports.ie_get_user_agent(mode));
}

export function ieGetXUACompatible(mode: number): string {
	if (!cachedExports || !cachedMemory) return '';
	return readOut(cachedExports.ie_get_x_ua_compatible(mode));
}

export function ieExtractHtmlTitle(html: string): string {
	if (!cachedExports || !cachedMemory) return '';
	const n = writeClamped(cachedExports.ie_html_ptr(), html, IE_HTML_CAP);
	return readOut(cachedExports.ie_html_extract_title(n));
}

export function ieExtractHtmlCompat(html: string): string {
	if (!cachedExports || !cachedMemory) return '';
	const n = writeClamped(cachedExports.ie_html_ptr(), html, IE_HTML_CAP);
	return readOut(cachedExports.ie_html_extract_compat(n));
}

export function ieExtractHtmlMetaDescription(html: string): string {
	if (!cachedExports || !cachedMemory) return '';
	const n = writeClamped(cachedExports.ie_html_ptr(), html, IE_HTML_CAP);
	return readOut(cachedExports.ie_html_extract_meta_description(n));
}

export function ieCountHtmlLinks(html: string): number {
	if (!cachedExports || !cachedMemory) return 0;
	const n = writeClamped(cachedExports.ie_html_ptr(), html, IE_HTML_CAP);
	return cachedExports.ie_html_count_links(n);
}
