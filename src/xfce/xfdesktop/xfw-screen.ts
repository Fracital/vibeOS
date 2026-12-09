// libxfce4windowing 4.20.7 with wasm/xfce/patches/libxfce4windowing-4.20.7-broadway.patch:
// XfwScreen, XfwWindow, XfwMonitor, XfwWorkspaceManager, XfwWorkspaceGroup
// and XfwWorkspace, the subset xfdesktop calls.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Worker side. The objects keep a stable identity per window, monitor,
// group and workspace, because xfdesktop keys hash tables and object data
// by them. Their state comes from PlatformServices.windows (snapshots and
// events), PlatformServices.windowState (authoritative WM state when
// installed), PlatformServices.workspaceGroups and PlatformServices.display.
//
// Backend differences from the frozen Broadway reference:
// - Broadway's Xfw has the dummy workspace manager with one workspace that
//   every window is on. These objects follow the vibeOS WM's workspaces, as
//   the X11 backend follows the real WM, so a window's workspace and the
//   group's active workspace are the WM's.
// - A group's monitors are every screen monitor, as in the dummy group:
//   WorkspaceGroupInfo carries no monitor assignment.
// - Without WindowState capabilities, a window's capabilities are the
//   Broadway table (xfw-window-broadway.c capabilities_converters): only
//   (un)minimize, (un)maximize and (un)fullscreen.
import { GObject } from '../../vgtk/object.ts';
import type { MonitorInfo, DisplayInfo } from '../../vgtk/display.ts';
import type { WindowEvent, WindowInfo, WindowList, WindowStateProvider, WorkspaceGroups, WorkspaceInfo } from '../../vgtk/platform/index.ts';
import { windowWithState } from './window-state.ts';

// xfw-window.h XfwWindowState
export const enum XfwWindowState {
	None = 0,
	Active = 1 << 0,
	Minimized = 1 << 1,
	Maximized = 1 << 2,
	Fullscreen = 1 << 3,
	SkipPager = 1 << 4,
	SkipTasklist = 1 << 5,
	Pinned = 1 << 6,
	Shaded = 1 << 7,
	Above = 1 << 8,
	Below = 1 << 9,
	Urgent = 1 << 10,
}

// xfw-window.h XfwWindowCapabilities
export const enum XfwWindowCapabilities {
	None = 0,
	CanMinimize = 1 << 0,
	CanUnminimize = 1 << 1,
	CanMaximize = 1 << 2,
	CanUnmaximize = 1 << 3,
	CanFullscreen = 1 << 4,
	CanUnfullscreen = 1 << 5,
	CanShade = 1 << 6,
	CanUnshade = 1 << 7,
	CanMove = 1 << 8,
	CanResize = 1 << 9,
	CanPlaceAbove = 1 << 10,
	CanUnplaceAbove = 1 << 11,
	CanPlaceBelow = 1 << 12,
	CanUnplaceBelow = 1 << 13,
	CanChangeWorkspace = 1 << 14,
}

// xfw-util.h XfwDirection
export const enum XfwDirection {
	Up,
	Down,
	Left,
	Right,
}

// GEnumValue nicks of XfwWindowCapabilities, the spelling a WindowState
// provider uses for its capability list.
const capabilityNicks: [string, XfwWindowCapabilities][] = [
	['can-minimize', XfwWindowCapabilities.CanMinimize], ['can-unminimize', XfwWindowCapabilities.CanUnminimize],
	['can-maximize', XfwWindowCapabilities.CanMaximize], ['can-unmaximize', XfwWindowCapabilities.CanUnmaximize],
	['can-fullscreen', XfwWindowCapabilities.CanFullscreen], ['can-unfullscreen', XfwWindowCapabilities.CanUnfullscreen],
	['can-shade', XfwWindowCapabilities.CanShade], ['can-unshade', XfwWindowCapabilities.CanUnshade],
	['can-move', XfwWindowCapabilities.CanMove], ['can-resize', XfwWindowCapabilities.CanResize],
	['can-place-above', XfwWindowCapabilities.CanPlaceAbove], ['can-unplace-above', XfwWindowCapabilities.CanUnplaceAbove],
	['can-place-below', XfwWindowCapabilities.CanPlaceBelow], ['can-unplace-below', XfwWindowCapabilities.CanUnplaceBelow],
	['can-change-workspace', XfwWindowCapabilities.CanChangeWorkspace],
];

