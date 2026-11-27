import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BrowserMemorySampler,measuredMemoryFields} from '../www/kernel-browser-memory.mjs';
import {ProcFs} from '../www/kernel-proc.mjs';

test('async origin samples and JS heap are independent and missing browser APIs stay absent',async()=>{
 let resolve;
 const perf={memory:{usedJSHeapSize:500,jsHeapSizeLimit:1000},measureUserAgentSpecificMemory:()=>new Promise(r=>{resolve=r;})};
 const sampler=new BrowserMemorySampler(perf);
 try{
  assert.deepEqual(sampler.snapshot(),{originBytes:null,jsUsed:500,jsLimit:1000});
  resolve({bytes:4096});await Promise.resolve();
  assert.deepEqual(sampler.snapshot(),{originBytes:4096,jsUsed:500,jsLimit:1000});
  const next=sampler.refresh();resolve({bytes:8192});await next;
  assert.equal(sampler.snapshot().originBytes,8192);
 }finally{sampler.close();}
 const noApi=new BrowserMemorySampler({});
 assert.deepEqual(noApi.snapshot(),{originBytes:null,jsUsed:null,jsLimit:null});noApi.close();
});
test('virtual memory totals do not double-count browser footprint or invent RAM/cache',()=>{
 const fields=measuredMemoryFields({allocated:65536,limit:262144},{originBytes:100000,jsUsed:4000,jsLimit:10000});
 assert.equal(fields.MemTotal,262144);assert.equal(fields.MemFree,196608);assert.equal(fields.MemAvailable,196608);
 assert.equal(fields.VibeosBrowserMemory,100000);assert.equal(fields.VibeosJsHeapUsed,4000);
 assert.equal(Object.hasOwn(fields,'Cached'),false);assert.equal(Object.hasOwn(fields,'Buffers'),false);
 assert.equal(Object.hasOwn(measuredMemoryFields({allocated:65536,limit:null},{}),'MemTotal'),false);
});
test('procfs memory opt-in: real growable linear capacity and scoped browser fields',()=>{
 const memory=new WebAssembly.Memory({initial:1,maximum:4,shared:true});
 const kernel={procs:new Map([[1,{pid:1,inbox:{memory},heapMax:262144}],[2,{pid:2,inbox:{memory},heapMax:262144}]])};
 const fs=new ProcFs(kernel,{kernelCounters:true,browserMemory:()=>({originBytes:1024000,jsUsed:1024,jsLimit:2048})});
 const off=new ProcFs(kernel);
 try{
  const path='/proc/meminfo';
  assert.match(fs.meminfoText(),/MemTotal: 256 kB\nMemAvailable: 192 kB/);
  assert.match(fs.meminfoText(),/VibeosBrowserMemory: 1000 kB/);
  for(const f of ['MemTotal','MemFree','MemAvailable','guest_wasm_memory','VibeosBrowserMemory','VibeosJsHeapUsed','VibeosJsHeapLimit'])assert.equal(fs.procAvailable(path,f),true);
  for(const f of ['Cached','Buffers','physical_ram'])assert.equal(fs.procAvailable(path,f),false);
  assert.equal(off.procAvailable(path,'MemTotal'),false);assert.equal(off.procAvailable(path,'VibeosBrowserMemory'),false);
  memory.grow(1);assert.equal(fs.memoryFields().MemAvailable,131072);
  kernel.procs.clear();assert.equal(fs.procAvailable(path,'MemTotal'),false);
 }finally{fs.close();off.close();}
});
