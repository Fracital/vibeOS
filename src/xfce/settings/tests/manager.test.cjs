const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
// run-unit.sh compiles into .parity/settings-tests; SETTINGS_TESTS_OUT
// points a separate compile elsewhere.
const out = process.env.SETTINGS_TESTS_OUT ?? path.join(__dirname, '../../../../.parity/settings-tests');
const load = name => require(path.join(out, name));
const { XfceSettingsManagerDialog, filterNormalize } = load('xfce/settings/manager/xfce-settings-manager-dialog.js');
const { main, managerWindow } = load('xfce/settings/manager/main.js');
const { planManagerProgram, managerVersion } = load('xfce/settings/manager/cli.js');
const { gUtf8Casefold } = load('xfce/settings/manager/guniprop.js');
const { gUtf8Collate } = load('xfce/settings/manager/gunicollate.js');
const { gShellParseArgv, gShellQuote } = load('xfce/settings/manager/gshell.js');
const { gFilenameToUri } = load('xfce/settings/manager/gconvert.js');
const { xfceExpandDesktopEntryFieldCodes } = load('xfce/settings/manager/xfce-miscutils.js');
const { XfceRcSimple } = load('xfce/libxfce4ui/xfce-rc.js');
// xfce_rc_simple_open (path, TRUE) under the guest's C locale
const xfceRcSimpleOpen = text => {
	const rc = new XfceRcSimple('/x.desktop', true, {});
	rc.parse(text);
	return {readEntry: key => rc.readEntry(key, true), readBoolEntry: (key, fallback) => rc.readBoolEntry(key, fallback)};
};
const { gLogFormat } = load('xfce/settings/manager/gmessages.js');
const { garconMenuItemGetElementVisible } = load('xfce/settings/manager/garcon-menu-item.js');

const item = (id, name, extra = {}) => ({
	id, name, path: '/usr/share/applications/' + id,
	categories: ['Settings'], keywords: [], exec: id.replace('.desktop', ''), ...extra,
});
const leaf = entry => ({kind: 'item', entry});
const category = (id, name, children) => ({kind: 'menu', id, name, children});
const clock = () => new Date(2026, 10, 28, 1, 2, 3, 4);

