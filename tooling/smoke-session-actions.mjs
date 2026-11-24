// Chromium smoke for the browser session actions in src/dom/sessionActions.ts: the
// xfce4-session logout dialog opened from the panel menu, Lock Screen, and Log Out
// that asks every window to close and is cancelled by an editor with unsaved changes,
// as xfce4-session cancels a logout when a client refuses (xfsm-manager.c).
// The second half adds the Action Buttons plugin (plugins/actions/actions.c) and checks
// its session menu, the confirmation dialog with its 30 second countdown, Cancel,
// Escape, the action running when the countdown expires, and ask-confirmation off.
// Uses one disposable CDP tab; the stored vibeos.xfconf.v1 document is restored.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
let tab;
let socket;
let serial = 0;
let acceptDialogs = false;
let savedXfconf;
const storageKey = 'vibeos.xfconf.v1';
const dialogs = [];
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
const eventually = async (expression, test, label, timeout = 5000) => {
	let current;
	for(const deadline = Date.now() + timeout; Date.now() < deadline;){
		current = await evaluate(expression);
		if(test(current))return current;
		await pause(50);
	}
	throw Error(label + ' timed out: ' + JSON.stringify(current));
};
const windows = () => evaluate('[...document.querySelectorAll(".vo-window")].map(e=>e.dataset.appId)');
const overlay = () => evaluate('document.querySelector(".vo-session-overlay")?.getAttribute("aria-label") ?? null');
const openLogoutDialog = async () => {
	await evaluate('(()=>{const panel=document.querySelector(".vo-panel");const r=panel.getBoundingClientRect();' +
		'panel.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2}));})()');
	await eventually('!!document.querySelector(".vo-panel-popup")', Boolean, 'panel window menu');
	const labels = await evaluate('[...document.querySelectorAll(".vo-panel-popup-item .vo-panel-popup-label")].map(e=>e.textContent.trim())');
	assert.ok(labels.includes('Log Out'), 'panel window menu offers Log Out: ' + JSON.stringify(labels));
	await evaluate('[...document.querySelectorAll(".vo-panel-popup-item")].find(e=>e.querySelector(".vo-panel-popup-label")?.textContent.trim()==="Log Out").click()');
	await eventually('document.querySelector(".vo-session-overlay")?.getAttribute("aria-label")', value => value === 'Log out user', 'logout dialog');
};
const popupLabels = () => evaluate('[...document.querySelectorAll(".vo-panel-popup-item .vo-panel-popup-label")].map(e=>e.textContent.trim())');
const status = () => evaluate('document.querySelector(".vo-session-status")?.textContent ?? null');
const seconds = async () => Number((await status())?.match(/(\d+) seconds/)?.[1]);
const pluginProperty = (name, value) => evaluate(`window.__sessionSmoke.setProperty('xfce4-panel',` +
	`'/plugins/'+document.querySelector('.vo-panel [data-plugin-type="actions"]').dataset.pluginId+'/${name}',${JSON.stringify(value)})`);
