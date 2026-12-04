// Thunar as a GtkApplication process (thunar-application.ts and
// thunar-application-host.ts): primary and remote invocations, each on its
// own connection to the in-process JS session bus
// (wasm/xfce/dbus-wasm/gdbus-daemon.mjs), with a mocked view host, guest fs
// and window worker. Run: node --test src/xfce/thunar/tests/application-gapp.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
import {GDBusDaemon} from '../../../../wasm/xfce/dbus-wasm/gdbus-daemon.mjs';
import {DBusWasmRouter} from '../../../../wasm/xfce/dbus-wasm/dbus-wasm-host.mjs';
import {DBusClient} from '../../../../wasm/xfce/dbus-wasm/dbus-js-client.mjs';
import {readBody} from '../../../../wasm/xfce/dbus-wasm/dbus-wire.mjs';

// sources use bundler-style extensionless imports and, in places, parameter
// properties that Node's strip-only loader rejects
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.startsWith('file:')||!url.endsWith('.ts'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {NativeBus}=await import('../../../vgtk/platform/bus.ts');
const {runThunar}=await import('../thunar-application-host.ts');
const {port}=await import('../port.ts');
const {NativePortRegistry}=await import('../../../vgtk/platform/nativePorts.ts');

const tick=(ms=10)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(check,what)=>{for(let i=0;i<300;i++){if(check())return;await tick(5);}assert.fail('timed out waiting for '+what);};
const decoder=new TextDecoder();

function session(services=[],onActivate=null){
	const router=new DBusWasmRouter(),daemon=new GDBusDaemon({services,onActivate:onActivate&&(request=>onActivate(request))});
	router.registerBus('session',peer=>daemon.accept(peer));
	const peers=[];
	return {
		router,
		process(){return {async connectBus(){const peer=await DBusClient.connect(router);peers.push(peer);const bus=new NativeBus(peer,readBody);await bus.initialize();return bus;}};},
		async client(){const peer=await DBusClient.connect(router);peers.push(peer);return peer;},
		close(){for(const peer of peers)try{peer.close();}catch{}},
	};
}
// guest fs: directories and regular files by path
function guestFs(entries={}){
	const paths=new Map([['/',{directory:true}],['/home',{directory:true}],['/home/user',{directory:true}],['/tmp',{directory:true}],['/tmp/file',{directory:false}],
		...Object.entries(entries)]);
	const enoent=path=>Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});
	return {
		paths,
		async stat(path){const entry=paths.get(path);if(!entry)throw enoent(path);return {size:0,mtime:1,kind:entry.directory?'directory':'regular',...entry};},
		async readDir(path){const prefix=path==='/'?'/':path+'/';return [...paths.keys()].filter(p=>p!==path&&p.startsWith(prefix)&&!p.slice(prefix.length).includes('/')).map(p=>p.slice(prefix.length));},
		async readFile(path){const entry=paths.get(path);if(!entry||entry.text===undefined)throw enoent(path);return new TextEncoder().encode(entry.text);},
		watch(){return ()=>{};},
	};
}
// the view host: one record per WM toplevel; a mapped view sends window-init
function viewHost(){
	const windows=[];
	let next=1;
	return {
		windows,
		host:{
			async open(){throw Error('Thunar maps toplevels with openWindow');},
			send(){},async close(){},
			async openWindow(options,receive,onClose){
				const window={id:'cli:'+next++,options,sent:[],titles:[],closed:false,receive,
					send(type,payload){window.sent.push([type,payload]);
						// the view closes an application dialog (thunar_dialogs_show_error) at once
						if(type==='app-message-dialog')queueMicrotask(()=>void receive({type:'app-message-dialog-response',payload:{id:payload.id,response:-7}}));},
					async setTitle(title){window.titles.push(title);},
					async close(){window.closed=true;},
					userClose(){return onClose();},
				};
				windows.push(window);
				queueMicrotask(()=>void receive({type:'window-init'}));
				return window;
			},
		},
	};
}
// the window worker: records what the application tells it
function workers(){
	const list=[];
	return {
		list,
		async create(context,setTitle,openNewWindow){
			const worker={context,openNewWindow,received:[],disposed:false,tab:0,
				async receive(message){
					worker.received.push(message);
					if(message.type==='window-init'){worker.tab++;context.send('tabs',{pages:[{id:worker.tab}],activeId:worker.tab});await setTitle?.('Thunar window');}
					if(message.type==='new-tab'){worker.tab++;context.send('tabs',{pages:[],activeId:worker.tab});}
				},
				dispose(){worker.disposed=true;},
			};
			list.push(worker);
			return worker;
		},
	};
}
function services(fs,launched=[]){
	return {
		fs,env:{HOME:'/home/user',LANG:'C.UTF-8'},
		xfconf:{channel(){return null;}},
		icons:{async lookup(){return undefined;},setTheme(){},subscribe(){return ()=>{};}},
		launcher:{
			async spawn(argv,options){launched.push(['spawn',argv,options?.cwd??null]);return 42;},
			async openUri(uri){launched.push(['open',uri]);},
			async launch(){},async spawnCapture(){throw Error('unused');},
		},
	};
}
function invocation(argv,{cwd='/home/user',pid=100}={}){
	const out={stdout:'',stderr:''},controller=new AbortController();
	return {
		out,controller,
		io:{pid,argv,cwd,env:{HOME:'/home/user'},signal:controller.signal,stdin:(async function*(){})(),
			async stdout(bytes){out.stdout+=decoder.decode(bytes);},async stderr(bytes){out.stderr+=decoder.decode(bytes);},
			isatty(){return false;},terminalSize(){return undefined;},onSignal(){return ()=>{};}},
	};
}
function thunar(s,argv,{fs=guestFs(),view=viewHost(),worker=workers(),launched=[],cwd,display=true}={}){
	const call=invocation(argv,{cwd});
	const done=runThunar(call.io,services(fs,launched),display?view.host:undefined,s.process(),{createWorker:worker.create});
	return {...call,done,view,worker,launched,fs};
}

