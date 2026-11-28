// upstream xfce4-notifyd/xfce-notify-daemon.c bus callbacks and
// xfce-notify-fdo-dbus.xml / xfce-notify-dbus.xml, 9031cd94.
// Copyright (c) 2008-2023 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// generated skeletons replaced by the vgtk bus service backed by DBusClient.

import type { Bus, Unsubscribe, BusHandler, Variant } from '../../vgtk/platform/types.ts';
import { CloseReason } from './xfce-notify-common.ts';
import type { XfceNotifyDaemon, NotificationHints, NotificationRequest } from './xfce-notify-daemon.ts';
import { exportLog, notifydName, notifydPath } from './xfce-notify-daemon-log.ts';
import type { XfceNotifyLog } from './xfce-notify-log.ts';

export type NotifydBus = Pick<Bus, 'exportObject' | 'emitSignal' | 'requestName' | 'releaseName'>;

const name = 'org.freedesktop.Notifications';
const path = '/org/freedesktop/Notifications';

function requestFromArgs(args: unknown[]): NotificationRequest {
	const [appName, replacesId, appIcon, summary, body, actions, hints, expireTimeout] = args;
	// keep the decoded dict entries as pairs: a repeated hint key is
	// processed once per occurrence upstream, in message order.
	const pairs = Array.isArray(hints) && hints.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string');
	if (typeof appName !== 'string' || typeof replacesId !== 'number' ||
		typeof appIcon !== 'string' || typeof summary !== 'string' || typeof body !== 'string' ||
		!Array.isArray(actions) || !actions.every((action) => typeof action === 'string') ||
		!(pairs || (typeof hints === 'object' && hints !== null && !Array.isArray(hints))) || typeof expireTimeout !== 'number') {
		throw Object.assign(new Error('Invalid Notify arguments'), { dbusName: 'org.freedesktop.DBus.Error.InvalidArgs' });
	}
	return { appName, replacesId, appIcon, summary, body, actions, hints: hints as NotificationHints, expireTimeout };
}

export function notificationClosed(bus: NotifydBus, id: number, reason: CloseReason): void {
	bus.emitSignal(path, name, 'NotificationClosed', 'uu', [id, reason]);
}

export function actionInvoked(bus: NotifydBus, id: number, action: string): void {
	bus.emitSignal(path, name, 'ActionInvoked', 'us', [id, action]);
}

