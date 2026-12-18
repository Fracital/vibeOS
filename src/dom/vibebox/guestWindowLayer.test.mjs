import assert from 'node:assert/strict';
import { test } from 'node:test';

const { GuestWindowLayer, classifyGuestWindow, guestWindowRects, planGuestWindows } = await import('./guestWindowLayer.ts');

function createMockLayerDom() {
	function makeElement(tagName) {
		const classSet = new Set();
		const el = {
			tagName: tagName.toUpperCase(),
			ownerDocument: doc,
			parentNode: null,
			children: [],
			style: {},
			dataset: {},
			title: '',
			width: 0,
			height: 0,
			_className: '',
			_drawCalls: [],
			_clearCalls: [],
			get firstChild() {
				return this.children[0] ?? null;
			},
			get nextSibling() {
				if (!this.parentNode) return null;
				const idx = this.parentNode.children.indexOf(this);
				return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
			},
			get className() {
				return this._className;
			},
			set className(val) {
				classSet.clear();
				for (const part of String(val).split(/\s+/)) {
					if (part) classSet.add(part);
				}
				this._className = [...classSet].join(' ');
			},
			classList: {
				toggle(name, force) {
					const enable = force === undefined ? !classSet.has(name) : Boolean(force);
					if (enable) classSet.add(name);
					else classSet.delete(name);
					el._className = [...classSet].join(' ');
					return enable;
				},
				contains(name) {
					return classSet.has(name);
				},
			},
			appendChild(child) {
				if (child.parentNode && child.parentNode.children) {
					const idx = child.parentNode.children.indexOf(child);
					if (idx >= 0) child.parentNode.children.splice(idx, 1);
				}
				child.parentNode = this;
				this.children.push(child);
				return child;
			},
			removeChild(child) {
				const idx = this.children.indexOf(child);
				if (idx >= 0) this.children.splice(idx, 1);
				child.parentNode = null;
				return child;
			},
			remove() {
				if (this.parentNode) this.parentNode.removeChild(this);
			},
			getContext(kind) {
				if (kind !== '2d') return null;
				return {
					clearRect(...args) {
						el._clearCalls.push(args);
					},
					drawImage(...args) {
						el._drawCalls.push(args);
					},
				};
			},
		};
		return el;
	}

	const doc = {
		createElement(tag) {
			return makeElement(tag);
		},
	};
	const container = doc.createElement('div');
	return { doc, container };
}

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

