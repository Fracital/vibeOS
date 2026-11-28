// Worker-side stand-in for XfdesktopBackdropManager
// (src/xfdesktop-backdrop-manager.c, 37729c47) over the existing
// BackdropRuntime, until the backdrop agent's manager lands.
// SPDX-License-Identifier: GPL-2.0-or-later
// It implements the manager API XfceDesktop and XfdesktopApplication call:
// get_image_surface, cycle_backdrop, can_cycle_backdrop, monitor_changed and
// the backdrop-changed (monitor, workspace) signal. The integrator replaces
// this module with the translated manager; callers do not change.
import { GObject } from '../../vgtk/object.ts';
import type { FileSystem, XfconfChannel } from '../../vgtk/platform/index.ts';
import { BackdropRuntime, type BackdropFrame } from './backdrop/runtime.ts';
import { buildPropertyPrefix } from './backdrop/xfdesktop-backdrop-manager.ts';
import type { XfwMonitor, XfwScreen, XfwWorkspace } from './xfw-screen.ts';

interface GdkRectangle { x: number; y: number; width: number; height: number }

/** XfdesktopBackdropMedia of kind IMAGE: the frame the view paints. */
export interface XfdesktopBackdropMedia {
	readonly kind: 'image';
	readonly monitorId: string;
	/** Identifies the runtime whose leases the view acknowledges. */
	readonly token: number;
	readonly frame: BackdropFrame;
}

// xfdesktop_backdrop_media_equal
export function xfdesktopBackdropMediaEqual(a: XfdesktopBackdropMedia | null, b: XfdesktopBackdropMedia | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.kind === b.kind && a.token === b.token && a.frame.revision === b.frame.revision;
}

export const enum GetImageSurfaceFlags {
	ImageGetCached,
	ImageForceReload,
}

/** GAsyncReadyCallback shape of xfdesktop_backdrop_manager_get_image_surface. */
export type BackdropLoadedCallback = (
	bmedia: XfdesktopBackdropMedia | null,
	region: GdkRectangle | null,
	imageFile: string | null,
	error: { cancelled: boolean; message: string } | null,
) => void;

/** Minimal manager API XfceDesktop and the icon view managers use. */
export interface XfdesktopBackdropManagerApi extends GObject {
	getImageSurface(cancellable: AbortSignal, flags: GetImageSurfaceFlags, monitor: XfwMonitor, workspace: XfwWorkspace, callback: BackdropLoadedCallback): void;
	cycleBackdrop(monitor: XfwMonitor, workspace: XfwWorkspace): void;
	canCycleBackdrop(monitor: XfwMonitor, workspace: XfwWorkspace): boolean;
	monitorChanged(monitor: XfwMonitor): void;
	/** The view finished painting a frame; release older media leases. */
	acknowledge(monitorId: string, token: number, revision: number): void;
	/** Resolves when every outstanding load has called back. */
	settled?(): Promise<void>;
}

interface Entry {
	monitor: XfwMonitor;
	workspace: XfwWorkspace;
	prefix: string;
	token: number;
	runtime: BackdropRuntime;
	frame?: BackdropFrame;
	started: Promise<void>;
}

export class BackdropManagerAdapter extends GObject implements XfdesktopBackdropManagerApi {
	// One live runtime per monitor: its current (workspace, prefix).
	private readonly entries = new Map<XfwMonitor, Entry>();
	private readonly loads = new Set<Promise<void>>();
	private retiring: Entry[] = [];
	private nextToken = 0;
	private signal = 0;
	private shutDown = false;

	constructor(
		private readonly screen: XfwScreen,
		private readonly channel: XfconfChannel,
		private readonly fs: FileSystem,
		private readonly reportError: (error: unknown) => void,
	) {
		super();
		// The manager watches /backdrop/ for prefix changes (single workspace
		// mode, spanning) and announces the affected monitor and workspace.
		this.signal = channel.connect('property-changed', (_channel, path) => {
			if (typeof path !== 'string' || !path.startsWith('/backdrop/')) return;
			for (const entry of [...this.entries.values()]) {
				if (this.prefixFor(entry.monitor, entry.workspace) !== entry.prefix) this.emit('backdrop-changed', entry.monitor, entry.workspace);
			}
		});
		// A removed monitor's media leases and cycle timer end with it.
		this.screenSignal = screen.connect('monitor-removed', (_screen, monitor: XfwMonitor) => {
			this.entries.get(monitor)?.runtime.dispose();
			this.entries.delete(monitor);
			this.retiring = this.retiring.filter(old => {
				if (old.monitor !== monitor) return true;
				old.runtime.dispose();
				return false;
			});
		});
	}

	private screenSignal = 0;

