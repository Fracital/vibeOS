// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-win95-shell.wasm
// Default-ON, opt-out via localStorage['vibebox.win95ShellWasm'] === '0'.

export const WIN95_SHELL_WASM_FLAG = 'vibebox.win95ShellWasm';
export const DEFAULT_WIN95_SHELL_WASM_URL = '/vibedos-wasm/vibe-win95-shell.wasm';

export interface Win95ShellWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win95_version: () => number;
	win95_in_ptr: () => number;
	win95_lnk_ptr: () => number;
	win95_chrome_ptr: () => number;
	win95_parse_lnk_header: (len: number) => number;
	win95_taskbar_reset: () => void;
	win95_toggle_start_menu: () => number;
	win95_task_add: (id: number) => number;
	win95_task_remove: (id: number) => number;
	win95_task_active: () => number;
	win95_task_count: () => number;
	win95_render_bevel_rect: (w: number, h: number, sunken: number) => number;
}

let cachedExports: Win95ShellWasmExports | null = null;

export function isWin95ShellWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN95_SHELL_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWin95ShellWasmForTest(): void {
	cachedExports = null;
}

export async function initWin95ShellWasmFromBytes(
	bytes: BufferSource,
): Promise<Win95ShellWasmExports | null> {
	if (!isWin95ShellWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win95-shell.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win95ShellWasmExports;
	return cachedExports;
}

export async function initWin95ShellWasmFromUrl(
	url: string = DEFAULT_WIN95_SHELL_WASM_URL,
): Promise<Win95ShellWasmExports | null> {
	if (!isWin95ShellWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin95ShellWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin95ShellWasmExports(): Win95ShellWasmExports | null {
	return cachedExports;
}
