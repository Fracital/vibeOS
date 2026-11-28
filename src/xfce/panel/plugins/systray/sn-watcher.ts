// xfce4-panel e801d6e2, plugins/systray/sn-watcher.xml, through the
// gdbus-codegen output the meson build generates (interface prefix
// org.kde.StatusNotifierWatcher, C name SnWatcher). The skeleton exports the
// watcher on the session bus; the proxy is the host side client.
import type { Bus, BusSignal, Unsubscribe, Variant } from '../../../../vgtk/platform/types.ts';
import { SnObject } from './sn-util.ts';

export const watcherName = 'org.kde.StatusNotifierWatcher';
export const watcherPath = '/StatusNotifierWatcher';
export const propertiesInterface = 'org.freedesktop.DBus.Properties';

export const watcherIntrospectionXml = '<interface name="' + watcherName + '">' +
	'<method name="RegisterStatusNotifierItem"><arg name="service" type="s" direction="in"/></method>' +
	'<method name="RegisterStatusNotifierHost"><arg name="service" type="s" direction="in"/></method>' +
	'<property name="RegisteredStatusNotifierItems" type="as" access="read"/>' +
	'<property name="IsStatusNotifierHostRegistered" type="b" access="read"/>' +
	'<property name="ProtocolVersion" type="i" access="read"/>' +
	'<signal name="StatusNotifierItemRegistered"><arg type="s" name="service"/></signal>' +
	'<signal name="StatusNotifierItemUnregistered"><arg type="s" name="service"/></signal>' +
	'<signal name="StatusNotifierHostRegistered"/></interface>';
const propertiesIntrospectionXml = '<interface name="' + propertiesInterface + '">' +
	'<method name="Get"><arg name="interface_name" type="s" direction="in"/><arg name="property_name" type="s" direction="in"/><arg name="value" type="v" direction="out"/></method>' +
	'<method name="GetAll"><arg name="interface_name" type="s" direction="in"/><arg name="properties" type="a{sv}" direction="out"/></method>' +
	'<method name="Set"><arg name="interface_name" type="s" direction="in"/><arg name="property_name" type="s" direction="in"/><arg name="value" type="v" direction="in"/></method>' +
	'<signal name="PropertiesChanged"><arg type="s" name="interface_name"/><arg type="a{sv}" name="changed_properties"/><arg type="as" name="invalidated_properties"/></signal></interface>';

const propertySignatures: Record<string, string> = {
	RegisteredStatusNotifierItems: 'as',
	IsStatusNotifierHostRegistered: 'b',
	ProtocolVersion: 'i',
};

export function dbusError(name: string, message: string): Error {
	return Object.assign(new Error(message), {name});
}

// g_dbus_is_name: a unique (":") or well-known bus name of at most 255
// bytes with at least two elements; well-known elements may not start
// with a digit.
export function gDbusIsName(name: unknown): name is string {
	if (typeof name !== 'string' || name.length === 0 || name.length > 255) return false;
	if (name.startsWith(':')) return /^:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(name);
	return /^[A-Za-z_-][A-Za-z0-9_-]*(?:\.[A-Za-z_-][A-Za-z0-9_-]*)+$/.test(name);
}

export interface SnMethodInvocation {
	readonly sender: string;
	complete(): void;
	returnError(name: string, message: string): void;
}

// _SnWatcherSkeleton: property storage, the org.freedesktop.DBus.Properties
// vtable and the idle PropertiesChanged emission of gdbus-codegen.
export class SnWatcherSkeleton extends SnObject {
	private readonly values: Record<string, unknown> = {
		RegisteredStatusNotifierItems: [] as string[],
		IsStatusNotifierHostRegistered: false,
		ProtocolVersion: 0,
	};
	private readonly changed = new Map<string, unknown>();
	private changedIdle?: ReturnType<typeof setTimeout>;
	private exported: Unsubscribe[] = [];
	private bus?: Bus;
	private path = '';

	getConnection(): Bus | undefined { return this.bus; }

	private setValue(name: string, value: unknown): void {
		if (JSON.stringify(this.values[name]) === JSON.stringify(value)) return;
		if (!this.changed.has(name)) this.changed.set(name, this.values[name]);
		this.values[name] = value;
		this.notify(name);
		if (this.bus && !this.changedIdle) this.changedIdle = setTimeout(() => this.emitChanged(), 0);
	}

