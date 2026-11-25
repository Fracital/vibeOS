const assert = require('node:assert/strict');
const { test } = require('node:test');
const { XfceSettingsManagerDialog } = require('../../../../.parity/settings-tests/xfce/settings/manager/xfce-settings-manager-dialog.js');
const { main, parseOptions } = require('../../../../.parity/settings-tests/xfce/settings/manager/main.js');

const item = (id, name, extra = {}) => ({
	id, name, path: '/usr/share/applications/' + id,
	categories: ['Settings'], keywords: [], exec: id.replace('.desktop', ''), ...extra,
});
const leaf = entry => ({kind: 'item', entry});
const category = (id, name, children) => ({kind: 'menu', id, name, children});

function fixture() {
	const events = [], launches = [], writes = [], subscriptions = [];
	const appearance = item('xfce-ui-settings.desktop', 'Appearance', {comment: 'Style and themes', keywords: ['Font', 'Color'], icon: 'preferences-desktop-theme'});
	const keyboard = item('xfce-keyboard-settings.desktop', 'Keyboard', {keywords: ['Shortcut'], icon: '/guest/keyboard.png'});
	const other = item('other.desktop', 'Caf\u00e9 Stra\u00dfe', {keywords: ['A', 'B']});
	const menu = {id: 'settings', name: 'Settings', children: [
		leaf(item('root.desktop', 'Root item')),
		category('personal', 'Personal', [leaf(other), leaf(appearance), leaf(item('hidden.desktop', 'Hidden', {hidden: true}))]),
		category('hardware', 'Hardware', [category('nested', 'Nested', [leaf(keyboard)]), {kind: 'separator'}]),
		category('empty', 'Empty', [leaf(item('nodisplay.desktop', 'Not visible', {noDisplay: true}))]),
	]};
	const watch = callback => {
		const sub = {callback, alive: true};
		subscriptions.push(sub);
		return () => { sub.alive = false; };
	};
	const releases = [];
	const loads = [];
	const services = {
		env: {HOME: '/home/user', XDG_CONFIG_DIRS: '/etc/xdg'},
		xfconf: {channel(name) {
			assert.equal(name, 'xfce4-settings-manager');
			return {
				async getProperty(path, fallback) { return path === '/last/window-width' ? 810 : fallback; },
				async setProperty(...args) { writes.push(args); },
			};
		}},
		garcon: {async load(path) { loads.push(path); return menu; }, subscribe: watch},
		icons: {async lookup(name, size) {
			assert.equal(size, 48);
			return name.startsWith('/') ? undefined : {url: 'blob:theme'};
		}, subscribe: watch},
		fs: {
			async stat(path) {
				if (!path.startsWith('/etc/xdg/')) throw Error('ENOENT');
				return {directory: false};
			},
			async openUrl(path) { assert.equal(path, '/guest/keyboard.png'); return {url: 'blob:file', releaseId: 'file-id'}; },
			releaseUrl(id) { releases.push(id); },
		},
		launcher: {async launch(entry) { launches.push(entry); }, async openUri(uri) { events.push(['uri', uri]); }},
	};
	const send = (type, payload) => events.push([type, payload]);
	const dialog = new XfceSettingsManagerDialog(services, send);
	return { dialog, services, menu, events, launches, writes, subscriptions, releases, loads, send };
}

test('manager loads upstream categories, flattens submenus, sorts and excludes root/hidden/empty items', async () => {
	const f = fixture();
	await f.dialog.init();
	assert.equal(f.dialog.width, 810);
	assert.equal(f.dialog.height, 500);
	assert.deepEqual(f.loads, ['/etc/xdg/menus/xfce-settings-manager.menu']);
	const categories = f.dialog.visibleCategories();
	assert.deepEqual(categories.map(c => [c.name, c.items.map(i => i.name)]), [
		['Personal', ['Appearance', 'Caf\u00e9 Stra\u00dfe']], ['Hardware', ['Keyboard']],
	]);
	assert.equal(categories[0].items[0].iconUrl, 'blob:theme');
	assert.equal(categories[1].items[0].iconUrl, 'blob:file');
	assert.equal(categories[0].items[0].tooltip, 'Style and themes');
	f.dialog.finalize();
	assert.deepEqual(f.releases, ['file-id']);
	assert.ok(f.subscriptions.every(s => !s.alive));
});

