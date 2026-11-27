import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from './taskmanager.worker.ts';
import { toolbarIconUrl } from './toolbar-icons.ts';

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
	const lookupOptions = [];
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
			icons: { async lookup(name, size, scale, options) {
				lookups.push([name,size,scale]);
				lookupOptions.push([name,scale,options]);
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
		assert.deepEqual(lookups.filter(([name])=>name==='preferences-system-symbolic'),[['preferences-system-symbolic',16,1],['preferences-system-symbolic',16,2]]);
		assert.deepEqual(lookupOptions.filter(([name])=>name==='preferences-system-symbolic'),[['preferences-system-symbolic',1,{symbolic:true}],['preferences-system-symbolic',2,{symbolic:true}]]);
		assert.deepEqual(lookups.filter(([name])=>name==='xc_crosshair-symbolic'),identifyEnabled?[['xc_crosshair-symbolic',16,1],['xc_crosshair-symbolic',16,2]]:[]);
		assert.deepEqual(snapshot.settingsIconUrls,['blob:preferences-system-symbolic-1','blob:preferences-system-symbolic-2']);
		assert.deepEqual(snapshot.identifyIconUrls,identifyEnabled?['blob:xc_crosshair-symbolic-1','blob:xc_crosshair-symbolic-2']:[undefined,undefined]);
		assert.deepEqual(structuredClone(snapshot.settingsIconUrls),snapshot.settingsIconUrls);
		assert.deepEqual(structuredClone(snapshot.identifyIconUrls),snapshot.identifyIconUrls);
		assert.equal(toolbarIconUrl(snapshot.settingsIconUrls,1),'blob:preferences-system-symbolic-1');
		assert.equal(toolbarIconUrl(snapshot.settingsIconUrls,2),'blob:preferences-system-symbolic-2');
		assert.deepEqual(lookups.filter(([name])=>name==='edit-clear'),[['edit-clear',16,1],['edit-clear',16,2]]);
		assert.deepEqual(snapshot.filterClearIcons,[{url:'blob:edit-clear-1',symbolic:false},{url:'blob:edit-clear-2',symbolic:false}]);
		assert.deepEqual(structuredClone(snapshot.filterClearIcons),snapshot.filterClearIcons);
		assert.equal(snapshot.ownerUid, 1000);
		assert.equal(snapshot.rows[0].runtime, 'js');
		assert.equal(snapshot.rows[0].uidName, 'user');
		assert.equal(snapshot.rows[0].rss, 65536);
		const id = snapshot.rows[0].id;
        files.set('/proc/11/status','Uid: 1000 1000 1000 1000\nState:\tT (stopped)\nVibeosRuntime:\tjs\n');
        await worker.receive({type:'menu-state',payload:{id,request:42}});
        assert.deepEqual(sent.at(-1),{type:'menu-state',payload:{id,request:42,stopped:true}});
        await worker.receive({type:'menu-state',payload:{id:999,request:43}});
        assert.equal(sent.at(-1).payload.request,42);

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

test('toolbar icon selection prefers the device-scale source and falls back only when it is absent', () => {
	assert.equal(toolbarIconUrl(['one','two'],1),'one');
	assert.equal(toolbarIconUrl(['one','two'],2),'two');
	assert.equal(toolbarIconUrl(['one',undefined],2),'one');
	assert.equal(toolbarIconUrl(undefined,2),undefined);
	assert.equal(toolbarIconUrl([undefined,undefined],2),undefined);
});
