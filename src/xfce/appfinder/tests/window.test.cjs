const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const ui = require(path.join(output, 'appfinder-window-ui.js'));
const { keys, navigation } = ui;

// DOM keydown fields as Chrome reports them on a US layout.
const key = (key, keyCode, mods = {}) => ({ key, keyCode, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
const ctrl = (k, keyCode, mods = {}) => key(k, keyCode, { ctrlKey: true, ...mods });

test('keyval follows broadway.js keydown translation', () => {
	assert.equal(ui.keyval(key('Escape', 27)), keys.Escape);
	assert.equal(ui.keyval(key('ArrowDown', 40)), keys.Down);
	// numpad arrows share keyCode 40, so broadway sends GDK_KEY_Down, not KP_Down
	assert.equal(ui.keyval(key('ArrowDown', 40)), ui.keyval(ctrl('ArrowDown', 40)));
	assert.equal(ui.keyval(ctrl('l', 76)), keys.l);
	assert.equal(ui.keyval(ctrl('L', 76, { shiftKey: true })), keys.L);
	assert.equal(ui.keyval(ctrl('1', 49)), keys[1]);
	assert.equal(ui.keyval(ctrl('+', 187, { shiftKey: true })), keys.plus);
	assert.equal(ui.keyval(ctrl('=', 187)), 0x3d);
	assert.equal(ui.keyval(ctrl('-', 189)), keys.minus);
	assert.equal(ui.keyval(ctrl('-', 109)), keys.minus);
	// keyLocation is undefined in current browsers: no numpad remap
	assert.equal(ui.keyval(ctrl('+', 107)), 107);
	assert.equal(ui.keyval(ctrl('1', 97)), 97);
	assert.equal(ui.keyval(key('a', 65)), 0x61);
	assert.equal(ui.keyval(key('é', 0)), 0xe9);
	assert.equal(ui.keyval(key('€', 0)), 0x10020ac);
	assert.equal(ui.keyval(key('Meta', 91)), undefined);
	assert.equal(ui.keyval(key('Control', 17)), keys.Control_L);
});

test('xfce_appfinder_get_navigation_key', () => {
	assert.equal(ui.navigationKey(keys.Down, false), navigation.next);
	assert.equal(ui.navigationKey(keys.Up, true), navigation.previous);
	assert.equal(ui.navigationKey(keys.n, false), navigation.none);
	assert.equal(ui.navigationKey(keys.n, true), navigation.next);
	assert.equal(ui.navigationKey(keys.N, true), navigation.next);
	assert.equal(ui.navigationKey(keys.P, true), navigation.previous);
	assert.equal(ui.navigationKey(keys.Left, true), navigation.none);
});

test('xfce_appfinder_window_key_press_event', () => {
	assert.deepEqual(ui.windowKeyAction(keys.Escape, false, 2), { type: 'destroy' });
	assert.deepEqual(ui.windowKeyAction(keys.Escape, true, 2), { type: 'destroy' });
	assert.equal(ui.windowKeyAction(keys.l, false, 2), undefined);
	assert.deepEqual(ui.windowKeyAction(keys.l, true, 2), { type: 'focus-entry' });
	assert.equal(ui.windowKeyAction(keys.L, true, 2), undefined);
	assert.deepEqual(ui.windowKeyAction(keys[1], true, 2), { type: 'icon-view', value: true });
	assert.deepEqual(ui.windowKeyAction(keys[2], true, 2), { type: 'icon-view', value: false });
	assert.deepEqual(ui.windowKeyAction(keys.plus, true, 2), { type: 'icon-size', value: 3 });
	assert.deepEqual(ui.windowKeyAction(keys.KP_Add, true, 6), { type: 'icon-size', value: 6 });
	assert.deepEqual(ui.windowKeyAction(keys.minus, true, 0), { type: 'icon-size', value: 0 });
	assert.deepEqual(ui.windowKeyAction(keys.KP_Subtract, true, 4), { type: 'icon-size', value: 3 });
	assert.deepEqual(ui.windowKeyAction(keys[0], true, 5), { type: 'icon-size', value: 2 });
	assert.deepEqual(ui.windowKeyAction(keys.KP_0, true, 0), { type: 'icon-size', value: 2 });
	// GDK_KEY_equal is not handled
	assert.equal(ui.windowKeyAction(0x3d, true, 2), undefined);
});

test('xfce_appfinder_window_entry_key_press_event', () => {
	const act = (value, { ctrlKey = false, expanded = false, grabbed = false, tree = true, selected } = {}) =>
		ui.entryKeyAction(value, ctrlKey, expanded, grabbed, tree, selected);
	assert.deepEqual(act(keys.Tab, { grabbed: true }), { type: 'swallow' });
	assert.deepEqual(act(keys.Tab, { grabbed: false }), { type: 'pass' });
	assert.deepEqual(act(keys.Tab, { expanded: true, grabbed: true }), { type: 'pass' });
	assert.deepEqual(act(keys.Down), { type: 'expand' });
	assert.deepEqual(act(keys.n, { ctrlKey: true }), { type: 'expand' });
	assert.deepEqual(act(keys.Down, { grabbed: true }), { type: 'pass' });
	assert.deepEqual(act(keys.Up), { type: 'pass' });
	assert.deepEqual(act(keys.Up, { expanded: true }), { type: 'collapse' });
	assert.deepEqual(act(keys.p, { expanded: true, ctrlKey: true }), { type: 'collapse' });
	assert.deepEqual(act(keys.Down, { expanded: true, selected: 0 }), { type: 'focus-view', cursor: 1 });
	assert.deepEqual(act(keys.Down, { expanded: true }), { type: 'focus-view' });
	assert.deepEqual(act(keys.Down, { expanded: true, tree: false, selected: 0 }), { type: 'focus-view' });
	assert.deepEqual(act(0x61, { expanded: true }), { type: 'pass' });
});

test('xfce_appfinder_window_treeview_key_press_event', () => {
	const view = (value, selected, ctrlKey = false) => ui.treeviewKeyAction('view', value, ctrlKey, selected);
	for (const value of [keys.Control_L, keys.Control_R, keys.Shift_L, keys.Shift_R, keys.Alt_L, keys.Alt_R, keys.Right]) {
		assert.deepEqual(view(value, 0), { type: 'pass' });
	}
	assert.deepEqual(view(keys.Left, 3), { type: 'sidepane' });
	assert.deepEqual(view(keys.Down, 3), { type: 'cursor', row: 4 });
	assert.deepEqual(view(keys.n, 3, true), { type: 'cursor', row: 4 });
	assert.deepEqual(view(keys.Up, 3), { type: 'cursor', row: 2 });
	assert.deepEqual(view(keys.Up, 0), { type: 'entry-pass' });
	// no selection: the key goes to the entry
	assert.deepEqual(view(keys.Down, undefined), { type: 'redirect' });
	assert.deepEqual(view(0x61, 2), { type: 'redirect' });
	assert.deepEqual(view(keys.Return, 2), { type: 'redirect' });
	assert.deepEqual(view(keys.Home, 2), { type: 'redirect' });
	assert.deepEqual(ui.treeviewKeyAction('sidepane', keys.Right, false, 0), { type: 'view' });
	assert.deepEqual(ui.treeviewKeyAction('sidepane', keys.Left, false, 0), { type: 'pass' });
	assert.deepEqual(ui.treeviewKeyAction('sidepane', 0x61, false, 0), { type: 'pass' });
});

// The view passes these strings to vgtk GtkLabel use-underline, which
// parses them as gtk_label_new_with_mnemonic does.
test('mnemonic labels', () => {
	const { separateUlinePattern, GDK_KEY_VoidSymbol } = require(path.join(output, '../../vgtk/widgets/mnemonic.js'));
	const parse = label => { const { text, keyval } = separateUlinePattern(label); return { text, keyval }; };
	assert.deepEqual(parse('La_unch'), { text: 'Launch', keyval: 0x75 });
	assert.deepEqual(parse('_Hide'), { text: 'Hide', keyval: 0x68 });
	assert.deepEqual(parse('a__b'), { text: 'a_b', keyval: GDK_KEY_VoidSymbol });
	assert.deepEqual(parse('New_'), { text: 'New', keyval: GDK_KEY_VoidSymbol });
	assert.deepEqual(parse('_A _B'), { text: 'A B', keyval: 0x61 });
});

test('xfce_appfinder_window_popup_menu item tree', () => {
	const save = '/home/u/.local/share/applications/';
	assert.equal(ui.popupMenuEntries({ title: 'ls', uri: '', favorite: false, actions: [] }, save), undefined);
	const plain = ui.popupMenuEntries({ title: 'Mousepad', uri: 'file:///usr/share/applications/mousepad.desktop', favorite: false, actions: [] }, save);
	assert.deepEqual(plain.map(entry => entry.kind === 'separator' ? '-' : [entry.label, entry.icon, entry.sensitive, entry.command]), [
		['Mousepad', '', false, undefined], '-',
		['Add to Favorites', 'bookmark-new-symbolic', true, 'favorite'], '-',
		['La_unch', 'system-run-symbolic', true, 'launch'],
		['_Edit', 'document-properties-symbolic', true, 'edit'],
		['_Revert', 'document-revert-symbolic', false, 'revert'],
		['_Hide', '', true, 'hide'],
	]);
	const local = ui.popupMenuEntries({
		title: 'Firefox', uri: 'file:///home/u/.local/share/applications/firefox.desktop', favorite: true,
		actions: [{ id: 'new-window', name: 'New _Window' }, { id: 'private', name: 'Private' }],
	}, save);
	assert.deepEqual(local.slice(0, 6).map(entry => entry.kind === 'separator' ? '-' : [entry.label, entry.action, entry.mnemonic]), [
		['Firefox', undefined, false], '-', ['New _Window', 'new-window', true], ['Private', 'private', true], '-',
		['Remove From Favorites', undefined, false],
	]);
	assert.equal(local[5].icon, 'list-remove-symbolic');
	assert.equal(local.find(entry => entry.command === 'revert').sensitive, true);
});

test('popup_menu_edit command line and confirm texts', () => {
	assert.equal(ui.editCommandLine('file:///usr/share/applications/a.desktop'), "xfce-desktop-item-edit --xid=0x0 'file:///usr/share/applications/a.desktop'");
	assert.equal(ui.editCommandLine('file:///a', 0x2a00003), "xfce-desktop-item-edit --xid=0x2a00003 'file:///a'");
	assert.deepEqual(ui.revertConfirm('Firefox'), {
		icon: 'dialog-question', cancel: 'Cancel', confirm: 'Confirm', confirmIcon: 'document-revert-symbolic',
		primary: 'Are you sure you want to revert "Firefox"?',
		secondary: 'This will permanently remove the custom desktop file from your home directory.',
	});
	const hide = ui.hideConfirm('Firefox', '/home/u/.local/share/applications/');
	assert.equal(hide.primary, 'Are you sure you want to hide "Firefox"?');
	assert.equal(hide.secondary, 'To unhide the item you have to manually remove the desktop file from "/home/u/.local/share/applications/" or open the file in the same directory and remove the line "Hidden=true".');
	assert.equal(hide.confirm, '_Hide');
	assert.equal(hide.confirmIcon, undefined);
});

test('xfce_appfinder_window_set_item_width', () => {
	const widths = [0, 1, 2, 3, 4, 5, 6].map(size => ui.itemWidth(size, false));
	assert.deepEqual(widths.map(w => w.width), [60, 72, 80, 96, 96, 168, 160]);
	assert.deepEqual(widths.map(w => w.padding), [2, 2, 4, 4, 6, 6, 6]);
	assert.deepEqual(ui.itemWidth(5, true), { orientation: 'horizontal', padding: 6, width: 336, ellipsize: 'end' });
	assert.deepEqual(ui.itemWidth(0, false), { orientation: 'vertical', padding: 2, width: 60, ellipsize: 'none' });
});

// Worker side of the window view messages. FakeFS and FakeChannel follow worker.test.cjs.
const { createWorker } = require(path.join(output, 'appfinder.worker.js'));
const { variantFor } = require(path.join(output, '../../vgtk/platform/xfconfChannel.js'));
const missing = () => Object.assign(new Error('not found'), { code: 'ENOENT' });

class FakeFS {
	constructor(files = {}) { this.files = new Map(Object.entries(files)); this.watchers = new Map(); this.clock = 10000; }
	async readFile(file) {
		if (!this.files.has(file)) throw missing();
		return new TextEncoder().encode(this.files.get(file));
	}
	async stat(file) {
		if (!this.files.has(file)) throw missing();
		return { size: this.files.get(file).length, mtime: 10000, directory: false, executable: /\/bin\//.test(file) };
	}
	async mkdir() {}
	async rename(from, to) { this.files.set(to, this.files.get(from)); this.files.delete(from); }
	async writeGFileContents(path, bytes) { return this.writeFileAtomic(path, bytes); }
	async writeFileAtomic(file, bytes) { this.files.set(file, new TextDecoder().decode(bytes)); this.watchers.get(file)?.('changed'); }
	async unlink(file) {
		if (!this.files.delete(file)) throw missing();
		this.watchers.get(file)?.('deleted');
	}
	watchFile(file, callback) { this.watchers.set(file, callback); return () => this.watchers.delete(file); }
}

class FakeChannel {
	constructor(values) { this.values = new Map(Object.entries(values)); this.handlers = new Map(); this.signatures = new Map(); this.nextId = 0; }
	async prefetch() {}
	getCached(property) { return this.values.get(property); }
	async hasProperty(property) { return this.values.has(property); }
	async getProperty(property, fallback) { return this.values.get(property) ?? fallback; }
	async getPropertyVariant(property) {
		if (!this.values.has(property)) return undefined;
		const [signature, elementSignature] = this.signatures.get(property) ?? [];
		return variantFor(this.values.get(property), signature, elementSignature);
	}
	async setProperty(property, value, signature, elementSignature) {
		this.values.set(property, value);
		this.signatures.set(property, [signature, elementSignature]);
		for (const [signal, handler] of this.handlers.values())
			handler(this, property, signal === 'property-changed-variant' ? await this.getPropertyVariant(property) : value);
	}
	async resetProperty(property) { this.values.delete(property); }
	connect(signal, handler) { this.handlers.set(++this.nextId, [signal, handler]); return this.nextId; }
	disconnect(id) { this.handlers.delete(id); }
}

const home = '/home/user';
const system = { id: 'mousepad.desktop', path: '/usr/share/applications/mousepad.desktop', name: 'Mousepad', exec: 'mousepad %F', keywords: [], categories: [] };
const local = { id: 'firefox.desktop', path: home + '/.local/share/applications/firefox.desktop', name: 'Firefox', exec: 'firefox', keywords: [], categories: [] };

async function fixture({ spawnError } = {}) {
	const fs = new FakeFS({
		'/usr/bin/mousepad': '',
		[system.path]: '[Desktop Entry]\nName=Mousepad\nExec=mousepad %F\n[Desktop Action new]\nName=New\n',
		[local.path]: '[Desktop Entry]\nName=Firefox\nExec=firefox\n',
	});
	const channel = new FakeChannel({});
	const sent = [];
	const spawns = [];
	const services = {
		fs, env: { HOME: home, PATH: '/usr/bin:/bin' },
		xfconf: { channel: () => channel },
		garcon: {
			load: async () => ({ id: 'root', name: 'Applications', children: [
				{ kind: 'menu', id: 'accessories', name: 'Accessories', children: [{ kind: 'item', entry: system }, { kind: 'item', entry: local }] },
			] }),
			subscribe: () => () => {},
		},
		icons: { lookup: async name => ({ url: 'https://example.test/icons/' + name }), subscribe: () => () => {} },
		display: { activeMonitor: () => 'primary', monitors: () => [{ id: 'primary', scale: 1 }], subscribe: () => () => {} },
		launcher: {
			spawn: async argv => {
				spawns.push(argv);
				if (spawnError) throw new Error(spawnError);
				return 1;
			},
			launch: async () => {},
		},
	};
	const worker = await createWorker({ id: 'appfinder', services, send: (type, payload) => sent.push({ type, payload: structuredClone(payload) }) });
	const receive = (type, payload = {}) => worker.receive({ type, payload });
	const last = type => sent.filter(message => message.type === type).at(-1)?.payload;
	return { worker, fs, channel, receive, sent, last, spawns };
}

test('popup_menu_edit spawns the C command line and reports failures', async () => {
	const f = await fixture();
	await f.receive('open', { expanded: true });
	await f.receive('desktop-edit', { id: 'desktop:mousepad.desktop' });
	assert.deepEqual(f.spawns[0], ['xfce-desktop-item-edit', '--xid=0x0', 'file:///usr/share/applications/mousepad.desktop']);
	f.worker.dispose();
	const g = await fixture({ spawnError: 'Failed to execute child process \u201cxfce-desktop-item-edit\u201d (No such file or directory)' });
	await g.receive('open', { expanded: true });
	await g.receive('desktop-edit', { id: 'desktop:mousepad.desktop' });
	assert.deepEqual(g.last('desktop-error'), {
		primary: 'Failed to launch desktop item editor',
		secondary: 'Failed to execute child process \u201cxfce-desktop-item-edit\u201d (No such file or directory)',
		icon: 'https://example.test/icons/dialog-error', buttonIcon: 'https://example.test/icons/window-close-symbolic',
	});
	g.worker.dispose();
});

test('revert and hide ask for confirmation before touching files', async () => {
	const f = await fixture();
	await f.receive('open', { expanded: true });
	await f.receive('desktop-revert', { id: 'desktop:firefox.desktop' });
	assert.deepEqual(f.last('desktop-confirm'), {
		id: 'desktop:firefox.desktop', action: 'revert',
		icon: 'https://example.test/icons/dialog-question', buttonIcon: 'https://example.test/icons/document-revert-symbolic',
	});
	assert.ok(f.fs.files.has(local.path));
	await f.receive('desktop-revert', { id: 'desktop:firefox.desktop', confirmed: true });
	assert.equal(f.fs.files.has(local.path), false);
	await f.receive('desktop-revert', { id: 'desktop:firefox.desktop', confirmed: true });
	assert.deepEqual(f.last('desktop-error'), {
		primary: 'Failed to remove desktop file', secondary: local.path + ': No such file or directory',
		icon: 'https://example.test/icons/dialog-error', buttonIcon: 'https://example.test/icons/window-close-symbolic',
	});
	await f.receive('desktop-hide', { id: 'desktop:mousepad.desktop' });
	assert.equal(f.last('desktop-confirm').action, 'hide');
	assert.equal(f.last('desktop-confirm').buttonIcon, undefined);
	await f.receive('desktop-hide', { id: 'desktop:mousepad.desktop', confirmed: true });
	assert.match(f.fs.files.get(home + '/.local/share/applications/mousepad.desktop'), /^\[Desktop Entry\]\nHidden=true\n/);
	f.worker.dispose();
});

test('unmap saves last_window_height while collapsed', async () => {
	const f = await fixture();
	await f.receive('open', { expanded: true });
	await f.receive('set-expanded', { expanded: false, height: 515 });
	await f.receive('configure', { width: 600, height: 80 });
	assert.equal(f.channel.values.get('/last/window-width'), 600);
	assert.equal(f.channel.values.get('/last/window-height'), 515);
	await f.receive('set-expanded', { expanded: true });
	await f.receive('configure', { width: 610, height: 470 });
	assert.equal(f.channel.values.get('/last/window-height'), 470);
	f.worker.dispose();
});

test('category_changed keeps a visible selection and stores only on change', async () => {
	const f = await fixture();
	await f.channel.setProperty('/remember-category', true);
	await f.receive('open', { expanded: true });
	await f.receive('select', { id: 'desktop:mousepad.desktop' });
	await f.receive('category', { id: 'accessories' });
	assert.equal(f.last('state').selected, 'desktop:mousepad.desktop');
	assert.equal(f.channel.values.get('/last/category'), 'Accessories');
	f.channel.values.set('/last/category', 'other');
	await f.receive('category', { id: 'accessories' });
	assert.equal(f.channel.values.get('/last/category'), 'other');
	await f.receive('category', { id: 'favorites' });
	assert.equal(f.last('state').selected, undefined);
	f.worker.dispose();
});
