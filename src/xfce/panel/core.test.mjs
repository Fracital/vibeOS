import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PanelItembar, ChildOption } from './panel-itembar.ts';
import { PanelModule, PanelModuleRunMode, XfceRcSimple } from './panel-module.ts';
import { PanelModuleFactory, panelDataFiles, shippedPanelData } from './panel-module-factory.ts';
import { PanelApplication, ProviderSignal, PanelSaveTypes, SAVE_EVERYTHING, DropTarget, DragAction, shellParseArgv } from './panel-application.ts';
import { PanelDBusService, panelDBusMethods } from './panel-dbus-service.ts';
import { parsePanelEvent, panelDBusClientAddNewItem, panelDBusClientPluginEvent } from './panel-dbus-client.ts';
import { parsePanelOptions, isPanelClient, panelVersion, panelHelp, runPanelClient, panelCli } from './panel-cli.ts';
import { panelDialogsChoosePanel, panelDialogsShowAboutEmailHook, panelDialogsAboutModel, removePluginDialogText } from './panel-dialogs.ts';

const child = (id, option = ChildOption.None, length = 10) => ({ id, option, visible: true, minimumLength: length, naturalLength: length, row: 0 });

// an xfconf channel over a property map, recording writes in order
function fakeChannel(properties = {}, locked = []) {
	const writes = [];
	const channel = {
		properties, writes,
		getProperty: async (path, fallback) => path in properties ? properties[path] : fallback,
		hasProperty: async path => path in properties,
		setProperty: async (path, value, ...types) => { writes.push(['set', path, value, ...types]); properties[path] = value; },
		resetProperty: async (path, recursive) => {
			writes.push(['reset', path, recursive]);
			for (const key of Object.keys(properties)) if (key === path || (recursive && key.startsWith(path + '/'))) delete properties[key];
		},
		isPropertyLocked: async path => locked.includes(path),
	};
	return channel;
}

function fakeHost(overrides = {}) {
	const calls = [];
	return {
		calls,
		env: { HOME: '/home/user', SESSION_MANAGER: 'local/x' },
		showError: (primary, message) => calls.push(['error', primary, message]),
		confirm: async (...args) => { calls.push(['confirm', ...args]); return true; },
		removePluginDialog: async (id, name) => { calls.push(['remove-dialog', id, name]); return true; },
		choosePanel: async () => { calls.push(['choose']); return -1; },
		showPreferences: id => calls.push(['preferences', id]),
		showItems: id => calls.push(['items', id]),
		showAbout: () => calls.push(['about']),
		showHelp: () => calls.push(['help']),
		freezeAutohide: id => calls.push(['freeze', id]),
		thawAutohide: id => calls.push(['thaw', id]),
		focusWindow: id => calls.push(['focus', id]),
		setWindowActive: (id, active) => calls.push(['active', id, active]),
		beginPluginMove: (id, plugin, icon) => calls.push(['move', id, plugin, icon]),
		exitPanel: restart => calls.push(['exit', restart]),
		spawnCommandLine: async command => calls.push(['spawn', command]),
		exists: async () => false,
		...overrides,
	};
}

const constructors = (events = []) => ({
	internal: (module, uniqueId) => ({
		getName: () => module.name, getUniqueId: () => uniqueId,
		remoteEvent: (name, value) => { events.push([module.name, uniqueId, name, value]); return name === 'yes'; },
		save: () => events.push(['save', uniqueId]),
		removed: () => events.push(['removed', uniqueId]),
	}),
});

async function application(properties, host = fakeHost(), locked = []) {
	const channel = fakeChannel(properties, locked);
	const factory = await new PanelModuleFactory(panelDataFiles(undefined), { HOME: '/home/user' }).init();
	const events = [];
	const app = new PanelApplication(channel, factory, host, constructors(events));
	return { app, channel, factory, host, events };
}

