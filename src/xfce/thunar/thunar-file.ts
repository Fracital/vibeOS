// Thunar 4.21.7 c5787ce8, thunar/thunar-file.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial source-order port. GType/refcounts/weak pointers use JS GObject/WeakRef.
// Pending: execute/launch, volume and GAppInfo integration, full content-type
// database and collation, custom-icon writes, thumbnail generation/cache path,
// directory-specific persistence, and exact guest GIO/monitor semantics.
// GIO query/monitor calls go through the guest FS; no host or browser file store.
import { GObject } from '../../vgtk/object';
import type { FileInfo, FileSystem } from '../../vgtk/platform/types';
// the per-path events a guest file monitor reports (GFileMonitorEvent subset)
type PlatformFileMonitorEvent = 'created' | 'deleted' | 'changed' | 'changes-done-hint';
import type { NavigatorFile } from './thunar-navigator';
import { normalizeUnicode, casefoldUnicode } from './thunar-unicode';
import { formatSize, humanizeFileTime } from './thunar-util';

export interface FileLocation { path: string | null; uri: string }
export interface LocalLocation extends FileLocation { path: string }
export type FileKind = 'unknown' | 'regular' | 'directory' | 'symbolic-link' | 'special' | 'shortcut' | 'mountable';
export interface ThunarFileInfo extends FileInfo {
	kind?: FileKind; mode?: number; atime?: number|null; ctime?: number|null; birthtime?: number; inode?: number;
	symlink?: boolean; symlinkTarget?: string; displayName?: string; backup?: boolean;
	targetUri?: string; mountpoint?: boolean; canMount?: boolean; mounted?: boolean;
	readable?: boolean; writable?: boolean; canRename?: boolean; canTrash?: boolean;
	allocatedSize?: number; filesystemId?: string; trusted?: boolean; trashOriginalPath?: string; trashDeletionDate?: string;
	trashItemCount?: number; recentModified?: string; customIconName?: string;
	emblems?: readonly string[]; mountIconName?: string; metadata?: Record<string,string>;
}
export interface FileMonitorEvent {
	path: string; otherPath?: string;
	type: 'changed' | 'changes-done-hint' | 'deleted' | 'created' | 'attribute-changed' | 'pre-unmount' | 'unmounted' | 'moved' | 'renamed' | 'moved-in' | 'moved-out';
}
// Additional operations requested in vgtk-api-requests.md. Optional until vgtk
// exposes real kernel metadata. Never synthesize a mounted trash or remote FS.
export interface ThunarFileSystem {
	stat(path: string): Promise<ThunarFileInfo>;
	lstat?(path: string): Promise<ThunarFileInfo>;
	readlink?(path: string): Promise<string>;
	queryUri?(uri: string): Promise<ThunarFileInfo>;
	readFile?: FileSystem['readFile'];
	readDir?: FileSystem['readDir'];
	renameNoReplace?(from: string, to: string): Promise<void>;
	watch?: FileSystem['watch'];
	// GFileMonitor on one path (src/vgtk/platform/types.ts FileSystem.watchFile)
	watchFile?(path: string, callback: (event: PlatformFileMonitorEvent) => void): () => void;
}
export type ThumbnailSize = 'normal' | 'large' | 'x-large' | 'xx-large';
export type ThumbnailState = 'unknown' | 'none' | 'ready' | 'loading';
interface ThumbnailEntry { state: ThumbnailState; path?: string; request?: number }
const directorySettings = [
	'thunar-view-type','thunar-sort-column','thunar-sort-folders-first','thunar-sort-order',
	'thunar-zoom-level','thunar-zoom-level-ThunarDetailsView','thunar-zoom-level-ThunarIconView',
	'thunar-zoom-level-ThunarCompactView',
] as const;
export interface FileMetadataWriter { set(uri:string,key:string,value:string|null):Promise<void> }
export interface ExecutePolicy {
	systemDataDirs: readonly string[];
	metadataSupported: boolean;
	shellScripts: 'never' | 'ask' | 'always';
	contentType(file: ThunarFile): Promise<string | null>;
	contentTypeCanExecute(type: string): boolean;
	contentTypeIsA(type: string, supertype: string): boolean;
	contentTypeEquals(type: string, other: string): boolean;
}
export const DragAction = { Default:1, Copy:2, Move:4, Link:8, Private:16, Ask:32 } as const;
export interface DropDecision { actions: number; suggested: number }
export class GioError extends Error {
	readonly code: string;
	readonly domain: string;
	constructor(code: string, message: string, domain = 'g-io-error-quark') {
		super(message); this.name = 'GioError'; this.code = code; this.domain = domain;
	}
}
// g_io_error_from_errno mapping for the guest WASI/musl errno set.
const errnoInfo: Record<string, [string, string]> = {
	ENOENT: ['NOT_FOUND', 'No such file or directory'],
	ENOTDIR: ['NOT_DIRECTORY', 'Not a directory'],
	EACCES: ['PERMISSION_DENIED', 'Permission denied'],
	EPERM: ['PERMISSION_DENIED', 'Operation not permitted'],
	ELOOP: ['TOO_MANY_LINKS', 'Too many levels of symbolic links'],
	ENAMETOOLONG: ['FILENAME_TOO_LONG', 'File name too long'],
	EIO: ['FAILED', 'Input/output error'],
	EINVAL: ['INVALID_ARGUMENT', 'Invalid argument'],
	ENOSYS: ['NOT_SUPPORTED', 'Function not implemented'],
	EEXIST: ['EXISTS', 'File exists'],
	EISDIR: ['IS_DIRECTORY', 'Is a directory'],
	ENOTEMPTY: ['NOT_EMPTY', 'Directory not empty'],
	ENOSPC: ['NO_SPACE', 'No space left on device'],
	EDQUOT: ['FAILED', 'Disk quota exceeded'],
	EROFS: ['READ_ONLY', 'Read-only file system'],
	EXDEV: ['FAILED', 'Invalid cross-device link'],
	EBUSY: ['BUSY', 'Device or resource busy'],
	EAGAIN: ['WOULD_BLOCK', 'Resource temporarily unavailable'],
	EBADF: ['FAILED', 'Bad file descriptor'],
	EFBIG: ['FAILED', 'File too large'],
	EINTR: ['FAILED', 'Interrupted system call'],
	ENOTSUP: ['NOT_SUPPORTED', 'Operation not supported'],
	EOPNOTSUPP: ['NOT_SUPPORTED', 'Operation not supported'],
};
// NativeFS uses WASI numbering, not the Linux host errno values.
const wasiErrno: Record<number,string> = {2:'EACCES',6:'EAGAIN',8:'EBADF',10:'EBUSY',19:'EDQUOT',20:'EEXIST',22:'EFBIG',27:'EINTR',28:'EINVAL',29:'EIO',31:'EISDIR',32:'ELOOP',37:'ENAMETOOLONG',44:'ENOENT',51:'ENOSPC',52:'ENOSYS',54:'ENOTDIR',55:'ENOTEMPTY',58:'ENOTSUP',63:'EPERM',69:'EROFS',75:'EXDEV'};
function errnoOf(error: unknown): string | undefined {
	if (typeof error === 'object' && error !== null) {
		const detail = error as {code?:unknown;errno?:unknown};
		if (typeof detail.code === 'string' && detail.code in errnoInfo) return detail.code;
		if (typeof detail.errno === 'string' && detail.errno in errnoInfo) return detail.errno;
		if (typeof detail.errno === 'number') return wasiErrno[Math.abs(detail.errno)];
		if (typeof detail.code === 'number') return wasiErrno[Math.abs(detail.code)];
	}
	// Legacy guest errors may use the exact errno prefix. Do not guess an
	// errno from unstructured English prose or reinterpret Linux host numbers.
	return error instanceof Error ? /^([A-Z][A-Z0-9]+): /.exec(error.message)?.[1] : undefined;
}
export function queryError(error: unknown, path: string): unknown {
	if (error instanceof GioError) return error;
	const errno = errnoOf(error);
	const known = errno === undefined ? undefined : errnoInfo[errno];
	if (!known) return error;
	return new GioError(known[0], 'Error when getting information for file \u201c' + path + '\u201d: ' + known[1]);
}

