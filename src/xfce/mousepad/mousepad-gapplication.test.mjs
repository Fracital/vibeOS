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
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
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
	const files=new Map([['/home/user/a.txt','alpha\n'],['/home/user/b.txt','beta\n']]),mtimes=new Map(),rawWrites=new Map(),readOnly=new Set();
	let clock=1000;
	const bytesFor=path=>{const value=files.get(path);return value instanceof Uint8Array?value:new TextEncoder().encode(value);};
	const write=(path,bytes)=>{rawWrites.set(path,Uint8Array.from(bytes));files.set(path,new TextDecoder().decode(bytes));mtimes.set(path,++clock);};
	const fs={
		async readDir(path){const prefix=path.replace(/\/$/,'')+'/';return [...new Set([...files.keys()].filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length).split('/')[0]))];},
		async create(path,options){if(files.has(path))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});write(path,options.bytes??new Uint8Array());},		async readFile(path){if(!files.has(path))throw Object.assign(Error('No such file or directory: '+path),{code:'ENOENT'});return bytesFor(path);},
		async writeFileAtomic(path,bytes){write(path,bytes);},
		async writeFile(path,bytes){write(path,bytes);},
		async stat(path){
			if(files.has(path))return {size:bytesFor(path).length,mtime:mtimes.get(path)??0,directory:false,mode:readOnly.has(path)?0o100444:0o100644,uid:1000,gid:1000,kind:'regular'};
			if(path==='/home/user'||path==='/home'||path==='/')return {size:0,mtime:0,directory:true,mode:0o40755,uid:1000,gid:1000,kind:'directory'};
			throw Object.assign(Error('ENOENT: no such file or directory, stat '+path),{code:'ENOENT'});
		},
		async unlink(path){if(!files.has(path))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});files.delete(path);rawWrites.delete(path);mtimes.delete(path);},
		async rename(from,to){files.set(to,files.get(from));if(rawWrites.has(from))rawWrites.set(to,rawWrites.get(from));mtimes.set(to,++clock);files.delete(from);rawWrites.delete(from);mtimes.delete(from);},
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
	return {launch,windows,files,rawWrites,readOnly,routerFor:()=>router,replaceExternally:(path,text)=>{files.set(path,text);rawWrites.delete(path);mtimes.set(path,++clock);},close:()=>{for(const p of peers)try{p.close();}catch{}}};
}
const last=(w,type)=>w.sent.filter(([t])=>t===type).at(-1)?.[1];
const answer=(w,type,choice,extra={})=>w.receive({type:'dialog-answer',payload:{request:last(w,type).request,choice,...extra}});

