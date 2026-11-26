// xfdesktop src/xfdesktop-regular-file-icon.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// GFileInfo and thumbnail operations through the worker platform.
import type { FileInfo, PlatformServices } from '../../../vgtk/platform/index.ts';
import { contentTypeDescription, formatFileSize, type DesktopFileIcon } from './xfdesktop-file-icon.ts';
import { formatTimeForDisplay, getDisplayName, isDesktopFile, parseKeyFile, keyFileString } from '../file-utils.ts';

// XfceRcSimple (libxfce4util 4.21.0), not GKeyFile: invalid lines
// are skipped, trailing whitespace is trimmed, unknown escapes preserved,
// and locale matching removes rightmost locale components only.
export function readDesktopRc(contents: Uint8Array, locale: string, language?: string): Map<string, string> {
	const entries = new Map<string, {value: string; localized: Map<string, string>}>();
	const locales = language === undefined ? [locale] : language.split(':');
	const match = (requested: string, candidate: string): number => {
		if (requested === candidate) return 50;
		if (!requested.startsWith(candidate)) return 0;
		return ({'@': 3, '.': 2, '_': 1} as Record<string, number>)[requested[candidate.length]] ?? 0;
	};
	const white = /[ \t\n\r\v\f]/;
	let group = '';
	for (let line of new TextDecoder().decode(contents).split('\n')) {
		line = line.replace(/^[ \t\r\v\f]+/, '');
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[')) {
			const end = line.lastIndexOf(']');
			if (end >= 1) group = line.slice(1, end);
			continue;
		}
		if (group !== 'Desktop Entry') continue;
		const eq = line.indexOf('=', 1);
		if (eq < 0) continue;
		let key = line.slice(0, eq).replace(/[ \t\r\v\f]+$/, '');
		if (key.length <= 1) continue;
		let translated: string | undefined;
		if (key.endsWith(']')) {
			const start = key.lastIndexOf('[');
			if (start <= 0 || start === key.length - 2) continue;
			translated = key.slice(start + 1, -1);
			key = key.slice(0, start);
			if (!locales.some(requested => match(requested, translated!) > 0) || (language === undefined && ['C', 'POSIX'].includes(locale))) continue;
		}
		let value = line.slice(eq + 1).replace(/^[ \t\r\v\f]+/, '');
		while (value && (value.endsWith('\r') || (white.test(value.at(-1)!) && value.at(-2) !== '\\'))) value = value.slice(0, -1);
		const escapes: Record<string, string> = {' ': ' ', n: '\n', t: '\t', r: '\r', '\\': '\\'};
		value = value.replace(/\\(.)/g, (whole, ch: string) => escapes[ch] ?? whole);
		let entry = entries.get(key);
		if (!entry) {
			entry = {value, localized: new Map()};
			entries.set(key, entry);
		}
		if (translated === undefined) entry.value = value;
		else entry.localized.set(translated, value);
	}
	const fields = new Map<string, string>();
	for (const [key, entry] of entries) {
		let value = entry.value;
		for (const requested of locales) {
			if (requested === 'C') break;
			let best = 0, bestValue: string | undefined;
			for (const candidate of [...entry.localized.keys()].sort()) {
				const score = match(requested, candidate);
				if (score > best) { best = score; bestValue = entry.localized.get(candidate); }
			}
			if (bestValue !== undefined) { value = bestValue; break; }
		}
		fields.set(key, value);
	}
	return fields;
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
	const label = await getDisplayName(path, { name, mimeType: info.mimeType }, file => services.fs.readFile(file), locale);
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
