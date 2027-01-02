import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VmAssetScheduler, PRIORITY_BLOCKING, PRIORITY_BOOT, PRIORITY_BACKGROUND } = await import('./vmAssetScheduler.ts');
const { planWorkingSet, extentMapVersion, packCacheKey } = await import('./vmBootPrefetch.ts');

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// fetch stub whose responses the test releases one by one
function controlledFetch() {
	const calls = [];
	const fetchImpl = (url, init) =>
		new Promise((resolve, reject) => {
			const call = { url, init, resolve: (bytes = new Uint8Array([1, 2, 3])) => resolve(new Response(bytes)), reject };
			const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
			if (init.signal?.aborted) abort();
			init.signal?.addEventListener('abort', abort);
			calls.push(call);
		});
	return { calls, fetchImpl, started: () => calls.map((c) => c.url) };
}

function memoryCache() {
	const map = new Map();
	return {
		map,
		async match(key) {
			const bytes = map.get(key);
			return bytes ? new Response(bytes.slice()) : undefined;
		},
		async put(key, res) {
			map.set(key, new Uint8Array(await res.arrayBuffer()));
		},
	};
}

test('blocking requests start at once, past the boot limit', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 2 });
	for (let i = 0; i < 4; i++) s.prefetch(`boot${i}`, { priority: PRIORITY_BOOT });
	s.request('need', { priority: PRIORITY_BLOCKING });
	await tick();
	assert.deepEqual(f.started().sort(), ['boot0', 'boot1', 'need']);
	assert.equal(f.calls.find((c) => c.url === 'need').init.priority, 'high');
});

test('boot fetches stay within bootConcurrency and run in order', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 2 });
	const done = [0, 1, 2, 3].map((i) => s.prefetch(`p${i}`, { priority: PRIORITY_BOOT }));
	await tick();
	assert.deepEqual(f.started(), ['p0', 'p1']);
	f.calls[0].resolve();
	await done[0];
	await tick();
	assert.deepEqual(f.started(), ['p0', 'p1', 'p2']);
});

test('background waits while a guest read is in flight or boot work is queued', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 1, backgroundConcurrency: 2 });
	const need = s.request('need');
	s.prefetch('bg0');
	s.prefetch('bg1');
	await tick();
	assert.deepEqual(f.started(), ['need']);
	f.calls[0].resolve();
	await need;
	await tick();
	assert.deepEqual(f.started(), ['need', 'bg0', 'bg1']);
	assert.equal(f.calls[1].init.priority, 'low');
});

test('the same URL is fetched once and a guest read promotes a queued prefetch', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 1 });
	s.request('busy');
	const queued = s.prefetch('pack', { priority: PRIORITY_BACKGROUND });
	await tick();
	assert.deepEqual(f.started(), ['busy']);
	const demand = s.request('pack');
	const again = s.request('pack');
	await tick();
	assert.deepEqual(f.started(), ['busy', 'pack']);
	f.calls[1].resolve(new Uint8Array([9]));
	assert.deepEqual([...(await demand)], [9]);
	assert.deepEqual([...(await again)], [9]);
	assert.deepEqual([...(await queued)], [9]);
});

test('responses persist under their cache key and the next request makes no fetch', async () => {
	const f = controlledFetch();
	const cache = memoryCache();
	const records = [];
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, openCache: async () => cache, onRecord: (r) => records.push(r) });
	const first = s.request('https://x/p.vpack.br', { cacheKey: 'https://x/p.vpack.br#vext-1' });
	await tick();
	await tick();
	f.calls[0].resolve(new Uint8Array([4, 5]));
	await first;
	await tick();
	assert.ok(cache.map.has('https://x/p.vpack.br#vext-1'));
	const second = await s.request('https://x/p.vpack.br', { cacheKey: 'https://x/p.vpack.br#vext-1' });
	assert.deepEqual([...second], [4, 5]);
	assert.equal(f.calls.length, 1);
	assert.deepEqual(records.map((r) => r.source), ['network', 'cache']);
});

test('prefetches past the group byte cap are skipped, guest reads are not', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 8 });
	s.openGroup('vm', 100);
	const a = s.prefetch('a', { group: 'vm', priority: PRIORITY_BOOT, estimatedBytes: 60 });
	const b = s.prefetch('b', { group: 'vm', priority: PRIORITY_BOOT, estimatedBytes: 60 });
	assert.equal(await b, null);
	s.request('c', { group: 'vm', estimatedBytes: 500 });
	await tick();
	assert.deepEqual(f.started(), ['a', 'c']);
	assert.equal(s.groupStats('vm').capped, 1);
	f.calls[0].resolve(new Uint8Array(60));
	await a;
	assert.equal(s.groupStats('vm').bytes, 60);
});

