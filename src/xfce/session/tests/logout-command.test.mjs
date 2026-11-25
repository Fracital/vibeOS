import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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

test('help bytes agree with upstream installed GOption parser', {skip: !existsSync('/usr/bin/xfce4-session-logout')}, async () => {
	const { spawnSync } = await import('node:child_process');
	for (const flag of ['--help','--help-all','--help-gtk']) {
		const native = spawnSync('/usr/bin/xfce4-session-logout',[flag],{env:{...process.env,LC_ALL:'C.UTF-8'}});
		assert.equal(native.status,0);
		const f = fixture([flag]);
		assert.equal(await runLogoutCommand(f.io,f.services),0);
		assert.equal(f.stdout.join(''),native.stdout.toString());
	}
});
