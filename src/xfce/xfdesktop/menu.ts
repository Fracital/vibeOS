// xfdesktop src/menu.c and src/xfdesktop-file-icon-manager.c, 37729c47.
// Copyright (c) 2004-2008 Brian J. Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Root menus are prepared in the worker and displayed synchronously by the view.
// Deferred: custom ThunarX providers, MIME app lists.
import type { DesktopEntry, MenuNode, MenuTree, PlatformServices, Garcon, XfconfChannel } from '../../vgtk/platform/index.ts';
import { buildWindowListMenu, windowListSettings, windowlistPopulate, workspaceGroupProvider, prepareWindowListIcons, type WindowListMenu } from './windowlist.ts';
import { windowStateProvider } from './window-state.ts';
import { menuIconProperties, type DesktopIcon, type MenuCache, type MenuIcon, type MenuItem } from './messages.ts';

export const separator = (): MenuItem => ({ kind: 'separator' });
export const item = (label: string, action: string, icon?: MenuIcon | string, sensitive = true): MenuItem => ({ kind: 'item', label, action, ...menuIconProperties(icon), sensitive });
export const submenu = (label: string, children: MenuItem[], icon?: MenuIcon | string): MenuItem => ({ kind: 'submenu', label, children, ...menuIconProperties(icon) });

// menu.c: the Garcon tree is lazily loaded, invalidated when hidden,
// and released when the application is shut down.
export class DesktopMenu {
	private channel?: XfconfChannel;
	private signal?: number;
	private unsubscribe?: () => void;
	private tree?: Promise<MenuTree>;
	private inited = false;
	show = true;
	showIcons = true;

	constructor(private readonly garcon: Garcon, private readonly changed: () => void) {}

	init(channel?: XfconfChannel): void {
		if (this.inited) throw Error('Desktop menu already initialized');
		this.inited = true;
		this.channel = channel;
		this.show = channel?.getCached<boolean>('/desktop-menu/show', true) !== false;
		if (this.show && channel) this.showIcons = channel.getCached<boolean>('/desktop-menu/show-icons', true) !== false;
		this.signal = channel?.connect('property-changed', (_, path, value) => this.settingsChanged(path, value));
		this.unsubscribe = this.garcon.subscribe(() => { this.tree = undefined; this.changed(); });
		this.tree = undefined;
		this.changed();
	}

	settingsChanged(path: string, value: unknown): void {
		if (path === '/desktop-menu/show') {
			this.show = typeof value === 'boolean' ? value : true;
			if (!this.show) this.tree = undefined;
		} else if (path === '/desktop-menu/show-icons') {
			this.showIcons = typeof value === 'boolean' ? value : true;
		} else return;
		this.changed();
	}

	async load(): Promise<MenuNode[]> {
		if (!this.show) return [];
		const tree = this.tree ??= this.garcon.load();
		try {
			const result = await tree;
			return this.show && this.tree === tree ? result.children : [];
		} catch (error) {
			if (this.tree === tree) this.tree = undefined;
			throw error;
		}
	}

	cleanup(channel?: XfconfChannel): void {
		if (!this.inited) return;
		if (this.signal !== undefined) (channel ?? this.channel)?.disconnect(this.signal);
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.signal = undefined;
		this.channel = undefined;
		this.tree = undefined;
		this.inited = false;
	}
}

export function menuPopulate(menu: MenuItem[] | null, applications: MenuItem[], show: boolean, icon?: MenuIcon | string): MenuItem[] | null {
	if (!show) return menu;
	if (menu === null) return applications;
	menu.push(separator(), submenu('Applications', applications, icon));
	return menu;
}

const iconNames = {
	'create-launcher': 'application-x-executable', 'create-link': 'insert-link',
	'create-folder': 'folder-new', 'create-document': 'document-new',
	'create-empty': 'text-x-generic', paste: 'edit-paste',
	'open-desktop': 'document-open', arrange: 'view-sort-ascending',
	next: 'go-next', settings: 'preferences-desktop-wallpaper',
	applications: 'applications-other', open: 'document-open', execute: 'system-run',
	'edit-launcher': 'gtk-edit', 'open-with': 'document-open',
	cut: 'edit-cut', copy: 'edit-copy', trash: 'user-trash', delete: 'edit-delete',
	properties: 'document-properties', 'empty-trash': 'user-trash',
	'workspace-add': 'list-add', 'workspace-remove': 'list-remove',
} as const;

