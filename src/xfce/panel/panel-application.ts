// xfce4-panel e801d6e2, panel/panel-application.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. PanelApplication runs in the panel worker: it owns the
// xfce4-panel xfconf channel, the module factory and one model per panel
// window (id, lock, itembar child order). GTK widgets and dialogs live in the
// view; the application reaches them through PanelApplicationHost, and every
// xfconf write it makes is the write upstream makes, in the same order.
import type { XfconfChannel } from '../../vgtk/platform/index.ts';
import { PanelItembar, type ItembarChildProperty } from './panel-itembar.ts';
import { PanelModuleFactory, LAUNCHER_PLUGIN_NAME } from './panel-module-factory.ts';
import { panelModuleGetFromPluginProvider, type PanelCoreProvider, type PanelPluginConstructors, PanelModuleRunMode } from './panel-module.ts';

export type PanelConfigValue = boolean | string | number | bigint | (boolean | string | number | bigint)[];
export type PanelProperties = Record<string, PanelConfigValue>;

export interface ConfiguredPlugin {
	id: number;
	name: string | null;
	properties: PanelProperties;
}

export interface ConfiguredPanel {
	id: number;
	properties: PanelProperties;
	plugins: ConfiguredPlugin[];
}

export interface PanelConfiguration {
	panels: ConfiguredPanel[];
	darkMode: boolean;
}

const propertiesBelow = (properties: PanelProperties, base: string): PanelProperties => {
	const result: PanelProperties = {};
	for (const [key, value] of Object.entries(properties)) {
		if (key.startsWith(base + '/')) result[key.slice(base.length + 1)] = value;
	}
	return result;
};

// Extract the same ordered IDs and property paths as load_real.
// Invalid/unsupported plugins are preserved for the eventual failure dialog,
// rather than silently removing the user's existing configuration.
export function loadReal(properties: PanelProperties): PanelConfiguration {
	const panels: ConfiguredPanel[] = [];
	const value = properties['/panels'];
	if (typeof value === 'number' || Array.isArray(value)) {
		const nPanels = Array.isArray(value) ? value.length : value;
		for (let i = 0; i < nPanels; i++) {
			const panelId = Array.isArray(value) ? value[i] : i;
			if (typeof panelId !== 'number' || !Number.isInteger(panelId)) continue;
			const base = '/panels/panel-' + panelId;
			const window: ConfiguredPanel = {
				id: panelId,
				properties: propertiesBelow(properties, base),
				plugins: [],
			};
			panels.push(window);
			const array = properties[base + '/plugin-ids'];
			if (!Array.isArray(array)) continue;
			for (const uniqueId of array) {
				if (typeof uniqueId !== 'number' || !Number.isInteger(uniqueId)) continue;
				const pluginBase = '/plugins/plugin-' + uniqueId;
				const name = properties[pluginBase];
				window.plugins.push({
					id: uniqueId,
					name: uniqueId >= 1 && typeof name === 'string' ? name : null,
					properties: propertiesBelow(properties, pluginBase),
				});
			}
		}
	}
	return { panels, darkMode: properties['/panels/dark-mode'] === true };
}

// panel-application.h PanelSaveTypes
export enum PanelSaveTypes {
	PluginProviders = 1 << 1,
	PluginIds = 1 << 2,
	PanelIds = 1 << 3,
}
export const SAVE_EVERYTHING = PanelSaveTypes.PluginProviders | PanelSaveTypes.PluginIds | PanelSaveTypes.PanelIds;

// xfce-panel-plugin-provider.h XfcePanelPluginProviderSignal, same ordinals
export enum ProviderSignal {
	MovePlugin = 0, ExpandPlugin, CollapsePlugin, SmallPlugin, UnsmallPlugin,
	LockPanel, UnlockPanel, RemovePlugin, AddNewItems, PanelPreferences,
	PanelLogout, PanelAbout, PanelHelp, ShowConfigure, ShowAbout, FocusPlugin,
	ShrinkPlugin, UnshrinkPlugin,
}

