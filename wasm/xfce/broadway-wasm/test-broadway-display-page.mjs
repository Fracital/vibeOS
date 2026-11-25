// The page still owns selection messages when display traffic uses a port.
// Exercise the actual page host with fake workers, without loading GTK.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./www/broadway-display-page.js', import.meta.url), 'utf8');

async function setup(withClipboard = true) {
	const workers = [];
	const connections = [];
	const events = new Map();
	const logs = [];
	class Worker {
		constructor(url) {
			this.url = url;
			this.messages = [];
			this.terminated = false;
			workers.push(this);
		}
		postMessage(message, transfer = []) {
			this.messages.push({ message, transfer });
			if(this === workers[0] && message.type === 'init')
				queueMicrotask(()=>this.emit({ type: 'ready' }));
		}
		emit(data) {
			this.onmessage({ data });
		}
		terminate() {
			this.terminated = true;
		}
	}
	class MessageChannel {
		constructor() {
			this.port1 = {};
			this.port2 = {};
		}
	}
	const host = {
		connect(send) {
			const connection = {
				send,
				messages: [],
				closed: 0,
				receive(message) { this.messages.push(message); },
				close() { this.closed++; }
			};
			connections.push(connection);
			return connection;
		}
	};
	const window = {
		parent: withClipboard ? { vibeosClipboardHost: host } : {},
		vibeosBroadway: { record: (line)=>logs.push(line), loadScript: async()=>{} },
		cmdCreateSurface() {},
		resizeCanvas() {},
		start() {},
		innerWidth: 1280,
		innerHeight: 800,
		addEventListener(type, callback) { events.set(type, callback); }
	};
	runInNewContext(source, { window, Worker, MessageChannel, URLSearchParams, location: { search: '' } });
	await window.vibeosStartDisplayWorker();
	const display = workers[0];
	const spawn = (name, init = {})=>window.vibeosSpawn(name, [], { worker: 'proc-worker.js', init: { env: {}, ...init } });
	return { window, display, spawn, connections, events, logs };
}

test('direct display clients keep all selection messages on the page', async ()=>{
	const { display, spawn, connections } = await setup();
	const { worker } = spawn('mousepad[2]');
	const registration = display.messages.find((entry)=>entry.message.type === 'client-port');
	assert.ok(registration);
	assert.equal(registration.message.name, 'mousepad[2]');
	assert.equal(registration.transfer[0], registration.message.port);
	assert.equal(worker.messages[0].transfer[0], worker.messages[0].message.displayPort);
	const before = display.messages.length;
	const selectionMessages = ['selection-claim', 'selection-release', 'selection-convert', 'selection-reply'].map((type)=>({ type, request: 12 }));
	selectionMessages.forEach((msg)=>worker.emit(msg));
	assert.equal(connections.length, 1);
	assert.deepEqual(connections[0].messages, selectionMessages);
	assert.equal(display.messages.length, before, 'no selection bytes sent to display Worker');
	const reply = { type: 'selection-result', request: 12, data: null };
	connections[0].send(reply);
	assert.equal(worker.messages.at(-1).message, reply, 'selection reply goes directly to the process');
	worker.emit({ type: 'exit' });
	assert.equal(connections[0].closed, 1);
	assert.ok(worker.terminated);
	assert.equal(display.messages.at(-1).message.msg.type, 'exit');
});

test('standalone selection conversion receives a null result', async ()=>{
	const { display, spawn, connections } = await setup(false);
	const { worker } = spawn('standalone');
	const before = display.messages.length;
	worker.emit({ type: 'selection-convert', request: 99 });
	assert.equal(connections.length, 0);
	assert.equal(display.messages.length, before);
	const { type, request, data } = worker.messages.at(-1).message;
	assert.equal(type, 'selection-result');
	assert.equal(request, 99);
	assert.equal(data, null);
});

test('selection is closed on client error and on page shutdown', async ()=>{
	const { spawn, connections, events, display } = await setup();
	const a = spawn('a').worker;
	const b = spawn('b').worker;
	a.emit({ type: 'selection-claim' });
	b.emit({ type: 'selection-claim' });
	a.onerror({ message: 'test error' });
	assert.equal(connections[0].closed, 1);
	assert.equal(connections[1].closed, 0);
	events.get('pagehide')({ persisted: false });
	assert.equal(connections[0].closed, 1, 'already closed selection is not closed again');
	assert.equal(connections[1].closed, 1);
	assert.ok(a.terminated && b.terminated && display.terminated);
});

test('display Worker error closes selections on every client', async ()=>{
	const { spawn, connections, display } = await setup();
	const a = spawn('a').worker;
	const b = spawn('b').worker;
	a.emit({ type: 'selection-claim' });
	b.emit({ type: 'selection-claim' });
	display.onerror({ message: 'display failed' });
	assert.deepEqual(connections.map((connection)=>connection.closed), [1, 1]);
	assert.ok(a.terminated && b.terminated && display.terminated);
});


test('process startup transfers both display and kernel ports', async ()=>{
	const { spawn, display } = await setup();
	const kernelPort = {};
	const { worker } = spawn('kernel-process', { kernelPort });
	const { message, transfer } = worker.messages[0];
	assert.equal(message.kernelPort, kernelPort);
	assert.deepEqual(Array.from(transfer), [message.displayPort, kernelPort]);
	const registration = display.messages.find(entry=>entry.message.type === 'client-port');
	assert.notEqual(registration.message.port, kernelPort);
});
