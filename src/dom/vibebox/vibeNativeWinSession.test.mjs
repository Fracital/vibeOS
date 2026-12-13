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

globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}), addEventListener: () => {}, removeEventListener: () => {} };

const {
	VibeNativeWinSession,
	isNativeWinPreset,
	nativeWinEditionIdForVm,
} = await import('./vibeNativeWinSession.ts');
const { vbVmIconUrl, vbWindowsRealIconUrl } = await import('./model.ts');
const { join } = await import('node:path');

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public');

test('nativeWinEditionIdForVm maps all 14 Windows editions accurately', () => {
	const cases = [
		[{ presetKey: 'vibedos-win101', osFamily: 'win101', name: 'Windows 1.01' }, 0],
		[{ presetKey: 'vibedos-win203', osFamily: 'win203', name: 'Windows 2.03' }, 0],
		[{ presetKey: 'vibedos-win30', osFamily: 'win30', name: 'Windows 3.0' }, 0],
		[{ presetKey: 'vibedos-win31', osFamily: 'win31', name: 'Windows 3.1' }, 0],
		[{ presetKey: 'vibedos-win95', osFamily: 'win95', name: 'Windows 95' }, 1],
		[{ presetKey: 'vibedos-win98', osFamily: 'win98', name: 'Windows 98' }, 2],
		[{ presetKey: 'vibedos-winme', osFamily: 'winme', name: 'Windows ME' }, 3],
		[{ presetKey: 'vibedos-winnt4', osFamily: 'winnt4', name: 'Windows NT 4.0' }, 4],
		[{ presetKey: 'vibedos-win2k', osFamily: 'win2k', name: 'Windows 2000' }, 5],
		[{ presetKey: 'vibedos-winxp', osFamily: 'winxp', name: 'Windows XP' }, 6],
		[{ presetKey: 'vibedos-vista', osFamily: 'winvista', name: 'Windows Vista' }, 7],
		[{ presetKey: 'vibedos-tiny7', osFamily: 'win7', name: 'Windows 7 (Tiny7)' }, 8],
		[{ presetKey: 'vibedos-tiny81', osFamily: 'win81', name: 'Windows 8.1 (Tiny8.1)' }, 10],
		[{ presetKey: 'vibedos-tiny10', osFamily: 'win10', name: 'Windows 10 (Tiny10)' }, 11],
		[{ presetKey: 'vibedos-tiny11', osFamily: 'win11', name: 'Windows 11 (Tiny11)' }, 12],
	];

	for (const [vm, expected] of cases) {
		assert.equal(nativeWinEditionIdForVm(vm), expected, `edition mismatch for ${vm.presetKey}`);
		assert.equal(isNativeWinPreset(vm), true, `isNativeWinPreset failed for ${vm.presetKey}`);
	}

	assert.equal(
		isNativeWinPreset({ presetKey: 'vibedos-msdos', osFamily: 'dos', name: 'MS-DOS 6.22' }),
		false,
	);
	assert.equal(
		isNativeWinPreset({ presetKey: 'vibedos-linux', osFamily: 'linux', name: 'Alpine Linux' }),
		false,
	);
});

test('VibeNativeWinSession parity methods execute cleanly without throwing', async () => {
	const session = new VibeNativeWinSession({
		id: 'test-native-win10',
		name: 'Windows 10',
		presetKey: 'vibedos-tiny10',
		osFamily: 'win10',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: true,
	});

	assert.equal(session.getActiveEngine(), 'native');
	session.requestDisplayResize(1280, 720);
	assert.deepEqual(session.getNativeDisplaySize(), { width: 1280, height: 720, isGraphical: true });

	session.setPaused(true);
	session.setPaused(false);
	session.reset();
	await session.sendCtrlAltDel();
	await session.sendKeys([0x1c, 0x9c]);
	await session.sendKeys('ver\r');

	const stats = session.getStats();
	assert.equal(stats.engine, 'vibedos');
	assert.equal(stats.memoryMb, 512);
	assert.equal(stats.cpuCount, 2);
	assert.equal(session.getHostFps(), 0);
});

