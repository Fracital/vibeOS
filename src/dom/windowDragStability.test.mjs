import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.endsWith('.css')) {
			return { format: 'module', source: 'export default "";', shortCircuit: true };
		}
		return next(url, context);
	},
});

const {
	computeRestoreDragOrigin,
	isDragButtonReleased,
	isWindowInteractivelyMovingOrResizing,
	resolveDragEventPoint,
	xfwmSnap,
} = await import('./xfwmBehavior.ts');

test('resolveDragEventPoint: avoids double-offsetting parent events during iframe drags', () => {
	const hostWindow = /** @type {Window} */ ({ name: 'host' });
	const iframeWindow = /** @type {Window} */ ({ name: 'iframe' });
	const iframeDoc = /** @type {Document} */ ({ name: 'iframeDoc' });
	const hostPoint = (event) => ({ x: event.clientX, y: event.clientY });
	const childPoint = (event) => ({ x: event.clientX + 240, y: event.clientY + 120 });

	// Event from inside the iframe translates by the iframe rect offset.
	const fromIframe = resolveDragEventPoint(
		{ clientX: 50, clientY: 30, view: iframeWindow },
		iframeWindow,
		hostWindow,
		iframeDoc,
		childPoint,
		hostPoint,
	);
	assert.deepEqual(fromIframe, { x: 290, y: 150 });

	// Once the desktop shield or vo-dragging class catches the pointer on the host
	// window, parent-space coordinates must NOT have the iframe offset added again.
	const fromHost = resolveDragEventPoint(
		{ clientX: 290, clientY: 150, view: hostWindow },
		iframeWindow,
		hostWindow,
		iframeDoc,
		childPoint,
		hostPoint,
	);
	assert.deepEqual(fromHost, { x: 290, y: 150 });

	// Same-window drags always use the supplied point converter.
	const sameWindow = resolveDragEventPoint(
		{ clientX: 400, clientY: 200, view: hostWindow },
		hostWindow,
		hostWindow,
		null,
		hostPoint,
		hostPoint,
	);
	assert.deepEqual(sameWindow, { x: 400, y: 200 });

	// Non-finite coordinates are rejected so bogus pointer events cannot teleport windows.
	assert.equal(
		resolveDragEventPoint(
			{ clientX: Number.NaN, clientY: 100, view: hostWindow },
			hostWindow,
			hostWindow,
			null,
			hostPoint,
			hostPoint,
		),
		null,
	);
	assert.equal(
		resolveDragEventPoint(
			{ clientX: 100, clientY: Number.POSITIVE_INFINITY, view: iframeWindow },
			iframeWindow,
			hostWindow,
			iframeDoc,
			childPoint,
			hostPoint,
		),
		null,
	);
});

test('computeRestoreDragOrigin: keeps unmaximized window anchored under the pointer', () => {
	const result = computeRestoreDragOrigin({
		startX: 480,
		startY: 38,
		currentX: 486,
		currentY: 44,
		startLeft: 0,
		startTop: 26,
		beforeWidth: 1920,
		afterWidth: 800,
		afterHeight: 600,
		speed: 1,
	});
	// Grab ratio was 480 / 1920 = 0.25, so restored window left sits at 486 - 200 = 286.
	assert.equal(result.anchorX, 286);
	// grabY was 38 - 26 = 12, so restored window top sits at 44 - 12 = 32.
	assert.equal(result.anchorY, 32);
	// Applying dx * speed = 6 to startLeft/startTop lands exactly on anchorX/anchorY.
	assert.equal(result.startLeft + (486 - 480) * 1, 286);
	assert.equal(result.startTop + (44 - 38) * 1, 32);

	// Clamps out-of-range ratios and deep grabY (e.g. Alt+drag from bottom of maximized window).
	const clamped = computeRestoreDragOrigin({
		startX: 2400,
		startY: 980,
		currentX: 1000,
		currentY: 500,
		startLeft: 0,
		startTop: 26,
		beforeWidth: 1920,
		afterWidth: 640,
		afterHeight: 480,
		speed: 1.5,
	});
	assert.equal(clamped.anchorX, 1000 - 640);
	assert.equal(clamped.anchorY, 500 - 479);
	assert.equal(clamped.startLeft + (1000 - 2400) * 1.5, clamped.anchorX);
	assert.equal(clamped.startTop + (500 - 980) * 1.5, clamped.anchorY);
});

