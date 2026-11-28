// Committed Appfinder foundation gate: exact same-master Notifyd-CONFIG only.
// Both protected builds use the same native runtime; baseline and foundation
// are independent HTTP origins and are opened in SERIAL browser sessions.
// Run ONLY through the coordinator slot browser. No other native apps enabled.
// Run via coordinator's browser slot and Xvfb 1600x1000 for headed Firefox.
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

import { cropPng, savePair } from '../src/vgtk/tests/pixel/diff.mjs';
const forbidden=['--warm-reference','--candidate-only','--popup-pair','--daemon-probe'];
assert(!process.argv.some(arg=>forbidden.includes(arg)),'all-app, candidate-only, popup and daemon modes are not valid Notifyd exact gates');
const engineFilter=process.argv.find(arg=>arg.startsWith('--engine='))?.slice(9);
const dprFilter=Number(process.argv.find(arg=>arg.startsWith('--dpr='))?.slice(6)||0);
assert(!engineFilter||['chromium','firefox'].includes(engineFilter));
assert(!dprFilter||[1,2].includes(dprFilter));
assert(!/^:10(?:\.|$)/.test(process.env.DISPLAY??''));
const out=resolve(process.env.NOTIFYD_CAPTURE_DIR??'.parity/appfinder-notifyd-exact');
const httpBase=Number(process.env.NOTIFYD_HTTP_BASE??4890);
assert(Number.isInteger(httpBase)&&httpBase>=1024&&httpBase<=65533,'HTTP port base');
await mkdir(out,{recursive:true});
const roots=[resolve(process.env.VIBEOS_REFERENCE??'.parity/appfinder-foundation-release-20261128/baseline-src/dist'),resolve(process.env.VIBEOS_CANDIDATE??'dist')];
assert(roots[0]!==roots[1],'baseline and candidate must use distinct protected builds');
for(const root of roots){for(const file of ['index.html','immutable-manifest.json','native/session.json'])await stat(join(root,file));}
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.data':'application/octet-stream','.ico':'image/x-icon'};
const servers=[];
for(const [index,root] of roots.entries()){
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
 await new Promise(resolve=>server.listen(httpBase+index,'127.0.0.1',resolve));servers.push(server);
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
 const url=origins[native?1:0]+'?native-notifyd-config=1&native-notifyd=0&native-all=0&native-thunar=0&native-mousepad=0&native-taskmanager=0&native-appfinder=0&native-terminal=0&native-xfdesktop=0&kernel=worker';
 await page.goto(url);
 if(engine==='firefox'){await pause(350);await page.scale(dpr);}
 await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true',90000);
 await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await poll('loader gone',()=>page.eval('!document.querySelector("#vo-loader")'),Boolean,90000);
 await poll('session ready',()=>page.eval(`(async()=>{const s=${session};if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`),Boolean,90000);
 const proof=await page.eval(`(()=>{const s=${session};const names=['xfce4-notifyd-config','xfce4-notifyd','thunar','mousepad','xfce4-taskmanager','xfce4-appfinder','xfce4-terminal','xfdesktop'];return names.map(p=>[p,!!s.replacesNative?.(p)]);})()`);
 assert.deepEqual(proof,[['xfce4-notifyd-config',true],['xfce4-notifyd',false],['thunar',false],['mousepad',false],['xfce4-taskmanager',false],['xfce4-appfinder',false],['xfce4-terminal',false],['xfdesktop',false]],'only Notifyd config native');
 if(engine==='firefox'){
  const {x,y}=await page.eval('({x:Math.round(window.mozInnerScreenX+innerWidth-30),y:Math.round(window.mozInnerScreenY+innerHeight/2)})');
  execFileSync('xdotool',['mousemove','--sync',String(x),String(y),'click','1']);
  await pause(250);assert.equal(await page.eval('document.hasFocus()'),true);
  if(await page.eval('innerWidth!==1024||innerHeight!==768||devicePixelRatio!=='+dpr))await page.scale(dpr);
 }
 assert.deepEqual(await page.eval('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})'),{w:1024,h:768,dpr});
 const checkedShot=async()=>{const png=await page.screenshot();assert.equal(png.readUInt32BE(16),1024*dpr,'PNG width');assert.equal(png.readUInt32BE(20),768*dpr,'PNG height');return png;};
 const setting=await page.eval(`(async()=>{const s=${session};const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);})()`);
 assert.equal(setting.code,0,'xsettings setup must succeed');
 await pause(1500);
 const launch=await page.eval(`(async()=>{const s=${session};return await s.launchNative(["xfce4-notifyd-config"]);})()`);
 console.log('launch',launch);
 const boundsExpression=`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Notifications');const c=w?.querySelector('.xfce-notifyd-config');if(!c||!c.getClientRects().length)return null;const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backingWidth:c.width??null,backingHeight:c.height??null};})()`;
 const bounds=await poll('settings bounds',()=>page.eval(boundsExpression),r=>r&&r.width>100&&r.height>100,45000);
 await page.click(bounds.x+bounds.width/2,bounds.y-14);await pause(500);await poll('loader gone',()=>page.eval('!document.querySelector("#vo-loader")'));
 const images={}, allocations={};
 const pages=['Applications','Log','General','Appearance'];
 for(const name of pages){
   const point=await page.eval(`(()=>{const b=[...document.querySelectorAll('.xfce-notifyd-config #stack_switcher button')].find(e=>e.textContent.trim()===${JSON.stringify(name)});if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
   assert.ok(point,'tab '+name);await page.click(point.x,point.y);
   await pause(750);
   await poll('visible '+name,()=>page.eval(`(()=>{const e=document.querySelector('.xfce-notifyd-config #${name.toLowerCase()}');return !!e&&!e.hasAttribute('data-vgtk-inactive');})()`));
   if(name==='Log')await poll('log loading settled',()=>page.eval(`!document.querySelector('.xfce-notifyd-config #log')?.textContent.includes('Loading more log entries...')`),Boolean,120000);
   // The icons are async ThemeEngine requests. A pending or still decoding
   // image is a readiness failure, NOT an acceptable pixel difference.
   await poll('Help/Close icons fully decoded',()=>page.eval(`(()=>{const imgs=[...document.querySelectorAll('.xfce-notifyd-config #help_btn img,.xfce-notifyd-config #close_btn img')];return imgs.length===2&&imgs.every(i=>i.complete&&i.naturalWidth>0&&i.naturalHeight>0&&i.dataset.vgtkForceSize!=='pending');})()`),Boolean,120000);
   let shot,last=null,stable=0,settled=false;
   for(let attempt=0;attempt<40;attempt++){
    await pause(350);
    shot=await checkedShot();
    const current=cropPng(shot,bounds,dpr);
    stable=last&&last.equals(current.data)?stable+1:0;
    last=current.data;
    if(stable>=2){settled=true;break;}
   }
   assert.ok(settled,`${engine} DPR${dpr} ${name} ${native?'candidate':'baseline'} client never settled`);
   allocations[name.toLowerCase()]=await page.eval(`(()=>{const page=document.querySelector('.xfce-notifyd-config #${name.toLowerCase()}');return [page,...page.querySelectorAll('.g-scrolledwindow,.g-label,.g-switch,.g-spinbutton,.g-combobox,.g-scale,.g-button,#log_viewer_box')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {id:e.id,cls:e.className,text:e.textContent.slice(0,100),x:r.x,y:r.y,width:r.width,height:r.height,display:s.display,gridArea:s.gridArea};});})()`);
   await writeFile(join(out,engine+'-'+dpr+'-'+(native?'candidate':'reference')+'-'+name.toLowerCase()+'-desktop.png'),shot);
   images[name.toLowerCase()]=cropPng(shot,bounds,dpr);
 }
 // The Chromium DPR2 close is polled for longer, not waived.
 const close=await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Notifications');const e=w?.querySelector('.vo-window-close,.vo-titlebar-close');const r=e?.getBoundingClientRect();return r?{x:r.x+r.width/2,y:r.y+r.height/2}:null;})()`);
 assert.ok(close,'real Notifyd titlebar close');
 await page.click(close.x,close.y);
 await poll('Notifyd config window close',()=>page.eval(`![...document.querySelectorAll('.vo-window')].some(w=>w.querySelector('.vo-window-title')?.textContent==='Notifications'&&w.getClientRects().length)`),Boolean,engine==='chromium'&&dpr===2?120000:45000);
 return {bounds,images,launch,allocations,closed:true,proof};
}
// One browser profile at a time. Reference and candidate run serially,
// never overlapping two ~15GB Chromium headless shells on a no-swap devbox.
const reports=[];
try{
 for(const [engine,launch] of [['chromium',chromium],['firefox',firefox]]){
  if(engineFilter&&engineFilter!==engine)continue;
  for(const dpr of dprFilter?[dprFilter]:[1,2]){
   const cell=(engine==='chromium'?'C':'F')+dpr;
   const report={engine,dpr,cell,pages:{},stateExact:{}};
   reports.push(report);
   const images=[];
   for(const side of [false,true]){
    // A FRESH browser per side, in SERIAL order, never two live Chromium.
    const browser=await launch(await port());
    try{
     await browser.page.scale(dpr);
     const r=await capture(browser.page,engine,dpr,side);
     images.push(r.images);
     report[side?'candidate':'baseline']={bounds:r.bounds,launch:r.launch,allocations:r.allocations,closed:r.closed,proof:r.proof};
     console.log('PASS',cell,side?'candidate':'baseline','native Notifyd-config 4 pages');
    }finally{await browser.close();}
   }
   const a=report.baseline,b=report.candidate;
   report.boundsExact=isDeepStrictEqual(a.bounds,b.bounds);
   report.proofExact=isDeepStrictEqual(a.proof,b.proof);
   report.lifecycleExact=a.launch===true&&b.launch===true&&a.closed&&b.closed;
   for(const name of ['applications','log','general','appearance']){
    report.stateExact[name]=isDeepStrictEqual(a.allocations[name],b.allocations[name]);
    report.pages[name]=await savePair(join(out,cell+'-'+name),images[0][name],images[1][name]);
   }
   report.exact=report.boundsExact&&report.proofExact&&report.lifecycleExact&&Object.values(report.stateExact).every(Boolean)&&Object.values(report.pages).every(p=>p.identical);
   await writeFile(join(out,'summary.json'),JSON.stringify(reports,null,2)+'\n');
   console.log(cell,'exact',report.exact,'pixels',JSON.stringify(Object.fromEntries(Object.entries(report.pages).map(([p,r])=>[p,r.differingPixels]))),'bounds',report.boundsExact,'states',JSON.stringify(report.stateExact));
   assert.ok(report.exact,cell+' Notifyd-CONFIG ONLY exact regression failed');
  }
 }
}finally{
 for(const server of servers)await new Promise(resolve=>server.close(resolve));
 await writeFile(join(out,'summary.json'),JSON.stringify(reports,null,2)+'\n');
}
assert.equal(reports.length,(engineFilter?1:2)*(dprFilter?1:2),'missing browser/scale cells');
assert.ok(reports.every(r=>r.exact),'at least one Notifyd-config cell failed');
console.log('PASS Notifyd-config-only exact baseline vs appfinder foundation; '+reports.length*4+' page pairs');
