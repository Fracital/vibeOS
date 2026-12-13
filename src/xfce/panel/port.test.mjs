import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start,parsePanelEvent,methods,PANEL_SIGNALS,panelSignalHandler,PanelSessionClient} from './port-service.js';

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

test('panelSignalHandler restarts on SIGUSR1 and quits cleanly on SIGTERM/SIGINT/SIGQUIT/SIGABRT',()=>{
	const events=[];
	assert.equal(panelSignalHandler(PANEL_SIGNALS.SIGUSR1,r=>events.push(['usr1',r])),true);
	assert.equal(panelSignalHandler(PANEL_SIGNALS.SIGTERM,r=>events.push(['term',r])),true);
	assert.equal(panelSignalHandler(PANEL_SIGNALS.SIGINT,r=>events.push(['int',r])),true);
	assert.equal(panelSignalHandler(PANEL_SIGNALS.SIGQUIT,r=>events.push(['quit',r])),true);
	assert.equal(panelSignalHandler(PANEL_SIGNALS.SIGABRT,r=>events.push(['abrt',r])),true);
	assert.equal(panelSignalHandler(12,r=>events.push(['other',r])),false);
	assert.deepEqual(events,[['usr1',true],['term',false],['int',false],['quit',false],['abrt',false]]);
});

test('PanelSessionClient handles replaced, quit and requestShutdown',async()=>{
	const calls=[],events=[];
	let onBusSignal;
	const bus={
		call:async(dest,path,iface,member,sig,args)=>{calls.push({dest,path,iface,member,sig,args});return [];},
		subscribe:(_match,cb)=>{onBusSignal=cb;return()=>{onBusSignal=undefined;};},
	};
	const sm=new PanelSessionClient({
		bus,
		env:{SESSION_MANAGER:'local/unix:@/tmp/.ICE-unix/1'},
		clientId:'panel-1',
		onReplaced:()=>events.push('replaced'),
		onQuit:()=>events.push('quit'),
	});
	assert.equal(await sm.connect(),true);
	assert.equal(sm.isConnected(),true);
	await sm.requestShutdown();
	assert.equal(calls.length,1);
	assert.equal(calls[0].member,'Logout');
	onBusSignal({member:'ClientReplaced',signature:'s',args:['panel-1']});
	assert.equal(sm.restartStyle,'never');
	onBusSignal({member:'StateChanged',signature:'uu',args:[1,4]});
	assert.deepEqual(events,['replaced','quit']);
	sm.dispose();
	assert.equal(sm.isConnected(),false);
});

test('panel start installs catch dispositions for SIGTERM/SIGINT/SIGUSR1 and handles signals',async()=>{
	const dispositions=[],exits=[],trace=[];
	let signalCb;
	const config={'/configver':2,'/panels':[1],'/panels/panel-1/position':'p=8;x=0;y=0','/panels/panel-1/plugin-ids':[]};
	const services={
		bus:{exportObject:()=>()=>trace.push('unexport'),requestName:async name=>trace.push('own:'+name),releaseName:async name=>trace.push('release:'+name)},
		xfconf:{channel:()=>({getProperties:async()=>config,getProperty:async(p,f)=>p in config?config[p]:f,hasProperty:async p=>p in config,setProperty:async()=>{},resetProperty:async()=>{},connect:()=>1,disconnect:()=>{}})},
		icons:{lookup:async()=>({url:''}),subscribe:()=>()=>{}},garcon:{subscribe:()=>()=>{}},
		display:{monitors:()=>[{primary:true,scale:1}]},launcher:{spawn:async()=>1,openUri:async()=>{}},
		windows:{list:()=>[],getShowingDesktop:()=>false,showDesktop:async()=>{},subscribe:()=>()=>{}},
	};
	const host={openView:async opts=>trace.push(opts.kind),setPreferDark:async()=>{},closeView:async()=>trace.push('close')};
	const proc={
		pid:77,
		stdout:async()=>{},
		stderr:async()=>{},
		setSignalDisposition:async(sig,disp)=>dispositions.push([sig,disp]),
		onSignal:cb=>{signalCb=cb;return()=>{signalCb=undefined;};},
		exit:async code=>exits.push(code),
	};
	const handle=await start(host,{argv:['xfce4-panel'],id:'panel',services,process:proc,send:()=>{}});
	assert.ok(dispositions.some(([s,d])=>s===PANEL_SIGNALS.SIGTERM&&d==='catch'));
	assert.ok(dispositions.some(([s,d])=>s===PANEL_SIGNALS.SIGINT&&d==='catch'));
	assert.ok(dispositions.some(([s,d])=>s===PANEL_SIGNALS.SIGUSR1&&d==='catch'));
	signalCb(PANEL_SIGNALS.SIGUSR1);
	await new Promise(resolve=>setTimeout(resolve,20));
	assert.deepEqual(trace.slice(-2),['close','dock']);
	signalCb(PANEL_SIGNALS.SIGTERM);
	await new Promise(resolve=>setTimeout(resolve,20));
	assert.deepEqual(exits,[0]);
	await handle.dispose();
});
