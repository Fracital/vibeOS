// Actual staged iceauth.wasm in the unmodified shared session runtime.
// Copy the staged www into private .parity/staged-session-oracle first,
// with SHA256 verification before and after copying.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, join } from 'node:path';
import { launchBrowser, openPage } from '../../../../tooling/cdp-browser.mjs';
import { writeAuthEntries } from '../iceauth-file.ts';
const root = resolve(process.env.SESSION_WASM_ORACLE ?? '.parity/staged-session-oracle');
const out = resolve('.parity/session-evidence');
await mkdir(out,{recursive:true});
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.json':'application/json'};
const server = createServer((req,res)=>{
	const path = resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
	const file = path === root ? join(root,'index.html') : path;
	try {
		if (!file.startsWith(root+'/') || !statSync(file).isFile()) throw Error();
		res.writeHead(200,{'Content-Type':mime[extname(file)]??'application/octet-stream','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'credentialless','Cache-Control':'no-store'});
		createReadStream(file).pipe(res);
	} catch { res.writeHead(404).end(); }
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port = Number(process.env.SESSION_CDP_PORT ?? 9561);
let browser,page;
try {
	browser = await launchBrowser(port,'session-pipe');
	page = await openPage(browser.endpoint);
	await page.goto('http://127.0.0.1:'+server.address().port+'/?fresh=1');
	await page.waitFor('window.vibeosSession && Promise.race([window.vibeosSession.ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),250))])','real session ready',120000,v=>v===true);
	const result = await page.eval(`(async()=>{
		const s=window.vibeosSession;
		const run=async argv=>{
			const stdout=[],stderr=[];
			const {pid}=s.spawn(argv,{pipe:(fd,bytes)=>(fd===1?stdout:stderr).push(...bytes)});
			const status=await s.kernel.exited(pid);
			return {status,stdout,stderr};
		};
		const file='/tmp/iceauth-parity';
		const add=await run(['iceauth','-q','-f',file,'add','ICE','""','network','MIT-MAGIC-COOKIE-1','00017f80ff']);
		const extract=await run(['iceauth','-q','-f',file,'extract','-','protoname=ICE']);
		const list=await run(['iceauth','-q','-f',file,'list']);
		const bytes=Array.from(await s.fs('read',file));
		return {add,extract,list,bytes};
	})()`);
	await writeFile(join(out,'staged-iceauth-pipe.json'),JSON.stringify(result,null,2)+'\n');
	const expected=writeAuthEntries([{protocolName:'ICE',protocolData:new Uint8Array(),networkId:'network',authName:'MIT-MAGIC-COOKIE-1',authData:Uint8Array.of(0,1,127,128,255)}]);
	assert.equal(result.add.status,0);
	assert.equal(result.extract.status,0);
	assert.equal(result.list.status,0);
	assert.deepEqual(result.bytes,[...expected],'wasm authority bytes');
	assert.deepEqual(result.extract.stdout,[...expected],'wasm pipe bytes');
	assert.equal(Buffer.from(result.list.stdout).toString(),'ICE "" network MIT-MAGIC-COOKIE-1 00017f80ff\n');
	console.log('PASS actual staged wasm iceauth binary guest pipe and authority file:',expected.length,'bytes');
} finally {
	if(page) {
		await writeFile(join(out,'staged-iceauth-browser-log.txt'),JSON.stringify({errors:page.errors,console:page.console,session:await page.eval('window.vibeosSession?.lines').catch(()=>[])},null,2));
		await page.close();
	}
	await browser?.close();
	server.close();
}
