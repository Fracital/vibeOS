// Expected help texts come from a host oracle: the GOptionContext that
// gtk_init_with_args builds (GTK 3.24 gdk_args and gtk_args with
// G_ENABLE_DEBUG, then each program's entries), parsed by GLib 2.84.4 under
// LANG=C.UTF-8. The xfce4-about texts are the ones src/xfce/about/cli.ts
// (branch claude/infallible-hamilton-a3a712) checked against the wasm build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planGtkProgram, printUsageError, printTryHelpError, parseDebugString, gdkDebugKeys } from '../gtk-cli.ts';

const ellipsis = '[OPTION\u2026]';
const at = () => new Date(2026, 10, 27, 20, 6, 43, 514);
const gtkMessage = (domain, text) => domain + '-\x1b[1;32mMessage\x1b[0m: \x1b[34m20:06:43.514\x1b[0m: ' + text + '\n';

// xfce4-about/main.c opt_entries, gtk_init_with_args (..., NULL, opt_entries, PACKAGE, ...)
const about = { prgname: 'xfce4-about', entries: [{ long: 'version', short: 'V', arg: 'none', description: 'Version information' }], error: printUsageError('xfce4-about', 'usage information.') };
// xfce4-settings-manager/main.c option_entries, gtk_init_with_args (..., NULL, option_entries, GETTEXT_PACKAGE, ...)
const manager = {
	prgname: 'xfce4-settings-manager',
	entries: [
		{ long: 'version', short: 'V', arg: 'none', description: 'Version information' },
		{ long: 'dialog', short: 'd', arg: 'string', description: 'Settings dialog to show' },
	],
	error: printUsageError('xfce4-settings-manager', 'usage.'),
};
// xfwm4 settings-dialogs/xfwm4-settings.c opt_entries, gtk_init_with_args (..., _("."), opt_entries, PACKAGE, ...)
const xfwm4 = {
	prgname: 'xfwm4-settings',
	parameterString: '.',
	entries: [
		{ long: 'socket-id', short: 's', arg: 'int', argDescription: 'SOCKET ID', description: 'Settings manager socket' },
		{ long: 'version', short: 'V', arg: 'none', description: 'Version information' },
	],
	error: printTryHelpError('xfwm4'),
};
// settings-dialogs/tweaks-settings.c entries: lower-case -v and "Session manager socket"
const tweaks = {
	prgname: 'xfwm4-tweaks-settings',
	parameterString: '.',
	entries: [
		{ long: 'socket-id', short: 's', arg: 'int', argDescription: 'SOCKET ID', description: 'Session manager socket' },
		{ long: 'version', short: 'v', arg: 'none', description: 'Version information' },
	],
	error: printTryHelpError('xfwm4'),
};
// xfdesktop settings/main.c option_entries without ENABLE_X11 (the wasm
// build has no --socket-id), gtk_init_with_args (..., "", option_entries, PACKAGE, ...)
const xfdesktop = {
	prgname: 'xfdesktop-settings',
	parameterString: '',
	entries: [
		{ long: 'version', short: 'V', arg: 'none', description: 'Version information' },
		{ long: 'enable-debug', short: 'e', arg: 'none', description: 'Enable debug messages' },
	],
	error: printUsageError('xfdesktop-settings', 'usage.', 'stderr'),
};

const gtkRows = (pad, display) => [
	['--class=CLASS', 'Program class as used by the window manager'],
	['--name=NAME', 'Program name as used by the window manager'],
	...(display ? [['--display=DISPLAY', 'X display to use']] : []),
	['--gdk-debug=FLAGS', 'GDK debugging flags to set'],
	['--gdk-no-debug=FLAGS', 'GDK debugging flags to unset'],
	['--gtk-module=MODULES', 'Load additional GTK+ modules'],
	['--g-fatal-warnings', 'Make all warnings fatal'],
	['--gtk-debug=FLAGS', 'GTK+ debugging flags to set'],
	['--gtk-no-debug=FLAGS', 'GTK+ debugging flags to unset'],
].map(([left, right]) => '  ' + left.padEnd(pad) + right + '\n').join('');

