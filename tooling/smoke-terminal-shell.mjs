// Real browser key events. Serve the supplied full/lite build privately;
// run once per browser and device scale, with a fresh disposable profile.
// DEBUG_PORT=9816 SCALE=1 node tooling/smoke-terminal-shell.mjs dist chrome native
// VIBEOS_FIREFOX_HEADED=1 DEBUG_PORT=9817 SCALE=2 xvfb-run -a -s '-screen 0 1600x1000x24' node tooling/smoke-terminal-shell.mjs dist firefox native
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const root=resolve(process.argv[2]||'dist'), browserName=process.argv[3]||'chrome';
const kind=process.argv[4]||'native', html=kind==='html', standalone=kind==='standalone';
const scale=Number(process.env.SCALE||1), port=Number(process.env.DEBUG_PORT||9816);
const readlineOnly=process.env.VIBEOS_READLINE_ONLY==='1';
assert.ok(port!==9357&&port!==4321);
const outDir=resolve(process.env.VIBEOS_TERMINAL_SMOKE_OUT||'.parity/history');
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
const url='http://127.0.0.1:'+server.address().port+(standalone?'/native/session/?fresh=1':'/');
const frame=standalone?'window':'document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const probe='(()=>{const w='+frame+'; const k=w?.vibeosSession?.kernel;if(!k)return null;return {procs:[...k.procs.values()].filter(p=>!p.exited).map(p=>({name:p.name,argv:p.argv,pid:p.pid,host:p.host})),ptys:[...k.ptys.values()].map(p=>({index:p.index,fg:p.fg,lflag:p.termios.lflag,input:k.transcriptText(p.transcript).input,output:k.transcriptText(p.transcript).output})),trace:w.__historyTrace||[]};})()';
const rows='[...document.querySelectorAll(".xterm-rows")].at(-1)?.innerText||""';
const output=html?'('+rows+')':'(('+probe+')?.ptys?.at(-1)?.output||"")';
const getOutput=()=>tab.eval(output);
const wait=async (expr,label,ms=90000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await tab.eval(expr);if(last)return last;}catch(e){last=e.message;}await pause(150);}throw Error(label+': '+JSON.stringify(last));};
const key=async(name,mods=0)=>{await tab.key(name,mods);await pause(25);};
const type=async(s)=>{for(const c of s)await key(c);};
const hasLine=(str,line)=>str.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').split(/\r?\n/).some(s=>s.trim()===line);
const checkLine=async (want,previous='')=>{
 const end=Date.now()+12000;let s='';
 while(Date.now()<end){s=await getOutput();const tail=html?s:s.slice(previous.length);const plain=tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);if(html?plain.at(-2)===want&&plain.at(-1)?.endsWith('$'):hasLine(tail,want)&&plain.at(-1)?.endsWith('$'))return;await pause(100);}
 throw Error('expected output line '+want+': '+JSON.stringify(s));
};
const command=async (s,want)=>{const prev=await getOutput();await type(s);await key('Enter');if(want)await checkLine(want,prev);await pause(200);};
const capture=async label=>{
 const path=outDir+'/'+browserName+'-'+kind+'-'+scale+'-'+label+'.png';
 if(ff)writeFileSync(path,Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64'));
 else await tab.screenshot(path);
 if(html){
  const rect=await tab.eval('(()=>{const t=[...document.querySelectorAll(".xterm-screen")].at(-1);const r=t.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,rows:t.querySelectorAll(".xterm-rows > div").length,devicePixelRatio:devicePixelRatio,font:getComputedStyle(t.querySelector(".xterm-rows")).font};})()');
  writeFileSync(path+'.json',JSON.stringify(rect));
 }
 console.log('SCREEN',path);
};
const focus=async()=>{
 const selector=html?'.xterm-screen':'.vo-window[data-gtk-app=native-terminal] .vo-gtk-holder';
 const target=standalone?await wait('(()=>{const a=[...document.querySelectorAll("canvas")].map(c=>c.getBoundingClientRect()).filter(r=>r.width>300&&r.height>200);const r=a.at(-1);return r&&{x:r.x+r.width/2,y:r.y+r.height/2};})()','canvas'):await wait('(()=>{const r=[...document.querySelectorAll('+JSON.stringify(selector)+')].at(-1)?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2};})()','terminal window');
 if(ff)await ff.focusContent();
 await tab.click(target.x,target.y);await pause(300);
 assert.ok(await tab.eval('document.hasFocus()'),'document must have focus before real keyboard events');
};
const open=async()=>{await tab.eval('window.vibeosApps.open("terminal",["/home/user"])');await focus();};
try{
 if(browserName==='firefox'){
  assert.equal(process.env.VIBEOS_FIREFOX_HEADED,'1','headed Firefox required');
  ff=await startFirefox({port,width:1280,height:800,onError:e=>console.log('ff error',e)});stop=()=>ff.stop();
  await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
  tab={eval:ff.evaluate,click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},key:ff.key,goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'})};
 }else{
  browser=await launchBrowser(port,'terminal-shell');stop=()=>browser.close();tab=await openPage(browser.endpoint);
  await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});
  const codes={Escape:27,Tab:9,Enter:13,ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,Backspace:8};
  tab.key=async(name,mods)=>{const punctuation={' ':['Space',32],'-':['Minus',189],'/':['Slash',191],'.':['Period',190],"'":['Quote',222],'"':['Quote',222],'\\':['Backslash',220],'~':['Backquote',192]};const shifted={'!':['Digit1',49,'1'],'$':['Digit4',52,'4'],'X':['KeyX',88,'x']};const sh=shifted[name];if(sh)mods|=8;const code=sh?.[0]||punctuation[name]?.[0]||(/^[a-z]$/i.test(name)?'Key'+name.toUpperCase():/^\d$/.test(name)?'Digit'+name:name);const n=sh?.[1]||punctuation[name]?.[1]||codes[name]||name.toUpperCase().charCodeAt(0);await tab.send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods,...(name.length===1&&!(mods&7)?{text:name,unmodifiedText:sh?.[2]||name}:{})});await tab.send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods});};
 }
 await tab.goto(url);
 if(!standalone){
  await wait('document.querySelector("#vibeos-root")?.dataset.nativeShell === '+JSON.stringify(html?'legacy':'native')+' && !document.getElementById("vo-loader")','desktop ready',180000);
  await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
  if(!html)await wait('!!('+frame+'?.vibeosSession?.kernel)','session ready');
  await open();
 }else{
  await wait('!!window.vibeosSession?.kernel','standalone kernel');
  await tab.eval('window.vibeosSession.ready.then(()=>true)');
  await tab.eval('(()=>{const k=window.vibeosSession.kernel;window.__ttyIoctls=[];const set=k.ptys.set;k.ptys.set=function(i,p){const ioctl=p.ioctl;p.ioctl=function(ep,caller,req,...a){const before=this.termios.lflag;const r=ioctl.call(this,ep,caller,req,...a);if([0x5401,0x5402,0x5403,0x5404,0x5413].includes(req))window.__ttyIoctls.push({pid:caller.pid,req,before,after:this.termios.lflag,value:r.value});return r;};return set.call(this,i,p);};})()');
  await tab.eval('window.vibeosSession.spawn(["xfce4-terminal"])');
  await focus();
 }
 await wait(output+'.includes("$ ")','prompt',90000);
 if(!standalone)assert.match((await getOutput()).replace(/\x1b\[[0-9;?]*[A-Za-z]/g,''),/\u2b22 user@vibeos:~\$/);
 if(!html){
  await tab.eval('(()=>{const w='+frame+';const k=w.vibeosSession.kernel;w.__historyTrace=[];for(const p of k.ptys.values()){const read=p.read;p.read=function(...a){const r=read.apply(this,a);if(a[0]===this.s&&r?.value>0)w.__historyTrace.push({bytes:[...r.bytes],lflag:this.termios.lflag});return r;};}})()');
 }
 await command('echo one','one');await command('echo two','two');
 const prev=await getOutput();await key('ArrowUp');await key('ArrowUp');await key('Enter');await checkLine('one',prev);
 // A distinct command makes cursor editing independently observable.
 await type('echo ac');await key('ArrowLeft');await type('b');await key('ArrowRight');await key('Home');await key('End');await key('Enter');await checkLine('abc',await Promise.resolve(prev));
 const beforeSearch=await getOutput();await key('r',2);await type(standalone?'echo two':'two');
 if(html){await wait(output+'.includes("(reverse-i-search)") && '+output+'.includes("echo two")','reverse search visible',12000);await capture('reverse-search');}
 await key('Enter');await checkLine('two',beforeSearch);
 if(html){
  await type('echo original-draft');await key('r',2);await type('two');
  await key('g',2);await key('Enter');await checkLine('original-draft');
  await command('echo search-alpha','search-alpha');await command('echo search-beta','search-beta');
  await key('r',2);await type('search-');await key('r',2);await key('Enter');await checkLine('search-alpha');
  await type('echo abdc');await key('t',2);await key('Enter');await checkLine('abcd');
  await type('echo hello');await key('a',2);await key('e',2);await key('w',2);await key('y',2);await key('Enter');await checkLine('hello');
  await type('echo abcd');await key('2',1);await key('b',2);await type('X');await key('Enter');await checkLine('abXcd');
  await command('echo forward-left','forward-left');await command('echo forward-right','forward-right');
  await key('r',2);await type('forward-');await key('r',2);await key('s',2);await key('s',2);await key('Enter');await checkLine('forward-right');
  await command('echo expansion-marker','expansion-marker');await command('!!','expansion-marker');
  await command('echo !$','expansion-marker');
  await command("history -p '!$'",'expansion-marker');
  console.log('PASS readline real-key reverse search, abort, repeat, forward search, transpose, yank, numeric argument');
 }
 if(standalone)console.log('LIMIT standalone BusyBox CONFIG_FEATURE_REVERSE_SEARCH is disabled; Ctrl+R is not a reverse search.');
 if(!html){const trace=await tab.eval(probe);console.log('TRACE',JSON.stringify(trace));const stream=trace.trace.flatMap(r=>r.bytes);assert.ok(stream.some((b,i)=>b===27&&(stream[i+1]===91||stream[i+1]===79)&&stream[i+2]===65),'Up reached slave');assert.ok(trace.trace.filter(r=>r.bytes.includes(27)).every(r=>(r.lflag&2)===0),'ICANON off while reading arrow keys');}
 if(readlineOnly){
  await capture('readline-final');
 }else if(!standalone){
  await type('echo draft');await key('ArrowUp');await key('ArrowDown');await key('Enter');await checkLine('draft');
  await type('junk');await key('a',2);await key('k',2);await type('echo ctrl');await key('e',2);await type(' word');await key('w',2);await key('Enter');await checkLine('ctrl');
  await type('throwaway');await key('u',2);await type('echo cleared');await key('Enter');await checkLine('cleared');
  await type('echo shouldnotexecute');await key('c',2);await pause(300);await command('echo interrupt-ready','interrupt-ready');
  await type('sleep 10');await key('Enter');await pause(700);await key('c',2);await pause(500);await command('echo foreground-ok','foreground-ok');
  await command('cd /tmp');await wait(output+'.replace(/\\x1b\\[[0-9;?]*[A-Za-z]/g,"").includes(":/tmp$")','cwd prompt');
  await command('cd /home/user');
  await command("mkdir -p tabprobe-directory");
  await command("touch tabprobe-alpha tabprobe-beta 'tabspace name'");
  const completed=async (prefix,want,tabs=1,suffix='')=>{
   const previous=await getOutput();await type(prefix);for(let i=0;i<tabs;i++)await key('Tab');await type(suffix);await key('Enter');await checkLine(want,previous);
  };
  await completed('ech','completion-command',1,'completion-command');console.log('PASS Tab command');
  const beforeAmbiguous=await getOutput();
  await type('echo tabp');await key('Tab');await key('Tab');
  await wait('('+output+').includes("tabprobe-alpha") && ('+output+').includes("tabprobe-beta")','Tab ambiguity listing',12000);
  await key('Enter');await checkLine('tabprobe-',beforeAmbiguous);console.log('PASS Tab common prefix and listing');
  await completed('echo tabprobe-d','tabprobe-directory/');console.log('PASS Tab directory');
  await completed("echo 'tabsp",'tabspace name');console.log('PASS Tab quoted filename');
  await command('echo persistent-marker','persistent-marker');
  await capture('before-exit');
  const pid=html?null:(await tab.eval(probe)).procs.find(p=>p.name==='dsh')?.pid;
  await key('d',2);
  if(html)await wait(output+'.includes("Process exited with code")','Ctrl+D exit');
  else await wait('!('+probe+').procs.some(p=>p.pid==='+pid+')','Ctrl+D exit');
  await open();await wait(output+'.includes("$ ")','reopened prompt');
  const beforeRecall=await getOutput();await key('ArrowUp');await key('Enter');await checkLine('persistent-marker',beforeRecall);
  await capture('reopened');
  await command('history 2');
  await wait(output+'.includes("echo persistent-marker") && '+output+'.trimEnd().endsWith("$")','history builtin');
  const history=await getOutput();
  assert.match(history,/\d+  echo persistent-marker/,'history builtin lists persistent command');
  await command('history -c');
  await wait(output+'.trimEnd().endsWith("$")','history clear');
  const beforeList=await getOutput();
  await command('history 10');
  await checkLine('1  history 10',beforeList);
  await key('l',2);
  await pause(200);
  if(!html)assert.ok((await getOutput()).includes('\x1b[2J\x1b[H'),'Ctrl+L clears screen');

  }else{
  const calls=await tab.eval('window.__ttyIoctls');
  console.log('IOCTL',JSON.stringify(calls));
  assert.ok(calls.some(c=>c.req===0x5401&&c.value===0),'TCGETS returns success');
  assert.ok(calls.some(c=>[0x5402,0x5403,0x5404].includes(c.req)&&c.value===0&&(c.after&2)===0),'TCSETS clears ICANON');
  await capture('standalone');
 }
 console.log('PASS terminal shell',browserName,kind,scale+'x');
}catch(e){console.error(e);if(tab)try{console.log('OUTPUT',JSON.stringify(await getOutput()));console.log('CONSOLE',tab.console?.slice(-30));await capture('failure');}catch{}process.exitCode=1;}
finally{await tab?.close?.();await stop?.();server.closeAllConnections();server.close();}
