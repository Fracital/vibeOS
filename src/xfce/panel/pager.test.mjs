import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PagerPlugin } from './plugins/pager/pager.js';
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
