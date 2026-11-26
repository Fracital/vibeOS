import assert from 'node:assert/strict';
import {spawn,execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {startFirefox} from '../xfwm-firefox-bidi.mjs';
const origin='http://127.0.0.1:4601/xfwm-compositor-oracle.html';
const browserName=process.env.VIBEOS_WM_BROWSER??'chromium';
const port=browserName==='firefox'?9764:9763;
const dir='.parity/compositor';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const width=1280,height=800;
let browser,profile,ws,ff;
let id=0,pending=new Map();
const send=(method,params={})=>new Promise((resolve,reject)=>{
 const key=++id;const timer=setTimeout(()=>{pending.delete(key);reject(Error(method+' timeout'));},30000);
 pending.set(key,{resolve,reject,timer});ws.send(JSON.stringify({id:key,method,params}));
});
let evaluate,shot,viewport,navigate;
const compare=(ref,actual,crop,label)=>{
 const a=join(dir,label+'-reference-crop.png'),b=join(dir,label+'-browser-crop.png');
 for(const [src,dst] of [[ref,a],[actual,b]])execFileSync('convert',[src,'-crop',crop,'+repage','-alpha','on','PNG32:'+dst]);
 const result=spawnSync('compare',['-metric','AE',a,b,join(dir,label+'-diff.png')],{encoding:'utf8'});
 const pixels=Number(result.stderr.trim());
 if(!Number.isFinite(pixels))throw Error(result.stderr);
 console.log(label,'different pixels',pixels);
 return pixels;
};
try{
 if(browserName==='firefox'){
  ff=await startFirefox({port,width,height,onError:e=>console.error('page',e)});
  evaluate=ff.evaluate;
  viewport=dpr=>ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width,height},devicePixelRatio:dpr});
  navigate=()=>ff.send('browsingContext.navigate',{context:ff.context,url:origin,wait:'complete'});
  shot=async file=>{const {data}=await ff.send('browsingContext.captureScreenshot',{context:ff.context,origin:'viewport'});writeFileSync(file,Buffer.from(data,'base64'));};
  await ff.send('browsingContext.activate',{context:ff.context});
 }else{
  profile=mkdtempSync('/tmp/xfwm-compositor-c-');
  browser=spawn(join(homedir(),'.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),['--headless=new','--remote-debugging-port='+port,'--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-timer-throttling','--disable-renderer-backgrounding','about:blank'],{stdio:'ignore'});
  let tab;
  for(let i=0;i<100&&!tab;i++){try{tab=await (await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();}catch{}if(!tab)await pause(200);}
  assert.ok(tab?.webSocketDebuggerUrl);
  ws=new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});
  ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result);};
  await send('Page.enable');await send('Runtime.enable');
  evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
  viewport=dpr=>send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
  navigate=()=>send('Page.navigate',{url:origin});
  shot=async file=>{const {data}=await send('Page.captureScreenshot',{format:'png'});writeFileSync(file,Buffer.from(data,'base64'));};
 }
 let total=0;
 for(const dpr of [1,2]){
  await viewport(dpr);await navigate();
  for(let i=0;i<50;i++){if(await evaluate('typeof drawOracle==="function"'))break;await pause(100);}
  const state=await evaluate('drawOracle()');assert.equal(state.dpr,dpr);console.log(JSON.stringify({dpr:state.dpr,rect:state.rect}));
  await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await pause(200);
  const file=join(dir,`browser-${browserName}-${dpr}x.png`);await shot(file);
  const crop=`${400*dpr+60}x${240*dpr+60}+${200*dpr-30}+${180*dpr-30}`;
  for(const kind of ['frame','popup','dock'])total+=compare(join(dir,`reference-${kind}-${dpr}x.png`),file,crop,`${browserName}-${kind}-${dpr}x`);
 }
 console.log('Total differing pixels',total);
 if(total)process.exitCode=1;
}finally{
 if(ff)await ff.stop();
 if(ws)ws.close();
 if(browser&&browser.exitCode==null&&browser.signalCode==null){const exited=new Promise(r=>browser.once('exit',r));browser.kill('SIGTERM');await exited;}
 if(profile)rmSync(profile,{recursive:true,force:true});
}
