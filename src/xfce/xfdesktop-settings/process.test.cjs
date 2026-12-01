// The process level of settings/main.c: options, version text, window
// options, xfconf bindings' value transforms, dialogs and their order.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const path = require('node:path');
const built = path.resolve(__dirname, '../../../.parity/xfdesktop-settings-tests');
const {XfconfClient, variantFor} = require(built + '/vgtk/platform/xfconfChannel.js');
const base = built + '/xfce/xfdesktop-settings/';
const cli = require(base + 'cli.js');
const main = require(base + 'main.js');
const {SettingsBindings} = require(base + 'bindings.js');
const {XfdesktopSettingsWorker} = require(base + 'worker.js');
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

function channelFixture(initial = {}, failing = false) {
	const data = new Map(Object.entries(initial).map(([p, v]) => [p, v && v.signature ? v : variantFor(v)]));
	const writes = [];
	let callback = () => {};
	const transport = {
		async get(channel, p) { if (failing) throw Error('Could not connect: No such file or directory'); return structuredClone(data.get(p)); },
		async getAll() { if (failing) throw Error('Could not connect: No such file or directory'); return Object.fromEntries(data); },
		async set(channel, p, v) { writes.push([p, v]); data.set(p, v); callback(channel, p, v); },
		async reset(channel, p) { data.delete(p); callback(channel, p, undefined); },
		subscribe(fn) { callback = fn; return () => {}; },
	};
	const channel = new XfconfClient(transport).channel('xfce4-desktop');
	const emit = (p, value) => { const v = value === undefined ? undefined : value.signature ? value : variantFor(value); if (v) data.set(p, v); else data.delete(p); callback('xfce4-desktop', p, v); };
	return {channel, writes, emit, data};
}

