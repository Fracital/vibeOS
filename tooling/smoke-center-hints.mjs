// Real frozen GTK map geometry and WM client-position hints.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause,decodePng} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
const kind=process.env.VIBEOS_CENTER_KIND??'reference';
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4613/';
const out=process.env.VIBEOS_CENTER_OUT??'.parity/center-hints';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
const until=async(expr,label,timeout=90000)=>{const end=Date.now()+timeout;let v;while(Date.now()<end){try{v=await page.eval(expr);if(v)return v}catch(e){v=String(e)}await pause(100)}throw Error(label+': '+JSON.stringify(v))};
const session="document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession";
const geomExpr=(title)=>`(()=>{const w=[...document.querySelectorAll('.vo-window[data-gtk-surface]')].find(w=>!w.hidden&&w.querySelector('.vo-window-title')?.textContent.includes(${JSON.stringify(title)}));const c=w?.querySelector('.vo-gtk-holder canvas');if(!c)return null;const box=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};const client=box(c);if(c.width!==Math.round(client.width*devicePixelRatio)||c.height!==Math.round(client.height*devicePixelRatio))return null;return{id:w.dataset.windowId,surface:Number(w.dataset.gtkSurface),frame:box(w),client,backing:[c.width,c.height],active:w.classList.contains('vo-active')}})()`;
const measure=async(title)=>{const expr=geomExpr(title);let last;for(let i=0;i<30;i++){const value=await until(expr,title+' backing');if(last&&JSON.stringify(value)===JSON.stringify(last))return value;last=value;await pause(250)}throw Error('unsettled '+title)};
const close=async(w)=>{await page.eval(`document.querySelector('[data-window-id="${w.id}"] .vo-window-close').click()`);await until(`!document.querySelector('[data-window-id="${w.id}"]')`,'close')};
const key=async(k,mods)=>{if(ff)await firefox.key(k,mods);else{await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:'Key'+k.toUpperCase(),modifiers:mods,windowsVirtualKeyCode:k.toUpperCase().charCodeAt(0)});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:'Key'+k.toUpperCase(),modifiers:mods,windowsVirtualKeyCode:k.toUpperCase().charCodeAt(0)})}};
const click=async(x,y)=>{if(ff){await firefox.move(x,y);await firefox.press();await firefox.release()}else await page.click(x,y)};
const resize=async(w,h,dpr)=>page.resize(w,h,dpr);
try{
 if(ff){firefox=await startFirefox({port:9764,width:1280,height:800,onError:console.error});page={eval:firefox.evaluate,resize:(w,h,dpr)=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:w,height:h},devicePixelRatio:dpr}),goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'interactive'}),shot:async()=>Buffer.from((await firefox.send('browsingContext.captureScreenshot',{context:firefox.context})).data,'base64')}}
 else{browser=await launchBrowser(9763,'center-hints');const p=await openPage(browser.endpoint);page={...p,resize:(w,h,dpr)=>p.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false}),shot:p.screenshot}}
 for(const dpr of (process.env.CENTER_DPR?[Number(process.env.CENTER_DPR)]:[1,2])){
  for(const [width,height] of (process.env.CENTER_WIDTH?(process.env.CENTER_WIDTH==="1280"?[[1280,800]]:[[1024,768]]):[[1280,800],[1024,768]])){
   await resize(kind==='reference'?width:1280,kind==='reference'?height:800,dpr);await page.goto(url);
   await until('document.querySelector("#vibeos-root")?.dataset.booted==="true"','boot');
   await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
   await until('window.vibeosNativeShell?.state()==="native"','native shell');
   if(ff)await firefox.focusContent();
   const actual=await page.eval('[innerWidth,innerHeight,devicePixelRatio]');
   if(JSON.stringify(actual)!==JSON.stringify([width,height,dpr]))await resize(width,height,dpr);
   assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[width,height,dpr]);
   await page.eval(`(async()=>{const s=${session};await s.ready;const p='/'+'Vibeos/RenderAtScreenResolution';const q=await s.xfconfQuery(['-c','xsettings','-p',p]);await s.xfconfQuery(['-c','xsettings','-p',p,...(q.code===0?[]:['-n','-t','bool']),'-s','true'])})()`);
   const records=[];
   const framePage=session.replace('.vibeosSession','');
   const record=async()=>{const trace=await page.eval(`(${framePage}).centerTrace??[]`);writeFileSync(out+'/'+kind+'-'+engine+'-'+dpr+'x-'+width+'.json',JSON.stringify({kind,engine,dpr,width,height,records,trace},null,2)+'\n')};
   if(kind==='reference'){
    await page.eval(`(()=>{const p=${framePage};p.centerTrace=[];for(const n of ['cmdCreateSurface','cmdMoveResizeSurface','cmdShowSurface']){const fn=p[n];if(typeof fn!=='function')continue;p[n]=function(...args){p.centerTrace.push({n,args:args.slice(0,7)});return fn.apply(this,args)}}})()`);
    const spawn=argv=>page.eval(`(async()=>await ${session}.spawn(${JSON.stringify(argv)}))()`);
    if(width===1280){
     await spawn(['xfce4-appfinder']);const expanded=await measure('Application Finder');records.push({name:'expanded',...expanded});await record();await close(expanded);
     await spawn(['xfce4-appfinder','--collapsed']);const collapsed=await measure('Application Finder');records.push({name:'collapsed',...collapsed});await record();await close(collapsed);
     if(!process.env.CENTER_SKIP_TRANSIENT){
      await spawn(['mousepad']);const parent=await measure('Mousepad');
      const x=parent.frame.x+100,y=parent.frame.y+15;
      if(ff){await firefox.move(x,y);await firefox.press();await firefox.move(x-160,y-60);await firefox.release()}
      else{await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x-160,y:y-60,button:'left',buttons:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x-160,y:y-60,button:'left',buttons:0,clickCount:1})}
      const moved=await measure('Mousepad');
      await click(moved.client.x+100,moved.client.y+100);await key('l',2);
      const child=await measure('Go To');records.push({name:'transient',parent:moved,child});await record();
      await close(child);await close(moved);
     }
    }else{
     await spawn(['xfce4-notifyd-config']);const notifyd=await measure('Notifications');records.push({name:'notifyd',...notifyd});await record();await close(notifyd);
    }
   }else{
    // Native port host uses measured client size, then the WM sizes the frame.
    // No GTK application names or per-app offsets in production placement.
    const fixture=await page.eval(`(()=>{const api=dockFocusTestApi;const box=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}};const geometry=w=>({frame:box(w.element),client:box(w.content)});const size=(w,cw,ch,options)=>{const a=geometry(w);w.setSize(cw+a.frame.width-a.client.width,ch+a.frame.height-a.client.height,options);return geometry(w)};const open=(spec)=>api.openWindow({title:'Geometry fixture',render(){},...spec});const rows=[];
     const upstream=new URLSearchParams(location.search).get('xfwm-upstream-placement')==='1';
     if(${width}===1280){
      const expanded=open({width:580,height:100,...(upstream?{position:'center'}:{})});rows.push({name:'expanded',before:geometry(expanded),after:size(expanded,580,422,{initial:true}),later:size(expanded,580,412)});expanded.close();
      const ch=${dpr===1?100:116};
      const collapsed=open({width:580,height:80});rows.push({name:'collapsed',before:geometry(collapsed),after:size(collapsed,580,ch,{initial:true,clientPosition:{x:Math.trunc((innerWidth-580)/2),y:Math.trunc((innerHeight-ch)/2)}}),later:size(collapsed,580,ch+10)});collapsed.close();
      const parent=open({x:160,y:85,width:640,height:480});size(parent,640,480);
      const child=open({width:250,height:90});child.setTransientFor(parent);const p=geometry(parent).client;
      rows.push({name:'transient',parent:geometry(parent),before:geometry(child),after:size(child,288,124,{initial:true,clientPosition:{x:p.x+Math.trunc((p.width-288)/2),y:p.y+Math.trunc((p.height-124)/2)}}),later:size(child,288,114)});child.close();parent.close();
      const edge=open({width:250,height:90});rows.push({name:'clamped',after:size(edge,288,124,{initial:true,clientPosition:{x:-100,y:-100}})});edge.close();
      const chrome=open({chrome:true,width:250,height:90});rows.push({name:'undecorated',after:size(chrome,288,124,{initial:true,clientPosition:{x:160,y:100}})});chrome.close();
     }else{
      const notifyd=open({width:550,height:600,...(upstream?{position:'center'}:{})});rows.push({name:'notifyd',before:geometry(notifyd),after:size(notifyd,730,600,{initial:true}),later:size(notifyd,720,600)});notifyd.close();
     }return rows})()`);
    records.push(...fixture);
    const upstream=new URL(url).searchParams.get('xfwm-upstream-placement')==='1';
    for(const r of records){
     const {after,later}=r;
     if(later)assert.deepEqual([later.frame.x,later.frame.y],[after.frame.x,after.frame.y],r.name+' ordinary resize preserves position');
     if(r.name==='expanded'&&!upstream)assert.deepEqual(after.frame,{x:350,y:174,width:580,height:452});
     if(r.name==='collapsed')assert.deepEqual(after.client,{x:350,y:dpr===1?350:342,width:580,height:dpr===1?100:116});
     if(r.name==='transient')assert.deepEqual(after.client,{x:336,y:293,width:288,height:124});
     if(r.name==='notifyd'&&!upstream)assert.deepEqual(after.client,{x:147,y:99,width:730,height:600});
     if(r.name==='clamped')assert.ok(after.frame.x>=0&&after.frame.y>=0);
     if(r.name==='undecorated')assert.deepEqual([after.client.x,after.client.y],[160,100]);
     if(upstream&&(r.name==='expanded'||r.name==='notifyd'))assert.equal(after.frame.x,Math.trunc((width-after.frame.width)/2));
    }
   }
   const trace=kind==='reference'?await page.eval(`(${framePage}).centerTrace`):[];
   const shot=decodePng(await page.shot());assert.deepEqual([shot.width,shot.height],[width*dpr,height*dpr]);
   writeFileSync(out+'/'+kind+'-'+engine+'-'+dpr+'x-'+width+'.json',JSON.stringify({kind,engine,dpr,width,height,records,trace},null,2)+'\n');
   console.log(JSON.stringify({kind,engine,dpr,width,height,records,trace}));
  }
 }
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
