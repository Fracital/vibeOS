// xfce4-panel e801d6e2, plugins/windowmenu/windowmenu.c.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// Worker side: properties, the active window icon, the urgency counter and
// window_menu_plugin_menu_new as a plain item list the view turns into a
// GtkMenu. WINDOWING_IS_X11 () is FALSE on Broadway (panel-private.h:27), so
// workspace-names and all-workspaces are always FALSE (windowmenu.c:253,
// 255, 373, 394).
import type { WindowInfo, WindowList, WindowState, WindowStateProvider, WorkspaceGroups, WorkspaceInfo } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties } from '../../panel-application.ts';
import { broadwayWorkspaceNames } from '../pager/pager.ts';
import {
	xfwBroadwayWindow, xfwDummyWorkspaces, xfwWindowActionMenuActivate, xfwWindowActionMenuData,
	type XfwActionMenuIcons, type XfwWindowAction, type XfwWindowActionMenuData,
} from '../../xfw/xfw-window-action-menu.ts';

export enum WindowMenuButtonStyle { Icon, Arrow, Text }

// WINDOWING_IS_X11 () on the Broadway display
const windowingIsX11 = false;

// gtk style property defaults (windowmenu.c:31-37)
export const DEFAULT_MINIMIZED_ICON_LUCENCY = 50;
export const DEFAULT_MAX_WIDTH_CHARS = 24;
export type WindowMenuEllipsize = 'none' | 'start' | 'middle' | 'end';
export const DEFAULT_ELLIPSIZE_MODE: WindowMenuEllipsize = 'middle';

export type WindowMenuItem =
	| { kind: 'separator' }
	| { kind: 'workspace'; workspace: number; label: string; bold: boolean }
	// actions: what xfw_window_action_menu_new (window) reads, for button 3
	| { kind: 'window'; window: string; label: string; tooltip: string; bold: boolean; italic: boolean; icon?: string; lucency: number; actions: XfwWindowActionMenuData }
	| { kind: 'item'; label: string; sensitive: boolean; action?: 'workspace-add' | 'workspace-remove'; icon?: string };

export interface WindowMenuState {
	style: WindowMenuButtonStyle;
	// the label style properties of window_menu_plugin_style_updated
	ellipsizeMode: WindowMenuEllipsize;
	maxWidthChars: number;
	// button image: the active window icon, or the user-desktop icon
	icon: string;
	iconName: string;
	tooltip: string;
	// xfce_arrow_button_set_blinking state requested by the urgency counter
	blinking: boolean;
	items: WindowMenuItem[];
	// the XfwWindowActionMenu images
	actionIcons: XfwActionMenuIcons;
}

export interface WindowMenuIcons {
	desktop: string;
	missing: string;
	add: string;
	remove: string;
	actions?: XfwActionMenuIcons;
}

type Services = {
	windows: Pick<WindowList, 'list' | 'listWorkspaces' | 'getWorkspace' | 'activateWorkspace' | 'activate'
		| 'minimize' | 'unminimize' | 'maximize' | 'unmaximize' | 'moveToWorkspace' | 'close'>;
	windowState?: Pick<WindowStateProvider, 'get'>;
	workspaceGroups?: Pick<WorkspaceGroups, 'listGroups' | 'createWorkspace' | 'removeWorkspace'>;
};

type MenuWindow = WindowInfo & Partial<WindowState>;

export class WindowMenuPlugin {
	// window_menu_plugin_init
	buttonStyle = WindowMenuButtonStyle.Icon;
	workspaceActions = false;
	workspaceNames = windowingIsX11;
	urgentcyNotification = true;
	allWorkspaces = windowingIsX11;
	urgentWindows = 0;
	minimizedIconLucency = DEFAULT_MINIMIZED_ICON_LUCENCY;
	maxWidthChars = DEFAULT_MAX_WIDTH_CHARS;
	ellipsizeMode: WindowMenuEllipsize = DEFAULT_ELLIPSIZE_MODE;

