// xfce4-panel e801d6e2: panel_plugin_external_wrapper_new
// (panel/panel-plugin-external-wrapper.c) and the worker side of what the
// panel window and application do with an external plugin
// (panel_window_set_provider_info and the provider setters of
// panel/panel-window.c, the external cases of
// panel_application_plugin_provider_signal in panel/panel-application.c).
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later.
//
// A plugin whose module is not linked into the panel but whose library file
// is installed (wasm/xfce/patches/xfce4-panel-e801d6e2-external-plugins.patch,
// panel-module.c) runs in the guest program /usr/lib/xfce4/panel/wrapper-2.0,
// started with launcher.spawn. The program is a GTK Broadway client: its
// plug is a dock surface that src/dom/gtkWm.ts shows unframed at its root
// position, above the JS panel's dock mount (z-index 2500 over 2001).
import type { CloneValue } from '../../vgtk/index.ts';
import type { Bus, PlatformServices } from '../../vgtk/platform/index.ts';
import type { ConfiguredPanel, PanelConfiguration, PanelConfigValue } from './panel-application.ts';
import { PanelModule, PanelModuleRunMode, messageLocale, type PanelDataFiles } from './panel-module.ts';
import { implementedPluginNames } from './panel-module.ts';
import { SnapPosition } from './panel-window.ts';
import { XfceScreenPosition as ScreenPosition } from './vgtk-panel/libxfce4panel-enums.ts';
import {
	PanelPluginExternal, ProviderSignal, ExternalPluginMode,
	type ExternalPanelWindow, type ExternalPluginHost, type ExternalScheduler, type PanelModuleInfo,
} from './panel-plugin-external.ts';
import { PanelPluginExternalWrapperBroadway, type ExternalBroadwayView } from './panel-plugin-external-wrapper-broadway.ts';

// the panel's LIBDIR plugin directory, where the vibeOS image installs
// libdocklike.so (wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh)
export const PANEL_PLUGINS_LIBDIR = '/usr/lib/xfce4/panel/plugins';

// panel_window_plugin_set_screen_position
export function panelScreenPosition(snap: SnapPosition, horizontal: boolean): ScreenPosition {
	switch (snap) {
		case SnapPosition.None: return horizontal ? ScreenPosition.FloatingH : ScreenPosition.FloatingV;
		case SnapPosition.NW: return horizontal ? ScreenPosition.NwH : ScreenPosition.NwV;
		case SnapPosition.NE: return horizontal ? ScreenPosition.NeH : ScreenPosition.NeV;
		case SnapPosition.SW: return horizontal ? ScreenPosition.SwH : ScreenPosition.SwV;
		case SnapPosition.SE: return horizontal ? ScreenPosition.SeH : ScreenPosition.SeV;
		case SnapPosition.W: case SnapPosition.WC: return horizontal ? ScreenPosition.FloatingH : ScreenPosition.W;
		case SnapPosition.E: case SnapPosition.EC: return horizontal ? ScreenPosition.FloatingH : ScreenPosition.E;
		case SnapPosition.S: case SnapPosition.SC: return horizontal ? ScreenPosition.S : ScreenPosition.FloatingV;
		case SnapPosition.N: case SnapPosition.NC: return horizontal ? ScreenPosition.N : ScreenPosition.FloatingV;
	}
}

// The services the wrapper process needs. Without launcher.waitForExit the
// panel cannot watch the child (g_child_watch_add), and the JS panel keeps
// refusing the plugin set as before.
export interface ExternalSeam {
	bus: Bus;
	spawn(argv: string[]): Promise<number>;
	waitForExit(pid: number): Promise<number>;
	kill(pid: number, signal: number): Promise<void>;
}
export function externalSeam(services: PlatformServices): ExternalSeam | null {
	const launcher = services.launcher, waitForExit = launcher.waitForExit;
	if (!waitForExit || !services.bus || !services.processes) return null;
	return {
		bus: services.bus,
		spawn: argv => launcher.spawn(argv),
		waitForExit: pid => waitForExit(pid),
		kill: (pid, signal) => services.processes.signal(pid, signal),
	};
}

export const moduleInfo = (module: PanelModule): PanelModuleInfo => ({
	name: module.getName(),
	filename: module.getFilename() ?? '',
	displayName: module.getDisplayName() ?? module.getName(),
	comment: module.getComment() ?? '',
	api: module.getApi() ?? '2.0',
});

