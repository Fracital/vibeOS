import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		const cleanUrl = url.split('?')[0];
		if (cleanUrl.endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		if (cleanUrl.endsWith('/src/dom/browser.ts')) {
			return {
				format: 'module',
				shortCircuit: true,
				source: 'export async function stompFetch() { throw new Error("stub"); }',
			};
		}
		return next(url, context);
	},
});

const TEST_ORIGIN = 'http://localhost:4321';
if (typeof globalThis.location === 'undefined') {
	globalThis.location = {
		href: `${TEST_ORIGIN}/`,
		origin: TEST_ORIGIN,
		protocol: 'http:',
		hostname: 'localhost',
		port: '4321',
		search: '',
		pathname: '/',
	};
}
if (typeof globalThis.window === 'undefined') {
	globalThis.window = globalThis;
}
if (typeof globalThis.localStorage === 'undefined') {
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => {
			store.set(String(k), String(v));
		},
		removeItem: (k) => {
			store.delete(String(k));
		},
		clear: () => store.clear(),
	};
}

const {
	resolveVersionedSnapshotUrl,
	evictStaleSnapshotCacheEntries,
	fetchCachedSnapshotBytes,
	fetchShardedSnapshotBytes,
	formatSnapshotDownloadProgress,
	createThrottledSnapshotProgress,
	isShardedSnapshotUrl,
	parseVdsShardManifest,
	prefetchSnapshot,
	resetSnapshotCacheStateForTest,
} = await import('./vibeDosBridge.ts');

function createMockCache(initialEntries = {}) {
	const entries = new Map();
	const normalize = (req) => new URL(typeof req === 'string' ? req : req.url, TEST_ORIGIN).href;
	for (const [url, body] of Object.entries(initialEntries)) {
		entries.set(normalize(url), new Response(body, { status: 200 }));
	}
	return {
		entries,
		async keys() {
			return Array.from(entries.keys(), (url) => ({ url }));
		},
		async match(req) {
			const res = entries.get(normalize(req));
			return res ? res.clone() : undefined;
		},
		async put(req, res) {
			entries.set(normalize(req), res.clone());
		},
		async delete(req) {
			return entries.delete(normalize(req));
		},
	};
}

test('resolveVersionedSnapshotUrl appends ?h=<hash> for local and remote manifest entries and preserves unmapped URLs', () => {
	const manifest = {
		'/vibedos-states/winxp.vds.br': '170004310f5f',
		'/vibedos-states/winxp.aot.br': '1afe1a9a9bcc',
		'https://pages.eli.gift/vibedos/states/win2k.vds.br': '6498dc7233aa',
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br': 'b501797d0a83',
	};

	const xp = resolveVersionedSnapshotUrl('/vibedos-states/winxp.vds.br', manifest);
	assert.equal(xp.versionedUrl, '/vibedos-states/winxp.vds.br?h=170004310f5f');
	assert.equal(xp.hash, '170004310f5f');

	const aot = resolveVersionedSnapshotUrl('/vibedos-states/winxp.aot.br', manifest);
	assert.equal(aot.versionedUrl, '/vibedos-states/winxp.aot.br?h=1afe1a9a9bcc');
	assert.equal(aot.hash, '1afe1a9a9bcc');

	const withExistingQuery = resolveVersionedSnapshotUrl('/vibedos-states/winxp.vds.br?foo=1&h=old000000000', manifest);
	assert.equal(withExistingQuery.versionedUrl, '/vibedos-states/winxp.vds.br?foo=1&h=170004310f5f');

	const remoteMapped = resolveVersionedSnapshotUrl('https://pages.eli.gift/vibedos/states/win2k.vds.br', manifest);
	assert.equal(remoteMapped.versionedUrl, 'https://pages.eli.gift/vibedos/states/win2k.vds.br?h=6498dc7233aa');
	assert.equal(remoteMapped.hash, '6498dc7233aa');

	const remoteWithQuery = resolveVersionedSnapshotUrl(
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br?h=000000000000',
		manifest
	);
	assert.equal(remoteWithQuery.versionedUrl, 'https://pages.eli.gift/vibedos/states/tiny7.vds.br?h=b501797d0a83');
	assert.equal(remoteWithQuery.hash, 'b501797d0a83');

	const remoteUnmapped = resolveVersionedSnapshotUrl('https://pages.eli.gift/vibedos/states/other.vds.br', manifest);
	assert.equal(remoteUnmapped.versionedUrl, 'https://pages.eli.gift/vibedos/states/other.vds.br');
	assert.equal(remoteUnmapped.hash, null);

	const unmapped = resolveVersionedSnapshotUrl('/vibedos-states/custom.vds.br', manifest);
	assert.equal(unmapped.versionedUrl, '/vibedos-states/custom.vds.br');
	assert.equal(unmapped.hash, null);
});

