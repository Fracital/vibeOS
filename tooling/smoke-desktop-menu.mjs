// Chromium CDP smoke for desktop background and window list menus.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const endpoint = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
let page;
let socket;
let sequence = 0;
const pending = new Map();
const exceptions = [];
const send = (method, params = {}) =>
	new Promise((resolve, reject) => {
		const id = ++sequence;
		const timer = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP timeout: ' + method));
		}, 25000);
		pending.set(id, {
			resolve: (value) => {
				clearTimeout(timer);
				resolve(value);
			},
			reject: (error) => {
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
	for (let attempt = 0; attempt < 100; attempt++) {
		const value = await evaluate(expression);
		if (predicate(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 80));
	}
	throw Error('Timed out: ' + label);
};
const summary = () =>
	evaluate(`({
	root: !document.querySelector('.vo-desktop-root-menu')?.hidden,
	windows: !document.querySelector('.vo-desktop-window-menu')?.hidden,
	rootItems: [...document.querySelectorAll('.vo-desktop-root-menu button')].map(x => x.textContent),
	windowItems: [...document.querySelectorAll('.vo-desktop-window-menu button')].map(x => x.getAttribute('aria-label') || x.textContent),
	windowCount: document.querySelectorAll('.vo-window').length,
	position: (() => {const el = document.querySelector('.vo-desktop-popup:not([hidden])');return el ? {left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom} : null;})()
})`);
try {
	const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'CDP disposable tab unavailable');
	page = await response.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text);
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		message.error ? request.reject(Error(JSON.stringify(message.error))) : request.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 750, deviceScaleFactor: 1, mobile: false });
	await send('Page.navigate', { url: origin });
	await waitFor('document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'desktop boot');
	const openRoot = async (x, y) =>
		evaluate(
			`document.querySelector('#vibeos-root').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:${x},clientY:${y},button:2}));true`
		);
	await openRoot(300, 300);
	let state = await summary();
	assert.equal(state.root, true, 'Right-click background must show root menu');
	assert.equal(
		await evaluate('document.querySelectorAll(".vo-desktop-root-menu, .vo-desktop-window-menu").length'),
		2,
		'Desktop menus must be singletons'
	);
	for (const label of [
		'Applications',
		'Open Terminal',
		'Desktop Settings',
		'Appearance',
		'Panel Settings',
		'Refresh',
	])
		assert.ok(
			state.rootItems.some((item) => item.includes(label)),
			'Missing desktop action: ' + label
		);
	const fsReady = await evaluate(
		`globalThis.crossOriginIsolated && typeof navigator.storage?.getDirectory === 'function'`
	);
	if (fsReady) {
		const names = ['smoke-folder-' + process.pid, 'smoke-file-' + process.pid + '.txt'];
		for (const [index, label] of ['Create Folder...', 'Create Empty File...'].entries()) {
			assert.ok(state.rootItems.includes(label), 'Missing persistent filesystem action: ' + label);
			const fileName = names[index];
			await evaluate(
				`window.__desktopSmokePrompt = window.prompt; window.prompt = () => ${JSON.stringify(fileName)}; true`
			);
			await evaluate(
				`([...document.querySelectorAll('.vo-desktop-root-menu button')].find(button => button.textContent === ${JSON.stringify(label)})).click();true`
			);
			const target = '/home/user/Desktop/' + fileName;
			try {
				await waitFor(
					`(async()=> (await (await import('/src/dom/kernel.ts')).getKernel()).fs.exists(${JSON.stringify(target)}))()`,
					Boolean,
					'guest filesystem ' + label
				);
			} finally {
				await evaluate(
					`(async()=>{const fs=(await (await import('/src/dom/kernel.ts')).getKernel()).fs;if(await fs.exists(${JSON.stringify(target)}))await fs.rm(${JSON.stringify(target)});window.prompt=window.__desktopSmokePrompt;return true;})()`
				);
			}
			await openRoot(300, 300);
			state = await summary();
		}
	}
	await evaluate(`document.querySelector('.vo-desktop-root-menu button').click();true`);
	assert.equal(
		await evaluate('document.querySelector(".vo-application-menu").hidden'),
		true,
		'Desktop Applications must not open panel launcher'
	);
	assert.ok(await evaluate("!!document.querySelector('.vo-desktop-app-submenu')"), 'Applications submenu missing');
	const getSubmenu = () =>
		evaluate(
			"([...document.querySelectorAll('.vo-desktop-app-submenu')].map(menu => ({name:menu.getAttribute('aria-label'),items:[...menu.querySelectorAll(':scope > button')].map(button => button.textContent),rect:(()=>{const r=menu.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};})()})))"
		);
	let subs = await getSubmenu();
	assert.ok(
		subs[0].items.some((item) => item.includes('System')),
		'System category missing from desktop Applications submenu'
	);
	await evaluate(
		`([...document.querySelectorAll('.vo-desktop-app-submenu > button')].find(button => button.querySelector('.vo-desktop-popup-caption')?.textContent === 'System')).click();true`
	);
	subs = await getSubmenu();
	assert.equal(subs.length, 2, 'System should open nested submenu');
	assert.ok(
		subs[1].items.some((item) => item.includes('File Manager')),
		'Real File Manager launcher missing'
	);
	await evaluate(
		`document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));true`
	);
	assert.equal((await getSubmenu()).length, 1, 'ArrowLeft should close only the current category level');
	await evaluate(
		`document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));true`
	);
	assert.equal((await getSubmenu()).length, 2, 'ArrowRight should reopen focused System category');
	await evaluate(
		`document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}));true`
	);
	assert.ok(
		await evaluate('document.activeElement?.closest(".vo-desktop-app-submenu") !== null'),
		'ArrowUp/Down must keep focus inside submenu'
	);
	await evaluate(
		`([...document.querySelectorAll('.vo-desktop-app-submenu')].at(-1).querySelectorAll('button').values().find(button => button.textContent.trim() === 'File Manager')).click();true`
	);
	await waitFor(
		'document.querySelectorAll(".vo-window[data-app-id=file-manager]").length',
		(v) => v > 0,
		'File Manager from desktop Applications'
	);
	assert.equal((await getSubmenu()).length, 0, 'Selecting an app must dismiss all nested submenus');
	assert.equal((await summary()).root, false, 'Selecting an app must dismiss root menu');
	assert.equal(
		await evaluate('document.querySelector(".vo-application-menu").hidden'),
		true,
		'Panel launcher must remain closed'
	);
	await evaluate(
		`[...document.querySelectorAll('.vo-window')].filter(win => win.getAttribute('aria-label')?.includes('File Manager')).forEach(win => win.querySelector('.vo-window-close')?.click());true`
	);
	await openRoot(1080, 730);
	state = await summary();
	assert.equal(state.root, true);
	assert.ok(state.position.right <= 1100 && state.position.bottom <= 750, 'Root menu must fit viewport');
	await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
	assert.equal((await summary()).root, false, 'Escape must dismiss root menu');
	await evaluate(
		`document.querySelector('#vibeos-root').focus();document.querySelector('#vibeos-root').dispatchEvent(new KeyboardEvent('keydown',{key:'ContextMenu',bubbles:true,cancelable:true}));true`
	);
	assert.equal((await summary()).root, true, 'Keyboard context menu must open');
	await evaluate(
		`document.querySelector('.vo-desktop-root-menu button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true`
	);
	assert.equal((await summary()).root, false, 'Escape on menu item must dismiss');
	await evaluate(
		`document.querySelector('#vibeos-root').dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));true`
	);
	assert.equal((await summary()).root, true, 'Shift+F10 must open desktop context menu');
	await openRoot(250, 250);
	await evaluate(
		`([...document.querySelectorAll('.vo-desktop-root-menu button')].find(button => button.textContent === 'Desktop Settings')).click();true`
	);
	await waitFor('document.querySelectorAll(".vo-window").length', (v) => v >= 1, 'desktop settings window');
	await evaluate(
		`document.querySelector('.vo-window').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));true`
	);
	assert.equal((await summary()).root, false, 'Window context menu must not open desktop menu');
	await evaluate(
		`document.querySelector('.vo-window').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,cancelable:true,button:1}));true`
	);
	assert.equal((await summary()).windows, false, 'Middle-click on app must not open desktop window list');
	const existing = await summary();
	await evaluate(
		`document.querySelector('#vibeos-root').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,cancelable:true,button:1,clientX:400,clientY:380}));true`
	);
	state = await summary();
	assert.equal(state.windows, true, 'Middle-click background must open window list');
	assert.ok(
		state.windowItems.some((item) => item.includes('Close ')),
		'Window list must provide close actions'
	);
	assert.ok(
		state.windowItems.some((item) => item.includes('Minimize ')),
		'Window list must provide minimize actions'
	);
	await evaluate(`document.querySelector('.vo-desktop-window-menu .vo-desktop-window-focus').click();true`);
	assert.equal((await summary()).windows, false, 'Focusing window must close list');
	await evaluate(
		`document.querySelector('#vibeos-root').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,cancelable:true,button:1,clientX:300,clientY:300}));true`
	);
	await evaluate(`document.querySelector('.vo-desktop-window-menu [aria-label^="Minimize "]').click();true`);
	assert.ok(
		await evaluate('!!document.querySelector(".vo-window[hidden]")'),
		'Window list minimize must affect window'
	);
	await evaluate(
		`document.querySelector('#vibeos-root').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,cancelable:true,button:1,clientX:300,clientY:300}));true`
	);
	await evaluate(`document.querySelector('.vo-desktop-window-menu .vo-desktop-window-focus').click();true`);
	assert.equal(
		await evaluate('!!document.querySelector(".vo-window[hidden]")'),
		false,
		'Selecting minimized window must restore it'
	);
	await evaluate(
		`document.querySelector('#vibeos-root').dispatchEvent(new MouseEvent('auxclick',{bubbles:true,cancelable:true,button:1,clientX:300,clientY:300}));true`
	);
	await evaluate(`document.querySelector('.vo-desktop-window-menu [aria-label^="Close "]').click();true`);
	assert.equal((await summary()).windowCount, existing.windowCount - 1, 'Window list close must remove window');
	await openRoot(240, 240);
	await evaluate(
		`document.querySelector('.vo-panel').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1}));true`
	);
	assert.equal((await summary()).root, false, 'Outside pointer must dismiss desktop menu');
	await evaluate(
		`document.querySelector('.vo-panel').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));true`
	);
	assert.equal((await summary()).root, false, 'Panel context menu must not open desktop root menu');
	await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 600, deviceScaleFactor: 1, mobile: false });
	await openRoot(410, 585);
	state = await summary();
	assert.ok(state.position.right <= 420 && state.position.bottom <= 600, 'Narrow viewport menu must fit');
	await evaluate(`document.querySelector('.vo-desktop-root-menu button').click();true`);
	await evaluate(
		`([...document.querySelectorAll('.vo-desktop-app-submenu > button')].find(button => button.querySelector('.vo-desktop-popup-caption')?.textContent === 'System')).click();true`
	);
	subs = await getSubmenu();
	assert.equal(subs.length, 2, 'Narrow submenu recursion must work');
	for (const submenu of subs)
		assert.ok(
			submenu.rect.left >= 0 && submenu.rect.right <= 420 && submenu.rect.top >= 0 && submenu.rect.bottom <= 600,
			'Nested submenu must fit narrow viewport'
		);
	await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
	assert.equal((await getSubmenu()).length, 0, 'Escape must dismiss nested submenu tree');
	assert.deepEqual(exceptions, [], 'Browser runtime exceptions');
	console.log(
		'DESKTOP_MENU_SUMMARY',
		JSON.stringify({
			wide: true,
			narrow: true,
			rootActions: state.rootItems.length,
			nestedApplications: true,
			realFileManager: true,
			windowFocus: true,
			minimize: true,
			restore: true,
			close: true,
			outsideDismiss: true,
			keyboardMenu: true,
			exceptions: exceptions.length,
		})
	);
} finally {
	if (socket) socket.close();
	if (page) await fetch(endpoint + '/json/close/' + page.id).catch(() => {});
}