test('itembar child properties, reorder, highlight and drop index follow panel-itembar.c', () => {
	const bar = new PanelItembar();
	let changed = 0;
	bar.connectChanged(() => changed++);
	bar.size = 30;
	bar.insert(child(1), -1); bar.insert(child(2), -1); bar.insert(child(3), 0);
	assert.deepEqual(bar.getChildIds(), [3, 1, 2]);
	bar.reorderChild(3, -1);
	assert.deepEqual(bar.getChildIds(), [1, 2, 3]);
	assert.equal(changed, 4);
	bar.setChildProperty(2, 'expand', true);
	assert.equal(bar.getChildProperty(2, 'expand'), true);
	// disabling another option while expand is set clears the option
	bar.setChildProperty(2, 'small', false);
	assert.equal(bar.getChildProperty(2, 'expand'), false);
	bar.sizeAllocate({ x: 0, y: 0, width: 30, height: 30 });
	// halves of each child decide before or after
	assert.equal(bar.getDropIndex(4, 5), 0);
	assert.equal(bar.getDropIndex(6, 5), 1);
	assert.equal(bar.getDropIndex(29, 5), 3);
	assert.equal(bar.getDropIndex(40, 5), 3);
	bar.setDropHighlightItem(1);
	assert.equal(bar.getNChildren(), 3);
	assert.equal(bar.getChildIndex(2), 2);
	const result = bar.sizeAllocate({ x: 0, y: 0, width: 32, height: 30 });
	assert.deepEqual(result.highlight, { x: 10, y: 0, small: false });
	assert.deepEqual(bar.draw(), { x: 10, y: 0, width: 2, height: 30, color: '#ff0000' });
	// the view replacing its measured children keeps the highlight slot
	bar.children = [child(1), child(2), child(3)];
	assert.equal(bar.children.indexOf(null), 1);
	bar.setDropHighlightItem(-1);
	assert.equal(bar.children.includes(null), false);
	assert.equal(bar.draw(), null);
	bar.remove(2);
	assert.deepEqual(bar.getChildIds(), [1, 3]);
});

test('plugin desktop files load as static internal or wrapper modules on Broadway', async () => {
	const rc = new XfceRcSimple('[Xfce Panel]\nName=Clock\nName[de]=Uhr\nX-XFCE-Internal=yes\n', 'de_DE.UTF-8');
	assert.equal(rc.readEntry('Name', null), 'Uhr');
	assert.equal(rc.readEntryUntranslated('Name', null), 'Clock');
	assert.equal(rc.readBoolEntry('X-XFCE-Internal', false), true);
	const factory = await new PanelModuleFactory(panelDataFiles(undefined), {}).init();
	const clock = factory.modules.get('clock');
	assert.equal(clock.mode, PanelModuleRunMode.Internal);
	assert.equal(clock.getDisplayName(), 'Clock');
	assert.equal(clock.getIconName(), 'org.xfce.panel.clock');
	assert.equal(clock.getFilename(), '/usr/lib/xfce4/panel/plugins/libclock.so');
	// X-XFCE-Unique=SCREEN is X11 only: the systray is not unique on Broadway
	assert.equal(factory.modules.get('systray').isUnique(), false);
	// docklike is linked into the JS panel (jsStaticPlugins) and runs in-process
	assert.equal(factory.modules.get('docklike').mode, PanelModuleRunMode.Internal);
	assert.equal(factory.modules.get('docklike').getApi(), '2.0');
	// whiskermenu is linked into both panels (PANEL_STATIC_CONSTRUCT in the wasm build)
	assert.equal(factory.modules.get('whiskermenu').mode, PanelModuleRunMode.Internal);
	assert.equal(factory.hasLauncher(), true);
	// the API check and missing group fail the module
	const files = panelDataFiles(undefined, { '/d/old.desktop': '[Xfce Panel]\nX-XFCE-Module=clock\n', '/d/none.desktop': 'Name=x\n' });
	assert.equal(await PanelModule.newFromDesktopFile(files, '/d/old.desktop', 'old', '/l', PanelModuleRunMode.None, null), null);
	assert.equal(await PanelModule.newFromDesktopFile(files, '/d/none.desktop', 'none', '/l', PanelModuleRunMode.None, null), null);
	assert.equal(Object.keys(shippedPanelData).filter(path => path.endsWith('.desktop')).length, 13);
});

test('module directories follow XDG data dirs with the user dir first', () => {
	const factory = new PanelModuleFactory(panelDataFiles(undefined), { XDG_DATA_DIRS: '/opt/x/share:/usr/share/', HOME: '/home/u' });
	assert.deepEqual(factory.pluginDirs(), [
		{ datadir: '/home/u/.local/share/xfce4/panel/plugins', libdir: '/home/u/.local/lib/xfce4/panel/plugins' },
		{ datadir: '/opt/x/share/xfce4/panel/plugins', libdir: '/opt/x/lib/xfce4/panel/plugins' },
		{ datadir: '/usr/share/xfce4/panel/plugins', libdir: '/usr/lib/xfce4/panel/plugins' },
	]);
	const other = new PanelModuleFactory(panelDataFiles(undefined), { XDG_DATA_DIRS: '/opt/x/share', XDG_DATA_HOME: '/data' });
	assert.deepEqual(other.pluginDirs().map(dir => dir.datadir), ['/usr/share/xfce4/panel/plugins', '/opt/x/share/xfce4/panel/plugins']);
});

