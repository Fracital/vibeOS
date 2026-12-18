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
			}
		}
		return next(specifier, context);
	},
});

function createMockClassList(el) {
	const set = new Set();
	const sync = () => {
		el._className = [...set].join(' ');
	};
	return {
		add(...names) {
			for (const n of names) {
				if (n) set.add(n);
			}
			sync();
		},
		remove(...names) {
			for (const n of names) set.delete(n);
			sync();
		},
		contains(name) {
			return set.has(name);
		},
		toggle(name, force) {
			const enable = force === undefined ? !set.has(name) : Boolean(force);
			if (enable) set.add(name);
			else set.delete(name);
			sync();
			return enable;
		},
		setFromString(val) {
			set.clear();
			for (const part of String(val).split(/\s+/)) {
				if (part) set.add(part);
			}
			sync();
		},
	};
}

function createMockDom() {
	function makeElement(tagName) {
		const listeners = new Map();
		const el = {
			tagName: tagName.toUpperCase(),
			ownerDocument: doc,
			parentNode: null,
			get parentElement() {
				return this.parentNode;
			},
			get isConnected() {
				return this.parentNode !== null;
			},
			children: [],
			get firstChild() {
				return this.children[0] ?? null;
			},
			get nextSibling() {
				if (!this.parentNode || !this.parentNode.children) return null;
				const idx = this.parentNode.children.indexOf(this);
				return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
			},
			style: {},
			dataset: {},
			width: 0,
			height: 0,
			_className: '',
			_lastImageData: null,
			_drawCalls: [],
			get className() {
				return this._className;
			},
			set className(val) {
				this.classList.setFromString(val);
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
				if (this.parentNode && this.parentNode.children) {
					const idx = this.parentNode.children.indexOf(this);
					if (idx >= 0) this.parentNode.children.splice(idx, 1);
				}
				this.parentNode = null;
			},
			contains(other) {
				if (other === this) return true;
				for (const c of this.children) {
					if (c === other || (typeof c.contains === 'function' && c.contains(other))) {
						return true;
					}
				}
				return false;
			},
			addEventListener(type, fn) {
				let list = listeners.get(type);
				if (!list) {
					list = [];
					listeners.set(type, list);
				}
				list.push(fn);
			},
			removeEventListener(type, fn) {
				const list = listeners.get(type);
				if (!list) return;
				const idx = list.indexOf(fn);
				if (idx >= 0) list.splice(idx, 1);
			},
			dispatchEvent(type, ev = {}) {
				const list = listeners.get(type) ?? [];
				for (const fn of [...list]) {
					fn({ type, preventDefault() {}, stopPropagation() {}, ...ev });
				}
			},
			getBoundingClientRect() {
				return { left: 0, top: 0, width: 1024, height: 768 };
			},
			closest() {
				return null;
			},
			getContext(kind) {
				if (kind !== '2d') return null;
				return {
					imageSmoothingEnabled: true,
					putImageData(imgData, dx, dy) {
						el._lastImageData = {
							width: imgData.width,
							height: imgData.height,
							data: new Uint8ClampedArray(imgData.data),
							dx,
							dy,
						};
					},
					drawImage(...args) {
						el._drawCalls.push(args);
					},
					clearRect() {},
				};
			},
		};
		el.classList = createMockClassList(el);
		return el;
	}

	const doc = {
		activeElement: null,
		createElement(tag) {
			return makeElement(tag);
		},
	};

	const container = doc.createElement('div');
	container.className = 'vibebox-screen';
	const baseCanvas = doc.createElement('canvas');
	baseCanvas.className = 'vibebox-canvas';
	baseCanvas.width = 1024;
	baseCanvas.height = 768;
	container.appendChild(baseCanvas);

	return { doc, container, baseCanvas };
}

function makeFramebuffer(width, height) {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			data[i] = x & 0xff;
			data[i + 1] = y & 0xff;
			data[i + 2] = ((x + y) >> 1) & 0xff;
			data[i + 3] = 128; // Non-255 source alpha to verify forceOpaque removes alpha bleed
		}
	}
	return { data, width, height };
}

const {
	COMPOSITOR_Z_BASE,
	COMPOSITOR_Z_SHELL_OVERLAY,
	COMPOSITOR_Z_WINDOW_MAX,
	COMPOSITOR_Z_WINDOW_MIN,
	WindowCompositorLayer,
	blitNativeWindowRegion,
	clipRectToBounds,
} = await import('./windowCompositorLayer.ts');

