import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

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

globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
globalThis.window ??= globalThis;
globalThis.document ??= {
	createElement: () => ({ style: {}, appendChild: () => {}, removeChild: () => {} }),
	addEventListener: () => {},
	removeEventListener: () => {},
	pointerLockElement: null,
};

const {
	V86Session,
	V86HleBridge,
	V86VextBlockBuffer,
	V86_WASM_URL,
	V86_BIOS_URL,
	V86_VGA_BIOS_URL,
	V86_MAX_MEMORY_MB,
	buildV86Config,
	computeV86BootOrder,
	is64BitOnlyV86Preset,
	isVextDiskUrl,
	resolveV86RelayUrl,
} = await import('./v86Session.ts');
const { createVmSession } = await import('./runtime.ts');

function makeTestVm(overrides = {}) {
	return {
		id: 'test-v86-winxp',
		name: 'Windows XP (v86)',
		group: 'Windows',
		osFamily: 'winxp',
		osLabel: 'Windows XP',
		description: 'Test VM',
		engine: 'vibedos',
		memoryMb: 256,
		vgaMemoryMb: 16,
		bootOrder: ['hda', 'cdrom', 'fda'],
		acpi: true,
		fastBoot: false,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winxp.img',
				url: 'https://i.copy.sh/winxp.img',
				async: true,
				size: 512 * 1024 * 1024,
				fixedChunkSize: 65536,
				useParts: true,
			},
			cdrom: {
				kind: 'cdrom',
				source: 'preset',
				label: 'tools.iso',
				image: '/images/tools.iso',
			},
		},
		adapters: [
			{
				index: 0,
				enabled: true,
				attachment: 'nat',
				networkName: 'default',
				type: 'ne2k_pci',
				mac: '52:54:00:12:34:56',
				cableConnected: true,
				relayUrl: '',
				portForwarding: [],
			},
		],
		serialPorts: [],
		usbEnabled: false,
		sharedFolders: [],
		showMenubar: true,
		showStatusbar: true,
		hostKey: 'ControlRight',
		presetKey: 'vibedos-winxp',
		stateImageUrl: '/states/winxp.vds',
		...overrides,
	};
}

function createMockV86() {
	const wasmMemory = new WebAssembly.Memory({ initial: 2, maximum: 2 });
	const mem8 = new Uint8Array(wasmMemory.buffer);
	const listeners = new Map();
	const scancodes = [];
	const texts = [];
	const serialOut = [];
	let savedBuf = new Uint8Array([0x56, 0x38, 0x36, 0x53, 0x01, 0x02]).buffer;
	let restoredBuf = null;
	let running = true;
	let destroyed = false;

	const emit = (ev, ...args) => {
		for (const fn of listeners.get(ev) ?? []) fn(...args);
	};

	const instance = {
		v86: {
			cpu: {
				wasm_memory: wasmMemory,
				mem8,
				memory_size: wasmMemory.buffer.byteLength,
				instruction_counter: 4242,
			},
		},
		add_listener(ev, fn) {
			if (!listeners.has(ev)) listeners.set(ev, new Set());
			listeners.get(ev).add(fn);
		},
		remove_listener(ev, fn) {
			listeners.get(ev)?.delete(fn);
		},
		run() {
			running = true;
		},
		async stop() {
			running = false;
		},
		restart() {
			running = true;
		},
		async destroy() {
			running = false;
			destroyed = true;
		},
		is_running() {
			return running;
		},
		async save_state() {
			return savedBuf;
		},
		async restore_state(buf) {
			restoredBuf = buf;
		},
		keyboard_send_scancodes(codes) {
			scancodes.push(...codes);
		},
		keyboard_send_text(text) {
			texts.push(text);
		},
		keyboard_set_status() {},
		mouse_set_status() {},
		lock_mouse() {},
		serial0_send(data) {
			serialOut.push(data);
		},
		get_instruction_counter() {
			return 4242;
		},
		__emit: emit,
		__state: () => ({ running, destroyed, scancodes, texts, serialOut, restoredBuf, wasmMemory, mem8 }),
	};
	return instance;
}

