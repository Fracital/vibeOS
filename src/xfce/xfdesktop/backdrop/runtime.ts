// xfdesktop src/xfdesktop-backdrop-manager.c and xfdesktop-backdrop-cycler.c, 37729c47.
// Copyright (c) 2004-2007,2022-2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker adapter for settings, media leases, directory monitoring and timeout callbacks.
import type { FileSystem, FileUrl, XfconfChannel } from '../../../vgtk/platform/index.ts';
import { createBackdrop, type BackdropSettings } from './xfdesktop-backdrop-manager.ts';
import { XfdesktopBackdropCycler } from './xfdesktop-backdrop-cycler.ts';
import { CyclePeriod, ImageStyle } from './types.ts';
import type { CairoImageSurface } from './xfdesktop-backdrop-media.ts';
import type { GdkRectangle } from './xfdesktop-backdrop-manager.ts';

export interface BackdropFrame extends BackdropSettings {
	url: string;
	revision: number;
	// XfdesktopBackdropManager output: the rendered surface and the part of
	// it for this monitor (GetImageSurfaceCallback's surface_region). When
	// present, backdrop/view.ts paints it instead of decoding url.
	surface?: CairoImageSurface;
	region?: GdkRectangle;
}

export class BackdropRuntime {
	private readonly cycler = new XfdesktopBackdropCycler();
	private timer?: ReturnType<typeof setTimeout>;
	private unwatch?: () => void;
	private signal = 0;
	private lease?: FileUrl;
	private retired = new Map<number, FileUrl>();
	private revision = 0;
	private directory = '';
	private files = new Set<string>();
	private disposed = false;
	private queue = Promise.resolve();
	private ownImageChange: string | undefined;

	constructor(
		private readonly channel: XfconfChannel,
		private readonly fs: FileSystem,
		private readonly prefix: string,
		private readonly publish: (frame: BackdropFrame) => void,
		private readonly reportError: (error: unknown) => void,
	) {}

	async start(): Promise<void> {
		await this.channel.prefetch(this.prefix);
		this.signal = this.channel.connect('property-changed', (_channel, path) => {
			if (!path.startsWith(this.prefix + '/')) return;
			if (path === this.prefix + '/last-image' && this.ownImageChange !== undefined
				&& this.channel.getCached(path) === this.ownImageChange) {
				this.ownImageChange = undefined;
				return;
			}
			this.schedule(() => this.refresh(path.slice(this.prefix.length)));
		});
		await this.refresh();
	}

	private schedule(operation: () => Promise<void>): void {
		this.queue = this.queue.then(async () => {
			if (!this.disposed) await operation();
		}).catch(this.reportError);
	}

	private async refresh(changed?: string): Promise<void> {
		const wasEnabled = this.cycler.isEnabled();
		const oldEnabled = this.cycler.enabled;
		const oldPeriod = this.cycler.period;
		const oldTimer = this.cycler.timer;
		const settings = createBackdrop(this.channel, this.prefix);
		const filename = settings.imageFilename ?? '/usr/share/backgrounds/xfce/xfce-verticals.png';
		this.cycler.setImageStyle(settings.imageStyle);
		this.cycler.setImageFilename(filename);
		this.cycler.setEnabled(this.channel.getCached(this.prefix + '/backdrop-cycle-enable', false) ?? false);
		this.cycler.setPeriod(this.channel.getCached<CyclePeriod>(this.prefix + '/backdrop-cycle-period', CyclePeriod.Minutes) ?? CyclePeriod.Minutes);
		this.cycler.setRandomOrder(this.channel.getCached(this.prefix + '/backdrop-cycle-random-order', false) ?? false);
		const directory = filename.slice(0, filename.lastIndexOf('/')) || '/';
		if (directory !== this.directory) {
			this.unwatch?.();
			this.unwatch = undefined;
			this.directory = directory;
			this.files.clear();
		}
		// Upstream keeps a directory monitor even while cycling is disabled.
		// If it is absent, only create it when an image style is in use.
		if (directory && !this.unwatch && settings.imageStyle !== ImageStyle.None) {
			this.unwatch = this.fs.watch(directory, () => this.schedule(async () => {
				await this.reloadFiles();
				await this.render();
			}));
		}
		await this.reloadFiles();
		const timer = this.channel.getCached(this.prefix + '/backdrop-cycle-timer', 10) ?? 10;
		// Color and random-order changes do not restart the timer. Only
		// upstream's timer-setting bindings and external last-image do.
		if (changed === undefined || changed === '/last-image' || changed === '/backdrop-cycle-timer'
			|| oldPeriod !== this.cycler.period || oldEnabled !== this.cycler.enabled
			|| (!wasEnabled && this.cycler.isEnabled()) || oldTimer !== timer) {
			this.setTimer(this.cycler.setTimer(timer));
		}
		await this.render();
	}

