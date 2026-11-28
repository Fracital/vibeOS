import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SnBackend, gIoErrorInvalidArgument, snBackendHostParseNamePath} from './plugins/systray/sn-backend.ts';
import {watcherName, watcherPath} from './plugins/systray/sn-watcher.ts';
import {SnItem, snItemExtractPixbuf} from './plugins/systray/sn-item.ts';
import {SnPlugin} from './plugins/systray/sn-plugin.ts';

const props = 'org.freedesktop.DBus.Properties';
const daemon = 'org.freedesktop.DBus';
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const v = (signature, value) => ({signature, value});
const error = (name, message = name) => Object.assign(new Error(message), {name});

// one session bus connection (":1.1") with other peers simulated as remotes
function fakeBus() {
	const self = ':1.1';
	const exported = new Map(), remotes = new Map(), subs = new Set(), owners = new Map();
	const signals = [], calls = [], names = [];
	const deliver = signal => {
		for (const sub of [...subs]) {
			const m = sub.match;
			if (m.sender && signal.sender !== m.sender && owners.get(m.sender) !== signal.sender) continue;
			if (m.path && m.path !== signal.path || m.interfaceName && m.interfaceName !== signal.interfaceName || m.member && m.member !== signal.member) continue;
			sub.callback(signal);
		}
	};
	const ownerChanged = (name, old, owner) => deliver({sender: daemon, path: '/org/freedesktop/DBus', interfaceName: daemon, member: 'NameOwnerChanged', args: [name, old, owner]});
	const bus = {
		exportObject(path, iface, handlers, options) {
			assert.ok(options?.methods && options.introspectionXml);
			exported.set(path + '|' + iface, handlers);
			return () => exported.delete(path + '|' + iface);
		},
		async call(dest, path, iface, method, signature, args) {
			calls.push([dest, path, iface, method, args]);
			if (dest === daemon && method === 'GetNameOwner') {
				const owner = owners.get(args[0]);
				if (!owner) throw error('org.freedesktop.DBus.Error.NameHasNoOwner');
				return [owner];
			}
			const local = (dest === self || owners.get(dest) === self) && exported.get(path + '|' + iface);
			if (local) return await local[method](args, self);
			const remote = remotes.get((owners.get(dest) ?? dest) + '|' + path + '|' + iface);
			if (remote?.[method]) return await remote[method](args);
			throw error('org.freedesktop.DBus.Error.ServiceUnknown');
		},
		subscribe(match, callback) {
			const record = {match, callback};
			subs.add(record);
			return () => subs.delete(record);
		},
		emitSignal(path, interfaceName, member, signature, args) {
			signals.push([path, interfaceName, member, args]);
			deliver({sender: self, path, interfaceName, member, args});
		},
		async requestName(name) {
			names.push(name);
			if (owners.has(name)) throw Error('Could not own D-Bus name: ' + name);
			owners.set(name, self);
			ownerChanged(name, '', self);
		},
		async releaseName(name) {
			names.push('-' + name);
			owners.delete(name);
			ownerChanged(name, self, '');
		},
	};
	return {
		bus, exported, signals, calls, names, owners, subs,
		invoke: (path, iface, method, args, sender) => exported.get(path + '|' + iface)[method](args, sender),
		remote: (name, path, iface, handlers) => remotes.set(name + '|' + path + '|' + iface, handlers),
		remoteSignal: (sender, path, interfaceName, member, args = []) => deliver({sender, path, interfaceName, member, args}),
		ownerChanged,
	};
}