test('factory assigns free unique ids and finds plugins by name, then name-id', async () => {
	const factory = await new PanelModuleFactory(panelDataFiles(undefined), {}).init();
	const make = constructors();
	const a = factory.newPlugin('clock', 1, null, make);
	const b = factory.newPlugin('clock', 1, null, make);
	const c = factory.newPlugin('launcher', -1, null, make);
	assert.deepEqual([a.uniqueId, b.uniqueId, c.uniqueId], [1, 2, 3]);
	assert.equal(factory.newPlugin('missing', 4, null, make).provider, null);
	assert.deepEqual(factory.getPlugins('clock').map(p => p.getUniqueId()), [1, 2]);
	assert.deepEqual(factory.getPlugins('clock-2').map(p => p.getUniqueId()), [2]);
	assert.equal(factory.modules.get('clock').useCount, 2);
	factory.destroyPlugin(a.provider);
	assert.deepEqual(factory.getPlugins('clock').map(p => p.getUniqueId()), [2]);
	assert.equal(factory.modules.get('clock').useCount, 1);
});

test('load_real asks to remove plugins that cannot load and saves the ids', async () => {
	const { app, channel, host } = await application({
		'/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0',
		'/panels/panel-1/plugin-ids': [1, 2, 7], '/plugins/plugin-1': 'clock', '/plugins/plugin-2': 'gone', '/plugins/plugin-2/x': 1,
	});
	await app.load(false);
	assert.deepEqual(host.calls, [['remove-dialog', 1, 'gone'], ['remove-dialog', 1, null]]);
	assert.deepEqual(app.getWindow(1).itembar.getChildIds(), [1]);
	assert.deepEqual(channel.writes, [
		['reset', '/plugins/plugin-2', true],
		['set', '/plugins/plugin-1', 'clock', 's'],
		['set', '/panels/panel-1/plugin-ids', [1], 'av', 'i'],
	]);
});

test('load_real quits on Quit and creates an empty default panel without config', async () => {
	const host = fakeHost({ removePluginDialog: async () => false });
	const { app } = await application({ '/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-1/plugin-ids': [5] }, host);
	await app.load(false);
	assert.deepEqual(host.calls, [['exit', false]]);
	const empty = await application({});
	await empty.app.load(false);
	assert.deepEqual(empty.channel.writes, [
		['reset', '/panels/panel-1', true],
		['set', '/panels/panel-1/position', 'p=0;x=100;y=30', 's'],
		['set', '/panels/panel-1/size', 48, 'u'],
		['set', '/panels', [1], 'av', 'i'],
	]);
});

test('old autohide and disable-struts properties migrate to the new ones', async () => {
	const { app, channel } = await application({ '/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-1/autohide': true, '/panels/panel-1/disable-struts': true });
	await app.load(false);
	assert.deepEqual(channel.writes, [
		['set', '/panels/panel-1/autohide-behavior', 2, 'u'], ['reset', '/panels/panel-1/autohide', false],
		['set', '/panels/panel-1/enable-struts', false, 'b'], ['reset', '/panels/panel-1/disable-struts', false],
	]);
});

test('add_new_item inserts at the end, asks for a panel with two panels and respects locks', async () => {
	const { app, channel, host } = await application({
		'/panels': [1, 2], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-2/position': 'p=8;x=0;y=0',
		'/panels/panel-1/plugin-ids': [1], '/plugins/plugin-1': 'clock', '/plugins/plugin-2': 'stale', '/plugins/plugin-2/x': true,
	});
	await app.load(false);
	await app.addNewItem(null, 'separator', null);
	assert.deepEqual(host.calls, [['choose']]);
	host.choosePanel = async () => 1;
	channel.writes.length = 0;
	await app.addNewItem(null, 'separator', null);
	assert.deepEqual(channel.writes, [
		['reset', '/plugins/plugin-2', true],
		['set', '/plugins/plugin-1', 'clock', 's'], ['set', '/plugins/plugin-2', 'separator', 's'],
		['set', '/panels/panel-1/plugin-ids', [1, 2], 'av', 'i'],
	]);
	channel.writes.length = 0;
	await app.addNewItem(app.getWindow(2), 'nonexistent', null);
	app.getWindow(2).locked = true;
	await app.addNewItem(app.getWindow(2), 'clock', null);
	assert.deepEqual(channel.writes, []);
});