test('single-canvas mode has zero overhead when no iframe windows are open', () => {
	const { container, baseCanvas } = createMockDom();
	const compositor = new WindowCompositorLayer({ container, baseCanvas });

	assert.equal(baseCanvas.style.zIndex, String(COMPOSITOR_Z_BASE));
	assert.equal(compositor.isCompositingActive(), false);

	compositor.syncNativeWindows([
		{ id: '1', bounds: { x: 40, y: 40, width: 400, height: 300 }, title: 'Notepad' },
		{ id: '2', bounds: { x: 120, y: 80, width: 500, height: 350 }, title: 'Explorer' },
	]);
	compositor.syncShellOverlay({ taskbarHeight: 40 });
	compositor.compositeFrame(makeFramebuffer(1024, 768));

	// Zero per-window canvases and zero shell overlay canvas in single-canvas mode.
	assert.equal(compositor.getNativeCanvasCount(), 0);
	assert.equal(compositor.getShellOverlayCanvas(), null);
	assert.equal(container.children.length, 1);
	assert.equal(compositor.getZOrder().length, 2);

	compositor.dispose();
});

test('native window raised above iframe window updates unified zIndex and DOM z-index', () => {
	const { doc, container, baseCanvas } = createMockDom();
	const focusEvents = [];
	const compositor = new WindowCompositorLayer({
		container,
		baseCanvas,
		callbacks: {
			onFocusNative: (id) => focusEvents.push(`native:${id}`),
			onFocusIframe: (id) => focusEvents.push(`iframe:${id}`),
		},
	});

	compositor.syncNativeWindows([
		{ id: 'notepad-1', bounds: { x: 50, y: 50, width: 420, height: 320 }, title: 'Notepad' },
	]);

	// Mount an Electron overlay layer with an iframe window inside it.
	const overlay = doc.createElement('div');
	overlay.className = 'vbe-overlay-layer';
	overlay.dataset.electronWindowsOverlay = 'true';
	overlay.style.zIndex = '40';
	const iframeEl = doc.createElement('div');
	iframeEl.className = 'vbe-win';
	overlay.appendChild(iframeEl);
	container.appendChild(overlay);

	compositor.registerIframe({
		id: 'vscode-1',
		element: iframeEl,
		bounds: { x: 100, y: 60, width: 640, height: 480 },
	});

	// Overlay stacking context must be flattened so native canvases and iframe windows interleave.
	assert.equal(overlay.style.zIndex, 'auto');
	assert.equal(compositor.isCompositingActive(), true);

	// Initially iframe is above native because it was registered last.
	let stack = compositor.getZOrder();
	let nativeEntry = stack.find((e) => e.id === 'notepad-1');
	let iframeEntry = stack.find((e) => e.id === 'vscode-1');
	assert.ok(nativeEntry && iframeEntry);
	assert.ok(iframeEntry.zIndex > nativeEntry.zIndex);
	assert.equal(iframeEl.style.zIndex, String(iframeEntry.zIndex));

	// Raise native window above iframe via focusNative().
	assert.equal(compositor.focusNative('notepad-1'), true);
	stack = compositor.getZOrder();
	nativeEntry = stack.find((e) => e.id === 'notepad-1');
	iframeEntry = stack.find((e) => e.id === 'vscode-1');
	assert.ok(nativeEntry.zIndex > iframeEntry.zIndex);
	assert.ok(nativeEntry.zIndex >= COMPOSITOR_Z_WINDOW_MIN && nativeEntry.zIndex <= COMPOSITOR_Z_WINDOW_MAX);

	const nativeCanvas = compositor.getNativeWindowCanvas('notepad-1');
	assert.ok(nativeCanvas);
	assert.equal(nativeCanvas.style.zIndex, String(nativeEntry.zIndex));
	assert.equal(iframeEl.style.zIndex, String(iframeEntry.zIndex));
	assert.deepEqual(focusEvents, ['native:notepad-1']);

	compositor.dispose();
});

