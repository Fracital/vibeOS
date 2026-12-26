import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { Win32HtmlRenderer } = await import('./htmlRenderer.ts');
const { createKernelDesktop } = await import('./kernelDesktop.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem, WS_CHILD } = await import('./win32Hle.ts');

function createInstrumentedDom() {
	const counters = {
		styleSetProperty: 0,
		styleGetPropertyValue: 0,
		closestCalls: 0,
		clientDimReads: 0,
		classListToggle: 0,
	};

	class TrackedStyle {
		constructor() {
			this.map = new Map();
		}
		getPropertyValue(prop) {
			counters.styleGetPropertyValue++;
			return this.map.get(prop) ?? '';
		}
		setProperty(prop, val) {
			counters.styleSetProperty++;
			this.map.set(prop, String(val));
		}
	}

	class FakeClassList {
		constructor(el) {
			this.el = el;
			this.set = new Set();
		}
		syncFromString(str) {
			this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
		}
		syncToString() {
			this.el._className = [...this.set].join(' ');
		}
		add(...names) {
			for (const n of names) if (n) this.set.add(n);
			this.syncToString();
		}
		remove(...names) {
			for (const n of names) this.set.delete(n);
			this.syncToString();
		}
		contains(name) {
			return this.set.has(name);
		}
		toggle(name, force) {
			counters.classListToggle++;
			if (force === undefined) {
				if (this.set.has(name)) {
					this.set.delete(name);
					this.syncToString();
					return false;
				}
				this.set.add(name);
				this.syncToString();
				return true;
			}
			if (force) this.set.add(name);
			else this.set.delete(name);
			this.syncToString();
			return Boolean(force);
		}
	}

	class FakeElement {
		constructor(doc, tagName) {
			this.ownerDocument = doc;
			this.tagName = tagName.toUpperCase();
			this.children = [];
			this.parentNode = null;
			this.style = new TrackedStyle();
			this.dataset = {};
			this._className = '';
			this.classList = new FakeClassList(this);
			this.listeners = new Map();
			this.attributes = new Map();
			this.textContent = '';
			this.tabIndex = 0;
			this.width = 0;
			this.height = 0;
			this._clientWidth = 1024;
			this._clientHeight = 768;
		}
		get clientWidth() {
			counters.clientDimReads++;
			return this._clientWidth;
		}
		get clientHeight() {
			counters.clientDimReads++;
			return this._clientHeight;
		}
		get className() {
			return this._className;
		}
		set className(val) {
			this._className = String(val || '');
			this.classList.syncFromString(this._className);
		}
		appendChild(child) {
			if (child.parentNode) child.remove();
			child.parentNode = this;
			this.children.push(child);
			return child;
		}
		append(...nodes) {
			for (const n of nodes) this.appendChild(n);
		}
		insertBefore(child, ref) {
			if (child.parentNode) child.remove();
			const idx = ref ? this.children.indexOf(ref) : -1;
			child.parentNode = this;
			if (idx >= 0) this.children.splice(idx, 0, child);
			else this.children.push(child);
			return child;
		}
		remove() {
			if (!this.parentNode) return;
			const idx = this.parentNode.children.indexOf(this);
			if (idx >= 0) this.parentNode.children.splice(idx, 1);
			this.parentNode = null;
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, new Set());
			this.listeners.get(type).add(fn);
		}
		removeEventListener(type, fn) {
			this.listeners.get(type)?.delete(fn);
		}
		setAttribute(k, v) {
			this.attributes.set(k, String(v));
		}
		focus() {}
		contains(node) {
			if (node === this) return true;
			for (const c of this.children) {
				if (c.contains && c.contains(node)) return true;
			}
			return false;
		}
		closest() {
			counters.closestCalls++;
			return null;
		}
		querySelector() {
			return null;
		}
		querySelectorAll() {
			return [];
		}
		getBoundingClientRect() {
			return { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 };
		}
		getContext() {
			return null;
		}
	}

	class FakeDocument {
		constructor() {
			this.head = new FakeElement(this, 'head');
			this.activeElement = null;
			this.listeners = new Map();
		}
		createElement(tag) {
			return new FakeElement(this, tag);
		}
		createElementNS(_ns, tag) {
			return new FakeElement(this, tag);
		}
		createTextNode(text) {
			const n = new FakeElement(this, '#text');
			n.textContent = text;
			return n;
		}
		getElementById() {
			return null;
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, new Set());
			this.listeners.get(type).add(fn);
		}
		removeEventListener(type, fn) {
			this.listeners.get(type)?.delete(fn);
		}
	}

	const doc = new FakeDocument();
	const container = doc.createElement('div');
	return { doc, container, counters };
}