test('aborting a group cancels its prefetches but keeps fetches a guest read waits on', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 2 });
	s.openGroup('vm');
	const running = s.prefetch('run', { group: 'vm', priority: PRIORITY_BOOT });
	const shared = s.prefetch('shared', { group: 'vm', priority: PRIORITY_BOOT });
	const queued = s.prefetch('later', { group: 'vm', priority: PRIORITY_BOOT });
	await tick();
	const demand = s.request('shared');
	s.abortGroup('vm');
	assert.equal(await running, null);
	assert.equal(await queued, null);
	assert.equal(f.calls.find((c) => c.url === 'run').init.signal.aborted, true);
	assert.equal(f.calls.find((c) => c.url === 'shared').init.signal.aborted, false);
	f.calls.find((c) => c.url === 'shared').resolve(new Uint8Array([7]));
	assert.deepEqual([...(await demand)], [7]);
	assert.deepEqual([...(await shared)], [7]);
	assert.equal(s.prefetch('after', { group: 'vm' }) instanceof Promise, true);
	assert.equal(await s.prefetch('after', { group: 'vm' }), null);
});

test('an aborted guest read drops a queued fetch nobody else wants', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 1 });
	s.prefetch('busy', { priority: PRIORITY_BOOT });
	const controller = new AbortController();
	const read = s.request('queued', { priority: PRIORITY_BOOT, signal: controller.signal });
	controller.abort();
	await assert.rejects(read, { name: 'AbortError' });
	assert.equal(s.isQueuedOrRunning('queued'), false);
});

test('planWorkingSet resolves pack URLs, splits resume sets at the boot window and honors the cap', () => {
	const entry = {
		extentMap: 'https://e.example/vibedos/catalogs/extents/winxp.vext.br',
		resume: {
			packs: ['winxp-base-000.vpack.br', '../programs/calc.vpack.br', 'winxp-base-003.vpack.br', 'winxp-base-000.vpack.br'],
			bytes: [100, 50, 400, 100],
			firstUseMs: [0, 1500, 9000, 9500],
		},
		cold: { packs: ['winxp-base-001.vpack.br'], bytes: [10], firstUseMs: [40000] },
	};
	const resume = planWorkingSet(entry, 'resume', 1000);
	assert.deepEqual(
		resume.map((p) => [p.url.replace('https://e.example/vibedos/catalogs/', ''), p.stage]),
		[
			['extents/winxp-base-000.vpack.br', 'boot'],
			['programs/calc.vpack.br', 'boot'],
			['extents/winxp-base-003.vpack.br', 'background'],
		]
	);
	assert.equal(planWorkingSet(entry, 'resume', 200).length, 2);
	const cold = planWorkingSet(entry, 'cold', 1000);
	assert.deepEqual(cold.map((p) => p.stage), ['boot']);
	assert.equal(planWorkingSet({ extentMap: entry.extentMap }, 'cold', 1000).length, 0);
});

test('pack cache keys change with the extent map bytes', () => {
	const a = extentMapVersion(new Uint8Array([1, 2, 3]));
	const b = extentMapVersion(new Uint8Array([1, 2, 4]));
	assert.notEqual(a, b);
	assert.equal(packCacheKey('https://x/p.vpack.br', a), `https://x/p.vpack.br#vext-${a}`);
});

test('boot fetches start at most bootConcurrencyUnderDemand while a guest read fetches', async () => {
	const f = controlledFetch();
	const s = new VmAssetScheduler({ fetchImpl: f.fetchImpl, bootConcurrency: 4, bootConcurrencyUnderDemand: 1 });
	const need = s.request('need');
	const boot = [0, 1, 2, 3].map((i) => s.prefetch(`b${i}`, { priority: PRIORITY_BOOT }));
	await tick();
	assert.deepEqual(f.started(), ['need', 'b0']);
	f.calls[0].resolve();
	await need;
	await tick();
	assert.deepEqual(f.started(), ['need', 'b0', 'b1', 'b2', 'b3']);
	for (const c of f.calls.slice(1)) c.resolve();
	await Promise.all(boot);
});

const manifestEntry = () => ({
	extentMap: 'https://e.example/vibedos/catalogs/extents/winxp.vext.br',
	resume: {
		packs: ['winxp-base-000.vpack.br', '../programs/calc.vpack.br', 'winxp-base-003.vpack.br', 'winxp-base-007.vpack.br'],
		bytes: [100, 50, 400, 30],
		firstUseMs: [0, 1500, 9000, 20000],
	},
	manifest: {
		files: 12,
		packs: ['winxp-base-001.vpack.br', 'winxp-base-000.vpack.br', 'winxp-base-007.vpack.br', '../winxp/packs/registry-hives.vpack.br'],
		bytes: [200, 100, 30, 80],
	},
});
const short = (plan) => plan.map((p) => [p.url.replace('https://e.example/vibedos/catalogs/', ''), p.stage, p.source]);

