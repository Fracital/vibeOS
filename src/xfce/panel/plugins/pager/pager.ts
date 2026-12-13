// xfce4-panel e801d6e2, plugins/pager/pager.c.
// Copyright (C) 2005-2010 Jasper Huijsmans, Nick Schermer and others.
// GPL-2.0-or-later. Broadway is not X11, so miniature-view is forced off
// (pager.c:225, 305) and the pager is always the pager-buttons widget.
import type { WindowList, WorkspaceInfo } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties } from '../../panel-application.ts';
import {
	panelUtilsBroadwayScreen, panelUtilsGetActiveWorkspaceForMonitor, panelUtilsGetMonitorAtWidget,
	panelUtilsGetWorkspaceCountForMonitor, panelUtilsGetWorkspaceNumberForMonitor, panelUtilsListWorkspacesForMonitor,
	type PanelUtilsXfwScreen,
} from '../../panel-utils.ts';

export interface PagerWindowRect {
	id: string;
	title: string;
	workspace: number;
	x: number;
	y: number;
	width: number;
	height: number;
	active: boolean;
	sticky: boolean;
}

export interface PagerState {
	workspaces: WorkspaceInfo[];
	active: number;
	rows: number;
	numbering: boolean;
	miniatureView?: boolean;
	screenWidth?: number;
	screenHeight?: number;
	windows?: PagerWindowRect[];
}

// a pager rows write to another plugin's xfconf base
export interface PagerRowsWrite { id: number; rows: number }

// libxfce4windowing 4.20.7 xfw-screen-broadway.c installs the dummy
// workspace manager. Its single XfwWorkspaceDummy (id/number 0) supplies
// "Workspace 0", not the pager's empty-name fallback "Workspace 1".
// Keep real WM workspace IDs, activation, custom names and multi-workspace
// support; project the default single Broadway workspace name at this seam.
export function broadwayWorkspaceNames(workspaces:WorkspaceInfo[]):WorkspaceInfo[] {
	const workspace=workspaces[0];
	if(workspaces.length===1&&workspace.id===0&&(!workspace.name?.trim()||workspace.name==='Workspace 1'))
		return [{...workspace,name:'Workspace 0'}];
	return workspaces;
}

const uintRows = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 50 ? value : undefined;

export class PagerPlugin {
	// pager_plugin_init defaults
	scrolling = true;
	wrapWorkspaces = false;
	miniatureView = true;
	rows = 1;
	numbering = false;

	// pager_plugin_init looks up a master with xfw_screen NULL, but every
	// constructed pager already has the default screen, so rows starts at 1;
	// pager_plugin_construct then binds the stored properties.
	private readonly screen: PanelUtilsXfwScreen;
	// the monitor of the plugin's GdkWindow, set by the view once mapped
	monitorAtWidget: number | undefined;
	constructor(
		private readonly windows: Pick<WindowList, 'listWorkspaces' | 'getWorkspace' | 'activateWorkspace'> &
			Partial<Pick<WindowList, 'list' | 'moveToWorkspace'>>,
		properties: PanelProperties,
		screen?: PanelUtilsXfwScreen,
		private readonly screenSize?: () => { width: number; height: number }
	) {
		this.screen = screen ?? panelUtilsBroadwayScreen(windows, undefined, () => 1, broadwayWorkspaceNames);
		this.construct(properties);
	}
	private monitor(): number { return panelUtilsGetMonitorAtWidget(this.monitorAtWidget); }

	// pager_plugin_construct: panel_properties_bind of five properties.
	private construct(properties: PanelProperties): void {
		if (typeof properties['workspace-scrolling'] === 'boolean') this.scrolling = properties['workspace-scrolling'];
		if (typeof properties['wrap-workspaces'] === 'boolean') this.wrapWorkspaces = properties['wrap-workspaces'];
		if (typeof properties['miniature-view'] === 'boolean') this.miniatureView = properties['miniature-view'];
		const rows = uintRows(properties.rows);
		if (rows !== undefined) this.rows = rows;
		if (typeof properties.numbering === 'boolean') this.numbering = properties.numbering;
	}

	// pager_plugin_get_property
	getProperty(name: string): boolean | number | undefined {
		switch (name) {
			case 'workspace-scrolling': return this.scrolling;
			case 'wrap-workspaces': return this.wrapWorkspaces;
			case 'miniature-view': return this.miniatureView;
			case 'rows': return this.rows;
			case 'numbering': return this.numbering;
		}
		return undefined;
	}

