// Real native Thunar history-menu behavior gate; run on private stage under Xvfb.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile,stat} from 'node:fs/promises';
import {resolve,join,extname,sep} from 'node:path';
import {launchBrowser,openPage,pause} from '../../../../tooling/cdp-browser.mjs';
import {focusFirefoxWindow,focusFirefoxContent} from '../../../../tooling/firefox-x11-focus.mjs';
const out=resolve(process.env.THUNAR_RESULT_DIR??'.parity/thunar-history'),results=join(out,'results');
const reference=resolve('dist');
await mkdir(results,{recursive:true});
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.data':'application/octet-stream','.ico':'image/x-icon'};
const server=createServer(async(req,res)=>{
 for(const [key,value] of Object.entries({'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'}))res.setHeader(key,value);
 try {
  const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  const base=path.startsWith('/compiled/')?out:reference;
  const file=path==='/details-fixture.html'?resolve('src/xfce/thunar/tests/details-fixture.html'):resolve(base,'.'+path);
  if(path!=='/details-fixture.html'&&file!==base&&!file.startsWith(base+sep))throw Error('invalid path');
  let found;
  for(const candidate of [file,file+'.js',join(file,'index.html'),join(file,'index.js')]){
   try{if((await stat(candidate)).isFile()){found=candidate;break}}catch{}
  }
  if(!found)throw Error('not found '+path);
  res.setHeader('Content-Type',mime[extname(found)]??'application/octet-stream');
  res.end(await readFile(found));
 }catch(error){res.statusCode=404;res.end(String(error))}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
assert.ok(![4321,4642,4643,4644,9357,9631].includes(server.address().port) && !(server.address().port>=9610&&server.address().port<=9626));
const origin='http://127.0.0.1:'+server.address().port+'/';
async function port() { return 9631; }
async function firefox(debugPort) {
	const profile=await mkdtemp(join(out,'firefox-'));
	const child=spawn(process.env.VIBEOS_FIREFOX??'firefox',['--kiosk','--no-remote','--profile',profile,'--remote-debugging-port',String(debugPort),'about:blank'],{stdio:'ignore'});
	let socket;
	const cleanup=async()=>{
		socket?.close();
		if(child.exitCode===null&&child.signalCode===null){const done=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await Promise.race([done,pause(2000)]);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}}
		await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
	};
	try {
		for(let i=0;i<150;i++){
			try{
				const ws=new WebSocket('ws://127.0.0.1:'+debugPort+'/session');
				await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
				socket=ws;break;
			}catch{await pause(150);}
		}
		assert.ok(socket,'Firefox BiDi connection');
		let id=0;const pending=new Map();
		socket.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);});
		const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});socket.send(JSON.stringify({id:n,method,params}));});
		const session=await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');const context=contexts[0].context;
		return {version:session.capabilities?.browserVersion??'unknown',page:{
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y)},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
			async right(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y)},{type:'pointerDown',button:2},{type:'pointerUp',button:2}]}]});},
			async menuKey(){await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value:'\uE008'},{type:'keyDown',value:'\uE03A'},{type:'keyUp',value:'\uE03A'},{type:'keyUp',value:'\uE008'}]}]});},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async key(key){const values={Tab:'\uE004',Enter:'\uE007',Escape:'\uE00C',ArrowUp:'\uE013',ArrowDown:'\uE015',Control:'\uE009'};const value=values[key]??key;await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value},{type:'keyUp',value}]}]});},
			async replace(text){const actions=[{type:'keyDown',value:'\uE009'},{type:'keyDown',value:'a'},{type:'keyUp',value:'a'},{type:'keyUp',value:'\uE009'},...[...text].flatMap(value=>[{type:'keyDown',value},{type:'keyUp',value}])];await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions}]});},
			async focus(){await focusFirefoxWindow(child.pid);await focusFirefoxContent(expression=>this.eval(expression));await pause(500);},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1024,height:768},devicePixelRatio:dpr});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const browser=await launchBrowser(debugPort,'vgtk-pixel');
	const page=await openPage(browser.endpoint,{width:1024,height:768});
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1024,height:768,deviceScaleFactor:dpr,mobile:false});
	page.right=async(x,y)=>{await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'right',buttons:2,clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'right',buttons:0,clickCount:1})};
	page.menuKey=async()=>{const p={key:'F10',code:'F10',windowsVirtualKeyCode:121,modifiers:8};await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',...p});await page.send('Input.dispatchKeyEvent',{type:'keyUp',...p})};
	page.key=async key=>{const codes={Tab:9,Enter:13,Escape:27,ArrowUp:38,ArrowDown:40,Control:17};const p={key,code:key,windowsVirtualKeyCode:codes[key]??0};await page.send('Input.dispatchKeyEvent',{type:'keyDown',...p});await page.send('Input.dispatchKeyEvent',{type:'keyUp',...p})};
	page.replace=async text=>{await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});await page.send('Input.insertText',{text});};
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
const outcomes=[];
try{
 for(const engine of ['chromium','firefox']){
  if(process.env.THUNAR_BROWSER&&process.env.THUNAR_BROWSER!==engine)continue;
  const browser=await (engine==='chromium'?chromium:firefox)(await port());
  try{
   for(const dpr of [1,2]){
    if(process.env.THUNAR_DPR&&Number(process.env.THUNAR_DPR)!==dpr)continue;
    const result={engine,dpr,version:browser.version};outcomes.push(result);
    try{
     const page=browser.page;
     if(engine==='chromium')await page.scale(dpr);
     await page.goto(origin+'?native-thunar=1&kernel=c');
     const viewport=()=>page.eval('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
     const expectedViewport={width:1024,height:768,dpr};
     const assertViewport=async()=>assert.deepEqual(await viewport(),expectedViewport,'viewport at capture');
     if(engine==='firefox')await pause(750);
     result.beforeResize=await viewport();
     if(engine==='firefox'&&JSON.stringify(result.beforeResize)!==JSON.stringify(expectedViewport)){console.log('conditional pre-focus resize',JSON.stringify(result.beforeResize),JSON.stringify(expectedViewport));await page.scale(dpr);}
     result.afterResize=await viewport();
     await assertViewport();
     if(engine==='firefox')await page.focus();
     result.afterFocus=await viewport();
     await assertViewport();
     await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true',60000);
     await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
     await poll('native session',()=>page.eval('(async()=>{const s='+session+';if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()'),Boolean,60000);
     await assertViewport();
     result.backend=await page.eval('('+session+'.lines??[]).filter(l=>l.includes("served by the C kernel"))');
     assert.ok(result.backend.length,'actual C filesystem backend');
     result.config=await page.eval('(async()=>{const s='+session+';const results=[];for(const [c,p,t,v] of [["xsettings",["","Vibeos","RenderAtScreenResolution"].join("/"),"bool","true"],["thunar","/"+"default-view","string","ThunarDetailsView"],["thunar","/"+"last-view","string","ThunarDetailsView"]]){const r=await s.xfconfQuery(["-c",c,"-p",p]);results.push(await s.xfconfQuery(["-c",c,"-p",p,...(r.code===0?[]:["-n","-t",t]),"-s",v]));}return results;})()');
     assert.ok(result.config.every(r=>r.code===0),'xfconf settings');
     await pause(800);
     result.launch=await page.eval('(async()=>{const s='+session+';return await s.launchNative(["thunar"])})()');
     assert.equal(result.launch,true);
     const probe=()=>{const root=document.querySelector('.vo-window .thunar');if(!root)return null;const r=root.getBoundingClientRect();const rows=[...root.querySelectorAll('tr')].map(x=>x.textContent);return {x:r.x,y:r.y,width:r.width,height:r.height,rows,text:root.textContent,location:root.querySelector('input')?.value,dpr:devicePixelRatio,images:[...root.querySelectorAll('img')].map(e=>({complete:e.complete,loaded:e.naturalWidth>0,src:!!e.getAttribute('src')}))}};
     await poll('Thunar detail rows',()=>page.eval('('+probe.toString()+')()'),v=>v?.location?.includes('/home/')&&v.rows.some(row=>row.includes('Documents')),45000);
     await poll('startup loader removed',()=>page.eval('!document.getElementById("vo-loader")'),Boolean,50000);
     await poll('unoccluded Thunar window',()=>page.eval('(()=>{const r=document.querySelector(".vo-window .thunar");if(!r)return false;const b=r.getBoundingClientRect();return r.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})()'),Boolean,5000);
     const point=await page.eval('(()=>{const w=document.querySelector(".vo-window .thunar").closest(".vo-window"),t=w.querySelector(".vo-window-title")??w.querySelector(".vo-titlebar"),r=t.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
     await page.click(point.x,point.y);
     await assertViewport();
     result.viewport=await viewport();
     result.steps=[];
     const state=()=>page.eval(`(()=>{const root=document.querySelector('.thunar'),input=root.querySelector('.g-toolbar input'),menu=document.querySelector('.thunar-history-menu:not([hidden])');const items=menu?[...menu.querySelectorAll('.g-menuitem')].filter(r=>r.getClientRects().length):[];return {text:input.value,inputFocus:document.activeElement===input,items:items.map(r=>({text:r.textContent,parse:r.title,icon:!!r.querySelector('img')?.getAttribute('src'),loaded:!!r.querySelector('img')?.naturalWidth})),details:[...root.querySelectorAll('.standard-view tbody tr')].map(r=>r.textContent),back:!root.querySelector('.g-toolbutton[title="Back"]').inert,forward:!root.querySelector('.g-toolbutton[title="Forward"]').inert,menu:menu?{x:menu.getBoundingClientRect().x,y:menu.getBoundingClientRect().y,w:menu.getBoundingClientRect().width,h:menu.getBoundingClientRect().height}:null,focused:document.activeElement?.textContent?.slice(0,100)}})()`);
     const check=async(label,accept)=>{const v=await poll(label,state,accept,18000);result.steps.push({label,state:v});console.log('PASS',label,JSON.stringify(v));return v};
     const widgetPoint=async selector=>page.eval(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
     const tool=label=>'.thunar .g-toolbutton[title="'+label+'"] .g-button';
     const click=async selector=>{const p=await widgetPoint(selector);await page.click(p.x,p.y)};
     const right=async label=>{const p=await widgetPoint(tool(label));await page.right(p.x,p.y)};
     const navigate=async name=>{await click('.thunar .g-toolbar input');await page.replace('/home/user/'+name+'/');await page.key('Enter');await check('navigate '+name,v=>v.text==='/home/user/'+name+'/'&&!v.inputFocus&&v.menu===null);};
     const menuPaths=v=>v.items.map(x=>x.parse).join('|');
     const loaded=v=>v.items.every(x=>x.icon&&x.loaded);
     await check('initial history buttons disabled',v=>!v.back&&!v.forward&&v.text==='/home/user/');
     await navigate('Documents');await navigate('Downloads');await navigate('Pictures');
     await right('Back');await check('back menu newest first with real icons and parse-name tooltips',v=>v.text==='/home/user/Pictures/'&&menuPaths(v)==='/home/user/Downloads|/home/user/Documents|/home/user'&&loaded(v));
     await assertViewport();await pause(250);await writeFile(join(results,engine+'-'+dpr+'x-back-menu.png'),await page.screenshot());
     await page.key('Escape');await check('Escape dismisses history without navigation',v=>!v.menu&&v.text==='/home/user/Pictures/');
     await right('Back');await check('back popup reopened',v=>v.items.length===3);
     await click('.thunar-history-menu .g-menuitem[title="/home/user/Documents"]');await check('back nth item jumps to Documents',v=>v.text==='/home/user/Documents/'&&v.details.some(r=>r.includes('AUTHORS'))&&v.forward&&!v.menu);
     await right('Forward');await check('forward menu retains skipped entries in order',v=>menuPaths(v)==='/home/user/Downloads|/home/user/Pictures'&&loaded(v));
     await assertViewport();await pause(250);await writeFile(join(results,engine+'-'+dpr+'x-forward-menu.png'),await page.screenshot());
     await click('.thunar-history-menu .g-menuitem[title="/home/user/Pictures"]');await check('forward nth item jumps to Pictures',v=>v.text==='/home/user/Pictures/'&&!v.forward&&v.back&&!v.menu);
     await page.eval(`document.querySelector(${JSON.stringify(tool('Back'))}).focus()`);await page.menuKey();await check('keyboard popup opens back history',v=>menuPaths(v)==='/home/user/Downloads|/home/user/Documents|/home/user');
     await page.key('ArrowDown');await page.key('Enter');await check('keyboard menu activation jumps to Documents',v=>v.text==='/home/user/Documents/'&&!v.menu&&v.forward);
     await click(tool('Forward'));await check('ordinary left click goes one entry forward',v=>v.text==='/home/user/Downloads/'&&!v.menu);
     result.success=true;
    }catch(error){result.error=String(error.stack??error);console.error(result.error);try{result.diagnostic=await browser.page.eval('({body:document.body.innerText.slice(-4000),frames:[...document.querySelectorAll("iframe")].map(f=>({src:f.src,body:f.contentDocument?.body?.innerText.slice(-2000)}))})');await writeFile(join(results,engine+'-'+dpr+'x-error.png'),await browser.page.screenshot())}catch{}}
    if(browser.page.console)result.console=browser.page.console;if(browser.page.errors)result.jsErrors=browser.page.errors;
    await writeFile(join(results,'summary.json'),JSON.stringify(outcomes,null,2));
   }
  }finally{await browser.close()}
 }
}finally{server.close();await writeFile(join(results,'summary.json'),JSON.stringify(outcomes,null,2))}
assert.ok(outcomes.length&&outcomes.every(r=>r.success&&!r.error),'history gate incomplete');
