// xfce4-panel e801d6e2, plugins/directorymenu/directorymenu.c, with the
// libxfce4ui 4.21.9 xfce_execute_preferred_application fallback it calls.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// The worker enumerates guest directories only when a menu is loaded and
// keeps every path it handed to the view, so a view message can name only a
// loaded entry.
import type { DesktopEntry, FileInfo, PlatformServices } from '../../../../vgtk/platform/index.ts';
import { desktopEntryFromText } from '../../../../dom/desktopEntry.ts';
import type { PanelProperties, PanelConfigValue } from '../../panel-application.ts';
import { findProgramInPath, shellParseArgv } from '../applicationsmenu/applicationsmenu.ts';

export const DEFAULT_ICON_NAME = 'folder';
export const DIALOG_ICON_SIZE = 48;
export enum DirectoryMenuSortMode { ByName, ByDateModified }

export type DirectoryAction = 'open' | 'terminal' | 'new-folder' | 'new-document' | 'launch';
export interface DirectoryItem { kind: 'action' | 'directory' | 'file' | 'separator'; label: string; path: string; icon: string; action?: DirectoryAction; tooltip?: string }
export interface DirectoryState { path: string; icon: string; tooltip: string }

export type DirectoryMenuServices = Pick<PlatformServices, 'fs' | 'icons' | 'launcher' | 'env' | 'garcon'>;

// GPatternSpec: '*' any run, '?' one character, nothing else is special
export function patternMatches(pattern: string, name: string): boolean {
	const regex = Array.from(pattern, c => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
	return new RegExp('^' + regex + '$', 'su').test(name);
}

interface Entry { name: string; info: FileInfo; hidden: boolean }

// directory_menu_plugin_menu_sort: directories first, hidden before normal,
// then newest first (sort by date) and the filename collation key
export function sortDirectoryEntries<T extends { name: string; info: FileInfo; hidden?: boolean }>(entries: T[], modified: boolean, reversed: boolean): T[] {
	const hidden = (e: T) => e.hidden ?? (e.info.hidden === true || e.name.startsWith('.'));
	return entries.sort((a, b) => {
		if (a.info.directory !== b.info.directory) return a.info.directory ? -1 : 1;
		if (hidden(a) !== hidden(b)) return hidden(a) ? -1 : 1;
		if (modified) {
			const ma = a.info.mtime ?? 0, mb = b.info.mtime ?? 0;
			if (ma !== mb) return reversed ? (ma < mb ? -1 : 1) : (ma > mb ? -1 : 1);
		}
		const value = a.name.localeCompare(b.name, undefined, { numeric: true });
		return reversed ? -value : value;
	});
}

// g_file_new_for_commandline_arg: a file URI or a path, relative to the cwd
export function commandlineArgPath(arg: string, cwd: string): string {
	let path = arg;
	if (/^file:\/\//i.test(arg)) path = decodeURIComponent(new URL(arg).pathname);
	if (!path.startsWith('/')) path = cwd.replace(/\/$/, '') + '/' + path;
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop(); else parts.push(part);
	}
	return '/' + parts.join('/');
}

// xfce_rc for helpers.rc (no groups) and a [Desktop Entry] group
function keyFile(text: string, group?: string): Map<string, string> {
	const values = new Map<string, string>();
	let current: string | undefined;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const header = /^\[(.+)\]$/.exec(line);
		if (header) { current = header[1]; continue; }
		if (group !== undefined && current !== group) continue;
		const eq = line.indexOf('=');
		if (eq > 0 && !values.has(line.slice(0, eq).trim())) values.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
	}
	return values;
}

export class DirectoryMenuPlugin {
	// directory_menu_plugin_init and the class_init defaults
	private baseDirectory: string;
	private iconName = DEFAULT_ICON_NAME;
	private openFolder = true;
	private openInTerminal = true;
	private newFolder = true;
	private newDocument = true;
	private sortMode = DirectoryMenuSortMode.ByName;
	private sortReversed = false;
	private filePattern = '';
	private hiddenFiles = false;
	private patterns: string[] = [];
	private readonly desktopEntries = new Map<string, DesktopEntry>();
	private readonly urls: string[] = [];
	private readonly locale: string;
	private readonly allowed = new Set<string>();

