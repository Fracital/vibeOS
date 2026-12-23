import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
	createChunkedBundleResolver,
	matchChunkedBundleUrl,
	sha256Hex,
} from './chunkedAppBundle.ts';

function nodeSha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function makeFixtureBundle(filesMap, { id = 'roblox-studio', chunkSize = 8 } = {}) {
	const chunks = new Map();
	const manifestFiles = [];
	for (const [relPath, bytes] of Object.entries(filesMap)) {
		const fileChunks = [];
		for (let offset = 0; offset < bytes.length; offset += chunkSize) {
			const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
			const hash = nodeSha256(slice);
			chunks.set(hash, slice);
			fileChunks.push({ hash, offset, size: slice.length });
		}
		if (bytes.length === 0) {
			const emptyHash = nodeSha256(new Uint8Array(0));
			chunks.set(emptyHash, new Uint8Array(0));
			fileChunks.push({ hash: emptyHash, offset: 0, size: 0 });
		}
		manifestFiles.push({
			path: relPath,
			size: bytes.length,
			sha256: nodeSha256(bytes),
			chunks: fileChunks,
		});
	}
	const manifest = {
		version: 1,
		id,
		entryExe: 'RobloxStudioBeta.exe',
		chunkDir: 'chunks',
		chunkMaxBytes: chunkSize,
		files: manifestFiles,
	};
	return { manifest, chunks };
}

test('matchChunkedBundleUrl matches roblox-studio and roblox-player paths and ignores unrelated URLs', () => {
	assert.deepEqual(matchChunkedBundleUrl('/roblox-studio/RobloxStudioBeta.exe'), {
		bundleId: 'roblox-studio',
		bundleBaseUrl: '/app-bundles/roblox-studio',
		filePath: 'RobloxStudioBeta.exe',
	});
	assert.deepEqual(
		matchChunkedBundleUrl('https://vibeos.example/roblox-studio/Plugins/Qt5/platforms/qwindows.dll?v=1'),
		{
			bundleId: 'roblox-studio',
			bundleBaseUrl: '/app-bundles/roblox-studio',
			filePath: 'Plugins/Qt5/platforms/qwindows.dll',
		},
	);
	assert.deepEqual(matchChunkedBundleUrl('/roblox-player/RobloxPlayerBeta.exe'), {
		bundleId: 'roblox-player',
		bundleBaseUrl: '/app-bundles/roblox-player',
		filePath: 'RobloxPlayerBeta.exe',
	});
	assert.equal(matchChunkedBundleUrl('/win32-games/doom.exe'), null);
	assert.equal(matchChunkedBundleUrl('/roblox-studio/'), null);
});

