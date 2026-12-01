import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WindowMenuPlugin, WindowMenuButtonStyle } from './plugins/windowmenu/windowmenu.ts';

const win = (id, extra = {}) => ({ id, title: 'W' + id, icon: 'icon-' + id, workspace: 0, minimized: false, maximized: false, active: false, urgent: false, skipTaskbar: false, sticky: false, x: 0, y: 0, width: 10, height: 10, ...extra });

function services(windows, workspaces = [{ id: 0, name: 'Workspace 1' }], active = 0, states = new Map()) {
	const calls = [];
	return {
		calls,
		windows: {
			list: () => windows, listWorkspaces: () => workspaces, getWorkspace: () => active,
			activateWorkspace: async id => calls.push(['workspace', id]), activate: async id => calls.push(['activate', id]),
			...Object.fromEntries(['minimize', 'unminimize', 'maximize', 'unmaximize', 'close'].map(name => [name, async id => calls.push([name, id])])),
			moveToWorkspace: async (id, ws) => calls.push(['move', id, ws]),
		},
		windowState: { get: id => states.get(id) },
	};
}
const icons = { desktop: 'desktop.png', missing: 'missing.png', add: 'add.png', remove: 'remove.png' };

test('window menu properties: Broadway forces workspace names and all workspaces off', () => {
	const plugin = new WindowMenuPlugin(services([]), { style: 2, 'workspace-actions': true, 'workspace-names': true, 'all-workspaces': true, 'urgentcy-notification': false });
	assert.deepEqual(['style', 'workspace-actions', 'workspace-names', 'urgentcy-notification', 'all-workspaces'].map(key => plugin.getProperty(key)), [WindowMenuButtonStyle.Text, true, false, false, false]);
	assert.equal(plugin.small, false);
	const defaults = new WindowMenuPlugin(services([]), { style: 7 });
	assert.deepEqual([defaults.buttonStyle, defaults.workspaceActions, defaults.urgentcyNotification, defaults.small], [0, false, true, true]);
});

test('window menu lists active-workspace windows with GTK decorations and markup', () => {
	const states = new Map([['b', { shaded: true, stackingIndex: 0 }], ['a', { stackingIndex: 1 }], ['c', { stackingIndex: 2 }], ['d', { stackingIndex: 3, skipPager: true }], ['e', { stackingIndex: 4 }]]);
	const windows = [win('a', { active: true }), win('b'), win('c', { minimized: true, urgent: true, title: '' }), win('d'), win('e', { workspace: 1 })];
	const plugin = new WindowMenuPlugin(services(windows, [{ id: 0, name: '' }, { id: 1, name: '' }], 0, states), {}, icons);
	const items = plugin.menuNew();
	assert.deepEqual(items.map(({ actions: _actions, ...item }) => item), [
		{ kind: 'window', window: 'b', label: '=Wb=', tooltip: 'Wb', bold: false, italic: false, icon: 'icon-b', lucency: 100 },
		{ kind: 'window', window: 'a', label: 'Wa', tooltip: 'Wa', bold: true, italic: true, icon: 'icon-a', lucency: 100 },
		{ kind: 'window', window: 'c', label: '[?]', tooltip: '?', bold: true, italic: false, icon: 'icon-c', lucency: 50 },
	]);
	// what xfw_window_action_menu_new reads: the Broadway state and capabilities, no neighbors
	assert.deepEqual(items[2].actions, {
		// minimized and urgent; a minimized window can only unminimize
		state: 2 | 1024, capabilities: 2, workspace: 0,
		workspaces: [{ id: 0, name: '' }, { id: 1, name: '' }], neighbors: [false, false, false, false],
	});
});

test('window menu action menu items reach the window through the Broadway capabilities', async () => {
	const s = services([win('a'), win('m', { minimized: true })]);
	const plugin = new WindowMenuPlugin(s, {}, icons);
	for (const action of ['minimize', 'maximize', 'move', 'resize', 'above', 'pin', 'close']) plugin.windowAction('a', { action });
	plugin.windowAction('m', { action: 'maximize' });
	plugin.windowAction('m', { action: 'minimize' });
	plugin.windowAction('a', { action: 'workspace', workspace: 0 });
	plugin.windowAction('gone', { action: 'close' });
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(s.calls, [['minimize', 'a'], ['maximize', 'a'], ['close', 'a'], ['unminimize', 'm']]);
	assert.deepEqual(plugin.snapshot().actionIcons, { minimize: '', maximize: '', close: '' });
});

