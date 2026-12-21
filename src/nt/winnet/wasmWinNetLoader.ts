// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-winnet.wasm
// Default-ON, opt-out via localStorage['vibebox.winnetWasm'] === '0'.

export const WINNET_WASM_FLAG = 'vibebox.winnetWasm';
export const DEFAULT_WINNET_WASM_URL = '/vibedos-wasm/vibe-winnet.wasm';

export interface WinNetWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	winnet_version: () => number;
	winnet_in_ptr: () => number;
	winnet_out_ptr: () => number;
	winnet_url_ptr: () => number;
	winnet_crack_url: (len: number) => number;
	winnet_parse_status: (len: number) => number;
	winnet_decode_chunked: (len: number) => number;
}

let cachedExports: WinNetWasmExports | null = null;

export function isWinNetWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WINNET_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetWinNetWasmForTest(): void { cachedExports = null; }

export async function initWinNetWasmFromBytes(bytes: BufferSource): Promise<WinNetWasmExports | null> {
	if (!isWinNetWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-winnet.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as WinNetWasmExports;
	return cachedExports;
}

export async function initWinNetWasmFromUrl(url: string = DEFAULT_WINNET_WASM_URL): Promise<WinNetWasmExports | null> {
	if (!isWinNetWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWinNetWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWinNetWasmExports(): WinNetWasmExports | null { return cachedExports; }
