// End-to-end of the xfce4-terminal 1.2.0 (bcc92696) port: the real worker
// (startTerminal from terminal.worker.ts) driven on the NativePortHost, bus,
// xfconf, fs and PTY doubles of test-fixtures.mjs, and the page view
// (createTerminalView from terminal.view.ts) on the dialogs.test-env fake
// DOM. The doubles live in the test files only; production code has no fake
// transport. Run with node --experimental-transform-types.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installDom} from './dialogs.test-env.mjs';
installDom();
import {busDouble,ptyDouble,filesDouble,channelDouble,processDouble,tick} from './test-fixtures.mjs';
const {startTerminal}=await import('./terminal.worker.ts');
const {createTerminalView}=await import('./terminal.view.ts');
const {installGuestPageText}=await import('../../vgtk/theme/guestText.ts');

// A monospace guest Pango text service stub: the VTE widget needs the raw
// layout API (measureUnits / contextMetrics in Pango units) to size the
// grid, and the GtkWindow title-bar measurement needs service.fontOptions and
// layout.measure / fontMetrics. All extents are an 8x16 monospace cell.
function pangoLayout(){
	const metrics=text=>{const n=[...String(text)].length;return {logical:{x:0,y:0,width:n*8*1024,height:16*1024},ink:{x:0,y:0,width:n*8*1024,height:16*1024},baseline:12*1024,missingGlyphs:0};};
	return {
		measure:(text)=>metrics(text),
		measureUnits:(text)=>metrics(text),
		contextMetrics:()=>({ascent:12*1024,descent:4*1024,height:16*1024}),
		fontMetrics:()=>({approximateCharWidth:8*1024,approximateDigitWidth:8*1024}),
		cursorPosition:()=>undefined,
		draw(){},dispose(){},
	};
}
function installPangoStub(){
	const options={description:'Monospace 10',language:'en-US',direction:0,dpi:96,antialias:0,hintStyle:0,hintMetrics:2,subpixelOrder:0};
	return installGuestPageText({
		createLayout:()=>pangoLayout(),
		fontOptions:()=>({...options}),
		createCairoSurface:()=>({dispose(){}}),
		setOptions(){},setScopeOptions(){},removeScopeOptions(){},dispose(){},
	});
}

// a guest with a login shell for uid 1000
const guestFiles=()=>filesDouble({'/bin/dsh':'','/etc/passwd':'user:x:1000:1000::/home/user:/bin/dsh\n'},['/home/user','/tmp']);
const sentOf=(proc,type)=>proc.sent.filter(m=>m.type===type);

test('one process: a window with one tab, the PTY spawn, input to the PTY and data to the view',async()=>{
	const bus=busDouble(),pty=ptyDouble(),files=guestFiles(),ch=channelDouble();
	const p=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:42});
	const handle=await startTerminal(p.host,p.ctx);
	// one keyed view (one window) with one screen (one tab)
	assert.deepEqual([...p.views.keys()],['1']);
	assert.equal(sentOf(p,'window-open').length,1);
	assert.equal(sentOf(p,'screen-open').length,1);
	const screenId=sentOf(p,'screen-open')[0].payload.screenId;
	assert.equal(sentOf(p,'screen-open')[0].payload.windowId,1);
	// the first screen-size spawns the child with the grid, cwd and VTE environment
	await handle.receiveView('1',{type:'screen-size',payload:{screenId,rows:30,columns:100,pixelWidth:800,pixelHeight:480}});
	await tick();
	assert.equal(pty.spawns.length,1);
	const job=pty.spawns[0];
	assert.deepEqual(job.argv,['dsh']);
	assert.equal(job.options.executable,'/bin/dsh');
	assert.equal(job.options.cwd,'/home/user');
	assert.equal(job.options.rows,30);assert.equal(job.options.columns,100);
	assert.equal(job.options.callerPid,42);
	assert.equal(job.options.env.TERM,'xterm-256color');
	assert.equal(job.options.env.COLORTERM,'truecolor');
	assert.equal(job.options.env.VTE_VERSION,'7606');
	assert.deepEqual(sentOf(p,'screen-pty-ready').at(-1).payload,{screenId,pid:job.pid,erase:127});
	// screen-input bytes reach the PTY
	await handle.receiveView('1',{type:'screen-input',payload:{screenId,bytes:Uint8Array.of(108,115,10)}});
	await tick();
	assert.deepEqual(job.writes.at(-1),[108,115,10]);
	// PTY output reaches the view as screen-data for this screen's view
	job.handlers.onData(Uint8Array.of(104,105));
	await tick();
	const data=sentOf(p,'screen-data').at(-1);
	assert.equal(data.key,'1');
	assert.deepEqual([...data.payload.bytes],[104,105]);
	// closing the last window ends the instance: the child is hung up and the
	// bus name is released once the runtime disposes the handle
	await handle.keyedViewClosed('1');
	assert.equal(job.closed,1);
	await handle.dispose();
	assert.ok(!bus.owners.has('org.xfce.Terminal5'));
});

