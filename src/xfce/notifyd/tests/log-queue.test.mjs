// org.xfce.Notifyd.Log over XfceNotifyLog: signal timing and order, reads
// after queued writes, and the reply and error shapes of
// xfce-notify-daemon-log.c, on the real SQLite storage where it matters.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rename, stat, rm, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { SqliteLogStorage } from '../sqlite-log.ts';
import { XfceNotifyLog, realTimeClock } from '../xfce-notify-log.ts';
import { exportLog, emitLogSignal } from '../xfce-notify-daemon-log.ts';
import createSqlite from '../../../../.parity/notifyd-sqlite/notifyd-sqlite.mjs';

const directory = '/home/user/.cache/xfce4/notifyd';

async function fixture(t, env = {}) {
	const root = await mkdtemp(resolve('.parity', 'notifyd-log-queue-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = (p) => join(root, p);
	const fs = {
		mkdir: (p, recursive) => mkdir(path(p), { recursive }),
		readDir: (p) => readdir(path(p)),
		readFile: (p) => readFile(path(p)),
		stat: (p) => stat(path(p)),
		unlink: (p) => unlink(path(p)),
		rename: (from, to) => rename(path(from), path(to)),
		writeFileAtomic: async (p, bytes) => {
			await writeFile(path(p + '.tmp'), bytes);
			await rename(path(p + '.tmp'), path(p));
		},
	};
	const storage = new SqliteLogStorage(fs, await createSqlite(), { HOME: '/home/user', ...env });
	// port.ts validates the history before the worker starts.
	await storage.readEntries();
	const events = [];
	const errors = [];
	const bus = {
		objects: new Map(),
		exportObject: (p, iface, handlers, options) => { bus.objects.set(iface, { handlers, options }); return () => {}; },
		emitSignal: (p, iface, member, signature, values) => events.push([member, ...values]),
	};
	const log = new XfceNotifyLog(storage, (s) => emitLogSignal(bus, s), (e) => errors.push(e));
	exportLog(bus, log);
	const call = (method, ...args) => bus.objects.get('org.xfce.Notifyd.Log').handlers[method](args);
	const py = (script) => execFileSync('python3', ['-I', '-c', 'import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1])\n' + script, path(directory + '/log.sqlite')], { encoding: 'utf8' });
	return { log, storage, events, errors, call, py, fs, path };
}

const entry = (summary) => ({ appId: 'diff-app', summary, body: '', iconId: null, expireTimeout: 0, actions: { idsAreIconNames: false, actions: [] } });
// a later D-Bus message: the next macrotask after the previous reply.
const nextMessage = () => new Promise((r) => setTimeout(r, 0));

// the daemon's logInsert with log-max-size-enabled and log-max-size=1000
function notify(log, summary) {
	const id = log.insert(entry(summary));
	log.truncate(1000);
	return id;
}

test('RowAdded and Truncated follow each Notify before the effects of later calls', async (t) => {
	const f = await fixture(t);
	const first = notify(f.log, 'First');
	assert.deepEqual(f.events, [], 'signals follow the method reply, like g_idle_add');
	await nextMessage();
	const replaced = notify(f.log, 'First updated');
	await nextMessage();
	f.events.push(['NotificationClosed', 1, 3]);
	const unknown = notify(f.log, 'Replace unknown');
	await nextMessage();
	f.events.push(['NotificationClosed', 777, 3]);
	assert.deepEqual(f.events, [
		['RowAdded', first], ['Truncated', 1000], ['RowAdded', replaced], ['Truncated', 1000],
		['NotificationClosed', 1, 3], ['RowAdded', unknown], ['Truncated', 1000], ['NotificationClosed', 777, 3],
	]);
	await f.log.dispose();
	assert.equal(JSON.parse(f.py('print(json.dumps(c.execute("SELECT count(*) FROM notifications").fetchone()[0]))')), 3);
	assert.deepEqual(f.errors, []);
});

test('MarkAllRead emits nothing and reads see every earlier write', async (t) => {
	const f = await fixture(t);
	for (const s of ['a', 'b', 'c', 'd']) notify(f.log, s);
	await nextMessage();
	f.events.length = 0;
	// replies are not awaited between calls: the queue order alone decides
	f.call('MarkAllRead');
	assert.deepEqual(await f.call('HasUnread'), [false]);
	f.call('Truncate', 2);
	f.call('MarkAllRead');
	f.call('Clear');
	assert.deepEqual(await f.call('List', '', 20, false), [[]]);
	assert.deepEqual(f.events, [['Truncated', 2], ['Cleared']]);
	await f.log.dispose();
	assert.deepEqual(f.errors, []);
});

test('new rows use the GLib local zone: an unloadable TZ is stored and listed as UTC', async (t) => {
	const f = await fixture(t, { TZ: 'America/New_York' });
	notify(f.log, 'zoned');
	const [[row]] = await f.call('List', '', 1, false);
	assert.equal(row[2], 'UTC');
	await f.log.dispose();
	assert.deepEqual(JSON.parse(f.py('print(json.dumps(c.execute("SELECT tz_identifier FROM notifications").fetchall()))')), [['UTC']]);
});

test('Log replies: entry tuple order, paging, counts, empty ids and GIO error names', async (t) => {
	const f = await fixture(t);
	const ids = [];
	for (const s of ['one', 'two', 'three']) {
		ids.push(notify(f.log, s));
		await new Promise((r) => setTimeout(r, 2));
	}
	const [entryTuple] = await f.call('Get', ids[2]);
	assert.equal(entryTuple.length, 11);
	assert.deepEqual([entryTuple[0], typeof entryTuple[1], entryTuple[2], entryTuple[3], entryTuple[4], entryTuple[5], entryTuple[6], entryTuple[7], entryTuple[8], entryTuple[9], entryTuple[10]],
		[ids[2], 'bigint', 'UTC', 'diff-app', '', '', 'three', '', [], 0, false]);
	assert.deepEqual((await f.call('List', ids[2], 1, false))[0].map((e) => e[0]), [ids[1]]);
	assert.deepEqual((await f.call('List', 'no-such-id', 5, false))[0], []);
	assert.deepEqual((await f.call('List', '', 0, false))[0], []);
	f.call('MarkRead', ['', ids[0]]);
	f.call('Delete', ['']);
	assert.deepEqual((await f.call('List', '', 5, true))[0].map((e) => e[0]), [ids[2], ids[1]]);
	assert.deepEqual(await f.call('GetAppIdCounts'), [[['diff-app', 3]]]);
	await assert.rejects(f.call('Get', 'missing'), (e) => e.dbusName === 'org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code1' && e.message === 'Log entry not found');
	assert.deepEqual(f.events.filter(([m]) => m === 'RowChanged' || m === 'RowDeleted'), [['RowChanged', ids[0]]]);
	await f.log.dispose();
	const bus = { objects: new Map(), exportObject: (p, iface, handlers) => { bus.objects.set(iface, handlers); return () => {}; } };
	exportLog(bus);
	for (const [method, args] of [['Get', ['x']], ['List', ['', 1, false]], ['HasUnread', []], ['GetAppIdCounts', []], ['MarkRead', [['x']]], ['MarkAllRead', []], ['Delete', [['x']]], ['Truncate', [1]], ['Clear', []]]) {
		await assert.rejects(async () => bus.objects.get('org.xfce.Notifyd.Log')[method](args),
			(e) => e.dbusName === 'org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code0' && e.message === 'Log is unavailable', method);
	}
});

test('storage read errors give the empty upstream results instead of D-Bus errors', async () => {
	const errors = [];
	const broken = async () => { throw Error('disk image is malformed'); };
	const log = new XfceNotifyLog({ readEntries: broken, apply: broken, get: broken, read: broken, hasUnread: broken, appIdCounts: broken },
		() => {}, (e) => errors.push(e));
	assert.equal(await log.get('x'), undefined);
	assert.deepEqual(await log.read(null, 5), []);
	assert.equal(await log.hasUnreadMessages(), false);
	assert.deepEqual(await log.getAppIdCounts(), []);
	assert.equal(errors.length, 4);
});

test('the real-time clock keeps microsecond-distinct timestamps within a millisecond', () => {
	const clock = realTimeClock();
	const values = Array.from({ length: 50 }, clock);
	for (let i = 1; i < values.length; ++i) assert.ok(values[i] > values[i - 1]);
	assert.ok(values[49] - BigInt(Date.now()) * 1000n < 1000n);
});
