// Isolated details fixture and read-only wasm reference capture.
// Not a parity gate. Run under slot browser with xvfb-run -a.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createServer as netServer} from 'node:net';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile,stat} from 'node:fs/promises';
import {resolve,join,extname,sep} from 'node:path';
import {launchBrowser,openPage,pause} from '../../../../tooling/cdp-browser.mjs';
const out=resolve('.parity/thunar-candidate'),results=join(out,'results');
const reference=resolve('dist');
const referenceImages='/home/dev/src/vibeos/.claude/worktrees/port-thunar/.parity/thunar-details/results';
const {cropPng,savePair}=await import('../../../vgtk/tests/pixel/diff.mjs');
const {decodePng}=await import('../../../../tooling/cdp-browser.mjs');
await mkdir(results,{recursive:true});
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.data':'application/octet-stream','.ico':'image/x-icon'};
const server=createServer(async(req,res)=>{
 for(const [key,value] of Object.entries({'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'}))res.setHeader(key,value);
 try {
  const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  const base=path.startsWith('/compiled/')?out:reference;
  const file=path==='/details-fixture.html'?resolve('src/xfce/thunar/tests/details-fixture.html'):resolve(base,'.'+path);
  if(path!=='/details-fixture.html'&&file!==base&&!file.startsWith(base+sep))throw Error('invalid path');
  let found;
  for(const candidate of [file,file+'.js',join(file,'index.html'),join(file,'index.js')]){
   try{if((await stat(candidate)).isFile()){found=candidate;break}}catch{}
  }
  if(!found)throw Error('not found '+path);
  res.setHeader('Content-Type',mime[extname(found)]??'application/octet-stream');
  res.end(await readFile(found));
 }catch(error){res.statusCode=404;res.end(String(error))}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port+'/';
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
		return {version:session.capabilities?.browserVersion??'unknown',page:{
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1024,height:768},devicePixelRatio:dpr});},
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
const outcomes=[];
try{
 for(const engine of ['chromium','firefox']){
  if(process.env.THUNAR_BROWSER&&process.env.THUNAR_BROWSER!==engine)continue;
  const browser=await (engine==='chromium'?chromium:firefox)(await port());
  try{
   for(const dpr of [1,2]){
    if(process.env.THUNAR_DPR&&Number(process.env.THUNAR_DPR)!==dpr)continue;
    const result={engine,dpr,version:browser.version};outcomes.push(result);
    try{
     const page=browser.page;
     await page.scale(dpr);await page.goto(origin+'?native-thunar=1&kernel=worker');
     await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true',60000);
     await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
     await poll('native session',()=>page.eval('(async()=>{const s='+session+';if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()'),Boolean,60000);
     result.config=await page.eval('(async()=>{const s='+session+';const results=[];for(const [c,p,t,v] of [["xsettings",["","Vibeos","RenderAtScreenResolution"].join("/"),"bool","true"],["thunar","/"+"default-view","string","ThunarDetailsView"],["thunar","/"+"last-view","string","ThunarDetailsView"]]){const r=await s.xfconfQuery(["-c",c,"-p",p]);results.push(await s.xfconfQuery(["-c",c,"-p",p,...(r.code===0?[]:["-n","-t",t]),"-s",v]));}return results;})()');
     assert.ok(result.config.every(r=>r.code===0),'xfconf settings');
     await pause(800);
     result.launch=await page.eval('(async()=>{const s='+session+';return await s.launchNative(["thunar"])})()');
     assert.equal(result.launch,true);
     const probe=()=>{const root=document.querySelector('.vo-window .thunar');if(!root)return null;const r=root.getBoundingClientRect();const rows=[...root.querySelectorAll('tr')].map(x=>x.textContent);return {x:r.x,y:r.y,width:r.width,height:r.height,rows,text:root.textContent,location:root.querySelector('input')?.value,dpr:devicePixelRatio,images:[...root.querySelectorAll('img')].map(e=>({complete:e.complete,loaded:e.naturalWidth>0,src:!!e.getAttribute('src')}))}};
     await poll('Thunar detail rows',()=>page.eval('('+probe.toString()+')()'),v=>v?.location?.includes('/home/')&&v.rows.some(row=>row.includes('Documents')),45000);
     await poll('startup loader removed',()=>page.eval('!document.getElementById("vo-loader")'),Boolean,50000);
     await poll('unoccluded Thunar window',()=>page.eval('(()=>{const r=document.querySelector(".vo-window .thunar");if(!r)return false;const b=r.getBoundingClientRect();return r.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})()'),Boolean,5000);
     await pause(200);
     const geometry=await page.eval('('+probe.toString()+')()');result.geometry=geometry;
     const screenshot=await page.screenshot();
     await writeFile(join(results,engine+'-'+dpr+'x-screen.png'),screenshot);
     const candidate=cropPng(screenshot,geometry,dpr);
     const reference=decodePng(await readFile(join(referenceImages,engine+'-'+dpr+'x-wasm-thunar.png')));
     result.diff=await savePair(join(results,engine+'-'+dpr+'x-window'),reference,candidate);
     console.log(engine,dpr,JSON.stringify(result.diff));
    }catch(error){result.error=String(error.stack??error);console.error(result.error);try{result.diagnostic=await browser.page.eval('({body:document.body.innerText.slice(-4000),frames:[...document.querySelectorAll("iframe")].map(f=>({src:f.src,body:f.contentDocument?.body?.innerText.slice(-2000)}))})');await writeFile(join(results,engine+'-'+dpr+'x-error.png'),await browser.page.screenshot())}catch{}}
    if(browser.page.console)result.console=browser.page.console;if(browser.page.errors)result.jsErrors=browser.page.errors;
    await writeFile(join(results,'summary.json'),JSON.stringify(outcomes,null,2));
   }
  }finally{await browser.close()}
 }
}finally{server.close();await writeFile(join(results,'summary.json'),JSON.stringify(outcomes,null,2))}
assert.ok(outcomes.length&&outcomes.every(r=>r.diff&&!r.error),'candidate capture incomplete');
