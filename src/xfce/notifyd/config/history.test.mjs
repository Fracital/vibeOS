import test from 'node:test';
import assert from 'node:assert/strict';
import { NotifyLogClient, LogViewerModel, LogSelection, decodeEntry, relativeTimestamp, logTooltipMarkup } from './history.ts';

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
	// xfce_notify_log_viewer_log_truncated keeps rows 0..n_kept inclusive.
	assert.equal(model.entries.length, 6);
	assert.equal(model.canClear, true);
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

test('log toolbar sensitivity, populate without a loading row and partial failures follow the C viewer', async () => {
	let rows = [entry(3), entry(2, true)], signal, failList = false, failGet = new Set();
	const bus = {
		call: async (dest, path, iface, member, sig, args) => {
			if (member === 'List') { if (failList) throw Error('list failed'); return [rows.slice(0, args[1])]; }
			if (member === 'Get') { if (failGet.has(args[0])) throw Error('get failed'); return [rows.find(row => row[0] === args[0])]; }
			if (member === 'HasUnread') return [rows.some(row => !row[10])];
			return [];
		},
		subscribe: (match, cb) => { signal = cb; return () => {}; },
	};
	const states = [], errors = [];
	const model = new LogViewerModel(new NotifyLogClient(bus), () => states.push({ loading: model.loading, canClear: model.canClear, n: model.entries.length }), e => errors.push(e));
	await model.refresh();
	assert.ok(states.every(state => !state.loading), 'populate never shows the edge-reached loading row');
	assert.deepEqual(states.at(-1), { loading: false, canClear: true, n: 2 });
	assert.equal(model.hasUnread, true);
	const flush = () => new Promise(resolve => setImmediate(resolve));
	rows = rows.filter(row => row[0] !== '3'); signal({ member: 'RowDeleted', args: ['3'] }); await flush();
	rows = []; signal({ member: 'RowDeleted', args: ['2'] }); await flush();
	assert.equal(model.entries.length, 0);
	assert.equal(model.canClear, true, 'RowDeleted leaves Clear sensitive');
	signal({ member: 'Truncated', args: [0] }); await flush();
	assert.equal(model.canClear, false);
	rows = [entry(4)]; signal({ member: 'RowAdded', args: ['4'] }); await flush();
	assert.equal(model.canClear, true); assert.equal(model.hasUnread, true);
	rows = [entry(5), entry(4)]; failGet.add('5'); failList = true;
	signal({ member: 'RowChanged', args: [''] }); await flush();
	assert.equal(errors.length, 0, 'no row 5 in the viewer yet');
	failGet = new Set(['4']); signal({ member: 'RowChanged', args: [''] }); await flush();
	assert.equal(errors.length, 1);
	await model.refresh();
	assert.equal(model.entries.length, 0); assert.equal(model.canClear, false);
	assert.equal(model.hasUnread, true, 'HasUnread still applies when List fails');
	assert.equal(errors.length, 2);
	signal({ member: 'Cleared', args: [] }); await flush();
	assert.equal(model.canClear, false); assert.equal(model.hasUnread, false);
	await model.dispose();
});

test('log row tooltip uses notify_log_format_tooltip branches', () => {
	assert.equal(logTooltipMarkup('App', 'Fri', '<b>x</b>'), '<b>App</b> - Fri\n<b>x</b>');
	assert.equal(logTooltipMarkup('App', 'Fri', null), '<b>App</b> - Fri');
	assert.equal(logTooltipMarkup('App', null, null), '<b>App</b>\n(null)');
	assert.equal(logTooltipMarkup('App', null, 'b'), '<b>App</b>');
});

// main.c: the log proxy has a 1500 ms timeout. A stalled List must not
// prevent HasUnread or a later refresh, and a late reply must be ignored.
test('log proxy times out stalled calls without accepting late replies', async () => {
	let resolveLate, calls = 0;
	const client = new NotifyLogClient({
		call: async (_dest, _path, _iface, member) => {
			if (member === 'HasUnread') return [true];
			if (++calls === 1) return new Promise(resolve => { resolveLate = resolve; });
			return [[entry(2)]];
		},
		subscribe: () => () => {},
	});
	const errors = [];
	const model = new LogViewerModel(client, () => {}, e => errors.push(e));
	await model.refresh();
	assert.deepEqual(errors.map(e => e.message), ['Timeout was reached']);
	assert.equal(model.hasUnread, true);
	assert.deepEqual(model.entries, []);
	await model.refresh();
	resolveLate([[entry(1)]]);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(model.entries.map(row => row.id), ['2']);
	await model.dispose();
});

test('history paging keeps upstream last List cursor through row signals and repeated edges', async () => {
	let signal, rows = [entry(3), entry(2)], pending;
	const calls = [];
	const bus = {
		call: async (_dest, _path, _iface, member, _sig, args) => {
			if (member === 'List') {
				calls.push(args[0]);
				if (!args[0]) return [rows];
				if (pending) await pending;
				return [[]];
			}
			if (member === 'Get') return [entry(4)];
			if (member === 'HasUnread') return [true];
			return [];
		},
		subscribe: (_match, cb) => { signal = cb; return () => {}; },
	};
	const model = new LogViewerModel(new NotifyLogClient(bus), () => {}, assert.fail);
	await model.refresh();
	assert.equal(model.exhausted, true);
	signal({ member: 'RowDeleted', args: ['2'] });
	signal({ member: 'RowAdded', args: ['4'] });
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(model.entries.map(e => e.id), ['4', '3']);
	let release;
	pending = new Promise(resolve => { release = resolve; });
	const first = model.more(), duplicate = model.more();
	await duplicate;
	release();
	await first;
	await model.more();
	assert.deepEqual(calls, ['', '2', '2']);
	signal({ member: 'Cleared', args: [] });
	await new Promise(resolve => setImmediate(resolve));
	await model.more();
	assert.deepEqual(calls, ['', '2', '2', '2']);
	rows = [entry(1)];
	await model.refresh();
	await model.more();
	assert.deepEqual(calls.slice(-2), ['', '1']);
	await model.dispose();
});

test('relative display follows gint narrowing for very old entries', () => {
	const elapsed = 2147483648n * 1000000n;
	assert.equal(relativeTimestamp(0n, elapsed), '-2147483648 seconds ago');
	assert.equal(relativeTimestamp(0n, 4294967296n * 1000000n), 'Now');
});
