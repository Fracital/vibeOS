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
import { XfdesktopIconViewRemote } from '../../icon-view-remote.ts';
import { fixedPitchMeasurer } from '../../xfdesktop-cell-renderer-icon-label.ts';
import { ICON_VIEW_MESSAGE } from '../../icon-view-messages.ts';
import { loadIconPositions } from '../../icon-position-yaml.ts';

const flush = async (count = 5) => { for (let i = 0; i < count; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

async function waitFor(predicate, what) {
	for (let i = 0; i < 200; i++) {
		const value = await predicate();
		if (value) return value;
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	throw Error('timed out waiting for ' + what);
}

function fakeSession(options = {}) {
	const messages = [], calls = [], files = new Map(), directories = new Set(['/','/home/dev','/home/dev/Templates','/tmp','/home/dev/.local/share/Trash/files']), listeners = new Map(), watches = new Map();
	const desktop = '/home/dev/Desktop';
	const settings = new Map([['/desktop-icons/style', 2], ...(options.settings ?? [])]);
	const monitor = { id: 'viewport', x: 0, y: 0, width: 1000, height: 700, scale: 1, primary: true, workarea: { x: 0, y: 28, width: 1000, height: 672 } };
	const missing = path => Object.assign(Error('ENOENT: ' + path), { code: 'ENOENT' });
	for (const name of ['b.txt', 'a.txt', 'c.txt']) files.set(desktop + '/' + name, new Uint8Array([1]));
	for (const [path, bytes] of options.files ?? []) files.set(path, bytes);
	const notify = path => {
		for (const [watched, callbacks] of watches) if (path === watched || path.startsWith(watched + '/')) for (const cb of [...callbacks]) cb();
	};
	const write = (path, bytes) => { files.set(path, bytes); notify(path); };
	const exclusive = (path, bytes) => {
		if (files.has(path) || directories.has(path)) throw Object.assign(Error('File exists'), { code: 'EEXIST' });
		write(path, bytes);
	};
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
		readDir: async path => {
			const prefix = path === '/' ? '/' : path + '/';
			return [...new Set([...files.keys(), ...directories])].filter(p => p.startsWith(prefix) && p !== path && !p.slice(prefix.length).includes('/')).map(p => p.slice(prefix.length));
		},
		stat: async path => {
			if (directories.has(path)) return { directory: true, size: 0, mtime: 0, mimeType: 'inode/directory' };
			if (!files.has(path)) throw missing(path);
			return { directory: false, size: files.get(path).length, mtime: 0, mimeType: path.endsWith('.desktop') ? 'application/x-desktop' : 'text/plain' };
		},
		mkdir: async path => { directories.add(path); },
		mkdirExclusive: async path => {
			if (directories.has(path) || files.has(path)) throw Object.assign(Error('File exists'), { code: 'EEXIST' });
			directories.add(path);
			notify(path);
		},
		writeFile: async (path, bytes) => write(path, bytes),
		writeFileAtomic: async (path, bytes) => write(path, bytes),
		createExclusive: async (path, bytes) => exclusive(path, bytes),
		copyNoReplace: async (from, to) => exclusive(to, files.get(from).slice()),
		watch: (path, callback) => {
			let callbacks = watches.get(path);
			if (!callbacks) watches.set(path, callbacks = new Set());
			callbacks.add(callback);
			return () => { callbacks.delete(callback); if (!callbacks.size) watches.delete(path); };
		},
		openUrl: async path => { calls.push(['openUrl', path]); return { url: 'blob:' + path, releaseId: path }; },
		releaseUrl: () => {},
	};
	const services = {
		env: { HOME: '/home/dev' },
		xfconf: { channel: () => channel },
		fs,
		display: { monitors: () => [monitor], activeMonitor: () => monitor.id, subscribe: () => () => {} },
		windows: { list: () => options.windows ?? [], activate: async id => calls.push(['activate-window', id]), getWorkspace: () => 0, listWorkspaces: () => [{ id: 0, name: 'Workspace 1' }], subscribe: () => () => {} },
		garcon: { load: async () => ({ children: [{ kind: 'item', entry: { id: 'terminal', name: 'Terminal' } }] }), listApplications: async () => options.applications ?? [], subscribe: () => () => {} },
		icons: { lookup: async name => ({ url: 'icon:' + name }), subscribe: () => () => {} },
		thumbnails: { lookup: async () => undefined, release: () => {} },
		bus: { call: async (...args) => { calls.push(args); return [false]; }, subscribe: () => () => {} },
		launcher: { launch: async entry => calls.push(['launch', entry.id]), spawn: async argv => calls.push(argv), openUri: async () => {} },
		session: { invoke: async action => calls.push(['session', action]), capabilities: async () => ({}) },
	};
	const context = { id: 'xfdesktop', services, send: (type, payload) => messages.push({ type, payload: structuredClone(payload) }) };
	return { messages, calls, settings, channel, context, monitor, desktop, directories, files, watches, listeners };
}

const last = (messages, type) => messages.findLast(message => message.type === type)?.payload;
// Connect the actual DOM-free view widget to the worker proxy. The former
// desktop-frames.icons array no longer owns any file icon state.
function connectIconView(session, program) {
	let offset = 0, remote;
	const toWorker = [];
	const backend = {
		measurer: fixedPitchMeasurer(), getDirection: () => 'ltr', getScaleFactor: () => 1, styleGet: () => ({}),
		queueDrawArea() {}, queueDrawRegion() {}, grabFocus() {}, hasFocus: () => true, grabAdd() {}, grabRemove() {},
		hasGrab: () => false, setCursor() {}, getMenuPopupDelay: () => 0, dragCheckThreshold: () => true, dragBegin() {},
		dragSourceSet() {}, dragDestSet() {}, dragDestUnset() {}, loadIcon: (_url, size) => ({ width: size, height: size }),
		propagateButtonPress: () => false, setToplevelFocus() {}, setLabelBgCss() {}, warning() {},
	};
	const pump = async () => {
		while (offset < session.messages.length || toWorker.length) {
			while (offset < session.messages.length) {
				const message = session.messages[offset++];
				if (message.type !== ICON_VIEW_MESSAGE) continue;
				const payload = message.payload;
				if (payload.kind === 'new') {
					remote = new XfdesktopIconViewRemote({ id: payload.id, monitorId: payload.monitorId, backend, send: m => toWorker.push(m) }, payload.properties);
					const { width, height } = session.monitor.workarea;
					remote.view.sizeAllocate({ x: 0, y: 0, width, height });
					remote.view.realize();
					remote.flushState();
				} else remote?.receive(payload);
			}
			while (toWorker.length) await program.receive({ type: ICON_VIEW_MESSAGE, payload: toWorker.shift() });
		}
	};
	return {
		pump,
		slots: () => Object.fromEntries((remote?.snapshot().items ?? []).filter(item => item.placed).map(item => [remote.view.getModel().row(item.key).label, [item.row, item.col]])),
		select: async label => {
			remote.view.unselectAll();
			if (label !== null) {
				const key = remote.snapshot().items.find(item => remote.view.getModel().row(item.key).label === label).key;
				remote.view.selectItem(key);
			}
			remote.flushState();
			await pump();
		},
		activate: async () => {
			await program.receive({ type: ICON_VIEW_MESSAGE, payload: { kind: 'signal', id: remote.id, name: 'icon-activated', args: [] } });
		},
		dropUri: async (row, col, uri) => {
			const { x, y } = remote.view.slotCoordsToWidgetCoords(row, col);
			const context = { dragId: 1, targets: ['text/uri-list'], actions: 2, suggestedAction: 2, selectedAction: 2, sourceIconViewId: null };
			for (const [serial, signal, selection] of [
				[1, 'drag-motion'], [2, 'drag-data-received', { target: 'text/uri-list', data: null }],
				[3, 'drag-drop'], [4, 'drag-data-received', { target: 'text/uri-list', data: uri + '\r\n' }],
			]) {
				await program.receive({ type: ICON_VIEW_MESSAGE, payload: { kind: 'drag', id: remote.id, serial, signal, context, x: x+2, y: y+2, time: 42, selection, info: 1000 } });
			}
		},
		move: async (label, row, col) => {
			const key = remote.snapshot().items.find(item => remote.view.getModel().row(item.key).label === label).key;
			await program.receive({ type: ICON_VIEW_MESSAGE, payload: { kind: 'signal', id: remote.id, name: 'icon-moved', args: [remote.id, key, row, col] } });
		},
		sortCount: () => session.messages.filter(m => m.type === ICON_VIEW_MESSAGE && m.payload.kind === 'call' && m.payload.call.method === 'sortIcons').length,
		dispose: () => remote?.dispose(),
	};
}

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

test('a right-click before the first menu cache pops the root menu once the cache exists', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		const app = program.getApplication();
		await app.whenIconViewManagerReady();
		await app.getFileIconManagerHandle()?.settled();
		const id = app.getDesktops()[0].id;
		const popups = () => session.messages.filter(message => message.type === 'desktop-menu-popup');
		const press = button => program.receive({ type: 'desktop-event', payload: { id, event: { type: 'button-press', button, state: 0, x: 300, y: 200, time: 7 } } });
		// the desktop paints before the worker has built its first menu cache
		program.backend.menuCache = undefined;
		const before = popups().length;
		await press(3);
		await flush();
		assert.equal(popups().length, before, 'no popup without a menu');
		await program.backend.refreshMenus();
		const menu = await waitFor(() => popups().length > before ? popups().at(-1).payload : null, 'deferred root menu');
		assert.equal(menu.items[0].label, 'Create Launcher...');
		assert.equal(menu.button, 3);
		assert.equal(popups().length, before + 1);

		// a later press replaces the waiting popup
		program.backend.menuCache = undefined;
		const second = popups().length;
		await press(3);
		await press(1);
		await program.backend.refreshMenus();
		await flush();
		assert.equal(popups().length, second);
	} finally {
		await program.dispose();
	}
});