test('the descriptor routes both program names through cli and claims no bus names', ()=>{
	assert.deepEqual(port.replaces,['thunar','Thunar']);
	assert.deepEqual(port.cli.names,['thunar','Thunar']);
	assert.deepEqual(port.busNames,[]);
	const registry=new NativePortRegistry([port]);
	assert.equal(registry.route('?native-thunar=1',['/usr/bin/Thunar','/tmp']),'cli');
	assert.equal(registry.route('?native-thunar=1',['thunar']),'cli');
	assert.equal(typeof port.start,'function');
});

test('a second Thunar opens its window in the primary and exits 0', async()=>{
	const s=session();
	try{
		const view=viewHost(),worker=workers();
		const primary=thunar(s,['Thunar','/home/user'],{view,worker});
		await until(()=>view.windows.length===1&&worker.list[0]?.received.length,'the first window');
		assert.equal(view.windows[0].options.title,'Thunar');
		assert.equal(view.windows[0].options.iconName,'org.xfce.thunar');
		assert.deepEqual(worker.list[0].received[0],{type:'window-init',payload:'file:///home/user'});
		assert.equal(worker.list[0].context.id,'cli:1');
		await until(()=>view.windows[0].titles.length,'the title');
		assert.deepEqual(view.windows[0].titles,['Thunar window']);
		assert.deepEqual(view.windows[0].sent[0],['tabs',{pages:[{id:1}],activeId:1}]);

		const probe=await s.client();
		for(const name of ['org.xfce.Thunar','org.xfce.FileManager','org.freedesktop.FileManager1'])
			assert.deepEqual(await probe.busCall('NameHasOwner','s',[name]),[true],name);

		// the remote resolves its relative argument against its own cwd
		const remoteView=viewHost();
		const remote=thunar(s,['thunar','..'],{view:remoteView,cwd:'/tmp/'});
		assert.deepEqual(await remote.done,{code:0});
		assert.equal(remoteView.windows.length,0);
		await until(()=>view.windows.length===2&&worker.list[1]?.received.length,'the second window');
		assert.deepEqual(worker.list[1].received[0],{type:'window-init',payload:'file:///'});

		// a regular file opens its folder and selects it, not executing it
		const third=thunar(s,['thunar','/tmp/file'],{view:viewHost()});
		assert.deepEqual(await third.done,{code:0});
		await until(()=>worker.list[2]?.received.length>=2,'the selection');
		assert.deepEqual(worker.list[2].received,[{type:'window-init',payload:'file:///tmp'},
			{type:'tab-event',payload:{id:1,type:'scroll-to-file',payload:{uri:'file:///tmp/file',select:true,useAlign:true,rowAlign:0.1,colAlign:0.1}}}]);

		// a bad name fails the whole request: printed to the remote, shown by the primary
		const missing=thunar(s,['thunar','/tmp/file','nothing'],{view:viewHost(),cwd:'/tmp'});
		assert.deepEqual(await missing.done,{code:0});
		assert.equal(missing.out.stderr,'Thunar: Failed to open "nothing": Error when getting information for file \u201c/tmp/nothing\u201d: No such file or directory\n');
		// thunar_dialogs_show_error on the topmost window, not the primary's stderr
		assert.equal(primary.out.stderr,'');
		const shown=view.windows.flatMap(w=>w.sent).filter(([type])=>type==='app-message-dialog').map(([,payload])=>payload.spec);
		assert.deepEqual(shown,[{title:'Error',messageType:'error',text:'Failed to open "nothing".',secondaryText:'Error when getting information for file \u201c/tmp/nothing\u201d: No such file or directory.',buttons:[['_Close',-7]],defaultResponse:-7}]);
		assert.equal(view.windows.length,3);

		// File > New Window uses the primary application, not a new process.
		const inherited={history:{back:[{uri:'file:///',displayName:'/'}],forward:[]},firstVisible:'file:///home/user/a'};
		await worker.list[0].openNewWindow('file:///home/user',inherited);
		await until(()=>worker.list[3]?.received.length,'the new window action');
		assert.deepEqual(worker.list[3].received[0],{type:'window-init',payload:'file:///home/user'});
		assert.equal(view.windows.length,4);
		await until(()=>worker.list[3].received.length>=2,'inherited window state');
		assert.deepEqual(worker.list[3].received[1],{type:'inherit-new-window',payload:{directory:'file:///home/user',state:inherited}});

		// closing every window ends the primary and releases its names
		for(const window of [...view.windows])await window.userClose();
		assert.deepEqual(await primary.done,{code:0});
		assert.ok(view.windows.every(window=>window.closed));
		assert.ok(worker.list.every(w=>w.disposed));
		for(const name of ['org.xfce.Thunar','org.xfce.FileManager','org.freedesktop.FileManager1'])
			assert.deepEqual(await probe.busCall('NameHasOwner','s',[name]),[false],name);
	}finally{s.close();}
});

