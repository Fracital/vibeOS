// Browser adaptation of the xfce4-panel context menus: the plugin menu from
// xfce_panel_plugin_menu_get() in libxfce4panel/xfce-panel-plugin.c and the
// panel window menu from panel_window_menu_popup() in panel/panel-window.c.
// The popup itself is shared by plugins (launcher arrow, session menu).
import { iconUrl } from './types';
import './panelContextMenu.css';

export interface PanelMenuEntry {
	label?: string;
	icon?: string;
	header?: boolean;
	separator?: boolean;
	checked?: boolean;
	disabled?: boolean;
	title?: string;
	submenu?: PanelMenuEntry[];
	activate?(): void;
}
export interface PanelPopup {
	show(entries: PanelMenuEntry[], at: { x: number; y: number } | HTMLElement): void;
	dismiss(): void;
	contains(target: EventTarget | null): boolean;
	isOpen(): boolean;
	destroy(): void;
}

// Place a popup next to its anchor on the side facing away from the panel edge,
// like xfce_panel_plugin_position_menu().
const anchorPoint = (anchor: HTMLElement, width: number, height: number): { x: number; y: number } => {
	const rect = anchor.getBoundingClientRect();
	const edge = anchor.closest<HTMLElement>('.vo-panel')?.dataset.edge ?? 'top';
	if (edge === 'bottom') return { x: rect.left, y: rect.top - height };
	if (edge === 'left') return { x: rect.right, y: rect.top };
	if (edge === 'right') return { x: rect.left - width, y: rect.top };
	return { x: rect.left, y: rect.bottom };
};

