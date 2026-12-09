// xfdesktop src/xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_new
// and the objects its construction reaches, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side. XfdesktopFileIconManager (filemanager area) is written
// against minimal interfaces (xfdesktop-file-icon-manager-types.ts); the
// classes behind them come from the fileicons, fileutils, positions and
// iconview areas with their own shapes. This module joins them: the file
// icon, model and filter adapters keep object identity, the icon view proxy
// hands the manager drag contexts in its shape, and the GIO lookups the
// manager makes synchronously answer from caches filled here.
import { GObject } from '../../vgtk/object.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { DesktopEntry, FileInfo, PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import type { FileClipboardService } from '../../vgtk/platform/types.ts';
import { shellArgv } from '../session/guest-spawn.ts';
import type { GtkAccelGroup } from './common/gtk-accel.ts';
import { XfdesktopFileIconModel, XFDESKTOP_FILE_ICON_MODEL_ERROR as MODEL_ERROR_DOMAIN } from './file-icons/xfdesktop-file-icon-model.ts';
import { XfdesktopFileIconModelFilter } from './file-icons/xfdesktop-file-icon-model-filter.ts';
import type { XfdesktopFileIcon as ModelFileIcon, XfdesktopFileIconUtils } from './file-icons/xfdesktop-file-icon.ts';
import { readDesktopRc, xfdesktopRegularFileIconNew } from './file-icons/xfdesktop-regular-file-icon.ts';
import { gFileQueryInfo } from './file-icons/gio.ts';
import { FileDragAction } from './file-icons/drop-action.ts';
import type { XfdesktopIconMenuItem } from './xfdesktop-icon.ts';
import {
	createDesktopFile, createFileFromTemplate, createFolder, desktopItemEditorArguments, fileIsExecutable, isDesktopFile,
	nextNewFileName, parseKeyFile, promptForNewFolderName, promptForTemplateFileName,
	type ContentTypeHierarchy, type FileCreatePromptHost, type XfdesktopFileUtils,
} from './file-utils.ts';
import { IconPositionStore, xfceRcLocaleFromEnv, xfdesktopIconPositionsTryMigrate } from './icon-position-store.ts';
import { xfwBroadwayMonitor, type PositionLevel } from './icon-positions.ts';
import { XfdesktopClipboardManager } from './xfdesktop-clipboard-manager.ts';
import { XfdesktopIconViewProxy, type XfdesktopIconViewProxyProperties } from './xfdesktop-icon-view-proxy.ts';
import type { GtkSelectionData, XfdesktopIconViewDragContext, XfdesktopIconViewRow } from './xfdesktop-icon-view-handle.ts';
import { addMenuSeparator, xfdesktopMenuCreateMenuItemWithMnemonic, type XfdesktopMenuShell } from './xfdesktop-file-icon-manager-menu.ts';
import {
	xfdesktopFileIconManagerNew, type XfdesktopAppInfo, type XfdesktopAppInfoSource, type XfdesktopBackdropManagerLike,
	type XfdesktopCachedIconPosition, type XfdesktopDragContext, type XfdesktopFileIcon, type XfdesktopFileIconManager,
	type XfdesktopFileIconManagerDialogRunner, type XfdesktopFileIconManagerFileUtils, type XfdesktopFileIconManagerGio,
	type XfdesktopFileIconModelFilterSource, type XfdesktopFileIconModelSource, type XfdesktopFileIconViewHandle,
	type XfdesktopFileIconViewHolder, type XfdesktopGError, type XfdesktopOutputStream, type XfdesktopSelectionData,
	type XfdesktopTemplateFileInfo, type XfdesktopTemplateListing, type XfdesktopXfwMonitor,
} from './xfdesktop-file-icon-manager.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';

const DESKTOP_ICONS_ICON_SIZE_PROP = '/desktop-icons/icon-size';
const DEFAULT_ICON_SIZE = 48;
const G_IO_ERROR_DOMAIN = 'g-io-error-quark';
const G_IO_ERROR_CANCELLED = 19;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
	return error instanceof Error && ((error as Error & { code?: string }).code === 'ENOENT' || /ENOENT|no such file|not found/i.test(error.message));
}

// The XfwMonitor identity the position configs store: on Broadway,
// xfw_monitor_get_identifier is the SHA-1 of "browser|0|Broadway-<index>"
// and the description names the page with the GdkMonitor geometry the
// configs first read, which GDK starts at 0x0 (icon-positions.ts).
export function describeBroadwayMonitor(monitors: readonly MonitorInfo[], monitor: MonitorInfo): ReturnType<typeof xfwBroadwayMonitor> {
	const index = Math.max(0, monitors.findIndex(item => item.id === monitor.id));
	return xfwBroadwayMonitor(index, { x: 0, y: 0, width: 0, height: 0 });
}

