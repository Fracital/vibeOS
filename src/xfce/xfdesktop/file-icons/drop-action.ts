// xfdesktop-file-icon-manager.c, upstream 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// The caller supplies guest GFileInfo metadata and canonical GFile identity.
export enum FileDragAction {
	None = 0,
	Default = 1 << 0,
	Copy = 1 << 1,
	Move = 1 << 2,
	Link = 1 << 3,
	Private = 1 << 4,
	Ask = 1 << 5,
}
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

// select_drag_action. Asking is deliberately left to the owner of the
// UI menu; the result supplies the exact mask for that menu.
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
