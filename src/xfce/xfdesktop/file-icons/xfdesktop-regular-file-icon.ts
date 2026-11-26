// xfdesktop src/xfdesktop-regular-file-icon.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// GFileInfo and thumbnail operations through the worker platform.
import type { FileInfo, PlatformServices } from '../../../vgtk/platform/index.ts';
import { contentTypeDescription, formatFileSize, type DesktopFileIcon } from './xfdesktop-file-icon.ts';
import { formatTimeForDisplay, getDisplayName, isDesktopFile, parseKeyFile, keyFileString } from '../file-utils.ts';

import { readXfceRc } from './xfce-rc.ts';

export function readDesktopRc(contents: Uint8Array, locale: string, language?: string): Map<string, string> {
	return readXfceRc(contents, locale, language).get('Desktop Entry') ?? new Map();
}

// is_desktop_file_hidden: Xfce session matching uses literal semicolon
// boundaries, including the trailing semicolon.
export function isDesktopFileHidden(fields: Map<string, string> | undefined): boolean {
	const hidden = fields?.get('Hidden');
	if (hidden !== undefined && ['true', 'on', 'yes'].includes(hidden.toLowerCase())) return true;
	const includesXfce = (value: string) => value.startsWith('XFCE;') || value.includes(';XFCE;');
	const only = fields?.get('OnlyShowIn');
	const not = fields?.get('NotShowIn');
	return (only !== undefined && !includesXfce(only)) || (not !== undefined && includesXfce(not));
}

export function isFileHidden(name: string, info: FileInfo, fields?: Map<string, string>): boolean {
	return (info.hidden ?? name.startsWith('.')) || name.endsWith('~')
		|| ((info.mimeType === 'application/x-desktop' || name.endsWith('.desktop')) && isDesktopFileHidden(fields));
}

export async function newRegularFileIcon(
	path: string, info: FileInfo, services: PlatformServices, size: number, scale: number, showThumbnails: boolean,
): Promise<DesktopFileIcon> {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const desktop = isDesktopFile({ name, mimeType: info.mimeType });
	const locale = services.env.LC_ALL || services.env.LC_MESSAGES || services.env.LANG || 'C';
	const label = await getDisplayName(path, { name, mimeType: info.mimeType }, file => services.fs.readFile(file), locale, services.env.LANGUAGE);
	let iconName = info.directory ? 'folder' : info.mimeType?.replace('/', '-') ?? 'text-x-generic';
	let comment = '';
	let fields: Map<string, string> | undefined;
	let url = '';
	let release: (() => void) | undefined;
	if (desktop || name.endsWith('.desktop')) {
		try {
			const contents = await services.fs.readFile(path);
			fields = readDesktopRc(contents, locale, services.env.LANGUAGE);
			comment = fields.get('Comment') || '';
			if (desktop) iconName = keyFileString(parseKeyFile(contents).get('Desktop Entry'), 'Icon') || iconName;
			if (iconName.startsWith('/') && !(await services.fs.stat(iconName)).directory) {
				const file = await services.fs.openUrl(iconName);
				url = file.url;
				release = () => services.fs.releaseUrl(file.releaseId);
			}
		} catch {
			// Keep the file icon when the entry or custom icon cannot be loaded.
		}
	} else if (showThumbnails && !info.directory) {
		try {
			if (info.mimeType === 'image/svg+xml') {
				const file = await services.fs.openUrl(path);
				url = file.url;
				release = () => services.fs.releaseUrl(file.releaseId);
			} else {
				const thumbnail = await services.thumbnails.lookup(path, size, scale);
				if (thumbnail) {
					url = thumbnail.url;
					release = () => services.thumbnails.release(thumbnail.releaseId);
				}
			}
		} catch {
			// Thumbnail generation failure uses the themed file icon.
		}
	}
	if (!url) {
		let icon = await services.icons.lookup(iconName, size, scale);
		if (!icon && desktop) icon = await services.icons.lookup(iconName.replace(/\.(png|svg|xpm)$/, ''), size, scale);
		if (!icon) icon = await services.icons.lookup(info.directory ? 'folder' : (info.mimeType?.split('/')[0] ?? 'text') + '-x-generic', size, scale);
		if (!icon) icon = await services.icons.lookup('document', size, scale);
		url = icon?.url ?? '';
	}
	const hidden = isFileHidden(name, info, fields);
	const dataHome = services.env.XDG_DATA_HOME || (services.env.HOME ? services.env.HOME + '/.local/share' : '');
	const dataDirs = [dataHome, ...(services.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean);
	const description = await contentTypeDescription(info.mimeType, path => services.fs.readFile(path), dataDirs);
	return {
		id: path, path, label, iconName, url, release, hidden, directory: info.directory, kind: 'regular', info,
		opacity: 1,
		tooltip: (comment ? comment + '\n' : '') + 'Name: ' + label + '\nType: ' + description + '\nSize: ' + formatFileSize(info.size) + '\nLast modified: ' + (info.mtime === null ? 'Unknown' : formatTimeForDisplay(Math.trunc(info.mtime / 1000))),
	};
}