test('buildV86Config maps Wisp relay, disks, boot order, BIOS/WASM URLs, and state images', () => {
	const vm = makeTestVm();
	const cfg = buildV86Config(vm);

	assert.equal(cfg.wasm_path, V86_WASM_URL);
	assert.equal(cfg.bios.url, V86_BIOS_URL);
	assert.equal(cfg.vga_bios.url, V86_VGA_BIOS_URL);
	assert.equal(cfg.memory_size, 256 * 1024 * 1024);
	assert.equal(cfg.vga_memory_size, 16 * 1024 * 1024);
	assert.equal(cfg.boot_order, 0x132);
	assert.equal(cfg.network_relay_url, 'wss://wisp.baby/');
	assert.equal(cfg.hda?.url, 'https://i.copy.sh/winxp.img');
	assert.equal(cfg.hda?.async, true);
	assert.equal(cfg.hda?.use_parts, true);
	assert.equal(cfg.hda?.fixed_chunk_size, 65536);
	assert.equal(cfg.cdrom?.url, '/images/tools.iso');
	// Must ignore vibeDOS .vds snapshots for v86 initial_state.
	assert.equal(cfg.initial_state, undefined);

	// Accepts v86 .bin.zst state URL and explicit ArrayBuffer initial_state.
	const v86StateVm = makeTestVm({ stateImageUrl: '/states/winxp-v86.bin.zst' });
	assert.deepEqual(buildV86Config(v86StateVm).initial_state, { url: '/states/winxp-v86.bin.zst' });

	const rawBuf = new Uint8Array([1, 2, 3, 4]).buffer;
	assert.deepEqual(buildV86Config(vm, { initialState: rawBuf }).initial_state, { buffer: rawBuf });

	// Disconnected cable disables network_relay_url.
	const offlineVm = makeTestVm({
		adapters: [{ ...vm.adapters[0], cableConnected: false }],
	});
	assert.equal(resolveV86RelayUrl(offlineVm), undefined);
	assert.equal(buildV86Config(offlineVm).network_relay_url, undefined);

	// Custom Wisp relay is preserved.
	const customNetVm = makeTestVm({
		adapters: [{ ...vm.adapters[0], relayUrl: 'wss://holywisp.fracit.al/' }],
	});
	assert.equal(resolveV86RelayUrl(customNetVm), 'wss://holywisp.fracit.al/');

	assert.equal(computeV86BootOrder(['fda', 'hda', 'cdrom']), 0x213);
});

test('V86HleBridge attaches to v86 WASM linear memory and handles guest RAM, cursor, clipboard, and Wisp net telemetry', () => {
	const mock = createMockV86();
	const bridge = new V86HleBridge();
	assert.equal(bridge.attach(mock), true);
	assert.equal(bridge.isAttached(), true);
	assert.equal(bridge.getWasmMemory(), mock.v86.cpu.wasm_memory);

	// Direct WASM linear memory read/write/copy/fill
	const payload = new Uint8Array([0xDE, 0xAD, 0xBE, 0xEF]);
	assert.equal(bridge.writeGuestBytes(0x1000, payload), true);
	assert.deepEqual(Array.from(bridge.readGuestBytes(0x1000, 4)), [0xDE, 0xAD, 0xBE, 0xEF]);
	assert.equal(bridge.copyGuestMemory(0x1100, 0x1000, 4), true);
	assert.deepEqual(Array.from(bridge.readGuestBytes(0x1100, 4)), [0xDE, 0xAD, 0xBE, 0xEF]);
	assert.equal(bridge.fillGuestMemory(0x1200, 0x5A, 4), true);
	assert.deepEqual(Array.from(bridge.readGuestBytes(0x1200, 4)), [0x5A, 0x5A, 0x5A, 0x5A]);

	// Cursor + clipboard + Wisp network telemetry hooks
	mock.__emit('mouse-enable', true);
	bridge.updateCursorPosition(320, 240, true);
	assert.deepEqual(bridge.getCursorState(), { x: 320, y: 240, visible: true, mouseIntegration: true });

	bridge.syncHostClipboard('hello vibeOS');
	assert.equal(bridge.getLastClipboardText(), 'hello vibeOS');

	mock.__emit('net0-send', new Uint8Array(64));
	mock.__emit('eth-receive-end', [128]);
	assert.deepEqual(bridge.getNetworkStats(), {
		txPackets: 1,
		rxPackets: 1,
		txBytes: 64,
		rxBytes: 128,
	});

	bridge.detach();
	assert.equal(bridge.isAttached(), false);
});

