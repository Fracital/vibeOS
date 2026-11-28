// No browser focus ring on any vibeOS element, and the page cursors around
// native windows (title bar, desktop, resize edges), at 1x and 2x, with real
// Tab and pointer input. Run against a served build; Firefox under xvfb-run.
// usage: node tooling/smoke-focus-cursor.mjs chromium|firefox PORT
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {launchBrowser, openPage, pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const kind = process.argv[2] ?? 'chromium';
const port = Number(process.argv[3] ?? 9698);
assert.ok(['chromium', 'firefox'].includes(kind) && port !== 9357);
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4597/';
const out = '.parity/focus-cursor/';
await mkdir(out, {recursive:true});
const width = 1280, height = 800;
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
		browser = await launchBrowser(port, 'focus-cursor');
		tab = await openPage(browser.endpoint, {width,height});
		page = {
			eval:tab.eval, goto:tab.goto, click:tab.click,
			move:(x,y)=>tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y}),
			tab:async()=>{for(const type of ['keyDown','keyUp'])await tab.send('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});},
			scale:dpr=>tab.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false}),
			shot:file=>tab.screenshot(file),
		};
	} else {
		assert.equal(process.env.VIBEOS_FIREFOX_HEADED, '1');
		browser = await startFirefox({port,width,height,onError:()=>{}});
		page = {
			eval:browser.evaluate,
			goto:async url=>{await browser.send('browsingContext.navigate',{context:browser.context,url,wait:'interactive'});await browser.focusContent();},
			move:browser.move,
			click:async(x,y)=>{await browser.move(x,y);await browser.press();await browser.release();},
			tab:()=>browser.cycleKey('Tab'),
			scale:dpr=>browser.send('browsingContext.setViewport',{context:browser.context,viewport:{width,height},devicePixelRatio:dpr}),
			shot:async file=>{const {data}=await browser.send('browsingContext.captureScreenshot',{context:browser.context,origin:'viewport'});await writeFile(file,Buffer.from(data,'base64'));},
		};
	}
}

// outlines that are window decoration, not a focus ring (.handoff/no-focus-outlines.md)
const decoration = '.vo-window, .vo-xfwm-outline, .vibe-browser-dock-target, .vo-app-active-wallpaper, .vo-app-active-wallpaper img';
const ringOf = `(el=>{if(!el||el===document.body||el===document.documentElement)return null;const s=getComputedStyle(el);
	const ring=s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0&&!el.matches(${JSON.stringify(decoration)});
	return {tag:el.tagName,cls:String(el.className).slice(0,60),ring,style:s.outlineStyle+' '+s.outlineWidth+' '+s.outlineColor};})`;

async function scriptFocus(dpr) {
	const result = await page.eval(`(()=>{const ring=${ringOf};const bad=[];let n=0;
		for(const el of document.querySelectorAll('button, a[href], input, select, textarea, [tabindex], [contenteditable="true"], canvas, iframe')){
			try{el.focus({focusVisible:true,preventScroll:true});}catch{el.focus();}
			if(document.activeElement!==el)continue;
			n++;const r=ring(el);if(r?.ring)bad.push(r);
		}
		document.activeElement?.blur?.();return {n,bad:bad.slice(0,10),count:bad.length};})()`);
	assert.equal(result.count, 0, 'script focus rings: ' + JSON.stringify(result.bad));
	assert.ok(result.n > 10, 'focused only ' + result.n + ' elements');
	console.log('PASS', kind, dpr + 'x', 'script focus', result.n, 'elements, 0 rings');
}

async function tabFocus(dpr, label) {
	const seen = new Set();
	for (let i = 0; i < 40; i++) {
		await page.tab();
		await pause(60);
		const r = await page.eval(`(${ringOf})(document.activeElement)`);
		if (!r) continue;
		seen.add(r.tag + '.' + r.cls);
		assert.ok(!r.ring, label + ' Tab ' + i + ' ring on ' + JSON.stringify(r));
	}
	await page.shot(out + kind + '-' + dpr + '-' + label + '-tab.png');
	console.log('PASS', kind, dpr + 'x', label, 'Tab x40', seen.size, 'distinct focus targets, 0 rings');
}

