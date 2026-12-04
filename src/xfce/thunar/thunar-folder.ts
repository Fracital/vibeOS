// Thunar 4.21.7 c5787ce8, thunar/thunar-folder.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial source-order port: local folder job, loaded/files maps, diff signals,
// loading property, monitor/reset and get_for_file. Pending: per-event rename
// pairing, content-type job, thumbnail batching, remote enumerators and exact
// GFileMonitor scheduling. JS Promise generation replaces cancellable GJob.
import { GObject } from '../../vgtk/object';
import { ThunarFile, ThunarFileCache, GioError, fileLocation, localLocation, queryError, type ThunarFileInfo, type ThunarFileSystem } from './thunar-file';
import type { FileSystem } from '../../vgtk/platform/types';

export type FolderFileSystem = ThunarFileSystem & Pick<FileSystem, 'readDir'> & {
	listUri?(uri: string): Promise<string[]>;
};

// Parse Path and DeletionDate from a freedesktop .trashinfo file.
function parseTrashInfo(text: string): { originalPath?: string; deletionDate?: string } {
	let originalPath: string | undefined, deletionDate: string | undefined;
	for (const line of text.split(/\r?\n/)) {
		if (line.startsWith('Path=')) {
			try { originalPath = decodeURIComponent(line.slice(5)); } catch { originalPath = line.slice(5); }
		} else if (line.startsWith('DeletionDate=')) {
			deletionDate = line.slice(13).trim() || undefined;
		}
	}
	return { originalPath, deletionDate };
}

// Back trash:/// URIs with the freedesktop local home trash directory
// ($XDG_DATA_HOME/Trash/files and info) so DisplayTrash and trash browsing work
// without a separate GVfs daemon.
export function withLocalTrashFs<T extends FolderFileSystem>(fs: T, dataHome: string): T {
	const base = dataHome.replace(/\/+$/, '') + '/Trash';
	const filesDir = base + '/files';
	const infoDir = base + '/info';
	const decodeTrashRel = (uri: string): string => {
		const raw = uri.slice('trash:///'.length).replace(/\/+$/, '');
		if (!raw) return '';
		const parts = raw.split('/').map(part => {
			let decoded: string;
			try { decoded = decodeURIComponent(part); } catch { throw new GioError('INVALID_ARGUMENT', 'Invalid trash URI'); }
			if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\0'))
				throw new GioError('INVALID_ARGUMENT', 'Invalid trash URI');
			return decoded;
		});
		return parts.join('/');
	};
	return Object.assign(Object.create(Object.getPrototypeOf(fs)), fs, {
		async queryUri(uri: string): Promise<ThunarFileInfo> {
			if (!uri.startsWith('trash:///')) {
				if (fs.queryUri) return fs.queryUri(uri);
				throw new GioError('NOT_SUPPORTED', 'Operation not supported');
			}
			const rel = decodeTrashRel(uri);
			if (!rel) {
				const entries = await fs.readDir(filesDir).catch(() => []);
				return { directory: true, writable: true, displayName: 'Trash', trashItemCount: entries.length, size: 0, mtime: Date.now() };
			}
			const target = filesDir + '/' + rel;
			let info: ThunarFileInfo;
			try { info = fs.lstat ? await fs.lstat(target) : await fs.stat(target); }
			catch (error) { throw queryError(error, uri); }
			let trashOriginalPath: string | undefined, trashDeletionDate: string | undefined;
			if (!rel.includes('/') && fs.readFile) {
				const meta = await fs.readFile(infoDir + '/' + rel + '.trashinfo').then(data => parseTrashInfo(new TextDecoder().decode(data))).catch(() => undefined);
				trashOriginalPath = meta?.originalPath;
				trashDeletionDate = meta?.deletionDate;
			}
			const basename = rel.slice(rel.lastIndexOf('/') + 1);
			return { ...info, displayName: basename, trashOriginalPath, trashDeletionDate };
		},
		async listUri(uri: string): Promise<string[]> {
			if (!uri.startsWith('trash:///')) {
				if (fs.listUri) return fs.listUri(uri);
				throw new GioError('NOT_SUPPORTED', 'Operation not supported');
			}
			const rel = decodeTrashRel(uri);
			const dir = rel ? filesDir + '/' + rel : filesDir;
			const names = await fs.readDir(dir).catch(() => []);
			const prefix = rel ? 'trash:///' + rel.split('/').map(encodeURIComponent).join('/') + '/' : 'trash:///';
			return names.map(name => prefix + encodeURIComponent(name));
		},
	});
}