export interface ExternalWrapperDeps {
	host: ExternalPluginHost;
	bus: Bus;
	view: ExternalBroadwayView;
	scheduler?: ExternalScheduler;
	// the windowing of the JS panel, which is always the Broadway display
	broadway?: boolean;
	critical?(message: string): void;
}

// panel_plugin_external_wrapper_new. ENABLE_X11 and HAVE_GTK_LAYER_SHELL are
// off in the wasm build, so the Broadway branch is the one taken.
export function panelPluginExternalWrapperNew(module: PanelModule, uniqueId: number, args: readonly string[] | null, deps: ExternalWrapperDeps): PanelPluginExternal | null {
	if (uniqueId === -1) return null;
	if (deps.broadway !== false)
		return new PanelPluginExternalWrapperBroadway(moduleInfo(module), uniqueId, args, deps.host, deps.bus, deps.view, deps.scheduler);
	deps.critical?.('Running plugins as external is not supported on this windowing environment');
	return null;
}

// The data dirs panel_module_factory_load_modules reads plugin .desktop
// files from (XFCE_RESOURCE_DATA "xfce4/panel/plugins/").
export function pluginDesktopDirs(env: Readonly<Record<string, string>> | undefined): string[] {
	const home = env?.XDG_DATA_HOME || (env?.HOME ? env.HOME + '/.local/share' : '');
	const dirs = (env?.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
	return [...(home ? [home] : []), ...dirs].map(dir => dir + '/xfce4/panel/plugins');
}

export function guestDataFiles(fs: PlatformServices['fs']): PanelDataFiles {
	return {
		async readDir(path) { try { return await fs.readDir(path); } catch { return null; } },
		async readText(path) { try { return new TextDecoder().decode(await fs.readFile(path)); } catch { return null; } },
		async exists(path) { try { await fs.stat(path); return true; } catch { return false; } },
	};
}

// The external module of a plugin name: the first .desktop file in the data
// dirs, read by panel_module_new_from_desktop_file (panel-module.ts), when it
// runs in the wrapper.
export async function lookupExternalModule(files: PanelDataFiles, env: Readonly<Record<string, string>> | undefined, name: string): Promise<PanelModule | null> {
	if ((implementedPluginNames as readonly string[]).includes(name)) return null;
	if (!/^[A-Za-z0-9_.-]+$/.test(name)) return null;
	for (const dir of pluginDesktopDirs(env)) {
		const filename = dir + '/' + name + '.desktop';
		if (!await files.exists(filename)) continue;
		const module = await PanelModule.newFromDesktopFile(files, filename, name, PANEL_PLUGINS_LIBDIR, PanelModuleRunMode.None, messageLocale(env));
		return module?.mode === PanelModuleRunMode.External ? module : null;
	}
	return null;
}

// What panel_window_set_provider_info and the panel window's property
// setters send to a provider.
export interface ProviderInfo {
	locked: boolean;
	mode: ExternalPluginMode;
	screenPosition: ScreenPosition;
	size: number;
	iconSize: number;
	darkMode: boolean;
	nrows: number;
	opacity: number | null;
}

const num = (properties: Record<string, PanelConfigValue>, key: string, fallback: number): number =>
	typeof properties[key] === 'number' ? Number(properties[key]) : fallback;

export function providerInfoOf(panel: ConfiguredPanel, darkMode: boolean, composited: boolean): ProviderInfo {
	const p = panel.properties;
	const mode = num(p, 'mode', 0);
	// the snap position of the panel window's "position" property
	// (panel_window_set_property, PROP_POSITION)
	const match = typeof p.position === 'string' ? /^p=\s*([+-]?\d+);x=\s*([+-]?\d+);y=\s*([+-]?\d+)/.exec(p.position) : null;
	const snap = match ? Math.min(Math.max(Number(match[1]), SnapPosition.None), SnapPosition.S) as SnapPosition : SnapPosition.None;
	return {
		// xfconf_channel_is_property_locked (panel-application.c): the JS
		// xfconf client has no kiosk locks
		locked: false,
		mode,
		screenPosition: panelScreenPosition(snap, mode === ExternalPluginMode.Horizontal),
		size: num(p, 'size', 48),
		iconSize: num(p, 'icon-size', 0),
		darkMode,
		nrows: num(p, 'nrows', 1),
		// gtk_widget_get_opacity of the panel window at rest, the leave opacity
		opacity: composited ? num(p, 'leave-opacity', 100) / 100 : null,
	};
}

// panel_window_set_provider_info, all values (previous null), or only the
// ones that changed, as the panel window's property notifications send them
export function applyProviderInfo(plugin: PanelPluginExternal, info: ProviderInfo, previous: ProviderInfo | null): void {
	if (previous === null || previous.locked !== info.locked) plugin.setLocked(info.locked);
	if (previous === null && info.opacity !== null) plugin.setOpacity(info.opacity);
	if (previous === null || previous.mode !== info.mode) plugin.setMode(info.mode);
	if (previous === null || previous.screenPosition !== info.screenPosition) plugin.setScreenPosition(info.screenPosition);
	if (previous === null || previous.size !== info.size) plugin.setSize(info.size);
	if (previous === null || previous.iconSize !== info.iconSize) plugin.setIconSize(info.iconSize);
	if (previous === null || previous.darkMode !== info.darkMode) plugin.setDarkMode(info.darkMode);
	if (previous === null || previous.nrows !== info.nrows) plugin.setNrows(info.nrows);
}

export interface ExternalPluginData {
	name: 'external';
	module: string;
	displayName: string;
	requisition: { width: number; height: number };
	expand: boolean;
	small: boolean;
	shrink: boolean;
}

// The worker's callbacks for the provider signals that act on the panel
// application (panel_application_plugin_provider_signal).
export interface ExternalApplication {
	send(type: string, payload?: CloneValue): void;
	// gtk_container_child_set on the itembar (expand, shrink, small): the
	// plugin data changed and the panel is laid out again
	changed(id: number, data: ExternalPluginData): void;
	// PROVIDER_SIGNAL_REMOVE_PLUGIN after the plugin's removed (): drop the
	// unique id from the panel and delete its configuration
	removePlugin(panelId: number, uniqueId: number, name: string): Promise<void>;
	// PROVIDER_SIGNAL_PANEL_LOGOUT, PANEL_ABOUT, PANEL_HELP
	logout?(): Promise<void>;
	about?(): void;
	help?(): Promise<void>;
	error?(message: string): void;
}

interface Entry {
	plugin: PanelPluginExternalWrapperBroadway;
	panelId: number;
	name: string;
	info: ProviderInfo;
	data: ExternalPluginData;
}

export interface ExternalPluginsOptions {
	scheduler?: ExternalScheduler;
	// panel_base_window_is_composited; GTK reports a Broadway screen as
	// composited when it has an RGBA visual
	composited?: boolean;
	debug?: boolean;
}

export class ExternalPlugins {
	private readonly entries = new Map<number, Entry>();
	private readonly restarts = new Map<number, (execute: boolean) => void>();
	private restartSerial = 0;
	private disposed = false;
	private readonly files: PanelDataFiles;

	constructor(
		private readonly services: PlatformServices,
		private readonly seam: ExternalSeam,
		private readonly app: ExternalApplication,
		private readonly options: ExternalPluginsOptions = {},
		files?: PanelDataFiles,
	) {
		this.files = files ?? guestDataFiles(services.fs);
	}

	// the external modules of a configuration, by unique id
	async resolve(config: PanelConfiguration): Promise<Map<number, PanelModule>> {
		const modules = new Map<number, PanelModule>(), byName = new Map<string, PanelModule | null>();
		for (const panel of config.panels) for (const plugin of panel.plugins) {
			if (plugin.name === null) continue;
			let module = byName.get(plugin.name);
			if (module === undefined) byName.set(plugin.name, module = await lookupExternalModule(this.files, this.services.env, plugin.name));
			if (module !== null) modules.set(plugin.id, module);
		}
		return modules;
	}

	has(id: number): boolean { return this.entries.has(id); }
	plugin(id: number): PanelPluginExternal | undefined { return this.entries.get(id)?.plugin; }
	plugins(): PanelPluginExternal[] { return [...this.entries.values()].map(entry => entry.plugin); }
	data(id: number): ExternalPluginData | undefined { return this.entries.get(id)?.data; }

	// Places the configuration's external plugins on their panels: a new one
	// gets the provider info and is realized (panel_application_plugin_insert,
	// gtk_widget_show), a kept one gets the changed values, and one that left
	// the configuration is unrealized and finalized.
	sync(config: PanelConfiguration, modules: Map<number, PanelModule>): void {
		if (this.disposed) return;
		const seen = new Set<number>();
		for (const panel of config.panels) {
			const info = providerInfoOf(panel, config.darkMode, this.options.composited !== false);
			for (const configured of panel.plugins) {
				const module = modules.get(configured.id);
				if (!module || configured.name === null) continue;
				seen.add(configured.id);
				const entry = this.entries.get(configured.id);
				if (entry && entry.name === configured.name && entry.panelId === panel.id) {
					applyProviderInfo(entry.plugin, info, entry.info);
					entry.info = info;
					continue;
				}
				if (entry) this.drop(configured.id);
				this.create(module, panel.id, configured.id, configured.name, info);
			}
		}
		for (const id of [...this.entries.keys()]) if (!seen.has(id)) this.drop(id);
	}

	private create(module: PanelModule, panelId: number, uniqueId: number, name: string, info: ProviderInfo): void {
		const data: ExternalPluginData = {
			name: 'external', module: name, displayName: module.getDisplayName() ?? name,
			requisition: { width: -1, height: -1 }, expand: false, small: false, shrink: false,
		};
		let entry: Entry | undefined;
		const host: ExternalPluginHost = {
			spawn: argv => this.seam.spawn(argv),
			waitForExit: pid => this.seam.waitForExit(pid),
			kill: (pid, signal) => this.seam.kill(pid, signal),
			emitProviderSignal: signal => { if (entry && this.entries.get(uniqueId) === entry) void this.providerSignal(entry, signal); },
			setProviderInfo: () => { if (entry) applyProviderInfo(entry.plugin, entry.info, null); },
			askRestart: (primary, secondary) => this.askRestart(uniqueId, primary, secondary),
			debug: this.options.debug ? message => console.debug('xfce4-panel(external): ' + message) : undefined,
			message: message => console.info(message),
			warning: message => console.warn(message),
			critical: message => { console.error(message); this.app.error?.(message); },
		};
		const view: ExternalBroadwayView = {
			setSizeRequest: (width, height) => {
				data.requisition = { width, height };
				this.app.send('external-requisition', { id: uniqueId, width, height });
			},
			pointerEnter: () => this.app.send('external-pointer', { id: uniqueId, inside: true }),
			pointerLeave: () => this.app.send('external-pointer', { id: uniqueId, inside: false }),
		};
		const plugin = panelPluginExternalWrapperNew(module, uniqueId, null, { host, bus: this.seam.bus, view, scheduler: this.options.scheduler, critical: host.critical });
		if (!(plugin instanceof PanelPluginExternalWrapperBroadway)) return;
		entry = { plugin, panelId, name, info, data };
		this.entries.set(uniqueId, entry);
		applyProviderInfo(plugin, info, null);
		plugin.realize();
	}

	private drop(id: number): void {
		const entry = this.entries.get(id);
		if (!entry) return;
		this.entries.delete(id);
		entry.plugin.unrealize();
		entry.plugin.dispose();
	}

	// panel_plugin_external_child_ask_restart_dialog: the view shows the
	// "Plugin Restart" dialog and answers with the response
	private askRestart(id: number, primary: string, secondary: string): Promise<boolean> {
		const serial = ++this.restartSerial;
		return new Promise(resolve => {
			this.restarts.set(serial, resolve);
			this.app.send('external-restart', { id, serial, primary, secondary });
		});
	}

	// the external cases of panel_application_plugin_provider_signal
	private async providerSignal(entry: Entry, signal: ProviderSignal): Promise<void> {
		const id = entry.plugin.getUniqueId();
		const child = (key: 'expand' | 'small' | 'shrink', value: boolean) => {
			entry.data[key] = value;
			this.app.changed(id, entry.data);
		};
		switch (signal) {
			case ProviderSignal.MovePlugin:
				// panel_application_plugin_move starts a widget drag, which the
				// JS itembar has no drag source for yet
				this.app.send('external-move', { id });
				break;
			case ProviderSignal.ExpandPlugin: case ProviderSignal.CollapsePlugin:
				child('expand', signal === ProviderSignal.ExpandPlugin);
				break;
			case ProviderSignal.ShrinkPlugin: case ProviderSignal.UnshrinkPlugin:
				child('shrink', signal === ProviderSignal.ShrinkPlugin);
				break;
			case ProviderSignal.SmallPlugin: case ProviderSignal.UnsmallPlugin:
				child('small', signal === ProviderSignal.SmallPlugin);
				break;
			case ProviderSignal.LockPanel:
				// increase window's autohide counter
				this.app.send('external-autohide', { id, freeze: true });
				break;
			case ProviderSignal.UnlockPanel:
				// decrease window's autohide counter
				this.app.send('external-autohide', { id, freeze: false });
				break;
			case ProviderSignal.RemovePlugin:
				// check the window locking, not that of the provider
				if (!entry.info.locked) {
					// give plugin the opportunity to cleanup special configuration
					entry.plugin.removed();
					const name = entry.plugin.getName();
					this.drop(id);
					await this.app.removePlugin(entry.panelId, id, name);
				}
				break;
			case ProviderSignal.AddNewItems:
				this.app.send('open-items', { id: entry.panelId });
				break;
			case ProviderSignal.PanelPreferences:
				this.app.send('open-preferences', { id: entry.panelId });
				break;
			case ProviderSignal.PanelLogout:
				await this.app.logout?.();
				break;
			case ProviderSignal.PanelAbout:
				this.app.about?.();
				break;
			case ProviderSignal.PanelHelp:
				await this.app.help?.();
				break;
			case ProviderSignal.FocusPlugin:
				// focus the panel window (as part of focusing a widget within the plugin)
				this.app.send('external-focus', { id });
				break;
			case ProviderSignal.ShowConfigure: case ProviderSignal.ShowAbout:
				// signals we can ignore, only for external plugins
				break;
			default:
				console.error('Received unknown provider signal ' + signal);
		}
	}

	// view messages; true when the message was the external plugins'
	receive(type: string, payload: unknown): boolean {
		const p = payload as Record<string, unknown> | undefined;
		if (!type.startsWith('external-') || typeof p?.id !== 'number') return false;
		const entry = this.entries.get(p.id);
		if (type === 'external-restart-response') {
			const resolve = typeof p.serial === 'number' ? this.restarts.get(p.serial) : undefined;
			if (resolve && typeof p.serial === 'number') { this.restarts.delete(p.serial); resolve(p.execute !== false); }
			return true;
		}
		if (!entry) return true;
		if (type === 'external-geometry' && isPanelWindow(p.window)) {
			if (p.configure === true) entry.plugin.windowConfigured(p.window);
			else entry.plugin.sizeAllocate(p.window);
		} else if (type === 'external-unallocated') entry.plugin.sizeAllocate(null);
		else if (type === 'external-hidden' && typeof p.hidden === 'boolean') entry.plugin.hiddenEvent(p.hidden);
		else if (type === 'external-sensitive' && typeof p.sensitive === 'boolean') entry.plugin.setSensitive(p.sensitive);
		else if (type === 'external-opacity' && typeof p.opacity === 'number') entry.plugin.setOpacity(p.opacity);
		else if (type === 'external-action' && typeof p.action === 'string') {
			// the plugin's context menu items of the panel (Properties, About,
			// Remove), panel-plugin-provider menu actions
			if (p.action === 'configure') entry.plugin.showConfigure();
			else if (p.action === 'about') entry.plugin.showAbout();
			else if (p.action === 'remove') entry.plugin.askRemove();
		}
		return true;
	}

	// Remote events for panel_dbus_service_plugin_event: the first matching
	// external plugin handles it (the wrapper returns TRUE with a handle).
	remoteEvent(pluginName: string, name: string, value: { signature: string; value: unknown } | null): boolean | undefined {
		let matching = [...this.entries.values()].filter(entry => entry.name === pluginName);
		if (!matching.length) matching = [...this.entries.values()].filter(entry => entry.name + '-' + entry.plugin.getUniqueId() === pluginName);
		for (const entry of matching) if (entry.plugin.remoteEvent(name, value)) return true;
		return matching.length ? false : undefined;
	}

	// PanelApplication save: SAVE_PLUGIN_PROVIDERS asks every provider to save
	save(): void {
		for (const entry of this.entries.values()) entry.plugin.save();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const id of [...this.entries.keys()]) this.drop(id);
		// a dialog left open: the plugin is gone, so the answer no longer matters
		for (const resolve of this.restarts.values()) resolve(true);
		this.restarts.clear();
	}
}

