// Real production session capture. No injected service, normalization or replay.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { createReadStream } from 'node:fs';
import { mkdir,mkdtemp,readFile,rm,stat,writeFile } from 'node:fs/promises';
import { resolve,join,sep,extname } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openPage,pause,chromePath } from '../../../../tooling/cdp-browser.mjs';
import { cropPng,encodePng } from '../../../vgtk/tests/pixel/diff.mjs';

const root=resolve(process.env.APPFINDER_SITE??'dist');
const out=resolve(process.env.APPFINDER_OUTPUT??'.parity/appfinder-session');
const engine=process.env.APPFINDER_BROWSER??'Chromium';
const mode=process.env.APPFINDER_MODE??'wasm';
const launch=process.env.APPFINDER_LAUNCH??'shortcut';
const details=process.env.APPFINDER_DETAILS==='1';
const cliOracle=process.env.APPFINDER_CLI_ORACLE==='1';
const headed=engine==='Firefox'&&process.env.APPFINDER_FIREFOX_HEADED==='1';
assert.ok(!cliOracle||mode==='wasm','CLI oracle requires the actual wasm executable');
assert.ok(['Chromium','Firefox'].includes(engine));
assert.ok(['wasm','native'].includes(mode));
assert.ok(['shortcut','guest'].includes(launch));
await mkdir(out,{recursive:true});
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.woff':'font/woff','.woff2':'font/woff2','.ico':'image/x-icon'};
const hash=async path=>createHash('sha256').update(await readFile(join(root,path))).digest('hex');
async function fingerprint(){
 const pointer=await readFile(join(root,'native/session.json'),'utf8').then(JSON.parse).catch(()=>({base:'native/session/'}));
 return {root,base:pointer.base,index:await hash('index.html'),manifest:await hash(join(pointer.base,'manifest.json')),programs:await hash(join(pointer.base,'programs.json')),gtkApps:await hash(join(pointer.base,'gtk-apps.wasm'))};
}
const before=await fingerprint();
console.log('production fingerprint',JSON.stringify(before));
const server=createServer(async(req,res)=>{
	res.setHeader('Cross-Origin-Opener-Policy','same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy','credentialless');
	res.setHeader('Cross-Origin-Resource-Policy','same-origin');
	res.setHeader('Cache-Control','no-store');
	try{
		const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
		let file=resolve(root,'.'+path);
		if(file!==root&&!file.startsWith(root+sep))throw Error('invalid path');
		let info=await stat(file);
		if(info.isDirectory()){file=join(file,'index.html');info=await stat(file);}
		if(!info.isFile())throw Error('not a file');
		res.setHeader('Content-Type',types[extname(file)]??'application/octet-stream');
		res.setHeader('Content-Length',info.size);
		if(req.method==='HEAD')return res.end();
		createReadStream(file).on('error',()=>res.destroy()).pipe(res);
	}catch{res.statusCode=404;res.end('not found');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port+'/?native-appfinder='+(mode==='wasm'?'0':'1');
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
const width=1280,height=800;
async function privatePort(){
	const listener=netServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
	const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
	assert.ok(port!==9357&&port!==4321);return port;
}
async function poll(label,fn,accept=Boolean,timeout=90000){
	const end=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<end);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
async function browser(dpr){
	const profile=await mkdtemp(join(out,engine+'-'));
	const port=engine==='Firefox'?await privatePort():0;
	const command=engine==='Firefox'?(process.env.FIREFOX??'firefox'):chromePath;
	const args=engine==='Firefox'?[...(headed?[]:['--headless']),'--no-remote','--profile',profile,'--remote-debugging-port',String(port),'about:blank']:
		['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--no-proxy-server','--disable-background-timer-throttling','--disable-renderer-backgrounding','--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'];
	const child=spawn(command,args,{stdio:process.env.APPFINDER_DEBUG?'inherit':'ignore'});
	let socket,page,send;
	const cleanup=async()=>{
		socket?.close();
		if(child.exitCode===null&&child.signalCode===null){
			const done=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');
			await Promise.race([done,pause(3000)]);
			if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await done;}
		}
		await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
	};
	try{
		if(engine==='Chromium'){
			const debugPort=await poll('CDP port',async()=>Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),p=>p>1024&&p!==9357&&p!==4321,45000);
			const endpoint='http://127.0.0.1:'+debugPort;
			const version=await poll('CDP version',async()=>await(await fetch(endpoint+'/json/version')).json(),r=>r?.Browser,45000);
			page=await openPage(endpoint,{width,height});
			await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
			page.key=async(key,alt=false)=>{
				const code=key==='Escape'?27:key==='F2'?113:key==='F3'?114:key==='Enter'?13:0;
				const mods=alt?1:0;
				if(alt)await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Alt',code:'AltLeft',windowsVirtualKeyCode:18,modifiers:1});
				await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code:key,windowsVirtualKeyCode:code,modifiers:mods});
				await page.send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code,modifiers:mods});
				if(alt)await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Alt',code:'AltLeft',windowsVirtualKeyCode:18,modifiers:0});
			};
			page.pointer=async(x,y,button=0)=>{
				const name=button===2?'right':'left',buttons=button===2?2:1;
				await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,button:'none',buttons:0});
				await page.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:name,buttons,clickCount:1});
				await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:name,buttons:0,clickCount:1});
			};
			const shot=page.screenshot.bind(page);page.screenshot=()=>shot();
			return {page,version:version.Browser,close:async()=>{try{await page.close();}finally{await cleanup();}}};
		}
		for(let i=0;i<180&&!socket;i++){
			try{const ws=new WebSocket('ws://127.0.0.1:'+port+'/session');await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});socket=ws;}catch{await pause(150);}
		}
		assert.ok(socket,'Firefox BiDi connection');
		let id=0;const pending=new Map();
		socket.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);});
		send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});socket.send(JSON.stringify({id:n,method,params}));});
		const info=await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');const context=contexts[0].context;
		await send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});
		page={
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
			async pointer(x,y,button=0){
				await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0},{type:'pointerDown',button},{type:'pointerUp',button}]}]});
				await send('input.releaseActions',{context});
			},
			async key(key,alt=false){
				if(headed)assert.equal(await this.eval('document.hasFocus()'),true,'headed Firefox content has real keyboard focus');
				const keys={Escape:'\uE00C',F2:'\uE032',F3:'\uE033',Enter:'\uE007'};
				const actions=[...(alt?[{type:'keyDown',value:'\uE00A'}]:[]),{type:'keyDown',value:keys[key]},{type:'keyUp',value:keys[key]},...(alt?[{type:'keyUp',value:'\uE00A'}]:[])];
				await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions}]});await send('input.releaseActions',{context});
			},
		};
		if(headed){
			const helper=await import(process.env.APPFINDER_FIREFOX_FOCUS_HELPER??'../../../../tooling/firefox-x11-focus.mjs');
			page.focusContent=async()=>{
				await helper.focusFirefoxWindow(child.pid);
				await helper.focusFirefoxContent(page.eval.bind(page));
				assert.equal(await page.eval('document.hasFocus()'),true,'headed Firefox content has real keyboard focus');
			};
		}
		return {page,version:info.capabilities?.browserVersion??'unknown',close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
const locateWindow=(parent=null)=>`(()=>{
	const w=[...document.querySelectorAll('.vo-window')].find(w=>!w.hidden&&w.querySelector('.vo-window-title')?.textContent==='Application Finder'&&
		(${JSON.stringify(parent)}===null||w.dataset.windowId!==${JSON.stringify(parent)}&&w.classList.contains('vo-active')));
	if(!w)return null;
	const holder=w.querySelector('.vo-gtk-holder')??w.querySelector('.vo-window-content');
	const canvas=w.querySelector('.vo-gtk-holder canvas');
	const native=holder?.querySelector('[data-native-port="appfinder"]');
	const bounds=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
	if(!holder)return null;
	return {id:w.dataset.windowId,program:w.dataset.gtkProgram??null,appId:w.dataset.appId??null,pid:Number(w.dataset.gtkPid??0),outer:bounds(w),client:bounds(canvas??holder),backing:canvas?{width:canvas.width,height:canvas.height}:null,active:w.classList.contains('vo-active'),native:!!native,title:w.querySelector('.vo-window-title')?.textContent};
})()`;
const findWindow=locateWindow();
const popupBounds=`(()=>{
	const candidates=[...document.querySelectorAll(${JSON.stringify(mode==='wasm'?'canvas[data-gtk-temp="true"]':'.g-menu[role="menu"]')})].filter(n=>{
		const r=n.getBoundingClientRect(),s=getComputedStyle(n);
		if(!r.width||!r.height||s.visibility==='hidden'||s.display==='none'||n.hidden)return false;
		const top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
		return top===n||n.contains(top);
	});
	const popup=candidates.at(-1);if(!popup)return null;
	const r=popup.getBoundingClientRect();
	return {x:r.x,y:r.y,width:r.width,height:r.height,backing:popup instanceof HTMLCanvasElement?{width:popup.width,height:popup.height}:null};
})()`;
async function capturePopup(page,parent,dpr,prefix){
	// First row in the default sorted application list, via actual pointer input.
	await page.pointer(parent.client.x+70,parent.client.y+75,2);
	const popup=await poll('application context menu',()=>page.eval(popupBounds),Boolean,5000);
	await pause(400);
	assert.deepEqual(await page.eval(popupBounds),popup,'popup geometry settled');
	if(mode==='wasm'){
		assert.equal(popup.backing.width,Math.round(popup.width*dpr));
		assert.equal(popup.backing.height,Math.round(popup.height*dpr));
	}
	const screenshot=await page.screenshot();
	await writeFile(prefix+'-menu-viewport.png',screenshot);
	await writeFile(prefix+'-menu-client.png',encodePng(cropPng(screenshot,popup,dpr)));
	await writeFile(prefix+'-menu.json',JSON.stringify({mode,engine,dpr,popup,parent,fingerprint:before},null,2));
	await page.key('Escape');
	await poll('menu dismissed',()=>page.eval(popupBounds),v=>v===null,5000);
	console.log('DETAIL',engine,dpr,'menu',JSON.stringify(popup));
}
async function capturePreferences(page,parent,dpr,prefix){
	// The GTK collapsed window can have excess allocation below the footer
	// at DPR2. Click the button's actual content row, not the frame bottom.
	const button=mode==='native'?await page.eval(`(()=>{const w=document.querySelector('[data-window-id=${JSON.stringify(parent.id)}]');const b=[...w.querySelectorAll('button')].find(e=>e.textContent.trim()==='Preferences');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`):null;
	await page.pointer(button?.x??parent.client.x+60,button?.y??parent.client.y+77);
	const locator=locateWindow(parent.id);
	const prefs=await poll('preferences transient',()=>page.eval(locator),Boolean,15000);
	await pause(800);
	assert.deepEqual(await page.eval(locator),prefs,'preferences geometry settled');
	if(mode==='wasm'){
		assert.equal(prefs.program,'xfce4-appfinder');
		assert.equal(prefs.pid,parent.pid);
		assert.equal(prefs.backing.width,Math.round(prefs.client.width*dpr));
		assert.equal(prefs.backing.height,Math.round(prefs.client.height*dpr));
	}else{
		assert.equal(prefs.appId,'native-appfinder');assert.equal(prefs.backing,null);
	}
	const capture=async(tab)=>{
		const frame=await page.eval(locator);
		assert.ok(frame&&frame.id===prefs.id&&frame.active,'preferences remains active');
		const visible=await page.eval(`(()=>{const w=document.querySelector('[data-window-id=${JSON.stringify(prefs.id)}]');const r=w.getBoundingClientRect();return w.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`);
		assert.equal(visible,true,'preferences unoccluded');
		const screenshot=await page.screenshot();
		await writeFile(prefix+'-preferences-'+tab+'-viewport.png',screenshot);
		await writeFile(prefix+'-preferences-'+tab+'-client.png',encodePng(cropPng(screenshot,frame.client,dpr)));
		await writeFile(prefix+'-preferences-'+tab+'-frame.png',encodePng(cropPng(screenshot,frame.outer,dpr)));
		await writeFile(prefix+'-preferences-'+tab+'.json',JSON.stringify({mode,engine,dpr,window:frame,parent,fingerprint:before},null,2));
		console.log('DETAIL',engine,dpr,'preferences-'+tab,JSON.stringify(frame));
	};
	await capture('general');
	// Notebook is first in the dialog. Use actual native tab bounds where present.
	const actions=mode==='native'?await page.eval(`(()=>{const w=document.querySelector('[data-window-id=${JSON.stringify(prefs.id)}]');const tab=[...w.querySelectorAll('[role="tab"]')].find(e=>e.textContent.trim()==='Custom Actions');if(!tab)return null;const r=tab.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`):null;
	await page.pointer(actions?.x??prefs.client.x+140,actions?.y??prefs.client.y+20);
	await pause(500);
	await capture('actions');
	// Close through the real WM, not by mutating the port.
	await page.eval(`document.querySelector('[data-window-id=${JSON.stringify(prefs.id)}] .vo-window-close')?.click()`);
	await poll('preferences closed',()=>page.eval(locator),v=>v===null,10000);
}
const results=[];
try{
	for(const dpr of [1,2]){
		if(process.env.APPFINDER_SCALE&&Number(process.env.APPFINDER_SCALE)!==dpr)continue;
		let b;
		try{
			b=await browser(dpr);const page=b.page;
			await page.goto(origin);
			await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
			await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
			assert.equal(await page.eval('devicePixelRatio'),dpr);assert.equal(await page.eval('crossOriginIsolated'),true);
			await poll('real session ready',()=>page.eval(`(async()=>{const s=${session};if(!s)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`));
			console.log(engine,dpr,'session ready');
			await poll('desktop loader removed',()=>page.eval('!document.getElementById("vo-loader")'));
			if(headed){
				await page.focusContent();
				await page.eval(`(()=>{window.__appfinderKeyTrace=[];for(const type of ['keydown','keyup'])document.addEventListener(type,event=>window.__appfinderKeyTrace.push({type,key:event.key,altKey:event.altKey,trusted:event.isTrusted,focus:document.hasFocus(),target:event.target?.className??null,active:document.activeElement?.className??null}),true);return true;})()`);
			}
			const settings=await page.eval(`(async()=>{const s=${session};const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);const changed=await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);return {scale:changed,theme:await s.xfconfQuery(['-c','xsettings','-p','/'+'Net/ThemeName']),font:await s.xfconfQuery(['-c','xsettings','-p','/'+'Gtk/FontName']),shortcuts:await s.xfconfQuery(['-c','xfce4-keyboard-shortcuts','-p','/'+'commands','-l','-v'])};})()`);
			assert.equal(settings.scale.code,0,'enable actual screen-scale rendering');console.log('settings',JSON.stringify(settings));await pause(1000);
			if(cliOracle){
				const cases=[['xfce4-appfinder','--help'],['xfce4-appfinder','--help-all'],['xfce4-appfinder','--help-gtk'],['xfce4-appfinder','--version'],['xfce4-appfinder','--bad-option'],['xfce4-appfinder','--display'],['xfrun4','--help'],['xfrun4','--version'],['xfce4-appfinder','--quit']];
				const outputs=[];
				for(const argv of cases){
					const output=await page.eval(`(()=>{const s=${session};return s.run(${JSON.stringify(argv)},{nativeOnly:true});})()`);
					outputs.push({argv,...output});console.log('CLI',JSON.stringify({argv,...output}));
				}
				await writeFile(join(out,'wasm-cli-oracle-'+engine+'-'+dpr+'x.json'),JSON.stringify({fingerprint:before,outputs},null,2));
				results.push({engine,dpr,mode,cliOracle:true,outputs});continue;
			}
			for(const [key,scene] of [['F3','expanded'],['F2','collapsed']]){
				if(launch==='shortcut')await page.key(key,true);
				else {
					const argv=scene==='expanded'?['xfce4-appfinder']:['xfrun4'];
					if(mode==='native'){
						const launched=await page.eval(`(()=>{const s=${session};if(!s.replacesNative(${JSON.stringify(argv[0])}))throw Error('port not registered');return s.launchNative(${JSON.stringify(argv)});})()`);
						assert.equal(launched,true,'real native session route');
					}else console.log('real guest spawn',await page.eval(`(()=>{const s=${session};return s.spawn(${JSON.stringify(argv)},{nativeOnly:true}).pid;})()`));
				}
				let previous='',stableSince=0;
				const w=await poll(launch+' '+scene+' stable appfinder window',()=>page.eval(findWindow),v=>{
					if(!v||!v.active||!(scene==='expanded'?v.client.height>200:v.client.height<200)){previous='';stableSince=0;return false;}
					const current=JSON.stringify(v);if(current!==previous){previous=current;stableSince=Date.now();return false;}
					return Date.now()-stableSince>=2500;
				});
				if(mode==='native'){assert.ok(!w.backing&&w.native,'native view must have registered port root, not a Broadway canvas');}
				if(mode==='wasm'){
					assert.equal(w.program,'xfce4-appfinder','real wasm appfinder window');
					assert.ok(w.pid>0&&w.backing,'guest process and Broadway canvas');
					assert.equal(w.backing.width,Math.round(w.client.width*dpr),'actual Broadway width at requested DPR');
					assert.equal(w.backing.height,Math.round(w.client.height*dpr),'actual Broadway height at requested DPR');
				}
				const final=await page.eval(findWindow);assert.deepEqual(final,w,'window geometry settled');
				assert.equal(await page.eval(`(()=>{const w=document.querySelector('[data-window-id=${JSON.stringify(w.id)}]');const r=w.getBoundingClientRect();const top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!top&&w.contains(top)&&!document.getElementById('vo-loader');})()`),true,'window is visible and unoccluded');
				const title=await page.eval(`(()=>{const r=document.querySelector('[data-window-id=${JSON.stringify(w.id)}] .vo-titlebar').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
                await page.pointer(title.x,title.y);const settleStart=Date.now();let previousFrame=null,screenshot=null,focusState=null;
                await poll('two identical focused frame crops, no animations',async()=>{
                    const state=await page.eval(`(()=>{const win=document.querySelector('[data-window-id=${JSON.stringify(w.id)}]'), focused=document.activeElement;return {active:win?.classList.contains('vo-active'),owner:focused&&win?.contains(focused)?focused.className||focused.tagName:null,documentFocus:document.hasFocus(),animations:document.getAnimations().length+(document.querySelector('iframe.vo-native-session-frame')?.contentDocument?.getAnimations().length??0)}})()`);
                    focusState=state;
                    if(!state.active||!state.documentFocus||!state.owner||state.animations){previousFrame=null;return false;}
                    const frame=await page.screenshot(),pixels=cropPng(frame,w.outer,dpr).data;
                    if(previousFrame&&pixels.equals(previousFrame)){screenshot=frame;return true;}
                    previousFrame=pixels;return false;
                },Boolean,30000).catch(error=>{throw new Error(String(error)+'; focus='+JSON.stringify(focusState));});
                console.log('SETTLED',w.id,Date.now()-settleStart,'ms, zero animations');
                const prefix=join(out,mode+'-'+engine+'-'+dpr+'x-'+scene);
				await writeFile(prefix+'-viewport.png',screenshot);
				await writeFile(prefix+'-client.png',encodePng(cropPng(screenshot,w.client,dpr)));
				await writeFile(prefix+'-frame.png',encodePng(cropPng(screenshot,w.outer,dpr)));
				const processes=await page.eval(`(()=>{const s=${session};return s.processes().filter(p=>p.name==='xfce4-appfinder'||p.name==='xfrun4');})()`);
				if(mode==='wasm')assert.ok(processes.some(p=>p.pid===w.pid),'real wasm process owns frame');
				else {
					assert.ok(w.pid>0&&processes.some(p=>p.pid===w.pid&&p.runtime==='js'),'native view owns a real kernel JS process');
					assert.ok(processes.every(p=>p.runtime==='js'),'wasm appfinder must not run in native comparison');
				}
				const result={focusOwner:focusState.owner,settleMs:Date.now()-settleStart,animations:0,engine,dpr,mode,scene,headed,shortcut:'Alt+'+key,launch,version:b.version,window:w,settings,processes,sessionUrl:await page.eval('document.querySelector("iframe.vo-native-session-frame").src'),fingerprint:before};
				assert.deepEqual(await fingerprint(),before,'production build changed mid-run');
				await writeFile(prefix+'.json',JSON.stringify(result,null,2));results.push(result);
				console.log('CAPTURE',engine,dpr,scene,JSON.stringify(w));
				if(details){
					if(scene==='expanded')await capturePopup(page,w,dpr,prefix);
					else await capturePreferences(page,w,dpr,prefix);
				}
				await page.key('Escape');
				try{await poll('appfinder closed by Escape',()=>page.eval(findWindow),v=>v===null,3000);result.closedByEscape=true;}
				catch{result.closedByEscape=false;console.error('Escape did not close',engine,dpr,scene);await page.eval(`document.querySelector('[data-window-id=${JSON.stringify(w.id)}] .vo-window-close')?.click()`);await poll('appfinder closed by WM',()=>page.eval(findWindow),v=>v===null,30000);}
				await writeFile(prefix+'.json',JSON.stringify(result,null,2));
			}
		}catch(error){let diagnostics;try{diagnostics=await b?.page.eval(`(()=>{const s=${session};return {boot:document.querySelector('#vibeos-root')?.dataset,lines:s?.lines?.slice(-30),windows:[...document.querySelectorAll('.vo-window')].map(w=>({title:w.querySelector('.vo-window-title')?.textContent,data:w.dataset})),processes:s?.processes()};})()`);}catch{}results.push({engine,dpr,mode,launch,error:String(error.stack??error),diagnostics});console.error(error,JSON.stringify(diagnostics));}
		finally{
			if(headed&&b){
				const trace=await b.page.eval('window.__appfinderKeyTrace??[]').catch(()=>[]);
				await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-key-trace.json'),JSON.stringify(trace,null,2));
			}
			await b?.close();
		}
	}
}finally{server.close();await writeFile(join(out,mode+'-'+engine+'-'+(process.env.APPFINDER_SCALE??'both')+'-'+launch+'-summary.json'),JSON.stringify(results,null,2));}
assert.ok(results.length>0&&results.every(r=>!r.error),'real session capture incomplete');
