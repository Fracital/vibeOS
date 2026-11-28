// Live lockstep differential driver for the private stage built by
// stage-lockstep.sh. Mode js runs the TS text stack with every call replayed
// on the wasm module (page globals __vgtkLockstep); mode wasm runs the
// unchanged wasm text path. Both modes take the same window screenshots so
// lockstep-compare.mjs can diff whole windows as well.
// Usage: node lockstep-live.mjs STAGE OUT ENGINE DPR MODE SCENES.mjs...
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createReadStream,statSync,existsSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {resolve,extname,basename} from 'node:path';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [stage,out,engine='chromium',dprArg='1',mode='js',...sceneFiles]=process.argv.slice(2),dpr=Number(dprArg),cell=(engine==='chromium'?'C':'F')+dpr;
assert([1,2].includes(dpr));assert(['chromium','firefox'].includes(engine));assert(['js','wasm'].includes(mode));assert(sceneFiles.length,'scene files');
assert(!/^:10(?:\.|$)/.test(process.env.DISPLAY??''));
const root=resolve(stage,'dist'),importTool=f=>import(pathToFileURL(resolve(stage,f)).href);
const {launchBrowser,openPage,pause,decodePng}=await importTool('tooling/cdp-browser.mjs');
const {startFirefox}=await importTool('tooling/xfwm-firefox-bidi.mjs');
const {cropPng,encodePng}=await importTool('src/vgtk/tests/pixel/diff.mjs');
const tag=process.env.LOCKSTEP_TAG??sceneFiles.map(f=>basename(f,'.mjs')).join('+');
const dir=resolve(out,tag);mkdirSync(dir,{recursive:true});
const reportFile=resolve(dir,cell+'-'+mode+'.json');
const forbidden=p=>[4321,9357,4597,4598,4642,4643,4644,4690,4691,4692].includes(p)||(p>=9590&&p<=9726);
async function listen(server){for(;;){server.listen(0,'127.0.0.1');await once(server,'listening');const p=server.address().port;if(!forbidden(p))return p;await new Promise(r=>server.close(r));}}
async function makePort(){const s=createServer(),p=await listen(s);await new Promise(r=>s.close(r));return p;}
const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ttf':'font/ttf','.woff2':'font/woff2','.woff':'font/woff','.data':'application/octet-stream'};
const server=createServer((req,res)=>{
	let f=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
	if(f!==root&&!f.startsWith(root+'/'))return res.writeHead(403).end();
	if(existsSync(f)&&statSync(f).isDirectory())f=resolve(f,'index.html');
	if(!existsSync(f))return res.writeHead(404).end();
	res.writeHead(200,{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Content-Type':types[extname(f)]||'application/octet-stream','Cache-Control':'no-store'});
	createReadStream(f).pipe(res);
});
const port=await listen(server),debugPort=await makePort(),url='http://127.0.0.1:'+port;
const report={cell,dpr,engine,mode,tag,provenance:readFileSync(resolve(stage,'provenance.txt'),'utf8'),scenes:[],shots:{},errors:[],totals:{},diffs:[]};
const save=()=>writeFileSync(reportFile,JSON.stringify(report,null,1));
let tab,browser,ff;
// A timeout or interrupt must not leave the browser and its profile behind.
for(const sig of ['SIGTERM','SIGINT','SIGHUP'])process.once(sig,async()=>{
	try{if(ff)await ff.stop();else await browser?.close();}catch{}
	process.exit(128+({SIGTERM:15,SIGINT:2,SIGHUP:1})[sig]);
});
const q=JSON.stringify,frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const session=body=>tab.eval(`(async()=>{const s=(${frame})?.vibeosSession;if(!s)return null;${body}})()`);
const check=async(fn,label,ms=25000)=>{let last;const end=Date.now()+ms;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await pause(100);}throw Error(label+': '+q(last));};
const settle=async(ms=650)=>{await pause(ms);};
const visible=(sel)=>`[...document.querySelectorAll(${q(sel)})].filter(e=>e.getClientRects().length)`;
const center=async(selector,text)=>tab.eval(`(()=>{const nodes=${visible(selector)}${text===undefined?'':`.filter(e=>e.textContent.trim()===${q(text)})`};const r=nodes.at(-1)?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
const clickText=async(selector,text,optional=false)=>{const r=await center(selector,text);if(!r){if(optional)return false;throw Error('missing '+selector+' '+text);}await tab.click(r.x,r.y);await settle();return true;};
const clickSelector=async(selector,optional=false)=>{const r=await center(selector);if(!r){if(optional)return false;throw Error('missing '+selector);}await tab.click(r.x,r.y);await settle();return true;};
const hoverSelector=async(selector,text,optional=false)=>{const r=await center(selector,text);if(!r){if(optional)return false;throw Error('missing '+selector+' '+(text??''));}await tab.move(r.x,r.y);await settle(1200);return true;};
const type=async text=>{for(const ch of text)await tab.key(ch);await settle();};
const windowRect=portId=>tab.eval(`(()=>{const e=${visible('[data-native-port="'+portId+'"]')}.at(-1);const w=e?.closest('.vo-window')??e;const r=w?.getBoundingClientRect();return r&&{x:Math.max(0,Math.floor(r.x)),y:Math.max(0,Math.floor(r.y)),width:Math.floor(Math.min(r.right,innerWidth)-Math.max(0,Math.floor(r.x))),height:Math.floor(Math.min(r.bottom,innerHeight)-Math.max(0,Math.floor(r.y)))}})()`);
let current='boot';
// Window crop, or the full viewport when portId is null (menus, desktop).
const shot=async(name,portId=null)=>{
	await settle(400);
	let png,last;
	for(let i=0;i<8;i++){png=await tab.screenshot();if(last&&Buffer.compare(png,last)===0)break;last=png;await pause(250);}
	const rect=portId?await windowRect(portId):null;
	const image=rect?cropPng(png,rect,dpr):decodePng(png);
	const file=cell+'-'+mode+'-'+current+'-'+name+'.png';
	writeFileSync(resolve(dir,file),encodePng(image));
	report.shots[current+'/'+name]={file,rect,size:[image.width,image.height],sha256:createHash('sha256').update(image.data).digest('hex')};
};
const lockstep=()=>tab.eval(`(()=>{const s=window.__vgtkLockstep;return s?{stats:s.stats,diffs:s.diffs.splice(0),oracle:s.oracle}:null})()`);
const setPhase=name=>tab.eval(`(()=>{const s=window.__vgtkLockstep;if(s)s.phase=${q(name)};return !!s})()`);
const roots=()=>tab.eval(`[...document.querySelectorAll('[data-native-port]')].filter(e=>e.getClientRects().length).map(e=>e.dataset.nativePort)`);
const scene=async(name,fn)=>{
	if(process.env.LOCKSTEP_ONLY&&!process.env.LOCKSTEP_ONLY.split(',').includes(name))return;
	current=name;await setPhase(name);const step={name};report.scenes.push(step);const t0=Date.now();
	try{await fn(step);await settle();step.ok=true;}
	catch(e){step.error=String(e);report.errors.push(name+': '+e);try{writeFileSync(resolve(dir,cell+'-'+mode+'-'+name+'-failure.png'),await tab.screenshot());}catch{}}
	finally{
		step.ms=Date.now()-t0;step.roots=await roots().catch(()=>[]);
		const l=await lockstep().catch(e=>({error:String(e)}));
		if(l?.diffs){report.diffs.push(...l.diffs);step.diffs=l.diffs.length;report.lockstep=l.stats;report.oracle=l.oracle;}
		const own=Object.entries(report.lockstep??{}).filter(([k])=>k.startsWith(name+'|'));
		step.calls=own.reduce((a,[,v])=>a+v.total,0);step.exact=own.reduce((a,[,v])=>a+v.exact,0);
		console.log(cell,mode,name,step.ok?'OK':'FAIL '+step.error,'calls',step.calls,'exact',step.exact,'diffs',step.diffs??0,JSON.stringify(step.roots));
		save();
	}
};
const launch=async(argv,portId,ms=45000)=>{
	const ok=await session(`if(!s.replacesNative(${q(argv[0])}))throw Error("not registered "+${q(argv[0])});return s.launchNative(${q(argv)});`);
	assert(ok,'native launch '+argv[0]);
	await check(()=>tab.eval(`!!${visible('[data-native-port="'+portId+'"]')}.length`),portId+' visible',ms);
	await settle(1500);
};
const closeWindow=async id=>{
	const r=await tab.eval(`(()=>{const e=${visible('[data-native-port="'+id+'"]')}.at(-1);const w=e?.closest('.vo-window');const b=w?.querySelector('.vo-window-close,.vo-titlebar-close,[data-action="close"],button[aria-label="Close"]');const r=b?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
	if(r){await tab.click(r.x,r.y);await settle();}else{await tab.key('Escape');await settle();}
};
try{
	if(engine==='chromium'){
		browser=await launchBrowser(debugPort,'text-lockstep');tab=await openPage(browser.endpoint,{width:1280,height:850});
		await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:850,deviceScaleFactor:dpr,mobile:false});
		const codes={' ':['Space',32],Enter:['Enter',13],Escape:['Escape',27],F2:['F2',113],F10:['F10',120],Tab:['Tab',9],Backspace:['Backspace',8],Delete:['Delete',46],ArrowLeft:['ArrowLeft',37],ArrowUp:['ArrowUp',38],ArrowRight:['ArrowRight',39],ArrowDown:['ArrowDown',40],Home:['Home',36],End:['End',35],Shift:['ShiftLeft',16],Control:['ControlLeft',17]};
		tab.key=async(key,mods=0)=>{
			const [code,vk]=codes[key]??(/^[a-z]$/i.test(key)?['Key'+key.toUpperCase(),key.toUpperCase().charCodeAt(0)]:/^\d$/.test(key)?['Digit'+key,key.charCodeAt(0)]:['',key.charCodeAt(0)]);
			const args={key,code,modifiers:mods,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk};
			await tab.send('Input.dispatchKeyEvent',{type:'keyDown',...args,...(key.length===1&&!(mods&2)&&!(mods&4)?{text:key}:{})});
			await tab.send('Input.dispatchKeyEvent',{type:'keyUp',...args});
		};
		tab.right=async(x,y)=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'right',buttons:2,clickCount:1});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'right',buttons:0,clickCount:1});};
		tab.dbl=async(x,y)=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});for(const c of [1,2]){await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:c});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:c});}};
		tab.drag=async(x0,y0,x1,y1)=>{await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x0,y:y0});await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',x:x0,y:y0,button:'left',buttons:1,clickCount:1});for(let i=1;i<=8;i++)await tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x0+(x1-x0)*i/8,y:y0+(y1-y0)*i/8,buttons:1});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x1,y:y1,button:'left',buttons:0,clickCount:1});};
		tab.move=async(x,y)=>tab.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
		const raw=tab.screenshot.bind(tab);
		tab.screenshot=async()=>{const r=await tab.send('Page.captureScreenshot',{format:'png'});return Buffer.from(r.data,'base64');};
		void raw;
	}else{
		process.env.VIBEOS_FIREFOX_HEADED='1';ff=await startFirefox({port:debugPort,width:1280,height:850,onError:e=>report.errors.push('Firefox: '+e)});
		tab={eval:ff.evaluate,key:async(key,mods=0)=>{if(!mods)return ff.key(key);const m=[];if(mods&2)m.push('');if(mods&8)m.push('');if(mods&1)m.push('');const k=({Escape:'',Enter:'',Tab:'',Backspace:'',Delete:'',ArrowLeft:'',ArrowUp:'',ArrowRight:'',ArrowDown:'',Home:'',End:'',F2:'',F10:''})[key]??key;await ff.send('input.performActions',{context:ff.context,actions:[{type:'key',id:'kbd',actions:[...m.map(v=>({type:'keyDown',value:v})),{type:'keyDown',value:k},{type:'keyUp',value:k},...m.reverse().map(v=>({type:'keyUp',value:v}))]}]});},
			click:async(x,y)=>{await ff.move(x,y);await ff.press();await ff.release();},
			right:async(x,y)=>ff.pointer([{type:'pointerMove',x:Math.round(x),y:Math.round(y),origin:'viewport',duration:0},{type:'pointerDown',button:2},{type:'pointerUp',button:2}]),
			dbl:async(x,y)=>ff.pointer([{type:'pointerMove',x:Math.round(x),y:Math.round(y),origin:'viewport',duration:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]),
			drag:async(x0,y0,x1,y1)=>ff.pointer([{type:'pointerMove',x:Math.round(x0),y:Math.round(y0),origin:'viewport',duration:0},{type:'pointerDown',button:0},...Array.from({length:8},(_,i)=>({type:'pointerMove',x:Math.round(x0+(x1-x0)*(i+1)/8),y:Math.round(y0+(y1-y0)*(i+1)/8),origin:'viewport',duration:20})),{type:'pointerUp',button:0}]),
			move:ff.move,goto:u=>ff.send('browsingContext.navigate',{context:ff.context,url:u,wait:'complete'}),
			screenshot:async()=>Buffer.from((await ff.send('browsingContext.captureScreenshot',{context:ff.context,origin:'viewport'})).data,'base64')};
		await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:dpr});
	}
	const ports=(process.env.LOCKSTEP_PORTS??'terminal,mousepad,thunar,taskmanager,appfinder,notifyd,notifyd-config,xfdesktop,session').split(',');
	report.ports=ports;
	await tab.goto(url+'/?'+ports.map(p=>'native-'+p+'=1').join('&')+'&vgtk-text='+mode+(process.env.LOCKSTEP_QUERY?'&'+process.env.LOCKSTEP_QUERY:''));
	if(engine==='firefox')await tab.eval('(()=>{window.dispatchEvent(new Event("resize"));return true})()');
	await check(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true"'),'desktop boot',120000);
	const welcome=await center('.vo-welcome .vo-welcome-button.vo-welcome-primary');if(welcome)await tab.click(welcome.x,welcome.y);
	await check(()=>tab.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")'),'native shell',150000);
	await clickSelector('.vo-welcome .vo-welcome-button-primary',true);
	const welcomeFrame=await tab.eval('(()=>{const w=[...document.querySelectorAll(".vo-window")].find(e=>e.querySelector(".vo-welcome"));const r=w?.querySelector(".vo-window-close")?.getBoundingClientRect();return r&&r.width>0&&{x:r.x+r.width/2,y:r.y+r.height/2}})()');if(welcomeFrame)await tab.click(welcomeFrame.x,welcomeFrame.y);
	await check(()=>session('await s.ready;return true;'),'session ready',60000);
	const sessionUrl=await tab.eval(`(${frame})?.location.href`);
	assert.equal(new URL(sessionUrl).searchParams.get('vgtk-text'),mode,'session text selector');
	const config=await session('const out=[];for(const [c,k,t,v] of [["xsettings","/Vibeos/RenderAtScreenResolution","bool","true"],["xsettings","/Net/CursorBlink","bool","false"]]){const r=await s.xfconfQuery(["-c",c,"-p",k]);out.push(await s.xfconfQuery(["-c",c,"-p",k,...(r.code===0?[]:["-n","-t",t]),"-s",v]));}return out;');
	assert(config?.every(r=>r.code===0),'xfconf setup '+q(config));
	if(ff){await ff.focusContent();await ff.send('browsingContext.setViewport',{context:ff.context,viewport:{width:1280,height:850},devicePixelRatio:dpr});}
	assert.equal(await tab.eval('devicePixelRatio'),dpr);
	await settle(1500);
	report.bootRoots=await roots();
	if(mode==='js')await check(()=>tab.eval('!!window.__vgtkLockstep'),'lockstep bridge active',60000).catch(e=>report.errors.push(String(e)));
	const ctx={tab,cell,dpr,engine,mode,q,pause,session,check,settle,visible,center,clickText,clickSelector,hoverSelector,type,launch,closeWindow,shot,scene,windowRect,report};
	for(const file of sceneFiles){const m=await import(pathToFileURL(resolve(file)).href);await m.default(ctx);}
}catch(e){report.fatal=String(e?.stack??e);console.error(cell,mode,'fatal',e);try{report.diagnostic={roots:await roots(),lines:await session('return s.lines.slice(-60);')};writeFileSync(resolve(dir,cell+'-'+mode+'-fatal.png'),await tab.screenshot());}catch{}}
finally{
	try{const l=await lockstep();if(l){report.diffs.push(...l.diffs);report.lockstep=l.stats;report.oracle=l.oracle;}}catch{}
	if(ff)await ff.stop();else{await tab?.close();await browser?.close();}
	server.closeAllConnections();server.close();
	for(const [k,v] of Object.entries(report.lockstep??{})){const n=k.split('|')[1];const t=report.totals[n]??={total:0,exact:0};t.total+=v.total;t.exact+=v.exact;}
	save();
	console.log(cell,mode,'scenes',report.scenes.filter(s=>s.ok).length+'/'+report.scenes.length,'fatal',report.fatal??'none','totals',q(report.totals),'diffs',report.diffs.length);
}
if(report.fatal||report.scenes.some(s=>!s.ok)||report.diffs.length||(mode==='js'&&!Object.keys(report.totals).length))process.exitCode=1;
