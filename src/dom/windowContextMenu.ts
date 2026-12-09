// xfwm4's window menu (menu.c menuitems[] and events.c show_window_menu ()), drawn and driven
// as a GTK 3 menu: Adwaita's menu, menuitem, check, radio, arrow and separator nodes, or the
// colors of an Arc palette from gtkTheme.ts. Every entry runs the same window operation as the
// titlebar buttons; entries this window manager has no operation for (Always Below Other
// Windows, Move to Another Monitor) are left out instead of drawn dead.
import './windowContextMenu.css';
import { getWorkspaces } from './workspaces';

export interface WindowContextMenuOptions {
	window: HTMLElement;
	titlebar(): HTMLElement;
	focus(): void;
	minimize(): void;
	minimizeOthers(): void;
	close(): void;
	toggleMaximize(): void;
	isMaximized(): boolean;
	isFullscreen(): boolean;
	toggleFullscreen(): void;
	isResizable(): boolean;
	isTransient(): boolean;
	isAlwaysOnTop(): boolean;
	setAlwaysOnTop(above: boolean): void;
	isShaded(): boolean;
	toggleShade(): void;
	isSticky(): boolean;
	toggleStick(): void;
	moveToWorkspace(index: number): void;
	move(): void;
	resize(): void;
}

interface Entry {
	// A GTK mnemonic label: '_' marks the mnemonic, as gtk_menu_item_new_with_mnemonic () reads it.
	label: string;
	// gtk_menu_item_new_with_label (): the label is shown as is.
	plain?: boolean;
	kind?: 'check' | 'radio';
	checked?: boolean;
	sensitive?: boolean;
	activate?: () => void;
	submenu?: () => Row[];
}
type Row = Entry | 'separator';

interface Item {
	element: HTMLElement;
	entry: Entry;
	mnemonic: string | null;
}
interface Level {
	element: HTMLElement;
	items: Item[];
	selected: Item | null;
}

// GtkSettings gtk-menu-popup-delay: the time the pointer rests on an item before its submenu opens.
const popupDelay = 225;
let serial = 0;
let current: { window: HTMLElement; dismiss(): void } | null = null;

const sensitive = (item: Item): boolean => item.entry.sensitive !== false;

const labelNode = (entry: Entry): { node: HTMLElement; mnemonic: string | null } => {
	const node = document.createElement('span');
	node.className = 'vo-gtk-menu-label';
	const index = entry.plain ? -1 : entry.label.indexOf('_');
	if (index < 0 || index === entry.label.length - 1) {
		node.textContent = entry.label;
		return { node, mnemonic: null };
	}
	const key = entry.label[index + 1];
	const underline = document.createElement('span');
	underline.className = 'vo-gtk-mnemonic';
	underline.textContent = key;
	node.append(entry.label.slice(0, index), underline, entry.label.slice(index + 2));
	return { node, mnemonic: key.toLowerCase() };
};

interface PopupOptions {
	window: HTMLElement;
	x: number;
	y: number;
	// opened from the keyboard: the first item is selected and the mnemonics are underlined
	keyboard: boolean;
	// opened by a button press: GTK ignores that button's release until the pointer moves
	pointer: { x: number; y: number } | null;
	done(): void;
}

