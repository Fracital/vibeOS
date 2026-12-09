// xfdesktop src/xfdesktop-file-icon-model.c, 37729c47, with
// wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch.
// Copyright(c) 2022 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// GIO's async callbacks become awaited steps that check their GCancellable
// after every await. The model's key is the icon identifier (a path, or a
// URI without one), which maps one to one onto upstream's sort key.
// The wasm build has GIO's empty GVolumeMonitor; the volume paths are
// translated against the GVolumeMonitor below, which has no volumes, so
// volume icons (xfdesktop-volume-icon.c, out of scope) are never built.
import { GObject } from '../../../vgtk/object.ts';
import type { PlatformServices, XfconfChannel } from '../../../vgtk/platform/index.ts';
import { compareIconLabels } from '../icon-view.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbindAll } from '../common/xfconf-binding.ts';
import { XfdesktopIconViewModelColumn } from '../xfdesktop-icon-view-handle.ts';
import { XfdesktopIconViewModel } from '../xfdesktop-icon-view-model.ts';
import type { XfwMonitorRef, XfdesktopThumbnailFile } from '../xfdesktop-icon.ts';
import { XfdesktopFileIcon, type DesktopFileIcon, type XfdesktopFileIconContext, type XfdesktopFileIconUtils } from './xfdesktop-file-icon.ts';
import { XfdesktopRegularFileIcon, xfdesktopRegularFileIconNew } from './xfdesktop-regular-file-icon.ts';
import { XfdesktopThumbnailer } from '../common/xfdesktop-thumbnailer.ts';
import { XfdesktopSpecialFileIcon, XfdesktopSpecialFileIconType, xfdesktopSpecialFileIconNew } from './xfdesktop-special-file-icon.ts';
import {
	G_IO_ERROR, G_IO_ERROR_CANCELLED, G_IO_ERROR_NOT_FOUND, GCancellable, contextMimeHierarchy, contextMimeReset,
	gErrorMatches, gFileEnumerateChildren, gFileEqual, gFileGetChild, gFileGetParent, gFileGetPath,
	gFileMakeDirectoryWithParents, gFileMonitor, gFileQueryInfo, xfceResourceLookupData,
	GFileMonitorEvent, type GError, type GFile, type GFileInfo, type GFileMonitor,
} from './gio.ts';

// xfdesktop-common.h
const DESKTOP_ICONS_SHOW_THUMBNAILS = '/desktop-icons/show-thumbnails';
const DESKTOP_ICONS_SORT_FOLDERS_BEFORE_FILES_PROP = '/desktop-icons/sort-folders-before-files';

export const XFDESKTOP_FILE_ICON_MODEL_ERROR = 'xfdesktop-file-icon-model-error-quark';

export enum XfdesktopFileIconModelError {
	CantCreateDesktopFolder,
	DesktopNotFolder,
	FolderListFailed,
}

/** The GError the "error" signal carries. */
export class XfdesktopFileIconModelGError extends Error implements GError {
	readonly domain = XFDESKTOP_FILE_ICON_MODEL_ERROR;
	constructor(readonly code: XfdesktopFileIconModelError, message: string) {
		super(message);
	}
}

/** GtkTreeModel column numbers from xfdesktop-icon-view-model.h. */
export enum FileIconColumn {
	Image, ImageOpacity, Label, Row, Col, SortPriority, TooltipImage, TooltipText,
}

// GVolumeMonitor, as far as the model uses it.
export interface GVolume { readonly id: string }
export interface GMount {
	readonly id: string;
	isShadowed(): boolean;
	getVolume(): GVolume | null;
}

/** GVolumeMonitor with no volumes or mounts: what GIO gives the wasm build. */
export class GVolumeMonitor extends GObject {
	getVolumes(): GVolume[] {
		return [];
	}
	getMounts(): GMount[] {
		return [];
	}
}

/** The XfdesktopVolumeIcon API the model calls (xfdesktop-volume-icon.h). */
export interface XfdesktopVolumeIconLike extends XfdesktopFileIcon {
	peekVolume(): GVolume | null;
	peekMount(): GMount | null;
	mounted(mount: GMount): void;
	unmounted(): void;
}

export interface XfdesktopVolumeIconFactory {
	isVolumeIcon(icon: XfdesktopFileIcon): icon is XfdesktopVolumeIconLike;
	newForVolume(volume: GVolume, context: XfdesktopFileIconContext): XfdesktopVolumeIconLike;
	newForMount(mount: GMount, context: XfdesktopFileIconContext): XfdesktopVolumeIconLike;
}

interface AddFileData {
	cancellable: GCancellable;
	row: number;
	col: number;
	deferIfMissing: boolean;
}

interface ChangedFileData {
	icon: XfdesktopFileIcon;
	cancellable: GCancellable;
}

// add_file_data_free
function addFileDataFree(afdata: AddFileData): void {
	afdata.cancellable.cancel();
}

// changed_file_data_free
function changedFileDataFree(cfdata: ChangedFileData): void {
	cfdata.cancellable.cancel();
}

