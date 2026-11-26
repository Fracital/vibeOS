import test from 'node:test';
import assert from 'node:assert/strict';
import { ProcKernel } from '../../../../wasm/xfce/session-wasm/www/proc-kernel.mjs';

test('native ICE listener routes bytes and closes without a wasm manager PID', async () => {
	const client = { pid: 100 };
	const frames = [];
	const kernel = Object.assign(Object.create(ProcKernel.prototype), {
		iceListeners: new Map(), iceConns: new Map(), procs: new Map([[100, client]]),
		uname: { nodename: 'vibeos' }, log: () => {}, frame: (...args) => frames.push(args),
	});
	let accepted;
	const off = kernel.listenNativeIce('/tmp/test', info => { accepted = info; });
	assert.throws(() => kernel.listenNativeIce('/tmp/test', () => {}), /already exists/);
	kernel.iceConnect(client, { path: '/tmp/test', id: 42, fd: 9 });
	assert.equal(accepted.id, 42);
	assert.equal(accepted.pid, 100);
	assert.equal(accepted.hostname, 'vibeos');
	try {
		const receive = new Promise(resolve => { accepted.port.onmessage = event => resolve(event.data); });
		kernel.iceSend({ pid: 101 }, 42, Uint8Array.of(99));
		kernel.iceSend(client, 42, Uint8Array.of(1, 2));
		assert.deepEqual(await receive, { type: 'data', bytes: Uint8Array.of(1, 2) });
		accepted.port.postMessage({ type: 'data', bytes: Uint8Array.of(3, 4) });
		await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error('Missing kernel frame')), 1000);
			const previous = kernel.frame;
			kernel.frame = (...args) => { previous(...args); clearTimeout(timeout); resolve(); };
		});
		assert.deepEqual(frames[0], [client, 1, 9, 0, Uint8Array.of(3, 4)]);
		const close = new Promise(resolve => { accepted.port.onmessage = event => resolve(event.data); });
		off();
		assert.deepEqual(await close, { type: 'close' });
		assert.deepEqual(frames[1], [client, 2, 9, 0]);
		assert.equal(kernel.iceConns.size, 0);
		assert.equal(kernel.iceListeners.size, 0);
	} finally {
		accepted.port.close();
		off();
	}
});

test('ICE connection closes its transport and owner even if client cleanup throws',async()=>{
	const {IceConnection}=await import('../ice-layer.ts');
	const events=[];
	const stream={send(){},onData(){return()=>events.push('offData');},onClose(){return()=>events.push('offClose');},close(){events.push('stream');}};
	const sm={manager:{closeConnection(client){events.push(client);throw Error('cleanup failed');}}};
	const connection=new IceConnection(stream,sm,'guest',new Uint8Array(16),()=>events.push('owner'));
	// Test the post-authentication close branch using its owned client.
	const client={id:'authenticated'};connection.client=client;
	assert.throws(()=>connection.close(),/cleanup failed/);
	connection.close();
	assert.deepEqual(events,['offData','offClose',client,'stream','owner']);
});
