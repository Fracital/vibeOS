// upstream xfce4-notifyd/xfce-notify-log.c, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// The ordered read and write queue uses the injected SQLite storage adapter.

import type { LogEntry, NotificationLog } from './xfce-notify-daemon.ts';
import type { StoredLogEntry } from './xfce-notify-log-types.ts';
import type { NotificationAction } from './xfce-notify-types.ts';
import { KeyFile, dateTimeFromIso8601, type GuestDateTime } from './xfce-notify-log-util.ts';

export type LogOperation =
	{ type: 'write'; entry: StoredLogEntry } |
	{ type: 'mark-read'; id: string | null } |
	{ type: 'delete'; id: string | null } |
	{ type: 'truncate'; count: number };

export type LogSignal =
	{ member: 'RowAdded' | 'RowChanged' | 'RowDeleted'; id: string } |
	{ member: 'Truncated'; count: number } |
	{ member: 'Cleared' };

export interface LogStorage {
	readEntries(): Promise<StoredLogEntry[]>;
	// Return whether sqlite3_changes() is nonzero after the operation, which
	// decides the signal. Implementations must apply this operation
	// atomically, and reject rather than silently lose data.
	apply(operation: LogOperation): Promise<boolean>;
	// SQL storage runs the upstream prepared statements for these; without
	// them the queue filters readEntries() the same way.
	get?(id: string): Promise<StoredLogEntry | undefined>;
	read?(startAfterId: string | null, onlyUnread: boolean, count: number): Promise<StoredLogEntry[]>;
	hasUnread?(): Promise<boolean>;
	countUnread?(): Promise<number>;
	appIdCounts?(): Promise<[string, number][]>;
	// GLib local time zone identifier for new rows (tz_identifier column).
	readonly timezone?: string;
	// The open connection once startup is done; absent before and for
	// storages that can only answer asynchronously.
	readonly connection?: LogConnection;
	// Writes back what is pending and releases the connection.
	close?(): Promise<void>;
}

// Upstream runs every statement synchronously on its one sqlite3 handle.
// apply and the reads' row snapshot happen at call time; the read promises
// only resolve time zone identifiers afterwards.
export interface LogConnection {
	apply(operation: LogOperation): boolean;
	// Puts applied changes into the guest file.
	persist(): Promise<void>;
	get(id: string): Promise<StoredLogEntry | undefined>;
	read(startAfterId: string | null, onlyUnread: boolean, count: number): Promise<StoredLogEntry[]>;
	hasUnread(): boolean;
	countUnread(): number;
	appIdCounts(): [string, number][];
}

// g_get_real_time has microsecond resolution; Date.now has milliseconds.
// List pages with "timestamp < start", so rows sharing a timestamp would be
// skipped by the settings dialog's "load more"; spread a burst within one
// millisecond instead of writing equal values.
export function realTimeClock(): () => bigint {
	let last = 0n;
	return () => {
		let now = BigInt(Date.now()) * 1000n;
		if (now <= last && last - now < 1000n) now = last + 1n;
		last = now;
		return now;
	};
}

export class XfceNotifyLog implements NotificationLog {
	private readonly storage: LogStorage;
	private readonly emit: (signal: LogSignal) => void;
	private readonly reportError: (error: unknown) => void;
	private readonly now: () => bigint;
	private readonly uuid: () => string;
	private readonly timezone: () => string;
	private queue: LogOperation[] = [];
	private drain: Promise<void> | null = null;
	private stopped = false;

	constructor(
		storage: LogStorage,
		emit: (signal: LogSignal) => void,
		reportError: (error: unknown) => void,
		now = realTimeClock(),
		uuid = () => crypto.randomUUID(),
		timezone = () => storage.timezone ?? 'UTC',
	) {
		this.storage = storage;
		this.emit = emit;
		this.reportError = reportError;
		this.now = now;
		this.uuid = uuid;
		this.timezone = timezone;
	}

