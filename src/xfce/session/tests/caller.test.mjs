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
