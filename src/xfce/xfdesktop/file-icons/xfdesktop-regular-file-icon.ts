// xfdesktop src/xfdesktop-regular-file-icon.c, 37729c47.
// Copyright (c) 2006-2009,2022-2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Upstream reads the file synchronously in constructed, get_gicon and
// peek_tooltip (display name, desktop entry, folder cover, statfs). Here
// those reads run in the awaited constructor step (xfdesktopRegularFileIconNew)
// and in prepareGicon, and the vfuncs answer from what they read.
// Out of scope: xfdesktop_regular_file_icon_tfi_init (HAVE_THUNARX).
import type { FileInfo, PlatformServices, XfconfChannel } from '../../../vgtk/platform/index.ts';
import { formatTimeForDisplay, getDisplayName, keyFileString, parseKeyFile, type ContentTypeHierarchy } from '../file-utils.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbindAll } from '../common/xfconf-binding.ts';
import type { XfdesktopThumbnailFile } from '../xfdesktop-icon.ts';
import {
	XfdesktopFileIcon, formatFileSize, isDesktopFileInfo, type XfdesktopFileIconContext,
} from './xfdesktop-file-icon.ts';
import {
	fileInfoFromStat, gEmblemedIconAddEmblem, gEmblemedIconNew, gFileGetBasename, gFileGetParent, gFileGetPath,
	gFileGetUri, gFileIconNew, gFileMonitor, gFileQueryFilesystemInfo, gFileQueryInfo, gFileTestIsRegular,
	gThemedIconNew, loadMimeHierarchy, xdgDataDirs, xfceResourceLookupData,
	GFileMonitorEvent, type GFile, type GFileInfo, type GFileMonitor, type GIcon, type IconFilesystemInfo, type XfdesktopImage,
} from './gio.ts';
import { readXfceRc } from './xfce-rc.ts';

const EMBLEM_UNREADABLE = 'emblem-unreadable';
const EMBLEM_READONLY = 'emblem-readonly';
const EMBLEM_SYMLINK = 'emblem-symbolic-link';

// xfdesktop-common.h
const DESKTOP_ICONS_SHOW_THUMBNAILS = '/desktop-icons/show-thumbnails';
const DESKTOP_ICONS_SHOW_EMBLEMS = '/desktop-icons/show-emblems';
const DESKTOP_ICONS_SHOW_USER_ASSIGNED_EMBLEM = '/desktop-icons/show-user-assigned-emblem';
const DESKTOP_ICONS_SHOW_UNREADABLE_EMBLEM = '/desktop-icons/show-unreadable-emblem';
const DESKTOP_ICONS_SHOW_READONLY_EMBLEM = '/desktop-icons/show-readonly-emblem';
const DESKTOP_ICONS_SHOW_SYMLINK_EMBLEM = '/desktop-icons/show-symlink-emblem';

// So much for standards
const folderIconNames = [
	'Folder.jpg',
	'folder.jpg',
	'Folder.JPG',
	'folder.JPG',
	'folder.jpeg',
	'folder.JPEG',
	'Folder.JPEG',
	'Folder.jpeg',
	'Cover.jpg',
	'cover.jpg',
	'Cover.jpeg',
	'cover.jpeg',
	'albumart.jpg',
	'albumart.jpeg',
	'fanart.jpg',
	'Fanart.jpg',
	'fanart.JPG',
	'Fanart.JPG',
	'FANART.JPG',
	'FANART.jpg',
];

function locale(env: Readonly<Record<string, string | undefined>>): string {
	return env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
}

export function readDesktopRc(contents: Uint8Array, locale: string, language?: string): Map<string, string> {
	return readXfceRc(contents, locale, language).get('Desktop Entry') ?? new Map();
}

/** xfce_rc_simple_open on the file, or null when it cannot be read. */
async function openDesktopRc(services: PlatformServices, file: GFile): Promise<Map<string, string> | null> {
	const path = gFileGetPath(file);
	if (path === null) return null;
	try {
		const env = services.env ?? {};
		return readDesktopRc(await services.fs.readFile(path), locale(env), env.LANGUAGE);
	} catch {
		return null;
	}
}