	private prefixFor(monitor: XfwMonitor, workspace: XfwWorkspace): string {
		const first = this.screen.getMonitors()[0] ?? monitor;
		return buildPropertyPrefix(this.channel, 0, monitor.getConnector(), first.getConnector(), workspace.getNumber()).prefix;
	}

	private entryFor(monitor: XfwMonitor, workspace: XfwWorkspace, forceReload = false): Entry {
		const prefix = this.prefixFor(monitor, workspace);
		const existing = this.entries.get(monitor);
		if (existing && existing.prefix === prefix && !forceReload) {
			existing.workspace = workspace;
			return existing;
		}
		// The view still shows the old media until it acknowledges the new
		// frame; its lease is released then.
		if (existing) this.retiring.push(existing);
		const token = ++this.nextToken;
		const entry: Entry = {
			monitor, workspace, prefix, token,
			runtime: new BackdropRuntime(this.channel, this.fs, prefix, frame => {
				const first = entry.frame === undefined;
				entry.frame = frame;
				// The first frame answers the pending get_image_surface; later
				// renders are what upstream announces as backdrop-changed.
				if (!first && this.entries.get(monitor) === entry && !this.shutDown) this.emit('backdrop-changed', entry.monitor, entry.workspace);
			}, this.reportError),
			started: Promise.resolve(),
		};
		this.entries.set(monitor, entry);
		entry.started = entry.runtime.start();
		return entry;
	}

	// xfdesktop_backdrop_manager_get_image_surface. The callback runs from a
	// later task, as the GTask completion does.
	// IMAGE_FORCE_RELOAD drops the cached surface and renders again.
	getImageSurface(cancellable: AbortSignal, flags: GetImageSurfaceFlags, monitor: XfwMonitor, workspace: XfwWorkspace, callback: BackdropLoadedCallback): void {
		const entry = this.entryFor(monitor, workspace, flags === GetImageSurfaceFlags.ImageForceReload);
		const task = (async () => {
			try {
				await entry.started;
			} catch (error) {
				if (!cancellable.aborted) callback(null, null, null, { cancelled: false, message: error instanceof Error ? error.message : String(error) });
				return;
			}
			if (cancellable.aborted || this.shutDown) {
				callback(null, null, null, { cancelled: true, message: 'Operation was cancelled' });
				return;
			}
			const frame = entry.frame;
			if (!frame) {
				callback(null, null, null, { cancelled: false, message: 'No backdrop was rendered' });
				return;
			}
			const geometry = monitor.getLogicalGeometry();
			// xfw_monitor_get_fractional_scale
			const scale = monitor.getInfo().scale;
			callback({ kind: 'image', monitorId: monitor.id, token: entry.token, frame }, {
				x: 0, y: 0, width: Math.round(geometry.width * scale), height: Math.round(geometry.height * scale),
			}, frame.imageFilename ?? null, null);
		})();
		this.loads.add(task);
		void task.finally(() => this.loads.delete(task));
	}

	/** Resolves once every outstanding get_image_surface has completed. */
	async settled(): Promise<void> {
		while (this.loads.size) await Promise.allSettled([...this.loads]);
	}

	// xfdesktop_backdrop_manager_cycle_backdrop
	cycleBackdrop(monitor: XfwMonitor, workspace: XfwWorkspace): void {
		const entry = this.entryFor(monitor, workspace);
		void entry.started.then(() => entry.runtime.cycle()).catch(this.reportError);
	}

	// xfdesktop_backdrop_manager_can_cycle_backdrop
	canCycleBackdrop(monitor: XfwMonitor, workspace: XfwWorkspace): boolean {
		return this.channel.getCached(this.prefixFor(monitor, workspace) + '/backdrop-cycle-enable', false) ?? false;
	}

	// xfdesktop_backdrop_manager_monitor_changed: upstream drops cached
	// surfaces for the monitor. The runtime keeps no sized surface; the
	// view repaints at the new geometry.
	monitorChanged(_monitor: XfwMonitor): void {}

	acknowledge(monitorId: string, token: number, revision: number): void {
		for (const entry of this.entries.values()) {
			if (entry.monitor.id !== monitorId || entry.token !== token) continue;
			entry.runtime.acknowledge(revision);
			this.retiring = this.retiring.filter(old => {
				if (old.monitor !== entry.monitor) return true;
				old.runtime.dispose();
				return false;
			});
		}
	}

	override dispose(): void {
		this.shutDown = true;
		if (this.signal) this.channel.disconnect(this.signal);
		this.signal = 0;
		this.screen.disconnect(this.screenSignal);
		for (const entry of this.entries.values()) entry.runtime.dispose();
		this.entries.clear();
		for (const entry of this.retiring.splice(0)) entry.runtime.dispose();
		super.dispose();
	}
}
