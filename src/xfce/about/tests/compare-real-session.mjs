import {cropPng, compareExact, savePair, encodePng} from '../../../vgtk/tests/pixel/diff.mjs';
import {createServer} from 'node:http';
import {createReadStream, writeFileSync} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import {createConnection, createServer as createTCP} from 'node:net';
import assert from 'node:assert/strict';
import {launchBrowser, openPage, pause, decodePng} from '../../../../tooling/cdp-browser.mjs';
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
const dpr=Number(process.env.QUERY_DPR??1);
const title='About the Xfce Desktop Environment';
const out='.parity/about-'+browser+'-'+dpr+'x';
const boundsExpr=native=>`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(title)});const c=w?.querySelector(${JSON.stringify(native?'[data-native-port="about"]':'.vo-gtk-holder canvas')});if(!c||!c.getClientRects().length)return null;const r=c.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,backingWidth:c.width,backingHeight:c.height};})()`;
async function poll(label,expr,ms=90000){const start=Date.now();let state;while(Date.now()-start<ms){try{state=await page.eval(expr);if(state)return state;}catch(e){state=String(e);}await pause(200);}throw Error(label+': '+JSON.stringify(state));}
async function go(url,native){
 await page.goto(url);
 await poll('session',`(async()=>{const s=${sessionExpr};if(!s?.kernel)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`);
 await poll('boot splash gone','!document.getElementById("vo-loader") || getComputedStyle(document.getElementById("vo-loader")).opacity === "0"');
 await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 if(browser==='Firefox'){await host.focusContent();await poll('Firefox content focus','document.hasFocus()');}
 const setting=await page.eval(`(async()=>{const s=${sessionExpr};const p='/'+'Vibeos/RenderAtScreenResolution';const current=await s.xfconfQuery(['-c','xsettings','-p',p]);return await s.xfconfQuery(['-c','xsettings','-p',p,...(current.code===0?[]:['-n','-t','bool']),'-s','true']);})()`);
 console.log('scale setting',setting);
 await pause(1000);
 console.log('launch',native,await page.eval(`(async()=>{const s=${sessionExpr};return ${native?"await s.launchNative(['xfce4-about'])":"s.spawn(['xfce4-about']).pid"};})()`));
 const b=await poll('about window',boundsExpr(native));console.log('bounds',native,b);await page.move(b.x+b.width-24,b.y+25);await pause(1500);
 if(!native){assert.equal(b.backingWidth,Math.round(b.width*dpr));assert.equal(b.backingHeight,Math.round(b.height*dpr));}
 assert.equal(await page.eval('devicePixelRatio'),dpr);return b;
}
async function capture(native,tab){
 if(browser==='Firefox')await host.send('browsingContext.activate',{context:host.context});
 await pause(800);const active=await page.eval(`[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(title)})?.classList.contains('vo-active')`);assert.equal(active,true,'about window must be active: '+tab);const focus=await page.eval('({document:document.hasFocus(),element:document.activeElement?.className})');console.log('focus',native,tab,focus);assert.equal(focus.document,true,'browser content must be focused: '+tab);const cur=await page.eval(boundsExpr(native));const png=await page.screenshot();const crop=cropPng(png,cur,dpr);
 writeFileSync(out+'-'+(native?'native':'wasm')+'-'+tab+'-full.png',png);
 if(!native){const raw=await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(title)});return w.querySelector('.vo-gtk-holder canvas').toDataURL('image/png');})()`);const actual=decodePng(Buffer.from(raw.split(',')[1],'base64'));const check=compareExact(actual,crop).report;console.log('backing check',tab,check);if(!check.identical){writeFileSync(out+'-backing-'+tab+'.png',Buffer.from(raw.split(',')[1],'base64'));if(check.diffBounds.y < cur.height*dpr-16*dpr)throw Error('reference client obscured beyond WM bottom edge');}}
 return crop;
}
async function clickTab(native,name,b){
 if(native){const pos=await page.eval(`(()=>{const el=[...document.querySelectorAll('[data-native-port="about"] [role="tab"]')].find(el=>el.textContent.trim()===${JSON.stringify(name)});if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);if(!pos)throw Error('missing native tab '+name);await page.click(pos.x,pos.y);}
 else await page.click(b.x+{About:48,Credits:122,Copyright:208}[name],b.y+25);
 await page.move(b.x+b.width-24,b.y+25);
}
try{
 if(browser==='Chromium'){host=await launchBrowser(port,'about-parity');page=await openPage(host.endpoint,{width:1280,height:900});await page.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:dpr,mobile:false});page.move=(x,y)=>page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});}
 else{host=await startFirefox({port,width:1280,height:900,onError:e=>errors.push(e)});await host.send('browsingContext.setViewport',{context:host.context,viewport:{width:1280,height:900},devicePixelRatio:dpr});page={eval:host.evaluate,goto:url=>host.send('browsingContext.navigate',{context:host.context,url,wait:'none'}),screenshot:async()=>Buffer.from((await host.send('browsingContext.captureScreenshot',{context:host.context,origin:'viewport'})).data,'base64'),move:host.move,click:async(x,y)=>{await host.move(x,y);await host.press();await host.release();}};}
 const tabs=['About','Credits','Copyright'];const a=await go(refServer.url+'/',false);const reference={};
 for(const tab of tabs){if(tab!=='About')await clickTab(false,tab,a);reference[tab]=await capture(false,tab);if(tab!=='About')assert.ok(!compareExact(reference.About,reference[tab]).report.identical,'reference tab did not change');writeFileSync(out+'-wasm-'+tab+'.png',encodePng(reference[tab]));}
 const b=await go(candidateServer.url+'/?native-about=1&native-xfconf-query=1&kernel=worker',true);const reports={};
 for(const tab of tabs){if(tab!=='About')await clickTab(true,tab,b);const candidate=await capture(true,tab);reports[tab]=await savePair(out+'-'+tab,reference[tab],candidate);console.log('compare',tab,reports[tab]);}
 writeFileSync(out+'.json',JSON.stringify({browser,dpr,reference:a,candidate:b,reports},null,2));if(Object.values(reports).some(x=>!x.identical))process.exitCode=1;
}catch(error){console.error(error);try{console.log('session logs',await page?.eval(`(()=>{const s=${sessionExpr};return s?.lines?.slice(-35)??null})()`));}catch{}console.error('page errors',page?.errors??errors,'console',page?.console?.slice(-25));process.exitCode=1;
}finally{if(browser==='Chromium'){await page?.close();await host?.close();}else await host?.stop();refServer.close();candidateServer.close();}
