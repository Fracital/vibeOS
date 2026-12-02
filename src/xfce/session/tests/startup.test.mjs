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

test('restart-immediately spawn failure is saved without burning all restart attempts', async () => {
	const calls = [];
	const manager = new XfsmManager({pid:1});
	const startup = new XfsmStartup(manager,{env:{},processes:{list:async()=>[]},launcher:{spawn:async(argv,opts)=>{calls.push([argv,opts]);throw Error('missing');}}});
	const p = new XfsmProperties('id','host');
	p.setStrv('RestartCommand',['bad']);
	p.setUchar('RestartStyleHint',2);
	try {
		await startup.failedProperties(p);
		assert.equal(calls.length,1);
		assert.equal(p.restartAttempts,1);
		assert.deepEqual(manager.restartProperties,[p]);
		p.setStrv('Environment',['FOO=a=b','BAR=2']);
		p.setString('CurrentDirectory','/home/user');
		await assert.rejects(startup.runCommand(p,['discard','$FOO']));
		assert.deepEqual(calls.at(-1),[['discard','$FOO'],{cwd:'/home/user',env:{FOO:'a=b',BAR:'2'}}]);
	} finally { startup.dispose();manager.dispose(); }
});

test('registration before spawn acknowledgement uses real child wait once, without process polling',async()=>{
	const calls=[];
	let resolveExit;
	const exited=new Promise(resolve=>{resolveExit=resolve;});
	const manager=new XfsmManager({pid:1,reregistered:p=>startup.reregistered(p),clientRegistered:c=>startup.registered(c.properties),freeProperties:p=>startup.releaseProperties(p)});
	const p=new XfsmProperties('saved','guest');p.setStrv('RestartCommand',['app']);manager.pendingProperties.push(p);
	const startup=new XfsmStartup(manager,{env:{},processes:{list:async()=>assert.fail('real child wait should replace polling')},launcher:{
		spawn:async()=>{const c=manager.newClient({send(){},close(){}});manager.registerClient(c,'guest','saved');return 123;},
		waitForExit:pid=>{calls.push(pid);return exited;}
	}});
	try{
		await startup.restore();
		assert.equal(manager.state,ManagerState.Idle);assert.equal(p.ownsChild,false);assert.deepEqual(calls,[123]);
		resolveExit(0);await exited;
	}finally{startup.dispose();manager.dispose();}
	assert.deepEqual(calls,[123]);
});

test('child exit before registration removes failed startup and continues priority groups',async()=>{
 const calls=[];
 const manager=new XfsmManager({pid:1,clientRegistered:c=>startup.registered(c.properties)});
 const startup=new XfsmStartup(manager,{env:{},processes:{list:async()=>[]},launcher:{
  spawn:async argv=>{
   calls.push(argv[0]);
   if(argv[0]==='later'){
    const c=manager.newClient({send(){},close(){}});
    manager.registerClient(c,'host','later');
   }
   return calls.length+100;
  },
  waitForExit:pid=>pid===101?Promise.resolve(1):new Promise(()=>{}),
 }});
 for(const [id,priority] of [['failed',10],['later',20]]){
  const p=new XfsmProperties(id,'host');p.setStrv('RestartCommand',[id]);p.setUchar('_GSM_Priority',priority);
  manager.pendingProperties.push(p);
 }
 try{
  await startup.restore();
  assert.deepEqual(calls,['failed','later']);
  assert.deepEqual(manager.startingProperties,[]);
  assert.equal(manager.state,ManagerState.Idle);
 }finally{startup.dispose();manager.dispose();}
});

// A native client (port) launched by the session: ready() ends its startup,
// exit() is its process ending, and stops counts lifecycle.stop calls.
function nativeClient() {
	const client = { stops: 0, offs: 0, listeners: new Set() };
	let ready;
	client.launch = { kind: 'native', ready: new Promise(resolve => { ready = resolve; }), lifecycle: {
		onExit: callback => { client.listeners.add(callback); return () => { client.offs++; client.listeners.delete(callback); }; },
		stop: async () => { client.stops++; },
	} };
	client.ready = () => ready();
	client.exit = () => { for (const callback of [...client.listeners]) callback(); };
	return client;
}