test('sn_backend watcher: both registration forms, properties, owner loss and finalize', async () => {
	const fake = fakeBus();
	const backend = new SnBackend(fake.bus, {haveDbusmenu: false});
	backend.start();
	await settle();
	assert.deepEqual(fake.names, [watcherName]);
	const p = (method, args) => fake.invoke(watcherPath, props, method, args, ':1.9');
	assert.deepEqual(await p('Get', [watcherName, 'ProtocolVersion']), [v('i', 0)]);
	assert.deepEqual(await p('Get', [watcherName, 'IsStatusNotifierHostRegistered']), [v('b', true)]);
	assert.throws(() => p('Get', [watcherName, 'Nope']), /No such property/);
	assert.throws(() => p('Set', [watcherName, 'ProtocolVersion', v('i', 2)]), /not writable/);
	const register = (service, sender) => fake.invoke(watcherPath, watcherName, 'RegisterStatusNotifierItem', [service], sender);
	await register('org.example.Tray', ':1.2');
	await register('/org/ayatana/NotificationItem/x', ':1.3');
	// a second registration of the same key replaces the first
	await register('/org/ayatana/NotificationItem/x', ':1.3');
	await assert.rejects(register('/item', ''), err => err.name === gIoErrorInvalidArgument && err.message === 'Invalid bus name');
	assert.deepEqual(fake.signals.filter(s => s[2] === 'StatusNotifierItemRegistered').map(s => s[3][0]),
		['org.example.Tray/StatusNotifierItem', ':1.3/org/ayatana/NotificationItem/x', ':1.3/org/ayatana/NotificationItem/x']);
	assert.deepEqual(await p('Get', [watcherName, 'RegisteredStatusNotifierItems']),
		[v('as', ['org.example.Tray/StatusNotifierItem', ':1.3/org/ayatana/NotificationItem/x'])]);
	// PropertiesChanged comes from the skeleton idle, after the signals
	await tick();
	const changed = fake.signals.filter(s => s[1] === props);
	assert.ok(changed.length >= 1);
	assert.equal(changed.at(-1)[3][0], watcherName);
	assert.deepEqual(changed.at(-1)[3][1], [['RegisteredStatusNotifierItems', v('as', ['org.example.Tray/StatusNotifierItem', ':1.3/org/ayatana/NotificationItem/x'])]]);
	fake.ownerChanged(':1.3', ':1.3', '');
	assert.deepEqual(fake.signals.at(-1), [watcherPath, watcherName, 'StatusNotifierItemUnregistered', [':1.3/org/ayatana/NotificationItem/x']]);
	assert.deepEqual(backend.getWatcherItems(), ['org.example.Tray/StatusNotifierItem']);
	assert.deepEqual(await fake.invoke(watcherPath, watcherName, 'RegisterStatusNotifierHost', ['org.example.Host'], ':1.4'), []);
	backend.unref();
	await settle();
	assert.equal(fake.exported.size, 0);
	assert.deepEqual(fake.names, [watcherName, '-' + watcherName]);
});

test('sn_backend: a second watcher loses the name but still hosts the items', async () => {
	const fake = fakeBus();
	fake.owners.set(watcherName, ':1.7');
	fake.remote(':1.7', watcherPath, props, {GetAll: async () => [[['RegisteredStatusNotifierItems', v('as', ['bad name/x', ':1.8/StatusNotifierItem'])]]]});
	const backend = new SnBackend(fake.bus, {haveDbusmenu: false});
	backend.start();
	await settle();
	assert.deepEqual(backend.getHostItems().map(item => item.key), [':1.8/StatusNotifierItem']);
	assert.equal(snBackendHostParseNamePath('org.a.b/c/d')?.objectPath, '/c/d');
	assert.equal(snBackendHostParseNamePath('noslash'), null);
	fake.ownerChanged(watcherName, ':1.7', '');
	assert.deepEqual(backend.getHostItems(), []);
	backend.unref();
});