	// Upstream read paths only g_warning on SQLite errors and return what
	// they have, so a client sees "not found" or an empty list, never a
	// D-Bus error other than the two the Log skeleton defines. In the wasm
	// daemon the idle write queue has always run before the next method
	// call arrives, so a read first applies everything queued before it.
	private async query<T>(fallback: T, sync: (conn: LogConnection) => T | Promise<T>, fn: () => Promise<T>): Promise<T> {
		try {
			const conn = this.storage.connection;
			if (conn && this.processPending()) return await sync(conn);
			await this.flush();
			return await fn();
		} catch (error) {
			this.reportError(error);
			return fallback;
		}
	}

	get(id: string): Promise<StoredLogEntry | undefined> {
		return this.query(undefined, (conn) => conn.get(id), async () => this.storage.get ? this.storage.get(id) :
			(await this.storage.readEntries()).find((entry) => entry.id === id));
	}

	private readInternal(startAfterId: string | null, onlyUnread: boolean, count: number): Promise<StoredLogEntry[]> {
		if (count <= 0) return Promise.resolve([]);
		return this.query([], (conn) => conn.read(startAfterId, onlyUnread, count), async () => {
			if (this.storage.read) return this.storage.read(startAfterId, onlyUnread, count);
			const entries = await this.storage.readEntries();
			const start = startAfterId ? entries.find((entry) => entry.id === startAfterId) : undefined;
			if (startAfterId && !start) return [];
			return entries.filter((entry) => (!onlyUnread || !entry.isRead) &&
				(!start || entry.timestamp < start.timestamp))
				.sort((a, b) => a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0)
				.slice(0, count);
		});
	}

	read(startAfterId: string | null, count: number): Promise<StoredLogEntry[]> {
		return this.readInternal(startAfterId, false, count);
	}

	readUnread(startAfterId: string | null, count: number): Promise<StoredLogEntry[]> {
		return this.readInternal(startAfterId, true, count);
	}

	hasUnreadMessages(): Promise<boolean> {
		return this.query(false, (conn) => conn.hasUnread(), async () => this.storage.hasUnread ? this.storage.hasUnread() :
			(await this.storage.readEntries()).some((entry) => !entry.isRead));
	}

	countUnreadMessages(): Promise<number> {
		return this.query(0, (conn) => conn.countUnread(), async () => this.storage.countUnread ? this.storage.countUnread() :
			(await this.storage.readEntries()).filter((entry) => !entry.isRead).length);
	}

	getAppIdCounts(): Promise<[string, number][]> {
		return this.query([], (conn) => conn.appIdCounts(), async () => {
			if (this.storage.appIdCounts) return this.storage.appIdCounts();
			const counts = new Map<string, number>();
			for (const entry of await this.storage.readEntries()) {
				counts.set(entry.appId, (counts.get(entry.appId) ?? 0) + 1);
			}
			return [...counts];
		});
	}

	insert(entry: LogEntry): string {
		const id = this.uuid();
		this.queueWrite({ type: 'write', entry: {
			...structuredClone(entry), id, timestamp: this.now(), timezone: this.timezone(),
			appName: null, isRead: false,
		} });
		return id;
	}

	// g_return_if_fail(id != NULL && id[0] != '\0') drops empty ids.
	markRead(id: string): void {
		if (id) this.queueWrite({ type: 'mark-read', id });
	}

	markAllRead(): void {
		this.queueWrite({ type: 'mark-read', id: null });
	}

	delete(id: string): void {
		if (id) this.queueWrite({ type: 'delete', id });
	}

	clear(): void {
		this.queueWrite({ type: 'delete', id: null });
	}

	truncate(count: number): void {
		this.queueWrite({ type: 'truncate', count });
	}

	private signalFor(operation: LogOperation): LogSignal | null {
		switch (operation.type) {
			case 'write': return { member: 'RowAdded', id: operation.entry.id };
			// mark-all-read leaves the string GValue uninitialized, so
			// g_signal_emitv fails its parameter type check and emits nothing;
			// the "" that log_row_changed would forward never reaches the bus.
			case 'mark-read': return operation.id === null ? null : { member: 'RowChanged', id: operation.id };
			case 'delete': return operation.id === null ? { member: 'Cleared' } : { member: 'RowDeleted', id: operation.id };
			case 'truncate': return { member: 'Truncated', count: operation.count };
		}
	}

