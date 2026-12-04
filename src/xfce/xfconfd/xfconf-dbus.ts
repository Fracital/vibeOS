// xfconf 4.21.2, common/xfconf-dbus.xml.in and xfconfd/xfconf-daemon.c.
// GPL-2.0-only. The wire peer is wasm/xfce/dbus-wasm/dbus-js-client.mjs.
// The owner of that module supplies DBusClient.connect() and readBody().
import type { Variant } from '../../vgtk/platform/types';
import { XfconfError } from './xfconf-backend';
import { XfconfDaemon, objectPath, service } from './xfconf-daemon';

export interface DBusMessage {
	type: number;
	flags: number;
	serial: number;
	fields: Map<number, Variant>;
}

export interface DBusPeer {
	busCall(member: string, signature?: string, values?: unknown[]): Promise<unknown[]>;
	onMessage(listener: (message: DBusMessage) => void): () => void;
	// Newer js-dbus-bus peers notify once after pending calls are rejected.
	// Optional while old host and frozen test peers are still supported.
	onClose?(listener: (reason: Error) => void): () => void;
	onSignal?(listener: (signal: { interface?: string; member?: string; values?: unknown[] }) => void): () => void;
	readonly closed?: boolean;
	reply(message: DBusMessage, signature?: string, values?: unknown[], errorName?: string): void;
	signal(message: { path: string; interface: string; member: string; signature: string; values: unknown[] }): void;
}

export type ReadBody = (message: DBusMessage) => unknown[];
type Method = { input: string; output: string; invoke: (args: unknown[]) => Promise<unknown[]> };

function methods(daemon: XfconfDaemon): Record<string, Method> {
	return {
		SetProperty: { input: 'ssv', output: '', invoke: async ([channel, path, value]) => {
			await daemon.set(channel as string, path as string, value as Variant);
			return [];
		} },
		GetProperty: { input: 'ss', output: 'v', invoke: async ([channel, path]) =>
			[await daemon.getProperty(channel as string, path as string)] },
		GetAllProperties: { input: 'ss', output: 'a{sv}', invoke: async ([channel, base]) =>
			[await daemon.getAllOrdered(channel as string, base as string)] },
		PropertyExists: { input: 'ss', output: 'b', invoke: async ([channel, path]) =>
			[await daemon.propertyExists(channel as string, path as string)] },
		ResetProperty: { input: 'ssb', output: '', invoke: async ([channel, path, recursive]) => {
			await daemon.reset(channel as string, path as string, recursive as boolean);
			return [];
		} },
		ListChannels: { input: '', output: 'as', invoke: async () => [await daemon.listChannels()] },
		IsPropertyLocked: { input: 'ss', output: 'b', invoke: async ([channel, path]) =>
			[await daemon.isPropertyLocked(channel as string, path as string)] },
	};
}

