// Reproduce relative rm and cwd persistence in the actual WASM XFCE terminal.
// Fixed mode reuses the captured frozen reference from the matching cell.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const root=resolve(process.argv[2]);const release=resolve(process.argv[3]);
const live=process.env.RM_RELEASE_URL||'https://vibeos.fracit.al/';
const labels=['master','candidate','reference'];
const browserName=process.argv[4]||'chrome',scale=Number(process.env.SCALE||1),port=Number(process.env.DEBUG_PORT||9834);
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
const servers=await Promise.all([serve(root,release),serve(resolve(process.env.RM_FROZEN))]);let browser,tab,ff;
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
 const label=labels[i],started=Date.now(),url=i===0?live:'http://127.0.0.1:'+servers[i-1].address().port;
 console.log('START',label,url,scale);
 await tab.goto(url);await wait('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")',label+' native shell',180000);
 await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await wait(`!!(${frame})?.vibeosSession?.kernel`,label+' session');const loadMs=Date.now()-started;
 const desktop=await wait(`(async()=>{const c=document.querySelector('canvas[data-gtk-shell="desktop"]');if(!c)return null;const o=document.createElement('canvas');o.width=c.width;o.height=c.height;const ctx=o.getContext('2d');if(c.vibeosSnapshot){const b=await c.vibeosSnapshot(c.width,c.height);if(!b)return null;ctx.drawImage(b,0,0);b.close();}else ctx.drawImage(c,0,0);return {w:o.width,h:o.height,sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',ctx.getImageData(0,0,o.width,o.height).data))).map(x=>x.toString(16).padStart(2,'0')).join('')};})()`,label+' desktop');
 const config='[Configuration]\nFontName=Inconsolata 10.5\nColorForeground=#e7e7e7\nColorBackground=#151515\nColorPalette=#181818;#cd0000;#80c891;#cdcd00;#82b5e5;#cd00cd;#79d1d2;#e5e5e5;#7f7f7f;#ff0000;#00ff00;#ffff00;#5c5cff;#ff00ff;#00ffff;#ffffff\nMiscCursorBlinks=FALSE\nMiscCursorShape=TERMINAL_CURSOR_SHAPE_BLOCK\n';
 await session(`await s.ready;await s.fs('write','/home/user/.config/xfce4/terminal/terminalrc',${JSON.stringify(config)});return true;`);
 const scratch='/home/user/dsh-rm-probe-07112a10',nested=scratch+'/nested',file='rm-probe-07112a10.txt';
 await session(`await s.fs('mkdir',${JSON.stringify(nested)});return true;`);
 assert.equal(await session(`return s.fs('exists','/'+${JSON.stringify(file)});`),false,'root namesake absent');

 const title='RM oracle';const proc=await session(`await s.ready;return s.spawn(${JSON.stringify(['xfce4-terminal','--disable-server','--title='+title,'--geometry=80x24+80+100','--hold','--working-directory='+scratch,'--execute','/bin/dsh'])});`);assert.ok(proc?.pid>0,label+' native terminal spawned');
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
 const checkCwd=async expected=>{
  const actual=await cmd('pwd');assert.ok(actual.includes('\r\n'+expected+'\r\n'),label+' wrong cwd '+JSON.stringify(actual));
 };
 const runCase=async (name,dir)=>{
  await checkCwd(dir);
  await cmd('printf scratch > '+file);
  assert.equal(await session(`return s.fs('exists',${JSON.stringify(dir+'/'+file)});`),true,'created exact scratch file');
  await cmd('ls -l '+file);
  const rm=await cmd('rm -f '+file);
  const status=await cmd('echo $?');
  const exists=await session(`return s.fs('exists',${JSON.stringify(dir+'/'+file)});`);
  report.phases.push({name,dir,rm,status,exists,ok:!exists&&status.includes('\r\n0\r\n')});save();
 };
 try{
 await wait(`(${transcript}||[]).some(t=>t.output.includes('$ '))`,label+' prompt');await focus();
 await runCase('initial',scratch);
 // Measure cwd persistence independently. Do not run rm after an unexpected cwd.
 await cmd('cd nested');
 const p1=await cmd('pwd'),p2=await cmd('pwd');
 report.cwdPersistent=p1.includes('\r\n'+nested+'\r\n')&&p2.includes('\r\n'+nested+'\r\n');save();
 {
  // Older shells reimport stale process.env.PWD at each prompt. Use one
  // invocation for the second reproduction, with an absolute scratch cwd
  // guard and exact unique file name. Never target a different directory.
  const line='cd '+nested+' && printf scratch > '+file+' && pwd; ls -l '+file+'; if [ "$PWD" = "'+nested+'" ] && [ -f '+file+' ]; then rm -f '+file+'; echo $?; else echo SKIPPED; fi';
  const output=await cmd(line);
  const exists=await session(`return s.fs('exists',${JSON.stringify(nested+'/'+file)});`);
  report.phases.push({name:'after-cd-compound',dir:nested,output,exists,ok:!exists&&output.includes('\r\n0\r\n')&&!output.includes('\r\nSKIPPED\r\n')});save();
 }
 shots.result=await capture('result');report.capture=shots.result.info;report.transcript=await get();save();
 if(process.env.RM_ONLY_CANDIDATE){
  assert.ok(report.cwdPersistent,'cwd survives two separate pwd commands');
  await runCase('after-cd',nested);
  await checkCwd(nested);
  const fixture=readFileSync(new URL('./readline/tty-oracle.sh',import.meta.url),'utf8');
  await session(`await s.fs('write',${JSON.stringify(nested+'/tty-oracle.sh')},${JSON.stringify(fixture)});return true;`);
  const output=await cmd('source tty-oracle.sh');
  const start=output.indexOf('tty-oracle-start\r\n'),end=output.indexOf('tty-oracle-end\r\n',start)+'tty-oracle-end\r\n'.length;
  assert.ok(start>=0&&end>start,'tty oracle markers');
  const bytes=Buffer.from(output.slice(start,end));writeFileSync(out+'/candidate-tty.bytes',bytes);
  const absent=!(await session(`return s.fs('exists',${JSON.stringify(nested+'/tty-oracle-file')});`));
  report.tty={bytes:bytes.length,sha256:hash(bytes),cleanupAbsent:absent,nativeExact:bytes.equals(readFileSync(process.env.TTY_ORACLE_BYTES))};save();
  assert.ok(report.tty.nativeExact&&absent,'tty oracle and cleanup');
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
  const special={';':['Semicolon',186],':':['Semicolon',186],'&':['Digit7',55],'"':['Quote',222],'=':['Equal',187],'[':['BracketLeft',219],']':['BracketRight',221],'/':['Slash',191],'?':['Slash',191],'>':['Period',190],'$':['Digit4',52],Enter:['Enter',13],' ':['Space',32],'+':['Equal',187],'-':['Minus',189],'.':['Period',190],'_':['Minus',189]};
  const [code,n]=special[name]??(/^[0-9]$/.test(name)?['Digit'+name,name.charCodeAt(0)]:['Key'+name.toUpperCase(),name.toUpperCase().charCodeAt(0)]);
  if(/^[A-Z]$/.test(name)||name==='+'||name==='_'||name==='>'||name==='$'||name==='?'||name==='&'||name==='"'||name===':')mods|=8;
  const base={key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods};
  await tab.send('Input.dispatchKeyEvent',{type:'keyDown',...base,...(name.length===1&&!(mods&~8)?{text:name,unmodifiedText:name}: {})});
  await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...base});
  };
 }
 const runs=[];for(const i of (process.env.RM_ONLY_CANDIDATE?[1]:[0,1,2]))runs[i]=await run(i);
 const comp={browser:browserName,scale,runs:runs.map(r=>r?.info),cases:{}};
 for(const i of [0,1]){
  let x=runs[i]?.shots.result,y=runs[2]?.shots.result;
  if(x&&process.env.RM_REFERENCE_CAPTURE){const dir=process.env.RM_REFERENCE_CAPTURE;const r=JSON.parse(readFileSync(dir+'/reference.json'));const bytes=readFileSync(dir+'/reference-result.rgba');assert.equal(hash(bytes),r.capture.sha256);y={w:r.capture.w,h:r.capture.h,sha256:r.capture.sha256,bytes};}
  if(x&&y){let count=null;if(x.w===y.w&&x.h===y.h){count=0;for(let j=0;j<x.bytes.length;j+=4)if(x.bytes.readUInt32BE(j)!==y.bytes.readUInt32BE(j))count++;}
   comp.cases[labels[i]]={candidate:{w:x.w,h:x.h,sha256:x.sha256},reference:{w:y.w,h:y.h,sha256:y.sha256},differingPixels:count,exact:count===0};}
 }
 writeFileSync(out+'/comparison.json',JSON.stringify(comp,null,2));console.log('PAIR',JSON.stringify(comp.cases));if(runs.some(r=>r.info.error||r.info.phases.length!==(process.env.RM_ONLY_CANDIDATE?3:2)||r.info.phases.some(p=>!p.ok)))process.exitCode=1;

}catch(e){console.error(e);try{console.log('PTY',JSON.stringify(await get()));await image(out+'/failure.png');}catch{}process.exitCode=1;}
finally{await tab?.close?.();await browser?.close();await ff?.stop();for(const server of servers){server.closeAllConnections();server.close();}}
