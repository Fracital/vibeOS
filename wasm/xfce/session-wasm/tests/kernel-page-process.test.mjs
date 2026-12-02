import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {ProcKernel} from '../www/proc-kernel.mjs';

test('registered session boot process has independent byte streams, SIGPIPE ignore and normal exit',()=>{
	const log=[],events=[],exited=[];
	const kernel=new ProcKernel({programs:{},log:line=>log.push(line)});
	kernel.subscribe(event=>events.push(event));
	const pid=kernel.registerPageProcess({argv:['xfce4-session'],path:'/usr/bin/xfce4-session'},{onExit:(code,signal)=>exited.push([code,signal])});
	const text=new TextEncoder().encode('xfce4-session: Session Manager running in verbose mode.\n');
	assert.equal(kernel.setPageProcessSignalDisposition(pid,13,'ignore'),0);
	assert.equal(kernel.kill(pid,13),0);
	assert.equal(kernel.procs.get(pid).exited,false);
	assert.equal(kernel.writePageProcess(pid,1,text.subarray(0,17)),17);
	assert.equal(kernel.writePageProcess(pid,2,Uint8Array.of(0xc3)),1);
	assert.equal(kernel.writePageProcess(pid,1,text.subarray(17)),text.length-17);
	assert.equal(kernel.writePageProcess(pid,2,Uint8Array.of(0xa9,0x0a)),2);
	assert.equal(kernel.writePageProcess(pid,1,new TextEncoder().encode('tail')),4);
	assert.equal(kernel.writePageProcess(pid,0,new Uint8Array()),-28);
	assert.equal(kernel.setPageProcessSignalDisposition(pid,9,'ignore'),-28);
	assert.equal(kernel.unregisterPageProcess(pid,0,0),true);
	assert.deepEqual(exited,[[0,0]]);
	assert.equal(kernel.procs.get(pid)?.status,0);
	assert.deepEqual(log.filter(line=>line.startsWith('xfce4-session[')),[
		'xfce4-session['+pid+']: xfce4-session: Session Manager running in verbose mode.',
		'xfce4-session['+pid+']: é',
		'xfce4-session['+pid+']: tail',
	]);
	assert.equal(kernel.writePageProcess(pid,1,text),-71);
	assert.equal(kernel.unregisterPageProcess(pid),false);
	assert.equal(events.filter(e=>e.kind==='exit'&&e.pid===pid).length,1);
});

test('boot stdout accepts a parent-realm Uint8Array subview but not non-byte views',()=>{
	const log=[];
	const kernel=new ProcKernel({programs:{},log:line=>log.push(line)});
	const pid=kernel.registerPageProcess({argv:['xfce4-session']});
	const bytes=runInNewContext('Uint8Array.of(88,0xc3,0xa9,10,89).subarray(1,4)');
	assert.equal(bytes instanceof Uint8Array,false);
	assert.equal(ArrayBuffer.isView(bytes),true);
	assert.equal(kernel.writePageProcess(pid,1,bytes),3);
	assert.equal(kernel.writePageProcess(pid,2,runInNewContext('new Uint16Array([65])')),-28);
	assert.equal(kernel.writePageProcess(pid,2,runInNewContext('new DataView(new ArrayBuffer(4))')),-28);
	assert.equal(kernel.writePageProcess(pid,2,[65]),-28);
	assert.deepEqual(log.filter(line=>line.startsWith('xfce4-session[')),['xfce4-session['+pid+']: é']);
	kernel.unregisterPageProcess(pid);
});

test('a page process registered by another reports it as parent; a dead or unknown parent is 0',()=>{
	const kernel=new ProcKernel({programs:{},log:()=>{}});
	const events=[];kernel.subscribe(event=>events.push(event));
	const appfinder=kernel.registerPageProcess({argv:['xfce4-appfinder']});
	const about=kernel.registerPageProcess({argv:['xfce4-about'],ppid:appfinder});
	assert.equal(kernel.procs.get(about).ppid,appfinder);
	assert.deepEqual(events.filter(e=>e.kind==='spawn'&&e.pid===about).map(e=>e.ppid),[appfinder]);
	// a parent that is not a live process is not reported
	assert.equal(kernel.procs.get(kernel.registerPageProcess({argv:['orphan'],ppid:99999})).ppid,0);
	kernel.unregisterPageProcess(appfinder,0,0);
	assert.equal(kernel.procs.get(kernel.registerPageProcess({argv:['late'],ppid:appfinder})).ppid,0);
	assert.equal(kernel.procs.get(kernel.registerPageProcess({argv:['self'],ppid:'7'})).ppid,0);
	kernel.unregisterPageProcess(about,0,0);
});