test('xfce4-about help is byte for byte the about port text', () => {
	const usage = 'Usage:\n  xfce4-about ' + ellipsis + '\n\n';
	const helpOptions = 'Help Options:\n  -h, --help               Show help options\n  --help-all               Show all help options\n  --help-gtk               Show GTK+ Options\n\n';
	const appOptions = 'Application Options:\n  -V, --version            Version information\n  --display=DISPLAY        X display to use\n\n';
	const gtkOptions = display => 'GTK+ Options\n  --class=CLASS            Program class as used by the window manager\n  --name=NAME              Program name as used by the window manager\n'
		+ (display ? '  --display=DISPLAY        X display to use\n' : '')
		+ '  --gdk-debug=FLAGS        GDK debugging flags to set\n  --gdk-no-debug=FLAGS     GDK debugging flags to unset\n  --gtk-module=MODULES     Load additional GTK+ modules\n  --g-fatal-warnings       Make all warnings fatal\n  --gtk-debug=FLAGS        GTK+ debugging flags to set\n  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset\n\n';
	const plan = (...args) => planGtkProgram(['xfce4-about', ...args], {}, about, at);
	for (const args of [['-h'], ['-?'], ['--help'], ['-Vh'], ['-hV'], ['--help', '--bogus']]) assert.deepEqual(plan(...args), { kind: 'exit', code: 0, stdout: usage + helpOptions + appOptions, stderr: '' });
	assert.equal(plan('--help-all').stdout, usage + helpOptions + gtkOptions(false) + appOptions);
	assert.equal(plan('--help-gtk').stdout, usage + gtkOptions(true));
	assert.equal(gtkOptions(true), 'GTK+ Options\n' + gtkRows(25, true) + '\n');
});

test('settings programs print help with columns computed from their entries', () => {
	const helpOptions = pad => 'Help Options:\n  -h, --help'.padEnd(pad + 16) + 'Show help options\n' + '  --help-all'.padEnd(pad + 2) + 'Show all help options\n' + '  --help-gtk'.padEnd(pad + 2) + 'Show GTK+ Options\n\n';
	const rows = (pad, list) => list.map(([left, right]) => '  ' + left.padEnd(pad) + right + '\n').join('');
	const cases = [
		[manager, '', 25, [['-V, --version', 'Version information'], ['-d, --dialog', 'Settings dialog to show']]],
		[xfwm4, ' .', 30, [['-s, --socket-id=SOCKET ID', 'Settings manager socket'], ['-V, --version', 'Version information']]],
		[tweaks, ' .', 30, [['-s, --socket-id=SOCKET ID', 'Session manager socket'], ['-v, --version', 'Version information']]],
		// "" is cleared to NULL by g_option_context_new: no trailing space
		[xfdesktop, '', 25, [['-V, --version', 'Version information'], ['-e, --enable-debug', 'Enable debug messages']]],
	];
	for (const [spec, parameter, pad, appRows] of cases) {
		const usage = 'Usage:\n  ' + spec.prgname + ' ' + ellipsis + parameter + '\n\n';
		const app = 'Application Options:\n' + rows(pad, [...appRows, ['--display=DISPLAY', 'X display to use']]) + '\n';
		const plan = (...args) => planGtkProgram([spec.prgname, ...args], {}, spec, at);
		assert.equal(plan('--help').stdout, usage + helpOptions(pad) + app, spec.prgname);
		assert.equal(plan('--help-all').stdout, usage + helpOptions(pad) + 'GTK+ Options\n' + gtkRows(pad, false) + '\n' + app, spec.prgname);
		assert.equal(plan('--help-gtk').stdout, usage + 'GTK+ Options\n' + gtkRows(pad, true) + '\n', spec.prgname);
	}
	// the oracle's exact bytes for one program
	assert.equal(planGtkProgram(['xfwm4-settings', '--help'], {}, xfwm4).stdout, 'Usage:\n  xfwm4-settings [OPTION\u2026] .\n\nHelp Options:\n  -h, --help                    Show help options\n  --help-all                    Show all help options\n  --help-gtk                    Show GTK+ Options\n\nApplication Options:\n  -s, --socket-id=SOCKET ID     Settings manager socket\n  -V, --version                 Version information\n  --display=DISPLAY             X display to use\n\n');
});

