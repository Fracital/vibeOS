// libxfce4windowing 4.20.7, libxfce4windowingui/xfw-window-action-menu.c.
// Copyright (c) 2022 Brian Tarricone <brian@tarricone.org>. LGPL-2.1-or-later.
// The DOM-free half of XfwWindowActionMenu: the window and workspace calls
// the menu makes, what update_menu_items and update_move_submenu make of its
// items, and the activate handlers. xfw-window-action-menu.view.ts is the
// GtkMenu. The window is whatever XfwWindow the caller models: the tasklist's
// and Docklike's Broadway windows, or xfwBroadwayWindow over the platform
// windows service for the window menu.
import type { WindowInfo, WindowList, WindowStateProvider } from '../../../vgtk/platform/index.ts';
import { XfwWindowCapabilities as Caps, XfwWindowState as State, windowCapabilitiesFromState } from '../plugins/tasklist/tasklist-xfw.ts';

// XfwDirection (xfw-util.h)
export const XfwDirection = { Up: 0, Down: 1, Left: 2, Right: 3 } as const;
export type XfwDirection = typeof XfwDirection[keyof typeof XfwDirection];

export interface XfwActionWorkspace { id: number; name: string }

// the XfwWindow calls of the menu; the setters return what the backend
// returns (FALSE with an unsupported error on Broadway), which the menu ignores
export interface XfwActionMenuWindow {
	getState(): number;
	getCapabilities(): number;
	// NULL for a pinned window
	getWorkspace(): number | null;
	setMinimized(minimized: boolean): unknown;
	setMaximized(maximized: boolean): unknown;
	setFullscreen(fullscreen: boolean): unknown;
	startMove(): unknown;
	startResize(): unknown;
	setAbove(above: boolean): unknown;
	setPinned(pinned: boolean): unknown;
	moveToWorkspace(workspace: number): unknown;
	close(): unknown;
}

// xfw_screen_get_workspace_manager (xfw_window_get_screen (window))
export interface XfwActionMenuWorkspaces {
	listWorkspaces(): readonly XfwActionWorkspace[];
	// xfw_workspace_get_neighbor; the Broadway dummy workspace has none
	getNeighbor(workspace: number, direction: XfwDirection): number | null;
}

// xfw_workspace_dummy_get_neighbor
export const xfwDummyWorkspaces = (windows: Pick<WindowList, 'listWorkspaces'>): XfwActionMenuWorkspaces => ({
	listWorkspaces: () => windows.listWorkspaces(),
	getNeighbor: () => null,
});

// the icon name lists of xfw-window-action-menu.c and GTK_ICON_SIZE_MENU;
// gtk_icon_theme_choose_icon_for_scale takes the first one the theme has
export const minimizeIconNames = ['window-minimize-symbolic', 'window-minimize-symbolic.symbolic', 'window-minimize', 'xfce-wm-minimize'];
export const maximizeIconNames = ['window-maximize-symbolic', 'window-maximize-symbolic.symbolic', 'window-maximize', 'xfce-wm-maximize'];
export const closeIconNames = ['window-close-symbolic', 'window-close-symbolic.symbolic', 'window-close'];
export const XFW_ACTION_MENU_ICON_SIZE = 16;

// the loaded images of the three image menu items (update_menu_item_image)
export interface XfwActionMenuIcons {
	minimize: string;
	maximize: string;
	close: string;
	symbolic?: { minimize: boolean; maximize: boolean; close: boolean };
}

export type XfwActionIconLookupResult = string | { url: string; symbolic?: boolean } | undefined;