test('first mousepad is primary; later ones open tabs or windows in it and exit with its status',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		assert.equal(primary.windows.length,1);
		assert.deepEqual(last(primary.windows[0],'state').documents.map(d=>d.path),['/home/user/a.txt']);
		assert.equal(primary.windows[0].title,'~/a.txt - Mousepad');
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
		assert.equal(w.title,'*~/a.txt - Mousepad');
		const closing=w.onClose();
		await until(()=>w.sent.some(([t])=>t==='confirm-close'),'confirm-close');
		await answer(w,'confirm-close','cancel');
		await closing;
		assert.equal(w.closed,false);
		const asked=w.sent.filter(([t])=>t==='confirm-close').length;
		const again=w.onClose();await until(()=>w.sent.filter(([t])=>t==='confirm-close').length>asked,'second confirm-close');
		await answer(w,'confirm-close','discard');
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
		assert.equal(version.out.stdout,'Mousepad 0.7.0\n\nCopyright (C) 2005-2026\n\tThe Mousepad developers. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/apps/mousepad/-/issues>.\n');
		const help=h.launch(['mousepad','--help']);
		assert.deepEqual(await help.done,{code:0});
		assert.match(help.out.stdout,/^Usage:\n  org\.xfce\.mousepad \[OPTION\u2026\] \[FILES...\]\n/);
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

test('local and remote CLI file opens carry encoding, visual cursor and missing-file semantics',async()=>{
	const h=harness();
	try{
		h.files.set('/home/user/cursor.txt','first\n\t😀x\nlast');
		const primary=h.launch(['mousepad','--line=2','--column=3','cursor.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		const w=primary.windows[0];
		assert.equal(last(w,'state').documents[0].cursorOffset,6);
		const remote=h.launch(['mousepad','--line=-2','--column=-3','--encoding=UTF-8','--opening-mode=window','cursor.txt']);
		assert.deepEqual(await remote.done,{code:0});
		assert.equal(last(primary.windows[1],'state').documents[0].cursorOffset,7);
		const listed=h.launch(['mousepad','--list-encodings']);
		assert.deepEqual(await listed.done,{code:0});
		const {MOUSEPAD_N_ENCODINGS,mousepad_encoding_get_charset}=await import('./mousepad-encoding.ts');
		assert.equal(listed.out.stdout,Array.from({length:MOUSEPAD_N_ENCODINGS-1},(_,i)=>mousepad_encoding_get_charset(i+1)).join('\n')+'\n');
		h.files.set('/home/user/latin1.txt',Uint8Array.of(99,97,102,233));
		const encoded=h.launch(['mousepad','--encoding=ISO-8859-1','latin1.txt']);
		assert.deepEqual(await encoded.done,{code:0});
		assert.equal(last(primary.windows[1],'state').documents.at(-1).text,'café');
		const missing=h.launch(['mousepad','missing.txt']);
		assert.deepEqual(await missing.done,{code:0});
		const target=primary.windows[1],doc=last(target,'state').documents.at(-1);
		assert.equal(doc.path,'/home/user/missing.txt');
		assert.equal(doc.text,'');
		assert.equal(doc.modified,true);
		assert.equal(h.files.has(doc.path),false);
		await target.receive({type:'save',payload:{id:doc.id}});
		assert.equal(h.files.get(doc.path),'');
		await target.receive({type:'open',payload:{path:'/home/user/chooser-missing.txt'}});
		assert.match(last(target,'error'),/No such file or directory/);
		assert.equal(last(target,'state').documents.some(d=>d.path.endsWith('chooser-missing.txt')),false);
		for(const window of primary.windows)await window.onClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('mousepad cursor positions count scalar characters and tabs in both directions',async()=>{
	const {mousepadCursorOffset}=await import('./mousepad-cursor.ts');
	const text='x\n\t😀ab\n';
	assert.equal(mousepadCursorOffset(text,1,2,4),2);
	assert.equal(mousepadCursorOffset(text,1,4,4),3);
	assert.equal(mousepadCursorOffset(text,1,-5,4),3);
	assert.equal(mousepadCursorOffset(text,1,-1,4),6);
	assert.equal(mousepadCursorOffset(text,-1,0,4),7);
	assert.equal(mousepadCursorOffset(text,99,2,4),7);
	assert.equal(mousepadCursorOffset('abc\ndef',99,1,4),5);
	assert.equal(mousepadCursorOffset(text,-99,99,4),1);
});

test('Go To dialog coordinates use the upstream visual column and signed line ranges',async()=>{
	const {mousepadCursorPosition,mousepadLineColumns,mousepadCursorOffset}=await import('./mousepad-cursor.ts');
	const text='a\n\t😀x\n';
	assert.deepEqual(mousepadCursorPosition(text,4,4),{line:2,column:5,lines:3});
	assert.equal(mousepadLineColumns(text,1,4),6);
	assert.equal(mousepadLineColumns(text,-2,4),6);
	assert.equal(mousepadLineColumns(text,-1,4),0);
	assert.equal(mousepadCursorOffset(text,-2,-1,4),5);
	assert.equal(mousepadCursorOffset(text,-2,-7,4),2);
	assert.equal(mousepadCursorOffset(text,1,3,4),2);
	assert.equal(mousepadCursorOffset(text,1,-4,4),3);
});

test('Mousepad text edit actions preserve scalar ranges and grouped undo',async()=>{
	const {GtkSourceBuffer}=await import('./gtksourceview/gtksourcebuffer.ts');
	const {changeCase,duplicate,deleteLine}=await import('./mousepad-edit.ts');
	const b=new GtkSourceBuffer();
	try{
		b.beginNotUndoableAction();b.setText('aß\nxyz');b.endNotUndoableAction();b.setModified(false);
		b.selectRange(b.getIterAtOffset(2),b.getStartIter());
		changeCase(b,'upper');assert.equal(b.getText(),'ASS\nxyz');b.undo();assert.equal(b.getText(),'aß\nxyz');
		b.placeCursor(b.getIterAtOffset(1));changeCase(b,'upper');assert.equal(b.getText(),'aSS\nxyz');b.undo();
		b.placeCursor(b.getIterAtOffset(1));duplicate(b);assert.equal(b.getText(),'aß\naß\nxyz');b.undo();assert.equal(b.getText(),'aß\nxyz');
		b.placeCursor(b.getEndIter());duplicate(b);assert.equal(b.getText(),'aß\nxyz\nxyz');b.undo();
		b.placeCursor(b.getIterAtOffset(1));deleteLine(b);assert.equal(b.getText(),'\nxyz');b.undo();
		b.placeCursor(b.getIterAtOffset(2));deleteLine(b);assert.equal(b.getText(),'');b.undo();assert.equal(b.getText(),'aß\nxyz');
	}finally{b.dispose();}
});

test('clipboard actions use the shared broker and ignore stale asynchronous edits',async()=>{
	const {GtkSourceBuffer}=await import('./gtksourceview/gtksourcebuffer.ts');
	const {clipboardEdit}=await import('./mousepad-edit.ts');
	const b=new GtkSourceBuffer({text:'alpha😀'});let clipboardText='',pending;
	const clipboard={async writeText(selection,text){assert.equal(selection,'clipboard');clipboardText=text;},async readText(selection){assert.equal(selection,'clipboard');return clipboardText;}};
	try{
		b.selectRange(b.getEndIter(),b.getIterAtOffset(5));
		await clipboardEdit(b,clipboard,'copy',()=>true);assert.equal(clipboardText,'😀');assert.equal(b.getText(),'alpha😀');
		await clipboardEdit(b,clipboard,'cut',()=>true);assert.equal(b.getText(),'alpha');
		await clipboardEdit(b,clipboard,'paste',()=>true);assert.equal(b.getText(),'alpha😀');
		const delayed={...clipboard,readText:()=>new Promise(resolve=>{pending=resolve;})};
		const paste=clipboardEdit(b,delayed,'paste',()=>true);
		b.placeCursor(b.getStartIter());pending('stale');await paste;
		assert.equal(b.getText(),'alpha😀');
		await clipboardEdit(b,clipboard,'paste',()=>false);assert.equal(b.getText(),'alpha😀');
	}finally{b.dispose();}
});

test('tab order and navigation follow the primary and cycle-tabs setting',async()=>{
	const h=harness();
	try{
		h.files.set('/home/user/.config/Mousepad/settings.conf',"[org/xfce/mousepad/preferences/window]\nalways-show-tabs=true\ncycle-tabs=true\n");
		const primary=h.launch(['mousepad','a.txt','b.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length===2,'initial tabs');
		const w=primary.windows[0],state=()=>last(w,'state');
		const [a,b]=state().documents.map(d=>d.id);
		assert.equal(state().alwaysShowTabs,true);
		assert.equal(state().cycleTabs,true);
		await w.receive({type:'next-tab'});assert.equal(state().active,a);
		await w.receive({type:'previous-tab'});assert.equal(state().active,b);
		await w.receive({type:'go-to-tab',payload:{index:0}});assert.equal(state().active,a);
		await w.receive({type:'new'});const c=state().active;
		assert.deepEqual(state().documents.map(d=>d.id),[a,c,b]);
		await w.receive({type:'reorder-tab',payload:{id:b,index:0}});
		assert.deepEqual(state().documents.map(d=>d.id),[b,a,c]);
		assert.equal(state().active,c);
		await w.receive({type:'go-to-tab',payload:{index:9}});assert.equal(state().active,c);
		await w.receive({type:'next-tab'});assert.equal(state().active,b);
		await w.receive({type:'reorder-tab',payload:{id:c,index:-1}});assert.deepEqual(state().documents.map(d=>d.id),[b,a,c]);
		await w.onClose();assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('Save As cancel, overwrite confirmation, exact encoded bytes and stale replies',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'untitled');
		const w=primary.windows[0],doc=last(w,'state').documents[0];
		const {MOUSEPAD_ENCODING_UTF_8,MOUSEPAD_ENCODING_ISO_8859_1}=await import('./mousepad-encoding.ts');
		await w.receive({type:'edit',payload:{id:doc.id,text:'café\nsecond',modified:true,revision:1}});
		const first=w.receive({type:'save',payload:{id:doc.id}});
		await until(()=>last(w,'save-as-dialog'),'Save As');
		const stale=last(w,'save-as-dialog').request;
		await answer(w,'save-as-dialog','cancel');await first;
		assert.equal(w.title,'*Untitled 1 - Mousepad');
		const second=w.receive({type:'save-as',payload:{id:doc.id}});
		await until(()=>last(w,'save-as-dialog').request!==stale,'second Save As');
		await w.receive({type:'dialog-answer',payload:{request:stale,choice:'save',path:'/home/user/stale',encoding:MOUSEPAD_ENCODING_UTF_8}});
		assert.equal(h.files.has('/home/user/stale'),false);
		await answer(w,'save-as-dialog','save',{path:'/home/user/a.txt',encoding:MOUSEPAD_ENCODING_ISO_8859_1});
		await until(()=>last(w,'replace-dialog'),'overwrite question');
		assert.equal(h.files.get('/home/user/a.txt'),'alpha\n');
		await answer(w,'replace-dialog','cancel');await second;
		assert.equal(h.files.get('/home/user/a.txt'),'alpha\n');
		assert.equal(w.title,'*Untitled 1 - Mousepad');
		await w.receive({type:'file-format',payload:{id:doc.id,revision:2,text:'café\nsecond',lineEnding:2}});
		const third=w.receive({type:'save',payload:{id:doc.id}});
		await until(()=>last(w,'save-as-dialog').request!==stale&&last(w,'save-as-dialog').request>last(w,'replace-dialog').request,'third Save As');
		await answer(w,'save-as-dialog','save',{path:'/home/user/new.txt',encoding:MOUSEPAD_ENCODING_ISO_8859_1});await third;
		assert.deepEqual([...h.rawWrites.get('/home/user/new.txt')],[99,97,102,233,13,10,115,101,99,111,110,100]);
		assert.equal(w.title,'~/new.txt - Mousepad');
		assert.equal(last(w,'saved').document.format.encoding,MOUSEPAD_ENCODING_ISO_8859_1);
		await w.receive({type:'file-format',payload:{id:doc.id,revision:3,text:'café\nsecond',writeBom:true}});
		await w.receive({type:'save',payload:{id:doc.id}});
		assert.deepEqual([...h.rawWrites.get('/home/user/new.txt')],[239,187,191,99,97,102,195,169,13,10,115,101,99,111,110,100]);
		assert.equal(last(w,'saved').document.format.encoding,MOUSEPAD_ENCODING_UTF_8);
		await w.onClose();assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('independent document formats, external modifications and Save on close',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'first');
		assert.deepEqual(await h.launch(['mousepad','--opening-mode=window','a.txt']).done,{code:0});
		const [a,b]=primary.windows,[ad,bd]=[a,b].map(w=>last(w,'state').documents[0]);
		await a.receive({type:'file-format',payload:{id:ad.id,revision:1,text:'first\nline',lineEnding:2}});
		await a.receive({type:'save',payload:{id:ad.id}});
		assert.deepEqual([...h.rawWrites.get('/home/user/a.txt')],[...new TextEncoder().encode('first\r\nline')]);
		await b.receive({type:'edit',payload:{id:bd.id,revision:1,text:'other\nline',modified:true}});
		const closing=b.onClose();
		await until(()=>last(b,'confirm-close'),'save on close');await answer(b,'confirm-close','save');
		await until(()=>last(b,'external-change-dialog'),'external change');
		assert.equal(h.files.get('/home/user/a.txt'),'first\r\nline');
		await answer(b,'external-change-dialog','replace');await closing;
		assert.equal(b.closed,true);
		assert.equal(h.files.get('/home/user/a.txt'),'other\nline');
		// A named document doesn't lose its location when a Save As fails.
		await a.receive({type:'edit',payload:{id:ad.id,revision:2,text:'😀',modified:true}});
		const failed=a.receive({type:'save-as',payload:{id:ad.id}});
		await until(()=>last(a,'save-as-dialog'),'unrepresentable Save As');
		await answer(a,'save-as-dialog','save',{path:'/home/user/no.txt',encoding:2});
		await failed;assert.ok(last(a,'error'));assert.equal(h.files.has('/home/user/no.txt'),false);
		assert.equal(a.title,'*~/a.txt - Mousepad');
		const close=a.onClose();await until(()=>last(a,'confirm-close'),'discard');await answer(a,'confirm-close','discard');await close;
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('Save All saves named docs first, then prompts for untitled in reverse order',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt','b.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length===2,'named docs');
		const w=primary.windows[0],state=()=>last(w,'state'),[a,b]=state().documents;
		await w.receive({type:'edit',payload:{id:a.id,revision:1,text:'edited A',modified:true}});
		await w.receive({type:'edit',payload:{id:b.id,revision:1,text:'edited B',modified:true}});
		await w.receive({type:'new'});const c=state().active;
		await w.receive({type:'edit',payload:{id:c,revision:1,text:'untitled C',modified:true}});
		await w.receive({type:'new'});const d=state().active;
		await w.receive({type:'edit',payload:{id:d,revision:1,text:'untitled D',modified:true}});
		await w.receive({type:'select',payload:{id:a.id}});
		const saving=w.receive({type:'save-all'});
		await until(()=>last(w,'save-as-dialog'),'first queued save');
		assert.equal(h.files.get(a.path),'edited A');assert.equal(h.files.get(b.path),'edited B');
		assert.equal(last(w,'save-as-dialog').id,d);
		await answer(w,'save-as-dialog','save',{path:'/home/user/d.txt',encoding:18});
		await until(()=>last(w,'save-as-dialog').id===c,'second queued save');
		await answer(w,'save-as-dialog','save',{path:'/home/user/c.txt',encoding:18});await saving;
		assert.equal(state().active,a.id);assert.equal(h.files.get('/home/user/c.txt'),'untitled C');assert.equal(h.files.get('/home/user/d.txt'),'untitled D');
		assert.ok(state().documents.every(doc=>!doc.modified));
		await w.onClose();assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('Reload preserves visual cursor, protects unsaved changes, and reports load errors',async()=>{
	const h=harness();
	try{
		h.files.set('/home/user/a.txt','first\n\told\nlast');
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'initial doc');
		const w=primary.windows[0],doc=last(w,'state').documents[0];
		h.replaceExternally(doc.path,'new\n\tnew\nlast');
		await w.receive({type:'reload',payload:{id:doc.id,line:1,column:9}});
		const reloaded=()=>last(w,'reloaded').document;
		assert.equal(reloaded().text,'new\n\tnew\nlast');
		assert.equal(reloaded().cursorOffset,6);assert.equal(reloaded().modified,false);
		await w.receive({type:'edit',payload:{id:doc.id,revision:2,text:'unsaved',modified:true}});
		const first=w.receive({type:'reload',payload:{id:doc.id,line:0,column:0}});
		await until(()=>last(w,'reload-dialog'),'reload prompt');
		const old=last(w,'reload-dialog').request;
		await answer(w,'reload-dialog','cancel');await first;
		assert.equal(w.title,'*~/a.txt - Mousepad');
		const second=w.receive({type:'reload',payload:{id:doc.id,line:0,column:1}});
		await until(()=>last(w,'reload-dialog').request!==old,'revert prompt');
		await answer(w,'reload-dialog','reload');await second;
		assert.equal(reloaded().text,'new\n\tnew\nlast');assert.equal(reloaded().cursorOffset,1);assert.equal(w.title,'~/a.txt - Mousepad');
		h.files.delete(doc.path);
		await w.receive({type:'reload',payload:{id:doc.id,line:0,column:0}});
		assert.match(last(w,'error'),/No such file or directory/);
		const close=w.onClose();await until(()=>last(w,'confirm-close'),'deleted file close prompt');await answer(w,'confirm-close','discard');await close;
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('read-only documents offer Save As on close rather than overwrite',async()=>{
	const h=harness();
	try{
		h.readOnly.add('/home/user/a.txt');
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'read-only document');
		const w=primary.windows[0],doc=last(w,'state').documents[0];assert.equal(doc.readOnly,true);
		await w.receive({type:'edit',payload:{id:doc.id,revision:1,text:'edited',modified:true}});
		const close=w.onClose();await until(()=>last(w,'confirm-close'),'read-only close');
		assert.equal(last(w,'confirm-close').readOnly,true);
		await answer(w,'confirm-close','save-as');
		await until(()=>last(w,'save-as-dialog'),'read-only save as');
		await answer(w,'save-as-dialog','save',{path:'/home/user/writable.txt',encoding:18});
		await close;assert.deepEqual(await primary.done,{code:0});
		assert.equal(h.files.get(doc.path),'alpha\n');assert.equal(h.files.get('/home/user/writable.txt'),'edited');
	}finally{h.close();}
});

// the view half of mousepad-encoding-dialog.c for the tests: the reads the
// radio buttons and combo box would ask for, and the response
const encodingDialog={
	shown:w=>last(w,'encoding-dialog'),
	tested:w=>last(w,'encoding-dialog-tested'),
	async read(w,encoding){
		const request=last(w,'encoding-dialog').request,serial=(w.readSerial=(w.readSerial??0)+1);
		const before=w.sent.filter(([t])=>t==='encoding-dialog-preview').length;
		await w.receive({type:'encoding-dialog-read',payload:{request,serial,encoding}});
		await until(()=>w.sent.filter(([t])=>t==='encoding-dialog-preview').length>before,'preview');
		return last(w,'encoding-dialog-preview');
	},
	respond:(w,response)=>w.receive({type:'encoding-dialog-response',payload:{request:last(w,'encoding-dialog').request,response}}),
};
const MOUSEPAD_RESPONSE_CANCEL=0,MOUSEPAD_RESPONSE_OK=8;

test('a latin1 file in UTF-8 runs the encoding dialog, the remote waits, ISO-8859-1 loads it',async()=>{
	const h=harness();
	const enc=await import('./mousepad-encoding.ts');
	try{
		h.files.set('/home/user/latin1.txt',Uint8Array.of(99,97,102,233,10));
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		const w=primary.windows[0];
		const remote=h.launch(['mousepad','latin1.txt']);
		let finished=false;remote.done.then(()=>{finished=true;});
		await until(()=>encodingDialog.shown(w),'encoding dialog');
		assert.equal(encodingDialog.shown(w).title,'The document is not UTF-8 valid.');
		assert.equal(encodingDialog.shown(w).system,false);
		await until(()=>encodingDialog.tested(w),'encodings tested');
		const tested=encodingDialog.tested(w);
		assert.equal(tested.defaultLabel,'Default (UTF-8, partial)');
		assert.equal(tested.subtitle,'Other valid encodings were found, please choose below.');
		assert.equal(tested.activate,'other');
		assert.equal(tested.otherLabel,undefined);
		const charsets=tested.rows.map(([label])=>label);
		assert.ok(charsets.includes('ISO-8859-1')&&charsets.includes('WINDOWS-1252')&&!charsets.includes('SHIFT_JIS'));
		// what musl cannot open is never proposed
		assert.ok(!charsets.includes('IBM850')&&!charsets.includes('UTF-7'));
		assert.ok(w.sent.filter(([t])=>t==='encoding-dialog-progress').length>40);
		// the remote's command line has not returned while the dialog runs
		await tick(30);
		assert.equal(finished,false);
		assert.equal(last(w,'state').documents.length,1);
		// the preview for an encoding that fails, then the chosen one
		const failed=await encodingDialog.read(w,enc.MOUSEPAD_ENCODING_UTF_7);
		assert.deepEqual([failed.ok,failed.text,failed.error],[false,'','<b>Conversion from character set \u201cUTF-7\u201d to \u201cUTF-8\u201d is not supported.</b>']);
		const preview=await encodingDialog.read(w,enc.MOUSEPAD_ENCODING_ISO_8859_1);
		assert.deepEqual([preview.ok,preview.text,preview.error],[true,'café\n',null]);
		await encodingDialog.respond(w,MOUSEPAD_RESPONSE_OK);
		assert.deepEqual(await remote.done,{code:0});
		assert.ok(w.sent.some(([t,p])=>t==='encoding-dialog-close'&&p.request===encodingDialog.shown(w).request));
		const doc=last(w,'state').documents.at(-1);
		assert.equal(doc.path,'/home/user/latin1.txt');
		assert.equal(doc.text,'café\n');
		assert.equal(doc.format.encoding,enc.MOUSEPAD_ENCODING_ISO_8859_1);
		for(const window of primary.windows)await window.onClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('Cancel in the encoding dialog opens no tab, and a window left empty goes away',async()=>{
	const h=harness();
	try{
		h.files.set('/home/user/latin1.txt',Uint8Array.of(0xe9));
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		// tab mode: the active window keeps its tabs
		const first=h.launch(['mousepad','latin1.txt']);
		const w=primary.windows[0];
		await until(()=>encodingDialog.shown(w),'encoding dialog');
		await encodingDialog.respond(w,MOUSEPAD_RESPONSE_CANCEL);
		assert.deepEqual(await first.done,{code:0});
		assert.deepEqual(last(w,'state').documents.map(d=>d.path),['/home/user/a.txt']);
		// window mode: the new window has no document and is destroyed
		const second=h.launch(['mousepad','--opening-mode=window','latin1.txt']);
		await until(()=>primary.windows[1]&&encodingDialog.shown(primary.windows[1]),'second dialog');
		const w2=primary.windows[1];
		// closing the dialog (Escape, the WM) is not OK either
		await w2.receive({type:'encoding-dialog-response',payload:{request:encodingDialog.shown(w2).request,response:-4}});
		assert.deepEqual(await second.done,{code:0});
		assert.equal(w2.closed,true);
		assert.equal(w.closed,false);
		await w.onClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('--encoding without a value runs the dialog, --encoding= is an invalid encoding',async()=>{
	const h=harness();
	const enc=await import('./mousepad-encoding.ts');
	try{
		h.files.set('/home/user/sjis.txt',Uint8Array.of(0x82,0xa0,0x0a));h.files.set('/home/user/other.txt','other\n');
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		const w=primary.windows[0];
		// G_OPTION_FLAG_OPTIONAL_ARG: the last argument, or one before a dash, has no value
		const remote=h.launch(['mousepad','b.txt','--encoding']);
		await until(()=>encodingDialog.shown(w),'encoding dialog');
		// the document's file starts in the default encoding, so even valid
		// UTF-8 is "not valid" here, as upstream says
		assert.equal(encodingDialog.shown(w).title,'The document is not UTF-8 valid.');
		await until(()=>encodingDialog.tested(w),'encodings tested');
		assert.equal(encodingDialog.tested(w).defaultLabel,'Default (UTF-8)');
		assert.equal(encodingDialog.tested(w).activate,'default-toggled');
		await encodingDialog.read(w,enc.MOUSEPAD_ENCODING_UTF_8);
		await encodingDialog.respond(w,MOUSEPAD_RESPONSE_OK);
		assert.deepEqual(await remote.done,{code:0});
		assert.equal(last(w,'state').documents.at(-1).text,'beta\n');
		// a SHIFT_JIS file through the dialog
		const sjis=h.launch(['mousepad','--encoding','--','sjis.txt']);
		await until(()=>w.sent.filter(([t])=>t==='encoding-dialog').length===2,'second dialog');
		await until(()=>w.sent.filter(([t])=>t==='encoding-dialog-tested').length===2,'second test');
		assert.ok(encodingDialog.tested(w).rows.some(([label])=>label==='SHIFT_JIS'));
		const preview=await encodingDialog.read(w,enc.MOUSEPAD_ENCODING_SHIFT_JIS);
		assert.equal(preview.text,'あ\n');
		await encodingDialog.respond(w,MOUSEPAD_RESPONSE_OK);
		assert.deepEqual(await sjis.done,{code:0});
		const doc=last(w,'state').documents.at(-1);
		assert.deepEqual([doc.text,doc.format.encoding],['あ\n',enc.MOUSEPAD_ENCODING_SHIFT_JIS]);
		// "--encoding=" passes the empty string: mousepad_encoding_find fails
		const empty=h.launch(['mousepad','--encoding=','other.txt']);
		assert.deepEqual(await empty.done,{code:0});
		assert.equal(empty.out.stderr,"Invalid encoding '': ignored\n");
		assert.equal(w.sent.filter(([t])=>t==='encoding-dialog').length,2);
		for(const window of primary.windows)await window.onClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

test('a BOM that disagrees with the chosen encoding asks mousepad_dialogs_confirm_encoding',async()=>{
	const h=harness();
	const enc=await import('./mousepad-encoding.ts');
	try{
		h.files.set('/home/user/bom.txt',Uint8Array.of(0xef,0xbb,0xbf,0x61,0x0a));
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length,'primary window');
		const w=primary.windows[0];
		const confirm=async(answer)=>{
			const asked=w.sent.filter(([t])=>t==='encoding-confirm').length;
			const remote=h.launch(['mousepad','--encoding=ISO-8859-1','bom.txt']);
			await until(()=>w.sent.filter(([t])=>t==='encoding-confirm').length>asked,'confirm');
			const question=last(w,'encoding-confirm');
			assert.deepEqual([question.charset,question.userCharset],['UTF-8','ISO-8859-1']);
			await w.receive({type:'encoding-dialog-response',payload:{request:question.request,response:answer}});
			assert.deepEqual(await remote.done,{code:0});
			const doc=last(w,'state').documents.find(d=>d.path==='/home/user/bom.txt');
			await w.receive({type:'close-tab',payload:{id:doc.id}});
			return doc;
		};
		// Yes keeps ISO-8859-1 and reads the BOM bytes as text
		const yes=await confirm(-8);
		assert.deepEqual([yes.text,yes.format.encoding,yes.format.write_bom],['ï»¿a\n',enc.MOUSEPAD_ENCODING_ISO_8859_1,false]);
		// No (or closing it) uses the BOM's encoding
		const no=await confirm(-9);
		assert.deepEqual([no.text,no.format.encoding,no.format.write_bom],['a\n',enc.MOUSEPAD_ENCODING_UTF_8,true]);
		for(const window of primary.windows)await window.onClose();
		assert.deepEqual(await primary.done,{code:0});
	}finally{h.close();}
});

// org.gtk.Actions.List sends g_action_group_list_actions, the GHashTable
// order of the application's GSimpleActionGroup. Recorded from the wasm
// Mousepad e9b6bebf by src/xfce/mousepad/tests/differential-browser.mjs
// (Chromium, 2026-12-01).
test('org.gtk.Actions.List gives the GHashTable order of the wasm build',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt']);
		await until(()=>h.windows.length,'the window');
		const peer=await DBusClient.connect(h.routerFor());
		try{
			const [names]=await peer.call({destination:'org.xfce.mousepad',path:'/org/xfce/mousepad',interface:'org.gtk.Actions',member:'List',signature:'',values:[]});
			assert.deepEqual(names,['preferences.file.auto-reload','preferences.view.insert-spaces','preferences.view.color-scheme','preferences.window.always-show-tabs','preferences.view.show-whitespace.leading','preferences.view.highlight-current-line','preferences.view.show-line-endings','preferences.window.remember-position','preferences.view.word-wrap','preferences.window.client-side-decorations','preferences.view.show-whitespace.trailing','preferences.view.show-right-margin','preferences','preferences.window.expand-tabs','preferences.file.make-backup','preferences.view.show-whitespace','state.search.highlight-all','preferences.file.monitor-changes','preferences.view.show-whitespace.inside','preferences.view.use-default-monospace-font','preferences.window.app-name-in-title','preferences.view.indent-on-tab','preferences.window.path-in-title','preferences.window.cycle-tabs','preferences.view.smart-backspace','preferences.window.toolbar-visible','preferences.view.show-line-numbers','state.search.incremental','preferences.view.match-braces','preferences.view.auto-indent','quit','preferences.file.add-last-end-of-line','preferences.window.remember-size','preferences.window.remember-state','mousepad-plugin-shortcuts']);
		}finally{peer.close();}
		assert.deepEqual(await h.launch(['mousepad','--quit']).done,{code:0});
		await primary.done;
	}finally{h.close();}
});

test('opening an already-open file switches to its existing tab and presents the window without duplicates',async()=>{
	const h=harness();
	try{
		const primary=h.launch(['mousepad','a.txt','b.txt']);
		await until(()=>last(primary.windows[0]??{sent:[]},'state')?.documents.length===2,'two tabs');
		const w=primary.windows[0];
		const initial=last(w,'state');
		assert.deepEqual(initial.documents.map(d=>d.path),['/home/user/a.txt','/home/user/b.txt']);
		const idA=initial.documents[0].id;
		const idB=initial.documents[1].id;
		assert.equal(initial.active,idB);
		// Reopening a.txt via remote CLI switches to tab A and presents the window
		const presentsBefore=w.sent.filter(([t])=>t==='present').length;
		const reopen=h.launch(['mousepad','/home/user/./a.txt']);
		assert.deepEqual(await reopen.done,{code:0});
		const afterReopen=last(w,'state');
		assert.deepEqual(afterReopen.documents.map(d=>d.path),['/home/user/a.txt','/home/user/b.txt']);
		assert.equal(afterReopen.active,idA);
		assert.ok(w.sent.filter(([t])=>t==='present').length>presentsBefore);
		// Reopening b.txt via view 'open' message with file:// URI switches to tab B without duplicating
		await w.receive({type:'open',payload:{path:'file:///home/user/b.txt'}});
		const afterViewOpen=last(w,'state');
		assert.deepEqual(afterViewOpen.documents.map(d=>d.path),['/home/user/a.txt','/home/user/b.txt']);
		assert.equal(afterViewOpen.active,idB);
		// Concurrent opens of the same new file only add one tab
		h.files.set('/home/user/c.txt','gamma\n');
		await Promise.all([
			w.receive({type:'open',payload:{path:'/home/user/c.txt'}}),
			w.receive({type:'open',payload:{path:'/home/user/c.txt'}}),
		]);
		const afterConcurrent=last(w,'state');
		assert.deepEqual(afterConcurrent.documents.map(d=>d.path),['/home/user/a.txt','/home/user/b.txt','/home/user/c.txt']);
		assert.deepEqual(await h.launch(['mousepad','--quit']).done,{code:0});
		await primary.done;
	}finally{h.close();}
});
