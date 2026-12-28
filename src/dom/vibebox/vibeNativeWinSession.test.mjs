import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
globalThis.document ??= {
	createElement: () => ({
		className: '',
		style: { setProperty: () => {}, removeProperty: () => {} },
		addEventListener: () => {},
		removeEventListener: () => {},
		appendChild: () => {},
		remove: () => {},
	}),
	addEventListener: () => {},
	removeEventListener: () => {},
};

const {
	MSSTYLES_PART_PUSH_BUTTON,
	MSSTYLES_PART_PUSH_BUTTON_HOVER,
	MSSTYLES_PART_PUSH_BUTTON_PRESSED,
	MSSTYLES_PART_PUSHBUTTON_NORMAL,
	MSSTYLES_PART_START_BUTTON_HOT,
	MSSTYLES_PART_START_BUTTON_NORMAL,
	MSSTYLES_PART_START_BUTTON_PRESSED,
	MSSTYLES_PART_TASKBAND_ITEM,
	MSSTYLES_PART_TASKBAR_STRIP,
	MSSTYLES_PART_WINDOW_CAPTION,
	OpfsNativeWinSnapshotStorage,
	VibeNativeWinSession,
	cursorEraSetForVm,
	filterClearType3xRowToRgba,
	fontSmoothingModeForEdition,
	iconSpecsForEdition,
	isNativeWinPreset,
	mapNativeCursorName,
	msstylesPartSpecsForEdition,
	nativeWinEditionIdForVm,
	thresholdAliased1BitAtlasRgba,
	wallpaperUrlForEdition,
} = await import('./vibeNativeWinSession.ts');
const { VibeRustSession } = await import('./vibeRustEngine.ts');
const { vbOsIconFile } = await import('./model.ts');
const { join } = await import('node:path');

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public');