test('name, comment and concatenated keyword filtering; Return activates one or focuses first', async () => {
	const f = fixture();
	await f.dialog.init();
	f.dialog.entryChanged('THEMES');
	assert.equal(f.dialog.visibleCategories()[0].items[0].name, 'Appearance');
	await f.dialog.entryKeyPress('Enter');
	assert.equal(f.launches[0].id, 'xfce-ui-settings.desktop');
	f.dialog.entryChanged('fontcolor');
	assert.equal(f.dialog.visibleCategories()[0].items[0].name, 'Appearance');
	f.dialog.entryChanged('cafe\u0301 STRASSE');
	assert.equal(f.dialog.visibleCategories()[0].items[0].id, 'other.desktop');
	f.dialog.entryChanged('no-match');
	assert.deepEqual(f.dialog.visibleCategories(), []);
	await f.dialog.entryKeyPress('Enter');
	assert.equal(f.launches.length, 1);
	f.dialog.entryChanged('');
	await f.dialog.entryKeyPress('Enter');
	assert.deepEqual(f.events.at(-1), ['focus-item', 'xfce-ui-settings.desktop']);
	f.dialog.finalize();
});

test('show_dialog matches desktop ID exactly and launches through the service; failures surface', async () => {
	const f = fixture();
	await f.dialog.init();
	assert.equal(await f.dialog.showDialog('xfce-keyboard-settings'), true);
	assert.equal(await f.dialog.showDialog('Keyboard'), false);
	assert.equal(f.launches[0].id, 'xfce-keyboard-settings.desktop');
	f.services.launcher.launch = async () => { throw Error('not installed'); };
	await f.dialog.itemActivated('xfce-ui-settings.desktop');
	assert.match(f.events.at(-1)[1], /Unable to start.*not installed/);
	f.dialog.finalize();
});

test('normal geometry writes exact channel paths and int signatures, but fullscreen/maximized do not', async () => {
	const f = fixture();
	await f.dialog.init();
	await f.dialog.response(-7, {width: 700, height: 480, fullscreen: false, maximized: true});
	await f.dialog.response(-7, {width: 700, height: 480, fullscreen: true, maximized: false});
	assert.deepEqual(f.writes, []);
	await f.dialog.response(-7, {width: 700, height: 480, fullscreen: false, maximized: false});
	assert.deepEqual(f.writes, [['/last/window-width', 700, 'i'], ['/last/window-height', 480, 'i']]);
	f.dialog.finalize();
});

test('menu reload discards obsolete async results and cleans up file URLs', async () => {
	const f = fixture();
	await f.dialog.init();
	let finish;
	const pending = new Promise(resolve => { finish = resolve; });
	f.services.garcon.load = () => pending;
	const older = f.dialog.menuReload();
	f.services.garcon.load = async () => ({id: 'settings', name: 'Settings', children: []});
	await f.dialog.menuReload();
	finish(f.menu);
	await older;
	assert.deepEqual(f.dialog.visibleCategories(), []);
	assert.equal(f.releases.length, 2);
	f.dialog.finalize();
});

test('main parses upstream CLI options, opens view, sends ready snapshot and resolves -d', async () => {
	assert.deepEqual(parseOptions(['xfce4-settings-manager', '-d', 'xfce-ui-settings']), {dialog: 'xfce-ui-settings', version: false});
	assert.deepEqual(parseOptions(['xfce4-settings-manager', '--dialog=foo', '-V']), {dialog: 'foo', version: true});
	assert.throws(() => parseOptions(['xfce4-settings-manager', '-d']), /Missing argument/);
	const f = fixture();
	const views = [];
	const host = {async openView(options) { views.push(options); }};
	const handle = await main(host, {id: 'settings', argv: ['xfce4-settings-manager', '--dialog=xfce-ui-settings'], search: '?native-settings=1', services: f.services, send: f.send});
	assert.deepEqual(views, [{title: 'Settings', width: 810, height: 500}]);
	assert.equal(f.launches[0].id, 'xfce-ui-settings.desktop');
	await handle.receive({type: 'filter', payload: 'keyboard'});
	await handle.receive({type: 'entry-key', payload: 'Enter'});
	assert.equal(f.launches[1].id, 'xfce-keyboard-settings.desktop');
	await handle.dispose();
	assert.ok(f.subscriptions.every(s => !s.alive));
});
