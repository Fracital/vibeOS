// xfdesktop src/xfdesktop-backdrop-manager.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2004-2007,2022-2024 Brian Tarricone, <brian@tarricone.org>
// Copyright (C) 2002-2003 Jasper Huijsmans (huysmans@users.sourceforge.net)
// Copyright (C) 2003 Benedikt Meurer <benedikt.meurer@unix-ag.uni-siegen.de>
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side. XfwScreen is PlatformServices. An XfwMonitor is any of the
// monitor shapes callers hold (XfwMonitorLike), identified by its display
// id since display snapshots are new objects; an XfwWorkspace is any of the
// workspace shapes (XfwWorkspaceLike), identified by its number. Signals
// carry the caller's own objects. The GCancellable a caller passes is an
// AbortSignal. The surface handed to
// GetImageSurfaceCallback is the CairoImageSurface the renderer produced.
import { GObject } from '../../../vgtk/object.ts';
import type { MonitorInfo } from '../../../vgtk/display.ts';
import type { PlatformServices, WorkspaceInfo, XfconfChannel } from '../../../vgtk/platform/index.ts';
import { ColorStyle, GError, G_IO_ERROR, G_IO_ERROR_CANCELLED, ImageStyle, SINGLE_WORKSPACE_MODE, SINGLE_WORKSPACE_NUMBER, gReturnIfFailWarning, type Rgba } from './types.ts';
import { xfdesktopBackdropCyclerNew, type XfdesktopBackdropCycler, type XfdesktopBackdropCyclerIo } from './xfdesktop-backdrop-cycler.ts';
import { xfdesktopBackdropRender } from './xfdesktop-backdrop-renderer.ts';
import type { XfdesktopBackdropMedia } from './xfdesktop-backdrop-media.ts';
import { XfdesktopFileMonitor, GFileMonitorEvent } from './file-monitor.ts';

/** XfwScreen and GIO for the manager: the PlatformServices it uses. */
export type XfdesktopBackdropScreen = Pick<PlatformServices, 'display' | 'fs'> & {
	/** xfw_screen_get_workspace_manager: anything listing XfwWorkspaceLike. */
	windows: { listWorkspaces(): readonly XfwWorkspaceLike[] };
	hasMediaMimeType?(path: string): Promise<boolean>;
};

export interface GdkRectangle {
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * GetImageSurfaceCallback: only one of bmedia+surfaceRegion+imageFile or
 * error is non-null. surfaceRegion is the part of the surface that applies
 * to the desktop, in device pixels.
 */
export type GetImageSurfaceCallback<T = unknown> = (
	bmedia: XfdesktopBackdropMedia | null,
	surfaceRegion: GdkRectangle | null,
	imageFile: string | null,
	error: GError | null,
	userData: T,
) => void;

export enum GetImageMode {
	ImageGetCached = 0,
	ImageForceReload = 1,
}

/**
 * XfwMonitor as callers hold it: a display MonitorInfo, xfw-screen.ts's
 * XfwMonitor (getInfo) or the file icon manager's monitor record (info).
 */
export type XfwMonitorLike = MonitorInfo | { readonly id: string; getInfo(): MonitorInfo } | { readonly id: string; info: MonitorInfo };
/**
 * XfwWorkspace as callers hold it: a WorkspaceInfo, xfw-screen.ts's
 * XfwWorkspace (getNumber) or the workspace number itself.
 */
export type XfwWorkspaceLike = WorkspaceInfo | { readonly id: number; getNumber(): number } | number;

export function xfwMonitorInfo(monitor: XfwMonitorLike): MonitorInfo {
	if ('getInfo' in monitor && typeof monitor.getInfo === 'function') return monitor.getInfo();
	if ('info' in monitor && monitor.info) return monitor.info;
	return monitor as MonitorInfo;
}

interface Monitor {
	xfwmonitor: XfwMonitorLike;
	identifier: string;
	refCount: number;
}

interface Backdrop {
	manager: XfdesktopBackdropManager;
	bmedia: XfdesktopBackdropMedia | null;
	width: number;
	height: number;
	imageFile: string | null;
	imageFileMonitor: XfdesktopFileMonitor | null;
	cycler: XfdesktopBackdropCycler | null;
	isSpanning: boolean;
}

interface RenderInstanceData {
	cancellable: AbortSignal;
	cancellationForward: (() => void) | null;
	monitor: Monitor;
	callback: GetImageSurfaceCallback<any>;
	callbackUserData: unknown;
	// the manager whose screen answers the monitor geometry in
	// notify_complete, even after rdata->manager was cleared
	ownerForNotify: XfdesktopBackdropManager;
}

interface RenderData {
	manager: XfdesktopBackdropManager | null;

	mainCancellable: AbortController;
	propertyPrefix: string | null;
	isSpanning: boolean;
	imageFile: string | null;