test('iframe window raised above native window via focusIframe and pointerdown', () => {
	const { doc, container, baseCanvas } = createMockDom();
	const focusEvents = [];
	const compositor = new WindowCompositorLayer({
		container,
		baseCanvas,
		callbacks: {
			onFocusNative: (id) => focusEvents.push(`native:${id}`),
			onFocusIframe: (id) => focusEvents.push(`iframe:${id}`),
		},
	});

	const iframeEl = doc.createElement('div');
	iframeEl.className = 'vbe-win';
	container.appendChild(iframeEl);

	compositor.registerIframe({
		id: 'claude-1',
		element: iframeEl,
		bounds: { x: 80, y: 40, width: 600, height: 420 },
	});
	compositor.syncNativeWindows([
		{ id: 'explorer-1', bounds: { x: 20, y: 20, width: 500, height: 360 }, title: 'Explorer' },
	]);

	// New native window opened after iframe starts on top.
	let stack = compositor.getZOrder();
	assert.equal(stack[stack.length - 1].id, 'explorer-1');

	// Clicking iframe raises it above native window.
	iframeEl.dispatchEvent('pointerdown');
	stack = compositor.getZOrder();
	const iframeEntry = stack.find((e) => e.id === 'claude-1');
	const nativeEntry = stack.find((e) => e.id === 'explorer-1');
	assert.ok(iframeEntry.zIndex > nativeEntry.zIndex);
	assert.equal(iframeEl.style.zIndex, String(iframeEntry.zIndex));
	assert.deepEqual(focusEvents, ['iframe:claude-1']);

	// Clicking the native window canvas raises it back above the iframe.
	const nativeCanvas = compositor.getNativeWindowCanvas('explorer-1');
	assert.ok(nativeCanvas);
	nativeCanvas.dispatchEvent('pointerdown');
	stack = compositor.getZOrder();
	assert.equal(stack[stack.length - 1].id, 'explorer-1');
	assert.deepEqual(focusEvents, ['iframe:claude-1', 'native:explorer-1']);

	compositor.dispose();
});

test('taskbar, Start Menu, Search Flyout, and Tray Flyout ALWAYS composite strictly above both native and iframe windows (z >= 950)', () => {
	const { doc, container, baseCanvas } = createMockDom();
	const compositor = new WindowCompositorLayer({ container, baseCanvas });

	const iframeEl = doc.createElement('div');
	container.appendChild(iframeEl);
	compositor.registerIframe({
		id: 'vscode-1',
		element: iframeEl,
		bounds: { x: 0, y: 0, width: 1024, height: 728 },
	});
	compositor.syncNativeWindows([
		{ id: 'taskmgr-1', bounds: { x: 100, y: 100, width: 480, height: 360 }, title: 'Task Manager' },
	]);
	compositor.syncShellOverlay({ taskbarHeight: 40 });
	compositor.compositeFrame(makeFramebuffer(1024, 768));

	const shellCanvas = compositor.getShellOverlayCanvas();
	assert.ok(shellCanvas, 'shell overlay canvas must exist when compositing is active');
	const shellZ = Number(shellCanvas.style.zIndex);
	assert.ok(shellZ >= 950, `expected shell zIndex >= 950, got ${shellZ}`);
	assert.equal(shellZ, COMPOSITOR_Z_SHELL_OVERLAY);

	// Taskbar-only mode positions shell canvas strictly over the bottom 40px strip.
	assert.equal(shellCanvas.style.top, '728px');
	assert.equal(shellCanvas.style.height, '40px');

	// Verify shell overlay stays strictly above both native and iframe even after 1200 focus toggles.
	for (let i = 0; i < 600; i++) {
		compositor.focusNative('taskmgr-1');
		compositor.focusIframe('vscode-1');
	}
	for (const entry of compositor.getZOrder()) {
		assert.ok(entry.zIndex >= COMPOSITOR_Z_WINDOW_MIN);
		assert.ok(entry.zIndex <= COMPOSITOR_Z_WINDOW_MAX);
		assert.ok(shellZ > entry.zIndex, `shell z (${shellZ}) must exceed window z (${entry.zIndex})`);
	}

	// Opening Start Menu with explicit popupRects keeps taskbar at bottom strip and floats
	// ONLY the exact Start Menu rect on a dedicated z=950 popup canvas (never full-screen!).
	compositor.syncShellOverlay({
		taskbarHeight: 40,
		startOpen: true,
		popupRects: [{ x: 0, y: 248, width: 410, height: 480 }],
	});
	compositor.compositeFrame(makeFramebuffer(1024, 768));
	assert.equal(shellCanvas.style.top, '728px');
	assert.equal(shellCanvas.style.height, '40px');
	assert.equal(Number(shellCanvas.style.zIndex), COMPOSITOR_Z_SHELL_OVERLAY);

	let popups = compositor.getShellPopupCanvases();
	assert.equal(popups.length, 1);
	assert.equal(popups[0].style.left, '0px');
	assert.equal(popups[0].style.top, '248px');
	assert.equal(popups[0].style.width, '410px');
	assert.equal(popups[0].style.height, '480px');
	assert.equal(Number(popups[0].style.zIndex), COMPOSITOR_Z_SHELL_OVERLAY);

	// Opening Start Menu WITHOUT explicit popupRects computes a tight default rect (never full-screen 1024x768).
	compositor.syncShellOverlay({ taskbarHeight: 40, startOpen: true });
	compositor.compositeFrame(makeFramebuffer(1024, 768));
	assert.equal(shellCanvas.style.top, '728px');
	assert.equal(shellCanvas.style.height, '40px');
	popups = compositor.getShellPopupCanvases();
	assert.equal(popups.length, 1);
	assert.ok(parseInt(popups[0].style.width, 10) < 1024, 'default Start Menu popup must not cover full width');
	assert.ok(parseInt(popups[0].style.height, 10) < 768, 'default Start Menu popup must not cover full height');
	assert.equal(Number(popups[0].style.zIndex), COMPOSITOR_Z_SHELL_OVERLAY);

	// Closing Start Menu and opening Search Flyout keeps taskbar strip + tight Search popup at z=950.
	compositor.syncShellOverlay({ taskbarHeight: 40, startOpen: false, searchOpen: true });
	compositor.compositeFrame(makeFramebuffer(1024, 768));
	assert.equal(shellCanvas.style.top, '728px');
	assert.equal(shellCanvas.style.height, '40px');
	popups = compositor.getShellPopupCanvases();
	assert.equal(popups.length, 1);
	assert.ok(parseInt(popups[0].style.width, 10) < 1024);
	assert.equal(Number(popups[0].style.zIndex), COMPOSITOR_Z_SHELL_OVERLAY);

	// Closing Search Flyout removes all popup canvases (0 orphans) while keeping taskbar strip at z=950.
	compositor.syncShellOverlay({ taskbarHeight: 40, startOpen: false, searchOpen: false });
	compositor.compositeFrame(makeFramebuffer(1024, 768));
	assert.equal(shellCanvas.style.top, '728px');
	assert.equal(shellCanvas.style.height, '40px');
	assert.equal(compositor.getShellPopupCanvases().length, 0);
	assert.equal(
		container.children.filter((c) => c.classList.contains('vbc-shell-popup-canvas')).length,
		0
	);
	assert.equal(Number(shellCanvas.style.zIndex), COMPOSITOR_Z_SHELL_OVERLAY);

	compositor.dispose();
});

