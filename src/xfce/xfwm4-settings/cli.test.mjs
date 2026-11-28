import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planXfwm4Program, programs, gtkProgramHelp, gLog, runSettingsProgram} from './cli.ts';

const try_ = 'Try xfwm4 --help to see a full list of available command line options.\n';
const plan = (name, args, display = true) => planXfwm4Program([name, ...args], programs[name], display);

// The xfce4-about help bytes captured from the wasm build
// (claude/infallible-hamilton-a3a712 src/xfce/about/cli.ts): the same
// goption.c layout with one main entry and no parameter string.
test('help layout reproduces the captured xfce4-about texts', () => {
	const about = {prgname: 'xfce4-about', entries: [{long: 'version', short: 'V', arg: 'none', description: 'Version information'}]};
	const usage = 'Usage:\n  xfce4-about [OPTION…]\n\n';
	const helpOptions = 'Help Options:\n  -h, --help               Show help options\n  --help-all               Show all help options\n  --help-gtk               Show GTK+ Options\n\n';
	const appOptions = 'Application Options:\n  -V, --version            Version information\n  --display=DISPLAY        X display to use\n\n';
	const gtkOptions = display => 'GTK+ Options\n  --class=CLASS            Program class as used by the window manager\n  --name=NAME              Program name as used by the window manager\n'
		+ (display ? '  --display=DISPLAY        X display to use\n' : '')
		+ '  --gdk-debug=FLAGS        GDK debugging flags to set\n  --gdk-no-debug=FLAGS     GDK debugging flags to unset\n  --gtk-module=MODULES     Load additional GTK+ modules\n  --g-fatal-warnings       Make all warnings fatal\n  --gtk-debug=FLAGS        GTK+ debugging flags to set\n  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset\n\n';
	assert.equal(gtkProgramHelp(about, 'main'), usage + helpOptions + appOptions);
	assert.equal(gtkProgramHelp(about, 'all'), usage + helpOptions + gtkOptions(false) + appOptions);
	assert.equal(gtkProgramHelp(about, 'gtk'), usage + gtkOptions(true));
});

test('help of the three programs: "." parameter string and their own entries', () => {
	const help = plan('xfwm4-tweaks-settings', ['--help']);
	assert.equal(help.code, 0);
	assert.match(help.stdout, /^Usage:\n  xfwm4-tweaks-settings \[OPTION…\] \.\n\n/);
	assert.match(help.stdout, /\n  -s, --socket-id=SOCKET ID     Session manager socket\n  -v, --version                 Version information\n/);
	assert.match(plan('xfwm4-settings', ['-h']).stdout, /-V, --version {17}Version information\n/);
	assert.match(plan('xfwm4-workspace-settings', ['-?']).stdout, /Settings manager socket/);
	assert.match(plan('xfwm4-settings', ['--name=other', '--help-all']).stdout, /^Usage:\n  other /);
	assert.match(plan('xfwm4-settings', ['--help-gtk']).stdout, /^Usage:[^]*\n\nGTK\+ Options\n/);
});

test('version flags: -V in xfwm4-settings and workspaces, -v in tweaks', () => {
	assert.equal(plan('xfwm4-settings', ['-V']).version, true);
	assert.equal(plan('xfwm4-workspace-settings', ['--version']).version, true);
	assert.equal(plan('xfwm4-tweaks-settings', ['-v']).version, true);
	assert.deepEqual(plan('xfwm4-tweaks-settings', ['-V']), {kind: 'exit', code: 1, stdout: 'xfwm4: Unknown option -V\n' + try_, stderr: ''});
	assert.equal(plan('xfwm4-settings', ['-v']).stdout, 'xfwm4: Unknown option -v\n' + try_);
});

test('option errors print the GError message on stdout with exit 1', () => {
	const error = (args, message, name = 'xfwm4-settings') => assert.deepEqual(plan(name, args), {kind: 'exit', code: 1, stdout: 'xfwm4: ' + message + '\n' + try_, stderr: ''});
	error(['--socket-id'], 'Missing argument for --socket-id');
	error(['-s'], 'Missing argument for -s');
	error(['--socket-id=abc'], 'Cannot parse integer value “abc” for --socket-id');
	error(['-s', ''], 'Cannot parse integer value “” for -s');
	error(['--socket-id', '2147483648'], 'Integer value “2147483648” for --socket-id out of range');
	error(['--bogus'], 'Unknown option --bogus');
	error(['-s5', '1'], 'Unknown option -s5');
	error(['-ss', '1', '2'], 'Error parsing option -s');
	error(['--gdk-debug=nonsense'], 'Error parsing option --gdk-debug');
	error(['--display=:1'], 'Cannot open display: :1');
	assert.equal(plan('xfwm4-settings', [], false).stdout, 'xfwm4: Cannot open display: \n' + try_);
	assert.equal(plan('xfwm4-settings', ['--socket-id', ' 0x1F']).socketId, 31);
	assert.equal(plan('xfwm4-settings', ['-s', '-010']).socketId, -8);
	assert.equal(plan('xfwm4-settings', ['--gtk-class=X', '--g-fatal-warnings', 'extra', '--', '--bogus']).fatalWarnings, true);
	assert.equal(plan('xfwm4-settings', ['--gdk-debug=help']).stderr.startsWith('Supported debug values: events'), true);
});

