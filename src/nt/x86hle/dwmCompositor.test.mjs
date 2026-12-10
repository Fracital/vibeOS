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

const {
	DWM_STYLE_PROFILES,
	UXTHEME_CLASSES,
	S_OK,
	E_HANDLE,
	E_INVALIDARG,
	DWMWA_NCRENDERING_ENABLED,
	DWMWA_EXTENDED_FRAME_BOUNDS,
	DWMWA_CLOAK,
	DWMWA_USE_IMMERSIVE_DARK_MODE,
	DWMWA_WINDOW_CORNER_PREFERENCE,
	DWMWA_SYSTEMBACKDROP_TYPE,
	DWMWCP_DEFAULT,
	DWMWCP_DONOTROUND,
	DWMWCP_ROUND,
	DWMWCP_ROUNDSMALL,
	DWMSBT_MAINWINDOW,
	DWM_BB_ENABLE,
	DWM_BB_TRANSITIONONMAXIMIZED,
	DWM_TNP_RECTDESTINATION,
	DWM_TNP_RECTSOURCE,
	DWM_TNP_OPACITY,
	DWM_TNP_VISIBLE,
	DWM_TNP_SOURCECLIENTAREAONLY,
	BP_PUSHBUTTON,
	PBS_NORMAL,
	PBS_HOT,
	PP_BAR,
	PP_CHUNK,
	DwmCompositor,
	UxThemeRenderer,
	getDefaultDwmProfileForOs,
	detectDwmSnapZone,
	computeDwmSnapRect,
} = await import('./dwmCompositor.ts');

function createSurface(width, height) {
	return {
		width,
		height,
		rgba: new Uint8ClampedArray(width * height * 4),
		dirty: false,
	};
}

