import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFailsafe } from '../xfsm-failsafe.ts';
import { XfsmStartup } from '../xfsm-startup.ts';
import { XfsmManager, ManagerState } from '../xfsm-manager.ts';

const channel = values => ({ async getProperty(key, fallback) { return values[key] ?? fallback; } });
const settings = {
	'/general/FailsafeSessionName': 'vibeOS',
	'/sessions/vibeOS/IsFailsafe': true,
	'/sessions/vibeOS/Count': 3,
	'/sessions/vibeOS/Client0_Command': ['xfdesktop'],
	'/sessions/vibeOS/Client0_Priority': 35,
	'/sessions/vibeOS/Client1_Command': ['Thunar', '--daemon'],
	'/sessions/vibeOS/Client1_Priority': 30,
	'/sessions/vibeOS/Client2_Command': ['xfce4-panel'],
	'/sessions/vibeOS/Client2_Priority': 25,
};
test('failsafe reads real configuration shape and sorts launch priority', async () => {
	const clients = await loadFailsafe(channel(settings), 'vibeos', 1);
	assert.deepEqual(clients.map(p => p.getStrv('RestartCommand')), [['xfce4-panel'], ['Thunar', '--daemon'], ['xfdesktop']]);
	assert.equal(new Set(clients.map(p => p.clientId)).size, 3);
	assert.equal(clients[0].hostname, 'vibeos');
	await assert.rejects(loadFailsafe(channel({}), 'vibeos', 1), /Unable to determine failsafe/);
	await assert.rejects(loadFailsafe(channel({...settings, '/sessions/vibeOS/IsFailsafe': false}), 'vibeos', 1), /not marked/);
	await assert.rejects(loadFailsafe(channel({...settings, '/sessions/vibeOS/Count': 0}), 'vibeos', 1), /empty/);
});

test('failsafe launches next priority after registration with a new ID', async () => {
	const calls = [];
	const manager = new XfsmManager({ pid: 1, clientRegistered: client => startup.registered(client.properties) });
	const startup = new XfsmStartup(manager, {
		env: {}, processes: { list: async () => [] },
		launcher: { spawn: async argv => {
			calls.push(argv[0]);
			const client = manager.newClient({send() {}, close() {}});
			assert.ok(manager.registerClient(client, 'vibeos'));
			return 100 + calls.length;
		} },
	});
	manager.pendingProperties.push(...await loadFailsafe(channel(settings), 'vibeos', 1));
	const ids = manager.pendingProperties.map(p => p.clientId);
	try {
		await startup.restore(undefined, true);
		assert.deepEqual(calls, ['xfce4-panel', 'Thunar', 'xfdesktop']);
		assert.equal(manager.state, ManagerState.Idle);
		assert.ok(manager.runningClients.every(c => !ids.includes(c.id)));
		assert.equal(manager.startingProperties.length, 0);
	} finally { startup.dispose(); manager.dispose(); }
});
