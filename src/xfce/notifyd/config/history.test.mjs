import test from 'node:test';
import assert from 'node:assert/strict';
import { NotifyLogClient, LogViewerModel, LogSelection, decodeEntry, relativeTimestamp } from './history.ts';

const entry = (id, read = false) => [String(id), BigInt(id) * 1000000n, 'UTC', 'app', 'App', '', 'Summary', 'Body', [['button', 'Button']], 5000, read];
test('history viewer pages 100 rows, reacts to log signals and uses real D-Bus signatures', async () => {
	let rows = Array.from({ length: 101 }, (_, i) => entry(101 - i)), signal;
	const calls = [];
	const bus = {
		call: async (dest, path, iface, member, sig, args) => {
			assert.equal(dest, 'org.xfce.Notifyd');
			assert.equal(path, '/org/xfce/Notifyd');
			assert.equal(iface, 'org.xfce.Notifyd.Log');
			calls.push([member, sig, args]);
			if (member === 'List') return [rows.slice(args[0] ? rows.findIndex(row => row[0] === args[0]) + 1 : 0).slice(0, args[1])];
			if (member === 'Get') return [rows.find(row => row[0] === args[0])];
			if (member === 'HasUnread') return [rows.some(row => !row[10])];
			if (member === 'GetAppIdCounts') return [[['app', rows.length]]];
			return [];
		},
		subscribe: (match, cb) => { signal = cb; return () => { signal = undefined; }; },
	};
	const client = new NotifyLogClient(bus);
	const errors = [];
	const model = new LogViewerModel(client, () => {}, e => errors.push(e));
	await model.refresh();
	assert.equal(model.entries.length, 100);
	assert.equal(model.exhausted, false);
	await model.more();
	assert.equal(model.entries.length, 101);
	assert.equal(model.exhausted, true);
	rows.unshift(entry(102));
	signal({ member: 'RowAdded', args: ['102'] });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(model.entries[0].id, '102');
	rows[0] = entry(102, true);
	signal({ member: 'RowChanged', args: ['102'] });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(model.entries[0].isRead, true);
	rows = rows.filter(row => row[0] !== '101');
	signal({ member: 'RowDeleted', args: ['101'] });
	await new Promise(resolve => setImmediate(resolve));
	assert.ok(!model.entries.some(row => row.id === '101'));
	rows = rows.slice(0, 5);
	signal({ member: 'Truncated', args: [5] });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(model.entries.length, 5);
	assert.equal((await client.counts()).get('app'), 5);
	await client.markRead(['102']); await client.markAllRead(); await client.delete(['102']); await client.clear();
	assert.deepEqual(calls.slice(-4), [['MarkRead', 'as', [['102']]], ['MarkAllRead', '', []], ['Delete', 'as', [['102']]], ['Clear', '', []]]);
	signal({ member: 'Cleared', args: [] });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(model.entries.length, 0);
	assert.equal(model.hasUnread, false);
	await model.dispose();
	assert.equal(signal, undefined);
	assert.deepEqual(errors, []);
});

test('selection follows upstream plain, control, shift and context click logic', () => {
	const selection = new LogSelection(), ids = ['a', 'b', 'c', 'd', 'e'];
	selection.click(ids, 'b', false, false);
	selection.click(ids, 'd', false, true);
	assert.deepEqual([...selection.selected], ['b', 'c', 'd']);
	selection.click(ids, 'c', true, false);
	assert.deepEqual([...selection.selected], ['b', 'd']);
	selection.click(ids, 'd', false, false, true);
	assert.deepEqual([...selection.selected], ['b', 'd']);
	selection.click(ids, 'e', false, false, true);
	assert.deepEqual([...selection.selected], ['e']);
	selection.prune(ids.slice(0, 4));
	assert.equal(selection.selected.size, 0);
});

test('history tuple type checking and relative timestamp boundaries', () => {
	assert.equal(decodeEntry(entry(1)).timestamp, 1000000n);
	assert.throws(() => decodeEntry(['wrong']), /Invalid log entry/);
	const now = 800000000000n;
	for (const [seconds, expected] of [[0, 'Now'], [1, '1 second ago'], [59, '59 seconds ago'], [60, '1 minute ago'],
		[3600, '1 hour ago'], [86400, '1 day ago'], [604800, undefined]]) {
		assert.equal(relativeTimestamp(now - BigInt(seconds) * 1000000n, now), expected);
	}
});
