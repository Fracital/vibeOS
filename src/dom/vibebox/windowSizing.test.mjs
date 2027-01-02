import test from 'node:test';
import assert from 'node:assert/strict';

import {
	GuestResizeLoopGuard,
	GUEST_RESIZE_AUTO_COOLDOWN_MS,
	GUEST_RESIZE_MAX_AUTO_PER_WINDOW,
	GUEST_RESIZE_TARGET_BACKOFF_MS,
	computeAlignedLaunchBounds,
	computeAspectLockedWindowBounds,
	computeClampedWindowBounds,
	computeGuestAutoResizeTarget,
	computeGuestCanvasFit,
	computeGuestResizeHintDelay,
	GUEST_RESIZE_HINT_INTERVAL_MS,
	getCrtDisplaySize,
	getDefaultPresetDisplaySize,
	guestSupportsDynamicResize,
	resolveDockAwareWorkarea,
	resolveGuestCanvasScaleMode,
	shouldAutoSnapFixedGuestWindow,
	shouldSyncOuterWindowOnGuestResize,
} from './windowSizing.ts';

test('small guest (640x480) on large screen (1920x1080) fits 1:1 inside workarea', () => {
	const workarea = { left: 0, top: 26, width: 1920, height: 1054 };
	const bounds = computeClampedWindowBounds({
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
	});

	assert.equal(bounds.clamped, false);
	assert.equal(bounds.fitScale, 1);
	assert.equal(bounds.viewportWidth, 640);
	assert.equal(bounds.viewportHeight, 480);
	assert.equal(bounds.outerWidth, 642);
	assert.equal(bounds.outerHeight, 560);
	assert.ok(bounds.left >= workarea.left);
	assert.ok(bounds.top >= workarea.top);
	assert.ok(bounds.left + bounds.outerWidth <= workarea.left + workarea.width);
	assert.ok(bounds.top + bounds.outerHeight <= workarea.top + workarea.height);
});

test('large guests (1920x1080 and 1280x1024) on smaller screens (1366x768, 1024x700) never exceed screen bounds and preserve aspect ratio', () => {
	const cases = [
		{
			name: '1920x1080 on 1366x768',
			guestW: 1920,
			guestH: 1080,
			workarea: { left: 0, top: 26, width: 1366, height: 742 },
		},
		{
			name: '1280x1024 on 1024x700',
			guestW: 1280,
			guestH: 1024,
			workarea: { left: 0, top: 26, width: 1024, height: 674 },
		},
		{
			name: '1920x1080 on compact 800x600 with off-screen currentLeft/currentTop',
			guestW: 1920,
			guestH: 1080,
			workarea: { left: 0, top: 26, width: 800, height: 574 },
			currentLeft: 700,
			currentTop: 500,
		},
		{
			name: '800x600 on tiny 380x280 workarea',
			guestW: 800,
			guestH: 600,
			workarea: { left: 0, top: 26, width: 380, height: 254 },
		},
	];

	for (const c of cases) {
		const bounds = computeClampedWindowBounds({
			guestWidth: c.guestW,
			guestHeight: c.guestH,
			chromeWidth: 2,
			chromeHeight: 80,
			workarea: c.workarea,
			currentLeft: c.currentLeft,
			currentTop: c.currentTop,
		});

		assert.equal(bounds.clamped, true, `${c.name}: expected clamped`);
		assert.ok(bounds.outerWidth <= c.workarea.width, `${c.name}: outerWidth ${bounds.outerWidth} > ${c.workarea.width}`);
		assert.ok(bounds.outerHeight <= c.workarea.height, `${c.name}: outerHeight ${bounds.outerHeight} > ${c.workarea.height}`);
		assert.ok(bounds.left >= c.workarea.left, `${c.name}: left ${bounds.left} < ${c.workarea.left}`);
		assert.ok(bounds.top >= c.workarea.top, `${c.name}: top ${bounds.top} < ${c.workarea.top}`);
		assert.ok(
			bounds.left + bounds.outerWidth <= c.workarea.left + c.workarea.width,
			`${c.name}: right edge overflow`
		);
		assert.ok(
			bounds.top + bounds.outerHeight <= c.workarea.top + c.workarea.height,
			`${c.name}: bottom edge overflow`
		);

		const expectedAspect = c.guestW / c.guestH;
		const actualAspect = bounds.viewportWidth / bounds.viewportHeight;
		assert.ok(
			Math.abs(actualAspect - expectedAspect) < 0.02,
			`${c.name}: aspect ratio drifted (${actualAspect.toFixed(4)} vs ${expectedAspect.toFixed(4)})`
		);
	}
});

