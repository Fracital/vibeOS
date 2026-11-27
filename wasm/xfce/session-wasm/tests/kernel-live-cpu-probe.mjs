import fs from 'node:fs';
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from '../../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../../tooling/xfwm-firefox-bidi.mjs';
const engine=process.env.ENGINE||'chromium',scale=Number(process.env.SCALE||1),out='.parity/browser-counters/lifecycle/'+engine+'-'+scale;
let b,ff,t;
try{
 if(engine==='firefox'){
  ff=await startFirefox({port:9630,width:1280,height:800});t={eval:ff.evaluate,goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'})};
  await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
 }else{
  b=await launchBrowser(9630,'counter-lifecycle');t=await openPage(b.endpoint,{width:1280,height:800});
  await t.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});
 }
 await t.goto('http://127.0.0.1:4650/?kernel-counters=1');
 let ready;const end=Date.now()+90000;
 do{ready=await t.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")');if(ready)break;await pause(200)}while(Date.now()<end);
 assert(ready);
 const report=await t.eval(`(async()=>{
 const f=document.querySelector('iframe.vo-native-session-frame'),w=f.contentWindow,s=w.vibeosSession;
 await s.ready;
 const base=new URL('.',w.location.href),{ProcKernel}=await import(new URL('proc-kernel.mjs',base).href);
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const logs=[],output=[],rows=[];
 const k=new ProcKernel({programs:Object.fromEntries(['direct','proxy'].map(mode=>[mode,{script:new URL('/abi-probe/'+mode+'.js',base).href,factory:'createLiveProbe',display:false}])),log:x=>logs.push(x),workerUrl:new URL('proc-worker.js',base).href,pthreadUrl:new URL('pthread-port.js',base).href,system:{kernelCounters:true,bootTime:Date.now()}});
 const sessionScope={flag:s.kernel.kernelCounters,available:await s.procAvailable('/proc/stat','user'),system:await s.procAvailable('/proc/stat','system'),query:w.location.search};
 const read=path=>new TextDecoder().decode(k.readProc('read',path));
 for(const mode of ['direct','proxy']){
  const pid=k.spawn({path:mode,argv:[mode],cwd:'/tmp',envp:['PATH=/usr/bin:/bin'],onOutput:(fd,line)=>output.push({mode,fd,line})});
  const deadline=performance.now()+60000;let phasePtr,proc;
  while(performance.now()<deadline){
   const match=output.filter(x=>x.mode===mode).map(x=>x.line).join('\\n').match(/LIVE_PROBE phase=(\\d+)/);
   proc=k.procs.get(pid);
   if(match&&proc?.cpuLive){phasePtr=Number(match[1]);break;}
   if(proc?.exited)break;
   await sleep(100);
  }
  if(!phasePtr)throw Error(mode+' missing ABI '+JSON.stringify({output,logs:logs.slice(-15),live:!!proc?.cpuLive}));
  const samples=[];
  while(performance.now()<deadline&&!proc.exited){
   const r=k.procfs.guestCpu.sample(proc);
   const phase=Atomics.load(new Uint32Array(proc.inbox.memory.buffer),phasePtr/4);
   const stat=read('/proc/'+pid+'/stat'),fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
   samples.push({phase,r,at:performance.now(),utime:Number(fields[11]),stime:Number(fields[12]),rss:Number(fields[21]),state:fields[0],available:k.procAvailable('/proc/'+pid+'/stat','utime'),aggregate:k.procfs.guestCpu.snapshot(),cpu:read('/proc/stat')});
   await sleep(200);
  }
  if(!proc.exited){k.kill(pid,9);throw Error(mode+' timeout phase '+samples.at(-1)?.phase+' '+JSON.stringify(logs.slice(-15)));}
  const status=await k.waitForExit(pid);
  rows.push({mode,pid,status,samples,final:proc.finalUserMicros,aggregate:k.procfs.guestCpu.snapshot()});
 }
 return {rows,logs,output,sessionScope,dpr:devicePixelRatio};
 })()`);
 fs.writeFileSync(out+'.json',JSON.stringify(report,null,2)+'\n');
 assert.equal(report.dpr,scale);assert.equal(report.sessionScope.flag,true);assert.equal(report.sessionScope.available,false,'old factories must fail closed');assert.equal(report.sessionScope.system,true);
 for(const row of report.rows){
  assert.equal(row.status,0,row.mode+': '+JSON.stringify(report.output));assert(report.output.some(x=>x.mode===row.mode&&x.line.includes('LIVE_PROBE PASS')));
  const busy=row.samples.filter(x=>x.phase===2&&x.r),idle=row.samples.filter(x=>x.phase===3&&x.r),after=row.samples.filter(x=>x.phase===6&&x.r);
  assert(busy.length>=15&&idle.length>=15&&after.length>=4,row.mode+' samples missing');
  const b0=busy[0],b1=busy.at(-1),i0=idle[2],i1=idle.at(-1);
  const delta=b1.r.busy-b0.r.busy,quiet=i1.r.busy-i0.r.busy;
  assert(delta>4e6,row.mode+' main not measured: '+delta);assert(b1.utime-b0.utime>=400,row.mode+' /proc utime did not advance');
  assert(quiet<500000,row.mode+' idle charged: '+quiet);
  assert(busy.every(x=>x.r.runnable>=1&&x.available&&x.state==='R'&&x.aggregate.available),row.mode+' active coverage');
  assert(idle.slice(2).every(x=>x.r.runnable===0&&x.state==='S'),row.mode+' idle state');
  assert(after.slice(1).every(x=>x.r.runnable===0&&x.r.claimed<=2&&x.available),row.mode+' cancelled/reused slot ghost');
  assert(row.final>=b1.r.busy,row.mode+' exit total lost');
  console.log(JSON.stringify({engine,scale,mode:row.mode,busyUs:delta,idleUs:quiet,utimeDelta:b1.utime-b0.utime,busySamples:busy.length,idleSamples:idle.length,afterSamples:after.length,afterClaims:after.at(-1).r.claimed,final:row.final,aggregate:row.aggregate}));
 }
}finally{if(ff)await ff.stop();else{await t?.close();await b?.close()}}
