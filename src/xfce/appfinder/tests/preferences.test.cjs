const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const { createWorker } = require(path.join(output, 'appfinder.worker.js'));
const prefs = require(path.join(output, 'appfinder-preferences.js'));
const { XfceAppfinderActions } = require(path.join(output, 'appfinder-actions.js'));
const { variantFor } = require(path.join(output, '../../vgtk/platform/xfconfChannel.js'));

const missing = () => Object.assign(new Error('not found'), { code: 'ENOENT' });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const unwrap = value => value === undefined ? undefined : value.signature === 'av' ? value.value.map(unwrap) : value.value;

// Stores real D-Bus variants and emits like XfconfChannel over XfconfCache:
// an unchanged set is silent, a reset emits one removal per property.
class VariantChannel {
	constructor(values = {}) {
		this.values = new Map(Object.entries(values));
		this.handlers = new Map();
		this.nextId = 0;
		this.writes = [];
	}
	async prefetch() {}
	getCached(path) { return unwrap(this.values.get(path)); }
	async hasProperty(path) { return this.values.has(path); }
	async getPropertyVariant(path) { return structuredClone(this.values.get(path)); }
	emit(path, value) {
		for (const [signal, handler] of [...this.handlers.values()])
			handler(this, path, signal === 'property-changed-variant' ? structuredClone(value) : unwrap(value));
	}
	async setProperty(path, value, signature, elementSignature) {
		const variant = variantFor(value, signature, elementSignature);
		this.writes.push([path, variant]);
		if (JSON.stringify(this.values.get(path)) === JSON.stringify(variant)) return;
		this.values.set(path, variant);
		this.emit(path, variant);
	}
	async resetProperty(path, recursive) {
		this.writes.push(['reset', path, recursive]);
		for (const key of [...this.values.keys()]) {
			if (key === path || (recursive && key.startsWith(path + '/'))) {
				this.values.delete(key);
				this.emit(key, undefined);
			}
		}
	}
	connect(signal, handler) { this.handlers.set(++this.nextId, [signal, handler]); return this.nextId; }
	disconnect(id) { this.handlers.delete(id); }
}

class FakeFS {
	constructor(files = {}, modes = {}) {
		this.files = new Map(Object.entries(files));
		this.modes = new Map(Object.entries(modes));
	}
	async readFile(file) {
		if (!this.files.has(file)) throw missing();
		return new TextEncoder().encode(this.files.get(file));
	}
	async stat(file) {
		if (!this.files.has(file)) throw missing();
		return { size: this.files.get(file).length, mtime: 10000, directory: false, mode: this.modes.get(file) ?? 0o644 };
	}
	async mkdir() {}
	async writeGFileContents(path, bytes) { return this.writeFileAtomic(path, bytes); }
	async writeFileAtomic(file, bytes) { this.files.set(file, new TextDecoder().decode(bytes)); }
	async unlink(file) { if (!this.files.delete(file)) throw missing(); }
	async rename(from, to) { this.files.set(to, this.files.get(from)); this.files.delete(from); }
	watchFile() { return () => {}; }
}

const home = '/home/user';

async function fixture(values = {}, files = {}, modes = {}, env = {}) {
	const fs = new FakeFS(files, modes);
	const channel = new VariantChannel(values);
	const sent = [];
	const spawns = [];
	const uris = [];
	const services = {
		fs, env: { HOME: home, PATH: '/usr/bin:/bin', ...env },
		xfconf: { channel: () => channel },
		garcon: { load: async () => ({ id: 'root', name: 'Applications', children: [] }), subscribe: () => () => {} },
		icons: { lookup: async (name, size) => ({ url: 'icon:' + name + '@' + size }), subscribe: () => () => {} },
		display: { activeMonitor: () => 'primary', monitors: () => [{ id: 'primary', scale: 1 }], subscribe: () => () => {} },
		launcher: {
			spawn: async argv => { spawns.push(argv); return 1; },
			launch: async () => {},
			openUri: async uri => { uris.push(uri); },
		},
	};
	const worker = await createWorker({ id: 'appfinder', services, send: (type, payload) => sent.push({ type, payload: structuredClone(payload) }) });
	const receive = async (type, payload = {}) => { await worker.receive({ type, payload }); await tick(); };
	const prefMessages = kind => sent.filter(message => message.type === 'preferences' && message.payload.kind === kind).map(message => message.payload);
	return { worker, fs, channel, sent, spawns, uris, receive, prefMessages, services };
}

const av = (signature, values) => ({ signature: 'av', value: values.map(value => ({ signature, value })) });

