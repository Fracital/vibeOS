// xfdesktop src/xfdesktop-special-file-icon.c, 37729c47.
// Copyright (c) 2006-2007,2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Out of scope: xfdesktop_special_file_icon_tfi_get_uri_scheme and
// xfdesktop_special_file_icon_tfi_init (HAVE_THUNARX).
import type { PlatformServices } from '../../../vgtk/platform/index.ts';
import { formatTimeForDisplay } from '../file-utils.ts';
import type { XfdesktopIconMenu } from '../xfdesktop-icon.ts';
import { XfdesktopFileIcon, formatFileSize, type XfdesktopFileIconContext, type XfdesktopFileIconWindow } from './xfdesktop-file-icon.ts';
import {
	G_IO_ERROR, G_IO_ERROR_CANCELLED, GCancellable, TRASH_URI, gErrorMatches, gFileEnumerateChildren, gFileGetParent,
	gFileGetUri, gFileHasUriScheme, gFileMonitor, gFileQueryFilesystemInfo, gFileQueryInfo, gThemedIconNew,
	gThemedIconNewWithDefaultFallbacks,
	GFileMonitorEvent, type GFile, type GFileInfo, type GFileMonitor, type GIcon, type IconFilesystemInfo,
} from './gio.ts';

export enum XfdesktopSpecialFileIconType {
	Home = 0,
	Filesystem,
	Trash,
}

const typeNames = ['home', 'filesystem', 'trash'] as const;