// xfw-window-broadway.c window_capabilities_from_state
export function windowCapabilitiesFromState(state: number): number {
	let capabilities = XfwWindowCapabilities.None as number;
	const converters: [number, number, number][] = [
		[XfwWindowState.Minimized, XfwWindowCapabilities.CanUnminimize, XfwWindowCapabilities.CanMinimize],
		[XfwWindowState.Maximized, XfwWindowCapabilities.CanUnmaximize, XfwWindowCapabilities.CanMaximize],
		[XfwWindowState.Fullscreen, XfwWindowCapabilities.CanUnfullscreen, XfwWindowCapabilities.CanFullscreen],
	];
	for (const [stateBit, present, absent] of converters) capabilities |= (state & stateBit) !== 0 ? present : absent;
	if ((state & XfwWindowState.Minimized) !== 0) {
		capabilities &= ~(XfwWindowCapabilities.CanFullscreen | XfwWindowCapabilities.CanMaximize);
	} else if ((state & XfwWindowState.Fullscreen) !== 0) {
		capabilities &= ~XfwWindowCapabilities.CanMaximize;
	}
	return capabilities;
}

/** XFW_ERROR_UNSUPPORTED, as GError. */
export class XfwUnsupportedError extends Error {}

type MergedWindow = WindowInfo & { skipPager?: boolean; shaded?: boolean; fullscreen?: boolean; capabilities?: readonly string[] };

function copyMonitorInfo(info: MonitorInfo): MonitorInfo {
	return { ...info, workarea: { ...info.workarea } };
}

export class XfwMonitor extends GObject {
	private readonly weakRefs: { notify: (data: unknown, monitor: XfwMonitor) => void; data: unknown }[] = [];

	private info: MonitorInfo;

	constructor(readonly id: string, info: MonitorInfo) {
		super();
		this.info = copyMonitorInfo(info);
	}

	// g_object_weak_ref: the screen drops a removed monitor's last reference.
	weakRef(notify: (data: unknown, monitor: XfwMonitor) => void, data: unknown): void {
		this.weakRefs.push({ notify, data });
	}

	// g_object_weak_unref. GLib warns when no such weak ref exists.
	weakUnref(notify: (data: unknown, monitor: XfwMonitor) => void, data: unknown): void {
		const index = this.weakRefs.findIndex(ref => ref.notify === notify && ref.data === data);
		if (index >= 0) this.weakRefs.splice(index, 1);
		else console.warn('g_object_weak_unref: couldn\'t find weak ref');
	}

	override dispose(): void {
		for (const ref of this.weakRefs.splice(0)) ref.notify(ref.data, this);
		super.dispose();
	}

	// libxfce4windowing sets each property of an existing XfwMonitor and
	// notifies the ones that changed. Without the notifies a workarea that
	// arrives after xfdesktop starts (the panel reserving its strut) never
	// reached xfdesktop-icon-view-holder.c's notify::workarea handler, and the
	// icon grid stayed under the panel (2026-12-01 differential).
	update(info: MonitorInfo): void {
		// A display service may hand back the object it mutates in place, so
		// the monitor keeps its own copy to compare against.
		const old = this.info;
		info = copyMonitorInfo(info);
		this.info = info;
		const same = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
			a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
		this.freezeNotify();
		if (!same(old, info)) {
			this.notify('logical-geometry');
			this.notify('physical-geometry');
		}
		if (old.scale !== info.scale) {
			this.notify('scale');
			this.notify('physical-geometry');
		}
		if (old.primary !== info.primary) this.notify('is-primary');
		if (!same(old.workarea, info.workarea)) this.notify('workarea');
		this.thawNotify();
	}

