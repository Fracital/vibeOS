// Compare the real native terminal window with the frozen site, not replayed
// xterm cells. Run one candidate/reference pair per reserved browser slot.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const roots=[resolve(process.argv[2]||'dist'),resolve(process.argv[3]||'.parity/ref-aefc3ef')];
const browserName=process.argv[4]||'chrome',scale=Number(process.env.SCALE||1),port=Number(process.env.DEBUG_PORT||9834);
assert.ok(port!==9357&&port!==4321);
const out=resolve(process.env.VIBEOS_TERMINAL_SMOKE_OUT||'.parity/readline-native');mkdirSync(out,{recursive:true});
const serve=async root=>{
 const server=createServer((req,res)=>{
  let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
  if(!file.startsWith(root+'/')&&file!==root){res.writeHead(403).end();return;}
  if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
  if(!existsSync(file)){res.writeHead(404).end();return;}
  const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
  res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(file)]||'application/octet-stream'});createReadStream(file).pipe(res);
 });server.listen(0,'127.0.0.1');await once(server,'listening');return server;
};
const servers=await Promise.all(roots.map(serve));let browser,tab,ff;
const hash=b=>createHash('sha256').update(b).digest('hex');
const wait=async(expr,label,ms=45000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await tab.eval(expr);if(last)return last;}catch(e){last=String(e);}await pause(100);}throw Error(label+': '+JSON.stringify(last));};
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const session=body=>tab.eval(`(async()=>{const w=${frame},s=w?.vibeosSession;if(!s)return null;${body}})()`);
const transcript=`(()=>{const k=(${frame})?.vibeosSession?.kernel;if(!k)return null;return k.transcripts.map(t=>k.transcriptText(t));})()`;
const key=async(name,mods=0)=>{await tab.key(name,mods);await pause(35);};
const type=async(s)=>{for(const c of s)await key(c);};
const get=()=>tab.eval(transcript);
const enter=async s=>{await type(s);await key('Enter');await pause(350);};
const image=async path=>{const b=ff?Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64'):await tab.screenshot();writeFileSync(path,b);return decodePng(b);};
const crop=(png,r)=>{const x=Math.round(r.x*scale),y=Math.round(r.y*scale),w=Math.round(r.w*scale),h=Math.round(r.h*scale);assert.ok(x>=0&&y>=0&&x+w<=png.width&&y+h<=png.height,'terminal within viewport');const b=Buffer.alloc(w*h*4);for(let row=0;row<h;row++)png.data.copy(b,row*w*4,((y+row)*png.width+x)*4,((y+row)*png.width+x+w)*4);return {w,h,bytes:b,sha256:hash(b)};};
const run=async(i)=>{
 const label=i?'reference':'candidate',started=Date.now(),url='http://127.0.0.1:'+servers[i].address().port;
 await tab.goto(url);await wait('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")',label+' native shell',180000);
 await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await wait(`!!(${frame})?.vibeosSession?.kernel`,label+' session');const loadMs=Date.now()-started;
 const desktop=await wait(`(async()=>{const c=document.querySelector('canvas[data-gtk-shell="desktop"]');if(!c)return null;const o=document.createElement('canvas');o.width=c.width;o.height=c.height;const ctx=o.getContext('2d');if(c.vibeosSnapshot){const b=await c.vibeosSnapshot(c.width,c.height);if(!b)return null;ctx.drawImage(b,0,0);b.close();}else ctx.drawImage(c,0,0);return {w:o.width,h:o.height,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',ctx.getImageData(0,0,o.width,o.height).data))).map(x=>x.toString(16).padStart(2,'0')).join('')};})()`,label+' desktop');
 const config='[Configuration]\nFontName=Inconsolata 10.5\nColorForeground=#e7e7e7\nColorBackground=#151515\nColorPalette=#181818;#cd0000;#80c891;#cdcd00;#82b5e5;#cd00cd;#79d1d2;#e5e5e5;#7f7f7f;#ff0000;#00ff00;#ffff00;#5c5cff;#ff00ff;#00ffff;#ffffff\nMiscCursorBlinks=FALSE\nMiscCursorShape=TERMINAL_CURSOR_SHAPE_BLOCK\n';
 await session(`await s.ready;await s.fs('write','/home/user/.config/xfce4/terminal/terminalrc',${JSON.stringify(config)});return true;`);
 const title='Readline parity';const proc=await session(`await s.ready;return s.spawn(${JSON.stringify(['xfce4-terminal','--disable-server','--title='+title,'--geometry=80x24+80+100','--hold','--execute','/bin/dsh'])});`);assert.ok(proc?.pid>0,label+' native terminal spawned');
 const selector=await wait(`(()=>{const s=window.vibeosGtkWm.sessions().find(x=>x.appId==='native-session');const w=s?.windows.find(x=>x.appId==='native-terminal'&&x.title===${JSON.stringify(title)});if(!w)return null;const sel='.vo-window[data-gtk-surface="'+w.id+'"]';return document.querySelector(sel)?.querySelector('canvas')?sel:null;})()`,label+' terminal');
 const rect=()=>tab.eval(`(()=>{const el=document.querySelector(${JSON.stringify(selector)}),r=el.getBoundingClientRect(),h=el.querySelector('.vo-gtk-holder').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,fx:h.x+h.width/2,fy:h.y+h.height/2,active:el.classList.contains('vo-active'),documentFocus:document.hasFocus(),owner:document.activeElement?.closest('.vo-window')?.getAttribute('data-gtk-surface'),element:document.activeElement?.className,dpr:devicePixelRatio};})()`);
 const focus=async()=>{
  if(ff){await ff.focusContent();const r=await rect(),screen=await tab.eval('({x:window.mozInnerScreenX,y:window.mozInnerScreenY})');execFileSync('xdotool',['mousemove','--sync',String(Math.round(screen.x+r.fx)),String(Math.round(screen.y+r.fy)),'click','1']);}
  else{const r=await rect();await tab.click(r.fx,r.fy);}
  await pause(300);
  const r=await rect();assert.ok(r.active&&r.documentFocus&&r.owner,'terminal focus: '+JSON.stringify(r));
 };
 const capture=async name=>{
  const started=Date.now();let previous;
  for(;;){
   const r=await rect(),b=crop(await image(out+'/'+label+'-'+name+'.png'),r);
   const animations=await tab.eval(`document.getAnimations().length+(${frame})?.document.getAnimations().length`);
   if(previous&&b.bytes.equals(previous.bytes)&&animations===0&&r.active&&r.documentFocus&&r.owner){
    const info={w:b.w,h:b.h,sha256:b.sha256,rect:r,settleMs:Date.now()-started};writeFileSync(out+'/'+label+'-'+name+'.rgba',b.bytes);return {...b,info};
   }
   if(Date.now()-started>7000)throw Error(label+' '+name+' did not settle: '+JSON.stringify(r));
   previous=b;await pause(130);
  }
 };
 const checkpoint=async()=>(await get()||[]).map(t=>t.output.length);
 const delta=async(start)=> (await get()||[]).map((t,i)=>t.output.slice(start[i]||0)).join('\n');
 const waitText=async(mark,start={},ms=25000)=>wait(`(${transcript}||[]).some((t,i)=>t.output.slice((${JSON.stringify(start)})[i]||0).includes(${JSON.stringify(mark)}))`,label+' '+mark,ms);
 const waitValue=async(start)=>wait(`(${transcript}||[]).some((t,i)=>/(?:\\r?\\n)3(?:\\r?\\n)/.test(t.output.slice((${JSON.stringify(start)})[i]||0).replace(/\\x1b(?:\\[[0-9;?]*[A-Za-z]|[=>])/g,'').replace(/\\n\\r/g,'\\n')))`,label+' numeric result',25000);
 const procList=()=>session('return s.processes();');
 const childOf=(ps,name)=>ps.find(p=>p.name===name&&ps.some(q=>q.pid===p.ppid&&q.name==='dsh'));
 const report={label,loadMs,desktop,phases:{}};const shots={};
 const save=()=>writeFileSync(out+'/'+label+'.json',JSON.stringify(report,null,2));
 const state=async name=>{const ps=await procList(),raw=await get(),shot=await capture(name);report.phases[name]={processes:ps,transcript:raw,capture:shot.info,console:tab.console,errors:tab.errors};shots[name]=shot;save();return shot};
 try{await waitText('$ ');await focus();
 // Baseline unchanged echo is the same in the two sessions except the
 // intentionally longer prompt. Never drop pixels from full-window reports.
 await enter('echo replbaseline');await waitText('replbaseline\r\n');await pause(150);
 const baseline=await state('baseline');
 let start=await checkpoint();
 await enter('node');
 await waitText(i?'Welcome to DuskJS node REPL':'Welcome to Node.js v20.0.0',start,30000);
 await waitText('> ',start);let ps=await procList();
 if(!i)assert.ok(childOf(ps,'node'),'node child of dsh');
 const nodeBanner=await state('node-banner');
 start=await checkpoint();await enter('1+2');
 await waitText('> ',start);if(!i)await waitValue(start);
 const nodeValue=await state('node-value');
 start=await checkpoint();await key('d',2);await waitText('$ ',start,20000);
 if(!i)assert.ok(!childOf(await procList(),'node'),'Node exits and restores dsh');
 await enter('echo nodereturned');await waitText('nodereturned\r\n',start);
 const nodeReturned=await state('node-returned');
 start=await checkpoint();await enter('python3');
 // Frozen Python may use an in-shell adapter. Retain the raw observed
 // reference state even if it never enters a REPL.
 if(!i){await waitText('Python 3.14.2',start,45000);await waitText('>>> ',start);assert.ok(childOf(await procList(),'python3'),'python3 child of dsh');}
 else await pause(6000);
 const pythonBanner=await state('python-banner');
 if(!i){
  start=await checkpoint();await enter('1+2');await waitText('>>> ',start);
  await waitValue(start);
 }else if((await delta(start)).includes('>>> ')){await enter('1+2');await pause(500);}
 const pythonValue=await state('python-value');
 if(!i||(await delta(start)).includes('>>> ')){start=await checkpoint();await key('d',2);await waitText('$ ',start,20000);}
 if(!i)assert.ok(!childOf(await procList(),'python3'),'Python exits and restores dsh');
 await enter('echo pythonreturned');await waitText('pythonreturned\r\n');
 const pythonReturned=await state('python-returned');
 }catch(e){report.error=String(e);report.finalTranscript=await get();save();console.error(label,e);if(!i)throw e;}
 return {info:report,shots};
};
try{
 if(browserName==='firefox'){
  assert.equal(process.env.VIBEOS_FIREFOX_HEADED,'1');assert.ok(process.env.DISPLAY&&!/^:10(?:\.0)?$/.test(process.env.DISPLAY),'isolated Xvfb required');ff=await startFirefox({port,width:1280,height:800});await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
  tab={eval:ff.evaluate,key:async(name,mods=0)=>{if(mods)execFileSync('xdotool',['key','--clearmodifiers','ctrl+'+name]);else if(name==='Enter')execFileSync('xdotool',['key','--clearmodifiers','Return']);else execFileSync('xdotool',['type','--clearmodifiers',name]);},move:ff.move,click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'})};
 }else{
  browser=await launchBrowser(port,'readline-native-pair');tab=await openPage(browser.endpoint);await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});
  tab.move=(x,y)=>tab.mouse('mouseMoved',x,y);tab.key=async(name,mods=0)=>{
  const special={Enter:['Enter',13],' ':['Space',32],'+':['Equal',187],'-':['Minus',189],'.':['Period',190],'_':['Minus',189]};
  const [code,n]=special[name]??(/^[0-9]$/.test(name)?['Digit'+name,name.charCodeAt(0)]:['Key'+name.toUpperCase(),name.toUpperCase().charCodeAt(0)]);
  if(/^[A-Z]$/.test(name)||name==='+'||name==='_')mods|=8;
  const base={key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods};
  await tab.send('Input.dispatchKeyEvent',{type:'keyDown',...base,...(name.length===1&&!(mods&~8)?{text:name,unmodifiedText:name}: {})});
  await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...base});
  };
 }
 const a=await run(0),b=await run(1),comp={browser:browserName,scale,desktopExact:JSON.stringify(a.info.desktop)===JSON.stringify(b.info.desktop),loadMs:[a.info.loadMs,b.info.loadMs],referenceError:b.info.error,cases:{}};
 for(const name of ['baseline','node-banner','node-value','node-returned','python-banner','python-value','python-returned']){
  const x=a.shots[name],y=b.shots[name];
  if(!x||!y){comp.cases[name]={exact:false,missing:!x?'candidate':'reference'};continue;}
  let count=null;if(x.w===y.w&&x.h===y.h){count=0;for(let i=0;i<x.bytes.length;i+=4)if(x.bytes.readUInt32BE(i)!==y.bytes.readUInt32BE(i))count++;}
  comp.cases[name]={candidate:{w:x.w,h:x.h,sha256:x.sha256},reference:{w:y.w,h:y.h,sha256:y.sha256},differingPixels:count,exact:count===0};
 }
 writeFileSync(out+'/comparison.json',JSON.stringify(comp,null,2));console.log('PAIR',JSON.stringify(comp));if(!comp.desktopExact||Object.values(comp.cases).some(c=>!c.exact))process.exitCode=1;
}catch(e){console.error(e);try{console.log('PTY',JSON.stringify(await get()));await image(out+'/failure.png');}catch{}process.exitCode=1;}
finally{await tab?.close?.();await browser?.close();await ff?.stop();for(const server of servers){server.closeAllConnections();server.close();}}
