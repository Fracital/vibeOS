// Real-session TASKMANAGER settings pixel capture. Frozen production reference,
// Frozen mode uses real launch paths and live data only; no scaling or tolerance.
// Fixture mode is a separately labelled diagnostic, never a release gate.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join, extname, sep, basename } from 'node:path';
import { launchBrowser, openPage, pause, decodePng } from '../../../tooling/cdp-browser.mjs';
import { cropPng, encodePng, compareExact } from '../../vgtk/tests/pixel/diff.mjs';

const mode=process.env.TASKMANAGER_MODE??'reference';
assert.ok(['reference','candidate','compare'].includes(mode),'TASKMANAGER_MODE');
const reference='/home/dev/src/vibeos/.parity/ref-aefc3ef';
const variant=process.env.TASKMANAGER_VARIANT??'frozen';
assert.ok(['frozen','patched-wasm','labelled','fixture'].includes(variant),'TASKMANAGER_VARIANT');
const labelled=variant==='labelled';
const settledFocus=process.env.TASKMANAGER_SETTLED_FOCUS==='1';
const diagnosticFocus=process.env.TASKMANAGER_FOCUS_DIAGNOSTIC==='1';
assert.ok(!diagnosticFocus||settledFocus,'diagnostic still requires a trusted titlebar click');
const fixtureMode=variant==='fixture';
const pinFirstRefresh=process.env.TASKMANAGER_PIN_FIRST_REFRESH==='1';
const fastSettle=process.env.TASKMANAGER_FAST_SETTLE==='1';
assert.ok(!fastSettle||settledFocus&&!diagnosticFocus,'fast settle requires the original strict 15s gate');
assert.ok(!pinFirstRefresh||fixtureMode,'first-refresh pin is fixture-only');
assert.ok(!pinFirstRefresh||settledFocus&&!diagnosticFocus,'first-refresh pin requires the original strict settle gate');
// Both apps collect immediately at startup. Use a test-only xfconf interval
// outside the capture window. Graph step size follows this setting too;
// this is a separate same-settings diagnostic, not default-rate pixel parity.
const pinnedRefreshRate=60000;
const frameFocus=mode==='candidate'&&process.env.TASKMANAGER_FRAME_FOCUS==='1';
const identifyOptIn=mode==='candidate'&&(process.env.TASKMANAGER_IDENTIFY_LIVE==='1'||process.env.TASKMANAGER_IDENTIFY_ENOSYS==='1');
const hash=b=>createHash('sha256').update(b).digest('hex');
const fixtureBytes=fixtureMode?await readFile(resolve(process.env.TASKMANAGER_PROC_FIXTURE??'missing-fixture')):null;
const fixture=fixtureBytes?JSON.parse(fixtureBytes.toString('utf8')):null;
const shipping=fixtureMode?resolve(process.env.TASKMANAGER_SHIPPING_WASM??'missing-shipping-wasm'):null;
const shippingManifest=shipping?await readFile(join(shipping,'manifest.json')):null;
if(shippingManifest)assert.equal(hash(shippingManifest),'7e62923dd9ba195cabc0fdbe1ae7b4e1b585a774246ad8f122eaef036aa57d56');
const shippingFiles=new Map();
if(shippingManifest)for(const name of ['xfce4-taskmanager.js','xfce4-taskmanager.wasm']){
 const b=await readFile(join(shipping,name)),entry=JSON.parse(shippingManifest).files.find(f=>f.path===name);
 assert.equal(hash(b),entry.sha256);assert.equal(b.length,entry.bytes);shippingFiles.set(name,b);
}
const fixtureSource=fixtureMode?(await import('./taskmanager-proc-fixture.mjs')).fixtureKernelSource:null;
// The labelled WASM app is an additional reference variant, NOT the frozen
// aefc3ef baseline. Both modes use the same real session site in this variant.
const site=resolve(mode==='candidate'||variant!=='frozen'?(process.env.TASKMANAGER_CANDIDATE_DIR??'missing-candidate'):reference);
const out=resolve(process.env.TASKMANAGER_PIXELS_DIR??(variant==='frozen'?'.parity/taskmanager-pixels':'.parity/taskmanager-pixels-'+variant));
const secondary=process.env.TASKMANAGER_SECONDARY==='1';
const settingsTrace=process.env.TASKMANAGER_SETTINGS_TRACE==='1';
await mkdir(out,{recursive:true});
const provenance={captureProtocol:diagnosticFocus?'focus BODY, not gated':settledFocus?'trusted-titlebar-settled':'diagnostic',frameFocus,identifyOptIn,reference:fixtureMode?'8fc540a WASM task manager and recorded proc fixture; private shared shell':'ref-aefc3ef',variant,site,mode,fixtureSha256:fixtureBytes?hash(fixtureBytes):null,shippingManifestSha256:shippingManifest?hash(shippingManifest):null,nativeBase:mode==='compare'?null:JSON.parse(await readFile(join(site,'native/session.json'),'utf8')).base};
if(pinFirstRefresh)Object.assign(provenance,{pinFirstRefresh:true,fixtureRefreshRate:pinnedRefreshRate,gtkCursorBlink:false});
if(fastSettle)Object.assign(provenance,{fastSettle:true,fullFrame:true});
// Explicit fixture-only source for protected builds. The overlay is validated
// before serving, and its input hash is recorded independently of the site.
const fixtureSourcePath=process.env.TASKMANAGER_FIXTURE_KERNEL_SOURCE;
assert.ok(!fixtureSourcePath||fixtureMode,'fixture source is test-only');
const fixtureKernelInput=fixtureMode?await readFile(fixtureSourcePath?resolve(fixtureSourcePath):join(site,provenance.nativeBase.replace(/^\//,''),'kernel-proc.mjs')):null;
const fixtureKernelBody=fixtureMode?Buffer.from(fixtureSource(fixtureKernelInput.toString('utf8'),fixture)):null;
if(fixtureMode)Object.assign(provenance,{fixtureKernelSource:fixtureSourcePath?resolve(fixtureSourcePath):'served kernel-proc.mjs',fixtureKernelSourceSha256:hash(fixtureKernelInput),fixtureKernelOverlaySha256:hash(fixtureKernelBody)});
const matrix=['chromium','firefox'].flatMap(engine=>[1,2].map(dpr=>({engine,dpr})))
	.filter(({engine,dpr})=>(!process.env.TASKMANAGER_BROWSER||engine===process.env.TASKMANAGER_BROWSER.toLowerCase())&&(!process.env.TASKMANAGER_DPR||dpr===Number(process.env.TASKMANAGER_DPR)));

const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.data':'application/octet-stream','.ico':'image/x-icon'};
const server=createServer(async(req,res)=>{
	res.setHeader('Cross-Origin-Opener-Policy','same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
	res.setHeader('Cross-Origin-Resource-Policy','same-origin');
	res.setHeader('Cache-Control','no-store');
	try {
		const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
		let file=resolve(site,'.'+path);
		if(file!==site&&!file.startsWith(site+sep))throw Error('invalid path');
		let found;
		for(const candidate of [file, file+'.js', join(file,'index.html'), join(file,'index.js')]){
			try{if((await stat(candidate)).isFile()){found=candidate;break;}}catch{}
		}
		if(!found)throw Error('not found '+path);
		res.setHeader('Content-Type',mime[extname(found)]??'application/octet-stream');
		if(fixtureMode&&basename(found)==='kernel-proc.mjs'){
			const body=fixtureKernelBody;
			res.setHeader('Content-Length',body.length);res.end(body);return;
		}
		if(fixtureMode&&mode==='reference'&&shippingFiles.has(basename(found))){
			const body=shippingFiles.get(basename(found));res.setHeader('Content-Length',body.length);res.end(body);return;
		}
		res.setHeader('Content-Length',(await stat(found)).size);
		createReadStream(found).on('error',()=>res.destroy()).pipe(res);
	}catch(error){res.statusCode=404;res.end(String(error));}
});
if(mode!=='compare')await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=mode==='compare'?'':('http://127.0.0.1:'+server.address().port+'/?native-taskmanager='+(mode==='candidate'?'1&kernel=worker':variant!=='frozen'?'0&kernel=worker':'0')+'&taskmanager-diagnostics=1'+(frameFocus?'&xfwm-frame-focus=1':'')+(identifyOptIn?'&taskmanager-identify=1':''));
async function port() {
	const s=netServer();
	await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
	const p=s.address().port;await new Promise(resolve=>s.close(resolve));
	if([9357,4321,4601,9763,9764,4612,4642,4643,4644].includes(p)||(p>=9610&&p<=9626))return port();
	return p;
}
async function firefox(debugPort) {
	const profile=await mkdtemp(join(out,'firefox-'));
	// Symmetric browser-environment control: fullscreen gestures must not
	// change the requested logical viewport between frozen and native sites.
	await writeFile(join(profile,'user.js'),'user_pref("full-screen-api.enabled", false);\n');
	const child=spawn(process.env.VIBEOS_FIREFOX??'firefox',['--no-remote','--profile',profile,'--remote-debugging-port',String(debugPort),'about:blank'],{stdio:'ignore'});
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
		let id=0;const pending=new Map(), logs=[], errors=[];
		socket.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(m.method==='log.entryAdded'){const entry=m.params;logs.push(entry);if(entry.type==='javascript'&&entry.level==='error')errors.push(entry);}if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);});
		const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});socket.send(JSON.stringify({id:n,method,params}));});
		const session=await send('session.new',{capabilities:{alwaysMatch:{}}});
		await send('session.subscribe',{events:['log.entryAdded']});
		const {contexts}=await send('browsingContext.getTree');const context=contexts[0].context;
		const {focusFirefoxWindow,focusFirefoxContent}=await import('/home/dev/src/vibeos/tooling/firefox-x11-focus.mjs');
		await focusFirefoxWindow(child.pid);
		return {version:session.capabilities?.browserVersion??'unknown',page:{
			console:logs,errors,
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});await focusFirefoxContent(expression=>this.eval(expression));},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1280,height:800},devicePixelRatio:dpr});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
			async wheel(x,y,deltaY){await send('input.performActions',{context,actions:[{type:'wheel',id:'wheel',actions:[{type:'scroll',x:Math.round(x),y:Math.round(y),deltaX:0,deltaY:Math.round(deltaY),duration:100,origin:'viewport'}]}]});},
			async typeText(text){for(const value of text)await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value},{type:'keyUp',value}]}]});},
			async key(key){const value={Tab:'\uE004',ArrowDown:'\uE015',ArrowUp:'\uE013',Enter:'\uE007',Escape:'\uE00C'}[key]??key;await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value},{type:'keyUp',value}]}]});},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0,origin:'viewport'},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const browser=await launchBrowser(debugPort,'taskmanager-pixels');
	const page=await openPage(browser.endpoint,{width:1280,height:800});
	await page.send('Page.bringToFront');
	page.wheel=(x,y,deltaY)=>page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY});
	page.rightClick=async(x,y)=>{
		await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,button:'none',buttons:0});
		await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'right',buttons:2,clickCount:1});
		await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'right',buttons:0,clickCount:1});
	};
	page.escape=async()=>{await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});};
	page.key=async key=>{const keyCode={ArrowDown:40,ArrowUp:38,Enter:13,Escape:27}[key]??0;await page.send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:keyCode});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:keyCode});};
	page.typeText=async text=>{for(const key of text){const code=key==='-'?'Minus':'Key'+key.toUpperCase(),windowsVirtualKeyCode=key==='-'?189:key.toUpperCase().charCodeAt(0);await page.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,text:key,unmodifiedText:key,windowsVirtualKeyCode});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode});}};
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false});
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
const winQuery='[...document.querySelectorAll(".vo-window")].filter(w=>!w.hidden&&/Task Manager/i.test(w.querySelector(".vo-window-title")?.textContent??"")).at(-1)';
async function state(page){
	return page.eval(`(()=>{const w=${winQuery};if(!w)return null;
	const surface=w.querySelector('canvas.vo-gtk-surface')??w.querySelector('.vo-gtk-holder canvas');
	const root=w.querySelector('[data-native-port="taskmanager"]');
	const box=surface??root;
	if(!box)return null;
	const r=w.getBoundingClientRect(),c=box.getBoundingClientRect();
	if(c.width<100||c.height<100)return null;
	const icon=w.querySelector('.vo-title-icon'),i=icon?.getBoundingClientRect();
	const windowIdentity={desktopId:w.dataset.desktopId??null,program:w.dataset.windowProgram??null,icon:icon?.getAttribute('src')??null,loaded:!!(icon?.complete&&icon?.naturalWidth),natural:icon?[icon.naturalWidth,icon.naturalHeight]:null,rect:i?[i.x-r.x,i.y-r.y,i.width,i.height]:null};
	return {windowIdentity,frame:{x:r.x,y:r.y,width:r.width,height:r.height},content:{x:c.x,y:c.y,width:c.width,height:c.height},wasm:!!surface,native:!!root,backing:surface?[surface.width,surface.height]:null,program:w.dataset.gtkProgram??null,pid:Number(w.dataset.gtkPid??0),active:w.classList.contains('vo-active'),backdrop:root?.classList.contains('backdrop'),visible:w.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),title:w.querySelector('.vo-window-title')?.textContent,text:root?.innerText,textRequisition:root?.querySelector('.g-treeview')?.dataset.vgtkTextRequisition,columnRequests:JSON.parse(root?.querySelector('.g-treeview')?.dataset.vgtkColumnRequests??'null'),pangoPaint:root?Object.fromEntries([...root.querySelectorAll('[data-vgtk-pango-text]')].reduce((m,e)=>{const k=e.dataset.vgtkPangoPaint??'pending';m.set(k,(m.get(k)??0)+1);return m},new Map())):null,documentFocus:document.hasFocus(),focusElement:document.activeElement?.className??null,columnWidths:root?[...root.querySelectorAll('.g-treeview thead th')].map(e=>e.getBoundingClientRect().width):null,layout:root?[root,...root.querySelectorAll('.xtm-process-window,.g-paned,.g-toolbar,.g-entry.search,.g-searchentry,.g-frame,.g-scrolledwindow,.g-treeview,table,thead,tbody')].map(e=>{const b=e.getBoundingClientRect(),s=getComputedStyle(e);return {class:e.className,tag:e.tagName,x:b.x-c.x,y:b.y-c.y,w:b.width,h:b.height,display:s.display,flex:s.flex,overflow:s.overflow,background:s.backgroundColor,color:s.color}}):null};
	})()`);
}
async function capture(page,engine,dpr,label,bounds){
	const file=join(out,mode+'-'+engine+'-'+dpr+'x-'+label);
	const png=await page.screenshot();
	await writeFile(file+'-viewport.png',png);
	await writeFile(file+'.png',encodePng(cropPng(png,bounds,dpr)));
}
// Secondary surface discovery uses actual managed windows and Broadway popup
// canvases. Inputs are real browser pointer/keyboard events, never app hooks.
async function visibleClient(page,title,exclude) {
	return page.eval(`(()=>{const windows=[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(title)});
	const w=windows.filter(w=>{const r=w.getBoundingClientRect();return r.width>20&&r.height>20&&(!${JSON.stringify(exclude??null)}||r.x!==${JSON.stringify(exclude?.x??null)}||r.y!==${JSON.stringify(exclude?.y??null)}||r.width!==${JSON.stringify(exclude?.width??null)}||r.height!==${JSON.stringify(exclude?.height??null)});}).at(-1);
	if(!w)return null;const client=w.querySelector('canvas.vo-gtk-surface')??w.querySelector('.vgtk-theme.g-window');if(!client)return null;
	const widget=client.getBoundingClientRect(),r=(w.querySelector('.vo-window-content')??client).getBoundingClientRect(),f=w.getBoundingClientRect();if(r.width<20||r.height<20||getComputedStyle(client).visibility==='hidden')return null;
	return {content:{x:r.x,y:r.y,width:r.width,height:r.height},frame:{x:f.x,y:f.y,width:f.width,height:f.height},widget:{x:widget.x,y:widget.y,width:widget.width,height:widget.height},text:client.innerText??null,wasm:client instanceof HTMLCanvasElement};
	})()`);
}
async function visiblePopup(page) {
	return page.eval(`(()=>{const selector=${JSON.stringify(mode==='reference'?'.vo-gtk-overlay > canvas[data-gtk-temp="true"]':'.g-menu[role="menu"]')};
	const nodes=[...document.querySelectorAll(selector)].filter(n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return r.width>100&&r.height>80&&s.visibility==='visible'&&s.display!=='none'&&!!n.getClientRects().length;});
	const n=nodes.at(-1);if(!n)return null;const r=n.getBoundingClientRect();
	return {x:r.x,y:r.y,width:r.width,height:r.height,text:n.innerText??null};
	})()`);
}
// The actual GtkTreeView is inside a Broadway canvas. Filter by a unique
// live command using real keys, then prove the sole visible row changes from
// unselected to Adwaita selected. No injected GTK state or picker result.
async function smokeWasmIdentify(page,engine,dpr,main,call) {
	assert.ok(main.wasm&&!main.native&&main.pid>0,'real wasm Task Manager');
	const tag=mode+'-'+engine+'-'+dpr+'x-wasm-identify';
	const processes=()=>call('s=>s.processes()');
	const own=(await processes()).find(p=>p.pid===main.pid);
	assert.equal(own?.runtime,'wasm','actual taskmanager kernel runtime');
	assert.equal(own?.program,'xfce4-taskmanager');
	assert.ok(await page.eval('typeof window.vibeosGtkWm?.pickWindow==="function"'),'WM provider');
	const terminal=await page.eval('window.vibeosApps.list().find(a=>a.exec?.split(/\\s+/)[0]==="xfce4-terminal")');
	assert.ok(terminal,'actual terminal desktop entry');
	assert.ok(await page.eval('window.vibeosApps.launch('+JSON.stringify(terminal.id)+')'),'launch terminal');
	const target=await poll('real terminal mapped with PID',()=>page.eval(`(()=>{const e=[...document.querySelectorAll('.vo-window')].find(w=>!w.hidden&&w.dataset.gtkProgram==='xfce4-terminal');const c=e?.querySelector('.vo-gtk-holder canvas');return c&&c.width>0?{id:e.dataset.windowId,pid:Number(e.dataset.processPid||e.dataset.gtkPid),program:e.dataset.gtkProgram}:null;})()`),v=>v?.pid>0&&v.id,30000);
	const terminalProcesses=(await processes()).filter(p=>p.program==='xfce4-terminal'||p.name==='xfce4-terminal');
	assert.equal(terminalProcesses.length,1,'unique terminal process for real filter');
	assert.equal(terminalProcesses[0].pid,target.pid);
	assert.equal(terminalProcesses[0].runtime,'wasm');
	const proc=await call(`async s=>({comm:new TextDecoder().decode(await s.kernel.readProc('read','/proc/${target.pid}/comm')).trim(),cmdline:new TextDecoder().decode(await s.kernel.readProc('read','/proc/${target.pid}/cmdline'))})`);
	assert.equal(proc.comm,'xfce4-terminal');
	await page.click(main.frame.x+main.frame.width/2,main.frame.y+15);
	const front=await poll('taskmanager active after terminal launch',()=>state(page),v=>v?.pid===main.pid&&v.active&&v.visible,5000);
	assert.ok(front.wasm);
	const exposed=await page.eval(`(()=>{const w=document.querySelector('[data-window-id="'+${JSON.stringify(target.id)}+'"]');const c=w?.querySelector('.vo-gtk-holder canvas');if(!c)return null;const r=c.getBoundingClientRect();for(let y=Math.max(0,r.top+5);y<Math.min(innerHeight,r.bottom-5);y+=12)for(let x=Math.max(0,r.left+5);x<Math.min(innerWidth,r.right-5);x+=12)if(c.contains(document.elementFromPoint(x,y)))return {x,y};return null;})()`);
	assert.ok(exposed,'exposed real terminal client point');
	const rect=front.content;
	const button={x:rect.x+63,y:rect.y+21};
	const prefix=join(out,tag);
	const crop=png=>cropPng(png,rect,dpr);
	const save=async(name,png)=>{await writeFile(prefix+'-'+name+'-viewport.png',png);await writeFile(prefix+'-'+name+'.png',encodePng(crop(png)));};
	const analyze=png=>{
		const im=crop(png), ink=[], selected=[];
		// Frozen GTK toolbar/graph/status/header allocations: rows start at 171.
		// Use the task-name cell interior, excluding column separators.
		for(let y=171*dpr;y<(rect.height-31)*dpr;y++){
			let dark=0,blue=0;
			for(let x=7*dpr;x<Math.min(135*dpr,im.width-12*dpr);x++){
				const o=(y*im.width+x)*4,[r,g,b,a]=im.data.subarray(o,o+4);
				if(a===255&&r<140&&g<140&&b<140)dark++;
			}
			for(let x=5*dpr;x<im.width-12*dpr;x++){
				const o=(y*im.width+x)*4,[r,g,b,a]=im.data.subarray(o,o+4);
				if(r===53&&g===132&&b===228&&a===255)blue++;
			}
			if(dark>=4*dpr)ink.push(y);
			if(blue>=100*dpr)selected.push(y);
		}
		const bounds=a=>a.length?[a[0],a.at(-1)]:null;
		return {ink:bounds(ink),inkScanlines:ink.length,selected:bounds(selected),selectedScanlines:selected.length};
	};
	// Capture the real toolbar before changing filter. The click target is
	// the second GtkToolButton (settings occupies the first allocation).
	// Host focus precedes the GTK 200ms backdrop color transition.
	await pause(600);
	const toolbarPng=await page.screenshot();
	await save('toolbar',toolbarPng);
	let iconProof=null;
	const iconRoot=process.env.TASKMANAGER_WASM_PICKER_ICON_ROOT;
	if(iconRoot){
		const size=16*dpr,sourceBytes=await readFile(join(iconRoot,'usr/share/icons/hicolor/'+size+'x'+size+'/actions/xc_crosshair-symbolic.symbolic.png'));
		const source=decodePng(sourceBytes);assert.deepEqual([source.width,source.height],[size,size]);
		// gtk_icon_theme_color_symbolic_pixbuf, then GDK/Cairo integer OVER.
		// This upstream symbolic icon has only foreground coverage, not
		// success/warning/error weights. Compare device pixels without scaling.
		const fg=[46,52,54],bg=[246,245,244],expected=Buffer.alloc(size*size*4);
		const mul=(c,a)=>{const t=c*a+128;return ((t>>8)+t)>>8;};
		for(let i=0;i<expected.length;i+=4){const a=source.data[i+3];if(a)assert.deepEqual([...source.data.subarray(i,i+3)],[0,0,0]);for(let c=0;c<3;c++)expected[i+c]=mul(fg[c],a)+mul(bg[c],255-a);expected[i+3]=255;}
		const actual=cropPng(toolbarPng,{x:rect.x+60,y:rect.y+14,width:16,height:16},dpr);
		const oracle={width:size,height:size,data:expected};
		const diff=compareExact(oracle,actual);
		iconProof={sourceSha256:hash(sourceBytes),logicalRect:[60,14,16,16],foreground:fg,background:bg,dimensions:[size,size],report:diff.report};
		await writeFile(prefix+'-icon-expected.png',encodePng(oracle));
		await writeFile(prefix+'-icon-actual.png',encodePng(actual));
		await writeFile(prefix+'-icon-diff.png',encodePng(diff.image));
		await writeFile(prefix+'-icon.json',JSON.stringify(iconProof,null,2)+'\n');
	}

	await page.click(rect.x+rect.width-100,rect.y+21);
	await page.typeText('xfce4-terminal');
	const before=await poll('one unselected rendered terminal row after real filter',async()=>{
		const png=await page.screenshot();return {png,rows:analyze(png)};
	},r=>r.rows.ink&&r.rows.ink[1]-r.rows.ink[0]<25*dpr&&r.rows.ink[0]>=171*dpr&&r.rows.ink[1]<200*dpr&&!r.rows.selected,15000);
	await save('before',before.png);
	await page.eval(`(()=>{window.__wasmIdentifyTargetEvents=[];const w=document.querySelector('[data-window-id="'+${JSON.stringify(target.id)}+'"]');for(const t of ['pointerdown','pointerup','mousedown','mouseup','click'])w.addEventListener(t,e=>window.__wasmIdentifyTargetEvents.push({type:t,trusted:e.isTrusted}),true);return true;})()`);
	const shield=()=>page.eval(`(()=>{const e=document.querySelector('.vo-window-picker');return e?{cursor:getComputedStyle(e).cursor,focus:document.activeElement===e}:null;})()`);
	const begin=async()=>{
		await page.click(button.x,button.y);
		const active=await poll('trusted wasm identify opens WM crosshair',shield,v=>v?.cursor==='crosshair'&&v.focus,7000);
		assert.equal(await page.eval(`document.elementFromPoint(${exposed.x},${exposed.y}).className`),'vo-window-picker');
		return active;
	};
	const firstShield=await begin();
	await save('crosshair',await page.screenshot());
	await page.click(exposed.x,exposed.y);
	await poll('pick shield released',shield,v=>v===null,7000);
	const picked=await poll('unique GTK terminal row selected by real pick',async()=>{
		const png=await page.screenshot();return {png,rows:analyze(png)};
	},r=>r.rows.selectedScanlines>=10*dpr&&r.rows.selected[0]>=171*dpr&&r.rows.selected[1]<200*dpr,15000);
	await save('selected',picked.png);
	assert.deepEqual(await page.eval('window.__wasmIdentifyTargetEvents'),[],'picking click did not reach terminal');
	const secondShield=await begin();
	await page.key('Escape');
	await poll('Escape quietly releases crosshair',shield,v=>v===null,7000);
	const canceled=await poll('Escape preserves selected terminal row',async()=>{
		const png=await page.screenshot();return {png,rows:analyze(png)};
	},r=>r.rows.selectedScanlines>=10*dpr&&JSON.stringify(r.rows.selected)===JSON.stringify(picked.rows.selected),15000);
	await save('escape',canceled.png);
	assert.equal((await state(page)).pid,main.pid,'no new dialog or window');
	assert.deepEqual(await page.eval('window.__wasmIdentifyTargetEvents'),[],'Escape did not click terminal');
	assert.equal((await processes()).filter(p=>p.program==='xfce4-terminal'||p.name==='xfce4-terminal').length,1,'terminal remains alive');
	const result={provenance,engine,dpr,taskmanager:own,target:terminalProcesses[0],targetWindow:target,proc,button,exposed,firstShield,secondShield,before:before.rows,selected:picked.rows,afterEscape:canceled.rows,iconProof,selectedPid:target.pid,selectionProof:'unique terminal process and real filtered GTK row; selected-color scanlines',cancelled:true,consumedTargetClick:true};
	await writeFile(prefix+'.json',JSON.stringify(result,null,2)+'\n');
	console.log('PASS wasm identify '+engine+' '+dpr+'x PID '+target.pid+' selected, Escape preserved row');
	if(iconProof)assert.ok(iconProof.report.identical,'upstream crosshair icon exact RGBA: '+JSON.stringify(iconProof.report));

}
async function captureSecondary(page,engine,dpr,main) {
	assert.equal(engine,'chromium','secondary triage currently Chromium only');
	const fail=[];
	const save=async(label,state)=>{
		await capture(page,engine,dpr,label,state.content??state);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-'+label+'.json'),JSON.stringify({provenance,engine,dpr,state},null,2)+'\n');
	};
	const attempt=async(label,fn)=>{try{await fn();}catch(error){fail.push({label,error:String(error)});console.error(label,error);}};
	await attempt('settings',async()=>{
		const button=mode==='candidate'?await page.center('[data-native-port="taskmanager"] [title="Settings"]'):{x:main.content.x+20,y:main.content.y+20};
		assert.ok(button,'settings toolbar button');
		await page.click(main.frame.x+main.frame.width/2,main.frame.y+15);
		await pause(200);
		await page.click(button.x,button.y);
		const dialog=await poll('settings dialog',()=>visibleClient(page,'Task Manager Settings'),Boolean,5000);
		await pause(300);await save('settings',dialog);
		// Close the settings toplevel by its real WM close button. Do not
		// send Escape to the parent, which GTK treats as a close shortcut.
		const close=await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Task Manager Settings');const el=w?.querySelector('.vo-window-close,[aria-label="Close"],[title="Close"]');if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
		assert.ok(close,'settings WM close button');
		await page.click(close.x,close.y);
		await poll('settings closed',()=>visibleClient(page,'Task Manager Settings'),v=>!v,5000);
	});
	await attempt('context-menu and kill confirmation',async()=>{
		const row=mode==='candidate'?await page.eval(`(()=>{const r=document.querySelector('[data-native-port="taskmanager"] .g-treeview tbody tr')?.getBoundingClientRect();return r?{x:r.x+20,y:r.y+r.height/2}:null;})()`):{x:main.content.x+20,y:main.content.y+180};
		assert.ok(row,'first process row');
		await page.rightClick(row.x,row.y);
		const menu=await poll('process context menu',()=>visiblePopup(page),Boolean,5000);
		await pause(300);await save('context-menu',menu);
		// The upstream menu has five ordered rows, Kill is the third.
		// This only opens a confirmation dialog; never confirm the signal.
		const kill=mode==='candidate'?await page.center('.g-menuitem','Kill'):{x:menu.x+menu.width/2,y:menu.y+menu.height/2};
		assert.ok(kill,'Kill menu item');
		await page.click(kill.x,kill.y);
		const dialog=await poll('kill confirmation',()=>visibleClient(page,'Task Manager',main.frame),Boolean,5000);
		await pause(300);await save('kill-confirmation',dialog);
		const no=mode==='candidate'?await page.center('.vo-window .g-button','No'):{x:dialog.content.x+dialog.content.width/4,y:dialog.content.y+dialog.content.height-17};
		assert.ok(no,'No confirmation button');
		await page.click(no.x,no.y);
		await poll('confirmation closed',()=>visibleClient(page,'Task Manager',main.frame),v=>!v,5000);
	});

	await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-secondary-status.json'),JSON.stringify({fail},null,2)+'\n');
	assert.deepEqual(fail,[],'secondary capture errors');
}
async function collect(browser,engine,dpr){
	const page=browser.page;
	await page.scale(dpr);await page.goto(origin);
	// Reassert the requested viewport in the navigated browsing context.
	await page.scale(dpr);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native session ready',()=>page.eval(`(async()=>{const s=${session};if(!s)return false;await s.ready;return window.vibeosNativeShell?.state();})()`),v=>v==='native',90000);
	assert.equal(await page.eval('devicePixelRatio'),dpr);
	const viewport=()=>page.eval('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visualWidth:visualViewport?.width,visualHeight:visualViewport?.height,fullscreenEnabled:document.fullscreenEnabled,fullscreen:!!document.fullscreenElement})');
	const bootViewport=await viewport();
	if(engine==='firefox')assert.equal(bootViewport.fullscreenEnabled,false,'isolated Firefox fullscreen API disabled');
	if(!diagnosticFocus)assert.deepEqual([bootViewport.width,bootViewport.height],[1280,800],'boot viewport geometry');
	const call=code=>page.eval(`(async()=>{const s=${session};return await (${code})(s);})()`);
	const setting=await call(`async s=>{const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);}`);
	assert.equal(setting.code,0);
	const settings=await call(`async s=>({theme:await s.xfconfQuery(['-c','xsettings','-p','/'+'Net/ThemeName']),font:await s.xfconfQuery(['-c','xsettings','-p','/'+'Gtk/FontName']),proc:s.processes().map(p=>({name:p.name,pid:p.pid}))})`);
	if(pinFirstRefresh){
		// Serialize this function into the private browser session, preserving
		// escape sequences rather than interpolating a nested script literal.
		const configure=async(s,rate)=>{
			const set=async(channel,path,type,value)=>{
				const args=['-c',channel,'-p',path];
				const old=await s.xfconfQuery(args);
				const write=await s.xfconfQuery([...args,...(old.code===0?[]:['-n','-t',type]),'-s',String(value)]);
				if(write.code!==0)throw Error('setting '+path+': '+JSON.stringify(write));
				const read=await s.xfconfQuery(args);
				if(read.code!==0||read.stdout.trim()!==String(value))throw Error('readback '+path+': '+JSON.stringify(read));
				return {path,type,old:old.stdout?.trim(),value:read.stdout.trim()};
			};
			const refresh=await set('xfce4-taskmanager','/interface/refresh-rate','uint',rate);
			const blink=await set('xsettings','/Net/CursorBlink','bool',false);
			// GTK Broadway can read settings.ini rather than XSettings. Preserve
			// the existing configuration in this isolated browser profile.
			const path='/home/user/.config/gtk-3.0/settings.ini';
			let ini='';try{ini=await s.fs('text',path)}catch{}
			if(typeof ini!=='string')ini='';
			if(/^\s*gtk-cursor-blink\s*=/m.test(ini))ini=ini.replace(/^\s*gtk-cursor-blink\s*=.*$/gm,'gtk-cursor-blink=false');
			else if(/^\[Settings\]\s*$/m.test(ini))ini=ini.replace(/^\[Settings\]\s*$/m,'[Settings]\ngtk-cursor-blink=false\n');
			else ini+='\n[Settings]\ngtk-cursor-blink=false\n';
			await s.fs('write',path,ini);
			const written=await s.fs('text',path);
			if(!/^gtk-cursor-blink=false$/m.test(written))throw Error('GTK cursor blink settings.ini readback');
			return {refresh,blink,iniPath:path,ini:written};
		};
		settings.firstRefresh=await call('s=>('+configure.toString()+')(s,'+pinnedRefreshRate+')');
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-first-refresh-settings.json'),JSON.stringify(settings.firstRefresh,null,2)+'\n');
	}
	// Observe real DOM focus and first-map classes, without changing them.
	await page.eval(`(()=>{
		const trace=[];window.__taskmanagerFocusTrace=trace;
		const describe=e=>e?{tag:e.tagName,classes:typeof e.className==='string'?e.className:null,window:e.closest?.('.vo-window')?.querySelector('.vo-window-title')?.textContent??null,shell:e.dataset?.gtkShell??null}:null;
		let last='';
		const sample=(reason,target)=>{const w=${winQuery};const root=w?.querySelector('[data-native-port="taskmanager"]');
			const row={reason,documentFocus:document.hasFocus(),element:describe(document.activeElement),target:describe(target),frameActive:w?.classList.contains('vo-active')??null,backdrop:root?.classList.contains('backdrop')??null};
			const key=JSON.stringify({...row,reason:'',target:null});
			if(key!==last||reason!=='mutation'){last=key;trace.push({ms:Math.round(performance.now()),...row});if(trace.length>250)trace.shift();}
		};
		for(const event of ['focusin','focusout'])document.addEventListener(event,e=>sample(event,e.target),true);
		for(const event of ['focus','blur'])window.addEventListener(event,e=>sample(event,e.target),true);
		new MutationObserver(()=>sample('mutation')).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden']});
		sample('before-launch');return true;
	})()`);
	const available=await page.eval('window.vibeosApps?.list().find(a=>a.exec?.split(/\\s+/)[0]==="xfce4-taskmanager")');
	console.log('app',available);
	const launchTime=Date.now();
	if(available){const launched=await page.eval('window.vibeosApps.launch('+JSON.stringify(available.id)+')');assert.ok(launched,await page.eval('[...document.querySelectorAll(".vo-native-gtk-message")].map(e=>e.textContent).join("\\n")')||'desktop launch failed');}
	else if(mode==='reference')await call('s=>s.spawn(["xfce4-taskmanager"])');
	else assert.ok(await call('s=>s.launchNative(["xfce4-taskmanager"])'));
	const w=await poll('visible Task Manager',()=>state(page),v=>v?.visible,60000);
	assert.equal(w.wasm,mode==='reference');
	assert.equal(w.native,mode==='candidate');
	if(w.wasm){assert.equal(w.program,'xfce4-taskmanager');assert.deepEqual(w.backing,[Math.round(w.content.width*dpr),Math.round(w.content.height*dpr)]);}
	await pause(1600);
	if(!settledFocus&&process.env.TASKMANAGER_MATCH_FROZEN_FOCUS==='1'&&engine==='chromium'){
		const point=await page.eval(`(()=>{for(let y=innerHeight-100;y>100;y-=40)for(let x=innerWidth-80;x>80;x-=40){const hit=document.elementFromPoint(x,y);if(hit?.matches('canvas[data-gtk-shell="desktop"]'))return {x,y};}return null;})()`);
		assert.ok(point,'unobscured real desktop point');
		await page.click(point.x,point.y);
		const unfocused=await poll('desktop focus and visible task manager',()=>state(page),v=>v?.visible&&!v.active&&(mode==='reference'||v.backdrop),5000);
		assert.ok(unfocused);
		// Capture the settled inactive widget theme, not a transient CSS
		// interpolation. The focus change is real browser input.
		if(mode==='candidate')await poll('GTK backdrop transition settled',()=>page.eval(`(()=>{const root=document.querySelector('[data-native-port="taskmanager"]');if(!root)return false;return !root.getAnimations({subtree:true}).some(a=>a.constructor.name==='CSSTransition'&&a.playState==='running');})()`),Boolean,5000);
	}else if(!settledFocus&&process.env.TASKMANAGER_MATCH_FROZEN_FOCUS==='1'){
		assert.ok((await state(page))?.active,'frozen Firefox foreground state');
	}
	if(process.env.TASKMANAGER_RECORD_PROC==='1'&&engine==='chromium'&&dpr===1){
		// Record real kernel bytes for the separate, provisional fixture oracle.
		// This capture does not change the live frozen-reference comparison.
		const fixture=await call(`async s=>{
			const k=s.kernel, decode=new TextDecoder();
			const read=async path=>decode.decode(await k.readProc('read',path,0));
			const files={};
			for(const name of ['stat','meminfo','cpuinfo','uptime'])files['/proc/'+name]=await read('/proc/'+name);
			const pids=[];
			for(const name of await k.readProc('list','/proc',0)){
				if(!/^\\d+$/.test(name))continue;
				const entries={};
				try{
					for(const f of ['stat','status','comm','cmdline'])entries['/proc/'+name+'/'+f]=await read('/proc/'+name+'/'+f);
				}catch{continue;}
				Object.assign(files,entries);pids.push(Number(name));
			}
			return {version:1,pids:pids.sort((a,b)=>a-b),files};
		}`);
		assert.ok(fixture.pids.length,'recorded real kernel processes');
		await writeFile(join(out,'recorded-proc-fixture.json'),JSON.stringify({provenance,...fixture},null,2)+'\n');
	}
	if(fixtureMode){
		// The same procfs node path serves C guest descriptors and JS native reads.
		// Assert bytes at the actual taskmanager caller PID, not caller zero.
		const check=await call(`async s=>{
			const k=s.kernel,decode=new TextDecoder(),matches=s.processes().filter(p=>p.name==='xfce4-taskmanager');
			if(matches.length!==1)throw Error('Expected exactly one task manager caller '+JSON.stringify(matches));
			const pid=matches[0].pid;
			const listed=(await k.readProc('list','/proc',pid)).filter(x=>/^\\d+$/.test(x)).map(Number).sort((a,b)=>a-b);
			const files={};
			for(const path of ${JSON.stringify(Object.keys(fixture?.files??{}))})files[path]=decode.decode(await k.readProc('read',path,pid));
			return {pid,pids:listed,files};
		}`);
		assert.deepEqual(check.pids,fixture.pids);assert.deepEqual(check.files,fixture.files);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-fixture-proof.json'),JSON.stringify({pid:check.pid,fixtureSha256:hash(fixtureBytes),pids:check.pids,files:Object.keys(check.files).length},null,2)+'\n');
	}
	let settled=await state(page),settle=null,png=null;
	if(settledFocus){
		const start=Date.now();
		await page.click(settled.frame.x+settled.frame.width/2,settled.frame.y+15);
		const focus=()=>page.eval(`(()=>{const w=${winQuery};const d=document.activeElement;return {active:!!w?.classList.contains('vo-active'),documentFocus:document.hasFocus(),owner:d?.closest('.vo-window')?.querySelector('.vo-window-title')?.textContent??null,element:d?.className??null,animations:[...document.getAnimations(),...(document.querySelector('iframe.vo-native-session-frame')?.contentDocument?.getAnimations()??[])].filter(a=>a.playState==='running'||a.pending).length};})()`);
		const valid=f=>f.active&&f.documentFocus&&f.owner==='Task Manager'&&f.animations===0;
		let prev=null,previousFrame=null,attempts=0;
		// Diagnostic only: retain the actual ordered gate screenshots and
		// read-only DOM state. Never skip a region or change gate acceptance.
		const traceSettle=process.env.TASKMANAGER_SETTLE_TRACE==='1';
		const traceFrames=[];
		const observe=()=>page.eval(`(()=>{const w=${winQuery},r=w?.querySelector('[data-native-port="taskmanager"]');if(!r)return null;
			const geom=e=>{const b=e.getBoundingClientRect(),c=r.getBoundingClientRect();return [b.x-c.x,b.y-c.y,b.width,b.height];};
			const caret=r.querySelector('.vgtk-entry-caret'),input=r.querySelector('.g-entry-text');
			return {time:performance.now(),caret:caret?{hidden:caret.hidden,rect:geom(caret),color:getComputedStyle(caret).backgroundColor}:null,
				input:input?{value:input.value,customCaret:input.hasAttribute('data-vgtk-empty-caret'),rect:geom(input)}:null,
				icons:[...r.querySelectorAll('.g-toolbar img,.g-toolbar .vgtk-entry-icon')].map(e=>({name:e.dataset.iconName,rect:geom(e),hidden:e.hidden,src:e.currentSrc??null,complete:e.complete??null,force:e.dataset.vgtkForceSize??null,paint:e.dataset.vgtkPixbufPainted??null,color:getComputedStyle(e).color,mask:getComputedStyle(e).maskImage})),
				graphs:[...r.querySelectorAll('.g-drawingarea')].map(e=>({rect:geom(e),width:e.width,height:e.height,title:e.title,paint:e.dataset.xtmRasterizer})),status:r.innerText.split(String.fromCharCode(10)).slice(0,4)};
		})()`);

		// Fast path: the first member of each disjoint consecutive pair
		// has full state before capture, the second member gets full state
		// before acceptance. Fast observations preserve focus/visibility,
		// frame/content geometry and real surface identity around the pair.
		// The extra full-state checks must not be put between screenshots.
		const fastObserve=()=>page.eval(`(()=>{
			const w=${winQuery},d=document.activeElement;
			const f={active:!!w?.classList.contains('vo-active'),documentFocus:document.hasFocus(),owner:d?.closest('.vo-window')?.querySelector('.vo-window-title')?.textContent??null,element:d?.className??null,animations:[...document.getAnimations(),...(document.querySelector('iframe.vo-native-session-frame')?.contentDocument?.getAnimations()??[])].filter(a=>a.playState==='running'||a.pending).length};
			if(!w)return {focus:f,visible:false};
			const surface=w.querySelector('canvas.vo-gtk-surface')??w.querySelector('.vo-gtk-holder canvas'),root=w.querySelector('[data-native-port="taskmanager"]'),box=surface??root;
			if(!box)return {focus:f,visible:false};
			const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
			const frame=rect(w),content=rect(box),visible=content.width>=100&&content.height>=100&&w.contains(document.elementFromPoint(frame.x+frame.width/2,frame.y+frame.height/2));
			const caret=root?.querySelector('.vgtk-entry-caret'),input=root?.querySelector('.g-entry-text');
			return {focus:f,frame,content,visible,wasm:!!surface,native:!!root,backing:surface?[surface.width,surface.height]:null,program:w.dataset.gtkProgram??null,pid:Number(w.dataset.gtkPid??0),observation:root?{time:performance.now(),caret:caret?{hidden:caret.hidden,rect:rect(caret)}:null,input:input?{value:input.value,focused:document.activeElement===input}:null}:null};
		})()`);
		const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
		const sameSurface=(a,b)=>a&&b&&a.visible&&b.visible&&['frame','content','wasm','native','backing','program','pid'].every(k=>same(a[k],b[k]));
		const fullChecks=[];
		let fastRejection=null;
		if(fastSettle){
			let first=null;
			while(Date.now()-start<15000){
				const full=first?null:await state(page);
				const current=await fastObserve();
				if(!current.visible||!valid(current.focus)){
					first=null;await pause(150);continue;
				}
				if(!first&&!sameSurface(full,current)){
					fastRejection={reason:'first full-state check rejected',full,current};break;
				}
				if(Date.now()-start>=15000)break;
				const shot=await page.screenshot(),crop=cropPng(shot,current.frame,dpr);
				attempts++;
				if(traceSettle)traceFrames.push({index:attempts,elapsedMs:Date.now()-start,frame:current.frame,observation:current.observation,focus:current.focus,pairStart:!first,shot});
				if(!first){
					first={current,full,bytes:Buffer.from(crop.data),index:attempts};
					await pause(150);continue;
				}
				if(sameSurface(first.current,current)&&Buffer.compare(first.bytes,crop.data)===0){
					const final=await state(page),post=await fastObserve();
					const accepted=sameSurface(final,current)&&sameSurface(post,current)&&valid(post.focus)&&sameSurface(first.full,final)&&Date.now()-start<15000;
					fullChecks.push({first:first.index,second:attempts,accepted,firstFull:{frame:first.full.frame,content:first.full.content,visible:first.full.visible,wasm:first.full.wasm,native:first.full.native},secondFull:final?{frame:final.frame,content:final.content,visible:final.visible,wasm:final.wasm,native:final.native}:null,postFocus:post.focus});
					if(!accepted){fastRejection={reason:'matching pair rejected by full-state/postcapture/deadline check',first:first.index,second:attempts};break;}
					settled=final;png=shot;settle={focus:current.focus,elapsedMs:Date.now()-start,attempts,identicalConsecutiveFrames:true,excludedFromSettle:[],fastSettle:true,acceptedPair:[first.index,attempts],fullChecks};break;
				}
				first=null;await pause(150);
			}
		}else
		while(Date.now()-start<(diagnosticFocus?5000:15000)){
			const f=await focus();
			if(!valid(f)){prev=null;await pause(150);continue;}
			const current=await state(page);
			if(!current?.visible){prev=null;await pause(150);continue;}
			const observation=traceSettle?await observe():null;
			const shot=await page.screenshot(),crop=cropPng(shot,current.frame,dpr);
			// Only live process rows are excluded from settling, not evidence.
			const rowStart=Math.round((current.content.y-current.frame.y+170)*dpr),rowEnd=Math.round((current.content.y-current.frame.y+420)*dpr);
			const bytes=fixtureMode?crop.data:Buffer.concat([crop.data.subarray(0,rowStart*crop.width*4),crop.data.subarray(rowEnd*crop.width*4)]);
			attempts++;
			if(traceSettle)traceFrames.push({index:attempts,elapsedMs:Date.now()-start,frame:current.frame,observation,focus:f,shot});
			if(prev&&JSON.stringify(previousFrame)===JSON.stringify(current.frame)&&Buffer.compare(prev,bytes)===0&&valid(await focus())){
				settled=current;png=shot;settle={focus:f,elapsedMs:Date.now()-start,attempts,identicalConsecutiveFrames:true,excludedFromSettle:fixtureMode?[]:['live process rows']};break;
			}
			prev=Buffer.from(bytes);previousFrame=current.frame;await pause(150);
		}
		if(traceSettle){
			const dir=join(out,mode+'-'+engine+'-'+dpr+'x-settle-frames');
			await mkdir(dir,{recursive:true});
			const metadata=[];
			for(const {shot,...frame} of traceFrames){
				const name='frame-'+String(frame.index).padStart(3,'0')+'.png';
				await writeFile(join(dir,name),encodePng(cropPng(shot,frame.frame,dpr)));
				metadata.push({...frame,file:name});
			}
			await writeFile(join(dir,'frames.json'),JSON.stringify({provenance,engine,dpr,settle,fastRejection,fullChecks,frames:metadata},null,2)+'\n');
		}
		if(!settle){
			const failed=await focus();
			const trace=await page.eval('window.__taskmanagerFocusTrace??[]');
			await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-failed-focus.json'),JSON.stringify({provenance,focus:failed,trace,fastRejection,fullChecks,state:await state(page)},null,2)+'\n');
			if(diagnosticFocus){
				settled=await state(page);png=await page.screenshot();
				settle={focus:failed,elapsedMs:Date.now()-start,attempts,identicalConsecutiveFrames:false,gated:false,reason:'toplevel focus or pixel settling failed'};
			}else assert.fail('trusted titlebar focus and two identical consecutive window frames did not settle: '+JSON.stringify(failed));
		}
	}
	if(pinFirstRefresh){
		// The configured interval starts after the immediate initial sample.
		// A gate that took longer than the interval is not a first-sample gate.
		settings.firstRefresh.elapsedSinceLaunchMs=Date.now()-launchTime;
		assert.ok(settings.firstRefresh.elapsedSinceLaunchMs<pinnedRefreshRate,'capture completed before the second refresh');
		if(mode==='candidate'){
			const blink=await page.eval(`(()=>{const e=document.querySelector('[data-native-port="taskmanager"] .g-entry-text');return {value:getComputedStyle(e).getPropertyValue('--vgtk-cursor-blink').trim(),focused:document.activeElement===e};})()`);
			assert.equal(blink.value,'0','native GTK cursor blink disabled');
			settings.firstRefresh.nativeBlink=blink;
		}
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-first-refresh-settings.json'),JSON.stringify(settings.firstRefresh,null,2)+'\n');
	}
	if(mode==='candidate'&&process.env.TASKMANAGER_REQUIRE_PANGO==='1'){
		assert.equal(settled.textRequisition,'pango','guest Pango requisition, not browser fallback');
		assert.ok(!(page.errors??[]).some(e=>/vgtk_text_font_metrics|Cannot call unknown function/.test(JSON.stringify(e))),'guest Pango rasterizer ABI must not abort');
	}
	if(mode==='candidate'){
		const toolbar=await page.eval(`(()=>{const root=document.querySelector('[data-native-port="taskmanager"]'),t=root.querySelector('.g-toolbar'),entry=t.querySelector('.g-entry.search'),identify=t.querySelector('[title="Identify an open window by clicking on it."]'),button=t.querySelector('[title="Settings"]');const rect=e=>{const r=e?.getBoundingClientRect(),b=t.getBoundingClientRect();return r?[r.x-b.x,r.y-b.y,r.width,r.height]:null};return {toolbar:rect(t),entry:rect(entry),settings:rect(button),identifyVisible:!!identify?.getClientRects().length};})()`);
		assert.equal(toolbar.identifyVisible,identifyOptIn,'Identify only with explicit opt-in');
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-toolbar-proof.json'),JSON.stringify(toolbar,null,2)+'\n');
		const entryIcons=await page.eval(`(()=>{const root=document.querySelector('[data-native-port="taskmanager"]'),origin=root.getBoundingClientRect();return [...root.querySelectorAll('.vgtk-entry-icon')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e),canvas=e.querySelector('canvas');return {name:e.dataset.iconName??null,hidden:e.hidden,rect:[r.x-origin.x,r.y-origin.y,r.width,r.height],painted:e.hasAttribute('data-vgtk-entry-icon-painted'),canvas:canvas?[canvas.width,canvas.height]:null,color:s.color,source:s.getPropertyValue('--vgtk-symbolic-png'),explicitSource:s.getPropertyValue('--vgtk-entry-png'),background:s.backgroundImage,mask:s.maskImage};})})()`);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-entry-icon-proof.json'),JSON.stringify(entryIcons,null,2)+'\n');

	}
	if(mode==='candidate'&&process.env.TASKMANAGER_REQUIRE_CAIRO==='1'){
		const graphs=await page.eval(`[...document.querySelectorAll('[data-native-port="taskmanager"] .g-drawingarea')].map(c=>({rasterizer:c.dataset.xtmRasterizer,backing:[c.width,c.height],logical:[c.clientWidth,c.clientHeight]}))`);
		assert.equal(graphs.length,2,'both upstream graphs');
		for(const g of graphs){
			assert.equal(g.rasterizer,'cairo','actual guest Cairo graph, not Canvas2D fallback');
			assert.deepEqual(g.backing,g.logical.map(n=>Math.round(n*dpr)));
		}
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-cairo-proof.json'),JSON.stringify(graphs,null,2)+'\n');
	}
	if(mode==='candidate'&&process.env.TASKMANAGER_REQUIRE_IDENTITY==='1'){
		const i=settled.windowIdentity;
		assert.equal(i.desktopId,'xfce4-taskmanager','canonical desktop identity');
		assert.equal(i.program.split('/').at(-1),'xfce4-taskmanager','actual launch program');
		assert.ok(i.loaded&&i.icon?.startsWith('data:image/png;'),'decoded GTK window icon');
		assert.deepEqual(i.rect,[12,5,20,20],'titlebar icon allocation');
	}
	const captureViewport=await viewport();
	if(engine==='firefox')assert.equal(captureViewport.fullscreenEnabled,false,'Firefox fullscreen API remains disabled');
	png??=await page.screenshot();
	const image=decodePng(png);
	const viewportEvidence={boot:bootViewport,capture:captureViewport,screenshot:[image.width,image.height],expected:[1280*dpr,800*dpr]};
	await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-viewport-geometry.json'),JSON.stringify(viewportEvidence,null,2)+'\n');
	if(!diagnosticFocus){
		assert.deepEqual([captureViewport.width,captureViewport.height],[1280,800],'capture viewport geometry');
		assert.deepEqual(viewportEvidence.screenshot,viewportEvidence.expected,'screenshot viewport geometry');
	}
	if(png){const file=join(out,mode+'-'+engine+'-'+dpr+'x-main');await writeFile(file+'-viewport.png',png);await writeFile(file+'.png',encodePng(cropPng(png,settled.content,dpr)));}else await capture(page,engine,dpr,'main',settled.content);
	await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-focus-trace.json'),JSON.stringify(await page.eval('window.__taskmanagerFocusTrace??[]'),null,2)+'\n');
	if(labelled){
		// Verify real kernel metadata. No fake rows or injected runtime fields.
		const proc=await call(`async s=>{
			const kernel=s.kernel, decoder=new TextDecoder();
			const read=async path=>decoder.decode(await kernel.readProc('read',path));
			const result=[];
			for(const entry of await kernel.readProc('list','/proc')){
				if(!/^\\d+$/.test(entry))continue;
				try{
					const status=await read('/proc/'+entry+'/status');
					const comm=(await read('/proc/'+entry+'/comm')).trim();
					const cmdline=await read('/proc/'+entry+'/cmdline');
					const match=/^VibeosRuntime:[ \\t]*(js|wasm)[ \\t]*$/m.exec(status);
					result.push({pid:Number(entry),comm,cmdline,runtime:match?.[1]??null});
				}catch{}
			}
			return result;
		}`);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-live-proc.json'),JSON.stringify({provenance,proc},null,2)+'\n');
		const own=proc.find(p=>p.cmdline.split('\0')[0].split('/').at(-1)==='xfce4-taskmanager');
		const panel=proc.find(p=>p.comm==='xfce4-panel');
		assert.equal(own?.runtime,mode==='candidate'?'js':'wasm','real taskmanager process runtime');
		assert.equal(panel?.runtime,'wasm','real xfce4-panel process runtime');
		assert.ok(proc.every(p=>p.runtime==='js'||p.runtime==='wasm'),'every process has explicit runtime');
		assert.ok(proc.every(p=>!/ \((JS|WASM)\)$/.test(p.comm)),'proc comm retains plain name');
		settings.runtimeProcesses=proc;
		if(mode==='candidate')assert.ok(await page.eval(`[...document.querySelectorAll('[data-native-port="taskmanager"] tbody tr')].some(r=>r.firstElementChild.textContent==='xfce4-taskmanager (JS)')`),'native own label visible in real tree');
	}
	await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-main.json'),JSON.stringify({provenance,engine,dpr,settings,state:settled,settle},null,2)+'\n');
	if(mode==='candidate'){
		const allocation=await page.eval(`(()=>{const root=document.querySelector('[data-native-port="taskmanager"]');return [...root.querySelectorAll('.g-toolbar,.g-toolbar *,.g-treeview table,.g-treeview colgroup col')].map(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return {class:e.className?.baseVal??e.className,tag:e.tagName,rect:[r.x,r.y,r.width,r.height],margin:[c.marginTop,c.marginRight,c.marginBottom,c.marginLeft],padding:[c.paddingTop,c.paddingRight,c.paddingBottom,c.paddingLeft],cssWidth:c.width,inlineWidth:e.style?.width,flex:c.flex,align:c.alignSelf}})})()`);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-allocation.json'),JSON.stringify({allocation,console:page.console??[],exceptions:page.errors??[]},null,2)+'\n');
	}

	console.log(mode,engine,dpr,JSON.stringify(settled));
	if(mode==='candidate'&&process.env.TASKMANAGER_REQUIRE_CLEAR_ICON==='1'){
		const icon=()=>page.eval(`(()=>{const input=document.querySelector('[data-native-port="taskmanager"] .g-entry-text');const entry=input?.parentElement;const el=entry?.querySelectorAll('.vgtk-entry-icon')[1];if(!el)return null;const r=el.getBoundingClientRect(),s=getComputedStyle(el),canvas=el.querySelector('canvas');return {hidden:el.hidden,disabled:el.disabled,focused:document.activeElement===input,iconName:el.dataset.iconName??null,background:s.backgroundImage,mask:s.maskImage,explicitSource:s.getPropertyValue('--vgtk-entry-png').trim(),symbolicSource:s.getPropertyValue('--vgtk-symbolic-png').trim(),painted:el.hasAttribute('data-vgtk-entry-icon-painted'),canvas:canvas?[canvas.width,canvas.height]:null,x:r.x+r.width/2,y:r.y+r.height/2,text:input.value,entryClass:entry.className};})()`);
		// The shared GDK compositor may replace CSS image/mask with a
		// device-sized canvas. Require an actual source and rendered pixels,
		// not the old CSS representation alone.
		const rendered=v=>v&&(v.background!=='none'||v.mask!=='none'||(v.painted&&v.canvas?.[0]===16*dpr&&v.canvas?.[1]===16*dpr));
		const initial=await poll('initial guest edit-clear asset',icon,v=>v&&!v.hidden&&v.iconName===null&&[v.explicitSource,v.symbolicSource].some(x=>x.startsWith('url('))&&rendered(v),10000);
		const entryPoint=await page.eval(`(()=>{const r=document.querySelector('[data-native-port="taskmanager"] .g-entry-text').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
		await page.click(entryPoint.x,entryPoint.y);
		if(engine==='chromium')await page.send('Input.insertText',{text:'xfce'});else for(const ch of 'xfce')await page.key(ch);
		const typed=await poll('typed GTK symbolic clear',icon,v=>v?.text==='xfce'&&v.iconName==='edit-clear-symbolic'&&!v.hidden&&!v.disabled&&v.focused&&rendered(v),5000);
		await page.click(typed.x,typed.y);
		const cleared=await poll('cleared GTK icon removed',icon,v=>v?.text===''&&v.hidden&&v.disabled&&v.focused,5000);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-clear-icon.json'),JSON.stringify({initial,typed,cleared},null,2)+'\n');
	}
	if(process.env.TASKMANAGER_IDENTIFY_ENOSYS==='1'){
		const own=settings.runtimeProcesses?.find(p=>p.cmdline.split('\0')[0].split('/').at(-1)==='xfce4-taskmanager');
		assert.ok(own?.pid,'real process PID');
		assert.equal(await call('s=>s.kernel.pickWindow('+own.pid+')'),-52,'unavailable live WM picker');
		const point=mode==='candidate'?await page.eval(`(()=>{const el=document.querySelector('[data-native-port="taskmanager"] [title="Identify an open window by clicking on it."]');if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`):{x:settled.content.x+54,y:settled.content.y+20};
		assert.ok(point,'Identify Window button coordinates');
		await page.click(point.x,point.y);
		const dialog=await poll('Identify Window ENOSYS dialog',()=>visibleClient(page,'Task Manager',settled.frame),Boolean,12000);
		if(mode==='candidate')assert.match(dialog.text,/Window identification failed[\s\S]*Function not implemented/);
		await capture(page,engine,dpr,'identify-enosys',dialog.content);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-identify-enosys.json'),JSON.stringify({provenance,pid:own.pid,result:-52,point,dialog},null,2)+'\n');
		console.log('live identify ENOSYS',engine,dpr,mode,JSON.stringify(dialog));
	}
	if(process.env.TASKMANAGER_WASM_IDENTIFY==='1'){
		assert.equal(mode,'reference','wasm picker smoke must not enable native Task Manager');
		assert.equal(variant,'patched-wasm','explicit patched-wasm site');
		await smokeWasmIdentify(page,engine,dpr,settled,call);
	}
	if(process.env.TASKMANAGER_IDENTIFY_LIVE==='1'){
		assert.equal(mode,'candidate','native selection verification');
		assert.ok(await page.eval('typeof window.vibeosGtkWm?.pickWindow==="function"'),'crosshair WM provider landed');
		const terminal=await page.eval('window.vibeosApps.list().find(a=>a.exec?.split(/\\s+/)[0]==="xfce4-terminal")');
		assert.ok(terminal,'real target app registry entry');
		assert.ok(await page.eval('window.vibeosApps.launch('+JSON.stringify(terminal.id)+')'),'launch real target terminal');
		const target=await poll('managed terminal with real PID',()=>page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(e=>!e.hidden&&e.dataset.gtkProgram==='xfce4-terminal');return w?{pid:Number(w.dataset.processPid||w.dataset.gtkPid),id:w.dataset.windowId}:null;})()`),v=>v?.pid>0&&v.id,30000);
		const main=await state(page);
		await page.click(main.frame.x+main.frame.width/2,main.frame.y+15);
		await poll('task manager active',()=>state(page),v=>v?.active&&v.visible,5000);
		const exposed=await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(e=>e.dataset.windowId===${JSON.stringify(target.id)});if(!w)return null;const r=w.getBoundingClientRect();for(let y=r.top+40;y<Math.min(innerHeight,r.bottom-5);y+=15)for(let x=r.left+5;x<Math.min(innerWidth,r.right-5);x+=15)if(w.contains(document.elementFromPoint(x,y)))return {x,y};return null;})()`);
		assert.ok(exposed,'target terminal has exposed client point');
		const identify=()=>page.eval(`(()=>{const el=document.querySelector('[data-native-port="taskmanager"] [title="Identify an open window by clicking on it."]');if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,disabled:el.disabled||el.getAttribute('aria-disabled')==='true'};})()`);
		const selected=()=>page.eval(`(()=>{const row=document.querySelector('[data-native-port="taskmanager"] tbody tr[aria-selected="true"]');return row?{name:row.cells[0]?.textContent,pid:Number(row.cells[1]?.textContent)}:null;})()`);
		await poll('terminal listed in real task tree',()=>page.eval(`[...document.querySelectorAll('[data-native-port="taskmanager"] tbody tr')].some(r=>Number(r.cells[1]?.textContent)===${target.pid})`),Boolean,10000);
		const button=await identify();assert.ok(button&&!button.disabled);
		await page.click(button.x,button.y);
		await poll('identify pending',identify,v=>v?.disabled,5000);
		await poll('live crosshair',()=>page.eval(`getComputedStyle(document.elementFromPoint(${exposed.x},${exposed.y})).cursor`),v=>v==='crosshair',5000);
		await page.click(exposed.x,exposed.y);
		const picked=await poll('selected actual target PID',selected,v=>v?.pid===target.pid,10000);
		await poll('identify released',identify,v=>v&&!v.disabled,5000);
		await page.click(button.x,button.y);
		await poll('second identify pending',identify,v=>v?.disabled,5000);
		await page.key('Escape');
		await poll('identify cancelled',identify,v=>v&&!v.disabled,5000);
		assert.deepEqual(await selected(),picked,'cancel preserves selection');
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-identify-live.json'),JSON.stringify({target,exposed,picked,cancelled:true},null,2)+'\n');
		await capture(page,engine,dpr,'identify-live',main.content);
	}
	if(settingsTrace){
		const point=mode==='candidate'?await page.eval(`(()=>{const el=document.querySelector('[data-native-port="taskmanager"] [title="Settings"]');if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`):{x:settled.content.x+20,y:settled.content.y+20};
		assert.ok(point,'settings button coordinates');
		const describe=()=>page.eval(`(()=>({focus:document.hasFocus(),windows:[...document.querySelectorAll('.vo-window')].map(w=>({title:w.querySelector('.vo-window-title')?.textContent,hidden:w.hidden,rect:w.getBoundingClientRect().toJSON(),dataset:{...w.dataset}})),hit:document.elementFromPoint(${point.x},${point.y})?.outerHTML.slice(0,400)}))()`);
		const before=await describe();
		await page.click(settled.frame.x+settled.frame.width/2,settled.frame.y+15);
		await pause(150);
		const focused=await describe();
		await page.click(point.x,point.y);
		await pause(1200);
		const after=await describe();
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-settings-trace.json'),JSON.stringify({before,focused,after,console:page.console??[],exceptions:page.errors??[],lines:await call('s=>s.lines')},null,2)+'\n');
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-settings-viewport.png'),await page.screenshot());
		const dialog=await visibleClient(page,'Task Manager Settings');
		if(dialog)await capture(page,engine,dpr,'settings',dialog.content);
		if(process.env.TASKMANAGER_WASM_SETTINGS_CHANGE==='1'&&mode==='reference'){
			assert.ok(dialog?.wasm,'real GTK settings window mapped');
			// Coordinates from the actual fixed Chromium1 GTK client screenshot
			// (285x351 CSS). Preserve logical coordinates at 2x; fail explicitly
			// rather than clicking a different control if requisition changes.
			assert.equal(dialog.content.width,285);assert.equal(dialog.content.height,351);
			const click=(x,y)=>page.click(dialog.content.x+x,dialog.content.y+y);
			const query=key=>call(`s=>s.xfconfQuery(['-c','xfce4-taskmanager','-p',${JSON.stringify('/interface/'+key)}])`);
			const initialLegend=await query('show-legend');
			const initialRate=await query('refresh-rate');
			const legend=initialLegend.code===0?initialLegend.stdout.trim():'true';
			const rate=initialRate.code===0?initialRate.stdout.trim():'750';
			await click(38,166);
			const changed=await poll('wasm persisted show-legend',()=>query('show-legend'),r=>r.code===0&&r.stdout.trim()===String(legend!=='true'),10000);
			await click(38,166);
			await poll('wasm restored show-legend',()=>query('show-legend'),r=>r.code===0&&r.stdout.trim()===legend,10000);
			const rates=['500','750','1000','2000','5000','10000'];
			const index=rates.indexOf(rate);assert.ok(index>=0);
			const direction=index===rates.length-1?'ArrowUp':'ArrowDown',next=rates[index+(direction==='ArrowUp'?-1:1)];
			await click(191,227);await page.key(direction);await page.key('Enter');
			const changedRate=await poll('wasm persisted refresh-rate',()=>query('refresh-rate'),r=>r.code===0&&r.stdout.trim()===next,10000);
			// Each browser uses a fresh private profile; no restore is required.
			await click(238,332);
			await poll('wasm settings closed',()=>visibleClient(page,'Task Manager Settings'),v=>!v,5000);
			assert.ok((await state(page))?.wasm,'parent remains open after nested loop returns');
			await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-settings-change.json'),JSON.stringify({legend:changed,refresh:changedRate,closed:true},null,2)+'\n');
		}
		if(dialog&&mode==='candidate'&&process.env.TASKMANAGER_SETTINGS_CHANGE==='1'){
			const checkbox=()=>page.eval(`(()=>{const el=[...document.querySelectorAll('.vo-window [role=checkbox]')].find(e=>e.textContent.trim()==='Show legend'&&e.getClientRects().length);if(!el)return null;const r=el.getBoundingClientRect();return {checked:el.getAttribute('aria-checked')==='true',x:r.x+r.width/2,y:r.y+r.height/2};})()`);
			const old=await checkbox();assert.ok(old,'Show legend checkbox');
			await page.click(old.x,old.y);
			const expected=String(!old.checked);
			const saved=await poll('persisted show-legend',()=>call(`s=>s.xfconfQuery(['-c','xfce4-taskmanager','-p','/interface/show-legend'])`),r=>r.code===0&&r.stdout.trim()===expected,10000);
			const current=await checkbox();assert.equal(current.checked,!old.checked);
			await page.click(current.x,current.y);
			await poll('restored show-legend',()=>call(`s=>s.xfconfQuery(['-c','xfce4-taskmanager','-p','/interface/show-legend'])`),r=>r.code===0&&r.stdout.trim()===String(old.checked),10000);
			const select=await page.eval(`(()=>{const el=[...document.querySelectorAll('.vo-window select')].find(e=>e.getClientRects().length);if(!el)return null;const r=el.getBoundingClientRect();return {value:el.value,x:r.x+r.width/2,y:r.y+r.height/2};})()`);
			assert.ok(select,'refresh-rate select');
			const rates=['500','750','1000','2000','5000','10000'];
			const index=rates.indexOf(select.value),direction=index===rates.length-1?'ArrowUp':'ArrowDown',next=rates[index+(direction==='ArrowUp'?-1:1)];
			if(engine==='firefox'){
				// Firefox's native select popup is outside the BiDi content context.
				// Tab from the preceding checkbox instead, then use the closed select.
				const prior=await page.eval(`(()=>{const el=[...document.querySelectorAll('.vo-window [role=checkbox]')].find(e=>e.textContent.trim()==='Show values with more precision'&&e.getClientRects().length);if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
				assert.ok(prior,'preceding precision checkbox');
				await page.click(prior.x,prior.y);await page.click(prior.x,prior.y);await page.key('Tab');
				assert.equal(await page.eval('document.activeElement?.tagName'),'SELECT','trusted Tab focuses rate selector');
				await page.key(direction);
			}else{await page.click(select.x,select.y);await page.key(direction);await page.key('Enter');}
			const rate=await poll('persisted refresh-rate',()=>call(`s=>s.xfconfQuery(['-c','xfce4-taskmanager','-p','/interface/refresh-rate'])`),r=>r.code===0&&r.stdout.trim()===next,10000);
			const close=await page.eval(`(()=>{const el=[...document.querySelectorAll('.vo-window .g-button')].find(e=>e.textContent.trim()==='Close'&&e.getClientRects().length);if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
			assert.ok(close,'settings Close button');
			await page.click(close.x,close.y);
			await poll('native settings closed',()=>visibleClient(page,'Task Manager Settings'),v=>!v,5000);
			assert.ok((await state(page))?.native,'native parent stays open');
			await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-settings-change.json'),JSON.stringify({legend:saved,refresh:rate,closed:true},null,2)+'\n');
		}
		console.log('settings',mode,engine,dpr,JSON.stringify({point,before,focused,after,dialog}));
	}
	if(process.env.TASKMANAGER_EXTENDED_PROC==='1'){
		const terminal=await page.eval('window.vibeosApps.list().find(a=>a.exec?.split(/\\s+/)[0]==="xfce4-terminal")');
		assert.ok(terminal,'real terminal app registry entry');
		assert.ok(await page.eval('window.vibeosApps.launch('+JSON.stringify(terminal.id)+')'),'launch real terminal');
		assert.ok(await page.eval('window.vibeosApps.open("settings")'),'launch HTML Settings app');
		const live=await poll('dsh and HTML process identity',()=>call(`async s=>{
			const k=s.kernel,decoder=new TextDecoder(),rows=[];
			for(const id of await k.readProc('list','/proc')){
				if(!/^\\d+$/.test(id))continue;
				try{
					const read=async name=>decoder.decode(await k.readProc('read','/proc/'+id+'/'+name));
					const status=await read('status'),cmdline=await read('cmdline'),comm=(await read('comm')).trim();
					rows.push({pid:Number(id),comm,cmdline,runtime:/^VibeosRuntime:[ \\t]*(js|wasm)[ \\t]*$/m.exec(status)?.[1]??null});
				}catch{}
			}
			return rows;
		}`),rows=>Array.isArray(rows)&&rows.some(p=>p.comm==='dsh')&&rows.some(p=>p.comm==='settings'),20000);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-extended-proc.json'),JSON.stringify(live,null,2)+'\n');
		assert.equal(live.find(p=>p.comm==='dsh')?.runtime,'js');
		assert.equal(live.find(p=>p.comm==='settings')?.runtime,'js');
		assert.equal(live.find(p=>p.comm==='xfce4-panel')?.runtime,'wasm');
		const ps=await call(`s=>s.run(['ps','-o','pid,args'])`);
		const pgrep=await call(`s=>s.run(['pgrep','xfce4-panel'])`);
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-process-tools.json'),JSON.stringify({ps,pgrep},null,2)+'\n');
		assert.equal(ps.code,0);assert.match(ps.stdout,/xfce4-panel/);assert.doesNotMatch(ps.stdout,/ \((JS|WASM)\)/);
		assert.equal(pgrep.code,0);assert.ok(pgrep.stdout.split(/\s+/).includes(String(live.find(p=>p.comm==='xfce4-panel').pid)));
	}
	if(secondary)await captureSecondary(page,engine,dpr,settled);
}
if(mode==='compare'){
	const report=[];
	for(const {engine,dpr} of matrix){
		for(const label of (secondary?['main','context-menu','kill-confirmation','settings']:['main'])){
		const name=engine+'-'+dpr+'x-'+label;
		try {
			const a=decodePng(await readFile(join(out,'reference-'+name+'.png'))),b=decodePng(await readFile(join(out,'candidate-'+name+'.png')));
			const result=compareExact(a,b);await writeFile(join(out,name+'-diff.png'),encodePng(result.image));
			report.push({engine,dpr,label,...result.report});
		}catch(error){report.push({engine,dpr,label,error:String(error)});}
		}
	}
	await writeFile(join(out,'comparison.json'),JSON.stringify(report,null,2)+'\n');
	console.log(JSON.stringify(report));assert.ok(report.every(r=>r.identical),'Exact RGBA gate failed');
}else{
	try{
		for(const {engine,dpr} of matrix){
			const browser=await (engine==='chromium'?chromium:firefox)(await port());
			try{await collect(browser,engine,dpr);}
			catch(error){
				const failure={engine,dpr,error:String(error.stack??error),console:browser.page.console??[],exceptions:browser.page.errors??[]};
				console.error(JSON.stringify(failure));
				await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-error.json'),JSON.stringify(failure,null,2)+'\n');
				try{await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-error.png'),await browser.page.screenshot());}catch{}
				process.exitCode=1;
			}finally{await browser.close();}
		}
	}finally{server.close();}
}
