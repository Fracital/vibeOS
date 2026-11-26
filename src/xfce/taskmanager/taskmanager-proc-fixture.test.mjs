import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {fixtureKernelSource} from './taskmanager-proc-fixture.mjs';
const original=await readFile('wasm/xfce/session-wasm/www/kernel-proc.mjs','utf8');
const proc=(pid,name)=>({pid,name,argv:[name],runtime:'js',pgid:pid,sid:pid,started:1});
const kernel={procs:new Map([[20,proc(20,'xfce4-taskmanager')],[21,proc(21,'other')]])};
const files={};
for(const f of ['stat','meminfo','cpuinfo','uptime'])files['/proc/'+f]='recorded '+f;
for(const pid of [3,10]){
 for(const f of ['stat','status','comm','cmdline'])files['/proc/'+pid+'/'+f]='recorded '+f+' '+pid;
}
files['/proc/10/cmdline']='xfce4-taskmanager\0';
const fixture={version:1,pids:[3,10],files};
const {ProcFs}=await import('data:text/javascript;base64,'+Buffer.from(fixtureKernelSource(original,fixture)).toString('base64'));
const fs=new ProcFs(kernel,{bootTime:1});
const read=(p,c)=>new TextDecoder().decode(fs.readPage('read',p,c));
test('private fixture exposes recorded bytes and only recorded PIDs',()=>{
 assert.deepEqual(fs.readPage('list','/proc',20).filter(x=>/^\d+$/.test(x)),['3','10']);
 assert.equal(read('/proc/3/stat',20),files['/proc/3/stat']);
 assert.equal(read('/proc/stat',20),files['/proc/stat']);
 assert.equal(read('/proc/meminfo',20),files['/proc/meminfo']);
});
test('actual caller alias supports self status without adding an extra listed PID',()=>{
 assert.equal(read('/proc/20/status',20),files['/proc/10/status']);
 assert.equal(read('/proc/self/status',20),files['/proc/10/status']);
 assert.throws(()=>read('/proc/21/status',20));
});
test('all other callers continue using live procfs',()=>{
 assert.deepEqual(fs.readPage('list','/proc',21).filter(x=>/^\d+$/.test(x)),['20','21']);
 assert.equal(read('/proc/21/comm',21),'other\n');
 assert.notEqual(read('/proc/stat',21),files['/proc/stat']);
 assert.throws(()=>read('/proc/3/status',21));
});
test('reject missing data and unexpected source',()=>{
 assert.throws(()=>fixtureKernelSource(original,{...fixture,files:{}}));
 assert.throws(()=>fixtureKernelSource('',fixture));
});
