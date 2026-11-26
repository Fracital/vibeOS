// Run with coordinator approval, through slot browser, against a PRIVATE site.
// Each engine uses one scratch browser and two DPRs. Exact pixel mismatch is a
// failed gate, but all four pairs are captured before reporting failure.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { launchBrowser, openPage, pause, decodePng } from '../../../../tooling/cdp-browser.mjs';
import { cropPng, savePair, compareExact } from './diff.mjs';

const out=resolve('.parity/vgtk-pixel'), site=join(out,'site'), results=join(out,'results');
await mkdir(results,{recursive:true});
const provenance=JSON.parse(await readFile(join(out,'provenance.json'),'utf8'));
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
		res.end(await readFile(found));
	}catch(error){res.statusCode=404;res.end(String(error));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port+'/';
async function port() {
	const s=netServer();
	await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
	const p=s.address().port;await new Promise(resolve=>s.close(resolve));
	if(p===9357||p===4321)return port();
	return p;
}
async function firefox(debugPort) {
	const profile=await mkdtemp(join(out,'firefox-'));
	const child=spawn(process.env.VIBEOS_FIREFOX??'firefox',['--headless','--no-remote','--profile',profile,'--remote-debugging-port',String(debugPort),'about:blank'],{stdio:'ignore'});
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
			async scale(dpr){await send('browsingContext.setViewport',{context,viewport:{width:1024,height:768},devicePixelRatio:dpr});},
			async screenshot(){const {data}=await send('browsingContext.captureScreenshot',{context,origin:'viewport'});return Buffer.from(data,'base64');},
		},close:async()=>{try{await send('session.end');}finally{await cleanup();}}};
	}catch(error){await cleanup();throw error;}
}
async function chromium(debugPort){
	const browser=await launchBrowser(debugPort,'vgtk-pixel');
	const page=await openPage(browser.endpoint,{width:1024,height:768});
	page.scale=dpr=>page.send('Emulation.setDeviceMetricsOverride',{width:1024,height:768,deviceScaleFactor:dpr,mobile:false});
	return {version:browser.version,page,close:async()=>{try{await page.close();}finally{await browser.close();}}};
}
async function poll(label,fn,accept=Boolean,timeout=120000){
	const deadline=Date.now()+timeout;let last;
	do{try{last=await fn();if(accept(last))return last;}catch(error){last=String(error);}await pause(200);}while(Date.now()<deadline);
	throw Error('Timed out '+label+': '+JSON.stringify(last));
}
const session='document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';
async function capture(page,engine,dpr,version){
	await page.scale(dpr);await page.goto(origin);
	await poll('desktop boot',()=>page.eval('document.querySelector("#vibeos-root")?.dataset.booted'),v=>v==='true');
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native session and WM',()=>page.eval(`(async()=>{const s=${session};if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`));
	console.log(engine,dpr,'native session ready');
	assert.equal(await page.eval('devicePixelRatio'),dpr);
	// Force real Broadway backing scale via its existing setting, not a CSS zoom.
	const setting=await page.eval(`(async()=>{const s=${session};const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);})()`);
	console.log(engine,dpr,'scale setting',JSON.stringify(setting));
	await pause(1200);
	await page.eval(`(()=>{const s=${session};window.vgtkPixelLines=[];window.vgtkPixelPid=s.spawn(['gtk-client','--theme','Arc','--font','DejaVu Sans 10'],{onOutput:(fd,line)=>window.vgtkPixelLines.push(String(line))}).pid;return window.vgtkPixelPid;})()`);
	const lines=await poll('GTK reference ready',()=>page.eval('window.vgtkPixelLines.join("\\n")'),v=>typeof v==='string'&&v.includes('VGTK_PIXEL ready'));
	const settings=/VGTK_PIXEL settings ([^|]+)\|([^|]+)\|(\d+)/.exec(lines);
	assert.ok(settings,'GTK reference settings metadata');
	assert.equal(settings[1],provenance.theme);assert.equal(settings[2],provenance.font);assert.equal(Number(settings[3]),dpr,'actual GTK scale');
	const allocations=Object.fromEntries([...lines.matchAll(/VGTK_PIXEL widget (\w+) (-?\d+) (-?\d+) (\d+) (\d+)/g)].map(m=>[m[1],m.slice(2).map(Number)]));
	const bounds=await poll('GTK reference canvas',()=>page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='vgtk pixel reference');const canvas=w?.querySelector('.vo-gtk-holder canvas');if(!canvas||!canvas.getClientRects().length)return null;const r=canvas.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backingWidth:canvas.width,backingHeight:canvas.height};})()`));
	assert.equal(bounds.backingWidth,Math.round(bounds.width*dpr),'GTK backing width');
	assert.equal(bounds.backingHeight,Math.round(bounds.height*dpr),'GTK backing height');
	await pause(350);
	// Copy the actual Broadway backing store at its native resolution. The
	// full desktop may cover the original frame while its shell is starting.
	const backing=await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='vgtk pixel reference');const c=w?.querySelector('.vo-gtk-holder canvas');if(!c)throw Error('Missing Broadway canvas');const copy=document.createElement('canvas');copy.width=c.width;copy.height=c.height;const ctx=copy.getContext('2d');ctx.drawImage(c,0,0);const bytes=ctx.getImageData(0,0,copy.width,copy.height).data;let opaque=0;const colors=new Set();for(let i=0;i<bytes.length;i+=4){if(bytes[i+3]===255)opaque++;if(colors.size<64)colors.add(bytes[i]+','+bytes[i+1]+','+bytes[i+2]+','+bytes[i+3]);}if(opaque<copy.width*copy.height*.9||colors.size<8)throw Error('Broadway canvas not painted: '+opaque+' opaque pixels, '+colors.size+' colors');copy.id='vgtk-pixel-reference';Object.assign(copy.style,{position:'fixed',left:${bounds.x}+'px',top:${bounds.y}+'px',width:${bounds.width}+'px',height:${bounds.height}+'px',zIndex:'2147483647',margin:'0',padding:'0',border:'0',pointerEvents:'none'});document.body.append(copy);return {opaque,colors:colors.size,png:copy.toDataURL('image/png')};})()`);
	await pause(150);
	const reference=cropPng(await page.screenshot(),bounds,dpr);
	const raw=Buffer.from(backing.png.split(',')[1],'base64');
	await writeFile(join(results,engine+'-'+dpr+'x-backing.png'),raw);
	const backingCheck=compareExact(decodePng(raw),reference).report;
	assert.ok(backingCheck.identical,'Reference screenshot differs from actual Broadway backing store');
	await page.eval('document.querySelector("#vgtk-pixel-reference").remove()');
	const candidateMetadata=await page.eval(`(async()=>{const module=await import('/vgtk-fixture/candidate.js');return module.renderCandidate(${bounds.x},${bounds.y});})()`);
	assert.equal(candidateMetadata.theme,settings[1]);assert.equal(candidateMetadata.font,settings[2]);assert.equal(candidateMetadata.scale,dpr);assert.equal(candidateMetadata.fontLoaded,true);
	const candidate=cropPng(await page.screenshot(),candidateMetadata.bounds,dpr);
	const prefix=join(results,engine+'-'+dpr+'x');
	const whole=await savePair(prefix+'-window',reference,candidate);
	const report={engine,version,dpr,provenance,reference:{settings:{theme:settings[1],font:settings[2],scale:Number(settings[3])},bounds,allocations,paintedPixels:backing.opaque,colorCountAtLeast:backing.colors,backingCheck},candidate:candidateMetadata,whole};
	await writeFile(prefix+'.json',JSON.stringify(report,null,2));
	console.log(engine,dpr,JSON.stringify(whole),'unsupported declarations',candidateMetadata.unsupported.length);
	await page.eval(`(()=>{const s=${session};s.kill(window.vgtkPixelPid,15);return true;})()`).catch(()=>{});
	return report;
}
const outcomes=[];
try{
	for(const engine of ['chromium','firefox']){
		if(process.env.VGTK_BROWSER&&process.env.VGTK_BROWSER.toLowerCase()!==engine)continue;
		const browser=await (engine==='chromium'?chromium:firefox)(await port());
		try{
			for(const dpr of [1,2]){
				if(process.env.VGTK_DPR&&Number(process.env.VGTK_DPR)!==dpr)continue;
				try{outcomes.push(await capture(browser.page,engine,dpr,browser.version));}
				catch(error){const entry={engine,dpr,error:String(error.stack??error)};outcomes.push(entry);console.error(entry.error);}
			}
		}finally{await browser.close();}
	}
}finally{
	server.close();
	await writeFile(join(results,'summary.json'),JSON.stringify(outcomes,null,2));
}
assert.ok(outcomes.length>0&&outcomes.every(r=>r.whole?.identical),'Exact pixel gate failed or capture incomplete. See private results/summary.json.');
