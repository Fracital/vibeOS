// Compile the daemon and vgtk client to .parity/xfconfd-test first.
// No browser, host configuration, or shared rootfs is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../..');
const built = path.join(root, '.parity/xfconfd-test');
const { XfconfBackendPerchannelXml } = require(path.join(built, 'xfce/xfconfd/xfconf-backend-perchannel-xml.js'));
const { XfconfDaemon } = require(path.join(built, 'xfce/xfconfd/xfconf-daemon.js'));
const { XfconfClient } = require(path.join(built, 'vgtk/platform/xfconfChannel.js'));
const { nativeXfconfEnabled, startNativeXfconfd } = require(path.join(built, 'xfce/xfconfd/xfconfd.worker.js'));
const { port } = require(path.join(built, 'xfce/xfconfd/port.js'));
const { pathToFileURL } = require('node:url');
const { setTimeout: sleep } = require('node:timers/promises');

const stem = '/xfce4/xfconf/xfce-perchannel-xml';
const userDir = '/home/user/.config' + stem;
const systemDir = '/etc/xdg' + stem;
const xml = (name, body) => '<?xml version="1.1" encoding="UTF-8"?>\n\n<channel name="' + name + '" version="1.0">\n' + body + '</channel>\n';
const variant = (signature, value) => ({ signature, value });
function memoryFs() {
	const files = new Map();
	const events = [];
	return {
		files, events,
		async readFile(file) {
			if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
			return files.get(file).slice();
		},
		async readDir(dir) {
			return [...files.keys()].filter(file => file.startsWith(dir + '/') && !file.slice(dir.length + 1).includes('/')).map(file => file.slice(dir.length + 1));
		},
		async mkdir(dir, recursive) { events.push(['mkdir', dir, recursive]); },
		async writeFile(file, bytes) { events.push(['write', file]); files.set(file, bytes.slice()); },
		async sync(file) { events.push(['sync', file]); },
		async rename(from, to) {
			events.push(['rename', from, to]);
			files.set(to, await this.readFile(from));
			files.delete(from);
		},
		async unlink(file) {
			if (!files.delete(file)) throw new Error('missing');
			events.push(['unlink', file]);
		},
	};
}
function setup(fs) {
	return new XfconfDaemon(new XfconfBackendPerchannelXml(fs, {
		configHome: '/home/user/.config', configDirs: ['/etc/xdg'],
		user: { name: 'user', groups: ['staff'] }, saveDelay: 60000,
		onError(error) { throw error; },
	}));
}
function put(fs, file, data) { fs.files.set(file, new TextEncoder().encode(data)); }
function get(fs, file) { return new TextDecoder().decode(fs.files.get(file)); }
async function until(predicate) {
	for (let i = 0; i < 100; i++) {
		if (predicate()) return;
		await sleep(5);
	}
	assert.fail('signal did not arrive');
}

test('upstream XML layout, ordered property tree, escaping, typed arrays and atomic rename', async () => {
	const fs = memoryFs();
	const daemon = setup(fs);
	const values = [
		['/branch/z', variant('s', '<&>"\'\r\n\t')],
		['/branch', variant('b', true)],
		['/branch/a', variant('av', [variant('i', -7), variant('t', 18446744073709551615n), variant('s', 'x')])],
		['/empty', variant('av', [])],
		['/double', variant('d', 0.1)],
		['/byte', variant('y', 255)],
	];
	for (const [key, value] of values) await daemon.set('sample', key, value);
	await daemon.dispose();
	const file = userDir + '/sample.xml';
	assert.equal(get(fs, file), xml('sample',
		'  <property name="branch" type="bool" value="true">\n' +
		'    <property name="z" type="string" value="&lt;&amp;&gt;&quot;&apos;&#xD;&#xA;&#x9;"/>\n' +
		'    <property name="a" type="array">\n' +
		'      <value type="int" value="-7"/>\n' +
		'      <value type="uint64" value="18446744073709551615"/>\n' +
		'      <value type="string" value="x"/>\n' +
		'    </property>\n' +
		'  </property>\n' +
		'  <property name="empty" type="array">\n  </property>\n' +
		'  <property name="double" type="double" value="0.10000000000000001"/>\n' +
		'  <property name="byte" type="uchar" value="255"/>\n'));
	assert.deepEqual(fs.events.slice(-4), [
		['mkdir', userDir, true], ['write', file + '.new'], ['sync', file + '.new'], ['rename', file + '.new', file],
	]);
	const restarted = setup(fs);
	assert.deepEqual({ ...await restarted.getAll('sample', '/') }, Object.fromEntries(values));
	await restarted.dispose();
});

