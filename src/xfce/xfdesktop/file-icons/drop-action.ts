// xfdesktop src/xfdesktop-file-icon-manager.c, upstream 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Drop action selection. GFileInfo is the platform FileInfo the file icons
// carry; GFile is a local path or a URI string.
import type { FileInfo } from '../../../vgtk/platform/index.ts';

// GdkDragAction bits.
export enum FileDragAction {
	None = 0,
	Default = 1 << 0,
	Copy = 1 << 1,
	Move = 1 << 2,
	Link = 1 << 3,
	Private = 1 << 4,
	Ask = 1 << 5,
}

// G_FILE_ATTRIBUTE_STANDARD_TYPE as g_file_info_get_file_type reports it.
export function fileInfoIsDirectory(info: FileInfo): boolean {
	return info.kind !== undefined ? info.kind === 'directory' : info.directory;
}

// G_FILE_ATTRIBUTE_ACCESS_CAN_WRITE: the platform reports it as readonly,
// and leaves readonly unset when the attribute is absent.
export function fileInfoHasCanWrite(info: FileInfo): boolean {
	return info.readonly !== undefined;
}

export function fileInfoGetCanWrite(info: FileInfo): boolean {
	return info.readonly === false;
}

// xfdesktop-file-icon-manager.c icon_is_writable_directory
export function iconIsWritableDirectory(fileInfo: FileInfo | null | undefined): boolean {
	return fileInfo != null
		&& fileInfoIsDirectory(fileInfo)
		&& (!fileInfoHasCanWrite(fileInfo) || fileInfoGetCanWrite(fileInfo));
}

// xfdesktop-file-icon-manager.c files_are_on_same_filesystem
// g_strcmp0: two missing ids compare equal.
export function filesAreOnSameFilesystem(a: FileInfo, b: FileInfo): boolean {
	return (a.filesystemId ?? null) === (b.filesystemId ?? null);
}

/** GIO calls select_drag_action makes, all on the guest file system. */
export interface DragActionQueries {
	/** g_file_get_parent */
	getParent(file: string): string | null;
	/** g_file_query_info(file, "access::can-write"), null on error */
	queryCanWrite(file: string): Promise<FileInfo | null>;
	/** g_file_query_info(file, "id::filesystem"), null on error */
	queryFilesystem(file: string): Promise<FileInfo | null>;
	/** g_file_equal */
	fileEqual(a: string, b: string): boolean;
	/** g_file_get_uri */
	getUri(file: string): string;
	/** xfdesktop_file_utils_file_is_executable */
	fileIsExecutable(info: FileInfo): boolean;
}

// xfdesktop-file-icon-manager.c file_is_writable_cached
async function fileIsWritableCached(cache: Map<string, boolean>, file: string | null, queries: DragActionQueries): Promise<boolean> {
	let parentWritable = false;

	if (file != null) {
		// GHashTable keyed with g_file_hash/g_file_equal: the URI identifies the file.
		const key = queries.getUri(file);
		if (cache.has(key)) {
			parentWritable = cache.get(key)!;
		} else {
			const fileInfo = await queries.queryCanWrite(file);
			if (fileInfo != null) {
				parentWritable = fileInfoGetCanWrite(fileInfo);
				cache.set(key, parentWritable);
			}
		}
	}

	return parentWritable;
}

export interface DragActionSelection {
	/** The action select_drag_action picked before its do_ask branch. */
	selected: number;
	/** The masked actions, which the ask menu offers. */
	actions: number;
}

