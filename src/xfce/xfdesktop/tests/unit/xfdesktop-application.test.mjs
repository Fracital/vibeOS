// XfdesktopApplication, XfceDesktop and the worker program they run in:
// actions, command lines, menus, the Arrange Icons dialog, reload, quit and
// monitor mirror sets.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createWorker } from '../../xfdesktop.worker.ts';
import { buildMonitorMirrorSets, gListSort, mirrorSetMonitorsCompare } from '../../xfdesktop-application.ts';
import { XfwMonitor } from '../../xfw-screen.ts';
import { setAccountsserviceUserBg } from '../../xfce-desktop.ts';

const flush = async (count = 5) => { for (let i = 0; i < count; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

async function waitFor(predicate, what) {
	for (let i = 0; i < 200; i++) {
		const value = predicate();
		if (value) return value;
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	throw Error('timed out waiting for ' + what);
}

function fakeSession(options = {}) {
	const messages = [], calls = [], files = new Map(), directories = new Set(), listeners = new Map();
	const desktop = '/home/dev/Desktop';
	const settings = new Map([['/desktop-icons/style', 2], ...(options.settings ?? [])]);
	const monitor = { id: 'viewport', x: 0, y: 0, width: 1000, height: 700, scale: 1, primary: true, workarea: { x: 0, y: 28, width: 1000, height: 672 } };
	const missing = path => Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
	for (const name of ['b.txt', 'a.txt', 'c.txt']) files.set(desktop + '/' + name, new Uint8Array([1]));
	let signal = 0;
	const channel = {
		prefetch: async () => {},
		getCached: (key, fallback) => settings.get(key) ?? fallback,
		connect: (name, callback) => { listeners.set(++signal, { name, callback }); return signal; },
		disconnect: id => listeners.delete(id),
		setProperty: async (key, value) => {
			settings.set(key, value);
			for (const { name, callback } of [...listeners.values()]) if (name === 'property-changed' || name === 'property-changed::' + key) callback(channel, key, value);
		},
	};
	const fs = {
		readFile: async path => { if (!files.has(path)) throw missing(path); return files.get(path); },
		readDir: async path => [...files.keys()].filter(p => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/')).map(p => p.slice(path.length + 1)),
		stat: async path => {
			if (directories.has(path)) return { directory: true, size: 0, mtime: 0, mimeType: 'inode/directory' };
			if (!files.has(path)) throw missing(path);
			return { directory: false, size: 1, mtime: 0, mimeType: 'text/plain' };
		},
		mkdir: async path => { directories.add(path); },
		writeFile: async (path, bytes) => files.set(path, bytes),
		writeFileAtomic: async (path, bytes) => files.set(path, bytes),
		watch: () => () => {},
		openUrl: async path => { calls.push(['openUrl', path]); return { url: 'blob:' + path, releaseId: path }; },
		releaseUrl: () => {},
	};
	const services = {
		env: { HOME: '/home/dev' },
		xfconf: { channel: () => channel },
		fs,
		display: { monitors: () => [monitor], activeMonitor: () => monitor.id, subscribe: () => () => {} },
		windows: { list: () => [], getWorkspace: () => 0, listWorkspaces: () => [{ id: 0, name: 'Workspace 1' }], subscribe: () => () => {} },
		garcon: { load: async () => ({ children: [{ kind: 'item', entry: { id: 'terminal', name: 'Terminal' } }] }), subscribe: () => () => {} },
		icons: { lookup: async name => ({ url: 'icon:' + name }), subscribe: () => () => {} },
		thumbnails: { lookup: async () => undefined, release: () => {} },
		bus: { call: async (...args) => { calls.push(args); return [false]; }, subscribe: () => () => {} },
		launcher: { launch: async entry => calls.push(['launch', entry.id]), spawn: async argv => calls.push(argv), openUri: async () => {} },
		session: { invoke: async action => calls.push(['session', action]), capabilities: async () => ({}) },
	};
	const context = { id: 'xfdesktop', services, send: (type, payload) => messages.push({ type, payload: structuredClone(payload) }) };
	return { messages, calls, settings, channel, context, monitor, desktop, directories };
}

const last = (messages, type) => messages.findLast(message => message.type === type)?.payload;
const frame = messages => last(messages, 'desktop-frames')[0];
const slots = messages => Object.fromEntries(frame(messages).icons.map(icon => [icon.label, [icon.row, icon.col]]));

test('build_monitor_mirror_sets and its g_list_sort order match the C oracle', () => {
	// Recorded by oracle/mirror-sets.c in the desktop area scratch tree: the
	// upstream functions over real GLib g_list_sort.
	const cases = JSON.parse(readFileSync('src/xfce/xfdesktop/fixtures/mirror-sets.oracle.json', 'utf8'));
	assert.equal(cases.length, 20);
	for (const { monitors, sets } of cases) {
		const objects = monitors.map(([name, primary, x, y, width, height]) =>
			new XfwMonitor(name, { id: name, x, y, width, height, primary, scale: 1, workarea: { x, y, width, height } }));
		assert.deepEqual(buildMonitorMirrorSets(objects).map(set => set.map(monitor => monitor.id)), sets, JSON.stringify(monitors));
	}
	// Upstream computes b_area from a_geom: non-primary monitors compare equal.
	const small = new XfwMonitor('s', { id: 's', x: 0, y: 0, width: 1, height: 1, primary: false, scale: 1, workarea: { x: 0, y: 0, width: 1, height: 1 } });
	const large = new XfwMonitor('l', { id: 'l', x: 0, y: 0, width: 9, height: 9, primary: false, scale: 1, workarea: { x: 0, y: 0, width: 9, height: 9 } });
	assert.equal(mirrorSetMonitorsCompare(small, large), 0);
	assert.deepEqual(gListSort([3, 1, 2], (a, b) => a - b), [1, 2, 3]);
});

test('set_accountsservice_user_bg takes the system bus warning path', () => {
	const warnings = [];
	setAccountsserviceUserBg('/wall.png', message => warnings.push(message));
	assert.deepEqual(warnings, ['Failed to get system bus: Could not connect: No such file or directory']);
});

test('startup creates the XDG desktop directory before constructing its translated file icon manager', async () => {
	const session = fakeSession();
	assert.equal(session.directories.has(session.desktop), false);
	const program = await createWorker(session.context);
	try {
		assert.equal(session.directories.has(session.desktop), true);
		const app = program.getApplication();
		await app?.whenIconViewManagerReady();
		await app?.getFileIconManagerHandle()?.settled();
		const before = session.messages.filter(message => message.type === 'desktop-menu-popup').length;
		assert.equal(await program.launch(['xfdesktop', '--menu']), 0);
		const menu = await waitFor(() => {
			const items = session.messages.filter(message => message.type === 'desktop-menu-popup');
			return items.length > before ? items.at(-1).payload : null;
		}, 'translated root menu');
		assert.equal(menu.items[0].label, 'Create Launcher...');
	} finally {
		await program.dispose();
	}
});

test('--arrange asks with the Arrange Icons dialog, sorts on ACCEPT and remembers Do not ask', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		await waitFor(() => last(session.messages, 'desktop-frames')?.[0]?.icons.length === 6, 'icons');
		await program.receive({ type: 'desktop-drop', payload: { ids: [session.desktop + '/a.txt'], uris: [], monitorId: 'viewport', row: 3, col: 4, action: 'move', time: 1 } });
		assert.deepEqual(slots(session.messages)['a.txt'], [3, 4]);

		// The remote command line answers 0 at once; the dialog runs in the view.
		assert.equal(await program.launch(['xfdesktop', '--arrange']), 0);
		const request = await waitFor(() => last(session.messages, 'desktop-dialog'), 'dialog');
		assert.equal(request.kind, 'arrange-icons');
		assert.equal(request.icon, 'icon:dialog-question');
		assert.deepEqual(slots(session.messages)['a.txt'], [3, 4]);

		await program.receive({ type: 'desktop-dialog-response', payload: { serial: request.serial, response: -6 } });
		await flush();
		assert.deepEqual(slots(session.messages)['a.txt'], [3, 4]);

		await program.launch(['xfdesktop', '--arrange']);
		const second = await waitFor(() => { const value = last(session.messages, 'desktop-dialog'); return value.serial !== request.serial && value; }, 'second dialog');
		await program.receive({ type: 'desktop-dialog-response', payload: { serial: second.serial, response: -3, doNotAskAgain: true } });
		await waitFor(() => slots(session.messages)['a.txt']?.join() !== '3,4', 'sort');
		// The special icons come first, then the files by name.
		const order = Object.entries(slots(session.messages)).sort(([, a], [, b]) => a[1] - b[1] || a[0] - b[0]).map(([label]) => label);
		assert.deepEqual(order.slice(-3), ['a.txt', 'b.txt', 'c.txt']);
		assert.equal(session.settings.get('/desktop-icons/confirm-sorting'), false);

		// No dialog once confirm-sorting is off; the menu item sorts the active desktop.
		const dialogs = session.messages.filter(message => message.type === 'desktop-dialog').length;
		await program.receive({ type: 'desktop-drop', payload: { ids: [session.desktop + '/c.txt'], uris: [], monitorId: 'viewport', row: 4, col: 5, action: 'move', time: 1 } });
		await program.receive({ type: 'desktop-action', payload: { action: 'arrange', ids: [], monitorId: 'viewport', time: 1 } });
		await waitFor(() => slots(session.messages)['c.txt']?.join() !== '4,5', 'menu sort');
		assert.equal(session.messages.filter(message => message.type === 'desktop-dialog').length, dialogs);
	} finally { await program.dispose(); }
});

test('command lines, menus, reload and the reload accelerator follow the application actions', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		// The translated file icon manager prepares app-info/template caches
		// asynchronously; awaiting only desktop-menus observed the old, empty
		// manager before its context menu had been installed.
		await program.getApplication()?.whenIconViewManagerReady();
		await program.getApplication()?.getFileIconManagerHandle()?.settled();
		await waitFor(() => last(session.messages, 'desktop-menus'), 'menus');
		// A remote invocation without an action is refused, as upstream.
		assert.equal(await program.launch(['xfdesktop']), 1);

		// The file icon manager resolves menu icons before it pops the menu up.
		const popups = () => session.messages.filter(message => message.type === 'desktop-menu-popup').length;
		const nextPopup = async (before, what) => {
			await waitFor(() => popups() > before, what);
			return last(session.messages, 'desktop-menu-popup');
		};
		let popupsBefore = popups();
		await program.launch(['xfdesktop', '--menu']);
		const root = await nextPopup(popupsBefore, 'root menu popup');
		assert.equal(root.desktopId, 'viewport');
		assert.deepEqual([root.x, root.y, root.button], [-1, -1, 0]);
		// The manager's menu, then menu_populate's separator and Applications.
		assert.equal(root.items[0].label, 'Create Launcher...');
		assert.equal(root.items.filter(item => item.label === 'Applications').length, 1);
		assert.equal(root.items.at(-1).children[0].label, 'Terminal');

		popupsBefore = popups();
		await program.launch(['xfdesktop', '--windowlist']);
		const windows = await nextPopup(popupsBefore, 'window list popup');
		assert.notEqual(windows.serial, root.serial);
		assert.ok(session.messages.some(message => message.type === 'desktop-menu-deactivate' && message.payload === root.serial));

		// A menu item runs its callback through the active menu.
		popupsBefore = popups();
		await program.launch(['xfdesktop', '--menu']);
		const again = await nextPopup(popupsBefore, 'second root menu popup');
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: again.serial, action: 'settings', time: 1 } });
		await waitFor(() => session.calls.some(call => call[0] === 'xfdesktop-settings'), 'settings');
		await program.receive({ type: 'desktop-menu-deactivated', payload: again.serial });
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: again.serial, action: 'run', time: 1 } });
		await flush();
		assert.ok(!session.calls.some(call => call[0] === 'xfce4-appfinder'));

		// Button 3 on the desktop window pops the root menu at the event.
		popupsBefore = popups();
		await program.receive({ type: 'desktop-event', payload: { id: 'viewport', event: { type: 'button-press', button: 3, state: 0, x: 10, y: 20, time: 5 } } });
		const pressed = await nextPopup(popupsBefore, 'button 3 popup');
		assert.deepEqual([pressed.x, pressed.y], [10, 20]);

		// reload_idle_cb refreshes every desktop with a forced backdrop load.
		// IMAGE_FORCE_RELOAD renders new media, which the desktop draws.
		const draws = () => session.messages.filter(message => message.type === 'desktop-backdrop').length;
		await waitFor(() => draws() > 0 || null, 'first backdrop');
		const loads = draws();
		await program.launch(['xfdesktop', '--reload']);
		await waitFor(() => draws() > loads || null, 'reload');
		// F5 is <Actions>/XfceDesktop/reload-1 on the desktop window's accel group.
		const before = draws();
		await program.receive({ type: 'desktop-event', payload: { id: 'viewport', event: { type: 'key-press', key: 'F5', state: 0 } } });
		await waitFor(() => draws() > before || null, 'accelerator reload');

		// The view restarting replays the window and its backdrop.
		const count = session.messages.length;
		await program.receive({ type: 'desktop-ready' });
		const replay = session.messages.slice(count).map(message => message.type);
		for (const type of ['desktop-window', 'desktop-place', 'desktop-backdrop', 'desktop-frames', 'desktop-menus']) assert.ok(replay.includes(type), type);
	} finally { await program.dispose(); }
});

