const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ShellHost, ShellWorker } = require('../../../.parity/vgtk-tests/shell.js');

const turn = () => new Promise(resolve => setImmediate(resolve));
function endpoints() {
	const listeners = [new Set(), new Set()];
	const sent = [[], []];
	const endpoints = listeners.map((set, index) => ({
		addEventListener(type, callback) { set.add(callback); },
		removeEventListener(type, callback) { set.delete(callback); },
		postMessage(message) {
			sent[index].push(structuredClone(message));
			queueMicrotask(() => {
				for (const callback of listeners[1 - index]) callback({ data: structuredClone(message) });
			});
		},
	}));
	return { endpoints, sent };
}
function fixture() {
	const { endpoints: [page, worker], sent } = endpoints();
	const frames = new Map();
	const errors = [];
	let id = 0;
	const host = new ShellHost(page, (program, message) => errors.push([program, message]), {
		request(callback) { frames.set(++id, callback); return id; },
		cancel(id) { frames.delete(id); },
	});
	const shell = new ShellWorker(worker, {});
	const flush = () => {
		const batch = [...frames.values()];
		frames.clear();
		for (const callback of batch) callback(0);
	};
	return { host, shell, sent, frames, flush, errors, worker };
}
test('initial view messages wait for worker startup; worker snapshots batch before frame', async () => {
	const { host, shell, frames, flush, sent, errors } = fixture();
	const received = [];
	let finish;
	shell.register('panel', async context => {
		await new Promise(resolve => { finish = resolve; });
		return { receive(message) {
			const payload = { number: message.payload };
			context.send('one', payload);
			payload.number = 100;
			context.send('two', message.payload);
		} };
	});
	host.register('panel', context => {
		context.send('input', 1);
		return { receive(message) { received.push(message); } };
	});
	host.start('panel', {});
	await turn();
	assert.deepEqual(sent[0].map(m => m.type), ['start', 'batch']);
	assert.equal(frames.size, 0);
	finish();
	await turn();
	assert.equal(frames.size, 1);
	assert.deepEqual(received, []);
	flush();
	assert.deepEqual(received, [{ type: 'one', payload: { number: 1 } }, { type: 'two', payload: 1 }]);
	assert.deepEqual(errors, []);
	host.dispose();
	shell.dispose();
});
test('stop before ready disposes worker, suppresses old messages and stale generations', async () => {
	const { host, shell, worker, sent, flush } = fixture();
	const seen = [];
	let finish;
	let disposed = 0;
	shell.register('app', async context => {
		await new Promise(resolve => { finish = resolve; });
		context.send('old');
		return { receive() {}, dispose() { disposed++; } };
	});
	host.register('app', () => ({ receive(message) { seen.push(message.type); } }));
	host.start('app', {});
	await turn();
	const generation = sent[0][0].generation;
	host.stop('app');
	await turn();
	finish();
	await turn();
	assert.equal(disposed, 1);
	host.start('app', {});
	await turn();
	worker.postMessage({ type: 'batch', messages: [{ program: 'app', generation, message: { type: 'stale' } }] });
	await turn();
	flush();
	assert.deepEqual(seen, []);
	host.dispose();
	finish();
	shell.dispose();
});
test('program errors are delivered without blocking subsequent messages', async () => {
	const { host, shell, errors, flush } = fixture();
	let send;
	const seen = [];
	shell.register('app', context => ({ receive(message) {
		if (message.type === 'fail') throw Error('test failure');
		context.send('ok');
	} }));
	host.register('app', context => { send = context.send; return { receive(message) { seen.push(message.type); } }; });
	host.start('app', {});
	send('fail');
	send('next');
	await turn();
	flush();
	assert.deepEqual(errors, [['app', 'test failure']]);
	assert.deepEqual(seen, ['ok']);
	host.dispose();
	shell.dispose();
});
