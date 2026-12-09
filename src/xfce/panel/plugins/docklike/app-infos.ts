// xfce4-docklike-plugin 0.5.1, src/AppInfos.cpp. GPL-3.0-or-later.
//
// The wasm build walks XDG_DATA_DIRS with ftw () (vibeOS ftw.c) and loads
// each .desktop with g_desktop_app_info_new_from_filename. Here the garcon
// service lists the desktop files, which are put back into ftw's directory
// preorder, and each file is read again from the guest so the keys GIO
// reads (unlocalized Name, Exec, StartupWMClass, Icon, Actions) and its
// load checks (first group, Type, TryExec, Exec program) stay those of GIO.
// garcon leaves out Hidden=true files, which GIO loads.
import type { DesktopAction, DesktopEntry, FileSystem, Garcon, Launcher } from '../../../../vgtk/platform/index.ts';
import { KeyFile } from './keyfile.ts';
import { StoreMap } from './store.ts';
import { getWord, pathBasename, pathDirname, toLowercase, trim } from './helpers.ts';

// what Docklike keeps of a GDesktopAppInfo
export interface GDesktopAppInfo {
	entry: DesktopEntry;
	// g_desktop_app_info_list_actions: the Actions key as listed
	actions: string[];
	// g_desktop_app_info_get_action_name: the localized Name, or "Unnamed"
	actionNames: Map<string, string>;
	// g_desktop_app_info_launch_action only spawns an action that has Exec
	actionExecs: Set<string>;
}

export interface AppInfoServices {
	fs: Pick<FileSystem, 'readFile' | 'stat'>;
	garcon: Pick<Garcon, 'listApplications' | 'subscribe'>;
	launcher: Pick<Launcher, 'launch' | 'spawn'>;
	env: Readonly<Record<string, string>>;
	warn(message: string): void;
}

export class AppInfo {
	constructor(readonly mId: string, readonly mPath: string, readonly mIcon: string, readonly mName: string,
		private readonly services: AppInfoServices | null = null, readonly mGAppInfo: GDesktopAppInfo | null = null) {}

	getActions(): readonly string[] | null { return this.mGAppInfo ? this.mGAppInfo.actions : null; }

	launch(): void {
		if (this.mGAppInfo && this.services) {
			const services = this.services;
			services.launcher.launch(this.mGAppInfo.entry).catch(error => {
				services.warn('Failed to launch app \'' + this.mName + '\': ' + String(error));
			});
		}
	}

	launchAction(action: string): void {
		if (this.mGAppInfo && this.services && this.mGAppInfo.actionExecs.has(action))
			void this.services.launcher.launch(this.mGAppInfo.entry, { action }).catch(() => {});
	}

	// libxfce4ui 4.21.9 in the wasm build: LIBXFCE4UI_CHECK_VERSION (4, 21, 0)
	// picks xfce-desktop-item-edit; g_spawn_command_line_async splits the
	// g_shell_quote'd path back into one argument
	edit(): void {
		if (!this.services) return;
		const services = this.services;
		services.launcher.spawn(['xfce-desktop-item-edit', this.mPath]).catch(error => {
			services.warn('Failed to open edit dialog: ' + String(error));
		});
	}
}

// g_key_file_get_locale_string with g_get_language_names (): the locale
// without codeset, then without modifier, language and modifier, language,
// then the untranslated key
export function localeString(file: KeyFile, group: string, key: string, locale: string): string | null {
	const match = /^([^_.@]+)(_[^.@]+)?(\.[^@]+)?(@.+)?$/.exec(locale);
	const names: string[] = [];
	if (match && locale !== 'C' && locale !== 'POSIX') {
		const [, lang, territory = '', , modifier = ''] = match;
		for (const name of [lang + territory + modifier, lang + territory, lang + modifier, lang])
			if (!names.includes(name)) names.push(name);
	}
	for (const name of names) {
		const value = file.getString(group, key + '[' + name + ']');
		if (value !== null) return value;
	}
	return file.getString(group, key);
}

// the first word of g_shell_parse_argv, or null when it fails
export function shellFirstArgument(command: string): string | null {
	let i = 0, word = '', started = false;
	while (i < command.length && /[ \t\n]/.test(command[i])) i++;
	if (command[i] === '#') return null;
	for (; i < command.length; i++) {
		const c = command[i];
		if (/[ \t\n]/.test(c)) break;
		started = true;
		if (c === '\\') {
			i++;
			if (i >= command.length) return null;
			if (command[i] !== '\n') word += command[i];
		} else if (c === '\'') {
			const end = command.indexOf('\'', i + 1);
			if (end < 0) return null;
			word += command.slice(i + 1, end);
			i = end;
		} else if (c === '"') {
			let j = i + 1;
			for (; j < command.length && command[j] !== '"'; j++) {
				if (command[j] === '\\' && j + 1 < command.length && '$`"\\\n'.includes(command[j + 1])) {
					j++;
					if (command[j] !== '\n') word += command[j];
				} else word += command[j];
			}
			if (j >= command.length) return null;
			i = j;
		} else word += c;
	}
	return started ? word : null;
}