test('system defaults, locked user/group properties, user overrides and recursive reset', async () => {
	const fs = memoryFs();
	put(fs, systemDir + '/settings.xml', xml('settings',
		'  <property name="branch" type="empty">\n' +
		'    <property name="value" type="int" value="4"/>\n' +
		'    <property name="lock" type="string" value="default" locked="@staff"/>\n' +
		'  </property>\n'));
	put(fs, userDir + '/settings.xml', xml('settings',
		'  <property name="branch" type="empty">\n' +
		'    <property name="value" type="int" value="9"/>\n' +
		'    <property name="lock" type="string" value="override"/>\n' +
		'    <property name="custom" type="bool" value="true"/>\n' +
		'  </property>\n'));
	const daemon = setup(fs);
	assert.deepEqual(await daemon.get('settings', '/branch/lock'), variant('s', 'default'));
	assert.equal(await daemon.isPropertyLocked('settings', '/branch/lock'), true);
	await assert.rejects(daemon.set('settings', '/branch/lock', variant('s', 'new')), { name: 'org.xfce.Xfconf.Error.PermissionDenied' });
	assert.deepEqual(await daemon.get('settings', '/branch/value'), variant('i', 9));
	await daemon.reset('settings', '/branch', true);
	assert.deepEqual(await daemon.get('settings', '/branch/value'), variant('i', 4));
	assert.equal(await daemon.get('settings', '/branch/custom'), undefined);
	await daemon.reset('settings', '/', true);
	assert.equal(fs.files.has(userDir + '/settings.xml'), false);
	assert.equal(await daemon.propertyExists('settings', '/branch/value'), true);
	await daemon.dispose();
});

test('channel locks, no redundant signals, reset change/removal, vgtk direct cache', async () => {
	const fs = memoryFs();
	put(fs, systemDir + '/locked.xml', xml('locked', '  <property name="existing" type="int" value="4"/>\n').replace('version="1.0"', 'version="1.0" unlocked="root"'));
	const daemon = setup(fs);
	assert.equal(await daemon.isPropertyLocked('locked', '/not-created'), true);
	await assert.rejects(daemon.set('locked', '/existing', variant('i', 1)), { name: 'org.xfce.Xfconf.Error.PermissionDenied' });
	await daemon.set('locked', '/not-created', variant('i', 1));
	await sleep(10);
	const signals = [];
	daemon.subscribe((...args) => signals.push(args));
	const client = new XfconfClient(daemon);
	const channel = client.channel('test');
	await channel.setProperty('/value', 2);
	await until(() => signals.length === 1);
	assert.equal(await channel.getProperty('/value'), 2);
	await daemon.set('test', '/value', variant('i', 2));
	await sleep(10);
	assert.equal(signals.length, 1);
	await daemon.reset('test', '/value', false);
	await until(() => signals.length === 2);
	assert.deepEqual(signals.at(-1), ['test', '/value', undefined]);
	assert.equal(await channel.getProperty('/value'), undefined);
	client.dispose();
	await daemon.dispose();
});