	// _sn_watcher_emit_changed: only properties whose value differs from
	// the one at the first change of this idle cycle are sent.
	private emitChanged(): void {
		this.changedIdle = undefined;
		const changed: [string, Variant][] = [];
		for (const [name, original] of this.changed)
			if (JSON.stringify(original) !== JSON.stringify(this.values[name]))
				changed.push([name, {signature: propertySignatures[name], value: structuredClone(this.values[name])}]);
		this.changed.clear();
		if (changed.length && this.bus) this.bus.emitSignal(this.path, propertiesInterface, 'PropertiesChanged', 'sa{sv}as', [watcherName, changed, []]);
	}

	setRegisteredStatusNotifierItems(items: readonly string[] | null): void { this.setValue('RegisteredStatusNotifierItems', items ? [...items] : []); }
	setIsStatusNotifierHostRegistered(value: boolean): void { this.setValue('IsStatusNotifierHostRegistered', value); }
	setProtocolVersion(value: number): void { this.setValue('ProtocolVersion', value); }
	getRegisteredStatusNotifierItems(): string[] { return [...this.values.RegisteredStatusNotifierItems as string[]]; }

	private property(name: unknown): Variant {
		if (typeof name !== 'string' || !Object.hasOwn(propertySignatures, name))
			throw dbusError('org.freedesktop.DBus.Error.InvalidArgs', 'No such property "' + String(name) + '"');
		return {signature: propertySignatures[name], value: structuredClone(this.values[name])};
	}

	private invoke(signal: string, args: unknown[], sender: string | undefined): Promise<unknown[]> {
		return new Promise((resolve, reject) => {
			let done = false;
			const invocation: SnMethodInvocation = {
				sender: sender ?? '',
				complete: () => { if (!done) { done = true; resolve([]); } },
				returnError: (name, message) => { if (!done) { done = true; reject(dbusError(name, message)); } },
			};
			this.emit(signal, invocation, ...args);
			// gdbus-codegen returns UnknownMethod when no handler handled it
			if (!done) invocation.returnError('org.freedesktop.DBus.Error.UnknownMethod', 'Method not implemented');
		});
	}

	// g_dbus_interface_skeleton_export
	export(bus: Bus, path: string): void {
		if (this.bus) throw Error('SnWatcher skeleton already exported');
		const service = (args: unknown[]) => {
			if (typeof args[0] !== 'string') throw dbusError('org.freedesktop.DBus.Error.InvalidArgs', 'Invalid service');
			return args[0];
		};
		const exported: Unsubscribe[] = [];
		try {
			exported.push(bus.exportObject(path, watcherName, {
				RegisterStatusNotifierItem: (args, sender) => this.invoke('handle-register-status-notifier-item', [service(args)], sender),
				RegisterStatusNotifierHost: (args, sender) => this.invoke('handle-register-status-notifier-host', [service(args)], sender),
			}, {methods: {
				RegisterStatusNotifierItem: {inSignature: 's', outSignature: ''},
				RegisterStatusNotifierHost: {inSignature: 's', outSignature: ''},
			}, introspectionXml: watcherIntrospectionXml}));
			exported.push(bus.exportObject(path, propertiesInterface, {
				Get: ([iface, name]) => {
					if (iface !== watcherName) throw dbusError('org.freedesktop.DBus.Error.InvalidArgs', 'No such interface "' + String(iface) + '"');
					return [this.property(name)];
				},
				GetAll: ([iface]) => {
					if (iface !== watcherName) throw dbusError('org.freedesktop.DBus.Error.InvalidArgs', 'No such interface "' + String(iface) + '"');
					return [Object.keys(propertySignatures).map(name => [name, this.property(name)])];
				},
				Set: ([iface, name]) => {
					if (iface !== watcherName) throw dbusError('org.freedesktop.DBus.Error.InvalidArgs', 'No such interface "' + String(iface) + '"');
					this.property(name);
					throw dbusError('org.freedesktop.DBus.Error.InvalidArgs', 'Property "' + String(name) + '" is not writable');
				},
			}, {methods: {
				Get: {inSignature: 'ss', outSignature: 'v'},
				GetAll: {inSignature: 's', outSignature: 'a{sv}'},
				Set: {inSignature: 'ssv', outSignature: ''},
			}, introspectionXml: propertiesIntrospectionXml}));
		} catch (error) {
			for (const stop of exported.reverse()) stop();
			throw error;
		}
		this.bus = bus;
		this.path = path;
		this.exported = exported;
		// the codegen idle is scheduled at the first property change, so
		// values set before the export are announced once it is exported
		if (this.changed.size && !this.changedIdle) this.changedIdle = setTimeout(() => this.emitChanged(), 0);
	}