// the panel first (priority 10), then a guest client that registers at once
function nativeStartup(panel) {
	const calls = [];
	const manager = new XfsmManager({ pid: 1, clientRegistered: client => startup.registered(client.properties) });
	const startup = new XfsmStartup(manager, { env: {}, processes: { list: async () => [] },
		launcher: { spawn: async () => assert.fail('the clients are native or launched below') } },
	async argv => {
		calls.push(argv[0]);
		if (argv[0] === 'xfce4-panel') return panel.launch;
		const client = manager.newClient({ send() {}, close() {} });
		manager.registerClient(client, 'host', argv[0]);
		return { kind: 'guest', pid: 123 };
	});
	const properties = [];
	for (const [id, priority] of [['xfce4-panel', 10], ['Thunar', 20]]) {
		const p = new XfsmProperties(id, 'host');
		p.setStrv('RestartCommand', [id]);
		p.setUchar('_GSM_Priority', priority);
		manager.pendingProperties.push(p);
		properties.push(p);
	}
	return { calls, manager, startup, panelProperties: properties[0] };
}

const turns = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

// xfsm_startup_timeout only stops waiting (xfsm_startup_handle_failed_startup);
// stopping the client killed the JS panel on cold boots slower than 8 s
// (kernel: xfce4-panel[4] exited with status 0, legacy shell, 2026-12-02)
test('a native client that misses STARTUP_TIMEOUT keeps running and startup continues', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const panel = nativeClient();
	const { calls, manager, startup, panelProperties } = nativeStartup(panel);
	try {
		const completion = startup.restore();
		await turns();
		assert.deepEqual(calls, ['xfce4-panel']);
		t.mock.timers.tick(8000);
		await completion;
		assert.deepEqual(calls, ['xfce4-panel', 'Thunar']);
		assert.equal(manager.state, ManagerState.Idle);
		assert.equal(panel.stops, 0);
		assert.equal(panel.offs, 0);
		assert.ok(startup.nativeClients.has(panelProperties));
		assert.deepEqual(manager.startingProperties, []);
		// the late ready of the still-running panel changes nothing
		panel.ready();
		await turns();
		assert.equal(panel.stops, 0);
		assert.ok(startup.nativeClients.has(panelProperties));
		// the session still ends it at logout
		await startup.stopNativeClients();
		assert.equal(panel.stops, 1);
	} finally { startup.dispose(); manager.dispose(); }
});

test('a native client that exits after STARTUP_TIMEOUT is dropped, not stopped or restarted', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const panel = nativeClient();
	const { calls, manager, startup, panelProperties } = nativeStartup(panel);
	try {
		const completion = startup.restore();
		await turns();
		t.mock.timers.tick(8000);
		await completion;
		panel.exit();
		await turns();
		assert.equal(startup.nativeClients.has(panelProperties), false);
		assert.equal(panel.stops, 0);
		assert.deepEqual(calls, ['xfce4-panel', 'Thunar']);
		await startup.stopNativeClients();
		assert.equal(panel.stops, 0);
	} finally { startup.dispose(); manager.dispose(); }
});

test('a native client that exits while starting is dropped without a stop and startup continues', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const panel = nativeClient();
	const { calls, manager, startup, panelProperties } = nativeStartup(panel);
	try {
		const completion = startup.restore();
		await turns();
		panel.exit();
		await completion;
		assert.deepEqual(calls, ['xfce4-panel', 'Thunar']);
		assert.equal(manager.state, ManagerState.Idle);
		assert.equal(startup.nativeClients.has(panelProperties), false);
		assert.equal(panel.listeners.size, 0);
		assert.equal(panel.stops, 0);
	} finally { startup.dispose(); manager.dispose(); }
});