test('window resize, move, minimize, restore, and close leave zero orphan canvas elements', () => {
	const { doc, container, baseCanvas } = createMockDom();
	const compositor = new WindowCompositorLayer({ container, baseCanvas });
	const fb = makeFramebuffer(1024, 768);

	const iframeEl = doc.createElement('div');
	container.appendChild(iframeEl);
	compositor.registerIframe({
		id: 'cursor-1',
		element: iframeEl,
		bounds: { x: 10, y: 10, width: 640, height: 480 },
	});
	compositor.syncShellOverlay({ taskbarHeight: 40 });
	compositor.syncNativeWindows([
		{ id: 'win-a', bounds: { x: 20, y: 30, width: 300, height: 200 } },
		{ id: 'win-b', bounds: { x: 200, y: 150, width: 320, height: 240 } },
	]);
	compositor.compositeFrame(fb);

	assert.equal(compositor.getNativeCanvasCount(), 2);
	const countNativeCanvasesInDom = () =>
		container.children.filter((c) => c.classList.contains('vbc-native-win-canvas')).length;
	assert.equal(countNativeCanvasesInDom(), 2);

	// Move & resize win-a: canvas updates in place without creating duplicates.
	compositor.syncNativeWindows([
		{ id: 'win-a', bounds: { x: 85, y: 95, width: 410, height: 260 } },
		{ id: 'win-b', bounds: { x: 200, y: 150, width: 320, height: 240 } },
	]);
	compositor.compositeFrame(fb);
	const canvasA = compositor.getNativeWindowCanvas('win-a');
	assert.ok(canvasA);
	assert.equal(canvasA.style.left, '85px');
	assert.equal(canvasA.style.top, '95px');
	assert.equal(canvasA.style.width, '410px');
	assert.equal(canvasA.style.height, '260px');
	assert.equal(canvasA.width, 410);
	assert.equal(canvasA.height, 260);
	assert.equal(countNativeCanvasesInDom(), 2);

	// Minimize win-b: its canvas is immediately removed from the DOM (no orphan).
	compositor.syncNativeWindows([
		{ id: 'win-a', bounds: { x: 85, y: 95, width: 410, height: 260 } },
		{ id: 'win-b', bounds: { x: 200, y: 150, width: 320, height: 240 }, minimized: true },
	]);
	assert.equal(compositor.getNativeWindowCanvas('win-b'), null);
	assert.equal(compositor.getNativeCanvasCount(), 1);
	assert.equal(countNativeCanvasesInDom(), 1);

	// Restore win-b: canvas is recreated cleanly.
	compositor.syncNativeWindows([
		{ id: 'win-a', bounds: { x: 85, y: 95, width: 410, height: 260 } },
		{ id: 'win-b', bounds: { x: 200, y: 150, width: 320, height: 240 }, minimized: false },
	]);
	assert.ok(compositor.getNativeWindowCanvas('win-b'));
	assert.equal(countNativeCanvasesInDom(), 2);

	// Close win-a: removed from zOrder and DOM immediately.
	compositor.syncNativeWindows([
		{ id: 'win-b', bounds: { x: 200, y: 150, width: 320, height: 240 } },
	]);
	assert.equal(compositor.getNativeWindowCanvas('win-a'), null);
	assert.equal(compositor.getZOrder().some((e) => e.id === 'win-a'), false);
	assert.equal(countNativeCanvasesInDom(), 1);

	// Close last iframe: compositor deactivates and removes ALL dynamic canvases (native + shell + popups).
	compositor.syncShellOverlay({
		taskbarHeight: 40,
		startOpen: true,
		popupRects: [{ x: 0, y: 248, width: 410, height: 480 }],
	});
	compositor.compositeFrame(fb);
	assert.equal(compositor.getShellPopupCanvases().length, 1);

	compositor.unregisterIframe('cursor-1');
	assert.equal(compositor.isCompositingActive(), false);
	assert.equal(compositor.getNativeCanvasCount(), 0);
	assert.equal(compositor.getShellOverlayCanvas(), null);
	assert.equal(compositor.getShellPopupCanvases().length, 0);
	assert.equal(countNativeCanvasesInDom(), 0);
	assert.equal(
		container.children.filter((c) => c.classList.contains('vbc-shell-overlay-canvas')).length,
		0
	);
	assert.equal(
		container.children.filter((c) => c.classList.contains('vbc-shell-popup-canvas')).length,
		0
	);

	compositor.dispose();
});

