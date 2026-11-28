// xfce4-panel e801d6e2, plugins/pager/pager-buttons.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// The GtkGrid layout computed by pager_buttons_rebuild_idle. Viewport
// mode needs XFW_WORKSPACE_STATE_VIRTUAL (compiz on X11), which the
// Broadway dummy workspace never has.
import type { PagerState } from './pager.ts';

export interface PagerButtonLayout {
	id: number;
	active: boolean;
	label: string;
	left: number;
	top: number;
}

// pager_buttons_workspace_button_label
export function workspaceButtonLabel(name: string, index: number, numbering: boolean): string {
	const label = name || 'Workspace ' + (index + 1);
	return numbering ? (index + 1) + ' - ' + label : label;
}

// pager_buttons_rebuild_idle, workspace layout branch
export function rebuildIdle(state: PagerState, vertical: boolean): PagerButtonLayout[] {
	const nWorkspaces = state.workspaces.length;
	if (!nWorkspaces) return [];
	// CLAMP (1, pager->rows, n_workspaces) clamps the constant 1 into
	// [rows, n], which yields rows itself; extra rows stay empty.
	const rows = 1 > nWorkspaces ? nWorkspaces : 1 < state.rows ? state.rows : 1;
	let cols = Math.trunc(nWorkspaces / rows);
	if (cols * rows < nWorkspaces) cols++;
	return state.workspaces.map((workspace, n) => {
		// gtk_grid_attach (grid, button, row, col): the C names are swapped,
		// "row" is the left attach and "col" the top attach
		const row = vertical ? Math.trunc(n / cols) : n % cols;
		const col = vertical ? n % cols : Math.trunc(n / cols);
		return {
			id: workspace.id, active: workspace.id === state.active,
			label: workspaceButtonLabel(workspace.name, n, state.numbering),
			left: row, top: col,
		};
	});
}

// pager_buttons_screen_workspace_changed: button n is active exactly when
// it is the active workspace's index in the monitor's list
export function activeButtons(state: PagerState): boolean[] {
	const active = state.workspaces.findIndex(workspace => workspace.id === state.active);
	return state.workspaces.map((_, n) => n === active);
}

// pager_buttons_button_press_event blocks the toggle of an active button
// for a plain primary click (Control+click still toggles it off).
export function blockButtonPress(button: number, ctrl: boolean, active: boolean): boolean {
	return button === 1 && !ctrl && active;
}
