// xfdesktop src/xfdesktop-special-file-icon.c, 37729c47.
// Copyright (c) 2006-2007,2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { PlatformServices } from '../../../vgtk/platform/index.ts';
import type { DesktopFileIcon } from './xfdesktop-file-icon.ts';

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
	return {
		id: path, path, kind: 'special', iconType: type, label, iconName, url: image?.url ?? '', directory: true,
		hidden: false, opacity: 1, tooltip: type === 'trash' && !full ? 'Trash is empty' : label,
	};
}
