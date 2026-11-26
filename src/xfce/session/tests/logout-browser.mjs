// Real-session pixel gate. The old isolated widget test is
// logout-widget-browser.mjs and is NOT a parity reference.
// Run under slot browser, one browser at a time:
// node src/xfce/session/tests/logout-browser.mjs chromium 1
// Set SESSION_NATIVE_URL to a full, staged integrated vibeOS build.
// Optionally set SESSION_WASM_URL to the same full build with the native
// session switch disabled; otherwise serve the frozen production reference ref-aefc3ef.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { launchBrowser, openPage, pause, decodePng } from '../../../../tooling/cdp-browser.mjs';
import { cropPng, encodePng, compareRgba } from './exact-rgba.mjs';

const kind = process.argv[2] ?? 'chromium';
const dpr = Number(process.argv[3] ?? 1);
assert.ok(['chromium','firefox'].includes(kind));
assert.ok([1,2].includes(dpr));
const port = Number(process.env.SESSION_CDP_PORT ?? 9562);
assert.ok(port > 1024 && port !== 9357 && port !== 4321);
const out = resolve(process.env.SESSION_EVIDENCE_DIR??'.parity/session-evidence');
await mkdir(out,{recursive:true});
const name = kind+'-'+dpr+'x';
const root = resolve(process.env.SESSION_WASM_ORACLE ?? '/home/dev/src/vibeos/.parity/ref-aefc3ef');
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.json':'application/json','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf'};
const server = createServer((req,res)=>{
	const path = resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
	let file=path===root?join(root,'index.html'):path;
	try{if(statSync(file).isDirectory())file=join(file,'index.html');}catch{}
	try {
		if (!file.startsWith(root+'/') || !statSync(file).isFile()) throw Error();
		res.writeHead(200,{'Content-Type':mime[extname(file)]??'application/octet-stream','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'credentialless','Cache-Control':'no-store'});
		createReadStream(file).pipe(res);
	} catch { res.writeHead(404).end(); }
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const defaultWasmUrl = 'http://127.0.0.1:'+server.address().port+'/?native-session=0';
const wasmUrl = process.env.SESSION_WASM_URL ?? defaultWasmUrl;
const nativeUrl = process.env.SESSION_NATIVE_URL;
const width=1280,height=800;
const eventually = async (fn,label,timeout=120000) => {
	let last;
	for (const end=Date.now()+timeout;Date.now()<end;await pause(200)) {
		try { last=await fn(); if(last)return last; } catch(e) {last=String(e);}
	}
	throw Error('timeout '+label+': '+JSON.stringify(last));
};
async function firefox() {
	const {focusFirefoxWindow, focusFirefoxContent} = await import('../../../../tooling/firefox-x11-focus.mjs');
	const profile = await mkdtemp(join(out,'firefox-profile-'));
	const child = spawn(process.env.VIBEOS_FIREFOX??'firefox',['--no-remote','--profile',profile,'--remote-debugging-port',String(port),'about:blank'],{stdio:'ignore'});
	let socket;
	try {
		for(let i=0;i<200;i++){
			try {
				socket=new WebSocket('ws://127.0.0.1:'+port+'/session');
				await new Promise((ok,fail)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',fail,{once:true});});
				break;
			} catch {socket=null;await pause(150);}
		}
		assert.ok(socket,'Firefox BiDi connection');
		let id=0;
		const pending=new Map();
		socket.addEventListener('message',({data})=>{
			const m=JSON.parse(data),p=pending.get(m.id);
			if(!p)return;
			pending.delete(m.id);clearTimeout(p.timer);
			if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);
		});
		const send=(method,params={})=>new Promise((resolve,reject)=>{
			const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});
			socket.send(JSON.stringify({id:n,method,params}));
		});
		await send('session.new',{capabilities:{alwaysMatch:{}}});
		await focusFirefoxWindow(child.pid);
		const {contexts}=await send('browsingContext.getTree');
		const context=contexts[0].context;
		await send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});
		return {
			async eval(expression){
				const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});
				if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);
			},
			async goto(url){
				await send('browsingContext.navigate',{context,url,wait:'interactive'});
				await send('browsingContext.activate',{context});
				await focusFirefoxWindow(child.pid);
				await focusFirefoxContent(expression=>this.eval(expression));
				assert.equal(await this.eval('document.hasFocus()'),true);
				await send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});
			},
			async keyA(){await send('input.performActions',{context,actions:[{type:'key',id:'logout-key',actions:[{type:'keyDown',value:'a'},{type:'keyUp',value:'a'}]}]});},
			async escape(){await send('input.performActions',{context,actions:[{type:'key',id:'logout-key',actions:[{type:'keyDown',value:'\uE00C'},{type:'keyUp',value:'\uE00C'}]}]});},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'logout-pointer',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),origin:'viewport',duration:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
			async capture(file){await send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});await writeFile(file,Buffer.from(data,'base64'));},
			async close(){try{await send('session.end');}catch{}socket.close();child.kill('SIGTERM');await pause(1000);await rm(profile,{recursive:true,force:true});},
		};
	}catch(e){socket?.close();child.kill('SIGTERM');await pause(500);await rm(profile,{recursive:true,force:true});throw e;}
}
async function browserPage() {
	if(kind==='firefox')return firefox();
	const browser=await launchBrowser(port,'logout-parity');
	try {
		const p=await openPage(browser.endpoint,{width,height});
		await p.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
		await p.send('Page.bringToFront');
		return {...p,capture:file=>p.screenshot(file),
			async keyA(){await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65});},
			async escape(){await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});},
			async click(x,y){await p.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await p.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await p.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});},
			async close(){try{await p.close();}finally{await browser.close();}}};
	} catch(e) {await browser.close();throw e;}
}
const getSession='(document.querySelector("iframe.vo-native-session-frame")?.contentWindow ?? window)';
const call = js => '(async()=>{const w='+getSession+';const s=w.vibeosSession;return await ('+js+')(s,w)})()';
const topList = call('(s,w)=>JSON.parse(w.vibeosDaemon.UTF8ToString(w.vibeosDaemon._broadway_wasm_toplevels_json()))');
const visible = ts=>ts.filter(t=>t.visible&&t.width>100&&t.height>60);
async function capture(url,mode) {
	const p=await browserPage();
	const full=join(out,name+'-'+mode+'-viewport.png');
	const meta=join(out,name+'-'+mode+'.json');
	try {
		await p.goto(url);
		if(kind==='chromium')await p.send('Page.bringToFront');
		await eventually(()=>p.eval('document.hasFocus()'),'real browser content focus',10000);
		// A production page has a welcome screen and hidden session iframe.
		await eventually(()=>p.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true" || !!window.vibeosSession'),'desktop or standalone session');
		await p.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		await eventually(()=>p.eval(call('(s)=>s&&Promise.race([s.ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),250))])')),'actual session ready');
		assert.equal(await p.eval('devicePixelRatio'),dpr);
		if(await p.eval('!!document.querySelector("#vibeos-root")'))
			await eventually(()=>p.eval('window.vibeosNativeShell?.state()==="native"'),'production native shell ready');
		if(mode==='wasm') {
			const pid=await p.eval(call('(s)=>s.spawn(["xfce4-session"],{env:{XFSM_VERBOSE:"1"}}).pid'));
			console.log(name,'real wasm manager PID',pid);
			await eventually(()=>p.eval(call('(s)=>s.processes().some(p=>p.name==="xfce4-session")')),'wasm manager process');
			await eventually(()=>p.eval(call('async s=>{try{return String(await s.fs("text","/home/user/.xfce4-session.verbose-log")).includes("state is now XFSM_MANAGER_IDLE");}catch{return false;}}')),'wasm manager IDLE');
			// Wait for the actual daemon's D-Bus service, using the actual
			// logout command (it returns failure until the name is owned).
			// Do not replace the D-Bus service or inject a test client.
		}
		if(mode==='native'){
			assert.ok(await p.eval(call('s=>s.services.nativePorts?.some(p=>p.id==="session") && s.replacesNative("xfce4-session-logout")')), 'actual native session port not active');
			const managers=await p.eval(call('s=>s.processes().filter(p=>p.name==="xfce4-session")'));
			assert.equal(managers.length,1,'exactly one real session manager PID');
			assert.equal(managers[0].runtime,'js');
			const status=await p.eval(call(`s=>s.run(["busybox","cat","/proc/${managers[0].pid}/status"])`));
			console.log(name,"guest procfs",JSON.stringify(status));
			assert.equal(status.code,0);
			assert.match(status.stdout,/VibeosRuntime:\s*js/);
		}
		const before=mode==='wasm'?await p.eval(topList):[];
		const result=await eventually(async()=>{
			const r=await p.eval(call('s=>s.run(["xfce4-session-logout"])'));
			if(r.code!==0)return false;
			return r;
		},mode+' logout command succeeds',60000);
		console.log(name,mode,'logout command',JSON.stringify(result));
		if(mode==='native')assert.equal(await p.eval(call('s=>s.processes().filter(p=>p.name==="xfce4-session"&&p.runtime==="wasm").length')),0,'wasm session manager still running');
		let rect, stable='', since=0;
		await eventually(async()=>{
			let r;
			if(mode==='wasm'){
				const ts=visible(await p.eval(topList));
				const candidates=ts.filter(t=>!before.some(b=>b.id===t.id&&b.visible));
				// GTK_WINDOW_POPUP is override-redirect and has no app_id in
				// the Broadway registry. It is the newly mapped modal,
				// focused temporary toplevel, not the CLI's error window.
				const t=candidates.find(t=>t.temp&&t.modal&&t.focused&&t.width>200&&t.height>100);
				if(t)r=await p.eval(call(`(s,w)=>{const c=[...document.querySelectorAll('canvas'),...w.document.querySelectorAll('canvas')].find(c=>c.surface?.id===${t.id});const b=c?.getBoundingClientRect();if(!b)return null;const f=c.ownerDocument===document?null:w.frameElement?.getBoundingClientRect();return {x:b.x+(f?.x??0),y:b.y+(f?.y??0),width:b.width,height:b.height,id:${t.id}};}`));
			}else{
				r=await p.eval(`(()=>{const e=[...document.querySelectorAll('.xfsm-logout-dialog')].find(e=>e.getClientRects().length&&!e.hidden);if(!e)return null;const b=e.getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height};})()`);
			}
			if(!r||!r.width||!r.height)return false;
			const key=JSON.stringify(r);
			if(key!==stable){stable=key;since=Date.now();return false;}
			if(Date.now()-since<1000)return false;
			rect=r;return true;
		},mode+' real logout dialog stable',60000);
		if(mode==='native'){
			const content=await p.eval(`(()=>{const e=document.querySelector('.xfsm-logout-dialog');return {text:e.innerText,mode:!!e.querySelector('.xfsm-logout-error-label'),buttons:[...e.querySelectorAll('button')].map(b=>({text:b.innerText,rect:[b.offsetLeft,b.offsetTop,b.offsetWidth,b.offsetHeight]}))};})()`);
			console.log(name,'native content',JSON.stringify(content));
			assert.equal(content.mode,false,'inactive error mode is mounted');
			assert.ok(!content.text.includes('An error occurred'),'unexpected error label');
		}
		await p.capture(full);
		// Save exact physical-pixel bounds of the rendered window. No
		// scaling, theme normalization, masking or tolerance is used.
		const bounds={x:Math.floor(rect.x*dpr),y:Math.floor(rect.y*dpr),
			width:Math.ceil((rect.x+rect.width)*dpr)-Math.floor(rect.x*dpr),
			height:Math.ceil((rect.y+rect.height)*dpr)-Math.floor(rect.y*dpr)};
		const evidence={url,reference:mode==='wasm'?root:undefined,mode,kind,dpr,rect,bounds,processes:await p.eval(call('s=>s.processes()'))};
		await writeFile(meta,JSON.stringify(evidence,null,2)+'\n');
		const png=await readFile(full);
		const screenshot=decodePng(png);
		assert.deepEqual([screenshot.width,screenshot.height],[width*dpr,height*dpr],mode+' screenshot viewport');
		assert.deepEqual(await p.eval('[innerWidth,innerHeight,devicePixelRatio]'),[width,height,dpr],mode+' actual viewport');
		const crop=cropPng(png,bounds);
		await writeFile(join(out,name+'-'+mode+'.png'),encodePng(crop));
		console.log(name,mode,'window',JSON.stringify(bounds));
		if(process.env.SESSION_SCREENSHOT_PROBE==='1'){
			const thumbs=()=>p.eval(call(`async s=>{
				const root='/home/user/.cache/sessions';
				const walk=async (path,depth)=>{
					if(!depth)return [];
					let entries;try{entries=await s.fs('list',path);}catch{return [];}
					const result=[];
					for(const entry of entries){
						const name=typeof entry==='string'?entry:entry.name;
						const child=path+'/'+name;
						if(name.endsWith('.png')){try{result.push({path:child,bytes:Array.from(await s.fs('read',child))});}catch{}}
						else if(name.startsWith('thumbs-'))result.push(...await walk(child,depth-1));
					}
					return result;
				};
				return {files:await walk(root,3),root:await s.fs('list',root).catch(()=>[])};
			}`));
			const initial=await thumbs();
			let grabChecks;
			const checkGrab=async()=>{
				const checks=await p.eval(`(async()=>{
					const dialog=document.querySelector('.xfsm-logout-dialog'),root=dialog?.closest('[data-native-port="session"]');
					if(!root)throw Error('logout view absent');
					const describe=e=>e?{tag:e.tagName,id:e.id,cls:String(e.className),text:e.textContent?.slice(0,40)}:null;
					const focused=root.contains(document.activeElement),initial=describe(document.activeElement),events=[];
					const focusEvent=e=>events.push({type:e.type,target:describe(e.target),active:describe(document.activeElement)});
					for(const event of ['focusin','focusout'])window.addEventListener(event,focusEvent,true);
					const desktop=document.querySelector('#vibeos-root');
					desktop?.focus();
					const immediate=describe(document.activeElement);
					await new Promise(r=>requestAnimationFrame(r));
					const guarded=root.contains(document.activeElement),afterFrame=describe(document.activeElement);
					for(const event of ['focusin','focusout'])window.removeEventListener(event,focusEvent,true);
					let pickerError;try{await window.vibeosGtkWm.pickWindow(AbortSignal.timeout(200));}catch(e){pickerError=String(e)}
					return {focused,guarded,initial,immediate,afterFrame,events,documentFocused:document.hasFocus(),pickerError,hiddenProbeAbsent:!document.querySelector('[data-wm-mount="session-logout-keyboard-probe"]')};
				})()`);
				// If a programmatic focus attempt escaped, keep that failure
				// visible. Test whether real key delivery is still confined;
				// a harmless trusted key must restore focus, not cancel.
				if(!checks.guarded){
					await p.keyA();
					checks.keyRestored=await p.eval("document.querySelector('[data-native-port=\"session\"]')?.contains(document.activeElement)");
				}
				return checks;
			};
			if(mode==='native'){
				grabChecks=await checkGrab();
				console.log(name,'mapped grab',JSON.stringify(grabChecks));
				assert.equal(grabChecks.focused,true);
				assert.match(grabChecks.pickerError??'',/Keyboard grab already active/);
				assert.equal(grabChecks.hiddenProbeAbsent,true);
				assert.ok(grabChecks.guarded||grabChecks.keyRestored,'keyboard delivery remains confined');
			}
			const duplicate=await p.eval(call('s=>s.run(["xfce4-session-logout"])'));
			assert.equal(duplicate.code,0,'duplicate request still receives successful D-Bus reply');
			if(mode==='native')assert.equal(await p.eval("document.querySelectorAll('.xfsm-logout-dialog').length"),1);
			else assert.equal((await p.eval(topList)).filter(t=>t.temp&&t.modal&&t.visible&&t.width>200&&t.height>100).length,1);
			await p.escape();
			const hidden=()=>mode==='wasm'?p.eval(topList).then(ts=>!ts.some(t=>t.id===rect.id&&t.visible)):p.eval("!document.querySelector('.xfsm-logout-dialog')?.getClientRects().length");
			await eventually(hidden,'cancel hides popup');
			if(mode==='native'){
				// The public window picker shares the same exclusive WM grab.
				// A successful mount and cancellation proves the logout token was released.
				grabChecks.released=await p.eval(`(async()=>{const controller=new AbortController();const pick=window.vibeosGtkWm.pickWindow(controller.signal);const mounted=!!document.querySelector('.vo-window-picker');controller.abort();return mounted&&(await pick)===null})()`);
				assert.equal(grabChecks.released,true,'picker can grab after logout cancel');
			}
			const cancelled=await thumbs();
			const reopen=await p.eval(call('s=>s.run(["xfce4-session-logout"])'));
			assert.equal(reopen.code,0);
			let next;
			const nextRect=await eventually(async()=>{
				if(mode==='native')return p.eval(`(()=>{const e=[...document.querySelectorAll('.xfsm-logout-dialog button')].find(e=>e.innerText==='Log Out');if(!e||!e.getClientRects().length)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()`);
				next=visible(await p.eval(topList)).find(t=>t.temp&&t.modal&&t.focused&&t.width>200&&t.height>100);
				if(!next)return false;
				return p.eval(call(`(s,w)=>{const c=[...document.querySelectorAll('canvas'),...w.document.querySelectorAll('canvas')].find(c=>c.surface?.id===${next.id});const b=c?.getBoundingClientRect();if(!b)return null;const f=c.ownerDocument===document?null:w.frameElement?.getBoundingClientRect();return {x:b.x+(f?.x??0),y:b.y+(f?.y??0),width:b.width,height:b.height};}`));
			},'reopened popup');
			assert.ok(nextRect);
			// Real trusted pointer click on the first homogeneous button.
			const x=nextRect.x+nextRect.width/(mode==='native'?2:6),y=nextRect.y+nextRect.height/2;
			if(mode==='native'){
				grabChecks.reopened=await checkGrab();
				assert.match(grabChecks.reopened.pickerError??'',/Keyboard grab already active/);
			}
			await p.click(x,y);
			await eventually(()=>mode==='wasm'?p.eval(topList).then(ts=>!ts.some(t=>t.id===next.id&&t.visible)):hidden(),'confirm hides popup');
			const confirmed=await eventually(async()=>{const r=await thumbs();return r.files.length?r:false;},'thumbnail written',25000);
			assert.equal(initial.files.length,0);
			assert.equal(cancelled.files.length,0);
			assert.equal(confirmed.files.length,1);
			assert.equal(confirmed.files[0].path,'/home/user/.cache/sessions/thumbs-Broadway/Default.png');
			const hash=createHash('sha256').update(Buffer.from(confirmed.files[0].bytes)).digest('hex');
			if(dpr===1)assert.equal(hash,'59046badb8fbef6808ca1dc9160d776f30e8dc9917571f69e4656752f1c4b861');
			console.log(name,mode,'thumbnail exact',hash);
			const summary={initial,cancelled,confirmed,hash,duplicate,grabChecks,processes:await p.eval(call('s=>s.processes()'))};
			if(mode==='native'){
				const lines=await p.eval(call('s=>s.lines'));
				assert.ok(!lines.some(l=>l.includes('Failed to grab the keyboard for logout window')||l.includes('Native logout requires keyboard grab host')),'unexpected real grab failure warning');
				console.log(name,'grab lifecycle',JSON.stringify(grabChecks),'focus guard exact',grabChecks.guarded&&grabChecks.reopened.guarded);
			}
			await writeFile(join(out,name+'-'+mode+'-logout-thumbs.json'),JSON.stringify(summary,null,2));
			for(const [i,file] of confirmed.files.entries())await writeFile(join(out,name+'-'+mode+'-logout-thumb-'+i+'.png'),Buffer.from(file.bytes));
			console.log('THUMBS',JSON.stringify({initial:initial.files.map(f=>f.path),cancelled:cancelled.files.map(f=>f.path),confirmed:confirmed.files.map(f=>[f.path,f.bytes.length]),root:confirmed.root}));
		}
		return {full,bounds};
	} finally {
		await writeFile(join(out,name+'-'+mode+'-log.json'),JSON.stringify(await p.eval(call('(s,w)=>({lines:s?.lines,gtk:w.vibeosGtkLog})')).catch(e=>({error:String(e)})),null,2));
		await p.close();
	}
}
async function compare(a,b) {
	const geometryExact=JSON.stringify(a.bounds)===JSON.stringify(b.bounds);
	const x=Math.min(a.bounds.x,b.bounds.x),y=Math.min(a.bounds.y,b.bounds.y);
	const bounds={x,y,width:Math.max(a.bounds.x+a.bounds.width,b.bounds.x+b.bounds.width)-x,height:Math.max(a.bounds.y+a.bounds.height,b.bounds.y+b.bounds.height)-y};
	// Use the same absolute physical-pixel region in both viewport captures,
	// never translate either window to make a misplaced candidate look exact.
	const A=cropPng(await readFile(a.full),bounds);
	const B=cropPng(await readFile(b.full),bounds);
	const {result,diff}=compareRgba(A,B);
	const report={...result,referenceBounds:a.bounds,candidateBounds:b.bounds,geometryExact,comparisonBounds:bounds,exact:result.exact&&geometryExact};
	await writeFile(join(out,name+'-diff.png'),encodePng(diff));
	await writeFile(join(out,name+'-diff.json'),JSON.stringify(report,null,2)+'\n');
	console.log(name,report.exact?'1 of 1 windows exact':'0 of 1 windows exact',report.pixelsDiffer+' pixels differ',JSON.stringify(report));
	if(process.env.SESSION_SCREENSHOT_PROBE==='1'){
		const reference=JSON.parse(await readFile(join(out,name+'-wasm-logout-thumbs.json'),'utf8'));
		const native=JSON.parse(await readFile(join(out,name+'-native-logout-thumbs.json'),'utf8'));
		assert.equal(native.hash,reference.hash,'exact guest thumbnail PNG');
		assert.ok(native.grabChecks.guarded&&native.grabChecks.reopened.guarded,'actual WM focus guard failed');
	}
	assert.ok(report.exact,'exact RGBA gate failed');
}
try{
	const a=process.env.SESSION_REUSE_REFERENCE==='1' ? await (async()=>{
		const full=join(out,name+'-wasm-viewport.png');
		const metadata=JSON.parse(await readFile(join(out,name+'-wasm.json'),'utf8'));
		assert.equal(metadata.reference,root);
		assert.equal(metadata.kind,kind);
		assert.equal(metadata.dpr,dpr);
		const png=decodePng(await readFile(full));assert.deepEqual([png.width,png.height],[width*dpr,height*dpr]);
		return {full,bounds:metadata.bounds};
	})() : await capture(wasmUrl,'wasm');
	if(!nativeUrl){console.log(name,'REFERENCE CAPTURED; native integration unavailable; 0 comparisons performed');}
	else {const b=await capture(nativeUrl,'native');await compare(a,b);}
}finally{server.close();}
