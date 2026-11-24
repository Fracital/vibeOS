// Chromium smoke for multiple xfce4-panel windows driven through the real
// panel menus and dialogs with trusted CDP mouse and keyboard input: add a
// deskbar panel on the left edge, add Launcher and Workspace Switcher items,
// drag the panel between edges, check the workarea of a maximized window,
// reload, then remove the panel and confirm panel-1 (the top panel of
// upstream's default layout) is unchanged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
// VIBEOS_SHOTS wins; otherwise VIBEOS_SCREENSHOT_DIR or the OS temp dir, never the repository.
const shots = path.resolve(process.env.VIBEOS_SHOTS ?? path.join(process.env.VIBEOS_SCREENSHOT_DIR ?? path.join(os.tmpdir(), 'vibeos-smoke-shots'), 'multipanel'));
const storageKey = 'vibeos.xfconf.v1';
const legacyKey = 'vibeos.panel.plugins.v1';
const width = 1280;
const height = 800;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pending = new Map();
const errors = [];
let socket;
let tab;
let saved;
let nextId = 0;

const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout: ' + method));
		}, 30000);
		pending.set(id, {
			resolve(value) {
				clearTimeout(timer);
				resolve(value);
			},
			reject(error) {
				clearTimeout(timer);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
const evaluate = async (expression) => {
	const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
	if (result.exceptionDetails)
		throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
	return result.result.value;
};
const waitFor = async (expression, predicate, label) => {
	let value;
	for (let attempt = 0; attempt < 120; attempt++) {
		value = await evaluate(expression);
		if (predicate(value)) return value;
		await pause(80);
	}
	throw Error('Timed out waiting for ' + label + ': ' + JSON.stringify(value));
};
// Center of the first element matching a selector, optionally filtered by text.
const center = async (selector, text = null) => {
	const point = await evaluate(
		'(()=>{const nodes=[...document.querySelectorAll(' +
			JSON.stringify(selector) +
			')].filter(node=>node.getClientRects().length' +
			(text === null ? '' : '&&node.textContent.trim()===' + JSON.stringify(text)) +
			');const node=nodes.at(-1);if(!node)return null;node.scrollIntoView({block:"nearest"});const r=node.getBoundingClientRect();' +
			'return {x:r.left+r.width/2,y:r.top+r.height/2};})()'
	);
	assert.ok(point, 'Missing visible element ' + selector + (text === null ? '' : ' "' + text + '"'));
	return point;
};
const mouse = async (type, x, y, button = 'left', clickCount = 1) =>
	send('Input.dispatchMouseEvent', {
		type,
		x,
		y,
		button,
		buttons: type === 'mouseReleased' ? 0 : button === 'left' ? 1 : 2,
		clickCount,
	});
const clickAt = async ({ x, y }, button = 'left') => {
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
	await mouse('mousePressed', x, y, button);
	await mouse('mouseReleased', x, y, button);
	await pause(120);
};
const click = async (selector, text = null, button = 'left') => clickAt(await center(selector, text), button);
const menuItem = async (label) => {
	await waitFor('!!document.querySelector(".vo-panel-popup")', Boolean, 'panel menu for ' + label);
	await click('.vo-panel-popup-item', label === 'Panel' ? 'Panel▸' : label);
};
const key = async (name, code, text = '') => {
	const base = { key: name, code, windowsVirtualKeyCode: text ? text.toUpperCase().charCodeAt(0) : 0 };
	const virtual = { ArrowDown: 40, ArrowUp: 38, Tab: 9, Enter: 13, Backspace: 8, End: 35 }[name];
	if (virtual) base.windowsVirtualKeyCode = virtual;
	await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
	await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
	await pause(150);
};
// Keyboard on a closed <select> changes its value and fires "change".
const selectField = async (caption, keys) => {
	const point = await evaluate(
		'(()=>{const row=[...document.querySelectorAll(".vo-xfce-settings .vo-xfce-field")].find(r=>r.querySelector(".vo-xfce-field-caption strong")?.textContent===' +
			JSON.stringify(caption) +
			');const select=row?.querySelector("select");if(!select)return null;select.focus();return true;})()'
	);
	assert.ok(point, 'Missing select ' + caption);
	for (const [name, code, text] of keys) {
		await key(name, code, text);
		await pause(250);
	}
};
const fieldValue = (caption) =>
	evaluate(
		'[...document.querySelectorAll(".vo-xfce-settings .vo-xfce-field")].find(r=>r.querySelector(".vo-xfce-field-caption strong")?.textContent===' +
			JSON.stringify(caption) +
			')?.querySelector("select")?.value'
	);
const screenshot = async (name) => {
	const shot = await send('Page.captureScreenshot', { format: 'png' });
	const file = path.join(shots, name);
	fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
	console.log('SCREENSHOT ' + path.relative(process.cwd(), file));
};
const panelState = (id) =>
	evaluate(
		'(async()=>{const m=await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/xfconf.ts"))??"/src/dom/xfconf.ts");const panel=document.querySelector(".vo-panel[data-panel-id=\\"' +
			id +
			'\\"]");const r=panel?.getBoundingClientRect();' +
			'const values=Object.fromEntries(Object.keys(m.panelWindowDefaults).map(k=>[k,m.xfconf.getProperty("xfce4-panel","/panels/panel-' +
			id +
			'/"+k)]));' +
			'return {values,rect:r&&{x:r.left,y:r.top,width:r.width,height:r.height},mode:panel?.dataset.mode,edge:panel?.dataset.edge,' +
			'plugins:[...(panel?.querySelectorAll(":scope > [data-plugin-type]")??[])].map(e=>e.dataset.pluginType),' +
			'ids:m.xfconf.getProperty("xfce4-panel","/panels")};})()'
	);
const workarea = () =>
	evaluate(
		'(()=>{const s=getComputedStyle(document.querySelector("#vibeos-root"));return ["top","right","bottom","left"].map(e=>parseFloat(s.getPropertyValue("--vo-workarea-"+e)));})()'
	);
const dragHandle = async (panelId, to) => {
	const from = await center('.vo-panel[data-panel-id="' + panelId + '"] > .vo-panel-move-handle');
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
	await mouse('mousePressed', from.x, from.y);
	for (let step = 1; step <= 6; step++) {
		const x = from.x + ((to.x - from.x) * step) / 6;
		const y = from.y + ((to.y - from.y) * step) / 6;
		await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
		await pause(30);
	}
	await mouse('mouseReleased', to.x, to.y);
	await pause(400);
};
const maximizedRect = () =>
	evaluate(
		'(()=>{const w=document.querySelector(".vo-window.vo-maximized:not([hidden])");if(!w)return null;const r=w.getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height};})()'
	);

try {
	fs.mkdirSync(shots, { recursive: true });
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'Chromium CDP endpoint unavailable');
	tab = await response.json();
	socket = new WebSocket(tab.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.error) request.reject(Error(JSON.stringify(message.error)));
		else request.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
	await send('Page.navigate', { url: origin });
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'desktop');
	saved = await evaluate(
		'({xfconf:localStorage.getItem(' +
			JSON.stringify(storageKey) +
			'),legacy:localStorage.getItem(' +
			JSON.stringify(legacyKey) +
			')})'
	);
	await evaluate(
		'localStorage.removeItem(' +
			JSON.stringify(storageKey) +
			');localStorage.removeItem(' +
			JSON.stringify(legacyKey) +
			')'
	);
	await send('Page.reload', { ignoreCache: true });
	await pause(400);
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'fresh desktop');
	await waitFor(
		'document.querySelectorAll(".vo-panel[data-panel-id=\\"1\\"] > [data-plugin-type]").length',
		(v) => v === 10,
		'panel-1'
	);
	await evaluate('for(const b of document.querySelectorAll(".vo-window .vo-window-close"))b.click()');
	await pause(300);
	const initial = await panelState(1);
	assert.deepEqual(initial.ids, [1, 2]);
	assert.deepEqual(initial.plugins, [
		'applicationsmenu',
		'tasklist',
		'separator',
		'pager',
		'separator',
		'systray',
		'separator',
		'clock',
		'separator',
		'actions',
	]);

	// Panel Preferences from the Window Buttons plugin menu, then "+" adds
	// panel 3 (the first unused id after upstream's panels 1 and 2).
	const dock = await evaluate(
		'(()=>{const r=document.querySelector(".vo-panel[data-panel-id=\\"1\\"] > [data-plugin-type=tasklist]").getBoundingClientRect();return {x:r.right-6,y:r.top+r.height/2};})()'
	);
	await clickAt(dock, 'right');
	await menuItem('Panel');
	await menuItem('Panel Preferences...');
	await waitFor('!!document.querySelector(".vo-xfce-settings[data-page=panel]")', Boolean, 'Panel Preferences');
	await click('.vo-xfce-panel-selector button', '+');
	await waitFor(
		'document.querySelector(".vo-xfce-panel-selector select")?.value',
		(v) => v === '3',
		'Panel 3 selected'
	);
	let panel1 = await panelState(3);
	assert.deepEqual(panel1.ids, [1, 2, 3]);
	// staggered below the two default panels: 30 + 2 * (48 + 10)
	assert.equal(panel1.values.position, 'p=0;x=100;y=146');
	assert.equal(panel1.values.size, 48);
	assert.deepEqual(panel1.plugins, []);
	console.log('PASS "+" in Panel Preferences creates panel 3 with upstream defaults (floating, size 48)');

	// Display tab: Mode Deskbar, then attach it to the left edge.
	await selectField('Mode', [
		['ArrowDown', 'ArrowDown'],
		['ArrowDown', 'ArrowDown'],
	]);
	await waitFor(
		'document.querySelector(".vo-panel[data-panel-id=\\"3\\"]")?.dataset.mode',
		(v) => v === 'deskbar',
		'deskbar mode'
	);
	assert.equal(await fieldValue('Mode'), '2');
	await selectField('Panel position', [['l', 'KeyL', 'l']]);
	await waitFor(
		'document.querySelector(".vo-panel[data-panel-id=\\"3\\"]")?.dataset.edge',
		(v) => v === 'left',
		'left edge'
	);
	panel1 = await panelState(3);
	assert.equal(panel1.values.mode, 2);
	assert.match(panel1.values.position, /^p=7;/);
	assert.equal(panel1.rect.x, 0);
	// size 48 and the 1px border on the right (panel_window_screen_update_borders)
	assert.equal(panel1.rect.width, 49);
	assert.deepEqual(await workarea(), [27, 0, 0, 49]);
	console.log('PASS Display tab sets Deskbar mode and the left edge; struts reserve 49px (size 48 and the border) on the left');
	await screenshot('preferences-display.png');

	// Items tab "+" opens Add New Items for panel 1: add Launcher and Workspace Switcher.
	await click('.vo-xfce-notebook-tab', 'Items');
	await click('.vo-xfce-panel-plugin-tool[title="Add a new item"]');
	await waitFor('!!document.querySelector(".vo-panel-dialog[data-dialog=add-items]")', Boolean, 'Add New Items');
	assert.equal(await evaluate('document.querySelector(".vo-panel-item-target")?.textContent'), 'Panel 3');
	await click('.vo-panel-dialog[data-dialog=add-items] input[type=search]');
	await send('Input.insertText', { text: 'launch' });
	await waitFor(
		'document.querySelectorAll(".vo-panel-dialog[data-dialog=add-items] .vo-panel-item-row").length',
		(v) => v === 1,
		'search'
	);
	await click('.vo-panel-dialog[data-dialog=add-items] .vo-panel-item-row[data-plugin-type=launcher]');
	await click('.vo-panel-dialog[data-dialog=add-items] button', 'Add');
	await waitFor(
		'document.querySelectorAll(".vo-panel[data-panel-id=\\"3\\"] .vo-launcher").length',
		(v) => v === 1,
		'launcher'
	);
	await click('.vo-panel-dialog[data-dialog=add-items] input[type=search]');
	for (let i = 0; i < 6; i++) await key('Backspace', 'Backspace');
	await send('Input.insertText', { text: 'workspace' });
	await waitFor(
		'document.querySelectorAll(".vo-panel-dialog[data-dialog=add-items] .vo-panel-item-row").length',
		(v) => v === 1,
		'search'
	);
	await clickAt(await center('.vo-panel-dialog[data-dialog=add-items] .vo-panel-item-row[data-plugin-type=pager]'));
	await screenshot('add-new-items.png');
	await click('.vo-panel-dialog[data-dialog=add-items] button', 'Add');
	await waitFor(
		'document.querySelectorAll(".vo-panel[data-panel-id=\\"3\\"] .vo-pager").length',
		(v) => v === 1,
		'pager'
	);
	await click('.vo-panel-dialog[data-dialog=add-items] button', 'Close');
	panel1 = await panelState(3);
	assert.deepEqual(panel1.plugins, ['launcher', 'pager']);
	assert.deepEqual(
		await evaluate('[...document.querySelectorAll(".vo-xfce-panel-plugin-item")].map(e=>e.dataset.pluginType)'),
		['launcher', 'pager']
	);
	console.log('PASS Add New Items dialog adds Launcher and Workspace Switcher to panel 3');
	await click('.vo-xfce-settings[data-page=panel] .vo-xfce-footer button', 'Close');

	// Launcher Properties: add the Text Editor menu item, then launch it from the panel.
	const launcher = await center('.vo-panel[data-panel-id="3"] .vo-launcher-button');
	await clickAt(launcher, 'right');
	await menuItem('Properties');
	await waitFor(
		'!!document.querySelector(".vo-panel-dialog[data-dialog=properties]")',
		Boolean,
		'launcher properties'
	);
	await click('.vo-panel-item-tool[title="Add one or more existing items to the launcher"]');
	await waitFor(
		'!!document.querySelector(".vo-panel-dialog[data-dialog=launcher-add]")',
		Boolean,
		'launcher item chooser'
	);
	await click('.vo-panel-dialog[data-dialog=launcher-add] input[type=search]');
	await send('Input.insertText', { text: 'Text Editor' });
	await pause(200);
	// launcher items are desktop file ids from the applications folder
	await click('.vo-panel-dialog[data-dialog=launcher-add] .vo-panel-item-row[data-item="vibeos-text-editor.desktop"]');
	await click('.vo-panel-dialog[data-dialog=launcher-add] button', 'Add');
	await waitFor(
		'document.querySelector(".vo-panel-dialog[data-dialog=properties] .vo-launcher-items [data-item]")?.dataset.item',
		(v) => v === 'vibeos-text-editor.desktop',
		'launcher item'
	);
	await click('.vo-panel-dialog[data-dialog=properties] button', 'Close');
	await clickAt(await center('.vo-panel[data-panel-id="3"] .vo-launcher-button'));
	await waitFor(
		'document.querySelectorAll(".vo-window[data-app-id=editor]:not([hidden])").length',
		(v) => v === 1,
		'editor from launcher'
	);
	console.log('PASS Launcher Properties adds an application item and the panel button launches it');

	// Workspace Switcher: its menu item opens Workspace Settings; use two workspaces.
	await clickAt(await center('.vo-panel[data-panel-id="3"] .vo-pager'), 'right');
	await menuItem('Workspace Settings...');
	await waitFor(
		'!!document.querySelector(".vo-panel-dialog[data-dialog=workspaces] input")',
		Boolean,
		'Workspaces dialog'
	);
	await click('.vo-panel-dialog[data-dialog=workspaces] input');
	await key('End', 'End');
	await key('Backspace', 'Backspace');
	await send('Input.insertText', { text: '2' });
	await key('Tab', 'Tab');
	await waitFor(
		'document.querySelectorAll(".vo-panel[data-panel-id=\\"3\\"] .vo-pager-workspace").length',
		(v) => v === 2,
		'two workspaces'
	);
	await click('.vo-panel-dialog[data-dialog=workspaces] button', 'Close');
	await clickAt(await center('.vo-panel[data-panel-id="3"] .vo-pager-workspace[data-workspace="1"]'));
	await waitFor(
		'document.querySelector(".vo-window[data-app-id=editor]")?.classList.contains("vo-workspace-hidden")',
		Boolean,
		'editor hidden on workspace 2'
	);
	await clickAt(await center('.vo-panel[data-panel-id="3"] .vo-pager-workspace[data-workspace="0"]'));
	await waitFor(
		'document.querySelector(".vo-window[data-app-id=editor]")?.classList.contains("vo-workspace-hidden")',
		(v) => v === false,
		'editor back on workspace 1'
	);
	console.log('PASS Workspace Switcher follows xfwm4 workspace_count and switches workspaces');

	// Drag the unlocked panel to the right edge and back with its handle.
	await dragHandle(3, { x: width - 20, y: height / 2 });
	await waitFor(
		'document.querySelector(".vo-panel[data-panel-id=\\"3\\"]")?.dataset.edge',
		(v) => v === 'right',
		'dragged right'
	);
	assert.deepEqual(await workarea(), [27, 49, 0, 0]);
	await dragHandle(3, { x: 20, y: height / 2 });
	await waitFor(
		'document.querySelector(".vo-panel[data-panel-id=\\"3\\"]")?.dataset.edge',
		(v) => v === 'left',
		'dragged left'
	);
	panel1 = await panelState(3);
	// SNAP_POSITION_W (5) or WC (7) when dropped near the vertical center.
	assert.match(panel1.values.position, /^p=[57];/);
	assert.deepEqual(await workarea(), [27, 0, 0, 49]);
	console.log('PASS dragging the panel handle snaps the panel to the right and left edges');

	// A maximized window fills the workarea left by both panels.
	const title = await center('.vo-window[data-app-id=editor] .vo-titlebar');
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: title.x - 60, y: title.y });
	await mouse('mousePressed', title.x - 60, title.y, 'left', 1);
	await mouse('mouseReleased', title.x - 60, title.y, 'left', 1);
	await mouse('mousePressed', title.x - 60, title.y, 'left', 2);
	await mouse('mouseReleased', title.x - 60, title.y, 'left', 2);
	const maximized = await waitFor(
		'(()=>{const w=document.querySelector(".vo-window.vo-maximized");return !!w;})()',
		Boolean,
		'maximized editor'
	);
	assert.ok(maximized);
	assert.deepEqual(await maximizedRect(), { x: 49, y: 27, width: width - 49, height: height - 27 });
	console.log('PASS maximized window avoids both panel struts: x=49 y=27 ' + (width - 49) + 'x' + (height - 27));
	await screenshot('deskbar-left-maximized.png');

	// Reload: the panel, its plugins and their properties come back from Xfconf.
	await send('Page.reload', { ignoreCache: true });
	await pause(400);
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'reloaded desktop');
	await waitFor(
		'document.querySelectorAll(".vo-panel[data-panel-id=\\"3\\"] > [data-plugin-type]").length',
		(v) => v === 2,
		'restored panel 3'
	);
	await evaluate('for(const b of document.querySelectorAll(".vo-window .vo-window-close"))b.click()');
	panel1 = await panelState(3);
	assert.deepEqual(panel1.ids, [1, 2, 3]);
	assert.equal(panel1.mode, 'deskbar');
	assert.equal(panel1.edge, 'left');
	assert.deepEqual(panel1.plugins, ['launcher', 'pager']);
	assert.equal(
		await evaluate('document.querySelectorAll(".vo-panel[data-panel-id=\\"3\\"] .vo-pager-workspace").length'),
		2
	);
	assert.equal(
		await evaluate(
			'document.querySelector(".vo-panel[data-panel-id=\\"3\\"] .vo-launcher-button")?.getAttribute("aria-label")'
		),
		'Text Editor'
	);
	assert.deepEqual(await workarea(), [27, 0, 0, 49]);
	await clickAt(await center('.vo-panel[data-panel-id="3"] .vo-launcher-button'));
	await waitFor(
		'document.querySelectorAll(".vo-window[data-app-id=editor]:not([hidden])").length',
		(v) => v === 1,
		'editor after reload'
	);
	await evaluate(
		'document.querySelector(".vo-window[data-app-id=editor]")?.querySelector(".vo-titlebar")?.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))'
	);
	await waitFor('!!document.querySelector(".vo-window.vo-maximized")', Boolean, 'maximized after reload');
	assert.deepEqual(await maximizedRect(), { x: 49, y: 27, width: width - 49, height: height - 27 });
	await evaluate('document.querySelector(".vo-window[data-app-id=editor] .vo-window-close")?.click()');
	console.log('PASS reload restores panel 3 (deskbar, left, Launcher item, two workspaces) and its strut');

	// Remove panel 3 from its own window menu > Panel Preferences > "-".
	const handle = await center('.vo-panel[data-panel-id="3"] > .vo-panel-move-handle');
	await clickAt(handle, 'right');
	assert.equal(
		await evaluate('document.querySelector(".vo-panel-popup .vo-panel-popup-header")?.textContent.trim()'),
		'Panel'
	);
	await menuItem('Panel Preferences...');
	await waitFor(
		'document.querySelector(".vo-xfce-panel-selector select")?.value',
		(v) => v === '3',
		'preferences for panel 3'
	);
	await click('.vo-xfce-panel-selector button[title="Remove the currently selected panel"]');
	await waitFor(
		'document.querySelector(".vo-panel-dialog[data-dialog=confirm] strong")?.textContent',
		(v) => v === 'Are you sure you want to remove panel 3?',
		'remove panel confirmation'
	);
	assert.equal(
		await evaluate('document.querySelector(".vo-panel-dialog[data-dialog=confirm] p")?.textContent'),
		'The panel and plugin configurations will be permanently removed'
	);
	await click('.vo-panel-dialog[data-dialog=confirm] button', 'Remove');
	await waitFor('document.querySelectorAll(".vo-panel:not([hidden])").length', (v) => v === 2, 'panel 3 removed');
	assert.equal(await evaluate('document.querySelector(".vo-xfce-panel-selector select")?.value'), '1');
	const final = await panelState(1);
	assert.deepEqual(final.ids, [1, 2]);
	assert.deepEqual(final.values, initial.values);
	assert.deepEqual(final.plugins, initial.plugins);
	assert.deepEqual(final.rect, initial.rect);
	assert.deepEqual(await workarea(), [27, 0, 0, 0]);
	const leftovers = await evaluate(
		'Object.keys(JSON.parse(localStorage.getItem(' +
			JSON.stringify(storageKey) +
			') ?? "{}").values?.["xfce4-panel"] ?? {}).filter(k=>k.startsWith("/panels/panel-3")||/^\\/plugins\\/plugin-(19|[2-9]\\d|\\d{3,})\\b/.test(k))'
	);
	assert.deepEqual(leftovers, []);
	console.log(
		'PASS removing panel 3 deletes its panel and plugin keys; panel-1 values, plugins and geometry unchanged'
	);
	await screenshot('panel1-restored.png');
	assert.deepEqual(errors, [], 'Browser exceptions during the multi-panel smoke');
	console.log('Multi-panel smoke passed');
} finally {
	if (socket?.readyState === WebSocket.OPEN && saved !== undefined) {
		try {
			const restore = (name, value) =>
				value === null
					? 'localStorage.removeItem(' + JSON.stringify(name) + ');'
					: 'localStorage.setItem(' + JSON.stringify(name) + ',' + JSON.stringify(value) + ');';
			await evaluate(restore(storageKey, saved.xfconf) + restore(legacyKey, saved.legacy));
			console.log('RESTORED prior panel configuration');
		} catch (error) {
			console.error('Could not restore panel configuration', error.message);
			process.exitCode = 1;
		}
	}
	if (socket) socket.close();
	if (tab) await fetch(endpoint + '/json/close/' + tab.id).catch(() => {});
}
