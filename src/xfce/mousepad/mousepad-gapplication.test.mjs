// Mousepad as a GtkApplication process: multi-window primary and remote
// activation over the real JS session bus. Run:
// node --test src/xfce/mousepad/mousepad-gapplication.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
import {GDBusDaemon} from '../../../wasm/xfce/dbus-wasm/gdbus-daemon.mjs';
import {DBusWasmRouter} from '../../../wasm/xfce/dbus-wasm/dbus-wasm-host.mjs';
import {DBusClient} from '../../../wasm/xfce/dbus-wasm/dbus-js-client.mjs';
import {readBody} from '../../../wasm/xfce/dbus-wasm/dbus-wire.mjs';

// vgtk sources use extensionless imports and parameter properties
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.endsWith('.ts')||!url.includes('/src/'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {NativeBus}=await import('../../vgtk/platform/bus.ts');
const {runMousepad}=await import('./mousepad.worker.ts');

const tick=(ms=10)=>new Promise(r=>setTimeout(r,ms));
// devbox load varies; wait for the state, not a fixed time
async function until(predicate,label){
	for(let i=0;i<500;i++){if(predicate())return;await tick(10);}
	throw Error('timed out waiting for '+label);
}
function harness(){
	const router=new DBusWasmRouter(),daemon=new GDBusDaemon();
	router.registerBus('session',port=>daemon.accept(port));
	const files=new Map([['/home/user/a.txt','alpha\n'],['/home/user/b.txt','beta\n']]),mtimes=new Map();
	let clock=1000;
	const fs={
		async readFile(path){if(!files.has(path))throw Object.assign(Error('No such file or directory: '+path),{code:'ENOENT'});return new TextEncoder().encode(files.get(path));},
		async writeFileAtomic(path,bytes){files.set(path,new TextDecoder().decode(bytes));mtimes.set(path,++clock);},
		async writeFile(path,bytes){files.set(path,new TextDecoder().decode(bytes));mtimes.set(path,++clock);},
		async stat(path){
			if(files.has(path))return {size:new TextEncoder().encode(files.get(path)).length,mtime:mtimes.get(path)??0,directory:false,mode:0o100644,uid:1000,gid:1000,kind:'regular'};
			if(path==='/home/user'||path==='/home'||path==='/')return {size:0,mtime:0,directory:true,mode:0o40755,uid:1000,gid:1000,kind:'directory'};
			throw Object.assign(Error('ENOENT: no such file or directory, stat '+path),{code:'ENOENT'});
		},
		async unlink(path){files.delete(path);},
		async rename(from,to){files.set(to,files.get(from));files.delete(from);},
		watch(){return()=>{};},
	};
	const windows=[];let nextPid=100;
	const peers=[];
	const launch=(argv,cwd='/home/user')=>{
		const pid=nextPid++,controller=new AbortController(),out={stdout:'',stderr:''},mine=[];
		let n=0;
		const view={
			async openWindow(options,receive,onClose){
				const w={id:'cli:'+pid+':'+(++n),pid,title:options.title,sent:[],receive,onClose,closed:false};
				windows.push(w);mine.push(w);
				return {id:w.id,send:(type,payload)=>w.sent.push([type,payload]),setTitle:async t=>{w.title=t;},close:async()=>{w.closed=true;}};
			},
		};
		const process={async connectBus(){const peer=await DBusClient.connect(router);peers.push(peer);const bus=new NativeBus(peer,readBody);await bus.initialize();return Object.assign(bus,{dispose:()=>peer.close()});}};
		const io={pid,argv,cwd,env:{HOME:'/home/user',LANG:'C.UTF-8'},signal:controller.signal,
			stdout:async b=>{out.stdout+=new TextDecoder().decode(b);},stderr:async b=>{out.stderr+=new TextDecoder().decode(b);}};
		const done=runMousepad(io,{fs,env:io.env},view,process);
		return {pid,done,out,windows:mine,kill:()=>controller.abort(Error('SIGTERM'))};
	};
	return {launch,windows,files,close:()=>{for(const p of peers)try{p.close();}catch{}}};
}
const last=(w,type)=>w.sent.filter(([t])=>t===type).at(-1)?.[1];

test('first mousepad is primary; later ones open tabs or windows in it and exit with its status',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		assert.equal(primary.windows.length,1);
		assert.deepEqual(last(primary.windows[0],'state').documents.map(d=>d.path),['/home/user/a.txt']);
		assert.equal(primary.windows[0].title,'/home/user/a.txt - Mousepad');
		// default opening mode is tab: the remote's file joins the active window
		const second=h.launch(['mousepad','b.txt']);
		assert.deepEqual(await second.done,{code:0});
		assert.equal(second.windows.length,0);
		assert.deepEqual(last(primary.windows[0],'state').documents.map(d=>d.path),['/home/user/a.txt','/home/user/b.txt']);
		// --opening-mode=window gets a new toplevel in the primary process
		const third=h.launch(['mousepad','--opening-mode=window','../user/a.txt','/home/user/b.txt']);
		assert.deepEqual(await third.done,{code:0});
		assert.equal(primary.windows.length,3);
		assert.ok(primary.windows.every(w=>w.pid===primary.pid));
		// an empty invocation opens Untitled in the active window
		assert.deepEqual(await h.launch(['mousepad']).done,{code:0});
		assert.match(last(primary.windows[2],'state').documents.at(-1).basename,/^Untitled \d+$/);
		// bad option values are the remote's own error
		const bad=h.launch(['mousepad','--line=x']);
		assert.deepEqual(await bad.done,{code:1});
		assert.equal(bad.out.stderr,'Cannot parse integer value \u201cx\u201d for --line\n');
		const mode=h.launch(['mousepad','--opening-mode=diagonal']);
		assert.deepEqual(await mode.done,{code:0});
		assert.equal(mode.out.stderr,"Invalid opening mode 'diagonal': ignored\n");
		// closing a window on the WM leaves the others; --quit ends the primary
		await primary.windows[1].onClose();
		assert.ok(primary.windows[1].closed);
		const quit=h.launch(['mousepad','--quit']);
		assert.deepEqual(await quit.done,{code:0});
		assert.deepEqual(await primary.done,{code:0});
		assert.ok(primary.windows.every(w=>w.closed));
		const lonely=h.launch(['mousepad','--quit']);
		assert.deepEqual(await lonely.done,{code:1});
		assert.equal(lonely.out.stderr,'Failed to find a running Mousepad primary instance\n');
	}finally{h.close();}
});