	// window_menu_plugin_style_updated: the style properties the theme set
	// (undefined keeps the class default), clamped as upstream does, which
	// clamps max-width-chars to the lucency range 0 to 100 as well
	styleUpdated(style: { minimizedIconLucency?: number; ellipsizeMode?: string; maxWidthChars?: number }): void {
		const clamp = (value: number) => Math.min(100, Math.max(0, Math.trunc(value)));
		this.minimizedIconLucency = clamp(style.minimizedIconLucency ?? DEFAULT_MINIMIZED_ICON_LUCENCY);
		const mode = style.ellipsizeMode;
		this.ellipsizeMode = mode === 'none' || mode === 'start' || mode === 'middle' || mode === 'end' ? mode : DEFAULT_ELLIPSIZE_MODE;
		this.maxWidthChars = clamp(style.maxWidthChars ?? DEFAULT_MAX_WIDTH_CHARS);
	}

	constructor(private readonly services: Services, properties: PanelProperties, private readonly icons: WindowMenuIcons = { desktop: '', missing: '', add: '', remove: '' }) {
		this.construct(properties);
	}

	// window_menu_plugin_construct: panel_properties_bind of five properties
	private construct(properties: PanelProperties): void {
		const style = properties.style;
		if (typeof style === 'number' && Number.isInteger(style) && style >= 0 && style <= WindowMenuButtonStyle.Text) this.setProperty('style', style);
		for (const key of ['workspace-actions', 'workspace-names', 'urgentcy-notification', 'all-workspaces'])
			if (typeof properties[key] === 'boolean') this.setProperty(key, properties[key]);
		this.windowsConnect();
	}

	// window_menu_plugin_get_property
	getProperty(name: string): boolean | number | undefined {
		switch (name) {
			case 'style': return this.buttonStyle;
			case 'workspace-actions': return this.workspaceActions;
			case 'workspace-names': return this.workspaceNames;
			case 'urgentcy-notification': return this.urgentcyNotification;
			case 'all-workspaces': return this.allWorkspaces;
		}
		return undefined;
	}

