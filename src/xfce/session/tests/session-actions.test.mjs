import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionActions, nativeSessionEnabled, wasmGuestSessionActions } from '../session-actions.ts';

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

test('native session port defaults on, native-session=0 and native-all=0 turn it off', () => {
	assert.equal(nativeSessionEnabled(''), true);
	assert.equal(nativeSessionEnabled('?native-all=0'), false);
	assert.equal(nativeSessionEnabled('?native-all=0&native-session=1'), true);
	assert.equal(nativeSessionEnabled('?native-session=0'), false);
	assert.equal(nativeSessionEnabled('?native-session=1'), true);
	assert.equal(nativeSessionEnabled('?native-all=1'), true);
	assert.equal(nativeSessionEnabled('?native-all=1&native-session=0'), false);
});

test('guest capabilities do not inherit virtual desktop power actions', async () => {
	const calls = [];
	const desktop = createSessionActions({ logout: () => calls.push('logout'), restart: () => calls.push('restart'), shutdown: () => calls.push('shutdown') });
	const guest = wasmGuestSessionActions(desktop);
	assert.equal((await desktop.capabilities()).restart, true);
	assert.equal((await guest.capabilities()).restart, false);
	assert.equal((await guest.capabilities()).shutdown, false);
	await assert.rejects(guest.invoke('restart'), /unavailable/);
	await guest.invoke('logout');
	await desktop.invoke('restart');
	assert.deepEqual(calls, ['logout', 'restart']);
});
