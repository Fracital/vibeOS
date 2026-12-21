// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-ntobj.wasm
// Default-ON, opt-out via localStorage['vibebox.ntobjWasm'] === '0'.

export const NTOBJ_WASM_FLAG = 'vibebox.ntobjWasm';
export const DEFAULT_NTOBJ_WASM_URL = '/vibedos-wasm/vibe-ntobj.wasm';

export interface NtObjWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	ntobj_version: () => number;
	ntobj_in_ptr: () => number;
	ntobj_out_ptr: () => number;
	ntobj_normalize_path: (len: number) => number;
	ntobj_classify_namespace: (len: number) => number;
	ntobj_handles_reset: () => void;
	ntobj_handle_alloc: (kind: number, token: number) => number;
	ntobj_handle_close: (h: number) => number;
	ntobj_handle_count: () => number;
	ntobj_handle_lookup: (h: number) => bigint;
}

let cachedExports: NtObjWasmExports | null = null;

export function isNtObjWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(NTOBJ_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetNtObjWasmForTest(): void { cachedExports = null; }

export async function initNtObjWasmFromBytes(bytes: BufferSource): Promise<NtObjWasmExports | null> {
	if (!isNtObjWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-ntobj.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as NtObjWasmExports;
	return cachedExports;
}

export async function initNtObjWasmFromUrl(url: string = DEFAULT_NTOBJ_WASM_URL): Promise<NtObjWasmExports | null> {
	if (!isNtObjWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initNtObjWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getNtObjWasmExports(): NtObjWasmExports | null { return cachedExports; }
