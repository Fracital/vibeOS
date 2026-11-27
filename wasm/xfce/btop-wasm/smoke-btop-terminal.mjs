// Real dock -> default xfce4-terminal -> Dusk -> btop. No synthetic PTY,
// btop app spawn API, terminal preferences, or direct byte injection.
// The optional measured-counter gate spawns only a separate native workload.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,existsSync,statSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {launchBrowser,openPage,pause} from '../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../tooling/xfwm-firefox-bidi.mjs';
import {completeFrames,counterFrame,processMetrics,completeCounters,parseLoadavg,parsePidStat,matchesHeapPages,matchesMemoryBox} from './counter-frame.mjs';
const root=resolve(process.env.BTOP_SITE||'dist'),out=resolve(process.env.BTOP_TEST_OUTPUT||'.parity/btop-terminal');
const ff=process.env.ENGINE==='firefox',scale=Number(process.env.DPR||1),port=Number(process.env.DEBUG_PORT||9650),http=Number(process.env.HTTP_PORT||4660);
const reference=process.env.BTOP_REFERENCE==='1',flags=process.env.BTOP_TEST_FLAGS||'';
// Release profiles preserve the frozen dock geometry and upstream btop minimum.
// The former strict initial-UI gate is diagnostic-only, explicitly opt-in.
const width=Number(process.env.BTOP_VIEWPORT_WIDTH||800),height=Number(process.env.BTOP_VIEWPORT_HEIGHT||600);
assert.ok(Number.isInteger(width)&&width>=800&&Number.isInteger(height)&&height>=600);
const strictInitialUI=process.env.BTOP_STRICT_INITIAL_UI==='1';
const undersize=!strictInitialUI;
const smallProfile=width===800&&height===600;
const roomyProfile=width===1280&&height===800;
const counterGate=!reference&&roomyProfile&&!strictInitialUI&&new URLSearchParams(flags).get('kernel-counters')!=='0';
const expectedGrid=process.env.BTOP_EXPECT_GRID||(strictInitialUI?'80x24':roomyProfile?'79x24':smallProfile?'77x24':null);
assert.ok(reference||expectedGrid,'use an accepted viewport or specify BTOP_EXPECT_GRID for a diagnostic');
const requireMaximizedUI=roomyProfile||strictInitialUI||counterGate;
assert.ok(!counterGate||(!reference&&roomyProfile&&!strictInitialUI),
 'measured-counter gate uses the accepted 1280x800 roomy dock profile');