export const createPanelPopup = (root: HTMLElement): PanelPopup => {
	const menus: HTMLElement[] = [];
	const closeFrom = (level: number): void => {
		for (const menu of menus.splice(level)) menu.remove();
		if (level > 0 && menus[level - 1]) {
			for (const expanded of menus[level - 1].querySelectorAll('[aria-expanded="true"]'))
				expanded.setAttribute('aria-expanded', 'false');
		}
	};
	const dismiss = (): void => closeFrom(0);
	const contains = (target: EventTarget | null): boolean =>
		target instanceof Node && menus.some((menu) => menu.contains(target));
	const place = (menu: HTMLElement, x: number, y: number, flip = false): void => {
		const { width, height } = menu.getBoundingClientRect();
		const left = flip && x + width > innerWidth - 4 ? x - width : x;
		const top = flip && y + height > innerHeight - 4 ? y - height : y;
		menu.style.left = Math.round(Math.max(4, Math.min(left, Math.max(4, innerWidth - width - 4)))) + 'px';
		menu.style.top = Math.round(Math.max(4, Math.min(top, Math.max(4, innerHeight - height - 4)))) + 'px';
	};
	const render = (entries: PanelMenuEntry[], level: number): HTMLElement => {
		closeFrom(level);
		const menu = document.createElement('nav');
		menu.className = 'vo-panel-popup vgtk-theme' + (level ? ' vo-panel-submenu' : '');
		menu.setAttribute('role', 'menu');
		menu.setAttribute('aria-label', level ? 'Panel submenu' : 'Panel context menu');
		for (const entry of entries) {
			if (entry.separator) {
				const line = document.createElement('div');
				line.className = 'vo-panel-popup-separator';
				line.setAttribute('role', 'separator');
				menu.append(line);
				continue;
			}
			const item = document.createElement('button');
			item.type = 'button';
			item.className = 'vo-panel-popup-item' + (entry.header ? ' vo-panel-popup-header' : '');
			item.setAttribute('role', entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
			if (entry.checked !== undefined) item.setAttribute('aria-checked', String(entry.checked));
			item.disabled = !!entry.disabled || !!entry.header;
			if (entry.title) item.title = entry.title;
			const mark = document.createElement('span');
			mark.className = 'vo-panel-popup-mark';
			if (entry.icon) {
				const picture = document.createElement('img');
				picture.src = iconUrl(entry.icon);
				picture.alt = '';
				mark.append(picture);
			} else if (entry.checked) mark.textContent = '✓';
			const caption = document.createElement('span');
			caption.className = 'vo-panel-popup-label';
			caption.textContent = entry.label ?? '';
			item.append(mark, caption);
			if (entry.submenu) {
				item.setAttribute('aria-haspopup', 'menu');
				item.setAttribute('aria-expanded', 'false');
				const arrow = document.createElement('span');
				arrow.className = 'vo-panel-popup-arrow';
				arrow.textContent = '▸';
				arrow.setAttribute('aria-hidden', 'true');
				item.append(arrow);
				const open = (): void => {
					if (menus[level + 1]?.dataset.owner === entry.label) return;
					const child = render(entry.submenu!, level + 1);
					child.dataset.owner = entry.label ?? '';
					item.setAttribute('aria-expanded', 'true');
					const rect = item.getBoundingClientRect();
					const childRect = child.getBoundingClientRect();
					const x =
						rect.right + childRect.width > innerWidth - 4 ? rect.left - childRect.width : rect.right;
					const y =
						rect.top - 4 + childRect.height > innerHeight - 4
							? rect.bottom - childRect.height + 4
							: rect.top - 4;
					place(child, x, y);
				};
				item.addEventListener('click', (event) => {
					event.stopPropagation();
					open();
					menus[level + 1]
						?.querySelector<HTMLButtonElement>('button:not(:disabled)')
						?.focus({ preventScroll: true });
				});
				item.addEventListener('pointerenter', open);
				item.addEventListener('keydown', (event) => {
					if (event.key !== 'ArrowRight') return;
					event.preventDefault();
					event.stopPropagation();
					open();
					menus[level + 1]
						?.querySelector<HTMLButtonElement>('button:not(:disabled)')
						?.focus({ preventScroll: true });
				});
			} else {
				item.addEventListener('pointerenter', () => closeFrom(level + 1));
				item.addEventListener('click', (event) => {
					event.stopPropagation();
					dismiss();
					entry.activate?.();
				});
			}
			menu.append(item);
		}
		root.append(menu);
		menus[level] = menu;
		return menu;
	};
	const show = (entries: PanelMenuEntry[], at: { x: number; y: number } | HTMLElement): void => {
		const menu = render(entries, 0);
		window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: menu } }));
		const rect = menu.getBoundingClientRect();
		const point = at instanceof HTMLElement ? anchorPoint(at, rect.width, rect.height) : at;
		place(menu, point.x, point.y, !(at instanceof HTMLElement));
		menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
	};
	const outside = (event: Event): void => {
		if (menus.length && !contains(event.target)) dismiss();
	};
	const onGlobalDismiss = (event: Event): void => {
		const source = (event as CustomEvent<{ source?: unknown }>).detail?.source;
		if (menus.length && source !== menus[0]) dismiss();
	};
	const keyboard = (event: KeyboardEvent): void => {
		if (!menus.length) return;
		const level = menus.findIndex((menu) => menu.contains(document.activeElement));
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			dismiss();
		} else if (event.key === 'ArrowLeft' && level > 0) {
			event.preventDefault();
			const owner = menus[level].dataset.owner;
			closeFrom(level);
			[...menus[level - 1].querySelectorAll<HTMLButtonElement>('button')]
				.find((item) => item.textContent?.startsWith(owner ?? ''))
				?.focus();
		} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const menu = menus[Math.max(0, level)];
			const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
			const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
			const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
			buttons[next]?.focus();
		}
	};
	document.addEventListener('pointerdown', outside, true);
	document.addEventListener('mousedown', outside, true);
	document.addEventListener('contextmenu', outside, true);
	document.addEventListener('keydown', keyboard, true);
	window.addEventListener('blur', dismiss);
	window.addEventListener('resize', dismiss);
	window.addEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
	return {
		show,
		dismiss,
		contains,
		isOpen: () => menus.length > 0,
		destroy() {
			document.removeEventListener('pointerdown', outside, true);
			document.removeEventListener('mousedown', outside, true);
			document.removeEventListener('contextmenu', outside, true);
			document.removeEventListener('keydown', keyboard, true);
			window.removeEventListener('blur', dismiss);
			window.removeEventListener('resize', dismiss);
			window.removeEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
			dismiss();
		},
	};
};