test('help text follows g_set_prgname, summary, description, aliases and a program -h', () => {
	assert.match(planGtkProgram(['a', '--name', 'other', '--help'], {}, about).stdout, /^Usage:\n {2}other \[OPTION\u2026\]\n/);
	const spec = { prgname: 'p', summary: 'Sum.', description: 'Desc.', entries: [{ long: 'name', short: 'h', arg: 'string', argDescription: 'N', description: 'Own name' }, { long: 'secret', arg: 'none', description: 'x', hidden: true }] };
	const text = planGtkProgram(['p', '--help-all'], {}, spec).stdout;
	assert.ok(text.startsWith('Usage:\n  p ' + ellipsis + '\n\nSum.\n\nHelp Options:\n  -?, --help '), text);
	assert.match(text, /\n {2}--gtk-name=NAME {10}Program name as used by the window manager\n/);
	assert.match(text, /\n {2}-h, --name=N {13}Own name\n/);
	assert.ok(!text.includes('secret'));
	assert.ok(text.endsWith('X display to use\n\nDesc.\n'));
	// with an entry owning -h, only -? prints help
	assert.equal(planGtkProgram(['p', '-h', 'x'], {}, spec).values.name, 'x');
	assert.equal(planGtkProgram(['p', '-?'], {}, spec).kind, 'exit');
});

test('values, rest arguments and the GTK group', () => {
	const plan = (spec, ...args) => planGtkProgram([spec.prgname, ...args], {}, spec, at);
	assert.deepEqual(plan(manager, '-d', 'mouse', 'x').values, { version: false, dialog: 'mouse' });
	assert.deepEqual(plan(manager, '-d', 'mouse', 'x').rest, ['x']);
	// a short option takes the next argv entry, never the rest of its cluster
	assert.deepEqual(plan(manager, '-Vd', 'y').values, { version: true, dialog: 'y' });
	assert.deepEqual(plan(manager, '-Vd', 'y').rest, []);
	assert.equal(plan(manager, '-dkeyboard', 'y').stdout.split('\n')[0], 'xfce4-settings-manager: Unknown option -dkeyboard.');
	assert.equal(plan(manager, '--dialog=display', '--dialog', 'power').values.dialog, 'power');
	assert.equal(plan(xfwm4, '-s', '0x1f').values['socket-id'], 31);
	assert.equal(plan(xfwm4, '--socket-id=010').values['socket-id'], 8);
	assert.equal(plan(xfwm4, '-s', ' -7').values['socket-id'], -7);
	assert.equal(plan(tweaks, '-v').values.version, true);
	assert.deepEqual(plan(xfdesktop, '-eV').values, { version: true, 'enable-debug': true });
	assert.deepEqual(plan(about, '--version=x').values, { version: true });
	// '--' is dropped unless an argument after it starts with '-'
	assert.deepEqual(plan(about, 'a', '--', 'b').rest, ['a', 'b']);
	assert.deepEqual(plan(about, '--', '-V').rest, ['--', '-V']);
	assert.deepEqual(plan(about, '--', '-V').values, { version: false });
	assert.deepEqual(plan(about, '-', 'x').rest, ['-', 'x']);
	const gui = plan(about, '--class=Foo', '--name', 'bar', '--g-fatal-warnings');
	assert.deepEqual(gui.gtk, { className: 'Foo', name: 'bar', programClass: 'Foo', fatalWarnings: true, gdkDebug: [], gtkDebug: [], modules: [] });
	assert.equal(gui.prgname, 'bar');
	assert.equal(plan(about).gtk.programClass, 'Xfce4-about');
	assert.equal(plan(about, '--gtk-class=Foo').gtk.className, 'Foo');
	assert.equal(plan(about, '--g-class=Foo').gtk.className, 'Foo');
	assert.equal(planGtkProgram(['/usr/bin/xfce4-about'], {}, { ...about, prgname: '' }).prgname, 'xfce4-about');
});

