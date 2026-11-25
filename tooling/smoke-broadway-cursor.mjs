// Native hover input, never synthesized page mouse events. Run with a full
// dev server and, for Firefox, VIBEOS_FIREFOX_HEADED=1 xvfb-run -a.
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {launchBrowser, openPage, pause, decodePng} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const kind = process.argv[2] ?? 'chromium';
const port = Number(process.argv[3] ?? 9696);
assert.ok(['chromium', 'firefox'].includes(kind) && port !== 9357);
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4696/';
const out = '.parity/cursor-smoke/';
await mkdir(out, {recursive:true});
const width = 1280, height = 800;
const errors = [];
let browser, page, tab;
const frame = 'document.querySelector("iframe.vo-native-session-frame").contentWindow';
const poll = async (label, fn, accept = Boolean, timeout = 30000) => {
	const end = Date.now() + timeout;
	let last;
	while (Date.now() < end) {
		try {last = await fn(); if (accept(last)) return last;} catch (e) {last = String(e);}
		await pause(100);
	}
	throw Error(label + ': ' + JSON.stringify(last));
};
async function setup() {
	if (kind === 'chromium') {
		browser = await launchBrowser(port, 'cursor-smoke');
		tab = await openPage(browser.endpoint, {width,height});
		page = {
			eval:tab.eval, goto:tab.goto, click:tab.click,
			move:(x,y)=>tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}),
			wheel:(x,y)=>tab.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY:1200}),
			scale:dpr=>tab.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false}),
			shot:file=>tab.screenshot(file),
		};
	} else {
		assert.equal(process.env.VIBEOS_FIREFOX_HEADED, '1');
		browser = await startFirefox({port,width,height,onError:e=>errors.push(e)});
		page = {
			eval:browser.evaluate,
			goto:async url=>{await browser.send('browsingContext.navigate',{context:browser.context,url,wait:'interactive'});await browser.focusContent();},
			move:browser.move,
			wheel:(x,y)=>browser.send('input.performActions',{context:browser.context,actions:[{type:'wheel',id:'cursor-wheel',actions:[{type:'scroll',x:Math.round(x),y:Math.round(y),deltaX:0,deltaY:1200,origin:'viewport',duration:100}]}]}),
			click:async(x,y)=>{await browser.move(x,y);await browser.press();await browser.release();},
			scale:dpr=>browser.send('browsingContext.setViewport',{context:browser.context,viewport:{width,height},devicePixelRatio:dpr}),
			shot:async file=>{const {data}=await browser.send('browsingContext.captureScreenshot',{context:browser.context,origin:'viewport'});await writeFile(file,Buffer.from(data,'base64'));},
		};
	}
}
const settings = (theme,size=32)=>page.eval(`import('/src/dom/xfconf.ts').then(({xfconf})=>{xfconf.setProperty('xsettings','/Gtk/CursorThemeName',${JSON.stringify(theme)});xfconf.setProperty('xsettings','/Gtk/CursorThemeSize',${size});return true;})`);
const canvas = prog=>'.vo-window[data-gtk-program="'+prog+'"] canvas.vo-gtk-surface';
const bounds = prog=>page.eval(`(()=>{const c=document.querySelector(${JSON.stringify(canvas(prog))});if(!c)return null;const r=c.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,width:c.width,height:c.height};})()`);
const cursor = prog=>page.eval(`(()=>{const c=document.querySelector(${JSON.stringify(canvas(prog))});return c?{css:getComputedStyle(c).cursor,name:c.surface?.cursorName}:null;})()`);
const spawn = async (prog,dpr=1)=>{
	const {pid}=await page.eval(`${frame}.vibeosSession.spawn(${JSON.stringify(prog==='gtk-client'?[prog,'--cursor-probe','yes','--cursor-scale',String(dpr)]:[prog])})`);
	const r=await poll('surface '+prog,()=>bounds(prog),v=>v?.w>100&&v?.h>70,90000);
	await pause(500);
	return pid;
};
const raise = async prog=>{
	const r=await page.eval(`(()=>{const c=document.querySelector(${JSON.stringify(canvas(prog))});const t=c.closest('.vo-window').querySelector('.vo-window-title').getBoundingClientRect();return {x:t.x+t.width/2,y:t.y+t.height/2};})()`);
	await page.click(r.x,r.y);
	await pause(120);
};
const themeFrame = async(name, size)=>{
	// Independent byte reference: first image chunk at the closest nominal
	// size. Kittydog has exactly one nominal size (32) for all 80 files.
	const bytes=await readFile('public/cursors/kittydog/cursors/'+name);
	const offset=bytes.readUInt32LE(24), w=bytes.readUInt32LE(offset+16), h=bytes.readUInt32LE(offset+20);
	const x=bytes.readUInt32LE(offset+24), y=bytes.readUInt32LE(offset+28);
	const start=offset+bytes.readUInt32LE(offset), data=Buffer.alloc(size*size*4);
	for(let row=0;row<size;row++)for(let col=0;col<size;col++){
		const i=start+4*(Math.floor(row*h/size)*w+Math.floor(col*w/size));
		data.set([bytes[i+2],bytes[i+1],bytes[i],bytes[i+3]],(row*size+col)*4);
	}
	return {data,x:Math.round(x*size/w),y:Math.round(y*size/h)};
};
const themed = async(prog, expected, name, dpr, size=32)=>{
	const v=await poll('themed '+prog,()=>cursor(prog),v=>v?.css?.includes('data:image/')&&v.css.endsWith(', '+expected));
	const match=v.css.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)
		?? decodeURIComponent(v.css).match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
	assert.ok(match,'PNG in computed CSS '+v.css.slice(0,100));
	const png=decodePng(Buffer.from(match[1],'base64'));
	assert.equal(png.width,size*dpr);assert.equal(png.height,size*dpr);
	const ref=await themeFrame(name,size*dpr);
	assert.deepEqual(png.data,ref.data,prog+' exact RGBA');
	const hotspot=v.css.match(/\s(\d+)\s+(\d+),\s*[^,]+$/);
	assert.ok(hotspot,'hotspot in computed style');
	assert.equal(Number(hotspot[1]),Math.round(ref.x/dpr));
	assert.equal(Number(hotspot[2]),Math.round(ref.y/dpr));
	console.log('PASS',kind,dpr+'x',prog,expected,'RGBA',png.width+'x'+png.height,'hotspot',hotspot[1],hotspot[2]);
};
async function hover(prog, candidates, expected, dpr) {
	await raise(prog);
	const r=await bounds(prog);
	let last;
	for(const [x,y] of candidates(r)){
		await page.move(Math.round(r.x+x),Math.round(r.y+y));
		await pause(120);
		last=await cursor(prog);
		if(last?.css===expected || (expected==='ew-resize'&&last?.css==='col-resize')){
			// GtkLabel links update their cursor on motion. Move to the
			// notebook's blank edge, then re-enter and move within the hit.
			if(prog==='xfce4-about'){
				await page.move(Math.round(r.x+r.w-5),Math.round(r.y+20));
				await pause(200);
				await page.move(Math.round(r.x+x+1),Math.round(r.y+y));
				await page.move(Math.round(r.x+x),Math.round(r.y+y));
				await pause(200);
				const again=await cursor(prog);
				if(again?.css!==last.css)continue;
			}
			console.log('PASS',kind,dpr+'x',prog,'system',last.css,'at',x,y,'name',last.name);
			return {x,y,name:last.name,css:last.css};
		}
	}
	await page.shot(out+kind+'-'+dpr+'-'+prog+'-missing.png');
	throw Error(prog+' expected '+expected+' got '+JSON.stringify(last));
}
const tests=[
	['xfce4-terminal',r=>[[r.w*.5,r.h*.5],[r.w*.2,r.h*.3]],'text'],
	['gtk-client',r=>Array.from({length:9},(_,i)=>[r.w*.5,35+i*5]),'text'],
	['thunar',r=>Array.from({length:61},(_,i)=>[130+i*2,r.h*.5]),'ew-resize'],
];
async function check(prog,candidates,expected,dpr){
	await settings('system');
	const hit=await hover(prog,candidates,expected,dpr);
	await settings('kittydog');
	await themed(prog,hit.css,hit.name,dpr);
}
async function custom(dpr){
	await settings('system');
	const prog='gtk-client',r=await bounds(prog);
	for(let y=260;y<r.h-5;y+=8){
		await page.move(Math.round(r.x+r.w/2),Math.round(r.y+y));
		await pause(120);
		const v=await cursor(prog);
		if(!v?.css.includes('data:image/'))continue;
		const match=decodeURIComponent(v.css).match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
		if(!match)continue;
		const png=decodePng(Buffer.from(match[1],'base64'));
		assert.equal(png.width,16*dpr);assert.equal(png.height,16*dpr);
		for(let i=0;i<png.data.length;i+=4)assert.deepEqual([...png.data.subarray(i,i+4)],[255,0,0,255]);
		assert.match(v.css,/ 3 4, default$/);
		console.log('PASS',kind,dpr+'x','custom GDK cursor exact RGBA and hotspot');
		return;
	}
	throw Error('custom GDK cursor missing');
}
try{
	await setup();
	await page.scale(1);
	await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true',90000);
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native shell',()=>page.eval('window.vibeosNativeShell?.state()'),v=>v==='native',90000);
	if(kind==='firefox'){await browser.focusContent();assert.equal(await page.eval('document.hasFocus()'),true);}
	for(const dpr of [1,2]){
		await page.scale(dpr);
		await poll('DPR',()=>page.eval('devicePixelRatio'),v=>v===dpr);
		await pause(700);
		for(const [prog,candidates,expected] of tests){
			await settings('system');
			const pid=await spawn(prog,dpr);
			await check(prog,candidates,expected,dpr);
			if(prog==='gtk-client'){
				await check(prog,r=>Array.from({length:20},(_,i)=>[r.w/2,125+i*5]),'pointer',dpr);
				await check(prog,r=>Array.from({length:25},(_,i)=>[176,195+i*3]),'ew-resize',dpr);
				await custom(dpr);
			}
			await page.eval(`${frame}.vibeosSession.kill(${pid},'TERM')`);
			await poll('closed '+prog,()=>bounds(prog),v=>v===null);
		}
		// A real GtkLabel link in the Xfce About dialog (scroll to the end).
		const prog='xfce4-about',pid=await spawn(prog);
		await settings('system');
		const r=await bounds(prog);
		await page.wheel(r.x+r.w/2,r.y+r.h/2);
		await pause(300);
		await page.shot(out+kind+'-'+dpr+'-about.png');
		// Find links by GTK's own pointer hit testing, not screenshot coordinates.
		await check(prog,r=>[.45,.35,.55,.25,.65,.75].flatMap(x=>
			Array.from({length:Math.floor((r.h-80)/8)},(_,i)=>[r.w*x,40+i*8])),'pointer',dpr);
		await page.eval(`${frame}.vibeosSession.kill(${pid},'TERM')`);
		await poll('closed '+prog,()=>bounds(prog),v=>v===null);
	}
	console.log('PASS cursor hover and image parity',kind,'1x and 2x');
}catch(e){
	console.error(e);
	if(page)try{await page.shot(out+kind+'-failure.png');console.error('native log',await page.eval(frame+'.vibeosSession?.logs?.slice(-20)'));}catch{}
	process.exitCode=1;
}finally{
	try{await tab?.close();}finally{if(kind==='chromium')await browser?.close();else await browser?.stop();}
}
