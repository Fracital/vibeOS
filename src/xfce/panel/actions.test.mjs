import {test, mock} from 'node:test';
import assert from 'node:assert/strict';
import {ActionsPlugin} from './plugins/actions/actions.ts';
import {actionsPluginDefaultArray, actionsConfigureRows, actionsConfigureStore, actionsConfigureVisibleToggled, ActionType, mnemonicText} from './plugins/actions/actions-entries.ts';

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

// a guest with /usr/bin programs, /etc/passwd and an optional session manager
function make(properties = {}, {session = true, programs = ['xflock4'], can = {CanShutdown: true, CanRestart: true, CanSuspend: false, CanHibernate: true, CanHybridSleep: false}, passwd = 'xfce:x:1000:1000:vibeOS User,,,:/home/xfce:/bin/sh\n', env = {USER: 'xfce', PATH: '/usr/bin'}} = {}) {
	const calls = [], spawned = [], confirmations = [], errors = [], packed = [], stored = [];
	let watcher;
	const services = {
		env,
		fs: {
			readFile: async path => { if (path !== '/etc/passwd') throw Error('missing'); return new TextEncoder().encode(passwd); },
			stat: async path => { if (programs.some(p => path === '/usr/bin/' + p)) return {directory: false, executable: true, size: 0, mtime: 0}; throw Error('ENOENT'); },
		},
		icons: {lookup: async (name, size) => name.startsWith('xfsm-hibernate') ? undefined : {url: name + '@' + size}},
		launcher: {spawn: async argv => { spawned.push(argv); return 1; }},
		bus: {
			call: async (dest, path, iface, method, sig, args) => {
				calls.push([dest, iface, method, sig, args]);
				if (method === 'NameHasOwner') return [session];
				if (method in can) return [can[method]];
				return [];
			},
			subscribe: (match, callback) => { watcher = {match, callback}; return () => { watcher = undefined; }; },
		},
	};
	const plugin = new ActionsPlugin(services, properties, 1, 24, {
		confirmation: state => confirmations.push(state), showError: (p, s) => errors.push([p, s]),
		packed: state => packed.push(state), storeItems: async items => stored.push(items),
	});
	return {plugin, calls, spawned, confirmations, errors, packed, stored, watcher: () => watcher};
}

test('default items, session menu title from GECOS and the allowed mask from the session manager', async () => {
	const {plugin, calls} = make();
	const state = await plugin.construct();
	assert.equal(state.appearance, 1);
	assert.equal(state.title, 'vibeOS User');
	assert.deepEqual(state.items.map(i => i.name), ['lock-screen', 'switch-user', 'separator', 'suspend', 'shutdown', 'separator', 'logout']);
	const allowed = Object.fromEntries(state.items.map(i => [i.name, i.allowed]));
	assert.deepEqual(allowed, {'lock-screen': true, 'switch-user': true, separator: true, suspend: false, shutdown: true, logout: true});
	// CanX go to org.xfce.Session.Manager in upstream order
	assert.deepEqual(calls.filter(c => c[2].startsWith('Can')).map(c => [c[1], c[2]]),
		['CanShutdown', 'CanRestart', 'CanSuspend', 'CanHibernate', 'CanHybridSleep'].map(m => ['org.xfce.Session.Manager', m]));
	// icon falls back when the theme has no xfsm icon, menu items use 16 px
	assert.equal(state.items[0].icon, 'xfsm-lock@24');
	assert.equal(state.items[0].menuIcon, 'xfsm-lock@16');
	plugin.dispose();
});

test('button title types follow actions_plugin_pack_idle', async () => {
	const title = async (props, opts) => { const {plugin} = make(props, opts); const s = await plugin.construct(); plugin.dispose(); return s.title; };
	assert.equal(await title({'button-title': 1}), 'xfce');
	assert.equal(await title({'button-title': 2}), '1000');
	assert.equal(await title({'button-title': 3}), 'Session Menu');
	assert.equal(await title({'button-title': 3, 'custom-title': 'Bye'}), 'Bye');
	assert.equal(await title({}, {passwd: 'xfce:x:1000:1000::/home/xfce:/bin/sh\n'}), 'xfce');
	assert.equal(await title({}, {passwd: 'joe:x:1000:1000:& Bloggs:/home/joe:/bin/sh\n', env: {USER: 'joe'}}), 'Joe Bloggs');
	assert.equal(await title({}, {passwd: '', env: {USER: 'username'}}), 'Little Mouse');
	const {plugin} = make({appearance: 0});
	assert.equal((await plugin.construct()).title, '');
	plugin.dispose();
});

test('without a session manager the fallback commands decide what is allowed', async () => {
	const {plugin, spawned} = make({items: ['+lock-screen', '+logout-dialog', '+switch-user', '+suspend', '+shutdown', '+restart', '+hibernate'], 'ask-confirmation': false},
		{session: false, programs: ['loginctl', 'dm-tool', 'shutdown']});
	const state = await plugin.construct();
	assert.deepEqual(state.items.map(i => [i.name, i.allowed]), [['lock-screen', true], ['logout-dialog', true], ['switch-user', true], ['suspend', false], ['shutdown', true], ['restart', true], ['hibernate', false]]);
	for (const name of ['lock-screen', 'logout-dialog', 'switch-user', 'shutdown', 'restart']) await plugin.actionActivate(name);
	assert.deepEqual(spawned, [['loginctl', 'lock-session'], ['loginctl', 'terminate-session', ''], ['dm-tool', 'switch-to-greeter'], ['shutdown', '--poweroff'], ['shutdown', '--reboot']]);
	plugin.dispose();
});

