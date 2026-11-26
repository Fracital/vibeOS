// The test uses the block-devices owner's real compiled registry and the
// actual UDisks2 service, with disposable guest regular files only.
// BLOCK_REGISTRY_TEST_MODULE=/.../blockRegistry.js node --test ...
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSystemBus, combineBusRouters } from './dbus-system.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { DBusWasmRouter, startProcess } from './dbus-wasm-host.mjs';
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { header, makeMessage, parseMessage, readBody, TYPE, BUS } from './dbus-wire.mjs';
import { UDISKS } from './udisks2-service.mjs';
import { createGuestFdGrants } from './dbus-fd-grants.mjs';
import { KernelFs, OP } from '../session-wasm/www/kernel-fs.mjs';

const { BlockRegistry } = createRequire(import.meta.url)(process.env.BLOCK_REGISTRY_TEST_MODULE);
const root = '/org/freedesktop/UDisks2';
const manager = root + '/Manager';
const request = { destination: UDISKS, path: manager, interface: UDISKS + '.Manager',
	member: 'LoopSetup', signature: 'ha{sv}', values: [0, []] };
const list = { destination: UDISKS, path: root, interface: 'org.freedesktop.DBus.ObjectManager', member: 'GetManagedObjects' };
const unknown = BUS + '.Error.ServiceUnknown';

// Only the trusted process-side fixture can mint or claim grants. It
// models the pending kernel ABI, not a production guest FD exporter.
function grants(pid) {
	const pending = new Map();
	const identity = { pid, claimGrant(token) {
		const lease = pending.get(token);
		pending.delete(token);
		if (!lease) throw Error('Grant not owned by this connection');
		return lease;
	}};
	return {
		identity,
		mint(lease) {
			const token = randomUUID();
			pending.set(token, lease);
			return token;
		},
		get size() { return pending.size; },
		close() {
			for (const lease of pending.values()) lease.release();
			pending.clear();
		},
	};
}

async function connect(system, identity, little = true, unixFds = true) {
	return DBusClient.connect({
		whenBus: system.router.whenBus,
		connect: bus => system.router.connect(bus, { guestIdentity: identity }),
	}, 'system', { little, unixFds, timeout: 3000 });
}

function backing(bytes, release = () => {}) {
	return { name: '/tmp/disposable.img', size: bytes.length, readOnly: false,
		read: async (offset, length) => bytes.slice(offset, offset + length),
		write: async (offset, data) => bytes.set(data, offset), flush: async () => {}, release };
}