test('V86Session wires start, saveState/restoreState, input, resize, and createVmSession(..., "v86")', async () => {
	const vm = makeTestVm();
	const createdViaExplicit = createVmSession(vm, false, 'v86');
	assert.ok(createdViaExplicit instanceof V86Session, 'createVmSession(vm, false, "v86") must return V86Session');

	const vmWithV86Setting = makeTestVm({ vibeDosEngine: 'v86' });
	const createdViaConfig = createVmSession(vmWithV86Setting, false);
	assert.ok(createdViaConfig instanceof V86Session, 'vm.vibeDosEngine = "v86" must return V86Session');

	const mock = createMockV86();
	let capturedOpts = null;
	const session = new V86Session(vm, {
		createV86: (opts) => {
			capturedOpts = opts;
			return mock;
		},
	});

	let readyFired = false;
	let screenSize = null;
	let serialByte = null;
	await session.start({}, {
		onReady: () => { readyFired = true; },
		onScreenSize: (w, h, g) => { screenSize = { w, h, g }; },
		onSerialChar: (_port, b) => { serialByte = b; },
	});

	assert.equal(capturedOpts?.network_relay_url, 'wss://wisp.baby/');
	assert.equal(session.isRunning(), true);
	assert.equal(session.getHleBridge().isAttached(), true);

	mock.__emit('emulator-ready');
	mock.__emit('screen-set-size-graphical', [1024, 768]);
	mock.__emit('serial0-output-byte', 0x41);
	assert.equal(readyFired, true);
	assert.deepEqual(screenSize, { w: 1024, h: 768, g: true });
	assert.equal(serialByte, 0x41);
	assert.deepEqual(session.getNativeDisplaySize(), { width: 1024, height: 768, isGraphical: true });

	// Snapshot save & restore
	const snap = await session.saveState();
	assert.equal(snap.byteLength, 6);
	await session.restoreState(snap);
	assert.equal(mock.__state().restoredBuf, snap);

	// Input forwarding
	await session.sendScancodes([0x1E, 0x9E]);
	await session.sendText('dir\n');
	await session.sendCtrlAltDel();
	session.sendSerial('hello');
	assert.deepEqual(mock.__state().texts, ['dir\n']);
	assert.deepEqual(mock.__state().serialOut, ['hello']);
	assert.ok(mock.__state().scancodes.includes(0x1E));
	assert.ok(mock.__state().scancodes.includes(0x53));

	await session.pause();
	assert.equal(session.isPaused(), true);
	session.resume();
	assert.equal(session.isPaused(), false);
	assert.equal(session.getInstructionCounter(), 4242);

	await session.destroy();
	assert.equal(mock.__state().destroyed, true);
	assert.equal(session.isRunning(), false);
});

