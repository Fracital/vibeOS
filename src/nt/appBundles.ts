// Per-app launch bundles (.vab): everything a Win32 catalog app reads from the network
// between its launch and its first window, in one file the browser fetches in one request
// and keeps in CacheStorage, so a cold launch makes one round trip and a warm launch none.
// tooling/build-app-bundles.mjs writes them to /app-bundles/ from the launch traces in
// tooling/data/app-bundle-traces.json (tooling/probe-app-launch-requests.mjs --trace).
// The per-file paths (catalog packs, blobs, snapshots, AOT modules) stay as the fallback
// for anything a bundle does not carry.
//
// File layout: 'VAB1', u32 LE header length, header JSON (AppBundleHeader), then the entry
// payloads at the offsets the header gives, relative to the payload start. The container
// is not compressed: every entry is brotli already, either as its URL serves it (.br
// catalog packs, snapshots, AOT modules) or compressed by the builder (encoding 'br'), so
// a launch decodes only the entries it reads, in the places that decode them today.

import { brotliDecode } from '../dos/brotliDecode';

export const APP_BUNDLE_INDEX_URL = '/app-bundles/index.json';
const APP_BUNDLE_CACHE_NAME = 'vibeos-app-bundles-v1';

export interface AppBundleIndexEntry {
	url: string;
	bytes: number;
	sha256: string;
	entries: number;
	// a shared base bundle (one per Windows release) fetched in parallel with this one
	base?: string;
}

export interface AppBundleIndex {
	schemaVersion: number;
	generatedAt: string;
	bundles: Record<string, AppBundleIndexEntry>;
}

interface AppBundleEntryBase {
	offset: number;
	size: number;
	// 'br': the stored bytes are the builder's brotli of the content
	encoding?: 'br';
}

// a response body of a URL that a launch fetches through fetchWithAppBundle or the catalog
// client; `cache` names a CacheStorage cache the body is put in under the URL instead, for
// loaders that look there first (the AOT loader, in the page and in session workers)
export interface AppBundleUrlEntry extends AppBundleEntryBase {
	kind: 'url';
	url: string;
	cache?: string;
}

// a binary that WindowsPrefixManager.ensureCatalogBinary resolves from a release catalog
export interface AppBundleBinEntry extends AppBundleEntryBase {
	kind: 'bin';
	osId: string;
	name: string;
	arch: string;
	path: string;
	sha256: string;
	sourceOsId: string;
	rawSize: number;
}

export type AppBundleEntry = AppBundleUrlEntry | AppBundleBinEntry;

export interface AppBundleHeader {
	schemaVersion: number;
	key: string;
	entries: AppBundleEntry[];
}

export interface BundledCatalogBinary {
	entry: AppBundleBinEntry;
	bytes: Uint8Array;
}

// set by tooling/probe-app-launch-requests.mjs --trace: the probe reads what each launch
// asked for, in bundle terms, to build that launch's bundle
interface AppBundleTraceRecord {
	bins: Array<{ osId: string; name: string; preferArch?: string }>;
	urls: string[];
}
interface AppBundleTrace {
	current: string | null;
	records: Record<string, AppBundleTraceRecord>;
	opened: Record<string, boolean>;
}

interface StoredEntry<E> {
	entry: E;
	stored: Uint8Array;
	decoded?: Promise<Uint8Array>;
}

const urlEntries = new Map<string, StoredEntry<AppBundleUrlEntry>>();
const binEntries = new Map<string, StoredEntry<AppBundleBinEntry>>();
const openedBundles = new Map<string, Promise<boolean>>();
const pending = new Set<Promise<unknown>>();
let indexPromise: Promise<AppBundleIndex | null> | null = null;

function trace(): AppBundleTrace | null {
	const t = (globalThis as { __vibeosAppBundleTrace?: AppBundleTrace }).__vibeosAppBundleTrace;
	return t && typeof t === 'object' ? t : null;
}

function traceRecord(): AppBundleTraceRecord | null {
	const t = trace();
	if (!t || !t.current) return null;
	return (t.records[t.current] ??= { bins: [], urls: [] });
}

