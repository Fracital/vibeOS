// Minecraft game assets (sounds, languages, the sound registry) fetched at run time from Mojang's
// servers for the player, the way the official launcher does: the version's asset index from
// piston-meta, then each object from resources.download.minecraft.net by its SHA-1. Neither host
// sends CORS headers for every file, so requests that fail directly go through the Wisp relay.
// Objects are checked against their hash and kept in CacheStorage, so the second start makes no
// requests. vibeOS hosts none of these files itself.

import { relayFetch } from './javaRunner';

// 1.12.2's assetIndex entry in its version file (piston-meta URLs carry the file's SHA-1, so
// this one never changes)
export const MC_1122_ASSET_INDEX = {
	id: '1.12',
	sha1: 'a21e1ded1a24ea1548dd8db0cf30b6acb02655a9',
	url: 'https://piston-meta.mojang.com/v1/packages/a21e1ded1a24ea1548dd8db0cf30b6acb02655a9/1.12.json',
};

const OBJECTS_BASE = 'https://resources.download.minecraft.net';
const CACHE_NAME = 'vibeos-minecraft-assets-v1';
// objects this large (music, records) are fetched on first read instead of before boot
const EAGER_MAX_BYTES = 512 * 1024;
const CONCURRENCY = 24;

export interface AssetObject {
	name: string;
	hash: string;
	size: number;
}

export interface AssetSet {
	indexId: string;
	index: Uint8Array;
	objects: AssetObject[];
	// hash -> bytes for every object fetched before boot
	eager: Map<string, Uint8Array>;
}

const directFails = new Set<string>();

async function fetchAny(url: string): Promise<Uint8Array> {
	const host = new URL(url).host;
	if (!directFails.has(host)) {
		try {
			const res = await fetch(url, { mode: 'cors' });
			if (res.ok) return new Uint8Array(await res.arrayBuffer());
		} catch {
			// no CORS from this host: use the relay from now on
		}
		directFails.add(host);
	}
	const res = await relayFetch(url, { method: 'GET' });
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
	return new Uint8Array(await res.arrayBuffer());
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
	const d = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes.slice().buffer));
	return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function openCache(): Promise<Cache | null> {
	try {
		return typeof caches !== 'undefined' ? await caches.open(CACHE_NAME) : null;
	} catch {
		return null;
	}
}

// a file by URL whose content must hash to sha1, from the cache or the network
async function fetchVerified(cache: Cache | null, url: string, sha1: string): Promise<Uint8Array> {
	if (cache) {
		const hit = await cache.match(url);
		if (hit) return new Uint8Array(await hit.arrayBuffer());
	}
	const bytes = await fetchAny(url);
	const got = await sha1Hex(bytes);
	if (got !== sha1) throw new Error(`${url}: SHA-1 ${got}, expected ${sha1}`);
	if (cache) {
		try {
			await cache.put(url, new Response(bytes.slice().buffer, { headers: { 'content-type': 'application/octet-stream' } }));
		} catch {
			// quota: keep going without caching
		}
	}
	return bytes;
}

export const objectUrl = (hash: string): string => `${OBJECTS_BASE}/${hash.slice(0, 2)}/${hash}`;

export async function loadMinecraftAssets(onProgress: (done: number, total: number) => void = () => {}): Promise<AssetSet> {
	const cache = await openCache();
	const index = await fetchVerified(cache, MC_1122_ASSET_INDEX.url, MC_1122_ASSET_INDEX.sha1);
	const parsed = JSON.parse(new TextDecoder().decode(index)) as { objects: Record<string, { hash: string; size: number }> };
	const objects = Object.entries(parsed.objects).map(([name, o]) => ({ name, hash: o.hash, size: o.size }));
	const wanted = objects.filter((o) => o.size <= EAGER_MAX_BYTES);
	const eager = new Map<string, Uint8Array>();
	let next = 0;
	let done = 0;
	const worker = async (): Promise<void> => {
		while (next < wanted.length) {
			const o = wanted[next++];
			try {
				eager.set(o.hash, await fetchVerified(cache, objectUrl(o.hash), o.hash));
			} catch (err) {
				// a missing object only silences that sound; the guest can still fetch it lazily
				console.warn('[mcAssets]', err);
			}
			onProgress(++done, wanted.length);
		}
	};
	await Promise.all(Array.from({ length: CONCURRENCY }, worker));
	return { indexId: MC_1122_ASSET_INDEX.id, index, objects, eager };
}

// one object on demand (music and records): the guest's first read of a lazy file
export async function fetchMinecraftObject(hash: string): Promise<Uint8Array> {
	return fetchVerified(await openCache(), objectUrl(hash), hash);
}
