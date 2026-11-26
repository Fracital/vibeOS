import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProcKernel} from '../www/proc-kernel.mjs';
import {NiceScheduler} from '../www/kernel-tty.mjs';
const fixture=()=>new ProcKernel({programs:{test:{}},log:()=>{},workerFactory:()=>({postMessage(){},terminate(){}})});
const spawn=(k,ppid=0)=>k.procs.get(k.spawn({program:'test',path:'/bin/test',argv:['test'],cwd:'/',ppid}));
test('renice is inherited, caller scoped, and cannot increase priority',()=>{
 const k=fixture(),p=spawn(k);
 assert.equal(k.setPriority(p.pid,5,p.pid),0);
 assert.equal(k.getPriority(0,p.pid),25);
 const c=spawn(k,p.pid);assert.equal(c.nice,5);
 assert.equal(k.setPriority(p.pid,0,p.pid),-2);
 assert.equal(k.setPriority(999999,0,p.pid),-71);
 assert.equal(k.setPriority(p.pid,NaN,p.pid),-28);
 assert.equal(k.setPriority(0,50,p.pid,1),0);
 assert.equal(k.getPriority(0,p.pid,1),39);
});
test('weighted cooperative service preserves each PID order',()=>{
 const tasks=[],seen=[],s=new NiceScheduler(f=>tasks.push(f));
 for(let i=0;i<4;i++){s.run(1,10,()=>seen.push('a'+i));s.run(2,0,()=>seen.push('b'+i));}
 while(tasks.length)tasks.shift()();
 assert.deepEqual(seen.filter(x=>x[0]==='a'),['a0','a1','a2','a3']);
 assert.deepEqual(seen.filter(x=>x[0]==='b'),['b0','b1','b2','b3']);
 assert.equal(seen[0],'b0');
});
test('proc stat reports measured counters and waits account children once',()=>{
 const k=fixture(),p=spawn(k),c=spawn(k,p.pid);
 p.cpu=new BigUint64Array(new SharedArrayBuffer(8));p.cpu[0]=120000n;
 c.cpu=new BigUint64Array(new SharedArrayBuffer(8));c.cpu[0]=70000n;
 p.systemMicros=30000;c.systemMicros=20000;
 p.inbox={memory:new WebAssembly.Memory({initial:2,maximum:4,shared:true})};
 p.heapMax=262144;p.livePthreads=new Set([1,2]);p.started=k.procfs.bootTime+1000;
 const stat=()=>{const s=k.procfs.pidEntryText(k.procfs.processes().get(p.pid),'stat',p.pid);return s.slice(s.lastIndexOf(')')+2).trim().split(/\s+/);};
 assert.deepEqual(stat().slice(11,21),['12','3','0','0','20','0','3','0','100','262144']);
 p.inbox=null;
 k.reap(c,0,0);
 p.inbox={memory:new WebAssembly.Memory({initial:2,maximum:4,shared:true})};
 k.kcallNow(p,{op:24,a:c.pid,b:0,c:0,token:0});
 k.kcallNow(p,{op:24,a:c.pid,b:0,c:0,token:0});
 assert.deepEqual(stat().slice(13,15),['7','2']);
 assert.equal(k.setPriority(p.pid,5,p.pid),0);
 assert.deepEqual(stat().slice(15,17),['25','5']);
});
