// Manifest-based chunked asset delivery for large bundled Win32 apps
// (Roblox Studio, Roblox Player) whose individual executables exceed
// Cloudflare Pages' 25 MiB per-file cap.
//
// Each bundle lives under /app-bundles/<id>/ with:
//   - manifest.json (version 1, produced by tooling/stage-roblox-*.mjs)
//   - <chunkDir>/<sha256>.bin (content-addressed chunks, each <= 16 MiB)
//
// Requests for app URLs such as /roblox-studio/RobloxStudioBeta.exe are
// resolved through the manifest, fetched chunk by chunk, SHA-256 verified
// per chunk and per reassembled file, and cached in memory so duplicate
// extraFiles entries and subsequent launches reuse the same bytes.

export interface ChunkRef {
	hash: string;
	offset: number;
	size: number;
}

export interface ChunkedBundleFileEntry {
	path: string;
	size: number;
	sha256: string;
	chunks: ChunkRef[];
}

export interface ChunkedBundleManifest {
	version: number;
	id: string;
	entryExe: string;
	baseUrl?: string;
	defaultArgs?: string[];
	chunkDir?: string;
	chunkMaxBytes?: number;
	cfPagesMaxFileBytes?: number;
	totalSourceFiles?: number;
	totalSourceBytes?: number;
	uniqueChunks?: number;
	uniqueChunkBytes?: number;
	maxChunkBytes?: number;
	files: ChunkedBundleFileEntry[];
}

export interface ChunkedBundleRoute {
	/** URL pathname prefix requested by app specs (must start and end with '/'). */
	urlPrefix: string;
	/** Served base URL of the chunked bundle directory (no trailing slash). */
	bundleBaseUrl: string;
	/** Logical bundle identifier matching manifest.id. */
	bundleId: string;
}

export interface MatchedChunkedBundleUrl {
	bundleId: string;
	bundleBaseUrl: string;
	filePath: string;
}

export interface ChunkedBundleProgress {
	url: string;
	filePath: string;
	loadedBytes: number;
	totalBytes: number;
	chunksDone: number;
	chunksTotal: number;
}

export interface ChunkedBundleResolverOptions {
	fetchImpl?: typeof fetch;
	routes?: readonly ChunkedBundleRoute[];
	verifyFullFileSha256?: boolean;
	maxConcurrentChunks?: number;
	onProgress?: (progress: ChunkedBundleProgress) => void;
}

export interface ChunkedBundleResolver {
	resolveUrl(
		url: string,
		signal?: AbortSignal,
		onProgress?: (progress: ChunkedBundleProgress) => void,
	): Promise<Uint8Array | null>;
	getCachedFile(url: string): Uint8Array | undefined;
	getManifest(bundleBaseUrl: string, signal?: AbortSignal): Promise<ChunkedBundleManifest>;
	clearCache(): void;
}

export const CHUNKED_APP_BUNDLE_ROUTES: readonly ChunkedBundleRoute[] = Object.freeze([
	{
		urlPrefix: '/roblox-studio/',
		bundleBaseUrl: '/app-bundles/roblox-studio',
		bundleId: 'roblox-studio',
	},
	{
		urlPrefix: '/roblox-player/',
		bundleBaseUrl: '/app-bundles/roblox-player',
		bundleId: 'roblox-player',
	},
]);

const DUMMY_ORIGIN = 'http://vibeos.invalid';
const DEFAULT_MAX_CONCURRENT_CHUNKS = 6;
const HEX_DIGITS = '0123456789abcdef';
export const APP_BUNDLE_CACHE_NAME = 'vibeos-app-bundles-v1';

function toCacheKeyUrl(chunkUrl: string): string {
	try {
		const base = typeof globalThis.location?.href === 'string' ? globalThis.location.href : DUMMY_ORIGIN;
		return new URL(chunkUrl, base).href;
	} catch {
		return chunkUrl;
	}
}

