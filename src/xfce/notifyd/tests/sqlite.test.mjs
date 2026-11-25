import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rename, stat, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { SqliteLogStorage } from '../sqlite-log.ts';
import createSqlite from '../../../../.parity/notifyd-sqlite/notifyd-sqlite.mjs';

test('SQLite log roundtrip with independently created upstream schema and action blobs', async () => {
	const root = await mkdtemp(resolve('.parity', 'notifyd-sqlite-test-'));
	const path = p => join(root, p);
	const fs = {
		mkdir: (p, recursive) => mkdir(path(p), { recursive }),
		readDir: p => readdir(path(p)),
		readFile: p => readFile(path(p)),
		stat: p => stat(path(p)),
		writeFileAtomic: async (p, bytes) => {
			await writeFile(path(p + '.tmp'), bytes);
			await rename(path(p + '.tmp'), path(p));
		},
	};
	const directory = '/home/user/.cache/xfce4/notifyd';
	const file = directory + '/log.sqlite';
	try {
		await fs.mkdir(directory, true);
		execFileSync('python3', ['-c', `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.executescript("""CREATE TABLE notifications (id TEXT PRIMARY KEY NOT NULL,timestamp INTEGER NOT NULL,tz_identifier TEXT NOT NULL,app_id TEXT,app_name TEXT,icon_id TEXT,summary TEXT,body TEXT,actions BLOB,expire_timeout INTEGER,is_read INTEGER NOT NULL DEFAULT FALSE) STRICT;
CREATE INDEX idx_notifications_timestamp ON notifications(timestamp DESC);
CREATE INDEX idx_notifications_is_read ON notifications(is_read);""")
c.execute("INSERT INTO notifications VALUES(?,?,?,?,?,?,?,?,?,?,?)",("old",1234567890123456,"UTC","test",None,None,"Old","body",b"open\\x00Open\\x00",5000,0))
c.commit()`, path(file)]);
		const mod = await createSqlite();
		const storage = new SqliteLogStorage(fs, mod, { HOME: '/home/user' });
		const [old] = await storage.readEntries();
		assert.equal(old.timestamp, 1234567890123456n);
		assert.deepEqual(old.actions.actions, [{ id: 'open', label: 'Open' }]);
		const entry = { ...old, id: 'new', timestamp: old.timestamp + 1n, summary: "O'Reilly", actions: { idsAreIconNames: false, actions: [{ id: 'a', label: '日本語' }] } };
		assert.equal(await storage.apply({ type: 'write', entry }), true);
		assert.equal(await storage.apply({ type: 'mark-read', id: 'old' }), true);
		const output = execFileSync('python3', ['-c', `import sqlite3,sys,json
c=sqlite3.connect(sys.argv[1])
assert c.execute("PRAGMA integrity_check").fetchone()==("ok",)
print(json.dumps(c.execute("SELECT id,summary,hex(actions),is_read FROM notifications ORDER BY timestamp DESC").fetchall()))`, path(file)], { encoding: 'utf8' });
		assert.deepEqual(JSON.parse(output), [['new', "O'Reilly", '6100E697A5E69CACE8AA9E00', 0], ['old', 'Old', '6F70656E004F70656E00', 1]]);
		const reopened = new SqliteLogStorage(fs, await createSqlite(), { HOME: '/home/user' });
		assert.equal((await reopened.readEntries()).length, 2);
		assert.equal(await reopened.apply({ type: 'truncate', count: 1 }), true);
		assert.deepEqual((await reopened.readEntries()).map(e => e.id), ['new']);
		assert.equal(await reopened.apply({ type: 'truncate', count: 0 }), true);
		assert.deepEqual(await reopened.readEntries(), []);
		await writeFile(path(file + '-journal'), 'active');
		const before = await fs.readFile(file);
		await assert.rejects(reopened.apply({ type: 'write', entry }), /active SQLite journal/);
		assert.deepEqual(await fs.readFile(file), before);
	} finally { await rm(root, { recursive: true, force: true }); }
});
