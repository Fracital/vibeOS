// SQLite storage for xfce4-notifyd/xfce-notify-log.c (9031cd94).
// SQL schema and operations follow the upstream daemon. The SQLite engine
// is the existing pinned 3.54.1 library, not a second notification daemon.
// The guest file is deserialized once into a memory DB at startup, which
// then serves every statement; it is serialized and atomically replaced
// after each change. The bus owner is the sole writer. Never overwrite a
// live journal/WAL.

import type { FileInfo, FileSystem } from '../../vgtk/platform/types.ts';
import { legacyKeyfileEntries, type LogConnection, type LogStorage, type LogOperation } from './xfce-notify-log.ts';
import type { StoredLogEntry } from './xfce-notify-log-types.ts';
import { loadGuestZone, loadZoneIdentifier, guestLocalToUnix, type GuestZone } from './config/guest-zone.ts';
import { timestampInRange, userCacheDir } from './xfce-notify-log-util.ts';
import type { NotificationAction } from './xfce-notify-types.ts';

type SqlValue = string | bigint | Uint8Array | null;
export interface SqliteModule {
	HEAPU8: Uint8Array;
	HEAPU32: Uint32Array;
	_malloc(size: number): number;
	_free(ptr: number): void;
	UTF8ToString(ptr: number): string;
	stringToUTF8(value: string, ptr: number, size: number): void;
	lengthBytesUTF8(value: string): number;
	_sqlite3_open(path: number, out: number): number;
	_sqlite3_close(db: number): number;
	_sqlite3_errmsg(db: number): number;
	_sqlite3_prepare_v2(db: number, sql: number, length: number, out: number, tail: number): number;
	_sqlite3_finalize(stmt: number): number;
	_sqlite3_step(stmt: number): number;
	_sqlite3_bind_null(stmt: number, index: number): number;
	_sqlite3_bind_text(stmt: number, index: number, ptr: number, size: number, destructor: number): number;
	_sqlite3_bind_blob(stmt: number, index: number, ptr: number, size: number, destructor: number): number;
	_sqlite3_bind_int64(stmt: number, index: number, value: bigint): number;
	_sqlite3_column_type(stmt: number, index: number): number;
	_sqlite3_column_text(stmt: number, index: number): number;
	_sqlite3_column_blob(stmt: number, index: number): number;
	_sqlite3_column_bytes(stmt: number, index: number): number;
	_sqlite3_column_int64(stmt: number, index: number): bigint;
	_sqlite3_changes(db: number): number;
	_sqlite3_malloc64(size: bigint): number;
	_sqlite3_free(ptr: number): void;
	_sqlite3_deserialize(db: number, schema: number, bytes: number, size: bigint, capacity: bigint, flags: number): number;
	_sqlite3_serialize(db: number, schema: number, size: number, flags: number): number;
}
export type SqliteFactory = () => Promise<SqliteModule>;

const schema = [
	'CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY NOT NULL,timestamp INTEGER NOT NULL,tz_identifier TEXT NOT NULL,app_id TEXT,app_name TEXT,icon_id TEXT,summary TEXT,body TEXT,actions BLOB,expire_timeout INTEGER,is_read INTEGER NOT NULL DEFAULT FALSE) STRICT',
	'CREATE INDEX IF NOT EXISTS idx_notifications_timestamp ON notifications(timestamp DESC)',
	'CREATE INDEX IF NOT EXISTS idx_notifications_is_read ON notifications(is_read)',
];
const columns = 'id, timestamp, tz_identifier, app_id, app_name, icon_id, summary, body, actions, expire_timeout, is_read';
// prepare_statements in xfce-notify-log.c, with positional parameters.
const sql = {
	get: 'SELECT ' + columns + ' FROM notifications WHERE id = ?',
	getTimestamp: 'SELECT timestamp FROM notifications WHERE id = ?',
	read: 'SELECT ' + columns + ' FROM notifications ORDER BY timestamp DESC LIMIT ?',
	readWithTimestamp: 'SELECT ' + columns + ' FROM notifications WHERE timestamp < ? ORDER BY timestamp DESC LIMIT ?',
	readUnread: 'SELECT ' + columns + ' FROM notifications WHERE is_read = FALSE ORDER BY timestamp DESC LIMIT ?',
	readUnreadWithTimestamp: 'SELECT ' + columns + ' FROM notifications WHERE is_read = FALSE AND timestamp < ? ORDER BY timestamp DESC LIMIT ?',
	hasUnreads: 'SELECT COUNT(id) FROM notifications WHERE is_read = FALSE LIMIT 1',
	countUnreads: 'SELECT COUNT(id) FROM notifications WHERE is_read = FALSE',
	countAppIds: 'SELECT app_id, count(app_id) FROM notifications GROUP BY app_id',
	write: 'INSERT INTO notifications (' + columns + ') VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	markRead: 'UPDATE notifications SET is_read = TRUE WHERE id = ?',
	markAllRead: 'UPDATE notifications SET is_read = TRUE',
	delete: 'DELETE FROM notifications WHERE id = ?',
	deleteBefore: 'DELETE FROM notifications WHERE timestamp < ?',
	deleteAll: 'DELETE FROM notifications',
};
const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const maxFileSize = 128 * 1024 * 1024;
const isReadOnly = (info: FileInfo | undefined) => info?.readonly === true || (info?.mode !== undefined && (info.mode & 0o222) === 0);
const readOnlyError = () => Object.assign(Error('attempt to write a readonly database'), { code: 'SQLITE_READONLY' });

