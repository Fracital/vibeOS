// Live Pango bridge recorder. Only serves a private stage and uses fresh
// profiles. Browser input for menus/tabs is trusted CDP/BiDi input.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,appendFileSync,mkdirSync,readFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [stage,out,engine='chromium',dprArg='1']=process.argv.slice(2),dpr=Number(dprArg),cell=(engine==='chromium'?'C':'F')+dpr;
assert([1,2].includes(dpr));assert(['chromium','firefox'].includes(engine));
assert(!/^:10(?:\.|$)/.test(process.env.DISPLAY??''));
const root=resolve(stage,'dist'),tool=resolve(stage,'tooling'),importTool=f=>import(pathToFileURL(resolve(tool,f)).href);
const {launchBrowser,openPage,pause}=await importTool('cdp-browser.mjs');
const {startFirefox}=await importTool('xfwm-firefox-bidi.mjs');
mkdirSync(out,{recursive:true});const file=resolve(out,cell+'.jsonl'),reportFile=resolve(out,cell+'.json');
writeFileSync(file,'');
const forbidden=p=>[4321,9357,4642,4643,4644].includes(p)||(p>=9610&&p<=9626);
async function listen(server){for(;;){server.listen(0,'127.0.0.1');await once(server,'listening');const p=server.address().port;if(!forbidden(p))return p;await new Promise(r=>server.close(r));}}
async function makePort(){const s=createServer(),p=await listen(s);await new Promise(r=>s.close(r));return p;}
const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ttf':'font/ttf','.woff2':'font/woff2','.woff':'font/woff'};
const server=createServer((req,res)=>{
 let f=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
 if(f!==root&&!f.startsWith(root+'/'))return res.writeHead(403).end();
 if(existsSync(f)&&statSync(f).isDirectory())f=resolve(f,'index.html');
 if(!existsSync(f))return res.writeHead(404).end();
 res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(f)]||'application/octet-stream','Cache-Control':'no-store'});createReadStream(f).pipe(res);
});
const port=await listen(server),debugPort=await makePort(),url='http://127.0.0.1:'+port;
const report={cell,dpr,engine,port,debugPort,provenance:readFileSync(resolve(stage,'provenance.txt'),'utf8'),scenes:[],errors:[],events:0,bridge:{},scopes:{}};
let tab,browser,ff,current='boot';
const q=JSON.stringify,frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const session=body=>tab.eval(`(async()=>{const s=(${frame})?.vibeosSession;if(!s)return null;${body}})()`);
const check=async(fn,label,ms=25000)=>{let last;const end=Date.now()+ms;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await pause(100);}throw Error(label+': '+q(last));};
const traceGlobals='[window,...[...document.querySelectorAll("iframe")].flatMap(f=>{try{return f.contentWindow?.document?[f.contentWindow]:[]}catch{return []}})]';
const drain=async()=>{
 for(let i=0;i<1000;i++){
  const chunk=await tab.eval(`(()=>{const out=[];for(const [realm,w] of (${traceGlobals}).entries()){const s=w.__vgtkTrace;if(s)for(const e of s.events.splice(0,500))out.push({...e,realm});}return out;})()`);
  if(!chunk?.length)return;
  for(const e of chunk){report.events++;if(e.kind==='bridge')report.bridge[e.name]=(report.bridge[e.name]??0)+1;if(e.scope)report.scopes[e.scope]=(report.scopes[e.scope]??0)+1;}
  appendFileSync(file,chunk.map(e=>q(e)).join('\n')+'\n');
 }
 throw Error('trace drain exceeded 500000 events');
};
const phase=async name=>{await drain();current=name;await tab.eval(`(()=>{for(const w of ${traceGlobals}){const s=w.__vgtkTrace??=( {events:[],phase:'boot',seq:0,next:0,cell:''} );s.phase=${q(name)};s.cell=${q(cell)};}return true})()`);};
const roots=()=>tab.eval(`[...document.querySelectorAll('[data-native-port]')].map(e=>({port:e.dataset.nativePort,scope:e.dataset.vgtkThemeScope,text:e.innerText?.slice(0,300),visible:!!e.getClientRects().length}))`);
const settle=async()=>{await pause(650);await drain();};
const clickText=async(selector,text,optional=false)=>{
 const r=await tab.eval(`(()=>{const nodes=[...document.querySelectorAll(${q(selector)})].filter(e=>e.getClientRects().length&&e.textContent.trim()===${q(text)});const r=nodes.at(-1)?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 if(!r){if(optional)return false;throw Error('missing '+selector+' '+text);}await tab.click(r.x,r.y);await settle();return true;
};
const clickSelector=async(selector,optional=false)=>{
 const r=await tab.eval(`(()=>{const e=[...document.querySelectorAll(${q(selector)})].filter(e=>e.getClientRects().length).at(-1);const r=e?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 if(!r){if(optional)return false;throw Error('missing '+selector);}await tab.click(r.x,r.y);await settle();return true;
};
const scene=async(name,fn)=>{
 if(process.env.TRACE_SCENES&&!process.env.TRACE_SCENES.split(',').includes(name))return;
 await phase(name);const before=report.events,step={name};report.scenes.push(step);
 try{await fn(step);await settle();step.ok=true;}
 catch(e){step.error=String(e);console.log(cell,name,step.error);report.errors.push(name+': '+e);}
 finally{await drain();step.events=report.events-before;step.roots=await roots().catch(()=>[]);console.log(cell,name,step.ok?'OK':'FAIL',step.events,JSON.stringify(step.roots.map(x=>[x.port,x.scope,x.visible])));writeFileSync(reportFile,q(report));}
};
const launch=async(argv,portId)=>{
 const ok=await session(`if(!s.replacesNative(${q(argv[0])}))throw Error("not registered "+${q(argv[0])});return s.launchNative(${q(argv)});`);
 assert(ok,'native launch '+argv[0]);await check(()=>tab.eval(`!![...document.querySelectorAll(${q('[data-native-port="'+portId+'"]')})].find(e=>e.getClientRects().length)`),portId+' visible',35000);await settle();const row=report.scenes.at(-1);row.launched=await roots();
};
const close=async id=>{
 const r=await tab.eval(`(()=>{const e=[...document.querySelectorAll(${q('[data-native-port="'+id+'"]')})].filter(e=>e.getClientRects().length).at(-1);const w=e?.closest('.vo-window');const b=w?.querySelector('.vo-window-close,.vo-titlebar-close,[data-action="close"],button[aria-label="Close"]');const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
 if(r){await tab.click(r.x,r.y);await settle();}else{await tab.key('Escape');await settle();}
 if(id==='mousepad')await clickText('button,.g-button','Discard',true);
};
try{
 if(engine==='chromium'){
  browser=await launchBrowser(debugPort,'pango-ui-trace');tab=await openPage(browser.endpoint,{width:1280,height:850});
  await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:850,deviceScaleFactor:dpr,mobile:false});
  tab.key=async(key,mods=0)=>{const code=key===' '?'Space':key==='Enter'?'Enter':key==='Escape'?'Escape':key==='F2'?'F2':key==='Tab'?'Tab':/^[a-z]$/i.test(key)?'Key'+key.toUpperCase():/^\d$/.test(key)?'Digit'+key:'Unidentified';const vk=key==='Enter'?13:key==='Escape'?27:key==='F2'?113:key==='Tab'?9:key===' '?32:key.toUpperCase().charCodeAt(0);const args={key,code,modifiers:mods,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk};await tab.send('Input.dispatchKeyEvent',{type:'keyDown',...args,...(key.length===1&&!mods?{text:key}:{})});await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...args});};
  tab.right=async(x,y)=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'right',buttons:2,clickCount:1});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'right',buttons:0,clickCount:1});};
  tab.move=async(x,y)=>tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
 }else{
  process.env.VIBEOS_FIREFOX_HEADED='1';ff=await startFirefox({port:debugPort,width:1280,height:850,onError:e=>report.errors.push('Firefox: '+e)});
  tab={eval:ff.evaluate,key:ff.key,click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},right:async(x,y)=>ff.pointer([{type:'pointerMove',x:Math.round(x),y:Math.round(y),origin:'viewport',duration:0},{type:'pointerDown',button:2},{type:'pointerUp',button:2}]),move:ff.move,goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'}),screenshot:async()=>Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64')};
  await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:dpr});
 }
 const ports=['terminal','mousepad','thunar','taskmanager','appfinder','notifyd-config','xfdesktop','panel','session'];
 await tab.goto(url+'/?kernel=c&'+ports.map(p=>'native-'+p+'=1').join('&'));
 await check(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true"'),'desktop boot',90000);
 const welcome=await tab.eval('(()=>{const r=document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()');if(welcome)await tab.click(welcome.x,welcome.y);
 await check(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")'),'native shell',90000);
 await clickSelector('.vo-welcome .vo-welcome-button-primary',true);
 const welcomeFrame=await tab.eval('(()=>{const w=[...document.querySelectorAll(".vo-window")].find(e=>e.querySelector(".vo-welcome"));const r=w?.querySelector(".vo-window-close")?.getBoundingClientRect();return r&&r.width>0&&{x:r.x+r.width/2,y:r.y+r.height/2}})()');if(welcomeFrame)await tab.click(welcomeFrame.x,welcomeFrame.y);
 await check(()=>session('await s.ready;return true;'),'session ready',45000);
 const scaleSetting=await session('const p=["","Vibeos","RenderAtScreenResolution"].join("/"),r=await s.xfconfQuery(["-c","xsettings","-p",p]);return s.xfconfQuery(["-c","xsettings","-p",p,...(r.code===0?[]:["-n","-t","bool"]),"-s","true"]);');assert.equal(scaleSetting.code,0);report.scaleSetting=scaleSetting;
 if(ff){await ff.focusContent();await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:dpr});}
 assert.equal(await tab.eval('devicePixelRatio'),dpr);
 await settle();report.bootRoots=await roots();report.bootProcesses=await session('return s.processes()');
 console.log(cell,'boot',report.events,JSON.stringify(report.bootRoots.map(x=>[x.port,x.scope,x.visible])));
 if(process.env.TRACE_SUPPLEMENTAL==='1'){
 const menus=()=>tab.eval('[...document.querySelectorAll(".g-menu")].filter(e=>e.getClientRects().length).map(e=>e.innerText)');
 const hover=async(name)=>{const r=await tab.eval(`(()=>{const e=[...document.querySelectorAll('[role=menuitem][aria-haspopup=menu]')].filter(e=>e.getClientRects().length&&e.innerText.trim()===${q(name)}).at(-1);const r=e?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);assert(r,'submenu '+name);await tab.move(r.x,r.y);await settle();};
 const visibleCombos=()=>tab.eval(`[...document.querySelectorAll('.g-combobox button.combo')].filter(e=>e.getClientRects().length&&!e.disabled&&getComputedStyle(e).visibility==='visible').map(e=>({label:e.getAttribute('aria-label'),options:[...e.closest('.g-combobox').querySelectorAll('option')].map(o=>o.textContent)}))`);
 const combos=async(step)=>{const list=await visibleCombos();for(const [i,c] of list.entries()){if(c.options.length<2)continue;const r=await tab.eval(`(()=>{const b=[...document.querySelectorAll('.g-combobox button.combo')].filter(e=>e.getClientRects().length&&!e.disabled&&getComputedStyle(e).visibility==='visible')[${i}];const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);if(!r)continue;await tab.click(r.x,r.y);await settle();const m=await menus();assert(m.some(x=>c.options.every(o=>x.includes(o))),'dropdown '+q(c));step.dropdowns.push({options:c.options,menus:m});await tab.key('Escape');await settle();}};
 await scene('panel-submenus',async(step)=>{await tab.click(45,13);await settle();step.menus=[];for(const name of ['Settings','Accessories','Development','System']){await hover(name);const m=await menus();assert(m.length>=2,'submenu '+name);step.menus.push({name,menus:m});}await tab.key('Escape');await tab.key('Escape');await settle();});
 await scene('panel-preferences',async(step)=>{assert(await session('return s.launchNative(["xfce4-panel","--preferences"]);'));await check(()=>tab.eval('!![...document.querySelectorAll("[role=tab]")].find(e=>e.getClientRects().length&&e.textContent.trim()==="Display")'),'panel preferences',15000);step.dropdowns=[];step.tabs=[];for(const name of ['Display','Appearance','Items']){await clickText('[role=tab]',name);step.tabs.push(name);await combos(step);}await clickText('button,.g-button','Close');await settle();assert(step.dropdowns.length,'panel dropdowns');});
 await scene('notifyd-dropdowns',async(step)=>{await launch(['xfce4-notifyd-config'],'notifyd-config');step.dropdowns=[];for(const name of process.env.TRACE_LOG_ONLY==='1'?['Log']:['General','Appearance','Applications','Log']){await clickText('[data-native-port=notifyd-config] button,[data-native-port=notifyd-config] label,[data-native-port=notifyd-config] .g-label',name);if(name==='Log'&&process.env.TRACE_ENABLE_LOG!=='0'&&await tab.eval('document.getElementById("log_switch")?.getAttribute("aria-checked")==="false"'))await clickSelector('[id=log_switch]');await combos(step);}assert(step.dropdowns.length>=(process.env.TRACE_LOG_ONLY==='1'?2:process.env.TRACE_ENABLE_LOG==='0'?5:7),'notifyd dropdowns');await close('notifyd-config');});
 await scene('appfinder-alternate',async(step)=>{const r=await session('const p=["","item-icon-size"].join("/"),r=await s.xfconfQuery(["-c","xfce4-appfinder","-p",p]);return s.xfconfQuery(["-c","xfce4-appfinder","-p",p,...(r.code===0?[]:["-n","-t","uint"]),"-s","1"]);');assert.equal(r.code,0);await launch(['xfce4-appfinder'],'appfinder');await settle();step.list=await tab.eval('document.querySelector("[data-native-port=appfinder]")?.innerText.slice(0,3000)');assert(step.list?.length,'alternate list');await close('appfinder');});
 }else{
 await scene('panel',async(step)=>{await check(()=>tab.eval('!!document.querySelector("[data-native-port=panel]")'),'panel root');await check(()=>tab.eval('!![...document.querySelectorAll(".xfce4-panel[data-vgtk-shell-painted]")].find(e=>e.getBoundingClientRect().width>10)'),'panel mount',20000);await tab.click(45,13);await settle();step.menus=await tab.eval('[...document.querySelectorAll(".g-menu")].filter(e=>e.getClientRects().length).map(e=>e.innerText)');assert(step.menus.length,'native panel menu');await tab.key('Escape');await settle();});
 await scene('xfdesktop-menu',async(step)=>{await check(()=>tab.eval('!!document.querySelector("[data-native-port=xfdesktop]")'),'xfdesktop root');await tab.right(1120,600);await settle();step.menus=await tab.eval('[...document.querySelectorAll(".g-menu")].filter(e=>e.getClientRects().length).map(e=>e.innerText)');assert(step.menus.length,'native desktop menu');await tab.key('Escape');await settle();});
 await scene('terminal',async()=>{await launch(['xfce4-terminal'],'terminal');for(const ch of 'ls /')await tab.key(ch);await tab.key('Enter');await settle();await close('terminal');});
 await scene('mousepad',async()=>{await launch(['mousepad'],'mousepad');await clickSelector('[data-native-port=mousepad] .g-text',true);for(const ch of 'Hello world')await tab.key(ch);await settle();await clickText('[data-native-port=mousepad] .g-menubar *','File',true);await tab.key('Escape');await settle();await close('mousepad');});
 await scene('thunar',async()=>{await launch(['thunar','/home/user'],'thunar');for(const name of ['View','Go']){await clickText('[data-native-port=thunar] .g-menubar *',name,true);await tab.key('Escape');await settle();}await close('thunar');});
 await scene('taskmanager',async()=>{await launch(['xfce4-taskmanager'],'taskmanager');await clickSelector('[data-native-port=taskmanager] .g-toolbutton button',true);await settle();await tab.key('Escape');await close('taskmanager');});
 await scene('appfinder',async()=>{await launch(['xfce4-appfinder'],'appfinder');await clickSelector('[data-native-port=appfinder] input',true);for(const ch of 'mouse')await tab.key(ch);await settle();await clickText('[data-native-port=appfinder] button *','Preferences',true);await tab.key('Escape');await close('appfinder');});
 await scene('appfinder-collapsed',async()=>{await launch(['xfce4-appfinder','--collapsed'],'appfinder');await clickSelector('[data-native-port=appfinder] input',true);for(const ch of 'mousepad')await tab.key(ch);await settle();await tab.key('Escape');await close('appfinder');});
 await scene('notifyd-config',async()=>{await launch(['xfce4-notifyd-config'],'notifyd-config');for(const name of ['General','Appearance','Applications','Log'])await clickText('[data-native-port=notifyd-config] button,[data-native-port=notifyd-config] label,[data-native-port=notifyd-config] .g-label',name);await close('notifyd-config');});
 await scene('session-logout',async()=>{await launch(['xfce4-session-logout'],'session');await settle();await clickText('[data-native-port=session] button,[data-native-port=session] .g-label','Cancel',true);});
 }
}catch(e){report.fatal=String(e);console.error(cell,'fatal',e);try{report.diagnostic={roots:await roots(),lines:await session('return s.lines.slice(-60);'),errors:tab?.errors,console:tab?.console?.slice(-40)};if(tab)writeFileSync(resolve(out,cell+'-failure.png'),await tab.screenshot());}catch{}}
finally{if(tab)await drain().catch(e=>report.errors.push('drain '+e));if(ff)await ff.stop();else{await tab?.close();await browser?.close();}server.closeAllConnections();server.close();report.browserErrors=tab?.errors??[];report.browserConsole=tab?.console?.filter(s=>/^(error|warning):/.test(s)).slice(-30)??[];report.traceSha256=createHash('sha256').update(readFileSync(file)).digest('hex');writeFileSync(reportFile,q(report));console.log(cell,'total',report.events,'scenes',report.scenes.filter(s=>s.ok).length+'/'+report.scenes.length,'fatal',report.fatal??'none',JSON.stringify(report.bridge));}
if(report.fatal||report.scenes.some(s=>!s.ok)||!report.events)process.exitCode=1;
