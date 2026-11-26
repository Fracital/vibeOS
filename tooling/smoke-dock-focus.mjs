// Trusted titlebar click then dock hover, with real GTK and HTML clients.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox';
const engine=ff?'firefox':'chromium';
const kind=process.env.VIBEOS_PLACEMENT_KIND??'reference';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4613/';
const out=process.env.VIBEOS_PLACEMENT_OUT??'.parity/dock-focus';
const html=process.env.VIBEOS_DOCK_FOCUS_HTML==='1';
mkdirSync(out,{recursive:true});
const programs=[['mousepad','Mousepad']];
// The HTML mode uses a private route exposing the DesktopAPI; no production fixture.
let browser,firefox,page;
const wait=async(expr,label,timeout=90000)=>{const end=Date.now()+timeout;let v;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(100)}throw Error(label+': '+JSON.stringify(v))};
try{
 if(ff){firefox=await startFirefox({port:9764,width:1280,height:800,onError:e=>console.error(e)});page={eval:firefox.evaluate,resize:dpr=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:1280,height:800},devicePixelRatio:dpr}),goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'}),shot:async name=>{const {data}=await firefox.send('browsingContext.captureScreenshot',{context:firefox.context});const png=Buffer.from(data,'base64');if(name)writeFileSync(name,png);return png}}}
 else {browser=await launchBrowser(9763,'first-map');const p=await openPage(browser.endpoint);page={...p,resize:dpr=>p.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false}),shot:p.screenshot}}
 for(const dpr of process.env.VIBEOS_PLACEMENT_DPR?[Number(process.env.VIBEOS_PLACEMENT_DPR)]:[1,2]){
  await page.resize(dpr);await page.goto(url);
  await wait('document.querySelector("#vibeos-root")?.dataset.booted==="true"','desktop boot');
  await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  await wait('window.vibeosNativeShell?.state()==="native"','native session');
  const viewport=()=>page.eval('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
  const beforeFocus=await viewport();
  if(ff){await firefox.focusContent();await firefox.move(100,100)}
  else await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:100,y:100});
  const afterFocus=await viewport();
  const expectedViewport={width:1280,height:800,dpr};
  if(JSON.stringify(afterFocus)!==JSON.stringify(expectedViewport))await page.resize(dpr);
  assert.deepEqual(await viewport(),expectedViewport,'viewport after native startup and focus');
  const session="document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession";
  const call=code=>page.eval(`(async()=>{const s=${session};return await (${code})(s)})()`);
  await call(`async s=>{await s.ready;const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);return {ratio:await s.xfconfQuery(['-c','xfwm4','-p','/'+'general/placement_ratio']),mode:await s.xfconfQuery(['-c','xfwm4','-p','/'+'general/placement_mode'])}}`);
  const panelProbe=`[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].map(c=>{const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backing:[c.width,c.height]}})`;
  await page.eval(`(()=>{window.dockFocusEvents=[];const snapshot=()=>{const p=document.querySelector('iframe.vo-native-session-frame').contentWindow,e=document.activeElement;return{owner:e?.className,window:e?.closest('.vo-window')?.dataset.windowId??null,active:[...document.querySelectorAll('.vo-window.vo-active')].map(w=>w.dataset.windowId),doc:document.hasFocus(),grab:{...p.grab},temps:Object.values(p.surfaces??{}).filter(s=>s?.isTemp&&s.visible).map(s=>({id:s.id,parent:s.transientParent,x:s.x,y:s.y,w:s.width,h:s.height})),hit:document.elementFromPoint(489,798)?.className}};window.dockFocusSnapshot=snapshot;for(const type of ['focusin','focusout','pointerdown','pointermove','mouseover','mouseout'])document.addEventListener(type,e=>{if(type==='pointermove'&&e.clientX!==489)return;dockFocusEvents.push({type,trusted:e.isTrusted,target:e.target.className,at:performance.now(),...snapshot()})},true);window.dockFocusInterval=setInterval(()=>{const v=snapshot();const key=JSON.stringify(v);if(window.dockFocusPrevious!==key){window.dockFocusPrevious=key;dockFocusEvents.push({type:'state',at:performance.now(),...v})}},25)})()`);
  const panel=await page.eval(panelProbe);console.log('initial panels',JSON.stringify(panel));
  for(const [program,title] of programs){
   const before=await page.eval('[...document.querySelectorAll(".vo-window")].map(w=>w.dataset.windowId)');
   if(html)await page.eval(`(()=>{window.dockFixture=dockFocusTestApi.openWindow({title:'Mousepad focus fixture',width:640,height:480,render(w){const entry=document.createElement('input');entry.id='dock-client';w.content.append(entry)}})})()`);
   else await call(`s=>s.spawn([${JSON.stringify(program)}])`);
   const expression=`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>!${JSON.stringify(before)}.includes(w.dataset.windowId)&&!w.hidden&&w.querySelector('.vo-window-title')?.textContent.includes(${JSON.stringify(title)}));const canvas=w?.querySelector('.vo-gtk-holder canvas,canvas.vo-gtk-surface');if(!canvas){if(w&&${html}){const r=w.getBoundingClientRect();return{id:w.dataset.windowId,frame:{x:r.x,y:r.y,width:r.width,height:r.height}}}return null;}const rect=n=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};const content=rect(canvas);if(canvas.width!==Math.round(content.width*devicePixelRatio)||canvas.height!==Math.round(content.height*devicePixelRatio))return null;return {id:w.dataset.windowId,frame:rect(w),content,backing:[canvas.width,canvas.height],title:w.querySelector('.vo-window-title').textContent,other:[...document.querySelectorAll('.vo-window')].filter(n=>n!==w&&!n.hidden).map(n=>({title:n.querySelector('.vo-window-title')?.textContent,frame:rect(n)}))}})()`;
   const state=await wait(expression,program+' real '+dpr+'x backing');
   const pos=await page.eval(`(()=>{const r=document.querySelector('[data-window-id="${state.id}"] .vo-titlebar').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
   if(ff){await firefox.move(pos.x,pos.y);await firefox.press();await firefox.release()}
   else await page.click(pos.x,pos.y);
   await pause(250);
   const focusBefore=await page.eval('dockFocusSnapshot()');
   assert.equal(focusBefore.window,state.id,'titlebar must focus target client');
   if(ff)await firefox.move(489,798);else await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:489,y:798});
   await pause(1800);
   const after=await page.eval('dockFocusSnapshot()');
   const row={engine,dpr,kind,program,state,before:focusBefore,after,events:await page.eval('dockFocusEvents')};
   writeFileSync(`${out}/${kind}-${engine}-${dpr}x.json`,JSON.stringify(row,null,2)+'\n');
   console.log(JSON.stringify({engine,dpr,kind,before:focusBefore,after}));
   await page.shot(`${out}/${kind}-${engine}-${dpr}x.png`);
   if(kind==='fixed'||kind==='reference'){
    assert.equal(after.window,state.id,'hover keeps focus in active client');
    assert(after.doc&&after.active.includes(state.id),'document and frame active');
    const trace=row.events;
    assert(trace.some(e=>e.type==='pointermove'&&e.trusted),'trusted move');
    assert(trace.some(e=>e.temps.length>0&&e.grab.window===null),'real ungrabbed tooltip observed');
   }
   // A real applications menu must still be keyboard-focusable.
   if(kind==='fixed'){
    const click=async(x,y)=>{if(ff){await firefox.move(x,y);await firefox.press();await firefox.release()}else await page.click(x,y)};
    await click(45,13);
    await wait('dockFocusSnapshot().grab.window!==null && dockFocusSnapshot().owner==="vo-gtk-surface"','real grabbed panel menu owns keys',5000);
    const menu=await page.eval('dockFocusSnapshot()');
    if(ff)await firefox.key('Escape');else{await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})}
    await wait('dockFocusSnapshot().grab.window===null','Escape closes menu',5000);
    writeFileSync(`${out}/${kind}-${engine}-${dpr}x-menu.json`,JSON.stringify({menu,closed:await page.eval('dockFocusSnapshot()')},null,2)+'\n');
   }
   await page.eval(`document.querySelector('[data-window-id="${state.id}"] .vo-window-close').click()`);
   await wait(`!document.querySelector('[data-window-id="${state.id}"]')`,'close');
  }
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
