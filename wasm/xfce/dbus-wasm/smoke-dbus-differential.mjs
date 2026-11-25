// Compare the JS port against the patched GLib daemon with the same wire peer.
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Session } from './dbus-wasm-scenario.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { BUS, BUS_PATH, TYPE, header, readBody } from './dbus-wire.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const base = pathToFileURL(resolve(here, '../../../.parity/dbus-wasm/www') + '/');
const service = 'org.example.Service';
const sample = { path: '/org/example/Service', interface: 'org.example.Test', member: 'Changed', signature: 'so', values: ['org.example.test', '/org/example/item/child'] };
const rules = [
	"type='signal'",
	"type='signal',sender='org.example.Service',interface='org.example.Test',member='Changed',path='/org/example/Service'",
	"type='signal',path_namespace='/org/example',arg0namespace='org.example',arg1path='/org/example/item/'",
	"type='signal',arg0='org.example.test'",
	"type='signal',arg1path='/org/example/item/child'",
	"type='signal',destination=':1.2',eavesdrop='true'",
	"type='signal',path_namespace='/',arg0namespace='org'",
	"type='signal',member='NotChanged'",
];

async function run(busMode) {
	const session = new Session({ base, busMode, onLine: (name, stream, text) => {
		if (process.argv.includes('--verbose')) console.log(busMode, name, stream, text);
	} });
	const peers = [];
	const trace = [];
	const connect = async little => {
		const peer = await DBusClient.connect(session.router, 'session', { little, timeout: 10000 });
		peers.push(peer);
		return peer;
	};
	const call = async (peer, member, signature, values) => {
		if (process.argv.includes('--verbose')) console.log(busMode, peer.uniqueName, member, values ?? []);
		try {
			let result = await peer.busCall(member, signature, values);
			if (member === 'ListNames') result = [result[0].sort()]; // hash-table ordering is unspecified
			if (member === 'GetId') { assert.match(result[0], /^[0-9a-f]{32}$/); result = ['GUID']; }
			trace.push([peer.uniqueName, member, result]);
			return result;
		} catch (error) {
			if (!error.name.startsWith('org.freedesktop.DBus.Error.')) throw error;
			trace.push([peer.uniqueName, member, error.name, error.message]);
		}
	};
	const barrier = async peer => { await peer.busCall('GetId'); };
	try {
		await session.startBus();
		const a = await connect(true), b = await connect(false), c = await connect(true);
		const signals = [[], [], []];
		for (const [i, peer] of [a,b,c].entries()) peer.onSignal(s => signals[i].push([s.sender, s.destination, s.member, s.values]));
		const flush = async label => {
			for (const peer of peers.filter(p => !p.closed)) await barrier(peer);
			trace.push([label, signals.map(s => s.splice(0))]);
		};
		await call(c, 'AddMatch', 's', ["type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged'"]);
		await call(a, 'RequestName', 'su', [service, 1]);
		await call(b, 'RequestName', 'su', [service, 0]);
		await call(c, 'RequestName', 'su', [service, 4]);
		await call(c, 'ListQueuedOwners', 's', [service]);
		await call(a, 'RequestName', 'su', [service, 1]);
		await call(b, 'RequestName', 'su', [service, 2]);
		await call(c, 'ListQueuedOwners', 's', [service]);
		await call(c, 'GetNameOwner', 's', [service]);
		await call(b, 'ReleaseName', 's', [service]);
		await call(c, 'ListQueuedOwners', 's', [service]);
		await call(c, 'NameHasOwner', 's', [service]);
		await call(c, 'ListNames');
		await call(c, 'ListActivatableNames');
		await call(c, 'GetId');
		for (const [iface, member, signature, values] of [
			[BUS + '.Peer', 'Ping', '', []],
			[BUS + '.Introspectable', 'Introspect', '', []],
			[BUS + '.Properties', 'GetAll', 's', [BUS]],
			[BUS, 'NoSuchMethod', '', []],
			[BUS, 'RequestName', 's', [service]],
		]) {
			try {
				trace.push([member, await c.call({ destination: BUS, path: BUS_PATH, interface: iface, member, signature, values })]);
			} catch (error) { trace.push([member, error.name, error.message]); }
		}
		await call(c, 'StartServiceByName', 'su', [service, 0]);
		await flush('queue and replacement signals');
		await call(c, 'RemoveMatch', 's', ["type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged'"]);
		for (const rule of rules) {
			await call(b, 'AddMatch', 's', [rule]);
			a.signal(sample);
			await barrier(a);
			await flush(rule);
			await call(b, 'RemoveMatch', 's', [rule]);
		}
		await call(b, 'AddMatch', 's', [rules[5]]);
		a.signal({ ...sample, destination: c.uniqueName });
		await barrier(a);
		await flush('unicast with eavesdrop');
		await call(b, 'RemoveMatch', 's', [rules[5]]);
		await call(c, 'AddMatch', 's', ["type='signal',member='Changed'"]);
		a.signal({ ...sample, destination: b.uniqueName });
		await barrier(a);
		await flush('unicast without eavesdrop');
		const off = a.onMessage(m => {
			if (m.type === TYPE.method_call && header(m, 'member') === 'Echo') a.reply(m, 's', readBody(m));
		});
		trace.push(['big endian unicast', await b.call({ destination: service, path: sample.path, interface: sample.interface, member: 'Echo', signature: 's', values: ['hello'] })]);
		off();
		await call(c, 'RemoveMatch', 's', ["type='signal',member='Changed'"]);
		await call(c, 'RemoveMatch', 's', ["type='signal',member='Changed'"]);
		await call(c, 'AddMatch', 's', ["garbage='x'"]);
		await call(c, 'GetConnectionUnixUser', 's', [service]);
		await call(c, 'GetConnectionUnixProcessID', 's', [service]);
		// Upstream completes this invocation twice and crashes; test separately.
		if (process.argv.includes('--selinux')) await call(c, 'GetConnectionSELinuxSecurityContext', 's', [service]);
		await call(c, 'UpdateActivationEnvironment', 'a{ss}', [[['KEY', 'value']]]);
		await call(c, 'GetNameOwner', 's', ['org.example.Missing']);
		await call(c, 'StartServiceByName', 'su', ['org.example.Missing', 0]);
		await call(c, 'RequestName', 'su', ['bad', 0]);
		await call(c, 'ReleaseName', 's', [BUS]);
		await call(c, 'ReleaseName', 's', ['org.example.Missing']);
		await call(c, 'ReleaseName', 's', [service]);
		await call(c, 'ReloadConfig');
		await call(c, 'ListQueuedOwners', 's', ['org.example.Missing']);
		try { await c.call({ destination: 'org.example.Missing', path: BUS_PATH, interface: BUS + '.Peer', member: 'Ping' }); }
		catch (error) { trace.push(['unknown destination', error.name, error.message]); }
		await call(c, 'AddMatch', 's', ["type='signal',member='NameOwnerChanged'"]);
		await call(b, 'RequestName', 'su', [service, 0]);
		a.close();
		// Poll for the close on another port rather than assume event loop order.
		for (let i = 0; i < 100; i++) {
			if ((await c.busCall('GetNameOwner', 's', [service]))[0] === b.uniqueName) break;
			await new Promise(r => setTimeout(r, 10));
		}
		await call(c, 'GetNameOwner', 's', [service]);
		await flush('disconnect promotion');
		return trace;
	} finally {
		for (const peer of peers) peer.close();
		session.bus?.raise(15);
		await session.bus?.exited;
	}
}

const wasm = await run('wasm'), js = await run('js');
let failed = false;
for (let i = 0; i < Math.max(wasm.length, js.length); i++) {
	try { assert.deepEqual(js[i], wasm[i]); }
	catch (error) { console.error('DIFF', i, JSON.stringify(wasm[i]), JSON.stringify(js[i])); failed = true; }
}
if (!failed) console.log('PASS differential: ' + js.length + ' identical ordered replies and per-peer signal batches (GUID and unordered ListNames normalized)');
process.exit(failed ? 1 : 0);
