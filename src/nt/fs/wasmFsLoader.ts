// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-fs.wasm
// Default-ON, opt-out via localStorage['vibebox.fsWasm'] === '0'.

export const FS_WASM_FLAG = 'vibebox.fsWasm';
export const DEFAULT_FS_WASM_URL = '/vibedos-wasm/vibe-fs.wasm';

export interface FsWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	fs_version: () => number;
	fs_in_ptr: () => number;
	fs_info_ptr: () => number;
	fs_probe_sector: (len: number) => number;
	fs_fat16_next_cluster: (cluster: number) => number;
	fs_is_mft_record_valid: (len: number) => number;
}

let cachedExports: FsWasmExports | null = null;

export function isFsWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(FS_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetFsWasmForTest(): void { cachedExports = null; }

export async function initFsWasmFromBytes(bytes: BufferSource): Promise<FsWasmExports | null> {
	if (!isFsWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-fs.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as FsWasmExports;
	return cachedExports;
}

export async function initFsWasmFromUrl(url: string = DEFAULT_FS_WASM_URL): Promise<FsWasmExports | null> {
	if (!isFsWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initFsWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getFsWasmExports(): FsWasmExports | null { return cachedExports; }
