// Exercise proc-worker's three independent transports without loading wasm,
// and the kernel's injected page Worker and shell brokers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { ProcKernel } from '../www/proc-kernel.mjs';

const source = readFileSync(new URL('../www/proc-worker.js', import.meta.url), 'utf8');

function processWorker(direct) {
	const messages = { page: [], display: [], kernel: [] };
	const port = (name)=>({
		postMessage(msg, transfer) {
			messages[name].push({ msg, transfer });
		},
		close() { this.closed = true; }
	});
	const displayPort = direct ? port('display') : null;
	const kernelPort = direct ? port('kernel') : null;
	let config;
	let threadPost;
	let threadError;
	const self = {
		location: { href: 'https://example.test/native/session/proc-worker.js' },
		Factory(options) {
			config = options;
			return Promise.resolve();
		},
		vibeosPageThreads(post) {
			threadPost = post;
			return (msg)=>{ threadError = msg; };
		}
	};
	runInNewContext(source, {
		self, URL, Uint8Array, TextEncoder, TextDecoder, setTimeout,
		importScripts() {},
		postMessage(msg, transfer) { messages.page.push({ msg, transfer }); }
	});
	self.onmessage({ data: {
		script: 'program.js', factory: 'Factory', pid: 10, ppid: 0, pgid: 10,
		sid: 10, argv: ['program'], env: {}, cwd: '/', pthreadUrl: 'pthread-port.js',
		displayPort, kernelPort
	} });
	return {
		config, self, displayPort, kernelPort, messages,
		threadPost: (msg, transfer)=>threadPost(msg, transfer),
		threadError: ()=>threadError
	};
}

for(const direct of [false, true])test(`process messages: ${direct ? 'direct ports' : 'legacy page relay'}`, ()=>{
	const { config, self, displayPort, kernelPort, messages, threadPost, threadError } = processWorker(direct);
	const bytes = new Uint8Array([1, 2, 3]);
	const req = { op: 2, token: 7, bytes };
	config.vibeosProc.k(req);
	config.iceWasm.listen('/tmp/ice', 4);
	config.dbusWasm.connect('session', 1, 4);
	config.nativeShell.subscribe();
	config.broadwayHost.open(0, 0, 0, 0, null);
	config.broadwayHost.send(0, bytes);
	const selection = { type: 'selection-claim', owner: 1, data: { bytes } };
	config.broadwayHost.selection(selection);
	threadPost({ type: 'pthread-worker', id: 1 }, []);
	config.print('stdout');
	config.printErr('stderr');
	config.onExit(3);
	const kernel = direct ? messages.kernel : messages.page;
	const display = direct ? messages.display : messages.page;
	assert.deepEqual(kernel.filter(e=>[
		'k', 'ice-listen', 'dbus-connect', 'native-shell-subscribe', 'pthread-worker', 'output', 'proc-exit'
	].includes(e.msg.type)).map(e=>e.msg.type), ['k', 'ice-listen', 'dbus-connect', 'native-shell-subscribe', 'pthread-worker', 'output', 'output', 'proc-exit']);
	assert.equal(kernel.find(e=>e.msg.type === 'k').transfer[0], bytes.buffer);
	assert.deepEqual(display.filter(e=>['open', 'data'].includes(e.msg.type)).map(e=>e.msg.type), ['open', 'data']);
	assert.equal(display.find(e=>e.msg.type === 'data').transfer[0], bytes.buffer);
	assert.equal(messages.page.find(e=>e.msg.type === 'selection-claim').msg, selection);
	const error = { type: 'pthread-error', id: 1, message: 'test' };
	(direct ? kernelPort : self).onmessage({ data: error });
	assert.equal(threadError(), error);
	if(direct) {
		assert.deepEqual(messages.page.map(e=>e.msg.type), ['selection-claim']);
		assert.equal(display.at(-1).msg.type, 'exit');
		assert.ok(displayPort.closed && kernelPort.closed);
	} else {
		assert.equal(messages.kernel.length + messages.display.length, 0);
	}
});

test('kernel can spawn processes and pthreads through a page broker', ()=>{
	const workers = [];
	const logs = [];
	const shellActions = [];
	let unsubscribed = 0;
	const shell = {
		windows: ()=>[{ id: 'one' }],
		subscribe(notify) {
			notify();
			return ()=>{ unsubscribed++; };
		},
		activate: (id)=>shellActions.push(id)
	};
	const kernel = new ProcKernel({
		programs: { program: { script: 'program.js', factory: 'Factory' } },
		log: (line)=>logs.push(line),
		pthreadUrl: 'pthread-port.js',
		workerFactory(url, options) {
			const worker = {
				url, options, messages: [], terminated: false,
				postMessage(msg, transfer) { this.messages.push({ msg, transfer }); },
				terminate() { this.terminated = true; }
			};
			workers.push(worker);
			return worker;
		},
		shellApi: ()=>shell
	});
	const pid = kernel.spawn({ path: 'program' });
	assert.ok(pid > 0);
	const proc = kernel.procs.get(pid);
	const worker = workers[0];
	assert.equal(worker.url, 'proc-worker.js');
	assert.equal(worker.messages[0].msg.pid, pid);
	const port = { close() {} };
	worker.onmessage({ data: { type: 'pthread-worker', id: 2, url: 'program.js', port } });
	assert.equal(workers[1].url, 'pthread-port.js');
	assert.equal(workers[1].options.name, 'em-pthread');
	assert.equal(workers[1].messages[0].transfer[0], port);
	worker.onmessage({ data: { type: 'native-shell-subscribe' } });
	assert.equal(worker.messages.at(-1).msg.windows[0].id, 'one');
	worker.onmessage({ data: { type: 'native-shell-action', id: 'one', action: 1 } });
	assert.deepEqual(shellActions, ['one']);
	worker.onmessage({ data: { type: 'proc-exit', code: 0 } });
	assert.equal(unsubscribed, 1);
	assert.ok(workers.every(w=>w.terminated));
	assert.ok(proc.exited);
	assert.equal(logs.filter(line=>line.includes('FAIL')).length, 0);
});