test('GLib log lines: no domain prints "** ", colors on a tty', () => {
	const now = new Date(2026, 10, 28, 9, 5, 7, 42);
	assert.equal(gLog('ERROR', '', 'xfwm4-settings', 12, 'Failed', false, now), '\n** (xfwm4-settings:12): ERROR **: 09:05:07.042: Failed\n');
	assert.equal(gLog('WARNING', 'xfconf', 'p', 3, 'm', true, now), '\n(p:3): xfconf-\x1b[1;33mWARNING\x1b[0m **: \x1b[34m09:05:07.042\x1b[0m: m\n');
});

function invocation(argv, env = {}) {
	const out = [], err = [], handlers = [];
	const controller = new AbortController();
	return {
		io: {pid: 7, argv, cwd: '/', env, stdin: [], signal: controller.signal, isatty: () => false, terminalSize: () => undefined,
			stdout: async bytes => { out.push(new TextDecoder().decode(bytes)); },
			stderr: async bytes => { err.push(new TextDecoder().decode(bytes)); },
			onSignal: handler => { handlers.push(handler); return () => {}; }},
		out, err, signal: number => handlers.forEach(handler => handler(number)),
	};
}
function host() {
	const state = {opened: undefined, sent: [], closed: false, onClose: undefined};
	return {state, view: {
		open: async (options, receive, onClose) => { state.opened = options; state.receive = receive; state.onClose = onClose; },
		send: (type, payload) => state.sent.push([type, payload]),
		close: async () => { state.closed = true; },
	}};
}
const services = {
	icons: {lookup: async name => ({url: 'icon:' + name})},
	xfconf: {channel: () => ({getProperty: async () => true})},
};

test('main: version, display and xfconf failure paths', async () => {
	const version = invocation(['/usr/bin/xfwm4-tweaks-settings', '-v']);
	assert.deepEqual(await runSettingsProgram(version.io, services, host().view, assert.fail), {code: 0});
	assert.deepEqual(version.out, ['xfwm4 4.20.0\n']);
	const headless = invocation(['xfwm4-settings']);
	assert.deepEqual(await runSettingsProgram(headless.io, services, undefined, assert.fail), {code: 1});
	const noBus = {DBUS_SESSION_BUS_ADDRESS: ''};
	const settings = invocation(['xfwm4-settings'], noBus);
	assert.deepEqual(await runSettingsProgram(settings.io, services, host().view, assert.fail), {signal: 5});
	assert.match(settings.err.join(''), /^\n\*\* \(xfwm4-settings:7\): ERROR \*\*: [0-9:.]+: Failed to initialize xfconf\. Reason: The given address is empty\n$/);
	const workspaces = invocation(['xfwm4-workspace-settings'], noBus);
	assert.deepEqual(await runSettingsProgram(workspaces.io, services, host().view, assert.fail), {code: 1});
	assert.match(workspaces.err.join(''), /CRITICAL \*\*: [0-9:.]+: Failed to contact xfconfd: The given address is empty\n$/);
});

test('main: tweaks ignores xfconf_init; the window is the process view and close exits 0', async () => {
	const run = invocation(['xfwm4-tweaks-settings', '--socket-id=4'], {DBUS_SESSION_BUS_ADDRESS: ''});
	const {state, view} = host();
	const received = [];
	let disposed = false;
	const result = runSettingsProgram(run.io, services, view, async (context, dialog, process) => {
		assert.equal(dialog, 'xfwm4-tweaks-settings');
		process.warn('xfconf', 'late');
		return {receive: message => { received.push(message); }, dispose: () => { disposed = true; }};
	});
	while (!state.onClose) await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(state.opened, {title: 'Window Manager Tweaks', iconName: 'org.xfce.xfwm4-tweaks', height: 480, position: 'center', decorated: false});
	assert.deepEqual(state.sent[0], ['dialog', {dialog: 'xfwm4-tweaks-settings', chrome: {title: 'Window Manager Tweaks', useHeader: true,
		icons: {'help-browser-symbolic': 'icon:help-browser-symbolic', 'window-close-symbolic': 'icon:window-close-symbolic'}}}]);
	await state.receive({type: 'set', payload: {key: 'snap_resist', value: true}});
	state.onClose();
	assert.deepEqual(await result, {code: 0});
	assert.deepEqual(received, [{type: 'set', payload: {key: 'snap_resist', value: true}}]);
	assert.equal(disposed, true);
	assert.equal(state.closed, true);
	assert.match(run.err.join(''), /xfconf-WARNING \*\*: [0-9:.]+: late\n$/);
});

test('main: a terminating signal ends the process with that signal', async () => {
	const run = invocation(['xfwm4-workspace-settings']);
	const {state, view} = host();
	const quiet = {...services, xfconf: {channel: () => ({getProperty: async () => undefined})}};
	const result = runSettingsProgram(run.io, quiet, view, async () => ({receive() {}}));
	while (!state.onClose) await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(state.opened, {title: 'Workspaces', iconName: 'org.xfce.workspaces'});
	await new Promise(resolve => setTimeout(resolve, 0));
	run.signal(15);
	assert.deepEqual(await result, {signal: 15});
});
