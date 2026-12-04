// xfce4-panel e801d6e2, panel/panel-module-factory.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. The plugin .desktop files the wasm panel ships in its own
// data package (build-xfce-panel-wasm.sh copies them to
// /usr/share/xfce4/panel/plugins of its file system, not the guest's) are
// embedded below and overlaid on the guest file system, so a .desktop file the
// user installs under an XDG data dir is found the same way. Translated
// Name[...] and Comment[...] entries of the shipped files are not embedded.
import type { FileSystem } from '../../vgtk/platform/types.ts';
import {
	PanelModule, PanelModuleRunMode, messageLocale,
	type PanelCoreProvider, type PanelDataFiles, type PanelPluginConstructors,
} from './panel-module.ts';

// meson.build: the wasm build is configured with --prefix=/usr
const PREFIX = '/usr';
const DATADIR = '/usr/share';
const LIBDIR = '/usr/lib';
export const LAUNCHER_PLUGIN_NAME = 'launcher';

const desktop = (name: string, comment: string, icon: string, module: string, internal: string, extra = '', api = '2.0') =>
	'[Xfce Panel]\nType=X-XFCE-PanelPlugin\nName=' + name + '\nComment=' + comment + '\nIcon=' + icon +
	'\nX-XFCE-Module=' + module + '\n' + extra + 'X-XFCE-Internal=' + internal + '\nX-XFCE-API=' + api + '\n';

