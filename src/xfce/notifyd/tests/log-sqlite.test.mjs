// SqliteLogStorage against the upstream statements of xfce-notify-log.c,
// with the real pinned SQLite module and python3 sqlite3 as an independent
// reader and writer of the guest file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rename, stat, rm, unlink, access, chmod } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SqliteLogStorage } from '../sqlite-log.ts';
import { XfceNotifyLog } from '../xfce-notify-log.ts';
import createSqlite from '../../../../.parity/notifyd-sqlite/notifyd-sqlite.mjs';

const archive = JSON.parse(readFileSync(new URL('../../../../wasm/xfce/vibeos-session-wasm/tzdata/zoneinfo.json', import.meta.url)));
const zoneBytes = name => Buffer.from(archive.files[archive.zones[name]], 'base64');
const directory = '/home/user/.cache/xfce4/notifyd';
const file = directory + '/log.sqlite';
const schema = `CREATE TABLE notifications (id TEXT PRIMARY KEY NOT NULL,timestamp INTEGER NOT NULL,tz_identifier TEXT NOT NULL,app_id TEXT,app_name TEXT,icon_id TEXT,summary TEXT,body TEXT,actions BLOB,expire_timeout INTEGER,is_read INTEGER NOT NULL DEFAULT FALSE) STRICT;
CREATE INDEX idx_notifications_timestamp ON notifications(timestamp DESC);
CREATE INDEX idx_notifications_is_read ON notifications(is_read);`;

