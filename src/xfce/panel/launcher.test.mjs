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

test('unresolved launcher IDs survive early scans and move-first',async()=>{
	const saves=[],launches=[];
	const missing='not-yet-mirrored.desktop';
	const service={env:{HOME:'/home/user',LANG:'C'},fs:{
		readFile:async path=>{
			if(path.endsWith('/ready.desktop'))return new TextEncoder().encode('[Desktop Entry]\nType=Application\nName=Ready\nExec=ready\nIcon=ready\n');
			if(path.endsWith('/second.desktop'))return new TextEncoder().encode('[Desktop Entry]\nType=Application\nName=Second\nExec=second\nIcon=second\n');
			throw Error('ENOENT');
		}
	},garcon:{listApplications:async()=>[]},icons:{lookup:async name=>({url:name})},launcher:{launch:async e=>launches.push(e.name)}};
	const plugin=new LauncherPlugin(service,2,{items:[missing,'ready.desktop','second.desktop'],'move-first':true},1,24,async(keys,expected)=>saves.push([keys,expected]));
	await plugin.itemsLoad();await plugin.persistMigratedItems();
	assert.deepEqual(saves,[]);
	await plugin.itemExec('second.desktop');
	assert.deepEqual(launches,['Second']);
	assert.deepEqual(saves,[[['second.desktop',missing,'ready.desktop'],[missing,'ready.desktop','second.desktop']]]);
});