test('v86Session clamps memory <= 512MB, wraps .vext.br in V86VextBlockBuffer, fails fast on 64-bit presets, and surfaces download-error', async () => {
	// 1. Memory clamp for wasm32 safety
	const bigRamVm = makeTestVm({ memoryMb: 2048 });
	assert.equal(buildV86Config(bigRamVm).memory_size, V86_MAX_MEMORY_MB * 1024 * 1024);

	// 2. .vext.br disk wraps in V86VextBlockBuffer with v86 load/get/set contract
	assert.equal(isVextDiskUrl('https://pages.eli.gift/vibedos/disks/winxp.vext.br'), true);
	assert.equal(isVextDiskUrl('https://i.copy.sh/winxp.img'), false);
	const vextVm = makeTestVm({
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'winxp.vext.br',
				url: 'https://pages.eli.gift/vibedos/disks/winxp.vext.br',
				size: 1024 * 1024 * 1024,
			},
		},
	});
	const vextCfg = buildV86Config(vextVm);
	assert.ok(vextCfg.hda instanceof V86VextBlockBuffer);
	assert.equal(typeof vextCfg.hda.load, 'function');
	assert.equal(typeof vextCfg.hda.get, 'function');
	assert.equal(typeof vextCfg.hda.set, 'function');

	// 3. 64-bit presets fail fast instead of hanging
	const win11Vm = makeTestVm({ id: 'vibedos-tiny11', name: 'Tiny 11', osFamily: 'win11', presetKey: 'vibedos-tiny11' });
	assert.equal(is64BitOnlyV86Preset(win11Vm), true);
	assert.equal(is64BitOnlyV86Preset(makeTestVm()), false);
	const x64Session = new V86Session(win11Vm);
	let x64Err = '';
	await assert.rejects(
		() => x64Session.start({}, { onError: (m) => { x64Err = m; } }),
		/32-bit x86/i,
	);
	assert.match(x64Err, /32-bit x86/i);

	// 4. download-progress & download-error surface cleanly
	const mock = createMockV86();
	const s = new V86Session(makeTestVm(), { createV86: () => mock });
	const progressLabels = [];
	let dlErr = '';
	await s.start({}, {
		onProgress: (label) => progressLabels.push(label),
		onError: (m) => { dlErr = m; },
	});
	mock.__emit('download-progress', { file_name: '/scripts/v86/v86.wasm', loaded: 50, total: 100 });
	mock.__emit('download-error', { file_name: 'winxp.img', request: { status: 404 } });
	assert.ok(progressLabels.some((l) => l.includes('v86.wasm')));
	assert.match(dlErr, /404/);
	await s.destroy();
});

test('v64 backend: Long Mode config, extended memory, 64-bit presets allowed, falls back when not vendored', async () => {
	const { buildV86Config: build, createV64Session, V64_MISSING_MESSAGE } = await import('./v86Session.ts');
	const vm = makeTestVm({ id: 'vibedos-tiny11', name: 'Tiny 11', osFamily: 'win11', presetKey: 'vibedos-tiny11', memoryMb: 6144 });
	const cfg = build(vm, { backend: 'v64' });
	assert.equal(cfg.long_mode, true);
	assert.match(cfg.wasm_path, /scripts\/v64\/v64\.wasm$/);
	assert.equal(cfg.memory_size, 3072 * 1024 * 1024);
	assert.equal(cfg.extended_memory_size, 3072 * 1024 * 1024);
	assert.equal(build(makeTestVm(), { backend: 'v86' }).long_mode, undefined);

	// vendored: boots v64 with injected constructor, no fallback, 64-bit preset accepted
	const mock = createMockV86();
	const ok = createV64Session(vm, { createV86: () => mock });
	await ok.start({}, {});
	assert.equal(ok.getActiveEngine(), 'v64');
	await ok.destroy();

	// not vendored + fallback: delegates to the fallback session
	let fbStarted = 0;
	const fallback = { start: async () => { fbStarted++; }, getActiveEngine: () => 'ts' };
	const fb = createV64Session(vm, { probeAsset: async () => false, createFallback: () => fallback });
	await fb.start({}, {});
	assert.equal(fbStarted, 1);
	assert.equal(fb.getActiveEngine(), 'ts');

	// not vendored, no fallback: actionable error
	let err = '';
	const bare = createV64Session(vm, { probeAsset: async () => false });
	await assert.rejects(() => bare.start({}, { onError: (m) => { err = m; } }), /not vendored/);
	assert.equal(err, V64_MISSING_MESSAGE);
});