function fixture() {
	const events = [], spawns = [], writes = [], subscriptions = [], logs = [], dirs = [];
	const appearance = item('xfce-ui-settings.desktop', 'Appearance', {comment: 'Style and themes', keywords: ['Font', 'Color'], icon: 'preferences-desktop-theme', exec: 'xfce4-appearance-settings', startupNotify: true});
	const keyboard = item('xfce-keyboard-settings.desktop', 'Keyboard', {keywords: ['Shortcut'], icon: '/guest/keyboard.png', exec: 'xfce4-keyboard-settings %i %c %k %x'});
	const other = item('other.desktop', 'Caf\u00e9 Stra\u00dfe', {keywords: ['A', 'B'], exec: '/opt/other'});
	const session = item('xfce-session-settings.desktop', 'Session and Startup', {exec: 'xfce4-session-settings'});
	const tryExec = item('try.desktop', 'TryExec missing', {exec: 'xfce4-appearance-settings', tryExec: 'missing-program'});
	const menu = {id: 'settings', name: 'Settings', children: [
		leaf(item('root.desktop', 'Root item')),
		category('personal', 'Personal', [leaf(other), leaf(appearance), leaf(item('hidden.desktop', 'Hidden', {hidden: true}))]),
		category('hardware', 'Hardware', [category('nested', 'Nested', [leaf(keyboard)]), {kind: 'separator'}]),
		category('system', 'System', [leaf(session), leaf(tryExec)]),
		category('empty', 'Empty', [leaf(item('nodisplay.desktop', 'Not visible', {noDisplay: true}))]),
	]};
	const watch = callback => {
		const sub = {callback, alive: true};
		subscriptions.push(sub);
		return () => { sub.alive = false; };
	};
	const executables = new Set(['/usr/bin/xfce4-appearance-settings', '/usr/bin/xfce4-keyboard-settings', '/opt/other', '/usr/bin/xfce-open']);
	const files = new Map([
		['/usr/share/applications/xfce-ui-settings.desktop', '[Desktop Entry]\nName=Appearance\nX-XfcePluggable=true\nX-XfceHelpPage=appearance\n'],
		['/usr/share/applications/xfce-keyboard-settings.desktop', '[Desktop Entry]\nX-XfcePluggable=true\nX-XfceHelpComponent=kb\n[Desktop Action x]\nName=x\n'],
	]);
	const releases = [], loads = [];
	const properties = new Map([['/last/window-width', {signature: 'i', value: 810}]]);
	const services = {
		env: {HOME: '/home/user', XDG_CONFIG_DIRS: '/etc/xdg', PATH: '/usr/bin:/bin'},
		xfconf: {channel(name) {
			assert.equal(name, 'xfce4-settings-manager');
			return {
				async getPropertyVariant(path) { return properties.get(path); },
				async setProperty(...args) { writes.push(args); },
			};
		}},
		garcon: {async load(path) { loads.push(path); return menu; }, subscribe: watch},
		icons: {async lookup(name, size) {
			return name.startsWith('/') ? undefined : {url: 'blob:' + name + '@' + size};
		}, subscribe: watch},
		fs: {
			async stat(path) {
				if (path.startsWith('/etc/xdg/') || files.has(path)) return {directory: false, executable: false};
				if (executables.has(path)) return {directory: false, executable: true};
				throw Error('ENOENT');
			},
			async readFile(path) { if (!files.has(path)) throw Error('ENOENT'); return new TextEncoder().encode(files.get(path)); },
			async writeFileAtomic(path, bytes) { files.set(path, new TextDecoder().decode(bytes)); },
			async mkdir(path, recursive) { dirs.push([path, recursive]); },
			async openUrl(path) { assert.equal(path, '/guest/keyboard.png'); return {url: 'blob:file', releaseId: 'file-id'}; },
			releaseUrl(id) { releases.push(id); },
		},
		launcher: {async spawn(argv, options) { spawns.push([argv, options]); return 100 + spawns.length; }, async openUri(uri) { events.push(['uri', uri]); }},
	};
	const send = (type, payload) => events.push([type, payload]);
	const process = {
		env: {PATH: '/usr/bin:/bin', HOME: '/home/user', DESKTOP_STARTUP_ID: 'x', GDK_CORE_DEVICE_EVENTS: '1'}, cwd: '/home/user',
		log: (level, domain, message) => logs.push([level, domain, message]),
	};
	const dialog = new XfceSettingsManagerDialog(services, send, process);
	return { dialog, services, menu, events, spawns, writes, subscriptions, releases, loads, send, logs, dirs, files, executables, properties, process };
}

test('g_utf8_casefold, NFD filter text and g_utf8_collate follow the GLib oracle', () => {
	// expected values from g_utf8_casefold on each code point (host GLib, Unicode 16)
	assert.equal(gUtf8Casefold('S\u00df\u1e9e'), 'sssss');
	assert.equal(gUtf8Casefold('\u0130'), 'i\u0307');
	assert.equal(gUtf8Casefold('\u03a3\u03c2'), '\u03c3\u03c3');
	assert.equal(gUtf8Casefold('\ufb01'), 'fi');
	assert.equal(gUtf8Casefold('\u1c88'), '\ua64b');
	// U+A7CE is lowercased only from Unicode 17 on
	assert.equal(gUtf8Casefold('\ua7ce'), '\ua7ce');
	assert.equal(filterNormalize('Caf\u00e9'), 'cafe\u0301');
	const names = ['b', 'Window Manager Tweaks', '\u00c4', 'a', 'B', 'Window Manager', '\ufffd', '\u{1f600}', 'fj', '\ufb01', 'fh'];
	assert.deepEqual([...names].sort(gUtf8Collate), ['B', 'Window Manager', 'Window Manager Tweaks', 'a', 'b', 'fh', '\ufb01', 'fj', '\u00c4', '\ufffd', '\u{1f600}']);
});