test('--arrange asks with the Arrange Icons dialog, sorts on ACCEPT and remembers Do not ask', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	const link = connectIconView(session, program);
	try {
		await program.getApplication().whenIconViewManagerReady();
		await program.getApplication().getFileIconManagerHandle().settled();
		await link.pump();
		const before = link.slots();
		for (const label of ['a.txt', 'b.txt', 'c.txt']) assert.ok(before[label], label);
		const sorts = link.sortCount();

		let commandCompleted = false;
		const command = program.launch(['xfdesktop', '--arrange']).then(code => { commandCompleted = true; return code; });
		const request = await waitFor(() => last(session.messages, 'desktop-dialog'), 'dialog');
		assert.equal(request.kind, 'arrange-icons');
		assert.equal(request.icon, 'icon:dialog-question');
		assert.equal(commandCompleted, false, 'CLI waits for the dialog response');
		assert.deepEqual(link.slots(), before);

		await program.receive({ type: 'desktop-dialog-response', payload: { serial: request.serial, response: -6 } });
		assert.equal(await command, 0);
		await flush();
		await link.pump();
		assert.deepEqual(link.slots(), before);
		assert.equal(link.sortCount(), sorts);

		const secondCommand = program.launch(['xfdesktop', '--arrange']);
		const second = await waitFor(() => { const value = last(session.messages, 'desktop-dialog'); return value.serial !== request.serial && value; }, 'second dialog');
		await program.receive({ type: 'desktop-dialog-response', payload: { serial: second.serial, response: -3, doNotAskAgain: true } });
		assert.equal(await secondCommand, 0);
		await waitFor(() => link.sortCount() === sorts + 1, 'sort');
		await link.pump();
		const order = Object.entries(link.slots()).sort(([, a], [, b]) => a[1] - b[1] || a[0] - b[0]).map(([label]) => label);
		assert.deepEqual(order.slice(-3), ['a.txt', 'b.txt', 'c.txt']);
		assert.equal(session.settings.get('/desktop-icons/confirm-sorting'), false);

		const dialogs = session.messages.filter(message => message.type === 'desktop-dialog').length;
		await program.launch(['xfdesktop', '--menu']);
		const menu = await waitFor(() => last(session.messages, 'desktop-menu-popup'), 'root menu');
		const arrange = menu.items.find(item => item.label === 'Arrange Desktop Icons');
		assert.ok(arrange?.action);
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: menu.serial, action: arrange.action, time: 1 } });
		await waitFor(() => link.sortCount() === sorts + 2, 'menu sort');
		await link.pump();
		assert.equal(session.messages.filter(message => message.type === 'desktop-dialog').length, dialogs);
	} finally { await program.dispose(); link.dispose(); }
});