export function localLocation(input: string, cwd?: string): LocalLocation {
	let path = input;
	if (/^[a-z][a-z0-9+.-]*:/i.test(input)) {
		const match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/i.exec(input);
		if (!match) throw new GioError('NOT_SUPPORTED', 'Operation not supported');
		path = match[1].split('/').map(segment => {
			const decoded = decodeURIComponent(segment);
			if (decoded.includes('/') || decoded.includes('\0')) throw new GioError('INVALID_ARGUMENT', 'Invalid file URI segment');
			return decoded;
		}).join('/');
	}
	if (!path.startsWith('/')) {
		if (!cwd?.startsWith('/')) throw new GioError('INVALID_ARGUMENT', 'Relative path requires guest cwd');
		path = cwd + '/' + path;
	}
	if (path.includes('\0')) throw new GioError('INVALID_ARGUMENT', 'Invalid guest path');
	const components: string[] = [];
	for (const component of path.split('/')) {
		if (!component || component === '.') continue;
		if (component === '..') components.pop();
		else components.push(component);
	}
	path = '/' + components.join('/');
	return { path, uri: 'file:///' + components.map(encodeURIComponent).join('/') };
}

export function fileLocation(input: string, cwd?: string): FileLocation {
	if (/^[a-z][a-z0-9+.-]*:/i.test(input) && !/^file:/i.test(input)) return {path: null, uri: input};
	return localLocation(input, cwd);
}
export function parentLocation(location: FileLocation): FileLocation | null {
	if (location.path !== null) {
		if (location.path === '/') return null;
		return localLocation(location.path.slice(0, location.path.lastIndexOf('/')) || '/');
	}
	const m = /^(\w[\w+.-]*:\/\/[^/]*)(\/.*)?$/.exec(location.uri);
	if (!m || !m[2] || m[2] === '/') return null;
	return {path:null, uri:m[1] + (m[2].replace(/\/+$/, '').slice(0, m[2].replace(/\/+$/, '').lastIndexOf('/')) || '/')};
}

export class ThunarFile extends GObject implements NavigatorFile {
	private info: ThunarFileInfo | null;
	private location: FileLocation;
	private mountedFlag = true;
	private basename = '<UNKNOWN>';
	private name = '<UNKNOWN>';
	private contentType: string | null = null;
	private customIconName: string | null = null;
	private changedTimer?: ReturnType<typeof setTimeout>;
	private changeRequested = false;
	private fileCount = 0;
	private fileCountTimestamp = 0;
	private countPending?: Promise<number>;
	private readonly thumbnailEntries=new Map<ThumbnailSize,ThumbnailEntry>();
	private isThumbnail=false;
	constructor(location: FileLocation, info: ThunarFileInfo | null, notMounted = false) {
		super();
		this.location = location;
		this.info = info === null ? null : {...info};
		this.infoReload();
		if (notMounted) this.mountedFlag = false;
	}
	get path(): string | null { return this.location.path; }
	get uri(): string { return this.location.uri; }
	replaceFile(location: FileLocation): void {
		this.location = location; this.fileCountTimestamp = 0; this.countPending = undefined; this.thumbnailEntries.clear(); this.infoReload();
	}

