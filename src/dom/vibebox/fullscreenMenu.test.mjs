import assert from 'node:assert/strict';
import { test } from 'node:test';

const {
	computeMenuPopupPosition,
	computeSubmenuPopupPosition,
	createVBoxMenubar,
	getPopupMountHost,
} = await import('./menubar.ts');

class FakeClassList {
	constructor() {
		this.set = new Set();
	}
	syncFromString(str) {
		this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
	}
	toString() {
		return [...this.set].join(' ');
	}
	add(...names) {
		for (const n of names) if (n) this.set.add(n);
	}
	remove(...names) {
		for (const n of names) this.set.delete(n);
	}
	toggle(name, force) {
		if (force === undefined) {
			if (this.set.has(name)) {
				this.set.delete(name);
				return false;
			}
			this.set.add(name);
			return true;
		}
		if (force) this.set.add(name);
		else this.set.delete(name);
		return Boolean(force);
	}
	contains(name) {
		return this.set.has(name);
	}
}

class FakeElement {
	constructor(tagName) {
		this.tagName = String(tagName).toUpperCase();
		this.id = '';
		this.children = [];
		this.parentNode = null;
		this.attributes = new Map();
		this.dataset = {};
		this.style = {};
		this.tabIndex = 0;
		this.textContent = '';
		this.listeners = new Map();
		this.classList = new FakeClassList();
		this._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
		this.focused = false;
	}
	get parentElement() {
		return this.parentNode;
	}
	get isConnected() {
		let cur = this;
		while (cur.parentNode) cur = cur.parentNode;
		return cur.tagName === 'BODY' || cur._isRoot === true;
	}
	get className() {
		return this.classList.toString();
	}
	set className(val) {
		this.classList.syncFromString(val);
	}
	setRect(left, top, width, height) {
		this._rect = {
			left,
			top,
			right: left + width,
			bottom: top + height,
			width,
			height,
		};
	}
	getBoundingClientRect() {
		if (this.classList.contains('vo-gtk-menu') && this._rect.width === 0 && this._rect.height === 0) {
			return { left: 0, top: 0, right: 220, bottom: 180, width: 220, height: 180 };
		}
		return { ...this._rect };
	}
	appendChild(child) {
		if (typeof child === 'string') {
			this.textContent += child;
			return child;
		}
		if (child.parentNode) child.remove();
		child.parentNode = this;
		this.children.push(child);
		return child;
	}
	append(...nodes) {
		for (const n of nodes) this.appendChild(n);
	}
	remove() {
		if (!this.parentNode) return;
		const idx = this.parentNode.children.indexOf(this);
		if (idx >= 0) this.parentNode.children.splice(idx, 1);
		this.parentNode = null;
	}
	contains(node) {
		if (!node) return false;
		if (node === this) return true;
		for (const child of this.children) {
			if (typeof child.contains === 'function' && child.contains(node)) return true;
		}
		return false;
	}
	setAttribute(k, v) {
		this.attributes.set(k, String(v));
		if (k === 'class') this.className = String(v);
	}
	getAttribute(k) {
		return this.attributes.has(k) ? this.attributes.get(k) : null;
	}
	removeAttribute(k) {
		this.attributes.delete(k);
	}
	addEventListener(type, fn, opts) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push({ fn, once: Boolean(opts && opts.once) });
	}
	removeEventListener(type, fn) {
		const list = this.listeners.get(type);
		if (!list) return;
		this.listeners.set(
			type,
			list.filter((entry) => entry.fn !== fn)
		);
	}
	dispatch(type, init = {}) {
		const event = {
			type,
			button: 0,
			clientX: 0,
			clientY: 0,
			pointerId: 1,
			key: '',
			ctrlKey: false,
			metaKey: false,
			target: this,
			defaultPrevented: false,
			propagationStopped: false,
			preventDefault() {
				this.defaultPrevented = true;
			},
			stopPropagation() {
				this.propagationStopped = true;
			},
			...init,
		};
		let cur = this;
		while (cur) {
			const list = [...(cur.listeners.get(type) ?? [])];
			for (const entry of list) {
				if (entry.once) cur.removeEventListener(type, entry.fn);
				entry.fn(event);
			}
			if (event.propagationStopped) break;
			cur = cur.parentNode;
		}
		return event;
	}
	focus() {
		this.focused = true;
	}
}