export async function registerNotifyd(
	bus: NotifydBus,
	daemon: XfceNotifyDaemon,
	onQuit: () => void,
	log?: XfceNotifyLog,
): Promise<() => Promise<void>> {
	const exports: Unsubscribe[] = [];
	const names: string[] = [];
	let disposed = false;
	const deferred = new Set<ReturnType<typeof setTimeout>>();
	function afterReply(fn: () => void): void {
		const timer = setTimeout(() => {
			deferred.delete(timer);
			if (!disposed) fn();
		}, 0);
		deferred.add(timer);
	}
	async function dispose(): Promise<void> {
		if (disposed) return;
		disposed = true;
		for (const timer of deferred) clearTimeout(timer);
		deferred.clear();
		for (const unexport of exports.reverse()) unexport();
		// release both names even if the first release fails.
		const results = await Promise.allSettled(names.map((owned) => bus.releaseName(owned)));
		for (const result of results) if (result.status === 'rejected') throw result.reason;
	}
	try {
		exports.push(bus.exportObject(path, name, {
			GetCapabilities: () => [daemon.getCapabilities()],
			Notify: async (args) => {
				const request = requestFromArgs(args);
				log?.hold();
				let result: Awaited<ReturnType<XfceNotifyDaemon['notify']>>;
				try { result = await daemon.notify(request); }
				catch (error) { log?.release(); throw error; }
				// upstream emits this inside the handler, before the log's idle write
				afterReply(() => {
					try { if (result.suppressed) notificationClosed(bus, result.id, CloseReason.Unknown); }
					finally { log?.release(); }
				});
				return [result.id];
			},
			CloseNotification: async ([id]) => {
				await daemon.closeNotification(Number(id));
				return [];
			},
			GetServerInformation: () => daemon.getServerInformation(),
		}, {
			methods: {
				GetCapabilities: { inSignature: '', outSignature: 'as' },
				Notify: { inSignature: 'susssasa{sv}i', outSignature: 'u' },
				CloseNotification: { inSignature: 'u', outSignature: '' },
				GetServerInformation: { inSignature: '', outSignature: 'ssss' },
			},
			introspectionXml: `<interface name="org.freedesktop.Notifications">
<method name="GetCapabilities"><arg name="capabilities" type="as" direction="out"/></method>
<method name="Notify"><arg name="app_name" type="s" direction="in"/><arg name="replaces_id" type="u" direction="in"/><arg name="app_icon" type="s" direction="in"/><arg name="summary" type="s" direction="in"/><arg name="body" type="s" direction="in"/><arg name="actions" type="as" direction="in"/><arg name="hints" type="a{sv}" direction="in"/><arg name="expire_timeout" type="i" direction="in"/><arg name="id" type="u" direction="out"/></method>
<method name="CloseNotification"><arg name="id" type="u" direction="in"/></method>
<method name="GetServerInformation"><arg name="name" type="s" direction="out"/><arg name="vendor" type="s" direction="out"/><arg name="version" type="s" direction="out"/><arg name="spec_version" type="s" direction="out"/></method>
<signal name="NotificationClosed"><arg name="id" type="u"/><arg name="reason" type="u"/></signal>
<signal name="ActionInvoked"><arg name="id" type="u"/><arg name="action_key" type="s"/></signal>
</interface>`,
		}));
		const quit = () => {
			afterReply(onQuit);
			return [];
		};
		// xfce-notify-fdo-dbus.xml marks the copy at the old path deprecated.
		for (const [objectPath, method] of [
			[path, '<method name="Quit"><annotation name="org.freedesktop.DBus.Deprecated" value="true"/></method>'],
			[notifydPath, '<method name="Quit"/>'],
		]) {
			exports.push(bus.exportObject(objectPath, notifydName, { Quit: quit }, {
				methods: { Quit: { inSignature: '', outSignature: '' } },
				introspectionXml: '<interface name="org.xfce.Notifyd">' + method + '</interface>',
			}));
		}
		exports.push(exportLog(bus, log));
		for (const owned of [name, notifydName]) {
			await bus.requestName(owned);
			names.push(owned);
		}
		return dispose;
	} catch (error) {
		await dispose();
		throw error;
	}
}

// A dedicated DBusClient from the native port host. Only server-side export
// and name ownership are adapted here; transport, auth, routing and wire
// encoding/decoding are the existing bus owner's implementation.
export interface NotifydMessage {
	type: number;
	flags: number;
	serial: number;
	fields: Map<number, Variant>;
}
export interface NotifydPeer {
	busCall(member: string, signature?: string, values?: unknown[]): Promise<unknown[]>;
	onMessage(listener: (message: NotifydMessage) => void): Unsubscribe;
	reply(message: NotifydMessage, signature?: string, values?: unknown[], errorName?: string): void;
	signal(message: { path: string; interface: string; member: string; signature: string; values: unknown[] }): void;
	close(): void;
}

interface Exported {
	handlers: Record<string, BusHandler>;
	methods: Record<string, { inSignature: string; outSignature: string }>;
	xml: string;
}

const introspectableName = 'org.freedesktop.DBus.Introspectable';
const propertiesName = 'org.freedesktop.DBus.Properties';
const peerName = 'org.freedesktop.DBus.Peer';
// introspect_header and the standard interface blocks of GLib 2.86, the
// version linked into the wasm daemon.
const introspectHeader = '<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"\n' +
	'                      "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">\n' +
	'<!-- GDBus 2.86.0 -->\n<node>\n';