// plugins/*/*.desktop.in.in of e801d6e2, plus the Whisker Menu 2.10.1 and
// Docklike 0.5.1 files and Docklike's library marker the build installs
export const shippedPanelData: Readonly<Record<string, string>> = {
	'/usr/share/xfce4/panel/plugins/actions.desktop': desktop('Action Buttons', 'Log out, lock or other system actions', 'org.xfce.panel.actions', 'actions', 'FALSE'),
	'/usr/share/xfce4/panel/plugins/applicationsmenu.desktop': desktop('Applications Menu', 'Show a menu containing categories of installed applications', 'org.xfce.panel.applicationsmenu', 'applicationsmenu', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/clock.desktop': desktop('Clock', 'What time is it?', 'org.xfce.panel.clock', 'clock', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/directorymenu.desktop': desktop('Directory Menu', 'Show a directory tree in a menu', 'org.xfce.panel.directorymenu', 'directorymenu', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/launcher.desktop': desktop('Launcher', 'Program launcher with optional menu', 'org.xfce.panel.launcher', 'launcher', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/pager.desktop': desktop('Workspace Switcher', 'Switch between virtual desktops', 'org.xfce.panel.pager', 'pager', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/separator.desktop': desktop('Separator', 'Adds a separator or space between panel items', 'org.xfce.panel.separator', 'separator', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/showdesktop.desktop': desktop('Show Desktop', 'Hide all windows and show the desktop', 'org.xfce.panel.showdesktop', 'showdesktop', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/systray.desktop': desktop('Status Tray Plugin', 'Provides status notifier items (application indicators) and legacy systray items', 'org.xfce.panel.systray', 'systray', 'FALSE', 'X-XFCE-Unique=SCREEN\n'),
	'/usr/share/xfce4/panel/plugins/tasklist.desktop': desktop('Window Buttons', 'Switch between open windows using buttons', 'org.xfce.panel.tasklist', 'tasklist', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/windowmenu.desktop': desktop('Window Menu', 'Switch between open windows using a menu', 'org.xfce.panel.windowmenu', 'windowmenu', 'TRUE'),
	'/usr/share/xfce4/panel/plugins/whiskermenu.desktop': desktop('Whisker Menu', 'Show a menu to easily access installed applications', 'org.xfce.panel.whiskermenu', 'whiskermenu', 'false'),
	'/usr/share/xfce4/panel/plugins/docklike.desktop': desktop('Docklike Taskbar', 'A modern, minimalist taskbar for Xfce', 'preferences-system', 'docklike', 'false', 'X-XFCE-Unique=false\n'),
	'/usr/lib/xfce4/panel/plugins/libdocklike.so': 'xfce4-docklike-plugin 0.5.1: linked into wrapper-2.0\n',
};

// the panel's data package overlaid on the guest file system
export function panelDataFiles(fs: Pick<FileSystem, 'readDir' | 'readFile' | 'stat'> | undefined, shipped: Readonly<Record<string, string>> = shippedPanelData): PanelDataFiles {
	const decoder = new TextDecoder();
	return {
		async readDir(path) {
			const prefix = path.replace(/\/+$/, '') + '/';
			const names = new Set<string>();
			for (const file of Object.keys(shipped))
				if (file.startsWith(prefix) && !file.slice(prefix.length).includes('/')) names.add(file.slice(prefix.length));
			let found = names.size > 0;
			if (fs) {
				try {
					for (const name of await fs.readDir(path)) names.add(name);
					found = true;
				} catch { /* g_dir_open failed */ }
			}
			return found ? [...names].sort() : null;
		},
		async readText(path) {
			if (Object.hasOwn(shipped, path)) return shipped[path];
			if (!fs) return null;
			try { return decoder.decode(await fs.readFile(path)); } catch { return null; }
		},
		async exists(path) {
			if (Object.hasOwn(shipped, path)) return true;
			if (!fs) return false;
			try { await fs.stat(path); return true; } catch { return false; }
		},
	};
}

// g_canonicalize_filename for an absolute path
function canonicalize(path: string): string {
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return '/' + parts.join('/');
}

export class PanelModuleFactory {
	// relation for name -> PanelModule
	readonly modules = new Map<string, PanelModule>();
	// all plugins in all windows, newest first (g_slist_prepend)
	private plugins: PanelCoreProvider[] = [];
	hasLauncherModule = false;
	private uniqueIdCounter = 0;
	private readonly uniqueChanged = new Set<(module: PanelModule) => void>();
	private static forceAllRunMode = PanelModuleRunMode.None;

	constructor(private readonly files: PanelDataFiles, private readonly env: Readonly<Record<string, string>> = {}) {}

	// panel_module_factory_init: the hash table load runs on construction upstream;
	// the file access is asynchronous here, so the owner awaits it
	async init(): Promise<this> {
		this.hasLauncherModule = false;
		await this.loadModules();
		return this;
	}

	// panel_module_factory_finalize
	finalize(): void {
		this.modules.clear();
		this.plugins = [];
	}

	connectUniqueChanged(callback: (module: PanelModule) => void): () => void {
		this.uniqueChanged.add(callback);
		return () => { this.uniqueChanged.delete(callback); };
	}

	private async loadModulesDir(datadir: string, libdir: string): Promise<void> {
		const names = await this.files.readDir(datadir);
		if (names === null) return;
		const candidates = names
			.filter(name => name.endsWith('.desktop'))
			.map(name => ({ filename: datadir + '/' + name, internalName: name.slice(0, name.lastIndexOf('.')) }))
			.filter(({ internalName }) => !this.modules.has(internalName));
		const loaded = await Promise.all(candidates.map(async ({ filename, internalName }) => ({
			internalName,
			module: await PanelModule.newFromDesktopFile(this.files, filename, internalName, libdir, PanelModuleFactory.forceAllRunMode, messageLocale(this.env)),
		})));
		for (const { internalName, module } of loaded) {
			if (module === null || this.modules.has(internalName)) continue;
			module.factory = this;
			this.modules.set(internalName, module);
			if (!this.hasLauncherModule) this.hasLauncherModule = internalName === LAUNCHER_PLUGIN_NAME;
		}
	}

	// the datadirs and libdirs panel_module_factory_load_modules reads, in order
	pluginDirs(): { datadir: string; libdir: string }[] {
		const suffix = '/xfce4/panel/plugins';
		let dirs: { datadir: string; libdir: string }[] = [];
		let buildDirsAdded = false;
		if (DATADIR.startsWith(PREFIX) && LIBDIR.startsWith(PREFIX)) {
			const datadirSuffix = DATADIR.slice(PREFIX.length);
			const libdirSuffix = LIBDIR.slice(PREFIX.length);
			if (datadirSuffix.startsWith('/') && libdirSuffix.startsWith('/')) {
				// g_get_system_data_dirs and g_get_user_data_dir
				const system = (this.env.XDG_DATA_DIRS || '/usr/local/share/:/usr/share/').split(':').filter(Boolean);
				const userDataDir = this.env.XDG_DATA_HOME || (this.env.HOME ?? '') + '/.local/share';
				const unique = new Set<string>();
				for (const dir of system) {
					const path = canonicalize(dir);
					if (unique.has(path)) continue;
					unique.add(path);
					if (!path.endsWith(datadirSuffix)) continue;
					const prefix = path.slice(0, path.lastIndexOf(datadirSuffix));
					dirs.push({ datadir: path + suffix, libdir: prefix + libdirSuffix + suffix });
					if (!buildDirsAdded && prefix === PREFIX) buildDirsAdded = true;
				}
				if (!buildDirsAdded) {
					dirs = [{ datadir: DATADIR + suffix, libdir: LIBDIR + suffix }, ...dirs];
					buildDirsAdded = true;
				}
				if (userDataDir.endsWith(datadirSuffix)) {
					const prefix = userDataDir.slice(0, userDataDir.lastIndexOf(datadirSuffix));
					dirs = [{ datadir: userDataDir + suffix, libdir: prefix + libdirSuffix + suffix }, ...dirs];
				}
			}
		}
		if (!buildDirsAdded) dirs = [{ datadir: DATADIR + suffix, libdir: LIBDIR + suffix }, ...dirs];
		return dirs;
	}

	private async loadModules(): Promise<void> {
		for (const { datadir, libdir } of this.pluginDirs()) await this.loadModulesDir(datadir, libdir);
	}

	// panel_module_factory_modules_cleanup
	private async modulesCleanup(module: PanelModule): Promise<boolean> {
		const remove = !await module.isValid(this.files);
		if (remove && module.getName() === LAUNCHER_PLUGIN_NAME) this.hasLauncherModule = false;
		return remove;
	}

	// panel_module_factory_remove_plugin (the weak ref notify)
	private removePlugin(provider: PanelCoreProvider): void {
		this.plugins = this.plugins.filter(plugin => plugin !== provider);
	}

	// the owner drops a plugin: both weak refs of panel_module_factory_new_plugin
	// and panel_module_new_plugin fire
	destroyPlugin(provider: PanelCoreProvider): void {
		if (!this.plugins.includes(provider)) return;
		this.removePlugin(provider);
		const name = provider.getName();
		if (name !== null) this.modules.get(name)?.pluginDestroyed();
	}

	private uniqueIdExists(uniqueId: number): boolean {
		return this.plugins.some(plugin => plugin.getUniqueId() === uniqueId);
	}

	// panel_module_factory_force_run_mode. Only read by the non-static branch of
	// panel_module_new_from_desktop_file, so it changes nothing in this build.
	static forceRunMode(mode: PanelModuleRunMode, quiet = false): void {
		const modeName = mode === PanelModuleRunMode.Internal ? 'internal' : 'external';
		PanelModuleFactory.forceAllRunMode = mode;
		if (!quiet) console.info('Forcing all plugins to run ' + modeName);
	}

	hasLauncher(): boolean {
		return this.hasLauncherModule;
	}

	emitUniqueChanged(module: PanelModule): void {
		for (const callback of [...this.uniqueChanged]) callback(module);
	}

	// panel_module_factory_get_modules: rescan, then drop modules gone from disk
	async getModules(): Promise<PanelModule[]> {
		await this.loadModules();
		for (const [name, module] of [...this.modules])
			if (await this.modulesCleanup(module)) this.modules.delete(name);
		return [...this.modules.values()];
	}

	hasModule(name: string): boolean {
		return this.modules.has(name);
	}

	// panel_module_factory_get_plugins: a global plugin name first, then name-id
	getPlugins(pluginName: string): PanelCoreProvider[] {
		let plugins: PanelCoreProvider[] = [];
		for (const plugin of this.plugins) if (plugin.getName() === pluginName) plugins = [plugin, ...plugins];
		for (const plugin of this.plugins) {
			if (plugins.length) break;
			if (plugin.getName() + '-' + plugin.getUniqueId() === pluginName) plugins = [plugin, ...plugins];
		}
		return plugins;
	}

	// every live plugin, oldest first
	getAllPlugins(): PanelCoreProvider[] {
		return [...this.plugins].reverse();
	}

	newPlugin(name: string, uniqueId: number, args: string[] | null, constructors: PanelPluginConstructors): { provider: PanelCoreProvider | null; uniqueId: number } {
		const module = this.modules.get(name);
		if (module === undefined) return { provider: null, uniqueId };
		while (uniqueId === -1 || this.uniqueIdExists(uniqueId)) uniqueId = ++this.uniqueIdCounter;
		const provider = module.newPlugin(uniqueId, args, constructors);
		if (provider !== null) this.plugins = [provider, ...this.plugins];
		if (module.isUnique()) this.emitUniqueChanged(module);
		return { provider, uniqueId };
	}
}