test('the differential sequence: menu folder, reload, icon size, then --arrange still shows icons and asks', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	const link = connectIconView(session, program);
	try {
		await program.getApplication().whenIconViewManagerReady();
		await program.getApplication().getFileIconManagerHandle().settled();
		await link.pump();
		const labels = () => Object.keys(link.slots()).sort();
		const before = labels();
		assert.ok(before.length >= 6, JSON.stringify(before));

		assert.equal(await program.launch(['xfdesktop', '--reload']), 0);
		await waitFor(async () => { await link.pump(); return labels().length === before.length || null; }, 'icons back after reload');
		await program.getApplication().getFileIconManagerHandle().settled();
		await link.pump();
		assert.deepEqual(labels(), before);

		await session.channel.setProperty('/desktop-icons/icon-size', 64);
		await flush();
		await link.pump();
		assert.deepEqual(labels(), before);

		const command = program.launch(['xfdesktop', '--arrange']);
		const request = await waitFor(() => last(session.messages, 'desktop-dialog'), 'arrange dialog after reload');
		assert.equal(request.kind, 'arrange-icons');
		await program.receive({ type: 'desktop-dialog-response', payload: { serial: request.serial, response: -3 } });
		assert.equal(await command, 0);
	} finally { await program.dispose(); link.dispose(); }
});

