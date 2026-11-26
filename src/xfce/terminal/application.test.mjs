// Unit-only test double of the real PlatformServices.pty contract.
// Never used by the browser build or runtime registration.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareTerminal,parseTerminalRc,parseGridGeometry} from '../../../.parity/full-port-unit/js/xfce/terminal/application.js';
import {startTerminal} from '../../../.parity/full-port-unit/js/xfce/terminal/terminal.worker.js';

const env={HOME:'/home/user',PWD:'/home/user',USER:'user',SHELL:'/bin/dsh',PATH:'/usr/bin:/bin',TERM:'wrong',COLUMNS:'2'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({migration=false,hold=false}={}){
	const properties=new Map([['/font-name','Inconsolata 10.5'],['/misc-default-geometry','100x40'],['/color-foreground','#e7e7e7'],['/color-background','#151515']]);
	if(migration)properties.clear();
	const messages=[],writes=[],resizes=[],spawns=[],views=[],titles=[];let handlers,closed=0,connected=0;
	const channel={
		connect(){connected++;return 1;},disconnect(){connected--;},
		async getProperty(path){return properties.get(path);},
		async setProperty(path,value){properties.set(path,value);}
	};
	const services={
		xfconf:{channel:()=>channel,listChannels:async()=>migration?[]:['xfce4-terminal']},
		fs:{
			async readFile(path){
				if(path==='/etc/passwd')return new TextEncoder().encode('root:x:0:0:root:/root:/bin/sh\nuser:x:1000:1000:user:/home/user:/bin/dsh\n');
				if(migration&&path===env.HOME+'/.config/xfce4/terminal/terminalrc')return new TextEncoder().encode('[Configuration]\nFontName=Monospace 10\nMiscDefaultGeometry=100x40\nMiscMenubarDefault=FALSE\n');
				throw Error('ENOENT '+path);
			},
			async stat(path){if(path!=='/bin/dsh')throw Error('ENOENT');return {directory:false,mode:0o100755};},
		},
		pty:{
			async spawn(argv,options,h){spawns.push({argv,options});handlers=h;return {
				pid:44,getEraseChar:async()=>127,setReadEnabled:async()=>{},write:async bytes=>{writes.push([...bytes]);return bytes.length;},
				resize:async(...args)=>{resizes.push(args);},close:async()=>{closed++;}
			};}
		}
	};
	const host={openView:async opts=>{views.push(opts);return 'view';},setTitle:async title=>titles.push(title)};
	const ctx={services,argv:['xfce4-terminal',...(hold?['--hold']:[])],env,pid:42,send:(type,payload)=>messages.push({type,payload})};
	return {services,host,ctx,properties,messages,writes,resizes,spawns,views,titles,get handlers(){return handlers;},get closed(){return closed;},get connected(){return connected;}};
}
test('terminal configuration parses actual legacy group and grid geometry',async()=>{
	assert.deepEqual(parseTerminalRc('[Other]\nX=Y\n[Configuration]\nFontName=Monospace 12\n#foo\nColorPalette=#fff;#000'),{FontName:'Monospace 12',ColorPalette:'#fff;#000'});
	assert.deepEqual(parseGridGeometry('=100x40+50-5'),{columns:100,rows:40});
	assert.throws(()=>parseGridGeometry('0x0'));
	const f=fixture({migration:true});
	const launch=await prepareTerminal(f.services,f.ctx.argv,env);
	assert.equal(launch.settings.font,'Monospace 10');assert.equal(launch.settings.menubar,false);assert.equal(launch.settings.rows,40);
	assert.equal(f.properties.get('/font-name'),'Monospace 10');
	assert.equal(f.connected,0);
	assert.equal(launch.executable,'/bin/dsh');assert.deepEqual(launch.argv,['dsh']);assert.equal(launch.cwd,env.HOME);
	assert.equal(launch.env.TERM,'xterm-256color');assert.equal(launch.env.COLORTERM,'xfce4-terminal');assert.ok(!('COLUMNS' in launch.env));
});
test('native terminal waits for real grid, forwards bytes, resizes, and completes only after exit and EOF',async()=>{
	const f=fixture(),h=await startTerminal(f.host,f.ctx);
	assert.equal(f.spawns.length,0);assert.equal(f.views.length,1);
	assert.equal(f.views[0].title,'Terminal - ');
	assert.equal(f.views[0].desktopId,'xfce4-terminal.desktop');assert.equal(f.views[0].iconName,'org.xfce.terminal');
	assert.equal(f.messages[0].type,'settings');
	const size={rows:39,columns:99,pixelWidth:0,pixelHeight:0};
	await h.receive({type:'size',payload:size});
	assert.deepEqual(f.spawns[0],{argv:['dsh'],options:{...size,executable:'/bin/dsh',cwd:env.HOME,callerPid:42,env:{HOME:env.HOME,PWD:env.PWD,USER:env.USER,SHELL:env.SHELL,PATH:env.PATH,COLORTERM:'xfce4-terminal',TERM:'xterm-256color'}}});
	assert.deepEqual(f.messages.at(-1),{type:'pty-ready',payload:{pid:44,erase:127}});
	const b=Uint8Array.of(27,91,109);f.handlers.onData(b);b.fill(0);
	assert.deepEqual([...f.messages.at(-1).payload],[27,91,109]);
	await h.receive({type:'input',payload:Uint8Array.of(108,115,13)});await tick();assert.deepEqual(f.writes,[[108,115,13]]);
	await h.receive({type:'size',payload:{...size,rows:40,columns:100}});await tick();assert.deepEqual(f.resizes,[[40,100,0,0]]);
	await h.receive({type:'title',payload:'child-title'});assert.deepEqual(f.titles,['Terminal - child-title']);
	f.handlers.onExit(0);assert.ok(!f.messages.some(m=>m.type==='child-exit'));
	f.handlers.onData(Uint8Array.of(10));f.handlers.onEnd();
	assert.deepEqual(f.messages.at(-1),{type:'child-exit',payload:{status:0,hold:false}});
	await h.dispose();await h.dispose();assert.equal(f.closed,1);
});
test('missing provider rejects before opening any window; hold and EOF-before-exit preserve status',async()=>{
	const a=fixture();delete a.services.pty;await assert.rejects(startTerminal(a.host,a.ctx),/guest PTY RPC/);assert.equal(a.views.length,0);
	const f=fixture({hold:true}),h=await startTerminal(f.host,f.ctx);
	await h.receive({type:'size',payload:{columns:80,rows:24,pixelWidth:0,pixelHeight:0}});
	f.handlers.onEnd();assert.ok(!f.messages.some(m=>m.type==='child-exit'));f.handlers.onExit(7<<8);
	assert.deepEqual(f.messages.at(-1),{type:'child-exit',payload:{status:7<<8,hold:true}});
	await h.dispose();
});