test('all Windows desktop sessions resolve to real extracted PNG icons on disk under /icons/windows-real/', () => {
	const editions = [
		{ id: 'vibedos-win31', presetKey: 'vibedos-win31', osFamily: 'win31', name: 'Windows 3.1' },
		{ id: 'vibedos-win95', presetKey: 'vibedos-win95', osFamily: 'win95', name: 'Windows 95' },
		{ id: 'vibedos-win98', presetKey: 'vibedos-win98', osFamily: 'win98', name: 'Windows 98' },
		{ id: 'vibedos-winme', presetKey: 'vibedos-winme', osFamily: 'win98', name: 'Windows ME' },
		{ id: 'vibedos-winnt4', presetKey: 'vibedos-winnt4', osFamily: 'win2k', name: 'Windows NT 4.0' },
		{ id: 'vibedos-win2k', presetKey: 'vibedos-win2k', osFamily: 'win2k', name: 'Windows 2000' },
		{ id: 'vibedos-winxp', presetKey: 'vibedos-winxp', osFamily: 'win2k', name: 'Windows XP' },
		{ id: 'vibedos-tiny7', presetKey: 'vibedos-tiny7', osFamily: 'win7', name: 'Windows 7 (Tiny7)' },
		{ id: 'vibedos-tiny81', presetKey: 'vibedos-tiny81', osFamily: 'win81', name: 'Windows 8.1 (Tiny8.1)' },
		{ id: 'vibedos-tiny10', presetKey: 'vibedos-tiny10', osFamily: 'win10', name: 'Windows 10 (Tiny10)' },
		{ id: 'vibedos-tiny11', presetKey: 'vibedos-tiny11', osFamily: 'win11', name: 'Windows 11 (Tiny11)' },
	];

	for (const vm of editions) {
		for (const size of [16, 32]) {
			const url = vbVmIconUrl(vm, size);
			assert.equal(url, vbWindowsRealIconUrl(vm, size), `expected real icon for ${vm.id}`);
			assert.ok(url.startsWith('/icons/windows-real/'), `${vm.id} icon must be under /icons/windows-real/: ${url}`);
			assert.ok(url.endsWith('.png'), `${vm.id} icon must be PNG, not SVG: ${url}`);
			const diskPath = join(publicDir, url);
			assert.equal(existsSync(diskPath), true, `missing real icon on disk for ${vm.id} (${size}px): ${diskPath}`);
		}
	}
});

test('VibeNativeWinSession.requestGuestResize resizes wasm, canvas, repaints, and notifies onScreenSize immediately', () => {
	const session = new VibeNativeWinSession({
		id: 'test-native-resize',
		name: 'Windows 10',
		presetKey: 'vibedos-tiny10',
		osFamily: 'win10',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: true,
	});

	let wasmW = 1024;
	let wasmH = 768;
	let resizeCalls = 0;
	let renderCalls = 0;
	let putImageCalls = 0;
	const screenEvents = [];
	const mem = new WebAssembly.Memory({ initial: 256 });
	const prevImageData = globalThis.ImageData;
	globalThis.ImageData = class FakeImageData {
		constructor(data, width, height) {
			this.data = data;
			this.width = width;
			this.height = height;
		}
	};

	try {
		const canvas = { width: 1024, height: 768 };
		const ctx = {
			putImageData: () => {
				putImageCalls++;
			},
		};
		session.wasm = {
			memory: mem,
			vibe_native_win_resize: (_h, w, h) => {
				resizeCalls++;
				wasmW = w;
				wasmH = h;
				return 0;
			},
			vibe_native_win_width: () => wasmW,
			vibe_native_win_height: () => wasmH,
			vibe_native_win_render: () => {
				renderCalls++;
				return 16;
			},
		};
		session.handle = 1;
		session.canvas = canvas;
		session.ctx = ctx;
		session.callbacks = {
			onScreenSize: (w, h, graphical) => {
				screenEvents.push({ w, h, graphical });
			},
		};

		session.requestGuestResize(1440, 900);
		assert.equal(resizeCalls, 1);
		assert.equal(renderCalls, 1);
		assert.equal(putImageCalls, 1);
		assert.equal(canvas.width, 1440);
		assert.equal(canvas.height, 900);
		assert.deepEqual(session.getNativeDisplaySize(), { width: 1440, height: 900, isGraphical: true });
		assert.deepEqual(screenEvents, [{ w: 1440, h: 900, graphical: true }]);
	} finally {
		globalThis.ImageData = prevImageData;
	}
});
