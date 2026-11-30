// xfdesktop src/xfdesktop-window-icon-manager.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side. The icon views are XfdesktopIconViewHandle objects the
// integrator creates per desktop (createIconView); their GtkTreeModelFilter
// over the window model lives here. XfwScreen and its workspace manager are
// the adapters in xfw-screen.ts; see that file for the backend differences
// from the frozen Broadway Xfw (real WM workspaces instead of the dummy
// single workspace).
// A second, compatibility mode keeps the pre-translation API that
// xfdesktop.worker.ts calls (getVisibleItems, moveIcon,
// clearMonitorOverride, activate) until the worker constructs the
// translated manager.
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { WindowInfo, WindowList } from '../../vgtk/platform/index.ts';
import { findProgramInPath } from '../session/xfsm-main.ts';
import { shellArgv } from '../session/guest-spawn.ts';
import { windowWithState, type WindowStateProvider } from './window-state.ts';
import { XfdesktopIconViewModelColumn, type GtkSelectionData, type GtkTargetEntry, type XfdesktopIconViewHandle, type XfdesktopIconViewHolderHandle } from './xfdesktop-icon-view-handle.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';
import {
	XfdesktopIconViewManager, XfdesktopIconViewManagerSortFlags,
	type XfdesktopContextMenu, type XfdesktopIconViewManagerProperties,
} from './xfdesktop-icon-view-manager.ts';
import type { GtkSortType } from './xfdesktop-icon-view-handle.ts';
import { GtkAccelMap, xfceGtkAccelGroupConnectActionEntries, xfceGtkAccelGroupDisconnectActionEntries, type GtkAccelGroup, type XfceGtkActionEntry } from './common/gtk-accel.ts';
import { getWindowIconManagerActions, XfdesktopWindowIconManagerActions } from './common/xfdesktop-keyboard-shortcuts.ts';
import { GtkTreeModelFilter } from './gtk-tree-model-filter.ts';
import { XfdesktopWindowIconModel, xfdesktopWindowIconModelNew, type WindowModelItem } from './xfdesktop-window-icon-model.ts';
import { xfwScreenGetDefault, type XfwMonitor, type XfwScreen, type XfwWindow, type XfwWorkspace, type XfwWorkspaceGroup } from './xfw-screen.ts';
import { MenuCallbacks, xfwWindowActionMenuNew, type MenuIconLookup, type ToggleMenuItem } from './xfw-window-action-menu.ts';

const TARGET_TEXT = 1000;

// GdkModifierType and GdkDragAction bits create_icon_view passes.
const GDK_SHIFT_MASK = 1 << 0;
const GDK_CONTROL_MASK = 1 << 2;
const GDK_BUTTON1_MASK = 1 << 8;
const GDK_ACTION_COPY = 1 << 1;

// gtk_target_list_add_text_targets (gtkselection.c 3.24) in its order. The
// guest runs in C.UTF-8, so g_get_charset is TRUE and no
// text/plain;charset=<locale> target is added.
function gtkTargetListAddTextTargets(list: GtkTargetEntry[], info: number): void {
	for (const target of ['UTF8_STRING', 'COMPOUND_TEXT', 'TEXT', 'STRING', 'text/plain;charset=utf-8', 'text/plain']) {
		list.push({ target, flags: 0, info });
	}
}

/** The XfdesktopBackdropManager call build_root_context_menu makes; its owner types it. */
export interface WindowIconManagerBackdropManager {
	canCycleBackdrop?(monitor: XfwMonitor, workspace: XfwWorkspace): boolean;
}

export interface XfdesktopWindowIconManagerProperties extends XfdesktopIconViewManagerProperties {
	/** g_object_new (XFDESKTOP_TYPE_ICON_VIEW, ...) for a desktop, view side. */
	createIconView(desktop: XfceDesktopHandle): XfdesktopIconViewHandle;
	/** xfdesktop_icon_view_holder_new; defaults to a holder whose menu parent is the icon view (Broadway). */
	createIconViewHolder?(screen: XfwScreen, desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle, accelGroup: GtkAccelGroup): XfdesktopIconViewHolderHandle;
	/** Defaults to xfw_screen_get_default over the PlatformServices. */
	xfwScreen?: XfwScreen;
	/** GTK_ICON_SIZE_MENU icons for menu items, from a cache the worker fills. */
	menuIcon?: MenuIconLookup;
	/** g_find_program_in_path, synchronous; defaults to a guest PATH lookup cached at construction. */
	findProgramInPath?(program: string): string | null;
}

interface MonitorData {
	wmanager: XfdesktopWindowIconManager;
	holder: XfdesktopIconViewHolderHandle;
	group: XfwWorkspaceGroup | null;
	// XfwWorkspace -> XfwWindow
	selectedIcons: Map<XfwWorkspace, XfwWindow>;
	iconViewSignals: number[];
}