const introspectStandard = '  <interface name="org.freedesktop.DBus.Properties">\n' +
	'    <method name="Get">\n      <arg type="s" name="interface_name" direction="in"/>\n' +
	'      <arg type="s" name="property_name" direction="in"/>\n      <arg type="v" name="value" direction="out"/>\n    </method>\n' +
	'    <method name="GetAll">\n      <arg type="s" name="interface_name" direction="in"/>\n' +
	'      <arg type="a{sv}" name="properties" direction="out"/>\n    </method>\n' +
	'    <method name="Set">\n      <arg type="s" name="interface_name" direction="in"/>\n' +
	'      <arg type="s" name="property_name" direction="in"/>\n      <arg type="v" name="value" direction="in"/>\n    </method>\n' +
	'    <signal name="PropertiesChanged">\n      <arg type="s" name="interface_name"/>\n' +
	'      <arg type="a{sv}" name="changed_properties"/>\n      <arg type="as" name="invalidated_properties"/>\n    </signal>\n  </interface>\n' +
	'  <interface name="org.freedesktop.DBus.Introspectable">\n    <method name="Introspect">\n' +
	'      <arg type="s" name="xml_data" direction="out"/>\n    </method>\n  </interface>\n' +
	'  <interface name="org.freedesktop.DBus.Peer">\n    <method name="Ping"/>\n    <method name="GetMachineId">\n' +
	'      <arg type="s" name="machine_uuid" direction="out"/>\n    </method>\n  </interface>\n';

// _g_dbus_get_machine_id: the dbus copy first, then the systemd one; one
// newline-terminated, lowercase, nonzero 32-digit hex ID.
export async function readMachineId(readFile: (path: string) => Promise<Uint8Array>): Promise<string> {
	const paths = ['/var/lib/dbus/machine-id', '/etc/machine-id'];
	let text: string | undefined;
	let firstError: unknown;
	for (const file of paths) {
		try {
			text = new TextDecoder().decode(await readFile(file));
			break;
		} catch (error) { firstError ??= error; }
	}
	if (text === undefined) {
		throw new Error('Unable to load ' + paths.join(' or ') + ': ' + (firstError instanceof Error ? firstError.message : String(firstError)));
	}
	if (!/^(?!0{32}\n)[0-9a-f]{32}\n$/.test(text)) throw new Error('Invalid machine ID in ' + paths.join(' or '));
	return text.slice(0, 32);
}

