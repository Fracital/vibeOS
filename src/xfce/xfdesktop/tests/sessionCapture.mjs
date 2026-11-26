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
const out = resolve('.parity/xfdesktop-session-captures', mode + '-' + (mode === 'wasm' ? 'ref-aefc3ef' : 'candidate') + (process.env.XFDESKTOP_CAPTURE_DIALOGS === '1' ? '-dialogs' : ''));
await mkdir(out, { recursive: true });
const types = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json', '.wasm':'application/wasm', '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.woff':'font/woff', '.jpg':'image/jpeg', '.webp':'image/webp' };
const server = createServer(async (req, res) => {
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
		let file = resolve(dist, '.' + path);
		assert.ok(file === dist || file.startsWith(dist + '/'));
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
const url = 'http://127.0.0.1:' + server.address().port + '/?native-xfdesktop=' + (mode === 'native' ? 1 : 0);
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
const stateExpression = `(async()=>{
	const root = document.querySelector('#vibeos-root');
	const canvas = document.querySelector('canvas[data-gtk-shell=desktop]');
	const native = document.querySelector('.vgtk-xfdesktop-monitor');
	const frame = [...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession;}catch{return false;}});
	if(!frame || document.getElementById('vo-loader') || root?.dataset.nativeShell !== 'native')return null;
	const processes=await frame.contentWindow.vibeosSession.processes();
	const wasm = processes.some(p=>p.name==='xfdesktop' && (p.runtime === undefined || p.runtime === 'wasm'));
	const node = ${mode === 'wasm' ? 'canvas' : 'native'};
	if(!node || wasm !== ${mode === 'wasm'} || !node.getBoundingClientRect().width)return null;
	const rect = node.getBoundingClientRect();
	return JSON.stringify({wasm,processes:processes.map(p=>p.name),dpr:devicePixelRatio,width:rect.width,height:rect.height,x:rect.x,y:rect.y,canvasWidth:canvas?.width,canvasHeight:canvas?.height,href:frame.contentWindow.location.href});
})()`;
const rawSurfaceExpression = `document.querySelector('canvas[data-gtk-shell=desktop]')?.toDataURL('image/png') ?? null`;
async function capture(browser, scale) {
	const profile = await mkdtemp(join(out, 'profile-'));
	const prefix = join(out, browser + '-' + scale + 'x');
	let child, protocol, commands, output = '';
	try {
		if (browser === 'chromium') {
			const executable = process.env.CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
			child = spawn(executable, ['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-timer-throttling','--disable-renderer-backgrounding','--no-first-run','--no-default-browser-check','--password-store=basic','--remote-debugging-port=0','--window-size='+width+','+height,'--force-device-scale-factor='+scale,'--user-data-dir='+profile,'about:blank'], { stdio:['ignore','pipe','pipe'] });
			child.stderr.on('data', bytes => output += bytes);
			const port = await poll(async()=> (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0], 'Chromium private port', 10000);
			const pages = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
			protocol = await Protocol.open(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
			await protocol.call('Page.enable');
			await protocol.call('Runtime.enable');
			await protocol.call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});
			commands = {
				navigate:()=>protocol.call('Page.navigate',{url}),
				eval:async expression => {
					const result = await protocol.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
					if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
					return result.result.value;
				},
				shot:async()=> (await protocol.call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,
				click:async(x,y,button='left')=>{
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
					await protocol.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button,clickCount:1});
					await protocol.call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button,clickCount:1});
				},
			};
		} else {
			await writeFile(join(profile,'user.js'), 'user_pref("layout.css.devPixelsPerPx", "'+scale+'.0");\n');
			child = spawn(process.env.FIREFOX ?? 'firefox',['--headless','--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],{stdio:['ignore','pipe','pipe']});
			child.stdout.on('data',bytes=>output+=bytes);
			child.stderr.on('data',bytes=>output+=bytes);
			const endpoint = await poll(()=>output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/)?.[1],'Firefox private BiDi',15000);
			protocol = await Protocol.open(endpoint+'/session');
			await protocol.call('session.new',{capabilities:{alwaysMatch:{acceptInsecureCerts:true}}});
			const {contexts} = await protocol.call('browsingContext.getTree',{maxDepth:0});
			const context = contexts[0].context;
			await protocol.call('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:scale});
			commands = {
				navigate:()=>protocol.call('browsingContext.navigate',{context,url,wait:'interactive'}),
				eval:async expression=>{
					const result=await protocol.call('script.evaluate',{expression,target:{context},awaitPromise:true});
					if(result.type==='exception')throw Error(JSON.stringify(result));
					return result.result.value;
				},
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
		assert.equal(state.width,width);
		assert.equal(state.height,height);
		if(mode==='wasm') {
			assert.equal(state.canvasWidth,width*scale);
			assert.equal(state.canvasHeight,height*scale);
		}
		await pause(700);
		const screenshot = async name=>writeFile(prefix+'-'+name+'.png',Buffer.from(await commands.shot(),'base64'));
		const welcome = await commands.eval(`(()=>{const e=document.querySelector('.vo-welcome-primary'); if(!e)return null;const r=e.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()`);
		if (welcome) {
			const {x,y}=JSON.parse(welcome);
			await commands.click(x,y);
			await poll(()=>commands.eval('!document.querySelector(".vo-welcome-primary")'),'welcome closed',10000);
		}
		await pause(500);
		const desktop = await commands.shot();
		await writeFile(prefix+'-desktop.png',Buffer.from(desktop,'base64'));
		if(mode==='wasm') {
			const raw=await commands.eval(rawSurfaceExpression);
			assert.ok(raw?.startsWith('data:image/png;base64,'));
			await writeFile(prefix+'-surface.png',Buffer.from(raw.split(',')[1],'base64'));
		}
		await commands.click(500,350,'right');
		const menu = await poll(()=>commands.eval(`(()=>{const nodes=[...document.querySelectorAll('.g-menu,canvas[data-gtk-temp=true]')].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'});return nodes.length?JSON.stringify(nodes.map(e=>({className:e.className,text:e.textContent,rect:e.getBoundingClientRect().toJSON()}))):null;})()`),'visible desktop menu',10000);
		await pause(350);
		const menuShot = await commands.shot();
		assert.notEqual(menuShot,desktop,'desktop menu must change the screenshot');
		await writeFile(prefix+'-root-menu.png',Buffer.from(menuShot,'base64'));
		let folderDialog = null;
		if (process.env.XFDESKTOP_CAPTURE_DIALOGS === '1') {
			// Both real menus begin at (500,350); the third item is Create Folder.
			// A real pointer action, followed by title and visible-window checks,
			// ensures a menu screenshot cannot be mistaken for a dialog capture.
			await commands.click(550,416);
			folderDialog = JSON.parse(await poll(()=>commands.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent === 'Create New Folder');if(!w||!w.getClientRects().length)return null;return JSON.stringify({title:w.querySelector('.vo-window-title').textContent,rect:w.getBoundingClientRect().toJSON()})})()`),'visible Create New Folder dialog',15000));
			await pause(350);
			await screenshot('create-folder');
		}
		await writeFile(prefix+'-metadata.json',JSON.stringify({url,state,mode,browser,scale,dist,manifestHash,menu:JSON.parse(menu),folderDialog,candidateCommit:process.env.XFDESKTOP_CANDIDATE_COMMIT??null},null,2)+'\n');
		console.log(browser+' '+scale+'x real '+mode+' desktop and menu captured');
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
		if(process.env.XFDESKTOP_BROWSER && process.env.XFDESKTOP_BROWSER!==browser)continue;
		if(process.env.XFDESKTOP_SCALE && Number(process.env.XFDESKTOP_SCALE)!==scale)continue;
		await capture(browser,scale);
	}
} finally {
	server.close();
}
