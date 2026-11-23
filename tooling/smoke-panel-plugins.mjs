// Chromium validation of xfce4-panel plugin ids, the Add New Items dialog, the
// Items tab and migration of the earlier vibeos.panel.plugins.v1 list.
import assert from 'node:assert/strict';

const origin=process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint='http://127.0.0.1:'+(process.env.VIBEOS_CDP_PORT ?? '9357');
const key='vibeos.panel.plugins.v1';
const xfconfKey='vibeos.xfconf.v1';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let tab,socket,saved;
let next=0;
const pending=new Map();
const errors=[];
const send=(method,params={})=>new Promise((resolve,reject)=>{
	const id=++next;
	const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},30000);
	pending.set(id,{resolve(value){clearTimeout(timer);resolve(value);},reject(error){clearTimeout(timer);reject(error);}});
	socket.send(JSON.stringify({id,method,params}));
});
const evaluate=async expression=>{
	const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
	if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
	return result.result.value;
};
const waitFor=async(expression,predicate,label)=>{
	for(let i=0;i<100;i++){
		const value=await evaluate(expression);
		if(predicate(value))return value;
		await pause(90);
	}
	throw Error('Timeout waiting for '+label);
};
const pluginTypes=()=>evaluate('[...document.querySelectorAll(".vo-panel[data-panel-id=\'0\'] > [data-plugin-type]")]'+
	'.map(el=>el.dataset.pluginType)');
const menu=async(selector,path)=>{
	await evaluate('(()=>{const node=document.querySelector('+JSON.stringify(selector)+');'+
		'const r=node.getBoundingClientRect();node.dispatchEvent(new MouseEvent("contextmenu",'+
		'{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2}));})()');
	for(const label of path){
		const found=await evaluate('(()=>{const item=[...document.querySelectorAll(".vo-panel-popup-item")]'+
			'.find(e=>e.querySelector(".vo-panel-popup-label")?.textContent===' + JSON.stringify(label)+');'+
			'item?.click();return !!item;})()');
		assert.ok(found,'Missing panel menu item '+label);
	}
};
const addItem=async type=>{
	await waitFor('!!document.querySelector(".vo-panel-dialog[data-dialog=add-items]")',Boolean,'Add New Items dialog');
	await evaluate('document.querySelector(".vo-panel-dialog[data-dialog=add-items] [data-plugin-type='+type+']").click()');
	assert.equal(await evaluate('(()=>{const add=[...document.querySelectorAll(".vo-panel-dialog[data-dialog=add-items] button")]'+
		'.find(b=>b.textContent==="Add");const ok=!add.disabled;add.click();return ok;})()'),true,'Add disabled for '+type);
};
const closeDialog=name=>evaluate('[...document.querySelectorAll(".vo-panel-dialog[data-dialog='+name+'] button")]'+
	'.find(b=>b.textContent==="Close")?.click()');
