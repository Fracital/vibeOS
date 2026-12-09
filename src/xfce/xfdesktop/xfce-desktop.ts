// xfdesktop src/xfce-desktop.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-broadway.patch.
// Copyright (c) 2004-2007,2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker half of XfceDesktop: properties, workspace tracking, backdrop
// fetching and the GtkWidget state the application reads. The window, its
// drawing and its input live in xfce-desktop.view.ts; gtk_widget_queue_draw
// sends the current backdrop media to it, and the view mirrors pointer and
// focus state back (enter/leave and focus events).
// Out of scope (ENABLE_VIDEO_BACKDROP absent): smart-pause-video, the
// overlay, set_smart_pause_video, backdrop_overlapped_by_window,
// handle_overlap_by_window, window_geometry_cb, window_state_cb,
// screen_handlers_connect/disconnect, screen_active_window_cb, playbin_*,
// init_gst, configure_playbin, xfce_desktop_put_to_layer.
// Out of scope (ENABLE_X11 absent): root pixmap and compat properties.
// Out of scope (ENABLE_WAYLAND absent): layer-shell setup.
import { GObject } from '../../vgtk/object.ts';
import type { CloneValue } from '../../vgtk/shell.ts';
import type { PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbind } from './common/xfconf-binding.ts';
import type { GtkAccelGroup } from './common/gtk-accel.ts';
import { GetImageMode, type XfdesktopBackdropManager } from './backdrop/xfdesktop-backdrop-manager.ts';
import { XfdesktopBackdropMedia, XfdesktopBackdropMediaKind } from './backdrop/xfdesktop-backdrop-media.ts';
import { G_IO_ERROR, G_IO_ERROR_CANCELLED, type GError } from './backdrop/types.ts';
import type { DesktopBackdrop } from './messages.ts';
import {
	xfwScreenGetDefault, XfwMonitor,
	type XfwScreen, type XfwWorkspace, type XfwWorkspaceGroup, type XfwWorkspaceManager,
} from './xfw-screen.ts';

export interface GdkRectangle { x: number; y: number; width: number; height: number }
import type { XfceDesktopEvent, XfceDesktopHandle } from './xfce-desktop-handle.ts';

// xfdesktop-common.h
export const SINGLE_WORKSPACE_MODE = '/backdrop/single-workspace-mode';
export const SINGLE_WORKSPACE_NUMBER = '/backdrop/single-workspace-number';
const G_MAXINT16 = 32767;

/**
 * The GdkScreen the application passes to every desktop. Broadway's
 * compositing never changes, so composited-changed is never emitted.
 */
export class GdkScreen extends GObject {}

/** The view channel of the desktop window. */
export type DesktopViewSend = (type: string, payload?: CloneValue) => void;

/** Cloneable messages the worker half sends to xfce-desktop.view.ts. */
export interface DesktopWindowMessage {
	id: string;
	title: string;
	acceptFocus: boolean;
	canFocus: boolean;
	resizable: boolean;
	decorated: boolean;
}
export interface DesktopPlaceMessage {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
	move: boolean;
}

// setting_bindings
const settingBindings = [
	{ setting: SINGLE_WORKSPACE_MODE, type: 'boolean', property: 'single-workspace-mode' },
	{ setting: SINGLE_WORKSPACE_NUMBER, type: 'int', property: 'single-workspace-number' },
] as const;

/**
 * GDBus system bus stand-in. PlatformServices exposes only the session bus,
 * so g_bus_get_sync (G_BUS_TYPE_SYSTEM) fails the way GLib fails when the
 * default system bus socket is absent.
 */
export const SYSTEM_BUS_UNAVAILABLE = 'Could not connect: No such file or directory';

const defaultSystemBusWarn = (message: string): void => console.warn(message);
let systemBusUnavailableWarned = false;

// xfce-desktop.c set_accountsservice_user_bg
export function setAccountsserviceUserBg(_background: string | null, warn: (message: string) => void = defaultSystemBusWarn): void {
	const bus = null;
	const error = { message: SYSTEM_BUS_UNAVAILABLE };
	if (bus === null) {
		if (warn === defaultSystemBusWarn) {
			if (systemBusUnavailableWarned) return;
			systemBusUnavailableWarned = true;
		}
		warn('Failed to get system bus: ' + error.message);
		return;
	}
	// FindUserByName and the BackgroundFile Set call need the system bus.
}

