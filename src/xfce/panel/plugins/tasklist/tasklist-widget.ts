// xfce4-panel e801d6e2, plugins/tasklist/tasklist-widget.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// XfceTasklist without its GtkContainer: the window and group children, their
// order, visibility, labels, icons, blinking and every action. The view
// (tasklist.view.ts) owns the GTK buttons, menus, allocation and the overflow
// arrow; tasklist-layout.ts holds the size request and allocation maths.
// The wasm panel is built without ENABLE_X11 (meson finds no gdk-x11-3.0), so
// WINDOWING_IS_X11 () is FALSE and the wireframe code is compiled out.
import { XfwScreen, XfwWindow, XfwApplication, XfwWindowState, XfwWindowCapabilities, type SignalHandler } from './tasklist-xfw.ts';
import type { PanelProperties } from '../../panel-application.ts';

const WINDOWING_IS_X11 = false;

export const ChildType = { Window: 0, Group: 1, OverflowMenu: 2, GroupMenu: 3 } as const;
export const SortOrder = { Timestamp: 0, GroupTimestamp: 1, Title: 2, GroupTitle: 3, Dnd: 4 } as const;
export const MiddleClick = { Nothing: 0, CloseWindow: 1, MinimizeWindow: 2, NewInstance: 3 } as const;
export const MONITORS_TO_INCLUDE_ALL = 'all';
export const MONITORS_TO_INCLUDE_PANEL = 'panel-monitor';

// style property defaults (class_init); a theme can override them with
// -XfceTasklist-* properties, which the vgtk theme engine does not expose
export const DEFAULT_MAX_BUTTON_LENGTH = 200;
export const DEFAULT_MIN_BUTTON_LENGTH = DEFAULT_MAX_BUTTON_LENGTH;
export const DEFAULT_MAX_BUTTON_SIZE = 32;
export const DEFAULT_MINIMIZED_ICON_LUCENCY = 50;
export const DEFAULT_MENU_MAX_WIDTH_CHARS = 24;
const MAX_MAX_BUTTON_LENGTH = 0x7fffffff;
const XFCE_PANEL_PLUGIN_ICON_PADDING = 4;
// xfce-arrow-button.c
export const MAX_BLINKING_COUNT = 16;
export const BLINK_INTERVAL = 500;

// unique_id_counter is static in xfce_tasklist_button_new
let uniqueIdCounter = 0;
const G_MAXUINT = 0xffffffff;

export interface TasklistIcon { url?: string; name?: string; size: number }

export interface TasklistChild {
	key: string;
	type: number;
	uniqueId: number;
	lastFocused: number;
	windows: TasklistChild[];
	nWindows: number;
	window: XfwWindow | null;
	app: XfwApplication | null;
	// gtk_widget_get_visible (child->button)
	visible: boolean;
	// the toggle button state
	active: boolean;
	relief: 'normal' | 'none';
	// XfceArrowButton blinking: the timeout, its counter, the
	// suggested-action class it toggles and the relief it overrides
	blinkTimer: unknown;
	blinkCounter: number;
	suggested: boolean;
	savedRelief: 'normal' | 'none';
	label: string;
	labelHidden: boolean;
	tooltip: string | null;
	icon: TasklistIcon | null;
	iconMinimized: boolean;
	// the group button connected to this window button's notify::visible
	// and destroy signals
	group: TasklistChild | null;
	destroyed: boolean;
}

export interface TasklistTimers {
	start(callback: () => void, ms: number): unknown;
	stop(handle: unknown): void;
}

export interface TasklistHost {
	queueResize(): void;
	// xfce_panel_plugin_get_icon_size
	iconSize(): number;
	// index of the monitor the panel window is on (tasklist_get_monitor)
	panelMonitor(): number;
	// gdk_display_get_n_monitors
	nMonitors(): number;
	// "/proc/<pid>/exe" when it exists, null when not, undefined until known
	instancePath(pid: number): string | null | undefined;
	spawn(commandLine: string): Promise<void>;
	showError(primary: string, secondary: string): void;
	timers: TasklistTimers;
	idle(callback: () => void): void;
	// g_get_real_time
	now(): number;
}

// the state a view needs for one child
export interface TasklistButtonState {
	key: string;
	type: number;
	visible: boolean;
	active: boolean;
	relief: 'normal' | 'none';
	suggested: boolean;
	label: string;
	labelHidden: boolean;
	tooltip: string | null;
	icon: TasklistIcon | null;
	iconMinimized: boolean;
	lastFocused: number;
	nWindows: number;
	// group: keys of its windows in group order
	windows: string[];
	windowId?: string;
	// xfw state and capabilities for the action menu and proxy markup
	state: number;
	capabilities: number;
	workspace: number | null;
	// "Launch New Instance" is offered
	canLaunch: boolean;
}

export interface TasklistState {
	buttons: TasklistButtonState[];
	showLabels: boolean;
	relief: 'normal' | 'none';
	showHandle: boolean;
	showTooltips: boolean;
	sortOrder: number;
	middleClick: number;
	grouping: boolean;
	maxButtonLength: number;
	minButtonLength: number;
	maxButtonSize: number;
	minimizedIconLucency: number;
	menuMaxWidthChars: number;
	// xfce_panel_plugin_block_autohide holds from blinking buttons
	autohideBlocks: number;
	workspaces: { id: number; name: string }[];
}

// strcasecmp: ASCII case folding, byte order
export function strcasecmp(a: string, b: string): number {
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		let x = a.charCodeAt(i), y = b.charCodeAt(i);
		if (x >= 65 && x <= 90) x += 32;
		if (y >= 65 && y <= 90) y += 32;
		if (x !== y) return x - y;
	}
	return a.length - b.length;
}

// g_list_insert_sorted_with_data: before the first element that does not
// compare greater
function insertSorted<T>(list: T[], item: T, compare: (a: T, b: T) => number): void {
	let i = 0;
	while (i < list.length && compare(item, list[i]) > 0) i++;
	list.splice(i, 0, item);
}

// xfce_tasklist_app_get_name
export function appGetName(app: XfwApplication): string {
	const name = app.getName();
	return name ? name : app.getClassId();
}

const bool = (value: unknown, fallback: boolean): boolean => {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value !== 0;
	return fallback;
};
const uint = (value: unknown, fallback: number, min: number, max: number): number =>
	typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;

// the bound properties of tasklist_plugin_construct with their pspec defaults
export const tasklistProperties = [
	'show-labels', 'grouping', 'include-all-workspaces', 'monitors-to-include', 'flat-buttons',
	'switch-workspace-on-unminimize', 'show-only-minimized', 'show-wireframes', 'show-handle',
	'show-tooltips', 'sort-order', 'window-scrolling', 'wrap-windows', 'include-all-blinking',
	'middle-click', 'label-decorations',
] as const;

