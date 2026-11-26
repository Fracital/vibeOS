// Isolated config fixture: not a session or pixel parity pass.
// Run via coordinator's browser slot and Xvfb 1600x1000 for headed Firefox.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';

const out=resolve('.parity/notifyd-browser'), compiled=join(out,'compiled');
await mkdir(out,{recursive:true});
const server=createServer(async(req,res)=>{
 try {
  const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(path==='/'){res.setHeader('Content-Type','text/html');res.end(await readFile('src/xfce/notifyd/tests/config-browser.html'));return;}
  if(!path.startsWith('/compiled/'))throw Error('unknown path');
  const file=resolve(compiled,path.slice('/compiled/'.length));
  if(!file.startsWith(compiled+sep))throw Error('invalid path');
  for(const candidate of [file,file+'.js',join(file,'index.js')]){
   if(!(await stat(candidate).catch(()=>null))?.isFile())continue;
   res.setHeader('Content-Type','text/javascript');res.end(await readFile(candidate));return;
  }
  throw Error('missing module '+path);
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
const engineFilter=process.argv.find(arg=>arg.startsWith('--engine='))?.slice(9);
const dprFilter=Number(process.argv.find(arg=>arg.startsWith('--dpr='))?.slice(6)||0);
const results=[];
try{
 for(const [name,launch] of [['Chromium',chromium],['Firefox',firefox]]){
  if(engineFilter&&name.toLowerCase()!==engineFilter)continue;
  const browser=await launch(await port());
  try{
   for(const dpr of dprFilter?[dprFilter]:[1,2]){
    await browser.page.scale(dpr);
    await browser.page.goto(origin);
    if(name==='Firefox'){
     const {x,y}=await browser.page.eval('({x:Math.round(window.mozInnerScreenX+innerWidth-30),y:Math.round(window.mozInnerScreenY+innerHeight/2)})');
     execFileSync('xdotool',['mousemove','--sync',String(x),String(y),'click','1']);
     await pause(250);
     assert.equal(await browser.page.eval('document.hasFocus()'),true,'headed Firefox content focus');
    }
    await browser.page.eval('window.configStart=true');
    const result=await poll(name+' fixture',()=>browser.page.eval('window.configResult'));
    results.push({name,dpr,...result});
    console.log(name,dpr,JSON.stringify(result));
    assert.equal(result.dpr,dpr);
    if(result.error) process.exitCode=1;
    if(name==='Firefox'&&!result.focus) process.exitCode=1;
   }
  }finally{await browser.close();}
 }
}finally{server.close();await writeFile(join(out,'config-results.json'),JSON.stringify(results,null,2));}

assert.equal(results.length,(engineFilter?1:2)*(dprFilter?1:2),'config fixture matrix incomplete');