export interface XfceDesktopProperties {
	screen: GdkScreen;
	monitor: XfwMonitor;
	channel: XfconfChannel | null;
	'property-prefix': string;
	'backdrop-manager': XfdesktopBackdropManager;
	/** Platform the default XfwScreen and the system bus come from. */
	services: PlatformServices;
	/** The window's view half. */
	send: DesktopViewSend;
	warn?: (message: string) => void;
}

export class XfceDesktop extends GObject implements XfceDesktopHandle {
	readonly id: string;
	private readonly send: DesktopViewSend;
	private readonly services: PlatformServices;
	private readonly warn: (message: string) => void;

	private gscreen!: GdkScreen;
	private xfwScreen!: XfwScreen;
	private monitor: XfwMonitor | null = null;
	private backdropManager!: XfdesktopBackdropManager;
	private workspaceManager!: XfwWorkspaceManager;

	private channel: XfconfChannel | null = null;
	private propertyPrefix = '';

	private workspaceGroup: XfwWorkspaceGroup | null = null;
	private workspaces: XfwWorkspace[] = [];
	private activeWorkspace: XfwWorkspace | null = null;

	private singleWorkspaceMode = true;
	private singleWorkspaceNum = -1;
	private singleWorkspace: XfwWorkspace | null = null;

	private backdropWorkspace: XfwWorkspace | null = null;
	private backdropLoadCancellable: AbortController | null = null;
	private pendingBackdropFetch: { forceReload: boolean } | null = null;
	private bmedia: XfdesktopBackdropMedia | null = null;
	private bgSurfaceRegion: GdkRectangle = { x: 0, y: 0, width: 0, height: 0 };

	private isActiveFlag = false;
	private hasPointer = false;

	private styleRefreshTimer: ReturnType<typeof setTimeout> | 0 = 0;

	// GtkWidget state the worker answers synchronously.
	private realized = false;
	private toplevelFocus = false;
	private grabbed = false;
	private destroyed = false;
	private readonly accelGroups: GtkAccelGroup[] = [];
	private readonly bindings: number[] = [];
	// g_signal_connect handler ids, per instance, for disconnect_by_data.
	private readonly groupHandlers = new Map<XfwWorkspaceGroup, number[]>();
	private managerHandlers: number[] = [];
	private backdropHandler = 0;
	private compositedHandler = 0;
	private lastDraw?: { type: string; payload: CloneValue };
	private lastWindow?: DesktopWindowMessage;
	private lastPlace?: DesktopPlaceMessage;

	// xfce-desktop.c xfce_desktop_new
	// xfce-desktop.c xfce_desktop_class_init: property defaults, signals and
	// vfuncs are the members below.
	// xfce-desktop.c xfce_desktop_init
	// xfce-desktop.c xfce_desktop_set_property, for the construct properties
	constructor(properties: XfceDesktopProperties) {
		super({});
		this.send = properties.send;
		this.services = properties.services;
		this.warn = properties.warn ?? defaultSystemBusWarn;
		this.id = properties.monitor.id;
		// xfce_desktop_init
		this.singleWorkspaceMode = true;
		this.singleWorkspaceNum = -1;
		// construct properties, in g_object_new argument order
		this.gscreen = properties.screen;
		this.monitorChanged(properties.monitor);
		this.channel = properties.channel;
		this.propertyPrefix = properties['property-prefix'];
		this.backdropManager = properties['backdrop-manager'];
		this.constructed();
	}

	// xfce-desktop.c xfce_desktop_get_property
	override getProperty<T>(name: string): T {
		switch (name) {
			case 'screen': return this.gscreen as T;
			case 'monitor': return this.monitor as T;
			case 'channel': return this.channel as T;
			case 'property-prefix': return this.propertyPrefix as T;
			case 'backdrop-manager': return this.backdropManager as T;
			case 'single-workspace-mode': return this.singleWorkspaceMode as T;
			case 'single-workspace-number': return this.singleWorkspaceNum as T;
			case 'active': return this.isActive() as T;
			default: return super.getProperty<T>(name);
		}
	}

