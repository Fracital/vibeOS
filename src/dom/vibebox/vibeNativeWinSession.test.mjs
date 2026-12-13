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
	cursorEraSetForVm,
	isNativeWinPreset,
	mapNativeCursorName,
	nativeWinEditionIdForVm,
	wallpaperUrlForEdition,
} = await import('./vibeNativeWinSession.ts');
const { vbOsIconFile } = await import('./model.ts');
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

test('all Windows desktop sessions resolve to authentic VirtualBox OS icons on disk under /vibebox-icons/', () => {
	const editions = [
		{ id: 'vibedos-win31', presetKey: 'vibedos-win31', osFamily: 'win31', expected: 'os_win31.png' },
		{ id: 'vibedos-win95', presetKey: 'vibedos-win95', osFamily: 'win95', expected: 'os_win95.png' },
		{ id: 'vibedos-win98', presetKey: 'vibedos-win98', osFamily: 'win98', expected: 'os_win98.png' },
		{ id: 'vibedos-winme', presetKey: 'vibedos-winme', osFamily: 'win98', expected: 'os_winme.png' },
		{ id: 'vibedos-winnt4', presetKey: 'vibedos-winnt4', osFamily: 'win2k', expected: 'os_winnt4.png' },
		{ id: 'vibedos-win2k', presetKey: 'vibedos-win2k', osFamily: 'win2k', expected: 'os_win2k.png' },
		{ id: 'vibedos-winxp', presetKey: 'vibedos-winxp', osFamily: 'win2k', expected: 'os_winxp.png' },
		{ id: 'vibedos-tiny7', presetKey: 'vibedos-tiny7', osFamily: 'win7', expected: 'os_win7.png' },
		{ id: 'vibedos-tiny81', presetKey: 'vibedos-tiny81', osFamily: 'win81', expected: 'os_win81.png' },
		{ id: 'vibedos-tiny10', presetKey: 'vibedos-tiny10', osFamily: 'win10', expected: 'os_win10.png' },
		{ id: 'vibedos-tiny11', presetKey: 'vibedos-tiny11', osFamily: 'win11', expected: 'os_win11.png' },
	];

	for (const vm of editions) {
		const file = vbOsIconFile(vm.osFamily, vm.id);
		assert.equal(file, vm.expected, `expected VirtualBox OS icon ${vm.expected} for ${vm.id}`);
		const diskPath = join(publicDir, 'vibebox-icons', file);
		assert.equal(existsSync(diskPath), true, `missing VirtualBox OS icon on disk for ${vm.id}: ${diskPath}`);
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

test('cursorEraSetForVm, mapNativeCursorName, and wallpaperUrlForEdition cover all Windows eras with files on disk', () => {
	const eraCases = [
		[{ presetKey: 'vibedos-win31', osFamily: 'win31', name: 'Windows 3.1' }, 'nt4', null],
		[{ presetKey: 'vibedos-win95', osFamily: 'win95', name: 'Windows 95' }, 'nt4', null],
		[{ presetKey: 'vibedos-win98', osFamily: 'win98', name: 'Windows 98' }, 'nt4', null],
		[{ presetKey: 'vibedos-winme', osFamily: 'winme', name: 'Windows ME' }, 'nt4', null],
		[{ presetKey: 'vibedos-winnt4', osFamily: 'winnt4', name: 'Windows NT 4.0' }, 'nt4', null],
		[{ presetKey: 'vibedos-win2k', osFamily: 'win2k', name: 'Windows 2000' }, 'win2k', null],
		[{ presetKey: 'vibedos-winxp', osFamily: 'winxp', name: 'Windows XP' }, 'xp', '/icons/windows-real/wallpapers/winxp-bliss.jpg'],
		[{ presetKey: 'vibedos-vista', osFamily: 'winvista', name: 'Windows Vista' }, 'win7', '/icons/windows-real/wallpapers/win7-img0.jpg'],
		[{ presetKey: 'vibedos-tiny7', osFamily: 'win7', name: 'Windows 7' }, 'win7', '/icons/windows-real/wallpapers/win7-img0.jpg'],
		[{ presetKey: 'vibedos-tiny81', osFamily: 'win81', name: 'Windows 8.1' }, 'win81', '/icons/windows-real/wallpapers/win81-img0.jpg'],
		[{ presetKey: 'vibedos-tiny10', osFamily: 'win10', name: 'Windows 10' }, 'win10', '/icons/windows-real/wallpapers/win10-img0.jpg'],
		[{ presetKey: 'vibedos-tiny11', osFamily: 'win11', name: 'Windows 11' }, 'win11', '/icons/windows-real/wallpapers/win11-img0.jpg'],
	];

	for (const [vm, expectedEra, expectedWall] of eraCases) {
		assert.equal(cursorEraSetForVm(vm), expectedEra);
		const jsonPath = join(publicDir, 'vibedos-boot', `cursors-${expectedEra}`, 'cursors.json');
		assert.equal(existsSync(jsonPath), true, `missing cursors.json for ${expectedEra}`);
		const ed = nativeWinEditionIdForVm(vm);
		const wall = wallpaperUrlForEdition(ed);
		assert.equal(wall, expectedWall);
		if (wall) {
			assert.equal(existsSync(join(publicDir, wall.slice(1))), true, `missing wallpaper on disk: ${wall}`);
		}
	}

	assert.equal(mapNativeCursorName('default'), 'arrow');
	assert.equal(mapNativeCursorName('text'), 'ibeam');
	assert.equal(mapNativeCursorName('pointer'), 'hand');
	assert.equal(mapNativeCursorName('ew-resize'), 'sizewe');
	assert.equal(mapNativeCursorName('ns-resize'), 'sizens');
	assert.equal(mapNativeCursorName('nwse-resize'), 'sizenwse');
	assert.equal(mapNativeCursorName('nesw-resize'), 'sizenesw');
	assert.equal(mapNativeCursorName('move'), 'sizeall');
	assert.equal(mapNativeCursorName('wait'), 'wait');
	assert.equal(mapNativeCursorName('progress'), 'appstarting');
	assert.equal(mapNativeCursorName('not-allowed'), 'no');
	assert.equal(mapNativeCursorName('crosshair'), 'cross');
	assert.equal(mapNativeCursorName('help'), 'help');
	assert.equal(mapNativeCursorName('ibeam'), 'ibeam');
});