// g_message
function gMessage(message: string): void {
	console.info('xfdesktop-Message: ' + message);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class XfdesktopSpecialFileIcon extends XfdesktopFileIcon {
	private type: XfdesktopSpecialFileIconType = XfdesktopSpecialFileIconType.Home;
	private tooltip_: string | null = null;
	private monitor: GFileMonitor | null = null;
	private fileInfo: GFileInfo | null = null;
	private filesystemInfo_: IconFilesystemInfo | null = null;
	private file: GFile = '/';

	private metadataFetch: GCancellable | null = null;

	// only needed for trash
	private childrenEnumerate: GCancellable | null = null;
	private trashItemCount = 0;

	/** The running start_metadata_update chain, for callers that wait. */
	metadataUpdate: Promise<void> = Promise.resolve();

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_class_init
	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_init
	constructor(context: XfdesktopFileIconContext) {
		super(context);
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_finalize
	override dispose(): void {
		if (this.iconDisposed) return;
		if (this.monitor) {
			this.monitor.dispose();
			this.monitor = null;
		}
		if (this.childrenEnumerate !== null) {
			this.childrenEnumerate.cancel();
			this.childrenEnumerate = null;
		}
		if (this.metadataFetch !== null) {
			this.metadataFetch.cancel();
			this.metadataFetch = null;
		}
		this.fileInfo = null;
		this.filesystemInfo_ = null;
		this.tooltip_ = null;
		super.dispose();
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_get_gicon
	protected getGiconImpl(): GIcon | null {
		let iconName: string | null = null;
		let baseGicon: GIcon | null = null;

		// use a custom icon name for the local filesystem root
		const parent = gFileGetParent(this.file);
		if (!parent && gFileHasUriScheme(this.file, 'file')) iconName = 'drive-harddisk';

		// use a custom icon for the trash, based on it having files
		// the user can delete
		if (this.type === XfdesktopSpecialFileIconType.Trash) {
			if (this.trashItemCount === 0) iconName = 'user-trash';
			else iconName = 'user-trash-full';
		}

		// Create the themed icon for it
		if (iconName) baseGicon = gThemedIconNew(iconName);

		// If we still don't have an icon, use the default
		if (baseGicon === null) {
			if (this.fileInfo !== null) {
				baseGicon = this.fileInfo.icon;
			} else {
				let fallbackIconName: string;
				switch (this.type) {
					case XfdesktopSpecialFileIconType.Filesystem:
						fallbackIconName = 'drive-harddisk';
						break;
					case XfdesktopSpecialFileIconType.Home:
						fallbackIconName = 'user-home';
						break;
					case XfdesktopSpecialFileIconType.Trash:
						fallbackIconName = 'user-trash';
						break;
					default:
						throw Error('g_assert_not_reached: special file icon type ' + this.type);
				}
				baseGicon = gThemedIconNewWithDefaultFallbacks(fallbackIconName);
			}
		}

		if (baseGicon === null) baseGicon = gThemedIconNew('document');

		// Add any user set emblems
		return this.addEmblems(baseGicon);
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_peek_label
	protected peekLabelImpl(): string | null {
		const info = this.fileInfo;
		if (XfdesktopSpecialFileIconType.Home === this.type) return 'Home';
		else if (XfdesktopSpecialFileIconType.Filesystem === this.type) return 'File System';
		else if (XfdesktopSpecialFileIconType.Trash === this.type) return 'Trash';
		return info ? info.displayName : null;
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_peek_tooltip
	protected override peekTooltipImpl(): string | null {
		if (!this.tooltip_) {
			const info = this.peekFileInfo();
			if (!info) return null;

			if (XfdesktopSpecialFileIconType.Trash === this.type) {
				if (this.trashItemCount === 0) {
					this.tooltip_ = 'Trash is empty';
				} else {
					// g_dngettext
					this.tooltip_ = (this.trashItemCount === 1 ? 'Trash contains %d item' : 'Trash contains %d items')
						.replace('%d', String(this.trashItemCount));
				}
			} else {
				let description: string;
				if (this.type === XfdesktopSpecialFileIconType.Filesystem) description = 'File System';
				else if (this.type === XfdesktopSpecialFileIconType.Home) description = 'Home';
				else description = info.description;

				const sizeString = formatFileSize(info.size);

				const timeString = formatTimeForDisplay(info.mtime);

				this.tooltip_ = description + '\nSize: ' + sizeString + '\nLast modified: ' + timeString;
			}
		}
		return this.tooltip_;
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_trash_open
	private async trashOpen(time: number): Promise<void> {
		await this.context.fileUtils?.openFolders([this.file], time);
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_trash_empty
	private async trashEmpty(time: number, monitorId?: string): Promise<void> {
		await this.context.fileUtils?.emptyTrash(time, monitorId);
	}

	/** The toplevel the trash menu items act on (xfdesktop_find_toplevel). */
	menuWindow: XfdesktopFileIconWindow | null = null;

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_populate_context_menu
	protected override populateContextMenuImpl(menu: XfdesktopIconMenu): boolean {
		if (XfdesktopSpecialFileIconType.Trash !== this.type) return false;

		const window = () => this.menuWindow;
		menu.append({
			kind: 'item', label: '_Open', icon: 'document-open', sensitive: true,
			activate: () => void this.trashOpen(window()?.time ?? 0),
		});

		menu.append({ kind: 'separator' });

		const img = this.trashItemCount === 0 ? 'user-trash' : 'user-trash-full';

		if (this.trashItemCount > 0) {
			menu.append({
				kind: 'item', label: '_Empty Trash', icon: img, sensitive: true,
				activate: () => void this.trashEmpty(window()?.time ?? 0, window()?.id),
			});
		} else {
			menu.append({ kind: 'item', label: '_Empty Trash', icon: img, sensitive: false });
		}

		return true;
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_peek_file_info
	protected override peekFileInfoImpl(): GFileInfo | null {
		return this.fileInfo;
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_peek_filesystem_info
	protected override peekFilesystemInfoImpl(): IconFilesystemInfo | null {
		return this.filesystemInfo_;
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_peek_file
	protected override peekFileImpl(): GFile | null {
		return this.file;
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_changed
	private xfdesktopSpecialFileIconChanged(_file: GFile, _otherFile: GFile | null, event: GFileMonitorEvent): void {
		// We don't care about change events only created/deleted
		if (event === GFileMonitorEvent.Changed
			|| event === GFileMonitorEvent.AttributeChanged
			|| event === GFileMonitorEvent.ChangesDoneHint) return;

		this.startMetadataUpdate();
	}

	// xfdesktop-special-file-icon.c child_file_enumerator_close_done
	// xfdesktop-special-file-icon.c child_files_ready
	// xfdesktop-special-file-icon.c child_enumerator_ready
	// gFileEnumerateChildren returns every name at once, so the G_MAXINT
	// batch loop and the close callback collapse into the one result.
	private async childEnumeratorReady(cancellable: GCancellable): Promise<void> {
		let fileInfos: string[];
		try {
			fileInfos = await gFileEnumerateChildren(this.context, this.file, cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				gMessage('Failed to count number of items in trash: ' + errorMessage(error));
				if (this.childrenEnumerate === cancellable) this.childrenEnumerate = null;
			}
			return;
		}
		if (cancellable.isCancelled() || this.iconDisposed) return;

		this.trashItemCount += fileInfos.length;

		// the next batch is empty: the enumeration is done
		if (this.childrenEnumerate === cancellable) this.childrenEnumerate = null;
		this.tooltip_ = null;

		this.invalidateIcon();
		this.pixbufChanged();
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_update_trash_count
	private async xfdesktopSpecialFileIconUpdateTrashCount(): Promise<void> {
		if (this.fileInfo === null || this.type !== XfdesktopSpecialFileIconType.Trash) return;

		if (this.childrenEnumerate !== null) {
			this.childrenEnumerate.cancel();
			this.childrenEnumerate = null;
		}
		const cancellable = new GCancellable();
		this.childrenEnumerate = cancellable;

		this.trashItemCount = 0;

		// The trash count may return a number of files the user can't
		// currently delete, for example if the file is in a removable
		// drive that isn't mounted.
		await this.childEnumeratorReady(cancellable);
	}

	// xfdesktop-special-file-icon.c filesystem_info_loaded
	private async filesystemInfoLoaded(cancellable: GCancellable): Promise<void> {
		let info: IconFilesystemInfo;
		try {
			info = await gFileQueryFilesystemInfo(this.context, this.file, cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				gMessage('Failed to load filesystem metadata for ' + gFileGetUri(this.file) + ': ' + errorMessage(error));
				if (this.metadataFetch === cancellable) this.metadataFetch = null;
			}
			return;
		}
		if (cancellable.isCancelled() || this.iconDisposed) return;
		this.filesystemInfo_ = info;
		if (this.metadataFetch === cancellable) this.metadataFetch = null;

		if (this.type === XfdesktopSpecialFileIconType.Trash) {
			this.trashCount = this.xfdesktopSpecialFileIconUpdateTrashCount();
		}

		this.invalidateIcon();
		this.pixbufChanged();
		await this.trashCount;
	}

	private trashCount: Promise<void> = Promise.resolve();

	// xfdesktop-special-file-icon.c file_info_loaded
	private async fileInfoLoaded(cancellable: GCancellable): Promise<void> {
		let info: GFileInfo;
		try {
			info = await gFileQueryInfo(this.context, this.file, cancellable);
		} catch (error) {
			if (!gErrorMatches(error, G_IO_ERROR, G_IO_ERROR_CANCELLED)) {
				gMessage('Failed to load metadata for ' + gFileGetUri(this.file) + ': ' + errorMessage(error));
				if (this.metadataFetch === cancellable) this.metadataFetch = null;
			}
			return;
		}
		if (cancellable.isCancelled() || this.iconDisposed) return;
		this.fileInfo = info;

		await this.filesystemInfoLoaded(cancellable);
	}

	// xfdesktop-special-file-icon.c start_metadata_update
	private startMetadataUpdate(): void {
		if (this.metadataFetch !== null) {
			this.metadataFetch.cancel();
			this.metadataFetch = null;
		}

		this.fileInfo = null;
		this.filesystemInfo_ = null;
		this.tooltip_ = null;
		const cancellable = new GCancellable();
		this.metadataFetch = cancellable;

		this.metadataUpdate = this.fileInfoLoaded(cancellable);
		this.context.track?.(this.metadataUpdate);
	}

	// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_get_icon_type
	getIconType(): XfdesktopSpecialFileIconType {
		return this.type;
	}

	get kind(): 'special' {
		return 'special';
	}

	override get iconType(): 'home' | 'filesystem' | 'trash' {
		return typeNames[this.type];
	}

	/** Construction step of xfdesktop_special_file_icon_new. */
	static init(icon: XfdesktopSpecialFileIcon, type: XfdesktopSpecialFileIconType, file: GFile): void {
		icon.type = type;
		icon.file = file;

		icon.startMetadataUpdate();

		icon.monitor = gFileMonitor(icon.context, icon.file, false);
		if (icon.monitor) {
			icon.monitor.connect('changed', (_monitor, file: GFile, otherFile: GFile | null, event: GFileMonitorEvent) =>
				icon.xfdesktopSpecialFileIconChanged(file, otherFile, event));
		}
	}
}

// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_file_for_type
export function xfdesktopSpecialFileIconFileForType(type: XfdesktopSpecialFileIconType, homedir: string): GFile {
	switch (type) {
		case XfdesktopSpecialFileIconType.Filesystem:
			return '/';
		case XfdesktopSpecialFileIconType.Home:
			return homedir;
		case XfdesktopSpecialFileIconType.Trash:
			return TRASH_URI;
		default:
			throw Error('g_assert_not_reached: special file icon type ' + type);
	}
}

// xfdesktop-special-file-icon.c xfdesktop_special_file_icon_new
export function xfdesktopSpecialFileIconNew(type: XfdesktopSpecialFileIconType, context: XfdesktopFileIconContext): XfdesktopSpecialFileIcon {
	const file = xfdesktopSpecialFileIconFileForType(type, context.home);
	const specialFileIcon = new XfdesktopSpecialFileIcon(context);
	XfdesktopSpecialFileIcon.init(specialFileIcon, type, file);
	return specialFileIcon;
}

/** A standalone icon with its metadata loaded and its image resolved. */
export async function newSpecialFileIcon(
	type: 'home' | 'filesystem' | 'trash', home: string, services: PlatformServices, size: number, scale: number,
): Promise<XfdesktopSpecialFileIcon> {
	const icon = xfdesktopSpecialFileIconNew(typeNames.indexOf(type) as XfdesktopSpecialFileIconType, { services, home, size, scale });
	await icon.metadataUpdate;
	await icon.updateImage();
	return icon;
}