test('v86 worker protocol: serializes options, maps keys and text to scancodes', async () => {
	const p = await import('./v86WorkerProtocol.ts');
	const { V86VextBlockBuffer: Vext } = await import('./v86Session.ts');
	const opts = {
		wasm_path: '/scripts/v86/v86.wasm',
		bios: { url: '/b.bin' },
		screen_container: { nodeType: 1 },
		hda: new Vext('/d/winxp.vext.br', 1024),
		cdrom: { url: '/c.iso', async: true },
		initial_state: { buffer: new ArrayBuffer(8) },
		network_relay_url: 'wss://relay.example/wisp/',
	};
	const { options, transfer } = p.serializeV86Options(opts, 'https://host.example/app/');
	assert.equal('screen_container' in options, false);
	assert.equal(options.wasm_path, 'https://host.example/scripts/v86/v86.wasm');
	assert.deepEqual(options.hda, { __vext: true, url: 'https://host.example/d/winxp.vext.br', size: 1024 });
	assert.equal(options.cdrom.url, 'https://host.example/c.iso');
	assert.equal(options.network_relay_url, 'wss://relay.example/wisp/');
	assert.equal(options.disable_keyboard, true);
	assert.equal(options.disable_mouse, true);
	assert.deepEqual(transfer, []);
	structuredClone(options);

	assert.deepEqual(p.scancodesForKey('KeyA', true), [0x1e]);
	assert.deepEqual(p.scancodesForKey('KeyA', false), [0x9e]);
	assert.deepEqual(p.scancodesForKey('ArrowUp', true), [0xe0, 0x48]);
	assert.deepEqual(p.scancodesForKey('Delete', false), [0xe0, 0xd3]);
	assert.equal(p.scancodesForKey('Nope', true), null);
	assert.deepEqual(p.scancodesForText('a'), [0x1e, 0x9e]);
	assert.deepEqual(p.scancodesForText('A'), [0x2a, 0x1e, 0x9e, 0xaa]);
	assert.deepEqual(p.scancodesForText('!'), [0x2a, 0x02, 0x82, 0xaa]);
});

test('V86Session uses the worker emulator when available and falls back to the main thread when it fails', async () => {
	const { V86Session: S } = await import('./v86Session.ts');
	const prevDoc = globalThis.document;
	const mkEl = () => ({ style: {}, appendChild() {}, set innerHTML(_v) {}, focus() {} });
	globalThis.document = { head: mkEl(), createElement: () => mkEl(), addEventListener() {}, removeEventListener() {}, pointerLockElement: null };
	try {
		const mock = createMockV86();
		let started = 0;
		const ok = new S(makeTestVm(), {
			createWorkerEmulator: () => Object.assign(mock, { start: async () => { started++; } }),
		});
		const host = mkEl();
		await ok.start(host, {});
		assert.equal(started, 1);
		assert.equal(ok.isRunningInWorker(), true);
		await ok.destroy();

		// worker init failure: no createV86 and no real libv86 means the main-thread path also fails,
		// so inject createV86 through a second session that proves the worker path is skipped
		const fb = new S(makeTestVm(), { createV86: () => createMockV86(), createWorkerEmulator: () => { throw new Error('no worker'); } });
		await fb.start(host, {});
		assert.equal(fb.isRunningInWorker(), false);
		await fb.destroy();

		const bad = new S(makeTestVm(), { useWorker: true, createWorkerEmulator: () => ({ start: async () => { throw new Error('init failed'); } }) });
		await assert.rejects(() => bad.start(host, {}));
		assert.equal(bad.isRunningInWorker(), false);
	} finally {
		globalThis.document = prevDoc;
	}
});
