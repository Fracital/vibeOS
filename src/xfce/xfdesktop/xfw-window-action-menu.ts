// libxfce4windowing 4.20.7 libxfce4windowingui/xfw-window-action-menu.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Worker side. The GtkMenu becomes a MenuItem description built from the
// window's state when the menu is requested. A hidden item
// (gtk_widget_hide) is left out. Activations come back as action strings
// that MenuCallbacks maps to the translated "activate" handler.
// Differences: the description is not rebuilt while it is open, where
// upstream's update_menu_items follows state-changed live; check and radio
// state travels in `toggle` and `active`, which messages.ts MenuItem does
// not carry yet.
import type { MenuIcon, MenuItem } from './messages.ts';
import { XfwDirection, XfwWindowCapabilities, XfwWindowState, type XfwWindow, type XfwWorkspace, type XfwWorkspaceManager } from './xfw-screen.ts';

/** gtk_icon_theme_choose_icon_for_scale over GTK_ICON_SIZE_MENU, answered from a cache. */
export type MenuIconLookup = (iconNames: readonly string[]) => MenuIcon | string | undefined;

export interface ToggleMenuItem extends MenuItem {
	toggle?: 'check' | 'radio';
	active?: boolean;
	/** Labels with mnemonics, as gtk_menu_item_new_with_mnemonic. */
	useUnderline?: boolean;
}

/** The "activate" handlers of one menu, keyed by the item's action string. */
export class MenuCallbacks {
	private readonly callbacks = new Map<string, () => void>();
	private next = 0;

	constructor(private readonly prefix: string) {}

	add(callback: () => void): string {
		const action = this.prefix + ':' + this.next++;
		this.callbacks.set(action, callback);
		return action;
	}

	/** Runs the handler of an activated item; false when the action is not ours. */
	activate(action: string): boolean {
		const callback = this.callbacks.get(action);
		if (!callback) return false;
		callback();
		return true;
	}

	clear(): void {
		this.callbacks.clear();
	}
}

const minimizeIconNames = ['window-minimize-symbolic', 'window-minimize-symbolic.symbolic', 'window-minimize', 'xfce-wm-minimize'];
const maximizeIconNames = ['window-maximize-symbolic', 'window-maximize-symbolic.symbolic', 'window-maximize', 'xfce-wm-maximize'];
const closeIconNames = ['window-close-symbolic', 'window-close-symbolic.symbolic', 'window-close'];

type MoveData = { window: XfwWindow; direction: XfwDirection } | { window: XfwWindow; newWorkspace: XfwWorkspace };

// Errors are dropped: every upstream call passes a NULL GError.
function ignore(promise: Promise<void>): void {
	void promise.catch(() => undefined);
}

// xfw-window-action-menu.c toggle_minimize_state
function toggleMinimizeState(window: XfwWindow): void {
	ignore(window.setMinimized((window.getState() & XfwWindowState.Minimized) === 0));
}

// xfw-window-action-menu.c toggle_maximize_state
function toggleMaximizeState(window: XfwWindow): void {
	ignore(window.setMaximized((window.getState() & XfwWindowState.Maximized) === 0));
}

// xfw-window-action-menu.c toggle_fullscreen_state
function toggleFullscreenState(window: XfwWindow): void {
	ignore(window.setFullscreen((window.getState() & XfwWindowState.Fullscreen) === 0));
}

// xfw-window-action-menu.c move_window
function moveWindow(window: XfwWindow): void {
	ignore(window.startMove());
}

// xfw-window-action-menu.c resize_window
function resizeWindow(window: XfwWindow): void {
	ignore(window.startResize());
}

// xfw-window-action-menu.c toggle_above_state
function toggleAboveState(window: XfwWindow): void {
	ignore(window.setAbove((window.getState() & XfwWindowState.Above) === 0));
}

// xfw-window-action-menu.c toggle_pinned_state
function togglePinnedState(window: XfwWindow): void {
	ignore(window.setPinned((window.getState() & XfwWindowState.Pinned) === 0));
}

