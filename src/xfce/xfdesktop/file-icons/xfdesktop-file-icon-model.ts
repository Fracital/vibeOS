// xfdesktop src/xfdesktop-file-icon-model.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Model enumeration, incremental filesystem notifications through platform watch,
// and thumbnail lease lifetimes. Volume support is not built for this port.
import type { PlatformServices } from '../../../vgtk/platform/index.ts';
import { iconMimeDataDirs, loadIconMimeHierarchy, type DesktopFileIcon } from './xfdesktop-file-icon.ts';
import { newRegularFileIcon } from './xfdesktop-regular-file-icon.ts';
import { newSpecialFileIcon } from './xfdesktop-special-file-icon.ts';
import { compareIconLabels } from '../icon-view.ts';
import { fileUri } from '../file-utils.ts';

// GtkTreeModel column numbers from xfdesktop-icon-view-model.h.
export enum FileIconColumn {
	Image, ImageOpacity, Label, Row, Col, SortPriority, TooltipImage, TooltipText,
}

export class XfdesktopFileIconModel {
	private icons = new Map<string, DesktopFileIcon>();
	private iconsByUri = new Map<string, DesktopFileIcon>();
	private retired: DesktopFileIcon[] = [];
	private unwatch?: () => void;
	private queue = Promise.resolve();
	private disposed = false;
	private dirty = false;
	private started = false;
	private size = 48;
	private scale = 1;
	private showThumbnails = true;
	sortFoldersBeforeFiles = true;

	constructor(
		private readonly services: PlatformServices,
		readonly folder: string,
		private readonly home: string,
		private readonly changed: () => void,
		private readonly reportError: (error: unknown) => void,
	) {}

	async start(): Promise<void> {
		this.unwatch = this.services.fs.watch(this.folder, () => this.scheduleReload());
		this.started = true;
		this.queue = this.reload();
		await this.queue;
	}

	scheduleReload(): void {
		if (this.dirty || this.disposed || !this.started) return;
		this.dirty = true;
		this.queue = this.queue.then(async () => {
			this.dirty = false;
			if (!this.disposed) await this.reload();
		}).catch(this.reportError);
	}

	setIconSettings(size: number, scale: number, thumbnails: boolean): void {
		if (size === this.size && scale === this.scale && thumbnails === this.showThumbnails) return;
		this.size = size;
		this.scale = scale;
		this.showThumbnails = thumbnails;
		this.scheduleReload();
	}

	async reload(): Promise<void> {
		const next = new Map<string, DesktopFileIcon>();
		const releaseNew = () => {
			for (const icon of next.values()) {
				if (this.icons.get(icon.id) !== icon) icon.release?.();
			}
		};
		try {
			for (const type of ['home', 'filesystem', 'trash'] as const) {
				const icon = await newSpecialFileIcon(type, this.home, this.services, this.size, this.scale);
				next.set(icon.id, icon);
			}
			const names = await this.services.fs.readDir(this.folder);
			const mimeHierarchy = await loadIconMimeHierarchy(path => this.services.fs.readFile(path), iconMimeDataDirs(this.services.env));
			for (const name of names) {
				if (!name || name === '.' || name === '..' || name.includes('/')) continue;
				const path = this.folder.replace(/\/$/, '') + '/' + name;
				if (next.has(path)) continue;
				try {
					const info = await this.services.fs.stat(path);
					const icon = await newRegularFileIcon(path, info, this.services, this.size, this.scale, this.showThumbnails, mimeHierarchy);
					next.set(path, icon);
				} catch (error) {
					// A file that vanished during enumeration is not a row.
					// Keep the existing row on other transient metadata errors.
					if ((error as {code?: string})?.code !== 'ENOENT') {
						const old = this.icons.get(path);
						if (old) next.set(path, old);
						this.reportError(error);
					}
				}
			}
		} catch (error) {
			// An enumeration failure is not an empty desktop. Keep the last
			// published model and release only the unpublished leases.
			releaseNew();
			this.reportError(error);
			return;
		}
		if (this.disposed) {
			releaseNew();
			return;
		}
		for (const icon of this.icons.values()) {
			if (next.get(icon.id) !== icon) this.retired.push(icon);
		}
		this.icons = next;
		this.iconsByUri = new Map([...next.values()].map(icon => [fileUri(icon.path), icon]));
		this.changed();
	}

	getIcon(id: string): DesktopFileIcon | undefined {
		return this.icons.get(id);
	}

	getIconForFile(file: string): DesktopFileIcon | undefined {
		return this.iconsByUri.get(fileUri(file));
	}

	getIconIter(icon: DesktopFileIcon): string | undefined {
		return this.getIconForFile(icon.path)?.id;
	}

	getSortPriority(icon: DesktopFileIcon): number {
		return icon.kind === 'special' ? 0 : this.sortFoldersBeforeFiles && !icon.directory ? 3 : 2;
	}

	// The caller owns monitor positions; image columns carry the existing
	// image URL lease until the shared GIcon compositing provider is available.
	getValue(id: string, column: FileIconColumn, position?: {row: number; col: number}): string | number | undefined {
		const icon = this.getIcon(id);
		if (!icon) return undefined;
		switch (column) {
			case FileIconColumn.Image:
			case FileIconColumn.TooltipImage: return icon.url;
			case FileIconColumn.ImageOpacity: return icon.opacity;
			case FileIconColumn.Label: return icon.label;
			case FileIconColumn.Row: return position?.row ?? -1;
			case FileIconColumn.Col: return position?.col ?? -1;
			case FileIconColumn.SortPriority: return this.getSortPriority(icon);
			case FileIconColumn.TooltipText: return icon.tooltip;
		}
	}

	getIcons(sort = false): DesktopFileIcon[] {
		if (!sort) return [...this.icons.values()];
		return [...this.icons.values()].sort((a, b) => this.getSortPriority(a) - this.getSortPriority(b) || compareIconLabels(a.label, b.label));
	}

	takeRetired(): DesktopFileIcon[] {
		return this.retired.splice(0);
	}

	dispose(): void {
		this.disposed = true;
		this.unwatch?.();
		for (const icon of [...this.icons.values(), ...this.retired]) icon.release?.();
		this.icons.clear();
		this.iconsByUri.clear();
		this.retired = [];
	}
}
