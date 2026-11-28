// Natural client/frame RGBA comparison, with a same-build WASM control.
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [stage,out,engine='chromium',scaleArg='1']=process.argv.slice(2),scale=Number(scaleArg),cell=(engine==='chromium'?'C':'F')+scale;
assert(!/^:10(?:\.|$)/.test(process.env.DISPLAY??''));
const load=f=>import(pathToFileURL(resolve(stage,f)).href);
const {launchBrowser,openPage,pause,decodePng}=await load('tooling/cdp-browser.mjs');
const {startFirefox}=await load('tooling/xfwm-firefox-bidi.mjs');
const {cropPng,encodePng}=await load('src/vgtk/tests/pixel/diff.mjs');
// Coordinator assigned HTTP 4690-4692, CDP 9710-9726. No arbitrary ports.
const debug=Number(process.env.TEXT_CDP_PORT??9710);
assert(debug>=9710&&debug<=9726);
const urls=[process.env.TEXT_REFERENCE_URL??'http://127.0.0.1:4690/',process.env.TEXT_CANDIDATE_URL??'http://127.0.0.1:4691/'];
for(const url of urls)assert([4690,4691,4692].includes(Number(new URL(url).port)));
mkdirSync(out,{recursive:true});
const q=JSON.stringify,session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession',width=1280,height=800;
const report={cell,scale,engine,viewport:[width,height],kernel:'worker',provenance:readFileSync(resolve(stage,'.parity/text-regate/provenance.txt'),'utf8'),results:{},comparisons:{},errors:[]};
const record=()=>writeFileSync(resolve(out,cell+'.json'),JSON.stringify(report,null,2)+'\n');
const apps=[['thunar','thunar','Thunar|user'],['mousepad','mousepad','Mousepad'],['taskmanager','xfce4-taskmanager','Task Manager'],['notifyd-config','xfce4-notifyd-config','Notifications']];
// TEXT_APPS is an exact-gate scope, not merely a capture-loop optimization.
// Never require unseen applications or accept a default-off pass in place of
// the requested application differential.
const requestedApps=process.env.TEXT_APPS?.split(',').map(s=>s.trim()).filter(Boolean);
const selectedApps=requestedApps?apps.filter(([app])=>requestedApps.includes(app)):apps;
assert(selectedApps.length,'TEXT_APPS selected no applications');
if(requestedApps)assert.deepEqual([...new Set(requestedApps)].sort(),selectedApps.map(([app])=>app).sort(),'unknown TEXT_APPS application');
report.selectedApps=selectedApps.map(([app])=>app);
const compare=(a,b)=>{
 if(!a||!b)return null;
 const w=Math.min(a.width,b.width),h=Math.min(a.height,b.height),sizeMatch=a.width===b.width&&a.height===b.height;
 let diff=0,minX=w,minY=h,maxX=-1,maxY=-1;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*a.width+x)*4,j=(y*b.width+x)*4;if(a.data.readUInt32LE(i)!==b.data.readUInt32LE(j)){diff++;minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}}
 return {sizeMatch,reference:[a.width,a.height],candidate:[b.width,b.height],overlapPixels:w*h,diff,nonoverlap:a.width*a.height+b.width*b.height-2*w*h,bbox:diff?[minX,minY,maxX+1,maxY+1]:null,exact:sizeMatch&&!diff};
};
async function browser(){

 if(engine==='chromium'){
  const b=await launchBrowser(debug,'text-stack-integrated'),p=await openPage(b.endpoint,{width,height});
  await p.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});
  return {p,close:async()=>{await p.close();await b.close();}};
 }
 process.env.VIBEOS_FIREFOX_HEADED='1';
 const f=await startFirefox({port:debug,width,height,onError:e=>report.errors.push('Firefox '+e)});
 const setViewport=()=>f.send('browsingContext.setViewport',{context:f.context,viewport:{width,height},devicePixelRatio:scale});
 await setViewport();
 return {p:{eval:f.evaluate,goto:async url=>{await f.send('browsingContext.navigate',{context:f.context,url,wait:'complete'});await f.focusContent();await setViewport();},click:async(x,y)=>{await f.move(x,y);await f.press();await f.release();},screenshot:async()=>Buffer.from((await f.send('browsingContext.captureScreenshot',{context:f.context,origin:'viewport'})).data,'base64')},close:f.stop};
}
async function poll(label,fn,ms=45000){let last;const end=Date.now()+ms;do{try{last=await fn();if(last)return last;}catch(e){last=String(e);}await pause(150);}while(Date.now()<end);throw Error(label+': '+q(last));}
// This function runs in the browser realm and is serialized by the harness.
async function notifydPaintState(hashes=false) {
 const c=document.querySelector('[data-native-port="notifyd-config"]');
 if(!c)return null;
 const rect=e=>{const r=e.getBoundingClientRect(),o=c.getBoundingClientRect();return [r.x-o.x,r.y-o.y,r.width,r.height]};
 const css=e=>{const s=getComputedStyle(e);return Object.fromEntries(['backgroundColor','backgroundImage','borderTopColor','borderRadius','boxShadow','color','opacity','transform','objectPosition','visibility','clipPath'].map(k=>[k,s[k]]))};
 const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
 const images=await Promise.all([...c.querySelectorAll('#help_btn img,#close_btn img')].map(async i=>{
  const sibling=i.nextElementSibling;
  let sourceHash=null,overlayHash=null;
  if(hashes&&i.currentSrc){try{sourceHash=await digest(await(await fetch(i.currentSrc)).arrayBuffer());}catch{}}
  if(hashes&&sibling instanceof HTMLCanvasElement){try{overlayHash=await digest(sibling.getContext('2d').getImageData(0,0,sibling.width,sibling.height).data);}catch{}}
  return {id:i.closest('button')?.id,icon:i.dataset.iconName,visible:!!i.getClientRects().length,rect:rect(i),natural:[i.naturalWidth,i.naturalHeight],complete:i.complete,source:!!i.currentSrc,forceSize:i.dataset.vgtkForceSize??null,pixbuf:i.dataset.vgtkPixbufPainted??null,css:css(i),parentCss:css(i.parentElement),overlay:sibling instanceof HTMLCanvasElement?rect(sibling):null,sourceHash,overlayHash};
 }));
 const switches=[...c.querySelectorAll('.g-switch')].filter(e=>e.getClientRects().length).map(e=>({id:e.id,checked:e.getAttribute('aria-checked'),rect:rect(e),css:css(e),slider:rect(e.querySelector('.g-slider')),sliderCss:css(e.querySelector('.g-slider'))}));
 const animations=c.getAnimations({subtree:true}).filter(a=>a.playState==='running'||a.pending).map(a=>({kind:a.constructor.name,property:a.transitionProperty??null,duration:a.effect?.getTiming().duration}));
 return {images,switches,animations};
}