test('blitNativeWindowRegion clips cleanly and copies 1:1 RGBA pixels with zero alpha bleed', () => {
	const { doc } = createMockDom();
	const target = doc.createElement('canvas');
	const fb = makeFramebuffer(64, 48);

	// Region extending slightly past right/bottom edge must be clipped cleanly.
	const clipped = clipRectToBounds({ x: 50, y: 40, width: 30, height: 20 }, 64, 48);
	assert.deepEqual(clipped, { x: 50, y: 40, width: 14, height: 8 });

	const res = blitNativeWindowRegion(fb, { x: 50, y: 40, width: 30, height: 20 }, target, {
		forceOpaque: true,
	});
	assert.equal(res.blitted, true);
	assert.deepEqual(res.clipped, { x: 50, y: 40, width: 14, height: 8 });
	assert.equal(target.width, 14);
	assert.equal(target.height, 8);
	assert.ok(target._lastImageData);
	assert.equal(target._lastImageData.width, 14);
	assert.equal(target._lastImageData.height, 8);

	// Top-left pixel of blitted region corresponds to (50, 40) in source framebuffer with alpha forced to 255.
	assert.equal(target._lastImageData.data[0], 50);
	assert.equal(target._lastImageData.data[1], 40);
	assert.equal(target._lastImageData.data[2], (50 + 40) >> 1);
	assert.equal(target._lastImageData.data[3], 255);

	// Bottom-right pixel corresponds to (63, 47) with alpha forced to 255.
	const lastPx = (14 * 8 - 1) * 4;
	assert.equal(target._lastImageData.data[lastPx], 63);
	assert.equal(target._lastImageData.data[lastPx + 1], 47);
	assert.equal(target._lastImageData.data[lastPx + 2], (63 + 47) >> 1);
	assert.equal(target._lastImageData.data[lastPx + 3], 255);
});