/** Async work the adapters start, with its errors routed to one sink. */
class WorkTracker {
	readonly pending = new Set<Promise<void>>();

	constructor(private readonly reportError: (error: unknown) => void) {}

	track(work: Promise<unknown>): void {
		const tracked = work.then(() => undefined, error => this.reportError(error));
		this.pending.add(tracked);
		void tracked.finally(() => this.pending.delete(tracked));
	}

	async settled(): Promise<void> {
		while (this.pending.size) await Promise.all([...this.pending]);
	}
}

/**
 * XfdesktopFileIcon (manager interface) over the fileicons area's icon.
 * One adapter per icon, so the manager's identity tests hold.
 */
class ManagerFileIcon implements XfdesktopFileIcon {
	constructor(readonly inner: ModelFileIcon, private readonly icons: FileIconAdapters) {}

	get kind(): 'regular' | 'special' { return this.inner.kind; }
	peekFile(): string | null { return this.inner.peekFile(); }
	// The manager reads the guest stat fields of the GFileInfo.
	peekFileInfo(): FileInfo | null { return this.inner.peekFileInfo()?.raw ?? null; }
	canRenameFile(): boolean { return this.inner.canRenameFile(); }
	canDeleteFile(): boolean { return this.inner.canDeleteFile(); }
	peekIdentifier(): string { return this.inner.peekIdentifier() ?? ''; }
	setMonitor(monitor: XfdesktopXfwMonitor | null): boolean { return this.inner.setMonitor(monitor); }
	setPosition(row: number, col: number): boolean { return this.inner.setPosition(row, col); }
	getPosition(): { row: number; col: number } | null { return this.inner.getPosition(); }

	// xfdesktop_icon_activate. The file icon dispatches its D-Bus call
	// asynchronously; the gboolean is decided before the call, as in C.
	activate(window: XfceDesktopHandle | null): boolean {
		const result = this.inner.activate({ id: window?.id ?? '', time: this.icons.eventTime() } as { id: string });
		if (typeof result === 'boolean') return result;
		this.icons.work.track(result);
		return this.inner.peekFileInfo() !== null && this.inner.peekFile() !== null;
	}

	// xfdesktop_icon_populate_context_menu: the icon appends to the
	// manager's GtkMenu.
	populateContextMenu(menu: XfdesktopMenuShell): boolean {
		return this.inner.populateContextMenu({
			append: (item: XfdesktopIconMenuItem) => {
				if (item.kind === 'separator') {
					addMenuSeparator(menu);
					return;
				}
				const mi = xfdesktopMenuCreateMenuItemWithMnemonic(item.label, item.icon);
				mi.sensitive = item.sensitive;
				menu.append(mi, item.activate);
			},
		});
	}
}

/** The adapter table: model icon to manager icon, by identity. */
class FileIconAdapters {
	private readonly icons = new WeakMap<ModelFileIcon, ManagerFileIcon>();

	constructor(readonly work: WorkTracker, readonly eventTime: () => number) {}

	wrap(icon: ModelFileIcon): ManagerFileIcon;
	wrap(icon: ModelFileIcon | null | undefined): ManagerFileIcon | null;
	wrap(icon: ModelFileIcon | null | undefined): ManagerFileIcon | null {
		if (!icon) return null;
		let adapter = this.icons.get(icon);
		if (!adapter) {
			adapter = new ManagerFileIcon(icon, this);
			this.icons.set(icon, adapter);
		}
		return adapter;
	}

	unwrap(icon: XfdesktopFileIcon): ModelFileIcon | null {
		return icon instanceof ManagerFileIcon ? icon.inner : null;
	}
}

/** A stat-only desktop folder icon, for a folder GIO cannot query. */
function plainFolderIcon(folder: string): XfdesktopFileIcon {
	let row = -1, col = -1;
	let monitor: XfdesktopXfwMonitor | null = null;
	return {
		kind: 'regular', peekFile: () => folder, peekFileInfo: () => null, canRenameFile: () => false, canDeleteFile: () => false,
		peekIdentifier: () => folder,
		setMonitor: next => { const changed = next !== monitor; monitor = next; return changed; },
		setPosition: (r, c) => { const changed = r !== row || c !== col; row = r; col = c; return changed; },
		getPosition: () => row >= 0 && col >= 0 ? { row, col } : null,
	};
}