test('validation and concurrent first writes do not lose data', async () => {
	const fs = memoryFs();
	const daemon = setup(fs);
	await Promise.all(Array.from({ length: 20 }, (_, i) => daemon.set('test', '/p' + i, variant('i', i))));
	assert.equal(Object.keys(await daemon.getAll('test', '/')).length, 20);
	await assert.rejects(daemon.getProperty('../escape', '/x'), { name: 'org.xfce.Xfconf.Error.InvalidChannel' });
	await assert.rejects(daemon.getProperty('test', '/a//b'), { name: 'org.xfce.Xfconf.Error.InvalidProperty' });
	await assert.rejects(daemon.getProperty('test', '/missing'), { name: 'org.xfce.Xfconf.Error.PropertyNotFound' });
	assert.deepEqual({ ...await daemon.getAll('missing', '/') }, {});
	assert.equal(await daemon.isPropertyLocked('missing', '/x'), false);
	await daemon.dispose();
});

test('real JS bus: native name, D-Bus methods, typed variants, introspection and change signals', async () => {
	const base = pathToFileURL(path.join(root, '.parity/dbus-wasm/www/'));
	const { GDBusDaemon } = await import(new URL('gdbus-daemon.mjs', base));
	const { DBusWasmRouter } = await import(new URL('dbus-wasm-host.mjs', base));
	const { DBusClient } = await import(new URL('dbus-js-client.mjs', base));
	const { readBody } = await import(new URL('dbus-wire.mjs', base));
	const router = new DBusWasmRouter();
	const bus = new GDBusDaemon();
	router.registerBus('session', port => bus.accept(port));
	const owner = await DBusClient.connect(router);
	const peer = await DBusClient.connect(router);
	const service = 'org.xfce.Xfconf';
	const objectPath = '/org/xfce/Xfconf';
	let handle;
	try {
		const fs = memoryFs();
		const options = { fs, peer: owner, readBody, configHome: '/home/user/.config', configDirs: ['/etc/xdg'], user: { name: 'user', groups: [] } };
		assert.equal(nativeXfconfEnabled('?native-xfconfd=0'), false);
		assert.equal(nativeXfconfEnabled('?native-all=1'), true);
		assert.equal(nativeXfconfEnabled('?native-all=1&native-xfconfd=0'), false);
		assert.equal(await startNativeXfconfd({ ...options, search: '' }), undefined);
		assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [false]);
		handle = await startNativeXfconfd({ ...options, search: '?native-xfconfd=1' });
		assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [true]);
		const call = (member, signature, values, iface = service) => peer.call({ destination: service, path: objectPath, interface: iface, member, signature, values });
		const signals = [];
		await peer.busCall('AddMatch', 's', ["type='signal',interface='org.xfce.Xfconf'"]);
		peer.onSignal(signal => { if (signal.interface === service) signals.push(signal); });
		const value = variant('av', [variant('s', 'abc'), variant('t', 99n)]);
		await call('SetProperty', 'ssv', ['test', '/a', value]);
		assert.deepEqual(await call('GetProperty', 'ss', ['test', '/a']), [value]);
		assert.deepEqual(await call('GetAllProperties', 'ss', ['test', '/']), [[['/a', value]]]);
		assert.deepEqual(await call('PropertyExists', 'ss', ['test', '/a']), [true]);
		assert.deepEqual(await call('IsPropertyLocked', 'ss', ['test', '/a']), [false]);
		assert.match((await call('Introspect', '', [], 'org.freedesktop.DBus.Introspectable'))[0], /PropertyRemoved/);
		await until(() => signals.length === 1);
		assert.deepEqual(signals[0].values, ['test', '/a', value]);
		await call('ResetProperty', 'ssb', ['test', '/a', false]);
		await until(() => signals.length === 2);
		assert.equal(signals[1].member, 'PropertyRemoved');
		assert.deepEqual(signals[1].values, ['test', '/a']);
		await assert.rejects(call('GetProperty', 'ss', ['test', '/a']), { name: service + '.Error.PropertyNotFound' });
		await assert.rejects(call('GetProperty', 's', ['test']), { name: 'org.freedesktop.DBus.Error.InvalidArgs' });
		await handle.daemon.flush();
		assert.deepEqual(await call('ListChannels', '', []), [['test']]);
	} finally {
		await handle?.dispose();
		peer.close();
		owner.close();
		bus.close();
	}
});