test('g_shell_parse_argv, g_shell_quote, g_filename_to_uri and field codes match GLib and libxfce4util', async () => {
	assert.deepEqual(gShellParseArgv('a \'b c\' "d\\"e" f\\ g #c\nh'), ['a', 'b c', 'd"e', 'f g', 'h']);
	assert.deepEqual(gShellParseArgv('x#y'), ['x#y']);
	assert.throws(() => gShellParseArgv('a \'b'), {message: 'Text ended before matching quote was found for \'. (The text was \u201ca \'b\u201d)'});
	assert.throws(() => gShellParseArgv('a\\'), {message: 'Text ended just after a \u201c\\\u201d character. (The text was \u201ca\\\u201d)'});
	assert.throws(() => gShellParseArgv('  '), {message: 'Text was empty (or contained only whitespace)'});
	assert.equal(gShellQuote('it\'s'), '\'it\'\\\'\'s\'');
	assert.equal(gFilenameToUri('/x/a b#%\u00e9+@:=,$&~.desktop'), 'file:///x/a%20b%23%25%C3%A9+@:=,$&~.desktop');
	assert.equal(await xfceExpandDesktopEntryFieldCodes('run %f %F %u %U %i %c %k %% %x %d end%', null, 'ic', 'Nm\'s', 'file:///a', false),
		'run     --icon \'ic\' \'Nm\'\\\'\'s\' \'file:///a\' %   end%');
	assert.equal(await xfceExpandDesktopEntryFieldCodes('e %F', ['file:///a%20b', 'http://x/y', 'file:///c'], undefined, undefined, undefined, true, async () => true),
		// a URI without a local path still gets its separator
		'xfce-open --launch TerminalEmulator e \'/a b\'  \'/c\'');
	assert.equal(await xfceExpandDesktopEntryFieldCodes(undefined, null, undefined, undefined, undefined, false), null);
});

test('xfce_rc_simple_open reads the group of the last section and libxfce4util booleans', () => {
	const rc = xfceRcSimpleOpen('# c\n[Desktop Entry]\n X-XfcePluggable = YES \nX-XfceHelpPage=a\\sb\\tc\nName[de]=x\n');
	assert.equal(rc.readBoolEntry('X-XfcePluggable', false), true);
	assert.equal(rc.readEntry('X-XfceHelpPage'), 'a\\sb\tc');
	assert.equal(rc.readEntry('Name'), undefined);
	const actions = xfceRcSimpleOpen('[Desktop Entry]\nX-XfcePluggable=true\n[Desktop Action a]\nName=A\n');
	assert.equal(actions.readBoolEntry('X-XfcePluggable', false), false);
	assert.equal(xfceRcSimpleOpen('[A]\nkk=on\n[B]\n[A]\n').readBoolEntry('kk', false), true);
	// simple_parse_line rejects one-character keys (q == p)
	assert.equal(xfceRcSimpleOpen('[A]\nk=on\n').readEntry('k'), undefined);
});

test('gmessages line format for critical, warning and message', () => {
	const p = {prgname: 'xfce4-settings-manager', pid: 42, color: false, now: clock};
	assert.equal(gLogFormat(p, 'critical', 'xfce4-settings-manager', 'Failed to load menu: x'),
		'\n(xfce4-settings-manager:42): xfce4-settings-manager-CRITICAL **: 01:02:03.004: Failed to load menu: x\n');
	assert.equal(gLogFormat(p, 'message', 'xfce4-settings-manager', 'Dialog "x" not found.'),
		'xfce4-settings-manager-Message: 01:02:03.004: Dialog "x" not found.\n');
	assert.equal(gLogFormat({...p, color: true}, 'warning', 'xfconf', 'w'),
		'\n(xfce4-settings-manager:42): xfconf-\x1b[1;33mWARNING\x1b[0m **: \x1b[34m01:02:03.004\x1b[0m: w\n');
});