// The panel reserves its strut after xfdesktop starts: the workarea grows a
// top inset later, and the icon view holder must move the icon view below it
// (xfdesktop-icon-view-holder.c notify::workarea). The JS port left the grid
// under the panel once it started faster than the panel (2026-12-01).
test('a workarea change after startup moves the icon view holder', async () => {
	const session = fakeSession();
	const listeners = new Set();
	const displayChanged = () => { for (const callback of [...listeners]) callback([session.monitor]); };
	session.context.services.display.subscribe = callback => { listeners.add(callback); return () => listeners.delete(callback); };
	session.monitor.workarea = { x: 0, y: 0, width: 1000, height: 700 };
	const program = await createWorker(session.context);
	try {
		await program.getApplication().whenIconViewManagerReady();
		await program.getApplication().getFileIconManagerHandle().settled();
		const geometries = () => session.messages.filter(m => m.type === 'icon-view-holder-geometry').map(m => m.payload);
		assert.deepEqual(geometries().at(-1), { desktopId: 'viewport', x: 0, y: 0, width: 1000, height: 700 });
		session.monitor.workarea = { x: 0, y: 27, width: 1000, height: 673 };
		displayChanged();
		await flush();
		assert.deepEqual(geometries().at(-1), { desktopId: 'viewport', x: 0, y: 27, width: 1000, height: 673 });
	} finally { await program.dispose(); }
});

test('translated file icon positions survive worker shutdown', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	const link = connectIconView(session, program);
	try {
		await program.getApplication().whenIconViewManagerReady();
		await program.getApplication().getFileIconManagerHandle().settled();
		await link.pump();
		await link.move('a.txt', 1, 4);
		await link.pump();
	} finally { await program.dispose(); link.dispose(); }
	assert.deepEqual(session.messages.filter(m => m.type === 'desktop-error'), []);
	const path = '/home/dev/.config/xfce4/desktop/icons.screen0.yaml';
	assert.ok(session.files.has(path), 'position file exists');
	const configs = loadIconPositions(new TextDecoder().decode(session.files.get(path)));
	assert.deepEqual([...configs[0].monitors.values()][0].geometry, { x: 0, y: 0, width: 0, height: 0 });
	const position = configs.flatMap(config => [...config.iconPositions]).find(([key]) => key.endsWith('/a.txt'))?.[1];
	assert.ok(position, 'translated file icon position was saved');
	assert.deepEqual([position.row, position.col], [1, 4]);
});

test('translated Create Folder menu round trips the prompt response and creates exactly once', async () => {
	const session = fakeSession();
	const program = await createWorker(session.context);
	try {
		await program.getApplication().whenIconViewManagerReady();
		await program.getApplication().getFileIconManagerHandle().settled();
		await program.launch(['xfdesktop', '--menu']);
		const menu = await waitFor(() => last(session.messages, 'desktop-menu-popup'), 'root menu');
		const folder = menu.items.find(item => item.label === 'Create Folder...');
		assert.ok(folder?.action);
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: menu.serial, action: folder.action, time: 1 } });
		const prompt = await waitFor(() => last(session.messages, 'desktop-prompt-template'), 'create folder prompt');
		assert.equal(prompt.title, 'Create New Folder');
		assert.equal(prompt.prefill, 'New Folder');
		const destination = session.desktop + '/New Folder';
		assert.equal(session.directories.has(destination), false);
		await program.receive({ type: 'desktop-prompt-response', payload: { token: prompt.token, value: 'New Folder' } });
		await waitFor(() => session.directories.has(destination), 'folder creation');
		await program.receive({ type: 'desktop-prompt-response', payload: { token: prompt.token, value: 'Duplicate' } });
		await flush();
		assert.equal(session.directories.has(session.desktop + '/Duplicate'), false);
	} finally { await program.dispose(); }
});

