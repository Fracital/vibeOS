// Chromium checks for Xfce-style panel context menus and live start icon settings.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const storage = 'vibeos.xfconf.v1';
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
let tab;
let ws;
let requestId = 0;
let saved;
const pending = new Map();
const errors = [];
const send = (method,params={}) => new Promise((resolve,reject)=>{
	const id=++requestId;
	const timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout CDP '+method));},30000);
	pending.set(id,{resolve(value){clearTimeout(timer);resolve(value);},reject(error){clearTimeout(timer);reject(error);}});
	ws.send(JSON.stringify({id,method,params}));
});
const evaluate = async expression => {
	const data=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
	if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description ?? data.exceptionDetails.text);
	return data.result.value;
};
const eventually = async (expression,test,description) => {
	let result;
	for(let count=0;count<100;count++){
		result=await evaluate(expression);
		if(test(result))return result;
		await pause(90);
	}
	throw Error('Timed out: '+description+' '+JSON.stringify(result));
};
const open = async selector => {
	await evaluate('(()=>{const node=document.querySelector('+JSON.stringify(selector)+');'+
		'if(!node)throw Error("Missing context source");'+
		'node.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:200,clientY:18}));})()');
	return eventually('!!document.querySelector(".vo-panel-popup")',Boolean,'panel popup');
};
// Menu labels without the submenu arrow, top-level menu first.
const labels = () => evaluate('[...document.querySelectorAll(".vo-panel-popup-item .vo-panel-popup-label")].map(item=>item.textContent.trim())');
const action = async label => {
	assert.equal(await evaluate('(()=>{const node=[...document.querySelectorAll(".vo-panel-popup-item")]'+
		'.find(button=>button.querySelector(".vo-panel-popup-label")?.textContent?.trim()==='+JSON.stringify(label)+');'+
		'node?.click();return !!node;})()'),true,'Missing panel menu action '+label);
};
try{
	const response=await fetch(endpoint+'/json/new?about:blank',{method:'PUT'});
	assert.ok(response.ok,'No Chromium CDP connection');
	tab=await response.json();
	ws=new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve,reject)=>{
		ws.addEventListener('open',resolve,{once:true});
		ws.addEventListener('error',reject,{once:true});
	});
	ws.addEventListener('message',event=>{
		const msg=JSON.parse(event.data);
		if(msg.method==='Runtime.exceptionThrown')
			errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
		if(!msg.id)return;
		const request=pending.get(msg.id);
		if(!request)return;
		pending.delete(msg.id);
		if(msg.error)request.reject(Error(JSON.stringify(msg.error)));
		else request.resolve(msg.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Page.navigate',{url:origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted',value=>value==='true','desktop boot');
	saved=await evaluate('localStorage.getItem('+JSON.stringify(storage)+')');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');

	// xfce_panel_plugin_menu_get(): plugin title, Properties, About, Move,
	// Remove and the Panel submenu.
	await open('.vo-applications');
	const properties=await labels();
	assert.deepEqual(properties,['Applications Menu','Properties','About','Move','Remove','Panel']);
	await action('Panel');
	const submenu=await labels();
	for(const label of ['Add New Items...','Panel Preferences...','Log Out','Help','About'])
		assert.ok(submenu.includes(label),'Panel submenu lacks '+label);
	assert.ok(!submenu.includes('Lock Panel'),'Lock Panel belongs to the panel window menu only');
	await action('Properties');
	await eventually('document.querySelector(".vo-xfce-settings[data-page=panel]")?.querySelector("[role=tab][aria-selected=true]")?.textContent',
		value=>value==='Applications Menu','plugin config opens correct notebook tab');
	assert.equal(await evaluate('!!document.querySelector(".vo-xfce-appmenu-icon-controls")'),true);
	console.log('PASS right-click start menu icon opens Applications Menu plugin configuration');

	await evaluate('(()=>{const dialog=document.querySelector(".vo-xfce-settings[data-page=panel]");'+
		'const icon=dialog.querySelector(".vo-xfce-appmenu-icon-controls select");'+
		'icon.value="places/24/start-here.png";icon.dispatchEvent(new Event("change",{bubbles:true}));'+
		'const title=dialog.querySelector(".vo-xfce-appmenu-title-input");title.value="Start Here";'+
		'title.dispatchEvent(new Event("change",{bubbles:true}));'+
		'const row=[...dialog.querySelectorAll(".vo-xfce-check")].find(e=>e.textContent?.includes("Show button title"));'+
		'const toggle=row.querySelector("input");toggle.checked=false;'+
		'toggle.dispatchEvent(new Event("change",{bubbles:true}));return true;})()');
	await eventually('document.querySelector(".vo-applications img")?.getAttribute("src")',
		value=>value?.includes('places/24/start-here.png'),'live start icon update');
	const live=await evaluate('({src:document.querySelector(".vo-applications img")?.getAttribute("src"),'+
		'captionHidden:document.querySelector(".vo-applications span")?.hidden,'+
		'buttonWidth:document.querySelector(".vo-applications")?.getBoundingClientRect().width})');
	assert.match(live.src,/places\/24\/start-here\.png/);
	assert.equal(live.captionHidden,true);
	assert.ok(live.buttonWidth <= 40,'Hidden start label did not collapse button');
	console.log('PASS start icon, text and compact icon-only mode update live');
	await evaluate('(()=>{const dialog=document.querySelector(".vo-xfce-settings[data-page=panel]");'+
		'const row=[...dialog.querySelectorAll(".vo-xfce-check")].find(e=>e.textContent?.includes("Show generic names"));'+
		'const input=row.querySelector("input");input.checked=true;'+
		'input.dispatchEvent(new Event("change",{bubbles:true}));})()');
	// vibeos-browser.desktop: Name=vibeBrowser, GenericName=Web Browser
	const browserLabel='document.querySelector(".vo-application-menu .vo-menu-item[data-desktop-id=\\"vibeos-browser.desktop\\"] > span")?.textContent';
	await eventually(browserLabel,value=>value==='Web Browser','generic desktop application label');
	await evaluate('(()=>{const dialog=document.querySelector(".vo-xfce-settings[data-page=panel]");'+
		'const row=[...dialog.querySelectorAll(".vo-xfce-check")].find(e=>e.textContent?.includes("Show generic names"));'+
		'const input=row.querySelector("input");input.checked=false;'+
		'input.dispatchEvent(new Event("change",{bubbles:true}));})()');
	await eventually(browserLabel,value=>value==='vibeBrowser','named desktop application label');
	console.log('PASS generic name preference changes actual first-party Applications entries');

	const tasklist='.vo-panel[data-panel-id="1"] > [data-plugin-type=tasklist]';
	await open(tasklist);
	const dock=await labels();
	assert.equal(dock[0],'Window Buttons');
	assert.ok(!dock.includes('Applications Menu'));
	await action('Panel');
	await action('Panel Preferences...');
	await eventually('[...document.querySelectorAll(".vo-xfce-settings[data-page=panel]")].at(-1)?.querySelector("[role=tab][aria-selected=true]")?.textContent',
		value=>value==='Display','panel preferences open Display tab');
	console.log('PASS plugin menu Panel submenu opens panel-wide preferences, not plugin settings');

	// Unlock through the preferences, then use the panel window menu on a handle.
	await evaluate('(()=>{const dialog=[...document.querySelectorAll(".vo-xfce-settings[data-page=panel]")].at(-1);'+
		'const row=[...dialog.querySelectorAll(".vo-xfce-check")].find(e=>e.textContent?.includes("Lock panel"));'+
		'const input=row.querySelector("input");if(input.checked)input.click();return input.checked;})()');
	await eventually('document.querySelectorAll(".vo-panel[data-panel-id=\'1\'] > .vo-panel-move-handle").length',
		count=>count===2,'Unlocked panel shows both move handles');
	await open('.vo-panel-move-handle');
	assert.deepEqual(await labels(),['Panel','Add New Items...','Panel Preferences...','Lock Panel','Log Out','Help','About']);
	assert.equal(await evaluate('[...document.querySelectorAll(".vo-panel-popup-item")].find(e=>e.textContent.includes("Lock Panel"))?.getAttribute("aria-checked")'),'false');
	await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
	assert.equal(await evaluate('!!document.querySelector(".vo-panel-popup")'),false);
	await evaluate('document.querySelector(".vo-panel-move-handle")?.dispatchEvent('+
		'new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}))');
	await eventually('document.querySelector("#vibeos-root")?.dataset.xfcePanelPosition',
		value=>value==='bottom','keyboard move unlocked panel to bottom');
	await evaluate('document.querySelector(".vo-panel-move-handle")?.dispatchEvent('+
		'new KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true,cancelable:true}))');
	await eventually('document.querySelector("#vibeos-root")?.dataset.xfcePanelPosition',
		value=>value==='top','keyboard move unlocked panel to top');
	await pause(300);
	const pointer=await evaluate('(()=>{const r=document.querySelector(".vo-panel-move-handle").getBoundingClientRect();'+
		'return {x:r.left+r.width/2,y:r.top+r.height/2,bottom:innerHeight-15};})()');
	await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:pointer.x,y:pointer.y});
	await send('Input.dispatchMouseEvent',{type:'mousePressed',x:pointer.x,y:pointer.y,button:'left',clickCount:1});
	await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:pointer.x,y:pointer.y+40,button:'left',buttons:1});
	await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:pointer.x,y:pointer.bottom,button:'left',buttons:1});
	await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:pointer.x,y:pointer.bottom,button:'left',clickCount:1});
	await eventually('document.querySelector("#vibeos-root")?.dataset.xfcePanelPosition',
		value=>value==='bottom','pointer-drag unlocked panel to bottom');
	console.log('PASS unlock handles, keyboard and pointer move panel between screen edges');
	await pause(300);
	await open('.vo-panel-move-handle');
	await action('Lock Panel');
	await pause(300);
	await eventually('document.querySelectorAll(".vo-panel-move-handle").length',
		count=>count===0,'lock hides panel movement handles');
	assert.equal(await evaluate('document.querySelector("#vibeos-root")?.dataset.xfcePanelLocked'),'true');
	console.log('PASS Lock Panel hides movement handles and Escape dismissal');

	// a window button's context menu is the window's menu, not the plugin menu
	await evaluate('window.vibeosApps.open("text-editor")');
	await eventually('!!document.querySelector(".vo-tasklist-button")',Boolean,'window button');
	await evaluate('document.querySelector(".vo-tasklist-button")?.dispatchEvent('+
		'new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:140,clientY:12}))');
	await eventually('!!document.querySelector(".vo-panel-popup")',Boolean,'window menu');
	const windowMenu=await labels();
	assert.equal(windowMenu[0],'Minimize');
	assert.ok(windowMenu.includes('Close') && !windowMenu.includes('Panel'),'window menu '+JSON.stringify(windowMenu));
	await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
	console.log('PASS Window Buttons item context menu is the window menu, not the panel menu');

	await send('Emulation.setDeviceMetricsOverride',{width:420,height:600,deviceScaleFactor:1,mobile:false});
	await evaluate('document.querySelector('+JSON.stringify(tasklist)+')?.dispatchEvent('+
		'new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:414,clientY:14}))');
	const rect=await evaluate('(()=>{const menu=document.querySelector(".vo-panel-popup");'+
		'const r=menu?.getBoundingClientRect();return {open:!!menu,right:r?.right,bottom:r?.bottom};})()');
	assert.equal(rect.open,true);
	assert.ok(rect.right<=421 && rect.bottom<=600,'Panel popup clipped by narrow viewport');
	assert.deepEqual(errors,[],'Browser errors during panel menus');
	console.log('PASS narrow panel menu positioning and clean browser runtime');
	console.log('Panel context-menu smoke passed');
}finally{
	if(ws?.readyState===WebSocket.OPEN && saved!==undefined){
		try{await evaluate(saved===null ? 'localStorage.removeItem('+JSON.stringify(storage)+')' :
			'localStorage.setItem('+JSON.stringify(storage)+','+JSON.stringify(saved)+')');
			console.log('RESTORED original panel settings storage');}
		catch(error){console.error('Cannot restore panel storage:',error.message);}
	}
	if(ws)ws.close();
	if(tab)await fetch(endpoint+'/json/close/'+tab.id).catch(()=>{});
}