test('nativeWinEditionIdForVm maps all Windows editions and sub-editions accurately', () => {
	const cases = [
		[{ presetKey: 'vibedos-win101', osFamily: 'win31', name: 'Windows 1.01' }, 13, 'win31'],
		[{ presetKey: 'vibedos-win203', osFamily: 'win31', name: 'Windows 2.03' }, 14, 'win31'],
		[{ presetKey: 'vibedos-win30', osFamily: 'win31', name: 'Windows 3.0' }, 15, 'win31'],
		[{ presetKey: 'vibedos-win31', osFamily: 'win31', name: 'Windows 3.1' }, 0, 'win31'],
		[{ presetKey: 'vibedos-win95', osFamily: 'win95', name: 'Windows 95' }, 1, 'win9x'],
		[{ presetKey: 'vibedos-win98', osFamily: 'win98', name: 'Windows 98' }, 2, 'win9x'],
		[{ presetKey: 'vibedos-winme', osFamily: 'win98', name: 'Windows ME' }, 3, 'win9x'],
		[{ presetKey: 'vibedos-winnt31', osFamily: 'win2k', name: 'Windows NT 3.1' }, 4, 'nt4'],
		[{ presetKey: 'vibedos-winnt35', osFamily: 'win2k', name: 'Windows NT 3.51' }, 4, 'nt4'],
		[{ presetKey: 'vibedos-winnt4', osFamily: 'win2k', name: 'Windows NT 4.0' }, 4, 'nt4'],
		[{ presetKey: 'vibedos-win2k', osFamily: 'win2k', name: 'Windows 2000' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-win2k-smp', osFamily: 'win2k', name: 'Windows 2000 (SMP)' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-winxp', osFamily: 'win2k', name: 'Windows XP' }, 6, 'xp'],
		[{ presetKey: 'vibedos-winxp-x64', osFamily: 'win2k', name: 'Windows XP x64' }, 6, 'xp'],
		[{ presetKey: 'vibedos-tinyvista', osFamily: 'win7', name: 'Windows Vista (TinyVista Rev02)' }, 7, 'win7'],
		[{ presetKey: 'vibedos-tiny7', osFamily: 'win7', name: 'Windows 7 (Tiny7)' }, 8, 'win7'],
		[{ presetKey: 'vibedos-tiny81', osFamily: 'win81', name: 'Windows 8.1 (Tiny8.1)' }, 10, 'win81'],
		[{ presetKey: 'vibedos-tiny10', osFamily: 'win10', name: 'Windows 10 (Tiny10)' }, 11, 'win10'],
		[{ presetKey: 'vibedos-tiny11', osFamily: 'win11', name: 'Windows 11 (Tiny11)' }, 12, 'win11'],
		[{ presetKey: 'vibedos-wince3', osFamily: 'win2k', name: 'Windows CE 3.0' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-wince420', osFamily: 'win2k', name: 'Windows CE 4.20' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-wince500', osFamily: 'win2k', name: 'Windows CE 5.00' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-wince600', osFamily: 'win2k', name: 'Windows CE 6.00' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-wince700', osFamily: 'win2k', name: 'Windows Embedded Compact 7' }, 5, 'win2k'],
		[{ presetKey: 'vibedos-wince800', osFamily: 'win2k', name: 'Windows Embedded Compact 2013' }, 5, 'win2k'],
	];

	for (const [vm, expected, expectedEra] of cases) {
		assert.equal(nativeWinEditionIdForVm(vm), expected, `edition mismatch for ${vm.presetKey}`);
		assert.equal(cursorEraSetForVm(vm), expectedEra, `cursor era mismatch for ${vm.presetKey}`);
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
		[{ presetKey: 'vibedos-win31', osFamily: 'win31', name: 'Windows 3.1' }, 'win31', null],
		[{ presetKey: 'vibedos-win95', osFamily: 'win95', name: 'Windows 95' }, 'win9x', null],
		[{ presetKey: 'vibedos-win98', osFamily: 'win98', name: 'Windows 98' }, 'win9x', null],
		[{ presetKey: 'vibedos-winme', osFamily: 'winme', name: 'Windows ME' }, 'win9x', null],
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

test('fontSmoothingModeForEdition and ClearType/Aliased1Bit atlas filters produce exact Windows per-era output', () => {
	for (let ed = 0; ed <= 5; ed++) {
		assert.equal(fontSmoothingModeForEdition(ed), 'aliased-1bit');
	}
	for (let ed = 6; ed <= 7; ed++) {
		assert.equal(fontSmoothingModeForEdition(ed), 'cleartype-gdi-rgb');
	}
	for (let ed = 8; ed <= 12; ed++) {
		assert.equal(fontSmoothingModeForEdition(ed), 'directwrite-cleartype');
	}
	for (let ed = 13; ed <= 15; ed++) {
		assert.equal(fontSmoothingModeForEdition(ed), 'aliased-1bit');
	}

	// Hard 1-bit bi-level threshold at alpha >= 118.
	const src = new Uint8Array([
		255, 255, 255, 0,
		255, 255, 255, 117,
		255, 255, 255, 118,
		255, 255, 255, 255,
	]);
	const aliased = thresholdAliased1BitAtlasRgba(src, 118);
	assert.deepEqual(Array.from(aliased), [
		0, 0, 0, 0,
		0, 0, 0, 0,
		255, 255, 255, 255,
		255, 255, 255, 255,
	]);

	// 3x horizontal oversampled impulse through Microsoft 5-tap FIR [28, 56, 85, 56, 28] / 253.
	const widthPx = 5;
	const src3x = new Uint8Array(widthPx * 3 * 4);
	// Light up a single subpixel (pixel 2, green subpixel = index 7).
	src3x[7 * 4 + 3] = 255;
	const filtered = filterClearType3xRowToRgba(src3x, widthPx, 1, widthPx);
	// Pixel 2 has (R=56, G=86, B=56, A=86).
	const p2 = Array.from(filtered.slice(2 * 4, 2 * 4 + 4));
	assert.equal(p2[0], 56);
	assert.equal(p2[1], 86);
	assert.equal(p2[2], 56);
	assert.equal(p2[3], Math.max(p2[0], p2[1], p2[2]));
	// Total RGB energy across all 5 pixels is conserved near 255.
	let energy = 0;
	for (let x = 0; x < widthPx; x++) {
		energy += filtered[x * 4] + filtered[x * 4 + 1] + filtered[x * 4 + 2];
	}
	assert.ok(energy >= 252 && energy <= 256, `expected conserved FIR energy near 255, got ${energy}`);
});

test('VibeNativeWinSession coalesces pointermove bursts via rAF, flushes before clicks, and cancels on stop/destroy', async () => {
	const prevRaf = globalThis.requestAnimationFrame;
	const prevCancelRaf = globalThis.cancelAnimationFrame;
	const prevImageData = globalThis.ImageData;
	const prevWinAdd = globalThis.window.addEventListener;
	const prevWinRemove = globalThis.window.removeEventListener;

	let nextRafId = 1;
	const rafQueue = new Map();
	const cancelledRafs = [];
	globalThis.requestAnimationFrame = (cb) => {
		const id = nextRafId++;
		rafQueue.set(id, cb);
		return id;
	};
	globalThis.cancelAnimationFrame = (id) => {
		cancelledRafs.push(id);
		rafQueue.delete(id);
	};
	globalThis.ImageData = class FakeImageData {
		constructor(data, width, height) {
			this.data = data;
			this.width = width;
			this.height = height;
		}
	};
	globalThis.window.addEventListener = () => {};
	globalThis.window.removeEventListener = () => {};

	try {
		const session = new VibeNativeWinSession({
			id: 'test-native-raf-coalesce',
			name: 'Windows 7',
			presetKey: 'vibedos-tiny7',
			osFamily: 'win7',
			memoryMb: 512,
			cpuCount: 2,
			audioEnabled: false,
		});

		const canvasListeners = new Map();
		let putImageCalls = 0;
		const canvas = {
			className: 'vibebox-canvas',
			hidden: false,
			width: 800,
			height: 600,
			style: { display: '', setProperty: () => {}, removeProperty: () => {} },
			getContext: () => ({
				putImageData: () => {
					putImageCalls++;
				},
			}),
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
			closest: () => null,
			addEventListener: (type, fn) => canvasListeners.set(type, fn),
			removeEventListener: (type) => canvasListeners.delete(type),
		};
		const container = {
			tabIndex: 0,
			focus: () => {},
			querySelector: (sel) => (sel === 'canvas.vibebox-canvas' ? canvas : null),
			appendChild: () => {},
			contains: () => true,
			closest: () => null,
		};

		const mem = new WebAssembly.Memory({ initial: 128 });
		const mouseCalls = [];
		session.wasm = {
			memory: mem,
			vibe_native_win_width: () => 800,
			vibe_native_win_height: () => 600,
			vibe_native_win_render: () => 16,
			vibe_native_win_mouse: (_h, x, y, buttons) => {
				mouseCalls.push({ x, y, buttons });
				// Flip a pixel inside the rendered framebuffer so paintFrame's dirty-rect diff uploads.
				new Uint8Array(mem.buffer)[16] = mouseCalls.length & 0xff;
				return 1;
			},
			vibe_native_win_destroy: () => {},
		};
		session.handle = 1;
		session.width = 800;
		session.height = 600;
		session.running = true;
		session.attachDisplay(container);

		const onMove = canvasListeners.get('pointermove');
		const onDown = canvasListeners.get('pointerdown');
		assert.equal(typeof onMove, 'function');
		assert.equal(typeof onDown, 'function');

		// Fire 5 rapid pointermove events within one frame: only 1 rAF should be queued and 0 WASM calls yet.
		for (let i = 1; i <= 5; i++) {
			onMove({ clientX: i * 50, clientY: i * 30, buttons: 0 });
		}
		assert.equal(rafQueue.size, 1);
		assert.equal(mouseCalls.length, 0);
		assert.equal(putImageCalls, 0);

		// Fire the rAF: WASM receives only the final coalesced coordinates and paints once.
		const [[firstId, firstCb]] = [...rafQueue.entries()];
		rafQueue.delete(firstId);
		firstCb(16.6);
		assert.deepEqual(mouseCalls, [{ x: 250, y: 150, buttons: 0 }]);
		assert.equal(putImageCalls, 1);

		// Queue another move, then immediately fire pointerdown before rAF runs.
		onMove({ clientX: 400, clientY: 300, buttons: 0 });
		assert.equal(rafQueue.size, 1);
		const pendingId = [...rafQueue.keys()][0];
		onDown({ type: 'pointerdown', clientX: 200, clientY: 150, button: 0, buttons: 1, pointerId: 1 });
		// Pending rAF was cancelled, pending move was flushed before the click, and paint ran once for the click.
		assert.ok(cancelledRafs.includes(pendingId));
		assert.equal(rafQueue.size, 0);
		assert.deepEqual(mouseCalls.slice(1), [
			{ x: 400, y: 300, buttons: 0 },
			{ x: 200, y: 150, buttons: 1 },
		]);
		assert.equal(putImageCalls, 2);

		// Queue a move and stop(): pending rAF must be cancelled cleanly.
		onMove({ clientX: 500, clientY: 300, buttons: 1 });
		assert.equal(rafQueue.size, 1);
		const stopPendingId = [...rafQueue.keys()][0];
		await session.stop();
		assert.ok(cancelledRafs.includes(stopPendingId));
		assert.equal(rafQueue.size, 0);
	} finally {
		globalThis.requestAnimationFrame = prevRaf;
		globalThis.cancelAnimationFrame = prevCancelRaf;
		globalThis.ImageData = prevImageData;
		globalThis.window.addEventListener = prevWinAdd;
		globalThis.window.removeEventListener = prevWinRemove;
	}
});

test('VibeNativeWinSession.hydrateGuestPersistence ignores stale wallpaper presets and setSystemAudioVolume bridges live volume', async () => {
	const session = new VibeNativeWinSession({
		id: 'test-native-wall-vol',
		name: 'Windows 7',
		presetKey: 'vibedos-tiny7',
		osFamily: 'win7',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: true,
	});

	// Live master volume bridge delegates to WinSystemAudio and clamps unit values.
	session.setSystemAudioVolume(0.42);
	assert.equal(session.getSystemAudioVolume(), 0.42);
	session.setSystemAudioVolume(2);
	assert.equal(session.getSystemAudioVolume(), 1);
	session.setSystemAudioVolume(-1);
	assert.equal(session.getSystemAudioVolume(), 0);

	// hydrateGuestPersistence must ignore stale/unscoped wallpaper presets or preset 0.
	const uploadCalls = [];
	session.uploadWallpaperForEdition = async (ed, preset) => {
		uploadCalls.push({ ed, preset });
		return true;
	};
	session.uploadWallpaperUrl = (url, ed) => {
		uploadCalls.push({ url, ed });
	};

	// Case 1: stale preset without matching wallpaperEditionId -> must NOT override default wallpaper.
	session.guestStorage = {
		loadPrefs: async () => ({ wallpaperPreset: 2, wallpaperUrl: '/icons/windows-real/wallpapers/winxp-bliss.jpg' }),
		loadFile: async () => null,
	};
	await session.hydrateGuestPersistence(8);
	assert.equal(uploadCalls.length, 0);

	// Case 2: preset saved for a different editionId (e.g. Vista=7 vs Win7=8) -> must NOT override.
	session.guestStorage = {
		loadPrefs: async () => ({ wallpaperPreset: 5, wallpaperEditionId: 7 }),
		loadFile: async () => null,
	};
	await session.hydrateGuestPersistence(8);
	assert.equal(uploadCalls.length, 0);

	// Case 3: explicit non-default preset saved for exact editionId=8 -> MUST apply.
	session.guestStorage = {
		loadPrefs: async () => ({ wallpaperPreset: 6, wallpaperEditionId: 8 }),
		loadFile: async () => null,
	};
	await session.hydrateGuestPersistence(8);
	assert.deepEqual(uploadCalls, [{ ed: 8, preset: 6 }]);
});

test('VibeNativeWinSession preserves middle-click bitmask (bit 4), prevents autoscroll/auxclick, and forwards Win+S/R/E/Tab/D/L/M/X/I/Z/V/./Arrows, Ctrl+Shift+Escape, Alt+Space/Tab/F4, F2, F5, Ctrl+H, and paste', async () => {
	const prevImageData = globalThis.ImageData;
	const prevElement = globalThis.Element;
	const prevHtmlElement = globalThis.HTMLElement;
	const prevWinAdd = globalThis.window.addEventListener;
	const prevWinRemove = globalThis.window.removeEventListener;
	const prevRaf = globalThis.requestAnimationFrame;
	const prevCancelRaf = globalThis.cancelAnimationFrame;

	const winListeners = new Map();
	globalThis.Element = class FakeElement {};
	globalThis.HTMLElement = class FakeHTMLElement {};
	globalThis.window.addEventListener = (type, fn) => winListeners.set(type, fn);
	globalThis.window.removeEventListener = (type) => winListeners.delete(type);
	globalThis.requestAnimationFrame = (cb) => {
		cb(16.6);
		return 1;
	};
	globalThis.cancelAnimationFrame = () => {};
	globalThis.ImageData = class FakeImageData {
		constructor(data, width, height) {
			this.data = data;
			this.width = width;
			this.height = height;
		}
	};

	try {
		const session = new VibeNativeWinSession({
			id: 'test-native-input-accel',
			name: 'Windows 11',
			presetKey: 'vibedos-tiny11',
			osFamily: 'win11',
			memoryMb: 512,
			cpuCount: 2,
			audioEnabled: false,
		});

		const canvasListeners = new Map();
		const canvas = {
			className: 'vibebox-canvas',
			hidden: false,
			width: 800,
			height: 600,
			style: { display: '', setProperty: () => {}, removeProperty: () => {} },
			getContext: () => ({ putImageData: () => {} }),
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
			closest: () => null,
			addEventListener: (type, fn) => canvasListeners.set(type, fn),
			removeEventListener: (type) => canvasListeners.delete(type),
		};
		const container = {
			tabIndex: 0,
			focus: () => {},
			querySelector: (sel) => (sel === 'canvas.vibebox-canvas' ? canvas : null),
			appendChild: () => {},
			contains: () => true,
			closest: () => null,
		};

		const mem = new WebAssembly.Memory({ initial: 128 });
		const mouseCalls = [];
		const keyCalls = [];
		session.wasm = {
			memory: mem,
			vibe_native_win_width: () => 800,
			vibe_native_win_height: () => 600,
			vibe_native_win_render: () => 16,
			vibe_native_win_mouse: (_h, x, y, buttons) => {
				mouseCalls.push({ x, y, buttons });
				// Flip a pixel inside the rendered framebuffer so paintFrame's dirty-rect diff uploads.
				new Uint8Array(mem.buffer)[16] = mouseCalls.length & 0xff;
				return 1;
			},
			vibe_native_win_key: (_h, scancode, pressed) => {
				keyCalls.push({ scancode, pressed });
				return 1;
			},
			vibe_native_win_destroy: () => {},
		};
		session.handle = 1;
		session.width = 800;
		session.height = 600;
		session.running = true;
		session.attachDisplay(container);

		const onDown = canvasListeners.get('pointerdown');
		const onMove = canvasListeners.get('pointermove');
		const onUp = canvasListeners.get('pointerup');
		const onAux = canvasListeners.get('auxclick');
		const onKeyDown = winListeners.get('keydown');
		const onKeyUp = winListeners.get('keyup');
		const onPaste = winListeners.get('paste');

		assert.equal(typeof onAux, 'function');
		assert.equal(typeof onKeyDown, 'function');
		assert.equal(typeof onKeyUp, 'function');
		assert.equal(typeof onPaste, 'function');

		// 1. Middle-click tab close: button=1 / buttons=4 must be preserved and preventDefault called.
		let downPrevented = false;
		onDown({
			type: 'pointerdown',
			clientX: 120,
			clientY: 42,
			button: 1,
			buttons: 4,
			pointerId: 7,
			preventDefault: () => {
				downPrevented = true;
			},
		});
		onMove({ clientX: 122, clientY: 42, buttons: 4 });
		let upPrevented = false;
		onUp({
			type: 'pointerup',
			clientX: 122,
			clientY: 42,
			button: 1,
			buttons: 0,
			pointerId: 7,
			preventDefault: () => {
				upPrevented = true;
			},
		});
		let auxPrevented = false;
		onAux({
			button: 1,
			preventDefault: () => {
				auxPrevented = true;
			},
		});
		assert.equal(downPrevented, true);
		assert.equal(upPrevented, true);
		assert.equal(auxPrevented, true);
		assert.deepEqual(mouseCalls, [
			{ x: 120, y: 42, buttons: 4 },
			{ x: 122, y: 42, buttons: 4 },
			{ x: 122, y: 42, buttons: 0 },
		]);

		const fireKey = (listener, overrides) => {
			let prevented = false;
			let stopped = false;
			listener({
				code: '',
				key: '',
				ctrlKey: false,
				shiftKey: false,
				altKey: false,
				metaKey: false,
				repeat: false,
				target: null,
				preventDefault: () => {
					prevented = true;
				},
				stopPropagation: () => {
					stopped = true;
				},
				...overrides,
			});
			return { prevented, stopped };
		};

		// 2. Win+S/R/E/Tab/D/L/M/X/I/Z/V/./Arrows forward clean LWin (0xE05B) + key make/break + LWin break and preventDefault.
		for (const [code, key, sc] of [
			['KeyS', 's', 0x1f],
			['KeyR', 'r', 0x13],
			['KeyE', 'e', 0x12],
			['Tab', 'Tab', 0x0f],
			['KeyD', 'd', 0x20],
			['KeyL', 'l', 0x26],
			['KeyM', 'm', 0x32],
			['KeyX', 'x', 0x2d],
			['KeyI', 'i', 0x17],
			['KeyZ', 'z', 0x2c],
			['KeyV', 'v', 0x2f],
			['Period', '.', 0x34],
			['ArrowLeft', 'ArrowLeft', 0xe04b],
			['ArrowRight', 'ArrowRight', 0xe04d],
			['ArrowUp', 'ArrowUp', 0xe048],
			['ArrowDown', 'ArrowDown', 0xe050],
		]) {
			keyCalls.length = 0;
			const d = fireKey(onKeyDown, { code, key, metaKey: true });
			assert.equal(d.prevented, true, `Win+${code} keydown must preventDefault`);
			assert.equal(d.stopped, true, `Win+${code} keydown must stopPropagation`);
			assert.deepEqual(keyCalls, [
				{ scancode: 0xe05b, pressed: 1 },
				{ scancode: sc, pressed: 1 },
				{ scancode: sc, pressed: 0 },
				{ scancode: 0xe05b, pressed: 0 },
			]);
			// Repeat must still preventDefault and stopPropagation without re-emitting.
			keyCalls.length = 0;
			const rep = fireKey(onKeyDown, { code, key, metaKey: true, repeat: true });
			assert.equal(rep.prevented, true);
			assert.equal(rep.stopped, true);
			assert.deepEqual(keyCalls, []);
			const u = fireKey(onKeyUp, { code, key, metaKey: true });
			assert.equal(u.prevented, true);
			assert.equal(u.stopped, true);
			assert.deepEqual(keyCalls, []);
		}

		// 2b. Win+Shift+S (Screen Snip) forwards LWin+LShift+S make/break with preventDefault, stopPropagation, and repeat/keyup suppression.
		keyCalls.length = 0;
		const snipDown = fireKey(onKeyDown, { code: 'KeyS', key: 'S', metaKey: true, shiftKey: true });
		assert.equal(snipDown.prevented, true);
		assert.equal(snipDown.stopped, true);
		assert.deepEqual(keyCalls, [
			{ scancode: 0xe05b, pressed: 1 },
			{ scancode: 0x2a, pressed: 1 },
			{ scancode: 0x1f, pressed: 1 },
			{ scancode: 0x1f, pressed: 0 },
			{ scancode: 0x2a, pressed: 0 },
			{ scancode: 0xe05b, pressed: 0 },
		]);
		keyCalls.length = 0;
		const snipRepeat = fireKey(onKeyDown, { code: 'KeyS', key: 'S', metaKey: true, shiftKey: true, repeat: true });
		assert.equal(snipRepeat.prevented, true);
		assert.equal(snipRepeat.stopped, true);
		assert.deepEqual(keyCalls, []);
		const snipUp = fireKey(onKeyUp, { code: 'KeyS', key: 'S', metaKey: true, shiftKey: true });
		assert.equal(snipUp.prevented, true);
		assert.equal(snipUp.stopped, true);
		assert.deepEqual(keyCalls, []);

		// 2c. PrintScreen (and Alt+PrintScreen / Win+PrintScreen) forwards 0xE037 make/break with preventDefault, stopPropagation, and repeat/keyup suppression.
		for (const [mods, expectedCalls] of [
			[
				{},
				[
					{ scancode: 0xe037, pressed: 1 },
					{ scancode: 0xe037, pressed: 0 },
				],
			],
			[
				{ altKey: true },
				[
					{ scancode: 0x38, pressed: 1 },
					{ scancode: 0xe037, pressed: 1 },
					{ scancode: 0xe037, pressed: 0 },
					{ scancode: 0x38, pressed: 0 },
				],
			],
			[
				{ metaKey: true },
				[
					{ scancode: 0xe05b, pressed: 1 },
					{ scancode: 0xe037, pressed: 1 },
					{ scancode: 0xe037, pressed: 0 },
					{ scancode: 0xe05b, pressed: 0 },
				],
			],
		]) {
			keyCalls.length = 0;
			const psDown = fireKey(onKeyDown, { code: 'PrintScreen', key: 'PrintScreen', ...mods });
			assert.equal(psDown.prevented, true);
			assert.equal(psDown.stopped, true);
			assert.deepEqual(keyCalls, expectedCalls);
			keyCalls.length = 0;
			const psRepeat = fireKey(onKeyDown, { code: 'PrintScreen', key: 'PrintScreen', repeat: true, ...mods });
			assert.equal(psRepeat.prevented, true);
			assert.equal(psRepeat.stopped, true);
			assert.deepEqual(keyCalls, []);
			const psUp = fireKey(onKeyUp, { code: 'PrintScreen', key: 'PrintScreen', ...mods });
			assert.equal(psUp.prevented, true);
			assert.equal(psUp.stopped, true);
			assert.deepEqual(keyCalls, []);
		}

		// 2d. Ctrl+Shift+Escape forwards LCtrl+LShift+Esc make/break with preventDefault, stopPropagation, and repeat suppression.
		keyCalls.length = 0;
		const cseDown = fireKey(onKeyDown, { code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true });
		assert.equal(cseDown.prevented, true);
		assert.equal(cseDown.stopped, true);
		assert.deepEqual(keyCalls, [
			{ scancode: 0x1d, pressed: 1 },
			{ scancode: 0x2a, pressed: 1 },
			{ scancode: 0x01, pressed: 1 },
			{ scancode: 0x01, pressed: 0 },
			{ scancode: 0x2a, pressed: 0 },
			{ scancode: 0x1d, pressed: 0 },
		]);
		keyCalls.length = 0;
		const cseRepeat = fireKey(onKeyDown, { code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true, repeat: true });
		assert.equal(cseRepeat.prevented, true);
		assert.equal(cseRepeat.stopped, true);
		assert.deepEqual(keyCalls, []);
		const cseUp = fireKey(onKeyUp, { code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true });
		assert.equal(cseUp.prevented, true);
		assert.equal(cseUp.stopped, true);
		assert.deepEqual(keyCalls, []);

		// 3. Alt+Space forwards atomic AltLeft (0x38) + Space (0x39) make/break and suppresses repeats/keyup.
		keyCalls.length = 0;
		const altSpaceDown = fireKey(onKeyDown, { code: 'Space', key: ' ', altKey: true });
		assert.equal(altSpaceDown.prevented, true);
		assert.equal(altSpaceDown.stopped, true);
		assert.deepEqual(keyCalls, [
			{ scancode: 0x38, pressed: 1 },
			{ scancode: 0x39, pressed: 1 },
			{ scancode: 0x39, pressed: 0 },
			{ scancode: 0x38, pressed: 0 },
		]);
		keyCalls.length = 0;
		const altSpaceRepeat = fireKey(onKeyDown, { code: 'Space', key: ' ', altKey: true, repeat: true });
		assert.equal(altSpaceRepeat.prevented, true);
		assert.equal(altSpaceRepeat.stopped, true);
		assert.deepEqual(keyCalls, []);
		const altSpaceUp = fireKey(onKeyUp, { code: 'Space', key: ' ', altKey: true });
		assert.equal(altSpaceUp.prevented, true);
		assert.equal(altSpaceUp.stopped, true);
		assert.deepEqual(keyCalls, []);

		// 4. F2 (0x3C), F5 (0x3F), Alt+F4 (0x38+0x3E), Alt+Tab (0x38+0x0F), Ctrl+H (0x1D+0x23).
		for (const [code, sc, mods] of [
			['F2', 0x3c, {}],
			['F5', 0x3f, {}],
		]) {
			keyCalls.length = 0;
			const d = fireKey(onKeyDown, { code, key: code, ...mods });
			const u = fireKey(onKeyUp, { code, key: code, ...mods });
			assert.equal(d.prevented, true, `${code} must preventDefault`);
			assert.equal(u.prevented, true);
			assert.deepEqual(keyCalls, [
				{ scancode: sc, pressed: 1 },
				{ scancode: sc, pressed: 0 },
			]);
		}

		keyCalls.length = 0;
		const ctrlH = fireKey(onKeyDown, { code: 'KeyH', key: 'h', ctrlKey: true });
		assert.equal(ctrlH.prevented, true);
		assert.deepEqual(keyCalls, [
			{ scancode: 0x1d, pressed: 1 },
			{ scancode: 0x23, pressed: 1 },
		]);
		fireKey(onKeyUp, { code: 'KeyH', key: 'h', ctrlKey: false });

		keyCalls.length = 0;
		const altTab = fireKey(onKeyDown, { code: 'Tab', key: 'Tab', altKey: true });
		assert.equal(altTab.prevented, true);
		assert.deepEqual(keyCalls, [
			{ scancode: 0x38, pressed: 1 },
			{ scancode: 0x0f, pressed: 1 },
			{ scancode: 0x0f, pressed: 0 },
			{ scancode: 0x38, pressed: 0 },
		]);

		// 5. Browser paste event forwards plain text scancodes and prevents default.
		keyCalls.length = 0;
		let pastePrevented = false;
		onPaste({
			target: null,
			clipboardData: { getData: (t) => (t === 'text/plain' ? 'hi' : '') },
			preventDefault: () => {
				pastePrevented = true;
			},
			stopPropagation: () => {},
		});
		await new Promise((r) => setTimeout(r, 0));
		assert.equal(pastePrevented, true);
		assert.deepEqual(keyCalls, [
			{ scancode: 0x23, pressed: 1 },
			{ scancode: 0x23, pressed: 0 },
			{ scancode: 0x17, pressed: 1 },
			{ scancode: 0x17, pressed: 0 },
		]);

		await session.stop();
	} finally {
		globalThis.ImageData = prevImageData;
		globalThis.Element = prevElement;
		globalThis.HTMLElement = prevHtmlElement;
		globalThis.window.addEventListener = prevWinAdd;
		globalThis.window.removeEventListener = prevWinRemove;
		globalThis.requestAnimationFrame = prevRaf;
		globalThis.cancelAnimationFrame = prevCancelRaf;
	}
});

test('VibeNativeWinSession saveNativeSnapshot and restoreNativeSnapshot copy WASM memory and roundtrip via saveState/restoreState', async () => {
	const mem = new WebAssembly.Memory({ initial: 4 });
	const memU8 = new Uint8Array(mem.buffer);
	const vbs2Payload = new Uint8Array([0x56, 0x42, 0x53, 0x32, 0x01, 0x00, 0x02, 0x00, 0xde, 0xad, 0xbe, 0xef]);
	const snapOffset = 512;
	memU8.set(vbs2Payload, snapOffset);

	let nextAlloc = 2048;
	const allocs = [];
	const frees = [];
	let restoredBytes = null;
	let wasmW = 1024;
	let wasmH = 768;

	const session = new VibeNativeWinSession({
		id: 'test-native-vbs2-roundtrip',
		name: 'Windows XP',
		presetKey: 'vibedos-winxp',
		osFamily: 'win2k',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});
	session.wasm = {
		memory: mem,
		vibe_alloc: (len) => {
			const ptr = nextAlloc;
			nextAlloc += len + 16;
			allocs.push({ ptr, len });
			return ptr;
		},
		vibe_free: (ptr, len) => {
			frees.push({ ptr, len });
		},
		vibe_native_win_width: () => wasmW,
		vibe_native_win_height: () => wasmH,
		vibe_native_win_save_snapshot: () => vbs2Payload.byteLength,
		vibe_native_win_snapshot_ptr: () => snapOffset,
		vibe_native_win_restore_snapshot: (_h, ptr, len) => {
			restoredBytes = new Uint8Array(mem.buffer, ptr, len).slice();
			wasmW = 1280;
			wasmH = 800;
			return 0;
		},
	};
	session.handle = 7;

	const saved = session.saveNativeSnapshot();
	assert.ok(saved instanceof Uint8Array);
	assert.deepEqual(Array.from(saved), Array.from(vbs2Payload));

	// Mutating WASM linear memory after save must not alter the returned snapshot copy.
	memU8.fill(0, snapOffset, snapOffset + vbs2Payload.byteLength);
	assert.deepEqual(Array.from(saved), Array.from(vbs2Payload));

	assert.equal(session.restoreNativeSnapshot(saved), true);
	assert.deepEqual(Array.from(restoredBytes), Array.from(vbs2Payload));
	assert.deepEqual(session.getNativeDisplaySize(), { width: 1280, height: 800, isGraphical: true });
	assert.equal(allocs.length, 1);
	assert.deepEqual(frees, allocs);

	// saveState / restoreState delegate cleanly to the VBS2 native snapshot ABI.
	memU8.set(vbs2Payload, snapOffset);
	const stateBuf = await session.saveState();
	assert.ok(stateBuf instanceof ArrayBuffer);
	assert.deepEqual(Array.from(new Uint8Array(stateBuf)), Array.from(vbs2Payload));
	await session.restoreState(stateBuf);
	assert.equal(allocs.length, 2);
	assert.deepEqual(frees, allocs);
});

test('VibeNativeWinSession handles zero-length, out-of-bounds, and corrupt VBS2 snapshots safely', async () => {
	const mem = new WebAssembly.Memory({ initial: 1 });
	let allocCalls = 0;
	let freeCalls = 0;
	let restoreCalls = 0;
	let saveLen = 0;
	let savePtr = 128;
	let restoreRc = -1;
	let allocResult = 1024;

	const session = new VibeNativeWinSession({
		id: 'test-native-vbs2-errors',
		name: 'Windows 7',
		presetKey: 'vibedos-tiny7',
		osFamily: 'win7',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});
	session.wasm = {
		memory: mem,
		vibe_alloc: () => {
			allocCalls++;
			return allocResult;
		},
		vibe_free: () => {
			freeCalls++;
		},
		vibe_native_win_save_snapshot: () => saveLen,
		vibe_native_win_snapshot_ptr: () => savePtr,
		vibe_native_win_restore_snapshot: () => {
			restoreCalls++;
			return restoreRc;
		},
	};
	session.handle = 3;

	// Zero-length save returns null.
	saveLen = 0;
	assert.equal(session.saveNativeSnapshot(), null);

	// Null pointer save returns null.
	saveLen = 16;
	savePtr = 0;
	assert.equal(session.saveNativeSnapshot(), null);

	// Out-of-bounds pointer+length save returns null.
	saveLen = 64;
	savePtr = mem.buffer.byteLength - 8;
	assert.equal(session.saveNativeSnapshot(), null);

	// Zero-length restore returns false without touching WASM allocator.
	assert.equal(session.restoreNativeSnapshot(new Uint8Array(0)), false);
	assert.equal(allocCalls, 0);
	assert.equal(restoreCalls, 0);

	// Corrupt payload rejected by WASM (rc = -1) returns false and frees allocated buffer.
	restoreRc = -1;
	assert.equal(session.restoreNativeSnapshot(new Uint8Array([0x00, 0x01, 0x02, 0x03])), false);
	assert.equal(allocCalls, 1);
	assert.equal(restoreCalls, 1);
	assert.equal(freeCalls, 1);

	// Allocator OOM (ptr = 0) returns false cleanly without calling restore or free.
	allocResult = 0;
	assert.equal(session.restoreNativeSnapshot(new Uint8Array([0x56, 0x42, 0x53, 0x32])), false);
	assert.equal(allocCalls, 2);
	assert.equal(restoreCalls, 1);
	assert.equal(freeCalls, 1);

	// Empty ArrayBuffer passed to restoreState rejects cleanly.
	await assert.rejects(() => session.restoreState(new ArrayBuffer(0)), /non-empty VBS2/);
});

test('VibeNativeWinSession and VibeRustSession gracefully fall back when snapshot WASM exports are missing', () => {
	const mem = new WebAssembly.Memory({ initial: 1 });
	const session = new VibeNativeWinSession({
		id: 'test-native-missing-exports',
		name: 'Windows 10',
		presetKey: 'vibedos-tiny10',
		osFamily: 'win10',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});
	// Simulate an older cached vibe-core.wasm without VBS2 snapshot exports.
	session.wasm = {
		memory: mem,
		vibe_alloc: () => 256,
		vibe_free: () => {},
	};
	session.handle = 5;

	assert.equal(session.saveNativeSnapshot(), null);
	assert.equal(session.restoreNativeSnapshot(new Uint8Array([0x56, 0x42, 0x53, 0x32])), false);

	const rustSession = new VibeRustSession({
		id: 'test-rust-no-native-snap',
		name: 'MS-DOS 6.22',
		presetKey: 'vibedos-msdos',
		osFamily: 'dos',
		memoryMb: 16,
		cpuCount: 1,
		audioEnabled: false,
	});
	assert.equal(rustSession.saveNativeSnapshot(), null);
	assert.equal(rustSession.restoreNativeSnapshot(new Uint8Array([0x56, 0x42, 0x53, 0x32])), false);
});

test('OpfsNativeWinSnapshotStorage falls back to in-memory storage when OPFS throws SecurityError and roundtrips persisted snapshots', async () => {
	const storage = new OpfsNativeWinSnapshotStorage(async () => {
		throw new DOMException('OPFS blocked in Private Browsing', 'SecurityError');
	});

	const mem = new WebAssembly.Memory({ initial: 2 });
	const payload = new Uint8Array([0x56, 0x42, 0x53, 0x32, 0x02, 0x00, 0xaa, 0x55, 0x10, 0x20]);
	new Uint8Array(mem.buffer, 256, payload.byteLength).set(payload);
	let restored = null;

	const session = new VibeNativeWinSession({
		id: 'test-opfs-fallback-vm',
		name: 'Windows 11',
		presetKey: 'vibedos-tiny11',
		osFamily: 'win11',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});
	session.nativeSnapshotStorage = storage;
	session.wasm = {
		memory: mem,
		vibe_alloc: () => 1024,
		vibe_free: () => {},
		vibe_native_win_save_snapshot: () => payload.byteLength,
		vibe_native_win_snapshot_ptr: () => 256,
		vibe_native_win_restore_snapshot: (_h, ptr, len) => {
			restored = new Uint8Array(mem.buffer, ptr, len).slice();
			return 0;
		},
	};
	session.handle = 9;

	assert.equal(await session.persistNativeSnapshot(), true);
	assert.equal(await session.restorePersistedNativeSnapshot(), true);
	assert.deepEqual(Array.from(restored), Array.from(payload));

	assert.equal(await session.clearPersistedNativeSnapshot(), true);
	assert.equal(await session.restorePersistedNativeSnapshot(), false);
});

test('VibeNativeWinSession exportNativeSnapshotBlob and importNativeSnapshotBuffer validate VBS2 magic and roundtrip', async () => {
	const mem = new WebAssembly.Memory({ initial: 2 });
	const memU8 = new Uint8Array(mem.buffer);
	const vbs2Payload = new Uint8Array([0x56, 0x42, 0x53, 0x32, 0x01, 0x00, 0x04, 0x00, 0xca, 0xfe, 0xba, 0xbe]);
	const snapOffset = 256;
	memU8.set(vbs2Payload, snapOffset);

	let allocCalls = 0;
	let restoreCalls = 0;
	let restoredBytes = null;
	let saveLen = vbs2Payload.byteLength;

	const session = new VibeNativeWinSession({
		id: 'test-native-vbs2-blob-io',
		name: 'Windows 10',
		presetKey: 'vibedos-tiny10',
		osFamily: 'win10',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: false,
	});
	session.wasm = {
		memory: mem,
		vibe_alloc: () => {
			allocCalls++;
			return 1024;
		},
		vibe_free: () => {},
		vibe_native_win_save_snapshot: () => saveLen,
		vibe_native_win_snapshot_ptr: () => snapOffset,
		vibe_native_win_restore_snapshot: (_h, ptr, len) => {
			restoreCalls++;
			restoredBytes = new Uint8Array(mem.buffer, ptr, len).slice();
			return 0;
		},
	};
	session.handle = 11;

	// Export valid VBS2 snapshot as Blob and verify bytes.
	const blob = session.exportNativeSnapshotBlob();
	assert.ok(blob instanceof Blob);
	assert.equal(blob.type, 'application/octet-stream');
	const exportedBuf = await blob.arrayBuffer();
	assert.deepEqual(Array.from(new Uint8Array(exportedBuf)), Array.from(vbs2Payload));

	// Import from ArrayBuffer succeeds and passes exact VBS2 payload to WASM.
	assert.equal(session.importNativeSnapshotBuffer(exportedBuf), true);
	assert.equal(restoreCalls, 1);
	assert.deepEqual(Array.from(restoredBytes), Array.from(vbs2Payload));

	// Import from Uint8Array subarray view (non-zero byteOffset) succeeds.
	const padded = new Uint8Array(vbs2Payload.byteLength + 6);
	padded.set(vbs2Payload, 3);
	const view = padded.subarray(3, 3 + vbs2Payload.byteLength);
	restoredBytes = null;
	assert.equal(session.importNativeSnapshotBuffer(view), true);
	assert.equal(restoreCalls, 2);
	assert.deepEqual(Array.from(restoredBytes), Array.from(vbs2Payload));

	// Reject non-VBS2 magic (VDS1, arbitrary bytes, truncated header, empty) without touching WASM.
	const prevAlloc = allocCalls;
	const prevRestore = restoreCalls;
	assert.equal(session.importNativeSnapshotBuffer(new Uint8Array([0x56, 0x44, 0x53, 0x31, 0x00, 0x00])), false);
	assert.equal(session.importNativeSnapshotBuffer(new Uint8Array([0x00, 0x01, 0x02, 0x03]).buffer), false);
	assert.equal(session.importNativeSnapshotBuffer(new Uint8Array([0x56, 0x42, 0x53])), false);
	assert.equal(session.importNativeSnapshotBuffer(new ArrayBuffer(0)), false);
	assert.equal(session.importNativeSnapshotBuffer(new Uint8Array(0)), false);
	assert.equal(allocCalls, prevAlloc);
	assert.equal(restoreCalls, prevRestore);

	// Export returns null when WASM returns non-VBS2 bytes or zero-length save.
	memU8.set([0x56, 0x44, 0x53, 0x31], snapOffset);
	assert.equal(session.exportNativeSnapshotBlob(), null);
	saveLen = 0;
	assert.equal(session.exportNativeSnapshotBlob(), null);
});

test('VibeRustSession forwards Win+I and Ctrl+Shift+Escape with preventDefault, stopPropagation, and repeat suppression', () => {
	const prevElement = globalThis.Element;
	const prevHtmlElement = globalThis.HTMLElement;
	const prevWinAdd = globalThis.window.addEventListener;
	const prevWinRemove = globalThis.window.removeEventListener;
	const prevDocCreate = globalThis.document.createElement;
	const prevDocAdd = globalThis.document.addEventListener;
	const prevDocRemove = globalThis.document.removeEventListener;
	const prevResizeObserver = globalThis.ResizeObserver;

	const winListeners = new Map();
	globalThis.Element = class FakeElement {};
	globalThis.HTMLElement = class FakeHTMLElement {};
	globalThis.window.addEventListener = (type, fn) => winListeners.set(type, fn);
	globalThis.window.removeEventListener = (type) => winListeners.delete(type);
	globalThis.document.addEventListener = () => {};
	globalThis.document.removeEventListener = () => {};
	globalThis.document.createElement = () => ({
		className: '',
		style: { setProperty: () => {}, removeProperty: () => {} },
		addEventListener: () => {},
		removeEventListener: () => {},
		appendChild: () => {},
		remove: () => {},
	});
	globalThis.ResizeObserver = class FakeResizeObserver {
		observe() {}
		disconnect() {}
	};

	try {
		const session = new VibeRustSession({
			id: 'test-rust-shortcuts',
			name: 'Windows 10',
			presetKey: 'vibedos-tiny10',
			osFamily: 'win10',
			memoryMb: 512,
			cpuCount: 2,
			audioEnabled: false,
			storage: {},
		});

		const sentMessages = [];
		session.worker = {
			postMessage: (msg) => {
				sentMessages.push(msg);
			},
			terminate: () => {},
		};
		session.running = true;
		session.focused = true;

		const canvas = {
			className: 'vibebox-canvas',
			hidden: false,
			width: 800,
			height: 600,
			offsetLeft: 0,
			offsetTop: 0,
			offsetWidth: 800,
			offsetHeight: 600,
			dataset: {},
			style: { display: '', setProperty: () => {}, removeProperty: () => {} },
			getContext: () => ({ putImageData: () => {} }),
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
			closest: () => null,
			addEventListener: () => {},
			removeEventListener: () => {},
		};
		const container = {
			tabIndex: 0,
			focus: () => {},
			querySelector: (sel) => (sel === 'canvas.vibebox-canvas' ? canvas : null),
			appendChild: () => {},
			contains: () => true,
			closest: () => null,
		};

		session.attachDisplay(container);

		const onKeyDown = winListeners.get('keydown');
		const onKeyUp = winListeners.get('keyup');
		assert.equal(typeof onKeyDown, 'function');
		assert.equal(typeof onKeyUp, 'function');

		const fireKey = (listener, overrides) => {
			let prevented = false;
			let stopped = false;
			listener({
				code: '',
				key: '',
				ctrlKey: false,
				shiftKey: false,
				altKey: false,
				metaKey: false,
				repeat: false,
				target: null,
				preventDefault: () => {
					prevented = true;
				},
				stopPropagation: () => {
					stopped = true;
				},
				...overrides,
			});
			return { prevented, stopped };
		};

		// Win+I forwards [0xE0, 0x5B, 0x17, 0x97, 0xE0, 0xDB] once and suppresses repeats/keyup.
		sentMessages.length = 0;
		const winIDown = fireKey(onKeyDown, { code: 'KeyI', key: 'i', metaKey: true });
		assert.equal(winIDown.prevented, true);
		assert.equal(winIDown.stopped, true);
		assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0xe0, 0x5b, 0x17, 0x97, 0xe0, 0xdb] }]);

		sentMessages.length = 0;
		const winIRepeat = fireKey(onKeyDown, { code: 'KeyI', key: 'i', metaKey: true, repeat: true });
		assert.equal(winIRepeat.prevented, true);
		assert.equal(winIRepeat.stopped, true);
		assert.deepEqual(sentMessages, []);

		const winIUp = fireKey(onKeyUp, { code: 'KeyI', key: 'i', metaKey: true });
		assert.equal(winIUp.prevented, true);
		assert.equal(winIUp.stopped, true);
		assert.deepEqual(sentMessages, []);

		// Win+Z (Snap Layouts) forwards [0xE0, 0x5B, 0x2C, 0xAC, 0xE0, 0xDB] once and suppresses repeats/keyup.
		sentMessages.length = 0;
		const winZDown = fireKey(onKeyDown, { code: 'KeyZ', key: 'z', metaKey: true });
		assert.equal(winZDown.prevented, true);
		assert.equal(winZDown.stopped, true);
		assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0xe0, 0x5b, 0x2c, 0xac, 0xe0, 0xdb] }]);

		sentMessages.length = 0;
		const winZRepeat = fireKey(onKeyDown, { code: 'KeyZ', key: 'z', metaKey: true, repeat: true });
		assert.equal(winZRepeat.prevented, true);
		assert.equal(winZRepeat.stopped, true);
		assert.deepEqual(sentMessages, []);

		const winZUp = fireKey(onKeyUp, { code: 'KeyZ', key: 'z', metaKey: true });
		assert.equal(winZUp.prevented, true);
		assert.equal(winZUp.stopped, true);
		assert.deepEqual(sentMessages, []);

		// Win+Shift+S (Screen Snip) forwards [0xE0, 0x5B, 0x2A, 0x1F, 0x9F, 0xAA, 0xE0, 0xDB] once and suppresses repeats/keyup.
		sentMessages.length = 0;
		const snipDown = fireKey(onKeyDown, { code: 'KeyS', key: 'S', metaKey: true, shiftKey: true });
		assert.equal(snipDown.prevented, true);
		assert.equal(snipDown.stopped, true);
		assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0xe0, 0x5b, 0x2a, 0x1f, 0x9f, 0xaa, 0xe0, 0xdb] }]);

		sentMessages.length = 0;
		const snipRepeat = fireKey(onKeyDown, { code: 'KeyS', key: 'S', metaKey: true, shiftKey: true, repeat: true });
		assert.equal(snipRepeat.prevented, true);
		assert.equal(snipRepeat.stopped, true);
		assert.deepEqual(sentMessages, []);

		const snipUp = fireKey(onKeyUp, { code: 'KeyS', key: 'S', metaKey: true, shiftKey: true });
		assert.equal(snipUp.prevented, true);
		assert.equal(snipUp.stopped, true);
		assert.deepEqual(sentMessages, []);

		// PrintScreen forwards [0xE0, 0x37, 0xE0, 0xB7] once and suppresses repeats/keyup.
		sentMessages.length = 0;
		const psDown = fireKey(onKeyDown, { code: 'PrintScreen', key: 'PrintScreen' });
		assert.equal(psDown.prevented, true);
		assert.equal(psDown.stopped, true);
		assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0xe0, 0x37, 0xe0, 0xb7] }]);

		sentMessages.length = 0;
		const psRepeat = fireKey(onKeyDown, { code: 'PrintScreen', key: 'PrintScreen', repeat: true });
		assert.equal(psRepeat.prevented, true);
		assert.equal(psRepeat.stopped, true);
		assert.deepEqual(sentMessages, []);

		const psUp = fireKey(onKeyUp, { code: 'PrintScreen', key: 'PrintScreen' });
		assert.equal(psUp.prevented, true);
		assert.equal(psUp.stopped, true);
		assert.deepEqual(sentMessages, []);

		// Ctrl+Shift+Escape forwards [0x1D, 0x2A, 0x01, 0x81, 0xAA, 0x9D] once and suppresses repeats/keyup.
		sentMessages.length = 0;
		const cseDown = fireKey(onKeyDown, { code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true });
		assert.equal(cseDown.prevented, true);
		assert.equal(cseDown.stopped, true);
		assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0x1d, 0x2a, 0x01, 0x81, 0xaa, 0x9d] }]);

		sentMessages.length = 0;
		const cseRepeat = fireKey(onKeyDown, { code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true, repeat: true });
		assert.equal(cseRepeat.prevented, true);
		assert.equal(cseRepeat.stopped, true);
		assert.deepEqual(sentMessages, []);

		const cseUp = fireKey(onKeyUp, { code: 'Escape', key: 'Escape', ctrlKey: true, shiftKey: true });
		assert.equal(cseUp.prevented, true);
		assert.equal(cseUp.stopped, true);
		assert.deepEqual(sentMessages, []);

		// Win+1..Win+9 forward [0xE0, 0x5B, sc, sc|0x80, 0xE0, 0xDB] once and suppress repeats/keyup.
		for (let i = 1; i <= 9; i++) {
			const sc = 0x01 + i;
			const code = `Digit${i}`;
			sentMessages.length = 0;
			const dDown = fireKey(onKeyDown, { code, key: String(i), metaKey: true });
			assert.equal(dDown.prevented, true);
			assert.equal(dDown.stopped, true);
			assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0xe0, 0x5b, sc, sc | 0x80, 0xe0, 0xdb] }]);

			sentMessages.length = 0;
			const dRepeat = fireKey(onKeyDown, { code, key: String(i), metaKey: true, repeat: true });
			assert.equal(dRepeat.prevented, true);
			assert.equal(dRepeat.stopped, true);
			assert.deepEqual(sentMessages, []);

			const dUp = fireKey(onKeyUp, { code, key: String(i), metaKey: true });
			assert.equal(dUp.prevented, true);
			assert.equal(dUp.stopped, true);
			assert.deepEqual(sentMessages, []);
		}

		// Alt+Space forwards [0x38, 0x39, 0xB9, 0xB8] once and suppresses repeats/keyup.
		sentMessages.length = 0;
		const asDown = fireKey(onKeyDown, { code: 'Space', key: ' ', altKey: true });
		assert.equal(asDown.prevented, true);
		assert.equal(asDown.stopped, true);
		assert.deepEqual(sentMessages, [{ type: 'keys', bytes: [0x38, 0x39, 0xb9, 0xb8] }]);

		sentMessages.length = 0;
		const asRepeat = fireKey(onKeyDown, { code: 'Space', key: ' ', altKey: true, repeat: true });
		assert.equal(asRepeat.prevented, true);
		assert.equal(asRepeat.stopped, true);
		assert.deepEqual(sentMessages, []);

		const asUp = fireKey(onKeyUp, { code: 'Space', key: ' ', altKey: true });
		assert.equal(asUp.prevented, true);
		assert.equal(asUp.stopped, true);
		assert.deepEqual(sentMessages, []);

		session.detachDisplay();
	} finally {
		globalThis.Element = prevElement;
		globalThis.HTMLElement = prevHtmlElement;
		globalThis.window.addEventListener = prevWinAdd;
		globalThis.window.removeEventListener = prevWinRemove;
		globalThis.document.createElement = prevDocCreate;
		globalThis.document.addEventListener = prevDocAdd;
		globalThis.document.removeEventListener = prevDocRemove;
		globalThis.ResizeObserver = prevResizeObserver;
	}
});

