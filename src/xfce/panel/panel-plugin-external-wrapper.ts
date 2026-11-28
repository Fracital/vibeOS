// xfce4-panel e801d6e2, panel/panel-plugin-external-wrapper.c,
// panel-plugin-external-wrapper.h and panel-plugin-external-wrapper-infos.xml.
// Copyright (C) 2017 Ali Abdallah <ali@xfce.org>.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later.
//
// The panel end of org.xfce.Panel.Wrapper: the panel exports
// /org/xfce/Panel/Wrapper/<unique id> on the session bus it owns
// org.xfce.Panel on, emits Set and RemoteEvent to the wrapper process and
// takes its ProviderSignal and RemoteEventResult calls.
import type { Bus, Unsubscribe, Variant } from '../../vgtk/platform/index.ts';
import {
	PanelPluginExternal, PluginArgv, ProviderSignal,
	type ExternalPluginHost, type ExternalScheduler, type GValue, type PanelModuleInfo, type PluginProperty,
} from './panel-plugin-external.ts';

// common/panel-dbus.h
export const PANEL_DBUS_NAME = 'org.xfce.Panel';
export const PANEL_DBUS_PATH = '/org/xfce/Panel';
export const panelDbusWrapperPath = (id: number): string => PANEL_DBUS_PATH + '/Wrapper/' + id;
export const PANEL_DBUS_WRAPPER_INTERFACE = PANEL_DBUS_NAME + '.Wrapper';
export const panelDbusPluginName = (id: number): string => PANEL_DBUS_NAME + 'Plugin' + id;
export const panelDbusPluginPath = (id: number): string => PANEL_DBUS_PATH + 'Plugin' + id;
export const PANEL_DBUS_EXTERNAL_INTERFACE = PANEL_DBUS_NAME + '.External';

// HELPERDIR G_DIR_SEPARATOR_S "wrapper": helper_path_prefix is the libdir,
// and the vibeOS session installs the program at
// /usr/lib/xfce4/panel/wrapper-2.0 (build-vibeos-session-wasm.sh helpers)
export const WRAPPER_BIN = '/usr/lib/xfce4/panel/wrapper';

// panel-plugin-external-wrapper-infos.xml, for Introspect
export const wrapperIntrospectionXml = '<interface name="org.xfce.Panel.Wrapper">' +
	'<signal name="Set"><arg name="values" type="a(uv)"/></signal>' +
	'<signal name="RemoteEvent"><arg name="name" type="s"/><arg name="value" type="v"/><arg name="handle" type="u"/></signal>' +
	'<method name="ProviderSignal"><annotation name="org.freedesktop.DBus.Method.NoReply" value="true"/><arg name="signal" type="u" direction="in"/></method>' +
	'<method name="RemoteEventResult"><annotation name="org.freedesktop.DBus.Method.NoReply" value="true"/><arg name="handle" type="u" direction="in"/><arg name="result" type="b" direction="in"/></method>' +
	'</interface>';

const G_MAXUINT = 0xffffffff;
// the static handle_counter of panel_plugin_external_wrapper_remote_event,
// shared by every wrapper of the panel
let handleCounter = 0;
export function resetRemoteEventHandles(): void { handleCounter = 0; }

// panel_plugin_external_wrapper_gvalue_prop_to_gvariant
export function gvaluePropToGvariant(value: GValue, warning?: (message: string) => void): Variant | null {
	switch (value.type) {
		case 'int': return { signature: 'i', value: value.value | 0 };
		case 'int64': return { signature: 'x', value: value.value };
		case 'uint': return { signature: 'u', value: value.value >>> 0 };
		case 'uint64': return { signature: 't', value: value.value };
		case 'boolean': return { signature: 'b', value: value.value };
		case 'double': return { signature: 'd', value: value.value };
		case 'string': return { signature: 's', value: value.value };
		// G_TYPE_VARIANT goes as the variant it holds, a tuple for the
		// geometry
		case 'variant': return value.value;
		// only throw a warning (instead of an assertion) here as otherwise invalid
		// types sent to the panel via dbus would let the panel crash
		default:
			warning?.('g_warn_if_reached: gvalue ' + value.type + ' has no GVariant type');
			return null;
	}
}

export type RemoteEventResultHandler = (handle: number, result: boolean) => void;

export abstract class PanelPluginExternalWrapper extends PanelPluginExternal {
	protected readonly bus: Bus;
	// the exported skeleton (PROP_SKELETON), null when the export failed
	private skeleton: Unsubscribe | null = null;
	private showConfigureFlag = false;
	private showAboutFlag = false;
	private readonly remoteEventResultHandlers = new Set<RemoteEventResultHandler>();

