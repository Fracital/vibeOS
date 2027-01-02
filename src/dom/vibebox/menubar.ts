// GTK-themed menubar with 16px PNG icons, nested submenu flyouts, right-aligned Host+ accelerator
// hints, and Fullscreen Top-Layer mount host support.

export interface VBoxMenuEntry {
	label: string;
	icon?: string;
	accel?: string;
	kind?: 'check' | 'radio';
	checked?: boolean;
	sensitive?: boolean;
	activate?: () => void;
	submenu?: () => VBoxMenuRow[];
}

export type VBoxMenuRow = VBoxMenuEntry | 'separator';

export interface VBoxMenuSpec {
	label: string;
	rows: () => VBoxMenuRow[];
}

export interface VBoxMenubar {
	element: HTMLElement;
	isOpen(): boolean;
	close(): void;
	dispose(): void;
}

export interface VBoxMenubarOptions {
	label: string;
	className?: string;
	resolveIconUrl?: (filename: string) => string;
	onOpen?: () => void;
	onClose?: () => void;
}

let menuSerial = 0;

function parseMnemonicLabel(label: string, className: string): { node: HTMLElement; mnemonic: string | null } {
	const node = document.createElement('span');
	node.className = className;
	const index = label.indexOf('_');
	if (index < 0 || index === label.length - 1) {
		node.textContent = label;
		return { node, mnemonic: null };
	}
	const key = label[index + 1];
	const underline = document.createElement('span');
	underline.className = 'vo-gtk-mnemonic';
	underline.textContent = key;
	node.append(label.slice(0, index), underline, label.slice(index + 2));
	return { node, mnemonic: key.toLowerCase() };
}

export function getPopupMountHost(doc: Document = document): Element {
	return doc.fullscreenElement ?? doc.body;
}

export function computeMenuPopupPosition(
	anchor: { left: number; top: number; right: number; bottom: number },
	popupSize: { width: number; height: number },
	viewport: { width: number; height: number },
	workarea?: { left: number; top: number; right: number; bottom: number }
): { left: number; top: number } {
	const minLeft = Math.max(0, Math.round(workarea?.left ?? 0));
	const minTop = Math.max(0, Math.round(workarea?.top ?? 0));
	const maxRight = Math.max(minLeft, Math.round(viewport.width - (workarea?.right ?? 0)));
	const maxBottom = Math.max(minTop, Math.round(viewport.height - (workarea?.bottom ?? 0)));
	const left = Math.max(minLeft, Math.min(anchor.left, Math.max(minLeft, maxRight - popupSize.width)));
	const fitsBelow = anchor.bottom + popupSize.height <= maxBottom;
	const fitsAbove = anchor.top - popupSize.height >= minTop;
	const moreRoomAbove = anchor.top - minTop > maxBottom - anchor.bottom;
	let top: number;
	if (fitsBelow) {
		top = Math.max(minTop, anchor.bottom);
	} else if (fitsAbove || moreRoomAbove) {
		top = Math.max(minTop, anchor.top - popupSize.height);
	} else {
		top = Math.max(minTop, Math.min(anchor.bottom, Math.max(minTop, maxBottom - popupSize.height)));
	}
	return { left: Math.round(left), top: Math.round(top) };
}

function readHostWorkareaInsets(doc: Document): { left: number; top: number; right: number; bottom: number } {
	if (doc.fullscreenElement || typeof getComputedStyle !== 'function') {
		return { left: 0, top: 0, right: 0, bottom: 0 };
	}
	const root = doc.getElementById?.('vibeos-root') ?? doc.documentElement;
	if (!root) return { left: 0, top: 0, right: 0, bottom: 0 };
	const cs = getComputedStyle(root);
	const px = (name: string): number => {
		const raw = cs?.getPropertyValue?.(name)?.trim() ?? '';
		const parsed = Number.parseFloat(raw);
		return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : 0;
	};
	return {
		left: px('--vo-workarea-left'),
		top: px('--vo-workarea-top'),
		right: px('--vo-workarea-right'),
		bottom: px('--vo-workarea-bottom'),
	};
}

