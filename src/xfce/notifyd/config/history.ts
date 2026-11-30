// xfce4-notifyd-config/xfce-notify-log-viewer.c and
// common/xfce-notify-log-util.c, upstream 9031cd94; GPL-2.0-only.
import type { Bus, BusSignal, Unsubscribe } from '../../../vgtk/platform/types.ts';
import { notifydName, notifydPath } from '../xfce-notify-daemon-log.ts';

const logInterface = 'org.xfce.Notifyd.Log';
const displayLimit = 100;
// main.c: g_dbus_proxy_set_default_timeout(G_DBUS_PROXY(panel->log), 1500).
const logCallTimeoutMs = 1500;
export interface HistoryEntry {
	id: string; timestamp: bigint; timezone: string; appId: string;
	appName: string; iconId: string; summary: string; body: string;
	actions: [string, string][]; expireTimeout: number; isRead: boolean;
}

export function decodeEntry(value: unknown): HistoryEntry {
	if (!Array.isArray(value) || value.length !== 11 || typeof value[0] !== 'string' ||
		(typeof value[1] !== 'bigint' && !Number.isSafeInteger(value[1])) ||
		!value.slice(2, 8).every(item => typeof item === 'string') ||
		!Array.isArray(value[8]) || !value[8].every(a => Array.isArray(a) && a.length === 2 && a.every(v => typeof v === 'string')) ||
		typeof value[9] !== 'number' || typeof value[10] !== 'boolean') throw Error('Invalid log entry variant');
	return {
		id: value[0], timestamp: BigInt(value[1]), timezone: value[2], appId: value[3],
		appName: value[4], iconId: value[5], summary: value[6], body: value[7],
		actions: value[8], expireTimeout: value[9], isRead: value[10],
	};
}

export class NotifyLogClient {
	private readonly bus: Bus;
	constructor(bus: Bus) { this.bus = bus; }
	private async call(method: string, signature = '', args: unknown[] = []): Promise<unknown[]> {
		// Bus.call has no cancellation API. Bound the proxy's wait locally;
		// a late reply must not update the viewer after a timeout.
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				this.bus.call(notifydName, notifydPath, logInterface, method, signature, args),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(Error('Timeout was reached')), logCallTimeoutMs);
				}),
			]);
		} finally { clearTimeout(timer); }
	}
	async list(after = '', count = displayLimit): Promise<HistoryEntry[]> {
		const [rows] = await this.call('List', 'sub', [after, count, false]);
		if (!Array.isArray(rows)) throw Error('Invalid notification log List response');
		return rows.map(decodeEntry);
	}
	async get(id: string): Promise<HistoryEntry> { return decodeEntry((await this.call('Get', 's', [id]))[0]); }
	async hasUnread(): Promise<boolean> { return (await this.call('HasUnread'))[0] === true; }
	async counts(): Promise<Map<string, number>> {
		const [dict] = await this.call('GetAppIdCounts');
		const pairs = dict instanceof Map ? [...dict] : Array.isArray(dict) ? dict :
			dict && typeof dict === 'object' ? Object.entries(dict) : [];
		return new Map(pairs.filter(item => Array.isArray(item) && typeof item[0] === 'string' && Number.isInteger(item[1])));
	}
	async markRead(ids: string[]): Promise<void> { await this.call('MarkRead', 'as', [ids]); }
	async markAllRead(): Promise<void> { await this.call('MarkAllRead'); }
	async delete(ids: string[]): Promise<void> { await this.call('Delete', 'as', [ids]); }
	async clear(): Promise<void> { await this.call('Clear'); }
	subscribe(callback: (signal: BusSignal) => void): Unsubscribe {
		return this.bus.subscribe({ sender: notifydName, path: notifydPath, interfaceName: logInterface }, callback);
	}
}

