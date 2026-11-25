// Real-session Desktop settings pixel capture. Frozen production reference,
// real launch paths only; no fixture, replay, injection, scaling or tolerance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { launchBrowser, openPage, pause, decodePng } from '../../../tooling/cdp-browser.mjs';
import { focusFirefoxWindow,focusFirefoxContent } from '/home/dev/src/vibeos/tooling/firefox-x11-focus.mjs';
import { cropPng, encodePng, compareExact } from '../../vgtk/tests/pixel/diff.mjs';

const mode=process.env.XFDESKTOP_MODE??'reference';
assert.ok(['reference','candidate','compare'].includes(mode),'XFDESKTOP_MODE');
const reference='/home/dev/src/vibeos/.parity/ref-aefc3ef';
const site=resolve(mode==='candidate'?(process.env.XFDESKTOP_CANDIDATE_DIR??'missing-candidate'):reference);
const out=resolve(process.env.XFDESKTOP_RESULTS??'.parity/xfdesktop-settings-pixels');
await mkdir(out,{recursive:true});
const provenance={reference:'ref-aefc3ef',site,mode,nativeBase:mode==='compare'?null:JSON.parse(await readFile(join(site,'native/session.json'),'utf8')).base};
const matrix=['chromium','firefox'].flatMap(engine=>[1,2].map(dpr=>({engine,dpr})))
	.filter(({engine,dpr})=>(!process.env.XFDESKTOP_BROWSER||engine===process.env.XFDESKTOP_BROWSER.toLowerCase())&&(!process.env.XFDESKTOP_DPR||dpr===Number(process.env.XFDESKTOP_DPR)));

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
		res.setHeader('Content-Length',(await stat(found)).size);
		createReadStream(found).on('error',()=>res.destroy()).pipe(res);
	}catch(error){res.statusCode=404;res.end(String(error));}
});
if(mode!=='compare')await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=mode==='compare'?'':('http://127.0.0.1:'+server.address().port+'/?native-xfdesktop-settings='+(mode==='candidate'?'1':'0'));
async function port() {
	const s=netServer();
	await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
	const p=s.address().port;await new Promise(resolve=>s.close(resolve));
	if(p===9357||p===4321)return port();
	return p;
}
async function firefox(debugPort) {
	const profile=await mkdtemp(join(out,'firefox-'));
	await writeFile(join(profile,'user.js'),'user_pref("permissions.default.persistent-storage", 1);\n');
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
		await focusFirefoxWindow(child.pid);
		return {version:session.capabilities?.browserVersion??'unknown',page:{
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1280,height:800},devicePixelRatio:dpr});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
			async wheel(x,y,deltaY){await send('input.performActions',{context,actions:[{type:'wheel',id:'wheel',actions:[{type:'scroll',x:Math.round(x),y:Math.round(y),deltaX:0,deltaY:Math.round(deltaY),duration:100,origin:'viewport'}]}]});},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0,origin:'viewport'},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const browser=await launchBrowser(debugPort,'xfdesktop-settings-pixels');
	const page=await openPage(browser.endpoint,{width:1280,height:800});
	page.wheel=(x,y,deltaY)=>page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY});
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false});
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
const tabs=['Background','Menus','Desktop Icons','File/Launcher Icons','Keyboard Shortcuts'];
const windowState=page=>page.eval(`(()=>{
	const w=[...document.querySelectorAll('.vo-window')].filter(w=>w.querySelector('.vo-window-title')?.textContent?.trim()==='Desktop'&&!w.hidden).at(-1);
	if(!w)return null;
	const surface=w.querySelector('canvas.vo-gtk-surface')??w.querySelector('.vo-gtk-holder canvas');
	const root=w.querySelector('[data-native-port="xfdesktop-settings"]');
	const r=w.getBoundingClientRect(),c=(surface??root)?.getBoundingClientRect();
	if(!c||c.width<100||c.height<100)return null;
	return {frame:{x:r.x,y:r.y,width:r.width,height:r.height},content:{x:c.x,y:c.y,width:c.width,height:c.height},wasm:!!surface,native:!!root,
		backing:surface?[surface.width,surface.height]:null,program:w.dataset.gtkProgram??null,
		visible:w.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
})()`);
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
const call=(page,code)=>page.eval('(async()=>{const s='+session+';return await ('+code+')(s);})()');
async function collect(browser,engine,dpr){
	const page=browser.page;
	await page.scale(dpr);await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native session',()=>page.eval(`(async()=>{const s=${session};if(!s)return false;await s.ready;return window.vibeosNativeShell?.state();})()`),v=>v==='native',120000);
	assert.equal(await page.eval('devicePixelRatio'),dpr);
	if(engine==='firefox'){await focusFirefoxContent(expression=>page.eval(expression));assert.equal(await page.eval('document.hasFocus()'),true,'Firefox content focus');}
	const render=await call(page,`async s=>{const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);}`);
	assert.equal(render.code,0);
	const settings=await call(page,`async s=>({theme:await s.xfconfQuery(['-c','xsettings','-p','/Net/ThemeName']),font:await s.xfconfQuery(['-c','xsettings','-p','/Gtk/FontName']),desktop:await s.xfconfQuery(['-c','xfce4-desktop','-l','-v'])})`);
	const available=await poll('desktop registration',()=>page.eval('window.vibeosApps?.list().find(a=>a.exec?.split(/\\s+/)[0]==="xfdesktop-settings")'));
	assert.ok(await page.eval('window.vibeosApps.launch('+JSON.stringify(available.id)+')'),'launch Desktop through registry');
	const state=await poll('settings window',()=>windowState(page),v=>v?.visible);
	assert.equal(state.wasm,mode==='reference');assert.equal(state.native,mode==='candidate');
	if(mode==='reference')assert.equal(state.program,'xfdesktop-settings');
	await pause(4000);
	const entries=[];
	const coords=[70,160,253,400,535];
	for(let index=0;index<tabs.length;index++){
		const tab=tabs[index];
		const current=await poll('visible window',()=>windowState(page),v=>v?.visible);
		if(index>0){
			if(mode==='reference')await page.click(current.content.x+coords[index],current.content.y+20);
			else{
				const center=await page.eval(`(()=>{const n=[...document.querySelectorAll('[data-native-port="xfdesktop-settings"] [role=tab]')].find(n=>n.textContent.trim()===${JSON.stringify(tab)});if(!n)return null;const r=n.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
				assert.ok(center,'native tab '+tab);await page.click(...center);
			}
			await pause(900);
		}
		const view=await windowState(page);
		if(mode==='reference')assert.deepEqual(view.backing,[Math.round(view.content.width*dpr),Math.round(view.content.height*dpr)],'actual GTK buffer scale');
		else assert.equal(await page.eval('document.querySelector(\'[data-native-port="xfdesktop-settings"] [role=tab][aria-selected=true]\')?.textContent.trim()'),tab);
		const screenshot=await page.screenshot();
		const key=mode+'-'+engine+'-'+dpr+'x-'+index;
		await writeFile(join(out,key+'-viewport.png'),screenshot);
		await writeFile(join(out,key+'.png'),encodePng(cropPng(screenshot,view.frame,dpr)));
		await writeFile(join(out,key+'-content.png'),encodePng(cropPng(screenshot,view.content,dpr)));
		const item={tab,view,mode,engine,dpr,nativeBase:provenance.nativeBase};
		entries.push(item);await writeFile(join(out,key+'.json'),JSON.stringify(item,null,2)+'\n');
		console.log('CAPTURE',engine,dpr,tab,JSON.stringify(view));
	}
	await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-run.json'),JSON.stringify({provenance,engine,dpr,settings,entries},null,2)+'\n');
	if(process.env.XFDESKTOP_WALLPAPER==='1'){
		assert.equal(mode,'candidate');
		await checkWallpaper(page,engine,dpr);
	}

}
// Test real widget clicks and the guest desktop's live painted pixels.
// No xfconf writes other than those generated by the selected wallpaper.
async function checkWallpaper(page,engine,dpr){
	const property='/backdrop/screen0/monitorBroadway-0/workspace0/last-image';
	const initial='/usr/share/backgrounds/xfce/xfce-verticals.png';
	const alternate='/usr/share/backgrounds/xfce/xfce-stripes.png';
	const read=async()=>{const value=await call(page,`s=>s.xfconfQuery(['-c','xfce4-desktop','-p',${JSON.stringify(property)}])`);assert.equal(value.code,0);return value.stdout.trim();};
	const pixels=()=>page.eval(`(()=>{
		const c=document.querySelector('canvas[data-gtk-shell=desktop]');
		if(!c||c.width<600||c.height<400)return null;
		const w=Math.floor(c.width/8),h=Math.floor(c.height/4);
		const a=c.getContext('2d').getImageData(c.width-w-10,Math.floor(c.height/3),w,h).data;
		if(!a.some((v,i)=>i%4===3&&v))return null;
		let hash=2166136261;for(const v of a)hash=Math.imul(hash^v,16777619);
		return {hash,total:w*h};
	})()`);
	const tab=await page.eval(`(()=>{const el=[...document.querySelectorAll('[data-native-port="xfdesktop-settings"] [role=tab]')].find(n=>n.textContent.trim()==='Background');const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
	await page.click(...tab);
	assert.equal(await read(),initial);
	const before=await poll('desktop pixels',pixels);
	const select=async(index,filename)=>{
		const point=await poll('visible wallpaper cell',()=>page.eval(`(()=>{const cell=document.querySelectorAll('#iconview_imagelist .g-cell')[${index}];const img=cell?.querySelector('img');if(!img?.complete||!img.naturalWidth)return null;const r=img.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return cell.contains(document.elementFromPoint(x,y))?[x,y]:null})()`));
		await page.click(...point);
		await poll('wallpaper xfconf value',read,v=>v===filename,15000);
	};
	await select(0,alternate);
	const changed=await poll('desktop repaint',pixels,v=>v&&v.hash!==before.hash,15000);
	await select(1,initial);
	const restored=await poll('desktop restore',pixels,v=>v?.hash===before.hash,15000);
	const report={property,initial,alternate,before,changed,restored};
	console.log('WALLPAPER PASS',JSON.stringify(report));
	await writeFile(join(out,engine+'-'+dpr+'x-wallpaper.json'),JSON.stringify(report,null,2)+'\n');
}
async function compare(){
	const results=[];
	for(const {engine,dpr} of matrix){
		let a,b;
		try{a=JSON.parse(await readFile(join(out,'reference-'+engine+'-'+dpr+'x-run.json'),'utf8'));b=JSON.parse(await readFile(join(out,'candidate-'+engine+'-'+dpr+'x-run.json'),'utf8'));}
		catch(e){results.push({engine,dpr,error:String(e)});continue;}
		for(const property of ['theme','font','desktop'])assert.equal(a.settings[property].stdout,b.settings[property].stdout,'guest settings differ: '+property);
		assert.equal(a.entries.length,5);assert.equal(b.entries.length,5);
		for(let i=0;i<tabs.length;i++){
			const suffix=engine+'-'+dpr+'x-'+i+'.png';
			const [x,y]=await Promise.all(['reference','candidate'].map(m=>readFile(join(out,m+'-'+suffix))));
			const {report,image}=compareExact(decodePng(x),decodePng(y));
			await writeFile(join(out,'diff-'+suffix),encodePng(image));
			results.push({engine,dpr,tab:tabs[i],...report});
		}
	}
	await writeFile(join(out,'comparison.json'),JSON.stringify(results,null,2)+'\n');
	console.log(JSON.stringify(results));
	assert.ok(results.length===matrix.length*5&&results.every(r=>r.identical),'exact RGBA gate failed/incomplete');
}
if(mode==='compare')await compare();
else{
	try{
		for(const {engine,dpr} of matrix){
			const browser=await(engine==='firefox'?firefox:chromium)(await port());
			try{await collect(browser,engine,dpr);}
			catch(error){
				console.error(error);
				await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-error.json'),JSON.stringify({error:String(error.stack??error),console:browser.page.console,exceptions:browser.page.errors},null,2)+'\n');
				try{await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-error.png'),await browser.page.screenshot());}catch{}
				throw error;
			}finally{await browser.close();}
		}
	}finally{server.close();}
}
