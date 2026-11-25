// Click the real WASM Desktop settings thumbnails, never set last-image
// through xfconf-query. Run against a full production build, with a fresh
// disposable profile. Firefox must run under xvfb-run -a.
// VIBEOS_TEST_URL=http://127.0.0.1:4667/ node tooling/smoke-native-wallpaper.mjs chromium 9467
// VIBEOS_TEST_URL=http://127.0.0.1:4667/ xvfb-run -a node tooling/smoke-native-wallpaper.mjs firefox 9468
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchBrowser, openPage, pause} from './cdp-browser.mjs';

const kind = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'firefox'].includes(kind), 'browser must be chromium or firefox');
const port = Number(process.argv[3] ?? (kind === 'firefox' ? 9468 : 9467));
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535 && port !== 9357, 'choose a free test port, never 9357');
const dir = new URL('../.parity/wallpaper-picker/', import.meta.url).pathname;
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4667/';
await mkdir(dir, {recursive:true});
const occupied = await new Promise(resolve => {
	const socket = createConnection({host:'127.0.0.1',port});
	socket.once('connect',()=>{socket.destroy();resolve(true);});
	socket.once('error',()=>resolve(false));
});
assert.equal(occupied,false,'browser port already in use');
let browser, page;
async function firefox() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-wallpaper-firefox-'));
	// A disposable test profile must not leave a browser chrome permission
	// prompt over the GTK canvas. This is not a product preference.
	if(process.env.VIBEOS_TEST_STORAGE!=='prompt')await writeFile(join(profile,'user.js'),'user_pref("permissions.default.persistent-storage", 1);\n');
	const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', ['--no-remote','--profile',profile,'--remote-debugging-port',String(port),'about:blank'], {stdio:'ignore'});
	let socket;
	try {
		for(let i=0;i<200;i++) {
			try {
				socket = new WebSocket('ws://127.0.0.1:' + port + '/session');
				await new Promise((ok,fail)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',fail,{once:true});});
				break;
			} catch {socket=null;await pause(150);}
		}
		assert.ok(socket,'Firefox BiDi connection');
		let id=0;
		const pending=new Map();
		socket.addEventListener('message',({data})=>{
			const m=JSON.parse(data);
			const p=pending.get(m.id);
			if(!p)return;
			pending.delete(m.id);
			clearTimeout(p.timer);
			if(m.type==='error')p.reject(Error(JSON.stringify(m)));
			else p.resolve(m.result);
		});
		const send=(method,params={})=>new Promise((resolve,reject)=>{
			const n=++id;
			pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});
			socket.send(JSON.stringify({id:n,method,params}));
		});
		await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');
		const context=contexts[0].context;
		const p={
			async eval(expression) {
				const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});
				if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);
			},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async scale(devicePixelRatio){await send('browsingContext.setViewport',{context,viewport:{width:1280,height:800},devicePixelRatio});},
			async key(k){const value={ArrowDown:'\uE015',ArrowRight:'\uE014',Enter:'\uE007',Escape:'\uE00C'}[k];await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value},{type:'keyUp',value}]}]});await pause(80);},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0,origin:'viewport'},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
			async screenshot(file){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});await writeFile(file,Buffer.from(data,'base64'));},
		};
		return {page:p,close:async()=>{try{await send('session.end');}catch{}socket.close();child.kill('SIGTERM');await pause(1000);await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});}};
	}catch(e){socket?.close();child.kill('SIGTERM');await pause(500);await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});throw e;}
}
const poll=async (label,fn,accept=Boolean,timeout=180000)=>{
	const end=Date.now()+timeout;
	let last;
	while(Date.now()<end){try{last=await fn();if(accept(last))return last;}catch(e){last=String(e);}await pause(200);}
	throw Error('timeout '+label+': '+JSON.stringify(last));
};
const session='document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession';
const call=js=>page.eval('(async()=>{const s='+session+';return await ('+js+')(s)})()');
const property='/backdrop/screen0/monitorBroadway-0/workspace0/last-image';
const stripes='/usr/share/backgrounds/xfce/xfce-stripes.png';
const verticals='/usr/share/backgrounds/xfce/xfce-verticals.png';
const read=async()=>{
	const result=await call(`s=>s.xfconfQuery(['-c','xfce4-desktop','-p',${JSON.stringify(property)}])`);
	assert.equal(result.code,0,JSON.stringify(result));
	return result.stdout.trim();
};
const desktopPixels=()=>page.eval(`(()=>{
	const c=document.querySelector('canvas[data-gtk-shell=desktop]');
	if(!c||c.width<600||c.height<400)return null;
	const r=c.getBoundingClientRect();
	const legacy=document.querySelector('.vo-wallpaper');
	if(r.width<600||r.height<400||getComputedStyle(c).visibility!=='visible')return null;
	// Sample bare wallpaper, outside the dialog, desktop icons and panels.
	const w=Math.floor(c.width/8),h=Math.floor(c.height/4);
	const a=c.getContext('2d').getImageData(c.width-w-10,Math.floor(c.height/3),w,h).data;
	if(!a.some((v,i)=>i%4===3&&v))return null;
	let hash=2166136261;
	for(const v of a)hash=Math.imul(hash^v,16777619);
	const previous=window.__wallpaperPrevious;
	let changed=0;
	if(previous?.length===a.length)for(let i=0;i<a.length;i+=4){
		if(a[i]!==previous[i]||a[i+1]!==previous[i+1]||a[i+2]!==previous[i+2])changed++;
	}
	return {hash,changed,total:w*h,legacy:legacy&&getComputedStyle(legacy).display};
})()`);
const remember=()=>page.eval(`(()=>{
	const c=document.querySelector('canvas[data-gtk-shell=desktop]');
	const w=Math.floor(c.width/8),h=Math.floor(c.height/4);
	window.__wallpaperPrevious=c.getContext('2d').getImageData(c.width-w-10,Math.floor(c.height/3),w,h).data;
	return true;
})()`);
const boot=async()=>{
	await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native shell',()=>page.eval('window.vibeosNativeShell?.state()'),v=>v==='native');
	await poll('desktop canvas',desktopPixels);
};
try{
	if(kind==='firefox'){
		browser=await firefox();page=browser.page;
	}else{
		browser=await launchBrowser(port,'wallpaper');
		page=await openPage(browser.endpoint);
	}
	if(kind==='firefox')await page.scale(1);
	await boot();
	assert.equal(await read(),verticals,'fresh wallpaper');
	assert.equal((await desktopPixels()).legacy,'none','legacy wallpaper hidden');
	const initial=await desktopPixels();
	await call(`s=>{window.__wallpaperLog=[];return s.spawn(['xfconf-query','-c','xfce4-desktop','-m','-v'],{nativeOnly:true,onOutput:(fd,line)=>{if(fd===1)window.__wallpaperLog.push(line);}}).pid;}`);
	await poll('xfconf monitor',()=>page.eval('window.__wallpaperLog'),v=>v?.some(l=>l.includes('Start monitoring')));
	await call("s=>s.spawn(['xfdesktop-settings'],{nativeOnly:true}).pid");
	const rect=await poll('Desktop settings',()=>page.eval(`(()=>{
		const c=document.querySelector('.vo-window[data-gtk-program="xfdesktop-settings"] canvas.vo-gtk-surface');
		if(!c)return null;const r=c.getBoundingClientRect();
		return {x:r.x,y:r.y,w:r.width,h:r.height};
	})()`),v=>v?.w>500&&v.h>300);
	// Mapping is earlier than painting: wait for actual colored thumbnail
	// pixels at the click positions, not an arbitrary startup delay.
	await poll('both wallpaper thumbnails painted',()=>page.eval(`(()=>{
		const c=document.querySelector('.vo-window[data-gtk-program="xfdesktop-settings"] canvas.vo-gtk-surface');
		const r=c.getBoundingClientRect(),ctx=c.getContext('2d');
		const blueAt=x=>{const a=ctx.getImageData(Math.round(x*c.width/r.width),Math.round(125*c.height/r.height),1,1).data;return a[2]>a[0]+40&&a[1]>a[0]+25;};
		return blueAt(70)&&blueAt(310);
	})()`),Boolean,45000);
	await page.screenshot(dir+kind+'-before.png');
	const select=async(x,filename,label)=>{
		await remember();
		const before=await desktopPixels();
		await page.click(rect.x+x,rect.y+125);
		await poll(label+' xfconf change',()=>page.eval('window.__wallpaperLog'),v=>v?.some(l=>l.includes(property)&&l.includes(filename)),15000);
		assert.equal(await read(),filename);
		const after=await poll(label+' desktop pixels',desktopPixels,v=>v&&v.hash!==before.hash&&v.changed>v.total/10,15000);
		console.log('PASS',label,filename,JSON.stringify({before,after}));
		await page.screenshot(dir+kind+'-'+label+'.png');
		return after;
	};
	const first=await select(70,stripes,'stripes');
	await page.eval('window.__wallpaperLog.length=0');
	const second=await select(310,verticals,'verticals');
	assert.equal(second.hash,initial.hash,'original wallpaper restored');
	await page.eval('window.__wallpaperLog.length=0');
	const final=await select(70,stripes,'persist');
	assert.equal(final.hash,first.hash);
	await writeFile(dir+kind+'-signals.json',JSON.stringify(await page.eval('window.__wallpaperLog'),null,2)+'\n');
	await pause(7000); // xfconfd batches saves for 5 s.
	await boot();
	assert.equal(await read(),stripes,'wallpaper persisted after reload');
	const reloaded=await poll('persisted wallpaper pixels',desktopPixels,v=>v?.hash===final.hash,15000);
	console.log('PASS reload',JSON.stringify(reloaded));
	await page.screenshot(dir+kind+'-reload.png');
}catch(error){
	if(page){
		await page.screenshot(dir+kind+'-failure.png').catch(()=>{});
		const log=await page.eval('document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosGtkLog?.slice(-100)??[]').catch(()=>[]);
		await writeFile(dir+kind+'-failure-log.json',JSON.stringify(log,null,2)+'\n');
	}
	throw error;
}finally{
	await browser?.close();
}
