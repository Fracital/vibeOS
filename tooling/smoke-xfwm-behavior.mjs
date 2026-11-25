// Chromium smoke for xfwm4 window behavior, the default xfwm4 keyboard shortcuts and
// workspace focus rules, driven with trusted CDP mouse and keyboard input.
// Upstream references: xfwm4 src/events.c (titlebar double click, key bindings),
// src/moveresize.c (border snapping), src/focus.c (focus handover on hide and close),
// src/workspaces.c (workspaceSwitch) and src/client.c (show desktop).
// Only xfwm4 workspace_count, button_layout, focus_new, raise_on_click and snap_to_border
// change, and all of them are restored.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
// panel 1 of the upstream default layout: 26 px and its 1 px bottom border
// (xfce4-panel draws a border on the sides away from the screen edge)
const panelHeight = 27;
const titlebarHeight = 30;
const keys = {
	F10: ['F10', 'F10', 121],
	Tab: ['Tab', 'Tab', 9],
	d: ['d', 'KeyD', 68],
	ArrowRight: ['ArrowRight', 'ArrowRight', 39],
};
const modifierBits = {Alt: 1, Ctrl: 2, Meta: 4, Shift: 8};
let tab;
let socket;
let serial = 0;
const touched = ['workspace_count', 'button_layout', 'focus_new', 'raise_on_click', 'snap_to_border'];
let restore = null;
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
const selector = app => `.vo-window[data-app-id="${app}"]`;
const rect = app => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector(app))});if(!e)return null;` +
	'const r=e.getBoundingClientRect();const t=e.querySelector(".vo-titlebar").getBoundingClientRect();' +
	'return {left:Math.round(r.left),top:Math.round(r.top),right:Math.round(r.right),bottom:Math.round(r.bottom),' +
	'width:Math.round(r.width),height:Math.round(r.height),title:{x:Math.round(t.left+t.width/3),y:Math.round(t.top+t.height/2),h:Math.round(t.height)}};})()');
const state = app => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector(app))});` +
	'return e?{hidden:e.hidden,active:e.classList.contains("vo-active"),maximized:e.classList.contains("vo-maximized"),' +
	'workspaceHidden:e.classList.contains("vo-workspace-hidden"),workspace:e.dataset.workspace,z:Number(e.style.zIndex)}:null;})()');
