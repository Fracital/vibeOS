import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LauncherPlugin,LauncherArrow,defaultArrowType,sizeChanged} from './plugins/launcher/launcher.js';
test('launcher arrow defaults and size request',()=>{
	assert.equal(defaultArrowType(0,true),LauncherArrow.East);
	assert.equal(defaultArrowType(0,false,true),LauncherArrow.North);
	assert.deepEqual(sizeChanged(48,2,LauncherArrow.East,true,true),{width:36,height:24});
});
test('launcher loads guest local desktop files and passes URI list',async()=>{
	const calls=[];
	const service={env:{HOME:'/home/user',LANG:'C'},fs:{readFile:async path=>{
		assert.ok(path.endsWith('/xfce4/panel/launcher-2/test.desktop'));
		return new TextEncoder().encode('[Desktop Entry]\nType=Application\nName=Test\nExec=test %U\nIcon=test\n');
	}},garcon:{listApplications:async()=>[]},icons:{lookup:async name=>({url:name})},launcher:{launch:async(entry,options)=>calls.push([entry.name,options])}};
	const plugin=new LauncherPlugin(service,2,{items:['test.desktop']},1,24,async()=>{});
	await plugin.itemsLoad();
	assert.deepEqual((await plugin.snapshot()).items,[{key:'test.desktop',name:'Test',comment:'',icon:'test'}]);
	await plugin.itemExec('test.desktop',['file:///tmp/test']);
	assert.deepEqual(calls,[['Test',{uris:['file:///tmp/test']}]]);
});