// update_menu_item_image's icon lookups, done where the icon theme lives
export async function xfwWindowActionMenuIcons(lookup: (name: string, size: number) => Promise<XfwActionIconLookupResult>): Promise<XfwActionMenuIcons> {
	let hasSymbolicMeta = false;
	const first = async (names: readonly string[]): Promise<{ url: string; symbolic: boolean }> => {
		for (const name of names) {
			const res = await lookup(name, XFW_ACTION_MENU_ICON_SIZE);
			if (!res) continue;
			if (typeof res === 'string') return { url: res, symbolic: false };
			hasSymbolicMeta = true;
			if (res.url) return { url: res.url, symbolic: Boolean(res.symbolic) };
		}
		return { url: '', symbolic: false };
	};
	const [min, max, close] = await Promise.all([first(minimizeIconNames), first(maximizeIconNames), first(closeIconNames)]);
	if (!hasSymbolicMeta) return { minimize: min.url, maximize: max.url, close: close.url };
	return {
		minimize: min.url,
		maximize: max.url,
		close: close.url,
		symbolic: { minimize: min.symbolic, maximize: max.symbolic, close: close.symbolic },
	};
}

// what the menu reads from its window and the workspace manager, as data
// the worker sends to the view
export interface XfwWindowActionMenuData {
	state: number;
	capabilities: number;
	workspace: number | null;
	workspaces: XfwActionWorkspace[];
	// xfw_workspace_get_neighbor (workspace, direction) != NULL, indexed by XfwDirection
	neighbors: [boolean, boolean, boolean, boolean];
}

export function xfwWindowActionMenuData(window: XfwActionMenuWindow, manager: XfwActionMenuWorkspaces): XfwWindowActionMenuData {
	const workspace = window.getWorkspace();
	const neighbor = (direction: XfwDirection) => workspace !== null && manager.getNeighbor(workspace, direction) !== null;
	return {
		state: window.getState(), capabilities: window.getCapabilities(), workspace,
		workspaces: manager.listWorkspaces().map(({ id, name }) => ({ id, name })),
		neighbors: [neighbor(XfwDirection.Up), neighbor(XfwDirection.Down), neighbor(XfwDirection.Left), neighbor(XfwDirection.Right)],
	};
}

// the activate handler of an item and its XfwWindowWorkspaceMoveData
export type XfwWindowAction =
	| { action: 'minimize' | 'maximize' | 'fullscreen' | 'move' | 'resize' | 'above' | 'pin' | 'close' }
	| { action: 'workspace'; direction: XfwDirection }
	| { action: 'workspace'; workspace: number };

// gtk_label_set_text_with_mnemonic without the underline: vgtk menu labels
// have no mnemonics
export function stripMnemonic(text: string): string {
	return text.replace(/__|_/g, match => match === '__' ? '_' : '');
}

// update_move_submenu's mnemonic label for one workspace
export function workspaceItemLabel(name: string | null, index: number): string {
	const number = index + 1;
	if (name === null) return number < 10 ? 'Workspace _' + number : 'Workspace ' + number;
	if (number >= 10) return name;
	// escape mnemonics
	let label = name.replace(/_/g, '__');
	// locate number
	const match = new RegExp('(?:^|[^\\d])(' + number + ')(?:[^\\d]|$)').exec(label);
	if (match) {
		// insert '_' before digit
		const digit = match.index + match[0].lastIndexOf(String(number));
		label = label.slice(0, digit) + '_' + label.slice(digit);
	} else label += ' (_' + number + ')';
	return label;
}

export interface XfwMoveSubmenuItem { label: string; sensitive: boolean; workspace: number }

// update_move_submenu: the items, or null when move_ws_item hides
export function xfwWindowActionMenuMoveSubmenu(data: XfwWindowActionMenuData): XfwMoveSubmenuItem[] | null {
	if ((data.capabilities & Caps.CanChangeWorkspace) === 0 || data.workspaces.length <= 1) return null;
	// xfw_workspace_get_number counts from 0; an empty name is a NULL one
	return data.workspaces.map((other, number) => ({
		label: workspaceItemLabel(other.name || null, number),
		sensitive: other.id !== data.workspace,
		workspace: other.id,
	}));
}

