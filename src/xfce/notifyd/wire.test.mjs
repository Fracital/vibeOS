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