const cursorAt = (x, y) => page.eval(`(()=>{const el=document.elementFromPoint(${x},${y});return el?{cls:String(el.className).slice(0,50),cursor:getComputedStyle(el).cursor}:null;})()`);
const brief = (c) => c && {cls:c.cls, cursor:c.cursor.replace(/url\("?data:[^)]*\)/g, 'url(data)')};

const terminalWindow = () => page.eval(`(()=>{const c=document.querySelector('.vo-window[data-gtk-program="xfce4-terminal"] canvas.vo-gtk-surface');const win=c.closest('.vo-window');const r=win.getBoundingClientRect();const t=(win.querySelector('.vo-window-title')||win.querySelector('.vo-titlebar')).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,ty:t.y+t.height/2,tx:t.x+t.width/2};})()`);

async function frameCursors(dpr) {
	// the terminal can sit under vibeBrowser: raise it by its title first
	const raise = await terminalWindow();
	await page.click(Math.round(raise.tx), Math.round(raise.ty));
	await pause(300);
	const w = await page.eval(`(()=>{const c=document.querySelector('.vo-window[data-gtk-program="xfce4-terminal"] canvas.vo-gtk-surface');const win=c.closest('.vo-window');const r=win.getBoundingClientRect();const t=(win.querySelector('.vo-window-title')||win.querySelector('.vo-titlebar')).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,ty:t.y+t.height/2,tx:t.x+t.width/2};})()`);
	const points = {
		title: [w.tx, w.ty],
		desktop: [width - 40, height / 2],
		right: [w.x + w.w - 2, w.y + w.h / 2],
		bottom: [w.x + w.w / 2, w.y + w.h - 2],
		corner: [w.x + w.w - 2, w.y + w.h - 2],
	};
	const got = {};
	for (const [name, [x, y]] of Object.entries(points)) {
		await page.move(Math.round(x), Math.round(y));
		await pause(150);
		got[name] = await cursorAt(Math.round(x), Math.round(y));
	}
	const shown = JSON.stringify(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, brief(v)])));
	for (const name of ['title', 'desktop'])
		assert.ok(/url\(/.test(got[name]?.cursor ?? ''), name + ' theme cursor: ' + shown);
	// the edges carry the theme's resize images (Kittydog hotspots in
	// src/dom/mouse.ts: ew 14 15, ns 15 17, nwse 16 14)
	for (const [name, cls, hot] of [['right', 'vo-resize-right', '14 15'], ['bottom', 'vo-resize-bottom', '15 17'], ['corner', 'vo-resize-bottom-right', '16 14']]) {
		assert.ok(got[name]?.cls.split(' ').includes(cls), name + ' edge element ' + shown);
		assert.ok(/url\(/.test(got[name].cursor) && got[name].cursor.includes(') ' + hot + ','), name + ' edge cursor ' + shown);
	}
	console.log('PASS', kind, dpr + 'x', 'frame cursors', shown);
}

try {
	await setup();
	await page.scale(1);
	await page.goto(origin);
	await poll('desktop boot', () => page.eval('document.querySelector("#vibeos-root")?.dataset.booted'), v => v === 'true', 90000);
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native shell', () => page.eval('window.vibeosNativeShell?.state()'), v => v === 'native', 90000);
	if (kind === 'firefox') await browser.focusContent();
	for (const prog of ['xfce4-terminal', 'thunar', 'mousepad']) {
		await page.eval(`${frame}.vibeosSession.spawn(${JSON.stringify([prog])})`);
		await poll('window ' + prog, () => page.eval(`!!document.querySelector('.vo-window[data-gtk-program="${prog}"] canvas.vo-gtk-surface')`), Boolean, 90000);
	}
	await page.eval('window.vibeosApps?.launch("browser")');
	await pause(1500);
	const iframeReset = await page.eval(`(()=>{const d=${frame}.document;const b=d.createElement('button');d.body.append(b);b.focus({focusVisible:true});const s=${frame}.getComputedStyle(b).outlineStyle;b.remove();return s;})()`);
	assert.equal(iframeReset, 'none', 'native session page focus ring');
	console.log('PASS', kind, 'native session page focus reset');
	for (const dpr of [1, 2]) {
		await page.scale(dpr);
		await poll('DPR', () => page.eval('devicePixelRatio'), v => v === dpr);
		await pause(700);
		await scriptFocus(dpr);
		await page.click(width - 40, height / 2);
		await tabFocus(dpr, 'desktop');
		if (dpr === 2) {
			await page.eval('window.vibeosApps?.launch("browser")');
			await poll('vibeBrowser again', () => page.eval('!!document.querySelector(".vibe-browser-address")'), Boolean, 20000);
		}
		const address = await page.eval(`(()=>{const a=document.querySelector('.vibe-browser-address');if(!a)return null;const r=a.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
		assert.ok(address, 'vibeBrowser address bar');
		await page.click(Math.round(address.x), Math.round(address.y));
		await tabFocus(dpr, 'browser');
		// close vibeBrowser so the terminal frame is not covered
		{
			const close = await page.eval(`(()=>{const b=document.querySelector('.vibe-browser-address')?.closest('.vo-window')?.querySelector('.vo-window-close');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
			assert.ok(close, 'vibeBrowser close button');
			await page.click(Math.round(close.x), Math.round(close.y));
			await poll('vibeBrowser closed', () => page.eval('!document.querySelector(".vibe-browser-address")'), Boolean, 10000);
		}
		const t = await page.eval(`(()=>{const r=document.querySelector('.vo-window[data-gtk-program="xfce4-terminal"] canvas.vo-gtk-surface').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
		await page.click(Math.round(t.x), Math.round(t.y));
		const r = await page.eval(`(${ringOf})(document.activeElement)`);
		assert.ok(!r?.ring, 'clicked terminal ring ' + JSON.stringify(r));
		await frameCursors(dpr);
		await page.shot(out + kind + '-' + dpr + '-final.png');
	}
	console.log('PASS focus rings and frame cursors', kind, '1x and 2x');
} catch (e) {
	console.error(e);
	if (page) try {await page.shot(out + kind + '-failure.png');} catch {}
	process.exitCode = 1;
} finally {
	try {await tab?.close();} finally {if (kind === 'chromium') await browser?.close(); else await browser?.stop();}
}
