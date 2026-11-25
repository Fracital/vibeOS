// Real-session XFWM settings pixel capture. Frozen production reference,
// real launch paths only; no fixture, replay, injection, scaling or tolerance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { launchBrowser, openPage, pause, decodePng } from '../../../tooling/cdp-browser.mjs';
import { cropPng, encodePng, compareExact } from '../../vgtk/tests/pixel/diff.mjs';

const mode=process.env.XFWM_MODE??'reference';
assert.ok(['reference','candidate','compare'].includes(mode),'XFWM_MODE');
const reference='/home/dev/src/vibeos/.parity/ref-aefc3ef';
const site=resolve(mode==='candidate'?(process.env.XFWM_CANDIDATE_DIR??'missing-candidate'):reference);
const out=resolve('.parity/xfwm4-settings-pixels'), results=out;
await mkdir(out,{recursive:true});
const provenance={reference:'ref-aefc3ef',site,mode,nativeBase:mode==='compare'?null:JSON.parse(await readFile(join(site,'native/session.json'),'utf8')).base};
const matrix=['chromium','firefox'].flatMap(engine=>[1,2].map(dpr=>({engine,dpr})))
	.filter(({engine,dpr})=>(!process.env.XFWM_BROWSER||engine===process.env.XFWM_BROWSER.toLowerCase())&&(!process.env.XFWM_DPR||dpr===Number(process.env.XFWM_DPR)));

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
		res.setHeader('Content-Length',(await stat(found)).size);
		createReadStream(found).on('error',()=>res.destroy()).pipe(res);
	}catch(error){res.statusCode=404;res.end(String(error));}
});
if(mode!=='compare')await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=mode==='compare'?'':('http://127.0.0.1:'+server.address().port+'/?native-xfwm4-settings='+(mode==='candidate'?'1':'0'));
async function port() {
	const s=netServer();
	await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
	const p=s.address().port;await new Promise(resolve=>s.close(resolve));
	if(p===9357||p===4321)return port();
	return p;
}
async function firefox(debugPort) {
	const profile=await mkdtemp(join(out,'firefox-'));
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
		let id=0;const pending=new Map();
		socket.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.type==='error')p.reject(Error(JSON.stringify(m)));else p.resolve(m.result);});
		const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject,timer:setTimeout(()=>{pending.delete(n);reject(Error('BiDi timeout '+method));},90000)});socket.send(JSON.stringify({id:n,method,params}));});
		const session=await send('session.new',{capabilities:{alwaysMatch:{}}});
		const {contexts}=await send('browsingContext.getTree');const context=contexts[0].context;
		return {version:session.capabilities?.browserVersion??'unknown',page:{
			async eval(expression){const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);},
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});},
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1280,height:800},devicePixelRatio:dpr});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
			async wheel(x,y,deltaY){await send('input.performActions',{context,actions:[{type:'wheel',id:'wheel',actions:[{type:'scroll',x:Math.round(x),y:Math.round(y),deltaX:0,deltaY:Math.round(deltaY),duration:100,origin:'viewport'}]}]});},
			async click(x,y){await send('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0,origin:'viewport'},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const browser=await launchBrowser(debugPort,'xfwm4-settings-pixels');
	const page=await openPage(browser.endpoint,{width:1280,height:800});
	page.wheel=(x,y,deltaY)=>page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX:0,deltaY});
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:dpr,mobile:false});
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
const specs=[
	{program:'xfwm4-settings',desktop:'xfce-wm-settings.desktop',title:'Window Manager',tabs:['Style','Keyboard','Focus','Advanced']},
	{program:'xfwm4-tweaks-settings',desktop:'xfce-wmtweaks-settings.desktop',title:'Window Manager Tweaks',tabs:['Cycling','Focus','Accessibility','Workspaces','Placement','Compositor']},
	{program:'xfwm4-workspace-settings',desktop:'xfce-workspaces-settings.desktop',title:'Workspaces',tabs:['General','Margins']},
];
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
const call=(page,code)=>page.eval('(async()=>{const s='+session+';return await ('+code+')(s);})()');
const windowQuery=spec=>`[...document.querySelectorAll('.vo-window')].filter(w=>w.querySelector('.vo-window-title')?.textContent?.trim()===${JSON.stringify(spec.title)}&&!w.hidden).at(-1)`;
const windowState=(page,spec)=>page.eval(`(()=>{const w=${windowQuery(spec)};if(!w)return null;
	const surface=w.querySelector('canvas.vo-gtk-surface')??w.querySelector('.vo-gtk-holder canvas');
	const root=w.querySelector('[data-native-port="xfwm4-settings"]');
	const r=w.getBoundingClientRect(),c=(surface??root)?.getBoundingClientRect();
	if(!c||c.width<100||c.height<100)return null;
	const visible=[r.x+r.width/2,r.y+r.height/2];
	return {frame:{x:r.x,y:r.y,width:r.width,height:r.height},content:{x:c.x,y:c.y,width:c.width,height:c.height},
		wasm:!!surface,native:!!root,backing:surface?[surface.width,surface.height]:null,program:w.dataset.gtkProgram??null,
		visible:w.contains(document.elementFromPoint(...visible)),title:w.querySelector('.vo-window-title')?.textContent,appId:w.dataset.appId??null};
})()`);
const key=(engine,dpr,spec,tab)=>engine+'-'+dpr+'x-'+spec.program+'-'+tab.toLowerCase();

