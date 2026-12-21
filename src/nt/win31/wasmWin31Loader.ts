// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-win31.wasm
// Default-ON, opt-out via localStorage['vibebox.win31Wasm'] === '0'.

export const WIN31_WASM_FLAG = 'vibebox.win31Wasm';
export const DEFAULT_WIN31_WASM_URL = '/vibedos-wasm/vibe-win31.wasm';

export interface Win31WasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	win31_version: () => number;
	win31_in_ptr: () => number;
	win31_meta_ptr: () => number;
	win31_out_ptr: () => number;
	win31_grp_ptr: () => number;
	win31_mdi_ptr: () => number;
	win31_chrome_ptr: () => number;
	win31_parse_grp_header: (len: number) => number;
	win31_ini_get: (iniLen: number, secLen: number, keyLen: number) => number;
	win31_mdi_reset: () => void;
	win31_mdi_add: (id: number, x: number, y: number, w: number, h: number) => number;
	win31_mdi_cascade: (sx: number, sy: number, step: number, w: number, h: number) => void;
	win31_render_window: (w: number, h: number, active: number) => number;
}

let cachedExports: Win31WasmExports | null = null;

export function isWin31WasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WIN31_WASM_FLAG) !== '0';
		}
	} catch {
		// ignore storage errors
	}
	return true;
}

export function resetWin31WasmForTest(): void {
	cachedExports = null;
}

export async function initWin31WasmFromBytes(bytes: BufferSource): Promise<Win31WasmExports | null> {
	if (!isWin31WasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-win31.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as Win31WasmExports;
	return cachedExports;
}

export async function initWin31WasmFromUrl(url: string = DEFAULT_WIN31_WASM_URL): Promise<Win31WasmExports | null> {
	if (!isWin31WasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWin31WasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWin31WasmExports(): Win31WasmExports | null {
	return cachedExports;
}