const launch = async app => {
	// by the app id of its applications folder entry; the window keeps its group id
	await evaluate(`window.vibeosApps.open(${JSON.stringify({ editor: 'text-editor', settings: 'settings' }[app])})`);
	await eventually(`!!document.querySelector('.vo-window[data-app-id="${app}"]')`, Boolean, app + ' window');
};
const choose = action => evaluate(`document.querySelector('.vo-session-overlay [data-action="${action}"]').click()`);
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
		if(message.method === 'Page.javascriptDialogOpening'){
			dialogs.push(message.params.message);
			send('Page.handleJavaScriptDialog', {accept: acceptDialogs}).catch(() => {});
		}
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
	savedXfconf = {raw: await evaluate(`localStorage.getItem(${JSON.stringify(storageKey)})`)};
	await evaluate('(async()=>{window.__sessionSmoke=(await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/xfconf.ts"))??"/src/dom/xfconf.ts")).xfconf;})()');
	for(const app of ['editor', 'settings'])await launch(app);
	await evaluate('document.querySelector(".vo-window[data-app-id=\\"editor\\"] textarea").focus()');
	await send('Input.insertText', {text: 'unsaved session text'});
	await pause(100);

	await openLogoutDialog();
	assert.deepEqual(await evaluate('[...document.querySelectorAll(".vo-session-overlay [data-action]")].map(e=>e.textContent.trim())'),
		['Log Out', 'Restart', 'Shut Down', 'Lock Screen'], 'logout dialog choices');
	assert.equal(await evaluate('document.activeElement?.textContent.trim()'), 'Cancel', 'Cancel has the initial focus');
	await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
	assert.equal(await overlay(), null, 'Escape dismisses the logout dialog');
	console.log('PASS panel Log Out opens the xfce4-session logout dialog; Escape cancels');

	await openLogoutDialog();
	await choose('lock-screen');
	assert.equal(await overlay(), 'Screen locked', 'Lock Screen shows the lock overlay');
	assert.deepEqual(await windows(), ['editor', 'settings'], 'locking keeps the session windows');
	await evaluate('[...document.querySelectorAll(".vo-session-overlay button")].find(e=>e.textContent.trim()==="Unlock").click()');
	assert.equal(await overlay(), null, 'Unlock dismisses the lock overlay');
	console.log('PASS Lock Screen and Unlock keep the session');

	await openLogoutDialog();
	acceptDialogs = false;
	await choose('logout-dialog');
	await pause(150);
	assert.equal(dialogs.length, 1, 'the unsaved editor asks before closing');
	assert.deepEqual(await windows(), ['editor', 'settings'], 'a refusing window cancels the whole logout');
	assert.equal(await overlay(), null, 'no greeter after a cancelled logout');
	assert.equal(await evaluate('document.querySelector(".vo-window.vo-active")?.dataset.appId'), 'editor', 'the refusing window is focused');
	console.log('PASS Log Out is cancelled by an editor with unsaved changes');

	await openLogoutDialog();
	acceptDialogs = true;
	await choose('logout-dialog');
	await eventually('document.querySelector(".vo-session-overlay")?.getAttribute("aria-label")', value => value === 'Log in', 'greeter');
	assert.deepEqual(await windows(), [], 'Log Out closes every window');
	await evaluate('[...document.querySelectorAll(".vo-session-overlay button")].find(e=>e.textContent.trim()==="Log In").click()');
	assert.equal(await overlay(), null, 'Log In returns to the desktop');
	assert.equal(await evaluate('!!document.querySelector(".vo-panel")'), true, 'the panel is back after logging in');
	console.log('PASS Log Out closes every window and shows the greeter');

	// Action Buttons plugin, added through the panel's Add New Items dialog.
	await evaluate('(()=>{const panel=document.querySelector(".vo-panel");const r=panel.getBoundingClientRect();' +
		'panel.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2}));})()');
	await evaluate('[...document.querySelectorAll(".vo-panel-popup-item")].find(e=>e.querySelector(".vo-panel-popup-label")?.textContent.trim()==="Add New Items...").click()');
	await eventually('!!document.querySelector(".vo-panel-dialog[data-dialog=add-items] [data-plugin-type=actions]")', Boolean, 'Add New Items dialog');
	await evaluate('document.querySelector(".vo-panel-dialog[data-dialog=add-items] [data-plugin-type=actions]").click()');
	await evaluate('[...document.querySelectorAll(".vo-panel-dialog[data-dialog=add-items] button")].find(b=>b.textContent==="Add").click()');
	await eventually('!!document.querySelector(".vo-panel .vo-actions-menu")', Boolean, 'Action Buttons session menu');
	await evaluate('[...document.querySelectorAll(".vo-panel-dialog[data-dialog=add-items] button")].find(b=>b.textContent==="Close")?.click()');
	assert.equal(await evaluate('document.querySelector(".vo-actions-menu").textContent.trim()'), 'vibeOS User', 'session menu shows the full name');
	await launch('settings');
	await evaluate('document.querySelector(".vo-actions-menu").click()');
	// actions_plugin_default_array(): Switch User and Suspend are unavailable, the hidden
	// (-) entries are not shown.
	assert.deepEqual(await popupLabels(), ['Lock Screen', 'Shut Down', 'Log Out...'], 'default session menu entries');
	await evaluate('[...document.querySelectorAll(".vo-panel-popup-item")].find(e=>e.textContent.trim()==="Shut Down").click()');
	assert.equal(await overlay(), 'Shut Down', 'Shut Down asks for confirmation');
	assert.equal(await evaluate('document.querySelector(".vo-session-heading strong").textContent'), 'Are you sure you want to shut down?');
	assert.equal(await status(), 'Turning off computer in 30 seconds.', 'countdown starts at 30 seconds');
	await pause(2300);
	const left = await seconds();
	assert.ok(left >= 26 && left <= 28, 'countdown ticks once per second: ' + left);
	await evaluate('[...document.querySelectorAll(".vo-session-overlay button")].find(e=>e.textContent.trim()==="Cancel").click()');
	assert.equal(await overlay(), null, 'Cancel closes the confirmation');
	await pause(1200);
	assert.equal(await overlay(), null, 'a cancelled countdown never runs the action');
	assert.deepEqual(await windows(), ['settings'], 'Cancel keeps the session');
	await evaluate('document.querySelector(".vo-actions-menu").click()');
	await evaluate('[...document.querySelectorAll(".vo-panel-popup-item")].find(e=>e.textContent.trim()==="Shut Down").click()');
	await evaluate('document.querySelector(".vo-session-overlay").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
	assert.equal(await overlay(), null, 'Escape closes the confirmation');
	console.log('PASS Action Buttons session menu, Shut Down confirmation countdown, Cancel and Escape');

	await pluginProperty('appearance', 0);
	await pluginProperty('items', ['+lock-screen', '+logout-dialog', '+shutdown']);
	await eventually('[...document.querySelectorAll(".vo-actions-button")].map(e=>e.dataset.action)', value => JSON.stringify(value) === '["lock-screen","logout-dialog","shutdown"]', 'action buttons');
	await evaluate('document.querySelector(".vo-actions-button[data-action=logout-dialog]").click()');
	assert.equal(await status(), 'Logging out in 30 seconds.', 'Log Out countdown');
	const started = Date.now();
	await eventually('document.querySelector(".vo-session-overlay")?.getAttribute("aria-label")', value => value === 'Log in', 'greeter after the countdown', 36000);
	const elapsed = (Date.now() - started) / 1000;
	assert.ok(elapsed >= 27 && elapsed <= 34, 'the action runs when the countdown expires: ' + elapsed + 's');
	assert.deepEqual(await windows(), [], 'the unattended Log Out closed every window');
	await evaluate('[...document.querySelectorAll(".vo-session-overlay button")].find(e=>e.textContent.trim()==="Log In").click()');
	console.log('PASS the confirmation runs Log Out unattended when its 30 second countdown expires');

	await pluginProperty('ask-confirmation', false);
	await launch('settings');
	await evaluate('document.querySelector(".vo-actions-button[data-action=logout-dialog]").click()');
	await eventually('document.querySelector(".vo-session-overlay")?.getAttribute("aria-label")', value => value === 'Log in', 'greeter without confirmation');
	assert.deepEqual(await windows(), [], 'Log Out without confirmation closes the windows at once');
	await evaluate('[...document.querySelectorAll(".vo-session-overlay button")].find(e=>e.textContent.trim()==="Log In").click()');
	console.log('PASS ask-confirmation off runs the action immediately');

	assert.deepEqual(runtimeErrors, [], 'Unhandled browser runtime errors');
	console.log('Session actions smoke passed');
}finally{
	if(socket && savedXfconf){
		await evaluate(`(()=>{const raw=${JSON.stringify(savedXfconf.raw)};` +
			`if(raw===null)localStorage.removeItem(${JSON.stringify(storageKey)});else localStorage.setItem(${JSON.stringify(storageKey)},raw);})()`).catch(() => {});
		console.log('RESTORED ' + storageKey);
	}
	if(socket)socket.close();
	if(tab)await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}