function makeControl(hwnd, parentHwnd, className, text, left, top, width, height, extra = {}) {
	return {
		hwnd,
		parentHwnd,
		className,
		isStandardControl: true,
		text,
		rect: { left, top, right: left + width, bottom: top + height },
		clientRect: { left: 0, top: 0, right: width, bottom: height },
		style: WS_CHILD | 0x10000000,
		exStyle: 0,
		controlId: hwnd & 0xfff,
		visible: true,
		enabled: true,
		menu: null,
		children: [],
		...extra,
	};
}

function makeExplorerTree(buttonText = 'Start', includeSecondCtrl = true) {
	const children = [
		makeControl(0x2001, 0x1000, 'BUTTON', buttonText, 2, 2, 54, 24),
	];
	if (includeSecondCtrl) {
		children.push(makeControl(0x2002, 0x1000, 'STATIC', '12:00 PM', 960, 4, 60, 20));
	}
	return {
		windows: [
			{
				hwnd: 0x1000,
				parentHwnd: 0,
				className: 'Shell_TrayWnd',
				isStandardControl: false,
				text: '',
				rect: { left: 0, top: 0, right: 1024, bottom: 30 },
				clientRect: { left: 0, top: 0, right: 1024, bottom: 30 },
				style: 0x96000000,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
				menu: null,
				children,
			},
			{
				hwnd: 0x1004,
				parentHwnd: 0,
				className: 'CabinetWClass',
				isStandardControl: false,
				text: 'My Computer',
				rect: { left: 40, top: 40, right: 640, bottom: 440 },
				clientRect: { left: 0, top: 0, right: 600, bottom: 400 },
				style: 0x10cf0000,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
				menu: {
					hmenu: 0x3000,
					items: [{ id: 1, text: '&File', flags: 0 }],
				},
				children: [
					makeControl(0x2010, 0x1004, 'EDIT', 'C:\\', 8, 8, 400, 22),
				],
			},
		],
	};
}

