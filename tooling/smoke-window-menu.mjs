// Chromium: the titlebar window menu, xfwm4's menu (src/menu.c, src/events.c
// show_window_menu ()) drawn and driven as a GTK 3 menu (src/dom/windowContextMenu.ts).
// Pointer input goes through CDP Input.dispatchMouseEvent, keys through Input.dispatchKeyEvent.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve,milliseconds));
let tab;
let socket;
let serial=0;
const tasks=new Map();
const runtimeErrors=[];
const send=(method,params={})=>new Promise((resolve,reject)=>{
	const id=++serial;
	const timeout=setTimeout(()=>{tasks.delete(id);reject(Error('CDP timeout '+method));},30000);
	tasks.set(id,{resolve(value){clearTimeout(timeout);resolve(value);},reject(error){clearTimeout(timeout);reject(error);}});
	socket.send(JSON.stringify({id,method,params}));
});
const evalBrowser=async expression=>{
	const response=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
	if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const eventually=async(expression,test,label)=>{
	let current;
	for(let i=0;i<100;i++){
		current=await evalBrowser(expression);
		if(test(current))return current;
		await pause(85);
	}
	throw Error(label+' timed out: '+JSON.stringify(current));
};
const editor='document.querySelector(".vo-window[data-app-id=\\"editor\\"]")';
const mouse=async(type,x,y,button='none',buttons=0)=>
	send('Input.dispatchMouseEvent',{type,x,y,button,buttons,clickCount:type==='mouseMoved'?0:1});
const click=async(x,y,button='left')=>{
	await mouse('mouseMoved',x,y);
	await mouse('mousePressed',x,y,button,button==='left'?1:2);
	await pause(60);
	await mouse('mouseReleased',x,y,button,0);
	await pause(60);
};
const keyCodes={Escape:27,Enter:13,ArrowDown:40,ArrowUp:38,ArrowLeft:37,ArrowRight:39,' ':32};
const key=async(name,modifiers=0)=>{
	const code=name.length===1?(name===' '?'Space':'Key'+name.toUpperCase()):name;
	const vk=keyCodes[name] ?? name.toUpperCase().charCodeAt(0);
	await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:name,code,windowsVirtualKeyCode:vk,modifiers});
	if(name.length===1)await send('Input.dispatchKeyEvent',{type:'char',text:name,key:name,code,modifiers});
	await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,windowsVirtualKeyCode:vk,modifiers});
	await pause(60);
};
// the open menus, outermost first: each item's text, state and position
const menus=()=>evalBrowser('[...document.querySelectorAll(".vo-gtk-menu")].map(menu=>({'+
	'rect:(r=>[r.x,r.y,r.width,r.height])(menu.getBoundingClientRect()),'+
	'items:[...menu.querySelectorAll(".vo-gtk-menuitem")].map(item=>({text:item.querySelector(".vo-gtk-menu-label").textContent,'+
	'role:item.getAttribute("role"),checked:item.getAttribute("aria-checked"),disabled:item.getAttribute("aria-disabled")==="true",'+
	'selected:item.classList.contains("vo-selected"),rect:(r=>[r.x,r.y,r.width,r.height])(item.getBoundingClientRect())})),'+
	'separators:menu.querySelectorAll(".vo-gtk-menu-separator").length}))');