// xfdesktop-regular-file-icon.c is_desktop_file_hidden, after the XfceRc
// open: Xfce session matching uses literal semicolon boundaries.
export function isDesktopFileHidden(fields: Map<string, string> | null | undefined): boolean {
	let isHidden = false;
	if (fields) {
		const hidden = fields.get('Hidden');
		if (hidden !== undefined && ['true', 'on', 'yes'].includes(hidden.toLowerCase())) {
			isHidden = true;
		} else {
			const only = fields.get('OnlyShowIn');
			const not = fields.get('NotShowIn');
			if (only !== undefined && !only.startsWith('XFCE;') && !only.includes(';XFCE;')) {
				isHidden = true;
			} else if (not !== undefined && (not.startsWith('XFCE;') || not.includes(';XFCE;'))) {
				isHidden = true;
			}
		}
	}
	return isHidden;
}

/** is_file_hidden over a guest stat and an already read entry. */
export function isFileHidden(name: string, info: FileInfo, fields?: Map<string, string>): boolean {
	return (info.hidden ?? name.startsWith('.')) || name.endsWith('~')
		|| ((info.mimeType === 'application/x-desktop' || name.endsWith('.desktop')) && isDesktopFileHidden(fields));
}

// The desktop-file test that is_file_hidden and peek_tooltip share.
function isDesktopFileForTooltip(file: GFile, info: GFileInfo): boolean {
	return info.contentType === 'application/x-desktop' || gFileGetUri(file).endsWith('.desktop');
}

// xfdesktop-regular-file-icon.c is_desktop_file_hidden
async function isDesktopFileHiddenForFile(services: PlatformServices, file: GFile): Promise<boolean> {
	return isDesktopFileHidden(await openDesktopRc(services, file));
}

// xfdesktop-regular-file-icon.c is_file_hidden
async function isFileHiddenForFile(services: PlatformServices, file: GFile, info: GFileInfo): Promise<boolean> {
	if (info.isHidden || info.isBackup) return true;
	const isDesktopFile = isDesktopFileForTooltip(file, info);
	return isDesktopFile && await isDesktopFileHiddenForFile(services, file);
}

// gdk_pixbuf_get_file_info succeeds when a loader recognises the header.
function isImageHeader(bytes: Uint8Array): boolean {
	const starts = (...sig: number[]) => sig.every((value, i) => bytes[i] === value);
	return starts(0xff, 0xd8, 0xff) || starts(0x89, 0x50, 0x4e, 0x47) || starts(0x47, 0x49, 0x46, 0x38)
		|| starts(0x42, 0x4d) || (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45)
		|| starts(0x49, 0x49, 0x2a, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2a);
}

// xfdesktop-regular-file-icon.c xfdesktop_check_file_is_valid
async function xfdesktopCheckFileIsValid(services: PlatformServices, folder: string, file: string): Promise<string | null> {
	let path: string | null = folder + '/' + file;
	try {
		if (!(await gFileTestIsRegular({ services }, path)) || !isImageHeader(await services.fs.readFile(path))) path = null;
	} catch {
		path = null;
	}
	return path;
}

// xfdesktop-regular-file-icon.c is_folder_icon
function isFolderIcon(file: GFile | null): boolean {
	if (file !== null) {
		const filename = gFileGetBasename(file);
		return folderIconNames.includes(filename);
	}
	return false;
}

/** A desktop entry Icon= value resolved as GIcon, with the image the lookup found. */
interface DesktopIcon {
	gicon: GIcon;
	image?: XfdesktopImage;
}