function surfaceFingerprint(surface) {
	let nonZero = 0;
	let hash = 2166136261 >>> 0;
	const data = surface.rgba;
	for (let i = 0; i < data.length; i++) {
		const v = data[i];
		if (v !== 0) {
			nonZero++;
		}
		hash ^= v;
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return { nonZero, hash };
}

function createMockDocument() {
	class MockElement {
		constructor(tagName) {
			this.tagName = tagName.toUpperCase();
			this.className = '';
			this.dataset = {};
			this.attributes = new Map();
			this.children = [];
			this.parentNode = null;
			this.textContent = '';
			this.src = '';
			this.alt = '';
			this.type = '';
			this.width = 0;
			this.height = 0;
			const props = new Map();
			this.style = {
				setProperty(k, v) {
					props.set(k, String(v));
				},
				removeProperty(k) {
					props.delete(k);
				},
				getPropertyValue(k) {
					return props.get(k) ?? '';
				},
			};
		}
		appendChild(child) {
			child.parentNode = this;
			this.children.push(child);
			return child;
		}
		removeChild(child) {
			const idx = this.children.indexOf(child);
			if (idx >= 0) {
				this.children.splice(idx, 1);
				child.parentNode = null;
			}
			return child;
		}
		setAttribute(k, v) {
			this.attributes.set(k, String(v));
		}
		getAttribute(k) {
			return this.attributes.get(k) ?? null;
		}
		addEventListener() {}
		removeEventListener() {}
		querySelector(selector) {
			if (!selector.startsWith('.')) {
				return null;
			}
			const cls = selector.slice(1);
			const stack = [...this.children];
			while (stack.length > 0) {
				const node = stack.shift();
				const classes = node.className.split(/\s+/).filter(Boolean);
				if (classes.includes(cls)) {
					return node;
				}
				stack.unshift(...node.children);
			}
			return null;
		}
	}

	return {
		createElement(tag) {
			return new MockElement(tag);
		},
		addEventListener() {},
		removeEventListener() {},
	};
}

test('all 10 DwmStyleProfile metrics match authentic Windows pixel specifications', () => {
	assert.deepEqual(DWM_STYLE_PROFILES, [
		'classic95',
		'classic98',
		'classic2k',
		'luna-blue',
		'luna-olive',
		'luna-silver',
		'aero-glass',
		'metro-81',
		'fluent-10',
		'mica-11',
	]);

	for (const profile of DWM_STYLE_PROFILES) {
		const m = UxThemeRenderer.getThemeMetrics(profile);
		assert.equal(m.profile, profile);
		assert.ok(m.displayName.length > 0);
		assert.ok(m.titlebarHeight >= 18 && m.titlebarHeight <= 34);
		assert.ok(m.borderWidth >= 1 && m.borderWidth <= 8);
		assert.ok(m.captionButtonWidth >= 16);
		assert.ok(m.captionButtonHeight >= 14);
		assert.ok(m.palette.COLOR_ACTIVECAPTION.startsWith('#'));
		assert.ok(m.palette.COLOR_3DFACE.startsWith('#'));
		assert.ok(m.palette.COLOR_HIGHLIGHT.startsWith('#'));
	}

	// Verify exact parity metrics for Windows 7 Aero, 8.1 Metro, 10 Fluent, 11 Mica
	const aero = UxThemeRenderer.getThemeMetrics('aero-glass');
	assert.equal(aero.compositionEnabled, true);
	assert.equal(aero.borderWidth, 8);
	assert.equal(aero.titlebarHeight, 28);
	assert.equal(aero.cornerRadius, 6);
	assert.equal(aero.captionButtonWidth, 29);
	assert.equal(aero.captionButtonHeight, 18);
	assert.equal(aero.closeButtonWidth, 47);
	assert.equal(aero.backdropBlurPx, 12);

	const metro = UxThemeRenderer.getThemeMetrics('metro-81');
	assert.equal(metro.compositionEnabled, true);
	assert.equal(metro.borderWidth, 8);
	assert.equal(metro.titlebarHeight, 30);
	assert.equal(metro.cornerRadius, 0);
	assert.equal(metro.closeButtonWidth, 45);
	assert.equal(metro.captionButtonHeight, 20);

	const fluent = UxThemeRenderer.getThemeMetrics('fluent-10');
	assert.equal(fluent.compositionEnabled, true);
	assert.equal(fluent.borderWidth, 1);
	assert.equal(fluent.titlebarHeight, 31);
	assert.equal(fluent.cornerRadius, 0);
	assert.equal(fluent.captionButtonWidth, 46);
	assert.equal(fluent.captionButtonHeight, 31);

	const mica = UxThemeRenderer.getThemeMetrics('mica-11');
	assert.equal(mica.compositionEnabled, true);
	assert.equal(mica.borderWidth, 1);
	assert.equal(mica.titlebarHeight, 32);
	assert.equal(mica.cornerRadius, 8);
	assert.equal(mica.captionButtonWidth, 46);
	assert.equal(mica.captionButtonHeight, 32);

	// OS session to visual style mapping
	assert.equal(getDefaultDwmProfileForOs('win95'), 'classic95');
	assert.equal(getDefaultDwmProfileForOs('win98'), 'classic98');
	assert.equal(getDefaultDwmProfileForOs('winme'), 'classic98');
	assert.equal(getDefaultDwmProfileForOs('winnt4'), 'classic2k');
	assert.equal(getDefaultDwmProfileForOs('win2k'), 'classic2k');
	assert.equal(getDefaultDwmProfileForOs('winxp'), 'luna-blue');
	assert.equal(getDefaultDwmProfileForOs('win7'), 'aero-glass');
	assert.equal(getDefaultDwmProfileForOs('win81'), 'metro-81');
	assert.equal(getDefaultDwmProfileForOs('win10'), 'fluent-10');
	assert.equal(getDefaultDwmProfileForOs('win11'), 'mica-11');
});

test('DwmExtendFrameIntoClientArea and DwmEnableBlurBehindWindow update surface state', () => {
	const dwm = new DwmCompositor({ profile: 'aero-glass' });
	const win = dwm.createWindow({ hwnd: 0x1001, title: 'Notepad', width: 500, height: 360 });

	assert.equal(dwm.DwmIsCompositionEnabled(), true);
	assert.equal(
		dwm.DwmExtendFrameIntoClientArea(0x1001, { left: 8, right: 8, top: 36, bottom: 12 }),
		S_OK,
	);
	assert.deepEqual(win.glassMargins, { left: 8, right: 8, top: 36, bottom: 12 });

	// Negative margin activates full sheet-of-glass mode
	assert.equal(
		dwm.DwmExtendFrameIntoClientArea(0x1001, { left: -1, right: 0, top: 0, bottom: 0 }),
		S_OK,
	);
	assert.deepEqual(win.glassMargins, { left: -1, right: -1, top: -1, bottom: -1 });

	// Invalid HWND returns E_HANDLE
	assert.equal(
		dwm.DwmExtendFrameIntoClientArea(0x9999, { left: 0, right: 0, top: 24, bottom: 0 }),
		E_HANDLE,
	);

	// DwmEnableBlurBehindWindow with flags struct and boolean shorthand
	assert.equal(
		dwm.DwmEnableBlurBehindWindow(0x1001, {
			flags: DWM_BB_ENABLE | DWM_BB_TRANSITIONONMAXIMIZED,
			enable: true,
			transitionOnMaximized: true,
		}),
		S_OK,
	);
	assert.equal(win.blurBehind, true);
	assert.equal(win.blurTransitionOnMaximized, true);

	assert.equal(dwm.DwmEnableBlurBehindWindow(0x1001, false), S_OK);
	assert.equal(win.blurBehind, false);
	assert.equal(dwm.DwmEnableBlurBehindWindow(0x9999, true), E_HANDLE);
});

test('DwmRegisterThumbnail / DwmUpdateThumbnailProperties / DwmUnregisterThumbnail lifecycle', () => {
	const dwm = new DwmCompositor({ profile: 'aero-glass' });
	dwm.createWindow({ hwnd: 0x2001, title: 'Taskbar', width: 1024, height: 40 });
	dwm.createWindow({ hwnd: 0x2002, title: 'Calculator', width: 320, height: 420 });

	const reg = dwm.DwmRegisterThumbnail(0x2001, 0x2002);
	assert.equal(reg.hr, S_OK);
	assert.ok(reg.handle > 0);
	assert.equal(dwm.listThumbnails().length, 1);

	const updHr = dwm.DwmUpdateThumbnailProperties(reg.handle, {
		flags:
			DWM_TNP_RECTDESTINATION |
			DWM_TNP_RECTSOURCE |
			DWM_TNP_OPACITY |
			DWM_TNP_VISIBLE |
			DWM_TNP_SOURCECLIENTAREAONLY,
		rcDestination: { left: 12, top: 24, right: 172, bottom: 144 },
		rcSource: { left: 0, top: 0, right: 320, bottom: 420 },
		opacity: 220,
		visible: true,
		sourceClientAreaOnly: true,
	});
	assert.equal(updHr, S_OK);

	const thumb = dwm.getThumbnail(reg.handle);
	assert.ok(thumb);
	assert.deepEqual(thumb.destination, { left: 12, top: 24, right: 172, bottom: 144 });
	assert.equal(thumb.opacity, 220);
	assert.equal(thumb.visible, true);
	assert.equal(thumb.sourceClientAreaOnly, true);

	const size = dwm.DwmQueryThumbnailSourceSize(reg.handle);
	assert.equal(size.hr, S_OK);
	// Client-area-only strips 8px borders on left/right and 28px titlebar + 8px bottom border
	assert.equal(size.width, 320 - 16);
	assert.equal(size.height, 420 - 28 - 8);

	assert.equal(dwm.DwmUnregisterThumbnail(reg.handle), S_OK);
	assert.equal(dwm.getThumbnail(reg.handle), undefined);
	assert.equal(dwm.DwmUnregisterThumbnail(reg.handle), E_HANDLE);

	// Registering against nonexistent source fails
	const bad = dwm.DwmRegisterThumbnail(0x2001, 0xdead);
	assert.equal(bad.hr, E_HANDLE);
});

test('DwmSetWindowAttribute and DwmGetWindowAttribute handle darkMode, cornerPreference, cloak, and bounds', () => {
	const dwm = new DwmCompositor({ profile: 'mica-11' });
	const win = dwm.createWindow({
		hwnd: 0x3001,
		title: 'Settings',
		x: 100,
		y: 80,
		width: 640,
		height: 480,
	});

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_USE_IMMERSIVE_DARK_MODE, true), S_OK);
	assert.equal(win.darkMode, true);
	assert.equal(dwm.DwmGetWindowAttribute(0x3001, DWMWA_USE_IMMERSIVE_DARK_MODE).value, true);

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUNDSMALL), S_OK);
	assert.equal(win.cornerPreference, DWMWCP_ROUNDSMALL);
	assert.equal(dwm.DwmGetWindowAttribute(0x3001, DWMWA_WINDOW_CORNER_PREFERENCE).value, DWMWCP_ROUNDSMALL);

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND), S_OK);
	assert.equal(win.cornerPreference, DWMWCP_DONOTROUND);

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_WINDOW_CORNER_PREFERENCE, 99), E_INVALIDARG);

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_CLOAK, 1), S_OK);
	assert.equal(win.cloak, true);
	assert.equal(dwm.DwmGetWindowAttribute(0x3001, DWMWA_CLOAK).value, true);

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_NCRENDERING_ENABLED, 0), S_OK);
	assert.equal(win.ncRenderingEnabled, false);

	assert.equal(dwm.DwmSetWindowAttribute(0x3001, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_MAINWINDOW), S_OK);
	assert.equal(win.backdropType, DWMSBT_MAINWINDOW);

	const bounds = dwm.DwmGetWindowAttribute(0x3001, DWMWA_EXTENDED_FRAME_BOUNDS);
	assert.equal(bounds.hr, S_OK);
	assert.deepEqual(bounds.value, { left: 100, top: 80, right: 740, bottom: 560 });
});

