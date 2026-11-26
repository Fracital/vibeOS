// Exact wire differential for a deterministic request sequence. Use the
// real WASM daemon's GUID as the JS daemon's constructor input, not as a
// rewrite of captured bytes. Independent real-session traces retain their
// distinct GUIDs and asynchronous scheduling.
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Session } from './dbus-wasm-scenario.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { BUS, BUS_PATH, TYPE, header, readBody } from './dbus-wire.mjs';

const base = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '../../../.parity/dbus-wasm/www') + '/');
const name = 'org.example.Bytes';
const request = { destination: name, path: '/org/example/Bytes', interface: name, member: 'Echo', signature: 's', values: ['bytes'] };
async function run(busMode, guid) {
	const session = new Session({ base, busMode });
	const peers = [], frames = [], streams = [];
	let daemon;
	const connect = async little => {
		const port = session.router.connect('session');
		const stream = { toBus: [], fromBus: [] };
		streams.push(stream);
		const tap = {
			set onmessage(handler) {
				port.onmessage = event => {
					if (event.data instanceof ArrayBuffer) stream.fromBus.push(Buffer.from(event.data.slice(0)));
					handler(event);
				};
			},
			postMessage(data, transfer) {
				if (data instanceof ArrayBuffer) stream.toBus.push(Buffer.from(data.slice(0)));
				port.postMessage(data, transfer);
			},
			start: () => port.start(),
			close: () => port.close(),
		};
		const peer = new DBusClient(tap, { little, timeout: 10000 });
		const index = peers.push(peer) - 1;
		frames[index] = [];
		peer.onMessage(message => frames[index].push(Buffer.from(message.buffer).toString('hex')));
		await peer.authenticated;
		[peer.uniqueName] = await peer.busCall('Hello');
		return peer;
	};
	try {
		if (busMode === 'wasm') await session.startBus();
		else {
			daemon = new GDBusDaemon({ guid });
			session.router.registerBus('session', port => daemon.accept(port));
		}
		const a = await connect(true);
		assert.equal((await a.busCall('GetId'))[0], a.guid);
		await a.busCall('RequestName', 'su', [name, 0]);
		const b = await connect(false);
		await b.busCall('AddMatch', 's', ["type='signal',member='NameOwnerChanged'"]);
		await b.busCall('GetNameOwner', 's', [name]);
		await b.busCall('NameHasOwner', 's', [name]);
		const off = a.onMessage(m => {
			if (m.type === TYPE.method_call && header(m, 'member') === 'Echo') a.reply(m, 's', readBody(m));
		});
		assert.deepEqual(await b.call(request), ['bytes']);
		off();
		await a.busCall('ReleaseName', 's', [name]);
		await assert.rejects(b.call(request), { name: BUS + '.Error.ServiceUnknown' });
		await b.busCall('RemoveMatch', 's', ["type='signal',member='NameOwnerChanged'"]);
		await b.call({ destination: BUS, path: BUS_PATH, interface: BUS + '.Peer', member: 'Ping' });
		await a.busCall('ListActivatableNames');
		// Force hash-table resize, deletion/tombstone reuse and shrinking.
		const names = Array.from({ length: 20 }, (_, i) => name + '.N' + i);
		for (const n of names) await a.busCall('RequestName', 'su', [n, 0]);
		await a.busCall('ListNames');
		for (const n of names.filter((_, i) => i % 2 === 0)) await a.busCall('ReleaseName', 's', [n]);
		await a.busCall('ListNames');
		for (const n of names.filter((_, i) => i % 2 !== 0)) await a.busCall('ReleaseName', 's', [n]);
		await a.busCall('ListNames');
		return { frames, streams, guid: a.guid };
	} finally {
		for (const peer of peers) peer.close();
		daemon?.close();
		session.bus?.raise(15);
		await session.bus?.exited;
	}
}

const wasm = await run('wasm'), js = await run('js', wasm.guid);
assert.equal(js.guid, wasm.guid);
let bytes = 0;
for (let i = 0; i < wasm.frames.length; i++) {
	assert.equal(js.frames[i].length, wasm.frames[i].length, 'peer ' + i + ' frame count');
	for (let j = 0; j < wasm.frames[i].length; j++) {
		assert.equal(js.frames[i][j], wasm.frames[i][j], 'peer ' + i + ' frame ' + j);
	}
	// MessagePort chunk boundaries are not part of the D-Bus byte stream.
	// Compare each direction's entire ordered byte sequence including SASL.
	for (const direction of ['toBus', 'fromBus']) {
		const expected = Buffer.concat(wasm.streams[i][direction]);
		const actual = Buffer.concat(js.streams[i][direction]);
		assert.deepEqual(actual, expected, 'peer ' + i + ' ' + direction);
		bytes += expected.length;
	}
}
console.log('PASS exact wire differential: ' + wasm.frames.flat().length + ' frames, ' + bytes + ' bidirectional bytes including SASL, shared GUID input, no byte normalization');

// The wasm daemon's shutdown signal is not the test process exit status.
process.exit(0);