	unexport(): void {
		if (this.changedIdle) clearTimeout(this.changedIdle);
		this.changedIdle = undefined;
		this.changed.clear();
		for (const stop of this.exported.splice(0).reverse()) stop();
		this.bus = undefined;
	}

	emitStatusNotifierItemRegistered(service: string): void {
		this.bus?.emitSignal(this.path, watcherName, 'StatusNotifierItemRegistered', 's', [service]);
	}

	emitStatusNotifierItemUnregistered(service: string): void {
		this.bus?.emitSignal(this.path, watcherName, 'StatusNotifierItemUnregistered', 's', [service]);
	}

	protected override finalize(): void {
		this.unexport();
	}
}

// _SnWatcherProxy over GDBusProxy (G_DBUS_PROXY_FLAGS_NONE): a property
// cache filled by GetAll and kept current by PropertiesChanged, and the
// two item signals. GDBusProxy ignores a failing GetAll.
export class SnWatcherProxy extends SnObject {
	private readonly cache = new Map<string, Variant>();
	private readonly stops: Unsubscribe[] = [];
	private constructor(private readonly bus: Bus, readonly name: string, readonly path: string) { super(); }

	static async create(bus: Bus, name: string, path: string, cancelled: () => boolean): Promise<SnWatcherProxy | null> {
		const proxy = new SnWatcherProxy(bus, name, path);
		proxy.stops.push(bus.subscribe({sender: name, path, interfaceName: watcherName}, signal => proxy.signal(signal)));
		proxy.stops.push(bus.subscribe({sender: name, path, interfaceName: propertiesInterface, member: 'PropertiesChanged'}, signal => proxy.propertiesChanged(signal)));
		try {
			const [all] = await bus.call(name, path, propertiesInterface, 'GetAll', 's', [watcherName]);
			if (Array.isArray(all)) for (const entry of all as [string, Variant][]) proxy.cache.set(entry[0], entry[1]);
		} catch {}
		if (cancelled()) {
			proxy.unref();
			return null;
		}
		return proxy;
	}

	private signal(signal: BusSignal): void {
		if (signal.member === 'StatusNotifierItemRegistered' && typeof signal.args[0] === 'string')
			this.emit('status-notifier-item-registered', signal.args[0]);
		else if (signal.member === 'StatusNotifierItemUnregistered' && typeof signal.args[0] === 'string')
			this.emit('status-notifier-item-unregistered', signal.args[0]);
		else if (signal.member === 'StatusNotifierHostRegistered')
			this.emit('status-notifier-host-registered');
	}

	private propertiesChanged(signal: BusSignal): void {
		const [iface, changed, invalidated] = signal.args;
		if (iface !== watcherName) return;
		if (Array.isArray(changed)) for (const entry of changed as [string, Variant][]) this.cache.set(entry[0], entry[1]);
		if (Array.isArray(invalidated)) for (const name of invalidated) if (typeof name === 'string') this.cache.delete(name);
		this.emit('g-properties-changed', changed, invalidated);
	}

	// sn_watcher_get_registered_status_notifier_items: NULL when the
	// cache has no value of the expected type.
	getRegisteredStatusNotifierItems(): string[] | null {
		const value = this.cache.get('RegisteredStatusNotifierItems');
		if (!value || value.signature !== 'as' || !Array.isArray(value.value)) return null;
		return (value.value as unknown[]).filter((v): v is string => typeof v === 'string');
	}

	protected override finalize(): void {
		for (const stop of this.stops.splice(0)) stop();
		this.cache.clear();
	}
}
