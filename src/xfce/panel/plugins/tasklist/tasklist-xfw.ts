// libxfce4windowing 4.20.7 with the vibeOS Broadway backend, as the
// tasklist sees it: xfw-window-broadway.c (window_apply signal order,
// window_capabilities_from_state, the request entry points),
// xfw-application-broadway.c (application names and instances),
// xfw-screen-broadway.c (window_closed, update_active),
// xfw-monitor-broadway.c (Broadway-N connectors), xfw-workspace-dummy.c and
// libxfce4windowing-private.c (_xfw_g_desktop_app_info_get). The objects
// mirror the vibeOS WindowList service, which carries what broadwayd's
// toplevel messages carry in the wasm build. LGPL-2.1-or-later.
import type { DesktopEntry, Unsubscribe, WindowEvent, WindowInfo, WindowList, WindowStateProvider } from '../../../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../../../vgtk/display.ts';

// handlers take the emitter first, then the signal arguments, as GSignal does
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SignalHandler = (...args: any[]) => void;
interface Connection { signal: string; handler: SignalHandler; data: unknown; live: boolean }

// the subset of GSignal the tasklist relies on: emission in connection order,
// disconnection during emission, and g_signal_handlers_disconnect_matched by
// data or by function, which return the number of handlers removed
export class XfwSignals {
	private connections: Connection[] = [];
	connect(signal: string, handler: SignalHandler, data: unknown): void {
		this.connections.push({ signal, handler, data, live: true });
	}
	emit(signal: string, ...args: unknown[]): void {
		for (const connection of [...this.connections])
			if (connection.live && connection.signal === signal) connection.handler(...args);
	}
	disconnectByData(data: unknown): number {
		return this.disconnectWhere(connection => connection.data === data);
	}
	disconnectByFunc(handler: SignalHandler, data: unknown): number {
		return this.disconnectWhere(connection => connection.handler === handler && connection.data === data);
	}
	handlerCount(data: unknown): number {
		return this.connections.filter(connection => connection.data === data).length;
	}
	private disconnectWhere(match: (connection: Connection) => boolean): number {
		let n = 0;
		this.connections = this.connections.filter(connection => {
			if (!match(connection)) return true;
			connection.live = false;
			n++;
			return false;
		});
		return n;
	}
}

// XfwWindowState (xfw-window.h)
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

// XfwWindowCapabilities (xfw-window.h)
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

// xfw-application-private.h and xfw-window-private.h
export const XFW_APPLICATION_FALLBACK_ICON_NAME = 'application-x-executable-symbolic';
export const XFW_WINDOW_FALLBACK_ICON_NAME = 'window-maximize-symbolic';

// the Name and Icon keys xfw_application_broadway_constructed reads
export interface XfwDesktopInfo { name?: string; icon?: string }
export type XfwDesktopLookup = (appId: string) => XfwDesktopInfo | undefined;

// _xfw_g_desktop_app_info_get: "<id>.desktop", then the lowercase id, then
// the first g_desktop_app_info_search hit. GIO ranks Name, Exec and Keywords
// tokens; garcon does not expose that ranking, so the search step takes the
// first entry whose id stem, Exec basename or Name starts with the lowercase
// id, in that order of preference
export function desktopAppInfoGet(entries: readonly DesktopEntry[], appId: string): XfwDesktopInfo | undefined {
	const byId = (id: string) => entries.find(entry => entry.id === id);
	let entry = byId(appId + '.desktop');
	const lower = appId.toLowerCase();
	if (!entry && lower !== appId) entry = byId(lower + '.desktop');
	if (!entry) {
		const stem = (e: DesktopEntry) => e.id.replace(/\.desktop$/, '').toLowerCase();
		const exec = (e: DesktopEntry) => (e.exec ?? '').trim().split(/\s+/)[0]?.split('/').pop()?.toLowerCase() ?? '';
		entry = entries.find(e => stem(e).startsWith(lower)) ?? entries.find(e => exec(e).startsWith(lower)) ?? entries.find(e => e.name.toLowerCase().startsWith(lower));
	}
	return entry ? { name: entry.name, icon: entry.icon } : undefined;
}