	// xfce-desktop.c xfce_desktop_set_property, for the writable properties
	override setProperty(name: string, value: unknown): void {
		switch (name) {
			case 'single-workspace-mode':
				this.setSingleWorkspaceMode(value === true);
				break;
			case 'single-workspace-number': {
				// g_param_spec_int range 0..G_MAXINT16
				const number = Math.trunc(Number(value));
				if (Number.isFinite(number) && number >= 0 && number <= G_MAXINT16) this.setSingleWorkspaceNumber(number);
				break;
			}
			default:
				console.warn('XfceDesktop: invalid or construct-only property ' + name);
				return;
		}
		this.notify(name);
	}

	// xfce-desktop.c xfce_desktop_constructed
	private constructed(): void {
		// gtk_window_set_screen, set_type_hint (DESKTOP), set_accept_focus
		// (needed for the menu key and Shift+F10), set_can_focus (needed for
		// gtk_grab_add), set_resizable (FALSE), set_title, set_decorated.
		const window: DesktopWindowMessage = {
			id: this.id, title: 'Desktop', acceptFocus: true, canFocus: true, resizable: false, decorated: false,
		};
		this.lastWindow = window;
		this.send('desktop-window', window as unknown as CloneValue);

		// ENABLE_WAYLAND: gtk_layer_init_for_window, absent.

		if (this.channel !== null) {
			for (const binding of settingBindings) {
				this.bindings.push(xfconfGPropertyBind(this.channel, binding.setting, binding.type, this, binding.property));
			}
		}

		this.xfwScreen = xfwScreenGetDefault(this.services);
		const workspaceManager = this.xfwScreen.getWorkspaceManager();
		this.workspaceManager = workspaceManager;

		// ENABLE_VIDEO_BACKDROP: the overlay, absent.

		// watch for workspace changes
		for (const group of [...workspaceManager.listWorkspaceGroups()]) {
			this.workspaceGroupCreatedCb(workspaceManager, group);
		}
		this.managerHandlers.push(
			workspaceManager.connect('workspace-group-created', (manager, group: XfwWorkspaceGroup) => this.workspaceGroupCreatedCb(manager as XfwWorkspaceManager, group)),
			workspaceManager.connect('workspace-group-destroyed', (manager, group: XfwWorkspaceGroup) => this.workspaceGroupDestroyedCb(manager as XfwWorkspaceManager, group)),
		);

		this.backdropHandler = this.backdropManager.connect('backdrop-changed',
			(manager, monitor: XfwMonitor, workspace: XfwWorkspace) => this.managerBackdropChanged(manager as XfdesktopBackdropManager, monitor, workspace));

		if (this.singleWorkspaceNum === -1) {
			this.setSingleWorkspaceNumber(0);
		}
	}

	// xfce-desktop.c xfce_desktop_place_on_monitor
	private placeOnMonitor(): void {
		const geom = this.monitor!.getLogicalGeometry();
		// gtk_widget_set_size_request, then, under ENABLE_BROADWAY, gtk_window_move:
		// Broadway has no window manager and no layer-shell, so the desktop
		// is an ordinary toplevel that GDK positions itself, as on X11.
		const place: DesktopPlaceMessage = { id: this.id, x: geom.x, y: geom.y, width: geom.width, height: geom.height, move: true };
		this.lastPlace = place;
		this.send('desktop-place', place as unknown as CloneValue);
	}