interface LoadedManifest {
	manifest: ChunkedBundleManifest;
	chunkDir: string;
	fileIndex: Map<string, ChunkedBundleFileEntry>;
	fileIndexLower: Map<string, ChunkedBundleFileEntry>;
}

function createAbortError(): Error {
	if (typeof DOMException !== 'undefined') {
		return new DOMException('Aborted', 'AbortError');
	}
	const err = new Error('Aborted');
	err.name = 'AbortError';
	return err;
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(createAbortError());
	return new Promise<T>((resolve, reject) => {
		const onAbort = (): void => reject(createAbortError());
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(val) => {
				signal.removeEventListener('abort', onAbort);
				resolve(val);
			},
			(err) => {
				signal.removeEventListener('abort', onAbort);
				reject(err);
			},
		);
	});
}

function bytesToHex(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i]!;
		out += HEX_DIGITS[b >>> 4]! + HEX_DIGITS[b & 0x0f]!;
	}
	return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) {
		throw new Error('Web Crypto subtle.digest is unavailable for SHA-256 verification');
	}
	const input =
		bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
			? (bytes.buffer as ArrayBuffer)
			: (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
	const digest = await subtle.digest('SHA-256', input);
	return bytesToHex(new Uint8Array(digest));
}

function normalizeManifestPath(relPath: string): string {
	return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function matchChunkedBundleUrl(
	url: string,
	routes: readonly ChunkedBundleRoute[] = CHUNKED_APP_BUNDLE_ROUTES,
): MatchedChunkedBundleUrl | null {
	let pathname: string;
	try {
		pathname = new URL(url, DUMMY_ORIGIN).pathname;
	} catch {
		return null;
	}
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		decoded = pathname;
	}
	for (const route of routes) {
		const prefix = route.urlPrefix.endsWith('/') ? route.urlPrefix : `${route.urlPrefix}/`;
		if (decoded.startsWith(prefix)) {
			const filePath = normalizeManifestPath(decoded.slice(prefix.length));
			if (!filePath) return null;
			return {
				bundleId: route.bundleId,
				bundleBaseUrl: route.bundleBaseUrl.replace(/\/+$/, ''),
				filePath,
			};
		}
	}
	return null;
}

function parseManifest(raw: unknown, manifestUrl: string): LoadedManifest {
	if (!raw || typeof raw !== 'object') {
		throw new Error(`Invalid chunked bundle manifest at ${manifestUrl}: expected JSON object`);
	}
	const obj = raw as Partial<ChunkedBundleManifest>;
	if (obj.version !== 1) {
		throw new Error(`Unsupported chunked bundle manifest version ${String(obj.version)} at ${manifestUrl}`);
	}
	if (!Array.isArray(obj.files)) {
		throw new Error(`Invalid chunked bundle manifest at ${manifestUrl}: missing files array`);
	}
	const chunkDir = (typeof obj.chunkDir === 'string' && obj.chunkDir.trim() ? obj.chunkDir : 'chunks').replace(
		/^\/+|\/+$/g,
		'',
	);
	const fileIndex = new Map<string, ChunkedBundleFileEntry>();
	const fileIndexLower = new Map<string, ChunkedBundleFileEntry>();
	for (const entry of obj.files) {
		if (!entry || typeof entry.path !== 'string' || !Array.isArray(entry.chunks)) continue;
		const norm = normalizeManifestPath(entry.path);
		fileIndex.set(norm, entry);
		const lower = norm.toLowerCase();
		if (!fileIndexLower.has(lower)) {
			fileIndexLower.set(lower, entry);
		}
	}
	return {
		manifest: obj as ChunkedBundleManifest,
		chunkDir,
		fileIndex,
		fileIndexLower,
	};
}