test('xfwmSnap: ignores zero-sized and non-finite geometry without teleporting', () => {
	const area = { x: 0, y: 26, width: 1280, height: 694 };
	const other = { x: 300, y: 100, width: 400, height: 300 };

	// Zero width/height must not snap to area.width - 0.
	assert.deepEqual(
		xfwmSnap({ x: 1275, y: 200, width: 0, height: 0 }, { x: 500, y: 200, width: 0, height: 0 }, area, [other]),
		{ x: 1275, y: 200 },
	);

	// Non-finite other rects are ignored.
	assert.deepEqual(
		xfwmSnap(
			{ x: 500, y: 200, width: 640, height: 480 },
			{ x: 490, y: 200, width: 640, height: 480 },
			area,
			[{ x: Number.NaN, y: 100, width: 400, height: 300 }],
		),
		{ x: 500, y: 200 },
	);
});

test('isWindowInteractivelyMovingOrResizing and isDragButtonReleased: guard drag state accurately', () => {
	const makeEl = (classes) => ({
		classList: {
			contains: (name) => classes.includes(name),
		},
	});
	assert.equal(isWindowInteractivelyMovingOrResizing(makeEl(['vo-window'])), false);
	assert.equal(isWindowInteractivelyMovingOrResizing(makeEl(['vo-window', 'vo-xfwm-moving'])), true);
	assert.equal(isWindowInteractivelyMovingOrResizing(makeEl(['vo-window', 'vo-xfwm-resizing'])), true);

	// Left-click drag stops if left button (bit 1) is released, even if right button (bit 2) is held.
	assert.equal(isDragButtonReleased({ pointerType: 'mouse', buttons: 1 }, 0), false);
	assert.equal(isDragButtonReleased({ pointerType: 'mouse', buttons: 2 }, 0), true);
	assert.equal(isDragButtonReleased({ pointerType: 'mouse', buttons: 0 }, 0), true);

	// Right-click drag tracks bit 2.
	assert.equal(isDragButtonReleased({ pointerType: 'mouse', buttons: 2 }, 2), false);
	assert.equal(isDragButtonReleased({ pointerType: 'mouse', buttons: 1 }, 2), true);

	// Touch/pen drags are not terminated by mouse button bitmasks.
	assert.equal(isDragButtonReleased({ pointerType: 'touch', buttons: 0 }, 0), false);
});

test('desktop.ts and runtime.ts: wire iframe drag shield, pointercancel cleanup, and resize locks', () => {
	const desktopSrc = fs.readFileSync(new URL('./desktop.ts', import.meta.url), 'utf8');
	const runtimeSrc = fs.readFileSync(new URL('./vibebox/runtime.ts', import.meta.url), 'utf8');

	// Immediate vo-dragging on pointerdown before 3px threshold so VM iframes cannot steal events.
	const startMoveIdx = desktopSrc.indexOf('const startMove =');
	const applyMoveIdx = desktopSrc.indexOf('const applyMove =', startMoveIdx);
	assert.ok(startMoveIdx > 0 && applyMoveIdx > startMoveIdx);
	const startMoveHeader = desktopSrc.slice(startMoveIdx, applyMoveIdx);
	assert.ok(startMoveHeader.includes("document.body.classList.add('vo-dragging')"));
	assert.ok(startMoveHeader.includes('activePointerOpStop?.()'));

	// pointercancel must never be ignored for mouse drags with buttons & 1 held.
	assert.equal(desktopSrc.includes('if(current.pointerType === \'mouse\' && (current.buttons & 1) !== 0)return;'), false);

	// Titlebar icon must not trigger native HTML5 drag-and-drop.
	assert.ok(desktopSrc.includes('titleIcon.draggable = false;'));

	// Programmatic geometry updates must not overwrite active drag/resize.
	assert.ok(desktopSrc.includes('if(maximized || closed || isWindowInteractivelyMovingOrResizing(element))return;'));
	assert.ok(runtimeSrc.includes('if (isWindowInteractivelyMovingOrResizing(winEl))'));
});