	// thunar_file_info_clear / thunar_file_info_reload
	private infoClear(): void {
		this.info = null;
		this.mountedFlag = true;
		this.basename = '<UNKNOWN>';
		this.name = '<UNKNOWN>';
		this.contentType = null;
		this.customIconName = null;
	}
	private infoReload(): void {
		const info = this.info;
		if (info?.kind === 'mountable') this.mountedFlag = !!info.targetUri && !info.canMount;
		if (info?.mounted !== undefined) this.mountedFlag = info.mounted;
		if (this.path !== null) this.basename = this.path === '/' ? '/' : this.path.slice(this.path.lastIndexOf('/') + 1);
		else {
			const trimmed = this.uri.replace(/\/+$/, '');
			const part = trimmed.slice(trimmed.lastIndexOf('/') + 1);
			try { this.basename = part.includes(':') ? '<UNKNOWN>' : decodeURIComponent(part); }
			catch { this.basename = part; }
		}
		if (this.path === '/proc/kmsg') this.setContentType('application/octet-stream');
		this.customIconName = info?.customIconName || null;
		if (this.isTrash()) this.name = 'Trash';
		else if (info?.displayName) this.name = info.displayName === '/' ? 'File System' : info.displayName;
		else this.name = this.basename === '/' ? 'File System' : this.basename === '<UNKNOWN>' ? '?' : this.basename;
	}