function validateFileChunks(entry: ChunkedBundleFileEntry, bundleId: string): void {
	if (!Number.isInteger(entry.size) || entry.size < 0) {
		throw new Error(`Invalid file size ${String(entry.size)} for ${entry.path} in bundle ${bundleId}`);
	}
	let expectedOffset = 0;
	for (const chunk of entry.chunks) {
		if (!chunk || typeof chunk.hash !== 'string' || !/^[0-9a-f]{64}$/i.test(chunk.hash)) {
			throw new Error(`Invalid chunk hash in ${entry.path} (bundle ${bundleId})`);
		}
		if (!Number.isInteger(chunk.offset) || chunk.offset !== expectedOffset) {
			throw new Error(
				`Chunk offset mismatch in ${entry.path} (bundle ${bundleId}): expected ${expectedOffset}, got ${String(chunk.offset)}`,
			);
		}
		if (!Number.isInteger(chunk.size) || chunk.size < 0) {
			throw new Error(`Invalid chunk size ${String(chunk.size)} in ${entry.path} (bundle ${bundleId})`);
		}
		expectedOffset += chunk.size;
	}
	if (expectedOffset !== entry.size) {
		throw new Error(
			`Chunk total size mismatch in ${entry.path} (bundle ${bundleId}): expected ${entry.size}, got ${expectedOffset}`,
		);
	}
}

