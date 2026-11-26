// Real CDP and WebDriver BiDi pointer events; no DOM-synthesized gestures.
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {chromePath,openPage,pause} from '../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../tooling/xfwm-firefox-bidi.mjs';
const compiled=resolve('.parity/vgtk-browser/compiled');
const reserved=p=>p===4321||p===9357||p>=4642&&p<=4644||p>=9610&&p<=9626;
async function listen(server){
 do {await new Promise(r=>server.listen(0,'127.0.0.1',r));if(!reserved(server.address().port))return server.address().port;await new Promise(r=>server.close(r));}while(true);
}
async function freePort(){const s=createServer();const p=await listen(s);await new Promise(r=>s.close(r));return p;}
const server=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/'){res.setHeader('content-type','text/html');res.end(await readFile(new URL('./scaleGestures.html',import.meta.url)));return}
  if(!path.startsWith('/compiled/')||path.includes('..'))throw Error('invalid module');
  const f=join(compiled,path.slice('/compiled/'.length));let data;
  for(const candidate of [f,f+'.js',join(f,'index.js')]){try{data=await readFile(candidate);break}catch{}}
  if(!data)throw Error('missing module '+path);
  res.setHeader('content-type','text/javascript');res.end(data);
 }catch(e){res.statusCode=404;res.end(String(e))}
});
const url='http://127.0.0.1:'+await listen(server);
const width=800,height=600;
async function chromium(){
 const port=await freePort(),profile=await mkdtemp(join(tmpdir(),'vgtk-scale-'));
 const child=spawn(chromePath,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--no-first-run','--remote-debugging-port='+port,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
 const endpoint='http://127.0.0.1:'+port;
 try{
  let ready=false;for(let i=0;i<100&&!ready;i++){try{ready=(await fetch(endpoint+'/json/version')).ok}catch{}if(!ready)await pause(100)}
  assert(ready,'Chromium CDP not ready');
  const p=await openPage(endpoint,{width,height});
  let x=0,y=0,buttons=0,mods=0;
  const mouse=(type,button='none')=>p.send('Input.dispatchMouseEvent',{type,x,y,button,buttons,modifiers:mods,clickCount:button==='none'?0:1});
  return {eval:p.eval,load:async dpr=>{await p.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});await p.goto(url)},
   move:async(a,b)=>{x=Math.round(a);y=Math.round(b);await mouse('mouseMoved')},
   down:async(b=0)=>{buttons=b===2?2:1;await mouse('mousePressed',b===2?'right':'left')},
   up:async(b=0)=>{buttons=0;await mouse('mouseReleased',b===2?'right':'left')},
   shift:async on=>{mods=on?8:0;await p.send('Input.dispatchKeyEvent',{type:on?'keyDown':'keyUp',key:'Shift',code:'ShiftLeft',windowsVirtualKeyCode:16,modifiers:mods})},
   close:async()=>{await p.close();child.kill();await pause(300);await rm(profile,{recursive:true,force:true,maxRetries:5})}};
 }catch(e){child.kill();await pause(300);await rm(profile,{recursive:true,force:true});throw e}
}
async function firefox(){
 process.env.VIBEOS_FIREFOX_HEADED='1';
 const f=await startFirefox({port:await freePort(),width,height});
 return {eval:f.evaluate,load:async dpr=>{await f.send('browsingContext.setViewport',{context:f.context,viewport:{width,height},devicePixelRatio:dpr});await f.send('browsingContext.navigate',{context:f.context,url,wait:'complete'})},
 move:async(x,y)=>f.pointer([{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0}]),down:(button=0)=>f.pointer([{type:'pointerDown',button}]),up:(button=0)=>f.pointer([{type:'pointerUp',button}]),
 shift:on=>f.keys([{type:on?'keyDown':'keyUp',value:'\uE008'}]),close:f.stop};
}
const center=r=>[r.x+r.width/2,r.y+r.height/2];
async function secondary(p){
 const read=()=>p.eval('probe.read()'),reset=v=>p.eval('probe.reset('+v+')');
 await reset(25);let s=await read();const x=s.trough.x+s.trough.width*.8,y=s.trough.y+s.trough.height/2;
 await p.move(x,y);await p.down(2);await pause(220);const slow=await read();
 assert(slow.value>25&&slow.value<29,JSON.stringify(slow));
 await p.move(x,y+120);await pause(220);const fast=await read();
 assert(fast.value>slow.value+2,JSON.stringify(fast));
 await p.up(2);const end=await read();await pause(180);assert.equal((await read()).value,end.value);
 assert(!end.classes.includes('dragging'));assert.equal(end.popups,0);assert(end.events.some(e=>e.type==='pointerdown'&&e.button===2&&e.trusted));assert(end.events.every(e=>e.trusted));
 await reset(75);s=await read();await p.move(s.trough.x+s.trough.width*.2,y);await p.down(2);await pause(220);await p.up(2);const back=await read();assert(back.value<75&&back.value>71,JSON.stringify(back));
 await reset(50);s=await read();await p.move(...center(s.thumb));await p.down(2);await pause(120);await p.up(2);const menu=await read();assert.equal(menu.value,50);assert.equal(menu.popups,1);
 return {slow:slow.value,fast:fast.value,stopped:end.value,backward:back.value,popups:menu.popups,trusted:true};
}
async function fineTune(p){
 const read=()=>p.eval('probe.read()'),reset=v=>p.eval('probe.reset('+v+')');
 const fine=s=>s.classes.split(' ').includes('fine-tune');
 await reset(25);let s=await read(),[x,y]=center(s.thumb);
 await p.move(x,y);await p.down();await pause(1100);
 const held=await read();assert(fine(held),JSON.stringify(held));assert.equal(held.value,25);
 await p.move(x+40,y);const moved=await read();
 assert(moved.value>26&&moved.value<31,JSON.stringify(moved));
 await p.up();const released=await read();assert(!fine(released)&&!released.classes.includes('dragging'));assert(released.events.every(e=>e.trusted));
 await reset(25);s=await read();[x,y]=center(s.thumb);
 await p.move(x,y);await p.down();await p.move(x+20,y);await pause(1100);
 const cancelled=await read();assert(!fine(cancelled)&&cancelled.value>29,JSON.stringify(cancelled));await p.up();
 await reset(50);s=await read();[x,y]=center(s.thumb);
 await p.move(x,y);await p.down();await p.move(x+10,y);await p.shift(true);await p.shift(false);
 const shifted=await read();assert(fine(shifted),JSON.stringify(shifted));
 await p.move(shifted.root.x+5,y);await pause(240);const left=await read();
 assert(left.value<shifted.value&&left.value>shifted.value-4,JSON.stringify(left));
 await p.move(x,y);const centerValue=await read();await pause(160);assert.equal((await read()).value,centerValue.value);
 await p.move(shifted.root.right-5,y);await pause(240);const right=await read();
 assert(right.value>centerValue.value&&right.value<centerValue.value+4,JSON.stringify(right));
 await p.up();const stopped=await read();await pause(180);assert.equal((await read()).value,stopped.value);
 assert(!fine(stopped)&&!stopped.classes.includes('dragging'));assert(stopped.events.every(e=>e.trusted));assert(stopped.events.some(e=>e.type==='keydown'&&e.key==='Shift'));
 await reset(50);s=await read();[x,y]=center(s.thumb);await p.move(x,y);await p.shift(true);await p.down();await p.shift(false);
 const shiftClick=await read();assert(fine(shiftClick),JSON.stringify(shiftClick));await p.move(x+20,y);await p.shift(true);await p.shift(false);const toggled=await read();assert(!fine(toggled),JSON.stringify(toggled));await p.up();
 return {held:held.value,moved:moved.value,cancelled:cancelled.value,shifted:shifted.value,left:left.value,center:centerValue.value,right:right.value,stopped:stopped.value,shiftClick:true,toggled:true,trusted:true};
}
try{
 for(const [engine,launch] of [['Chromium',chromium],['Firefox',firefox]]){
  const p=await launch();try{
   for(const dpr of [1,2]){
    await p.load(dpr);for(let i=0;i<100;i++){if(await p.eval('!!window.probe'))break;await pause(100)}
    assert.equal(await p.eval('devicePixelRatio'),dpr);
    console.log(JSON.stringify({engine,dpr,secondary:await secondary(p),fineTune:await fineTune(p)}));
   }
  }finally{await p.close()}
 }
}finally{server.close()}
