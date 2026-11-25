import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmManager, ManagerState } from '../xfsm-manager.ts';
import { XfsmStartup } from '../xfsm-startup.ts';
import { XfsmProperties } from '../xfsm-properties.ts';

test('saved clients relaunch in priority groups and reuse their IDs', async () => {
	const calls = [];
	const manager = new XfsmManager({ pid: 1, clientRegistered: client => startup.registered(client.properties) });
	const startup = new XfsmStartup(manager, {
		env: { HOME: '/home/guest' },
		processes: { list: async () => [] },
		launcher: { spawn: async argv => {
			calls.push(argv);
			const client = manager.newClient({ send() {}, close() {} });
			assert.equal(manager.registerClient(client, 'host', argv[1]), true);
			return calls.length + 100;
		} },
	});
	for (const [id, priority] of [['later', 50], ['early', 10], ['never', 0]]) {
		const p = new XfsmProperties(id, 'host');
		p.setStrv('RestartCommand', ['app', id, '$HOME']);
		p.setUchar('_GSM_Priority', priority);
		if (id === 'never') p.setUchar('RestartStyleHint', 3);
		manager.pendingProperties.push(p);
	}
	try {
		await startup.restore(async () => {
			assert.equal(manager.state, ManagerState.Startup);
			assert.equal(manager.runningClients.length, 2);
		});
		assert.deepEqual(calls, [['app', 'early', '/home/guest'], ['app', 'later', '/home/guest']]);
		assert.equal(manager.state, ManagerState.Idle);
		assert.deepEqual(manager.runningClients.map(c => c.id), ['early', 'later']);
	} finally { startup.dispose(); manager.dispose(); }
});

test('failed restart-anyway stays saved, failed never runs discard', async () => {
	const calls = [];
	const manager = new XfsmManager({ pid: 1 });
	const startup = new XfsmStartup(manager, { env: {}, processes: { list: async () => [] },
		launcher: { spawn: async argv => { calls.push(argv); throw Error('missing'); } } });
	const p = new XfsmProperties('a', 'host');
	p.setStrv('RestartCommand', ['app']);
	p.setUchar('RestartStyleHint', 1);
	manager.pendingProperties.push(p);
	try {
		await startup.restore();
		assert.deepEqual(manager.restartProperties, [p]);
		assert.deepEqual(calls, [['app']]);
		p.setUchar('RestartStyleHint', 3);
		p.setStrv('DiscardCommand', ['discard']);
		await startup.failedProperties(p);
		assert.deepEqual(calls.at(-1), ['discard']);
	} finally { startup.dispose(); manager.dispose(); }
});