assert.ok(port>=9650&&port<=9666&&http>=4660&&http<=4662,'reserved test range');
assert.ok(process.env.DISPLAY&&!/^:10(?:\.|$)/.test(process.env.DISPLAY),'private Xvfb required');
if(ff)assert.equal(process.env.VIBEOS_FIREFOX_HEADED,'1');
mkdirSync(out,{recursive:true});
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.ttf':'font/ttf'};
const server=createServer((req,res)=>{
 let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
 if(file!==root&&!file.startsWith(root+'/'))return res.writeHead(403).end();
 if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
 if(!existsSync(file))return res.writeHead(404).end();
 res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'});
 createReadStream(file).pipe(res);
});
server.listen(http,'127.0.0.1');await once(server,'listening');
let browser,fx,tab;
const report={engine:ff?'firefox':'chromium',scale,width,height,flags,reference,undersize,strictInitialUI,expectedGrid,requireMaximizedUI,counterGate,steps:{},failures:[]};
const fail=(name,detail)=>{report.failures.push({name,detail});console.error('FAIL',name,detail);};
const save=()=>writeFileSync(out+'/report.json',JSON.stringify(report,null,2));
const wait=async(fn,label,ms=15000)=>{let last;for(const end=Date.now()+ms;Date.now()<end;){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await pause(100);}throw Error(label+': '+JSON.stringify(last));};
const check=async(name,fn,ms=10000)=>{try{const v=await wait(fn,name,ms);console.log('PASS',name,JSON.stringify(v).slice(0,250));return v;}catch(e){fail(name,String(e));return null;}};
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const session=body=>tab.eval(`(async()=>{const s=${frame}?.vibeosSession;if(!s)return null;${body}})()`);
const snapshot=()=>session(`const k=s.kernel;return {processes:await s.processes(),ptys:[...k.ptys.values()].map(p=>({index:p.index,fg:p.fg,winsize:p.winsize,termios:p.termios,raw:p.raw?.length,canon:p.canon?.length,lines:p.lines?.length,transcript:k.transcriptText(p.transcript)})),events:k.events.filter(e=>['signal','winsize','exit','tcsetpgrp','ctty','hangup'].includes(e.kind)).slice(-150),logs:s.lines?.slice(-30)};`);
const rect=()=>tab.eval(`(()=>{const w=document.querySelector('.vo-window[data-app-id="native-terminal"]');if(!w)return null;const r=w.getBoundingClientRect(),c=w.querySelector('canvas')?.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,c:c&&{x:c.x,y:c.y,w:c.width,h:c.height},buttons:[...w.querySelectorAll('button')].map(b=>({title:b.title,label:b.getAttribute('aria-label'),className:b.className})),registered:!!w.querySelector('[data-native-port="terminal"]')};})()`);
const shot=async name=>{const bytes=ff?Buffer.from((await fx.send('browsingContext.captureScreenshot',{context:fx.context})).data,'base64'):await tab.screenshot();writeFileSync(out+'/'+name+'.png',bytes);};
const record=async name=>{const snap=await snapshot();report.steps[name]={...snap,rect:await rect()};await shot(name);save();console.log('STATE',name,JSON.stringify({ptys:snap?.ptys?.map(({transcript,...p})=>({...p,tail:transcript?.output?.slice(-400),input:transcript?.input?.slice(-80)})),processes:snap?.processes?.filter(p=>/btop|dsh|terminal/.test(p.name))}));return snap;};
const key=async(name,ctrl=false)=>{if(ff){await fx.key(name,ctrl?2:0);}else{const n=name==='Enter'?13:name===' '?32:name.toUpperCase().charCodeAt(0),code=name==='Enter'?'Enter':name===' '?'Space':'Key'+name.toUpperCase();await tab.send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:ctrl?2:0,...(!ctrl&&name.length===1?{text:name,unmodifiedText:name}:{})});await tab.send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:n,modifiers:ctrl?2:0});}await pause(45);};
const type=async line=>{for(const c of line)await key(c);await key('Enter');};
const proc=s=>s?.processes?.find(p=>p.name==='btop');
let outerIndex;
const outer=s=>s?.ptys?.find(p=>p.index===outerIndex);
const delta=(s,offset)=>outer(s)?.transcript?.output?.slice(offset)||'';
const prompt=async offset=>{const s=await snapshot();return !proc(s)&&delta(s,offset).endsWith('$ ')&&s;};
const ui=(s,offset)=>delta(s,offset).includes('Pid:')&&delta(s,offset).includes('\x1b[?1049h');
const plain=s=>s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'');
const inner=s=>{const p=proc(s);return p&&s.ptys.find(t=>t.index!==outerIndex&&t.fg===p.pgid);};
const sameGrid=(a,b)=>a&&b&&a.rows===b.rows&&a.cols===b.cols;
const cleanPrompt=async offset=>{const s=await prompt(offset);return s&&delta(s,offset).includes('\x1b[?1049l')&&s.ptys.length===1&&s;};
const cleanExit=(s,pid)=>pid&&s?.events?.some(e=>e.kind==='exit'&&e.pid===pid&&e.code===0&&e.signal===0)&&!s.events.some(e=>e.kind==='signal'&&e.pid===pid&&[9,15].includes(e.signal));
const rawOk=p=>p&&!(p.termios.lflag&0o13); // outer byte channel: no ISIG/ICANON/ECHO
const foregroundOk=p=>p&&!(p.termios.lflag&0o12)&&(p.termios.lflag&1); // inner ISIG remains

