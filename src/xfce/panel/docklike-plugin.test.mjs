import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DocklikePlugin } from './plugins/docklike/docklike.ts';
import { AppInfos, shellFirstArgument } from './plugins/docklike/app-infos.ts';

function memoryFs(files = {}) {
	const data = new Map(Object.entries(files).map(([k, v]) => [k, new TextEncoder().encode(v)]));
	const writes = [];
	return {
		data, writes,
		async readFile(path) { if (!data.has(path)) throw Error('ENOENT ' + path); return data.get(path); },
		async writeFileAtomic(path, bytes) { writes.push(path); data.set(path, bytes); },
		async mkdir() {},
		async stat(path) {
			if (data.has(path)) return { size: 1, mtime: 0, directory: false, executable: true };
			const prefix = path.replace(/\/+$/, '') + '/';
			if ([...data.keys()].some(k => k.startsWith(prefix))) return { size: 0, mtime: 0, directory: true };
			throw Error('ENOENT ' + path);
		},
		text(path) { return new TextDecoder().decode(data.get(path)); },
	};
}

const desktop = (name, exec, extra = '') => '[Desktop Entry]\nType=Application\nName=' + name + '\nExec=' + exec + '\nIcon=' + name.toLowerCase() + '\n' + extra;

const appFiles = {
	'/usr/bin/mousepad': '', '/usr/bin/firefox-bin': '', '/usr/bin/sh': '', '/usr/bin/xterm': '',
	'/usr/share/applications/org.xfce.mousepad.desktop': desktop('Mousepad', 'mousepad %F', 'Actions=new;\n\n[Desktop Action new]\nName=New Window\nExec=mousepad --new\n'),
	'/usr/share/applications/firefox.desktop': desktop('Firefox', '/usr/bin/firefox-bin %u', 'StartupWMClass=Navigator\n'),
	'/usr/share/applications/script.desktop': desktop('Script Runner', 'sh -c run'),
	'/usr/share/applications/broken.desktop': desktop('Broken', 'not-installed'),
	'/usr/share/applications/sub/xterm.desktop': desktop('XTerm', 'xterm'),
};

function services(extraFiles = {}) {
	const fs = memoryFs({ ...appFiles, ...extraFiles });
	const entries = Object.keys(appFiles).filter(p => p.endsWith('.desktop')).map(path => ({
		id: path.slice('/usr/share/applications/'.length).replace('/', '-'), path, name: path, categories: [], keywords: [],
	}));
	let windows = [];
	const listeners = [];
	const calls = [];
	const windowList = {
		list: () => windows,
		subscribe(cb) { listeners.push(cb); return () => {}; },
		getWorkspace: () => 0,
		listWorkspaces: () => [],
	};
	for (const name of ['activate', 'minimize', 'unminimize', 'maximize', 'unmaximize', 'close', 'activateWorkspace'])
		windowList[name] = async id => { calls.push([name, id]); };
	const emit = event => {
		if (event.type === 'added') windows = [...windows, event.window];
		else if (event.type === 'changed') windows = windows.map(w => w.id === event.window.id ? event.window : w);
		else if (event.type === 'removed') windows = windows.filter(w => w.id !== event.id);
		for (const cb of listeners) cb(event);
	};
	return {
		calls, emit, fs,
		setWindows(list) { windows = list; },
		services: {
			fs, env: { HOME: '/home/u', PATH: '/usr/bin', XDG_DATA_HOME: '/home/u/.local/share', XDG_DATA_DIRS: '/usr/share' },
			garcon: { listApplications: async () => entries, subscribe: () => () => {} },
			launcher: { launch: async (entry, options) => calls.push(['launch', entry.path, options?.action]), spawn: async argv => calls.push(['spawn', ...argv]), openUri: async uri => calls.push(['uri', uri]) },
			windows: windowList,
			icons: { lookup: async name => ({ url: 'icon:' + name }) },
			display: { monitors: () => [{ id: 'm0', x: 0, y: 0, width: 1000, height: 800, primary: true, scale: 1, workarea: { x: 0, y: 0, width: 1000, height: 800 } }], subscribe: () => () => {} },
		},
	};
}

