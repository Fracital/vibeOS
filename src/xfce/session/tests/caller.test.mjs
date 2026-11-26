import test from 'node:test';
import assert from 'node:assert/strict';
import { XfsmClient } from '../xfsm-client.ts';
import { XfsmProperties } from '../xfsm-properties.ts';
import { dbusGetCallerInfo, saveCallerProgram, saveCallerDesktop } from '../xfsm-caller.ts';

test('caller PID follows upstream unavailable-credential fallback', async () => {
	assert.equal(await dbusGetCallerInfo({busCall:async()=>{throw Error('UnixProcessIdUnknown');}},':1.9'),0);
	assert.equal(await dbusGetCallerInfo({busCall:async()=>[23]},':1.9'),23);
	assert.equal(await dbusGetCallerInfo({busCall:async()=>[-1]},':1.9'),0);
});
test('client metadata uses guest process and installed desktop file only', async () => {
	const client=new XfsmClient({send(){},close(){}},false,true);
	client.setInitialProperties(new XfsmProperties('id','host'));
	const services={
		fs:{stat:async()=>{throw Error('not found');}},
		processes:{list:async()=>[{pid:12,name:'mousepad'}]},
		garcon:{listApplications:async()=>[{id:'mousepad.desktop',path:'/usr/share/applications/mousepad.desktop'}]},
	};
	await saveCallerDesktop(client,'org.xfce.mousepad',services);
	await saveCallerProgram(client,12,services);
	assert.equal(client.properties.getString('ProcessID'),'12');
	assert.equal(client.properties.getString('Program'),'mousepad');
	assert.equal(client.properties.getString('_GSM_DesktopFile'),'/usr/share/applications/mousepad.desktop');
	await saveCallerProgram(client,0,services);
	assert.equal(client.properties.getString('ProcessID'),'0');
});

test('first app id is retained and guest exe basename takes precedence over comm', async () => {
 const client = new XfsmClient({send(){},close(){}},false,true);
 client.setInitialProperties(new XfsmProperties('id','host'));
 const services = {
  fs:{stat:async()=>{throw Error('not found');},readlink:async(path)=>{assert.equal(path,'/proc/42/exe');return '/usr/bin/real-program';}},
  processes:{list:async()=>{throw Error('comm must not be queried when exe exists');}},
  garcon:{listApplications:async()=>[{id:'example.desktop',path:'/usr/share/applications/example.desktop'}]}
 };
 await saveCallerDesktop(client,'',services);
 assert.equal(client.getAppId(),undefined);
 await saveCallerDesktop(client,'org.example',services);
 await saveCallerDesktop(client,'org.other',services);
 assert.equal(client.getAppId(),'org.example');
 await saveCallerProgram(client,42,services);
 assert.equal(client.properties.getString('Program'),'real-program');
 assert.equal(client.properties.getString('_GSM_DesktopFile'),'/usr/share/applications/example.desktop');
});
