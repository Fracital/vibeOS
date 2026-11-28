// xfdesktop src/xfdesktop-clipboard-manager.c, 37729c47.
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// Copyright (c) 2010 Jannis Pohlmann <jannis@xfce.org>
// Copied, renamed, and hacked to pieces by Brian Tarricone <brian@tarricone.org>.
// Original code from Thunar.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Worker side. The GtkClipboard is PlatformServices.fileClipboard: the
// shared guest selection that carries x-special/gnome-copied-files, never a
// private clipboard. Its subscribe callback is GtkClipboard::owner-change and
// get() answers both the TARGETS and the gnome-copied-files requests.
import { GObject } from '../../vgtk/object.ts';
import type { FileClipboardService } from '../../vgtk/platform/types.ts';
import { fileIconListToFileList, fileListToString, fileListToUriArray, localFilePath } from './file-utils.ts';

// The part of file-utils.ts (owned by the fileutils translation) this module
// calls: xfdesktop_file_utils_transfer_files, as XfdesktopFileUtils.transferFiles.
export interface ClipboardFileUtils {
	transferFiles(action: 'move' | 'copy', sourceFiles: readonly string[], targetFiles: readonly string[], eventTime: number): Promise<void>;
}

// XfdesktopFileIcon as seen here (the filemanager's XfdesktopFileIcon in
// xfdesktop-file-icon-manager-types.ts): identity plus
// xfdesktop_file_icon_peek_file.
export interface ClipboardFileIcon {
	peekFile(): string | null;
}

// xfdesktop_file_utils_file_icon_list_to_file_list over peek_file.
function iconFiles(icons: readonly ClipboardFileIcon[]): string[] {
	return fileIconListToFileList(icons.map(icon => ({ path: icon.peekFile() })));
}

type ClipboardContents = Awaited<ReturnType<FileClipboardService['get']>>;

const TARGET_TEXT_URI_LIST = 0;
const TARGET_GNOME_COPIED_FILES = 1;
const TARGET_UTF8_STRING = 2;

export const clipboardTargets = [
	{ target: 'text/uri-list', flags: 0, info: TARGET_TEXT_URI_LIST },
	{ target: 'x-special/gnome-copied-files', flags: 0, info: TARGET_GNOME_COPIED_FILES },
	{ target: 'UTF8_STRING', flags: 0, info: TARGET_UTF8_STRING },
] as const;

// gdk_broadway_display_supports_selection_notification returns FALSE, so the
// wasm build always takes the "fake an owner-change" branches below.
const SUPPORTS_SELECTION_NOTIFICATION = false;

// GtkClipboard qdata: one manager per clipboard, as the quark lookup does.
const managers = new WeakMap<FileClipboardService, XfdesktopClipboardManager>();

interface PasteRequest {
	manager: XfdesktopClipboardManager;
	targetFile: string;
}

