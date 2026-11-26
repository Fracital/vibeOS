// Independent daemon processes, identical client scripts and causal barriers.
// The production oracle is the patched GLib WASM GDBusDaemon. A separate
// optional freedesktop dbus-daemon probe documents differences in that daemon.
// A GUID is an input to the candidate, never a rewrite of captured bytes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Session } from './dbus-wasm-scenario.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { BUS, TYPE, header, readBody, parseMessage } from './dbus-wire.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const base = pathToFileURL(resolve(here, '../../../.parity/dbus-wasm/www') + '/');
const name = 'org.example.Order', second = name + '.Second';
const ownerRule = "type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged'";
const signalRule = "type='signal',interface='org.example.Order',member='Changed'";
const event = { path: '/org/example/Order', interface: name, member: 'Changed', signature: 'su', values: ['one', 42] };
const request = { destination: name, path: event.path, interface: name, member: 'Echo', signature: 's', values: ['echo'] };
const timeout = 10000;
const snapshot = m => ({ type: m.type, serial: m.serial, sender: header(m, 'sender'), destination: header(m, 'destination'), member: header(m, 'member'), reply: header(m, 'reply'), error: header(m, 'error'), body: readBody(m) });

async function nativeBus() {
	const dir = await mkdtemp(join(tmpdir(), 'dbus-order-'));
	const socket = join(dir, 'bus');
	const config = join(dir, 'bus.conf');
	await writeFile(config, '<busconfig><type>session</type><listen>unix:path=' + socket + '</listen><auth>ANONYMOUS</auth><allow_anonymous/><policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/><allow eavesdrop="true"/></policy></busconfig>');
	const proc = spawn('dbus-daemon', ['--nofork', '--config-file=' + config, '--print-address=1'], { stdio: ['ignore', 'pipe', 'pipe'] });
	let stderr = '';
	proc.stderr.on('data', chunk => stderr += chunk);
	try {
		await Promise.race([
			once(proc.stdout, 'data'),
			once(proc, 'exit').then(() => { throw Error('dbus-daemon exited: ' + stderr); }),
		]);
	} catch (error) {
		proc.kill();
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
	return {
		connect() {
			const connection = createConnection(socket);
			const port = {
				onmessage: null,
				postMessage(data) { if (data === 'eof') connection.end(); else connection.write(Buffer.from(data)); },
				close() { connection.end(); },
			};
			connection.on('data', chunk => port.onmessage?.({ data: Uint8Array.from(chunk).buffer }));
			connection.on('end', () => port.onmessage?.({ data: 'eof' }));
			connection.on('error', () => port.onmessage?.({ data: 'eof' }));
			return port;
		},
		async close() {
			const exited = once(proc, 'exit');
			proc.kill();
			await exited;
			await rm(dir, { recursive: true, force: true });
		},
	};
}

async function run(mode, variant, guid) {
	const session = new Session({ base, busMode: mode });
	const peers = [], streams = [], checkpoints = [];
	let daemon, native;
	const connect = async little => {
		const port = native ? native.connect() : session.router.connect('session');
		const stream = { toBus: [], fromBus: [], frames: [] };
		streams.push(stream);
		const peer = new DBusClient({
			set onmessage(handler) {
				port.onmessage = event => {
					if (event.data instanceof ArrayBuffer) stream.fromBus.push(Buffer.from(event.data).toString('hex'));
					handler(event);
				};
			},
			postMessage(data, transfer) {
				if (data instanceof ArrayBuffer) stream.toBus.push(Buffer.from(data).toString('hex'));
				port.postMessage(data, transfer);
			},
			start: () => port.start?.(),
			close: () => port.close(),
		}, { little, timeout });
		peers.push(peer);
		peer.onMessage(message => stream.frames.push(Buffer.from(message.buffer).toString('hex')));
		await peer.authenticated;
		[peer.uniqueName] = await peer.busCall('Hello');
		return peer;
	};
	// Each participant's reply to this barrier follows all output queued
	// for that participant by the preceding causally completed operations.
	// Never compare MessagePort chunks or the host's cross-port arrival order.
	const flush = async label => {
		for (const peer of peers) if (!peer.closed) await peer.busCall('GetId');
		checkpoints.push({ label, frameCounts: streams.map(s => s.frames.length) });
	};
	const frames = peer => streams[peers.indexOf(peer)].frames.map(hex => {
		const b = Uint8Array.from(Buffer.from(hex, 'hex'));
		return snapshot(parseMessage(b.buffer));
	});
	const waitSignal = (peer, member, values) => {
		let off;
		let timer;
		const promise = new Promise((resolve, reject) => {
			timer = setTimeout(() => { off(); reject(Error('Missing ' + member + ': ' + JSON.stringify(values))); }, timeout);
			off = peer.onSignal(s => {
				if (s.member !== member || JSON.stringify(s.values) !== JSON.stringify(values)) return;
				clearTimeout(timer); off(); resolve(s);
			});
		});
		return promise;
	};
	try {
		if (mode === 'wasm') await session.startBus();
		else if (mode === 'native') native = await nativeBus();
		else {
			daemon = new GDBusDaemon({ guid });
			session.router.registerBus('session', port => daemon.accept(port));
		}
		// Establish the observer before the other clients authenticate, so
		// Hello's unique-name signal is part of the ordered stream.
		const observer = await connect(variant === 'little');
		await observer.busCall('AddMatch', 's', [ownerRule]);
		const owner = await connect(variant !== 'little');
		await flush('owner Hello');
		const contender = await connect(variant === 'little');
		await flush('contender Hello');
		const [o, a, b] = peers.map(p => p.uniqueName);
		assert.equal(new Set([o,a,b]).size, 3);
		assert.ok(frames(observer).some(m => m.member === 'NameOwnerChanged' && m.body.join('|') === [a, '', a].join('|')));
		assert.ok(frames(observer).some(m => m.member === 'NameOwnerChanged' && m.body.join('|') === [b, '', b].join('|')));
		await observer.busCall('AddMatch', 's', [signalRule]);
		await contender.busCall('AddMatch', 's', [signalRule]);
		await owner.busCall('AddMatch', 's', [ownerRule]);
		await flush('matches installed');
		assert.deepEqual(await owner.busCall('RequestName', 'su', [name, 1]), [1]);
		await flush('acquire');
		assert.deepEqual(await contender.busCall('RequestName', 'su', [name, 0]), [2]);
		await flush('queue');
		owner.signal(event);
		owner.signal({ ...event, values: ['two', 43] });
		await owner.busCall('GetId');
		await flush('ordered broadcast pair');
		assert.deepEqual(frames(observer).filter(m => m.member === 'Changed').map(m => m.body), [event.values, ['two',43]]);
		owner.signal({ ...event, destination: b, values: ['private', 44] });
		await owner.busCall('GetId');
		await flush('unicast');
		assert.equal(frames(observer).filter(m => m.member === 'Changed').length, 2);
		assert.deepEqual(frames(contender).filter(m => m.member === 'Changed').at(-1).body, ['private',44]);
		const off = owner.onMessage(m => {
			if (m.type !== TYPE.method_call) return;
			if (header(m, 'member') === 'Echo') owner.reply(m, 's', readBody(m));
			if (header(m, 'member') === 'Fail') owner.reply(m, 's', ['deliberate'], name + '.Error');
		});
		// Two requests in flight on the same stream: no scheduling-dependent
		// interleaving of unrelated peers is used as an equality oracle.
		const pending = [contender.call(request), contender.call({ ...request, member: 'Fail' })];
		const [success, failure] = await Promise.allSettled(pending);
		assert.deepEqual(success, { status: 'fulfilled', value: ['echo'] });
		assert.equal(failure.status, 'rejected');
		assert.equal(failure.reason.name, name + '.Error');
		assert.equal(failure.reason.message, 'deliberate');
		off();
		await flush('method return and error');
		assert.deepEqual(await contender.busCall('RequestName', 'su', [name, 2]), [1]);
		await flush('replace');
		assert.deepEqual(await contender.busCall('ReleaseName', 's', [name]), [1]);
		await flush('restore queued owner');
		assert.deepEqual(await owner.busCall('RequestName', 'su', [second, 0]), [1]);
		await flush('second name');
		// Observe the release and unique-name death before the next call.
		const death = waitSignal(observer, 'NameOwnerChanged', [a, a, '']);
		owner.close();
		await death;
		await flush('disconnect releases owned names');
		assert.deepEqual(await observer.busCall('NameHasOwner', 's', [name]), [false]);
		await assert.rejects(observer.call(request), { name: BUS + '.Error.ServiceUnknown' });
		await assert.rejects(observer.busCall('GetNameOwner', 's', [second]), { name: BUS + '.Error.NameHasNoOwner' });
		await observer.busCall('RemoveMatch', 's', [signalRule]);
		await flush('remove match');
		contender.signal(event);
		await contender.busCall('GetId');
		await flush('removed subscription stays removed');
		assert.equal(frames(observer).filter(m => m.member === 'Changed').length, 2);
		return { guid: observer.guid, streams, checkpoints };
	} finally {
		for (const peer of peers) peer.close();
		daemon?.close();
		if (native) await native.close();
		session.bus?.raise(15);
		await session.bus?.exited;
	}
}
const [mode, variant, guid] = process.argv.slice(2);
if (['wasm', 'js', 'native'].includes(mode)) {
	const result = await run(mode, variant, guid);
	console.log(JSON.stringify(result));
	process.exit(0);
}

function child(implementation, endian, seed) {
	const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), implementation, endian, ...(seed ? [seed] : [])], { encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
	if (r.error || r.status !== 0) throw Error(implementation + ' child failed: ' + (r.error ?? r.stderr + r.stdout));
	return JSON.parse(r.stdout.trim().split('\n').at(-1));
}
function compare(reference, candidate, label) {
	assert.equal(candidate.guid, reference.guid, label + ': GUID');
	let bytes = 0, frames = 0;
	for (const [i, stream] of reference.streams.entries()) {
		const actual = candidate.streams[i];
		assert.equal(actual.frames.length, stream.frames.length, label + ': peer ' + i + ' frame count');
		for (const [j, hex] of stream.frames.entries()) {
			if (actual.frames[j] !== hex) {
				const decode = h => snapshot(parseMessage(Uint8Array.from(Buffer.from(h, 'hex')).buffer));
				console.error(label, 'peer', i, 'frame', j, '\nexpected:', decode(hex), '\nactual:', decode(actual.frames[j]));
				assert.equal(actual.frames[j], hex, label + ': peer ' + i + ' frame ' + j);
			}
			frames++;
		}
		for (const direction of ['toBus', 'fromBus']) {
			const expected = Buffer.from(stream[direction].join(''), 'hex');
			assert.deepEqual(Buffer.from(actual[direction].join(''), 'hex'), expected, label + ': peer ' + i + ' ' + direction);
			bytes += expected.length;
		}
	}
	assert.deepEqual(candidate.checkpoints, reference.checkpoints, label + ': checkpoint frame counts');
	console.log('PASS ' + label + ': ' + frames + ' ordered frames, ' + bytes + ' bidirectional bytes, 3 peers');
}
const evidence = process.env.DBUS_ORDER_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });
const save = async (name, result) => {
	if (evidence) await writeFile(join(evidence, name + '.json'), JSON.stringify(result, null, 2) + '\n');
};
for (const endian of ['little', 'big']) {
	const reference = child('wasm', endian);
	const candidate = child('js', endian, reference.guid);
	await save('wasm-' + endian, reference);
	await save('js-' + endian, candidate);
	compare(reference, candidate, 'independent GLib/JS ' + endian);
}
if (process.argv.includes('--native')) {
	const reference = child('native', 'little');
	const candidate = child('js', 'little', reference.guid);
	await save('freedesktop-little', reference);
	await save('js-freedesktop-guid', candidate);
	try {
		compare(reference, candidate, 'freedesktop dbus-daemon/JS');
	} catch (error) {
		console.error('Native freedesktop daemon is not the GLib oracle:', error.message.slice(0, 500));
		process.exitCode = 1;
	}
}
