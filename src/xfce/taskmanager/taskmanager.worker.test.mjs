import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from './taskmanager.worker.ts';

test('shell worker collects virtual processes and validates signal intents', async () => {
	const encoder = new TextEncoder();
	const files = new Map([
		['/etc/passwd', 'user:x:1000:1000::/home/user:/bin/sh\n'],
		['/proc/self/status', 'Uid: 999 999 999 999\n'],
		['/proc/meminfo', 'MemTotal: 1024 kB\nMemAvailable: 512 kB\n'],
		['/proc/stat', 'cpu  100 0 0 900\ncpu0 100 0 0 900\n'],
		['/proc/11/stat', '11 (task) S 1 1 1 0 -1 0 0 0 0 0 10 0 0 0 20 0 1 0 1 65536 1 0\n'],
		['/proc/11/status', 'Uid: 1000 1000 1000 1000\nVibeosRuntime:\tjs\n'],
		['/proc/11/cmdline', 'task\0'],
	]);
	const sent = [];
	const signals = [];
	let disconnected = false;
	const channel = {
		async prefetch() {},
		async getProperty() {},
		async setProperty() {},
		async resetProperty() {},
		connect() { return 1; },
		disconnect() { disconnected = true; },
	};
	const worker = await createWorker({
		id: 'taskmanager',
		pid: 11,
		send(type, payload) { sent.push({ type, payload }); },
		services: {
			fs: {
				async readFile(path) {
					if (!files.has(path)) throw Error('ENOENT');
					return encoder.encode(files.get(path));
				},
				async readDir() { return ['11']; },
			},
			xfconf: { channel: () => channel },
			icons: { async lookup() {}, subscribe() { return () => {}; } },
			processes: {
				async signal(...args) { signals.push(args); },
				async setPriority() { throw Error('unsupported'); },
			},
		},
	});
	try {
		const snapshot = sent.at(-1).payload;
		assert.equal(snapshot.info.cpu, 10);
		assert.equal(snapshot.ownerUid, 1000);
		assert.equal(snapshot.rows[0].runtime, 'js');
		assert.equal(snapshot.rows[0].uidName, 'user');
		assert.equal(snapshot.rows[0].rss, 65536);
		const id = snapshot.rows[0].id;
		await worker.receive({ type: 'signal', payload: { id, signal: 'kill' } });
		assert.deepEqual(signals, []);
		await worker.receive({ type: 'signal', payload: { id, signal: 'kill', confirmed: true } });
		assert.deepEqual(signals, [[11, 9]]);
		await worker.receive({ type: 'signal', payload: { id: 999, signal: 'stop' } });
		assert.equal(signals.length, 1);
		await worker.receive({ type: 'priority', payload: { id, priority: 0 } });
		assert.equal(sent.at(-1).type, 'error');
		await worker.receive({ type: 'filter', payload: 'nomatch' });
		assert.deepEqual(sent.at(-1).payload.rows, []);
	} finally {
		worker.dispose();
	}
	assert.equal(disconnected, true);
});

test('worker rejects disk-only filesystem adapters without virtual proc', async () => {
	const fs = {
		async readFile() { throw Error('ENOENT'); },
		async readDir() { throw Error('ENOENT'); },
	};
	await assert.rejects(createWorker({ id: 'taskmanager', services: { fs }, send() {} }), /ENOENT/);
});
