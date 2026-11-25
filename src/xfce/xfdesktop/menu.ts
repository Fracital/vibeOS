// xfdesktop src/menu.c and src/xfdesktop-file-icon-manager.c, 37729c47.
// Copyright (c) 2004-2008 Brian J. Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Root menus are prepared in the worker and displayed synchronously by the view.
// Deferred: custom ThunarX providers, MIME app lists.
import type { DesktopEntry, MenuNode, PlatformServices } from '../../vgtk/platform/index.ts';
import type { DesktopIcon, MenuCache, MenuItem } from './messages.ts';

export const separator = (): MenuItem => ({ kind: 'separator' });
export const item = (label: string, action: string, url?: string, sensitive = true): MenuItem => ({ kind: 'item', label, action, url, sensitive });
export const submenu = (label: string, children: MenuItem[], url?: string): MenuItem => ({ kind: 'submenu', label, children, url });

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
} as const;

export async function buildMenuCache(
	services: PlatformServices, options: { showApps: boolean; showAppIcons: boolean; canCycle: boolean; canPaste: boolean; templates?: string },
): Promise<{ cache: MenuCache; applications: Map<string, DesktopEntry>; templates: Map<string, string> }> {
	const icons: Record<string, string> = {};
	await Promise.all(Object.entries(iconNames).map(async ([key, name]) => {
		const icon = await services.icons.lookup(name, 16);
		if (icon) icons[key] = icon.url;
	}));
	const applications = new Map<string, DesktopEntry>();
	const convert = async (nodes: MenuNode[]): Promise<MenuItem[]> => {
		const result: MenuItem[] = [];
		for (const node of nodes) {
			switch (node.kind) {
				case 'separator': result.push(separator()); break;
				case 'menu': {
					const children = await convert(node.children);
					const url = options.showAppIcons && node.icon ? (await services.icons.lookup(node.icon, 16))?.url : undefined;
					if (children.length) result.push(submenu(node.name, children, url));
					break;
				}
				case 'item': {
					const entry = node.entry;
					const key = entry.id;
					applications.set(key, entry);
					const url = options.showAppIcons && entry.icon ? (await services.icons.lookup(entry.icon, 16))?.url : undefined;
					result.push(item(entry.name, 'application:' + key, url));
					break;
				}
			}
		}
		return result;
	};
	const appItems = options.showApps ? await convert((await services.garcon.load()).children) : [];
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
			const url = (await services.icons.lookup(file.info.directory ? 'folder' : file.info.mimeType?.replace('/', '-') ?? 'text-x-generic', 16))?.url;
			if (file.info.directory) {
				const children = await scanTemplates(file.path, depth + 1);
				if (children.length) result.push(submenu(label, children, url));
			} else {
				const action = 'template:' + file.path;
				templates.set(action, file.path);
				result.push(item(label, action, url));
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
	if (options.showApps) root.push(separator(), submenu('Applications', appItems, icons.applications));
	const windows: MenuItem[] = [];
	for (const workspace of services.windows.listWorkspaces()) {
		const entries = services.windows.list().filter(window => !window.skipTaskbar && (window.workspace === workspace.id || window.sticky))
			.map(window => item(window.title, 'window:' + window.id));
		windows.push(submenu(workspace.name, entries.length ? entries : [item('No windows', '', undefined, false)]));
	}
	return { cache: { root, applications: appItems, windows, icons }, applications, templates };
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
		result.push(separator(), item('Rename...', 'rename', undefined, !multiple), separator());
	}
	result.push(item('Properties...', 'properties', icons.properties));
	if (cache.applications.length) result.push(separator(), submenu('Applications', cache.applications, icons.applications));
	return result;
}

export function desktopRootMenu(cache: MenuCache, style: number, canCycle: boolean): MenuItem[] {
	if (style === 0) return cache.applications;
	if (style === 2) return cache.root.filter(entry => entry.action !== 'next' || canCycle);
	const result = [item('Run Program...', 'run'), separator(), item('Arrange Desktop Icons', 'arrange', cache.icons.arrange)];
	if (canCycle) result.push(item('Next Background', 'next', cache.icons.next));
	result.push(separator(), item('Desktop Settings...', 'settings', cache.icons.settings));
	if (cache.applications.length) result.push(separator(), submenu('Applications', cache.applications, cache.icons.applications));
	return result;
}
