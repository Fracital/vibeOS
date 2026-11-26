// Real settings session capture, not a pass unless every exact RGBA comparison succeeds.
// Run via coordinator's browser slot and Xvfb 1600x1000 for headed Firefox.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';

import { cropPng, savePair } from '../../../vgtk/tests/pixel/diff.mjs';
const warmReference=process.argv.includes('--warm-reference');
const candidateOnly=process.argv.includes('--candidate-only');
const popupOnly=warmReference||process.argv.includes('--popup-pair');
const probeOnly=process.argv.includes('--daemon-probe');
const allPages=process.argv.includes('--all-pages');
const engineFilter=process.argv.find(arg=>arg.startsWith('--engine='))?.slice(9);
const dprFilter=Number(process.argv.find(arg=>arg.startsWith('--dpr='))?.slice(6)||0);
const out=resolve(process.env.NOTIFYD_CAPTURE_DIR??(probeOnly?'.parity/notifyd-daemon-probe':allPages?'.parity/notifyd-settings-all-pages':'.parity/notifyd-session-pixel'));
await mkdir(out,{recursive:true});
const roots=[resolve(process.env.VIBEOS_REFERENCE??'/home/dev/src/vibeos/.parity/ref-aefc3ef'),resolve(process.env.VIBEOS_CANDIDATE??'dist')];
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.data':'application/octet-stream','.ico':'image/x-icon'};
const servers=[];
for(const root of roots){
 const server=createServer(async(req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Cache-Control','no-store');
  try{
   const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
   let file=resolve(root,'.'+path);
   if(file!==root&&!file.startsWith(root+sep))throw Error('bad path');
   if((await stat(file)).isDirectory())file=join(file,'index.html');
   res.setHeader('Content-Type',mime[file.slice(file.lastIndexOf('.'))]??'application/octet-stream');
   res.end(await readFile(file));
  }catch(error){res.statusCode=404;res.end(String(error));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);
}
const origins=servers.map(s=>'http://127.0.0.1:'+s.address().port+'/');
async function port() {
	const s=netServer();
	await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
	const p=s.address().port;await new Promise(resolve=>s.close(resolve));
	if(p===9357||p===4321)return port();
	return p;
}
async function firefox(debugPort) {
	const profile=await mkdtemp(join(out,'firefox-'));
	const child=spawn(process.env.VIBEOS_FIREFOX??'firefox',['--no-remote','--profile',profile,'--remote-debugging-port',String(debugPort),'about:blank'],{stdio:'ignore'});
	let socket;
	const cleanup=async()=>{
		socket?.close();
		if(child.exitCode===null&&child.signalCode===null){const done=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([done,pause(2000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}}
		await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
	};
	try {
		for(let i=0;i<150;i++){
			try{
				const ws=new WebSocket('ws://127.0.0.1:'+debugPort+'/session');
				await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
				socket=ws;break;
			}catch{await pause(150);}
		}
		assert.ok(socket,'Firefox BiDi connection');
		let id=0;const pending=new Map();
		socket.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);});
		const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});socket.send(JSON.stringify({id:n,method,params}));});
		const session=await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');const context=contexts[0].context;
		await send('browsingContext.activate',{context});
		let windowId;
		for(let i=0;i<50&&!windowId;i++){
			try{windowId=execFileSync('xdotool',['search','--onlyvisible','--pid',String(child.pid)],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split('\n')[0];}catch{}
			if(!windowId)await pause(200);
		}
		assert.ok(windowId,'headed Firefox window on private Xvfb');
		execFileSync('xdotool',['windowfocus','--sync',windowId]);
		return {version:session.capabilities?.browserVersion??'unknown',page:{
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});await send('browsingContext.activate',{context});},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1024,height:768},devicePixelRatio:dpr});},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
            async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const browser=await launchBrowser(debugPort,'vgtk-pixel');
	const page=await openPage(browser.endpoint,{width:1024,height:768});
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1024,height:768,deviceScaleFactor:dpr,mobile:false});
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}

