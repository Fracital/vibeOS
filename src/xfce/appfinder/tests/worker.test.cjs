const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const output = process.env.APPFINDER_TEST_OUTPUT;
if (!output) throw new Error('Set APPFINDER_TEST_OUTPUT to the compiled directory.');
const { createWorker, hideDesktopEntry } = require(path.join(output, 'appfinder.worker.js'));
const { port, parseLaunch } = require(path.join(output, 'port.js'));
const { parseEnvp, expandVariables, shellParseArgv } = require(path.join(output, 'appfinder-window.js'));

const missing = () => Object.assign(new Error('not found'), { code: 'ENOENT' });

class FakeFS {
	constructor(files = {}) {
		this.files = new Map(Object.entries(files));
		this.watchers = new Map();
		this.mtimes = new Map();
		this.clock = 10000;
	}
	async readFile(path) {
		if (!this.files.has(path)) throw missing();
		return new TextEncoder().encode(this.files.get(path));
	}
	async stat(path) {
		if (!this.files.has(path)) throw missing();
		// Programs under a bin directory are executable for the PATH lookups.
		return {size: this.files.get(path).length, mtime: this.mtimes.get(path) ?? 10000, directory: false, executable: /\/bin\//.test(path)};
	}
	async mkdir() {}
	async rename(from, to) {
		this.files.set(to, this.files.get(from));
		this.mtimes.set(to, this.mtimes.get(from) ?? 10000);
		this.files.delete(from);
	}
	async writeGFileContents(path, bytes) { return this.writeFileAtomic(path, bytes); }
	async writeFileAtomic(path, bytes) {
		this.files.set(path, new TextDecoder().decode(bytes));
		this.mtimes.set(path, this.clock += 1000);
		this.watchers.get(path)?.('changed');
	}
	async unlink(path) {
		if (!this.files.delete(path)) throw missing();
		this.watchers.get(path)?.('deleted');
	}
	watchFile(path, callback) {
		this.watchers.set(path, callback);
		return () => this.watchers.delete(path);
	}
}

const { variantFor } = require(path.join(output, '../../vgtk/platform/xfconfChannel.js'));

class FakeChannel {
	constructor(values) {
		this.values = new Map(Object.entries(values));
		this.handlers = new Map();
		this.signatures = new Map();
		this.nextId = 0;
	}
	async prefetch() {}
	getCached(path) { return this.values.get(path); }
	async hasProperty(path) { return this.values.has(path); }
	async getProperty(path, fallback) { return this.values.get(path) ?? fallback; }
	async getPropertyVariant(path) {
		if (!this.values.has(path)) return undefined;
		const [signature, elementSignature] = this.signatures.get(path) ?? [];
		return variantFor(this.values.get(path), signature, elementSignature);
	}
	async setProperty(path, value, signature, elementSignature) {
		this.values.set(path, value);
		this.signatures.set(path, [signature, elementSignature]);
		for (const [signal, handler] of this.handlers.values())
			handler(this, path, signal === 'property-changed-variant' ? await this.getPropertyVariant(path) : value);
	}
	async resetProperty(path, recursive) {
		for (const key of [...this.values.keys()]) {
			if (key === path || (recursive && key.startsWith(path + '/'))) this.values.delete(key);
		}
	}
	connect(signal, handler) { this.handlers.set(++this.nextId, [signal, handler]); return this.nextId; }
	disconnect(id) { this.handlers.delete(id); }
}

const home = '/home/user';
const cache = home + '/.cache/xfce4/appfinder/';
const config = home + '/.config/xfce4/appfinder/';
const app = { id: 'mousepad.desktop', path: '/usr/share/applications/mousepad.desktop',
	name: 'Mousepad', genericName: 'Text Editor', exec: 'mousepad %F', keywords: ['edit'], categories: [] };

async function fixture() {
	const fs = new FakeFS({ [cache + 'history']: 'echo test\n', [config + 'bookmarks']: 'mousepad.desktop\n', '/usr/bin/mousepad': '' });
	const channel = new FakeChannel({ '/hide-category-pane': false, '/remember-category': true, '/last/category': 'Favorites' });
	const sent = [];
	const spawns = [];
	const launches = [];
	const lookups = [];
	const displayListeners = new Set();
	let scale = 1;
	const setScale = value => { scale = value; for (const callback of displayListeners) callback(); };
	const services = {
		fs, env: { HOME: home, PATH: '/usr/bin:/bin' },
		xfconf: { channel: () => channel },
		garcon: {
			load: async () => ({ id: 'root', name: 'Applications', children: [
				{ kind: 'menu', id: 'accessories', name: 'Accessories', children: [{ kind: 'item', entry: app }] },
			] }),
			subscribe: () => () => {},
		},
		icons: { lookup: async (name, size, scale) => { lookups.push({ name, size, scale }); return { url: 'https://example.test/icons/' + name }; }, subscribe: () => () => {} },
		display: { activeMonitor: () => 'primary', monitors: () => [{ id: 'primary', scale }], subscribe(callback) { displayListeners.add(callback); return () => displayListeners.delete(callback); } },
		launcher: {
			spawn: async (argv, options) => { spawns.push({ argv, options }); return 123; },
			launch: async (entry, options) => { launches.push({ entry, options }); },
		},
	};
	const worker = await createWorker({ id: 'appfinder', services, send: (type, payload) => sent.push({ type, payload: structuredClone(payload) }) });
	const receive = (type, payload = {}) => worker.receive({ type, payload });
	const last = type => sent.filter(message => message.type === type).at(-1)?.payload;
	return { worker, fs, channel, receive, sent, last, spawns, launches, services, lookups, setScale, displayListeners };
}

test('worker opens remembered expanded category, launches desktop entry, saves frecency and closes', async () => {
	const f = await fixture();
	assert.equal(f.sent[0].type, 'ready');
	assert.equal(f.channel.values.has('/actions'), false, 'actions are loaded lazily like upstream');
	assert.equal(f.fs.files.get(config + 'favorites'), 'mousepad.desktop\n');
	assert.equal(f.fs.files.has(config + 'bookmarks'), false);
	await f.receive('open', { expanded: true });
	assert.equal(f.last('state').category, 'favorites');
	assert.equal(f.last('state').rows[0].id, 'desktop:mousepad.desktop');
	await f.receive('search', { text: 'text editor' });
	assert.equal(f.last('state').selected, 'desktop:mousepad.desktop');
	await f.receive('activate');
	// xfce_appfinder_model_execute: %F expands to nothing, no cwd.
	assert.deepEqual(f.spawns[0], { argv: ['mousepad'], options: undefined });
	assert.match(f.fs.files.get(cache + 'frecency'), /mousepad\.desktop:1:\d+\n/);
	assert.equal(f.sent.at(-1).type, 'close');
	f.worker.dispose();
	assert.equal(f.fs.watchers.size, 0);
});

test('collapsed mode executes argv with no shell eval and honors custom action history flags', async () => {
	const f = await fixture();
	await f.receive('open', { expanded: false });
	assert.equal(f.last('state').expanded, false);
	await f.receive('search', { text: 'echo' });
	assert.equal(f.last('state').rows[0].command, 'echo test');
	await f.receive('activate', { text: 'echo "a b" ; echo ignored', keepOpen: true });
	assert.deepEqual(f.spawns[0].argv, ['echo', 'a b', ';', 'echo', 'ignored']);
	assert.match(f.fs.files.get(cache + 'history'), /echo "a b" ; echo ignored\n/);
	await f.receive('activate', { text: 'https://example.com', keepOpen: true });
	assert.deepEqual(f.spawns[1].argv, ['xfce-open', 'https://example.com']);
	assert.doesNotMatch(f.fs.files.get(cache + 'history'), /https:/);
	await f.receive('clear-history');
	assert.equal(f.fs.files.has(cache + 'history'), false);
	await f.receive('set-expanded', { expanded: true });
	assert.equal(f.last('state').expanded, true);
	await f.receive('open', { expanded: false, toggle: true });
	assert.equal(f.sent.at(-1).type, 'close');
	f.worker.dispose();
});

test('command parser follows quoting and literal variable expansion', async () => {
	const fs = new FakeFS({ '/etc/passwd': 'other:x:1:1:Other:/home/other:/bin/sh\n' });
	assert.equal(await expandVariables('echo "$HOME" ~other/path ~/path $UNDEFINED', { HOME: home }, fs),
		'echo "/home/user" /home/other/path /home/user/path ');
	assert.deepEqual(shellParseArgv('echo "" \'a b\' c\\ d "#not comment" #comment'), ['echo', '', 'a b', 'c d', '#not comment']);
	assert.deepEqual(parseEnvp('A=b echo hello', { PATH: '/bin' }), { command: 'echo hello', env: { PATH: '/bin', A: 'b' } });
	assert.throws(() => shellParseArgv('echo "unclosed'));
});


test('preferences custom actions retain xfconf IDs and update execution', async () => {
	const f = await fixture();
	await f.receive('open', { expanded: false });
	await f.receive('preferences');
	const tick = () => new Promise(resolve => setTimeout(resolve, 0));
	await tick();
	const prefs = kind => f.sent.filter(message => message.type === 'preferences' && message.payload.kind === kind).map(message => message.payload);
	assert.deepEqual(prefs('open')[0].properties['/actions'].value.map(item => item.value), [5, 4, 3, 2, 1]);
	await f.receive('action-add');
	await tick();
	const id = prefs('add').at(-1).id;
	assert.equal(id, 6);
	await f.receive('action-save', { ids: [5, 4, 3, 2, 1, id] });
	await f.receive('action-edit', { id, field: 'pattern', value: '!custom' });
	await f.receive('action-edit', { id, field: 'command', value: 'echo %s' });
	await f.receive('action-edit', { id, field: 'name', value: 'Custom' });
	assert.equal(f.channel.values.get('/actions/action-' + id + '/name'), 'Custom');
	// xfce_appfinder_actions_changed reloads /actions on an idle.
	await tick();
	await f.receive('activate', { text: '!custom hello', keepOpen: true });
	assert.deepEqual(f.spawns[0].argv, ['echo', 'hello']);
	await f.receive('action-remove', { id, ids: [5, 4, 3, 2, 1] });
	assert.deepEqual(f.channel.values.get('/actions'), [5, 4, 3, 2, 1]);
	assert.equal(f.channel.values.has('/actions/action-' + id + '/command'), false);
	f.worker.dispose();
});


test('xfrun4 and collapsed arguments choose the same appfinder mode', () => {
	assert.equal(parseLaunch(['xfrun4']).expanded, false);
	assert.equal(parseLaunch(['/usr/bin/xfrun4']).expanded, false);
	assert.equal(parseLaunch(['xfce4-appfinder', '--collapsed']).expanded, false);
	assert.equal(parseLaunch(['xfce4-appfinder', '-c']).expanded, false);
	assert.equal(parseLaunch(['xfce4-appfinder']).expanded, true);
	assert.equal(parseLaunch(['xfce4-appfinder', '-t']).toggle, true);
	assert.equal(parseLaunch(['xfce4-appfinder', '--quit']).quit, true);
	assert.equal(parseLaunch(['xfce4-appfinder', '--daemon']).daemon, true);
	assert.deepEqual(port.replaces, ['xfce4-appfinder', 'xfrun4']);
	assert.equal(port.startup, 'on-demand');
});

test('descriptor registers service and mounts collapsed xfrun4 before sending state', async () => {
	const f = await fixture();
	f.worker.dispose();
	const events = [];
	let handlers;
	f.services.bus = {
		exportObject(path, name, methods, spec) {
			assert.equal(path, '/org/xfce/Appfinder');
			assert.equal(name, 'org.xfce.Appfinder');
			assert.equal(spec.methods.OpenWindow.inSignature, 'bs');
			handlers = methods;
			return () => events.push('unexport');
		},
		async requestName(name) { events.push('own:' + name); },
		async releaseName(name) { events.push('release:' + name); },
	};
	const host = {
		async openView(options) { events.push({ open: options }); },
		async closeView() { events.push('close'); },
	};
	const handle = await port.start(host, {
		id:'appfinder', instanceId:'appfinder', portId:'appfinder', search:'?native-appfinder=1',
		argv:['xfrun4'], services:f.services, send(type,payload) { events.push({type,payload}); },
	});
	const index = events.findIndex(event => event.open);
	assert.equal(events[index].open.height, 80);
	assert.equal(events[index].open.position, 'center');
	assert.ok(events.indexOf('own:org.xfce.Appfinder') < index);
	assert.ok(events.findIndex(event => event.type === 'state') > index);
	assert.equal(events.find(event => event.type === 'state').payload.expanded, false);
	await handlers.ToggleWindow([false,'']);
	assert.equal(events.at(-1), 'close');
	await handlers.OpenWindow([true,'']);
	assert.equal(events.filter(event => event.open).at(-1).open.height, 422);
	assert.equal(events.filter(event => event.open).at(-1).open.position, 'none');
	await handle.beforeClose({width:600,height:430,maximized:false,fullscreen:false});
	assert.equal(f.channel.values.get('/last/window-height'), 430);
	await f.channel.setProperty('/always-center', false);
	await handle.launch(['xfrun4']);
	assert.equal(events.filter(event => event.open).at(-1).open.width, 600);
	assert.equal(events.filter(event => event.open).at(-1).open.height, 80);
	assert.equal(events.filter(event => event.open).at(-1).open.position, 'none');
	await handle.dispose();
	assert.ok(events.includes('unexport'));
	assert.equal(events.at(-1), 'release:org.xfce.Appfinder');
});

test('preferences are their own keyed toplevel that outlives the main window while the service runs', async () => {
	const f = await fixture();
	f.worker.dispose();
	const events = [];
	f.services.bus = { exportObject: () => () => {}, async requestName() {}, async releaseName() {} };
	const host = {
		async openView(options) { events.push(['open', options.title]); },
		async closeView() { events.push(['close']); },
		async openKeyedView(key, options) { events.push(['open-keyed', key, options.title]); return 'w2'; },
		async closeKeyedView(key) { events.push(['close-keyed', key]); },
	};
	// preferencesSend runs on the worker's own preferences queue
	const settle = () => new Promise(resolve => setTimeout(resolve, 20));
	const handle = await port.start(host, {
		id:'appfinder', instanceId:'appfinder', portId:'appfinder', search:'',
		argv:['xfce4-appfinder'], services:f.services,
		send(type,payload) { events.push(['main', type, payload]); },
		sendView(key,type,payload) { events.push(['view', key, type, payload]); },
	});
	await handle.receive({ type: 'preferences' }); await settle();
	assert.deepEqual(events.filter(e => e[0] === 'open-keyed'), [['open-keyed', 'preferences', 'Application Finder']]);
	const opened = events.find(e => e[0] === 'view' && e[2] === 'preferences');
	assert.equal(opened[3].kind, 'open');
	assert.ok(Object.keys(opened[3].properties).length > 0);
	assert.ok(!events.some(e => e[0] === 'main' && e[1] === 'preferences'), 'nothing for the dialog reaches the main view');
	assert.deepEqual(events.filter(e => e[0] === 'main' && e[1] === 'keep-open').map(e => e[2].value), [true]);
	// main window closes with the service kept running: the dialog stays
	await handle.beforeClose({ width: 600, height: 430, maximized: false, fullscreen: false });
	assert.equal(handle.closePolicy, 'keep-running');
	assert.ok(!events.some(e => e[0] === 'close-keyed'));
	// a setting from the dialog still reaches xfconf
	await handle.receiveView('preferences', { type: 'setting', payload: { path: '/always-center', value: true } });
	assert.equal(f.channel.values.get('/always-center'), true);
	// the next window presents the same dialog (no new snapshot)
	await handle.launch(['xfce4-appfinder']);
	await handle.receive({ type: 'preferences' }); await settle();
	const opens = events.filter(e => e[0] === 'view' && e[2] === 'preferences' && e[3].kind === 'open');
	assert.equal(opens.length, 2);
	assert.deepEqual(opens[1][3].properties, {});
	// the dialog's Close ends its view and releases keep_open
	await handle.receiveView('preferences', { type: 'preferences-close' });
	assert.deepEqual(events.filter(e => e[0] === 'close-keyed'), [['close-keyed', 'preferences']]);
	assert.deepEqual(events.filter(e => e[0] === 'main' && e[1] === 'keep-open').map(e => e[2].value), [true, true, false]);
	// a WM close of a reopened dialog tells the worker too
	await handle.receive({ type: 'preferences' }); await settle();
	await handle.keyedViewClosed('preferences');
	await handle.receive({ type: 'preferences' }); await settle();
	const third = events.filter(e => e[0] === 'view' && e[2] === 'preferences' && e[3].kind === 'open').at(-1);
	assert.ok(Object.keys(third[3].properties).length > 0, 'a fresh dialog gets a fresh snapshot');
	// /enable-service off: the last window quits and takes the dialog with it
	await f.channel.setProperty('/enable-service', false);
	await new Promise(resolve => setTimeout(resolve, 0));
	await handle.beforeClose({ width: 600, height: 430, maximized: false, fullscreen: false });
	assert.equal(handle.closePolicy, 'dispose');
	assert.equal(events.filter(e => e[0] === 'close-keyed').length, 2);
	await handle.dispose();
});

test('hide updates only the Desktop Entry group', () => {
	assert.equal(hideDesktopEntry('[Desktop Entry]\nName=App\nHidden=false\n[Desktop Action Foo]\nName=Foo\nHidden=false\n'),
		'[Desktop Entry]\nName=App\nHidden=true\n[Desktop Action Foo]\nName=Foo\nHidden=false\n');
	assert.equal(hideDesktopEntry('[Desktop Entry]\nName=App\n'), '[Desktop Entry]\nHidden=true\nName=App\n');
});

test('first-run files may be absent; inaccessible mapped files are nonfatal like upstream', async () => {
	const f = await fixture();
	f.worker.dispose();
	f.fs.files.clear();
	f.fs.readFile = async path => { throw Error("ENOENT: no such file or directory, open '" + path + "'"); };
	const worker = await createWorker({ id: 'appfinder', services: f.services, send: (type, payload) => f.sent.push({type,payload}) });
	await worker.receive({type:'open', payload:{expanded:true}});
	assert.equal(f.last('state').expanded, true);
	worker.dispose();
	f.fs.files.set(cache + 'history', 'echo test\n');
	f.fs.readFile = async path => { throw Error("EACCES: permission denied, open '" + path + "'"); };
	const inaccessible = await createWorker({id:'appfinder',services:f.services,send:()=>{}});
	inaccessible.dispose();
});

test('initial expanded model keeps launch insensitive and preview uses upstream icon size', async () => {
	const f = await fixture();
	await f.receive('open', { expanded: true });
	assert.equal(f.last('state').selected, undefined);
	assert.equal(f.last('state').canLaunch, false);
	assert.equal(f.last('state').imageIcon, 'edit-find-symbolic');
	assert.equal(f.last('state').imageSize, 32);
	await f.receive('search', { text: 'text editor' });
	assert.equal(f.last('state').selected, 'desktop:mousepad.desktop');
	assert.equal(f.last('state').imageSize, 48);
	assert.equal(f.last('state').imageIcon, 'applications-other');
	f.worker.dispose();
});

test('desktop execution records failed attempts but not popup actions or frecency write errors', async () => {
	const f = await fixture();
	try {
		await f.receive('open', { expanded: true });
		await f.receive('select', { id: 'desktop:mousepad.desktop' });
		f.services.launcher.spawn = async () => { throw new Error('spawn: no program mousepad'); };
		await f.receive('activate');
		assert.deepEqual(f.last('entry-icon'), { error: true, tooltip: 'Failed to execute child process \u201cmousepad\u201d (No such file or directory)' });
		assert.match(f.fs.files.get(cache + 'frecency'), /mousepad\.desktop:1:\d+\n/);
		const count = f.sent.filter(message => message.type === 'error').length;
		await f.receive('activate', { action: 'NewWindow', keepOpen: true });
		assert.equal(f.sent.filter(message => message.type === 'error').length, count);
		assert.match(f.fs.files.get(cache + 'frecency'), /mousepad\.desktop:1:\d+\n/);
		f.services.launcher.spawn = async () => 123;
		f.fs.writeFileAtomic = async () => { throw new Error('write failed'); };
		await f.receive('activate');
		assert.equal(f.sent.at(-1).type, 'close');
		assert.equal(f.sent.filter(message => message.type === 'error').length, count);
	} finally { f.worker.dispose(); }
});

test('history/favorites monitor mtime gating and bookmark migration conflict follow C model', async () => {
	const { ModelFiles, XfceAppfinderModel } = require(path.join(output, 'appfinder-model.js'));
	const fs = new FakeFS({
		[cache + 'history']: 'one\n',
		[config + 'bookmarks']: 'legacy.desktop\n',
		[config + 'favorites']: 'mousepad.desktop\n',
	});
	const model = new XfceAppfinderModel();
	const errors = [], warnings = [];
	const files = new ModelFiles(model, fs, {HOME:home}, () => {}, error => errors.push(error), error => warnings.push(error));
	try {
		await files.collectThread();
		assert.equal(warnings.length, 1);
		assert.equal(fs.files.get(config + 'bookmarks'), 'legacy.desktop\n');
		assert.equal(model.favoritesHash.has('mousepad.desktop'), true);
		// Simulate CREATED events at the same and newer whole-second stamps.
		fs.files.set(cache + 'history', 'two\n');
		fs.mtimes.set(cache + 'history', 10999);
		fs.watchers.get(cache + 'history')('created');
		await files.saveCommand('');
		assert.deepEqual(model.items.map(i => i.command), ['one']);
		fs.mtimes.set(cache + 'history', 11000);
		fs.watchers.get(cache + 'history')('changed');
		fs.watchers.get(cache + 'history')('changes-done-hint');
		await files.saveCommand('');
		assert.deepEqual(model.items.map(i => i.command), ['one']);
		fs.watchers.get(cache + 'history')('created');
		await files.saveCommand('');
		assert.deepEqual(model.items.map(i => i.command), ['one', 'two']);
		await fs.unlink(cache + 'history');
		await files.saveCommand('');
		assert.equal(model.items.length, 0);
		await fs.unlink(config + 'favorites');
		await files.saveCommand('');
		assert.equal(model.favoritesHash.has('mousepad.desktop'), true);
		assert.equal(errors.length, 0);
	} finally { files.dispose(); }
	assert.equal(fs.watchers.size, 0);
});

test('nullable stat skips missing XDG locations and migrates system bookmarks', async () => {
	const { ModelFiles, XfceAppfinderModel } = require(path.join(output, 'appfinder-model.js'));
	const system = '/etc/xdg/xfce4/appfinder/';
	const fs = new FakeFS({[system + 'bookmarks']: 'system.desktop\n'});
	const stat = fs.stat.bind(fs);
	fs.stat = async path => fs.files.has(path) ? stat(path) : null;
	const reads = [], read = fs.readFile.bind(fs);
	fs.readFile = async path => { reads.push(path); return read(path); };
	const model = new XfceAppfinderModel();
	const errors = [], warnings = [];
	const files = new ModelFiles(model, fs, {HOME:home}, () => {}, error => errors.push(error), error => warnings.push(error));
	try {
		await files.collectThread();
		assert.deepEqual(reads, [system + 'favorites']);
		assert.equal(fs.files.has(system + 'bookmarks'), false);
		assert.equal(model.favoritesHash.has('system.desktop'), true);
		assert.deepEqual([...fs.watchers.keys()], [system + 'favorites']);
		assert.deepEqual(errors, []);
		assert.deepEqual(warnings, []);
	} finally { files.dispose(); }
});

test('nullable mtime follows upstream MAX(mtime, 1), including stat races', async () => {
	const { ModelFiles, XfceAppfinderModel } = require(path.join(output, 'appfinder-model.js'));
	const file = cache + 'history';
	const fs = new FakeFS({[file]: 'one\n'});
	const stat = fs.stat.bind(fs);
	let calls = 0;
	// File vanishes between resource lookup and monitor's metadata query.
	fs.stat = async path => path === file && ++calls === 2 ? null : fs.files.has(path) ? stat(path) : null;
	const model = new XfceAppfinderModel();
	const errors = [], warnings = [];
	const files = new ModelFiles(model, fs, {HOME:home}, () => {}, error => errors.push(error), error => warnings.push(error));
	try {
		await files.collectThread();
		assert.equal(files.monitors.history.mtime, 1);
		assert.equal(await files.fileGetMtime('/missing'), 1);
		fs.stat = async path => fs.files.has(path) ? {...await stat(path), mtime: null} : null;
		assert.equal(await files.fileGetMtime(file), 1);
		fs.stat = async path => fs.files.has(path) ? stat(path) : null;
		fs.mtimes.set(file, 0);
		assert.equal(await files.fileGetMtime(file), 1);
		fs.mtimes.set(file, 2999);
		assert.equal(await files.fileGetMtime(file), 2);
		fs.files.set(file, 'two\n');
		fs.watchers.get(file)('created');
		await files.saveCommand('');
		assert.deepEqual(model.items.map(i => i.command), ['one', 'two']);
		assert.equal(files.monitors.history.mtime, 2);
		await fs.unlink(file);
		await files.saveCommand('');
		assert.equal(model.items.length, 0);
		assert.equal(files.monitors.history.mtime, 0);
		assert.deepEqual(errors, []);
		assert.deepEqual(warnings, []);
	} finally { files.dispose(); }
});

test('GOption argument parsing matches upstream option groups and error boundaries', () => {
	const parse = (...args) => parseLaunch(['xfce4-appfinder', ...args]);
	assert.equal(parse('-ct').expanded, false);
	assert.equal(parse('-ct').toggle, true);
	assert.equal(parse('--collapsed=yes').expanded, false);
	assert.equal(parse('--collapsed=').expanded, false);
	assert.equal(parse('-cVq').version, true);
	assert.equal(parse('-cVq').quit, true);
	assert.equal(parse('--', '-c').expanded, true);
	assert.deepEqual(parse('--', '-c').remaining, ['--', '-c']);
	assert.equal(parse('foo', '-c').expanded, false);
	assert.deepEqual(parse('foo', '-c').remaining, ['foo']);
	assert.throws(() => parse('-cZ'), {message: 'Unknown option -cZ'});
	assert.throws(() => parse('--coll'), {message: 'Unknown option --coll'});
	assert.throws(() => parse('--display'), {message: 'Missing argument for --display'});
	assert.equal(parse('--display', '-c').gtk.display, '-c');
	assert.equal(parse('--display', '-c').expanded, true);
	assert.deepEqual(parse('--gtk-module=a', '--gtk-module', 'b').gtk.modules, ['a', 'b']);
	assert.equal(parse('--g-fatal-warnings=0').gtk.fatalWarnings, true);
	assert.equal(parse('--version=1').version, true);
	assert.equal(parse('--disable-server', '-r').disableServer, true);
	assert.equal(parse('--disable-server', '-r').replace, true);
	assert.equal(parse('-hZ').help, 'application');
	assert.throws(() => parse('-Zh'), /Unknown option -Zh/);
	assert.equal(parse('--help-all').help, 'all');
	assert.equal(parse('--help-gtk').help, 'gtk');
	assert.throws(() => parse('--help=foo'), /Unknown option --help=foo/);
	assert.equal(parse('--help', '--bad').help, 'application');
	assert.throws(() => parse('--bad', '--help'), /Unknown option --bad/);
});

test('early CLI output reproduces pinned appfinder GOption help and version', () => {
	const { renderAppfinderCli } = require(path.join(output, 'appfinder-cli.js'));
	const help = renderAppfinderCli(['xfrun4', '--help']);
	assert.equal(help.code, 0);
	assert.match(help.stdout, /^Usage:\n  xfrun4 \[OPTION\u2026\]\n\nHelp Options:/);
	assert.match(help.stdout, /--display=DISPLAY        X display to use\n\n$/);
	assert.equal(renderAppfinderCli(['xfrun4', '--version']).stdout,
		'xfce4-appfinder 4.21.1 (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfce4-appfinder/-/issues>.\n');
	assert.deepEqual(renderAppfinderCli(['xfce4-appfinder', '--bad-option']), {
		code: 1, stdout: '', stderr: 'xfce4-appfinder: Unknown option --bad-option.\nType "xfce4-appfinder --help" for usage.\n',
	});
	assert.equal(renderAppfinderCli(['xfce4-appfinder', '--quit']), undefined);
	assert.equal(renderAppfinderCli(['xfce4-appfinder', '--collapsed']), undefined);
	assert.equal(parseLaunch(['xfce4-appfinder', '--gtk-debug=all']).gtk.gtkDebug, 'all');
});

test('GLib shell tokenization preserves quoted newlines and exact C locale errors', () => {
	assert.deepEqual(shellParseArgv('a\\\n#comment'), ['a']);
	assert.deepEqual(shellParseArgv('a\t#comment'), ['a', '#comment']);
	assert.deepEqual(shellParseArgv('a\\ #comment'), ['a ']);
	assert.deepEqual(shellParseArgv('echo "a\\\nb"'), ['echo', 'a\nb']);
	assert.deepEqual(shellParseArgv('echo ""'), ['echo', '']);
	assert.throws(() => shellParseArgv('# comment'), {message: 'Text was empty (or contained only whitespace)'});
	assert.throws(() => shellParseArgv('echo "'), {message: 'Text ended before matching quote was found for ". (The text was \u201cecho "\u201d)'});
	assert.throws(() => shellParseArgv('echo \\'), {message: 'Text ended just after a \u201c\\\u201d character. (The text was \u201cecho \\\u201d)'});
});

test('live display scale and process theme changes invalidate icon surfaces without reopening', async () => {
	const f = await fixture();
	try {
		await f.receive('open', { expanded: true });
		const initial = f.last('state').generation;
		assert.ok(f.lookups.some(icon => icon.scale === 1));
		f.lookups.length = 0;
		f.setScale(2);
		assert.ok(f.last('state').generation > initial);
		assert.ok(f.lookups.length && f.lookups.every(icon => icon.scale === 2));
		const scaled = f.last('state').generation;
		f.setScale(2);
		assert.equal(f.last('state').generation, scaled);
		f.lookups.length = 0;
		await f.receive('icon-theme-changed');
		assert.ok(f.last('state').generation > scaled);
		assert.ok(f.lookups.length && f.lookups.every(icon => icon.scale === 2));
	} finally { f.worker.dispose(); }
	assert.equal(f.displayListeners.size, 0);
});

test('save_command reports the upstream cache directory error and retains the inserted row', async () => {
	const { ModelFiles, XfceAppfinderModel } = require(path.join(output, 'appfinder-model.js'));
	const fs = new FakeFS();
	const model = new XfceAppfinderModel();
	const errors = [];
	const files = new ModelFiles(model, fs, { HOME: home }, () => {}, error => errors.push(error));
	try {
		await files.collectThread();
		fs.mkdir = async () => { throw Error('EACCES'); };
		await assert.rejects(files.saveCommand('one'), { message: 'Unable to create history cache file' });
		assert.deepEqual(model.items.map(item => item.command), ['one']);
		assert.equal(fs.files.has(cache + 'history'), false);
		assert.equal(fs.watchers.has(cache + 'history'), false);
		assert.equal(errors.length, 1);
		fs.mkdir = async () => {};
		await files.saveCommand('two');
		assert.equal(fs.files.get(cache + 'history'), 'one\ntwo\n');
		assert.equal(fs.watchers.has(cache + 'history'), true);
	} finally { files.dispose(); }
});

test('collapsed window refuses real WM fullscreen and maximize events, but expanded does not', async () => {
	const f = await fixture();
	f.worker.dispose();
	const events = [];
	const listeners = new Set();
	const state = { id: 'appfinder-window', maximized: false, fullscreen: false };
	f.services.windows = {
		list: () => [{ ...state }],
		subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
		async unfullscreen(id) { assert.equal(id, state.id); events.push('unfullscreen'); state.fullscreen = false; },
		async unmaximize(id) { assert.equal(id, state.id); events.push('unmaximize'); state.maximized = false; },
	};
	f.services.bus = { exportObject() { return () => {}; }, async requestName() {}, async releaseName() {} };
	const handle = await port.start({ async openView() { return state.id; }, async closeView() {} }, {
		id: 'appfinder', instanceId: 'appfinder', portId: 'appfinder', search: '?native-appfinder=1',
		argv: ['xfrun4'], services: f.services, send(type, payload) { events.push({type,payload}); },
	});
	const emit = () => { for (const callback of listeners) callback({type:'changed', window:{...state}}); };
	const settle = () => new Promise(resolve => setImmediate(resolve));
	try {
		events.length = 0;
		state.fullscreen = true;
		emit(); emit();
		await settle();
		assert.deepEqual(events, ['unfullscreen']);
		state.fullscreen = state.maximized = true;
		emit();
		await settle();
		assert.deepEqual(events.slice(1).map(event => typeof event === 'string' ? event : event.type), ['unfullscreen','unmaximize','resize']);
		assert.equal(events.at(-1).payload.height, 80);
		await handle.receive({type:'set-expanded',payload:{expanded:true}});
		events.length = 0;
		state.fullscreen = true;
		emit();
		await settle();
		assert.deepEqual(events, []);
		await handle.receive({type:'set-expanded',payload:{expanded:false}});
		await settle();
		assert.ok(events.includes('unfullscreen'));
	} finally { await handle.dispose(); }
	assert.equal(listeners.size, 0);
});

test('history and favorites consume the event kind rather than a later existence check', async () => {
	const { ModelFiles, XfceAppfinderModel } = require(path.join(output, 'appfinder-model.js'));
	const fs = new FakeFS({ [cache+'history']: 'old\n', [config+'favorites']: 'old.desktop\n' });
	const model = new XfceAppfinderModel();
	const errors = [];
	const files = new ModelFiles(model, fs, {HOME:home}, () => {}, error => errors.push(error));
	try {
		await files.collectThread();
		fs.files.set(cache+'history', 'new\n');
		fs.mtimes.set(cache+'history', 12000);
		const history = fs.watchers.get(cache+'history');
		history('deleted'); history('created');
		await files.saveCommand('');
		assert.deepEqual(model.items.map(i=>i.command), ['new']);
		fs.files.set(config+'favorites','new.desktop\n');
		fs.mtimes.set(config+'favorites',12000);
		const favorites=fs.watchers.get(config+'favorites');
		favorites('changed'); favorites('changes-done-hint');
		await files.saveCommand('');
		assert.equal(model.favoritesHash.has('old.desktop'),true);
		favorites('deleted');
		await files.saveCommand('');
		assert.equal(model.favoritesHash.has('old.desktop'),true);
		favorites('created');
		await files.saveCommand('');
		assert.equal(model.favoritesHash.has('new.desktop'),true);
		assert.deepEqual(errors,[]);
	} finally { files.dispose(); }
});