	getFile(): string { return this.uri; }
	getInfo(): Readonly<ThunarFileInfo> | null { return this.info === null ? null : {...this.info}; }
	getParentLocation(): FileLocation | null { return parentLocation(this.location); }
	getDate(kind: 'created'|'accessed'|'modified'|'deleted'|'recency'): number | undefined {
		if (kind === 'created') return this.info?.birthtime;
		if (kind === 'accessed') return this.info?.atime??undefined;
		if (kind === 'modified') return this.info?.mtime??undefined;
		const raw = kind === 'deleted' ? this.info?.trashDeletionDate : this.info?.recentModified;
		return raw ? Date.parse(raw) : undefined;
	}
	getDateString(kind: 'created'|'accessed'|'modified'|'deleted'|'recency', style: string, custom: string | null, now?: Date): string {
		return humanizeFileTime(this.getDate(kind),style,custom,now);
	}
	getModeString(): string {
		const kind = this.getKind(), mode = this.getMode();
		const type = kind === 'symbolic-link' ? 'l' : kind === 'regular' ? '-' : kind === 'directory' ? 'd'
			: ({[0o020000]:'c',[0o140000]:'s',[0o010000]:'f',[0o060000]:'b'} as Record<number,string>)[mode & 0o170000] ?? ' ';
		const text = [type];
		for (let i = 0; i < 9; i++) text.push(mode & (0o400 >> i) ? 'rwx'[i%3] : '-');
		if (mode & 0o4000) text[3] = 's';
		if (mode & 0o2000) text[6] = 's';
		if (mode & 0o1000) text[9] = 't';
		return text.join('');
	}
	getSizeString(): string { return formatSize(this.getSize(),false); }
	getSizeInBytesString(): string { return String(this.getSize()); } // C.UTF-8 has no grouping
	getSizeStringFormatted(binary: boolean): string { return formatSize(this.getSize(),binary); }
	getSizeStringLong(binary: boolean): string { return formatSize(this.getSize(),binary,true); }
	getContentType(): string | null {
		if (this.contentType === null) {
			if (this.isDirectory()) this.setContentType('inode/directory');
			else if (this.info?.mimeType) this.setContentType(this.info.mimeType);
			else if (this.getKind() === 'symbolic-link') this.setContentType('inode/symlink');
		}
		return this.contentType;
	}
	setContentType(value: string): void { if (this.contentType === null) this.contentType = value; }
	getContentTypeDesc(description: (mime: string)=>string, addLinkTarget: boolean): string {
		const type = this.getContentType();
		if (type === null) return '';
		if (type === 'inode/symlink') return 'broken link';
		const text = description(type);
		if (this.isSymlink()) return text + (addLinkTarget ? ' (link to '+(this.getSymlinkTarget() ?? '(null)')+')' : ' (link)');
		if (this.isMountpoint()) return text + ' (mount point)';
		return text;
	}
	getSymlinkTarget(): string | null { return this.info?.symlinkTarget ?? null; }
	getBasename(): string { return this.basename; }
	isSymlink(): boolean { return this.info?.symlink ?? this.info?.kind === 'symbolic-link'; }
	getSize(): number { return this.info?.size ?? 0; }
	getSizeOnDisk(): number { return this.info?.allocatedSize ?? -1; }
	getKind(): FileKind { return this.info?.kind ?? (this.info ? this.info.directory ? 'directory' : 'regular' : 'unknown'); }
	getTargetLocation(): FileLocation | null {
		if (this.info === null) return this.location;
		return this.info.targetUri ? fileLocation(this.info.targetUri) : null;
	}
	getMode(): number { return this.info === null ? 0 : this.info.mode ?? (this.isDirectory() ? 0o777 : 0o666); }
	isMounted(): boolean { return this.mountedFlag; }
	isDirectory(): boolean { return this.getKind() === 'directory'; }
	isShortcut(): boolean { return this.getKind() === 'shortcut'; }
	isMountable(): boolean { return this.getKind() === 'mountable'; }
	isMountpoint(): boolean { return this.info?.mountpoint === true; }
	isLocal(): boolean { return this.path !== null; }
	isParent(child: ThunarFile): boolean { return child.getParentLocation()?.uri === this.uri; }
	isGfileAncestor(ancestor: FileLocation): boolean {
		let current = this.getParentLocation();
		while (current !== null) {
			if (current.uri === ancestor.uri) return true;
			current = parentLocation(current);
		}
		return false;
	}
	isAncestor(ancestor: ThunarFile): boolean { return this.isGfileAncestor({path:ancestor.path,uri:ancestor.uri}); }
	isReadable(): boolean { return this.info !== null && (this.info.readable ?? true); }
	isWritable(): boolean { return this.info !== null && (this.info.writable ?? (this.info.readonly === undefined || !this.info.readonly)); }
	hasExecuteBit(): boolean {
		if (!this.info || this.isDirectory()) return false;
		return this.info.executable ?? ((this.info.mode ?? 0) & 0o111) !== 0;
	}
	isHidden(): boolean {
		return this.info !== null && ((this.info.hidden ?? this.basename.startsWith('.')) || (this.info.backup ?? this.basename.endsWith('~')));
	}
	isHome(home: string): boolean { return this.uri === localLocation(home).uri; }
	isRegular(): boolean { return this.getKind() === 'regular'; }
	isTrash(): boolean { return this.uri === 'trash:///'; }
	isTrashed(): boolean { return this.uri.startsWith('trash:'); }
	isRecent(): boolean { return this.uri === 'recent:///'; }
	isInRecent(): boolean { return this.uri.startsWith('recent:'); }
	isDesktopFile(): boolean { return this.basename.endsWith('.desktop') && this.isRegular(); }
	getDisplayName(): string { return this.name; }
	getDeletionDate(): string | null { return this.info?.trashDeletionDate ?? null; }
	getRecency(): string | null { return this.info?.recentModified ?? null; }
	getOriginalPath(): string | null { return this.info?.trashOriginalPath ?? null; }
	getTrashItemCount(): number { return this.info?.trashItemCount ?? 0; }
	isChmodable(euid: number): boolean { return !this.isTrashed() && (euid === 0 || this.info?.uid === euid); }
	isRenameable(): boolean { return this.info?.canRename === true; }
	canBeTrashed(): boolean { return this.info?.canTrash === true; }
	// thunar_file_get_file_count / thunar_file_set_file_count
	getFileCount(): number { return this.isDirectory() ? this.fileCount : 0; }
	setFileCount(count: number): void { if (this.isDirectory()) this.fileCount = count; }
	async countFiles(fs: Pick<FileSystem, 'readDir'> & Partial<Pick<FileSystem, 'stat'>>, now = Date.now): Promise<number> {
		if (!this.isDirectory()) return 0;
		if (this.path === null) return -1;
		const path = this.path;
		if (this.countPending) return this.countPending;
		const task = (async () => {
			let modified: number|null;
			try { modified = fs.stat ? (await fs.stat(path)).mtime : this.info?.mtime ?? null; }
			catch { return -1; }
			if (this.path !== path) return -1;
			if (modified!==null && modified < this.fileCountTimestamp) return this.fileCount;
			this.fileCountTimestamp = now();
			try {
				const count = (await fs.readDir(path)).length;
				if (this.path === path) this.setFileCount(count);
				return count;
			} catch {
				if (this.path === path) this.fileCountTimestamp = 0;
				return -1;
			}
		})();
		this.countPending = task;
		try { return await task; }
		finally { if (this.countPending === task) this.countPending = undefined; }
	}
	// thunar_file_get_emblem_names, ordered prepend semantics.
	getEmblemNames(effectiveUid:number, groupIds:readonly number[]):string[] {
		if(!this.info)return [];
		const names=[...(this.info.emblems??[])];
		if(this.isSymlink())names.unshift('emblem-symbolic-link');
		const uid=this.info.uid;
		let denied=false;
		if(uid!==undefined&&effectiveUid!==0){
			const mode=this.getMode();
			denied=(mode&(uid===effectiveUid?0o100:this.info.gid!==undefined&&groupIds.includes(this.info.gid)?0o010:0o001))===0;
		}
		if(!this.isReadable()||(this.isDirectory()&&denied))names.unshift('emblem-unreadable');
		else if(uid===effectiveUid&&!this.isWritable()&&!this.isTrashed()&&!this.isInRecent())names.unshift('emblem-readonly');
		if(this.isMountpoint()&&this.info.mountIconName)names.unshift(this.info.mountIconName);
		return names;
	}
	// thunar_g_file_set_metadata_setting and _clear_metadata_setting on
	// file->info: the in-memory "metadata::emblems" changes even when GVfs
	// cannot store it, and lasts until the next reload replaces the info
	setInfoEmblems(names:readonly string[]|null):void{
		if(!this.info)return;
		if(names!==null){this.info={...this.info,emblems:[...names]};return}
		if(this.info.emblems===undefined)return;
		const next={...this.info};delete next.emblems;this.info=next;
	}
	isDesktop(path:string):boolean {return this.path===localLocation(path).path}
	setIsThumbnail(value:boolean):void {this.isThumbnail=value}
	getThumbState(size:ThumbnailSize):ThumbnailState {return this.thumbnailEntries.get(size)?.state??'unknown'}
	async getThumbnailPath(size:ThumbnailSize, lookup:(uri:string,size:ThumbnailSize)=>Promise<string|null>):Promise<string|null>{
		if(this.getThumbState(size)==='none')return null;
		if(this.isThumbnail)return this.path;
		let entry=this.thumbnailEntries.get(size);
		if(!entry){entry={state:'unknown'};this.thumbnailEntries.set(size,entry)}
		if(entry.path!==undefined)return entry.path;
		const uri=this.uri,path=await lookup(uri,size);
		if(this.uri!==uri||this.thumbnailEntries.get(size)!==entry)return null;
		if(path!==null)entry.path=path;
		return path;
	}
	getCustomIcon(): string | null { return this.customIconName; }
	getMetadataSetting(name:string):string|null {return this.info?.metadata?.[name]??null}
	async setMetadataSetting(name:string,value:string,writer:FileMetadataWriter):Promise<void> {
		if(!this.info)return;
		await writer.set(this.uri,name,value);
		this.info.metadata={...this.info.metadata,[name]:value};
	}
	async clearMetadataSetting(name:string,writer:FileMetadataWriter):Promise<void> {
		if(!this.info)return;
		await writer.set(this.uri,name,null);
		if(this.info.metadata){const next={...this.info.metadata};delete next[name];this.info.metadata=next}
	}
	async clearDirectorySpecificSettings(writer:FileMetadataWriter):Promise<void> {
		if(!this.info)return;
		for(const key of directorySettings)await this.clearMetadataSetting(key,writer);
		this.changed();
	}
	hasDirectorySpecificSettings():boolean {
		return this.info!==null&&directorySettings.some(key=>Object.hasOwn(this.info?.metadata??{},key));
	}
	// thunar_file_update_thumbnail/thumbnailing_finished/request/reset.
	// The thumbnailer owns lookup and request IDs; no generated bitmap is
	// fabricated when the real thumbnail service is absent.
	async updateThumbnail(state:ThumbnailState,size:ThumbnailSize,lookup:(uri:string,size:ThumbnailSize)=>Promise<string|null>):Promise<void>{
		if(this.getThumbState(size)===state)return;
		let entry=this.thumbnailEntries.get(size);
		if(!entry){entry={state};this.thumbnailEntries.set(size,entry)}else entry.state=state;
		if(state==='none'){delete entry.path;return}
		if(state==='ready'){
			const path=await this.getThumbnailPath(size,lookup);
			if(this.thumbnailEntries.get(size)!==entry)return;
			if(path===null){entry.state='unknown';return}
		}
		this.emit('thumbnail-updated',size);
	}
	thumbnailingFinished(request:number):void {
		for(const entry of this.thumbnailEntries.values())if(entry.request===request){delete entry.request;break}
	}
	requestThumbnail(size:ThumbnailSize,queue:(file:ThunarFile,size:ThumbnailSize)=>number):void {
		if(this.getThumbState(size)!=='unknown'||this.thumbnailEntries.get(size)?.request)return;
		const entry:ThumbnailEntry={state:'loading'};
		this.thumbnailEntries.set(size,entry);
		try{entry.request=queue(this,size)}catch(error){entry.state='unknown';throw error}
	}
	resetThumbnail(size:ThumbnailSize):void {
		if(this.thumbnailEntries.get(size)?.request)return;
		this.thumbnailEntries.delete(size);
	}
	get directory(): boolean { return this.isDirectory(); }
	get mounted(): boolean { return this.isMounted(); }
	get displayName(): string { return this.getDisplayName(); }

