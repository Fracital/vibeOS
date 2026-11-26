// Real desktop WM provider smoke. Use the lite Astro dev server and an
// isolated browser. The fixture boots the ordinary desktop in a blank
// same-origin document, not a replacement WM.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox';
const engine=ff?'firefox':'chromium';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4617/';
const out=process.env.VIBEOS_WM_OUT??'.parity/geometry-hints';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
try {
	if(ff){
		firefox=await startFirefox({port:9778,width:1280,height:850,onError:console.error});
		page={eval:firefox.evaluate,goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'complete'}),
			resize:(w,h,dpr)=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:w,height:h},devicePixelRatio:dpr})};
	}else{
		browser=await launchBrowser(9777,'geometry-hints');
		const p=await openPage(browser.endpoint);
		page={...p,resize:(w,h,dpr)=>p.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false})};
	}
	for(const dpr of [1,2]){
		await page.resize(1280,850,dpr);
		await page.goto(url+'favicon.png');
		await pause(300);
		await page.eval(`(async()=>{document.open();document.write('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="vibeos-root"></div></body></html>');document.close();
			await import('/src/dom/page.css');const {bootDesktop}=await import('/src/dom/desktop.ts');
			window.fixtureApi=bootDesktop();window.fixtureWm=(await import('/src/dom/wmHost.ts')).getWmHost();
			window.fixtureGrab=await import('/src/dom/xfwmKeyboardGrab.ts');return Boolean(fixtureApi&&fixtureWm)})()`);
		await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		if(ff)await firefox.focusContent();
		else await page.send('Page.bringToFront');
		assert.equal(await page.eval('document.hasFocus()'),true,'document focus');
		const actual=await page.eval('[innerWidth,innerHeight,devicePixelRatio]');
		if(JSON.stringify(actual)!==JSON.stringify([1280,850,dpr]))await page.resize(1280,850,dpr);
		assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,850,dpr]);
		const initial=await page.eval(`(()=>{
			// Exercise the same display-root placement branch as a starting native shell.
			window.dispatchEvent(new CustomEvent('vibeos:native-shell-state',{detail:'starting'}));
			window.hints={baseWidth:73,baseHeight:122,minWidth:113,minHeight:141,widthInc:10,heightInc:19};
			window.geo=w=>{const box=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {frame:box(w.element),client:box(w.content)}};
			window.size=(cw,ch,options)=>{const a=geo(w);w.setSize(cw+a.frame.width-a.client.width,ch+a.frame.height-a.client.height,options);return geo(w)};
			window.w=fixtureApi.openWindow({title:'Terminal geometry contract',width:821,height:489,geometryHints:hints,render(){}});
			const provisional=geo(w);const final=size(821,489,{initial:true});w.focus();return {provisional,final};
		})()`);
		const dimensions=r=>[r.client.width,r.client.height];
		assert.deepEqual(dimensions(initial.final),[813,483]);
		assert.deepEqual(initial.final.frame,{x:234,y:169,width:813,height:513});
		const geom=()=>page.eval('geo(w)');
		const drag=async(edge,dx,dy)=>{
			const pt=await page.eval(`(()=>{const r=w.element.querySelector('.vo-resize-${edge}').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
			const {x,y}=pt;
			if(ff){await firefox.move(x,y);await firefox.press();await firefox.move(x+dx,y+dy);await firefox.release()}
			else{await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+dx,y:y+dy,button:'left',buttons:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+dx,y:y+dy,button:'left',buttons:0,clickCount:1})}
			await pause(100);return geom();
		};
		const grown=await drag('bottom-right',95,60);
		assert.deepEqual(dimensions(grown),[903,540]);
		assert.deepEqual([grown.frame.x,grown.frame.y],[234,169]);
		const shrunk=await drag('left',800,0);
		assert.deepEqual(dimensions(shrunk),[113,540]);
		assert.equal(shrunk.frame.x+shrunk.frame.width,grown.frame.x+grown.frame.width);
		const minimum=await page.eval('size(1,1,{initial:true})');
		assert.deepEqual(dimensions(minimum),[113,141]);
		const explicit=await page.eval('size(821,489,{initial:true,clientPosition:{x:100,y:150}})');
		assert.deepEqual(dimensions(explicit),[813,483]);
		assert.deepEqual([explicit.client.x,explicit.client.y],[100,150]);
		const key=async(k,mods=0)=>{
			if(ff){if(k==='F8')await firefox.keys([{type:'keyDown',value:'\uE00A'},{type:'keyDown',value:'\uE038'},{type:'keyUp',value:'\uE038'},{type:'keyUp',value:'\uE00A'}]);else await firefox.key(k,mods)}
			else{const codes={F8:119,ArrowRight:39,ArrowDown:40,Enter:13,Escape:27};for(const type of ['keyDown','keyUp'])await page.send('Input.dispatchKeyEvent',{type,key:k,code:k,modifiers:mods,windowsVirtualKeyCode:codes[k]})}
		};
		await key('F8',1);await key('ArrowRight');await key('ArrowRight');await key('ArrowDown');await key('ArrowDown');await key('Enter');
		const keyed=await geom();assert.deepEqual(dimensions(keyed),[823,502]);
		const updated=await page.eval('(()=>{w.setGeometryHints({...hints,widthInc:20});return size(821,489)})()');
		assert.deepEqual(dimensions(updated),[813,483]);
		const cleared=await page.eval('(()=>{w.setGeometryHints();return size(821,489)})()');
		assert.deepEqual(dimensions(cleared),[821,489]);
		await page.eval('(()=>{w.close();return true})()');
		await page.resize(1024,768,dpr);
		await pause(150);
		assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1024,768,dpr]);
		const unparented=await page.eval(`(async()=>{
			const {initialClientPosition}=await import('/src/vgtk/widgets/windowPosition.ts');
			const display=fixtureWm.display;
			const request=mode=>initialClientPosition(mode,730,600,display.monitors(),display.activeMonitor());
			const normal=request('center-on-parent'),center=request('center');
			window.w=fixtureApi.openWindow({title:'Unparented GTK position contract',width:550,height:600,render(){}});
			const first=size(730,600,{initial:true,clientPosition:normal});
			const centered=size(730,600,{initial:true,clientPosition:center});
			w.close();return {first,centered};
		})()`);
		assert.deepEqual(unparented.first.frame,{x:147,y:69,width:730,height:630});
		assert.deepEqual(unparented.first.client,{x:147,y:99,width:730,height:600});
		assert.deepEqual(unparented.centered.client,{x:147,y:84,width:730,height:600});
		const record={engine,dpr,initial,grown,shrunk,minimum,explicit,keyed,updated,cleared,unparented};
		writeFileSync(out+'/'+engine+'-'+dpr+'x.json',JSON.stringify(record,null,2)+'\n');console.log(JSON.stringify(record));
	}
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
