// Real desktop WM provider smoke. Use the lite Astro dev server and an
// isolated browser. The fixture boots the ordinary desktop in a blank
// same-origin document, not a replacement WM.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause,decodePng} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox';
const engine=ff?'firefox':'chromium';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4617/';
const out=process.env.VIBEOS_WM_OUT??'.parity/wm-followup/corner-fixture';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
try {
	if(ff){
		firefox=await startFirefox({port:9788,width:1280,height:850,onError:console.error});
		page={shot:async()=>Buffer.from((await firefox.send('browsingContext.captureScreenshot',{context:firefox.context})).data,'base64'),eval:firefox.evaluate,goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'complete'}),
			resize:(w,h,dpr)=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:w,height:h},devicePixelRatio:dpr})};
	}else{
		browser=await launchBrowser(9787,'corner-fixture');
		const p=await openPage(browser.endpoint);
		page={...p,shot:p.screenshot,resize:(w,h,dpr)=>p.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false})};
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
		const rect=await page.eval(`(()=>{
			window.w=fixtureApi.openWindow({title:'Corner compositing contract',x:234,y:169,width:813,height:493,render(){}});
			w.focus();
			window.content=w.content;window.content.style.backgroundColor='rgb(206,206,206)';
			const r=w.element.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};
		})()`);
		const draw=async(kind,css='')=>{
			await page.eval(`(()=>{
				const c=w.content;c.replaceChildren();c.classList.toggle('vo-gtk-content',${JSON.stringify(kind)}==='canvas');
				const root=document.createElement('div');
				if(${JSON.stringify(kind)}==='canvas'){
					root.className='vo-gtk-holder';const canvas=document.createElement('canvas');canvas.className='vo-gtk-surface';
					canvas.width=c.clientWidth*devicePixelRatio;canvas.height=c.clientHeight*devicePixelRatio;
					canvas.style.width=c.clientWidth+'px';canvas.style.height=c.clientHeight+'px';const ctx=canvas.getContext('2d');ctx.fillStyle='rgb(206,206,206)';ctx.fillRect(0,0,canvas.width,canvas.height);root.append(canvas);
				}else{
					root.dataset.nativePort='fixture';root.style.cssText='width:100%;height:100%;overflow:hidden;background:rgb(246,245,244);'+${JSON.stringify(css)};
					const child=document.createElement('div');child.style.cssText='width:100%;height:100%;background:rgb(206,206,206)';root.append(child);
				}
				c.append(root);return true;
			})()`);
			await pause(200);return decodePng(await page.shot());
		};
		const ref=await draw('canvas');
		const variants={baseline:'',isolate:'isolation:isolate',holder:'position:absolute;inset:0;isolation:isolate',layer:'transform:translateZ(0)',paint:'contain:paint',holderLayer:'position:absolute;inset:0;isolation:isolate;transform:translateZ(0)'};
		const results={};
		for(const [name,css] of Object.entries(variants)){
			const pic=await draw('html',css);
			let diff=0,right=0;
			for(let y=rect.y*dpr;y<(rect.y+rect.h)*dpr;y++)for(let x=rect.x*dpr;x<(rect.x+rect.w)*dpr;x++){
				const i=(y*pic.width+x)*4;if(!pic.data.subarray(i,i+4).equals(ref.data.subarray(i,i+4))){diff++;if(y>=(rect.y+rect.h-12)*dpr&&x>=(rect.x+rect.w-12)*dpr)right++}
			}
			results[name]={diff,right};
		}
		const record={engine,dpr,rect,results};
		writeFileSync(out+'/'+engine+'-'+dpr+'x.json',JSON.stringify(record,null,2)+'\n');console.log(JSON.stringify(record));
	}
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
