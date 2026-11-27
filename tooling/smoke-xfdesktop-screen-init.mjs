// Regression: the first Broadway screen-size notification must initialize
// the monitor even if its size is the GdkScreen's 1024x768 default.
// Run on a local protected build with an isolated browser slot. No query
// flags: exercise the default wasm shell, and seed storage before boot.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';
import { startFirefox } from './xfwm-firefox-bidi.mjs';

const url = new URL(process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4670/');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/' && !url.search && !url.hash,
	'local plain URL required');
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9670);
assert.ok(port !== 9357);
const engine = process.env.VIBEOS_BROWSER ?? 'chromium';
assert.ok(['chromium', 'firefox'].includes(engine));
const width = Number(process.env.VIBEOS_WIDTH ?? 1024);
const height = Number(process.env.VIBEOS_HEIGHT ?? 768);
const seed = process.env.VIBEOS_FRESH === '1' ? {} : {
	'vibeos.wallpaper': 'wallpapers/a.png',
	'vibeos.xfconf.v1': JSON.stringify({version: 1, values: {xfwm4: {'/general/workspace_names': ['Workspace 1']}}}),
	'vibeos.xfconf.panel-layout.v2': '1',
	'vibeos.applications.user-files.v1': '1',
	'vibeos.sites.v1': '{}',
	'vibeos.xfce.commands.v1': '{}',
	'vibeos.xfwm4.shortcuts.v1': '{}',
};
const out = process.env.VIBEOS_SCREEN_INIT_OUT ?? '.parity/xfdesktop-screen-init';
await mkdir(out, {recursive: true});
const prefix = join(out, engine + '-' + width + 'x' + height + '-' + (Object.keys(seed).length ? 'stored' : 'fresh'));
const source = `if(window===top && location.origin===${JSON.stringify(url.origin)}) {
	for(const [key,value] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(key,value);
	window.__screenInitSeed={storage:Object.fromEntries(Object.entries(localStorage)),session:Object.fromEntries(Object.entries(sessionStorage)),idb:indexedDB.databases()};
}`;
let browser, tab, firefox, evaluate, screenshot, click;
const until = async (expression, label, timeout = 60000) => {
	const end = Date.now() + timeout;
	do {
		if(await evaluate(expression))return;
		await pause(150);
	} while(Date.now() < end);
	throw Error('Timed out: ' + label);
};
const snapshot = async () => evaluate(`(async()=>{
	const c=document.querySelector('canvas[data-gtk-shell="desktop"]');
	const out=document.createElement('canvas');out.width=c.width;out.height=c.height;
	const ctx=out.getContext('2d');
	if(c.vibeosSnapshot){const b=await c.vibeosSnapshot(c.width,c.height);ctx.drawImage(b,0,0);b.close();}
	else ctx.drawImage(c,0,0);
	return out.toDataURL('image/png');
})()`);
const desktopHash = async () => evaluate(`(async()=>{
	const c=document.querySelector('canvas[data-gtk-shell="desktop"]');
	const out=document.createElement('canvas');out.width=c.width;out.height=c.height;
	const ctx=out.getContext('2d');
	if(c.vibeosSnapshot){const b=await c.vibeosSnapshot(c.width,c.height);ctx.drawImage(b,0,0);b.close();}
	else ctx.drawImage(c,0,0);
	const bytes=ctx.getImageData(0,0,out.width,out.height).data;
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
})()`);
try {
	if(engine === 'chromium'){
		browser = await launchBrowser(port, 'screen-init');
		tab = await openPage(browser.endpoint, {width,height});
		evaluate = tab.eval;
		screenshot = tab.screenshot;
		click = tab.click;
		await tab.send('Page.addScriptToEvaluateOnNewDocument', {source});
		await tab.goto(url.href);
	}else{
		assert.equal(process.env.VIBEOS_FIREFOX_HEADED, '1', 'use private headed Firefox');
		assert.ok(process.env.DISPLAY && process.env.DISPLAY !== ':10');
		firefox = await startFirefox({port,width,height,onError:console.error});
		evaluate = firefox.evaluate;
		screenshot = async () => Buffer.from((await firefox.send('browsingContext.captureScreenshot',{context:firefox.context})).data,'base64');
		click = async (x,y) => {await firefox.move(x,y);await firefox.press();await firefox.release();};
		await firefox.send('script.addPreloadScript',{functionDeclaration:`()=>{${source}}`,contexts:[firefox.context]});
		await firefox.send('browsingContext.navigate',{context:firefox.context,url:url.href,wait:'complete'});
	}
	await until('document.querySelector("#vibeos-root")?.dataset.booted==="true"', 'boot');
	await until('["native","legacy"].includes(document.querySelector("#vibeos-root")?.dataset.nativeShell)&&!document.getElementById("vo-loader")', 'shell takeover/fallback');
	const initial = await evaluate(`(async()=>({storage:window.__screenInitSeed.storage,session:window.__screenInitSeed.session,idb:await window.__screenInitSeed.idb}))()`);
	assert.deepEqual(initial,{storage:seed,session:{},idb:[]});
	const welcome = await evaluate(`(()=>{const e=document.querySelector('.vo-welcome-primary');if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
	if(welcome)await click(welcome.x,welcome.y);
	if(firefox)await firefox.focusContent();
	await pause(2000);
	const state = await evaluate(`(()=>{
		const d=document.querySelector('canvas[data-gtk-shell="desktop"]');
		return {shell:document.querySelector('#vibeos-root')?.dataset.nativeShell,viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,desktop:d?[d.width,d.height]:null,
			panels:[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].map(c=>[c.width,c.height])};
	})()`);
	await writeFile(prefix+'.png',await screenshot());
	await writeFile(prefix+'.json',JSON.stringify({engine,initial,state},null,2)+'\n');
	assert.equal(state.shell,'native','native shell must not fall back');
	assert.deepEqual(state.viewport,[width,height]);
	assert.equal(state.dpr,1);
	assert.deepEqual(state.desktop,[width,height]);
	assert.ok(state.panels.some(([w,h])=>w===width&&h>0),'top panel must map');
	assert.ok(state.panels.some(([w,h])=>w>0&&w<width&&h>0),'dock must map');
	const hash = await desktopHash();
	await writeFile(prefix+'-surface.png',Buffer.from((await snapshot()).split(',')[1],'base64'));
	console.log(JSON.stringify({engine,initial,state,hash}));
} finally {
	await tab?.close().catch(()=>{});
	await browser?.close();
	await firefox?.stop();
}
