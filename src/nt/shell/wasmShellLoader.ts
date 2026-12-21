// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-shell.wasm
// Default-ON, opt-out via localStorage['vibebox.shellWasm'] === '0'.

export const SHELL_WASM_FLAG = 'vibebox.shellWasm';
export const DEFAULT_SHELL_WASM_URL = '/vibedos-wasm/vibe-shell.wasm';

export interface ShellWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	shell_version: () => number;
	shell_a_ptr: () => number;
	shell_b_ptr: () => number;
	shell_out_ptr: () => number;
	shell_pidl_count: (len: number) => number;
	shell_cmp_logical: (lenA: number, lenB: number) => number;
	shell_path_ext: (len: number) => number;
}

let cachedExports: ShellWasmExports | null = null;

export function isShellWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(SHELL_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetShellWasmForTest(): void { cachedExports = null; }

export async function initShellWasmFromBytes(bytes: BufferSource): Promise<ShellWasmExports | null> {
	if (!isShellWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-shell.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as ShellWasmExports;
	return cachedExports;
}

export async function initShellWasmFromUrl(url: string = DEFAULT_SHELL_WASM_URL): Promise<ShellWasmExports | null> {
	if (!isShellWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initShellWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getShellWasmExports(): ShellWasmExports | null { return cachedExports; }