test('window resize / maximize produces crisp, floor-aligned SVGA/VBE auto-resize targets', () => {
	// Reject invalid or collapsed viewports
	assert.equal(computeGuestAutoResizeTarget(0, 480), null);
	assert.equal(computeGuestAutoResizeTarget(200, 150), null);
	assert.equal(computeGuestAutoResizeTarget(Number.NaN, 600), null);

	// Standard maximized viewport on 1366x768 (minus chrome)
	const t1 = computeGuestAutoResizeTarget(1364, 663);
	assert.deepEqual(t1, { width: 1360, height: 662 });
	assert.equal(t1.width % 8, 0);
	assert.equal(t1.height % 2, 0);
	assert.ok(t1.width <= 1364 && t1.height <= 663);

	// Exact 1080p maximized viewport
	const t2 = computeGuestAutoResizeTarget(1920, 974);
	assert.deepEqual(t2, { width: 1920, height: 974 });

	// Clamps to valid SVGA/VBE lower and upper bounds
	assert.deepEqual(computeGuestAutoResizeTarget(480, 360), { width: 640, height: 480 });
	assert.deepEqual(computeGuestAutoResizeTarget(3840, 2160), { width: 2560, height: 1600 });
});

test('fixed-resolution guest inside arbitrary window fits with exact aspect ratio (downscale and upscale, zero stretching)', () => {
	// Downscaling 1280x1024 inside 1000x600 viewport
	const down = computeGuestCanvasFit(1000, 600, 1280, 1024, 'fit');
	assert.equal(down.objectFit, 'contain');
	assert.equal(down.cssWidth, 750);
	assert.equal(down.cssHeight, 600);
	assert.ok(down.cssWidth <= 1000 && down.cssHeight <= 600);
	assert.ok(Math.abs(down.cssWidth / down.cssHeight - 1280 / 1024) < 0.01);

	// Upscaling 640x480 inside 1400x900 maximized window (Fit Guest Display actually upsizes cleanly!)
	const up = computeGuestCanvasFit(1400, 900, 640, 480, 'fit');
	assert.equal(up.objectFit, 'contain');
	assert.equal(up.cssWidth, 1200);
	assert.equal(up.cssHeight, 900);
	assert.ok(up.cssWidth <= 1400 && up.cssHeight <= 900);
	assert.ok(Math.abs(up.cssWidth / up.cssHeight - 640 / 480) < 0.01);

	// DOS 720x400 inside 1280x800 viewport preserves 720:400 (1.8) aspect ratio
	const dos = computeGuestCanvasFit(1280, 800, 720, 400, 'fit');
	assert.equal(dos.objectFit, 'contain');
	assert.equal(dos.cssWidth, 1280);
	assert.equal(dos.cssHeight, 711);
	assert.ok(Math.abs(dos.cssWidth / dos.cssHeight - 720 / 400) < 0.01);

	// CGA 640x200 CRT aspect correction expands to 640x400 aspect ratio
	const cga = getCrtDisplaySize(640, 200);
	assert.deepEqual(cga, { width: 640, height: 400, aspectCorrected: true });
	const cgaFit = computeGuestCanvasFit(800, 600, 640, 200, 'fit');
	assert.equal(cgaFit.objectFit, 'fill');
	assert.equal(cgaFit.cssWidth, 800);
	assert.equal(cgaFit.cssHeight, 500);
});