for (const little of [true, false]) test('system isolation, activation, policy and scoped FD grants (' + (little ? 'LE' : 'BE') + ')', async () => {
	const registry = new BlockRegistry();
	const session = new GDBusDaemon();
	const sessionRouter = new DBusWasmRouter();
	sessionRouter.registerBus('session', port => session.accept(port));
	const alice = grants(100), bob = grants(101);
	const leases = new Map();
	let calls = 0, released = 0;
	const system = createSystemBus({ registry, providers: {
		async loopSetup({ fdLease }) {
			calls++;
			const info = registry.attachLoop(fdLease.backing);
			leases.set(info.path, fdLease);
			return info;
		},
	} });
	const router = combineBusRouters(sessionRouter, system.router);
	const a = await connect(system, alice.identity, little);
	const b = await connect(system, bob.identity, little);
	const plain = await connect(system, null, little);
	const desktop = await DBusClient.connect(router);
	try {
		assert.equal(system.registry, registry);
		assert.equal(system.address, 'wasm:bus=system');
		assert.notEqual(a.guid, desktop.guid);
		assert.equal(a.uniqueName, desktop.uniqueName); // separate namespaces
		assert.equal(a.fdNegotiated, true);
		assert.equal(plain.fdNegotiated, false);
		assert.deepEqual(await a.busCall('ListActivatableNames'), [[UDISKS]]);
		assert.deepEqual(await a.busCall('NameHasOwner', 's', [UDISKS]), [false]);
		assert.deepEqual(await desktop.busCall('ListActivatableNames'), [[]]);
		await assert.rejects(desktop.call(list), { name: unknown });
		await assert.rejects(a.busCall('RequestName', 'su', [UDISKS, 0]), { name: BUS + '.Error.AccessDenied' });
		await assert.rejects(a.busCall('AddMatch', 's', ["eavesdrop='true'"]), { name: BUS + '.Error.AccessDenied' });
		await assert.rejects(a.call({ ...list, destination: b.uniqueName }), { name: BUS + '.Error.AccessDenied' });
		// Concurrent first calls share a single activation and the same registry.
		const [x, y] = await Promise.all([a.call(list), b.call(list)]);
		assert.deepEqual(x, y);
		assert.equal(x[0].length, 1);
		assert.deepEqual(await a.busCall('NameHasOwner', 's', [UDISKS]), [true]);
		const [owner] = await a.busCall('GetNameOwner', 's', [UDISKS]);
		const file = backing(new Uint8Array(8192).fill(0x5a));
		let token = alice.mint({ backing: file, release: () => released++ });
		await assert.rejects(b.call({ ...request, grants: [token] }), { name: BUS + '.Error.InvalidArgs' });
		assert.equal(alice.size, 1);
		await assert.rejects(a.call({ ...request, values: [1, []], grants: [token] }), { name: BUS + '.Error.InvalidArgs' });
		assert.equal(alice.size, 0);
		assert.equal(released, 1);
		token = alice.mint({ backing: file, release: () => released++ });
		await assert.rejects(plain.call({ ...request, grants: [token] }), /not negotiated/);
		await assert.rejects(a.call(request), /Invalid UNIX file descriptor|grant is unavailable/);
		const [path] = await a.call({ ...request, destination: owner, grants: [token] });
		assert.equal(path, root + '/block_devices/loop0');
		assert.equal(calls, 1);
		assert.equal(alice.size, 0);
		assert.equal(released, 1);
		assert.deepEqual(await registry.get('/dev/loop0').read(0, 512), new Uint8Array(512).fill(0x5a));
		await assert.rejects(a.call({ ...request, grants: [token] }), { name: BUS + '.Error.InvalidArgs' });
		assert.equal(calls, 1);
		await registry.detachLoop('/dev/loop0');
		leases.get('/dev/loop0').release();
		leases.delete('/dev/loop0');
		assert.equal(released, 2);
		// The unused second grant is released on the method reply.
		const second = alice.mint({ backing: file, release: () => released++ });
		const unused = alice.mint({ backing: file, release: () => released++ });
		await a.call({ ...request, grants: [second, unused] });
		assert.equal(released, 3);
		await registry.detachLoop('/dev/loop0');
		leases.get('/dev/loop0').release();
		leases.delete('/dev/loop0');
		assert.equal(released, 4);
	} finally {
		for (const lease of leases.values()) lease.release();
		for (const peer of [a,b,plain,desktop]) peer.close();
		alice.close(); bob.close(); system.close(); session.close();
	}
});

test('real kernel open description survives sender exit, unlink and rename', async () => {
	const fs = new KernelFs();
	await fs.start();
	const registry = new BlockRegistry();
	const pid = 300;
	const path = '/tmp/loop-image';
	const data = new Uint8Array(8192).fill(0x3c);
	fs.page('write', path, data);
	const ino = fs.page('stat', path).ino;
	const h = fs.run(pid, OP.OPEN, 0, 2, { ino }).value;
	const readOnly = fs.run(pid, OP.OPEN, 0, 0, { ino }).value;
	const sender = createGuestFdGrants(fs, pid);
	const outsider = createGuestFdGrants(fs, pid + 1);
	let lease;
	const off = registry.subscribe(() => {
		if (lease && !registry.list().length) { lease.release(); lease = null; }
	});
	const system = createSystemBus({ registry, providers: {
		async loopSetup({ fdLease }) {
			lease = fdLease;
			return registry.attachLoop(fdLease.backing);
		},
	} });
	const peer = await connect(system, sender.identity);
	const other = await connect(system, outsider.identity);
	try {
		await assert.rejects(outsider.mint([h]), { errno: 8 });
		const [ro] = await sender.mint([readOnly]);
		const roLease = sender.identity.claimGrant(ro);
		assert.equal(roLease.backing.readOnly, true);
		await assert.rejects(roLease.backing.write(0, new Uint8Array(1)), /read-only/);
		roLease.release();
		const [token] = await sender.mint([h]);
		await assert.rejects(other.call({ ...request, grants: [token] }), { name: BUS + '.Error.InvalidArgs' });
		await peer.call({ ...request, grants: [token] });
		assert.equal(registry.list().length, 1);
		// The sender loses every FD and its D-Bus connection. Rename and
		// unlink the old file, then create a different inode at the path.
		peer.close();
		sender.close();
		fs.releaseAll(pid);
		fs.page('rename', path, path + '.renamed');
		fs.page('unlink', path + '.renamed');
		fs.page('write', path, new Uint8Array(8192).fill(0xa5));
		const dev = registry.get('/dev/loop0');
		assert.deepEqual(await dev.read(0, 8192), data);
		await dev.write(1024, new Uint8Array(512).fill(0x11));
		assert.deepEqual(await dev.read(1024, 512), new Uint8Array(512).fill(0x11));
		assert.deepEqual(fs.page('read', path), new Uint8Array(8192).fill(0xa5));
		await other.call({ destination: UDISKS, path: root + '/block_devices/loop0',
			interface: UDISKS + '.Loop', member: 'Delete', signature: 'a{sv}', values: [[]] });
		assert.equal(lease, null);
		assert.equal(fs.handles.has(h), false);
		assert.equal(fs.inodes.has(ino), false);
		assert.deepEqual(registry.list(), []);
	} finally { off(); lease?.release(); peer.close(); other.close(); sender.close(); outsider.close(); system.close(); }
});

