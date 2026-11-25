// Behavior gate against actual d8f6bd5 guest session assets copied privately.
// Coordinate file is derived from the first real Broadway screenshot; never
// guesses at a click. No production native-settings adapter claimed here.
// Run only with lil xan approval, slot browser and xvfb-run -a.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage, chromePath, pause } from '../../../../tooling/cdp-browser.mjs';
const out=resolve('.parity/appearance-reference'), site=join(out,'www');
await mkdir(out,{recursive:true});
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.json':'application/json','.data':'application/octet-stream','.css':'text/css'};
const server=createServer(async(req,res)=>{
	try {
		const p=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
		const f=resolve(site,'.'+p);
		if(!f.startsWith(site+sep)&&f!==site) throw Error('invalid path');
		let found;
		for(const name of [f,f+'.js',join(f,'index.html'),join(f,'index.js')]){
			try{if((await stat(name)).isFile()){found=name;break;}}catch{}
		}
		if(!found)throw Error('not found '+p);
		if(found===join(f,'index.js')&&f!==found){res.writeHead(302,{Location:p.replace(/\/$/,'')+'/index.js'}).end();return;}
		res.writeHead(200,{'Content-Type':mime[extname(found)]??'application/octet-stream','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'credentialless','Cache-Control':'no-store'});
		res.end(await readFile(found));
	}catch(e){res.writeHead(404).end(String(e));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port+'/';
async function freePort(){
	const s=netServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p===9357||p===4321?freePort():p;
}
async function poll(label,fn,accept=Boolean,timeout=90000){
	const end=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(e){last=String(e);}await pause(250);}while(Date.now()<end);
	throw Error(label+': '+JSON.stringify(last));
}
async function browser(engine){
	const profile=await mkdtemp(join(out,engine+'-')), port=await freePort();
	const child=spawn(engine==='chromium'?chromePath:'firefox',engine==='chromium'?
		['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--no-proxy-server','--user-data-dir='+profile,'--remote-debugging-port='+port,'about:blank']:
		['--no-remote','--profile',profile,'--remote-debugging-port',String(port),'about:blank'],{stdio:'ignore'});
	let socket,page;
	async function close(){
		await page?.close?.().catch(()=>{});socket?.close();
		if(child.exitCode===null&&child.signalCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await Promise.race([done,pause(3000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}}
		await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
	}
	try{
		if(engine==='chromium'){
			await poll('CDP',async()=>await(await fetch('http://127.0.0.1:'+port+'/json/version')).json(),Boolean,15000);
			page=await openPage('http://127.0.0.1:'+port,{width:1024,height:768});
			return {page,close};
		}
		for(let i=0;i<120;i++){
			try{const ws=new WebSocket('ws://127.0.0.1:'+port+'/session');await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});socket=ws;break;}catch{await pause(150);}
		}
		assert.ok(socket,'Firefox BiDi connection');
		let id=0;const pending=new Map();
		socket.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);});
		const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});socket.send(JSON.stringify({id:n,method,params}));});
		await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');const context=contexts[0].context;
		await send('browsingContext.setViewport',{context,viewport:{width:1024,height:768},devicePixelRatio:1});
		page={
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async screenshot(file){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});const png=Buffer.from(data,'base64');if(file)await writeFile(file,png);return png;},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y)},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
		};
		return {page,close};
	}catch(error){await close();throw error;}
}
const get=(page,c,p)=>page.eval('window.vibeosSession.xfconfQuery('+JSON.stringify(['-c',c,'-p',p])+')');
async function set(page,c,p,value,type='string'){
	const existing=await get(page,c,p);
	const args=['-c',c,'-p',p,...(existing.code===0?[]:['-n','-t',type]),'-s',String(value)];
	const r=await page.eval('window.vibeosSession.xfconfQuery('+JSON.stringify(args)+')');
	assert.equal(r.code,0,JSON.stringify(r));
}
async function expect(page,c,p,v){return poll(c+p,async()=>{const r=await get(page,c,p);return r.code===0?r.stdout.trim():null;},s=>s===v,15000);}
async function refWindow(page,title){
	return poll(title,()=>page.eval('JSON.parse(window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json())).find(w=>w.visible&&w.title==='+JSON.stringify(title)+')'));
}
async function reference(page,engine){
	await page.goto(url+'?fresh=1');
	await poll('session',()=>page.eval('(async()=>{if(!window.vibeosSession)return false;await window.vibeosSession.ready;return true;})()'));
	const original=await get(page,'xsettings','/Xfce/SyncThemes');
	assert.ok(original.code!==0||original.stdout.trim()==='false','default off '+JSON.stringify(original));
	await set(page,'xsettings','/Net/ThemeName','Adwaita');
	await set(page,'xfwm4','/general/theme','Light');
	await page.eval('window.vibeosSession.spawn(["xfce4-appearance-settings"]).pid');
	const w=await refWindow(page,'Appearance');
	await pause(1000);
	await page.screenshot(join(out,engine+'-wasm-initial.png'));
	console.log(engine,'reference geometry',JSON.stringify(w),'default switch',JSON.stringify(original));
	const coords=JSON.parse(await readFile(fileURLToPath(new URL('./appearance-reference-coords.json',import.meta.url)),'utf8'));
	const click=async name=>{const [x,y]=coords[name];await page.click(w.x+x,w.y+y);await pause(350);};
	await click('arc');
	await expect(page,'xsettings','/Net/ThemeName','Arc');
	await expect(page,'xfwm4','/general/theme','Light');
	await click('sync');
	await expect(page,'xsettings','/Xfce/SyncThemes','true');
	await expect(page,'xfwm4','/general/theme','Arc');
	await click('arcDarker');
	await expect(page,'xsettings','/Net/ThemeName','Arc-Darker');
	await expect(page,'xfwm4','/general/theme','Arc-Darker');
	await page.screenshot(join(out,engine+'-wasm-on.png'));
	await click('sync');
	await expect(page,'xsettings','/Xfce/SyncThemes','false');
	await expect(page,'xfwm4','/general/theme','Default');
	await set(page,'xfwm4','/general/theme','Light');
	await click('arcAfter');
	await expect(page,'xsettings','/Net/ThemeName','Arc');
	await expect(page,'xfwm4','/general/theme','Light');
	await page.screenshot(join(out,engine+'-wasm-off.png'));
	await click('link');
	await poll('xfwm4-settings spawn',()=>page.eval('window.vibeosSession.processes().some(p=>p.name==="xfwm4-settings")'),Boolean,20000);
	console.log(engine,'wasm switch off/on, matching, off reset, link passed');
}
async function candidate(page,engine){
	// Candidate is loaded into the same isolated session page and uses the
	// real guest daemon via xfconf-query, not a stand-in settings database.
	await page.goto(url+'?fresh=1');
	await poll('candidate session',()=>page.eval('(async()=>{if(!window.vibeosSession)return false;await window.vibeosSession.ready;return true;})()'));
	await set(page,'xsettings','/Net/ThemeName','Adwaita');
	await set(page,'xfwm4','/general/theme','Light');
	await page.eval('(async()=>{await (await import("/candidate.mjs")).mount();return true;})()');
	const click=async name=>{
		const pt=await page.eval('window.appearanceCandidate.point('+JSON.stringify(name)+')');
		assert.ok(pt,'candidate control '+name);
		await page.click(pt.x,pt.y);await page.eval('window.appearanceCandidate.idle()');
	};
	await click('Arc');await expect(page,'xsettings','/Net/ThemeName','Arc');await expect(page,'xfwm4','/general/theme','Light');
	await click('sync');await expect(page,'xsettings','/Xfce/SyncThemes','true');await expect(page,'xfwm4','/general/theme','Arc');
	await click('Arc-Darker');await expect(page,'xsettings','/Net/ThemeName','Arc-Darker');await expect(page,'xfwm4','/general/theme','Arc-Darker');
	await page.screenshot(join(out,engine+'-native-on.png'));
	await click('sync');await expect(page,'xsettings','/Xfce/SyncThemes','false');await expect(page,'xfwm4','/general/theme','Default');
	await set(page,'xfwm4','/general/theme','Light');
	await click('Arc');await expect(page,'xsettings','/Net/ThemeName','Arc');await expect(page,'xfwm4','/general/theme','Light');
	await page.screenshot(join(out,engine+'-native-off.png'));
	await click('link');
	await poll('candidate link spawns guest xfwm4-settings',()=>page.eval('window.vibeosSession.processes().some(p=>p.name==="xfwm4-settings")'),Boolean,20000);
	console.log(engine,'isolated vgtk candidate off/on and link passed against real daemon');
}
const outcomes=[];
try{
	for(const engine of ['chromium','firefox']){
		if(process.env.SETTINGS_BROWSER&&process.env.SETTINGS_BROWSER!==engine)continue;
		const b=await browser(engine);
		try{
			if(process.env.SETTINGS_PART!=='candidate'){await reference(b.page,engine);outcomes.push({engine,reference:'pass'});}
			if(process.env.SETTINGS_PART!=='reference'){await candidate(b.page,engine);outcomes.push({engine,candidate:'pass'});}
		}catch(error){
			console.error(engine,String(error.stack??error));await b.page.screenshot(join(out,engine+'-failure.png')).catch(()=>{});
			outcomes.push({engine,error:String(error)});
		}finally{await b.close();}
	}
}finally{server.close();await writeFile(join(out,'behavior-results.json'),JSON.stringify(outcomes,null,2));}
assert.ok(outcomes.length&&outcomes.every(x=>!x.error),'Appearance behavior gate failed');
