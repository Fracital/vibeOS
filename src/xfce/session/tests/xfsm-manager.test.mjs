import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmManager, ManagerState } from '../xfsm-manager.ts';
import { ClientState } from '../xfsm-client.ts';

const connect = manager => {
	const messages = [];
	const client = manager.newClient({ send: message => messages.push(message), close() {} });
	assert.equal(manager.registerClient(client, 'localhost'), true);
	assert.equal(client.state, ClientState.SavingLocal);
	manager.saveYourselfDone(client, true);
	assert.equal(client.state, ClientState.Idle);
	return { client, messages };
};

test('global save waits for phase two, persists restartable clients and completes', () => {
	const stored = [];
	const manager = new XfsmManager({ pid: 1, storeSession: props => stored.push(props) });
	try {
		manager.signalStartupDone();
		const a = connect(manager);
		const b = connect(manager);
		a.client.properties.setStrv('RestartCommand', ['app']);
		manager.saveYourselfGlobal({ saveType: 2, shutdown: false, interactStyle: 2, fast: false }, 'logout', true);
		manager.saveYourselfPhase2(a.client);
		assert.equal(a.client.state, ClientState.WaitForPhase2);
		manager.saveYourselfDone(b.client, true);
		assert.equal(a.messages.at(-1).type, 'save-yourself-phase2');
		manager.saveYourselfDone(a.client, true);
		assert.equal(manager.state, ManagerState.Idle);
		assert.equal(stored[0][0].clientId, a.client.id);
		assert.equal(b.messages.at(-1).type, 'save-complete');
	} finally { manager.dispose(); }
});

test('interaction cancellation converts shutdown to checkpoint', () => {
	let quit = 0;
	const manager = new XfsmManager({ pid: 1, quit: () => quit++ });
	try {
		manager.signalStartupDone();
		const a = connect(manager);
		const b = connect(manager);
		manager.saveYourselfGlobal({ saveType: 2, shutdown: true, interactStyle: 2, fast: false }, 'logout', false);
		manager.interact(a.client, 1);
		manager.interact(b.client, 1);
		assert.equal(b.client.state, ClientState.WaitForInteract);
		manager.interactDone(a.client, true);
		assert.equal(b.messages.at(-1).type, 'shutdown-cancelled');
		manager.saveYourselfDone(b.client, false);
		manager.saveYourselfDone(a.client, true);
		assert.equal(manager.state, ManagerState.Idle);
		assert.equal(quit, 0);
	} finally { manager.dispose(); }
});