test('DwmGetColorizationColor and DwmGetCompositionTimingInfo report 60 Hz QPC timing', () => {
	const dwm = new DwmCompositor({ profile: 'aero-glass', refreshHz: 60 });
	const color1 = dwm.DwmGetColorizationColor();
	assert.equal(color1.opaqueBlend, false);
	assert.equal(color1.colorization, 0xcc74_b8fc);

	dwm.setColorizationColor(0xdd20_90ff, true);
	const color2 = dwm.DwmGetColorizationColor();
	assert.equal(color2.colorization, 0xdd20_90ff);
	assert.equal(color2.opaqueBlend, true);

	const t0 = dwm.DwmGetCompositionTimingInfo();
	assert.equal(t0.rateRefresh.uiNumerator, 60);
	assert.equal(t0.rateRefresh.uiDenominator, 1);
	assert.equal(t0.qpcRefreshPeriod, 10_000_000n / 60n);

	dwm.tickFrame();
	dwm.tickFrame();
	const t1 = dwm.DwmGetCompositionTimingInfo();
	assert.ok(t1.cFrame >= 2n);
	assert.ok(t1.cRefreshNextDisplayed > t1.cRefresh);
});

test('UxThemeRenderer.drawThemeBackgroundToRgba renders distinct pixels for Classic, Luna, Aero, and Mica', () => {
	const rect = { left: 4, top: 4, right: 116, bottom: 32 };
	const buttonHashes = new Map();
	const progressHashes = new Map();

	for (const profile of ['classic95', 'luna-blue', 'aero-glass', 'mica-11']) {
		const btnSurf = createSurface(120, 40);
		assert.equal(
			UxThemeRenderer.drawThemeBackgroundToRgba(btnSurf, 'BUTTON', BP_PUSHBUTTON, PBS_HOT, rect, profile),
			true,
		);
		assert.equal(btnSurf.dirty, true);
		const btnFp = surfaceFingerprint(btnSurf);
		assert.ok(btnFp.nonZero > 1000, `${profile} BUTTON should draw visible pixels`);
		buttonHashes.set(profile, btnFp.hash);

		const progSurf = createSurface(120, 40);
		UxThemeRenderer.drawThemeBackgroundToRgba(progSurf, 'PROGRESS', PP_BAR, 1, rect, profile);
		UxThemeRenderer.drawThemeBackgroundToRgba(
			progSurf,
			'PROGRESS',
			PP_CHUNK,
			1,
			{ left: 6, top: 6, right: 90, bottom: 30 },
			profile,
		);
		assert.equal(progSurf.dirty, true);
		const progFp = surfaceFingerprint(progSurf);
		assert.ok(progFp.nonZero > 1000, `${profile} PROGRESS should draw visible pixels`);
		progressHashes.set(profile, progFp.hash);
	}

	assert.equal(new Set(buttonHashes.values()).size, 4, 'Classic, Luna, Aero, and Mica buttons must produce distinct pixel buffers');
	assert.equal(new Set(progressHashes.values()).size, 4, 'Classic, Luna, Aero, and Mica progress bars must produce distinct pixel buffers');

	// Verify all 12 UxTheme classes draw cleanly across profiles
	for (const cls of UXTHEME_CLASSES) {
		const surf = createSurface(80, 32);
		const ok = UxThemeRenderer.drawThemeBackgroundToRgba(
			surf,
			cls,
			1,
			PBS_NORMAL,
			{ left: 2, top: 2, right: 78, bottom: 30 },
			'aero-glass',
		);
		assert.equal(ok, true, `${cls} should render successfully`);
		assert.equal(surf.dirty, true);
		assert.ok(surfaceFingerprint(surf).nonZero > 0, `${cls} should write non-empty RGBA pixels`);
	}
});

