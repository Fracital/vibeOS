// libxfce4util 4.21.0 libxfce4util/xfce-resource.c, the XDG base types
// (cache, data, config, state) xfdesktop looks files up in.
// SPDX-License-Identifier: LGPL-2.0-or-later
// Defaults are the wasm build's compile flags (compile_commands.json of
// .parity/xfce-deps/build-libxfce4util-4.21.0): DATADIR /usr/share,
// SYSCONFDIR /etc, DEFAULT_XDG_DATA_DIRS /usr/share:/usr/local/share:/usr/share,
// DEFAULT_XDG_CONFIG_DIRS /etc/xdg:/etc/xfce4:/etc/xdg.
import type { FileSystem } from '../../../vgtk/platform/index.ts';

export const enum XfceResourceType {
	Data = 0,
	Config = 1,
	Icons = 2,
	Themes = 3,
	Cache = 4,
	State = 5,
}

export interface XfceResourceServices {
	env: Readonly<Record<string, string>>;
	fs: Pick<FileSystem, 'stat' | 'mkdir'>;
}

const DEFAULT_XDG_CACHE_HOME = '~/.cache';
const DEFAULT_XDG_DATA_HOME = '~/.local/share';
const DEFAULT_XDG_CONFIG_HOME = '~/.config';
const DEFAULT_XDG_STATE_HOME = '~/.local/state';
const DEFAULT_XDG_DATA_DIRS = '/usr/share:/usr/local/share:/usr/share';
const DEFAULT_XDG_CONFIG_DIRS = '/etc/xdg:/etc/xfce4:/etc/xdg';
const DATADIR = '/usr/share';
const SYSCONFDIR = '/etc';

interface ResourceState {
	save: Map<XfceResourceType, string>;
	list: Map<XfceResourceType, string[]>;
}

// _inited, _save and _list are per process; one worker has one services
// bundle.
const states = new WeakMap<object, Promise<ResourceState>>();

// g_build_path (G_DIR_SEPARATOR_S, a, b): one separator between the parts.
export function gBuildPath(...parts: string[]): string {
	let result = '';
	for (const part of parts) {
		if (!part) continue;
		if (!result) result = part;
		else result = result.replace(/\/+$/, '') + '/' + part.replace(/^\/+/, '');
	}
	return result;
}

// xfce-fileutils.c xfce_get_homedir: g_get_home_dir, HOME first.
function homeDir(env: Readonly<Record<string, string>>): string {
	return env.HOME || '/';
}

// xfce-resource.c _res_getenv
function resGetenv(env: Readonly<Record<string, string>>, variable: string, fallback: string): string {
	const result = env[variable];
	if (result === undefined) {
		if (fallback[0] === '~') return homeDir(env) + fallback.slice(1);
		return fallback;
	}
	return result;
}

// xfce-miscutils.c xfce_mkdirhier: FALSE when a part cannot be made.
export async function xfceMkdirhier(fs: Pick<FileSystem, 'stat' | 'mkdir'>, path: string): Promise<boolean> {
	try {
		if ((await fs.stat(path)).directory) return true;
		return false;
	} catch {
		// missing: create it with its parents
	}
	try {
		await fs.mkdir(path, true);
		return true;
	} catch {
		try {
			return (await fs.stat(path)).directory;
		} catch {
			return false;
		}
	}
}

// xfce-resource.c _res_split_and_append: absolute entries only.
function resSplitAndAppend(list: string[], dirList: string): void {
	for (const dir of dirList.split(':')) if (dir.startsWith('/')) list.push(dir);
}

// xfce-resource.c _res_remove_trailing_slashes
function resRemoveTrailingSlashes(list: string[]): string[] {
	return list.map(path => {
		let len = path.length;
		while (len > 0 && path[len - 1] === '/') --len;
		return len === 0 ? '/' : path.slice(0, len);
	});
}

// xfce-resource.c _res_remove_duplicates
function resRemoveDuplicates(list: string[]): string[] {
	const result: string[] = [];
	for (const path of list) if (!result.includes(path)) result.push(path);
	return result;
}