// xfdesktop-regular-file-icon.c xfdesktop_load_icon_from_desktop_file,
// from the Icon= value on. gtk_icon_theme_has_icon and lookup_by_gicon are
// IconLookup.lookup; a relative name is not tested as a file because the
// worker has no current directory.
async function loadIconFromDesktopIconName(
	iconName: string, services: Pick<PlatformServices, 'icons' | 'fs'> & { env?: PlatformServices['env'] },
	size: number, scale: number, dataDirs: readonly string[],
): Promise<DesktopIcon | null> {
	let gicon: GIcon | null = null;
	let image: XfdesktopImage | undefined;
	let isPixmaps = false;

	// icon_name is an absolute path, create it as a file icon
	if (iconName.startsWith('/') && await gFileTestIsRegular({ services: services as PlatformServices }, iconName)) {
		gicon = gFileIconNew(iconName);
	}

	// Support web-origin icon URLs written by vibeOS desktop launchers.
	if (gicon === null && /^\/(?:icons|tango|electron-apps|appfiles)\//.test(iconName)) {
		gicon = { kind: 'url', url: iconName, path: iconName };
		image = { url: iconName, source: iconName };
	}

	// check if the icon theme includes the icon name as-is
	if (gicon === null) {
		const found = await services.icons.lookup(iconName, size, scale);
		if (found) {
			gicon = gThemedIconNew(iconName);
			image = { url: found.url, source: iconName };
		}
	}

	// drop any suffix (e.g. '.png') from the icon name and try to load that
	if (gicon === null) {
		const dot = iconName.lastIndexOf('.');
		let p: string | null = dot < 0 ? null : iconName.slice(dot);
		if (!(p === '.png' || p === '.xpm' || p === '.svg')) p = null;
		const tmpName = p !== null ? iconName.slice(0, dot) : iconName;

		if (tmpName) gicon = gThemedIconNew(tmpName);

		// check if icon file exists
		if (gicon !== null) {
			const iconInfo = await services.icons.lookup(tmpName, size, scale);
			if (iconInfo) {
				// check if icon is located in pixmaps folder
				isPixmaps = iconInfo.path?.includes('pixmaps') ?? false;
				image = { url: iconInfo.url, source: tmpName };
			} else {
				// icon not found
				gicon = null;
			}
		}
	}

	// maybe it points to a file in the pixmaps folder
	if (gicon === null || isPixmaps) {
		const filename = 'pixmaps/' + iconName.replace(/^\/+/, '');
		const tmpName = await resourceLookup(services, dataDirs, filename);
		if (tmpName) {
			gicon = gFileIconNew(tmpName);
			image = undefined;
		}
	}

	return gicon === null ? null : { gicon, image };
}

// xfce_resource_lookup(XFCE_RESOURCE_DATA, name) over explicit data dirs.
async function resourceLookup(services: Pick<PlatformServices, 'fs'>, dataDirs: readonly string[], name: string): Promise<string | null> {
	for (const dir of dataDirs) {
		const path = dir + '/' + name;
		if (await gFileTestIsRegular({ services: services as PlatformServices }, path)) return path;
	}
	return null;
}

interface IconImage {
	url: string;
	release?: () => void;
}

/**
 * The image xfdesktop_load_icon_from_desktop_file selects for an Icon=
 * value: file, exact theme name, stripped theme name, then pixmaps.
 */
export async function loadDesktopFileIcon(
	name: string, services: PlatformServices, size: number, scale: number, dataDirs: readonly string[],
): Promise<IconImage | undefined> {
	const result = await loadIconFromDesktopIconName(name, services, size, scale, dataDirs);
	if (!result) return undefined;
	if (result.image) return result.image;
	if (result.gicon.kind === 'file') {
		const opened = await services.fs.openUrl(result.gicon.path);
		return { url: opened.url, release: () => services.fs.releaseUrl(opened.releaseId) };
	}
	return undefined;
}

export class XfdesktopRegularFileIcon extends XfdesktopFileIcon {
	private readonly channel: XfconfChannel | null;
	private readonly file: GFile;
	private fileInfo: GFileInfo;

	private displayName: string | null = null;
	private tooltip_: string | null = null;
	private filesystemInfo_: IconFilesystemInfo | null = null;
	private thumbnailFile: XfdesktopThumbnailFile | null = null;
	private monitor: GFileMonitor | null = null;
	private showThumbnails = true;
	private showEmblems = true;
	private showUserAssignedEmblem = true;
	private showUnreadableEmblem = true;
	private showReadonlyEmblem = true;
	private showSymlinkEmblem = true;
	private isHidden = false;

