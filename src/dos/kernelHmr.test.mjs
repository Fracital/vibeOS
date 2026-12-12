import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
	vibeKernelHmrPlugin,
	VIBE_WASM_HOT_RELOAD_EVENT,
	VIBE_KERNEL_HMR_EVENT,
} from '../../tooling/vite-kernel-hmr.mjs';
import {
	KernelHmrController,
	getKernelHmr,
	resetKernelHmrSingleton,
} from './kernelHmr.ts';

function createMockViteServer(root = '/workspace/vibeos') {
	const sent = [];
	const watched = [];
	const watcherListeners = new Map();

	const watcher = {
		add(targets) {
			if (Array.isArray(targets)) watched.push(...targets);
			else watched.push(targets);
		},
		on(event, fn) {
			const list = watcherListeners.get(event) ?? [];
			list.push(fn);
			watcherListeners.set(event, list);
		},
		emit(event, file) {
			for (const fn of watcherListeners.get(event) ?? []) {
				fn(file);
			}
		},
	};

	const server = {
		config: { root },
		watcher,
		ws: {
			send(payload) {
				sent.push(payload);
			},
		},
	};

	return { server, sent, watched, watcher };
}

function createMockViteHot() {
	const listeners = new Map();
	return {
		on(event, cb) {
			const set = listeners.get(event) ?? new Set();
			set.add(cb);
			listeners.set(event, set);
		},
		off(event, cb) {
			listeners.get(event)?.delete(cb);
		},
		emit(event, data) {
			for (const cb of listeners.get(event) ?? []) {
				cb(data);
			}
		},
		listenerCount(event) {
			return listeners.get(event)?.size ?? 0;
		},
	};
}

test('vibeKernelHmrPlugin dispatches vibe-hot.wasm swap without full reload', () => {
	const root = '/workspace/vibeos';
	const { server, sent, watched, watcher } = createMockViteServer(root);
	let fakeTime = 1700000001000;
	const plugin = vibeKernelHmrPlugin({ root, now: () => fakeTime });

	plugin.configureServer(server);
	assert.ok(watched.includes(path.resolve(root, 'public/vibedos-wasm')));
	assert.ok(watched.includes(path.resolve(root, 'src/dos')));
	assert.ok(watched.includes(path.resolve(root, 'src/nt')));

	// Trigger via handleHotUpdate directly.
	const result = plugin.handleHotUpdate({
		file: `${root}/public/vibedos-wasm/vibe-hot.wasm`,
		server,
		timestamp: 1700000001234,
		modules: [{ id: 'dummy' }],
	});

	assert.deepEqual(result, []);
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0], {
		type: 'custom',
		event: VIBE_WASM_HOT_RELOAD_EVENT,
		data: {
			module: 'vibe-hot',
			url: '/vibedos-wasm/vibe-hot.wasm?t=1700000001234',
			timestamp: 1700000001234,
		},
	});
	assert.equal(sent.some((m) => m.type === 'full-reload'), false);

	// Watcher change followed immediately by handleHotUpdate deduplicates to a single event.
	fakeTime = 1700000002000;
	watcher.emit('change', `${root}/public/vibedos-wasm/vibe-hot.wasm`);
	const deduped = plugin.handleHotUpdate({
		file: `${root}/public/vibedos-wasm/vibe-hot.wasm`,
		server,
		timestamp: 1700000002005,
		modules: [{ id: 'dummy' }],
	});
	assert.deepEqual(deduped, []);
	assert.equal(sent.length, 2);
	assert.equal(sent[1].event, VIBE_WASM_HOT_RELOAD_EVENT);
	assert.equal(sent[1].data.url, '/vibedos-wasm/vibe-hot.wasm?t=1700000002000');
});

test('vibeKernelHmrPlugin dispatches kernel-hmr for vibe-core wasm and src/dos ts without full reload', () => {
	const root = '/workspace/vibeos';
	const { server, sent } = createMockViteServer(root);
	const plugin = vibeKernelHmrPlugin({ root });

	const coreRes = plugin.handleHotUpdate({
		file: `${root}/public/vibedos-wasm/vibe-core.wasm`,
		server,
		timestamp: 1700000003000,
		modules: [],
	});
	assert.deepEqual(coreRes, []);

	const coreMtRes = plugin.handleHotUpdate({
		file: `${root}/public/vibedos-wasm/vibe-core-mt.wasm`,
		server,
		timestamp: 1700000003100,
		modules: [],
	});
	assert.deepEqual(coreMtRes, []);

	const dosTsRes = plugin.handleHotUpdate({
		file: `${root}/src/dos/guestKernelHle.ts`,
		server,
		timestamp: 1700000003200,
		modules: [],
	});
	assert.deepEqual(dosTsRes, []);

	assert.equal(sent.length, 3);
	assert.deepEqual(sent[0], {
		type: 'custom',
		event: VIBE_KERNEL_HMR_EVENT,
		data: {
			kind: 'core-wasm',
			file: 'public/vibedos-wasm/vibe-core.wasm',
			timestamp: 1700000003000,
		},
	});
	assert.deepEqual(sent[1], {
		type: 'custom',
		event: VIBE_KERNEL_HMR_EVENT,
		data: {
			kind: 'core-wasm',
			file: 'public/vibedos-wasm/vibe-core-mt.wasm',
			timestamp: 1700000003100,
		},
	});
	assert.deepEqual(sent[2], {
		type: 'custom',
		event: VIBE_KERNEL_HMR_EVENT,
		data: {
			kind: 'dos-ts',
			file: 'src/dos/guestKernelHle.ts',
			timestamp: 1700000003200,
		},
	});
	assert.equal(sent.some((m) => m.type === 'full-reload'), false);
});