test('each action calls the session manager with the upstream arguments', async () => {
	const {plugin, calls, spawned} = make({'ask-confirmation': false});
	await plugin.construct();
	calls.length = 0;
	for (const name of ['logout-dialog', 'logout', 'restart', 'shutdown', 'hibernate', 'hybrid-sleep', 'suspend', 'switch-user', 'lock-screen'])
		await plugin.actionActivate(name);
	assert.deepEqual(calls.map(c => [c[0], c[1], c[2], c[3], c[4]]), [
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'Logout', 'bb', [false, true]],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'Logout', 'bb', [true, true]],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'Restart', 'b', [true]],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'Shutdown', 'b', [true]],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'Hibernate', '', []],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'HybridSleep', '', []],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'Suspend', '', []],
		['org.xfce.SessionManager', 'org.xfce.Session.Manager', 'SwitchUser', '', []],
	]);
	assert.deepEqual(spawned, [['xflock4']]);
	plugin.dispose();
});

test('confirmation dialog counts down, cancels, accepts, and times out unattended', async () => {
	mock.timers.enable({apis: ['setInterval']});
	try {
		const {plugin, calls, confirmations} = make();
		await plugin.construct();
		calls.length = 0;
		let done = plugin.actionActivate('shutdown');
		await flush();
		assert.equal(confirmations[0].remaining, 30);
		assert.equal(confirmations[0].status, 'Turning off computer in 30 seconds.');
		assert.equal(confirmations[0].question, 'Are you sure you want to shut down?');
		assert.equal(confirmations[0].mnemonic, 'Shut _Down');
		mock.timers.tick(1000);
		assert.equal(confirmations.at(-1).status, 'Turning off computer in 29 seconds.');
		plugin.respond(false);
		await done;
		assert.equal(confirmations.at(-1), null);
		assert.deepEqual(calls, []);
		// a second activation while the dialog runs is ignored
		done = plugin.actionActivate('restart');
		await flush();
		await plugin.actionActivate('shutdown');
		plugin.respond(true);
		await done;
		assert.deepEqual(calls.map(c => [c[2], c[4]]), [['Restart', [true]]]);
		calls.length = 0;
		done = plugin.actionActivate('logout-dialog');
		await flush();
		mock.timers.tick(30000);
		await done;
		assert.deepEqual(calls.map(c => [c[2], c[4]]), [['Logout', [false, false]]]);
		plugin.dispose();
	} finally {
		mock.timers.reset();
	}
});

test('actions without a question run at once, failures show the error dialog', async () => {
	const {plugin, calls, confirmations, errors} = make();
	await plugin.construct();
	calls.length = 0;
	await plugin.actionActivate('logout');
	assert.equal(confirmations.length, 0);
	assert.deepEqual(calls.map(c => c[2]), ['Logout']);
	const failing = make({'ask-confirmation': false}, {programs: []});
	await failing.plugin.construct();
	failing.plugin.services.bus.call = async () => { throw Error('Not authorized'); };
	await failing.plugin.actionActivate('suspend');
	await failing.plugin.actionActivate('lock-screen');
	assert.deepEqual(failing.errors, [['Failed to run action "Suspend"', 'Not authorized'], ['Failed to run action "Lock Screen"', 'No lock command']]);
	plugin.dispose();
	failing.plugin.dispose();
});

test('session manager appearing and vanishing repacks the plugin', async () => {
	const {plugin, packed, watcher} = make({}, {session: false, programs: []});
	const state = await plugin.construct();
	assert.equal(state.items.find(i => i.name === 'logout').allowed, false);
	const {match, callback} = watcher();
	assert.deepEqual(match, {sender: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interfaceName: 'org.freedesktop.DBus', member: 'NameOwnerChanged'});
	callback({args: ['org.xfce.SessionManager', '', ':1.4']});
	await flush();
	assert.equal(packed.at(-1).items.find(i => i.name === 'logout').allowed, true);
	callback({args: ['org.xfce.SessionManager', ':1.4', '']});
	await flush();
	assert.equal(packed.at(-1).items.find(i => i.name === 'logout').allowed, false);
	callback({args: ['org.example.Other', '', ':1.5']});
	await flush();
	assert.equal(packed.length, 2);
	plugin.dispose();
	assert.equal(watcher(), undefined);
});

test('configure store rows, visible toggles and the saved items array', async () => {
	const rows = actionsConfigureRows(['+shutdown', '-separator', '+bogus', '', '+logout']);
	assert.deepEqual(rows.slice(0, 3).map(r => [r.visible, r.name]), [[true, 'shutdown'], [false, 'separator'], [true, 'logout']]);
	assert.equal(rows[1].displayName, "<span color='grey' style='italic'>Separator</span>");
	assert.deepEqual(rows.slice(3).map(r => r.name), ['logout-dialog', 'switch-user', 'lock-screen', 'hibernate', 'hybrid-sleep', 'suspend', 'restart']);
	assert.ok(rows.slice(3).every(r => !r.visible));
	assert.equal(rows[0].type, ActionType.Shutdown);
	const toggled = actionsConfigureVisibleToggled(rows, 1);
	assert.deepEqual(actionsConfigureStore(toggled).slice(0, 4), ['+shutdown', '+separator', '+logout', '-logout-dialog']);
	// the 11 defaults, then logout-dialog, the one known action they omit
	assert.deepEqual(actionsConfigureRows(actionsPluginDefaultArray()).map(r => r.name).slice(10), ['logout', 'logout-dialog']);
	const {plugin, stored} = make();
	await plugin.configureStore([{visible: true, name: 'restart'}, {visible: false, name: 'nope'}, {visible: false, name: 'separator'}]);
	assert.deepEqual(stored, [['+restart', '-separator']]);
	assert.deepEqual(plugin.getProperty('items'), ['+restart', '-separator']);
	assert.equal(mnemonicText('Shut _Down'), 'Shut Down');
	plugin.dispose();
});