const win = (id, appId, extra = {}) => ({ id, title: id + ' title', appId, workspace: 0, minimized: false, maximized: false, active: false, urgent: false, skipTaskbar: false, sticky: false, x: 0, y: 0, width: 100, height: 100, ...extra });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function plugin(env, rc) {
	if (rc !== undefined) env.fs.data.set('/home/u/.config/xfce4/panel/docklike-3.rc', new TextEncoder().encode(rc));
	const states = [];
	const p = new DocklikePlugin(env.services, 3, 1, state => states.push(state));
	await p.init();
	p.setPanel(48, 0, 11, null);
	await tick();
	return { p, states, last: () => p.snapshot() };
}

test('docklike AppInfos matching: WMClass, id, name, Exec, first word, aliases and load checks', async () => {
	const env = services();
	const infos = new AppInfos({ ...env.services, warn() {} });
	await infos.init([[], []], () => {});
	assert.equal(infos.search('navigator').mId, 'firefox');
	assert.equal(infos.search('org.xfce.mousepad').mId, 'org.xfce.mousepad');
	assert.equal(infos.search('mousepad').mId, 'org.xfce.mousepad');
	assert.equal(infos.search('firefox-bin').mId, 'firefox');
	assert.equal(infos.search('xterm').mId, 'xterm');
	assert.equal(infos.search('mousepad extra words').mId, 'org.xfce.mousepad');
	// the excluded shell binary does not name the app; its Name has a space
	assert.equal(infos.search('sh').mGAppInfo, null);
	// the Exec program is not on PATH, so GIO refuses the file
	assert.equal(infos.search('broken').mGAppInfo, null);
	const missing = infos.search('nothing');
	assert.equal(missing.mName, 'nothing');
	assert.notEqual(infos.search('nothing'), missing, 'every miss is a new AppInfo');
	assert.equal(infos.search('xfce4-panel').mName, 'panel-preferences');
	assert.deepEqual(infos.search('mousepad').getActions(), ['new']);
	assert.equal(shellFirstArgument('"/opt/My App/run" --x'), '/opt/My App/run');
	assert.equal(shellFirstArgument('# nothing'), null);
});

test('docklike groups: pinned launcher, window joins its group, unmatched windows stay apart', async () => {
	const env = services();
	env.setWindows([win('w1', 'mousepad'), win('w2', 'unknown-app'), win('w3', 'unknown-app')]);
	const { last } = await plugin(env, '[user]\npinned=firefox;org.xfce.mousepad;\n');
	const groups = last().groups;
	assert.deepEqual(groups.map(g => [g.classId, g.pinned, g.windowsCount, g.visible]), [
		['Firefox', true, 0, true], ['Mousepad', true, 1, true], ['unknown-app', false, 1, true], ['unknown-app', false, 1, true]]);
	assert.equal(groups[0].tooltip, 'Firefox');
	assert.equal(groups[1].tooltip, null);
	assert.equal(groups[1].items[0].label, 'w1 title');
	assert.equal(last().iconSize, 38);
	assert.equal(last().spacing, 4);
	assert.equal(groups[0].iconUrl, 'icon:firefox');
	assert.deepEqual(groups[0].contextMenu.map(e => e.label ?? '-'), ['Pinned to Dock', 'Edit Launcher...', '-', 'Close All']);
	assert.deepEqual(groups[1].contextMenu.map(e => e.label ?? '-'), ['Pinned to Dock', 'Edit Launcher...', '-', 'New Window', '-', 'Close All']);
	assert.deepEqual(groups[2].contextMenu.map(e => e.label), ['Select Launcher...', 'Create Launcher...']);
});

