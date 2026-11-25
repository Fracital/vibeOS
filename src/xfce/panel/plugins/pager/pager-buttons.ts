// xfce4-panel e801d6e2, plugins/pager/pager-buttons.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
import type { PagerState } from './pager.ts';
export function workspaceButtonLabel(name: string, index: number, numbering: boolean): string {
	const label = name || 'Workspace ' + (index + 1);
	return numbering ? (index + 1) + ' - ' + label : label;
}
export function rebuildIdle(state: PagerState, vertical: boolean) {
	const rows = Math.min(Math.max(state.rows, 1), Math.max(1, state.workspaces.length));
	const cols = Math.max(1, Math.ceil(state.workspaces.length / rows));
	return state.workspaces.map((workspace, n) => ({
		id: workspace.id, active: workspace.id === state.active,
		label: workspaceButtonLabel(workspace.name, n, state.numbering),
		left: vertical ? Math.floor(n / cols) : n % cols,
		top: vertical ? n % cols : Math.floor(n / cols),
	}));
}