test('shared port descriptor starts with guest env, provides a direct transport and releases its name', async () => {
	const base = pathToFileURL(path.join(root, '.parity/dbus-wasm/www/'));
	const { GDBusDaemon } = await import(new URL('gdbus-daemon.mjs', base));
	const { DBusWasmRouter } = await import(new URL('dbus-wasm-host.mjs', base));
	const { DBusClient } = await import(new URL('dbus-js-client.mjs', base));
	const { readBody } = await import(new URL('dbus-wire.mjs', base));
	const router = new DBusWasmRouter();
	const bus = new GDBusDaemon();
	router.registerBus('session', socket => bus.accept(socket));
	const peer = await DBusClient.connect(router);
	let handle;
	try {
		const fs = memoryFs();
		put(fs, '/etc/group', 'staff:x:1001:user\n');
		put(fs, systemDir + '/settings.xml', xml('settings', '  <property name="locked" type="int" value="3" locked="@staff"/>\n'));
		handle = await port.start({ connectDBus: () => DBusClient.connect(router), readDBusBody: readBody },
			{ services: { fs, env: { HOME: '/home/user', USER: 'user', XDG_CONFIG_DIRS: '/etc/xdg' } } });
		assert.deepEqual(port.replaces, ['xfconfd']);
		assert.deepEqual(port.busNames, ['org.xfce.Xfconf']);
		assert.deepEqual(await peer.busCall('NameHasOwner', 's', port.busNames), [true]);
		assert.deepEqual(await handle.transport.get('settings', '/locked'), variant('i', 3));
		await assert.rejects(handle.transport.set('settings', '/locked', variant('i', 4)), { name: 'org.xfce.Xfconf.Error.PermissionDenied' });
		await handle.dispose();
		handle = undefined;
		assert.deepEqual(await peer.busCall('NameHasOwner', 's', port.busNames), [false]);
	} finally {
		await handle?.dispose();
		peer.close();
		bus.close();
	}
});

test('boot process catches SIGTERM: main loop quits, pending writes flush, exit 0 and the name is released', async () => {
	const base = pathToFileURL(path.join(root, '.parity/dbus-wasm/www/'));
	const { GDBusDaemon } = await import(new URL('gdbus-daemon.mjs', base));
	const { DBusWasmRouter } = await import(new URL('dbus-wasm-host.mjs', base));
	const { DBusClient } = await import(new URL('dbus-js-client.mjs', base));
	const { readBody } = await import(new URL('dbus-wire.mjs', base));
	const router = new DBusWasmRouter();
	const bus = new GDBusDaemon();
	router.registerBus('session', socket => bus.accept(socket));
	const peer = await DBusClient.connect(router);
	const dispositions = new Map(), handlers = new Set(), exits = [];
	let exited;
	const done = new Promise(resolve => { exited = resolve; });
	const boot = {
		pid: 51, async stdout() {}, async stderr() {},
		async setSignalDisposition(signal, disposition) { dispositions.set(signal, disposition); },
		onSignal(handler) { handlers.add(handler); return () => handlers.delete(handler); },
		async exit(code) { exits.push(code); exited(); },
	};
	const raise = signal => { if (dispositions.get(signal) === 'catch') for (const handler of [...handlers]) handler(signal); };
	try {
		const fs = memoryFs();
		const handle = await port.start({ connectDBus: () => DBusClient.connect(router), readDBusBody: readBody },
			{ process: boot, pid: 51, services: { fs, env: { HOME: '/home/user', USER: 'user' } } });
		assert.deepEqual([1, 2, 3, 10, 13, 15].map(signal => dispositions.get(signal)), ['catch', 'catch', 'catch', 'catch', 'ignore', 'catch']);
		await handle.transport.set('pending', '/x', variant('i', 7));
		// SIGUSR1 is SIGNAL_RESTART, which upstream leaves unimplemented.
		raise(10);
		await sleep(50);
		assert.deepEqual(exits, []);
		raise(15);
		await done;
		assert.deepEqual(exits, [0]);
		assert.match(new TextDecoder().decode(fs.files.get('/home/user/.config/xfce4/xfconf/xfce-perchannel-xml/pending.xml')), /<property name="x" type="int" value="7"\/>/);
		assert.deepEqual(await peer.busCall('NameHasOwner', 's', port.busNames), [false]);
		await handle.dispose();
	} finally {
		peer.close();
		bus.close();
	}
});

