// Regression smoke for the native Applications menu and Appearance's SyncThemes.
// Run against a full production build with a disposable browser profile:
//   slot browser node tooling/smoke-native-appearance.mjs chromium 9497
//   slot browser node tooling/smoke-native-appearance.mjs firefox 9498
// Chromium checks DPR 1 and 2 in one browser; Firefox checks DPR 1.
// An optional third argument selects a single DPR. Use free ports, never 9357.
// Screenshots and the exact xfconf monitor lines go in .parity/appearance-icons.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchBrowser, openPage, pause} from './cdp-browser.mjs';

const kind = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'firefox'].includes(kind), 'browser must be chromium or firefox');
const port = Number(process.argv[3] ?? (kind === 'firefox' ? 9498 : 9497));
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535 && port !== 9357, 'choose a free test port, never 9357');
const dir = new URL('../.parity/appearance-icons/', import.meta.url).pathname;
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4531/';
await mkdir(dir, {recursive:true});
const occupied = await new Promise(resolve => {
	const socket = createConnection({host:'127.0.0.1',port});
	socket.once('connect',()=>{socket.destroy();resolve(true);});
	socket.once('error',()=>resolve(false));
});
assert.equal(occupied,false,'browser port already in use');
let browser, page;
const keys = {ArrowDown:40, ArrowRight:39, Enter:13, Escape:27};
async function firefox() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-appearance-firefox-'));
	const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', ['--headless','--no-remote','--profile',profile,'--remote-debugging-port',String(port),'about:blank'], {stdio:'ignore'});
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
		return {page:p,close:async()=>{try{await send('session.end');}catch{}socket.close();child.kill('SIGTERM');await pause(1000);await rm(profile,{recursive:true,force:true});}};
	}catch(e){socket?.close();child.kill('SIGTERM');await pause(500);await rm(profile,{recursive:true,force:true});throw e;}
}
const poll=async (label,fn,accept=Boolean,timeout=180000)=>{
	const end=Date.now()+timeout;
	let last;
	while(Date.now()<end){try{last=await fn();if(accept(last))return last;}catch(e){last=String(e);}await pause(200);}
	throw Error('timeout '+label+': '+JSON.stringify(last));
};
const session='document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession';
const tops=()=>page.eval('JSON.parse(document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosDaemon.UTF8ToString(document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosDaemon._broadway_wasm_toplevels_json()))');
const call=js=>page.eval('(async()=>{const s='+session+';return await ('+js+')(s)})()');
const menu=()=>tops().then(ts=>ts.filter(t=>t.temp&&t.visible&&t.height>100));
async function run(dpr) {
	const name=kind+'-dpr'+dpr;
	await page.scale(dpr);
	await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native shell',()=>page.eval('window.vibeosNativeShell?.state()'),v=>v==='native');
	assert.equal(await page.eval('devicePixelRatio'),dpr,'actual devicePixelRatio');
	console.log(name,'native shell at DPR',dpr);
	const expected={
		'xfce4-appearance-settings.desktop':'org.xfce.settings.appearance',
		'xfce4-mime-settings.desktop':'org.xfce.settings.default-applications',
		'xfce4-notifyd-config.desktop':'org.xfce.notification',
		'xfce4-settings-editor.desktop':'org.xfce.settings.editor',
		'xfce4-settings-manager.desktop':'org.xfce.settings.manager'
	};
	const actual=await poll('native mirror icons',()=>call(`async s=>{const out={};for(const file of ${JSON.stringify(Object.keys(expected))}){try{const text=await s.fs('text','/home/user/.local/share/vibeos/applications/'+file);out[file]=String(text).match(/^Icon=(.*)$/m)?.[1];}catch{}}return out;}`),v=>Object.keys(v).length===Object.keys(expected).length,30000);
	console.log(name,'native mirror',JSON.stringify(actual));
	assert.deepEqual(actual,expected);
	const set=await call("s=>s.xfconfQuery(['-c','xsettings','-p','/Xfce/SyncThemes','-n','-t','bool','-s','true'])");
	assert.equal(set.code,0);
	const path=await page.eval(`(()=>{const wanted='xfce4-appearance-settings.desktop';const apps=window.vibeosApps.list();const visit=(node,trail)=>{const items=node.items.filter(x=>x!=='---');for(let i=0;i<items.length;i++){const item=items[i],step={index:i,name:typeof item==='string'?apps.find(a=>a.id===item)?.name??item:item.name};if(item===wanted)return [...trail,step];if(typeof item==='object'){const found=visit(item,[...trail,step]);if(found)return found;}}return null;};return visit(window.vibeosApps.menu(),[]);})()`);
	console.log(name,'menu path',JSON.stringify(path));
	assert.ok(path?.length);
	await page.click(50,13);
	await poll('menu',menu,v=>v.length>=1,15000);
	for(let depth=0;depth<path.length;depth++){
		if(depth===0){for(let i=0;i<=path[depth].index;i++)await page.key('ArrowDown');}
		else{await page.key('ArrowRight');await poll('submenu',menu,v=>v.length>=depth+1,15000);for(let i=0;i<path[depth].index;i++)await page.key('ArrowDown');}
	}
	await pause(500);
	await page.screenshot(dir+name+'-menu.png');
	console.log(name,'menu screenshot',JSON.stringify(await menu()));
	await page.key('Enter');
	const dialog=await poll('Appearance dialog',()=>page.eval(`(()=>{const n=document.querySelector('.vo-window[data-gtk-program="xfce4-appearance-settings"]');if(!n)return null;const c=n.querySelector('canvas.vo-gtk-surface');if(!c)return null;const r=c.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()`),v=>v?.w>300,90000);
	await pause(1000);
	await page.screenshot(dir+name+'-appearance.png');
	console.log(name,'dialog',JSON.stringify(dialog));
	await call(`s=>{window.__appearanceLog=[];window.__appearancePids=[];for(const c of ['xsettings','xfwm4'])window.__appearancePids.push(s.spawn(['xfconf-query','-c',c,'-m','-v'],{nativeOnly:true,onOutput:(fd,l)=>{if(fd===1)window.__appearanceLog.push([Date.now(),c,l]);}}).pid);return window.__appearancePids;}`);
	await pause(1500);
	// the Style list has two Adwaita rows, then Arc-Dark, Arc-Darker and
	// Arc-Lighter. Their center positions differ by 5px when the prior
	// selection (Arc-Lighter on the second Chromium navigation) is active.
	const first = dpr === 2 && kind === 'chromium' && !process.argv[4] ? 145 : 150;
	const coords = [[80,first],[80,first+40],[80,first+80]];
	await page.eval('window.__appearanceLog.length=0');
	for(const [x,y] of coords){await page.click(dialog.x+x,dialog.y+y);await pause(100);}
	await pause(1000);
	await page.screenshot(dir+name+'-after.png');
	console.log(name,'initial changes',JSON.stringify(await page.eval('window.__appearanceLog')));
	await pause(30000);
	const log=await page.eval('window.__appearanceLog');
	await writeFile(dir+name+'-writes.json',JSON.stringify(log,null,2)+'\n');
	const lines=log.flatMap(([t,c,l])=>l.split('\n').map(line=>[c,line]));
	const gtk=lines.filter(([c,l])=>c==='xsettings'&&l.includes('/Net/ThemeName'));
	const wm=lines.filter(([c,l])=>c==='xfwm4'&&l.includes('/general/theme'));
	console.log(name,'counts',gtk.length,wm.length,JSON.stringify({gtk,wm}));
	assert.equal(gtk.length,3);assert.equal(wm.length,3);
	assert.deepEqual(gtk.map(x=>x[1].match(/\((.*)\)/)?.[1]),['Arc-Dark','Arc-Darker','Arc-Lighter']);
	assert.deepEqual(wm.map(x=>x[1].match(/\((.*)\)/)?.[1]),['Arc-Dark','Arc-Darker','Arc-Lighter']);
	await call('s=>window.__appearancePids.forEach(pid=>s.kill(pid,"TERM"))');
	console.log('PASS',name,'3 GTK and 3 WM theme changes, no cycling after 30 seconds');
}
try{
	if(kind==='firefox'){browser=await firefox();page=browser.page;}
	else{
		browser=await launchBrowser(port,'appearance-icons');
		page=await openPage(browser.endpoint);
		page.scale=async deviceScaleFactor=>{await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor,mobile:false});};
		page.key=async key=>{const base={key,code:key,windowsVirtualKeyCode:keys[key],nativeVirtualKeyCode:keys[key]};await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',...base});await page.send('Input.dispatchKeyEvent',{type:'keyUp',...base});await pause(80);};
	}
	await run(Number(process.argv[4]??1));
	if(kind==='chromium'&&!process.argv[4])await run(2);
}catch(e){console.error(e);if(page)try{await page.screenshot(dir+kind+'-failure.png');}catch{}process.exitCode=1;}
finally{try{if(kind==='chromium')await page?.close();}finally{await browser?.close();}}
