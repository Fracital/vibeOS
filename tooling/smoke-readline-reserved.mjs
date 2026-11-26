// OS key delivery probe, not CDP/BiDi synthesized keys.
// Run only under a dedicated xvfb-run with coordinator approval.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {chromePath,openPage,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
assert.ok(process.env.DISPLAY && process.env.DISPLAY!==':10');
const name=process.argv[2]||'chrome',port=Number(process.env.DEBUG_PORT||9834);
assert.ok(port!==9357&&port!==4321);
const records=new Map();
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/record'){
  const id=url.searchParams.get('id'),record=records.get(id);
  if(record)record.push(url.searchParams.get('event'));
  res.writeHead(204).end();return;
 }
 const id=url.searchParams.get('id'),full=url.searchParams.get('full')==='1';
 res.setHeader('Content-Type','text/html');
 res.end(`<html><title>Readline chord probe</title><body style="margin:0"><button style="width:100vw;height:100vh" id=focus>focus</button><script>
 const record=e=>navigator.sendBeacon('/record?id='+encodeURIComponent(${JSON.stringify(id)})+'&event='+encodeURIComponent(e));
 document.addEventListener('keydown',e=>{if(e.ctrlKey&&['w','t','n'].includes(e.key.toLowerCase())){record('key:'+e.key.toLowerCase());e.preventDefault();}});
 document.getElementById('focus').onclick=async()=>{if(${full}){try{await document.documentElement.requestFullscreen();record('fullscreen');if(navigator.keyboard){await navigator.keyboard.lock();record('lock:yes');}else record('lock:unsupported');}catch(e){record('lock:'+e.name);}}record('ready');};
 </script></body></html>`);
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
let profile,child,ff;
const xdo=(...args)=>execFileSync('xdotool',args,{stdio:'ignore'});
try{
 if(name==='firefox')ff=await startFirefox({port,width:1280,height:800});
 else{
  profile=mkdtempSync('/tmp/vibeos-readline-chords-');
  child=spawn(chromePath,['--remote-debugging-port='+port,'--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--window-size=1280,800','--window-position=0,0','about:blank'],{stdio:'ignore'});
  for(let i=0;i<100;i++){try{if((await fetch('http://127.0.0.1:'+port+'/json/version')).ok)break;}catch{}await pause(100);}
 }
 for(const full of [false,true])for(const key of ['w','t','n']){
  const id=(full?'full':'window')+'-'+key,events=[];records.set(id,events);
  const url=base+'/?id='+id+'&full='+Number(full);
  let tab,ctx;
  if(ff){
   ctx=(await ff.send('browsingContext.create',{type:'tab',background:false})).context;
   await ff.send('browsingContext.navigate',{context:ctx,url,wait:'complete'});
   await ff.send('browsingContext.activate',{context:ctx});
  }else{
   tab=await openPage('http://127.0.0.1:'+port);await tab.goto(url);await tab.send('Page.bringToFront');
  }
  await pause(400);
  // The active, isolated X11 window is the only window we send keys to.
  const windows=execFileSync('xdotool',['search','--onlyvisible','--name','Readline chord probe'],{encoding:'utf8'}).trim().split('\n');
  const wid=windows.at(-1);assert.ok(wid);
  xdo('windowfocus','--sync',wid);xdo('mousemove','--window',wid,'500','350','click','1');
  for(let i=0;i<30&&!events.includes('ready');i++)await pause(100);
  assert.ok(events.includes('ready'),id+' page not ready '+events);
  await pause(300);xdo('key','--clearmodifiers','ctrl+'+key);await pause(600);
  console.log(name,id,JSON.stringify(events),events.includes('key:'+key)?'delivered':'not delivered');
  if(ff){await ff.send('browsingContext.close',{context:ctx}).catch(()=>{});}
  else await tab.close().catch(()=>{});
 }
}finally{
 await ff?.stop();
 if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await done;clearTimeout(timer);}
 if(profile)rmSync(profile,{recursive:true,force:true});
 server.closeAllConnections();server.close();
}
