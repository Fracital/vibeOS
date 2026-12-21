// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-metafile.wasm
// Default-ON, opt-out via localStorage['vibebox.metafileWasm'] === '0'.

export const METAFILE_WASM_FLAG = 'vibebox.metafileWasm';
export const DEFAULT_METAFILE_WASM_URL = '/vibedos-wasm/vibe-metafile.wasm';

export interface MetafileWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	metafile_version: () => number;
	metafile_in_ptr: () => number;
	metafile_hdr_ptr: () => number;
	metafile_parse: (len: number) => number;
}

let cachedExports: MetafileWasmExports | null = null;

export function isMetafileWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(METAFILE_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetMetafileWasmForTest(): void { cachedExports = null; }

export async function initMetafileWasmFromBytes(bytes: BufferSource): Promise<MetafileWasmExports | null> {
	if (!isMetafileWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-metafile.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as MetafileWasmExports;
	return cachedExports;
}

export async function initMetafileWasmFromUrl(url: string = DEFAULT_METAFILE_WASM_URL): Promise<MetafileWasmExports | null> {
	if (!isMetafileWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initMetafileWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getMetafileWasmExports(): MetafileWasmExports | null { return cachedExports; }