const activeApp = () => evaluate('document.querySelector(".vo-window.vo-active:not([hidden])")?.dataset.appId ?? null');
const workspace = () => evaluate('window.__xfwmSmoke.workspaces.active()');
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', {type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, ...extra});
const drag = async (from, to) => {
	await mouse('mouseMoved', from.x, from.y, {buttons: 0});
	await mouse('mousePressed', from.x, from.y, {clickCount: 1});
	for(let step = 1; step <= 8; step++)
		await mouse('mouseMoved', Math.round(from.x + (to.x - from.x) * step / 8), Math.round(from.y + (to.y - from.y) * step / 8));
	await mouse('mouseReleased', to.x, to.y, {clickCount: 1});
	await pause(60);
};
const doubleClick = async point => {
	for(const clickCount of [1, 2]){
		await mouse('mousePressed', point.x, point.y, {clickCount});
		await mouse('mouseReleased', point.x, point.y, {clickCount});
	}
	await pause(60);
};
const chord = async (name, ...modifierNames) => {
	const [key, code, keyCode] = keys[name];
	const modifiers = modifierNames.reduce((bits, item) => bits | modifierBits[item], 0);
	await send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers});
	await send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers});
	await pause(80);
};
// Chromium reserves a trusted Alt+F4 for closing the browser window itself (a CDP key event
// closes the tab), so the close-window binding gets an untrusted keydown on the desktop.
const closeShortcut = async () => {
	await evaluate('document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"F4",code:"F4",altKey:true,bubbles:true,cancelable:true}))');
	await pause(80);
};
// the registry ids (window.vibeosApps, src/dom/appRegistry.ts) of the windows' app ids
const registryIds = {shell: 'terminal', terminal: 'js-terminal', editor: 'text-editor'};
const launch = async app => {
	assert.equal(await evaluate(`window.vibeosApps.open(${JSON.stringify(registryIds[app] ?? app)})`), true, app + ' launch');
	await eventually(`!!document.querySelector(${JSON.stringify(selector(app))})`, Boolean, app + ' window');
	await pause(120);
};
const viewport = async (width, height) => {
	await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
	await eventually('innerWidth+"x"+innerHeight', value => value === width + 'x' + height, 'viewport ' + width);
	await pause(150);
};
const assertInside = async (app, label) => {
	const box = await rect(app);
	const size = await evaluate('({w:innerWidth,h:innerHeight})');
	assert.ok(box.left >= 0 && box.right <= size.w, `${label}: ${app} horizontal bounds ${JSON.stringify(box)} in ${size.w}`);
	assert.ok(box.top >= panelHeight && box.bottom <= size.h, `${label}: ${app} vertical bounds ${JSON.stringify(box)} in ${size.h}`);
	assert.equal(box.title.h, titlebarHeight, `${label}: ${app} title bar height`);
};
if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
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
	await viewport(1280, 720);
	await send('Page.navigate', {url: origin});
	await eventually('document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 'boot');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	// the page's own module instances: vite gives a module changed since the server
	// started a ?t= URL, and a bare import would load a second copy
	await evaluate('(async()=>{const own=name=>performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/"+name))??"/src/dom/"+name;' +
		'const {xfconf}=await import(own("xfconf.ts"));const {getWorkspaces}=await import(own("workspaces.ts"));' +
		'window.__xfwmSmoke={xfconf,workspaces:getWorkspaces()};})()');
	restore = await evaluate(`Object.fromEntries(${JSON.stringify(touched)}.map(k=>[k,window.__xfwmSmoke.xfconf.getProperty("xfwm4","/general/"+k)]))`);
	for(const [name, value] of Object.entries({focus_new: true, raise_on_click: true, snap_to_border: true}))
		await evaluate(`window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/${name}",${value})`);
	await evaluate('window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/workspace_count",1)');
	await evaluate('window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/button_layout","O|HMC")');
	assert.deepEqual(await evaluate('[...document.querySelectorAll(".vo-window")].length'), 0, 'fresh desktop has no windows');
	assert.equal(await evaluate('Math.round(document.querySelector(".vo-panel")?.getBoundingClientRect().height ?? 0)'), panelHeight, 'panel height');

	await launch('editor');
	await assertInside('editor', '1280x720');
	const before = await rect('editor');
	await doubleClick(before.title);
	assert.equal((await state('editor')).maximized, true, 'title bar double click maximizes');
	assert.deepEqual(await rect('editor').then(r => [r.left, r.top, r.right, r.bottom]), [0, panelHeight, 1280, 720], 'maximized window fills the workarea under the panel');
	await doubleClick((await rect('editor')).title);
	const restored = await rect('editor');
	assert.equal((await state('editor')).maximized, false, 'second double click restores');
	assert.deepEqual([restored.left, restored.top, restored.width, restored.height], [before.left, before.top, before.width, before.height], 'restore returns to the previous geometry');
	console.log('PASS title bar double click maximize to workarea and restore');

	// src/moveresize.c snaps to the screen border within snap_width (vibeOS default 12px).
	let box = await rect('editor');
	await drag(box.title, {x: box.title.x - box.left + 8, y: box.title.y - box.top + panelHeight + 9});
	box = await rect('editor');
	assert.deepEqual([box.left, box.top], [0, panelHeight], 'window snaps to the left and top workarea borders');
	await drag(box.title, {x: 1270, y: 715});
	box = await rect('editor');
	assert.ok(box.left <= 1280 - 60 && box.top <= 720 - titlebarHeight, 'a window dragged off screen keeps a grab area visible: ' + JSON.stringify(box));
	await drag(box.title, {x: box.title.x - box.left + 40, y: box.title.y - box.top + panelHeight + 30});
	box = await rect('editor');
	assert.deepEqual([box.left, box.top], [40, panelHeight + 30], 'window follows the pointer back without snapping');
	console.log('PASS border snapping and off screen drag clamping');

	box = await rect('editor');
	await drag({x: box.right - 2, y: box.bottom - 2}, {x: 1400, y: 900});
	await assertInside('editor', 'resize past the viewport');
	const resized = await rect('editor');
	assert.ok(resized.width > box.width && resized.height > box.height, 'bottom right handle grows the window');
	// pointer capture reports coordinates outside the viewport; the dragged edges stop at the workarea.
	assert.deepEqual([resized.left, resized.top, resized.right, resized.bottom], [box.left, box.top, 1280, 720], 'resize keeps the top left corner and stops at the desktop edges');
	await drag({x: resized.left + 1, y: resized.top + 200}, {x: -200, y: resized.top + 200});
	const fromLeft = await rect('editor');
	assert.deepEqual([fromLeft.left, fromLeft.right], [0, 1280], 'left edge resize stops at the desktop edge and keeps the right edge');
	console.log('PASS resize grows the window but keeps it inside the desktop');

	await launch('settings');
	assert.equal(await activeApp(), 'settings', 'a new window takes focus (focus_new)');
	await chord('Tab', 'Alt');
	assert.equal(await activeApp(), 'editor', 'Alt+Tab activates the other window');
	const textarea = `document.querySelector('${selector('editor')} textarea')`;
	await evaluate(`${textarea}.focus()`);
	await chord('Tab', 'Alt');
	assert.equal(await activeApp(), 'settings', 'Alt+Tab cycles back');
	assert.equal(await evaluate(`document.activeElement===${textarea}`), false, 'keyboard focus leaves the deactivated editor');
	for(const letter of 'xyz')
		for(const type of ['keyDown', 'keyUp'])
			await send('Input.dispatchKeyEvent', {type, key: letter, code: 'Key' + letter.toUpperCase(), text: type === 'keyDown' ? letter : undefined, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0)});
	assert.equal(await evaluate(`${textarea}.value`), '', 'typing after Alt+Tab never reaches the inactive editor');
	await chord('Tab', 'Alt');
	assert.equal(await evaluate(`document.activeElement===${textarea}`), true, 'activating the editor again restores its focused control');
	await chord('Tab', 'Alt');
	assert.equal(await activeApp(), 'settings', 'Alt+Tab returns to settings');
	await chord('F10', 'Alt');
	assert.equal((await state('settings')).maximized, true, 'Alt+F10 maximizes the active window');
	await chord('F10', 'Alt');
	assert.equal((await state('settings')).maximized, false, 'Alt+F10 restores the active window');
	console.log('PASS Alt+Tab cycling moves keyboard focus with the active window, Alt+F10 maximize toggle');

	await chord('d', 'Meta');
	assert.deepEqual([(await state('editor')).hidden, (await state('settings')).hidden], [true, true], 'Meta+D hides every window');
	await chord('d', 'Meta');
	assert.deepEqual([(await state('editor')).hidden, (await state('settings')).hidden], [false, false], 'Meta+D shows the windows again');
	assert.equal(await activeApp(), 'settings', 'show desktop restores the previously active window on top');
	assert.ok((await state('settings')).z > (await state('editor')).z, 'show desktop keeps the stacking order');
	console.log('PASS Meta+D show desktop round trip keeps stacking and focus');

	// raise_on_click off: a click inside a lower window focuses it without raising it; frame
	// and title bar clicks still raise (src/events.c). The points stay clear of the borders.
	const setting = (name, value) => evaluate(`window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/${name}",${JSON.stringify(value)})`);
	const press = async point => {
		await mouse('mousePressed', point.x, point.y, {clickCount: 1});
		await mouse('mouseReleased', point.x, point.y, {clickCount: 1});
		await pause(80);
	};
	const uncovered = async () => {
		const lower = await rect('editor');
		const upper = await rect('settings');
		for(const [x, y] of [[lower.left + 40, lower.bottom - 40], [lower.right - 40, lower.bottom - 40], [lower.left + 40, lower.top + 60], [lower.right - 40, lower.top + 60]])
			if(x < upper.left || x > upper.right || y < upper.top || y > upper.bottom)return {x, y};
		throw Error('editor is fully covered: ' + JSON.stringify({lower, upper}));
	};
	await setting('raise_on_click', false);
	await press(await uncovered());
	assert.equal(await activeApp(), 'editor', 'a click focuses the lower window');
	assert.ok((await state('settings')).z > (await state('editor')).z, 'raise_on_click off keeps the stacking order');
	await setting('raise_on_click', true);
	await press(await uncovered());
	assert.ok((await state('editor')).z > (await state('settings')).z, 'raise_on_click on raises the clicked window');
	await chord('Tab', 'Alt');
	assert.equal(await activeApp(), 'settings', 'Alt+Tab brings the covered window back');
	assert.ok((await state('settings')).z > (await state('editor')).z, 'keyboard activation raises');

	// focus_new off: a new window opens without taking focus from the active one.
	await setting('focus_new', false);
	await launch('terminal');
	assert.equal(await activeApp(), 'settings', 'focus_new off keeps focus on the active window');
	await evaluate(`document.querySelector('${selector('terminal')} .vo-window-close').click()`);
	await eventually(`!document.querySelector(${JSON.stringify(selector('terminal'))})`, Boolean, 'terminal closed');
	await setting('focus_new', true);

	// snap_to_border off: the window follows the pointer to the border without snapping.
	await setting('snap_to_border', false);
	box = await rect('settings');
	await drag(box.title, {x: box.title.x - box.left + 8, y: box.title.y - box.top + panelHeight + 9});
	box = await rect('settings');
	assert.deepEqual([box.left, box.top], [8, panelHeight + 9], 'no snapping when snap_to_border is off');
	await setting('snap_to_border', true);
	await drag(box.title, {x: box.title.x - box.left + 160, y: box.title.y - box.top + panelHeight + 80});
	assert.equal(await activeApp(), 'settings', 'settings stays active for the next checks');
	console.log('PASS raise_on_click, focus_new and snap_to_border settings change window behavior');

	// workspaces: src/focus.c never hands focus to a window on another workspace.
	await evaluate('window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/workspace_count",2)');
	await chord('ArrowRight', 'Ctrl', 'Alt');
	assert.equal(await workspace(), 1, 'Ctrl+Alt+Right switches to the next workspace');
	assert.deepEqual([(await state('editor')).workspaceHidden, (await state('settings')).workspaceHidden], [true, true], 'windows of workspace 1 are hidden on workspace 2');
	assert.equal(await activeApp(), null, 'an empty workspace has no active window');
	await chord('Tab', 'Alt');
	assert.equal(await workspace(), 1, 'Alt+Tab does not cycle into another workspace');
	await launch('terminal');
	assert.equal((await state('terminal')).workspace, '1', 'new window opens on the current workspace');
	await evaluate(`document.querySelector('${selector('terminal')} .vo-window-minimize').click()`);
	await pause(120);
	assert.equal(await workspace(), 1, 'minimizing the last window keeps the current workspace');
	assert.equal(await activeApp(), null, 'focus is not handed to a window on another workspace');
	await evaluate(`document.querySelector('.vo-tasklist-button[data-app-id="terminal"]')?.click()`);
	await eventually(`document.querySelector(${JSON.stringify(selector('terminal'))}).hidden`, hidden => hidden === false, 'terminal restore');
	await chord('d', 'Meta');
	assert.deepEqual([(await state('terminal')).hidden, (await state('editor')).hidden], [true, false], 'show desktop only hides windows of the current workspace');
	await chord('d', 'Meta');
	assert.equal(await workspace(), 1, 'leaving show desktop stays on the current workspace');
	assert.equal((await state('terminal')).hidden, false, 'show desktop restores the workspace window');
	await closeShortcut();
	await eventually(`!document.querySelector(${JSON.stringify(selector('terminal'))})`, Boolean, 'Alt+F4 closes the terminal');
	assert.equal(await workspace(), 1, 'closing the last window keeps the current workspace');
	await chord('ArrowRight', 'Ctrl', 'Alt');
	assert.equal(await workspace(), 0, 'next workspace wraps to the first workspace');
	assert.equal((await state('settings')).workspaceHidden, false, 'workspace 1 windows are visible again');
	console.log('PASS workspace switching, focus handover, show desktop and Alt+F4 stay on the current workspace');

	// button_layout T (stick) and S (shade), src/client.c clientStick and clientShade.
	await evaluate('window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/button_layout","O|TSHMC")');
	const button = (app, name) => evaluate(`(()=>{const b=document.querySelector('${selector(app)} .vo-window-${name}');` +
		'if(!b||!b.offsetWidth)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()');
	const click = async point => {
		await mouse('mousePressed', point.x, point.y, {clickCount: 1});
		await mouse('mouseReleased', point.x, point.y, {clickCount: 1});
		await pause(80);
	};
	const stick = await eventually(`!!document.querySelector('${selector('settings')} .vo-window-stick')?.offsetWidth`, Boolean, 'stick button shown')
		.then(() => button('settings', 'stick'));
	await click(stick);
	assert.equal(await evaluate(`document.querySelector('${selector('settings')} .vo-window-stick').getAttribute('aria-pressed')`), 'true', 'stick button is toggled');
	await chord('ArrowRight', 'Ctrl', 'Alt');
	assert.deepEqual([(await state('settings')).workspaceHidden, (await state('editor')).workspaceHidden], [false, true], 'a sticky window stays visible on every workspace');
	await chord('ArrowRight', 'Ctrl', 'Alt');
	await click(await button('settings', 'stick'));
	const unshaded = await rect('settings');
	await click(await button('settings', 'shade'));
	assert.equal((await rect('settings')).height, titlebarHeight, 'shade rolls the window up to its title bar');
	await click(await button('settings', 'shade'));
	assert.equal((await rect('settings')).height, unshaded.height, 'unshade restores the height');
	await evaluate('window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/button_layout","O|HMC")');
	console.log('PASS stick and shade title bar buttons');

	await evaluate('window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/workspace_count",1)');
	await viewport(420, 360);
	for(const app of ['editor', 'settings'])await assertInside(app, '420x360');
	await chord('F10', 'Alt');
	const small = await rect(await activeApp());
	assert.deepEqual([small.left, small.top, small.right, small.bottom], [0, panelHeight, 420, 360], 'maximize fills the small workarea');
	await chord('F10', 'Alt');
	await closeShortcut();
	await closeShortcut();
	await eventually('document.querySelectorAll(".vo-window").length', count => count === 0, 'Alt+F4 closes the remaining windows');
	console.log('PASS small viewport containment, maximize and Alt+F4');

	assert.deepEqual(runtimeErrors, [], 'Unhandled browser runtime errors');
	console.log('xfwm4 behavior smoke passed');
}finally{
	if(socket && restore)
		for(const [name, value] of Object.entries(restore))
			await evaluate(`window.__xfwmSmoke.xfconf.setProperty("xfwm4","/general/${name}",${JSON.stringify(value)})`).catch(() => {});
	if(socket)socket.close();
	if(tab)await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}