	// xfce-desktop.c backdrop_loaded
	private backdropLoaded(bmedia: XfdesktopBackdropMedia | null, region: GdkRectangle | null, imageFile: string | null, error: GError | null): void {
		if (error !== null) {
			if (error.matches(G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				// backdrop loading cancelled
			} else {
				this.backdropLoadCancellable = null;
				console.info('Failed to load backdrop for monitor ' + this.monitor!.getConnector() + ': ' + error.message);
				this.send('desktop-backdrop-failed', this.id);
			}
		} else if (bmedia !== null) {
			this.backdropLoadCancellable = null;

			switch (bmedia.getKind()) {
				case XfdesktopBackdropMediaKind.Image:
					this.replaceBackdropMedia(bmedia);
					this.bgSurfaceRegion = { ...region! };

					// ENABLE_X11: root image property and compat properties, absent.

					if (this.monitor!.isPrimary()) {
						setAccountsserviceUserBg(imageFile, this.warn);
					}

					this.queueDraw();
					break;
				// ENABLE_VIDEO_BACKDROP: XFDESKTOP_BACKDROP_MEDIA_KIND_VIDEO, absent.
			}
		} else {
			console.warn('xfce-desktop.c: backdrop_loaded: code should not be reached');
		}
	}

	// xfce-desktop.c fetch_backdrop
	// Coalesce back-to-back fetch requests in the same microtask (for example
	// backdropManager.monitorChanged followed immediately by desktop.monitorChanged)
	// so we do not start and immediately abort a duplicate backdrop render.
	private fetchBackdrop(forceReload: boolean): void {
		if (!this.realized || this.backdropWorkspace === null) return;
		if (this.pendingBackdropFetch !== null) {
			if (forceReload) this.pendingBackdropFetch.forceReload = true;
			return;
		}
		this.pendingBackdropFetch = { forceReload };
		queueMicrotask(() => {
			const pending = this.pendingBackdropFetch;
			this.pendingBackdropFetch = null;
			if (!pending || this.destroyed || !this.realized || this.backdropWorkspace === null) return;
			if (this.backdropLoadCancellable !== null) {
				this.backdropLoadCancellable.abort();
			}
			const cancellable = new AbortController();
			this.backdropLoadCancellable = cancellable;

			this.backdropManager.getImageSurface(this.monitor!, this.backdropWorkspace, cancellable.signal,
				(bmedia, region, imageFile, error) => {
					if (!this.destroyed) this.backdropLoaded(bmedia, region, imageFile, error);
				},
				pending.forceReload ? GetImageMode.ImageForceReload : GetImageMode.ImageGetCached);
		});
	}

	// xfce-desktop.c screen_composited_changed_cb
	private screenCompositedChangedCb(): void {
		this.fetchBackdrop(false);
	}

	// xfce-desktop.c workspace_changed_cb
	private workspaceChangedCb(): void {
		this.updateBackdropWorkspace();
	}

	// xfce-desktop.c group_workspace_added
	private groupWorkspaceAdded(_group: XfwWorkspaceGroup, workspace: XfwWorkspace): void {
		if (!this.workspaces.includes(workspace)) {
			this.workspaces = [workspace, ...this.workspaces];
		}
		// Run this again; if single_workspace is NULL, it will try to populate it
		this.setSingleWorkspaceNumber(this.singleWorkspaceNum);
	}

	// xfce-desktop.c group_workspace_removed
	private groupWorkspaceRemoved(_group: XfwWorkspaceGroup, workspace: XfwWorkspace): void {
		this.workspaces = this.workspaces.filter(item => item !== workspace);
		if (this.activeWorkspace === workspace) {
			this.activeWorkspace = null;
		}
		if (this.singleWorkspace === workspace) {
			this.singleWorkspace = null;
		}
		if (this.backdropWorkspace === workspace) {
			this.backdropWorkspace = null;
			this.updateBackdropWorkspace();
		}
	}

	private connectGroup(group: XfwWorkspaceGroup, name: string, callback: (...args: any[]) => unknown): void {
		const ids = this.groupHandlers.get(group) ?? [];
		ids.push(group.connect(name, (_group, ...args) => callback(...args)));
		this.groupHandlers.set(group, ids);
	}

	private disconnectGroup(group: XfwWorkspaceGroup, names?: readonly string[]): void {
		const ids = this.groupHandlers.get(group);
		if (!ids) return;
		const keep: number[] = [];
		for (const id of ids) {
			const name = this.handlerNames.get(id);
			if (!names || (name !== undefined && names.includes(name))) {
				group.disconnect(id);
				this.handlerNames.delete(id);
			} else keep.push(id);
		}
		if (keep.length) this.groupHandlers.set(group, keep);
		else this.groupHandlers.delete(group);
	}

	private readonly handlerNames = new Map<number, string>();

	private connectGroupNamed(group: XfwWorkspaceGroup, name: string, callback: (...args: any[]) => unknown): void {
		this.connectGroup(group, name, callback);
		const ids = this.groupHandlers.get(group)!;
		this.handlerNames.set(ids[ids.length - 1], name);
	}

	// xfce-desktop.c group_monitor_added
	private groupMonitorAdded(group: XfwWorkspaceGroup, monitor: XfwMonitor): void {
		if (monitor === this.monitor) {
			this.workspaceGroup = group;
			this.connectGroupNamed(group, 'workspace-added', (workspace: XfwWorkspace) => this.groupWorkspaceAdded(group, workspace));
			this.connectGroupNamed(group, 'workspace-removed', (workspace: XfwWorkspace) => this.groupWorkspaceRemoved(group, workspace));
			this.connectGroupNamed(group, 'active-workspace-changed', () => this.workspaceChangedCb());
			for (const workspace of [...group.listWorkspaces()]) {
				this.groupWorkspaceAdded(this.workspaceGroup, workspace);
			}
			this.updateBackdropWorkspace();
		}
	}

	// xfce-desktop.c group_monitor_removed
	private groupMonitorRemoved(group: XfwWorkspaceGroup, monitor: XfwMonitor): void {
		if (monitor === this.monitor) {
			this.workspaceGroup = null;
			this.backdropWorkspace = null;
			this.activeWorkspace = null;

			this.disconnectGroup(group, ['workspace-added', 'workspace-removed', 'active-workspace-changed']);

			this.clearBackdropMedia();
		}
	}

	// xfce-desktop.c workspace_group_created_cb
	private workspaceGroupCreatedCb(_manager: XfwWorkspaceManager, group: XfwWorkspaceGroup): void {
		this.connectGroupNamed(group, 'monitor-added', (monitor: XfwMonitor) => this.groupMonitorAdded(group, monitor));
		this.connectGroupNamed(group, 'monitor-removed', (monitor: XfwMonitor) => this.groupMonitorRemoved(group, monitor));

		const monitors = group.getMonitors();
		if (this.monitor !== null && monitors.includes(this.monitor)) {
			this.groupMonitorAdded(group, this.monitor);
		}
	}

	// xfce-desktop.c workspace_group_destroyed_cb
	private workspaceGroupDestroyedCb(_manager: XfwWorkspaceManager, group: XfwWorkspaceGroup): void {
		this.groupMonitorRemoved(group, this.monitor!);
		this.disconnectGroup(group);
	}

	// xfce-desktop.c manager_backdrop_changed
	private managerBackdropChanged(_manager: XfdesktopBackdropManager, monitor: XfwMonitor, workspace: XfwWorkspace): void {
		if (monitor === this.monitor && workspace === this.backdropWorkspace) {
			this.fetchBackdrop(false);
		}
	}

	// xfce-desktop.c xfce_desktop_dispose
	private disposeDesktop(): void {
		if (this.styleRefreshTimer !== 0) {
			clearTimeout(this.styleRefreshTimer);
			this.styleRefreshTimer = 0;
		}

		// ENABLE_VIDEO_BACKDROP: xfw_screen handlers, absent.

		// g_signal_handlers_disconnect_by_data(desktop->monitor, desktop):
		// the desktop connects nothing to its monitor.

		if (this.backdropHandler) this.backdropManager.disconnect(this.backdropHandler);
		this.backdropHandler = 0;
		for (const id of this.managerHandlers.splice(0)) this.workspaceManager.disconnect(id);
		for (const group of [...this.workspaceManager.listWorkspaceGroups()]) {
			this.disconnectGroup(group);
		}
		for (const group of [...this.groupHandlers.keys()]) this.disconnectGroup(group);

		if (this.backdropLoadCancellable !== null) {
			this.backdropLoadCancellable.abort();
			this.backdropLoadCancellable = null;
		}
	}

	// xfce-desktop.c xfce_desktop_finalize
	private finalize(): void {
		this.workspaces = [];
		// g_object_unref (xfw_screen): the application releases the default screen.

		for (const id of this.bindings.splice(0)) xfconfGPropertyUnbind(id);
		this.channel = null;
		this.propertyPrefix = '';

		this.monitor = null;
	}

	// xfce-desktop.c xfce_desktop_realize. Runs from gtk_widget_show_all in
	// create_desktop, as the toplevel realizes when it is first shown.
	realize(): void {
		if (this.realized || this.destroyed) return;

		// ENABLE_WAYLAND: layer-shell configuration, absent.

		// chain up
		this.realized = true;

		this.placeOnMonitor();
		// gdk_window_lower and gtk_widget_add_events (GDK_EXPOSURE_MASK):
		// the view stacks the window below its siblings on desktop-place.

		this.compositedHandler = this.gscreen.connect('composited-changed', () => this.screenCompositedChangedCb());

		this.refresh();
	}

	// xfce-desktop.c xfce_desktop_unrealize
	private unrealize(): void {
		if (!this.realized) return;

		if (this.compositedHandler) this.gscreen.disconnect(this.compositedHandler);
		this.compositedHandler = 0;

		// ENABLE_X11: root image cleanup, absent.

		this.clearBackdropMedia();

		this.realized = false;
	}

	/**
	 * gtk_widget_queue_draw: the view runs xfce_desktop_draw, so it gets
	 * what draw_backdrop_media reads: the media's image surface and
	 * bg_surface_region. No surface means the opaque black fallback.
	 */
	queueDraw(): void {
		if (!this.realized || this.destroyed) return;
		const surface = this.bmedia?.getImageSurface() ?? null;
		const backdrop: DesktopBackdrop | null = surface !== null ? { monitorId: this.id, surface, region: { ...this.bgSurfaceRegion } } : null;
		this.lastDraw = backdrop !== null
			? { type: 'desktop-backdrop', payload: backdrop as unknown as CloneValue }
			: { type: 'desktop-backdrop-clear', payload: this.id };
		this.send(this.lastDraw.type, this.lastDraw.payload);
	}

	/** The view (re)started: recreate the window state and draw, as an expose does. */
	redraw(): void {
		if (this.destroyed) return;
		if (this.lastWindow) this.send('desktop-window', this.lastWindow as unknown as CloneValue);
		if (this.realized && this.lastPlace) this.send('desktop-place', this.lastPlace as unknown as CloneValue);
		if (this.lastDraw) this.send(this.lastDraw.type, this.lastDraw.payload);
	}

	// xfce-desktop.c xfce_desktop_enter_leave_event, for the crossing the
	// view reports. GtkWindow's own enter/leave handlers return FALSE.
	enterLeaveEvent(enter: boolean): boolean {
		const oldIsActive = this.isActive();

		this.hasPointer = enter;

		const ret = false;

		if (oldIsActive !== this.isActive()) {
			this.notify('active');
		}

		return ret;
	}

	// xfce-desktop.c xfce_desktop_focus_in_out_event, for the toplevel focus
	// change the view reports. GtkWindow's focus handler updates
	// has-toplevel-focus before this runs.
	focusInOutEvent(focusIn: boolean): boolean {
		const hasFocus = focusIn;

		this.toplevelFocus = hasFocus;
		const ret = false;

		if ((hasFocus && !this.isActiveFlag) || (!hasFocus && this.isActiveFlag)) {
			this.notify('active');
		}

		return ret;
	}

	// xfce-desktop.c style_refresh_cb
	private styleRefreshCb(): boolean {
		this.styleRefreshTimer = 0;

		if (!this.realized) return false;

		if (this.workspaces.length === 0) {
			return false;
		}

		this.queueDraw();

		// gtk_widget_reset_style on each child: the view's children take
		// theme CSS directly, so there is no cached style to drop.
		this.send('desktop-reset-style', this.id);

		return false;
	}

	// xfce-desktop.c xfce_desktop_style_updated, for the style change the
	// view reports.
	styleUpdated(): void {
		if (this.styleRefreshTimer !== 0) {
			clearTimeout(this.styleRefreshTimer);
		}

		// g_idle_add_full (G_PRIORITY_LOW)
		this.styleRefreshTimer = setTimeout(() => this.styleRefreshCb(), 0);

		// chain up: GtkWindow style_updated has no worker-side effect.
	}

	// xfce-desktop.c update_backdrop_workspace
	private updateBackdropWorkspace(): boolean {
		if (this.workspaceGroup !== null) {
			this.activeWorkspace = this.workspaceGroup.getActiveWorkspace();
		} else {
			this.activeWorkspace = null;
		}

		const oldBackdropWorkspace = this.backdropWorkspace;

		if (this.singleWorkspaceMode && this.singleWorkspace !== null) {
			this.backdropWorkspace = this.singleWorkspace;
		} else if (this.activeWorkspace !== null) {
			this.backdropWorkspace = this.activeWorkspace;
		} else {
			let lowestWorkspace: XfwWorkspace | null = null;

			for (const workspace of this.workspaces) {
				if (lowestWorkspace === null || workspace.getNumber() < lowestWorkspace.getNumber()) {
					lowestWorkspace = workspace;
				}
			}
			this.backdropWorkspace = lowestWorkspace;
		}

		if (this.backdropWorkspace !== oldBackdropWorkspace || this.bmedia === null) {
			this.fetchBackdrop(false);
			return true;
		}
		return false;
	}

	// xfce-desktop.c clear_backdrop_media
	private clearBackdropMedia(): void {
		// ENABLE_VIDEO_BACKDROP: playbin teardown, absent.
		this.bmedia = null;
	}

	// xfce-desktop.c replace_backdrop_media
	private replaceBackdropMedia(bmedia: XfdesktopBackdropMedia | null): void {
		if (!XfdesktopBackdropMedia.equal(this.bmedia, bmedia)) {
			// ENABLE_VIDEO_BACKDROP: init_gst for video media, absent.
			this.clearBackdropMedia();

			if (bmedia !== null) {
				switch (bmedia.getKind()) {
					case XfdesktopBackdropMediaKind.Image:
						this.bmedia = bmedia;
						break;
					// ENABLE_VIDEO_BACKDROP: video media, absent.
				}
			}
		}
	}

	// xfce-desktop.c xfce_desktop_get_monitor, as the handle contract has it:
	// the monitor's MonitorInfo. XfwScreen.monitorForInfo maps it back.
	getMonitor(): MonitorInfo {
		return this.monitor!.getInfo();
	}

	// xfce-desktop.c xfce_desktop_get_monitor, the XfwMonitor itself, for
	// callers that compare monitors by identity.
	getXfwMonitor(): XfwMonitor {
		return this.monitor!;
	}

	// xfce-desktop.c xfce_desktop_monitor_changed
	monitorChanged(monitor: MonitorInfo | XfwMonitor): void {
		if (monitor == null) {
			console.error('xfce_desktop_monitor_changed: assertion XFW_IS_MONITOR(monitor) failed');
			return;
		}
		const xfwMonitor = monitor instanceof XfwMonitor ? monitor : xfwScreenGetDefault(this.services).monitorForInfo(monitor);

		const newMonitor = this.monitor !== xfwMonitor;

		if (newMonitor) {
			this.monitor = xfwMonitor;
		}

		if (this.realized) {
			this.placeOnMonitor();
			this.fetchBackdrop(true);
		}

		if (newMonitor) {
			this.notify('monitor');
		}
	}

	// xfce-desktop.c xfce_desktop_set_single_workspace_mode
	private setSingleWorkspaceMode(singleWorkspace: boolean): void {
		if (singleWorkspace !== this.singleWorkspaceMode) {
			this.singleWorkspaceMode = singleWorkspace;
			this.updateBackdropWorkspace();
		}
	}

	// xfce-desktop.c xfce_desktop_set_single_workspace_number
	private setSingleWorkspaceNumber(workspaceNum: number): void {
		if (workspaceNum >= 0 && (workspaceNum !== this.singleWorkspaceNum || this.singleWorkspace === null)) {
			this.singleWorkspaceNum = workspaceNum;

			this.singleWorkspace = null;
			for (const workspace of this.workspaces) {
				if (workspace.getNumber() === workspaceNum) {
					this.singleWorkspace = workspace;
					break;
				}
			}

			this.updateBackdropWorkspace();
		}
	}

	// xfce-desktop.c xfce_desktop_set_is_active
	setIsActive(active: boolean): void {
		if (active !== this.isActiveFlag) {
			this.isActiveFlag = active;

			if (!this.hasToplevelFocus()) {
				this.notify('active');
			}
		}
	}

	// xfce-desktop.c xfce_desktop_is_active
	isActive(): boolean {
		return this.isActiveFlag || this.hasPointer || this.hasToplevelFocus();
	}

	// xfce-desktop.c xfce_desktop_refresh
	refresh(): void {
		if (this.backdropWorkspace !== null) {
			this.fetchBackdrop(true);
		}
	}

	// xfce-desktop.c xfce_desktop_cycle_backdrop
	cycleBackdrop(): void {
		if (this.backdropWorkspace !== null) {
			this.backdropManager.cycleBackdrop(this.monitor!, this.backdropWorkspace);
		}
	}

	/** xfdesktop_backdrop_manager_can_cycle_backdrop for this desktop's monitor and backdrop workspace. */
	canCycleBackdrop(): boolean {
		return this.monitor !== null && this.backdropWorkspace !== null && this.backdropManager.canCycleBackdrop(this.monitor, this.backdropWorkspace);
	}

	hasToplevelFocus(): boolean {
		return this.toplevelFocus;
	}

	getScaleFactor(): number {
		return Math.max(1, Math.round(this.monitor?.getInfo().scale ?? 1));
	}

	getRealized(): boolean {
		return this.realized;
	}

	/** gtk_widget_has_screen and gtk_widget_get_screen. */
	getScreen(): GdkScreen {
		return this.gscreen;
	}

	/** gtk_widget_has_grab, gtk_grab_add, gtk_grab_remove. The DOM pointer
	 * capture is the view's; the worker records the grab GTK would hold. */
	hasGrab(): boolean { return this.grabbed; }
	grabAdd(): void { this.grabbed = true; }
	grabRemove(): void { this.grabbed = false; }

	/** gtk_window_add_accel_group */
	addAccelGroup(group: GtkAccelGroup): void {
		if (!this.accelGroups.includes(group)) this.accelGroups.push(group);
	}

	/** gtk_widget_show_all on the toplevel. */
	showAll(): void {
		this.realize();
	}

	sendView(type: string, payload?: CloneValue): void {
		if (!this.destroyed) this.send(type, payload);
	}

	/**
	 * A GdkEvent from the view window. Key presses go to the window's accel
	 * groups, as gtk_window_activate_key does; the rest are emitted as the
	 * GtkWidget event signals. Returns the handlers' result.
	 */
	handleEvent(event: XfceDesktopEvent): boolean {
		if (this.destroyed) return false;
		switch (event.type) {
			case 'key-press':
				for (const group of this.accelGroups) if (event.key && group.activate(event.key, event.state ?? 0)) return true;
				return false;
			case 'button-press':
			case '2button-press':
			case '3button-press':
				return this.emit('button-press-event', event) === true;
			case 'button-release':
				return this.emit('button-release-event', event) === true;
			case 'scroll':
				return this.emit('scroll-event', event) === true;
			case 'delete':
				return this.emit('delete-event', event) === true;
		}
	}

	/** GtkWidget::popup-menu, from the menu key the view did not consume. */
	popupMenu(): boolean {
		if (this.destroyed) return false;
		return this.emit('popup-menu') === true;
	}

	// gtk_widget_destroy: dispose runs xfce_desktop_dispose, then GtkWidget
	// emits destroy and the toplevel unrealizes; finalize follows the last unref.
	destroy(): void {
		if (this.destroyed) return;
		this.disposeDesktop();
		this.emit('destroy');
		this.unrealize();
		this.destroyed = true;
		this.send('desktop-remove', this.id);
		this.finalize();
		super.dispose();
	}

	override dispose(): void {
		this.destroy();
	}
}
