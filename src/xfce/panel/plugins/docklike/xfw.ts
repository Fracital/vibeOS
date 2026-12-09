// xfce4-docklike-plugin 0.5.1, src/Xfw.cpp, over the vibeOS WindowList
// service. GPL-3.0-or-later.
//
// The wasm build links libxfce4windowing 4.20.7 with the vibeOS Broadway
// backend (wasm/xfce/xfw-broadway): class_ids[0] is the toplevel's app id,
// or its class, or "UnknownAppID" (xfw-window-broadway.c window_apply), and
// the screen has upstream's dummy single-workspace manager. XfwWindow here
// carries the same signals from WindowList events: class-changed and
// icon-changed before name-changed before state-changed, as window_apply
// emits them, then the screen's active-window-changed.
import type { DesktopEntry, WindowEvent, WindowInfo, WindowList, Unsubscribe } from '../../../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../../../vgtk/display.ts';
import { KeyStore } from './store.ts';
import { toLowercase } from './helpers.ts';
import type { GroupWindow } from './group-window.ts';

// xfw-window.h XfwWindowState
export const XfwWindowState = {
	None: 0,
	Active: 1 << 0,
	Minimized: 1 << 1,
	Maximized: 1 << 2,
	Fullscreen: 1 << 3,
	SkipPager: 1 << 4,
	SkipTasklist: 1 << 5,
	Pinned: 1 << 6,
	Shaded: 1 << 7,
	Above: 1 << 8,
	Below: 1 << 9,
	Urgent: 1 << 10,
} as const;

// xfw-window.h XfwWindowCapabilities, the bits the action menu reads
export const XfwWindowCapabilities = {
	None: 0,
	CanMinimize: 1 << 0,
	CanUnminimize: 1 << 1,
	CanMaximize: 1 << 2,
	CanUnmaximize: 1 << 3,
	CanFullscreen: 1 << 4,
	CanUnfullscreen: 1 << 5,
	CanShade: 1 << 6,
	CanUnshade: 1 << 7,
	CanMove: 1 << 8,
	CanResize: 1 << 9,
	CanPlaceAbove: 1 << 10,
	CanUnplaceAbove: 1 << 11,
	CanPlaceBelow: 1 << 12,
	CanUnplaceBelow: 1 << 13,
	CanChangeWorkspace: 1 << 14,
} as const;

type Handler = (...args: unknown[]) => void;

// the GSignal subset Docklike uses: connect with data, emission in
// connection order, g_signal_handlers_disconnect_by_data
export class Emitter {
	private handlers: { signal: string; handler: Handler; data: unknown }[] = [];
	connect(signal: string, handler: Handler, data: unknown = null): void {
		this.handlers.push({ signal, handler, data });
	}
	emit(signal: string, ...args: unknown[]): void {
		for (const entry of [...this.handlers])
			if (entry.signal === signal && this.handlers.includes(entry)) entry.handler(...args);
	}
	disconnectByData(data: unknown): void {
		this.handlers = this.handlers.filter(entry => entry.data !== data);
	}
}

// window_state_from_broadway with the WindowInfo flags; sticky is the
// platform's pinned state, which broadwayd does not send
export function windowState(info: WindowInfo): number {
	let state = XfwWindowState.None;
	if (info.active) state |= XfwWindowState.Active;
	if (info.minimized) state |= XfwWindowState.Minimized;
	if (info.maximized) state |= XfwWindowState.Maximized;
	if (info.fullscreen) state |= XfwWindowState.Fullscreen;
	if (info.skipTaskbar) state |= XfwWindowState.SkipTasklist;
	if (info.sticky) state |= XfwWindowState.Pinned;
	if (info.urgent) state |= XfwWindowState.Urgent;
	return state;
}

