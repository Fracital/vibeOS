import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PagerPlugin, broadwayWorkspaceNames } from './plugins/pager/pager.js';
import { rebuildIdle } from './plugins/pager/pager-buttons.js';
test('pager buttons follow workspace names, numbering and transposed grid', () => {
	const state = {workspaces:[{id:0,name:'One'},{id:1,name:''},{id:2,name:'Three'}],active:1,rows:2,numbering:true};
	assert.deepEqual(rebuildIdle(state,false).map(b=>[b.label,b.left,b.top,b.active]),[['1 - One',0,0,false],['2 - Workspace 2',1,0,true],['3 - Three',0,1,false]]);
	assert.deepEqual(rebuildIdle(state,true).map(b=>[b.left,b.top]),[[0,0],[0,1],[1,0]]);
});
test('pager scroll uses WM workspace order, wrapping and disabled setting', async () => {
	const calls=[]; let active=4;
	const wm={listWorkspaces:()=>[{id:4,name:'A'},{id:8,name:'B'}],getWorkspace:()=>active,activateWorkspace:async id=>{calls.push(id);active=id;}};
	await new PagerPlugin(wm,{}).scrollEvent(0,-1);
	await new PagerPlugin(wm,{'wrap-workspaces':true}).scrollEvent(0,-1);
	await new PagerPlugin(wm,{'workspace-scrolling':false}).scrollEvent(1,0);
	await new PagerPlugin(wm,{}).workspaceButtonToggled(4);
	assert.deepEqual(calls,[8,4]);
});

test('Broadway dummy single workspace uses its upstream name without mutating the WM',()=>{
	const original=[{id:0,name:'Workspace 1'}];
	assert.deepEqual(broadwayWorkspaceNames(original),[{id:0,name:'Workspace 0'}]);
	assert.equal(original[0].name,'Workspace 1');
	assert.deepEqual(broadwayWorkspaceNames([{id:0,name:''}]),[{id:0,name:'Workspace 0'}]);
	assert.deepEqual(broadwayWorkspaceNames([{id:0,name:'   '}]),[{id:0,name:'Workspace 0'}]);
	assert.deepEqual(broadwayWorkspaceNames([{id:0,name:'Development'}]),[{id:0,name:'Development'}]);
	const multiple=[{id:0,name:'Workspace 1'},{id:1,name:'Workspace 2'}];
	assert.deepEqual(broadwayWorkspaceNames(multiple),multiple);
	const wm={listWorkspaces:()=>original,getWorkspace:()=>0};
	const state=new PagerPlugin(wm,{numbering:true}).snapshot();
	assert.deepEqual(rebuildIdle(state,false).map(b=>[b.id,b.label,b.active]),[[0,'1 - Workspace 0',true]]);
});
