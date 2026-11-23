import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// screenshots go to VIBEOS_SCREENSHOT_DIR, by default a vibeos-smoke-shots folder in the OS temp dir.
const shotDir = process.env.VIBEOS_SCREENSHOT_DIR ?? join(tmpdir(), 'vibeos-smoke-shots');

const server = process.env.VIBEOS_TEST_URL || 'http://127.0.0.1:4321/';
const port = Number(process.env.VIBEOS_CDP_PORT || 9357);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

class Inspector {
	constructor(socket){
		this.socket = socket;
		this.nextId = 1;
		this.pending = new Map();
		this.errors = [];
		socket.addEventListener('message', ({data}) => {
			const response = JSON.parse(data);
			if(response.method === 'Runtime.exceptionThrown'){
				this.errors.push(response.params.exceptionDetails.exception?.description || response.params.exceptionDetails.text);
			}
			if(response.method === 'Runtime.consoleAPICalled' && response.params.type === 'error'){
				this.errors.push(response.params.args.map(arg => arg.value || arg.description).join(' '));
			}
			const item = this.pending.get(response.id);
			if(!item)return;
			this.pending.delete(response.id);
			if(response.error)item.reject(Error(JSON.stringify(response.error)));
			else item.resolve(response.result);
		});
	}
	send(method, params={}){
		const id = this.nextId++;
		return new Promise((resolve,reject) => {
			const timeout = setTimeout(() => {this.pending.delete(id); reject(Error('CDP timeout: ' + method));}, 15000);
			this.pending.set(id,{
				resolve: result => {clearTimeout(timeout);resolve(result);},
				reject: error => {clearTimeout(timeout);reject(error);},
			});
			this.socket.send(JSON.stringify({id,method,params}));
		});
	}
	async eval(expression){
		const result = await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
		if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
		return result.result.value;
	}
	async eventually(expression, check, description, timeout=4500){
		const end=Date.now()+timeout;
		let last;
		do {
			last=await this.eval(expression);
			if(check(last))return last;
			await wait(50);
		}while(Date.now()<end);
		throw Error(description + ': '+JSON.stringify(last));
	}
}

const browserWindows = `(() => [...document.querySelectorAll('.vo-window-chrome')].map(win => {
	const b=win.getBoundingClientRect();
	return {id:win.dataset.windowId,left:b.left,top:b.top,width:b.width,height:b.height,
		tabs:[...win.querySelectorAll('.vibe-browser-tab')].map(tab => tab.id),
		active:win.querySelector('.vibe-browser-tab[aria-selected="true"]')?.id,
		address:win.querySelector('.vibe-browser-address')?.value,
		floating:win.classList.contains('vibe-browser-is-floating'),
		docking:win.classList.contains('vibe-browser-is-docking'),
		target:win.classList.contains('vibe-browser-dock-target')};
}))()`;

const center = rect => ({x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)});
const tabSpot = (windowId, index=0) => `(() => {
	const root = document.querySelector('[data-window-id="${windowId}"]');
	const tab=root?.querySelectorAll('.vibe-browser-tab')[${index}];
	if(!tab)throw Error('No tab ${index} in ${windowId}');
	const r=tab.getBoundingClientRect();
	return {left:r.left,top:r.top,width:r.width,height:r.height};
})()`;
const stripSpot = (windowId) => `(() => {
	const root=document.querySelector('[data-window-id="${windowId}"]');
	const strip=root?.querySelector('.vibe-browser-tabstrip');
	if(!strip)throw Error('Missing strip');
	const r=strip.getBoundingClientRect();
	return {left:r.left,top:r.top,width:r.width,height:r.height};
})()`;
const blankSpot = (windowId) => `(() => {
	const root=document.querySelector('[data-window-id="${windowId}"]');
	const strip=root?.querySelector('.vibe-browser-tablist');
	const last=[...root.querySelectorAll('.vibe-browser-tab')].at(-1);
	if(!strip || !last)throw Error('Missing tab list');
	const s=strip.getBoundingClientRect();
	const t=last.getBoundingClientRect();
	const x=Math.min(s.right-10, t.right+45);
	const y=s.top+s.height/2;
	const hit=document.elementFromPoint(x,y);
	return {x,y,hit:hit?.className,inside:!!hit?.closest('.chrome-tab')};
})()`;

