// xfce4-panel e801d6e2, common/panel-utils.c: panel_utils_show_help with
// libxfce4ui's xfce_dialog_show_help_with_version, which it calls.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. The GTK helpers of this file belong to the dialogs and
// plugins that call them; this is the part the panel core uses.
import { XfceRcSimple } from './panel-module.ts';
import { XFCE_VERSION_STRING } from './panel-dialogs.ts';
import type { WindowList, WorkspaceGroups, WorkspaceInfo } from '../../vgtk/platform/index.ts';

// libxfce4ui MANUAL_WEBSITE
export const MANUAL_WEBSITE = 'https://docs.xfce.org/help.php';

// the redirect uri of xfce_dialog_show_help_with_version
export function panelHelpRedirectUri(env: Readonly<Record<string, string>>, page: string | null, offset: string | null, version: string | null = null): string {
	// setlocale (LC_MESSAGES, NULL) without the encoding
	const locale = (env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C').split('.')[0];
	let uri = MANUAL_WEBSITE + '?version=' + (version ?? XFCE_VERSION_STRING) + '&locale=' + locale;
	uri += '&component=xfce4-panel';
	if (page !== null) uri += '&page=' + page;
	if (offset !== null) uri += '&offset=' + offset;
	return uri;
}

export interface ShowHelpDeps {
	env: Readonly<Record<string, string>>;
	readText(path: string): Promise<string | null>;
	// the "Read the manual" question: true for Read Online
	confirm(primary: string, text: string): Promise<boolean>;
	openUri(uri: string): Promise<void>;
}

// panel_utils_show_help (parent, page, offset)
export async function panelUtilsShowHelp(deps: ShowHelpDeps, page: string | null, offset: string | null): Promise<void> {
	const uri = panelHelpRedirectUri(deps.env, page, offset);
	// xfce_rc_config_open (XFCE_RESOURCE_CONFIG, "xfce4/help.rc", TRUE)
	const config = deps.env.XDG_CONFIG_HOME || (deps.env.HOME ?? '') + '/.config';
	const text = await deps.readText(config + '/xfce4/help.rc');
	if (text !== null && new XfceRcSimple(text, null).readBoolEntry('auto-online', false)) {
		await deps.openUri(uri);
		return;
	}
	// g_get_application_name () is the program name, so the generic text
	if (await deps.confirm('Do you want to read the manual online?', 'You will be redirected to the documentation website where the help pages are maintained and translated.'))
		await deps.openUri(uri);
}

// The XfwScreen the workspace helpers read. libxfce4windowing 4.20.7 on
// Broadway installs XfwWorkspaceManagerDummy, whose single group
// (xfw-workspace-group-dummy.c get_monitors) holds every monitor of the
// screen; a group from the WM's own WorkspaceGroups list is that group.
// Monitors are GdkMonitor numbers, and each XfwMonitor wraps the GdkMonitor
// of the same number (xfw_monitor_get_gdk_monitor).
export interface PanelUtilsWorkspaceGroup {
	readonly monitors: readonly number[];
	readonly workspaces: readonly WorkspaceInfo[];
	readonly active: WorkspaceInfo | undefined;
}
export interface PanelUtilsXfwScreen {
	monitors(): readonly number[];
	workspaceGroups(): readonly PanelUtilsWorkspaceGroup[];
}
export function panelUtilsBroadwayScreen(windows: Pick<WindowList, 'listWorkspaces' | 'getWorkspace'>, groups: Pick<WorkspaceGroups, 'listGroups'> | undefined, monitorCount: () => number, names: (workspaces: WorkspaceInfo[]) => WorkspaceInfo[] = w => w): PanelUtilsXfwScreen {
	const monitors = (): number[] => Array.from({ length: Math.max(1, monitorCount()) }, (_, i) => i);
	return {
		monitors,
		workspaceGroups() {
			const all = names(windows.listWorkspaces());
			const list = groups?.listGroups();
			if (!list?.length) return [{ monitors: monitors(), workspaces: all, active: all.find(w => w.id === windows.getWorkspace()) }];
			return list.map(group => {
				const workspaces = all.filter(w => group.workspaceIds.includes(w.id));
				return { monitors: monitors(), workspaces, active: workspaces.find(w => w.id === group.activeWorkspace) };
			});
		},
	};
}

// panel_utils_compare_xfw_gdk_monitors: 0 when the XfwMonitor wraps the GdkMonitor
export function panelUtilsCompareXfwGdkMonitors(xfwMonitor: number, gdkMonitor: number): number {
	return xfwMonitor === gdkMonitor ? 0 : 1;
}

// panel_utils_get_monitor_at_widget: the monitor of the widget's GdkWindow,
// monitor 0 while it has none (not realized)
export function panelUtilsGetMonitorAtWidget(windowMonitor: number | undefined): number {
	return windowMonitor ?? 0;
}

// panel_utils_list_workspace_groups_for_monitor
export function panelUtilsListWorkspaceGroupsForMonitor(screen: PanelUtilsXfwScreen, monitor: number): PanelUtilsWorkspaceGroup[] {
	return screen.workspaceGroups().filter(group => group.monitors.some(m => panelUtilsCompareXfwGdkMonitors(m, monitor) === 0));
}

// panel_utils_list_workspaces_for_monitor
export function panelUtilsListWorkspacesForMonitor(screen: PanelUtilsXfwScreen, monitor: number): WorkspaceInfo[] {
	return panelUtilsListWorkspaceGroupsForMonitor(screen, monitor).flatMap(group => [...group.workspaces]);
}

// panel_utils_get_active_workspace_for_monitor: the first group's active workspace
export function panelUtilsGetActiveWorkspaceForMonitor(screen: PanelUtilsXfwScreen, monitor: number): WorkspaceInfo | undefined {
	for (const group of panelUtilsListWorkspaceGroupsForMonitor(screen, monitor)) if (group.active) return group.active;
	return undefined;
}

// panel_utils_get_workspace_count_for_monitor
export function panelUtilsGetWorkspaceCountForMonitor(screen: PanelUtilsXfwScreen, monitor: number): number {
	return panelUtilsListWorkspaceGroupsForMonitor(screen, monitor).reduce((count, group) => count + group.workspaces.length, 0);
}

// panel_utils_get_workspace_number_for_monitor: g_list_index, -1 when absent
export function panelUtilsGetWorkspaceNumberForMonitor(screen: PanelUtilsXfwScreen, monitor: number, workspace: WorkspaceInfo | undefined): number {
	if (!workspace) return -1;
	return panelUtilsListWorkspacesForMonitor(screen, monitor).findIndex(w => w.id === workspace.id);
}

// panel_utils_widget_remap: hide and show again a visible widget
export function panelUtilsWidgetRemap(widget: { getVisible(): boolean; hide(): void; show(): void }): void {
	if (widget.getVisible()) {
		widget.hide();
		widget.show();
	}
}