test('options: version, debug, GTK options and parse errors with main.c exit codes', () => {
	const plan = argv => cli.xfdesktop_settings_plan(['xfdesktop-settings', ...argv], {});
	assert.deepEqual(plan(['-V']).values, {version: true, 'enable-debug': false});
	assert.deepEqual(plan(['-eV']).values, {version: true, 'enable-debug': true});
	// gtk_init_with_args drops the GTK options and leaves the rest; --name
	// becomes the prgname and the program class is the capitalized name.
	assert.deepEqual(plan(['--enable-debug', '--name', 'foo', '--g-fatal-warnings', 'extra']), {kind: 'gui', stderr: '', values: {version: false, 'enable-debug': true}, rest: ['extra'], prgname: 'foo', gtk: {programClass: 'Xfdesktop-settings', fatalWarnings: true, gdkDebug: [], gtkDebug: [], modules: [], name: 'foo'}});
	assert.deepEqual(plan(['--bogus']), {kind: 'exit', code: 1, stdout: '', stderr: "xfdesktop-settings: Unknown option --bogus.\nType 'xfdesktop-settings --help' for usage.\n"});
	assert.deepEqual(plan(['-x']), {kind: 'exit', code: 1, stdout: '', stderr: "xfdesktop-settings: Unknown option -x.\nType 'xfdesktop-settings --help' for usage.\n"});
	// --help and friends print the GOption usage text and exit 0.
	for (const help of ['--help', '-h', '-?', '--help-all', '--help-gtk']) {
		const result = plan([help]);
		assert.equal(result.kind, 'exit');
		assert.equal(result.code, 0);
		assert.match(result.stdout, /^Usage:\n {2}xfdesktop-settings \[OPTION/);
	}
	assert.equal(main.xfdesktop_settings_version_text(),
		'xfdesktop-settings 4.21.1 (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfdesktop/-/issues>.\n');
});

test('window identity and gtk_window_set_default_size with -1 axes', () => {
	assert.deepEqual(main.xfdesktop_settings_window_options({width: -1, height: -1}), {title: 'Desktop', iconName: 'org.xfce.xfdesktop', position: 'center-on-parent', resizable: true});
	assert.deepEqual(main.xfdesktop_settings_window_options({width: 700, height: -1}), {title: 'Desktop', iconName: 'org.xfce.xfdesktop', position: 'center-on-parent', resizable: true, width: 700});
	assert.deepEqual(main.xfdesktop_settings_window_options({width: 700, height: 500}).height, 500);
});

test('xfconf bindings transform stored values like g_value_transform and reset to GParamSpec defaults', async () => {
	const {channel, emit} = channelFixture({'/b': 7, '/d': variantFor(1.5, 'd'), '/combo': variantFor(true, 'b'), '/spin': variantFor(true, 'b'), '/rgba': [0.1, 0.2, 0.3, 0.4]});
	const view = new Map(), warnings = [];
	const bindings = new SettingsBindings(channel, (w, p, v) => view.set(w + ':' + p, v), m => warnings.push(m));
	await bindings.boolean('check', '/b', false);
	assert.equal(view.get('check:active'), true);
	await bindings.boolean('check2', '/d', true);
	assert.equal(view.get('check2:active'), true);
	assert.deepEqual(warnings, ['Unable to transform the value of property "active" from type "gdouble" to "gboolean".']);
	await bindings.bind({widget: 'combo', property: 'active', path: '/combo', signature: 'i', fallback: 2});
	assert.equal(view.get('combo:active'), 1);
	await bindings.bind({widget: 'spin', property: 'value', path: '/spin', signature: 'd', fallback: 12});
	assert.equal(view.get('spin:value'), 12);
	assert.equal(warnings.length, 2);
	await bindings.bind({widget: 'color', property: 'rgba', path: '/rgba', signature: 'av', fallback: [1, 1, 1, 1]});
	assert.deepEqual(view.get('color:rgba'), [0.1, 0.2, 0.3, 0.4]);
	emit('/b', undefined);
	emit('/combo', undefined);
	emit('/spin', undefined);
	emit('/rgba', undefined);
	emit('/rgba', variantFor([0.5, 0.5]));
	assert.deepEqual([view.get('check:active'), view.get('combo:active'), view.get('spin:value'), view.get('color:rgba')], [false, -1, 0, [0.1, 0.2, 0.3, 0.4]]);
	emit('/d', variantFor(2.5, 'd'));
	assert.equal(view.get('check2:active'), true);
	assert.equal(warnings.length, 3);
	bindings.dispose();
});

function services(channel, extra = {}) {
	const spawned = [];
	return {
		spawned,
		xfconf: {channel: () => channel},
		icons: {async lookup(name, size) { return {url: 'icon:' + name + '@' + size}; }},
		launcher: {async spawn(argv) { spawned.push(argv); return 7; }},
		fs: {async readDir() { return []; }, async stat() { throw Error('ENOENT'); }, async readFile() { throw Error('ENOENT'); }, async writeFile() {}, async mkdir() {}, watch() { return () => {}; }},
		env: {HOME: '/home/user'},
		thumbnails: {async lookup() { return undefined; }},
		display: {monitors: () => [{id: 'viewport', x: 0, y: 0, width: 1280, height: 800, scale: 1, primary: true}], activeMonitor: () => 'viewport', subscribe: () => () => {}},
		windows: {getWorkspace: () => 0, list: () => [], listWorkspaces: () => [{id: 0, name: 'Workspace 1'}], subscribe: () => () => {}},
		...extra,
	};
}
function process(svc) {
	const sent = [], out = [], err = [];
	return {sent, out, err, proc: {services: svc, pid: 42, prgname: 'xfdesktop-settings', debug: false, stdout: t => out.push(t), stderr: t => err.push(t), send: (type, payload) => sent.push({type, payload: structuredClone(payload)})}};
}

test('xfconf unavailable: the Desktop Settings error dialog with a Quit button', async () => {
	const {channel} = channelFixture({}, true);
	const {proc, sent} = process(services(channel));
	const worker = new XfdesktopSettingsWorker(proc);
	const error = await worker.xfconf_init();
	assert.equal(error, 'Could not connect: No such file or directory');
	const done = worker.xfconf_unavailable_dialog(error);
	await tick();
	assert.deepEqual(sent.at(-1), {type: 'xfce-dialog', payload: {id: 1, toplevel: true, icons: {'dialog-error@48': 'icon:dialog-error@48', 'application-exit@16': 'icon:application-exit@16'},
		spec: {title: 'Desktop Settings', icon: 'dialog-error', primary: 'Unable to contact settings server', secondary: error,
			buttons: [{type: 'mixed', label: 'Quit', response: -3, icon: 'application-exit'}], modal: true}}});
	worker.receive({type: 'xfce-dialog-response', payload: {id: 1, response: -3}});
	assert.equal(await done, -3);
});

test('placement direction: the confirm dialog runs, xfdesktop --arrange is spawned, then gravity is written', async () => {
	const {channel, writes, emit} = channelFixture({'/desktop-icons/gravity': 1});
	const svc = services(channel);
	const {proc, sent} = process(svc);
	const worker = new XfdesktopSettingsWorker(proc);
	await worker.xfconf_init();
	await worker.keyboard_shortcuts_init();
	await worker.init();
	await tick(10);
	writes.length = 0;
	worker.receive({type: 'setting', payload: {widget: 'combo_orientation', property: 'active', value: 3}});
	await tick(10);
	const dialog = sent.filter(m => m.type === 'xfce-dialog').at(-1).payload;
	assert.deepEqual([dialog.toplevel, dialog.spec.title, dialog.spec.icon, dialog.spec.primary, dialog.spec.secondary, dialog.spec.buttons.map(b => [b.label, b.response, b.icon])],
		[false, undefined, 'dialog-question', 'Would you like to arrange all existing\nicons according to the selected orientation?', undefined, [['Cancel', -9, undefined], ['Arrange icons', -8, 'view-sort-ascending']]]);
	assert.deepEqual(writes, []);
	worker.receive({type: 'xfce-dialog-response', payload: {id: dialog.id, response: -8}});
	await tick(10);
	assert.deepEqual(svc.spawned, [['xfdesktop', '--arrange']]);
	assert.deepEqual(writes, [['/desktop-icons/gravity', {signature: 'i', value: 3}]]);
	// An xfconf change that moves the combo pops the dialog too, and
	// writes nothing back.
	const count = sent.filter(m => m.type === 'xfce-dialog').length;
	emit('/desktop-icons/gravity', 5);
	await tick(10);
	const external = sent.filter(m => m.type === 'xfce-dialog');
	assert.equal(external.length, count + 1);
	worker.receive({type: 'xfce-dialog-response', payload: {id: external.at(-1).payload.id, response: -9}});
	await tick(10);
	assert.deepEqual(writes.length, 1);
	assert.deepEqual(svc.spawned.length, 1);
	await worker.shutdown();
});

test('closing saves the last configure size unless the window is maximized', async () => {
	for (const maximized of [false, true]) {
		const {channel, writes} = channelFixture();
		const svc = services(channel, {windows: {getWorkspace: () => 0, list: () => [{id: 'w', pid: 42, title: 'Desktop', maximized, x: 0, y: 0, width: 700, height: 600, workspace: 0, sticky: false}], listWorkspaces: () => [{id: 0, name: 'Workspace 1'}], subscribe: () => () => {}}});
		const {proc} = process(svc);
		const worker = new XfdesktopSettingsWorker(proc);
		await worker.xfconf_init();
		let quit = 0;
		worker.onQuit = () => quit++;
		worker.receive({type: 'configure', payload: {width: 653.4, height: 563}});
		await worker.xfdesktop_settings_response_handler(-4);
		assert.equal(quit, 1);
		assert.deepEqual(writes, maximized ? [] : [['/last/window-width', {signature: 'i', value: 653}], ['/last/window-height', {signature: 'i', value: 563}]]);
	}
});

test('-e prints XF_DEBUG lines to stdout', async () => {
	const {channel} = channelFixture();
	const {proc, out} = process(services(channel));
	proc.debug = true;
	const worker = new XfdesktopSettingsWorker(proc);
	await worker.xfconf_init();
	await worker.keyboard_shortcuts_init();
	assert.deepEqual(out, ['DBG[../src/xfdesktop-37729c47/common/xfdesktop-common.c:421] xfdesktop_debug_set(): debugging enabled\n']);
});

// XS-HELP-01..05: the Help response runs xfce_dialog_show_help_with_version
// (dialog, "xfdesktop", "start", NULL, "4.21") through the shared libxfce4ui
// flow: help.rc on the guest fs, the Read the manual question with the
// "Always go directly" check, and xfce-open --launch WebBrowser '<uri>'.
test('help: reads help.rc, asks with the check, writes it, and launches xfce-open', async () => {
	const uri = 'https://docs.xfce.org/help.php?version=4.21&locale=en_US&component=xfdesktop&page=start';
	const files = new Map();
	const spawned = [];
	const fs = {
		async stat(p) {
			if (p === '/usr/bin/xfce-open') return {directory: false, executable: true};
			if (!files.has(p)) throw Error('ENOENT: ' + p);
			return {directory: false, executable: false};
		},
		async readFile(p) { if (!files.has(p)) throw Error('ENOENT'); return new TextEncoder().encode(files.get(p)); },
		async writeFileAtomic(p, bytes) { files.set(p, new TextDecoder().decode(bytes)); },
		async mkdir() {}, async readDir() { return []; }, async writeFile() {}, watch() { return () => {}; },
	};
	const launcher = {async spawn(argv) { spawned.push(argv); return 7; }, async openUri() { throw Error('xfce-open should be used'); }};
	const env = {HOME: '/home/user', PATH: '/usr/bin', LANG: 'en_US.UTF-8'};
	const {proc, sent} = process(services(channelFixture().channel, {fs, launcher, env}));
	const worker = new XfdesktopSettingsWorker(proc);
	await worker.xfconf_init();
	const rcPath = '/home/user/.config/xfce4/help.rc';

	// auto-online=true: xfce_dialog_show_help_uri launches xfce-open, no question.
	files.set(rcPath, 'auto-online=true\n');
	await worker.xfdesktop_settings_response_handler(-11);
	while (spawned.length === 0) await tick();
	assert.deepEqual(spawned, [['/usr/bin/xfce-open', '--launch', 'WebBrowser', uri]]);
	assert.equal(sent.filter(m => m.type === 'xfce-dialog').length, 0);

	// Unset: the shared question is asked; toggling the check writes help.rc
	// and Read Online (GTK_RESPONSE_YES = -8) launches the browser.
	files.delete(rcPath);
	spawned.length = 0;
	sent.length = 0;
	void worker.xfdesktop_settings_response_handler(-11);
	while (sent.filter(m => m.type === 'xfce-dialog').length === 0) await tick();
	const req = sent.find(m => m.type === 'xfce-dialog').payload;
	assert.equal(req.spec.title, 'Read the manual');
	assert.equal(req.spec.primary, 'Do you want to read the manual online?');
	assert.equal(req.spec.check.label, '_Always go directly to the online documentation');
	assert.deepEqual(req.spec.buttons.map(b => [b.label, b.response]), [['_Cancel', -9], ['_Read Online', -8]]);
	assert.equal(req.icons['dialog-question@48'], 'icon:dialog-question@48');
	worker.receive({type: 'xfce-dialog-toggled', payload: {id: req.id, active: true}});
	worker.receive({type: 'xfce-dialog-response', payload: {id: req.id, response: -8}});
	while (spawned.length === 0) await tick();
	assert.match(files.get(rcPath), /auto-online=true/);
	assert.deepEqual(spawned, [['/usr/bin/xfce-open', '--launch', 'WebBrowser', uri]]);
});