test('createChunkedBundleResolver reassembles multi-chunk files, verifies SHA-256, and caches in memory', async () => {
	const exePayload = new Uint8Array(25);
	for (let i = 0; i < exePayload.length; i++) exePayload[i] = (i * 17 + 3) & 0xff;
	const xmlPayload = new TextEncoder().encode('<Settings><BaseUrl>https://roblox.in.net</BaseUrl></Settings>');
	const { manifest, chunks } = makeFixtureBundle(
		{
			'RobloxStudioBeta.exe': exePayload,
			'AppSettings.xml': xmlPayload,
		},
		{ chunkSize: 10 },
	);

	const requests = [];
	const fetchImpl = async (url) => {
		requests.push(String(url));
		if (url === '/app-bundles/roblox-studio/manifest.json') {
			return new Response(JSON.stringify(manifest), { status: 200 });
		}
		const m = /^\/app-bundles\/roblox-studio\/chunks\/([0-9a-f]{64})\.bin$/.exec(String(url));
		if (m && chunks.has(m[1])) {
			return new Response(chunks.get(m[1]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	const resolver = createChunkedBundleResolver({ fetchImpl });

	// Concurrent requests for the same URL deduplicate manifest and chunk fetches.
	const [first, second] = await Promise.all([
		resolver.resolveUrl('/roblox-studio/RobloxStudioBeta.exe'),
		resolver.resolveUrl('/roblox-studio/RobloxStudioBeta.exe'),
	]);
	assert.ok(first);
	assert.equal(first, second);
	assert.deepEqual(first, exePayload);
	assert.equal(await sha256Hex(first), nodeSha256(exePayload));
	assert.equal(resolver.getCachedFile('/roblox-studio/RobloxStudioBeta.exe'), first);

	// 1 manifest fetch + 3 chunk fetches for 25 bytes at chunkSize 10.
	assert.equal(requests.length, 4);
	assert.equal(requests.filter((u) => u.endsWith('/manifest.json')).length, 1);

	// Subsequent request returns cached bytes with zero extra fetches.
	const third = await resolver.resolveUrl('/roblox-studio/robloxstudiobeta.exe');
	assert.equal(third, first);
	assert.equal(requests.length, 4);

	// Unrelated URL returns null without issuing a fetch.
	const unrelated = await resolver.resolveUrl('/win32-games/doom.exe');
	assert.equal(unrelated, null);
	assert.equal(requests.length, 4);
});

test('createChunkedBundleResolver rejects corrupted chunk bytes on SHA-256 mismatch', async () => {
	const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
	const { manifest, chunks } = makeFixtureBundle({ 'RobloxStudioBeta.exe': payload }, { chunkSize: 6 });
	const badHash = manifest.files[0].chunks[1].hash;

	const fetchImpl = async (url) => {
		if (url === '/app-bundles/roblox-studio/manifest.json') {
			return new Response(JSON.stringify(manifest), { status: 200 });
		}
		const m = /^\/app-bundles\/roblox-studio\/chunks\/([0-9a-f]{64})\.bin$/.exec(String(url));
		if (m && chunks.has(m[1])) {
			const copy = new Uint8Array(chunks.get(m[1]));
			if (m[1] === badHash) copy[0] ^= 0xff;
			return new Response(copy, { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	const resolver = createChunkedBundleResolver({ fetchImpl });
	await assert.rejects(
		() => resolver.resolveUrl('/roblox-studio/RobloxStudioBeta.exe'),
		/Chunk SHA-256 mismatch/,
	);
	assert.equal(resolver.getCachedFile('/roblox-studio/RobloxStudioBeta.exe'), undefined);
});

test('createChunkedBundleResolver rejects chunk size mismatch and missing manifest files', async () => {
	const payload = new Uint8Array([10, 20, 30, 40]);
	const { manifest } = makeFixtureBundle({ 'AppSettings.xml': payload }, { chunkSize: 4 });

	const fetchImpl = async (url) => {
		if (url === '/app-bundles/roblox-studio/manifest.json') {
			return new Response(JSON.stringify(manifest), { status: 200 });
		}
		if (String(url).includes('/chunks/')) {
			return new Response(new Uint8Array([10, 20]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	const resolver = createChunkedBundleResolver({ fetchImpl });
	await assert.rejects(
		() => resolver.resolveUrl('/roblox-studio/AppSettings.xml'),
		/Chunk size mismatch/,
	);
	await assert.rejects(
		() => resolver.resolveUrl('/roblox-studio/DoesNotExist.dll'),
		/not found in chunked bundle/,
	);
});

test('createChunkedBundleResolver reports chunk download progress via onProgress', async () => {
	const payload = new Uint8Array(24);
	for (let i = 0; i < payload.length; i++) payload[i] = i;
	const { manifest, chunks } = makeFixtureBundle({ 'RobloxStudioBeta.exe': payload }, { chunkSize: 8 });

	const fetchImpl = async (url) => {
		if (url === '/app-bundles/roblox-studio/manifest.json') {
			return new Response(JSON.stringify(manifest), { status: 200 });
		}
		const m = /^\/app-bundles\/roblox-studio\/chunks\/([0-9a-f]{64})\.bin$/.exec(String(url));
		if (m && chunks.has(m[1])) {
			return new Response(chunks.get(m[1]), { status: 200 });
		}
		return new Response(null, { status: 404 });
	};

	const events = [];
	const resolver = createChunkedBundleResolver({ fetchImpl, maxConcurrentChunks: 1 });
	const bytes = await resolver.resolveUrl('/roblox-studio/RobloxStudioBeta.exe', undefined, (p) => {
		events.push({ ...p });
	});

	assert.deepEqual(bytes, payload);
	assert.equal(events.length, 3);
	assert.equal(events[0].loadedBytes, 8);
	assert.equal(events[0].chunksDone, 1);
	assert.equal(events[0].chunksTotal, 3);
	assert.equal(events[2].loadedBytes, 24);
	assert.equal(events[2].totalBytes, 24);
	assert.equal(events[2].chunksDone, 3);
});
