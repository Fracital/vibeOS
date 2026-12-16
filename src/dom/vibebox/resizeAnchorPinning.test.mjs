import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeDesktopResizeBounds, computeGuestAutoResizeTarget, computeGuestCanvasFit } from './windowSizing.ts';
import { computeElectronResizeBounds } from './electronWindowsBridge.ts';

test('computeDesktopResizeBounds pins opposite anchor edge on all 8 edges including min-size and workarea clamps', () => {
	const start = { left: 200, top: 120, width: 640, height: 480 };
	const anchorRight = start.left + start.width;
	const anchorBottom = start.top + start.height;
	const workarea = { left: 0, top: 26, right: 0, bottom: 0 };
	const edges = ['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
	const deltas = [
		[0, 0],
		[80, 60],
		[-120, -90],
		[900, 900],
		[-1500, -1500],
		[2000, -2000],
		[-2000, 2000],
	];

	for (const edge of edges) {
		for (const [dx, dy] of deltas) {
			const next = computeDesktopResizeBounds({
				edge,
				...start,
				dx,
				dy,
				minWidth: 420,
				minHeight: 320,
				workarea,
				viewportWidth: 1280,
				viewportHeight: 800,
			});
			if (edge.includes('left')) {
				assert.equal(next.left + next.width, anchorRight, `${edge} dx=${dx} dy=${dy} drifted right anchor`);
			} else {
				assert.equal(next.left, start.left, `${edge} dx=${dx} dy=${dy} drifted left anchor`);
			}
			if (edge.includes('top')) {
				assert.equal(next.top + next.height, anchorBottom, `${edge} dx=${dx} dy=${dy} drifted bottom anchor`);
			} else {
				assert.equal(next.top, start.top, `${edge} dx=${dx} dy=${dy} drifted top anchor`);
			}
			assert.ok(next.width >= 420, `${edge} width below min`);
			assert.ok(next.height >= 320, `${edge} height below min`);
		}
	}
});

test('computeElectronResizeBounds pins opposite anchor edge on all 8 edges and does not snap partially off-screen windows', () => {
	const start = { x: -40, y: 80, width: 600, height: 420 };
	const anchorRight = start.x + start.width;
	const anchorBottom = start.y + start.height;
	const dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
	const deltas = [
		[0, 0],
		[10, 10],
		[-10, -10],
		[1000, 1000],
		[-1000, -1000],
	];

	for (const dir of dirs) {
		for (const [dx, dy] of deltas) {
			const next = computeElectronResizeBounds(start, dir, dx, dy, 1280, 720, 40, 360, 240);
			if (dir.includes('w')) {
				assert.equal(next.x + next.width, anchorRight, `${dir} dx=${dx} dy=${dy} drifted right anchor`);
			} else {
				assert.equal(next.x, start.x, `${dir} dx=${dx} dy=${dy} drifted left anchor`);
			}
			if (dir.includes('n')) {
				assert.equal(next.y + next.height, anchorBottom, `${dir} dx=${dx} dy=${dy} drifted bottom anchor`);
			} else {
				assert.equal(next.y, start.y, `${dir} dx=${dx} dy=${dy} drifted top anchor`);
			}
			assert.ok(next.width >= 360, `${dir} width below min`);
			assert.ok(next.height >= 240, `${dir} height below min`);
		}
	}
});

test('runtime.ts adjustWindowSize never clamps already-positioned windows into centered boot sub-box and guards native viewport sync', () => {
	const src = fs.readFileSync(new URL('./runtime.ts', import.meta.url), 'utf8');
	assert.ok(src.includes('let syncingNativeWinViewport = false;'), 'syncNativeWinViewportSize re-entrancy guard present');
	assert.ok(
		src.includes('if (syncingNativeWinViewport || isWindowInteractivelyMovingOrResizing(winEl))'),
		'adjustWindowSize skips during native viewport sync and interactive resize'
	);
	assert.ok(
		!src.includes('const targetWork = isAuto ? getWindowedBootWorkarea(work) : work;'),
		'adjustWindowSize must not clamp existing window position into centered boot sub-box'
	);
	assert.ok(
		src.includes('const windowResizeClassObserver = new MutationObserver'),
		'runtime.ts flushes debounced guest resize cleanly on interactive drag-end'
	);
	assert.ok(
		src.includes('if (isVibeNativeHost() || closed || fullscreenMode || seamlessMode || windowHandle.isMaximized()) return;'),
		'onHostWindowResize skips virtual slot clamping in native GTK4 host'
	);
});

test('desktop.ts box_resize and moveResize preserve pinned resize bounds and active resize guard', () => {
	const src = fs.readFileSync(new URL('../desktop.ts', import.meta.url), 'utf8');
	assert.ok(
		src.includes('element.style.width = box.style.width;') &&
			src.includes('element.style.left = box.style.left;'),
		'box_resize applies pinned outline bounds directly without positionInsideDesktop drift'
	);
	assert.ok(
		src.includes("const activeClass = mode === 'move' ? 'vo-xfwm-moving' : 'vo-xfwm-resizing';"),
		'moveResize sets interactive move/resize class while active'
	);
});

test('nativeSession.ts avoids competing un-debounced ResizeObserver inside runtime.ts viewport', () => {
	const src = fs.readFileSync(
		new URL('../../../rust/crates/vibe-box/ui-js/shims/nativeSession.ts', import.meta.url),
		'utf8'
	);
	assert.ok(
		src.includes("Boolean(container.closest('.vibebox-viewport'))"),
		'nativeSession defers to runtime.ts viewportResizeObserver when hosted inside .vibebox-viewport'
	);
});

test('guest resolution rounding fits cleanly inside user-dragged viewport without window movement', () => {
	const target = computeGuestAutoResizeTarget(1025, 761);
	assert.deepEqual(target, { width: 1024, height: 760 });
	const fit = computeGuestCanvasFit(1025, 761, target.width, target.height, 'fit');
	assert.ok(fit.cssWidth <= 1025 && fit.cssHeight <= 761);
	assert.equal(fit.allowScroll, false);
});
