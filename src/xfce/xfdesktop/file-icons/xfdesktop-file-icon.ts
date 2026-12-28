// xfdesktop src/xfdesktop-file-icon.c, 37729c47.
// Copyright (c) 2006-2007,2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Abstract base of the regular and special file icons. GIcon is the
// description in gio.ts; the image the view draws is resolved from it
// asynchronously (updateImage), where upstream's renderer loads the GIcon
// when it draws. Image leases that a published frame may still show are
// handed to a retire sink instead of being released at once.
import type { FileSystem, PlatformServices } from '../../../vgtk/platform/index.ts';
import type { ContentTypeHierarchy } from '../file-utils.ts';
import { XfdesktopIcon, type XfdesktopIconWindow, type XfdesktopThumbnailFile } from '../xfdesktop-icon.ts';
import {
	contentTypeGetDescription, gEmblemedIconAddEmblem, gEmblemedIconNew, gFileGetPath, gFileGetUri, gIconEqual,
	gThemedIconNew, loadMimeHierarchy, resolveGicon, xdgDataDirs,
	type GFile, type GFileInfo, type GIcon, type GioContext, type IconFilesystemInfo, type XfdesktopImage,
} from './gio.ts';

export type { IconFilesystemInfo } from './gio.ts';

// The shared platform's GuestStatFs result, retained verbatim.
export async function queryIconFilesystemInfo(
	fs: FileSystem, path: string,
): Promise<IconFilesystemInfo | undefined> {
	const source = fs as FileSystem & { statfs?(path: string): Promise<IconFilesystemInfo> };
	try { return await source.statfs?.(path); }
	catch { return undefined; }
}

/**
 * The row fields xfdesktop.worker.ts reads from a file icon. The icon
 * classes implement it; a retired image is a plain snapshot of it.
 */
export interface DesktopFileIcon {
	id: string;
	path: string;
	label: string;
	iconName: string;
	url: string;
	hidden: boolean;
	directory: boolean;
	kind: 'regular' | 'special';
	iconType?: 'home' | 'filesystem' | 'trash';
	info?: import('../../../vgtk/platform/index.ts').FileInfo;
	filesystemInfo?: IconFilesystemInfo;
	opacity: number;
	tooltip: string;
	release?: () => void;
}

// g_format_size in the C locale: SI units, one fractional digit and NBSP.
export function formatFileSize(size: number): string {
	if (size < 1000) return size + (size === 1 ? ' byte' : ' bytes');
	const units = ['kB', 'MB', 'GB', 'TB', 'PB', 'EB'];
	let unit = 0, divisor = 1000;
	while (unit < units.length - 1 && size >= divisor * 1000) {
		divisor *= 1000;
		unit++;
	}
	const value = size / divisor;
	// printf rounds exact representable half-way values to even.
	const decimal = value % 0.5 === 0.25 && Math.floor(value * 10) % 2 === 0
		? (Math.floor(value * 10) / 10).toFixed(1) : value.toFixed(1);
	return decimal + '\u00a0' + units[unit];
}

// Compatibility names for the helpers that moved to gio.ts.
export function iconMimeDataDirs(env: Record<string, string | undefined>): string[] {
	return xdgDataDirs(env);
}

export async function loadIconMimeHierarchy(
	readFile: (path: string) => Promise<Uint8Array>, dataDirs: readonly string[],
): Promise<ContentTypeHierarchy> {
	return loadMimeHierarchy(readFile, dataDirs);
}

export async function contentTypeDescription(
	type: string | undefined, readFile: (path: string) => Promise<Uint8Array>, dataDirs: string[],
	hierarchy?: ContentTypeHierarchy,
): Promise<string> {
	return contentTypeGetDescription(type, readFile, dataDirs, hierarchy);
}

/** The xfdesktop-file-utils.c calls activate makes (XfdesktopFileUtils). */
export interface XfdesktopFileIconUtils {
	openFolders(files: readonly string[], eventTime: number): Promise<void>;
	execute(file: string, workingDirectory: string | null, files: readonly string[], eventTime: number): Promise<void>;
	launch(file: string, eventTime: number, monitorId?: string): Promise<void>;
	emptyTrash(eventTime: number, monitorId?: string): Promise<void>;
}

