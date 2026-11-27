// SQLite storage for xfce4-notifyd/xfce-notify-log.c (9031cd94).
// SQL schema and operations follow the upstream daemon. The SQLite engine
// is the existing pinned 3.54.1 library, not a second notification daemon.
// A memory DB is deserialized from the guest file for each operation, then
// serialized and atomically replaced only after a successful mutation.
// The bus owner is the sole writer. Never overwrite a live journal/WAL.

import type { FileSystem } from '../../vgtk/platform/types.ts';
import type { LogStorage, LogOperation } from './xfce-notify-log.ts';
import type { StoredLogEntry } from './xfce-notify-log-types.ts';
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
const columns = 'id,timestamp,tz_identifier,app_id,app_name,icon_id,summary,body,actions,expire_timeout,is_read';
const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const maxFileSize = 128 * 1024 * 1024;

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

class Database {
	private readonly mod: SqliteModule;
	private db = 0;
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
			for (const sql of schema) this.run(sql);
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
		const name = code === 5 ? 'SQLITE_BUSY' : code === 6 ? 'SQLITE_LOCKED' : 'SQLITE_ERROR';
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

export class SqliteLogStorage implements LogStorage {
	private readonly fs: FileSystem;
	private readonly mod: SqliteModule;
	private readonly directory: string;
	private queue: Promise<unknown> = Promise.resolve();
	constructor(fs: FileSystem, mod: SqliteModule, env: Readonly<Record<string, string>>) {
		const cache = env.XDG_CACHE_HOME || (env.HOME ? env.HOME + '/.cache' : '');
		if (!cache.startsWith('/')) throw Error('notifyd requires guest HOME or XDG_CACHE_HOME');
		this.fs = fs;
		this.mod = mod;
		this.directory = cache.replace(/\/+$/, '') + '/xfce4/notifyd';
	}
	private serial<T>(fn: () => Promise<T>): Promise<T> {
		const result = this.queue.then(fn);
		this.queue = result.catch(() => undefined);
		return result;
	}
	private async open(): Promise<Database> {
		await this.fs.mkdir(this.directory, true);
		const names = await this.fs.readDir(this.directory);
		for (const name of ['log.sqlite-wal', 'log.sqlite-journal']) {
			if (names.includes(name) && (await this.fs.stat(this.directory + '/' + name)).size > 0) {
				throw Error('Notification history has an active SQLite journal; recover it with the wasm daemon first');
			}
		}
		const bytes = names.includes('log.sqlite') ? await this.fs.readFile(this.directory + '/log.sqlite') : undefined;
		return new Database(this.mod, bytes);
	}
	readEntries(): Promise<StoredLogEntry[]> {
		return this.serial(async () => {
			const db = await this.open();
			try {
				return db.run('SELECT ' + columns + ' FROM notifications ORDER BY timestamp DESC', [], 11).map(row => ({
					id: String(row[0]), timestamp: row[1] as bigint, timezone: String(row[2]), appId: String(row[3] ?? ''),
					appName: row[4] as string | null, iconId: row[5] as string | null, summary: String(row[6] ?? ''), body: String(row[7] ?? ''),
					actions: { idsAreIconNames: false, actions: decodeActions(row[8] as Uint8Array | null) },
					expireTimeout: Number(row[9] ?? 0n), isRead: row[10] !== 0n,
				}));
			} finally { db.close(); }
		});
	}
	apply(operation: LogOperation): Promise<boolean> {
		return this.serial(async () => {
			const db = await this.open();
			try {
				switch (operation.type) {
					case 'write': {
						const e = operation.entry;
						db.run('INSERT INTO notifications (' + columns + ') VALUES (?,?,?,?,?,?,?,?,?,?,?)', [
							e.id, e.timestamp, e.timezone, e.appId, e.appName, e.iconId, e.summary, e.body,
							encodeActions(e.actions.actions), BigInt(e.expireTimeout), e.isRead ? 1n : 0n,
						]);
						break;
					}
					case 'mark-read':
						if (operation.id === null) db.run('UPDATE notifications SET is_read=TRUE');
						else db.run('UPDATE notifications SET is_read=TRUE WHERE id=?', [operation.id]);
						break;
					case 'delete':
						if (operation.id === null) db.run('DELETE FROM notifications');
						else db.run('DELETE FROM notifications WHERE id=?', [operation.id]);
						break;
					case 'truncate':
						if (operation.count === 0) db.run('DELETE FROM notifications');
						else db.run('DELETE FROM notifications WHERE timestamp < (SELECT timestamp FROM notifications ORDER BY timestamp DESC LIMIT 1 OFFSET ?)', [BigInt(operation.count - 1)]);
						break;
				}
				const changed = db.changes() > 0;
				if (changed) {
					await this.fs.writeFileAtomic(this.directory + '/log.sqlite', db.serialize());
					await this.fs.sync?.(this.directory + '/log.sqlite');
				}
				return changed;
			} finally { db.close(); }
		});
	}
}

// Staged alongside the native worker by the native manifest owner.
// No dynamic import or SQLite initialization occurs on the default wasm path.
export async function loadSqlite(): Promise<SqliteModule> {
	const url = new URL('notifyd-sqlite.mjs', globalThis.location.href).href;
	const module = await import(/* @vite-ignore */ url) as { default: SqliteFactory };
	return module.default();
}
