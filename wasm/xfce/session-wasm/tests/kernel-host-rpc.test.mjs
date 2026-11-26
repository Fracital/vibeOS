import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { createKernelRpc, rpcTransfer } from '../www/kernel-host-rpc.mjs';

const moduleUrl = new URL('../www/kernel-host-rpc.mjs', import.meta.url).href;

test('the page answers kernel RPC without blocking, including transferred ports', async ()=>{
	const worker = new Worker(`
		const { parentPort, workerData } = require('node:worker_threads');
		(async ()=>{
			const { createKernelRpc } = await import(workerData);
			const rpc = createKernelRpc((message, transfer)=>parentPort.postMessage(message, transfer), {}, { synchronous: true });
			parentPort.on('message', (message)=>rpc.receive(message));
			const pid = rpc.sync('allocPid');
			const snapshot = rpc.sync('processes');
			let syncError;
			try { rpc.sync('bad'); } catch(error) { syncError = error.message; }
			const bytes = new Uint8Array([1, 2, 3]);
			const reply = await rpc.call('fsRequest', [bytes], [bytes.buffer]);
			const { port } = await rpc.call('connectBus');
			const bus = new Promise(resolve=>{ port.onmessage = ({ data })=>resolve(data); });
			port.postMessage('hello');
			const busReply = await bus;
			port.close();
			let asyncError;
			try { await rpc.call('bad'); } catch(error) { asyncError = error.message; }
			parentPort.postMessage({ type: 'done', pid, snapshot, syncError, reply, detached: bytes.byteLength, busReply, asyncError });
			rpc.close();
		})().catch(error=>{ throw error; });
	`, { eval: true, workerData: moduleUrl });
	let pid = 99;
	let serviceTicks = 0;
	const rpc = createKernelRpc((message, transfer)=>worker.postMessage(message, transfer), {
		allocPid: ()=>++pid,
		processes: ()=>[{ pid, name: 'mousepad' }],
		bad() { throw new Error('expected failure'); },
		async fsRequest(bytes) {
			await new Promise(resolve=>setTimeout(resolve, 5));
			serviceTicks++;
			return bytes;
		},
		connectBus() {
			const { port1, port2 } = new MessageChannel();
			port1.onmessage = ({ data })=>{
				port1.postMessage(data + ' bus');
				port1.close();
			};
			return rpcTransfer({ port: port2 }, [port2]);
		}
	});
	try {
		const result = await new Promise((resolve, reject)=>{
			worker.on('message', (message)=>{
				if(message.type === 'done')resolve(message);
				else rpc.receive(message);
			});
			worker.on('error', reject);
			worker.on('exit', code=>{ if(code !== 0)reject(new Error('worker exit ' + code)); });
		});
		assert.equal(result.pid, 100);
		assert.deepEqual(result.snapshot, [{ pid: 100, name: 'mousepad' }]);
		assert.equal(result.syncError, 'expected failure');
		assert.equal(result.asyncError, 'expected failure');
		assert.deepEqual(result.reply, new Uint8Array([1, 2, 3]));
		assert.equal(result.detached, 0);
		assert.equal(result.busReply, 'hello bus');
		assert.equal(serviceTicks, 1);
		assert.throws(()=>rpc.sync('allocPid'), /Worker-only/);
	} finally {
		rpc.close();
		await worker.terminate();
	}
});

test('closed RPC rejects outstanding requests', async ()=>{
	const rpc = createKernelRpc(()=>{});
	const waiting = rpc.call('unanswered');
	rpc.close();
	await assert.rejects(waiting, /closed/);
	await assert.rejects(rpc.call('unanswered'), /closed/);
});