const popup = (rows: Row[], options: PopupOptions): void => {
	current?.dismiss();
	const levels: Level[] = [];
	let timer = 0;
	let contextTimer = 0;
	let ignoreRelease = options.pointer !== null;
	let mnemonics = options.keyboard;
	const root = document.getElementById('vibeos-root') ?? document.body;
	const font = getComputedStyle(root);

	const contains = (node: EventTarget | null): boolean =>
		node instanceof Node && levels.some((level) => level.element.contains(node));
	const closeAfter = (depth: number): void => {
		clearTimeout(timer);
		for (const level of levels.splice(depth + 1)) level.element.remove();
		const parent = levels[depth]?.selected?.element;
		parent?.setAttribute('aria-expanded', 'false');
	};
	const select = (depth: number, item: Item | null): void => {
		const level = levels[depth];
		if (!level || level.selected === item) return;
		closeAfter(depth);
		level.selected?.element.classList.remove('vo-selected');
		level.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) level.element.setAttribute('aria-activedescendant', item.element.id);
		else level.element.removeAttribute('aria-activedescendant');
	};
	const place = (element: HTMLElement, x: number, y: number, flipX: number): void => {
		const { width, height } = element.getBoundingClientRect();
		// GTK flips a menu that would leave the monitor to the other side of the anchor, then
		// keeps it on the monitor.
		let left = x + width > innerWidth - 4 ? flipX - width : x;
		let top = y + height > innerHeight - 4 ? y - height : y;
		left = Math.max(4, Math.min(left, Math.max(4, innerWidth - width - 4)));
		top = Math.max(4, Math.min(top, Math.max(4, innerHeight - height - 4)));
		element.style.left = `${Math.round(left)}px`;
		element.style.top = `${Math.round(top)}px`;
	};
	const build = (entries: Row[], depth: number): Level => {
		const element = document.createElement('div');
		element.className = 'vo-window-popup vo-gtk-menu vgtk-theme';
		element.classList.toggle('vo-mnemonics', mnemonics);
		element.setAttribute('role', 'menu');
		element.setAttribute('aria-label', depth === 0 ? 'Window menu' : 'Workspaces');
		element.tabIndex = -1;
		element.style.fontFamily = font.fontFamily;
		element.style.fontSize = font.fontSize;
		element.style.fontWeight = font.fontWeight;
		element.style.fontStyle = font.fontStyle;
		const level: Level = { element, items: [], selected: null };
		// GtkMenu reserve-toggle-size: once one item has a check or radio, every label lines up
		// after the indicator's width.
		const toggles = entries.some((row) => row !== 'separator' && row.kind);
		for (const row of entries) {
			if (row === 'separator') {
				const separator = document.createElement('div');
				separator.className = 'vo-gtk-menu-separator';
				separator.setAttribute('role', 'separator');
				element.append(separator);
				continue;
			}
			const node = document.createElement('div');
			node.className = 'vo-gtk-menuitem';
			node.id = `vo-gtk-menuitem-${++serial}`;
			node.setAttribute('role', row.kind === 'check' ? 'menuitemcheckbox' : row.kind === 'radio' ? 'menuitemradio' : 'menuitem');
			if (row.kind) node.setAttribute('aria-checked', String(!!row.checked));
			if (row.sensitive === false) node.setAttribute('aria-disabled', 'true');
			if (toggles) {
				const toggle = document.createElement('span');
				toggle.className = 'vo-gtk-toggle';
				if (row.kind) {
					toggle.dataset.kind = row.kind;
					toggle.dataset.checked = String(!!row.checked);
				}
				node.append(toggle);
			}
			const { node: label, mnemonic } = labelNode(row);
			node.append(label);
			if (row.submenu) {
				node.setAttribute('aria-haspopup', 'menu');
				node.setAttribute('aria-expanded', 'false');
				const arrow = document.createElement('span');
				arrow.className = 'vo-gtk-menu-arrow';
				node.append(arrow);
			}
			const item: Item = { element: node, entry: row, mnemonic };
			level.items.push(item);
			element.append(node);
			node.addEventListener('pointermove', (event) => {
				if (ignoreRelease && options.pointer && Math.hypot(event.clientX - options.pointer.x, event.clientY - options.pointer.y) > 3)
					ignoreRelease = false;
				const at = levels.indexOf(level);
				if (at < 0) return;
				// the pointer back on a parent item keeps its open submenu
				if (level.selected === item) return;
				select(at, sensitive(item) ? item : null);
				if (sensitive(item) && item.entry.submenu) timer = window.setTimeout(() => openSubmenu(at, item, false), popupDelay);
			});
			node.addEventListener('pointerup', (event) => {
				if (ignoreRelease) {
					ignoreRelease = false;
					return;
				}
				event.preventDefault();
				activate(levels.indexOf(level), item);
			});
		}
		element.addEventListener('pointerleave', (event) => {
			const at = levels.indexOf(level);
			// leaving for the open submenu keeps the parent item selected, as GTK does
			if (at < 0 || levels[at + 1]?.element.contains(event.relatedTarget as Node | null)) return;
			if (!levels[at + 1]) select(at, null);
		});
		element.addEventListener('pointerdown', (event) => {
			// a press inside the menu neither focuses nor reaches what is below it
			event.preventDefault();
			event.stopPropagation();
			ignoreRelease = false;
		});
		element.addEventListener('contextmenu', (event) => event.preventDefault());
		document.body.append(element);
		return level;
	};
	const openSubmenu = (depth: number, item: Item, selectFirst: boolean): void => {
		clearTimeout(timer);
		if (!item.entry.submenu || !sensitive(item) || levels[depth]?.selected !== item) return;
		if (!levels[depth + 1]) {
			const level = build(item.entry.submenu(), depth + 1);
			levels.push(level);
			item.element.setAttribute('aria-expanded', 'true');
			const parent = levels[depth].element.getBoundingClientRect();
			const anchor = item.element.getBoundingClientRect();
			// GtkMenu lines the submenu's first item up with its parent item (4 px of menu padding)
			// and overlaps the parent menu by its horizontal-offset of 2 px.
			place(level.element, parent.right - 2, anchor.top - 4, parent.left + 2);
		}
		if (selectFirst) step(depth + 1, 1, true);
	};
	const step = (depth: number, direction: 1 | -1, fromEdge = false): void => {
		const level = levels[depth];
		const items = level.items.filter(sensitive);
		if (!items.length) return;
		const index = fromEdge || !level.selected ? -1 : items.indexOf(level.selected);
		const next =
			index < 0
				? direction > 0
					? items[0]
					: items[items.length - 1]
				: items[(index + direction + items.length) % items.length];
		select(depth, next);
	};
	const activate = (depth: number, item: Item): void => {
		if (depth < 0 || !sensitive(item)) return;
		if (item.entry.submenu) {
			select(depth, item);
			openSubmenu(depth, item, true);
			return;
		}
		dismiss();
		item.entry.activate?.();
	};
	const showMnemonics = (): void => {
		mnemonics = true;
		for (const level of levels) level.element.classList.add('vo-mnemonics');
	};
	const keydown = (event: KeyboardEvent): void => {
		// an open GTK menu grabs the keyboard: no key reaches a window while it is up
		event.preventDefault();
		event.stopPropagation();
		const depth = levels.length - 1;
		const level = levels[depth];
		if (event.key === 'Alt') return showMnemonics();
		if (event.key === 'Escape') {
			dismiss();
			options.done();
			return;
		}
		if (event.key === 'ArrowDown') return step(depth, 1);
		if (event.key === 'ArrowUp') return step(depth, -1);
		if (event.key === 'Home') return step(depth, 1, true);
		if (event.key === 'End') return step(depth, -1, true);
		if (event.key === 'ArrowRight') {
			if (level.selected?.entry.submenu) openSubmenu(depth, level.selected, true);
			return;
		}
		if (event.key === 'ArrowLeft') {
			if (depth > 0) closeAfter(depth - 1);
			return;
		}
		if (event.key === 'Enter' || event.key === ' ') {
			if (level.selected) activate(depth, level.selected);
			return;
		}
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
		const key = event.key.toLowerCase();
		const matches = level.items.filter((item) => item.mnemonic === key && sensitive(item));
		// one item with the mnemonic runs; several share the key and the key cycles through them
		if (matches.length === 1) activate(depth, matches[0]);
		else if (matches.length > 1) {
			const index = level.selected ? matches.indexOf(level.selected) : -1;
			select(depth, matches[(index + 1) % matches.length]);
		}
	};
	const outside = (event: Event): void => {
		if (!contains(event.target)) dismiss();
	};
	const onGlobalDismiss = (event: Event): void => {
		const source = (event as CustomEvent<{ source?: unknown }>).detail?.source;
		if (source !== levels[0]?.element) dismiss();
	};
	const dismiss = (): void => {
		if (current?.dismiss !== dismiss) return;
		current = null;
		clearTimeout(timer);
		clearTimeout(contextTimer);
		for (const level of levels.splice(0)) level.element.remove();
		window.removeEventListener('keydown', keydown, true);
		document.removeEventListener('pointerdown', outside, true);
		document.removeEventListener('mousedown', outside, true);
		document.removeEventListener('contextmenu', outside, true);
		window.removeEventListener('blur', dismiss);
		window.removeEventListener('resize', dismiss);
		window.removeEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
	};
	current = { window: options.window, dismiss };
	const first = build(rows, 0);
	levels.push(first);
	window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: first.element } }));
	place(first.element, options.x, options.y, options.x);
	first.element.focus({ preventScroll: true });
	if (options.keyboard) step(0, 1, true);
	window.addEventListener('keydown', keydown, true);
	document.addEventListener('pointerdown', outside, true);
	document.addEventListener('mousedown', outside, true);
	// Defer the capture-phase contextmenu dismiss until after the current
	// pointerup/contextmenu turn so a titlebar right-click does not dismiss
	// the menu it just opened.
	contextTimer = window.setTimeout(() => {
		contextTimer = 0;
		if (current?.dismiss === dismiss) document.addEventListener('contextmenu', outside, true);
	}, 0);
	window.addEventListener('blur', dismiss);
	window.addEventListener('resize', dismiss);
	window.addEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
};