test('renderWindowFrame builds hardware-composited DOM chrome with attributes and glass sheet', () => {
	const mockDoc = createMockDocument();
	const desktop = mockDoc.createElement('div');
	const dwm = new DwmCompositor({
		container: desktop,
		documentRef: mockDoc,
		profile: 'aero-glass',
	});

	const win = dwm.createWindow({
		hwnd: 0x4001,
		title: 'Windows Explorer',
		x: 50,
		y: 40,
		width: 600,
		height: 400,
	});

	assert.ok(win.frameElement);
	assert.equal(win.frameElement.className, 'w32-dwm-win');
	assert.equal(win.frameElement.dataset.dwmStyle, 'aero-glass');
	assert.equal(win.frameElement.dataset.hwnd, String(0x4001));
	assert.equal(win.frameElement.style.transform, 'translate3d(50px, 40px, 0)');
	assert.equal(win.frameElement.querySelector('.w32-dwm-title')?.textContent, 'Windows Explorer');
	assert.ok(win.frameElement.querySelector('.w32-dwm-glass-sheet'));
	assert.ok(win.frameElement.querySelector('.w32-dwm-btn-close'));
	assert.ok(win.frameElement.querySelector('.w32-dwm-client'));

	dwm.DwmExtendFrameIntoClientArea(0x4001, { left: 0, right: 0, top: 48, bottom: 0 });
	assert.equal(win.frameElement.dataset.glassSheet, 'margins');
	assert.equal(win.frameElement.style.getPropertyValue('--dwm-glass-top'), '48px');

	dwm.DwmSetWindowAttribute(0x4001, DWMWA_USE_IMMERSIVE_DARK_MODE, true);
	dwm.DwmSetWindowAttribute(0x4001, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND);
	dwm.DwmSetWindowAttribute(0x4001, DWMWA_CLOAK, true);
	assert.equal(win.frameElement.dataset.darkMode, 'true');
	assert.equal(win.frameElement.dataset.cornerPref, String(DWMWCP_ROUND));
	assert.equal(win.frameElement.dataset.cloaked, 'true');

	dwm.setProfile('mica-11');
	assert.equal(win.frameElement.dataset.dwmStyle, 'mica-11');
	assert.equal(win.frameElement.style.getPropertyValue('--dwm-titlebar-h'), '32px');
});