async function boot(page,dpr){
	await page.scale(dpr);await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native session ready',()=>page.eval(`(async()=>{const s=${session};if(!s)return false;await s.ready;return window.vibeosNativeShell?.state();})()`),v=>v==='native',120000);
	assert.equal(await page.eval('devicePixelRatio'),dpr);
	const setting=await call(page,`async s=>{const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);}`);
	assert.equal(setting.code,0,'render at screen resolution');
	await pause(750);
	return call(page,`async s=>({theme:await s.xfconfQuery(['-c','xsettings','-p','/Net/ThemeName']),font:await s.xfconfQuery(['-c','xsettings','-p','/Gtk/FontName']),xfwm:await s.xfconfQuery(['-c','xfwm4','-l','-v'])})`);
}
async function capture(page,engine,dpr,spec,tab,index,coordinates){
	if(index>0){
		const state=await windowState(page,spec);
		if(mode==='candidate'){
			const center=await page.eval(`(()=>{const w=${windowQuery(spec)};const node=[...w.querySelectorAll('[role=tab]')].find(n=>n.textContent.trim()===${JSON.stringify(tab)});if(!node)return null;const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
			assert.ok(center,'Missing native tab '+tab);await page.click(center.x,center.y);
		}else{
			const point=coordinates?.[spec.program]?.[tab];
			if(!point)throw Error('Missing measured wasm tab coordinates: '+spec.program+' '+tab);
			await page.click(state.content.x+point[0],state.content.y+point[1]);
		}
		await pause(500);
	}
	const state=await poll('visible window '+spec.title,()=>windowState(page,spec),v=>v?.visible);
	assert.equal(state.wasm,mode==='reference','reference must be actual wasm surface');
	assert.equal(state.native,mode==='candidate','candidate must be native root');
	if(mode==='reference'){
		assert.equal(state.program,spec.program,'wasm executable');
		assert.deepEqual(state.backing,[Math.round(state.content.width*dpr),Math.round(state.content.height*dpr)],'actual Broadway backing scale');
	}
	if(mode==='candidate') {
		const selected=await page.eval(`(()=>{const w=${windowQuery(spec)};return w.querySelector('[role=tab][aria-selected=true]')?.textContent.trim();})()`);
		assert.equal(selected,tab,'selected native tab');
	}
	const base=join(out,mode+'-'+key(engine,dpr,spec,tab));
	const screenshot=await page.screenshot();
	await writeFile(base+'-viewport.png',screenshot);
	const frame=cropPng(screenshot,state.frame,dpr);
	await writeFile(base+'.png',encodePng(frame));
	const content=cropPng(screenshot,state.content,dpr);
	await writeFile(base+'-content.png',encodePng(content));
	const metadata={mode,engine,dpr,program:spec.program,tab,state,reference:provenance.reference,nativeBase:provenance.nativeBase};
	await writeFile(base+'.json',JSON.stringify(metadata,null,2)+'\n');
	console.log(mode,engine,dpr,spec.program,tab,JSON.stringify(state));
	return metadata;
}
// Separate fresh guest session behavior checks. Reference coordinates were
// measured from real ref-aefc3ef client screenshots, not replayed pixels.
const behaviorCases={
	'xfwm4-settings': [{tab:'Focus',key:'focus_new',point:[51,216],selector:'#focus_new',initial:'true',expected:'false'},
		{tab:'Focus',key:'raise_on_focus',point:[51,278],selector:'#raise_on_focus',initial:'false',expected:'true'}],
	'xfwm4-tweaks-settings': [{tab:'Cycling',key:'cycle_minimum',point:[33,77],selector:'#cycle_minimum',initial:'true',expected:'false'},
		{tab:'Cycling',key:'cycle_raise',point:[33,220],selector:'#cycle_raise',initial:'false',expected:'true'}],
	'xfwm4-workspace-settings': [{tab:'General',key:'workspace_count',point:[297,92],selector:'#workspace_count [aria-label=increase]',initial:'1',expected:'2'}],
};
async function behavior(page,spec,coordinates){
	const results=[];
	for(const c of behaviorCases[spec.program]){
		if(c.tab!==spec.tabs[0]){
			const state=await windowState(page,spec);
			if(mode==='reference'){
				const point=coordinates[spec.program][c.tab];await page.click(state.content.x+point[0],state.content.y+point[1]);
			}else{
				const point=await page.eval(`(()=>{const w=${windowQuery(spec)};const tab=[...w.querySelectorAll('[role=tab]')].find(t=>t.textContent.trim()===${JSON.stringify(c.tab)});const r=tab.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];})()`);
				await page.click(...point);
			}
			await pause(250);
		}
		const query=()=>call(page,`async s=>s.xfconfQuery(['-c','xfwm4','-p',${JSON.stringify('/general/'+c.key)}])`);
		const before=await query();
		assert.equal(before.code,0);assert.equal(before.stdout.trim(),c.initial,c.key+' initial');
		const state=await windowState(page,spec);
		const point=mode==='reference'?[state.content.x+c.point[0],state.content.y+c.point[1]]:await page.eval(`(()=>{const w=${windowQuery(spec)};const n=w.querySelector(${JSON.stringify(c.selector)});if(!n)return null;const r=n.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return n.contains(document.elementFromPoint(x,y))?[x,y]:null;})()`);
		assert.ok(point,c.key+' control must be visible and clickable');
		await page.click(...point);
		const after=await poll(c.key+' real xfconf update',query,r=>r?.code===0&&r.stdout.trim()===c.expected,5000);
		results.push({program:spec.program,key:c.key,before:before.stdout.trim(),after:after.stdout.trim()});
		console.log('behavior',mode,spec.program,c.key,before.stdout.trim(),'->',after.stdout.trim());
	}
	return results;
}
// Capture the live transient WM surface after an actual user click.
const sameWindow=(a,b)=>a.id&&b.id?a.id===b.id:a.title===b.title&&JSON.stringify(a.frame)===JSON.stringify(b.frame);
const popupCases={
	'xfwm4-settings':[
		{name:'font',tab:'Style',point:[410,98],selector:'.g-fontbutton'},
		{name:'reset',tab:'Keyboard',point:[372,416],text:'Reset to Defaults'},
		{name:'shortcut',tab:'Keyboard',point:[166,416],text:'Edit',select:[120,117]},
		{name:'help',point:[44,469],text:'Help'},
	],
	'xfwm4-tweaks-settings':[{name:'help',point:[44,461],text:'Help'}],
	'xfwm4-workspace-settings':[{name:'help',point:[44,370],text:'Help'}],
};
async function popupWindows(page) {
	return page.eval(`[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.getBoundingClientRect().width>0).map(w=>{
		const r=w.getBoundingClientRect(),surface=w.querySelector('canvas.vo-gtk-surface')??w.querySelector('.vo-gtk-holder canvas');
		const native=w.querySelector('.g-dialog');
		return {id:w.id,title:w.querySelector('.vo-window-title')?.textContent?.trim(),frame:{x:r.x,y:r.y,width:r.width,height:r.height},wasm:!!surface,native:!!native,program:w.dataset.gtkProgram??null,
			backing:surface?[surface.width,surface.height]:null,active:w.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
	})`);
}
async function nativePoint(page,spec,selector,text) {
	for(let attempt=0;attempt<10;attempt++){
		const point=await page.eval(`(()=>{const w=${windowQuery(spec)};const nodes=${selector?'[...w.querySelectorAll('+JSON.stringify(selector)+')]':'[...w.querySelectorAll("button")].filter(b=>b.textContent.trim()==='+JSON.stringify(text)+')'};
			const n=nodes.find(n=>n.getClientRects().length&&!n.closest('[aria-hidden=true]')&&getComputedStyle(n).visibility!=='hidden');
			if(!n)return null;const r=n.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
			if(n.contains(document.elementFromPoint(x,y)))return {point:[x,y]};
			const root=w.querySelector('[data-native-port="xfwm4-settings"]'),c=root?.getBoundingClientRect();
			if(!c||root.scrollHeight<=root.clientHeight)return null;
			return {wheel:[c.right-20,c.top+c.height/2,y<c.top?-600:600]};})()`);
		if(!point)return null;
		if(point.point)return point.point;
		await page.wheel(...point.wheel);await pause(200);
	}
	return null;
}
async function capturePopups(page,engine,dpr,spec,coordinates) {
	const results=[];
	for(const c of popupCases[spec.program]){
		try {
			if(c.tab&&c.tab!==spec.tabs[0]){
				const state=await windowState(page,spec);
				const point=mode==='reference'?[state.content.x+coordinates[spec.program][c.tab][0],state.content.y+coordinates[spec.program][c.tab][1]]:
					await nativePoint(page,spec,null,c.tab);
				await page.click(...point);await pause(400);
			}
			const state=await windowState(page,spec);
			if(c.select){
				const point=mode==='reference'?[state.content.x+c.select[0],state.content.y+c.select[1]]:
					await nativePoint(page,spec,'.g-treeview tbody tr',null);
				assert.ok(point,'shortcut row visible');
				await page.click(...point);await pause(150);
			}
			const before=await popupWindows(page);
			const point=mode==='reference'?[state.content.x+c.point[0],state.content.y+c.point[1]]:await nativePoint(page,spec,c.selector,c.text);
			assert.ok(point,'popup control must be visible: '+c.name);
			await page.click(...point);
			const popup=await poll('new '+c.name+' transient',async()=>{const windows=await popupWindows(page);return windows.find(w=>w.active&&!before.some(b=>sameWindow(b,w)));},Boolean,10000);
			assert.equal(popup.wasm,mode==='reference','actual wasm popup');
			assert.equal(popup.native,mode==='candidate','actual native popup');
			await pause(500);
			const screenshot=await page.screenshot(),base=join(out,mode+'-'+key(engine,dpr,spec,'popup-'+c.name));
			await writeFile(base+'-viewport.png',screenshot);
			await writeFile(base+'.png',encodePng(cropPng(screenshot,popup.frame,dpr)));
			const data={mode,engine,dpr,program:spec.program,popup:c.name,state:popup,nativeBase:provenance.nativeBase};
			await writeFile(base+'.json',JSON.stringify(data,null,2)+'\n');
			console.log('popup',mode,spec.program,c.name,popup.title,popup.frame);
			results.push(data);
			const close=mode==='reference'&&c.name==='reset'?[popup.frame.x+popup.frame.width/4,popup.frame.y+popup.frame.height-17]:await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>{const r=w.getBoundingClientRect();return r.x===${popup.frame.x}&&r.y===${popup.frame.y}&&r.width===${popup.frame.width}&&r.height===${popup.frame.height};});const b=w?.querySelector('.vo-window-close');if(!b)return false;const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];})()`);
			assert.ok(close,'popup close button');await page.click(...close);
			await poll('popup closed',async()=>!(await popupWindows(page)).some(w=>sameWindow(popup,w)),Boolean,5000);
		}catch(error){
			console.error('popup failure',spec.program,c.name,String(error));
			await writeFile(join(out,mode+'-'+key(engine,dpr,spec,'popup-'+c.name)+'-error.png'),await page.screenshot());
			results.push({mode,engine,dpr,program:spec.program,popup:c.name,error:String(error)});
		}
	}
	return results;
}
async function collect(browser,engine,dpr){
	const page=browser.page,metadata=[],behaviorResults=[];
	const coordinates=JSON.parse(await readFile(new URL('./reference-tab-coordinates.json', import.meta.url),'utf8'));
	const settings=await boot(page,dpr);
	for(const spec of specs){
		const available=await poll('desktop registration '+spec.desktop,()=>page.eval(`window.vibeosApps?.list().find(a=>a.id===${JSON.stringify(spec.desktop)})`));
		assert.equal(available.exec?.split(/\s+/)[0],spec.program,'desktop entry executable');
		assert.ok(await page.eval(`window.vibeosApps.launch(${JSON.stringify(spec.desktop)})`),'Launch '+spec.desktop);
		await poll('window '+spec.title,()=>windowState(page,spec));
		await pause(450);
		const tabs=process.env.XFWM_DISCOVER==='1'?[spec.tabs[0]]:spec.tabs;
		if(process.env.XFWM_POPUPS==='1')metadata.push(...await capturePopups(page,engine,dpr,spec,coordinates.default));
		else if(process.env.XFWM_BEHAVIOR==='1')behaviorResults.push(...await behavior(page,spec,coordinates[engine+'-'+dpr+'x']??coordinates.default));
		else for(const [i,tab] of tabs.entries())metadata.push(await capture(page,engine,dpr,spec,tab,i,coordinates[engine+'-'+dpr+'x']??coordinates.default));
		const closed=await page.eval(`(()=>{const w=${windowQuery(spec)};const b=w?.querySelector('.vo-window-close');if(!b)return false;b.click();return true;})()`);
		assert.ok(closed,'Close '+spec.title);
		await poll('window closed '+spec.title,()=>windowState(page,spec),v=>v===null);
	}
	if(process.env.XFWM_BEHAVIOR==='1'){
		await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-behavior.json'),JSON.stringify({provenance,engine,dpr,version:browser.version,behaviorResults},null,2)+'\n');
		return behaviorResults;
	}
	await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-'+(process.env.XFWM_POPUPS==='1'?'popups':'run')+'.json'),JSON.stringify({provenance,engine,dpr,version:browser.version,settings,metadata},null,2)+'\n');
	return metadata;
}
async function compare(){
	const outcomes=[];
	const builds=new Set();
	for(const {engine,dpr} of matrix){
		const [a,b]=await Promise.all(['reference','candidate'].map(mode=>readFile(join(out,mode+'-'+engine+'-'+dpr+'x-run.json'),'utf8').then(JSON.parse)));
		assert.equal(a.metadata.length,12,'complete reference run');
		assert.equal(b.metadata.length,12,'complete candidate run');
		for(const k of ['theme','font','xfwm']) assert.equal(b.settings[k].stdout,a.settings[k].stdout,'guest settings differ: '+k+' '+engine+' '+dpr);
		builds.add(b.provenance.nativeBase);
	}
	assert.equal(builds.size,1,'candidate captures span different builds');
	for(const {engine,dpr} of matrix)for(const spec of specs)for(const tab of spec.tabs){
		const name=key(engine,dpr,spec,tab);
		try{
			const [a,b]=await Promise.all(['reference','candidate'].map(mode=>readFile(join(out,mode+'-'+name+'.png'))));
			const {report,image}=compareExact(decodePng(a),decodePng(b));
			await writeFile(join(out,name+'-diff.png'),encodePng(image));
			outcomes.push({engine,dpr,program:spec.program,tab,...report});
		}catch(error){outcomes.push({engine,dpr,program:spec.program,tab,error:String(error)});}
	}
	await writeFile(join(out,'comparison.json'),JSON.stringify(outcomes,null,2)+'\n');
	const exact=outcomes.filter(r=>r.identical).length,compared=outcomes.filter(r=>r.differingPixels!==undefined);
	console.log(exact+' of '+outcomes.length+' pages exact; '+compared.reduce((sum,r)=>sum+r.differingPixels,0)+' pixels differ across '+compared.length+' valid pairs.');
	assert.ok(outcomes.length&&exact===outcomes.length,'Exact RGBA gate failed or incomplete');
}
if(mode==='compare')await compare();
else{
	const outcomes=[];
	try{
		for(const engine of [...new Set(matrix.map(r=>r.engine))]){
			const browser=await (engine==='chromium'?chromium:firefox)(await port());
			try{
				for(const {dpr} of matrix.filter(r=>r.engine===engine)){
					try{outcomes.push(...await collect(browser,engine,dpr));}
					catch(error){
						console.error(engine,dpr,error);
						const failure={engine,dpr,error:String(error.stack??error),console:browser.page.console??[],exceptions:browser.page.errors??[]};
						await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-error.json'),JSON.stringify(failure,null,2)+'\n');
						try{await writeFile(join(out,mode+'-'+engine+'-'+dpr+'x-error.png'),await browser.page.screenshot());}catch{}
						console.error(JSON.stringify(failure));
						outcomes.push(failure);
					}
				}
			}finally{await browser.close();}
		}
	}finally{server.close();await writeFile(join(out,mode+'-summary.json'),JSON.stringify(outcomes,null,2)+'\n');}
	assert.equal(outcomes.filter(r=>!r.error).length,matrix.length*(process.env.XFWM_POPUPS==='1'?6:process.env.XFWM_BEHAVIOR==='1'?5:process.env.XFWM_DISCOVER==='1'?3:12),'Incomplete real-session capture');
}