// Real provider files, scoped to the running btop caller. A missing file
// fails the opt-in gate rather than treating a compatibility zero as data.
const readProcText=(path,pid)=>session(`return new TextDecoder().decode(await s.readProc('read',${JSON.stringify(path)},${pid}));`);
const loadSample=async pid=>parseLoadavg(await readProcText('/proc/loadavg',pid));
const pidSample=async(pid,caller)=>parsePidStat(await readProcText('/proc/'+pid+'/stat',caller));
const ticks=v=>v.utime+v.stime;
const sameLoads=(a,b)=>a.every((v,i)=>Math.abs(v-b[i])<0.005);
async function runCounterGate(btopPid){
 assert.ok(Number.isInteger(btopPid)&&btopPid>0,'running btop PID');
 const evidence=report.counters={provider:null,baseline:[],busy:[],idle:[],workload:null};
 const provider=await session(`const pid=${btopPid},dec=new TextDecoder(),files={},availability={},missing={};
 const read=async path=>{try{files[path]=dec.decode(await s.readProc('read',path,pid));}catch(e){missing[path]=String(e);}};
 for(const path of ['/proc/stat','/proc/meminfo','/proc/loadavg','/proc/net/dev','/proc/'+pid+'/stat'])await read(path);
 let ifaces=[];
 try{ifaces=await s.readProc('list','/sys/class/net',pid);}catch(e){missing['/sys/class/net']=String(e);}
 for(const iface of ifaces)for(const field of ['rx_bytes','tx_bytes','rx_packets','tx_packets']){
  const path='/sys/class/net/'+iface+'/statistics/'+field;
  await read(path);availability[path+':<exists>']=await s.procAvailable(path,null,pid);
 }
 for(const iface of ifaces)await read('/sys/class/net/'+iface+'/operstate');
 for(const [path,fields] of [['/proc/stat',['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice','cpu0','kernel_counters']],['/proc/meminfo',['MemTotal','MemFree','MemAvailable','Cached']],['/proc/loadavg',['load1','load5','load15','running','total','lastPid']],['/proc/'+pid+'/stat',['utime','stime','rss','physical_rss','wasm_heap_pages','wasm_heap_limit_bytes']]])for(const field of fields)availability[path+':'+field]=await s.procAvailable(path,field,pid);
 return {files,availability,ifaces,missing};`);
 evidence.provider=provider;save();
 assert.deepEqual(Object.keys(provider.missing),[],'missing measured provider paths: '+JSON.stringify(provider.missing));
 const aggregate=provider.files['/proc/stat'].split('\n')[0].trim().split(/\s+/);
 assert.equal(aggregate.shift(),'cpu');
 assert.equal(aggregate.length,10,'ten Linux aggregate slots');
 assert.ok(aggregate.every(v=>/^[0-9]+$/.test(v)),'aggregate CPU ticks');
 for(const field of ['user','system','idle'])
  assert.equal(provider.availability['/proc/stat:'+field],true,'measured aggregate '+field);
 for(const [field,slot] of [['iowait',4],['irq',5],['softirq',6],['steal',7],['guest',8],['guest_nice',9]]){
  assert.equal(provider.availability['/proc/stat:'+field],false,'unmeasured '+field);
  assert.equal(Number(aggregate[slot]),0,'Linux compatibility slot '+field);
 }
 if(!provider.availability['/proc/stat:nice'])assert.equal(Number(aggregate[1]),0,'unmeasured nice');
 assert.equal(provider.availability['/proc/stat:cpu0'],false,'no physical affinity');
 for(const field of ['load1','load5','load15','running','total','lastPid'])
  assert.equal(provider.availability['/proc/loadavg:'+field],true,'measured loadavg '+field);
 for(const field of ['utime','stime','wasm_heap_pages','wasm_heap_limit_bytes'])
  assert.equal(provider.availability['/proc/'+btopPid+'/stat:'+field],true,'measured btop '+field);
 assert.equal(provider.availability['/proc/'+btopPid+'/stat:physical_rss'],false,'not physical RSS');
 for(const field of ['MemTotal','MemAvailable','MemFree'])
  assert.equal(provider.availability['/proc/meminfo:'+field],true,'measured memory '+field);
 const cachedMeasured=provider.availability['/proc/meminfo:Cached']===true;
 for(const field of ['MemTotal','MemFree','MemAvailable','Cached'])
  assert.ok(new RegExp('^'+field+':\\s+[0-9]+\\s+kB$','m').test(provider.files['/proc/meminfo']),'measured meminfo '+field);
 assert.ok(provider.ifaces.includes('wisp0'),'measured virtual relay interface wisp0');
 const netDev=provider.files['/proc/net/dev'].split('\n');
 for(const iface of provider.ifaces){
  const row=netDev.find(line=>line.trim().startsWith(iface+':'));
  const fields=row?.slice(row.indexOf(':')+1).trim().split(/\s+/);
  assert.ok(fields?.length===16&&fields.every(v=>/^[0-9]+$/.test(v)),'numeric net/dev row for '+iface);
 }
 for(const iface of provider.ifaces)for(const field of ['rx_bytes','tx_bytes','rx_packets','tx_packets']){
  const path='/sys/class/net/'+iface+'/statistics/'+field;
  assert.ok(/^[0-9]+\s*$/.test(provider.files[path])&&provider.availability[path+':<exists>']===true,'actual '+iface+' '+field);
 }
 for(const iface of provider.ifaces)assert.ok(/^(up|down)\s*$/.test(provider.files['/sys/class/net/'+iface+'/operstate']),'actual relay connection state '+iface);
 parseLoadavg(provider.files['/proc/loadavg']);
 parsePidStat(provider.files['/proc/'+btopPid+'/stat']);
 // Each observation starts after the previous transcript, waits for a
 // complete synchronized render, and brackets it with real procfs loads.
 // Thus old numeric text or the historical libc 0.1 cannot pass.
 const observe=async(label,target,deadline)=>{
  const before=await loadSample(btopPid);
  const beforeMem=await pidSample(btopPid,btopPid);
  const beforeBox=await readProcText('/proc/meminfo',btopPid);
  const beforeTarget=target?await pidSample(target,btopPid):null;
  const offset=outer(await snapshot()).transcript.output.length;
  const result=await wait(async()=>{
   const state=await snapshot();
   for(const frame of completeFrames(delta(state,offset))){
    const value=counterFrame(frame,btopPid,'btop');
    if(!value.guestCpu||!completeCounters(value,cachedMeasured))continue;
    const process=target?processMetrics(frame,target,evidence.workload.comm):null;
    if(target&&(!process||process.cpu===null||process.memory==='N/A'))continue;
    return {value,process};
   }
   return null;
  },label,Math.max(1,deadline-Date.now()));
  const after=await loadSample(btopPid);
  const afterMem=await pidSample(btopPid,btopPid);
  const afterBox=await readProcText('/proc/meminfo',btopPid);
  assert.ok(matchesMemoryBox(result.value.mem,beforeBox)||matchesMemoryBox(result.value.mem,afterBox),
   label+' displayed memory box disagrees with measured ceiling: '+JSON.stringify({display:result.value.mem,beforeBox,afterBox}));
  assert.ok(matchesHeapPages(result.value.process.memory,beforeMem.rss)||matchesHeapPages(result.value.process.memory,afterMem.rss),
   label+' MemB does not match guest 64KiB pages: '+JSON.stringify({display:result.value.process.memory,beforeMem,afterMem}));
  assert.ok(sameLoads(result.value.load,before.loads)||sameLoads(result.value.load,after.loads),
   label+' displayed loadavg does not match live guest: '+JSON.stringify({display:result.value.load,before,after}));
  const targetStat=target?await pidSample(target,btopPid):null;
  if(target)assert.ok(matchesHeapPages(result.process.memory,beforeTarget.rss)||matchesHeapPages(result.process.memory,targetStat.rss),label+' workload MemB disagrees with measured WASM pages');
  const sample={...result,before,after,beforeMem,afterMem,beforeBox,afterBox,targetStat,at:new Date().toISOString()};
  console.log('PASS',label,JSON.stringify(sample).slice(0,1000));
  return sample;
 };
 for(let i=0;i<2;i++){
  evidence.baseline.push(await observe('counter refresh '+(i+1),null,Date.now()+12000));save();
 }
 await record('counters-baseline');
 const baseline=Math.max(...evidence.baseline.map(v=>v.value.load[0]));
 // One actual WASM BusyBox process. The shell executes bounded busy
 // chunks and kill -0 on its own PID between chunks so a kernel
 // STOP can reach an actual syscall boundary (not synthetic CPU ticks).
 const workload=['/bin/busybox','sh','-c','while :; do i=0; while [ "$i" -lt 5000 ]; do i=$((i+1)); done; kill -0 "$$" || exit 1; done'];
 const spawned=await session(`return s.spawn(${JSON.stringify(workload)},{nativeOnly:true});`);
 const pid=spawned?.pid;
 assert.ok(Number.isInteger(pid)&&pid>0&&pid!==btopPid,'native busy-loop process PID');
 evidence.workload={pid,argv:workload};
 try {
  const deadline=Date.now()+15000;
  const started=await wait(async()=>{
   const state=await snapshot();
   const p=state?.processes?.find(p=>p.pid===pid&&p.runtime==='wasm');
   return p&&await pidSample(pid,btopPid);
  },'busy-loop native process',Math.max(1,deadline-Date.now()));
  evidence.workload.initial=started;
  evidence.workload.comm=(await readProcText('/proc/'+pid+'/comm',btopPid)).trim();
  assert.ok(evidence.workload.comm,'workload comm');
  let peak=null;
  while(Date.now()<deadline){
   const v=await observe('busy-loop refresh',pid,deadline);evidence.busy.push(v);save();
   if(v.process.cpu>0&&v.value.load[0]>baseline&&ticks(v.targetStat)>ticks(started)){peak=v;break;}
  }
  assert.ok(peak,'within 15s busy loop must raise live loadavg, its Cpu% and raw PID ticks');
  await record('counters-busy');
  // Park the same process at a real kernel boundary. Its displayed
  // Cpu% must return to zero and the 1-minute load must decay.
  assert.equal(await session(`return s.killAcknowledged(${pid},19);`),0,'STOP workload');
  const stopDeadline=Date.now()+20000;
  const stopped=await wait(async()=>{
   const v=await pidSample(pid,btopPid);
   return v.state==='T'&&v;
  },'workload parked at kernel boundary',Math.max(1,stopDeadline-Date.now()));
  evidence.workload.stopped=stopped;
  let idle=null;
  while(Date.now()<stopDeadline){
   const v=await observe('idle refresh',pid,stopDeadline);evidence.idle.push(v);save();
   if(v.process.cpu===0&&v.value.load[0]<peak.value.load[0]&&ticks(v.targetStat)===ticks(stopped)){idle=v;break;}
  }
  assert.ok(idle,'idle stopped workload must have zero Cpu%, stable raw ticks and falling load');
  await record('counters-idle');
 }finally{
  // Only terminate the dedicated test process, never btop or other
  // guest processes. Keep cleanup observable even when an assertion fails.
  assert.equal(await session(`return s.killAcknowledged(${pid},9);`),0,'cleanup busy-loop PID');
  await wait(async()=>!(await snapshot()).processes.some(p=>p.pid===pid),'workload removed',10000);
  evidence.workload.removed=true;save();
 }
}

