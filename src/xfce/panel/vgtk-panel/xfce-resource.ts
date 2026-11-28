// libxfce4util 4.21.0, libxfce4util/xfce-resource.c (config and data types).
// Copyright (c) 2003-2007 Benedikt Meurer <benny@xfce.org>.
// LGPL-2.0-or-later. Used by xfce_panel_plugin_lookup_rc_file,
// xfce_panel_plugin_save_location and xfce_panel_pixbuf_from_source. The
// lists are built per call from the guest environment instead of once per
// process, since the shell Worker serves several programs.

export enum XfceResourceType {
	Data,
	Config,
}

export interface ResourceServices {
	env?: Readonly<Record<string, string>>;
	fs: {
		stat(path: string): Promise<{ directory: boolean; kind?: string }>;
		mkdir(path: string, recursive?: boolean): Promise<void>;
	};
	// DATADIR and SYSCONFDIR of the build (libxfce4util meson.build:82-83);
	// /usr/share and /etc for a /usr prefix
	datadir?: string;
	sysconfdir?: string;
}

// _res_getenv: a fallback starting with ~ is relative to xfce_get_homedir
function resGetenv(env: Readonly<Record<string, string>>, variable: string, fallback: string): string {
	const result = env[variable];
	if (result !== undefined) return result;
	if (fallback.startsWith('~')) return (env.HOME || '/') + fallback.slice(1);
	return fallback;
}

// _res_remove_trailing_slashes and _res_remove_duplicates
function normalize(list: string[]): string[] {
	const result: string[] = [];
	for (const path of list) {
		let end = path.length;
		while (end > 0 && path[end - 1] === '/') end--;
		const trimmed = end === 0 ? '/' : path.slice(0, end);
		if (!result.includes(trimmed)) result.push(trimmed);
	}
	return result;
}

// _res_init for XFCE_RESOURCE_DATA and XFCE_RESOURCE_CONFIG; the first entry
// is the save location (_save[type])
export function xfceResourceDirs(services: Pick<ResourceServices, 'env' | 'datadir' | 'sysconfdir'>, type: XfceResourceType): string[] {
	const env = services.env ?? {};
	const datadir = services.datadir ?? '/usr/share';
	const sysconfdir = services.sysconfdir ?? '/etc';
	const list: string[] = [];

	// _res_split_and_append keeps only absolute entries
	const split = (dirs: string) => {
		for (const dir of dirs.split(':')) if (dir.startsWith('/')) list.push(dir);
	};
	if (type === XfceResourceType.Data) {
		list.push(resGetenv(env, 'XDG_DATA_HOME', '~/.local/share'));
		split(resGetenv(env, 'XDG_DATA_DIRS', datadir + ':/usr/local/share:/usr/share'));
		split(datadir);
	} else {
		list.push(resGetenv(env, 'XDG_CONFIG_HOME', '~/.config'));
		split(resGetenv(env, 'XDG_CONFIG_DIRS', sysconfdir + '/xdg:' + sysconfdir + '/xfce4:/etc/xdg'));
		split(sysconfdir + '/xdg');
	}
	return normalize(list);
}

// g_build_path (G_DIR_SEPARATOR_S, dir, filename, NULL)
function buildPath(dir: string, filename: string): string {
	const tail = filename.replace(/^\/+/, '');
	return dir.endsWith('/') ? dir + tail : dir + '/' + tail;
}

// xfce_resource_lookup
export async function xfceResourceLookup(services: ResourceServices, type: XfceResourceType, filename: string): Promise<string | null> {
	if (filename === '') return null;

	const wantDirectory = filename.endsWith('/');
	for (const dir of xfceResourceDirs(services, type)) {
		const path = buildPath(dir, filename);
		try {
			const info = await services.fs.stat(path);
			// G_FILE_TEST_IS_DIR or G_FILE_TEST_IS_REGULAR
			if (wantDirectory ? info.directory : !info.directory && (info.kind === undefined || info.kind === 'regular')) return path;
		} catch {
			// g_file_test is FALSE for a missing path
		}
	}
	return null;
}

// xfce_resource_save_location. xfce_mkdirhier creates with mode 0700,
// which FileSystem.mkdir cannot express.
export async function xfceResourceSaveLocation(services: ResourceServices, type: XfceResourceType, relpath: string, create: boolean): Promise<string | null> {
	const save = xfceResourceDirs(services, type)[0];
	if (relpath === '') return save;

	const path = buildPath(save, relpath);
	const dir = relpath.endsWith('/') ? path : path.slice(0, path.lastIndexOf('/')) || '/';
	if (create) {
		try {
			await services.fs.mkdir(dir, true);
		} catch {
			return null;
		}
	}
	return path;
}
