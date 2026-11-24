// Chromium smoke for the xfce4-keyboard-shortcuts bindings with trusted CDP key events:
// the default Ctrl+Alt+B and Ctrl+Alt+T commands, global grabs that win over a focused
// terminal or editor (xfsettingsd/keyboard-shortcuts.c), the /general/enabled switch,
// rebinding a default command, every custom command and the lock screen blocking all
// bindings. The keyboard shortcut channel is saved and restored, including the stored
// vibeos.xfconf.v1 document.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const storageKey = 'vibeos.xfconf.v1';
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const modifierBits = {Alt: 1, Ctrl: 2, Meta: 4, Shift: 8};
const custom = {
	'/commands/custom/open-terminal': 'Ctrl+Alt+G',
	'/commands/custom/open-browser': 'Ctrl+Alt+J',
	'/commands/custom/open-settings': 'Ctrl+Alt+U',
	'/commands/custom/show-applications': 'Ctrl+Alt+M',
	'/commands/custom/window-maximize': 'Ctrl+Alt+X',
	'/commands/custom/window-minimize': 'Ctrl+Alt+N',
	'/commands/custom/window-cycle': 'Ctrl+Alt+Y',
	'/commands/custom/window-close': 'Ctrl+Alt+Q',
};
let tab;
let socket;
let serial = 0;
let saved = null;
const tasks = new Map();
const runtimeErrors = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++serial;
	const timeout = setTimeout(() => {
		tasks.delete(id);
		reject(Error('CDP timeout ' + method));
	}, 30000);
	tasks.set(id, {
		resolve(value) {clearTimeout(timeout);resolve(value);},
		reject(error) {clearTimeout(timeout);reject(error);},
	});
	socket.send(JSON.stringify({id, method, params}));
});
const evaluate = async expression => {
	const response = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
	if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const eventually = async (expression, test, label) => {
	let current;
	for(let i = 0; i < 100; i++){
		current = await evaluate(expression);
		if(test(current))return current;
		await pause(50);
	}
	throw Error(label + ' timed out: ' + JSON.stringify(current));
};
// a chord such as 'Ctrl+Alt+B' as trusted rawKeyDown and keyUp events.
const press = async binding => {
	const parts = binding.split('+');
	const name = parts.pop();
	const modifiers = parts.reduce((bits, item) => bits | modifierBits[item], 0);
	const letter = name.length === 1;
	const key = letter ? name.toLowerCase() : name;
	const code = letter ? (/\d/.test(name) ? 'Digit' + name : 'Key' + name) : name;
	const keyCode = letter ? name.charCodeAt(0) : {Tab: 9}[name];
	await send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers});
	await send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers});
	await pause(150);
};
const windows = () => evaluate('[...document.querySelectorAll(".vo-window")].map(e=>e.dataset.appId)');
const count = app => evaluate(`document.querySelectorAll('.vo-window[data-app-id="${app}"]').length`);
const active = () => evaluate('document.querySelector(".vo-window.vo-active:not([hidden])")?.dataset.appId ?? null');
const closeAll = async () => {
	await evaluate('for(const b of [...document.querySelectorAll(".vo-window .vo-window-close")])b.click()');
	await eventually('document.querySelectorAll(".vo-window").length', value => value === 0, 'windows closed');
};
const conf = (path, value) => evaluate(`window.__keysSmoke.setProperty('xfce4-keyboard-shortcuts',${JSON.stringify(path)},${JSON.stringify(value)})`);
try{
	const response = await fetch(endpoint + '/json/new?about:blank', {method: 'PUT'});
	assert.equal(response.ok, true, 'Chromium unavailable');
	tab = await response.json();
	socket = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, {once: true});
		socket.addEventListener('error', reject, {once: true});
	});
	socket.addEventListener('message', ({data}) => {
		const message = JSON.parse(data);
		if(message.method === 'Runtime.exceptionThrown')
			runtimeErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if(!message.id)return;
		const request = tasks.get(message.id);
		if(!request)return;
		tasks.delete(message.id);
		if(message.error)request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate', {url: origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 'boot');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await evaluate('(async()=>{window.__keysSmoke=(await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/xfconf.ts"))??"/src/dom/xfconf.ts")).xfconf;})()');
	saved = await evaluate(`({raw:localStorage.getItem(${JSON.stringify(storageKey)}),channel:window.__keysSmoke.getChannel('xfce4-keyboard-shortcuts')})`);
	await evaluate('window.__keysSmoke.resetChannel("xfce4-keyboard-shortcuts")');
	await closeAll();

	await evaluate('document.querySelector("#vibeos-root").focus()');
	await press('Ctrl+Alt+B');
	await eventually(`document.querySelectorAll('.vo-window[data-app-id="browser"]').length`, value => value === 1, 'Ctrl+Alt+B opens vibeBrowser');
	assert.equal(await active(), 'browser', 'the launched browser has focus');
	console.log('PASS default Ctrl+Alt+B launches the web browser');

	// the JS Terminal (window group "terminal") and the Text Editor, by their app ids
	await evaluate(`window.vibeosApps.open('js-terminal')`);
	await eventually('document.activeElement?.classList.contains("xterm-helper-textarea")', Boolean, 'terminal keyboard focus');
	await press('Ctrl+Alt+T');
	await eventually(`document.querySelectorAll('.vo-window[data-app-id="shell"]').length`, value => value === 1, 'Ctrl+Alt+T inside the terminal');
	await evaluate(`window.vibeosApps.open('text-editor')`);
	await eventually('!!document.querySelector(".vo-window[data-app-id=\\"editor\\"] textarea")', Boolean, 'editor');
	await evaluate('document.querySelector(".vo-window[data-app-id=\\"editor\\"] textarea").focus()');
	await press('Ctrl+Alt+T');
	assert.equal(await count('shell'), 2, 'Ctrl+Alt+T works while the editor has focus');
	assert.equal(await evaluate('document.querySelector(".vo-window[data-app-id=\\"editor\\"] textarea").value'), '', 'the chord is not typed into the editor');
	console.log('PASS bindings are global: they win over a focused terminal and editor');

	await closeAll();
	await conf('/general/enabled', false);
	await press('Ctrl+Alt+T');
	await press('Ctrl+Alt+B');
	assert.deepEqual(await windows(), [], 'disabled shortcuts launch nothing');
	await conf('/general/enabled', true);
	await evaluate('window.__keysSmoke.setShortcut("/commands/launch-terminal","Ctrl+Alt+K")');
	await press('Ctrl+Alt+T');
	assert.equal(await count('shell'), 0, 'the old chord is released after rebinding');
	await press('Ctrl+Alt+K');
	assert.equal(await count('shell'), 1, 'the new chord launches the terminal');
	await evaluate('window.__keysSmoke.resetProperty("xfce4-keyboard-shortcuts","/commands/launch-terminal")');
	await press('Ctrl+Alt+T');
	assert.equal(await count('shell'), 2, 'reset restores Ctrl+Alt+T');
	await closeAll();
	console.log('PASS /general/enabled switch, rebinding and reset of a default command');

	for(const [path, binding] of Object.entries(custom))
		await evaluate(`window.__keysSmoke.setShortcut(${JSON.stringify(path)},${JSON.stringify(binding)})`);
	await press(custom['/commands/custom/open-terminal']);
	assert.equal(await count('shell'), 1, 'custom open-terminal');
	await press(custom['/commands/custom/open-browser']);
	assert.equal(await count('browser'), 1, 'custom open-browser');
	await press(custom['/commands/custom/open-settings']);
	await eventually(`document.querySelectorAll('.vo-window[data-app-id="xfce-settings"]').length`, value => value === 1, 'custom open-settings');
	assert.equal(await active(), 'xfce-settings', 'the settings window has focus');
	await press(custom['/commands/custom/window-maximize']);
	assert.equal(await evaluate('document.querySelector(".vo-window[data-app-id=\\"xfce-settings\\"]").classList.contains("vo-maximized")'), true, 'custom window-maximize');
	await press(custom['/commands/custom/window-maximize']);
	assert.equal(await evaluate('document.querySelector(".vo-window[data-app-id=\\"xfce-settings\\"]").classList.contains("vo-maximized")'), false, 'custom window-maximize restores');
	await press(custom['/commands/custom/window-cycle']);
	assert.notEqual(await active(), 'xfce-settings', 'custom window-cycle moves focus to another window');
	const cycled = await active();
	await press(custom['/commands/custom/window-minimize']);
	assert.equal(await evaluate(`document.querySelector('.vo-window[data-app-id="${cycled}"]').hidden`), true, 'custom window-minimize');
	const remaining = await active();
	await press(custom['/commands/custom/window-close']);
	assert.equal(await count(remaining), 0, 'custom window-close closes the active window');
	await press(custom['/commands/custom/show-applications']);
	assert.equal(await evaluate('document.querySelector(".vo-application-menu").hidden'), false, 'custom show-applications opens the menu');
	await press(custom['/commands/custom/show-applications']);
	assert.equal(await evaluate('document.querySelector(".vo-application-menu").hidden'), true, 'show-applications toggles the menu closed');
	await closeAll();
	console.log('PASS every custom command: terminal, browser, settings, applications, maximize, cycle, minimize, close');

	await evaluate('(()=>{const panel=document.querySelector(".vo-panel");const r=panel.getBoundingClientRect();' +
		'panel.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2}));})()');
	await evaluate('[...document.querySelectorAll(".vo-panel-popup-item")].find(e=>e.querySelector(".vo-panel-popup-label")?.textContent.trim()==="Log Out").click()');
	await eventually('!!document.querySelector(".vo-session-overlay [data-action=\\"lock-screen\\"]")', Boolean, 'logout dialog');
	await evaluate('document.querySelector(".vo-session-overlay [data-action=\\"lock-screen\\"]").click()');
	assert.equal(await evaluate('document.querySelector(".vo-session-overlay")?.getAttribute("aria-label")'), 'Screen locked');
	assert.equal(await evaluate('document.querySelector(".vo-panel").inert'), true, 'the panel is inert behind the lock screen');
	for(const binding of ['Ctrl+Alt+T', 'Ctrl+Alt+B', custom['/commands/custom/open-settings'], 'Meta+1'])await press(binding);
	assert.deepEqual(await windows(), [], 'no binding runs while the screen is locked');
	await press('Tab');
	assert.equal(await evaluate('!!document.activeElement?.closest(".vo-session-overlay") || document.activeElement===document.body'), true, 'Tab stays out of the locked desktop');
	await evaluate('[...document.querySelectorAll(".vo-session-overlay button")].find(e=>e.textContent.trim()==="Unlock").click()');
	assert.equal(await evaluate('document.querySelector(".vo-panel").inert'), false, 'Unlock makes the desktop interactive again');
	await press('Ctrl+Alt+T');
	assert.equal(await count('shell'), 1, 'bindings work again after unlocking');
	await closeAll();
	console.log('PASS the lock screen blocks every binding and keyboard focus, Unlock restores them');

	assert.deepEqual(runtimeErrors, [], 'Unhandled browser runtime errors');
	console.log('Keyboard shortcuts smoke passed');
}finally{
	if(socket && saved){
		await evaluate(`(()=>{const s=window.__keysSmoke;const c=${JSON.stringify(saved.channel)};` +
			'for(const path of Object.keys(c))if(path.startsWith("/commands/custom/"))s.setProperty("xfce4-keyboard-shortcuts",path,"");' +
			'for(const [path,value] of Object.entries(c))s.setProperty("xfce4-keyboard-shortcuts",path,value);' +
			`const raw=${JSON.stringify(saved.raw)};if(raw===null)localStorage.removeItem(${JSON.stringify(storageKey)});else localStorage.setItem(${JSON.stringify(storageKey)},raw);})()`).catch(error => console.error('RESTORE failed', error.message));
		console.log('RESTORED xfce4-keyboard-shortcuts and ' + storageKey);
	}
	if(socket)socket.close();
	if(tab)await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}
