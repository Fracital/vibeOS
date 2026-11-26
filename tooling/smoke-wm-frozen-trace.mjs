// Read-only frozen reference trace: observe trusted input and Broadway configure commands.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4613/';
const out=process.env.VIBEOS_WM_OUT??'.parity/wm-followup';
const candidate=process.env.WM_TRACE_CANDIDATE==='1';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
const wait=async(expr,label,timeout=90000)=>{const end=Date.now()+timeout;let v;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(100)}throw Error(label+': '+JSON.stringify(v))};
const session="document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession";
const framePage=session.replace('.vibeosSession','');
const probe=title=>`(()=>{const e=[...document.querySelectorAll('.vo-window[data-gtk-surface]')].find(w=>!w.hidden&&w.querySelector('.vo-window-title')?.textContent.includes(${JSON.stringify(title)}));if(!e)return null;const c=e.querySelector('.vo-gtk-holder canvas');if(!c)return null;const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const client=rect(c);if(c.width!==Math.round(client.width*devicePixelRatio)||c.height!==Math.round(client.height*devicePixelRatio))return null;return {id:e.dataset.windowId,frame:rect(e),client,backing:[c.width,c.height]}})()`;
const settled=async(title)=>{let last;for(let i=0;i<30;i++){const state=await wait(probe(title),title);if(last&&JSON.stringify(last)===JSON.stringify(state))return state;last=state;await pause(250)}throw Error('unsettled '+title)};
const trace=`(()=>{const p=${framePage};p.wmTrace=[];for(const n of ['cmdCreateSurface','cmdMoveResizeSurface','cmdShowSurface','cmdSetTransientFor']){const f=p[n];if(typeof f==='function')p[n]=function(...args){p.wmTrace.push({n,args:args.slice(0,7),t:performance.now()});return f.apply(this,args)}};return true})()`;
try{
 if(ff){firefox=await startFirefox({port:9784,width:1280,height:850,onError:console.error});page={eval:firefox.evaluate,resize:(w,h)=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:w,height:h},devicePixelRatio:1}),goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'})}}
 else{browser=await launchBrowser(9783,'wm-frozen-trace');const p=await openPage(browser.endpoint);page={...p,resize:(w,h)=>p.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false})}}
 await page.resize(1280,850);await page.goto(url);await wait('document.querySelector("#vibeos-root")?.dataset.booted==="true"','boot');
 await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await wait('window.vibeosNativeShell?.state()==="native"','native shell');
 if(ff)await firefox.focusContent();else await page.send('Page.bringToFront');
 await page.eval(`(async()=>{const s=${session};await s.ready;const p='/'+'Vibeos/RenderAtScreenResolution';const q=await s.xfconfQuery(['-c','xsettings','-p',p]);await s.xfconfQuery(['-c','xsettings','-p',p,...(q.code===0?[]:['-n','-t','bool']),'-s','true'])})()`);
 if(!candidate)await page.eval(trace);
 else await page.eval(`(()=>{window.wmTrace=[];for(const n of ['vgtk:move-request','vgtk:resize-request'])document.addEventListener(n,e=>{const t=e.target,w=t.closest('.vo-window');if(w)wmTrace.push({n,detail:e.detail,hidden:t.hidden,frame:w.getBoundingClientRect().toJSON(),t:performance.now()})},true);new MutationObserver(records=>{for(const r of records){const w=r.target;if(w instanceof HTMLElement&&w.matches('.vo-window:has([data-native-port=gtk-client])'))wmTrace.push({n:'frame-style',before:r.oldValue,after:w.getAttribute('style'),frame:w.getBoundingClientRect().toJSON(),t:performance.now()})}}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['style'],attributeOldValue:true});return true})()`);
 if(process.env.WM_TRACE_GTK_CLIENT==='1'){
  const runs=[];
  for(const [x,y] of [[40,40],[200,200],[0,0]]){
   await page.eval(`(async()=>await ${session}.spawn(['gtk-client','--theme','Arc','--font','DejaVu Sans 10','--title','WM move probe','--x',${JSON.stringify(String(x))},'--y',${JSON.stringify(String(y))}]))()`);
   const mapped=candidate?await wait(`(()=>{const c=document.querySelector('[data-native-port=gtk-client]'),w=c?.closest('.vo-window');if(!w||!c.querySelector('.g-entry'))return null;const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const frame=rect(w);if(frame.width!==360||frame.height!==230)return null;return {id:w.dataset.windowId,frame,client:rect(c)}})()`,'gtk-client native frame'):await settled('WM move probe');
   await pause(300);
   runs.push({request:{x,y},mapped,trace:await page.eval(candidate?'window.wmTrace':`${framePage}.wmTrace`)});
   await page.eval(`document.querySelector('[data-window-id="${mapped.id}"] .vo-window-close').click()`);await pause(500);
   await page.eval(candidate?'window.wmTrace=[];true':`${framePage}.wmTrace=[];true`);
  }
  writeFileSync(out+'/gtk-client-'+(candidate?'candidate':'frozen')+'-trace.json',JSON.stringify({engine,runs},null,2)+'\n');console.log(JSON.stringify({engine,runs}));
 }else if(!ff){
  await page.resize(1024,768);await pause(1000);
  assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1024,768,1]);
  await page.eval(`(async()=>await ${session}.spawn(['xfce4-notifyd-config']))()`);
  const mapped=await settled('Notifications');const result={engine,mapped,trace:await page.eval(`${framePage}.wmTrace`)};
  assert.deepEqual(mapped.frame,{x:147,y:69,width:730,height:630});
  assert.deepEqual(mapped.client,{x:147,y:99,width:730,height:600});
  const created=result.trace.find(row=>row.n==='cmdCreateSurface'&&row.args[3]===730&&row.args[4]===600&&!row.args[5]);
  assert.ok(created,'730x600 normal toplevel');
  const id=created.args[0];
  const beforeMap=result.trace.slice(result.trace.indexOf(created)+1,result.trace.findIndex(row=>row.n==='cmdShowSurface'&&row.args[0]===id));
  assert.ok(!beforeMap.some(row=>row.args[0]===id&&(row.n==='cmdSetTransientFor'||(row.n==='cmdMoveResizeSurface'&&row.args[1]))),'no explicit client position or parent');
  writeFileSync(out+'/notifyd-frozen-trace.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
 }else{
  await page.resize(1280,850);assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,850,1]);
  await firefox.move(45,13);await firefox.press();await firefox.release();await pause(500);
  await firefox.move(65,68);await firefox.press();await firefox.release();
  const initial=await settled('Terminal');
  await page.eval(`(()=>{const e=document.querySelector('[data-window-id="${initial.id}"]');window.dragTrace=[];for(const n of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])window.addEventListener(n,event=>{const r=e.getBoundingClientRect();dragTrace.push({n,x:event.clientX,y:event.clientY,buttons:event.buttons,target:event.target?.className,frame:[r.x,r.y,r.width,r.height],t:performance.now()})},true);const obs=new MutationObserver(()=>{const r=e.getBoundingClientRect();dragTrace.push({n:'frame',frame:[r.x,r.y,r.width,r.height],t:performance.now()})});obs.observe(e,{attributes:true,attributeFilter:['style']});return true})()`);
  const x=initial.frame.x+initial.frame.width-3,y=initial.frame.y+initial.frame.height-3;
  await firefox.move(x,y);await firefox.press();for(let i=1;i<=10;i++)await firefox.move(x+96*i/10,y+68*i/10);await firefox.release();
  const resized=await settled('Terminal');
  const result={engine,initial,resized,drag:await page.eval('dragTrace'),trace:await page.eval(`${framePage}.wmTrace`)};
  assert.deepEqual(initial.frame,{x:234,y:169,width:813,height:513});
  assert.deepEqual(initial.client,{x:234,y:199,width:813,height:483});
  assert.deepEqual(resized.frame,{x:234,y:169,width:903,height:570});
  assert.deepEqual(resized.client,{x:234,y:199,width:903,height:540});
  const press=result.drag.find(row=>row.n==='pointerdown');
  const release=result.drag.find(row=>row.n==='pointerup');
  assert.ok(press&&release);
  assert.deepEqual([release.x-press.x,release.y-press.y],[96,68]);
  assert.ok(press.target.includes('vo-resize-bottom-right'));
  writeFileSync(out+'/terminal-frozen-trace.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