test('garcon visibility: TryExec and Exec argv[0] must be programs in PATH', async () => {
	const f = fixture();
	const lookup = {fs: f.services.fs, env: {PATH: '/usr/bin:/bin'}, cwd: '/'};
	assert.equal(await garconMenuItemGetElementVisible(lookup, item('a', 'A', {exec: 'xfce4-appearance-settings --x'})), true);
	assert.equal(await garconMenuItemGetElementVisible(lookup, item('a', 'A', {exec: '/opt/other'})), true);
	assert.equal(await garconMenuItemGetElementVisible(lookup, item('a', 'A', {exec: 'xfce4-session-settings'})), false);
	assert.equal(await garconMenuItemGetElementVisible(lookup, item('a', 'A', {exec: 'xfce4-appearance-settings', tryExec: 'nope'})), false);
	assert.equal(await garconMenuItemGetElementVisible(lookup, item('a', 'A', {exec: undefined})), false);
	assert.equal(await garconMenuItemGetElementVisible(lookup, item('a', 'A', {exec: '\'unterminated'})), false);
	assert.equal(await garconMenuItemGetElementVisible({...lookup, env: {PATH: ':/usr/bin'}, cwd: '/opt'}, item('a', 'A', {exec: 'other'})), true);
});

test('manager loads categories, hides missing programs, sorts by byte order and reads int sizes', async () => {
	const f = fixture();
	await f.dialog.init();
	assert.equal(f.dialog.width, 810);
	assert.equal(f.dialog.height, 500);
	assert.deepEqual(f.loads, ['/etc/xdg/menus/xfce-settings-manager.menu']);
	const categories = f.dialog.visibleCategories();
	assert.deepEqual(categories.map(c => [c.name, c.items.map(i => i.name)]), [
		['Personal', ['Appearance', 'Caf\u00e9 Stra\u00dfe']], ['Hardware', ['Keyboard']],
	]);
	assert.equal(categories[0].items[0].iconUrl, 'blob:preferences-desktop-theme@48');
	assert.equal(categories[1].items[0].iconUrl, 'blob:file');
	assert.deepEqual(await f.dialog.buttonIcons(), {'help-browser': 'blob:help-browser@16', 'go-previous-symbolic': 'blob:go-previous-symbolic@16', 'window-close-symbolic': 'blob:window-close-symbolic@16'});
	f.dialog.finalize();
	assert.deepEqual(f.releases, ['file-id']);
	assert.ok(f.subscriptions.every(s => !s.alive));

	for (const [variant, expected, warning] of [
		[{signature: 'n', value: 700}, 700], [{signature: 's', value: '900'}, 640, 'gchararray'], [{signature: 'u', value: 900}, 640, 'guint'],
	]) {
		const g = fixture();
		g.properties.set('/last/window-width', variant);
		await g.dialog.init();
		assert.equal(g.dialog.width, expected);
		assert.deepEqual(g.logs, warning ? [['warning', 'xfconf', 'Type gint does not match type ' + warning + ' of property /last/window-width']] : []);
		g.dialog.finalize();
	}
});

test('filter keeps widgets: state messages, equal-filter branch and reload visibility', async () => {
	const f = fixture();
	await f.dialog.init();
	f.events.length = 0;
	f.dialog.entryChanged('THEMES');
	assert.deepEqual(f.events, [['filter', [
		{id: 'personal', visible: true, items: ['xfce-ui-settings.desktop']}, {id: 'hardware', visible: false, items: []},
	]]]);
	f.dialog.entryChanged('fontcolor');
	assert.equal(f.dialog.visibleCategories()[0].items[0].name, 'Appearance');
	f.dialog.entryChanged('cafe\u0301 STRASSE');
	assert.equal(f.dialog.visibleCategories()[0].items[0].id, 'other.desktop');
	// the same text again clears the internal filter without refiltering
	f.events.length = 0;
	f.dialog.entryChanged('caf\u00e9 strasse');
	assert.deepEqual(f.events, []);
	await f.dialog.menuReload();
	assert.deepEqual(f.events.at(-1)[1].map(c => c.items.length), [2, 1]);
	// a reload under an active filter shows every new box, even empty ones
	f.dialog.entryChanged('keyboard');
	await f.dialog.menuReload();
	assert.deepEqual(f.events.at(-1)[1], [
		{id: 'personal', visible: true, items: []}, {id: 'hardware', visible: true, items: ['xfce-keyboard-settings.desktop']},
	]);
	f.dialog.finalize();
});