test('evictStaleSnapshotCacheEntries deletes older and unversioned entries for the same pathname only', async () => {
	const cache = createMockCache({
		'/vibedos-states/winxp.vds.br': 'unversioned-old',
		'/vibedos-states/winxp.vds.br?h=000000000000': 'older-hash',
		'/vibedos-states/winxp.vds.br?h=170004310f5f': 'current-hash',
		'/vibedos-states/win98.vds.br?h=2a518ed00957': 'other-snapshot',
	});

	const deleted = await evictStaleSnapshotCacheEntries(
		cache,
		'/vibedos-states/winxp.vds.br?h=170004310f5f',
		'170004310f5f'
	);
	assert.equal(deleted, 2);
	assert.deepEqual(Array.from(cache.entries.keys()).sort(), [
		`${TEST_ORIGIN}/vibedos-states/win98.vds.br?h=2a518ed00957`,
		`${TEST_ORIGIN}/vibedos-states/winxp.vds.br?h=170004310f5f`,
	]);
});

test('fetchCachedSnapshotBytes fetches manifest once with no-store, busts stale cache, and reuses versioned entry', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const cache = createMockCache({
		'/vibedos-states/winxp.vds.br': 'stale-unversioned',
		'/vibedos-states/winxp.vds.br?h=aaaaaaaaaaaa': 'stale-old-hash',
		'/vibedos-states/win95.vds.br?h=de34dbc388e6': 'keep-other',
	});
	const calls = [];

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), cache: init?.cache });
		if (String(url).endsWith('/vibedos-states/manifest.json')) {
			return new Response(
				JSON.stringify({ '/vibedos-states/winxp.vds.br': 'bbbbbbbbbbbb' }),
				{ status: 200, headers: { 'Content-Type': 'application/json' } }
			);
		}
		if (String(url) === '/vibedos-states/winxp.vds.br?h=bbbbbbbbbbbb') {
			return new Response(new Uint8Array([0x56, 0x44, 0x53, 0x31]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	try {
		const first = await fetchCachedSnapshotBytes('/vibedos-states/winxp.vds.br');
		assert.ok(first);
		assert.deepEqual(Array.from(new Uint8Array(first)), [0x56, 0x44, 0x53, 0x31]);

		// Allow fire-and-forget cache.put to settle.
		await new Promise((r) => setTimeout(r, 10));

		assert.deepEqual(Array.from(cache.entries.keys()).sort(), [
			`${TEST_ORIGIN}/vibedos-states/win95.vds.br?h=de34dbc388e6`,
			`${TEST_ORIGIN}/vibedos-states/winxp.vds.br?h=bbbbbbbbbbbb`,
		]);

		const second = await fetchCachedSnapshotBytes('/vibedos-states/winxp.vds.br');
		assert.ok(second);
		assert.deepEqual(Array.from(new Uint8Array(second)), [0x56, 0x44, 0x53, 0x31]);

		assert.equal(calls.length, 2);
		assert.deepEqual(calls[0], { url: '/vibedos-states/manifest.json', cache: 'no-store' });
		assert.equal(calls[1].url, '/vibedos-states/winxp.vds.br?h=bbbbbbbbbbbb');
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('prefetchSnapshot evicts stale cache entries and populates the versioned URL', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const cache = createMockCache({
		'/vibedos-states/win98.vds.br?h=111111111111': 'old-win98',
	});
	const fetchedUrls = [];

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url) => {
		fetchedUrls.push(String(url));
		if (String(url).endsWith('/vibedos-states/manifest.json')) {
			return new Response(
				JSON.stringify({ '/vibedos-states/win98.vds.br': '222222222222' }),
				{ status: 200 }
			);
		}
		if (String(url) === '/vibedos-states/win98.vds.br?h=222222222222') {
			return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	try {
		prefetchSnapshot('/vibedos-states/win98.vds.br');
		const bytes = await fetchCachedSnapshotBytes('/vibedos-states/win98.vds.br');
		assert.ok(bytes);
		assert.deepEqual(Array.from(new Uint8Array(bytes)), [1, 2, 3, 4]);
		assert.deepEqual(Array.from(cache.entries.keys()), [
			`${TEST_ORIGIN}/vibedos-states/win98.vds.br?h=222222222222`,
		]);
		assert.deepEqual(fetchedUrls, [
			'/vibedos-states/manifest.json',
			'/vibedos-states/win98.vds.br?h=222222222222',
		]);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('fetchCachedSnapshotBytes falls back gracefully when manifest is unavailable', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const cache = createMockCache();
	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url) => {
		if (String(url).endsWith('/vibedos-states/manifest.json')) {
			throw new TypeError('offline');
		}
		if (String(url) === '/vibedos-states/msdos.vds.br') {
			return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	try {
		const bytes = await fetchCachedSnapshotBytes('/vibedos-states/msdos.vds.br');
		assert.ok(bytes);
		assert.deepEqual(Array.from(new Uint8Array(bytes)), [9, 8, 7]);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('evictStaleSnapshotCacheEntries deletes older and unversioned remote entries for the same origin and pathname only', async () => {
	const cache = createMockCache({
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br': 'stale-unversioned',
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br?h=111111111111': 'stale-old-hash',
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br?h=b501797d0a83': 'current-hash',
		'https://pages.eli.gift/vibedos/states/tiny10.vds.br?h=e3c4ea4d6824': 'other-remote',
	});

	const deleted = await evictStaleSnapshotCacheEntries(
		cache,
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br?h=b501797d0a83',
		'b501797d0a83'
	);
	assert.equal(deleted, 2);
	assert.deepEqual(Array.from(cache.entries.keys()).sort(), [
		'https://pages.eli.gift/vibedos/states/tiny10.vds.br?h=e3c4ea4d6824',
		'https://pages.eli.gift/vibedos/states/tiny7.vds.br?h=b501797d0a83',
	]);
});

test('generated public/vibedos-states/manifest.json is sorted and matches SHA-256 prefix for local and remote entries', () => {
	const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
	const manifestPath = resolve(repoRoot, 'public/vibedos-states/manifest.json');
	const remotePath = resolve(repoRoot, 'tooling/data/remote-state-hashes.json');
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	const remoteHashes = JSON.parse(readFileSync(remotePath, 'utf8'));
	const keys = Object.keys(manifest);
	assert.ok(keys.length > 0, 'manifest should contain snapshot entries');
	const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	assert.deepEqual(keys, sorted, 'manifest keys must be sorted deterministically');
	for (const [k, v] of Object.entries(manifest)) {
		assert.match(k, /^(?:\/vibedos-states\/|https?:\/\/.+\/).+\.(?:vds|aot)\.br$/i);
		assert.match(v, /^[0-9a-f]{12}$/);
	}
	const winxpBytes = readFileSync(resolve(repoRoot, 'public/vibedos-states/winxp.vds.br'));
	const expected = createHash('sha256').update(winxpBytes).digest('hex').slice(0, 12);
	assert.equal(manifest['/vibedos-states/winxp.vds.br'], expected);
	for (const [url, hash] of Object.entries(remoteHashes)) {
		assert.equal(manifest[url], hash.slice(0, 12));
	}
});

function sha256Hex(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function makeTestShardManifest(chunksBytes, overrides = {}) {
	const full = Buffer.concat(chunksBytes.map((b) => Buffer.from(b)));
	let offset = 0;
	const chunks = chunksBytes.map((b) => {
		const entry = { hash: sha256Hex(b), offset, size: b.length };
		offset += b.length;
		return entry;
	});
	return {
		full,
		manifest: {
			version: 1,
			kind: 'vds-brotli',
			id: 'tiny7',
			filename: 'tiny7.vds.br',
			codec: 'br',
			totalBytes: full.length,
			sha256: sha256Hex(full),
			chunkDir: 'chunks',
			chunkMaxBytes: 16 * 1024 * 1024,
			chunks,
			...overrides,
		},
	};
}

test('isShardedSnapshotUrl detects .vds.manifest.json with optional query/fragment', () => {
	assert.equal(isShardedSnapshotUrl('/vibedos-states/tiny7.vds.manifest.json'), true);
	assert.equal(isShardedSnapshotUrl('/vibedos-states/WIN2K.VDS.MANIFEST.JSON?h=abc#top'), true);
	assert.equal(isShardedSnapshotUrl('/vibedos-states/winxp.vds.br'), false);
	assert.equal(isShardedSnapshotUrl(''), false);
});

test('parseVdsShardManifest validates version, offsets, sizes, chunkDir, and hashes', () => {
	const { manifest } = makeTestShardManifest([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]);
	const parsed = parseVdsShardManifest(manifest);
	assert.equal(parsed.totalBytes, 5);
	assert.equal(parsed.chunks.length, 2);

	assert.throws(() => parseVdsShardManifest({ ...manifest, version: 2 }), /version/);
	assert.throws(() => parseVdsShardManifest({ ...manifest, kind: 'other' }), /kind/);
	assert.throws(() => parseVdsShardManifest({ ...manifest, codec: 'gzip' }), /codec/);
	assert.throws(() => parseVdsShardManifest({ ...manifest, chunkDir: '../bad' }), /chunkDir/);
	assert.throws(
		() => parseVdsShardManifest({ ...manifest, chunks: [manifest.chunks[0], { ...manifest.chunks[1], offset: 4 }] }),
		/offset/
	);
	assert.throws(() => parseVdsShardManifest({ ...manifest, totalBytes: 6 }), /sum/);
});

test('fetchCachedSnapshotBytes streams sharded chunks with concurrency cap, caches in vibebox-snapshot-chunks-v1, and reports progress', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const chunkPayloads = Array.from({ length: 6 }, (_, i) => new Uint8Array([i, i + 10, i + 20, i + 30]));
	const { full, manifest } = makeTestShardManifest(chunkPayloads);
	const chunkMap = new Map(manifest.chunks.map((c, i) => [`/vibedos-states/chunks/${c.hash}.bin`, chunkPayloads[i]]));
	const openedBuckets = [];
	const chunkCache = createMockCache();
	const progressEvents = [];
	let inFlight = 0;
	let maxInFlight = 0;

	globalThis.caches = {
		async open(name) {
			openedBuckets.push(name);
			return chunkCache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url) => {
		const u = String(url);
		if (u === '/vibedos-states/tiny7.vds.manifest.json') {
			return new Response(JSON.stringify(manifest), { status: 200 });
		}
		if (chunkMap.has(u)) {
			inFlight++;
			if (inFlight > maxInFlight) maxInFlight = inFlight;
			await new Promise((r) => setTimeout(r, 10));
			inFlight--;
			return new Response(chunkMap.get(u), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	try {
		const buf = await fetchCachedSnapshotBytes('/vibedos-states/tiny7.vds.manifest.json', undefined, (p) => {
			progressEvents.push(p);
		});
		assert.ok(buf instanceof ArrayBuffer);
		assert.equal(buf.byteLength, full.byteLength);
		assert.deepEqual(Buffer.from(buf), full);
		assert.ok(openedBuckets.includes('vibebox-snapshot-chunks-v1'));
		assert.ok(maxInFlight <= 4, `expected <= 4 concurrent chunks, got ${maxInFlight}`);
		assert.equal(progressEvents.length, 6);
		assert.equal(progressEvents[5].loadedBytes, full.byteLength);
		assert.equal(progressEvents[5].chunksDone, 6);

		// Second call should reuse cached chunks without fetching chunk URLs again.
		const cachedUrls = Array.from(chunkCache.entries.keys());
		assert.equal(cachedUrls.length, 6);
		globalThis.fetch = async (url) => {
			if (String(url) === '/vibedos-states/tiny7.vds.manifest.json') {
				return new Response(JSON.stringify(manifest), { status: 200 });
			}
			throw new Error(`Unexpected chunk network fetch: ${url}`);
		};
		const buf2 = await fetchShardedSnapshotBytes('/vibedos-states/tiny7.vds.manifest.json');
		assert.deepEqual(Buffer.from(buf2), full);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('fetchShardedSnapshotBytes rejects on full SHA-256 mismatch and handles corrupt cached chunk recovery', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const c0 = new Uint8Array([1, 2, 3, 4]);
	const c1 = new Uint8Array([5, 6, 7, 8]);
	const { full, manifest } = makeTestShardManifest([c0, c1]);
	const c0Url = `/vibedos-states/chunks/${manifest.chunks[0].hash}.bin`;
	const c1Url = `/vibedos-states/chunks/${manifest.chunks[1].hash}.bin`;
	// Seed cache with corrupt bytes for c0 to verify delete + re-fetch recovery.
	const chunkCache = createMockCache({ [c0Url]: new Uint8Array([9, 9, 9, 9]) });

	globalThis.caches = {
		async open() {
			return chunkCache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url) => {
		const u = String(url);
		if (u === '/vibedos-states/good.vds.manifest.json') {
			return new Response(JSON.stringify(manifest), { status: 200 });
		}
		if (u === '/vibedos-states/badfull.vds.manifest.json') {
			return new Response(JSON.stringify({ ...manifest, sha256: '0'.repeat(64) }), { status: 200 });
		}
		if (u === c0Url) return new Response(c0, { status: 200 });
		if (u === c1Url) return new Response(c1, { status: 200 });
		return new Response(null, { status: 404 });
	};

	try {
		const recovered = await fetchShardedSnapshotBytes('/vibedos-states/good.vds.manifest.json');
		assert.deepEqual(Buffer.from(recovered), full);

		await assert.rejects(
			() => fetchShardedSnapshotBytes('/vibedos-states/badfull.vds.manifest.json'),
			/Reassembled snapshot SHA-256 mismatch/
		);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('prefetchSnapshot is a no-op for sharded manifests', () => {
	resetSnapshotCacheStateForTest();
	const prevFetch = globalThis.fetch;
	let called = false;
	globalThis.fetch = async () => {
		called = true;
		return new Response(null, { status: 500 });
	};
	try {
		prefetchSnapshot('/vibedos-states/tiny10.vds.manifest.json');
		assert.equal(called, false);
	} finally {
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('fetchCachedSnapshotBytes deduplicates against slow cache.put and rejected cache.put', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;
	let vdsFetches = 0;

	const slowCache = createMockCache();
	const origPut = slowCache.put;
	slowCache.put = async (req, res) => {
		await new Promise((r) => setTimeout(r, 30));
		return origPut(req, res);
	};

	globalThis.caches = {
		async open() {
			return slowCache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(
				JSON.stringify({ '/vibedos-states/wince700.vds.br': '86644ce99d5b' }),
				{ status: 200 }
			);
		}
		if (u === '/vibedos-states/wince700.vds.br?h=86644ce99d5b') {
			vdsFetches++;
			return new Response(new Uint8Array([0x56, 0x44, 0x53, 0x31]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	try {
		prefetchSnapshot('/vibedos-states/wince700.vds.br');
		const [a, b] = await Promise.all([
			fetchCachedSnapshotBytes('/vibedos-states/wince700.vds.br'),
			fetchCachedSnapshotBytes('/vibedos-states/wince700.vds.br'),
		]);
		assert.ok(a && b);
		assert.equal(vdsFetches, 1);
		assert.equal(slowCache.entries.has(`${TEST_ORIGIN}/vibedos-states/wince700.vds.br?h=86644ce99d5b`), true);

		// Verify fallback in-memory dedup when cache.put rejects (e.g. quota exceeded).
		resetSnapshotCacheStateForTest();
		vdsFetches = 0;
		const failingCache = createMockCache();
		failingCache.put = async () => {
			throw new Error('quota exceeded');
		};
		globalThis.caches = {
			async open() {
				return failingCache;
			},
			async delete() {
				return true;
			},
		};
		const first = await fetchCachedSnapshotBytes('/vibedos-states/wince700.vds.br');
		const second = await fetchCachedSnapshotBytes('/vibedos-states/wince700.vds.br');
		assert.ok(first && second);
		assert.deepEqual(Array.from(new Uint8Array(second)), [0x56, 0x44, 0x53, 0x31]);
		assert.equal(vdsFetches, 1);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('cross-origin .vds.br uses Range 206 multi-chunk assembly, respects concurrency cap, caches headers, and reports progress', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const CHUNK = 8 * 1024 * 1024;
	const TOTAL = CHUNK * 2 + 12345; // 3 chunks: 8 MiB, 8 MiB, 12345 bytes
	const expected = new Uint8Array(TOTAL);
	for (let i = 0; i < TOTAL; i += 4093) {
		expected[i] = (i * 31) & 0xff;
	}
	expected[0] = 0x56;
	expected[1] = 0x44;
	expected[2] = 0x53;
	expected[3] = 0x31;
	expected[TOTAL - 1] = 0xaa;

	const targetUrl = 'https://pages.eli.gift/vibedos/states/tiny10.vds.br';
	const versionedUrl = `${targetUrl}?h=992d0d99f355`;
	const cache = createMockCache();
	const rangesSeen = [];
	const progressEvents = [];
	let active = 0;
	let maxActive = 0;

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(JSON.stringify({ [targetUrl]: '992d0d99f355' }), { status: 200 });
		}
		if (u === versionedUrl) {
			const rangeHdr = new Headers(init?.headers).get('Range');
			assert.ok(rangeHdr, 'expected Range header on cross-origin .vds.br request');
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHdr);
			assert.ok(match, `unexpected Range header: ${rangeHdr}`);
			const reqStart = Number(match[1]);
			const reqEnd = Math.min(TOTAL - 1, Number(match[2]));
			rangesSeen.push(`${reqStart}-${reqEnd}`);
			active++;
			if (active > maxActive) maxActive = active;
			await new Promise((r) => setTimeout(r, 10));
			active--;
			return new Response(expected.subarray(reqStart, reqEnd + 1), {
				status: 206,
				headers: {
					'Content-Range': `bytes ${reqStart}-${reqEnd}/${TOTAL}`,
					'Content-Type': 'application/octet-stream',
					ETag: '"tiny10-etag"',
					'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
				},
			});
		}
		return new Response(null, { status: 404 });
	};

	try {
		const buf = await fetchCachedSnapshotBytes(targetUrl, undefined, (p) => {
			progressEvents.push(p);
		});
		assert.ok(buf instanceof ArrayBuffer);
		assert.equal(buf.byteLength, TOTAL);
		const actual = new Uint8Array(buf);
		assert.equal(actual[0], 0x56);
		assert.equal(actual[TOTAL - 1], 0xaa);
		assert.equal(Buffer.compare(Buffer.from(actual), Buffer.from(expected)), 0);
		assert.deepEqual(rangesSeen, [
			`0-${CHUNK - 1}`,
			`${CHUNK}-${CHUNK * 2 - 1}`,
			`${CHUNK * 2}-${TOTAL - 1}`,
		]);
		assert.ok(maxActive <= 4, `expected concurrency <= 4, got ${maxActive}`);
		assert.equal(progressEvents.length, 3);
		assert.equal(progressEvents[0].chunksDone, 1);
		assert.equal(progressEvents[0].loadedBytes, CHUNK);
		assert.equal(progressEvents[2].chunksDone, 3);
		assert.equal(progressEvents[2].loadedBytes, TOTAL);

		const cachedRes = await cache.match(versionedUrl);
		assert.ok(cachedRes, 'expected assembled 206 snapshot to be stored in CacheStorage');
		assert.equal(cachedRes.headers.get('ETag'), '"tiny10-etag"');
		assert.equal(cachedRes.headers.get('Last-Modified'), 'Wed, 01 Jan 2025 00:00:00 GMT');
		assert.equal(cachedRes.headers.get('Content-Type'), 'application/octet-stream');
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('cross-origin .vds.br retries transient mid-chunk network errors and recovers cleanly', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const CHUNK = 8 * 1024 * 1024;
	const TOTAL = CHUNK + 4096;
	const expected = new Uint8Array(TOTAL);
	expected.fill(0x42, 0, CHUNK);
	expected.fill(0x99, CHUNK);

	const targetUrl = 'https://pages.eli.gift/vibedos/states/retrytest.vds.br';
	const versionedUrl = `${targetUrl}?h=123456abcdef`;
	const cache = createMockCache();
	const attemptsByRange = new Map();

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(JSON.stringify({ [targetUrl]: '123456abcdef' }), { status: 200 });
		}
		if (u === versionedUrl) {
			const rangeHdr = new Headers(init?.headers).get('Range');
			const attempt = (attemptsByRange.get(rangeHdr) ?? 0) + 1;
			attemptsByRange.set(rangeHdr, attempt);
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHdr);
			const reqStart = Number(match[1]);
			const reqEnd = Math.min(TOTAL - 1, Number(match[2]));
			if (reqStart === CHUNK && attempt === 1) {
				throw new TypeError('ERR_QUIC_PROTOCOL_ERROR');
			}
			return new Response(expected.subarray(reqStart, reqEnd + 1), {
				status: 206,
				headers: {
					'Content-Range': `bytes ${reqStart}-${reqEnd}/${TOTAL}`,
				},
			});
		}
		return new Response(null, { status: 404 });
	};

	try {
		const buf = await fetchCachedSnapshotBytes(targetUrl);
		assert.ok(buf instanceof ArrayBuffer);
		assert.equal(buf.byteLength, TOTAL);
		const actual = new Uint8Array(buf);
		assert.equal(actual[0], 0x42);
		assert.equal(actual[CHUNK - 1], 0x42);
		assert.equal(actual[CHUNK], 0x99);
		assert.equal(actual[TOTAL - 1], 0x99);
		assert.equal(attemptsByRange.get(`bytes=0-${CHUNK - 1}`), 1);
		assert.equal(attemptsByRange.get(`bytes=${CHUNK}-${TOTAL - 1}`), 2);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('cross-origin .vds.br falls back to full body on 200 OK and tolerates CacheStorage quota errors', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const payload = new Uint8Array([0x56, 0x44, 0x53, 0x31, 0xde, 0xad, 0xbe, 0xef]);
	const targetUrl = 'https://pages.eli.gift/vibedos/states/fallback200.vds.br';
	const versionedUrl = `${targetUrl}?h=abcdef012345`;
	let fetches = 0;

	const quotaFailingCache = createMockCache();
	quotaFailingCache.put = async () => {
		throw new DOMException('QuotaExceededError', 'QuotaExceededError');
	};

	globalThis.caches = {
		async open() {
			return quotaFailingCache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(JSON.stringify({ [targetUrl]: 'abcdef012345' }), { status: 200 });
		}
		if (u === versionedUrl) {
			fetches++;
			assert.ok(new Headers(init?.headers).get('Range'));
			return new Response(payload, {
				status: 200,
				headers: { 'Content-Type': 'application/octet-stream' },
			});
		}
		return new Response(null, { status: 404 });
	};

	try {
		const first = await fetchCachedSnapshotBytes(targetUrl);
		assert.ok(first);
		assert.deepEqual(Array.from(new Uint8Array(first)), Array.from(payload));
		assert.equal(fetches, 1);

		// Should reuse rememberRecentSnapshotBytes even though cache.put threw quota error.
		const second = await fetchCachedSnapshotBytes(targetUrl);
		assert.ok(second);
		assert.deepEqual(Array.from(new Uint8Array(second)), Array.from(payload));
		assert.equal(fetches, 1);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('cross-origin .vds.br skips >64 MiB speculative low-priority prefetch with 1-byte Range probe without setting missing TTL', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const HUGE_TOTAL = 269 * 1024 * 1024;
	const targetUrl = 'https://pages.eli.gift/vibedos/states/huge-prefetch.vds.br';
	const versionedUrl = `${targetUrl}?h=deadbeef0000`;
	const cache = createMockCache();
	const rangesSeen = [];
	let requests = 0;
	let bodyCancelled = false;

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(JSON.stringify({ [targetUrl]: 'deadbeef0000' }), { status: 200 });
		}
		if (u === versionedUrl) {
			requests++;
			rangesSeen.push(new Headers(init?.headers).get('Range'));
			if (requests === 1) {
				assert.equal(init?.priority, 'low');
				assert.equal(new Headers(init?.headers).get('Range'), 'bytes=0-0');
				const stream = new ReadableStream({
					cancel() {
						bodyCancelled = true;
					},
				});
				return new Response(stream, {
					status: 206,
					headers: {
						'Content-Range': `bytes 0-0/${HUGE_TOTAL}`,
					},
				});
			}
			// Subsequent normal boot fetch succeeds (proving missing TTL was NOT set).
			assert.notEqual(init?.priority, 'low');
			return new Response(new Uint8Array([0x56, 0x44, 0x53, 0x31]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	try {
		prefetchSnapshot(targetUrl);
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(requests, 1);
		assert.deepEqual(rangesSeen, ['bytes=0-0']);
		assert.equal(bodyCancelled, true);
		assert.equal(cache.entries.has(versionedUrl), false);

		const bootBuf = await fetchCachedSnapshotBytes(targetUrl);
		assert.ok(bootBuf);
		assert.deepEqual(Array.from(new Uint8Array(bootBuf)), [0x56, 0x44, 0x53, 0x31]);
		assert.equal(requests, 2);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('cross-origin .vds.br low-priority prefetch probes bytes=0-0 then fetches full <=64 MiB snapshot cleanly', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const TOTAL = 16;
	const payload = new Uint8Array(TOTAL);
	payload.set([0x56, 0x44, 0x53, 0x31]);
	payload[TOTAL - 1] = 0x5a;
	const targetUrl = 'https://pages.eli.gift/vibedos/states/small-prefetch.vds.br';
	const versionedUrl = `${targetUrl}?h=cafebabe1234`;
	const cache = createMockCache();
	const rangesSeen = [];

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(JSON.stringify({ [targetUrl]: 'cafebabe1234' }), { status: 200 });
		}
		if (u === versionedUrl) {
			const rangeHdr = new Headers(init?.headers).get('Range');
			rangesSeen.push(rangeHdr);
			assert.equal(init?.priority, 'low');
			if (rangeHdr === 'bytes=0-0') {
				return new Response(payload.subarray(0, 1), {
					status: 206,
					headers: { 'Content-Range': `bytes 0-0/${TOTAL}` },
				});
			}
			return new Response(payload, {
				status: 206,
				headers: { 'Content-Range': `bytes 0-${TOTAL - 1}/${TOTAL}` },
			});
		}
		return new Response(null, { status: 404 });
	};

	try {
		prefetchSnapshot(targetUrl);
		const buf = await fetchCachedSnapshotBytes(targetUrl);
		assert.ok(buf);
		assert.deepEqual(Array.from(new Uint8Array(buf)), Array.from(payload));
		assert.deepEqual(rangesSeen, ['bytes=0-0', `bytes=0-${8 * 1024 * 1024 - 1}`]);
		assert.equal(cache.entries.has(versionedUrl), true);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});

test('formatSnapshotDownloadProgress and createThrottledSnapshotProgress format MB and throttle updates', () => {
	const mib = 1024 * 1024;
	assert.deepEqual(
		formatSnapshotDownloadProgress({
			url: 'https://pages.eli.gift/vibedos/states/tiny11.vds.br',
			loadedBytes: 24 * mib,
			totalBytes: 495 * mib,
			chunksDone: 3,
			chunksTotal: 62,
		}),
		{ label: 'Downloading snapshot (24 / 495 MB)...', fraction: 24 / 495 }
	);

	const emitted = [];
	const report = createThrottledSnapshotProgress(
		(label, fraction) => emitted.push({ label, fraction }),
		0.05,
		0.83,
		60_000
	);
	report({ url: 'u', loadedBytes: 8 * mib, totalBytes: 495 * mib, chunksDone: 1, chunksTotal: 62 });
	report({ url: 'u', loadedBytes: 16 * mib, totalBytes: 495 * mib, chunksDone: 2, chunksTotal: 62 });
	report({ url: 'u', loadedBytes: 495 * mib, totalBytes: 495 * mib, chunksDone: 62, chunksTotal: 62 });
	assert.equal(emitted.length, 2);
	assert.equal(emitted[0].label, 'Downloading snapshot (8 / 495 MB)...');
	assert.equal(emitted[1].label, 'Downloading snapshot (495 / 495 MB)...');
});

test('cross-origin .vds.br records missing TTL on 404/410 and aborts chunk workers cleanly on caller AbortSignal', async () => {
	resetSnapshotCacheStateForTest();
	const prevCaches = globalThis.caches;
	const prevFetch = globalThis.fetch;

	const missingUrl = 'https://pages.eli.gift/vibedos/states/missing.vds.br';
	const abortUrl = 'https://pages.eli.gift/vibedos/states/abortable.vds.br';
	const cache = createMockCache();
	let missingCalls = 0;
	let abortSignalObserved = false;

	globalThis.caches = {
		async open() {
			return cache;
		},
		async delete() {
			return true;
		},
	};
	globalThis.fetch = async (url, init) => {
		const u = String(url);
		if (u.endsWith('/vibedos-states/manifest.json')) {
			return new Response(JSON.stringify({}), { status: 200 });
		}
		if (u === missingUrl) {
			missingCalls++;
			return new Response(null, { status: 404 });
		}
		if (u === abortUrl) {
			return new Promise((_, reject) => {
				init?.signal?.addEventListener(
					'abort',
					() => {
						abortSignalObserved = true;
						const err = new Error('Aborted');
						err.name = 'AbortError';
						reject(err);
					},
					{ once: true }
				);
			});
		}
		return new Response(null, { status: 404 });
	};

	try {
		assert.equal(await fetchCachedSnapshotBytes(missingUrl), null);
		assert.equal(await fetchCachedSnapshotBytes(missingUrl), null);
		assert.equal(missingCalls, 1);

		const controller = new AbortController();
		const pending = fetchCachedSnapshotBytes(abortUrl, controller.signal);
		await new Promise((r) => setTimeout(r, 10));
		controller.abort();
		assert.equal(await pending, null);
		assert.equal(abortSignalObserved, true);
	} finally {
		globalThis.caches = prevCaches;
		globalThis.fetch = prevFetch;
		resetSnapshotCacheStateForTest();
	}
});
