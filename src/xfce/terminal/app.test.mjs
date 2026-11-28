// terminal-app.c decisions (which windows and tabs open, with which
// attributes) for a table of argv, the accel map file format, and main ()
// as two processes on one bus. Run with node --experimental-transform-types.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {busDouble,ptyDouble,filesDouble,channelDouble,processDouble,tick} from './test-fixtures.mjs';
import {TerminalApp,AccelMap,parseAccelMap,acceleratorNormalize,strescape,parseGeometry,XValue,YValue,WidthValue,HeightValue,YNegative} from './app.ts';
import {TerminalPreferences} from './preferences.ts';
import {startTerminal} from './main.ts';

function appFixture(prefs={}){
	const opens=[],sent=[],ch=channelDouble(prefs),pty=ptyDouble(),files=filesDouble({'/bin/dsh':''},['/home/user','/w']);
	const windows={async open(id,options){opens.push({id,options});},send(id,type,payload){sent.push({id,type,payload:structuredClone(payload)});},async close(){}};
	const env={HOME:'/home/user',SHELL:'/bin/dsh'};
	const app=new TerminalApp({windows,preferences:new TerminalPreferences(ch.channel),files,env,currentDir:'/home/user',now:()=>1700000000000,random:()=>42,
		screens:{pty:pty.service,env,pid:7,identity:async()=>({env,uid:1,euid:1,gid:1,egid:1,executable:async p=>p==='/bin/dsh'}),
			preferences:async()=>({commandLoginShell:false,runCustomCommand:false,customCommand:null}),readFile:p=>files.readFile(p),signal:async()=>{}}});
	const of=(type,id)=>sent.filter(m=>m.type===type&&(id===undefined||m.id===id)).map(m=>m.payload);
	return {app,opens,sent,of,ch,pty,files};
}
test('terminal_app_open_window: one window and tab, the default role and geometry',async()=>{
	const f=appFixture();
	await f.app.process(['xfce4-terminal']);
	assert.equal(f.opens.length,1);
	assert.deepEqual(f.opens[0].options,{title:'Terminal',desktopId:'xfce4-terminal.desktop',iconName:'org.xfce.terminal',maximized:false,resizable:true});
	const [open]=f.of('window-open');
	assert.equal(open.role,'xfce4-terminal-1700000000-42');
	assert.equal(f.of('screen-open').length,1);
	assert.deepEqual(f.of('screen-open')[0].columns,80);
	assert.deepEqual(f.of('window-show'),[{windowId:1,columns:80,rows:24,x:null,y:null,xNegative:false,yNegative:false,present:false}]);
	assert.deepEqual(f.of('window-scrollbar'),[{windowId:1,visibility:0}]);
	assert.equal(f.of('preferences').length,1);
});
test('--tab and --window: new tabs, reuse of the last window, the --window separator',async()=>{
	let f=appFixture();
	await f.app.process(['xfce4-terminal','--tab','--tab']);
	assert.equal(f.opens.length,1);assert.equal(f.of('screen-open').length,3);
	// with a window open, --tab goes into it and presents it
	await f.app.process(['xfce4-terminal','--tab','-T','t2']);
	assert.equal(f.opens.length,1);
	assert.deepEqual(f.of('screen-open').map(s=>s.title),[null,null,null,'t2']);
	assert.equal(f.of('window-show').at(-1).present,true);
	// "--window --tab" with a window open: one new window with two tabs
	await f.app.process(['xfce4-terminal','--window','--tab']);
	assert.equal(f.opens.length,2);
	assert.equal(f.of('screen-open',2).length,2);
	// --tab goes into the focused window (bug #13891), else the newest
	f.app.receive(1,{type:'window-focus',payload:{windowId:1,focused:true}});
	await f.app.process(['xfce4-terminal','--tab']);
	assert.equal(f.of('screen-open',1).length,5);
	await f.app.receive(1,{type:'window-focus',payload:{windowId:1,focused:false}});
	await f.app.process(['xfce4-terminal','--tab']);
	assert.equal(f.of('screen-open',2).length,3);
	// --window --window with a window open: the first is ignored, so the
	// leading window attr and the second --window open two windows
	f=appFixture();
	await f.app.process(['xfce4-terminal']);
	await f.app.process(['xfce4-terminal','--window','--window']);
	assert.equal(f.opens.length,3);
	// --tab --window: a tab in the open window, then one new window
	await f.app.process(['xfce4-terminal','--tab','--window']);
	assert.equal(f.opens.length,4);
	assert.equal(f.of('window-show').at(-2).present,true);
});
test('window attributes: geometry, role, startup id, icon, font, zoom, visibility, states',async()=>{
	const f=appFixture({'/misc-default-geometry':'90x30'});
	await f.app.process(['xfce4-terminal','--geometry=100x30+10-20','--maximize','--role=r','--startup-id=s','-I','/x.png','--font=Mono 9','--zoom=2',
		'--hide-menubar','--show-toolbar','--hide-borders','--hide-scrollbar','--fullscreen','--minimize']);
	assert.equal(f.opens[0].options.maximized,true);assert.equal(f.opens[0].options.fullscreen,undefined);
	assert.equal(f.opens[0].options.iconName,'org.xfce.terminal');
	const [open]=f.of('window-open');
	assert.deepEqual({...open},{windowId:1,role:'r',startupId:'s',icon:'/x.png',fullscreen:true,maximize:true,minimize:true,menubar:2,toolbar:1,borders:2,scrollbar:2,
		geometry:'100x30+10-20',font:'Mono 9',zoom:2,dropDown:false,reuseLastWindow:false,activeTab:-1,env:{HOME:'/home/user',SHELL:'/bin/dsh'}});
	assert.deepEqual(f.of('window-scrollbar'),[{windowId:1,visibility:2}]);
	assert.deepEqual(f.of('window-show'),[{windowId:1,columns:100,rows:30,x:10,y:-20,xNegative:false,yNegative:true,present:false}]);
	assert.equal(f.of('screen-open')[0].columns,100);
	// --geometry without a size keeps the default grid
	await f.app.process(['xfce4-terminal','--window','--geometry=+5+6','-Iutilities-terminal']);
	assert.deepEqual(f.of('window-show').at(-1),{windowId:2,columns:90,rows:30,x:5,y:6,xNegative:false,yNegative:false,present:false});
	assert.equal(f.opens[1].options.iconName,'utilities-terminal');
});
test('misc-maximize-default and --active-tab',async()=>{
	const f=appFixture({'/misc-maximize-default':true});
	await f.app.process(['xfce4-terminal','--tab','--tab','--active-tab']);
	assert.equal(f.opens[0].options.maximized,true);
	assert.deepEqual(f.of('window-current-page'),[{windowId:1,page:2}]);
	await f.app.process(['xfce4-terminal','--tab','--active-tab']);
	assert.deepEqual(f.of('window-current-page').at(-1),{windowId:1,page:3});
});
test('tab attributes reach the screen: -x, -e, -H, -T, directories, colors, title modes',async()=>{
	const f=appFixture();
	await f.app.process(['xfce4-terminal','--default-working-directory=/d','-e','ls -l','-H','-T','t','--color-text=red','--color-bg=#000','--dynamic-title-mode=none',
		'--initial-title=i','--tab','--working-directory','/w','-x','vim','a b']);
	const [a,b]=f.of('screen-open');
	assert.deepEqual({customCommand:a.customCommand,hold:a.hold,title:a.title,colorText:a.colorText,colorBg:a.colorBg,dynamicTitleMode:a.dynamicTitleMode,initialTitle:a.initialTitle,workingDirectory:a.workingDirectory},
		{customCommand:['ls','-l'],hold:true,title:'t',colorText:'red',colorBg:'#000',dynamicTitleMode:3,initialTitle:'i',workingDirectory:'/d'});
	assert.deepEqual({customCommand:b.customCommand,hold:b.hold,dynamicTitleMode:b.dynamicTitleMode,workingDirectory:b.workingDirectory},{customCommand:['vim','a b'],hold:false,dynamicTitleMode:null,workingDirectory:'/w'});
	assert.ok(b.sessionId>a.sessionId);
	await assert.rejects(f.app.process(['xfce4-terminal','--bogus']),{message:'Unknown option "--bogus"'});
});
test('--drop-down: create, toggle, and tabs into it unless dropdown-parameters-once',async()=>{
	let f=appFixture();
	await f.app.process(['xfce4-terminal','--drop-down','--maximize']);
	assert.equal(f.opens.length,1);assert.equal(f.opens[0].options.maximized,true);
	assert.equal(f.of('window-open')[0].dropDown,true);
	assert.deepEqual(f.of('window-dropdown-toggle'),[{windowId:1,startupId:null,reuse:false}]);
	assert.equal(f.of('window-show').length,0);
	await f.app.process(['xfce4-terminal','--drop-down','--startup-id=x']);
	assert.deepEqual(f.of('window-dropdown-toggle').at(-1),{windowId:1,startupId:'x',reuse:false});
	assert.equal(f.of('screen-open').length,1);
	await f.app.process(['xfce4-terminal','--drop-down','--tab']);
	assert.equal(f.of('screen-open').length,2);
	assert.deepEqual(f.of('window-dropdown-toggle').at(-1),{windowId:1,startupId:null,reuse:true});
	f=appFixture({'/dropdown-parameters-once':true});
	await f.app.process(['xfce4-terminal','--drop-down']);
	await f.app.process(['xfce4-terminal','--drop-down','--tab']);
	assert.equal(f.of('screen-open').length,1);
});
test('new-tab, new-window and new-window-with-screen from the view',async()=>{
	const f=appFixture({'/misc-inherit-geometry':true});
	await f.app.process(['xfce4-terminal']);
	await f.app.receive(1,{type:'new-tab',payload:{windowId:1,inheritFrom:1,directory:'/w'}});
	assert.equal(f.of('screen-open').at(-1).workingDirectory,'/w');
	await f.app.receive(1,{type:'new-window',payload:{fromWindow:1,inheritFrom:1,directory:'/w',font:'Mono 8',zoom:1,columns:120,rows:40}});
	assert.equal(f.opens.length,2);
	assert.deepEqual(f.of('window-show').at(-1).columns,120);
	assert.equal(f.of('window-open').at(-1).font,'Mono 8');
	await f.app.receive(1,{type:'new-window',payload:{fromWindow:1,inheritFrom:null,screen:2,x:3,y:4,columns:70,rows:20}});
	assert.deepEqual(f.of('window-adopt-screen'),[{windowId:3,screenId:2,x:3,y:4,columns:70,rows:20}]);
	assert.equal(f.app.screen(2).windowId,3);
	// use-default-working-dir wins over the active screen
	await f.ch.channel.setProperty('/use-default-working-dir',true,'b');
	await f.ch.channel.setProperty('/default-working-dir','/srv','s');
	await f.app.receive(1,{type:'new-tab',payload:{windowId:1,inheritFrom:1}});
	assert.equal(f.of('screen-open').at(-1).workingDirectory,'/srv');
	// preference changes reach every window
	assert.ok(f.sent.some(m=>m.type==='preference-changed'&&m.id===3&&m.payload.name==='default-working-dir'));
	// undo-close-tab restores the attributes and the position
	await f.app.receive(1,{type:'new-tab',payload:{windowId:1,inheritFrom:null,restore:{columns:81,rows:25,attr:{command:['top'],directory:'/w',title:'x',initialTitle:null,colorText:null,colorBg:null,colorTitle:'#f00',dynamicTitleMode:4,position:0,hold:false,active:false}}}});
	const restored=f.of('screen-open').at(-1);
	assert.deepEqual([restored.position,restored.columns,restored.colorTitle,restored.customCommand],[0,81,'#f00',['top']]);
});
test('window_destroyed closes the window screens; keyed view close ends the screens',async()=>{
	const f=appFixture();
	await f.app.process(['xfce4-terminal','--tab']);
	for(const id of [1,2])await f.app.receive(1,{type:'screen-size',payload:{screenId:id,rows:24,columns:80,pixelWidth:640,pixelHeight:384}});
	await tick();
	assert.equal(f.pty.spawns.length,2);
	await f.app.windowDestroyed(1);
	assert.deepEqual(f.pty.spawns.map(j=>j.closed),[1,1]);
	assert.equal(f.app.windowCount,0);
});
test('gtk_accel_map file: parse, defaults, changed entries and the saved format',async()=>{
	assert.equal(acceleratorNormalize('<Control><Shift>T'),'<Primary><Shift>t');
	assert.equal(acceleratorNormalize('<shift><alt>F1'),'<Shift><Alt>F1');
	assert.equal(acceleratorNormalize(''),'');
	assert.equal(strescape('a"\\\n\u00e9'),'a\\"\\\\\\n\\303\\251');
	const file='; xfce4-terminal GtkAccelMap rc-file         -*- scheme -*-\n; this file is an automated accelerator map dump\n;\n'+
		'; (gtk_accel_path "<Actions>/terminal-window/goto-tab-2" "<Alt>2")\n'+
		'(gtk_accel_path "<Actions>/terminal-window/new-tab" "<Primary><Alt>t")\n'+
		'(gtk_accel_path "<Actions>/terminal-window/fullscreen" "")\n';
	assert.deepEqual(parseAccelMap(file),[['<Actions>/terminal-window/new-tab','<Primary><Alt>t'],['<Actions>/terminal-window/fullscreen','']]);
	assert.deepEqual(parseAccelMap('(gtk_accel_path "bad" "x")(gtk_accel_path "<A>/b" 7)(gtk_accel_path "<A>/c" "<Alt>c")'),[['<A>/c','<Alt>c']]);
	const map=new AccelMap();
	map.addEntry('<Actions>/terminal-window/goto-tab-2','<Alt>2');
	map.addEntry('<Actions>/terminal-window/new-tab','<Control><Shift>t');
	map.addEntry('<Actions>/terminal-window/fullscreen','F11');
	map.load(file);
	assert.equal(map.save('xfce4-terminal'),file);
	// a file loaded before the defaults keeps its accelerators
	const early=new AccelMap();early.load(file);early.addEntry('<Actions>/terminal-window/new-tab','<Control><Shift>t');
	assert.equal(early.map()['<Actions>/terminal-window/new-tab'],'<Primary><Alt>t');
	// the app loads ~/.config/xfce4/terminal/accels.scm and writes it back
	const f=appFixture();
	f.files.tree['/home/user/.config/xfce4/terminal/accels.scm']=file;
	await f.app.process(['xfce4-terminal']);
	await f.app.loadAccels();
	assert.equal(f.of('accels').at(-1).map['<Actions>/terminal-window/new-tab'],'<Primary><Alt>t');
	await f.app.receive(1,{type:'accel-defaults',payload:{entries:{'<Actions>/terminal-window/goto-tab-2':'<Alt>2'}}});
	await f.app.receive(1,{type:'accel-changed',payload:{path:'<Actions>/terminal-window/goto-tab-2',accel:'<Alt>F2'}});
	await f.app.dispose();
	assert.match(f.files.written.get('/home/user/.config/xfce4/terminal/accels.scm'),/^\(gtk_accel_path "<Actions>\/terminal-window\/goto-tab-2" "<Alt>F2"\)$/m);
});
test('gtk_XParseGeometry',()=>{
	assert.deepEqual(parseGeometry('=80x24+300-49'),{mask:XValue|YValue|WidthValue|HeightValue|YNegative,x:300,y:-49,width:80,height:24});
	assert.equal(parseGeometry('80x').mask,0);
	assert.equal(parseGeometry('80x24junk').mask,0);
	assert.deepEqual(parseGeometry('x30'),{mask:HeightValue,x:0,y:0,width:0,height:30});
});
test('main (): the first process owns org.xfce.Terminal5, the second hands it its argv and exits 0',async()=>{
	const bus=busDouble(),pty=ptyDouble(),files=filesDouble({'/bin/dsh':'','/etc/passwd':'user:x:1000:1000::/home/user:/bin/dsh\n'},['/home/user','/tmp']),ch=channelDouble();
	const first=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:42});
	const handle=await startTerminal(first.host,first.ctx);
	assert.deepEqual([...first.views.keys()],['1']);
	assert.ok(bus.owners.has('org.xfce.Terminal5'));
	const second=processDouble({bus,pty,files,channel:ch.channel,argv:['--tab','-T','remote'],pid:43,env:{PWD:'/tmp',DESKTOP_STARTUP_ID:'id1'}});
	const client=await startTerminal(second.host,second.ctx);
	assert.deepEqual(client.exited,{code:0});
	await client.dispose();
	assert.deepEqual(second.views.size,0);
	const remote=first.sent.filter(m=>m.type==='screen-open').at(-1).payload;
	assert.equal(remote.title,'remote');assert.equal(remote.workingDirectory,'/tmp');assert.equal(remote.windowId,1);
	// an option error comes back over the bus and ends the client with status 1
	const third=processDouble({bus,pty,files,channel:ch.channel,argv:['--bogus'],pid:44});
	const errors=[],consoleError=console.error;console.error=(...a)=>errors.push(a.join(' '));
	let failed;
	try{failed=await startTerminal(third.host,third.ctx);}finally{console.error=consoleError;}
	assert.deepEqual(failed.exited,{code:1});
	assert.deepEqual(errors,['xfce4-terminal: Unknown option "--bogus"']);
	await failed.dispose();
	assert.equal(third.views.size,0);
	// a different user gets its own server-less process
	const fourth=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:45,uid:1001});
	const h4=await startTerminal(fourth.host,fourth.ctx);
	assert.equal(fourth.views.size,1);
	// the first spawn: login shell from /etc/passwd, VTE environment
	await handle.receiveView('1',{type:'screen-size',payload:{screenId:1,rows:24,columns:80,pixelWidth:0,pixelHeight:0}});
	await tick();
	const job=pty.spawns[0];
	assert.deepEqual(job.argv,['dsh']);
	assert.equal(job.options.executable,'/bin/dsh');assert.equal(job.options.cwd,'/home/user');assert.equal(job.options.callerPid,42);
	assert.equal(job.options.env.TERM,'xterm-256color');assert.equal(job.options.env.COLORTERM,'truecolor');assert.equal(job.options.env.VTE_VERSION,'7606');
	assert.deepEqual(first.sent.find(m=>m.type==='screen-pty-ready').payload,{screenId:1,pid:job.pid,erase:127});
	await handle.keyedViewClosed('1');
	await handle.dispose();await h4.dispose();
	assert.ok(!bus.owners.has('org.xfce.Terminal5'));
});
test('main () returns before gtk_main with exited: a local option error is 1, --version on the GUI route is 0',async()=>{
	const bus=busDouble(),pty=ptyDouble(),files=filesDouble({'/bin/dsh':''},['/home/user']),ch=channelDouble();
	const errors=[],logs=[],consoleError=console.error,consoleLog=console.log;
	console.error=(...a)=>errors.push(a.join(' '));console.log=(...a)=>logs.push(a.join(' '));
	try{
		const p=processDouble({bus,pty,files,channel:ch.channel,argv:['--disable-server','--zoom=9'],pid:50});
		const h=await startTerminal(p.host,p.ctx);
		assert.deepEqual(h.exited,{code:1});
		assert.deepEqual(errors,['xfce4-terminal: Option "--zoom" requires specifying the zoom (-7 .. 7) as its parameter']);
		await h.dispose();
		assert.ok(!bus.owners.has('org.xfce.Terminal5'));
		const v=processDouble({bus,pty,files,channel:ch.channel,argv:['--version'],pid:51});
		assert.deepEqual((await startTerminal(v.host,v.ctx)).exited,{code:0});
		assert.match(logs[0],/^xfce4-terminal 1\.2\.0 \(Xfce 4\.21\)/);
	}finally{console.error=consoleError;console.log=consoleLog;}
});