// meson.build xfce4_panel_config_version
export const XFCE4_PANEL_CONFIG_VERSION = 2;
// MIGRATE_BIN, HELPERDIR of the /usr build
export const MIGRATE_BIN = '/usr/lib/xfce4/panel/migrate';
export const PANELS_PROPERTY_PREFIX = '/panels';
export const panelsPropertyBase = (id: number) => '/panels/panel-' + id;
export const pluginsPropertyBase = (id: number) => '/plugins/plugin-' + id;
export const pluginIdsPropertyBase = (id: number) => panelsPropertyBase(id) + '/plugin-ids';

// drag targets of panel_application_new_window (drop_targets[])
export enum DropTarget { PluginName, PluginWidget, TextUriList }
export const dropTargetNames: Readonly<Record<string, DropTarget>> = {
	'xfce-panel/plugin-name': DropTarget.PluginName,
	'xfce-panel/plugin-widget': DropTarget.PluginWidget,
	'text/uri-list': DropTarget.TextUriList,
};
// GdkDragAction
export enum DragAction { None = 0, Copy = 1 << 1, Move = 1 << 2 }

type Channel = Pick<XfconfChannel, 'getProperty' | 'setProperty' | 'resetProperty' | 'hasProperty'> & Partial<Pick<XfconfChannel, 'isPropertyLocked'>>;

// the view, dialog and process side of the application
export interface PanelApplicationHost {
	readonly env: Readonly<Record<string, string>>;
	// xfce_dialog_show_error (parent, error, primary)
	showError(primary: string, message: string): void;
	// xfce_dialog_confirm: true for the accept button
	confirm(iconName: string, stockLabel: string, text: string | null, primary: string): Promise<boolean>;
	// panel_application_remove_plugin_dialog: true for Remove, false for Quit
	removePluginDialog(windowId: number, pluginName: string | null): Promise<boolean>;
	// panel_dialogs_choose_panel: the chosen panel id or -1
	choosePanel(application: PanelApplication): Promise<number>;
	showPreferences(windowId: number, item?: number): void;
	showItems(windowId: number): void;
	showAbout(): void;
	// panel_utils_show_help
	showHelp(page: string | null, offset: string | null): void;
	freezeAutohide(windowId: number): void;
	thawAutohide(windowId: number): void;
	focusWindow(windowId: number): void;
	// the "active" window property: the marching ants of the selected panel
	setWindowActive(windowId: number, active: boolean): void;
	// gtk_drag_begin_with_coordinates on the plugin, with its module icon
	beginPluginMove(windowId: number, uniqueId: number, iconName: string | null): void;
	// panel_window_set_provider_info
	setProviderInfo?(windowId: number, uniqueId: number, movingToOtherPanel: boolean): void;
	// panel_dbus_service_exit_panel
	exitPanel(restart: boolean): void;
	// g_spawn_command_line_async; rejects when the command cannot start
	spawnCommandLine(command: string): Promise<void>;
	// g_spawn_command_line_sync for MIGRATE_BIN
	spawnCommandLineSync?(command: string): Promise<void>;
	// xfce_session_client_get () when connected
	sessionClient?(): { requestShutdown(): Promise<void> } | null;
	// file access for the plugin rc files under the config dirs
	exists?(path: string): Promise<boolean>;
	unlink?(path: string): Promise<void>;
}

// the window state the application reads and binds: PanelWindow's id, lock,
// autohide block count, active flag and its itembar child
export class PanelApplicationWindow {
	readonly itembar = new PanelItembar();
	locked = false;
	active = false;
	hasPosition = false;
	autohideBlock: number;
	constructor(readonly id: number, autohideBlock: number) {
		this.autohideBlock = autohideBlock;
	}
}

// panel_window_set_property "position": sscanf "p=%d;x=%d;y=%d"
const hasPosition = (value: unknown): boolean => typeof value === 'string' && /^p=-?\d+;x=-?\d+;y=-?\d+/.test(value);

// g_shell_parse_argv for the few commands the application spawns
export function shellParseArgv(command: string): string[] {
	const argv: string[] = [];
	let current = '', quote: string | null = null, have = false;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote) {
			if (c === quote) quote = null;
			else if (c === '\\' && quote === '"' && i + 1 < command.length) current += command[++i];
			else current += c;
		} else if (c === '"' || c === '\'') { quote = c; have = true; }
		else if (c === '\\' && i + 1 < command.length) { current += command[++i]; have = true; }
		else if (/\s/.test(c)) { if (have) argv.push(current); current = ''; have = false; }
		else { current += c; have = true; }
	}
	if (quote) throw Error('Text ended before matching quote was found for ' + quote + '.');
	if (have) argv.push(current);
	if (!argv.length) throw Error('Text was empty (or contained only whitespace)');
	return argv;
}

