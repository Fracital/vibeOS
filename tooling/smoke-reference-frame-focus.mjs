// Read-only frozen reference: real trusted active and reactivated titlebar clicks.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox';
const engine=ff?'firefox':'chromium';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4613/';
const out=process.env.VIBEOS_FOCUS_OUT??'.parity/default-frame-focus';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
const wait=async(expr,label,timeout=90000)=>{const end=Date.now()+timeout;let v;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(100)}throw Error(label+': '+JSON.stringify(v))};
const owner=()=>page.eval(`(()=>{const el=document.activeElement;const w=el?.closest('.vo-window');return{tag:el?.tagName,classes:el?.className,id:el?.id,window:w?.dataset.windowId??null,active:w?.classList.contains('vo-active')??false,documentFocus:document.hasFocus()}})()`);
const click=async(sel)=>{
 const point=await page.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return {x,y,hit:!!hit&&(e.contains(hit)||(e.classList.contains('vo-window-title')&&hit===e.closest('.vo-titlebar')))}})()`);
 assert(point?.hit,sel+' must be unobscured');
 await page.click(point.x,point.y);
 await pause(200);
};
const check=async(id,expected,label)=>{
 const o=await owner();assert.equal(o.window,id,label+': '+JSON.stringify(o));assert(o.active&&o.documentFocus,label);
 if(expected)assert.equal(o.classes,expected,label);
 const trace=await page.eval('window.frameFocusTrace.slice(-16)');
 assert(trace.some(e=>e.type==='pointerdown'&&e.trusted&&e.window===id),label+' trusted click');
 console.log(JSON.stringify({engine,label,owner:o}));
 return {owner:o,trace};
};
try{
 if(ff){
  firefox=await startFirefox({port:9764,width:1280,height:800,onError:e=>console.error(e)});
  page={eval:firefox.evaluate,resize:dpr=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:1280,height:800},devicePixelRatio:dpr}),goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'}),click:async(x,y)=>{await firefox.move(Math.round(x),Math.round(y));await firefox.press();await firefox.release()}};
 }else{
  browser=await launchBrowser(9763,'frame-focus');const p=await openPage(browser.endpoint);page={...p,resize:dpr=>p.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false})};
 }
 for(const dpr of [1,2]){
  await page.resize(dpr);await page.goto(url);
  await wait('document.querySelector("#vibeos-root")?.dataset.booted==="true"','desktop boot');
  await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await wait('window.vibeosNativeShell?.state()==="native"','native shell');
  if(ff)await firefox.focusContent();
  assert.deepEqual(await page.eval('({w:innerWidth,h:innerHeight,d:devicePixelRatio})'),{w:1280,h:800,d:dpr});
  await page.eval(`(()=>{window.frameFocusTrace=[];for(const type of ['pointerdown','mousedown','pointerup','click','focusin','focusout'])document.addEventListener(type,e=>{const target=e.target;const owner=document.activeElement;frameFocusTrace.push({type,trusted:e.isTrusted,window:target.closest?.('.vo-window')?.dataset.windowId??null,target:target.className,focus:owner?.className,focusWindow:owner?.closest('.vo-window')?.dataset.windowId??null})},true)})()`);
  const results=[];
  const session="document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession";
  await page.eval(`(async()=>{const s=${session};await s.ready;const p='/'+'Vibeos/RenderAtScreenResolution';const q=await s.xfconfQuery(['-c','xsettings','-p',p]);await s.xfconfQuery(['-c','xsettings','-p',p,...(q.code===0?[]:['-n','-t','bool']),'-s','true'])})()`);
  for(const [program,title] of [['xfce4-appfinder','Application Finder'],['xfce4-taskmanager','Task Manager'],['mousepad','Mousepad']]){
   await page.eval(`(async()=>await ${session}.spawn([${JSON.stringify(program)}]))()`);
   const id=await wait(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent.includes(${JSON.stringify(title)}));const c=w?.querySelector('.vo-gtk-holder canvas');if(!c)return null;const r=c.getBoundingClientRect();return c.width===Math.round(r.width*devicePixelRatio)&&c.height===Math.round(r.height*devicePixelRatio)?w.dataset.windowId:null})()`,program+' DPR backing');
   const sel='[data-window-id="'+id+'"]';
   await pause(300);
   await click(sel+' .vo-titlebar .vo-window-title');
   results.push({program,case:'active titlebar',...await check(id,'vo-gtk-holder',program+' '+dpr+'x active titlebar')});
   // A real second GTK toplevel; no test API or synthetic focus calls.
   const awayProgram=program==='mousepad'?'xfce4-taskmanager':'mousepad';
   const awayTitle=program==='mousepad'?'Task Manager':'Mousepad';
   await page.eval(`(async()=>await ${session}.spawn([${JSON.stringify(awayProgram)}]))()`);
   const awayId=await wait(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.dataset.windowId!==${JSON.stringify(id)}&&w.querySelector('.vo-window-title')?.textContent.includes(${JSON.stringify(awayTitle)}));return w?.querySelector('.vo-gtk-holder canvas')?w.dataset.windowId:null})()`,'other native client');
   const awaySel='[data-window-id="'+awayId+'"]';
   await click(awaySel+' .vo-titlebar .vo-window-title');
   assert.equal((await owner()).window,awayId,'other client owns focus');
   // Move the other client only if it covers the target titlebar.
   const covered=await page.eval(`(()=>{const t=document.querySelector(${JSON.stringify(sel+' .vo-window-title')});const r=t.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('.vo-window')?.dataset.windowId!==${JSON.stringify(id)}})()`);
   if(covered){
    // Avoid a double-click action from the preceding trusted title click.
    await pause(650);
    const point=await page.eval(`(()=>{const t=document.querySelector(${JSON.stringify(awaySel+' .vo-window-title')});const r=t.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    if(ff){await firefox.move(point.x,point.y);await firefox.press();await firefox.move(point.x+50,point.y+80);await firefox.move(point.x+250,point.y+290);await firefox.release()}
    else{await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y,button:'none',buttons:0});await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',buttons:1,clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x+50,y:point.y+80,button:'left',buttons:1});await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x+250,y:point.y+290,button:'left',buttons:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+250,y:point.y+290,button:'left',buttons:0,clickCount:1})}
    await pause(300);
    console.log('away moved',await page.eval(`(()=>{const w=document.querySelector(${JSON.stringify(awaySel)});const r=w.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}})()`));
   }
   assert.equal((await owner()).window,awayId,'away focus before activation');
   await click(sel+' .vo-titlebar .vo-window-title');
   results.push({program,case:'reactivate titlebar',...await check(id,'vo-gtk-holder',program+' '+dpr+'x reactivation')});
   await page.eval(`document.querySelector(${JSON.stringify(awaySel+' .vo-window-close')}).click()`);
   await wait(`!document.querySelector(${JSON.stringify(awaySel)})`,'away closed');
   await page.eval(`document.querySelector(${JSON.stringify(sel+' .vo-window-close')}).click()`);
   await wait(`!document.querySelector(${JSON.stringify(sel)})`,'closed');
  }
  writeFileSync(out+'/reference-'+engine+'-'+dpr+'x.json',JSON.stringify({engine,dpr,results},null,2)+'\n');
  console.log('PASS frozen '+engine+' '+dpr+'x all three apps');
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