let target;
let inspector;
try {
	const response=await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'});
	assert.equal(response.ok,true,'No existing CDP browser on port '+port);
	target=await response.json();
	const socket=new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve,reject) => {
		socket.addEventListener('open',resolve,{once:true});
		socket.addEventListener('error',reject,{once:true});
	});
	inspector=new Inspector(socket);
	await inspector.send('Page.enable');
	await inspector.send('Runtime.enable');
	await inspector.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
	await inspector.send('Page.navigate',{url:server});
	await inspector.eventually(`(() => ({
		boot:document.querySelector('#vibeos-root')?.dataset.booted,
		launcher:!!document.querySelector('.vo-applications'),
		menu:!!document.querySelector('.vo-application-menu'),
	}))()`,v=>v?.boot==='true' && v.launcher && v.menu,'Desktop did not boot',10000);
	await wait(250);
	await inspector.eval('document.querySelector(".vo-welcome .vo-welcome-primary")?.click()');
	await inspector.eval(`(() => {
		const launcher=document.querySelector('.vo-applications');
		if(!launcher)throw Error('Applications menu missing');
		launcher.click();
		const internet=[...document.querySelectorAll('.vo-application-menu > .vo-menu-entry')]
			.find(row=>row.querySelector(':scope > button')?.textContent.startsWith('Internet'));
		internet.querySelector(':scope > button').click();
		[...internet.querySelectorAll(':scope > .vo-submenu .vo-menu-item')]
			.find(button=>button.textContent.trim()==='vibeBrowser').click();
	})()`);
	await inspector.eventually(browserWindows,v=>v.length===1,'Browser did not open');
	await inspector.eval(`(() => {
		const root=document.querySelector('.vibe-browser');
		root.querySelector('.vibe-browser-new-tab').click();
		root.querySelector('.vibe-browser-new-tab').click();
	})()`);
	let windows=await inspector.eventually(browserWindows,v=>v[0]?.tabs.length===3,'Could not create source tabs');
	const original=windows[0].id;
	const testUrl=new URL('/appfiles/2048/index.html',server).href;
	await inspector.eval(`(() => {
		const root=document.querySelector('.vibe-browser');
		root.querySelector('.vibe-browser-tab').click();
		const address=root.querySelector('.vibe-browser-address');
		address.value=${JSON.stringify(testUrl)};
		address.closest('form').requestSubmit();
	})()`);
	assert.equal((await inspector.eval(browserWindows))[0].address,testUrl,
		'Navigation did not set the source address');

	const point = async (type,x,y,pressed=false) => inspector.send('Input.dispatchMouseEvent',{
		type,x:Math.round(x),y:Math.round(y),button:'left',buttons:pressed?1:0,clickCount:1,
	});
	const dragStart = async spot => {
		await point('mouseMoved',spot.x,spot.y);
		await point('mousePressed',spot.x,spot.y,true);
	};
	const dragMove = async spot => {await point('mouseMoved',spot.x,spot.y,true);await wait(75);};
	const dragRelease = async spot => {await point('mouseReleased',spot.x,spot.y);await wait(135);};

	const startTab=center(await inspector.eval(tabSpot(original,0)));
	await dragStart(startTab);
	await dragMove({x:startTab.x+18,y:startTab.y+100});
	windows=await inspector.eventually(browserWindows,v=>v.length===2,'Tab did not tear off');
	const floating=windows.find(item=>item.id!==original);
	assert.equal(floating.tabs.length,1,'Detached window has the wrong number of tabs');
	assert.equal(windows.find(item=>item.id===original).tabs.length,2,'Source kept the detached tab');
	assert.equal(floating.floating,true,'New window did not stay in floating drag mode');
	assert.equal(floating.address,testUrl,'Detached tab lost its URL');
	assert.equal(await inspector.eval('document.querySelectorAll(".vibe-browser-drag-shield").length'),1,
		'Floating drag needs a pointer shield over iframes');
	const before={left:floating.left,top:floating.top};
	const movedTo={x:startTab.x+175,y:startTab.y-80};
	await dragMove(movedTo);
	windows=await inspector.eval(browserWindows);
	const moving=windows.find(item=>item.id===floating.id);
	assert.ok(Math.abs(moving.left-before.left)>60 && Math.abs(moving.top-before.top)>30,
		'New window stopped following the pointer while held: '+JSON.stringify({before,moving}));
	await dragRelease(movedTo);
	windows=await inspector.eval(browserWindows);
	assert.equal(windows.length,2,'Floating browser disappeared on desktop drop');
	assert.equal(windows.find(item=>item.id===floating.id).floating,false,'Floating class did not clear on release');
	assert.equal(await inspector.eval('document.querySelectorAll(".vibe-browser-drag-shield").length'),0,
		'Floating drag shield did not clean up on release');
	console.log('PASS Tear off a tab into a separate draggable window and release on desktop');

	await inspector.eval(`document.querySelector('[data-window-id="${floating.id}"] .vibe-browser-new-tab').click()`);
	const beforeGroup=await inspector.eval(browserWindows);
	const currentGroup=beforeGroup.find(item=>item.id===original);
	assert.equal(beforeGroup.find(item=>item.id===floating.id).tabs.length,2,
		'Could not add a second tab to detached group');
	const blank=await inspector.eval(blankSpot(floating.id));
	assert.equal(blank.inside,false,'There is no blank draggable tab-strip area: '+JSON.stringify(blank));
	const originalStrip=center(await inspector.eval(stripSpot(original)));
	await dragStart(blank);
	await dragMove(originalStrip);
	windows=await inspector.eval(browserWindows);
	assert.equal(windows.find(item=>item.id===original)?.target,true,'Dock target did not highlight');
	await mkdir(shotDir,{recursive:true});
	const preview=await inspector.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
	await writeFile(join(shotDir,'browser-dock-preview.png'),Buffer.from(preview.data,'base64'));
	await dragMove({x:65,y:450});
	windows=await inspector.eval(browserWindows);
	assert.equal(windows.find(item=>item.id===original)?.target,false,
		'Snap target did not clear when the group moved away');
	assert.equal(windows.length,2,'Moving away merged windows too early');
	await dragMove(originalStrip);
	await dragRelease(originalStrip);
	windows=await inspector.eventually(browserWindows,v=>v.length===1,'Dragging a window into a group did not merge');
	assert.equal(windows[0].tabs.length,4,'Tabs were lost while grouping two multi-tab browser windows');
	assert.deepEqual(windows[0].tabs.filter(id=>currentGroup.tabs.includes(id)),currentGroup.tabs,
		'Merging changed the relative order of existing tabs');
	const addresses=await inspector.eval(`(() => {
		const win=document.querySelector('[data-window-id="${original}"]');
		return [...win.querySelectorAll('.vibe-browser-tab')].map(tab=>{
			tab.click();
			return win.querySelector('.vibe-browser-address').value;
		});
	})()`);
	assert.ok(addresses.includes(testUrl),'Merged group lost the transferred tab URL');
	assert.equal(new Set(windows[0].tabs).size,4,'The merge duplicated tab IDs');
	console.log('PASS Drag an existing browser window into another window group');

	const sourceTab=center(await inspector.eval(tabSpot(original,0)));
	await dragStart(sourceTab);
	await dragMove({x:sourceTab.x+15,y:sourceTab.y+102});
	windows=await inspector.eventually(browserWindows,v=>v.length===2,'Second tab did not tear off');
	const targetStrip=center(await inspector.eval(stripSpot(original)));
	await dragMove(targetStrip);
	assert.equal((await inspector.eval(browserWindows)).find(item=>item.id===original)?.target,true,
		'Snap indicator missing while carrying torn-off tab over source browser');
	await dragRelease(targetStrip);
	windows=await inspector.eventually(browserWindows,v=>v.length===1,'Dropping a torn-off tab back did not merge');
	assert.equal(windows[0].tabs.length,4,'Tab count changed after tear-off and reattach');
	assert.equal(new Set(windows[0].tabs).size,4,'Duplicate DOM tab ids after redocking');
	console.log('PASS Snap a tab directly into another browser without releasing mid-drag');

	await inspector.eval(`(() => {
		const root=document.querySelector('.vibe-browser');
		while(root.querySelectorAll('.vibe-browser-tab').length>1){
			root.querySelector('.vibe-browser-tab:last-child .vibe-browser-tab-close').click();
		}
	})()`);
	windows=await inspector.eval(browserWindows);
	assert.equal(windows[0].tabs.length,1);
	const onlyTab=center(await inspector.eval(tabSpot(original)));
	await dragStart(onlyTab);
	await dragMove({x:onlyTab.x+13,y:onlyTab.y+108});
	windows=await inspector.eventually(browserWindows,v=>v.length===1 && v[0].id!==original,
		'Tearing off the last tab did not replace the source window');
	const single=windows[0].id;
	await dragRelease({x:onlyTab.x+100,y:onlyTab.y+170});
	assert.equal((await inspector.eval(browserWindows))[0].tabs.length,1);
	console.log('PASS Tearing off the last tab moves it without leaving an empty window');

	await inspector.eval('document.querySelector(".vibe-browser-new-tab").click()');
	const point2=center(await inspector.eval(tabSpot(single,0)));
	await dragStart(point2);
	await dragMove({x:point2.x+10,y:point2.y+99});
	windows=await inspector.eventually(browserWindows,v=>v.length===2,'Could not create a second window for cancellation');
	const movedWindow=windows.find(item=>item.id!==single);
	const blank2=await inspector.eval(blankSpot(movedWindow.id));
	await dragRelease({x:point2.x+130,y:point2.y+200});
	await dragStart(blank2);
	await dragMove(center(await inspector.eval(stripSpot(single))));
	await inspector.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
	await dragRelease(center(await inspector.eval(stripSpot(single))));
	windows=await inspector.eval(browserWindows);
	assert.equal(windows.length,2,'Escape unexpectedly merged the windows');
	assert.ok(windows.every(item=>!item.target && !item.docking && !item.floating),'Docking highlight was left behind');
	console.log('PASS Escape cancels snap and retains both window groups');

	await inspector.eval(`document.querySelector('[data-window-id="${single}"]').style.left='270px'`);
	const sideTab=center(await inspector.eval(tabSpot(single)));
	const sideStrip=await inspector.eval(stripSpot(single));
	await dragStart(sideTab);
	await dragMove({x:sideStrip.left-110,y:sideTab.y});
	windows=await inspector.eventually(browserWindows,
		v=>v.length===2 && !v.some(item=>item.id===single),
		'Dragging beyond a side of the tab strip did not detach the last tab');
	assert.equal(windows.filter(item=>item.floating).length,1,'Horizontal tear-off did not retain the drag');
	await dragMove({x:sideStrip.left-110,y:sideTab.y+125});
	await dragRelease({x:sideStrip.left-110,y:sideTab.y+125});
	assert.equal(await inspector.eval('document.querySelectorAll(".vibe-browser-drag-shield").length'),0);
	console.log('PASS Pull a tab horizontally beyond the strip to detach it');

	assert.equal(inspector.errors.length,0,'Browser errors: '+inspector.errors.join('; '));
	console.log('Browser docking smoke passed, no runtime errors');
}finally{
	if(inspector)inspector.socket.close();
	if(target)await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(()=>{});
}