/** XfdesktopFileIconModelSource over XfdesktopFileIconModel. */
export class ManagerFileIconModel extends GObject implements XfdesktopFileIconModelSource {
	private readonly signals: number[] = [];

	constructor(readonly inner: XfdesktopFileIconModel, private readonly icons: FileIconAdapters, onIconRemoved: (icon: XfdesktopFileIcon) => void) {
		super();
		this.signals.push(
			inner.connect('ready', () => this.emit('ready')),
			inner.connect('error', (_model, error: { domain?: string; code?: number; message: string }) => {
				const gerror: XfdesktopGError = { domain: error.domain ?? MODEL_ERROR_DOMAIN, code: error.code ?? 0, message: error.message };
				this.emit('error', gerror);
			}),
			// add_icon fills the position it passes and takes the monitor back.
			inner.connect('icon-position-request', (_model, icon: ModelFileIcon, position: { row: number; col: number }) => {
				const cached = this.emit('icon-position-request', this.icons.wrap(icon)) as XfdesktopCachedIconPosition | null | undefined;
				if (!cached) return null;
				position.row = cached.row;
				position.col = cached.col;
				return cached.monitor;
			}),
			inner.connect('icon-removed', (_model, icon: ModelFileIcon) => {
				const wrapped = this.icons.wrap(icon);
				onIconRemoved(wrapped);
				this.emit('icon-removed', wrapped);
			}),
		);
	}

	keys(): string[] { return this.inner.keys(); }
	getIcon(key: string): XfdesktopFileIcon | null { return this.icons.wrap(this.inner.getIcon(key)); }
	getIconForFile(file: string): XfdesktopFileIcon | null { return this.icons.wrap(this.inner.getIconForFile(file)); }
	getIconIter(icon: XfdesktopFileIcon): string | null {
		const inner = this.icons.unwrap(icon);
		return inner ? this.inner.getIconIter(inner) ?? null : null;
	}
	rowChanged(key: string): void { this.inner.rowChanged(key); }
	reload(): void { this.icons.work.track(this.inner.reload()); }

	override dispose(): void {
		for (const id of this.signals.splice(0)) this.inner.disconnect(id);
		this.inner.dispose();
		super.dispose();
	}
}

/** XfdesktopFileIconModelFilterSource over XfdesktopFileIconModelFilter. */
class ManagerFileIconModelFilter extends GObject implements XfdesktopFileIconModelFilterSource {
	private readonly signals: number[];

	constructor(readonly inner: XfdesktopFileIconModelFilter, private readonly icons: FileIconAdapters) {
		super();
		this.signals = ['row-inserted', 'row-changed', 'row-deleted'].map(name =>
			inner.connect(name, (_filter, ...args: unknown[]) => this.emit(name, ...args)));
	}

	keys(): string[] { return this.inner.keys(); }
	row(key: string): XfdesktopIconViewRow | null { return this.inner.row(key); }
	getIcon(key: string): XfdesktopFileIcon | null { return this.icons.wrap(this.inner.getIcon(key)); }

	override dispose(): void {
		for (const id of this.signals.splice(0)) this.inner.disconnect(id);
		this.inner.dispose();
		super.dispose();
	}
}

// The GdkDragContext and GtkSelectionData of the proxy's drag signals, in
// the shape the file icon manager's handlers take.
function managerDragContext(context: XfdesktopIconViewDragContext): XfdesktopDragContext {
	return {
		actions: context.getActions(),
		suggestedAction: context.getSuggestedAction(),
		targets: context.listTargets(),
		sourceWidget: context.getSourceWidget()?.monitorId ?? null,
		status: (action, time) => context.status(action, time),
		getData: (target, time) => context.getData(target, time),
		finish: (success, del, time) => context.finish(success, del, time),
		// gdk_property_get on a Broadway source window: a browser drag source
		// has no window properties, so the XDS exchange finds none.
		getSourceProperty: () => null,
		changeSourceProperty: () => {},
	};
}

function managerSelectionData(selection: GtkSelectionData): XfdesktopSelectionData {
	const list = selection.iconList;
	return {
		target: selection.target,
		type: selection.type ?? '',
		length: selection.getLength(),
		data: selection.data === null ? null : new TextEncoder().encode(selection.data),
		...(list ? { iconList: { sourceIconView: list.sourceIconView.monitorId, draggedIcons: [...list.draggedIcons] } } : {}),
	};
}

