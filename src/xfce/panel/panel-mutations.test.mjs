import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addPanel,removePanel,addItem,removeItem,reorderItems} from './panel-mutations.js';
import {validatePanelProperty} from './panel-preferences-properties.js';
const config={darkMode:false,panels:[{id:1,properties:{},plugins:[{id:2,name:'clock',properties:{}},{id:5,name:'separator',properties:{}}]},{id:3,properties:{},plugins:[]}]};
const fixture=()=>{const writes=[];return {writes,channel:{setProperty:async(...args)=>writes.push(['set',...args]),resetProperty:async(...args)=>writes.push(['reset',...args])}};};
test('add panel and item clear stale config before saving ordered IDs',async()=>{
	const {writes,channel}=fixture();
	assert.equal(await addPanel(config,channel),2);assert.equal(await addItem(config,channel,1,'showdesktop'),1);
	assert.deepEqual(writes,[['reset','/panels/panel-2',true],['set','/panels/panel-2/position','p=0;x=100;y=146','s'],['set','/panels/panel-2/size',48,'u'],['set','/panels',[1,3,2]],['reset','/plugins/plugin-1',true],['set','/plugins/plugin-1','showdesktop','s'],['set','/panels/panel-1/plugin-ids',[2,5,1]]]);
});
test('reorder and removal validate item membership and preserve unrelated panel config',async()=>{
	const {writes,channel}=fixture();
	await reorderItems(config,channel,1,[5,2]);await reorderItems(config,channel,1,[5,5]);
	await removeItem(config,channel,1,2);await removePanel(config,channel,1);
	assert.deepEqual(writes,[['set','/panels/panel-1/plugin-ids',[5,2]],['set','/panels/panel-1/plugin-ids',[5]],['reset','/plugins/plugin-2',true],['set','/panels',[3]],['reset','/panels/panel-1',true],['reset','/plugins/plugin-2',true],['reset','/plugins/plugin-5',true]]);
});
test('panel property types match upstream window binding table',()=>{
	assert.equal(validatePanelProperty('length',33.5).type,'d');
	assert.equal(validatePanelProperty('dark-mode',true).type,'b');
	assert.equal(validatePanelProperty('nrows',7),undefined);
	assert.equal(validatePanelProperty('size',16).type,'u');
	assert.equal(validatePanelProperty('position','p=0;x=0;y=0'),undefined);
});