const titlePoint=async()=>evalBrowser('(r=>[r.x+r.width/2,r.y+r.height/2])('+editor+'.querySelector(".vo-window-title").getBoundingClientRect())');
const openByPointer=async()=>{
	const [x,y]=await titlePoint();
	await click(x,y,'right');
	await eventually('document.querySelectorAll(".vo-gtk-menu").length',count=>count===1,'window menu');
	return [x,y];
};
const itemCenter=(menu,text)=>{
	const item=menu.items.find(entry=>entry.text===text);
	assert.ok(item,'missing item '+text);
	return [item.rect[0]+item.rect[2]/2,item.rect[1]+item.rect[3]/2];
};
const choose=async text=>{
	const [menu]=await menus();
	const [x,y]=itemCenter(menu,text);
	await mouse('mouseMoved',x,y);
	await pause(60);
	await click(x,y);
};
const bounds=()=>evalBrowser('(e=>[e.offsetLeft,e.offsetTop,e.offsetWidth,e.offsetHeight])('+editor+')');
try{
	const response=await fetch(endpoint+'/json/new?about:blank',{method:'PUT'});
	assert.equal(response.ok,true,'Chromium unavailable');
	tab=await response.json();
	socket=new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve,reject)=>{
		socket.addEventListener('open',resolve,{once:true});
		socket.addEventListener('error',reject,{once:true});
	});
	socket.addEventListener('message',({data})=>{
		const msg=JSON.parse(data);
		if(msg.method==='Runtime.exceptionThrown')
			runtimeErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
		if(!msg.id)return;
		const request=tasks.get(msg.id);
		if(!request)return;
		tasks.delete(msg.id);
		if(msg.error)request.reject(Error(JSON.stringify(msg.error)));
		else request.resolve(msg.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
	await send('Page.navigate',{url:origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','boot');
	await evalBrowser('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await evalBrowser('window.vibeosApps.open("text-editor")');
	await eventually(editor+'?.dataset.windowId',Boolean,'editor');
	// on the dev server (astro dev) the page's own xfconf and workspace modules give the test a
	// second workspace; a production build bundles them and keeps the saved count
	const devModules=await evalBrowser('(async()=>{const own=name=>performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/"+name));'+
		'if(!own("xfconf.ts")||!own("workspaces.ts"))return false;'+
		'const {xfconf}=await import(own("xfconf.ts"));const {getWorkspaces}=await import(own("workspaces.ts"));'+
		'window.__windowMenuSmoke={xfconf,workspaces:getWorkspaces(),count:xfconf.getProperty("xfwm4","/general/workspace_count")};'+
		'xfconf.setProperty("xfwm4","/general/workspace_count",2);return true;})()');

	// 1. a right press opens xfwm4's entries as a GTK menu; its release does not pick an item
	const [px,py]=await openByPointer();
	let [menu]=await menus();
	assert.deepEqual(menu.items.map(item=>item.text),['Maximize','Minimize','Minimize Other Windows','Move','Resize',
		'Always on Top','Same as Other Windows','Roll Window Up','Always on Visible Workspace','Move to Another Workspace','Close']);
	assert.equal(menu.separators,4);
	assert.deepEqual(menu.items.filter(item=>item.checked!=null).map(item=>[item.text,item.role,item.checked]),
		[['Always on Top','menuitemradio','false'],['Same as Other Windows','menuitemradio','true'],
			['Always on Visible Workspace','menuitemcheckbox','false']]);
	assert.deepEqual([menu.rect[0],menu.rect[1]].map(Math.round),[Math.round(px),Math.round(py)],'the menu opens at the pointer');
	// Adwaita: 24 px items (16 px plus 4 px padding), 4 px menu padding, 1 px separators
	assert.deepEqual(menu.items.slice(0,2).map(item=>item.rect[3]),[24,24]);
	assert.equal(menu.rect[3],4+11*24+4*1+4);
	const style=await evalBrowser('(s=>[s.borderRadius,s.boxShadow,s.backgroundColor])(getComputedStyle(document.querySelector(".vo-gtk-menu")))');
	assert.equal(style[0],'5px');
	assert.equal(style[2],'rgb(255, 255, 255)');
	console.log('PASS right press opens the GTK menu with xfwm4 entries at the pointer: '+JSON.stringify(menu.rect));

	// 2. hover selects in GTK's colors, an insensitive item is skipped
	await mouse('mouseMoved',...itemCenter(menu,'Minimize'));
	await pause(80);
	[menu]=await menus();
	assert.equal(menu.items.find(item=>item.selected)?.text,'Minimize');
	assert.equal(await evalBrowser('getComputedStyle(document.querySelector(".vo-gtk-menuitem.vo-selected")).backgroundColor'),'rgb(53, 132, 228)');
	console.log('PASS hover selects with Adwaita #3584e4');

	// 3. keyboard: arrows move, Right opens the workspace submenu with its first sensitive item
	await key('Escape');
	assert.equal((await menus()).length,0,'Escape closes the menu');
	await openByPointer();
	await key('ArrowDown');
	[menu]=await menus();
	assert.equal(menu.items.find(item=>item.selected)?.text,'Maximize');
	await key('ArrowUp');
	[menu]=await menus();
	assert.equal(menu.items.find(item=>item.selected)?.text,'Close','ArrowUp wraps');
	for(const _ of Array(2))await key('ArrowUp');
	[menu]=await menus();
	assert.equal(menu.items.find(item=>item.selected)?.text,'Always on Visible Workspace');
	await key('ArrowDown');
	await key('ArrowRight');
	const open=await menus();
	assert.equal(open.length,2,'ArrowRight opens the submenu');
	assert.ok(open[1].items.length>=1);
	assert.equal(open[1].items[0].disabled,true,'the current workspace is insensitive');
	assert.ok(open[1].rect[0]>=Math.floor(open[0].rect[0]+open[0].rect[2]-2),'the submenu opens beside its item: '+JSON.stringify(open.map(m=>m.rect)));
	await key('ArrowLeft');
	assert.equal((await menus()).length,1,'ArrowLeft closes the submenu');
	console.log('PASS keyboard navigation, wraparound and the workspace submenu: '+JSON.stringify(open[1].items.map(item=>item.text)));

	// 4. mnemonics: x is Maximize; the menu then says Unmaximize
	await key('x');
	assert.equal((await menus()).length,0);
	assert.equal(await evalBrowser(editor+'.classList.contains("vo-maximized")'),true);
	await openByPointer();
	[menu]=await menus();
	assert.equal(menu.items[0].text,'Unmaximize');
	assert.equal(menu.items.find(item=>item.text==='Resize').disabled,true,'Resize is insensitive while maximized');
	await choose('Unmaximize');
	assert.equal(await evalBrowser(editor+'.classList.contains("vo-maximized")'),false);
	console.log('PASS mnemonic x maximizes, Unmaximize restores, Resize insensitive while maximized');

	// 5. Always on Top is a radio pair and keeps the window above a newer one
	await openByPointer();
	await choose('Always on Top');
	assert.equal(await evalBrowser(editor+'.classList.contains("vo-always-on-top")'),true);
	await evalBrowser('window.vibeosApps.open("browser")');
	await eventually('!!document.querySelector(".vo-window[aria-label*=\\"vibeBrowser\\"]")',Boolean,'other app window');
	const top=await evalBrowser('Number('+editor+'.style.zIndex)');
	const other=await evalBrowser('Number(document.querySelector(".vo-window[aria-label*=\\"vibeBrowser\\"]").style.zIndex)');
	assert.ok(top>other,'Always on top window must stay above focused windows');
	await evalBrowser(editor+'.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
	await openByPointer();
	[menu]=await menus();
	assert.deepEqual(menu.items.filter(item=>item.role==='menuitemradio').map(item=>item.checked),['true','false']);
	await choose('Same as Other Windows');
	assert.equal(await evalBrowser(editor+'.classList.contains("vo-always-on-top")'),false);
	console.log('PASS Always on Top and Same as Other Windows radio pair and stacking');

	// 6. Move: arrows move by 16 px, a click ends it; Resize: Escape puts the window back
	await openByPointer();
	await choose('Move');
	assert.equal(await evalBrowser('!!document.querySelector(".vo-moveresize-shield")'),true);
	const before=await bounds();
	await key('ArrowRight');
	await key('ArrowDown');
	const moved=await bounds();
	assert.deepEqual([moved[0]-before[0],moved[1]-before[1]],[16,16]);
	await mouse('mouseMoved',600,400);
	await mouse('mouseMoved',640,420);
	await pause(60);
	const followed=await bounds();
	assert.deepEqual([followed[0]-moved[0],followed[1]-moved[1]],[40,20],'the window follows the pointer');
	await click(640,420);
	assert.equal(await evalBrowser('!!document.querySelector(".vo-moveresize-shield")'),false,'a click ends the move');
	await openByPointer();
	await choose('Resize');
	const sized=await bounds();
	await key('ArrowRight');
	await key('ArrowRight');
	const wider=await bounds();
	assert.equal(wider[2]-sized[2],10,'first arrow picks the right side, the second resizes by 10 px');
	await key('Escape');
	assert.deepEqual(await bounds(),sized,'Escape restores the size');
	assert.equal(await evalBrowser('!!document.querySelector(".vo-moveresize-shield")'),false);
	console.log('PASS Move by keys and pointer, Resize by keys, Escape restores');

	// 7. Alt+Space opens the active window's menu from the keyboard, mnemonics underlined
	await evalBrowser(editor+'.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
	await key(' ',1);
	[menu]=await menus();
	assert.ok(menu,'Alt+Space opens the menu');
	assert.equal(menu.items.find(item=>item.selected)?.text,'Maximize');
	assert.equal(await evalBrowser('getComputedStyle(document.querySelector(".vo-gtk-menu .vo-gtk-mnemonic")).textDecorationLine'),'underline');
	await key('Escape');
	console.log('PASS Alt+Space opens the menu in keyboard mode');

	// 7b. resting on Move to Another Workspace opens its submenu; 2 moves the window there
	if(devModules){
		await openByPointer();
		[menu]=await menus();
		await mouse('mouseMoved',...itemCenter(menu,'Move to Another Workspace'));
		await eventually('document.querySelectorAll(".vo-gtk-menu").length',count=>count===2,'submenu after the popup delay');
		const [,submenu]=await menus();
		assert.deepEqual(submenu.items.map(item=>[item.text,item.disabled]),[['1 (Workspace 1)',true],['2 (Workspace 2)',false]]);
		const [sx,sy]=itemCenter(submenu,'2 (Workspace 2)');
		await mouse('mouseMoved',sx,sy);
		await click(sx,sy);
		assert.equal((await menus()).length,0);
		assert.deepEqual(await evalBrowser('['+editor+'.dataset.workspace,'+editor+'.classList.contains("vo-workspace-hidden")]'),['1',true]);
		await evalBrowser('window.__windowMenuSmoke.workspaces.moveTo('+editor+',0)');
		await evalBrowser('window.__windowMenuSmoke.xfconf.setProperty("xfwm4","/general/workspace_count",window.__windowMenuSmoke.count)');
		console.log('PASS the workspace submenu opens after the popup delay and moves the window to Workspace 2');
	}else console.log('SKIP Move to Another Workspace: the page bundles its modules (not the dev server)');

	// 8. Minimize, taskbar restore, Close, and no menu left in the page
	await openByPointer();
	await choose('Minimize');
	assert.equal(await evalBrowser(editor+'?.hidden'),true);
	await eventually('!!document.querySelector(".vo-tasklist-button[data-app-id=\\"editor\\"].vo-minimized")',Boolean,'minimized window button');
	await evalBrowser('document.querySelector(".vo-tasklist-button[data-app-id=\\"editor\\"]")?.click()');
	await eventually(editor+'?.hidden',hidden=>hidden===false,'window restore');
	await openByPointer();
	await choose('Close');
	await eventually(editor,value=>value==null,'window cleanup');
	assert.equal(await evalBrowser('document.querySelectorAll(".vo-gtk-menu, .vo-moveresize-shield").length'),0);
	assert.deepEqual(runtimeErrors,[],'Unhandled browser runtime errors');
	console.log('PASS Minimize, taskbar restore, Close and menu cleanup');
	console.log('Window system menu smoke passed');
}finally{
	if(socket)socket.close();
	if(tab)await fetch(endpoint+'/json/close/'+tab.id).catch(()=>{});
}
