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
const out=process.env.VIBEOS_WM_OUT??'.parity/native-wm-contracts';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
try {
	if(ff){
		firefox=await startFirefox({port:9778,width:1280,height:800,onError:console.error});
		page={eval:firefox.evaluate,goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'complete'}),
			resize:(w,h,dpr)=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:w,height:h},devicePixelRatio:dpr})};
	}else{
		browser=await launchBrowser(9777,'native-wm-contracts');
		const p=await openPage(browser.endpoint);
		page={...p,resize:(w,h,dpr)=>p.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false})};
	}
	for(const dpr of [1,2]){
		await page.resize(1280,800,dpr);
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
		if(JSON.stringify(actual)!==JSON.stringify([1280,800,dpr]))await page.resize(1280,800,dpr);
		assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,800,dpr]);
		const checks=await page.eval(`(()=>{const a=document.createElement('input');a.id='prior';
			const prior=fixtureApi.openWindow({title:'Prior',width:300,height:200,x:30,y:60,render(w){w.content.append(a)}});
			const target=document.createElement('div');target.style.cssText='position:absolute;left:450px;top:100px;width:240px;height:100px;background:white';
			const b=document.createElement('input');b.id='logout-input';target.append(b);document.body.append(target);
			prior.focus();a.focus();const result={};const wm=fixtureWm;
			const blocker=wm.grabKeyboard();result.refusedWhileBusy=wm.tryGrabLogoutKeyboard(target)===undefined;blocker();
			const hidden=document.createElement('div');result.unmapped=wm.tryGrabLogoutKeyboard(hidden)===undefined;
			window.releaseLogout=wm.tryGrabLogoutKeyboard(target);
			result.acquired=typeof releaseLogout==='function';result.focused=target.contains(document.activeElement);
			result.refusedSecond=wm.tryGrabLogoutKeyboard(target)===undefined;
			b.focus();result.childFocused=document.activeElement===b;
			window.logoutKeys=[];b.addEventListener('keydown',e=>logoutKeys.push(e.key));return result})()`);
		console.log('grab checks',engine,dpr,checks);
		for(const [k,v] of Object.entries(checks))assert.equal(v,true,k);
		checks.pickerRejected=await page.eval('(async()=>{try{await vibeosGtkWm.pickWindow(AbortSignal.timeout(100));return false}catch{return true}})()');
		assert.equal(checks.pickerRejected,true,'pickerRejected');
		checks.focusGuard=await page.eval('(()=>{document.querySelector("#prior").focus();return document.activeElement?.id==="logout-input"})()');
		assert.equal(checks.focusGuard,true,'focusGuard');
		if(ff)await firefox.key('F4',1);
		else{
			await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'F4',code:'F4',modifiers:1,windowsVirtualKeyCode:115});
			await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'F4',code:'F4',modifiers:1,windowsVirtualKeyCode:115});
		}
		const keyResult=await page.eval(`(()=>{const result={keyDelivered:logoutKeys.includes('F4'),priorSurvives:!!document.querySelector('#prior'),
			pickerBlocked:fixtureGrab.keyboardGrabOwner()==='logout'};releaseLogout();releaseLogout();
			result.restored=document.activeElement?.id==='prior';result.unlocked=fixtureGrab.keyboardGrabOwner()===undefined;
			const again=fixtureWm.tryGrabLogoutKeyboard(document.querySelector('#logout-input').parentElement);
			result.reacquired=typeof again==='function';again();
			const probe=document.createElement('div');probe.tabIndex=-1;probe.style.cssText='position:absolute;width:1px;height:1px;opacity:0;pointer-events:none';
			const unmount=fixtureWm.display.mountPopup('logout-probe',probe,fixtureWm.display.activeMonitor());
			const off=fixtureWm.tryGrabLogoutKeyboard(probe);result.probeFocused=typeof off==='function'&&document.activeElement===probe;off?.();unmount();
			result.probeRestored=document.activeElement?.id==='prior';return result})()`);
		for(const [k,v] of Object.entries(keyResult))assert.equal(v,true,k);
		const record={engine,dpr,checks:{...checks,...keyResult}};
		writeFileSync(out+'/'+engine+'-'+dpr+'x.json',JSON.stringify(record,null,2)+'\n');
		console.log(JSON.stringify(record));
	}
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