// the desktop Name, or the id with its first character in title case
function applicationName(classId: string, desktop: XfwDesktopInfo | undefined): string {
	return desktop?.name ?? classId.charAt(0).toUpperCase() + classId.slice(1);
}

export class XfwApplication extends XfwSignals {
	name: string;
	iconName: string | undefined;
	readonly windows: XfwWindow[] = [];
	constructor(readonly classId: string, desktop: XfwDesktopInfo | undefined) {
		super();
		this.iconName = desktop?.icon;
		this.name = applicationName(classId, desktop);
	}
	getName(): string { return this.name; }
	getClassId(): string { return this.classId; }
	// the GIcon of xfw_application_broadway_get_gicon
	getIconName(): string { return this.iconName || XFW_APPLICATION_FALLBACK_ICON_NAME; }
	// desktop entries reach the worker asynchronously, where the C reads them
	// at construction; late data takes the icon-changed and notify::name path
	updateDesktopInfo(desktop: XfwDesktopInfo | undefined): void {
		const name = applicationName(this.classId, desktop);
		if (desktop?.icon !== this.iconName) {
			this.iconName = desktop?.icon;
			this.emit('icon-changed', this);
		}
		if (name !== this.name) {
			this.name = name;
			this.emit('notify::name', this, 'name');
		}
	}
	// xfw_application_broadway_get_instance: one instance per GDK client,
	// whose pid the toplevel message carries
	getInstancePid(window: XfwWindow): number | undefined {
		return this.windows.includes(window) ? window.info.pid : undefined;
	}
}

export class XfwWindow extends XfwSignals {
	info: WindowInfo;
	state: number = XfwWindowState.None;
	capabilities: number = XfwWindowCapabilities.None;
	monitors: string[] = [];
	app!: XfwApplication;
	opened = false;
	closed = false;
	constructor(private readonly screen: XfwScreen, info: WindowInfo) {
		super();
		this.info = info;
	}
	get id(): string { return this.info.id; }
	getScreen(): XfwScreen { return this.screen; }
	getName(): string { return this.info.title; }
	getApplication(): XfwApplication { return this.app; }
	getState(): number { return this.state; }
	getCapabilities(): number { return this.capabilities; }
	isActive(): boolean { return (this.state & XfwWindowState.Active) !== 0; }
	isMinimized(): boolean { return (this.state & XfwWindowState.Minimized) !== 0; }
	isMaximized(): boolean { return (this.state & XfwWindowState.Maximized) !== 0; }
	isFullscreen(): boolean { return (this.state & XfwWindowState.Fullscreen) !== 0; }
	isShaded(): boolean { return (this.state & XfwWindowState.Shaded) !== 0; }
	isPinned(): boolean { return (this.state & XfwWindowState.Pinned) !== 0; }
	isUrgent(): boolean { return (this.state & XfwWindowState.Urgent) !== 0; }
	isSkipTasklist(): boolean { return (this.state & XfwWindowState.SkipTasklist) !== 0; }
	// a pinned window has no workspace (NULL in the C)
	getWorkspace(): number | null { return this.isPinned() ? null : this.info.workspace; }
	isOnWorkspace(workspace: number | null): boolean {
		return workspace !== null && (this.isPinned() || this.info.workspace === workspace);
	}
	isInViewport(workspace: number | null): boolean { return this.isOnWorkspace(workspace) && this.monitors.length > 0; }
	getMonitors(): string[] { return this.monitors; }
	// the GIcon of xfw_window_broadway_get_gicon: the published window icon,
	// then the application's Icon, then the fallback themed icon
	getIcon(): { url?: string; name?: string } {
		if (this.info.icon) return { url: this.info.icon };
		if (this.app?.iconName) return { name: this.app.iconName };
		return { name: XFW_WINDOW_FALLBACK_ICON_NAME };
	}