	// Upstream reads these from the file whenever it needs them.
	private desktopComment: string | null = null;
	private desktopIcon: DesktopIcon | null = null;
	private folderIconLocation: string | null = null;
	private parentCanWrite = false;

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_class_init
	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_init
	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_set_property
	// The construct-only properties are the constructor arguments; the six
	// booleans default to TRUE and their notify handling is propertyChanged.
	constructor(context: XfdesktopFileIconContext, channel: XfconfChannel | null, file: GFile, fileInfo: GFileInfo) {
		super(context, {
			'show-thumbnails': true, 'show-emblems': true, 'show-user-assigned-emblem': true,
			'show-unreadable-emblem': true, 'show-readonly-emblem': true, 'show-symlink-emblem': true,
		});
		this.channel = channel;
		this.file = file;
		this.fileInfo = fileInfo;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_constructed
	async constructed(): Promise<void> {
		const env = this.services.env ?? {};
		const path = gFileGetPath(this.file);
		let cachedBytes: Promise<Uint8Array> | null = null;
		const readCached = (file: string): Promise<Uint8Array> => {
			if (path !== null && file === path) {
				cachedBytes ??= this.services.fs.readFile(path);
				return cachedBytes;
			}
			return this.services.fs.readFile(file);
		};
		const isDesktop = isDesktopFileForTooltip(this.file, this.fileInfo);
		const readRc = async (): Promise<Map<string, string> | null> => {
			if (!isDesktop || path === null) return null;
			try { return readDesktopRc(await readCached(path), locale(env), env.LANGUAGE); }
			catch { return null; }
		};

		const [displayName, filesystemInfo, rcfile, parentCanWrite] = await Promise.all([
			getDisplayName(path ?? this.file, {
				...this.fileInfo.raw, name: this.fileInfo.name, displayName: this.fileInfo.displayName, mimeType: this.fileInfo.contentType,
			}, readCached, locale(env), env.LANGUAGE),
			this.queryFilesystemInfo(),
			readRc(),
			this.canWriteParent(),
		]);
		this.displayName = displayName;
		this.filesystemInfo_ = filesystemInfo;
		this.isHidden = this.fileInfo.isHidden || this.fileInfo.isBackup || (isDesktop && isDesktopFileHidden(rcfile));
		this.desktopComment = rcfile?.get('Comment') ?? null;
		this.parentCanWrite = parentCanWrite;

		if (this.fileInfo.fileType === 'directory') {
			this.monitor = gFileMonitor(this.context, this.file, true);
			this.monitor?.connect('changed', (_monitor, file: GFile, otherFile: GFile | null, event: GFileMonitorEvent) =>
				void this.cbFolderContentsChanged(file, otherFile, event));
		}

		if (this.channel) {
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_THUMBNAILS, 'boolean', this, 'show-thumbnails');
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_EMBLEMS, 'boolean', this, 'show-emblems');
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_USER_ASSIGNED_EMBLEM, 'boolean', this, 'show-user-assigned-emblem');
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_UNREADABLE_EMBLEM, 'boolean', this, 'show-unreadable-emblem');
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_READONLY_EMBLEM, 'boolean', this, 'show-readonly-emblem');
			xfconfGPropertyBind(this.channel, DESKTOP_ICONS_SHOW_SYMLINK_EMBLEM, 'boolean', this, 'show-symlink-emblem');
		}
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_get_display_name
	private async getDisplayName(): Promise<string> {
		const env = this.services.env ?? {};
		const path = gFileGetPath(this.file) ?? this.file;
		return getDisplayName(path, {
			...this.fileInfo.raw, name: this.fileInfo.name, displayName: this.fileInfo.displayName, mimeType: this.fileInfo.contentType,
		}, file => this.services.fs.readFile(file), locale(env), env.LANGUAGE);
	}

	private async queryFilesystemInfo(): Promise<IconFilesystemInfo | null> {
		try { return await gFileQueryFilesystemInfo(this.context, this.file); }
		catch { return null; }
	}

	// The synchronous reads of peek_tooltip and can_write_parent.
	private async loadFileData(): Promise<void> {
		this.desktopComment = null;
		if (isDesktopFileForTooltip(this.file, this.fileInfo)) {
			const rcfile = await openDesktopRc(this.services, this.file);
			this.desktopComment = rcfile?.get('Comment') ?? null;
		}
		this.parentCanWrite = await this.canWriteParent();
	}

	// get_gicon's synchronous reads: the desktop entry icon, the folder cover.
	protected override async prepareGicon(): Promise<void> {
		if (isDesktopFileInfo(this.fileInfo)) {
			this.desktopIcon = await this.xfdesktopLoadIconFromDesktopFile();
		} else if (this.fileInfo.fileType === 'directory' && this.showThumbnails) {
			this.folderIconLocation = await this.xfdesktopLoadIconLocationFromFolder();
		}
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_set_property
	protected override propertyChanged(name: string, value: unknown): void {
		const flag = value === true;
		switch (name) {
			case 'show-thumbnails':
				if (this.showThumbnails !== flag) {
					this.showThumbnails = flag;
					this.invalidateIcon();
					this.pixbufChanged();
				}
				return;
			case 'show-emblems':
			case 'show-user-assigned-emblem':
			case 'show-unreadable-emblem':
			case 'show-readonly-emblem':
			case 'show-symlink-emblem': {
				const current = name === 'show-emblems' ? this.showEmblems
					: name === 'show-user-assigned-emblem' ? this.showUserAssignedEmblem
					: name === 'show-unreadable-emblem' ? this.showUnreadableEmblem
					: name === 'show-readonly-emblem' ? this.showReadonlyEmblem : this.showSymlinkEmblem;
				if (current !== flag) {
					if (name === 'show-emblems') this.showEmblems = flag;
					else if (name === 'show-user-assigned-emblem') this.showUserAssignedEmblem = flag;
					else if (name === 'show-unreadable-emblem') this.showUnreadableEmblem = flag;
					else if (name === 'show-readonly-emblem') this.showReadonlyEmblem = flag;
					else this.showSymlinkEmblem = flag;
					this.invalidateIcon();
					this.pixbufChanged();
				}
				return;
			}
		}
		super.propertyChanged(name, value);
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_get_property
	// The GObject property store answers getProperty for the six booleans;
	// the construct-only values are the readonly fields.

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_finalize
	override dispose(): void {
		if (this.iconDisposed) return;
		xfconfGPropertyUnbindAll(this);
		this.monitor?.dispose();
		this.monitor = null;
		this.retireThumbnail(this.thumbnailFile);
		this.thumbnailFile = null;
		this.tooltip_ = null;
		super.dispose();
	}

	protected override releaseThumbnailNow(): void {
		const file = this.thumbnailFile;
		this.thumbnailFile = null;
		file?.release?.();
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_delete_thumbnail_file
	protected override deleteThumbnailFileImpl(): void {
		this.retireThumbnail(this.thumbnailFile);
		this.thumbnailFile = null;

		this.invalidateIcon();

		this.pixbufChanged();
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_set_thumbnail_file
	protected override setThumbnailFileImpl(file: XfdesktopThumbnailFile | null): void {
		if (this.thumbnailFile && this.thumbnailFile !== file) this.retireThumbnail(this.thumbnailFile);

		this.thumbnailFile = file;

		this.invalidateIcon();

		this.pixbufChanged();
	}

	// xfdesktop-regular-file-icon.c xfdesktop_load_icon_location_from_folder
	private async xfdesktopLoadIconLocationFromFolder(): Promise<string | null> {
		const iconFile = gFileGetPath(this.file);
		if (iconFile === null) return null;
		let path: string | null = null;
		for (const name of folderIconNames) {
			path = await xfdesktopCheckFileIsValid(this.services, iconFile, name);
			if (path !== null) break;
		}
		// the file *should* already be a thumbnail
		return path;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_load_icon_from_desktop_file
	private async xfdesktopLoadIconFromDesktopFile(): Promise<DesktopIcon | null> {
		const path = gFileGetPath(this.file);
		if (path === null) return null;
		// try to load the file into memory
		let contents: Uint8Array;
		try { contents = await this.services.fs.readFile(path); }
		catch { return null; }
		// try to parse the key file and determine the custom icon name
		let iconName: string | undefined;
		try { iconName = keyFileString(parseKeyFile(contents).get('Desktop Entry'), 'Icon'); }
		catch { return null; }
		// No icon name in the desktop file
		if (iconName === undefined) return null;
		const env = this.services.env ?? {};
		return loadIconFromDesktopIconName(iconName, this.services, this.context.size, this.context.scale, xdgDataDirs({ ...env, HOME: env.HOME ?? this.context.home }));
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_get_gicon
	protected getGiconImpl(): GIcon | null {
		let baseGicon: GIcon | null = null;
		let gicon: GIcon | null = null;

		// Try to load the icon referenced in the .desktop file
		if (isDesktopFileInfo(this.fileInfo)) {
			baseGicon = this.desktopIcon?.gicon ?? null;
		} else if (this.fileInfo.fileType === 'directory') {
			// Try to load a thumbnail from the standard folder image locations
			let thumbnailFile: string | null = null;

			if (this.showThumbnails) thumbnailFile = this.folderIconLocation;

			if (thumbnailFile) {
				// If there's a folder thumbnail, use it
				if (this.thumbnailFile?.path !== thumbnailFile) {
					this.retireThumbnail(this.thumbnailFile);
					this.thumbnailFile = { path: thumbnailFile };
				}
				baseGicon = gFileIconNew(thumbnailFile);
			}
		} else {
			// If we have a thumbnail then they are enabled, use it.
			if (this.thumbnailFile) {
				const mimetype = this.fileInfo.contentType;

				// Don't use thumbnails for svg, use the file itself
				if (mimetype === 'image/svg+xml') baseGicon = gFileIconNew(gFileGetPath(this.file) ?? this.file);
				else if (this.thumbnailFile.url !== undefined) baseGicon = { kind: 'url', url: this.thumbnailFile.url, path: this.thumbnailFile.path };
				else baseGicon = gFileIconNew(this.thumbnailFile.path);
			}
		}

		// If we still don't have an icon, use the default
		if (baseGicon === null) baseGicon = this.fileInfo.icon;

		// Add emblems
		if (!this.showEmblems) {
			gicon = baseGicon;
		} else {
			let emblemed: (GIcon & { kind: 'emblemed' }) | null;
			// Add any user set emblems
			if (this.showUserAssignedEmblem) {
				emblemed = this.addEmblems(baseGicon);
			} else {
				// needed in case automatic emblems are added below
				emblemed = baseGicon === null ? null : gEmblemedIconNew(baseGicon);
			}
			gicon = emblemed;
			if (emblemed !== null) {
				// load the unreadable emblem if necessary
				if (!this.fileInfo.canRead) {
					if (this.showUnreadableEmblem) gEmblemedIconAddEmblem(emblemed, gThemedIconNew(EMBLEM_UNREADABLE));
				} else if (!this.fileInfo.canWrite) {
					// load the read only emblem if necessary
					if (this.showReadonlyEmblem) gEmblemedIconAddEmblem(emblemed, gThemedIconNew(EMBLEM_READONLY));
				}

				// load the symlink emblem if necessary
				if (this.showSymlinkEmblem && this.fileInfo.isSymlink) {
					gEmblemedIconAddEmblem(emblemed, gThemedIconNew(EMBLEM_SYMLINK));
				}
			}
		}

		return gicon;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_peek_label
	protected peekLabelImpl(): string | null {
		return this.displayName;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_peek_tooltip
	protected override peekTooltipImpl(): string | null {
		if (!this.tooltip_) {
			const info = this.peekFileInfo();
			if (!info) return null;

			const isDesktopFile = isDesktopFileForTooltip(this.file, info);

			const description = info.description;

			const sizeString = formatFileSize(info.size);

			const timeString = formatTimeForDisplay(info.mtime);

			this.tooltip_ = 'Name: ' + this.displayName + '\nType: ' + description + '\nSize: ' + sizeString + '\nLast modified: ' + timeString;

			// Extract the Comment entry from the .desktop file
			if (isDesktopFile) {
				const comment = this.desktopComment;
				// Prepend the comment to the tooltip
				if (comment !== null && comment !== '') this.tooltip_ = comment + '\n' + this.tooltip_;
			}
		}
		return this.tooltip_;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_can_write_parent
	// Queried when the file info is loaded; the vfuncs return the result.
	private async canWriteParent(): Promise<boolean> {
		const parentFile = gFileGetParent(this.file);
		if (!parentFile) return false;
		let parentInfo: GFileInfo;
		try { parentInfo = await gFileQueryInfo(this.context, parentFile); }
		catch { return false; }
		return parentInfo.canWrite;
	}

	protected override canRenameFileImpl(): boolean {
		return this.parentCanWrite;
	}

	protected override canDeleteFileImpl(): boolean {
		return this.parentCanWrite;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_is_hidden_file
	protected override isHiddenFileImpl(): boolean {
		return this.isHidden;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_peek_file_info
	protected override peekFileInfoImpl(): GFileInfo | null {
		return this.fileInfo;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_peek_filesystem_info
	protected override peekFilesystemInfoImpl(): IconFilesystemInfo | null {
		return this.filesystemInfo_;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_peek_file
	protected override peekFileImpl(): GFile | null {
		return this.file;
	}

	// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_update_file_info
	protected override async updateFileInfoImpl(info: GFileInfo): Promise<void> {
		// release the old file info
		this.fileInfo = info;

		this.filesystemInfo_ = await this.queryFilesystemInfo();
		if (this.iconDisposed) return;

		// get both, old and new display name
		const oldDisplayName = this.displayName;
		const newDisplayName = await this.getDisplayName();
		await this.loadFileData();
		if (this.iconDisposed) return;

		// check whether the display name has changed with the info update
		if (oldDisplayName !== newDisplayName) {
			// replace the display name
			this.displayName = newDisplayName;

			// notify listeners of the label change
			this.labelChanged();
		}

		// invalidate the tooltip
		this.tooltip_ = null;

		// not really easy to check if this changed or not, so just invalidate it
		this.invalidateIcon();
		this.pixbufChanged();
	}

	// xfdesktop-regular-file-icon.c cb_folder_contents_changed
	private async cbFolderContentsChanged(file: GFile, otherFile: GFile | null, event: GFileMonitorEvent): Promise<void> {
		// not showing thumbnails
		if (!this.showThumbnails) return;

		let reloadIcon: boolean;
		switch (event) {
			case GFileMonitorEvent.Created:
			case GFileMonitorEvent.ChangesDoneHint:
			case GFileMonitorEvent.Deleted:
				reloadIcon = isFolderIcon(file);
				break;

			case GFileMonitorEvent.Moved:
			case GFileMonitorEvent.MovedIn:
			case GFileMonitorEvent.MovedOut:
				reloadIcon = isFolderIcon(file) || isFolderIcon(otherFile);
				break;

			default:
				reloadIcon = false;
				break;
		}

		if (reloadIcon) {
			const thumbnailFile = await this.xfdesktopLoadIconLocationFromFolder();
			if (this.iconDisposed) return;
			this.folderIconLocation = thumbnailFile;
			// found a thumbnail file, apply it
			if (thumbnailFile) this.setThumbnailFileImpl({ path: thumbnailFile });
			else this.setThumbnailFileImpl(null);
		}
	}

	get kind(): 'regular' {
		return 'regular';
	}

	/** The thumbnail lease or folder cover the icon holds. */
	peekThumbnailFile(): XfdesktopThumbnailFile | null {
		return this.thumbnailFile;
	}
}

// xfdesktop-regular-file-icon.c xfdesktop_regular_file_icon_new
export async function xfdesktopRegularFileIconNew(
	context: XfdesktopFileIconContext, channel: XfconfChannel | null, file: GFile, fileInfo: GFileInfo,
): Promise<XfdesktopRegularFileIcon> {
	const icon = new XfdesktopRegularFileIcon(context, channel, file, fileInfo);
	await icon.constructed();
	return icon;
}

/**
 * A standalone icon with its image resolved, for callers outside a model.
 * Thumbnails come straight from the platform service (the model's
 * thumbnailer does the same through queue_thumbnail).
 */
export async function newRegularFileIcon(
	path: string, info: FileInfo, services: PlatformServices, size: number, scale: number, showThumbnails: boolean,
	hierarchy?: ContentTypeHierarchy,
): Promise<XfdesktopRegularFileIcon> {
	const env = services.env ?? {};
	const dataDirs = xdgDataDirs(env);
	const read = (file: string) => services.fs.readFile(file);
	const mimeHierarchy = hierarchy ?? await loadMimeHierarchy(read, dataDirs);
	const context: XfdesktopFileIconContext = { services, home: env.HOME ?? '/', size, scale, hierarchy: mimeHierarchy };
	const fileInfo = await fileInfoFromStat(path, info, read, dataDirs, mimeHierarchy);
	const icon = await xfdesktopRegularFileIconNew(context, null, path, fileInfo);
	icon.setProperty('show-thumbnails', showThumbnails);
	if (showThumbnails && thumbnailerIsSupported(fileInfo)) {
		try {
			const thumbnail = await services.thumbnails?.lookup(path, size, scale);
			if (thumbnail) icon.setThumbnailFile({ path, url: thumbnail.url, release: () => services.thumbnails.release(thumbnail.releaseId) });
		} catch { /* Thumbnail generation failure uses the themed file icon. */ }
	}
	await icon.updateImage();
	return icon;
}

/**
 * xfdesktop_thumbnailer_is_supported: tumbler never thumbnails folders or
 * desktop entries; the platform thumbnail service decides the rest.
 */
export function thumbnailerIsSupported(info: GFileInfo): boolean {
	return info.contentType !== undefined && info.fileType !== 'directory' && !isDesktopFileInfo(info)
		&& info.contentType !== 'inode/directory';
}
