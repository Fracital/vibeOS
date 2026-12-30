import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	deriveWasmShardsManifestUrl,
	loadWasmShardsManifest,
	resolveShardedWasmUrls,
} from './wasmManifest.ts';
import {
	loadAndLinkShardedWasm,
	resetShardedWasmCacheForTest,
} from './shardedWasmLoader.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const publicRoot = path.join(repoRoot, 'public');
const topManifest = JSON.parse(fs.readFileSync(path.join(publicRoot, 'vibedos-wasm/manifest.json'), 'utf8'));

function makeDiskFetch() {
	return async (url) => {
		const clean = String(url).split('?')[0].split('#')[0];
		const rel = clean.startsWith('/') ? clean.slice(1) : clean;
		const fullPath = path.join(publicRoot, rel);
		if (!fs.existsSync(fullPath)) {
			return new Response(null, { status: 404 });
		}
		const data = fs.readFileSync(fullPath);
		const ct = fullPath.endsWith('.json') ? 'application/json' : 'application/wasm';
		return new Response(data, { status: 200, headers: { 'content-type': ct } });
	};
}

const ALL_SHARDED_STEMS = [
	{ wasmUrl: '/vibedos-wasm/vista/shell32.wasm', is64Bit: false, parts: 1, topology: 'standalone' },
	{ wasmUrl: '/vibedos-wasm/win7/shell32.wasm', is64Bit: false, parts: 3, topology: 'cross-linked' },
	{ wasmUrl: '/vibedos-wasm/win81/shell32.wasm', is64Bit: true, parts: 5, topology: 'cross-linked' },
	{ wasmUrl: '/vibedos-wasm/win81/twinui.wasm', is64Bit: true, parts: 4, topology: 'standalone' },
	{ wasmUrl: '/vibedos-wasm/win10/ntoskrnl.wasm', is64Bit: false, parts: 6, topology: 'cross-linked' },
	{ wasmUrl: '/vibedos-wasm/win10/win32kfull.wasm', is64Bit: false, parts: 3, topology: 'cross-linked' },
	{ wasmUrl: '/vibedos-wasm/win11/shell32.wasm', is64Bit: true, parts: 3, topology: 'cross-linked' },
	{ wasmUrl: '/vibedos-wasm/win11/twinui.wasm', is64Bit: true, parts: 3, topology: 'cross-linked' },
];

test('deriveWasmShardsManifestUrl and loadWasmShardsManifest resolve all 8 .shards.json manifests', async () => {
	assert.equal(deriveWasmShardsManifestUrl('/vibedos-wasm/win7/shell32.wasm?h=abc'), '/vibedos-wasm/win7/shell32.shards.json');
	assert.equal(deriveWasmShardsManifestUrl('/vibedos-wasm/win81/twinui.wasm#frag'), '/vibedos-wasm/win81/twinui.shards.json');
	const fetchFn = makeDiskFetch();
	let totalParts = 0;

	for (const spec of ALL_SHARDED_STEMS) {
		const shardsManifest = await loadWasmShardsManifest(spec.wasmUrl, { fetchFn });
		assert.ok(shardsManifest, `missing shards manifest for ${spec.wasmUrl}`);
		assert.equal(shardsManifest.shards.length, spec.parts, `${spec.wasmUrl} parts`);
		totalParts += shardsManifest.shards.length;

		const urls = resolveShardedWasmUrls(spec.wasmUrl, topManifest, shardsManifest);
		assert.equal(urls.length, spec.parts, `${spec.wasmUrl} resolved urls`);
		for (const u of urls) {
			assert.match(u, /\.part\d{2}\.wasm\?h=[0-9a-f]{12}$/, `expected versioned shard URL: ${u}`);
		}
	}
	assert.equal(totalParts, 28);
});

test('loadAndLinkShardedWasm links standalone vista/shell32 and win81/twinui without byte concatenation', async () => {
	resetShardedWasmCacheForTest();
	const fetchFn = makeDiskFetch();

	for (const spec of ALL_SHARDED_STEMS.filter((s) => s.topology === 'standalone')) {
		const mem = new WebAssembly.Memory({ initial: 256 });
		const fallbacks = [];
		const linked = await loadAndLinkShardedWasm({
			wasmUrl: spec.wasmUrl,
			memory: mem,
			is64Bit: spec.is64Bit,
			wasmManifest: topManifest,
			fetchFn,
			concurrency: 2,
			fallback: (va) => fallbacks.push(va),
		});
		assert.ok(linked, spec.wasmUrl);
		assert.equal(linked.topology, 'standalone', spec.wasmUrl);
		assert.equal(linked.shardCount, spec.parts, spec.wasmUrl);
		assert.equal(linked.unresolvedSymbols.length, 0, spec.wasmUrl);
		assert.equal(typeof linked.dispatch, 'function', spec.wasmUrl);
		assert.equal(typeof linked.exec, 'function', spec.wasmUrl);

		// Unmapped target suppresses intermediate shard fallbacks and fires once at the end.
		// vibe_dispatch[64] has void return (writes halted state to cpuPtr and calls fallback).
		const unmapped = spec.is64Bit ? 0x100000000n : 0x01000000;
		const res = linked.dispatch(unmapped, 0x11000, 0x12000);
		assert.equal(res, 0, `${spec.wasmUrl} unmapped dispatch return`);
		assert.equal(fallbacks.length, 1, `${spec.wasmUrl} fallback count`);
	}
});

test('loadAndLinkShardedWasm links cross-linked win10/win32kfull, win7/shell32, win11/twinui, and win10/ntoskrnl with zero unresolved symbols', async () => {
	resetShardedWasmCacheForTest();
	const fetchFn = makeDiskFetch();
	const targets = [
		{ wasmUrl: '/vibedos-wasm/win10/win32kfull.wasm', is64Bit: false, parts: 3, expectHle: true },
		{ wasmUrl: '/vibedos-wasm/win7/shell32.wasm', is64Bit: false, parts: 3, expectHle: true },
		{ wasmUrl: '/vibedos-wasm/win11/twinui.wasm', is64Bit: true, parts: 3, expectHle: true },
		// part05 alone omits vibe_hle_call, while earlier function shards (part00..04) import it.
		{ wasmUrl: '/vibedos-wasm/win10/ntoskrnl.wasm', is64Bit: false, parts: 6, expectHle: true },
	];

	for (const spec of targets) {
		const mem = new WebAssembly.Memory({ initial: 256 });
		const linked = await loadAndLinkShardedWasm({
			wasmUrl: spec.wasmUrl,
			memory: mem,
			is64Bit: spec.is64Bit,
			wasmManifest: topManifest,
			fetchFn,
			concurrency: 2,
			strictLinks: true,
		});
		assert.ok(linked, spec.wasmUrl);
		assert.equal(linked.topology, 'cross-linked', spec.wasmUrl);
		assert.equal(linked.shardCount, spec.parts, spec.wasmUrl);
		assert.equal(linked.unresolvedSymbols.length, 0, spec.wasmUrl);
		assert.equal(linked.hasHleCallImport, spec.expectHle, `${spec.wasmUrl} hasHleCallImport`);
		assert.equal(linked.hasFallbackImport, true, `${spec.wasmUrl} hasFallbackImport`);
	}
});
