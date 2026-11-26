import {startFirefox} from './xfwm-firefox-bidi.mjs';
import {writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const keys={Enter:'\uE007',Escape:'\uE00C',Tab:'\uE004',Backspace:'\uE003',Delete:'\uE017',Meta:'\uE03D',Alt:'\uE00A',Control:'\uE009',Shift:'\uE008',F2:'\uE032',F10:'\uE03A',Home:'\uE011',End:'\uE010',ArrowDown:'\uE015',ArrowRight:'\uE014',ArrowLeft:'\uE012',ArrowUp:'\uE013'};
export async function bidiTab({port,width,height,errors,shots,workers}){
 const f=await startFirefox({port,width,height,onError:e=>errors.push(e)});
 const evalJS=f.evaluate;
 // Firefox BiDi does not expose dedicated-worker realms through getRealms.
 // Observe the real Worker constructor in each browsing context, never
 // replace the worker implementation or change guest services.
 if(workers)await f.send('script.addPreloadScript',{functionDeclaration:`() => {
   const records=[]; Object.defineProperty(window,'__parityWorkerRecords',{value:records});
   const Original=window.Worker;
   window.Worker=new Proxy(Original,{construct(target,args,newTarget){
      const worker=Reflect.construct(target,args,newTarget);
      const rec={url:new URL(String(args[0]),location.href).href,alive:true,errors:[]};
      records.push(rec);
      worker.addEventListener('error',event=>rec.errors.push(event.message));
      const terminate=worker.terminate;
      worker.terminate=function(){rec.alive=false;return terminate.call(this)};
      return worker;
   }});
 }`});
 const pointer=async actions=>f.pointer(actions);
 const key=async (name,mods=0)=>{
  const value=keys[name]??name;
  const modifierKeys=[[1,keys.Alt],[2,keys.Control],[4,keys.Meta],[8,keys.Shift]];
  const held=modifierKeys.filter(([bit,k])=>(mods&bit)&&k!==value).map(([,k])=>k);
  await f.keys([...held.map(value=>({type:'keyDown',value})),{type:'keyDown',value},{type:'keyUp',value},...held.reverse().map(value=>({type:'keyUp',value}))]);
  await delay(25);
 };
 async function collectWorkers(){
  if(!workers)return;
  const records=await evalJS(`(()=>{
   const windows=[window];for(const f of document.querySelectorAll('iframe'))try{if(f.contentWindow)windows.push(f.contentWindow)}catch{}
   return windows.flatMap((w,index)=>{try{return (w.__parityWorkerRecords||[]).map((r,n)=>({...r,id:index+':'+n}))}catch{return []}});
 })()`);
 for(const r of records??[]){
   const old=workers.get(r.id);workers.set(r.id,{url:r.url,alive:r.alive,type:'observed-constructor'});
   for(const e of r.errors.slice(old?.errorCount??0))errors.push(r.url+': '+e);
   workers.get(r.id).errorCount=r.errors.length;
 }
 const {realms}=await f.send('script.getRealms');
  for(const realm of realms.filter(r=>r.type.includes('worker'))){
   const response=await f.send('script.evaluate',{expression:'self.location.href',target:{realm:realm.realm},awaitPromise:false,resultOwnership:'none'}).catch(()=>null);
   if(response?.type==='success'&&response.result.type==='string')workers.set(realm.realm,{url:response.result.value,alive:true,type:realm.type});
  }
 }
 let focused=false;
 const tab={
  stop:f.stop,
  on(){},
  eval:async expr=>{const v=await evalJS(expr);return v},
  until:async (expr,label,timeout=30000)=>{const end=Date.now()+timeout;let v;do{v=await evalJS(expr).catch(e=>'error: '+e);if(v&&!String(v).startsWith('error: '))return v;await delay(150)}while(Date.now()<end);throw Error('Timeout waiting for '+label+': '+JSON.stringify(v))},
  send:async (method,p={})=>{
   switch(method){
   case 'Page.navigate':{focused=false;await f.send('browsingContext.navigate',{context:f.context,url:p.url,wait:'complete'});return {}}
   case 'Page.addScriptToEvaluateOnNewDocument':return f.send('script.addPreloadScript',{functionDeclaration:'()=>{'+p.source+'}'});
   case 'Emulation.setDeviceMetricsOverride':return f.send('browsingContext.setViewport',{context:f.context,viewport:{width:p.width,height:p.height},devicePixelRatio:p.deviceScaleFactor});
   case 'Input.dispatchMouseEvent':{
    const button=p.button==='right'?2:p.button==='middle'?1:0;
    if(!focused && p.type==='mouseMoved'){await f.focusContent();focused=await evalJS('document.hasFocus()')}
    if(p.type==='mouseMoved')return pointer([{type:'pointerMove',x:Math.round(p.x),y:Math.round(p.y),origin:'viewport',duration:0}]);
    if(p.type==='mousePressed')return pointer([{type:'pointerDown',button}]);
    if(p.type==='mouseReleased'){
     await pointer([{type:'pointerUp',button}]);
     if(!focused){
      if(!await evalJS('document.hasFocus()')){
       const pos=await evalJS(`({x:Math.round(mozInnerScreenX+${p.x}),y:Math.round(mozInnerScreenY+${p.y})})`);
       if(!process.env.DISPLAY || process.env.DISPLAY===':10')throw Error('isolated Xvfb required');
       execFileSync('xdotool',['mousemove','--sync',String(pos.x),String(pos.y),'click',String(button===0?1:button===2?3:2)]);
       await delay(250);
      }
      if(!await evalJS('document.hasFocus()'))throw Error('Firefox content focus not acquired after trusted click');
      focused=true;
     }
     return {};
    }
    throw Error('Unsupported mouse event '+p.type)
   }
   case 'Page.enable':case 'Runtime.enable':case 'Target.setAutoAttach':return {};
   default:throw Error('Unsupported BiDi adapter method '+method)
   }
  },
  key:async (name,mods)=>{if(!focused || !await evalJS('document.hasFocus()')){await f.focusContent();if(!await evalJS('document.hasFocus()'))throw Error('Firefox content focus not acquired');focused=true}return key(name,mods)},
  click:async (x,y,button='left')=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await delay(70);await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button});await delay(70);await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button})},
  drag:async(from,to,steps=10)=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',...from});await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left'});for(let i=1;i<=steps;i++){await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+(to.x-from.x)*i/steps,y:from.y+(to.y-from.y)*i/steps});await delay(30)}await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left'})},
  type:async text=>{for(const ch of text)await tab.key(ch==='\n'?'Enter':ch)},
  altTabTo:async title=>{await f.keys([{type:'keyDown',value:keys.Alt}]);try{for(let i=0;i<10;i++){await f.keys([{type:'keyDown',value:keys.Tab},{type:'keyUp',value:keys.Tab}]);await delay(100);if(await evalJS('document.querySelector(".vo-xfwm-tabwin-title")?.textContent??null')===title)break}}finally{await f.keys([{type:'keyUp',value:keys.Alt}])}},
  shot:async name=>{await collectWorkers();const path=join(shots,name);await writeFile(path,Buffer.from((await f.send('browsingContext.captureScreenshot',{context:f.context})).data,'base64'));return path},
  collectWorkers
 };
 return tab;
}