async function guest(t) {
	const root = await mkdtemp(resolve('.parity', 'notifyd-log-sqlite-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = (p) => join(root, p);
	const fs = {
		mkdir: (p, recursive) => mkdir(path(p), { recursive }),
		readDir: (p) => readdir(path(p)),
		readFile: (p) => readFile(path(p)),
		stat: (p) => stat(path(p)),
		unlink: (p) => unlink(path(p)),
		rename: async (from, to, options) => {
			if (options?.overwrite === false && await access(path(to)).then(() => true, () => false)) throw Error('EEXIST ' + to);
			await rename(path(from), path(to));
		},
		writeFileAtomic: async (p, bytes) => {
			await writeFile(path(p + '.tmp'), bytes);
			await rename(path(p + '.tmp'), path(p));
		},
	};
	const put = async (p, bytes) => {
		await mkdir(dirname(path(p)), { recursive: true });
		await writeFile(path(p), bytes);
	};
	const exists = (p) => access(path(p)).then(() => true, () => false);
	const py = (script, ...args) => execFileSync('python3', ['-I', '-c', 'import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1])\n' + script, path(file), ...args], { encoding: 'utf8' });
	const mod = await createSqlite();
	const storage = (env = {}) => new SqliteLogStorage(fs, mod, { HOME: '/home/user', ...env });
	return { root, path, fs, put, exists, py, storage, mod };
}

const entry = (id, timestamp, extra = {}) => ({
	id, timestamp, timezone: 'UTC', appId: 'app', appName: null, iconId: null, summary: 's', body: 'b',
	actions: { idsAreIconNames: false, actions: [] }, expireTimeout: 0, isRead: false, ...extra,
});

test('first open writes the upstream schema to a new log.sqlite', async (t) => {
	const g = await guest(t);
	assert.deepEqual(await g.storage().readEntries(), []);
	assert.equal(await g.exists(file), true);
	const out = JSON.parse(g.py('assert c.execute("PRAGMA integrity_check").fetchone()==("ok",)\nprint(json.dumps(sorted(r[0] for r in c.execute("SELECT name FROM sqlite_master"))))'));
	assert.deepEqual(out, ['idx_notifications_is_read', 'idx_notifications_timestamp', 'notifications', 'sqlite_autoindex_notifications_1']);
	// an existing complete schema is not rewritten by a read
	const before = await readFile(g.path(file));
	await g.storage().readEntries();
	assert.deepEqual(await readFile(g.path(file)), before);
});

test('Truncate takes the no-LIMIT-DELETE fallback and reuses stale sqlite3_changes', async (t) => {
	const g = await guest(t);
	const s = g.storage();
	// fresh connection: nothing to delete, changes() is 0, no Truncated
	assert.equal(await s.apply({ type: 'truncate', count: 1000 }), false);
	assert.equal(await s.apply({ type: 'write', entry: entry('a', 1n) }), true);
	const bytes = await readFile(g.path(file));
	// nothing deleted, but the INSERT's changes() of 1 makes upstream emit Truncated
	assert.equal(await s.apply({ type: 'truncate', count: 1000 }), true);
	assert.deepEqual(await readFile(g.path(file)), bytes);
	assert.equal(await s.apply({ type: 'mark-read', id: 'missing' }), false);
	assert.equal(await s.apply({ type: 'truncate', count: 1000 }), false);
	assert.equal(await s.apply({ type: 'mark-read', id: 'a' }), true);
	assert.equal(await s.apply({ type: 'mark-read', id: 'a' }), true, 'UPDATE counts already-read rows');
	for (const [id, ts] of [['b', 2n], ['c', 3n], ['d', 3n], ['e', 4n]]) await s.apply({ type: 'write', entry: entry(id, ts) });
	assert.equal(await s.apply({ type: 'truncate', count: 3 }), true);
	assert.deepEqual((await s.readEntries()).map((e) => e.id).sort(), ['c', 'd', 'e']);
	// keep 2: reads e (4), c and d (3); deletes only rows older than ts 3
	assert.equal(await s.apply({ type: 'truncate', count: 2 }), false, 'n+1 rows tie with the n-th: DELETE removes nothing');
	assert.equal((await s.readEntries()).length, 3);
	assert.equal(await s.apply({ type: 'truncate', count: 0xffffffff }), false, 'n+1 wraps to 0: no statement, stale changes() 0');
	assert.equal(await s.apply({ type: 'truncate', count: 1 }), true);
	assert.deepEqual((await s.readEntries()).map((e) => e.id), ['e']);
	assert.equal(await s.apply({ type: 'truncate', count: 0 }), true);
	assert.equal(await s.apply({ type: 'truncate', count: 0 }), false);
	assert.equal(await s.apply({ type: 'delete', id: null }), false);
});

test('XfceNotifyLog emits RowAdded then Truncated for each logged notification under the default 1000 limit', async (t) => {
	const g = await guest(t);
	const signals = [];
	const log = new XfceNotifyLog(g.storage(), (s) => signals.push(s), (e) => { throw e; });
	await log.read(null, 1);
	const entryIn = { appId: 'app', summary: 's', body: 'b', iconId: null, expireTimeout: 0, actions: { idsAreIconNames: false, actions: [] } };
	const id = log.insert(entryIn);
	log.truncate(1000);
	await log.flush();
	assert.deepEqual(signals, [{ member: 'RowAdded', id }, { member: 'Truncated', count: 1000 }]);
});

test('List, unread, paging and counts run the upstream statements and column conversions', async (t) => {
	const g = await guest(t);
	await g.put(file, new Uint8Array());
	g.py(`c.executescript(${JSON.stringify(schema)})
rows=[("a",100,"UTC","A",None,0,5000),("b",200,"+02:00",None,"Name",1,4294967301),("c",200,"America/New_York",None,None,0,-1),
("d",300,"Europe/Paris","",None,4294967296,0),("e",400,"",None,None,0,0),("far",253402300800000000,"UTC","A",None,0,0)]
for r in rows: c.execute("INSERT INTO notifications (id,timestamp,tz_identifier,app_id,app_name,is_read,expire_timeout) VALUES(?,?,?,?,?,?,?)",r)
c.commit()`);
	await g.put('/usr/share/zoneinfo/Europe/Paris', zoneBytes('Europe/Paris'));
	const s = g.storage();
	const ids = (list) => list.map((e) => e.id);
	const all = await s.read(null, false, 10);
	assert.equal(all.length, 5, 'the out-of-range timestamp row is dropped');
	assert.deepEqual(ids(all).filter((id) => id !== 'b' && id !== 'c'), ['e', 'd', 'a']);
	assert.equal(await s.get('far'), undefined);
	// LIMIT counts the dropped row, so a page can come back short
	assert.deepEqual(ids(await s.read(null, false, 2)), ['e']);
	assert.deepEqual(ids(await s.read(null, false, 3)), ['e', 'd']);
	assert.deepEqual(ids(await s.read('d', false, 10)).sort(), ['a', 'b', 'c']);
	// rows sharing the start row's timestamp are skipped by "timestamp < :timestamp"
	assert.deepEqual(ids(await s.read('b', false, 10)), ['a']);
	assert.deepEqual(await s.read('unknown', false, 10), []);
	assert.deepEqual(await s.read(null, false, 0), []);
	assert.equal((await s.read(null, false, 0xffffffff)).length, 5);
	assert.equal((await s.read(null, false, 0x80000000)).length, 5, 'bind_int makes this LIMIT negative');
	// is_read 4294967296 is not "= FALSE" in SQL, yet reads back as unread
	// through sqlite3_column_int; COUNT also sees the out-of-range row
	assert.deepEqual(ids(await s.read(null, true, 10)).sort(), ['a', 'c', 'e']);
	assert.equal((await s.get('d')).isRead, false);
	assert.equal(await s.hasUnread(), true);
	assert.equal(await s.countUnread(), 4);
	const b = await s.get('b');
	assert.equal(b.expireTimeout, 5);
	assert.equal(b.appName, 'Name');
	assert.equal(b.timezone, '+02:00');
	assert.equal((await s.get('c')).timezone, 'UTC', 'unloadable zone falls back to the local zone');
	assert.equal((await s.get('d')).timezone, 'Europe/Paris');
	assert.equal((await s.get('e')).timezone, 'UTC');
	// count(app_id) skips NULL, and the "" group replaces the NULL one
	assert.deepEqual(new Map(await s.appIdCounts()), new Map([['', 1], ['A', 2]]));
	// the daemon is the only writer; another one is seen after a restart
	g.py('c.execute("DELETE FROM notifications WHERE app_id=\'\'")\nc.commit()');
	assert.deepEqual(new Map(await s.appIdCounts()), new Map([['', 1], ['A', 2]]));
	assert.deepEqual(new Map(await g.storage().appIdCounts()), new Map([['', 0], ['A', 2]]));
});

test('local zone for new rows is TZ only when the guest can load it', async (t) => {
	const g = await guest(t);
	await g.put('/usr/share/zoneinfo/Europe/Paris', zoneBytes('Europe/Paris'));
	const paris = g.storage({ TZ: 'Europe/Paris' });
	await paris.readEntries();
	assert.equal(paris.timezone, 'Europe/Paris');
	const missing = g.storage({ TZ: 'Asia/Tokyo' });
	await missing.readEntries();
	assert.equal(missing.timezone, 'UTC');
	const fixed = g.storage({ TZ: '+05:30' });
	await fixed.readEntries();
	assert.equal(fixed.timezone, '+05:30');
	const unset = g.storage();
	await unset.readEntries();
	assert.equal(unset.timezone, 'UTC');
});

const oldLog = `[2023-05-01T10:20:30.123456+02]
app_name=Mail
app_icon=mail-unread
summary=New mail
body=Hi\\sthere
expire-timeout=5000
action-id-0=open
action-label-0=Open
action-id-1=later
action-label-1=Later

[2023-05-02T08:00:00]
app_name=Chat
summary=Ping
`;

test('the pre-0.9 keyfile log migrates once as read rows', async (t) => {
	const g = await guest(t);
	await g.put(directory + '/log', oldLog);
	const s = g.storage();
	const rows = await s.readEntries();
	assert.deepEqual(rows.map((r) => [r.summary, r.timestamp, r.timezone, r.isRead]), [
		['Ping', 1683014400000000n, 'UTC', true],
		['New mail', 1682929230123456n, '+02', true],
	]);
	assert.deepEqual(rows[1].actions.actions, [{ id: 'open', label: 'Open' }, { id: 'later', label: 'Later' }]);
	assert.equal(rows[1].body, 'Hi there');
	assert.equal(rows[1].iconId, 'mail-unread');
	assert.equal(rows[1].expireTimeout, 5000);
	assert.match(rows[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	assert.equal(await g.exists(directory + '/log'), false);
	assert.equal(await g.exists(directory + '/log.old.safe-to-delete'), true);
	assert.deepEqual(JSON.parse(g.py('print(json.dumps(c.execute("SELECT app_id,app_name,icon_id,typeof(actions),hex(actions) FROM notifications ORDER BY timestamp").fetchall()))')),
		[['Mail', null, 'mail-unread', 'blob', '6F70656E004F70656E006C61746572004C6174657200'], ['Chat', null, null, 'null', '']]);
	assert.equal((await g.storage().readEntries()).length, 2, 'a restart does not migrate again');
});

test('a partly failed keyfile migration restores the old log and repeats next start', async (t) => {
	const g = await guest(t);
	await g.put(directory + '/log', oldLog + '\n[not a date]\nsummary=lost\n');
	assert.equal((await g.storage().readEntries()).length, 2);
	assert.equal(await g.exists(directory + '/log'), true);
	assert.equal(await g.exists(directory + '/log.migrating'), false);
	// upstream re-inserts the valid groups on every start until all migrate
	assert.equal((await g.storage().readEntries()).length, 4);
});

test('keyfile migration edge cases: parse error, empty file, busy log.migrating', async (t) => {
	const g = await guest(t);
	await g.put(directory + '/log', 'not a keyfile\n');
	assert.deepEqual(await g.storage().readEntries(), []);
	assert.equal(await readFile(g.path(directory + '/log'), 'utf8'), 'not a keyfile\n');
	const empty = await guest(t);
	await empty.put(directory + '/log', '# only a comment\n');
	assert.deepEqual(await empty.storage().readEntries(), []);
	assert.equal(await empty.exists(directory + '/log'), false);
	assert.equal(await empty.exists(directory + '/log.migrating'), false);
	const busy = await guest(t);
	await busy.put(directory + '/log', oldLog);
	await busy.put(directory + '/log.migrating', 'other');
	assert.deepEqual(await busy.storage().readEntries(), []);
	assert.equal(await busy.exists(directory + '/log'), true);
});

test('a corrupt or foreign database is refused without being replaced', async (t) => {
	const g = await guest(t);
	await g.put(file, 'definitely not sqlite, but long enough to read a header');
	const before = await readFile(g.path(file));
	await assert.rejects(g.storage().readEntries(), /Invalid or oversized/);
	await assert.rejects(g.storage().apply({ type: 'write', entry: entry('x', 1n) }));
	assert.deepEqual(await readFile(g.path(file)), before);
});


test('read-only existing history rejects writes before signals without replacing the file', async (t) => {
	for (const target of [file, directory]) {
		const g = await guest(t);
		const initial = g.storage();
		await initial.apply({ type: 'write', entry: entry('a', 1n) });
		await initial.close();
		const before = await readFile(g.path(file));
		await chmod(g.path(target), target === file ? 0o444 : 0o555);
		try {
			const s = g.storage(), signals = [], errors = [];
			const log = new XfceNotifyLog(s, (signal) => signals.push(signal), (error) => errors.push(error));
			assert.deepEqual((await log.read(null, 10)).map(e => e.id), ['a']);
			log.insert({ appId: 'app', summary: 'b', body: '', iconId: null, expireTimeout: 0, actions: { idsAreIconNames: false, actions: [] } });
			log.markRead('a');
			log.clear();
			log.truncate(1000);
			await log.flush();
			assert.deepEqual(signals, []);
			assert.deepEqual(errors.map(e => e.code), Array(3).fill('SQLITE_READONLY'));
			assert.equal((await log.get('a')).isRead, false);
			assert.deepEqual((await log.read(null, 10)).map(e => e.id), ['a']);
			await s.close();
			assert.deepEqual(await readFile(g.path(file)), before);
		} finally { await chmod(g.path(target), target === file ? 0o644 : 0o755); }
	}
});

test('legacy migration uses guest TZif gap and overlap resolution, not host Intl', async (t) => {
	const g = await guest(t);
	await g.put('/usr/share/zoneinfo/America/New_York', zoneBytes('America/New_York'));
	await g.put(directory + '/log', '[2026-03-08T02:30:15.123456]\nsummary=gap\n[2026-11-01T01:30:00]\nsummary=overlap\n[2026-11-01T01:30:00-04:00]\nsummary=explicit\n');
	const rows = await g.storage({ TZ: 'America/New_York' }).readEntries();
	assert.deepEqual(rows.map(r => [r.summary, r.timestamp, r.timezone]), [
		['overlap', BigInt(Date.parse('2026-11-01T06:30:00Z')) * 1000n, 'America/New_York'],
		['explicit', BigInt(Date.parse('2026-11-01T05:30:00Z')) * 1000n, '-04:00'],
		['gap', BigInt(Date.parse('2026-03-08T07:00:00Z')) * 1000n + 123456n, 'America/New_York'],
	]);
});
