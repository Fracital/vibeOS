// Chromium system-window right-click behavior inspired by XFWM4 src/menu.c.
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
const open=async()=>{
	await evalBrowser('(()=>{const icon=document.querySelector(".vo-window[data-app-id=\\"editor\\"] .vo-window-title");'+
		'icon?.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:420,clientY:180}));'+
		'return !!icon;})()');
	await eventually('[...document.querySelectorAll(".vo-window-popup")].some(p=>!p.hidden)',Boolean,'system menu');
};
const click=async label=>{
	assert.equal(await evalBrowser('(()=>{const action=[...document.querySelectorAll(".vo-window-popup:not([hidden]) button")]'+
		'.find(item=>item.textContent?.trim()==='+JSON.stringify(label)+');action?.click();return !!action;})()'),true,
		'Missing system menu action: '+label);
};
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
	await send('Page.navigate',{url:origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','boot');
	await evalBrowser('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await evalBrowser('window.vibeosApps.open("text-editor")');
	await eventually('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.dataset.windowId',Boolean,'editor');
	await open();
	const actions=await evalBrowser('[...document.querySelectorAll(".vo-window-popup:not([hidden]) button")].map(e=>e.textContent.trim())');
	assert.deepEqual(actions,['Maximize','Minimize','Always on Top','Close']);
	await click('Maximize');
	assert.equal(await evalBrowser('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.classList.contains("vo-maximized")'),true);
	await open();
	await click('Restore');
	assert.equal(await evalBrowser('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.classList.contains("vo-maximized")'),false);
	console.log('PASS titlebar system menu Maximize and Restore');

	await open();
	await click('Always on Top');
	assert.equal(await evalBrowser('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.classList.contains("vo-always-on-top")'),true);
	const top=await evalBrowser('Number(document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.style.zIndex)');
	await evalBrowser('window.vibeosApps.open("browser")');
	await eventually('!!document.querySelector(".vo-window[aria-label*=\\"vibeBrowser\\"]")',Boolean,'other app window');
	const other=await evalBrowser('Number(document.querySelector(".vo-window[aria-label*=\\"vibeBrowser\\"]")?.style.zIndex)');
	assert.ok(top>other,'Always on top window must stay above focused windows');
	await open();
	assert.ok((await evalBrowser('[...document.querySelectorAll(".vo-window-popup:not([hidden]) button")].map(e=>e.textContent.trim())')).includes('Always on Top ✓'));
	await click('Always on Top ✓');
	assert.equal(await evalBrowser('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.classList.contains("vo-always-on-top")'),false);
	console.log('PASS functional Always on Top toggling and stacking precedence');

	await open();
	await evalBrowser('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
	assert.equal(await evalBrowser('[...document.querySelectorAll(".vo-window-popup")].some(e=>!e.hidden)'),false);
	await open();
	await click('Minimize');
	assert.equal(await evalBrowser('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.hidden'),true);
	// the editor's Window Buttons entry restores it
	await eventually('!!document.querySelector(".vo-tasklist-button[data-app-id=\\"editor\\"].vo-minimized")',Boolean,'minimized window button');
	await evalBrowser('document.querySelector(".vo-tasklist-button[data-app-id=\\"editor\\"]")?.click()');
	await eventually('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.hidden',hidden=>hidden===false,'window restore');
	await open();
	await click('Close');
	await eventually('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")',value=>value==null,'window cleanup');
	assert.equal(await evalBrowser('document.querySelectorAll(".vo-window-popup").length'),1,
		'Window menu should be cleaned on close, leaving only browser window menu');
	assert.deepEqual(runtimeErrors,[],'Unhandled browser runtime errors');
	console.log('PASS Escape, Minimize, taskbar restore, Close and popup cleanup');
	console.log('Window system menu smoke passed');
}finally{
	if(socket)socket.close();
	if(tab)await fetch(endpoint+'/json/close/'+tab.id).catch(()=>{});
}
