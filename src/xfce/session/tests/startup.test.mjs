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
