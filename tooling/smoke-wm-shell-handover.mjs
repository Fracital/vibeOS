// Actual shell exchange regression. Uses the same public windowtest app
// and session-death path as the unchanged release shell gate.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4617/?wm=1',out=process.env.WM_TAKEOVER_OUT??'.parity/takeover-strut/fixed.json';
const dprs=(process.env.WM_DPRS??'1,2').split(',').map(Number);
mkdirSync(dirname(out),{recursive:true});
let browser,firefox,page;
const wait=async(expr,label,timeout=60000)=>{let v;const end=Date.now()+timeout;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(50)}throw Error(label+': '+JSON.stringify(v))};
const state=`(()=>{const root=document.querySelector('#vibeos-root'),w=document.querySelector('.vo-window:has(.vo-app-demo)');if(!root||!w)return null;const r=w.getBoundingClientRect();return {shell:root.dataset.nativeShell,api:window.vibeosNativeShell?.state(),bounds:{x:r.x,y:r.y,width:r.width,height:r.height},area:Object.fromEntries(['top','right','bottom','left'].map(edge=>[edge,parseFloat(getComputedStyle(root).getPropertyValue('--vo-workarea-'+edge))||0]))}})()`;
try{
 if(ff){firefox=await startFirefox({port:9784,width:1280,height:800,onError:console.error});page={eval:firefox.evaluate,goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'}),resize:dpr=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:1280,height:800},devicePixelRatio:dpr})}}
 else{browser=await launchBrowser(9783,'takeover-strut');const p=await openPage(browser.endpoint);page={...p,resize:dpr=>p.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false})}}
 const runs=[];
 for(const dpr of dprs){
  await page.resize(dpr);await page.goto(url);await wait('document.querySelector("#vibeos-root")?.dataset.booted==="true"&&!!window.vibeosApps','desktop boot');
  assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,800,dpr]);
  assert.equal(await page.eval('window.vibeosApps.open("windowtest")'),true);
  const before=await wait(state,'existing window');assert.notEqual(before.api,'native');assert.equal(before.area.top,0);
  await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await wait(`(()=>{const s=${state};return s?.api==='native'&&s.area.top===27?s:null})()`,'native takeover and strut');
  await pause(500);const after=await page.eval(state);
  assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,800,dpr]);
  assert.deepEqual(before.bounds,{x:0,y:0,width:500,height:270});
  assert.deepEqual(after.bounds,before.bounds,'existing HTML window survives native strut');
  // A new window must still respect the real panel workarea.
  const firstId=await page.eval('document.querySelector(".vo-window:has(.vo-app-demo)").dataset.windowId');
  assert.equal(await page.eval('window.vibeosApps.open("windowtest")'),true);
  const later=await wait(`(()=>{const w=[...document.querySelectorAll('.vo-window:has(.vo-app-demo)')].find(n=>n.dataset.windowId!==${JSON.stringify(firstId)});if(!w)return null;const r=w.getBoundingClientRect();return {id:w.dataset.windowId,x:r.x,y:r.y,width:r.width,height:r.height}})()`,'post-takeover window');
  assert.ok(later.y>=after.area.top,'new window respects panel strut');
  assert.equal(await page.eval(`window.vibeosNativeShell.setMaximized(${JSON.stringify(later.id)},true)`),true);
  const maximized=await wait(`(()=>{const w=document.querySelector('[data-window-id="'+${JSON.stringify(later.id)}+'"]');if(!w?.classList.contains('vo-maximized'))return null;const r=w.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`,'maximized window');
  assert.deepEqual(maximized,{x:after.area.left,y:after.area.top,width:1280-after.area.left-after.area.right,height:800-after.area.top-after.area.bottom});
  assert.equal(await page.eval(`window.vibeosNativeShell.close(${JSON.stringify(later.id)})`),true);
  await page.eval(`(()=>{const f=[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}});if(!f)return false;f.contentWindow.location.replace('about:blank');return true})()`);
  await wait(`(()=>{const s=${state};return s?.api==='legacy'&&s.area.top>0?s:null})()`,'legacy shell restoration');
  await pause(350);const restored=await page.eval(state);
  assert.deepEqual(restored.bounds,before.bounds,'existing HTML window survives legacy restoration');
  const record={engine,dpr,before,after,later,maximized,restored};runs.push(record);writeFileSync(out,JSON.stringify(runs,null,2)+'\n');console.log(JSON.stringify(record));
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
