import test from 'node:test';
import assert from 'node:assert/strict';
import {ProcFs} from '../www/kernel-proc.mjs';
const fixture=(opts={})=>{
 const kernel={procs:new Map(),nextPid:100,fs:{mounts:()=>[]},log:()=>{}};
 const fs=new ProcFs(kernel,{uname:{sysname:'Linux',release:'6',machine:'wasm32',version:'test'},...opts});
 return {kernel,fs,read:(path,caller=0)=>new TextDecoder().decode(fs.readPage('read',path,caller))};
};
test('CPU identity is browser topology, not measured frequency',()=>{
 const {fs,read}=fixture();
 assert.match(read('/proc/cpuinfo'),/^model name\s*: Wasm/);
 for(const f of ['model name','processor','cpu cores'])assert.equal(fs.procAvailable('/proc/cpuinfo',f),true);
 assert.equal(fs.procAvailable('/proc/cpuinfo','cpu MHz'),false);
 assert.doesNotMatch(read('/proc/cpuinfo'),/cpu MHz/);
 assert.equal(fs.procAvailable('/sys/devices/system/cpu/cpufreq/policy0/scaling_cur_freq',null),false);
});
test('load averages require a runnable/uninterruptible provider, not synthetic zero',()=>{
 const {fs,read}=fixture();
 for(const f of [null,'load1','load5','load15','loadavg','running','total','lastPid'])assert.equal(fs.procAvailable('/proc/loadavg',f),false);
 assert.throws(()=>read('/proc/loadavg'),{errno:44});
});