test('parse errors use the GLib texts and each program its own format', () => {
	const about1 = message => ({ kind: 'exit', code: 1, stdout: 'xfce4-about: ' + message + '.\nType \'xfce4-about --help\' for usage information.\n', stderr: '' });
	const plan = (spec, ...args) => planGtkProgram([spec.prgname, ...args], {}, spec, at);
	assert.deepEqual(plan(about, '--bogus', '--help'), about1('Unknown option --bogus'));
	assert.deepEqual(plan(about, '-Vx'), about1('Unknown option -Vx'));
	assert.deepEqual(plan(about, '-x', '-V'), about1('Unknown option -x'));
	assert.deepEqual(plan(about, '--help-gapplication'), about1('Unknown option --help-gapplication'));
	assert.deepEqual(plan(about, '--class'), about1('Missing argument for --class'));
	assert.deepEqual(plan(about, '--display', '-V'), about1('Cannot open display: -V'));
	assert.deepEqual(plan(about, '--display=', '-V'), about1('Cannot open display: '));
	assert.deepEqual(plan(about, '--gdk-debug=x', '-V'), about1('Error parsing option --gdk-debug'));
	assert.deepEqual(plan(about, '--gdk-no-debug=bogus', '-V'), about1('Error parsing option --gdk-no-debug'));
	assert.equal(plan(about, '--gdk-debug=events,all,misc', '-V').kind, 'gui');
	assert.deepEqual(plan(manager, '-d'), { kind: 'exit', code: 1, stdout: 'xfce4-settings-manager: Missing argument for -d.\nType \'xfce4-settings-manager --help\' for usage.\n', stderr: '' });
	assert.deepEqual(plan(xfwm4, '-s', 'abc'), { kind: 'exit', code: 1, stdout: 'xfwm4: Cannot parse integer value \u201cabc\u201d for -s\nTry xfwm4 --help to see a full list of available command line options.\n', stderr: '' });
	assert.equal(plan(xfwm4, '--socket-id=08').stdout.split('\n')[0], 'xfwm4: Cannot parse integer value \u201c08\u201d for --socket-id');
	assert.equal(plan(xfwm4, '-s', '99999999999').stdout.split('\n')[0], 'xfwm4: Integer value \u201c99999999999\u201d for -s out of range');
	assert.equal(plan(xfwm4, '-ss', '1', '2').stdout.split('\n')[0], 'xfwm4: Error parsing option -s');
	assert.equal(plan(tweaks, '-V').stdout, 'xfwm4: Unknown option -V\nTry xfwm4 --help to see a full list of available command line options.\n');
	assert.deepEqual(plan(xfdesktop, '--bogus'), { kind: 'exit', code: 1, stdout: '', stderr: 'xfdesktop-settings: Unknown option --bogus.\nType \'xfdesktop-settings --help\' for usage.\n' });
	assert.deepEqual(planGtkProgram(['p', '-x'], {}, { prgname: 'p', entries: [] }), { kind: 'exit', code: 1, stdout: '', stderr: '' });
});

test('debug and module options and variables produce the wasm stderr', () => {
	const plan = (env, ...args) => planGtkProgram(['xfce4-about', ...args], env, about, at);
	assert.deepEqual(plan({}, '--gdk-debug=help', '-V'), { kind: 'exit', code: 1, stdout: 'xfce4-about: Error parsing option --gdk-debug.\nType \'xfce4-about --help\' for usage information.\n', stderr: 'Supported debug values: events misc dnd xim nograbs input cursor multihead xinerama draw eventloop frames settings opengl all help\n' });
	assert.equal(plan({}, '--gdk-debug=all', '-V').stderr, gtkMessage('Gdk', 'Trying broadway backend'));
	assert.equal(plan({ GDK_DEBUG: 'misc' }).stderr, gtkMessage('Gdk', 'Trying broadway backend'));
	assert.equal(plan({ GDK_DEBUG: 'misc' }, '--gdk-no-debug=misc').stderr, '');
	assert.deepEqual(plan({}, '--gdk-debug=events:nograbs').gtk.gdkDebug, ['events', 'nograbs']);
	assert.equal(plan({}, '--gtk-debug=bogus', '-V').stderr, '');
	assert.deepEqual(plan({ GTK_DEBUG: 'Size_Request' }, '--gtk-debug=misc').gtk.gtkDebug, ['misc', 'size-request']);
	assert.match(plan({}, '--gtk-debug=help', '-V').stderr, /^Supported debug values: misc plugsocket .* layout all help\n$/);
	assert.match(plan({ GTK_DEBUG: 'help' }, '--help').stderr, /^Supported debug values: misc /);
	const failed = name => gtkMessage('Gtk', 'Failed to load module "' + name + '": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init');
	assert.equal(plan({}, '--gtk-module=a:b', '-V').stderr, failed('a') + failed('b'));
	assert.equal(plan({}, '--gtk-module=gail:atk-bridge:', '-V').stderr, '');
	assert.equal(plan({ GTK_MODULES: 'm' }, '-V').stderr, failed('m'));
	assert.deepEqual(plan({ GTK3_MODULES: ' a ', GTK_MODULES: '~/b', HOME: '/home/u' }, '--gtk-module', 'c').gtk.modules, ['a', '/home/u/b', 'c']);
	// gtkmodules.c runs in the post-parse hook, before the display opens
	assert.equal(plan({ GDK_DEBUG: 'misc', GTK_MODULES: 'm' }, '--display', 'x').stderr, failed('m') + gtkMessage('Gdk', 'Trying broadway backend'));
	assert.deepEqual(parseDebugString('all,events', gdkDebugKeys, () => {}), gdkDebugKeys.filter(key => key !== 'events'));
});
