// Natural client/frame RGBA comparison, with a same-build WASM control.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
const [stage,out,engine='chromium',scaleArg='1']=process.argv.slice(2),scale=Number(scaleArg),cell=(engine==='chromium'?'C':'F')+scale;
assert(!/^:10(?:\.|$)/.test(process.env.DISPLAY??''));
const load=f=>import(pathToFileURL(resolve(stage,f)).href);
const {launchBrowser,openPage,pause,decodePng}=await load('tooling/cdp-browser.mjs');
const {startFirefox}=await load('tooling/xfwm-firefox-bidi.mjs');
const {cropPng,encodePng}=await load('src/vgtk/tests/pixel/diff.mjs');
const frozen='/home/dev/src/vibeos/.parity/ref-aefc3ef',candidate=resolve(stage,'dist');
const bad=p=>[4321,9357,4642,4643,4644].includes(p)||(p>=9610&&p<=9626);
const listen=async s=>{for(;;){s.listen(0,'127.0.0.1');await once(s,'listening');let p=s.address().port;if(!bad(p))return p;await new Promise(r=>s.close(r));}};
const port=async()=>{const s=createServer(),p=await listen(s);await new Promise(r=>s.close(r));return p;};
const mime={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ttf':'font/ttf','.woff2':'font/woff2','.woff':'font/woff'};
const serve=async root=>{
 const s=createServer((req,res)=>{let f=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
 if(f!==root&&!f.startsWith(root+'/'))return res.writeHead(403).end();
 if(existsSync(f)&&statSync(f).isDirectory())f=resolve(f,'index.html');if(!existsSync(f))return res.writeHead(404).end();
 res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':mime[extname(f)]||'application/octet-stream','Cache-Control':'no-store'});createReadStream(f).pipe(res);});
 return {s,url:'http://127.0.0.1:'+await listen(s)+'/'};
};
const servers=[await serve(frozen),await serve(candidate)];
mkdirSync(out,{recursive:true});
const q=JSON.stringify,session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession',width=1024,height=768;
const report={cell,scale,engine,diagnosticFallback:process.env.TEXT_ALLOW_FALLBACK==='1',kernel:process.env.TEXT_KERNEL??'c',provenance:readFileSync(resolve(stage,'provenance.txt'),'utf8'),results:{},comparisons:{},errors:[]};
const record=()=>writeFileSync(resolve(out,cell+'.json'),JSON.stringify(report,null,2)+'\n');
const apps=[['thunar','thunar','Thunar|user'],['mousepad','mousepad','Mousepad'],['taskmanager','xfce4-taskmanager','Task Manager'],['notifyd-config','xfce4-notifyd-config','Notifications']];
const compare=(a,b)=>{
 if(!a||!b)return null;
 const w=Math.min(a.width,b.width),h=Math.min(a.height,b.height),sizeMatch=a.width===b.width&&a.height===b.height;
 let diff=0,minX=w,minY=h,maxX=-1,maxY=-1;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*a.width+x)*4,j=(y*b.width+x)*4;if(a.data.readUInt32LE(i)!==b.data.readUInt32LE(j)){diff++;minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}}
 return {sizeMatch,reference:[a.width,a.height],candidate:[b.width,b.height],overlapPixels:w*h,diff,nonoverlap:a.width*a.height+b.width*b.height-2*w*h,bbox:diff?[minX,minY,maxX+1,maxY+1]:null,exact:sizeMatch&&!diff};
};
async function browser(){
 const debug=await port();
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
const pics={};
if(process.env.TEXT_REUSE_REF==='1'||process.env.TEXT_REUSE_JS==='1'){
 const old=JSON.parse(readFileSync(resolve(out,cell+'.json')));
 assert.equal(old.cell,cell);
 for(const mode of ['reference','js'].filter(m=>process.env[m==='reference'?'TEXT_REUSE_REF':'TEXT_REUSE_JS']==='1')){
  report.results[mode]=old.results[mode];pics[mode]={};
  for(const [app] of apps){
   if(!report.results[mode]?.[app]?.state)continue;
   pics[mode][app]=Object.fromEntries(['client','frame'].map(k=>[k,decodePng(readFileSync(resolve(out,cell+'-'+mode+'-'+app+'-'+k+'.png')))]));
  }
 }
}
for(const mode of (process.env.TEXT_MODES??'reference,js,wasm').split(',')){
 let b,p;report.results[mode]??={};pics[mode]??={};const native=mode!=='reference';
 try{
  b=await browser();p=b.p;
  const call=body=>p.eval('(async()=>{const s='+session+';if(!s)return null;'+body+'})()');
  const suffix=native?'?kernel='+ (process.env.TEXT_KERNEL??'c') +'&native-thunar=1&native-mousepad=1&native-taskmanager=1&native-notifyd-config=1&vgtk-text='+mode:'';
  await p.goto(servers[native?1:0].url+suffix);
  await poll('desktop boot',()=>p.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true"'),90000);
  await p.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await poll('loader removed',()=>p.eval('!document.querySelector("#vo-loader")'),90000);
  if(process.env.TEXT_ALLOW_FALLBACK!=='1')await poll('native shell takeover',()=>p.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"'),120000);
  report.results[mode].shell=await p.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell');record();
  await poll('session ready',()=>call('await s.ready;return !!window.vibeosGtkWm?.sessions().length;'),90000);
  assert.deepEqual(await p.eval('[innerWidth,innerHeight,devicePixelRatio]'),[width,height,scale]);
  const conf=await call('const result=[];for(const [c,k,t,v] of [["xsettings","Vibeos/RenderAtScreenResolution","bool","true"],["xsettings","Gtk/CursorBlink","bool","false"],["thunar","default-view","string","ThunarDetailsView"],["thunar","last-view","string","ThunarDetailsView"]]){const p="/"+k,r=await s.xfconfQuery(["-c",c,"-p",p]);result.push(await s.xfconfQuery(["-c",c,"-p",p,...(r.code===0?[]:["-n","-t",t]),"-s",v]));}return result;');
  assert(conf?.every(x=>x.code===0),'xfconf configuration');report.results[mode].config=conf;
  await pause(500);
  for(const [app,program,title] of [apps[3],apps[0],apps[1],apps[2]]){
   if(process.env.TEXT_APPS&&!process.env.TEXT_APPS.split(',').includes(app))continue;
   if(process.env.TEXT_SKIP_CAPTURED==='1'&&pics[mode]?.[app])continue;
   const row=report.results[mode][app]={};console.log(cell,mode,app,'start');
   try{
    const argv=program==='thunar'?[program,['','home','user'].join('/')]:[program],env=program==='mousepad'?{XDG_DATA_DIRS:['','home','user','.local','share','vibeos'].join('/')+':'+['','usr','local','share'].join('/')+':'+['','usr','share'].join('/')}:{};
    row.launch=await call(native?'if(!s.replacesNative('+q(program)+'))throw Error("not registered");return Promise.race([s.launchNative('+q(argv)+','+q(env)+'),new Promise(r=>setTimeout(()=>r("launch-pending"),12000))]);':'return s.spawn('+q(argv)+',{env:'+q(env)+',nativeOnly:true}).pid;');
    assert(row.launch,'launch returned '+q(row.launch));console.log(cell,mode,app,'launched');record();
    const find='(()=>{const ws=[...document.querySelectorAll(".vo-window")].filter(w=>!w.hidden&&w.getClientRects().length);const w=ws.findLast(w=>'+(native?'w.querySelector('+q('[data-native-port="'+app+'"]')+')':'new RegExp('+q(title)+',"i").test(w.querySelector(".vo-window-title")?.textContent??"")&&w.querySelector(".vo-gtk-holder canvas")')+');if(!w)return null;const c=w.querySelector('+q(native?'[data-native-port="'+app+'"]':'.vo-gtk-holder canvas')+');if(!c)return null;const b=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const f=b(w),client=b(c);if(client.width<100||client.height<100)return null;const labels=[...c.querySelectorAll("[data-vgtk-pango-paint]")];return {frame:f,client,title:w.querySelector(".vo-window-title")?.textContent,id:w.dataset.windowId,active:w.classList.contains("vo-active"),wasm:c instanceof HTMLCanvasElement,backing:c instanceof HTMLCanvasElement?[c.width,c.height]:null,focus:document.hasFocus(),paint:labels.reduce((m,e)=>(m[e.dataset.vgtkPangoPaint]=(m[e.dataset.vgtkPangoPaint]??0)+1,m),{}),regions:[...c.querySelectorAll(".g-menubar,.g-toolbar,.g-treeview,.g-treeview thead,.g-treeview tbody,.g-statusbar,.g-textview,.g-notebook,#general")].filter(e=>e.getClientRects().length).map(e=>({cls:e.className?.baseVal??e.className,tag:e.tagName,...b(e)})),text:c.innerText?.slice(0,4000)};})()';
    let state=await poll(app+' window',()=>p.eval(find),45000);
    console.log(cell,mode,app,'found',q(state.client));assert.equal(state.wasm,!native);
    if(state.backing)assert.deepEqual(state.backing,[Math.round(state.client.width*scale),Math.round(state.client.height*scale)]);
    await p.click(state.frame.x+state.frame.width/2,state.frame.y+15);await pause(800);
    let shot,last=null,stable=false;
    for(let i=0;i<(app==='taskmanager'?3:5);i++){
     state=await p.eval(find);shot=await p.screenshot();
     const frame=cropPng(shot,state.frame,scale);
     if(last&&Buffer.compare(frame.data,last)===0&&state.active&&state.focus){stable=true;break;}
     last=Buffer.from(frame.data);await pause(150);
    }
    assert.deepEqual([shot.readUInt32BE(16),shot.readUInt32BE(20)],[width*scale,height*scale]);
    const client=cropPng(shot,state.client,scale),frame=cropPng(shot,state.frame,scale);
    Object.assign(row,{state,stable});pics[mode][app]={client,frame};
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
for(const [app] of apps){
 const a=report.comparisons[app]={};
 for(const kind of ['client','frame']){
  a[kind]={frozenVsJs:compare(pics.reference?.[app]?.[kind],pics.js?.[app]?.[kind]),frozenVsWasm:compare(pics.reference?.[app]?.[kind],pics.wasm?.[app]?.[kind]),wasmVsJs:compare(pics.wasm?.[app]?.[kind],pics.js?.[app]?.[kind])};
 }
 const rs=report.results.js?.[app]?.state;
 if(rs&&pics.js?.[app]&&pics.reference?.[app]){
  const j=pics.js[app].client,f=pics.reference[app].client,k=pics.wasm?.[app]?.client;
  a.regions=rs.regions.map(r=>{
   const box={x:Math.round((r.x-rs.client.x)*scale),y:Math.round((r.y-rs.client.y)*scale),width:Math.round(r.width*scale),height:Math.round(r.height*scale)};
   const sub=(p)=>{if(!p||box.x<0||box.y<0||box.x+box.width>p.width||box.y+box.height>p.height||box.width<=0||box.height<=0)return;const data=Buffer.alloc(box.width*box.height*4);for(let y=0;y<box.height;y++)p.data.copy(data,y*box.width*4,((y+box.y)*p.width+box.x)*4,((y+box.y)*p.width+box.x+box.width)*4);return {width:box.width,height:box.height,data};};
   return {cls:r.cls,tag:r.tag,box,frozenVsJs:compare(sub(f),sub(j)),wasmVsJs:compare(sub(k),sub(j))};
  });
 }
}
report.exactGate=report.results.js?.shell==='native'&&apps.every(([app])=>report.results.js?.[app]?.stable&&report.comparisons[app]?.client?.frozenVsJs?.exact&&report.comparisons[app]?.frame?.frozenVsJs?.exact)&&!report.errors.length;
record();console.log(cell,JSON.stringify(report.comparisons));
for(const {s} of servers){s.closeAllConnections();s.close();}
if(!report.exactGate)process.exitCode=1;