	// window_apply in xfw-window-broadway.c; the ACTIVE bit is update_active's
	apply(info: WindowInfo): void {
		const notify = this.opened;
		const appId = info.appId ? info.appId : 'UnknownAppID';
		const appChanged = this.app === undefined || appId !== this.app.classId;
		const nameChanged = info.title !== this.info.title;
		const iconChanged = info.icon !== this.info.icon;
		const workspaceChanged = info.workspace !== this.info.workspace || info.sticky !== this.info.sticky;
		const geometryChanged = info.x !== this.info.x || info.y !== this.info.y || info.width !== this.info.width || info.height !== this.info.height;
		const oldState = this.state;
		this.info = info;
		if (appChanged) {
			if (this.app) this.screen.releaseApplication(this.app, this);
			this.app = this.screen.getApplication(appId, this);
		}
		this.state = this.screen.windowStateOf(info) | (oldState & XfwWindowState.Active);
		const stateChangedMask = oldState ^ this.state;
		const capabilities = windowCapabilitiesFromState(this.state);
		const capabilitiesChangedMask = capabilities ^ this.capabilities;
		this.capabilities = capabilities;
		if (!notify) {
			this.monitors = this.screen.computeMonitors(this);
			return;
		}
		if (appChanged) {
			this.emit('notify::application', this, 'application');
			this.emit('icon-changed', this);
		} else if (iconChanged) this.emit('icon-changed', this);
		if (nameChanged) this.emit('name-changed', this);
		if (stateChangedMask !== 0) this.emit('state-changed', this, stateChangedMask, this.state);
		if (capabilitiesChangedMask !== 0) this.emit('capabilities-changed', this, capabilitiesChangedMask, this.capabilities);
		// Broadway's dummy workspace never changes; the vibeOS WM moves
		// windows between its own workspaces and reports it here
		if (workspaceChanged) this.emit('workspace-changed', this);
		if (geometryChanged) {
			this.emit('geometry-changed', this);
			this.updateMonitors();
		}
	}

	// _xfw_window_broadway_set_active
	setActive(active: boolean): void {
		if (this.isActive() === active) return;
		const old = this.state;
		this.state = active ? this.state | XfwWindowState.Active : this.state & ~XfwWindowState.Active;
		if (this.opened) this.emit('state-changed', this, old ^ this.state, this.state);
	}

	// _xfw_window_broadway_update_monitors
	updateMonitors(): void {
		const monitors = this.screen.computeMonitors(this);
		if (monitors.length === this.monitors.length && monitors.every((m, i) => m === this.monitors[i])) return;
		this.monitors = monitors;
		if (this.opened) this.emit('notify::monitors', this, 'monitors');
	}

	// the request entry points of xfw-window-broadway.c: activation and close
	// always reach broadwayd, the state requests need their capability, and
	// moves, resizes, pinning, shading and stacking layers are unsupported
	private request(run: () => Promise<void>): boolean {
		if (this.closed) return false;
		void this.screen.queue(run);
		return true;
	}
	activate(): boolean { return this.request(() => this.screen.windowList.activate(this.id)); }
	close(): boolean { return this.request(() => this.screen.windowList.close(this.id)); }
	setMinimized(minimized: boolean): boolean {
		const capability = minimized ? XfwWindowCapabilities.CanMinimize : XfwWindowCapabilities.CanUnminimize;
		if ((this.capabilities & capability) === 0) return false;
		return this.request(() => minimized ? this.screen.windowList.minimize(this.id) : this.screen.windowList.unminimize(this.id));
	}
	setMaximized(maximized: boolean): boolean {
		const capability = maximized ? XfwWindowCapabilities.CanMaximize : XfwWindowCapabilities.CanUnmaximize;
		if ((this.capabilities & capability) === 0) return false;
		return this.request(() => maximized ? this.screen.windowList.maximize(this.id) : this.screen.windowList.unmaximize(this.id));
	}
	setFullscreen(fullscreen: boolean): boolean {
		const capability = fullscreen ? XfwWindowCapabilities.CanFullscreen : XfwWindowCapabilities.CanUnfullscreen;
		if ((this.capabilities & capability) === 0) return false;
		const fn = fullscreen ? this.screen.windowList.fullscreen : this.screen.windowList.unfullscreen;
		return fn ? this.request(() => fn.call(this.screen.windowList, this.id)) : false;
	}
	// broadwayd has a single workspace, which holds every window
	moveToWorkspace(workspace: number): boolean {
		if (workspace === this.getWorkspace()) return true;
		if ((this.capabilities & XfwWindowCapabilities.CanChangeWorkspace) === 0) return false;
		return this.request(() => this.screen.windowList.moveToWorkspace(this.id, workspace));
	}
	startMove(): boolean { return false; }
	startResize(): boolean { return false; }
	setPinned(_pinned: boolean): boolean { return false; }
	setShaded(_shaded: boolean): boolean { return false; }
	setAbove(_above: boolean): boolean { return false; }
	setBelow(_below: boolean): boolean { return false; }
	// no window manager on Broadway stores taskbar button geometry
	setButtonGeometry(): boolean { return false; }
}

