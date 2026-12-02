// broadway-split.js boot order: a wasm GTK client gets broadwayd and the
// browser connection before its display stream reaches the daemon, and the
// all-JS desktop boot never loads broadwayd.js. Runs the page script with a
// fake daemon and fake workers, without loading wasm.
//   node --test wasm/xfce/broadway-wasm/test-broadway-split.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./www/broadway-split.js', import.meta.url), 'utf8');
const settle = ()=>new Promise((resolve)=>setTimeout(resolve, 0));

// framed: the page is the desktop's hidden session frame (window.parent is
// another window); search: the page's own query
function setup({ framed = true, search = '' } = {}) {
	const events = [];
	const workers = [];
	let releaseDaemon;
	const daemonGate = new Promise((resolve)=>{ releaseDaemon = resolve; });
	class Worker {
		constructor(url) {
			this.url = url;
			this.messages = [];
			workers.push(this);
		}
		postMessage(message) { this.messages.push(message); }
		emit(data) { this.onmessage({ data }); }
		terminate() {}
	}
	let nextClient = 1;
	const daemon = {
		_broadway_wasm_init() { events.push('daemon-init'); },
		_broadway_wasm_daemon_client_open() { events.push('client-open'); return nextClient++; },
		_broadway_wasm_daemon_client_write(id) { events.push(`client-write ${id}`); return 0; },
		_broadway_wasm_daemon_client_read() { return 0; },
		_broadway_wasm_daemon_client_close() {},
		_broadway_wasm_browser_connect() { events.push('browser-connect'); return 0; }
	};
	const window = {
		vibeosBroadway: {
			record: (line)=>events.push(`log ${line}`),
			scratch: ()=>(bytes)=>bytes.length,
			readAll: ()=>({ bytes: new Uint8Array(0), closed: false }),
			loadScript: async (name)=>{ events.push(`load ${name}`); },
			startBroadwayJs: async (transport)=>{ transport.connect({ deliver() {} }); }
		},
		vibeosSplitNoApps: true,
		vibeosSplitReady: ()=>events.push('split-ready'),
		createBroadwayDaemon: async ()=>{ await daemonGate; return daemon; }
	};
	window.parent = framed ? {} : window;
	runInNewContext(source, { window, Worker, URLSearchParams, location: { search }, crossOriginIsolated: true });
	return { window, events, workers, releaseDaemon };
}

const loads = (events)=>events.filter((e)=>e === 'load broadwayd.js').length;

test('the all-JS desktop boot does not load broadwayd', async ()=>{
	const { events, releaseDaemon } = setup();
	releaseDaemon();
	await settle();
	assert.equal(loads(events), 0);
	assert.ok(events.includes('split-ready'));
});

test('a deferred spawn returns its worker at once and connects after broadwayd and broadway.js', async ()=>{
	const { window, events, workers, releaseDaemon } = setup();
	const client = window.vibeosSpawn('xfce4-terminal[102]', [], { worker: 'proc-worker.js', init: { env: {} } });
	assert.equal(typeof client.then, 'undefined', 'vibeosSpawn must not return a Promise');
	assert.equal(client.worker, workers[0]);
	assert.equal(client.worker.url, 'proc-worker.js');
	await settle();
	assert.equal(loads(events), 1);
	// the client connects while broadwayd is still loading
	client.worker.emit({ type: 'open', stream: 0, memory: { buffer: new ArrayBuffer(8) } });
	client.worker.emit({ type: 'data', stream: 0, bytes: new Uint8Array([1, 2]).buffer });
	assert.ok(!events.includes('client-open'));
	releaseDaemon();
	await settle();
	await settle();
	const order = ['daemon-init', 'browser-connect', 'client-open', 'client-write 1'].map((e)=>events.indexOf(e));
	assert.ok(order.every((at)=>at >= 0), `missing step: ${JSON.stringify(events)}`);
	assert.deepEqual([...order].sort((a, b)=>a - b), order, `out of order: ${JSON.stringify(events)}`);
	// a later spawn goes straight to the daemon
	assert.notEqual(window.vibeosSpawn, undefined);
	const second = window.vibeosSpawn('mousepad[103]', [], { worker: 'proc-worker.js', init: { env: {} } });
	second.worker.emit({ type: 'open', stream: 0, memory: { buffer: new ArrayBuffer(8) } });
	assert.equal(events.filter((e)=>e === 'client-open').length, 2);
	assert.equal(loads(events), 1);
});

test('a client that is not a display message is not held', async ()=>{
	const seen = [];
	const { window } = setup();
	const client = window.vibeosSpawn('xfce4-terminal[102]', [], { worker: 'proc-worker.js', init: { env: {} }, onMessage: (msg)=>seen.push(msg.type) });
	client.worker.emit({ type: 'syscall' });
	assert.deepEqual(seen, ['syscall']);
});

for(const [label, options] of [
	['wm=1 (a wasm GTK program is reachable from the desktop)', { search: '?wm=1' }],
	['native-terminal=0', { search: '?native-terminal=0' }],
	['a standalone page (the session smoke)', { framed: false, search: '?apps=xfce4-terminal' }]
]) {
	test(`${label} starts broadwayd before the page reports ready`, async ()=>{
		const { events, releaseDaemon } = setup(options);
		assert.equal(loads(events), 1);
		assert.ok(!events.includes('split-ready'), 'ready before broadwayd');
		releaseDaemon();
		await settle();
		await settle();
		assert.ok(events.indexOf('browser-connect') >= 0 && events.indexOf('browser-connect') < events.indexOf('split-ready'), JSON.stringify(events));
	});
}