export function encodeActions(actions: NotificationAction[]): Uint8Array | null {
	if (!actions.length) return null;
	return utf8.encode(actions.map(({ id, label }) => id.split('\0')[0] + '\0' + label.split('\0')[0] + '\0').join(''));
}

export function decodeActions(blob: Uint8Array | null): NotificationAction[] {
	const actions: NotificationAction[] = [];
	if (!blob) return actions;
	let offset = 0;
	while (offset < blob.length) {
		const idEnd = blob.indexOf(0, offset);
		if (idEnd < 0) break;
		const labelEnd = blob.indexOf(0, idEnd + 1);
		if (labelEnd < 0) break;
		actions.push({ id: decoder.decode(blob.subarray(offset, idEnd)), label: decoder.decode(blob.subarray(idEnd + 1, labelEnd)) });
		offset = labelEnd + 1;
	}
	return actions;
}

// sqlite3_column_int truncates the stored int64 to a C int.
const columnInt = (value: SqlValue) => typeof value === 'bigint' ? Number(BigInt.asIntN(32, value)) : 0;
// sqlite3_bind_int(stmt, ..., guint count) reinterprets counts above
// INT_MAX as negative, which SQLite treats as no LIMIT.
const bindIntCount = (count: number) => BigInt.asIntN(32, BigInt(count >>> 0));