export class ThunarFolder extends GObject {
	private readonly filesMap = new Set<ThunarFile>();
	private readonly loadedFilesMap = new Set<ThunarFile>();
	private readonly directoryRetention:()=>void;
	private readonly fileRetentions=new Map<ThunarFile,()=>void>();
	private readonly loadedRetentions=new Map<ThunarFile,()=>void>();
	private readonly fileHandlers = new Map<ThunarFile, number[]>();
	private readonly directoryHandlers: number[];
	private stopMonitor?: () => void;
	private loaded = false;
	private generation = 0;
	private inDestruction = false;
	private active?: Promise<void>;
	private pendingMonitorReload = false;
	private reloadInfo = false;
	private readonly correspondingFile: ThunarFile;
	private readonly fs: FolderFileSystem;
	private readonly cache: ThunarFileCache;
	constructor(file: ThunarFile, fs: FolderFileSystem, cache: ThunarFileCache) {
		super();
		if (!file.isDirectory()) throw new GioError('NOT_DIRECTORY','Not a directory');
		this.correspondingFile = file;
		this.fs = fs;
		this.cache = cache;
		this.directoryRetention=cache.retain(file);
		this.directoryHandlers = [
			file.connect('changed', () => this.folderChanged()),
			file.connect('destroy', () => this.folderDestroyed()),
		];
	}

	private addFile(file: ThunarFile): void {
		if (this.filesMap.has(file)) return;
		this.filesMap.add(file);
		this.fileRetentions.set(file,this.cache.retain(file));
		this.fileHandlers.set(file,[
			file.connect('changed', () => this.emit('files-changed', [file])),
			file.connect('destroy', () => this.removeFile(file)),
		]);
	}
	private removeFile(file: ThunarFile, emit = true): void {
		if (!this.filesMap.delete(file)) return;
		for (const id of this.fileHandlers.get(file) ?? []) file.disconnect(id);
		this.fileHandlers.delete(file);
		this.fileRetentions.get(file)?.();this.fileRetentions.delete(file);
		if (emit) this.emit('files-removed',[file]);
	}
	private error(error: unknown): void { this.emit('error',error); }
	private filesReady(files: readonly ThunarFile[]): void {
		for (const file of files) {
			if(this.loadedFilesMap.has(file))continue;
			this.loadedFilesMap.add(file);this.loadedRetentions.set(file,this.cache.retain(file));
		}
	}
	private clearLoadedFiles():void {
		for(const release of this.loadedRetentions.values())release();
		this.loadedRetentions.clear();this.loadedFilesMap.clear();
	}