test('Windows 3.1/NT4/XP+/DOS support dynamic resize while Win1.01/2.03/3.0 and fixed-resolution guests stay fixed', () => {
	assert.equal(guestSupportsDynamicResize('win31', 'vibedos-win31'), true);
	assert.equal(guestSupportsDynamicResize('win31', 'vibedos-win30'), false);
	assert.equal(guestSupportsDynamicResize('win31', 'vibedos-win203'), true);
	assert.equal(guestSupportsDynamicResize('win31', 'vibedos-win101'), false);
	assert.equal(guestSupportsDynamicResize('dos', 'vibedos-msdos'), true);
	assert.equal(guestSupportsDynamicResize('win95', 'vibedos-win95'), false);
	assert.equal(guestSupportsDynamicResize('win98', 'vibedos-win98'), false);
	assert.equal(guestSupportsDynamicResize('winxp', 'vibedos-winnt35'), false);
	assert.equal(guestSupportsDynamicResize('winxp', 'vibedos-winnt4'), true);
	assert.equal(guestSupportsDynamicResize('win2k', 'vibedos-win2k'), false);
	assert.equal(guestSupportsDynamicResize('winxp', 'vibedos-winxp'), true);
	assert.equal(guestSupportsDynamicResize('win7', 'vibedos-tinyvista'), false);
	assert.equal(guestSupportsDynamicResize('win7', 'vibedos-tiny7'), false);
	assert.equal(guestSupportsDynamicResize('win10', 'vibedos-tiny7'), false);
	assert.equal(guestSupportsDynamicResize('win10', 'vibedos-tiny10'), true);
	assert.equal(guestSupportsDynamicResize('reactos', 'vibedos-reactos'), false);
	assert.equal(guestSupportsDynamicResize('win2k', 'vibedos-reactos'), false);
	assert.equal(guestSupportsDynamicResize('reactos'), false);

	// Resizing Win 3.1 (640x480) to a larger viewport (1280x960) resolves to 'fit', not 'fixed'
	const win31Larger = resolveGuestCanvasScaleMode({
		osFamily: 'win31',
		presetKey: 'vibedos-win31',
		scaledMode: false,
		seamlessMode: false,
		autoResizeGuest: true,
		overflowsViewport: false,
	});
	assert.equal(win31Larger, 'fit');
	const fit2x = computeGuestCanvasFit(1280, 960, 640, 480, win31Larger);
	assert.equal(fit2x.cssWidth, 1280);
	assert.equal(fit2x.cssHeight, 960);
	assert.equal(fit2x.scale, 2);

	// Disabling Auto-resize Guest Display respects explicit fixed scale percentage
	const win31Fixed = resolveGuestCanvasScaleMode({
		osFamily: 'win31',
		presetKey: 'vibedos-win31',
		scaledMode: false,
		seamlessMode: false,
		autoResizeGuest: false,
		overflowsViewport: false,
	});
	assert.equal(win31Fixed, 'fixed');

	// Scaled Mode (Host+C) stretches to fill
	const win31Fill = resolveGuestCanvasScaleMode({
		osFamily: 'win31',
		presetKey: 'vibedos-win31',
		scaledMode: true,
		seamlessMode: false,
		autoResizeGuest: true,
		overflowsViewport: false,
	});
	assert.equal(win31Fill, 'fill');

	// Dynamic guests (WinXP/Win7/Win10) also use 'fit' when Auto-resize Guest Display is on
	// so the live canvas scales at 0 ms while Explorer/DWM finishes its VMMDev mode-set.
	const xpAutoResize = resolveGuestCanvasScaleMode({
		osFamily: 'winxp',
		presetKey: 'vibedos-winxp',
		scaledMode: false,
		seamlessMode: false,
		autoResizeGuest: true,
		overflowsViewport: false,
	});
	assert.equal(xpAutoResize, 'fit');

	// Dynamic guests stay 'fixed' at 1:1 when Auto-resize Guest Display is off and not overflowing.
	const xpManualZoom = resolveGuestCanvasScaleMode({
		osFamily: 'winxp',
		presetKey: 'vibedos-winxp',
		scaledMode: false,
		seamlessMode: false,
		autoResizeGuest: false,
		overflowsViewport: false,
	});
	assert.equal(xpManualZoom, 'fixed');

	// DOS (msdos, freedos, drdos) text mode supports dynamic text-row/col resize and 'fit' scaling.
	assert.equal(guestSupportsDynamicResize('dos', 'vibedos-drdos'), true);
	assert.equal(guestSupportsDynamicResize('other', 'drdos'), true);
	const dosFit = resolveGuestCanvasScaleMode({
		osFamily: 'dos',
		presetKey: 'vibedos-msdos',
		scaledMode: false,
		seamlessMode: false,
		autoResizeGuest: true,
		overflowsViewport: false,
	});
	assert.equal(dosFit, 'fit');
	const dosTextUpscale = computeGuestCanvasFit(1440, 900, 720, 400, dosFit);
	assert.equal(dosTextUpscale.allowScroll, false);
	assert.equal(dosTextUpscale.cssWidth, 1440);
	assert.equal(dosTextUpscale.cssHeight, 800);
});

test('guest resize hint delay is 0 ms for maximize/restore/drag-end and low-latency (~16 ms) during active resize', () => {
	assert.ok(GUEST_RESIZE_HINT_INTERVAL_MS >= 8 && GUEST_RESIZE_HINT_INTERVAL_MS <= 100);
	assert.equal(computeGuestResizeHintDelay(0, true), 0);
	assert.equal(computeGuestResizeHintDelay(10, true), 0);
	assert.equal(computeGuestResizeHintDelay(1000, false), GUEST_RESIZE_HINT_INTERVAL_MS);
	assert.equal(computeGuestResizeHintDelay(GUEST_RESIZE_HINT_INTERVAL_MS, false), GUEST_RESIZE_HINT_INTERVAL_MS);
	assert.equal(computeGuestResizeHintDelay(20, false), GUEST_RESIZE_HINT_INTERVAL_MS);
});