/** The icon view proxy, with drag signals in the file icon manager's shape. */
export class XfdesktopFileIconViewProxy extends XfdesktopIconViewProxy implements XfdesktopFileIconViewHandle {
	constructor(properties: XfdesktopIconViewProxyProperties) {
		super(properties);
	}

	override emit(name: string, ...args: unknown[]): unknown {
		switch (name) {
			case 'drag-motion':
			case 'drag-drop':
			case 'drag-leave':
			case 'drag-data-get':
				return super.emit(name, managerDragContext(args[0] as XfdesktopIconViewDragContext), ...args.slice(1));
			case 'drag-data-received':
				return super.emit(name, managerDragContext(args[0] as XfdesktopIconViewDragContext), args[1], args[2],
					managerSelectionData(args[3] as GtkSelectionData), ...args.slice(4));
			default:
				return super.emit(name, ...args);
		}
	}
}

/**
 * GIO's MIME associations (g_app_info_get_all_for_type,
 * g_app_info_get_default_for_type) over the guest applications' MimeType
 * keys and the mimeapps.list files, read at construction and on garcon
 * changes, so the menus can ask synchronously.
 */
export class XfdesktopAppInfoCache implements XfdesktopAppInfoSource {
	private entries = new Map<string, DesktopEntry>();
	private byType = new Map<string, string[]>();
	private defaults = new Map<string, string[]>();
	private added = new Map<string, string[]>();
	private removed = new Map<string, Set<string>>();
	private unsubscribe: (() => void) | null = null;

	constructor(private readonly services: PlatformServices, private readonly mime: ContentTypeHierarchy) {}

	async load(): Promise<void> {
		this.unsubscribe ??= this.services.garcon.subscribe(() => void this.refresh().catch(error => console.warn(errorMessage(error))));
		await this.refresh();
	}

	private async refresh(): Promise<void> {
		const entries = new Map<string, DesktopEntry>();
		const byType = new Map<string, string[]>();
		let list: DesktopEntry[] = [];
		try { list = await this.services.garcon.listApplications(); } catch { list = []; }
		const visible = list.filter(entry => !entry.hidden);
		const entryTypes = await Promise.all(visible.map(async entry => {
			try {
				const group = parseKeyFile(await this.services.fs.readFile(entry.path)).get('Desktop Entry');
				return (group?.get('MimeType') ?? '').split(';').filter(Boolean);
			} catch {
				return [] as string[];
			}
		}));
		for (let i = 0; i < visible.length; i++) {
			const entry = visible[i];
			entries.set(entry.id, entry);
			for (const type of entryTypes[i]) {
				const key = this.mime.canonical(type);
				const ids = byType.get(key) ?? [];
				if (!ids.includes(entry.id)) ids.push(entry.id);
				byType.set(key, ids);
			}
		}
		const env = this.services.env;
		const configHome = env.XDG_CONFIG_HOME || env.HOME + '/.config';
		const dataHome = env.XDG_DATA_HOME || env.HOME + '/.local/share';
		const files = [
			configHome + '/mimeapps.list',
			...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean).map(dir => dir + '/mimeapps.list'),
			dataHome + '/applications/mimeapps.list',
			...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean).map(dir => dir + '/applications/mimeapps.list'),
		];
		const defaults = new Map<string, string[]>();
		const added = new Map<string, string[]>();
		const removed = new Map<string, Set<string>>();
		for (const path of files) {
			let keyFile;
			try { keyFile = parseKeyFile(await this.services.fs.readFile(path)); } catch { continue; }
			const read = (group: string, apply: (type: string, ids: string[]) => void) => {
				for (const [type, value] of keyFile.get(group) ?? []) apply(this.mime.canonical(type), value.split(';').filter(Boolean));
			};
			// The first file that names a type wins its default.
			read('Default Applications', (type, ids) => { if (!defaults.has(type)) defaults.set(type, ids); });
			read('Added Associations', (type, ids) => added.set(type, [...(added.get(type) ?? []), ...ids]));
			read('Removed Associations', (type, ids) => {
				const set = removed.get(type) ?? new Set<string>();
				for (const id of ids) set.add(id);
				removed.set(type, set);
			});
		}
		this.entries = entries;
		this.byType = byType;
		this.defaults = defaults;
		this.added = added;
		this.removed = removed;
	}

	private info(id: string): XfdesktopAppInfo | null {
		const entry = this.entries.get(id);
		return entry ? { id: entry.id, name: entry.name, icon: entry.icon ?? null } : null;
	}

	/** The DesktopEntry an XfdesktopAppInfo stands for, for g_app_info_launch. */
	entry(info: XfdesktopAppInfo): DesktopEntry | undefined {
		return this.entries.get(info.id);
	}

	// The content type, then its subclass parents, as GIO walks them.
	private typeChain(contentType: string): string[] {
		const type = this.mime.canonical(contentType);
		const known = new Set<string>([...this.byType.keys(), ...this.defaults.keys(), ...this.added.keys()]);
		return [type, ...[...known].filter(other => other !== type && this.mime.isA(type, other))];
	}

	// g_app_info_get_all_for_type
	getAllForType(contentType: string): XfdesktopAppInfo[] {
		const ids: string[] = [];
		for (const type of this.typeChain(contentType)) {
			const removed = this.removed.get(type);
			for (const id of [...(this.defaults.get(type) ?? []), ...(this.added.get(type) ?? []), ...(this.byType.get(type) ?? [])]) {
				if (!removed?.has(id) && !ids.includes(id) && this.entries.has(id)) ids.push(id);
			}
		}
		return ids.flatMap(id => { const info = this.info(id); return info ? [info] : []; });
	}

	// g_app_info_get_default_for_type
	getDefaultForType(contentType: string, mustSupportUris: boolean): XfdesktopAppInfo | null {
		const supports = (id: string) => !mustSupportUris || /%[uU]/.test(this.entries.get(id)?.exec ?? '');
		for (const type of this.typeChain(contentType)) {
			for (const id of this.defaults.get(type) ?? []) if (this.entries.has(id) && supports(id)) return this.info(id);
		}
		return this.getAllForType(contentType).find(info => supports(info.id)) ?? null;
	}

	// g_app_info_equal
	equal(a: XfdesktopAppInfo, b: XfdesktopAppInfo): boolean {
		return a.id === b.id;
	}

	// g_content_type_equals
	contentTypeEquals(a: string, b: string): boolean {
		return this.mime.canonical(a) === this.mime.canonical(b);
	}

	dispose(): void {
		this.unsubscribe?.();
		this.unsubscribe = null;
	}
}

