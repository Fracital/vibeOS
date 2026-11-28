import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfigArgs, configCli } from './cli.ts';

test('command line follows gtk_init_with_args and main () of the wasm build', async () => {
	assert.deepEqual(parseConfigArgs(['xfce4-notifyd-config']), { kind: 'gui', socketId: 0 });
	assert.deepEqual(parseConfigArgs(['/usr/bin/xfce4-notifyd-config', '-s', '0x10', '--display=:0', 'extra']), { kind: 'gui', socketId: 16 });
	assert.deepEqual(parseConfigArgs(['xfce4-notifyd-config', '--socket-id=017', '--g-fatal-warnings', '--', '--bogus']), { kind: 'gui', socketId: 15 });
	const version = parseConfigArgs(['xfce4-notifyd-config', '-V']);
	assert.equal(version.code, 0);
	assert.equal(version.stdout.split('\n')[0], 'xfce4-notifyd-config 0.9.7-UNKNOWN');
	assert.match(version.stdout, /Steinbei\u00df <simon@xfce\.org>\nReleased under the terms of the GNU General Public License, version 2\nPlease report bugs to https:\/\/gitlab\.xfce\.org\/apps\/xfce4-notifyd\/-\/issues\.\n$/);
	const help = parseConfigArgs(['/usr/bin/xfce4-notifyd-config', '--version', '-?']);
	// print_entry pads each entry to max_length + 4 = 31 columns, then one space.
	const row = (left, text) => left + ' '.repeat(32 - left.length) + text + '\n';
	assert.equal(help.stdout, 'Usage:\n  xfce4-notifyd-config [OPTION\u2026]\n\nHelp Options:\n' +
		row('  -h, --help', 'Show help options') + row('  --help-all', 'Show all help options') + row('  --help-gtk', 'Show GTK+ Options') +
		'\nApplication Options:\n' + row('  -V, --version', 'Display version information') +
		row('  -s, --socket-id=SOCKET_ID', 'Settings manager socket') + row('  --display=DISPLAY', 'X display to use') + '\n');
	assert.equal(row('  -s, --socket-id=SOCKET_ID', 'x'), '  -s, --socket-id=SOCKET_ID     x\n');
	assert.match(parseConfigArgs(['x', '--help-gtk']).stdout, /\n\nGTK\+ Options\n  --class=CLASS {17}Program class/);
	assert.ok(!parseConfigArgs(['x', '--help-gtk']).stdout.includes('Help Options'));
	assert.deepEqual(parseConfigArgs(['xfce4-notifyd-config', '--bogus', '--help']), { kind: 'output', stdout: '', code: 1,
		stderr: "xfce4-notifyd-config: Unknown option --bogus.\nType 'xfce4-notifyd-config --help' for usage.\n" });
	assert.match(parseConfigArgs(['x', '-Vx']).stderr, /^xfce4-notifyd-config: Unknown option -x\./);
	assert.match(parseConfigArgs(['x', '-s']).stderr, /Missing argument for -s\./);
	assert.match(parseConfigArgs(['x', '--socket-id', '12a']).stderr, /Cannot parse integer value \u201c12a\u201d for --socket-id\./);
	assert.match(parseConfigArgs(['x', '-s', '4294967296']).stderr, /Integer value \u201c4294967296\u201d for -s out of range\.\./);
	assert.match(parseConfigArgs(['x', '--version=1']).stderr, /Unknown option --version=1/);
	const out = [];
	assert.deepEqual(await configCli.run({ argv: ['xfce4-notifyd-config', '--version'], stdout: async b => out.push(b), stderr: async () => {} }), { code: 0 });
	assert.equal(configCli.matches(['xfce4-notifyd-config']), false);
	assert.ok(new TextDecoder().decode(out[0]).startsWith('xfce4-notifyd-config 0.9.7-UNKNOWN\n'));
});
