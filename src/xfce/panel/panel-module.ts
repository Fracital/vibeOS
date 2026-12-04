// xfce4-panel e801d6e2, panel/panel-module.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. GTypeModule loading becomes the in-process lookup of
// panel-module-static.ts: the wasm build is configured with static-plugins, so
// only its PANEL_STATIC_PLUGINS branches are translated. An external module is
// one the wasm panel runs in wrapper-2.0; the JS panel has no wrapper process,
// so its constructor is supplied by the external area (panel-plugin-external).
import { panelModuleStaticLookup, type PluginInitKind } from './panel-module-static.ts';

export const defaultPluginNames = [
	'applicationsmenu', 'tasklist', 'separator', 'pager', 'systray',
	'clock', 'actions', 'showdesktop', 'launcher', 'directorymenu',
] as const;

export type DefaultPluginName = typeof defaultPluginNames[number];

export function isDefaultPlugin(name: string | null): name is DefaultPluginName {
	return name !== null && (defaultPluginNames as readonly string[]).includes(name);
}

export const implementedPluginNames = ['separator', 'showdesktop', 'applicationsmenu', 'clock', 'tasklist', 'pager', 'systray', 'actions', 'launcher', 'directorymenu', 'windowmenu', 'whiskermenu', 'docklike'] as const;
export type ImplementedPluginName = typeof implementedPluginNames[number];

// libxfce4panel-config.h LIBXFCE4PANEL_VERSION_API, meson.build libxfce4panel_version_api
export const LIBXFCE4PANEL_VERSION_API = '2.0';

export enum PanelModuleRunMode {
	None, Internal, External,
}

enum PanelModuleUnique {
	False, True, Screen,
}

// WINDOWING_IS_X11 (): the wasm panel runs on a Broadway display, so the
// X11-only branches (X-XFCE-Unique=screen) are never taken
const windowingIsX11 = false;

// the file access the module and factory need, layered by the factory over
// the panel's own data package and the guest file system
export interface PanelDataFiles {
	readDir(path: string): Promise<string[] | null>;
	readText(path: string): Promise<string | null>;
	exists(path: string): Promise<boolean>;
}

// the provider side of a plugin as the panel core sees it; the subset of
// XfcePanelPluginProvider (vgtk-panel/provider.ts) the core calls
export interface PanelPluginProviderValue {
	signature: string;
	value: unknown;
}
export interface PanelCoreProvider {
	getName(): string | null;
	getUniqueId(): number;
	remoteEvent?(name: string, value: PanelPluginProviderValue | null, handle?: { value: number }): boolean;
	save?(): void;
	removed?(): void;
	// "remote-event-result" (panel_dbus_service_plugin_event_result)
	connectRemoteEventResult?(callback: (handle: number, result: boolean) => void): () => void;
}

// the construct functions of panel_module_new_plugin: an internal module is
// built by the worker, an external one by the wrapper equivalent
export interface PanelPluginConstructors {
	internal(module: PanelModule, uniqueId: number, args: string[] | null, kind: PluginInitKind): PanelCoreProvider | null;
	external?(module: PanelModule, uniqueId: number, args: string[] | null): PanelCoreProvider | null;
}

// xfce_rc_simple_open over a .desktop file: the current group after parsing is
// the last group read, which is why panel_module_new_from_desktop_file can read
// X-XFCE-API before xfce_rc_set_group
export class XfceRcSimple {
	private readonly groups = new Map<string, Map<string, string>>();
	private group: Map<string, string>;
	constructor(text: string, private readonly locale: string | null) {
		this.group = new Map();
		this.groups.set('[NULL]', this.group);
		for (const raw of text.split('\n')) {
			const line = raw.trim();
			if (!line || line.startsWith('#')) continue;
			if (line.startsWith('[') && line.endsWith(']')) {
				const name = line.slice(1, -1);
				let group = this.groups.get(name);
				if (!group) this.groups.set(name, group = new Map());
				this.group = group;
				continue;
			}
			const eq = line.indexOf('=');
			if (eq <= 0) continue;
			this.group.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
		}
	}
	hasGroup(name: string): boolean { return this.groups.has(name); }
	setGroup(name: string): void {
		let group = this.groups.get(name);
		if (!group) this.groups.set(name, group = new Map());
		this.group = group;
	}
	readEntryUntranslated(key: string, fallback: string | null): string | null {
		return this.group.get(key) ?? fallback;
	}
	// _xfce_rc_simple_lookup with the message locale: full locale, then without
	// the territory, then the untranslated value
	readEntry(key: string, fallback: string | null): string | null {
		if (this.locale) {
			const full = this.locale.split('.')[0];
			const noModifier = full.split('@')[0];
			const lang = noModifier.split('_')[0];
			for (const candidate of new Set([full, noModifier, lang])) {
				const value = this.group.get(key + '[' + candidate + ']');
				if (value !== undefined) return value;
			}
		}
		return this.readEntryUntranslated(key, fallback);
	}
	readBoolEntry(key: string, fallback: boolean): boolean {
		const value = this.readEntry(key, null);
		if (value === null) return fallback;
		const lower = value.toLowerCase();
		return lower === 'true' || lower === 'on' || lower === 'yes';
	}
}