	constructor(private readonly services: DirectoryMenuServices, properties: PanelProperties, private readonly scale: number,
		private readonly iconSize: number, private readonly showError: (primary: string, secondary: string) => void = () => {}) {
		this.locale = services.env.LC_ALL || services.env.LC_MESSAGES || services.env.LANG || 'C';
		this.baseDirectory = this.home();
		// panel_properties_bind in directory_menu_plugin_construct
		for (const key of ['base-directory', 'icon-name', 'open-folder', 'open-in-terminal', 'new-folder', 'new-document', 'sort-mode', 'sort-reversed', 'file-pattern', 'hidden-files'])
			if (properties[key] !== undefined) this.setProperty(key, properties[key]);
		this.allowed.add(this.baseDirectory);
	}

	// g_get_home_dir
	private home(): string { return this.services.env.HOME || '/'; }

	// directory_menu_plugin_get_property
	getProperty(key: string): PanelConfigValue | undefined {
		switch (key) {
			case 'base-directory': return this.baseDirectory;
			case 'icon-name': return this.iconName;
			case 'open-folder': return this.openFolder;
			case 'open-in-terminal': return this.openInTerminal;
			case 'new-folder': return this.newFolder;
			case 'new-document': return this.newDocument;
			case 'sort-mode': return this.sortMode;
			case 'sort-reversed': return this.sortReversed;
			case 'file-pattern': return this.filePattern;
			case 'hidden-files': return this.hiddenFiles;
		}
		return undefined;
	}

	// directory_menu_plugin_set_property
	setProperty(key: string, value: PanelConfigValue): void {
		switch (key) {
			case 'base-directory': {
				const str = typeof value === 'string' && value !== '' ? value : this.home();
				this.allowed.delete(this.baseDirectory);
				this.baseDirectory = commandlineArgPath(str, this.services.env.PWD || this.home());
				this.allowed.add(this.baseDirectory);
				break;
			}
			case 'icon-name': this.iconName = typeof value === 'string' && value !== '' ? value : DEFAULT_ICON_NAME; break;
			case 'open-folder': this.openFolder = value !== false; break;
			case 'open-in-terminal': this.openInTerminal = value !== false; break;
			case 'new-folder': this.newFolder = value !== false; break;
			case 'new-document': this.newDocument = value !== false; break;
			case 'sort-mode': this.sortMode = value === DirectoryMenuSortMode.ByDateModified ? DirectoryMenuSortMode.ByDateModified : DirectoryMenuSortMode.ByName; break;
			case 'sort-reversed': this.sortReversed = value === true; break;
			case 'file-pattern':
				this.filePattern = typeof value === 'string' ? value : '';
				// g_slist_prepend: later patterns are tried first, same result
				this.patterns = this.filePattern.split(';').filter(Boolean).reverse();
				break;
			case 'hidden-files': this.hiddenFiles = value === true; break;
		}
	}

	// xfce_panel_set_image_from_source
	private async icon(name: string, size = 16): Promise<string> {
		if (name.startsWith('/')) {
			try {
				const resource = await this.services.fs.openUrl(name);
				this.urls.push(resource.releaseId);
				return resource.url;
			} catch {
				return '';
			}
		}
		return (await this.services.icons.lookup(name, size, this.scale))?.url ?? '';
	}

	// the GIcon of g_file_info_get_icon: "folder" for directories, else the
	// content type icon, then its generic "<media>-x-generic"
	private async fileIcon(info: FileInfo): Promise<string> {
		if (info.directory) return this.icon('folder');
		const type = info.mimeType || 'application/octet-stream';
		const icon = await this.icon(type.replace('/', '-'));
		if (icon) return icon;
		return this.icon(type.split('/')[0] + '-x-generic');
	}

	// directory_menu_plugin_construct and directory_menu_plugin_size_changed
	// (the square request and icon size come from the panel metrics)
	async snapshot(): Promise<DirectoryState> {
		return { path: this.baseDirectory, icon: await this.icon(this.iconName, this.iconSize), tooltip: this.baseDirectory };
	}

