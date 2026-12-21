// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-stdio.wasm
// Default-ON, opt-out via localStorage['vibebox.stdioWasm'] === '0'.

export const STDIO_WASM_FLAG = 'vibebox.stdioWasm';
export const DEFAULT_STDIO_WASM_URL = '/vibedos-wasm/vibe-stdio.wasm';

export interface StdioWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	stdio_version: () => number;
	stdio_in_ptr: () => number;
	stdio_out_ptr: () => number;
	stdio_spec_ptr: () => number;
	stdio_parse_format: (len: number) => number;
	stdio_ring_reset: () => void;
	stdio_ring_available: () => number;
	stdio_ring_write: (len: number) => number;
	stdio_ring_read: (maxLen: number) => number;
}

let cachedExports: StdioWasmExports | null = null;

export function isStdioWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(STDIO_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetStdioWasmForTest(): void { cachedExports = null; }

export async function initStdioWasmFromBytes(bytes: BufferSource): Promise<StdioWasmExports | null> {
	if (!isStdioWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-stdio.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as StdioWasmExports;
	return cachedExports;
}

export async function initStdioWasmFromUrl(url: string = DEFAULT_STDIO_WASM_URL): Promise<StdioWasmExports | null> {
	if (!isStdioWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initStdioWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getStdioWasmExports(): StdioWasmExports | null { return cachedExports; }