test('close listeners fire once; unused grants are released', async () => {
	const fs = new KernelFs();
	await fs.start();
	fs.page('write', '/tmp/unused', new Uint8Array(512));
	const pid = 400;
	const h = fs.run(pid, OP.OPEN, 0, 2, { ino: fs.page('stat', '/tmp/unused').ino }).value;
	const sender = createGuestFdGrants(fs, pid);
	const system = createSystemBus({ registry: new BlockRegistry() });
	const peer = await connect(system, sender.identity);
	let calls = 0, removed = 0;
	const closed = new Promise(resolve => peer.onClose(reason => {
		calls++;
		assert.ok(reason instanceof Error);
		resolve();
	}));
	peer.onClose(() => removed++)();
	try {
		await sender.mint([h]);
		fs.releaseAll(pid);
		assert.equal(fs.handles.has(h), true);
		system.close();
		await closed;
		peer.close();
		peer.onClose(() => removed++);
		assert.equal(calls, 1);
		assert.equal(removed, 0);
		assert.equal(fs.handles.has(h), false);
		await assert.rejects(peer.busCall('Hello'), /closed/);
	} finally { peer.close(); sender.close(); system.close(); }
});

test('pending FD call fails and releases retained backing when activation fails', async () => {
	const fs = new KernelFs();
	await fs.start();
	fs.page('write', '/tmp/activation-failure', new Uint8Array(512));
	const pid = 402;
	const h = fs.run(pid, OP.OPEN, 0, 2, { ino: fs.page('stat', '/tmp/activation-failure').ino }).value;
	const sender = createGuestFdGrants(fs, pid);
	const system = createSystemBus({ registry: new BlockRegistry(), providers: {
		async capabilities() { throw Error('test activation failure'); },
	} });
	const peer = await connect(system, sender.identity);
	try {
		const [token] = await sender.mint([h]);
		fs.releaseAll(pid);
		await assert.rejects(peer.call({ ...request, grants: [token] }), { name: unknown });
		assert.equal(fs.handles.has(h), false);
		assert.deepEqual(await peer.busCall('NameHasOwner', 's', [UDISKS]), [false]);
	} finally { peer.close(); sender.close(); system.close(); }
});

test('close rejects an outstanding call before notifying listeners', async () => {
	let activated;
	const pendingActivation = new Promise(resolve => activated = resolve);
	const daemon = new GDBusDaemon({ services: [['org.example.Stalled', ['test']]], onActivate: activated });
	const router = new DBusWasmRouter();
	router.registerBus('session', port => daemon.accept(port));
	const peer = await DBusClient.connect(router);
	let calls = 0;
	let reason;
	const closed = new Promise(resolve => peer.onClose(error => {
		calls++;
		reason = error;
		assert.equal(peer.pending.size, 0);
		resolve();
	}));
	try {
		const result = peer.call({ ...list, destination: 'org.example.Stalled' }).catch(error => error);
		await pendingActivation;
		daemon.close();
		await closed;
		assert.equal(await result, reason);
		assert.equal(calls, 1);
	} finally { peer.close(); daemon.close(); }
});