	// directory_menu_plugin_free_data
	dispose(): void {
		for (const id of this.urls.splice(0)) this.services.fs.releaseUrl(id);
	}

	private child(dir: string, name: string): string {
		return commandlineArgPath(name, dir);
	}

	// GLib's local file is_hidden: a leading dot, or a name in the
	// directory's ".hidden" file
	private async hiddenNames(dir: string): Promise<Set<string>> {
		try {
			const text = new TextDecoder().decode(await this.services.fs.readFile(this.child(dir, '.hidden')));
			return new Set(text.split('\n').map(line => line.trim()).filter(Boolean));
		} catch {
			return new Set();
		}
	}

	// g_desktop_app_info_new_from_filename: a Type=Application entry whose
	// TryExec (when given) is in PATH
	private async desktopAppInfo(name: string, path: string): Promise<DesktopEntry | undefined> {
		let text: string;
		try { text = new TextDecoder().decode(await this.services.fs.readFile(path)); } catch { return undefined; }
		const group = keyFile(text, 'Desktop Entry');
		if (group.get('Type') !== 'Application') return undefined;
		let entry: DesktopEntry | null;
		try { entry = desktopEntryFromText(name, path, text, this.locale); } catch { return undefined; }
		if (!entry) return undefined;
		if (entry.tryExec && !(await findProgramInPath(entry.tryExec, this.services))) return undefined;
		return entry;
	}

	// directory_menu_plugin_menu_load
	async menuLoad(path: string): Promise<DirectoryItem[]> {
		if (!this.allowed.has(path)) return [];
		const iconCache = new Map<string, Promise<string>>();
		const cachedIcon = (name: string): Promise<string> => {
			if (!name) return Promise.resolve('');
			let pending = iconCache.get(name);
			if (!pending) {
				pending = this.icon(name);
				iconCache.set(name, pending);
			}
			return pending;
		};
		const cachedFileIcon = async (info: FileInfo): Promise<string> => {
			if (info.directory) return cachedIcon('folder');
			const type = info.mimeType || 'application/octet-stream';
			const icon = await cachedIcon(type.replace('/', '-'));
			if (icon) return icon;
			return cachedIcon(type.split('/')[0] + '-x-generic');
		};
		const actions: [boolean, DirectoryAction, string, string][] = [
			[this.openFolder, 'open', 'Open Folder', 'folder-open'],
			[this.openInTerminal, 'terminal', 'Open in Terminal', 'utilities-terminal'],
			[this.newFolder, 'new-folder', 'Create Folder...', 'folder-new'],
			[this.newDocument, 'new-document', 'Create Text Document...', 'document-new'],
		];
		const shownActions = actions.filter(([shown]) => shown);
		const [actionIcons, names, hiddenList] = await Promise.all([
			Promise.all(shownActions.map(([, , , icon]) => cachedIcon(icon))),
			this.services.fs.readDir(path).catch(() => null),
			this.hiddenNames(path),
		]);
		const items: DirectoryItem[] = shownActions.map(([, action, label], index) => ({
			kind: 'action', action, label, path, icon: actionIcons[index],
		}));
		if (names === null) return items;
		const validNames = names.filter(name => name !== '.' && name !== '..' && !name.includes('/'));
		const statResults = await Promise.all(validNames.map(async name => {
			try {
				const info = await this.services.fs.stat(this.child(path, name));
				const hidden = info.hidden === true || name.startsWith('.') || hiddenList.has(name);
				if (!this.hiddenFiles && hidden) return null;
				if (!info.directory) {
					if (!this.patterns.length) return null;
					if (!this.patterns.some(pattern => patternMatches(pattern, name))) return null;
				}
				return { name, info, hidden } as Entry;
			} catch {
				return null;
			}
		}));
		const infos: Entry[] = statResults.filter((entry): entry is Entry => entry !== null);
		sortDirectoryEntries(infos, this.sortMode === DirectoryMenuSortMode.ByDateModified, this.sortReversed);
		if (infos.length && (this.openFolder || this.openInTerminal)) items.push({ kind: 'separator', label: '', path, icon: '' });
		const resolvedItems = await Promise.all(infos.map(async ({ name, info }): Promise<DirectoryItem | null> => {
			const full = this.child(path, name);
			let label = name, icon: string | undefined, tooltip: string | undefined;
			// native desktop files load like a normal menu item
			let entry: DesktopEntry | undefined;
			if (!info.directory && name.endsWith('.desktop')) {
				entry = await this.desktopAppInfo(name, full);
				if (entry) {
					if (!entry.name || entry.hidden) return null;
					label = entry.name;
					if (entry.icon) icon = await cachedIcon(entry.icon);
					if (entry.comment) tooltip = entry.comment;
					this.desktopEntries.set(full, { ...entry, pathDirectory: entry.pathDirectory });
				}
			}
			icon ??= await cachedFileIcon(info);
			this.allowed.add(full);
			return { kind: info.directory ? 'directory' : 'file', action: info.directory ? undefined : 'launch', label, path: full, icon, tooltip };
		}));
		for (const item of resolvedItems) if (item) items.push(item);
		return items;
	}

