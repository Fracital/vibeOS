// xfce4-panel e801d6e2, panel/panel-dbus-service.c and panel-dbus-service-infos.xml.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. The gdbus-codegen skeleton (XfcePanelExportedService)
// becomes Bus.exportObject with the XML's signatures and introspection.
import type { Bus, Unsubscribe, Variant } from '../../vgtk/platform/index.ts';
import type { PanelCoreProvider } from './panel-module.ts';

// common/panel-dbus.h
export const PANEL_DBUS_NAME = 'org.xfce.Panel';
export const PANEL_DBUS_PATH = '/org/xfce/Panel';
export const PANEL_DBUS_INTERFACE = 'org.xfce.Panel';

// panel-dbus-service-infos.xml: the methods, their arguments and directions
export const panelDBusMethods = {
	DisplayPreferencesDialog: { inSignature: 'uu', outSignature: '' },
	DisplayItemsDialog: { inSignature: 'u', outSignature: '' },
	Save: { inSignature: '', outSignature: '' },
	AddNewItem: { inSignature: 'sas', outSignature: '' },
	PluginEvent: { inSignature: 'ssv', outSignature: 'b' },
	Terminate: { inSignature: 'b', outSignature: '' },
};
export const panelDBusIntrospectionXml = '<interface name="org.xfce.Panel">' +
	'<method name="DisplayPreferencesDialog"><arg name="active" direction="in" type="u"/><arg name="socket_id" direction="in" type="u"/></method>' +
	'<method name="DisplayItemsDialog"><arg name="active" direction="in" type="u"/></method>' +
	'<method name="Save"/>' +
	'<method name="AddNewItem"><arg name="plugin_name" direction="in" type="s"/><arg name="arguments" direction="in" type="as"/></method>' +
	'<method name="PluginEvent"><arg name="plugin_name" direction="in" type="s"/><arg name="name" direction="in" type="s"/><arg name="value" direction="in" type="v"/><arg name="succeed" direction="out" type="b"/></method>' +
	'<method name="Terminate"><arg name="restart" direction="in" type="b"/></method>' +
	'</interface>';

// what the method handlers call: panel_preferences_dialog_show_from_id,
// panel_item_dialog_show_from_id, panel_application_save (SAVE_EVERYTHING),
// panel_application_add_new_item (NULL window), panel_module_factory_get_plugins
// and gtk_main_quit with xfce_session_client_discard
export interface PanelDBusServiceTarget {
	showPreferences(active: number, socketId: number): void | Promise<void>;
	showItems(active: number): void | Promise<void>;
	saveEverything(): Promise<void>;
	addNewItem(pluginName: string, args: string[] | null): Promise<void>;
	getPlugins(pluginName: string): PanelCoreProvider[];
	quit(): void | Promise<void>;
	discardSession?(): void;
}

// struct PluginEvent
interface PluginEvent {
	handle: number;
	name: string;
	value: Variant;
	plugins: PanelCoreProvider[];
}

// shared boolean for restart or quit
let dbusExitRestart = false;

export class PanelDBusService {
	// queue for remote-events
	private remoteEvents: Map<number, PluginEvent> | null = null;
	private readonly resultHandlers = new Map<PanelCoreProvider, () => void>();
	private unexport?: Unsubscribe;

	// panel_dbus_service_init: export the skeleton on the session bus; without
	// a bus the service only dispatches (the exporter calls its methods)
	constructor(bus: Bus | null, private readonly target: PanelDBusServiceTarget) {
		if (bus === null) return;
		try {
			this.unexport = bus.exportObject(PANEL_DBUS_PATH, PANEL_DBUS_INTERFACE, {
				DisplayPreferencesDialog: async args => { await this.displayPreferencesDialog(Number(args[0]), Number(args[1])); return []; },
				DisplayItemsDialog: async args => { await this.displayItemsDialog(Number(args[0])); return []; },
				Save: async () => { await this.save(); return []; },
				AddNewItem: async args => { await this.addNewItem(String(args[0]), Array.isArray(args[1]) ? args[1].map(String) : []); return []; },
				PluginEvent: args => [this.pluginEvent(String(args[0]), String(args[1]), args[2] as Variant)],
				Terminate: async args => { await this.terminate(args[0] === true); return []; },
			}, { methods: panelDBusMethods, introspectionXml: panelDBusIntrospectionXml });
		} catch (error) {
			console.error('Failed to export panel D-BUS interface: ' + (error instanceof Error ? error.message : String(error)));
		}
	}

