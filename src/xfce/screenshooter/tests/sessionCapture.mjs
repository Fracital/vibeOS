// Capture the production page and its real wasm/native desktop in fresh profiles.
// No injected services or recorded Broadway replay. Invoke through slot browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve, join, extname } from 'node:path';

const dist = resolve(process.argv[2] ?? '/home/dev/src/vibeos/.parity/ref-aefc3ef');
const mode = process.argv[3] ?? 'wasm';
assert.ok(['wasm', 'native'].includes(mode));
const out = resolve('.parity/screenshooter-session-captures', mode + '-' + (mode === 'wasm' ? 'ref-aefc3ef' : 'candidate') + (process.env.SCREENSHOOTER_READBACK === '1' ? '-readback' : process.env.SCREENSHOOTER_BEHAVIOR === '1' ? '-behavior' : ''));
await mkdir(out, { recursive: true });
const types = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json', '.wasm':'application/wasm', '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.woff':'font/woff', '.jpg':'image/jpeg', '.webp':'image/webp' };
const server = createServer(async (req, res) => {
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
		let file = resolve(dist, '.' + path);
		assert.ok(file === dist || file.startsWith(dist + '/'));
		if(process.env.SCREENSHOOTER_PACKET_TRACE==='1'&&path.startsWith('/screenshooter-test/packet/')){
			const filename=path.split('/').at(-1);
			assert.match(filename,/^[0-9]+-[0-9]+-[0-9]+-[0-9]+-[bB]\.bin$/);
			const packets=join(out,'packets');await mkdir(packets,{recursive:true});
			if(req.method==='POST'){
				const chunks=[];let total=0;for await(const chunk of req){total+=chunk.length;assert.ok(total<=32*1024*1024);chunks.push(chunk);}
				await writeFile(join(packets,filename),Buffer.concat(chunks));res.writeHead(204);res.end();return;
			}
			file=join(packets,filename);
		}
		if ((await stat(file)).isDirectory()) {
			if (!path.endsWith('/')) { res.writeHead(308, { location: path + '/' }); res.end(); return; }
			file = join(file, 'index.html');
		}
		const info = await stat(file);
		res.writeHead(200, {
			'content-type':types[extname(file)] ?? 'application/octet-stream', 'content-length':info.size,
			'cross-origin-opener-policy':'same-origin','cross-origin-embedder-policy':'credentialless',
			'cache-control':'no-cache',
		});
		createReadStream(file).pipe(res);
	} catch (error) {
		console.error('HTTP 404', req.url, error.message);
		res.writeHead(404); res.end('not found');
	}
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const manifestHash = await readFile(join(dist,'immutable-manifest.json')).then(bytes=>createHash('sha256').update(bytes).digest('hex')).catch(()=>null);
const origin = 'http://127.0.0.1:' + server.address().port;
const url = origin + '/?display=worker&native-screenshooter=' + (mode === 'native' ? 1 : 0);
const pause = ms => new Promise(done => setTimeout(done, ms));
async function poll(read, label, timeout = 90000) {
	const end = Date.now() + timeout;
	let last;
	while (Date.now() < end) {
		try { if (last = await read()) return last; } catch (error) { last = error.message; }
		await pause(250);
	}
	throw Error('Timed out: ' + label + ': ' + JSON.stringify(last));
}
class Protocol {
	constructor(socket) {
		this.socket = socket;
		this.next = 0;
		this.pending = new Map();
		socket.addEventListener('message', event => {
			const msg = JSON.parse(event.data), pending = this.pending.get(msg.id);
			if (msg.method === 'Runtime.exceptionThrown' || msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') console.error('Browser error', JSON.stringify(msg.params).slice(0, 2000));
			if (!pending) return;
			clearTimeout(pending.timer);
			this.pending.delete(msg.id);
			if (msg.error || msg.type === 'error') pending.reject(Error(JSON.stringify(msg)));
			else pending.resolve(msg.result);
		});
	}
	static async open(url) {
		const ws = new WebSocket(url);
		await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once:true }); ws.addEventListener('error', fail, { once:true }); });
		return new Protocol(ws);
	}
	call(method, params = {}) {
		const id = ++this.next;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(Error('Protocol timeout ' + method)); }, 30000);
			this.pending.set(id, { resolve, reject, timer });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}
	close() { this.socket.close(); }
}
const width = 1280, height = 800;
const stateExpression = `(async()=>{const root=document.querySelector('#vibeos-root'); const frame=[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}}); if(!frame||document.getElementById('vo-loader')||root?.dataset.nativeShell!=='native')return null;const processes=await frame.contentWindow.vibeosSession.processes();return JSON.stringify({processes:processes.map(p=>p.name),dpr:devicePixelRatio,href:frame.contentWindow.location.href});})()`;
async function capture(browser, scale) {
	const profile = await mkdtemp(join(out, 'profile-'));
	const prefix = join(out, browser + '-' + scale + 'x');
	let child, protocol, commands, output = '';
	try {
		if (browser === 'chromium') {
			const executable = process.env.CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
			child = spawn(executable, [...(process.env.SCREENSHOOTER_HEADED==='1'?[]:['--headless=new']),'--no-sandbox','--disable-dev-shm-usage','--disable-background-timer-throttling','--disable-renderer-backgrounding','--no-first-run','--no-default-browser-check','--password-store=basic','--remote-debugging-port=0','--window-size='+width+','+height,'--force-device-scale-factor='+scale,'--user-data-dir='+profile,'about:blank'], { stdio:['ignore','pipe','pipe'] });
			child.stderr.on('data', bytes => output += bytes);
			const port = await poll(async()=> (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0], 'Chromium private port', 10000);
			const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
			protocol = await Protocol.open(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
			await protocol.call('Page.enable');
			await protocol.call('Runtime.enable');
			await protocol.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});
			commands = {
				navigate:(target=url)=>protocol.call('Page.navigate',{url:target}),
				resize:(w,h,dpr)=>protocol.call('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false}),
				eval:async expression => {
					const result = await protocol.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
					if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
					return result.result.value;
				},
				drag:async(x,y,x2,y2)=>{
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
					await protocol.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:x2,y:y2,button:'left',buttons:1});
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:x2,y:y2,button:'left',buttons:0,clickCount:1});
				},
				escape:async()=>{for(const type of ['keyDown','keyUp'])await protocol.call('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});},
				shot:async()=> (await protocol.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,
				click:async(x,y,button='left')=>{
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
					await protocol.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button,clickCount:1});
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button,clickCount:1});
				},
			};
		} else {
			await writeFile(join(profile,'user.js'), 'user_pref("layout.css.devPixelsPerPx", "'+scale+'.0");\n');
			child = spawn(process.env.FIREFOX ?? 'firefox',[...(process.env.SCREENSHOOTER_HEADED==='1'?[]:['--headless']),'--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],{stdio:['ignore','pipe','pipe']});
			child.stdout.on('data',bytes=>output+=bytes);
			child.stderr.on('data',bytes=>output+=bytes);
			const endpoint = await poll(()=>output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/)?.[1],'Firefox private BiDi',15000);
			protocol = await Protocol.open(endpoint+'/session');
			await protocol.call('session.new',{capabilities:{alwaysMatch:{acceptInsecureCerts:true}}});
			const {contexts} = await protocol.call('browsingContext.getTree',{maxDepth:0});
			const context = contexts[0].context;
			await protocol.call('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:scale});
			commands = {
				navigate:(target=url)=>protocol.call('browsingContext.navigate',{context,url:target,wait:'interactive'}),
				resize:(w,h,dpr)=>protocol.call('browsingContext.setViewport',{context,viewport:{width:w,height:h},devicePixelRatio:dpr}),
				eval:async expression=>{
					const result=await protocol.call('script.evaluate',{expression,target:{context},awaitPromise:true});
					if(result.type==='exception')throw Error(JSON.stringify(result));
					return result.result.value;
				},
				drag:async(x,y,x2,y2)=>protocol.call('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x,y,duration:0},{type:'pointerDown',button:0},{type:'pointerMove',x:x2,y:y2,duration:100},{type:'pointerUp',button:0}]}]}),
				escape:async()=>protocol.call('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value:'\uE00C'},{type:'keyUp',value:'\uE00C'}]}]}),
				shot:async()=> (await protocol.call('browsingContext.captureScreenshot',{context,origin:'viewport',format:{type:'image/png'}})).data,
				click:async(x,y,button='left')=>{
					const b=button==='right'?2:button==='middle'?1:0;
					await protocol.call('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x,y,duration:0},{type:'pointerDown',button:b},{type:'pointerUp',button:b}]}]});
				},
			};
		}
		await commands.navigate();
		await poll(()=>commands.eval('document.readyState === "complete" && !!document.querySelector("#vibeos-root")'),'real page document',30000);
		// The existing shell smoke uses this real display resize notification
		// because CDP emulation can change DPR without firing resize.
		await commands.eval('window.dispatchEvent(new Event("resize")); true');
		let state;
		try {
			state = JSON.parse(await poll(()=>commands.eval(stateExpression),'real '+mode+' desktop'));
		} catch (error) {
			const diagnostic = await commands.eval(`(async()=>JSON.stringify({ready:document.readyState,href:location.href,root:document.querySelector('#vibeos-root')?.dataset,loader:!!document.getElementById('vo-loader'),shell:window.vibeosNativeShell?.state(),mounts:[...document.querySelectorAll('[data-wm-kind], [data-native-port], .vgtk-xfdesktop-monitor')].map(e=>({dataset:e.dataset,width:e.clientWidth,height:e.clientHeight})),frames:[...document.querySelectorAll('iframe')].map(f=>({src:f.src,ready:f.contentWindow?.vibeosSession!=null,logs:f.contentWindow?.vibeosGtkLog,sessionLines:f.contentWindow?.vibeosSession?.lines,rect:{width:f.clientWidth,height:f.clientHeight},innerWidth:f.contentWindow?.innerWidth,innerHeight:f.contentWindow?.innerHeight})),canvases:[...document.querySelectorAll('canvas')].map(c=>({dataset:c.dataset,width:c.width,height:c.height})),body:document.body.textContent.slice(0,500),isolated:crossOriginIsolated}))()`).catch(e=>String(e));
			await writeFile(prefix+'-failure.json',String(diagnostic));
			await writeFile(prefix+'-failure.png',Buffer.from(await commands.shot(),'base64'));
			throw Error(error.message + ': see ' + prefix + '-failure.json');
		}
		assert.equal(state.dpr,scale);
		await pause(700);
		const screenshot = async name=>writeFile(prefix+'-'+name+'.png',Buffer.from(await commands.shot(),'base64'));
		const welcome = await commands.eval(`(()=>{const e=document.querySelector('.vo-welcome-primary');if(!e)return null;const r=e.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()`);
		if(welcome){const {x,y}=JSON.parse(welcome);await commands.click(x,y);await pause(400);}
		if(process.env.SCREENSHOOTER_READBACK==='1'){
			const logSession=()=>commands.eval(`(()=>JSON.stringify([...document.querySelectorAll('iframe')].map(f=>({src:f.src,logs:f.contentWindow?.vibeosGtkLog,lines:f.contentWindow?.vibeosSession?.lines}))))()`);
			const wait=async()=>{await commands.eval('window.dispatchEvent(new Event("resize")); true');await pause(3000);};
			const loadFixture=async()=>{
				await commands.eval(`(()=>{if(!window.screenshooterReadback){const s=document.createElement('script');s.type='module';s.src='/screenshooter-test/readback.mjs';document.head.append(s);}return true;})()`);
				await poll(()=>commands.eval('!!window.screenshooterReadback'),'readback module loaded',10000);
			};
			const evaluateTask=async(expression,label)=>{
				await commands.eval(`(()=>{window.readbackResult=null;Promise.resolve(${expression}).then(value=>window.readbackResult=JSON.stringify({value}),error=>window.readbackResult=JSON.stringify({error:String(error)}));return true;})()`);
				const result=JSON.parse(await poll(()=>commands.eval('window.readbackResult'),label,20000));
				if(result.error)throw Error(result.error);
				return result.value;
			};
			for(const renderer of (process.env.SCREENSHOOTER_PAGE_CONTROL==='1'?['worker','page']:['worker'])){
				if(renderer==='page'){
					await commands.navigate(url.replace('display=worker','display=page'));
					await poll(()=>commands.eval(stateExpression),'page renderer real desktop',90000);await pause(2000);
					const welcome=await commands.eval(`(()=>{const e=document.querySelector('.vo-welcome-primary');if(!e)return null;const r=e.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()`);
					if(welcome){const {x,y}=JSON.parse(welcome);await commands.click(x,y);await pause(400);}
				}
				await loadFixture();
				for(const dpr of [1,2]){
					await commands.resize(width,height,dpr);await wait();
					assert.equal(await commands.eval('devicePixelRatio'),dpr);
					const name=join(out,browser+'-'+dpr+'x'+(renderer==='page'?'-page':''));
					const inspect=async(label)=>{
						await writeFile(name+'-'+label+'-live.png',Buffer.from(await commands.shot(),'base64'));
						await writeFile(name+'-'+label+'-pre-session.json',await logSession());
						try{
							const data=await evaluateTask('window.screenshooterReadback.readDesktop(false)','raw desktop surface');
							for(const [i,source] of data.sources.entries()){
								await writeFile(name+'-'+label+'-surface-'+i+'.png',Buffer.from(source.png.split(',')[1],'base64'));delete source.png;
							}
							await writeFile(name+'-'+label+'-surface.json',JSON.stringify(data,null,2));
							console.log('surface',browser,dpr,renderer,label,JSON.stringify(data));
							const full=await evaluateTask('window.screenshooterReadback.readDesktop(true)','composed desktop');
							await writeFile(name+'-'+label+'-composed.png',Buffer.from(full.composed.png.split(',')[1],'base64'));delete full.composed.png;
							for(const source of full.sources)delete source.png;
							await writeFile(name+'-'+label+'.json',JSON.stringify(full,null,2));
							console.log('desktop',browser,dpr,renderer,label,JSON.stringify(full));
						}catch(error){console.error('readback failed',browser,dpr,renderer,label,error.message);}
						await writeFile(name+'-'+label+'-session.json',await logSession());
					};
					await inspect('initial');
					if(process.env.SCREENSHOOTER_PACKET_TRACE==='1'){
						const session=`[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}}).contentWindow.vibeosSession`;
						const reloaded=await commands.eval(`(async()=>JSON.stringify(await (${session}).spawn(['xfdesktop','--reload'],{nativeOnly:true})))()`);
						console.log('xfdesktop reload',reloaded);
						await pause(5000);await inspect('reloaded');
						const packetFiles=(await import('node:fs/promises')).readdir(join(out,'packets'));
						const names=(await packetFiles).sort((a,b)=>Number(a.split('-')[1])-Number(b.split('-')[1]));
						const first=names[0],id=first?.split('-')[0];
						const matching=names.filter(n=>n.split('-')[0]===id);
						if(matching.length){
							const replay=await evaluateTask('window.screenshooterReadback.replayPackets('+JSON.stringify(matching)+')','packet replay');
							for(const result of replay){await writeFile(join(out,'packets',result.file+'.png'),Buffer.from(result.png.split(',')[1],'base64'));delete result.png;}
							await writeFile(name+'-packet-replay.json',JSON.stringify(replay,null,2));console.log('packet replay',JSON.stringify(replay));
						}
						return;
					}

					try{
						const fixture=await evaluateTask('window.screenshooterReadback.readbackFixture('+dpr+')','known nonblack frame');
						for(const key of ['normal','transferred'])delete fixture[key].png;
						await writeFile(name+'-fixture.json',JSON.stringify(fixture,null,2));
						console.log('fixture',browser,dpr,renderer,JSON.stringify(fixture));
					}catch(error){console.error('fixture failed',browser,dpr,renderer,error.message);process.exitCode=1;}
					await commands.resize(width-16,height-16,dpr);await wait();
					await commands.resize(width,height,dpr);await wait();
					await inspect('resized');
				}
			}
			return;
		}
		const launched=await commands.eval(`(async()=>{const f=[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}});const s=f.contentWindow.vibeosSession;return JSON.stringify(await (${mode==='native'?'s.launchNative(["xfce4-screenshooter"])':'s.spawn(["xfce4-screenshooter"],{nativeOnly:true})'}));})()`);
		console.log('launched',browser,scale,mode,launched);
		const snapshot = `(()=>JSON.stringify([...document.querySelectorAll('.vo-window, [data-native-port], .vo-gtk-surface, [role=dialog]')].filter(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height).map(e=>({cls:e.className,title:e.getAttribute('title'),text:e.textContent.slice(0,160),rect:e.getBoundingClientRect().toJSON(),dataset:{...e.dataset},html:e.outerHTML.slice(0,600)}))))()`;
		await pause(10000);
		const nodes=await commands.eval(snapshot);
		await writeFile(prefix+'-nodes.json',nodes);
		await screenshot('region');
		console.log('captured',browser,scale,mode,nodes.slice(0,1600));
		const logs=await commands.eval(`(()=>JSON.stringify([...document.querySelectorAll('iframe')].map(f=>({src:f.src,logs:f.contentWindow?.vibeosGtkLog,lines:f.contentWindow?.vibeosSession?.lines}))))()`);
		await writeFile(prefix+'-session.json',logs);
		if(mode==='wasm'){
			const region=JSON.parse(nodes).find(e=>e.dataset.gtkProgram==='xfce4-screenshooter'&&e.cls.startsWith('vo-window'));
			assert.ok(region,'live wasm region dialog');
			await commands.click(Math.round(region.rect.x+region.rect.width*0.467),Math.round(region.rect.bottom-48));
			await poll(async()=>JSON.parse(await commands.eval(snapshot)).some(e=>e.dataset.gtkProgram==='xfce4-screenshooter'&&e.text.trim()==='Preferences'),'wasm preferences',10000);
			await pause(500);await screenshot('preferences');await writeFile(prefix+'-preferences-nodes.json',await commands.eval(snapshot));
		}else{
			const button=await commands.eval(`(()=>{const e=[...document.querySelectorAll('button')].find(e=>e.textContent.trim().replace('_','')==='Preferences');if(!e)return null;const r=e.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()`);
			if(button){const {x,y}=JSON.parse(button);await commands.click(x,y);await pause(1200);await screenshot('preferences');await writeFile(prefix+'-preferences-nodes.json',await commands.eval(snapshot));}
			if(process.env.SCREENSHOOTER_FIXTURES==='1'||process.env.SCREENSHOOTER_BEHAVIOR==='1'){
				const clickText=async(label)=>{const pos=await commands.eval(`(()=>{const e=[...document.querySelectorAll('.vo-window.vo-active button')].find(e=>e.textContent.trim()===${JSON.stringify(label)});if(!e)return null;const r=e.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()`);if(pos){const {x,y}=JSON.parse(pos);await commands.click(x,y);return true;}return false;};
				if(process.env.SCREENSHOOTER_BEHAVIOR==='1'){
					const edited=await commands.eval(`(()=>{const active=document.querySelector('.vo-window.vo-active');const add=[...active.querySelectorAll('button')].find(e=>e.title==='Add custom action'||e.getAttribute('aria-label')==='Add custom action');if(!add)return JSON.stringify({error:'no Add button',buttons:[...active.querySelectorAll('button')].map(e=>({title:e.title,text:e.textContent}))});add.click();const fields=[...active.querySelectorAll('input.g-entry-text')];if(fields.length!==2||fields.some(e=>e.disabled))return JSON.stringify({error:'entry not enabled',fields:fields.map(e=>e.outerHTML)});for(const [i,value] of ['Screenshooter fixture','echo %f'].entries()){fields[i].value=value;fields[i].dispatchEvent(new Event('input',{bubbles:true}));}return JSON.stringify({ok:true});})()`);
					assert.equal(JSON.parse(edited).ok,true,edited);
				}
				assert.ok(await clickText('Close'),'preferences closes');
				if(process.env.SCREENSHOOTER_BEHAVIOR==='1'){
					const persisted=await poll(()=>commands.eval(`(async()=>{const f=[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}});try{const bytes=await f.contentWindow.vibeosSession.fs('read','/home/user/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-screenshooter.xml');const xml=new TextDecoder().decode(bytes);return xml.includes('Screenshooter fixture')&&xml.includes('echo %f')?xml:null;}catch{return null}})()`),'custom actions persisted before parent closes',15000);
					await writeFile(prefix+'-preferences-persisted.xml',persisted);
					console.log('preferences persisted',browser,scale);
				}
				await pause(400);await clickText('Cancel');await pause(500);
				const frameExpr=`[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}}).contentWindow.vibeosSession`;
				try{
					await commands.eval(`(async()=>await (${frameExpr}).launchNative(['xfce4-screenshooter','-f','-s','/home/user/Pictures/screenshooter-smoke.png']))()`);
					const png=await poll(()=>commands.eval(`(async()=>{try{const b=await (${frameExpr}).fs('read','/home/user/Pictures/screenshooter-smoke.png');if(!b?.length)return null;let t='';for(let i=0;i<b.length;i+=8192)t+=String.fromCharCode(...b.slice(i,i+8192));return btoa(t);}catch{return null}})()`),'native guest PNG',15000);
					await writeFile(prefix+'-capture.png',Buffer.from(png,'base64'));
					console.log('guest PNG',browser,scale,Buffer.from(png,'base64').length);
				}catch(error){process.exitCode=1;console.error('guest capture failed',browser,scale,error.message);await screenshot('capture-failure');await writeFile(prefix+'-capture-failure.json',await commands.eval(snapshot));}
				await commands.navigate(origin+'/screenshooter-test/');
				try{
					await poll(()=>commands.eval('typeof window.runSnapshotTests === "function"'),'snapshot fixture loaded',10000);
					const result=await commands.eval(`runSnapshotTests(${scale})`);
					await writeFile(prefix+'-snapshot-test.json',result);
					console.log('snapshot fixture',browser,scale,result);
					if(process.env.SCREENSHOOTER_BEHAVIOR==='1'){
						assert.equal(await commands.eval('startRegionTest()'),true);
						await commands.drag(110,100,25,30);
						const selection=JSON.parse(await poll(()=>commands.eval('regionTestResult'),'rubber band selection',5000));
						assert.deepEqual(selection,{rect:{x:25,y:30,width:86,height:71},grabbed:2,released:2,children:0});
						assert.equal(await commands.eval('startRegionTest()'),true);await commands.escape();
						const cancel=JSON.parse(await poll(()=>commands.eval('regionTestResult'),'rubber band cancel',5000));
						assert.deepEqual(cancel,{rect:null,grabbed:2,released:2,children:0});
						await writeFile(prefix+'-region-test.json',JSON.stringify({selection,cancel}));
						console.log('region fixture',browser,scale,'pass');
					}
				}catch(error){process.exitCode=1;console.error('snapshot fixture failed',browser,scale,error.message);await writeFile(prefix+'-snapshot-test.json',JSON.stringify({error:error.message}));}
			}

		}

	} finally {
		protocol?.close();
		if(child && child.exitCode===null) {
			const exited = new Promise(done=>child.once('exit',done));
			child.kill('SIGTERM');
			await Promise.race([exited,pause(3000)]);
			if(child.exitCode===null) {child.kill('SIGKILL');await exited;}
		}
		await writeFile(prefix+'-browser.log',output);
		await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
	}
}
try {
	for(const browser of ['chromium','firefox']) for(const scale of [1,2]) {
		if(process.env.SCREENSHOOTER_BROWSER && process.env.SCREENSHOOTER_BROWSER!==browser)continue;
		if(process.env.SCREENSHOOTER_SCALE && Number(process.env.SCREENSHOOTER_SCALE)!==scale)continue;
		if(process.env.SCREENSHOOTER_READBACK==='1'&&scale!==1)continue;
		try{await capture(browser,scale);}catch(error){console.error('capture failed',browser,scale,mode,error);process.exitCode=1;}
	}
} finally {
	server.close();
}
