import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	ElectronWindowsHost,
	installCustomContextMenuGuard,
	VBE_CONTEXT_MENU_CLASS,
} from './electronWindowsBridge.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

class FakeClassList {
	constructor(el) {
		this.el = el;
		this.set = new Set();
	}
	syncFromString(str) {
		this.set.clear();
		for (const tok of String(str || '').split(/\s+/)) {
			if (tok) this.set.add(tok);
		}
	}
	add(...cls) {
		for (const c of cls) this.set.add(c);
	}
	remove(...cls) {
		for (const c of cls) this.set.delete(c);
	}
	contains(c) {
		return this.set.has(c);
	}
	toggle(c, force) {
		if (force === undefined) {
			if (this.set.has(c)) {
				this.set.delete(c);
				return false;
			}
			this.set.add(c);
			return true;
		}
		if (force) this.set.add(c);
		else this.set.delete(c);
		return Boolean(force);
	}
}

class FakeElement {
	constructor(tag, doc) {
		this.tagName = tag.toUpperCase();
		this.ownerDocument = doc;
		this.children = [];
		this.parentElement = null;
		this.dataset = {};
		this.style = {};
		this.attributes = new Map();
		this.listeners = new Map();
		this.textContent = '';
		this.innerHTML = '';
		this.disabled = false;
		this.classList = new FakeClassList(this);
		this._className = '';
		this.contentDocument = null;
	}
	get className() {
		return [...this.classList.set].join(' ');
	}
	set className(v) {
		this._className = String(v || '');
		this.classList.syncFromString(this._className);
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
	}
	removeAttribute(k) {
		this.attributes.delete(k);
	}
	appendChild(child) {
		child.parentElement = this;
		this.children.push(child);
		return child;
	}
	remove() {
		if (!this.parentElement) return;
		const idx = this.parentElement.children.indexOf(this);
		if (idx >= 0) this.parentElement.children.splice(idx, 1);
		this.parentElement = null;
	}
	contains(node) {
		if (node === this) return true;
		for (const c of this.children) {
			if (c.contains && c.contains(node)) return true;
		}
		return false;
	}
	querySelectorAll(selector) {
		const out = [];
		const cls = selector.startsWith('.') ? selector.slice(1) : null;
		const tag = !cls ? selector.toUpperCase() : null;
		const walk = (n) => {
			for (const c of n.children) {
				if ((cls && c.classList.contains(cls)) || (tag && c.tagName === tag)) {
					out.push(c);
				}
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	addEventListener(type, fn) {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(fn);
	}
	removeEventListener(type, fn) {
		this.listeners.get(type)?.delete(fn);
	}
	dispatchEvent(ev) {
		ev.target = ev.target ?? this;
		for (const fn of [...(this.listeners.get(ev.type) ?? [])]) {
			fn(ev);
		}
		return !ev.defaultPrevented;
	}
}

class FakeDocument {
	constructor() {
		this.head = new FakeElement('head', this);
		this.body = new FakeElement('body', this);
		this.documentElement = new FakeElement('html', this);
		this.documentElement.appendChild(this.head);
		this.documentElement.appendChild(this.body);
		this.listeners = new Map();
		this.defaultView = {
			innerWidth: 1024,
			innerHeight: 640,
			getSelection: () => ({ toString: () => '' }),
			addEventListener() {},
			removeEventListener() {},
		};
	}
	createElement(tag) {
		return new FakeElement(tag, this);
	}
	getElementById(id) {
		const walk = (n) => {
			if (n.id === id) return n;
			for (const c of n.children) {
				const found = walk(c);
				if (found) return found;
			}
			return null;
		};
		return walk(this.documentElement);
	}
	querySelectorAll(selector) {
		return this.documentElement.querySelectorAll(selector);
	}
	addEventListener(type, fn) {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(fn);
	}
	removeEventListener(type, fn) {
		this.listeners.get(type)?.delete(fn);
	}
	dispatchEvent(ev) {
		for (const fn of [...(this.listeners.get(ev.type) ?? [])]) {
			fn(ev);
		}
		return !ev.defaultPrevented;
	}
}

function makeContextMenuEvent(target, clientX = 120, clientY = 80, alreadyPrevented = false) {
	return {
		type: 'contextmenu',
		target,
		clientX,
		clientY,
		defaultPrevented: alreadyPrevented,
		preventDefault() {
			this.defaultPrevented = true;
		},
		stopPropagation() {},
	};
}

test('installCustomContextMenuGuard suppresses native menu and renders custom Edit menu inside same-origin iframe', () => {
	const iframeDoc = new FakeDocument();
	const cleanup = installCustomContextMenuGuard(iframeDoc);

	const ev = makeContextMenuEvent(iframeDoc.body, 140, 95, false);
	iframeDoc.dispatchEvent(ev);
	assert.equal(ev.defaultPrevented, true, 'must prevent native browser context menu');

	const menus = iframeDoc.querySelectorAll(`.${VBE_CONTEXT_MENU_CLASS}`);
	assert.equal(menus.length, 1, 'must render custom Edit context menu');
	const labels = menus[0].children.map((c) => c.textContent).filter(Boolean);
	assert.deepEqual(labels, ['Cut', 'Copy', 'Paste', 'Select All']);

	// Respect apps that already prevented the contextmenu event.
	menus[0].remove();
	const customAppEv = makeContextMenuEvent(iframeDoc.body, 200, 110, true);
	iframeDoc.dispatchEvent(customAppEv);
	assert.equal(iframeDoc.querySelectorAll(`.${VBE_CONTEXT_MENU_CLASS}`).length, 0);

	cleanup();
});

test('ElectronWindowsHost suppresses native contextmenu on .vbe-window, .vbe-titlebar, and tracked iframes', () => {
	const doc = new FakeDocument();
	const mount = doc.createElement('div');
	doc.body.appendChild(mount);

	const host = new ElectronWindowsHost(mount, { doc });
	const handle = host.openApp('claude', 12);
	assert.ok(handle, 'claude window should open');

	const winEl = handle.element;
	const titlebar = winEl.querySelectorAll('.vbe-titlebar')[0];
	const body = winEl.querySelectorAll('.vbe-body')[0];
	assert.ok(titlebar && body, 'window should have .vbe-titlebar and .vbe-body');

	// Right-click on .vbe-titlebar -> prevents native menu and shows Titlebar System menu.
	const tbEv = makeContextMenuEvent(titlebar, 100, 18, false);
	winEl.dispatchEvent(tbEv);
	assert.equal(tbEv.defaultPrevented, true);
	let menus = doc.querySelectorAll(`.${VBE_CONTEXT_MENU_CLASS}`);
	assert.equal(menus.length, 1);
	assert.ok(menus[0].children.some((c) => c.textContent === 'Close'));

	// Right-click on .vbe-body -> prevents native menu and shows Edit context menu.
	const bodyEv = makeContextMenuEvent(body, 220, 180, false);
	winEl.dispatchEvent(bodyEv);
	assert.equal(bodyEv.defaultPrevented, true);
	menus = doc.querySelectorAll(`.${VBE_CONTEXT_MENU_CLASS}`);
	assert.equal(menus.length, 1);
	assert.ok(menus[0].children.some((c) => c.textContent === 'Select All'));

	host.dispose();
});

test('all Electron app boot scripts install bubble-phase contextmenu guards', () => {
	const bootFiles = [
		'public/electron-apps/claude/app/boot.js',
		'public/electron-apps/antigravity/app/boot.js',
		'public/electron-apps/vscode/app/boot.js',
		'public/electron-apps/opencode/app/boot.html',
	];
	for (const rel of bootFiles) {
		const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
		assert.ok(
			src.includes("addEventListener('contextmenu'"),
			`${rel} must install a contextmenu guard`,
		);
		assert.ok(
			src.includes('ev.defaultPrevented') && src.includes('ev.preventDefault()'),
			`${rel} must respect defaultPrevented and call preventDefault()`,
		);
	}
});
