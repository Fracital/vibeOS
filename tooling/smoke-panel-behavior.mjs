// Real Chromium checks for Xfconf-backed panel length, thickness and auto-hide,
// on panel-1, the top panel of upstream's default layout. Its window is the
// row size plus the 1px border panel_window_screen_update_borders () draws on
// the side away from the screen edge.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pending = new Map();
let socket;
let page;
let serial = 0;
let prepared = false;
const exceptions = [];

const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++serial;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('Chromium command timed out: ' + method));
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
	const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
	if (reply.exceptionDetails)
		throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
	return reply.result.value;
};
const until = async (expression, predicate, label) => {
	let last;
	for (let i = 0; i < 100; i++) {
		last = await evaluate(expression);
		if (predicate(last)) return last;
		await sleep(80);
	}
	throw Error('Timed out waiting for ' + label + ': ' + JSON.stringify(last));
};
const panelState = () =>
	evaluate(
		'(()=>{const root=document.querySelector("#vibeos-root"),panel=root.querySelector(".vo-panel[data-panel-id=\\"1\\"]");' +
			'const box=panel.getBoundingClientRect(),style=getComputedStyle(panel);' +
			'return {mode:root.dataset.xfcePanelAutohide,position:root.dataset.xfcePanelPosition,' +
			'width:box.width,height:box.height,translationY:new DOMMatrixReadOnly(style.transform).m42,' +
			'menu:!root.querySelector(".vo-application-menu").hidden,focus:panel.contains(document.activeElement)};})()'
	);
// Panel windows store upstream values: the "p=SNAP;x=X;y=Y" position string
// (9 top centre, 10 bottom centre) and the numeric autohide-behavior enum.
const upstreamValues = {
	position: { top: 'p=9;x=0;y=0', bottom: 'p=10;x=0;y=0' },
	'autohide-behavior': { never: 0, intelligently: 1, always: 2 },
};
const setPanel = async (name, value) => {
	value = upstreamValues[name]?.[value] ?? value;
	await evaluate(
		'(()=>{window.__panelBehaviorConf.setProperty("xfce4-panel",' +
			JSON.stringify('/panels/panel-1/' + name) +
			',' +
			JSON.stringify(value) +
			');document.activeElement instanceof HTMLElement&&document.activeElement.blur();})()'
	);
	await sleep(230);
};
const movePointer = async (x, y) => {
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
	await sleep(230);
};
const approximately = (value, expected, description, tolerance = 3) =>
	assert.ok(Math.abs(value - expected) <= tolerance, description + ', expected ' + expected + ', received ' + value);

