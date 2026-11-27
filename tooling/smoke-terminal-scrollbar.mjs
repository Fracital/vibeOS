// Actual terminal launch through the Applications menu. Never swap a canvas,
// call spawn directly, inject terminal output, or force focus with DOM events.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {launchBrowser,openPage,decodePng,pause} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';
const engine=process.env.ENGINE||'chromium',scale=Number(process.env.SCALE||1);
const tag=engine+'-'+scale,mode=process.env.TERMINAL_MODE||'reference';
assert.ok(['reference','candidate'].includes(mode));
const root=resolve(process.env.TERMINAL_ROOT||(mode==='reference'?'/home/dev/src/vibeos/.parity/ref-aefc3ef':'dist'));
const out=resolve(process.env.TERMINAL_OUT||'.parity/terminal-registered');mkdirSync(out,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
const server=createServer((req,res)=>{
	let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
	if(!file.startsWith(root+'/')&&file!==root){res.writeHead(403).end();return;}
	if(existsSync(file)&&statSync(file).isDirectory())file+='/index.html';
	if(!existsSync(file)){res.writeHead(404).end();return;}
	const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf'};
	res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Type':types[extname(file)]||'application/octet-stream'});createReadStream(file).pipe(res);
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const makePort=async()=>{const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const n=s.address().port;await new Promise(r=>s.close(r));return n;};
const result={tag,mode,steps:[],launch:'Applications > Terminal Emulator'};
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
let tab,ff,chrome,phase='boot';
const session=body=>tab.eval(`(async()=>{const w=${frame},s=w?.vibeosSession;if(!s)return null;${body}})()`);
const wait=async(fn,label,ms=20000)=>{let last;const until=Date.now()+ms;while(Date.now()<until){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await pause(100);}throw Error(label+': '+JSON.stringify(last));};
const rect=()=>tab.eval(`(()=>{const e=document.querySelector('.vo-window[data-app-id="native-terminal"]');if(!e)return null;const r=e.getBoundingClientRect(),holder=e.querySelector('.vo-gtk-holder')??e.querySelector('.vo-window-content'),h=holder?.getBoundingClientRect(),c=e.querySelector('[data-native-port="terminal"] canvas.g-drawingarea')??e.querySelector('canvas'),g=c?.getBoundingClientRect(),a=document.activeElement;if(!h||!g)return null;return {x:r.x,y:r.y,w:r.width,h:r.height,cx:h.x,cy:h.y,cw:h.width,ch:h.height,gx:g.x,gy:g.y,gw:g.width,gh:g.height,bw:c.width,bh:c.height,dpr:devicePixelRatio,active:e.classList.contains('vo-active'),focus:document.hasFocus(),owner:e.contains(a),element:a?.className,registered:!!e.querySelector('[data-native-port="terminal"]')};})()`);
const ptys=()=>session('return [...s.kernel.ptys.values()].map(p=>({index:p.index,fg:p.fg,winsize:p.winsize,transcript:s.kernel.transcriptText(p.transcript)}));');
const key=async(k,mods=0)=>{await tab.key(k,mods||(/^[A-Z]$/.test(k)?8:0));await pause(45);};
const type=async(s)=>{for(const c of s)await key(c);};
const shot=async()=>ff?Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context})).data,'base64'):await tab.screenshot();
const crop=(png,x,y,w,h)=>{x=Math.round(x*scale);y=Math.round(y*scale);w=Math.round(w*scale);h=Math.round(h*scale);assert.ok(x>=0&&y>=0&&x+w<=png.width&&y+h<=png.height);const data=Buffer.alloc(w*h*4);for(let j=0;j<h;j++)png.data.copy(data,j*w*4,((y+j)*png.width+x)*4,((y+j)*png.width+x+w)*4);return {w,h,data};};
const save=async(name)=>{
	let previous,done;
	for(let i=0;i<25;i++){
		const r=await rect(),b=await shot(),png=decodePng(b);
		assert.deepEqual([png.width,png.height],[1280*scale,850*scale]);assert.equal(r.dpr,scale);
		const rawData=await tab.eval(`(document.querySelector('.vo-window[data-app-id="native-terminal"] [data-native-port="terminal"] canvas.g-drawingarea')??document.querySelector('.vo-window[data-app-id="native-terminal"] canvas')).toDataURL('image/png')`);
		const raw=decodePng(Buffer.from(rawData.split(',')[1],'base64'));
		const current={r,b,frame:crop(png,r.x,r.y,r.w,r.h),client:crop(png,r.cx,r.cy,r.cw,r.ch),raw:{w:raw.width,h:raw.height,data:raw.data}};
		const animations=await tab.eval(`document.getAnimations().length+(${frame})?.document.getAnimations().length`);
		if(animations===0&&r.active&&r.focus&&r.owner&&previous&&current.frame.data.equals(previous.frame.data)&&current.raw.data.equals(previous.raw.data)){done=current;break;}
		previous=current;await pause(160);
	}
	assert.ok(done,'two identical settled frame and raw buffers');
	const prefix=resolve(out,tag+'-'+mode+'-'+name);
	writeFileSync(prefix+'.png',done.b);
	const layers={};
	for(const l of ['frame','client','raw']){
		const p=done[l];writeFileSync(prefix+'-'+l+'.rgba.gz',gzipSync(p.data));layers[l]={w:p.w,h:p.h,sha:sha(p.data)};
	}
	const widgets=mode==='candidate'?await tab.eval(`[...document.querySelectorAll('.vo-window[data-app-id="native-terminal"] .vo-window-content, .vo-window[data-app-id="native-terminal"] [data-native-port], .vo-window[data-app-id="native-terminal"] [data-vgtk], .vo-window[data-app-id="native-terminal"] .g-contents, .vo-window[data-app-id="native-terminal"] .g-trough, .vo-window[data-app-id="native-terminal"] .g-slider')].filter(e=>!e.closest('.g-menu')).map(e=>{const c=getComputedStyle(e);return {class:e.className,rect:e.getBoundingClientRect().toJSON(),client:[e.clientWidth,e.clientHeight],scroll:[e.scrollWidth,e.scrollHeight],style:e.getAttribute('style'),overflow:c.overflow,box:c.boxSizing,padding:c.padding,border:c.borderWidth,margin:c.margin,flex:c.flex};})`):undefined;
	const state={name,rect:done.r,widgets,rawLayer:mode==='reference'?'whole-client':'vte-grid',...layers,ptys:await ptys()};
	result.steps.push(state);return state;
};
try{
	if(engine==='chromium'){
		chrome=await launchBrowser(await makePort(),'terminal-registered');tab=await openPage(chrome.endpoint,{width:1280,height:850});
		await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:850,deviceScaleFactor:scale,mobile:false});
		tab.key=async(name,mods=0)=>{const code=name==='-'?'Minus':name==='/'?'Slash':name==='Enter'?'Enter':name===' '?'Space':/^[a-z]$/i.test(name)?'Key'+name.toUpperCase():/^\d$/.test(name)?'Digit'+name:'Unidentified';const n=name==='-'?189:name==='/'?191:name==='Enter'?13:name===' '?32:name.toUpperCase().charCodeAt(0);await tab.send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods,...(name.length===1?{text:name,unmodifiedText:name}:{})});await tab.send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n,modifiers:mods});};
		tab.drag=async(x,y,dx,dy)=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});for(let i=1;i<=10;i++)await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+dx*i/10,y:y+dy*i/10,button:'left',buttons:1});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+dx,y:y+dy,button:'left',buttons:0,clickCount:1});};
	}else{
		process.env.VIBEOS_FIREFOX_HEADED='1';ff=await startFirefox({port:await makePort(),width:1280,height:850});
		tab={eval:ff.evaluate,key:ff.key,click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},goto:url=>ff.send('browsingContext.navigate',{context:ff.context,url,wait:'complete'}),drag:async(x,y,dx,dy)=>{await ff.move(x,y);await ff.press();for(let i=1;i<=10;i++)await ff.move(x+dx*i/10,y+dy*i/10);await ff.release();}};
		await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:scale});
	}
	await tab.goto('http://127.0.0.1:'+server.address().port+(mode==='candidate'?'/?kernel=c&native-terminal=1':'/'));
	await wait(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")'),'native shell',90000);
	const welcome=await tab.eval('(()=>{const r=document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2};})()');
	if(welcome)await tab.click(welcome.x,welcome.y);
	if(ff){await ff.focusContent();await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:scale});}
	phase='normal launcher';
	await tab.click(45,13);await pause(500);
	writeFileSync(resolve(out,tag+'-'+mode+'-menu.png'),await shot());
	await tab.click(65,68);
	let r=await wait(rect,'normal terminal window',30000);
	assert.equal(r.registered,mode==='candidate','candidate must be the registered port; never silently fall back to WASM');
	result.launchConfig=await session('return s.xfconfQuery(["-c","xfce4-terminal","-l","-v"]);');
	phase='prompt';const initial=await wait(async()=>{const p=await ptys();return p?.find(q=>q.transcript.output.endsWith('$ '));},'real PTY prompt',20000);
	const index=initial.index,read=async()=>((await ptys())??[]).find(p=>p.index===index);
	await tab.click(r.x+r.w/2,r.y+12);await pause(200);
	r=await rect();await tab.click(r.gx+Math.min(25,r.gw/2),r.gy+Math.min(25,r.gh/2));await pause(200);
	await save('prompt');
	phase='scrollback output';
	const before=(await read()).transcript.output;
	// Real shell input. A series of commands short enough to avoid wrap,
	// producing more rows than the visible terminal.
	for(let i=0;i<20;i++){await type('echo '+String(i).padStart(2,'0'));await key('Enter');}
	await wait(async()=>{const p=await read();return p?.transcript.output.slice(before.length).includes('19\r\n')&&p.transcript.output.endsWith('$ ');},'real scrollback output');
	const scrollbar=()=>tab.eval(`(()=>{const e=document.querySelector('[data-native-port=terminal] [role=scrollbar][aria-orientation=vertical]:not([hidden])'),s=e?.querySelector('.g-slider'),r=s?.getBoundingClientRect(),t=e?.getBoundingClientRect(),c=document.querySelector('[data-native-port=terminal] canvas.g-drawingarea');return e&&r&&{value:Number(e.getAttribute('aria-valuenow')),min:Number(e.getAttribute('aria-valuemin')),max:Number(e.getAttribute('aria-valuemax')),slider:r.toJSON(),track:t.toJSON(),raw:c.toDataURL()};})()`);
	const bottom=await wait(async()=>{const a=await scrollbar();return a?.max>0&&a.value===a.max&&a;},'scrollbar follows output');
	const compact=a=>({...a,raw:sha(Buffer.from(a.raw))});
	result.scrollback={bottom:compact(bottom)};
	phase='thumb drag';
	await tab.drag(bottom.slider.x+bottom.slider.width/2,bottom.slider.y+bottom.slider.height/2,0,bottom.track.y+1-(bottom.slider.y+bottom.slider.height/2));
	const top=await wait(async()=>{const a=await scrollbar();return a?.value===0&&a.raw!==bottom.raw&&a;},'thumb moves to ring lower bound');
	result.scrollback.top=compact(top);
	await tab.drag(top.slider.x+top.slider.width/2,top.slider.y+top.slider.height/2,0,top.track.y+top.track.height-1-(top.slider.y+top.slider.height/2));
	const returned=await wait(async()=>{const a=await scrollbar();return a?.value===a.max&&a.raw===bottom.raw&&a;},'thumb returns to actual bottom content');
	result.scrollback={...result.scrollback,returned:compact(returned),ptyUnchanged:(await read()).index===index};
	assert.ok(result.scrollback.ptyUnchanged);
	await save('scroll-bottom');

	phase='exit';await type('exit');await key('Enter');
	await wait(()=>tab.eval('!document.querySelector(\'.vo-window[data-app-id="native-terminal"]\')'),'terminal window closes',15000);
	await wait(async()=>!(await read()),'child PTY released',15000);
	await wait(async()=>{const processes=await session('return s.processes()');return Array.isArray(processes)&&!processes.some(p=>p.pid===initial.fg||p.name==='xfce4-terminal');},'child and terminal processes released',15000);
	result.exit={ptys:await ptys(),processes:await session('return s.processes()')};result.lifecyclePass=true;result.pass=!!result.scrollback;
	if(!result.pass){result.phase='colored ls';result.error='Color ls unavailable in this shell';}
}catch(e){
	result.error=String(e);result.phase=phase;
	try{result.scrollFailure=await tab.eval(`(()=>{let e=document.querySelector('[data-native-port=terminal] [role=scrollbar][aria-orientation=vertical]:not([hidden])');return e&&{value:e.getAttribute('aria-valuenow'),max:e.getAttribute('aria-valuemax'),slider:e.querySelector('.g-slider')?.getBoundingClientRect().toJSON()};})()`);}catch{}
	try{result.diagnostic={rect:await rect(),ptys:await ptys(),lines:await session('return s.lines.slice(-40)'),console:tab?.console?.slice(-30),errors:tab?.errors};writeFileSync(resolve(out,tag+'-'+mode+'-failure.png'),await shot());}catch{}
	console.error(tag,phase,String(e));
}finally{
	writeFileSync(resolve(out,tag+'-'+mode+'.json'),JSON.stringify(result,null,2));
	if(ff)await ff.stop();else{await tab?.close();await chrome?.close();}
	server.closeAllConnections();server.close();
}
if(!result.pass)process.exitCode=1;