	updateInfo(info: ThunarFileInfo | null, notMounted = false, emitChanged = true): void {
		this.infoClear();
		for(const size of this.thumbnailEntries.keys())this.resetThumbnail(size);
		this.info = info === null ? null : {...info};
		this.infoReload();
		if (notMounted) this.mountedFlag = false;
		if (emitChanged) this.changed();
	}
	signalDestroy(): void { this.emit('destroy'); }
	// thunar_file_changed: immediate first event, trailing event if requested
	// during the upstream 100ms window.
	changed(): void {
		if (this.changedTimer !== undefined) { this.changeRequested = true; return; }
		this.emit('changed');
		this.changedTimer = setTimeout(() => {
			if (this.changeRequested) this.emit('changed');
			this.changeRequested = false;
			this.changedTimer = undefined;
		}, 100);
	}
	override dispose(): void {
		clearTimeout(this.changedTimer);
		this.changedTimer = undefined;
		super.dispose();
	}
}
interface Watch { count: number; stop?: () => void; active: boolean; pending: boolean; again: boolean }

export class ThunarFileCache {
	private readonly cache = new Map<string, WeakRef<ThunarFile>>();
	private readonly pending = new Map<string, Promise<ThunarFile>>();
	private readonly retained = new Map<ThunarFile,number>();
	private readonly watches = new Map<ThunarFile, Watch>();
	private readonly finalizers = new FinalizationRegistry<string>(key => {
		if (!this.cache.get(key)?.deref()) this.cache.delete(key);
	});
	private readonly fs: ThunarFileSystem;
	constructor(fs: ThunarFileSystem) { this.fs = fs; }

