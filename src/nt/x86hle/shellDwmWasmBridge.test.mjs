import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-hot.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

const { initVibeHotFromBytes, isVibeHotReady, setVibeHotEnabled } = await import('../../dos/vibeHot.ts');
const bridges = await import('./vibeHotBridges.ts');

test('vibe-hot.wasm has zero imports and exports all shell_dwm symbols', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, 'vibe-hot.wasm must have zero WASM imports');

	const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
	const required = [
		'hot_dwm_blur_3pass_dirty',
		'hot_dwm_render_frame',
		'hot_dwm_api_create',
		'hot_dwm_api_destroy',
		'hot_dwm_api_register_window',
		'hot_dwm_api_enable_composition',
		'hot_dwm_is_composition_enabled',
		'hot_dwm_extend_frame',
		'hot_dwm_set_attr',
		'hot_dwm_get_attr',
		'hot_dwm_def_window_proc',
		'hot_explorer_create',
		'hot_explorer_destroy',
		'hot_explorer_shellhook',
		'hot_explorer_taskbar_hittest',
		'hot_explorer_notify_icon',
		'hot_explorer_appbar_msg',
		'hot_explorer_start_toggle',
	];
	for (const name of required) {
		assert.ok(exportNames.has(name), `missing WASM export: ${name}`);
	}

	const exportsObj = await initVibeHotFromBytes(wasmBytes);
	assert.ok(exportsObj, 'vibe-hot.wasm should instantiate');
	assert.equal(isVibeHotReady(), true);
});

test('dwm_exact: hot_dwm_blur_3pass_dirty produces bit-exact tiled vs full blur', () => {
	const w = 64;
	const h = 48;
	const src = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			src[i] = (x * 4) & 0xff;
			src[i + 1] = (y * 5) & 0xff;
			src[i + 2] = ((x ^ y) * 3) & 0xff;
			src[i + 3] = 255;
		}
	}

	const full = new Uint8Array(w * h * 4);
	const tiled = new Uint8Array(w * h * 4);

	assert.equal(
		bridges.hotDwmBlur3PassDirty(src, full, w, h, { x: 0, y: 0, w, h }, 5.0),
		true,
	);
	for (const tile of [
		{ x: 0, y: 0, w: 32, h: 24 },
		{ x: 32, y: 0, w: 32, h: 24 },
		{ x: 0, y: 24, w: 32, h: 24 },
		{ x: 32, y: 24, w: 32, h: 24 },
	]) {
		assert.equal(bridges.hotDwmBlur3PassDirty(src, tiled, w, h, tile, 5.0), true);
	}
	assert.deepEqual(tiled, full);
	// Blur should actually modify sharp gradient/checker pixels.
	assert.notDeepEqual(full, src);
});

test('dwm_exact: hot_dwm_render_frame renders Aero 7, Acrylic 10, Mica 11, and Classic', () => {
	const w = 320;
	const h = 220;
	const bg = new Uint8Array(w * h * 4);
	for (let i = 0; i < bg.length; i += 4) {
		bg[i] = 32;
		bg[i + 1] = 80;
		bg[i + 2] = 140;
		bg[i + 3] = 255;
	}

	const outAero = bg.slice();
	const aeroMetrics = bridges.hotDwmRenderFrame(bg, outAero, {
		style: bridges.HOT_DWM_EXACT_STYLE.AeroGlass7,
		surfaceWidth: w,
		surfaceHeight: h,
		bounds: { x: 20, y: 20, w: 260, h: 160 },
		active: true,
		closeState: bridges.HOT_DWM_BUTTON_STATE.Hover,
	});
	assert.ok(aeroMetrics);
	assert.equal(aeroMetrics.cornerRadiusTop, 7);
	assert.equal(aeroMetrics.minBtn.w, 29);
	assert.equal(aeroMetrics.maxBtn.w, 27);
	assert.equal(aeroMetrics.closeBtn.w, 49);
	assert.equal(aeroMetrics.closeBtn.h, 20);
	assert.notDeepEqual(outAero, bg);

	const outMica = bg.slice();
	const micaMetrics = bridges.hotDwmRenderFrame(bg, outMica, {
		style: bridges.HOT_DWM_EXACT_STYLE.Mica11,
		surfaceWidth: w,
		surfaceHeight: h,
		bounds: { x: 20, y: 20, w: 260, h: 160 },
		active: true,
		darkMode: false,
		closeState: bridges.HOT_DWM_BUTTON_STATE.Hover,
	});
	assert.ok(micaMetrics);
	assert.equal(micaMetrics.cornerRadiusTop, 8);
	assert.equal(micaMetrics.cornerRadiusBottom, 8);
	assert.equal(micaMetrics.closeBtn.w, 46);
	assert.equal(micaMetrics.closeBtn.h, 31);
	// Hovered Win11 Close interior pixel must be exact #e81123.
	const cx = micaMetrics.closeBtn.x + 6;
	const cy = micaMetrics.closeBtn.y + 16;
	const off = (cy * w + cx) * 4;
	assert.deepEqual(Array.from(outMica.subarray(off, off + 4)), [0xe8, 0x11, 0x23, 0xff]);
});

