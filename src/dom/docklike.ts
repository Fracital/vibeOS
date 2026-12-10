// Transitional Docklike-style panel for the HTML desktop.
// The native XFCE panel can replace this component when a Linux guest owns the desktop.
import './docklike.css';
import { assetUrl } from './types';

export interface DockLauncher {
	id: string;
	title: string;
	icon: string;
	launch(): void;
}

export interface DockWindowHandle {
	id: string;
	appId: string;
	title: string;
	icon: string;
	element: HTMLElement;
	focus(): void;
	minimize(): void;
	isMinimized(): boolean;
	isActive(): boolean;
	close(): void;
}

export interface DocklikeTaskbar {
	registerWindow(handle: DockWindowHandle): () => void;
	refreshWindow(handle: DockWindowHandle): void;
	refreshAll(): void;
	registerLauncher(launcher: DockLauncher): void;
	listItems(): Array<{
		id: string;
		title: string;
		icon: string;
		pinned: boolean;
		pinnable: boolean;
		running: boolean;
	}>;
	pin(id: string, value: boolean): void;
	move(id: string, direction: 'up' | 'down'): void;
	destroy(): void;
}

const pinnedStorage = 'vibeos.docklike.pinned.v1';
const orderStorage = 'vibeos.docklike.order.v1';
const defaultPinned = ['browser', 'shell', 'editor', 'terminal', 'settings', 'emulator'];

const readOrder = (key: string, fallback: string[] = []): string[] => {
	try {
		const raw = localStorage.getItem(key);
		if (raw === null) return [...fallback];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [...fallback];
		return [
			...new Set(
				parsed.filter(
					(item): item is string => typeof item === 'string' && /^[a-z\d][a-z\d:_./-]{0,159}$/i.test(item)
				)
			),
		].slice(0, 100);
	} catch {
		return [...fallback];
	}
};

const saveOrder = (key: string, values: string[]): void => {
	try {
		localStorage.setItem(key, JSON.stringify(values));
	} catch {
		/* storage may be blocked */
	}
};

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const element = document.createElement(tag);
	if (className) element.className = className;
	if (text) element.textContent = text;
	return element;
};