test('Return activates a single item, otherwise sets the cursor in the first visible category', async () => {
	const f = fixture();
	await f.dialog.init();
	f.dialog.entryChanged('themes');
	assert.equal(await f.dialog.entryKeyPress('Return'), true);
	assert.deepEqual(f.spawns.map(s => s[0][0]), ['xfce4-appearance-settings']);
	f.dialog.entryChanged('');
	await f.dialog.entryKeyPress('Return');
	assert.deepEqual(f.events.at(-1), ['cursor-first', 'personal']);
	f.dialog.entryChanged('no-match');
	const before = f.events.length;
	await f.dialog.entryKeyPress('Return');
	assert.equal(f.events.length, before);
	assert.equal(await f.dialog.entryKeyPress('KP_Enter'), false);
	f.dialog.finalize();
});

// answers the next libxfce4ui dialog the worker sends to the view
async function answer(f, response, toggles = []) {
	for (let i = 0; i < 20 && !f.events.some(e => e[0] === 'xfce-dialog' && !e.answered); i++) await new Promise(resolve => setTimeout(resolve, 1));
	const event = f.events.find(e => e[0] === 'xfce-dialog' && !e.answered);
	assert.ok(event, 'a dialog was sent to the view');
	event.answered = true;
	for (const active of toggles) f.dialog.dialogToggled(event[1].id, active);
	f.dialog.dialogResponse(event[1].id, response);
	return event[1];
}

test('spawn expands field codes, parses with g_shell_parse_argv, inherits the process and reads pluggable help keys', async () => {
	const f = fixture();
	await f.dialog.init();
	await f.dialog.itemActivated('xfce-ui-settings.desktop');
	await f.dialog.itemActivated('xfce-ui-settings.desktop');
	assert.deepEqual(f.spawns[0], [['xfce4-appearance-settings'], {cwd: '/home/user', env: {PATH: '/usr/bin:/bin', HOME: '/home/user', GDK_CORE_DEVICE_EVENTS: '1'}}]);
	// StartupNotify=true logs once per process
	assert.deepEqual(f.logs, [['message', 'libxfce4ui', 'startup notification not supported for wayland sessions']]);
	assert.equal(await f.dialog.showDialog('xfce-keyboard-settings'), true);
	assert.deepEqual(f.spawns[2][0], ['xfce4-keyboard-settings', '--icon', '/guest/keyboard.png', 'Keyboard', 'file:///usr/share/applications/xfce-keyboard-settings.desktop']);
	assert.equal(await f.dialog.showDialog('Keyboard'), false);
	f.executables.delete('/usr/bin/xfce4-appearance-settings');
	await f.dialog.itemActivated('xfce-ui-settings.desktop');
	const error = await answer(f, -7);
	assert.deepEqual(error, {id: error.id, question: false, icons: {'dialog-error@48': 'blob:dialog-error@48', 'window-close-symbolic@16': 'blob:window-close-symbolic@16'}, spec: {
		icon: 'dialog-error', primary: 'Unable to start "xfce4-appearance-settings"',
		secondary: 'Failed to execute child process \u201cxfce4-appearance-settings\u201d (No such file or directory)',
		buttons: [{type: 'mixed', icon: 'window-close-symbolic', label: 'Close', response: -7}], modal: true,
	}});
	await f.dialog.errorTask;
	f.services.launcher.spawn = async () => { throw Error('spawn: errno 12'); };
	await f.dialog.itemActivated('other.desktop');
	assert.equal((await answer(f, -4)).spec.secondary, 'spawn: errno 12');
	f.dialog.finalize();
});

