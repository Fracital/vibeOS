import {createServer} from 'node:http';
import {createServer as netServer} from 'node:net';
import {createReadStream,statSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,extname,join} from 'node:path';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
const [engine,dprArg]=process.argv.slice(2),dpr=Number(dprArg),width=1280,height=800;
const dir=resolve('.parity/block-rgba');mkdirSync(dir,{recursive:true});
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.ico':'image/x-icon'};
async function serve(root){
 const s=createServer((req,res)=>{try{
  const rel=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  let file=resolve(root,'.'+rel);if(!file.startsWith(root+'/')&&file!==root)throw Error('path');
  if(statSync(file).isDirectory())file=join(file,'index.html');
  const st=statSync(file);res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Content-Length':st.size,'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'credentialless','Cache-Control':'no-store'});createReadStream(file).pipe(res);
 }catch{res.writeHead(404);res.end();}});
 await new Promise(r=>s.listen(0,'127.0.0.1',r));return {url:'http://127.0.0.1:'+s.address().port+'/',close:()=>s.close()};
}
async function freePort(){const s=netServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));if(p===9357||p===4321)return freePort();return p;}
const ref=await serve('/home/dev/src/vibeos/.parity/ref-aefc3ef'),candidate=await serve(resolve(process.env.BLOCK_CANDIDATE_ROOT||'dist'));
let browser,tab;
const errors=[];
const expr='document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")';
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
const boot=async url=>{
 await tab.goto(url);const deadline=Date.now()+100000;for(;;){let ok=false;try{ok=await tab.eval(expr);}catch{}if(ok===true)break;if(Date.now()>deadline)throw Error('native desktop boot timeout: '+JSON.stringify(await tab.eval('({boot:document.querySelector("#vibeos-root")?.dataset,body:document.body.innerText.slice(-500)})')));await pause(250);}
};
const capture=async(name,url)=>{
 await boot(url);await tab.resize?.();
 const launch=await tab.eval(`(async()=>{const s=${frame};await s.ready;return s.spawn(${JSON.stringify(["xfce4-terminal","--disable-server","--title=Block parity","--geometry=40x10+20+100","--execute","/bin/sh","-c","echo parity-ready; sleep 180"])});})()`);
 console.log(name,'launch',JSON.stringify(launch));
 const wexpr='[...document.querySelectorAll(".vo-window")].find(w=>w.querySelector(".vo-title")?.textContent?.includes("Block parity")||w.textContent?.includes("Block parity"))';
 const deadline=Date.now()+40000;let bounds;
 while(Date.now()<deadline){bounds=await tab.eval('(()=>{const w='+wexpr+';const c=w?.querySelector(".vo-gtk-holder");if(!c)return null;const r=w.querySelector(".vo-titlebar").getBoundingClientRect();const b=w.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,bounds:[b.x,b.y,b.width,b.height]};})()');if(bounds)break;await pause(250);}
 if(!bounds)throw Error('terminal missing');
 await tab.resize?.();await pause(400);await tab.focus?.();await tab.click(bounds.x,bounds.y);await tab.resize?.();await pause(400);
 const since=Date.now();let shot,previous,stable=false,diagnostic;
 const cropEqual=(a,b)=>{if(!a||!b)return false;const x0=Math.round(bounds.bounds[0]*dpr),y0=Math.round(bounds.bounds[1]*dpr),x1=Math.round((bounds.bounds[0]+bounds.bounds[2])*dpr),y1=Math.round((bounds.bounds[1]+bounds.bounds[3])*dpr);if(a.width!==b.width||a.height!==b.height||x1>a.width||y1>a.height)return false;for(let y=y0;y<y1;y++)if(!a.data.subarray((y*a.width+x0)*4,(y*a.width+x1)*4).equals(b.data.subarray((y*b.width+x0)*4,(y*b.width+x1)*4)))return false;return true;};
 for(let i=0;i<20;i++){
  await pause(300);
  diagnostic=await tab.eval(`(()=>{const w=${wexpr};const f=document.querySelector("iframe.vo-native-session-frame");const e=document.activeElement;return {focus:e?.className,focusOwner:e?.closest(".vo-window")?.querySelector(".vo-window-title")?.textContent??null,ownerMatches:!!w?.contains(e),documentFocus:document.hasFocus(),active:w?.classList.contains("vo-active"),animations:document.getAnimations().length+(f?.contentDocument?.getAnimations().length??0),ratio:devicePixelRatio,viewport:[innerWidth,innerHeight]};})()`);
  if(diagnostic.ratio!==dpr||diagnostic.viewport[0]!==width||diagnostic.viewport[1]!==height){
   await tab.resize?.();previous=undefined;continue;
  }
  shot=await tab.shot();const current=decodePng(shot);
  if(current.width!==width*dpr||current.height!==height*dpr){await tab.resize?.();previous=undefined;continue;}
  if(!diagnostic.animations&&cropEqual(previous,current)){stable=true;break;}previous=current;
 }
 diagnostic.settleMs=Date.now()-since;diagnostic.stable=stable;diagnostic.strict=stable&&diagnostic.ratio===dpr&&diagnostic.viewport[0]===width&&diagnostic.viewport[1]===height&&diagnostic.ownerMatches&&diagnostic.documentFocus&&diagnostic.active&&diagnostic.animations===0;
 if(!shot)throw Error('no screenshot with requested viewport');
 writeFileSync(join(dir,engine+'-'+dpr+'-'+name+'.png'),shot);
 console.log(name,JSON.stringify({bounds,diagnostic}));
 return {image:decodePng(shot),bounds:bounds.bounds,diagnostic};
};
function diff(a,b){if(a.width!==b.width||a.height!==b.height)throw Error('dimensions');let pixels=0,channels=0,max=0;for(let i=0;i<a.data.length;i+=4){let changed=false;for(let j=0;j<4;j++){const delta=Math.abs(a.data[i+j]-b.data[i+j]);if(delta){channels++;changed=true;max=Math.max(max,delta);}}if(changed)pixels++;}return {width:a.width,height:a.height,pixels,channels,max,exact:pixels===0};}
const ffAdapter=browser=>{const {send,context}=browser;const resize=()=>send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});return {goto:async url=>{await send('browsingContext.activate',{context});await send('browsingContext.navigate',{context,url,wait:'complete'});await resize();},resize,focus:browser.focusContent,eval:browser.evaluate,shot:async()=>Buffer.from((await send('browsingContext.captureScreenshot',{context,origin:'viewport'})).data,'base64'),click:async(x,y)=>{await browser.move(x,y);await browser.press();await browser.release();},close:async()=>{}};};
try{
 const port=await freePort();
 if(engine==='chromium'){
 browser=await launchBrowser(port,'block-parity');const p=await openPage(browser.endpoint,{width,height});await p.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});tab={goto:p.goto,eval:p.eval,shot:p.screenshot,click:p.click,close:p.close,focus:()=>p.send('Page.bringToFront')};console.log(browser.version);
 }else{browser=await startFirefox({port,width,height,onError:e=>errors.push(e)});tab=ffAdapter(browser);}
 console.log('cell',engine,dpr);
 if(process.env.BLOCK_SMOKE_ONLY!=='1'){
 const a=await capture('ref',ref.url);
 if(engine==='firefox'){await browser.stop();browser=await startFirefox({port:await freePort(),width,height,onError:e=>errors.push(e)});tab=ffAdapter(browser);}
 const b=await capture('candidate',candidate.url);
 const result={engine,dpr,rgba:diff(a.image,b.image),refBounds:a.bounds,candidateBounds:b.bounds,refDiagnostic:a.diagnostic,candidateDiagnostic:b.diagnostic,errors};
 console.log('RGBA',JSON.stringify(result));writeFileSync(join(dir,engine+'-'+dpr+'.json'),JSON.stringify(result,null,2));
 if(!result.rgba.exact||!a.diagnostic.strict||!b.diagnostic.strict)process.exitCode=1;
 }else{await boot(candidate.url);}
 if(dpr===1&&process.env.BLOCK_SKIP_SMOKE!=='1'){
 const smoke=await tab.eval(`(async()=>{const s=${frame};const out=[];const run=async argv=>{try{const r=await s.spawnCapture(argv);const d=new TextDecoder();const result={argv,status:r.status,stdout:d.decode(r.stdout),stderr:d.decode(r.stderr)};out.push(result);return result;}catch(e){out.push({argv,error:String(e)});}};for(const name of ["lsblk","blkid","fdisk","sfdisk","losetup","mount","umount"])await run(["/usr/bin/"+name,"--version"]);await run(["/bin/node","-e",${JSON.stringify('require("node:fs").writeFileSync("/home/user/block-test.img",new Uint8Array(1048576))')}]);await run(["/usr/bin/losetup","-f","--show","/home/user/block-test.img"]);await run(["/usr/bin/lsblk","-b","-J"]);await run(["/bin/node","-e",${JSON.stringify('const f=require("node:fs");const fd=f.openSync("/dev/loop0","r+");f.writeSync(fd,Uint8Array.from([65,66,67,68]),0,4,0);f.fsyncSync(fd);f.closeSync(fd);console.log(Array.from(f.readFileSync("/home/user/block-test.img").slice(0,4)).join(","));')}]);await run(["/bin/busybox","head","-c","4","/dev/loop0"]);await run(["/bin/busybox","stat","/dev/loop0"]);await run(["/bin/cat","/proc/partitions"]);await run(["/bin/cat","/sys/block/loop0/size"]);out.push({snapshot:window.vibeosNativeHost.blockSnapshot()});await run(["/usr/bin/losetup","-d","/dev/loop0"]);return out;})()`);
 console.log('SMOKE',JSON.stringify(smoke));console.log('SMOKE_STATUS',JSON.stringify(smoke.filter(x=>x.argv).map(x=>({argv:x.argv.slice(0,2),status:x.status,error:x.error,stdout:x.stdout?.slice(0,100)}))));writeFileSync(join(dir,engine+(process.env.BLOCK_SMOKE_ONLY==='1'?'-native-head':'')+'-smoke.json'),JSON.stringify(smoke,null,2));
 const head=smoke.find(r=>r.argv?.[0]==='/bin/busybox'&&r.argv?.[1]==='head');
 const stat=smoke.find(r=>r.argv?.[0]==='/bin/busybox'&&r.argv?.[1]==='stat');
 const checks={head:head?.status===0&&head.stdout==='ABCD',stat:stat?.status===0&&/block special file/i.test(stat.stdout)&&/Device type:\s*7[,:]0/i.test(stat.stdout),commands:smoke.filter(r=>r.argv).every(r=>r.status===0)};
 console.log('ASSERTIONS',JSON.stringify(checks));if(!Object.values(checks).every(Boolean))process.exitCode=1;}
}catch(e){console.error(e.stack);process.exitCode=1;try{if(tab)writeFileSync(join(dir,engine+'-'+dpr+'-failure.png'),await tab.shot());}catch{}}
finally{await tab?.close();await (browser?.close?.()??browser?.stop?.());ref.close();candidate.close();}