// xfce-resource.c _res_init
async function resInit(services: XfceResourceServices): Promise<ResourceState> {
	const { env, fs } = services;
	const save = new Map<XfceResourceType, string>();
	const list = new Map<XfceResourceType, string[]>();
	for (const type of [XfceResourceType.Data, XfceResourceType.Config, XfceResourceType.Icons, XfceResourceType.Themes, XfceResourceType.Cache, XfceResourceType.State]) list.set(type, []);

	for (const [type, variable, fallback] of [
		[XfceResourceType.Cache, 'XDG_CACHE_HOME', DEFAULT_XDG_CACHE_HOME],
		[XfceResourceType.Data, 'XDG_DATA_HOME', DEFAULT_XDG_DATA_HOME],
		[XfceResourceType.Config, 'XDG_CONFIG_HOME', DEFAULT_XDG_CONFIG_HOME],
		[XfceResourceType.State, 'XDG_STATE_HOME', DEFAULT_XDG_STATE_HOME],
	] as const) {
		const dir = resGetenv(env, variable, fallback);
		if (!await xfceMkdirhier(fs, dir)) {
			console.warn('Invalid ' + variable + ' directory `' + dir + '\', program may behave incorrectly.');
		}
		save.set(type, dir);
		list.get(type)!.unshift(dir);
	}

	resSplitAndAppend(list.get(XfceResourceType.Data)!, resGetenv(env, 'XDG_DATA_DIRS', DEFAULT_XDG_DATA_DIRS));
	resSplitAndAppend(list.get(XfceResourceType.Data)!, DATADIR);
	resSplitAndAppend(list.get(XfceResourceType.Config)!, resGetenv(env, 'XDG_CONFIG_DIRS', DEFAULT_XDG_CONFIG_DIRS));
	resSplitAndAppend(list.get(XfceResourceType.Config)!, SYSCONFDIR + '/xdg');

	// local icons dir first, then backward compatibility, data dirs and the fallbacks
	const icons = list.get(XfceResourceType.Icons)!;
	save.set(XfceResourceType.Icons, gBuildPath(save.get(XfceResourceType.Data)!, 'icons'));
	icons.unshift(save.get(XfceResourceType.Icons)!);
	icons.push(gBuildPath(homeDir(env), '.icons'));
	for (const dir of list.get(XfceResourceType.Data)!) icons.push(gBuildPath(dir, 'icons'));
	icons.push('/usr/share/pixmaps', '/usr/local/share/pixmaps', DATADIR + '/share/pixmaps');

	const themes = list.get(XfceResourceType.Themes)!;
	save.set(XfceResourceType.Themes, gBuildPath(homeDir(env), '.themes'));
	themes.unshift(save.get(XfceResourceType.Themes)!);
	for (const dir of list.get(XfceResourceType.Data)!) themes.push(gBuildPath(dir, 'themes'));

	// Remove trailing slashes, then duplicates
	for (const [type, paths] of list) list.set(type, resRemoveDuplicates(resRemoveTrailingSlashes(paths)));
	return { save, list };
}

function resState(services: XfceResourceServices): Promise<ResourceState> {
	let state = states.get(services);
	if (!state) {
		state = resInit(services);
		states.set(services, state);
	}
	return state;
}

// xfce-resource.c xfce_resource_dirs
export async function xfceResourceDirs(services: XfceResourceServices, type: XfceResourceType): Promise<string[]> {
	return [...(await resState(services)).list.get(type)!];
}

// xfce-resource.c xfce_resource_lookup: the first regular file (or, for a
// name ending in '/', directory) in the search path.
export async function xfceResourceLookup(services: XfceResourceServices, type: XfceResourceType, filename: string): Promise<string | null> {
	if (!filename) {
		console.error('xfce_resource_lookup: assertion \'filename != NULL && *filename != \'\\0\'\' failed');
		return null;
	}
	const state = await resState(services);
	const wantDir = filename.endsWith('/');
	for (const dir of state.list.get(type)!) {
		const path = gBuildPath(dir, filename);
		try {
			// g_file_test follows symbolic links
			const info = await services.fs.stat(path);
			if (wantDir ? info.directory : (info.kind ?? (info.directory ? 'directory' : 'regular')) === 'regular') return path;
		} catch {
			// g_file_test is FALSE; the next directory is tried
		}
	}
	return null;
}

// xfce-resource.c xfce_resource_save_location
export async function xfceResourceSaveLocation(services: XfceResourceServices, type: XfceResourceType, relpath: string | null, create: boolean): Promise<string | null> {
	const state = await resState(services);
	if (relpath == null || relpath === '') return state.save.get(type)!;
	const path = gBuildPath(state.save.get(type)!, relpath);
	if (relpath.endsWith('/')) {
		if (create && !await xfceMkdirhier(services.fs, path)) return null;
	} else {
		const dir = path.slice(0, path.lastIndexOf('/')) || '/';
		if (create && !await xfceMkdirhier(services.fs, dir)) return null;
	}
	return path;
}