test('a second --tab process reaches the first over D-Bus Launch and adds a tab, then exits 0',async()=>{
	const bus=busDouble(),pty=ptyDouble(),files=guestFiles(),ch=channelDouble();
	const first=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:42});
	const handle=await startTerminal(first.host,first.ctx);
	assert.ok(bus.owners.has('org.xfce.Terminal5'));
	assert.equal(sentOf(first,'screen-open').length,1);
	// the second process finds the owner and hands it its argv over the bus
	const second=processDouble({bus,pty,files,channel:ch.channel,argv:['--tab','-T','remote'],pid:43,env:{PWD:'/tmp',DESKTOP_STARTUP_ID:'id1'}});
	const client=await startTerminal(second.host,second.ctx);
	assert.deepEqual(client.exited,{code:0});
	await client.dispose();
	assert.equal(second.views.size,0,'the client opens no window of its own');
	// --tab added a tab to the last window of the running instance
	assert.equal(sentOf(first,'screen-open').length,2);
	const remote=sentOf(first,'screen-open').at(-1).payload;
	assert.equal(remote.windowId,1);
	assert.equal(remote.title,'remote');
	assert.equal(remote.workingDirectory,'/tmp');
	await handle.keyedViewClosed('1');await handle.dispose();
});

test('new-window from the view opens a second keyed view',async()=>{
	const bus=busDouble(),pty=ptyDouble(),files=guestFiles(),ch=channelDouble();
	const p=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:42});
	const handle=await startTerminal(p.host,p.ctx);
	assert.deepEqual([...p.views.keys()],['1']);
	const screenId=sentOf(p,'screen-open')[0].payload.screenId;
	await handle.receiveView('1',{type:'new-window',payload:{fromWindow:1,inheritFrom:screenId}});
	await tick();
	assert.deepEqual([...p.views.keys()],['1','2']);
	assert.equal(sentOf(p,'window-open').length,2);
	await handle.keyedViewClosed('1');await handle.keyedViewClosed('2');await handle.dispose();
});

test('--version on a GUI launch prints the main.c version text and exits 0',async()=>{
	const bus=busDouble(),pty=ptyDouble(),files=guestFiles(),ch=channelDouble();
	// a running instance; --version still returns before any bus traffic
	const first=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:42});
	const handle=await startTerminal(first.host,first.ctx);
	const logs=[],consoleLog=console.log;console.log=(...a)=>logs.push(a.join(' '));
	let v;
	try{
		const second=processDouble({bus,pty,files,channel:ch.channel,argv:['--version'],pid:43});
		v=await startTerminal(second.host,second.ctx);
	}finally{console.log=consoleLog;}
	assert.deepEqual(v.exited,{code:0});
	assert.match(logs[0],/^xfce4-terminal 1\.2\.0 \(Xfce 4\.21\)/);
	assert.match(logs[0],/Please report bugs to <https:\/\/gitlab\.xfce\.org\/apps\/xfce4-terminal\/-\/issues>/);
	await v.dispose();
	await handle.keyedViewClosed('1');await handle.dispose();
});

// a keydown the canvas handler reads (broadway key event fields plus the
// DOM listener plumbing the fake DOM needs)
function keydown(key){
	return {type:'keydown',key,code:'Key'+key.toUpperCase(),keyCode:key.toUpperCase().charCodeAt(0),location:0,
		shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,isComposing:false,repeat:false,detail:0,
		defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){},stopImmediatePropagation(){},getModifierState(){return false;}};
}
function findByAriaLabel(node,label,out=[]){
	for(const child of node.children){
		if(child.getAttribute&&child.getAttribute('aria-label')===label)out.push(child);
		findByAriaLabel(child,label,out);
	}
	return out;
}

test('page view: window-open and screen-open add a tab, and a key event becomes screen-input',async()=>{
	// run the worker to get the real window-open / screen-open / preferences payloads
	const bus=busDouble(),pty=ptyDouble(),files=guestFiles(),ch=channelDouble();
	const p=processDouble({bus,pty,files,channel:ch.channel,argv:[],pid:42});
	const handle=await startTerminal(p.host,p.ctx);
	const forKey1=p.sent.filter(m=>m.key==='1');
	const windowOpen=forKey1.find(m=>m.type==='window-open').payload;
	const screenOpen=forKey1.find(m=>m.type==='screen-open').payload;
	const preferences=forKey1.find(m=>m.type==='preferences')?.payload;

	// build a page view and replay the worker's messages into it
	const restorePango=installPangoStub();
	const sent=[];
	const root=document.createElement('div');document.body.append(root);
	const ctx={id:'terminal:page-'+Date.now(),root,send(type,payload){sent.push({type,payload});},requestClose(){},mountTransient(){return ()=>{};}};
	const view=createTerminalView(ctx);
	if(preferences)view.receive({type:'preferences',payload:preferences});
	view.receive({type:'window-open',payload:windowOpen});
	// The TerminalScreen (its VTE canvas and the ::commit -> screen-input
	// wiring) is built and added to the notebook before setToplevel runs
	// terminal_screen_force_resize_window, which derives the WM client-size
	// hints from real themed-widget measurement. The fake DOM measures
	// nothing, so that one geometry step throws "Invalid GtkWindow geometry
	// hint"; the tab is already in place, so tolerate it here.
	try{view.receive({type:'screen-open',payload:screenOpen});}
	catch(error){if(!/geometry hint/.test(String(error)))throw error;}

	// the tab appears: one VTE canvas under the window
	const canvases=findByAriaLabel(root,'Terminal');
	assert.equal(canvases.length,1,'one tab opened');

	// a key event becomes screen-input (vte ::commit -> screen-input)
	canvases[0].dispatchEvent(keydown('a'));
	const input=sent.find(m=>m.type==='screen-input');
	assert.ok(input,'the keydown produced screen-input');
	assert.deepEqual([...input.payload.bytes],[0x61]);
	assert.equal(input.payload.screenId,screenOpen.screenId);

	view.dispose();root.remove();restorePango();
	await handle.keyedViewClosed('1');await handle.dispose();
});