export interface PanelPluginTarget {
	id: number;
	name: string;
	configurable: boolean;
	// Items a plugin adds with xfce_panel_plugin_menu_insert_item().
	extra?: PanelMenuEntry[];
}
export interface PanelContextMenuActions {
	root: HTMLElement;
	popup: PanelPopup;
	pluginAt(target: Element): PanelPluginTarget | null;
	panelAt(target: Element): number | null;
	isLocked(panel: number): boolean;
	setLocked(panel: number, locked: boolean): void;
	properties(plugin: number): void;
	about(plugin: number): void;
	move(plugin: number): void;
	remove(plugin: number): void;
	addItems(panel: number): void;
	preferences(panel: number): void;
	logout(): void;
	help(): void;
	aboutPanel(): void;
}

export const createPanelContextMenu = (actions: PanelContextMenuActions) => {
	const panelItems = (panel: number, check: boolean): PanelMenuEntry[] => [
		{ label: 'Add New Items...', icon: 'actions/16/list-add.png', activate: () => actions.addItems(panel) },
		{
			label: 'Panel Preferences...',
			icon: 'categories/16/preferences-system.png',
			activate: () => actions.preferences(panel),
		},
		{ separator: true },
		...(check
			? [
					{
						label: 'Lock Panel',
						checked: actions.isLocked(panel),
						activate: () => actions.setLocked(panel, !actions.isLocked(panel)),
					},
					{ separator: true },
				]
			: []),
		{ label: 'Log Out', icon: 'actions/16/system-log-out.png', activate: actions.logout },
		{ separator: true },
		{ label: 'Help', icon: 'apps/16/help-browser.png', activate: actions.help },
		{ label: 'About', icon: 'status/16/dialog-information.png', activate: actions.aboutPanel },
	];
	const entriesFor = (target: Element): PanelMenuEntry[] | null => {
		const panel = actions.panelAt(target);
		if (panel === null) return null;
		const plugin = actions.pluginAt(target);
		if (!plugin) return [{ label: 'Panel', header: true }, { separator: true }, ...panelItems(panel, true)];
		return [
			{ label: plugin.name, header: true },
			...(plugin.extra ?? []),
			{ separator: true },
			// Upstream only shows Properties for plugins with PLUGIN_FLAG_SHOW_CONFIGURE.
			...(plugin.configurable
				? [
						{
							label: 'Properties',
							icon: 'actions/16/document-properties.png',
							activate: () => actions.properties(plugin.id),
						},
					]
				: []),
			{ label: 'About', icon: 'status/16/dialog-information.png', activate: () => actions.about(plugin.id) },
			{ label: 'Move', icon: 'actions/16/go-next.png', activate: () => actions.move(plugin.id) },
			{ separator: true },
			{ label: 'Remove', icon: 'actions/16/list-remove.png', activate: () => actions.remove(plugin.id) },
			{ separator: true },
			{ label: 'Panel', submenu: panelItems(panel, false) },
		];
	};
	const show = (target: Element, clientX: number, clientY: number): boolean => {
		const entries = entriesFor(target);
		if (!entries) return false;
		actions.popup.show(entries, { x: clientX, y: clientY });
		return true;
	};
	const context = (event: MouseEvent): void => {
		if (event.defaultPrevented || !(event.target instanceof Element)) return;
		if (!event.target.closest('.vo-panel')) return;
		if (event.target.closest('.vo-docklike-item, .vo-docklike-popup')) return;
		if (!show(event.target, event.clientX, event.clientY)) return;
		event.preventDefault();
		event.stopPropagation();
	};
	actions.root.addEventListener('contextmenu', context);
	return {
		show,
		dismiss: actions.popup.dismiss,
		contains: actions.popup.contains,
		destroy() {
			actions.root.removeEventListener('contextmenu', context);
			actions.popup.dismiss();
		},
	};
};