	// thunar_file_load. stat follows the final link, lstat retains its target.
	// A broken link is itself a valid file in GIO.
	private async load(location: FileLocation): Promise<ThunarFileInfo> {
		if (location.path === null) {
			if (!this.fs.queryUri) throw new GioError('NOT_SUPPORTED', 'Operation not supported');
			return this.fs.queryUri(location.uri);
		}
		const path = location.path;
		try {
			if (!this.fs.lstat) return await this.fs.stat(path);
			const own = await this.fs.lstat(path);
			if (!(own.symlink || own.kind === 'symbolic-link' || (own.mode !== undefined && (own.mode & 0o170000) === 0o120000))) return own;
			const symlinkTarget = own.symlinkTarget ?? await this.fs.readlink?.(path);
			try {
				const followed = await this.fs.stat(path);
				return {...followed, symlink:true, symlinkTarget, hidden:own.hidden, backup:own.backup, displayName:own.displayName};
			} catch (error) {
				if (!['ENOENT','ENOTDIR','ELOOP'].includes(errnoOf(error) ?? '')) throw error;
				return {...own, directory:false, kind:'symbolic-link', symlink:true, symlinkTarget, mimeType:'inode/symlink'};
			}
		} catch (error) { throw queryError(error, path); }
	}
	async get(location: FileLocation): Promise<ThunarFile> {
		const cached = this.cacheLookup(location);
		if (cached) return cached;
		const pending = this.pending.get(location.uri);
		if (pending) return pending;
		const task = this.load(location).then(info => this.getWithInfo(location, info)).catch(error => {
			if (error instanceof GioError && error.code === 'NOT_MOUNTED') return new ThunarFile(location, null, true);
			throw error;
		});
		this.pending.set(location.uri, task);
		try { return await task; }
		finally { this.pending.delete(location.uri); }
	}

	getWithInfo(location: FileLocation, info: ThunarFileInfo, notMounted = false): ThunarFile {
		const cached = this.cacheLookup(location);
		if (cached) return cached;
		const file = new ThunarFile(location, info, notMounted);
		this.cache.set(location.uri, new WeakRef(file));
		this.finalizers.register(file, location.uri);
		return file;
	}

	getForUri(input: string, cwd?: string): Promise<ThunarFile> { return this.get(fileLocation(input, cwd)); }
	getAsync(location: FileLocation): Promise<ThunarFile> { return this.get(location); }
	async getParent(file: ThunarFile): Promise<ThunarFile> {
		const parent = file.getParentLocation();
		if (parent === null) throw new GioError('NOENT', 'The root folder has no parent', 'g-file-error-quark');
		return this.get(parent);
	}
	async exists(file: ThunarFile): Promise<boolean> {
		try { await this.load({path:file.path,uri:file.uri}); return true; } catch { return false; }
	}

	replaceFile(file: ThunarFile, location: FileLocation): void {
		if (this.cache.get(file.uri)?.deref() === file) this.cache.delete(file.uri);
		file.replaceFile(location);
		this.cache.set(file.uri, new WeakRef(file));
		this.finalizers.register(file, file.uri);
		const watch = this.watches.get(file);
		if (watch) {
			const count = watch.count;
			this.stopWatch(file, watch);
			this.watch(file);
			this.watches.get(file)!.count = count;
		}
	}

	// thunar_g_file_resolve_symlink_internal. Query fresh GIO attributes; never
	// infer link targets from names or a stale object in the file cache.
	async resolveSymlink(location: FileLocation, seen = new Set<string>()): Promise<FileLocation | null> {
		if (seen.has(location.uri)) return null;
		seen.add(location.uri);
		let info: ThunarFileInfo;
		try { info = await this.load(location); } catch { return null; }
		if (!(info.symlink || info.kind === 'symbolic-link')) return location;
		const target = info.symlinkTarget;
		if (target === undefined || target.length === 0) return null;
		if (target.startsWith('/')) return this.resolveSymlink(localLocation(target), seen);
		const parent = parentLocation(location);
		if (parent === null) return null;
		const resolved = await this.resolveSymlink(parent, seen);
		if (resolved?.path === null || !resolved) return null;
		return this.resolveSymlink(localLocation(target, resolved.path), seen);
	}
	// thunar_file_rename: GIO set_display_name must never overwrite a destination.
	// Do not emulate this with a racy stat + replacing rename.
	async rename(file: ThunarFile, name: string, calledFromJob = false,
		updateSpecialDir?: (oldPath: string, newPath: string) => Promise<void>): Promise<void> {
		const parent = file.getParentLocation();
		if (!file.path || !parent?.path || !this.fs.renameNoReplace)
			throw new GioError('NOT_SUPPORTED', 'Operation not supported');
		if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0'))
			throw new GioError('INVALID_FILENAME', 'Invalid filename');
		const oldPath = file.path, destination = localLocation(parent.path + '/' + name);
		if (destination.path === oldPath) return;
		try { await this.fs.renameNoReplace(oldPath, destination.path); }
		catch (error) {
			const code = errnoOf(error);
			if (code === 'EEXIST') throw new GioError('EXISTS', 'Error renaming file: File exists');
			const known = code === undefined ? undefined : errnoInfo[code];
			if (known) throw new GioError(known[0], 'Error renaming file: ' + known[1]);
			throw error;
		}
		await updateSpecialDir?.(oldPath, destination.path).catch(() => {});
		this.replaceFile(file, destination);
		try { file.updateInfo(await this.load(destination), false, false); }
		catch { /* GIO rename succeeded; upstream ignores the reload error. */ }
		if (!calledFromJob) file.changed();
	}

