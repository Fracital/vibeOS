// GIO subset for the xfdesktop 37729c47 file icon code, worker side.
// SPDX-License-Identifier: GPL-2.0-or-later
// Upstream reads GFile, GFileInfo, GIcon and GFileMonitor from GIO. The
// port gets the same facts from PlatformServices: a GFile is a guest path
// or a URI string, a GFileInfo is built from FileSystem.stat, a GIcon is a
// description the model turns into an image URL with IconLookup, and a
// GFileMonitor is FileSystem.watch plus a directory diff that recovers the
// per-file events GIO's inotify backend reports.
import type { FileInfo, PlatformServices } from '../../../vgtk/platform/index.ts';
import { GObject } from '../../../vgtk/object.ts';
import { ContentTypeHierarchy, fileUri, localFilePath } from '../file-utils.ts';

/** A GFile: an absolute guest path, or a URI GIO has no local path for. */
export type GFile = string;

export const TRASH_URI = 'trash:///';

// g_file_get_path
export function gFileGetPath(file: GFile): string | null {
	if (file.startsWith('/')) return file;
	return localFilePath(file) ?? null;
}

// g_file_get_uri
export function gFileGetUri(file: GFile): string {
	return fileUri(file);
}

// g_file_get_basename
export function gFileGetBasename(file: GFile): string {
	const path = gFileGetPath(file);
	if (path === null) return file.replace(/\/+$/, '').split('/').at(-1) || '/';
	if (path === '/') return '/';
	return path.replace(/\/+$/, '').split('/').at(-1) ?? path;
}

// g_file_get_parent
export function gFileGetParent(file: GFile): GFile | null {
	const path = gFileGetPath(file);
	if (path === null) {
		const match = /^([a-z][a-z0-9+.-]*:\/\/\/)(.+)$/i.exec(file);
		if (!match) return null;
		const rest = match[2].replace(/\/+$/, '');
		const slash = rest.lastIndexOf('/');
		return slash < 0 ? match[1] : match[1] + rest.slice(0, slash);
	}
	const trimmed = path.replace(/\/+$/, '');
	if (!trimmed) return null;
	return trimmed.slice(0, trimmed.lastIndexOf('/')) || '/';
}

// g_file_get_child
export function gFileGetChild(file: GFile, name: string): GFile {
	return file.endsWith('/') ? file + name : file + '/' + name;
}

// g_file_equal
export function gFileEqual(a: GFile, b: GFile): boolean {
	return gFileGetUri(a) === gFileGetUri(b);
}

// g_file_has_uri_scheme
export function gFileHasUriScheme(file: GFile, scheme: string): boolean {
	return gFileGetUri(file).toLowerCase().startsWith(scheme.toLowerCase() + ':');
}

/** GError. */
export interface GError {
	domain: string;
	code: number;
	message: string;
}

export const G_IO_ERROR = 'g-io-error-quark';
export const G_IO_ERROR_NOT_FOUND = 1;
export const G_IO_ERROR_NOT_SUPPORTED = 15;
export const G_IO_ERROR_CANCELLED = 19;

/** A thrown GError, with the platform error's errno code kept. */
export class GIOError extends Error implements GError {
	constructor(readonly domain: string, readonly code: number, message: string, readonly errno?: string) {
		super(message);
	}
}

// g_error_matches
export function gErrorMatches(error: unknown, domain: string, code: number): boolean {
	return error instanceof GIOError && error.domain === domain && error.code === code;
}

const errnoText: Record<string, string> = {
	ENOENT: 'No such file or directory', ENOTDIR: 'Not a directory', EACCES: 'Permission denied',
	EPERM: 'Operation not permitted', EEXIST: 'File exists', EROFS: 'Read-only file system',
	ENOSPC: 'No space left on device', EISDIR: 'Is a directory', ELOOP: 'Too many levels of symbolic links',
	ENAMETOOLONG: 'File name too long', EIO: 'Input/output error',
};

/** g_strerror for the errno the guest reported, else the platform text. */
export function gStrerror(error: unknown): string {
	const code = (error as { code?: unknown })?.code;
	if (typeof code === 'string' && errnoText[code]) return errnoText[code];
	return error instanceof Error ? error.message : String(error);
}