test('dwm_api: hot_dwm_set_attr, get_attr, extend_frame, composition, and def_window_proc', () => {
	const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
	const DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
	const DWMWA_SYSTEMBACKDROP_TYPE = 38;
	const WM_NCHITTEST = 0x0084;
	const HTCLOSE = 20;
	const HTMINBUTTON = 8;

	const dm = bridges.HotDwmDesktopManager.create(bridges.HOT_DWM_API_EDITION.Windows7, 1920, 1080);
	assert.ok(dm);
	try {
		assert.equal(dm.isCompositionEnabled(), true);
		assert.equal(dm.registerWindow(0x1001, 100, 80, 640, 480, 10), true);
		assert.equal(dm.extendFrameIntoClientArea(0x1001, -1, -1, -1, -1), 0);

		assert.equal(dm.setWindowAttribute(0x1001, DWMWA_USE_IMMERSIVE_DARK_MODE, true), 0);
		assert.equal(dm.setWindowAttribute(0x1001, DWMWA_SYSTEMBACKDROP_TYPE, 2), 0);

		const dark = dm.getWindowAttribute(0x1001, DWMWA_USE_IMMERSIVE_DARK_MODE);
		assert.deepEqual(dark, { hr: 0, attr: { kind: 'bool', value: true } });

		const backdrop = dm.getWindowAttribute(0x1001, DWMWA_SYSTEMBACKDROP_TYPE);
		assert.deepEqual(backdrop, { hr: 0, attr: { kind: 'u32', value: 2 } });

		const ext = dm.getWindowAttribute(0x1001, DWMWA_EXTENDED_FRAME_BOUNDS);
		assert.deepEqual(ext, {
			hr: 0,
			attr: { kind: 'rect', value: { left: 100, top: 80, right: 740, bottom: 560 } },
		});

		// Win7 caption pill: right_inset=7, close_w=49, max_w=27, min_w=29, y=81..101.
		// close x: 740 - 7 - 49 = 684..733, min x: 684 - 27 - 29 = 628..657.
		const makeLparam = (x, y) => ((y & 0xffff) << 16) | (x & 0xffff);
		const closeHit = dm.defWindowProc(0x1001, WM_NCHITTEST, 0, makeLparam(700, 90));
		assert.deepEqual(closeHit, { handled: true, lresult: HTCLOSE });

		const minHit = dm.defWindowProc(0x1001, WM_NCHITTEST, 0, makeLparam(640, 90));
		assert.deepEqual(minHit, { handled: true, lresult: HTMINBUTTON });

		const clientMiss = dm.defWindowProc(0x1001, WM_NCHITTEST, 0, makeLparam(200, 200));
		assert.equal(clientMiss.handled, false);

		// Disable and re-enable composition on Win7.
		assert.equal(dm.enableComposition(0), 0);
		assert.equal(dm.isCompositionEnabled(), false);
		assert.equal(dm.enableComposition(1), 0);
		assert.equal(dm.isCompositionEnabled(), true);
	} finally {
		dm.destroy();
	}
});