export function createChunkedBundleResolver(options: ChunkedBundleResolverOptions = {}): ChunkedBundleResolver {
	const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
	const routes = options.routes ?? CHUNKED_APP_BUNDLE_ROUTES;
	const verifyFullFileSha256 = options.verifyFullFileSha256 ?? true;
	const maxConcurrentChunks = Math.max(1, options.maxConcurrentChunks ?? DEFAULT_MAX_CONCURRENT_CHUNKS);

	const manifestCache = new Map<string, Promise<LoadedManifest>>();
	const fileCache = new Map<string, Uint8Array>();
	const fileCacheLower = new Map<string, Uint8Array>();
	const fileInFlight = new Map<string, Promise<Uint8Array>>();
	const chunkInFlight = new Map<string, Promise<Uint8Array>>();
	const urlMatchCache = new Map<string, MatchedChunkedBundleUrl | null>();
	let chunkCachePromise: Promise<Cache | null> | null = null;

	const openChunkCache = (): Promise<Cache | null> => {
		if (chunkCachePromise) return chunkCachePromise;
		if (typeof caches === 'undefined' || caches === null || typeof caches.open !== 'function') {
			return Promise.resolve(null);
		}
		chunkCachePromise = caches.open(APP_BUNDLE_CACHE_NAME).catch(() => null);
		return chunkCachePromise;
	};

	const matchUrl = (url: string): MatchedChunkedBundleUrl | null => {
		const cached = urlMatchCache.get(url);
		if (cached !== undefined) return cached;
		const matched = matchChunkedBundleUrl(url, routes);
		urlMatchCache.set(url, matched);
		return matched;
	};

	const loadManifest = (bundleBaseUrl: string): Promise<LoadedManifest> => {
		const normalizedBase = bundleBaseUrl.replace(/\/+$/, '');
		const cached = manifestCache.get(normalizedBase);
		if (cached) return cached;

		const manifestUrl = `${normalizedBase}/manifest.json`;
		const pending = (async (): Promise<LoadedManifest> => {
			const res = await fetchImpl(manifestUrl);
			if (!res.ok) {
				throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching ${manifestUrl}`.trim());
			}
			const json: unknown = await res.json();
			return parseManifest(json, manifestUrl);
		})().catch((err) => {
			manifestCache.delete(normalizedBase);
			throw err;
		});

		manifestCache.set(normalizedBase, pending);
		return pending;
	};

	const fetchVerifiedChunk = (chunkUrl: string, expectedHash: string, expectedSize: number): Promise<Uint8Array> => {
		const key = `${chunkUrl}\0${expectedHash.toLowerCase()}\0${expectedSize}`;
		const inFlight = chunkInFlight.get(key);
		if (inFlight) return inFlight;

		const pending = (async (): Promise<Uint8Array> => {
			const cache = await openChunkCache();
			const cacheKey = cache ? toCacheKeyUrl(chunkUrl) : '';
			if (cache) {
				try {
					const cachedRes = await cache.match(cacheKey);
					if (cachedRes) {
						const cachedBytes = new Uint8Array(await cachedRes.arrayBuffer());
						if (cachedBytes.byteLength === expectedSize) {
							return cachedBytes;
						}
						void cache.delete(cacheKey).catch(() => {});
					}
				} catch {
					// Ignore CacheStorage read errors and fall through to network fetch.
				}
			}

			const res = await fetchImpl(chunkUrl);
			if (!res.ok) {
				throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching chunk ${chunkUrl}`.trim());
			}
			const bytes = new Uint8Array(await res.arrayBuffer());
			if (bytes.byteLength !== expectedSize) {
				throw new Error(
					`Chunk size mismatch for ${chunkUrl}: expected ${expectedSize} bytes, got ${bytes.byteLength}`,
				);
			}
			const actualHash = await sha256Hex(bytes);
			if (actualHash !== expectedHash.toLowerCase()) {
				throw new Error(
					`Chunk SHA-256 mismatch for ${chunkUrl}: expected ${expectedHash.toLowerCase()}, got ${actualHash}`,
				);
			}

			if (cache) {
				const bodyCopy = new Uint8Array(bytes.byteLength);
				bodyCopy.set(bytes);
				void cache
					.put(
						cacheKey,
						new Response(bodyCopy, {
							status: 200,
							headers: {
								'Content-Type': 'application/octet-stream',
								'Cache-Control': 'public, max-age=31536000, immutable',
							},
						}),
					)
					.catch(() => {});
			}
			return bytes;
		})().finally(() => {
			chunkInFlight.delete(key);
		});

		chunkInFlight.set(key, pending);
		return pending;
	};

	const fetchAndAssembleFile = async (
		bundleBaseUrl: string,
		bundleId: string,
		chunkDir: string,
		entry: ChunkedBundleFileEntry,
		url: string,
		onProgress?: (progress: ChunkedBundleProgress) => void,
	): Promise<Uint8Array> => {
		validateFileChunks(entry, bundleId);
		const out = new Uint8Array(entry.size);
		if (entry.chunks.length === 0) {
			return out;
		}

		// Fetch chunks with bounded concurrency and place each verified slice at its offset.
		let nextIdx = 0;
		let loadedBytes = 0;
		let chunksDone = 0;
		const chunksTotal = entry.chunks.length;
		const emitProgress = (bytesDelta: number): void => {
			loadedBytes += bytesDelta;
			chunksDone += 1;
			if (!onProgress && !options.onProgress) return;
			const info: ChunkedBundleProgress = {
				url,
				filePath: entry.path,
				loadedBytes,
				totalBytes: entry.size,
				chunksDone,
				chunksTotal,
			};
			onProgress?.(info);
			options.onProgress?.(info);
		};

		const workerCount = Math.min(maxConcurrentChunks, entry.chunks.length);
		const workers: Promise<void>[] = [];
		for (let w = 0; w < workerCount; w++) {
			workers.push(
				(async () => {
					while (nextIdx < entry.chunks.length) {
						const idx = nextIdx++;
						const chunk = entry.chunks[idx]!;
						const chunkUrl = `${bundleBaseUrl}/${chunkDir}/${chunk.hash}.bin`;
						const data = await fetchVerifiedChunk(chunkUrl, chunk.hash, chunk.size);
						out.set(data, chunk.offset);
						emitProgress(data.byteLength);
					}
				})(),
			);
		}
		await Promise.all(workers);

		// A single-chunk file whose chunk hash already matches entry.sha256 was
		// verified above; skip the redundant second full-buffer SHA-256 pass.
		const singleChunkVerified =
			entry.chunks.length === 1 &&
			typeof entry.sha256 === 'string' &&
			entry.chunks[0]!.hash.toLowerCase() === entry.sha256.toLowerCase();
		if (
			verifyFullFileSha256 &&
			!singleChunkVerified &&
			typeof entry.sha256 === 'string' &&
			entry.sha256.length === 64
		) {
			const fullHash = await sha256Hex(out);
			if (fullHash !== entry.sha256.toLowerCase()) {
				throw new Error(
					`Reassembled file SHA-256 mismatch for ${entry.path} (bundle ${bundleId}): expected ${entry.sha256.toLowerCase()}, got ${fullHash}`,
				);
			}
		}

		return out;
	};

	return {
		async resolveUrl(
			url: string,
			signal?: AbortSignal,
			onProgress?: (progress: ChunkedBundleProgress) => void,
		): Promise<Uint8Array | null> {
			const matched = matchUrl(url);
			if (!matched) return null;
			if (signal?.aborted) throw createAbortError();

			const exactCacheKey = `${matched.bundleBaseUrl}\0${matched.filePath}`;
			const lowerCacheKey = `${matched.bundleBaseUrl}\0${matched.filePath.toLowerCase()}`;
			const cached = fileCache.get(exactCacheKey) ?? fileCacheLower.get(lowerCacheKey);
			if (cached) return cached;

			const existingInFlight = fileInFlight.get(lowerCacheKey);
			if (existingInFlight) {
				return raceAbort(existingInFlight, signal);
			}

			const pending = (async (): Promise<Uint8Array> => {
				const loaded = await loadManifest(matched.bundleBaseUrl);
				const entry =
					loaded.fileIndex.get(matched.filePath) ??
					loaded.fileIndexLower.get(matched.filePath.toLowerCase());
				if (!entry) {
					throw new Error(
						`File "${matched.filePath}" not found in chunked bundle "${loaded.manifest.id || matched.bundleId}" (${matched.bundleBaseUrl}/manifest.json)`,
					);
				}

				const canonicalPath = normalizeManifestPath(entry.path);
				const canonicalKey = `${matched.bundleBaseUrl}\0${canonicalPath}`;
				const canonicalLowerKey = `${matched.bundleBaseUrl}\0${canonicalPath.toLowerCase()}`;
				const already = fileCache.get(canonicalKey) ?? fileCacheLower.get(canonicalLowerKey);
				if (already) return already;

				const bytes = await fetchAndAssembleFile(
					matched.bundleBaseUrl,
					loaded.manifest.id || matched.bundleId,
					loaded.chunkDir,
					entry,
					url,
					onProgress,
				);
				fileCache.set(canonicalKey, bytes);
				fileCacheLower.set(canonicalLowerKey, bytes);
				return bytes;
			})().finally(() => {
				fileInFlight.delete(lowerCacheKey);
			});

			fileInFlight.set(lowerCacheKey, pending);
			return raceAbort(pending, signal);
		},

		getCachedFile(url: string): Uint8Array | undefined {
			const matched = matchUrl(url);
			if (!matched) return undefined;
			const exactKey = `${matched.bundleBaseUrl}\0${matched.filePath}`;
			const lowerKey = `${matched.bundleBaseUrl}\0${matched.filePath.toLowerCase()}`;
			return fileCache.get(exactKey) ?? fileCacheLower.get(lowerKey);
		},

		async getManifest(bundleBaseUrl: string, signal?: AbortSignal): Promise<ChunkedBundleManifest> {
			if (signal?.aborted) throw createAbortError();
			const loaded = await raceAbort(loadManifest(bundleBaseUrl), signal);
			return loaded.manifest;
		},

		clearCache(): void {
			manifestCache.clear();
			fileCache.clear();
			fileCacheLower.clear();
			fileInFlight.clear();
			chunkInFlight.clear();
			urlMatchCache.clear();
			chunkCachePromise = null;
		},
	};
}

export const defaultChunkedBundleResolver: ChunkedBundleResolver = createChunkedBundleResolver();

export function resolveChunkedBundleAsset(
	url: string,
	signal?: AbortSignal,
	onProgress?: (progress: ChunkedBundleProgress) => void,
): Promise<Uint8Array | null> {
	return defaultChunkedBundleResolver.resolveUrl(url, signal, onProgress);
}
