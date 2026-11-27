import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BrowserMemorySampler,measuredMemoryFields} from '../www/kernel-browser-memory.mjs';
import {ProcFs} from '../www/kernel-proc.mjs';

test('async origin samples and JS heap are independent and missing browser APIs stay absent',async()=>{
 let resolve;
 const perf={memory:{usedJSHeapSize:500,jsHeapSizeLimit:1000},measureUserAgentSpecificMemory:()=>new Promise(r=>{resolve=r;})};
 const sampler=new BrowserMemorySampler(perf);
 try{
  assert.deepEqual(sampler.snapshot(),{originBytes:null,jsUsed:500,jsLimit:1000,deviceBytes:null});
  resolve({bytes:4096});await Promise.resolve();
  assert.deepEqual(sampler.snapshot(),{originBytes:4096,jsUsed:500,jsLimit:1000,deviceBytes:null});
  const next=sampler.refresh();resolve({bytes:8192});await next;
  assert.equal(sampler.snapshot().originBytes,8192);
 }finally{sampler.close();}
 const noApi=new BrowserMemorySampler({});
 assert.deepEqual(noApi.snapshot(),{originBytes:null,jsUsed:null,jsLimit:null,deviceBytes:null});noApi.close();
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
  assert.match(fs.meminfoText(),/^MemTotal: 256 kB\nMemFree: 192 kB\nMemAvailable: 192 kB\nBuffers: 0 kB\nCached: 0 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB/);
  assert.match(fs.meminfoText(),/VibeosBrowserMemory: 1000 kB/);
  for(const f of ['MemTotal','MemFree','MemAvailable','guest_wasm_memory','VibeosBrowserMemory','VibeosJsHeapUsed','VibeosJsHeapLimit'])assert.equal(fs.procAvailable(path,f),true);
  for(const f of ['Cached','Buffers','physical_ram'])assert.equal(fs.procAvailable(path,f),false);
  assert.equal(off.procAvailable(path,'MemTotal'),false);assert.equal(off.procAvailable(path,'VibeosBrowserMemory'),false);
  memory.grow(1);assert.equal(fs.memoryFields().MemAvailable,131072);
  kernel.procs.clear();assert.equal(fs.procAvailable(path,'guest_wasm_memory'),false);assert.equal(fs.memoryFields().MemTotal,2048);
 }finally{fs.close();off.close();}
});

test('ceiling fallbacks stay scoped, clamp at zero, and never substitute allocated bytes as total',()=>{
 const a={allocated:65536,limit:null};
 let f=measuredMemoryFields(a,{jsUsed:4096,jsLimit:16384,deviceBytes:1024000});
 assert.equal(f.MemTotal,16384);assert.equal(f.MemAvailable,12288);
 assert.equal(f.VibeosWasmHeapAllocated,65536);
 f=measuredMemoryFields(a,{originBytes:900000,deviceBytes:1024000});
 assert.equal(f.MemTotal,1024000);assert.equal(f.MemAvailable,124000);
 f=measuredMemoryFields(a,{deviceBytes:32768});
 assert.equal(f.MemTotal,32768);assert.equal(f.MemAvailable,0);
 assert.equal(measuredMemoryFields(a,{jsUsed:1,jsLimit:0}).MemTotal,undefined);
 assert.equal(measuredMemoryFields(a,{jsLimit:16384}).MemTotal,undefined);
 assert.equal(measuredMemoryFields(a,null).MemAvailable,undefined);
 const sampler=new BrowserMemorySampler({},10000,{deviceMemory:8});
 try{assert.equal(sampler.snapshot().deviceBytes,8*1024**3);}finally{sampler.close();}
});
test('btop first-line total and early-stop collector see the same real ceiling and free',()=>{
 const memory=new WebAssembly.Memory({initial:21,maximum:288,shared:true});
 const fs=new ProcFs({procs:new Map([[1,{pid:1,inbox:{memory},heapMax:288*65536}]])},{kernelCounters:true});
 try{
  const lines=fs.meminfoText().trim().split('\n');
  const total=Number(lines[0].split(':')[1].trim().split(' ')[0]);
  const early=Object.fromEntries(lines.slice(0,lines.findIndex(l=>l.startsWith('SwapFree:'))+1).map(l=>{const [k,v]=l.split(':');return [k,Number(v.trim().split(' ')[0])];}));
  assert.equal(total,18432);assert.equal(early.MemTotal,total);
  assert.equal(early.MemFree,17088);assert.equal(early.MemAvailable,17088);
  assert.equal(total-early.MemAvailable,1344);
  fs.kernel.procs.get(1).heapMax=0;
  assert.equal(fs.procAvailable('/proc/meminfo','MemTotal'),false);
  assert.equal(fs.procAvailable('/proc/meminfo','MemAvailable'),false);
 }finally{fs.close();}
});
