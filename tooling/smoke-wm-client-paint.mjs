// Exercise the opt-in WM host against a synchronous structural paint group.
// The reference is the same WM's single Broadway-style backing canvas.
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {launchBrowser,openPage,pause,decodePng} from './cdp-browser.mjs';
import {startFirefox} from './xfwm-firefox-bidi.mjs';

const ff=process.env.VIBEOS_WM_BROWSER==='firefox',engine=ff?'firefox':'chromium';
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
		const r=await page.eval(`(()=>{
			window.w=fixtureApi.openWindow({title:'Client paint contract',x:234,y:169,width:813,height:493,render(){}});
			w.focus();
			window.rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};
			window.stub=frame=>({width:frame.width,height:frame.height,present(canvas,scale){
				canvas.width=frame.width;canvas.height=frame.height;
				canvas.style.width=frame.width/scale+'px';canvas.style.height=frame.height/scale+'px';
				const ctx=canvas.getContext('2d',{alpha:true});
				// Distinct opaque colors on each bottom corner and a translucent
				// band simulate a complete, already composited client buffer.
				const data=ctx.createImageData(frame.width,frame.height);
				for(let y=0;y<frame.height;y++)for(let x=0;x<frame.width;x++){
					const i=(y*frame.width+x)*4;
					data.data.set(x<frame.width/2?[206,206,206,255]:[246,245,244,255],i);
					if(y<16*scale)data.data.set([35,94,143,180],i);
				}
				ctx.putImageData(data,0,0);
			}});
			const holder=document.createElement('div');holder.className='vo-gtk-holder';
			const canvas=document.createElement('canvas');canvas.className='vo-gtk-surface';
			holder.append(canvas);w.content.append(holder);w.content.classList.add('vo-gtk-content');
			const scale=devicePixelRatio,frame={width:w.content.clientWidth*scale,height:w.content.clientHeight*scale,scale};
			stub(frame).present(canvas,scale);return rect(w.element);
		})()`);
		await pause(250);
		const baselinePng=await page.shot(),baseline=decodePng(baselinePng);
		const before=await page.eval(`(()=>{
			w.content.replaceChildren();w.content.classList.remove('vo-gtk-content');
			window.semantic=document.createElement('div');semantic.style.cssText='width:100%;height:100%;background:rgb(255,0,0);position:relative';
			semantic.innerHTML='<button style="position:absolute;left:20px;top:30px">Activate</button><input aria-label="Type here" style="position:absolute;left:20px;top:70px" />';
			w.content.append(semantic);window.presses=0;window.trusted=false;
			semantic.querySelector('button').addEventListener('click',e=>{presses++;trusted=e.isTrusted});
			window.host=w.attachClientPaint(semantic);
			window.canvas=w.content.querySelector('canvas.vo-client-paint-canvas');
			window.paintStatus=()=>({ready:w.content.classList.contains('vo-client-paint-ready'),opacity:getComputedStyle(semantic).opacity,hidden:canvas.hidden,canvasCount:w.content.querySelectorAll('canvas.vo-client-paint-canvas').length});
			return paintStatus();
		})()`);
		assert.deepEqual(before,{ready:false,opacity:'1',hidden:true,canvasCount:1});
		const published=await page.eval(`(()=>{window.first=host.beginFrame();const ok=host.presentComplete(first,stub(first));return {ok,frame:first,status:paintStatus(),canvas:[canvas.width,canvas.height],aria:canvas.getAttribute('aria-hidden'),pointer:getComputedStyle(canvas).pointerEvents}})()`);
		assert.equal(published.ok,true);
		assert.deepEqual(published.status,{ready:true,opacity:'0',hidden:false,canvasCount:1});
		assert.deepEqual(published.canvas,[published.frame.width,published.frame.height]);
		assert.equal(published.frame.scale,dpr);assert.equal(published.aria,'true');assert.equal(published.pointer,'none');
		await pause(250);
		const groupedPng=await page.shot(),grouped=decodePng(groupedPng);
		const pixelDiff=countFrame(baseline,grouped,r,dpr);
		writeFileSync(out+'/'+engine+'-'+dpr+'x-reference.png',baselinePng);
		writeFileSync(out+'/'+engine+'-'+dpr+'x-grouped.png',groupedPng);
		assert.deepEqual(pixelDiff,{frame:0,left:0,right:0});
		const hit=await page.eval(`(()=>{const b=semantic.querySelector('button'),r=b.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b}})()`);
		assert.equal(hit.hit,true);
		await page.click(hit.x,hit.y);
		assert.deepEqual(await page.eval('[presses,trusted,document.activeElement===semantic.querySelector("button")]'),[1,true,true]);
		await page.key('\uE004');await page.key('a');
		assert.deepEqual(await page.eval('[document.activeElement===semantic.querySelector("input"),semantic.querySelector("input").value,semantic.inert,semantic.hasAttribute("aria-hidden")]'),[true,'a',false,false]);
		if(!ff){
			const ax=await page.send('Accessibility.getFullAXTree');
			assert.ok(ax.nodes.some(n=>!n.ignored&&n.role?.value==='button'&&n.name?.value==='Activate'),'semantic button remains in AX tree');
			assert.ok(ax.nodes.some(n=>!n.ignored&&n.role?.value==='textbox'&&n.name?.value==='Type here'),'semantic input remains in AX tree');
		}
		const recovery=await page.eval(`(()=>{
			const old=host.beginFrame(),next=host.beginFrame();
			const stale=host.presentComplete(old,stub(old));
			const before=paintStatus();
			const invalid=host.presentComplete(next,{...stub(next),width:next.width+1});
			const after=paintStatus();
			const failing=host.beginFrame();let threw=false;
			try{host.presentComplete(failing,{...stub(failing),present(){throw Error('stub failure')}})}catch{threw=true}
			const failed=paintStatus();
			const fresh=host.beginFrame(),ok=host.presentComplete(fresh,stub(fresh));
			const duplicate=host.presentComplete(fresh,stub(fresh));
			return {stale,before,invalid,after,threw,failed,ok,duplicate,final:paintStatus()};
		})()`);
		const fallback={ready:false,opacity:'1',hidden:true,canvasCount:1};
		assert.deepEqual(recovery,{stale:false,before:fallback,invalid:false,after:fallback,threw:true,failed:fallback,ok:true,duplicate:false,final:published.status});
		const resized=await page.eval(`(()=>{const old=host.beginFrame();w.setSize(700,460);const stale=host.presentComplete(old,stub(old));return {stale,status:paintStatus()}})()`);
		assert.deepEqual(resized,{stale:false,status:fallback});
		await page.eval('(()=>{const f=host.beginFrame();return host.presentComplete(f,stub(f))})()');
		await page.eval('w.setSize(710,470)');
		await pause(150);assert.deepEqual(await page.eval('paintStatus()'),fallback,'resize invalidates completed backing');
		assert.equal(await page.eval('(()=>{const f=host.beginFrame();return host.presentComplete(f,stub(f))})()'),true);
		await page.resize(1280,850,dpr===1?2:1);await pause(200);
		assert.equal(await page.eval('devicePixelRatio'),dpr===1?2:1);
		assert.deepEqual(await page.eval('paintStatus()'),fallback,'DPR invalidates completed backing');
		await page.resize(1280,850,dpr);await pause(150);
		const disposal=await page.eval(`(()=>{
			const oldCanvas=canvas,old=host,stale=old.beginFrame();
			window.host=w.attachClientPaint(semantic);window.canvas=w.content.querySelector('canvas.vo-client-paint-canvas');
			const previous=old.presentComplete(stale,stub(stale));
			const one=paintStatus();const f=host.beginFrame();host.presentComplete(f,stub(f));
			w.close();host.dispose();
			return {previous,one,oldReleased:oldCanvas.width===0&&oldCanvas.height===0,closed:!w.element.isConnected,
				removed:!canvas.isConnected,released:canvas.width===0&&canvas.height===0,restored:!semantic.classList.contains('vo-client-paint-semantic'),late:host.presentComplete(f,stub(f))};
		})()`);
		assert.deepEqual(disposal,{previous:false,one:fallback,oldReleased:true,closed:true,removed:true,released:true,restored:true,late:false});
		const record={engine,dpr,frame:r,published,pixelDiff,hit,recovery,resized,disposal};
		writeFileSync(out+'/'+engine+'-'+dpr+'x.json',JSON.stringify(record,null,2)+'\n');console.log(JSON.stringify(record));
	}
}finally{if(firefox)await firefox.stop();if(browser){await page?.close();await browser.close()}}