test('g_value_transform rules for bound widget properties', () => {
	const t = prefs.gvalueTransform;
	assert.equal(t({ signature: 'u', value: 3 }, 'i'), 3);
	assert.equal(t({ signature: 'i', value: -1 }, 'u'), 4294967295);
	assert.equal(t({ signature: 'n', value: 1 }, 'b'), true);
	assert.equal(t({ signature: 'i', value: 0 }, 'b'), false);
	assert.equal(t({ signature: 'd', value: 1.5 }, 'b'), undefined, 'double to boolean is not registered');
	assert.equal(t({ signature: 'd', value: -2.7 }, 'i'), -2);
	assert.equal(t({ signature: 'd', value: 1.5 }, 's'), '1.500000');
	assert.equal(t({ signature: 'b', value: true }, 's'), 'TRUE');
	assert.equal(t({ signature: 'b', value: true }, 'i'), 1);
	assert.equal(t({ signature: 'x', value: 4294967297n }, 'i'), 1);
	assert.equal(t({ signature: 'i', value: 7 }, 's'), '7');
	assert.equal(t({ signature: 's', value: '1' }, 'i'), undefined, 'nothing converts from a string');
	assert.equal(t({ signature: 's', value: 'x' }, 's'), 'x');
	assert.equal(t(av('i', [1]), 'i'), undefined);
	assert.equal(t({ signature: 'o', value: '/x' }, 's'), undefined, 'object paths are not xfconf values');
});

test('array IDs follow g_value_get_int on xfconf GValues', () => {
	assert.deepEqual(prefs.actionIds(av('i', [3, 1])), [3, 1]);
	assert.deepEqual(prefs.actionIds({ signature: 'av', value: [{ signature: 'n', value: 4 }, { signature: 'u', value: 5 }, { signature: 's', value: '6' }] }), [4, 0, 0]);
	assert.deepEqual(prefs.actionIds({ signature: 'as', value: ['1'] }), [], 'G_TYPE_STRV is not a GPtrArray');
	assert.deepEqual(prefs.actionIds(undefined), []);
});

test('help URI matches xfce_dialog_show_help on this build', () => {
	assert.equal(prefs.helpUri({}, 'xfce4-appfinder', 'preferences'),
		'https://docs.xfce.org/help.php?version=4.21&locale=C&component=xfce4-appfinder&page=preferences');
	assert.equal(prefs.helpLocale({ LANG: 'de_DE.UTF-8' }), 'de_DE');
	assert.equal(prefs.helpLocale({ LANG: 'de_DE.UTF-8', LC_MESSAGES: 'fr_FR.UTF-8' }), 'fr_FR');
	assert.equal(prefs.helpLocale({ LC_ALL: 'sv_SE', LC_MESSAGES: 'fr_FR' }), 'sv_SE');
	assert.equal(prefs.helpLocale({ LANG: 'POSIX' }), 'C');
	assert.equal(prefs.helpUri({}, undefined, undefined, 'x'), 'https://docs.xfce.org/help.php?version=4.21&locale=C&offset=x');
});

test('help.rc reads the current group and rewrites like XfceRc', async () => {
	const fs = new FakeFS({ '/etc/xdg/xfce4/help.rc': 'auto-online=YES\n' });
	const rc = new prefs.XfceHelpRc(fs, { HOME: home });
	assert.equal(await rc.autoOnline(), true, 'system file answers when the user file is missing');
	fs.files.set(home + '/.config/xfce4/help.rc', '# comment\nauto-online = off \n');
	assert.equal(await rc.autoOnline(), false);
	fs.files.set(home + '/.config/xfce4/help.rc', 'other=a\\ b\n[Group]\nauto-online=true\n');
	assert.equal(await rc.autoOnline(), true, 'the last parsed section is the current group');
	await rc.setAutoOnline(false);
	assert.equal(fs.files.get(home + '/.config/xfce4/help.rc'), 'other=a b\n\n[Group]\nauto-online=false\n\n');
	fs.files.delete(home + '/.config/xfce4/help.rc');
	await rc.setAutoOnline(false);
	assert.equal(fs.files.get(home + '/.config/xfce4/help.rc'), 'auto-online=false\n\n');
	assert.equal(prefs.rcSerialize(prefs.rcParse('k=  lead\nt=x \\\n')), 'k=lead\nt=x \\\\\n\n');
});