// Former models.test.mjs worker integration scenario, now driving the
// translated view and per-popup callback IDs, not retired frame actions.
test('native desktop worker starts, updates files and routes translated actions', async () => {
	const desktop = '/home/dev/Desktop';
	const appPath = '/usr/share/applications/editor.desktop';
	const session = fakeSession({
		files: [
			[desktop + '/note.txt', new Uint8Array([1])],
			[desktop + '/launch.desktop', new TextEncoder().encode('[Desktop Entry]\nType=Application\nName=Launcher\nPath=/opt/test\nExec=editor\n')],
			['/home/dev/Templates/letter.txt', new Uint8Array([9, 8, 7])],
			[appPath, new TextEncoder().encode('[Desktop Entry]\nMimeType=text/plain;\n')],
		],
		applications: [{ id: 'editor.desktop', path: appPath, name: 'Editor', exec: 'editor %F', categories: [], keywords: [] }],
	});
	const { messages, calls, files } = session;
	const program = await createWorker(session.context);
	const link = connectIconView(session, program);
	const settled = () => program.getApplication().getFileIconManagerHandle().settled();
	const selectMenu = async (label, itemLabel, subLabel) => {
		await link.select(label);
		const before = last(messages, 'desktop-menu-popup')?.serial;
		await program.launch(['xfdesktop', '--menu']);
		const popup = await waitFor(() => {
			const value = last(messages, 'desktop-menu-popup');
			return value?.serial !== before && value;
		}, 'menu ' + itemLabel);
		const item = popup.items.find(item => item.label === itemLabel);
		const action = subLabel === undefined ? item?.action : item?.children?.find(item => item.label === subLabel)?.action;
		assert.ok(action, JSON.stringify(popup.items.map(item => item.label)));
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: popup.serial, action, time: 42 } });
	};
	const prompt = async (item, subitem, prefill, title, value) => {
		const previous = last(messages, 'desktop-prompt-template')?.token;
		await selectMenu(null, item, subitem);
		const request = await waitFor(() => {
			const p = last(messages, 'desktop-prompt-template');
			return p?.token !== previous && p;
		}, 'prompt ' + prefill);
		assert.equal(request.prefill, prefill);
		assert.equal(request.title, title);
		assert.ok(request.icon);
		await program.receive({ type: 'desktop-prompt-response', payload: { token: request.token, value } });
		await settled();
	};
	const waitIcon = async label => {
		for (let i = 0; i < 200; i++) {
			await link.pump();
			if (link.slots()[label]) return;
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		assert.fail('icon not visible: ' + label);
	};
	try {
		await program.getApplication().whenIconViewManagerReady();
		await settled();
		await link.pump();
		assert.ok(link.slots()['note.txt']);
		assert.ok(link.slots().Launcher);
		await waitFor(() => last(messages, 'desktop-backdrop'), 'backdrop');

		await prompt('Create Document', 'letter', 'letter.txt', 'Create Document from template "letter.txt"', 'letter.txt');
		assert.deepEqual(files.get(desktop + '/letter.txt'), new Uint8Array([9,8,7]));
		await prompt('Create Document', 'letter', 'letter 1.txt', 'Create Document from template "letter 1.txt"', null);
		await prompt('Create Folder...', undefined, 'New Folder', 'Create New Folder', 'New Folder');
		await prompt('Create Folder...', undefined, 'New Folder 1', 'Create New Folder', null);
		await prompt('Create Document', 'Empty File', 'New Empty File', 'Create Document from template "New Empty File"', 'created.txt');
		await prompt('Create Document', 'Empty File', 'New Empty File', 'Create Document from template "New Empty File"', ' spaced ');
		assert.ok(files.has(desktop + '/ spaced '));
		await waitIcon('created.txt');

		await link.select('note.txt');
		await link.activate();
		await waitFor(() => calls.some(call => call[3] === 'LaunchFiles'), 'LaunchFiles');
		await link.select('Launcher');
		await link.activate();
		const execute = await waitFor(() => calls.findLast(call => call[3] === 'Execute'), 'Execute');
		assert.deepEqual(execute[5], ['/opt/test', 'file:///home/dev/Desktop/launch.desktop', [], 'Broadway', '_TIME42']);
		await selectMenu('note.txt', 'Open With Other Application...');
		await waitFor(() => calls.findLast(call => call[3] === 'DisplayApplicationChooserDialog'), 'chooser');
		assert.deepEqual(calls.findLast(call => call[3] === 'DisplayApplicationChooserDialog')[5], ['file:///home/dev/Desktop/note.txt',true,false,'Broadway','_TIME42']);
		await selectMenu('note.txt', 'Set Default Application...');
		await waitFor(() => calls.findLast(call => call[3] === 'DisplayApplicationChooserDialog')?.[5]?.[2] === true, 'default chooser');
		assert.deepEqual(calls.findLast(call => call[3] === 'DisplayApplicationChooserDialog')[5], ['file:///home/dev/Desktop/note.txt',true,true,'Broadway','_TIME42']);

		await link.dropUri(1, 4, 'file:///tmp/a%20b.txt');
		const transfer = await waitFor(() => calls.findLast(call => call[3] === 'CopyTo'), 'CopyTo');
		assert.ok(JSON.stringify(transfer).includes('a%20b.txt'));
		assert.ok(!JSON.stringify(transfer).includes('%2520'));
		await link.move('note.txt', 1, 4);
		await link.pump();
		assert.deepEqual(link.slots()['note.txt'], [1,4]);
		await program.receive({ type: 'desktop-ready' });
		assert.ok(messages.filter(m => m.type === 'desktop-backdrop').length >= 2);
		assert.deepEqual(messages.filter(m => m.type === 'desktop-error'), []);
	} finally { await program.dispose(); link.dispose(); }
	assert.equal(session.watches.size, 0);
	assert.equal(session.listeners.size, 0);
	assert.ok(files.has('/home/dev/.config/xfce4/desktop/icons.screen0.yaml'));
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
		const settingsAction = again.items.find(item => item.label === 'Desktop Settings...').action;
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: again.serial, action: settingsAction, time: 1 } });
		await waitFor(() => session.calls.some(call => call[0] === '/usr/bin/xfdesktop-settings'), 'settings');
		const terminalAction = again.items.find(item => item.label === 'Applications').children[0].action;
		await program.receive({ type: 'desktop-menu-activate', payload: { serial: again.serial, action: terminalAction, time: 1 } });
		await waitFor(() => session.calls.some(call => call[0] === 'launch' && call[1] === 'terminal'), 'application launch');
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
		const models = () => session.messages.filter(m => m.type === ICON_VIEW_MESSAGE && m.payload.kind === 'set-model');
		const modelsBefore = models().length;
		await program.launch(['xfdesktop', '--reload']);
		await waitFor(() => draws() > loads || null, 'reload');
		// xfdesktop_file_icon_manager_reload detaches the model from each
		// icon view; model_ready attaches it again once enumeration is done.
		// The port lost every desktop icon here (browser differential,
		// 2026-11-30).
		await waitFor(() => models().slice(modelsBefore).some(m => m.payload.rows !== null) || null, 'model attached again after reload');
		const reattached = models().slice(modelsBefore);
		assert.equal(reattached[0].payload.rows, null);
		assert.ok(reattached.at(-1).payload.rows.length >= 3, JSON.stringify(reattached.map(m => m.payload.rows?.length ?? null)));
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