test('--quit runs session_die: the application shuts down and the process exits once', async () => {
	const session = fakeSession();
	const exits = [];
	const program = await createWorker(session.context, { exit: status => { exits.push(status); } });
	await waitFor(() => last(session.messages, 'desktop-frames'), 'frames');
	assert.equal(await program.launch(['xfdesktop', '--quit']), 0);
	await waitFor(() => exits.length, 'exit');
	assert.deepEqual(exits, [0]);
	assert.ok(session.messages.some(message => message.type === 'desktop-remove' && message.payload === 'viewport'));
	await assert.rejects(program.launch(['xfdesktop', '--reload']), /not running/);
	await program.dispose();
	await program.dispose();
	assert.deepEqual(exits, [0]);
});

test('delete-event asks the session manager for a logout with the dialog', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		await waitFor(() => last(session.messages, 'desktop-frames'), 'frames');
		// xfce_session_client_connect registered with org.xfce.SessionManager.
		await waitFor(() => session.calls.some(call => call[3] === 'RegisterClient2'), 'registration');
		await program.receive({ type: 'desktop-event', payload: { id: 'viewport', event: { type: 'delete' } } });
		// session_logout: xfce_session_client_request_shutdown (ASK) is Logout (TRUE, TRUE).
		const logout = await waitFor(() => session.calls.find(call => call[3] === 'Logout'), 'logout');
		assert.deepEqual(logout.slice(0, 3), ['org.xfce.SessionManager', '/org/xfce/SessionManager', 'org.xfce.Session.Manager']);
		assert.deepEqual(logout[5], [true, true]);
		// C has no fallback to the platform session actions.
		assert.ok(!session.calls.some(call => call[0] === 'session'));
	} finally { await program.dispose(); }
});

