// Trusted window selection through the WM-wide crosshair, never guest PID guessing.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
const out=process.env.VIBEOS_PICK_OUT??'.parity/pick-window';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4601/dock-focus-test/';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
const until=async(expr,label,timeout=90000)=>{const end=Date.now()+timeout;let v;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(100)}throw Error(label+': '+JSON.stringify(v))};
const click=async(x,y)=>{if(ff){await firefox.move(x,y);await firefox.press();await firefox.release()}else await page.click(x,y)};
const key=async(key)=>{if(ff)await firefox.key(key);else{await page.send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:27});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:27})}};
const probe=()=>page.eval(`(()=>({owner:document.activeElement?.className,ownerId:document.activeElement?.id,active:[...document.querySelectorAll('.vo-window.vo-active')].map(e=>e.dataset.windowId),overlay:!!document.querySelector('.vo-window-picker'),events:window.pickEvents.slice()}))()`);
try{
 if(ff){firefox=await startFirefox({port:9764,width:1280,height:800,onError:console.error});page={eval:firefox.evaluate,resize:dpr=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:1280,height:800},devicePixelRatio:dpr}),goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'})}}
 else{browser=await launchBrowser(9763,'pick-window');const p=await openPage(browser.endpoint);page={...p,resize:dpr=>p.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false})}}
 for(const dpr of [1,2]){
  await page.resize(dpr);await page.goto(url);
  await until('document.querySelector("#vibeos-root")?.dataset.booted==="true"','boot');
  await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await until('window.vibeosNativeShell?.state()==="native"','native shell');
  if(ff)await firefox.focusContent();
  assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,800,dpr]);
  const session="document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession";
  await page.eval(`(async()=>{const s=${session};await s.ready;const p='/'+'Vibeos/RenderAtScreenResolution';const q=await s.xfconfQuery(['-c','xsettings','-p',p]);await s.xfconfQuery(['-c','xsettings','-p',p,...(q.code===0?[]:['-n','-t','bool']),'-s','true']);await s.spawn(['mousepad'])})()`);
  const gtk=await until(`(()=>{const e=[...document.querySelectorAll('.vo-window[data-gtk-surface]')].find(w=>w.querySelector('.vo-window-title')?.textContent.includes('Mousepad'));const c=e?.querySelector('.vo-gtk-holder canvas');return c&&c.width===Math.round(c.getBoundingClientRect().width*devicePixelRatio)&&c.height===Math.round(c.getBoundingClientRect().height*devicePixelRatio)?{kind:'gtk',surfaceId:Number(e.dataset.gtkSurface),windowId:e.dataset.windowId}:null})()`,'GTK frame');
  const html=await page.eval(`(()=>{window.pickEvents=[];const events=['pointerdown','pointerup','mousedown','mouseup','click'];const api=dockFocusTestApi;window.pickFixture=api.openWindow({title:'Picker fixture',x:35,y:90,width:230,height:245,render(w){
   const input=document.createElement('input');input.id='pick-input';w.content.append(input);
   const button=document.createElement('button');button.id='pick-button';button.textContent='Pick target';w.content.append(button);
   const iframe=document.createElement('iframe');iframe.id='pick-iframe';iframe.sandbox='allow-scripts';iframe.style.cssText='display:block;width:200px;height:100px;border:0';iframe.srcdoc='<button id="b" style="width:180px;height:80px">Embedded target</button><script>for(const t of ["pointerdown","pointerup","mousedown","mouseup","click"])document.addEventListener(t,e=>parent.postMessage({pickerEvent:t},"*"))<'+ '/script>';w.content.append(iframe);
   for(const t of events)w.element.addEventListener(t,e=>pickEvents.push({type:t,where:'html',trusted:e.isTrusted}),true);
  }});window.addEventListener('message',e=>{if(e.source===document.querySelector('#pick-iframe')?.contentWindow&&e.data?.pickerEvent)pickEvents.push({type:e.data.pickerEvent,where:'iframe'})});
  const gtk=document.querySelector('[data-window-id="${gtk.windowId}"]');for(const t of events)gtk.addEventListener(t,e=>pickEvents.push({type:t,where:'gtk',trusted:e.isTrusted}),true);
  return {kind:'html',windowId:pickFixture.element.dataset.windowId}})()`);
  const point=async sel=>page.eval(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const input=await point('#pick-input');await click(input.x,input.y);
  assert.equal((await probe()).ownerId,'pick-input');
  const results=[];
  const start=async()=>{await page.eval(`(()=>{pickEvents.length=0;window.pickAbort=new AbortController();window.pickResult={done:false};window.vibeosGtkWm.pickWindow(pickAbort.signal).then(value=>pickResult={done:true,value},error=>pickResult={done:true,error:String(error)});return true})()`);await until('!!document.querySelector(".vo-window-picker")','picker shield');assert.equal(await page.eval('getComputedStyle(document.querySelector(".vo-window-picker")).cursor'),'crosshair')};
  const finish=async(label,expected)=>{
   const r=await until('pickResult.done?pickResult:null',label,5000);
   assert.deepEqual(r.value,expected,label);
   const p=await probe();assert.equal(p.overlay,false,label+' cleanup');assert.equal(p.ownerId,'pick-input',label+' previous focus');assert(p.active.includes(html.windowId),label+' no activation');
   assert.deepEqual(p.events,[],label+' consumed input');results.push({label,result:r.value,...p});console.log(JSON.stringify({engine,dpr,label,result:r.value}));
  };
  const choose=async(label,x,y,expected)=>{await start();assert.equal(await page.eval(`document.elementFromPoint(${x},${y}).className`),'vo-window-picker','shield hit');await click(x,y);await finish(label,expected)};
  for(const [label,sel,expected] of [['GTK title','[data-window-id="'+gtk.windowId+'"] .vo-window-title',gtk],['GTK client','[data-window-id="'+gtk.windowId+'"] .vo-gtk-holder',gtk],['HTML title','[data-window-id="'+html.windowId+'"] .vo-window-title',html],['HTML button','#pick-button',html],['sandbox iframe','#pick-iframe',html]]){
   const p=await point(sel);await choose(label,p.x,p.y,expected)
  }
  await choose('desktop',1100,600,null);
  await choose('panel',45,13,null);
  await start();await key('Escape');await finish('Escape',null);
  await start();await page.eval('pickAbort.abort()');await finish('abort',null);
  await start();assert.equal(await page.eval('vibeosGtkWm.pickWindow().then(()=>false,()=>true)'),true,'concurrent request rejected');await page.eval('pickAbort.abort()');await finish('concurrent abort',null);
  assert.equal(await page.eval('(()=>{const a=new AbortController();a.abort();return vibeosGtkWm.pickWindow(a.signal)})()'),null,'pre-aborted');
  assert.equal(await page.eval('!!document.querySelector(".vo-window-picker")'),false);
  // A normal click after cleanup must reach the client again.
  const button=await point('#pick-button');await click(button.x,button.y);
  assert((await probe()).events.some(e=>e.type==='click'&&e.where==='html'&&e.trusted),'normal input restored');
  await page.eval('pickFixture.close()');
  writeFileSync(out+'/'+engine+'-'+dpr+'x.json',JSON.stringify({engine,dpr,gtk,html,results},null,2)+'\n');
  console.log('PASS '+engine+' '+dpr+'x picker');
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