try {
	const response=await fetch(endpoint+'/json/new?about:blank',{method:'PUT'});
	assert.ok(response.ok,'Could not create Chromium tab');
	tab=await response.json();
	socket=new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve,reject)=>{
		socket.addEventListener('open',resolve,{once:true});
		socket.addEventListener('error',reject,{once:true});
	});
	socket.addEventListener('message',event=>{
		const message=JSON.parse(event.data);
		if(message.method==='Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if(!message.id)return;
		const request=pending.get(message.id);
		if(!request)return;
		pending.delete(message.id);
		if(message.error)request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate',{url:origin});
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','boot');
	saved=await evaluate('({legacy:localStorage.getItem('+JSON.stringify(key)+'),xfconf:localStorage.getItem('+JSON.stringify(xfconfKey)+')})');
	await evaluate('localStorage.removeItem('+JSON.stringify(key)+');localStorage.removeItem('+JSON.stringify(xfconfKey)+')');
	await send('Page.reload',{ignoreCache:true});
	await pause(350);
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','reloaded desktop');
	await waitFor('document.querySelectorAll(".vo-panel > [data-plugin-type]").length',v=>v===3,'default plugin render');
	assert.deepEqual(await pluginTypes(),['applicationsmenu','docklike','clock']);
	assert.deepEqual(await evaluate('[...document.querySelectorAll(".vo-panel > [data-plugin-id]")].map(e=>e.dataset.pluginId)'),
		['plugin-1','plugin-2','plugin-3']);
	console.log('PASS original slim panel layout preserved as plugin-1..3 on panel-0');

	// A user of the earlier single-list registry keeps the layout.
	await evaluate('localStorage.removeItem('+JSON.stringify(xfconfKey)+');localStorage.setItem('+JSON.stringify(key)+','+
		JSON.stringify(JSON.stringify({version:1,items:[{id:'applicationsmenu',type:'applicationsmenu'},{id:'docklike',type:'docklike'},
			{id:'showdesktop',type:'showdesktop'},{id:'clock',type:'clock'}]}))+')');
	await send('Page.reload',{ignoreCache:true});
	await pause(350);
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','migrated desktop');
	await waitFor('document.querySelectorAll(".vo-panel > [data-plugin-type]").length',v=>v===4,'migrated plugin render');
	assert.deepEqual(await pluginTypes(),['applicationsmenu','docklike','showdesktop','clock']);
	const migrated=await evaluate('({legacy:localStorage.getItem('+JSON.stringify(key)+'),'+
		'stored:JSON.parse(localStorage.getItem('+JSON.stringify(xfconfKey)+')).values["xfce4-panel"]})');
	assert.equal(migrated.legacy,null);
	assert.deepEqual(migrated.stored['/panels/panel-0/plugin-ids'],[1,2,4,3]);
	assert.equal(migrated.stored['/plugins/plugin-4'],'showdesktop');
	console.log('PASS vibeos.panel.plugins.v1 migrates into /panels/panel-0/plugin-ids and is removed');

	await menu('.vo-panel-tasks',['Panel','Add New Items...']);
	await waitFor('!!document.querySelector(".vo-panel-dialog[data-dialog=add-items]")',Boolean,'Add New Items dialog');
	const catalog=await evaluate('[...document.querySelectorAll(".vo-panel-dialog[data-dialog=add-items] .vo-panel-item-row")]'+
		'.map(e=>[e.dataset.pluginType,e.getAttribute("aria-disabled")])');
	assert.deepEqual(Object.fromEntries(catalog),{actions:'false',applicationsmenu:'true',clock:'true',directorymenu:'false',
		docklike:'true',launcher:'false',separator:'false',showdesktop:'false',tasklist:'false',pager:'false'});
	await addItem('separator');
	await waitFor('document.querySelectorAll(".vo-panel .vo-panel-separator").length',v=>v===1,'Separator added');
	assert.deepEqual(await pluginTypes(),['applicationsmenu','docklike','showdesktop','clock','separator']);
	await closeDialog('add-items');
	console.log('PASS panel menu Add New Items lists every plugin and adds a Separator');

	await evaluate('document.querySelector(".vo-docklike-item[data-app-id=\\"editor\\"]")?.click()');
	await waitFor('!!document.querySelector(".vo-window[data-app-id=\\"editor\\"]")',Boolean,'Text Editor open');
	await evaluate('document.querySelector(".vo-panel-show-desktop")?.click()');
	await waitFor('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.hidden',v=>v===true,'Show Desktop hides window');
	await evaluate('document.querySelector(".vo-panel-show-desktop")?.click()');
	await waitFor('document.querySelector(".vo-window[data-app-id=\\"editor\\"]")?.hidden',v=>v===false,'Show Desktop restores window');
	console.log('PASS Show Desktop plugin operates real window manager');

	// Items tab of Panel Preferences: select, move down, persist.
	await menu('.vo-panel-show-desktop',['Panel','Panel Preferences...']);
	await waitFor('!!document.querySelector(".vo-xfce-settings[data-page=panel]")',Boolean,'Panel Preferences');
	await evaluate('[...document.querySelectorAll(".vo-xfce-notebook-tab")].find(e=>e.textContent==="Items").click()');
	await evaluate('document.querySelector(".vo-xfce-panel-plugin-item[data-plugin-type=showdesktop]").click()');
	await evaluate('document.querySelector(".vo-xfce-panel-plugin-tool[title^=\\"Move the currently selected item down\\"]").click()');
	await waitFor('JSON.stringify([...document.querySelectorAll(".vo-panel[data-panel-id=\'0\'] > [data-plugin-type]")].map(e=>e.dataset.pluginType))',
		v=>v===JSON.stringify(['applicationsmenu','docklike','clock','showdesktop','separator']),'Items tab move down');
	assert.equal(await evaluate('document.querySelector(".vo-xfce-panel-plugin-item[aria-selected=true]")?.dataset.pluginType'),'showdesktop');
	await send('Page.reload',{ignoreCache:true});
	await pause(350);
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','persisted panel boot');
	await waitFor('document.querySelector(".vo-panel-show-desktop")',Boolean,'plugin persistence');
	assert.deepEqual(await pluginTypes(),['applicationsmenu','docklike','clock','showdesktop','separator']);
	console.log('PASS Items tab ordering and Separator persist across reload');

	// Plugin menu Remove asks for confirmation, then drops the configuration.
	await menu('.vo-panel-show-desktop',['Remove']);
	await waitFor('document.querySelector(".vo-panel-dialog[data-dialog=confirm] strong")?.textContent',
		v=>v==='Are you sure that you want to remove "Show Desktop"?','remove confirmation');
	await evaluate('[...document.querySelectorAll(".vo-panel-dialog[data-dialog=confirm] button")].find(b=>b.textContent==="Remove").click()');
	await waitFor('!document.querySelector(".vo-panel-show-desktop")',Boolean,'Show Desktop removed');
	assert.deepEqual(await pluginTypes(),['applicationsmenu','docklike','clock','separator']);
	assert.equal(await evaluate('(async()=>{const m=await import("/src/dom/xfconf.ts");'+
		'return Object.keys(JSON.parse(localStorage.getItem(m.xfconfStorageKey)).values["xfce4-panel"]).some(k=>k.startsWith("/plugins/plugin-4"));})()'),false);
	console.log('PASS remove plugin from its menu after confirmation, configuration deleted');

	await menu('.vo-clock',['Remove']);
	await waitFor('!!document.querySelector(".vo-panel-dialog[data-dialog=confirm]")',Boolean,'clock confirmation');
	await evaluate('[...document.querySelectorAll(".vo-panel-dialog[data-dialog=confirm] button")].find(b=>b.textContent==="Remove").click()');
	await waitFor('!document.querySelector(".vo-panel .vo-clock")',Boolean,'Clock removed');
	await menu('.vo-panel-tasks',['Panel','Add New Items...']);
	await addItem('clock');
	await waitFor('!!document.querySelector(".vo-panel .vo-clock")',Boolean,'Clock re-added');
	assert.equal((await pluginTypes()).at(-1),'clock');
	assert.equal(await evaluate('document.querySelector(".vo-panel-dialog[data-dialog=add-items] [data-plugin-type=clock]").getAttribute("aria-disabled")'),'true');
	await closeDialog('add-items');
	console.log('PASS remove and re-add unique Clock plugin without losing clock behavior');
	assert.deepEqual(errors,[],'Browser exceptions during panel plugin changes');
	console.log('Panel plugin registry smoke passed');
}finally{
	if(socket?.readyState===WebSocket.OPEN && saved!==undefined){
		try{
			const restore=(name,value)=>value===null ? 'localStorage.removeItem('+JSON.stringify(name)+');' :
				'localStorage.setItem('+JSON.stringify(name)+','+JSON.stringify(value)+');';
			await evaluate(restore(key,saved.legacy)+restore(xfconfKey,saved.xfconf));
			console.log('RESTORED prior panel plugin configuration');}
		catch(error){console.error('Could not restore panel configuration',error.message);}
	}
	if(socket)socket.close();
	if(tab)await fetch(endpoint+'/json/close/'+tab.id).catch(()=>{});
}