function binKey(osId: string, name: string): string {
	return `${osId.trim().toLowerCase()}:${name.replace(/^.*[/\\]/, '').trim().toLowerCase()}`;
}

function normalizeUrl(url: string): string {
	try {
		return new URL(url, globalThis.location?.href ?? 'http://localhost/').href;
	} catch {
		return url;
	}
}

// Off the main thread where the browser can: DecompressionStream('brotli') natively, else the
// brotli worker pool, else the JS decoder inline (Node, old browsers).
export async function decodeBrotliForBundle(raw: Uint8Array): Promise<Uint8Array> {
	if (typeof DecompressionStream !== 'undefined') {
		try {
			const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('brotli' as CompressionFormat));
			return new Uint8Array(await new Response(stream).arrayBuffer());
		} catch {
			// 'brotli' is not a supported format here
		}
	}
	if (typeof Worker !== 'undefined') {
		try {
			const { decodeBrotliOffThread } = await import('../dom/vibebox/brotliWorkerPool');
			return await decodeBrotliOffThread(raw);
		} catch {
			// decode inline below
		}
	}
	return brotliDecode(raw);
}

function decodedOf<E extends AppBundleEntryBase>(s: StoredEntry<E>): Promise<Uint8Array> {
	if (!s.decoded) s.decoded = s.entry.encoding === 'br' ? decodeBrotliForBundle(s.stored) : Promise.resolve(s.stored);
	return s.decoded;
}

let indexMissing = false;

export function loadAppBundleIndex(): Promise<AppBundleIndex | null> {
	if (indexMissing) return Promise.resolve(null);
	if (indexPromise) return indexPromise;
	if (typeof fetch !== 'function' || typeof globalThis.location === 'undefined') {
		return Promise.resolve(null);
	}
	const run = (async () => {
		try {
			const res = await fetch(APP_BUNDLE_INDEX_URL);
			if (res.status === 404 || res.status === 410) {
				indexMissing = true;
				return null;
			}
			if (!res.ok) {
				indexPromise = null;
				return null;
			}
			const contentType = res.headers?.get?.('content-type') ?? '';
			if (contentType.toLowerCase().includes('text/html')) {
				// SPA fallback served HTML instead of a staged bundle index.
				indexMissing = true;
				return null;
			}
			const parsed = (await res.json()) as AppBundleIndex;
			if (parsed && parsed.bundles) return parsed;
			indexMissing = true;
			return null;
		} catch (err) {
			if (err instanceof SyntaxError) {
				indexMissing = true;
				return null;
			}
			indexPromise = null;
			return null;
		}
	})();
	indexPromise = run;
	return run;
}

export function parseAppBundle(bytes: Uint8Array): { header: AppBundleHeader; payload: Uint8Array } {
	if (bytes[0] !== 0x56 || bytes[1] !== 0x41 || bytes[2] !== 0x42 || bytes[3] !== 0x31) {
		throw new Error('not a VAB1 app bundle');
	}
	const headerLen = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
	const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLen))) as AppBundleHeader;
	return { header, payload: bytes.subarray(8 + headerLen) };
}

async function openCache(name: string): Promise<Cache | null> {
	try {
		return typeof caches !== 'undefined' ? await caches.open(name) : null;
	} catch {
		// CacheStorage is unavailable in some private modes; the network path still works
		return null;
	}
}

// the bundle file, from CacheStorage when this exact build of it was stored before
async function fetchBundleBytes(entry: AppBundleIndexEntry): Promise<Uint8Array | null> {
	const cache = await openCache(APP_BUNDLE_CACHE_NAME);
	try {
		const hit = cache ? await cache.match(entry.url) : undefined;
		if (hit) {
			const buf = new Uint8Array(await hit.arrayBuffer());
			if (buf.byteLength === entry.bytes) return buf;
		}
	} catch {
		// fall through to the network
	}
	try {
		const res = await fetch(entry.url);
		if (!res.ok) return null;
		const buf = new Uint8Array(await res.arrayBuffer());
		if (cache) {
			void cache
				.put(entry.url, new Response(buf.slice(), { headers: { 'Content-Type': 'application/octet-stream' } }))
				.then(() => pruneBundleCache(cache, entry.url))
				.catch(() => {});
		}
		return buf;
	} catch {
		return null;
	}
}