	instances: RenderInstanceData[];
}

// xfw_monitor_get_connector. The browser's single Broadway output keeps the
// wasm build's settings key, as xfdesktop.worker.ts pathForMonitor does.
export function xfwMonitorGetConnector(monitor: XfwMonitorLike): string {
	if ('getConnector' in monitor && typeof monitor.getConnector === 'function') return monitor.getConnector();
	const info = xfwMonitorInfo(monitor);
	return (info as MonitorInfo & { connector?: string }).connector ?? (info.id === 'viewport' ? 'Broadway-0' : info.id);
}

// xfw_workspace_get_number. The port's workspace ids are the numbers
// xfdesktop.worker.ts already builds property prefixes from.
export function xfwWorkspaceGetNumber(workspace: XfwWorkspaceLike): number {
	if (typeof workspace === 'number') return workspace;
	if ('getNumber' in workspace && typeof workspace.getNumber === 'function') return workspace.getNumber();
	return workspace.id;
}

// gdk_rectangle_union
function gdkRectangleUnion(a: GdkRectangle, b: GdkRectangle): GdkRectangle {
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

// strtol(s, NULL, 10)
function strtol(s: string): number {
	const match = /^\s*([+-]?\d+)/.exec(s);
	return match ? Number.parseInt(match[1], 10) : 0;
}

// xfconf_channel_get_bool, _get_int and _get_string: a value of another
// type yields the default
function channelGetBool(channel: XfconfChannel, property: string, fallback: boolean): boolean {
	const value = channel.getCached<unknown>(property);
	return typeof value === 'boolean' ? value : fallback;
}

function channelGetInt(channel: XfconfChannel, property: string, fallback: number): number {
	const value = channel.getCached<unknown>(property);
	return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function channelGetString(channel: XfconfChannel, property: string, fallback: string | null): string | null {
	const value = channel.getCached<unknown>(property);
	return typeof value === 'string' ? value : fallback;
}

// xfdesktop-backdrop-manager.c fetch_color. The cached value is unwrapped,
// so an array of four numbers stands for G_TYPE_DOUBLE elements.
export function fetchColor(channel: BackdropSettingsReader, propertyName: string): Rgba {
	const color = channel.getCached<unknown>(propertyName);
	if (Array.isArray(color) && color.length === 4 && color.every((value) => typeof value === 'number')) {
		return [color[0], color[1], color[2], color[3]];
	}
	return [1, 1, 1, 1];
}

export class XfdesktopBackdropManager extends GObject {
	channel: XfconfChannel;
	xfwScreen: XfdesktopBackdropScreen;
	workspaceManager: XfdesktopBackdropScreen['windows'] | null = null;

	monitors: Monitor[] = [];
	backdrops = new Map<string, Backdrop>();

	inProgressRendering = new Map<string, RenderData>();

	// MONITOR_QUARK qdata on each XfwMonitor
	private readonly monitorQdata = new Map<string, Monitor>();
	private readonly callerWorkspaces = new Map<number, XfwWorkspaceLike>();
	// g_object_add_weak_pointer(manager, &rdata->manager)
	private readonly weakRenderData = new Set<RenderData>();
	private screenMonitors: MonitorInfo[] = [];
	private screenSignal: (() => void) | null = null;
	private channelSignal = 0;

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_new
	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_class_init:
	// construct-only screen and channel, signal backdrop-changed (monitor,
	// workspace), run last.
	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_init
	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_set_property
	constructor(screen: XfdesktopBackdropScreen, channel: XfconfChannel) {
		super();
		this.xfwScreen = screen;
		this.channel = channel;
		this.constructed();
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_get_property
	override getProperty<T>(name: string): T {
		switch (name) {
			case 'screen':
				return this.xfwScreen as T;
			case 'channel':
				return this.channel as T;
			default:
				console.warn('invalid property id for "' + name + '" in XfdesktopBackdropManager');
				return undefined as T;
		}
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_constructed
	private constructed(): void {
		this.workspaceManager = this.xfwScreen.windows;

		// XfwScreen::monitor-removed, from the display's monitor list
		this.screenMonitors = this.xfwScreen.display.monitors();
		this.screenSignal = this.xfwScreen.display.subscribe(monitors => {
			const ids = new Set(monitors.map(monitor => monitor.id));
			const removed = this.screenMonitors.filter(monitor => !ids.has(monitor.id));
			this.screenMonitors = monitors;
			for (const monitor of removed) this.screenMonitorRemoved(monitor);
		});

		this.channelSignal = this.channel.connect('property-changed', (_channel: XfconfChannel, propertyName: string, value: unknown) => {
			this.channelPropertyChanged(propertyName, value);
		});
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_finalize
	override dispose(): void {
		this.screenSignal?.();
		this.screenSignal = null;
		if (this.channelSignal) this.channel.disconnect(this.channelSignal);
		this.channelSignal = 0;

		this.inProgressRendering.clear();

		for (const monitor of this.monitors.splice(0)) this.monitorUnref(monitor);
		for (const backdrop of this.backdrops.values()) backdropFree(backdrop);
		this.backdrops.clear();

		for (const rdata of this.weakRenderData) rdata.manager = null;
		this.weakRenderData.clear();

		super.dispose();
	}

	// xfw_monitor_get_physical_geometry: device pixels of the monitor's
	// current geometry
	private monitorGetPhysicalGeometry(xfwmonitor: XfwMonitorLike): GdkRectangle {
		const info = xfwMonitorInfo(xfwmonitor);
		const current = this.xfwScreen.display.monitors().find(monitor => monitor.id === info.id) ?? info;
		const scale = current.scale || 1;
		return {
			x: Math.round(current.x * scale),
			y: Math.round(current.y * scale),
			width: Math.round(current.width * scale),
			height: Math.round(current.height * scale),
		};
	}

	// xfdesktop-backdrop-manager.c monitor_ref
	private monitorRef(monitor: Monitor): Monitor {
		monitor.refCount++;
		return monitor;
	}

	// xfdesktop-backdrop-manager.c monitor_unref
	private monitorUnref(monitor: Monitor): void {
		if (--monitor.refCount === 0) {
			const id = xfwMonitorInfo(monitor.xfwmonitor).id;
			if (this.monitorQdata.get(id) === monitor) this.monitorQdata.delete(id);
		}
	}

	// xfdesktop-backdrop-manager.c monitor_new
	private monitorNew(xfwmonitor: XfwMonitorLike): Monitor {
		const monitor: Monitor = {
			refCount: 1,
			xfwmonitor,
			// TODO: this is what we use now, but it would be better to use _get_identifier()
			// after migrating config.
			identifier: xfwMonitorGetConnector(xfwmonitor),
		};

		this.monitorQdata.set(xfwMonitorInfo(xfwmonitor).id, monitor);

		this.monitors.push(monitor);

		return monitor;
	}

	// xfdesktop-backdrop-manager.c monitor_get_identifier
	private monitorGetIdentifier(monitor: Monitor): string {
		return monitor.identifier;
	}

	// xfdesktop-backdrop-manager.c get_or_create_monitor
	// A monitor first met as the display's MonitorInfo (the first monitor of
	// build_property_prefix) takes the caller's object once a caller passes
	// one, so backdrop-changed carries what the caller compares against.
	private getOrCreateMonitor(xfwmonitor: XfwMonitorLike, fromCaller = true): Monitor {
		let monitor = this.monitorQdata.get(xfwMonitorInfo(xfwmonitor).id);
		if (monitor === undefined) {
			monitor = this.monitorNew(xfwmonitor);
		} else if (fromCaller && monitor.xfwmonitor !== xfwmonitor && xfwMonitorInfo(monitor.xfwmonitor) === monitor.xfwmonitor) {
			monitor.xfwmonitor = xfwmonitor;
		}

		return monitor;
	}

	// xfdesktop-backdrop-manager.c monitor_get_from_identifier
	private monitorGetFromIdentifier(monitors: Monitor[], identifier: string): Monitor | null {
		for (let i = 0; i < monitors.length; ++i) {
			const monitor = monitors[i];
			if (identifier === monitor.identifier) {
				return monitor;
			}
		}

		return null;
	}

	// gdk_screen_get_number on the Broadway display
	private screenNumber(): number {
		return 0;
	}

	// xfdesktop-backdrop-manager.c build_property_prefix_prefix
	private buildPropertyPrefixPrefix(monitor: Monitor): string {
		return '/backdrop/screen' + this.screenNumber() + '/monitor' + this.monitorGetIdentifier(monitor) + '/';
	}

	// xfdesktop-backdrop-manager.c build_property_prefix
	private buildPropertyPrefix(xfwmonitor: XfwMonitorLike, workspace: XfwWorkspaceLike): { prefix: string; monitor: Monitor; isSpanning: boolean } | null {
		// DBG("entering(mon=%s, ws=%s)")

		const screenNum = this.screenNumber();

		let workspaceNum: number;
		if (channelGetBool(this.channel, SINGLE_WORKSPACE_MODE, false)) {
			workspaceNum = channelGetInt(this.channel, SINGLE_WORKSPACE_NUMBER, 0);
		} else {
			workspaceNum = xfwWorkspaceGetNumber(workspace);
		}
		if (typeof workspace !== 'number') this.callerWorkspaces.set(xfwWorkspaceGetNumber(workspace), workspace);

		const xfwmonitors = this.xfwScreen.display.monitors();
		const firstXfwmonitor = xfwmonitors.length ? xfwmonitors[0] : null;
		if (firstXfwmonitor === null) {
			gReturnIfFailWarning('build_property_prefix', 'first_xfwmonitor != NULL');
			return null;
		}
		const firstMonitor = this.getOrCreateMonitor(firstXfwmonitor, false);

		const spanMonitorPropertyPrefix = '/backdrop/screen' + screenNum + '/monitor' + this.monitorGetIdentifier(firstMonitor) + '/workspace' + workspaceNum;
		const firstImageStyleProp = spanMonitorPropertyPrefix + '/image-style';
		const firstImageStyle = channelGetInt(this.channel, firstImageStyleProp, ImageStyle.None);

		const theMonitor = this.getOrCreateMonitor(xfwmonitor);

		if (firstImageStyle === ImageStyle.SpanningScreens) {
			return { prefix: spanMonitorPropertyPrefix, monitor: theMonitor, isSpanning: true };
		} else {
			return {
				prefix: '/backdrop/screen' + screenNum + '/monitor' + this.monitorGetIdentifier(theMonitor) + '/workspace' + workspaceNum,
				monitor: theMonitor,
				isSpanning: false,
			};
		}
	}

	// xfdesktop-backdrop-manager.c find_workspace_by_number
	// The workspace object a caller last passed for that number stands for
	// the XfwWorkspace the C list holds.
	private findWorkspaceByNumber(number: number): XfwWorkspaceLike | null {
		if (this.workspaceManager === null) {
			gReturnIfFailWarning('find_workspace_by_number', 'XFW_IS_WORKSPACE_MANAGER(manager)');
			return null;
		}
		if (!(number >= 0)) {
			gReturnIfFailWarning('find_workspace_by_number', 'number >= 0');
			return null;
		}

		for (const workspace of this.workspaceManager.listWorkspaces()) {
			if (number === xfwWorkspaceGetNumber(workspace)) {
				return this.callerWorkspaces.get(number) ?? workspace;
			}
		}

		return null;
	}

	// xfdesktop-backdrop-manager.c parse_property_prefix
	private parsePropertyPrefix(propertyPrefix: string): { screenNum: number; monitor: Monitor; workspace: XfwWorkspaceLike } | null {
		const name = propertyPrefix[0] === '/' ? propertyPrefix.slice(1) : propertyPrefix;
		const parts = name.split('/');

		if (parts[0] === 'backdrop'
			&& parts[1] !== undefined && parts[1].startsWith('screen')
			&& parts[2] !== undefined && parts[2].startsWith('monitor')
			&& parts[3] !== undefined && parts[3].startsWith('workspace')) {
			const screenNum = strtol(parts[1].slice(6));
			const monitorIdentifier = parts[2].slice(7);
			const workspaceNum = strtol(parts[3].slice(9));
			// DBG("got screen_num %d, monitor %s, workspace %d")

			const monitor = this.monitorGetFromIdentifier(this.monitors, monitorIdentifier);
			const workspace = this.findWorkspaceByNumber(workspaceNum);

			if (monitor !== null && workspace !== null) {
				return { screenNum, monitor, workspace };
			}
		}

		return null;
	}

	// xfdesktop-backdrop-manager.c emit_backdrop_changed
	private emitBackdropChanged(propertyPrefix: string, backdrop: Backdrop): void {
		const parsed = this.parsePropertyPrefix(propertyPrefix);
		if (parsed !== null) {
			const { monitor, workspace } = parsed;
			const rdata = this.inProgressRendering.get(propertyPrefix);
			if (rdata !== undefined) {
				rdata.mainCancellable.abort();
				this.inProgressRendering.delete(propertyPrefix);
			}

			if (backdrop.isSpanning) {
				for (let i = 0; i < this.monitors.length; ++i) {
					const aMonitor = this.monitors[i];
					this.emit('backdrop-changed', aMonitor.xfwmonitor, workspace);
				}
			} else {
				this.emit('backdrop-changed', monitor.xfwmonitor, workspace);
			}
		} else {
			console.info('Can\'t parse property prefix to figure out monitor and workspace');
		}
	}

	// xfdesktop-backdrop-manager.c invalidate_backdrops_for_property_prefix
	private invalidateBackdropsForPropertyPrefix(propertyPrefix: string): void {
		const backdrop = this.backdrops.get(propertyPrefix);
		if (backdrop !== undefined) {
			backdrop.bmedia = null;
			this.emitBackdropChanged(propertyPrefix, backdrop);
		}
	}

	// xfdesktop-backdrop-manager.c channel_property_changed
	private channelPropertyChanged(propertyName: string, _value: unknown): void {
		// DBG("entering(%s)", property_name)

		const lastSlash = propertyName.lastIndexOf('/');
		if (lastSlash !== -1) {
			const len = lastSlash;
			if (len > 0) {
				const propertyPrefix = propertyName.slice(0, len);
				this.invalidateBackdropsForPropertyPrefix(propertyPrefix);
			}
		}
	}

	// xfdesktop-backdrop-manager.c backdrops_ht_monitor_removed
	private static backdropsHtMonitorRemoved(propertyPrefix: string, propertyPrefixPrefix: string): boolean {
		return propertyPrefix.startsWith(propertyPrefixPrefix);
	}

	// xfdesktop-backdrop-manager.c compute_spanning_geometry
	private computeSpanningGeometry(): GdkRectangle {
		// DBG("monitors-changed; updating backdrop manager geometry")
		const monitors = this.xfwScreen.display.monitors();
		if (monitors.length === 0) {
			return { x: 0, y: 0, width: 0, height: 0 };
		} else {
			let geometry = this.monitorGetPhysicalGeometry(monitors[0]);
			for (const monitor of monitors.slice(1)) {
				const geom = this.monitorGetPhysicalGeometry(monitor);
				geometry = gdkRectangleUnion(geom, geometry);
			}
			return geometry;
		}
	}

	// xfdesktop-backdrop-manager.c screen_monitor_removed
	private screenMonitorRemoved(xfwmonitor: MonitorInfo): void {
		for (let i = 0; i < this.monitors.length; ++i) {
			const monitor = this.monitors[i];
			if (xfwMonitorInfo(monitor.xfwmonitor).id === xfwmonitor.id) {
				const propertyPrefixPrefix = this.buildPropertyPrefixPrefix(monitor);
				for (const [key, backdrop] of [...this.backdrops]) {
					if (XfdesktopBackdropManager.backdropsHtMonitorRemoved(key, propertyPrefixPrefix)) {
						this.backdrops.delete(key);
						backdropFree(backdrop);
					}
				}

				this.monitors.splice(i, 1);
				this.monitorUnref(monitor);
				break;
			}
		}
	}

	// xfdesktop-backdrop-manager.c notify_complete
	private notifyComplete(bmedia: XfdesktopBackdropMedia | null, monitor: Monitor | null, isSpanning: boolean, imageFile: string | null,
		callback: GetImageSurfaceCallback<any> | null, callbackUserData: unknown): void {
		if (bmedia === null) return gReturnIfFailWarning('notify_complete', 'bmedia != NULL');
		if (monitor === null) return gReturnIfFailWarning('notify_complete', 'monitor != NULL');
		if (callback === null) return gReturnIfFailWarning('notify_complete', 'callback != NULL');

		const region = this.monitorGetPhysicalGeometry(monitor.xfwmonitor);
		if (!isSpanning) {
			region.x = region.y = 0;
		}

		callback(bmedia, region, imageFile, null, callbackUserData);
	}

	// xfdesktop-backdrop-manager.c backdrop_image_file_changed
	private backdropImageFileChanged(_fmonitor: XfdesktopFileMonitor, _file: string, _otherFile: string | null, event: GFileMonitorEvent, backdrop: Backdrop): void {
		switch (event) {
			case GFileMonitorEvent.Deleted: {
				// DBG("backdrop file '%s' deleted")

				backdrop.imageFileMonitor?.cancel();
				backdrop.imageFileMonitor?.dispose();
				backdrop.imageFileMonitor = null;
				backdrop.imageFile = null;

				// FIXME: this is super inefficient
				for (const [propertyPrefix, aBackdrop] of [...backdrop.manager.backdrops]) {
					if (aBackdrop === backdrop) {
						backdrop.manager.invalidateBackdropsForPropertyPrefix(propertyPrefix);
					}
				}
				break;
			}

			case GFileMonitorEvent.ChangesDoneHint: {
				// DBG("backdrop file '%s' changed on disk")

				// FIXME: this is super inefficient
				for (const [propertyPrefix, aBackdrop] of [...backdrop.manager.backdrops]) {
					if (aBackdrop === backdrop) {
						backdrop.manager.invalidateBackdropsForPropertyPrefix(propertyPrefix);
					}
				}
				break;
			}

			default:
				break;
		}
	}

	private cyclerIo(): XfdesktopBackdropCyclerIo {
		return { fs: this.xfwScreen.fs, hasMediaMimeType: this.xfwScreen.hasMediaMimeType };
	}

	// xfdesktop-backdrop-manager.c render_finished
	private static renderFinished(bmedia: XfdesktopBackdropMedia | null, width: number, height: number, error: GError | null, rdata: RenderData): void {
		const propertyPrefix = rdata.propertyPrefix;

		if (error !== null && !error.matches(G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
			console.info('Failed to load image file \'' + rdata.imageFile + '\': ' + error.message);
		}

		if (bmedia !== null) {
			const manager = rdata.manager;
			if (manager !== null) {
				let backdrop = manager.backdrops.get(rdata.propertyPrefix!);
				if (backdrop === undefined) {
					backdrop = {
						manager,
						bmedia: null,
						width: 0,
						height: 0,
						imageFile: null,
						imageFileMonitor: null,
						cycler: xfdesktopBackdropCyclerNew(manager.channel, rdata.propertyPrefix!, rdata.imageFile, manager.cyclerIo()),
						isSpanning: false,
					};
					manager.backdrops.set(rdata.propertyPrefix!, backdrop);
					rdata.propertyPrefix = null;
				} else {
					backdrop.bmedia = null;
					backdrop.imageFile = null;
				}

				// XXX: maybe we shouldn't cache if error is non-null
				backdrop.bmedia = bmedia;
				backdrop.width = width;
				backdrop.height = height;
				if (rdata.imageFile !== null) {
					backdrop.imageFile = rdata.imageFile;
				}
				backdrop.isSpanning = rdata.isSpanning;

				if (backdrop.imageFileMonitor !== null) {
					backdrop.imageFileMonitor.cancel();
					backdrop.imageFileMonitor.dispose();
					backdrop.imageFileMonitor = null;
				}
				if (backdrop.imageFile !== null) {
					const fmonitor = XfdesktopFileMonitor.monitorFile(manager.xfwScreen.fs, backdrop.imageFile);
					backdrop.imageFileMonitor = fmonitor;
					const theBackdrop = backdrop;
					fmonitor.connect('changed', (_monitor, file: string, otherFile: string | null, event: GFileMonitorEvent) => {
						manager.backdropImageFileChanged(fmonitor, file, otherFile, event, theBackdrop);
					});
				}
			}

			for (const ridata of rdata.instances) {
				ridata.ownerForNotify.notifyComplete(bmedia,
					ridata.monitor,
					rdata.isSpanning,
					error === null ? rdata.imageFile : null,
					ridata.callback,
					ridata.callbackUserData);
			}
		} else {
			for (const ridata of rdata.instances) {
				ridata.callback(null, null, null, error, ridata.callbackUserData);
			}
		}

		// as upstream, this also drops a newer render registered under the
		// same prefix after this one was cancelled
		if (rdata.manager !== null && propertyPrefix !== null) {
			rdata.manager.inProgressRendering.delete(propertyPrefix);
		}
		XfdesktopBackdropManager.renderDataFree(rdata);
	}

	// xfdesktop-backdrop-manager.c render_instance_data_free
	private static renderInstanceDataFree(ridata: RenderInstanceData): void {
		if (ridata.cancellationForward !== null) {
			ridata.cancellable.removeEventListener('abort', ridata.cancellationForward);
		}
		ridata.ownerForNotify.monitorUnref(ridata.monitor);
	}

	// xfdesktop-backdrop-manager.c render_data_free
	private static renderDataFree(rdata: RenderData): void {
		if (rdata.manager !== null) {
			rdata.manager.weakRenderData.delete(rdata);
		}
		for (const ridata of rdata.instances.splice(0)) XfdesktopBackdropManager.renderInstanceDataFree(ridata);
		rdata.mainCancellable.abort();
		rdata.propertyPrefix = null;
		rdata.imageFile = null;
	}

	// xfdesktop-backdrop-manager.c forward_cancellation, connected with
	// g_cancellable_connect: an already cancelled cancellable runs it at
	// once and leaves no handler to disconnect
	private static connectForwardCancellation(cancellable: AbortSignal, mainCancellable: AbortController): (() => void) | null {
		const forwardCancellation = () => mainCancellable.abort();
		if (cancellable.aborted) {
			forwardCancellation();
			return null;
		}
		cancellable.addEventListener('abort', forwardCancellation, { once: true });
		return forwardCancellation;
	}

	// xfdesktop-backdrop-manager.c create_video_backdrop: ENABLE_VIDEO_BACKDROP only

	// xfdesktop-backdrop-manager.c create_backdrop
	private createBackdrop(cancellable: AbortSignal, propertyPrefix: string, monitor: Monitor, isSpanning: boolean,
		callback: GetImageSurfaceCallback<any>, callbackUserData: unknown): void {
		const channel = this.channel;

		// DBG("Creating backdrop from setting prefix %s", property_prefix)

		const colorStyle: ColorStyle = channelGetInt(channel, propertyPrefix + '/color-style', ColorStyle.Transparent);

		const color1 = fetchColor(channel, propertyPrefix + '/rgba1');

		const color2 = fetchColor(channel, propertyPrefix + '/rgba2');

		const imageStyle: ImageStyle = channelGetInt(channel, propertyPrefix + '/image-style', ImageStyle.Zoomed);

		const imageFilename = channelGetString(channel, propertyPrefix + '/last-image', null);
		const imageFile = imageFilename !== null ? imageFilename : null;

		let geom: GdkRectangle;
		if (isSpanning) {
			geom = this.computeSpanningGeometry();
		} else {
			geom = this.monitorGetPhysicalGeometry(monitor.xfwmonitor);
		}

		const rdata: RenderData = {
			manager: this,
			mainCancellable: new AbortController(),
			propertyPrefix,
			isSpanning,
			imageFile,
			instances: [],
		};
		this.weakRenderData.add(rdata);

		const ridata: RenderInstanceData = {
			cancellable,
			cancellationForward: XfdesktopBackdropManager.connectForwardCancellation(cancellable, rdata.mainCancellable),
			monitor: this.monitorRef(monitor),
			callback,
			callbackUserData,
			ownerForNotify: this,
		};
		rdata.instances.push(ridata);

		this.inProgressRendering.set(propertyPrefix, rdata);

		// ENABLE_VIDEO_BACKDROP: video files go to create_video_backdrop

		xfdesktopBackdropRender(rdata.mainCancellable.signal,
			colorStyle,
			color1,
			color2,
			imageStyle,
			imageFile,
			geom.width,
			geom.height,
			XfdesktopBackdropManager.renderFinished,
			rdata,
			{ fs: this.xfwScreen.fs });
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_get_image_surface
	getImageSurface<T>(xfwmonitor: XfwMonitorLike, workspace: XfwWorkspaceLike, cancellable: AbortSignal, callback: GetImageSurfaceCallback<T>,
		getImageMode: GetImageMode = GetImageMode.ImageGetCached, callbackUserData?: T): void {
		if (!(cancellable instanceof AbortSignal)) return gReturnIfFailWarning('xfdesktop_backdrop_manager_get_image_surface', 'G_IS_CANCELLABLE(cancellable)');
		if (xfwmonitor == null) return gReturnIfFailWarning('xfdesktop_backdrop_manager_get_image_surface', 'XFW_IS_MONITOR(xfwmonitor)');
		if (workspace == null) return gReturnIfFailWarning('xfdesktop_backdrop_manager_get_image_surface', 'XFW_IS_WORKSPACE(workspace)');
		if (callback == null) return gReturnIfFailWarning('xfdesktop_backdrop_manager_get_image_surface', 'callback != NULL');

		// DBG("fetching new backdrop")

		const built = this.buildPropertyPrefix(xfwmonitor, workspace);
		if (built === null) return;
		const { prefix: propertyPrefix, monitor, isSpanning } = built;
		if (getImageMode === GetImageMode.ImageForceReload) {
			const old = this.backdrops.get(propertyPrefix);
			if (old !== undefined) {
				this.backdrops.delete(propertyPrefix);
				backdropFree(old);
			}
		}

		const backdrop = this.backdrops.get(propertyPrefix);
		if (backdrop !== undefined && backdrop.bmedia !== null) {
			this.notifyComplete(backdrop.bmedia,
				monitor,
				isSpanning,
				backdrop.imageFile,
				callback,
				callbackUserData);
		} else {
			let rdata = this.inProgressRendering.get(propertyPrefix);
			if (rdata !== undefined && rdata.mainCancellable.signal.aborted) {
				this.inProgressRendering.delete(propertyPrefix);
				rdata = undefined;  // Will get freed when callback is called.
			}

			if (rdata !== undefined) {
				const ridata: RenderInstanceData = {
					cancellable,
					cancellationForward: XfdesktopBackdropManager.connectForwardCancellation(cancellable, rdata.mainCancellable),
					monitor: this.monitorRef(monitor),
					callback,
					callbackUserData,
					ownerForNotify: this,
				};
				rdata.instances.push(ridata);
			} else {
				this.createBackdrop(cancellable, propertyPrefix, monitor, isSpanning, callback, callbackUserData);
			}
		}
	}

	// xfdesktop-backdrop-manager.c get_backdrop_cycler
	private getBackdropCycler(xfwmonitor: XfwMonitorLike, workspace: XfwWorkspaceLike): XfdesktopBackdropCycler | null {
		const built = this.buildPropertyPrefix(xfwmonitor, workspace);
		const backdrop = built !== null ? this.backdrops.get(built.prefix) : undefined;

		return backdrop !== undefined ? backdrop.cycler : null;
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_can_cycle_backdrop
	canCycleBackdrop(xfwmonitor: XfwMonitorLike, workspace: XfwWorkspaceLike): boolean {
		if (xfwmonitor == null) {
			gReturnIfFailWarning('xfdesktop_backdrop_manager_can_cycle_backdrop', 'XFW_IS_MONITOR(xfwmonitor)');
			return false;
		}
		if (workspace == null) {
			gReturnIfFailWarning('xfdesktop_backdrop_manager_can_cycle_backdrop', 'XFW_IS_WORKSPACE(workspace)');
			return false;
		}

		const cycler = this.getBackdropCycler(xfwmonitor, workspace);
		return cycler !== null ? cycler.isEnabled() : false;
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_cycle_backdrop
	cycleBackdrop(xfwmonitor: XfwMonitorLike, workspace: XfwWorkspaceLike): void {
		if (xfwmonitor == null) return gReturnIfFailWarning('xfdesktop_backdrop_manager_cycle_backdrop', 'XFW_IS_MONITOR(xfwmonitor)');
		if (workspace == null) return gReturnIfFailWarning('xfdesktop_backdrop_manager_cycle_backdrop', 'XFW_IS_WORKSPACE(workspace)');

		const cycler = this.getBackdropCycler(xfwmonitor, workspace);
		if (cycler !== null) {
			cycler.cycleBackdrop();
		}
	}

	// xfdesktop-backdrop-manager.c backdrops_ht_invalidate
	private backdropsHtInvalidate(propertyPrefix: string, backdrop: Backdrop, propertyPrefixPrefix: string): void {
		if (propertyPrefix.startsWith(propertyPrefixPrefix)) {
			backdrop.bmedia = null;
			this.emitBackdropChanged(propertyPrefix, backdrop);
		}
	}

	// xfdesktop-backdrop-manager.c xfdesktop_backdrop_manager_monitor_changed
	monitorChanged(xfwmonitor: XfwMonitorLike): void {
		if (xfwmonitor == null) return gReturnIfFailWarning('xfdesktop_backdrop_manager_monitor_changed', 'XFW_IS_MONITOR(xfwmonitor)');

		const monitor = this.getOrCreateMonitor(xfwmonitor);
		const propertyPrefixPrefix = this.buildPropertyPrefixPrefix(monitor);
		for (const [key, backdrop] of [...this.backdrops]) this.backdropsHtInvalidate(key, backdrop, propertyPrefixPrefix);
	}
}

// xfdesktop-backdrop-manager.c backdrop_free
// g_clear_object (&backdrop->bmedia) drops the manager's reference only: an
// XfceDesktop still holding the media keeps drawing its surface until the
// next one arrives, so the media is not disposed here.
function backdropFree(backdrop: Backdrop): void {
	backdrop.bmedia = null;
	if (backdrop.imageFileMonitor !== null) {
		backdrop.imageFileMonitor.cancel();
		backdrop.imageFileMonitor.dispose();
		backdrop.imageFileMonitor = null;
	}
	backdrop.imageFile = null;
	backdrop.cycler?.dispose();
	backdrop.cycler = null;
}

// Prefix and settings readers without a manager, for models.test.mjs.
export interface BackdropSettingsReader {
	getCached<T>(path: string, fallback?: T): T | undefined;
}
export interface BackdropSettings {
	colorStyle: ColorStyle;
	color1: Rgba;
	color2: Rgba;
	imageStyle: ImageStyle;
	imageFilename: string | null;
}

export function buildPropertyPrefixPrefix(screen: number, monitor: string): string {
	return '/backdrop/screen' + screen + '/monitor' + monitor + '/';
}

export function buildPropertyPrefix(
	channel: BackdropSettingsReader,
	screen: number,
	monitor: string,
	firstMonitor: string,
	workspace: number,
): { prefix: string; isSpanning: boolean } {
	const workspaceNum = channel.getCached(SINGLE_WORKSPACE_MODE, false)
		? channel.getCached(SINGLE_WORKSPACE_NUMBER, 0) ?? 0
		: workspace;
	const spanMonitorPropertyPrefix = buildPropertyPrefixPrefix(screen, firstMonitor) + 'workspace' + workspaceNum;
	const firstImageStyle = channel.getCached<ImageStyle>(spanMonitorPropertyPrefix + '/image-style', ImageStyle.None);
	if (firstImageStyle === ImageStyle.SpanningScreens) {
		return { prefix: spanMonitorPropertyPrefix, isSpanning: true };
	}
	return {
		prefix: buildPropertyPrefixPrefix(screen, monitor) + 'workspace' + workspaceNum,
		isSpanning: false,
	};
}

export function createBackdrop(channel: BackdropSettingsReader, propertyPrefix: string): BackdropSettings {
	return {
		colorStyle: channel.getCached(propertyPrefix + '/color-style', ColorStyle.Transparent) ?? ColorStyle.Transparent,
		color1: fetchColor(channel, propertyPrefix + '/rgba1'),
		color2: fetchColor(channel, propertyPrefix + '/rgba2'),
		imageStyle: channel.getCached(propertyPrefix + '/image-style', ImageStyle.Zoomed) ?? ImageStyle.Zoomed,
		imageFilename: channel.getCached<string>(propertyPrefix + '/last-image') ?? null,
	};
}
