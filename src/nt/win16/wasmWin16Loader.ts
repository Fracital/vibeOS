// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-win16.wasm
// Default-ON, opt-out via localStorage['vibebox.win16Wasm'] === '0'.

export const WIN16_WASM_FLAG = 'vibebox.win16Wasm';
export const DEFAULT_WIN16_WASM_URL = '/vibedos-wasm/vibe-win16.wasm';

export interface Win16WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win16_version: () => number;
	win16_abi_version: () => number;
	win16_reset: () => void;
	win16_str_buf_ptr: () => number;
	win16_str_buf_cap: () => number;
	// LDT / selectors
	win16_alloc_selector: (base: number, size: number, flags: number) => number;
	win16_alloc_selector_array: (count: number) => number;
	win16_free_selector: (sel: number) => number;
	win16_set_selector_base: (sel: number, base: number) => number;
	win16_set_selector_limit: (sel: number, limit: number) => number;
	win16_presto_chango_selector: (srcSel: number, dstSel: number) => number;
	win16_far_to_linear: (sel: number, off: number) => number;
	win16_is_bad_ptr: (sel: number, off: number, len: number) => number;
	win16_selector_base: (sel: number) => number;
	win16_selector_limit: (sel: number) => number;
	win16_selector_flags: (sel: number) => number;
	// Global heap
	win16_global_alloc: (size: number, flags: number) => number;
	win16_global_realloc: (sel: number, newSize: number, flags: number) => number;
	win16_global_free: (sel: number) => number;
	win16_global_lock: (sel: number) => number;
	win16_global_unlock: (sel: number) => number;
	win16_global_size: (sel: number) => number;
	win16_global_flags: (sel: number) => number;
	win16_global_compact: (minFree: number) => number;
	win16_global_free_count: () => number;
	// Local heap
	win16_local_heap_ptr: () => number;
	win16_local_init: (start: number, end: number) => number;
	win16_local_alloc: (flags: number, size: number) => number;
	win16_local_free: (handle: number) => number;
	win16_local_lock: (handle: number) => number;
	win16_local_unlock: (handle: number) => number;
	win16_local_size: (handle: number) => number;
	win16_local_flags: (handle: number) => number;
	win16_local_compact: (minFree: number) => number;
	// Local & global atom tables (Win3.1 CORE/KERNEL/ATOM.ASM)
	win16_init_atom_table: (size: number) => number;
	win16_add_atom: (len: number) => number;
	win16_find_atom: (len: number) => number;
	win16_delete_atom: (atom: number) => number;
	win16_get_atom_name: (atom: number, maxLen: number) => number;
	win16_global_add_atom: (len: number) => number;
	win16_global_find_atom: (len: number) => number;
	win16_global_delete_atom: (atom: number) => number;
	win16_global_get_atom_name: (atom: number, maxLen: number) => number;
	// Win3.1 ordinal resolution (9 real .DEF tables)
	win16_ordinal_strings_ptr: () => number;
	win16_ordinal_strings_len: () => number;
	win16_module_id_from_buf: (len: number) => number;
	win16_module_export_count: (moduleId: number) => number;
	win16_resolve_ordinal: (moduleId: number, ordinal: number) => number;
	win16_resolve_name: (moduleId: number, len: number) => number;
	// Thunk dispatch
	win16_clear_thunks: () => void;
	win16_register_thunk: (moduleId: number, ordinal: number, targetId: number) => number;
	win16_dispatch_thunk: (moduleId: number, ordinal: number) => number;
	// LZExpand SZDD decompressor
	win16_lz_in_ptr: () => number;
	win16_lz_in_cap: () => number;
	win16_lz_out_ptr: () => number;
	win16_lz_out_cap: () => number;
	win16_lz_is_szdd: (inLen: number) => number;
	win16_lz_expanded_size: (inLen: number) => number;
	win16_lz_decompress: (inLen: number) => number;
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
