// Use tracked D-Bus modules, never a copied fixture. SESSION_DBUS_SOURCE
// may point at the D-Bus integration worktree before its branch is merged.
import assert from 'node:assert/strict';
import { runLogoutCommand } from '../xfce4-session-logout.ts';
import { XfsmDbus, service } from '../xfsm-dbus.ts';
import { XfsmManager, ManagerState } from '../xfsm-manager.ts';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const source = process.env.SESSION_DBUS_SOURCE
	? pathToFileURL(resolve(process.env.SESSION_DBUS_SOURCE) + '/')
	: new URL('../../../../wasm/xfce/dbus-wasm/', import.meta.url);
const { DBusClient } = await import(new URL('dbus-js-client.mjs', source));
const { GDBusDaemon } = await import(new URL('gdbus-daemon.mjs', source));
const { DBusWasmRouter } = await import(new URL('dbus-wasm-host.mjs', source));
const { readBody } = await import(new URL('dbus-wire.mjs', source));
const router = new DBusWasmRouter();
const bus = new GDBusDaemon();
router.registerBus('session', socket => bus.accept(socket));
const owner = await DBusClient.connect(router);
const wireOrder=[];
const originalReply=owner.reply.bind(owner),originalSignal=owner.signal.bind(owner);
owner.reply=(message,...args)=>{wireOrder.push(['reply',message.fields.get(3)?.value]);return originalReply(message,...args);};
owner.signal=options=>{wireOrder.push(['signal',options.member]);return originalSignal(options);};
const peer = await DBusClient.connect(router);
let daemon;
let quit;
const manager = new XfsmManager({
	pid: 1,
	clientRegistered: c => daemon.clientRegistered(c),
	finalized:c=>daemon.clientFinalized(c),
	stateChanged: (c, old, state) => daemon.clientStateChanged(c, old, state),
	stateChangedManager: (state, old) => daemon.managerStateChanged(state, old),
	propertyChanged: (c, name, deleted) => daemon.propertyChanged(c, name, deleted),
	quit: type => { quit = type; },
});
const path = '/org/xfce/SessionManager';
const iface = 'org.xfce.Session.Manager';
const call = (member, signature = '', values = [], p = path, i = iface) => peer.call({ destination: service, path: p, interface: i, member, signature, values });
const acquisition=[];
let nameLost;
const lost = new Promise(resolve=>{nameLost=resolve;});
const checkpointCalls=[], shutdownCalls=[], transientCalls=[];
let logoutCall;
const logoutCalled = new Promise(resolve => { logoutCall = resolve; });
const actions = { capabilities: async () => ({logout:true,lock:true,shutdown:false,restart:false,suspend:false,hibernate:false,'switch-user':false}), invoke: async action => { assert.equal(action,'lock'); } };
daemon = new XfsmDbus(owner, manager, readBody, {
	actions, env: () => ({ SESSION_MANAGER: 'wasm/emscripten:/tmp/test' }),
	logout: async (prompt, save) => { logoutCall([prompt,save]); }, shutdown: async (type,allowSave) => { shutdownCalls.push([type,allowSave]); }, transientAction:async action=>{transientCalls.push(action);}, checkpoint(name) { checkpointCalls.push(name); },
	report: error => { console.error(error); process.exitCode = 1; },
	nameLost:()=>nameLost(),
	busAcquired:name=>{assert.equal(name,service);acquisition.push('bus');},
	nameAcquired:()=>acquisition.push('name'),
});
try {
	await daemon.start();
	assert.deepEqual(acquisition,['bus','name']);
	manager.signalStartupDone();
	assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [true]);
	assert.deepEqual(await call('GetEnvironment'), [[['SESSION_MANAGER','wasm/emscripten:/tmp/test']]]);
	for (const method of ['CanShutdown','CanRestart','CanSuspend','CanHibernate','CanHybridSleep'])
		assert.deepEqual(await call(method), [false], method);
	assert.deepEqual(await call('Lock'), [true]);
	const [legacyPath] = await call('RegisterClient','ss',['legacy-test','']);
	assert.ok(legacyPath.startsWith('/org/xfce/SessionClients/'));
	assert.deepEqual(await call('ListClients'), [[legacyPath]]);
	const [legacyXml]=await call('Introspect','',[],legacyPath,'org.freedesktop.DBus.Introspectable');
	for(const method of ['GetID','GetState','GetSmProperties','GetAllSmProperties','SetSmProperties','DeleteSmProperties','Terminate','EndSessionResponse'])
		assert.ok(new RegExp('<method name="'+method+'"/?>').test(legacyXml),method);
	assert.ok(!legacyXml.includes('org.xfce.Session.Client2'));
	await assert.rejects(call('StateSaved','b',[true],legacyPath,'org.xfce.Session.Client2'),{name:'org.freedesktop.DBus.Error.UnknownMethod'});
	await call('UnregisterClient','o',[legacyPath]);
	await assert.rejects(call('GetID','',[],legacyPath,'org.xfce.Session.Client'),{name:'org.freedesktop.DBus.Error.UnknownMethod'});
	assert.deepEqual(await call('ListClients'), [[]]);
	const [emptyPath]=await call('RegisterClient','ss',['','']);
	assert.equal((await call('GetID','',[],emptyPath,'org.xfce.Session.Client'))[0],'');
	await call('UnregisterClient','o',[emptyPath]);
	const transient=await DBusClient.connect(router);
	try{
		const register=(id)=>transient.call({destination:service,path,interface:iface,member:'RegisterClient2',signature:'s',values:[id]});
		const [,first]=await register('replace');
		const [,second,resumed]=await register('replace');
		assert.equal(resumed,true);
		assert.notEqual(first,second);
		await assert.rejects(call('GetID','',[],first,'org.xfce.Session.Client'),{name:'org.freedesktop.DBus.Error.UnknownMethod'});
		await register('another');
		assert.equal(manager.runningClients.length,2);
	}finally{transient.close();}
	for(let i=0;i<100 && manager.runningClients.length;i++)await new Promise(r=>setTimeout(r,5));
	assert.equal(manager.runningClients.length,0,'owner loss removes all clients even when the queue shrinks');
	await call('Checkpoint','s',['manual']);
	for(let i=0;i<100 && !checkpointCalls.length;i++)await new Promise(r=>setTimeout(r,5));
	assert.deepEqual(checkpointCalls,['manual']);
	for(const [method,allowSave] of [['Shutdown',true],['Restart',false]]){
		await call(method,'b',[allowSave]);
		for(let i=0;i<100 && shutdownCalls.length===0;i++)await new Promise(r=>setTimeout(r,5));
		assert.deepEqual(shutdownCalls.shift(),[method.toLowerCase(),allowSave]);
	}
	for(const [method,action] of [['Suspend','suspend'],['Hibernate','hibernate'],['HybridSleep','hybrid-sleep'],['SwitchUser','switch-user']]){
		await call(method);
		for(let i=0;i<100 && transientCalls.length===0;i++)await new Promise(r=>setTimeout(r,5));
		assert.equal(transientCalls.shift(),action);
	}
	const status = await runLogoutCommand({
		argv: ['/usr/bin/xfce4-session-logout','-lf'],env:{},cwd:'/home/user',
		stdin: async()=>new Uint8Array(),stdout:()=>{},stderr:b=>{throw Error(new TextDecoder().decode(b));},isatty:()=>false,
	}, { bus: { call: (destination,path,iface,member,signature,values) => peer.call({destination,path,interface:iface,member,signature,values}) } });
	assert.equal(status,0);
	assert.deepEqual(await logoutCalled,[false,false]);

	const [,unexpected]=await call('RegisterClient2','s',['unexpected-state']);
	await call('StateSaved','b',[true],unexpected,'org.xfce.Session.Client2');
	await assert.rejects(call('GetID','',[],unexpected,'org.xfce.Session.Client'),{name:'org.freedesktop.DBus.Error.UnknownMethod'});
	const [id, client, resumed] = await call('RegisterClient2', 's', ['saved-client']);
	assert.equal(id, 'saved-client');
	assert.equal(resumed, false);
	assert.equal(manager.runningClients[0].properties.getString('ProcessID'), '0');
	assert.deepEqual(await call('ListClients'), [[client]]);
	await call('SetSmProperties', 'a{sv}', [[['Unsupported', {signature:'b',value:true}], ['RestartCommand', {signature:'as',value:['app']}]]], client, 'org.xfce.Session.Client');
	assert.deepEqual(manager.runningClients[0].properties.getStrv('RestartCommand'), ['app']);
	assert.equal(manager.runningClients[0].properties.get('Unsupported'), undefined);
	await assert.rejects(call('UnregisterClient','o',['/not/found']), {name:'org.xfce.SessionManager.Error.General',message:"Client with id of '/not/found' was not found"});
	await assert.rejects(call('EndSessionResponse','bs',[true,''],client,'org.xfce.Session.Client'), {name:'org.xfce.SessionManager.Error.Failed',message:'This method should be sent in response to a QueryEndSession or EndSession signal only'});
	await peer.busCall('AddMatch', 's', ["type='signal',path='" + client + "'"]);
	const signals = [];
	peer.onSignal(signal => { signals.push(signal.member); });
	await call('SetSmProperties','a{sv}',[[['Example',{signature:'s',value:'test'}]]],client,'org.xfce.Session.Client');
	await call('DeleteSmProperties','as',[['Example']],client,'org.xfce.Session.Client');
	await call('Terminate','',[],client,'org.xfce.Session.Client');
	assert.equal(manager.runningClients[0].properties.get('Example'),undefined);
	assert.ok(signals.includes('SmPropertyDeleted'));
	assert.ok(signals.includes('Stop'));
	assert.ok(!signals.includes('SmPropertyChanged'));
	manager.saveYourselfGlobal({saveType:2,shutdown:true,interactStyle:2,fast:false}, 'logout', true);
	const [late]=await call('RegisterClient','ss',['late','']);
	assert.ok((await call('ListClients'))[0].includes(late));
	await call('UnregisterClient','o',[late]);
	await assert.rejects(call('Checkpoint','s',['busy']),{name:'org.xfce.SessionManager.Error.Failed',message:'Session manager must be in idle state when requesting a checkpoint'});
	await assert.rejects(call('Terminate','',[],client,'org.xfce.Session.Client'),{name:'org.xfce.SessionManager.Error.Failed',message:'Unable to terminate client, error was: Can only terminate clients when in the idle state'});
	wireOrder.length=0;
	await call('EndSessionResponse', 'bs', [true, ''], client, 'org.xfce.Session.Client');
	assert.ok(wireOrder.findIndex(x=>x[0]==='reply'&&x[1]==='EndSessionResponse') < wireOrder.findIndex(x=>x[0]==='signal'&&x[1]==='RequestSaveState'));
	wireOrder.length=0;
	await call('StateSaved', 'b', [true], client, 'org.xfce.Session.Client2');
	assert.equal(manager.state, ManagerState.ShutdownPhase2);
	assert.ok(wireOrder.findIndex(x=>x[0]==='reply'&&x[1]==='StateSaved') < wireOrder.findIndex(x=>x[0]==='signal'&&x[1]==='EndSession'));
	await call('EndSessionResponse', 'bs', [true, ''], client, 'org.xfce.Session.Client');
	assert.equal(quit, 'logout');
	assert.ok(signals.includes('QueryEndSession'));
	assert.ok(signals.includes('RequestSaveState'));
	assert.ok(signals.includes('EndSession'));
	await owner.busCall('ReleaseName','s',[service]);
	const timeout = setTimeout(()=>{throw Error('NameLost not delivered');},1000);
	await lost;
	clearTimeout(timeout);
	await daemon.dispose();
	assert.deepEqual(await peer.busCall('NameHasOwner', 's', [service]), [false]);
	console.log('PASS real logout CLI, D-Bus registration, properties, two-round save, shutdown, release');
} finally {
	manager.dispose();
	await daemon.dispose();
	peer.close();
	bus.close();
}