	// panel_dbus_service_finalize
	finalize(): void {
		for (const disconnect of this.resultHandlers.values()) disconnect();
		this.resultHandlers.clear();
		this.unexport?.();
		this.unexport = undefined;
		this.remoteEvents = null;
	}

	async displayPreferencesDialog(active: number, socketId: number): Promise<void> {
		await this.target.showPreferences(active, socketId);
	}

	async displayItemsDialog(active: number): Promise<void> {
		await this.target.showItems(active);
	}

	async save(): Promise<void> {
		await this.target.saveEverything();
	}

	async addNewItem(pluginName: string, args: string[] | null): Promise<void> {
		if (args !== null && (args.length === 0 || args[0] === '')) args = null;
		await this.target.addNewItem(pluginName, args);
	}

	// panel_dbus_service_plugin_event: the variant is the boxed GValue
	pluginEvent(pluginName: string, name: string, variant: Variant): boolean {
		const plugins = this.target.getPlugins(pluginName);
		let pluginReplied = false;
		for (let i = 0; i < plugins.length; i++) {
			const handle = { value: 0 };
			const provider = plugins[i];
			const result = provider.remoteEvent ? remoteEvent(provider, name, variant, handle) : false;
			if (handle.value > 0 && i + 1 < plugins.length) {
				const event: PluginEvent = { handle: handle.value, name, value: variant, plugins: plugins.slice(i + 1) };
				if (this.remoteEvents === null) this.remoteEvents = new Map();
				this.remoteEvents.set(event.handle, event);
				this.connectResult(provider);
				// not entirely sure the event is handled, but at least suitable
				// plugins were found
				pluginReplied = true;
				break;
			} else if (result) {
				pluginReplied = true;
				break;
			}
		}
		return pluginReplied;
	}

	private connectResult(provider: PanelCoreProvider): void {
		const disconnect = provider.connectRemoteEventResult?.((handle, result) => this.pluginEventResult(provider, handle, result));
		if (disconnect) this.resultHandlers.set(provider, disconnect);
	}

	async terminate(restart: boolean): Promise<void> {
		await PanelDBusService.exitPanel(restart, this.target);
	}

	// panel_dbus_service_plugin_event_free: the event is garbage collected
	private pluginEventFree(handle: number): void {
		this.remoteEvents?.delete(handle);
	}

	// panel_dbus_service_plugin_event_result
	pluginEventResult(prevProvider: PanelCoreProvider, handle: number, result: boolean): void {
		this.resultHandlers.get(prevProvider)?.();
		this.resultHandlers.delete(prevProvider);
		const event = this.remoteEvents?.get(handle);
		if (event === undefined) return;
		if (!result) {
			while (event.plugins.length) {
				const provider = event.plugins.shift()!;
				const newHandle = { value: 0 };
				const newResult = remoteEvent(provider, event.name, event.value, newHandle);
				if (newHandle.value > 0 && event.plugins.length) {
					this.remoteEvents!.delete(handle);
					event.handle = newHandle.value;
					this.remoteEvents!.set(event.handle, event);
					this.connectResult(provider);
					return;
				} else if (newResult) break;
			}
		}
		this.pluginEventFree(handle);
	}

	pendingRemoteEvents(): number {
		return this.remoteEvents?.size ?? 0;
	}

	// panel_dbus_service_exit_panel
	static async exitPanel(restart: boolean, target: Pick<PanelDBusServiceTarget, 'quit' | 'discardSession'>): Promise<void> {
		target.discardSession?.();
		dbusExitRestart = restart;
		await target.quit();
	}

	// panel_dbus_service_get_restart
	static getRestart(): boolean {
		return dbusExitRestart;
	}

	static resetRestart(): void {
		dbusExitRestart = false;
	}
}

// xfce_panel_plugin_provider_remote_event: the '\0' byte of a bare
// PLUGIN-NAME:NAME event means no value
function remoteEvent(provider: PanelCoreProvider, name: string, variant: Variant, handle: { value: number }): boolean {
	if (!provider.remoteEvent) return false;
	const value = variant.signature === 'y' && Number(variant.value) === 0 ? null : variant;
	return provider.remoteEvent(name, value, handle);
}