test('shutdown waits for client disconnect and rejects new clients', () => {
	const quits = [];
	const manager = new XfsmManager({ pid: 1, quit: type => quits.push(type) });
	try {
		manager.signalStartupDone();
		const a = connect(manager);
		manager.saveYourselfGlobal({ saveType: 2, shutdown: true, interactStyle: 2, fast: false }, 'restart', false);
		assert.throws(() => manager.newClient({ send() {}, close() {} }), /don't accept/);
		manager.saveYourselfDone(a.client, true);
		assert.equal(manager.state, ManagerState.ShutdownPhase2);
		assert.equal(a.messages.at(-1).type, 'die');
		manager.closeConnection(a.client);
		assert.deepEqual(quits, ['restart']);
	} finally { manager.dispose(); }
});

test('an async session save completes before Die and an unregistered close cannot repeat it', async () => {
	let resolve;
	let writes = 0;
	const manager = new XfsmManager({ pid: 1, storeSession: () => { writes++; return new Promise(done => { resolve = done; }); } });
	try {
		manager.signalStartupDone();
		const a = connect(manager);
		const unregistered = manager.newClient({ send() {}, close() {} });
		manager.saveYourselfGlobal({ saveType: 2, shutdown: true, interactStyle: 2, fast: false }, 'logout', true);
		manager.saveYourselfDone(a.client, true);
		manager.closeConnection(unregistered);
		assert.equal(writes, 1);
		assert.equal(manager.state, ManagerState.Shutdown);
		assert.notEqual(a.messages.at(-1).type, 'die');
		resolve();
		await Promise.resolve();
		assert.equal(a.messages.at(-1).type, 'die');
	} finally { manager.dispose(); }
});

test('non-fast global client logout requires a confirmation handler', () => {
	let requested;
	const manager = new XfsmManager({ pid: 1, requestShutdown: request => { requested = request; } });
	try {
		manager.signalStartupDone();
		const { client } = connect(manager);
		manager.saveYourself(client, { saveType: 2, shutdown: true, interactStyle: 2, fast: false }, true);
		assert.equal(requested.shutdown, true);
		assert.equal(manager.state, ManagerState.Idle);
	} finally { manager.dispose(); }
});

test('fast global XSMP request preserves save policy and original arguments',()=>{
	const requests=[];
	const m=new XfsmManager({pid:1,requestShutdown:r=>requests.push(r)});
	try{
		m.signalStartupDone();
		const {client}=connect(m);
		const request={saveType:1,shutdown:true,interactStyle:0,fast:true};
		m.saveYourself(client,request,true);
		assert.deepEqual(requests,[request]);
		assert.equal(m.state,ManagerState.Idle);
	}finally{m.dispose();}
});

test('local save ignores shutdown; local phase two sends the local completion',()=>{
	const m=new XfsmManager({pid:1});
	try{
		m.signalStartupDone();
		const {client,messages}=connect(m);
		m.saveYourself(client,{saveType:2,shutdown:true,interactStyle:1,fast:true},false);
		assert.deepEqual(messages.at(-1),{type:'save-yourself',saveType:2,shutdown:false,interactStyle:1,fast:true});
		m.saveYourselfPhase2(client);
		assert.equal(messages.at(-1).type,'save-yourself-phase2');
		m.saveYourselfDone(client,true);
		assert.equal(messages.at(-1).type,'save-complete');
		assert.equal(client.state,ClientState.Idle);
	}finally{m.dispose();}
});

test('global save skips xterm and downgrades SaveBoth when not saving',()=>{
	const m=new XfsmManager({pid:1});
	try{
		m.signalStartupDone();
		const a=connect(m),b=connect(m);
		b.client.properties.setString('Program','XTerm');
		m.saveYourselfGlobal({saveType:2,shutdown:true,interactStyle:0,fast:false},'logout',false);
		assert.equal(a.messages.at(-1).saveType,0);
		assert.equal(b.messages.at(-1).type,'save-complete');
		assert.equal(m.checkClientsSaving(),true);
		m.saveYourselfDone(a.client,true);
		assert.equal(m.checkClientsSaving(),false);
		assert.equal(b.messages.at(-1).type,'die');
	}finally{m.dispose();}
});

test('RestartAnyway shutdown commands finish in order before quit, even on early disconnect',async()=>{
	const {XfsmProperties}=await import('../xfsm-properties.ts');
	const events=[];
	let release;
	const m=new XfsmManager({pid:1,quit:t=>events.push(t),shutdownCommand:async(p,command)=>{
		events.push(command[0]);
		if(command[0]==='first')await new Promise(r=>release=r);
	}});
	try{
		m.signalStartupDone();
		const {client}=connect(m);
		for(const [id,hint] of [['first',1],['skip',0],['second',1]]){
			const p=new XfsmProperties(id,'guest');p.setUchar('RestartStyleHint',hint);p.setStrv('ShutdownCommand',[id]);m.restartProperties.push(p);
		}
		m.saveYourselfGlobal({saveType:2,shutdown:true,interactStyle:0,fast:false},'logout',false);
		m.saveYourselfDone(client,true);m.closeConnection(client);
		assert.deepEqual(events,['first']);
		release();await new Promise(r=>setImmediate(r));
		assert.deepEqual(events,['first','second','logout']);
	}finally{m.dispose();}
});

test('save failure is reported but does not cancel upstream shutdown',async()=>{
	const events=[];
	const m=new XfsmManager({pid:1,storeSession:async()=>{throw Error('write failed')},storeFailed:e=>events.push(e.message),quit:t=>events.push(t)});
	try{
		m.signalStartupDone();
		m.saveYourselfGlobal({saveType:2,shutdown:true,interactStyle:0,fast:false},'logout',true);
		await new Promise(r=>setImmediate(r));
		assert.deepEqual(events,['write failed','logout']);
	}finally{m.dispose();}
});

test('save timeout forcibly closes the client; die timeout quits once',t=>{
	t.mock.timers.enable({apis:['setTimeout']});
	const quits=[];
	const m=new XfsmManager({pid:1,quit:type=>quits.push(type)});
	try{
		m.signalStartupDone();
		const a=connect(m),b=connect(m);
		m.saveYourselfGlobal({saveType:2,shutdown:true,interactStyle:0,fast:false},'logout',false);
		m.saveYourselfDone(b.client,true);
		t.mock.timers.tick(60000);
		assert.equal(a.client.state,ClientState.Disconnected);
		assert.equal(m.state,ManagerState.ShutdownPhase2);
		t.mock.timers.tick(7000);
		assert.deepEqual(quits,['logout']);
		m.closeConnection(b.client);assert.deepEqual(quits,['logout']);
	}finally{m.dispose();}
});

test('dispose keeps property ownership through synchronous ICE close callbacks',()=>{
	const freed=[];
	const m=new XfsmManager({pid:1,freeProperties:p=>freed.push(p.clientId)});
	m.signalStartupDone();
	const c=m.newClient({send(){},close(){m.closeConnection(c)}});
	m.registerClient(c,'guest');const id=c.id;
	m.dispose();
	assert.deepEqual(freed,[id]);
});