// Match the generated GDBus skeleton, including its standard interfaces.
const properties = 'org.freedesktop.DBus.Properties';
const introspectable = 'org.freedesktop.DBus.Introspectable';
const peerInterface = 'org.freedesktop.DBus.Peer';
type Arg = [type: string, name: string, direction?: 'in' | 'out'];
const input = (type: string, name: string): Arg => [type, name, 'in'];
const output = (type: string, name: string): Arg => [type, name, 'out'];
const arg = (type: string, name: string): Arg => [type, name];
const channelPath = [input('s', 'channel'), input('s', 'property')];
function element(kind: 'method' | 'signal', name: string, args: Arg[]): string {
	if (!args.length) return '    <' + kind + ' name="' + name + '"/>\n';
	return '    <' + kind + ' name="' + name + '">\n' + args.map(([type, name, direction]) =>
		'      <arg type="' + type + '" name="' + name + '"' + (direction ? ' direction="' + direction + '"' : '') + '/>\n'
	).join('') + '    </' + kind + '>\n';
}
const method = (name: string, args: Arg[]) => element('method', name, args);
const signal = (name: string, args: Arg[]) => element('signal', name, args);
const ifaceXml = (name: string, body: string[]) => '  <interface name="' + name + '">\n' + body.join('') + '  </interface>\n';
const introspection = '<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"\n' +
	'                      "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">\n' +
	'<!-- GDBus 2.86.0 -->\n<node>\n' +
	ifaceXml(properties, [
		method('Get', [input('s', 'interface_name'), input('s', 'property_name'), output('v', 'value')]),
		method('GetAll', [input('s', 'interface_name'), output('a{sv}', 'properties')]),
		method('Set', [input('s', 'interface_name'), input('s', 'property_name'), input('v', 'value')]),
		signal('PropertiesChanged', [arg('s', 'interface_name'), arg('a{sv}', 'changed_properties'), arg('as', 'invalidated_properties')]),
	]) +
	ifaceXml(introspectable, [method('Introspect', [output('s', 'xml_data')])]) +
	ifaceXml(peerInterface, [method('Ping', []), method('GetMachineId', [output('s', 'machine_uuid')])]) +
	ifaceXml(service, [
		method('SetProperty', [...channelPath, input('v', 'value')]),
		method('GetProperty', [...channelPath, output('v', 'value')]),
		method('GetAllProperties', [input('s', 'channel'), input('s', 'property_base'), output('a{sv}', 'properties')]),
		method('PropertyExists', [...channelPath, output('b', 'exists')]),
		method('ResetProperty', [...channelPath, input('b', 'recursive')]),
		method('ListChannels', [output('as', 'channels')]),
		method('IsPropertyLocked', [...channelPath, output('b', 'locked')]),
		signal('PropertyChanged', [arg('s', 'channel'), arg('s', 'property'), arg('v', 'value')]),
		signal('PropertyRemoved', [arg('s', 'channel'), arg('s', 'property')]),
	]) + '</node>\n';

export interface XfconfdConnection {
	// True once org.xfce.Xfconf is owned, false when the request was queued
	// or refused. Reading it sends the request, like own ().
	readonly acquired: Promise<boolean>;
	own(): Promise<boolean>;
	// xfconf_dbus_name_lost: refused name, NameLost or a closed connection.
	onNameLost(listener: () => void): () => void;
	// Stops dispatch. The bus drops the name when the connection closes.
	close(): Promise<void>;
}