test('sn_item properties, tooltip precedence, pixmaps and actions', async () => {
	const fake = fakeBus();
	let properties = [
		['Id', v('s', 'nm-applet')], ['Status', v('s', 'Active')], ['Title', v('s', 'Network')],
		['IconName', v('s', 'nm-signal')], ['IconAccessibleDesc', v('s', 'Signal 80%')], ['ItemIsMenu', v('b', false)],
		['IconPixmap', v('a(iiay)', [[1, 1, [255, 1, 2, 3]], [2, 1, [9, 9, 9]]])], ['Menu', v('o', '/Menu')],
	];
	const calls = [];
	fake.remote(':1.5', '/StatusNotifierItem', props, {GetAll: async args => { assert.deepEqual(args, ['org.kde.StatusNotifierItem']); return [properties]; }});
	fake.remote(':1.5', '/StatusNotifierItem', 'org.kde.StatusNotifierItem', {
		Activate: async args => { calls.push(['Activate', ...args]); return []; },
		SecondaryActivate: async args => { calls.push(['SecondaryActivate', ...args]); return []; },
		Scroll: async args => { calls.push(['Scroll', ...args]); return []; },
	});
	const item = new SnItem(fake.bus, {busName: ':1.5', objectPath: '/StatusNotifierItem', key: ':1.5/StatusNotifierItem', haveDbusmenu: false});
	const events = [];
	for (const signal of ['expose', 'seal', 'finish', 'tooltip-changed', 'icon-changed', 'menu-changed']) item.connect(signal, () => events.push(signal));
	item.start();
	await settle();
	assert.deepEqual(events, ['expose', 'icon-changed']);
	assert.equal(item.getName(), 'nm-applet');
	assert.deepEqual(item.getTooltip(), {title: 'Network', subtitle: 'Signal 80%'});
	assert.equal(item.isMenuOnly(), false);
	// without HAVE_DBUSMENU there is no menu, as in the wasm build
	assert.equal(item.getMenu(), null);
	assert.deepEqual([...item.getIcon().iconPixbuf.data], [1, 2, 3, 255]);
	item.activate(10.7, 20);
	item.secondaryActivate(1, 2);
	item.scroll(-2, 3);
	await tick();
	assert.deepEqual(calls, [['Activate', 10, 20], ['SecondaryActivate', 1, 2], ['Scroll', -2, 'horizontal'], ['Scroll', 3, 'vertical']]);
	// New* signals invalidate; the attention icon only counts with NeedsAttention
	properties = [...properties.filter(([n]) => n !== 'Status'), ['Status', v('s', 'Active')], ['AttentionIconName', v('s', 'nm-alert')],
		['ToolTip', v('(sa(iiay)ss)', ['', [], 'Wi-Fi', 'Connected'])]];
	fake.remoteSignal(':1.5', '/StatusNotifierItem', 'org.kde.StatusNotifierItem', 'NewToolTip');
	await settle();
	assert.deepEqual(item.getTooltip(), {title: 'Wi-Fi', subtitle: 'Connected'});
	assert.equal(item.getIcon().iconName, 'nm-signal');
	properties = [...properties.filter(([n]) => n !== 'Status'), ['Status', v('s', 'NeedsAttention')]];
	fake.remoteSignal(':1.5', '/StatusNotifierItem', 'org.kde.StatusNotifierItem', 'NewStatus');
	await settle();
	assert.equal(item.getIcon().iconName, 'nm-alert');
	properties = [...properties.filter(([n]) => n !== 'Status'), ['Status', v('s', 'Passive')]];
	fake.remoteSignal(':1.5', '/StatusNotifierItem', 'org.kde.StatusNotifierItem', 'NewStatus');
	await settle();
	assert.equal(events.includes('seal'), true);
	fake.ownerChanged(':1.5', ':1.5', '');
	assert.equal(events.at(-1), 'finish');
	item.unref();
	// an invalid bus name finishes on the next main loop iteration
	const bad = new SnItem(fake.bus, {busName: 'bad', objectPath: '/x', key: 'bad/x'});
	let finished = false;
	bad.connect('finish', () => { finished = true; });
	bad.start();
	assert.equal(finished, false);
	await tick();
	assert.equal(finished, true);
});

test('sn_item_extract_pixbuf keeps the largest well formed ARGB image', () => {
	assert.equal(snItemExtractPixbuf(v('s', 'x')), null);
	assert.equal(snItemExtractPixbuf(v('a(iiay)', [[2, 2, [1, 2, 3]]])), null);
	const pixbuf = snItemExtractPixbuf(v('a(iiay)', [[1, 1, [10, 20, 30, 40]], [2, 1, [1, 2, 3, 4, 5, 6, 7, 8]], [1, 1, [0, 0, 0, 0]]]));
	assert.deepEqual([pixbuf.width, pixbuf.height, ...pixbuf.data], [2, 1, 2, 3, 4, 1, 6, 7, 8, 5]);
});

function trayServices(fake) {
	return {
		bus: fake.bus,
		icons: {lookup: async (name, size) => ({url: 'icon:' + name + ':' + size, symbolic: false, path: name, size, scale: 1}), subscribe: () => () => {}},
		garcon: {listApplications: async () => [{id: 'nm-applet.desktop', name: 'Network Manager', icon: 'nm-device', categories: [], keywords: []}], subscribe: () => () => {}},
	};
}

function fakeChannel() {
	const writes = [];
	return {writes, setProperty: async (path, value) => { writes.push([path, value]); }, resetProperty: async path => { writes.push([path, null]); }};
}

test('sn_plugin without HAVE_DBUSMENU starts no backend, like the wasm panel', async () => {
	const fake = fakeBus();
	const plugin = new SnPlugin(trayServices(fake), fakeChannel(), '/plugins/plugin-3', {'known-items': ['a']}, () => {});
	plugin.configure({'known-items': ['a']}, 26, 1, 16, 0, 1);
	await settle();
	assert.equal(plugin.haveDbusmenu, false);
	assert.deepEqual(fake.names, []);
	assert.equal(fake.exported.size, 0);
	const state = await plugin.snapshot();
	assert.equal(state.haveDbusmenu, false);
	assert.deepEqual(state.buttons, []);
	assert.deepEqual(state.items.map(row => [row.tip, row.title, row.hidden]), [['a', 'a', false]]);
	plugin.free();
});

