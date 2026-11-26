// The real unchanged wasm xfconfd is started only by a D-Bus method call.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Session } from './dbus-wasm-scenario.mjs';
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { DBusClient } from './dbus-js-client.mjs';

const base = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '../../../.parity/dbus-wasm/www') + '/');
const temp = mkdtempSync(join(tmpdir(), 'vibeos-activation-'));
const session = new Session({ base, persist: { mount: '/home/xfce/.config', nodeDir: temp } });
const service = 'org.xfce.Xfconf';
let proc, launches = 0;
const daemon = new GDBusDaemon({
	services: [[service, ['xfconfd']]],
	onActivate: async ({ name, id, argv }) => {
		try {
			launches++;
			proc = await session.start(argv[0], argv.slice(1), { persist: session.persist });
			daemon.activationFailed(name, id, 'xfconfd exited ' + await proc.exited);
		} catch(error) { daemon.activationFailed(name, id, String(error)); }
	}
});
session.router.registerBus('session', port => daemon.accept(port));
const peer = await DBusClient.connect(session.router);
try {
	assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [false]);
	const call = (member, signature, values) => peer.call({
		destination: service, path: '/org/xfce/Xfconf', interface: service,
		member, signature, values,
	});
	await call('SetProperty', 'ssv', ['vibeos-activation', '/value', { signature: 's', value: 'activated' }]);
	assert.deepEqual(await call('GetProperty', 'ss', ['vibeos-activation', '/value']), [{ signature: 's', value: 'activated' }]);
	assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [true]);
	assert.equal(launches, 1);
	console.log('PASS real wasm xfconfd auto-start: missing owner, first SetProperty delivered, read back, one launch');
} finally {
	peer.close();
	if(proc) { proc.raise(15); await proc.exited; }
	daemon.close();
	rmSync(temp, { recursive: true, force: true });
}
process.exit(0);
