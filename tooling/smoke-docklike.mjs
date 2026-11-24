import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// screenshots go to VIBEOS_SCREENSHOT_DIR, by default a vibeos-smoke-shots folder in the OS temp dir.
const shotDir = process.env.VIBEOS_SCREENSHOT_DIR ?? join(tmpdir(), 'vibeos-smoke-shots');

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4341/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const keys = ['vibeos.docklike.pinned.v1', 'vibeos.docklike.order.v1', 'vibeos.docklike.webapps.v1', 'vibeos.welcome.showOnBoot.v1', 'vibeos.xfconf.v1', 'vibeos.xfconf.panel-layout.v2'];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

class CDP {
	constructor(socket) {
		this.socket = socket;
		this.sequence = 0;
		this.pending = new Map();
		this.errors = [];
		socket.addEventListener('message', ({data}) => {
			const result = JSON.parse(data);
			if(result.method === 'Runtime.exceptionThrown'){
				this.errors.push(result.params.exceptionDetails.exception?.description ?? result.params.exceptionDetails.text);
			}
			if(result.method === 'Runtime.consoleAPICalled' && result.params.type === 'error'){
				this.errors.push(result.params.args.map(arg => arg.description ?? arg.value).join(' '));
			}
			if(!result.id)return;
			const request = this.pending.get(result.id);
			if(!request)return;
			this.pending.delete(result.id);
			if(result.error)request.reject(Error(JSON.stringify(result.error)));
			else request.resolve(result.result);
		});
	}
	send(method, params = {}) {
		const id = ++this.sequence;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(Error('CDP request timed out: ' + method));
			},15000);
			this.pending.set(id, {
				resolve: value => {clearTimeout(timer);resolve(value);},
				reject: value => {clearTimeout(timer);reject(value);},
			});
			this.socket.send(JSON.stringify({id,method,params}));
		});
	}
	async eval(expression) {
		const result = await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
		if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
		return result.result.value;
	}
	async eventually(expression, predicate, message) {
		for(let i=0;i<70;i++){
			const current = await this.eval(expression);
			if(predicate(current))return current;
			await pause(75);
		}
		throw Error('Timeout: '+message);
	}
}

const dockState = `(() => ({
	groups:[...document.querySelectorAll('.vo-docklike-item')].map(button => ({
		id:button.dataset.appId,
		label:button.getAttribute('aria-label'),
		active:button.classList.contains('vo-active'),
		running:button.classList.contains('vo-running'),
		minimized:button.classList.contains('vo-minimized'),
		pinned:button.classList.contains('vo-pinned'),
		count:Number(button.dataset.count),
	})),
	windows:[...document.querySelectorAll('.vo-window')].map(element=>({
		id:element.dataset.windowId,
		label:element.getAttribute('aria-label'),
		active:element.classList.contains('vo-active'),
		hidden:element.hidden,
	})),
	popup:!document.querySelector('.vo-docklike-popup')?.hidden,
}))()`;

