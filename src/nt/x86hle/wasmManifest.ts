// Manifest loader and cache-busting URL resolver for /vibedos-wasm/*.wasm.
// Mirrors the /vibedos-states/manifest.json pattern in src/dom/vibebox/vibeDosBridge.ts
// so rebuilt WASM modules get ?h=<12-hex-sha256> and never serve stale cached bytes.

export const WASM_MANIFEST_PATH = '/vibedos-wasm/manifest.json';

let wasmManifestPromise: Promise<Record<string, string>> | null = null;

export function resetWasmManifestForTest(): void {
	wasmManifestPromise = null;
}

export function loadWasmManifest(
	resolveUrl: (path: string) => string = (p) => p,
): Promise<Record<string, string>> {
	if (wasmManifestPromise) return wasmManifestPromise;
	wasmManifestPromise = (async (): Promise<Record<string, string>> => {
		if (typeof fetch !== 'function') return {};
		try {
			const res = await fetch(resolveUrl(WASM_MANIFEST_PATH), { cache: 'no-cache' });
			if (!res.ok) return {};
			const raw: unknown = await res.json();
			if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
			const manifest: Record<string, string> = {};
			for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
				if (typeof value === 'string' && value.trim().length > 0) {
					manifest[key] = value.trim();
				}
			}
			return manifest;
		} catch {
			return {};
		}
	})();
	return wasmManifestPromise;
}

function extractWasmManifestKey(wasmUrl: string): string | null {
	const trimmed = wasmUrl.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith('/vibedos-wasm/')) {
		const q = trimmed.indexOf('?');
		const h = trimmed.indexOf('#');
		const end = q === -1 ? (h === -1 ? trimmed.length : h) : h === -1 ? q : Math.min(q, h);
		return trimmed.slice(0, end);
	}
	try {
		const origin =
			typeof location !== 'undefined' && location?.origin && location.origin !== 'null'
				? location.origin
				: 'http://localhost';
		const parsed = new URL(trimmed, origin);
		if (parsed.pathname.startsWith('/vibedos-wasm/')) {
			return parsed.pathname;
		}
	} catch {
		// Ignore unparseable URLs.
	}
	return null;
}

export function resolveVersionedWasmUrl(
	wasmUrl: string,
	manifest: Readonly<Record<string, string>>,
): string {
	const key = extractWasmManifestKey(wasmUrl);
	const hash =
		key && Object.prototype.hasOwnProperty.call(manifest, key) && manifest[key]
			? manifest[key]
			: null;
	if (!hash) return wasmUrl;

	const hashIdx = wasmUrl.indexOf('#');
	const withoutFragment = hashIdx === -1 ? wasmUrl : wasmUrl.slice(0, hashIdx);
	const fragment = hashIdx === -1 ? '' : wasmUrl.slice(hashIdx);
	const queryIdx = withoutFragment.indexOf('?');
	const pathPart = queryIdx === -1 ? withoutFragment : withoutFragment.slice(0, queryIdx);
	const params = new URLSearchParams(queryIdx === -1 ? '' : withoutFragment.slice(queryIdx + 1));
	params.set('h', hash);
	return `${pathPart}?${params.toString()}${fragment}`;
}

export interface WasmShardEntry {
	file: string;
	bytes: number;
	sha256: string;
}

export interface WasmShardsManifest {
	stem: string;
	totalBytes: number;
	shardCount: number;
	shards: WasmShardEntry[];
}

export function resolveShardedWasmUrls(
	wasmUrl: string,
	manifest: Readonly<Record<string, string>>,
	shardsManifest?: WasmShardsManifest | null,
): string[] {
	if (!shardsManifest || !Array.isArray(shardsManifest.shards) || shardsManifest.shards.length === 0) {
		return [resolveVersionedWasmUrl(wasmUrl, manifest)];
	}
	const key = extractWasmManifestKey(wasmUrl) ?? wasmUrl.split('?')[0].split('#')[0];
	const slashIdx = key.lastIndexOf('/');
	const baseDir = slashIdx === -1 ? '' : key.slice(0, slashIdx + 1);
	return shardsManifest.shards.map((shard) => {
		const shardPath = shard.file.startsWith('/') ? shard.file : `${baseDir}${shard.file}`;
		return resolveVersionedWasmUrl(shardPath, manifest);
	});
}

const shardsManifestCache = new Map<string, Promise<WasmShardsManifest | null>>();

export function resetWasmShardsManifestForTest(): void {
	shardsManifestCache.clear();
}

export function deriveWasmShardsManifestUrl(wasmUrl: string): string {
	const hashIdx = wasmUrl.indexOf('#');
	const withoutFragment = hashIdx === -1 ? wasmUrl : wasmUrl.slice(0, hashIdx);
	const queryIdx = withoutFragment.indexOf('?');
	const pathPart = queryIdx === -1 ? withoutFragment : withoutFragment.slice(0, queryIdx);
	if (pathPart.toLowerCase().endsWith('.shards.json')) return pathPart;
	if (pathPart.toLowerCase().endsWith('.wasm')) {
		return `${pathPart.slice(0, -5)}.shards.json`;
	}
	return `${pathPart}.shards.json`;
}

function isValidShardsManifest(raw: unknown): raw is WasmShardsManifest {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
	const obj = raw as Record<string, unknown>;
	if (typeof obj.stem !== 'string' || obj.stem.length === 0) return false;
	if (typeof obj.totalBytes !== 'number' || !Number.isFinite(obj.totalBytes) || obj.totalBytes <= 0) {
		return false;
	}
	if (typeof obj.shardCount !== 'number' || !Number.isInteger(obj.shardCount) || obj.shardCount <= 0) {
		return false;
	}
	if (!Array.isArray(obj.shards) || obj.shards.length === 0) return false;
	for (const entry of obj.shards) {
		if (!entry || typeof entry !== 'object') return false;
		const e = entry as Record<string, unknown>;
		if (typeof e.file !== 'string' || e.file.length === 0) return false;
		if (typeof e.bytes !== 'number' || !Number.isFinite(e.bytes) || e.bytes <= 0) return false;
		if (typeof e.sha256 !== 'string' || e.sha256.length === 0) return false;
	}
	return true;
}

export function loadWasmShardsManifest(
	wasmUrl: string,
	options: { resolveUrl?: (path: string) => string; fetchFn?: typeof fetch } = {},
): Promise<WasmShardsManifest | null> {
	const doFetch = options.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
	if (!doFetch) return Promise.resolve(null);
	const manifestUrl = deriveWasmShardsManifestUrl(wasmUrl);
	const resolve = options.resolveUrl ?? ((p: string) => p);
	const resolvedUrl = resolve(manifestUrl);
	// Only cache when using the global fetch so isolated test fetchFns do not share hits/misses.
	const useCache = !options.fetchFn;
	if (useCache) {
		const cached = shardsManifestCache.get(resolvedUrl);
		if (cached) return cached;
	}
	const promise = (async (): Promise<WasmShardsManifest | null> => {
		try {
			const res = await doFetch(resolvedUrl, { cache: 'no-cache' });
			if (!res || !res.ok) return null;
			const raw: unknown = await res.json();
			return isValidShardsManifest(raw) ? raw : null;
		} catch {
			return null;
		}
	})();
	if (useCache) {
		shardsManifestCache.set(resolvedUrl, promise);
	}
	return promise;
}