// window_capabilities_from_state (xfw-window-broadway.c)
export function windowCapabilities(state: number): number {
	let capabilities = XfwWindowCapabilities.None;
	capabilities |= state & XfwWindowState.Minimized ? XfwWindowCapabilities.CanUnminimize : XfwWindowCapabilities.CanMinimize;
	capabilities |= state & XfwWindowState.Maximized ? XfwWindowCapabilities.CanUnmaximize : XfwWindowCapabilities.CanMaximize;
	capabilities |= state & XfwWindowState.Fullscreen ? XfwWindowCapabilities.CanUnfullscreen : XfwWindowCapabilities.CanFullscreen;
	if (state & XfwWindowState.Minimized)
		capabilities &= ~(XfwWindowCapabilities.CanFullscreen | XfwWindowCapabilities.CanMaximize);
	else if (state & XfwWindowState.Fullscreen)
		capabilities &= ~XfwWindowCapabilities.CanMaximize;
	return capabilities;
}

// gdk_rectangle_intersect: a non-empty overlap
function intersects(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean {
	return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) && Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height);
}

export class XfwWindow extends Emitter {
	monitors: string[] = [];
	constructor(public info: WindowInfo) { super(); }
	get id(): string { return this.info.id; }
	// xfw_window_get_class_ids on Broadway: { app id, class (when it differs) }
	getClassIds(): [string, string | null] { return [this.info.appId ? this.info.appId : 'UnknownAppID', null]; }
	getName(): string { return this.info.title; }
	getState(): number { return windowState(this.info); }
	getCapabilities(): number { return windowCapabilities(this.getState()); }
	// xfw_window_get_workspace: a pinned window has none on X11; Broadway's
	// single workspace has every window
	getWorkspace(): number | null { return this.info.sticky ? null : this.info.workspace; }
	isActive(): boolean { return this.info.active; }
}

export interface XfwServices {
	windows: WindowList;
	monitors(): MonitorInfo[];
}

export class Xfw extends Emitter {
	mGroupWindows = new KeyStore<XfwWindow, GroupWindow>();
	readonly workspaceGroup = new Emitter();
	private windows: XfwWindow[] = [];
	private active: XfwWindow | null = null;
	private subscription: Unsubscribe | null = null;
	// the desktop files of _xfw_g_desktop_app_info_get, for window icons
	desktopEntries: readonly DesktopEntry[] = [];

	// mInvalidClassIds; a Broadway window has one class id unless its
	// class differs from its app id, which WindowInfo does not carry
	readonly mInvalidClassIds = new Set([
		// https://gitlab.xfce.org/panel-plugins/xfce4-docklike-plugin/-/issues/75
		'wine',
		// https://gitlab.xfce.org/panel-plugins/xfce4-docklike-plugin/-/issues/21
		'brave-browser', 'chromium', 'google-chrome', 'vivaldi-stable', 'microsoft-edge',
	]);

	constructor(private readonly services: XfwServices) { super(); }

	private getGroupNameSys(window: XfwWindow): string {
		const classIds = window.getClassIds();
		if (classIds[0] !== '') {
			// On X11, the class-id is generally the right app-id, but there is sometimes
			// an inversion with the instance-id. If there is only one 'class_ids' (wayland),
			// it's considered valid anyway
			if (classIds[1] && this.mInvalidClassIds.has(toLowercase(classIds[0])))
				return classIds[1];
			return classIds[0];
		}
		// the /proc/<pid>/cmdline and window name fallbacks are unreachable:
		// class_ids[0] is never empty on Broadway
		return window.getName();
	}

	private computeMonitors(window: XfwWindow): string[] {
		return this.services.monitors().filter(monitor => intersects(monitor, window.info)).map(monitor => monitor.id);
	}

	init(): void {
		// xfw_set_client_type (XFW_CLIENT_TYPE_PAGER) has no counterpart: the
		// WindowList requests carry no source indication
		for (const info of this.services.windows.list()) {
			const window = new XfwWindow(info);
			window.monitors = this.computeMonitors(window);
			this.windows.push(window);
			if (info.active && !this.active) this.active = window;
		}
		this.subscription = this.services.windows.subscribe(event => this.windowEvent(event));
		// window<->workspace association only works on X11, where there is only one workspace group,
		// but it can be destroyed on wayland; the dummy manager's one group never is
		this.workspaceGroup.connect('active-workspace-changed', () => this.setVisibleGroups());
	}

