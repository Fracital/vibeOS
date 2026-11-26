import test from 'node:test';
import assert from 'node:assert/strict';
import {XfsmManager,ManagerState,ManagerQueue,ManagerCompat} from '../xfsm-manager.ts';
import {XfsmProperties} from '../xfsm-properties.ts';
const settings={name:'Default',chooser:false,compatGnome:true,compatKde:false,startAt:true};
test('xfsm_manager_init and class_init start with empty queues, startup state and one quit signal',()=>{
	const m=new XfsmManager({pid:1});
	try{
		assert.equal(m.state,ManagerState.Startup);
		assert.equal(m.getShutdownType(),'logout');
		assert.equal(m.getUseFailsafeMode(),true);
		for(const q of Object.values(ManagerQueue))assert.deepEqual(m.getQueue(q),[]);
		assert.equal(m.getStartAt(),false);
	}finally{m.dispose();}
});
test('xfsm_manager_get_queue, get_compat_startup, get_start_at and environment ownership',()=>{
	const warnings=[];
	const m=new XfsmManager({pid:1,warn:v=>warnings.push(v)});
	m.configure(settings,false);
	assert.equal(m.getSessionName(),'Default');
	assert.equal(m.getUseFailsafeMode(),false);
	assert.equal(m.getQueue(ManagerQueue.Pending),m.pendingProperties);
	assert.equal(m.getQueue(ManagerQueue.Starting),m.startingProperties);
	assert.equal(m.getQueue(ManagerQueue.Restart),m.restartProperties);
	assert.equal(m.getQueue(ManagerQueue.Running),m.runningClients);
	assert.equal(m.getQueue(99),undefined);
	assert.equal(m.getCompatStartup(ManagerCompat.Gnome),true);
	assert.equal(m.getCompatStartup(ManagerCompat.Kde),false);
	assert.equal(m.getCompatStartup(99),false);
	assert.equal(m.getStartAt(),true);
	assert.deepEqual(warnings,['Requested invalid queue type 99','Invalid compat startup type 99']);
	m.setEnvVar('','bad');m.setEnvVar('EMPTY','');m.setEnvVar('SESSION_MANAGER','ice');m.setEnvVar('SESSION_MANAGER','new');
	assert.deepEqual([...m.sessionEnvironment],[['SESSION_MANAGER','new']]);
	m.dispose();assert.equal(m.sessionEnvironment.size,0);
});
test('xfsm_manager_restart schedules once on idle and can cancel before startup',async()=>{
	const m=new XfsmManager({pid:1});
	assert.throws(()=>m.restart(async()=>{}),/Session name not set/);
	m.configure(settings,true);
	const calls=[];
	const ready=m.restart(async()=>{calls.push('start');m.signalStartupDone();});
	assert.deepEqual(calls,[]);
	assert.throws(()=>m.restart(async()=>{}),/cannot restart/);
	await ready;
	assert.deepEqual(calls,['start']);assert.equal(m.state,ManagerState.Idle);
	const cancel=m.restart(async()=>assert.fail('must not start disposed manager'));
	m.dispose();
	await assert.rejects(cancel,/startup cancelled/);
});
test('xfsm_manager_finalize frees all queued and running properties once',()=>{
	const released=[],unexports=[];
	const m=new XfsmManager({pid:1,freeProperties:p=>released.push(p.clientId),finalized:c=>unexports.push(c.id)});
	for(const [q,id] of [[m.pendingProperties,'pending'],[m.startingProperties,'starting'],[m.restartProperties,'restart']])q.push(new XfsmProperties(id,'guest'));
	const c=m.newClient({send(){},close(){}},false,true);
	m.registerClient(c,'guest',undefined,'running');
	m.dispose();m.dispose();
	assert.deepEqual(released,['running','pending','starting','restart']);assert.deepEqual(unexports,['running']);
	for(const q of Object.values(ManagerQueue))assert.deepEqual(m.getQueue(q),[]);
});

test('xfsm_properties_set_default_child_watch transfers ownership, free releases copied property values',async()=>{
	const observed=[];
	const p=new XfsmProperties('client','guest');
	p.pid=42;p.ownsChild=true;p.setStrv('RestartCommand',['app']);
	p.setDefaultChildWatch(async pid=>{observed.push(pid);return 0;});
	p.free(async pid=>{observed.push(pid);return 0;});p.free();
	assert.deepEqual(observed,[42]);assert.equal(p.ownsChild,false);assert.equal(p.get('RestartCommand'),undefined);
});
test('xfsm_manager_handle_old_client_reregister transfers saved properties and calls watch hook',()=>{
	const events=[];
	const m=new XfsmManager({pid:1,reregistered:p=>events.push(['watch',p.clientId]),clientRegistered:c=>events.push(['registered',c.id])});
	const p=new XfsmProperties('old','guest');m.startingProperties.push(p);
	const c=m.newClient({send:m=>events.push([m.type,m.id]),close(){}});
	assert.equal(m.registerClient(c,'guest','missing'),false);
	assert.equal(m.registerClient(c,'guest','old'),true);
	assert.equal(c.properties,p);assert.deepEqual(m.startingProperties,[]);
	assert.deepEqual(events,[['watch','old'],['register-client-reply','old'],['registered','old']]);
	assert.equal(c.state,0);m.dispose();
});