	// xfw_monitor_get_connector: the Broadway output name for the single page.
	getConnector(): string {
		const connector = (this.info as MonitorInfo & { connector?: string }).connector;
		return connector ?? (this.id === 'viewport' ? 'Broadway-0' : this.id);
	}

	// xfw_monitor_get_logical_geometry
	getLogicalGeometry(): { x: number; y: number; width: number; height: number } {
		return { x: this.info.x, y: this.info.y, width: this.info.width, height: this.info.height };
	}

	// xfw_monitor_get_workarea
	getWorkarea(): { x: number; y: number; width: number; height: number } {
		return { ...this.info.workarea };
	}

	isPrimary(): boolean {
		return this.info.primary;
	}

	getInfo(): MonitorInfo {
		return this.info;
	}
}

export class XfwWorkspace extends GObject {
	group: XfwWorkspaceGroup | null = null;

	constructor(readonly id: number, private name: string | null, private number: number) {
		super();
	}

	update(name: string | null, number: number): void {
		this.name = name;
		this.number = number;
	}

	// xfw_workspace_get_name
	getName(): string | null {
		return this.name;
	}

	// xfw_workspace_get_number
	getNumber(): number {
		return this.number;
	}

	// xfw_workspace_get_workspace_group
	getWorkspaceGroup(): XfwWorkspaceGroup | null {
		return this.group;
	}

	// xfw_workspace_get_neighbor. The WM publishes no layout rows, so its
	// workspaces form one row: left and right are the group neighbours and
	// up and down have none.
	getNeighbor(direction: XfwDirection): XfwWorkspace | null {
		const workspaces = this.group?.listWorkspaces() ?? [];
		const index = workspaces.indexOf(this);
		if (index < 0) return null;
		switch (direction) {
			case XfwDirection.Left: return workspaces[index - 1] ?? null;
			case XfwDirection.Right: return workspaces[index + 1] ?? null;
			default: return null;
		}
	}
}

/**
 * Signals: `monitor-added` (monitor), `monitor-removed` (monitor),
 * `monitors-changed` (), `active-workspace-changed` (previous or null).
 */
export class XfwWorkspaceGroup extends GObject {
	workspaces: XfwWorkspace[] = [];
	activeWorkspace: XfwWorkspace | null = null;
	canCreate = false;
	removableWorkspaceIds: readonly number[] = [];

	constructor(readonly id: string, private readonly screen: XfwScreen) {
		super();
	}

	// xfw_workspace_group_list_workspaces
	listWorkspaces(): XfwWorkspace[] {
		return this.workspaces;
	}

	// xfw_workspace_group_get_active_workspace
	getActiveWorkspace(): XfwWorkspace | null {
		return this.activeWorkspace;
	}

	// xfw_workspace_group_get_monitors (xfw-workspace-group-dummy.c: every screen monitor)
	getMonitors(): XfwMonitor[] {
		return this.screen.getMonitors();
	}
}

/**
 * Signals: `workspace-group-created` (group), `workspace-group-destroyed`
 * (group), `workspace-created` (workspace), `workspace-destroyed` (workspace).
 */
export class XfwWorkspaceManager extends GObject {
	groups: XfwWorkspaceGroup[] = [];

	// xfw_workspace_manager_list_workspace_groups
	listWorkspaceGroups(): XfwWorkspaceGroup[] {
		return this.groups;
	}

	// xfw_workspace_manager_list_workspaces
	listWorkspaces(): XfwWorkspace[] {
		return this.groups.flatMap(group => group.workspaces);
	}
}

/**
 * Signals: `name-changed` (), `icon-changed` (), `workspace-changed` (),
 * `notify::monitors`, `state-changed` (changedMask, newState),
 * `capabilities-changed` (changedMask, newCapabilities), `closed` ().
 */
