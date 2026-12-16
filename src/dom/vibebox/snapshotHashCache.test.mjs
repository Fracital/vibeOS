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
