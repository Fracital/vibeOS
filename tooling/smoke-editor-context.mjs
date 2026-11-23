// Real Chromium CDP regression for the XFCE-inspired Text Editor context menu.
// Reuses one existing Chrome process and closes its disposable tab on exit.
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://localhost:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let page;
let socket;
let serial = 0;
const waiting = new Map();
const exceptions = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++serial;
	const timeout = setTimeout(() => { waiting.delete(id); reject(Error('CDP timeout ' + method)); }, 30000);
	waiting.set(id, {
		resolve: result => { clearTimeout(timeout); resolve(result); },
		reject: error => { clearTimeout(timeout); reject(error); },
	});
	socket.send(JSON.stringify({id, method, params}));
});
const evaluate = async expression => {
	const result = await send('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
	if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
	return result.result.value;
};
const inspect = source => evaluate(`(() => {${source}})()`);
const waitFor = async (expression, predicate, name, timeout=15000) => {
	const deadline = Date.now()+timeout;
	let last;
	while(Date.now()<deadline){
		last = await evaluate(expression);
		if(predicate(last))return last;
		await pause(100);
	}
	throw Error('Timeout waiting for '+name+': '+JSON.stringify(last));
};
const click = async selector => {
	const point=await inspect(`const node=document.querySelector(${JSON.stringify(selector)});if(!node)return null;node.scrollIntoView({block:'nearest'});const rect=node.getBoundingClientRect();const x=rect.left+rect.width/2;const y=rect.top+rect.height/2;return {x,y,visible:rect.width>0&&rect.height>0&&(node===document.elementFromPoint(x,y)||node.contains(document.elementFromPoint(x,y)))};`);
	assert.ok(point?.visible, 'Click target hidden: '+selector+' '+JSON.stringify(point));
	await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});
	await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',clickCount:1});
	await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',clickCount:1});
};
const rightClick = async () => {
	const point=await inspect('const t=document.querySelector(".vo-app-editor-text");if(!t)return null;const r=t.getBoundingClientRect();return {x:r.left+r.width*.75,y:r.top+Math.min(65,r.height/3),visible:r.width>0&&r.height>0};');
	assert.ok(point?.visible,'Editor textarea not visible');
	await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});
	await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'right',clickCount:1});
	await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'right',clickCount:1});
	await waitFor('!!document.querySelector(".vo-app-editor-context")', Boolean, 'native right-click popup');
};
const states = () => evaluate('[...document.querySelectorAll(".vo-app-editor-context-item")].map(e=>({label:e.dataset.action,disabled:e.disabled,role:e.getAttribute("role")}))');
const perform = async action => {
	const selector = '.vo-app-editor-context-item[data-action='+JSON.stringify(action)+']';
	const enabled = await evaluate('document.querySelector('+JSON.stringify(selector)+')?.disabled === false');
	assert.equal(enabled,true, 'Context action not enabled: '+action+' '+JSON.stringify(await states()));
	await click(selector);
};
const textState = () => evaluate('(()=>{const t=document.querySelector(".vo-app-editor-text");return {value:t.value,start:t.selectionStart,end:t.selectionEnd,focused:document.activeElement===t,title:document.querySelector(".vo-window:has(.vo-app-editor) .vo-window-title")?.textContent??""};})()');
const setSelection = async (start,end=start) => {
	await inspect(`const t=document.querySelector('.vo-app-editor-text');t.focus();t.setSelectionRange(${start},${end});return true;`);
};
const key = async (name,code,modifiers=0) => {
	await send('Input.dispatchKeyEvent',{type:'keyDown',key:name,code,modifiers,windowsVirtualKeyCode:name==='F10'?121:name==='Escape'?27:name.toUpperCase().charCodeAt(0)});
	await send('Input.dispatchKeyEvent',{type:'keyUp',key:name,code,modifiers});
};
try {
	const response=await fetch(endpoint+'/json/new?about:blank',{method:'PUT'});
	assert.ok(response.ok,'Existing Chrome CDP unavailable');
	page=await response.json();
	socket=new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
	socket.addEventListener('message',event=>{
		const item=JSON.parse(event.data);
		if(item.method==='Runtime.exceptionThrown') exceptions.push(item.params.exceptionDetails.exception?.description??item.params.exceptionDetails.text);
		if(!item.id)return;
		const pending=waiting.get(item.id);
		if(!pending)return;
		waiting.delete(item.id);
		if(item.error)pending.reject(Error(JSON.stringify(item.error)));
		else pending.resolve(item.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
	await send('Page.navigate',{url:origin});
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted',v=>v==='true','desktop boot');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await evaluate('document.querySelector(".vo-applications")?.click()');
	for(const name of ['Office','Text Editor']){
		const result=await inspect(`const items=[...document.querySelectorAll('.vo-application-menu .vo-menu-entry')];const node=items.find(e=>e.querySelector(':scope > .vo-menu-item > span')?.textContent===${JSON.stringify(name)});node?.querySelector(':scope > .vo-menu-item')?.click();return !!node;`);
		assert.ok(result,'Applications menu entry unavailable: '+name);
	}
	await waitFor('!!document.querySelector(".vo-app-editor-text")', Boolean, 'Text Editor window');
	assert.equal(await evaluate('document.querySelector(".vo-app-editor-text")?.getAttribute("aria-label")'),'Document content');
	await rightClick();
	const empty=await states();
	assert.deepEqual(empty.map(e=>e.label),['Undo','Redo','Cut','Copy','Paste','Delete','Select All']);
	for(const name of ['Undo','Redo','Cut','Copy','Delete','Select All'])assert.equal(empty.find(e=>e.label===name).disabled,true,name+' should be disabled on empty document');
	await key('Escape','Escape');
	assert.equal(await evaluate('document.querySelector(".vo-app-editor-context")===null'),true);
	console.log('PASS context actions, empty states, Escape dismissal and accessible textarea');

	await setSelection(0);
	await send('Input.insertText',{text:'alpha beta gamma'});
	assert.equal((await textState()).value,'alpha beta gamma');
	await rightClick();
	assert.equal((await states()).find(e=>e.label==='Undo')?.disabled,false,'Native undo should be enabled after typing');
	await perform('Undo');
	assert.equal((await textState()).value,'');
	await rightClick();
	assert.equal((await states()).find(e=>e.label==='Redo')?.disabled,false,'Native redo should be enabled after undo');
	await perform('Redo');
	assert.equal((await textState()).value,'alpha beta gamma');
	console.log('PASS native textarea Undo and Redo preserve real keyboard editing history');

	await setSelection(6,10);
	await rightClick();
	assert.equal((await states()).find(e=>e.label==='Cut')?.disabled,false,'Selected text should enable Cut');
	assert.equal((await states()).find(e=>e.label==='Copy')?.disabled,false,'Selected text should enable Copy');
	await perform('Cut');
	assert.equal((await textState()).value,'alpha  gamma');
	await rightClick();
	await perform('Undo');
	assert.equal((await textState()).value,'alpha beta gamma');
	await setSelection(6,10);
	await rightClick();
	await perform('Delete');
	assert.equal((await textState()).value,'alpha  gamma');
	await rightClick();
	await perform('Undo');
	assert.equal((await textState()).value,'alpha beta gamma');
	await setSelection(5);
	await rightClick();
	assert.equal((await states()).find(e=>e.label==='Delete')?.disabled,false,'Delete should remove the character at the caret');
	await perform('Delete');
	assert.equal((await textState()).value,'alphabeta gamma');
	await rightClick();
	await perform('Undo');
	assert.equal((await textState()).value,'alpha beta gamma');
	await setSelection((await textState()).value.length);
	await rightClick();
	assert.equal((await states()).find(e=>e.label==='Delete')?.disabled,true,'Delete should be disabled at end of document');
	await key('Escape','Escape');
	console.log('PASS real Cut/Delete selection and forward-character edits with native Undo');

	await setSelection(0);
	await rightClick();
	await perform('Select All');
	assert.equal((await textState()).end,(await textState()).value.length);
	console.log('PASS Select All retains textarea focus and selects document');

	await setSelection(0,5);
	await rightClick();
	await perform('Copy');
	assert.equal((await textState()).value,'alpha beta gamma','Copy changed the document');
	assert.deepEqual([(await textState()).start,(await textState()).end],[0,5],'Copy lost the selected text');
	const clipboard=await evaluate('navigator.clipboard?.readText().catch(error=>"unavailable:"+error.name)');
	console.log('Clipboard readback:',clipboard);
	if(clipboard==='alpha'){
		await setSelection(0,5);
		await rightClick();
		await waitFor('[...document.querySelectorAll(".vo-app-editor-context-item")].find(e=>e.dataset.action==="Paste")?.disabled',v=>v===false,'clipboard Paste state');
		await perform('Paste');
		assert.equal((await textState()).value,'alpha beta gamma');
		console.log('PASS actual Chrome clipboard Copy/Paste context actions');
	}else{
		assert.match(String(clipboard),/^unavailable:/,'Clipboard copy did not preserve selection');
		await rightClick();
		await waitFor('[...document.querySelectorAll(".vo-app-editor-context-item")].find(e=>e.dataset.action==="Paste")?.disabled',v=>v===true,'disabled Paste without clipboard permission');
		await key('Escape','Escape');
		console.log('PASS denied Chrome clipboard reads disable Paste without altering the document');
	}

	await evaluate(`(()=>{
		const descriptor=Object.getOwnPropertyDescriptor(navigator,'clipboard');
		Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=> 'inserted',writeText:async()=>{}}});
		window.__restoreEditorClipboard=()=>{
			if(descriptor)Object.defineProperty(navigator,'clipboard',descriptor);
			else delete navigator.clipboard;
			delete window.__restoreEditorClipboard;
		};
	})()`);
	await setSelection(6,10);
	await rightClick();
	await waitFor('[...document.querySelectorAll(".vo-app-editor-context-item")].find(e=>e.dataset.action==="Paste")?.disabled',v=>v===false,'Paste enabled by clipboard fixture');
	await perform('Paste');
	await waitFor('document.querySelector(".vo-app-editor-text")?.value',v=>v==='alpha inserted gamma','clipboard paste text');
	await rightClick();
	await perform('Undo');
	assert.equal((await textState()).value,'alpha beta gamma');
	await evaluate('window.__restoreEditorClipboard()');
	console.log('PASS Paste branch with scoped clipboard fixture, selection replacement and native Undo');

	await setSelection(2);
	await key('F10','F10',8);
	await waitFor('!!document.querySelector(".vo-app-editor-context")',Boolean,'Shift+F10 popup');
	assert.equal(await evaluate('document.querySelector(".vo-app-editor-context")?.getAttribute("role")'),'menu');
	assert.equal(await evaluate('document.activeElement?.getAttribute("role")'),'menuitem');
	const firstKeyboardItem=await evaluate('document.activeElement?.dataset.action');
	await key('ArrowDown','ArrowDown');
	assert.notEqual(await evaluate('document.activeElement?.dataset.action'),firstKeyboardItem,'ArrowDown did not move context menu focus');
	await key('Escape','Escape');
	assert.equal((await textState()).focused,true);
	await key('ContextMenu','ContextMenu');
	await waitFor('!!document.querySelector(".vo-app-editor-context")',Boolean,'ContextMenu key opens popup');
	await key('Escape','Escape');
	console.log('PASS Shift+F10, ContextMenu key, ArrowDown focus and Escape restores textarea focus');

	await send('Emulation.setDeviceMetricsOverride',{width:490,height:355,deviceScaleFactor:1,mobile:false});
	await pause(150);
	await rightClick();
	const geometry=await inspect('const r=document.querySelector(".vo-app-editor").getBoundingClientRect();const m=document.querySelector(".vo-app-editor-context").getBoundingClientRect();return {left:m.left-r.left,right:m.right-r.right,top:m.top-r.top,bottom:m.bottom-r.bottom};');
	assert.ok(geometry.left>=-1&&geometry.right<=1&&geometry.top>=-1&&geometry.bottom<=1,'Context menu overflow: '+JSON.stringify(geometry));
	console.log('PASS context menu respects narrow window edges');
	await key('Escape','Escape');
	await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
	const ui=await inspect('const root=document.querySelector(".vo-app-editor");const rich=root.querySelector(".vo-app-editor-rich input");rich.click();return {preview:root.classList.contains("vo-app-editor-in-rich")||!!root.querySelector(".vo-app-editor-in-rich"),menus:[...root.querySelectorAll(".vo-app-editor-menu summary")].map(e=>e.textContent),title:document.querySelector(".vo-window:has(.vo-app-editor) .vo-window-title")?.textContent};');
	assert.deepEqual(ui.menus,['File','Edit','View','Format']);
	assert.match(ui.title??' ',/untitled.md|untitled.txt/);
	assert.ok(await evaluate('document.querySelector(".vo-app-editor-body")?.classList.contains("vo-app-editor-in-rich")'),'Rich preview did not toggle');
	const saved=await inspect(`
		const root=document.querySelector('.vo-app-editor');
		const file=[...root.querySelectorAll('.vo-app-editor-menu')].find(item=>item.querySelector('summary')?.textContent==='File');
		const save=[...file.querySelectorAll('button')].find(item=>item.textContent==='Save');
		file.open=true;
		save?.click();
		return {clicked:!!save,status:root.querySelector('.vo-app-editor-status')?.textContent};
	`);
	assert.equal(saved.clicked,true,'Existing File > Save action missing');
	assert.match(saved.status??'',/Saved untitled.md/);
	await setSelection((await textState()).value.length);
	await send('Input.insertText',{text:'!'});
	assert.ok((await textState()).value.endsWith('!'),'Editor typing after save failed');
	const confirmation=await inspect(`
		window.__originalEditorConfirm=window.confirm;
		let called=false;
		window.confirm=()=>{called=true;return false;};
		document.querySelector('.vo-window:has(.vo-app-editor) .vo-window-close')?.click();
		return {called,stillOpen:!!document.querySelector('.vo-app-editor')};
	`);
	assert.deepEqual(confirmation,{called:true,stillOpen:true},'Unsaved close confirmation was bypassed');
	await evaluate('window.confirm=()=>true;document.querySelector(".vo-window:has(.vo-app-editor) .vo-window-close")?.click();');
	await waitFor('document.querySelector(".vo-app-editor")===null',Boolean,'editor cleanup after confirmed unsaved changes');
	await evaluate('window.confirm=window.__originalEditorConfirm;delete window.__originalEditorConfirm;');
	console.log('PASS existing toolbar, Markdown preview, Save download, dirty tracking and unsaved close guard');
	assert.deepEqual(exceptions,[],'Chrome editor JavaScript exceptions');
	console.log('XFCE Mousepad context integration smoke passed');
} finally {
	if(socket)await evaluate('window.__restoreEditorClipboard?.()').catch(()=>{});
	if(socket)await evaluate('if(window.__originalEditorConfirm){window.confirm=window.__originalEditorConfirm;delete window.__originalEditorConfirm;}').catch(()=>{});
	if(socket)socket.close();
	if(page)await fetch(endpoint+'/json/close/'+page.id).catch(()=>{});
}
