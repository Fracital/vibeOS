import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmInhibition, InhibitionFlag } from '../xfsm-inhibition.ts';
import { XfsmInhibitor, inhibitedSessionActions } from '../xfsm-inhibitor.ts';
test('inhibition properties and cookie lookup follow upstream store',()=>{
	const store=new XfsmInhibitor();
	const inhibition=new XfsmInhibition('editor',20,InhibitionFlag.Logout,'unsaved',17);
	assert.equal(inhibition.getAppId(),'editor');
	assert.equal(inhibition.getReason(),'unsaved');
	assert.equal(inhibition.getToplevelXid(),20);
	assert.equal(inhibition.getCookie(),17);
	assert.ok(store.isEmpty());
	assert.ok(store.add(inhibition));
	assert.ok(!store.isEmpty());
	assert.ok(store.hasFlags(InhibitionFlag.Logout|InhibitionFlag.Suspend));
	assert.ok(!store.hasFlags(InhibitionFlag.Suspend));
	assert.equal(store.remove(18),false);
	assert.equal(store.remove(17),true);
	assert.ok(store.isEmpty());
	store.dispose();
});
test('session shutdown queries use the shared inhibition store',async()=>{
	const store=new XfsmInhibitor(),calls=[];
	const actions=inhibitedSessionActions({
		capabilities:async()=>({logout:true,restart:true,shutdown:true,suspend:true,hibernate:true,'switch-user':true,lock:true}),
		invoke:async action=>calls.push(action),
	},store);
	const inhibition=new XfsmInhibition('editor',0,InhibitionFlag.Logout|InhibitionFlag.Suspend,'busy',23);
	store.add(inhibition);
	assert.deepEqual(await actions.capabilities(),{logout:false,restart:false,shutdown:false,suspend:false,hibernate:false,'switch-user':true,lock:true});
	await assert.rejects(actions.invoke('logout'),/unavailable/);
	await actions.invoke('lock');
	store.remove(23);
	await actions.invoke('logout');
	assert.deepEqual(calls,['lock','logout']);
});