/** g_file_enumerate_children over the templates tree, prefetched and watched. */
export class XfdesktopTemplateCache implements XfdesktopTemplateListing {
	private listings = new Map<string, XfdesktopTemplateFileInfo[] | null>();
	private readonly unwatch = new Map<string, () => void>();
	private loading: Promise<void> = Promise.resolve();
	private disposed = false;

	constructor(private readonly services: PlatformServices, private readonly mime: ContentTypeHierarchy, private readonly root: string | null) {}

	load(): Promise<void> {
		this.loading = this.loading.then(() => this.scan()).catch(error => console.warn(errorMessage(error)));
		return this.loading;
	}

	private async scan(): Promise<void> {
		if (this.disposed) return;
		const listings = new Map<string, XfdesktopTemplateFileInfo[] | null>();
		if (this.root !== null) await this.list(this.root.replace(/\/+$/, '') || '/', listings);
		if (this.disposed) return;
		this.listings = listings;
		for (const [dir, stop] of this.unwatch) {
			if (!listings.has(dir)) { stop(); this.unwatch.delete(dir); }
		}
	}

	private async list(dir: string, listings: Map<string, XfdesktopTemplateFileInfo[] | null>): Promise<void> {
		if (!this.unwatch.has(dir)) {
			try { this.unwatch.set(dir, this.services.fs.watch(dir, () => void this.load())); } catch { /* listed once */ }
		}
		let names: string[];
		try { names = await this.services.fs.readDir(dir); }
		catch { listings.set(dir, null); return; }
		const infos: XfdesktopTemplateFileInfo[] = [];
		listings.set(dir, infos);
		for (const name of names) {
			const path = (dir === '/' ? '' : dir) + '/' + name;
			let stat: FileInfo;
			try { stat = await this.services.fs.stat(path); } catch { continue; }
			const contentType = stat.directory ? 'inode/directory' : stat.mimeType ?? 'application/octet-stream';
			infos.push({
				name, displayName: name, isHidden: name.startsWith('.'), isBackup: name.endsWith('~'),
				directory: stat.directory, icon: this.mime.getIcon(contentType)[0] ?? null,
			});
			if (stat.directory) await this.list(path, listings);
		}
	}

	enumerateChildren(dir: string): XfdesktopTemplateFileInfo[] | null {
		const listing = this.listings.get(dir.replace(/\/+$/, '') || '/');
		return listing ? listing.map(info => ({ ...info })) : null;
	}

	dispose(): void {
		this.disposed = true;
		for (const stop of this.unwatch.values()) stop();
		this.unwatch.clear();
	}
}