test('--version prints the build options and the process ends with status 0', async () => {
	const session = fakeSession();
	await assert.rejects(createWorker(session.context, undefined, ['xfdesktop', '--version']), error => error.status === 0);
	// Without a running instance, a remote-only command is not started.
	await assert.rejects(createWorker(fakeSession().context, undefined, ['xfdesktop', '--reload']), error => error.status === 1);
});

test('the native port closes its view on --quit and a later launch starts a fresh application', async () => {
	const { port } = await import('../../port.ts');
	const session = fakeSession();
	const names = [], views = [];
	session.context.services.bus.exportObject = () => () => {};
	session.context.services.bus.requestName = async name => names.push(['request', name]);
	session.context.services.bus.releaseName = async name => names.push(['release', name]);
	const host = { openView: async options => { views.push(['open', options.kind]); return 'view'; }, closeView: async () => { views.push(['close']); } };
	const handle = await port.start(host, { ...session.context, argv: ['xfdesktop'] });
	await waitFor(() => last(session.messages, 'desktop-frames'), 'frames');
	await handle.launch(['xfdesktop', '--quit']);
	await waitFor(() => views.some(([kind]) => kind === 'close'), 'view close');
	assert.deepEqual(names, [['request', 'org.xfce.xfdesktop'], ['release', 'org.xfce.xfdesktop']]);
	await handle.launch(['xfdesktop']);
	assert.deepEqual(views, [['open', 'desktop'], ['close'], ['open', 'desktop']]);
	assert.equal(names.at(-1)[0], 'request');
	await handle.dispose();
	assert.equal(names.at(-1)[0], 'release');
});

