// Real native WASM XFCE terminal: separate prompt option tests and
// unmasked RGBA comparison of the identical two-prompt sequence.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const root=resolve(process.argv[2]),release=resolve(process.argv[3]),frozen=resolve(process.argv[4]);
const browserName=process.argv[5]||'chrome',scale=Number(process.env.SCALE||1),port=Number(process.env.DEBUG_PORT||9834);
const oracle=JSON.parse(readFileSync(process.env.DSH_OPTIONS_ORACLE,'utf8'));
const pipeLine='[ -t 1 ] | cat && echo tty || echo notty';
const pipeWant=oracle.cases.filter(c=>c.line===pipeLine)[1];
assert.equal(pipeWant.output,'notty\n');
assert.ok(port!==9357&&port!==4321&&!(port>=9610&&port<=9626));

const out=resolve(process.env.VIBEOS_TERMINAL_SMOKE_OUT||'.parity/readline-native');mkdirSync(out,{recursive:true});
const serve=async (root,fallback)=>{
 const server=createServer((req,res)=>{
  let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
  if(!file.startsWith(root+'/')&&file!==root){res.writeHead(403).end();return;}
  if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
  if(!existsSync(file)&&fallback){const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);if(pathname==='/native/session/vibeos-session.mjs'){file=resolve('wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs');}else{file=resolve(fallback,'.'+pathname);if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';}}
  if(!existsSync(file)){res.writeHead(404).end();return;}
  const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
  res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(file)]||'application/octet-stream'});createReadStream(file).pipe(res);
 });server.listen(0,'127.0.0.1');await once(server,'listening');return server;
};
const servers=await Promise.all([serve(root,release),serve(frozen)]);let browser,tab,ff;
const hash=b=>createHash('sha256').update(b).digest('hex');
const wait=async(expr,label,ms=45000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await tab.eval(expr);if(last)return last;}catch(e){last=String(e);}await pause(100);}throw Error(label+': '+JSON.stringify(last));};
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const session=body=>tab.eval(`(async()=>{const w=${frame},s=w?.vibeosSession;if(!s)return null;${body}})()`);
const transcript=`(()=>{const k=(${frame})?.vibeosSession?.kernel;if(!k)return null;return k.transcripts.map(t=>k.transcriptText(t));})()`;
const key=async(name,mods=0)=>{await tab.key(name,mods);await pause(10);};
const type=async(s)=>{for(const c of s)await key(c);};
const get=()=>tab.eval(transcript);
const enter=async s=>{await type(s);await key('Enter');await pause(350);};
const image=async path=>{const b=ff?Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64'):await tab.screenshot();writeFileSync(path,b);return decodePng(b);};
const crop=(png,r)=>{const x=Math.round(r.x*scale),y=Math.round(r.y*scale),w=Math.round(r.w*scale),h=Math.round(r.h*scale);assert.ok(x>=0&&y>=0&&x+w<=png.width&&y+h<=png.height,'terminal within viewport');const b=Buffer.alloc(w*h*4);for(let row=0;row<h;row++)png.data.copy(b,row*w*4,((y+row)*png.width+x)*4,((y+row)*png.width+x+w)*4);return {w,h,bytes:b,sha256:hash(b)};};
const run=async(i)=>{
 const label=i?'reference':'candidate',started=Date.now(),url='http://127.0.0.1:'+servers[i].address().port;
 console.log('START',label,url,scale);
 await tab.goto(url);await wait('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")',label+' native shell',180000);
 await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await wait(`!!(${frame})?.vibeosSession?.kernel`,label+' session');const loadMs=Date.now()-started;
 const desktop=await wait(`(async()=>{const c=document.querySelector('canvas[data-gtk-shell="desktop"]');if(!c)return null;const o=document.createElement('canvas');o.width=c.width;o.height=c.height;const ctx=o.getContext('2d');if(c.vibeosSnapshot){const b=await c.vibeosSnapshot(c.width,c.height);if(!b)return null;ctx.drawImage(b,0,0);b.close();}else ctx.drawImage(c,0,0);return {w:o.width,h:o.height,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',ctx.getImageData(0,0,o.width,o.height).data))).map(x=>x.toString(16).padStart(2,'0')).join('')};})()`,label+' desktop');
 const config='[Configuration]\nFontName=Inconsolata 10.5\nColorForeground=#e7e7e7\nColorBackground=#151515\nColorPalette=#181818;#cd0000;#80c891;#cdcd00;#82b5e5;#cd00cd;#79d1d2;#e5e5e5;#7f7f7f;#ff0000;#00ff00;#ffff00;#5c5cff;#ff00ff;#00ffff;#ffffff\nMiscCursorBlinks=FALSE\nMiscCursorShape=TERMINAL_CURSOR_SHAPE_BLOCK\n';
 await session(`await s.ready;await s.fs('write','/home/user/.config/xfce4/terminal/terminalrc',${JSON.stringify(config)});return true;`);
 const scratch='/home/user/option-probe';
 await session(`await s.fs('mkdir',${JSON.stringify(scratch)});return true;`);
 const title='Options oracle';const proc=await session(`await s.ready;return s.spawn(${JSON.stringify(['xfce4-terminal','--disable-server','--title='+title,'--geometry=80x24+80+100','--hold','--working-directory='+scratch,'--execute','/bin/dsh'])});`);assert.ok(proc?.pid>0,label+' native terminal spawned');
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
 const report={label,url,loadMs,desktop,phases:[],commands:[]};const shots={};
 const save=()=>writeFileSync(out+'/'+label+'.json',JSON.stringify(report,null,2));
 const current=async()=>{let t=await get();return t.find(t=>t.output.includes('$ '))?.output||''};
 const cmd=async line=>{
  let before=(await current()).length;
  await enter(line);
  await wait(`(${transcript}||[]).some(t=>t.output.length>${before}&&t.output.endsWith('$ '))`,label+' prompt after '+line,20000);
  const output=(await current()).slice(before);
  report.commands.push({line,output});report.transcript=await get();save();
  console.log(label,line,JSON.stringify(output));return output;
 };
 const check=async(line,want)=>{
  const output=await cmd(line);
  assert.ok(output.includes('\r\n'+want+'\r\n'),label+' '+line+': '+JSON.stringify(output));
  return output;
 };
 try{
 await wait(`(${transcript}||[]).some(t=>t.output.includes('$ '))`,label+' prompt');await focus();
 shots.baseline=await capture('baseline');
 await cmd('set -o pipefail');
 shots.set=await capture('set');
 const output=await cmd(pipeLine);
 report.twoPrompt={line:pipeLine,output,nativeExact:output.includes('\r\n'+pipeWant.output.trimEnd()+'\r\n')&&!output.includes('\r\ntty\r\n')};save();
 shots.result=await capture('result');
 report.captures=Object.fromEntries(Object.entries(shots).map(([k,v])=>[k,v.info]));save();
 if(!i){
  assert.ok(report.twoPrompt.nativeExact,'two-prompt pipefail oracle');
  await cmd('[ -t 1 ] | cat');await check('echo $?','1');
  await cmd('set +o pipefail');await check(pipeLine,'tty');
  report.phases.push('pipefail');save();
  await cmd('set -o nounset');await check('echo "$DSH_OPTIONS_UNSET"','bash: DSH_OPTIONS_UNSET: unbound variable');await check('echo $?','1');
  await check('echo "${DSH_OPTIONS_UNSET-default}"','default');
  await cmd('set +o nounset');await cmd('echo "$DSH_OPTIONS_UNSET"');await check('echo $?','0');
  report.phases.push('nounset');save();
  await cmd('echo old > option-file');await cmd('set -o noclobber');await check('echo new > option-file','bash: option-file: cannot overwrite existing file');await check('echo $?','1');await check('cat option-file','old');
  await cmd('set +o noclobber');await cmd('echo new > option-file');await check('cat option-file','new');
  report.phases.push('noclobber');save();
  await cmd('set -o errexit');await check('shopt -qo errexit && echo on || echo off','on');await check('false || echo recovered','recovered');
  await cmd('set +o errexit');await check('false; echo continued','continued');
  await cmd('set -o errexit');
  const processes=await session('return s.processes();');
  report.processesBeforeExit=processes;save();
  const shells=processes.filter(p=>p.name==='dsh'||p.argv?.[0]==='/bin/dsh');
  assert.equal(shells.length,1,'one live dsh');
  const pid=shells[0].pid,before=(await current()).length;
  await enter('false; echo unexpected');
  const ended=await wait(`(()=>{let k=(${frame}).vibeosSession.kernel;let p=k.procs.get(${pid});return p?.exited?{status:p.status,events:k.events.filter(e=>e.pid===${pid}&&e.kind==='exit')}:null})()`,'errexit shell exit',20000);
  const tail=(await current()).slice(before);
  assert.equal(ended.status,256,'exit 1 encoded wait status');
  assert.ok(!tail.includes('\r\nunexpected\r\n'),'errexit skipped tail command');
  report.commands.push({line:'false; echo unexpected',output:tail,exit:ended});report.shellExit=ended;report.phases.push('errexit');report.transcript=await get();save();
 }
 }catch(e){report.error=String(e);report.finalTranscript=await get();save();console.error(label,e);}

 return {info:report,shots};
};
try{
 if(browserName==='firefox'){
  assert.equal(process.env.VIBEOS_FIREFOX_HEADED,'1');assert.ok(process.env.DISPLAY&&!/^:10(?:\.0)?$/.test(process.env.DISPLAY),'isolated Xvfb required');ff=await startFirefox({port,width:1280,height:800});await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
  tab={eval:ff.evaluate,key:async(name,mods=0)=>{if(mods)execFileSync('xdotool',['key','--clearmodifiers','ctrl+'+name]);else if(name==='Enter')execFileSync('xdotool',['key','--clearmodifiers','Return']);else execFileSync('xdotool',['type','--clearmodifiers',name]);},move:ff.move,click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'})};
 }else{
  browser=await launchBrowser(port,'readline-native-pair');tab=await openPage(browser.endpoint);await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});
  tab.move=(x,y)=>tab.mouse('mouseMoved',x,y);tab.key=async(name,mods=0)=>{
  const special={'|':['Backslash',220],'{':['BracketLeft',219],'}':['BracketRight',221],';':['Semicolon',186],':':['Semicolon',186],'&':['Digit7',55],'"':['Quote',222],'=':['Equal',187],'[':['BracketLeft',219],']':['BracketRight',221],'/':['Slash',191],'?':['Slash',191],'>':['Period',190],'$':['Digit4',52],Enter:['Enter',13],' ':['Space',32],'+':['Equal',187],'-':['Minus',189],'.':['Period',190],'_':['Minus',189]};
  const [code,n]=special[name]??(/^[0-9]$/.test(name)?['Digit'+name,name.charCodeAt(0)]:['Key'+name.toUpperCase(),name.toUpperCase().charCodeAt(0)]);
  if(/^[A-Z]$/.test(name)||name==='+'||name==='_'||name==='>'||name==='$'||name==='?'||name==='&'||name==='"'||name===':'||name==='|'||name==='{'||name==='}')mods|=8;
  const base={key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods};
  await tab.send('Input.dispatchKeyEvent',{type:'keyDown',...base,...(name.length===1&&!(mods&~8)?{text:name,unmodifiedText:name}: {})});
  await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...base});
  };
 }
 const candidate=await run(0),reference=await run(1);
 const comp={browser:browserName,scale,desktopExact:JSON.stringify(candidate.info.desktop)===JSON.stringify(reference.info.desktop),candidate: candidate.info.twoPrompt,reference:reference.info.twoPrompt,cases:{}};
 for(const name of ['baseline','set','result']){
  const x=candidate.shots[name],y=reference.shots[name];
  if(!x||!y){comp.cases[name]={exact:false,missing:!x?'candidate':'reference'};continue;}
  let count=null;if(x.w===y.w&&x.h===y.h){count=0;for(let j=0;j<x.bytes.length;j+=4)if(x.bytes.readUInt32BE(j)!==y.bytes.readUInt32BE(j))count++;}
  comp.cases[name]={candidate:{w:x.w,h:x.h,sha256:x.sha256},reference:{w:y.w,h:y.h,sha256:y.sha256},differingPixels:count,exact:count===0};
 }
 comp.functionalPass=!candidate.info.error&&!reference.info.error&&candidate.info.twoPrompt?.nativeExact&&candidate.info.phases.length===4;
 writeFileSync(out+'/comparison.json',JSON.stringify(comp,null,2));console.log('PAIR',JSON.stringify(comp));if(!comp.functionalPass||!comp.desktopExact||Object.values(comp.cases).some(c=>!c.exact))process.exitCode=1;

}catch(e){console.error(e);try{console.log('PTY',JSON.stringify(await get()));await image(out+'/failure.png');}catch{}process.exitCode=1;}
finally{await tab?.close?.();await browser?.close();await ff?.stop();for(const server of servers){server.closeAllConnections();server.close();}}