test('window icon style uses translated manager and releases the view on style change', async () => {
	const win = { id: 'w1', title: 'Minimized editor', workspace: 0, minimized: true, maximized: false, active: false, urgent: false, skipTaskbar: false, sticky: false, x: 10, y: 10, width: 100, height: 100 };
	const session = fakeSession({ settings: [['/desktop-icons/style', 1], ['/windowlist-menu/show', 'invalid'], ['/windowlist-menu/show-workspace-names', false]], windows: [win] });
	const program = await createWorker(session.context);
	const link = connectIconView(session, program);
	try {
		await link.pump();
		assert.ok(link.slots()['Minimized editor']);
		await link.select('Minimized editor');
		await link.activate();
		assert.ok(session.calls.some(call => call[0] === 'activate-window' && call[1] === 'w1'));
		await waitFor(() => last(session.messages, 'desktop-menus'), 'menus');
		await program.launch(['xfdesktop', '--windowlist']);
		const popup = await waitFor(() => last(session.messages, 'desktop-menu-popup'), 'window list');
		assert.deepEqual(popup.items.map(item => item.label), ['[Minimized editor]']);
		await session.channel.setProperty('/desktop-icons/style', 0);
		await link.pump();
		assert.ok(session.messages.some(m => m.type === ICON_VIEW_MESSAGE && m.payload.kind === 'destroy'));
	} finally {
		await program.dispose();
		link.dispose();
	}
	assert.equal(session.listeners.size, 0);
	assert.equal(session.watches.size, 0);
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
