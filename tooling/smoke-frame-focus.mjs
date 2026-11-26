// Real trusted frame clicks, not synthetic focus() calls from the harness.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox';
const engine=ff?'firefox':'chromium';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4601/frame-focus-test/';
const out=process.env.VIBEOS_FOCUS_OUT??'.parity/rebased-focus';
const enabled=new URL(url).searchParams.get('xfwm-upstream-frame-focus')!=='1';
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
const switchAway=async()=>{
 await page.eval(`(()=>{window.awayFixture=frameFocusTestApi.openWindow({title:'Other client',x:35,y:60,width:240,height:160,render(win){const input=document.createElement('input');input.id='other-client';win.content.append(input)}})})()`);
 await click('#other-client');
 const o=await owner();assert.equal(o.id,'other-client','trusted client click switches focus');
 await pause(400);
};
const closeAway=()=>page.eval('awayFixture.close()');
const check=async(id,expected,label,requireOwner=true)=>{
 if(!requireOwner){
  const o=await owner();
  const active=await page.eval(`document.querySelector('[data-window-id="${id}"]')?.classList.contains('vo-active')`);
  assert(active&&o.documentFocus,label+' legacy activation');
  const trace=await page.eval('window.frameFocusTrace.slice(-16)');
  assert(trace.some(e=>e.type==='pointerdown'&&e.trusted&&e.window===id),label+' trusted click');
  console.log(JSON.stringify({engine,label,owner:o}));
  return {owner:o,trace,active};
 }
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
   results.push({program,case:'active titlebar',...await check(id,'vo-gtk-holder',program+' '+dpr+'x active titlebar',enabled)});
   await switchAway();
   await click(sel+' .vo-titlebar .vo-window-title');
   results.push({program,case:'reactivate titlebar',...await check(id,'vo-gtk-holder',program+' '+dpr+'x reactivation',enabled)});
   await closeAway();
   await page.eval(`document.querySelector(${JSON.stringify(sel+' .vo-window-close')}).click()`);
   await wait(`!document.querySelector(${JSON.stringify(sel)})`,'closed');
  }
  // Same HTML toplevel mechanism as sessionPage, with two native-like inputs.
  // A fresh plain client with no remembered focus uses its client container.
  await page.eval(`(()=>{window.focusFixture=frameFocusTestApi.openWindow({title:'Client focus fixture',width:480,height:240,render(win){const first=document.createElement('input');first.id='first-client';const second=document.createElement('input');second.id='second-client';win.content.append(first,second)}})})()`);
  const id=await page.eval('focusFixture.element.dataset.windowId'),sel='[data-window-id="'+id+'"]';
  await switchAway();await click(sel+' .vo-window-title');
  if(enabled)results.push({case:'no remembered client',...await check(id,'vo-window-content','HTML '+dpr+'x fallback')});
  else{
   assert.equal(await page.eval('focusFixture.content.hasAttribute("tabindex")'),false,'upstream escape hatch does not assign client tabindex');
   results.push({case:'upstream title',owner:await owner()});
  }
  await closeAway();
  await click('#first-client');assert.equal((await owner()).id,'first-client');
  await click('#second-client');assert.equal((await owner()).id,'second-client','client click preserves natural focus');
  if(enabled){
   await click(sel+' .vo-window-title');assert.equal((await owner()).id,'second-client','active titlebar preserves last input');
   await switchAway();await click(sel+' .vo-window-title');
   const remembered=await check(id,'','HTML '+dpr+'x remembered input');assert.equal(remembered.owner.id,'second-client');results.push({case:'remembered input',...remembered});
   await closeAway();
  }
  await click(sel+' .vo-window-maximize');
  assert(await page.eval('focusFixture.isMaximized()'),'maximize click still works');
  if(enabled)assert.equal((await owner()).id,'second-client','maximize control preserves client focus');
  await click(sel+' .vo-window-maximize');
  assert(!await page.eval('focusFixture.isMaximized()'),'unmaximize click still works');
  if(enabled)assert.equal((await owner()).id,'second-client');
  // Trusted right-edge resize: preserve remembered client in the activated frame.
  await click('#second-client');
  const grip=await page.eval(`(()=>{const e=focusFixture.element.querySelector('.vo-resize-right'),r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,width:focusFixture.element.offsetWidth}})()`);
  if(ff){await firefox.move(Math.round(grip.x),Math.round(grip.y));await firefox.press();await firefox.move(Math.round(grip.x+40),Math.round(grip.y));await firefox.release()}
  else{await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:grip.x,y:grip.y,button:'none',buttons:0});await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x:grip.x,y:grip.y,button:'left',buttons:1,clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:grip.x+40,y:grip.y,button:'left',buttons:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:grip.x+40,y:grip.y,button:'left',buttons:0,clickCount:1})}
  await pause(200);
  const resized=await page.eval('focusFixture.element.offsetWidth');assert(resized>grip.width,'trusted grip resizes the window');
  if(enabled)assert.equal((await owner()).id,'second-client','resize preserves client focus');
  results.push({case:'resize',widthBefore:grip.width,widthAfter:resized,owner:await owner()});
  await page.eval('focusFixture.close()');
  await page.eval(`(()=>{window.fixedFixture=frameFocusTestApi.openWindow({title:'Fixed fixture',resizable:false,width:360,height:180,render(){}})})()`);
  assert.equal(await page.eval('fixedFixture.element.querySelectorAll(".vo-resize").length'),0,'fixed frame has no grips');
  await page.eval('fixedFixture.close()');
  writeFileSync(out+'/'+(enabled?'on':'off')+'-'+engine+'-'+dpr+'x.json',JSON.stringify({engine,dpr,enabled,results},null,2)+'\n');
  console.log('PASS '+engine+' '+dpr+'x '+(enabled?'default native and HTML frame focus':'upstream native and HTML controls'));
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
