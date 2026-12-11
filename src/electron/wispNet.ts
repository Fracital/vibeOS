// Real Wisp/libcurl HTTP/HTTPS transport for vibeOS Electron apps.
// Routes cross-origin http(s):// requests through vendored /scripts/net/libcurl.js
// and the vibeOS Wisp relay so Electron apps can reach external APIs without CORS blocks.
import { getRelayUrl, PRIMARY_RELAY } from '../dom/relayEndpoints';
import { assetUrl } from '../dom/types';

export const WISP_ENDPOINT = PRIMARY_RELAY;
export const LIBCURL_WASM_PATH = '/scripts/net/libcurl.wasm';

declare const libcurl: LibcurlGlobal | undefined;

export interface LibcurlGlobal {
	load_wasm(url: string): Promise<void> | void;
	set_websocket(url: string): void;
	fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
	readonly ready?: boolean;
	readonly websocket_url?: string;
	readonly events?: EventTarget;
	onload?: () => void;
}

let readyPromise: Promise<LibcurlGlobal> | null = null;
let readyEndpoint: string | null = null;

function getLibcurl(): LibcurlGlobal | undefined {
	const g = globalThis as unknown as { libcurl?: LibcurlGlobal };
	if (g.libcurl) return g.libcurl;
	// /scripts/net/libcurl.js declares top-level `const libcurl = ...`, which is
	// a global lexical binding rather than a property on globalThis/window.
	// Use indirect eval as fallback so obfuscated/VM-wrapped bundles still see it.
	try {
		if (typeof libcurl !== 'undefined') return libcurl;
	} catch {
		// Ignore ReferenceError in strict/isolated scopes.
	}
	try {
		const indirect = (0, eval)('typeof libcurl !== "undefined" ? libcurl : undefined') as LibcurlGlobal | undefined;
		if (indirect) {
			g.libcurl = indirect;
			return indirect;
		}
	} catch {
		// Indirect eval unavailable (e.g. strict CSP).
	}
	return undefined;
}

type ProxyFetchFn = (url: string, init?: RequestInit) => Promise<Response>;
let stompProxyFetch: ProxyFetchFn | null = null;

export function setWispProxyFetch(fn: ProxyFetchFn | null): void {
	stompProxyFetch = fn;
	(globalThis as unknown as { __vibeosWispProxyFetch?: ProxyFetchFn | null }).__vibeosWispProxyFetch = fn;
}

function getStompProxyFetch(): ProxyFetchFn | null {
	if (stompProxyFetch) return stompProxyFetch;
	const g = globalThis as unknown as { __vibeosWispProxyFetch?: ProxyFetchFn | null };
	return typeof g.__vibeosWispProxyFetch === 'function' ? g.__vibeosWispProxyFetch : null;
}

function isHttpUrl(urlStr: string): boolean {
	return /^https?:\/\//i.test(urlStr);
}

function isCrossOriginUrl(urlStr: string): boolean {
	if (!isHttpUrl(urlStr)) return false;
	if (typeof location === 'undefined' || !location.origin || location.origin === 'null') {
		return true;
	}
	try {
		return new URL(urlStr).origin !== location.origin;
	} catch {
		return false;
	}
}

function headersToRecord(input?: HeadersInit): Record<string, string> {
	const out: Record<string, string> = {};
	if (!input) return out;
	if (typeof (input as Headers).forEach === 'function') {
		(input as Headers).forEach((value, key) => {
			out[key] = value;
		});
		return out;
	}
	if (Array.isArray(input)) {
		for (const pair of input) {
			if (pair && pair.length >= 2) {
				out[String(pair[0])] = String(pair[1]);
			}
		}
		return out;
	}
	for (const [key, value] of Object.entries(input as Record<string, string>)) {
		if (value !== undefined) {
			out[key] = String(value);
		}
	}
	return out;
}