// xfw-window-action-menu.c move_window_workspace
function moveWindowWorkspace(data: MoveData): void {
	let newWorkspace: XfwWorkspace | null = null;
	if ('newWorkspace' in data) {
		newWorkspace = data.newWorkspace;
	} else {
		const workspace = data.window.getWorkspace();
		if (workspace !== null) newWorkspace = workspace.getNeighbor(data.direction);
	}
	if (newWorkspace !== null) {
		const target = newWorkspace;
		// Both calls run in order; a pin failure does not stop the move.
		void data.window.setPinned(false).catch(() => undefined).then(() => data.window.moveToWorkspace(target)).catch(() => undefined);
	}
}

// xfw-window-action-menu.c close_window
// gtk_get_current_event_time has no counterpart in the worker: 0 is GDK_CURRENT_TIME.
function closeWindow(window: XfwWindow): void {
	ignore(window.close(0));
}

// xfw-window-action-menu.c update_move_submenu: the "Move to Another
// Workspace" children, or null where upstream hides that item.
function updateMoveSubmenu(window: XfwWindow, manager: XfwWorkspaceManager, callbacks: MenuCallbacks): ToggleMenuItem[] | null {
	const caps = window.getCapabilities();
	const workspace = window.getWorkspace();
	const workspaces = manager.listWorkspaces();
	if ((caps & XfwWindowCapabilities.CanChangeWorkspace) === 0 || workspaces.length <= 1) return null;
	const submenu: ToggleMenuItem[] = [];
	for (const otherWorkspace of workspaces) {
		const data: MoveData = { window, newWorkspace: otherWorkspace };
		const name = otherWorkspace.getName();
		const number = otherWorkspace.getNumber() + 1;
		let item: ToggleMenuItem;
		if (name === null) {
			item = { kind: 'item', label: number < 10 ? 'Workspace _' + number : 'Workspace ' + number, useUnderline: true };
		} else if (number >= 10) {
			item = { kind: 'item', label: name };
		} else {
			// escape mnemonics
			let newLabel = name.replaceAll('_', '__');
			// locate number
			// g_match_info_fetch_pos (match_info, 1, ...) is the 'd' flag's group index.
			const match = new RegExp('(?:^|[^\\d])(' + number + ')(?:[^\\d]|$)', 'd').exec(newLabel);
			if (match?.indices?.[1]) {
				// insert '_' before digit
				const digitPos = match.indices[1][0];
				newLabel = newLabel.slice(0, digitPos) + '_' + newLabel.slice(digitPos);
			} else {
				// append " (1)"
				newLabel += ' (_' + number + ')';
			}
			item = { kind: 'item', label: newLabel, useUnderline: true };
		}
		if (otherWorkspace === workspace) item.sensitive = false;
		item.action = callbacks.add(() => moveWindowWorkspace(data));
		submenu.push(item);
	}
	return submenu;
}

