// DesktopAPI for native vibeBox: every vibeBox window (manager, VM window, settings, wizard,
// dialogs) is the same section.vo-window the page's window manager builds (src/dom/desktop.ts),
// decorated by the page's own xfwm engine (src/dom/xfwmTheme.ts), and shown in a host window of
// its own. The document lays the windows out side by side in slots of one large viewport; each
// slot is a vibeNative view, which vbui/windows.rs maps to an undecorated GTK window, so the
// xfwm frame, title bar buttons, menus and contents are drawn by the page's CSS.
import type { DesktopAPI, DesktopWindow, WindowSpec } from '../../../../../src/dom/types';
import type { WindowApplicationIdentity } from '../../../../../src/dom/windowIdentity';
import type { ClientGeometryHints } from '../../../../../src/dom/xfwmGeometry';
import { assetUrl } from '../../../../../src/dom/types';
import { createXfwmEngine } from '../../../../../src/dom/xfwmTheme';
import { host, native, on } from './vn';

// a window can grow to the slot size; slots wider than any monitor keep windows from overlapping
const SLOT_W = 4096;
const SLOT_H = 2400;
const SLOTS_PER_ROW = 4;

interface NativeWindow {
	id: string;
	slot: number;
	element: HTMLElement;
	handle: DesktopWindow;
	spec: WindowSpec;
	width: number;
	height: number;
	maximized: boolean;
	focused: boolean;
	keepAbove: boolean;
	fullscreen: boolean;
	transientFor: string | null;
	modal: boolean;
	stateListeners: Set<(state: { maximized: boolean; focused: boolean }) => void>;
	syncing: boolean;
	close(): void;
}

const windows = new Map<string, NativeWindow>();
const usedSlots = new Set<number>();
let serial = 0;

function slotOrigin(slot: number): { x: number; y: number } {
	return { x: (slot % SLOTS_PER_ROW) * SLOT_W, y: Math.floor(slot / SLOTS_PER_ROW) * SLOT_H };
}

function freeSlot(): number {
	let s = 0;
	while (usedSlots.has(s)) s++;
	usedSlots.add(s);
	return s;
}

function create<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
	const e = document.createElement(tag);
	if (className) e.className = className;
	if (text != null) e.textContent = text;
	return e;
}

// tango theme paths ('apps/24/x.png') as the desktop's iconUrl resolves them; absolute paths and
// data: URLs pass through
function iconUrl(icon: string): string {
	if (/^(data:|blob:|https?:|file:|\/)/.test(icon)) return assetUrl(icon);
	return assetUrl(`/tango/${icon}`);
}

// the host window follows the section's border box
function syncView(w: NativeWindow): void {
	const o = slotOrigin(w.slot);
	w.syncing = true;
	try {
		w.element.style.left = `${o.x}px`;
		w.element.style.top = `${o.y}px`;
		w.element.style.width = `${w.width}px`;
		w.element.style.height = `${w.height}px`;
	} finally {
		w.syncing = false;
	}
	native?.moveView?.(w.id, o.x, o.y, w.width, w.height);
}

function emitState(w: NativeWindow): void {
	const s = { maximized: w.maximized, focused: w.focused };
	for (const fn of [...w.stateListeners]) {
		try {
			fn(s);
		} catch {
			// a listener's error must not stop the others
		}
	}
}

function setActive(id: string | null): void {
	for (const w of windows.values()) {
		const active = w.id === id;
		w.element.classList.toggle('vo-active', active);
		if (w.focused !== active) {
			w.focused = active;
			emitState(w);
		}
	}
}

// host window events: the window manager moved focus, resized, maximized or closed a window
on('win', (ev: { id: string; type: string; width?: number; height?: number; value?: boolean }) => {
	const w = windows.get(ev.id);
	if (!w) return;
	switch (ev.type) {
		case 'focus':
			if (ev.value) setActive(w.id);
			else if (w.focused) setActive(null);
			break;
		case 'resize':
			w.width = Math.min(SLOT_W, Math.max(1, Math.round(ev.width ?? w.width)));
			w.height = Math.min(SLOT_H, Math.max(1, Math.round(ev.height ?? w.height)));
			syncView(w);
			break;
		case 'maximized':
			w.maximized = Boolean(ev.value);
			w.element.classList.toggle('vo-maximized', w.maximized);
			emitState(w);
			break;
		case 'fullscreen':
			w.fullscreen = Boolean(ev.value);
			break;
		case 'close':
			if (w.spec.beforeClose && w.spec.beforeClose() === false) return;
			w.close();
			break;
	}
});