export class XfwWindow extends GObject {
	private info: MergedWindow;
	private state = 0;
	private capabilities = 0;
	private monitors: XfwMonitor[] = [];
	closed = false;

	constructor(private readonly screen: XfwScreen, info: MergedWindow) {
		super();
		this.info = info;
		this.state = this.computeState(info);
		this.capabilities = this.computeCapabilities(info, this.state);
		this.monitors = this.computeMonitors(info);
	}

	get id(): string {
		return this.info.id;
	}

	/** The merged WindowList and WindowState snapshot. */
	getInfo(): MergedWindow {
		return this.info;
	}

	private computeState(info: MergedWindow): number {
		let state = 0;
		if (info.active) state |= XfwWindowState.Active;
		if (info.minimized) state |= XfwWindowState.Minimized;
		if (info.maximized) state |= XfwWindowState.Maximized;
		if (info.fullscreen) state |= XfwWindowState.Fullscreen;
		if (info.skipPager) state |= XfwWindowState.SkipPager;
		if (info.skipTaskbar) state |= XfwWindowState.SkipTasklist;
		if (info.sticky) state |= XfwWindowState.Pinned;
		if (info.shaded) state |= XfwWindowState.Shaded;
		if (info.urgent) state |= XfwWindowState.Urgent;
		return state;
	}

	private computeCapabilities(info: MergedWindow, state: number): number {
		if (!info.capabilities) return windowCapabilitiesFromState(state);
		let capabilities = 0;
		for (const [nick, bit] of capabilityNicks) if (info.capabilities.includes(nick)) capabilities |= bit;
		return capabilities;
	}

	// xfw-window-broadway.c window_compute_monitors: every monitor whose
	// logical geometry intersects the window, in screen order.
	private computeMonitors(info: MergedWindow): XfwMonitor[] {
		return this.screen.getMonitors().filter(monitor => {
			const geometry = monitor.getLogicalGeometry();
			return info.x < geometry.x + geometry.width && info.x + info.width > geometry.x
				&& info.y < geometry.y + geometry.height && info.y + info.height > geometry.y;
		});
	}

	/** Applies a new snapshot and emits the signals its differences raise. */
	update(info: MergedWindow): void {
		const old = this.info;
		this.info = info;
		const oldState = this.state;
		const oldCapabilities = this.capabilities;
		this.state = this.computeState(info);
		this.capabilities = this.computeCapabilities(info, this.state);
		if (old.title !== info.title) this.emit('name-changed');
		if (old.icon !== info.icon) this.emit('icon-changed');
		if (old.workspace !== info.workspace) this.emit('workspace-changed');
		this.updateMonitors();
		if (oldState !== this.state) this.emit('state-changed', oldState ^ this.state, this.state);
		if (oldCapabilities !== this.capabilities) this.emit('capabilities-changed', oldCapabilities ^ this.capabilities, this.capabilities);
	}

	// _xfw_window_broadway_update_monitors: notify only when the list differs.
	updateMonitors(): void {
		const monitors = this.computeMonitors(this.info);
		if (monitors.length === this.monitors.length && monitors.every((monitor, i) => monitor === this.monitors[i])) return;
		this.monitors = monitors;
		this.notify('monitors');
	}

	// xfw_window_get_name
	getName(): string {
		return this.info.title;
	}

	// xfw_window_get_gicon: the icon URL from the WM, or null.
	getGicon(): string | null {
		return this.info.icon ?? null;
	}

	// xfw_window_get_state
	getState(): number {
		return this.state;
	}

	// xfw_window_get_capabilities
	getCapabilities(): number {
		return this.capabilities;
	}

	// xfw_window_get_workspace: null for a window on no single workspace.
	getWorkspace(): XfwWorkspace | null {
		return this.screen.getWorkspaceManager().listWorkspaces().find(workspace => workspace.id === this.info.workspace) ?? null;
	}

	// xfw_window_get_monitors
	getMonitors(): XfwMonitor[] {
		return this.monitors;
	}

