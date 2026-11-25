// Run with private .parity/session-dbus populated from the JS bus branch.
import assert from 'node:assert/strict';
import { runLogoutCommand } from '../xfce4-session-logout.ts';
import { XfsmDbus, service } from '../xfsm-dbus.ts';
import { XfsmManager, ManagerState } from '../xfsm-manager.ts';
import { DBusClient } from '../../../../.parity/session-dbus/dbus-js-client.mjs';
import { GDBusDaemon } from '../../../../.parity/session-dbus/gdbus-daemon.mjs';
import { DBusWasmRouter } from '../../../../.parity/session-dbus/dbus-wasm-host.mjs';
import { readBody } from '../../../../.parity/session-dbus/dbus-wire.mjs';
const router = new DBusWasmRouter();
const bus = new GDBusDaemon();
router.registerBus('session', socket => bus.accept(socket));
const owner = await DBusClient.connect(router);
const peer = await DBusClient.connect(router);
let daemon;
let quit;
const manager = new XfsmManager({
	pid: 1,
	clientRegistered: c => daemon.clientRegistered(c),
	stateChanged: (c, old, state) => daemon.clientStateChanged(c, old, state),
	stateChangedManager: (state, old) => daemon.managerStateChanged(state, old),
	propertyChanged: (c, name, deleted) => daemon.propertyChanged(c, name, deleted),
	quit: type => { quit = type; },
});
const path = '/org/xfce/SessionManager';
const iface = 'org.xfce.Session.Manager';
const call = (member, signature = '', values = [], p = path, i = iface) => peer.call({ destination: service, path: p, interface: i, member, signature, values });
let logoutCall;
const logoutCalled = new Promise(resolve => { logoutCall = resolve; });
const actions = { capabilities: async () => ({logout: true}), invoke: async () => {} };
daemon = new XfsmDbus(owner, manager, readBody, {
	actions, env: () => ({ HOME: '/home/user' }),
	logout: async (prompt, save) => { logoutCall([prompt,save]); }, shutdown: async () => {}, checkpoint() {},
	report: error => { console.error(error); process.exitCode = 1; },
});
try {
	await daemon.start();
	manager.signalStartupDone();
	assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [true]);
	const status = await runLogoutCommand({
		argv: ['/usr/bin/xfce4-session-logout','-lf'],env:{},cwd:'/home/user',
		stdin: async()=>new Uint8Array(),stdout:()=>{},stderr:b=>{throw Error(new TextDecoder().decode(b));},isatty:()=>false,
	}, { bus: { call: (destination,path,iface,member,signature,values) => peer.call({destination,path,interface:iface,member,signature,values}) } });
	assert.equal(status,0);
	assert.deepEqual(await logoutCalled,[false,false]);

	const [id, client, resumed] = await call('RegisterClient2', 's', ['saved-client']);
	assert.equal(id, 'saved-client');
	assert.equal(resumed, false);
	assert.deepEqual(await call('ListClients'), [[client]]);
	await call('SetSmProperties', 'a{sv}', [[['RestartCommand', {signature:'as',value:['app']}]]], client, 'org.xfce.Session.Client');
	assert.deepEqual(manager.runningClients[0].properties.getStrv('RestartCommand'), ['app']);
	await peer.busCall('AddMatch', 's', ["type='signal',path='" + client + "'"]);
	const signals = [];
	peer.onSignal(signal => { signals.push(signal.member); });
	manager.saveYourselfGlobal({saveType:2,shutdown:true,interactStyle:2,fast:false}, 'logout', true);
	await call('EndSessionResponse', 'bs', [true, ''], client, 'org.xfce.Session.Client');
	await call('StateSaved', 'b', [true], client, 'org.xfce.Session.Client2');
	assert.equal(manager.state, ManagerState.ShutdownPhase2);
	await call('EndSessionResponse', 'bs', [true, ''], client, 'org.xfce.Session.Client');
	assert.equal(quit, 'logout');
	assert.ok(signals.includes('QueryEndSession'));
	assert.ok(signals.includes('RequestSaveState'));
	assert.ok(signals.includes('EndSession'));
	await daemon.dispose();
	assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [false]);
	console.log('PASS real logout CLI, D-Bus registration, properties, two-round save, shutdown, release');
} finally {
	manager.dispose();
	await daemon.dispose();
	peer.close();
	bus.close();
}