let xfwmStarted = false;

function windowsLayer(): HTMLElement {
	const layer = document.getElementById('vo-windows') ?? document.body;
	if (!xfwmStarted) {
		xfwmStarted = true;
		const root = document.getElementById('vibeos-root');
		if (root) createXfwmEngine(root, layer);
	}
	return layer;
}

function openWindow(spec: WindowSpec): DesktopWindow {
	const layer = windowsLayer();
	// when GTK4 supplies the native HeaderBar and window frame, the section carries no extra 20 px xfwm frame
	const framePad = document.documentElement.dataset.nativeChrome === 'gtk' ? 0 : 20;
	const width = Math.min(SLOT_W, Math.max(spec.geometryHints ? 1 : spec.minWidth ?? 220, spec.width ?? 500));
	const height = Math.min(SLOT_H, Math.max(spec.geometryHints ? 1 : (spec.minHeight ?? 100) + framePad, (spec.height ?? 418) + framePad));
	const isFrameless = Boolean(spec.chrome || spec.frameless);
	const id = `vo-window-${++serial}`;
	const element = create('section', 'vo-window');
	if (isFrameless) element.classList.add('vo-window-chrome');
	if (spec.frameless) element.classList.add('vo-window-frameless');
	element.setAttribute('role', 'dialog');
	element.setAttribute('aria-label', spec.title);
	element.dataset.appId = spec.appId ?? '';
	element.dataset.windowId = id;
	if (spec.desktopId) element.dataset.desktopId = spec.desktopId;

	const titlebar = create('div', 'vo-titlebar');
	const titleIcon = create('img', 'vo-title-icon');
	titleIcon.alt = '';
	titleIcon.src = iconUrl(spec.icon ?? 'categories/24/applications-system.png');
	const title = create('span', 'vo-window-title', spec.title);
	const controls = create('div', 'vo-window-controls');
	const button = (cls: string, label: string): HTMLButtonElement => {
		const b = create('button', cls);
		b.type = 'button';
		b.title = label;
		b.setAttribute('aria-label', label);
		return b;
	};
	const minButton = button('vo-window-minimize', 'Minimize window');
	const maxButton = button('vo-window-maximize', 'Maximize window');
	const closeButton = button('vo-window-close', `Close ${spec.title}`);
	const shadeButton = button('vo-window-shade', 'Shade window');
	const stickButton = button('vo-window-stick', 'Always on visible workspace');
	stickButton.setAttribute('aria-pressed', 'false');
	if (spec.resizable === false) {
		maxButton.hidden = true;
		maxButton.dataset.xfwmHidden = 'true';
	}
	if (isFrameless) controls.append(minButton, maxButton, closeButton);
	else controls.append(stickButton, shadeButton, minButton, maxButton, closeButton);
	titlebar.append(titleIcon, title, controls);
	const content = create('div', 'vo-window-content');
	element.append(titlebar, content);

	const slot = freeSlot();
	const w: NativeWindow = {
		id,
		slot,
		element,
		handle: null as unknown as DesktopWindow,
		spec,
		width,
		height,
		maximized: false,
		focused: false,
		keepAbove: false,
		fullscreen: false,
		transientFor: null,
		modal: false,
		stateListeners: new Set(),
		syncing: false,
		close: () => {},
	};
	windows.set(id, w);

	// the window manager's move and resize: the host window manager does them (xdg move/resize)
	const beginMove = (ev: PointerEvent | MouseEvent): void => {
		host('win.beginMove', { id, button: ev.button, x: ev.clientX, y: ev.clientY });
	};
	const titlebarTarget = (target: EventTarget | null): boolean =>
		target instanceof Element && !target.closest('button, a, input, select, textarea, [role="tab"], [data-no-window-drag]');
	const bindDrag = (handle: HTMLElement): (() => void) => {
		const down = (ev: PointerEvent): void => {
			if (ev.button !== 0 || !titlebarTarget(ev.target)) return;
			ev.preventDefault();
			beginMove(ev);
		};
		handle.addEventListener('pointerdown', down);
		return () => handle.removeEventListener('pointerdown', down);
	};
	const bindTitlebar = (handle: HTMLElement): (() => void) => {
		const undrag = bindDrag(handle);
		const dbl = (ev: MouseEvent): void => {
			if (!titlebarTarget(ev.target)) return;
			if (spec.resizable !== false) handleObj.toggleMaximize();
		};
		const ctx = (ev: MouseEvent): void => {
			ev.preventDefault();
			host('win.menu', { id, x: ev.clientX, y: ev.clientY });
		};
		handle.addEventListener('dblclick', dbl);
		handle.addEventListener('contextmenu', ctx);
		return () => {
			undrag();
			handle.removeEventListener('dblclick', dbl);
			handle.removeEventListener('contextmenu', ctx);
		};
	};
	if (spec.resizable !== false) {
		for (const edge of ['left', 'right', 'bottom', 'bottom-left', 'bottom-right', 'top', 'top-left', 'top-right'] as const) {
			const handle = create('div', `vo-resize vo-resize-${edge}`);
			handle.setAttribute('aria-hidden', 'true');
			element.append(handle);
			handle.addEventListener('pointerdown', (ev) => {
				if (ev.button !== 0) return;
				ev.preventDefault();
				ev.stopPropagation();
				host('win.beginResize', { id, edge, button: ev.button, x: ev.clientX, y: ev.clientY });
			});
		}
	}

	let cleanupRender: void | (() => void);
	let closed = false;
	const cleanups: Array<() => void> = [];
	w.close = () => {
		if (closed) return;
		closed = true;
		try {
			if (typeof cleanupRender === 'function') cleanupRender();
		} catch (err) {
			console.error(err);
		}
		for (const fn of cleanups.splice(0)) fn();
		element.remove();
		windows.delete(id);
		usedSlots.delete(slot);
		native?.closeView?.(id);
	};

	const handleObj: DesktopWindow = {
		element,
		content,
		controls,
		setTitle(t: string) {
			title.textContent = t;
			element.setAttribute('aria-label', t);
			closeButton.title = `Close ${t}`;
			host('win.title', { id, title: t });
		},
		setIcon(icon: string) {
			titleIcon.src = iconUrl(icon);
			host('win.icon', { id, icon: titleIcon.src });
		},
		setAppId(appId: string, identity?: WindowApplicationIdentity) {
			element.dataset.appId = appId;
			if (identity?.desktopId) element.dataset.desktopId = identity.desktopId;
		},
		setSize(nw: number, nh: number) {
			w.width = Math.min(SLOT_W, Math.max(1, Math.round(nw)));
			w.height = Math.min(SLOT_H, Math.max(1, Math.round(nh)));
			syncView(w);
		},
		setGeometryHints(hints?: ClientGeometryHints) {
			host('win.hints', { id, hints: hints ?? null });
		},
		attachClientPaint() {
			throw new Error('attachClientPaint is not available in native vibeBox');
		},
		focus() {
			setActive(id);
			host('win.focus', { id });
		},
		minimize() {
			host('win.minimize', { id });
		},
		toggleMaximize() {
			host('win.maximize', { id, value: !w.maximized });
		},
		isMaximized: () => w.maximized,
		isFocused: () => w.focused,
		onStateChange(listener) {
			w.stateListeners.add(listener);
			return () => w.stateListeners.delete(listener);
		},
		toggleFullscreen() {
			host('win.fullscreen', { id, value: !w.fullscreen });
		},
		isFullscreen: () => w.fullscreen,
		bindDrag,
		beginMoveResize(mode) {
			if (mode === 'move') host('win.beginMove', { id, button: -1 });
			else host('win.beginResize', { id, edge: 'bottom-right', button: -1 });
		},
		setKeepAbove(above: boolean) {
			w.keepAbove = above;
			host('win.keepAbove', { id, value: above });
		},
		isKeepAbove: () => w.keepAbove,
		bindTitlebar,
		close() {
			w.close();
		},
		setBounds(_left: number, _top: number, nw: number, nh: number) {
			handleObj.setSize(nw, nh);
		},
		moveBy(dx: number, dy: number) {
			host('win.moveBy', { id, dx, dy });
		},
		setTransientFor(parent: DesktopWindow | null) {
			const p = parent ? [...windows.values()].find((x) => x.handle === parent) : undefined;
			w.transientFor = p?.id ?? null;
			host('win.transient', { id, parent: w.transientFor });
		},
		setModal(modal: boolean) {
			w.modal = modal;
			host('win.modal', { id, value: modal });
		},
	};
	w.handle = handleObj;

	minButton.addEventListener('click', () => handleObj.minimize());
	maxButton.addEventListener('click', () => handleObj.toggleMaximize());
	closeButton.addEventListener('click', () => {
		if (spec.beforeClose && spec.beforeClose() === false) return;
		w.close();
	});
	shadeButton.addEventListener('click', () => element.classList.toggle('vo-shaded'));
	cleanups.push(bindTitlebar(titlebar));
	element.addEventListener('pointerdown', () => {
		if (!w.focused) handleObj.focus();
	}, true);

	layer.append(element);
	const o = slotOrigin(slot);
	w.syncing = true;
	try {
		element.style.left = `${o.x}px`;
		element.style.top = `${o.y}px`;
		element.style.width = `${width}px`;
		element.style.height = `${height}px`;
		element.style.zIndex = '102';
	} finally {
		w.syncing = false;
	}
	const styleObserver = new MutationObserver(() => {
		if (closed || w.syncing) return;
		const parsedW = Number.parseFloat(element.style.width);
		const parsedH = Number.parseFloat(element.style.height);
		const nextW = Number.isFinite(parsedW) && parsedW > 0 ? Math.min(SLOT_W, Math.max(1, Math.round(parsedW))) : w.width;
		const nextH = Number.isFinite(parsedH) && parsedH > 0 ? Math.min(SLOT_H, Math.max(1, Math.round(parsedH))) : w.height;
		const curL = Number.parseFloat(element.style.left);
		const curT = Number.parseFloat(element.style.top);
		const origin = slotOrigin(w.slot);
		if (nextW !== w.width || nextH !== w.height || curL !== origin.x || curT !== origin.y) {
			w.width = nextW;
			w.height = nextH;
			syncView(w);
		}
	});
	styleObserver.observe(element, { attributes: true, attributeFilter: ['style'] });
	cleanups.push(() => styleObserver.disconnect());
	native?.openView?.(id, o.x, o.y, width, height);
	host('win.open', {
		id,
		title: spec.title,
		icon: titleIcon.src,
		width,
		height,
		resizable: spec.resizable !== false,
		center: spec.position === 'center',
		minWidth: spec.minWidth ?? null,
		minHeight: spec.minHeight ?? null,
	});
	cleanupRender = spec.render(handleObj);
	handleObj.focus();
	return handleObj;
}

