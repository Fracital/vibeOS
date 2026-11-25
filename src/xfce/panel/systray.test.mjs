import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SnConfig} from './plugins/systray/sn-config.js';
import {measureAndAllocate} from './plugins/systray/sn-box.js';
import {SnPlugin} from './plugins/systray/sn-plugin.js';
test('status tray dimensions and hidden item order match config',()=>{
	const c=new SnConfig({'square-icons':true,'hide-new-items':true},48,2,16);
	assert.deepEqual(c.getDimensions(),{iconSize:22,nrows:2,rowSize:24,padding:0});
	assert.equal(c.addKnownItem('a'),true);c.addKnownItem('b');c.setHidden('a',false);
	const items=['a','b'].map(id=>({id,name:id,width:22,height:22}));
	assert.equal(measureAndAllocate(c,items,false,true).length,24);
	assert.deepEqual(measureAndAllocate(c,items,true,true).allocations.map(a=>[a.id,a.x,a.y]),[['b',0,0],['a',0,24]]);
});
test('tray primary menu and secondary activation map to real service actions',async()=>{
	const calls=[];
	const status={list:()=>[{id:'a',menuPath:'/menu',itemIsMenu:false}],contextMenu:async(...a)=>calls.push(['menu',...a]),activate:async(...a)=>calls.push(['activate',...a]),scroll:async(...a)=>calls.push(['scroll',...a])};
	const p=new SnPlugin(new SnConfig({'menu-is-primary':true},26,1,16),status,{},1);
	await p.buttonRelease('a',1,10,20);await p.buttonRelease('a',2,10,20);await p.scrollEvent('a',0,-0.1);
	assert.deepEqual(calls,[['menu','a',10,20],['activate','a',10,20],['scroll','a',-1,'vertical']]);
});
