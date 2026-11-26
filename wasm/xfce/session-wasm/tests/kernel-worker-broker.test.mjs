import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKernelWorkerBroker, createPageWorkerBroker } from '../www/kernel-worker-broker.mjs';

// emulate the control channel's structured clone and transfer ownership.
// The process/kernel link itself is a real MessageChannel.
function pair() {
	const pageMessages = [];
	const kernelMessages = [];
	const workers = [];
	const displayExits = [];
	const clone = (message, transfer = [])=>structuredClone(message, { transfer });
	function workerFactory(url, options) {
		const worker = {
			url, options, init: null, terminated: false,
			postMessage(message, transfer = []) {
				this.init = clone(message, transfer);
			},
			terminate() { this.terminated = true; }
		};
		workers.push(worker);
		return worker;
	}
	const kernel = createKernelWorkerBroker((message, transfer)=>{
		pageMessages.push(message.type);
		page.receive(clone(message, transfer));
	});
	const page = createPageWorkerBroker({
		send(message, transfer) {
			kernelMessages.push(message.type);
			kernel.receive(clone(message, transfer));
		},
		workerFactory,
		spawnDisplay(name, init, relay) {
			const worker = workerFactory('proc-worker.js', {});
			worker.onmessage = ({ data })=>{
				if(data.type === 'exit') {
					displayExits.push(name);
					worker.terminate();
				} else relay(data);
			};
			worker.postMessage(init, [init.kernelPort]);
			return { worker };
		}
	});
	return { page, kernel, workers, pageMessages, kernelMessages, displayExits };
}

for(const displayName of [null, 'mousepad[42]'])test(`direct kernel channel for ${displayName || 'console process'}`, async ()=>{
	const { page, kernel, workers, pageMessages, kernelMessages, displayExits } = pair();
	const process = kernel.create('proc-worker.js', {}, displayName);
	try {
		const syscall = new Promise(resolve=>{ process.onmessage = ({ data })=>resolve(data); });
		process.postMessage({ pid: 42 });
		const actual = workers[0];
		assert.equal(actual.init.pid, 42);
		const bytes = new Uint8Array([5, 6, 7]);
		actual.init.kernelPort.postMessage({ type: 'k', bytes }, [bytes.buffer]);
		assert.equal(bytes.byteLength, 0, 'process relinquishes ownership');
		assert.deepEqual(await syscall, { type: 'k', bytes: new Uint8Array([5, 6, 7]) });
		const result = new Promise(resolve=>{ actual.init.kernelPort.onmessage = ({ data })=>resolve(data); });
		process.postMessage({ type: 'wasm-module', url: 'test.wasm', module: null });
		assert.deepEqual(await result, { type: 'wasm-module', url: 'test.wasm', module: null });
		assert.deepEqual(pageMessages, ['worker-spawn']);
		assert.deepEqual(kernelMessages, [], 'no syscall relayed by the page');
		process.terminate();
		assert.ok(actual.terminated);
		assert.deepEqual(displayExits, displayName ? [displayName] : []);
		assert.deepEqual(pageMessages, ['worker-spawn', 'worker-terminate']);
		actual.init.kernelPort.close();
	} finally {
		kernel.close();
		page.close();
	}
});

test('pthread startup transfers its original port and errors return to kernel', async ()=>{
	const { page, kernel, workers, pageMessages, kernelMessages } = pair();
	const channel = new MessageChannel();
	const thread = kernel.create('pthread-port.js', { name: 'em-pthread' });
	try {
		let reported;
		thread.onerror = (error)=>{ reported = error; };
		thread.postMessage({ port: channel.port2, url: 'program.js', module: false }, [channel.port2]);
		const actual = workers[0];
		assert.equal(actual.options.name, 'em-pthread');
		assert.equal(actual.init.kernelPort, undefined);
		const delivered = new Promise(resolve=>{ channel.port1.onmessage = ({ data })=>resolve(data); });
		actual.init.port.postMessage('pthread data');
		assert.equal(await delivered, 'pthread data');
		actual.onerror({ message: 'worker failed', filename: 'program.js', lineno: 3 });
		assert.equal(reported.message, 'worker failed');
		assert.equal(reported.lineno, 3);
		assert.deepEqual(kernelMessages, ['worker-error']);
		thread.terminate();
		assert.ok(actual.terminated);
		assert.deepEqual(pageMessages, ['worker-spawn', 'worker-terminate']);
		actual.init.port.close();
	} finally {
		channel.port1.close();
		kernel.close();
		page.close();
	}
});

test('termination before startup does not create a nested Worker', ()=>{
	const { page, kernel, workers, pageMessages } = pair();
	const process = kernel.create('proc-worker.js');
	process.terminate();
	process.postMessage({ pid: 2 });
	assert.deepEqual(workers, []);
	assert.deepEqual(pageMessages, []);
	kernel.close();
	page.close();
});