	// xfw_window_is_minimized
	isMinimized(): boolean {
		return (this.state & XfwWindowState.Minimized) !== 0;
	}

	// xfw_window_is_skip_tasklist
	isSkipTasklist(): boolean {
		return (this.state & XfwWindowState.SkipTasklist) !== 0;
	}

	// xfw_window_is_pinned
	isPinned(): boolean {
		return (this.state & XfwWindowState.Pinned) !== 0;
	}

	// xfw_window_activate. Seat and timestamp have no WindowList counterpart.
	activate(_seat: unknown, _eventTimestamp: number): Promise<void> {
		return this.screen.windows.activate(this.id);
	}

	// xfw_window_close
	close(_eventTimestamp: number): Promise<void> {
		return this.screen.windows.close(this.id);
	}

	// xfw_window_set_minimized
	setMinimized(isMinimized: boolean): Promise<void> {
		return isMinimized ? this.screen.windows.minimize(this.id) : this.screen.windows.unminimize(this.id);
	}

	// xfw_window_set_maximized
	setMaximized(isMaximized: boolean): Promise<void> {
		return isMaximized ? this.screen.windows.maximize(this.id) : this.screen.windows.unmaximize(this.id);
	}

	// xfw_window_set_fullscreen
	setFullscreen(isFullscreen: boolean): Promise<void> {
		if (isFullscreen) {
			return this.screen.windows.fullscreen
				? this.screen.windows.fullscreen(this.id)
				: Promise.reject(new XfwUnsupportedError('Fullscreen is not supported'));
		}
		return this.screen.windows.unfullscreen(this.id);
	}

	// xfw_window_move_to_workspace
	moveToWorkspace(workspace: XfwWorkspace): Promise<void> {
		return this.screen.windows.moveToWorkspace(this.id, workspace.id);
	}

	// xfw_window_start_move, as xfw-window-broadway.c: WindowList has no grab.
	async startMove(): Promise<void> {
		throw new XfwUnsupportedError('Interactive window moves are not supported on Broadway; use xfw_window_set_geometry()');
	}

	// xfw_window_start_resize
	async startResize(): Promise<void> {
		throw new XfwUnsupportedError('Interactive window resizes are not supported on Broadway; use xfw_window_set_geometry()');
	}

	// xfw_window_set_above
	async setAbove(_isAbove: boolean): Promise<void> {
		throw new XfwUnsupportedError('Placing windows above others is not supported on Broadway');
	}

	// xfw_window_set_pinned
	async setPinned(_isPinned: boolean): Promise<void> {
		throw new XfwUnsupportedError('Window pinning is not supported on Broadway');
	}

	markClosed(): void {
		if (this.closed) return;
		this.closed = true;
		this.emit('closed');
	}
}

export interface XfwScreenServices {
	windows: WindowList;
	windowState?: WindowStateProvider;
	workspaceGroups?: WorkspaceGroups;
	display?: DisplayInfo;
	/** False when the owner feeds WindowList events through dispatchWindowEvent. */
	subscribe?: boolean;
}

/**
 * Signals: `window-opened` (window), `window-closed` (window),
 * `monitor-added` (monitor), `monitor-removed` (monitor).
 */
export class XfwScreen extends GObject {
	readonly windows: WindowList;
	private readonly provider?: WindowStateProvider;
	private readonly groupsSource?: WorkspaceGroups;
	private readonly display?: DisplayInfo;
	private readonly windowMap = new Map<string, XfwWindow>();
	private readonly monitorMap = new Map<string, XfwMonitor>();
	private readonly workspaceMap = new Map<number, XfwWorkspace>();
	private readonly groupMap = new Map<string, XfwWorkspaceGroup>();
	private readonly workspaceManager = new XfwWorkspaceManager();
	private readonly unsubscribes: (() => void)[] = [];

