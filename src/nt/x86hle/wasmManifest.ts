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