	// directory_menu_plugin_menu_open: the helpers.rc helper's binary, else
	// xfce_execute_preferred_application (category, path_as_arg ? dir : NULL, dir)
	async menuOpen(dir: string, category: 'FileManager' | 'TerminalEmulator', pathAsArg: boolean): Promise<void> {
		const env = this.services.env;
		const configHome = env.XDG_CONFIG_HOME || this.home().replace(/\/$/, '') + '/.config';
		const configDirs = [configHome, ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean)];
		const dataHome = env.XDG_DATA_HOME || this.home().replace(/\/$/, '') + '/.local/share';
		const dataDirs = [dataHome, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)];
		const read = async (path: string) => { try { return new TextDecoder().decode(await this.services.fs.readFile(path)); } catch { return undefined; } };
		let binaries: string[] | undefined;
		let helper: string | undefined;
		for (const dir of configDirs) {
			const text = await read(dir.replace(/\/$/, '') + '/xfce4/helpers.rc');
			helper = text === undefined ? undefined : keyFile(text).get(category);
			if (helper) break;
		}
		if (helper) {
			for (const dir of dataDirs) {
				const text = await read(dir.replace(/\/$/, '') + '/xfce4/helpers/' + helper + '.desktop');
				if (text === undefined) continue;
				const value = keyFile(text, 'Desktop Entry').get('X-XFCE-Binaries');
				if (value !== undefined) binaries = value.split(';');
				break;
			}
		}
		let result = false;
		if (binaries) {
			for (const binary of binaries) {
				const filename = binary ? await findProgramInPath(binary, this.services) : undefined;
				if (!filename) continue;
				try {
					await this.services.launcher.spawn(pathAsArg ? [filename, dir] : [filename], { cwd: dir });
					result = true;
				} catch { /* libxfce4ui below gives the error */ }
				break;
			}
		}
		if (result) return;
		try {
			await this.executePreferredApplication(category, pathAsArg ? dir : undefined, dir, configHome);
		} catch (error) {
			this.showError('Failed to execute the preferred application for category "' + category + '"', error instanceof Error ? error.message : String(error));
		}
	}

	// libxfce4ui xfce_execute_preferred_application and find_fallback_application
	private async executePreferredApplication(category: string, parameter: string | undefined, cwd: string, configHome: string): Promise<void> {
		const argv: string[] = [];
		const helper = await findProgramInPath('xfce4-mime-helper', this.services);
		if (helper) argv.push(helper, '--launch', category);
		else {
			const path = await this.fallbackApplication(category, configHome);
			if (!path) throw Error('Could not find fallback ' + category + ' application');
			argv.push(path);
		}
		if (parameter !== undefined) argv.push(parameter);
		await this.services.launcher.spawn(argv, { cwd });
	}

	private async fallbackApplication(category: string, configHome: string): Promise<string | undefined> {
		try {
			const text = new TextDecoder().decode(await this.services.fs.readFile(configHome.replace(/\/$/, '') + '/xfce4/helpers.rc'));
			const app = keyFile('[Default]\n' + text, 'Default').get(category);
			if (app) {
				const path = await findProgramInPath(app, this.services);
				if (path) return path;
			}
		} catch { /* no rc file */ }
		let id: string | undefined;
		if (category === 'TerminalEmulator') id = 'xfce4-terminal.desktop';
		else if (category === 'FileManager') {
			try {
				const result = await this.services.launcher.spawnCapture(['xdg-mime', 'query', 'default', 'inode/directory']);
				const output = new TextDecoder().decode(result.stdout);
				id = output.slice(0, -1) || undefined;
			} catch { /* no xdg-mime */ }
		}
		if (!id) return undefined;
		const info = (await this.services.garcon.listApplications()).find(app => app.id === id);
		if (!info?.exec) return undefined;
		let executable: string;
		try { executable = shellParseArgv(info.exec)[0]; } catch { return undefined; }
		if (executable === 'xfce-open') return undefined;
		return findProgramInPath(executable, this.services);
	}

	// directory_menu_plugin_menu_launch: the default handler of the file's
	// content type
	private async menuLaunch(path: string): Promise<void> {
		const uri = 'file://' + path.split('/').map(encodeURIComponent).join('/');
		try {
			await this.services.launcher.openUri(uri);
		} catch (error) {
			this.showError('Failed to launch default application for "' + path + '"', error instanceof Error ? error.message : String(error));
		}
	}

	// directory_menu_plugin_menu_launch_desktop_file
	private async menuLaunchDesktopFile(entry: DesktopEntry): Promise<void> {
		try {
			await this.services.launcher.launch(entry);
		} catch (error) {
			const executable = entry.exec ? (() => { try { return shellParseArgv(entry.exec!)[0]; } catch { return entry.exec!; } })() : entry.name;
			this.showError('Failed to launch application "' + executable + '"', error instanceof Error ? error.message : String(error));
		}
	}

	// the activate handlers: _menu_open_folder, _menu_open_terminal, a
	// desktop file, or a file through its default handler
	async activate(action: DirectoryAction, path: string): Promise<void> {
		if (!this.allowed.has(path)) return;
		if (action === 'open') await this.menuOpen(path, 'FileManager', true);
		else if (action === 'terminal') await this.menuOpen(path, 'TerminalEmulator', false);
		else if (action === 'launch') {
			const entry = this.desktopEntries.get(path);
			if (entry) await this.menuLaunchDesktopFile(entry);
			else await this.menuLaunch(path);
		}
	}

	// the "%F %T" local date the create dialog starts with
	static initialName(date = new Date()): string {
		const pad = (n: number) => String(n).padStart(2, '0');
		return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
	}

	// the response half of directory_menu_plugin_create_new: g_file_get_child,
	// then g_file_make_directory or g_file_create (both fail on an existing
	// name), then open the folder or launch the file for "Create & Open"
	async create(parent: string, filename: string, folder: boolean, open: boolean): Promise<void> {
		if (!this.allowed.has(parent) || !filename) return;
		const full = this.child(parent, filename);
		try {
			if (await this.services.fs.stat(full).then(() => true, () => false)) throw Error('Error creating ' + (folder ? 'directory' : 'file') + ' ' + full + ': File exists');
			if (folder) {
				if (this.services.fs.mkdirExclusive) await this.services.fs.mkdirExclusive(full);
				else await this.services.fs.mkdir(full);
			} else if (this.services.fs.createExclusive) await this.services.fs.createExclusive(full);
			else await this.services.fs.writeFile(full, new Uint8Array());
		} catch (error) {
			this.showError('Failed to create folder: ' + full, error instanceof Error ? error.message : String(error));
			return;
		}
		this.allowed.add(full);
		if (!open) return;
		if (folder) await this.menuOpen(full, 'FileManager', true);
		else await this.menuLaunch(full);
	}
}

// directory_menu_plugin_remote_event: only "popup", at the pointer for true
export function directoryMenuRemoteEvent(name: string, value: unknown): { handled: boolean; atPointer: boolean } {
	if (name !== 'popup') return { handled: false, atPointer: false };
	return { handled: true, atPointer: value === true };
}
