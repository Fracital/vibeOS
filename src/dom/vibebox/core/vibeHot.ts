// Standalone loader for public/vibedos-wasm/vibe-hot.wasm (rust/crates/vibe-hot)
// exposing synchronous C-ABI wrappers for streaming RFC 7932 Brotli decode.
// Callers fall back to the JS decoder while the module is loading or if WebAssembly
// instantiation fails.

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

interface ResizableArrayBuffer extends ArrayBuffer {
	readonly maxByteLength: number;
	readonly resizable?: boolean;
	resize(newByteLength: number): void;
	transferToFixedLength?(newByteLength?: number): ArrayBuffer;
}

interface ResizableArrayBufferConstructor {
	new (byteLength: number, options?: { maxByteLength?: number }): ResizableArrayBuffer;
}

// Only use ResizableArrayBuffer when transferToFixedLength is also available: Blink's
// TextDecoder.decode() throws TypeError on resizable ArrayBuffers, so we convert the
// grown buffer back to a fixed-length ArrayBuffer in O(1) before returning it.
const SUPPORTS_RESIZABLE_ARRAY_BUFFER =
	typeof ArrayBuffer === 'function' &&
	typeof (ArrayBuffer.prototype as Partial<ResizableArrayBuffer>).resize === 'function' &&
	typeof (ArrayBuffer.prototype as Partial<ResizableArrayBuffer>).transferToFixedLength === 'function';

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

export async function reloadVibeHot(url = `/vibedos-wasm/vibe-hot.wasm?t=${Date.now()}`): Promise<VibeHotExports | null> {
	if (disabled || typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
		return null;
	}
	try {
		const res = await fetch(url, { cache: 'no-store' });
		if (!res.ok) return null;
		const buf = await res.arrayBuffer();
		const { instance } = await WebAssembly.instantiate(buf, {});
		cachedExports = instance.exports as unknown as VibeHotExports;
		loadPromise = Promise.resolve(cachedExports);
		return cachedExports;
	} catch {
		return null;
	}
}

const VIBE_HOT_CACHE_NAME = 'vibeos-vm-assets-v1';

function normalizeVibeHotUrl(url: string): string {
	const q = url.indexOf('?');
	if (q === -1) return url;
	const base = url.slice(0, q);
	const params = new URLSearchParams(url.slice(q + 1));
	params.delete('v');
	params.delete('h');
	const rest = params.toString();
	return rest ? `${base}?${rest}` : base;
}

function getSharedVibeHotBytePromises(): Map<string, Promise<ArrayBuffer | null>> {
	const g = globalThis as { __vibeHotBytePromises?: Map<string, Promise<ArrayBuffer | null>> };
	if (!g.__vibeHotBytePromises) {
		g.__vibeHotBytePromises = new Map();
	}
	return g.__vibeHotBytePromises;
}

async function fetchVibeHotBytesDedupe(url: string): Promise<ArrayBuffer | null> {
	const key = normalizeVibeHotUrl(url);
	const shared = getSharedVibeHotBytePromises();
	const inflight = shared.get(key);
	if (inflight) return inflight;

	const promise = (async (): Promise<ArrayBuffer | null> => {
		let cache: Cache | null = null;
		if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
			try {
				cache = await caches.open(VIBE_HOT_CACHE_NAME);
				const hit = await cache.match(key);
				if (hit && hit.ok) {
					return await hit.arrayBuffer();
				}
			} catch {
				cache = null;
			}
		}
		const res = await fetch(url);
		if (!res.ok) return null;
		const buf = await res.arrayBuffer();
		if (cache) {
			try {
				void cache
					.put(
						key,
						new Response(buf.slice(0), { headers: { 'content-type': 'application/wasm' } }),
					)
					.catch(() => {
						// Ignore Cache API quota or opaque-storage errors.
					});
			} catch {
				// Ignore Cache API errors.
			}
		}
		return buf;
	})();

	shared.set(key, promise);
	promise.then((buf) => {
		if (!buf && shared.get(key) === promise) shared.delete(key);
	}, () => {
		if (shared.get(key) === promise) shared.delete(key);
	});
	return promise;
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
			const buf = await fetchVibeHotBytesDedupe(url);
			if (!buf) {
				loadPromise = null;
				return null;
			}
			return await initVibeHotFromBytes(buf);
		} catch {
			loadPromise = null;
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

		// Fast path for streams that finish in a single pull (<= 8 MiB output):
		// avoids both intermediate chunk arrays and ResizableArrayBuffer reservation.
		const firstLen = ex.hot_brotli_pull(job) >>> 0;
		const firstStatus = ex.hot_brotli_status(job) | 0;
		if (firstStatus === 1) {
			const out = new Uint8Array(firstLen);
			if (firstLen > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				out.set(new Uint8Array(ex.memory.buffer, outPtr, firstLen));
			}
			return out;
		}
		if (firstStatus !== 0) return null;

		// Multi-chunk streaming path (> 8 MiB, e.g. 10-180 MiB .vds.br snapshots).
		// Grow a single ResizableArrayBuffer in place so each pull copies straight from
		// WASM linear memory into the final exact-sized buffer with zero merge copy
		// and half the peak memory of chunk-then-concat.
		if (SUPPORTS_RESIZABLE_ARRAY_BUFFER) {
			const ResizableCtor = ArrayBuffer as unknown as ResizableArrayBufferConstructor;
			let maxLen = Math.min(Math.max(input.byteLength * 16, firstLen * 4, 32 << 20), 1024 << 20);
			if (maxLen < firstLen) maxLen = firstLen;
			let ab = new ResizableCtor(firstLen, { maxByteLength: maxLen });
			let out = new Uint8Array(ab);
			let total = firstLen;
			if (firstLen > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				out.set(new Uint8Array(ex.memory.buffer, outPtr, firstLen), 0);
			}
			for (;;) {
				const n = ex.hot_brotli_pull(job) >>> 0;
				if (n > 0) {
					const nextTotal = total + n;
					if (nextTotal > ab.maxByteLength) {
						const nextMax = Math.max(nextTotal * 2, ab.maxByteLength * 2);
						const nextAb = new ResizableCtor(nextTotal, { maxByteLength: nextMax });
						const nextOut = new Uint8Array(nextAb);
						nextOut.set(out);
						ab = nextAb;
						out = nextOut;
					} else {
						ab.resize(nextTotal);
					}
					const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
					out.set(new Uint8Array(ex.memory.buffer, outPtr, n), total);
					total = nextTotal;
				}
				const status = ex.hot_brotli_status(job) | 0;
				if (status === 1) break;
				if (status !== 0) return null;
			}
			const fixed = ab.transferToFixedLength!(total);
			return new Uint8Array(fixed);
		}

		// Fallback for JS engines without ResizableArrayBuffer.
		const chunks: Uint8Array[] = [];
		let total = 0;
		if (firstLen > 0) {
			const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
			const copy = new Uint8Array(firstLen);
			copy.set(new Uint8Array(ex.memory.buffer, outPtr, firstLen));
			chunks.push(copy);
			total = firstLen;
		}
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