// A platform without the shared file selection: GTK's clipboard with no
// owner, which never offers files to paste.
const noFileClipboard: FileClipboardService = {
	get: async () => null,
	set: async () => {},
	subscribe: () => () => {},
	clearIfOwned: async () => {},
};

/** g_file_create_async's stream: the bytes land with an exclusive create on close. */
function outputStream(services: PlatformServices, path: string): XfdesktopOutputStream {
	const chunks: Uint8Array[] = [];
	return {
		writeAll: async data => { chunks.push(data.slice()); },
		close: async () => {
			const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
			let offset = 0;
			for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
			if (!services.fs.createExclusive) throw Error('Guest exclusive create is unavailable');
			await services.fs.createExclusive(path, bytes);
		},
	};
}

/** What the application gives the file icon manager's construction. */
export interface FileIconManagerWiringOptions {
	services: PlatformServices;
	channel: XfconfChannel;
	accelGroup: GtkAccelGroup;
	backdropManager: XfdesktopBackdropManagerLike;
	desktops: readonly XfceDesktopHandle[];
	dialogs: XfdesktopFileIconManagerDialogRunner;
	/** g_get_user_special_dir (G_USER_DIRECTORY_DESKTOP) */
	folder: string;
	/** g_get_user_special_dir (G_USER_DIRECTORY_TEMPLATES); null when it is the home directory. */
	templatesDir: string | null;
	fileUtils: XfdesktopFileUtils;
	mime: ContentTypeHierarchy;
	promptHost: FileCreatePromptHost;
	createIconView(desktop: XfceDesktopHandle): XfdesktopFileIconViewHandle;
	createIconViewHolder(desktop: XfceDesktopHandle, iconView: XfdesktopFileIconViewHandle): XfdesktopFileIconViewHolder;
	/** gtk_get_current_event_time of the event being handled. */
	eventTime(): number;
	reportError(error: unknown): void;
}

/** A file icon manager and the caches it was built over. */
export interface FileIconManagerHandle {
	readonly manager: XfdesktopFileIconManager;
	/** Resolves once the model and every started file operation settled. */
	settled(): Promise<void>;
	disposeAsync(): Promise<void>;
}

// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_new (channel,
// gscreen, desktops, folder, backdrop_manager, accel_group), with every
// object the construction reaches built for the guest.
export async function newFileIconManager(options: FileIconManagerWiringOptions): Promise<FileIconManagerHandle> {
	const { services, channel, folder, fileUtils, mime } = options;
	const work = new WorkTracker(options.reportError);
	const icons = new FileIconAdapters(work, options.eventTime);
	const env = services.env;
	const home = env.HOME;
	const configHome = env.XDG_CONFIG_HOME || home + '/.config';
	const parentId = (parent: XfceDesktopHandle | null) => parent?.id;
	const time = () => options.eventTime();

	// xfdesktop_file_utils_execute with no working directory: a desktop
	// entry's Path, else the XDG desktop directory, read before dispatch.
	const executionFallback = async (file: string): Promise<string> => {
		const info = await services.fs.stat(file).catch(() => null);
		if (info && isDesktopFile({ name: file, mimeType: info.mimeType }, type => mime.canonical(type))) {
			try {
				const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
				const path = readDesktopRc(await services.fs.readFile(file), locale, env.LANGUAGE).get('Path');
				if (path) return path;
			} catch { /* no readable Path */ }
		}
		return folder;
	};

	// The file icons' activate and trash menu calls.
	const iconUtils: XfdesktopFileIconUtils = {
		openFolders: (files, eventTime) => fileUtils.openFolders(files, eventTime),
		execute: async (file, workingDirectory, files, eventTime) =>
			fileUtils.execute(file, workingDirectory, files, eventTime, workingDirectory === null ? await executionFallback(file) : ''),
		launch: (file, eventTime, monitorId) => fileUtils.launch(file, eventTime, monitorId),
		emptyTrash: (eventTime, monitorId) => fileUtils.emptyTrash(eventTime, monitorId),
	};

	const appInfos = new XfdesktopAppInfoCache(services, mime);
	const templates = new XfdesktopTemplateCache(services, mime, options.templatesDir);
	// Context-menu caches (Open With and Templates) are not needed to display
	// desktop icons; populate them in the background so icon enumeration starts
	// immediately on boot while settled() still waits for them.
	work.track(appInfos.load());
	work.track(templates.load());

	const dragAction = (action: number): 'move' | 'copy' | 'link' =>
		action & FileDragAction.Move ? 'move' : action & FileDragAction.Link ? 'link' : 'copy';

	const managerFileUtils: XfdesktopFileIconManagerFileUtils = {
		dbusInit: () => { work.track(fileUtils.init()); return true; },
		dbusCleanup: () => fileUtils.cleanup(),
		fileIsExecutable: info => info !== null
			&& fileIsExecutable({ name: '', mimeType: info.mimeType, executable: info.executable }, (a, b) => mime.isA(a, b), type => mime.canonical(type)),
		nextNewFileName: file => nextNewFileName(file, options.promptHost.exists),
		appInfoLaunch: async (appInfo, workingDirectory, files) => {
			const entry = appInfos.entry(appInfo);
			if (!entry) throw Error('Failed to find the application "' + appInfo.name + '"');
			await fileUtils.appInfoLaunch(entry, workingDirectory, files);
		},
		openFolders: files => fileUtils.openFolders(files, time()),
		renameFile: (file, parent) => fileUtils.renameFile(file, time(), parentId(parent)),
		bulkRename: (workingDirectory, files, parent) => fileUtils.bulkRename(workingDirectory ?? undefined, files, time(), parentId(parent)),
		trashFiles: (files, parent) => fileUtils.trashFiles(files, time(), parentId(parent)),
		emptyTrash: parent => fileUtils.emptyTrash(time(), parentId(parent)),
		unlinkFiles: (files, parent) => fileUtils.unlinkFiles(files, time(), parentId(parent)),
		promptForTemplateFileName: (parentFolder, templateFile, parent) => promptForTemplateFileName(parentFolder, templateFile, parentId(parent), options.promptHost),
		promptForNewFolderName: (parentFolder, parent) => promptForNewFolderName(parentFolder, parentId(parent), options.promptHost),
		createFileFromTemplate: (templateFile, destFile) => createFileFromTemplate(services.fs, destFile, templateFile ?? undefined),
		createFolder: folderPath => createFolder(services.fs, folderPath),
		showPropertiesDialog: (files, parent) => fileUtils.showPropertiesDialog(files, time(), parentId(parent)),
		execute: async (workingDirectory, file, files) => {
			await iconUtils.execute(file, workingDirectory, files, time());
			return true;
		},
		displayAppChooserDialog: (file, open, preselect, parent) => fileUtils.displayAppChooserDialog(file, open, time(), preselect, parentId(parent)),
		transferFiles: (action, sourceFiles, targetFiles) => fileUtils.transferFiles(dragAction(action), sourceFiles, targetFiles, time()),
		// xfdesktop_file_utils_create_desktop_file
		createDesktopFile: (desktopFolder, launcherType, suggestedName, suggestedCommandOrUrl, cancellable, callback) => {
			const argv = desktopItemEditorArguments(desktopFolder, launcherType, suggestedName ?? undefined, suggestedCommandOrUrl ?? undefined);
			work.track(createDesktopFile(services.launcher, argv, cancellable ?? undefined, callback === null ? null : (file, error) => {
				if (error === null) return callback(file, null);
				const gioName = (error as Error & { code?: unknown }).code;
				callback(file, { domain: G_IO_ERROR_DOMAIN, code: gioName === 'G_IO_ERROR_CANCELLED' ? G_IO_ERROR_CANCELLED : gioName === 'G_IO_ERROR_NOT_SUPPORTED' ? 15 : 0, message: error.message });
			}));
		},
	};

	const gio: XfdesktopFileIconManagerGio = {
		queryInfo: async file => {
			try { return (await gFileQueryInfo({ services, home }, file)).raw; }
			catch { return null; }
		},
		create: async file => {
			const exists = await services.fs.stat(file).then(() => true, error => { if (isNotFound(error)) return false; throw error; });
			if (exists) throw Error('Error opening file “' + file + '”: File exists');
			return outputStream(services, file);
		},
		delete: file => services.fs.unlink(file),
		findProgramInPath: async program => {
			for (const dir of (env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').filter(Boolean)) {
				const path = dir + '/' + program;
				const info = await services.fs.stat(path).catch(() => null);
				if (info && !info.directory && info.executable !== false) return path;
			}
			return null;
		},
		spawnAsync: async argv => { await services.launcher.spawn([...argv]); },
		spawnCommandLine: async commandLine => { await services.launcher.spawn(shellArgv(commandLine)); },
	};

	const clipboard = XfdesktopClipboardManager.getForDisplay(services.fileClipboard ?? noFileClipboard, fileUtils);
	const iconSize = () => {
		const value = channel.getCached<unknown>(DESKTOP_ICONS_ICON_SIZE_PROP, DEFAULT_ICON_SIZE);
		return typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_ICON_SIZE;
	};
	const primaryScale = () => services.display.monitors().find(monitor => monitor.primary)?.scale ?? 1;

	// The desktop folder icon constructed() builds from the queried GFileInfo.
	let desktopIcon: XfdesktopFileIcon;
	try {
		const info = await gFileQueryInfo({ services, home }, folder);
		desktopIcon = icons.wrap(await xfdesktopRegularFileIconNew({ services, home, size: iconSize(), scale: primaryScale(), fileUtils: iconUtils }, channel, folder, info));
	} catch {
		desktopIcon = plainFolderIcon(folder);
	}

	const positionStore = new IconPositionStore(services.fs, configHome + '/xfce4/desktop/icons.screen0.yaml', options.reportError);
	let model: ManagerFileIconModel | null = null;
	const cleanups: (() => void)[] = [];

	const manager = await xfdesktopFileIconManagerNew({
		screen: services, desktops: [...options.desktops], channel,
		backdropManager: options.backdropManager, accelGroup: options.accelGroup, dialogs: options.dialogs,
		folder, positionStore,
		createIconView: desktop => options.createIconView(desktop),
		createIconViewHolder: (_screen, desktop, iconView) => options.createIconViewHolder(desktop, iconView),
		regularFileIconNew: () => desktopIcon,
		// xfdesktop_file_icon_model_new (channel, folder, gscreen)
		newModel: (modelChannel, modelFolder) => {
			const inner = new XfdesktopFileIconModel({
				channel: modelChannel, folder: modelFolder, gdkScreen: services, home, size: iconSize(), scale: primaryScale(), fileUtils: iconUtils,
			});
			model = new ManagerFileIconModel(inner, icons, icon => clipboard.fileDestroyed(icon));
			// The port's model resolves image URLs at the icon view's icon size
			// and the primary monitor's scale; GTK loads the GIcon at draw time.
			const resize = () => inner.setIconSettings(iconSize(), primaryScale(), inner.getProperty<boolean>('show-thumbnails'));
			const id = modelChannel.connect('property-changed::' + DESKTOP_ICONS_ICON_SIZE_PROP, resize);
			cleanups.push(() => modelChannel.disconnect(id), services.display.subscribe(resize));
			return model;
		},
		// xfdesktop_file_icon_model_filter_new (channel, position_configs, monitor, model)
		newModelFilter: (filterChannel, positionConfigs, monitor, source) => new ManagerFileIconModelFilter(new XfdesktopFileIconModelFilter({
			channel: filterChannel, positionConfigs, monitor: { id: monitor.id, primary: monitor.info.primary },
			childModel: (source as ManagerFileIconModel).inner,
		}), icons),
		// xfdesktop_icon_positions_try_migrate: get_icon_view_geometry asks a
		// dummy icon view, as the C builds and destroys one.
		tryMigrate: async (migrateChannel, screen, monitor, level: PositionLevel) => {
			const dummy = new XfdesktopIconViewProxy({ monitorId: monitor.info.id, channel: migrateChannel, send: () => {} });
			try {
				const configDirs = [configHome, ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean)];
				return await xfdesktopIconPositionsTryMigrate(services.fs, migrateChannel, configDirs,
					{ id: monitor.id, workarea: monitor.info.workarea }, screen.display.monitors().map(info => info.workarea), level,
					dummy, xfceRcLocaleFromEnv(env));
			} finally {
				dummy.destroy();
			}
		},
		describeMonitor: info => describeBroadwayMonitor(services.display.monitors(), info),
		fileUtils: managerFileUtils,
		clipboardManagerGetForDisplay: () => clipboard,
		appInfos, templates, gio, homeDir: home, templatesDir: options.templatesDir,
		reportError: options.reportError,
	});

	return {
		manager,
		async settled() {
			for (let round = 0; round < 5; round++) {
				await work.settled();
				await manager.settled();
				await (model as ManagerFileIconModel | null)?.inner.settled();
				if (!work.pending.size) break;
			}
		},
		async disposeAsync() {
			for (const cleanup of cleanups.splice(0)) cleanup();
			try {
				await manager.disposeAsync();
			} finally {
				// The root-folder icon is not a row of the file model, so
				// model disposal cannot free its directory watch or bindings.
				icons.unwrap(desktopIcon)?.dispose();
				clipboard.unref();
				appInfos.dispose();
				templates.dispose();
			}
		},
	};
}