function installFakeDom({ width = 1280, height = 720 } = {}) {
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	const prevGetComputedStyle = globalThis.getComputedStyle;
	const prevInnerW = globalThis.innerWidth;
	const prevInnerH = globalThis.innerHeight;

	const body = new FakeElement('body');
	body._isRoot = true;
	const winListeners = new Map();

	const fakeWindow = {
		innerWidth: width,
		innerHeight: height,
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, []);
			winListeners.get(type).push(fn);
		},
		removeEventListener(type, fn) {
			const list = winListeners.get(type);
			if (!list) return;
			winListeners.set(
				type,
				list.filter((f) => f !== fn)
			);
		},
		dispatchKeydown(key) {
			const ev = {
				key,
				ctrlKey: false,
				metaKey: false,
				defaultPrevented: false,
				propagationStopped: false,
				preventDefault() {
					this.defaultPrevented = true;
				},
				stopPropagation() {
					this.propagationStopped = true;
				},
			};
			for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
			return ev;
		},
	};

	const fakeDocument = {
		body,
		fullscreenElement: null,
		activeElement: null,
		createElement(tag) {
			return new FakeElement(tag);
		},
	};

	globalThis.document = fakeDocument;
	globalThis.window = fakeWindow;
	globalThis.innerWidth = width;
	globalThis.innerHeight = height;
	globalThis.getComputedStyle = () => ({
		fontFamily: 'Open Sans',
		fontSize: '12px',
		fontWeight: '400',
		fontStyle: 'normal',
	});

	return {
		body,
		document: fakeDocument,
		window: fakeWindow,
		restore() {
			globalThis.document = prevDoc;
			globalThis.window = prevWin;
			globalThis.getComputedStyle = prevGetComputedStyle;
			globalThis.innerWidth = prevInnerW;
			globalThis.innerHeight = prevInnerH;
		},
	};
}

test('computeMenuPopupPosition opens downward for top mini-toolbar and flips upward for bottom mini-toolbar', () => {
	const topPos = computeMenuPopupPosition(
		{ left: 420, top: 2, right: 460, bottom: 24 },
		{ width: 220, height: 200 },
		{ width: 1280, height: 720 }
	);
	assert.equal(topPos.left, 420);
	assert.equal(topPos.top, 24);

	const bottomPos = computeMenuPopupPosition(
		{ left: 420, top: 696, right: 460, bottom: 718 },
		{ width: 220, height: 200 },
		{ width: 1280, height: 720 }
	);
	assert.equal(bottomPos.left, 420);
	assert.equal(bottomPos.top, 496);
	assert.ok(bottomPos.top + 200 <= 720, 'bottom-docked dropdown must not clip below viewport');

	// Right-edge horizontal clamping
	const rightEdgePos = computeMenuPopupPosition(
		{ left: 1180, top: 696, right: 1240, bottom: 718 },
		{ width: 220, height: 200 },
		{ width: 1280, height: 720 }
	);
	assert.equal(rightEdgePos.left, 1060);
	assert.equal(rightEdgePos.top, 496);
});

test('computeSubmenuPopupPosition flips left when near right edge and stays within viewport', () => {
	const rightFit = computeSubmenuPopupPosition(
		{ left: 400, top: 120, right: 620, bottom: 144 },
		{ width: 185, height: 150 },
		{ width: 1280, height: 720 }
	);
	assert.equal(rightFit.left, 618);
	assert.equal(rightFit.top, 118);

	const leftFlip = computeSubmenuPopupPosition(
		{ left: 1050, top: 650, right: 1270, bottom: 674 },
		{ width: 185, height: 150 },
		{ width: 1280, height: 720 }
	);
	assert.equal(leftFlip.left, 867);
	assert.equal(leftFlip.top, 566);
});