test('docklike click, middle-click and scroll behaviors', async () => {
	const env = services();
	env.setWindows([win('a', 'mousepad', { active: true }), win('b', 'mousepad'), win('c', 'xterm')]);
	const { p, last } = await plugin(env, '[user]\npinned=firefox;\n');
	const key = name => last().groups.find(g => g.classId === name).key;
	assert.equal(last().groups.find(g => g.classId === 'Mousepad').active, true);
	// the active group minimizes its windows
	await p.event('release', [key('Mousepad'), 1, false]);
	assert.deepEqual(env.calls.splice(0), [['minimize', 'a'], ['minimize', 'b']]);
	// an inactive group activates every window, the top one last
	await p.event('release', [key('XTerm'), 1, false]);
	await tick();
	assert.deepEqual(env.calls.splice(0), [['activateWorkspace', 0], ['activate', 'c']]);
	// a pinned group without windows, or Shift, launches
	await p.event('release', [key('Firefox'), 1, false]);
	await p.event('release', [key('XTerm'), 1, true]);
	assert.deepEqual(env.calls.splice(0).map(c => c[1]), ['/usr/share/applications/firefox.desktop', '/usr/share/applications/sub/xterm.desktop']);
	// middle button: close all by default, then launch new, then nothing
	await p.event('release', [key('Mousepad'), 2, false]);
	assert.deepEqual(env.calls.splice(0), [['close', 'a'], ['close', 'b']]);
	p.setSetting('middleButtonBehavior', 1);
	await p.event('release', [key('Mousepad'), 2, false]);
	assert.equal(env.calls.splice(0)[0][0], 'launch');
	p.setSetting('middleButtonBehavior', 2);
	await p.event('release', [key('Mousepad'), 2, false]);
	assert.deepEqual(env.calls.splice(0), []);
	// scroll on the active group cycles the top window
	await p.event('scroll', [key('Mousepad'), 'up']);
	await tick();
	assert.deepEqual(env.calls.splice(0), [['activateWorkspace', 0], ['activate', 'b']]);
	await p.event('launch-action', [key('Mousepad'), 'new']);
	assert.deepEqual(env.calls.splice(0), [['launch', '/usr/share/applications/org.xfce.mousepad.desktop', 'new']]);
	await p.event('edit', [key('Mousepad')]);
	assert.deepEqual(env.calls.splice(0), [['spawn', 'xfce-desktop-item-edit', '/usr/share/applications/org.xfce.mousepad.desktop']]);
	await p.flush();
	assert.match(env.fs.text('/home/u/.config/xfce4/panel/docklike-3.rc'), /middleButtonBehavior=2/);
});

test('docklike pin, unpin, reorder and remove persist the pinned list in the plugin rc', async () => {
	const env = services();
	env.setWindows([win('a', 'mousepad'), win('c', 'xterm')]);
	const { p, last } = await plugin(env, '[user]\npinned=firefox;ghost;\n');
	const rc = () => env.fs.text('/home/u/.config/xfce4/panel/docklike-3.rc');
	const key = name => last().groups.find(g => g.classId === name).key;
	await p.event('pin-toggle', [key('Mousepad')]);
	await p.flush();
	// the uninstalled "ghost" has no file and drops out at the first save
	assert.match(rc(), /pinned=firefox;org.xfce.mousepad;/);
	await p.event('move', [key('XTerm'), key('Firefox')]);
	assert.deepEqual(last().groups.map(g => g.classId), ['XTerm', 'Firefox', 'ghost', 'Mousepad']);
	await p.event('pin-toggle', [key('XTerm')]);
	await p.flush();
	assert.match(rc(), /pinned=xterm;firefox;org.xfce.mousepad;/);
	await p.event('pin-toggle', [key('Firefox')]);
	await p.flush();
	assert.match(rc(), /pinned=xterm;org.xfce.mousepad;/);
	assert.equal(last().groups.find(g => g.classId === 'Firefox').visible, false);
	// Remove on a pinned group without a launcher
	const env2 = services();
	const second = await plugin(env2, '[user]\npinned=ghost;firefox;\n');
	assert.deepEqual(second.last().groups[0].contextMenu.map(e => e.label), ['Remove']);
	await second.p.event('remove', [second.last().groups[0].key]);
	await second.p.flush();
	assert.match(env2.fs.text('/home/u/.config/xfce4/panel/docklike-3.rc'), /pinned=firefox;/);
	assert.deepEqual(second.last().groups.map(g => g.classId), ['Firefox']);
});

