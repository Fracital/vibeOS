import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepXfconfdAlive, XFCONFD_KEEPALIVE_MS } from '../../vibeos-session-wasm/www/xfconfd-keepalive.mjs';

const turns = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

function peer() {
	const client = { calls: [], closed: 0, fail: null };
	client.call = async message => { client.calls.push(message); if (client.fail) throw client.fail; return [[]]; };
	client.close = () => { client.closed++; };
	return client;
}

// xfconfd's lifecycle timer is 300 s; one call every 240 s keeps it armed
test('the keepalive calls ListChannels on org.xfce.Xfconf every 240 s, under the 300 s idle exit', async t => {
	t.mock.timers.enable({ apis: ['setInterval'] });
	assert.ok(XFCONFD_KEEPALIVE_MS < 300000);
	const client = peer();
	let connects = 0;
	const stop = keepXfconfdAlive({ connect: async () => { connects++; return client; }, exited: new Promise(() => {}) });
	try {
		await turns();
		assert.equal(connects, 0, 'no D-Bus peer during boot');
		t.mock.timers.tick(XFCONFD_KEEPALIVE_MS);
		await turns();
		t.mock.timers.tick(XFCONFD_KEEPALIVE_MS);
		await turns();
		assert.equal(connects, 1);
		assert.deepEqual(client.calls, Array(2).fill({ destination: 'org.xfce.Xfconf', path: '/org/xfce/Xfconf', interface: 'org.xfce.Xfconf', member: 'ListChannels' }));
	} finally { stop(); }
	await turns();
	assert.equal(client.closed, 1);
});

test('the keepalive stops when xfconfd exits and closes its peer', async t => {
	t.mock.timers.enable({ apis: ['setInterval'] });
	const client = peer();
	let exit;
	keepXfconfdAlive({ connect: async () => client, exited: new Promise(resolve => { exit = resolve; }) });
	t.mock.timers.tick(XFCONFD_KEEPALIVE_MS);
	await turns();
	exit(0);
	await turns();
	t.mock.timers.tick(XFCONFD_KEEPALIVE_MS * 3);
	await turns();
	assert.equal(client.calls.length, 1);
	assert.equal(client.closed, 1);
});

test('a failed call is reported and a failed connect is retried on the next tick', async t => {
	t.mock.timers.enable({ apis: ['setInterval'] });
	const client = peer();
	const errors = [];
	let connects = 0;
	const stop = keepXfconfdAlive({
		connect: async () => { if (++connects === 1) throw Error('no bus'); return client; },
		exited: new Promise(() => {}),
		onError: error => errors.push(error.message),
	});
	try {
		t.mock.timers.tick(XFCONFD_KEEPALIVE_MS);
		await turns();
		client.fail = Error('org.freedesktop.DBus.Error.ServiceUnknown');
		t.mock.timers.tick(XFCONFD_KEEPALIVE_MS);
		await turns();
		assert.equal(connects, 2);
		assert.deepEqual(errors, ['no bus', 'org.freedesktop.DBus.Error.ServiceUnknown']);
	} finally { stop(); }
});

test('the session page keeps the wasm or JS xfconfd it starts alive, and stages the module', () => {
	const page = readFileSync(new URL('../../vibeos-session-wasm/www/vibeos-session.mjs', import.meta.url), 'utf8');
	// both daemons run the 300 s lifecycle timer: the wasm one it spawns and
	// the JS port's page process (src/xfce/xfconfd/port.ts)
	assert.match(page, /await waitForXfconfd\(xfconfd\);\n\t\txfconfdPid = xfconfd\.pid;/);
	assert.match(page, /xfconfdPid = \[\.\.\.\(kernel\.procs\?\.values\?\.\(\) \?\? \[\]\)\]\.find\(\(p\)=>p\.name === 'xfconfd' && p\.pageManaged && !p\.exited\)/);
	assert.match(page, /if\(xfconfdPid\) \{\n\t\t\/\/ [^\n]*\n\t\tconst \{ keepXfconfdAlive \} = await import\('\.\/xfconfd-keepalive\.mjs'\);/);
	assert.match(page, /exited: kernel\.exited\(xfconfdPid\)/);
	const stage = readFileSync(new URL('../../../../tooling/stage-native.mjs', import.meta.url), 'utf8');
	assert.match(stage, /\['xfconfd-keepalive\.mjs', /);
	const build = readFileSync(new URL('../../vibeos-session-wasm/build-vibeos-session-wasm.sh', import.meta.url), 'utf8');
	assert.match(build, /guest-timezone\.mjs,xfconfd-keepalive\.mjs\}/);
});