export const createDocklikeTaskbar = (host: HTMLElement, initialLaunchers: DockLauncher[]): DocklikeTaskbar => {
	const launchers = new Map<string, DockLauncher>();
	for (const item of initialLaunchers) launchers.set(item.id, item);
	let pinned = readOrder(pinnedStorage, defaultPinned);
	let order = readOrder(orderStorage, defaultPinned);
	const windows = new Map<string, DockWindowHandle>();
	const lastFocus = new Map<string, number>();
	let focusSequence = 0;
	let popupGroup: string | null = null;
	let popupMode: 'preview' | 'context' | null = null;
	let popupTimer: ReturnType<typeof setTimeout> | null = null;
	let dragId: string | null = null;
	let suppressNextClick = false;
	let destroyed = false;
	const buttons = new Map<string, HTMLButtonElement>();
	host.classList.add('vo-docklike');
	host.setAttribute('role', 'toolbar');
	host.setAttribute('aria-label', 'Docklike Taskbar');
	const overlay = create('div', 'vo-docklike-popup');
	overlay.hidden = true;
	overlay.setAttribute('role', 'menu');
	document.body.append(overlay);

	const groupWindows = (id: string): DockWindowHandle[] =>
		[...windows.values()]
			.filter((item) => item.appId === id && item.element.isConnected)
			.sort((a, b) => (lastFocus.get(b.id) ?? 0) - (lastFocus.get(a.id) ?? 0));

	const notify = (): void => {
		if (!destroyed) render();
	};

	const clearTimer = (): void => {
		if (popupTimer != null) clearTimeout(popupTimer);
		popupTimer = null;
	};
	const hidePopup = (): void => {
		clearTimer();
		overlay.hidden = true;
		overlay.replaceChildren();
		popupGroup = null;
		popupMode = null;
		for (const button of buttons.values()) button.setAttribute('aria-expanded', 'false');
	};
	const scheduleHide = (): void => {
		clearTimer();
		popupTimer = setTimeout(() => hidePopup(), 250);
	};
	const setPinned = (id: string, value: boolean): void => {
		pinned = pinned.filter((entry) => entry !== id);
		if (value && launchers.has(id)) pinned.push(id);
		saveOrder(pinnedStorage, pinned);
		if (!order.includes(id)) order.push(id);
		saveOrder(orderStorage, order);
		hidePopup();
		notify();
	};
	const activeGroups = (): string[] => {
		const present = new Set<string>(pinned.filter((id) => launchers.has(id)));
		for (const item of windows.values()) if (item.element.isConnected) present.add(item.appId);
		for (const id of present) if (!order.includes(id)) order.push(id);
		const ranking = new Map(order.map((id, index) => [id, index]));
		return [...present].sort((a, b) => (ranking.get(a) ?? Infinity) - (ranking.get(b) ?? Infinity));
	};
	const placePopup = (group: string): void => {
		const button = buttons.get(group);
		if (!button) return;
		const rect = button.getBoundingClientRect();
		const width = overlay.getBoundingClientRect().width || 210;
		const x = Math.max(2, Math.min(innerWidth - width - 3, rect.left + rect.width / 2 - width / 2));
		overlay.style.left = x + 'px';
		overlay.style.top = Math.min(rect.bottom + 3, innerHeight - 40) + 'px';
	};
	const windowRow = (item: DockWindowHandle, includeClose: boolean): HTMLElement => {
		const row = create('div', 'vo-docklike-window-row');
		row.dataset.windowId = item.id;
		const button = create('button', 'vo-docklike-window-item');
		button.type = 'button';
		button.title = item.title;
		if (item.isActive()) button.classList.add('vo-selected');
		if (item.isMinimized()) button.classList.add('vo-minimized');
		const img = create('img');
		img.alt = '';
		img.src = item.icon;
		button.append(img, create('span', '', item.title));
		button.addEventListener('click', () => {
			hidePopup();
			item.focus();
			notify();
		});
		row.append(button);
		if (includeClose) {
			const close = create('button', 'vo-docklike-window-close', '×');
			close.type = 'button';
			close.setAttribute('aria-label', 'Close ' + item.title);
			close.title = 'Close ' + item.title;
			close.addEventListener('click', () => {
				item.close();
				notify();
			});
			row.append(close);
		}
		return row;
	};
	const menuAction = (label: string, action: () => void, disabled = false): HTMLButtonElement => {
		const button = create('button', 'vo-docklike-menu-action', label);
		button.type = 'button';
		button.setAttribute('role', 'menuitem');
		button.disabled = disabled;
		button.addEventListener('click', () => {
			hidePopup();
			action();
			notify();
		});
		return button;
	};
	const updatePopup = (): void => {
		if (destroyed || overlay.hidden || !popupGroup || !popupMode) return;
		const id = popupGroup;
		const mode = popupMode;
		const instances = groupWindows(id);
		if (!activeGroups().includes(id) || (mode === 'preview' && !instances.length)) {
			hidePopup();
			return;
		}
		overlay.replaceChildren();
		const launcher = launchers.get(id);
		if (mode === 'preview') {
			const heading = create('div', 'vo-docklike-popup-heading', launcher?.title || instances[0]?.title || id);
			overlay.append(heading, ...instances.map((item) => windowRow(item, true)));
		} else {
			if (launcher) overlay.append(menuAction('Open new window', () => launcher.launch()));
			overlay.append(
				menuAction(
					pinned.includes(id) ? 'Unpin from taskbar' : 'Pin to taskbar',
					() => setPinned(id, !pinned.includes(id)),
					!launcher
				)
			);
			if (instances.length) {
				overlay.append(
					menuAction('Show window' + (instances.length === 1 ? '' : 's'), () => {
						instances[0].focus();
					})
				);
				overlay.append(
					menuAction('Minimize all', () => {
						for (const item of instances) if (!item.isMinimized()) item.minimize();
					})
				);
				overlay.append(
					menuAction('Close all windows', () => {
						for (const item of [...instances]) item.close();
					})
				);
			}
		}
		placePopup(id);
		for (const [group, button] of buttons) button.setAttribute('aria-expanded', String(group === id));
	};
	const showPopup = (id: string, mode: 'preview' | 'context'): void => {
		if (destroyed) return;
		clearTimer();
		popupGroup = id;
		popupMode = mode;
		overlay.hidden = false;
		updatePopup();
	};
	const cycle = (id: string, direction = 1): void => {
		const instances = groupWindows(id);
		if (!instances.length) {
			launchers.get(id)?.launch();
			return;
		}
		const focused = instances.find((item) => item.isActive());
		if (instances.length === 1) {
			if (focused && direction === 0) focused.minimize();
			else instances[0].focus();
			notify();
			return;
		}
		const i = focused ? instances.indexOf(focused) : -1;
		const next =
			i < 0 ? instances[0] : instances[(i + (direction >= 0 ? 1 : -1) + instances.length) % instances.length];
		next.focus();
		notify();
	};
	const moveGroup = (from: string, to: string): void => {
		if (from === to) return;
		const current = activeGroups();
		const fromIndex = current.indexOf(from);
		const toIndex = current.indexOf(to);
		if (fromIndex < 0 || toIndex < 0) return;
		current.splice(fromIndex, 1);
		current.splice(toIndex, 0, from);
		order = [...current, ...order.filter((id) => !current.includes(id))];
		// Keep pinning independent of visual order so running unpinned apps can be rearranged.
		pinned = current.filter((id) => pinned.includes(id));
		saveOrder(orderStorage, order);
		saveOrder(pinnedStorage, pinned);
		notify();
	};
	let lastRenderedOrder = '';
	const createButton = (id: string): HTMLButtonElement => {
		const button = create('button', 'vo-docklike-item');
		button.type = 'button';
		button.draggable = true;
		button.dataset.appId = id;
		button.setAttribute('aria-haspopup', 'menu');
		const img = create('img');
		img.alt = '';
		img.draggable = false;
		button.append(img);
		button.addEventListener('click', (event) => {
			if (suppressNextClick) {
				suppressNextClick = false;
				return;
			}
			if (event.shiftKey) {
				const launcher = launchers.get(id);
				if (launcher) launcher.launch();
				else cycle(id);
				return;
			}
			hidePopup();
			cycle(id, 0);
		});
		button.addEventListener('auxclick', (event) => {
			if (event.button !== 1) return;
			event.preventDefault();
			for (const item of groupWindows(id)) item.close();
			notify();
		});
		button.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			event.stopPropagation();
			showPopup(id, 'context');
		});
		button.addEventListener('pointerenter', () => {
			if (dragId) return;
			clearTimer();
			popupTimer = setTimeout(() => showPopup(id, 'preview'), 300);
		});
		button.addEventListener('pointerleave', scheduleHide);
		button.addEventListener(
			'wheel',
			(event) => {
				if (!groupWindows(id).length) return;
				event.preventDefault();
				cycle(id, event.deltaY >= 0 ? 1 : -1);
			},
			{ passive: false }
		);
		button.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowDown') return;
			event.preventDefault();
			showPopup(id, 'preview');
			overlay.querySelector<HTMLButtonElement>('button')?.focus();
		});
		button.addEventListener('dragstart', (event) => {
			dragId = id;
			suppressNextClick = true;
			hidePopup();
			event.dataTransfer?.setData('text/x-vibeos-dock-id', id);
			if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
			button.classList.add('vo-docklike-dragging');
		});
		button.addEventListener('dragover', (event) => {
			if (!dragId || dragId === id) return;
			event.preventDefault();
			button.classList.add('vo-docklike-drop-target');
		});
		button.addEventListener('dragleave', () => button.classList.remove('vo-docklike-drop-target'));
		button.addEventListener('drop', (event) => {
			event.preventDefault();
			const source = dragId;
			dragId = null;
			if (source) moveGroup(source, id);
			setTimeout(() => {
				suppressNextClick = false;
			}, 100);
		});
		button.addEventListener('dragend', () => {
			dragId = null;
			suppressNextClick = false;
			for (const node of host.querySelectorAll<HTMLElement>(
				'.vo-docklike-drop-target, .vo-docklike-dragging'
			))
				node.classList.remove('vo-docklike-drop-target', 'vo-docklike-dragging');
		});
		return button;
	};
	const render = (): void => {
		const ids = activeGroups();
		const live = new Set(ids);
		for (const [id, button] of buttons) {
			if (live.has(id)) continue;
			button.remove();
			buttons.delete(id);
		}
		const nextOrder = ids.join('\0');
		const orderChanged = nextOrder !== lastRenderedOrder;
		lastRenderedOrder = nextOrder;
		for (const id of ids) {
			const instances = groupWindows(id);
			const launcher = launchers.get(id);
			const representative = instances[0];
			const name = launcher?.title ?? representative?.title ?? id;
			const icon = representative?.icon ?? launcher?.icon ?? assetUrl('/tango/categories/24/applications-system.png');
			let button = buttons.get(id);
			let created = false;
			if (!button) {
				button = createButton(id);
				buttons.set(id, button);
				created = true;
			}
			const title = name + (instances.length ? ' (' + instances.length + ' open)' : ' (pinned)');
			if (button.title !== title) {
				button.title = title;
				button.setAttribute('aria-label', title);
			}
			const expanded = String(popupGroup === id && !overlay.hidden);
			if (button.getAttribute('aria-expanded') !== expanded) button.setAttribute('aria-expanded', expanded);
			button.classList.toggle('vo-pinned', pinned.includes(id));
			button.classList.toggle('vo-running', instances.length > 0);
			button.classList.toggle('vo-active', instances.some((item) => item.isActive()));
			button.classList.toggle('vo-minimized', instances.length > 0 && instances.every((item) => item.isMinimized()));
			const countStr = String(Math.min(3, instances.length));
			if (button.dataset.count !== countStr) button.dataset.count = countStr;
			const img = button.querySelector('img');
			if (img && img.getAttribute('src') !== icon) img.src = icon;
			let countEl = button.querySelector<HTMLSpanElement>('.vo-docklike-count');
			if (instances.length > 1) {
				const text = String(instances.length);
				if (!countEl) {
					countEl = create('span', 'vo-docklike-count', text);
					countEl.setAttribute('aria-hidden', 'true');
					button.append(countEl);
				} else if (countEl.textContent !== text) {
					countEl.textContent = text;
				}
			} else if (countEl) {
				countEl.remove();
			}
			if (created || orderChanged) host.append(button);
		}
		if (popupGroup && !ids.includes(popupGroup)) hidePopup();
		else updatePopup();
	};
	const onDocumentDown = (event: PointerEvent): void => {
		if (!(event.target instanceof Node)) return;
		if (!overlay.contains(event.target) && !host.contains(event.target)) hidePopup();
	};
	const onEscape = (event: KeyboardEvent): void => {
		if (event.key === 'Escape') hidePopup();
		const digit = Number(event.key);
		if (!event.metaKey || event.ctrlKey || event.altKey || !Number.isInteger(digit) || digit < 1 || digit > 9)
			return;
		// the lock screen and greeter make the panel inert; Super+N must not launch behind them,
		// nor from a Docklike Taskbar that is on no panel (upstream's default layout has none)
		if (!host.isConnected || host.closest('[inert]')) return;
		const id = activeGroups()[digit - 1];
		if (!id) return;
		event.preventDefault();
		if (event.shiftKey) launchers.get(id)?.launch();
		else cycle(id, 0);
	};
	const onFocusChange = (event: FocusEvent): void => {
		if (event.relatedTarget instanceof Node && overlay.contains(event.relatedTarget)) return;
		hidePopup();
	};
	const onWindowResize = (): void => {
		if (popupGroup) placePopup(popupGroup);
	};
	const onPopupEnter = (): void => clearTimer();
	const onPopupLeave = (): void => scheduleHide();
	document.addEventListener('pointerdown', onDocumentDown, true);
	document.addEventListener('keydown', onEscape, true);
	window.addEventListener('resize', onWindowResize);
	host.addEventListener('focusout', onFocusChange);
	overlay.addEventListener('pointerenter', onPopupEnter);
	overlay.addEventListener('pointerleave', onPopupLeave);
	render();
	return {
		registerWindow(handle) {
			windows.set(handle.id, handle);
			if (handle.isActive()) lastFocus.set(handle.id, ++focusSequence);
			notify();
			return () => {
				windows.delete(handle.id);
				lastFocus.delete(handle.id);
				notify();
			};
		},
		refreshWindow(handle) {
			if (!windows.has(handle.id)) return;
			windows.set(handle.id, handle);
			if (handle.isActive()) lastFocus.set(handle.id, ++focusSequence);
			notify();
		},
		refreshAll() {
			for (const handle of windows.values()) if (handle.isActive()) lastFocus.set(handle.id, ++focusSequence);
			notify();
		},
		registerLauncher(launcher) {
			launchers.set(launcher.id, launcher);
			notify();
		},
		listItems() {
			return activeGroups().map((id) => {
				const launcher = launchers.get(id);
				const instances = groupWindows(id);
				return {
					id,
					title: launcher?.title ?? instances[0]?.title ?? id,
					icon: launcher?.icon ?? instances[0]?.icon ?? '',
					pinned: pinned.includes(id),
					pinnable: !!launcher,
					running: instances.length > 0,
				};
			});
		},
		pin(id, value) {
			if (launchers.has(id)) setPinned(id, value);
		},
		move(id, direction) {
			const groups = activeGroups();
			const index = groups.indexOf(id);
			const next = index + (direction === 'up' ? -1 : 1);
			if (index < 0 || next < 0 || next >= groups.length) return;
			moveGroup(id, groups[next]);
		},
		destroy() {
			if (destroyed) return;
			destroyed = true;
			clearTimer();
			document.removeEventListener('pointerdown', onDocumentDown, true);
			document.removeEventListener('keydown', onEscape, true);
			window.removeEventListener('resize', onWindowResize);
			host.removeEventListener('focusout', onFocusChange);
			overlay.removeEventListener('pointerenter', onPopupEnter);
			overlay.removeEventListener('pointerleave', onPopupLeave);
			overlay.remove();
			host.replaceChildren();
			windows.clear();
			buttons.clear();
		},
	};
};