class Database {
	private readonly mod: SqliteModule;
	private db = 0;
	// ensure_tables created the table or an index, so the file must be written
	// even though no row changed (sqlite3_open plus CREATE TABLE upstream).
	readonly createdSchema: boolean;
	constructor(mod: SqliteModule, bytes?: Uint8Array) {
		this.mod = mod;
		const out = this.alloc(4);
		mod.HEAPU32[out >>> 2] = 0;
		try {
			const rc = this.withString(':memory:', path => mod._sqlite3_open(path, out));
			this.db = mod.HEAPU32[out >>> 2];
			this.check(rc);
			if (bytes?.length) {
				if (bytes.length > maxFileSize || decoder.decode(bytes.subarray(0, 16)) !== 'SQLite format 3\0') throw Error('Invalid or oversized notification SQLite database');
				const data = mod._sqlite3_malloc64(BigInt(bytes.length));
				if (!data) throw Error('SQLite allocation failed');
				mod.HEAPU8.set(bytes, data);
				// FREEONCLOSE | RESIZEABLE; SQLite owns the buffer even on failure.
				this.check(this.withString('main', name => mod._sqlite3_deserialize(this.db, name, data, BigInt(bytes.length), BigInt(bytes.length), 3)));
			}
			const objects = () => this.run('SELECT count(*) FROM sqlite_master', [], 1)[0][0];
			const before = objects();
			for (const sql of schema) this.run(sql);
			this.createdSchema = objects() !== before;
		} catch (error) {
			this.close();
			throw error;
		} finally { mod._free(out); }
	}
	private alloc(size: number): number {
		const ptr = this.mod._malloc(size);
		if (!ptr) throw Error('SQLite allocation failed');
		return ptr;
	}
	private withString<T>(value: string, fn: (ptr: number, length: number) => T): T {
		const m = this.mod, length = m.lengthBytesUTF8(value);
		const ptr = this.alloc(length + 1);
		try { m.stringToUTF8(value, ptr, length + 1); return fn(ptr, length); }
		finally { m._free(ptr); }
	}
	private check(code: number): void {
		if (code === 0) return;
		const name = code === 5 ? 'SQLITE_BUSY' : code === 6 ? 'SQLITE_LOCKED' : code === 8 ? 'SQLITE_READONLY' : 'SQLITE_ERROR';
		throw Object.assign(Error(this.db ? this.mod.UTF8ToString(this.mod._sqlite3_errmsg(this.db)) : 'SQLite error ' + code), { code: name });
	}
	run(sql: string, params: SqlValue[] = [], count = 0): SqlValue[][] {
		const m = this.mod, out = this.alloc(4);
		m.HEAPU32[out >>> 2] = 0;
		let stmt = 0;
		try {
			const rc = this.withString(sql, (ptr, length) => m._sqlite3_prepare_v2(this.db, ptr, length, out, 0));
			stmt = m.HEAPU32[out >>> 2];
			this.check(rc);
			for (const [i, value] of params.entries()) {
				let code: number;
				if (value === null) code = m._sqlite3_bind_null(stmt, i + 1);
				else if (typeof value === 'bigint') code = m._sqlite3_bind_int64(stmt, i + 1, value);
				else if (typeof value === 'string') code = this.withString(value, (ptr, length) => m._sqlite3_bind_text(stmt, i + 1, ptr, length, -1));
				else {
					const ptr = this.alloc(Math.max(1, value.length));
					try { m.HEAPU8.set(value, ptr); code = m._sqlite3_bind_blob(stmt, i + 1, ptr, value.length, -1); }
					finally { m._free(ptr); }
				}
				this.check(code);
			}
			const rows: SqlValue[][] = [];
			for (;;) {
				const rc = m._sqlite3_step(stmt);
				if (rc === 101) return rows;
				if (rc !== 100) this.check(rc);
				const row: SqlValue[] = [];
				for (let i = 0; i < count; i++) {
					const type = m._sqlite3_column_type(stmt, i);
					if (type === 5) row.push(null);
					else if (type === 1) row.push(m._sqlite3_column_int64(stmt, i));
					else if (type === 4) {
						const ptr = m._sqlite3_column_blob(stmt, i), length = m._sqlite3_column_bytes(stmt, i);
						row.push(m.HEAPU8.slice(ptr, ptr + length));
					} else if (type === 3) {
						const ptr = m._sqlite3_column_text(stmt, i), length = m._sqlite3_column_bytes(stmt, i);
						row.push(decoder.decode(m.HEAPU8.subarray(ptr, ptr + length)));
					} else throw Error('Unexpected SQLite column type ' + type);
				}
				rows.push(row);
			}
		} finally {
			if (stmt) m._sqlite3_finalize(stmt);
			m._free(out);
		}
	}
	changes(): number { return this.mod._sqlite3_changes(this.db); }
	serialize(): Uint8Array {
		const m = this.mod, sizePtr = this.alloc(8);
		try {
			const ptr = this.withString('main', name => m._sqlite3_serialize(this.db, name, sizePtr, 0));
			if (!ptr) throw Error('SQLite serialization failed');
			try {
				const size = new DataView(m.HEAPU8.buffer).getBigInt64(sizePtr, true);
				if (size <= 0n || size > BigInt(maxFileSize)) throw Error('Invalid SQLite serialization size');
				return m.HEAPU8.slice(ptr, ptr + Number(size));
			} finally { m._sqlite3_free(ptr); }
		} finally { m._free(sizePtr); }
	}
	close(): void {
		if (this.db) {
			this.mod._sqlite3_close(this.db);
			this.db = 0;
		}
	}
}

interface Row {
	entry: StoredLogEntry;
	storedTimezone: string | null;
}

// stmt_get_log_entry: NULL (row skipped, Get says not found) when the id is
// NULL or the timestamp is outside GDateTime's range.
function rowEntry(row: SqlValue[]): Row | null {
	const timestamp = typeof row[1] === 'bigint' ? row[1] : 0n;
	if (typeof row[0] !== 'string' || !timestampInRange(timestamp)) return null;
	return {
		entry: {
			id: row[0], timestamp, timezone: '', appId: String(row[3] ?? ''),
			appName: row[4] as string | null, iconId: row[5] as string | null, summary: String(row[6] ?? ''), body: String(row[7] ?? ''),
			actions: { idsAreIconNames: false, actions: decodeActions(row[8] instanceof Uint8Array && row[8].length ? row[8] : null) },
			expireTimeout: columnInt(row[9]), isRead: columnInt(row[10]) !== 0,
		},
		storedTimezone: typeof row[2] === 'string' ? row[2] : null,
	};
}