// xfdesktop-window-icon-manager.c monitor_data_free
function monitorDataFree(mdata: MonitorData): void {
	mdata.selectedIcons.clear();
	const iconView = mdata.holder.getIconView();
	for (const id of mdata.iconViewSignals.splice(0)) iconView.disconnect(id);
	mdata.holder.destroy();
}

function defaultHolder(_screen: XfwScreen, desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle): XfdesktopIconViewHolderHandle {
	return { getDesktop: () => desktop, getIconView: () => iconView, getMenuParent: () => iconView, destroy: () => iconView.destroy() };
}

// xfce_spawn_command_line with a NULL GError: parse with
// g_shell_parse_argv and spawn; failures are dropped.
function xfceSpawnCommandLine(manager: XfdesktopWindowIconManager, commandLine: string): void {
	let argv: string[];
	try { argv = shellArgv(commandLine); } catch { return; }
	void manager.getScreen().launcher.spawn(argv).catch(() => undefined);
}

// xfdesktop-window-icon-manager.c xfce4_appfinder_launch
function xfce4AppfinderLaunch(manager: XfdesktopWindowIconManager, appfinderPath: string): void {
	const cmdline = appfinderPath + ' --collapsed';
	xfceSpawnCommandLine(manager, cmdline);
}

// xfdesktop-window-icon-manager.c xfdesktop_settings_launch
function xfdesktopSettingsLaunch(manager: XfdesktopWindowIconManager, xfdesktopSettingsPath: string): void {
	xfceSpawnCommandLine(manager, xfdesktopSettingsPath);
}

// xfdesktop-window-icon-manager.c menu_arrange_icons
function menuArrangeIcons(mdata: MonitorData): void {
	void mdata.wmanager.sortIcons('ascending', XfdesktopIconViewManagerSortFlags.None);
}

// xfdesktop-window-icon-manager.c menu_next_background
function menuNextBackground(mdata: MonitorData): void {
	// FIXME: need to handle spanning in a special way?
	const desktop = mdata.holder.getDesktop();
	desktop.cycleBackdrop();
}

// Overrides are keyed by the XfwWindow, as the object data they stand for:
// a window that closes and reopens under the same id starts without one.
type LegacyState = { windows: WindowList; provider?: WindowStateProvider; overrides: Map<XfwWindow, string> };