export class AppInfos {
	mXdgDataDirs: string[] = [];
	readonly mAppInfoWMClasses = new StoreMap<string, AppInfo>();
	readonly mAppInfoIds = new StoreMap<string, AppInfo>();
	readonly mAppInfoNames = new StoreMap<string, AppInfo>();
	readonly mAppInfoUserSet = new StoreMap<string, AppInfo>();
	private mMonitor: (() => void) | null = null;
	// the last garcon list, which Xfw's window icons also read
	entries: readonly DesktopEntry[] = [];
	private programs = new Map<string, Promise<boolean>>();
	private loading: Promise<void> = Promise.resolve();

	mExcludedBinaries = new Set([
		'env', 'exo-open', 'xfce-open', 'xdg-open',
		'bash', 'dash', 'ksh', 'sh', 'tcsh', 'zsh',
	]);

	// some aliases we are obliged to use: these should be reserved for our apps
	// and restricted as much as possible
	mIdMap = new Map([
		// the best we can do is to group all panel/plugin dialogs together
		['xfce4-panel', 'panel-preferences'],
		['wrapper-2.0', 'panel-preferences'],
	]);

	constructor(private readonly services: AppInfoServices) {}

	// g_get_user_data_dir, then g_get_system_data_dirs
	private dataDirs(): string[] {
		const env = this.services.env;
		return [env.XDG_DATA_HOME || (env.HOME || '/root') + '/.local/share',
			...(env.XDG_DATA_DIRS || '/usr/local/share/:/usr/share/').split(':').filter(Boolean)];
	}

	private async isDir(path: string): Promise<boolean> {
		try { return (await this.services.fs.stat(path)).directory; } catch { return false; }
	}

	// the top directories of findXDGDirectories; ftw () pushes each top
	// directory first, so mXdgDataDirs.front () is the first that exists
	private async findXDGDirectories(): Promise<string[]> {
		const dirSet = new Set<string>();
		const candidates: string[] = [];
		for (let dir of this.dataDirs()) {
			dir += dir.endsWith('/') ? 'applications/' : '/applications/';
			if (!dirSet.has(dir)) {
				dirSet.add(dir);
				candidates.push(dir);
			}
		}
		const exists = await Promise.all(candidates.map(dir => this.isDir(dir)));
		return candidates.filter((_, i) => exists[i]);
	}

	// g_find_program_for_path: an absolute or relative path is tested as is,
	// a bare name against every PATH entry
	private findProgram(program: string, workingDir: string | null): Promise<boolean> {
		const key = program + '\0' + (workingDir ?? '');
		let found = this.programs.get(key);
		if (found) return found;
		const executable = async (path: string) => {
			try {
				const info = await this.services.fs.stat(path);
				return !info.directory && info.executable !== false;
			} catch { return false; }
		};
		found = (async () => {
			if (program.includes('/')) {
				const path = program.startsWith('/') || !workingDir ? program : workingDir + '/' + program;
				return executable(path);
			}
			const dirs = (this.services.env.PATH || '/bin:/usr/bin:.').split(':');
			const results = await Promise.all(dirs.map(dir => {
				const base = dir === '' || dir === '.' ? workingDir ?? '.' : dir;
				return executable(base.replace(/\/+$/, '') + '/' + program);
			}));
			return results.some(Boolean);
		})();
		this.programs.set(key, found);
		return found;
	}

