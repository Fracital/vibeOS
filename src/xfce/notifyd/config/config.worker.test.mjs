import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfigWorker } from './config.worker.ts';

test('settings worker uses guest xfconf and log bus, reacts to property signals, cleans up', async () => {
	const values = new Map([['/log-max-size-enabled', true], ['/theme', 'Default'], ['/applications/known_applications', ['demo']]]);
	const writes = [], calls = [], messages = [], subscriptions = new Set();
	let change;
	const channel = {
		getProperty: async (path, fallback) => values.get(path) ?? fallback,
		hasProperty: async path => values.has(path),
		setProperty: async (path, value, signature) => { values.set(path, value); writes.push([path, value, signature]); change?.(channel, path, value); },
		resetProperty: async path => values.delete(path),
		prefetch: async () => {},
		connect: (_, cb) => { change = cb; return 42; },
		disconnect: id => { assert.equal(id, 42); change = undefined; },
	};
	const bus = {
		async call(destination, path, iface, method, signature, args) {
			calls.push([destination, method, signature, args]);
			switch (method) {
				case 'NameHasOwner': return [true];
				case 'GetCapabilities': return [['body', 'sound']];
				case 'GetAppIdCounts': return [[['demo', 3]]];
				case 'List': return [[['id', 1000000n, 'UTC', 'demo', 'Demo', '', 'Title', 'Body', [], -1, false]]];
				case 'HasUnread': return [true];
				case 'Notify': return [7];
				default: return [];
			}
		},
		subscribe(match, cb) { subscriptions.add(cb); return () => subscriptions.delete(cb); },
	};
	let appUnsubscribed = false;
	const worker = await createConfigWorker({ id: 'config', send: (type, payload) => messages.push([type, structuredClone(payload)]),
		services: { bus, xfconf: { channel: name => { assert.equal(name, 'xfce4-notifyd'); return channel; } },
			fs: { readDir: async () => [], stat: async () => ({ directory: false }) }, env: {},
			garcon: { listApplications: async () => [{ id: 'demo.desktop', name: 'Demo', icon: 'demo' }], subscribe: () => () => { appUnsubscribed = true; } },
			icons: { lookup: async () => ({ url: 'blob:demo' }) }, launcher: { openUri: async () => {} } } });
	await worker.receive({ type: 'ready' });
	assert.deepEqual(messages.find(([type]) => type === 'daemon')[1], { running: true, sound: true });
	assert.equal(messages.find(([type]) => type === 'applications')[1][0].count, 3);
	assert.equal(messages.filter(([type]) => type === 'history').at(-1)[1].entries[0].timestamp, 1000000n);
	await worker.receive({ type: 'set-property', payload: { path: '/theme', value: 'Smoke' } });
	await worker.receive({ type: 'application-toggle', payload: { id: 'demo', toggle: 'mute', active: true } });
	await worker.receive({ type: 'history-read', payload: { ids: ['id'] } });
	assert.deepEqual(writes[0], ['/theme', 'Smoke', 's']);
	assert.ok(writes.some(([path, value, sig]) => path === '/applications/muted_applications' && value[0] === 'demo' && sig === 'av'));
	assert.ok(calls.some(([, method]) => method === 'Notify'));
	assert.ok(calls.some(([, method, sig, args]) => method === 'MarkRead' && sig === 'as' && args[0][0] === 'id'));
	assert.ok(!messages.some(([type]) => type === 'config-error'));
	await worker.dispose();
	assert.equal(change, undefined);
	assert.equal(subscriptions.size, 0);
	assert.equal(appUnsubscribed, true);
});
