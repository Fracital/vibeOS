import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start,parsePanelEvent,methods} from './port-service.js';

test('panel plugin-event parser preserves GVariant signature and values',()=>{
	assert.deepEqual(parsePanelEvent('showdesktop:show'),['showdesktop','show',{signature:'y',value:0}]);
	assert.deepEqual(parsePanelEvent('applicationsmenu:popup:bool:true'),['applicationsmenu','popup',{signature:'b',value:true}]);
	assert.deepEqual(parsePanelEvent('test:event:int:-12'),['test','event',{signature:'x',value:-12n}]);
	assert.throws(()=>parsePanelEvent('test:invalid:nope:1'),/Invalid hint type/);
	assert.throws(()=>parsePanelEvent('test'),/Invalid plugin event syntax/);
});
test('native descriptor exports real panel bus contract and cleans up its view and name',async()=>{
	const trace=[],messages=[];
	let handlers,changed,showing=false;
	const themes=[];
	const config={'/configver':2,'/panels/dark-mode':true,'/panels':[1],'/panels/panel-1/position':'p=8;x=0;y=0','/panels/panel-1/plugin-ids':[2],'/plugins/plugin-2':'showdesktop'};
	const writes=[];
	const services={
		bus:{exportObject(path,name,fn,opts){assert.equal(path,'/org/xfce/Panel');assert.equal(name,'org.xfce.Panel');assert.deepEqual(opts.methods,methods);handlers=fn;return()=>trace.push('unexport');},requestName:async name=>trace.push('own:'+name),releaseName:async name=>trace.push('release:'+name)},
		xfconf:{channel:()=>({getProperties:async()=>config,getProperty:async(path,fallback)=>path in config?config[path]:fallback,hasProperty:async path=>path in config,
			setProperty:async(...args)=>writes.push(args),resetProperty:async(...args)=>writes.push(['reset',...args]),connect:(_signal,fn)=>{changed=fn;return 1;},disconnect:()=>{}})},
		icons:{lookup:async()=>({url:''}),subscribe:()=>()=>{}},garcon:{subscribe:()=>()=>{}},
		display:{monitors:()=>[{primary:true,scale:1}]},launcher:{spawn:async()=>1,openUri:async()=>{}},
		windows:{list:()=>[],getShowingDesktop:()=>showing,showDesktop:async value=>{showing=value;},subscribe:()=>()=>{}},
	};
	const host={openView:async opts=>{trace.push(opts.kind);themes.push(opts.preferDark);},setPreferDark:async value=>themes.push(value),closeView:async()=>trace.push('close')};
	const handle=await start(host,{argv:['xfce4-panel'],id:'panel',services,send:(type,payload)=>messages.push({type,payload})});
	assert.deepEqual(trace,['own:org.xfce.Panel','dock']);
	assert.deepEqual(themes,[true]);
	config['/panels/dark-mode']=false;changed();await new Promise(resolve=>setTimeout(resolve,0));
	assert.deepEqual(themes,[true,false]);
	// panel_application_load ran after the view's ready without writing
	assert.deepEqual(writes,[]);
	assert.equal(messages.find(m=>m.type==='snapshot').payload.config.panels[0].id,1);
	await handlers.DisplayPreferencesDialog([1,0]);assert.equal(messages.at(-1).type,'open-preferences');
	assert.deepEqual(await handlers.PluginEvent(['showdesktop-2','show',{signature:'b',value:true}]),[true]);assert.equal(showing,true);
	assert.deepEqual(await handlers.PluginEvent(['absent','show',{signature:'b',value:true}]),[false]);
	// a Save is SAVE_EVERYTHING: the ids and the plugin type names
	await handlers.Save([]);
	assert.deepEqual(writes,[['/plugins/plugin-2','showdesktop','s'],['/panels/panel-1/plugin-ids',[2],'av','i'],['/panels',[1],'av','i']]);
	await handlers.Terminate([true]);assert.deepEqual(trace.slice(-2),['close','dock']);
	await handle.dispose();assert.deepEqual(trace.slice(-3),['close','unexport','release:org.xfce.Panel']);
});