	constructor(services: XfwScreenServices) {
		super();
		this.windows = services.windows;
		this.provider = services.windowState;
		this.groupsSource = services.workspaceGroups;
		this.display = services.display;
		this.refreshMonitors();
		this.refreshWorkspaces();
		for (const info of this.windows.list()) this.openWindow(info);
		if (services.subscribe !== false) this.unsubscribes.push(this.windows.subscribe(event => this.dispatchWindowEvent(event)));
		if (this.provider) this.unsubscribes.push(this.provider.subscribe(() => this.refreshWindows()));
		if (this.groupsSource) this.unsubscribes.push(this.groupsSource.subscribe(() => this.refreshWorkspaces()));
		if (this.display) this.unsubscribes.push(this.display.subscribe(() => this.refreshMonitors()));
	}

	// xfw_screen_get_windows
	getWindows(): XfwWindow[] {
		return [...this.windowMap.values()];
	}

	getWindow(id: string): XfwWindow | null {
		return this.windowMap.get(id) ?? null;
	}

	// xfw_screen_get_workspace_manager
	getWorkspaceManager(): XfwWorkspaceManager {
		return this.workspaceManager;
	}

	// xfw_screen_get_monitors
	getMonitors(): XfwMonitor[] {
		return [...this.monitorMap.values()];
	}

	/** The XfwMonitor of a display monitor (xfce_desktop_get_monitor). */
	monitorForInfo(info: MonitorInfo): XfwMonitor {
		let monitor = this.monitorMap.get(info.id);
		if (!monitor) {
			monitor = new XfwMonitor(info.id, info);
			this.monitorMap.set(info.id, monitor);
		}
		return monitor;
	}

	private merged(info: WindowInfo): MergedWindow {
		return windowWithState(info, this.provider) as MergedWindow;
	}

	private openWindow(info: WindowInfo): void {
		if (this.windowMap.has(info.id)) return;
		const window = new XfwWindow(this, this.merged(info));
		this.windowMap.set(info.id, window);
		// xfw-screen-broadway.c connects its closed handler first, so
		// window-closed runs before any later "closed" handler.
		window.connect('closed', () => this.windowClosed(window));
		this.emit('window-opened', window);
	}

	// xfw-screen-broadway.c window_closed
	private windowClosed(window: XfwWindow): void {
		this.windowMap.delete(window.id);
		this.emit('window-closed', window);
	}

	/** Applies one WindowList event. */
	dispatchWindowEvent(event: WindowEvent): void {
		switch (event.type) {
			case 'added':
				this.openWindow(event.window);
				break;
			case 'changed': {
				// A change to a window that was never opened, or is closed, is dropped.
				this.windowMap.get(event.window.id)?.update(this.merged(event.window));
				break;
			}
			case 'removed':
				this.windowMap.get(event.id)?.markClosed();
				break;
			case 'workspace-changed':
			case 'workspaces-changed':
				this.refreshWorkspaces();
				break;
		}
	}

	private refreshWindows(): void {
		const current = new Map(this.windows.list().map(info => [info.id, info]));
		for (const window of [...this.windowMap.values()]) {
			const info = current.get(window.id);
			if (info) window.update(this.merged(info));
		}
	}

	private refreshMonitors(): void {
		const infos = this.display?.monitors() ?? [];
		const ids = new Set(infos.map(info => info.id));
		const removed = [...this.monitorMap.values()].filter(monitor => !ids.has(monitor.id));
		const added: XfwMonitor[] = [];
		for (const info of infos) {
			const existing = this.monitorMap.get(info.id);
			if (existing) existing.update(info);
			else {
				const monitor = new XfwMonitor(info.id, info);
				this.monitorMap.set(info.id, monitor);
				added.push(monitor);
			}
		}
		for (const monitor of removed) this.monitorMap.delete(monitor.id);
		for (const monitor of removed) {
			this.emit('monitor-removed', monitor);
			for (const group of this.workspaceManager.groups) {
				group.emit('monitor-removed', monitor);
				group.emit('monitors-changed');
			}
			monitor.dispose();
		}
		for (const monitor of added) {
			this.emit('monitor-added', monitor);
			for (const group of this.workspaceManager.groups) {
				group.emit('monitor-added', monitor);
				group.emit('monitors-changed');
			}
		}
		for (const window of this.windowMap.values()) window.updateMonitors();
	}

