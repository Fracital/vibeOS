// Transitional Docklike-style panel for the HTML desktop.
// The native XFCE panel can replace this component when a Linux guest owns the desktop.
import './docklike.css';
import { iconSrcset } from './appRegistry';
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
	interface DockButtonRecord {
		btn: HTMLButtonElement;
		img: HTMLImageElement;
		countEl: HTMLSpanElement | null;
		pinned: boolean;
		running: boolean;
		active: boolean;
		minimized: boolean;
		countStr: string;
		icon: string;
		title: string;
		expanded: string;
	}
	const buttons = new Map<string, DockButtonRecord>();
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
	let lastPopupSignature = '';
	const hidePopup = (): void => {
		clearTimer();
		if (overlay.hidden && !popupGroup && !popupMode) return;
		overlay.hidden = true;
		overlay.replaceChildren();
		popupGroup = null;
		popupMode = null;
		lastPopupSignature = '';
		for (const rec of buttons.values()) {
			if (rec.expanded !== 'false') {
				rec.expanded = 'false';
				rec.btn.setAttribute('aria-expanded', 'false');
			}
		}
	};
	const scheduleHide = (): void => {
		clearTimer();
		popupTimer = setTimeout(() => hidePopup(), 160);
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
		const rec = buttons.get(group);
		if (!rec) return;
		const rect = rec.btn.getBoundingClientRect();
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
		const bindPopupInstant = (el: HTMLButtonElement, fn: () => void): void => {
			let down = false;
			el.addEventListener('pointerdown', (ev: PointerEvent) => {
				if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
				down = true;
				fn();
			});
			el.addEventListener('click', (ev: MouseEvent) => {
				if (down) {
					down = false;
					if (ev.detail > 0) {
						ev.stopPropagation();
						return;
					}
				}
				fn();
			});
			el.addEventListener('pointercancel', () => {
				down = false;
			});
		};
		bindPopupInstant(button, () => {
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
			bindPopupInstant(close, () => {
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
		const launcher = launchers.get(id);
		const isPinned = pinned.includes(id);
		const nextSignature =
			`${mode}\x1e${id}\x1e${isPinned ? 1 : 0}\x1e${launcher?.title ?? ''}\x1e` +
			instances
				.map(
					(item) =>
						`${item.id}\x1f${item.title}\x1f${item.icon}\x1f${item.isActive() ? 1 : 0}\x1f${item.isMinimized() ? 1 : 0}`
				)
				.join('\x1e');
		if (nextSignature === lastPopupSignature) {
			return;
		}
		lastPopupSignature = nextSignature;
		overlay.replaceChildren();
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
		for (const [group, rec] of buttons) {
			const nextExpanded = String(group === id);
			if (rec.expanded !== nextExpanded) {
				rec.expanded = nextExpanded;
				rec.btn.setAttribute('aria-expanded', nextExpanded);
			}
		}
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
	const createButton = (id: string): DockButtonRecord => {
		const button = create('button', 'vo-docklike-item');
		button.type = 'button';
		button.draggable = true;
		button.dataset.appId = id;
		button.setAttribute('aria-haspopup', 'menu');
		button.setAttribute('aria-expanded', 'false');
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
			if (!overlay.hidden && popupMode === 'preview') {
				showPopup(id, 'preview');
			} else {
				popupTimer = setTimeout(() => showPopup(id, 'preview'), 75);
			}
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
			suppressNextClick = false;
		});
		button.addEventListener('dragend', () => {
			dragId = null;
			suppressNextClick = false;
			for (const node of host.querySelectorAll<HTMLElement>(
				'.vo-docklike-drop-target, .vo-docklike-dragging'
			))
				node.classList.remove('vo-docklike-drop-target', 'vo-docklike-dragging');
		});
		return {
			btn: button,
			img,
			countEl: null,
			pinned: false,
			running: false,
			active: false,
			minimized: false,
			countStr: '',
			icon: '',
			title: '',
			expanded: 'false',
		};
	};
	const render = (): void => {
		const ids = activeGroups();
		const live = new Set(ids);
		for (const [id, rec] of buttons) {
			if (live.has(id)) continue;
			rec.btn.remove();
			buttons.delete(id);
		}
		const pinnedSet = new Set(pinned);
		const grouped = new Map<string, DockWindowHandle[]>();
		for (const item of windows.values()) {
			if (!item.element.isConnected) continue;
			let list = grouped.get(item.appId);
			if (!list) {
				list = [];
				grouped.set(item.appId, list);
			}
			list.push(item);
		}
		const nextOrder = ids.join('\0');
		const orderChanged = nextOrder !== lastRenderedOrder;
		lastRenderedOrder = nextOrder;
		for (const id of ids) {
			const instances = grouped.get(id) ?? [];
			if (instances.length > 1) {
				instances.sort((a, b) => (lastFocus.get(b.id) ?? 0) - (lastFocus.get(a.id) ?? 0));
			}
			const launcher = launchers.get(id);
			const representative = instances[0];
			const name = launcher?.title ?? representative?.title ?? id;
			const icon = representative?.icon ?? launcher?.icon ?? assetUrl('/tango/categories/24/applications-system.png');
			let rec = buttons.get(id);
			let created = false;
			if (!rec) {
				rec = createButton(id);
				buttons.set(id, rec);
				created = true;
			}
			const title = name + (instances.length ? ' (' + instances.length + ' open)' : ' (pinned)');
			if (rec.title !== title) {
				rec.title = title;
				rec.btn.title = title;
				rec.btn.setAttribute('aria-label', title);
			}
			const expanded = String(popupGroup === id && !overlay.hidden);
			if (rec.expanded !== expanded) {
				rec.expanded = expanded;
				rec.btn.setAttribute('aria-expanded', expanded);
			}
			const isPinned = pinnedSet.has(id);
			if (rec.pinned !== isPinned) {
				rec.pinned = isPinned;
				rec.btn.classList.toggle('vo-pinned', isPinned);
			}
			const isRunning = instances.length > 0;
			if (rec.running !== isRunning) {
				rec.running = isRunning;
				rec.btn.classList.toggle('vo-running', isRunning);
			}
			const isActive = instances.some((item) => item.isActive());
			if (rec.active !== isActive) {
				rec.active = isActive;
				rec.btn.classList.toggle('vo-active', isActive);
			}
			const isMinimized = instances.length > 0 && instances.every((item) => item.isMinimized());
			if (rec.minimized !== isMinimized) {
				rec.minimized = isMinimized;
				rec.btn.classList.toggle('vo-minimized', isMinimized);
			}
			const countStr = String(Math.min(3, instances.length));
			if (rec.countStr !== countStr) {
				rec.countStr = countStr;
				rec.btn.dataset.count = countStr;
			}
			if (rec.icon !== icon) {
				rec.icon = icon;
				const sources = iconSrcset(icon);
				if (sources) {
					rec.img.sizes = '24px';
					rec.img.srcset = sources;
				} else {
					rec.img.removeAttribute('srcset');
				}
				rec.img.src = icon;
			}
			if (instances.length > 1) {
				const text = String(instances.length);
				if (!rec.countEl) {
					rec.countEl = create('span', 'vo-docklike-count', text);
					rec.countEl.setAttribute('aria-hidden', 'true');
					rec.btn.append(rec.countEl);
				} else if (rec.countEl.textContent !== text) {
					rec.countEl.textContent = text;
				}
			} else if (rec.countEl) {
				rec.countEl.remove();
				rec.countEl = null;
			}
			if (created || orderChanged) host.append(rec.btn);
		}
		if (popupGroup && !live.has(popupGroup)) hidePopup();
		else updatePopup();
	};
	const onDocumentDown = (event: PointerEvent): void => {
		if (overlay.hidden || !(event.target instanceof Node)) return;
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
		if (overlay.hidden) return;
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