try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.equal(response.ok, true, 'Chromium debug endpoint unavailable');
	page = await response.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown')
			exceptions.push(
				message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text
			);
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		message.error ? request.reject(Error(JSON.stringify(message.error))) : request.resolve(message.result);
	});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', {
		width: 1300,
		height: 830,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await send('Page.navigate', { url: origin });
	await until(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop initialized'
	);
	await evaluate(
		'(async()=>{const module=await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/xfconf.ts"))??"/src/dom/xfconf.ts");' +
			'window.__panelBehaviorConf=module.xfconf;' +
			'window.__panelBehaviorOriginalStorage=localStorage.getItem(module.xfconfStorageKey);' +
			'const keys=["position","size","length","autohide-behavior"];' +
			'window.__panelBehaviorOriginals=Object.fromEntries(keys.map(key=>' +
			'[key,module.xfconf.getProperty("xfce4-panel","/panels/panel-1/"+key)]));' +
			'return true;})()'
	);
	prepared = true;
	await movePointer(420, 610);
	await setPanel('position', 'top');
	await setPanel('size', 26);
	await setPanel('length', 100);
	await setPanel('autohide-behavior', 'never');
	let observed = await panelState();
	approximately(observed.width, 1300, 'Default panel width');
	approximately(observed.height, 27, 'Default panel height (26 and the border)', 0);
	approximately(observed.translationY, 0, 'Never auto-hide should show full panel');
	console.log('PASS Never mode shows the original full-width top panel');

	// The panel's Xfconf length and row size are live geometry, not inactive controls.
	await setPanel('length', 70);
	await setPanel('size', 38);
	observed = await panelState();
	approximately(observed.width, 910, 'Length 70% should resize the real panel');
	approximately(observed.height, 39, 'Row size 38px (and the border) should change live thickness', 0);
	console.log('PASS live Xfconf panel length 70% and row size 38px');
	await setPanel('length', 100);
	await setPanel('size', 26);

	// Exercise the live Settings > System > File Manager window, not a fake fixture.
	assert.ok(
		await evaluate(
			'(()=>{document.querySelector(".vo-applications")?.click();' +
				'const system=[...document.querySelectorAll(".vo-menu-item")].find(item=>' +
				'item.getAttribute("aria-haspopup")==="menu"&&item.textContent?.startsWith("System"));' +
				'system?.click();return !!system;})()'
		)
	);
	assert.ok(
		await evaluate(
			'(()=>{const item=[...document.querySelectorAll(".vo-menu-item")].find(item=>' +
				'item.textContent?.trim()==="File Manager");item?.click();return !!item;})()'
		)
	);
	await until(
		'document.querySelectorAll(".vo-window[data-app-id=file-manager]:not([hidden])").length',
		(value) => value === 1,
		'actual File Manager window'
	);
	await setPanel('autohide-behavior', 'intelligently');
	await movePointer(420, 610);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Intelligent mode must not hide for an ordinary window');
	console.log('PASS intelligent auto-hide keeps panel visible alongside an ordinary active window');

	await evaluate('document.querySelector(".vo-window[data-app-id=file-manager]").style.top="0px"');
	await until(
		'document.querySelector("#vibeos-root").dataset.xfcePanelOccluded',
		(value) => value === 'true',
		'panel overlap from an ordinary window'
	);
	await movePointer(420, 610);
	observed = await panelState();
	assert.ok(
		observed.translationY <= -18,
		'An ordinary overlapping window should hide the panel intelligently: ' + JSON.stringify(observed)
	);
	await evaluate('document.querySelector(".vo-window[data-app-id=file-manager]").style.top="90px"');
	await until(
		'document.querySelector("#vibeos-root").dataset.xfcePanelOccluded',
		(value) => value === 'false',
		'moving the ordinary window away from the panel'
	);
	await movePointer(420, 610);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Panel should reappear after ordinary window no longer overlaps');
	console.log('PASS intelligent hide tracks ordinary overlapping windows and restores after window movement');

	// A short centered panel must not hide for a window that touches the
	// same screen edge but occupies an entirely different horizontal span.
	await setPanel('length', 50);
	await evaluate(
		'(()=>{const win=document.querySelector(".vo-window[data-app-id=file-manager]");' +
			'win.style.left="0px";win.style.width="300px";win.style.top="0px";})()'
	);
	await until(
		'document.querySelector("#vibeos-root").dataset.xfcePanelOccluded',
		(value) => value === 'false',
		'no horizontal overlap with a half-width panel'
	);
	await movePointer(420, 610);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Disjoint panel and window must not trigger intelligent hide');
	await evaluate('document.querySelector(".vo-window[data-app-id=file-manager]").style.left="500px"');
	await until(
		'document.querySelector("#vibeos-root").dataset.xfcePanelOccluded',
		(value) => value === 'true',
		'window moved horizontally onto half-width panel'
	);
	await movePointer(420, 610);
	observed = await panelState();
	assert.ok(observed.translationY <= -18, 'Horizontal overlap should hide the half-width panel');
	await evaluate(
		'(()=>{const win=document.querySelector(".vo-window[data-app-id=file-manager]");' +
			'win.style.top="90px";win.style.left="240px";win.style.width="820px";})()'
	);
	await setPanel('length', 100);
	console.log('PASS intelligent hide respects horizontal window overlap for a centered shorter panel');

	await evaluate('document.querySelector(".vo-window[data-app-id=file-manager] .vo-window-maximize").click()');
	await until(
		'!!document.querySelector(".vo-window[data-app-id=file-manager].vo-maximized:not([hidden])")',
		Boolean,
		'maximized File Manager window'
	);
	let workarea = await evaluate(
		'(()=>{const rect=document.querySelector(".vo-window[data-app-id=file-manager]").getBoundingClientRect();' +
			'return {top:rect.top,height:rect.height};})()'
	);
	approximately(workarea.top, 0, 'Auto-hidden panel should not reserve the maximized top edge');
	approximately(workarea.height, 830, 'Maximized window should use full height with auto-hide');
	await movePointer(420, 610);
	observed = await panelState();
	assert.ok(
		observed.translationY <= -18,
		'Intelligent mode should hide for a maximized window: ' + JSON.stringify(observed)
	);
	console.log('PASS intelligent auto-hide triggers for a real maximized window');
	await setPanel('autohide-behavior', 'never');
	workarea = await evaluate(
		'(()=>{const rect=document.querySelector(".vo-window[data-app-id=file-manager]").getBoundingClientRect();' +
			'return {top:rect.top,height:rect.height};})()'
	);
	approximately(workarea.top, 27, 'Never mode reserves panel thickness for maximized windows', 0);
	approximately(workarea.height, 803, 'Never mode constrains maximized height beneath the panel', 0);
	await setPanel('autohide-behavior', 'intelligently');
	console.log('PASS maximized window workarea follows auto-hide settings without wasting screen space');

	await movePointer(650, 2);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Pointer on edge should reveal hidden panel');
	console.log('PASS entering the thin reveal strip expands an intelligently hidden top panel');
	await movePointer(420, 610);
	await evaluate('document.querySelector(".vo-window[data-app-id=file-manager] .vo-window-minimize").click()');
	await sleep(230);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Minimizing the maximized window should restore the panel');
	console.log('PASS minimizing a maximized window restores the intelligently hidden panel');

	await setPanel('autohide-behavior', 'always');
	await movePointer(420, 610);
	observed = await panelState();
	assert.ok(observed.translationY <= -18, 'Always mode must hide without maximized windows');
	await evaluate('document.querySelector(".vo-applications").focus()');
	await sleep(230);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Focused panel must stay visible for keyboard access');
	await evaluate('document.querySelector(".vo-applications").click()');
	await movePointer(420, 610);
	observed = await panelState();
	assert.equal(observed.menu, true);
	approximately(observed.translationY, 0, 'Open application menu should hold panel visible');
	console.log('PASS Always mode hides but remains visible for keyboard focus and open application menus');
	await evaluate('(()=>{document.querySelector(".vo-applications").click();document.activeElement?.blur?.();})()');
	await setPanel('position', 'bottom');
	await movePointer(420, 610);
	observed = await panelState();
	assert.equal(observed.position, 'bottom');
	assert.ok(observed.translationY >= 18, 'Bottom panel should hide downward: ' + JSON.stringify(observed));
	// beside panel-2, the dock centered on the same edge
	await movePointer(100, 829);
	observed = await panelState();
	approximately(observed.translationY, 0, 'Bottom reveal strip should expand upward');
	console.log('PASS bottom panel auto-hide and edge reveal follow the selected screen edge');
	assert.deepEqual(exceptions, []);
	console.log('XFCE panel behavior smoke passed');
} finally {
	if (prepared && socket?.readyState === WebSocket.OPEN) {
		try {
			await evaluate(
				'(()=>{for(const [key,value] of Object.entries(window.__panelBehaviorOriginals))' +
					'window.__panelBehaviorConf.setProperty("xfce4-panel","/panels/panel-1/"+key,value);' +
					'const storageKey="vibeos.xfconf.v1";' +
					'if(window.__panelBehaviorOriginalStorage===null)localStorage.removeItem(storageKey);' +
					'else localStorage.setItem(storageKey,window.__panelBehaviorOriginalStorage);' +
					'document.querySelector(".vo-window[data-app-id=file-manager] .vo-window-close")?.click();return true;})()'
			);
			console.log('RESTORED XFCE panel settings and closed the disposable File Manager');
		} catch (error) {
			console.error('Could not restore panel settings:', error);
			process.exitCode = 1;
		}
	}
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}
