// upstream xfce4-notifyd/xfce-notify-daemon.c bus callbacks and
// xfce-notify-fdo-dbus.xml / xfce-notify-dbus.xml, 9031cd94.
// Copyright (c) 2008-2023 Brian Tarricone, 2009 Jerome Guelfucci,
// 2015 Ali Abdallah; GPL-2.0-only, see COPYING.
// generated skeletons replaced by the vgtk bus service backed by DBusClient.

import type { Bus, Unsubscribe } from '../../vgtk/platform/types.ts';
import { CloseReason } from './xfce-notify-common.ts';
import type { XfceNotifyDaemon, NotificationRequest } from './xfce-notify-daemon.ts';
import { exportLog, notifydName, notifydPath } from './xfce-notify-daemon-log.ts';
import type { XfceNotifyLog } from './xfce-notify-log.ts';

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

export function notificationClosed(bus: Bus, id: number, reason: CloseReason): void {
	bus.emitSignal(path, name, 'NotificationClosed', 'uu', [id, reason]);
}

export function actionInvoked(bus: Bus, id: number, action: string): void {
	bus.emitSignal(path, name, 'ActionInvoked', 'us', [id, action]);
}

export async function registerNotifyd(
	bus: Bus,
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
