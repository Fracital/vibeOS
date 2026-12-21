// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-html-tok.wasm
// Default-ON, opt-out via localStorage['vibebox.htmlTokWasm'] === '0'.

export const HTML_TOK_WASM_FLAG = 'vibebox.htmlTokWasm';
export const DEFAULT_HTML_TOK_WASM_URL = '/vibedos-wasm/vibe-html-tok.wasm';

export interface HtmlTokWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	html_tok_version: () => number;
	html_tok_in_ptr: () => number;
	html_tok_meta_ptr: () => number;
	html_tok_stats_ptr: () => number;
	html_tok_scan: (len: number) => number;
	html_tok_match_selector: (selLen: number, tagLen: number, idLen: number, clsLen: number) => number;
}

let cachedExports: HtmlTokWasmExports | null = null;

export function isHtmlTokWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(HTML_TOK_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetHtmlTokWasmForTest(): void { cachedExports = null; }

export async function initHtmlTokWasmFromBytes(bytes: BufferSource): Promise<HtmlTokWasmExports | null> {
	if (!isHtmlTokWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-html-tok.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as HtmlTokWasmExports;
	return cachedExports;
}

export async function initHtmlTokWasmFromUrl(url: string = DEFAULT_HTML_TOK_WASM_URL): Promise<HtmlTokWasmExports | null> {
	if (!isHtmlTokWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initHtmlTokWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getHtmlTokWasmExports(): HtmlTokWasmExports | null { return cachedExports; }