// the item states update_menu_items sets, labels with their mnemonics
export interface XfwActionMenuItemStates {
	min: { label: string; sensitive: boolean };
	max: { label: string; sensitive: boolean };
	fullscreen: { label: string; sensitive: boolean };
	move: { sensitive: boolean };
	resize: { sensitive: boolean };
	above: { active: boolean; sensitive: boolean };
	// the radio item gtk_check_menu_item_set_active (..., TRUE) picks
	pinned: boolean;
	pin: { sensitive: boolean };
	unpin: { sensitive: boolean };
	// move_left_item, move_right_item, move_up_item, move_down_item
	moveLeft: boolean;
	moveRight: boolean;
	moveUp: boolean;
	moveDown: boolean;
	// update_move_submenu
	moveWorkspace: XfwMoveSubmenuItem[] | null;
}

// update_menu_items
export function xfwWindowActionMenuUpdate(data: XfwWindowActionMenuData): XfwActionMenuItemStates {
	const { state, capabilities: caps, workspace } = data;
	const minimized = (state & State.Minimized) !== 0;
	const maximized = (state & State.Maximized) !== 0;
	const fullscreen = (state & State.Fullscreen) !== 0;
	const above = (state & State.Above) !== 0;
	const changeWorkspace = (caps & Caps.CanChangeWorkspace) !== 0;
	const direction = (d: XfwDirection) => changeWorkspace && workspace !== null && data.neighbors[d];
	return {
		min: {
			label: !minimized ? 'Mi_nimize' : 'Unmi_nimize',
			sensitive: (!minimized && (caps & Caps.CanMinimize) !== 0) || (minimized && (caps & Caps.CanUnminimize) !== 0),
		},
		max: {
			label: !maximized ? 'Ma_ximize' : 'Unma_ximize',
			sensitive: (!maximized && (caps & Caps.CanMaximize) !== 0) || (maximized && (caps & Caps.CanUnmaximize) !== 0),
		},
		fullscreen: {
			label: !fullscreen ? '_Fullscreen' : 'Leave _Fullscreen',
			sensitive: (!fullscreen && (caps & Caps.CanFullscreen) !== 0) || (fullscreen && (caps & Caps.CanUnfullscreen) !== 0),
		},
		move: { sensitive: (caps & Caps.CanMove) !== 0 },
		resize: { sensitive: (caps & Caps.CanResize) !== 0 },
		above: {
			active: above,
			sensitive: (!above && (caps & Caps.CanPlaceAbove) !== 0) || (above && (caps & Caps.CanUnplaceAbove) !== 0),
		},
		pinned: (state & State.Pinned) !== 0,
		pin: { sensitive: changeWorkspace },
		unpin: { sensitive: changeWorkspace },
		moveLeft: direction(XfwDirection.Left),
		moveRight: direction(XfwDirection.Right),
		moveUp: direction(XfwDirection.Up),
		moveDown: direction(XfwDirection.Down),
		moveWorkspace: xfwWindowActionMenuMoveSubmenu(data),
	};
}

// toggle_minimize_state, toggle_maximize_state, move_window, resize_window,
// toggle_above_state, toggle_pinned_state, move_window_workspace and
// close_window, on the worker's live window
export function xfwWindowActionMenuActivate(window: XfwActionMenuWindow, manager: XfwActionMenuWorkspaces, item: XfwWindowAction): void {
	switch (item.action) {
		case 'minimize': window.setMinimized((window.getState() & State.Minimized) === 0); break;
		case 'maximize': window.setMaximized((window.getState() & State.Maximized) === 0); break;
		case 'fullscreen': window.setFullscreen((window.getState() & State.Fullscreen) === 0); break;
		case 'move': window.startMove(); break;
		case 'resize': window.startResize(); break;
		case 'above': window.setAbove((window.getState() & State.Above) === 0); break;
		case 'pin': window.setPinned((window.getState() & State.Pinned) === 0); break;
		case 'workspace': {
			let newWorkspace: number | null = null;
			if ('workspace' in item) newWorkspace = item.workspace;
			else {
				const workspace = window.getWorkspace();
				if (workspace !== null) newWorkspace = manager.getNeighbor(workspace, item.direction);
			}
			if (newWorkspace !== null) {
				window.setPinned(false);
				window.moveToWorkspace(newWorkspace);
			}
			break;
		}
		// xfw_window_close (window, gtk_get_current_event_time (), NULL)
		case 'close': window.close(); break;
	}
}

