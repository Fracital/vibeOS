// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-desktop.wasm
// Default-ON, opt-out via localStorage['vibebox.desktopWasm'] === '0'.

export const DESKTOP_WASM_FLAG = 'vibebox.desktopWasm';
export const DEFAULT_DESKTOP_WASM_URL = '/vibedos-wasm/vibe-desktop.wasm';

export interface DesktopWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	desktop_version: () => number;
	desktop_wins_ptr: () => number;
	desktop_out_rect_ptr: () => number;
	desktop_set_win_count: (n: number) => void;
	desktop_hit_test: (px: number, py: number) => number;
	desktop_raise_window: (hwnd: number) => number;
	desktop_rect_union: (al: number, at: number, ar: number, ab: number, bl: number, bt: number, br: number, bb: number) => number;
	desktop_rect_intersect: (al: number, at: number, ar: number, ab: number, bl: number, bt: number, br: number, bb: number) => number;
	desktop_icon_grid_pos: (index: number, workH: number, cellH: number) => number;
}

let cachedExports: DesktopWasmExports | null = null;

export function isDesktopWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(DESKTOP_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetDesktopWasmForTest(): void { cachedExports = null; }

export async function initDesktopWasmFromBytes(bytes: BufferSource): Promise<DesktopWasmExports | null> {
	if (!isDesktopWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-desktop.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as DesktopWasmExports;
	return cachedExports;
}

export async function initDesktopWasmFromUrl(url: string = DEFAULT_DESKTOP_WASM_URL): Promise<DesktopWasmExports | null> {
	if (!isDesktopWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initDesktopWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getDesktopWasmExports(): DesktopWasmExports | null { return cachedExports; }
