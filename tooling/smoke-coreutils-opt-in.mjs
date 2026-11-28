// Real browser keyboard and native session smoke. No provider or PTY monkeypatches.
// Coordinator-approved browser slot; fresh origin and profile per run.
// COREUTILS_QUERY='?native-coreutils=1' COREUTILS_MODE=on SCALE=1 DEBUG_PORT=9851 \
//   node tooling/smoke-coreutils-opt-in.mjs dist chrome
// Use VIBEOS_FIREFOX_HEADED=1 and xvfb-run for Firefox. Userland publishes
// by default since the unix-commands flip: COREUTILS_MODE=off needs
// COREUTILS_QUERY="?native-coreutils=0".
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {decodePng,launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {cropPng,encodePng} from '../src/vgtk/tests/pixel/diff.mjs';
import {readFileSync} from 'node:fs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const root=resolve(process.argv[2]||'dist'), browserName=process.argv[3]||'chrome';
const kind='native';
const mode=process.env.COREUTILS_MODE||'off';
const landed=process.env.COREUTILS_LANDED==='1';
const matchedDock=process.env.COREUTILS_MATCH_DOCK;
assert.ok(!matchedDock||['shown','hidden','either'].includes(matchedDock));
assert.ok(['on','off','master','ref'].includes(mode));
const scale=Number(process.env.SCALE||1), port=Number(process.env.DEBUG_PORT||9816);
assert.ok(port!==9357&&port!==4321);
const outDir=resolve(process.env.VIBEOS_TERMINAL_SMOKE_OUT||'.parity/commands');
mkdirSync(outDir,{recursive:true});
const server=createServer((req,res)=>{
 let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
 if(!file.startsWith(root+'/')&&file!==root){res.writeHead(403).end();return;}
 if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
 if(!existsSync(file)){res.writeHead(404).end();return;}
 const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
 res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(file)]||'application/octet-stream'});
 createReadStream(file).pipe(res);
});
server.listen(0,'127.0.0.1');await once(server,'listening');
let browser,tab,ff,stop;
const url='http://127.0.0.1:'+server.address().port+('/'+(process.env.COREUTILS_QUERY||''));
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const probe='(()=>{const w='+frame+'; const k=w?.vibeosSession?.kernel;if(!k)return null;return {procs:[...k.procs.values()].filter(p=>!p.exited).map(p=>({name:p.name,argv:p.argv,pid:p.pid,host:p.host})),ptys:[...k.ptys.values()].map(p=>({index:p.index,fg:p.fg,lflag:p.termios.lflag,input:k.transcriptText(p.transcript).input,output:k.transcriptText(p.transcript).output}))};})()';
const output='(('+probe+')?.ptys?.at(-1)?.output||"")';
const getOutput=()=>tab.eval(output);
const wait=async (expr,label,ms=90000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await tab.eval(expr);if(last)return last;}catch(e){last=e.message;}await pause(150);}throw Error(label+': '+JSON.stringify(last));};
const key=async(name,mods=0)=>{await tab.key(name,mods);await pause(25);};
const type=async(s)=>{
 if(ff)await ff.keys([...s].flatMap(value=>[{type:'keyDown',value},{type:'keyUp',value}]));
 else for(const value of s)await key(value);
};
const hasLine=(str,line)=>str.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').split(/\r?\n/).some(s=>s.trim()===line);
const checkLine=async (want,previous='')=>{
 const end=Date.now()+10000;let s='';
 while(Date.now()<end){s=await getOutput();const tail=s.slice(previous.length);const plain=tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(hasLine(tail,want)&&plain.at(-1)?.endsWith('$'))return;await pause(100);}
 throw Error('expected output line '+want+': '+JSON.stringify(s));
};
const command=async (s,want)=>{const prev=await getOutput();await type(s);await key('Enter');if(want)await checkLine(want,prev);await pause(200);};
const capture=async label=>{
 const path=outDir+'/'+browserName+'-'+kind+'-'+scale+'-'+label+'.png';
 if(ff)writeFileSync(path,Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64'));
 else await tab.screenshot(path);
 console.log('SCREEN',path);
};
const focus=async()=>{
 const selector='.vo-window[data-gtk-app=native-terminal] .vo-gtk-holder';
 const target=await wait('(()=>{const r=[...document.querySelectorAll('+JSON.stringify(selector)+')].at(-1)?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2};})()','terminal window');
 if(ff)await ff.focusContent();
 await tab.click(target.x,target.y);await pause(300);
 assert.ok(await tab.eval('document.hasFocus()'),'document must have focus before real keyboard events');
};
const open=async()=>{await tab.eval('window.vibeosApps.open("terminal",["/home/user"])');await focus();};
// Direct PTY API is used to isolate provider correctness from the shell's
// foreground adapter. The outer PID and geometry are from the real terminal.
// No synthetic process, provider substitution or kernel instrumentation.
async function probeProviders(){
 const direct='(async()=>{const s='+frame+'.vibeosSession,k=s.kernel,outer=[...k.ptys.values()].at(-1),callerPid=outer.fg,ws=outer.winsize;const cases=[["stty","size"],["dsh","-c","echo nested-check"],["dsh","-c","exit 7"],["script","-q","-e","-c","echo recorded","/tmp/direct-recorded"],["script","-q","-e","-c","exit 7","/tmp/direct-status"]],out=[];for(const argv of cases){const start=k.events.length;let text="",events=[],end;const ended=new Promise(r=>end=r);let job;try{job=await s.pty.spawn(argv,{callerPid,cwd:"/home/user",rows:ws.rows,columns:ws.cols,pixelWidth:ws.xpixel,pixelHeight:ws.ypixel},{onData(b){text+=new TextDecoder().decode(b);events.push("data:"+b.length)},onExit(status){events.push("exit:"+status)},onEnd(){events.push("end");end()},onWritable(){}});const status=await Promise.race([job.wait(),new Promise((_,r)=>setTimeout(()=>r(Error("wait timeout")),8000))]);await Promise.race([ended,new Promise((_,r)=>setTimeout(()=>r(Error("end timeout")),4000))]);out.push({argv,pid:job.pid,status,text,events,kernelEvents:k.events.slice(start).filter(e=>["spawn","exit","signal","openpt","hangup"].includes(e.kind))});}finally{await job?.close();}}return {callerPid,ws,out};})()';
 const result=await tab.eval(direct);
 console.log('DIRECT_PTY',JSON.stringify(result));
 assert.ok(result.callerPid>0);
 assert.deepEqual(result.out.map(x=>x.status),[0,0,7<<8,0,7<<8]);
 assert.equal(result.out[0].text,result.ws.rows+' '+result.ws.cols+'\r\n');
 assert.equal(result.out[1].text,'nested-check\r\n');
 assert.equal(result.out[3].text,'recorded\r\n');
 for(const entry of result.out.slice(3)){
  const child=entry.kernelEvents.find(e=>e.kind==='spawn'&&e.ppid===entry.pid);
  assert.ok(child,'nested process must exist');
  const childExit=entry.kernelEvents.findIndex(e=>e.kind==='exit'&&e.pid===child.pid);
  const parentExit=entry.kernelEvents.findIndex(e=>e.kind==='exit'&&e.pid===entry.pid);
  assert.ok(childExit>=0&&parentExit>childExit,'nested child must exit before launcher');
  assert.ok(!entry.kernelEvents.some(e=>e.kind==='signal'&&e.pid===child.pid&&e.signal===1),'no premature nested SIGHUP');
 }
 const logs=await tab.eval('(async()=>{const s='+frame+'.vibeosSession;return [await s.run(["cat","/tmp/direct-recorded"]),await s.run(["cat","/tmp/direct-status"])]})()');
 console.log('DIRECT_LOGS',JSON.stringify(logs));
 assert.deepEqual(logs.map(x=>x.code),[0,0]);
 assert.match(logs[0].stdout,/recorded\r?\n/);
 assert.match(logs[0].stdout,/COMMAND_EXIT_CODE="0"/);
 assert.match(logs[1].stdout,/COMMAND_EXIT_CODE="7"/);
}
try{
 if(browserName==='firefox'){
  assert.equal(process.env.VIBEOS_FIREFOX_HEADED,'1','headed Firefox required');
  ff=await startFirefox({port,width:1280,height:800,onError:e=>console.log('ff error',e)});stop=()=>ff.stop();
  await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
  tab={eval:ff.evaluate,click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},key:ff.key,goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'})};
 }else{
  browser=await launchBrowser(port,'app-commands');stop=()=>browser.close();tab=await openPage(browser.endpoint);
  await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});
  const codes={Enter:13,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,Backspace:8};
  tab.key=async(name,mods)=>{const punctuation={' ':['Space',32],'-':['Minus',189],'/':['Slash',191],'.':['Period',190],'&':['Digit7',55], '|':['Backslash',220],'^':['Digit6',54],'$':['Digit4',52],';':['Semicolon',186],':':['Semicolon',186],'?':['Slash',191],'=':['Equal',187],'>':['Period',190],'\"':['Quote',222]};const code=punctuation[name]?.[0]||(/^[a-z]$/i.test(name)?'Key'+name.toUpperCase():/^\d$/.test(name)?'Digit'+name:name);const n=punctuation[name]?.[1]||codes[name]||name.toUpperCase().charCodeAt(0);await tab.send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods,...(name.length===1&&!mods?{text:name,unmodifiedText:name}:{})});await tab.send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods});};
 }
 await tab.goto(url);
 await wait('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")','desktop ready',90000);
 await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await wait('!!('+frame+'?.vibeosSession?.kernel)','session ready');
 await open();
 if(ff)await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
 await wait(output+'.includes("$ ")','prompt',90000);
 await command('echo parity-ready','parity-ready');
 const locate='(()=>{const w=[...document.querySelectorAll(".vo-window")].filter(w=>!w.hidden&&w.querySelector(".vo-gtk-holder")).at(-1);if(!w)return null;const r=w.getBoundingClientRect(),active=document.activeElement;return {x:r.x,y:r.y,width:r.width,height:r.height,focus:document.hasFocus(),owner:active?.className,inside:w.contains(active),animations:document.getAnimations().filter(a=>a.playState==="running").length+(document.querySelector("iframe.vo-native-session-frame")?.contentDocument?.getAnimations().filter(a=>a.playState==="running").length||0)};})()';
 const bounds=await wait(locate,'terminal bounds',15000);
 await tab.click(bounds.x+bounds.width/2,bounds.y+12);await pause(300);
 // f5ef5453 endpoint rule: actual panel geometry and physical backing.
 // A native GLib timer slide is not a DOM animation. Settle the entire
 // viewport, not just the terminal, when comparing a matched dock state.
 const move=(x,y)=>ff?ff.move(x,y):tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
 const panels=async()=>tab.eval(`[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].map(c=>{const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backing:[c.width,c.height]}})`);
 const endpoint=p=>{
  const dock=p.filter(r=>r.y>400&&r.width>100);
  if(!dock.length||!p.some(r=>r.y===0&&r.width===1280)||!p.every(r=>r.backing[0]===Math.round(r.width*scale)&&r.backing[1]===Math.round(r.height*scale)))return null;
  return dock.every(r=>r.y>=797)?'hidden':dock.some(r=>r.y===751&&r.height===49)?'shown':null;
 };
 if(matchedDock){
  // Park at an ordinary desktop coordinate, away from the terminal/dock.
  // If reference/candidate needs the shown endpoint, reveal with real
  // edge motion, park again, and verify it remains naturally shown.
  await move(100,100);await pause(1500);
  if(matchedDock==='shown'&&endpoint(await panels())!=='shown'){
   await move(489,798);await pause(1500);await move(100,100);await pause(1500);
  }
  console.log('PARKED_DOCK',JSON.stringify({pointer:[100,100],endpoint:endpoint(await panels()),panels:await panels()}));
 }
 const t=Date.now();let previous=null,previousPanel=null,settled=null;
 for(let i=0;i<35;i++){
  const info=await tab.eval(locate);if(!info||!info.focus||!info.inside||info.animations){await pause(200);continue;}
  const panel=matchedDock?await panels():null;
  const dock=panel?endpoint(panel):null;
  if(matchedDock&&(!dock||(matchedDock!=='either'&&dock!==matchedDock))){previous=null;previousPanel=null;await pause(500);continue;}
  await capture('sample');const data=readFileSync(outDir+'/'+browserName+'-'+kind+'-'+scale+'-sample.png');
  const png=decodePng(data);assert.deepEqual([png.width,png.height],[1280*scale,800*scale]);
  const crop=cropPng(data,info,scale);
  const sample=matchedDock?png:crop,panelKey=JSON.stringify(panel);
  // Recheck panel geometry after screenshot; do not accept a slide.
  if(matchedDock&&panelKey!==JSON.stringify(await panels())){previous=null;previousPanel=null;await pause(500);continue;}
  if(previous&&sample.width===previous.width&&sample.height===previous.height&&sample.data.equals(previous.data)&&previousPanel===panelKey){settled={data,crop,info,...(matchedDock?{panel,dock,pointer:[100,100]}:{})};break;}
  previous=sample;previousPanel=panelKey;await pause(matchedDock?1000:200);
 }
 if(!settled){console.log('SETTLE BLOCKED',JSON.stringify(await tab.eval(locate)));throw Error('settled focused terminal crop unavailable');}
 const prefix=outDir+'/'+browserName+'-'+kind+'-'+scale;
 writeFileSync(prefix+'-viewport.png',settled.data);writeFileSync(prefix+'-terminal.png',encodePng(settled.crop));
 console.log('SETTLED',JSON.stringify({...settled.info,ms:Date.now()-t,...(matchedDock?{panel:settled.panel,dock:settled.dock,pointer:settled.pointer,settling:'full-viewport'}:{})}));
 console.log('TRANSCRIPT',JSON.stringify(await tab.eval(probe)));
 if(mode==='on'){
  await focus();
  for(const [line,expected] of [
   ['factor 42','42: 2 3 7'],
   ['/usr/bin/factor 84','84: 2 2 3 7'],
   ['/bin/factor 105','105: 3 5 7'],
   ['numfmt --to=iec 2048','2.0K'],
   ['factor --not-a-real-option; echo factor-status:$?','factor-status:1'],
   ['which factor',landed?'/usr/bin/factor':'/bin/factor'],
   ['head -n 1 /usr/bin/factor','#!/usr/bin/env node'],
   ["echo echo local-factor >/tmp/factor; chmod 755 /tmp/factor; /tmp/factor",'local-factor'],
   ...(landed?[
    ['PATH=/tmp:/bin factor','local-factor'],
    ['nice','0'],
    ['sysctl -n kernel.hostname','vibeos'],
    ['df -P /home/user; echo df-status:$?','df-status:0'],
    ['uptime -p; echo uptime-status:$?','uptime-status:0']
   ]:[])
  ]){await command(line,expected);console.log('PASS',line,expected);}
  // Independent real native session execution, not an injected kernel function.
  const result=await tab.eval('(async()=>{const s='+frame+'.vibeosSession;return await s.run(["factor","99"]);})()');
  console.log('NATIVE',JSON.stringify(result));assert.equal(result.code,0);assert.match(result.stdout,/99: 3 3 11/);
  if(landed)await probeProviders();
 }else if(mode==='off'||mode==='master'){
  await focus();
  await command('test -e /usr/bin/factor; echo file-status:$?','file-status:1');
  console.log('PASS launcher absent');
  await command('factor 42; echo factor-status:$?','factor-status:127');
  console.log('PASS unregistered factor absent');
 }
 console.log('POST_TRANSCRIPT',JSON.stringify(await tab.eval(probe)));

}catch(e){console.error(e);if(tab)try{console.log('OUTPUT',JSON.stringify(await getOutput()));console.log('CONSOLE',tab.console?.slice(-30));console.log('ERRORS',tab.errors?.slice(-15));await capture('failure');}catch{}process.exitCode=1;}
finally{await tab?.close?.();await stop?.();server.closeAllConnections();server.close();}