test('Help runs xfce_dialog_show_help_with_version with the pluggable component, page and version', async () => {
	const f = fixture();
	await f.dialog.init();
	assert.equal(await f.dialog.response(-11), false);
	const question = await answer(f, -8);
	assert.equal(question.question, true);
	assert.equal(question.spec.primary, 'Do you want to read the manual online?');
	assert.equal(question.spec.modal, true);
	assert.deepEqual(question.icons, {'dialog-question@48': 'blob:dialog-question@48'});
	await f.dialog.helpTask;
	assert.deepEqual(f.spawns.at(-1), [['/usr/bin/xfce-open', '--launch', 'WebBrowser', 'https://docs.xfce.org/help.php?version=4.21&locale=C&component=xfce4-settings'],
		{cwd: '/home/user', env: {PATH: '/usr/bin:/bin', HOME: '/home/user', GDK_CORE_DEVICE_EVENTS: '1'}}]);
	// a pluggable launch sets the page; the g_once notice is not repeated
	await f.dialog.itemActivated('xfce-ui-settings.desktop');
	await f.dialog.response(-11);
	await answer(f, -8);
	await f.dialog.helpTask;
	assert.equal(f.spawns.at(-1)[0][3], 'https://docs.xfce.org/help.php?version=4.21&locale=C&component=xfce4-settings&page=appearance');
	assert.equal(f.logs.filter(l => l[2].startsWith('startup notification')).length, 1);
	// the keyboard entry's X-XfcePluggable is not in its last group: keys kept
	await f.dialog.showDialog('xfce-keyboard-settings');
	// the check button writes auto-online on each toggle; Cancel writes false
	await f.dialog.response(-11);
	await answer(f, -9, [true]);
	await f.dialog.helpTask;
	assert.match(f.files.get('/home/user/.config/xfce4/help.rc'), /auto-online=false/);
	f.files.set('/home/user/.config/xfce4/help.rc', '[Global]\nauto-online=true\n');
	const before = f.spawns.length;
	await f.dialog.response(-11);
	await f.dialog.helpTask;
	assert.equal(f.spawns.length, before + 1);
	assert.equal(f.spawns.at(-1)[0][3], 'https://docs.xfce.org/help.php?version=4.21&locale=C&component=xfce4-settings&page=appearance');
	f.dialog.finalize();
});

test('geometry writes exact paths and int signatures except maximized, fullscreen or unknown', async () => {
	const f = fixture();
	await f.dialog.init();
	assert.equal(await f.dialog.response(-1), false);
	assert.equal(await f.dialog.response(-7, {width: 700, height: 480, fullscreen: false, maximized: true}), true);
	await f.dialog.response(-7, {width: 700, height: 480, fullscreen: true, maximized: false});
	await f.dialog.response(-4);
	assert.deepEqual(f.writes, []);
	await f.dialog.response(-4, {width: 700, height: 480, fullscreen: false, maximized: false});
	assert.deepEqual(f.writes, [['/last/window-width', 700, 'i'], ['/last/window-height', 480, 'i']]);
	f.dialog.finalize();
});

test('menu reload discards obsolete async results; a load failure is a g_critical', async () => {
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
	f.services.garcon.load = async () => { throw Error('bad xml'); };
	await f.dialog.menuReload();
	assert.deepEqual(f.logs.at(-1), ['critical', 'xfce4-settings-manager', 'Failed to load menu: bad xml']);
	assert.ok(!f.events.some(e => e[0] === 'error'));
	f.dialog.finalize();
});

