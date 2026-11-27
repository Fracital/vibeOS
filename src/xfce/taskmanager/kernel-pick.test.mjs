// Integration of the actual kernel Worker and its opcode-20 inbox wire.
// The shell callback is a deterministic test boundary, not a real WM click.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { startKernelWorker } from '../../../wasm/xfce/session-wasm/www/kernel-page.mjs';

test('Identify Window crosses both page/Worker and guest opcode 20 with cancellation', { timeout: 10000 }, async () => {
	const pending = [], spawned = [];
	let thread;
	const kernelUrl = new URL('../../../wasm/xfce/session-wasm/www/kernel-worker.mjs', import.meta.url).href;
	const workerFactory = (_url, options) => {
		if (options?.name !== 'vibeos-kernel') return {
			postMessage(init, transfer) { spawned.push(structuredClone(init, { transfer })); },
			terminate() {},
		};
		thread = new Worker(`
			const {parentPort, workerData} = require('node:worker_threads');
			globalThis.self = {postMessage:(msg,transfer)=>parentPort.postMessage(msg,transfer),close:()=>parentPort.close()};
			import(workerData).then(()=>parentPort.on('message',data=>self.onmessage({data}))).catch(error=>{throw error;});
		`, { eval: true, workerData: kernelUrl });
		const wrapper = {postMessage:(msg,transfer)=>thread.postMessage(msg,transfer),terminate:()=>thread.terminate()};
		thread.on('message', data => wrapper.onmessage?.({data}));
		thread.on('error', error => wrapper.onerror?.(error));
		return wrapper;
	};
	const wait = async fn => {
		for (let i=0; i<200; i++) {
			const value = fn();
			if (value) return value;
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		throw Error('Kernel pick state did not converge');
	};
	const shell = {pickWindow(signal) {
		return new Promise(resolve => {
			const entry = {signal, resolve};
			pending.push(entry);
			signal.addEventListener('abort', () => resolve(0), {once:true});
		});
	}};
	const facade = await startKernelWorker({
		programs:{test:{script:'test.js',factory:'Test'}}, log:()=>{},
		rootfs:{buffer:new SharedArrayBuffer(16),index:{files:[]}},
		fs:{genBuffer:new SharedArrayBuffer(4),mounts:()=>[],hold:()=>true,releaseAll(){},request:()=>({value:0})},
		system:{bootTime:Date.now(),display:()=>({width:800,height:600}),hostProcesses:()=>[],hostSignal:()=>false},
		pthreadUrl:'pthread-port.js',
	}, {workerFactory, shellApi:()=>shell});
	try {
		const caller = await facade.registerPageProcess({argv:['xfce4-taskmanager'],runtime:'js'});
		const target = await facade.registerPageProcess({argv:['thunar'],runtime:'js'});
		const result = facade.pickWindow(caller);
		await wait(()=>pending[0]);
		assert.equal(await facade.pickWindow(target),-10);
		pending[0].resolve(target);
		assert.equal(await result,target);
		const controller = new AbortController();
		const canceled = facade.pickWindow(caller,controller.signal);
		await wait(()=>pending[1]); controller.abort();
		assert.equal(await canceled,0);
		assert.ok(pending[1].signal.aborted);
		const guest = facade.spawnPage({program:'test',path:'/bin/test',argv:['test'],envp:[],cwd:'/'});
		const init = await wait(()=>spawned.find(p=>p.pid===guest));
		const memory = new WebAssembly.Memory({initial:1,maximum:1,shared:true});
		const header = new Int32Array(memory.buffer,0,8);
		header[4]=4096;
		const port=init.kernelPort;
		port.postMessage({type:'inbox',memory,ptr:0,cap:4096});
		await wait(()=>facade.procs.get(guest)?.inbox);
		let tail=0;
		const frame = async (token, value) => {
			await wait(()=>Atomics.load(header,1)>=tail+16);
			const data = [...new Int32Array(memory.buffer,32+tail,4)];
			assert.deepEqual(data,[5,token,value,0]);
			tail += 16;
			Atomics.store(header,2,tail);
		};
		port.postMessage({type:'k',op:20,token:1,as:0,a:0,b:0,c:0,bytes:null});
		await wait(()=>pending[2]);
		pending[2].resolve(target);
		await frame(1,target);
		port.postMessage({type:'k',op:20,token:2,as:0,a:0,b:0,c:0,bytes:null});
		await wait(()=>pending[3]);
		port.postMessage({type:'k',op:'cancel',token:2});
		await frame(2,-27);
		await wait(()=>pending[3].signal.aborted);
		const stale = facade.pickWindow(caller);
		await wait(()=>pending[4]);
		await facade.unregisterPageProcess(target);
		pending[4].resolve(target);
		assert.equal(await stale,0);
		const untilExit = facade.pickWindow(caller);
		await wait(()=>pending[5]);
		await facade.unregisterPageProcess(caller);
		assert.equal(await untilExit,0);
		assert.equal(await facade.pickWindow(caller),-71);
		port.close();
	} finally {
		facade.close();
		await thread.terminate();
		for (const init of spawned) init.kernelPort?.close();
	}
});
