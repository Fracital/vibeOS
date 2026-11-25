import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionActions, nativeSessionEnabled } from '../session-actions.ts';

test('advertises only supplied virtual actions and propagates failures', async () => {
	const calls = [];
	const actions = createSessionActions({
		lock: () => { calls.push('lock'); },
		logout: async () => { calls.push('logout'); },
		restart: () => { throw new Error('client refused'); },
		shutdown: () => {},
	});
	assert.deepEqual(await actions.capabilities(), {
		lock: true, logout: true, restart: true, shutdown: true,
		suspend: false, hibernate: false, 'switch-user': false,
	});
	await actions.invoke('lock');
	await actions.invoke('logout');
	assert.deepEqual(calls, ['lock', 'logout']);
	await assert.rejects(actions.invoke('suspend'), /unavailable/);
	await assert.rejects(actions.invoke('restart'), /client refused/);
});

test('native session port defaults off', () => {
	assert.equal(nativeSessionEnabled(''), false);
	assert.equal(nativeSessionEnabled('?native-session=0'), false);
	assert.equal(nativeSessionEnabled('?native-session=1'), true);
	assert.equal(nativeSessionEnabled('?native-all=1'), true);
	assert.equal(nativeSessionEnabled('?native-all=1&native-session=0'), false);
});
