// upstream xfce4-notifyd/xfce-notify-daemon-log.c, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// generated GDBus skeleton replaced by the vgtk typed bus export.

import type { BusHandler, Unsubscribe } from '../../vgtk/platform/types.ts';
import type { NotifydBus } from './notifyd-bus.ts';
import type { XfceNotifyLog, LogSignal } from './xfce-notify-log.ts';
import type { StoredLogEntry } from './xfce-notify-log-types.ts';

export const notifydPath = '/org/xfce/Notifyd';
export const notifydName = 'org.xfce.Notifyd';
const logInterface = 'org.xfce.Notifyd.Log';
const entrySignature = '(sxssssssa(ss)ib)';

function variantBuildLogEntry(entry: StoredLogEntry): unknown[] {
	return [
		entry.id, entry.timestamp, entry.timezone, entry.appId, entry.appName ?? '',
		entry.iconId ?? '', entry.summary, entry.body,
		entry.actions.actions.map((action) => [action.id, action.label]),
		entry.expireTimeout, entry.isRead,
	];
}

function error(name: string, message: string): Error {
	return Object.assign(new Error(message), { name, dbusName: name });
}

const unavailable = () => error('org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code0', 'Log is unavailable');
const notFound = () => error('org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code1', 'Log entry not found');

export function emitLogSignal(bus: NotifydBus, signal: LogSignal): void {
	if (signal.member === 'Truncated') bus.emitSignal(notifydPath, logInterface, signal.member, 'u', [signal.count]);
	else if (signal.member === 'Cleared') bus.emitSignal(notifydPath, logInterface, signal.member, '', []);
	else bus.emitSignal(notifydPath, logInterface, signal.member, 's', [signal.id]);
}

export function exportLog(bus: NotifydBus, log?: XfceNotifyLog): Unsubscribe {
	const handlers: Record<string, BusHandler> = {
		Get: async ([id]) => {
			if (!log) throw unavailable();
			const entry = await log.get(String(id));
			if (!entry) throw notFound();
			return [variantBuildLogEntry(entry)];
		},
		List: async ([startAfterId, count, onlyUnread]) => {
			if (!log) throw unavailable();
			const start = typeof startAfterId === 'string' && startAfterId !== '' ? startAfterId : null;
			const entries = await (onlyUnread ? log.readUnread(start, Number(count)) : log.read(start, Number(count)));
			return [entries.map(variantBuildLogEntry)];
		},
		HasUnread: async () => {
			if (!log) throw unavailable();
			return [await log.hasUnreadMessages()];
		},
		GetAppIdCounts: async () => {
			if (!log) throw unavailable();
			return [await log.getAppIdCounts()];
		},
		MarkRead: ([ids]) => {
			if (!log) throw unavailable();
			for (const id of ids as string[]) log.markRead(id);
			return [];
		},
		MarkAllRead: () => {
			if (!log) throw unavailable();
			log.markAllRead();
			return [];
		},
		Delete: ([ids]) => {
			if (!log) throw unavailable();
			for (const id of ids as string[]) log.delete(id);
			return [];
		},
		Truncate: ([count]) => {
			if (!log) throw unavailable();
			log.truncate(Number(count));
			return [];
		},
		Clear: () => {
			if (!log) throw unavailable();
			log.clear();
			return [];
		},
	};
	return bus.exportObject(notifydPath, logInterface, handlers, {
		methods: {
			Get: { inSignature: 's', outSignature: entrySignature },
			List: { inSignature: 'sub', outSignature: 'a' + entrySignature },
			HasUnread: { inSignature: '', outSignature: 'b' },
			GetAppIdCounts: { inSignature: '', outSignature: 'a{su}' },
			MarkRead: { inSignature: 'as', outSignature: '' },
			MarkAllRead: { inSignature: '', outSignature: '' },
			Delete: { inSignature: 'as', outSignature: '' },
			Truncate: { inSignature: 'u', outSignature: '' },
			Clear: { inSignature: '', outSignature: '' },
		},
		introspectionXml: `<interface name="org.xfce.Notifyd.Log">
<method name="Get"><arg name="id" type="s" direction="in"/><arg name="entry" type="(sxssssssa(ss)ib)" direction="out"/></method>
<method name="List"><arg name="start_after_id" type="s" direction="in"/><arg name="count" type="u" direction="in"/><arg name="only_unread" type="b" direction="in"/><arg name="entries" type="a(sxssssssa(ss)ib)" direction="out"/></method>
<method name="HasUnread"><arg name="has_unread" type="b" direction="out"/></method>
<method name="GetAppIdCounts"><arg name="app_id_counts" type="a{su}" direction="out"/></method>
<method name="MarkRead"><arg name="ids" type="as" direction="in"/></method>
<method name="MarkAllRead"/><method name="Delete"><arg name="ids" type="as" direction="in"/></method>
<method name="Truncate"><arg name="entries_to_keep" type="u" direction="in"/></method><method name="Clear"/>
<signal name="RowAdded"><arg name="id" type="s"/></signal><signal name="RowChanged"><arg name="id" type="s"/></signal>
<signal name="RowDeleted"><arg name="id" type="s"/></signal><signal name="Truncated"><arg name="n_entries_kept" type="u"/></signal><signal name="Cleared"/>
</interface>`,
	});
}
