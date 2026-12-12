// Loads public/vibedos-wasm/vibe-hot.wasm (rust/crates/vibe-hot) with zero imports
// and exposes synchronous C-ABI wrappers (currently streaming RFC 7932 Brotli decode).
// Callers keep their TypeScript implementation as fallback while the module is loading
// or if WebAssembly instantiation fails.

export interface VibeHotExports {
	memory: WebAssembly.Memory;
	hot_alloc(len: number): number;
	hot_free(ptr: number, len: number): void;
	hot_brotli_open(len: number): number;
	hot_brotli_in_ptr(job: number): number;
	hot_brotli_pull(job: number): number;
	hot_brotli_out_ptr(job: number): number;
	hot_brotli_status(job: number): number;
	hot_brotli_close(job: number): void;
}

let cachedExports: VibeHotExports | null = null;
let loadPromise: Promise<VibeHotExports | null> | null = null;
let disabled = false;

export function setVibeHotEnabled(enabled: boolean): void {
	disabled = !enabled;
}

export function isVibeHotReady(): boolean {
	return !disabled && cachedExports !== null;
}

export function getVibeHotExports(): VibeHotExports | null {
	return disabled ? null : cachedExports;
}

export async function initVibeHotFromBytes(bytes: Uint8Array | ArrayBuffer): Promise<VibeHotExports | null> {
	if (cachedExports) return cachedExports;
	try {
		const buf = bytes instanceof Uint8Array
			? bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
				? bytes.buffer
				: bytes.slice().buffer
			: bytes;
		const { instance } = await WebAssembly.instantiate(buf as ArrayBuffer, {});
		cachedExports = instance.exports as unknown as VibeHotExports;
		return cachedExports;
	} catch {
		return null;
	}
}

export function ensureVibeHotLoaded(url = '/vibedos-wasm/vibe-hot.wasm'): Promise<VibeHotExports | null> {
	if (disabled) return Promise.resolve(null);
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;
	if (typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
		return Promise.resolve(null);
	}
	loadPromise = (async () => {
		try {
			const res = await fetch(url);
			if (!res.ok) return null;
			const buf = await res.arrayBuffer();
			return await initVibeHotFromBytes(buf);
		} catch {
			return null;
		}
	})();
	return loadPromise;
}

// Synchronous streaming Brotli decode via vibe-hot.wasm.
// Returns null if WASM is not loaded yet or if the stream is invalid (caller falls back to JS).
export function hotBrotliDecode(input: Uint8Array): Uint8Array | null {
	if (disabled || !cachedExports) return null;
	const ex = cachedExports;
	const job = ex.hot_brotli_open(input.byteLength) >>> 0;
	if (job === 0) return null;
	try {
		const inPtr = ex.hot_brotli_in_ptr(job) >>> 0;
		new Uint8Array(ex.memory.buffer, inPtr, input.byteLength).set(input);
		const chunks: Uint8Array[] = [];
		let total = 0;
		for (;;) {
			const n = ex.hot_brotli_pull(job) >>> 0;
			if (n > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				const copy = new Uint8Array(n);
				copy.set(new Uint8Array(ex.memory.buffer, outPtr, n));
				chunks.push(copy);
				total += n;
			}
			const status = ex.hot_brotli_status(job) | 0;
			if (status === 1) break;
			if (status !== 0) return null;
		}
		if (chunks.length === 1) return chunks[0];
		const out = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			out.set(c, off);
			off += c.byteLength;
		}
		return out;
	} catch {
		return null;
	} finally {
		ex.hot_brotli_close(job);
	}
}

// Eagerly warm vibe-hot.wasm in browser and Web Worker contexts.
if (typeof self !== 'undefined' && typeof fetch === 'function' && typeof location !== 'undefined' && /^https?:/.test(location.protocol)) {
	void ensureVibeHotLoaded();
}