test('GOption forms of -V and -d, positional arguments and errors', () => {
	const values = argv => { const plan = planManagerProgram(['xfce4-settings-manager', ...argv], {}); assert.equal(plan.kind, 'gui'); return plan.values; };
	assert.deepEqual(values(['-d', 'a']), {version: false, dialog: 'a'});
	assert.deepEqual(values(['--dialog', 'a', '--dialog=b']), {version: false, dialog: 'b'});
	assert.deepEqual(values(['-Vd', 'a', 'pos', '--', '-x']), {version: true, dialog: 'a'});
	assert.deepEqual(values(['-dV', 'a']), {dialog: 'a', version: true});
	assert.deepEqual(values(['--version=x', '-']), {version: true});
	const error = (argv, text) => assert.deepEqual(planManagerProgram(['xfce4-settings-manager', ...argv], {}), {kind: 'exit', code: 1, stderr: '',
		stdout: 'xfce4-settings-manager: ' + text + '.\nType \'xfce4-settings-manager --help\' for usage.\n'});
	error(['-dNAME', 'x'], 'Unknown option -dNAME');
	error(['-dNAME'], 'Missing argument for -d');
	error(['-d'], 'Missing argument for -d');
	error(['--dialog'], 'Missing argument for --dialog');
	error(['-dd', 'a', 'b'], 'Error parsing option -d');
	error(['--x'], 'Unknown option --x');
	const help = planManagerProgram(['xfce4-settings-manager', '-?'], {});
	assert.equal(help.code, 0);
	assert.match(help.stdout, /^Usage:\n  xfce4-settings-manager \[OPTION\u2026\]\n/);
	assert.match(help.stdout, /-V, --version +Version information\n/);
	assert.match(help.stdout, /-d, --dialog +Settings dialog to show\n/);
	assert.match(planManagerProgram(['xfce4-settings-manager', '--help-gtk'], {}).stdout, /--class=CLASS/);
	// the GTK option group is accepted
	const gtk = planManagerProgram(['xfce4-settings-manager', '--class=Foo', '--name', 'mgr', '--g-fatal-warnings', '-d', 'x'], {});
	assert.equal(gtk.kind, 'gui');
	assert.deepEqual([gtk.values.dialog, gtk.prgname, gtk.gtk.fatalWarnings, gtk.gtk.programClass], ['x', 'mgr', true, 'Foo']);
});

function invocation(argv, extra = {}) {
	const output = {1: '', 2: ''};
	let terminate;
	const io = {
		argv, env: {PATH: '/usr/bin:/bin', HOME: '/home/user'}, cwd: '/home/user', pid: 42, stderrIsTty: false, now: clock,
		write: (fd, text) => { output[fd] += text; },
		terminated: new Promise(resolve => { terminate = resolve; }), ...extra,
	};
	return {io, output, terminate: result => terminate(result)};
}

function viewHost() {
	const host = {opened: [], sent: [], closed: 0, receive: undefined, onClose: undefined,
		async open(options, receive, onClose) { host.opened.push(options); host.receive = receive; host.onClose = onClose; },
		send(type, payload) { host.sent.push([type, payload]); },
		async close() { host.closed++; },
	};
	return host;
}

test('main prints the version and option errors without a window, and needs a display', async () => {
	const f = fixture();
	const view = viewHost();
	let run = invocation(['xfce4-settings-manager', '--version']);
	assert.deepEqual(await main(run.io, f.services, view), {code: 0});
	assert.equal(run.output[1], managerVersion);
	assert.equal(managerVersion, 'xfce4-settings-manager 4.21.3 (Xfce 4.21)\n\nCopyright (c) 2008-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfce4-settings/-/issues>.\n');
	assert.deepEqual(view.opened, []);
	run = invocation(['xfce4-settings-manager', '--version']);
	assert.deepEqual(await main(run.io, f.services), {code: 1});
	assert.equal(run.output[1], 'xfce4-settings-manager: Cannot open display: .\nType \'xfce4-settings-manager --help\' for usage.\n');
	run = invocation(['xfce4-settings-manager']);
	const broken = {...f.services, xfconf: {channel() { throw Error('no bus'); }}};
	assert.deepEqual(await main(run.io, broken, view), {code: 1});
	assert.equal(run.output[2], '\n(xfce4-settings-manager:42): xfce4-settings-manager-CRITICAL **: 01:02:03.004: Failed to connect to Xfconf daemon: no bus\n');
});