	// pager_buttons_rebuild: panel_utils_list_workspaces_for_monitor
	workspaces(): WorkspaceInfo[] {
		return panelUtilsListWorkspacesForMonitor(this.screen, this.monitor());
	}

	snapshot(): PagerState {
		const size = this.screenSize?.() ?? { width: 1280, height: 720 };
		const screenWidth = Math.max(1, size.width || 1280);
		const screenHeight = Math.max(1, size.height || 720);
		const rawWindows = this.windows.list?.() ?? [];
		const windows: PagerWindowRect[] = [];
		for (const win of rawWindows) {
			if (win.minimized || win.skipTaskbar) continue;
			if (win.width <= 0 || win.height <= 0) continue;
			windows.push({
				id: win.id,
				title: win.title,
				workspace: win.workspace,
				x: win.x,
				y: win.y,
				width: win.width,
				height: win.height,
				active: win.active,
				sticky: win.sticky,
			});
		}
		return {
			workspaces: this.workspaces(),
			active: this.windows.getWorkspace(),
			rows: this.rows,
			numbering: this.numbering,
			miniatureView: this.miniatureView,
			screenWidth,
			screenHeight,
			windows,
		};
	}

	// pager_plugin_scroll_event, with the smooth deltas already reduced to
	// a direction: up or left is negative, down or right positive.
	async scrollEvent(dx: number, dy: number): Promise<void> {
		if (!this.scrolling) return;
		const direction = dy < 0 ? -1 : dy > 0 ? 1 : dx < 0 ? -1 : dx > 0 ? 1 : 0;
		if (!direction) return;
		const monitor = this.monitor();
		const activeWs = panelUtilsGetActiveWorkspaceForMonitor(this.screen, monitor);
		let activeN = panelUtilsGetWorkspaceNumberForMonitor(this.screen, monitor, activeWs);
		const nWorkspaces = panelUtilsGetWorkspaceCountForMonitor(this.screen, monitor) - 1;
		// one workspace: viewport scrolling needs XFW_WORKSPACE_STATE_VIRTUAL,
		// which only X11 (compiz) sets; the dummy workspace is ACTIVE only
		if (nWorkspaces <= 0) return;
		activeN += direction;
		if (this.wrapWorkspaces) {
			if (activeN < 0) activeN = nWorkspaces;
			else if (activeN > nWorkspaces) activeN = 0;
		} else if (activeN < 0 || activeN > nWorkspaces) return;
		const next = panelUtilsListWorkspacesForMonitor(this.screen, monitor)[activeN];
		if (next && next.id !== this.windows.getWorkspace()) await this.windows.activateWorkspace(next.id);
	}

	// pager_buttons_workspace_button_toggled, for a button turned active
	async workspaceButtonToggled(id: number): Promise<void> {
		if (id !== this.windows.getWorkspace() && this.windows.listWorkspaces().some(w => w.id === id))
			await this.windows.activateWorkspace(id);
	}

	// Move a window from a pager drag onto a target workspace and optional (x, y)
	async moveWindow(id: string, workspace: number, x?: number, y?: number): Promise<void> {
		if (!this.windows.moveToWorkspace) return;
		if (!this.windows.listWorkspaces().some(w => w.id === workspace)) return;
		await this.windows.moveToWorkspace(id, workspace, x, y);
	}

	// pager_plugin_configure_n_workspaces_changed: the rows adjustment
	// upper bound is the workspace count, and its value is clamped to it.
	configureRows(): { upper: number; value: number } {
		const upper = panelUtilsGetWorkspaceCountForMonitor(this.screen, this.monitor());
		return { upper, value: Math.min(this.rows, upper) };
	}
}

// pager_plugin_set_property PROP_ROWS: one master plugin per screen (the
// first constructed) owns the layout, and a rows change on any pager is
// forwarded until every pager on the screen has the same rows. Each set
// notifies its xfconf binding, so the result is a write per other pager.
// Returns the writes for the pager whose stored rows changed since the
// previous load, in plugin_list order.
export function pagerRowsSync(order: number[], previous: Map<number, number>, current: Map<number, number>): PagerRowsWrite[] {
	const changed = order.find(id => previous.has(id) && previous.get(id) !== current.get(id));
	if (changed === undefined) return [];
	const rows = current.get(changed)!;
	const master = order[0];
	// a non-master pager set to the master's rows only relayouts itself
	if (changed !== master && current.get(master) === rows) return [];
	return order.filter(id => id !== changed && current.get(id) !== rows).map(id => ({ id, rows }));
}
