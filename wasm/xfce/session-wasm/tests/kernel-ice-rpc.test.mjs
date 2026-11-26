import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { createKernelRpc } from '../www/kernel-host-rpc.mjs';
import { createPageIceClient } from '../www/kernel-ice-rpc.mjs';

test('ICE registration in a real kernel Worker transfers accepted byte streams and unregisters', { timeout: 5000 }, async ()=>{
	const rpcUrl = new URL('../www/kernel-host-rpc.mjs', import.meta.url).href;
	const iceUrl = new URL('../www/kernel-ice-rpc.mjs', import.meta.url).href;
	const kernelUrl = new URL('../www/proc-kernel.mjs', import.meta.url).href;
	const worker = new Worker(`
		const { parentPort, workerData } = require('node:worker_threads');
		(async ()=>{
			const { createKernelRpc } = await import(workerData.rpcUrl);
			const { createKernelIceService } = await import(workerData.iceUrl);
			const { ProcKernel } = await import(workerData.kernelUrl);
			const frames = [];
			const proc = { pid: 100 };
			const kernel = Object.assign(Object.create(ProcKernel.prototype), {
				iceListeners: new Map(), iceConns: new Map(), procs: new Map([[100, proc]]),
				uname: { nodename: 'vibeos' }, log() {}, event() {},
				frame: (p,type,fd,unused,bytes)=>frames.push({type,fd,bytes})
			});
			const ice = createKernelIceService(kernel);
			const rpc = createKernelRpc((msg, transfer)=>parentPort.postMessage(msg, transfer), {
				...ice.handlers,
				connect(path,id) { kernel.iceConnect(proc,{path,id,fd:9}); },
				send(id,bytes) { kernel.iceSend(proc,id,bytes); },
				close(id) { kernel.iceClose(proc.pid,id); },
				state() { return {listeners:kernel.iceListeners.size,connections:kernel.iceConns.size,frames}; }
			});
			parentPort.on('message', msg=>rpc.receive(msg));
		})().catch(error=>{throw error;});
	`, { eval: true, workerData: { rpcUrl, iceUrl, kernelUrl } });
	const rpc = createKernelRpc((msg,transfer)=>worker.postMessage(msg,transfer));
	const ice = createPageIceClient(rpc);
	worker.on('message', msg=>rpc.receive(msg));
	const ports = [];
	const next = (port)=>new Promise(resolve=>{port.onmessage=({data})=>resolve(data);});
	const until = async (predicate)=>{
		for(let i=0;i<100;i++){
			const state=await rpc.call('state');
			if(predicate(state))return state;
			await new Promise(resolve=>setTimeout(resolve,5));
		}
		throw new Error('ICE state did not converge');
	};
	try {
		let accept;
		const accepted = new Promise(resolve=>{accept=resolve;});
		const off = await ice.listenNativeIce('/tmp/.ICE-wasm/session',accept);
		await assert.rejects(ice.listenNativeIce('/tmp/.ICE-wasm/session',()=>{}), /already exists/);
		await rpc.call('connect',['/tmp/.ICE-wasm/session',42]);
		const connection=await accepted;
		ports.push(connection.port);
		assert.equal(connection.id,42);
		assert.equal(connection.pid,100);
		assert.equal(connection.hostname,'vibeos');
		const bytes=next(connection.port);
		await rpc.call('send',[42,Uint8Array.of(1,2,3)]);
		assert.deepEqual(await bytes,{type:'data',bytes:Uint8Array.of(1,2,3)});
		connection.port.postMessage({type:'data',bytes:Uint8Array.of(4,5)});
		const reply=await until(s=>s.frames.length===1);
		assert.deepEqual(reply.frames[0],{type:1,fd:9,bytes:Uint8Array.of(4,5)});
		const ended=next(connection.port);
		off();
		assert.deepEqual(await ended,{type:'close'});
		const state=await until(s=>s.listeners===0 && s.connections===0);
		assert.deepEqual(state.frames[1],{type:2,fd:9,bytes:undefined});
		await rpc.call('connect',['/tmp/.ICE-wasm/session',43]);
		assert.equal((await rpc.call('state')).frames.length,3);
		// A path can be registered again after the old listener was removed.
		const second = await ice.listenNativeIce('/tmp/.ICE-wasm/session',c=>{ports.push(c.port);});
		second();
		await until(s=>s.listeners===0);
	} finally {
		ice.close();
		for(const port of ports)port.close();
		rpc.close();
		await worker.terminate();
	}
});