test('docklike window events: open, activate, minimize label, skip-tasklist and close', async () => {
	const env = services();
	const { p, last } = await plugin(env, '');
	env.emit({ type: 'added', window: win('a', 'mousepad') });
	env.emit({ type: 'added', window: win('b', 'mousepad') });
	env.emit({ type: 'added', window: win('c', 'mousepad') });
	await tick();
	let group = last().groups.find(g => g.classId === 'Mousepad');
	assert.equal(group.windowsCount, 3);
	// pack_end: the newest window is drawn first
	assert.deepEqual(group.items.map(i => i.windowId), ['c', 'b', 'a']);
	assert.equal(group.countMarkup, '');
	p.setSetting('showWindowCount', true);
	group = last().groups.find(g => g.classId === 'Mousepad');
	assert.equal(group.countMarkup, '<b>3</b>');
	env.emit({ type: 'changed', window: win('b', 'mousepad', { active: true }) });
	group = last().groups.find(g => g.classId === 'Mousepad');
	assert.equal(group.active, true);
	assert.deepEqual(group.items.map(i => [i.windowId, i.labelStyle, i.activeMenuItem]), [['c', 'plain', false], ['b', 'bold', true], ['a', 'plain', false]]);
	// state-changed does not relabel: the italic shows at the next updateLabel
	env.emit({ type: 'changed', window: win('a', 'mousepad', { minimized: true }) });
	assert.equal(last().groups.find(g => g.classId === 'Mousepad').items[2].labelStyle, 'plain');
	env.emit({ type: 'changed', window: win('a', 'mousepad', { minimized: true, title: 'renamed' }) });
	assert.equal(last().groups.find(g => g.classId === 'Mousepad').items[2].labelStyle, 'italic');
	// GroupWindow::updateState reads the old skip state: the first update keeps the window
	env.emit({ type: 'changed', window: win('c', 'mousepad', { skipTaskbar: true }) });
	assert.equal(last().groups.find(g => g.classId === 'Mousepad').items.length, 3);
	env.emit({ type: 'changed', window: win('c', 'mousepad', { skipTaskbar: true, title: 'x', urgent: true }) });
	assert.equal(last().groups.find(g => g.classId === 'Mousepad').items.length, 2);
	env.emit({ type: 'removed', id: 'b' });
	group = last().groups.find(g => g.classId === 'Mousepad');
	assert.deepEqual(group.items.map(i => i.windowId), ['a']);
	// window-closed comes before the active window is cleared: the group stays active
	assert.equal(group.active, true);
	await p.event('close-window', ['a']);
	await p.event('window-action', ['a', { action: 'minimize' }]);
	// a minimized window has no CAN_MAXIMIZE on Broadway (window_capabilities_from_state)
	await p.event('window-action', ['a', { action: 'maximize' }]);
	await p.event('window-action', ['a', 'maximize']);
	assert.deepEqual(env.calls.splice(0), [['close', 'a'], ['unminimize', 'a']]);
	assert.deepEqual(last().groups.find(g => g.classId === 'Mousepad').items[0].actions,
		{ state: 2, capabilities: 2, workspace: 0, workspaces: env.services.windows.listWorkspaces(), neighbors: [false, false, false, false] });
});

test('docklike only-display-visible and only-display-screen filters', async () => {
	const env = services();
	env.setWindows([win('a', 'xterm', { workspace: 1 }), win('b', 'xterm', { x: 1200 })]);
	const two = [{ id: 'm0', x: 0, y: 0, width: 1000, height: 800, primary: true }, { id: 'm1', x: 1000, y: 0, width: 1000, height: 800, primary: false }];
	env.services.display.monitors = () => two;
	const { p, last } = await plugin(env, '[user]\nonlyDisplayVisible=true\n');
	assert.equal(last().groups.filter(g => g.windowsCount).length, 1, 'the window on workspace 1 is left out');
	p.setSetting('onlyDisplayScreen', true);
	assert.equal(last().groups.filter(g => g.windowsCount).length, 0, 'the window on monitor m1 is left out too');
	p.setPanel(48, 0, 11, 'm1');
	assert.equal(last().groups.filter(g => g.windowsCount).length, 1);
	await p.flush();
	assert.match(env.fs.text('/home/u/.config/xfce4/panel/docklike-3.rc'), /onlyDisplayScreen=true/);
});

test('docklike icon size follows the panel size or the forced size', async () => {
	const env = services();
	const { p, last } = await plugin(env, '');
	for (const [size, icon] of [[20, 14], [28, 16], [38, 24], [41, 32], [60, 48]]) {
		p.setPanel(size, 0, 11, null);
		assert.equal(last().iconSize, icon);
	}
	p.setSetting('forceIconSize', true);
	p.setSetting('iconSize', 64);
	assert.equal(last().iconSize, 64);
	p.setPanel(30, 1, 5, null);
	assert.equal(last().orientation, 'vertical');
});
