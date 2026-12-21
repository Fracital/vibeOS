// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-win16.wasm
// Default-ON, opt-out via localStorage['vibebox.win16Wasm'] === '0'.

export const WIN16_WASM_FLAG = 'vibebox.win16Wasm';
export const DEFAULT_WIN16_WASM_URL = '/vibedos-wasm/vibe-win16.wasm';

export interface Win16WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win16_version: () => number;
	win16_reset: () => void;
	win16_alloc_selector: (base: number, size: number, flags: number) => number;
	win16_free_selector: (sel: number) => number;
	win16_far_to_linear: (sel: number, off: number) => number;
	win16_global_alloc: (size: number, flags: number) => number;
	win16_selector_base: (sel: number) => number;
	win16_selector_limit: (sel: number) => number;
}

let cachedExports: Win16WasmExports | null = null;

export function isWin16WasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN16_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetWin16WasmForTest(): void { cachedExports = null; }

export async function initWin16WasmFromBytes(bytes: BufferSource): Promise<Win16WasmExports | null> {
	if (!isWin16WasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win16.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win16WasmExports;
	return cachedExports;
}

export async function initWin16WasmFromUrl(url: string = DEFAULT_WIN16_WASM_URL): Promise<Win16WasmExports | null> {
	if (!isWin16WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin16WasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin16WasmExports(): Win16WasmExports | null { return cachedExports; }
