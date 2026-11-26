// xfdesktop src/xfdesktop-special-file-icon.c, 37729c47.
// Copyright (c) 2006-2007,2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { PlatformServices } from '../../../vgtk/platform/index.ts';
import { formatFileSize, queryIconFilesystemInfo, type DesktopFileIcon } from './xfdesktop-file-icon.ts';
import { formatTimeForDisplay } from '../file-utils.ts';

export async function newSpecialFileIcon(
	type: 'home' | 'filesystem' | 'trash', home: string, services: PlatformServices, size: number, scale: number,
): Promise<DesktopFileIcon> {
	const path = type === 'home' ? home : type === 'filesystem' ? '/' : 'trash:///';
	let full = false;
	if (type === 'trash') {
		try {
			const [value] = await services.bus.call('org.xfce.FileManager', '/org/xfce/FileManager', 'org.xfce.Trash', 'QueryTrash', '', []);
			full = value === true;
		} catch {
			// Trash service may not be present.
		}
	}
	const iconName = type === 'home' ? 'user-home' : type === 'filesystem' ? 'drive-harddisk' : full ? 'user-trash-full' : 'user-trash';
	const label = type === 'home' ? 'Home' : type === 'filesystem' ? 'File System' : 'Trash';
	const image = await services.icons.lookup(iconName, size, scale);
	let tooltip = type === 'trash' && !full ? 'Trash is empty' : label;
	let info;
	let filesystemInfo;
	if (type !== 'trash') {
		try {
			info = await services.fs.stat(path);
			filesystemInfo = await queryIconFilesystemInfo(services.fs, path);
			tooltip = label + '\nSize: ' + formatFileSize(info.size) + '\nLast modified: ' + (info.mtime === null ? 'Unknown' : formatTimeForDisplay(Math.trunc(info.mtime / 1000)));
		} catch { /* no file info */ }
	}
	return {
		id: path, path, kind: 'special', iconType: type, label, iconName, url: image?.url ?? '', directory: true,
		hidden: false, opacity: 1, tooltip, info, filesystemInfo,
	};
}
