import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGdkDebug, gdkDebugFlags, gdkTryingBackend } from '../gdk-debug.ts';
import { parseManagerOptions } from '../xfsm-main.ts';
import { runLogoutCommand } from '../xfce4-session-logout.ts';

const quiet = () => {};
const time = /^Gdk-Message: \d\d:\d\d:\d\d\.\d{3}: Trying broadway backend\n$/;

test('g_parse_debug_string semantics over the GDK keys', () => {
	assert.deepEqual([...parseGdkDebug('misc', quiet)], ['misc']);
	assert.deepEqual([...parseGdkDebug('MISC,events', quiet)].sort(), ['events', 'misc']);
	assert.equal(parseGdkDebug('all', quiet).size, 14);
	assert.equal(parseGdkDebug('all:misc', quiet).has('misc'), false);
	assert.equal(parseGdkDebug('mis', quiet).size, 0);
	let help = '';
	assert.equal(parseGdkDebug('help', text => { help += text; }).size, 0);
	assert.equal(help, 'Supported debug values: events misc dnd xim nograbs input cursor multihead xinerama draw eventloop frames settings opengl all help\n');
	assert.deepEqual(gdkDebugFlags({}, [['gdk-debug', 'bogus']], quiet).error, 'Error parsing option --gdk-debug');
	assert.equal(gdkDebugFlags({ GDK_DEBUG: 'all' }, [['gdk-no-debug', 'misc']], quiet).flags.has('misc'), false);
	assert.match(gdkTryingBackend(), time);
});

test('xfce4-session notes the backend before the display and version', () => {
	const version = parseManagerOptions(['xfce4-session', '--gdk-debug', 'all', '-V']);
	assert.equal(version.code, 0);
	assert.match(version.stderr, time);
	const display = parseManagerOptions(['xfce4-session', '--gdk-debug=misc', '--display=:9', '-V']);
	assert.match(display.stderr, /^Gdk-Message: .*Trying broadway backend\nGdk-Message: .*: Unable to init Broadway server: Unable to create socket: Address family not supported by protocol\n\nxfce4-session: Cannot open display: :9\./);
	assert.equal(parseManagerOptions(['xfce4-session', '--gdk-debug', 'all', '--gdk-no-debug', 'misc', '-V']).stderr, undefined);
	assert.match(parseManagerOptions(['xfce4-session', '-V'], { GDK_DEBUG: 'misc' }).stderr, time);
	assert.equal(parseManagerOptions(['xfce4-session', '--gdk-debug', 'bogus', '-V']).stderr, "xfce4-session: Error parsing option --gdk-debug.\nType 'xfce4-session --help' for usage.\n");
	assert.equal(parseManagerOptions(['xfce4-session', '--gdk-debug', 'all', '--help']).stderr, undefined);
});

test('xfce4-session-logout notes the backend only after a clean parse', async () => {
	const run = async argv => {
		const out = [], err = [];
		const code = await runLogoutCommand({ argv: ['xfce4-session-logout', ...argv], env: {}, cwd: '/', stdin: async () => new Uint8Array(), stdout: b => out.push(new TextDecoder().decode(b)), stderr: b => err.push(new TextDecoder().decode(b)), isatty: () => false }, { bus: { call: async () => [] } });
		return { code, stdout: out.join(''), stderr: err.join('') };
	};
	const all = await run(['--gdk-debug', 'all', '-V']);
	assert.equal(all.code, 0);
	assert.match(all.stderr, time);
	assert.match(all.stdout, /^xfce4-session 4\.21\.2/);
	assert.equal((await run(['--gdk-debug', 'bogus', '-V'])).stderr, '');
	assert.equal((await run(['--gdk-debug', 'all', '--bogus', '-V'])).stderr, '');
	assert.equal((await run(['-V'])).stderr, '');
});