test('VibeNativeWinSession forwards Win+1..9 and Alt+Space with preventDefault, stopPropagation, and repeat/keyup suppression', () => {
	const prevElement = globalThis.Element;
	const prevHtmlElement = globalThis.HTMLElement;
	const prevWinAdd = globalThis.window.addEventListener;
	const prevWinRemove = globalThis.window.removeEventListener;
	const prevDocCreate = globalThis.document.createElement;
	const prevDocAdd = globalThis.document.addEventListener;
	const prevDocRemove = globalThis.document.removeEventListener;
	const prevResizeObserver = globalThis.ResizeObserver;

	const winListeners = new Map();
	globalThis.Element = class FakeElement {};
	globalThis.HTMLElement = class FakeHTMLElement {};
	globalThis.window.addEventListener = (type, fn) => winListeners.set(type, fn);
	globalThis.window.removeEventListener = (type) => winListeners.delete(type);
	globalThis.document.addEventListener = () => {};
	globalThis.document.removeEventListener = () => {};
	globalThis.document.createElement = () => ({
		className: '',
		style: { setProperty: () => {}, removeProperty: () => {} },
		addEventListener: () => {},
		removeEventListener: () => {},
		appendChild: () => {},
		remove: () => {},
	});
	globalThis.ResizeObserver = class FakeResizeObserver {
		observe() {}
		disconnect() {}
	};

	try {
		const session = new VibeNativeWinSession({
			id: 'test-native-shortcuts',
			name: 'Windows 11',
			presetKey: 'vibedos-tiny11',
			osFamily: 'win11',
			memoryMb: 512,
			cpuCount: 2,
			audioEnabled: false,
		});

		const deliveredKeys = [];
		session.wasm = {
			memory: new WebAssembly.Memory({ initial: 2 }),
			vibe_alloc: () => 64,
			vibe_free: () => {},
			vibe_native_win_key: (_h, sc, pressed) => {
				deliveredKeys.push([sc, pressed]);
				return 0;
			},
			vibe_native_win_status_json: () => 0,
			vibe_native_win_status_ptr: () => 0,
		};
		session.handle = 1;
		session.running = true;
		session.focused = true;

		const canvas = {
			className: 'vibebox-canvas',
			hidden: false,
			width: 800,
			height: 600,
			offsetLeft: 0,
			offsetTop: 0,
			offsetWidth: 800,
			offsetHeight: 600,
			dataset: {},
			style: { display: '', setProperty: () => {}, removeProperty: () => {} },
			getContext: () => ({ putImageData: () => {} }),
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
			closest: () => null,
			addEventListener: () => {},
			removeEventListener: () => {},
		};
		const container = {
			tabIndex: 0,
			focus: () => {},
			querySelector: (sel) => (sel === 'canvas.vibebox-canvas' ? canvas : null),
			appendChild: () => {},
			contains: () => true,
			closest: () => null,
		};

		session.attachDisplay(container);

		const onKeyDown = winListeners.get('keydown');
		const onKeyUp = winListeners.get('keyup');
		assert.equal(typeof onKeyDown, 'function');
		assert.equal(typeof onKeyUp, 'function');

		const fireKey = (listener, overrides) => {
			let prevented = false;
			let stopped = false;
			listener({
				code: '',
				key: '',
				ctrlKey: false,
				shiftKey: false,
				altKey: false,
				metaKey: false,
				repeat: false,
				target: null,
				preventDefault: () => {
					prevented = true;
				},
				stopPropagation: () => {
					stopped = true;
				},
				...overrides,
			});
			return { prevented, stopped };
		};

		for (let i = 1; i <= 9; i++) {
			const sc = 0x01 + i;
			const code = `Digit${i}`;
			deliveredKeys.length = 0;
			const dDown = fireKey(onKeyDown, { code, key: String(i), metaKey: true });
			assert.equal(dDown.prevented, true);
			assert.equal(dDown.stopped, true);
			assert.deepEqual(deliveredKeys, [
				[0xe05b, 1],
				[sc, 1],
				[sc, 0],
				[0xe05b, 0],
			]);

			deliveredKeys.length = 0;
			const dRepeat = fireKey(onKeyDown, { code, key: String(i), metaKey: true, repeat: true });
			assert.equal(dRepeat.prevented, true);
			assert.equal(dRepeat.stopped, true);
			assert.deepEqual(deliveredKeys, []);

			const dUp = fireKey(onKeyUp, { code, key: String(i), metaKey: true });
			assert.equal(dUp.prevented, true);
			assert.equal(dUp.stopped, true);
			assert.deepEqual(deliveredKeys, []);
		}

		deliveredKeys.length = 0;
		const asDown = fireKey(onKeyDown, { code: 'Space', key: ' ', altKey: true });
		assert.equal(asDown.prevented, true);
		assert.equal(asDown.stopped, true);
		assert.deepEqual(deliveredKeys, [
			[0x38, 1],
			[0x39, 1],
			[0x39, 0],
			[0x38, 0],
		]);

		deliveredKeys.length = 0;
		const asRepeat = fireKey(onKeyDown, { code: 'Space', key: ' ', altKey: true, repeat: true });
		assert.equal(asRepeat.prevented, true);
		assert.equal(asRepeat.stopped, true);
		assert.deepEqual(deliveredKeys, []);

		const asUp = fireKey(onKeyUp, { code: 'Space', key: ' ', altKey: true });
		assert.equal(asUp.prevented, true);
		assert.equal(asUp.stopped, true);
		assert.deepEqual(deliveredKeys, []);

		session.detachDisplay();
	} finally {
		globalThis.Element = prevElement;
		globalThis.HTMLElement = prevHtmlElement;
		globalThis.window.addEventListener = prevWinAdd;
		globalThis.window.removeEventListener = prevWinRemove;
		globalThis.document.createElement = prevDocCreate;
		globalThis.document.addEventListener = prevDocAdd;
		globalThis.document.removeEventListener = prevDocRemove;
		globalThis.ResizeObserver = prevResizeObserver;
	}
});