test('g_find_program_in_path wants an executable regular file', async () => {
	const fs = new FakeFS({ '/usr/bin/xfce-open': '', '/bin/xfce-open': '' }, { '/usr/bin/xfce-open': 0o644, '/bin/xfce-open': 0o755 });
	assert.equal(await prefs.findProgramInPath(fs, { PATH: '/usr/bin:/bin' }, 'xfce-open'), '/bin/xfce-open');
	assert.equal(await prefs.findProgramInPath(fs, { PATH: '/sbin' }, 'xfce-open'), undefined);
	assert.equal(await prefs.findProgramInPath(fs, {}, 'xfce-open'), '/bin/xfce-open', 'unset PATH is /bin:/usr/bin:.');
});

test('actions load accepts int16 type and IDs as G_TYPE_INT', async () => {
	const channel = new VariantChannel({
		'/actions': { signature: 'av', value: [{ signature: 'n', value: 9 }] },
		'/actions/action-9/type': { signature: 'n', value: 1 },
		'/actions/action-9/pattern': { signature: 's', value: '^x(.*)$' },
		'/actions/action-9/command': { signature: 's', value: 'run \\1' },
		'/migrated-exo-open': { signature: 'b', value: true },
		'/migrated-action-names': { signature: 'b', value: true },
	});
	const actions = new XfceAppfinderActions(channel, error => { throw error; });
	await actions.init();
	assert.equal(actions.actions.length, 1);
	assert.equal(actions.actions[0].uniqueId, 9);
	assert.equal(actions.actions[0].type, 1);
	channel.emit('/actions/action-9/ type', { signature: 'n', value: 0 });
	assert.equal(actions.actions[0].type, 0, 'sscanf %30s skips leading whitespace');
	actions.dispose();
});

test('preferences open sends the cache snapshot and forwards channel signals in order', async () => {
	const f = await fixture({ '/item-icon-size': { signature: 'u', value: 4 } });
	await f.receive('open', { expanded: false });
	await f.receive('preferences');
	const [open] = f.prefMessages('open');
	assert.deepEqual(open.properties['/item-icon-size'], { signature: 'u', value: 4 });
	assert.equal(prefs.actionIds(open.properties['/actions']).join(), '5,4,3,2,1', 'load_defaults prepends, so save writes the IDs reversed');
	assert.deepEqual(open.properties['/actions/action-2/save'], { signature: 'b', value: true });
	assert.deepEqual(open.properties['/actions/action-1/type'], { signature: 'i', value: 1 });
	await f.channel.setProperty('/actions/action-3/name', 'Wiki');
	await tick();
	const property = f.prefMessages('property').at(-1);
	assert.deepEqual([property.path, property.value, property.self], ['/actions/action-3/name', { signature: 's', value: 'Wiki' }, false]);
	await f.channel.setProperty('/unrelated', true);
	await tick();
	assert.equal(f.prefMessages('property').at(-1).path, '/actions/action-3/name', 'unbound paths are not forwarded');
	await f.receive('preferences');
	assert.deepEqual(f.prefMessages('open').at(-1).properties, {}, 'a second click presents the open dialog');
	f.worker.dispose();
});

test('custom action add, edit, remove issue the xfconf writes of the C', async () => {
	const f = await fixture();
	await f.receive('preferences');
	f.channel.writes.length = 0;
	await f.receive('action-add');
	const add = f.prefMessages('add').at(-1);
	assert.equal(add.id, 6);
	assert.deepEqual(f.channel.writes, [['reset', '/actions/action-6', true]], 'add writes nothing but the reset before the store save');
	await f.receive('action-save', { ids: [5, 4, 3, 2, 1, 6] });
	assert.deepEqual(f.channel.values.get('/actions'), av('i', [5, 4, 3, 2, 1, 6]));
	const saved = f.prefMessages('property').at(-1);
	assert.equal(saved.path, '/actions');
	assert.equal(saved.blocked, true, 'the dialog watch is blocked around its own save');
	await f.receive('action-edit', { id: 6, field: 'type', value: 1 });
	await f.receive('action-edit', { id: 6, field: 'pattern', value: '^z$' });
	await f.receive('action-edit', { id: 6, field: 'command', value: 'zz' });
	await f.receive('action-edit', { id: 6, field: 'save', value: true });
	await f.receive('action-edit', { id: 6, field: 'name', value: 'Zed' });
	assert.deepEqual(f.channel.values.get('/actions/action-6/type'), { signature: 'i', value: 1 });
	assert.deepEqual(f.channel.values.get('/actions/action-6/save'), { signature: 'b', value: true });
	assert.deepEqual(f.channel.values.get('/actions/action-6/name'), { signature: 's', value: 'Zed' });
	const edit = f.prefMessages('property').at(-1);
	assert.equal(edit.self, true, 'the writing binding does not see its own change');
	await f.receive('action-edit', { id: 6, field: 'type', value: 'x' });
	assert.deepEqual(f.channel.values.get('/actions/action-6/type'), { signature: 'i', value: 1 });
	await f.receive('open', { expanded: false });
	await f.receive('activate', { text: 'z', keepOpen: true });
	assert.deepEqual(f.spawns.at(-1), ['zz'], 'the actions object reloaded the new action on idle');
	f.channel.writes.length = 0;
	await f.receive('action-remove', { id: 6, ids: [5, 4, 3, 2, 1] });
	assert.deepEqual(f.channel.writes[0], ['reset', '/actions/action-6', true]);
	assert.deepEqual(f.channel.values.get('/actions'), av('i', [5, 4, 3, 2, 1]));
	assert.equal(f.channel.values.has('/actions/action-6/command'), false);
	f.worker.dispose();
});

