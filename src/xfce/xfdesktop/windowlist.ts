// xfdesktop src/windowlist.c, 37729c47; libxfce4windowing 4.20.7,
// libxfce4windowingui/xfw-window-list-menu.c, populate_window_list_menu.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { WindowList, WindowInfo } from '../../vgtk/platform/types.ts';
import type { MenuItem } from './messages.ts';

export function windowListSettings(get: (path: string, fallback: boolean) => boolean) {
	const prop = (name: string, fallback: boolean) => get('/windowlist-menu/' + name, fallback);
	return {
		show: prop('show', true),
		icons: prop('show-icons', true),
		names: prop('show-workspace-names', true),
		submenus: prop('show-submenus', false),
		stickyOnce: prop('show-sticky-once', false),
		workspaceActions: prop('show-add-remove-workspaces', true),
		urgent: prop('show-urgent-windows-section', false),
		all: prop('show-all-workspaces', true),
	};
}

type Settings = ReturnType<typeof windowListSettings>;
type WindowMetadata = WindowInfo & { skipPager?: boolean; shaded?: boolean };

export function buildWindowListMenu(service: Pick<WindowList, 'list' | 'listWorkspaces' | 'getWorkspace'>, settings: Settings): MenuItem[] {
	if (!settings.show) return [];
	const menu: MenuItem[] = [];
	const active = service.getWorkspace();
	const windows: readonly WindowMetadata[] = service.list();
	const urgent: MenuItem[] = [];
	const windowItem = (win: WindowMetadata): MenuItem => {
		const title = win.title || '(Unnamed window)';
		const label = win.shaded ? '=' + title + '=' : win.minimized ? '[' + title + ']' : title;
		return { kind: 'item', label, action: 'window:' + win.id,
			url: settings.icons ? win.icon : undefined, bold: win.active, italic: win.active };
	};
	// The current host exposes one workspace group. Workspace actions require
	// real capabilities and create/remove operations from WindowList.
	for (const workspace of service.listWorkspaces()) {
		const visible = settings.all || workspace.id === active;
		let target = menu;
		if (visible && (settings.names || settings.submenus)) {
			const header: MenuItem = { kind: settings.submenus ? 'submenu' : 'item',
				label: workspace.name || 'Workspace ' + (workspace.id + 1),
				bold: workspace.id === active, italic: workspace.id !== active };
			if (settings.submenus) {
				header.children = [];
				target = header.children;
			} else {
				header.action = 'workspace:' + workspace.id;
				header.center = true;
			}
			menu.push(header);
		}
		for (const win of windows) {
			if (win.skipTaskbar || win.skipPager) continue;
			if (win.workspace !== workspace.id && !(win.sticky && (!settings.stickyOnce || workspace.id === active))) continue;
			if (visible) target.push(windowItem(win));
			if (settings.urgent && win.urgent && workspace.id !== active && !win.sticky) urgent.push(windowItem(win));
		}
	}
	if (urgent.length) {
		menu.push({ kind: 'separator' }, { kind: 'item', label: 'Urgent Windows', sensitive: false, center: true }, ...urgent);
	}
	return menu;
}