try{
 if(ff){
  fx=await startFirefox({port,width,height,onError:e=>console.log('FF ERROR',e)});
  await fx.send('browsingContext.setViewport',{context:fx.context,viewport:{width,height},devicePixelRatio:scale});
  tab={eval:fx.evaluate,click:async(x,y)=>{await fx.move(x,y);await fx.press();await fx.release();},goto:url=>fx.send('browsingContext.navigate',{context:fx.context,url,wait:'complete'})};
 }else{
  browser=await launchBrowser(port,'btop-dock');tab=await openPage(browser.endpoint,{width,height});
  await tab.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});
 }
 await tab.goto('http://127.0.0.1:'+http+'/'+flags);
 await wait(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")'),'desktop',120000);
 const welcome=await tab.eval('(()=>{const r=document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()');if(welcome)await tab.click(welcome.x,welcome.y);
 await wait(()=>session('return !!s.kernel;'),'session');
 await pause(500);
 const dock=await tab.eval(`[...document.querySelectorAll('.vo-docklike-item,.vo-tasklist-button,canvas[data-gtk-shell="panel"],[data-app-id="native-terminal"]')].map(e=>{const r=e.getBoundingClientRect();return {tag:e.tagName,id:e.dataset.appId,title:e.title,cls:e.className,x:r.x,y:r.y,w:r.width,h:r.height}})`);
 report.dock=dock;console.log('DOCK',JSON.stringify(dock));await shot('desktop');
 const item=dock.find(d=>d.id==='native-terminal'||d.id==='terminal');
 if(item&&item.w&&item.h)await tab.click(item.x+item.w/2,item.y+item.h/2);
 else {
  // Native panel is a Broadway canvas. Use the frozen dock icon offset
  // only when the DOM does not expose a named dock button.
  const panel=dock.find(d=>d.tag==='CANVAS'&&d.y+d.h===height&&d.h>=40);
  assert.ok(panel,'native bottom panel');
  // Frozen default panel 306x49: show-desktop first, Terminal Emulator second.
  // Capture the desktop so a changed layout cannot silently launch another app.
  await tab.click(Number(process.env.BTOP_DOCK_X||panel.x+81),Number(process.env.BTOP_DOCK_Y||panel.y+25));
 }
 let r=await wait(rect,'dock-launched terminal',30000);
 if(ff){await fx.focusContent();await fx.send('browsingContext.setViewport',{context:fx.context,viewport:{width,height},devicePixelRatio:scale});}
 r=await rect();await tab.click(r.x+r.w/2,r.y+12);await pause(200);
 r=await rect();await tab.click(r.c.x+r.c.w/2,r.c.y+r.c.h/2);await pause(300);
 assert.ok(await tab.eval('document.hasFocus()'),'trusted browser content focus');
 const initial=await wait(async()=>{const s=await snapshot();return s?.ptys?.find(p=>p.transcript.output.endsWith('$ '));},'prompt');outerIndex=initial.index;
 const first=await record('initial');
 if(!rawOk(outer(first)))fail('outer byte channel raw',JSON.stringify(outer(first)?.termios));
 await type('stty size');
 assert.ok(await check('stty returns',()=>prompt(initial.transcript.output.length)),'shell input must work before btop gate');
 const sizes=await record('stty'),grid=outer(sizes)?.winsize;console.log('DEFAULT GRID',grid);
 const stty=delta(sizes,initial.transcript.output.length).match(/(?:^|\r?\n)(\d+) (\d+)\r?\n/);
 assert.ok(stty&&Number(stty[1])===grid.rows&&Number(stty[2])===grid.cols,'stty matches actual outer winsize');
 if(!reference){
  if(grid.cols+'x'+grid.rows!==expectedGrid)fail('default '+expectedGrid,JSON.stringify(grid));
  let offset=outer(sizes).transcript.output.length;
  const startBtop=async()=>{
   await type('btop');
   await check('btop process starts',async()=>proc(await snapshot()),20000);
   return check('btop draws UI or undersize warning',async()=>{const s=await snapshot();return proc(s)&&inner(s)&&(ui(s,offset)||delta(s,offset).includes('Terminal size too small:'))&&s;},15000);
  };
  const firstRun=await startBtop();
  if(undersize){
   if(!firstRun||!(grid.cols<80||grid.rows<24)||!plain(delta(firstRun,offset)).includes('Width = '+grid.cols+' Height = '+grid.rows)||!plain(delta(firstRun,offset)).includes('Width = 80 Height = 24'))fail('btop exact undersize warning','warning must report the real grid and upstream minimum');
   else console.log('PASS btop exact undersize warning');
  }else if(!firstRun||!ui(firstRun,offset))fail('btop default UI','no process table at default grid');
  const started=await record('btop-default');
  if(!foregroundOk(inner(started)))fail('btop noncanonical noecho ISIG',JSON.stringify(inner(started)?.termios));
  if(!sameGrid(inner(started)?.winsize,outer(started)?.winsize))fail('initial foreground winsize','inner and outer mismatch');
  await key('q');
  let exited=await check('q returns foreground and restores screen',()=>cleanPrompt(offset),8000);
  const afterQ=await record('after-q');
  if(exited&&!cleanExit(afterQ,proc(started)?.pid))fail('q exits normally','missing status 0 or forced termination');
  // Preserve the same stuck job for the resize/SIGINT diagnostics if q fails.
  if(exited){
   await type('echo qok');
   await check('shell input works after q',async()=>{const s=await snapshot();return delta(s,offset).includes('\r\nqok\r\n')&&delta(s,offset).endsWith('$ ');});
   offset=outer(await snapshot()).transcript.output.length;
   await startBtop();
  }else if(!proc(afterQ)){
   // A forced exit without terminal restoration is still a failed q gate.
   offset=outer(afterQ).transcript.output.length;
   await startBtop();
  }
  const beforeMax=await snapshot(),beforeSize=outer(beforeMax)?.winsize,beforeOutput=outer(beforeMax)?.transcript.output.length,maxPid=proc(beforeMax)?.pid,maxTime=beforeMax.events.at(-1)?.t??0;
  r=await rect();console.log('MAX buttons',JSON.stringify(r.buttons));
  const max=await tab.eval(`(()=>{const w=document.querySelector('.vo-window[data-app-id="native-terminal"]');const b=[...w.querySelectorAll('button')].find(b=>/maximize/i.test(b.title+' '+b.getAttribute('aria-label')+' '+b.className));if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  assert.ok(max,'window maximize button');await tab.click(max.x,max.y);
  await check('outer resize',async()=>{const s=await snapshot();return !sameGrid(outer(s)?.winsize,beforeSize)&&outer(s)?.winsize;});
  const resized=await check('foreground winsize tracks real window',async()=>{const s=await snapshot();return proc(s)&&sameGrid(inner(s)?.winsize,outer(s)?.winsize)&&!sameGrid(inner(s)?.winsize,beforeSize)&&s;},8000);
  if(resized){
   const g=outer(resized).winsize;
   if(requireMaximizedUI&&(g.cols<80||g.rows<24))fail('maximize must reach full btop UI',JSON.stringify(g));
   await check('fresh btop redraw after maximize',async()=>{const s=await snapshot();const d=delta(s,beforeOutput);return g.cols>=80&&g.rows>=24?d.includes('Pid:')&&new RegExp('\\x1b\\[\\d+;'+g.cols+'f').test(d):d.includes('Terminal size too small:')&&plain(d).includes('Width = '+g.cols+' Height = '+g.rows);},8000);
  }
  const maxState=await record('maximized');
  if(counterGate)await runCounterGate(proc(maxState)?.pid);
  if(maxPid&&!maxState.events.some(e=>e.kind==='signal'&&e.pid===maxPid&&e.signal===28&&e.t>=maxTime))fail('SIGWINCH reaches btop','no child SIGWINCH event after maximize');
  const interruptPid=proc(maxState)?.pid,interruptTime=maxState.events.at(-1)?.t??0;
  await key('c',true);
  const interrupted=await check('Ctrl+C interrupts and restores screen',()=>cleanPrompt(offset),8000);
  const afterC=await record('after-ctrl-c');
  if(interruptPid&&!afterC.events.some(e=>e.kind==='signal'&&e.pid===interruptPid&&e.signal===2&&e.t>=interruptTime))fail('SIGINT reaches btop','no child SIGINT event after Ctrl+C');
  if(interrupted&&!cleanExit(afterC,interruptPid))fail('Ctrl+C exits normally','missing status 0 or forced termination');
  if(!interrupted&&delta(afterC,offset).endsWith('$ '))console.log('DIAGNOSTIC prompt emitted without alternate-screen restoration');
  if(interrupted){
   await type('echo cintok');
   await check('shell input works after Ctrl+C',async()=>{const s=await snapshot();return delta(s,offset).includes('\r\ncintok\r\n')&&delta(s,offset).endsWith('$ ');});
   await record('restored-shell');
  }
 }
}catch(e){fail('harness',String(e));try{await record('failure');}catch{}}
finally{save();if(ff)await fx?.stop();else{await tab?.close();await browser?.close();}server.closeAllConnections();server.close();if(report.failures.length)process.exitCode=1;}