test('an external /actions change carries the field values populate reads', async () => {
	const f = await fixture();
	await f.receive('preferences');
	await f.channel.setProperty('/actions/action-8/pattern', '@');
	await f.channel.setProperty('/actions', [8, 1], 'av', 'i');
	await tick();
	const change = f.prefMessages('property').at(-1);
	assert.equal(change.path, '/actions');
	assert.equal(change.blocked, false);
	assert.deepEqual(change.fields['/actions/action-8/pattern'], { signature: 's', value: '@' });
	assert.equal(change.fields['/actions/action-8/name'], null);
	f.worker.dispose();
});

test('settings writes use the binding GType and are tagged for the writing widget', async () => {
	const f = await fixture();
	await f.receive('preferences');
	await f.receive('setting', { path: '/item-icon-size', value: 5 });
	assert.deepEqual(f.channel.values.get('/item-icon-size'), { signature: 'u', value: 5 });
	await f.receive('setting', { path: '/icon-view', value: true });
	assert.deepEqual(f.channel.values.get('/icon-view'), { signature: 'b', value: true });
	assert.equal(f.prefMessages('property').at(-1).self, true);
	await f.channel.resetProperty('/icon-view', false);
	await tick();
	const removed = f.prefMessages('property').at(-1);
	assert.deepEqual([removed.path, removed.value, removed.self], ['/icon-view', null, false]);
	f.worker.dispose();
});

test('help asks first, then spawns xfce-open from PATH with the help URI', async () => {
	const uri = 'https://docs.xfce.org/help.php?version=4.21&locale=en_GB&component=xfce4-appfinder&page=preferences';
	const f = await fixture({}, { '/usr/bin/xfce-open': '' }, { '/usr/bin/xfce-open': 0o755 }, { LANG: 'en_GB.UTF-8' });
	await f.receive('preferences');
	await f.receive('preferences-help');
	assert.equal(f.prefMessages('help').at(-1).uri, uri);
	assert.equal(f.spawns.length, 0);
	await f.receive('preferences-help-auto', { active: true });
	assert.equal(f.fs.files.get(home + '/.config/xfce4/help.rc'), 'auto-online=true\n\n');
	await f.receive('preferences-help-open');
	assert.deepEqual(f.spawns.at(-1), ['/usr/bin/xfce-open', '--launch', 'WebBrowser', uri]);
	await f.receive('preferences-help');
	assert.equal(f.prefMessages('help').length, 1, 'auto-online skips the question');
	assert.equal(f.spawns.length, 2);
	await f.receive('preferences-help-auto', { active: false });
	assert.equal(f.fs.files.get(home + '/.config/xfce4/help.rc'), 'auto-online=false\n\n');
	f.fs.files.delete('/usr/bin/xfce-open');
	await f.receive('preferences-help-open');
	assert.deepEqual(f.uris, [uri], 'no xfce-open falls back to gtk_show_uri_on_window');
	f.worker.dispose();
});

test('a failed browser spawn sends the error for the libxfce4ui error dialog', async () => {
	const f = await fixture({}, { '/usr/bin/xfce-open': '' }, { '/usr/bin/xfce-open': 0o755 });
	f.services.launcher.spawn = async () => { throw new Error('Failed to execute child process'); };
	await f.receive('preferences');
	await f.receive('preferences-help');
	await f.receive('preferences-help-open');
	assert.equal(f.prefMessages('help-error').at(-1).message, 'Failed to execute child process');
	f.worker.dispose();
});

test('preference icons resolve at the requested size', async () => {
	const f = await fixture();
	await f.receive('preferences');
	await f.receive('preferences-icons', { icons: ['dialog-question@48', 'bad'] });
	assert.deepEqual(f.prefMessages('icons').at(-1).results, [{ id: 'dialog-question@48', url: 'icon:dialog-question@48' }]);
	f.worker.dispose();
});
