// Test the activation extension independently of the guest process kernel.
import assert from 'node:assert/strict';
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { DBusWasmRouter } from './dbus-wasm-host.mjs';
import { DBusClient } from './dbus-js-client.mjs';
import { parseService, loadServices, nativeActivationPolicy } from './dbus-activation.mjs';
import { TYPE, header, readBody } from './dbus-wire.mjs';

const name = 'org.xfce.FileManager', missing = 'org.example.NoOwner', hangs = 'org.example.Hangs';
const services = loadServices([
	'/usr/share/dbus-1/services/filemanager.service',
	'/usr/share/dbus-1/services/fails.service',
	'/usr/share/dbus-1/services/hangs.service',
], path => '[D-BUS Service]\nName=' + (path.includes('filemanager') ? name : path.includes('fails') ? missing : hangs) + '\nExec=/usr/bin/thunar --daemon "a b"\n');
assert.deepEqual(parseService('[D-BUS Service]\nName=org.example.Test\nExec=/bin/test "x y" \'\' a\\ b\n').argv, ['/bin/test', 'x y', '', 'a b']);
const descriptors = [
	{id:'session',busNames:['org.xfce.SessionManager']},
	{id:'xfconfd',busNames:['org.xfce.Xfconf']},
	{id:'thunar',busNames:['org.xfce.FileManager','org.xfce.Thunar','org.freedesktop.FileManager1']},
	{id:'notifyd',busNames:['org.freedesktop.Notifications','org.xfce.Notifyd']}
];
const policyInput = new Map([...descriptors.flatMap(port=>port.busNames).map(name=>[name,['/usr/bin/test']]),['org.example.Other',['/bin/test']]]);
assert.deepEqual([...nativeActivationPolicy(policyInput,[]).services], [...policyInput]);
for (const descriptor of descriptors) {
	const policy = nativeActivationPolicy(policyInput,[descriptor]);
	for (const name of policyInput.keys()) {
		assert.equal(policy.services.has(name),descriptor.id==='notifyd'||!descriptor.busNames.includes(name));
		assert.equal(policy.dropOnNativeOwner.has(name),descriptor.id==='notifyd'&&descriptor.busNames.includes(name));
	}
}
const all = nativeActivationPolicy(policyInput,descriptors);
assert.deepEqual([...all.services.keys()],['org.freedesktop.Notifications','org.xfce.Notifyd','org.example.Other']);
assert.equal(policyInput.size,8);
console.log('PASS native activation policy: all seven names, per-port selection, notifyd retained until ownership');
const router = new DBusWasmRouter();
const launches = [];
const daemon = new GDBusDaemon({ services, activationTimeout: 100, onActivate: request => launches.push(request) });
router.registerBus('session', port => daemon.accept(port));
const a = await DBusClient.connect(router), b = await DBusClient.connect(router);
const call = (client, destination, value, flags = 0) => client.call({
	destination, path: '/org/xfce/FileManager', interface: 'org.xfce.FileManager', member: 'Echo', signature: 's', values: [value], flags,
});
const until = async predicate => {
	for (let i = 0; i < 100 && !predicate(); i++) await new Promise(r => setTimeout(r, 2));
	assert(predicate());
};
try {
	assert.deepEqual((await a.busCall('ListActivatableNames'))[0], [name, missing, hangs]);
	await assert.rejects(call(a, name, 'no auto-start', 2), { name: 'org.freedesktop.DBus.Error.ServiceUnknown' });
	assert.equal(launches.length, 0);
	const first = call(a, name, 'first'), second = call(b, name, 'second');
	const explicit = a.busCall('StartServiceByName', 'su', [name, 0]);
	await until(() => launches.length === 1 && daemon.activations.get(name)?.requests.length === 3);
	assert.deepEqual(launches[0].argv, ['/usr/bin/thunar', '--daemon', 'a b']);
	const owner = await DBusClient.connect(router);
	const received = [];
	owner.onMessage(m => {
		if (m.type === TYPE.method_call && header(m, 'member') === 'Echo') {
			const values = readBody(m);
			received.push(values[0]);
			owner.reply(m, 's', values);
		}
	});
	await owner.busCall('RequestName', 'su', [name, 0]);
	assert.deepEqual(await first, ['first']);
	assert.deepEqual(await second, ['second']);
	assert.deepEqual(await explicit, [1]);
	assert.equal(received.length, 2);
	assert.deepEqual(await a.busCall('StartServiceByName', 'su', [name, 0]), [2]);
	assert.equal(launches.length, 1);
	const fail = call(a, missing, 'fail');
	const failAssertion = assert.rejects(fail, { name: 'org.freedesktop.DBus.Error.ServiceUnknown', message: 'exit 1' });
	await until(() => launches.length === 2);
	daemon.activationFailed(missing, launches[1].id, 'exit 1');
	await failAssertion;
	await assert.rejects(call(a, hangs, 'timeout'), { name: 'org.freedesktop.DBus.Error.ServiceUnknown', message: 'Timed out activating ' + hangs });
	assert.equal(daemon.activations.size, 0);
	owner.close();
	console.log('PASS activation: parse service argv, list names, NO_AUTO_START, one launch for three queued requests, delivery on ownership, already-running, early exit and timeout');
} finally {
	a.close();
	b.close();
	daemon.close();
}