	// the screen and window signals of one WindowList event
	windowEvent(event: WindowEvent): void {
		if (event.type === 'workspace-changed') {
			this.workspaceGroup.emit('active-workspace-changed');
			return;
		}
		if (event.type === 'removed') {
			const window = this.windows.find(w => w.id === event.id);
			if (!window) return;
			// xfw-screen-broadway.c window_closed: "window-closed" first, then
			// the active window becomes NULL, so Docklike finds no GroupWindow
			// for the previous active window and its group stays mActive
			this.windows.splice(this.windows.indexOf(window), 1);
			this.windowClosed(window);
			if (this.active === window) this.setActive(null);
			return;
		}
		if (event.type !== 'added' && event.type !== 'changed') return;
		const info = event.window;
		let window = this.windows.find(w => w.id === info.id);
		if (!window) {
			window = new XfwWindow(info);
			window.monitors = this.computeMonitors(window);
			this.windows.push(window);
			this.windowOpened(window);
			if (info.active) this.setActive(window);
			return;
		}
		const old = window.info;
		const oldState = window.getState();
		window.info = info;
		if ((old.appId || '') !== (info.appId || '')) {
			window.emit('icon-changed', window);
			window.emit('class-changed', window);
		} else if (old.icon !== info.icon) window.emit('icon-changed', window);
		if (old.title !== info.title) window.emit('name-changed', window);
		const state = window.getState();
		if (state !== oldState) {
			window.emit('state-changed', window, state ^ oldState, state);
			if ((state ^ oldState) & XfwWindowState.Active) {
				if (state & XfwWindowState.Active) this.setActive(window);
				else if (this.active === window) this.setActive(null);
			}
		}
		if (old.workspace !== info.workspace || old.sticky !== info.sticky) window.emit('workspace-changed', window);
		if (old.x !== info.x || old.y !== info.y || old.width !== info.width || old.height !== info.height) this.updateMonitors(window);
	}

	// _xfw_window_broadway_update_monitors
	updateMonitors(window: XfwWindow): void {
		const monitors = this.computeMonitors(window);
		if (monitors.length === window.monitors.length && monitors.every((m, i) => m === window.monitors[i])) return;
		window.monitors = monitors;
		window.emit('notify::monitors', window);
	}

	// the display's monitors changed (monitors_changed in xfw-window-broadway.c)
	monitorsChanged(): void {
		for (const window of [...this.windows]) this.updateMonitors(window);
	}

	private setActive(window: XfwWindow | null): void {
		if (this.active === window) return;
		const previous = this.active;
		this.active = window;
		this.activeWindowChanged(previous);
	}

	// "window-opened"
	private windowOpened(window: XfwWindow): void {
		const newWindow = this.createGroupWindow(window);
		this.mGroupWindows.pushSecond(window, newWindow);
		newWindow.mGroup.updateStyle();
		// the preview timeout of Settings::showPreviews: updatePreview is
		// X11 only, so it never draws in the wasm build
	}

	// "window-closed": the GroupWindow destructor runs when it is popped
	private windowClosed(window: XfwWindow): void {
		this.mGroupWindows.pop(window)?.destroy();
	}

	// "active-window-changed"
	private activeWindowChanged(previousActiveWindow: XfwWindow | null): void {
		const activeXfwWindow = this.getActiveWindow();
		if (activeXfwWindow !== null) {
			const activeWindow = this.mGroupWindows.get(activeXfwWindow);
			activeWindow?.mGroupMenuItem.setActiveClass(true);
		}
		if (previousActiveWindow !== null) {
			const prevWindow = this.mGroupWindows.get(previousActiveWindow);
			prevWindow?.mGroupMenuItem.setActiveClass(false);
		}
		this.setActiveWindow(previousActiveWindow);
		this.changed();
	}