	// panel_plugin_external_wrapper_class_init, _init and _constructed
	constructor(module: PanelModuleInfo, uniqueId: number, args: readonly string[] | null, host: ExternalPluginHost, bus: Bus, scheduler?: ExternalScheduler) {
		super(module, uniqueId, args, host, scheduler);
		this.bus = bus;
		// register the object in dbus, the wrapper will monitor this object
		const path = panelDbusWrapperPath(uniqueId);
		try {
			this.skeleton = bus.exportObject(path, PANEL_DBUS_WRAPPER_INTERFACE, {
				ProviderSignal: args => { this.dbusProviderSignal(Number(args[0])); return []; },
				RemoteEventResult: args => { this.dbusRemoteEventResult(Number(args[0]), args[1] === true); return []; },
			}, {
				methods: { ProviderSignal: { inSignature: 'u', outSignature: '' }, RemoteEventResult: { inSignature: 'ub', outSignature: '' } },
				introspectionXml: wrapperIntrospectionXml,
			});
			this.host.debug?.('Exported object at path ' + path);
		} catch (error) {
			this.host.critical?.('Failed to export object at path ' + path + ': ' + (error instanceof Error ? error.message : String(error)));
		}
	}

	// panel_plugin_external_wrapper_get_property (PROP_SKELETON)
	get exported(): boolean { return this.skeleton !== null; }

	// panel_plugin_external_wrapper_finalize
	override dispose(): void {
		if (this.isDisposed()) return;
		super.dispose();
		this.skeleton?.();
		this.skeleton = null;
		this.remoteEventResultHandlers.clear();
	}

	// the "remote-event-result" signal (VOID:UINT,BOOLEAN)
	connectRemoteEventResult(handler: RemoteEventResultHandler): () => void {
		this.remoteEventResultHandlers.add(handler);
		return () => { this.remoteEventResultHandlers.delete(handler); };
	}

	// panel_plugin_external_wrapper_get_argv. PLUGIN_ARGV_SOCKET_ID stays
	// empty here, as in the g_new0 array; the windowing subclass sets it.
	protected getArgv(args: readonly string[] | null): string[] | null {
		const argc = PluginArgv.Arguments + (args?.length ?? 0);
		const argv = new Array<string>(argc);
		argv[PluginArgv.Argv0] = WRAPPER_BIN + '-' + this.module.api;
		argv[PluginArgv.Filename] = this.module.filename;
		argv[PluginArgv.UniqueId] = String(this.uniqueId);
		argv[PluginArgv.Name] = this.module.name;
		argv[PluginArgv.DisplayName] = this.module.displayName;
		argv[PluginArgv.Comment] = this.module.comment;
		// append the arguments
		if (args) for (let i = 0; i < args.length; i++) argv[i + PluginArgv.Arguments] = args[i];
		return argv;
	}

	// panel_plugin_external_wrapper_set_properties
	protected setPropertiesImpl(properties: readonly PluginProperty[]): void {
		const values: [number, Variant][] = [];
		// put properties in a dbus-suitable array for the wrapper
		for (const property of properties) {
			const variant = gvaluePropToGvariant(property.value, message => this.host.warning?.(message));
			if (variant === null) {
				this.host.warning?.('Failed to convert wrapper property from gvalue:' + property.value.type + ' to gvariant');
				return;
			}
			values.push([property.type, variant]);
		}
		if (this.skeleton === null) return;
		// send array to the wrapper
		this.bus.emitSignal(panelDbusWrapperPath(this.uniqueId), PANEL_DBUS_WRAPPER_INTERFACE, 'Set', 'a(uv)', [values]);
	}

	// panel_plugin_external_wrapper_remote_event
	protected remoteEventImpl(name: string, value: GValue | null): { handled: boolean; handle: number } {
		if (handleCounter > G_MAXUINT - 2) handleCounter = 0;
		const handle = ++handleCounter;
		// a missing value is g_variant_new_variant (g_variant_new_byte ('\0')):
		// the "v" of the signal then holds that variant, not the byte, as
		// upstream sends it
		const empty: Variant = { signature: 'v', value: { signature: 'y', value: 0 } };
		let variant: Variant;
		if (value === null) variant = empty;
		else {
			const converted = gvaluePropToGvariant(value, message => this.host.warning?.(message));
			if (converted === null) {
				this.host.warning?.('Failed to convert value from gvalue:' + value.type + ' to gvariant');
				variant = empty;
			} else variant = converted;
		}
		if (this.skeleton !== null)
			this.bus.emitSignal(panelDbusWrapperPath(this.uniqueId), PANEL_DBUS_WRAPPER_INTERFACE, 'RemoteEvent', 'svu', [name, variant, handle]);
		// G_DBUS_METHOD_INVOCATION_HANDLED
		return { handled: true, handle };
	}

	// panel_plugin_external_wrapper_get_show_configure
	protected getShowConfigureImpl(): boolean { return this.showConfigureFlag; }

	// panel_plugin_external_wrapper_get_show_about
	protected getShowAboutImpl(): boolean { return this.showAboutFlag; }

	// panel_plugin_external_wrapper_dbus_provider_signal
	dbusProviderSignal(signal: ProviderSignal): void {
		switch (signal) {
			case ProviderSignal.ShowConfigure:
				this.showConfigureFlag = true;
				break;
			case ProviderSignal.ShowAbout:
				this.showAboutFlag = true;
				break;
			default:
				// other signals are handled in panel-applications.c
				this.host.emitProviderSignal(signal);
				break;
		}
	}

	// panel_plugin_external_wrapper_dbus_remote_event_result
	dbusRemoteEventResult(handle: number, result: boolean): void {
		for (const handler of [...this.remoteEventResultHandlers]) handler(handle, result);
	}
}