test('vibeBox fullscreen mini-toolbar mounts dropdowns, shield, and submenus inside document.fullscreenElement', () => {
	const env = installFakeDom({ width: 1280, height: 720 });
	try {
		const fullscreenHost = new FakeElement('div');
		fullscreenHost.className = 'vibebox-runtime';
		env.body.appendChild(fullscreenHost);
		env.document.fullscreenElement = fullscreenHost;

		assert.equal(getPopupMountHost(env.document), fullscreenHost);

		let openCount = 0;
		let closeCount = 0;
		let actionTriggered = '';

		const menubar = createVBoxMenubar(
			[
				{
					label: '_File',
					rows: () => [
						{ label: '_Close...', activate: () => { actionTriggered = 'close'; } },
					],
				},
				{
					label: '_View',
					rows: () => [
						{
							label: 'Mini _ToolBar',
							submenu: () => [
								{ label: 'Show at _Bottom', activate: () => { actionTriggered = 'bottom'; } },
							],
						},
					],
				},
			],
			{
				label: 'mini toolbar menu',
				className: 'vibebox-mini-menubar',
				onOpen: () => { openCount++; },
				onClose: () => { closeCount++; },
			}
		);

		fullscreenHost.appendChild(menubar.element);
		// Position heads at bottom-docked mini-toolbar (y=696..718)
		const [fileHead, viewHead] = menubar.element.children;
		fileHead.setRect(420, 696, 40, 22);
		viewHead.setRect(464, 696, 44, 22);

		// Click "File" head
		const downEv = fileHead.dispatch('pointerdown', { clientX: 430, clientY: 705 });
		assert.equal(downEv.propagationStopped, true, 'pointerdown on tray head must stop propagation');
		assert.equal(menubar.isOpen(), true);
		assert.equal(openCount, 1);

		// Verify shield and popup are mounted inside fullscreenElement, NOT document.body
		const bodyPopups = env.body.children.filter((c) => c.classList.contains('vo-window-popup'));
		assert.equal(bodyPopups.length, 0, 'nothing should mount directly on document.body while fullscreen');

		const fsShield = fullscreenHost.children.find((c) => c.classList.contains('vo-gtk-menubar-grab'));
		const fsPopup = fullscreenHost.children.find((c) => c.classList.contains('vo-gtk-menu'));
		assert.ok(fsShield, 'grab shield must mount inside document.fullscreenElement');
		assert.ok(fsPopup, 'dropdown popup must mount inside document.fullscreenElement');

		// Verify upward flip from bottom-docked mini-toolbar
		const popupTop = parseInt(fsPopup.style.top, 10);
		assert.ok(popupTop < 696 && popupTop >= 0, `expected bottom-docked dropdown to open upward, got top=${popupTop}`);

		// Release initial pointer press on shield, then switch to "View" via shield click
		fsShield.dispatch('pointerup', { clientX: 430, clientY: 705 });
		fsShield.dispatch('pointerdown', { clientX: 475, clientY: 705 });
		assert.equal(menubar.isOpen(), true);
		assert.equal(closeCount, 0, 'switching menu heads must not trigger onClose');

		const viewPopup = fullscreenHost.children.find((c) => c.classList.contains('vo-gtk-menu'));
		assert.ok(viewPopup, 'switched View popup must mount inside document.fullscreenElement');

		// Open submenu by moving over the submenu item
		const submenuParentItem = viewPopup.children[0];
		submenuParentItem.setRect(464, 516, 220, 24);
		submenuParentItem.dispatch('pointermove', { clientX: 500, clientY: 525 });

		const allMenusInFs = fullscreenHost.children.filter((c) => c.classList.contains('vo-gtk-menu'));
		assert.equal(allMenusInFs.length, 2, 'submenu must also mount inside document.fullscreenElement');
		const subPopup = allMenusInFs[1];
		assert.equal(subPopup.style.zIndex, '12002');
		assert.equal(env.body.children.filter((c) => c.classList.contains('vo-window-popup')).length, 0);

		// Activate submenu item
		const subItem = subPopup.children[0];
		subPopup.dispatch('pointerdown', { clientX: 700, clientY: 525 });
		subItem.dispatch('pointerup', { clientX: 700, clientY: 525 });
		assert.equal(actionTriggered, 'bottom');
		assert.equal(menubar.isOpen(), false);
		assert.equal(closeCount, 1);
		assert.equal(fullscreenHost.children.filter((c) => c.classList.contains('vo-window-popup')).length, 0);

		// Re-open via synthetic click and close via Escape
		fileHead.dispatch('click', { clientX: 430, clientY: 705 });
		assert.equal(menubar.isOpen(), true);
		env.window.dispatchKeydown('Escape');
		assert.equal(menubar.isOpen(), false);

		// Exiting fullscreen falls back to document.body
		env.document.fullscreenElement = null;
		assert.equal(getPopupMountHost(env.document), env.body);
		fileHead.dispatch('pointerdown', { clientX: 430, clientY: 705 });
		assert.ok(
			env.body.children.some((c) => c.classList.contains('vo-gtk-menu')),
			'windowed dropdown should mount on document.body'
		);
		menubar.dispose();
	} finally {
		env.restore();
	}
});