test('Win32HtmlRenderer skips redundant DOM writes and layout reads on unchanged frames', () => {
	const { container, counters } = createInstrumentedDom();
	const renderer = new Win32HtmlRenderer(container, {
		desktopShell: true,
		osProfile: 'win2k',
		autoInjectStyles: false,
		enableAudio: false,
	});

	const tree1 = makeExplorerTree();
	renderer.renderWindowTree(tree1);
	assert.equal(counters.closestCalls, 0, 'updateControlElement must not call el.closest()');

	// Reset counters and pass the exact same snapshot reference: O(1) zero-work skip.
	counters.styleSetProperty = 0;
	counters.styleGetPropertyValue = 0;
	counters.closestCalls = 0;
	counters.clientDimReads = 0;
	counters.classListToggle = 0;
	renderer.renderWindowTree(tree1);
	assert.equal(counters.styleSetProperty, 0);
	assert.equal(counters.styleGetPropertyValue, 0);
	assert.equal(counters.clientDimReads, 0);
	assert.equal(counters.classListToggle, 0);

	// Pass a freshly cloned identical tree (as from postMessage): zero control DOM writes,
	// and desktopEl clientWidth/clientHeight read at most once per frame (2 reads total).
	const tree1Clone = structuredClone(tree1);
	renderer.renderWindowTree(tree1Clone);
	assert.equal(counters.styleSetProperty, 0, 'cloned unchanged tree must perform zero style writes');
	assert.equal(counters.styleGetPropertyValue, 0, 'cloned unchanged tree must skip style reads');
	assert.equal(counters.closestCalls, 0);
	assert.equal(counters.classListToggle, 0);
	assert.ok(counters.clientDimReads <= 2, `expected <= 2 desktopEl dimension reads, got ${counters.clientDimReads}`);

	// Mutating a single control geometry updates only that property without rewriting siblings.
	const treeMoved = structuredClone(tree1);
	treeMoved.windows[1].children[0].rect.left = 16;
	treeMoved.windows[1].children[0].rect.right = 416;
	counters.styleSetProperty = 0;
	renderer.renderWindowTree(treeMoved);
	assert.equal(counters.styleSetProperty, 1, 'moving one control x-offset should write only left');

	// Removing a child control removes its DOM element cleanly.
	const treeRemoved = makeExplorerTree('Start', false);
	renderer.renderWindowTree(treeRemoved);
	const trayRoot = renderer.desktopEl.children.find((c) => c.dataset.w32Class === 'Shell_TrayWnd');
	assert.ok(trayRoot);
	const controlsLayer = trayRoot.children[0].children[1];
	assert.equal(controlsLayer.children.length, 1);

	renderer.destroy();
});

test('Win32HleSubsystem caches window tree snapshots and invalidates on version bump', () => {
	const kernel = new NtKernel();
	const mem = new GuestMemory();
	const imports = new HleImportRegistry();
	const hle = new Win32HleSubsystem(kernel, mem, imports);
	hle.ensureShellDesktopAndTaskbar();

	const snap1 = hle.getWindowTreeSnapshot();
	const snap2 = hle.getWindowTreeSnapshot();
	assert.strictEqual(snap1, snap2, 'unchanged window tree should return cached snapshot');

	const all1 = hle.getAllWindows();
	const all2 = hle.getAllWindows();
	assert.strictEqual(all1, all2, 'unchanged window list should return cached array');

	hle.windowTreeVersion++;
	const snap3 = hle.getWindowTreeSnapshot();
	assert.notStrictEqual(snap3, snap1, 'version bump must invalidate snapshot cache');
});