test('the last tab closing destroys its window', async()=>{
	const s=session();
	try{
		const view=viewHost(),worker=workers();
		const primary=thunar(s,['thunar'],{view,worker});
		await until(()=>worker.list[0]?.received.length,'the window');
		assert.deepEqual(worker.list[0].received[0],{type:'window-init',payload:'file:///home/user'});
		worker.list[0].context.send('close-window');
		assert.deepEqual(await primary.done,{code:0});
		assert.equal(view.windows[0].closed,true);
	}finally{s.close();}
});

test('--daemon keeps the primary alive without windows and --quit ends it', async()=>{
	const s=session();
	try{
		const view=viewHost();
		const primary=thunar(s,['Thunar','--daemon'],{view});
		let ended=false;void primary.done.then(()=>{ended=true;});
		await tick(50);
		assert.equal(ended,false);
		assert.equal(view.windows.length,0);
		const quit=thunar(s,['Thunar','-q'],{view:viewHost()});
		assert.deepEqual(await quit.done,{code:0});
		assert.deepEqual(await primary.done,{code:0});
		assert.equal(view.windows.length,0);
	}finally{s.close();}
});

// thunar-session-client.c with ENABLE_SESSION_MANAGEMENT: the JS
// xfce4-session's failsafe session starts "Thunar --daemon" and waits for it
// to register (xfsm-startup.ts); before, it never did and the next priority
// group (xfdesktop) waited the whole 8 s STARTUP_TIMEOUT on every boot.
test('--daemon registers with xfce4-session and a user quit discards it', async()=>{
	const s=session();
	const {XfsmManager}=await import('../../session/xfsm-manager.ts');
	const {XfsmDbus}=await import('../../session/xfsm-dbus.ts');
	let daemon;
	const manager=new XfsmManager({
		pid:1,
		clientRegistered:client=>daemon.clientRegistered(client),
		finalized:client=>daemon.clientFinalized(client),
		stateChanged:(client,old,state)=>daemon.clientStateChanged(client,old,state),
		stateChangedManager:(state,old)=>daemon.managerStateChanged(state,old),
		propertyChanged:(client,name,deleted)=>daemon.propertyChanged(client,name,deleted),
		quit:()=>{},
	});
	daemon=new XfsmDbus(await s.client(),manager,readBody,{
		actions:{capabilities:async()=>({}),invoke:async()=>{}},env:()=>({}),
		logout:async()=>{},shutdown:async()=>{},checkpoint:()=>{},report:error=>{throw error;},
	});
	await daemon.start();
	manager.signalStartupDone();
	try{
		const view=viewHost();
		const primary=thunar(s,['Thunar','--daemon'],{view});
		await until(()=>manager.runningClients.some(client=>client.properties?.getStrv('RestartCommand')),'Thunar registration');
		const client=manager.runningClients[0];
		assert.equal(manager.runningClients.length,1);
		assert.deepEqual(client.properties.getStrv('RestartCommand'),['Thunar','--daemon','--sm-client-id',client.id]);
		assert.equal(client.properties.getString('Program'),'Thunar');
		assert.equal(client.properties.getString('ProcessID'),'100');
		assert.equal(view.windows.length,0);
		// --quit is the user quitting: finalize discards the client
		const quit=thunar(s,['Thunar','-q'],{view:viewHost()});
		assert.deepEqual(await quit.done,{code:0});
		assert.deepEqual(await primary.done,{code:0});
		await until(()=>manager.runningClients.length===0,'Thunar discarded from the session');
	}finally{
		manager.dispose();
		await daemon.dispose();
		s.close();
	}
});

