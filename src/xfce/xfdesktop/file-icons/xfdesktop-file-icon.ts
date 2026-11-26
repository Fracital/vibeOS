// xfdesktop src/xfdesktop-file-icon.c, 37729c47.
// Copyright (c) 2006-2007,2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { FileInfo, FileSystem } from '../../../vgtk/platform/index.ts';
import { ContentTypeHierarchy } from '../file-utils.ts';
// The shared platform's GuestStatFs result, retained verbatim. This
// structural subset also permits builds against the pre-statfs platform.
export interface IconFilesystemInfo {
	type: string;
	filesystemId: string;
	totalBytes: number | null;
	freeBytes: number | null;
	availableBytes: number | null;
	usedBytes?: number;
	maxNameLength?: number;
	capacityScope?: 'origin' | 'mount' | 'shared-kernel';
}

export async function queryIconFilesystemInfo(
	fs: FileSystem, path: string,
): Promise<IconFilesystemInfo | undefined> {
	const source = fs as FileSystem & {statfs?(path: string): Promise<IconFilesystemInfo>};
	try { return await source.statfs?.(path); }
	catch { return undefined; }
}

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
	info?: FileInfo;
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

// Share the guest's XDG MIME database between icons in one model reload.
// Higher-priority data directories override aliases from lower ones.
export function iconMimeDataDirs(env: Record<string, string | undefined>): string[] {
	const home = env.XDG_DATA_HOME || (env.HOME ? env.HOME + '/.local/share' : '');
	return [home, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean);
}

export async function loadIconMimeHierarchy(
	readFile: (path: string) => Promise<Uint8Array>, dataDirs: readonly string[],
): Promise<ContentTypeHierarchy> {
	const files = await Promise.all(dataDirs.map(async dir => {
		try { return new TextDecoder().decode(await readFile(dir + '/mime/aliases')); }
		catch { return ''; }
	}));
	return new ContentTypeHierarchy(files.reverse().join('\n'));
}

// C-locale description from the guest shared-mime-info database.
export async function contentTypeDescription(
	type: string | undefined, readFile: (path: string) => Promise<Uint8Array>, dataDirs: string[],
	hierarchy?: ContentTypeHierarchy,
): Promise<string> {
	const mime = (hierarchy ?? await loadIconMimeHierarchy(readFile, dataDirs)).canonical(type || 'application/octet-stream');
	if (/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/.test(mime)) {
		for (const dir of dataDirs) {
			try {
				const xml = new TextDecoder().decode(await readFile(dir + '/mime/' + mime + '.xml'));
				const comment = /<comment>([^<]*)<\/comment>/.exec(xml)?.[1];
				if (comment !== undefined) return comment.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|apos|quot);/g, (entity, name: string) => {
					if (name[0] === '#') {
						const value = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
						return value <= 0x10ffff ? String.fromCodePoint(value) : entity;
					}
					return ({amp:'&',lt:'<',gt:'>',apos:"'",quot:'"'} as Record<string,string>)[name];
				});
			} catch { /* GIO falls back when the MIME description is not installed. */ }
		}
	}
	return mime + ' type';
}
