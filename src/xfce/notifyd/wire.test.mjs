// Run with the bus source staged in the worktree's private .parity:
// git archive claude/js-dbus-bus wasm/xfce/dbus-wasm | tar -x -C .parity/notifyd-dbus
// node --test src/xfce/notifyd/wire.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotifydBus, registerNotifyd, notificationClosed, actionInvoked } from './notifyd-bus.ts';
import { XfceNotifyDaemon } from './xfce-notify-daemon.ts';

const base = new URL('../../../.parity/notifyd-dbus/wasm/xfce/dbus-wasm/', import.meta.url);
const { GDBusDaemon } = await import(new URL('gdbus-daemon.mjs', base));
const { DBusWasmRouter } = await import(new URL('dbus-wasm-host.mjs', base));
const { DBusClient } = await import(new URL('dbus-js-client.mjs', base));
const { readBody } = await import(new URL('dbus-wire.mjs', base));
const { planHelper, runHelper } = await import(new URL('dbus-helpers.mjs', base));
const name = 'org.freedesktop.Notifications';
const path = '/org/freedesktop/Notifications';

test('notifyd owns the real JS session bus and interoperates with notify-send', async () => {
	const router = new DBusWasmRouter();
	const daemon = new GDBusDaemon();
	router.registerBus('session', port => daemon.accept(port));
	const peer = await DBusClient.connect(router);
	const client = await DBusClient.connect(router);
	const bus = createNotifydBus(peer, readBody, () => {});
	const events = [];
	const map = new Map();
	const model = new XfceNotifyDaemon({
		settings: {
			hasProperty: async key => map.has(key),
			getProperty: async (key, fallback) => map.get(key) ?? fallback,
			setProperty: async (key, value) => { map.set(key, value); },
			resetProperty: async key => { map.delete(key); },
			prefetch: async () => {}, connect: () => 1, disconnect: () => {},
		},
		events: {
			show: (notification) => events.push(notification.properties),
			update: () => {}, remove: () => {}, opacity: () => {}, slide: () => {}, theme: () => {},
			closed: (id, reason) => notificationClosed(bus, id, reason),
			actionInvoked: (id, action) => actionInvoked(bus, id, action),
		},
	});
	let dispose;
	let quit = false;
	const call = (member, signature = '', values = [], iface = name) =>
		client.call({ destination: name, path, interface: iface, member, signature, values });
	try {
		await model.loadConfig();
		dispose = await registerNotifyd(bus, model, () => { quit = true; });
		assert.deepEqual(await client.busCall('GetNameOwner', 's', [name]), [peer.uniqueName]);
		assert.deepEqual(await call('GetServerInformation'), ['Xfce Notify Daemon', 'Xfce', '0.9.7', '1.2']);
		const [xml] = await call('Introspect', '', [], 'org.freedesktop.DBus.Introspectable');
		assert.ok(xml.includes('org.xfce.Notifyd'));
		assert.ok(xml.includes('NotificationClosed'));
		await assert.rejects(call('GetCapabilities', 's', ['bad']), { name: 'org.freedesktop.DBus.Error.InvalidArgs' });
		await assert.rejects(call('NoSuchMethod'), { name: 'org.freedesktop.DBus.Error.UnknownMethod' });
		const signals = [];
		await client.busCall('AddMatch', 's', ["type='signal',interface='org.freedesktop.Notifications'"]);
		client.onSignal(signal => {
			if (signal.interface === name) signals.push([signal.member, signal.values]);
		});
		const output = [];
		const argv = ['notify-send', '-a', 'Demo', '-u', 'critical', '-t', '0', '-i', 'dialog-information', '-p', 'Summary', 'Body'];
		assert.equal(await runHelper(planHelper(argv[0], argv), { router, pid: 123, write: (fd, text) => output.push([fd, text]), run: () => 0 }), 0);
		assert.deepEqual(output, [[1, '1']]);
		assert.equal(events[0].summary, 'Summary');
		assert.equal(events[0].iconName, 'dialog-information');
		assert.equal(events[0].urgency, 2);
		const [id] = await call('Notify', 'susssasa{sv}i', ['Demo', 0, '', 'Action', '', ['open', 'Open'], [], 0]);
		model.clickAction(id, 'open');
		await call('GetCapabilities');
		assert.deepEqual(signals, [['ActionInvoked', [id, 'open']], ['NotificationClosed', [id, 2]]]);
		await call('CloseNotification', 'u', [1]);
		await call('GetCapabilities');
		assert.deepEqual(signals.at(-1), ['NotificationClosed', [1, 3]]);
		await call('Quit', '', [], 'org.xfce.Notifyd');
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(quit, true);
		await dispose();
		dispose = undefined;
		assert.deepEqual(await client.busCall('NameHasOwner', 's', [name]), [false]);
	} finally {
		if (dispose) await dispose();
		model.dispose();
		bus.dispose();
		peer.close();
		client.close();
		daemon.close();
	}
});

function memorySettings() {
	const map = new Map();
	return {
		hasProperty: async key => map.has(key),
		getProperty: async (key, fallback) => map.get(key) ?? fallback,
		setProperty: async (key, value) => { map.set(key, value); },
		resetProperty: async key => { map.delete(key); },
		prefetch: async () => {}, connect: () => 1, disconnect: () => {},
	};
}