function makeAbortError(): Error {
	if (typeof DOMException !== 'undefined') {
		return new DOMException('The operation was aborted.', 'AbortError');
	}
	const err = new Error('The operation was aborted.');
	err.name = 'AbortError';
	return err;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

async function normalizeResponse(raw: Response, requestUrl: string, method: string): Promise<Response> {
	const headers = new Headers();
	if (raw.headers) {
		if (typeof raw.headers.forEach === 'function') {
			raw.headers.forEach((value, key) => {
				try {
					headers.append(key, value);
				} catch {
					// Ignore invalid header names/values returned by upstream servers.
				}
			});
		} else if (typeof (raw.headers as unknown as Iterable<[string, string]>)[Symbol.iterator] === 'function') {
			for (const [key, value] of raw.headers as unknown as Iterable<[string, string]>) {
				try {
					headers.append(key, value);
				} catch {
					// Ignore invalid headers.
				}
			}
		}
	}

	const status = typeof raw.status === 'number' && raw.status >= 200 && raw.status <= 599 ? raw.status : 200;
	const statusText = typeof raw.statusText === 'string' ? raw.statusText : '';
	const noBody = method === 'HEAD' || NULL_BODY_STATUSES.has(status);

	let body: BodyInit | null = null;
	if (!noBody) {
		if (raw.body) {
			body = raw.body;
		} else if (typeof raw.arrayBuffer === 'function') {
			const ab = await raw.arrayBuffer();
			body = ab.byteLength > 0 ? ab : null;
		}
	}

	const normalized = new Response(body, { status, statusText, headers });
	const finalUrl = raw.url || requestUrl;
	try {
		Object.defineProperty(normalized, 'url', { value: finalUrl, configurable: true });
		Object.defineProperty(normalized, 'redirected', {
			value: Boolean(raw.redirected || (finalUrl && finalUrl !== requestUrl)),
			configurable: true,
		});
	} catch {
		// Some runtimes freeze Response properties; ignore if non-configurable.
	}
	return normalized;
}

export function ensureWispTransport(wispUrl = getRelayUrl()): Promise<LibcurlGlobal> {
	if (readyPromise && readyEndpoint === wispUrl) {
		return readyPromise;
	}

	readyEndpoint = wispUrl;
	readyPromise = (async () => {
		const libcurl = getLibcurl();
		if (!libcurl) {
			throw new Error('libcurl.js is not loaded on globalThis');
		}
		if (!libcurl.ready) {
			let wasmUrl = LIBCURL_WASM_PATH;
			try {
				wasmUrl = assetUrl(LIBCURL_WASM_PATH);
			} catch {
				wasmUrl = LIBCURL_WASM_PATH;
			}
			const loadDone = new Promise<void>((resolve) => {
				if (libcurl.ready) {
					resolve();
					return;
				}
				const onLoad = () => resolve();
				libcurl.events?.addEventListener('load', onLoad, { once: true });
				setTimeout(resolve, 4000);
			});
			await libcurl.load_wasm(wasmUrl);
			if (!libcurl.ready) {
				await loadDone;
			}
		}
		if (libcurl.websocket_url !== wispUrl) {
			libcurl.set_websocket(wispUrl);
		}
		return libcurl;
	})().catch((err: unknown) => {
		readyPromise = null;
		readyEndpoint = null;
		throw err;
	});

	return readyPromise;
}

export function resetWispTransport(): void {
	readyPromise = null;
	readyEndpoint = null;
}

export async function wispFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const isRequest = Boolean(
		input &&
			typeof input === 'object' &&
			'url' in input &&
			typeof (input as Request).clone === 'function'
	);
	const reqInput = isRequest ? (input as Request) : null;
	const urlStr =
		typeof input === 'string'
			? input
			: input instanceof URL
				? input.href
				: reqInput
					? reqInput.url
					: String(input);

	const signal = init?.signal ?? reqInput?.signal;
	if (signal?.aborted) {
		throw makeAbortError();
	}

	if (!isCrossOriginUrl(urlStr)) {
		return globalThis.fetch(input, init);
	}

	const method = (init?.method ?? reqInput?.method ?? 'GET').toUpperCase();
	const mergedHeaders: Record<string, string> = {};
	if (reqInput) {
		Object.assign(mergedHeaders, headersToRecord(reqInput.headers));
	}
	if (init?.headers) {
		Object.assign(mergedHeaders, headersToRecord(init.headers));
	}

	const curlInit: RequestInit = {
		method,
		headers: mergedHeaders,
		redirect: init?.redirect ?? reqInput?.redirect ?? 'follow',
	};
	if (signal) {
		curlInit.signal = signal;
	}

	if (method !== 'GET' && method !== 'HEAD') {
		if (init?.body !== undefined && init.body !== null) {
			curlInit.body = init.body;
		} else if (reqInput) {
			const ab = await reqInput.clone().arrayBuffer();
			if (ab.byteLength > 0) {
				curlInit.body = new Uint8Array(ab);
			}
		}
	}

	const libcurl = getLibcurl();
	if (libcurl) {
		const readyLibcurl = await ensureWispTransport();
		if (signal?.aborted) {
			throw makeAbortError();
		}
		const raw = await readyLibcurl.fetch(urlStr, curlInit);
		return normalizeResponse(raw, urlStr, method);
	}

	const proxyFetch = getStompProxyFetch();
	if (proxyFetch) {
		const raw = await proxyFetch(urlStr, curlInit);
		return normalizeResponse(raw, urlStr, method);
	}

	return globalThis.fetch(input, init);
}