	// g_desktop_app_info_new_from_filename and g_desktop_app_info_load_from_keyfile
	private async newFromFilename(path: string): Promise<{ file: KeyFile; info: GDesktopAppInfo; name: string | null } | null> {
		let text: string;
		try { text = new TextDecoder().decode(await this.services.fs.readFile(path)); } catch { return null; }
		const file = new KeyFile();
		if (!file.loadFromData(text)) return null;
		if (file.getGroups()[0] !== 'Desktop Entry') return null;
		if (file.getString('Desktop Entry', 'Type') !== 'Application') return null;
		const workingDir = file.getString('Desktop Entry', 'Path');
		const tryExec = file.getString('Desktop Entry', 'TryExec');
		if (tryExec && !(await this.findProgram(tryExec, workingDir))) return null;
		const exec = file.getString('Desktop Entry', 'Exec');
		if (exec) {
			const argv0 = shellFirstArgument(exec);
			if (argv0 === null || !(await this.findProgram(argv0, workingDir))) return null;
		}
		const env = this.services.env;
		const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
		const id = pathBasename(path);
		const actions = file.getStringList('Desktop Entry', 'Actions') ?? [];
		const actionNames = new Map<string, string>(), actionExecs = new Set<string>();
		const launchActions: DesktopAction[] = [];
		for (const action of actions) {
			const group = 'Desktop Action ' + action;
			const name = localeString(file, group, 'Name', locale) ?? 'Unnamed';
			actionNames.set(action, name);
			const actionExec = file.getString(group, 'Exec');
			if (actionExec) {
				actionExecs.add(action);
				launchActions.push({ id: action, name, exec: actionExec, icon: file.getString(group, 'Icon') ?? undefined });
			}
		}
		// the DesktopEntry the launcher service spawns from (g_app_info_launch)
		const string = (key: string) => file.getString('Desktop Entry', key) ?? undefined;
		const list = (key: string) => file.getStringList('Desktop Entry', key) ?? [];
		const entry: DesktopEntry = {
			id, path, name: localeString(file, 'Desktop Entry', 'Name', locale) ?? id,
			genericName: localeString(file, 'Desktop Entry', 'GenericName', locale) ?? undefined,
			comment: localeString(file, 'Desktop Entry', 'Comment', locale) ?? undefined,
			icon: string('Icon'), exec: exec ?? undefined, tryExec: tryExec ?? undefined,
			terminal: file.getBoolean('Desktop Entry', 'Terminal'), pathDirectory: workingDir ?? undefined,
			categories: list('Categories'), keywords: list('Keywords'),
			hidden: file.getBoolean('Desktop Entry', 'Hidden'), noDisplay: file.getBoolean('Desktop Entry', 'NoDisplay'),
			startupNotify: file.getBoolean('Desktop Entry', 'StartupNotify'), actions: launchActions,
		};
		return { file, info: { entry, actions, actionNames, actionExecs }, name: localeString(file, 'Desktop Entry', 'Name', locale) };
	}

	private registerLoadedEntry(id: string, lowerId: string, path: string, loaded: { file: KeyFile; info: GDesktopAppInfo; name: string | null }): void {
		if (this.mAppInfoIds.get(lowerId) !== null)
			return;
		const { file, info: gAppInfo } = loaded;

		let name = loaded.name ?? id;

		const icon = file.getString('Desktop Entry', 'Icon') ?? '';

		const info = new AppInfo(id, path, icon, name, this.services, gAppInfo);
		this.mAppInfoIds.set(lowerId, info);

		name = file.getString('Desktop Entry', 'Name') ?? '';

		if (name !== '') {
			name = toLowercase(trim(name));

			if (!name.includes(' '))
				if (name !== lowerId)
					this.mAppInfoNames.set(name, info);
		}

		let exec: string;
		const execValue = file.getString('Desktop Entry', 'Exec');
		if (execValue !== null && execValue !== '') {
			const execLine = toLowercase(pathBasename(trim(execValue)));
			exec = getWord(execLine, 0);

			if (exec !== lowerId && exec !== name && !this.mExcludedBinaries.has(exec))
				this.mAppInfoNames.set(exec, info);
		}

		const wmclassValue = file.getString('Desktop Entry', 'StartupWMClass');
		if (wmclassValue !== null && wmclassValue !== '') {
			const wmclass = toLowercase(trim(wmclassValue));
			this.mAppInfoWMClasses.set(wmclass, info);
		}
	}

	async loadDesktopEntry(xdgDir: string, filename: string): Promise<void> {
		if (!filename.endsWith('.desktop'))
			return;

		const id = pathBasename(filename, true);
		const lowerId = toLowercase(id);
		if (this.mAppInfoIds.get(lowerId) !== null)
			return;

		const path = xdgDir + filename;
		const loaded = await this.newFromFilename(path);
		if (loaded === null)
			return;
		this.registerLoadedEntry(id, lowerId, path, loaded);
	}

	// loadXDGDirectories over the garcon list: each top directory in order,
	// and inside it the directories in the preorder ftw () visits them
	async loadXDGDirectories(): Promise<void> {
		let entries: DesktopEntry[];
		try { entries = await this.services.garcon.listApplications(); } catch { entries = []; }
		this.entries = entries;
		const tops = this.mXdgDataDirs;
		const rank = new Map<string, number>();
		const keyed = entries.map((entry, order) => {
			const top = tops.findIndex(dir => entry.path.startsWith(dir));
			const dir = pathDirname(entry.path) + '/';
			if (top >= 0) {
				let walk = tops[top];
				for (const part of dir.slice(walk.length).split('/').filter(Boolean)) {
					if (!rank.has(walk)) rank.set(walk, rank.size);
					walk += part + '/';
				}
				if (!rank.has(walk)) rank.set(walk, rank.size);
			}
			return { entry, top: top < 0 ? tops.length : top, rank: rank.get(dir) ?? Infinity, order, dir };
		});
		keyed.sort((a, b) => a.top - b.top || a.rank - b.rank || a.order - b.order);
		// Read and validate all .desktop files in parallel, then register in exact
		// keyed order so directory precedence is unchanged.
		const loadedList = await Promise.all(keyed.map(async ({ entry, dir }) => {
			const filename = pathBasename(entry.path);
			if (!filename.endsWith('.desktop')) return null;
			const id = pathBasename(filename, true);
			const lowerId = toLowercase(id);
			const path = dir + filename;
			const loaded = await this.newFromFilename(path);
			return loaded ? { id, lowerId, path, loaded } : null;
		}));
		for (const item of loadedList) {
			if (item) this.registerLoadedEntry(item.id, item.lowerId, item.path, item.loaded);
		}
	}

