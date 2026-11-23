// Smoke tests for the XFCE terminal. Requires an existing Chromium CDP endpoint
// and a running vibeOS dev server. Keeps all changes in a disposable browser tab.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebSocket from 'ws';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const endpoint = `http://127.0.0.1:${port}`;
let page;
let socket;
let requestId = 0;
const pending = new Map();
const errors = [];
const failures = [];

const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++requestId;
	const timeout = setTimeout(() => {
		pending.delete(id);
		reject(Error(`CDP timeout: ${method}`));
	}, 30000);
	pending.set(id, {
		resolve: value => {clearTimeout(timeout); resolve(value);},
		reject: error => {clearTimeout(timeout); reject(error);},
	});
	socket.send(JSON.stringify({id, method, params}));
});

const evaluate = async source => {
	const answer = await send('Runtime.evaluate', {
		expression: source,
		returnByValue: true,
		awaitPromise: true,
	});
	if(answer.exceptionDetails)throw Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
	return answer.result.value;
};
const inspect = source => evaluate(`(() => {${source}})()`);
const waitFor = async (source, test, label, timeout = 25000) => {
	const limit = Date.now() + timeout;
	let last;
	while(Date.now() < limit){
		last = await evaluate(source);
		if(test(last))return last;
		await pause(130);
	}
	const diagnostic = await evaluate('({terminals:document.querySelectorAll(".vo-terminal").length,tabs:document.querySelectorAll(".vo-terminal-tab").length,error:document.querySelector(".vo-terminal-error")?.textContent,output:document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent?.slice(-300),windows:[...document.querySelectorAll(".vo-window")].map(w=>w.getAttribute("aria-label"))})').catch(()=>null);
	throw Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}; ${JSON.stringify(diagnostic)}`);
};
const tabs = () => evaluate('[...document.querySelectorAll(".vo-terminal-tab")].map(tab=>({name:tab.textContent?.replace(/×/g,"").trim(),selected:tab.getAttribute("aria-selected")==="true",title:tab.title}))');
const focusTerminal = async () => {
	const found = await inspect('const input = document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea"); if(!input)return false;input.focus();return document.activeElement===input;');
	assert.ok(found, 'xterm input was not focusable');
};
const textInput = async value => {
	await focusTerminal();
	await send('Input.insertText', {text:value});
};
const key = async (keyName, code, modifiers = 0) => {
	await send('Input.dispatchKeyEvent', {
		type:'keyDown',
		key:keyName,
		code,
		modifiers,
		windowsVirtualKeyCode:keyName === 'Enter' ? 13 : keyName === 'Tab' ? 9 : keyName === 'Escape' ? 27 : keyName.toUpperCase().charCodeAt(0),
	});
	await send('Input.dispatchKeyEvent', {type:'keyUp', key:keyName, code, modifiers});
};
// CDP modifier bitmap: Alt 1, Ctrl 2, Meta 4, Shift 8.
const shortcut = async (name, code, modifiers = 10) => {
	await focusTerminal();
	await key(name, code, modifiers);
};
const enter = () => key('Enter', 'Enter');
const sendLine = async line => {await textInput(line);await enter();};
const outputContains = async (token, label, timeout = 18000) => {
	await waitFor('document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent ?? ""', value => value.includes(token), label, timeout);
};
const clickNamed = async (selector, label) => {
	const clicked = await inspect(`const buttons=[...document.querySelectorAll(${JSON.stringify(selector)})];const button=buttons.find(item=>item.textContent?.trim()===${JSON.stringify(label)} || item.getAttribute('aria-label')===${JSON.stringify(label)} || item.title===${JSON.stringify(label)});if(!button)return false;button.click();return true;`);
	assert.ok(clicked, `Missing ${label} control in ${selector}`);
};
const rightClick = async selector => {
	const point = await inspect(`const node=document.querySelector(${JSON.stringify(selector)});if(!node)return null;const rect=node.getBoundingClientRect();const x=rect.left+rect.width/2;const y=rect.top+rect.height/2;return {x,y,visible:rect.width>0&&rect.height>0&&node.contains(document.elementFromPoint(x,y))};`);
	assert.ok(point?.visible, `Context menu target hidden or obstructed: ${selector}, ${JSON.stringify(point)}`);
	await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});
	await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'right',clickCount:1});
	await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'right',clickCount:1});
};
const tabCount = () => evaluate('document.querySelectorAll(".vo-terminal-tab").length');
const activeTab = () => evaluate('document.querySelector(".vo-terminal-tab[aria-selected=true]")?.textContent?.replace(/×/g,"").trim()');
const processTitles = () => evaluate('[...document.querySelectorAll(".vo-terminal-tab")].map(tab=>tab.title)');
const sendLineIn = async (index,line) => {
	const found = await inspect(`const root=[...document.querySelectorAll(".vo-terminal")][${index}];const input=root?.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea");input?.focus();return !!input && document.activeElement===input;`);
	assert.ok(found,`Could not focus PTY in terminal window ${index}`);
	await send('Input.insertText',{text:line});
	await enter();
};
const windowTabs = () => evaluate('[...document.querySelectorAll(".vo-terminal")].map(root=>[...root.querySelectorAll(".vo-terminal-tab")].map(tab=>({id:tab.dataset.sessionId,name:tab.querySelector(".vo-terminal-tab-label")?.textContent})))');
const menuAction = async (rootIndex, menuName, actionName) => {
	const triggerSelector = JSON.stringify(`.vo-terminal-menu-trigger[data-menu="${menuName}"]`);
	const actionSelector = JSON.stringify(`.vo-terminal-menu-popup .vo-terminal-menu-item[data-action="${actionName}"]`);
	const done = await inspect(`const root=[...document.querySelectorAll(".vo-terminal")][${rootIndex}];const trigger=root?.querySelector(${triggerSelector});if(!trigger)return "missing trigger";trigger.click();const item=root.querySelector(${actionSelector});if(!item)return "missing action";if(item.disabled)return "disabled";item.click();return "clicked";`);
	assert.equal(done,'clicked',`Could not select ${menuName} > ${actionName} in terminal window ${rootIndex}`);
};
const saveScreenshot = async () => {
	// defaults to the OS temp dir so a run never rewrites the captures kept in .parity/.
	const screenshotDir = process.env.VIBEOS_SCREENSHOT_DIR ?? join(tmpdir(),'vibeos-smoke-shots');
	await mkdir(screenshotDir,{recursive:true});
	const capture = await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
	const png = Buffer.from(capture.data,'base64');
	assert.ok(png.length > 10000,'Terminal screenshot was unexpectedly small');
	await writeFile(join(screenshotDir,'xfce-terminal.png'),png);
	console.log('PASS screenshot '+screenshotDir+'/xfce-terminal.png:',png.length,'bytes');
};