test('the worker routes ICON_VIEW_MESSAGE to the icon view proxies and the desktop takes the presses they propagate', async () => {
	const { XfdesktopIconViewProxy } = await import('../../xfdesktop-icon-view-proxy.ts');
	const { ICON_VIEW_MESSAGE } = await import('../../icon-view-messages.ts');
	const { xfceDesktopButtonPressHandled } = await import('../../xfce-desktop.view.ts');
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		const posted = [];
		const proxy = new XfdesktopIconViewProxy({ monitorId: 'viewport', channel: session.channel, send: message => posted.push(message) });
		assert.equal(posted[0].kind, 'new');
		const activated = [];
		proxy.connect('icon-activated', () => activated.push(true));
		await program.receive({ type: ICON_VIEW_MESSAGE, payload: { kind: 'signal', id: proxy.id, name: 'icon-activated', args: [] } });
		assert.equal(activated.length, 1);
		proxy.destroy();
	} finally { await program.dispose(); }
	// xfce_desktop_button_press_event answers TRUE only for the menu presses.
	assert.equal(xfceDesktopButtonPressHandled({ type: 'button-press', button: 3, state: 0 }), true);
	assert.equal(xfceDesktopButtonPressHandled({ type: 'button-press', button: 1, state: 1 }), true);
	assert.equal(xfceDesktopButtonPressHandled({ type: 'button-press', button: 2, state: 0 }), true);
	assert.equal(xfceDesktopButtonPressHandled({ type: 'button-press', button: 1, state: 0 }), false);
	assert.equal(xfceDesktopButtonPressHandled({ type: '2button-press', button: 3, state: 0 }), false);
});

