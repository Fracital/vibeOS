// Compile the descriptor and registry to the private .parity directory
// as described in STATUS.md before running this test.
const assert = require('node:assert/strict');
const test = require('node:test');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const parity = resolve(__dirname, '../../../../.parity');
const { port, createPort } = require(resolve(parity, 'notifyd-registry/xfce/notifyd/port.js'));
const { port: configPort } = require(resolve(parity, 'notifyd-registry/xfce/notifyd/notifyd-config/port.js'));
const { NativePortRegistry, NativePortRuntime, enabledNativePorts } = require(resolve(parity, 'notifyd-registry/vgtk/platform/nativePorts.js'));

test('native notifyd is on by default with per-port and native-all opt-outs', () => {
	const registry = new NativePortRegistry([port]);
	assert.deepEqual(registry.metadata('?native-notifyd=0'), []);
	assert.deepEqual(registry.metadata('?native-all=0'), []);
	assert.deepEqual(registry.metadata(''), registry.metadata('?native-notifyd=1'));
	assert.deepEqual(registry.metadata('?native-notifyd=1'), [{
		id: 'notifyd', replaces: ['xfce4-notifyd'],
		busNames: ['org.freedesktop.Notifications', 'org.xfce.Notifyd'], startup: 'boot',
	}]);
	assert.equal(registry.program('/usr/lib/xfce4/notifyd/xfce4-notifyd'), 'notifyd');
	assert.ok(!enabledNativePorts('?native-all=1&native-notifyd=0').includes('notifyd'));
});

test('settings dialog is on by default, independently switchable, on-demand and per-launch', async () => {
	const registry = new NativePortRegistry([port, configPort]);
	assert.equal(registry.route('', ['xfce4-notifyd-config']), 'gui');
	assert.equal(registry.route('?native-notifyd-config=0', ['xfce4-notifyd-config']), 'wasm');
	assert.equal(registry.route('?native-all=0', ['xfce4-notifyd-config']), 'wasm');
	assert.deepEqual(registry.metadata('?native-notifyd=0&native-notifyd-config=1'), [{
		id: 'notifyd-config', replaces: ['xfce4-notifyd-config'], busNames: [], startup: 'on-demand', cliNames: ['xfce4-notifyd-config'],
	}]);
	assert.equal(registry.route('?native-notifyd-config=1', ['xfce4-notifyd-config', '--version']), 'cli');
	assert.equal(registry.route('?native-notifyd-config=1', ['xfce4-notifyd-config', '--bogus']), 'cli');
	assert.equal(configPort.instancePolicy, 'per-launch');
	assert.equal(registry.route('?native-notifyd-config=1', ['xfce4-notifyd-config']), 'gui');
	assert.equal(registry.route('?native-notifyd=0&native-notifyd-config=1', ['xfce4-notifyd']), 'wasm');
	assert.equal(registry.route('?native-notifyd=1&native-notifyd-config=0', ['xfce4-notifyd-config']), 'wasm');
	assert.deepEqual(registry.metadata('?native-notifyd=0&native-notifyd-config=0'), []);
});

test('settings descriptor forwards upstream center and icon hints without changing Glade size', async () => {
	const options = [], subscriptions = new Set();
	let disconnected = false;
	const subscribe = () => {
		const token = {};
		subscriptions.add(token);
		return () => subscriptions.delete(token);
	};
	const channel = {
		hasProperty: async () => false,
		getProperty: async (_key, fallback) => fallback,
		setProperty: async () => {},
		resetProperty: async () => {},
		prefetch: async () => {},
		connect: () => 1,
		disconnect: () => { disconnected = true; },
	};
	const worker = await configPort.start({
		openView: async value => { options.push(value); },
	}, {
		id: 'notifyd-config:1', send: () => {},
		services: {
			xfconf: { channel: () => channel },
			bus: { subscribe }, garcon: { subscribe },
			fs: {}, env: {}, icons: {}, launcher: {},
		},
	});
	assert.deepEqual(options, [{
		title: 'Notifications', iconName: 'org.xfce.notification',
		position: 'center-on-parent', width: 550, height: 600, resizable: true,
	}]);
	await worker.dispose();
	assert.equal(disconnected, true);
	assert.equal(subscriptions.size, 0);
});