// a rebuilt bundle gets a new content-hashed URL; drop the older builds of the same key
async function pruneBundleCache(cache: Cache, keepUrl: string): Promise<void> {
	const keep = normalizeUrl(keepUrl);
	const stem = keep.replace(/\.[0-9a-f]+\.vab$/, '');
	for (const req of await cache.keys()) {
		if (req.url !== keep && req.url.replace(/\.[0-9a-f]+\.vab$/, '') === stem) await cache.delete(req);
	}
}

// Puts the entries meant for another loader's CacheStorage there before the bundle counts as
// open, so that loader finds them on its first look.
async function seedCaches(entries: Array<StoredEntry<AppBundleUrlEntry>>): Promise<void> {
	const byCache = new Map<string, Array<StoredEntry<AppBundleUrlEntry>>>();
	for (const s of entries) {
		const list = byCache.get(s.entry.cache!) ?? [];
		list.push(s);
		byCache.set(s.entry.cache!, list);
	}
	await Promise.all(
		[...byCache].map(async ([name, list]) => {
			const cache = await openCache(name);
			if (!cache) return;
			await Promise.all(
				list.map(async (s) => {
					try {
						if (await cache.match(s.entry.url)) return;
						const body = (await decodedOf(s)).slice();
						await cache.put(s.entry.url, new Response(body, { headers: { 'Content-Type': 'application/octet-stream' } }));
					} catch {
						// the loader fetches it itself
					}
				}),
			);
		}),
	);
}

async function registerBundle(bytes: Uint8Array): Promise<void> {
	const { header, payload } = parseAppBundle(bytes);
	const cached: Array<StoredEntry<AppBundleUrlEntry>> = [];
	for (const e of header.entries) {
		const stored = payload.subarray(e.offset, e.offset + e.size);
		if (e.kind === 'url') {
			const s = { entry: e, stored };
			if (e.cache) cached.push(s);
			else {
				const norm = normalizeUrl(e.url);
				urlEntries.set(norm, s);
				const hashIdx = norm.indexOf('#');
				if (hashIdx > 0) {
					urlEntries.set(norm.slice(0, hashIdx), s);
				}
			}
		} else if (e.kind === 'bin') {
			binEntries.set(binKey(e.osId, e.name), { entry: e, stored });
		}
	}
	if (cached.length > 0) await seedCaches(cached);
}

async function openOne(entry: AppBundleIndexEntry): Promise<boolean> {
	const raw = await fetchBundleBytes(entry);
	if (!raw) return false;
	try {
		await registerBundle(raw);
		return true;
	} catch {
		return false;
	}
}

// Starts loading the bundle for a launch key (and its base bundle) and resolves true when it
// is registered, false when the key has no bundle. Calls for one key share one load.
export function openAppBundle(key: string): Promise<boolean> {
	const t = trace();
	if (t) {
		t.current = key;
		t.records[key] ??= { bins: [], urls: [] };
	}
	const existing = openedBundles.get(key);
	if (existing) return existing;
	const run = (async () => {
		const index = await loadAppBundleIndex();
		const entry = index?.bundles[key];
		if (!entry) return false;
		const [ok] = await Promise.all([openOne(entry), entry.base ? openAppBundle(entry.base) : Promise.resolve(false)]);
		return ok;
	})();
	openedBundles.set(key, run);
	pending.add(run);
	void run.then((ok) => {
		pending.delete(run);
		if (t) t.opened[key] = ok;
		if (!ok) openedBundles.delete(key);
	});
	return run;
}

async function settlePending(): Promise<void> {
	while (pending.size > 0) {
		await Promise.allSettled([...pending]);
	}
}