// the LC_MESSAGES locale libxfce4util reads translated entries with
export function messageLocale(env: Readonly<Record<string, string>> | undefined): string | null {
	const value = env?.LC_ALL || env?.LC_MESSAGES || env?.LANG || '';
	return value && value !== 'C' && value !== 'POSIX' && !value.startsWith('C.') ? value : null;
}

// g_module_build_path (libdir, name)
const moduleBuildPath = (libdir: string, name: string): string => libdir + '/lib' + name + '.so';

export class PanelModule {
	// G_TYPE_MODULE (module)->name
	readonly name: string;
	mode = PanelModuleRunMode.None;
	filename: string | null = null;
	displayName: string | null = null;
	comment: string | null = null;
	iconName: string | null = null;
	useCount = 0;
	private uniqueMode = PanelModuleUnique.False;
	staticKind: PluginInitKind | null = null;
	api: string | null = LIBXFCE4PANEL_VERSION_API;
	// panel_module_load: the linked module is resident once used
	private loaded = false;
	// set by the factory, used by is_usable and plugin_destroyed
	factory?: {
		getPlugins(name: string): PanelCoreProvider[];
		emitUniqueChanged(module: PanelModule): void;
	};

	// panel_module_init
	constructor(name: string) {
		this.name = name;
	}

	// panel_module_dispose: the strings go with the object; a module with a type
	// stays alive, which a garbage collected module needs no code for
	dispose(): void {
		if (this.api !== null) {
			this.filename = null;
			this.displayName = null;
			this.comment = null;
			this.iconName = null;
			this.api = null;
		}
	}

	// panel_module_load, PANEL_STATIC_PLUGINS branch: no library to open
	load(): boolean {
		if (this.mode !== PanelModuleRunMode.Internal || this.loaded) return false;
		if (this.staticKind !== null) {
			this.loaded = true;
			return true;
		}
		// the g_module_open path is compiled but unreachable: an internal module
		// of the static build always has a static entry
		console.error('Failed to load module "' + this.filename + '": not linked into the panel.');
		return false;
	}

	// panel_module_unload
	unload(): void {
		if (this.mode !== PanelModuleRunMode.Internal) return;
		this.loaded = false;
	}

	// panel_module_plugin_destroyed
	pluginDestroyed(): void {
		if (this.useCount <= 0) return;
		this.useCount--;
		if (this.mode === PanelModuleRunMode.Internal) this.unload();
		if (this.uniqueMode !== PanelModuleUnique.False) this.factory?.emitUniqueChanged(this);
	}

