// Regression for Mousepad e9b6bebf + 231192f, action_quit.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const base='../../../.parity/mousepad-tests/';
const {MousepadApplication}=require(base+'xfce/mousepad/mousepad-application.js');
const {port}=require(base+'xfce/mousepad/port.js');
const {NativePortRegistry,NativePortRuntime}=require(base+'vgtk/platform/nativePorts.js');
test('quit retains close action across destruction of the last window',async()=>{
	const app=new MousepadApplication();
	const win=app.createWindow(async()=>true);
	win.addDocument(app.createDocument());
	const close=win.lookupCloseAction();
	assert.equal(await app.actionQuit(),true);
	assert.equal(win.lookupCloseAction(),null);
	assert.equal(close.getState(),true);
	assert.equal(app.windows.length,0);
});
test('quit aborts on cancellation and restores session handler',async()=>{
	let saves=0,allow=false;
	const app=new MousepadApplication(()=>saves++);
	const first=app.createWindow(async()=>true);
	first.addDocument(app.createDocument());
	const second=app.createWindow(async()=>allow);
	second.addDocument(app.createDocument());
	const third=app.createWindow(async()=>true);
	third.addDocument(app.createDocument());
	assert.equal(await app.actionQuit(),false);
	assert.equal(first.lookupCloseAction(),null);
	assert.equal(second.lookupCloseAction().getState(),false);
	assert.deepEqual(app.windows,[second,third]);
	assert.equal(app.quitting,false);assert.equal(saves,1);
	allow=true;
	assert.equal(await app.actionQuit(),true);
	assert.equal(app.windows.length,0);
});
function fixture(search='?native-mousepad=1'){
	const events=[];let pid=19;
	const adapter={
		services:{env:{HOME:'/home/user'},fs:{readFile:async()=>new TextEncoder().encode('hello'),writeFileAtomic:async(path,data)=>events.push(['write',path,new TextDecoder().decode(data)])}},
		registerProcess:async()=>++pid,
		unregisterProcess:async(...args)=>events.push(['unregister',...args]),
		openView:async(id,options)=>events.push(['open',id,options]),
		closeView:async id=>events.push(['close',id]),
		send:(id,message)=>events.push(['send',id,message]),
	};
	const registry=new NativePortRegistry([port]);
	return {events,registry,runtime:new NativePortRuntime(registry,search,adapter)};
}
const geometry={width:640,height:480,maximized:false,fullscreen:false};
test('default off and first-launch SIGTERM exit notification regression',async()=>{
	const off=fixture('');assert.equal(await off.runtime.launch(['mousepad']),false);
	await off.runtime.dispose();
	const {runtime,events}=fixture();
	await runtime.startBoot();
	const launched=await runtime.launchInstance(['mousepad']);
	const options=events.find(e=>e[0]==='open')[2];
	assert.equal(options.title,'Untitled 1 - Mousepad');
	assert.equal(options.desktopId,'org.xfce.mousepad.desktop');
	assert.equal(options.iconName,'org.xfce.mousepad');
	assert.equal(options.program,'mousepad');
	assert.equal(runtime.ready('mousepad'),true);
	// The real runtime receives processExited after the kernel has handled
	// SIGTERM. This verifies cleanup ordering, not kernel signal delivery.
	await runtime.processExited(launched.instanceId,launched.pid,0,15);
	assert.equal(runtime.ready('mousepad'),false);
	assert.equal(events.filter(e=>e[0]==='close').length,1);
	assert.equal(events.filter(e=>e[0]==='unregister').length,0);
	const next=await runtime.launchInstance(['mousepad']);
	await runtime.viewClosed(next.instanceId,geometry);
	assert.equal(runtime.ready('mousepad'),false);
	assert.deepEqual(events.find(e=>e[0]==='unregister'),['unregister',next.instanceId,next.pid,0,0]);
	await runtime.dispose();
});
test('worker guest open/save, dirty close confirmation and cancellation',async()=>{
	const {runtime,events}=fixture();
	const {instanceId}=await runtime.launchInstance(['mousepad','/tmp/example.txt']);
	const doc=events.find(e=>e[0]==='send'&&e[2].type==='state')[2].payload.documents[0];
	assert.equal(doc.text,'hello');
	await runtime.receive(instanceId,{type:'edit',payload:{id:doc.id,text:'edited',modified:true,revision:1}});
	await assert.rejects(runtime.viewClosed(instanceId,geometry),/confirmation/);
	assert.equal(runtime.ready('mousepad'),true);
	await runtime.receive(instanceId,{type:'save',payload:{id:doc.id}});
	assert.deepEqual(events.find(e=>e[0]==='write'),['write','/tmp/example.txt','edited\n']);
	await runtime.viewClosed(instanceId,geometry);
	assert.equal(runtime.ready('mousepad'),false);
	await runtime.dispose();
});