test('iconSpecsForEdition resolves real high-res PNGs (>= 500 bytes for 48x48 icons) for WinXP, Win7, Win8.1, Win10, and Win11', () => {
	const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const modernEditions = [
		['winxp', 6],
		['win7', 8],
		['win81', 10],
		['win10', 11],
		['win11', 12],
	];

	for (const [label, editionId] of modernEditions) {
		const specs = iconSpecsForEdition(editionId);
		assert.ok(specs.length >= 30, `${label}: expected full desktop/shell/app icon coverage`);

		for (const spec of specs) {
			assert.ok(spec.urls.length > 0, `${label}/${spec.name}: expected at least one candidate URL`);
			let resolvedUrl = null;
			let fileBuf = null;
			for (const url of spec.urls) {
				const diskPath = join(publicDir, url.replace(/^\//, ''));
				if (existsSync(diskPath)) {
					resolvedUrl = url;
					fileBuf = readFileSync(diskPath);
					break;
				}
			}
			assert.ok(
				resolvedUrl && fileBuf,
				`${label}/${spec.name} (id=${spec.iconId}): no candidate PNG found on disk (${spec.urls.join(', ')})`
			);
			assert.ok(
				fileBuf.length >= 24 && fileBuf.subarray(0, 8).equals(PNG_MAGIC),
				`${label}/${spec.name}: ${resolvedUrl} is not a valid PNG`
			);
			const width = fileBuf.readUInt32BE(16);
			const height = fileBuf.readUInt32BE(20);
			const isAeroCaptionChrome = spec.name.startsWith('aero-cap-');
			if (!isAeroCaptionChrome) {
				assert.ok(
					fileBuf.length >= 500,
					`${label}/${spec.name}: ${resolvedUrl} is too small (${fileBuf.length} bytes < 500)`
				);
				assert.ok(
					width >= 32 && height >= 32,
					`${label}/${spec.name}: ${resolvedUrl} dimensions ${width}x${height} are below 32x32`
				);
			}
		}

		// Verify real edition wallpaper also exists on disk.
		const wpUrl = wallpaperUrlForEdition(editionId);
		assert.ok(wpUrl, `${label}: expected wallpaperUrlForEdition(${editionId})`);
		const wpPath = join(publicDir, wpUrl.replace(/^\//, ''));
		assert.ok(existsSync(wpPath), `${label}: wallpaper missing on disk at ${wpUrl}`);
	}
});

test('MSSTYLES_PART_* constants match vibe-wasm ABI and win81 never maps push-button sprites onto Start button', () => {
	assert.equal(MSSTYLES_PART_TASKBAR_STRIP, 0);
	assert.equal(MSSTYLES_PART_START_BUTTON_NORMAL, 1);
	assert.equal(MSSTYLES_PART_PUSH_BUTTON, 2);
	assert.equal(MSSTYLES_PART_PUSH_BUTTON_HOVER, 3);
	assert.equal(MSSTYLES_PART_PUSH_BUTTON_PRESSED, 4);
	assert.equal(MSSTYLES_PART_WINDOW_CAPTION, 5);
	assert.equal(MSSTYLES_PART_TASKBAND_ITEM, 6);
	assert.equal(MSSTYLES_PART_START_BUTTON_HOT, 7);
	assert.equal(MSSTYLES_PART_START_BUTTON_PRESSED, 8);

	const manifestPath = join(publicDir, 'icons/windows-real/msstyles/manifest.json');
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

	for (const [label, editionId] of [
		['winxp', 6],
		['win7', 8],
		['win81', 10],
		['win10', 11],
		['win11', 12],
	]) {
		const specs = msstylesPartSpecsForEdition(editionId, manifest);
		for (const spec of specs) {
			const diskPath = join(publicDir, spec.url.replace(/^\//, ''));
			assert.ok(existsSync(diskPath), `${label}/${spec.name}: missing msstyles bitmap ${spec.url}`);
			if (
				spec.partId === MSSTYLES_PART_START_BUTTON_NORMAL ||
				spec.partId === MSSTYLES_PART_START_BUTTON_HOT ||
				spec.partId === MSSTYLES_PART_START_BUTTON_PRESSED
			) {
				assert.ok(
					!spec.url.includes('button-normal') &&
						!spec.url.includes('button-hover') &&
						!spec.url.includes('button-pressed') &&
						!spec.url.includes('button-push') &&
						!spec.url.includes('startpanel-top'),
					`${label}: Start button slot ${spec.partId} must never receive ${spec.url}`
				);
			}
		}
	}

	const win81Specs = msstylesPartSpecsForEdition(10, manifest);
	assert.equal(
		win81Specs.some(
			(s) =>
				s.partId === MSSTYLES_PART_START_BUTTON_NORMAL ||
				s.partId === MSSTYLES_PART_START_BUTTON_HOT ||
				s.partId === MSSTYLES_PART_START_BUTTON_PRESSED
		),
		false,
		'win81 must not upload a Start button bitmap (no grey push button on Start)'
	);
	assert.equal(
		win81Specs.some((s) => s.partId === MSSTYLES_PART_PUSHBUTTON_NORMAL),
		true,
		'win81 should still upload push-button part on MSSTYLES_PART_PUSHBUTTON_NORMAL (9)'
	);
});

test('VibeNativeWinSession awaits real wallpaper and icons before frame 1 and re-uploads wallpaper on resize', async () => {
	const events = [];
	const mem = new WebAssembly.Memory({ initial: 320 });
	let allocCursor = 6 * 1024 * 1024;
	let curW = 1024;
	let curH = 640;

	const prevImage = globalThis.Image;
	const prevDocument = globalThis.document;
	const prevFetch = globalThis.fetch;

	globalThis.Image = class FakeImage {
		crossOrigin = '';
		naturalWidth = 64;
		naturalHeight = 40;
		width = 64;
		height = 40;
		onload = null;
		onerror = null;
		set src(value) {
			this._src = value;
			setTimeout(() => {
				if (value.includes('wallpapers/')) {
					this.naturalWidth = 1920;
					this.naturalHeight = 1080;
					this.width = 1920;
					this.height = 1080;
				} else {
					this.naturalWidth = 32;
					this.naturalHeight = 32;
					this.width = 32;
					this.height = 32;
				}
				this.onload?.();
			}, 5);
		}
		get src() {
			return this._src ?? '';
		}
	};
	globalThis.document = {
		createElement: () => ({
			width: 0,
			height: 0,
			getContext: () => ({
				drawImage: () => {},
				getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(200) }),
			}),
		}),
	};
	globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

	try {
		const session = new VibeNativeWinSession({
			id: 'test-boot-wallpaper-resize',
			name: 'Windows 11',
			presetKey: 'vibedos-tiny11',
			osFamily: 'win11',
			engine: 'vibedos-native',
			width: curW,
			height: curH,
		});

		const fakeCanvas = {
			width: curW,
			height: curH,
			style: { removeProperty: () => {} },
			getBoundingClientRect: () => ({ left: 0, top: 0, width: curW, height: curH }),
			closest: () => null,
		};
		const fakeCtx = {
			createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
			putImageData: () => {},
		};
		const fakeWasm = {
			memory: mem,
			vibe_alloc: (len) => {
				const ptr = allocCursor;
				allocCursor += Math.ceil(len / 16) * 16;
				return ptr;
			},
			vibe_free: () => {},
			vibe_native_win_width: () => curW,
			vibe_native_win_height: () => curH,
			vibe_native_win_render: () => {
				events.push(`render:${curW}x${curH}`);
				return 16;
			},
			vibe_native_win_resize: (_h, w, h) => {
				curW = w;
				curH = h;
				events.push(`resize:${w}x${h}`);
				return 0;
			},
			vibe_native_win_set_wallpaper_rgba: (_h, _ptr, w, h) => {
				events.push(`wallpaper:${w}x${h}`);
				return 1;
			},
			vibe_native_win_set_icon_rgba: (_h, iconId) => {
				events.push(`icon:${iconId}`);
				return 1;
			},
		};

		session.wasm = fakeWasm;
		session.handle = 1;
		session.editionId = 12;
		session.width = curW;
		session.height = curH;
		session.running = true;
		session.canvas = fakeCanvas;
		session.ctx = fakeCtx;

		// Simulate frame-1 asset upload sequencing (wallpaper + icons awaited before first paintFrame).
		const wpUpload = session.uploadWallpaperForEdition(12, 0, { paintAfterUpload: false });
		const iconUpload = session.uploadRealIcons(12, { paintAfterUpload: false });
		const inTime = await session.awaitWithTimeout(Promise.all([wpUpload, iconUpload]), 600);
		assert.ok(inTime, 'wallpaper and icons should finish within the 600ms frame-1 budget');
		session.paintFrame(true);

		const firstRenderIdx = events.findIndex((e) => e.startsWith('render:'));
		const firstWallpaperIdx = events.findIndex((e) => e.startsWith('wallpaper:'));
		const firstIconIdx = events.findIndex((e) => e.startsWith('icon:'));
		assert.ok(firstWallpaperIdx >= 0 && firstWallpaperIdx < firstRenderIdx, 'real wallpaper must upload before frame 1 render');
		assert.ok(firstIconIdx >= 0 && firstIconIdx < firstRenderIdx, 'real icons must upload before frame 1 render');

		// Now resize to a larger viewport and verify real wallpaper is re-uploaded BEFORE the resize render.
		const beforeResizeCount = events.length;
		session.requestGuestResize(1600, 900);
		const afterResizeEvents = events.slice(beforeResizeCount);
		const resizeIdx = afterResizeEvents.indexOf('resize:1600x900');
		const reuploadIdx = afterResizeEvents.findIndex((e) => e.startsWith('wallpaper:'));
		const resizeRenderIdx = afterResizeEvents.indexOf('render:1600x900');
		assert.ok(resizeIdx >= 0, 'expected wasm resize call');
		assert.ok(
			reuploadIdx > resizeIdx && reuploadIdx < resizeRenderIdx,
			`expected active real wallpaper re-upload between resize and render, got: ${afterResizeEvents.join(', ')}`
		);

		// Wait briefly for the higher-resolution async decode (1600x900) to settle and upload.
		await new Promise((r) => setTimeout(r, 30));
		assert.ok(
			events.some((e) => e === 'wallpaper:1600x900'),
			`expected upscaled 1600x900 wallpaper upload after resize, got: ${events.filter((e) => e.startsWith('wallpaper:')).join(', ')}`
		);
	} finally {
		globalThis.Image = prevImage;
		globalThis.document = prevDocument;
		globalThis.fetch = prevFetch;
	}
});

test('VibeNativeWinSession.pollHostLaunch forwards claude/antigravity app IDs to onHostLaunchApp and frees buffer', () => {
	const session = new VibeNativeWinSession({
		id: 'test-host-launch',
		name: 'Windows 11',
		presetKey: 'vibedos-win11',
		osFamily: 'win11',
		memoryMb: 512,
		cpuCount: 2,
		audioEnabled: true,
	});
	const memory = new WebAssembly.Memory({ initial: 1 });
	const encoder = new TextEncoder();
	const queue = ['claude', '  antigravity\0', '   ', ''];
	const freed = [];
	const launched = [];
	let shouldThrow = false;

	session.callbacks = {
		onHostLaunchApp: (appId) => {
			launched.push(appId);
		},
	};
	session.handle = 1;
	session.wasm = {
		memory,
		vibe_alloc: () => 64,
		vibe_free: (ptr, len) => {
			freed.push([ptr, len]);
		},
		vibe_native_win_take_host_launch: (_h, outPtr, maxLen) => {
			if (shouldThrow) throw new Error('wasm torn down');
			const next = queue.shift();
			if (!next) return 0;
			const bytes = encoder.encode(next);
			const n = Math.min(bytes.length, maxLen);
			new Uint8Array(memory.buffer, outPtr, n).set(bytes.subarray(0, n));
			return n;
		},
	};

	session.pollHostLaunch();
	session.pollHostLaunch();
	session.pollHostLaunch();
	session.pollHostLaunch();
	shouldThrow = true;
	session.pollHostLaunch();

	assert.deepEqual(launched, ['claude', 'antigravity']);
	assert.equal(freed.length, 5);
	assert.deepEqual(freed[0], [64, 128]);
	assert.equal(session.resolveAppRoute('claude.exe').mode, 'wasm');
	assert.equal(session.resolveAppRoute('antigravity.exe').mode, 'wasm');
});