// window_capabilities_from_state in xfw-window-broadway.c: broadwayd never
// advertises move, resize, shade, layers or workspace changes
export function windowCapabilitiesFromState(state: number): number {
	const converters: [number, number, number][] = [
		[XfwWindowState.Minimized, XfwWindowCapabilities.CanUnminimize, XfwWindowCapabilities.CanMinimize],
		[XfwWindowState.Maximized, XfwWindowCapabilities.CanUnmaximize, XfwWindowCapabilities.CanMaximize],
		[XfwWindowState.Fullscreen, XfwWindowCapabilities.CanUnfullscreen, XfwWindowCapabilities.CanFullscreen],
	];
	let capabilities: number = XfwWindowCapabilities.None;
	for (const [bit, present, absent] of converters)
		capabilities |= (state & bit) !== 0 ? present : absent;
	if ((state & XfwWindowState.Minimized) !== 0)
		capabilities &= ~(XfwWindowCapabilities.CanFullscreen | XfwWindowCapabilities.CanMaximize);
	else if ((state & XfwWindowState.Fullscreen) !== 0)
		capabilities &= ~XfwWindowCapabilities.CanMaximize;
	return capabilities;
}

export interface XfwScreenOptions {
	windows: WindowList;
	windowState?: WindowStateProvider;
	desktop: XfwDesktopLookup;
	monitors: () => readonly MonitorInfo[];
	error?: (error: unknown) => void;
}

// XfwScreen and its single workspace group. Screen signals: window-opened,
// window-closed, active-window-changed, monitors-changed. Group signals:
// active-workspace-changed, viewports-changed.
export class XfwScreen extends XfwSignals {
	readonly windows: XfwWindow[] = [];
	private readonly byId = new Map<string, XfwWindow>();
	private readonly apps = new Map<string, XfwApplication>();
	private activeWindow: XfwWindow | null = null;
	private activeWorkspace: number;
	private unsubscribe: Unsubscribe[] = [];
	private actions: Promise<void> = Promise.resolve();
	constructor(readonly options: XfwScreenOptions) {
		super();
		this.activeWorkspace = options.windows.getWorkspace();
		for (const info of options.windows.list()) this.open(info);
		this.updateActive();
	}
	get windowList(): WindowList { return this.options.windows; }
	start(): void {
		if (this.unsubscribe.length) return;
		this.unsubscribe.push(this.options.windows.subscribe(event => this.handle(event)));
		const state = this.options.windowState?.subscribe(event => {
			if (event.type !== 'changed') return;
			const window = this.byId.get(event.state.id);
			if (window) window.apply(window.info);
		});
		if (state) this.unsubscribe.push(state);
	}
	dispose(): void {
		for (const remove of this.unsubscribe.splice(0)) remove();
	}
	// requests reach the WM in the order the tasklist made them
	queue(run: () => Promise<void>): Promise<void> {
		this.actions = this.actions.then(run).catch(error => this.options.error?.(error));
		return this.actions;
	}
	idle(): Promise<void> { return this.actions; }
	getWindows(): readonly XfwWindow[] { return this.windows; }
	getWindow(id: string): XfwWindow | undefined { return this.byId.get(id); }
	getActiveWindow(): XfwWindow | null { return this.activeWindow; }
	getActiveWorkspace(): number { return this.activeWorkspace; }
	getWorkspaces(): { id: number; name: string }[] { return this.options.windows.listWorkspaces(); }
	// xfw_workspace_activate on the group's workspace
	activateWorkspace(workspace: number): Promise<void> {
		return this.queue(() => this.options.windows.activateWorkspace(workspace));
	}
	// connectors as xfw-monitor-broadway.c names them
	getMonitors(): string[] { return this.options.monitors().map((_, i) => 'Broadway-' + i); }