export class PanelApplication {
	windows: PanelApplicationWindow[] = [];
	private readonly dialogs = new Set<{ destroy(): void }>();
	autohideBlock = 0;
	// the plugin providers in all windows, by unique id
	private readonly providers = new Map<number, PanelCoreProvider>();
	// static gint unqiue_id_counter of panel_application_new_window
	private uniqueIdCounter = 1;
	// drag and drop data
	dropDataReady = false;
	dropOccurred = false;
	dropDesktopFiles = false;
	dropIndex = 0;

	constructor(readonly channel: Channel, readonly factory: PanelModuleFactory, readonly host: PanelApplicationHost, readonly constructors: PanelPluginConstructors) {}

	// panel_application_init: the migration check and the forced run modes
	async init(): Promise<void> {
		const configver = await this.channel.getProperty('/configver', -1);
		if (typeof configver !== 'number' || configver < XFCE4_PANEL_CONFIG_VERSION) {
			try {
				if (!this.host.spawnCommandLineSync) throw Error('Failed to execute child process "' + MIGRATE_BIN + '" (No such file or directory)');
				await this.host.spawnCommandLineSync(MIGRATE_BIN);
			} catch (error) {
				this.host.showError('Failed to launch the migration application', error instanceof Error ? error.message : String(error));
			}
		}
		if (await this.channel.getProperty('/force-all-internal', false) === true) PanelModuleFactory.forceRunMode(PanelModuleRunMode.Internal);
		else if (await this.channel.getProperty('/force-all-external', false) === true) PanelModuleFactory.forceRunMode(PanelModuleRunMode.External);
	}

	// panel_application_finalize
	async finalize(): Promise<void> {
		await this.save(PanelSaveTypes.PluginProviders);
		for (const window of this.windows) this.destroyWindowPlugins(window);
		this.windows = [];
		this.factory.finalize();
	}

	private async isLocked(property: string): Promise<boolean> {
		try { return await this.channel.isPropertyLocked?.(property) ?? false; } catch { return false; }
	}

	// panel_window_migrate_old_properties (panel-window.c), called from the bindings
	private async migrateOldProperties(base: string): Promise<void> {
		const pairs: [string, string][] = [['autohide', 'autohide-behavior'], ['disable-struts', 'enable-struts']];
		for (const [oldName, newName] of pairs) {
			const oldProperty = base + '/' + oldName;
			if (!await this.channel.hasProperty(oldProperty)) continue;
			const newProperty = base + '/' + newName;
			if (await this.channel.hasProperty(newProperty)) {
				await this.channel.resetProperty(oldProperty, false);
				continue;
			}
			const oldBool = await this.channel.getProperty(oldProperty, false) === true;
			// AUTOHIDE_BEHAVIOR_ALWAYS is 2, NEVER is 0
			if (newName === 'enable-struts') await this.channel.setProperty(newProperty, !oldBool, 'b');
			else await this.channel.setProperty(newProperty, oldBool ? 2 : 0, 'u');
			await this.channel.resetProperty(oldProperty, false);
		}
	}

	// panel_application_xfconf_window_bindings. The property bindings are the
	// worker's reload of the channel; what remains is migration and locking.
	async xfconfWindowBindings(window: PanelApplicationWindow): Promise<void> {
		const base = panelsPropertyBase(window.id);
		await this.migrateOldProperties(base);
		window.hasPosition = hasPosition(await this.channel.getProperty(base + '/position'));
		window.locked = await this.isLocked(base);
	}

	removePluginDialog(window: PanelApplicationWindow, pluginName: string | null): Promise<boolean> {
		return this.host.removePluginDialog(window.id, pluginName);
	}