test('--version prints the upstream text locally, without registering', async()=>{
	const s=session();
	try{
		const version=thunar(s,['thunar','-V']);
		assert.deepEqual(await version.done,{code:0});
		assert.equal(version.out.stdout,'thunar 4.21.7 (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Thunar development team. All rights reserved.\n\n'+
			'Written by Benedikt Meurer <benny@xfce.org>.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/thunar/-/issues>.\n');
		const probe=await s.client();
		assert.deepEqual(await probe.busCall('NameHasOwner','s',['org.xfce.Thunar']),[false]);
	}finally{s.close();}
});

test('GOption errors and help name the program Thunar; main still returns 0', async()=>{
	const s=session();
	try{
		const bad=thunar(s,['thunar','--nope']);
		assert.deepEqual(await bad.done,{code:0});
		assert.equal(bad.out.stderr,'Unknown option --nope\n');
		const help=thunar(s,['thunar','--help']);
		assert.deepEqual(await help.done,{code:0});
		assert.match(help.out.stdout,/^Usage:\n  Thunar \[OPTION\u2026\] \[URL \u2026\]\n\nArguments:\n  URL                        Location to open\n/);
		assert.match(help.out.stdout,/  -B, --bulk-rename +Open the bulk rename dialog\n/);
		assert.match(help.out.stdout,/  -V, --version +Print version information and exit\n/);
		assert.doesNotMatch(help.out.stdout,/sm-client-id/);
		// byte for byte what the wasm Thunar c5787ce8 prints, recorded by
		// src/xfce/thunar/tests/differential-browser.mjs on 2026-12-01; s.run
		// joins output chunks, so compare without the final newline
		assert.equal(help.out.stdout.replace(/\n+$/,''),"Usage:\n  Thunar [OPTION\u2026] [URL \u2026]\n\nArguments:\n  URL                        Location to open\n\nHelp Options:\n  -h, --help                 Show help options\n  --help-all                 Show all help options\n  --help-gapplication        Show GApplication options\n  --help-gtk                 Show GTK+ Options\n\nApplication Options:\n  -B, --bulk-rename          Open the bulk rename dialog\n  -w, --window               Force open in a new window\n  --daemon                   Run in daemon mode\n  -q, --quit                 Quit a running Thunar instance\n  -V, --version              Print version information and exit\n  --display=DISPLAY          X display to use");
		const all=thunar(s,['thunar','--help-all']);
		assert.deepEqual(await all.done,{code:0});
		assert.equal(all.out.stdout.replace(/\n+$/,''),"Usage:\n  Thunar [OPTION\u2026] [URL \u2026]\n\nArguments:\n  URL                        Location to open\n\nHelp Options:\n  -h, --help                 Show help options\n  --help-all                 Show all help options\n  --help-gapplication        Show GApplication options\n  --help-gtk                 Show GTK+ Options\n\nGApplication Options:\n  --gapplication-service     Enter GApplication service mode (use from D-Bus service files)\n\nGTK+ Options\n  --class=CLASS              Program class as used by the window manager\n  --name=NAME                Program name as used by the window manager\n  --gdk-debug=FLAGS          GDK debugging flags to set\n  --gdk-no-debug=FLAGS       GDK debugging flags to unset\n  --gtk-module=MODULES       Load additional GTK+ modules\n  --g-fatal-warnings         Make all warnings fatal\n  --gtk-debug=FLAGS          GTK+ debugging flags to set\n  --gtk-no-debug=FLAGS       GTK+ debugging flags to unset\n\nApplication Options:\n  -B, --bulk-rename          Open the bulk rename dialog\n  -w, --window               Force open in a new window\n  --daemon                   Run in daemon mode\n  -q, --quit                 Quit a running Thunar instance\n  -V, --version              Print version information and exit\n  --display=DISPLAY          X display to use");
	}finally{s.close();}
});