// The variant of an org.xfce.Panel.PluginEvent value. port-service.ts hands
// the worker the variant's value without its signature, so the type is
// guessed from the JS value: a number is the "double" of --plugin-event.
export function externalEventValue(value: unknown): { signature: string; value: unknown } | null {
	if (value === null || value === undefined) return null;
	const v = value as { signature?: unknown; value?: unknown };
	if (typeof v === 'object' && typeof v.signature === 'string' && 'value' in v) return { signature: v.signature, value: v.value };
	switch (typeof value) {
		case 'boolean': return { signature: 'b', value };
		case 'bigint': return { signature: 'x', value };
		case 'number': return { signature: 'd', value };
		case 'string': return { signature: 's', value };
		default: return null;
	}
}

// The xfconf channel calls the worker glue makes.
export interface ExternalChannel {
	getProperty(path: string): Promise<unknown>;
	setProperty(path: string, value: number[]): Promise<void>;
	hasProperty(path: string): Promise<boolean>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
}

// PROVIDER_SIGNAL_REMOVE_PLUGIN in panel_application_plugin_provider_signal:
// panel_application_plugin_delete_config, then the panel's new plugin ids
// (panel_application_save_window, SAVE_PLUGIN_IDS)
export async function removeExternalPluginConfig(channel: ExternalChannel, fs: PlatformServices['fs'], env: Readonly<Record<string, string>> | undefined, panelId: number, uniqueId: number, name: string): Promise<void> {
	// remove the xfconf property
	const property = '/plugins/plugin-' + uniqueId;
	if (await channel.hasProperty(property)) await channel.resetProperty(property, true);
	// lookup the rc file (PANEL_PLUGIN_RC_RELATIVE_PATH) and unlink it
	const relative = 'xfce4/panel/' + name + '-' + uniqueId + '.rc';
	const configHome = env?.XDG_CONFIG_HOME || (env?.HOME ? env.HOME + '/.config' : '');
	const dirs = [...(configHome ? [configHome] : []), ...(env?.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean)];
	for (const dir of dirs) {
		const path = dir + '/' + relative;
		try { await fs.stat(path); } catch { continue; }
		try { await fs.unlink(path); } catch (error) { console.warn('Failed to remove ' + path + ': ' + String(error)); }
		break;
	}
	// save new ids
	const idsPath = '/panels/panel-' + panelId + '/plugin-ids';
	const ids = await channel.getProperty(idsPath);
	if (Array.isArray(ids)) await channel.setProperty(idsPath, ids.filter(id => typeof id === 'number' && id !== uniqueId));
}

