// Capture raw bytes and wait status from the shipped wasm using its session kernel.
// Run under the coordinator's browser slot, with the reference directory as argv[2].
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.argv[2];
if (!root) throw new Error('pass the staged native/session reference directory');
const cases = [
	[], ['hello', 'world'], ['-n', 'hello'], ['-e', '-E', 'a\\nb'], ['-E', 'a\\nb'],
	['-neZ', 'word'], ['-', '-n'], ['-e', 'a\\cstop', 'never'],
	['-e', '\\0\\0777\\xFF\\xg\\8\\'], ['-e', '\\a\\b\\e\\f\\n\\r\\t\\v\\\\'],
	['-e', '\\123\\400\\x1'], ['caf\u00e9', '\u2603'],
];
const page = `<!doctype html><meta charset="utf-8"><script type="module">
import { ProcKernel } from '/proc-kernel.mjs';
window.result = (async () => {
	const [index,data,programs] = await Promise.all([
		fetch('/rootfs.json').then(r=>r.json()), fetch('/rootfs.data').then(r=>r.arrayBuffer()),
		fetch('/programs.json').then(r=>r.json())
	]);
	const buffer = new SharedArrayBuffer(data.byteLength);
	new Uint8Array(buffer).set(new Uint8Array(data));
	const byPath = new Map(index.files.map(f=>[f[0],f]));
	const resolve = path => {
		const f = byPath.get(path);
		return f ? /^#!\\s*vibeos-wasm\\s+(\\S+)/.exec(new TextDecoder().decode(new Uint8Array(buffer,f[2],Math.min(256,f[3]-f[2]))))?.[1] : null;
	};
	const logs = [];
	const k = new ProcKernel({programs, rootfs:{index,buffer}, resolve, log: s=>logs.push(s), pthreadUrl:new URL('/pthread-port.js',location.href).href});
	const results = [];
	for (const args of ${JSON.stringify(cases)}) {
		const stdout=[],stderr=[];
		const out=k.openPipe({onData:b=>stdout.push(...b)}), err=k.openPipe({onData:b=>stderr.push(...b)});
		const pid=k.spawn({path:'/bin/echo',program:'busybox',argv:['echo',...args],envp:['HOME=/home/xfce','PATH=/bin:/usr/bin','TERM=xterm-256color','LANG=C.UTF-8'],cwd:'/home/xfce',fds:[{fd:1,id:out.w,flags:1},{fd:2,id:err.w,flags:1}]});
		if(pid<0)throw new Error('spawn '+pid);
		k.pageClose(out.w);k.pageClose(err.w);
		const status=await Promise.race([k.exited(pid),new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout '+JSON.stringify({args,logs}))),15000))]);
		k.pageClose(out.r);k.pageClose(err.r);
		results.push({args,stdout,stderr,waitStatus:status});
	}
	return results;
})().catch(e=>({error:String(e),stack:e.stack}));
</script>`;
const allowed = new Set(['proc-kernel.mjs','proc-worker.js','kernel-fs.mjs','kernel-proc.mjs','kernel-tty.mjs','pthread-port.js','busybox.js','busybox.wasm','rootfs.json','rootfs.data','programs.json']);
const server = createServer(async (req,res)=>{
	try {
		const name = new URL(req.url,'http://localhost').pathname.slice(1);
		const data = !name ? page : allowed.has(name) ? await readFile(join(root,name)) : null;
		res.writeHead(data == null ? 404 : 200, {
			'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
			'Content-Type': !name ? 'text/html; charset=utf-8' : name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.json') ? 'application/json' : name.endsWith('.data') ? 'application/octet-stream' : 'text/javascript',
		});
		res.end(data);
	} catch(e){res.writeHead(500);res.end(String(e));}
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
const profile = await mkdtemp('.parity/busybox-chrome-');
const child = spawn(process.env.CHROMIUM || '/home/dev/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',[
	'--headless=new','--no-sandbox','--disable-dev-shm-usage','--remote-debugging-port=0',
	'--user-data-dir='+join(process.cwd(),profile),'about:blank',
],{stdio:'ignore'});
let ws;
try {
	let port;
	for(let i=0;i<100;i++){
		try { port = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];break; } catch { await delay(100); }
	}
	if(!port)throw new Error('Chromium did not start');
	const target=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');
	ws=new WebSocket(target.webSocketDebuggerUrl); await once(ws,'open');
	let id=0; const pending=new Map();
	ws.addEventListener('message', e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){const [ok,fail]=pending.get(m.id);pending.delete(m.id);m.error?fail(m.error):ok(m.result);}});
	const send=(method,params={})=>new Promise((ok,fail)=>{pending.set(++id,[ok,fail]);ws.send(JSON.stringify({id,method,params}));});
	await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});
	let result;
	for(let i=0;i<100;i++){
		const r=await send('Runtime.evaluate',{expression:'typeof window.result !== "undefined"',returnByValue:true});
		if(r.result.value){result=await send('Runtime.evaluate',{expression:'window.result',awaitPromise:true,returnByValue:true});break;}
		await delay(100);
	}
	const rows=result?.result?.value;
	if(!Array.isArray(rows))throw new Error(JSON.stringify(result));
	const hash=createHash('sha256').update(await readFile(join(root,'busybox.wasm'))).digest('hex');
	await writeFile('src/xfce/busybox/tests/wasm-echo-reference.json',JSON.stringify({wasmSha256:hash,cases:rows},null,2).replace(/[^\x00-\x7f]/g, c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'\n');
	console.log(JSON.stringify({wasmSha256:hash,cases:rows}));
} finally {
	ws?.close();
	if(child.exitCode===null){child.kill();await once(child,'exit');}
	server.closeAllConnections();server.close();
	await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