test('sn_plugin with HAVE_DBUSMENU: item to button, menu, actions, persistence and removal', async () => {
	const fake = fakeBus();
	const channel = fakeChannel();
	let changes = 0;
	const plugin = new SnPlugin(trayServices(fake), channel, '/plugins/plugin-3', {}, () => changes++, {haveDbusmenu: true});
	plugin.configure({}, 26, 1, 16, 0, 1);
	let status = 'Active';
	const calls = [];
	fake.remote(':1.5', '/StatusNotifierItem', props, {GetAll: async () => [[
		['Id', v('s', 'nm-applet')], ['Status', v('s', status)], ['IconName', v('s', 'nm-signal')], ['ItemIsMenu', v('b', true)],
		['Menu', v('o', '/Menu')], ['ToolTip', v('(sa(iiay)ss)', ['', [], 'Network', 'Wired <b>up</b>'])],
	]]});
	fake.remote(':1.5', '/StatusNotifierItem', 'org.kde.StatusNotifierItem', {Activate: async args => { calls.push(['Activate', ...args]); return []; }});
	fake.remote(':1.5', '/Menu', 'com.canonical.dbusmenu', {
		GetLayout: async () => [3, [0, [], [v('(ia{sv}av)', [7, [['label', v('s', '_Quit')], ['shortcut', v('aas', [['Control', 'q']])]], []])]]],
		Event: async args => { calls.push(['Event', ...args]); return []; },
		AboutToShow: async args => { calls.push(['AboutToShow', ...args]); return [false]; },
	});
	await settle();
	assert.deepEqual(fake.names, [watcherName]);
	await fake.invoke(watcherPath, watcherName, 'RegisterStatusNotifierItem', ['/StatusNotifierItem'], ':1.5');
	await settle();
	let state = await plugin.snapshot();
	assert.equal(state.buttons.length, 1);
	const button = state.buttons[0];
	assert.equal(button.name, 'nm-applet');
	assert.equal(button.key, ':1.5/StatusNotifierItem');
	// default icon-size 22 fits a 26 px row: sn_config_get_dimensions
	assert.equal(button.icon.icon.url, 'icon:nm-signal:22');
	assert.deepEqual([button.tooltipTitle, button.tooltipSubtitle, button.menuOnly, button.hasMenu], ['Network', 'Wired <b>up</b>', true, true]);
	assert.deepEqual(button.menu.children.map(n => [n.id, n.label, n.shortcut]), [[7, '_Quit', 'Ctrl+Q']]);
	assert.deepEqual(state.known, ['nm-applet']);
	assert.deepEqual(state.items.map(row => [row.tip, row.title, row.icon]), [['nm-applet', 'Network Manager', 'icon:nm-device:16']]);
	assert.deepEqual(channel.writes, [['/plugins/plugin-3/known-items', ['nm-applet']]]);
	assert.ok(changes > 0);
	await plugin.event('activate', JSON.stringify([button.id, 5, 6]));
	await plugin.event('menu-about-to-show', JSON.stringify([button.id, 0]));
	await plugin.event('menu-event', JSON.stringify([button.id, 7, 'clicked', 99]));
	await tick();
	assert.deepEqual(calls, [['Activate', 5, 6], ['AboutToShow', 0], ['Event', 7, 'clicked', v('i', 0), 99]]);
	// dialog edits go to SnConfig and on to xfconf
	await plugin.event('hidden', JSON.stringify([0, 'nm-applet', true]));
	assert.deepEqual(channel.writes.at(-1), ['/plugins/plugin-3/hidden-items', ['nm-applet']]);
	// a live item survives Clear known items
	await plugin.event('clear', '[]');
	assert.deepEqual((await plugin.snapshot()).known, ['nm-applet']);
	// Passive seals the item: its button leaves the box
	status = 'Passive';
	fake.remoteSignal(':1.5', '/StatusNotifierItem', 'org.kde.StatusNotifierItem', 'NewStatus');
	await settle();
	state = await plugin.snapshot();
	assert.deepEqual(state.buttons, []);
	await plugin.event('clear', '[]');
	// empty arrays are xfconf resets; sn_config_legacy_items_clear notifies last
	assert.deepEqual(channel.writes.slice(-4).map(w => w[0].split('/').at(-1) + '=' + w[1]),
		['known-items=null', 'hidden-items=null', 'known-legacy-items=null', 'hidden-legacy-items=null']);
	plugin.free();
	await settle();
	assert.deepEqual(fake.names, [watcherName, '-' + watcherName]);
	assert.equal(fake.exported.size, 0);
});