const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
async function capture(page,engine,dpr,native){
 const url=origins[native?1:0]+(native?'?native-notifyd-config=1&kernel=worker'+(probeOnly||popupOnly?'&native-notifyd=1':''):'');
 await page.goto(url);
 if(engine==='firefox'){await pause(350);await page.scale(dpr);}
 await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true',90000);
 await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await poll('loader gone',()=>page.eval('!document.querySelector("#vo-loader")'),Boolean,90000);
 await poll('session ready',()=>page.eval(`(async()=>{const s=${session};if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`),Boolean,90000);
 if(engine==='firefox'){
  const {x,y}=await page.eval('({x:Math.round(window.mozInnerScreenX+innerWidth-30),y:Math.round(window.mozInnerScreenY+innerHeight/2)})');
  execFileSync('xdotool',['mousemove','--sync',String(x),String(y),'click','1']);
  await pause(250);assert.equal(await page.eval('document.hasFocus()'),true);
  if(await page.eval('innerWidth!==1024||innerHeight!==768||devicePixelRatio!=='+dpr))await page.scale(dpr);
 }
 assert.deepEqual(await page.eval('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})'),{w:1024,h:768,dpr});
 const checkedShot=async()=>{const png=await page.screenshot();assert.equal(png.readUInt32BE(16),1024*dpr,'PNG width');assert.equal(png.readUInt32BE(20),768*dpr,'PNG height');return png;};
 if(probeOnly){
  const report=await page.eval(`(async()=>{const s=${session};const procs=s.processes().filter(p=>p.name==='xfce4-notifyd'||p.argv[0]?.endsWith('/xfce4-notifyd'));const status=await Promise.all(procs.map(p=>s.kernel.readProc('read','/proc/'+p.pid+'/status',p.pid).then(bytes=>new TextDecoder().decode(bytes)))).catch(()=>null);return {procs,status,services:s.services,replaces:s.replacesNative('xfce4-notifyd')};})()`);
  console.log(engine,'daemon startup',JSON.stringify(report));
  assert.equal(report.replaces,true);
  assert.equal(report.procs.length,1);
  assert.equal(report.procs[0].runtime,'js');
  assert.match(report.status?.[0]??'',/^VibeosRuntime:\s*js$/m);
  assert.equal(report.services.notifyd,undefined,'no WASM daemon started');
  const settings=await page.eval(`(async()=>{const s=${session};const result=[];for(const [p,t,v] of [['/notification-log','bool','true'],['/log-level','string','always']]){const current=await s.xfconfQuery(['-c','xfce4-notifyd','-p',p]);result.push(await s.xfconfQuery(['-c','xfce4-notifyd','-p',p,...(current.code===0?[]:['-n','-t',t]),'-s',v]));}return result;})()`);
  assert.ok(settings.every(s=>s.code===0),JSON.stringify(settings));
  await pause(1000);
  const sent=await page.eval(`(async()=>{const s=${session};return await s.run(['notify-send','-t','0','Native notifyd probe','Guest D-Bus round trip']);})()`);
  assert.equal(sent.code,0,JSON.stringify(sent));
  const bubble=await poll('native notification popup',()=>page.eval(`(()=>{const e=[...document.querySelectorAll('.xfce-notifyd-bubble')].find(e=>e.textContent.includes('Native notifyd probe'));if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,text:e.textContent};})()`));
  await writeFile(join(out,engine+'-bubble.png'),await page.screenshot());
  const launch=await page.eval(`(async()=>{const s=${session};return await s.launchNative(['xfce4-notifyd-config']);})()`);
  assert.equal(launch,true);
  const history=await poll('native log query',()=>page.eval(`[...document.querySelectorAll('.xfce-notifyd-config [data-entry-id]')].find(e=>e.textContent.includes('Native notifyd probe'))?.textContent`));
  return {report,sent,bubble,history};
 }
 const setting=await page.eval(`(async()=>{const s=${session};const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);})()`);
 if(popupOnly){
  const surfaces=async()=>page.eval(`[...document.querySelectorAll('canvas.vo-gtk-surface,.xfce-notifyd-bubble')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible').map(e=>{const r=e.getBoundingClientRect();return {id:e.surface?.id??e.parentElement?.dataset.wmMount??e.id,cls:e.className,gtkTemp:e.dataset.gtkTemp??null,x:r.x,y:r.y,width:r.width,height:r.height,backingWidth:e.width??null,backingHeight:e.height??null,opacity:getComputedStyle(e).opacity,left:e.style.left,top:e.style.top};})`);
  let restart=null;
  if(warmReference&&!native){
   const procs=()=>page.eval(`(${session}).processes().filter(p=>p.name==='xfce4-notifyd'||p.argv[0]?.endsWith('/xfce4-notifyd'))`);
   const old=await procs();assert.equal(old.length,1,'restart only the reference notifyd');
   await page.eval(`(${session}).kill(${old[0].pid},15)`);
   await poll('old notifyd exit',procs,p=>p.length===0,15000);
   const pid=await page.eval(`(${session}).spawn(['/usr/bin/xfce4-notifyd']).pid`);
   await poll('replacement notifyd',procs,p=>p.length===1&&p[0].pid===pid,15000);
   restart={oldPid:old[0].pid,newPid:pid};
   await pause(1500);
  }
  await pause(750);
  const before=await surfaces();
  const sent=await page.eval(`(async()=>{const s=${session};return await s.run(['notify-send','-t','0','Placement probe','Same body']);})()`);
  assert.equal(sent.code,0,JSON.stringify(sent));
  const findNew=async()=>{const current=await surfaces();return current.filter(e=>e.width>30&&e.height>20&&!before.some(b=>b.id===e.id&&b.cls===e.cls));};
  const first=await poll('new notification surface',findNew,v=>v.length>0,15000);
  await pause(1200);
  const settled=await findNew();
  const shot=await checkedShot();
  await writeFile(join(out,engine+'-'+dpr+'-'+(native?'candidate':'reference')+'-popup-desktop.png'),shot);
  assert.equal(settled.length,1,JSON.stringify({before,first,settled}));
  const bounds=settled[0];
  const visibleRect={x:Math.max(0,bounds.x),y:Math.max(0,bounds.y),width:Math.max(0,Math.min(1024,bounds.x+bounds.width)-Math.max(0,bounds.x)),height:Math.max(0,Math.min(768,bounds.y+bounds.height)-Math.max(0,bounds.y))};
  const fits=bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=1024&&bounds.y+bounds.height<=768;
  const geometry={bounds,first,settled,restart,visibleRect,fits,rightGap:1024-(bounds.x+bounds.width),topGap:bounds.y};
  await writeFile(join(out,engine+'-'+dpr+'-'+(native?'candidate':'reference')+'-placement.json'),JSON.stringify(geometry,null,2)+'\n');
  console.log(engine,dpr,native?'candidate':'reference','placement',JSON.stringify(geometry));
  return {bounds,images:fits?{popup:cropPng(shot,bounds,dpr)}:{},launch:sent,first,settled,geometry};
 }
 console.log(engine,dpr,native?'candidate':'reference','ready',JSON.stringify(setting));
 await pause(1500);
 const launch=await page.eval(`(async()=>{const s=${session};return ${native?'await s.launchNative(["xfce4-notifyd-config"])':'s.spawn(["xfce4-notifyd-config"]).pid'};})()`);
 console.log('launch',launch);
 const boundsExpression=`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Notifications');const c=w?.querySelector(${JSON.stringify(native?'.xfce-notifyd-config':'.vo-gtk-holder canvas')});if(!c||!c.getClientRects().length)return null;const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backingWidth:c.width??null,backingHeight:c.height??null};})()`;
 const bounds=await poll('settings bounds',()=>page.eval(boundsExpression),r=>r&&r.width>100&&r.height>100,45000);
 if(!native){assert.equal(bounds.backingWidth,Math.round(bounds.width*dpr),'reference backing width');assert.equal(bounds.backingHeight,Math.round(bounds.height*dpr),'reference backing height');}
 await page.click(bounds.x+bounds.width/2,bounds.y-14);await pause(500);await poll('loader gone',()=>page.eval('!document.querySelector("#vo-loader")'));
 const images={}, allocations={};
 const pages=allPages?[['Applications',60],['Log',181],['General',-181],['Appearance',-61]]:[['General',-181]];
 for(const [name,offset] of pages){
   const point=native?await page.eval(`(()=>{const b=[...document.querySelectorAll('.xfce-notifyd-config #stack_switcher button')].find(e=>e.textContent.trim()===${JSON.stringify(name)});if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`):{x:bounds.x+bounds.width/2+offset,y:bounds.y+49};
   assert.ok(point,'tab '+name);await page.click(point.x,point.y);
   await pause(750);
   if(native){
    await poll('visible '+name,()=>page.eval(`(()=>{const e=document.querySelector('.xfce-notifyd-config #${name.toLowerCase()}');return !!e&&!e.hasAttribute('data-vgtk-inactive');})()`));
    allocations[name.toLowerCase()]=await page.eval(`(()=>{const page=document.querySelector('.xfce-notifyd-config #${name.toLowerCase()}');return [page,...page.querySelectorAll('.g-scrolledwindow,.g-label,.g-switch,.g-spinbutton,.g-combobox,.g-scale,.g-button,#log_viewer_box')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {id:e.id,cls:e.className,text:e.textContent.slice(0,100),x:r.x,y:r.y,width:r.width,height:r.height,display:s.display,gridArea:s.gridArea};});})()`);
   }
   const shot=await checkedShot();
   await writeFile(join(out,engine+'-'+dpr+'-'+(native?'candidate':'reference')+'-'+name.toLowerCase()+'-desktop.png'),shot);
   images[name.toLowerCase()]=cropPng(shot,bounds,dpr);
 }
 return {bounds,images,launch,allocations};
}
const reports=[];
try{
 for(const [engine,launch] of [['chromium',chromium],['firefox',firefox]]){
  if(engineFilter&&engineFilter!==engine)continue;
  for(const dpr of (probeOnly?[1]:dprFilter?[dprFilter]:[1,2])){
   // Fresh browser per scale. Set the viewport before any guest session
   // exists; the Firefox BiDi resize of a live session can hang.
   const browser=await launch(await port());
   try{
    await browser.page.scale(dpr);
    if(probeOnly){
     try{const result=await capture(browser.page,engine,1,true);reports.push({engine,...result});console.log(JSON.stringify(reports.at(-1)));}
     catch(error){reports.push({engine,error:String(error.stack??error)});console.error(engine,error);}
     continue;
    }
    const report={engine,dpr,version:browser.version};reports.push(report);
    const images=[];
    for(const native of warmReference?[false]:candidateOnly?[true]:[false,true]){
     try{const r=await capture(browser.page,engine,dpr,native);images.push(r.images);report[native?'candidate':'reference']={bounds:r.bounds,launch:r.launch,allocations:r.allocations,first:r.first,settled:r.settled,geometry:r.geometry};}
     catch(error){images.push(null);report[native?'candidateError':'referenceError']=String(error.stack??error);console.error(engine,dpr,native,error);if(browser.page.console)console.error(browser.page.console.slice(-30).join('\n'));try{await writeFile(join(out,engine+'-'+dpr+'-'+(native?'candidate':'reference')+'-error.png'),await browser.page.screenshot());}catch{}}
    }
    if(images.length===2&&images.every(Boolean))for(const name of Object.keys(images[0]).filter(name=>images[1][name]))report[name]=await savePair(join(out,engine+'-'+dpr+'-'+name),images[0][name],images[1][name]);
    console.log(JSON.stringify(report));
    await writeFile(join(out,'summary.json'),JSON.stringify(reports,null,2));
   }finally{await browser.close();}
  }
 }

}finally{for(const server of servers)server.close();await writeFile(join(out,'summary.json'),JSON.stringify(reports,null,2));}
if(warmReference)assert.ok(reports.length===(engineFilter?1:2)*(dprFilter?1:2)&&reports.every(r=>r.reference?.geometry?.fits),'warmed reference popup absent or outside viewport');
else if(candidateOnly)assert.ok(reports.length===(engineFilter?1:2)*(dprFilter?1:2)&&reports.every(r=>r.candidate&&!r.candidateError),'candidate capture incomplete');
else if(probeOnly)assert.ok(reports.length===(engineFilter?1:2)&&reports.every(r=>!r.error),'daemon probe incomplete or failed');
else assert.ok(reports.length===(engineFilter?1:2)*(dprFilter?1:2)&&reports.every(r=>(popupOnly?['popup']:allPages?['general','appearance','applications','log']:['general']).every(name=>r[name]?.identical)&&r.reference.bounds.x===r.candidate.bounds.x&&r.reference.bounds.y===r.candidate.bounds.y),'exact settings gate incomplete or failed');
