import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmClient } from '../xfsm-client.ts';
import { XfsmProperties } from '../xfsm-properties.ts';
import { XfsmManager } from '../xfsm-manager.ts';
const bytes=s=>new TextEncoder().encode(s);
const prop=(name,...args)=>({name,type:'LISTofARRAY8',vals:args.map(bytes)});

test('xfsm_client_finalize unexports before releasing properties and app ID exactly once',()=>{
	const events=[];
	const client=new XfsmClient({send(){},close(){}},false,true,{
		finalized:c=>events.push([c.id,c.objectPath,c.properties.clientId,c.getAppId()]),
	});
	client.setInitialProperties(new XfsmProperties('one','host'));
	client.setAppId('test');
	const path=client.objectPath;
	client.finalize();client.finalize();
	assert.deepEqual(events,[['one',path,'one','test']]);
	assert.equal(client.properties,undefined);
	assert.equal(client.getAppId(),undefined);
	assert.equal(client.id,'');
	assert.equal(client.objectPath,'');
});
test('xfsm_client_signal_prop_change upstream variant allocation emits no signal; deletion does',async()=>{
	const events=[];
	const c=new XfsmClient({send(){},close(){}},true,false,{propertyChanged:(_c,name,deleted)=>events.push([name,deleted])});
	c.setInitialProperties(new XfsmProperties('one','host'));
	await c.mergeProperties([{name:'Program',type:'ARRAY8',vals:[bytes('test')]},prop('CloneCommand','test'),{name:'Priority',type:'CARD8',vals:[Uint8Array.of(2)]}]);
	assert.equal(c.properties.getString('Program'),'test');
	assert.equal(c.properties.getUchar('Priority',0),2);
	assert.deepEqual(events,[]);
	c.deleteProperties(['Program','missing']);
	assert.deepEqual(events,[['Program',true]]);
});
test('manager finalizes removed clients and preserves their stolen restart properties',()=>{
	const events=[];
	const manager=new XfsmManager({pid:1,finalized:c=>events.push(c.id),failedProperties:p=>events.push(p.clientId)});
	manager.signalStartupDone();
	const c=manager.newClient({send(){},close(){}},false,true);
	assert.equal(manager.registerClient(c,'host',undefined,'client'),true);
	manager.closeConnection(c);
	assert.deepEqual(events,['client','client']);
	assert.equal(c.properties,undefined);
	manager.dispose();
});
