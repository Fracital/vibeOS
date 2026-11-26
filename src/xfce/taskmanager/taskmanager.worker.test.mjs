import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from './taskmanager.worker.ts';

for (const identifyEnabled of [false, true]) test('shell worker collects virtual processes and validates signal intents (identify '+identifyEnabled+')', async () => {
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
	const picks = [];
	const lookups = [];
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
		search: identifyEnabled ? '?taskmanager-identify=1' : '',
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
			windows: { pickWindow(signal) {
				return new Promise(resolve => {
					picks.push({ signal, resolve });
					signal.addEventListener('abort', () => resolve(0), { once: true });
				});
			} },
			icons: { async lookup(name, size, scale) {
				lookups.push([name,size,scale]);
				return {path:'/icons/'+name+'.png',url:'blob:'+name+'-'+scale,size,scale,symbolic:false};
			}, subscribe() { return () => {}; } },
			processes: {
				async signal(...args) { signals.push(args); },
				async setPriority() { throw Error('unsupported'); },
			},
		},
	});
	try {
		const snapshot = sent.at(-1).payload;
		assert.equal(snapshot.info.cpu, 10);
		assert.equal(snapshot.identifyEnabled, identifyEnabled);
		assert.equal(lookups.some(([name])=>name==='xc_crosshair-symbolic'),identifyEnabled);
		assert.deepEqual(lookups.filter(([name])=>name==='edit-clear'),[['edit-clear',16,1],['edit-clear',16,2]]);
		assert.deepEqual(snapshot.filterClearIcons,[{url:'blob:edit-clear-1',symbolic:false},{url:'blob:edit-clear-2',symbolic:false}]);
		assert.deepEqual(structuredClone(snapshot.filterClearIcons),snapshot.filterClearIcons);
		assert.equal(snapshot.ownerUid, 1000);
		assert.equal(snapshot.rows[0].runtime, 'js');
		assert.equal(snapshot.rows[0].uidName, 'user');
		assert.equal(snapshot.rows[0].rss, 65536);
		const id = snapshot.rows[0].id;
		if (identifyEnabled) {
			await worker.receive({ type: 'identify-window' });
			await worker.receive({ type: 'identify-window' });
			assert.equal(picks.length, 1, 'do not overlap picks');
			picks[0].resolve(11);
			await Promise.resolve();
			assert.deepEqual(sent.at(-1), { type: 'pick-result', payload: 11 });
			await worker.receive({ type: 'identify-window' });
			picks[1].resolve(-10);
			await Promise.resolve();
			assert.deepEqual(sent.at(-1), { type: 'pick-result', payload: -10 });
			await worker.receive({ type: 'identify-window' });
			picks[2].resolve(0);
			await Promise.resolve();
			assert.deepEqual(sent.at(-1), { type: 'pick-result', payload: 0 });
		} else {
			await worker.receive({type:'identify-window'});
			assert.equal(picks.length,0,'disabled intent cannot invoke kernel picker');
		}
		await worker.receive({ type: 'signal', payload: { id, signal: 'kill' } });
		assert.deepEqual(signals, []);
		await worker.receive({ type: 'signal', payload: { id, signal: 'kill', confirmed: true } });
		assert.deepEqual(signals, [[11, 9]]);
		await worker.receive({ type: 'signal', payload: { id: 999, signal: 'stop' } });
		assert.equal(signals.length, 1);
		await worker.receive({ type: 'priority', payload: { id, priority: 0 } });
		assert.deepEqual(sent.at(-1), { type: 'operation-error', payload: { kind: 'priority', pid: 11, error: 'Error: unsupported' } });
		await worker.receive({ type: 'filter', payload: 'nomatch' });
		assert.deepEqual(sent.at(-1).payload.rows, []);
		await worker.receive({ type: 'identify-window' });
		if (identifyEnabled) assert.equal(picks[3].signal.aborted, false);
		else assert.equal(picks.length,0);
	} finally {
		worker.dispose();
	}
	assert.equal(disconnected, true);
	if (identifyEnabled) assert.equal(picks[3].signal.aborted, true);
	else assert.equal(picks.length,0);
});

test('worker rejects disk-only filesystem adapters without virtual proc', async () => {
	const fs = {
		async readFile() { throw Error('ENOENT'); },
		async readDir() { throw Error('ENOENT'); },
	};
	await assert.rejects(createWorker({ id: 'taskmanager', services: { fs }, send() {} }), /ENOENT/);
});
