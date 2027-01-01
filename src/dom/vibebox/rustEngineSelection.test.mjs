import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

if (typeof globalThis.location === 'undefined') {
	globalThis.location = {
		href: 'http://localhost:4321/',
		origin: 'http://localhost:4321',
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
if (typeof globalThis.self === 'undefined') {
	globalThis.self = globalThis;
}
if (typeof globalThis.window.addEventListener !== 'function') {
	globalThis.window.addEventListener = () => {};
	globalThis.window.removeEventListener = () => {};
}
if (typeof globalThis.localStorage === 'undefined') {
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => {
			store.set(String(k), String(v));
		},
		removeItem: (k) => {
			store.delete(k);
		},
		clear: () => {
			store.clear();
		},
	};
}

const {
	vibeBoxStore,
	vibeDosEngineOf,
	vibeDosDisplayEngineInfo,
	VIBEDOS_ENGINE_BADGES,
} = await import('./model.ts');
const {
	RUST_FALLBACK_PRESETS,
	WASM32_MAX_GUEST_RAM_MB,
	VibeRustSession,
	rustEngineFallbackReason,
} = await import('./vibeRustEngine.ts');
const { VibeDosSession } = await import('./vibeDosBridge.ts');
const { VibeNativeWinSession } = await import('./vibeNativeWinSession.ts');
const { createVmSession, shouldPreferBrowserWasmJit, shouldPreferNativeWasmOs } = await import('./runtime.ts');

test('vibeDosEngineOf resolves per-VM engine selection including v86 and persists it in vibeBoxStore', () => {
	assert.equal(vibeDosEngineOf({ vibeDosEngine: undefined }), 'ts');
	assert.equal(vibeDosEngineOf({ vibeDosEngine: 'ts' }), 'ts');
	assert.equal(vibeDosEngineOf({ vibeDosEngine: 'v86' }), 'v86');
	assert.equal(vibeDosEngineOf({ vibeDosEngine: 'rust' }), 'rust');
	assert.equal(vibeDosEngineOf({ vibeDosEngine: 'native' }), 'native');
	assert.equal(VIBEDOS_ENGINE_BADGES.rust, '');
	assert.equal(VIBEDOS_ENGINE_BADGES.ts, '');
	assert.equal(VIBEDOS_ENGINE_BADGES.v86, '');
	assert.equal(VIBEDOS_ENGINE_BADGES.native, '');

	const sample = vibeBoxStore.getVms().find((vm) => vm.presetKey === 'vibedos-winxp');
	assert.ok(sample, 'expected vibedos-winxp preset');
	const v86Copy = { ...sample, id: 'test-v86-persist-vm', vibeDosEngine: 'v86' };
	vibeBoxStore.upsertVm(v86Copy);
	const saved = vibeBoxStore.getVm('test-v86-persist-vm');
	assert.ok(saved);
	assert.equal(saved.vibeDosEngine, 'v86');
	assert.equal(vibeDosEngineOf(saved), 'v86');
	assert.equal(vibeDosDisplayEngineInfo(saved).label, 'v86');
	vibeBoxStore.removeVm('test-v86-persist-vm');
});

test('all supported Windows and DOS presets run 100% on Rust in browser wasm32', () => {
	const mustRunOnRust = [
		'vibedos-win101',
		'vibedos-win203',
		'vibedos-win30',
		'vibedos-win31',
		'vibedos-win95',
		'vibedos-win98',
		'vibedos-winme',
		'vibedos-winnt35',
		'vibedos-winnt4',
		'vibedos-win2k',
		'vibedos-winxp',
		'vibedos-tiny7',
		'vibedos-tiny10',
		'vibedos-msdos',
		'vibedos-msdos622',
		'vibedos-freedos',
		'vibedos-freegem',
		'vibedos-drdos',
	];

	const vmsByPreset = new Map(vibeBoxStore.getVms().map((vm) => [vm.presetKey, vm]));
	for (const key of mustRunOnRust) {
		const vm = vmsByPreset.get(key);
		assert.ok(vm, `missing preset ${key} in vibeBoxStore`);
		const reason = rustEngineFallbackReason(vm);
		if (!vm.stateImageUrl) {
			// Presets without a staged saved state (such as vibedos-win2k) report only the missing-state reason.
			assert.equal(reason, 'the VM has no saved state, and vibeDOS RS has no cold boot yet', `unexpected fallback for ${key}: ${reason}`);
			assert.equal(
				rustEngineFallbackReason({ ...vm, stateImageUrl: `/vibedos-states/${key}.vds.br` }),
				null,
				`expected ${key} with a saved state to select Rust engine`
			);
			continue;
		}
		assert.equal(reason, null, `expected ${key} to select Rust engine, got fallback: ${reason}`);
	}
});

test('wasm32 fallback is gated strictly on >2047 MB isize::MAX limits and bypassed on 64-bit vibeDOS Native', () => {
	assert.equal(WASM32_MAX_GUEST_RAM_MB, 2047);
	assert.deepEqual([...RUST_FALLBACK_PRESETS.keys()].sort(), []);

	const vmsByPreset = new Map(vibeBoxStore.getVms().map((vm) => [vm.presetKey, vm]));
	for (const key of ['vibedos-tiny81', 'vibedos-tiny11']) {
		const vm = vmsByPreset.get(key);
		assert.ok(vm, `missing preset ${key}`);
		assert.equal(vm.memoryMb, 2047, `expected ${key} at 2047 MB`);
		// tiny81/tiny11 fit within wasm32 cap; only missing stateImageUrl blocks Rust resume.
		const reason = rustEngineFallbackReason(vm);
		assert.ok(!reason || !/2047|isize::MAX/i.test(reason), `unexpected wasm32 memory cap for ${key}: ${reason}`);
	}

	const customBase = vmsByPreset.get('vibedos-winxp');
	assert.ok(customBase);
	const customAtCap = { ...customBase, id: 'custom-2047', presetKey: undefined, memoryMb: 2047 };
	const customOverCap = { ...customBase, id: 'custom-2048', presetKey: undefined, memoryMb: 2048 };
	assert.equal(rustEngineFallbackReason(customAtCap), null);
	assert.match(rustEngineFallbackReason(customOverCap) ?? '', /2047|isize::MAX/i);

	// Engine badges are empty; browser defaults to vibeDOS WASM JIT and native host defaults to vibeDOS Native.
	assert.equal(vibeDosDisplayEngineInfo().badge, '');
	assert.equal(vibeDosDisplayEngineInfo().label, 'vibeDOS WASM JIT');
	assert.equal(vibeDosDisplayEngineInfo({ vibeDosEngine: 'v86' }).label, 'v86');
	assert.equal(vibeDosDisplayEngineInfo({ vibeDosEngine: 'rust' }).label, 'vibeDOS Rust');
	assert.equal(vibeDosDisplayEngineInfo({ vibeDosEngine: 'native' }).label, 'vibeDOS Native');

	// On 64-bit vibeDOS Native host, >2047 MB VMs run on Rust directly without wasm32 cap.
	globalThis.__vibeNativeLaunchXfceApp = () => ({ ok: true });
	try {
		assert.equal(vibeDosDisplayEngineInfo().badge, '');
		assert.equal(vibeDosDisplayEngineInfo().label, 'vibeDOS Rust');
		assert.equal(rustEngineFallbackReason(vmsByPreset.get('vibedos-tiny81')), null);
		assert.equal(rustEngineFallbackReason(vmsByPreset.get('vibedos-tiny11')), null);
		assert.equal(rustEngineFallbackReason(customOverCap), null);
	} finally {
		delete globalThis.__vibeNativeLaunchXfceApp;
	}
});

test('createVmSession routes browser Windows VMs (including Windows XP and Vista) to VibeDosSession by default, never VibeNativeWinSession', () => {
	const vmsByPreset = new Map(vibeBoxStore.getVms().map((vm) => [vm.presetKey, vm]));
	const xp = vmsByPreset.get('vibedos-winxp');
	assert.ok(xp, 'missing preset vibedos-winxp');
	assert.equal(shouldPreferNativeWasmOs(xp), false, 'expected vibedos-winxp to boot real Windows XP by default');
	assert.equal(shouldPreferBrowserWasmJit(xp), true, 'expected vibedos-winxp to prefer browser WASM JIT by default');
	assert.ok(createVmSession(xp) instanceof VibeDosSession, 'expected vibedos-winxp to create VibeDosSession by default in browser');
	assert.ok(createVmSession(xp, false, 'rust') instanceof VibeRustSession, 'expected explicit rust override to create VibeRustSession for vibedos-winxp');

	const xp64 = vmsByPreset.get('vibedos-winxp-x64') ?? { ...xp, id: 'test-xp-x64', presetKey: 'vibedos-winxp-x64' };
	assert.equal(shouldPreferNativeWasmOs(xp64), false, 'expected vibedos-winxp-x64 to boot real Windows XP x64 by default');
	assert.equal(shouldPreferBrowserWasmJit(xp64), true, 'expected vibedos-winxp-x64 to prefer browser WASM JIT by default');
	assert.ok(createVmSession(xp64) instanceof VibeDosSession, 'expected vibedos-winxp-x64 to create VibeDosSession by default in browser');
	assert.ok(createVmSession(xp64, false, 'rust') instanceof VibeRustSession, 'expected explicit rust override to create VibeRustSession for vibedos-winxp-x64');

	// Opt-in via vibebox.nativeWasmOs.force=1 enables VibeNativeWinSession for Windows XP.
	localStorage.setItem('vibebox.nativeWasmOs.force', '1');
	try {
		assert.equal(shouldPreferNativeWasmOs(xp), true);
		assert.ok(createVmSession(xp) instanceof VibeNativeWinSession);
	} finally {
		localStorage.removeItem('vibebox.nativeWasmOs.force');
	}

	const windowsJitPresets = [
		'vibedos-win31',
		'vibedos-win95',
		'vibedos-win98',
		'vibedos-winme',
		'vibedos-winnt35',
		'vibedos-winnt4',
		'vibedos-win2k',
		'vibedos-winxp',
		'vibedos-tinyvista',
		'vibedos-tiny7',
		'vibedos-tiny81',
		'vibedos-tiny10',
		'vibedos-tiny11',
	];

	for (const key of windowsJitPresets) {
		const vm = vmsByPreset.get(key);
		assert.ok(vm, `missing preset ${key}`);
		assert.equal(shouldPreferNativeWasmOs(vm), false, `expected ${key} not to route via VibeNativeWinSession`);
		assert.equal(shouldPreferBrowserWasmJit(vm), true, `expected ${key} to prefer browser WASM JIT`);
		const session = createVmSession(vm);
		assert.ok(!(session instanceof VibeNativeWinSession), `expected ${key} NEVER to default to VibeNativeWinSession`);
		assert.ok(session instanceof VibeDosSession, `expected ${key} to default to VibeDosSession in browser`);
	}

	const nonWindowsOrRealMode = [
		'vibedos-win101',
		'vibedos-win203',
		'vibedos-win30',
		'vibedos-msdos',
		'vibedos-msdos622',
		'vibedos-freedos',
		'vibedos-freegem',
		'vibedos-drdos',
		'vibedos-linux',
		'vibedos-freebsd',
		'vibedos-reactos',
		'vibedos-wince3',
		'vibedos-wince420',
		'vibedos-wince500',
		'vibedos-wince600',
		'vibedos-wince700',
		'vibedos-wince800',
	];

	for (const key of nonWindowsOrRealMode) {
		const vm = vmsByPreset.get(key);
		assert.ok(vm, `missing preset ${key}`);
		assert.equal(shouldPreferNativeWasmOs(vm), false, `expected ${key} not to route via VibeNativeWinSession`);
		assert.equal(shouldPreferBrowserWasmJit(vm), false, `expected ${key} not to route via Windows WASM JIT`);
		if (!rustEngineFallbackReason(vm)) {
			const session = createVmSession(vm);
			assert.ok(session instanceof VibeRustSession, `expected ${key} with snapshot to stay on VibeRustSession`);
		}
	}
});

test('createVmSession honors explicit engine requests, rustEngine.force, and 64-bit vibeDOS Native', () => {
	const vmsByPreset = new Map(vibeBoxStore.getVms().map((vm) => [vm.presetKey, vm]));
	const xp = vmsByPreset.get('vibedos-winxp');
	const win11 = vmsByPreset.get('vibedos-tiny11');
	assert.ok(xp && win11);

	// Explicit overrides always win in browser wasm32.
	assert.ok(createVmSession(xp, false, 'rust') instanceof VibeRustSession);
	assert.ok(createVmSession(xp, false, 'ts') instanceof VibeDosSession);
	assert.ok(createVmSession(xp, false, 'native') instanceof VibeNativeWinSession);
	assert.ok(createVmSession({ ...win11, vibeDosEngine: 'rust' }) instanceof VibeRustSession);

	// localStorage override routes browser Windows VMs back to Rust when requested.
	localStorage.setItem('vibebox.rustEngine.force', '1');
	try {
		assert.equal(shouldPreferBrowserWasmJit(xp), false);
		assert.ok(createVmSession(xp) instanceof VibeRustSession);
	} finally {
		localStorage.removeItem('vibebox.rustEngine.force');
	}

	// 64-bit vibeDOS Native keeps all Windows presets (including >2047 MB Win8.1/Win11) on Rust vibe-jit.
	globalThis.__vibeNativeLaunchXfceApp = () => ({ ok: true });
	try {
		assert.equal(shouldPreferBrowserWasmJit(xp), false);
		assert.equal(shouldPreferBrowserWasmJit(win11), false);
		assert.ok(createVmSession(xp) instanceof VibeRustSession);
		assert.ok(createVmSession(win11) instanceof VibeRustSession);
	} finally {
		delete globalThis.__vibeNativeLaunchXfceApp;
	}
});

test('v64 engine is a valid VibeDosEngine with label and routes through createVmSession', async () => {
	const m = await import('./model.ts');
	const { createVmSession } = await import('./runtime.ts');
	assert.equal(m.isVibeDosEngine('v64'), true);
	assert.equal(m.vibeDosEngineOf({ vibeDosEngine: 'v64' }), 'v64');
	assert.equal(m.VIBEDOS_ENGINE_LABELS.v64, 'v64 (x86-64 WASM)');
	const vm = m.vibeBoxStore.listVms?.()[0] ?? { id: 'v64-x', name: 'Tiny 11', osFamily: 'win11', memoryMb: 2048, vibeDosEngine: 'v64' };
	assert.equal(createVmSession({ ...vm, vibeDosEngine: 'v64' }).getActiveEngine(), 'v64');
});