export function computeSubmenuPopupPosition(
	anchor: { left: number; top: number; right: number; bottom: number },
	popupSize: { width: number; height: number },
	viewport: { width: number; height: number }
): { left: number; top: number } {
	const left =
		anchor.right + popupSize.width <= viewport.width - 4
			? anchor.right - 2
			: Math.max(4, anchor.left - popupSize.width + 2);
	const top = Math.max(4, Math.min(anchor.top - 2, Math.max(4, viewport.height - popupSize.height - 4)));
	return { left: Math.round(left), top: Math.round(top) };
}

export function createVBoxMenubar(menus: VBoxMenuSpec[], options: VBoxMenubarOptions): VBoxMenubar {
	const resolveIconUrl = options.resolveIconUrl ?? ((filename: string) => `/vibebox-icons/${filename}`);
	const bar = document.createElement('nav');
	bar.className = options.className ? `vo-gtk-menubar ${options.className}` : 'vo-gtk-menubar';
	bar.setAttribute('role', 'menubar');
	bar.setAttribute('aria-label', options.label);

	const heads = menus.map((menu) => {
		const head = document.createElement('div');
		head.className = 'vo-gtk-menubar-item';
		head.setAttribute('role', 'menuitem');
		head.setAttribute('aria-haspopup', 'menu');
		head.setAttribute('aria-expanded', 'false');
		const { node, mnemonic } = parseMnemonicLabel(menu.label, 'vo-gtk-menubar-label');
		head.append(node);
		bar.append(head);
		return { head, menu, mnemonic };
	});

	interface OpenItem {
		element: HTMLElement;
		entry: VBoxMenuEntry;
		mnemonic: string | null;
	}

	interface OpenSubmenu {
		popup: HTMLElement;
		items: OpenItem[];
		selected: OpenItem | null;
		parentItem: OpenItem;
	}

	let open: {
		index: number;
		popup: HTMLElement;
		items: OpenItem[];
		selected: OpenItem | null;
		submenu: OpenSubmenu | null;
		shield: HTMLElement;
		press: { x: number; y: number } | null;
		mnemonics: boolean;
		focus: Element | null;
	} | null = null;

	const headAt = (x: number, y: number): number =>
		heads.findIndex(({ head }) => {
			const box = head.getBoundingClientRect();
			return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
		});

	const sensitive = (item: OpenItem): boolean => item.entry.sensitive !== false;

	const closeSubmenu = (): void => {
		if (!open?.submenu) return;
		open.submenu.popup.remove();
		open.submenu.parentItem.element.setAttribute('aria-expanded', 'false');
		open.submenu = null;
	};

	const select = (item: OpenItem | null): void => {
		if (!open || open.selected === item) return;
		open.selected?.element.classList.remove('vo-selected');
		open.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) open.popup.setAttribute('aria-activedescendant', item.element.id);
		else open.popup.removeAttribute('aria-activedescendant');
	};

	const selectSub = (item: OpenItem | null): void => {
		if (!open?.submenu || open.submenu.selected === item) return;
		open.submenu.selected?.element.classList.remove('vo-selected');
		open.submenu.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) open.submenu.popup.setAttribute('aria-activedescendant', item.element.id);
		else open.submenu.popup.removeAttribute('aria-activedescendant');
	};

	const stepList = (
		items: OpenItem[],
		current: OpenItem | null,
		direction: 1 | -1,
		fromEdge: boolean
	): OpenItem | null => {
		const activeItems = items.filter(sensitive);
		if (!activeItems.length) return null;
		const index = fromEdge || !current ? -1 : activeItems.indexOf(current);
		return index < 0
			? direction > 0
				? activeItems[0]
				: activeItems[activeItems.length - 1]
			: activeItems[(index + direction + activeItems.length) % activeItems.length];
	};

	const step = (direction: 1 | -1, fromEdge = false): void => {
		if (!open) return;
		if (open.submenu) {
			selectSub(stepList(open.submenu.items, open.submenu.selected, direction, fromEdge));
		} else {
			select(stepList(open.items, open.selected, direction, fromEdge));
		}
	};

	let pendingHeadSwitchTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingHeadSwitchIndex = -1;
	const cancelPendingHeadSwitch = (): void => {
		if (pendingHeadSwitchTimer !== null) {
			clearTimeout(pendingHeadSwitchTimer);
			pendingHeadSwitchTimer = null;
		}
		pendingHeadSwitchIndex = -1;
	};

	const close = (): void => {
		cancelPendingHeadSwitch();
		if (!open) return;
		closeSubmenu();
		const { popup, shield, index, focus } = open;
		open = null;
		popup.remove();
		heads[index].head.classList.remove('vo-selected');
		heads[index].head.setAttribute('aria-expanded', 'false');
		bar.classList.remove('vo-mnemonics', 'vo-active');
		window.removeEventListener('keydown', keydown, true);
		window.removeEventListener('blur', close);
		window.removeEventListener('resize', close);
		if (shield.dataset.pressed === 'true') {
			shield.addEventListener('pointerup', () => setTimeout(() => shield.remove()), { once: true });
		} else {
			shield.remove();
		}
		if (
			typeof HTMLElement !== 'undefined' &&
			focus instanceof HTMLElement &&
			focus.isConnected &&
			(typeof document === 'undefined' || focus !== document.body)
		) {
			focus.focus({ preventScroll: true });
		}
		options.onClose?.();
	};

	const openSubmenuFor = (item: OpenItem, focusFirst = false): void => {
		if (!open || !item.entry.submenu || !sensitive(item)) return;
		if (open.submenu?.parentItem === item) {
			if (focusFirst && !open.submenu.selected) {
				selectSub(stepList(open.submenu.items, null, 1, true));
			}
			return;
		}
		closeSubmenu();
		const built = build(item.entry.submenu(), open.mnemonics, true);
		built.popup.style.zIndex = '12002';
		getPopupMountHost().append(built.popup);
		const anchor = item.element.getBoundingClientRect();
		const { width, height } = built.popup.getBoundingClientRect();
		const { left, top } = computeSubmenuPopupPosition(
			anchor,
			{ width, height },
			{ width: window.innerWidth, height: window.innerHeight }
		);
		built.popup.style.left = `${left}px`;
		built.popup.style.top = `${top}px`;
		item.element.setAttribute('aria-expanded', 'true');
		open.submenu = {
			popup: built.popup,
			items: built.items,
			selected: null,
			parentItem: item,
		};
		if (focusFirst) {
			selectSub(stepList(built.items, null, 1, true));
		}
	};

	const activate = (item: OpenItem): void => {
		if (!sensitive(item)) return;
		if (item.entry.submenu) {
			openSubmenuFor(item, true);
			return;
		}
		close();
		item.entry.activate?.();
	};

	const keydown = (event: KeyboardEvent): void => {
		if (!open) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Alt') {
			open.mnemonics = true;
			open.popup.classList.add('vo-mnemonics');
			open.submenu?.popup.classList.add('vo-mnemonics');
			bar.classList.add('vo-mnemonics');
			return;
		}
		if (event.key === 'Escape') {
			if (open.submenu) {
				closeSubmenu();
				return;
			}
			return close();
		}
		if (event.key === 'ArrowDown') return step(1);
		if (event.key === 'ArrowUp') return step(-1);
		if (event.key === 'Home') return step(1, true);
		if (event.key === 'End') return step(-1, true);
		if (event.key === 'ArrowRight') {
			if (!open.submenu && open.selected?.entry.submenu && sensitive(open.selected)) {
				openSubmenuFor(open.selected, true);
				return;
			}
			const next = (open.index + 1) % heads.length;
			show(next, null, true);
			return;
		}
		if (event.key === 'ArrowLeft') {
			if (open.submenu) {
				closeSubmenu();
				return;
			}
			const prev = (open.index - 1 + heads.length) % heads.length;
			show(prev, null, true);
			return;
		}
		if (event.key === 'Enter' || event.key === ' ') {
			const target = open.submenu ? open.submenu.selected : open.selected;
			if (target) activate(target);
			return;
		}
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
		const key = event.key.toLowerCase();
		const activeList = open.submenu ? open.submenu.items : open.items;
		const matches = activeList.filter((item) => item.mnemonic === key && sensitive(item));
		if (matches.length === 1) activate(matches[0]);
		else if (matches.length > 1) {
			const current = open.submenu ? open.submenu.selected : open.selected;
			const index = current ? matches.indexOf(current) : -1;
			const next = matches[(index + 1) % matches.length];
			if (open.submenu) selectSub(next);
			else select(next);
		}
	};

	const build = (
		rows: VBoxMenuRow[],
		mnemonics: boolean,
		isSubmenu = false
	): { popup: HTMLElement; items: OpenItem[] } => {
		const popup = document.createElement('div');
		popup.className = 'vo-window-popup vo-gtk-menu vo-gtk-menubar-menu';
		popup.classList.toggle('vo-mnemonics', mnemonics);
		popup.setAttribute('role', 'menu');
		popup.tabIndex = -1;
		popup.style.position = 'fixed';
		popup.style.zIndex = isSubmenu ? '12002' : '12001';
		popup.style.minWidth = isSubmenu ? '185px' : '220px';
		const font = typeof getComputedStyle === 'function' ? getComputedStyle(bar) : null;
		if (font) {
			popup.style.fontFamily = font.fontFamily;
			popup.style.fontSize = font.fontSize;
			popup.style.fontWeight = font.fontWeight;
			popup.style.fontStyle = font.fontStyle;
		}

		const items: OpenItem[] = [];
		const hasToggles = rows.some((row) => row !== 'separator' && row.kind);
		const hasIcons = rows.some((row) => row !== 'separator' && row.icon);

		for (const row of rows) {
			if (row === 'separator') {
				const sep = document.createElement('div');
				sep.className = 'vo-gtk-menu-separator';
				sep.setAttribute('role', 'separator');
				popup.append(sep);
				continue;
			}
			const node = document.createElement('div');
			node.className = 'vo-gtk-menuitem';
			node.id = `vibebox-menu-item-${++menuSerial}`;
			node.style.display = 'flex';
			node.style.alignItems = 'center';
			node.style.gap = '6px';
			node.setAttribute(
				'role',
				row.kind === 'check' ? 'menuitemcheckbox' : row.kind === 'radio' ? 'menuitemradio' : 'menuitem'
			);
			if (row.kind) node.setAttribute('aria-checked', String(!!row.checked));
			if (row.submenu) {
				node.setAttribute('aria-haspopup', 'menu');
				node.setAttribute('aria-expanded', 'false');
			}
			if (row.sensitive === false) node.setAttribute('aria-disabled', 'true');

			if (hasToggles) {
				const toggle = document.createElement('span');
				toggle.className = 'vo-gtk-toggle';
				if (row.kind) {
					toggle.dataset.kind = row.kind;
					toggle.dataset.checked = String(!!row.checked);
				}
				node.append(toggle);
			}

			if (hasIcons) {
				const iconSlot = document.createElement('span');
				iconSlot.className = 'vibebox-menu-icon';
				if (row.icon) {
					const img = document.createElement('img');
					img.src = resolveIconUrl(row.icon);
					img.width = 16;
					img.height = 16;
					img.alt = '';
					img.draggable = false;
					iconSlot.appendChild(img);
				}
				node.append(iconSlot);
			}

			const { node: label, mnemonic } = parseMnemonicLabel(row.label, 'vo-gtk-menu-label');
			label.style.flex = '1 1 auto';
			node.append(label);

			if (row.accel) {
				const accel = document.createElement('span');
				accel.textContent = row.accel;
				accel.style.marginLeft = 'auto';
				accel.style.paddingLeft = '22px';
				accel.style.opacity = '0.62';
				accel.style.fontSize = '11px';
				accel.style.whiteSpace = 'nowrap';
				node.append(accel);
			} else if (row.submenu) {
				const arrow = document.createElement('span');
				arrow.className = 'vo-gtk-menu-arrow';
				node.append(arrow);
			}

			const item: OpenItem = { element: node, entry: row, mnemonic };
			items.push(item);
			popup.append(node);

			node.addEventListener('pointermove', (event) => {
				if (!open) return;
				if (open.press && Math.hypot(event.clientX - open.press.x, event.clientY - open.press.y) > 3) {
					open.press = null;
				}
				if (isSubmenu) {
					selectSub(sensitive(item) ? item : null);
				} else {
					select(sensitive(item) ? item : null);
					if (item.entry.submenu && sensitive(item)) {
						openSubmenuFor(item, false);
					} else {
						closeSubmenu();
					}
				}
			});
			node.addEventListener('pointerup', (event) => {
				if (!open) return;
				if (open.press) {
					open.press = null;
					return;
				}
				event.preventDefault();
				event.stopPropagation();
				activate(item);
			});
		}

		popup.addEventListener('pointerleave', () => {
			if (isSubmenu) selectSub(null);
			else if (!open?.submenu) select(null);
		});
		popup.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			event.stopPropagation();
			pointerHandledClick = false;
			if (open) open.press = null;
		});
		popup.addEventListener('contextmenu', (event) => event.preventDefault());
		return { popup, items };
	};

	const makeShield = (): HTMLElement => {
		const shield = document.createElement('div');
		shield.className = 'vo-window-popup vo-gtk-menubar-grab';
		shield.addEventListener('pointermove', (event) => {
			if (!open) return;
			const target = event.target as Node | null;
			if (
				target &&
				(open.popup.contains(target) || open.submenu?.popup.contains(target))
			) {
				cancelPendingHeadSwitch();
				return;
			}
			const index = headAt(event.clientX, event.clientY);
			if (index < 0 || index === open.index) {
				cancelPendingHeadSwitch();
				return;
			}
			if (pendingHeadSwitchIndex === index) return;
			cancelPendingHeadSwitch();
			pendingHeadSwitchIndex = index;
			pendingHeadSwitchTimer = setTimeout(() => {
				pendingHeadSwitchTimer = null;
				const nextIdx = pendingHeadSwitchIndex;
				pendingHeadSwitchIndex = -1;
				if (open && nextIdx >= 0 && nextIdx !== open.index) {
					show(nextIdx, null, false);
				}
			}, 90);
		});
		shield.addEventListener('pointerdown', (event) => {
			cancelPendingHeadSwitch();
			event.preventDefault();
			event.stopPropagation();
			if (!open) return;
			const index = headAt(event.clientX, event.clientY);
			if (index >= 0 && index !== open.index) return show(index, { x: event.clientX, y: event.clientY }, false);
			shield.dataset.pressed = 'true';
			shield.setPointerCapture?.(event.pointerId);
			close();
		});
		for (const type of ['pointerup', 'pointercancel', 'click', 'auxclick', 'contextmenu', 'wheel'] as const) {
			shield.addEventListener(type, (event) => {
				if (type === 'pointerup' || type === 'pointercancel') {
					cancelPendingHeadSwitch();
					scheduleResetPointerHandledClick();
					if (open) open.press = null;
					delete shield.dataset.pressed;
				}
				event.preventDefault();
				event.stopPropagation();
			});
		}
		shield.addEventListener('pointerleave', cancelPendingHeadSwitch);
		return shield;
	};

	const show = (index: number, press: { x: number; y: number } | null, keyboard: boolean): void => {
		cancelPendingHeadSwitch();
		const previous = open;
		const mnemonics = keyboard || !!previous?.mnemonics;
		if (previous) {
			closeSubmenu();
			previous.popup.remove();
			heads[previous.index].head.classList.remove('vo-selected');
			heads[previous.index].head.setAttribute('aria-expanded', 'false');
		}
		const { head, menu } = heads[index];
		const rawAnchor = head.getBoundingClientRect();
		const hasAnchorBox = rawAnchor.right > rawAnchor.left || rawAnchor.bottom > rawAnchor.top;
		if (!hasAnchorBox && !press) {
			return;
		}
		const anchor = hasAnchorBox
			? rawAnchor
			: { left: press!.x, top: press!.y, right: press!.x, bottom: press!.y };
		const { popup, items } = build(menu.rows(), mnemonics, false);
		popup.style.visibility = 'hidden';
		const shield = previous?.shield ?? makeShield();
		const mountHost = getPopupMountHost();
		if (!previous || shield.parentElement !== mountHost) mountHost.append(shield);
		mountHost.append(popup);
		const focus = previous ? previous.focus : document.activeElement;
		open = {
			index,
			popup,
			items,
			selected: null,
			submenu: null,
			shield,
			press: press ?? previous?.press ?? null,
			mnemonics,
			focus,
		};
		head.classList.add('vo-selected');
		head.setAttribute('aria-expanded', 'true');
		bar.classList.add('vo-active');
		bar.classList.toggle('vo-mnemonics', mnemonics);
		if (!previous) {
			window.addEventListener('keydown', keydown, true);
			window.addEventListener('blur', close);
			window.addEventListener('resize', close);
			options.onOpen?.();
		}
		const { width, height } = popup.getBoundingClientRect();
		const workarea = readHostWorkareaInsets(document);
		const { left, top } = computeMenuPopupPosition(
			anchor,
			{ width, height },
			{ width: window.innerWidth, height: window.innerHeight },
			workarea
		);
		popup.style.left = `${left}px`;
		popup.style.top = `${top}px`;
		popup.style.visibility = '';
		popup.focus({ preventScroll: true });
		if (keyboard) step(1, true);
	};

	let pointerHandledClick = false;
	let pointerClickResetTimer: ReturnType<typeof setTimeout> | null = null;
	const scheduleResetPointerHandledClick = (): void => {
		if (pointerClickResetTimer !== null) {
			clearTimeout(pointerClickResetTimer);
		}
		pointerClickResetTimer = setTimeout(() => {
			pointerClickResetTimer = null;
			pointerHandledClick = false;
		}, 0);
	};
	bar.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return;
		const index = heads.findIndex(({ head }) => head.contains(event.target as Node));
		if (index < 0) return;
		if (pointerClickResetTimer !== null) {
			clearTimeout(pointerClickResetTimer);
			pointerClickResetTimer = null;
		}
		pointerHandledClick = true;
		event.preventDefault();
		event.stopPropagation();
		if (open?.index === index) close();
		else show(index, { x: event.clientX, y: event.clientY }, false);
	});
	bar.addEventListener('pointerup', () => {
		if (pointerHandledClick) scheduleResetPointerHandledClick();
	});
	bar.addEventListener('pointercancel', () => {
		if (pointerHandledClick) scheduleResetPointerHandledClick();
	});
	bar.addEventListener('dragstart', (event) => event.preventDefault());
	bar.addEventListener('click', (event) => {
		const index = heads.findIndex(({ head }) => head.contains(event.target as Node));
		if (index < 0) return;
		event.preventDefault();
		event.stopPropagation();
		if (pointerHandledClick) {
			if (pointerClickResetTimer !== null) {
				clearTimeout(pointerClickResetTimer);
				pointerClickResetTimer = null;
			}
			pointerHandledClick = false;
			return;
		}
		if (open?.index === index) close();
		else show(index, null, false);
	});
	bar.addEventListener('contextmenu', (event) => event.preventDefault());

	return {
		element: bar,
		isOpen: () => open !== null,
		close,
		dispose() {
			if (pointerClickResetTimer !== null) {
				clearTimeout(pointerClickResetTimer);
				pointerClickResetTimer = null;
			}
			close();
		},
	};
}