export function createNotifydBus(
	peer: NotifydPeer,
	readBody: (message: NotifydMessage) => unknown[],
	onNameLost: () => void,
	machineId?: () => Promise<string>,
): NotifydBus & { dispose(): void } {
	const objects = new Map<string, Map<string, Exported>>();
	const owned = new Set<string>();
	let disposed = false;
	const errorPrefix = 'org.freedesktop.DBus.Error.';

	// g_dbus_connection_list_registered: the next path element of every
	// exported object below this one.
	function childNodes(parent: string): string {
		const prefix = parent === '/' ? '/' : parent + '/';
		const names = new Set<string>();
		for (const objectPath of objects.keys()) {
			if (objectPath.startsWith(prefix) && objectPath.length > prefix.length) names.add(objectPath.slice(prefix.length).split('/')[0]);
		}
		return [...names].map(child => '  <node name="' + child + '"/>\n').join('');
	}

	async function dispatch(message: NotifydMessage): Promise<void> {
		const field = (number: number) => message.fields.get(number)?.value;
		if (disposed) return;
		if (message.type === 4 && field(2) === 'org.freedesktop.DBus' && field(3) === 'NameLost') {
			const [lost] = readBody(message);
			if (typeof lost === 'string' && owned.delete(lost)) onNameLost();
			return;
		}
		if (message.type !== 1) return;
		const objectPath = String(field(1));
		const object = objects.get(objectPath);
		const iface = typeof field(2) === 'string' ? field(2) as string : undefined;
		const member = String(field(3));
		const signature = field(8) ?? '';
		const respond = (sig: string, values: unknown[], error?: string) => {
			if (!disposed && !(message.flags & 1)) peer.reply(message, sig, values, error);
		};
		const fail = (code: string, reason: string) => respond('s', [reason], errorPrefix + code);
		const quote = (text: unknown) => '\u201c' + String(text) + '\u201d';
		// distribute_method_call and obj_message_func in GLib 2.86
		// gdbusconnection.c: the exported interface first, then the standard
		// interfaces of an exported object, then the generic handlers that
		// answer on every path.
		try {
			let objectFound = false;
			if (object) {
				const exported = iface === undefined ? undefined : object.get(iface);
				if (exported) {
					const method = Object.hasOwn(exported.methods, member) ? exported.methods[member] : undefined;
					if (!method) { fail('UnknownMethod', 'No such method ' + quote(member)); return; }
					if (signature !== method.inSignature) {
						fail('InvalidArgs', 'Type of message, ' + quote('(' + signature + ')') + ', does not match expected type ' + quote('(' + method.inSignature + ')'));
						return;
					}
					const sender = field(7);
					const values = await exported.handlers[member](readBody(message), typeof sender === 'string' ? sender : undefined);
					respond(method.outSignature, values);
					return;
				}
				objectFound = iface !== undefined;
				if (iface === introspectableName && member === 'Introspect' && signature === '') {
					respond('s', [introspectHeader + introspectStandard + [...object.values()].map(e => e.xml + '\n').join('') + childNodes(objectPath) + '</node>\n']);
					return;
				}
				if (iface === propertiesName && (member === 'Get' && signature === 'ss' || member === 'Set' && signature === 'ssv' || member === 'GetAll' && signature === 's')) {
					// none of the exported notifyd interfaces has properties.
					const [interfaceName, property] = readBody(message);
					if (!object.has(String(interfaceName))) fail('InvalidArgs', 'No such interface ' + quote(interfaceName));
					else if (member === 'GetAll') respond('a{sv}', [[]]);
					else fail('InvalidArgs', 'No such property ' + quote(property));
					return;
				}
			}
			if (iface === introspectableName && member === 'Introspect' && signature === '') {
				respond('s', [introspectHeader + childNodes(objectPath) + '</node>\n']);
				return;
			}
			if (iface === peerName && member === 'Ping' && signature === '') {
				respond('', []);
				return;
			}
			if (iface === peerName && member === 'GetMachineId' && signature === '') {
				if (!machineId) { fail('Failed', 'Unable to load the machine ID'); return; }
				respond('s', [await machineId()]);
				return;
			}
			if (objectFound) fail('UnknownMethod', 'No such interface ' + quote(iface) + ' on object at path ' + objectPath);
			else fail('UnknownMethod', 'Object does not exist at path ' + quote(objectPath));
		} catch (error) {
			const remoteName = error && typeof error === 'object' && 'dbusName' in error && typeof error.dbusName === 'string'
				? error.dbusName : errorPrefix + 'Failed';
			respond('s', [error instanceof Error ? error.message : String(error)], remoteName);
		}
	}

	const unsubscribe = peer.onMessage(message => {
		void dispatch(message).catch(error => console.error('notifyd D-Bus:', error));
	});
	return {
		exportObject(path, iface, handlers, options) {
			if (!options || !options.introspectionXml) throw new Error('notifyd requires typed D-Bus exports');
			let interfaces = objects.get(path);
			if (!interfaces) {
				interfaces = new Map();
				objects.set(path, interfaces);
			}
			if (interfaces.has(iface)) throw new Error('Duplicate notifyd D-Bus interface: ' + iface);
			interfaces.set(iface, { handlers, methods: options.methods, xml: options.introspectionXml });
			return () => {
				interfaces.delete(iface);
				if (!interfaces.size) objects.delete(path);
			};
		},
		emitSignal(path, iface, member, signature, values) {
			if (!disposed) peer.signal({ path, interface: iface, member, signature, values });
		},
		async requestName(name) {
			// G_BUS_NAME_OWNER_FLAGS_REPLACE (REPLACE_EXISTING) as upstream,
			// which takes the name from an owner that allows replacement. Upstream
			// exits on IN_QUEUE; DO_NOT_QUEUE gives that answer without a queue
			// entry, so the native daemon never waits behind the wasm one.
			const [result] = await peer.busCall('RequestName', 'su', [name, 2 | 4]);
			if (result !== 1 && result !== 4) throw new Error('Native notifyd could not own ' + name);
			owned.add(name);
		},
		async releaseName(name) {
			owned.delete(name);
			await peer.busCall('ReleaseName', 's', [name]);
		},
		dispose() {
			disposed = true;
			unsubscribe();
			objects.clear();
			owned.clear();
		},
	};
}
