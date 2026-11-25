import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ActionsPlugin,defaultArray} from './plugins/actions/actions.js';
const make=properties=>{
	const calls=[],confirmations=[];
	const services={env:{USER:'user'},fs:{readFile:async()=>new TextEncoder().encode('user:x:1000:1000:Real User:/home/user:/bin/sh')},
		session:{capabilities:async()=>({lock:true,logout:true,suspend:false,shutdown:true}),invoke:async action=>calls.push(['invoke',action])},
		bus:{call:async(...args)=>{calls.push(args);return [false];}},icons:{lookup:async name=>({url:name})}};
	const plugin=new ActionsPlugin(services,properties,1,16,state=>confirmations.push(state),message=>{throw Error(message);});
	return {plugin,calls,confirmations};
};
test('actions entries, labels, sensitivity and logout arguments',async()=>{
	const {plugin,calls}=make({});
	const state=await plugin.snapshot();
	assert.equal(state.title,'Real User');
	assert.deepEqual(state.items.map(i=>'+'+i.name),defaultArray.filter(s=>s.startsWith('+')));
	assert.equal(state.items.find(i=>i.name==='suspend').allowed,false);
	await plugin.actionActivate('logout');
	assert.deepEqual(calls.at(-1).slice(3),['Logout','bb',[true,true]]);
});
test('action confirmation can cancel or accept before calling session',async()=>{
	const {plugin,calls,confirmations}=make({items:['+shutdown']});
	await plugin.snapshot();await plugin.actionActivate('shutdown');
	assert.equal(confirmations[0].remaining,30);
	await plugin.respond(false);assert.equal(calls.length,1);
	await plugin.actionActivate('shutdown');await plugin.respond(true,true);
	assert.deepEqual(calls.at(-1).slice(3),['Shutdown','b',[false]]);
	plugin.dispose();
});