	// thunar_file_accepts_drop. Source lookups stay cached for remote files;
	// drag motion must not initiate blocking remote IO.
	async acceptsDrop(file: ThunarFile, sources: readonly FileLocation[], offered: number,
		suggested: number, canExecute: () => Promise<boolean>): Promise<DropDecision> {
		const {Copy,Move,Link,Ask,Private}=DragAction;
		const reject={actions:0,suggested:0};
		if (!sources.length) return reject;
		let actions=offered;
		if (actions & Ask) suggested=Ask;
		if (file.isDirectory() && file.isWritable()) {
			actions &= Copy|Move|Link|Ask;
			if (file.isTrash()) actions &= ~(Copy|Link);
			for (const source of sources) {
				if (source.uri===file.uri || (source.uri.startsWith('trash:')&&file.isTrashed())) return reject;
			}
			if ((actions&Copy) && (actions&Move) && suggested===Copy) {
				suggested=Move;
				for (const source of sources) {
					if (source.uri.startsWith('trash:')) break;
					let origin=this.cacheLookup(source);
					if (!origin&&source.path===null) {suggested=Copy;break}
					origin??=await this.get(source).catch(()=>null);
					if (!origin) {suggested=Copy;break}
					const parent=await this.getParent(origin).catch(()=>null);
					const targetInfo=file.getInfo(),sourceInfo=origin.getInfo();
					// Missing IDs from an incomplete guest adapter are not evidence
					// that two paths share a filesystem.
					if (!parent?.isWritable() || !targetInfo?.filesystemId ||
						targetInfo.filesystemId!==sourceInfo?.filesystemId) {suggested=Copy;break}
				}
			}
		} else if (await canExecute()) actions &= Copy|Move|Link|Private;
		else return reject;
		if (!actions) return reject;
		if (!(suggested&actions)) suggested=[Ask,Copy,Link,Move,Private].find(action=>action&actions)??0;
		return {actions,suggested};
	}

	// thunar_file_can_execute. Actual spawning remains in thunar_file_execute;
	// no executable is inferred from extension alone or run during a test.
	async canExecute(file: ThunarFile, policy: ExecutePolicy): Promise<{canExecute:boolean;ask:boolean}> {
		const deny={canExecute:false,ask:false};
		let target=file;
		if (file.isSymlink()) {
			const location=await this.resolveSymlink({path:file.path,uri:file.uri});
			if (!location) return deny;
			if (location.uri!==file.uri) {
				const resolved=await this.get(location).catch(()=>null);
				if (!resolved) return deny;
				target=resolved;
			}
		}
		const info=target.getInfo();
		if (!info) return deny;
		if (!target.isDesktopFile()) {
			if (!target.hasExecuteBit()) return deny;
			const type=await policy.contentType(target);
			if (!type || !policy.contentTypeCanExecute(type)) return deny;
			if (['text/plain','application/json','application/xml'].some(other=>policy.contentTypeEquals(type,other))) return deny;
			if (policy.contentTypeIsA(type,'text/plain')) {
				const inSystemBin=target.path!==null&&['/bin/','/usr/bin/','/sbin/','/usr/sbin/','/usr/local/bin/','/usr/local/sbin/'].some(dir=>target.path!.startsWith(dir));
				if (inSystemBin) return {canExecute:true,ask:false};
				if (policy.shellScripts==='never') return deny;
				return {canExecute:true,ask:policy.shellScripts==='ask'};
			}
			return {canExecute:true,ask:false};
		}
		if (target.path!==null && policy.systemDataDirs.some(dir=>target.path!.startsWith(dir)))
			return {canExecute:true,ask:false};
		if (!target.hasExecuteBit() || (policy.metadataSupported&&info.trusted!==true)) return deny;
		return {canExecute:true,ask:false};
	}

	// thunar_file_monitor. Child events belong to thunar-folder.c, not here.
	private async monitor(file: ThunarFile, event: FileMonitorEvent): Promise<void> {
		if (file.path !== event.path && file.uri !== event.path) return;
		switch (event.type) {
			case 'deleted': this.signalDestroy(file); return;
			case 'created':
			case 'attribute-changed':
			case 'pre-unmount': await this.reload(file); break;
		}
		file.changed();
	}
	watch(file: ThunarFile): void {
		const old = this.watches.get(file);
		if (old) { old.count++; return; }
		const watch: Watch = {count:1,active:true,pending:false,again:false};
		this.watches.set(file, watch);
		if (file.path === null || this.watches.size > 10000) return;
		if (this.fs.watchFile) {
			const path = file.path;
			watch.stop = this.fs.watchFile(path, event => {
				// the guest monitor polls stat: one 'changed' stands for the
				// CHANGED and ATTRIBUTE_CHANGED pair a local GFileMonitor sends
				if (watch.active) void this.monitor(file,{path,type:event==='changed'?'attribute-changed':event}).catch(() => {});
			});
		} else if (this.fs.watch) {
			// Coarse vgtk fallback cannot distinguish child events or move events.
			// Requery the monitored file and suppress unchanged metadata.
			watch.stop = this.fs.watch(file.path, () => { void this.poll(file, watch); });
		}
	}
	private async poll(file: ThunarFile, watch: Watch): Promise<void> {
		if (!watch.active) return;
		if (watch.pending) { watch.again = true; return; }
		watch.pending = true;
		try {
			do {
				watch.again = false;
				const info = await this.load({path:file.path,uri:file.uri});
				if (!watch.active) break;
				if (JSON.stringify(info) !== JSON.stringify(file.getInfo())) file.updateInfo(info);
			} while (watch.active && watch.again);
		} catch { if (watch.active) this.signalDestroy(file); }
		finally { watch.pending = false; }
	}
	private stopWatch(file: ThunarFile, watch: Watch): void {
		watch.active = false; watch.stop?.(); this.watches.delete(file);
	}
	unwatch(file: ThunarFile): void {
		const watch = this.watches.get(file);
		if (!watch) throw Error('Thunar file is not watched');
		if (--watch.count === 0) this.stopWatch(file, watch);
	}
	async reload(file: ThunarFile): Promise<void> {
		try { file.updateInfo(await this.load({path:file.path,uri:file.uri})); }
		catch (error) {
			if (error instanceof GioError && error.code === 'NOT_MOUNTED') { file.updateInfo(null,true); return; }
			this.signalDestroy(file); throw error;
		}
	}
	reloadIdle(file: ThunarFile): void { queueMicrotask(() => { void this.reload(file).catch(() => {}); }); }
	signalDestroy(file: ThunarFile): void {
		const watch = this.watches.get(file);
		if (watch) this.stopWatch(file,watch);
		if (this.cache.get(file.uri)?.deref() === file) this.cache.delete(file.uri);
		file.signalDestroy();
	}
	cacheLookup(location: FileLocation): ThunarFile | null { return this.cache.get(location.uri)?.deref() ?? null; }
	// Native GWeakRef stops returning a file at the last g_object_unref.
	// JS WeakRef collection is nondeterministic; track the model owners for
	// callers (notably history menus) that require the native live-ref test.
	retain(file:ThunarFile):()=>void {
		this.retained.set(file,(this.retained.get(file)??0)+1);
		let released=false;
		return ()=>{
			if(released)return;released=true;
			const count=this.retained.get(file)??0;
			if(count<=1)this.retained.delete(file);else this.retained.set(file,count-1);
		};
	}
	cacheLookupRetained(location:FileLocation):ThunarFile|null {
		const file=this.cacheLookup(location);
		return file&&this.retained.has(file)?file:null;
	}

