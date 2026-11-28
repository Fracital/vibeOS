import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOptions, getHelp} from '../goption.ts';
import {main, optionContext, newScreenshotData, gtkInit} from '../main.ts';
import {XfceRcSimple, simpleParseLine, simpleWriteEscaped} from '../xfceRc.ts';
import {screenshooterReadRcFile, screenshooterWriteRcFile} from '../screenshooter-utils.ts';
import {helpUri, xfceDialogShowHelp, GTK_RESPONSE_YES, GTK_RESPONSE_NO} from '../xfce-dialogs.ts';

const context = optionContext('xfce4-screenshooter');
const parse = (...args) => parseOptions(context, ['xfce4-screenshooter', ...args]);
test('GOption values, clusters, separators and later values win', () => {
	let r = parse('-fm', '--delay=0x10', '-d', '010', '--no-border', '--', '-w');
	assert.equal(r.kind, 'ok');
	assert.equal(r.values.get('fullscreen'), true); assert.equal(r.values.get('mouse'), true);
	assert.equal(r.values.get('delay'), 8); assert.equal(r.values.get('window'), undefined);
	assert.deepEqual(r.rest, ['-w']);
	r = parse('--show in folder', '--save', '/tmp/x.png', '-o', 'viewer', 'extra');
	assert.equal(r.values.get('show in folder'), true); assert.equal(r.values.get('save'), '/tmp/x.png');
	assert.equal(r.values.get('open'), 'viewer'); assert.deepEqual(r.rest, ['extra']);
	assert.equal(parse('--fullscreen=anything').values.get('fullscreen'), true);
	assert.equal(parse('-d', ' 7').values.get('delay'), 7);
	assert.equal(parse('--display', ':0', '--class=x', '--gtk-module', 'm', '--g-fatal-warnings').kind, 'ok');
	assert.equal(parse('--gtk-g-fatal-warnings').kind, 'ok');
});
test('GOption errors carry the GLib messages', () => {
	const message = (...args) => parse(...args).message;
	assert.equal(message('-x'), 'Unknown option -x');
	assert.equal(message('-fx'), 'Unknown option -fx');
	assert.equal(message('--bogus'), 'Unknown option --bogus');
	assert.equal(message('--help=x'), 'Unknown option --help=x');
	assert.equal(message('--help-nothing'), 'Unknown option --help-nothing');
	assert.equal(message('-d'), 'Missing argument for -d');
	assert.equal(message('--save'), 'Missing argument for --save');
	assert.equal(message('-d', 'abc'), 'Cannot parse integer value “abc” for -d');
	assert.equal(message('--delay', '5 '), 'Cannot parse integer value “5 ” for --delay');
	assert.equal(message('--delay='), 'Cannot parse integer value “” for --delay');
	assert.equal(message('-d', '2147483648'), 'Integer value “2147483648” for -d out of range');
	assert.equal(message('-dd', '1', '2'), 'Error parsing option -d');
});
test('GOption help, help-all and help-gtk text', () => {
	const help = parse('--help').text;
	assert.equal(parse('-h').text, help); assert.equal(parse('-?').text, help); assert.equal(parse('-fh').text, help);
	assert.ok(help.startsWith('Usage:\n  xfce4-screenshooter [OPTION…]\n\nHelp Options:\n  -h, --help               Show help options\n  --help-all               Show all help options\n  --help-gtk               Show GTK+ Options\n\nApplication Options:\n  -c, --clipboard          Copy the screenshot to the clipboard\n  -d, --delay              Delay in seconds before taking the screenshot\n'), help);
	assert.ok(help.endsWith('  --supported-formats      Lists supported image formats, results can vary depending on installed pixbuf loaders\n  --display=DISPLAY        X display to use\n\n'), help);
	const all = parse('--help-all').text;
	assert.ok(all.includes('\nGTK+ Options\n  --class=CLASS            Program class as used by the window manager\n  --name=NAME              Program name as used by the window manager\n  --gdk-debug=FLAGS        GDK debugging flags to set\n  --gdk-no-debug=FLAGS     GDK debugging flags to unset\n  --gtk-module=MODULES     Load additional GTK+ modules\n  --g-fatal-warnings       Make all warnings fatal\n  --gtk-debug=FLAGS        GTK+ debugging flags to set\n  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset\n\nApplication Options:\n'), all);
	assert.equal(parse('--help-gtk').text, 'Usage:\n  xfce4-screenshooter [OPTION\u2026]\n\nGTK+ Options\n  --class=CLASS            Program class as used by the window manager\n  --name=NAME              Program name as used by the window manager\n  --display=DISPLAY        X display to use\n  --gdk-debug=FLAGS        GDK debugging flags to set\n  --gdk-no-debug=FLAGS     GDK debugging flags to unset\n  --gtk-module=MODULES     Load additional GTK+ modules\n  --g-fatal-warnings       Make all warnings fatal\n  --gtk-debug=FLAGS        GTK+ debugging flags to set\n  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset\n\n');
	assert.equal(getHelp(optionContext('shot'), true, null).split('\n')[1], '  shot [OPTION…]');
});
test('XfceRcSimple parse, last group, escapes and write', () => {
	assert.deepEqual(simpleParseLine('  key = va\\ lue\\n  '), {key: 'key', value: 'va lue\n', locale: null});
	assert.equal(simpleParseLine('a=1'), null);
	assert.deepEqual(simpleParseLine('Name[de]=x'), {key: 'Name', value: 'x', locale: 'de'});
	assert.deepEqual(simpleParseLine('[Group]'), {section: 'Group'});
	assert.equal(simpleWriteEscaped('  a b \\ '), '\\ \\ a b \\\\\\ ');
	const rc = new XfceRcSimple('delay=3\n[Other]\ndelay=7\nregion=abc\n', true);
	assert.equal(rc.readIntEntry('delay', 0), 7);
	assert.equal(rc.readIntEntry('region', 1), 0);
	assert.equal(rc.readIntEntry('missing', 9), 9);
	assert.equal(new XfceRcSimple('x1=4294967296\n', true).readIntEntry('x1', 5), 5);
	assert.equal(new XfceRcSimple('ts=YES\nno=1\n', true).readBoolEntry('ts', false), true);
	assert.equal(new XfceRcSimple('ts=YES\nno=1\n', true).readBoolEntry('no', true), false);
	const write = new XfceRcSimple('# comment\nkeep=1\nenable_imgur_upload=true\n', false);
	write.writeEntry('app', 'none'); write.deleteEntry('enable_imgur_upload');
	assert.equal(write.serialize(), 'keep=1\napp=none\n\n');
	const grouped = new XfceRcSimple('top=1\n[G]\nxx=2\n', false);
	grouped.writeEntry('app', 'v');
	assert.equal(grouped.serialize(), 'top=1\n\n[G]\nxx=2\napp=v\n\n');
});
const dirs = {queryDirectory: async u => u === 'file:///home/user/Pictures' ? {exists: true, directory: true, writable: true, executable: true} : u === 'file:///etc/passwd' ? {exists: true, directory: false, writable: false, executable: false} : {exists: false, directory: false, writable: false, executable: false}, exists: async () => false};
test('rc read warnings and write rules follow screenshooter-utils.c', async () => {
	const warnings = [];
	let sd = newScreenshotData();
	await screenshooterReadRcFile(new XfceRcSimple('screenshot_dir=file:///missing\n', true), sd, 'file:///home/user/Pictures', dirs, w => warnings.push(w));
	assert.deepEqual(warnings, ['Failed to query file info: file:///missing', 'Invalid directory or permissions: file:///missing']);
	assert.equal(sd.screenshotDir, 'file:///home/user/Pictures');
	warnings.length = 0; sd = newScreenshotData();
	await screenshooterReadRcFile(new XfceRcSimple('screenshot_dir=file:///etc/passwd\n', true), sd, 'file:///home/user/Pictures', dirs, w => warnings.push(w));
	assert.deepEqual(warnings, ['Invalid directory or permissions: file:///etc/passwd']);
	sd = newScreenshotData();
	await screenshooterReadRcFile(null, sd, 'file:///home/user/Pictures', dirs);
	assert.deepEqual({delay: sd.delay, region: sd.region, action: sd.action, mouse: sd.showMouse, border: sd.showBorder, ts: sd.timestamp, title: sd.title, ext: sd.lastExtension, app: sd.app, cmd: sd.customActionCommand}, {delay: 0, region: 1, action: 1, mouse: 1, border: 1, ts: true, title: 'Screenshot', ext: 'png', app: 'none', cmd: 'none'});
	const rc = new XfceRcSimple(null, false);
	sd.regionSpecified = true; sd.actionSpecified = true; sd.pathIsDir = false;
	screenshooterWriteRcFile(rc, sd);
	assert.equal(rc.serialize(), 'app=none\ncustom_action_command=none\nlast_user=\nlast_extension=png\nshow_in_folder=false\n\n');
	const all = new XfceRcSimple(null, false); const sd2 = newScreenshotData();
	await screenshooterReadRcFile(null, sd2, 'file:///home/user/Pictures', dirs);
	screenshooterWriteRcFile(all, sd2);
	assert.equal(all.serialize(), 'app=none\ncustom_action_command=none\nlast_user=\nlast_extension=png\nshow_in_folder=false\nscreenshot_dir=file:///home/user/Pictures\naction=1\ndelay=0\nregion=1\nshow_mouse=1\nshow_border=1\n\n');
});
function services(overrides = {}) {
	const out = {stdout: [], stderr: [], warnings: [], written: [], taken: []};
	const s = {
		stdout: t => out.stdout.push(t), stderr: t => out.stderr.push(t), warning: t => out.warnings.push(t),
		formats: [{name: 'png', writable: true}, {name: 'gif', writable: false}],
		readRc: async () => null, writeRc: async t => out.written.push(t),
		defaultUri: 'file:///home/user/Pictures', fileQueries: dirs,
		commandlineUri: p => 'file://' + p, isDirectory: async p => p.endsWith('/'),
		takeScreenshot: async (sd, immediate) => { out.taken.push({region: sd.region, action: sd.action, mouse: sd.showMouse, border: sd.showBorder, delay: sd.delay, dir: sd.screenshotDir, isDir: sd.pathIsDir, folder: sd.showInFolder, app: sd.app, immediate}); sd.finalizeCallback(false); },
		regionDialogShow: async sd => sd.finalizeCallback(false),
		...overrides,
	};
	return {s, out};
}
const run = async (args, overrides) => { const {s, out} = services(overrides); const code = await main(['xfce4-screenshooter', ...args], s); return {code, ...out, stdout: out.stdout.join(''), stderr: out.stderr.join('')}; };
test('main exit codes, stdout and stderr follow src/main.c', async () => {
	let r = await run(['-V']);
	assert.deepEqual([r.code, r.stdout, r.stderr], [0, 'xfce4-screenshooter 1.11.1\n', '']);
	r = await run(['--supported-formats']);
	assert.equal(r.stdout, '[x] PNG File (png)\n[x] JPEG File (jpg, jpeg)\n[x] BMP File (bmp)\n[ ] WebP File (webp)\n[ ] JPEG XL File (jxl)\n[ ] AVIF File (avif)\n');
	r = await run(['-x']);
	assert.deepEqual([r.code, r.stdout, r.stderr], [1, 'xfce4-screenshooter: Unknown option -x\nTry xfce4-screenshooter --help to see a full list of available command line options.\n', '']);
	r = await run(['-w', '-f']);
	assert.deepEqual([r.code, r.stderr], [1, 'Conflicting options: --window and --fullscreen cannot be used at the same time.\n']);
	assert.equal((await run(['-w', '-r'])).stderr, 'Conflicting options: --window and --region cannot be used at the same time.\n');
	assert.equal((await run(['-f', '-r'])).stderr, 'Conflicting options: --fullscreen and --region cannot be used at the same time.\n');
	assert.equal((await run(['-o', 'a', '-s', 'b'])).stderr, 'Conflicting options: --open and --save cannot be used at the same time.\n');
	r = await run(['-o', 'a', '-c', '-d', '2', '-m', '-S', '-V']);
	assert.deepEqual([r.code, r.stdout], [0, 'xfce4-screenshooter 1.11.1\n']);
	assert.equal(r.stderr, 'The --open option is only used when --fullscreen, --window or --region is given. It will be ignored.\nThe --clipboard option is only used when --fullscreen, --window or --region is given. It will be ignored.\nThe --delay option is only used when --fullscreen, --window or --region is given. It will be ignored.\nThe --mouse option is only used when --fullscreen, --window or --region is given. It will be ignored.\nThe -S option is only used when --save is given.It will be ignored.\n');
	assert.equal((await run(['-s', '/x', '-S', '-V'])).stderr, 'The --save option is only used when --fullscreen, --window or --region is given. It will be ignored.\nThe -S option is only used when --save is given.It will be ignored.\n');
	assert.ok((await run(['--help'])).stdout.startsWith('Usage:\n'));
});
test('main CLI capture options and rc writes', async () => {
	let r = await run(['-w', '-c', '-s', '/tmp/file.png', '--no-border', '-m', '-d', '3', '-S'], {readRc: async () => 'region=3\naction=4\nscreenshot_dir=file:///home/user/Pictures\n'});
	assert.deepEqual(r.taken, [{region: 2, action: 3, mouse: 1, border: 0, delay: 3, dir: 'file:///tmp/file.png', isDir: false, folder: true, app: 'none', immediate: true}]);
	assert.equal(r.written[0], 'region=3\naction=4\nscreenshot_dir=file:///home/user/Pictures\napp=none\ncustom_action_command=none\nlast_user=\nlast_extension=png\nshow_in_folder=true\n\n');
	r = await run(['-f', '-o', 'gimp']);
	assert.equal(r.taken[0].action, 4); assert.equal(r.taken[0].app, 'gimp');
	r = await run(['-r', '-c']);
	assert.equal(r.taken[0].region, 3); assert.equal(r.taken[0].action, 2);
	r = await run([]);
	assert.deepEqual([r.code, r.taken.length], [0, 0]);
	assert.match(r.written[0], /^app=none\n.*\naction=1\ndelay=0\nregion=1\nshow_mouse=1\nshow_border=1\n\n$/s);
});
test('xfce_dialog_show_help builds the redirect and honours auto-online', async () => {
	assert.equal(helpUri('screenshooter', 'start', '', {LANG: 'en_US.UTF-8'}), 'https://docs.xfce.org/help.php?version=4.21&locale=en_US&component=screenshooter&page=start&offset=');
	const calls = [];
	let rc = null;
	const base = {env: {}, readRc: async () => rc, writeRc: async t => { rc = t; calls.push(['rc', t]); }, findProgram: async n => n === 'xfce-open' ? '/usr/bin/xfce-open' : null, spawn: async a => calls.push(['spawn', a]), showUri: async u => calls.push(['uri', u]), error: async (...a) => calls.push(['error', ...a])};
	await xfceDialogShowHelp('screenshooter', 'start', '', {...base, ask: async () => ({response: GTK_RESPONSE_NO, always: []})});
	assert.deepEqual(calls, [['rc', 'auto-online=false\n\n']]);
	calls.length = 0;
	await xfceDialogShowHelp('screenshooter', 'start', '', {...base, ask: async () => ({response: GTK_RESPONSE_YES, always: [true]})});
	assert.deepEqual(calls, [['rc', 'auto-online=true\n\n'], ['spawn', ['/usr/bin/xfce-open', '--launch', 'WebBrowser', 'https://docs.xfce.org/help.php?version=4.21&locale=C&component=screenshooter&page=start&offset=']]]);
	calls.length = 0;
	await xfceDialogShowHelp('screenshooter', 'start', '', {...base, ask: async () => assert.fail('auto-online skips the question')});
	assert.equal(calls[0][0], 'spawn');
});
test('gtk_init: debug flags, modules and the Broadway display', async () => {
	let err = [];
	const hooks = {stderr: t => err.push(t)};
	assert.equal(parseOptions(context, ['x', '--gdk-debug=nope'], hooks).message, 'Error parsing option --gdk-debug');
	assert.equal(parseOptions(context, ['x', '--gdk-debug', 'EVENTS:misc'], hooks).kind, 'ok');
	assert.equal(parseOptions(context, ['x', '--gdk-no-debug=all'], hooks).kind, 'ok');
	assert.equal(parseOptions(context, ['x', '--gdk-debug='], hooks).kind, 'ok');
	assert.equal(parseOptions(context, ['x', '--gtk-debug=nope'], hooks).kind, 'ok');
	assert.equal(parseOptions(context, ['x', '--gtk-debug=help'], hooks).kind, 'ok');
	assert.equal(err.join(''), 'Supported debug values: misc plugsocket text tree updates keybindings multihead modules geometry icontheme printing builder size-request no-css-cache baselines pixel-cache no-pixel-cache interactive touchscreen actions resize layout all help\n');
	const env = {GTK_MODULES: 'xfsettingsd-gtk-settings-sync'};
	err = [];
	const values = parseOptions(context, ['x', '--gtk-module=zz: gail ', '--gtk-module', 'zz:yy', '--display=:wasm']).values;
	assert.equal(gtkInit(env, values, t => err.push(t)), null);
	assert.deepEqual(err.map(l => l.replace(/\d\d:\d\d:\d\d\.\d{3}/, 'T')), [
		'Gtk-Message: T: Failed to load module "zz": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init\n',
		'Gtk-Message: T: Failed to load module "zz": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init\n',
		'Gtk-Message: T: Failed to load module "yy": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init\n']);
	assert.equal(gtkInit({}, parseOptions(context, ['x', '--display', 'foo']).values, () => {}), 'Cannot open display: foo');
	assert.equal(gtkInit({BROADWAY_DISPLAY: ':0'}, new Map(), () => {}), 'Cannot open display: (null)');
	const r = await run(['--display=foo', '-V']);
	assert.deepEqual([r.code, r.stdout], [1, 'xfce4-screenshooter: Cannot open display: foo\nTry xfce4-screenshooter --help to see a full list of available command line options.\n']);
});