const fixtureBytes=process.env.TEXT_TASK_PROC_FIXTURE?readFileSync(process.env.TEXT_TASK_PROC_FIXTURE):null;
const procFixture=fixtureBytes?JSON.parse(fixtureBytes):null;
if(fixtureBytes)assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'),'4f997c9313bf3c53d7dd01c2af15166f5e64997874f5ae1d38d1a4c03c0c603e');
const pics={};
if(process.env.TEXT_REUSE_REF==='1'||process.env.TEXT_REUSE_JS==='1'||process.env.TEXT_REUSE_WASM==='1'){
 const old=JSON.parse(readFileSync(resolve(out,cell+'.json')));
 assert.equal(old.cell,cell);
 for(const mode of ['reference','js','wasm'].filter(m=>process.env[m==='reference'?'TEXT_REUSE_REF':m==='js'?'TEXT_REUSE_JS':'TEXT_REUSE_WASM']==='1')){
  report.results[mode]=old.results[mode];pics[mode]={};
  for(const [app] of selectedApps){
   if(!report.results[mode]?.[app]?.state)continue;
   pics[mode][app]=Object.fromEntries(['client','frame'].map(k=>[k,decodePng(readFileSync(resolve(out,cell+'-'+mode+'-'+app+'-'+k+'.png')))]));
  }
 }
}
for(const mode of (process.env.TEXT_MODES??'reference,js,wasm').split(',')){
 let b,p;report.results[mode]??={};pics[mode]??={};const native=mode==='js'||mode==='wasm'||mode==='default';
 try{
  b=await browser();p=b.p;
  const call=body=>p.eval('(async()=>{const s='+session+';if(!s)return null;'+body+'})()');
  const suffix=native?'?kernel=worker&'+selectedApps.map(([app])=>'native-'+app+'=1').join('&')+(mode==='default'?'':'&vgtk-text='+mode):'';
  await p.goto(urls[mode==='reference'||mode==='off-reference'?0:1]+suffix);
  if(engine==='firefox')await p.eval('(()=>{window.dispatchEvent(new Event("resize"));return true})()');
  await poll('desktop boot',()=>p.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true"'),90000);
  await p.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await poll('loader removed',()=>p.eval('!document.querySelector("#vo-loader")'),90000);
  await poll('native shell takeover',()=>p.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"'),120000);
  report.results[mode].shell=await p.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell');record();
  await poll('session ready',()=>call('await s.ready;return !!window.vibeosGtkWm?.sessions().length;'),90000);
  assert.deepEqual(await p.eval('[innerWidth,innerHeight,devicePixelRatio]'),[width,height,scale]);
  const proof=await call('return {worker:s.lines.some(l=>l.includes("process kernel runs in its own Worker")),url:document.querySelector("iframe.vo-native-session-frame").contentWindow.location.href,ports:'+q(selectedApps.map(a=>a[1]))+'.map(p=>[p,!!s.replacesNative?.(p)]),canvases:[...document.querySelectorAll("canvas[data-gtk-shell]")].map(c=>({kind:c.dataset.gtkShell,w:c.width,h:c.height,rect:[c.getBoundingClientRect().width,c.getBoundingClientRect().height]}))};');
  report.results[mode].proof=proof;record();
  if(native){assert(proof.worker,'actual Worker absent');assert(proof.ports.every(x=>x[1]),'native descriptor absent');assert.equal(new URL(proof.url).searchParams.get('vgtk-text'),mode==='default'?null:mode);}
  assert(proof.canvases.some(c=>c.kind==='desktop'&&c.rect[0]===width&&c.rect[1]===height),'native desktop size');
  assert.equal(proof.canvases.filter(c=>c.kind==='panel').length,2,'both panels mapped');
  for(const c of proof.canvases){assert(c.w>1&&c.h>1,'invalid shell backing');assert.deepEqual([c.w,c.h],c.rect.map(v=>Math.round(v*scale)),'shell backing size');}
  if(mode.startsWith('off-')){
   // Match the existing default-off root gate: natural Broadway desktop
   // RGBA, not the wall-clock-dependent panel/viewport screenshot.
   const snapshot=()=>p.eval(`(async()=>{const c=document.querySelector('canvas[data-gtk-shell="desktop"]');const out=document.createElement('canvas');out.width=c.width;out.height=c.height;const ctx=out.getContext('2d');if(c.vibeosSnapshot){const b=await c.vibeosSnapshot(c.width,c.height);if(!b)throw Error("no snapshot");ctx.drawImage(b,0,0);b.close();}else ctx.drawImage(c,0,0);return out.toDataURL('image/png').split(',')[1];})()`);
   await pause(1400);
   let shot,last=null,stable=false;
   for(let i=0;i<10;i++){shot=Buffer.from(await snapshot(),'base64');const im=decodePng(shot);if(last&&Buffer.compare(im.data,last)===0){stable=true;break;}last=im.data;await pause(200);}
   const image=decodePng(shot);pics[mode].desktop=image;report.results[mode].stable=stable;report.results[mode].rootSize=[image.width,image.height];writeFileSync(resolve(out,cell+'-'+mode+'-desktop.png'),shot);record();continue;
  }
  const conf=await call('const result=[];for(const [c,k,t,v] of [["xsettings","Vibeos/RenderAtScreenResolution","bool","true"],["xsettings","Gtk/CursorBlink","bool","false"],["thunar","default-view","string","ThunarDetailsView"],["thunar","last-view","string","ThunarDetailsView"]]){const p="/"+k,r=await s.xfconfQuery(["-c",c,"-p",p]);result.push(await s.xfconfQuery(["-c",c,"-p",p,...(r.code===0?[]:["-n","-t",t]),"-s",v]));}return result;');
  assert(conf?.every(x=>x.code===0),'xfconf configuration');report.results[mode].config=conf;
  if(process.env.TEXT_TASK_REFRESH){
   const rate=Number(process.env.TEXT_TASK_REFRESH);assert([500,750,1000,2000,5000,10000].includes(rate)||(procFixture&&rate===60000),'supported Task Manager refresh or controlled first sample');
   const refresh=await call('const p="/interface/refresh-rate",c="xfce4-taskmanager",r=await s.xfconfQuery(["-c",c,"-p",p]);return s.xfconfQuery(["-c",c,"-p",p,...(r.code===0?[]:["-n","-t","uint"]),"-s",'+q(String(rate))+']);');
   assert.equal(refresh.code,0);
   const readback=await call('return s.xfconfQuery(["-c","xfce4-taskmanager","-p","/interface/refresh-rate"]);');
   assert.equal(readback.code,0);assert.equal(Number(readback.stdout.trim()),rate,'actual Task Manager refresh setting');report.results[mode].taskRefresh=rate;
  }
  if(procFixture&&process.env.TEXT_TASK_FIRST_SAMPLE==='1'){
   assert.equal(report.results[mode].taskRefresh,60000,'first-sample fixture refresh');
   const configure=async(s)=>{
    const args=['-c','xsettings','-p','/Net/CursorBlink'];
    const old=await s.xfconfQuery(args);
    const write=await s.xfconfQuery([...args,...(old.code===0?[]:['-n','-t','bool']),'-s','false']);
    const read=await s.xfconfQuery(args);
    if(write.code!==0||read.code!==0||read.stdout.trim()!=='false')throw Error('cursor blink setting/readback');
    const path='/home/user/.config/gtk-3.0/settings.ini';
    let ini='';try{ini=await s.fs('text',path)}catch{}
    if(typeof ini!=='string')ini='';
    if(/^\s*gtk-cursor-blink\s*=/m.test(ini))ini=ini.replace(/^\s*gtk-cursor-blink\s*=.*$/gm,'gtk-cursor-blink=false');
    else if(/^\[Settings\]\s*$/m.test(ini))ini=ini.replace(/^\[Settings\]\s*$/m,'[Settings]\ngtk-cursor-blink=false\n');
    else ini+='\n[Settings]\ngtk-cursor-blink=false\n';
    await s.fs('write',path,ini);
    const written=await s.fs('text',path);
    if(!/^gtk-cursor-blink=false$/m.test(written))throw Error('GTK settings.ini readback');
    return {blink:read.stdout.trim(),ini:written};
   };
   report.results[mode].taskFirstSampleSettings=await call('return ('+configure.toString()+')(s)');
  }
  await pause(500);
  for(const [app,program,title] of [apps[3],apps[0],apps[1],apps[2]].filter(([app])=>selectedApps.some(([selected])=>selected===app))){
   if(process.env.TEXT_SKIP_CAPTURED==='1'&&pics[mode]?.[app])continue;
   const row=report.results[mode][app]={};const launchedAt=Date.now();console.log(cell,mode,app,'start');
   try{
    const homeState=()=>call('const entries=await s.fs("list","/home/user");return Promise.all(entries.map(async name=>({name,type:(await s.fs("stat","/home/user/"+name)).type})));');
    if(app==='thunar'&&native){
     row.homeBefore=await homeState();
     console.log(cell,mode,'homeBefore',q(row.homeBefore));
     if(process.env.TEXT_HOME_FIXTURE==='1'){
      // Match the known fontconfig legacy-cache boot race (edaad5ad).
      // Seed the real directory in both disposable guest homes before
      // enumeration, never override the displayed status text.
      if(!row.homeBefore.some(e=>e.name==='.fontconfig'))await call('return s.fs("mkdir","/home/user/.fontconfig");');
      row.homeFixture=await homeState();
     }
    }
    const argv=program==='thunar'?[program,['','home','user'].join('/')]:[program],env=program==='mousepad'?{XDG_DATA_DIRS:['','home','user','.local','share','vibeos'].join('/')+':'+['','usr','local','share'].join('/')+':'+['','usr','share'].join('/')}:{};
    row.launch=await call(native?'if(!s.replacesNative('+q(program)+'))throw Error("not registered");return Promise.race([s.launchNative('+q(argv)+','+q(env)+'),new Promise(r=>setTimeout(()=>r("launch-pending"),12000))]);':'return s.spawn('+q(argv)+',{env:'+q(env)+',nativeOnly:true}).pid;');
    assert(row.launch,'launch returned '+q(row.launch));console.log(cell,mode,app,'launched');record();
    const find='(()=>{const ws=[...document.querySelectorAll(".vo-window")].filter(w=>!w.hidden&&w.getClientRects().length);const w=ws.findLast(w=>'+(native?'w.querySelector('+q('[data-native-port="'+app+'"]')+')':'new RegExp('+q(title)+',"i").test(w.querySelector(".vo-window-title")?.textContent??"")&&w.querySelector(".vo-gtk-holder canvas")')+');if(!w)return null;const c=w.querySelector('+q(native?'[data-native-port="'+app+'"]':'.vo-gtk-holder canvas')+');if(!c)return null;const b=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const f=b(w),client=b(c);if(client.width<100||client.height<100)return null;const labels=[...c.querySelectorAll("[data-vgtk-pango-paint]")];return {frame:f,client,title:w.querySelector(".vo-window-title")?.textContent,id:w.dataset.windowId,active:w.classList.contains("vo-active"),wasm:c instanceof HTMLCanvasElement,backing:c instanceof HTMLCanvasElement?[c.width,c.height]:null,focus:document.hasFocus(),paint:labels.reduce((m,e)=>(m[e.dataset.vgtkPangoPaint]=(m[e.dataset.vgtkPangoPaint]??0)+1,m),{}),regions:[...c.querySelectorAll(".g-menubar,.g-toolbar,.g-treeview,.g-treeview thead,.g-treeview tbody,.g-statusbar,.g-textview,.g-notebook,#general")].filter(e=>e.getClientRects().length).map(e=>({cls:e.className?.baseVal??e.className,tag:e.tagName,...b(e)})),text:c.innerText?.slice(0,4000)};})()';
    let state=await poll(app+' window',()=>p.eval(find),45000);
    // A stable empty sidebar or unresolved MIME description is not a
    // settled list model. This is a readiness condition, not pixel masking.
    if(native&&app==='thunar'){
     const ready=()=>p.eval(find).then(s=>{row.lastModelText=s?.text;return s?.text?.includes('Places')&&s.text.includes('File System')&&s.text.includes('Folder')&&!s.text.includes('inode/directory')?s:null});
     state=await poll('Thunar populated sidebar and MIME model',ready,Number(process.env.TEXT_MODEL_TIMEOUT??60000));
     const snapshots=[];
     state=await poll('Thunar status agrees with actual guest directory',async()=>{
      const before=await homeState(),s=await p.eval(find),after=await homeState();
      const text=s?.text?.match(/(\d+) folders?  \|  Free space:/)?.[1],count=after.filter(e=>e.type==='dir').length;
      snapshots.push({before,after,status:s?.text?.split('\n').at(-1),count});
      row.homeSamples=snapshots.slice(-12);record();
      if(!s||q(before)!==q(after)||Number(text)!==count)return null;
      return s;
     },60000);
    }
    if(native&&app==='taskmanager'){
     // collectData reads system info before updateModel (upstream order).
     // Its first complete model intentionally has Processes: 0; the
     // actual rows and memory sample, not the previous task count, prove readiness.
     const ready=()=>p.eval(find).then(s=>{
      const status=s?.text?.split('\n').slice(0,3),model=s?.text??'';
      const populated=['xfce4-taskmanager','xfconfd','xfdesktop','xfce4-panel'].every(name=>model.includes(name));
      const sampled=/CPU: [0-9.]+%/.test(model)&&/Processes: [0-9]+/.test(model)&&/Memory: [0-9.]+% \(/.test(model);
      (row.taskReadiness??=[]).push({elapsedMs:Date.now()-launchedAt,status,populated,sampled});
      if(row.taskReadiness.length>80)row.taskReadiness.shift();
      row.lastModelText=model;
      return populated&&sampled&&(!procFixture||process.env.TEXT_TASK_FIRST_SAMPLE!=='1'||status?.[1]==='Processes: 0')?s:null;
     });
     state=await poll('Task Manager populated process table and first sample',ready,Number(process.env.TEXT_MODEL_TIMEOUT??120000));
     row.taskReadyElapsedMs=Date.now()-launchedAt;record();
    }
    console.log(cell,mode,app,'found',q(state.client));assert.equal(state.wasm,!native);
    if(state.backing)assert.deepEqual(state.backing,[Math.round(state.client.width*scale),Math.round(state.client.height*scale)]);
    await p.click(state.frame.x+state.frame.width/2,state.frame.y+15);await pause(800);
    if(native&&app==='notifyd-config'){
     const snap=hashes=>p.eval('('+notifydPaintState.toString()+')('+String(hashes)+')');
     const early=await p.screenshot();
     row.notifydEarly=await snap(true);
     writeFileSync(resolve(out,cell+'-'+mode+'-notifyd-early-client.png'),encodePng(cropPng(early,state.client,scale)));
     // The worker delivers the themed icon set after publishing settings.
     // A stable blank image or incomplete scale/pixbuf request is not ready.
     let key=null,consecutive=0;
     row.notifydReady=await poll('Notifyd visible icons decoded and CSS settled',async()=>{
      const v=await snap(false);
      row.notifydLast=v;
      if(!v||v.images.length!==2||v.images.some(i=>!i.visible||!i.source||!i.complete||!i.natural[0]||!i.natural[1]||i.forceSize==='pending')||v.animations.length){key=null;consecutive=0;return null;}
      const k=q(v);consecutive=k===key?consecutive+1:1;key=k;
      return consecutive>=3?v:null;
     },120000);
     row.notifydReady=await snap(true);
     console.log(cell,mode,'notifyd assets',q(row.notifydReady.images.map(i=>({id:i.id,icon:i.icon,forceSize:i.forceSize,pixbuf:i.pixbuf,sourceHash:i.sourceHash,overlayHash:i.overlayHash}))));
     record();
    }
    let shot,last=null,stable=false,lastAt=null;
    for(let i=0;i<10;i++){
     state=await p.eval(find);shot=await p.screenshot();
     const frame=cropPng(shot,state.frame,scale);
     if(app==='taskmanager'){
      const now=Date.now();
      (row.taskSettle??=[]).push({elapsedMs:now-launchedAt,intervalMs:lastAt===null?null:now-lastAt,modelText:state.text,active:state.active,focus:state.focus,diff:last?compare({width:frame.width,height:frame.height,data:last},frame):null});
      lastAt=now;
     }
     if(last&&Buffer.compare(frame.data,last)===0&&state.active&&state.focus){stable=true;break;}
     last=Buffer.from(frame.data);await pause(150);
    }
    assert.deepEqual([shot.readUInt32BE(16),shot.readUInt32BE(20)],[width*scale,height*scale]);
    const client=cropPng(shot,state.client,scale),frame=cropPng(shot,state.frame,scale);
    Object.assign(row,{state,stable});
    if(native&&app==='taskmanager'&&procFixture){
     if(process.env.TEXT_TASK_FIRST_SAMPLE==='1'){
      row.taskFirstSample={elapsedMs:row.taskSettle.at(-1).elapsedMs,status:state.text.split('\n').slice(0,3),blink:await p.eval('(()=>{const e=document.querySelector(\"[data-native-port=taskmanager] .g-entry-text\");return {value:getComputedStyle(e).getPropertyValue(\"--vgtk-cursor-blink\").trim(),focused:document.activeElement===e};})()')};
      assert.equal(row.taskFirstSample.status[1],'Processes: 0','first sample, not subsequent history');
      assert.equal(row.taskFirstSample.blink.value,'0','native cursor blink off');
      assert(row.taskFirstSample.elapsedMs-row.taskReadyElapsedMs<60000,'capture within first refresh after ready');
     }
     // Verify bytes at the actual app caller, not a page or fixture-only mock.
     const check=await call('const matches=s.processes().filter(p=>p.name==="xfce4-taskmanager");if(matches.length!==1)throw Error("Expected exactly one Task Manager caller");const pid=matches[0].pid,k=s.kernel??s,decode=new TextDecoder();const pids=(await k.readProc("list","/proc",pid)).filter(x=>/^\\d+$/.test(x)).map(Number).sort((a,b)=>a-b);const files=Object.fromEntries(await Promise.all('+q(Object.keys(procFixture?.files??{}))+'.map(async path=>[path,decode.decode(await k.readProc("read",path,pid))])));return {pid,pids,files};');
     assert.deepEqual(check.pids,procFixture.pids);assert.deepEqual(check.files,procFixture.files);
     row.procFixtureProof={pid:check.pid,pids:check.pids,files:Object.keys(check.files).length,sha256:createHash('sha256').update(fixtureBytes).digest('hex')};
    }
    if(native&&app==='notifyd-config')row.notifydAfter=await p.eval('('+notifydPaintState.toString()+')(true)');
    if(native&&app==='thunar'){
     row.homeAfter=await homeState();
     const count=row.homeAfter.filter(e=>e.type==='dir').length;
     assert.equal(Number(state.text.match(/(\d+) folders?  \|  Free space:/)?.[1]),count,'captured folder count matches guest fs');
     if(process.env.TEXT_HOME_FIXTURE==='1')assert.deepEqual(row.homeAfter,row.homeFixture,'directory fixture changed during capture');
     console.log(cell,mode,'homeAfter',q(row.homeAfter),state.text.split('\n').at(-1));
    }
    pics[mode][app]={client,frame};
    for(const [name,img] of Object.entries(pics[mode][app]))writeFileSync(resolve(out,cell+'-'+mode+'-'+app+'-'+name+'.png'),encodePng(img));
    console.log(cell,mode,app,'captured',q({client:state.client,frame:state.frame,stable,paint:state.paint}));
    const close=await p.eval('(()=>{const w=[...document.querySelectorAll(".vo-window")].find(w=>w.dataset.windowId==='+q(state.id)+');const b=w?.querySelector(".vo-window-close,.vo-titlebar-close");const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()');
    if(close)await p.click(close.x,close.y);await pause(300);
   }catch(e){row.error=String(e);report.errors.push(mode+' '+app+' '+e);console.log(cell,mode,app,'ERROR',String(e));}
   record();
  }
 }catch(e){report.errors.push(mode+' boot '+e);console.log(cell,mode,'ERROR',String(e));if(p)try{report.results[mode].console=p.console?.slice(-20);report.results[mode].diagnostic=await p.eval('({url:location.href,boot:document.querySelector("#vibeos-root")?.dataset,lines:('+session+')?.lines.slice(-20),windows:[...document.querySelectorAll(".vo-window")].map(w=>w.innerText.slice(0,150))})');}catch{}}
 finally{await b?.close();record();}
}
for(const [app] of selectedApps){
 const a=report.comparisons[app]={};
 for(const kind of ['client','frame']){
  a[kind]={frozenVsJs:compare(pics.reference?.[app]?.[kind],pics.js?.[app]?.[kind]),frozenVsWasm:compare(pics.reference?.[app]?.[kind],pics.wasm?.[app]?.[kind]),wasmVsJs:compare(pics.wasm?.[app]?.[kind],pics.js?.[app]?.[kind])};
 }
 const rs=report.results.js?.[app]?.state;
 if(rs&&pics.js?.[app]&&pics.reference?.[app]){
  const j=pics.js[app].client,f=pics.reference[app].client,k=pics.wasm?.[app]?.client;
  a.regions=rs.regions.map(r=>{
   const box={x:Math.round((r.x-rs.client.x)*scale),y:Math.round((r.y-rs.client.y)*scale),width:Math.round(r.width*scale),height:Math.round(r.height*scale)};
   const sub=(p)=>{if(!p)return;const x=Math.max(0,box.x),y0=Math.max(0,box.y),w=Math.min(j.width,f.width,k?.width??Infinity,box.x+box.width)-x,h=Math.min(j.height,f.height,k?.height??Infinity,box.y+box.height)-y0;if(w<=0||h<=0)return;const data=Buffer.alloc(w*h*4);for(let y=0;y<h;y++)p.data.copy(data,y*w*4,((y+y0)*p.width+x)*4,((y+y0)*p.width+x+w)*4);return {width:w,height:h,data};};
   return {cls:r.cls,tag:r.tag,box,frozenVsJs:compare(sub(f),sub(j)),frozenVsWasm:compare(sub(f),sub(k)),wasmVsJs:compare(sub(k),sub(j))};
  });
 }
}
report.exactGate=['js','wasm'].every(m=>report.results[m]?.shell==='native'&&report.results[m]?.proof?.worker)&&selectedApps.every(([app])=>['reference','js','wasm'].every(m=>report.results[m]?.[app]?.stable)&&['client','frame'].every(k=>['frozenVsJs','frozenVsWasm','wasmVsJs'].every(c=>report.comparisons[app]?.[k]?.[c]?.exact)))&&!report.errors.length;
report.defaultOff=compare(pics['off-reference']?.desktop,pics['off-candidate']?.desktop);
if(report.defaultOff)report.defaultOff.stable=!!report.results['off-reference']?.stable&&!!report.results['off-candidate']?.stable;
record();console.log(cell,JSON.stringify({comparisons:report.comparisons,defaultOff:report.defaultOff}));
if(requestedApps?!report.exactGate:!report.exactGate&&!(report.defaultOff?.exact&&report.defaultOff.stable))process.exitCode=1;