export interface WindowContextMenu {
	// xfwm4's popup_menu_key (Alt+Space by default): src/dom/desktop.ts runs it from the
	// binding on the Keyboard tab of xfwm4-settings, so a rebound key opens the menu instead
	popupFromKeyboard(): void;
	popupFromPointer(x: number, y: number): void;
	dispose(): void;
}

export const createWindowContextMenu = (options: WindowContextMenuOptions): WindowContextMenu => {
	const workspaceRows = (): Row[] => {
		const workspaces = getWorkspaces();
		if (!workspaces) return [];
		const here = workspaces.workspaceOf(options.window);
		// menu.c menu_workspace (): "_N (name)" for the first nine, the bare number without a name
		return Array.from({ length: workspaces.count() }, (_, index) => {
			const name = workspaces.name(index);
			const number = index + 1;
			const mnemonic = number < 10 && !name.includes('_');
			return {
				label: name ? (mnemonic ? `_${number} (${name})` : `${number} (${name})`) : mnemonic ? `_${number}` : `${number}`,
				plain: !mnemonic,
				sensitive: index !== here,
				activate: () => options.moveToWorkspace(index),
			};
		});
	};
	// events.c show_window_menu (): which items show and which are insensitive for this window
	const rows = (): Row[] => {
		const maximized = options.isMaximized();
		const fullscreen = options.isFullscreen();
		const resizable = options.isResizable();
		const transient = options.isTransient();
		const sticky = options.isSticky();
		const above = options.isAlwaysOnTop();
		const shaded = options.isShaded();
		return [
			{ label: maximized ? 'Unma_ximize' : 'Ma_ximize', sensitive: !fullscreen && (maximized || resizable), activate: options.toggleMaximize },
			{ label: fullscreen ? 'Leave _Fullscreen' : '_Fullscreen', sensitive: fullscreen || resizable, activate: options.toggleFullscreen },
			{ label: 'Mi_nimize', activate: options.minimize },
			{ label: 'Minimize _Other Windows', activate: options.minimizeOthers },
			{ label: '_Move', sensitive: !fullscreen, activate: options.move },
			{ label: '_Resize', sensitive: resizable && !maximized && !fullscreen && !shaded, activate: options.resize },
			'separator',
			// radio items: the checked one is already the window's layer and does nothing
			{ label: 'Always on _Top', kind: 'radio', checked: above, sensitive: !transient, activate: () => options.setAlwaysOnTop(true) },
			{ label: '_Same as Other Windows', kind: 'radio', checked: !above, sensitive: !transient, activate: () => options.setAlwaysOnTop(false) },
			'separator',
			{ label: shaded ? 'Roll Window Down' : 'Roll Window Up', activate: options.toggleShade },
			'separator',
			{ label: 'Always on _Visible Workspace', kind: 'check', checked: sticky, sensitive: !transient, activate: options.toggleStick },
			{ label: 'Move to Another _Workspace', sensitive: !transient && !sticky && !!getWorkspaces(), submenu: workspaceRows },
			'separator',
			{ label: '_Close', activate: options.close },
		];
	};
	const open = (x: number, y: number, keyboard: boolean, pointer: { x: number; y: number } | null): void => {
		if (!options.window.isConnected || options.window.hidden) return;
		popup(rows(), { window: options.window, x, y, keyboard, pointer, done: options.focus });
	};
	return {
		// the active window's menu under its title, with the first item selected
		popupFromKeyboard() {
			if (!options.window.classList.contains('vo-active') || options.window.closest('[inert]') || current) return;
			const title = options.titlebar().getBoundingClientRect();
			open(title.left, title.bottom, true, null);
		},
		popupFromPointer(x, y) {
			open(x, y, false, null);
		},
		dispose() {
			if (current?.window === options.window) current.dismiss();
		},
	};
};
