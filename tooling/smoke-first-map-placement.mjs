// Real first maps against the frozen production desktop and a staged candidate.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause,decodePng} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox';
const engine=ff?'firefox':'chromium';
const kind=process.env.VIBEOS_PLACEMENT_KIND??'reference';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4613/';
const out=process.env.VIBEOS_PLACEMENT_OUT??'.parity/rebased-placement';
mkdirSync(out,{recursive:true});
const samples=[];
const programs=[['xfce4-appfinder','Application Finder'],['mousepad','Mousepad']];
const expectedFrames={'xfce4-appfinder':{x:350,y:174,width:580,height:452},mousepad:{x:320,y:145,width:640,height:510}};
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
  const settings=await call(`async s=>{await s.ready;const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);return {ratio:await s.xfconfQuery(['-c','xfwm4','-p','/'+'general/placement_ratio']),mode:await s.xfconfQuery(['-c','xfwm4','-p','/'+'general/placement_mode'])}}`);
  const panelProbe=`[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].map(c=>{const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backing:[c.width,c.height]}})`;
  const dockEndpoint=`(()=>{const panels=${panelProbe};const docks=panels.filter(p=>p.y>400&&p.width>100);return docks.length>0&&(docks.every(p=>p.y>=797)||docks.some(p=>p.y===751&&p.height===49))&&panels.some(p=>p.y===0&&p.width===1280)&&panels.every(p=>p.backing[0]===Math.round(p.width*devicePixelRatio)&&p.backing[1]===Math.round(p.height*devicePixelRatio))?panels:null})()`;
  const panel=await page.eval(panelProbe);console.log('initial panels',JSON.stringify(panel));
  for(const [program,title] of programs){
   const before=await page.eval('[...document.querySelectorAll(".vo-window")].map(w=>w.dataset.windowId)');
   await call(`s=>s.spawn([${JSON.stringify(program)}])`);
   const expression=`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>!${JSON.stringify(before)}.includes(w.dataset.windowId)&&!w.hidden&&w.querySelector('.vo-window-title')?.textContent.includes(${JSON.stringify(title)}));const canvas=w?.querySelector('.vo-gtk-holder canvas,canvas.vo-gtk-surface');if(!canvas)return null;const rect=n=>{const r=n.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};const content=rect(canvas);if(canvas.width!==Math.round(content.width*devicePixelRatio)||canvas.height!==Math.round(content.height*devicePixelRatio))return null;return {id:w.dataset.windowId,frame:rect(w),content,backing:[canvas.width,canvas.height],title:w.querySelector('.vo-window-title').textContent,other:[...document.querySelectorAll('.vo-window')].filter(n=>n!==w&&!n.hidden).map(n=>({title:n.querySelector('.vo-window-title')?.textContent,frame:rect(n)}))}})()`;
   const state=await wait(expression,program+' real '+dpr+'x backing');
   // Move the real pointer over the dock edge so both sides can settle
   // at the same naturally shown endpoint rather than a partial slide.
   const move=(x,y)=>ff?firefox.move(x,y):page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
   await move(489,798);
   await pause(1500);console.log('panels after map',JSON.stringify(await page.eval(panelProbe)));
   await wait(dockEndpoint,'dock endpoint after first map',10000).catch(async e=>{console.log('dock probe',JSON.stringify(await page.eval(panelProbe)));throw e});
   await pause(1000);
   let previous, previousPanel, png, panelSettled;
   for(let attempt=0;attempt<30;attempt++){
    panelSettled=await page.eval(dockEndpoint);
    assert.ok(panelSettled,'dock must be at an endpoint');
    assert.deepEqual(await viewport(),expectedViewport,'viewport at capture');
    const shot=await page.shot();
    const decoded=decodePng(shot);
    assert.equal(decoded.width,1280*dpr,'PNG physical width');
    assert.equal(decoded.height,800*dpr,'PNG physical height');
    if(previous&&previousPanel===JSON.stringify(panelSettled)&&previous.data.equals(decoded.data)){png=shot;break}
    previous=decoded;previousPanel=JSON.stringify(panelSettled);
    await pause(1000);
   }
   assert.ok(png,'full viewport did not settle');
   const settled=await page.eval(expression);
   assert.deepEqual(settled.frame,state.frame,'first-map stable');
   const row={kind,engine,dpr,program,panel,panelSettled,beforeFocus,afterFocus,settings,...state};
   samples.push(row);console.log(JSON.stringify(row));writeFileSync(`${out}/${kind}-${engine}.json`,JSON.stringify(samples,null,2)+'\n');
   writeFileSync(`${out}/${kind}-${engine}-${dpr}x-${program}.png`,png);
   await page.eval(`document.querySelector('[data-window-id="${state.id}"] .vo-window-close').click()`);
   await wait(`!document.querySelector('[data-window-id="${state.id}"]')`,'close');
  }
  if(kind==='fixed' && await page.eval('!!window.placementTestApi')){
   // Requisition negotiation through the same DesktopAPI used by vgtk.
   // No application-specific placement hints are passed.
   for(const [w,h] of [[400,600],[640,480]]){
    const geometry=await page.eval(`(()=>{const win=placementTestApi.openWindow({title:'Client requisition',width:${w},height:${h},render(){}});const r=()=>{const b=win.element.getBoundingClientRect();return{x:b.x,y:b.y,width:b.width,height:b.height}};const initial=r();const client=win.content.getBoundingClientRect();win.setSize(${w}+initial.width-client.width,${h}+initial.height-client.height,{initial:true});const final=r();win.setSize(final.width,final.height-10);const later=r();win.close();return {initial,final,later}})()`);
    const expected={x:Math.round((1280-w)/2),y:Math.round((800-h-30)/2),width:w,height:h+30};
    assert.deepEqual(geometry.final,expected,'negotiated outer frame');
    assert.deepEqual({x:geometry.later.x,y:geometry.later.y},{x:expected.x,y:expected.y},'ordinary resize preserves position');
    console.log(JSON.stringify({engine,dpr,negotiation:geometry}));
   }
  }
 }
 if(kind==='fixed'||kind==='off'){
  for(const r of samples){
   const expected=expectedFrames[r.program];
   assert.deepEqual({x:r.frame.x,y:r.frame.y},kind==='fixed'?{x:expected.x,y:expected.y}:{x:0,y:27},JSON.stringify({engine,dpr:r.dpr,program:r.program}));
   if(kind==='fixed')assert.deepEqual(r.frame,expected,'frozen frame');
  }
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
