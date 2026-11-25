// upstream xfce4-notifyd/xfce-notify-log.c, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// This step ports the ordered read and write-queue behavior behind a storage
// interface. SQLite schema migration and icon-file caching are not implemented.
// No native store is installed at runtime until persistent SQLite is available.

import type { LogEntry, NotificationLog } from './xfce-notify-daemon.ts';
import type { StoredLogEntry } from './xfce-notify-log-types.ts';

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
	// Return whether rows changed. Implementations must apply this operation
	// atomically, and reject rather than silently lose data.
	apply(operation: LogOperation): Promise<boolean>;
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
		now = () => BigInt(Date.now()) * 1000n,
		uuid = () => crypto.randomUUID(),
		timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
	) {
		this.storage = storage;
		this.emit = emit;
		this.reportError = reportError;
		this.now = now;
		this.uuid = uuid;
		this.timezone = timezone;
	}

	async get(id: string): Promise<StoredLogEntry | undefined> {
		return (await this.storage.readEntries()).find((entry) => entry.id === id);
	}

	private async readInternal(startAfterId: string | null, onlyUnread: boolean, count: number): Promise<StoredLogEntry[]> {
		if (count <= 0) return [];
		const entries = await this.storage.readEntries();
		const start = startAfterId ? entries.find((entry) => entry.id === startAfterId) : undefined;
		if (startAfterId && !start) return [];
		return entries.filter((entry) => (!onlyUnread || !entry.isRead) &&
			(!start || entry.timestamp < start.timestamp))
			.sort((a, b) => a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0)
			.slice(0, count);
	}

	read(startAfterId: string | null, count: number): Promise<StoredLogEntry[]> {
		return this.readInternal(startAfterId, false, count);
	}

	readUnread(startAfterId: string | null, count: number): Promise<StoredLogEntry[]> {
		return this.readInternal(startAfterId, true, count);
	}

	async hasUnreadMessages(): Promise<boolean> {
		return (await this.storage.readEntries()).some((entry) => !entry.isRead);
	}

	async countUnreadMessages(): Promise<number> {
		return (await this.storage.readEntries()).filter((entry) => !entry.isRead).length;
	}

	async getAppIdCounts(): Promise<[string, number][]> {
		const counts = new Map<string, number>();
		for (const entry of await this.storage.readEntries()) {
			counts.set(entry.appId, (counts.get(entry.appId) ?? 0) + 1);
		}
		return [...counts];
	}

	insert(entry: LogEntry): string {
		const id = this.uuid();
		this.queueWrite({ type: 'write', entry: {
			...structuredClone(entry), id, timestamp: this.now(), timezone: this.timezone(),
			appName: null, isRead: false,
		} });
		return id;
	}

	markRead(id: string): void {
		this.queueWrite({ type: 'mark-read', id });
	}

	markAllRead(): void {
		this.queueWrite({ type: 'mark-read', id: null });
	}

	delete(id: string): void {
		this.queueWrite({ type: 'delete', id });
	}

	clear(): void {
		this.queueWrite({ type: 'delete', id: null });
	}

	truncate(count: number): void {
		this.queueWrite({ type: 'truncate', count });
	}

	private async processWriteQueue(): Promise<void> {
		while (this.queue.length) {
			const operation = this.queue.shift()!;
			try {
				if (!await this.storage.apply(operation)) continue;
				switch (operation.type) {
					case 'write': this.emit({ member: 'RowAdded', id: operation.entry.id }); break;
					case 'mark-read': this.emit({ member: 'RowChanged', id: operation.id ?? '' }); break;
					case 'delete':
						if (operation.id === null) this.emit({ member: 'Cleared' });
						else this.emit({ member: 'RowDeleted', id: operation.id });
						break;
					case 'truncate': this.emit({ member: 'Truncated', count: operation.count }); break;
				}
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

	private queueWrite(operation: LogOperation): void {
		if (this.stopped) throw new Error('notification log closed');
		this.queue.push(operation);
		this.startDrain();
	}

	private startDrain(): void {
		if (!this.drain && this.queue.length > 0) {
			this.drain = Promise.resolve().then(() => this.processWriteQueue()).finally(() => {
				this.drain = null;
				this.startDrain();
			});
		}
	}

	async flush(): Promise<void> {
		while (this.drain) await this.drain;
	}

	async dispose(): Promise<void> {
		this.stopped = true;
		await this.flush();
	}
}