// GFile basename for the paths and URIs xfdesktop_file_utils_file_list_from_string returns.
function fileGetBasename(file: string): string | null {
	const local = file.startsWith('/') ? file : localFilePath(file);
	if (local !== undefined) {
		const trimmed = local.replace(/\/+$/, '');
		return trimmed === '' ? '/' : trimmed.slice(trimmed.lastIndexOf('/') + 1);
	}
	const path = /^[a-z][a-z0-9+.-]*:(?:\/\/[^/]*)?([^?#]*)/i.exec(file)?.[1];
	if (path === undefined) return null;
	try {
		return decodeURIComponent(path.replace(/\/+$/, '').split('/').at(-1) || '/');
	} catch {
		return null;
	}
}

// g_file_get_child: an absolute name replaces the parent.
function fileGetChild(folder: string, name: string): string {
	if (name.startsWith('/')) return name;
	return folder.replace(/\/+$/, '') + '/' + name;
}

export class XfdesktopClipboardManager extends GObject {
	private clipboard!: FileClipboardService;
	private unsubscribeOwnerChange?: () => void;
	private fileUtils!: ClipboardFileUtils;
	private canPaste = false;
	private readonly xSpecialGnomeCopiedFiles: string;
	private filesCutted = false;
	private files: ClipboardFileIcon[] = [];
	// The revision our selection got from the shared clipboard. GTK learns
	// that it lost ownership through clear_callback; the shared service has
	// no such callback, so a different revision on owner-change stands in.
	private ownedRevision?: number | string;
	private refCount = 1;

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_get_type
	static readonly typeName = 'XfdesktopClipboardManager';

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_class_init
	// can-paste is a readable boolean defaulting to FALSE (getProperty below);
	// "changed" is RUN_FIRST with an empty class handler, so plain emit fits.
	//
	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_init
	private constructor() {
		super();
		this.xSpecialGnomeCopiedFiles = 'x-special/gnome-copied-files';
	}

	ref(): this {
		this.refCount++;
		return this;
	}

	unref(): void {
		if (--this.refCount === 0) this.finalize();
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_finalize
	private finalize(): void {
		// release any pending files
		this.files = [];

		// disconnect from the clipboard
		this.unsubscribeOwnerChange?.();
		this.unsubscribeOwnerChange = undefined;
		if (managers.get(this.clipboard) === this) managers.delete(this.clipboard);

		this.dispose();
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_get_property
	override getProperty<T>(name: string): T {
		if (name === 'can-paste') return this.getCanPaste() as T;
		return super.getProperty<T>(name);
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_file_destroyed
	// The C weak ref fires when the icon is disposed while the manager still
	// holds it. JS icons have no dispose notification, so the file icon model
	// calls this when it drops an icon.
	fileDestroyed(file: ClipboardFileIcon): void {
		const index = this.files.indexOf(file);
		if (index === -1) return;

		// remove the file from our list
		this.files.splice(index, 1);
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_owner_changed
	private ownerChanged(): void {
		// need to take a reference on the manager, because the clipboards
		// "targets received callback" mechanism is not cancellable.
		this.ref();

		// request the list of supported targets from the new owner
		void this.clipboard.get().then(contents => this.targetsReceived(contents), () => this.targetsReceived(null));
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_contents_received
	private contentsReceived(request: PasteRequest, contents: ClipboardContents): Promise<void> {
		const manager = request.manager;
		let pathCopy = true;
		let pathList: string[] = [];
		const destFileList: string[] = [];
		let transfer: Promise<void> | undefined;

		// check whether the retrieval worked. The shared clipboard hands over
		// the parsed "copy\n" or "cut\n" header and the file list.
		if (contents !== null && contents.paths.length > 0) {
			// check whether to copy or move
			pathCopy = !contents.cut;

			// determine the path list stored with the selection
			pathList = [...contents.paths];
		}

		// perform the action if possible
		if (pathList.length > 0) {
			for (const file of pathList) {
				const destBasename = fileGetBasename(file);

				if (destBasename) {
					// If we copy a file, we need to use the new absolute filename
					// as the destination. If we move, we need to use the destination
					// directory.
					if (pathCopy) destFileList.push(fileGetChild(request.targetFile, destBasename));
					else destFileList.push(request.targetFile);
				}
			}

			// the D-Bus call starts here and finishes asynchronously, as in C;
			// gtk_get_current_event_time is 0 inside a clipboard callback.
			transfer = manager.fileUtils.transferFiles(pathCopy ? 'copy' : 'move', pathList, destFileList, 0);

			// clear the clipboard if it contained "cutted data"
			// (gtk_clipboard_clear takes care of not clearing
			// the selection if we don't own it)
			if (!pathCopy && contents !== null && manager.ownedRevision !== undefined && manager.ownedRevision === contents.revision) {
				manager.clearCallback();
				void manager.clipboard.clearIfOwned(contents.revision).catch(() => {});
			}

			// check the contents of the clipboard again
			// if either the Xserver or our GTK+ version
			// doesn't support the XFixes extension.
			if (!SUPPORTS_SELECTION_NOTIFICATION) manager.ownerChanged();
		}

		// free the request
		manager.unref();
		return transfer ?? Promise.resolve();
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_targets_received
	private targetsReceived(contents: ClipboardContents): void {
		// another owner replaced our selection: GTK would have run clear_callback
		if (this.ownedRevision !== undefined && contents?.revision !== this.ownedRevision) this.clearCallback();

		// reset the "can-paste" state
		this.canPaste = false;

		// check the list of targets provided by the owner. The shared
		// clipboard only holds file lists, so any contents offer the
		// x-special/gnome-copied-files target.
		const targets = contents !== null && contents.paths.length > 0 ? [this.xSpecialGnomeCopiedFiles] : [];
		for (const target of targets) {
			if (target === this.xSpecialGnomeCopiedFiles) {
				this.canPaste = true;
				break;
			}
		}

		// notify listeners that we have a new clipboard state
		this.emit('changed');
		this.notify('can-paste');

		// drop the reference taken for the callback
		this.unref();
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_get_callback
	// The selection data for one target of our selection. The shared
	// clipboard is published with paths and the cut flag; this keeps the
	// three GTK target formats for the view side and tests.
	getCallback(targetInfo: number): string {
		// determine the file list from the icon list
		const fileList = iconFiles(this.files);

		switch (targetInfo) {
			case TARGET_TEXT_URI_LIST:
				// gtk_selection_data_set_uris writes CRLF terminated URIs
				return fileListToUriArray(fileList).map(uri => uri + '\r\n').join('');

			case TARGET_GNOME_COPIED_FILES: {
				const prefix = this.filesCutted ? 'cut\n' : 'copy\n';
				return fileListToString(fileList, prefix, false);
			}

			case TARGET_UTF8_STRING:
				return fileListToString(fileList, '', true);

			default:
				throw Error('g_assert_not_reached');
		}
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_clear_callback
	private clearCallback(): void {
		// release the pending files
		this.files = [];
		this.ownedRevision = undefined;
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_transfer_files
	private async transferFiles(copy: boolean, files: readonly ClipboardFileIcon[]): Promise<void> {
		// release any pending files
		this.files = [];

		// remember the transfer operation
		this.filesCutted = !copy;

		// setup the new file list (g_list_prepend reverses it)
		for (const file of files) this.files.unshift(file);

		// acquire the CLIPBOARD ownership
		const paths = iconFiles(this.files);
		const cut = this.filesCutted;
		this.ownedRevision = undefined;
		// The shared clipboard rejects an empty selection, which GTK would own
		// with empty data.
		if (paths.length > 0) {
			await this.clipboard.set(paths, cut);
			// set() does not return the revision of the new selection
			const contents = await this.clipboard.get();
			if (contents !== null && contents.cut === cut && contents.paths.length === paths.length && contents.paths.every((path, i) => path === paths[i])) {
				this.ownedRevision = contents.revision;
			}
		}

		// Need to fake a "owner-change" event here if the Xserver doesn't support clipboard notification
		if (!SUPPORTS_SELECTION_NOTIFICATION) this.ownerChanged();
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_get_for_display
	// The GdkDisplay is the services' shared file clipboard. The caller owns
	// the returned reference and drops it with unref().
	static getForDisplay(clipboard: FileClipboardService, fileUtils: ClipboardFileUtils): XfdesktopClipboardManager {
		// check if a clipboard manager exists
		const existing = managers.get(clipboard);
		if (existing) return existing.ref();

		// allocate a new manager
		const manager = new XfdesktopClipboardManager();
		manager.clipboard = clipboard;
		manager.fileUtils = fileUtils;
		managers.set(clipboard, manager);

		// listen for the "owner-change" signal on the clipboard
		manager.unsubscribeOwnerChange = clipboard.subscribe(() => manager.ownerChanged());

		return manager;
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_has_cutted_file
	hasCuttedFile(file: ClipboardFileIcon): boolean {
		return this.filesCutted && this.files.includes(file);
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_copy_files
	copyFiles(files: readonly ClipboardFileIcon[]): Promise<void> {
		return this.transferFiles(true, files);
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_cut_files
	cutFiles(files: readonly ClipboardFileIcon[]): Promise<void> {
		return this.transferFiles(false, files);
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_get_can_paste
	getCanPaste(): boolean {
		return this.canPaste;
	}

	// xfdesktop-clipboard-manager.c xfdesktop_clipboard_manager_paste_files
	// The widget only supplied the GdkScreen for the transfer, and
	// XfdesktopFileUtils carries the display name; new_files_closure is only
	// referenced and released by the C code, never invoked. Both are dropped.
	// Resolves when the transfer call finishes and rejects with its
	// FileOperationError, which C shows from transfer_files_cb.
	async pasteFiles(targetFile: string): Promise<void> {
		// prepare the paste request
		const request: PasteRequest = { manager: this.ref(), targetFile };

		// schedule the request
		let contents: ClipboardContents;
		try {
			contents = await this.clipboard.get();
		} catch {
			contents = null;
		}
		await this.contentsReceived(request, contents);
	}
}
