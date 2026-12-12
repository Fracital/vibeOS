import assert from 'node:assert/strict';
import { test } from 'node:test';

const { guestWindowRects, planGuestWindows } = await import('./guestWindowLayer.ts');

function win(hwnd, x, y, width, height, extra = {}) {
	return {
		hwnd,
		x,
		y,
		width,
		height,
		depth: 0,
		visible: true,
		minimized: false,
		active: false,
		title: '',
		className: '',
		...extra,
	};
}

test('rects keep visible top-level windows, clip them and stack front first', () => {
	const list = [
		win(1, 559, 518, 186, 69, { className: 'tooltips_class32' }),
		win(2, 0, 0, 0, 0),
		win(3, -2, 572, 804, 30, { className: 'Shell_TrayWnd' }),
		win(4, 10, 10, 50, 50, { visible: false }),
		win(5, 10, 10, 50, 50, { depth: 1 }),
		win(6, 0, 0, 800, 600, { className: 'Progman', active: true }),
	];
	const rects = guestWindowRects(list, 800, 600);
	assert.deepEqual(
		rects.map((r) => [r.hwnd, r.x, r.y, r.width, r.height, r.z]),
		[
			[1, 559, 518, 186, 69, 5],
			[3, 0, 572, 800, 28, 3],
			[6, 0, 0, 800, 600, 1],
		]
	);
});

test('plan creates, updates and removes by hwnd', () => {
	const a = guestWindowRects([win(1, 0, 0, 10, 10), win(2, 5, 5, 10, 10)], 100, 100);
	const prev = new Map(a.map((r) => [r.hwnd, r]));
	const b = guestWindowRects([win(2, 6, 5, 10, 10), win(3, 0, 0, 20, 20)], 100, 100);
	const plan = planGuestWindows(prev, b);
	assert.deepEqual(
		plan.create.map((r) => r.hwnd),
		[3]
	);
	assert.deepEqual(
		plan.update.map((r) => r.hwnd),
		[2]
	);
	assert.deepEqual(plan.remove, [1]);
	assert.deepEqual(planGuestWindows(new Map(b.map((r) => [r.hwnd, r])), b), { create: [], update: [], remove: [] });
});