export class TasklistWidget {
	locked = 0;
	screen: XfwScreen | null = null;
	windows: TasklistChild[] = [];
	skippedWindows: XfwWindow[] = [];
	apps: Map<XfwApplication, TasklistChild> | null = null;
	showLabels = true;
	size = 0;
	mode = 0;
	buttonRelief: 'normal' | 'none' = 'normal';
	allWorkspaces = !WINDOWING_IS_X11;
	switchWorkspace = WINDOWING_IS_X11;
	onlyMinimized = false;
	nrows = 1;
	windowScrolling = true;
	wrapWindows = false;
	allBlinking = true;
	middleClick: number = MiddleClick.Nothing;
	labelDecorations = false;
	nMonitors = 0;
	monitorsToInclude = MONITORS_TO_INCLUDE_ALL;
	showWireframes = false;
	updateMonitorGeometryId = false;
	grouping = false;
	sortOrder: number = SortOrder.GroupTimestamp;
	showHandle = true;
	showTooltips = true;
	maxButtonLength = DEFAULT_MAX_BUTTON_LENGTH;
	minButtonLength = DEFAULT_MIN_BUTTON_LENGTH;
	maxButtonSize = DEFAULT_MAX_BUTTON_SIZE;
	minimizedIconLucency = DEFAULT_MINIMIZED_ICON_LUCENCY;
	menuMaxWidthChars = DEFAULT_MENU_MAX_WIDTH_CHARS;
	autohideBlocks = 0;

	// xfce_tasklist_init; the arrow button lives in the view
	constructor(private readonly xfwScreen: XfwScreen, readonly host: TasklistHost) {}

	// xfce_tasklist_get_property
	getProperty(name: string): boolean | number | string | undefined {
		switch (name) {
			case 'grouping': return this.grouping;
			case 'include-all-workspaces': return this.allWorkspaces;
			case 'monitors-to-include': return this.monitorsToInclude;
			case 'flat-buttons': return this.buttonRelief === 'none';
			case 'switch-workspace-on-unminimize': return this.switchWorkspace;
			case 'show-labels': return this.showLabels;
			case 'show-only-minimized': return this.onlyMinimized;
			case 'show-wireframes': return this.showWireframes;
			case 'show-handle': return this.showHandle;
			case 'show-tooltips': return this.showTooltips;
			case 'sort-order': return this.sortOrder;
			case 'window-scrolling': return this.windowScrolling;
			case 'wrap-windows': return this.wrapWindows;
			case 'include-all-blinking': return this.allBlinking;
			case 'middle-click': return this.middleClick;
			case 'label-decorations': return this.labelDecorations;
		}
		return undefined;
	}