// g_message
function gMessage(message: string): void {
	console.info('xfdesktop-Message: ' + message);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * XfdesktopThumbnailer as the model holds it: the translated tumbler client
 * (common/xfdesktop-thumbnailer.ts) on the session bus. Its D-Bus calls are
 * awaited, so each one is tracked; "thumbnail-ready" carries the cache path
 * of the thumbnail tumbler wrote, which the icon loads as a guest file.
 * Without a tumbler on the bus (the vibeOS guest has none) GetSupported
 * fails and no file is supported, as in the wasm build; a dequeue still
 * restarts the request timer and sends an empty Queue, as upstream does.
 */
export class XfdesktopModelThumbnailer extends GObject {
	private readonly thumbnailer: XfdesktopThumbnailer;

	constructor(private readonly context: XfdesktopFileIconContext) {
		super();
		const services = context.services;
		this.thumbnailer = XfdesktopThumbnailer.new({ bus: services.bus ?? null, fs: services.fs, env: services.env ?? {} });
		this.thumbnailer.connect('thumbnail-ready', (_thumbnailer, srcfile: string, thumbnailFile: string) => {
			const file: XfdesktopThumbnailFile = { path: thumbnailFile };
			this.emit('thumbnail-ready', srcfile, file);
		});
	}

	private track(work: Promise<unknown>): void {
		const settled = work.catch(error => console.warn(error));
		this.context.track?.(settled);
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_queue_thumbnail
	queueThumbnail(path: string, _info: GFileInfo | null): boolean {
		this.track(this.thumbnailer.queueThumbnail(path));
		return true;
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_dequeue_thumbnail
	dequeueThumbnail(path: string | null): void {
		if (path !== null) this.track(this.thumbnailer.dequeueThumbnail(path));
	}

	// xfdesktop-thumbnailer.c xfdesktop_thumbnailer_delete_thumbnail
	deleteThumbnail(path: string | null): void {
		if (path !== null) this.track(this.thumbnailer.deleteThumbnail(path));
	}

	// xfdesktop-file-icon-model.c finalize: g_object_unref(fmodel->thumbnailer)
	override dispose(): void {
		this.thumbnailer.unref();
		super.dispose();
	}
}

export interface XfdesktopFileIconModelProperties {
	channel: XfconfChannel | null;
	folder: GFile;
	/** The GdkScreen: the worker's platform services. */
	gdkScreen: PlatformServices;
	home: string;
	size?: number;
	scale?: number;
	fileUtils?: XfdesktopFileIconUtils;
	volumeMonitor?: GVolumeMonitor;
	volumeIcons?: XfdesktopVolumeIconFactory;
}

export class XfdesktopFileIconModel extends XfdesktopIconViewModel<string, XfdesktopFileIcon> {
	private readonly gdkscreen: PlatformServices;
	private readonly channel: XfconfChannel | null;
	readonly folder: GFile;
	private readonly context: XfdesktopFileIconContext;

	private monitor: GFileMonitor | null = null;
	private enumerator: string[] | null = null;
	private cancelEnumeration: GCancellable | null = null;

	private readonly volumeMonitor: GVolumeMonitor;
	private readonly volumeFactory: XfdesktopVolumeIconFactory | null;
	private readonly volumeIcons = new Map<GVolume | GMount, XfdesktopFileIcon>();
	private volumeSignals: number[] = [];

	private metadataMonitor: GFileMonitor | null = null;
	private metadataTimer: ReturnType<typeof setTimeout> | 0 = 0;

	private thumbnailer!: XfdesktopModelThumbnailer;

	private readonly icons = new Map<string, XfdesktopFileIcon>();
	private readonly reloadRemovedIcons = new Map<string, XfdesktopFileIcon>();

	private readonly addFileDatas = new Set<AddFileData>();
	private readonly changedFileDatas = new Set<ChangedFileData>();
	private readonly updatingFileDatas = new Set<ChangedFileData>();

	private showThumbnails = true;
	private sortFoldersBeforeFiles_ = true;

	private readonly iconSignals = new Map<XfdesktopFileIcon, number[]>();
	private retired: DesktopFileIcon[] = [];
	private pendingWork = 0;
	private dirty = false;
	private flushQueued = false;
	private waiters: (() => void)[] = [];
	private finalized = false;
	private started = false;
	private readonly changedCallback?: () => void;
	private readonly reportError?: (error: unknown) => void;

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_class_init
	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_tree_model_init
	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_init
	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_set_property
	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_new
	// Signals: "ready" (), "error" (GError), "icon-position-request" (icon,
	// position: {row, col} to fill) returning the XfwMonitor, and
	// "icon-removed" (icon). The second form is the worker's original
	// constructor (services, folder, home, changed, reportError): changed
	// runs once whenever the model settles after its rows changed.
	constructor(properties: XfdesktopFileIconModelProperties);
	constructor(services: PlatformServices, folder: string, home: string, changed: () => void, reportError: (error: unknown) => void);
	constructor(
		first: XfdesktopFileIconModelProperties | PlatformServices, folder?: string, home?: string,
		changed?: () => void, reportError?: (error: unknown) => void,
	) {
		super({ 'show-thumbnails': true, 'sort-folders-before-files': true });
		let properties: XfdesktopFileIconModelProperties;
		if (typeof folder === 'string') {
			const services = first as PlatformServices;
			let channel: XfconfChannel | null = null;
			try { channel = services.xfconf?.channel?.('xfce4-desktop') ?? null; } catch { channel = null; }
			properties = { channel, folder, gdkScreen: services, home: home ?? services.env?.HOME ?? '/' };
			this.changedCallback = changed;
			this.reportError = reportError;
		} else {
			properties = first as XfdesktopFileIconModelProperties;
		}
		this.gdkscreen = properties.gdkScreen;
		this.channel = properties.channel;
		this.folder = properties.folder.length > 1 ? properties.folder.replace(/\/+$/, '') : properties.folder;
		this.volumeMonitor = properties.volumeMonitor ?? new GVolumeMonitor();
		this.volumeFactory = properties.volumeIcons ?? null;
		this.context = {
			services: this.gdkscreen, home: properties.home, size: properties.size ?? 48, scale: properties.scale ?? 1,
			fileUtils: properties.fileUtils, track: work => this.track(work),
		};
		const mark = () => this.markDirty();
		this.connect('row-inserted', mark);
		this.connect('row-changed', mark);
		this.connect('row-deleted', mark);
		if (this.reportError) this.connect('error', (_model, error: unknown) => this.reportError?.(error));
		this.constructed();
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_constructed
	private constructed(): void {
		this.thumbnailer = new XfdesktopModelThumbnailer(this.context);
		this.thumbnailer.connect('thumbnail-ready', (_thumbnailer, srcfile: string, thumbnail: XfdesktopThumbnailFile) =>
			this.thumbnailReady(srcfile, thumbnail));

		const monitor = this.volumeMonitor;
		this.volumeSignals = [
			monitor.connect('volume-added', (_m, volume: GVolume) => this.volumeAdded(volume)),
			monitor.connect('volume-removed', (_m, volume: GVolume) => this.volumeRemoved(volume)),
			monitor.connect('volume-changed', (_m, volume: GVolume) => this.volumeChanged(volume)),
			monitor.connect('mount-added', (_m, mount: GMount) => this.mountAdded(mount)),
			monitor.connect('mount-removed', (_m, mount: GMount) => this.mountRemoved(mount)),
			monitor.connect('mount-changed', (_m, mount: GMount) => this.mountChanged(mount)),
			monitor.connect('mount-pre-unmount', (_m, mount: GMount) => this.mountPreUnmount(mount)),
		];

		if (this.channel) {
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_THUMBNAILS, 'boolean', this, 'show-thumbnails');
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SORT_FOLDERS_BEFORE_FILES_PROP, 'boolean', this, 'sort-folders-before-files');
		}
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_set_property
	protected override propertyChanged(name: string, value: unknown): void {
		switch (name) {
			case 'show-thumbnails':
				this.xfdesktopFileIconModelSetShowThumbnails(value === true);
				break;
			case 'sort-folders-before-files':
				this.sortFoldersBeforeFiles_ = value === true;
				break;
		}
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_get_property
	// The GObject property store answers "show-thumbnails" and
	// "sort-folders-before-files"; channel, folder and gdk-screen are fields.
	getChannel(): XfconfChannel | null {
		return this.channel;
	}

	getGdkScreen(): PlatformServices {
		return this.gdkscreen;
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_finalize
	override dispose(): void {
		if (this.finalized) return;
		this.finalized = true;

		// remove any pending metadata changes
		if (this.metadataTimer !== 0) clearTimeout(this.metadataTimer);
		this.metadataTimer = 0;

		if (this.cancelEnumeration !== null) {
			this.cancelEnumeration.cancel();
			this.cancelEnumeration = null;
		}
		this.enumerator = null;

		// disconnect from the file monitor and release it
		this.monitor?.dispose();
		this.monitor = null;

		// Same for the file metadata monitor
		this.metadataMonitor?.dispose();
		this.metadataMonitor = null;

		for (const id of this.volumeSignals.splice(0)) this.volumeMonitor.disconnect(id);

		this.thumbnailer.dispose();

		for (const data of this.addFileDatas) addFileDataFree(data);
		this.addFileDatas.clear();
		for (const data of this.changedFileDatas) changedFileDataFree(data);
		this.changedFileDatas.clear();
		for (const data of this.updatingFileDatas) changedFileDataFree(data);
		this.updatingFileDatas.clear();

		xfconfGPropertyUnbindAll(this);

		// Nothing draws this model's rows any more, so every lease goes now.
		for (const icon of this.icons.values()) {
			icon.setRetireSink(null);
			icon.releaseImages();
		}
		for (const icon of this.retired.splice(0)) icon.release?.();

		this.volumeIcons.clear();
		this.reloadRemovedIcons.clear();
		this.icons.clear();
		super.dispose();
		for (const resolve of this.waiters.splice(0)) resolve();
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_get_value
	// A string iter is a model key. position overrides the icon's own
	// row and column, for callers that keep positions outside the icon.
	override getValue(iter: string, column: number, position?: { row: number; col: number }): unknown {
		const icon = this.getIcon(iter);
		if (!icon) return undefined;

		switch (column) {
			case XfdesktopIconViewModelColumn.Image:
				return icon.getGicon();

			case XfdesktopIconViewModelColumn.ImageOpacity:
				return icon.getOpacity();

			case XfdesktopIconViewModelColumn.Label:
				return icon.peekLabel() ?? undefined;

			case XfdesktopIconViewModelColumn.Row:
				if (position) return position.row;
				return icon.getPosition()?.row ?? -1;

			case XfdesktopIconViewModelColumn.Col:
				if (position) return position.col;
				return icon.getPosition()?.col ?? -1;

			case XfdesktopIconViewModelColumn.SortPriority:
				return this.getSortPriority(icon);

			case XfdesktopIconViewModelColumn.TooltipImage:
				return icon.getGicon();

			case XfdesktopIconViewModelColumn.TooltipText:
				return icon.peekTooltip() ?? undefined;

			default:
				console.warn('Invalid XfdesktopWindowIconManager column ' + column);
				return undefined;
		}
	}

	/** The SORT_PRIORITY column. */
	getSortPriority(icon: XfdesktopFileIcon): number {
		if (icon instanceof XfdesktopSpecialFileIcon) return 0;
		if (this.volumeFactory?.isVolumeIcon(icon)) return 1;
		if (icon instanceof XfdesktopRegularFileIcon) {
			if (this.sortFoldersBeforeFiles_) {
				const fileInfo = icon.peekFileInfo();
				return fileInfo?.fileType === 'directory' ? 2 : 3;
			}
			return 2;
		}
		return 4;
	}

	protected override imageUrl(iter: string, _column: number): string | null {
		return this.getIcon(iter)?.url || null;
	}

	protected override sortPriority(iter: string): number {
		const icon = this.getIcon(iter);
		return icon ? this.getSortPriority(icon) : 0;
	}

	// model_item_hash and model_item_equal: the key is the identifier string.
	protected iterForKey(key: string): string {
		return key;
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_item_free
	protected modelItemFree(icon: XfdesktopFileIcon): void {
		for (const id of this.iconSignals.get(icon) ?? []) icon.disconnect(id);
		this.iconSignals.delete(icon);
		icon.dispose();
	}

	// xfdesktop-file-icon-model.c check_create_desktop_folder
	private async checkCreateDesktopFolder(): Promise<boolean> {
		let result = true;

		let info: GFileInfo | null = null;
		try { info = await gFileQueryInfo(this.context, this.folder); } catch { info = null; }

		if (info === null) {
			try {
				await gFileMakeDirectoryWithParents(this.context, this.folder);
			} catch (error) {
				// The desktop-folder-error patch: emit before freeing error2.
				const error2 = new XfdesktopFileIconModelGError(XfdesktopFileIconModelError.CantCreateDesktopFolder, errorMessage(error));
				this.emit('error', error2);
				result = false;
			}
		} else if (info.fileType !== 'directory') {
			const error = new XfdesktopFileIconModelGError(XfdesktopFileIconModelError.DesktopNotFolder,
				'A normal file with the same name already exists. Please delete or rename it.');
			this.emit('error', error);
			result = false;
		}

		return result;
	}

	private keyFor(icon: XfdesktopFileIcon): string {
		return icon.peekIdentifier() ?? icon.peekSortKey() ?? '';
	}

	// xfdesktop-file-icon-model.c add_icon
	private addIcon(icon: XfdesktopFileIcon): void {
		if (!this.volumeFactory?.isVolumeIcon(icon)) {
			const identifier = icon.peekIdentifier();
			if (identifier !== null) this.reloadRemovedIcons.delete(identifier);
		}

		const position = { row: -1, col: -1 };
		const monitor = (this.emit('icon-position-request', icon, position) as XfwMonitorRef | null | undefined) ?? null;
		icon.setMonitor(monitor);
		if (position.row !== -1 && position.col !== -1) icon.setPosition(position.row, position.col);

		const key = this.keyFor(icon);
		icon.setRetireSink(retired => this.retired.push(retired));
		this.iconSignals.set(icon, [
			icon.connect('label-changed', () => this.changed(key)),
			icon.connect('pixbuf-changed', () => this.iconPixbufChanged(key, icon)),
		]);

		const sortKey = icon.peekSortKey();
		if (sortKey !== null) this.icons.set(sortKey, icon);
		this.append(key, icon);
		this.track(this.loadImage(key, icon, false));
	}

	// pixbuf-changed is xfdesktop_icon_view_model_changed; the image the
	// renderer would load again is resolved, then the row changes again.
	private iconPixbufChanged(key: string, icon: XfdesktopFileIcon): void {
		this.changed(key);
		this.track(this.loadImage(key, icon, false));
	}

	private async loadImage(key: string, icon: XfdesktopFileIcon, force: boolean): Promise<void> {
		if (await icon.updateImage(force) && this.getIcon(key) === icon) this.changed(key);
	}

	// xfdesktop-file-icon-model.c remove_icon
	private removeIcon(icon: XfdesktopFileIcon, notify: boolean): void {
		const file = icon.peekFile();
		if (file !== null) {
			const filename = gFileGetPath(file);
			if (filename !== null) this.thumbnailer.dequeueThumbnail(filename);
		}

		if (this.volumeFactory?.isVolumeIcon(icon)) {
			const volume = icon.peekVolume();
			const mount = icon.peekMount();
			if (volume) this.volumeIcons.delete(volume);
			if (mount) this.volumeIcons.delete(mount);
		}

		const sortKey = icon.peekSortKey();
		this.remove(this.keyFor(icon));
		if (sortKey !== null && this.icons.get(sortKey) === icon) this.icons.delete(sortKey);

		if (notify) this.emit('icon-removed', icon);
	}

	// xfdesktop-file-icon-model.c add_special_file_icon
	private addSpecialFileIcon(type: XfdesktopSpecialFileIconType): void {
		const icon = xfdesktopSpecialFileIconNew(type, this.context);
		this.addIcon(icon);
	}

	private requireVolumeFactory(): XfdesktopVolumeIconFactory {
		if (!this.volumeFactory) throw Error('xfdesktop-volume-icon.c is not part of this build');
		return this.volumeFactory;
	}

	// xfdesktop-file-icon-model.c add_volume_icon
	private addVolumeIcon(volume: GVolume): void {
		const icon = this.requireVolumeFactory().newForVolume(volume, this.context);
		this.volumeIcons.set(volume, icon);
		this.addIcon(icon);
	}

	// xfdesktop-file-icon-model.c add_mount_icon
	private addMountIcon(mount: GMount): void {
		const icon = this.requireVolumeFactory().newForMount(mount, this.context);
		this.volumeIcons.set(mount, icon);
		this.addIcon(icon);
	}

	// xfdesktop-file-icon-model.c volume_added
	private volumeAdded(volume: GVolume): void {
		if (!this.volumeIcons.has(volume)) this.addVolumeIcon(volume);
	}

	// xfdesktop-file-icon-model.c volume_removed
	private volumeRemoved(volume: GVolume): void {
		const icon = this.volumeIcons.get(volume);
		if (icon !== undefined) {
			this.volumeIcons.delete(volume);
			this.removeIcon(icon, true);
		}
	}

	// xfdesktop-file-icon-model.c volume_changed
	private volumeChanged(volume: GVolume): void {
		const icon = this.volumeIcons.get(volume);
		if (icon !== undefined) this.changed(this.keyFor(icon));
	}

	// xfdesktop-file-icon-model.c mount_added
	private mountAdded(mount: GMount): void {
		let icon = this.volumeIcons.get(mount);
		if (icon === undefined && !mount.isShadowed()) {
			const volume = mount.getVolume();
			if (volume !== null) {
				icon = this.volumeIcons.get(volume);
				if (icon !== undefined) {
					(icon as XfdesktopVolumeIconLike).mounted(mount);
					this.changed(this.keyFor(icon));
					this.volumeIcons.set(mount, icon);
				}
			} else {
				this.addMountIcon(mount);
			}
		}
	}

	// xfdesktop-file-icon-model.c mount_removed
	private mountRemoved(mount: GMount): void {
		const icon = this.volumeIcons.get(mount);
		if (icon !== undefined) {
			this.volumeIcons.delete(mount);

			const vicon = icon as XfdesktopVolumeIconLike;
			vicon.unmounted();

			if (vicon.peekVolume() === null && vicon.peekMount() === null) this.removeIcon(icon, true);
		}
	}

	// xfdesktop-file-icon-model.c mount_changed
	private mountChanged(mount: GMount): void {
		const icon = this.volumeIcons.get(mount);
		if (icon !== undefined) this.changed(this.keyFor(icon));
	}

	// xfdesktop-file-icon-model.c mount_pre_unmount
	private mountPreUnmount(mount: GMount): void {
		let icon = this.volumeIcons.get(mount);
		if (icon === undefined) {
			const volume = mount.getVolume();
			if (volume !== null) icon = this.volumeIcons.get(volume);
		}

		// XXX: do we need to bother with this?
		if (icon !== undefined) this.changed(this.keyFor(icon));
	}

	// xfdesktop-file-icon-model.c load_removable_media
	private loadRemovableMedia(): void {
		for (const volume of this.volumeMonitor.getVolumes()) this.volumeAdded(volume);
		for (const mount of this.volumeMonitor.getMounts()) this.mountAdded(mount);
	}

	// xfdesktop-file-icon-model.c queue_thumbnail
	private queueThumbnail(icon: XfdesktopRegularFileIcon): void {
		if (this.showThumbnails) {
			const file = icon.peekFile();
			if (file !== null) {
				const path = gFileGetPath(file);
				if (path !== null) this.thumbnailer.queueThumbnail(path, icon.peekFileInfo());
			}
		}
	}

	// xfdesktop-file-icon-model.c add_regular_icon
	// The icon is built first (its constructor reads the file), so callers
	// can build several and add them in order.
	private addRegularIcon(icon: XfdesktopRegularFileIcon, row: number, col: number, _deferIfMissing: boolean): void {
		if (row >= 0 && col >= 0) icon.setPosition(row, col);
		this.addIcon(icon);

		this.queueThumbnail(icon);
	}

	private newRegularIcon(file: GFile, info: GFileInfo): Promise<XfdesktopRegularFileIcon> {
		return xfdesktopRegularFileIconNew(this.context, this.channel, file, info);
	}

	// xfdesktop-file-icon-model.c file_info_loaded_for_add
	private async fileInfoLoadedForAdd(file: GFile, afdata: AddFileData): Promise<void> {
		let info: GFileInfo;
		try {
			info = await gFileQueryInfo(this.context, file, afdata.cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				gMessage('Failed to query file info for new file (' + (gFileGetPath(file) ?? file) + ') on desktop: ' + errorMessage(error));
				this.addFileDatas.delete(afdata);
				addFileDataFree(afdata);
			}
			return;
		}
		const icon = await this.newRegularIcon(file, info);
		if (afdata.cancellable.isCancelled() || this.finalized) {
			icon.dispose();
			return;
		}
		this.addRegularIcon(icon, afdata.row, afdata.col, afdata.deferIfMissing);
		this.addFileDatas.delete(afdata);
		addFileDataFree(afdata);
	}

	// xfdesktop-file-icon-model.c file_info_loaded_for_change
	private async fileInfoLoadedForChange(file: GFile, cfdata: ChangedFileData): Promise<void> {
		let info: GFileInfo;
		try {
			info = await gFileQueryInfo(this.context, file, cfdata.cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				gMessage('Failed to query file info for changed file (' + (gFileGetPath(file) ?? file) + ') on desktop: ' + errorMessage(error));
				this.removeIcon(cfdata.icon, true);
				this.changedFileDatas.delete(cfdata);
				changedFileDataFree(cfdata);
			}
			return;
		}
		await cfdata.icon.updateFileInfo(info);
		if (cfdata.cancellable.isCancelled()) return;
		if (cfdata.icon instanceof XfdesktopRegularFileIcon) this.queueThumbnail(cfdata.icon);

		this.changedFileDatas.delete(cfdata);
		changedFileDataFree(cfdata);
	}

	private lookupIcon(file: GFile): XfdesktopFileIcon | undefined {
		return this.icons.get(XfdesktopFileIcon.sortKeyForFile(file));
	}

	private queryForAdd(file: GFile, afdata: AddFileData): void {
		this.addFileDatas.add(afdata);
		this.track(this.fileInfoLoadedForAdd(file, afdata));
	}

	// xfdesktop-file-icon-model.c file_monitor_changed
	private fileMonitorChanged(file: GFile, otherFile: GFile | null, event: GFileMonitorEvent): void {
		switch (event) {
			case GFileMonitorEvent.Renamed:
			case GFileMonitorEvent.MovedOut: {
				let row = -1, col = -1;

				const icon = this.lookupIcon(file);

				if (icon !== undefined) {
					// Get the old position so we can use it for the new icon
					const position = icon.getPosition();
					if (!position) {
						// Failed to get position... not supported?
						row = col = 0;
					} else {
						row = position.row;
						col = position.col;
					}

					// Remove the old icon
					this.removeIcon(icon, true);
				}

				// In case of MOVED_OUT, other_file will be NULL
				if (otherFile !== null) {
					// Check to see if there's already an other_file represented on
					// the desktop and remove it so there aren't duplicated icons
					// present.
					const movedIcon = this.lookupIcon(otherFile);
					if (movedIcon !== undefined) {
						// Since we're replacing an existing icon, get that location
						// to use instead
						const position = movedIcon.getPosition();
						if (!position) {
							// Failed to get position... not supported?
							row = col = 0;
						} else {
							row = position.row;
							col = position.col;
						}

						this.removeIcon(movedIcon, true);
					}

					// xfdesktop_compare_paths returns g_strcmp0, so TRUE means the
					// parent is a different folder.
					const parent = gFileGetParent(otherFile);
					if ((parent === null ? null : gFileGetPath(parent)) !== gFileGetPath(this.folder)) {
						// Nothing moved, this is actually a delete
					} else {
						this.queryForAdd(otherFile, { cancellable: new GCancellable(), row, col, deferIfMissing: false });
					}
				}
				break;
			}

			case GFileMonitorEvent.AttributeChanged:
			case GFileMonitorEvent.ChangesDoneHint: {
				const icon = this.lookupIcon(file);
				if (icon !== undefined) {
					const cfdata: ChangedFileData = { icon, cancellable: new GCancellable() };
					this.changedFileDatas.add(cfdata);
					this.track(this.fileInfoLoadedForChange(file, cfdata));
				}
				break;
			}

			case GFileMonitorEvent.MovedIn:
			case GFileMonitorEvent.Created:
				if (!gFileEqual(this.folder, file)) {
					// first make sure we don't already have an icon for this path.
					// this seems to be necessary to avoid inconsistencies
					const icon = this.lookupIcon(file);
					if (icon !== undefined) this.removeIcon(icon, true);

					this.queryForAdd(file, { cancellable: new GCancellable(), row: -1, col: -1, deferIfMissing: true });
				}
				break;

			case GFileMonitorEvent.Deleted: {
				const icon = this.lookupIcon(file);
				if (icon !== undefined) {
					const filename = gFileGetPath(file);
					this.thumbnailer.dequeueThumbnail(filename);
					// Always try to remove thumbnail so it doesn't take up
					// space on the user's disk.
					this.thumbnailer.deleteThumbnail(filename);
					this.removeIcon(icon, true);
				} else if (gFileEqual(file, this.folder)) {
					// yes, reload before and after is correct
					this.track((async () => {
						void this.reload();
						await this.checkCreateDesktopFolder();
						void this.reload();
					})());
				}
				break;
			}

			default:
				break;
		}
	}

	// xfdesktop-file-icon-model.c update_file_info_done
	private async updateFileInfoDone(file: GFile, cfdata: ChangedFileData): Promise<void> {
		let info: GFileInfo;
		try {
			info = await gFileQueryInfo(this.context, file, cfdata.cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				gMessage('Failed to update metadata for file ' + (gFileGetPath(file) ?? file) + ': ' + errorMessage(error));
				this.updatingFileDatas.delete(cfdata);
				changedFileDataFree(cfdata);
			}
			return;
		}
		await cfdata.icon.updateFileInfo(info);
		this.updatingFileDatas.delete(cfdata);
		changedFileDataFree(cfdata);
	}

	// xfdesktop-file-icon-model.c update_file_info
	private updateFileInfo(icon: XfdesktopFileIcon): void {
		if (icon instanceof XfdesktopRegularFileIcon || icon instanceof XfdesktopSpecialFileIcon) {
			const file = icon.peekFile();
			if (file === null) return;
			const cfdata: ChangedFileData = { icon, cancellable: new GCancellable() };
			this.updatingFileDatas.add(cfdata);
			this.track(this.updateFileInfoDone(file, cfdata));
		}
	}

	// xfdesktop-file-icon-model.c metadata_update_timer
	private metadataUpdateTimer(): void {
		this.metadataTimer = 0;
		for (const icon of this.icons.values()) this.updateFileInfo(icon);
	}

	// xfdesktop-file-icon-model.c metadata_monitor_changed
	private metadataMonitorChanged(event: GFileMonitorEvent): void {
		if (event === GFileMonitorEvent.Changed) {
			// remove any pending metadata changes
			if (this.metadataTimer !== 0) {
				clearTimeout(this.metadataTimer);
				this.metadataTimer = 0;
			}

			// cool down timer so we don't call this due to multiple file
			// changes at the same time.
			this.metadataTimer = setTimeout(() => this.metadataUpdateTimer(), 5000);
		}
	}

	// xfdesktop-file-icon-model.c enumerator_close_done
	// Nothing to close: the listing is one readdir.
	private enumeratorCloseDone(): void {}

	// xfdesktop-file-icon-model.c file_enumerator_ready
	// xfdesktop-file-icon-model.c enumerator_files_ready
	// The listing is read at once; the files are queried and added in
	// batches of 10, as g_file_enumerator_next_files_async(10) returns them.
	private async fileEnumeratorReady(cancellable: GCancellable): Promise<void> {
		let names: string[];
		try {
			names = await gFileEnumerateChildren(this.context, this.folder, cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				const error2 = new XfdesktopFileIconModelGError(XfdesktopFileIconModelError.FolderListFailed, errorMessage(error));
				this.emit('error', error2);
			}
			return;
		}
		if (cancellable.isCancelled()) return;
		this.enumerator = names;

		// A guest readdir never repeats a name; a repeated one would add a
		// second row under the same key.
		const unique = [...new Set(names)];
		let pendingError: unknown = null;
		for (let start = 0; ; start += 10) {
			const batch = pendingError === null ? unique.slice(start, start + 10) : [];
			const infos: [GFile, GFileInfo][] = [];
			const queried = await Promise.all(batch.map(async name => {
				const file = gFileGetChild(this.folder, name);
				try {
					return { file, info: await gFileQueryInfo(this.context, file, cancellable), error: null as unknown };
				} catch (error) {
					return { file, info: null as GFileInfo | null, error };
				}
			}));
			if (cancellable.isCancelled()) return;
			for (const entry of queried) {
				if (entry.error !== null) {
					if (gErrorMatches(entry.error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) return;
					// GLocalFileEnumerator skips a file removed between readdir
					// and stat; any other error ends the listing.
					if (gErrorMatches(entry.error, G_IO_ERROR, G_IO_ERROR_NOT_FOUND)) continue;
					pendingError = entry.error;
					break;
				}
				if (entry.info !== null) infos.push([entry.file, entry.info]);
			}

			if (infos.length === 0 && (pendingError !== null || start >= unique.length)) {
				this.enumeratorCloseDone();
				this.enumerator = null;

				if (pendingError !== null) {
					const error2 = new XfdesktopFileIconModelGError(XfdesktopFileIconModelError.FolderListFailed, errorMessage(pendingError));
					this.emit('error', error2);
				} else {
					if (this.monitor === null) {
						this.monitor = gFileMonitor(this.context, this.folder, true);
						this.monitor?.connect('changed', (_monitor, file: GFile, otherFile: GFile | null, event: GFileMonitorEvent) =>
							this.fileMonitorChanged(file, otherFile, event));
					}

					// initialize the metadata watching the gvfs files since it doesn't
					// send notification messages when monitored files change
					if (this.metadataMonitor === null) {
						const location = await xfceResourceLookupData(this.context, 'gvfs-metadata/');
						if (cancellable.isCancelled()) return;
						if (location !== null && this.metadataMonitor === null) {
							this.metadataMonitor = gFileMonitor(this.context, location, false);
							this.metadataMonitor?.connect('changed', (_monitor, _file: GFile, _other: GFile | null, event: GFileMonitorEvent) =>
								this.metadataMonitorChanged(event));
						}
					}

					for (const oldIcon of this.reloadRemovedIcons.values()) this.emit('icon-removed', oldIcon);
					this.reloadRemovedIcons.clear();

					this.emit('ready');
				}
				return;
			}

			const icons = await Promise.all(infos.map(([file, info]) => this.newRegularIcon(file, info)));
			if (cancellable.isCancelled() || this.finalized) {
				for (const icon of icons) icon.dispose();
				return;
			}
			for (const icon of icons) this.addRegularIcon(icon, -1, -1, true);
		}
	}

	// xfdesktop-file-icon-model.c thumbnail_ready
	private thumbnailReady(srcfile: string, thumbnail: XfdesktopThumbnailFile): void {
		const icon = this.lookupIcon(srcfile);
		if (icon !== undefined) icon.setThumbnailFile(thumbnail);
		else thumbnail.release?.();
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_set_show_thumbnails
	private xfdesktopFileIconModelSetShowThumbnails(show: boolean): void {
		if (this.showThumbnails !== show) {
			this.showThumbnails = show;

			for (const icon of this.icons.values()) {
				if (icon instanceof XfdesktopRegularFileIcon) {
					if (show) this.queueThumbnail(icon);
					else icon.deleteThumbnail();
				}
			}
		}
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_get_icon
	// An iter is the icon's model key, so the worker's ids work as iters.
	getIcon(iter: string): XfdesktopFileIcon | undefined {
		return this.getModelItem(iter) ?? undefined;
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_get_icon_for_file
	getIconForFile(file: GFile): XfdesktopFileIcon | undefined {
		return this.icons.get(XfdesktopFileIcon.sortKeyForFile(file));
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_get_icon_iter
	// Returns the icon's iter, or undefined where upstream returns FALSE.
	getIconIter(icon: XfdesktopFileIcon): string | undefined {
		const iter = this.getIterForKey(this.keyFor(icon));
		if (iter === null || this.getIcon(iter) !== icon) return undefined;
		return iter;
	}

	// xfdesktop-file-icon-model.c xfdesktop_file_icon_model_reload
	// Resolves when this reload's enumeration has finished or was cancelled.
	reload(): Promise<void> {
		if (this.finalized) return Promise.resolve();
		this.started = true;

		if (this.cancelEnumeration !== null) this.cancelEnumeration.cancel();
		const cancellable = new GCancellable();
		this.cancelEnumeration = cancellable;
		// The guest MIME database may have changed since the last listing.
		contextMimeReset(this.context);

		for (const icon of [...this.icons.values()]) {
			if (!this.volumeFactory?.isVolumeIcon(icon)) {
				const identifier = icon.peekIdentifier();
				if (identifier !== null) this.reloadRemovedIcons.set(identifier, icon);
			}

			// Reload only replaces model objects; defer removal notification until
			// the replacement enumeration shows which identifiers did not return.
			this.removeIcon(icon, false);
		}
		if (this.icons.size !== 0) throw Error('g_assert: icons is empty');
		if (this.volumeIcons.size !== 0) throw Error('g_assert: volume_icons is empty');

		this.clear();

		const work = (async () => {
			if (!(await this.checkCreateDesktopFolder()) || cancellable.isCancelled() || this.finalized) return;
			this.enumerator = null;
			this.context.hierarchy = await contextMimeHierarchy(this.context);
			if (cancellable.isCancelled() || this.finalized) return;

			for (let i = 0; i <= XfdesktopSpecialFileIconType.Trash; ++i) this.addSpecialFileIcon(i);

			this.loadRemovableMedia();

			await this.fileEnumeratorReady(cancellable);
		})();
		this.track(work);
		return work;
	}

	// Port lifecycle: async work is tracked so the worker hears about a
	// change once, after the model has settled.

	private track(work: Promise<unknown>): void {
		this.pendingWork++;
		void work.catch(error => {
			if (this.finalized) return;
			try {
				if (this.reportError) this.reportError(error);
				else console.warn(error);
			} catch (reported) {
				console.warn(reported);
			}
		}).finally(() => {
			this.pendingWork--;
			this.queueFlush();
		});
	}

	private markDirty(): void {
		this.dirty = true;
		this.queueFlush();
	}

	private queueFlush(): void {
		if (this.flushQueued) return;
		this.flushQueued = true;
		queueMicrotask(() => {
			this.flushQueued = false;
			if (this.pendingWork !== 0) return;
			if (this.dirty && !this.finalized) {
				this.dirty = false;
				this.changedCallback?.();
			}
			if (this.pendingWork === 0) for (const resolve of this.waiters.splice(0)) resolve();
		});
	}

	/** Resolves once no query, image load or monitor diff is running. */
	async settled(): Promise<void> {
		while (this.pendingWork !== 0 && !this.finalized) {
			await new Promise<void>(resolve => this.waiters.push(resolve));
		}
	}

	/** The worker's start: the first reload, then the settled model. */
	async start(): Promise<void> {
		void this.reload();
		await this.settled();
	}

	/**
	 * The worker's "something on disk or in the theme changed" hint. The
	 * GFileMonitor diff picks up file changes without dropping rows, which
	 * a full reload would do; images are resolved again for a new theme.
	 * xfdesktop --reload is reload().
	 */
	scheduleReload(): void {
		if (this.finalized || !this.started) return;
		if (this.monitor === null) {
			void this.reload();
			return;
		}
		this.monitor.rescan();
		for (const icon of this.icons.values()) this.track(this.loadImage(this.keyFor(icon), icon, true));
	}

	/** Icon size, scale and thumbnails as the worker reads them from xfconf. */
	setIconSettings(size: number, scale: number, thumbnails: boolean): void {
		if (size !== this.context.size || scale !== this.context.scale) {
			this.context.size = size;
			this.context.scale = scale;
			for (const icon of this.icons.values()) this.track(this.loadImage(this.keyFor(icon), icon, true));
		}
		this.setProperty('show-thumbnails', thumbnails);
	}

	get sortFoldersBeforeFiles(): boolean {
		return this.sortFoldersBeforeFiles_;
	}

	set sortFoldersBeforeFiles(value: boolean) {
		this.setProperty('sort-folders-before-files', value);
	}

	/** Rows in model order; sort orders them as Arrange Icons does. */
	getIcons(sort = false): XfdesktopFileIcon[] {
		const icons = this.keys().flatMap(key => {
			const icon = this.getIcon(key);
			return icon ? [icon] : [];
		});
		if (!sort) return icons;
		return icons.sort((a, b) => this.getSortPriority(a) - this.getSortPriority(b) || compareIconLabels(a.label, b.label));
	}

	/** Leases removed or replaced since the last call; release after the view stops showing them. */
	takeRetired(): DesktopFileIcon[] {
		return this.retired.splice(0);
	}
}