test('planWorkingSet merges the manifest on resume: union by URL, manifest packs after the first frame', () => {
	const plan = planWorkingSet(manifestEntry(), 'resume', 10_000);
	assert.deepEqual(short(plan), [
		['extents/winxp-base-000.vpack.br', 'boot', 'recorded'],
		['programs/calc.vpack.br', 'boot', 'recorded'],
		['extents/winxp-base-003.vpack.br', 'background', 'recorded'],
		['extents/winxp-base-007.vpack.br', 'background', 'recorded'],
		['extents/winxp-base-001.vpack.br', 'background', 'manifest'],
		['winxp/packs/registry-hives.vpack.br', 'background', 'manifest'],
	]);
	assert.equal(new Set(plan.map((p) => p.url)).size, plan.length);
});

test('planWorkingSet keeps recorded packs ahead of manifest packs under the byte cap', () => {
	// 100 + 50 + 400 + 30 recorded = 580; the manifest adds 200 and 80, of which only 80 fits in 700
	const plan = planWorkingSet(manifestEntry(), 'resume', 700);
	assert.deepEqual(
		short(plan).map((r) => r[0]),
		['extents/winxp-base-000.vpack.br', 'programs/calc.vpack.br', 'extents/winxp-base-003.vpack.br', 'extents/winxp-base-007.vpack.br', 'winxp/packs/registry-hives.vpack.br']
	);
	assert.equal(plan.reduce((s, p) => s + p.bytes, 0), 660);
});

test('planWorkingSet fetches the whole union at boot priority for a cold boot', () => {
	const withCold = { ...manifestEntry(), cold: { packs: ['winxp-base-009.vpack.br', 'winxp-base-000.vpack.br'], bytes: [70, 100], firstUseMs: [10, 900] } };
	assert.deepEqual(short(planWorkingSet(withCold, 'cold', 10_000)), [
		['extents/winxp-base-009.vpack.br', 'boot', 'recorded'],
		['extents/winxp-base-000.vpack.br', 'boot', 'recorded'],
		['extents/winxp-base-001.vpack.br', 'boot', 'manifest'],
		['extents/winxp-base-007.vpack.br', 'boot', 'manifest'],
		['winxp/packs/registry-hives.vpack.br', 'boot', 'manifest'],
	]);
	// no recorded cold list: the manifest alone
	const plan = planWorkingSet(manifestEntry(), 'cold', 10_000);
	assert.deepEqual(short(plan), [
		['extents/winxp-base-001.vpack.br', 'boot', 'manifest'],
		['extents/winxp-base-000.vpack.br', 'boot', 'manifest'],
		['extents/winxp-base-007.vpack.br', 'boot', 'manifest'],
		['winxp/packs/registry-hives.vpack.br', 'boot', 'manifest'],
	]);
});

test('planWorkingSet without the manifest matches the recorded-only plan', () => {
	const entry = manifestEntry();
	const off = planWorkingSet(entry, 'resume', 10_000, { manifest: false });
	delete entry.manifest;
	assert.deepEqual(off, planWorkingSet(entry, 'resume', 10_000));
	assert.deepEqual(short(off).map((r) => r[1]), ['boot', 'boot', 'background', 'background']);
	assert.equal(planWorkingSet(entry, 'cold', 10_000, { manifest: false }).length, 0);
});

test('the shipped working sets catalog parses and every manifest list has a size per pack', async () => {
	const { readFileSync } = await import('node:fs');
	const doc = JSON.parse(readFileSync(new URL('../../../public/catalogs/vm-working-sets.json', import.meta.url), 'utf8'));
	for (const [key, entry] of Object.entries(doc.sets)) {
		for (const mode of ['resume', 'cold', 'manifest']) {
			const list = entry[mode];
			if (!list) continue;
			assert.equal(list.bytes.length, list.packs.length, `${key} ${mode}`);
			assert.ok(list.bytes.every((b) => b > 0), `${key} ${mode} has a pack without a size`);
		}
		const plan = planWorkingSet(entry, 'cold', 192 * 1048576);
		assert.ok(plan.every((p) => p.url.startsWith('https://')), key);
	}
});

test('vibedos-winnt4 resume working set contains only live winnt4-tse-base boot packs', async () => {
	const { readFileSync } = await import('node:fs');
	const doc = JSON.parse(readFileSync(new URL('../../../public/catalogs/vm-working-sets.json', import.meta.url), 'utf8'));
	const entry = doc.sets['vibedos-winnt4'];
	assert.ok(entry);
	assert.equal(entry.manifest, undefined);
	const plan = planWorkingSet(entry, 'resume', 192 * 1048576);
	assert.deepEqual(
		plan.map((p) => p.url.replace('https://pages.eli.gift/vibedos/catalogs/extents/', '')),
		[
			'winnt4-tse-base-000.vpack.br',
			'winnt4-tse-base-016.vpack.br',
			'winnt4-tse-base-029.vpack.br',
			'winnt4-tse-base-026.vpack.br',
			'winnt4-tse-base-027.vpack.br',
			'winnt4-tse-base-008.vpack.br',
			'winnt4-tse-base-009.vpack.br',
		]
	);
	assert.ok(plan.every((p) => p.stage === 'boot'));
});
