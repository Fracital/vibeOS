import test from 'node:test';
import assert from 'node:assert/strict';
import { runLogoutCommand } from '../xfce4-session-logout.ts';
function fixture(argv) {
	const calls = [], stdout = [], stderr = [];
	return { calls, stdout, stderr, io: { argv: ['xfce4-session-logout', ...argv], env: {}, cwd: '/', stdin: async () => new Uint8Array(), isatty: () => false,
		stdout: bytes => stdout.push(new TextDecoder().decode(bytes)), stderr: bytes => stderr.push(new TextDecoder().decode(bytes)) },
		services: { bus: { call: async (...args) => { calls.push(args); return []; } } } };
}
test('logout command preserves option priority and fast flag', async () => {
	for (const [argv, member, sig, args] of [
		[[], 'Logout', 'bb', [true,true]], [['-lf'], 'Logout','bb',[false,false]],
		[['--logout','-r','-h','--fast'],'Shutdown','b',[false]],
		[['-r'],'Restart','b',[true]], [['-s'],'Suspend','',[]],
		[['-i'],'Hibernate','',[]], [['-b'],'HybridSleep','',[]], [['-u'],'SwitchUser','',[]],
	]) {
		const f = fixture(argv);
		assert.equal(await runLogoutCommand(f.io,f.services), 0);
		assert.deepEqual(f.calls, [['org.xfce.SessionManager','/org/xfce/SessionManager','org.xfce.Session.Manager',member,sig,args]]);
	}
});
test('version and help do not open the D-Bus connection', async () => {
	for (const argv of [['--version'],['--help']]) {
		const f = fixture(argv);
		assert.equal(await runLogoutCommand(f.io,f.services),0);
		assert.match(f.stdout.join(''), /xfce4-session/);
		assert.equal(f.calls.length,0);
	}
});
test('logout propagates D-Bus error as process exit 1', async () => {
	const f = fixture(['-l']);
	f.services.bus.call = async () => { throw Error('no owner'); };
	assert.equal(await runLogoutCommand(f.io,f.services),1);
	assert.match(f.stderr.join(''), /Received error while trying to log out \(no owner\)/);
});

// Recorded from the wasm xfce4-session-logout on 2026-11-27
// (src/xfce/session/tests/differential-browser.mjs); its GTK carries the
// debug option group. The page joins output chunks without the final newline.
const wasmHelp = {
	'--help': [
		'Usage:',
		'  xfce4-session-logout [OPTION\u2026]',
		'',
		'Help Options:',
		'  -?, --help               Show help options',
		'  --help-all               Show all help options',
		'  --help-gtk               Show GTK+ Options',
		'',
		'Application Options:',
		'  -l, --logout             Log out without displaying the logout dialog',
		'  -h, --halt               Halt without displaying the logout dialog',
		'  -r, --reboot             Reboot without displaying the logout dialog',
		'  -s, --suspend            Suspend without displaying the logout dialog',
		'  -i, --hibernate          Hibernate without displaying the logout dialog',
		'  -b, --hybrid-sleep       Hybrid Sleep without displaying the logout dialog',
		'  -u, --switch-user        Switch user without displaying the logout dialog',
		'  -f, --fast               Log out quickly; don\'t save the session',
		'  -V, --version            Print version information and exit',
		'  --display=DISPLAY        X display to use',
		'',
	].join('\n'),
	'--help-all': [
		'Usage:',
		'  xfce4-session-logout [OPTION\u2026]',
		'',
		'Help Options:',
		'  -?, --help               Show help options',
		'  --help-all               Show all help options',
		'  --help-gtk               Show GTK+ Options',
		'',
		'GTK+ Options',
		'  --class=CLASS            Program class as used by the window manager',
		'  --name=NAME              Program name as used by the window manager',
		'  --gdk-debug=FLAGS        GDK debugging flags to set',
		'  --gdk-no-debug=FLAGS     GDK debugging flags to unset',
		'  --gtk-module=MODULES     Load additional GTK+ modules',
		'  --g-fatal-warnings       Make all warnings fatal',
		'  --gtk-debug=FLAGS        GTK+ debugging flags to set',
		'  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset',
		'',
		'Application Options:',
		'  -l, --logout             Log out without displaying the logout dialog',
		'  -h, --halt               Halt without displaying the logout dialog',
		'  -r, --reboot             Reboot without displaying the logout dialog',
		'  -s, --suspend            Suspend without displaying the logout dialog',
		'  -i, --hibernate          Hibernate without displaying the logout dialog',
		'  -b, --hybrid-sleep       Hybrid Sleep without displaying the logout dialog',
		'  -u, --switch-user        Switch user without displaying the logout dialog',
		'  -f, --fast               Log out quickly; don\'t save the session',
		'  -V, --version            Print version information and exit',
		'  --display=DISPLAY        X display to use',
		'',
	].join('\n'),
	'--help-gtk': [
		'Usage:',
		'  xfce4-session-logout [OPTION\u2026]',
		'',
		'GTK+ Options',
		'  --class=CLASS            Program class as used by the window manager',
		'  --name=NAME              Program name as used by the window manager',
		'  --display=DISPLAY        X display to use',
		'  --gdk-debug=FLAGS        GDK debugging flags to set',
		'  --gdk-no-debug=FLAGS     GDK debugging flags to unset',
		'  --gtk-module=MODULES     Load additional GTK+ modules',
		'  --g-fatal-warnings       Make all warnings fatal',
		'  --gtk-debug=FLAGS        GTK+ debugging flags to set',
		'  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset',
		'',
	].join('\n'),
};
test('help bytes agree with the wasm build', async () => {
	for (const [flag, text] of Object.entries(wasmHelp)) {
		const f = fixture([flag]);
		assert.equal(await runLogoutCommand(f.io,f.services),0);
		assert.equal(f.stdout.join('').replace(/\n+$/, ''), text.replace(/\n+$/, ''), flag);
	}
});