const { GuestWindowLayer } = await import('./guestWindowLayer.ts');

test('GuestWindowLayer instant resize snaps Shell_TrayWnd, Progman, and maximized programs across Win3.1/95/98/XP/7/10/11', () => {
	const editions = [
		{ name: 'Win3.1', tbH: 0, desktopClass: 'Program Manager' },
		{ name: 'Win95', tbH: 28, desktopClass: 'Progman' },
		{ name: 'Win98', tbH: 28, desktopClass: 'Progman' },
		{ name: 'WinXP', tbH: 30, desktopClass: 'Progman' },
		{ name: 'Win7', tbH: 40, desktopClass: 'WorkerW' },
		{ name: 'Win10', tbH: 40, desktopClass: 'WorkerW' },
		{ name: 'Win11', tbH: 48, desktopClass: 'WorkerW' },
	];

	for (const ed of editions) {
		const { doc } = createMockDom();
		const overlay = doc.createElement('div');
		const layer = new GuestWindowLayer(overlay);
		const src800 = doc.createElement('canvas');
		src800.width = 800;
		src800.height = 600;

		const oldWorkH = 600 - ed.tbH;
		const windows = [
			{
				hwnd: 101,
				parent: 0,
				owner: 0,
				x: 0,
				y: 0,
				width: 800,
				height: oldWorkH,
				clientX: 0,
				clientY: 0,
				clientWidth: 800,
				clientHeight: oldWorkH,
				zOrder: 0,
				depth: 0,
				visible: true,
				minimized: false,
				maximized: true,
				popup: false,
				child: false,
				active: true,
				style: 0,
				exStyle: 0,
				title: 'File Explorer',
				className: 'CabinetWClass',
			},
			...(ed.tbH > 0
				? [
						{
							hwnd: 102,
							parent: 0,
							owner: 0,
							x: 0,
							y: 600 - ed.tbH,
							width: 800,
							height: ed.tbH,
							clientX: 0,
							clientY: 600 - ed.tbH,
							clientWidth: 800,
							clientHeight: ed.tbH,
							zOrder: 1,
							depth: 0,
							visible: true,
							minimized: false,
							maximized: false,
							popup: false,
							child: false,
							active: false,
							style: 0,
							exStyle: 0,
							title: '',
							className: 'Shell_TrayWnd',
						},
					]
				: []),
			{
				hwnd: 103,
				parent: 0,
				owner: 0,
				x: 0,
				y: 0,
				width: 800,
				height: 600,
				clientX: 0,
				clientY: 0,
				clientWidth: 800,
				clientHeight: 600,
				zOrder: 2,
				depth: 0,
				visible: true,
				minimized: false,
				maximized: false,
				popup: false,
				child: false,
				active: false,
				style: 0,
				exStyle: 0,
				title: 'Program Manager',
				className: ed.desktopClass,
			},
		];

		layer.update(windows, 800, 600, src800);

		const src1280 = doc.createElement('canvas');
		src1280.width = 1280;
		src1280.height = 720;
		layer.update(windows, 1280, 720, src1280);

		const desktop = layer.getRect(103);
		assert.deepEqual(
			{ x: desktop.x, y: desktop.y, w: desktop.width, h: desktop.height },
			{ x: 0, y: 0, w: 1280, h: 720 },
			`${ed.name} desktop canvas must snap to 1280x720`
		);
		if (ed.tbH > 0) {
			const tb = layer.getRect(102);
			assert.deepEqual(
				{ x: tb.x, y: tb.y, w: tb.width, h: tb.height },
				{ x: 0, y: 720 - ed.tbH, w: 1280, h: ed.tbH },
				`${ed.name} Shell_TrayWnd canvas must snap to (0, ${720 - ed.tbH}, 1280, ${ed.tbH})`
			);
			const tbCanvas = layer.getCanvas(102);
			assert.equal(tbCanvas._drawCalls[tbCanvas._drawCalls.length - 1][0], src1280);
		}
		const maxWin = layer.getRect(101);
		assert.deepEqual(
			{ x: maxWin.x, y: maxWin.y, w: maxWin.width, h: maxWin.height },
			{ x: 0, y: 0, w: 1280, h: 720 - ed.tbH },
			`${ed.name} maximized program must snap to exact work area`
		);
		const maxCanvas = layer.getCanvas(101);
		assert.equal(maxCanvas._drawCalls[maxCanvas._drawCalls.length - 1][0], src1280);

		layer.clear();
	}
});
