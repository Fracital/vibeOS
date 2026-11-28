// libxfce4ui 4.21.9 xfce-dialogs.c: xfce_dialog_show_help_with_version as
// called by xfce4_notifyd_show_help (dlg, "notifyd", "start", NULL, NULL).
// Copyright (c) 2006-2007 Benedikt Meurer, 2019 The Xfce Development Team;
// LGPL-2.0-or-later.
import type { FileSystem } from '../../../vgtk/platform/types.ts';

// MANUAL_WEBSITE default and libxfce4util 4.21.0 VERSION_SHORT, which
// xfce_version_string returns when no version is passed.
const manualWebsite = 'https://docs.xfce.org/help.php';
const xfceVersion = '4.21';

// setlocale (LC_MESSAGES, NULL) after gtk_init's setlocale (LC_ALL, ""),
// cut at the first '.' to drop the encoding.
export function helpLocale(env: Readonly<Record<string, string>>): string {
	const name = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
	return name.split('.')[0] || 'C';
}

export function helpUri(env: Readonly<Record<string, string>>): string {
	return manualWebsite + '?version=' + xfceVersion + '&locale=' + helpLocale(env) + '&component=notifyd&page=start';
}

// xfce_rc_config_open (XFCE_RESOURCE_CONFIG, "xfce4/help.rc"): the user
// file in XDG_CONFIG_HOME, then each XDG_CONFIG_DIRS file.
export function helpRcPaths(env: Readonly<Record<string, string>>): { user: string | null; system: string[] } {
	const home = env.XDG_CONFIG_HOME || (env.HOME ? env.HOME + '/.config' : '');
	return {
		user: home.startsWith('/') ? home.replace(/\/+$/, '') + '/xfce4/help.rc' : null,
		system: (env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(p => p.startsWith('/')).map(p => p.replace(/\/+$/, '') + '/xfce4/help.rc'),
	};
}

// Entries before the first [group] line belong to the NULL group, the one
// help.rc uses.
function rootLines(text: string): { lines: string[]; end: number } {
	const lines = text.split('\n');
	const end = lines.findIndex(line => /^\s*\[.*\]\s*$/.test(line));
	return { lines, end: end === -1 ? lines.length : end };
}
export function readRcEntry(text: string, key: string): string | undefined {
	const { lines, end } = rootLines(text);
	let value: string | undefined;
	for (const line of lines.slice(0, end)) {
		if (/^\s*#/.test(line)) continue;
		const at = line.indexOf('=');
		if (at !== -1 && line.slice(0, at).trim() === key) value = line.slice(at + 1).trim();
	}
	return value;
}
// xfce_rc_read_bool_entry.
export function rcBool(value: string | undefined, fallback: boolean): boolean {
	if (value === undefined) return fallback;
	return ['true', 'on', 'yes'].includes(value.toLowerCase());
}
export function writeRcEntry(text: string, key: string, value: string): string {
	const { lines, end } = rootLines(text);
	const index = lines.slice(0, end).findIndex(line => !/^\s*#/.test(line) && line.includes('=') && line.slice(0, line.indexOf('=')).trim() === key);
	if (index !== -1) lines[index] = key + '=' + value;
	else {
		const at = end === lines.length && lines.at(-1) === '' ? lines.length - 1 : end;
		lines.splice(at, 0, key + '=' + value);
	}
	const out = lines.join('\n');
	return out.endsWith('\n') ? out : out + '\n';
}

async function readText(fs: FileSystem, path: string): Promise<string | undefined> {
	try { return new TextDecoder().decode(await fs.readFile(path)); } catch { return undefined; }
}

export async function readAutoOnline(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<boolean> {
	const { user, system } = helpRcPaths(env);
	for (const path of [user, ...system]) {
		if (!path) continue;
		const text = await readText(fs, path);
		const value = text === undefined ? undefined : readRcEntry(text, 'auto-online');
		if (value !== undefined) return rcBool(value, false);
	}
	return false;
}

// xfce_dialog_show_help_auto_toggled: opened read-write, so the save
// location's directories are created and the user file is rewritten.
export async function writeAutoOnline(fs: FileSystem, env: Readonly<Record<string, string>>, active: boolean): Promise<void> {
	const { user } = helpRcPaths(env);
	if (!user) return;
	const text = (await readText(fs, user)) ?? '';
	await fs.mkdir(user.slice(0, user.lastIndexOf('/')), true);
	await fs.writeFile(user, new TextEncoder().encode(writeRcEntry(text, 'auto-online', active ? 'true' : 'false')));
}