test('vibeBox menubar drag-while-clicked does not flicker or toggle-close', async () => {
	const env = installFakeDom({ width: 1280, height: 720 });
	try {
		const menubar = createVBoxMenubar(
			[
				{ label: '_File', rows: () => [{ label: '_Preferences...' }] },
				{ label: '_Machine', rows: () => [{ label: '_Settings...' }] },
				{ label: '_View', rows: () => [{ label: '_Fullscreen' }] },
			],
			{ label: 'VM menu', className: 'vibebox-runtime-menubar' }
		);
		env.body.appendChild(menubar.element);
		const [fileHead, machineHead, viewHead] = menubar.element.children;
		fileHead.setRect(0, 0, 44, 24);
		machineHead.setRect(44, 0, 68, 24);
		viewHead.setRect(112, 0, 48, 24);

		// Press and hold on File across a tick; a trailing click on the head must not close it.
		fileHead.dispatch('pointerdown', { clientX: 20, clientY: 12 });
		assert.equal(menubar.isOpen(), true);
		await new Promise((r) => setTimeout(r, 15));
		fileHead.dispatch('click', { clientX: 20, clientY: 12 });
		assert.equal(menubar.isOpen(), true, 'click after held pointerdown must not toggle-close');
		assert.equal(fileHead.getAttribute('aria-expanded'), 'true');

		const popup = env.body.children.find((c) => c.classList.contains('vo-gtk-menu'));
		assert.ok(popup);
		assert.equal(popup.style.visibility, '', 'popup visibility must be restored after positioning');

		// Hover-drag onto Machine (arms 90ms timer), then immediately switch to View via pointerdown.
		// The stale timer for Machine must be cancelled so the menu never snaps back.
		const shield = env.body.children.find((c) => c.classList.contains('vo-gtk-menubar-grab'));
		assert.ok(shield);
		shield.dispatch('pointermove', { clientX: 70, clientY: 12 });
		shield.dispatch('pointerdown', { clientX: 130, clientY: 12 });
		assert.equal(viewHead.getAttribute('aria-expanded'), 'true');
		await new Promise((r) => setTimeout(r, 120));
		assert.equal(viewHead.getAttribute('aria-expanded'), 'true', 'stale pending head switch must not revert to Machine');
		assert.equal(machineHead.getAttribute('aria-expanded'), 'false');

		// Release pointer on shield, wait a tick, then close via Escape and confirm standalone click reopens.
		shield.dispatch('pointerup', { clientX: 130, clientY: 12 });
		await new Promise((r) => setTimeout(r, 10));
		env.window.dispatchKeydown('Escape');
		assert.equal(menubar.isOpen(), false);
		fileHead.dispatch('click', { clientX: 20, clientY: 12 });
		assert.equal(menubar.isOpen(), true, 'standalone click after pointerup must open the menu');

		menubar.dispose();
	} finally {
		env.restore();
	}
});