function toGIOError(error: unknown): GIOError {
	if (error instanceof GIOError) return error;
	const code = (error as { code?: unknown })?.code;
	const gioCode = (error as { gioCode?: unknown })?.gioCode;
	const value = typeof gioCode === 'number' ? gioCode : code === 'ENOENT' ? G_IO_ERROR_NOT_FOUND : 0;
	return new GIOError(G_IO_ERROR, value, gStrerror(error), typeof code === 'string' ? code : undefined);
}

/** GCancellable. */
export class GCancellable {
	private cancelled = false;
	// g_cancellable_cancel
	cancel(): void {
		this.cancelled = true;
	}
	// g_cancellable_is_cancelled
	isCancelled(): boolean {
		return this.cancelled;
	}
	// g_cancellable_set_error_if_cancelled
	throwIfCancelled(): void {
		if (this.cancelled) throw new GIOError(G_IO_ERROR, G_IO_ERROR_CANCELLED, 'Operation was cancelled');
	}
}

/** GIcon. 'url' is a leased image the platform already resolved (a thumbnail). */
export type GIcon =
	| { kind: 'themed'; names: string[] }
	| { kind: 'file'; path: string }
	| { kind: 'url'; url: string; path: string }
	| { kind: 'emblemed'; icon: GIcon; emblems: GIcon[] };

// g_themed_icon_new
export function gThemedIconNew(name: string): GIcon {
	return { kind: 'themed', names: [name] };
}

// g_themed_icon_new_with_default_fallbacks: each shorter dash prefix.
export function gThemedIconNewWithDefaultFallbacks(name: string): GIcon {
	const names = [name];
	for (let i = name.lastIndexOf('-'); i > 0; i = name.lastIndexOf('-', i - 1)) names.push(name.slice(0, i));
	return { kind: 'themed', names };
}

// g_file_icon_new
export function gFileIconNew(path: string): GIcon {
	return { kind: 'file', path };
}

// g_emblemed_icon_new(icon, NULL); an emblemed base stays the base.
export function gEmblemedIconNew(icon: GIcon): GIcon & { kind: 'emblemed' } {
	return { kind: 'emblemed', icon, emblems: [] };
}

// g_emblemed_icon_add_emblem
export function gEmblemedIconAddEmblem(icon: GIcon & { kind: 'emblemed' }, emblem: GIcon): void {
	icon.emblems.push(emblem);
}

// g_icon_equal, by value.
export function gIconEqual(a: GIcon | null, b: GIcon | null): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** An image URL the view can draw; release returns its lease. */
export interface XfdesktopImage {
	url: string;
	/** The themed name or file path that produced the image. */
	source: string;
	release?: () => void;
}

/**
 * What GtkIconTheme does when the renderer loads a GIcon: the first themed
 * name the theme has, or the file. Emblems need pixbuf compositing, which
 * the shared renderer does not have yet, so only the base icon is drawn.
 */
export async function resolveGicon(services: Pick<PlatformServices, 'icons' | 'fs'>, gicon: GIcon | null, size: number, scale: number): Promise<XfdesktopImage | undefined> {
	if (gicon === null) return undefined;
	switch (gicon.kind) {
		case 'emblemed':
			return resolveGicon(services, gicon.icon, size, scale);
		case 'url':
			return { url: gicon.url, source: gicon.path };
		case 'file': {
			const opened = await services.fs.openUrl(gicon.path);
			return { url: opened.url, source: gicon.path, release: () => services.fs.releaseUrl(opened.releaseId) };
		}
		case 'themed':
			for (const name of gicon.names) {
				const found = await services.icons.lookup(name, size, scale);
				if (found) return { url: found.url, source: name };
			}
			return undefined;
	}
}

export type GFileType = 'unknown' | 'regular' | 'directory' | 'symbolic-link' | 'special' | 'shortcut' | 'mountable';

/**
 * The XFDESKTOP_FILE_INFO_NAMESPACE attributes the icon code reads.
 * description is g_content_type_get_description of contentType, which
 * reads shared-mime-info synchronously in GLib and is looked up with the
 * query here.
 */
export interface GFileInfo {
	name: string;
	displayName: string;
	fileType: GFileType;
	isHidden: boolean;
	isBackup: boolean;
	isSymlink: boolean;
	contentType: string | undefined;
	description: string;
	size: number;
	/** time::modified in seconds; 0 when the guest has none. */
	mtime: number;
	icon: GIcon | null;
	canRead: boolean;
	canWrite: boolean;
	canExecute: boolean;
	canDelete: boolean;
	/** metadata::emblems (gvfs metadata, absent without gvfsd-metadata). */
	emblems: string[] | null;
	/** The guest stat this was built from. */
	raw: FileInfo;
}