test('window menu shows No Windows and urgent windows from other workspaces', () => {
	const windows = [win('x', { workspace: 1, urgent: true }), win('y', { workspace: 1 })];
	const plugin = new WindowMenuPlugin(services(windows, [{ id: 0, name: 'One' }, { id: 1, name: 'Two' }], 0), {}, icons);
	assert.equal(plugin.urgentWindows, 1);
	assert.deepEqual(plugin.menuNew().map(item => item.kind === 'window' ? item.window : item.kind === 'item' ? item.label : item.kind), ['No Windows', 'separator', 'x']);
	plugin.setProperty('urgentcy-notification', false);
	assert.equal(plugin.urgentWindows, 0);
	assert.deepEqual(plugin.menuNew().map(item => item.kind), ['item']);
	assert.equal(plugin.snapshot().blinking, false);
});

test('window menu workspace actions follow the Broadway dummy group capabilities', () => {
	const plugin = new WindowMenuPlugin(services([win('a')]), { 'workspace-actions': true }, icons);
	assert.deepEqual(plugin.menuNew().slice(1), [
		{ kind: 'separator' },
		{ kind: 'item', label: 'Add Workspace', sensitive: false, action: 'workspace-add', icon: 'add.png' },
		{ kind: 'item', label: 'Remove Workspace "Workspace 0"', sensitive: false, action: 'workspace-remove', icon: 'remove.png' },
	]);
	const groups = { listGroups: () => [{ id: 'g', workspaceIds: [0, 1], activeWorkspace: 0, canCreate: true, removableWorkspaceIds: [1] }], createWorkspace: async () => {}, removeWorkspace: async () => {} };
	const withGroups = new WindowMenuPlugin({ ...services([], [{ id: 0, name: '' }, { id: 1, name: '' }]), workspaceGroups: groups }, { 'workspace-actions': true }, icons);
	const [, , add, remove] = withGroups.menuNew();
	assert.equal(add.sensitive, true);
	// only the active workspace is iterated, so n_workspaces is 1
	assert.deepEqual([remove.label, remove.sensitive], ['Remove Workspace 1', false]);
});

test('window menu button icon tracks the active window or the desktop', () => {
	const states = new Map([['dock', { skipPager: true }]]);
	assert.deepEqual(new WindowMenuPlugin(services([]), {}, icons).activeWindow(), { icon: 'desktop.png', iconName: 'user-desktop', tooltip: 'Desktop' });
	assert.deepEqual(new WindowMenuPlugin(services([win('dock', { active: true, skipTaskbar: true })], undefined, 0, states), {}, icons).activeWindow().iconName, 'user-desktop');
	assert.deepEqual(new WindowMenuPlugin(services([win('a', { active: true })]), {}, icons).activeWindow(), { icon: 'icon-a', iconName: '', tooltip: 'Wa' });
	assert.deepEqual(new WindowMenuPlugin(services([win('a', { active: true, icon: undefined })]), {}, icons).activeWindow().iconName, 'image-missing');
});

test('window menu item buttons: 1 switches workspace then activates, 2 activates, 3 is unsupported', async () => {
	const s = services([win('a', { workspace: 1 })], [{ id: 0, name: '' }, { id: 1, name: '' }]);
	const plugin = new WindowMenuPlugin(s, {}, icons);
	assert.equal(await plugin.windowItemActivate('a', 1), true);
	assert.equal(await plugin.windowItemActivate('a', 2), true);
	assert.equal(await plugin.windowItemActivate('a', 3), false);
	await plugin.workspaceItemActive(1);
	await plugin.workspaceItemActive(5);
	assert.deepEqual(s.calls, [['workspace', 1], ['activate', 'a'], ['activate', 'a'], ['workspace', 1]]);
});

test('window menu style properties clamp as window_menu_plugin_style_updated does', () => {
	const plugin = new WindowMenuPlugin(services([win(1, { minimized: true })]), {}, icons);
	assert.deepEqual([plugin.minimizedIconLucency, plugin.ellipsizeMode, plugin.maxWidthChars], [50, 'middle', 24]);
	plugin.styleUpdated({ minimizedIconLucency: 140, ellipsizeMode: 'end', maxWidthChars: 300 });
	// max-width-chars is clamped to the lucency range, as upstream does
	assert.deepEqual([plugin.minimizedIconLucency, plugin.ellipsizeMode, plugin.maxWidthChars], [100, 'end', 100]);
	assert.equal(plugin.snapshot().ellipsizeMode, 'end');
	plugin.styleUpdated({ minimizedIconLucency: 20, ellipsizeMode: 'bogus' });
	assert.deepEqual([plugin.minimizedIconLucency, plugin.ellipsizeMode, plugin.maxWidthChars], [20, 'middle', 24]);
});