	// loadDesktopEntry (dirname, basename) concatenates without a separator,
	// so a launcher outside the loaded directories never loads; only an id
	// the XDG walk already loaded can be user-set
	private async addUserSetApp(classId: string, filename: string): Promise<boolean> {
		await this.loadDesktopEntry(pathDirname(filename), pathBasename(filename));

		const id = toLowercase(pathBasename(filename, true));
		const info = this.mAppInfoIds.get(id);
		if (info !== null) {
			this.mAppInfoUserSet.set(toLowercase(classId), info);
			return true;
		}

		return false;
	}

	async init(userSetApps: [string[], string[]], drawGroups: () => void): Promise<void> {
		this.mMonitor = this.services.garcon.subscribe(() => {
			this.loading = this.loading.then(async () => {
				this.mAppInfoIds.clear();
				this.mAppInfoNames.clear();
				this.mAppInfoWMClasses.clear();
				this.programs.clear();
				await this.loadXDGDirectories();
				drawGroups();
			}).catch(error => this.services.warn(String(error)));
		});

		this.mXdgDataDirs = await this.findXDGDirectories();
		await this.loadXDGDirectories();

		const [ids, paths] = userSetApps;
		for (let i = 0; i < ids.length && i < paths.length; i++)
			await this.addUserSetApp(ids[i], paths[i]);
	}

	finalize(): void {
		this.mXdgDataDirs = [];
		this.mAppInfoWMClasses.clear();
		this.mAppInfoIds.clear();
		this.mAppInfoNames.clear();
		this.mAppInfoUserSet.clear();
		this.mMonitor?.();
		this.mMonitor = null;
	}

	private translateId(id: string): string {
		return this.mIdMap.get(id) ?? id;
	}

	search(id: string): AppInfo {
		id = this.translateId(id);

		let ai = this.mAppInfoWMClasses.get(id);
		if (ai !== null)
			return ai;

		ai = this.mAppInfoIds.get(id);
		if (ai !== null)
			return ai;

		ai = this.mAppInfoNames.get(id);
		if (ai !== null)
			return ai;

		// Try to use just the first word of the window class; so that
		// virtualbox manager, virtualbox machine get grouped together etc.
		const pos = id.indexOf(' ');
		if (pos >= 0) {
			id = id.slice(0, pos);

			ai = this.mAppInfoIds.get(id);
			if (ai !== null)
				return ai;

			ai = this.mAppInfoNames.get(id);
			if (ai !== null)
				return ai;
		}

		ai = this.mAppInfoUserSet.get(id);
		if (ai !== null)
			return ai;

		return new AppInfo('', '', '', id);
	}

	// the Select Launcher dialog's starting folder and shortcut folders; the
	// view runs the GtkFileChooserDialog and returns the file to selectLauncher
	async launcherFolders(): Promise<{ current: string; shortcuts: string[] }> {
		const current = await this.isDir('/usr/share/applications') ? '/usr/share/applications' : this.mXdgDataDirs[0] ?? '/';
		return { current, shortcuts: this.mXdgDataDirs.filter(dir => dir.endsWith('/applications/')) };
	}

	// the GTK_RESPONSE_ACCEPT branch of selectLauncher
	async selectLauncher(classId: string, filename: string, userSetApps: { get(): [string[], string[]]; set(value: [string[], string[]]): void }): Promise<boolean> {
		const added = await this.addUserSetApp(classId, filename);
		if (added) {
			const [ids, paths] = userSetApps.get();
			userSetApps.set([[...ids, classId], [...paths, filename]]);
		}
		return added;
	}

	createLauncher(classId: string): void {
		const basename = classId + '.desktop';
		const path = this.dataDirs()[0].replace(/\/+$/, '') + '/applications/' + basename;
		this.services.launcher.spawn(['xfce-desktop-item-edit', '--create-new', '--name', classId, path]).catch(error => {
			this.services.warn('Failed to open create launcher dialog: ' + String(error));
		});
	}
}