// xfdesktop-file-icon-manager.c select_drag_action, up to the do_ask
// branch, which the manager runs because the ask menu needs its view.
export async function selectDragAction(
	destFile: string | null, destFileInfo: FileInfo | null, srcFiles: readonly string[] | null,
	contextActions: number, contextSuggestedAction: number, queries: DragActionQueries,
): Promise<DragActionSelection> {
	if (destFile == null || destFileInfo == null) {
		return { selected: 0, actions: 0 };
	}

	let actions = contextActions;

	let suggestedAction: number;
	if ((actions & FileDragAction.Ask) !== 0) {
		// If asking is an option, let's just do that.
		suggestedAction = FileDragAction.Ask;
	} else {
		suggestedAction = contextSuggestedAction;
	}

	if (iconIsWritableDirectory(destFileInfo)) {
		// Mask out all but the actions we support.
		const destIsTrash = queries.getUri(destFile) === 'trash:///';
		if (destIsTrash) {
			actions &= FileDragAction.Move | FileDragAction.Ask;
		} else {
			actions &= FileDragAction.Move | FileDragAction.Copy | FileDragAction.Link | FileDragAction.Ask;
		}

		// Don't allow drops when src_files contains the destination.
		for (const srcFile of srcFiles ?? []) {
			if (queries.fileEqual(srcFile, destFile)) {
				actions = 0;
				break;
			}
		}

		// GTK will often suggest _COPY, but if the srcs and dest are on the
		// same filesystem, we should default to _MOVE.
		if ((actions & (FileDragAction.Move | FileDragAction.Copy)) !== 0
			&& (suggestedAction & (FileDragAction.Move | FileDragAction.Copy)) !== 0) {
			const parentWritableCache = new Map<string, boolean>();

			for (const srcFile of srcFiles ?? []) {
				const parent = queries.getParent(srcFile);
				const parentWritable = parent != null && await fileIsWritableCached(parentWritableCache, parent, queries);

				const srcFileInfo = await queries.queryFilesystem(srcFile);
				const onSameFilesystem = srcFileInfo != null && filesAreOnSameFilesystem(srcFileInfo, destFileInfo);

				if (parentWritable && (onSameFilesystem || destIsTrash)) {
					// A writable parent (so the file can be deleted) on the
					// destination's file system: _MOVE, pending the other files.
					suggestedAction = FileDragAction.Move;
				} else if (destIsTrash) {
					// A file we cannot delete cannot go to the trash.
					actions = 0;
					break;
				} else {
					// Different file systems or an undeletable source: _COPY.
					suggestedAction = FileDragAction.Copy;
					break;
				}
			}
		}
	} else if (queries.fileIsExecutable(destFileInfo)) {
		actions &= FileDragAction.Move | FileDragAction.Copy | FileDragAction.Link | FileDragAction.Private;
	} else {
		actions = 0;
	}

	let selectedAction: number;
	if ((actions & suggestedAction) !== 0) {
		selectedAction = suggestedAction;
	} else if ((actions & FileDragAction.Ask) !== 0) {
		selectedAction = FileDragAction.Ask;
	} else if ((actions & FileDragAction.Copy) !== 0) {
		selectedAction = FileDragAction.Copy;
	} else if ((actions & FileDragAction.Link) !== 0) {
		selectedAction = FileDragAction.Link;
	} else if ((actions & FileDragAction.Move) !== 0) {
		selectedAction = FileDragAction.Move;
	} else if ((actions & FileDragAction.Private) !== 0) {
		selectedAction = FileDragAction.Private;
	} else {
		selectedAction = 0;
	}

	return { selected: selectedAction, actions };
}

// Compatibility API for callers that already gathered every source's
// parent writability and filesystem id; same decisions as selectDragAction.
export interface FileDropDestination {
	uri: string;
	directory: boolean;
	canWrite?: boolean;
	filesystemId?: string;
	executable: boolean;
}
export interface FileDragSource {
	uri: string;
	parentWritable: boolean;
	// null means the query itself failed; undefined means no ID attribute.
	info: {filesystemId?: string} | null;
}
export interface FileDropActionResult {
	selected: FileDragAction;
	allowed: number;
}

export function selectFileDropAction(
	destination: FileDropDestination | null, sources: readonly FileDragSource[],
	actions: number, suggested: FileDragAction,
): FileDropActionResult {
	if (!destination) return {selected: FileDragAction.None, allowed: 0};
	if (actions & FileDragAction.Ask) suggested = FileDragAction.Ask;
	if (destination.directory && destination.canWrite !== false) {
		const trash = destination.uri === 'trash:///';
		actions &= FileDragAction.Move | FileDragAction.Ask | (trash ? 0 : FileDragAction.Copy | FileDragAction.Link);
		if (sources.some(src => src.uri === destination.uri)) actions = 0;
		const transfer = FileDragAction.Copy | FileDragAction.Move;
		if ((actions & transfer) && (suggested & transfer)) {
			for (const source of sources) {
				const sameFilesystem = source.info !== null && source.info.filesystemId === destination.filesystemId;
				if (source.parentWritable && (sameFilesystem || trash)) {
					suggested = FileDragAction.Move;
				} else {
					if (trash) actions = 0;
					else suggested = FileDragAction.Copy;
					break;
				}
			}
		}
	} else if (destination.executable) {
		actions &= FileDragAction.Move | FileDragAction.Copy | FileDragAction.Link | FileDragAction.Private;
	} else {
		actions = 0;
	}
	const selected = (actions & suggested) ? suggested : [
		FileDragAction.Ask, FileDragAction.Copy, FileDragAction.Link,
		FileDragAction.Move, FileDragAction.Private,
	].find(action => actions & action) ?? FileDragAction.None;
	return {selected, allowed: actions};
}
