// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-wmplayer.wasm
// Default-ON, opt-out via localStorage['vibebox.wmplayerWasm'] === '0'.

export const WMPLAYER_WASM_FLAG = 'vibebox.wmplayerWasm';
export const DEFAULT_WMPLAYER_WASM_URL = '/vibedos-wasm/vibe-wmplayer.wasm';

export interface WmplayerWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	wmplayer_version: () => number;
	wmplayer_vis_ptr: () => number;
	wmplayer_bars_ptr: () => number;
	wmplayer_eq_ptr: () => number;
	wmplayer_reset: () => void;
	wmplayer_set_playlist: (count: number, repeat: number) => void;
	wmplayer_play: () => void;
	wmplayer_pause: () => void;
	wmplayer_stop: () => void;
	wmplayer_state: () => number;
	wmplayer_next: () => number;
	wmplayer_prev: () => number;
	wmplayer_apply_eq_preset: (preset: number) => void;
	wmplayer_render_spectrum: (w: number, h: number) => number;
}

let cachedExports: WmplayerWasmExports | null = null;

export function isWmplayerWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(WMPLAYER_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetWmplayerWasmForTest(): void { cachedExports = null; }

export async function initWmplayerWasmFromBytes(bytes: BufferSource): Promise<WmplayerWasmExports | null> {
	if (!isWmplayerWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-wmplayer.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as WmplayerWasmExports;
	return cachedExports;
}

export async function initWmplayerWasmFromUrl(url: string = DEFAULT_WMPLAYER_WASM_URL): Promise<WmplayerWasmExports | null> {
	if (!isWmplayerWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initWmplayerWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getWmplayerWasmExports(): WmplayerWasmExports | null { return cachedExports; }
