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
test('aggregate compatibility ticks preserve measured WASM elapsed intervals across exit/exec',()=>{
 const {kernel,fs,read}=fixture();
 const ticks=()=>Number(read('/proc/stat').split(/\s+/)[1]);
 assert.equal(fs.procAvailable('/proc/stat','vibeos_wasm_busy_ticks'),false);
 const cpu=new BigInt64Array(new SharedArrayBuffer(8));
 Atomics.store(cpu,0,20000n);
 const p={pid:101,cpu};kernel.procs.set(p.pid,p);
 assert.equal(ticks(),2);
 assert.equal(fs.procAvailable('/proc/stat','vibeos_wasm_busy_ticks'),true);
 p.cpuOffset=20000;Atomics.store(cpu,0,10000n);
 assert.equal(ticks(),3);
 p.exited=true;assert.equal(ticks(),3);kernel.procs.delete(p.pid);assert.equal(ticks(),3);
 for(const f of ['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice','cpu0','cpu0:user'])assert.equal(fs.procAvailable('/proc/stat',f),false);
 assert.equal(fs.procAvailable('/proc/stat','btime'),true);
});