test('runtime.ts never steals iframe focus during interactive window resize (prevents Win 3.1 / classic VM resize drag abort)', async () => {
	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(
		src,
		/const focusVmDisplay = \(\): void => \{\s*if \(closed \|\| childDialogs\.hasOpen\(\) \|\| isWindowInteractivelyMovingOrResizing\(windowHandle\.element\)\) return;/
	);
	assert.match(
		src,
		/!activelyResizing &&\s*!isWindowInteractivelyMovingOrResizing\(winEl\) &&\s*windowHandle\.element\.classList\.contains\('is-focused'\)/
	);
	assert.match(
		src,
		/if \(wasInteractivelyResizing && !active\) \{[\s\S]*?applyDisplayScale\(true\);[\s\S]*?focusVmDisplay\(\);/
	);
});

test('computeGuestCanvasFit snaps 8x2 dynamic resize alignment slack to exact 1:1 pixels', () => {
	const snapped = computeGuestCanvasFit(1405, 703, 1400, 702, 'fit');
	assert.equal(snapped.scale, 1);
	assert.equal(snapped.cssWidth, 1400);
	assert.equal(snapped.cssHeight, 702);

	const upscaled = computeGuestCanvasFit(1280, 960, 640, 480, 'fit');
	assert.equal(upscaled.scale, 2);
	assert.equal(upscaled.cssWidth, 1280);
	assert.equal(upscaled.cssHeight, 960);
});

test('computeAlignedLaunchBounds guarantees 8x2 alignment and exact 1:1 viewport-to-guest parity across narrow, standard, and widescreen workareas', () => {
	const cases = [
		{
			name: 'widescreen 1920x1054 with boot sub-box 1280x760',
			guestWidth: 1280,
			guestHeight: 720,
			chromeWidth: 2,
			chromeHeight: 80,
			workarea: { left: 320, top: 147, width: 1280, height: 760 },
		},
		{
			name: 'standard 1366x742 with boot sub-box 1280x710',
			guestWidth: 1280,
			guestHeight: 720,
			chromeWidth: 2,
			chromeHeight: 80,
			workarea: { left: 43, top: 42, width: 1280, height: 710 },
		},
		{
			name: 'odd chrome height (real DOM offsetHeight - clientHeight = 81px)',
			guestWidth: 1280,
			guestHeight: 720,
			chromeWidth: 4,
			chromeHeight: 81,
			workarea: { left: 100, top: 50, width: 1200, height: 700 },
		},
		{
			name: 'narrow 900x600 workarea',
			guestWidth: 1280,
			guestHeight: 720,
			chromeWidth: 2,
			chromeHeight: 80,
			workarea: { left: 16, top: 42, width: 868, height: 568 },
		},
		{
			name: 'ultra-narrow 520x420 workarea below 640x480',
			guestWidth: 1280,
			guestHeight: 720,
			chromeWidth: 2,
			chromeHeight: 80,
			workarea: { left: 0, top: 26, width: 520, height: 420 },
		},
	];

	for (const c of cases) {
		const b = computeAlignedLaunchBounds({
			guestWidth: c.guestWidth,
			guestHeight: c.guestHeight,
			chromeWidth: c.chromeWidth,
			chromeHeight: c.chromeHeight,
			workarea: c.workarea,
			dynamicResize: true,
			margin: 0,
			minWidth: 420,
			minHeight: 320,
		});
		assert.equal(b.alignedGuestWidth % 8, 0, `${c.name}: width ${b.alignedGuestWidth} not %8`);
		assert.equal(b.alignedGuestHeight % 2, 0, `${c.name}: height ${b.alignedGuestHeight} not %2`);
		assert.equal(b.viewportWidth, b.alignedGuestWidth, `${c.name}: viewportWidth mismatch`);
		assert.equal(b.viewportHeight, b.alignedGuestHeight, `${c.name}: viewportHeight mismatch`);
		assert.equal(b.outerWidth, b.alignedGuestWidth + c.chromeWidth, `${c.name}: outerWidth mismatch`);
		assert.equal(b.outerHeight, b.alignedGuestHeight + c.chromeHeight, `${c.name}: outerHeight mismatch`);
		assert.ok(b.outerWidth <= c.workarea.width, `${c.name}: outerWidth overflow`);
		assert.ok(b.outerHeight <= c.workarea.height, `${c.name}: outerHeight overflow`);
		assert.ok(b.left >= c.workarea.left && b.left + b.outerWidth <= c.workarea.left + c.workarea.width, `${c.name}: horizontal clamp`);
		assert.ok(b.top >= c.workarea.top && b.top + b.outerHeight <= c.workarea.top + c.workarea.height, `${c.name}: vertical clamp`);
	}

	// Fixed-resolution guest keeps exact 1:1 native dimensions when space permits.
	const fixed = computeAlignedLaunchBounds({
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea: { left: 0, top: 26, width: 1280, height: 760 },
		dynamicResize: false,
		margin: 0,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(fixed.alignedGuestWidth, 640);
	assert.equal(fixed.alignedGuestHeight, 480);
	assert.equal(fixed.outerWidth, 642);
	assert.equal(fixed.outerHeight, 560);
});

test('WinXP dynamic launch opens at exact 1280x720 when chrome-padded boot box fits and never shrinks outer window on guest mode-set', async () => {
	// With chrome included in boot workarea (1280 + 2 by 720 + 80), 1280x720 lands 1:1 with zero clamp.
	const xpBounds = computeAlignedLaunchBounds({
		guestWidth: 1280,
		guestHeight: 720,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea: { left: 319, top: 153, width: 1282, height: 800 },
		dynamicResize: true,
		margin: 0,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(xpBounds.alignedGuestWidth, 1280);
	assert.equal(xpBounds.alignedGuestHeight, 720);
	assert.equal(xpBounds.outerWidth, 1282);
	assert.equal(xpBounds.outerHeight, 800);
	assert.equal(xpBounds.clamped, false);

	// Dynamic guests with auto-resize on never shrink the host outer window on onScreenSize.
	assert.equal(
		shouldSyncOuterWindowOnGuestResize({
			dynamicGuestResize: true,
			autoResizeGuest: true,
			userResizedWindow: false,
			maximized: false,
			fullscreen: false,
			seamless: false,
		}),
		false
	);
	// Fixed-resolution guests or manual zoom still sync the outer window to the guest.
	assert.equal(
		shouldSyncOuterWindowOnGuestResize({
			dynamicGuestResize: false,
			autoResizeGuest: true,
			userResizedWindow: false,
			maximized: false,
			fullscreen: false,
			seamless: false,
		}),
		true
	);
	assert.equal(
		shouldSyncOuterWindowOnGuestResize({
			dynamicGuestResize: true,
			autoResizeGuest: false,
			userResizedWindow: false,
			maximized: false,
			fullscreen: false,
			seamless: false,
		}),
		true
	);
	// User-resized, maximized, fullscreen, and seamless windows never snap outer bounds back.
	assert.equal(
		shouldSyncOuterWindowOnGuestResize({
			dynamicGuestResize: false,
			autoResizeGuest: false,
			userResizedWindow: true,
			maximized: false,
			fullscreen: false,
			seamless: false,
		}),
		false
	);

	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(src, /const maxW = Math\.min\(work\.width - 32, Math\.max\(1280, initGuest\.width\) \+ initChromeW\);/);
	assert.match(src, /const maxH = Math\.min\(work\.height - 32, Math\.max\(720, initGuest\.height\) \+ initChromeH\);/);
	assert.match(src, /const syncOuter = shouldSyncOuterWindowOnGuestResize\(/);
	assert.match(src, /applyDisplayScale\(!activelyResizing && !vpSizeChanged, vpW, vpH\);/);
	assert.match(src, /const lockedTarget = !userResizedWindow \? launchAlignedTarget : null;/);
	// Regression: never force 'fixed' while a resize is in flight or ping-pong on fallback modes.
	assert.doesNotMatch(src, /holdingPendingGuestResize/);
	assert.match(src, /aligned\.width !== lastGuestResizeW \|\| aligned\.height !== lastGuestResizeH/);
});

test('GuestResizeLoopGuard stops win31 1096x618 <-> 1024x768 ping-pong loop and preserves aspect lock', async () => {
	const guard = new GuestResizeLoopGuard();

	// 1. Initial automatic request for 1096x618 is allowed.
	assert.equal(guard.canAutoRequest(1096, 618, 1000), true);
	guard.recordRequest(1096, 618, 1000, false);

	// 2. Guest adopts 1096x618 -> not a revert.
	assert.equal(guard.matchesTarget(1096, 618, 1096, 618), true);
	assert.equal(guard.matchesTarget(1024, 768, 1096, 618), false);
	assert.equal(guard.recordGuestSize(1096, 618, 1200), false);

	// 3. Guest snaps back to 1024x768 -> detected as revert and target is blocked for backoff window.
	assert.equal(guard.recordGuestSize(1024, 768, 1400), true);
	assert.equal(guard.isBlocked(1096, 618, 1400), true);
	assert.equal(guard.canAutoRequest(1096, 618, 1400), false);
	assert.equal(guard.canAutoRequest(1096, 618, 1400 + GUEST_RESIZE_AUTO_COOLDOWN_MS + 100), false);
	assert.equal(guard.canAutoRequest(1096, 618, 1400 + GUEST_RESIZE_TARGET_BACKOFF_MS - 10), false);

	// 4. Rolling window caps automatic requests across different targets too.
	guard.reset();
	assert.equal(GUEST_RESIZE_MAX_AUTO_PER_WINDOW, 2);
	assert.equal(guard.canAutoRequest(1096, 618, 1000), true);
	guard.recordRequest(1096, 618, 1000, false);
	assert.equal(guard.canAutoRequest(1024, 768, 1000 + GUEST_RESIZE_AUTO_COOLDOWN_MS + 1), true);
	guard.recordRequest(1024, 768, 1000 + GUEST_RESIZE_AUTO_COOLDOWN_MS + 1, false);
	assert.equal(guard.canAutoRequest(1280, 720, 1000 + GUEST_RESIZE_AUTO_COOLDOWN_MS * 2 + 2), false);

	// 5. Explicit user action resets guard so Fit Guest Display still works immediately.
	guard.reset();
	assert.equal(guard.canAutoRequest(1096, 618, 5000), true);

	// 6. Aspect ratio stays locked when fitting 1024x768 inside 1096x618 viewport.
	const fit = computeGuestCanvasFit(1096, 618, 1024, 768, 'fit');
	assert.equal(fit.objectFit, 'contain');
	assert.equal(fit.cssHeight, 618);
	assert.equal(fit.cssWidth, 824);
	assert.ok(Math.abs(fit.cssWidth / fit.cssHeight - 1024 / 768) < 0.01);

	// 7. runtime.ts must never clear lastGuestResizeW/H or force immediate=true in keepBootTarget.
	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(src, /const revertedFromTarget =[\s\S]*?guestResizeGuard\.recordGuestSize\(native\.width, native\.height, now\);/);
	assert.match(src, /const matchedTarget = guestResizeGuard\.matchesTarget\(/);
	assert.match(src, /if \(keepBootTarget && launchAlignedTarget\) \{[\s\S]*?!revertedFromTarget &&[\s\S]*?guestResizeGuard\.canAutoRequest\(launchAlignedTarget\.width, launchAlignedTarget\.height, now\)/);
	assert.doesNotMatch(src, /if \(keepBootTarget && launchAlignedTarget\) \{[\s\S]{0,200}lastGuestResizeW = 0;/);
	assert.doesNotMatch(src, /scheduleGuestResizeHint\(launchAlignedTarget\.width, launchAlignedTarget\.height, true\);/);
});

test('rejected or reverted dynamic guest target snaps outer window to actual guest mode with zero black bars', async () => {
	// Normal dynamic auto-resize still keeps host outer window steady while mode-set is pending.
	assert.equal(
		shouldSyncOuterWindowOnGuestResize({
			dynamicGuestResize: true,
			autoResizeGuest: true,
			userResizedWindow: false,
			maximized: false,
			fullscreen: false,
			seamless: false,
			targetRejected: false,
		}),
		false
	);

	// When a dynamic guest (e.g. Win3.1) rejects or reverts 1096x618 back to 1024x768 or 864x638,
	// snap the outer window to the guest's actual size so there are zero black bars and no scale-down.
	assert.equal(
		shouldSyncOuterWindowOnGuestResize({
			dynamicGuestResize: true,
			autoResizeGuest: true,
			userResizedWindow: false,
			maximized: false,
			fullscreen: false,
			seamless: false,
			targetRejected: true,
		}),
		true
	);

	// User-resized, maximized, fullscreen, and seamless windows still stay locked even on rejection.
	for (const locked of ['userResizedWindow', 'maximized', 'fullscreen', 'seamless']) {
		assert.equal(
			shouldSyncOuterWindowOnGuestResize({
				dynamicGuestResize: true,
				autoResizeGuest: true,
				userResizedWindow: locked === 'userResizedWindow',
				maximized: locked === 'maximized',
				fullscreen: locked === 'fullscreen',
				seamless: locked === 'seamless',
				targetRejected: true,
			}),
			false,
			`${locked} must not auto-snap outer bounds on targetRejected`
		);
	}

	// Snapped viewport matches actual guest mode 1:1 (zero letterbox/pillarbox bars).
	for (const [gw, gh] of [[1096, 618], [1024, 768], [864, 638]]) {
		const fit = computeGuestCanvasFit(gw, gh, gw, gh, 'fit');
		assert.equal(fit.scale, 1, `${gw}x${gh} should render 1:1`);
		assert.equal(fit.cssWidth, gw);
		assert.equal(fit.cssHeight, gh);
	}

	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(src, /let targetRejected = revertedFromTarget;/);
	assert.match(src, /!targetRejected &&\s*launchAlignedTarget !== null/);
	assert.match(src, /syncWindowToGuest\(true, true, targetRejected\);/);
	assert.match(src, /snapBoundsToGuestSize\(actual\.width, actual\.height, false, false\);/);
});

test('getDefaultPresetDisplaySize enforces deterministic preset resolutions across all 20 Windows presets', () => {
	const cases = [
		['win31', 'vibedos-win101', 640, 350],
		['win31', 'vibedos-win203', 640, 480],
		['win31', 'vibedos-win30', 800, 600],
		['win31', 'vibedos-win31', 1024, 768],
		['win95', 'vibedos-win95', 1024, 768],
		['win98', 'vibedos-win98', 1024, 768],
		['win98', 'vibedos-winme', 640, 480],
		['winxp', 'vibedos-winnt31', 640, 480],
		['winxp', 'vibedos-winnt35', 1024, 768],
		['winxp', 'vibedos-winnt4', 1024, 768],
		['win2k', 'vibedos-win2k', 1024, 768],
		['win2k', 'vibedos-win2k-smp', 1024, 768],
		['winxp', 'vibedos-winxp', 1024, 768],
		['win2k', 'vibedos-winxp-x64', 1024, 768],
		['other', 'vibedos-reactos', 1024, 768],
		['win10', 'vibedos-tinyvista', 800, 600],
		['win10', 'vibedos-tiny7', 1024, 768],
		['win10', 'vibedos-tiny81', 1024, 768],
		['win10', 'vibedos-tiny10', 1024, 768],
		['win10', 'vibedos-tiny11', 1024, 768],
	];
	for (const [osFamily, presetKey, expectedW, expectedH] of cases) {
		assert.deepEqual(
			getDefaultPresetDisplaySize(osFamily, presetKey),
			{ width: expectedW, height: expectedH },
			`${presetKey} expected ${expectedW}x${expectedH}`
		);
	}
	// 1024x768 fits 1:1 without clamping on a 1920x1080 workarea.
	const work = { left: 0, top: 26, width: 1920, height: 1054 };
	const bootBox = {
		left: Math.round((work.width - (1280 + 2)) / 2),
		top: work.top + Math.round((work.height - (768 + 80)) / 2),
		width: 1280 + 2,
		height: 768 + 80,
	};
	const aligned = computeAlignedLaunchBounds({
		guestWidth: 1024,
		guestHeight: 768,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea: bootBox,
		dynamicResize: true,
		margin: 0,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(aligned.alignedGuestWidth, 1024);
	assert.equal(aligned.alignedGuestHeight, 768);
	assert.equal(aligned.clamped, false);
});

test('computeAspectLockedWindowBounds grows proportionally on edge-only widen/heighten with zero snap-back', () => {
	// 1280x800 screen with 26px top panel and 48px bottom dock => 726px usable height
	const workarea = resolveDockAwareWorkarea({
		viewportWidth: 1280,
		viewportHeight: 800,
		cssTop: 26,
		cssRight: 0,
		cssBottom: 0,
		cssLeft: 0,
		topPanelHeight: 26,
		bottomDockHeight: 48,
	});
	assert.equal(workarea.top, 26);
	assert.equal(workarea.bottom, 48);
	assert.equal(workarea.height, 726);

	// 1. Edge-only widen on 640x480 (4:3) by +160px: height grows proportionally to 600 (zero snap-back!)
	const widened = computeAspectLockedWindowBounds({
		viewportWidth: 800,
		viewportHeight: 480,
		prevViewportWidth: 640,
		prevViewportHeight: 480,
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 100,
		currentTop: 100,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(widened.viewportWidth, 800);
	assert.equal(widened.viewportHeight, 600);
	assert.ok(widened.top + widened.outerHeight <= workarea.top + workarea.height);

	// 2. Edge-only widen beyond workarea height clamps proportionally above bottom dock (maxGuestH=646 => 861x646)
	const widenClamped = computeAspectLockedWindowBounds({
		viewportWidth: 1040,
		viewportHeight: 480,
		prevViewportWidth: 640,
		prevViewportHeight: 480,
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 100,
		currentTop: 100,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(widenClamped.viewportHeight, 646);
	assert.equal(widenClamped.viewportWidth, 861);
	assert.ok(widenClamped.viewportWidth > 640);
	assert.ok(widenClamped.top + widenClamped.outerHeight <= workarea.top + workarea.height);

	// 3. Edge-only heighten on 640x480 (4:3) by +120px: width grows proportionally to 800
	const heightened = computeAspectLockedWindowBounds({
		viewportWidth: 640,
		viewportHeight: 600,
		prevViewportWidth: 640,
		prevViewportHeight: 480,
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 100,
		currentTop: 60,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(heightened.viewportWidth, 800);
	assert.equal(heightened.viewportHeight, 600);
	assert.ok(heightened.top + heightened.outerHeight <= workarea.top + workarea.height);

	// 4. Corner shrink and corner grow preserve aspect ratio cleanly within workarea
	const cornerShrink = computeAspectLockedWindowBounds({
		viewportWidth: 500,
		viewportHeight: 380,
		prevViewportWidth: 640,
		prevViewportHeight: 480,
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 100,
		currentTop: 100,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(cornerShrink.viewportWidth, 500);
	assert.equal(cornerShrink.viewportHeight, 375);

	const cornerGrow = computeAspectLockedWindowBounds({
		viewportWidth: 800,
		viewportHeight: 620,
		prevViewportWidth: 640,
		prevViewportHeight: 480,
		guestWidth: 640,
		guestHeight: 480,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 100,
		currentTop: 40,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(cornerGrow.viewportWidth, 800);
	assert.equal(cornerGrow.viewportHeight, 600);
	assert.ok(cornerGrow.top + cornerGrow.outerHeight <= workarea.top + workarea.height);
});

test('resolveDockAwareWorkarea reserves top panel and bottom dock and keeps 1280x800 VM windows above dock', async () => {
	const work = resolveDockAwareWorkarea({
		viewportWidth: 1280,
		viewportHeight: 800,
		cssTop: 26,
		cssRight: 0,
		cssBottom: 0,
		cssLeft: 0,
		topPanelHeight: 26,
		bottomDockHeight: 48,
	});
	assert.deepEqual(work, { top: 26, right: 0, bottom: 48, left: 0, width: 1280, height: 726 });

	// Sanity cap prevents a broken full-height element from collapsing the workarea.
	const capped = resolveDockAwareWorkarea({
		viewportWidth: 1280,
		viewportHeight: 800,
		cssTop: 26,
		cssRight: 0,
		cssBottom: 0,
		cssLeft: 0,
		topPanelHeight: 26,
		bottomDockHeight: 790,
	});
	assert.equal(capped.bottom, Math.floor(800 * 0.35));
	assert.ok(capped.height > 400);

	// Launching a large guest (1024x768) on 1280x800 with bottom dock clamps strictly above dock.
	const launch = computeAlignedLaunchBounds({
		guestWidth: 1024,
		guestHeight: 768,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea: work,
		dynamicResize: false,
		margin: 0,
		minWidth: 420,
		minHeight: 320,
	});
	assert.ok(launch.top >= work.top);
	assert.ok(launch.top + launch.outerHeight <= work.top + work.height);

	// runtime.ts must separate move (vo-xfwm-moving) from resize (vo-xfwm-resizing) and pass prevViewportWidth/Height.
	const { readFileSync } = await import('node:fs');
	const src = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(src, /const isWindowInteractivelyResizing = \(winEl: HTMLElement\): boolean =>\s*winEl\.classList\.contains\('vo-xfwm-resizing'\);/);
	assert.match(src, /prevViewportWidth:\s*prevVpW,\s*prevViewportHeight:\s*prevVpH,/);
	assert.match(src, /if \(!immediate && isWindowInteractivelyMovingOrResizing\(windowHandle\.element\)\)/);
	assert.match(src, /resolveDockAwareWorkarea\(/);
});

test('computeAspectLockedWindowBounds never grows wince211 height (+21px) or snaps back on shrink drag', () => {
	const workarea = { left: 0, top: 27, width: 1280, height: 724 };
	// wince211 is 320x200 (1.6:1); with minOuter 420x320 and chrome 2x80, minGuest is 418x240.
	const wince211Shrink = computeAspectLockedWindowBounds({
		viewportWidth: 418,
		viewportHeight: 240,
		prevViewportWidth: 418,
		prevViewportHeight: 261,
		guestWidth: 320,
		guestHeight: 200,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 200,
		currentTop: 100,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(wince211Shrink.viewportWidth, 418);
	assert.equal(wince211Shrink.viewportHeight, 240, 'wince211 shrink drag must not grow height back to 261');
	assert.equal(wince211Shrink.outerHeight, 320);

	// Repeated min-size clamp with no delta must also stay at 240.
	const wince211Clamp = computeAspectLockedWindowBounds({
		viewportWidth: 418,
		viewportHeight: 240,
		guestWidth: 320,
		guestHeight: 200,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 200,
		currentTop: 100,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(wince211Clamp.viewportHeight, 240);

	// wince100 (480x240, 2.0:1) shrink width from 480 to 418 must not snap width back up to 480.
	const wince100Shrink = computeAspectLockedWindowBounds({
		viewportWidth: 418,
		viewportHeight: 240,
		prevViewportWidth: 480,
		prevViewportHeight: 240,
		guestWidth: 480,
		guestHeight: 240,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea,
		currentLeft: 200,
		currentTop: 100,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(wince100Shrink.viewportWidth, 418);
	assert.equal(wince100Shrink.viewportHeight, 240);
});

test('shouldAutoSnapFixedGuestWindow eliminates ReactOS 962x724 side pillarbox bars after workarea clamp', async () => {
	// Native ReactOS (1024x768, 4:3) computed against transient 1280x800 (top=0, bottom=0) yields 962x800.
	const transient = computeClampedWindowBounds({
		guestWidth: 1024,
		guestHeight: 768,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea: { left: 0, top: 0, width: 1280, height: 800 },
		margin: 0,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(transient.outerWidth, 962);
	assert.equal(transient.outerHeight, 800);

	// desktop.ts clamps height to 724 (top=27, bottom=49) while keeping width 962 -> inner vp 960x644 (51px side bars).
	assert.equal(
		shouldAutoSnapFixedGuestWindow({
			dynamicGuestResize: guestSupportsDynamicResize('reactos', 'vibedos-reactos'),
			autoResizeGuest: true,
			scaledMode: false,
			seamlessMode: false,
			fullscreen: false,
			maximized: false,
			userResizedWindow: false,
			activelyResizing: false,
			viewportWidth: 960,
			viewportHeight: 644,
			guestWidth: 1024,
			guestHeight: 768,
		}),
		true
	);

	const snapped = computeAspectLockedWindowBounds({
		viewportWidth: 960,
		viewportHeight: 644,
		guestWidth: 1024,
		guestHeight: 768,
		chromeWidth: 2,
		chromeHeight: 80,
		workarea: { left: 0, top: 27, width: 962, height: 724 },
		currentLeft: 181,
		currentTop: 27,
		minWidth: 420,
		minHeight: 320,
	});
	assert.equal(snapped.changed, true);
	assert.equal(snapped.viewportWidth, 859);
	assert.equal(snapped.viewportHeight, 644);
	assert.equal(snapped.outerWidth, 861);
	assert.equal(snapped.outerHeight, 724);

	// Once snapped to 859x644, no redundant snap triggers.
	assert.equal(
		shouldAutoSnapFixedGuestWindow({
			dynamicGuestResize: false,
			autoResizeGuest: true,
			scaledMode: false,
			seamlessMode: false,
			fullscreen: false,
			maximized: false,
			userResizedWindow: false,
			activelyResizing: false,
			viewportWidth: 859,
			viewportHeight: 644,
			guestWidth: 1024,
			guestHeight: 768,
		}),
		false
	);

	// Dynamic guests, user-resized, maximized, fullscreen, seamless, and active drags must not auto-snap.
	for (const override of [
		{ dynamicGuestResize: true },
		{ autoResizeGuest: false },
		{ scaledMode: true },
		{ seamlessMode: true },
		{ fullscreen: true },
		{ maximized: true },
		{ userResizedWindow: true },
		{ activelyResizing: true },
	]) {
		assert.equal(
			shouldAutoSnapFixedGuestWindow({
				dynamicGuestResize: false,
				autoResizeGuest: true,
				scaledMode: false,
				seamlessMode: false,
				fullscreen: false,
				maximized: false,
				userResizedWindow: false,
				activelyResizing: false,
				viewportWidth: 960,
				viewportHeight: 644,
				guestWidth: 1024,
				guestHeight: 768,
				...override,
			}),
			false
		);
	}

	const { readFileSync } = await import('node:fs');
	const desktopSrc = readFileSync(new URL('../desktop.ts', import.meta.url), 'utf8');
	const runtimeSrc = readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.match(desktopSrc, /vibeos:workarea-clamped/);
	assert.match(runtimeSrc, /addEventListener\('vibeos:workarea-clamped', onWorkareaClamped\)/);
	assert.match(runtimeSrc, /removeEventListener\('vibeos:workarea-clamped', onWorkareaClamped\)/);
});