	// xfce_tasklist_set_property; an absent value takes the pspec default,
	// as an xfconf binding does when its property is reset
	setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'grouping': this.setGrouping(bool(value, false)); break;
			case 'include-all-workspaces': this.setIncludeAllWorkspaces(!WINDOWING_IS_X11 || bool(value, false)); break;
			case 'monitors-to-include': this.setMonitorsToInclude(typeof value === 'string' ? value : MONITORS_TO_INCLUDE_ALL); break;
			case 'flat-buttons': this.setButtonRelief(bool(value, false) ? 'none' : 'normal'); break;
			case 'show-labels': this.setShowLabels(bool(value, true)); break;
			case 'switch-workspace-on-unminimize': this.switchWorkspace = WINDOWING_IS_X11 && bool(value, true); break;
			case 'show-only-minimized': this.setShowOnlyMinimized(bool(value, false)); break;
			case 'show-wireframes': this.setShowWireframes(WINDOWING_IS_X11 && bool(value, false)); break;
			case 'show-handle': this.showHandle = bool(value, true); break;
			case 'show-tooltips': this.showTooltips = bool(value, true); break;
			case 'sort-order': {
				const sortOrder = uint(value, SortOrder.GroupTimestamp, SortOrder.Timestamp, SortOrder.Dnd);
				if (this.sortOrder !== sortOrder) {
					this.sortOrder = sortOrder;
					this.sort(true);
				}
				break;
			}
			case 'window-scrolling': this.windowScrolling = bool(value, true); break;
			case 'wrap-windows': this.wrapWindows = bool(value, false); break;
			case 'include-all-blinking': this.allBlinking = bool(value, true); break;
			case 'middle-click': this.middleClick = uint(value, MiddleClick.Nothing, MiddleClick.Nothing, MiddleClick.NewInstance); break;
			case 'label-decorations': this.setLabelDecorations(bool(value, false)); break;
		}
		this.host.queueResize();
	}

	// panel_properties_bind over the plugin's xfconf base
	setProperties(properties: PanelProperties): void {
		for (const name of tasklistProperties) this.setProperty(name, properties[name]);
	}

	// xfce_tasklist_finalize: pending timeouts stop
	finalize(): void {
		for (const child of this.windows) this.blinkStop(child);
	}

	// xfce_tasklist_style_updated: CLAMP and the min/max swap guard
	styleUpdated(style: { maxButtonLength?: number; minButtonLength?: number; maxButtonSize?: number; minimizedIconLucency?: number; menuMaxWidthChars?: number }): void {
		let maxButtonLength = Math.max(-1, style.maxButtonLength ?? DEFAULT_MAX_BUTTON_LENGTH);
		const minButtonLength = Math.max(0, style.minButtonLength ?? DEFAULT_MIN_BUTTON_LENGTH);
		this.maxButtonSize = Math.max(-1, style.maxButtonSize ?? DEFAULT_MAX_BUTTON_SIZE);
		this.minimizedIconLucency = Math.min(100, Math.max(0, style.minimizedIconLucency ?? DEFAULT_MINIMIZED_ICON_LUCENCY));
		this.menuMaxWidthChars = Math.max(-1, style.menuMaxWidthChars ?? DEFAULT_MENU_MAX_WIDTH_CHARS);
		if (maxButtonLength === -1) maxButtonLength = MAX_MAX_BUTTON_LENGTH;
		this.maxButtonLength = Math.max(minButtonLength, maxButtonLength);
		this.minButtonLength = Math.min(minButtonLength, maxButtonLength);
		if (this.maxButtonSize === -1) this.maxButtonSize = MAX_MAX_BUTTON_LENGTH;
		this.host.queueResize();
	}

	// xfce_tasklist_realize
	realize(): void { this.connectScreen(); }
	// xfce_tasklist_unrealize
	unrealize(): void { if (this.screen) this.disconnectScreen(); }

	// xfce_tasklist_scroll_event; direction is a GdkScrollDirection
	// (0 up, 1 down, 2 left, 3 right, 4 smooth)
	scrollEvent(direction: number, deltaX = 0, deltaY = 0): boolean {
		let wrapWindows = this.wrapWindows;
		if (!this.windowScrolling) return true;
		const li = this.windows.findIndex(child => child.visible && child.window !== null && child.window.isActive());
		if (li < 0) return true;
		let scrolling = direction;
		if (direction === 4) {
			if (deltaY < 0) scrolling = 0;
			else if (deltaY > 0) scrolling = 1;
			else if (deltaX < 0) scrolling = 2;
			else if (deltaX > 0) scrolling = 3;
			else return true;
		}
		let lnew = -1;
		if (scrolling === 0 || scrolling === 1) {
			const step = scrolling === 0 ? -1 : 1;
			for (lnew = li + step; ; lnew += step) {
				if (lnew < 0 || lnew >= this.windows.length) {
					// wrap only once if the first or last button is reached
					if (!wrapWindows) { lnew = -1; break; }
					lnew = scrolling === 0 ? this.windows.length - 1 : 0;
					wrapWindows = false;
				}
				const child = this.windows[lnew];
				if (child.window !== null && child.visible) break;
			}
		}
		// GDK_SCROLL_LEFT and GDK_SCROLL_RIGHT are TODO upstream
		if (lnew >= 0) void this.buttonActivate(this.windows[lnew]);
		return true;
	}

	// xfce_tasklist_free_child: the slice is freed in an idle
	freeChild(child: TasklistChild): void { child.destroyed = true; }

	// xfce_tasklist_remove
	remove(widget: TasklistChild): void {
		const index = this.windows.indexOf(widget);
		if (index < 0) return;
		this.windows.splice(index, 1);
		const wasVisible = widget.visible;
		this.host.idle(() => this.freeChild(widget));
		if (wasVisible) this.host.queueResize();
	}

	// xfce_tasklist_forall
	forall(callback: (child: TasklistChild) => void): void {
		for (const child of [...this.windows]) callback(child);
	}

	// xfce_tasklist_child_type: any widget, a GType query with no state
	childType(): string { return 'GtkWidget'; }

	// gtk_widget_destroy (child->button): GtkWidget's dispose removes the
	// button from its container, then emits destroy
	private destroyButton(child: TasklistChild): void {
		this.blinkStop(child);
		this.remove(child);
		const group = child.group;
		child.group = null;
		if (group) this.groupButtonChildDestroyed(group, child);
	}

	// gtk_widget_show and gtk_widget_hide, with the notify::visible the
	// group button watches
	private setVisible(child: TasklistChild, visible: boolean): void {
		if (child.visible === visible) return;
		child.visible = visible;
		if (child.group) this.groupButtonChildVisibleChanged(child.group);
		this.host.queueResize();
	}

	// workspace_group_created: the dummy manager has one group, which is
	// the screen object here
	workspaceGroupCreated(): void {
		if (!this.workspaceGroupConnected) {
			this.workspaceGroupConnected = true;
			this.xfwScreen.connect('active-workspace-changed', this.onActiveWorkspaceChanged, this);
			this.xfwScreen.connect('viewports-changed', this.onViewportsChanged, this);
		}
	}
	// workspace_group_destroyed (manager, NULL) as connect_screen calls it
	workspaceGroupDestroyed(): void {
		this.workspaceGroupConnected = false;
		this.workspaceGroupCreated();
	}
	private workspaceGroupConnected = false;

	private readonly onActiveWindowChanged: SignalHandler = (screen: XfwScreen, previous: XfwWindow | null) => this.activeWindowChanged(screen, previous);
	private readonly onWindowAdded: SignalHandler = (screen: XfwScreen, window: XfwWindow) => this.windowAdded(screen, window);
	private readonly onWindowRemoved: SignalHandler = (screen: XfwScreen, window: XfwWindow) => this.windowRemoved(screen, window);
	private readonly onActiveWorkspaceChanged: SignalHandler = (_: XfwScreen, previous: number | null) => this.activeWorkspaceChanged(previous);
	private readonly onViewportsChanged: SignalHandler = () => this.viewportsChanged();
	private readonly onMonitorsChanged: SignalHandler = () => this.configureEvent();

	// xfce_tasklist_connect_screen
	connectScreen(): void {
		if (this.screen) return;
		if (this.grouping) this.apps = new Map();
		this.screen = this.xfwScreen;
		this.workspaceGroupDestroyed();
		for (const window of [...this.screen.getWindows()]) this.windowAdded(this.screen, window);
		// the toplevel's configure-event: the panel window moved or the
		// monitor layout changed
		this.screen.connect('monitors-changed', this.onMonitorsChanged, this);
		this.activeWindowChanged(this.screen, null);
		this.screen.connect('active-window-changed', this.onActiveWindowChanged, this);
		this.screen.connect('window-opened', this.onWindowAdded, this);
		this.screen.connect('window-closed', this.onWindowRemoved, this);
		if (this.monitorsToInclude !== MONITORS_TO_INCLUDE_ALL) this.updateMonitorGeometry();
	}

	// xfce_tasklist_disconnect_screen
	disconnectScreen(): void {
		const screen = this.screen;
		if (!screen) return;
		// screen and group signals share the screen object here
		screen.disconnectByData(this);
		this.workspaceGroupConnected = false;
		// delete all known apps (and their buttons)
		const apps = this.apps;
		this.apps = null;
		if (apps) for (const group of [...apps.values()]) this.groupButtonRemove(group);
		for (const window of [...this.skippedWindows]) this.windowRemoved(screen, window);
		for (const child of [...this.windows]) if (child.window) this.windowRemoved(screen, child.window);
		this.screen = null;
	}

	// xfce_tasklist_configure_event
	configureEvent(): boolean {
		if (this.monitorsToInclude !== MONITORS_TO_INCLUDE_ALL) this.updateMonitorGeometry();
		return false;
	}

	// xfce_tasklist_active_window_changed
	activeWindowChanged(screen: XfwScreen, _previous: XfwWindow | null): void {
		const activeWindow = screen.getActiveWindow();
		let app: XfwApplication | null = null;
		this.locked++;
		for (const child of this.windows) {
			if (child.window === activeWindow) {
				child.lastFocused = this.host.now();
				if (child.type === ChildType.GroupMenu) app = child.app;
			}
			child.active = child.window === activeWindow && activeWindow !== null;
		}
		if (app) {
			for (const child of this.windows) {
				if (child.type === ChildType.Group && child.app === app) {
					// the icon renders correctly if all previous group
					// windows were minimized
					this.groupButtonIconChanged(child.app, child);
					child.active = true;
				}
			}
		}
		if (this.locked > 0) this.locked--;
		this.host.queueResize();
	}

	// xfce_tasklist_active_workspace_changed; previous is null on settings
	// changes
	activeWorkspaceChanged(previous: number | null): void {
		if (this.locked > 0 || (previous !== null && this.allWorkspaces)) return;
		if (!this.screen) return;
		const activeWs = this.screen.getActiveWorkspace();
		// a copy: changing visibility can reorder the list through the
		// group buttons
		for (const child of [...this.windows]) {
			if (child.type !== ChildType.Group) this.setVisible(child, this.buttonVisible(child, activeWs));
		}
	}

	// xfce_tasklist_window_added
	windowAdded(_screen: XfwScreen, window: XfwWindow): void {
		if (window.isSkipTasklist()) {
			this.skippedWindows.unshift(window);
			window.connect('state-changed', this.onSkippedStateChanged, this);
			return;
		}
		const child = this.buttonNew(window);
		if (this.buttonVisible(child, this.xfwScreen.getActiveWorkspace())) this.setVisible(child, true);
		if (this.grouping && this.apps) {
			let groupChild = this.apps.get(child.app!);
			if (!groupChild) {
				groupChild = this.groupButtonNew(child.app!);
				this.apps.set(child.app!, groupChild);
			}
			this.groupButtonAddWindow(groupChild, child);
		}
		if (window.isUrgent()) this.buttonStateChanged(window, XfwWindowState.Urgent, XfwWindowState.Urgent, child);
		this.host.queueResize();
	}

	// xfce_tasklist_window_removed
	windowRemoved(_screen: XfwScreen, window: XfwWindow): void {
		const skipped = this.skippedWindows.indexOf(window);
		if (window.isSkipTasklist() && skipped >= 0) {
			this.skippedWindows.splice(skipped, 1);
			window.disconnectByFunc(this.onSkippedStateChanged, this);
			return;
		}
		const child = this.windows.find(child => child.window === window);
		if (child) {
			window.disconnectByData(child);
			this.destroyButton(child);
		}
		this.host.queueResize();
	}

	// xfce_tasklist_viewports_changed: pretend the workspace changed
	viewportsChanged(): void {
		if (!this.screen) return;
		this.activeWorkspaceChanged(this.screen.getActiveWorkspace());
	}

	private readonly onSkippedStateChanged: SignalHandler = (window: XfwWindow, changed: number) => this.skippedWindowsStateChanged(window, changed);

	// xfce_tasklist_skipped_windows_state_changed
	skippedWindowsStateChanged(window: XfwWindow, changedState: number): void {
		if ((changedState & XfwWindowState.SkipTasklist) === 0) return;
		const index = this.skippedWindows.indexOf(window);
		if (index >= 0) this.skippedWindows.splice(index, 1);
		window.disconnectByFunc(this.onSkippedStateChanged, this);
		this.windowAdded(window.getScreen(), window);
	}

	// xfce_tasklist_sort
	sort(sortGroups: boolean): void {
		if (this.sortOrder !== SortOrder.Dnd) {
			this.windows.sort((a, b) => this.buttonCompare(a, b));
			if (sortGroups && this.grouping)
				for (const child of this.windows) if (child.type === ChildType.Group) this.groupButtonSort(child);
		}
		this.host.queueResize();
	}

	// xfce_tasklist_update_icon_geometries: xfw_window_set_button_geometry is
	// unsupported on Broadway (xfw-window-broadway.c:396), so every call fails
	updateIconGeometries(): boolean {
		for (const child of this.windows) {
			if (child.type === ChildType.Window || child.type === ChildType.OverflowMenu) child.window?.setButtonGeometry();
			else if (child.type === ChildType.Group) for (const child2 of child.windows) child2.window?.setButtonGeometry();
		}
		return false;
	}

	// xfce_tasklist_update_monitor_geometry_idle
	updateMonitorGeometryIdle(): boolean {
		this.nMonitors = this.host.nMonitors();
		if (this.screen) this.activeWorkspaceChanged(null);
		return false;
	}

	// xfce_tasklist_update_monitor_geometry_idle_destroy
	updateMonitorGeometryIdleDestroy(): void { this.updateMonitorGeometryId = false; }

	// xfce_tasklist_child_drag_motion_timeout: the view runs the 500 ms
	// DRAG_ACTIVATE_TIMEOUT and sends this when it fires
	childDragMotionTimeout(child: TasklistChild): boolean {
		if (child.type === ChildType.Window) void this.buttonActivate(child);
		// group buttons: TODO popup menu upstream
		return false;
	}

	// xfce_tasklist_child_new
	childNew(key: string): TasklistChild {
		return {
			key, type: ChildType.Window, uniqueId: 0, lastFocused: 0, windows: [], nWindows: 0,
			window: null, app: null, visible: false, active: false, relief: this.buttonRelief,
			blinkTimer: null, blinkCounter: 0, suggested: false, savedRelief: this.buttonRelief,
			label: '', labelHidden: false, tooltip: null, icon: null, iconMinimized: false,
			group: null, destroyed: false,
		};
	}

	// xfce_tasklist_find_my_monitor, as a Broadway monitor index
	findMyMonitor(): number {
		if (this.monitorsToInclude === MONITORS_TO_INCLUDE_PANEL) return this.host.panelMonitor();
		const monitors = this.xfwScreen.getMonitors();
		const match = /^monitor-(-?\d+)/.exec(this.monitorsToInclude);
		if (match) return Number(match[1]) < monitors.length ? Number(match[1]) : -1;
		return monitors.indexOf(this.monitorsToInclude);
	}

	// xfce_tasklist_filter_monitors
	private filterMonitors(): boolean {
		return this.monitorsToInclude !== MONITORS_TO_INCLUDE_ALL && this.nMonitors > 1;
	}

	// xfce_tasklist_button_visible
	buttonVisible(child: TasklistChild, activeWs: number | null): boolean {
		const window = child.window;
		if (!window) return false;
		if (this.filterMonitors()) {
			const monitor = this.findMyMonitor();
			if (monitor < 0 || !window.getMonitors().includes('Broadway-' + monitor)) return false;
		}
		// the dummy workspace is never XFW_WORKSPACE_STATE_VIRTUAL
		if (this.allWorkspaces || (activeWs !== null && window.isOnWorkspace(activeWs)) || (this.allBlinking && this.getBlinking(child)))
			return !this.onlyMinimized || window.isMinimized();
		return false;
	}

	// xfce_tasklist_button_compare
	buttonCompare(a: TasklistChild, b: TasklistChild): number {
		if (this.sortOrder === SortOrder.Dnd) return a.uniqueId - b.uniqueId;
		if (this.allWorkspaces) {
			let workspaceA = a.window ? a.window.getWorkspace() : null;
			let workspaceB = b.window ? b.window.getWorkspace() : null;
			if (workspaceA !== workspaceB) {
				const active = this.xfwScreen.getActiveWorkspace();
				if (workspaceA === null) workspaceA = active;
				if (workspaceB === null) workspaceB = active;
				const numA = workspaceA ?? -1, numB = workspaceB ?? -1;
				if (numA !== numB) return numA - numB;
			}
		}
		if (this.sortOrder === SortOrder.GroupTitle || this.sortOrder === SortOrder.GroupTimestamp) {
			if (a.app !== b.app) {
				let nameA = a.app ? appGetName(a.app) : null;
				let nameB = b.app ? appGetName(b.app) : null;
				if (!nameA && a.window) nameA = a.window.getName();
				if (!nameB && b.window) nameB = b.window.getName();
				const retval = strcasecmp(nameA ?? '', nameB ?? '');
				if (retval !== 0) return retval;
			} else if (a.type !== b.type) {
				// put the group in front of the other window buttons
				return b.type - a.type;
			}
		}
		if (this.sortOrder === SortOrder.Timestamp || this.sortOrder === SortOrder.GroupTimestamp)
			return a.uniqueId - b.uniqueId;
		const name = (c: TasklistChild) => c.window ? c.window.getName() : c.app ? appGetName(c.app) : null;
		return strcasecmp(name(a) ?? '', name(b) ?? '');
	}

	// force_box_layout_update: the view relayouts the box on every update
	forceBoxLayoutUpdate(_child: TasklistChild): void { this.host.queueResize(); }

	// the shared icon size branch of button_icon_changed and
	// group_button_icon_changed. button_icon_changed looks up
	// GTK_ICON_SIZE_MENU for group menu children, but its condition is
	// inverted, so a successful lookup takes the plugin icon size too
	private iconSizeFor(): number {
		let iconSize = this.host.iconSize();
		if (this.showLabels) {
			let rows = Math.max(this.nrows, 1);
			rows = Math.max(rows, Math.trunc(this.size / this.maxButtonSize));
			if (this.mode === 2) iconSize = Math.min(iconSize, this.maxButtonSize - XFCE_PANEL_PLUGIN_ICON_PADDING);
			else iconSize = Math.min(iconSize, Math.trunc(this.size / rows) - XFCE_PANEL_PLUGIN_ICON_PADDING);
		} else {
			iconSize = Math.min(iconSize, Math.trunc(this.size / this.nrows) - XFCE_PANEL_PLUGIN_ICON_PADDING);
		}
		return iconSize;
	}

	// xfce_tasklist_button_icon_changed
	buttonIconChanged(window: XfwWindow, child: TasklistChild): void {
		if (child.window !== window) return;
		if (this.minimizedIconLucency === 0) return;
		const iconSize = this.iconSizeFor();
		const old = child.icon;
		child.icon = { ...window.getIcon(), size: iconSize };
		child.iconMinimized = !this.onlyMinimized && this.minimizedIconLucency < 100 && window.isMinimized();
		if (old?.size !== iconSize) this.forceBoxLayoutUpdate(child);
		this.host.queueResize();
	}

	// xfce_tasklist_button_name_changed
	buttonNameChanged(window: XfwWindow | null, child: TasklistChild): void {
		if (!child.window) return;
		let name = child.window.getName();
		child.tooltip = name;
		child.labelHidden = false;
		if (this.labelDecorations) {
			if (!this.onlyMinimized && child.window.isMinimized()) name = '[' + name + ']';
			else if (child.window.isShaded()) name = '=' + name + '=';
		} else if ((!this.onlyMinimized && child.window.isMinimized()) || child.window.isShaded()) {
			child.labelHidden = true;
		}
		child.label = name;
		// a null window means the button is not inserted yet, and the
		// insertion sorts
		if (window !== null) this.sort(false);
		this.host.queueResize();
	}

	// xfce_tasklist_button_state_changed
	buttonStateChanged(window: XfwWindow, changedState: number, newState: number, child: TasklistChild): void {
		if (child.window !== window) return;
		if ((changedState & XfwWindowState.SkipTasklist) !== 0) {
			const screen = window.getScreen();
			this.windowRemoved(screen, window);
			this.windowAdded(screen, window);
			return;
		}
		if ((changedState & (XfwWindowState.Shaded | XfwWindowState.Minimized)) !== 0 && !this.onlyMinimized)
			this.buttonNameChanged(window, child);
		if ((changedState & XfwWindowState.Minimized) !== 0) {
			if (this.onlyMinimized) {
				this.setVisible(child, (newState & XfwWindowState.Minimized) !== 0);
			} else {
				this.buttonIconChanged(window, child);
				if (this.grouping && this.apps) {
					const groupChild = this.apps.get(child.app!);
					if (groupChild) this.groupButtonIconChanged(child.app!, groupChild);
				}
			}
		}
		if ((changedState & XfwWindowState.Urgent) !== 0) {
			let blink = (newState & XfwWindowState.Urgent) !== 0;
			// only start blinking if the window requesting attention is not
			// the active one
			if (!blink || !window.isActive()) {
				const activeWs = this.xfwScreen.getActiveWorkspace();
				if (this.allBlinking && blink && !this.buttonVisible(child, activeWs)) {
					child.active = false;
					this.setVisible(child, true);
				}
				// blinking even if grouped, so it is right when ungrouped
				this.setBlinking(child, blink);
				if (this.grouping && this.apps) {
					const groupChild = this.apps.get(child.app!);
					if (groupChild) {
						// stop only if no window in the group needs attention
						if (!blink) blink = groupChild.windows.some(temp => temp.window?.isUrgent());
						this.setBlinking(groupChild, blink);
					}
				}
				if (this.allBlinking && !this.buttonVisible(child, activeWs)) this.setVisible(child, false);
			}
		}
		this.host.queueResize();
	}

	// xfce_tasklist_button_workspace_changed
	buttonWorkspaceChanged(window: XfwWindow, child: TasklistChild): void {
		if (child.window !== window || !this.screen) return;
		this.sort(false);
		this.activeWindowChanged(this.screen, window);
		if (!this.allWorkspaces) this.activeWorkspaceChanged(null);
	}

	// xfce_tasklist_button_monitors_changed
	buttonMonitorsChanged(window: XfwWindow, child: TasklistChild): void {
		if (child.window !== window) return;
		if (this.filterMonitors()) this.setVisible(child, this.buttonVisible(child, this.xfwScreen.getActiveWorkspace()));
	}

	// xfce_tasklist_button_application_changed
	buttonApplicationChanged(window: XfwWindow, child: TasklistChild): void {
		if (child.window !== window) return;
		const oldApp = child.app;
		child.app = window.getApplication();
		if (this.grouping && this.apps) {
			const oldGroupChild = oldApp ? this.apps.get(oldApp) : undefined;
			if (oldGroupChild) {
				if (child.group === oldGroupChild) child.group = null;
				window.disconnectByData(oldGroupChild);
				this.groupButtonChildDestroyed(oldGroupChild, child);
			}
			let groupChild = this.apps.get(child.app);
			if (!groupChild) {
				groupChild = this.groupButtonNew(child.app);
				this.apps.set(child.app, groupChild);
			}
			this.groupButtonAddWindow(groupChild, child);
		}
	}

	// xfce_tasklist_button_get_child_path: /proc/<pid>/exe of the
	// application instance, when it exists
	buttonGetChildPath(child: TasklistChild): string | null {
		if (!child.app || !child.window) return null;
		const pid = child.app.getInstancePid(child.window);
		if (pid === undefined || pid <= 0) return null;
		return this.host.instancePath(pid) ?? null;
	}

	// xfce_tasklist_button_start_new_instance_clicked
	async buttonStartNewInstanceClicked(child: TasklistChild): Promise<void> {
		const path = this.buttonGetChildPath(child);
		if (path === null) return;
		try {
			await this.host.spawn(path);
		} catch (error) {
			this.host.showError('Unable to start new instance of \'' + path + '\'', error instanceof Error ? error.message : String(error));
		}
	}

	// xfce_tasklist_button_activate
	async buttonActivate(child: TasklistChild): Promise<boolean> {
		const window = child.window;
		if (!window || !this.screen) return false;
		if (window.isActive()) {
			// minimize does not work when it is on the middle button
			if (this.middleClick === MiddleClick.MinimizeWindow) return false;
			window.setMinimized(true);
		} else {
			// only non-pinned windows change workspace, when all are shown or
			// when the blinking button is from another workspace
			if ((this.allWorkspaces && !window.isPinned()) || (this.allBlinking && this.getBlinking(child))) {
				const workspace = window.getWorkspace();
				// the dummy workspace is never virtual, so the viewport
				// branches do not run
				if (workspace !== null && (this.switchWorkspace || !window.isMinimized())) {
					if (this.screen.getActiveWorkspace() !== workspace) await this.screen.activateWorkspace(workspace);
				}
			}
			window.activate();
		}
		return true;
	}

	// xfce_tasklist_button_button_release_event, button 1 and 2, after the
	// view checked the pointer is in the button. inMenu is GTK_IS_MENU_ITEM
	async buttonButtonReleaseEvent(child: TasklistChild, button: number, inMenu: boolean): Promise<boolean> {
		if (this.locked > 0 || !child.window) return false;
		if (button === 1 && !inMenu) return !(await this.buttonActivate(child));
		if (button === 2) {
			switch (this.middleClick) {
				case MiddleClick.Nothing: break;
				case MiddleClick.CloseWindow:
					if (child.type === ChildType.GroupMenu && inMenu) this.groupButtonMenuClose(child);
					else child.window.close();
					return true;
				case MiddleClick.MinimizeWindow:
					if (!child.window.isMinimized()) child.window.setMinimized(true);
					return false;
				case MiddleClick.NewInstance:
					await this.buttonStartNewInstanceClicked(child);
					return true;
			}
		}
		return false;
	}

	// xfce_tasklist_button_proxy_menu_item_activate
	buttonProxyMenuItemActivate(child: TasklistChild): Promise<boolean> { return this.buttonActivate(child); }

	// xfce_tasklist_button_drag_data_received; after is the drop past the
	// middle of the target button
	buttonDragDataReceived(child2: TasklistChild, windowId: string, after: boolean): void {
		if (this.sortOrder !== SortOrder.Dnd) return;
		let sibling: number | null = this.windows.indexOf(child2);
		if (sibling < 0) return;
		if (after) sibling = sibling + 1 < this.windows.length ? sibling + 1 : null;
		const siblingChild = sibling === null ? null : this.windows[sibling];
		for (let li = 0; li < this.windows.length; li++) {
			const child = this.windows[li];
			const next = li + 1 < this.windows.length ? li + 1 : null;
			if (sibling !== li && child !== child2 && next !== sibling && child.window !== null && child.window.id === windowId) {
				this.windows.splice(li, 1);
				const at = siblingChild ? this.windows.indexOf(siblingChild) : this.windows.length;
				this.windows.splice(at, 0, child);
				this.host.queueResize();
				break;
			}
		}
	}

	// xfce_tasklist_button_new
	buttonNew(window: XfwWindow): TasklistChild {
		if (uniqueIdCounter >= G_MAXUINT) uniqueIdCounter = 0;
		const child = this.childNew('w:' + window.id);
		child.type = ChildType.Window;
		child.window = window;
		child.app = window.getApplication();
		child.uniqueId = uniqueIdCounter++;
		window.connect('icon-changed', (w: XfwWindow) => this.buttonIconChanged(w, child), child);
		window.connect('name-changed', (w: XfwWindow) => this.buttonNameChanged(w, child), child);
		window.connect('state-changed', (w: XfwWindow, changed: number, state: number) => this.buttonStateChanged(w, changed, state, child), child);
		window.connect('workspace-changed', (w: XfwWindow) => this.buttonWorkspaceChanged(w, child), child);
		window.connect('notify::monitors', (w: XfwWindow) => this.buttonMonitorsChanged(w, child), child);
		window.connect('notify::application', (w: XfwWindow) => this.buttonApplicationChanged(w, child), child);
		this.buttonIconChanged(window, child);
		this.buttonNameChanged(null, child);
		insertSorted(this.windows, child, (a, b) => this.buttonCompare(a, b));
		return child;
	}

	// the visible group menu windows the "all" items act on
	private groupMenuWindows(groupChild: TasklistChild): XfwWindow[] {
		return groupChild.windows.filter(child => child.visible && child.type === ChildType.GroupMenu && child.window).map(child => child.window!);
	}
	// xfce_tasklist_group_button_menu_minimize_all
	groupButtonMenuMinimizeAll(groupChild: TasklistChild): void {
		for (const window of this.groupMenuWindows(groupChild)) window.setMinimized(true);
	}
	// xfce_tasklist_group_button_menu_unminimize_all
	groupButtonMenuUnminimizeAll(groupChild: TasklistChild): void {
		for (const window of this.groupMenuWindows(groupChild)) window.setMinimized(false);
	}
	// xfce_tasklist_group_button_menu_maximize_all
	groupButtonMenuMaximizeAll(groupChild: TasklistChild): void {
		for (const window of this.groupMenuWindows(groupChild)) window.setMaximized(true);
	}
	// xfce_tasklist_group_button_menu_unmaximize_all
	groupButtonMenuUnmaximizeAll(groupChild: TasklistChild): void {
		for (const window of this.groupMenuWindows(groupChild)) window.setMaximized(false);
	}
	// xfce_tasklist_group_button_menu_close_all
	groupButtonMenuCloseAll(groupChild: TasklistChild): void {
		for (const window of this.groupMenuWindows(groupChild)) window.close();
	}
	// xfce_tasklist_group_button_menu_close: the view removed the item and
	// popped the menu down
	groupButtonMenuClose(child: TasklistChild): void {
		child.window?.close();
	}

	// xfce_tasklist_group_button_button_release_event, button 2
	async groupButtonButtonReleaseEvent(groupChild: TasklistChild, button: number): Promise<boolean> {
		if (this.locked > 0 || button !== 2) return false;
		switch (this.middleClick) {
			case MiddleClick.Nothing: return false;
			case MiddleClick.CloseWindow: this.groupButtonMenuCloseAll(groupChild); return true;
			case MiddleClick.MinimizeWindow: this.groupButtonMenuMinimizeAll(groupChild); return true;
			case MiddleClick.NewInstance:
				if (groupChild.windows[0]) await this.buttonStartNewInstanceClicked(groupChild.windows[0]);
				return true;
		}
		return false;
	}

	// xfce_tasklist_group_button_button_size_allocate
	groupButtonButtonSizeAllocate(child: TasklistChild): void {
		if (child.type === ChildType.Group && child.app) this.groupButtonIconChanged(child.app, child);
	}

	// xfce_tasklist_group_button_name_changed
	groupButtonNameChanged(app: XfwApplication | null, groupChild: TasklistChild): void {
		if (!groupChild.app) return;
		groupChild.nWindows = groupChild.windows.filter(child => child.visible && child.type === ChildType.GroupMenu).length;
		groupChild.label = appGetName(groupChild.app);
		// no resort when only the count changed or it is not inserted yet
		if (app !== null) this.sort(false);
		this.host.queueResize();
	}

	// xfce_tasklist_group_button_icon_changed
	groupButtonIconChanged(app: XfwApplication, groupChild: TasklistChild): void {
		if (groupChild.app !== app) return;
		// 0 disables icons, though the group button is never lucent
		if (this.minimizedIconLucency === 0) return;
		const iconSize = this.iconSizeFor();
		const allMinimized = groupChild.windows.every(child => child.window?.isMinimized());
		groupChild.iconMinimized = !this.onlyMinimized && this.minimizedIconLucency < 100 && allMinimized;
		const old = groupChild.icon;
		groupChild.icon = { name: app.getIconName(), size: iconSize };
		if (old?.size !== iconSize) this.forceBoxLayoutUpdate(groupChild);
		this.host.queueResize();
	}

	// xfce_tasklist_group_button_remove
	groupButtonRemove(groupChild: TasklistChild | undefined): void {
		if (!groupChild || !groupChild.app) return;
		groupChild.app.disconnectByData(groupChild);
		for (const child of groupChild.windows) {
			if (child.group === groupChild) child.group = null;
			child.window?.disconnectByData(groupChild);
		}
		groupChild.windows = [];
		groupChild.app = null;
		this.destroyButton(groupChild);
	}

	// xfce_tasklist_group_button_keep_dnd_position
	groupButtonKeepDndPosition(_groupChild: TasklistChild, sibling: TasklistChild, moved: TasklistChild): void {
		const index = this.windows.indexOf(moved);
		if (index >= 0) this.windows.splice(index, 1);
		const at = this.windows.indexOf(sibling);
		if (at >= 0) this.windows.splice(at, 0, moved);
	}

	// xfce_tasklist_group_button_child_visible_changed
	groupButtonChildVisibleChanged(groupChild: TasklistChild): void {
		if (groupChild.type !== ChildType.Group || !groupChild.app || !this.grouping || !groupChild.windows.length) return;
		// the group id is that of the last added visible window
		groupChild.uniqueId = 0;
		let visibleCounter = 0;
		for (const child of groupChild.windows) {
			if (child.visible) {
				visibleCounter++;
				groupChild.uniqueId = Math.max(groupChild.uniqueId, child.uniqueId);
			}
		}
		let type: number;
		if (visibleCounter > 1) {
			if (this.sortOrder === SortOrder.Dnd && !groupChild.visible)
				this.groupButtonKeepDndPosition(groupChild, groupChild.windows[0], groupChild);
			groupChild.visible = true;
			type = ChildType.GroupMenu;
		} else {
			if (this.sortOrder === SortOrder.Dnd && groupChild.visible)
				this.groupButtonKeepDndPosition(groupChild, groupChild, groupChild.windows[0]);
			groupChild.visible = false;
			type = ChildType.Window;
		}
		for (const child of groupChild.windows) if (child.visible) child.type = type;
		this.groupButtonNameChanged(groupChild.app, groupChild);
		// last: it can change window button visibility and recurse
		const child = groupChild.windows[groupChild.windows.length - 1];
		if (visibleCounter > 1 && child.window)
			this.buttonStateChanged(child.window, XfwWindowState.Urgent, child.window.isUrgent() ? XfwWindowState.Urgent : 0, child);
		this.host.queueResize();
	}

	// xfce_tasklist_group_button_child_destroyed
	groupButtonChildDestroyed(groupChild: TasklistChild, childButton: TasklistChild): void {
		if (groupChild.type !== ChildType.Group || !groupChild.app) return;
		let nChildren = 0;
		groupChild.windows = groupChild.windows.filter(child => {
			if (child === childButton) return false;
			nChildren++;
			return true;
		});
		if (nChildren > 0) this.groupButtonChildVisibleChanged(groupChild);
		else if (this.apps?.get(groupChild.app) === groupChild) {
			this.apps.delete(groupChild.app);
			this.groupButtonRemove(groupChild);
		}
	}

	// xfce_tasklist_group_button_sort
	groupButtonSort(groupChild: TasklistChild): void {
		if (this.sortOrder !== SortOrder.Dnd) groupChild.windows.sort((a, b) => this.buttonCompare(a, b));
	}

	// xfce_tasklist_group_button_add_window
	groupButtonAddWindow(groupChild: TasklistChild, windowChild: TasklistChild): void {
		if (groupChild.type !== ChildType.Group || !windowChild.window || windowChild.app !== groupChild.app || groupChild.windows.includes(windowChild)) return;
		windowChild.group = groupChild;
		windowChild.window.connect('name-changed', () => this.groupButtonSort(groupChild), groupChild);
		windowChild.window.connect('workspace-changed', () => this.groupButtonSort(groupChild), groupChild);
		insertSorted(groupChild.windows, windowChild, (a, b) => this.buttonCompare(a, b));
		this.groupButtonChildVisibleChanged(groupChild);
	}

	// xfce_tasklist_group_button_new
	groupButtonNew(app: XfwApplication): TasklistChild {
		const child = this.childNew('g:' + app.getClassId());
		child.type = ChildType.Group;
		child.app = app;
		app.connect('icon-changed', (a: XfwApplication) => this.groupButtonIconChanged(a, child), child);
		app.connect('notify::name', (a: XfwApplication) => this.groupButtonNameChanged(a, child), child);
		this.groupButtonIconChanged(app, child);
		this.groupButtonNameChanged(null, child);
		insertSorted(this.windows, child, (a, b) => this.buttonCompare(a, b));
		return child;
	}

	// xfce_tasklist_set_include_all_workspaces
	setIncludeAllWorkspaces(allWorkspaces: boolean): void {
		if (this.allWorkspaces === allWorkspaces) return;
		this.allWorkspaces = allWorkspaces;
		if (this.screen) {
			this.activeWorkspaceChanged(null);
			this.sort(true);
		}
	}

	// xfce_tasklist_set_monitors_to_include
	setMonitorsToInclude(monitorsToInclude: string): void {
		if (monitorsToInclude === this.monitorsToInclude) return;
		this.monitorsToInclude = monitorsToInclude;
		if (this.screen) this.activeWorkspaceChanged(null);
	}

	// xfce_tasklist_set_button_relief; a blinking button keeps its normal
	// relief until it stops
	setButtonRelief(buttonRelief: 'normal' | 'none'): void {
		if (this.buttonRelief === buttonRelief) return;
		this.buttonRelief = buttonRelief;
		for (const child of this.windows) {
			if (child.blinkTimer !== null || child.suggested) child.savedRelief = buttonRelief;
			else child.relief = buttonRelief;
		}
	}

	// xfce_tasklist_set_show_labels
	setShowLabels(showLabels: boolean): void {
		if (this.showLabels === showLabels) return;
		this.showLabels = showLabels;
		for (const child of this.windows) {
			// icon box mode uses another icon size
			if (child.type === ChildType.Group && child.app) this.groupButtonIconChanged(child.app, child);
			else if (child.window) this.buttonIconChanged(child.window, child);
			this.host.queueResize();
		}
	}

	// xfce_tasklist_set_show_only_minimized
	setShowOnlyMinimized(onlyMinimized: boolean): void {
		if (this.onlyMinimized === onlyMinimized) return;
		this.onlyMinimized = onlyMinimized;
		if (this.screen) this.activeWorkspaceChanged(null);
	}

	// xfce_tasklist_set_show_wireframes; the wireframe window is X11 only
	setShowWireframes(showWireframes: boolean): void {
		this.showWireframes = showWireframes;
	}

	// xfce_tasklist_set_label_decorations
	setLabelDecorations(labelDecorations: boolean): void {
		if (this.labelDecorations === labelDecorations) return;
		this.labelDecorations = labelDecorations;
		for (const child of this.windows) this.buttonNameChanged(null, child);
	}

	// xfce_tasklist_set_grouping
	setGrouping(grouping: boolean): void {
		if (this.grouping === grouping) return;
		this.grouping = grouping;
		if (this.screen) {
			this.disconnectScreen();
			this.connectScreen();
		}
	}

	// xfce_tasklist_update_orientation: the view rebuilds the button boxes
	// and label angles from the mode
	updateOrientation(): void { this.host.queueResize(); }

	// xfce_tasklist_set_nrows
	setNrows(nrows: number): void {
		if (nrows < 1 || this.nrows === nrows) return;
		this.nrows = nrows;
		this.host.queueResize();
	}

	// xfce_tasklist_set_mode
	setMode(mode: number): void {
		if (this.mode === mode) return;
		this.mode = mode;
		this.updateOrientation();
	}

	// xfce_tasklist_set_size
	setSize(size: number): void {
		if (this.size !== size) {
			this.size = size;
			this.host.queueResize();
		}
		for (const child of this.windows) {
			if (child.type === ChildType.Group && child.app) this.groupButtonIconChanged(child.app, child);
			else if (child.window) this.buttonIconChanged(child.window, child);
		}
	}

	// xfce_tasklist_update_monitor_geometry
	updateMonitorGeometry(): void {
		if (this.updateMonitorGeometryId) return;
		this.updateMonitorGeometryId = true;
		this.host.idle(() => {
			this.updateMonitorGeometryIdle();
			this.updateMonitorGeometryIdleDestroy();
		});
	}

	// xfce_arrow_button_get_blinking
	getBlinking(child: TasklistChild): boolean {
		return child.blinkTimer !== null || child.suggested;
	}

	// xfce_arrow_button_set_blinking with its 500 ms timeout
	setBlinking(child: TasklistChild, blinking: boolean): void {
		if (blinking) {
			if (this.getBlinking(child)) return;
			// raise the panel if needed, or keep it raised
			this.autohideBlocks++;
			child.savedRelief = child.relief;
			child.relief = 'normal';
			child.blinkTimer = this.host.timers.start(() => {
				if (!this.blinkingTimeout(child)) this.blinkStop(child);
			}, BLINK_INTERVAL);
			this.blinkingTimeout(child);
		} else {
			this.blinkStop(child);
			child.suggested = false;
			child.relief = child.savedRelief;
		}
		this.host.queueResize();
	}
	// xfce_arrow_button_blinking_timeout
	private blinkingTimeout(child: TasklistChild): boolean {
		child.suggested = !child.suggested;
		this.host.queueResize();
		return child.blinkCounter++ < MAX_BLINKING_COUNT;
	}
	// g_source_remove and xfce_arrow_button_blinking_timeout_destroyed
	private blinkStop(child: TasklistChild): void {
		if (child.blinkTimer === null) return;
		this.host.timers.stop(child.blinkTimer);
		child.blinkTimer = null;
		child.blinkCounter = 0;
		this.autohideBlocks = Math.max(0, this.autohideBlocks - 1);
	}

	getChild(key: string): TasklistChild | undefined {
		return this.windows.find(child => child.key === key);
	}

	// the menu entries: xfw_window_action_menu_new's actions on Broadway
	windowAction(child: TasklistChild, action: string, workspace?: number): void {
		const window = child.window;
		if (!window) return;
		switch (action) {
			case 'minimize': window.setMinimized((window.getState() & XfwWindowState.Minimized) === 0); break;
			case 'maximize': window.setMaximized((window.getState() & XfwWindowState.Maximized) === 0); break;
			case 'move': window.startMove(); break;
			case 'resize': window.startResize(); break;
			case 'above': window.setAbove((window.getState() & XfwWindowState.Above) === 0); break;
			case 'pin': window.setPinned((window.getState() & XfwWindowState.Pinned) === 0); break;
			case 'workspace':
				if (typeof workspace === 'number') {
					window.setPinned(false);
					window.moveToWorkspace(workspace);
				}
				break;
			case 'close': window.close(); break;
		}
	}

	snapshot(): TasklistState {
		const launch = (child: TasklistChild) => child.window !== null && this.buttonGetChildPath(child) !== null;
		const button = (child: TasklistChild): TasklistButtonState => ({
			key: child.key, type: child.type, visible: child.visible, active: child.active, relief: child.relief,
			suggested: child.suggested, label: child.label, labelHidden: child.labelHidden, tooltip: child.tooltip,
			icon: child.icon, iconMinimized: child.iconMinimized, lastFocused: child.lastFocused, nWindows: child.nWindows,
			windows: child.windows.map(c => c.key), windowId: child.window?.id,
			state: child.window?.getState() ?? 0, capabilities: child.window?.getCapabilities() ?? XfwWindowCapabilities.None,
			workspace: child.window?.getWorkspace() ?? null, canLaunch: launch(child),
		});
		// group menu children stay in the tasklist list, as in the C
		const buttons = this.windows.map(button);
		return {
			buttons, showLabels: this.showLabels, relief: this.buttonRelief, showHandle: this.showHandle,
			showTooltips: this.showTooltips, sortOrder: this.sortOrder, middleClick: this.middleClick, grouping: this.grouping,
			maxButtonLength: this.maxButtonLength, minButtonLength: this.minButtonLength, maxButtonSize: this.maxButtonSize,
			minimizedIconLucency: this.minimizedIconLucency, menuMaxWidthChars: this.menuMaxWidthChars,
			autohideBlocks: this.autohideBlocks, workspaces: this.xfwScreen.getWorkspaces(),
		};
	}
}