	// panel_application_plugin_delete_config
	async pluginDeleteConfig(name: string | null, uniqueId: number): Promise<void> {
		if (!name || uniqueId === -1) return;
		const property = pluginsPropertyBase(uniqueId);
		if (await this.channel.hasProperty(property)) await this.channel.resetProperty(property, true);
		// xfce_resource_lookup (XFCE_RESOURCE_CONFIG, PANEL_PLUGIN_RC_RELATIVE_PATH)
		const env = this.host.env;
		const dirs = [env.XDG_CONFIG_HOME || (env.HOME ?? '') + '/.config', ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean)];
		for (const dir of dirs) {
			const path = dir + '/xfce4/panel/' + name + '-' + uniqueId + '.rc';
			if (await this.host.exists?.(path)) {
				try { await this.host.unlink?.(path); } catch { /* g_unlink result is ignored */ }
				break;
			}
		}
	}

	// panel_application_load_real
	async loadReal(): Promise<void> {
		let saveChangedIds = false;
		const value = await this.channel.getProperty(PANELS_PROPERTY_PREFIX);
		if (typeof value === 'number' || Array.isArray(value)) {
			const nPanels = Array.isArray(value) ? value.length : value;
			for (let i = 0; i < nPanels; i++) {
				const panelId = Array.isArray(value) ? Number(value[i]) : i;
				// output-name "screen-N" only picks the GdkScreen, and a Broadway
				// display has a single one
				const window = await this.newWindow(panelId, false);
				const array = await this.channel.getProperty(pluginIdsPropertyBase(panelId));
				if (!Array.isArray(array)) continue;
				for (const item of array) {
					const uniqueId = Number(item);
					const name = await this.channel.getProperty(pluginsPropertyBase(uniqueId));
					const pluginName = typeof name === 'string' ? name : null;
					if (uniqueId < 1 || pluginName === null || !await this.pluginInsert(window, pluginName, uniqueId, null, -1)) {
						if (await this.removePluginDialog(window, pluginName)) {
							saveChangedIds = true;
							await this.pluginDeleteConfig(pluginName, uniqueId);
						} else {
							saveChangedIds = false;
							this.host.exitPanel(false);
							break;
						}
					}
				}
			}
		}
		if (this.windows.length === 0) await this.newWindow(-1, true);
		if (saveChangedIds) await this.save(PanelSaveTypes.PluginIds);
	}

	// panel_application_load. The X11 WM_Sn wait (and --disable-wm-check) only
	// apply on an X11 display; a Broadway panel loads directly.
	async load(_disableWmCheck: boolean): Promise<boolean> {
		await this.loadReal();
		return true;
	}

	// panel_application_plugin_move_drag_data_get: the widget target sends "0"
	pluginMoveDragDataGet(): string {
		return '0';
	}

	// panel_application_plugin_move_drag_end
	pluginMoveDragEnd(): void {
		this.windowsBlocked(false);
	}

	// panel_application_plugin_move
	pluginMove(window: PanelApplicationWindow, provider: PanelCoreProvider): void {
		this.windowsBlocked(true);
		const module = panelModuleGetFromPluginProvider(provider);
		this.host.beginPluginMove(window.id, provider.getUniqueId(), module?.getIconName() || null);
	}

	// panel_application_plugin_remove
	async pluginRemove(window: PanelApplicationWindow, provider: PanelCoreProvider): Promise<void> {
		await this.pluginProviderSignal(provider, ProviderSignal.RemovePlugin, window);
	}

	getProvider(uniqueId: number): PanelCoreProvider | undefined {
		return this.providers.get(uniqueId);
	}

	windowOfProvider(uniqueId: number): PanelApplicationWindow | undefined {
		return this.windows.find(window => window.itembar.getChild(uniqueId) !== null);
	}

	// panel_application_plugin_provider_signal; window is the provider's toplevel
	async pluginProviderSignal(provider: PanelCoreProvider, signal: ProviderSignal, toplevel?: PanelApplicationWindow): Promise<void> {
		const window = toplevel ?? this.windowOfProvider(provider.getUniqueId());
		if (!window) return;
		const id = provider.getUniqueId();
		const childSet = (property: ItembarChildProperty, enable: boolean) => window.itembar.setChildProperty(id, property, enable);
		switch (signal) {
			case ProviderSignal.MovePlugin:
				// the Wayland branch opens the preferences instead; a Broadway
				// panel starts the widget drag
				if (!window.locked) this.pluginMove(window, provider);
				break;
			case ProviderSignal.ExpandPlugin:
			case ProviderSignal.CollapsePlugin:
				childSet('expand', signal === ProviderSignal.ExpandPlugin);
				break;
			case ProviderSignal.ShrinkPlugin:
			case ProviderSignal.UnshrinkPlugin:
				childSet('shrink', signal === ProviderSignal.ShrinkPlugin);
				break;
			case ProviderSignal.SmallPlugin:
			case ProviderSignal.UnsmallPlugin:
				childSet('small', signal === ProviderSignal.SmallPlugin);
				break;
			case ProviderSignal.LockPanel:
				window.autohideBlock++;
				this.host.freezeAutohide(window.id);
				break;
			case ProviderSignal.UnlockPanel:
				window.autohideBlock--;
				this.host.thawAutohide(window.id);
				break;
			case ProviderSignal.RemovePlugin:
				if (!window.locked) {
					provider.removed?.();
					const name = provider.getName();
					window.itembar.remove(id);
					this.dropProvider(provider);
					await this.pluginDeleteConfig(name, id);
					await this.saveWindow(window, PanelSaveTypes.PluginIds);
				}
				break;
			case ProviderSignal.AddNewItems:
				this.host.showItems(window.id);
				break;
			case ProviderSignal.PanelPreferences:
				this.host.showPreferences(window.id);
				break;
			case ProviderSignal.PanelLogout:
				await this.logout();
				break;
			case ProviderSignal.PanelAbout:
				this.host.showAbout();
				break;
			case ProviderSignal.PanelHelp:
				this.host.showHelp(null, null);
				break;
			case ProviderSignal.FocusPlugin:
				this.host.focusWindow(window.id);
				break;
			case ProviderSignal.ShowConfigure:
			case ProviderSignal.ShowAbout:
				// signals we can ignore, only for external plugins
				break;
			default:
				console.error('Received unknown provider signal ' + signal);
		}
	}

	private dropProvider(provider: PanelCoreProvider): void {
		if (this.providers.get(provider.getUniqueId()) === provider) this.providers.delete(provider.getUniqueId());
		this.factory.destroyPlugin(provider);
	}

	private destroyWindowPlugins(window: PanelApplicationWindow): void {
		for (const id of window.itembar.getChildIds()) {
			const provider = this.providers.get(id);
			window.itembar.remove(id);
			if (provider) this.dropProvider(provider);
		}
	}

	// panel_application_plugin_insert
	async pluginInsert(window: PanelApplicationWindow, name: string, uniqueId: number, args: string[] | null, position: number): Promise<boolean> {
		const { provider, uniqueId: newUniqueId } = this.factory.newPlugin(name, uniqueId, args, this.constructors);
		if (provider === null) return false;
		// make sure there is no panel configuration with this unique id when a
		// new plugin is created
		if (uniqueId === -1) await this.pluginDeleteConfig(name, newUniqueId);
		this.providers.set(newUniqueId, provider);
		window.itembar.insert({ id: newUniqueId, option: 0, visible: true, minimumLength: 0, naturalLength: 0, row: 0 }, position);
		this.host.setProviderInfo?.(window.id, newUniqueId, false);
		return true;
	}

	// panel_application_dialog_destroyed
	dialogDestroyed(dialog: { destroy(): void }): void {
		if (!this.dialogs.delete(dialog)) return;
		if (this.dialogs.size === 0) this.windowsBlocked(false);
	}

	// panel_application_drag_data_received. data is the plugin name for
	// PluginName, the source unique id for PluginWidget and the uris for
	// TextUriList; the returned succeed is gtk_drag_finish's
	async dragDataReceived(window: PanelApplicationWindow, info: DropTarget, data: string | number | string[] | null): Promise<{ finished: boolean; succeed: boolean }> {
		let succeed = false, saveApplication = false;
		if (await this.getLocked() || window.locked) return { finished: false, succeed: false };
		if (!this.dropDataReady) {
			if (info === DropTarget.TextUriList && Array.isArray(data))
				this.dropDesktopFiles = data.some(uri => uri.endsWith('.desktop'));
			this.dropDataReady = true;
		}
		if (!this.dropOccurred) return { finished: false, succeed: false };
		this.dropOccurred = false;
		switch (info) {
			case DropTarget.PluginName:
				if (typeof data === 'string' && data.length > 0)
					succeed = await this.pluginInsert(window, data, -1, null, this.dropIndex);
				break;
			case DropTarget.PluginWidget: {
				const id = Number(data);
				const provider = this.providers.get(id);
				const parent = this.windowOfProvider(id);
				if (!provider || !parent) return { finished: true, succeed: false };
				if (parent === window) {
					const oldPosition = window.itembar.getChildIndex(id);
					if (this.dropIndex > oldPosition) this.dropIndex--;
					if (oldPosition !== this.dropIndex) window.itembar.reorderChild(id, this.dropIndex);
				} else {
					const expand = parent.itembar.getChildProperty(id, 'expand');
					const shrink = parent.itembar.getChildProperty(id, 'shrink');
					const small = parent.itembar.getChildProperty(id, 'small');
					const child = parent.itembar.getChild(id)!;
					parent.itembar.remove(id);
					window.itembar.add(child);
					window.itembar.reorderChild(id, this.dropIndex);
					window.itembar.setChildProperty(id, 'expand', expand);
					window.itembar.setChildProperty(id, 'shrink', shrink);
					window.itembar.setChildProperty(id, 'small', small);
					this.host.setProviderInfo?.(window.id, id, true);
					saveApplication = true;
				}
				succeed = true;
				break;
			}
			case DropTarget.TextUriList:
				if (this.dropDesktopFiles) {
					if (Array.isArray(data)) {
						const nItems = data.length;
						const text = 'This will create a new launcher plugin on the panel and inserts the dropped files as menu items.';
						const primary = nItems === 1 ? 'Create new launcher from ' + nItems + ' desktop file' : 'Create new launcher from ' + nItems + ' desktop files';
						if (await this.host.confirm('list-add', 'Create _Launcher', text, primary))
							succeed = await this.pluginInsert(window, LAUNCHER_PLUGIN_NAME, -1, data, this.dropIndex);
					}
					this.dropDesktopFiles = false;
				}
				break;
		}
		if (saveApplication) await this.save(PanelSaveTypes.PluginIds);
		else if (succeed) await this.saveWindow(window, PanelSaveTypes.PluginIds);
		return { finished: true, succeed };
	}

	// panel_application_drag_motion: the drag status action, and whether the
	// data must be requested first (gtk_drag_get_data)
	dragMotion(window: PanelApplicationWindow, target: string | null, x: number, y: number): { action: DragAction; requestData: boolean; handled: boolean } {
		let dragAction = DragAction.None;
		if (window.locked) return { action: dragAction, requestData: false, handled: true };
		if (target === 'text/uri-list') {
			if (!this.dropDataReady) return { action: DragAction.None, requestData: true, handled: true };
			if (this.dropDesktopFiles) dragAction = DragAction.Copy;
		} else if (target === 'xfce-panel/plugin-name') dragAction = DragAction.Copy;
		else if (target === 'xfce-panel/plugin-widget') dragAction = DragAction.Move;
		if (dragAction !== DragAction.None) {
			this.dropIndex = window.itembar.getDropIndex(x, y);
			window.itembar.setDropHighlightItem(this.dropIndex);
		}
		return { action: dragAction, requestData: false, handled: dragAction === DragAction.None };
	}

	// panel_application_drag_drop: false when the drop cannot be handled
	dragDrop(target: string | null): boolean {
		if (target === null || !(target in dropTargetNames)) return false;
		this.dropOccurred = true;
		return true;
	}

	// panel_application_drag_leave
	dragLeave(window: PanelApplicationWindow): void {
		this.dropDataReady = false;
		this.dropDesktopFiles = false;
		this.dropOccurred = false;
		window.itembar.setDropHighlightItem(-1);
	}

	windowIdExists(id: number): boolean {
		return this.windows.some(window => window.id === id);
	}

	// panel_application_save
	async save(saveTypes: number): Promise<void> {
		if (await this.isLocked(PANELS_PROPERTY_PREFIX)) return;
		const panels: number[] | null = saveTypes & PanelSaveTypes.PanelIds ? [] : null;
		for (const window of this.windows) {
			panels?.push(window.id);
			await this.saveWindow(window, saveTypes);
		}
		if (panels !== null) {
			try { await this.channel.setProperty(PANELS_PROPERTY_PREFIX, panels, 'av', 'i'); }
			catch { console.warn('Failed to store the number of panels'); }
		}
	}

	// panel_application_save_window
	async saveWindow(window: PanelApplicationWindow, saveTypes: number): Promise<void> {
		if (window.locked || !(saveTypes & (PanelSaveTypes.PluginIds | PanelSaveTypes.PluginProviders))) return;
		const children = window.itembar.getChildIds();
		let array: number[] | null = null;
		if (saveTypes & PanelSaveTypes.PluginIds) {
			if (children.length === 0) {
				const property = pluginIdsPropertyBase(window.id);
				if (await this.channel.hasProperty(property)) await this.channel.resetProperty(property, false);
				return;
			}
			array = [];
		}
		for (const pluginId of children) {
			const provider = this.providers.get(pluginId);
			if (array !== null) {
				array.push(pluginId);
				const name = provider?.getName();
				if (name) await this.channel.setProperty(pluginsPropertyBase(pluginId), name, 's');
			}
			if (saveTypes & PanelSaveTypes.PluginProviders) provider?.save?.();
		}
		if (array !== null) await this.channel.setProperty(pluginIdsPropertyBase(window.id), array, 'av', 'i');
	}

	// panel_application_take_dialog
	takeDialog(dialog: { destroy(): void }): void {
		if (this.dialogs.size === 0) this.windowsBlocked(true);
		this.dialogs.add(dialog);
	}

	// panel_application_destroy_dialogs
	destroyDialogs(): void {
		for (const dialog of [...this.dialogs]) {
			dialog.destroy();
			this.dialogDestroyed(dialog);
		}
	}

	// panel_application_add_new_item; arguments are the plugin's (the launcher's uris)
	async addNewItem(window: PanelApplicationWindow | null, pluginName: string, args: string[] | null): Promise<void> {
		if (this.windows.length === 0) return;
		if (await this.getLocked()) return;
		if (!this.factory.hasModule(pluginName)) {
			console.warn('The plugin "' + pluginName + '" you want to add is not known by the panel');
			return;
		}
		if (window === null) {
			if (this.windows.length >= 2) {
				const panelId = await this.host.choosePanel(this);
				if (panelId === -1) return;
				window = this.getWindow(panelId) ?? null;
			} else window = this.windows[0];
		}
		if (window !== null && !window.locked)
			if (await this.pluginInsert(window, pluginName, -1, args, -1)) await this.saveWindow(window, PanelSaveTypes.PluginIds);
	}

	// panel_application_new_window
	async newWindow(panelId: number, newWindow: boolean): Promise<PanelApplicationWindow> {
		if (newWindow) {
			panelId = this.uniqueIdCounter;
			while (this.windowIdExists(panelId)) panelId = ++this.uniqueIdCounter;
		} else if (this.windowIdExists(panelId)) throw Error('Panel ' + panelId + ' already exists');
		const window = new PanelApplicationWindow(panelId, this.autohideBlock);
		this.windows.push(window);
		if (newWindow) await this.channel.resetProperty(panelsPropertyBase(panelId), true);
		// g_object_bind_property of mode, size, nrows, icon-size, dark-mode and
		// border-width onto the itembar is the view's metrics on each render
		await this.xfconfWindowBindings(window);
		if (!window.hasPosition) {
			if (!newWindow) console.warn('No panel position set, restoring default');
			const idx = this.windows.indexOf(window);
			const base = panelsPropertyBase(panelId);
			await this.channel.setProperty(base + '/position', 'p=0;x=100;y=' + (30 + idx * (48 + 10)), 's');
			await this.channel.setProperty(base + '/size', 48, 'u');
			window.hasPosition = true;
		}
		if (newWindow) await this.save(PanelSaveTypes.PanelIds);
		return window;
	}

	// panel_application_remove_window
	async removeWindow(window: PanelApplicationWindow): Promise<void> {
		if (!this.windows.includes(window)) return;
		if (await this.getLocked() || window.locked) return;
		this.windows = this.windows.filter(item => item !== window);
		for (const id of window.itembar.getChildIds()) {
			const provider = this.providers.get(id);
			if (provider) await this.pluginProviderSignal(provider, ProviderSignal.RemovePlugin, window);
		}
		this.destroyWindowPlugins(window);
		await this.channel.resetProperty(panelsPropertyBase(window.id), true);
		await this.save(PanelSaveTypes.PanelIds);
		if (this.windows.length === 0) this.host.exitPanel(false);
	}

	getWindows(): PanelApplicationWindow[] {
		return this.windows;
	}

	getWindow(panelId: number): PanelApplicationWindow | undefined {
		return this.windows.find(window => window.id === panelId);
	}

	// panel_application_window_select
	windowSelect(window: PanelApplicationWindow | null): void {
		for (const item of this.windows) {
			item.active = item === window;
			this.host.setWindowActive(item.id, item.active);
		}
	}

	// panel_application_windows_blocked
	windowsBlocked(blocked: boolean): void {
		if (blocked) this.autohideBlock++;
		else this.autohideBlock--;
		for (const window of this.windows) {
			if (blocked) { window.autohideBlock++; this.host.freezeAutohide(window.id); }
			else { window.autohideBlock--; this.host.thawAutohide(window.id); }
		}
	}

	// panel_application_get_locked
	async getLocked(): Promise<boolean> {
		if (await this.isLocked('/')) return true;
		for (const window of this.windows) if (!window.locked) return false;
		return true;
	}

	// panel_application_logout
	async logout(): Promise<void> {
		let command = 'xfce4-session-logout';
		const client = this.host.sessionClient?.() ?? null;
		if (client !== null) {
			await client.requestShutdown();
			return;
		}
		if (!this.host.env.SESSION_MANAGER) {
			// the "close the X server" text is X11 only
			if (await this.host.confirm('application-exit', 'Quit', null, 'Are you sure you want to quit the panel?'))
				command = 'xfce4-panel --quit';
			else return;
		}
		try {
			await this.host.spawnCommandLine(command);
		} catch (error) {
			this.host.showError('Failed to execute command "' + command + '"', error instanceof Error ? error.message : String(error));
		}
	}

	// the JS panel re-reads the whole channel on every change (panel.worker.ts
	// load); bring the window and provider models in line with it without
	// writing, the way the bindings keep a GTK panel in line with xfconf
	async syncWindows(config: PanelConfiguration): Promise<void> {
		const ids = config.panels.map(panel => panel.id);
		for (const window of [...this.windows])
			if (!ids.includes(window.id)) {
				this.windows = this.windows.filter(item => item !== window);
				this.destroyWindowPlugins(window);
			}
		const ordered: PanelApplicationWindow[] = [];
		for (const panel of config.panels) {
			let window = this.getWindow(panel.id);
			if (!window) {
				window = new PanelApplicationWindow(panel.id, this.autohideBlock);
				this.windows.push(window);
			}
			window.hasPosition = hasPosition(panel.properties.position);
			window.locked = await this.isLocked(panelsPropertyBase(panel.id));
			ordered.push(window);
		}
		this.windows = ordered;
		for (const panel of config.panels) {
			const window = this.getWindow(panel.id)!;
			const wanted = panel.plugins.filter(plugin => plugin.name !== null && plugin.id >= 1);
			for (const id of window.itembar.getChildIds())
				if (!wanted.some(plugin => plugin.id === id)) {
					const elsewhere = config.panels.some(other => other !== panel && other.plugins.some(plugin => plugin.id === id));
					const child = window.itembar.getChild(id);
					window.itembar.remove(id);
					const provider = this.providers.get(id);
					if (elsewhere && child) {
						const target = this.getWindow(config.panels.find(other => other.plugins.some(plugin => plugin.id === id))!.id);
						if (target && target.itembar.getChild(id) === null) target.itembar.add(child);
					} else if (provider) this.dropProvider(provider);
				}
			for (const plugin of wanted) {
				if (window.itembar.getChild(plugin.id) !== null) continue;
				const provider = this.providers.get(plugin.id);
				if (provider && provider.getName() === plugin.name) {
					window.itembar.add({ id: plugin.id, option: 0, visible: true, minimumLength: 0, naturalLength: 0, row: 0 });
					continue;
				}
				if (provider) this.dropProvider(provider);
				await this.pluginInsert(window, plugin.name!, plugin.id, null, -1);
			}
			wanted.forEach((plugin, index) => { if (window.itembar.getChild(plugin.id) !== null) window.itembar.reorderChild(plugin.id, index); });
		}
	}
}
