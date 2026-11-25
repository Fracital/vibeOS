// Thunar 4.21.7 c5787ce8, thunar/thunar-file.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial port: get/get_with_info/get_for_uri/get_async, file getters, cache_lookup,
// and reload for local guest files. GObject refcounts and GFile identities use JS
// weak references and canonical URI keys. Other functions remain unported:
// mount/device/recent/trash, symlinks, monitors, launch, metadata, permissions,
// thumbnails, collation, icons, emblems, rename, copy and deletion.
import { GObject } from '../../vgtk/object';
import type { FileInfo, FileSystem } from '../../vgtk/platform/types';
import type { NavigatorFile } from './thunar-navigator';

export interface LocalLocation { path: string; uri: string }

export function localLocation(input: string, cwd?: string): LocalLocation {
	let path = input;
	if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
		const match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/i.exec(input);
		if (!match) throw Error('Unsupported guest URI: ' + input);
		path = match[1].split('/').map(segment => {
			const decoded = decodeURIComponent(segment);
			if (decoded.includes('/') || decoded.includes('\0')) throw Error('Invalid file URI segment');
			return decoded;
		}).join('/');
	}
	if (!path.startsWith('/')) {
		if (!cwd?.startsWith('/')) throw Error('Relative path requires guest cwd');
		path = cwd + '/' + path;
	}
	if (path.includes('\0')) throw Error('Invalid guest path');
	const components: string[] = [];
	for (const component of path.split('/')) {
		if (!component || component === '.') continue;
		if (component === '..') components.pop();
		else components.push(component);
	}
	path = '/' + components.join('/');
	return { path, uri: 'file:///' + components.map(encodeURIComponent).join('/') };
}

export class ThunarFile extends GObject implements NavigatorFile {
	private info: FileInfo;
	readonly path: string;
	readonly uri: string;
	constructor(location: LocalLocation, info: FileInfo) {
		super();
		this.path = location.path;
		this.uri = location.uri;
		this.info = { ...info };
	}
	getFile(): string { return this.uri; }
	getInfo(): Readonly<FileInfo> { return { ...this.info }; }
	getBasename(): string { return this.path === '/' ? '/' : this.path.slice(this.path.lastIndexOf('/') + 1); }
	getSize(): number { return this.info.size; }
	isMounted(): boolean { return true; } // only successful local stat, never remote placeholders
	isDirectory(): boolean { return this.info.directory; }
	isHidden(): boolean {
		return (this.info.hidden ?? this.getBasename().startsWith('.')) || this.getBasename().endsWith('~');
	}
	getDisplayName(): string { return this.getBasename(); }
	get directory(): boolean { return this.isDirectory(); }
	get mounted(): boolean { return this.isMounted(); }
	get displayName(): string { return this.getDisplayName(); }

	// The worker owns refreshing metadata; clients observe the same cached object.
	updateInfo(info: FileInfo): void {
		this.info = { ...info };
		this.emit('changed');
	}
}

export class ThunarFileCache {
	private readonly cache = new Map<string, WeakRef<ThunarFile>>();
	private readonly pending = new Map<string, Promise<ThunarFile>>();
	private readonly finalizers = new FinalizationRegistry<string>(key => {
		if (!this.cache.get(key)?.deref()) this.cache.delete(key);
	});
	private readonly fs: Pick<FileSystem, 'stat'>;
	constructor(fs: Pick<FileSystem, 'stat'>) { this.fs = fs; }

	async get(location: LocalLocation): Promise<ThunarFile> {
		const cached = this.cacheLookup(location);
		if (cached) return cached;
		const pending = this.pending.get(location.uri);
		if (pending) return pending;
		const task = this.fs.stat(location.path).then(info => this.getWithInfo(location, info));
		this.pending.set(location.uri, task);
		try { return await task; }
		finally { this.pending.delete(location.uri); }
	}

	getWithInfo(location: LocalLocation, info: FileInfo): ThunarFile {
		const cached = this.cacheLookup(location);
		if (cached) return cached;
		const file = new ThunarFile(location, info);
		this.cache.set(location.uri, new WeakRef(file));
		this.finalizers.register(file, location.uri);
		return file;
	}

	getForUri(input: string, cwd?: string): Promise<ThunarFile> {
		return this.get(localLocation(input, cwd));
	}

	// Async GIO callback is replaced by a Promise, preserving errors.
	getAsync(location: LocalLocation): Promise<ThunarFile> { return this.get(location); }

	cacheLookup(location: LocalLocation): ThunarFile | null {
		return this.cache.get(location.uri)?.deref() ?? null;
	}

	async reload(file: ThunarFile): Promise<void> {
		try { file.updateInfo(await this.fs.stat(file.path)); }
		catch (error) {
			if (this.cache.get(file.uri)?.deref() === file) this.cache.delete(file.uri);
			file.emit('destroy');
			throw error;
		}
	}
}
