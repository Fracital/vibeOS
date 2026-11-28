import test from 'node:test';
import assert from 'node:assert/strict';
import { planAbout, aboutVersion, aboutHelp } from '../cli.ts';

const at = () => new Date(2026, 10, 27, 20, 6, 43, 514);
const plan = (...args) => planAbout(['xfce4-about', ...args], {}, at);
const failure = message => ({ kind: 'exit', code: 1, stdout: 'xfce4-about: ' + message + '.\nType \'xfce4-about --help\' for usage information.\n', stderr: '' });
const gtkMessage = (domain, text) => domain + '-\x1b[1;32mMessage\x1b[0m: \x1b[34m20:06:43.514\x1b[0m: ' + text + '\n';

test('version, help and GUI plans follow GOption order', () => {
	assert.deepEqual(plan('-V'), { kind: 'exit', code: 0, stdout: aboutVersion, stderr: '' });
	assert.deepEqual(plan('--version=x'), { kind: 'exit', code: 0, stdout: aboutVersion, stderr: '' });
	for (const args of [['-h'], ['-?'], ['--help'], ['-Vh'], ['-hV'], ['--help', '--bogus']]) assert.equal(plan(...args).stdout, aboutHelp.main);
	assert.equal(plan('--help-all').stdout, aboutHelp.all);
	assert.equal(plan('--help-gtk').stdout, aboutHelp.gtk);
	assert.equal(plan('--', '-V').kind, 'gui');
	assert.equal(plan('extra').kind, 'gui');
	assert.equal(plan('-V', '--').stdout, aboutVersion);
	assert.deepEqual(plan('--class=Foo', '--name', 'bar').options, { version: false, fatalWarnings: false, className: 'Foo', name: 'bar' });
	assert.equal(plan('--gtk-class=Foo').options.className, 'Foo');
	assert.equal(plan('--g-fatal-warnings').options.fatalWarnings, true);
});

test('errors match the wasm GLib and GTK messages', () => {
	assert.deepEqual(plan('--bogus', '--help'), failure('Unknown option --bogus'));
	assert.deepEqual(plan('-Vx'), failure('Unknown option -Vx'));
	assert.deepEqual(plan('-x', '-V'), failure('Unknown option -x'));
	assert.deepEqual(plan('--help-gapplication'), failure('Unknown option --help-gapplication'));
	assert.deepEqual(plan('--class'), failure('Missing argument for --class'));
	assert.deepEqual(plan('--display', '-V'), failure('Cannot open display: -V'));
	assert.deepEqual(plan('--display=', '-V'), failure('Cannot open display: '));
	assert.deepEqual(plan('--gdk-debug=x', '-V'), failure('Error parsing option --gdk-debug'));
	assert.deepEqual(plan('--gdk-no-debug=bogus', '-V'), failure('Error parsing option --gdk-no-debug'));
	assert.deepEqual(plan('--gdk-debug=events,all,misc', '-V').stdout, aboutVersion);
});

test('debug and module options produce the wasm stderr', () => {
	assert.deepEqual(plan('--gdk-debug=help', '-V'), { ...failure('Error parsing option --gdk-debug'), stderr: 'Supported debug values: events misc dnd xim nograbs input cursor multihead xinerama draw eventloop frames settings opengl all help\n' });
	assert.equal(plan('--gdk-debug=all', '-V').stderr, gtkMessage('Gdk', 'Trying broadway backend'));
	assert.equal(planAbout(['xfce4-about', '--gdk-debug=misc', '-V'], {}, at, false).stderr, 'Gdk-Message: 20:06:43.514: Trying broadway backend\n');
	assert.equal(plan('--gdk-debug=events:nograbs', '-V').stderr, '');
	assert.equal(plan('--gtk-debug=bogus', '-V').stderr, '');
	assert.match(plan('--gtk-debug=help', '-V').stderr, /^Supported debug values: misc plugsocket .* layout all help\n$/);
	assert.equal(plan('--gtk-module=a:b', '-V').stderr, ['a', 'b'].map(name => gtkMessage('Gtk', 'Failed to load module "' + name + '": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init')).join(''));
	assert.equal(plan('--gtk-module=gail:atk-bridge:', '-V').stderr, '');
	assert.equal(planAbout(['xfce4-about', '-V'], { GTK_MODULES: 'xfsettingsd-gtk-settings-sync' }, at).stderr, '');
	assert.equal(planAbout(['xfce4-about', '-V'], { GTK_MODULES: 'm' }, at).stderr, gtkMessage('Gtk', 'Failed to load module "m": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init'));
});
