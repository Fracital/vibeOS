// Compare recorded GNU Bash and patched-Dusk PTY output in the same xterm
// renderer. This isolates terminal cells from desktop/window chrome.
// The full terminal is 80x24; the captured region is its first two rows.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const cases=JSON.parse(readFileSync(process.argv[2],'utf8'));
const browserName=process.argv[3]||'chrome';
const scale=Number(process.env.SCALE||1),port=Number(process.env.DEBUG_PORT||9834);
assert.ok(port!==9357&&port!==4321);
const root=new URL('../node_modules/@xterm/xterm/',import.meta.url);
const html=`<!doctype html><meta charset=utf-8><link rel=stylesheet href=/xterm.css>
<style>body{margin:0;background:#101010}.pair{height:48px;display:grid;grid-template-columns:640px 640px;overflow:hidden}.pane{height:48px;overflow:hidden;position:relative}</style>
<script src=/xterm.js></script><main></main><script>
window.render=async cases=>{
  for(const t of window.terms||[])t.dispose();window.terms=[];
  const main=document.querySelector('main');main.replaceChildren();
  for(const entry of cases){
    const pair=document.createElement('div');pair.className='pair';main.append(pair);
    for(const data of [entry.reference,entry.actual]){
      const pane=document.createElement('div');pane.className='pane';pair.append(pane);
      const term=new Terminal({cols:80,rows:24,fontFamily:'monospace',fontSize:12,lineHeight:1,cursorBlink:false,cursorInactiveStyle:'outline',theme:{background:'#101010',foreground:'#e0e0e0'}});window.terms.push(term);term.open(pane);
      await new Promise(r=>term.write('P> '+data.join(''),r));
      if(term.buffer.active.cursorY>=2)throw Error('cursor outside captured region '+entry.name);
      for(let y=2;y<24;y++)if(term.buffer.active.getLine(y)?.translateToString(true))throw Error('nonblank row outside captured region '+entry.name);
    }
  }
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  return true;
};</script>`;
const server=createServer((req,res)=>{
 if(req.url==='/xterm.js'){res.setHeader('Content-Type','text/javascript');res.end(readFileSync(new URL('lib/xterm.js',root)));}
 else if(req.url==='/xterm.css'){res.setHeader('Content-Type','text/css');res.end(readFileSync(new URL('css/xterm.css',root)));}
 else{res.setHeader('Content-Type','text/html');res.end(html);}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
let browser,tab,ff;
try{
 const url='http://127.0.0.1:'+server.address().port;
 if(browserName==='firefox'){
  assert.equal(process.env.VIBEOS_FIREFOX_HEADED,'1');
  ff=await startFirefox({port,width:1280,height:800});
  await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:800},devicePixelRatio:scale});
  await ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'});
  tab={eval:ff.evaluate,screenshot:async()=>Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64')};
 }else{
  browser=await launchBrowser(port,'readline-rgba');tab=await openPage(browser.endpoint);
  await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:scale,mobile:false});await tab.goto(url);
 }
 for(let i=0;i<100;i++){if(await tab.eval('typeof window.render === "function"'))break;await pause(100);}
 assert.ok(await tab.eval('typeof window.render === "function"'),'renderer page did not initialize');
 let pass=0,totalDiff=0;
 for(let start=0;start<cases.length;start+=12){
  const batch=cases.slice(start,start+12);
  await tab.eval('window.render('+JSON.stringify(batch)+')');await pause(200);
  const image=decodePng(await tab.screenshot());
  assert.equal(image.width,1280*scale);
  for(let i=0;i<batch.length;i++){
   let diff=0;
   for(let y=i*48*scale;y<(i+1)*48*scale;y++)for(let x=0;x<640*scale;x++){
    const a=(y*image.width+x)*4,b=a+640*scale*4;
    if(image.data.readUInt32LE(a)!==image.data.readUInt32LE(b))diff++;
   }
   pass+=Number(diff===0);totalDiff+=diff;
   if(diff)console.log('DIFF',batch[i].name,diff);
  }
 }
 console.log('RGBA same-renderer',browserName,scale+'x',pass+'/'+cases.length,'exact;',totalDiff,'different pixels');
 if(pass!==cases.length)process.exitCode=1;
}finally{await tab?.close?.();await browser?.close();await ff?.stop();server.closeAllConnections();server.close();}
