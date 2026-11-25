// Coordinator approval required; run via slot browser.
// Isolated widget/input test, not wasm pixel parity.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { homedir } from 'node:os';
import { openPage, pause } from '../../../tooling/cdp-browser.mjs';

const out = resolve('.parity/panel-browser');
const compiled = resolve('.parity/panel-models-all');
await mkdir(out,{recursive:true});
const server = createServer(async (request,response) => {
	try {
		const path = new URL(request.url,'http://localhost').pathname;
		if (path === '/') {
			response.setHeader('content-type','text/html');
			response.end(await readFile('src/xfce/panel/panel-browser.html'));
			return;
		}
		if (!path.startsWith('/compiled/')) throw Error('invalid path');
		const file = resolve(compiled,path.slice('/compiled/'.length));
		if (!file.startsWith(compiled+sep)) throw Error('invalid path');
		let found;
		for (const candidate of [file,file+'.js',join(file,'index.js')]) {
			try { if ((await stat(candidate)).isFile()) { found=candidate; break; } } catch {}
		}
		if (!found) throw Error('module not found: '+path);
		response.setHeader('content-type','text/javascript');
		response.end(await readFile(found));
	} catch (error) {
		response.statusCode=404; response.end(String(error));
	}
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
async function freePort(){
	const s=netServer();
	await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
	const p=s.address().port;
	await new Promise(resolve=>s.close(resolve));
	return p===9357||p===4321?freePort():p;
}
async function cleanup(child,profile){
	if(child.exitCode===null&&child.signalCode===null){
		const done=new Promise(resolve=>child.once('exit',resolve));
		child.kill('SIGTERM');
		await Promise.race([done,pause(2000)]);
		if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}
	}
	await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
async function chromium(){
	const p=await freePort(),profile=await mkdtemp(join(out,'chromium-'));
	const child=spawn(process.env.VIBEOS_CHROME??join(homedir(),'.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),[
		'--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--no-proxy-server','--no-zygote',
		'--user-data-dir='+profile,'--remote-debugging-port='+p,'about:blank',
	],{stdio:'ignore'});
	const endpoint='http://127.0.0.1:'+p;
	try {
		for(let i=0;i<100;i++){
			try{if((await fetch(endpoint+'/json/version')).ok)break;}catch{}
			await pause(100);
		}
		const page=await openPage(endpoint,{width:800,height:600});
		return {
			eval:expression=>page.eval(expression),
			goto:url=>page.goto(url),
			click:(x,y)=>page.click(x,y),
			drag:async(x,y,x2,y2)=>{
				await page.mouse('mouseMoved',x,y,'none',0);
				await page.mouse('mousePressed',x,y);
				for(let i=1;i<=20;i++){
					await page.mouse('mouseMoved',x+(x2-x)*i/20,y+(y2-y)*i/20);
					await pause(70);
				}
				await page.mouse('mouseReleased',x2,y2);
			},
			close:async()=>{try{await page.close();}finally{await cleanup(child,profile);}},
		};
	}catch(error){await cleanup(child,profile);throw error;}
}
async function firefox(){
	const p=await freePort(),profile=await mkdtemp(join(out,'firefox-'));
	const child=spawn(process.env.VIBEOS_FIREFOX??'firefox',['--headless','--no-remote','--profile',profile,'--remote-debugging-port',String(p),'about:blank'],{stdio:'ignore'});
	let ws;
	try{
		for(let i=0;i<100;i++){
			try{
				const candidate=new WebSocket('ws://127.0.0.1:'+p+'/session');
				await new Promise((resolve,reject)=>{candidate.addEventListener('open',resolve,{once:true});candidate.addEventListener('error',reject,{once:true});});
				ws=candidate;break;
			}catch{await pause(150);}
		}
		assert.ok(ws,'Firefox BiDi connection');
		let id=0;const pending=new Map();
		ws.addEventListener('message',({data})=>{const m=JSON.parse(data),r=pending.get(m.id);if(!r)return;pending.delete(m.id);clearTimeout(r.timer);if(m.type==='error')r.reject(Error(JSON.stringify(m)));else r.resolve(m.result);});
		const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>reject(Error('BiDi timeout '+method)),10000)});ws.send(JSON.stringify({id:n,method,params}));});
		await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');
		const context=contexts[0].context;
		await send('browsingContext.setViewport',{context,viewport:{width:800,height:600},devicePixelRatio:1});
		const pointer=actions=>send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions}]});
		const move=(x,y)=>({type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0});
		return {
			async eval(expression){const r=await send('script.evaluate',{expression:'JSON.stringify('+expression+')',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			goto:url=>send('browsingContext.navigate',{context,url,wait:'complete'}),
			click:(x,y)=>pointer([move(x,y),{type:'pointerDown',button:0},{type:'pointerUp',button:0}]),
			drag:async(x,y,x2,y2)=>{
				await pointer([move(x,y),{type:'pointerDown',button:0}]);
				for(let i=1;i<=20;i++){await pointer([move(x+(x2-x)*i/20,y+(y2-y)*i/20)]);await pause(70);}
				await pointer([{type:'pointerUp',button:0}]);
			},
			close:async()=>{try{await send('session.end');}finally{ws.close();await cleanup(child,profile);}},
		};
	}catch(error){ws?.close();await cleanup(child,profile);throw error;}
}
const point=selector=>'(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()';
async function run(name,launch){
	const page=await launch();
	try{
		await page.goto(origin);
		for(let i=0;i<100;i++){if(await page.eval('!!window.panelFixture'))break;await pause(100);}
		assert.equal(await page.eval('!!window.panelFixture'),true,'fixture loaded');
		assert.equal(await page.eval('panelFixture.struts.get("native-panel-1").edge'),'top');
		assert.equal(await page.eval('document.querySelectorAll("[data-dock]").length'),1);
		const menu=await page.eval(point('#applicationmenu-button'));
		await page.click(menu.x,menu.y);
		assert.equal(await page.eval('!![...document.querySelectorAll(".g-menuitem")].find(n=>n.textContent==="Demo application" && n.getClientRects().length)'),true,'cached menu popup');
		const entry=await page.eval(point('.g-menuitem'));
		await page.click(entry.x,entry.y);
		assert.equal(await page.eval('panelFixture.messages.some(m=>m.type==="plugin-event"&&m.payload.value==="demo.desktop")'),true);
		const show=await page.eval(point('#showdesktop-button'));
		await page.click(show.x,show.y);
		assert.equal(await page.eval('panelFixture.messages.some(m=>m.type==="plugin-event"&&m.payload.event==="toggled"&&m.payload.value===true)'),true);
		const handle=await page.eval(point('.panel-handle'));
		await page.drag(handle.x,handle.y,handle.x,599);
		const result=await page.eval('({strut:panelFixture.struts.get("native-panel-1"),messages:panelFixture.messages.filter(m=>m.type==="position")})');
		assert.equal(result.strut?.edge,'bottom',JSON.stringify(result));
		assert.equal(result.messages.length,1,'single position persistence on release');
		assert.match(result.messages[0].payload.value,/^p=10;/);
		assert.equal(await page.eval('document.querySelectorAll("[data-dock]").length'),1,'same dock remains alive');
		console.log(name+': 9/9 behavioral checks passed');
	}finally{await page.close();}
}
try{
	for(const [name,launch] of [['Chromium',chromium],['Firefox',firefox]]){
		if(!process.env.PANEL_BROWSER||process.env.PANEL_BROWSER===name)await run(name,launch);
	}
}finally{server.close();}