export class XfdesktopWindowIconManager extends XfdesktopIconViewManager {
	private model!: XfdesktopWindowIconModel;
	private readonly monitorData = new Map<XfwMonitor, MonitorData>();
	private sourceTargets: GtkTargetEntry[] = [];
	private xfwScreen!: XfwScreen;
	private readonly wimProperties?: XfdesktopWindowIconManagerProperties;
	private readonly legacy?: LegacyState;
	private readonly menuCallbacks = new MenuCallbacks('window-icon-manager');
	private readonly programs = new Map<string, string | null>();
	private readonly signals: { object: { disconnect(id: number): void }; id: number }[] = [];
	private readonly groupSignals = new Map<XfwWorkspaceGroup, number[]>();
	// WINDOW_MONITOR_OVERRIDE_KEY object data on each XfwWindow.
	private readonly monitorOverrides = new Map<XfwWindow, XfwMonitor>();
	private accelSignal = 0;
	private constructedDone = false;
	private managerDisposed = false;

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_class_init
	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_init
	// The second form is the compatibility constructor xfdesktop.worker.ts uses.
	constructor(properties: XfdesktopWindowIconManagerProperties);
	constructor(model: XfdesktopWindowIconModel, windows: WindowList, provider?: WindowStateProvider);
	constructor(first: XfdesktopWindowIconManagerProperties | XfdesktopWindowIconModel, windows?: WindowList, provider?: WindowStateProvider) {
		if (first instanceof XfdesktopWindowIconModel) {
			// The base properties are unused in this mode: constructed() never runs.
			super({ screen: undefined, desktops: [], channel: undefined, backdropManager: {}, accelGroup: undefined, dialogs: undefined } as unknown as XfdesktopIconViewManagerProperties);
			this.model = first;
			const legacy: LegacyState = { windows: windows!, provider, overrides: new Map() };
			this.legacy = legacy;
			// screen_window_closed's override cleanup; the model's screen
			// exists once its constructed() ran.
			first.connect('row-deleted', () => {
				for (const window of [...legacy.overrides.keys()]) if (window.closed) legacy.overrides.delete(window);
			});
			return;
		}
		super(first);
		this.wimProperties = first;
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_constructed
	constructed(): void {
		if (this.legacy || this.constructedDone) return;
		this.constructedDone = true;
		this.constructedBase();
		const properties = this.wimProperties!;
		this.xfwScreen = properties.xfwScreen ?? xfwScreenGetDefault(this.getScreen());
		this.primePrograms();

		accelMapChanged(this);
		// G_CONNECT_SWAPPED | G_CONNECT_AFTER
		this.accelSignal = GtkAccelMap.get().connect('changed', () => accelMapChanged(this), { after: true });

		this.sourceTargets = [];
		gtkTargetListAddTextTargets(this.sourceTargets, TARGET_TEXT);

		const screen = this.xfwScreen;
		this.track(screen, screen.connect('window-closed', (_screen, window: XfwWindow) => this.screenWindowClosed(window)));

		this.model = xfdesktopWindowIconModelNew(screen);

		for (const desktop of this.getDesktops()) this.desktopAddedImpl(desktop);

		const workspaceManager = screen.getWorkspaceManager();
		for (const group of workspaceManager.listWorkspaceGroups()) this.workspaceGroupCreated(group);
		this.track(workspaceManager, workspaceManager.connect('workspace-group-created', (_manager, group: XfwWorkspaceGroup) => this.workspaceGroupCreated(group)));
		this.track(workspaceManager, workspaceManager.connect('workspace-group-destroyed', (_manager, group: XfwWorkspaceGroup) => this.workspaceGroupDestroyed(group)));
		this.track(workspaceManager, workspaceManager.connect('workspace-destroyed', (_manager, workspace: XfwWorkspace) => this.workspaceDestroyed(workspace)));
	}

	private track(object: { disconnect(id: number): void }, id: number): void {
		this.signals.push({ object, id });
	}

	// g_find_program_in_path is synchronous; the guest PATH lookup is not,
	// so the two programs the root menu needs are looked up once up front.
	private primePrograms(): void {
		if (this.wimProperties?.findProgramInPath) return;
		const services = this.getScreen();
		for (const program of ['xfce4-appfinder', 'xfdesktop-settings']) {
			this.programs.set(program, null);
			void findProgramInPath(program, services.env, services.fs).then(path => this.programs.set(program, path ?? null), () => undefined);
		}
	}

	private findProgram(program: string): string | null {
		return this.wimProperties?.findProgramInPath ? this.wimProperties.findProgramInPath(program) : this.programs.get(program) ?? null;
	}

	/** The XfwMonitor of an XfceDesktop (xfce_desktop_get_monitor). */
	private desktopMonitor(desktop: XfceDesktopHandle): XfwMonitor {
		return this.xfwScreen.monitorForInfo(desktop.getMonitor());
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_finalize
	finalize(): void {
		this.dispose();
	}

	override dispose(): void {
		if (this.managerDisposed) return;
		this.managerDisposed = true;
		if (this.legacy) {
			this.legacy.overrides.clear();
			return;
		}
		GtkAccelMap.get().disconnect(this.accelSignal);
		const actions = getWindowIconManagerActions(windowIconManagerActionFixup);
		xfceGtkAccelGroupDisconnectActionEntries(this.getAccelGroup(), actions);
		for (const { object, id } of this.signals.splice(0)) object.disconnect(id);
		for (const [group, ids] of this.groupSignals) for (const id of ids) group.disconnect(id);
		this.groupSignals.clear();
		for (const mdata of this.monitorData.values()) monitorDataFree(mdata);
		this.monitorData.clear();
		this.model?.finalize();
		this.sourceTargets = [];
		this.menuCallbacks.clear();
		this.monitorOverrides.clear();
		super.dispose();
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_desktop_added
	protected desktopAddedImpl(desktop: XfceDesktopHandle): void {
		this.createIconView(desktop);
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_desktop_removed
	protected desktopRemovedImpl(desktop: XfceDesktopHandle): void {
		const monitor = this.desktopMonitor(desktop);
		const mdata = this.monitorData.get(monitor);
		if (mdata) {
			this.monitorData.delete(monitor);
			monitorDataFree(mdata);
		}
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_get_focused_desktop
	// The icon view's toplevel is its desktop window.
	protected getFocusedDesktopImpl(): XfceDesktopHandle | null {
		for (const mdata of this.monitorData.values()) {
			if (mdata.holder.getDesktop().hasToplevelFocus()) return mdata.holder.getDesktop();
		}
		return null;
	}

	// xfdesktop-window-icon-manager.c add_menu_item
	// xfdesktop_menu_create_menu_item_with_mnemonic with a GTK_ICON_SIZE_MENU image.
	private addMenuItem(menu: ToggleMenuItem[], label: string, iconNames: readonly string[], callback: () => void): ToggleMenuItem {
		const icon = this.wimProperties?.menuIcon?.(iconNames);
		const mi: ToggleMenuItem = { kind: 'item', label, useUnderline: true, action: this.menuCallbacks.add(callback) };
		if (typeof icon === 'string') mi.url = icon;
		else if (icon) {
			mi.url = icon.url;
			mi.symbolic = icon.symbolic;
		}
		menu.push(mi);
		return mi;
	}

	// xfdesktop-window-icon-manager.c build_root_context_menu
	// gtk_menu_set_reserve_toggle_size (FALSE) has no description field: no
	// item in this menu has a toggle.
	private buildRootContextMenu(mdata: MonitorData): ToggleMenuItem[] {
		const menu: ToggleMenuItem[] = [];

		const appfinderPath = this.findProgram('xfce4-appfinder');
		if (appfinderPath !== null) {
			this.addMenuItem(menu, '_Run Program...', ['org.xfce.appfinder', 'system-run'], () => xfce4AppfinderLaunch(this, appfinderPath));
			menu.push({ kind: 'separator' });
		}

		this.addMenuItem(menu, 'Arrange Desktop _Icons', ['view-sort-ascending'], () => menuArrangeIcons(mdata));

		const monitor = this.desktopMonitor(mdata.holder.getDesktop());
		const workspace = xfdesktopFindActiveWorkspaceOnMonitor(this.xfwScreen, monitor);
		const backdropManager = this.getBackdropManager() as WindowIconManagerBackdropManager;
		if (monitor !== null
			&& workspace !== null
			&& backdropManager.canCycleBackdrop?.(monitor, workspace) === true) {
			this.addMenuItem(menu, '_Next Background', ['go-next'], () => menuNextBackground(mdata));
		}

		const xfdesktopSettingsPath = this.findProgram('xfdesktop-settings');
		if (xfdesktopSettingsPath !== null) {
			menu.push({ kind: 'separator' });
			this.addMenuItem(menu, 'Desktop _Settings...', ['preferences-desktop-wallpaper'], () => xfdesktopSettingsLaunch(this, xfdesktopSettingsPath));
		}

		return menu;
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_get_context_menu
	// A new menu replaces the previous one, as the view shows one at a time.
	protected getContextMenuImpl(desktop: XfceDesktopHandle, _popupX: number, _popupY: number): XfdesktopContextMenu | null {
		for (const mdata of this.monitorData.values()) {
			const aDesktop = mdata.holder.getDesktop();
			if (aDesktop === desktop) {
				const iconView = mdata.holder.getIconView();
				const selected = iconView.getSelectedItems();
				const window = this.windowForFilterPath(mdata, selected[0] ?? null);

				this.menuCallbacks.clear();
				let menu: ToggleMenuItem[];
				if (window !== null) {
					menu = xfwWindowActionMenuNew(window, this.xfwScreen.getWorkspaceManager(), this.menuCallbacks, this.wimProperties?.menuIcon);
				} else {
					menu = this.buildRootContextMenu(mdata);
				}

				const menuParent = mdata.holder.getMenuParent();
				return { items: menu, menuParent: menuParent?.monitorId ?? null };
			}
		}
		return null;
	}

	/** The "activate" signal of an item in the last context menu. */
	menuItemActivated(action: string): boolean {
		return this.menuCallbacks.activate(action);
	}

	// xfdesktop-window-icon-manager.c find_active_monitor_data
	private findActiveMonitorData(): MonitorData | null {
		for (const mdata of this.monitorData.values()) {
			if (mdata.holder.getDesktop().hasToplevelFocus()) return mdata;
		}
		return null;
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_activate_icons
	activateIcons(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata !== null) this.iconViewIconActivated(mdata.holder.getIconView(), mdata);
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_toggle_cursor_icon
	toggleCursorIcon(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata !== null) {
			const iconView = mdata.holder.getIconView();
			iconView.toggleCursor();
		}
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_unselect_all_icons
	unselectAllIcons(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata !== null) mdata.holder.getIconView().unselectAll();
	}

	// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_sort_icons
	protected sortIconsImpl(sortType: GtkSortType, flags: XfdesktopIconViewManagerSortFlags): void {
		const sortAll = (flags & XfdesktopIconViewManagerSortFlags.AllDesktops) !== 0;
		for (const mdata of this.monitorData.values()) {
			const desktop = mdata.holder.getDesktop();
			if (sortAll || desktop.isActive()) {
				const iconView = mdata.holder.getIconView();
				iconView.sortIcons(sortType);
				if (!sortAll) break;
			}
		}
	}

	private filterOf(mdata: MonitorData): GtkTreeModelFilter<XfdesktopWindowIconModel> | null {
		const model = mdata.holder.getIconView().getModel();
		return model instanceof GtkTreeModelFilter ? model as GtkTreeModelFilter<XfdesktopWindowIconModel> : null;
	}

	// xfdesktop-window-icon-manager.c window_for_filter_path
	private windowForFilterPath(mdata: MonitorData, filtPath: string | null): XfwWindow | null {
		if (filtPath !== null) {
			const filter = this.filterOf(mdata);
			if (filter !== null && filter.getIter(filtPath)) {
				const realIter = filter.convertIterToChildIter(filtPath);
				return this.model.getWindow(realIter) ?? null;
			}
		}
		return null;
	}

	// xfdesktop-window-icon-manager.c icon_view_icon_selection_changed
	private iconViewIconSelectionChanged(iconView: XfdesktopIconViewHandle, mdata: MonitorData): void {
		const activeWorkspace = mdata.group !== null ? mdata.group.getActiveWorkspace() : null;
		if (activeWorkspace !== null) {
			const selected = iconView.getSelectedItems();
			const window = this.windowForFilterPath(mdata, selected.length ? selected[0] : null);
			if (window !== null) mdata.selectedIcons.set(activeWorkspace, window);
			else mdata.selectedIcons.delete(activeWorkspace);
		}
	}

	// xfdesktop-window-icon-manager.c icon_view_icon_activated
	// gtk_get_current_event_device and _time have no worker counterpart:
	// the seat is NULL and the time GDK_CURRENT_TIME.
	private iconViewIconActivated(iconView: XfdesktopIconViewHandle, mdata: MonitorData): void {
		const selected = iconView.getSelectedItems();
		const window = this.windowForFilterPath(mdata, selected.length ? selected[0] : null);
		if (window !== null) {
			const seat = null;
			void window.activate(seat, 0).catch(() => undefined);
		}
	}

	// xfdesktop-window-icon-manager.c window_clear_monitor_override
	private readonly windowClearMonitorOverride = (data: unknown): void => {
		this.monitorOverrides.delete(data as XfwWindow);
	};

	// xfdesktop-window-icon-manager.c icon_view_icon_moved
	private iconViewIconMoved(iconView: XfdesktopIconViewHandle, sourceIconView: XfdesktopIconViewHandle, sourceIter: string, row: number, col: number, mdata: MonitorData): void {
		const filter = this.filterOf(mdata);
		const realIter = filter ? filter.convertIterToChildIter(sourceIter) : sourceIter;

		const window = this.model.getWindow(realIter);
		if (window !== undefined && iconView !== sourceIconView) {
			const monitor = this.desktopMonitor(mdata.holder.getDesktop());
			const hasOverride = this.monitorOverrides.get(window) !== undefined;

			// Upstream drops the weak ref on the destination monitor, not the
			// one the override names; kept as written.
			if (hasOverride) monitor.weakUnref(this.windowClearMonitorOverride, window);

			if (window.getMonitors().includes(monitor)) {
				this.monitorOverrides.delete(window);
			} else {
				this.monitorOverrides.set(window, monitor);
				monitor.weakRef(this.windowClearMonitorOverride, window);
			}
		}

		this.model.setPosition(realIter, row, col);
		this.model.rowChanged(realIter);
	}

	// xfdesktop-window-icon-manager.c icon_view_drag_data_get
	private iconViewDragDataGet(iconView: XfdesktopIconViewHandle, _context: unknown, data: GtkSelectionData, info: number, _time: number, mdata: MonitorData): void {
		if (info === TARGET_TEXT) {
			const selected = iconView.getSelectedItems();
			const window = this.windowForFilterPath(mdata, selected.length ? selected[0] : null);
			if (window !== null) {
				const name = window.getName();
				if (name != null && name !== '') data.setText(name, new TextEncoder().encode(name).length);
			}
		}
	}

	// xfdesktop-window-icon-manager.c filter_visible_func
	private filterVisibleFunc(model: XfdesktopWindowIconModel, iter: string, mdata: MonitorData): boolean {
		const window = model.getWindow(iter);
		if (window === undefined) {
			console.warn('filter_visible_func: assertion \'window != NULL\' failed');
			return false;
		}
		if (mdata.group !== null) {
			const activeWorkspace = mdata.group.getActiveWorkspace();
			const windowWorkspace = window.getWorkspace();

			const desktop = mdata.holder.getDesktop();
			const desktopMonitor = this.desktopMonitor(desktop);
			const monitorOverride = this.monitorOverrides.get(window) ?? null;

			const visible = !window.isSkipTasklist()
				&& window.isMinimized()
				&& (windowWorkspace === activeWorkspace || window.isPinned())
				&& (
					(monitorOverride !== null && monitorOverride === desktopMonitor)
					|| (monitorOverride === null && window.getMonitors().includes(desktopMonitor))
				);
			return visible;
		}
		return false;
	}

	// xfdesktop-window-icon-manager.c find_workspace_group_for_monitor
	private findWorkspaceGroupForMonitor(monitor: XfwMonitor): XfwWorkspaceGroup | null {
		const workspaceManager = this.xfwScreen.getWorkspaceManager();
		for (const group of workspaceManager.listWorkspaceGroups()) {
			if (group.getMonitors().includes(monitor)) return group;
		}
		return null;
	}

	// xfdesktop-window-icon-manager.c create_icon_view
	private createIconView(desktop: XfceDesktopHandle): void {
		const screen = this.xfwScreen;
		const properties = this.wimProperties!;

		const mdata: MonitorData = {
			wmanager: this,
			selectedIcons: new Map(),
			group: this.findWorkspaceGroupForMonitor(this.desktopMonitor(desktop)),
			holder: undefined as unknown as XfdesktopIconViewHolderHandle,
			iconViewSignals: [],
		};

		// "screen" and "channel" are the handle's own construction.
		const iconView = properties.createIconView(desktop);
		iconView.setPixbufColumn(XfdesktopIconViewModelColumn.Image);
		iconView.setIconOpacityColumn(XfdesktopIconViewModelColumn.ImageOpacity);
		iconView.setTextColumn(XfdesktopIconViewModelColumn.Label);
		iconView.setSearchColumn(XfdesktopIconViewModelColumn.Label);
		iconView.setTooltipIconColumn(XfdesktopIconViewModelColumn.TooltipImage);
		iconView.setTooltipTextColumn(XfdesktopIconViewModelColumn.TooltipText);
		iconView.setRowColumn(XfdesktopIconViewModelColumn.Row);
		iconView.setColColumn(XfdesktopIconViewModelColumn.Col);
		iconView.setSelectionMode('single');

		const targets = this.sourceTargets.map(target => ({ ...target }));
		iconView.enableDragSource(GDK_SHIFT_MASK | GDK_CONTROL_MASK | GDK_BUTTON1_MASK, targets, GDK_ACTION_COPY);

		mdata.iconViewSignals.push(
			iconView.connect('icon-selection-changed', () => this.iconViewIconSelectionChanged(iconView, mdata)),
			iconView.connect('icon-activated', () => this.iconViewIconActivated(iconView, mdata)),
			iconView.connect('icon-moved', (_view, sourceIconView: XfdesktopIconViewHandle, sourceIter: string, row: number, col: number) =>
				this.iconViewIconMoved(iconView, sourceIconView, sourceIter, row, col, mdata)),
			// DnD source signals
			iconView.connect('drag-data-get', (_view, context: unknown, data: GtkSelectionData, info: number, time: number) =>
				this.iconViewDragDataGet(iconView, context, data, info, time, mdata)),
		);

		const accelGroup = this.getAccelGroup();
		mdata.holder = (properties.createIconViewHolder ?? defaultHolder)(screen, desktop, iconView, accelGroup);
		if (mdata.group !== null) this.refreshWorkspaceGroupMonitors(mdata.group);

		const filter = new GtkTreeModelFilter(this.model);
		filter.setVisibleFunc((model, iter) => this.filterVisibleFunc(model, iter, mdata));
		iconView.setModel(filter);

		this.monitorData.set(this.desktopMonitor(desktop), mdata);
	}

	// xfdesktop-window-icon-manager.c refilter_model
	private refilterModel(mdata: MonitorData): void {
		const iconView = mdata.holder.getIconView();
		const filter = this.filterOf(mdata);
		// gtk_tree_model_refilter() is usually what we'd go for, but that can
		// remove and add windows in any order, even interleaved, which can mess up
		// their positions.  Instead, we'll unset the model, refilter, and reset
		// it, which will remove everything, and then re-add only the ones we want.
		iconView.setModel(null);
		filter?.refilter();
		iconView.setModel(filter);
	}

	// xfdesktop-window-icon-manager.c workspace_group_monitor_added
	private workspaceGroupMonitorAdded(group: XfwWorkspaceGroup, monitor: XfwMonitor): void {
		const mdata = this.monitorData.get(monitor);
		if (mdata !== undefined) {
			mdata.group = group;
			this.refilterModel(mdata);
		}
	}

	// xfdesktop-window-icon-manager.c workspace_group_monitor_removed
	private workspaceGroupMonitorRemoved(_group: XfwWorkspaceGroup, monitor: XfwMonitor): void {
		const mdata = this.monitorData.get(monitor);
		if (mdata !== undefined) {
			mdata.group = null;
			this.refilterModel(mdata);
		}
	}

	// xfdesktop-window-icon-manager.c workspace_group_active_workspace_changed
	private workspaceGroupActiveWorkspaceChanged(group: XfwWorkspaceGroup, _previouslyActiveWorkspace: XfwWorkspace | null): void {
		for (const monitor of group.getMonitors()) {
			const mdata = this.monitorData.get(monitor);
			if (mdata !== undefined) {
				this.refilterModel(mdata);

				const activeWorkspace = group.getActiveWorkspace();
				const selectedWindow = activeWorkspace !== null ? mdata.selectedIcons.get(activeWorkspace) : undefined;
				if (selectedWindow !== undefined) {
					const realIter = this.model.getWindowIter(selectedWindow);
					if (realIter !== undefined) {
						const iconView = mdata.holder.getIconView();
						const filter = this.filterOf(mdata);
						const filtIter = filter?.convertChildIterToIter(realIter) ?? null;
						if (filtIter !== null) iconView.selectItem(filtIter);
					}
				}
			}
		}
	}

	// xfdesktop-window-icon-manager.c screen_window_closed
	private screenWindowClosed(window: XfwWindow): void {
		const monitor = this.monitorOverrides.get(window);
		if (monitor !== undefined) {
			monitor.weakUnref(this.windowClearMonitorOverride, window);
			this.monitorOverrides.delete(window);
		}

		for (const mdata of this.monitorData.values()) {
			for (const [workspace, aWindow] of [...mdata.selectedIcons]) {
				if (aWindow === window) mdata.selectedIcons.delete(workspace);
			}
		}
	}

	// xfdesktop-window-icon-manager.c refresh_workspace_group_monitors
	private refreshWorkspaceGroupMonitors(group: XfwWorkspaceGroup): void {
		for (const monitor of group.getMonitors()) this.workspaceGroupMonitorAdded(group, monitor);
	}

	// xfdesktop-window-icon-manager.c workspace_group_created
	private workspaceGroupCreated(group: XfwWorkspaceGroup): void {
		this.refreshWorkspaceGroupMonitors(group);

		const ids = this.groupSignals.get(group) ?? [];
		ids.push(
			group.connect('monitor-added', (_group, monitor: XfwMonitor) => this.workspaceGroupMonitorAdded(group, monitor)),
			group.connect('monitor-removed', (_group, monitor: XfwMonitor) => this.workspaceGroupMonitorRemoved(group, monitor)),
			group.connect('active-workspace-changed', (_group, previous: XfwWorkspace | null) => this.workspaceGroupActiveWorkspaceChanged(group, previous)),
		);
		this.groupSignals.set(group, ids);
	}

	// xfdesktop-window-icon-manager.c workspace_group_destroyed
	// Its handlers stay connected, as upstream disconnects them only at
	// finalize; the destroyed group never emits again.
	private workspaceGroupDestroyed(group: XfwWorkspaceGroup): void {
		for (const mdata of this.monitorData.values()) {
			if (mdata.group === group) mdata.group = null;
		}
	}

	// xfdesktop-window-icon-manager.c workspace_destroyed
	private workspaceDestroyed(workspace: XfwWorkspace): void {
		for (const mdata of this.monitorData.values()) mdata.selectedIcons.delete(workspace);
	}

	// xfdesktop-window-icon-manager.c window_icon_manager_action_unminimize
	actionUnminimize(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata !== null) {
			const iconView = mdata.holder.getIconView();
			const selected = iconView.getSelectedItems();
			const window = this.windowForFilterPath(mdata, selected.length ? selected[0] : null);
			if (window !== null) void window.setMinimized(false).catch(() => undefined);
		}
	}

	// xfdesktop-window-icon-manager.c window_icon_manager_action_close
	actionClose(): void {
		const mdata = this.findActiveMonitorData();
		if (mdata !== null) {
			const iconView = mdata.holder.getIconView();
			const selected = iconView.getSelectedItems();
			const window = this.windowForFilterPath(mdata, selected.length ? selected[0] : null);
			// GDK_CURRENT_TIME
			if (window !== null) void window.close(0).catch(() => undefined);
		}
	}

	// Compatibility API for xfdesktop.worker.ts, kept until the worker
	// constructs the translated manager. It applies filter_visible_func's
	// rules to a display monitor, with Xfw monitor membership as the window
	// geometry intersecting the monitor (xfw-window-broadway.c
	// window_compute_monitors) and the WindowList workspace as the active one.

	private legacyVisible(window: WindowInfo, monitor: MonitorInfo): boolean {
		const legacy = this.legacy!;
		const merged = windowWithState(window, legacy.provider);
		const activeWorkspace = legacy.windows.getWorkspace();
		const xfwWindow = this.model.getXfwWindow(window.id);
		const override = xfwWindow ? legacy.overrides.get(xfwWindow) : undefined;
		const onMonitor = override !== undefined ? override === monitor.id : legacyIntersects(merged, monitor);
		return !merged.skipTaskbar && merged.minimized && (merged.workspace === activeWorkspace || merged.sticky) && onMonitor;
	}

	/** Rows filter_visible_func keeps on one monitor, in model order. */
	getVisibleItems(monitor: MonitorInfo): WindowModelItem[] {
		if (!this.legacy) {
			const mdata = [...this.monitorData.entries()].find(([xfwMonitor]) => xfwMonitor.id === monitor.id)?.[1];
			const filter = mdata ? this.filterOf(mdata) : null;
			return filter ? filter.keys().map(iter => this.model.getItem(iter)!) : [];
		}
		return this.model.getItems().filter(item => this.legacyVisible(item.window, monitor));
	}

	/** Drops monitor overrides naming a removed monitor (the monitor's weak ref). */
	clearMonitorOverride(monitorId: string): void {
		if (!this.legacy) return;
		for (const [window, override] of [...this.legacy.overrides]) if (override === monitorId) this.legacy.overrides.delete(window);
	}

	/** icon_view_icon_moved for the worker's drop path. */
	moveIcon(id: string, monitor: MonitorInfo | string, row: number, col: number, sourceMonitorId?: string): void {
		if (!this.legacy) return;
		const xfwWindow = this.model.getXfwWindow(id);
		if (!xfwWindow) return;
		const window = xfwWindow.getInfo();
		const monitorId = typeof monitor === 'string' ? monitor : monitor.id;
		if (sourceMonitorId !== monitorId) {
			if (typeof monitor !== 'string' && legacyIntersects(window, monitor)) this.legacy.overrides.delete(xfwWindow);
			else this.legacy.overrides.set(xfwWindow, monitorId);
		}
		this.model.setPosition(id, row, col);
	}

	/** icon_view_icon_activated for one icon. */
	async activate(id: string): Promise<void> {
		if (!this.model.getWindow(id)) return;
		const windows = this.legacy?.windows ?? this.xfwScreen.windows;
		// The pre-translation behavior: unminimize, then activate.
		await windows.unminimize(id);
		await windows.activate(id);
	}
}

function legacyIntersects(window: WindowInfo, monitor: MonitorInfo): boolean {
	return window.x < monitor.x + monitor.width && window.x + window.width > monitor.x
		&& window.y < monitor.y + monitor.height && window.y + window.height > monitor.y;
}

// common/xfdesktop-common.c xfdesktop_find_active_workspace_on_monitor
export function xfdesktopFindActiveWorkspaceOnMonitor(screen: XfwScreen, monitor: XfwMonitor | null): XfwWorkspace | null {
	const workspaceManager = screen.getWorkspaceManager();
	if (monitor !== null) {
		for (const group of workspaceManager.listWorkspaceGroups()) {
			if (group.getMonitors().includes(monitor)) return group.getActiveWorkspace();
		}
	}
	return null;
}

// xfdesktop-window-icon-manager.c window_icon_manager_action_unminimize (callback)
function windowIconManagerActionUnminimize(wmanager: unknown): void {
	(wmanager as XfdesktopWindowIconManager).actionUnminimize();
}

// xfdesktop-window-icon-manager.c window_icon_manager_action_close (callback)
function windowIconManagerActionClose(wmanager: unknown): void {
	(wmanager as XfdesktopWindowIconManager).actionClose();
}

// xfdesktop-window-icon-manager.c window_icon_manager_action_fixup
export function windowIconManagerActionFixup(entry: XfceGtkActionEntry): void {
	switch (entry.id) {
		case XfdesktopWindowIconManagerActions.Unminimize:
			entry.callback = windowIconManagerActionUnminimize;
			break;
		case XfdesktopWindowIconManagerActions.Close:
			entry.callback = windowIconManagerActionClose;
			break;
		default:
			throw Error('g_assert_not_reached: window icon manager action ' + entry.id);
	}
}

// xfdesktop-window-icon-manager.c accel_map_changed
function accelMapChanged(wmanager: XfdesktopWindowIconManager): void {
	const actions = getWindowIconManagerActions(windowIconManagerActionFixup);
	const accelGroup = wmanager.getAccelGroup();
	xfceGtkAccelGroupDisconnectActionEntries(accelGroup, actions);
	xfceGtkAccelGroupConnectActionEntries(accelGroup, actions, wmanager);
}

// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_new
export function xfdesktopWindowIconManagerNew(properties: XfdesktopWindowIconManagerProperties): XfdesktopIconViewManager {
	const manager = new XfdesktopWindowIconManager(properties);
	manager.constructed();
	return manager;
}