	// window_menu_plugin_set_property. Changing the style swaps the button
	// child in the view and set_small follows BUTTON_STYLE_ICON.
	setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'style': this.buttonStyle = Number(value) as WindowMenuButtonStyle; break;
			case 'workspace-actions': this.workspaceActions = value === true; break;
			case 'workspace-names': this.workspaceNames = windowingIsX11 && value === true; break;
			case 'urgentcy-notification': {
				const enabled = value === true;
				if (this.urgentcyNotification === enabled) break;
				this.urgentcyNotification = enabled;
				if (enabled) this.windowsConnect();
				else this.windowsDisconnect();
				break;
			}
			case 'all-workspaces': this.allWorkspaces = windowingIsX11 && value === true; break;
		}
	}

	get small(): boolean { return this.buttonStyle === WindowMenuButtonStyle.Icon; }

	private stacked(): MenuWindow[] {
		const entries = this.services.windows.list().map(window => {
			const state = this.services.windowState?.get(window.id);
			return state ? { ...window, ...state } : window;
		});
		// xfw_screen_get_windows_stacked; an incomplete provider snapshot
		// keeps the listing order
		if (entries.every(window => (window as MenuWindow).stackingIndex !== undefined))
			entries.sort((a, b) => (a as MenuWindow).stackingIndex! - (b as MenuWindow).stackingIndex!);
		return entries as MenuWindow[];
	}

	// window_menu_plugin_windows_connect: window_opened for every window
	// counts the urgent ones (window_menu_plugin_window_state_changed).
	windowsConnect(): void {
		if (!this.urgentcyNotification) return;
		this.urgentWindows = this.services.windows.list().filter(window => window.urgent).length;
	}

	// window_menu_plugin_windows_disconnect stops the blinking
	windowsDisconnect(): void {
		this.urgentWindows = 0;
	}

	// window opened, closed and state-changed recount the urgent windows;
	// set_blinking runs on a count of 1 (start) and 0 (stop)
	windowsChanged(): void {
		if (this.urgentcyNotification) this.windowsConnect();
	}

	// window_menu_plugin_active_window_changed and window_menu_plugin_set_icon
	activeWindow(): { icon: string; iconName: string; tooltip: string } {
		const window = this.services.windows.list().find(window => window.active);
		const state = window ? this.services.windowState?.get(window.id) : undefined;
		// XFW_WINDOW_TYPE_DESKTOP and _DOCK windows are skipped; the Broadway
		// backend gives exactly those (and splash screens) both skip hints
		// (xfw-window-broadway.c window_state_from_broadway)
		const fake = window !== undefined && window.skipTaskbar && state?.skipPager === true;
		if (!window || fake) return { icon: this.icons.desktop, iconName: 'user-desktop', tooltip: 'Desktop' };
		if (window.icon) return { icon: window.icon, iconName: '', tooltip: window.title };
		return { icon: this.icons.missing, iconName: 'image-missing', tooltip: window.title };
	}

	snapshot(): WindowMenuState {
		const active = this.activeWindow();
		return { style: this.buttonStyle, ...active, blinking: this.urgentWindows > 0, items: this.menuNew(),
			ellipsizeMode: this.ellipsizeMode, maxWidthChars: this.maxWidthChars,
			actionIcons: this.icons.actions ?? { minimize: '', maximize: '', close: '' } };
	}

	// the first group holds the active workspace and the workspace list;
	// add and remove act on the last group for the plugin's monitor
	private groupWorkspaces(): { workspaces: WorkspaceInfo[]; active: WorkspaceInfo | undefined } {
		const all = broadwayWorkspaceNames(this.services.windows.listWorkspaces());
		const group = this.services.workspaceGroups?.listGroups()[0];
		const workspaces = group ? all.filter(workspace => group.workspaceIds.includes(workspace.id)) : all;
		const activeId = group ? group.activeWorkspace : this.services.windows.getWorkspace();
		return { workspaces, active: workspaces.find(workspace => workspace.id === activeId) };
	}

	// window_menu_plugin_menu_workspace_item_new
	private workspaceItem(workspace: WorkspaceInfo, number: number, bold: boolean): WindowMenuItem {
		return { kind: 'workspace', workspace: workspace.id, label: workspace.name || 'Workspace ' + (number + 1), bold };
	}

	// window_menu_plugin_menu_window_item_new
	private windowItem(window: MenuWindow): WindowMenuItem {
		const name = window.title || '?';
		const label = window.shaded ? '=' + name + '=' : window.minimized ? '[' + name + ']' : name;
		return {
			kind: 'window', window: window.id, label, tooltip: name,
			bold: window.active || window.urgent, italic: window.active,
			icon: this.minimizedIconLucency > 0 ? window.icon : undefined,
			lucency: window.minimized && this.minimizedIconLucency < 100 ? this.minimizedIconLucency : 100,
			actions: xfwWindowActionMenuData(this.xfwWindow(window), xfwDummyWorkspaces(this.services.windows)),
		};
	}

	// the XfwWindow of the Broadway backend for a listed window
	private xfwWindow(window: WindowInfo) {
		return xfwBroadwayWindow(this.services.windows, window, this.services.windowState);
	}

	// window_menu_plugin_menu_new
	menuNew(): WindowMenuItem[] {
		const menu: WindowMenuItem[] = [];
		const windows = this.stacked();
		const { workspaces: groupList, active } = this.groupWorkspaces();
		const workspaces = this.allWorkspaces ? groupList : [active];
		let isEmpty = true;
		let urgentWindows = 0;
		let nWorkspaces = 0;
		let workspace: WorkspaceInfo | undefined;
		// skip_pager and skip_tasklist windows never appear
		const listed = (window: MenuWindow) => !window.skipPager && !window.skipTaskbar;
		// a pinned window has no workspace (NULL)
		const windowWorkspace = (window: MenuWindow) => window.sticky || window.workspace < 0 ? undefined : window.workspace;
		for (const current of workspaces) {
			workspace = current;
			nWorkspaces++;
			if (this.workspaceNames && workspace) {
				menu.push(this.workspaceItem(workspace, groupList.indexOf(workspace), workspace === active));
				isEmpty = false;
			}
			for (const window of windows) {
				if (!listed(window)) continue;
				const ws = windowWorkspace(window);
				if (ws !== workspace?.id && !(ws === undefined && workspace === active)) continue;
				menu.push(this.windowItem(window));
				isEmpty = false;
				if (window.urgent) urgentWindows++;
			}
			menu.push({ kind: 'separator' });
		}
		if (menu.at(-1)?.kind === 'separator') menu.pop();
		if (isEmpty) menu.push({ kind: 'item', label: 'No Windows', sensitive: false });
		if (!this.allWorkspaces && this.urgentWindows > urgentWindows) {
			if (this.workspaceNames) {
				menu.push({ kind: 'separator' });
				menu.push({ kind: 'item', label: 'Urgent Windows', sensitive: false });
			}
			menu.push({ kind: 'separator' });
			for (const window of windows) {
				if (!listed(window)) continue;
				const ws = windowWorkspace(window);
				if (ws === active?.id || ws === undefined || !window.urgent) continue;
				menu.push(this.windowItem(window));
			}
		}
		if (this.workspaceActions) {
			const group = this.services.workspaceGroups?.listGroups().at(-1);
			menu.push({ kind: 'separator' });
			// the Broadway dummy group has no create_workspace_func
			menu.push({ kind: 'item', label: 'Add Workspace', sensitive: group?.canCreate === true, action: 'workspace-add', icon: this.icons.add });
			const name = workspace?.name ?? '';
			const label = name ? 'Remove Workspace "' + name + '"' : 'Remove Workspace ' + nWorkspaces;
			const last = group?.workspaceIds.at(-1);
			const removable = group !== undefined && last !== undefined && group.removableWorkspaceIds.includes(last);
			menu.push({ kind: 'item', label, sensitive: nWorkspaces > 1 && removable, action: 'workspace-remove', icon: this.icons.remove });
		}
		return menu;
	}

	// an activated item of the XfwWindowActionMenu of a window
	windowAction(id: string, action: XfwWindowAction): void {
		const window = this.services.windows.list().find(window => window.id === id);
		if (window) xfwWindowActionMenuActivate(this.xfwWindow(window), xfwDummyWorkspaces(this.services.windows), action);
	}

	// window_menu_plugin_menu_window_item_activate and the fake button of
	// window_menu_plugin_menu_key_press_event. Button 3 pops up the
	// XfwWindowActionMenu from the item's cached data in the view
	// (windowmenu.view.ts:WindowMenuView.actionMenu) and comes back here as windowAction.
	async windowItemActivate(id: string, button: number): Promise<boolean> {
		const window = this.services.windows.list().find(window => window.id === id);
		if (!window) return false;
		if (button === 1) {
			if (!window.sticky && window.workspace >= 0) await this.services.windows.activateWorkspace(window.workspace);
			await this.services.windows.activate(window.id);
			return true;
		}
		if (button === 2) {
			await this.services.windows.activate(window.id);
			return true;
		}
		return false;
	}

	// window_menu_plugin_menu_workspace_item_active
	async workspaceItemActive(id: number): Promise<void> {
		if (this.services.windows.listWorkspaces().some(workspace => workspace.id === id))
			await this.services.windows.activateWorkspace(id);
	}

	// window_menu_plugin_workspace_add
	async workspaceAdd(): Promise<void> {
		const group = this.services.workspaceGroups?.listGroups().at(-1);
		if (group?.canCreate) await this.services.workspaceGroups!.createWorkspace(group.id);
	}

	// window_menu_plugin_workspace_remove
	async workspaceRemove(): Promise<void> {
		const group = this.services.workspaceGroups?.listGroups().at(-1);
		const last = group?.workspaceIds.at(-1);
		if (group && last !== undefined && group.removableWorkspaceIds.includes(last))
			await this.services.workspaceGroups!.removeWorkspace(group.id, last);
	}
}