/** The guest's XDG data directories, XFCE_RESOURCE_DATA order. */
export function xdgDataDirs(env: Readonly<Record<string, string | undefined>>): string[] {
	const home = env.XDG_DATA_HOME || (env.HOME ? env.HOME + '/.local/share' : '');
	return [home, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean);
}

export async function loadMimeHierarchy(
	readFile: (path: string) => Promise<Uint8Array>, dataDirs: readonly string[],
): Promise<ContentTypeHierarchy> {
	const files = await Promise.all(dataDirs.map(async dir => {
		try { return new TextDecoder().decode(await readFile(dir + '/mime/aliases')); }
		catch { return ''; }
	}));
	return new ContentTypeHierarchy(files.reverse().join('\n'));
}

// g_content_type_get_description: the C-locale comment from the guest
// shared-mime-info database, else "<type> type".
export async function contentTypeGetDescription(
	type: string | undefined, readFile: (path: string) => Promise<Uint8Array>, dataDirs: readonly string[],
	hierarchy?: ContentTypeHierarchy,
): Promise<string> {
	const mime = (hierarchy ?? await loadMimeHierarchy(readFile, dataDirs)).canonical(type || 'application/octet-stream');
	if (/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/.test(mime)) {
		for (const dir of dataDirs) {
			try {
				const xml = new TextDecoder().decode(await readFile(dir + '/mime/' + mime + '.xml'));
				const comment = /<comment>([^<]*)<\/comment>/.exec(xml)?.[1];
				if (comment !== undefined) return comment.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|apos|quot);/g, (entity, name: string) => {
					if (name[0] === '#') {
						const value = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
						return value <= 0x10ffff ? String.fromCodePoint(value) : entity;
					}
					return ({ amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' } as Record<string, string>)[name];
				});
			} catch { /* GIO falls back when the MIME description is not installed. */ }
		}
	}
	return mime + ' type';
}

function fileTypeOf(info: FileInfo): GFileType {
	if (info.kind !== undefined) return info.kind;
	return info.directory ? 'directory' : 'regular';
}

// standard::icon from g_content_type_get_icon. The names and the final
// "document" fallback keep the precedence the port resolved before.
function contentTypeIcon(fileType: GFileType, contentType: string | undefined): GIcon {
	if (fileType === 'directory') return { kind: 'themed', names: ['folder', 'folder', 'document'] };
	const names = [contentType?.replace('/', '-') ?? 'text-x-generic', (contentType?.split('/')[0] ?? 'text') + '-x-generic', 'document'];
	return { kind: 'themed', names };
}

/** Builds the GFileInfo GIO would return for a local path's stat. */
export async function fileInfoFromStat(
	path: string, info: FileInfo, readFile: (path: string) => Promise<Uint8Array>, dataDirs: readonly string[],
	hierarchy: ContentTypeHierarchy,
): Promise<GFileInfo> {
	const name = gFileGetBasename(path);
	const fileType = fileTypeOf(info);
	const contentType = info.mimeType === undefined ? (fileType === 'directory' ? 'inode/directory' : undefined) : hierarchy.canonical(info.mimeType);
	const description = await contentTypeGetDescription(contentType, readFile, dataDirs, hierarchy);
	return {
		name,
		displayName: name,
		fileType,
		isHidden: info.hidden ?? name.startsWith('.'),
		// GLocalFile marks names ending in '~' as backups.
		isBackup: name.endsWith('~'),
		isSymlink: info.symlink === true,
		contentType,
		description,
		size: info.size,
		mtime: info.mtime === null ? 0 : Math.trunc(info.mtime / 1000),
		icon: contentTypeIcon(fileType, contentType),
		// access::can-* from the mode bits; the guest stat has no access(2).
		canRead: info.mode === undefined || (info.mode & 0o444) !== 0,
		canWrite: info.readonly !== true,
		canExecute: info.executable === true,
		canDelete: true,
		emblems: null,
		raw: info,
	};
}

/** Where file icon code reaches GIO. */
export interface GioContext {
	readonly services: PlatformServices;
	readonly home: string;
	/** Records async work so callers can wait for the model to settle. */
	track?(work: Promise<unknown>): void;
}

