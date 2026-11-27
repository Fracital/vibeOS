import {launchBrowser,openPage,pause} from '../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../tooling/xfwm-firefox-bidi.mjs';
import {createServer} from 'node:http';
import {readFileSync,writeFileSync,existsSync,statSync} from 'node:fs';
import {join,resolve,extname} from 'node:path';
// Usage: BTOP_TEST_SESSION=/absolute/private/session-overlay \
// BTOP_TEST_OUTPUT=/absolute/private/scratch node smoke-btop-pty.mjs
// ENGINE=firefox VIBEOS_FIREFOX_HEADED=1 DPR=2 under isolated xvfb-run.
// The caller must acquire the coordinator browser slot.
if (!process.env.BTOP_TEST_SESSION || !process.env.BTOP_TEST_OUTPUT)
 throw Error('BTOP_TEST_SESSION and BTOP_TEST_OUTPUT are required');
const here=resolve(process.env.BTOP_TEST_OUTPUT),root=resolve(process.env.BTOP_TEST_SESSION);
const dpr=Number(process.env.DPR||1),ff=process.env.ENGINE==='firefox',port=Number(process.env.BTOP_TEST_PORT||9478);
if(ff && (process.env.VIBEOS_FIREFOX_HEADED!=='1' || !process.env.DISPLAY || /^:10(?:\.|$)/.test(process.env.DISPLAY))) throw Error('isolated headed Firefox required');
if (port === 9357 || port === 4321) throw Error('reserved port');
const server=createServer((req,res)=>{
 const f=join(root,decodeURIComponent(new URL(req.url,'http://x').pathname).replace(/^\/$/,'/index.html'));
 if(!f.startsWith(root+'/')||!existsSync(f)||!statSync(f).isFile())return res.writeHead(404).end();
 res.writeHead(200,{'Content-Type':{'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm'}[extname(f)]||'application/octet-stream','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'credentialless','Cache-Control':'no-store'});
 res.end(readFileSync(f));
});
await new Promise(r=>server.listen(Number(process.env.BTOP_HTTP_PORT||0),'127.0.0.1',r));
let browser,page;const errors=[];
const prefix=join(here,(ff?'firefox':'chromium')+'-'+dpr+'-states');
async function poll(fn,accept,ms=12000){
 const end=Date.now()+ms;let r;
 do{r=await fn();if(accept(r))return r;await pause(100);}while(Date.now()<end);
 throw Error('timeout: '+JSON.stringify(r)?.slice(-500));
}
try{
 if(ff){
   browser=await startFirefox({port,width:1400,height:900,onError:e=>errors.push(e)});
   page={eval:browser.evaluate,send:(method,params)=>browser.send(method,params),shot:async p=>writeFileSync(p,Buffer.from((await browser.send('browsingContext.captureScreenshot',{context:browser.context})).data,'base64'))};
   await browser.send('browsingContext.setViewport',{context:browser.context,viewport:{width:1400,height:900},devicePixelRatio:dpr});
   await browser.send('browsingContext.navigate',{context:browser.context,url:'http://127.0.0.1:'+server.address().port+'/?fresh=1',wait:'complete'});
 }else{
   browser=await launchBrowser(port,'btop-held');
   page=await openPage(browser.endpoint,{width:1400,height:900});
   await page.send('Emulation.setDeviceMetricsOverride',{width:1400,height:900,deviceScaleFactor:dpr,mobile:false});
   await page.goto('http://127.0.0.1:'+server.address().port+'/?fresh=1');
   page.shot=page.screenshot;
 }
 await poll(()=>page.eval('window.vibeosSession ? Promise.race([window.vibeosSession.ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),250))]) : false'),Boolean,30000);
 console.log('DPR',await page.eval('devicePixelRatio'));
 const version=await page.eval('window.vibeosSession.run(["btop","--version"])');
 console.log('VERSION',version);
 if(version.code!==0 || !version.stdout.includes('1.4.5'))throw Error('unexpected btop version');
 const r=await page.eval(`(async()=>{
 const S=window.vibeosSession, dec=new TextDecoder();window.btopProbe={text:'',exit:null,ended:false};
 const P=window.btopProbe;
 const job=await S.pty.spawn(['btop'],{rows:24,columns:80,pixelWidth:800,pixelHeight:480,env:{TERM:'xterm-256color',COLORTERM:'truecolor'}},{onData:b=>{P.text+=dec.decode(b,{stream:true})},onExit:s=>P.exit=s,onEnd:()=>P.ended=true});
 P.job=job;return {pid:job.pid,size:await job.getWinsize(),available:{cpu:await S.procAvailable('/proc/stat','user'),rss:await S.procAvailable('/proc/'+job.pid+'/stat','physical_rss',job.pid),memory:await S.procAvailable('/proc/meminfo','MemTotal'),uptime:await S.procAvailable('/proc/uptime','uptime')}};
 })()`);
 console.log('PTY',JSON.stringify(r));
 const text=()=>page.eval('window.btopProbe.text');
 const menu='\u2554\u2550\u2557\u2554\u2550\u2557\u2554\u2566\u2557';
 const input=async s=>page.eval(`window.btopProbe.job.write(new Uint8Array(${JSON.stringify(Array.from(Buffer.from(s)))}))`);
 const step=async (name,key,marker)=>{
   const pos=(await text()).length;
   const n=await input(key);
   const delta=await poll(async()=> (await text()).slice(pos),v=>v.includes(marker),6500);
   console.log('PASS',name,'accepted',n,'bytes',delta.length);
 };
 await poll(text,v=>v.includes('btop')&&v.includes('Pid:'),15000);
 // Inspect the terminal stream, not compatibility records. Unknown data
 // must not be rendered as a measured zero or as WASM heap/host RAM.
 const strip=v=>v.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
 const initial=strip(await text());
 if(!r.available.cpu&&!initial.includes('CPU N/A'))throw Error('aggregate CPU is not marked unavailable');
 if(!r.available.memory&&!/Total:\s*N\/A/.test(initial))throw Error('physical memory is not marked unavailable');
 if(!r.available.rss&&!r.available.cpu&&!new RegExp(String(r.pid)+'\\s+btop\\s+[^ ]+\\s+N/A\\s+N/A').test(initial))throw Error('process RSS/CPU are not marked unavailable');
 if(r.available.uptime&&!/up \d{2}:\d{2}:\d{2}/.test(initial))throw Error('measured uptime is missing');
 console.log('PASS availability markers',JSON.stringify(r.available));

 console.log('termios',await page.eval('window.btopProbe.job.tcgetattr().then(t=>({iflag:t.iflag,oflag:t.oflag,lflag:t.lflag}))'));
 await step('m opens main menu','m',menu);
 await step('Escape closes menu','\x1b','Pid:');
 await step('SGR mouse click opens menu','\x1b[<0;13;1M',menu);
 await step('Escape closes mouse-opened menu','\x1b','Pid:');
 const pos=(await text()).length;
 await page.eval('window.btopProbe.job.resize(30,100,1000,600)');
 await poll(async()=> (await text()).slice(pos),v=>/\x1b\[\d+;100f/.test(v),6500);
 console.log('PASS resize',await page.eval('window.btopProbe.job.getWinsize()'));
 const before=Date.now();console.log('write q',await input('q'));
 const end=await page.eval('Promise.race([window.btopProbe.job.wait(),new Promise(r=>setTimeout(()=>r("TIMEOUT"),3500))])');
 await pause(100);
 const state=await page.eval('({exit:window.btopProbe.exit,ended:window.btopProbe.ended,text:window.btopProbe.text,processes:window.vibeosSession.processes()})');
 writeFileSync(prefix+'-pty.ansi',state.text);
 console.log('PTY_WAIT',end,'elapsed_ms',Date.now()-before,'end',state.ended,'event',state.exit,'restored',state.text.includes('\x1b[?1049l'),'active',state.processes.some(p=>p.pid===r.pid));
 if(end!==0||state.exit!==0||!state.ended||!state.text.includes('\x1b[?1049l')||state.processes.some(p=>p.pid===r.pid))throw Error('single q / wait / EOF / restore failed');
 console.log('PASS q, wait, EOF, restore, PID removal');
 // A small viewport must not strand the foreground. Test the same
 // upstream warning state as the dock gate, independent of Dusk routing.
 for(const action of ['q','SIGINT','resize','undersize-resize-SIGINT']){
   const small=await page.eval(`(async()=>{
    const S=window.vibeosSession,dec=new TextDecoder();
    const P=window.btopProbe={text:'',exit:null,ended:false};
    P.job=await S.pty.spawn(['btop'],{rows:24,columns:77,pixelWidth:770,pixelHeight:480,env:{TERM:'xterm-256color',COLORTERM:'truecolor'}},{onData:b=>{P.text+=dec.decode(b,{stream:true})},onExit:s=>P.exit=s,onEnd:()=>P.ended=true});
    return {pid:P.job.pid,size:await P.job.getWinsize()};
   })()`);
   await poll(text,v=>v.includes('Terminal size too small:')&&v.includes('Width = 80 Height = 24'),15000);
   const flags=await page.eval('window.btopProbe.job.tcgetattr()');
   if((flags.lflag&0o12)!==0||!(flags.lflag&1))throw Error('undersize requires noncanonical/noecho with ISIG');
   if(action==='resize'){
     const offset=(await text()).length;
     await page.eval('window.btopProbe.job.resize(30,100,1000,600)');
     await poll(async()=> (await text()).slice(offset),v=>v.includes('Pid:')&&/\x1b\[\d+;100f/.test(v),10000);
     console.log('PASS undersize resize into real UI',await page.eval('window.btopProbe.job.getWinsize()'));
     await input('q');
   }else if(action==='undersize-resize-SIGINT'){
     const offset=(await text()).length;
     // Real VTE maximize can briefly report intermediate widths while it
     // settles. Never let an undersize SIGWINCH handler starve SIGINT.
     await page.eval('(async()=>{const j=window.btopProbe.job;for(const cols of [78,77,78])await j.resize(27,cols,cols*10,540);})()');
     await poll(async()=>strip((await text()).slice(offset)),v=>v.includes('Width = 78 Height = 27'),10000);
     await input('\x03');
   }else await input(action==='q'?'q':'\x03');
   const status=await page.eval('Promise.race([window.btopProbe.job.wait(),new Promise(r=>setTimeout(()=>r("TIMEOUT"),6000))])');
   await pause(100);
   const final=await page.eval('({exit:window.btopProbe.exit,ended:window.btopProbe.ended,text:window.btopProbe.text,processes:window.vibeosSession.processes()})');
   writeFileSync(prefix+'-undersize-'+action+'.ansi',final.text);
   if(status!==0||final.exit!==0||!final.ended||!final.text.includes('\x1b[?1049l')||final.processes.some(p=>p.pid===small.pid))throw Error('undersize '+action+' failed: '+JSON.stringify({status,exit:final.exit,ended:final.ended,restored:final.text.includes('\x1b[?1049l')}));
   console.log('PASS undersize '+action+' exit/EOF/alternate screen restore/PID removal');
 }

 console.log('errors',errors,page.errors||[]);
 if(errors.length || page.errors?.length)throw Error('browser errors');

}catch(e){console.error('FAIL',e.stack);try{writeFileSync(prefix+'-pty.ansi',await page.eval('window.btopProbe?.text||""'));console.log('LOG',await page.eval('window.vibeosSession?.lines.slice(-30)'));await page.shot(prefix+'-failure.png');}catch{}process.exitCode=1;}
finally{if(ff)await browser?.stop();else{await page?.close();await browser?.close();}server.close();}
