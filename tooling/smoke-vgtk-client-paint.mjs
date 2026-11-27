// Exercise the real complete-client producer and Cairo paint group through
// the WM host. Requires the composed producer branch (0a486891 or later).
// Reference pixels are an independently constructed single backing, not a
// screenshot of the semantic DOM and not the frozen app oracle.
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {launchBrowser,openPage,pause,decodePng} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
if(ff&&(process.env.VIBEOS_FIREFOX_HEADED!=='1'||!process.env.DISPLAY||/^:10(?:\.|$)/.test(process.env.DISPLAY)))throw Error('Firefox requires headed private Xvfb');
const url=process.env.VIBEOS_TEST_URL??'http://127.0.0.1:4617/';
const out=process.env.VIBEOS_WM_OUT??'.parity/client-paint-host';
mkdirSync(out,{recursive:true});
let browser,firefox,page;
const countFrame=(a,b,r,dpr)=>{
	assert.deepEqual([a.width,a.height],[b.width,b.height]);
	let frame=0,left=0,right=0;
	for(let y=r.y*dpr;y<(r.y+r.height)*dpr;y++)for(let x=r.x*dpr;x<(r.x+r.width)*dpr;x++){
		const i=(y*a.width+x)*4;
		if(a.data.readUInt32LE(i)===b.data.readUInt32LE(i))continue;
		frame++;
		if(y>=(r.y+r.height-12)*dpr){
			if(x<(r.x+12)*dpr)left++;
			if(x>=(r.x+r.width-12)*dpr)right++;
		}
	}
	return {frame,left,right};
};
try {
	if(ff){
		firefox=await startFirefox({port:9788,width:1280,height:850,onError:console.error});
		page={eval:firefox.evaluate,goto:url=>firefox.send('browsingContext.navigate',{context:firefox.context,url,wait:'complete'}),
			resize:(w,h,dpr)=>firefox.send('browsingContext.setViewport',{context:firefox.context,viewport:{width:w,height:h},devicePixelRatio:dpr}),
			shot:async()=>Buffer.from((await firefox.send('browsingContext.captureScreenshot',{context:firefox.context})).data,'base64'),
			click:async(x,y)=>{await firefox.move(x,y);await firefox.press();await firefox.release()},
			key:async value=>firefox.keys([{type:'keyDown',value},{type:'keyUp',value}])};
	}else{
		browser=await launchBrowser(9787,'client-paint-host');
		const p=await openPage(browser.endpoint);
		page={...p,shot:p.screenshot,resize:(w,h,dpr)=>p.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:dpr,mobile:false}),
			key:async value=>{const tab=value==='\uE004';for(const type of ['keyDown','keyUp'])await p.send('Input.dispatchKeyEvent',{type,key:tab?'Tab':value,code:tab?'Tab':'Key'+value.toUpperCase(),windowsVirtualKeyCode:tab?9:value.toUpperCase().charCodeAt(0),...(type==='keyDown'&&!tab?{text:value}:{})})}};
	}
	for(const dpr of [1,2]){
		await page.resize(1280,850,dpr);
		await page.goto(url+'favicon.png');
		await pause(300);
		await page.eval(`(async()=>{document.open();document.write('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="vibeos-root"></div></body></html>');document.close();
			await import('/src/dom/page.css');const {bootDesktop}=await import('/src/dom/desktop.ts');window.fixtureApi=bootDesktop();return Boolean(fixtureApi)})()`);
		await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		if(ff)await firefox.focusContent();else await page.send('Page.bringToFront');
		await page.resize(1280,850,dpr);
		assert.deepEqual(await page.eval('[innerWidth,innerHeight,devicePixelRatio]'),[1280,850,dpr]);
		assert.equal(await page.eval('document.hasFocus()'),true);
		// Test the real renderer and the exact peer producer, not just the
		// structural WM stub. An independent single backing is the oracle.
		const frame=await page.eval(`(async()=>{
			const {ClientPaintGroup}=await import('/src/vgtk/theme/clientPaintGroup.ts');
			const {createClientPaintProducer,publishClientRaster}=await import('/src/vgtk/theme/clientPaintProducer.ts');
			window.actualGroup=ClientPaintGroup;window.actualProducer=createClientPaintProducer;window.actualPublish=publishClientRaster;
			window.rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};
			window.realWindow=fixtureApi.openWindow({title:'Complete native client',x:234,y:169,width:813,height:493,render(){}});realWindow.focus();
			const holder=document.createElement('div');holder.className='vo-gtk-holder';
			const backing=document.createElement('canvas');backing.className='vo-gtk-surface';holder.append(backing);realWindow.content.append(holder);realWindow.content.classList.add('vo-gtk-content');
			const width=realWindow.content.clientWidth*devicePixelRatio,height=realWindow.content.clientHeight*devicePixelRatio,half=Math.floor(realWindow.content.clientWidth/2)*devicePixelRatio;
			backing.width=width;backing.height=height;backing.style.width=width/devicePixelRatio+'px';backing.style.height=height/devicePixelRatio+'px';
			const ctx=backing.getContext('2d'),data=ctx.createImageData(width,height);
			for(let y=0;y<height;y++)for(let x=0;x<width;x++){
				const a=x<half?[206,206,206,255]:[246,245,244,255];const i=(y*width+x)*4;
				// An opaque raw raster includes distinct device-pixel edges,
				// including the rounded bottom corners. The expected surface
				// is computed directly, not captured from the semantic DOM.
				if(y>=height-16*devicePixelRatio&&x<32*devicePixelRatio){const k=(x+y)%3;data.data.set([15+k*70,65+k*40,120+k*20,255],i)}
				else data.data.set(a,i);
			}
			ctx.putImageData(data,0,0);
			return {rect:rect(realWindow.element),width,height,half};
		})()`);
		await pause(200);
		const expectedReal=await page.shot();
		const actual=await page.eval(`(()=>{
			realWindow.content.replaceChildren();realWindow.content.classList.remove('vo-gtk-content');
			const root=document.createElement('div');root.style.cssText='display:flex;width:100%;height:100%;position:relative;background:rgb(246,245,244)';
			const left=document.createElement('div');left.style.cssText='width:'+Math.floor(realWindow.content.clientWidth/2)+'px;height:100%;flex:none;background:rgb(206,206,206)';
			const right=document.createElement('div');right.style.cssText='flex:1;height:100%;background:rgb(246,245,244)';
			const raster=document.createElement('canvas');const scale=devicePixelRatio,w=32*scale,h=16*scale;const pixels=new Uint8Array(w*h*4);
			raster.width=w;raster.height=h;raster.style.cssText='position:absolute;left:0;bottom:0;width:32px;height:16px';
			const offsetY=realWindow.content.clientHeight*scale-h;
			for(let y=0;y<h;y++)for(let x=0;x<w;x++){const k=(x+y+offsetY)%3;pixels.set([120+k*20,65+k*40,15+k*70,255],(y*w+x)*4);}
			root.append(left,right,raster);realWindow.content.append(root);
			window.realProducer=actualProducer(root);actualPublish(raster,w,h,pixels);
			const snap=realProducer.snapshot();if(!snap)return {error:'producer refused supported fixture',root:getComputedStyle(root).cssText};
			const unsupported=document.createElement('span');unsupported.textContent='browser glyphs';root.append(unsupported);
			const refused=realProducer.snapshot()===undefined;unsupported.remove();if(!refused)throw Error('partial snapshot accepted');
			const host=realWindow.attachClientPaint(root),token=host.beginFrame();const group=new actualGroup(snap.width,snap.height);group.compose(snap.layers);
			const ok=host.presentComplete(token,group);const state=realWindow.content.classList.contains('vo-client-paint-ready');
			window.realDispose=()=>{host.dispose();realProducer.dispose();realWindow.close();};
			return {ok,state,scale:snap.scale,width:snap.width,height:snap.height,layers:snap.layers.map(l=>l.kind)};
		})()`);
		assert.deepEqual(actual,{ok:true,state:true,scale:dpr,width:frame.width,height:frame.height,layers:['solid','solid','solid','raster']});
		await pause(200);
		const actualReal=await page.shot();
		const realDiff=countFrame(decodePng(expectedReal),decodePng(actualReal),frame.rect,dpr);
		writeFileSync(out+'/'+engine+'-'+dpr+'x-real-reference.png',expectedReal);
		writeFileSync(out+'/'+engine+'-'+dpr+'x-real-grouped.png',actualReal);
		assert.deepEqual(realDiff,{frame:0,left:0,right:0});
		await page.eval('realDispose()');
		const record={engine,dpr,frame,actual,realDiff};
		writeFileSync(out+'/'+engine+'-'+dpr+'x.json',JSON.stringify(record,null,2)+'\n');console.log(JSON.stringify(record));
	}
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