test('60 FPS taskbar perf: 200 rapid clicks and hovers run with zero DOM rebuilds, zero forced reflows, and <16.6ms total', () => {
	const perfCounters = {
		createElement: 0,
		rectReads: 0,
		appendCalls: 0,
		removeCalls: 0,
	};

	class PerfElement {
		constructor(tag) {
			this.tagName = tag.toUpperCase();
			this.className = '';
			this.style = {
				setProperty(k, v) {
					this[k] = String(v);
				},
				removeProperty(k) {
					delete this[k];
				},
			};
			this.dataset = {};
			this.attributes = new Map();
			this.children = [];
			this.parentNode = null;
			this.listeners = new Map();
			this.hidden = false;
			this.title = '';
			this.type = '';
			this.value = '';
			this._textContent = '';
			this._src = '';
			this.classList = {
				add: (...names) => {
					const set = new Set(this.className.split(/\s+/).filter(Boolean));
					for (const n of names) if (n) set.add(n);
					this.className = [...set].join(' ');
				},
				remove: (...names) => {
					const set = new Set(this.className.split(/\s+/).filter(Boolean));
					for (const n of names) set.delete(n);
					this.className = [...set].join(' ');
				},
				contains: (name) => this.className.split(/\s+/).filter(Boolean).includes(name),
				toggle: (name, force) => {
					const has = this.classList.contains(name);
					const next = force === undefined ? !has : Boolean(force);
					if (next) this.classList.add(name);
					else this.classList.remove(name);
					return next;
				},
			};
		}
		get childElementCount() {
			return this.children.length;
		}
		get textContent() {
			return this._textContent;
		}
		set textContent(v) {
			this._textContent = String(v ?? '');
		}
		get src() {
			return this._src;
		}
		set src(v) {
			this._src = String(v ?? '');
			this.attributes.set('src', this._src);
		}
		set innerHTML(v) {
			if (v === '') {
				for (const c of this.children) c.parentNode = null;
				this.children = [];
			}
		}
		appendChild(child) {
			perfCounters.appendCalls++;
			if (child.parentNode) child.remove();
			child.parentNode = this;
			this.children.push(child);
			return child;
		}
		append(...nodes) {
			for (const n of nodes) this.appendChild(n);
		}
		insertBefore(child, ref) {
			perfCounters.appendCalls++;
			if (child.parentNode) child.remove();
			child.parentNode = this;
			const idx = ref ? this.children.indexOf(ref) : -1;
			if (idx >= 0) this.children.splice(idx, 0, child);
			else this.children.push(child);
			return child;
		}
		removeChild(child) {
			perfCounters.removeCalls++;
			const idx = this.children.indexOf(child);
			if (idx >= 0) this.children.splice(idx, 1);
			child.parentNode = null;
			return child;
		}
		remove() {
			if (this.parentNode) this.parentNode.removeChild(this);
		}
		setAttribute(k, v) {
			this.attributes.set(k, String(v));
		}
		getAttribute(k) {
			return this.attributes.get(k) ?? null;
		}
		addEventListener(type, fn) {
			if (!this.listeners.has(type)) this.listeners.set(type, new Set());
			this.listeners.get(type).add(fn);
		}
		removeEventListener(type, fn) {
			this.listeners.get(type)?.delete(fn);
		}
		dispatchEvent(type, ev = {}) {
			const event = {
				type,
				target: this,
				stopPropagation() {},
				preventDefault() {},
				...ev,
			};
			for (const fn of this.listeners.get(type) ?? []) fn(event);
		}
		contains(node) {
			if (node === this) return true;
			for (const c of this.children) if (c.contains(node)) return true;
			return false;
		}
		closest() {
			return null;
		}
		getBoundingClientRect() {
			perfCounters.rectReads++;
			return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
		}
		querySelector(selector) {
			return this.querySelectorAll(selector)[0] ?? null;
		}
		querySelectorAll(selector) {
			const out = [];
			const stack = [...this.children];
			while (stack.length > 0) {
				const node = stack.shift();
				if (selector.startsWith('.')) {
					if (node.classList.contains(selector.slice(1))) out.push(node);
				} else if (selector.startsWith('[data-role=')) {
					const role = selector.slice(12, -2);
					if (node.dataset.role === role) out.push(node);
				}
				stack.unshift(...node.children);
			}
			return out;
		}
	}

	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	globalThis.document = {
		createElement(tag) {
			perfCounters.createElement++;
			return new PerfElement(tag);
		},
		addEventListener() {},
		removeEventListener() {},
		body: new PerfElement('body'),
	};
	globalThis.window = {
		addEventListener() {},
		removeEventListener() {},
	};

	let session = null;
	try {
		const host = new PerfElement('div');
		session = createKernelDesktop({ container: host, profile: 'win7' });
		for (let i = 0; i < 4; i++) {
			session.openFramedWindow({ title: `Window ${i + 1}`, width: 420, height: 300 });
		}
		const buttonsBefore = host.querySelectorAll('.w32-kdesk-taskbtn');
		assert.equal(buttonsBefore.length, 4);
		const startBtn = host.querySelector('[data-role="start-trigger"]');
		const peekBtn = host.querySelector('[data-role="aero-peek"]');
		assert.ok(startBtn && peekBtn, 'Start orb and Aero Peek sliver present');

		// Reset counters after boot/setup and measure 200 rapid clicks + hovers
		perfCounters.createElement = 0;
		perfCounters.rectReads = 0;
		perfCounters.appendCalls = 0;
		perfCounters.removeCalls = 0;

		const t0 = performance.now();
		for (let i = 0; i < 200; i++) {
			const btn = buttonsBefore[i % buttonsBefore.length];
			btn.dispatchEvent('click');
			if ((i & 3) === 0) {
				peekBtn.dispatchEvent('mouseenter');
				peekBtn.dispatchEvent('mouseleave');
			}
			if ((i & 7) === 0) {
				startBtn.dispatchEvent('click');
				startBtn.dispatchEvent('click');
			}
		}
		const elapsedMs = performance.now() - t0;

		const buttonsAfter = host.querySelectorAll('.w32-kdesk-taskbtn');
		assert.equal(buttonsAfter.length, 4);
		for (let i = 0; i < 4; i++) {
			assert.strictEqual(buttonsAfter[i], buttonsBefore[i], `taskbar button ${i} must not be rebuilt`);
		}
		assert.equal(perfCounters.createElement, 0, '200 taskbar clicks/hovers must create zero DOM elements');
		assert.equal(perfCounters.rectReads, 0, '200 taskbar clicks/hovers must trigger zero forced reflows');
		assert.equal(perfCounters.appendCalls, 0, '200 taskbar clicks/hovers must do zero DOM appends');
		assert.equal(perfCounters.removeCalls, 0, '200 taskbar clicks/hovers must do zero DOM removals');
		assert.ok(
			elapsedMs < 16.6,
			`200 rapid taskbar clicks & hovers took ${elapsedMs.toFixed(2)}ms (budget <16.6ms)`
		);
	} finally {
		session?.dispose();
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
});

test('Win32HtmlRenderer caches DOMRect, dispatches leading-edge pointermove, uses desynchronized canvas, and applies CSS containment', async () => {
	const fs = await import('node:fs');
	const src = fs.readFileSync(new URL('./htmlRenderer.ts', import.meta.url), 'utf8');
	for (const selector of ['.w32-window', '.w32-client', '.w32-controls-layer', '.w32-custom-child']) {
		const re = new RegExp(`\\${selector}\\s*\\{[^}]*contain:\\s*layout\\s+style\\s+paint;`, 's');
		assert.match(src, re, `${selector} must declare contain: layout style paint;`);
	}

	let rectReadCount = 0;
	let resizeCallback = null;
	const getContextCalls = [];
	let createImageDataCalls = 0;
	let putImageDataCalls = 0;
	const hostEvents = [];

	class FakeResizeObserver {
		constructor(cb) {
			resizeCallback = cb;
			this.targets = new Set();
		}
		observe(el) {
			this.targets.add(el);
		}
		unobserve(el) {
			this.targets.delete(el);
		}
		disconnect() {
			this.targets.clear();
		}
	}

	const { doc, container } = createInstrumentedDom();
	doc.defaultView = {
		ResizeObserver: FakeResizeObserver,
		addEventListener() {},
		removeEventListener() {},
	};

	const origCreate = doc.createElement.bind(doc);
	doc.createElement = (tag) => {
		const el = origCreate(tag);
		if (tag.toLowerCase() === 'canvas') {
			el.getBoundingClientRect = () => {
				rectReadCount++;
				return { left: 10, top: 20, right: 210, bottom: 120, width: 200, height: 100 };
			};
			el.getContext = (type, opts) => {
				getContextCalls.push({ type, opts });
				return {
					createImageData(w, h) {
						createImageDataCalls++;
						return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
					},
					putImageData() {
						putImageDataCalls++;
					},
					drawImage() {},
				};
			};
		}
		return el;
	};

	const renderer = new Win32HtmlRenderer(container, {
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
		onHostMessage: (msg) => hostEvents.push(msg),
	});

	const tree = {
		windows: [
			{
				hwnd: 0x3001,
				parentHwnd: 0,
				className: 'TestMain',
				isStandardControl: false,
				text: 'Studio',
				rect: { left: 0, top: 0, right: 200, bottom: 100 },
				clientRect: { left: 0, top: 0, right: 200, bottom: 100 },
				style: 0x10cf0000,
				exStyle: 0,
				controlId: 0,
				visible: true,
				enabled: true,
				menu: null,
				children: [],
			},
		],
	};
	renderer.renderWindowTree(tree);
	const rec = renderer.windows.get(0x3001);
	assert.ok(rec);

	// 1. Canvas context uses desynchronized: true, reuses ImageData, skips 0-dim and identical frames.
	const pxA = new Uint8ClampedArray(200 * 100 * 4);
	pxA[0] = 255;
	renderer.blitToCanvas(rec, 0, 0, pxA);
	assert.equal(putImageDataCalls, 0, '0x0 blit must be skipped');

	renderer.blitToCanvas(rec, 200, 100, pxA, 1);
	assert.equal(getContextCalls.length, 1);
	assert.equal(getContextCalls[0].type, '2d');
	assert.equal(getContextCalls[0].opts.desynchronized, true);
	assert.equal(createImageDataCalls, 1);
	assert.equal(putImageDataCalls, 1);

	// Same pixels with a bumped revision should skip putImageData.
	renderer.blitToCanvas(rec, 200, 100, pxA, 2);
	assert.equal(createImageDataCalls, 1, 'ImageData must be reused');
	assert.equal(putImageDataCalls, 1, 'unchanged pixels must skip putImageData');

	// Changed pixels reuse the cached ImageData and blit once.
	const pxB = new Uint8ClampedArray(pxA);
	pxB[0] = 128;
	renderer.blitToCanvas(rec, 200, 100, pxB, 3);
	assert.equal(createImageDataCalls, 1, 'ImageData must be reused on changed frame');
	assert.equal(putImageDataCalls, 2);

	// 2. Cached DOMRect: 10 pointermove events read getBoundingClientRect once.
	rectReadCount = 0;
	const moveListeners = [...(rec.canvas.listeners.get('pointermove') ?? [])];
	const downListeners = [...(rec.canvas.listeners.get('pointerdown') ?? [])];
	assert.ok(moveListeners.length > 0 && downListeners.length > 0);
	const dispatchMove = (cx, cy) => {
		for (const fn of moveListeners) {
			fn({ clientX: cx, clientY: cy, buttons: 0, button: 0, pointerId: 1 });
		}
	};
	for (let i = 0; i < 10; i++) {
		dispatchMove(10 + i, 20 + i);
	}
	assert.equal(rectReadCount, 1, '10 pointermoves must call getBoundingClientRect only once');

	// 3. Leading-edge immediate dispatch + coalesced trailing move flushed before pointerdown.
	assert.equal(hostEvents.length, 1, 'first hover move must dispatch immediately');
	assert.equal(hostEvents[0].kind, 'move');
	assert.equal(hostEvents[0].x, 0);
	assert.equal(hostEvents[0].y, 0);

	for (const fn of downListeners) {
		fn({
			clientX: 19,
			clientY: 29,
			buttons: 1,
			button: 0,
			pointerId: 1,
			preventDefault() {},
			stopPropagation() {},
		});
	}
	assert.equal(hostEvents.length, 3, 'pending trailing hover must flush before pointerdown');
	assert.equal(hostEvents[1].kind, 'move');
	assert.equal(hostEvents[1].x, 9);
	assert.equal(hostEvents[1].y, 9);
	assert.equal(hostEvents[2].kind, 'ldown');

	// ResizeObserver invalidates cached canvas rect.
	assert.ok(resizeCallback, 'ResizeObserver callback registered');
	resizeCallback([{ target: rec.canvas }]);
	dispatchMove(15, 25);
	assert.equal(rectReadCount, 2, 'ResizeObserver must invalidate cached canvas DOMRect');

	renderer.destroy();
});
