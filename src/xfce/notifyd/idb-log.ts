// Pure-JS + IndexedDB notification log storage for xfce4-notifyd.
// Implements the same LogStorage / LogConnection contract as SqliteLogStorage
// without fetching or compiling notifyd-sqlite.wasm at boot.

import type { FileSystem } from '../../vgtk/platform/types.ts';
import type { LogConnection, LogOperation, LogStorage } from './xfce-notify-log.ts';
import type { StoredLogEntry } from './xfce-notify-log-types.ts';
import { loadGuestZone, loadZoneIdentifier } from './config/guest-zone.ts';
import { timestampInRange } from './xfce-notify-log-util.ts';

interface StoredRow {
	entry: StoredLogEntry;
	storedTimezone: string | null;
}

interface PersistedRecord {
	id: string;
	timestamp: string;
	tzIdentifier: string | null;
	appId: string;
	appName: string | null;
	iconId: string | null;
	summary: string;
	body: string;
	actions: StoredLogEntry['actions'];
	expireTimeout: number;
	isRead: boolean;
}

const DB_NAME = 'vibeos-notifyd-log';
const DB_VERSION = 1;
const STORE_NAME = 'notifications';

function openIdb(): Promise<IDBDatabase | null> {
	const factory = typeof indexedDB !== 'undefined' ? indexedDB : undefined;
	if (!factory) return Promise.resolve(null);
	return new Promise((resolve) => {
		try {
			const request = factory.open(DB_NAME, DB_VERSION);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					db.createObjectStore(STORE_NAME, { keyPath: 'id' });
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => resolve(null);
			request.onblocked = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

function readAllRecords(db: IDBDatabase): Promise<PersistedRecord[]> {
	return new Promise((resolve) => {
		try {
			const tx = db.transaction(STORE_NAME, 'readonly');
			const req = tx.objectStore(STORE_NAME).getAll();
			req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as PersistedRecord[]) : []);
			req.onerror = () => resolve([]);
		} catch {
			resolve([]);
		}
	});
}

function writeAllRecords(db: IDBDatabase, records: PersistedRecord[]): Promise<void> {
	return new Promise((resolve, reject) => {
		try {
			const tx = db.transaction(STORE_NAME, 'readwrite');
			const store = tx.objectStore(STORE_NAME);
			store.clear();
			for (const record of records) store.put(record);
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error ?? Error('IndexedDB write failed'));
			tx.onabort = () => reject(tx.error ?? Error('IndexedDB write aborted'));
		} catch (error) {
			reject(error);
		}
	});
}

function cloneEntry(entry: StoredLogEntry): StoredLogEntry {
	return {
		...entry,
		actions: {
			idsAreIconNames: entry.actions.idsAreIconNames,
			actions: entry.actions.actions.map((a) => ({ id: a.id, label: a.label })),
		},
	};
}

function compareDesc(a: StoredRow, b: StoredRow): number {
	return a.entry.timestamp < b.entry.timestamp ? 1 : a.entry.timestamp > b.entry.timestamp ? -1 : 0;
}

export class IdbLogStorage implements LogStorage {
	private readonly fs: FileSystem;
	private readonly env: Readonly<Record<string, string>>;
	private readonly rows = new Map<string, StoredRow>();
	private idb: IDBDatabase | null = null;
	private opening: Promise<LogConnection> | null = null;
	private conn: LogConnection | undefined;
	private lastChanges = 0;
	private dirty = false;
	private writing: Promise<void> | null = null;
	private closed = false;
	private localTimeZone: string;
	private readonly loadable = new Map<string, Promise<boolean>>();

	constructor(fs: FileSystem, env: Readonly<Record<string, string>>) {
		this.fs = fs;
		this.env = env;
		this.localTimeZone = env.TZ || 'UTC';
	}

	get timezone(): string {
		return this.localTimeZone;
	}

	get connection(): LogConnection | undefined {
		return this.conn;
	}

	private open(): Promise<LogConnection> {
		if (this.conn) return Promise.resolve(this.conn);
		if (!this.opening) {
			this.opening = this.initialize().then((conn) => {
				this.conn = conn;
				return conn;
			}, (error) => {
				this.opening = null;
				throw error;
			});
		}
		return this.opening;
	}

	private async initialize(): Promise<LogConnection> {
		const [{ timezone }, db] = await Promise.all([
			loadGuestZone(this.fs, this.env).catch(() => ({ timezone: this.localTimeZone, zone: null })),
			openIdb(),
		]);
		this.localTimeZone = timezone;
		this.idb = db;
		if (db) {
			const records = await readAllRecords(db);
			for (const rec of records) {
				if (typeof rec.id !== 'string' || typeof rec.timestamp !== 'string') continue;
				let ts: bigint;
				try { ts = BigInt(rec.timestamp); } catch { continue; }
				if (!timestampInRange(ts)) continue;
				this.rows.set(rec.id, {
					entry: {
						id: rec.id,
						timestamp: ts,
						timezone: '',
						appId: String(rec.appId ?? ''),
						appName: rec.appName ?? null,
						iconId: rec.iconId ?? null,
						summary: String(rec.summary ?? ''),
						body: String(rec.body ?? ''),
						actions: {
							idsAreIconNames: Boolean(rec.actions?.idsAreIconNames),
							actions: Array.isArray(rec.actions?.actions)
								? rec.actions.actions.map((a) => ({ id: String(a.id ?? ''), label: String(a.label ?? '') }))
								: [],
						},
						expireTimeout: Number.isFinite(rec.expireTimeout) ? (rec.expireTimeout | 0) : 0,
						isRead: Boolean(rec.isRead),
					},
					storedTimezone: typeof rec.tzIdentifier === 'string' ? rec.tzIdentifier : null,
				});
			}
		}
		return {
			apply: (operation) => this.applyNow(operation),
			persist: () => this.persist(),
			get: (id) => {
				const row = this.rows.get(id);
				return row ? this.resolve([row]).then((list) => list[0]) : Promise.resolve(undefined);
			},
			read: (startAfterId, onlyUnread, count) => this.resolve(this.readRows(startAfterId, onlyUnread, count)),
			hasUnread: () => {
				for (const row of this.rows.values()) if (!row.entry.isRead) return true;
				return false;
			},
			countUnread: () => {
				let n = 0;
				for (const row of this.rows.values()) if (!row.entry.isRead) n++;
				return n;
			},
			appIdCounts: () => {
				const counts = new Map<string, number>();
				for (const row of this.rows.values()) {
					const appId = row.entry.appId;
					counts.set(appId, (counts.get(appId) ?? 0) + 1);
				}
				return [...counts];
			},
		};
	}

	private readRows(startAfterId: string | null, onlyUnread: boolean, count: number): StoredRow[] {
		if (count <= 0) return [];
		let cutoff: bigint | undefined;
		if (startAfterId !== null) {
			const start = this.rows.get(startAfterId);
			if (!start) return [];
			cutoff = start.entry.timestamp;
		}
		const filtered: StoredRow[] = [];
		for (const row of this.rows.values()) {
			if (onlyUnread && row.entry.isRead) continue;
			if (cutoff !== undefined && row.entry.timestamp >= cutoff) continue;
			filtered.push(row);
		}
		filtered.sort(compareDesc);
		const limit = count >>> 0;
		return limit >= 0x80000000 ? filtered : filtered.slice(0, limit);
	}

	private async resolve(rows: StoredRow[]): Promise<StoredLogEntry[]> {
		const out: StoredLogEntry[] = [];
		for (const row of rows) {
			const stored = row.storedTimezone;
			let ok = false;
			if (stored !== null) {
				let pending = this.loadable.get(stored);
				if (!pending) {
					pending = stored === this.localTimeZone
						? Promise.resolve(true)
						: loadZoneIdentifier(this.fs, this.env, stored).then((zone) => zone !== null);
					this.loadable.set(stored, pending);
				}
				ok = await pending;
			}
			const copy = cloneEntry(row.entry);
			copy.timezone = ok ? stored! : this.localTimeZone;
			out.push(copy);
		}
		return out;
	}

	private applyNow(operation: LogOperation): boolean {
		if (this.closed) throw Error('notification log closed');
		let ran = true;
		let changes = 0;
		switch (operation.type) {
			case 'write': {
				const e = operation.entry;
				if (this.rows.has(e.id)) throw Error('UNIQUE constraint failed: notifications.id');
				this.rows.set(e.id, {
					entry: {
						...cloneEntry(e),
						expireTimeout: e.expireTimeout | 0,
					},
					storedTimezone: e.timezone,
				});
				changes = 1;
				break;
			}
			case 'mark-read': {
				if (operation.id === null) {
					changes = this.rows.size;
					for (const row of this.rows.values()) row.entry.isRead = true;
				} else {
					const row = this.rows.get(operation.id);
					if (row) {
						row.entry.isRead = true;
						changes = 1;
					}
				}
				break;
			}
			case 'delete': {
				if (operation.id === null) {
					changes = this.rows.size;
					this.rows.clear();
				} else if (this.rows.delete(operation.id)) {
					changes = 1;
				}
				break;
			}
			case 'truncate': {
				const keep = operation.count;
				if (keep === 0) {
					changes = this.rows.size;
					this.rows.clear();
				} else {
					const sorted = this.readRows(null, false, (keep + 1) >>> 0);
					if (sorted.length > keep && sorted.length >= 2) {
						const cutoff = sorted[sorted.length - 2].entry.timestamp;
						for (const [id, row] of this.rows) {
							if (row.entry.timestamp < cutoff) {
								this.rows.delete(id);
								changes++;
							}
						}
					} else {
						ran = false;
					}
				}
				break;
			}
		}
		if (!ran) return this.lastChanges > 0;
		if (changes > 0) this.dirty = true;
		this.lastChanges = changes;
		return changes > 0;
	}

	private persist(): Promise<void> {
		if (!this.idb || this.closed) {
			this.dirty = false;
			return Promise.resolve();
		}
		if (!this.writing && this.dirty) {
			this.writing = (async () => {
				try {
					while (this.dirty && this.idb && !this.closed) {
						this.dirty = false;
						const snapshot: PersistedRecord[] = [];
						for (const row of this.rows.values()) {
							const e = row.entry;
							snapshot.push({
								id: e.id,
								timestamp: e.timestamp.toString(),
								tzIdentifier: row.storedTimezone,
								appId: e.appId,
								appName: e.appName,
								iconId: e.iconId,
								summary: e.summary,
								body: e.body,
								actions: {
									idsAreIconNames: e.actions.idsAreIconNames,
									actions: e.actions.actions.map((a) => ({ id: a.id, label: a.label })),
								},
								expireTimeout: e.expireTimeout,
								isRead: e.isRead,
							});
						}
						try {
							await writeAllRecords(this.idb, snapshot);
						} catch (error) {
							this.dirty = true;
							throw error;
						}
					}
				} finally {
					this.writing = null;
				}
			})();
		}
		return this.writing ?? Promise.resolve();
	}

	async readEntries(): Promise<StoredLogEntry[]> {
		await this.open();
		const sorted = [...this.rows.values()].sort(compareDesc);
		return this.resolve(sorted);
	}

	async get(id: string): Promise<StoredLogEntry | undefined> {
		return (await this.open()).get(id);
	}

	async read(startAfterId: string | null, onlyUnread: boolean, count: number): Promise<StoredLogEntry[]> {
		return (await this.open()).read(startAfterId, onlyUnread, count);
	}

	async hasUnread(): Promise<boolean> {
		return (await this.open()).hasUnread();
	}

	async countUnread(): Promise<number> {
		return (await this.open()).countUnread();
	}

	async appIdCounts(): Promise<[string, number][]> {
		return (await this.open()).appIdCounts();
	}

	async apply(operation: LogOperation): Promise<boolean> {
		const conn = await this.open();
		const changed = conn.apply(operation);
		await conn.persist();
		return changed;
	}

	async close(): Promise<void> {
		if (this.closed) return;
		try {
			await this.persist();
		} finally {
			this.closed = true;
			this.idb?.close();
			this.idb = null;
			this.conn = undefined;
			this.opening = null;
		}
	}
}