const hierarchies = new WeakMap<object, Promise<ContentTypeHierarchy>>();

function env(context: GioContext): Readonly<Record<string, string | undefined>> {
	return context.services.env ?? {};
}

export function contextDataDirs(context: GioContext): string[] {
	const vars = env(context);
	return xdgDataDirs({ ...vars, HOME: vars.HOME ?? context.home });
}

function readFile(context: GioContext): (path: string) => Promise<Uint8Array> {
	return path => context.services.fs.readFile(path);
}

/** The guest MIME aliases, loaded once per context. */
export function contextMimeHierarchy(context: GioContext): Promise<ContentTypeHierarchy> {
	let pending = hierarchies.get(context);
	if (!pending) {
		pending = loadMimeHierarchy(readFile(context), contextDataDirs(context));
		hierarchies.set(context, pending);
	}
	return pending;
}

/** Drops the cached MIME aliases, so the next query reads them again. */
export function contextMimeReset(context: GioContext): void {
	hierarchies.delete(context);
}

// The trash:/// backend. GIO has none without gvfsd-trash; this reads the
// freedesktop trash directory that gvfsd-trash serves and that GLib's
// local g_file_trash writes.
export function trashDirectory(context: GioContext): string {
	const vars = env(context);
	return (vars.XDG_DATA_HOME || (vars.HOME ?? context.home) + '/.local/share') + '/Trash';
}

function backingPath(context: GioContext, file: GFile): string | null {
	if (file === TRASH_URI) return trashDirectory(context) + '/files';
	if (file.startsWith(TRASH_URI)) return trashDirectory(context) + '/files/' + file.slice(TRASH_URI.length);
	return gFileGetPath(file);
}