/** The GdkScreen an icon belongs to, and the size its image is drawn at. */
export interface XfdesktopFileIconContext extends GioContext {
	size: number;
	scale: number;
	hierarchy?: ContentTypeHierarchy;
	fileUtils?: XfdesktopFileIconUtils;
}

/** The GtkWindow activate gets: the desktop's id and the event time. */
export interface XfdesktopFileIconWindow extends XfdesktopIconWindow {
	time?: number;
}

// g_str_hash (djb2), as g_file_hash uses on a local path or a URI.
function gStrHash(value: string): number {
	let hash = 5381;
	for (const byte of new TextEncoder().encode(value)) hash = (Math.imul(hash, 33) + byte) >>> 0;
	return hash;
}

export abstract class XfdesktopFileIcon extends XfdesktopIcon implements DesktopFileIcon {
	private gicon: GIcon | null = null;
	private sortKey: string | null = null;
	private image: XfdesktopImage | undefined;
	private imageGicon: GIcon | null = null;
	private imageToken = 0;
	private retireSink: ((icon: DesktopFileIcon) => void) | null = null;
	protected iconDisposed = false;

	// xfdesktop-file-icon.c xfdesktop_file_icon_class_init
	// xfdesktop-file-icon.c xfdesktop_file_icon_init
	constructor(protected readonly context: XfdesktopFileIconContext, properties: Record<string, unknown> = {}) {
		super({ gicon: null, ...properties });
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_finalize
	// Releasing the GIcon means returning the image lease drawn from it.
	override dispose(): void {
		if (this.iconDisposed) return;
		this.iconDisposed = true;
		this.imageToken++;
		const image = this.image;
		this.image = undefined;
		if (image) this.retireImage(image);
		this.gicon = null;
		this.sortKey = null;
		this.retireSink = null;
		super.dispose();
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_set_property
	// xfdesktop-file-icon.c xfdesktop_file_icon_get_property
	// The "gicon" property value lives in the GObject property store; this
	// mirrors it into the cached GIcon as set_property does.
	protected override propertyChanged(name: string, value: unknown): void {
		if (name === 'gicon') {
			this.invalidateIcon();
			this.gicon = value as GIcon | null;
		}
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_get_identifier
	protected getIdentifierImpl(): string | null {
		const file = this.peekFile();
		if (file === null) return null;
		let identifier = gFileGetPath(file);
		if (identifier === null) identifier = gFileGetUri(file);
		return identifier;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_activate
	protected override async activateImpl(window: XfdesktopIconWindow): Promise<boolean> {
		const info = this.peekFileInfo();
		const file = this.peekFile();
		if (!info || file === null) return false;
		const utils = this.context.fileUtils;
		if (!utils) return false;
		const time = (window as XfdesktopFileIconWindow).time ?? 0;
		if (info.fileType === 'directory') {
			await utils.openFolders([file], time);
		} else if (this.fileIsExecutable(info)) {
			await utils.execute(file, null, [], time);
		} else {
			await utils.launch(file, time, window.id);
		}
		return true;
	}

	// xfdesktop-file-utils.c xfdesktop_file_utils_file_is_executable, over
	// the icon's GFileInfo.
	protected fileIsExecutable(info: GFileInfo): boolean {
		let canExecute = false;
		if (info.canExecute && info.contentType !== undefined) {
			const isA = (type: string, parent: string) => this.context.hierarchy?.isA(type, parent) ?? type === parent;
			canExecute = isA(info.contentType, 'application/x-executable') || isA(info.contentType, 'application/x-shellscript');
		}
		return canExecute || isDesktopFileInfo(info);
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_peek_file_info
	peekFileInfo(): GFileInfo | null {
		if (this.peekFileInfoImpl) return this.peekFileInfoImpl();
		return null;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_peek_filesystem_info
	peekFilesystemInfo(): IconFilesystemInfo | null {
		if (this.peekFilesystemInfoImpl) return this.peekFilesystemInfoImpl();
		return null;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_peek_file
	peekFile(): GFile | null {
		if (this.peekFileImpl) return this.peekFileImpl();
		return null;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_update_file_info
	// The subclass reads what upstream reads synchronously, so this resolves
	// once the update's label-changed and pixbuf-changed have been emitted.
	async updateFileInfo(info: GFileInfo): Promise<void> {
		if (this.updateFileInfoImpl) await this.updateFileInfoImpl(info);
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_can_rename_file
	canRenameFile(): boolean {
		if (this.canRenameFileImpl) return this.canRenameFileImpl();
		return false;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_can_delete_file
	canDeleteFile(): boolean {
		if (this.canDeleteFileImpl) return this.canDeleteFileImpl();
		return false;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_is_hidden_file
	isHiddenFile(): boolean {
		if (this.isHiddenFileImpl) return this.isHiddenFileImpl();
		return false;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_add_emblems
	addEmblems(gicon: GIcon | null): (GIcon & { kind: 'emblemed' }) | null {
		if (gicon === null) return null;
		const emblemedIcon = gicon.kind === 'emblemed' ? gicon : gEmblemedIconNew(gicon);

		const info = this.peekFileInfo();
		if (!info) return emblemedIcon;

		// Get the list of emblems
		const emblemNames = info.emblems;

		if (emblemNames !== null) {
			// for each item in the list create an icon, pack it into an emblem,
			// and attach it to our icon.
			for (const name of emblemNames) gEmblemedIconAddEmblem(emblemedIcon, gThemedIconNew(name));
		}

		return emblemedIcon;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_invalidate_icon
	invalidateIcon(): void {
		this.gicon = null;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_has_gicon
	hasGicon(): boolean {
		return this.gicon !== null;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_get_gicon
	getGicon(): GIcon | null {
		if (this.gicon === null) this.gicon = this.getGiconImpl();
		return this.gicon;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_get_opacity
	getOpacity(): number {
		if (this.getIconOpacityImpl) return this.getIconOpacityImpl();
		return 1.0;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_sort_key_for_file
	static sortKeyForFile(file: GFile): string {
		return gFileGetUri(file);
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_peek_sort_key
	peekSortKey(): string | null {
		if (this.sortKey !== null) return this.sortKey;
		let sk: string | null = null;
		if (this.getSortKeyImpl) {
			sk = this.getSortKeyImpl();
		} else {
			const file = this.peekFile();
			if (file !== null) sk = XfdesktopFileIcon.sortKeyForFile(file);
		}
		if (sk !== null) this.sortKey = sk;
		return sk;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_hash
	hash(): number {
		if (this.hashImpl) return this.hashImpl();
		const file = this.peekFile();
		if (file !== null) return gStrHash(gFileGetPath(file) ?? gFileGetUri(file));
		console.warn('Attempt to get hash of file icon of type ' + this.constructor.name + ", but couldn't");
		return 0;
	}

	// xfdesktop-file-icon.c xfdesktop_file_icon_equal
	static equal(a: XfdesktopFileIcon, b: XfdesktopFileIcon): boolean {
		return a.peekSortKey() === b.peekSortKey();
	}

	// XfdesktopFileIconClass virtual functions.
	protected abstract getGiconImpl(): GIcon | null;
	protected getIconOpacityImpl?(): number;
	protected peekFileInfoImpl?(): GFileInfo | null;
	protected peekFilesystemInfoImpl?(): IconFilesystemInfo | null;
	protected peekFileImpl?(): GFile | null;
	protected updateFileInfoImpl?(info: GFileInfo): Promise<void>;
	protected canRenameFileImpl?(): boolean;
	protected canDeleteFileImpl?(): boolean;
	protected isHiddenFileImpl?(): boolean;
	protected hashImpl?(): number;
	protected getSortKeyImpl?(): string | null;

	/**
	 * Reads what get_gicon reads synchronously in upstream (desktop entry
	 * icon, folder cover), so getGicon can stay synchronous.
	 */
	protected async prepareGicon(): Promise<void> {}

	/**
	 * Resolves the image for the current GIcon. Called where upstream's
	 * renderer would draw the icon again: on add, on pixbuf-changed and on
	 * an icon size change (force). Resolves true when the image changed.
	 */
	async updateImage(force = false): Promise<boolean> {
		if (this.iconDisposed) return false;
		const token = ++this.imageToken;
		if (!this.hasGicon()) await this.prepareGicon();
		if (this.iconDisposed || token !== this.imageToken) return false;
		const gicon = this.getGicon();
		if (!force && this.image && gIconEqual(gicon, this.imageGicon)) return false;
		let image: XfdesktopImage | undefined;
		try {
			image = await resolveGicon(this.context.services, gicon, this.context.size, this.context.scale);
		} catch {
			// A GIcon the theme cannot load draws nothing, as in GTK.
			image = undefined;
		}
		if (this.iconDisposed || token !== this.imageToken) {
			image?.release?.();
			return false;
		}
		const old = this.image;
		this.image = image;
		this.imageGicon = gicon;
		if (old) this.retireImage(old);
		return true;
	}

	/** The model hands retired leases to the frames that may still show them. */
	setRetireSink(sink: ((icon: DesktopFileIcon) => void) | null): void {
		this.retireSink = sink;
	}

	private retireImage(image: XfdesktopImage): void {
		if (!image.release) return;
		this.retireLease(image.release, image);
	}

	/** A lease that must outlive the frames that show it. */
	protected retireLease(release: () => void, image?: XfdesktopImage): void {
		if (!this.retireSink) {
			release();
			return;
		}
		this.retireSink(this.snapshot(image, release));
	}

	protected retireThumbnail(file: XfdesktopThumbnailFile | null): void {
		if (file?.release) this.retireLease(file.release);
	}

	private snapshot(image: XfdesktopImage | undefined, release: () => void): DesktopFileIcon {
		return {
			id: this.id, path: this.path, label: this.label, iconName: image?.source ?? this.iconName,
			url: image?.url ?? this.url, hidden: this.hidden, directory: this.directory, kind: this.kind,
			iconType: this.iconType, info: this.info, filesystemInfo: this.filesystemInfo, opacity: this.opacity,
			tooltip: this.tooltip, release,
		};
	}

	/** Releases every lease now (the model's own dispose). */
	releaseImages(): void {
		const image = this.image;
		this.image = undefined;
		this.imageToken++;
		image?.release?.();
		this.releaseThumbnailNow();
	}

	protected releaseThumbnailNow(): void {}

	// DesktopFileIcon, for xfdesktop.worker.ts.
	get id(): string { return this.peekIdentifier() ?? ''; }
	get path(): string { return this.peekFile() ?? ''; }
	get label(): string { return this.peekLabel() ?? ''; }
	get iconName(): string { return this.image?.source ?? ''; }
	get url(): string { return this.image?.url ?? ''; }
	get hidden(): boolean { return this.isHiddenFile(); }
	get directory(): boolean { return this.peekFileInfo()?.fileType === 'directory'; }
	abstract get kind(): 'regular' | 'special';
	get iconType(): 'home' | 'filesystem' | 'trash' | undefined { return undefined; }
	get info(): import('../../../vgtk/platform/index.ts').FileInfo | undefined { return this.peekFileInfo()?.raw; }
	get filesystemInfo(): IconFilesystemInfo | undefined { return this.peekFilesystemInfo() ?? undefined; }
	get opacity(): number { return this.getOpacity(); }
	get tooltip(): string { return this.peekTooltip() ?? ''; }
	get release(): () => void { return () => this.releaseImages(); }

	protected get services(): PlatformServices {
		return this.context.services;
	}
}

// xfdesktop-file-utils.c xfdesktop_file_utils_is_desktop_file
export function isDesktopFileInfo(info: GFileInfo): boolean {
	const isDesktopFile = (info.contentType !== undefined && info.contentType === 'application/x-desktop')
		|| info.name.endsWith('.desktop');
	return isDesktopFile && !info.name.endsWith('.directory');
}