// Shared by the full native GTK smoke and the lite behavior smoke. The
// runner supplies a trusted mouse/keyboard transport (CDP or BiDi).
export const verifyEasyClick = async (tab, nativeSelector) => {
	const evalPage = expression => tab.eval(expression);
	const setting = (name, value) => evalPage(`window.__xfwmEasy.xfconf.setProperty('xfwm4', '/general/${name}', ${JSON.stringify(value)})`);
	await evalPage(`(async()=>{const own=performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/xfconf.ts'))??'/src/dom/xfconf.ts';window.__xfwmEasy={xfconf:(await import(own)).xfconf};})()`);
	const settings = {easy_click:'Alt',snap_to_border:false,snap_to_windows:false,tile_on_move:false,box_move:false,box_resize:false};
	const original = await evalPage(`Object.fromEntries(${JSON.stringify(Object.keys(settings))}.map(k=>[k,window.__xfwmEasy.xfconf.getProperty('xfwm4','/general/'+k)]))`);
	const geometry = sel => evalPage(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom};})()`);
	const pointer = (r, x, y) => ({x:Math.round(r.x+r.w*x), y:Math.round(r.y+r.h*y)});
	const check = (actual, expected, label) => assert.ok(Math.abs(actual-expected)<=2, `${label}: ${actual} != ${expected}`);
	const move = async (sel, from, dx, dy, mods=1, keyHeld=true) => {
		const before=await geometry(sel);
		await tab.easyDrag(from,{x:from.x+dx,y:from.y+dy},0,mods,keyHeld);
		await pause(180);
		const after=await geometry(sel);
		check(after.x,before.x+dx,'easy_click move x'); check(after.y,before.y+dy,'easy_click move y');
		check(after.w,before.w,'move width'); check(after.h,before.h,'move height');
		return after;
	};
	const resize = async (sel, from, dx, dy, edge, mods=1) => {
		const before=await geometry(sel);
		await tab.easyDrag(from,{x:from.x+dx,y:from.y+dy},2,mods);
		await pause(400);
		const after=await geometry(sel);
		check(after.x,edge.includes('left')?before.x+dx:before.x,'resize left');
		check(after.y,edge.includes('top')?before.y+dy:before.y,'resize top');
		check(after.right,edge.includes('right')?before.right+dx:before.right,'resize right');
		check(after.bottom,edge.includes('bottom')?before.bottom+dy:before.bottom,'resize bottom');
		return after;
	};
	const clientEvents = sel => evalPage(`(()=>{const n=document.querySelector(${JSON.stringify(sel)});window.__xfwmEasy.events=[];for(const name of ['pointerdown','mousedown','contextmenu'])n.addEventListener(name,e=>window.__xfwmEasy.events.push(e.type),true);return true;})()`);
	const noClientPress = async label => assert.deepEqual(await evalPage('window.__xfwmEasy.events'),[],label);
	const editor = '.vo-window[data-app-id="browser"]';
	try{
		for(const [name,value] of Object.entries(settings))await setting(name,value);
		assert.equal(await evalPage("window.vibeosApps.open('browser')"),true);
		await tab.until(`!!document.querySelector(${JSON.stringify(editor)})`,'HTML browser');
		await clientEvents(editor+' .vibe-browser');
		let r=await geometry(editor);
		r=await move(editor,pointer(r,.5,.5),45,30);
		r=await resize(editor,pointer(r,.14,.22),35,30,'top-left');
		r=await resize(editor,pointer(r,.86,.22),-20,18,'top-right');
		r=await resize(editor,pointer(r,.86,.84),-25,-20,'bottom-right');
		r=await resize(editor,pointer(r,.14,.84),25,-20,'bottom-left');
		await noClientPress('HTML app did not receive easy_click presses');
		console.log('PASS easy_click Alt drag and all four Alt+right-drag corners from HTML browser content');
		await setting('easy_click','Control');
		r=await move(editor,pointer(r,.5,.5),-35,-25,2);
		console.log('PASS easy_click respects changed Control modifier');
		await setting('easy_click','Alt');
		// A local fixture in a real app frame exercises a separate Document.
		// No remote network or proxy is needed to reproduce frame hit testing.
		await evalPage(`(()=>{const f=document.createElement('iframe');f.id='wm-easy-frame';f.style.cssText='position:absolute;inset:0;width:100%;height:100%;border:0;z-index:10';f.srcdoc='<input id="focus" autofocus><p>iframe drag fixture</p>';document.querySelector('${editor} .vo-window-content').append(f);})()`);
		await tab.until('document.querySelector("#wm-easy-frame")?.contentDocument?.querySelector("#focus")!=null','iframe document loaded');
		const framePoint = await evalPage(`(()=>{const f=document.querySelector('#wm-easy-frame');const r=f.getBoundingClientRect();return {x:Math.round(r.left+120),y:Math.round(r.top+80)};})()`);
		await tab.click(framePoint.x,framePoint.y);
		assert.equal(await evalPage('document.activeElement?.id'),'wm-easy-frame','iframe has keyboard focus');
		await move(editor,framePoint,35,25);
		const nextPoint = await evalPage(`(()=>{const r=document.querySelector('#wm-easy-frame').getBoundingClientRect();return {x:Math.round(r.left+50),y:Math.round(r.top+45)};})()`);
		await resize(editor,nextPoint,25,20,'top-left');
		console.log('PASS easy_click move and resize across iframe document');
		await evalPage("document.querySelector('#wm-easy-frame').remove()");
		await evalPage(`document.querySelector('${editor} .vo-window-close').click()`);
		await tab.until(`!document.querySelector('${editor}')`,'HTML browser closed');
		if(nativeSelector){
			await clientEvents(nativeSelector+' canvas');
			r=await geometry(nativeSelector);
			r=await move(nativeSelector,pointer(r,.5,.6),45,35);
			r=await resize(nativeSelector,pointer(r,.14,.25),-20,-18,'top-left');
			r=await resize(nativeSelector,pointer(r,.86,.85),25,18,'bottom-right');
			await noClientPress('Broadway canvas did not receive easy_click presses');
			console.log('PASS easy_click native GTK canvas move and resize without delivering client presses');
		}
	}finally{
		for(const [name,value] of Object.entries(original))await setting(name,value);
	}
};