function readRows(db: Database, startAfterId: string | null, onlyUnread: boolean, count: number): Row[] {
	// g_return_val_if_fail(count > 0, NULL)
	if (count <= 0) return [];
	const limit = bindIntCount(count);
	let rows: SqlValue[][];
	if (startAfterId === null) rows = db.run(onlyUnread ? sql.readUnread : sql.read, [limit], 11);
	else {
		// An unknown id leaves rc at SQLITE_DONE: nothing is bound or read.
		const start = db.run(sql.getTimestamp, [startAfterId], 1)[0];
		if (!start) return [];
		rows = db.run(onlyUnread ? sql.readUnreadWithTimestamp : sql.readWithTimestamp, [start[0], limit], 11);
	}
	return rows.map(rowEntry).filter((row) => row !== null);
}

// One open in-memory connection per daemon, like upstream's sqlite3 handle:
// queue items and reads run synchronously against it, so signals are not
// delayed by guest file I/O and every read sees every applied write. The
// guest file is rewritten in the background after each change.
export class SqliteLogStorage implements LogStorage {
	private readonly fs: FileSystem;
	private readonly mod: SqliteModule;
	private readonly env: Readonly<Record<string, string>>;
	private readonly directory: string;
	private db: Database | null = null;
	private opening: Promise<LogConnection> | null = null;
	private conn: LogConnection | undefined;
	// sqlite3_changes() of the daemon's one connection. It survives across
	// queue items, and the truncate fallback reads it without running a
	// statement when nothing needs deleting.
	private lastChanges = 0;
	private dirty = false;
	private writing: Promise<void> | null = null;
	private localTimeZone: string;
	private localZone: GuestZone | null = null;
	private readonly loadable = new Map<string, Promise<boolean>>();
	constructor(fs: FileSystem, mod: SqliteModule, env: Readonly<Record<string, string>>) {
		this.fs = fs;
		this.mod = mod;
		this.env = env;
		this.directory = userCacheDir(env) + '/xfce4/notifyd';
		this.localTimeZone = env.TZ || 'UTC';
	}
	get timezone(): string {
		return this.localTimeZone;
	}
	get connection(): LogConnection | undefined {
		return this.conn;
	}
	private async journalCheck(): Promise<string[]> {
		const names = await this.fs.readDir(this.directory);
		for (const name of ['log.sqlite-wal', 'log.sqlite-journal']) {
			if (names.includes(name) && (await this.fs.stat(this.directory + '/' + name)).size > 0) {
				throw Error('Notification history has an active SQLite journal; recover it with the wasm daemon first');
			}
		}
		return names;
	}
	private async readOnly(existed: boolean): Promise<boolean> {
		// The guest adapter exposes mode bits, not an SQLite VFS access check.
		// An atomic replacement must not bypass an explicitly read-only file.
		const dir = await this.fs.stat(this.directory).catch(() => undefined);
		return isReadOnly(dir) || (existed && isReadOnly(await this.fs.stat(this.directory + '/log.sqlite')));
	}
	private async load(): Promise<{ db: Database; existed: boolean; readOnly: boolean }> {
		await this.fs.mkdir(this.directory, true);
		const names = await this.journalCheck();
		const existed = names.includes('log.sqlite');
		const bytes = existed ? await this.fs.readFile(this.directory + '/log.sqlite') : undefined;
		const readOnly = await this.readOnly(existed);
		return { db: new Database(this.mod, bytes), existed, readOnly };
	}
	private async writeFile(bytes: Uint8Array): Promise<void> {
		// another writer left a hot journal: do not clobber its transaction.
		const names = await this.journalCheck();
		if (await this.readOnly(names.includes('log.sqlite'))) throw readOnlyError();
		await this.fs.writeFileAtomic(this.directory + '/log.sqlite', bytes);
		await this.fs.sync?.(this.directory + '/log.sqlite');
	}
	// Coalesces changes made while a write is in flight into one more write.
	// A failed write keeps the connection dirty so the next change retries.
	private persist(): Promise<void> {
		if (!this.writing && this.dirty) {
			this.writing = (async () => {
				try {
					while (this.dirty && this.db) {
						this.dirty = false;
						try {
							await this.writeFile(this.db.serialize());
						} catch (error) {
							this.dirty = true;
							throw error;
						}
					}
				} finally { this.writing = null; }
			})();
		}
		return this.writing ?? Promise.resolve();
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
	// xfce_notify_log_initable_real_init: create the schema in the file, then
	// migrate_old_keyfile.
	private async initialize(): Promise<LogConnection> {
		const { timezone, zone } = await loadGuestZone(this.fs, this.env);
		this.localTimeZone = timezone;
		this.localZone = zone;
		let { db, existed, readOnly } = await this.load();
		try {
			if (readOnly) {
				if (!existed || db.createdSchema) throw readOnlyError();
				// SQL writes fail synchronously before the log emits a signal;
				// queries and the no-op truncate branch remain available.
				db.run('PRAGMA query_only = ON');
			} else {
				if (!existed || db.createdSchema) await this.writeFile(db.serialize());
				db = await this.migrateOldKeyfile(db);
			}
		} catch (error) {
			db.close();
			throw error;
		}
		this.db = db;
		return {
			apply: (operation) => this.applyNow(operation),
			persist: () => this.persist(),
			get: (id) => {
				const first = this.database().run(sql.get, [id], 11)[0];
				const row = first ? rowEntry(first) : null;
				return row ? this.resolve([row]).then((rows) => rows[0]) : Promise.resolve(undefined);
			},
			read: (startAfterId, onlyUnread, count) => this.resolve(readRows(this.database(), startAfterId, onlyUnread, count)),
			hasUnread: () => columnInt(this.database().run(sql.hasUnreads, [], 1)[0][0]) > 0,
			countUnread: () => columnInt(this.database().run(sql.countUnreads, [], 1)[0][0]),
			// The NULL app_id group becomes "" with count 0 (count() skips
			// NULLs); a later "" group replaces it, as g_hash_table_insert does.
			appIdCounts: () => {
				const counts = new Map<string, number>();
				for (const [appId, count] of this.database().run(sql.countAppIds, [], 2)) counts.set(appId === null ? '' : String(appId), columnInt(count) >>> 0);
				return [...counts];
			},
		};
	}
	private database(): Database {
		if (!this.db) throw Error('notification log closed');
		return this.db;
	}
	private async migrateOldKeyfile(db: Database): Promise<Database> {
		const log = this.directory + '/log', migrating = log + '.migrating';
		if (!(await this.fs.readDir(this.directory)).includes('log')) return db;
		try {
			// g_file_move without G_FILE_COPY_OVERWRITE.
			await this.fs.rename(log, migrating, { overwrite: false });
		} catch (error) {
			console.warn('notifyd: Failed to move/lock old log file; will not be able to migrate it', error);
			return db;
		}
		let migrated = false;
		let entries: ReturnType<typeof legacyKeyfileEntries> = null;
		try {
			const zone = this.localZone;
			entries = legacyKeyfileEntries(await this.fs.readFile(migrating), this.localTimeZone, zone ? local => guestLocalToUnix(zone, local) : undefined);
		} catch { /* reported below like a keyfile parse error */ }
		if (!entries) console.warn('notifyd: Unable to read old log keyfile');
		else if (!entries.length) {
			// readable but empty: deleted, and the move back below finds nothing.
			await this.fs.unlink(migrating).catch(() => undefined);
		} else {
			let changes = 0;
			for (const e of entries) {
				try {
					// a NULL timestamp binds NULL to tz_identifier, which is NOT NULL.
					if (!e.timestamp) throw Error('NOT NULL constraint failed: notifications.tz_identifier');
					db.run(sql.write, [crypto.randomUUID(), e.timestamp.unixMicros, e.timestamp.timezone, e.appId, null,
						e.iconId, e.summary, e.body, encodeActions(e.actions), BigInt(e.expireTimeout), 1n]);
					changes = db.changes();
				} catch (error) {
					console.warn('notifyd: Failed to write new log entry to DB:', error);
					changes = 0;
				}
			}
			try {
				await this.writeFile(db.serialize());
				this.lastChanges = changes;
				// xfce_notify_log_read(log, NULL, n) counts the newest n rows,
				// old or migrated, so existing history can mask failures.
				const kept = readRows(db, null, false, entries.length).length;
				if (kept < entries.length) {
					console.warn('notifyd: Failed to migrate some old log entries (expected ' + entries.length + ', but only migrated ' + kept + ')');
				} else migrated = true;
			} catch (error) {
				// the rows never reached the file; drop them with the connection.
				console.warn('notifyd: Failed to migrate old log entries:', error);
				db.close();
				db = (await this.load()).db;
			}
		}
		try {
			if (migrated) await this.fs.rename(migrating, this.directory + '/log.old.safe-to-delete');
			else await this.fs.rename(migrating, log);
		} catch (error) {
			if (migrated) console.warn('notifyd: Failed to move old log out of the way; you may get duplicate log entries next time', error);
		}
		return db;
	}
	// stmt_get_log_entry: an identifier g_time_zone_new_identifier cannot
	// load falls back to the local zone, so Get/List report that instead.
	private async resolve(rows: Row[]): Promise<StoredLogEntry[]> {
		for (const row of rows) {
			const stored = row.storedTimezone;
			let ok = false;
			if (stored !== null) {
				let pending = this.loadable.get(stored);
				if (!pending) {
					pending = stored === this.localTimeZone ? Promise.resolve(true) : loadZoneIdentifier(this.fs, this.env, stored).then(zone => zone !== null);
					this.loadable.set(stored, pending);
				}
				ok = await pending;
			}
			row.entry.timezone = ok ? stored! : this.localTimeZone;
		}
		return rows.map((row) => row.entry);
	}
	// process_write_queue for one item against the open connection.
	private applyNow(operation: LogOperation): boolean {
		const db = this.database();
		try {
			let ran = true;
			switch (operation.type) {
				case 'write': {
					const e = operation.entry;
					db.run(sql.write, [
						e.id, e.timestamp, e.timezone, e.appId, e.appName, e.iconId, e.summary, e.body,
						encodeActions(e.actions.actions), BigInt.asIntN(32, BigInt(e.expireTimeout)), e.isRead ? 1n : 0n,
					]);
					break;
				}
				case 'mark-read':
					if (operation.id === null) db.run(sql.markAllRead);
					else db.run(sql.markRead, [operation.id]);
					break;
				case 'delete':
					if (operation.id === null) db.run(sql.deleteAll);
					else db.run(sql.delete, [operation.id]);
					break;
				case 'truncate':
					ran = this.truncate(db, operation.count);
					break;
			}
			if (!ran) return this.lastChanges > 0;
			const changes = db.changes();
			if (changes > 0) this.dirty = true;
			this.lastChanges = changes;
			return changes > 0;
		} catch (error) {
			this.lastChanges = 0;
			throw error;
		}
	}
	// xfce_notify_log_real_truncate. The pinned SQLite is built without
	// SQLITE_ENABLE_UPDATE_DELETE_LIMIT, so "DELETE ... LIMIT -1 OFFSET n"
	// fails to prepare and upstream always takes the fallback: read n + 1
	// newest rows and delete everything older than the n-th. Returns false
	// when no statement ran.
	private truncate(db: Database, keep: number): boolean {
		if (keep === 0) {
			db.run(sql.deleteAll);
			return true;
		}
		// n_entries_to_keep + 1 wraps as a guint.
		const entries = readRows(db, null, false, (keep + 1) >>> 0);
		if (entries.length > keep && entries.length >= 2) {
			db.run(sql.deleteBefore, [entries[entries.length - 2].entry.timestamp]);
			return true;
		}
		return false;
	}
	async readEntries(): Promise<StoredLogEntry[]> {
		await this.open();
		return this.resolve(this.database().run('SELECT ' + columns + ' FROM notifications ORDER BY timestamp DESC', [], 11)
			.map(rowEntry).filter((row) => row !== null));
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
	// Applies, then waits until the guest file holds the result.
	async apply(operation: LogOperation): Promise<boolean> {
		const conn = await this.open();
		const changed = conn.apply(operation);
		await conn.persist();
		return changed;
	}
	async close(): Promise<void> {
		if (!this.db) return;
		try {
			await this.persist();
		} finally {
			this.db?.close();
			this.db = null;
			this.conn = undefined;
			this.opening = null;
		}
	}
}

// Staged alongside the native worker by the native manifest owner.
// No dynamic import or SQLite initialization occurs on the default wasm path.
export async function loadSqlite(): Promise<SqliteModule> {
	const url = new URL('notifyd-sqlite.mjs', globalThis.location.href).href;
	const module = await import(/* @vite-ignore */ url) as { default: SqliteFactory };
	return module.default();
}