test('GuestWindowLayer snaps Shell_TrayWnd, Progman/WorkerW, Explorer, and maximized programs instantly across Win3.1/95/98/XP/7/10/11', () => {
	const editions = [
		{ name: 'Win3.1', tbH: 0, desktopClass: 'Progman', desktopTitle: 'Program Manager', explorerClass: 'WFS_Frame' },
		{ name: 'Win95', tbH: 28, desktopClass: 'Progman', desktopTitle: 'Program Manager', explorerClass: 'ExploreWClass' },
		{ name: 'Win98', tbH: 28, desktopClass: 'Progman', desktopTitle: 'Program Manager', explorerClass: 'CabinetWClass' },
		{ name: 'WinXP', tbH: 30, desktopClass: 'Progman', desktopTitle: 'Program Manager', explorerClass: 'ExploreWClass' },
		{ name: 'Win7', tbH: 40, desktopClass: 'WorkerW', desktopTitle: '', explorerClass: 'CabinetWClass' },
		{ name: 'Win10', tbH: 40, desktopClass: 'WorkerW', desktopTitle: '', explorerClass: 'CabinetWClass' },
		{ name: 'Win11', tbH: 48, desktopClass: 'WorkerW', desktopTitle: '', explorerClass: 'CabinetWClass' },
	];

	for (const ed of editions) {
		const { doc, container } = createMockLayerDom();
		const layer = new GuestWindowLayer(container);
		const srcInitial = doc.createElement('canvas');
		srcInitial.width = 800;
		srcInitial.height = 600;

		const oldWorkH = 600 - ed.tbH;
		const initialWindows = [
			win(10, 0, 0, 800, oldWorkH, { className: ed.explorerClass, title: 'Explorer', maximized: true, active: true }),
			win(11, 0, 0, 800, oldWorkH, { className: 'Notepad', title: 'Untitled - Notepad', maximized: false }),
			win(12, 80, 60, 320, 220, { className: 'SciCalc', title: 'Calculator', maximized: false }),
		];
		if (ed.tbH > 0) {
			initialWindows.push(win(20, 0, 600 - ed.tbH, 800, ed.tbH, { className: 'Shell_TrayWnd', title: '' }));
		}
		initialWindows.push(win(30, 0, 0, 800, 600, { className: ed.desktopClass, title: ed.desktopTitle }));

		layer.update(initialWindows, 800, 600, srcInitial);
		assert.equal(classifyGuestWindow(initialWindows[initialWindows.length - 1]), 'desktop', ed.name);

		// Grow to 1440x900 while guest RAM still reports old 800x600 window rects.
		const srcGrown = doc.createElement('canvas');
		srcGrown.width = 1440;
		srcGrown.height = 900;
		layer.update(initialWindows, 1440, 900, srcGrown);

		const newWorkH = 900 - ed.tbH;
		assert.deepEqual(
			{ x: layer.getRect(30).x, y: layer.getRect(30).y, w: layer.getRect(30).width, h: layer.getRect(30).height },
			{ x: 0, y: 0, w: 1440, h: 900 },
			`${ed.name} desktop host must snap to full 1440x900`
		);
		if (ed.tbH > 0) {
			const tb = layer.getRect(20);
			assert.deepEqual(
				{ x: tb.x, y: tb.y, w: tb.width, h: tb.height },
				{ x: 0, y: 900 - ed.tbH, w: 1440, h: ed.tbH },
				`${ed.name} Shell_TrayWnd must snap to bottom of 1440x900`
			);
			const tbCanvas = layer.getCanvas(20);
			assert.equal(tbCanvas.width, 1440);
			assert.equal(tbCanvas.height, ed.tbH);
			assert.deepEqual(tbCanvas._drawCalls[tbCanvas._drawCalls.length - 1], [
				srcGrown,
				0,
				900 - ed.tbH,
				1440,
				ed.tbH,
				0,
				0,
				1440,
				ed.tbH,
			]);
		}
		// Explicitly maximized Explorer and implicitly full-work-area Notepad both snap to exact work area.
		for (const hwnd of [10, 11]) {
			const r = layer.getRect(hwnd);
			assert.deepEqual(
				{ x: r.x, y: r.y, w: r.width, h: r.height },
				{ x: 0, y: 0, w: 1440, h: newWorkH },
				`${ed.name} maximized hwnd ${hwnd} must snap to (0, 0, 1440, ${newWorkH})`
			);
			const c = layer.getCanvas(hwnd);
			assert.equal(c.width, 1440);
			assert.equal(c.height, newWorkH);
			assert.equal(c._drawCalls[c._drawCalls.length - 1][0], srcGrown);
		}
		// Non-maximized Calculator keeps its size and immediately re-blits from the new framebuffer.
		assert.deepEqual(
			{ x: layer.getRect(12).x, y: layer.getRect(12).y, w: layer.getRect(12).width, h: layer.getRect(12).height },
			{ x: 80, y: 60, w: 320, h: 220 }
		);
		const calcCanvas = layer.getCanvas(12);
		assert.equal(calcCanvas._drawCalls[calcCanvas._drawCalls.length - 1][0], srcGrown);

		// Shrink via paint() directly before next guest window poll: 1440x900 -> 640x480.
		const srcShrunk = doc.createElement('canvas');
		srcShrunk.width = 640;
		srcShrunk.height = 480;
		layer.paint(srcShrunk);

		const shrunkWorkH = 480 - ed.tbH;
		assert.deepEqual(
			{ x: layer.getRect(30).x, y: layer.getRect(30).y, w: layer.getRect(30).width, h: layer.getRect(30).height },
			{ x: 0, y: 0, w: 640, h: 480 },
			`${ed.name} paint() resize must snap desktop to 640x480`
		);
		if (ed.tbH > 0) {
			assert.deepEqual(
				{ x: layer.getRect(20).x, y: layer.getRect(20).y, w: layer.getRect(20).width, h: layer.getRect(20).height },
				{ x: 0, y: 480 - ed.tbH, w: 640, h: ed.tbH },
				`${ed.name} paint() resize must snap Shell_TrayWnd to bottom of 640x480`
			);
		}
		assert.deepEqual(
			{ x: layer.getRect(10).x, y: layer.getRect(10).y, w: layer.getRect(10).width, h: layer.getRect(10).height },
			{ x: 0, y: 0, w: 640, h: shrunkWorkH },
			`${ed.name} paint() resize must snap maximized program to (0, 0, 640, ${shrunkWorkH})`
		);

		layer.clear();
	}
});