// xfconf_daemon_start exports the skeleton and watches "closed"; main ()
// then calls g_bus_own_name.
export function exportXfconfDaemon(peer: DBusPeer, readBody: ReadBody, daemon: XfconfDaemon, machineId?: () => Promise<string>, busName = service): XfconfdConnection {
	const handlers = methods(daemon);
	const dispatch = async (message: DBusMessage) => {
		if (message.type !== 1) return;
		const field = (id: number) => message.fields.get(id)?.value;

		const iface = field(2);
		const member = String(field(3));
		const respond = (signature: string, values: unknown[], error?: string) => {
			if (!(message.flags & 1)) peer.reply(message, signature, values, error);
		};
		try {
			const signature = field(8) ?? '';
			const invalid = 'org.freedesktop.DBus.Error.InvalidArgs';
			const unknown = 'org.freedesktop.DBus.Error.UnknownMethod';
			if (field(1) !== objectPath || iface === undefined) {
				respond('s', ['Object does not exist at path \u201c' + field(1) + '\u201d'], unknown);
				return;
			}
			if (iface === introspectable && member === 'Introspect' && signature === '') {
				respond('s', [introspection]);
				return;
			}
			if (iface === peerInterface && signature === '') {
				if (member === 'Ping') {
					respond('', []);
					return;
				}
				if (member === 'GetMachineId') {
					try {
						if (!machineId) throw new Error('Guest machine ID is unavailable');
						respond('s', [await machineId()]);
					} catch (error) {
						respond('s', [String(error instanceof Error ? error.message : error)], 'org.freedesktop.DBus.Error.Failed');
					}
					return;
				}
			}
			if (iface === properties && ((member === 'Get' && signature === 'ss') ||
				(member === 'GetAll' && signature === 's') || (member === 'Set' && signature === 'ssv'))) {
				const [interfaceName, name] = readBody(message);
				if (interfaceName !== service) respond('s', ['No such interface \u201c' + interfaceName + '\u201d'], invalid);
				else if (member === 'GetAll') respond('a{sv}', [[]]);
				else respond('s', ['No such property \u201c' + name + '\u201d'], invalid);
				return;
			}
			if (iface !== service) {
				respond('s', ['No such interface \u201c' + iface + '\u201d on object at path ' + objectPath], unknown);
				return;
			}
			const method = Object.hasOwn(handlers, member) ? handlers[member] : undefined;
			if (!method) {
				respond('s', ['No such method \u201c' + member + '\u201d'], 'org.freedesktop.DBus.Error.UnknownMethod');
				return;
			}
			if ((field(8) ?? '') !== method.input) {
				respond('s', ['Type of message, \u201c(' + (field(8) ?? '') + ')\u201d, does not match expected type \u201c(' + method.input + ')\u201d'], 'org.freedesktop.DBus.Error.InvalidArgs');
				return;
			}
			respond(method.output, await method.invoke(readBody(message)));
		} catch (error) {
			respond('s', [error instanceof Error ? error.message : String(error)],
				error instanceof XfconfError ? error.name : service + '.Error.InternalError');
		}
	};
	const disconnect = peer.onMessage(message => { void dispatch(message).catch(console.error); });
	const unsubscribe = daemon.subscribe((channel, path, value) => {
		peer.signal({ path: objectPath, interface: service, member: value ? 'PropertyChanged' : 'PropertyRemoved',
			signature: value ? 'ssv' : 'ss', values: value ? [channel, path, value] : [channel, path] });
	});
	let connectionClosed = peer.closed === true;
	let lost = false;
	const lostListeners = new Set<() => void>();
	// call_lost_handler runs the program's handler at most once.
	const nameLost = () => {
		if (lost) return;
		lost = true;
		for (const listener of [...lostListeners]) listener();
	};
	let offSignal: () => void = () => {};
	if (peer.onSignal) {
		offSignal = peer.onSignal(signal => {
			if (signal.interface === 'org.freedesktop.DBus' && signal.member === 'NameLost' && signal.values?.[0] === busName) nameLost();
		});
	}
	let offClose: () => void = () => {};
	const closed = () => {
		if (connectionClosed && lost) return;
		connectionClosed = true;
		unsubscribe();
		// The "closed" handler connected in xfconf_daemon_start runs before
		// GLib's name owner reports the loss of the name.
		void daemon.handleDisconnect().catch(console.error).finally(nameLost);
	};
	offClose = peer.onClose?.(closed) ?? (() => {});
	let closing: Promise<void> | undefined;
	const close = (): Promise<void> => {
		closing ??= (async () => {
			// Stop new wire calls; the process exit drops the bus name.
			disconnect();
			unsubscribe();
			offSignal();
			offClose();
		})();
		return closing;
	};
	// g_bus_own_name with G_BUS_NAME_OWNER_FLAGS_NONE: a queued or refused
	// request reports the name as lost. GLib sends the request from the main
	// loop, so a process that exits before g_main_loop_run never asks.
	let acquired: Promise<boolean> | undefined;
	const own = () => acquired ??= (async () => {
		if (connectionClosed) {
			closed();
			return false;
		}
		try {
			const [result] = await peer.busCall('RequestName', 'su', [busName, 0]);
			if (result === 1) return !lost;
		} catch { /* no reply is a lost name in GLib */ }
		nameLost();
		return false;
	})();
	return {
		get acquired() { return own(); },
		own,
		onNameLost(listener: () => void) {
			lostListeners.add(listener);
			if (lost) listener();
			return () => { lostListeners.delete(listener); };
		},
		close,
	};
}