test('expired and partially rejected guest grant batches do not leak handles', async () => {
	const fs = new KernelFs();
	await fs.start();
	fs.page('write', '/tmp/expired', new Uint8Array(512));
	const pid = 401;
	const h = fs.run(pid, OP.OPEN, 0, 2, { ino: fs.page('stat', '/tmp/expired').ino }).value;
	const sender = createGuestFdGrants(fs, pid, { timeout: 10 });
	try {
		await assert.rejects(sender.mint([h, 0]), /Invalid guest open description/);
		assert.equal(fs.handles.get(h).holders.size, 1);
		const [token] = await sender.mint([h]);
		fs.releaseAll(pid);
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.throws(() => sender.identity.claimGrant(token), /Unknown guest FD grant/);
		assert.equal(fs.handles.has(h), false);
	} finally { sender.close(); fs.releaseAll(pid); }
});

// No fabricated FD list: the actual patched GLib GDBus C client opens a
// regular MEMFS file, creates a GUnixFDList (dup), closes its original fd,
// and sends LoopSetup. The trusted test host duplicates the actual stream
// again before GDBus releases its list. It never interprets 'h' as an fd.
test('real GLib WASM GUnixFDList -> retained guest file -> UDisks2', { skip: !process.env.DBUS_FD_PROBE }, async () => {
	const registry = new BlockRegistry(), sender = grants(201);
	let exported = 0, consumed = 0, released = 0, flushed = 0, lease;
	let resolveRead;
	const received = new Promise(resolve => resolveRead = resolve);
	const off = registry.subscribe(() => {
		if (lease && !registry.list().length) { lease.release(); lease = null; }
	});
	const system = createSystemBus({ registry, providers: {
		async loopSetup({ fdLease, message, handle }) {
			consumed++;
			assert.equal(handle, 0);
			assert.equal(header(message, 'fds'), 1);
			assert.equal(readBody(message)[0], 0);
			lease = fdLease;
			const data = await fdLease.backing.read(0, 8192);
			assert.deepEqual(data, new Uint8Array(8192).fill(0x5a));
			const info = registry.attachLoop(fdLease.backing);
			resolveRead();
			return info;
		},
	} });
	const url = new URL(process.env.DBUS_FD_PROBE, 'file:///');
	const factory = (await import(url)).default;
	const proc = startProcess(factory, {
		router: system.router, name: 'system-fd-probe', wasmUrl: url.href.replace(/\.mjs$/, '.wasm'),
		env: { DBUS_SYSTEM_BUS_ADDRESS: system.address, LANG: 'C.UTF-8' },
		onLine: (name, stream, text) => console.log(name, stream, text),
		fdTransport: {
			identity: sender.identity,
			exportFds(mod, id, fds) {
				assert.equal(fds.length, 1);
				const fd = fds[0];
				assert.notEqual(fd, 0);
				const stream = mod.FS.getStream(fd);
				assert.ok(stream);
				const dup = mod.FS.dupStream(stream);
				exported++;
				const file = {
					name: stream.path, size: 8192, readOnly: false,
					read: async (offset, length) => {
						const bytes = new Uint8Array(length);
						const n = mod.FS.read(dup, bytes, 0, length, offset);
						return bytes.slice(0, n);
					},
					write: async (offset, bytes) => { mod.FS.write(dup, bytes, 0, bytes.length, offset); },
					flush: async () => {
						const bytes = new Uint8Array(8192);
						const n = mod.FS.read(dup, bytes, 0, bytes.length, 0);
						assert.equal(n, bytes.length);
						assert.deepEqual(bytes, new Uint8Array(8192).fill(0x5a));
						flushed++;
					},
				};
				return [sender.mint({ backing: file, release() { released++; mod.FS.close(dup); } })];
			},
		},
	});
	try {
		for (const little of [true, false]) {
			const prefix = 'FD-WIRE-' + (little ? 'LE' : 'BE') + ' ';
			const line = await proc.waitFor(new RegExp('^' + prefix), 15000);
			const expected = Buffer.from(line.slice(prefix.length), 'hex');
			const actual = makeMessage({ type: TYPE.method_call, serial: 37,
				fields: { destination: UDISKS, path: manager, interface: request.interface, member: request.member, fds: 1 },
				signature: request.signature, values: request.values, little });
			assert.deepEqual(Buffer.from(actual), expected, prefix + 'exact GLib bytes');
			console.log('PASS ' + prefix + expected.length + ' exact bytes');
		}
		await proc.waitFor(/^LOOP /, 15000);
		await proc.waitFor(/^DETACHED$/, 15000);
		await received;
		assert.equal(await proc.exited, 0);
		assert.equal(exported, 1);
		assert.equal(consumed, 1);
		assert.equal(flushed, 1);
		assert.deepEqual(registry.list(), []);
		assert.equal(released, 1);
	} finally { off(); lease?.release(); sender.close(); system.close(); }
});
