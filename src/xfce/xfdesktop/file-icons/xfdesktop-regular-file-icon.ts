// xfdesktop src/xfdesktop-regular-file-icon.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// GFileInfo and thumbnail operations through the worker platform.
import type { FileInfo, PlatformServices } from '../../../vgtk/platform/index.ts';
import type { DesktopFileIcon } from './xfdesktop-file-icon.ts';
import { isDesktopFile } from '../file-utils.ts';

function desktopEntry(contents: string): Map<string, string> {
	const fields = new Map<string, string>();
	let active = false;
	for (const line of contents.split(/\r?\n/)) {
		if (line.startsWith('[')) active = line === '[Desktop Entry]';
		if (!active || line.startsWith('#')) continue;
		const i = line.indexOf('=');
		if (i !== -1) fields.set(line.slice(0, i), line.slice(i + 1).replace(/\\([sntr\\])/g, (_, c: string) => ({ s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\' })[c] ?? c));
	}
	return fields;
}

export async function newRegularFileIcon(
	path: string, info: FileInfo, services: PlatformServices, size: number, scale: number, showThumbnails: boolean,
): Promise<DesktopFileIcon> {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const desktop = isDesktopFile({ name, mimeType: info.mimeType }) || name.endsWith('.desktop');
	let label = name;
	let iconName = info.directory ? 'folder' : info.mimeType?.replace('/', '-') ?? 'text-x-generic';
	let comment = '';
	let url = '';
	let release: (() => void) | undefined;
	if (desktop) {
		try {
			const fields = desktopEntry(new TextDecoder().decode(await services.fs.readFile(path)));
			const locale = (services.env.LC_MESSAGES || services.env.LANG || '').split('.')[0];
			label = fields.get('Name[' + locale + ']') || fields.get('Name[' + locale.split('_')[0] + ']') || fields.get('Name') || name;
			iconName = fields.get('Icon') || iconName;
			comment = fields.get('Comment') || '';
			if (iconName.startsWith('/')) {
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
		if (!icon && desktop) icon = await services.icons.lookup(iconName.replace(/\.(png|svg|xpm)$/i, ''), size, scale);
		if (!icon) icon = await services.icons.lookup(info.directory ? 'folder' : (info.mimeType?.split('/')[0] ?? 'text') + '-x-generic', size, scale);
		if (!icon) icon = await services.icons.lookup('document', size, scale);
		url = icon?.url ?? '';
	}
	const hidden = info.hidden ?? name.startsWith('.');
	return {
		id: path, path, label, iconName, url, release, hidden, directory: info.directory, kind: 'regular', info,
		opacity: hidden ? 0.5 : 1,
		tooltip: (comment ? comment + '\n' : '') + 'Name: ' + label + '\nType: ' + (info.mimeType ?? '') + '\nSize: ' + info.size + ' bytes',
	};
}
