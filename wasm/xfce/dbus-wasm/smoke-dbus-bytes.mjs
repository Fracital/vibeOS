// Exact binary differential for a deterministic request sequence. The
// independent SASL GUIDs are not part of this sequence: real-session taps
// retain them, and do not claim exact equality of the full byte stream.
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Session } from './dbus-wasm-scenario.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { BUS, BUS_PATH, TYPE, header, readBody } from './dbus-wire.mjs';

const base = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '../../../.parity/dbus-wasm/www') + '/');
const name = 'org.example.Bytes';
const request = { destination: name, path: '/org/example/Bytes', interface: name, member: 'Echo', signature: 's', values: ['bytes'] };
async function run(busMode) {
	const session = new Session({ base, busMode });
	const peers = [], frames = [];
	const connect = async little => {
		const peer = new DBusClient(session.router.connect('session'), { little, timeout: 10000 });
		const index = peers.push(peer) - 1;
		frames[index] = [];
		peer.onMessage(message => frames[index].push(Buffer.from(message.buffer).toString('hex')));
		await peer.authenticated;
		[peer.uniqueName] = await peer.busCall('Hello');
		return peer;
	};
	try {
		await session.startBus();
		const a = await connect(true);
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
		return frames;
	} finally {
		for (const peer of peers) peer.close();
		session.bus?.raise(15);
		await session.bus?.exited;
	}
}

const wasm = await run('wasm'), js = await run('js');
for (let i = 0; i < wasm.length; i++) {
	assert.equal(js[i].length, wasm[i].length, 'peer ' + i + ' frame count');
	for (let j = 0; j < wasm[i].length; j++) {
		assert.equal(js[i][j], wasm[i][j], 'peer ' + i + ' frame ' + j);
	}
}
console.log('PASS exact binary differential: ' + wasm.flat().length + ' frames, no byte normalization');

// The wasm daemon's shutdown signal is not the test process exit status.
process.exit(0);
