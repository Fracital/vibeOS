// Diagnostic only: compare live registered native GTK client corner paint
// against the frozen reference capture. No app-specific production offsets.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {gunzipSync} from 'node:zlib';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
const root=resolve(process.env.WM_CORNER_SITE??'../port-terminal/.parity/registered-1711/dist');
const reference=resolve(process.env.WM_CORNER_REF??'../port-terminal/.parity/full-port-reference/final-captures');
const out=process.env.WM_CORNER_OUT??'.parity/wm-followup/corner';
mkdirSync(out,{recursive:true});
const server=createServer((req,res)=>{
 let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
 if(!file.startsWith(root+'/')&&file!==root){res.writeHead(403).end();return}
 if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
 if(!existsSync(file)){res.writeHead(404).end();return}
 const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf'};
 res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(file)]||'application/octet-stream'});createReadStream(file).pipe(res);
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port+'/?kernel=c&native-terminal=1';
let browser,firefox,page;
const wait=async(expr,label,timeout=90000)=>{const end=Date.now()+timeout;let v;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(100)}throw Error(label+': '+JSON.stringify(v))};
const geometry=`(()=>{const e=document.querySelector('.vo-window[data-app-id="native-terminal"]');const r=e?.getBoundingClientRect(),c=e?.querySelector('.vo-window-content')?.getBoundingClientRect();return r&&c&&e.querySelector('[data-native-port="terminal"]')&&{x:r.x,y:r.y,w:r.width,h:r.height,cx:c.x,cy:c.y,cw:c.width,ch:c.height}})()`;
const variants={
 stackFilter:'.vo-window-content>[data-native-port] .g-stack{filter:opacity(1)!important}',
 scrollFilter:'.vo-window-content>[data-native-port] .g-scrolledwindow{filter:opacity(1)!important}',
 notebookFilter:'.vo-window-content>[data-native-port] .g-notebook{filter:opacity(1)!important}',
 contentFilter:'.vo-window-content:has(>[data-native-port]){filter:opacity(1)!important}',
 willChange:'.vo-window-content>[data-native-port]{will-change:opacity!important}',
 outerWillChange:'.vo-window-content:has(>[data-native-port]){will-change:opacity!important}',
 baseline:'',
 outerHidden:'.vo-window-content:has(>[data-native-port]){overflow:hidden!important}',
 isolate:'.vo-window-content>[data-native-port]{isolation:isolate!important}',
 outerHiddenIsolate:'.vo-window-content:has(>[data-native-port]){overflow:hidden!important}.vo-window-content>[data-native-port]{isolation:isolate!important}',
 holder:'.vo-window-content:has(>[data-native-port]){overflow:hidden!important}.vo-window-content>[data-native-port]{position:absolute!important;inset:0!important;overflow:hidden!important;isolation:isolate!important}',
 layer:'.vo-window-content>[data-native-port]{transform:translateZ(0)!important}',
 holderLayer:'.vo-window-content:has(>[data-native-port]){overflow:hidden!important}.vo-window-content>[data-native-port]{position:absolute!important;inset:0!important;overflow:hidden!important;isolation:isolate!important;transform:translateZ(0)!important}',
 filter:'.vo-window-content>[data-native-port]{filter:opacity(1)!important}',
 mask:'.vo-window-content>[data-native-port]{mask-image:linear-gradient(black,black)!important}',
 clip:'.vo-window-content>[data-native-port]{clip-path:inset(0)!important}',
 roundedClip:'.vo-window-content:has(>[data-native-port]){border-radius:0!important;clip-path:inset(0 round 0 0 9px 9px)!important}',
 transparentRoot:'.vo-window-content>[data-native-port]{background:transparent!important}',
 transparentWindows:'.vo-window-content>[data-native-port],.vo-window-content>[data-native-port]>.g-window{background:transparent!important}',
};
const counts=(png,r,raw,dpr)=>{
 const W=r.w*dpr,H=r.h*dpr,x=r.x*dpr,y=r.y*dpr;
 let right=0,left=0,frame=0,menu=0;
 for(let j=0;j<H;j++)for(let i=0;i<W;i++){
  const a=((y+j)*png.width+x+i)*4,b=(j*W+i)*4;
  if(!png.data.subarray(a,a+4).equals(raw.subarray(b,b+4))){
   frame++;if(j>=30*dpr&&j<55*dpr)menu++;
   if(j>=H-12*dpr){if(i<12*dpr)left++;else if(i>=W-12*dpr)right++;}
  }
 }
 return {left,right,frame,menu};
};
try{
 if(ff){firefox=await startFirefox({port:9786,width:1280,height:850,onError:console.error});page={eval:firefox.evaluate,resize:dpr=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:1280,height:850},devicePixelRatio:dpr}),goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'}),shot:async()=>Buffer.from((await firefox.send('browsingContext.captureScreenshot',{context:firefox.context})).data,'base64'),click:async(x,y)=>{await firefox.move(x,y);await firefox.press();await firefox.release()}}}
 else{browser=await launchBrowser(9785,'wm-corner-paint');const p=await openPage(browser.endpoint);page={...p,resize:dpr=>p.send('Emulation.setDeviceMetricsOverride',{width:1280,height:850,deviceScaleFactor:dpr,mobile:false}),shot:p.screenshot}}
 for(const dpr of (process.env.WM_CORNER_DPR?[Number(process.env.WM_CORNER_DPR)]:[1,2])){
  await page.resize(dpr);await page.goto(url);
  await wait('document.querySelector("#vibeos-root")?.dataset.booted==="true"','boot');
  await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await wait('window.vibeosNativeShell?.state()==="native"','native shell');
  if(ff)await firefox.focusContent();else await page.send('Page.bringToFront');
  await page.resize(dpr);assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,850,dpr]);
  // Use the real registered native session launcher; this tests paint, not menu dispatch.
  assert.equal(await page.eval('(async()=>await document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession.launchNative(["xfce4-terminal"]))()'),true);
  const r=await wait(`(()=>{const r=${geometry};return r&&r.x===234&&r.y===169&&r.w===813&&r.h===513?r:null})()`,'registered terminal final geometry');
  await page.click(r.cx+25,r.cy+50);await pause(750);
  const stack=await page.eval(`(()=>{const e=document.querySelector('.vo-window[data-app-id="native-terminal"]');return [...e.querySelectorAll('*')].filter(n=>{const r=n.getBoundingClientRect();return r.right>=1046&&r.bottom>=681&&r.width&&r.height}).map(n=>{const s=getComputedStyle(n);return {class:n.className,background:s.backgroundColor,overflow:s.overflow,borderRadius:s.borderRadius,isolation:s.isolation,position:s.position,transform:s.transform,opacity:s.opacity,clip:s.clipPath}})})()`);
  const raw=gunzipSync(readFileSync(resolve(reference,engine+'-'+dpr+'-reference-prompt-frame.rgba.gz')));
  const results={};
  for(const [name,css] of Object.entries(variants).filter(([name])=>!process.env.WM_CORNER_VARIANTS||process.env.WM_CORNER_VARIANTS.split(',').includes(name))){
   await page.eval(`(()=>{document.getElementById('corner-diagnostic')?.remove();const s=document.createElement('style');s.id='corner-diagnostic';s.textContent=${JSON.stringify(css)};document.head.append(s);return true})()`);
   await pause(250);
   assert.deepEqual(await page.eval(geometry),r,name+' geometry');
   const png=await page.shot();const decoded=decodePng(png);assert.deepEqual([decoded.width,decoded.height],[1280*dpr,850*dpr]);
   results[name]=counts(decoded,r,raw,dpr);
   writeFileSync(out+'/'+engine+'-'+dpr+'-'+name+'.png',png);
   console.log(engine,dpr,name,JSON.stringify(results[name]));
  }
  writeFileSync(out+'/'+engine+'-'+dpr+'.json',JSON.stringify({engine,dpr,r,stack,results},null,2)+'\n');
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}server.closeAllConnections();server.close()}