	private async finished(generation: number): Promise<void> {
		if (generation !== this.generation || this.inDestruction) return;
		const added: ThunarFile[] = [];
		const removed: ThunarFile[] = [];
		for (const file of this.loadedFilesMap) {
			if (this.filesMap.has(file)) continue;
			this.addFile(file);
			added.push(file);
		}
		for (const file of this.filesMap) {
			if (this.loadedFilesMap.has(file)) continue;
			this.removeFile(file,false);
			removed.push(file);
		}
		this.clearLoadedFiles();
		if (added.length) this.emit('files-added', added);
		if (removed.length) this.emit('files-removed', removed);
		// Reload info only after membership is reconciled, as in folder_finished.
		if (this.reloadInfo) {
			this.reloadInfo = false;
			for (const file of [...this.filesMap]) {
				if (generation !== this.generation || this.inDestruction) return;
				try { await this.cache.reload(file); } catch { /* destroy handler removes file */ }
			}
			// Avoid triggering another reload via our own corresponding-file change.
			this.suppressDirectoryChange = true;
			try { await this.cache.reload(this.correspondingFile); }
			catch { /* destroy handler disposes folder */ }
			finally { this.suppressDirectoryChange = false; }
		}
		if (generation !== this.generation || this.inDestruction) return;
		this.loaded = true;
		this.notify('loading');
	}
	private suppressDirectoryChange = false;
	private folderChanged(): void {
		if (!this.suppressDirectoryChange) this.requestMonitorReload();
	}
	private folderDestroyed(): void { if (!this.inDestruction) this.dispose(); }
	private monitor(): void { this.requestMonitorReload(); }
	private resetMonitor(): void {
		// No gap between repeated reloads: keep the existing watch for the same
		// directory while the worker scans. Reconnect on replacement.
		if (this.stopMonitor || this.correspondingFile.path === null) return;
		if (this.fs.watchFile) this.stopMonitor = this.fs.watchFile(this.correspondingFile.path, () => this.monitor());
		else if (this.fs.watch) this.stopMonitor = this.fs.watch(this.correspondingFile.path, () => this.requestMonitorReload());
	}
	private requestMonitorReload(): void {
		if (this.inDestruction) return;
		if (this.active) { this.pendingMonitorReload = true; return; }
		void this.reload(true);
	}
	getCorrespondingFile(): ThunarFile { return this.correspondingFile; }
	getFiles(): ReadonlySet<ThunarFile> { return this.filesMap; }
	getLoading(): boolean { return !this.loaded; }
	hasFolderMonitor(): boolean { return this.stopMonitor !== undefined; }
	override getProperty<T>(name: string): T {
		if (name === 'corresponding-file') return this.correspondingFile as T;
		if (name === 'loading') return this.getLoading() as T;
		return super.getProperty<T>(name);
	}
	async reload(reloadInfo: boolean): Promise<void> {
		if (this.inDestruction) return;
		const generation = ++this.generation;
		this.reloadInfo = reloadInfo;
		this.clearLoadedFiles();
		this.loaded = false;
		this.notify('loading');
		this.resetMonitor();
		const scan = (async () => {
			try {
				const directory = this.correspondingFile.path;
				if (directory === null) {
					if (!this.fs.listUri) throw new GioError('NOT_SUPPORTED','Operation not supported');
					const uris = await this.fs.listUri(this.correspondingFile.uri);
					for (let i = 0; i < uris.length; i += 16) {
						if (generation !== this.generation || this.inDestruction) return;
						const batch = uris.slice(i, i + 16);
						const files = await Promise.all(batch.map(async uri => {
							try { return await this.cache.get(fileLocation(uri)); }
							catch (error) {
								if (error instanceof GioError && error.code === 'NOT_FOUND') return null;
								throw error;
							}
						}));
						if (generation !== this.generation || this.inDestruction) return;
						this.filesReady(files.filter((file): file is ThunarFile => file !== null));
					}
					await this.finished(generation);
					return;
				}
				const names = await this.fs.readDir(directory);
				// Bound concurrent kernel requests; GIO enumeration is asynchronous.
				for (let i = 0; i < names.length; i += 16) {
					if (generation !== this.generation || this.inDestruction) return;
					const batch = names.slice(i,i+16);
					const files = await Promise.all(batch.map(async name => {
						if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) throw new GioError('INVALID_ARGUMENT','Invalid guest directory entry');
						try { return await this.cache.get(localLocation(directory + '/' + name)); }
						catch (error) {
							// A name may disappear between enumeration and query.
							if (error instanceof GioError && error.code === 'NOT_FOUND') return null;
							throw error;
						}
					}));
					if (generation !== this.generation || this.inDestruction) return;
					this.filesReady(files.filter((file): file is ThunarFile => file !== null));
				}
				await this.finished(generation);
			} catch (error) {
				if (generation !== this.generation || this.inDestruction) return;
				this.clearLoadedFiles();
				this.error(error);
				this.loaded = true;
				this.notify('loading');
			}
		})();
		this.active = scan;
		try { await scan; }
		finally {
			if (this.active === scan) {
				this.active = undefined;
				if (this.pendingMonitorReload) {
					this.pendingMonitorReload = false;
					this.requestMonitorReload();
				}
			}
		}
	}
	override dispose(): void {
		if (this.inDestruction) return;
		this.inDestruction = true;
		this.generation++;
		this.stopMonitor?.();
		this.stopMonitor = undefined;
		for (const id of this.directoryHandlers) this.correspondingFile.disconnect(id);
		for (const file of [...this.filesMap]) this.removeFile(file,false);
		this.clearLoadedFiles();
		this.directoryRetention();
		this.emit('destroy');
		super.dispose();
	}
}

// thunar_folder_get_for_file: shared object per corresponding ThunarFile,
// with explicit leases because an active monitor keeps the object alive.
export class ThunarFolderCache {
	private readonly folders = new Map<ThunarFile,{folder:ThunarFolder;count:number;destroyId:number}>();
	private readonly fs: FolderFileSystem;
	private readonly files: ThunarFileCache;
	constructor(fs: FolderFileSystem, files: ThunarFileCache) { this.fs = fs; this.files = files; }
	getForFile(file: ThunarFile): {folder:ThunarFolder;release:()=>void} {
		let entry = this.folders.get(file);
		if (!entry) {
			const folder = new ThunarFolder(file,this.fs,this.files);
			const destroyId = folder.connect('destroy',() => { if (this.folders.get(file)?.folder === folder) this.folders.delete(file); });
			entry = {folder,count:0,destroyId};
			this.folders.set(file,entry);
			void folder.reload(false);
		}
		entry.count++;
		const acquired = entry;
		let released = false;
		return {folder:entry.folder,release:() => {
			if (released) return;
			released = true;
			if (--acquired.count !== 0) return;
			if (this.folders.get(file) === acquired) {
				this.folders.delete(file);
				acquired.folder.disconnect(acquired.destroyId);
				acquired.folder.dispose();
			}
		}};
	}
	dispose(): void {
		for (const {folder} of this.folders.values()) folder.dispose();
		this.folders.clear();
	}
}