	// The g_idle_add source of queue_write, run now against the open
	// connection: every queued item is applied and signalled in order.
	// Returns false when the storage has no synchronous connection.
	processPending(): boolean {
		const conn = this.storage.connection;
		if (!conn) return false;
		let changed = false;
		while (this.queue.length) {
			const operation = this.queue.shift()!;
			let applied: boolean;
			try {
				applied = conn.apply(operation);
			} catch (error) {
				this.reportError(error);
				continue;
			}
			changed ||= applied;
			const signal = applied ? this.signalFor(operation) : null;
			if (signal) this.emit(signal);
		}
		if (changed) conn.persist().catch(this.reportError);
		return true;
	}

	private async processWriteQueue(): Promise<void> {
		while (this.queue.length) {
			if (this.processPending()) return;
			const operation = this.queue.shift()!;
			try {
				if (!await this.storage.apply(operation)) continue;
				const signal = this.signalFor(operation);
				if (signal) this.emit(signal);
			} catch (error) {
				// SQLITE_BUSY/LOCKED are retryable; do not reorder the head write.
				if (error && typeof error === 'object' && 'code' in error &&
					(error.code === 'SQLITE_BUSY' || error.code === 'SQLITE_LOCKED')) {
					this.queue.unshift(operation);
					await new Promise<void>((resolve) => setTimeout(resolve, 100));
				} else this.reportError(error);
			}
		}
	}

	private holds = 0;

	// The idle source of queue_write only runs once the D-Bus handler that
	// queued the write has returned, so whatever that handler emits after its
	// reply (NotificationClosed for a suppressed Notify) reaches clients before
	// RowAdded. The bus holds the drain for the length of one handler.
	hold(): void {
		this.holds++;
	}

	release(): void {
		if (this.holds > 0) this.holds--;
		this.startDrain();
	}

	private queueWrite(operation: LogOperation): void {
		if (this.stopped) throw new Error('notification log closed');
		this.queue.push(operation);
		this.startDrain();
	}

	// queue_write uses g_idle_add, so the method reply (completed inside the
	// handler) always precedes the RowAdded/RowDeleted/... signal.
	private startDrain(): void {
		if (!this.drain && this.holds === 0 && this.queue.length > 0) {
			this.drain = new Promise<void>((resolve) => setTimeout(resolve, 0))
				.then(() => this.processWriteQueue()).finally(() => {
					this.drain = null;
					this.startDrain();
				});
		}
	}

	async flush(): Promise<void> {
		this.processPending();
		while (this.drain) await this.drain;
	}

	async dispose(): Promise<void> {
		this.stopped = true;
		await this.flush();
		await this.storage.close?.();
	}
}

// One group of the pre-0.9 keyfile log ($XDG_CACHE_HOME/xfce4/notifyd/log).
// Fields are null where g_key_file_get_string returns NULL; a null
// timestamp makes the upstream INSERT fail on tz_identifier NOT NULL.
export interface LegacyLogEntry {
	timestamp: GuestDateTime | null;
	appId: string | null;
	iconId: string | null;
	summary: string | null;
	body: string | null;
	actions: NotificationAction[];
	expireTimeout: number;
}

// migrate_old_keyfile and parse_keyfile_actions; null when the keyfile does
// not load. Migrated entries are always written as read.
export function legacyKeyfileEntries(bytes: Uint8Array, localTimeZone: string, resolveLocal?: (local: number) => number): LegacyLogEntry[] | null {
	const keyfile = KeyFile.load(bytes);
	if (!keyfile) return null;
	return keyfile.groups.map((group) => {
		const actions: NotificationAction[] = [];
		for (let i = 0; ; ++i) {
			const id = keyfile.getString(group, 'action-id-' + i);
			const label = keyfile.getString(group, 'action-label-' + i);
			if (id === null || label === null) break;
			actions.push({ id, label });
		}
		return {
			timestamp: dateTimeFromIso8601(group, localTimeZone, resolveLocal),
			appId: keyfile.getString(group, 'app_name'),
			iconId: keyfile.getString(group, 'app_icon'),
			summary: keyfile.getString(group, 'summary'),
			body: keyfile.getString(group, 'body'),
			actions,
			expireTimeout: keyfile.getInteger(group, 'expire-timeout'),
		};
	});
}
