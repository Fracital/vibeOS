// Run with coordinator approval, through slot browser, against a PRIVATE site.
// Each engine uses one scratch browser and two DPRs. Exact pixel mismatch is a
// failed gate, but all four pairs are captured before reporting failure.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { openPage, pause, chromePath } from '../../../tooling/cdp-browser.mjs';
import { cropPng, encodePng } from '../../vgtk/tests/pixel/diff.mjs';

assert.ok(process.env.DISPLAY && process.env.DISPLAY !== ':10', 'Use a private xvfb-run display');
const baseline=process.env.VIBEOS_PANEL_BASELINE??'/home/dev/src/vibeos/.parity/ref-aefc3ef';
const out=resolve('.parity/panel-reference'), site=baseline, results=join(out,'results');
await mkdir(results,{recursive:true});
const provenance={baselineCommit:'aefc3ef',reference:baseline,manifest:JSON.parse(await readFile(join(baseline,'immutable-manifest.json'),'utf8'))};
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.data':'application/octet-stream','.ico':'image/x-icon'};
const server=createServer(async(req,res)=>{
	res.setHeader('Cross-Origin-Opener-Policy','same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
	res.setHeader('Cross-Origin-Resource-Policy','same-origin');
	res.setHeader('Cache-Control','no-store');
	try {
		const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
		let file=resolve(site,'.'+path);
		if(file!==site&&!file.startsWith(site+sep))throw Error('invalid path');
		let found;
		for(const candidate of [file, file+'.js', join(file,'index.html'), join(file,'index.js')]){
			try{if((await stat(candidate)).isFile()){found=candidate;break;}}catch{}
		}
		if(!found)throw Error('not found '+path);
		res.setHeader('Content-Type',mime[extname(found)]??'application/octet-stream');
		res.end(await readFile(found));
	}catch(error){res.statusCode=404;res.end(String(error));}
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
			async move(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x,y,duration:0}]}]});},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1280,height:800},devicePixelRatio:dpr});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const profile=await mkdtemp(join(out,'chrome-'));
	const child=spawn(chromePath,['--remote-debugging-port='+debugPort,'--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--enable-unsafe-swiftshader','--window-size=1280,800','about:blank'],{stdio:'ignore'});
	const endpoint='http://127.0.0.1:'+debugPort;
	const close=async()=>{if(child.exitCode===null&&child.signalCode===null){const done=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([done,pause(2000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}}await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});};
	let version;
	try{for(let i=0;i<100&&!version;i++){try{version=await(await fetch(endpoint+'/json/version')).json();}catch{await pause(100);}}assert.ok(version,'Chromium CDP connection');}catch(error){await close();throw error;}
	const browser={endpoint,version:version.Browser,close};
	const page=await openPage(browser.endpoint,{width:1280,height:800});
	page.move=(x,y)=>page.mouse('mouseMoved',x,y,'none',0);
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false});
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';

async function capture(page,engine,dpr,version){
	await page.scale(dpr);await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true',45000);
	await page.eval('(()=>{window.dispatchEvent(new Event("resize"));document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click();return true})()');
	await poll('native session and WM',()=>page.eval('(async()=>{const s='+session+';if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()'),Boolean,45000);
	await page.eval('(()=>{window.dispatchEvent(new Event("resize"));return true})()');
	const setting=await page.eval("(async()=>{const s="+session+";const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);})()");
	assert.equal(setting.code,0);assert.equal(await page.eval('devicePixelRatio'),dpr);
	await poll('native shell takeover',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell'),v=>v==='native',45000);
	const list=String.raw`(()=>[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].map(c=>{const r=c.getBoundingClientRect();return {id:c.surface?.id,x:r.x,y:r.y,width:r.width,height:r.height,backingWidth:c.width,backingHeight:c.height,visible:!!c.getClientRects().length}}))()`;
	const top=await poll('painted top panel',()=>page.eval(list),a=>a?.some(r=>r.visible&&r.y===0&&r.width>640&&r.backingWidth===Math.round(r.width*dpr)),45000);
	console.log(engine,dpr,'top',JSON.stringify(top));
	await page.move(640,799);
	await pause(1300);
	const bounds=await poll('both default panels',()=>page.eval(list),a=>a?.some(r=>r.visible&&r.y===0&&r.width>640)&&a?.some(r=>r.visible&&r.y>400&&r.y+r.height<=800&&r.height>=20&&r.backingWidth===Math.round(r.width*dpr)),15000);
	const panels=[bounds.find(r=>r.visible&&r.y===0&&r.width>640),bounds.find(r=>r.visible&&r.y>400&&r.y+r.height<=800&&r.height>=20&&r.backingWidth===Math.round(r.width*dpr))];
	const prefix=join(results,engine+'-'+dpr+'x');
	const screenshot=await page.screenshot();
	await writeFile(prefix+'-desktop.png',screenshot);
	for(let i=0;i<panels.length;i++){
		const r=panels[i];
		assert.equal(r.backingHeight,Math.round(r.height*dpr));
		await writeFile(prefix+'-panel-'+(i+1)+'.png',encodePng(cropPng(screenshot,r,dpr)));
	}
	const config=await page.eval("(async()=>{const s="+session+";return await s.xfconfQuery(['-c','xfce4-panel','-l','-v']);})()");
	const record={engine,dpr,version,provenance,panels,config};
	await writeFile(prefix+'.json',JSON.stringify(record,null,2));
	console.log(engine,dpr,'captured both panels',JSON.stringify(panels));
	return record;
}
const outcomes=[];
try{
	for(const engine of (process.env.PANEL_REFERENCE_ENGINE?[process.env.PANEL_REFERENCE_ENGINE]:['chromium','firefox'])){
		const browser=await (engine==='chromium'?chromium:firefox)(await port());
		try{
			for(const dpr of (process.env.PANEL_REFERENCE_DPR?[Number(process.env.PANEL_REFERENCE_DPR)]:[1,2])){
				try{outcomes.push(await capture(browser.page,engine,dpr,browser.version));}
				catch(error){
					const diagnostic=await browser.page.eval(`(async()=>{const f=document.querySelector('iframe.vo-native-session-frame')?.contentWindow,s=f?.vibeosSession;return {root:{...document.querySelector('#vibeos-root')?.dataset},processes:await s?.processes(),lines:s?.lines?.slice(-100),toplevels:f?.vibeosDaemon?JSON.parse(f.vibeosDaemon.UTF8ToString(f.vibeosDaemon._broadway_wasm_toplevels_json())):null,canvases:[...document.querySelectorAll('canvas')].map(c=>({className:c.className,dataset:{...c.dataset},width:c.width,height:c.height}))};})()`).catch(e=>({error:String(e)}));
					await writeFile(join(results,engine+'-'+dpr+'x-failure.json'),JSON.stringify(diagnostic,null,2));
					try{await writeFile(join(results,engine+'-'+dpr+'x-failure.png'),await browser.page.screenshot());}catch{}
					outcomes.push({engine,dpr,error:String(error.stack??error),diagnostic});console.error(error);
				}
			}
		}finally{await browser.close();}
	}
}finally{
	server.close();
	await writeFile(join(results,'summary.json'),JSON.stringify(outcomes,null,2));
}
assert.ok(outcomes.length>0&&outcomes.every(r=>r.panels),'Reference capture incomplete');