	private async reloadFiles(): Promise<void> {
		if (!this.directory || !this.cycler.isEnabled()) {
			if (!this.cycler.enabled) this.files.clear();
			return;
		}
		const names = await this.fs.readDir(this.directory);
		const files = new Set<string>();
		for (const name of names) {
			const path = this.directory.replace(/\/$/, '') + '/' + name;
			try {
				const info = await this.fs.stat(path);
				if (!info.directory && info.mimeType?.startsWith('image/')) files.add(path);
			} catch {
				// The entry may have disappeared since enumeration.
			}
		}
		if (this.disposed) return;
		for (const file of this.files) if (!files.has(file)) this.cycler.fileDeleted(file);
		for (const file of files) if (!this.files.has(file)) this.cycler.fileCreated(file, true);
		this.cycler.loadImageFiles([...files]);
		const changed = this.files.size !== files.size || [...files].some(file => !this.files.has(file));
		this.files = files;
		if (changed) {
			if (!this.cycler.hasImages()) this.setTimer(0);
			else if (this.timer === undefined) this.setTimer(this.cycler.setTimer(this.cycler.timer));
		}
	}

	private setTimer(seconds: number): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		if (seconds <= 0 || this.disposed) return;
		// Browser timeout maximum is smaller than the upstream uint16 hours range.
		const deadline = Date.now() + seconds * 1000;
		const tick = () => {
			if (this.disposed) return;
			const remaining = deadline - Date.now();
			if (remaining > 0) {
				this.timer = setTimeout(tick, Math.min(remaining, 2147483647));
				return;
			}
			this.timer = undefined;
			this.schedule(async () => {
				await this.cycle();
				this.setTimer(this.cycler.timerIntervalAfterCycle() ?? seconds);
			});
		};
		this.timer = setTimeout(tick, Math.min(seconds * 1000, 2147483647));
	}

	async cycle(): Promise<void> {
		const file = this.cycler.doCycle();
		if (file !== null) {
			this.ownImageChange = file;
			try {
				await this.channel.setProperty(this.prefix + '/last-image', file, 's');
				await this.render();
			} finally {
				this.ownImageChange = undefined;
			}
		}
	}

	private async render(): Promise<void> {
		const settings = createBackdrop(this.channel, this.prefix);
		let lease: FileUrl | undefined;
		if (settings.imageStyle !== ImageStyle.None) {
			const filename = settings.imageFilename ?? '/usr/share/backgrounds/xfce/xfce-verticals.png';
			try {
				lease = await this.fs.openUrl(filename);
			} catch (error) {
				this.reportError(error);
			}
		}
		if (this.disposed) {
			if (lease) this.fs.releaseUrl(lease.releaseId);
			return;
		}
		if (this.lease) this.retired.set(this.revision, this.lease);
		this.lease = lease;
		this.publish({ ...settings, url: lease?.url ?? '', revision: ++this.revision });
	}

	acknowledge(revision: number): void {
		for (const [oldRevision, lease] of this.retired) {
			if (oldRevision < revision) {
				this.fs.releaseUrl(lease.releaseId);
				this.retired.delete(oldRevision);
			}
		}
	}

	dispose(): void {
		this.disposed = true;
		clearTimeout(this.timer);
		this.unwatch?.();
		if (this.signal) this.channel.disconnect(this.signal);
		if (this.lease) this.fs.releaseUrl(this.lease.releaseId);
		for (const lease of this.retired.values()) this.fs.releaseUrl(lease.releaseId);
		this.retired.clear();
	}
}