export function createNativeDesktop(): DesktopAPI {
	return {
		openWindow,
		openWebApp(title: string, url: string) {
			host('fs.open', { path: url });
			return openWindow({ title, render: () => {} });
		},
		openBrowser(url?: string) {
			if (url) host('fs.open', { path: url });
		},
		openEmulator() {},
		openAppManager() {},
		changeWallpaper() {},
		getWallpaper: () => '',
	};
}

// the views the host shows popups in: menus the vibeBox code appends to document.body with
// position: fixed (gtkMenubar.ts .vo-gtk-menu, runtime.ts .vo-window-popup, manager.ts
// .vibebox-ctx-menu, vqt/widgets.ts menus), which in the page float over every window. Natively
// each one gets a popup view at its rect; vbui/windows.rs places it relative to the window under it.
// A menu's grab (gtkMenubar.ts .vo-gtk-menubar-grab) is a transparent layer over the whole page
// that takes the press outside the menu: it needs no view, since presses in every host window
// reach it at their page position anyway.
const isPopup = (el: Element): boolean =>
	el.id !== 'vibeos-root' && !/^(SCRIPT|STYLE|LINK|META)$/.test(el.tagName) && !el.classList.contains('vo-gtk-menubar-grab') && el.getBoundingClientRect().width < SLOT_W;
let popupSerial = 0;
const popups = new Map<Element, string>();

function trackPopups(): void {
	const sync = (): void => {
		for (const el of document.body.children) {
			if (!isPopup(el) || popups.has(el)) continue;
			const id = `popup-${++popupSerial}`;
			popups.set(el, id);
			const r = el.getBoundingClientRect();
			native?.openView?.(id, r.left, r.top, Math.ceil(r.width), Math.ceil(r.height));
			host('win.popup', { id, x: r.left, y: r.top, width: Math.ceil(r.width), height: Math.ceil(r.height) });
		}
		for (const [el, id] of [...popups]) {
			if (el.isConnected) {
				const r = el.getBoundingClientRect();
				native?.moveView?.(id, r.left, r.top, Math.ceil(r.width), Math.ceil(r.height));
				continue;
			}
			popups.delete(el);
			native?.closeView?.(id);
		}
	};
	new MutationObserver(sync).observe(document.body, { childList: true, subtree: false, attributes: true, attributeFilter: ['style'] });
}

if (native) trackPopups();