test('Aero Snap edge/corner detection, snapWindow, restoreWindowBounds, and mica-11 Snap Layouts flyout', () => {
	// Edge and corner detection on a 1200x800 desktop
	assert.equal(detectDwmSnapZone(6, 400, 1200, 800), 'left');
	assert.equal(detectDwmSnapZone(1194, 400, 1200, 800), 'right');
	assert.equal(detectDwmSnapZone(600, 5, 1200, 800), 'maximize');
	assert.equal(detectDwmSnapZone(10, 10, 1200, 800), 'top-left');
	assert.equal(detectDwmSnapZone(1190, 12, 1200, 800), 'top-right');
	assert.equal(detectDwmSnapZone(15, 790, 1200, 800), 'bottom-left');
	assert.equal(detectDwmSnapZone(1185, 788, 1200, 800), 'bottom-right');
	assert.equal(detectDwmSnapZone(600, 400, 1200, 800), null);

	// Snap rect geometry
	assert.deepEqual(computeDwmSnapRect('left', 1200, 800), { x: 0, y: 0, width: 600, height: 800 });
	assert.deepEqual(computeDwmSnapRect('right', 1200, 800), { x: 600, y: 0, width: 600, height: 800 });
	assert.deepEqual(computeDwmSnapRect('top-right', 1200, 800), { x: 600, y: 0, width: 600, height: 400 });
	assert.deepEqual(computeDwmSnapRect('bottom-left', 1200, 800), { x: 0, y: 400, width: 600, height: 400 });
	assert.deepEqual(computeDwmSnapRect('left-two-thirds', 1200, 800), { x: 0, y: 0, width: 800, height: 800 });
	assert.deepEqual(computeDwmSnapRect('right-one-third', 1200, 800), { x: 800, y: 0, width: 400, height: 800 });
	assert.deepEqual(computeDwmSnapRect('col-center', 1200, 800), { x: 400, y: 0, width: 400, height: 800 });

	const mockDoc = createMockDocument();
	const desktop = mockDoc.createElement('div');
	desktop.clientWidth = 1200;
	desktop.clientHeight = 800;

	const dwm = new DwmCompositor({
		container: desktop,
		documentRef: mockDoc,
		profile: 'mica-11',
	});

	const win = dwm.createWindow({
		hwnd: 0x5001,
		title: 'Notepad',
		x: 120,
		y: 90,
		width: 500,
		height: 360,
	});

	// Snap to left half and verify preSnapBounds is saved
	assert.equal(dwm.snapWindow(0x5001, 'left'), true);
	assert.equal(win.x, 0);
	assert.equal(win.y, 0);
	assert.equal(win.width, 600);
	assert.equal(win.height, 800);
	assert.equal(win.snapZone, 'left');
	assert.equal(win.frameElement.dataset.snapped, 'left');
	assert.deepEqual(win.preSnapBounds, { x: 120, y: 90, width: 500, height: 360 });

	// Re-snap to bottom-right preserves original floating preSnapBounds
	assert.equal(dwm.snapWindow(0x5001, 'bottom-right'), true);
	assert.equal(win.x, 600);
	assert.equal(win.y, 400);
	assert.equal(win.width, 600);
	assert.equal(win.height, 400);
	assert.deepEqual(win.preSnapBounds, { x: 120, y: 90, width: 500, height: 360 });

	// Restore returns original bounds
	assert.equal(dwm.restoreWindowBounds(0x5001), true);
	assert.equal(win.x, 120);
	assert.equal(win.y, 90);
	assert.equal(win.width, 500);
	assert.equal(win.height, 360);
	assert.equal(win.snapZone, null);
	assert.equal(win.preSnapBounds, null);

	// Snap Layouts flyout activates in mica-11 with 4 layout groups
	assert.equal(dwm.showSnapLayoutsForWindow(0x5001), true);
	const flyout = desktop.querySelector('.w32-dwm-snap-layouts');
	assert.ok(flyout);
	assert.equal(flyout.dataset.visible, 'true');
	assert.equal(flyout.children.length, 4);
	dwm.hideSnapLayouts();
	assert.equal(flyout.dataset.visible, 'false');

	// Snap Layouts flyout does not open in aero-glass
	dwm.setProfile('aero-glass');
	assert.equal(dwm.showSnapLayoutsForWindow(0x5001), false);
});