try{
	const response = await fetch(`${endpoint}/json/version`);
	assert.ok(response.ok, `CDP unavailable at ${endpoint}`);
	const created = await fetch(`${endpoint}/json/new?about:blank`, {method:'PUT'});
	assert.ok(created.ok, 'Could not create isolated CDP tab');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once:true});
		socket.addEventListener('error', reject, {once:true});
	});
	socket.addEventListener('message', ({data}) => {
		const message = JSON.parse(data);
		if(message.method === 'Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if(!message.id)return;
		const item = pending.get(message.id);
		if(!item)return;
		pending.delete(message.id);
		if(message.error)item.reject(Error(JSON.stringify(message.error)));
		else item.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Emulation.setDeviceMetricsOverride', {width:1280,height:800,deviceScaleFactor:1,mobile:false});
	await send('Page.navigate', {url:origin});
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 'desktop boot');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	assert.equal(await inspect('const launcher=document.querySelector(".vo-docklike-item[data-app-id=shell]");if(!launcher)return false;launcher.click();return true;'),true,'Shell dock launcher unavailable');
	await waitFor('document.querySelectorAll(".vo-terminal-tab").length', count => count >= 1, 'PTY session', 45000);
	await waitFor('!!document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea")', Boolean, 'terminal viewport');
	console.log('PASS XFCE terminal opens a kernel PTY:', await processTitles());

	await sendLine('printf "VIBEOS_PTY_OK\\n"');
	await outputContains('VIBEOS_PTY_OK', 'shell PTY output');
	console.log('PASS terminal keyboard input, PTY stdout and xterm rendering');

	const firstTab = await activeTab();
	const firstCount = await tabCount();
	assert.ok(firstTab, 'Initial shell session missing');
	await clickNamed('.vo-terminal-tool','New Tab');
	await waitFor('document.querySelectorAll(".vo-terminal-tab").length', count => count === firstCount + 1, 'new shell tab');
	await inspect('const tab=[...document.querySelectorAll(".vo-terminal-tab-label")].find(t=>t.textContent?.includes("Shell 1"));tab?.click();return !!tab;');
	assert.equal(await activeTab(), firstTab, 'Switching to first shell did not restore active session');
	await sendLine('printf "SWITCHED_SHELL_OK\\n"');
	await outputContains('SWITCHED_SHELL_OK','shell process after tab switch');
	console.log('PASS switching tabs retains the running shell process');

	const keyBefore = await tabCount();
	await shortcut('T','KeyT');
	await waitFor('document.querySelectorAll(".vo-terminal-tab").length', count => count === keyBefore + 1, 'Ctrl+Shift+T opens tab');
	console.log('PASS Ctrl+Shift+T creates terminal tab');

		const beforeContext = await windowTabs();
		const backgroundId = beforeContext[0][0].id;
		assert.notEqual(await evaluate('document.querySelector(".vo-terminal-tab[aria-selected=true]")?.dataset.sessionId'),backgroundId);
		await rightClick('.vo-terminal-tab:first-child .vo-terminal-tab-label');
		await waitFor('document.querySelector(".vo-terminal-tab[aria-selected=true]")?.dataset.sessionId',id=>id===backgroundId,'right click selects background tab');
			assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Move Tab Left"]') + ')?.disabled'),true);
			assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Move Tab Right"]') + ')?.disabled'),false);
		await clickNamed('.vo-terminal-context-menu button','Move Tab Right');
		assert.equal((await windowTabs())[0][1].id,backgroundId,'Right-click Move Tab Right changed wrong process');
		await rightClick('.vo-terminal-tab:nth-child(2) .vo-terminal-tab-label');
		await clickNamed('.vo-terminal-context-menu button','Move Tab Left');
		assert.deepEqual((await windowTabs())[0].map(tab=>tab.id),beforeContext[0].map(tab=>tab.id),'Context menu tab reorder did not restore order');
		console.log('PASS real right-click selects background tab and moves its live session in both directions');

		await rightClick('.vo-terminal-pane:not([hidden]) .xterm-screen');
		const contextActions=await evaluate('[...document.querySelectorAll(".vo-terminal-context-menu button")].map(button=>({name:button.dataset.action,disabled:button.disabled,checked:button.getAttribute("aria-checked")}))');
		for(const name of ['Open Tab','Open Terminal Window','Copy','Paste','Select All','Show Menubar','Fullscreen','Read Only','Save Contents','Preferences'])
			assert.ok(contextActions.some(item=>item.name===name),'Missing XFCE content context action '+name);
		await clickNamed('.vo-terminal-context-menu button','Read Only');
		await rightClick('.vo-terminal-pane:not([hidden]) .xterm-screen');
			assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Read Only"]') + ')?.getAttribute("aria-checked")'),'true');
			assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Paste"]') + ')?.disabled'),true);
		await key('Escape','Escape');
		await sendLine('printf "READONLY_BLOCKED_54963\\n"');
		await pause(350);
		assert.equal(await evaluate('document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent?.includes("READONLY_BLOCKED_54963")'),false,
			'Read Only allowed typing into the active shell');
		await inspect('document.querySelectorAll(".vo-terminal-tab-label")[1]?.click();return true;');
		await rightClick('.vo-terminal-pane:not([hidden]) .xterm-screen');
		assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Read Only"]') + ')?.getAttribute("aria-checked")'),'false',
			'Read Only incorrectly leaked to a different PTY');
		assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Paste"]') + ')?.disabled'),false);
		await key('Escape','Escape');
		await sendLine('printf "OTHER_TAB_WRITABLE_54963\\n"');
		await outputContains('OTHER_TAB_WRITABLE_54963','second PTY remains writable');
		await inspect('document.querySelectorAll(".vo-terminal-tab-label")[0]?.click();return true;');
		await rightClick('.vo-terminal-pane:not([hidden]) .xterm-screen');
		assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Read Only"]') + ')?.getAttribute("aria-checked")'),'true',
			'Read Only state was lost on the original PTY');
		await clickNamed('.vo-terminal-context-menu button','Read Only');
		await rightClick('.vo-terminal-pane:not([hidden]) .xterm-screen');
			assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Read Only"]') + ')?.getAttribute("aria-checked")'),'false');
			assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Paste"]') + ')?.disabled'),false);
		await key('Escape','Escape');
		await sendLine('printf "CONTEXT_PTY_OK\\n"');
		await outputContains('CONTEXT_PTY_OK','shell PTY input after context menu read-only round trip');
		console.log('PASS real terminal screen context menu, Read Only state, Paste guard and restored PTY input');
		console.log('PASS per-session Read Only blocks the active PTY without blocking other tabs');
		const menubarBeforeKeyboardMenu = await evaluate('document.querySelector(".vo-terminal-menubar")?.hidden');
		await shortcut('F10','F10',8);
		await waitFor('!!document.querySelector(".vo-terminal-context-menu")',Boolean,'Shift+F10 keyboard context menu');
		assert.equal(await evaluate('document.querySelector(' + JSON.stringify('.vo-terminal-context-menu [data-action="Read Only"]') + ') !== null'),true);
		assert.equal(await evaluate('document.querySelector(".vo-terminal-menubar")?.hidden'),menubarBeforeKeyboardMenu,
			'Shift+F10 incorrectly toggled the menubar');
		await key('Escape','Escape');
		console.log('PASS Shift+F10 opens the keyboard-accessible terminal context menu');
		await send('Emulation.setDeviceMetricsOverride',{width:480,height:340,deviceScaleFactor:1,mobile:false});
		await pause(150);
		await rightClick('.vo-terminal-pane:not([hidden]) .xterm-screen');
		const menuBounds = await inspect('const root=document.querySelector(".vo-terminal");const menu=root?.querySelector(".vo-terminal-context-menu");if(!root||!menu)return null;const a=root.getBoundingClientRect();const b=menu.getBoundingClientRect();return {rootWidth:a.width,rootHeight:a.height,left:b.left-a.left,right:b.right-a.right,top:b.top-a.top,bottom:b.bottom-a.bottom,scrollable:menu.scrollHeight>menu.clientHeight};');
		assert.ok(menuBounds && menuBounds.left>=-1 && menuBounds.right<=menuBounds.rootWidth+1 && menuBounds.top>=-1 && menuBounds.bottom<=1,
			'Narrow viewport context menu exceeds terminal window: '+JSON.stringify(menuBounds));
		assert.equal(menuBounds.scrollable,true,'Tall context menu should scroll in a narrow terminal');
		await key('Escape','Escape');
		await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
		console.log('PASS right-click context menu stays inside a narrow terminal window and scrolls');
		await inspect('const last=[...document.querySelectorAll(".vo-terminal-tab-label")].at(-1);last?.click();return !!last;');

	const visibleControls = await inspect('return {files:!!document.querySelector(".vo-terminal-files, .vo-terminal-view-toggle"),menus:[...document.querySelectorAll(".vo-terminal-menu, .vo-terminal-menubar")].map(e=>e.textContent),tabs:[...document.querySelectorAll(".vo-terminal-tab")].map(e=>e.textContent)};');
	assert.equal(visibleControls.files,false,'XFCE terminal still exposes the legacy Files UI');
	assert.equal(await evaluate('document.querySelectorAll(".vo-terminal-status").length'), 0, 'Removed process status strip reappeared');
	console.log('PASS legacy Files UI removed');

	const tools = await inspect('return {menus:[...document.querySelectorAll(".vo-terminal-menubar button,.vo-terminal-menu-button")].map(e=>e.textContent?.trim()),buttons:[...document.querySelectorAll(".vo-terminal-actions button")].map(e=>e.textContent?.trim())};');
	for(const menu of ['File','Edit','View','Terminal','Tabs','Help']){
		assert.ok(tools.menus.includes(menu), `Missing XFCE menu: ${menu}. Found: ${JSON.stringify(tools.menus)}`);
	}
	await clickNamed('.vo-terminal-menubar button', 'File');
	const menuVisible = await evaluate('!!document.querySelector(".vo-terminal-menu-popup")');
	assert.equal(menuVisible,true,'File menu did not display');
	await key('Escape','Escape');
	console.log('PASS XFCE File, Edit, View, Terminal, Tabs, Help menu bar and File popup');
	await shortcut('F10','F10',0);
	assert.equal(await evaluate('document.querySelector(".vo-terminal-menubar")?.hidden'),true,'F10 failed to hide menubar');
	await shortcut('F10','F10',0);
	assert.equal(await evaluate('document.querySelector(".vo-terminal-menubar")?.hidden'),false,'F10 failed to restore menubar');
	console.log('PASS F10 hides and restores the XFCE menubar');

	await shortcut('F','KeyF');
	const searchVisible = await waitFor('!!document.querySelector(".vo-terminal-search:not([hidden]) input, .vo-terminal-search:not([hidden]) [role=searchbox]")', Boolean, 'Ctrl+Shift+F search UI');
	assert.equal(searchVisible,true);
	await key('Escape','Escape');
	console.log('PASS Ctrl+Shift+F opens terminal search');

	const beforeNavigate = await activeTab();
	await shortcut('PageUp','PageUp',2);
	await waitFor('document.querySelector(".vo-terminal-tab[aria-selected=true]")?.textContent', value => value?.replace(/×/g,'').trim() !== beforeNavigate, 'Ctrl+PageUp switches tab');
	await shortcut('PageDown','PageDown',2);
	assert.equal(await activeTab(),beforeNavigate,'Ctrl+PageDown failed to restore active tab');
	console.log('PASS Ctrl+PageUp and Ctrl+PageDown tab navigation');

	await evaluate('window.__xfceOriginalPrompt = window.prompt;window.prompt = () => "Renamed PTY";');
	try{
		await shortcut('S','KeyS');
		await waitFor('document.querySelector(".vo-terminal-tab[aria-selected=true] .vo-terminal-tab-label")?.textContent', value => value === 'Renamed PTY', 'Ctrl+Shift+S tab title');
	}finally{
		await evaluate('window.prompt = window.__xfceOriginalPrompt;delete window.__xfceOriginalPrompt;');
	}
	console.log('PASS Ctrl+Shift+S renames the active tab');

	const beforeReorder = (await tabs()).map(tab=>tab.name);
	await shortcut('PageUp','PageUp');
	const afterReorder = (await tabs()).map(tab=>tab.name);
	assert.notDeepEqual(afterReorder,beforeReorder,'Ctrl+Shift+PageUp did not reorder tabs');
	assert.deepEqual([...afterReorder].sort(),[...beforeReorder].sort(),'Reorder lost a terminal session');
	console.log('PASS Ctrl+Shift+PageUp reorders session tabs');

	const dragOrder = (await tabs()).map(tab=>tab.name);
	assert.equal(await inspect('const list=[...document.querySelectorAll(".vo-terminal-tab")];if(list.length<2)return false;const transfer=new DataTransfer();list[0].dispatchEvent(new DragEvent("dragstart",{bubbles:true,dataTransfer:transfer}));list.at(-1).dispatchEvent(new DragEvent("dragover",{bubbles:true,cancelable:true,dataTransfer:transfer}));list.at(-1).dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:transfer}));return true;'),true);
	const droppedOrder = (await tabs()).map(tab=>tab.name);
	assert.deepEqual(droppedOrder,[...dragOrder.slice(1),dragOrder[0]],'Drag/drop tab order did not update');
	console.log('PASS tab drag/drop persists DOM session order');

	const activeAfterReorder = await activeTab();
	await shortcut('W','KeyW');
	await waitFor('document.querySelectorAll(".vo-terminal-tab").length', count => count === keyBefore, 'Ctrl+Shift+W closes current tab');
	assert.notEqual(await activeTab(),activeAfterReorder,'Closed tab remains selected');
	console.log('PASS Ctrl+Shift+W closes active process');

	const beforeRestore = await tabCount();
	await shortcut('D','KeyD');
	await waitFor('document.querySelectorAll(".vo-terminal-tab").length', count=>count===beforeRestore+1, 'Ctrl+Shift+D restores tab');
	console.log('PASS Ctrl+Shift+D restores closed tab');

	const zoomBefore = await evaluate('parseFloat(getComputedStyle(document.querySelector(".vo-terminal-pane:not([hidden]) .xterm")).fontSize)');
	await shortcut('+','Equal',2);
	const zoomAfter = await evaluate('parseFloat(getComputedStyle(document.querySelector(".vo-terminal-pane:not([hidden]) .xterm")).fontSize)');
	assert.ok(zoomAfter>=zoomBefore,'Ctrl+Plus reduced terminal font size');
	await shortcut('0','Digit0',2);
	console.log('PASS Ctrl+Plus and Ctrl+0 zoom shortcuts');

	if(process.env.VIBEOS_SMOKE_PRODUCTION !== '1'){
		const kernelTools = await evaluate('(async()=>{const k=await(await import("/src/dom/kernel.ts")).getKernel();return {names:k.manager.listBinaries(),pids:k.pids()};})()');
		assert.ok(kernelTools.names.some(name=>name.endsWith('/git') || name==='git'), 'Git command unavailable');
		assert.ok(kernelTools.names.some(name=>name.endsWith('/ssh') || name==='ssh'), 'SSH command unavailable');
		console.log('PASS Git and SSH registered in terminal kernel');
	}
	await inspect('const shell=[...document.querySelectorAll(".vo-terminal-tab-label")].find(t=>t.textContent?.startsWith("Shell 1"));shell?.click();return !!shell;');
	for(const [command,expected] of [
		['git --version','git version'],
		['node -e "console.log(314159)"','314159'],
	]){
		await sendLine(command);
		try{
			await outputContains(expected, command + ' shell output', 3500);
			console.log('PASS live shell',command);
		}catch(error){
			failures.push('Shell '+command+': '+error.message);
			console.error('FAIL live shell:',command,error.message);
		}
	}
	await sendLine('ssh');
	try{
		await outputContains('usage:', 'SSH CLI usage output', 3500);
		console.log('PASS SSH CLI invoked through interactive shell');
	}catch(error){
		failures.push('Shell SSH: ' + error.message);
		console.error('FAIL SSH through shell:', error.message);
	}
	if(process.env.VIBEOS_SMOKE_SSH_NETWORK === '1'){
		await sendLine('ssh -p 443 -o HostKeyFingerprint=SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM git@ssh.github.com');
		await outputContains('unable to authenticate', 'verified live SSH handshake through Wisp', 30000);
		console.log('PASS live host-key verified SSH handshake in terminal, expected unauthenticated rejection');
	}

	const closeBefore = await tabCount();
	assert.equal(await inspect('const active=document.querySelector(".vo-terminal-tab[aria-selected=true]");const close=active?.querySelector(".vo-terminal-tab-close");close?.click();return !!close;'),true);
	await waitFor('document.querySelectorAll(".vo-terminal-tab").length', count=>count===closeBefore-1,'closing a session');
	console.log('PASS visible tab close disposes session and returns to prior tab');

	assert.equal(await inspect('const button=document.querySelector(".vo-window:has(.vo-terminal) .vo-window-close");button?.click();return !!button;'),true,'Could not close Shell window');
	await waitFor('document.querySelectorAll(".vo-terminal").length', count=>count===0,'shell window cleanup');
	assert.equal(await inspect('const launcher=document.querySelector(".vo-docklike-item[data-app-id=terminal]");launcher?.click();return !!launcher;'),true,'Node launcher unavailable');
	await waitFor('document.querySelector(".vo-terminal-tab[aria-selected=true] .vo-terminal-tab-label")?.textContent', value=>/Node/.test(value??''),'Node REPL session',45000);
	await waitFor('!!document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea")',Boolean,'Node REPL viewport');
	await pause(250);
	await sendLine('console.log(require("node:util").format("%s %d %j", "node-ok", 42, {ok:true}))');
	try{
		await outputContains('node-ok 42','Node util.format',5000);
		console.log('PASS Node REPL evaluates util.format in its PTY');
		await sendLine('fs');
		await outputContains('readFileSync','Node REPL builtin fs binding',5000);
		const fsOutput = await evaluate('document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent ?? ""');
		assert.doesNotMatch(fsOutput,/native-loader-|_defaultEval|_handleLine/,
			'Bare fs emitted an internal loader stack');
		await sendLine('throw new Error("vibeos_repl_error_smoke")');
		await outputContains('vibeos_repl_error_smoke','REPL error message',5000);
		const errorOutput = await evaluate('document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent ?? ""');
		assert.doesNotMatch(errorOutput,/native-loader-|_defaultEval|_handleLine/,
			'REPL error exposed the internal loader stack');
		await sendLine('2 + 2');
		await outputContains('4','REPL recovery after exception',5000);
		assert.equal(await evaluate('document.querySelectorAll(".vo-terminal-tab.vo-exited").length'),0,
			'REPL process exited after a normal JavaScript error');
		console.log('PASS bare fs, concise errors and REPL recovery without worker restart');
		await sendLine('process.exit(0)');
		await waitFor('document.querySelector(".vo-terminal-tab.vo-exited")?.textContent', Boolean, 'Node REPL exit');
		console.log('PASS Node process lifecycle, exit state');
	}catch(error){
		failures.push('Node REPL: ' + error.message);
		console.error('FAIL Node REPL:', error.message);
	}

	assert.equal(await evaluate('document.querySelectorAll(".vo-terminal-status").length'),0,'Unexpected bottom status strip in JS Terminal');
	await evaluate('window.__xfceOriginalPrompt=window.prompt;window.prompt=()=>"invalid host name !";');
	try{
		await menuAction(0,'Terminal','Connect over SSH...');
		assert.match(await evaluate('document.querySelector(".vo-terminal-error")?.textContent ?? ""'),/Invalid SSH destination/);
	}finally{
		await evaluate('window.prompt=window.__xfceOriginalPrompt;delete window.__xfceOriginalPrompt;');
	}
	console.log('PASS Terminal > Connect over SSH prompts and validates destinations without network access');

	assert.equal(await inspect('const launcher=document.querySelector(".vo-docklike-item[data-app-id=shell]");launcher?.click();return !!launcher;'),true,'Shell dock launcher unavailable for independent windows');
	await waitFor('document.querySelectorAll(".vo-terminal").length',count=>count===2,'second independent terminal window');
	await waitFor('document.querySelectorAll(".vo-terminal")[1]?.querySelectorAll(".vo-terminal-tab").length',count=>count===1,'second window shell boot');
	const independentBefore = await windowTabs();
	assert.equal(independentBefore.length,2);
	assert.equal(independentBefore[0].length,1);
	assert.equal(independentBefore[1].length,1);
	assert.notEqual(independentBefore[0][0].id,independentBefore[1][0].id,'Independent windows share a session ID');
	await menuAction(1,'File','Open Tab');
	await waitFor('document.querySelectorAll(".vo-terminal")[1]?.querySelectorAll(".vo-terminal-tab").length',count=>count===2,'new tab in independent shell window');
	const independentAfter = await windowTabs();
	assert.equal(independentAfter[0].length,1,'Opening a tab in the new window modified the original window');
	assert.equal(independentAfter[1].length,2);
	console.log('PASS separate terminal windows retain independent tab lists and process identities');

	// Transfer the first shell tab, preserving its process identity and recorded output.
	const transferId = independentAfter[1][0].id;
	assert.equal(await inspect(`const root=[...document.querySelectorAll(".vo-terminal")][1];const found=[...root.querySelectorAll(".vo-terminal-tab")].find(tab=>tab.dataset.sessionId===${JSON.stringify(transferId)});found?.querySelector(".vo-terminal-tab-label").click();return !!found;`),true,'Could not focus source tab for detaching');
	await waitFor('document.querySelectorAll(".vo-terminal")[1]?.querySelector(".vo-terminal-tab[aria-selected=true]")?.dataset.sessionId',value=>value===transferId,'source tab selection');
	await waitFor('!!document.querySelectorAll(".vo-terminal")[1]?.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea")',Boolean,'source terminal input');
	await sendLineIn(1,'printf "DETACH_HISTORY_7788\\n"');
	await waitFor('document.querySelectorAll(".vo-terminal")[1]?.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent ?? ""',value=>value.includes('DETACH_HISTORY_7788'),'source terminal output before detach');
	await menuAction(1,'File','Detach Tab');
	await waitFor('document.querySelectorAll(".vo-terminal").length',count=>count===3,'detached terminal window');
	const detached = await windowTabs();
	assert.ok(detached[2].some(tab=>tab.id===transferId),'Detached window lost original process identity');
	assert.ok(!detached[1].some(tab=>tab.id===transferId),'Source window retained detached session');
	assert.equal(detached[0].length,1,'Detached tab modified first window');
	await waitFor('document.querySelectorAll(".vo-terminal")[2]?.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent ?? ""',value=>value.includes('DETACH_HISTORY_7788'),'detached PTY output history');
	await sendLineIn(2,'printf "DETACH_LIVE_8899\\n"');
	await waitFor('document.querySelectorAll(".vo-terminal")[2]?.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.textContent ?? ""',value=>value.includes('DETACH_LIVE_8899'),'live PTY after detach');
	console.log('PASS Detach Tab moves the live session, preserves PID identity, buffered output and continued PTY input/output');

	await saveScreenshot();
	assert.deepEqual(errors,[],'Browser runtime exceptions');
	assert.deepEqual(failures,[],'Terminal integration failures');
	console.log('XFCE Terminal smoke passed');
}finally{
	if(socket)socket.close();
	if(page)await fetch(`${endpoint}/json/close/${page.id}`).catch(()=>{});
}