	// set by the plugin: GroupWindow construction needs AppInfos and Dock
	createGroupWindow: (window: XfwWindow) => GroupWindow = () => { throw Error('Xfw used before Plugin::init'); };
	changed: () => void = () => {};

	finalize(): void {
		for (const [, groupWindow] of this.mGroupWindows.clear()) groupWindow.destroy();
		this.subscription?.();
		this.subscription = null;
	}

	getWindows(): readonly XfwWindow[] { return this.windows; }

	getActiveWindow(): XfwWindow | null {
		return this.active;
	}

	getGroupName(groupWindow: GroupWindow): string {
		return toLowercase(this.getGroupNameSys(groupWindow.mXfwWindow));
	}

	// xfw_workspace_activate of the window's workspace, then xfw_window_activate
	activate(groupWindow: GroupWindow, _timestamp: number): void {
		const workspace = groupWindow.mXfwWindow.getWorkspace();
		const id = groupWindow.mXfwWindow.id;
		void (async () => {
			try {
				if (workspace !== null)
					await this.services.windows.activateWorkspace(workspace);

				await this.services.windows.activate(id);
			} catch { /* the GError argument is NULL */ }
		})();
	}

	close(groupWindow: GroupWindow, _timestamp: number): void {
		this.services.windows.close(groupWindow.mXfwWindow.id).catch(() => {});
	}

	setMinimized(window: XfwWindow, minimized: boolean): void {
		const id = window.id;
		(minimized ? this.services.windows.minimize(id) : this.services.windows.unminimize(id)).catch(() => {});
	}

	setMaximized(window: XfwWindow, maximized: boolean): void {
		const id = window.id;
		(maximized ? this.services.windows.maximize(id) : this.services.windows.unmaximize(id)).catch(() => {});
	}

	setFullscreen(window: XfwWindow, fullscreen: boolean): void {
		const id = window.id;
		const run = fullscreen ? this.services.windows.fullscreen?.(id) : this.services.windows.unfullscreen(id);
		run?.catch(() => {});
	}

	getActiveWorkspace(): number { return this.services.windows.getWorkspace(); }

	setActiveWindow(previousActiveWindow: XfwWindow | null = null): void {
		const activeWindow = this.getActiveWindow();
		if (previousActiveWindow !== null) {
			const groupWindow = this.mGroupWindows.get(previousActiveWindow);
			if (groupWindow)
				groupWindow.onUnactivate();
		}
		if (activeWindow !== null)
			this.mGroupWindows.get(activeWindow)?.onActivate();
	}

	setVisibleGroups(): void {
		for (const xfwWindow of this.windows) {
			const groupWindow = this.mGroupWindows.get(xfwWindow);
			if (!groupWindow) continue;

			groupWindow.leaveGroup();
			groupWindow.updateState();
		}
		this.changed();
	}

	switchToLastWindow(timestamp: number): void {
		const list = this.mGroupWindows.mList;
		let it = 0;

		while (it !== list.length && list[it][1].getState(XfwWindowState.SkipTasklist))
			++it; // skip dialogs
		if (it !== list.length)
			++it; // skip current window

		while (it !== list.length) {
			if (!list[it][1].getState(XfwWindowState.SkipTasklist)) {
				list[it][1].activate(timestamp);
				return;
			}
			++it;
		}
	}

	// _xfw_g_desktop_app_info_get's "<id>.desktop" and lowercase steps, for
	// xfw_window_get_icon's application icon; GIO's search step is not run
	windowIconName(window: XfwWindow): string | null {
		const appId = window.getClassIds()[0];
		const lower = appId.toLowerCase();
		const entry = this.desktopEntries.find(e => e.id === appId + '.desktop')
			?? this.desktopEntries.find(e => e.id.toLowerCase() === lower + '.desktop')
			?? this.desktopEntries.find(e => e.id.toLowerCase().endsWith('.' + lower + '.desktop'));
		if (entry?.icon) return entry.icon;
		if (lower === 'thunar' || lower === 'org.xfce.thunar') return 'org.xfce.thunar';
		return null;
	}
}
