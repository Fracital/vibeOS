import test from 'node:test';
import assert from 'node:assert/strict';
import { logoutModel, createWorker } from '../xfsm-logout-dialog.worker.ts';

function setup() {
	const events = [];
	const calls = [];
	const services = {
		env: { USER: 'guest', REALNAME: 'Unknown' },
		xfconf: { channel: name => {
			assert.equal(name, 'xfce4-session');
			return { getProperty: async (path, fallback) => path === '/shutdown/DefaultAction' ? 'restart' : fallback };
		} },
		icons: { lookup: async name => name.startsWith('system-') ? { url: 'icon:' + name } : undefined },
		session: {
			capabilities: async () => ({ logout: true, restart: true, shutdown: false, suspend: false, hibernate: true, 'switch-user': false, lock: true }),
			invoke: async action => { calls.push(action); if (action === 'restart') throw new Error('denied'); },
		},
	};
	return { services, calls, events, context: { services, send: (type, payload) => events.push({ type, payload }) } };
}

test('logout model preserves upstream row order, capabilities and icon fallback', async () => {
	const { services } = setup();
	const model = await logoutModel(services);
	assert.equal(model.title, 'Log out guest');
	assert.equal(model.focus, 'restart');
	assert.deepEqual(model.rows.map(row => row.map(button => [button.action, button.enabled])), [
		[['logout', true], ['restart', true], ['shutdown', false]], [['hibernate', true]],
	]);
	assert.equal(model.rows[0][0].src, 'icon:system-log-out');
});

test('worker rejects disabled actions, closes before action and requires a new dialog after failure', async () => {
	const { context, calls, events } = setup();
	const worker = createWorker(context);
	await worker.receive({ type: 'ready' });
	await worker.receive({ type: 'choose', payload: 'shutdown' });
	await worker.receive({ type: 'choose', payload: 'restart' });
	assert.equal(events.at(-1).type, 'error');
	await worker.receive({ type: 'choose', payload: 'logout' });
	assert.deepEqual(calls,['restart']);
	await worker.receive({type:'ready'});
	await worker.receive({ type: 'choose', payload: 'logout' });
	assert.equal(events.at(-1).type, 'close');
	assert.deepEqual(calls, ['restart', 'logout']);
	worker.dispose();
	await worker.receive({ type: 'choose', payload: 'logout' });
	assert.deepEqual(calls, ['restart', 'logout']);
});

test('real name comes from guest passwd, not the host or environment', async () => {
	const { services } = setup();
	services.fs = { readFile: async path => {
		assert.equal(path, '/etc/passwd');
		return new TextEncoder().encode('root:x:0:0:root:/root:/bin/sh\nguest:x:1000:1000:vibeOS User,Room:/home/guest:/bin/sh\n');
	} };
	assert.equal((await logoutModel(services)).title, 'Log out vibeOS User');
});
