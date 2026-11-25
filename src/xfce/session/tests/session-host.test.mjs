import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionHostAdapter } from '../session-host.ts';
import { ProcKernel } from '../../../../wasm/xfce/session-wasm/www/proc-kernel.mjs';

test('page adapter installs the real spawn environment and forwards native ICE', async () => {
	const env = { HOME: '/home/user', ICEAUTHORITY: '/old' };
	const kernel = Object.assign(Object.create(ProcKernel.prototype), {
		iceListeners: new Map(), iceConns: new Map(), procs: new Map(),
		uname: { nodename: 'vibeos' }, log() {}, frame() {},
	});
	const adapter = createSessionHostAdapter(kernel, env);
	const path = '/tmp/.ICE-wasm/session';
	let connection;
	try {
		await adapter.listenNativeIce(path, info => { connection = info; });
		const undo = await adapter.installSessionEnvironment({ SESSION_MANAGER: 'wasm/emscripten:' + path, ICEAUTHORITY: '/tmp/.ICEauthority-session' });
		assert.equal(env.SESSION_MANAGER, 'wasm/emscripten:' + path);
		assert.equal(env.ICEAUTHORITY, '/tmp/.ICEauthority-session');
		await assert.rejects(adapter.installSessionEnvironment({ SESSION_MANAGER: env.SESSION_MANAGER, ICEAUTHORITY: env.ICEAUTHORITY }), /already installed/);
		kernel.iceConnect({ pid: 123 }, { path, id: 17, fd: 4 });
		assert.equal(connection.pid, 123);
		assert.ok(connection.port instanceof MessagePort);
		undo();
		assert.deepEqual(env, { HOME: '/home/user', ICEAUTHORITY: '/old' });
	} finally {
		adapter.dispose();
		connection?.port.close();
	}
	assert.equal(kernel.iceListeners.size, 0);
	assert.equal(kernel.iceConns.size, 0);
});