	// window_state_from_broadway over the vibeOS window fields
	windowStateOf(info: WindowInfo): number {
		const extra = this.options.windowState?.get(info.id);
		let state: number = XfwWindowState.None;
		if (info.minimized) state |= XfwWindowState.Minimized;
		if (info.maximized) state |= XfwWindowState.Maximized;
		if (info.fullscreen || extra?.fullscreen) state |= XfwWindowState.Fullscreen;
		if (extra?.skipPager) state |= XfwWindowState.SkipPager;
		if (info.skipTaskbar) state |= XfwWindowState.SkipTasklist;
		if (info.sticky) state |= XfwWindowState.Pinned;
		if (extra?.shaded) state |= XfwWindowState.Shaded;
		if (info.urgent) state |= XfwWindowState.Urgent;
		return state;
	}

	// window_compute_monitors: every monitor the geometry intersects
	computeMonitors(window: XfwWindow): string[] {
		const { x, y, width, height } = window.info;
		const result: string[] = [];
		this.options.monitors().forEach((m, i) => {
			if (x < m.x + m.width && m.x < x + width && y < m.y + m.height && m.y < y + height) result.push('Broadway-' + i);
		});
		return result;
	}
	// XfwScreen::monitors-changed, which every window follows
	monitorsChanged(): void {
		this.emit('monitors-changed', this);
		for (const window of this.windows) window.updateMonitors();
	}

	// _xfw_application_broadway_get
	getApplication(appId: string, window: XfwWindow): XfwApplication {
		let app = this.apps.get(appId);
		if (!app) {
			app = new XfwApplication(appId, this.options.desktop(appId));
			this.apps.set(appId, app);
		}
		app.windows.unshift(window);
		return app;
	}
	// window_removed in xfw-application-broadway.c; the last reference drops
	// the application from the app_ids table
	releaseApplication(app: XfwApplication, window: XfwWindow): void {
		const index = app.windows.indexOf(window);
		if (index >= 0) app.windows.splice(index, 1);
		if (app.windows.length === 0 && this.apps.get(app.classId) === app) this.apps.delete(app.classId);
	}
	refreshDesktopInfo(): void {
		for (const app of this.apps.values()) app.updateDesktopInfo(this.options.desktop(app.classId));
	}

	private open(info: WindowInfo): void {
		const window = new XfwWindow(this, info);
		window.apply(info);
		this.byId.set(info.id, window);
		this.windows.push(window);
		window.opened = true;
		this.emit('window-opened', this, window);
	}

	// window_closed in xfw-screen-broadway.c
	private close(id: string): void {
		const window = this.byId.get(id);
		if (!window) return;
		window.closed = true;
		window.emit('closed', window);
		this.byId.delete(id);
		this.windows.splice(this.windows.indexOf(window), 1);
		this.emit('window-closed', this, window);
		if (window === this.activeWindow) this.setActiveWindow(null);
		this.releaseApplication(window.app, window);
	}

	private setActiveWindow(window: XfwWindow | null): void {
		if (window === this.activeWindow) return;
		const previous = this.activeWindow;
		this.activeWindow = window;
		this.emit('active-window-changed', this, previous);
	}

	// update_active: the new window first, so active-window-changed is
	// emitted once; a minimized window is never active
	private updateActive(): void {
		const active = this.windows.find(window => window.info.active && !window.info.minimized) ?? null;
		if (active) {
			active.setActive(true);
			this.setActiveWindow(active);
		}
		for (const window of this.windows)
			if (window !== active && window.isActive()) window.setActive(false);
		if (!active) this.setActiveWindow(null);
	}

	handle(event: WindowEvent): void {
		switch (event.type) {
			case 'added':
			case 'changed': {
				const window = this.byId.get(event.window.id);
				if (window) window.apply(event.window);
				else this.open(event.window);
				this.updateActive();
				break;
			}
			case 'removed':
				this.close(event.id);
				this.updateActive();
				break;
			case 'workspace-changed': {
				const previous = this.activeWorkspace;
				if (previous === event.workspace) return;
				this.activeWorkspace = event.workspace;
				this.emit('active-workspace-changed', this, previous);
				break;
			}
			case 'workspaces-changed':
				this.emit('viewports-changed', this);
				break;
		}
	}
}