// The body a bundle carries for this URL as the URL serves it, waiting for bundles that are
// still loading.
export async function waitBundledUrl(url: string): Promise<Uint8Array | null> {
	const key = normalizeUrl(url);
	const lookup = (): StoredEntry<AppBundleUrlEntry> | undefined => {
		const exact = urlEntries.get(key);
		if (exact) return exact;
		const hashIdx = key.indexOf('#');
		return hashIdx > 0 ? urlEntries.get(key.slice(0, hashIdx)) : undefined;
	};
	let hit = lookup();
	if (!hit && pending.size > 0) {
		await settlePending();
		hit = lookup();
	}
	if (hit) return decodedOf(hit);
	traceRecord()?.urls.push(url);
	return null;
}

// Companion DLLs (e.g. mfc42u.dll, cards.dll) are stored in .vab bundles as
// kind:'url' entries under .../companions/<name>.br. Resolve and brotli-decode
// them so Win32SessionWorker.resolveDll gets the real PE DLL bytes locally.
export async function waitBundledCompanionDll(name: string): Promise<Uint8Array | null> {
	const clean = name.replace(/^.*[/\\]/, '').trim().toLowerCase();
	if (!clean) return null;
	const findEntry = (): { url: string; stored: StoredEntry<AppBundleUrlEntry> } | null => {
		const brSuffix = `/companions/${clean}.br`;
		const rawSuffix = `/companions/${clean}`;
		for (const [u, s] of urlEntries.entries()) {
			const lower = u.split('#')[0].toLowerCase();
			if (lower.endsWith(brSuffix) || lower.endsWith(rawSuffix)) {
				return { url: lower, stored: s };
			}
		}
		return null;
	};
	let hit = findEntry();
	if (!hit && pending.size > 0) {
		await settlePending();
		hit = findEntry();
	}
	if (!hit) return null;
	const payload = await decodedOf(hit.stored);
	if (hit.url.endsWith('.br') && !(payload[0] === 0x4d && payload[1] === 0x5a)) {
		return decodeBrotliForBundle(payload);
	}
	return payload;
}

// fetch, answered from a loaded bundle when it carries the URL
export async function fetchWithAppBundle(url: string, init?: RequestInit, fetchImpl: typeof fetch = fetch): Promise<Response> {
	const hit = await waitBundledUrl(url);
	if (hit) return new Response(hit.slice(), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
	return fetchImpl(url, init);
}

const FALLBACK_OS_ORDER = ['win11', 'win10', 'win81', 'win7', 'winxp', 'win2k', 'winme', 'win98', 'win95', 'winnt4'];

// A release catalog binary a bundle carries, waiting for bundles that are still loading.
export async function waitBundledCatalogBinary(
	osId: string,
	name: string,
	preferArch?: string,
): Promise<BundledCatalogBinary | null> {
	const matchesArch = (candidate: StoredEntry<AppBundleBinEntry> | undefined): boolean =>
		Boolean(
			candidate &&
				(!preferArch ||
					candidate.entry.arch === preferArch ||
					!/^(x86|x64|arm64)$/.test(candidate.entry.arch ?? '')),
		);

	const lookup = (): StoredEntry<AppBundleBinEntry> | undefined => {
		const exact = binEntries.get(binKey(osId, name));
		if (matchesArch(exact)) return exact;
		// Cross-edition fallback: if the active edition (e.g. win10/win11/win81) uses a
		// bundled Win7/WinXP/Win2k PE binary (such as mspaint.exe, calc.exe, or desk.cpl),
		// resolve it from the loaded bundle instead of missing.
		for (const fallbackOs of FALLBACK_OS_ORDER) {
			const candidate = binEntries.get(binKey(fallbackOs, name));
			if (matchesArch(candidate)) return candidate;
		}
		return undefined;
	};

	let hit = lookup();
	if (!hit && pending.size > 0) {
		await settlePending();
		hit = lookup();
	}
	if (hit) return { entry: hit.entry, bytes: await decodedOf(hit) };
	traceRecord()?.bins.push({ osId, name, preferArch });
	return null;
}