test('machine ID uses compiled GLib path, fallback only on read failure and strict validation', async () => {
	const { readMachineId, machineIdPath } = require(path.join(root, '.parity/xfconfd-test/xfce/xfconfd/xfconfd.worker.js'));
	const id = '0123456789abcdef0123456789abcdef';
	const enc = new TextEncoder();
	const read = entries => ({ async readFile(name) {
		if (!Object.hasOwn(entries, name)) throw Object.assign(Error('missing'), { code: 'ENOENT' });
		return enc.encode(entries[name]);
	} });
	assert.equal(await readMachineId(read({ [machineIdPath]: id + '\n', '/etc/machine-id': 'bad' })), id);
	assert.equal(await readMachineId(read({ '/etc/machine-id': id + '\n' })), id);
	for (const bad of [id, id.toUpperCase() + '\n', '0'.repeat(32) + '\n', id + '\n\n']) {
		await assert.rejects(readMachineId(read({ [machineIdPath]: bad, '/etc/machine-id': id + '\n' })), {
			message: 'Invalid machine ID in ' + machineIdPath + ' or /etc/machine-id',
		});
	}
	await assert.rejects(readMachineId(read({})), {
		message: 'Unable to load ' + machineIdPath + ' or /etc/machine-id: Failed to open file \u201c' + machineIdPath + '\u201d: No such file or directory',
	});
});

test('locking group cache rebuilds on newer st_mtime or stat failure', async () => {
	const { guestLockingUser } = require(path.join(built, 'xfce/xfconfd/xfconf-locking-utils.js'));
	const fs = memoryFs();
	let mtime = 1000;
	fs.stat = async name => {
		assert.equal(name, '/etc/group');
		if (!fs.files.has(name)) throw new Error('missing');
		return { mtime, directory: false, size: fs.files.get(name).length };
	};
	const user = guestLockingUser('user', fs);
	const daemon = new XfconfDaemon(new XfconfBackendPerchannelXml(fs, {
		configHome: '/home/user/.config', configDirs: ['/etc/xdg'], user,
	}));
	const add = name => put(fs, systemDir + '/' + name + '.xml',
		xml(name, '<property name="group" type="int" value="1" locked="@staff"/>'));
	try {
		put(fs, '/etc/group', 'staff:x:1001:user\n');
		add('first');
		assert.equal(await daemon.isPropertyLocked('first', '/group'), true);
		put(fs, '/etc/group', 'staff:x:1001:other\n');
		mtime = 1999;
		add('same-second');
		assert.equal(await daemon.isPropertyLocked('same-second', '/group'), true);
		mtime = 2000;
		add('new-second');
		assert.equal(await daemon.isPropertyLocked('new-second', '/group'), false);
		put(fs, '/etc/group', 'staff:x:1001:other\nstaff:x:1001:user\n');
		mtime = 3000;
		add('duplicate');
		assert.equal(await daemon.isPropertyLocked('duplicate', '/group'), true);
		fs.files.delete('/etc/group');
		add('missing');
		assert.equal(await daemon.isPropertyLocked('missing', '/group'), false);
		// Loaded channels retain their lock state; only new parse callbacks recheck.
		assert.equal(await daemon.isPropertyLocked('first', '/group'), true);
	} finally { await daemon.dispose(); }
});
