// GIO gio/gfilemonitor.h subset for the backdrop code: g_file_monitor
// (directory) and g_file_monitor_file over PlatformServices.fs.watch.
// SPDX-License-Identifier: GPL-2.0-or-later
// fs.watch only reports that something under the path changed, so the
// directory monitor diffs listings to produce GIO's CREATED, DELETED and
// CHANGES_DONE_HINT events, and the file monitor stats the file.
import { GObject } from '../../../vgtk/object.ts';
import type { FileInfo, FileSystem } from '../../../vgtk/platform/index.ts';

export enum GFileMonitorEvent {
	Changed = 0,
	ChangesDoneHint = 1,
	Deleted = 2,
	Created = 3,
}

export type MonitorFs = Pick<FileSystem, 'watch'> & Partial<Pick<FileSystem, 'readDir' | 'stat'>>;

function stamp(info: FileInfo | null): string {
	return info === null ? '' : JSON.stringify([info.size, info.mtime, info.directory]);
}

/**
 * GFileMonitor. Signal 'changed' (file, otherFile, event), as upstream's
 * handlers receive it. cancel() is g_file_monitor_cancel.
 */
export class XfdesktopFileMonitor extends GObject {
	private unwatch: (() => void) | null = null;
	private snapshot: Map<string, string> | null = null;
	private queue: Promise<void> = Promise.resolve();
	private cancelled = false;

	private constructor(private readonly fs: MonitorFs, private readonly path: string, private readonly directory: boolean) {
		super();
		this.queue = this.queue.then(() => this.scan(false));
		try {
			this.unwatch = fs.watch(path, () => {
				this.queue = this.queue.then(() => this.scan(true));
			});
		} catch {
			// g_file_monitor returns a monitor that never fires when the
			// backend cannot watch the path
			this.unwatch = null;
		}
	}

	// g_file_monitor(dir, G_FILE_MONITOR_NONE, NULL, NULL)
	static monitorDirectory(fs: MonitorFs, path: string): XfdesktopFileMonitor {
		return new XfdesktopFileMonitor(fs, path, true);
	}

	// g_file_monitor_file(file, G_FILE_MONITOR_NONE, NULL, NULL)
	static monitorFile(fs: MonitorFs, path: string): XfdesktopFileMonitor {
		return new XfdesktopFileMonitor(fs, path, false);
	}

	private async read(): Promise<Map<string, string>> {
		const entries = new Map<string, string>();
		if (this.directory) {
			if (!this.fs.readDir) return entries;
			let names: string[];
			try {
				names = await this.fs.readDir(this.path);
			} catch {
				return entries;
			}
			const base = this.path.replace(/\/+$/, '');
			for (const name of names) {
				let info: FileInfo | null = null;
				try {
					info = this.fs.stat ? await this.fs.stat(base + '/' + name) : null;
				} catch {
					// removed between the listing and the stat
					continue;
				}
				entries.set(base + '/' + name, stamp(info));
			}
		} else {
			try {
				entries.set(this.path, this.fs.stat ? stamp(await this.fs.stat(this.path)) : '');
			} catch {
				// a missing file has no entry
			}
		}
		return entries;
	}

	private async scan(report: boolean): Promise<void> {
		if (this.cancelled) return;
		const current = await this.read();
		if (this.cancelled) return;
		const previous = this.snapshot;
		this.snapshot = current;
		if (!report || previous === null) return;
		for (const file of previous.keys()) {
			if (!current.has(file)) this.emitChanged(file, GFileMonitorEvent.Deleted);
		}
		for (const [file, value] of current) {
			const old = previous.get(file);
			if (old === undefined) this.emitChanged(file, GFileMonitorEvent.Created);
			else if (old !== value) {
				this.emitChanged(file, GFileMonitorEvent.Changed);
				this.emitChanged(file, GFileMonitorEvent.ChangesDoneHint);
			}
		}
	}

	private emitChanged(file: string, event: GFileMonitorEvent): void {
		if (!this.cancelled) this.emit('changed', file, null, event);
	}

	// g_file_monitor_cancel
	cancel(): void {
		if (this.cancelled) return;
		this.cancelled = true;
		this.unwatch?.();
		this.unwatch = null;
	}

	override dispose(): void {
		this.cancel();
		super.dispose();
	}
}