test('provider signals pack, lock, remove and forward to the dialogs', async () => {
	const { app, channel, host, events } = await application({
		'/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-1/plugin-ids': [1, 2],
		'/plugins/plugin-1': 'clock', '/plugins/plugin-2': 'launcher', '/plugins/plugin-2/items': ['a.desktop'],
	});
	await app.load(false);
	const clock = app.getProvider(1);
	const bar = app.getWindow(1).itembar;
	await app.pluginProviderSignal(clock, ProviderSignal.ExpandPlugin);
	assert.equal(bar.getChildProperty(1, 'expand'), true);
	await app.pluginProviderSignal(clock, ProviderSignal.ShrinkPlugin);
	assert.equal(bar.getChildProperty(1, 'shrink'), true);
	await app.pluginProviderSignal(clock, ProviderSignal.UnshrinkPlugin);
	await app.pluginProviderSignal(clock, ProviderSignal.SmallPlugin);
	assert.equal(bar.getChildProperty(1, 'small'), true);
	await app.pluginProviderSignal(clock, ProviderSignal.LockPanel);
	await app.pluginProviderSignal(clock, ProviderSignal.AddNewItems);
	await app.pluginProviderSignal(clock, ProviderSignal.PanelPreferences);
	await app.pluginProviderSignal(clock, ProviderSignal.PanelAbout);
	await app.pluginProviderSignal(clock, ProviderSignal.MovePlugin);
	assert.deepEqual(host.calls, [['freeze', 1], ['items', 1], ['preferences', 1], ['about'], ['freeze', 1], ['move', 1, 1, 'org.xfce.panel.clock']]);
	app.pluginMoveDragEnd();
	channel.writes.length = 0;
	await app.pluginProviderSignal(app.getProvider(2), ProviderSignal.RemovePlugin);
	assert.deepEqual(events, [['removed', 2]]);
	assert.deepEqual(channel.writes, [['reset', '/plugins/plugin-2', true], ['set', '/plugins/plugin-1', 'clock', 's'], ['set', '/panels/panel-1/plugin-ids', [1], 'av', 'i']]);
	await app.save(SAVE_EVERYTHING);
	assert.deepEqual(events.at(-1), ['save', 1]);
});