let target;
let browser;
let saved;
try {
	const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'});
	assert.equal(response.ok,true,'Chrome debugging endpoint is unavailable');
	target = await response.json();
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve,reject)=>{
		socket.addEventListener('open',resolve,{once:true});
		socket.addEventListener('error',reject,{once:true});
	});
	browser = new CDP(socket);
	await browser.send('Page.enable');
	await browser.send('Runtime.enable');
	await browser.send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
	await browser.send('Page.navigate',{url:origin});
	await browser.eventually('document.querySelector("#vibeos-root")?.dataset.booted',x=>x==='true','desktop boot');
	saved = await browser.eval(`Object.fromEntries(${JSON.stringify(keys)}.map(key => [key,localStorage.getItem(key)]))`);
	// the default layout follows upstream (a plain tasklist); the Docklike
	// Taskbar is a plugin the user adds, here on a single top panel between
	// the Applications Menu and the Clock
	await browser.eval(`(() => {
		localStorage.removeItem('vibeos.docklike.pinned.v1');
		localStorage.removeItem('vibeos.docklike.order.v1');
		localStorage.setItem('vibeos.welcome.showOnBoot.v1','false');
		localStorage.setItem('vibeos.xfconf.panel-layout.v2','1');
		localStorage.setItem('vibeos.xfconf.v1',JSON.stringify({version:1,values:{'xfce4-panel':{
			'/panels':[1],'/panels/panel-1/plugin-ids':[1,20,8],'/plugins/plugin-20':'docklike'}}}));
	})()`);
	await browser.send('Page.reload',{ignoreCache:true});
	await browser.eventually('document.querySelectorAll(".vo-docklike-item").length',x=>x>=5,'dock startup');
	const reload = async () => {
		await browser.send('Page.reload',{ignoreCache:true});
		await pause(400);
		await browser.eventually('document.querySelectorAll(".vo-docklike-item").length',x=>x>=4,'dock after reload');
		await pause(100);
	};
	await reload();
	await browser.eval(`(async()=>{
		const {xfconf}=await import(performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/xfconf.ts'))??'/src/dom/xfconf.ts');
		xfconf.setProperty('xfwm4','/general/focus_new',true);
	})()`);
	let state = await browser.eval(dockState);
	assert.deepEqual(state.groups.slice(0,6).map(group=>group.id),['browser','shell','editor','terminal','settings','emulator']);
	assert.equal(state.windows.length,0);
	console.log('PASS Default pinned launchers in stable order');
	await mkdir(shotDir,{recursive:true});
	const initialScreenshot = await browser.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
	await writeFile(join(shotDir,'docklike-default.png'),Buffer.from(initialScreenshot.data,'base64'));

	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="browser"]').click()`);
	state=await browser.eventually(dockState,s=>s.windows.some(w=>w.label?.endsWith('vibeBrowser')),'browser launcher');
	assert.equal(state.groups.find(g=>g.id==='browser').running,true);
	assert.equal(state.groups.find(g=>g.id==='browser').active,true);
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="browser"]').click()`);
	state=await browser.eval(dockState);
	assert.equal(state.windows.find(w=>w.label?.endsWith('vibeBrowser')).hidden,true);
	assert.equal(state.groups.find(g=>g.id==='browser').minimized,true);
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="browser"]').click()`);
	state=await browser.eval(dockState);
	assert.equal(state.windows.find(w=>w.label?.endsWith('vibeBrowser')).hidden,false);
	console.log('PASS Pinned launcher, running indicator, active/minimized toggle and restore');

	await browser.eval(`(() => {
		const item=document.querySelector('.vo-docklike-item[data-app-id="editor"]');
		item.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
		item.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
	})()`);
	state=await browser.eventually(dockState,s=>s.windows.filter(w=>w.label.includes('Text Editor')).length===2,'two editor windows');
	assert.equal(state.groups.find(g=>g.id==='editor').count,2);
	const twoEditors = state.windows.filter(w=>w.label.includes('Text Editor')).map(w=>w.id);
	await browser.eval(`(() => {
		const item=document.querySelector('.vo-docklike-item[data-app-id="editor"]');
		item.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1,cancelable:true}));
	})()`);
	state=await browser.eval(dockState);
	assert.ok(twoEditors.includes(state.windows.find(w=>w.active)?.id),'wheel did not focus an editor');
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="editor"]').dispatchEvent(new PointerEvent('pointerenter'))`);
	await browser.eventually(`({open:!document.querySelector('.vo-docklike-popup').hidden,count:document.querySelectorAll('.vo-docklike-window-row').length})`,
		s=>s.open && s.count===2,'hover preview shows two editors');
	await browser.eval(`document.querySelector('.vo-docklike-window-close').click()`);
	await browser.eventually(`document.querySelectorAll('.vo-docklike-window-row').length`,
		n=>n===1,'hover preview immediately removes closed window');
	assert.equal(await browser.eval(`!document.querySelector('.vo-docklike-popup').hidden`),true);
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="editor"]').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))`);
	await browser.eventually(`document.querySelectorAll('.vo-docklike-window-row').length`,
		n=>n===2,'hover preview adds newly opened window');
	await browser.eval(`[...document.querySelectorAll('.vo-window')].find(
		win=>win.getAttribute('aria-label')?.includes('Text Editor'))?.querySelector('.vo-window-close')?.click()`);
	await browser.eventually(`document.querySelectorAll('.vo-docklike-window-row').length`,
		n=>n===1,'closing titlebar updates active hover preview');
	await browser.eval(`document.querySelector('.vo-docklike-window-close').click()`);
	await browser.eventually(`document.querySelector('.vo-docklike-popup').hidden`,
		Boolean,'hover preview closes after last window exits');
	await browser.eval(`(() => {
		const item=document.querySelector('.vo-docklike-item[data-app-id="editor"]');
		item.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
		item.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
	})()`);
	await browser.eventually(dockState,s=>s.windows.filter(w=>w.label.includes('Text Editor')).length===2,
		'reopen editors after hover preview cleanup');
	console.log('PASS live Docklike hover preview updates on close, new window, titlebar close and last-window cleanup');
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="editor"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`);
	assert.equal(await browser.eval('!document.querySelector(".vo-docklike-popup").hidden'),true);
	assert.equal(await browser.eval('document.querySelectorAll(".vo-docklike-menu-action").length'),5);
	await browser.eval(`[...document.querySelectorAll('.vo-docklike-menu-action')].find(e=>e.textContent==='Close all windows').click()`);
	state=await browser.eval(dockState);
	assert.equal(state.windows.filter(w=>w.label.includes('Text Editor')).length,0);
	assert.equal(state.groups.find(g=>g.id==='editor').pinned,true);
	assert.equal(state.groups.find(g=>g.id==='editor').running,false);
	console.log('PASS Group count, mouse wheel cycling, context menu and Close all');

	// Trusted CDP pointer input keeps real hover state on the dock icon and the
	// preview picker while windows close, unlike synthetic pointerenter events.
	const mouse = (type,x,y) => browser.send('Input.dispatchMouseEvent',{
		type,x:Math.round(x),y:Math.round(y),
		button:type==='mouseMoved'?'none':'left',buttons:type==='mousePressed'?1:0,
		...(type==='mouseMoved'?{}:{clickCount:1}),
	});
	const centerOf = selector => browser.eval(`(() => {
		const rect=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
		return rect && rect.width && rect.height ? {x:rect.left+rect.width/2,y:rect.top+rect.height/2} : null;
	})()`);
	const pickerState = `(() => {
		const popup=document.querySelector('.vo-docklike-popup');
		return {
			open:!popup.hidden,
			heading:popup.querySelector('.vo-docklike-popup-heading')?.textContent ?? null,
			rows:[...popup.querySelectorAll('.vo-docklike-window-row')].map(row=>row.dataset.windowId),
			overPicker:!!document.querySelector('.vo-docklike-popup:hover'),
			overGroup:document.querySelector('.vo-docklike-item:hover')?.dataset.appId ?? null,
		};
	})()`;
	await browser.eval(`(() => {
		document.querySelector('.vo-applications').click();
		const category=[...document.querySelectorAll('.vo-application-menu > .vo-menu-entry')]
			.find(row => row.querySelector(':scope > button')?.textContent.trim().startsWith('Settings'));
		category?.querySelector(':scope > button')?.click();
		[...category.querySelectorAll(':scope > .vo-submenu .vo-menu-item')]
			.find(item => item.textContent.trim()==='Wallpaper Picker')?.click();
	})()`);
	await browser.eventually(dockState,s=>s.groups.some(g=>g.id==='wallpaper' && g.running),'wallpaper group');
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="wallpaper"]').dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))`);
	state=await browser.eventually(dockState,s=>s.groups.find(g=>g.id==='wallpaper')?.count===2,'two wallpaper windows');
	assert.equal(state.groups.find(g=>g.id==='wallpaper').pinned,false,'Wallpaper Picker should start unpinned');
	const wallpaperIds=state.windows.filter(w=>w.label==='Wallpaper Picker').map(w=>w.id);
	assert.equal(wallpaperIds.length,2);
	const wallpaperIcon=await centerOf('.vo-docklike-item[data-app-id="wallpaper"]');
	await mouse('mouseMoved',wallpaperIcon.x,wallpaperIcon.y);
	let picker=await browser.eventually(pickerState,s=>s.open && s.rows.length===2,'real hover opens the two-window picker');
	assert.deepEqual([...picker.rows].sort(),[...wallpaperIds].sort(),'Picker rows do not match the open windows');

	// (a) close the first entry from inside the picker, then keep the pointer still.
	const closedFromPicker=picker.rows[0];
	const keptWindow=picker.rows[1];
	const rowClose=await centerOf(`.vo-docklike-window-row[data-window-id="${closedFromPicker}"] .vo-docklike-window-close`);
	await mouse('mouseMoved',rowClose.x,rowClose.y);
	await pause(60);
	await mouse('mousePressed',rowClose.x,rowClose.y);
	await mouse('mouseReleased',rowClose.x,rowClose.y);
	picker=await browser.eval(pickerState);
	assert.deepEqual(picker.rows,[keptWindow],'Closed row did not disappear immediately: '+JSON.stringify(picker));
	assert.equal(picker.open,true,'Picker closed although the pointer stayed over it');
	await pause(450);
	picker=await browser.eval(pickerState);
	assert.equal(picker.open,true,'Picker hid while the pointer stayed still over it: '+JSON.stringify(picker));
	assert.deepEqual(picker.rows,[keptWindow],'Picker regained a stale row: '+JSON.stringify(picker));
	state=await browser.eval(dockState);
	assert.equal(state.windows.some(w=>w.id===closedFromPicker),false,'Picker close left the window open');
	assert.equal(state.groups.find(g=>g.id==='wallpaper')?.count,1,'Dock group count did not update');

	// (b) with the pointer still resting on the picker row, close the remaining
	// window from its titlebar. The unpinned group and its picker must go at once.
	picker=await browser.eval(pickerState);
	assert.equal(picker.overPicker,true,'Pointer is no longer over the picker: '+JSON.stringify(picker));
	await browser.eval(`document.querySelector('.vo-window[data-window-id="${keptWindow}"] .vo-window-close').click()`);
	picker=await browser.eval(pickerState);
	state=await browser.eval(dockState);
	assert.deepEqual(picker.rows,[],'Titlebar close left a stale picker row: '+JSON.stringify(picker));
	assert.equal(picker.open,false,'Picker for a closed unpinned group stayed open');
	assert.equal(state.groups.some(g=>g.id==='wallpaper'),false,'Unpinned group stayed after its last window closed');
	assert.equal(state.windows.some(w=>wallpaperIds.includes(w.id)),false,'Wallpaper windows are still open');
	await pause(450);
	picker=await browser.eval(pickerState);
	assert.ok(!picker.rows.some(id=>wallpaperIds.includes(id)),'Closed windows came back in the picker: '+JSON.stringify(picker));
	assert.notEqual(picker.heading,'Wallpaper Picker','Stale Wallpaper Picker preview reopened');

	// (c) a pinned group under a hovered dock icon: the open picker follows a
	// titlebar close, then the group survives its last window closing.
	await mouse('mouseMoved',5,700);
	await browser.eval(`(() => {
		const item=document.querySelector('.vo-docklike-item[data-app-id="editor"]');
		item.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
		item.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
	})()`);
	state=await browser.eventually(dockState,s=>s.groups.find(g=>g.id==='editor')?.count===2,'two pinned editor windows');
	const editorWindows=state.windows.filter(w=>w.label.includes('Text Editor')).map(w=>w.id);
	const editorIcon=await centerOf('.vo-docklike-item[data-app-id="editor"]');
	await mouse('mouseMoved',editorIcon.x,editorIcon.y);
	picker=await browser.eventually(pickerState,s=>s.open && s.rows.length===2,'real hover opens the pinned picker');
	assert.equal(picker.overGroup,'editor','Pointer is not over the editor icon: '+JSON.stringify(picker));
	await browser.eval(`document.querySelector('.vo-window[data-window-id="${editorWindows[0]}"] .vo-window-close').click()`);
	picker=await browser.eval(pickerState);
	assert.equal(picker.open,true,'Picker closed although the dock icon stayed hovered');
	assert.deepEqual(picker.rows,[editorWindows[1]],'Titlebar close did not update the hovered picker: '+JSON.stringify(picker));
	await pause(450);
	picker=await browser.eval(pickerState);
	assert.equal(picker.open,true,'Picker hid while the dock icon stayed hovered');
	assert.deepEqual(picker.rows,[editorWindows[1]],'Picker regained a stale editor row: '+JSON.stringify(picker));
	await browser.eval(`document.querySelector('.vo-window[data-window-id="${editorWindows[1]}"] .vo-window-close').click()`);
	picker=await browser.eval(pickerState);
	state=await browser.eval(dockState);
	assert.deepEqual(picker.rows,[],'Pinned group kept a stale picker row');
	assert.equal(picker.open,false,'Empty pinned preview stayed open');
	const editorGroup=state.groups.find(g=>g.id==='editor');
	assert.ok(editorGroup,'Pinned group disappeared after its last window closed');
	assert.equal(editorGroup.pinned,true);
	assert.equal(editorGroup.running,false);
	await pause(450);
	picker=await browser.eval(pickerState);
	assert.equal(picker.open,false,'Hovering an idle pinned launcher reopened an empty preview: '+JSON.stringify(picker));
	assert.ok((await browser.eval(dockState)).groups.some(g=>g.id==='editor'),'Pinned group vanished while hovered');
	await mouse('mouseMoved',5,700);
	await pause(300);
	console.log('PASS real-pointer picker: in-picker close, hovered titlebar close, unpinned hide and pinned survive');

	await browser.eval(`(() => {
		const button=document.querySelector('.vo-docklike-item[data-app-id="editor"]');
		button.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
		[...document.querySelectorAll('.vo-docklike-menu-action')].find(e=>e.textContent==='Unpin from taskbar').click();
	})()`);
	state=await browser.eval(dockState);
	assert.ok(!state.groups.some(g=>g.id==='editor'),'Unpin did not remove idle launcher');
	assert.equal(await browser.eval('JSON.parse(localStorage.getItem("vibeos.docklike.pinned.v1")).includes("editor")'),false);
	await reload();
	state=await browser.eval(dockState);
	assert.ok(!state.groups.some(g=>g.id==='editor'),'Unpin failed to persist');
	console.log('PASS Unpin and persistence across reload');

	await browser.eval(`(() => {
		const browser=document.querySelector('.vo-docklike-item[data-app-id="browser"]');
		const terminal=document.querySelector('.vo-docklike-item[data-app-id="terminal"]');
		const transfer=new DataTransfer();
		browser.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));
		terminal.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer}));
		terminal.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
		browser.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:transfer}));
	})()`);
	state=await browser.eval(dockState);
	assert.ok(state.groups.findIndex(g=>g.id==='browser')>state.groups.findIndex(g=>g.id==='terminal'),'Dock drag reorder failed');
	await reload();
	state=await browser.eval(dockState);
	assert.ok(state.groups.findIndex(g=>g.id==='browser')>state.groups.findIndex(g=>g.id==='terminal'),'Dock order not persisted');
	console.log('PASS Drag-to-reorder and persistent order');

	await browser.eval(`(() => {
		const group=document.querySelector('.vo-docklike-item[data-app-id="settings"]');
		group.dispatchEvent(new MouseEvent('click',{bubbles:true}));
	})()`);
	state=await browser.eval(dockState);
	assert.ok(state.windows.some(w=>w.label==='vibeOS Settings'),'Settings pinned launcher failed');
	await browser.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'1',metaKey:true}))`);
	state=await browser.eval(dockState);
	assert.ok(state.groups[0].running,'Meta+1 should launch first dock entry');
	console.log('PASS Keyboard Super+1 dock shortcut');

	await browser.eval(`(() => {
		document.querySelector('.vo-applications').click();
		const category=[...document.querySelectorAll('.vo-application-menu > .vo-menu-entry')]
			.find(row => row.querySelector(':scope > button')?.textContent.trim().startsWith('Games'));
		category?.querySelector(':scope > button')?.click();
		const entry=[...category.querySelectorAll(':scope > .vo-submenu .vo-menu-item')]
			.find(item => item.textContent.trim()==='2048');
		entry?.click();
	})()`);
	state=await browser.eventually(dockState,
		s=>s.groups.some(g=>g.id.startsWith('webapp:') && g.running),'game webapp dock group');
	const webGroup=state.groups.find(g=>g.id.startsWith('webapp:')).id;
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="${webGroup}"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`);
	await browser.eval(`[...document.querySelectorAll('.vo-docklike-menu-action')].find(item=>item.textContent==='Pin to taskbar').click()`);
	state=await browser.eval(dockState);
	assert.equal(state.groups.find(g=>g.id===webGroup).pinned,true);
	await browser.eval(`(() => {
		const element=[...document.querySelectorAll('.vo-window')].find(win=>win.querySelector('iframe[src*="/appfiles/2048/"]'));
		element?.querySelector('.vo-window-close')?.click();
	})()`);
	state=await browser.eval(dockState);
	assert.equal(state.groups.find(g=>g.id===webGroup).running,false);
	await reload();
	state=await browser.eval(dockState);
	assert.equal(state.groups.find(g=>g.id===webGroup)?.pinned,true,'Pinned webapp disappeared after a reload');
	await browser.eval(`document.querySelector('.vo-docklike-item[data-app-id="${webGroup}"]').click()`);
	state=await browser.eventually(dockState,
		s=>s.groups.find(g=>g.id===webGroup)?.running===true,'pinned 2048 launcher');
	assert.equal(await browser.eval('!!document.querySelector(\'iframe[src*="/appfiles/2048/"]\')'),true,'Pinned webapp failed to relaunch');
	console.log('PASS Installed web app grouping, pinning, persistence and relaunch');

	await browser.send('Emulation.setDeviceMetricsOverride',{width:360,height:540,deviceScaleFactor:1,mobile:false});
	await pause(250);
	const geometry=await browser.eval(`(() => {
		const panel=document.querySelector('.vo-panel').getBoundingClientRect();
		const dock=document.querySelector('.vo-docklike').getBoundingClientRect();
		const clock=document.querySelector('.vo-clock').getBoundingClientRect();
		return {viewport:innerWidth,panel:[panel.left,panel.right],dock:[dock.left,dock.right],clock:[clock.left,clock.right],scroll:document.querySelector('.vo-docklike').scrollWidth};
	})()`);
	assert.ok(geometry.dock[0] >= 0 && geometry.dock[1] <= geometry.clock[0]+1,'Dock overlaps clock at narrow width: '+JSON.stringify(geometry));
	assert.ok(geometry.scroll > geometry.dock[1]-geometry.dock[0],'Narrow dock did not become scrollable');
	await browser.send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false});
	console.log('PASS Narrow viewport dock overflow and clock separation');

	await browser.eval(`(() => {
		localStorage.setItem('vibeos.docklike.pinned.v1','{corrupt-json');
		localStorage.setItem('vibeos.docklike.order.v1','{\"invalid\":true}');
	})()`);
	await reload();
	state=await browser.eval(dockState);
	assert.deepEqual(state.groups.slice(0,6).map(g=>g.id),['browser','shell','editor','terminal','settings','emulator']);
	assert.equal(browser.errors.length,0,'Browser console errors: '+browser.errors.join('; '));
	console.log('PASS Corrupt localStorage recovery and no runtime errors');
}finally{
	if(browser && saved){
		try{
			await browser.eval(`(() => {
				const saved=${JSON.stringify(saved)};
				for(const [key,value] of Object.entries(saved)){
					if(value===null)localStorage.removeItem(key);
					else localStorage.setItem(key,value);
				}
			})()`);
		}catch { /* test may have failed during navigation */ }
	}
	if(browser)browser.socket.close();
	if(target)await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(()=>{});
}
