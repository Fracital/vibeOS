// upstream xfce4-notifyd/xfce-notify-daemon.c bus callbacks and
// xfce-notify-fdo-dbus.xml / xfce-notify-dbus.xml, 9031cd94.
// Copyright (c) 2008-2023 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// generated skeletons replaced by the vgtk bus service backed by DBusClient.

import type { Bus, Unsubscribe, BusHandler, Variant } from '../../vgtk/platform/types.ts';
import { CloseReason } from './xfce-notify-common.ts';
import type { XfceNotifyDaemon, NotificationRequest } from './xfce-notify-daemon.ts';
import { exportLog, notifydName, notifydPath } from './xfce-notify-daemon-log.ts';
import type { XfceNotifyLog } from './xfce-notify-log.ts';

export type NotifydBus = Pick<Bus, 'exportObject' | 'emitSignal' | 'requestName' | 'releaseName'>;

const name = 'org.freedesktop.Notifications';
const path = '/org/freedesktop/Notifications';

function requestFromArgs(args: unknown[]): NotificationRequest {
	const [appName, replacesId, appIcon, summary, body, actions, rawHints, expireTimeout] = args;
	const hints = Array.isArray(rawHints) ? Object.fromEntries(rawHints) : rawHints;
	if (typeof appName !== 'string' || typeof replacesId !== 'number' ||
		typeof appIcon !== 'string' || typeof summary !== 'string' || typeof body !== 'string' ||
		!Array.isArray(actions) || !actions.every((action) => typeof action === 'string') ||
		typeof hints !== 'object' || hints === null || typeof expireTimeout !== 'number') {
		throw Object.assign(new Error('Invalid Notify arguments'), { dbusName: 'org.freedesktop.DBus.Error.InvalidArgs' });
	}
	return { appName, replacesId, appIcon, summary, body, actions, hints: hints as Record<string, unknown>, expireTimeout };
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
				const result = await daemon.notify(requestFromArgs(args));
				if (result.suppressed) afterReply(() => notificationClosed(bus, result.id, CloseReason.Unknown));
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
		for (const objectPath of [path, notifydPath]) {
			exports.push(bus.exportObject(objectPath, notifydName, { Quit: quit }, {
				methods: { Quit: { inSignature: '', outSignature: '' } },
				introspectionXml: '<interface name="org.xfce.Notifyd"><method name="Quit"/></interface>',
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

export function createNotifydBus(peer: NotifydPeer, readBody: (message: NotifydMessage) => unknown[], onNameLost: () => void): NotifydBus & { dispose(): void } {
	const objects = new Map<string, Map<string, Exported>>();
	const owned = new Set<string>();
	let disposed = false;
	const errorPrefix = 'org.freedesktop.DBus.Error.';

	async function dispatch(message: NotifydMessage): Promise<void> {
		const field = (number: number) => message.fields.get(number)?.value;
		if (disposed) return;
		if (message.type === 4 && field(2) === 'org.freedesktop.DBus' && field(3) === 'NameLost') {
			const [lost] = readBody(message);
			if (typeof lost === 'string' && owned.delete(lost)) onNameLost();
			return;
		}
		if (message.type !== 1) return;
		const object = objects.get(String(field(1)));
		const iface = field(2);
		const member = String(field(3));
		const signature = field(8) ?? '';
		const respond = (sig: string, values: unknown[], error?: string) => {
			if (!disposed && !(message.flags & 1)) peer.reply(message, sig, values, error);
		};
		const fail = (code: string, reason: string) => respond('s', [reason], errorPrefix + code);
		if (!object) { fail('UnknownObject', 'Unknown notifyd object'); return; }
		try {
			if (iface === 'org.freedesktop.DBus.Introspectable' && member === 'Introspect') {
				if (signature !== '') { fail('InvalidArgs', 'Invalid method signature'); return; }
				const standard = '<interface name="org.freedesktop.DBus.Introspectable"><method name="Introspect"><arg name="xml_data" type="s" direction="out"/></method></interface>' +
					'<interface name="org.freedesktop.DBus.Peer"><method name="Ping"/></interface>';
				respond('s', ['<node>' + [...object.values()].map(e => e.xml).join('') + standard + '</node>']);
				return;
			}
			if (iface === 'org.freedesktop.DBus.Peer' && member === 'Ping') {
				if (signature !== '') { fail('InvalidArgs', 'Invalid method signature'); return; }
				respond('', []);
				return;
			}
			const exported = typeof iface === 'string' ? object.get(iface) :
				[...object.values()].find(entry => Object.hasOwn(entry.methods, member));
			const method = exported && Object.hasOwn(exported.methods, member) ? exported.methods[member] : undefined;
			if (!method || !exported) { fail('UnknownMethod', 'Unknown method ' + member); return; }
			if (signature !== method.inSignature) { fail('InvalidArgs', 'Invalid method signature'); return; }
			const sender = field(7);
			const values = await exported.handlers[member](readBody(message), typeof sender === 'string' ? sender : undefined);
			respond(method.outSignature, values);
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
			// DBUS_NAME_FLAG_DO_NOT_QUEUE. Never wait behind the wasm daemon.
			const [result] = await peer.busCall('RequestName', 'su', [name, 4]);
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