test('save skips locked panels and the whole save when /panels is locked', async () => {
	const { app, channel } = await application({ '/panels': [1, 2], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-2/position': 'p=6;x=0;y=0' }, fakeHost(), ['/panels/panel-2']);
	await app.load(false);
	assert.equal(app.getWindow(2).locked, true);
	assert.equal(await app.getLocked(), false);
	await app.save(PanelSaveTypes.PanelIds | PanelSaveTypes.PluginIds);
	assert.deepEqual(channel.writes, [['set', '/panels', [1, 2], 'av', 'i']]);
	const locked = await application({ '/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0' }, fakeHost(), ['/panels']);
	await locked.app.load(false);
	await locked.app.save(SAVE_EVERYTHING);
	assert.deepEqual(locked.channel.writes, []);
});

test('removing the last panel window exits the panel', async () => {
	const { app, channel, host } = await application({ '/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-1/plugin-ids': [1], '/plugins/plugin-1': 'clock' });
	await app.load(false);
	await app.removeWindow(app.getWindow(1));
	assert.deepEqual(channel.writes, [['reset', '/plugins/plugin-1', true], ['reset', '/panels/panel-1/plugin-ids', false], ['reset', '/panels/panel-1', true], ['set', '/panels', [], 'av', 'i']]);
	assert.deepEqual(host.calls.at(-1), ['exit', false]);
});

test('drag and drop moves a plugin between panels and inserts names and launchers', async () => {
	const { app, channel, host } = await application({
		'/panels': [1, 2], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-2/position': 'p=8;x=0;y=0',
		'/panels/panel-1/plugin-ids': [1, 2], '/plugins/plugin-1': 'clock', '/plugins/plugin-2': 'separator',
	});
	await app.load(false);
	const target = app.getWindow(2);
	target.itembar.sizeAllocate({ x: 0, y: 0, width: 100, height: 30 });
	let motion = app.dragMotion(target, 'xfce-panel/plugin-widget', 50, 10);
	assert.equal(motion.action, DragAction.Move);
	assert.equal(app.dragDrop('xfce-panel/plugin-widget'), true);
	app.getWindow(1).itembar.setChildProperty(1, 'expand', true);
	channel.writes.length = 0;
	assert.deepEqual(await app.dragDataReceived(target, DropTarget.PluginWidget, 1), { finished: true, succeed: true });
	assert.deepEqual(target.itembar.getChildIds(), [1]);
	// gtk_container_child_set restores expand, then shrink FALSE resets the
	// option (panel_itembar_set_child_property), so upstream loses expand too
	assert.equal(target.itembar.getChildProperty(1, 'expand'), false);
	// moved between panels: SAVE_PLUGIN_IDS for every panel
	assert.deepEqual(channel.writes.map(write => write[1]), ['/plugins/plugin-2', '/panels/panel-1/plugin-ids', '/plugins/plugin-1', '/panels/panel-2/plugin-ids']);
	app.dragLeave(target);
	// a uri list needs its data before the status is known
	motion = app.dragMotion(target, 'text/uri-list', 5, 5);
	assert.deepEqual(motion, { action: DragAction.None, requestData: true, handled: true });
	await app.dragDataReceived(target, DropTarget.TextUriList, ['file:///a.desktop', 'file:///b.txt']);
	assert.equal(app.dragMotion(target, 'text/uri-list', 5, 5).action, DragAction.Copy);
	app.dragDrop('text/uri-list');
	const result = await app.dragDataReceived(target, DropTarget.TextUriList, ['file:///a.desktop', 'file:///b.txt']);
	assert.equal(result.succeed, true);
	assert.deepEqual(host.calls.at(-1), ['confirm', 'list-add', 'Create _Launcher', 'This will create a new launcher plugin on the panel and inserts the dropped files as menu items.', 'Create new launcher from 2 desktop files']);
	assert.deepEqual(target.itembar.getChildIds().map(id => app.getProvider(id).getName()), ['clock', 'launcher']);
	app.getWindow(1).locked = true;
	assert.deepEqual(app.dragMotion(app.getWindow(1), 'xfce-panel/plugin-name', 1, 1), { action: DragAction.None, requestData: false, handled: true });
});

test('logout asks the session, or quits the panel after a confirmation without one', async () => {
	const { app, host } = await application({ '/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0' });
	await app.logout();
	assert.deepEqual(host.calls.at(-1), ['spawn', 'xfce4-session-logout']);
	host.env = {};
	await app.logout();
	assert.deepEqual(host.calls.slice(-2), [['confirm', 'application-exit', 'Quit', null, 'Are you sure you want to quit the panel?'], ['spawn', 'xfce4-panel --quit']]);
	host.spawnCommandLine = async () => { throw Error('No such file'); };
	await app.logout();
	assert.deepEqual(host.calls.at(-1), ['error', 'Failed to execute command "xfce4-panel --quit"', 'No such file']);
	assert.deepEqual(shellParseArgv('xfce4-panel --quit'), ['xfce4-panel', '--quit']);
});

test('configver below 2 runs the migrate helper and reports a failure', async () => {
	const { app, host } = await application({});
	await app.init();
	assert.deepEqual(host.calls, [['error', 'Failed to launch the migration application', 'Failed to execute child process "/usr/lib/xfce4/panel/migrate" (No such file or directory)']]);
});

test('sync follows the reloaded channel without writing', async () => {
	const { app, channel } = await application({ '/panels': [1], '/panels/panel-1/position': 'p=6;x=0;y=0', '/panels/panel-1/plugin-ids': [1], '/plugins/plugin-1': 'clock' });
	await app.load(false);
	channel.writes.length = 0;
	await app.syncWindows({ darkMode: false, panels: [
		{ id: 1, properties: { position: 'p=6;x=0;y=0' }, plugins: [{ id: 3, name: 'separator', properties: {} }] },
		{ id: 4, properties: {}, plugins: [{ id: 1, name: 'clock', properties: {} }] },
	] });
	assert.deepEqual(app.getWindows().map(window => [window.id, window.itembar.getChildIds()]), [[1, [3]], [4, [1]]]);
	assert.deepEqual(channel.writes, []);
});

test('D-Bus PluginEvent stops at the first handling plugin and chains pending handles', () => {
	const calls = [];
	let result;
	const provider = (id, handle, handled) => ({
		getName: () => 'p', getUniqueId: () => id,
		remoteEvent: (name, value, slot) => { calls.push([id, value]); if (handle) slot.value = handle; return handled; },
		connectRemoteEventResult: callback => { result = callback; return () => calls.push(['disconnect', id]); },
	});
	const plugins = [provider(1, 7, false), provider(2, 0, false), provider(3, 0, true)];
	const service = new PanelDBusService(null, { getPlugins: () => plugins });
	assert.equal(service.pluginEvent('p', 'go', { signature: 'y', value: 0 }), true);
	assert.deepEqual(calls, [[1, null]]);
	assert.equal(service.pendingRemoteEvents(), 1);
	result(7, false);
	assert.deepEqual(calls, [[1, null], ['disconnect', 1], [2, null], [3, null]]);
	assert.equal(service.pendingRemoteEvents(), 0);
	const none = new PanelDBusService(null, { getPlugins: () => [provider(4, 0, false)] });
	assert.equal(none.pluginEvent('p', 'go', { signature: 'b', value: true }), false);
	assert.deepEqual(calls.at(-1), [4, { signature: 'b', value: true }]);
});

test('D-Bus service exports the XML methods and maps Terminate and AddNewItem', async () => {
	let handlers, options;
	const done = [];
	const bus = { exportObject: (path, name, fn, opts) => { handlers = fn; options = opts; assert.equal(path, '/org/xfce/Panel'); assert.equal(name, 'org.xfce.Panel'); return () => done.push('unexport'); } };
	const service = new PanelDBusService(bus, {
		showPreferences: (a, s) => done.push(['prefs', a, s]), showItems: a => done.push(['items', a]), saveEverything: async () => done.push('save'),
		addNewItem: async (name, args) => done.push(['add', name, args]), getPlugins: () => [], quit: () => done.push('quit'),
	});
	assert.deepEqual(options.methods, panelDBusMethods);
	assert.match(options.introspectionXml, /<arg name="succeed" direction="out" type="b"\/>/);
	await handlers.DisplayPreferencesDialog([2, 5]);
	await handlers.AddNewItem(['launcher', ['']]);
	await handlers.AddNewItem(['launcher', ['file:///a.desktop']]);
	await handlers.Terminate([true]);
	assert.equal(PanelDBusService.getRestart(), true);
	PanelDBusService.resetRestart();
	service.finalize();
	assert.deepEqual(done, [['prefs', 2, 5], ['add', 'launcher', null], ['add', 'launcher', ['file:///a.desktop']], 'quit', 'unexport']);
});

test('plugin events parse like panel_dbus_client_plugin_event', async () => {
	assert.deepEqual(parsePanelEvent('a:b:int:0x10'), ['a', 'b', { signature: 'x', value: 16n }]);
	assert.deepEqual(parsePanelEvent('a:b:int:012junk'), ['a', 'b', { signature: 'x', value: 10n }]);
	assert.deepEqual(parsePanelEvent('a:b:uint:-1'), ['a', 'b', { signature: 't', value: 18446744073709551615n }]);
	assert.deepEqual(parsePanelEvent('a:b:double:1.5e2x'), ['a', 'b', { signature: 'd', value: 150 }]);
	assert.deepEqual(parsePanelEvent('a:b:bool:TRUE'), ['a', 'b', { signature: 'b', value: false }]);
	assert.deepEqual(parsePanelEvent('a:b:string:'), ['a', 'b', { signature: 's', value: '' }]);
	assert.throws(() => parsePanelEvent('a::'), /Invalid plugin event syntax/);
	assert.throws(() => parsePanelEvent('a:b:c'), /Invalid plugin event syntax/);
	const calls = [];
	const bus = { call: async (...args) => { calls.push(args); return [true]; } };
	assert.equal(await panelDBusClientPluginEvent(bus, 'showdesktop:show'), true);
	await panelDBusClientAddNewItem(bus, 'launcher', []);
	assert.deepEqual(calls, [
		['org.xfce.Panel', '/org/xfce/Panel', 'org.xfce.Panel', 'PluginEvent', 'ssv', ['showdesktop', 'show', { signature: 'y', value: 0 }]],
		['org.xfce.Panel', '/org/xfce/Panel', 'org.xfce.Panel', 'AddNewItem', 'sas', ['launcher', ['']]],
	]);
});

test('command line options parse like GOption with optional panel numbers', () => {
	assert.equal(parsePanelOptions(['xfce4-panel', '-p']).preferences, 0);
	assert.equal(parsePanelOptions(['xfce4-panel', '--preferences=3']).preferences, 3);
	assert.equal(parsePanelOptions(['xfce4-panel', '--preferences', '2']).preferences, 2);
	assert.equal(parsePanelOptions(['xfce4-panel', '-p', '-s']).preferences, 0);
	// a following "-7" is not the optional value but an unknown short option
	assert.throws(() => parsePanelOptions(['xfce4-panel', '-a', '-7']), /Unknown option -7/);
	assert.equal(parsePanelOptions(['xfce4-panel', '--add-items=-7']).addItems, 0);
	const add = parsePanelOptions(['xfce4-panel', '--add', 'launcher', 'a.desktop', 'b.desktop']);
	assert.deepEqual([add.add, add.arguments], ['launcher', ['a.desktop', 'b.desktop']]);
	assert.equal(parsePanelOptions(['xfce4-panel', '-rq']).quit, true);
	assert.equal(parsePanelOptions(['xfce4-panel', '--socket-id=12']).socketId, 12);
	assert.throws(() => parsePanelOptions(['xfce4-panel', '--bogus']), /Unknown option --bogus/);
	assert.throws(() => parsePanelOptions(['xfce4-panel', '--add']), /Missing argument for --add/);
	assert.throws(() => parsePanelOptions(['xfce4-panel', '--socket-id=x']), /Cannot parse integer value/);
	assert.equal(isPanelClient(parsePanelOptions(['xfce4-panel', '--disable-wm-check', '--sm-client-id', 'x'])), false);
	assert.equal(panelCli.matches(['xfce4-panel']), false);
	assert.equal(panelCli.matches(['xfce4-panel', '--save']), true);
	assert.equal(panelCli.matches(['xfce4-panel', '--bogus']), true);
	assert.equal(panelVersion(parsePanelOptions(['xfce4-panel', '-V'])),
		'xfce4-panel 4.21.3-dev-aefc3ef (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfce4-panel/-/issues>.\n');
	assert.match(panelHelp('main'), /-p, --preferences=PANEL-NUMBER +Show the 'Panel Preferences' dialog/);
	assert.doesNotMatch(panelHelp('main'), /plugin-event|socket-id/);
});

test('the panel command sends D-Bus calls and reports failures with exit codes', async () => {
	const run = async (argv, call) => {
		const out = [], err = [];
		const code = await runPanelClient({ pid: 5, argv, stdout: async b => out.push(new TextDecoder().decode(b)), stderr: async b => err.push(new TextDecoder().decode(b)) }, { bus: { call } });
		return { code, out: out.join(''), err: err.join('') };
	};
	const calls = [];
	let r = await run(['xfce4-panel', '--save'], async (...args) => { calls.push(args[3]); return []; });
	assert.deepEqual([r.code, calls], [0, ['Save']]);
	r = await run(['xfce4-panel', '--plugin-event=x:y'], async () => [false]);
	assert.equal(r.code, 1);
	const noOwner = async () => { throw Object.assign(Error('no owner'), { name: 'org.freedesktop.DBus.Error.NameHasNoOwner' }); };
	r = await run(['xfce4-panel', '-q'], noOwner);
	assert.deepEqual([r.code, r.err], [1, 'xfce4-panel: Failed to quit the panel: No running instance of xfce4-panel was found\n']);
	r = await run(['xfce4-panel', '--plugin-event=bad'], async () => [true]);
	assert.equal(r.err, 'xfce4-panel: Failed to send D-Bus message: Invalid plugin event syntax specified. Use PLUGIN-NAME:NAME[:TYPE:VALUE].\n');
	r = await run(['xfce4-panel', '--nope'], noOwner);
	assert.deepEqual([r.code, r.out], [1, 'xfce4-panel: Unknown option --nope.\nType "xfce4-panel --help" for usage.\n']);
	r = await run(['xfce4-panel', '--version'], noOwner);
	assert.equal(r.code, 0);
	assert.match(r.out, /^xfce4-panel 4\.21\.3-dev/);
});

test('choose panel selects windows for the marching ants and resets the selection', async () => {
	const { app, host } = await application({ '/panels': [3, 4], '/panels/panel-3/position': 'p=6;x=0;y=0', '/panels/panel-4/position': 'p=6;x=0;y=0' });
	await app.load(false);
	host.calls.length = 0;
	const id = await panelDialogsChoosePanel(app, async (rows, changed) => {
		assert.deepEqual(rows, [{ id: 3, text: 'Panel 3' }, { id: 4, text: 'Panel 4' }]);
		changed(1);
		return { ok: true, active: 1 };
	});
	assert.equal(id, 4);
	assert.deepEqual(host.calls, [['active', 3, true], ['active', 4, false], ['active', 3, false], ['active', 4, true], ['active', 3, false], ['active', 4, false]]);
	assert.equal(await panelDialogsChoosePanel(app, async () => ({ ok: false, active: 0 })), -1);
});

test('the about dialog opens tic-tac-toe for its hidden author address', async () => {
	const calls = [];
	const actions = { showTicTacToe: () => calls.push('game'), hideDialog: () => calls.push('hide'), showUri: async uri => calls.push(uri), showError: (...args) => calls.push(args) };
	assert.equal(await panelDialogsShowAboutEmailHook('mailto:tictactoe%40xfce.org', actions), true);
	assert.equal(await panelDialogsShowAboutEmailHook('mailto:nick%40xfce.org', actions), true);
	actions.showUri = async () => { throw Error('no handler'); };
	assert.equal(await panelDialogsShowAboutEmailHook('mailto:x', actions), false);
	assert.deepEqual(calls, ['game', 'hide', 'mailto:nick%40xfce.org', ['Unable to open the e-mail address', 'no handler']]);
	assert.equal(panelDialogsAboutModel().version, '4.21.3-dev-aefc3ef');
	assert.match(removePluginDialogText('gone').primary, /^Plugin "gone" could not be loaded/);
});

test('PANEL_DEBUG parses like g_parse_debug_string and filters domains', async () => {
	const { panelDebugSetup, panelDebug, panelDebugFiltered, panelDebugHasDomain, PanelDebugFlag, gParseDebugString } = await import('./panel-debug.ts');
	const lines = [];
	panelDebugSetup({ PANEL_DEBUG: 'main,itembar' }, line => lines.push(line));
	panelDebug(PanelDebugFlag.Application, 'one');
	panelDebugFiltered(PanelDebugFlag.Application, 'hidden');
	panelDebugFiltered(PanelDebugFlag.Itembar, 'two');
	assert.deepEqual(lines, ['xfce4-panel(application): one', 'xfce4-panel(itembar): two']);
	panelDebugSetup({ PANEL_DEBUG: 'all' }, line => lines.push(line));
	panelDebug(PanelDebugFlag.Main, 'x');
	assert.equal(panelDebugHasDomain(PanelDebugFlag.Gdb), false);
	assert.equal(panelDebugHasDomain(PanelDebugFlag.Clock), true);
	assert.equal(gParseDebugString('all,clock', [['clock', 1], ['pager', 2]]), 2);
	panelDebugSetup({}, () => assert.fail('no output without PANEL_DEBUG'));
	panelDebug(PanelDebugFlag.Main, 'quiet');
});

test('panel_properties_bind reads, saves and writes back object properties', async () => {
	const { panelPropertiesBind, panelPropertiesUnbind } = await import('./panel-xfconf.ts');
	const writes = [], handlers = new Map(), notify = new Map();
	const channel = {
		getProperty: async path => path === '/p/size' ? 30 : path === '/p/background-rgba' ? [1, 0, 0, 0.5] : undefined,
		setProperty: async (...args) => writes.push(args),
		connect: (signal, callback) => { handlers.set(signal, callback); return handlers.size; },
		disconnect: id => writes.push(['disconnect', id]),
	};
	const values = { size: 48, 'background-rgba': null };
	const object = { getProperty: name => values[name], setProperty: (name, value) => { values[name] = value; notify.get(name)?.(); }, connectNotify: (name, callback) => { notify.set(name, callback); return () => notify.delete(name); } };
	await panelPropertiesBind(channel, object, '/p', [{ property: 'size', type: 'u' }, { property: 'background-rgba', type: 'rgba' }], false);
	assert.deepEqual(values, { size: 30, 'background-rgba': { red: 1, green: 0, blue: 0, alpha: 0.5 } });
	handlers.get('property-changed::/p/size')(null, '/p/size', 26);
	assert.equal(values.size, 26);
	assert.deepEqual(writes, []);
	object.setProperty('background-rgba', { red: 0, green: 1, blue: 0, alpha: 1 });
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(writes, [['/p/background-rgba', [0, 1, 0, 1], 'av', 'd']]);
	panelPropertiesUnbind(object);
	assert.equal(notify.size, 0);
});

test('help asks before going online unless help.rc says auto-online', async () => {
	const { panelUtilsShowHelp, panelHelpRedirectUri } = await import('./panel-utils.ts');
	assert.equal(panelHelpRedirectUri({ LANG: 'de_DE.UTF-8' }, 'preferences', null), 'https://docs.xfce.org/help.php?version=4.21&locale=de_DE&component=xfce4-panel&page=preferences');
	const opened = [];
	let asked = 0;
	const deps = { env: { HOME: '/h' }, readText: async () => null, confirm: async () => { asked++; return false; }, openUri: async uri => opened.push(uri) };
	await panelUtilsShowHelp(deps, null, null);
	assert.deepEqual([asked, opened], [1, []]);
	deps.readText = async path => path === '/h/.config/xfce4/help.rc' ? 'auto-online=true\n' : null;
	await panelUtilsShowHelp(deps, 'add-new-items', null);
	assert.deepEqual([asked, opened], [1, ['https://docs.xfce.org/help.php?version=4.21&locale=C&component=xfce4-panel&page=add-new-items']]);
});