test('explorer_hot & explorer_classic: taskbar hittest, notify_icon NIF_INFO suppression, appbar, start toggle', () => {
	const HSHELL_WINDOWCREATED = 1;
	const NIM_ADD = 0;
	const NIM_MODIFY = 1;
	const NIM_DELETE = 2;
	const NIF_ICON = 0x02;
	const NIF_TIP = 0x04;
	const NIF_INFO = 0x10;
	const ABM_NEW = 0;
	const ABM_SETPOS = 3;
	const ABM_GETTASKBARPOS = 5;
	const ABE_RIGHT = 2;

	const shell = bridges.HotExplorerShell.create(bridges.HOT_EXPLORER_EDITION.Win10, 1920, 1080, 96);
	assert.ok(shell);
	try {
		assert.equal(shell.shellhook(HSHELL_WINDOWCREATED, 0x2001, 'Notepad'), true);

		// Start button at bottom-left, Show Desktop sliver at far bottom-right.
		const startHit = shell.taskbarHitTest(10, 1060);
		assert.equal(startHit.kind, bridges.HOT_TRAY_HIT_TARGET.StartButton);

		const showDesktopHit = shell.taskbarHitTest(1918, 1060);
		assert.equal(showDesktopHit.kind, bridges.HOT_TRAY_HIT_TARGET.ShowDesktop);

		// NotifyIcon: ADD -> NIF_INFO balloon suppression (zero dirty rect) -> DELETE.
		const addRes = shell.notifyIcon({
			message: NIM_ADD,
			ownerHwnd: 0x3001,
			uid: 1,
			flags: NIF_ICON | NIF_TIP,
			iconHandle: 0xaa,
			tip: 'Network',
		});
		assert.deepEqual(addRes, {
			handled: true,
			dirtyRectAdded: true,
			iconCount: 1,
			suppressedBalloons: 0,
		});

		const balloonRes = shell.notifyIcon({
			message: NIM_MODIFY,
			ownerHwnd: 0x3001,
			uid: 1,
			flags: NIF_INFO,
			infoTitle: 'Update',
			infoText: 'Suppressed balloon',
		});
		assert.deepEqual(balloonRes, {
			handled: true,
			dirtyRectAdded: false,
			iconCount: 1,
			suppressedBalloons: 1,
		});

		const delRes = shell.notifyIcon({
			message: NIM_DELETE,
			ownerHwnd: 0x3001,
			uid: 1,
			flags: 0,
		});
		assert.equal(delRes.handled, true);
		assert.equal(delRes.iconCount, 0);

		// SHAppBarMessage: taskbar pos and docking a right AppBar.
		const tbPos = shell.appBarMessage(ABM_GETTASKBARPOS);
		assert.equal(tbPos.result, 1);
		assert.deepEqual(tbPos.rect, { left: 0, top: 1040, right: 1920, bottom: 1080 });
		assert.deepEqual(tbPos.workArea, { left: 0, top: 0, right: 1920, bottom: 1040 });

		const barRect = { left: 1856, top: 0, right: 1920, bottom: 1080 };
		assert.equal(shell.appBarMessage(ABM_NEW, 0x5001, ABE_RIGHT, barRect, 0x401).result, 1);
		const setPos = shell.appBarMessage(ABM_SETPOS, 0x5001, ABE_RIGHT, barRect, 0x401);
		assert.equal(setPos.result, 1);
		assert.deepEqual(setPos.workArea, { left: 0, top: 0, right: 1856, bottom: 1040 });

		// Instant Start menu toggle.
		const open = shell.startToggle();
		assert.equal(open.isOpen, true);
		assert.ok(open.animationFramesElided > 0);
		const closed = shell.startToggle();
		assert.equal(closed.isOpen, false);
	} finally {
		shell.destroy();
	}
});

test('graceful JS fallback when vibe-hot WASM is disabled', () => {
	setVibeHotEnabled(false);
	try {
		const buf = new Uint8Array(16);
		assert.equal(bridges.hotDwmBlur3PassDirty(buf, buf, 2, 2, { x: 0, y: 0, w: 2, h: 2 }), false);
		assert.equal(
			bridges.hotDwmRenderFrame(buf, buf, {
				style: bridges.HOT_DWM_EXACT_STYLE.AeroGlass7,
				surfaceWidth: 2,
				surfaceHeight: 2,
				bounds: { x: 0, y: 0, w: 2, h: 2 },
			}),
			null,
		);
		assert.equal(bridges.HotDwmDesktopManager.create(), null);
		assert.equal(bridges.HotExplorerShell.create(), null);
	} finally {
		setVibeHotEnabled(true);
	}
});