// The mounted desktop and popup use the active display monitor's GTK
// scale factor. Request the native-density asset, not a scaled-up 1x icon.
export function menuWidgetScale(display: PlatformServices['display']): number {
	const monitors = display.monitors();
	const active = monitors.find(monitor => monitor.id === display.activeMonitor()) ?? monitors[0];
	return Math.max(1, Math.round(active?.scale ?? 1));
}

export async function buildMenuCache(
	services: PlatformServices, options: { showApps: boolean; showAppIcons: boolean; canCycle: boolean; canPaste: boolean; templates?: string; windowList?: ReturnType<typeof windowListSettings>; windowListMenu?: WindowListMenu; desktopMenu?: DesktopMenu },
): Promise<{ cache: MenuCache; applications: Map<string, DesktopEntry>; templates: Map<string, string> }> {
	const scale = menuWidgetScale(services.display);
	const icons: Record<string, MenuIcon> = {};
	await Promise.all(Object.entries(iconNames).map(async ([key, name]) => {
		// xfdesktop_file_icon_manager: add_menu_item receives a GThemedIcon.
		const icon = await services.icons.lookup(name, 16, scale, { gicon: true });
		if (icon) icons[key] = { url: icon.url, symbolic: icon.symbolic };
	}));
	const applications = new Map<string, DesktopEntry>();
	const convert = async (nodes: MenuNode[]): Promise<MenuItem[]> => {
		const entries = await Promise.all(nodes.map(async (node): Promise<MenuItem | null> => {
			switch (node.kind) {
				case 'separator': return separator();
				case 'menu': {
					const [children, icon] = await Promise.all([
						convert(node.children),
						options.showAppIcons && node.icon ? services.icons.lookup(node.icon, 16, scale) : Promise.resolve(undefined),
					]);
					return children.length ? submenu(node.name, children, icon) : null;
				}
				case 'item': {
					const entry = node.entry;
					const key = entry.id;
					applications.set(key, entry);
					const icon = options.showAppIcons && entry.icon ? await services.icons.lookup(entry.icon, 16, scale) : undefined;
					return item(entry.name, 'application:' + key, icon);
				}
			}
		}));
		return entries.filter((entry): entry is MenuItem => entry !== null);
	};
	const appItems = options.showApps ? await convert(options.desktopMenu ? await options.desktopMenu.load() : (await services.garcon.load()).children) : [];
	const templates = new Map<string, string>();
	const scanTemplates = async (directory: string, depth: number): Promise<MenuItem[]> => {
		// Bound recursion for directory symlinks and pathological trees.
		if (depth > 16 || templates.size >= 1024) return [];
		let names: string[];
		try { names = await services.fs.readDir(directory); } catch { return []; }
		const files = [];
		for (const name of names) {
			if (!name || name.startsWith('.') || name.endsWith('~') || name.includes('/')) continue;
			const path = directory.replace(/\/$/, '') + '/' + name;
			try {
				const info = await services.fs.stat(path);
				if (!info.hidden) files.push({ name, path, info });
			} catch { /* file removed since enumeration */ }
		}
		files.sort((a, b) => Number(b.info.directory) - Number(a.info.directory) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		const result: MenuItem[] = [];
		for (const file of files) {
			if (templates.size >= 1024) break;
			const dot = file.name.lastIndexOf('.');
			const label = dot > 0 ? file.name.slice(0, dot) : file.name;
			const icon = await services.icons.lookup(file.info.directory ? 'folder' : file.info.mimeType?.replace('/', '-') ?? 'text-x-generic', 16, scale);
			if (file.info.directory) {
				const children = await scanTemplates(file.path, depth + 1);
				if (children.length) result.push(submenu(label, children, icon));
			} else {
				const action = 'template:' + file.path;
				templates.set(action, file.path);
				result.push(item(label, action, icon));
			}
		}
		return result;
	};
	const templateItems = options.templates ? await scanTemplates(options.templates, 0) : [];
	const root = [
		item('Create Launcher...', 'create-launcher', icons['create-launcher']),
		item('Create URL Link...', 'create-link', icons['create-link']),
		item('Create Folder...', 'create-folder', icons['create-folder']),
		submenu('Create Document', [
			...(templateItems.length ? templateItems : [item('No templates installed', '', undefined, false)]), separator(),
			item('Empty File', 'create-empty', icons['create-empty']),
		], icons['create-document']),
		separator(),
		item('Paste', 'paste', icons.paste, options.canPaste),
		separator(),
		item('Open in New Window', 'open-desktop', icons['open-desktop']),
		item('Arrange Desktop Icons', 'arrange', icons.arrange),
	];
	if (options.canCycle) root.push(item('Next Background', 'next', icons.next));
	root.push(separator(), item('Desktop Settings...', 'settings', icons.settings));
	// root is the file icon manager's menu alone: do_menu_popup and
	// desktopRootMenu run menu_populate on a copy, as upstream adds the
	// Applications submenu to the manager's menu at popup time.
	const workspaceIcons = { add: icons['workspace-add'], remove: icons['workspace-remove'] };
	let windows: MenuItem[];
	if (options.windowListMenu) {
		windows = await options.windowListMenu.populate(null, scale, services, workspaceIcons) ?? [];
	} else {
		// Standalone callers of the compatibility menu cache.
		const settings = options.windowList ?? windowListSettings((_, fallback) => fallback);
		windows = windowlistPopulate(null, buildWindowListMenu(services.windows, settings, windowStateProvider(services), workspaceGroupProvider(services), workspaceIcons), settings.show) ?? [];
		await prepareWindowListIcons(windows, scale);
	}
	return { cache: { root, applications: appItems, windows, icons, showApplications: options.showApps }, applications, templates };
}

export function fileContextMenu(
	selected: DesktopIcon[], cache: MenuCache, showDelete: boolean, canPaste: boolean,
): MenuItem[] {
	if (!selected.length) return cache.root;
	const first = selected[0];
	const multiple = selected.length > 1;
	const icons = cache.icons;
	const result: MenuItem[] = [];
	if (first.kind === 'window') {
		return [item('Unminimize', 'open'), item('Close', 'close-window')];
	}
	if (first.path === 'trash:///' && !multiple) {
		return [item('Open', 'open', icons.open), item('Empty Trash', 'empty-trash', icons['empty-trash']), separator(), item('Properties...', 'properties', icons.properties)];
	}
	if (first.directory || multiple) result.push(item(multiple ? 'Open All' : 'Open', 'open', icons.open), separator());
	else {
		if (first.executable) result.push(item('Execute', 'open', icons.execute), separator());
		if (first.path.endsWith('.desktop')) result.push(item('Edit Launcher', 'edit-launcher', icons['edit-launcher']), separator());
		result.push(item('Open', 'open', icons.open), item('Open With Other Application...', 'open-with', icons['open-with']), item('Set Default Application...', 'default-app'), separator());
	}
	if (!selected.some(icon => icon.kind !== 'regular')) {
		result.push(item('Cut', 'cut', icons.cut, false), item('Copy', 'copy', icons.copy, false));
		if (!multiple && first.directory) result.push(item('Paste Into Folder', 'paste-into', icons.paste, canPaste));
		result.push(separator(), item('Move to Trash', 'trash', icons.trash));
		if (showDelete) result.push(item('Delete', 'delete', icons.delete));
		result.push(separator(), item('Rename...', 'rename'), separator());
	}
	result.push(item('Properties...', 'properties', icons.properties));
	menuPopulate(result, cache.applications, cache.showApplications ?? cache.applications.length > 0, icons.applications);
	return result;
}

/** The icon view manager's own root menu for a style, without menu_populate. */
export function managerRootMenu(cache: MenuCache, style: number, canCycle: boolean): MenuItem[] | null {
	if (style === 0) return null;
	if (style === 2) return cache.root.filter(entry => entry.action !== 'next' || canCycle);
	const result = [item('Run Program...', 'run'), separator(), item('Arrange Desktop Icons', 'arrange', cache.icons.arrange)];
	if (canCycle) result.push(item('Next Background', 'next', cache.icons.next));
	result.push(separator(), item('Desktop Settings...', 'settings', cache.icons.settings));
	return result;
}

/** popup_root_menu's result: the manager's menu, then menu_populate. */
export function desktopRootMenu(cache: MenuCache, style: number, canCycle: boolean): MenuItem[] {
	const menu = managerRootMenu(cache, style, canCycle);
	return menuPopulate(menu, cache.applications, cache.showApplications ?? cache.applications.length > 0, cache.icons.applications) ?? [];
}
