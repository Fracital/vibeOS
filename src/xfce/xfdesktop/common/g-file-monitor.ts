// GIO gio/gfilemonitor.c event model (g_file_monitor, g_file_monitor_directory,
// g_file_monitor_cancel and the "changed" signal) over PlatformServices.fs.watch.
// SPDX-License-Identifier: LGPL-2.1-or-later
// fs.watch only says that something under the path changed, so the monitor
// keeps the last state it saw and reports the difference as GIO's local
// backends name it: a file that appears is CREATED, one that changes is
// CHANGED then CHANGES_DONE_HINT, one that goes is DELETED; a directory
// monitor reports those for its children.
import { GObject } from '../../../vgtk/object.ts';
import type { FileInfo, FileSystem } from '../../../vgtk/platform/index.ts';

export const enum GFileMonitorEvent {
	Changed = 0,
	ChangesDoneHint = 1,
	Deleted = 2,
	Created = 3,
	AttributeChanged = 4,
	PreUnmount = 5,
	Unmounted = 6,
	Moved = 7,
}

export type GFileMonitorFs = Pick<FileSystem, 'stat' | 'readDir' | 'watch'>;

type Snapshot = string | null;

const fingerprint = (info: FileInfo) => JSON.stringify([info.size, info.mtime, info.directory, info.mode ?? null, info.inode ?? null]);

/**
 * GFileMonitor. Signal `changed` (file: string, otherFile: string | null,
 * eventType: GFileMonitorEvent), after the GObject sender.
 */
export class GFileMonitor extends GObject {
	private cancelled = false;
	private unwatch: (() => void) | null = null;
	private file: Snapshot = null;
	private children = new Map<string, string>();
	private ready: Promise<void>;
	private queue: Promise<void> = Promise.resolve();

	private constructor(private readonly fs: GFileMonitorFs, private readonly path: string, private readonly directory: boolean) {
		super();
		this.ready = this.snapshot().then(state => {
			this.file = state.file;
			this.children = state.children;
		});
		this.unwatch = fs.watch(path, () => {
			this.queue = this.queue.then(() => this.ready).then(() => this.check()).catch(() => undefined);
		});
	}

	// gfile.c g_file_monitor_file
	static monitorFile(fs: GFileMonitorFs, path: string): GFileMonitor {
		return new GFileMonitor(fs, path, false);
	}

	// gfile.c g_file_monitor_directory
	static monitorDirectory(fs: GFileMonitorFs, path: string): GFileMonitor {
		return new GFileMonitor(fs, path.replace(/(.)\/+$/, '$1'), true);
	}

	private async stat(path: string): Promise<Snapshot> {
		try {
			return fingerprint(await this.fs.stat(path));
		} catch {
			return null;
		}
	}

	private async snapshot(): Promise<{ file: Snapshot; children: Map<string, string> }> {
		const file = await this.stat(this.path);
		const children = new Map<string, string>();
		if (this.directory && file !== null) {
			let names: string[] = [];
			try {
				names = await this.fs.readDir(this.path);
			} catch {
				names = [];
			}
			for (const name of names) {
				const child = await this.stat(this.path + '/' + name);
				if (child !== null) children.set(name, child);
			}
		}
		return { file, children };
	}

	private async check(): Promise<void> {
		if (this.cancelled) return;
		const previousFile = this.file;
		const previousChildren = this.children;
		const { file, children } = await this.snapshot();
		this.file = file;
		this.children = children;
		if (this.cancelled) return;
		if (!this.directory) {
			if (previousFile === null && file !== null) this.emitChanged(this.path, GFileMonitorEvent.Created);
			else if (previousFile !== null && file === null) this.emitChanged(this.path, GFileMonitorEvent.Deleted);
			else if (previousFile !== file) {
				this.emitChanged(this.path, GFileMonitorEvent.Changed);
				this.emitChanged(this.path, GFileMonitorEvent.ChangesDoneHint);
			}
			return;
		}
		for (const [name, state] of children) {
			const before = previousChildren.get(name);
			if (before === undefined) this.emitChanged(this.path + '/' + name, GFileMonitorEvent.Created);
			else if (before !== state) {
				this.emitChanged(this.path + '/' + name, GFileMonitorEvent.Changed);
				this.emitChanged(this.path + '/' + name, GFileMonitorEvent.ChangesDoneHint);
			}
		}
		for (const name of previousChildren.keys()) {
			if (!children.has(name)) this.emitChanged(this.path + '/' + name, GFileMonitorEvent.Deleted);
		}
		if (previousFile !== null && file === null) this.emitChanged(this.path, GFileMonitorEvent.Deleted);
	}

	private emitChanged(file: string, eventType: GFileMonitorEvent): void {
		if (this.cancelled) return;
		this.emit('changed', file, null, eventType);
	}

	/** Resolves once the monitor has its first view of the path. */
	whenReady(): Promise<void> {
		return this.ready;
	}

	// gfilemonitor.c g_file_monitor_cancel
	cancel(): boolean {
		if (!this.cancelled) {
			this.cancelled = true;
			this.unwatch?.();
			this.unwatch = null;
			this.notify('cancelled');
		}
		return true;
	}

	isCancelled(): boolean {
		return this.cancelled;
	}

	override dispose(): void {
		this.cancel();
		super.dispose();
	}
}
