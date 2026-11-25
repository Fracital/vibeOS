// Thunar 4.21.7 c5787ce8, thunar/thunar-gio-extensions.c (lines 123-189, 700-743).
// Copyright (c) 2009-2010 Jannis Pohlmann <jannis@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial module: symlinks, mount/device type, URI parsing, attributes, copy,
// content type, permissions, compare and other functions not yet translated.
// GFile is represented by its URI here; guest paths must not use browser storage.
function pathUri(path: string): string {
	if (!path.startsWith('/')) throw Error('Expected absolute guest path');
	return 'file://' + path.split('/').map(encodeURIComponent).join('/');
}
export function newForHome(home: string): string { return pathUri(home); }
export function newForRoot(): string { return 'file:///'; }
export function newForRecent(): string { return 'recent:///'; }
export function newForTrash(): string { return 'trash:///'; }
export function newForComputer(): string { return 'computer://'; }
export function newForNetwork(): string { return 'network://'; }
export function newForDesktop(desktop: string): string { return pathUri(desktop); }
export function newForBookmarks(configDir: string): string {
	return pathUri(configDir.replace(/\/+$/, '') + '/gtk-3.0/bookmarks');
}

export interface FileSystemInfoSource {
	queryFilesystemInfo(uri: string): Promise<{ type?: string } | null>;
}

export async function getFsType(file: string, source: FileSystemInfoSource): Promise<string | null> {
	const info = await source.queryFilesystemInfo(file).catch(() => null);
	if (info === null || info.type === undefined) return null;
	return info.type;
}

export async function getFsMaxNameLength(file: string | null, source: FileSystemInfoSource): Promise<number> {
	if (file === null) return 255;
	const fsType = await getFsType(file, source);
	// Carry vibeOS wasm/xfce/patches/thunar-c5787ce8-fs-type-null.patch.
	if (fsType !== null && fsType.includes('bcachefs')) return 512;
	return 255;
}
