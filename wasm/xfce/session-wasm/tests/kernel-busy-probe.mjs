import fs from 'node:fs';
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from '../../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../../tooling/xfwm-firefox-bidi.mjs';
const engine=process.env.ENGINE||'chromium',scale=Number(process.env.SCALE||1),out=(process.env.COUNTER_PROBE_OUT||'.parity/browser-counters')+'/'+engine+'-'+scale;
let b,ff,t;
try {
 if(engine==='firefox'){
  ff=await startFirefox({port:Number(process.env.COUNTER_PROBE_CDP||9630),width:1280,height:800});
  t={eval:ff.evaluate,goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'})};
  await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
 }else{
  b=await launchBrowser(Number(process.env.COUNTER_PROBE_CDP||9630),'counter-abi');t=await openPage(b.endpoint,{width:1280,height:800});
  await t.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});
 }
 await t.goto(process.env.COUNTER_PROBE_URL||'http://127.0.0.1:4650/');
 const deadline=Date.now()+90000;let ready;
 do{ready=await t.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")');if(ready)break;await pause(200)}while(Date.now()<deadline);
 assert(ready,'native shell did not take over');
 const result=await t.eval(`(async()=>{
 const s=document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession;
 await s.ready;
 const k=s.kernel, sleep=ms=>new Promise(r=>setTimeout(r,ms));
 k.programs['counter-probe']={script:new URL('/abi-probe/probe.js',location.href).href,factory:'createCounterProbe',display:false};
 const output=[];
 const pid=k.spawn({program:'counter-probe',path:'/bin/counter-probe',argv:['counter-probe'],cwd:'/tmp',envp:['PATH=/usr/bin:/bin','HOME=/home/user'],onOutput:(fd,line)=>output.push({fd,line})});
 if(pid<=0)throw Error('spawn '+pid);
 const end=performance.now()+25000;let ptr,slots,stride,legacy;
 while(performance.now()<end){
  const match=output.map(x=>x.line).join('\\n').match(/COUNTER_ABI ptr=(\\d+) slots=(\\d+) stride=(\\d+) legacy=(\\d+)/);
  if(match){[,ptr,slots,stride,legacy]=match.map(Number);break}await sleep(50);
 }
 if(!ptr||!legacy)throw Error('missing ABI pointer '+JSON.stringify(output));
 const records=[];
 const read=()=>{
  const p=k.procs.get(pid);if(!p?.inbox||p.exited)return null;
  const mem=p.inbox.memory.buffer,view=new BigUint64Array(mem),now=Math.floor((performance.timeOrigin+performance.now())*1000);
  const a=ptr/8;const phase=Number(Atomics.load(view,a));const rows=[];
  for(let i=0;i<slots;i++){
   const base=a+1+i*stride/8;
   for(let attempt=0;attempt<20;attempt++){
    const seq=Atomics.load(view,base);if(seq&1n)continue;
    const total=Number(Atomics.load(view,base+1)),start=Number(Atomics.load(view,base+2));
    if(seq!==Atomics.load(view,base))continue;
    rows.push({slot:i,total,start,busy:total+(start?Math.max(0,now-start):0)});break;
   }
  }
  const stat=new TextDecoder().decode(k.readProc('read','/proc/'+pid+'/stat',pid));const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
  return {now,phase,legacy:Number(Atomics.load(view,legacy/8)),utime:Number(fields[11]),stime:Number(fields[12]),rss:Number(fields[21]),rows,busy:rows.reduce((n,r)=>n+r.busy,0),runnable:rows.filter(r=>r.start).length};
 };
 while(performance.now()<end+20000){const row=read();if(!row)break;records.push(row);await sleep(200);}
 const status=await k.waitForExit(pid);
 return {pid,status,output,records,dpr:devicePixelRatio,cores:navigator.hardwareConcurrency,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,isolated:crossOriginIsolated};
 })()`);
 fs.writeFileSync(out+'.json',JSON.stringify(result,null,2)+'\n');
 assert.equal(result.status,0);assert.equal(result.dpr,scale);
 assert(result.output.some(x=>x.line.includes('COUNTER_ABI PASS')));
 const busy=result.records.filter(x=>x.phase===2),idle=result.records.filter(x=>x.phase===3);
 assert(busy.length>=15&&idle.length>=15,'phase samples missing');
 const b0=busy[0],b1=busy.at(-1),i0=idle[2],i1=idle.at(-1);
 const busyUs=b1.busy-b0.busy,idleUs=i1.busy-i0.busy,legacyUs=b1.legacy-b0.legacy;
 assert(busyUs>4e6,'in-flight busy interval not visible');
 assert(legacyUs<busyUs/4,'legacy counter unexpectedly records in-flight busy');
 assert(idleUs<500000,'idle charged as running');
 assert(busy.every(x=>x.runnable>=1),'runnable loop missed');
 assert(idle.slice(2).every(x=>x.runnable===0),'idle phase counted runnable');
 console.log(JSON.stringify({engine,scale,pid:result.pid,status:result.status,busySamples:busy.length,idleSamples:idle.length,busyUs,idleUs,legacyUs,utimeDelta:b1.utime-b0.utime,rssWasmPages:b1.rss,cores:result.cores,isolated:result.isolated},null,2));
}finally{if(ff)await ff.stop();else{await t?.close();await b?.close()}}