	static async newFromDesktopFile(files: PanelDataFiles, filename: string, name: string, libdir: string, _forcedMode: PanelModuleRunMode, locale: string | null): Promise<PanelModule | null> {
		const text = await files.readText(filename);
		if (text === null) {
			console.error('Plugin ' + name + ': Unable to read from desktop file "' + filename + '"');
			return null;
		}
		const rc = new XfceRcSimple(text, locale);
		if (!rc.hasGroup('Xfce Panel')) {
			console.error('Plugin ' + name + ': Desktop file "' + filename + '" has no "Xfce Panel" group');
			return null;
		}
		if (rc.readEntry('X-XFCE-API', '1.0') !== '2.0') {
			console.error('Plugin ' + name + ': The Desktop file ' + filename + ' requested the Gtk2 API (v1.0), which is no longer supported.');
			return null;
		}
		rc.setGroup('Xfce Panel');

		let module: PanelModule | null = null;
		const moduleName = rc.readEntryUntranslated('X-XFCE-Module', null);
		if (moduleName !== null) {
			const path = moduleBuildPath(libdir, moduleName);
			// a plugin linked into the panel, or a plugin library installed next
			// to it, which only the wrapper can run
			const staticKind = panelModuleStaticLookup(moduleName);
			const found = staticKind !== null || await files.exists(path);
			if (found) {
				module = new PanelModule(name);
				module.filename = path;
				// linked into the panel, so the wrapper cannot load it; any other
				// plugin runs in the wrapper program, whatever its X-XFCE-Internal says
				module.staticKind = staticKind;
				if (staticKind !== null) module.mode = PanelModuleRunMode.Internal;
				else {
					module.mode = PanelModuleRunMode.External;
					module.api = rc.readEntry('X-XFCE-API', LIBXFCE4PANEL_VERSION_API);
				}
			} else if (libdir === '/usr/lib/xfce4/panel/plugins')
				console.error('Plugin ' + name + ': There was no module found at "' + path + '"');
		}

		if (module !== null) {
			module.displayName = rc.readEntry('Name', name);
			module.comment = rc.readEntry('Comment', null);
			module.iconName = rc.readEntryUntranslated('Icon', null);
			const moduleUnique = rc.readEntry('X-XFCE-Unique', null);
			if (moduleUnique === null) module.uniqueMode = PanelModuleUnique.False;
			else if (moduleUnique.toLowerCase() === 'screen' && windowingIsX11) module.uniqueMode = PanelModuleUnique.Screen;
			else if (moduleUnique.toLowerCase() === 'true') module.uniqueMode = PanelModuleUnique.True;
			else module.uniqueMode = PanelModuleUnique.False;
		}
		return module;
	}

	// panel_module_new_plugin. The one GdkScreen of a Broadway display is implied.
	newPlugin(uniqueId: number, args: string[] | null, constructors: PanelPluginConstructors): PanelCoreProvider | null {
		if (uniqueId === -1 || this.mode === PanelModuleRunMode.None) return null;
		if (!this.isUsable()) return null;
		let plugin: PanelCoreProvider | null = null;
		switch (this.mode) {
			case PanelModuleRunMode.Internal:
				// g_type_module_use
				if (this.loaded || this.load()) {
					plugin = constructors.internal(this, uniqueId, args, this.staticKind ?? 'init');
					if (plugin === null && this.useCount === 0) this.unload();
				}
				break;
			case PanelModuleRunMode.External:
				plugin = constructors.external?.(this, uniqueId, args) ?? null;
				break;
		}
		if (plugin !== null) {
			this.useCount++;
			// the weak ref becomes PanelModuleFactory.destroyPlugin, which calls
			// pluginDestroyed when the worker drops the plugin
			setModuleOfProvider(plugin, this);
		}
		return plugin;
	}

	getName(): string { return this.name; }
	getFilename(): string | null { return this.filename; }
	getDisplayName(): string | null { return this.displayName; }
	getComment(): string | null { return this.comment; }
	getIconName(): string | null { return this.iconName; }
	getApi(): string | null { return this.api; }

	// panel_module_is_valid
	async isValid(files: PanelDataFiles): Promise<boolean> {
		if (this.staticKind !== null) return true;
		return this.filename !== null && files.exists(this.filename);
	}

	// panel_module_is_unique
	isUnique(): boolean {
		return this.uniqueMode !== PanelModuleUnique.False;
	}

	// panel_module_is_usable
	isUsable(): boolean {
		if (this.useCount > 0 && this.uniqueMode === PanelModuleUnique.True) return false;
		// a Broadway display has one screen, so a running plugin is on it
		if (this.useCount > 0 && this.uniqueMode === PanelModuleUnique.Screen)
			return (this.factory?.getPlugins(this.name).length ?? 0) === 0;
		return true;
	}
}

// panel_module_get_from_plugin_provider: the module quark on the provider
const moduleOfProvider = new WeakMap<PanelCoreProvider, PanelModule>();
export function setModuleOfProvider(provider: PanelCoreProvider, module: PanelModule): void {
	moduleOfProvider.set(provider, module);
}
export function panelModuleGetFromPluginProvider(provider: PanelCoreProvider): PanelModule | null {
	return moduleOfProvider.get(provider) ?? null;
}
