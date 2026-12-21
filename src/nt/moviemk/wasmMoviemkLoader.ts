// Strictly typed loader & flag wrapper for public/vibedos-wasm/vibe-moviemk.wasm
// Default-ON, opt-out via localStorage['vibebox.moviemkWasm'] === '0'.

export const MOVIEMK_WASM_FLAG = 'vibebox.moviemkWasm';
export const DEFAULT_MOVIEMK_WASM_URL = '/vibedos-wasm/vibe-moviemk.wasm';

export interface MoviemkWasmExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	moviemk_version: () => number;
	moviemk_audio_ready: () => number;
	moviemk_reset: () => void;
	moviemk_clip_count: () => number;
	moviemk_total_duration_ms: () => number;
	moviemk_add_clip: (id: number, durationMs: number) => number;
	moviemk_set_transition: (idx: number, trans: number, transMs: number) => number;
	moviemk_seek: (ms: number) => void;
	moviemk_playhead_ms: () => number;
	moviemk_split_at_playhead: () => number;
	moviemk_clip_index_at: (ms: number) => number;
}

let cachedExports: MoviemkWasmExports | null = null;

export function isMoviemkWasmEnabled(): boolean {
	try {
		if (typeof globalThis.localStorage !== 'undefined') {
			return globalThis.localStorage.getItem(MOVIEMK_WASM_FLAG) !== '0';
		}
	} catch { /* ignore */ }
	return true;
}

export function resetMoviemkWasmForTest(): void { cachedExports = null; }

export async function initMoviemkWasmFromBytes(bytes: BufferSource): Promise<MoviemkWasmExports | null> {
	if (!isMoviemkWasmEnabled()) return null;
	const mod = await WebAssembly.compile(bytes);
	if (WebAssembly.Module.imports(mod).length !== 0) {
		throw new Error('vibe-moviemk.wasm must have zero imports');
	}
	const inst = await WebAssembly.instantiate(mod, {});
	cachedExports = inst.exports as MoviemkWasmExports;
	return cachedExports;
}

export async function initMoviemkWasmFromUrl(url: string = DEFAULT_MOVIEMK_WASM_URL): Promise<MoviemkWasmExports | null> {
	if (!isMoviemkWasmEnabled()) return null;
	if (cachedExports) return cachedExports;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`failed to fetch ${url}: ${res.status}`);
	return initMoviemkWasmFromBytes(new Uint8Array(await res.arrayBuffer()));
}

export function getMoviemkWasmExports(): MoviemkWasmExports | null { return cachedExports; }
