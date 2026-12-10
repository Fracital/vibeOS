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
const {
	isSecondaryTopLevelWin32Window,
	isTopLevelOwnedWin32Dialog,
	selectPrimaryWin32Window,
	WS_CHILD,
	WS_POPUP,
} = await import('./win32Hle.ts');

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
		this.style = {};
		this.dataset = {};
		this._className = '';
		this.classList = new FakeClassList(this);
		this.listeners = new Map();
		this.attributes = new Map();
		this.textContent = '';
		this.tabIndex = 0;
		this.width = 0;
		this.height = 0;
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
		return null;
	}
	querySelector() {
		return null;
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

function makeSnap(overrides) {
	const w = overrides.width ?? 320;
	const h = overrides.height ?? 240;
	return {
		hwnd: overrides.hwnd ?? 0x1000,
		parentHwnd: overrides.parentHwnd ?? 0,
		className: overrides.className ?? 'AppClass',
		isStandardControl: overrides.isStandardControl ?? false,
		text: overrides.text ?? 'App',
		rect: { left: 0, top: 0, right: w, bottom: h },
		clientRect: { left: 0, top: 0, right: w, bottom: h },
		style: overrides.style ?? 0x10cf0000,
		exStyle: 0,
		controlId: overrides.controlId ?? 0,
		visible: overrides.visible ?? true,
		enabled: true,
		menu: null,
		children: overrides.children ?? [],
	};
}

test('win32 secondary window classification: owned WS_POPUP/#32770 vs WS_CHILD', () => {
	const main = makeSnap({ hwnd: 0x1000, className: 'SciCalc', text: 'Calculator' });
	const about = makeSnap({ hwnd: 0x1040, parentHwnd: 0, className: 'ShellAboutDialog', text: 'About Calculator', style: 0x10000000 });
	const ownedModal = makeSnap({ hwnd: 0x1080, parentHwnd: 0x1000, className: '#32770', text: 'High Scores', style: WS_POPUP | 0x10c80000 });
	const childPage = makeSnap({ hwnd: 0x10c0, parentHwnd: 0x1000, className: '#32770', text: 'Applications', style: WS_CHILD | 0x10000000 });
	const childBtn = makeSnap({ hwnd: 0x1100, parentHwnd: 0x1080, className: 'BUTTON', isStandardControl: true, text: 'OK', style: WS_CHILD | 0x10000000 });

	assert.equal(isTopLevelOwnedWin32Dialog(ownedModal), true);
	assert.equal(isTopLevelOwnedWin32Dialog(about), true);
	assert.equal(isTopLevelOwnedWin32Dialog(childPage), false);
	assert.equal(isTopLevelOwnedWin32Dialog(childBtn), false);

	assert.equal(selectPrimaryWin32Window([main, about, ownedModal])?.hwnd, 0x1000);
	assert.equal(isSecondaryTopLevelWin32Window(main, 0x1000), false);
	assert.equal(isSecondaryTopLevelWin32Window(about, 0x1000), true);
	assert.equal(isSecondaryTopLevelWin32Window(ownedModal, 0x1000), true);
	assert.equal(isSecondaryTopLevelWin32Window(childPage, 0x1000), false);
	assert.equal(isSecondaryTopLevelWin32Window(childBtn, 0x1000), false);
});

test('Win32HtmlRenderer: winver.exe standalone ShellAboutDialog stays primary with zero duplicate secondary windows', () => {
	const doc = new FakeDocument();
	const stage = doc.createElement('div');
	const createdHosts = [];

	const renderer = new Win32HtmlRenderer(stage, {
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
		createSecondaryWindowHost: (snap) => {
			createdHosts.push(snap.hwnd);
			return null;
		},
	});

	const winverAbout = makeSnap({
		hwnd: 0x2000,
		parentHwnd: 0,
		className: 'ShellAboutDialog',
		text: 'About Windows',
		width: 416,
		height: 312,
		style: 0x10000000,
	});

	renderer.renderWindowTree({ windows: [winverAbout] });
	assert.equal(renderer.getPrimaryHwnd(), 0x2000);
	assert.deepEqual(createdHosts, []);
	assert.equal(renderer.desktopEl.children.length, 1);

	renderer.destroy();
});

test('Win32HtmlRenderer: secondary dialogs promote to external desktop windows, inject WM_CLOSE on X, and auto-close on parent destroy', () => {
	const doc = new FakeDocument();
	const stage = doc.createElement('div');
	const hostMessages = [];
	const externalHosts = new Map();

	const renderer = new Win32HtmlRenderer(stage, {
		embedded: true,
		autoInjectStyles: false,
		enableAudio: false,
		onHostMessage: (msg) => hostMessages.push(msg),
		createSecondaryWindowHost: (snap, onUserClose) => {
			const container = doc.createElement('div');
			const record = {
				hwnd: snap.hwnd,
				container,
				title: snap.text,
				sizes: [],
				focused: 0,
				closed: false,
				triggerUserClose: () => {
					record.closed = true;
					onUserClose();
				},
			};
			externalHosts.set(snap.hwnd, record);
			return {
				container,
				setTitle(t) {
					record.title = t;
				},
				setClientSize(w, h, m, initial) {
					record.sizes.push({ w, h, m, initial });
				},
				focus() {
					record.focused += 1;
				},
				close() {
					record.closed = true;
				},
			};
		},
	});

	const calcMain = makeSnap({ hwnd: 0x3000, className: 'SciCalc', text: 'Calculator', width: 260, height: 240 });
	const aboutDlg = makeSnap({ hwnd: 0x3040, parentHwnd: 0, className: 'ShellAboutDialog', text: 'About Calculator', width: 416, height: 312, style: 0x10000000 });
	const highScoresDlg = makeSnap({ hwnd: 0x3080, parentHwnd: 0x3000, className: '#32770', text: 'High Scores', width: 320, height: 220, style: WS_POPUP | 0x10c80000 });

	// 1. Primary window opens alone
	renderer.renderWindowTree({ windows: [calcMain] });
	assert.equal(renderer.getPrimaryHwnd(), 0x3000);
	assert.equal(externalHosts.size, 0);
	assert.equal(renderer.desktopEl.children.length, 1);

	// 2. Secondary dialogs open -> each gets its own external desktop window, NOT trapped in desktopEl
	renderer.renderWindowTree({ windows: [calcMain, aboutDlg, highScoresDlg] });
	assert.equal(renderer.desktopEl.children.length, 1);
	assert.equal(externalHosts.size, 2);
	assert.equal(externalHosts.get(0x3040).title, 'About Calculator');
	assert.equal(externalHosts.get(0x3040).container.children.length, 1);
	assert.deepEqual(externalHosts.get(0x3040).sizes[0], { w: 416, h: 312, m: 0, initial: true });
	assert.equal(externalHosts.get(0x3080).title, 'High Scores');
	assert.equal(externalHosts.get(0x3080).container.children.length, 1);

	// 3. User clicks X on About Calculator -> injects close-window (WM_CLOSE) and does not re-open on next tick before guest destroys it
	externalHosts.get(0x3040).triggerUserClose();
	assert.deepEqual(hostMessages, [{ type: 'close-window', hwnd: 0x3040 }]);
	renderer.renderWindowTree({ windows: [calcMain, aboutDlg, highScoresDlg] });
	assert.equal(externalHosts.size, 2);
	assert.equal(externalHosts.get(0x3040).closed, true);

	// 4. Guest destroys About Calculator HWND -> cleaned up cleanly
	renderer.renderWindowTree({ windows: [calcMain, highScoresDlg] });
	assert.equal(externalHosts.get(0x3080).closed, false);

	// 5. Parent app closes -> renderer.destroy() auto-closes remaining secondary desktop windows
	renderer.destroy();
	assert.equal(externalHosts.get(0x3080).closed, true);
});
