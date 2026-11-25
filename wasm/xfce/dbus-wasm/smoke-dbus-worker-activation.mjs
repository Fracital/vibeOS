// Exercise the real bus Worker and host activation protocol with Node's
// MessagePorts. No browser or WASM build is required for this test.
import assert from 'node:assert/strict';
import { Worker as Thread, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { startBusWorker } from './dbus-wasm-host.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { TYPE, header, readBody } from './dbus-wire.mjs';

if (!isMainThread) {
	globalThis.self = globalThis;
	globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
	await import(workerData);
	parentPort.on('message', data => globalThis.onmessage({ data }));
} else {
	globalThis.Worker = class {
		constructor(url) {
			this.thread = new Thread(new URL(import.meta.url), { workerData: String(url) });
			this.thread.on('message', data => this.onmessage?.({ data }));
			this.thread.on('error', error => this.onerror?.(error));
		}
		postMessage(message, transfer) { this.thread.postMessage(message, transfer); }
		terminate() { return this.thread.terminate(); }
	};
	const name = 'org.xfce.FileManager', failed = 'org.example.Failed';
	const launches = [], peers = [];
	let release;
	const lifetime = new Promise(resolve => { release = resolve; });
	const bus = startBusWorker({
		bus: 'session', name: 'gdbus-js-bus', implementation: 'js',
		workerUrl: new URL('./dbus-wasm-bus-worker.mjs', import.meta.url),
		services: [[name, ['/usr/bin/Thunar', '--gapplication-service']], [failed, ['/usr/bin/false']]],
		onActivate: async (argv, service) => {
			launches.push([service, argv]);
			if(service === failed)return 1;
			const owner = await DBusClient.connect(bus.router);
			peers.push(owner);
			owner.onMessage(message => {
				if(message.type === TYPE.method_call && header(message, 'member') === 'Echo')
					owner.reply(message, 's', readBody(message));
			});
			await owner.busCall('RequestName', 'su', [name, 0]);
			return lifetime;
		}
	});
	try {
		await bus.ready;
		const a = await DBusClient.connect(bus.router), b = await DBusClient.connect(bus.router);
		peers.push(a, b);
		const echo = (peer, destination, value) => peer.call({
			destination, path: '/org/xfce/FileManager', interface: name, member: 'Echo',
			signature: 's', values: [value]
		});
		assert.deepEqual((await a.busCall('ListActivatableNames'))[0], [name, failed]);
		assert.deepEqual(await Promise.all([echo(a,name,'a'),echo(b,name,'b')]), [['a'],['b']]);
		assert.deepEqual(launches, [[name, ['/usr/bin/Thunar', '--gapplication-service']]]);
		await assert.rejects(echo(a,failed,'bad'), {
			name: 'org.freedesktop.DBus.Error.ServiceUnknown',
			message: 'Service ' + failed + ' exited with status 1'
		});
		// The kernel explicitly disconnects killed workers without an eof.
		const { port, key } = bus.router.connectDirect('session');
		const direct = new DBusClient(port);
		peers.push(direct);
		await direct.authenticated;
		const [unique] = await direct.busCall('Hello');
		await direct.busCall('RequestName','su',['org.example.Direct',0]);
		bus.router.disconnect(key);
		for(let i = 0; i < 100; i++) {
			if(!(await a.busCall('NameHasOwner','s',[unique]))[0])break;
			await new Promise(resolve=>setTimeout(resolve,2));
		}
		assert.deepEqual(await a.busCall('NameHasOwner','s',['org.example.Direct']),[false]);
		console.log('PASS Worker activation protocol: real MessagePorts, one launch for concurrent calls, ownership delivery, failed exit, direct disconnect');
	} finally {
		for(const peer of peers)peer.close();
		release(0);
		bus.terminate();
	}
}