test('a modified document asks its own window, and cancel keeps the primary alive',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		const w=primary.windows[0],doc=last(w,'state').documents[0];
		await w.receive({type:'edit',payload:{id:doc.id,text:'changed',modified:true,revision:1}});
		assert.equal(w.title,'*/home/user/a.txt - Mousepad');
		const closing=w.onClose();
		await until(()=>w.sent.some(([t])=>t==='confirm-close'),'confirm-close');
		await w.receive({type:'close-answer',payload:{discard:false}});
		await closing;
		assert.equal(w.closed,false);
		const asked=w.sent.filter(([t])=>t==='confirm-close').length;
		const again=w.onClose();await until(()=>w.sent.filter(([t])=>t==='confirm-close').length>asked,'second confirm-close');
		await w.receive({type:'close-answer',payload:{discard:true}});
		await again;
		assert.equal(w.closed,true);
		assert.deepEqual(await primary.done,{code:0});
		assert.equal(h.files.get('/home/user/a.txt'),'alpha\n');
	}finally{h.close();}
});

test('--disable-server instances are independent primaries; --version and help need no bus',async()=>{
	const h=harness();
	try{
		const one=h.launch(['mousepad','--disable-server']),two=h.launch(['mousepad','--disable-server']);
		await until(()=>one.windows.length&&two.windows.length,'two windows');
		assert.equal(one.windows.length,1);assert.equal(two.windows.length,1);
		await one.windows[0].onClose();await two.windows[0].onClose();
		assert.deepEqual(await one.done,{code:0});assert.deepEqual(await two.done,{code:0});
		const version=h.launch(['mousepad','--version']);
		assert.deepEqual(await version.done,{code:0});
		assert.equal(version.out.stdout,'Mousepad 0.7.0\n\nCopyright (C) 2005-2025\n\tThe Mousepad developers. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/apps/mousepad>.\n');
		const help=h.launch(['mousepad','--help']);
		assert.deepEqual(await help.done,{code:0});
		assert.match(help.out.stdout,/^Usage:\n  mousepad \[OPTION\u2026\] \[FILES...\]\n/);
		assert.match(help.out.stdout,/  -o, --opening-mode=MODE +File opening mode/);
		const killed=h.launch(['mousepad']);await until(()=>killed.windows.length,'window');
		killed.kill();
		assert.deepEqual(await killed.done,{code:0});
		assert.ok(killed.windows.every(w=>w.closed));
	}finally{h.close();}
});

test('the opening-mode and add-last-end-of-line settings come from settings.conf', async()=>{
	const h=harness();
	try{
		h.files.set('/home/user/.config/Mousepad/settings.conf',"[org/xfce/mousepad/preferences/window]\nopening-mode='window'\n\n[org/xfce/mousepad/preferences/file]\nadd-last-end-of-line=true\n");
		h.files.set('/home/user/c.txt','no newline');
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		assert.deepEqual(await h.launch(['mousepad','b.txt','c.txt']).done,{code:0});
		assert.equal(primary.windows.length,3);
		const w=primary.windows[2],doc=last(w,'state').documents[0];
		assert.equal(doc.path,'/home/user/c.txt');
		await w.receive({type:'save',payload:{id:doc.id}});
		assert.equal(h.files.get('/home/user/c.txt'),'no newline\n');
		for(const window of [...primary.windows])await window.onClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});