test('GDBus 2.86 error replies, standard interfaces and REPLACE_EXISTING name ownership', async () => {
	const router = new DBusWasmRouter();
	const daemon = new GDBusDaemon();
	router.registerBus('session', port => daemon.accept(port));
	const peer = await DBusClient.connect(router);
	const client = await DBusClient.connect(router);
	const other = await DBusClient.connect(router);
	const bus = createNotifydBus(peer, readBody, () => {}, async () => '0123456789abcdef0123456789abcdef');
	const model = new XfceNotifyDaemon({
		settings: memorySettings(),
		events: { show() {}, update() {}, remove() {}, opacity() {}, slide() {}, theme() {}, closed() {}, actionInvoked() {} },
	});
	let dispose;
	const call = (callPath, iface, member, signature = '', values = []) =>
		client.call({ destination: name, path: callPath, interface: iface, member, signature, values });
	try {
		// an owner that allows replacement loses the name to notifyd.
		assert.deepEqual(await other.busCall('RequestName', 'su', [name, 1]), [1]);
		await model.loadConfig();
		dispose = await registerNotifyd(bus, model, () => {});
		assert.deepEqual(await client.busCall('GetNameOwner', 's', [name]), [peer.uniqueName]);
		const quote = text => '\u201c' + text + '\u201d';
		await assert.rejects(call('/nowhere', name, 'Notify'), {
			name: 'org.freedesktop.DBus.Error.UnknownMethod', message: 'Object does not exist at path ' + quote('/nowhere'),
		});
		await assert.rejects(call(path, 'org.example.None', 'Ping'), {
			name: 'org.freedesktop.DBus.Error.UnknownMethod', message: 'No such interface ' + quote('org.example.None') + ' on object at path ' + path,
		});
		await assert.rejects(call(path, name, 'Nope'), { message: 'No such method ' + quote('Nope') });
		await assert.rejects(call(path, name, 'CloseNotification', 's', ['x']), {
			name: 'org.freedesktop.DBus.Error.InvalidArgs', message: 'Type of message, ' + quote('(s)') + ', does not match expected type ' + quote('(u)'),
		});
		await assert.rejects(call(path, 'org.freedesktop.DBus.Introspectable', 'Introspect', 's', ['x']), { name: 'org.freedesktop.DBus.Error.UnknownMethod' });
		const props = 'org.freedesktop.DBus.Properties';
		assert.deepEqual(await call(path, props, 'GetAll', 's', [name]), [[]]);
		await assert.rejects(call(path, props, 'Get', 'ss', [name, 'x']), { name: 'org.freedesktop.DBus.Error.InvalidArgs', message: 'No such property ' + quote('x') });
		await assert.rejects(call(path, props, 'GetAll', 's', ['org.example.None']), { message: 'No such interface ' + quote('org.example.None') });
		const [root] = await call('/', 'org.freedesktop.DBus.Introspectable', 'Introspect');
		assert.match(root, /<!-- GDBus 2\.86\.0 -->\n<node>\n  <node name="org"\/>\n<\/node>\n$/);
		const [xml] = await call(path, 'org.freedesktop.DBus.Introspectable', 'Introspect');
		assert.ok(xml.includes('<interface name="org.freedesktop.DBus.Properties">'));
		assert.ok(xml.includes('<method name="GetMachineId">'));
		assert.ok(xml.includes('org.freedesktop.DBus.Deprecated'));
		assert.deepEqual(await call('/nowhere', 'org.freedesktop.DBus.Peer', 'Ping'), []);
		assert.deepEqual(await call(path, 'org.freedesktop.DBus.Peer', 'GetMachineId'), ['0123456789abcdef0123456789abcdef']);
		await dispose();
		dispose = undefined;
		// without ALLOW_REPLACEMENT the owner keeps it and notifyd fails to start.
		// the replaced owner was queued, so it owns the name again; asking
		// again clears its ALLOW_REPLACEMENT flag.
		assert.deepEqual(await other.busCall('RequestName', 'su', [name, 0]), [4]);
		await assert.rejects(registerNotifyd(bus, model, () => {}), /could not own/);
	} finally {
		if (dispose) await dispose();
		model.dispose();
		bus.dispose();
		peer.close();
		client.close();
		other.close();
		daemon.close();
	}
});

import { readMachineId } from './notifyd-bus.ts';
test('machine ID follows the GLib file order and validation', async () => {
	const files = new Map([['/etc/machine-id', '0123456789abcdef0123456789abcdef\n']]);
	const read = async file => { if (!files.has(file)) throw Error('no ' + file); return new TextEncoder().encode(files.get(file)); };
	assert.equal(await readMachineId(read), '0123456789abcdef0123456789abcdef');
	files.set('/var/lib/dbus/machine-id', '0'.repeat(32) + '\n');
	await assert.rejects(readMachineId(read), /Invalid machine ID/);
	files.clear();
	await assert.rejects(readMachineId(read), /Unable to load \/var\/lib\/dbus\/machine-id or \/etc\/machine-id: no \/var/);
});

// the settings dialog's preview failed in a real session with "value is not
// iterable": its a{sv} must survive the actual wire encoder
test('settings preview Notify arguments encode and decode on the D-Bus wire', async () => {
	const { makeMessage, parseMessage, TYPE } = await import(new URL('dbus-wire.mjs', base));
	const { previewArgs } = await import('./config/model.ts');
	const values = previewArgs('1.2', 7);
	const bytes = makeMessage({ type: TYPE.method_call, serial: 1, fields: { path: '/org/freedesktop/Notifications', member: 'Notify' }, signature: 'susssasa{sv}i', values });
	const decoded = readBody(parseMessage(new Uint8Array(bytes)));
	assert.equal(decoded[0], 'Xfce4-notifyd settings');
	assert.deepEqual(decoded[5], ['button', 'Button']);
	assert.deepEqual(decoded[6].map(([key, variant]) => [key, variant.signature, variant.value]), [['image-path', 's', 'org.xfce.notification'], ['sender-pid', 'x', 7n]]);
	assert.equal(decoded[7], -1);
});
