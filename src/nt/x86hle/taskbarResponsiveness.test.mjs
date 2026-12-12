import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { KERNEL_OS_PROFILES, createKernelDesktop } = await import('./kernelDesktop.ts');
const { Win32HtmlRenderer } = await import('./htmlRenderer.ts');

class FakeClassList {
	constructor(el) {
		this._el = el;
		this._set = new Set();
	}
	_syncFromString(str) {
		this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
	}
	_syncToString() {
		this._el._className = [...this._set].join(' ');
	}
	add(...cls) {
		for (const c of cls) if (c) this._set.add(c);
		this._syncToString();
	}
	remove(...cls) {
		for (const c of cls) this._set.delete(c);
		this._syncToString();
	}
	toggle(c, force) {
		if (force === undefined) {
			if (this._set.has(c)) {
				this._set.delete(c);
				this._syncToString();
				return false;
			}
			this._set.add(c);
			this._syncToString();
			return true;
		}
		if (force) this._set.add(c);
		else this._set.delete(c);
		this._syncToString();
		return Boolean(force);
	}
	contains(c) {
		return this._set.has(c);
	}
}

class FakeElement {
	constructor(tag, doc) {
		this.tagName = String(tag).toUpperCase();
		this.nodeType = 1;
		this.ownerDocument = doc;
		this.parentNode = null;
		this.children = [];
		this.attributes = new Map();
		this.dataset = {};
		this.style = {
			setProperty(k, v) {
				this[k] = String(v);
			},
			getPropertyValue(k) {
				return this[k] ?? '';
			},
			removeProperty(k) {
				delete this[k];
			},
		};
		this._className = '';
		this.classList = new FakeClassList(this);
		this._listeners = new Map();
		this.hidden = false;
		this.disabled = false;
		this.value = '';
		this.type = '';
		this.title = '';
		this.textContent = '';
	}
	get className() {
		return this._className;
	}
	set className(val) {
		this._className = String(val || '');
		this.classList._syncFromString(this._className);
	}
	get childElementCount() {
		return this.children.length;
	}
	get innerHTML() {
		return this._innerHTML ?? '';
	}
	set innerHTML(val) {
		this._innerHTML = String(val || '');
		if (!val) {
			for (const c of this.children) c.parentNode = null;
			this.children = [];
		}
	}
	setAttribute(k, v) {
		const key = String(k);
		const val = String(v);
		this.attributes.set(key, val);
		if (key === 'class') this.className = val;
		else if (key === 'id') this.id = val;
		else if (key.startsWith('data-')) {
			const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
			this.dataset[camel] = val;
		}
	}
	getAttribute(k) {
		return this.attributes.has(k) ? this.attributes.get(k) : null;
	}
	removeAttribute(k) {
		this.attributes.delete(k);
	}
	appendChild(child) {
		if (!child) return child;
		if (child.parentNode && child.parentNode !== this) {
			child.parentNode.removeChild(child);
		} else if (child.parentNode === this) {
			const idx = this.children.indexOf(child);
			if (idx >= 0) this.children.splice(idx, 1);
		}
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	insertBefore(child, ref) {
		if (!ref) return this.appendChild(child);
		if (child.parentNode) child.parentNode.removeChild(child);
		const idx = this.children.indexOf(ref);
		child.parentNode = this;
		if (idx < 0) this.children.push(child);
		else this.children.splice(idx, 0, child);
		return child;
	}
	append(...nodes) {
		for (const n of nodes) {
			if (typeof n === 'string') continue;
			this.appendChild(n);
		}
	}
	removeChild(child) {
		const idx = this.children.indexOf(child);
		if (idx >= 0) {
			this.children.splice(idx, 1);
			child.parentNode = null;
		}
		return child;
	}
	remove() {
		if (this.parentNode) this.parentNode.removeChild(this);
	}
	contains(node) {
		let cur = node;
		while (cur) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}
	matches(sel) {
		for (const part of sel.split(',').map((s) => s.trim())) {
			if (part.startsWith('.')) {
				const classes = part.slice(1).split('.');
				if (classes.every((c) => this.classList.contains(c))) return true;
			} else if (part.startsWith('[data-role="')) {
				const want = part.slice('[data-role="'.length, -2);
				if (this.dataset.role === want) return true;
			} else if (part.toUpperCase() === this.tagName) {
				return true;
			}
		}
		return false;
	}
	closest(sel) {
		let cur = this;
		while (cur) {
			if (cur.matches && cur.matches(sel)) return cur;
			cur = cur.parentNode;
		}
		return null;
	}
	querySelectorAll(sel) {
		const out = [];
		const walk = (node) => {
			for (const c of node.children) {
				if (c.matches(sel)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	querySelector(sel) {
		return this.querySelectorAll(sel)[0] ?? null;
	}
	getBoundingClientRect() {
		return { left: 0, top: 0, right: 100, bottom: 32, width: 100, height: 32 };
	}
	focus() {}
	addEventListener(type, fn, capture = false) {
		const key = `${type}:${capture ? 'c' : 'b'}`;
		let list = this._listeners.get(key);
		if (!list) {
			list = [];
			this._listeners.set(key, list);
		}
		list.push(fn);
	}
	removeEventListener(type, fn, capture = false) {
		const key = `${type}:${capture ? 'c' : 'b'}`;
		const list = this._listeners.get(key);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}
	dispatchEvent(evOrType, props = {}) {
		const ev =
			typeof evOrType === 'string'
				? { type: evOrType, target: this, ...props }
				: { target: this, ...evOrType };
		let stopped = false;
		ev.stopPropagation = () => {
			stopped = true;
		};
		ev.stopImmediatePropagation = () => {
			stopped = true;
		};
		ev.preventDefault = () => {};
		for (const phase of ['c', 'b']) {
			const list = this._listeners.get(`${ev.type}:${phase}`) ?? [];
			for (const fn of [...list]) {
				fn(ev);
				if (stopped) return true;
			}
		}
		return true;
	}
}

function installFakeDom() {
	const prev = {
		document: globalThis.document,
		window: globalThis.window,
		HTMLElement: globalThis.HTMLElement,
		HTMLCanvasElement: globalThis.HTMLCanvasElement,
		requestAnimationFrame: globalThis.requestAnimationFrame,
		cancelAnimationFrame: globalThis.cancelAnimationFrame,
	};
	const docListeners = new Map();
	const doc = {
		head: null,
		body: null,
		createElement(tag) {
			return new FakeElement(tag, doc);
		},
		getElementById() {
			return null;
		},
		addEventListener(type, fn) {
			let list = docListeners.get(type);
			if (!list) {
				list = [];
				docListeners.set(type, list);
			}
			list.push(fn);
		},
		removeEventListener(type, fn) {
			const list = docListeners.get(type);
			if (!list) return;
			const idx = list.indexOf(fn);
			if (idx >= 0) list.splice(idx, 1);
		},
		dispatchEvent(type, ev = {}) {
			for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
		},
	};
	doc.head = new FakeElement('head', doc);
	doc.body = new FakeElement('body', doc);

	const win = {
		innerWidth: 1280,
		innerHeight: 720,
		addEventListener() {},
		removeEventListener() {},
		setInterval: globalThis.setInterval,
		clearInterval: globalThis.clearInterval,
		setTimeout: globalThis.setTimeout,
		clearTimeout: globalThis.clearTimeout,
	};
	doc.defaultView = win;

	globalThis.document = doc;
	globalThis.window = win;
	globalThis.HTMLElement = FakeElement;
	globalThis.HTMLCanvasElement = FakeElement;
	globalThis.requestAnimationFrame = () => 1;
	globalThis.cancelAnimationFrame = () => {};

	return {
		doc,
		restore() {
			globalThis.document = prev.document;
			globalThis.window = prev.window;
			globalThis.HTMLElement = prev.HTMLElement;
			globalThis.HTMLCanvasElement = prev.HTMLCanvasElement;
			globalThis.requestAnimationFrame = prev.requestAnimationFrame;
			globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
		},
	};
}

test('KernelDesktopSession: instant pointerdown Start Menu & taskbar switching with 0 timers/rAF and deduplicated click', () => {
	const env = installFakeDom();
	try {
		for (const profile of KERNEL_OS_PROFILES) {
			const container = env.doc.createElement('div');
			const session = createKernelDesktop({
				container,
				profile,
				onLaunchApp: () => {},
			});
			const prevRaf = globalThis.requestAnimationFrame;
			const prevTimeout = globalThis.setTimeout;
			const prevInterval = globalThis.setInterval;
			let rafCalls = 0;
			let timeoutCalls = 0;
			let intervalCalls = 0;

			try {
				globalThis.requestAnimationFrame = () => {
					rafCalls++;
					return 1;
				};
				globalThis.setTimeout = () => {
					timeoutCalls++;
					return 1;
				};
				globalThis.setInterval = () => {
					intervalCalls++;
					return 1;
				};

				const startBtn = container.querySelector('.w32-kdesk-startbtn');
				const startMenu = container.querySelector('.w32-kdesk-startmenu');
				assert.ok(startBtn, `${profile}: start button exists`);
				assert.ok(startMenu, `${profile}: start menu exists`);

				// 1. Primary pointerdown opens Start Menu immediately (0 ms delay).
				startBtn.dispatchEvent('pointerdown', { button: 0 });
				assert.equal(startMenu.hidden, false, `${profile}: Start Menu opens immediately on pointerdown`);
				assert.equal(startMenu.getAttribute('data-open'), 'true');

				// Trailing synthetic pointer click (detail: 1) must NOT double-toggle closed.
				startBtn.dispatchEvent('click', { detail: 1 });
				assert.equal(startMenu.hidden, false, `${profile}: trailing pointer click does not double-toggle`);

				// 2. Second primary pointerdown closes Start Menu immediately.
				startBtn.dispatchEvent('pointerdown', { button: 0 });
				assert.equal(startMenu.hidden, true, `${profile}: second pointerdown closes Start Menu immediately`);
				assert.equal(startMenu.getAttribute('data-open'), 'false');
				startBtn.dispatchEvent('click', { detail: 1 });
				assert.equal(startMenu.hidden, true);

				// 3. Keyboard activation (click with detail: 0) still toggles cleanly.
				startBtn.dispatchEvent('click', { detail: 0 });
				assert.equal(startMenu.hidden, false, `${profile}: keyboard click (detail=0) opens Start Menu`);
				startBtn.dispatchEvent('click', { detail: 0 });
				assert.equal(startMenu.hidden, true, `${profile}: keyboard click (detail=0) closes Start Menu`);

				// 4. Rapid interruptible toggling (20 cycles) with zero dead window or timers.
				for (let i = 0; i < 20; i++) {
					startBtn.dispatchEvent('pointerdown', { button: 0 });
					assert.equal(startMenu.hidden, i % 2 === 1, `${profile}: rapid toggle ${i}`);
				}

				// 5. Taskbar window button activates immediately on pointerdown and closes Start Menu.
				let focusCount = 0;
				session.syncTasks([
					{
						id: 'task-1',
						title: 'Notepad',
						active: false,
						onFocus: () => {
							focusCount++;
						},
					},
				]);
				startBtn.dispatchEvent('pointerdown', { button: 0 });
				assert.equal(startMenu.hidden, false);

				const taskBtn = container.querySelector('.w32-kdesk-taskbtn');
				assert.ok(taskBtn, `${profile}: taskbar button rendered`);
				taskBtn.dispatchEvent('pointerdown', { button: 0 });
				assert.equal(focusCount, 1, `${profile}: taskbar button activates immediately on pointerdown`);
				assert.equal(startMenu.hidden, true, `${profile}: Start Menu closes immediately on taskbtn pointerdown`);
				// Trailing pointer click does not fire onFocus a second time.
				taskBtn.dispatchEvent('click', { detail: 1 });
				assert.equal(focusCount, 1, `${profile}: trailing click deduplicated on taskbtn`);
				// Keyboard Enter/Space (detail: 0) still activates.
				taskBtn.dispatchEvent('click', { detail: 0 });
				assert.equal(focusCount, 2, `${profile}: keyboard click activates taskbtn`);

				assert.equal(rafCalls, 0, `${profile}: 0 requestAnimationFrame ticks during taskbar interactions`);
				assert.equal(timeoutCalls, 0, `${profile}: 0 setTimeout timers during taskbar interactions`);
				assert.equal(intervalCalls, 0, `${profile}: 0 setInterval timers during taskbar interactions`);
			} finally {
				globalThis.requestAnimationFrame = prevRaf;
				globalThis.setTimeout = prevTimeout;
				globalThis.setInterval = prevInterval;
				session.dispose();
			}
		}
	} finally {
		env.restore();
	}
});

test('Win32HtmlRenderer: instant pointerdown Start Menu toggle across all 10 eras with 0 timers/rAF', () => {
	const env = installFakeDom();
	try {
		for (const profile of KERNEL_OS_PROFILES) {
			const host = env.doc.createElement('div');
			const renderer = new Win32HtmlRenderer(host, {
				desktopShell: true,
				osProfile: profile,
				autoInjectStyles: false,
				onHostMessage: () => {},
			});
			const prevRaf = globalThis.requestAnimationFrame;
			const prevTimeout = globalThis.setTimeout;
			let rafCalls = 0;
			let timeoutCalls = 0;

			try {
				renderer.renderWindowTree({
					windows: [
						{
							hwnd: 0x1000,
							parentHwnd: 0,
							className: 'Shell_TrayWnd',
							text: '',
							style: 0x90000000,
							exStyle: 0,
							controlId: 0,
							rect: { left: 0, top: 680, right: 1280, bottom: 720 },
							clientRect: { left: 0, top: 0, right: 1280, bottom: 40 },
							visible: true,
							enabled: true,
							menu: null,
							children: [
								{
									hwnd: 0x1001,
									parentHwnd: 0x1000,
									className: 'Button',
									text: 'Start',
									style: 0x50000000,
									exStyle: 0,
									controlId: 0x130,
									rect: { left: 2, top: 2, right: 56, bottom: 38 },
									clientRect: { left: 0, top: 0, right: 54, bottom: 36 },
									visible: true,
									enabled: true,
									menu: null,
									children: [],
								},
							],
						},
					],
				});

				globalThis.requestAnimationFrame = () => {
					rafCalls++;
					return 1;
				};
				globalThis.setTimeout = () => {
					timeoutCalls++;
					return 1;
				};

				const startTrigger =
					host.querySelector('.w32-tb-win11-btn') ||
					host.querySelector('.w32-tb-win81-start') ||
					host.querySelector('.w32-shell-start-btn');
				const startMenu = host.querySelector('.w32-start-menu');
				assert.ok(startTrigger, `${profile}: Win32HtmlRenderer start trigger exists`);
				assert.ok(startMenu, `${profile}: Win32HtmlRenderer start menu exists`);

				startTrigger.dispatchEvent('pointerdown', { button: 0 });
				assert.equal(startMenu.getAttribute('data-open'), 'true', `${profile}: opens on pointerdown`);
				startTrigger.dispatchEvent('click', { detail: 1 });
				assert.equal(startMenu.getAttribute('data-open'), 'true', `${profile}: trailing click deduplicated`);

				startTrigger.dispatchEvent('pointerdown', { button: 0 });
				assert.equal(startMenu.getAttribute('data-open'), 'false', `${profile}: closes on pointerdown`);

				assert.equal(rafCalls, 0, `${profile}: 0 rAF calls`);
				assert.equal(timeoutCalls, 0, `${profile}: 0 setTimeout calls`);
			} finally {
				globalThis.requestAnimationFrame = prevRaf;
				globalThis.setTimeout = prevTimeout;
				renderer.destroy();
			}
		}
	} finally {
		env.restore();
	}
});

test('Taskbar & Start Menu CSS enforces GPU-only transitions, <= 120ms durations, zero delays, and touch-action: manipulation', () => {
	const root = process.cwd();
	const kernelCss = fs.readFileSync(path.join(root, 'src/nt/x86hle/kernelDesktop.css'), 'utf8');
	const desktopCss = fs.readFileSync(path.join(root, 'src/dom/desktop.css'), 'utf8');
	const panelPluginsCss = fs.readFileSync(path.join(root, 'src/dom/panelPlugins.css'), 'utf8');
	const docklikeCss = fs.readFileSync(path.join(root, 'src/dom/docklike.css'), 'utf8');
	const clockCss = fs.readFileSync(path.join(root, 'src/dom/clockCalendar.css'), 'utf8');
	const systrayCss = fs.readFileSync(path.join(root, 'src/dom/systrayApplets.css'), 'utf8');

	// 1. No transition-delay or animation-delay anywhere in taskbar/panel CSS files.
	for (const [name, css] of [
		['kernelDesktop.css', kernelCss],
		['desktop.css', desktopCss],
		['panelPlugins.css', panelPluginsCss],
		['docklike.css', docklikeCss],
		['clockCalendar.css', clockCss],
		['systrayApplets.css', systrayCss],
	]) {
		assert.equal(/transition-delay\s*:/i.test(css), false, `${name}: must not have transition-delay`);
		assert.equal(/animation-delay\s*:/i.test(css), false, `${name}: must not have animation-delay`);
	}

	// 2. No non-composited transitions in kernelDesktop.css or systrayApplets.css.
	const forbiddenTransitionProp =
		/transition\s*:[^;]*\b(background|background-color|box-shadow|border-color|width|height|top|left|margin|padding|filter|backdrop-filter)\b/i;
	assert.equal(
		forbiddenTransitionProp.test(kernelCss),
		false,
		'kernelDesktop.css must only transition GPU-composited properties (transform/opacity/visibility)',
	);
	assert.equal(
		forbiddenTransitionProp.test(systrayCss),
		false,
		'systrayApplets.css must only transition GPU-composited properties',
	);

	// 3. Every transition duration in kernelDesktop.css and systrayApplets.css is <= 120ms.
	for (const [name, css] of [
		['kernelDesktop.css', kernelCss],
		['systrayApplets.css', systrayCss],
	]) {
		const blocks = css.match(/transition\s*:[^;]+;/gi) ?? [];
		for (const block of blocks) {
			if (block.includes('--kdesk-wallpaper-fade-ms')) continue;
			const msMatches = [...block.matchAll(/(\d+(?:\.\d+)?)ms/gi)];
			for (const m of msMatches) {
				assert.ok(Number(m[1]) <= 120, `${name}: transition duration ${m[0]} exceeds 120ms in "${block.trim()}"`);
			}
			const sMatches = [...block.matchAll(/(?<![a-z0-9])(\d+(?:\.\d+)?)s\b/gi)];
			for (const m of sMatches) {
				assert.ok(Number(m[1]) * 1000 <= 120, `${name}: transition duration ${m[0]} exceeds 120ms in "${block.trim()}"`);
			}
		}
	}

	// 4. touch-action: manipulation and CSS containment present across all taskbar/panel CSS.
	assert.match(kernelCss, /touch-action:\s*manipulation/);
	assert.match(desktopCss, /touch-action:\s*manipulation/);
	assert.match(panelPluginsCss, /touch-action:\s*manipulation/);
	assert.match(docklikeCss, /touch-action:\s*manipulation/);
	assert.match(clockCss, /touch-action:\s*manipulation/);
	assert.match(systrayCss, /touch-action:\s*manipulation/);
});
