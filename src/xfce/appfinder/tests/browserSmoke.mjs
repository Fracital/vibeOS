// Isolated widget view fixture, not the required real wasm pixel comparison.
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, mkdir, writeFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';
import { openPage } from '../../../../tooling/cdp-browser.mjs';

const dir = resolve('.parity/appfinder-browser');
const compiled = join(dir, 'compiled');
const fixture = resolve('src/xfce/appfinder/tests/browser.html');
await mkdir(dir,{recursive:true});
let resolveResult;
const server = createServer(async (request,response) => {
	try {
		const path = new URL(request.url,'http://localhost').pathname;
		if (process.env.APPFINDER_DEBUG) console.log(request.method, request.url);
		if (path === '/result' && request.method === 'POST') {
			let body = '';
			for await (const chunk of request) body += chunk;
			response.end('ok');
			if (process.env.APPFINDER_DEBUG) console.log('Result',body);
			resolveResult?.(JSON.parse(body));
			return;
		}
		if (path === '/') {
			response.setHeader('content-type','text/html');
			response.end(await readFile(fixture));
			return;
		}
		if (!path.startsWith('/compiled/') || path.includes('..')) throw Error('unknown path');
		const file = join(compiled,path.slice('/compiled/'.length));
		let data;
		for (const candidate of [file,file+'.js']) {
			try { data = await readFile(candidate); break; } catch {}
		}
		if (!data) {
			try {
				if ((await stat(join(file,'index.js'))).isFile()) {
					response.writeHead(302,{location:path+'/index.js'}); response.end(); return;
				}
			} catch {}
		}
		if (!data) throw Error('module not found');
		response.setHeader('content-type','text/javascript');
		response.end(data);
	} catch (error) { if(process.env.APPFINDER_DEBUG) console.error(request.url,error); response.statusCode=404; response.end('not found'); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const url = 'http://127.0.0.1:' + server.address().port;
if (process.env.APPFINDER_DEBUG) console.log('Fixture bound', url, 'self-check', (await fetch(url)).status);
const browsers = [
	['Chromium',process.env.CHROMIUM ?? join(homedir(),'.cache/ms-playwright/chromium-1255/chrome-linux64/chrome')],
	['Firefox',process.env.FIREFOX ?? 'firefox'],
];
async function run(name, command, scale, scene) {
	const profile = await mkdtemp(join(dir,name+'-'));
	const screenshot = join(dir,name+'-'+scale+'x-'+scene+'.png');
	const capture = scene !== 'smoke';
	let child;
	let page;
	let timer;
	try {
		let args;
		if (name === 'Chromium') args = ['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--no-proxy-server','--user-data-dir='+profile,...(scale !== 1 ? ['--force-device-scale-factor='+scale] : []),...(process.env.APPFINDER_NO_ZYGOTE === '1' ? ['--no-zygote'] : []),...(capture?['--window-size=1000,900','--screenshot='+screenshot,'--virtual-time-budget=1500']:[])];
		else {
			await writeFile(join(profile,'user.js'),'user_pref("layout.css.devPixelsPerPx", "'+scale+'.0");\n');
			args = ['--headless','--no-remote','--profile',profile,...(capture?['--window-size','1000,900','--screenshot',screenshot]:[])];
		}
		const result = new Promise((resolve,reject) => {
			resolveResult = resolve;
			timer = setTimeout(() => reject(Error(name+' '+scene+' timed out')),60000);
		});
		void result.catch(()=>{});
		const cdp = name === 'Chromium' && process.env.APPFINDER_CDP === '1';
		child = spawn(command,[...args,...(cdp?['--remote-debugging-port=0','about:blank']:[url+'/?scene='+scene])],{stdio:process.env.APPFINDER_DEBUG?'inherit':'ignore'});
		const exit = new Promise(resolve => child.once('exit',resolve));
		child.once('error',error=>resolveResult?.({error:error.message}));
		child.once('exit',code=>resolveResult?.({error:name+' exited before result: '+code}));
		if (cdp) {
			let port;
			for (let i = 0; i < 60 && !port; i++) {
				try { port = Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]); } catch {}
				if (!port) await new Promise(resolve => setTimeout(resolve,100));
			}
			assert.ok(port > 1024 && port !== 9357 && port !== 4321,'private CDP port');
			page = await openPage('http://127.0.0.1:'+port,{width:1000,height:900});
			await page.send('Emulation.setDeviceMetricsOverride',{width:1000,height:900,deviceScaleFactor:scale,mobile:false});
			console.log('CDP navigate', await page.send('Page.navigate',{url:url+'/?scene='+scene}));
			try {
				await page.waitFor('document.readyState === "complete"', 'fixture load', 5000);
				console.log('CDP document', await page.eval('({href:location.href, title:document.title, text:document.body?.innerText.slice(0,500)})'));
			} catch(error) { console.error(String(error)); }
		}
		const value = await result;
		assert.ok(!value.error,name+' '+scale+'x '+scene+': '+value.error+'; '+JSON.stringify(value.checks));
		assert.equal(value.scale,scale,name+' device scale');
		if (capture) {
			await Promise.race([exit,new Promise((_,reject)=>setTimeout(()=>reject(Error('screenshot timeout')),10000))]);
			assert.ok((await stat(screenshot)).size>0);
		}
		console.log(name+' '+scale+'x '+scene+': '+value.checks.length+' checks'+(capture?' + screenshot':''));
	} finally {
		clearTimeout(timer);
		if (page) { console.log('CDP errors',page.errors,'console',page.console); await page.close().catch(()=>{}); }
		resolveResult=undefined;
		if (child && child.exitCode===null && child.signalCode===null) {
			const exited=new Promise(resolve=>child.once('exit',resolve));
			child.kill('SIGTERM');
			await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,2000))]);
			if (child.exitCode===null && child.signalCode===null) { child.kill('SIGKILL'); await exited; }
		}
		await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
	}
}
try {
	for (const [name,command] of browsers) {
		if (process.env.APPFINDER_BROWSER && process.env.APPFINDER_BROWSER !== name) continue;
		for (const scale of [1,2]) {
			if (process.env.APPFINDER_SCALE && Number(process.env.APPFINDER_SCALE) !== scale) continue;
			for (const scene of ['smoke','expanded','collapsed','menu','preferences']) {
				if (process.env.APPFINDER_SCENE && process.env.APPFINDER_SCENE !== scene) continue;
				await run(name,command,scale,scene);
			}
		}
	}
} finally { server.close(); }