	private refreshWorkspaces(): void {
		// Partial WindowList fakes in older tests have no workspace methods.
		const infos: WorkspaceInfo[] = this.windows.listWorkspaces?.() ?? [];
		const sources = this.groupsSource?.listGroups() ?? [{
			id: '', workspaceIds: infos.map(info => info.id), activeWorkspace: this.windows.getWorkspace?.() ?? null,
			canCreate: false, removableWorkspaceIds: [],
		}];
		const manager = this.workspaceManager;
		const createdWorkspaces: XfwWorkspace[] = [];
		const seen = new Set<number>();
		infos.forEach((info, i) => {
			seen.add(info.id);
			const existing = this.workspaceMap.get(info.id);
			if (existing) existing.update(info.name || null, i);
			else {
				const workspace = new XfwWorkspace(info.id, info.name || null, i);
				this.workspaceMap.set(info.id, workspace);
				createdWorkspaces.push(workspace);
			}
		});
		const destroyedWorkspaces = [...this.workspaceMap.values()].filter(workspace => !seen.has(workspace.id));
		for (const workspace of destroyedWorkspaces) this.workspaceMap.delete(workspace.id);
		const groupIds = new Set(sources.map(source => source.id));
		const destroyedGroups = manager.groups.filter(group => !groupIds.has(group.id));
		const createdGroups: XfwWorkspaceGroup[] = [];
		const activeChanges: [XfwWorkspaceGroup, XfwWorkspace | null][] = [];
		const groups: XfwWorkspaceGroup[] = [];
		for (const source of sources) {
			let group = this.groupMap.get(source.id);
			if (!group) {
				group = new XfwWorkspaceGroup(source.id, this);
				this.groupMap.set(source.id, group);
				createdGroups.push(group);
			}
			group.workspaces = source.workspaceIds.flatMap(id => {
				const workspace = this.workspaceMap.get(id);
				return workspace ? [workspace] : [];
			});
			for (const workspace of group.workspaces) workspace.group = group;
			group.canCreate = source.canCreate;
			group.removableWorkspaceIds = source.removableWorkspaceIds;
			const active = source.activeWorkspace === null ? null : this.workspaceMap.get(source.activeWorkspace) ?? null;
			if (active !== group.activeWorkspace) {
				if (!createdGroups.includes(group)) activeChanges.push([group, group.activeWorkspace]);
				group.activeWorkspace = active;
			}
			groups.push(group);
		}
		for (const group of destroyedGroups) this.groupMap.delete(group.id);
		manager.groups = groups;
		for (const workspace of createdWorkspaces) manager.emit('workspace-created', workspace);
		for (const group of createdGroups) manager.emit('workspace-group-created', group);
		for (const [group, previous] of activeChanges) group.emit('active-workspace-changed', previous);
		for (const workspace of destroyedWorkspaces) manager.emit('workspace-destroyed', workspace);
		for (const group of destroyedGroups) {
			manager.emit('workspace-group-destroyed', group);
			group.dispose();
		}
		for (const workspace of destroyedWorkspaces) workspace.dispose();
	}

	override dispose(): void {
		for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
		super.dispose();
	}
}

const defaults = new WeakMap<WindowList, XfwScreen>();

// xfw_screen_get_default: one screen per WindowList, as one per GDK display.
export function xfwScreenGetDefault(services: XfwScreenServices): XfwScreen {
	let screen = defaults.get(services.windows);
	if (!screen) {
		screen = new XfwScreen(services);
		defaults.set(services.windows, screen);
	}
	return screen;
}

/** Drops the default screen of a WindowList, at application shutdown. */
export function xfwScreenReleaseDefault(windows: WindowList): void {
	defaults.get(windows)?.dispose();
	defaults.delete(windows);
}