// The toolbar sensitivity follows xfce-notify-log-viewer.c exactly:
// canClear goes on when a List page or RowAdded brings entries, off at
// populate and Cleared, and to n_kept > 0 on Truncated; RowDeleted leaves
// it alone. loading is only the edge-reached "Loading more" row; populate
// shows no such row.
export class LogViewerModel {
	entries: HistoryEntry[] = [];
	hasUnread = false;
	canClear = false;
	loading = false;
	exhausted = false;
	// Upstream changes last_entry_id only when appending a List page or
	// repopulating. Live row signals do not move this cursor.
	private lastEntryId = '';
	private morePending = false;
	private queue: Promise<unknown> = Promise.resolve();
	private disposed = false;
	private unsubscribe: Unsubscribe;
	private readonly client: NotifyLogClient;
	private readonly changed: () => void;
	private readonly error: (error: unknown) => void;
	constructor(client: NotifyLogClient, changed: () => void, error: (error: unknown) => void) {
		this.client = client; this.changed = changed; this.error = error;
		this.unsubscribe = client.subscribe(signal => {
			void this.serial(() => this.onSignal(signal)).catch(error);
		});
	}
	private serial(fn: () => Promise<void>): Promise<void> {
		const next = this.queue.then(async () => { if (!this.disposed) await fn(); });
		this.queue = next.catch(() => undefined);
		return next;
	}
	private update() { if (!this.disposed) this.changed(); }
	// xfce_notify_log_viewer_populate: List and HasUnread are separate
	// calls; a failure of one only logs a warning and leaves the other.
	refresh(): Promise<void> {
		return this.serial(async () => {
			this.entries = []; this.lastEntryId = ''; this.exhausted = false; this.canClear = false; this.hasUnread = false;
			this.update();
			const [entries, unread] = await Promise.allSettled([this.client.list(), this.client.hasUnread()]);
			if (entries.status === 'fulfilled') {
				this.entries = entries.value; this.lastEntryId = entries.value.at(-1)?.id ?? ''; this.exhausted = entries.value.length < displayLimit;
				if (entries.value.length) this.canClear = true;
			} else this.error(entries.reason);
			if (unread.status === 'fulfilled') this.hasUnread = unread.value;
			else this.error(unread.reason);
			this.update();
		});
	}
	more(): Promise<void> {
		// The native edge-reached callback may request again even after a
		// short/empty page. Collapse concurrent intents while the row loads.
		if (this.morePending || this.disposed) return Promise.resolve();
		this.morePending = true;
		return this.serial(async () => {
			this.loading = true; this.update();
			try {
				const rows = await this.client.list(this.lastEntryId);
				const seen = new Set(this.entries.map(entry => entry.id));
				this.entries.push(...rows.filter(entry => !seen.has(entry.id)));
				this.exhausted = rows.length < displayLimit;
				if (rows.length) { this.canClear = true; this.lastEntryId = rows.at(-1)!.id; }
			} finally { this.loading = false; this.update(); }
		}).finally(() => { this.morePending = false; });
	}
	private async onSignal(signal: BusSignal): Promise<void> {
		const id = String(signal.args[0] ?? '');
		switch (signal.member) {
			case 'RowAdded': {
				// added_row_fetched: insert at the top; no HasUnread call, an
				// unread entry only switches Mark All Read on.
				const entry = await this.client.get(id);
				this.entries = [entry, ...this.entries.filter(row => row.id !== id)];
				if (!entry.isRead) this.hasUnread = true;
				this.canClear = true;
				this.update();
				return;
			}
			case 'RowChanged': {
				// One Get per changed row; a failed Get only skips that row.
				const targets = this.entries.filter(row => !id || row.id === id).slice(0, id ? 1 : undefined);
				const fetched = await Promise.allSettled(targets.map(row => this.client.get(row.id)));
				const byId = new Map<string, HistoryEntry>();
				fetched.forEach((result, i) => {
					if (result.status === 'fulfilled') byId.set(targets[i].id, result.value);
					else this.error(result.reason);
				});
				this.entries = this.entries.map(row => byId.get(row.id) ?? row);
				break;
			}
			case 'RowDeleted': this.entries = this.entries.filter(row => row.id !== id); break;
			case 'Truncated': {
				// xfce_notify_log_viewer_log_truncated removes rows with index
				// n > n_kept_entries, so one row more than kept stays listed.
				const kept = Math.max(0, Number(signal.args[0]) || 0);
				this.entries = this.entries.slice(0, kept + 1);
				this.canClear = kept > 0;
				break;
			}
			case 'Cleared': this.entries = []; this.hasUnread = false; this.canClear = false; this.exhausted = true; this.update(); return;
			default: return;
		}
		this.hasUnread = await this.client.hasUnread();
		this.update();
	}
	async dispose(): Promise<void> { this.disposed = true; this.unsubscribe(); await this.queue; }
}

// The C implementation overrides GtkListBox multiple selection with
// normal single-click, control-toggle, shift-range and context selection.
export class LogSelection {
	readonly selected = new Set<string>();
	private last?: string;
	click(ids: readonly string[], id: string, control: boolean, shift: boolean, secondary = false): void {
		if (!ids.includes(id)) return;
		if (secondary) {
			if (!control && !shift && !this.selected.has(id)) {
				this.selected.clear(); this.selected.add(id); this.last = id;
			}
			return;
		}
		if (!this.selected.size) this.selected.add(id);
		else if (shift) {
			const start = this.last ? ids.indexOf(this.last) : -1, end = ids.indexOf(id);
			if (start === -1) this.selected.add(id);
			else {
				this.selected.clear();
				for (let i = Math.min(start, end); i <= Math.max(start, end); i++) this.selected.add(ids[i]);
			}
		} else if (control) {
			if (!this.selected.delete(id)) this.selected.add(id);
		} else { this.selected.clear(); this.selected.add(id); }
		this.last = id;
	}
	prune(ids: readonly string[]): void {
		for (const id of this.selected) if (!ids.includes(id)) this.selected.delete(id);
		if (this.last && !ids.includes(this.last)) this.last = undefined;
	}
	clear(): void { this.selected.clear(); this.last = undefined; }
}

// notify_log_format_tooltip, including its inverted third branch: with no
// timestamp, a NULL body prints "(null)" and a body is dropped. The app
// name goes into the markup unescaped, as upstream does.
export function logTooltipMarkup(appName: string, timestamp: string | null, body: string | null): string {
	if (timestamp !== null && body !== null) return '<b>' + appName + '</b> - ' + timestamp + '\n' + body;
	if (timestamp !== null) return '<b>' + appName + '</b> - ' + timestamp;
	if (body === null) return '<b>' + appName + '</b>\n(null)';
	return '<b>' + appName + '</b>';
}

// g_date_time_to_unix rounds towards negative infinity.
export function unixSeconds(timestamp: bigint): bigint {
	return timestamp / 1000000n - (timestamp % 1000000n < 0n ? 1n : 0n);
}

export function relativeTimestamp(timestamp: bigint, now: bigint): string | undefined {
	// The upstream MAX(0, now_s - timestamp_s) is assigned to gint.
	const seconds = unixSeconds(now) - unixSeconds(timestamp);
	const diff = Number(BigInt.asIntN(32, seconds > 0n ? seconds : 0n));
	if (!diff) return 'Now';
	for (const [unit, seconds, limit] of [['second', 1, 60], ['minute', 60, 3600],
		['hour', 3600, 86400], ['day', 86400, 604800]] as const) {
		if (diff < limit) {
			const count = Math.floor(diff / seconds);
			return count + ' ' + unit + (count === 1 ? '' : 's') + ' ago';
		}
	}
	return undefined; // upstream uses ISO8601 for older entries.
}