test('vibeKernelHmrPlugin passes through src/nt/x86hle css to standard Vite CSS HMR', () => {
	const root = '/workspace/vibeos';
	const { server, sent } = createMockViteServer(root);
	const plugin = vibeKernelHmrPlugin({ root });

	const cssRes = plugin.handleHotUpdate({
		file: `${root}/src/nt/x86hle/chrome.css`,
		server,
		timestamp: 1700000004000,
		modules: [{ id: 'chrome.css' }],
	});
	assert.equal(cssRes, undefined);
	assert.equal(sent.length, 0);

	const otherRes = plugin.handleHotUpdate({
		file: `${root}/src/dom/desktop.ts`,
		server,
		timestamp: 1700000004100,
		modules: [{ id: 'desktop.ts' }],
	});
	assert.equal(otherRes, undefined);
	assert.equal(sent.length, 0);
});

test('KernelHmrController performs live in-place vibe-hot.wasm swap with zero state loss', async () => {
	const controller = new KernelHmrController();
	const statuses = [];
	controller.onStatus((s) => statuses.push(s));

	// Simulate an active vibe-hot runtime with live VM state untouched across swaps.
	const liveVmState = { ticks: 4200, hotExportsVersion: 1, lastUrl: '' };

	controller.registerWasmReloader('vibe-hot', async (ev) => {
		liveVmState.hotExportsVersion += 1;
		liveVmState.lastUrl = ev.url ?? '';
		return true;
	});

	const res = await controller.handleWasmHotReload({
		module: 'vibe-hot',
		url: '/vibedos-wasm/vibe-hot.wasm?t=1700000005000',
		timestamp: 1700000005000,
	});

	assert.equal(res.ok, true);
	assert.equal(res.module, 'vibe-hot');
	assert.equal(res.wasmSwapCount, 1);
	assert.equal(controller.wasmSwapCount, 1);
	assert.equal(liveVmState.hotExportsVersion, 2);
	assert.equal(liveVmState.ticks, 4200);
	assert.equal(liveVmState.lastUrl, '/vibedos-wasm/vibe-hot.wasm?t=1700000005000');
	assert.equal(statuses.length, 1);
	assert.equal(statuses[0].type, 'wasm-swap');
	assert.equal(statuses[0].ok, true);
	assert.ok(statuses[0].durationMs >= 0);
});