// xfw-window-action-menu.c xfw_window_action_menu_new
// xfw-window-action-menu.c xfw_window_action_menu_constructed
// xfw-window-action-menu.c update_menu_items
// xfw-window-action-menu.c update_menu_item_image
// xfw-window-action-menu.c create_image_menu_item
// constructed builds the items and update_menu_items sets their labels,
// sensitivity, toggle state and visibility, so both run here in that order.
export function xfwWindowActionMenuNew(window: XfwWindow, manager: XfwWorkspaceManager, callbacks: MenuCallbacks, lookupIcon?: MenuIconLookup): ToggleMenuItem[] {
	const state = window.getState();
	const caps = window.getCapabilities();
	const workspace = window.getWorkspace();
	const image = (names: readonly string[]): { url?: string; symbolic?: boolean } => {
		const icon = lookupIcon?.(names);
		if (icon === undefined) return {};
		return typeof icon === 'string' ? { url: icon } : { url: icon.url, symbolic: icon.symbolic };
	};
	const menu: ToggleMenuItem[] = [];

	menu.push({
		kind: 'item', ...image(minimizeIconNames), useUnderline: true,
		label: (state & XfwWindowState.Minimized) === 0 ? 'Mi_nimize' : 'Unmi_nimize',
		sensitive: ((state & XfwWindowState.Minimized) === 0 && (caps & XfwWindowCapabilities.CanMinimize) !== 0)
			|| ((state & XfwWindowState.Minimized) !== 0 && (caps & XfwWindowCapabilities.CanUnminimize) !== 0),
		action: callbacks.add(() => toggleMinimizeState(window)),
	});
	menu.push({
		kind: 'item', ...image(maximizeIconNames), useUnderline: true,
		label: (state & XfwWindowState.Maximized) === 0 ? 'Ma_ximize' : 'Unma_ximize',
		sensitive: ((state & XfwWindowState.Maximized) === 0 && (caps & XfwWindowCapabilities.CanMaximize) !== 0)
			|| ((state & XfwWindowState.Maximized) !== 0 && (caps & XfwWindowCapabilities.CanUnmaximize) !== 0),
		action: callbacks.add(() => toggleMaximizeState(window)),
	});
	menu.push({
		kind: 'item', useUnderline: true,
		label: (state & XfwWindowState.Fullscreen) === 0 ? '_Fullscreen' : 'Leave _Fullscreen',
		sensitive: ((state & XfwWindowState.Fullscreen) === 0 && (caps & XfwWindowCapabilities.CanFullscreen) !== 0)
			|| ((state & XfwWindowState.Fullscreen) !== 0 && (caps & XfwWindowCapabilities.CanUnfullscreen) !== 0),
		action: callbacks.add(() => toggleFullscreenState(window)),
	});
	menu.push({ kind: 'item', label: '_Move', useUnderline: true, sensitive: (caps & XfwWindowCapabilities.CanMove) !== 0, action: callbacks.add(() => moveWindow(window)) });
	menu.push({ kind: 'item', label: '_Resize', useUnderline: true, sensitive: (caps & XfwWindowCapabilities.CanResize) !== 0, action: callbacks.add(() => resizeWindow(window)) });
	menu.push({ kind: 'separator' });
	// update_menu_items blocks the handlers while it sets the toggle state,
	// so building the state here emits no activation.
	menu.push({
		kind: 'item', toggle: 'check', label: 'Always on _Top', useUnderline: true,
		active: (state & XfwWindowState.Above) !== 0,
		sensitive: ((state & XfwWindowState.Above) === 0 && (caps & XfwWindowCapabilities.CanPlaceAbove) !== 0)
			|| ((state & XfwWindowState.Above) !== 0 && (caps & XfwWindowCapabilities.CanUnplaceAbove) !== 0),
		action: callbacks.add(() => toggleAboveState(window)),
	});
	const pinned = (state & XfwWindowState.Pinned) !== 0;
	const canChangeWorkspace = (caps & XfwWindowCapabilities.CanChangeWorkspace) !== 0;
	menu.push({
		kind: 'item', toggle: 'radio', label: '_Always on Visible Workspace', useUnderline: true,
		active: pinned, sensitive: canChangeWorkspace, action: callbacks.add(() => togglePinnedState(window)),
	});
	menu.push({
		kind: 'item', toggle: 'radio', label: '_Only on This Workspace', useUnderline: true,
		active: !pinned, sensitive: canChangeWorkspace, action: callbacks.add(() => togglePinnedState(window)),
	});
	const moves: [XfwDirection, string][] = [
		[XfwDirection.Left, 'Move to Workspace _Left'],
		[XfwDirection.Right, 'Move to Workspace R_ight'],
		[XfwDirection.Up, 'Move to Workspace _Up'],
		[XfwDirection.Down, 'Move to Workspace _Down'],
	];
	for (const [direction, label] of moves) {
		if (canChangeWorkspace && workspace !== null && workspace.getNeighbor(direction) !== null) {
			const data: MoveData = { window, direction };
			menu.push({ kind: 'item', label, useUnderline: true, action: callbacks.add(() => moveWindowWorkspace(data)) });
		}
	}
	const submenu = updateMoveSubmenu(window, manager, callbacks);
	if (submenu !== null) menu.push({ kind: 'submenu', label: 'Move to Another _Workspace', useUnderline: true, children: submenu });
	menu.push({ kind: 'separator' });
	menu.push({ kind: 'item', ...image(closeIconNames), label: '_Close', useUnderline: true, action: callbacks.add(() => closeWindow(window)) });
	return menu;
}