test('-B without a Thunar window runs the standalone dialog in the hidden dialog host', async()=>{
	const s=session();
	try{
		const view=viewHost(),worker=workers();
		const bulk=thunar(s,['thunar','-B','file'],{view,worker,cwd:'/tmp'});
		// the hidden host's worker gets the request; answer it as the dialog would
		await until(()=>worker.list[0]?.received.some(m=>m.type==='app-bulk-rename'),'the bulk rename request');
		const request=worker.list[0].received.find(m=>m.type==='app-bulk-rename');
		worker.list[0].context.send('app-request-done',{token:request.payload.token});
		assert.deepEqual(await bulk.done,{code:0});
		assert.equal(bulk.out.stderr,'');
		assert.deepEqual({...request.payload,token:0},{token:0,directory:'file:///tmp',uris:['file:///tmp/file'],standalone:true});
		// an unmapped dock surface, not a Thunar window
		assert.deepEqual(view.windows.map(w=>w.options.kind),['dock']);
		const missing=thunar(s,['thunar','-B','gone'],{cwd:'/tmp'});
		await missing.done;
		assert.equal(missing.out.stderr,'Thunar: Failed to open bulk rename: Error when getting information for file \u201c/tmp/gone\u201d: No such file or directory\n');
	}finally{s.close();}
});

test('-B on a running Thunar opens the standalone dialog in the topmost window', async()=>{
	const s=session();
	try{
		const view=viewHost(),worker=workers();
		const primary=thunar(s,['Thunar','/home/user'],{view,worker});
		await until(()=>worker.list[0]?.received.length,'the first window');
		// the window shows the dialog and answers the request at once
		const receive=worker.list[0].receive;
		worker.list[0].receive=async message=>{await receive(message);if(message.type==='app-bulk-rename')worker.list[0].context.send('app-request-done',{token:message.payload.token});};
		const bulk=thunar(s,['thunar','-B','file','/home/user'],{view:viewHost(),cwd:'/tmp'});
		assert.deepEqual(await bulk.done,{code:0});
		assert.equal(bulk.out.stderr,'');
		const request=worker.list[0].received.find(m=>m.type==='app-bulk-rename');
		assert.equal(typeof request.payload.token,'number');
		assert.deepEqual({...request.payload,token:0},{token:0,directory:'file:///tmp',uris:['file:///tmp/file','file:///home/user'],standalone:true});
		assert.equal(view.windows.length,1);
		for(const window of [...view.windows])await window.userClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{s.close();}
});

test('without a display gtk_init exits 1 after the names were requested', async()=>{
	const s=session();
	try{
		const run=thunar(s,['thunar'],{display:false});
		assert.deepEqual(await run.done,{code:1});
		assert.equal(run.out.stderr,'Gtk-WARNING **: cannot open display: \n');
	}finally{s.close();}
});

test('D-Bus activation of org.xfce.FileManager starts Thunar in service mode', async()=>{
	const events=[],runs=[];
	const view=viewHost(),worker=workers();
	let s;
	s=session([['org.xfce.FileManager',['/usr/bin/Thunar','--gapplication-service']]],({argv})=>{
		events.push(['spawn',argv]);
		const call=invocation(argv,{cwd:'/',pid:200});
		runs.push(call);
		call.done=runThunar(call.io,services(guestFs()),view.host,s.process(),{createWorker:worker.create});
	});
	try{
		const client=await s.client();
		await client.call({destination:'org.xfce.FileManager',path:'/org/xfce/FileManager',interface:'org.xfce.FileManager',member:'DisplayFolder',signature:'sss',values:['file:///tmp','','']});
		assert.deepEqual(events,[['spawn',['/usr/bin/Thunar','--gapplication-service']]]);
		await until(()=>worker.list[0]?.received.length,'the activated window');
		assert.deepEqual(worker.list[0].received[0],{type:'window-init',payload:'file:///tmp'});
		for(const name of ['org.xfce.Thunar','org.xfce.FileManager','org.freedesktop.FileManager1'])
			assert.deepEqual(await client.busCall('NameHasOwner','s',[name]),[true],name);
		await view.windows[0].userClose();
		assert.deepEqual(await runs[0].done,{code:0});
	}finally{s.close();}
});