test('main opens the window, resolves -d, logs a missing dialog and exits 0 on close', async () => {
	const f = fixture();
	const view = viewHost();
	const run = invocation(['/usr/bin/xfce4-settings-manager', '--dialog=xfce-ui-settings']);
	const result = main(run.io, f.services, view);
	await new Promise(resolve => setTimeout(resolve, 10));
	assert.deepEqual(view.opened, [managerWindow(810, 500)]);
	assert.deepEqual(view.opened[0], {title: 'Settings', iconName: 'org.xfce.settings.manager', desktopId: 'xfce4-settings-manager.desktop', width: 810, height: 500});
	assert.equal(f.spawns[0][0][0], 'xfce4-appearance-settings');
	assert.equal(f.spawns[0][1].env.GDK_CORE_DEVICE_EVENTS, '1');
	await view.receive({type: 'ready'});
	assert.deepEqual(view.sent.map(s => s[0]).slice(-3), ['button-icons', 'categories', 'filter']);
	await view.receive({type: 'filter', payload: 'keyboard'});
	await view.receive({type: 'entry-key', payload: 'Return'});
	assert.equal(f.spawns[1][0][0], 'xfce4-keyboard-settings');
	await view.onClose({width: 720, height: 510, maximized: false, fullscreen: false});
	assert.deepEqual(await result, {code: 0});
	assert.deepEqual(f.writes, [['/last/window-width', 720, 'i'], ['/last/window-height', 510, 'i']]);
	assert.equal(view.closed, 1);
	assert.ok(f.subscriptions.every(s => !s.alive));

	const g = fixture();
	const missing = invocation(['xfce4-settings-manager', '-d', 'nope']);
	const pending = main(missing.io, g.services, viewHost());
	await new Promise(resolve => setTimeout(resolve, 10));
	assert.equal(missing.output[2], 'xfce4-settings-manager-Message: 01:02:03.004: Dialog "nope" not found.\n');
	missing.terminate({signal: 15});
	assert.deepEqual(await pending, {signal: 15});
});

test('the port routes every xfce4-settings-manager argv to its kernel CLI process', async () => {
	const { NativePortRegistry } = load('vgtk/platform/nativePorts.js');
	const { port } = load('xfce/settings/port.js');
	const registry = new NativePortRegistry([port]);
	assert.equal(registry.route('?native-settings=1', ['xfce4-settings-manager']), 'cli');
	assert.equal(registry.route('?native-settings=1', ['/usr/bin/xfce4-settings-manager', '-d', 'x']), 'cli');
	// the JS port is on by default (nativeDefaults.ts); native-settings=0
	// and native-all=0 select the wasm program
	assert.equal(registry.route('', ['xfce4-settings-manager']), 'cli');
	assert.equal(registry.route('?native-settings=0', ['xfce4-settings-manager']), 'wasm');
	assert.equal(registry.route('?native-all=0', ['xfce4-settings-manager']), 'wasm');
	assert.throws(() => port.start(), /kernel CLI invocation/);
	const f = fixture();
	const stdout = [];
	const io = {
		pid: 7, argv: ['xfce4-settings-manager', '-V'], cwd: '/', env: {PATH: '/usr/bin'}, stdin: [],
		async stdout(bytes) { stdout.push(new TextDecoder().decode(bytes)); }, async stderr() {},
		isatty: () => false, terminalSize: () => undefined, signal: new AbortController().signal, onSignal: () => () => {},
	};
	assert.deepEqual(await port.cli.run(io, {...f.services, fs: {...f.services.fs, watch: () => () => {}}}, viewHost()), {code: 0});
	assert.equal(stdout.join(''), managerVersion);
	for (const cmd of ['xfce4-appearance-settings', 'xfce4-keyboard-settings', 'xfce4-mouse-settings', 'xfce4-settings-editor']) {
		assert.equal(registry.route('', [cmd]), 'cli');
		assert.equal(registry.route('?native-settings=0', [cmd]), 'wasm');
		const out = [];
		const subIo = {
			pid: 8, argv: [cmd, '--version'], cwd: '/', env: {PATH: '/usr/bin'}, stdin: [],
			async stdout(bytes) { out.push(new TextDecoder().decode(bytes)); }, async stderr() {},
			isatty: () => false, terminalSize: () => undefined, signal: new AbortController().signal, onSignal: () => () => {},
		};
		assert.deepEqual(await port.cli.run(subIo, f.services, viewHost()), {code: 0});
		assert.match(out.join(''), new RegExp('^' + cmd + ' 4\\.21\\.3'));
	}
});