// g_file_query_info (XFDESKTOP_FILE_INFO_NAMESPACE, G_FILE_QUERY_INFO_NONE)
export async function gFileQueryInfo(context: GioContext, file: GFile, cancellable?: GCancellable | null): Promise<GFileInfo> {
	cancellable?.throwIfCancelled();
	if (file === TRASH_URI) {
		const info: FileInfo = { size: 0, mtime: null, directory: true, mimeType: 'inode/directory', kind: 'directory' };
		cancellable?.throwIfCancelled();
		return {
			name: '/', displayName: 'Trash', fileType: 'directory', isHidden: false, isBackup: false, isSymlink: false,
			contentType: 'inode/directory', description: 'Folder', size: 0, mtime: 0,
			icon: gThemedIconNew('user-trash'), canRead: true, canWrite: true, canExecute: true, canDelete: false,
			emblems: null, raw: info,
		};
	}
	const path = backingPath(context, file);
	if (path === null) throw new GIOError(G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
	let stat: FileInfo;
	try {
		stat = await context.services.fs.stat(path);
	} catch (error) {
		throw toGIOError(error);
	}
	cancellable?.throwIfCancelled();
	const hierarchy = await contextMimeHierarchy(context);
	const info = await fileInfoFromStat(path, stat, readFile(context), contextDataDirs(context), hierarchy);
	cancellable?.throwIfCancelled();
	return info;
}

/** The filesystem::* attributes, as the guest statfs reports them. */
export interface IconFilesystemInfo {
	type: string;
	filesystemId: string;
	totalBytes: number | null;
	freeBytes: number | null;
	availableBytes: number | null;
	usedBytes?: number;
	maxNameLength?: number;
	capacityScope?: 'origin' | 'mount' | 'shared-kernel';
}

// g_file_query_filesystem_info (XFDESKTOP_FILESYSTEM_INFO_NAMESPACE)
export async function gFileQueryFilesystemInfo(context: GioContext, file: GFile, cancellable?: GCancellable | null): Promise<IconFilesystemInfo> {
	cancellable?.throwIfCancelled();
	const path = backingPath(context, file);
	const statfs = context.services.fs.statfs;
	if (path === null || !statfs) throw new GIOError(G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
	try {
		const info = await statfs.call(context.services.fs, path);
		cancellable?.throwIfCancelled();
		return info;
	} catch (error) {
		if (file === TRASH_URI) {
			try {
				const homeInfo = await statfs.call(context.services.fs, context.home);
				cancellable?.throwIfCancelled();
				return { ...homeInfo, type: 'trash', filesystemId: 'gvfs:trash' };
			} catch {
				cancellable?.throwIfCancelled();
				return {
					type: 'trash',
					filesystemId: 'gvfs:trash',
					totalBytes: null,
					freeBytes: null,
					availableBytes: null,
					maxNameLength: 255,
					capacityScope: 'mount',
				};
			}
		}
		throw toGIOError(error);
	}
}

// g_file_enumerate_children: the child names, in guest readdir order.
export async function gFileEnumerateChildren(context: GioContext, file: GFile, cancellable?: GCancellable | null): Promise<string[]> {
	cancellable?.throwIfCancelled();
	const path = backingPath(context, file);
	if (path === null) throw new GIOError(G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
	let names: string[];
	try {
		names = await context.services.fs.readDir(path);
	} catch (error) {
		// An empty trash has no files directory yet.
		if (file === TRASH_URI && (error as { code?: unknown })?.code === 'ENOENT') return [];
		throw toGIOError(error);
	}
	cancellable?.throwIfCancelled();
	return names.filter(name => name && name !== '.' && name !== '..' && !name.includes('/'));
}

// g_file_make_directory_with_parents
export async function gFileMakeDirectoryWithParents(context: GioContext, file: GFile): Promise<void> {
	const path = gFileGetPath(file);
	if (path === null) throw new GIOError(G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
	try {
		await context.services.fs.mkdir(path, true);
	} catch (error) {
		const gerror = toGIOError(error);
		throw new GIOError(gerror.domain, gerror.code, 'Error creating directory ' + path + ': ' + gerror.message, gerror.errno);
	}
}

// g_file_test(path, G_FILE_TEST_IS_REGULAR)
export async function gFileTestIsRegular(context: Pick<GioContext, 'services'>, path: string): Promise<boolean> {
	try {
		const info = await context.services.fs.stat(path);
		return info.kind !== undefined ? info.kind === 'regular' : !info.directory;
	} catch {
		return false;
	}
}

// xfce_resource_lookup(XFCE_RESOURCE_DATA, name): the first data dir that
// has it. A name ending in '/' looks for a directory.
export async function xfceResourceLookupData(context: GioContext, name: string): Promise<string | null> {
	const directory = name.endsWith('/');
	const relative = name.replace(/^\/+/, '').replace(/\/+$/, '');
	for (const dir of contextDataDirs(context)) {
		const path = dir + '/' + relative;
		try {
			const info = await context.services.fs.stat(path);
			const isDirectory = info.kind !== undefined ? info.kind === 'directory' : info.directory;
			if (directory ? isDirectory : !isDirectory) return path;
		} catch { /* not in this data dir */ }
	}
	return null;
}

/** GFileMonitorEvent */
export enum GFileMonitorEvent {
	Changed = 0,
	ChangesDoneHint = 1,
	Deleted = 2,
	Created = 3,
	AttributeChanged = 4,
	PreUnmount = 5,
	Unmounted = 6,
	Moved = 7,
	Renamed = 8,
	MovedIn = 9,
	MovedOut = 10,
}

type EntrySignature = { content: string; attributes: string; inode?: number };
type Snapshot = { directory: boolean; self: EntrySignature; children: Map<string, EntrySignature> } | null;

function signature(info: FileInfo): EntrySignature {
	return {
		content: JSON.stringify([info.size, info.mtime, info.kind ?? info.directory]),
		attributes: JSON.stringify([info.mode, info.uid, info.gid, info.ctime]),
		inode: info.inode,
	};
}

/**
 * GFileMonitor. Signal `changed` (file, otherFile | null, event).
 * FileSystem.watch only says "something changed", so each callback lists
 * the directory again and reports the difference: CREATED and DELETED per
 * name, RENAMED for a name that kept its inode under WATCH_MOVES, CHANGED
 * then CHANGES_DONE_HINT for new size or mtime, ATTRIBUTE_CHANGED for new
 * mode or owner.
 */
export class GFileMonitor extends GObject {
	private unwatch: (() => void) | null = null;
	private queue: Promise<void> = Promise.resolve();
	private snapshot: Snapshot = null;
	private cancelled = false;

	constructor(private readonly context: GioContext, readonly file: GFile, private readonly watchMoves: boolean) {
		super();
	}

	start(): void {
		const path = backingPath(this.context, this.file);
		if (path === null) throw new GIOError(G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, 'Operation not supported');
		this.enqueue(async () => { this.snapshot = await this.read(path); });
		this.unwatch = this.context.services.fs.watch(path, () => this.enqueue(() => this.update(path)));
	}

	private enqueue(work: () => Promise<void>): void {
		const next = this.queue.then(async () => {
			if (!this.cancelled) await work();
		}).catch(() => undefined);
		this.queue = next;
		this.context.track?.(next);
	}

	/** Lists the file again now, as if the platform watch had fired. */
	rescan(): void {
		const path = backingPath(this.context, this.file);
		if (path !== null && this.unwatch) this.enqueue(() => this.update(path));
	}

	// inotify watches a directory's entries, not its own stat, so a
	// directory that lists is a directory even when its stat fails.
	private async read(path: string): Promise<Snapshot> {
		const fs = this.context.services.fs;
		let names: string[] | null = null;
		try { names = await fs.readDir(path); } catch { names = null; }
		let self: FileInfo | null = null;
		try { self = await fs.stat(path); } catch { self = null; }
		if (self === null && names === null) return null;
		const directory = names !== null;
		const children = new Map<string, EntrySignature>();
		if (names !== null) {
			for (const name of names) {
				if (!name || name === '.' || name === '..' || name.includes('/')) continue;
				try { children.set(name, signature(await (fs.lstat ?? fs.stat).call(fs, path + '/' + name))); }
				catch { /* vanished between readdir and stat */ }
			}
		}
		return { directory, self: self === null ? { content: '', attributes: '' } : signature(self), children };
	}

	private child(name: string): GFile {
		return gFileGetChild(this.file, name);
	}

	private async update(path: string): Promise<void> {
		const previous = this.snapshot;
		const current = await this.read(path);
		if (this.cancelled) return;
		this.snapshot = current;
		const events: [GFile, GFile | null, GFileMonitorEvent][] = [];
		if (previous === null && current !== null) events.push([this.file, null, GFileMonitorEvent.Created]);
		else if (previous !== null && current === null) events.push([this.file, null, GFileMonitorEvent.Deleted]);
		else if (previous !== null && current !== null) {
			if (!current.directory || !previous.directory) {
				if (previous.self.content !== current.self.content) {
					events.push([this.file, null, GFileMonitorEvent.Changed], [this.file, null, GFileMonitorEvent.ChangesDoneHint]);
				} else if (previous.self.attributes !== current.self.attributes) {
					events.push([this.file, null, GFileMonitorEvent.AttributeChanged]);
				}
			} else {
				const removed = [...previous.children.keys()].filter(name => !current.children.has(name));
				const added = [...current.children.keys()].filter(name => !previous.children.has(name));
				for (const name of removed) {
					const inode = previous.children.get(name)!.inode;
					const target = this.watchMoves && inode !== undefined
						? added.find(other => current.children.get(other)!.inode === inode) : undefined;
					if (target !== undefined) {
						added.splice(added.indexOf(target), 1);
						events.push([this.child(name), this.child(target), GFileMonitorEvent.Renamed]);
					} else events.push([this.child(name), null, GFileMonitorEvent.Deleted]);
				}
				for (const name of added) events.push([this.child(name), null, GFileMonitorEvent.Created]);
				for (const [name, entry] of current.children) {
					const old = previous.children.get(name);
					if (!old) continue;
					if (old.content !== entry.content) {
						events.push([this.child(name), null, GFileMonitorEvent.Changed], [this.child(name), null, GFileMonitorEvent.ChangesDoneHint]);
					} else if (old.attributes !== entry.attributes) {
						events.push([this.child(name), null, GFileMonitorEvent.AttributeChanged]);
					}
				}
			}
		}
		for (const [file, other, event] of events) {
			if (this.cancelled) break;
			this.emit('changed', file, other, event);
		}
	}

	// g_file_monitor_cancel
	cancel(): void {
		this.cancelled = true;
		this.unwatch?.();
		this.unwatch = null;
	}

	override dispose(): void {
		this.cancel();
		super.dispose();
	}
}

// g_file_monitor: NULL when the platform cannot watch the file.
export function gFileMonitor(context: GioContext, file: GFile, watchMoves: boolean): GFileMonitor | null {
	if (typeof context.services.fs?.watch !== 'function') return null;
	const monitor = new GFileMonitor(context, file, watchMoves);
	try {
		monitor.start();
	} catch {
		monitor.dispose();
		return null;
	}
	return monitor;
}