test('native port runtime owns names on startup, releases names on stop and retains SQLite history across restarts', async () => {
	const source = name => import(pathToFileURL(resolve(parity, 'notifyd-dbus/wasm/xfce/dbus-wasm', name)).href);
	const { GDBusDaemon } = await source('gdbus-daemon.mjs');
	const { DBusWasmRouter } = await source('dbus-wasm-host.mjs');
	const { DBusClient } = await source('dbus-js-client.mjs');
	const { readBody } = await source('dbus-wire.mjs');
	const router = new DBusWasmRouter();
	const daemon = new GDBusDaemon();
	router.registerBus('session', peer => daemon.accept(peer));
	const client = await DBusClient.connect(router);
	const settings = new Map();
	const messages = [];
	const views = new Set();
	const name = 'org.freedesktop.Notifications';
	const { default: loadEngine } = await import(pathToFileURL(resolve(parity, 'notifyd-sqlite/notifyd-sqlite.mjs')).href);
	const registry = new NativePortRegistry([createPort(loadEngine)]);
	const files = new Map();
	const adapter = {
		services: {
			xfconf: { channel: () => ({
				hasProperty: async key => settings.has(key),
				getProperty: async (key, fallback) => settings.get(key) ?? fallback,
				setProperty: async (key, value) => { settings.set(key, value); },
				resetProperty: async key => { settings.delete(key); },
				prefetch: async () => {}, connect: () => 1, disconnect: () => {},
			}) },
			display: { monitors: () => [{ id: 'primary', x: 0, y: 0, width: 800, height: 600, workarea: { x: 0, y: 40, width: 800, height: 560 }, scale: 1, primary: true }], activeMonitor: () => 'primary', subscribe: () => () => {} },
			icons: { lookup: async () => undefined },
			garcon: { listApplications: async () => [] },
			env: { HOME: '/home/user' },
			theme: { loadComponent: async () => '' },
			fs: {
				releaseUrl: () => {},
				mkdir: async () => {},
				readDir: async path => [...files.keys()].filter(key => key.startsWith(path + '/')).map(key => key.slice(path.length + 1)),
				readFile: async path => files.get(path).slice(),
				writeFileAtomic: async (path, bytes) => { files.set(path, bytes.slice()); },
				stat: async path => ({ size: files.get(path).length }),
			},
		},
		connectDBus: () => DBusClient.connect(router),
		readDBusBody: readBody,
		openView: async (id, options) => { assert.equal(options.kind, 'popup'); views.add(id); },
		closeView: async id => { views.delete(id); },
		send: (id, message) => messages.push({ id, ...message }),
	};
	const disabled = new NativePortRuntime(registry, '?native-notifyd=0', adapter);
	const enabled = new NativePortRuntime(registry, '?native-notifyd=1', adapter);
	try {
		await disabled.startBoot();
		assert.equal(disabled.replaces('xfce4-notifyd'), false);
		assert.deepEqual(await client.busCall('NameHasOwner', 's', [name]), [false]);
		await enabled.startBoot();
		assert.equal(enabled.ready('notifyd'), true);
		assert.deepEqual([...views], ['notifyd']);
		assert.deepEqual(await client.busCall('NameHasOwner', 's', [name]), [true]);
		const [id] = await client.call({
			destination: name, path: '/org/freedesktop/Notifications', interface: name, member: 'Notify',
			signature: 'susssasa{sv}i', values: ['App', 0, '', 'Native', 'Body', [], [], 0],
		});
		assert.equal(id, 1);
		assert.ok(messages.some(message => message.type === 'bubble' && message.payload.summary === 'Native'));
		await enabled.receive('notifyd', { type: 'dismiss', payload: { id, version: 1 } });
		assert.ok(messages.some(message => message.type === 'remove' && message.payload.id === id));
		await enabled.dispose();
		assert.deepEqual(await client.busCall('NameHasOwner', 's', [name]), [false]);
		assert.equal(views.size, 0);

		settings.set('/notification-log', true);
		settings.set('/log-level', 'always');
		const logging = new NativePortRuntime(registry, '?native-notifyd=1', adapter);
		await logging.startBoot();
		await client.call({
			destination: name, path: '/org/freedesktop/Notifications', interface: name, member: 'Notify',
			signature: 'susssasa{sv}i', values: ['App', 0, '', 'Saved', 'Body', [], [], 0],
		});
		await logging.dispose();
		assert.ok(files.has('/home/user/.cache/xfce4/notifyd/log.sqlite'));
		const reopened = new NativePortRuntime(registry, '?native-notifyd=1', adapter);
		await reopened.startBoot();
		const [entries] = await client.call({
			destination: 'org.xfce.Notifyd', path: '/org/xfce/Notifyd', interface: 'org.xfce.Notifyd.Log',
			member: 'List', signature: 'sub', values: ['', 20, false],
		});
		assert.equal(entries.length, 1);
		assert.equal(entries[0][6], 'Saved');
		await reopened.dispose();
		assert.deepEqual(await client.busCall('NameHasOwner', 's', [name]), [false]);
		assert.equal(views.size, 0);

		// xfce_notify_daemon_init: a history that cannot open leaves the daemon
		// running without a log, and the bad file is kept as it is
		const bad = new TextEncoder().encode('not a database, keep me');
		files.set('/home/user/.cache/xfce4/notifyd/log.sqlite', bad);
		const unlogged = new NativePortRuntime(registry, '?native-notifyd=1', adapter);
		await unlogged.startBoot();
		assert.equal(unlogged.ready('notifyd'), true);
		const [shown] = await client.call({
			destination: name, path: '/org/freedesktop/Notifications', interface: name, member: 'Notify',
			signature: 'susssasa{sv}i', values: ['App', 0, '', 'Unlogged', 'Body', [], [], 0],
		});
		assert.ok(shown > 0);
		await assert.rejects(client.call({
			destination: 'org.xfce.Notifyd', path: '/org/xfce/Notifyd', interface: 'org.xfce.Notifyd.Log',
			member: 'List', signature: 'sub', values: ['', 20, false],
		}), /Log is unavailable/);
		assert.deepEqual(files.get('/home/user/.cache/xfce4/notifyd/log.sqlite'), bad);
		await unlogged.dispose();
	} finally {
		await disabled.dispose();
		await enabled.dispose();
		client.close();
		daemon.close();
	}
});
