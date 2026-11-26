// Real daemon/CLI gate: use the frozen production reference and a protected
// staged candidate. XFSM_VERBOSE=1 must be supplied to the native boot
// environment in private staging, not as a shipped default.
// Run in an approved isolated browser slot with SESSION_NATIVE_URL set.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve, extname } from 'node:path';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';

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
		const {contexts}=await send('browsingContext.getTree');
		const context=contexts[0].context;
		await send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});
		return {
			async eval(expression){
				const r=await send('script.evaluate',{expression:'(async()=>JSON.stringify(await ('+expression+')))()',target:{context},awaitPromise:true});
				if(r.type==='exception')throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type==='undefined'?undefined:JSON.parse(r.result.value);
			},
			// Only kernel/CLI calls in this gate: no trusted keyboard or
			// pointer input. Window focus belongs to the separate RGBA gate.
			async goto(url){await send('browsingContext.navigate',{context,url,wait:'interactive'});await send('browsingContext.activate',{context});await send('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:dpr});},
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
		return {...p,async close(){try{await p.close();}finally{await browser.close();}}};
	} catch(e) {await browser.close();throw e;}
}
const getSession='(document.querySelector("iframe.vo-native-session-frame")?.contentWindow ?? window)';
const call = js => '(async()=>{const w='+getSession+';const s=w.vibeosSession;return await ('+js+')(s,w)})()';
async function capture(url,mode) {
	const p=await browserPage();
	try {
		await p.goto(url);
		// A production page has a welcome screen and hidden session iframe.
		await eventually(()=>p.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true" || !!window.vibeosSession'),'desktop or standalone session');
		await p.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		await eventually(()=>p.eval(call('(s)=>s&&Promise.race([s.ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),250))])')),'actual session ready');
		assert.equal(await p.eval('devicePixelRatio'),dpr);
		if(await p.eval('!!document.querySelector("#vibeos-root")'))
			await eventually(()=>p.eval('window.vibeosNativeShell?.state()==="native"'),'production native shell ready');
		if(mode==='wasm'){
			const pid=await p.eval(call('s=>s.spawn(["xfce4-session"],{env:{XFSM_VERBOSE:"1"}}).pid'));
			assert.ok(pid>0);
		}
		await eventually(()=>p.eval(call('async s=>{try{return String(await s.fs("text","/home/user/.xfce4-session.verbose-log")).includes("state is now XFSM_MANAGER_IDLE");}catch{return false;}}')),'manager IDLE and verbose log');
		const managers=await p.eval(call('s=>s.processes().filter(p=>p.name==="xfce4-session")'));
		assert.equal(managers.length,1);
		const pid=managers[0].pid;
		if(mode==='native')assert.equal(managers[0].runtime,'js');
		else assert.notEqual(managers[0].runtime,'js');
		const activation='xfce4-session['+pid+']: xfce4-session: Session Manager running in verbose mode.';
		const before=await p.eval(call('s=>s.lines'));
		const log=await p.eval(call('s=>s.fs("text","/home/user/.xfce4-session.verbose-log")'));
		const results=await p.eval(call(`async s=>{
			const cases=[['version',['-V'],{SESSION_MANAGER:''}],['help',['--help'],{SESSION_MANAGER:''}],['help-all',['--help-all'],{SESSION_MANAGER:''}],['help-gtk',['--help-gtk'],{SESSION_MANAGER:''}],['invalid',['--nonsense'],{SESSION_MANAGER:''}],['duplicate',['-V'],{SESSION_MANAGER:'existing'}],['verbose-version',['-V'],{XFSM_VERBOSE:'1',SESSION_MANAGER:''}],['no-bus-version',['-V'],{DBUS_SESSION_BUS_ADDRESS:'',SESSION_MANAGER:''}]];
			const results=[];
			for(const [name,args,env] of cases){let r=await s.run(['xfce4-session',...args],{env});results.push({name,...r});}
			return results;
		}`));
		const lifecycle=await p.eval(call(`async(s,w)=>{
			const pid=${pid};
			const status=await s.run(['busybox','cat','/proc/'+pid+'/status']);
			const sigpipe=typeof s.killAcknowledged==='function'?await s.killAcknowledged(pid,13):await s.kill(pid,13);
			const alive=s.processes().some(x=>x.pid===pid);
			// Launch the logout CLI through the actual kernel, not through a
			// directly invoked manager method or an invented process.
			const logout=await s.run(['xfce4-session-logout','--logout','--fast']);
			for(let i=0;i<500&&s.processes().some(x=>x.pid===pid);i++)await new Promise(r=>setTimeout(r,50));
			return {status,sigpipe,alive,logout,after:s.processes(),lines:s.lines};
		}`));
		const data={mode,kind,dpr,managers,activation,before,log,results,lifecycle};
		await writeFile(join(out,name+'-'+mode+'-main.json'),JSON.stringify(data,null,2)+'\n');
		console.log(name,mode,'PID',pid,'verbose announcements',before.filter(l=>l===activation).length,'SIGPIPE',lifecycle.sigpipe,'alive',lifecycle.alive,'logout',JSON.stringify(lifecycle.logout),'manager exited',!lifecycle.after.some(x=>x.pid===pid));
		assert.equal(before.filter(l=>l===activation).length,1,'verbose stdout exactly once');
		assert.equal(lifecycle.status.code,0);
		assert.match(lifecycle.status.stdout,new RegExp('Pid:\\s*'+pid+'(?:\\n|$)'));
		if(mode==='native')assert.equal(lifecycle.sigpipe,0);
		assert.equal(lifecycle.alive,true,'SIGPIPE killed manager');
		assert.equal(lifecycle.logout.code,0);
		assert.equal(lifecycle.logout.signal,0);
		assert.equal(lifecycle.after.some(x=>x.pid===pid),false,'manager still live');
		assert.ok(lifecycle.lines.some(l=>l.includes('xfce4-session['+pid+'] exited with status 0')),'actual boot exit status');
		for(const r of results){
			assert.equal(r.signal,0,r.name);
			assert.equal(r.code,['invalid','duplicate','no-bus-version'].includes(r.name)?1:0,r.name);
		}
		if(mode==='native'){
			const inherited=before.filter(l=>l.startsWith('xfce4-session['+pid+']:'));
			assert.ok(inherited.some(l=>l.includes('No GPG agent found')));
			assert.ok(inherited.some(l=>l.includes('No SSH authentication agent found')));
			assert.equal(lifecycle.after.some(x=>x.name==='xfce4-session'),false);
			assert.match(lifecycle.status.stdout,/VibeosRuntime:\s*js/);
		}
		return data;
	}finally{await p.close();}
}
try{
	const native=nativeUrl?await capture(nativeUrl,'native'):undefined;
	const reference=process.env.SESSION_NATIVE_ONLY ? undefined : await capture(wasmUrl,'wasm');
	if(reference&&native){
		for(const a of reference.results){
			const b=native.results.find(r=>r.name===a.name);
			assert.equal(b.stdout,a.stdout,a.name+' exact stdout');
			assert.equal(b.code,a.code,a.name+' exit status');
		}
		console.log(name,'all',reference.results.length,'explicit CLI stdout and exit statuses exact');
	}
}finally{server.close();}