// a structurally checked XfwWindowAction from a view message
export function xfwWindowActionParse(value: unknown): XfwWindowAction | null {
	if (typeof value !== 'object' || value === null) return null;
	const item = value as Record<string, unknown>;
	if (item.action === 'workspace') {
		if (typeof item.workspace === 'number') return { action: 'workspace', workspace: item.workspace };
		if (typeof item.direction === 'number' && [0, 1, 2, 3].includes(item.direction)) return { action: 'workspace', direction: item.direction as XfwDirection };
		return null;
	}
	if (['minimize', 'maximize', 'fullscreen', 'move', 'resize', 'above', 'pin', 'close'].includes(item.action as string))
		return { action: item.action as 'minimize' };
	return null;
}

// An XfwWindow of the Broadway backend over the platform windows service,
// for callers that do not keep an XfwScreen: window_state_from_broadway,
// window_capabilities_from_state and the request entry points of
// xfw-window-broadway.c (the state requests need their capability; moves,
// resizes, pinning and stacking layers are unsupported)
export function xfwBroadwayWindow(
	windows: Pick<WindowList, 'minimize' | 'unminimize' | 'maximize' | 'unmaximize' | 'moveToWorkspace' | 'close'>
		& Partial<Pick<WindowList, 'fullscreen' | 'unfullscreen'>>,
	info: WindowInfo, windowState?: Pick<WindowStateProvider, 'get'>, error: (error: unknown) => void = () => {}): XfwActionMenuWindow {
	const extra = windowState?.get(info.id);
	let state: number = State.None;
	if (info.active && !info.minimized) state |= State.Active;
	if (info.minimized) state |= State.Minimized;
	if (info.maximized) state |= State.Maximized;
	if (info.fullscreen || extra?.fullscreen) state |= State.Fullscreen;
	if (extra?.skipPager) state |= State.SkipPager;
	if (info.skipTaskbar) state |= State.SkipTasklist;
	if (info.sticky) state |= State.Pinned;
	if (extra?.shaded) state |= State.Shaded;
	if (info.urgent) state |= State.Urgent;
	const capabilities = windowCapabilitiesFromState(state);
	const request = (run: () => Promise<void>) => { run().catch(error); return true; };
	const getWorkspace = () => (state & State.Pinned) !== 0 ? null : info.workspace;
	return {
		getState: () => state,
		getCapabilities: () => capabilities,
		getWorkspace,
		setMinimized: minimized => (capabilities & (minimized ? Caps.CanMinimize : Caps.CanUnminimize)) !== 0
			&& request(() => minimized ? windows.minimize(info.id) : windows.unminimize(info.id)),
		setMaximized: maximized => (capabilities & (maximized ? Caps.CanMaximize : Caps.CanUnmaximize)) !== 0
			&& request(() => maximized ? windows.maximize(info.id) : windows.unmaximize(info.id)),
		setFullscreen: fullscreen => {
			if ((capabilities & (fullscreen ? Caps.CanFullscreen : Caps.CanUnfullscreen)) === 0) return false;
			const fn = fullscreen ? windows.fullscreen : windows.unfullscreen;
			return fn ? request(() => fn.call(windows, info.id)) : false;
		},
		startMove: () => false,
		startResize: () => false,
		setAbove: () => false,
		setPinned: () => false,
		// broadwayd has a single workspace, which holds every window
		moveToWorkspace: workspace => workspace === getWorkspace()
			||((capabilities & Caps.CanChangeWorkspace) !== 0 && request(() => windows.moveToWorkspace(info.id, workspace))),
		close: () => request(() => windows.close(info.id)),
	};
}
