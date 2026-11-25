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

test('async kernel ICE RPC contract transfers streams and unregisters late listeners', async () => {
	let resolveListen;
	let accepted;
	let offCount = 0;
	const kernel = {
		listenNativeIce(path, accept) {
			assert.equal(path, '/tmp/.ICE-wasm/rpc');
			accepted = accept;
			return new Promise(resolve => { resolveListen = resolve; });
		},
	};
	const adapter = createSessionHostAdapter(kernel, {});
	let got;
	const listen = adapter.listenNativeIce('/tmp/.ICE-wasm/rpc', info => { got = info; });
	const { port1, port2 } = new MessageChannel();
	try {
		accepted({ id: 1, pid: 2, hostname: 'guest', port: port2 });
		assert.equal(got.port, port2);
		resolveListen(() => offCount++);
		const off = await listen;
		off();
		off();
		assert.equal(offCount, 1);
		const late = adapter.listenNativeIce('/tmp/.ICE-wasm/rpc', () => {});
		adapter.dispose();
		resolveListen(() => offCount++);
		await assert.rejects(late, /disposed/);
		assert.equal(offCount, 2);
	} finally { adapter.dispose(); port1.close(); port2.close(); }
});