test('KernelHmrController runs VM save-reload-restore lifecycle and recovers on failure', async () => {
	const controller = new KernelHmrController();
	const statuses = [];
	controller.onStatus((s) => statuses.push(s));

	const vdsHeader = new Uint8Array([0x56, 0x44, 0x53, 0x31, 0x01, 0x02, 0x03, 0x04]);
	const healthyVm = {
		alive: true,
		generation: 1,
		lastCacheBust: 0,
		restoredBytes: null,
	};
	const flakyVm = {
		alive: true,
		generation: 1,
		shouldFailReload: true,
	};

	controller.registerSession('vm-healthy', {
		saveSnapshot() {
			return vdsHeader.slice();
		},
		async reloadAndRestore(snapshot, cacheBust) {
			healthyVm.generation += 1;
			healthyVm.lastCacheBust = cacheBust;
			healthyVm.restoredBytes = snapshot;
		},
	});

	controller.registerSession('vm-flaky', {
		saveSnapshot() {
			return vdsHeader.slice();
		},
		async reloadAndRestore() {
			if (flakyVm.shouldFailReload) {
				throw new Error('worker failed to compile new wasm');
			}
			flakyVm.generation += 1;
		},
	});

	const firstRes = await controller.handleKernelHmr({
		kind: 'core-wasm',
		file: 'public/vibedos-wasm/vibe-core.wasm',
		timestamp: 1700000006000,
	});

	assert.equal(firstRes.ok, false);
	assert.deepEqual(firstRes.reloadedSessions, ['vm-healthy']);
	assert.equal(firstRes.failedSessions.length, 1);
	assert.equal(firstRes.failedSessions[0].sessionId, 'vm-flaky');
	assert.match(firstRes.failedSessions[0].error, /worker failed to compile new wasm/);

	// Healthy VM restored from VDS1 snapshot with cacheBust; flaky VM stayed alive and registered.
	assert.equal(healthyVm.generation, 2);
	assert.equal(healthyVm.lastCacheBust, 1700000006000);
	assert.deepEqual(healthyVm.restoredBytes, vdsHeader);
	assert.equal(flakyVm.alive, true);
	assert.equal(flakyVm.generation, 1);
	assert.equal(controller.hasSession('vm-flaky'), true);
	assert.equal(controller.kernelSwapCount, 1);
	assert.equal(controller.errorCount, 1);
	assert.equal(statuses.length, 2);
	assert.equal(statuses[0].type, 'kernel-swap');
	assert.equal(statuses[1].type, 'error');

	// Once fixed, the previously failed session reloads cleanly on the next HMR event.
	flakyVm.shouldFailReload = false;
	const secondRes = await controller.handleKernelHmr({
		kind: 'dos-ts',
		file: 'src/dos/cpu.ts',
		timestamp: 1700000007000,
	});
	assert.equal(secondRes.ok, true);
	assert.deepEqual(secondRes.reloadedSessions, ['vm-healthy', 'vm-flaky']);
	assert.equal(flakyVm.generation, 2);
	assert.equal(controller.kernelSwapCount, 3);
});

test('KernelHmrController attaches to Vite hot and globalThis.__vibeNativeWasmHotReload', async () => {
	const controller = new KernelHmrController();
	const mockHot = createMockViteHot();
	const fakeGlobal = {};

	let hotSwapUrls = [];
	let restoredCount = 0;

	controller.registerWasmReloader('vibe-hot', (ev) => {
		hotSwapUrls.push(ev.url ?? 'bytes');
	});
	controller.registerSession('vm-1', {
		saveSnapshot: () => new Uint8Array([0x56, 0x44, 0x53, 0x31]),
		reloadAndRestore: () => {
			restoredCount += 1;
		},
	});

	controller.attach({ hot: mockHot, targetGlobal: fakeGlobal });
	assert.equal(controller.isAttached, true);
	assert.equal(mockHot.listenerCount(VIBE_WASM_HOT_RELOAD_EVENT), 1);
	assert.equal(mockHot.listenerCount(VIBE_KERNEL_HMR_EVENT), 1);
	assert.equal(typeof fakeGlobal.__vibeNativeWasmHotReload, 'function');

	// Trigger via Vite HMR WebSocket event.
	mockHot.emit(VIBE_WASM_HOT_RELOAD_EVENT, {
		module: 'vibe-hot',
		url: '/vibedos-wasm/vibe-hot.wasm?t=101',
		timestamp: 101,
	});
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(controller.wasmSwapCount, 1);
	assert.deepEqual(hotSwapUrls, ['/vibedos-wasm/vibe-hot.wasm?t=101']);

	// Trigger via vibeNative global bridge (both direct WASM payload and wrapped kernel-hmr).
	const nativeWasmRes = await fakeGlobal.__vibeNativeWasmHotReload({
		module: 'vibe-hot',
		url: '/vibedos-wasm/vibe-hot.wasm?t=202',
		timestamp: 202,
	});
	assert.equal(nativeWasmRes.ok, true);
	assert.equal(controller.wasmSwapCount, 2);

	const nativeKernelRes = await fakeGlobal.__vibeNativeWasmHotReload({
		event: VIBE_KERNEL_HMR_EVENT,
		data: { kind: 'core-wasm', file: 'public/vibedos-wasm/vibe-core.wasm', timestamp: 303 },
	});
	assert.equal(nativeKernelRes.ok, true);
	assert.equal(restoredCount, 1);
	assert.equal(controller.kernelSwapCount, 1);

	controller.detach();
	assert.equal(controller.isAttached, false);
	assert.equal(mockHot.listenerCount(VIBE_WASM_HOT_RELOAD_EVENT), 0);
	assert.equal(mockHot.listenerCount(VIBE_KERNEL_HMR_EVENT), 0);
	assert.equal(fakeGlobal.__vibeNativeWasmHotReload, undefined);
});

test('getKernelHmr returns attached singleton and cleans up on reset', () => {
	resetKernelHmrSingleton();
	const a = getKernelHmr();
	const b = getKernelHmr();
	assert.equal(a, b);
	assert.equal(a.isAttached, true);
	assert.equal(typeof globalThis.__vibeNativeWasmHotReload, 'function');
	resetKernelHmrSingleton();
	assert.equal(globalThis.__vibeNativeWasmHotReload, undefined);
});