// What the panel worker gives the external plugins.
export interface ExternalWorker {
	services: PlatformServices;
	channel: ExternalChannel;
	send(type: string, payload?: CloneValue): void;
	// the plugin data changed: store it and send a new snapshot
	changed(id: number, data: ExternalPluginData): void;
}

// The external plugins of the panel worker, or undefined when the platform
// lacks the seam (externalSeam), in which case the worker keeps refusing
// plugin sets with an external plugin.
export function createWorkerExternals(worker: ExternalWorker, options?: ExternalPluginsOptions): ExternalPlugins | undefined {
	const seam = externalSeam(worker.services);
	if (!seam) return undefined;
	const { services } = worker;
	return new ExternalPlugins(services, seam, {
		send: (type, payload) => worker.send(type, payload),
		changed: (id, data) => worker.changed(id, data),
		removePlugin: (panelId, uniqueId, name) => removeExternalPluginConfig(worker.channel, services.fs, services.env, panelId, uniqueId, name),
		// panel_application_logout: no XfceSessionClient in the JS panel, so
		// the command it falls back to
		logout: async () => { await services.launcher.spawn(['xfce4-session-logout']); },
		error: message => worker.send('error', message),
	}, options);
}

function isPanelWindow(value: unknown): value is ExternalPanelWindow {
	const w = value as ExternalPanelWindow | undefined;
	const a = w?.allocation;
	return !!w && !!a && [a.x, a.y, a.width, a.height].every(Number.isFinite) && typeof w.visible === 'boolean' &&
		(w.origin === null || (Number.isFinite(w.origin?.x) && Number.isFinite(w.origin?.y))) &&
		(w.monitor === null || Number.isInteger(w.monitor)) && Number.isInteger(w.monitors);
}
