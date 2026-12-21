// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-webview2.wasm
// Default-ON, opt-out via localStorage['vibebox.webview2Wasm'] === '0'.

export const WEBVIEW2_WASM_FLAG = 'vibebox.webview2Wasm';
export const DEFAULT_WEBVIEW2_WASM_URL = '/vibedos-wasm/vibe-webview2.wasm';

export interface WebView2WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	wv2_version: () => number;
	wv2_in_ptr: () => number;
	wv2_out_ptr: () => number;
	wv2_encode_ipc_frame: (len: number) => number;
	wv2_validate_ipc_frame: (len: number) => number;
	wv2_is_valid_json_envelope: (len: number) => number;
	wv2_nav_reset: () => void;
	wv2_nav_begin: () => number;
	wv2_nav_set_state: (st: number) => void;
	wv2_nav_state: () => number;
}

let cachedExports: WebView2WasmExports | null = null;

export function isWebView2WasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WEBVIEW2_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetWebView2WasmForTest(): void { cachedExports = null; }

export async function initWebView2WasmFromBytes(bytes: BufferSource): Promise<WebView2WasmExports | null> {
	if (!isWebView2WasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-webview2.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as WebView2WasmExports;
	return cachedExports;
}

export async function initWebView2WasmFromUrl(url: string = DEFAULT_WEBVIEW2_WASM_URL): Promise<WebView2WasmExports | null> {
	if (!isWebView2WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWebView2WasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWebView2WasmExports(): WebView2WasmExports | null { return cachedExports; }
