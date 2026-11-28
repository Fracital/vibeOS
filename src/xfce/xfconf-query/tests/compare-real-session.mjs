import {createServer} from 'node:http';
import {createReadStream, writeFileSync} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import {createConnection, createServer as createTCP} from 'node:net';
import assert from 'node:assert/strict';
import {launchBrowser, openPage, pause} from '../../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../../tooling/xfwm-firefox-bidi.mjs';
const browser = process.env.QUERY_BROWSER;
assert.ok(['Chromium','Firefox'].includes(browser));
const ref = resolve(process.env.QUERY_REFERENCE ?? '/home/dev/src/vibeos/.parity/ref-aefc3ef');
const candidate = resolve(process.env.QUERY_CANDIDATE ?? '.parity/candidate');
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.data':'application/octet-stream','.gz':'application/octet-stream'};
async function serve(root) {
	const server=createServer(async(req,res)=>{
		res.setHeader('Cross-Origin-Opener-Policy','same-origin');
		res.setHeader('Cross-Origin-Embedder-Policy','credentialless');
		res.setHeader('Cross-Origin-Resource-Policy','same-origin');
		res.setHeader('Cache-Control','no-store');
		try {
			let file=resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
			if(!file.startsWith(root+'/')&&file!==root)throw Error('bad path');
			let s=await stat(file);
			if(s.isDirectory()){file=resolve(file,'index.html');s=await stat(file);}
			res.setHeader('Content-Type',mime[extname(file)]??'application/octet-stream');
			res.setHeader('Content-Length',s.size);
			createReadStream(file).pipe(res);
		}catch{res.statusCode=404;res.end('not found');}
	});
	await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
	return {url:'http://127.0.0.1:'+server.address().port,close:()=>server.close()};
}
async function freePort(){
	const s=createTCP();await new Promise(r=>s.listen(0,'127.0.0.1',r));
	const p=s.address().port;await new Promise(r=>s.close(r));return p===4321||p===9357?freePort():p;
}
const refServer=await serve(ref), candidateServer=await serve(candidate);
const port=await freePort();
const errors=[];
let host, page;
const sessionExpr='document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
const suite=async function(){
	const s=document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession;
	await s.ready;
	const out={};
	const c=['-c','vibeos-port-query-smoke'];
	const sleep=ms=>new Promise(r=>setTimeout(r,ms));
	async function until(test,label){
		const t=Date.now();
		while(!test()){if(Date.now()-t>20000)throw Error('timeout '+label);await sleep(20);}
	}
	const raw=(args)=>{
		const buffers={1:[],2:[]};
		const {pid}=s.spawn(['xfconf-query',...args],{pipe(fd,bytes){buffers[fd].push(...bytes);}});
		const text=fd=>new TextDecoder().decode(Uint8Array.from(buffers[fd]));
		const exited=s.kernel.exited(pid).then(status=>({code:(status>>8)&255,signal:status&127,stdout:text(1),stderr:text(2)}));
		return {pid,exited,text};
	};
	const run=async(name,args)=>{out[name]=await raw(args).exited;return out[name];};
	const prop=(p,...args)=>[...c,'-p',p,...args];
	await run('version',['-V']);
	await run('help',['--help']);
	await run('unknown',['--bogus']);
	await run('no-property',[]);
	await run('conflict',['-l','-n']);
	await run('create-uint',prop('/a','-n','-t','uint','-s','42'));
	await run('create-double',prop('/long','-n','-t','double','-s','1.25'));
	await run('create-array',prop('/mixed','-n','-a','-t','bool','-s','true','-t','string','-s','hello','-t','uint64','-s','18446744073709551615'));
	await run('channels',['-l']);
	await run('list',[...c,'-l']);
	await run('verbose',[...c,'-lv']);
	await run('read-double',prop('/long'));
	await run('read-array',prop('/mixed'));
	await run('missing',prop('/missing'));
	await run('set-uint',prop('/a','-s','4000000000'));
	await run('read-uint',prop('/a'));
	await run('force-array',prop('/forced','-n','-a','-t','int','-s','-17'));
	await run('read-forced',prop('/forced'));
	await run('create-bool',prop('/new','-n','-t','bool','-s','true'));
	await run('toggle',prop('/new','-T'));
	await run('read-toggled',prop('/new'));
	await run('array-to-single',prop('/mixed','-s','hello'));
	await run('wrong-type',prop('/new','-s','yes'));
	await run('set-mixed',prop('/mixed','-s','false','-s','changed','-s','8'));
	await run('read-updated-mixed',prop('/mixed'));
	await run('reset',prop('/new','-r'));
	await run('reset-read',prop('/new'));
	await run('create-child',prop('/tree/child','-n','-t','string','-s','test'));
	await run('recursive',prop('/tree','-r','-R'));
	await run('recursive-read',prop('/tree/child'));
	const monitor=raw(prop('/monitor','-m','-v'));
	try {
		await until(()=>monitor.text(1).includes('Start monitoring'),'monitor started');
		await run('monitor-set',prop('/monitor','-n','-t','bool','-s','true'));
		await until(()=>monitor.text(1).includes('set: /monitor (true)'),'monitor set');
		await run('monitor-reset',prop('/monitor','-r'));
		await until(()=>monitor.text(1).includes('reset: /monitor'),'monitor reset');
	} finally {
		s.kill(monitor.pid,2);
		out.monitor=await monitor.exited;
	}
	await run('final-reset',prop('/','-r','-R'));
	return {out,metadata:s.services.nativePorts??[],kernelWorker:!!s.kernel.spawnPage,events:s.kernel.events.filter(e=>e.kind==='spawn'&&e.name==='xfconf-query').slice(-8)};
};
const readyExpr=`(async()=>{const s=${sessionExpr};if(!s)return false;await s.ready;return {ready:true,metadata:s.services.nativePorts??[],kernelWorker:!!s.kernel.spawnPage}})()`;
const go=async(url)=>{await page.goto(url);const start=Date.now();for(;;){try{const state=await page.eval(readyExpr);if(state)return state;}catch(e){console.log('ready error',String(e));}if(Date.now()-start>90000)throw Error('session did not become ready');await pause(250);}};
try {
	if(browser==='Chromium'){
		host=await launchBrowser(port,'query-parity');
		page=await openPage(host.endpoint,{width:1280,height:900});
	}else{
		host=await startFirefox({port,width:1280,height:900,onError:e=>errors.push(e)});
		page={eval:host.evaluate,goto:url=>host.send('browsingContext.navigate',{context:host.context,url,wait:'none'})};
	}
	console.log('reference',await go(refServer.url+'/'));
	const expected=await page.eval('('+suite.toString()+')()');
	writeFileSync('.parity/'+browser+'-reference-cli.json',JSON.stringify(expected,null,2));
	console.log('reference cases',Object.keys(expected.out).length);
	console.log('candidate',await go(candidateServer.url+'/?native-xfconf-query=1&kernel=worker'));
	const actual=await page.eval('('+suite.toString()+')()');
	writeFileSync('.parity/'+browser+'-candidate-cli.json',JSON.stringify(actual,null,2));
	assert.equal(actual.kernelWorker,true);
	assert.ok(actual.metadata.some(m=>m.id==='xfconf-query'&&m.cliNames.includes('xfconf-query')));
	let failed=0;
	for(const [name,expectedValue] of Object.entries(expected.out)){
		const actualValue=actual.out[name];
		if(JSON.stringify(actualValue)!==JSON.stringify(expectedValue)){
			failed++;console.log('DIFF',name,JSON.stringify({expected:expectedValue,actual:actualValue}));
		}else console.log('PASS',name);
	}
	console.log(browser, Object.keys(expected.out).length-failed+'/'+Object.keys(expected.out).length,'byte/status matches');
	if(failed)process.exitCode=1;
}catch(error){
	console.error(error);
	try{console.log('session logs',await page?.eval(`(()=>{const s=${sessionExpr};return s?.lines?.slice(-35)??null})()`));}catch{}
	console.error('page errors',page?.errors??errors,'console',page?.console?.slice(-25));
	process.exitCode=1;
}finally{
	if(browser==='Chromium'){await page?.close();await host?.close();}else await host?.stop();
	refServer.close();candidateServer.close();
}