	cachedDisplayName(location: FileLocation): string {
		const cached=this.cacheLookup(location);
		if(cached)return cached.getDisplayName();
		if(location.path==='/')return 'File System';
		if(location.uri==='trash:///')return 'Trash';
		if(location.path!==null)return location.path.split('/').pop()||'?';
		const part=location.uri.replace(/\/+$/,'').split('/').pop();
		if(!part||part.includes(':'))return '?';
		try{return decodeURIComponent(part)}catch{return part}
	}
	dispose(): void {
		for (const [file,watch] of this.watches) this.stopWatch(file,watch);
		this.cache.clear();
		this.retained.clear();
	}
}

// thunar_collate_key_for_filename + thunar_file_compare_by_name: GLib C.UTF-8
// filename key markers and numeric ordering; Unicode 16 pinned to GLib 2.86.
// Non-C locales still require a guest strxfrm provider.
function filenameKeyParts(value:string,smartSort:boolean):{key:string;zeros:number[]}{
	if(!smartSort)return {key:value,zeros:[]};
	let key='';
	const zeros:number[]=[];
	const marker='\x01\x01\x01';
	for(const match of value.matchAll(/\d+|\.|[^.0-9]+/g)){
		const part=match[0];
		if(part==='.') {key+=marker+'\x01';continue}
		if(/^[0-9]/.test(part)){
			let count=0;
			while(part[count]==='0')count++;
			if(count===part.length&&match.index!+part.length<value.length)count--;
			const digits=part.slice(count);
			key+=marker+'\x02'+':'.repeat(Math.max(0,digits.length-1))+digits;
			if(count)zeros.push(count&255);
		}else key+=normalizeUnicode(part,'NFKC');
	}
	return {key,zeros};
}
// Human-readable representation used by existing tests. For actual comparison
// the trailing zero-count bytes are raw bytes, not UTF-8-encoded characters.
export function collateKeyForFilename(value:string,smartSort:boolean):string{
	const {key,zeros}=filenameKeyParts(value,smartSort);
	return key+String.fromCharCode(...zeros);
}
export function collateKeyBytes(value:string,smartSort:boolean):Uint8Array{
	const {key,zeros}=filenameKeyParts(value,smartSort);
	const prefix=new TextEncoder().encode(key);
	const nul=zeros.indexOf(0),tail=nul<0?zeros:zeros.slice(0,nul);
	const bytes=new Uint8Array(prefix.length+tail.length);bytes.set(prefix);bytes.set(tail,prefix.length);
	return bytes;
}
function compareBytes(left:Uint8Array,right:Uint8Array):number{
	for(let i=0;i<Math.min(left.length,right.length);i++)if(left[i]!==right[i])return left[i]<right[i]?-1:1;
	return Math.sign(left.length-right.length);
}
export function compareUtf8(a:string,b:string):number{
	const encoder=new TextEncoder();return compareBytes(encoder.encode(a),encoder.encode(b));
}
export function compareByName(a: ThunarFile, b: ThunarFile, caseSensitive: boolean, smartSort: boolean): number {
	let result = 0;
	if (!caseSensitive) result = compareBytes(collateKeyBytes(casefoldUnicode(a.displayName),smartSort),collateKeyBytes(casefoldUnicode(b.displayName),smartSort));
	if (result === 0) result = compareBytes(collateKeyBytes(a.displayName,smartSort),collateKeyBytes(b.displayName,smartSort));
	if (result === 0) {
		const left = a.getOriginalPath(), right = b.getOriginalPath();
		result = left === right ? 0 : left === null ? -1 : right === null ? 1 : compareUtf8(left,right);
	}
	return result;
}
