// xfdesktop src/windowlist.c, 37729c47; libxfce4windowing 4.20.7,
// libxfce4windowingui/xfw-window-list-menu.c, populate_window_list_menu.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { WindowList, WindowInfo, WorkspaceInfo, WorkspaceGroupInfo, WorkspaceGroups } from '../../vgtk/platform/types.ts';
import type { PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import { stackedWindows, type WindowStateProvider } from './window-state.ts';
import { menuIconProperties, type MenuItem, type MenuIcon } from './messages.ts';
import { decodePixbufPng } from '../../vgtk/theme/pixbufPaint.ts';
import { scalePixbuf, saturateAndPixelate } from '../../vgtk/theme/pixops.ts';
import { encodePixbufPng } from '../../vgtk/theme/pixbufPng.ts';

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

// windowlist_init, windowlist_show_setting_changed, windowlist_cleanup.
export class WindowListMenu {
	private channel?: XfconfChannel;
	private signal?: number;
	private show = true;

	constructor(private readonly changed: () => void) {}

	init(channel?: XfconfChannel): void {
		if (!channel) return;
		this.channel = channel;
		const show = channel.getCached<unknown>('/windowlist-menu/show');
		this.show = typeof show === 'boolean' ? show : true;
		this.signal = channel.connect('property-changed', (_, path, value) => {
			if (!path.startsWith('/windowlist-menu/')) return;
			if (path === '/windowlist-menu/show') this.showSettingChanged(value);
			else this.changed();
		});
	}

	showSettingChanged(value: unknown): void {
		this.show = typeof value === 'boolean' ? value : true;
		this.changed();
	}

	settings(): ReturnType<typeof windowListSettings> {
		return { ...windowListSettings((path, fallback) => {
			const value = this.channel?.getCached<unknown>(path);
			return typeof value === 'boolean' ? value : fallback;
		}), show: this.show };
	}

	// windowlist.c windowlist_populate
	// xfw_window_list_menu_new builds its items when shown; here that is
	// buildWindowListMenu over the bound properties, then the minimized and
	// shaded icons are faded at scaleFactor (prepareWindowListIcons).
	// gtk_menu_set_screen has no counterpart: the view has one GdkScreen.
	async populate(menu: MenuItem[] | null, scaleFactor: number, services: PlatformServices,
		icons?: { add?: MenuIcon | string; remove?: MenuIcon | string }): Promise<MenuItem[] | null> {
		if (this.show) {
			// If we were given a menu to populate, add the windowlist to a submenu
			let topMenu: MenuItem[];
			const listMenu: MenuItem[] = [];
			if (menu !== null) {
				menu.push({ kind: 'separator' });
				const mi: MenuItem = { kind: 'submenu', label: 'Window List', children: listMenu };
				menu.push(mi);
				topMenu = menu;
			} else {
				topMenu = listMenu;
			}

			const properties = { ...windowListMenuDefaults };
			if (this.channel !== undefined) {
				for (const binding of settingBindings) {
					// xfconf_g_property_bind: a value that is not a boolean
					// leaves the menu property at its default.
					const value = this.channel.getCached<unknown>(binding.setting);
					if (typeof value === 'boolean') properties[binding.property] = value;
				}
			}

			const settings: Settings = {
				show: true,
				icons: properties['show-icons'],
				names: properties['show-workspace-names'],
				submenus: properties['show-workspace-submenus'],
				stickyOnce: properties['show-sticky-windows-once'],
				workspaceActions: properties['show-workspace-actions'],
				urgent: properties['show-urgent-windows-section'],
				all: properties['show-all-workspaces'],
			};
			listMenu.push(...buildWindowListMenu(services.windows, settings, services.windowState, workspaceGroupProvider(services), icons));
			await prepareWindowListIcons(listMenu, scaleFactor);

			return topMenu;
		}
		return menu;
	}

	cleanup(channel?: XfconfChannel): void {
		if (!this.channel || this.channel !== channel) return;
		if (this.signal !== undefined) channel?.disconnect(this.signal);
		this.channel = undefined;
		this.signal = undefined;
	}
}

// xfw-window-list-menu.c xfw_window_list_menu_class_init and _init defaults.
const windowListMenuDefaults = {
	'show-icons': true,
	'show-workspace-names': true,
	'show-workspace-submenus': false,
	'show-sticky-windows-once': false,
	'show-urgent-windows-section': false,
	'show-workspace-actions': true,
	'show-all-workspaces': true,
};

// windowlist.c setting_bindings
const settingBindings: readonly { setting: string; property: keyof typeof windowListMenuDefaults }[] = [
	{ setting: '/windowlist-menu/show-icons', property: 'show-icons' },
	{ setting: '/windowlist-menu/show-workspace-names', property: 'show-workspace-names' },
	{ setting: '/windowlist-menu/show-submenus', property: 'show-workspace-submenus' },
	{ setting: '/windowlist-menu/show-sticky-once', property: 'show-sticky-windows-once' },
	{ setting: '/windowlist-menu/show-add-remove-workspaces', property: 'show-workspace-actions' },
	{ setting: '/windowlist-menu/show-urgent-windows-section', property: 'show-urgent-windows-section' },
	{ setting: '/windowlist-menu/show-all-workspaces', property: 'show-all-workspaces' },
];

/** Wrap an already prepared list for compatibility cache consumers. */
export function windowlistPopulate(menu: MenuItem[] | null, windows: MenuItem[], show: boolean): MenuItem[] | null {
	if (!show) return menu;
	if (menu === null) return windows;
	menu.push({ kind: 'separator' }, { kind: 'submenu', label: 'Window List', children: windows });
	return menu;
}

type Settings = ReturnType<typeof windowListSettings>;
type WindowMetadata = WindowInfo & { skipPager?: boolean; shaded?: boolean };

// Optional Xfw group capability seam. The Broadway reference has a dummy
// manager with no create/remove capability. Never infer capability from a
// workspace count or mutate the guest's xfconf behind the WM's back.
export function workspaceGroupProvider(services: PlatformServices): WorkspaceGroups | undefined {
	return services.workspaceGroups;
}

export interface WorkspaceRemoval {
	title: string;
	primary: string;
	secondary?: string;
}

export function workspaceRemovalPrompt(workspace: WorkspaceInfo, active?: WorkspaceInfo): WorkspaceRemoval {
	const name = (item: WorkspaceInfo) => item.name ? "'" + item.name + "'" : String(item.id);
	return {
		title: 'Remove Workspace',
		primary: 'Do you really want to remove workspace ' + name(workspace) + '?',
		secondary: active ? 'You are currently on workspace ' + name(active) + '.' : undefined,
	};
}

export function workspaceActionTarget(groups: WorkspaceGroups | undefined, action: string): { group: WorkspaceGroupInfo; workspaceId?: number } | undefined {
	if (!groups) return undefined;
	const parts = action.split(':');
	if (parts.length !== 2 && parts.length !== 3) return undefined;
	let id: string;
	try { id = decodeURIComponent(parts[1]); } catch { return undefined; }
	const group = groups.listGroups().find(group => group.id === id);
	if (!group) return undefined;
	if (parts[0] === 'workspace-add' && parts.length === 2 && group.canCreate) return { group };
	if (parts[0] !== 'workspace-remove' || parts.length !== 3 || !/^\d+$/.test(parts[2])) return undefined;
	const workspaceId = Number(parts[2]);
	if (group.workspaceIds.length <= 1 || group.workspaceIds.at(-1) !== workspaceId
		|| !group.removableWorkspaceIds.includes(workspaceId)) return undefined;
	return { group, workspaceId };
}

export async function activateWindowListItem(service: Pick<WindowList, 'list' | 'activateWorkspace' | 'activate'>, id: string, provider?: WindowStateProvider): Promise<void> {
	const window = stackedWindows(service.list(), provider).find(window => window.id === id);
	if (!window) return;
	if (!window.sticky && window.workspace >= 0) await service.activateWorkspace(window.workspace);
	await service.activate(window.id);
}

export function buildWindowListMenu(
	service: Pick<WindowList, 'list' | 'listWorkspaces' | 'getWorkspace'>,
	settings: Settings,
	provider?: WindowStateProvider,
	groups?: WorkspaceGroups,
	icons?: { add?: MenuIcon | string; remove?: MenuIcon | string },
): MenuItem[] {
	if (!settings.show) return [];
	const menu: MenuItem[] = [];
	const workspaces = service.listWorkspaces();
	const groupList = groups?.listGroups() ?? [{
		id: '', workspaceIds: workspaces.map(workspace => workspace.id), activeWorkspace: service.getWorkspace(),
		canCreate: false, removableWorkspaceIds: [],
	}];
	const windows: readonly WindowMetadata[] = stackedWindows(service.list(), provider);
	const windowItem = (win: WindowMetadata): MenuItem => {
		const title = win.title || '(Unnamed window)';
		const label = win.active ? title : win.shaded ? '=' + title + '=' : win.minimized ? '[' + title + ']' : title;
		return { kind: 'item', label, action: 'window:' + win.id,
			url: settings.icons ? win.icon : undefined, windowIconSaturation: win.minimized || win.shaded ? 50 : 100, bold: win.active, italic: win.active };
	};
	for (const group of groupList) {
		const active = group.activeWorkspace;
		const urgent: MenuItem[] = [];
		const groupWorkspaces = group.workspaceIds.flatMap(id => {
			const workspace = workspaces.find(workspace => workspace.id === id);
			return workspace ? [workspace] : [];
		});
		for (const workspace of groupWorkspaces) {
			const visible = settings.all || workspace.id === active;
			let target = menu;
			if (visible && (settings.names || settings.submenus)) {
				const header: MenuItem = { kind: settings.submenus ? 'submenu' : 'item',
					label: workspace.name || 'Group ' + (groupList.indexOf(group) + 1) + ', Workspace ' + (workspace.id + 1),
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
				// Sticky windows belong to their group; unknown workspace (-1)
				// is the shared WindowList's pinned sentinel.
				if (win.workspace !== workspace.id && !(win.sticky
					&& (win.workspace < 0 ? groupList.length === 1 : group.workspaceIds.includes(win.workspace))
					&& (!settings.stickyOnce || workspace.id === active))) continue;
				if (visible) target.push(windowItem(win));
				if (settings.urgent && win.urgent && workspace.id !== active && !win.sticky) urgent.push(windowItem(win));
			}
		}
		if (urgent.length) menu.push({ kind: 'separator' }, { kind: 'item', label: 'Urgent Windows', sensitive: false, center: true }, ...urgent);
		if (settings.workspaceActions) {
			const last = groupWorkspaces.at(-1);
			const canRemove = last !== undefined && group.removableWorkspaceIds.includes(last.id);
			if (group.canCreate || canRemove) menu.push({ kind: 'separator' });
			if (group.canCreate) menu.push({
				kind: 'item', label: 'Add Workspace', action: 'workspace-add:' + encodeURIComponent(group.id),
				...menuIconProperties(settings.icons ? icons?.add : undefined),
			});
			if (canRemove && last) menu.push({
				kind: 'item', label: last.name ? 'Remove Workspace "' + last.name + '"' : 'Remove Workspace ' + groupWorkspaces.length,
				action: 'workspace-remove:' + encodeURIComponent(group.id) + ':' + last.id,
				sensitive: groupWorkspaces.length > 1, ...menuIconProperties(settings.icons ? icons?.remove : undefined),
			});
		}
	}
	return menu;
}

// xfw-window-list-menu.c:677-704 requests GTK_ICON_SIZE_MENU at the
// menu scale, scales to both device dimensions, then fades minimized
// and shaded icons with the default 50% saturation and pixelate=TRUE.
export async function renderWindowListIcon(bytes: Uint8Array, scale: number, saturation: number): Promise<Uint8Array> {
	const source = await decodePixbufPng(bytes, {allowProfile:true});
	const extent = 16 * Math.max(1, Math.round(scale));
	const scaled = scalePixbuf(source, extent, extent, 'bilinear');
	return encodePixbufPng(saturation < 100 ? saturateAndPixelate(scaled, saturation / 100, true) : scaled);
}

export async function prepareWindowListIcons(items: MenuItem[], scale: number): Promise<void> {
	const cache = new Map<string, Promise<string>>();
	const visit = async (item: MenuItem): Promise<void> => {
		if (item.children) await Promise.all(item.children.map(visit));
		if (!item.url || item.windowIconSaturation === undefined) return;
		const url = item.url, saturation = item.windowIconSaturation;
		const key = JSON.stringify([url, scale, saturation]);
		let prepared = cache.get(key);
		if (!prepared) {
			prepared = (async () => {
				const response = await fetch(url);
				if (!response.ok) throw Error('Window icon unavailable');
				const png = await renderWindowListIcon(new Uint8Array(await response.arrayBuffer()), scale, saturation);
				let binary = '';
				for (const byte of png) binary += String.fromCharCode(byte);
				return 'data:image/png;base64,' + btoa(binary);
			})().catch(() => url); // non-PNG/unsupported source is a named difference
			cache.set(key, prepared);
		}
		item.url = await prepared;
	};
	await Promise.all(items.map(visit));
}