test('create_icon_view and xfdesktop_icon_view_holder_new give the view the widget, then its GtkFixed at the workarea', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		const app = program.getApplication();
		const desktop = app.getDesktops()[0];
		const start = session.messages.length;
		const iconView = app.createIconView(desktop);
		const holder = app.createIconViewHolder(desktop, iconView);
		const sent = session.messages.slice(start);
		const created = sent.findIndex(message => message.type === 'xfdesktop-icon-view' && message.payload.kind === 'new');
		const init = sent.findIndex(message => message.type === 'icon-view-holder-init');
		const geometry = sent.findIndex(message => message.type === 'icon-view-holder-geometry');
		assert.ok(created >= 0 && created < init && init < geometry);
		assert.deepEqual(sent[init].payload, { desktopId: 'viewport', iconViewId: 'viewport' });
		// update_x11_icon_view_geometry: the workarea relative to the monitor.
		assert.deepEqual(sent[geometry].payload, { desktopId: 'viewport', x: 0, y: 28, width: 1000, height: 672 });
		// Broadway takes init_for_x11: no menu parent.
		assert.equal(holder.getMenuParent(), null);
		holder.destroy();
		assert.equal(last(session.messages, 'icon-view-holder-destroy'), 'viewport');
		iconView.destroy();
		assert.equal(session.messages.findLast(message => message.type === 'xfdesktop-icon-view').payload.kind, 'destroy');
	} finally { await program.dispose(); }
});
