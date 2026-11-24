// Appearance smoke: switches the GTK theme (xfce4-appearance-settings Style tab) and the xfwm4 theme
// (xfwm4-settings Style tab) with trusted CDP input, checks that already open windows change their
// title bar images, colors and application colors, that the choice survives a reload, and that the
// vibeOS Default look comes back unchanged. All touched profile keys are restored afterwards.
// Set VIBEOS_APPEARANCE_SHOTS to a directory to save Default, Arc and Arc-Dark screenshots.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const endpoint = `http://127.0.0.1:${port}`;
const shots = process.env.VIBEOS_APPEARANCE_SHOTS ?? '';
const keys = ['vibeos.xfconf.v1', 'vibeos.xfconf.v0', 'vibeos.docklike.pinned.v1', 'vibeos.docklike.order.v1'];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browserErrors = [];
// Top level navigations: the initial load and the two planned reloads. More means the dev server
// reloaded the page (another edit under src/), which closes the test windows.
let navigations = 0;
const plannedNavigations = 3;
const failures = [];
let page;
let socket;

const connect = async () => {
	const created = await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' });
	assert.ok(created.ok, 'Chromium CDP tab creation failed');
	page = await created.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	let id = 0;
	const pending = new Map();
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const next = ++id;
			const timer = setTimeout(() => {
				pending.delete(next);
				reject(Error('CDP timeout: ' + method));
			}, 30000);
			pending.set(next, { resolve, reject, timer });
			socket.send(JSON.stringify({ id: next, method, params }));
		});
	socket.addEventListener('message', (event) => {
		const message = JSON.parse(event.data);
		if (message.method === 'Runtime.exceptionThrown')
			browserErrors.push(
				message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text
			);
		if (message.method === 'Page.frameNavigated' && !message.params.frame.parentId) navigations++;
		if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error')
			browserErrors.push(message.params.entry.text);
		if (!message.id) return;
		const entry = pending.get(message.id);
		if (!entry) return;
		pending.delete(message.id);
		clearTimeout(entry.timer);
		if (message.error) entry.reject(Error(JSON.stringify(message.error)));
		else entry.resolve(message.result);
	});
	const evaluate = async (expression) => {
		const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (result.exceptionDetails)
			throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
		return result.result.value;
	};
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Log.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
	await send('Page.navigate', { url: origin });
	return { evaluate, send };
};
const run = (target, body) => target.evaluate(`(() => {${body}})()`);
const waitFor = async (target, expression, check, label, timeout = 10000) => {
	const limit = Date.now() + timeout;
	let latest;
	while (Date.now() < limit) {
		latest = await target.evaluate(expression);
		if (check(latest)) return latest;
		await pause(120);
	}
	throw Error(`Timeout ${label}: ${JSON.stringify(latest)}`);
};
const check = async (name, body) => {
	try {
		await body();
		console.log('PASS', name);
	} catch (error) {
		failures.push(name + ': ' + error.message);
		console.error('FAIL', name, error.message);
	}
};
const conf = (target, channel, path) =>
	target.evaluate(
		`(async()=>{const m=await import('/src/dom/xfconf.ts');const store=new m.XfconfStore();const value=store.getProperty(${JSON.stringify(channel)},${JSON.stringify(path)});store.dispose();return value;})()`
	);

// Trusted input: real mouse and keyboard events through the CDP Input domain.
const center = async (target, selector) => {
	// The center when it is visible, otherwise the first uncovered point of a 9 by 3 sample grid.
	const point = await run(
		target,
		`const node=document.querySelector(${JSON.stringify(selector)});if(!node)return null;node.scrollIntoView({block:'nearest',inline:'nearest'});const box=node.getBoundingClientRect();if(!box.width||!box.height)return null;const inside=(x,y)=>{const hit=document.elementFromPoint(x,y);if(!hit||!node.contains(hit))return false;return node.matches('button')||!hit.closest('button,.vo-title-icon');};const points=[[0.5,0.5]];for(const fy of [0.5,0.25,0.75])for(const fx of [0.1,0.2,0.3,0.4,0.6,0.7,0.8,0.9])points.push([fx,fy]);for(const [fx,fy] of points){const x=box.left+box.width*fx,y=box.top+box.height*fy;if(inside(x,y))return {x,y,hit:true};}return {x:0,y:0,hit:false};`
	);
	assert.ok(point, 'Missing or invisible element ' + selector);
	assert.ok(point.hit, 'Element is fully covered ' + selector);
	return point;
};
const move = (target, x, y) => target.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
const press = (target, x, y) =>
	target.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
const release = (target, x, y) =>
	target.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
const click = async (target, selector) => {
	const { x, y } = await center(target, selector);
	await move(target, x, y);
	await press(target, x, y);
	await release(target, x, y);
	await pause(60);
};
const key = async (target, name, code, modifiers = 0) => {
	const keyCode = name.length === 1 ? name.toUpperCase().charCodeAt(0) : { Home: 36, End: 35, Tab: 9 }[name] ?? 0;
	await target.send('Input.dispatchKeyEvent', {
		type: 'rawKeyDown',
		key: name,
		code,
		modifiers,
		windowsVirtualKeyCode: keyCode,
	});
	await target.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, modifiers, windowsVirtualKeyCode: keyCode });
	await pause(60);
};
const screenshot = async (target, name) => {
	if (!shots) return;
	mkdirSync(shots, { recursive: true });
	await pause(250);
	const shot = await target.send('Page.captureScreenshot', { format: 'png' });
	const file = join(shots, name);
	writeFileSync(file, Buffer.from(shot.data, 'base64'));
	console.log('SHOT', file);
};

// Computed decoration and application colors of one window.
const snapshot = (target, selector) =>
	run(
		target,
		`const win=document.querySelector(${JSON.stringify(selector)});if(!win)return null;const css=(node,prop)=>node?getComputedStyle(node)[prop]:null;const bar=win.querySelector(':scope > .vo-titlebar');const title=win.querySelector('.vo-window-title');const close=win.querySelector('.vo-window-close');const part=win.querySelector('.vo-xfwm-title .vo-xfwm-title-3');const left=win.querySelector(':scope > .vo-xfwm-left');const content=win.querySelector(':scope > .vo-window-content');const app=content?.firstElementChild;const box=win.getBoundingClientRect();const desktop=document.querySelector('.vo-windows')?.getBoundingClientRect();return {engine:document.querySelector('#vibeos-root')?.dataset.xfwmEngine,theme:document.querySelector('#vibeos-root')?.dataset.xfwmTheme,palette:document.documentElement.dataset.gtkPalette??null,active:win.classList.contains('vo-active'),barHeight:bar?.offsetHeight,barBackground:css(bar,'backgroundColor')+' '+css(bar,'backgroundImage'),titleColor:css(title,'color'),titleFont:css(title,'fontSize'),closeImage:css(close,'backgroundImage'),closeWidth:close?.offsetWidth,partImage:css(part,'backgroundImage'),leftImage:css(left,'backgroundImage'),leftDisplay:css(left,'display'),contentBackground:css(content,'backgroundColor'),appBackground:css(app,'backgroundColor'),appColor:css(app,'color'),box:{left:box.left,top:box.top,right:box.right,bottom:box.bottom},desktop:desktop?{left:desktop.left,top:desktop.top,right:desktop.right,bottom:desktop.bottom}:null};`
	);
const editor = '.vo-window[data-app-id="editor"]';
const browser = '.vo-window[aria-label*="vibeBrowser"]';
const settingsWindow = '.vo-window:has(.vo-xfce-settings)';
const insideDesktop = (state, label) => {
	assert.ok(state?.desktop, label + ' has no desktop bounds');
	assert.ok(
		state.box.left >= state.desktop.left - 1 &&
			state.box.top >= state.desktop.top - 1 &&
			state.box.right <= state.desktop.right + 1 &&
			state.box.bottom <= state.desktop.bottom + 1,
		label + ' falls outside the desktop: ' + JSON.stringify(state)
	);
};

const openSettings = async (target) => {
	if (await target.evaluate('!!document.querySelector(".vo-xfce-settings")')) return;
	await click(target, '.vo-panel .vo-applications');
	await waitFor(
		target,
		`[...document.querySelectorAll('.vo-menu-item')].some(el=>el.getAttribute('aria-haspopup')==='menu'&&el.textContent?.startsWith('Settings'))`,
		Boolean,
		'applications menu'
	);
	await run(
		target,
		`const row=[...document.querySelectorAll('.vo-menu-item')].find(el=>el.getAttribute('aria-haspopup')==='menu'&&el.textContent?.startsWith('Settings'));row.dataset.smokeTarget='settings-submenu';return true;`
	);
	await click(target, '[data-smoke-target="settings-submenu"]');
	await waitFor(
		target,
		`[...document.querySelectorAll('.vo-menu-item')].some(el=>el.textContent?.trim()==='Settings Manager'&&el.getBoundingClientRect().width>0)`,
		Boolean,
		'Settings submenu'
	);
	await run(
		target,
		`const row=[...document.querySelectorAll('.vo-menu-item')].find(el=>el.textContent?.trim()==='Settings Manager'&&el.getBoundingClientRect().width>0);row.dataset.smokeTarget='settings-manager';return true;`
	);
	await click(target, '[data-smoke-target="settings-manager"]');
	await waitFor(target, 'document.querySelector(".vo-xfce-settings")?.dataset.page', (v) => v === 'manager', 'Settings Manager');
};
const section = async (target, id) => {
	await openSettings(target);
	// Raise the Settings Manager above the test windows with its panel button before using it.
	if (!(await target.evaluate(`document.querySelector(${JSON.stringify(settingsWindow)})?.classList.contains('vo-active')`))) {
		await click(target, '.vo-tasklist-button[data-app-id="xfce-settings"]');
		await waitFor(
			target,
			`document.querySelector(${JSON.stringify(settingsWindow)})?.classList.contains('vo-active')`,
			Boolean,
			'Settings Manager raised'
		);
	}
	const current = await target.evaluate('document.querySelector(".vo-xfce-settings")?.dataset.page');
	if (current === id) return;
	if (current !== 'manager') {
		await click(target, '.vo-xfce-settings .vo-xfce-back');
		await waitFor(target, 'document.querySelector(".vo-xfce-settings")?.dataset.page', (v) => v === 'manager', 'manager page');
	}
	await click(target, `.vo-xfce-settings .vo-xfce-tile[data-setting="${id}"]`);
	await waitFor(target, 'document.querySelector(".vo-xfce-settings")?.dataset.page', (v) => v === id, id + ' page');
};
const gtkRow = (name) => `.vo-xfce-appearance .vo-xfce-style-page .vo-xfce-theme-row[data-theme="${name}"]`;
const xfwmRow = (name) => `.vo-xfwm-style-page .vo-xfce-theme-row[data-theme="${name}"]`;
const chooseGtk = async (target, name) => {
	await section(target, 'appearance');
	await click(target, gtkRow(name));
	await waitFor(target, 'document.documentElement.dataset.gtkTheme', (v) => v === name, 'GTK theme ' + name);
	assert.equal(await conf(target, 'xsettings', '/Net/ThemeName'), name);
};
const chooseXfwm = async (target, name) => {
	await section(target, 'window-manager');
	await click(target, xfwmRow(name));
	await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === name, 'xfwm4 theme ' + name);
	assert.equal(await conf(target, 'xfwm4', '/general/theme'), name);
};
const launch = async (target, app, selector) => {
	if (await target.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
	// by the app id of its applications folder entry (vibeos-open APP-ID)
	assert.equal(await target.evaluate(`window.vibeosApps.open(${JSON.stringify({ browser: 'browser', editor: 'text-editor' }[app])})`), true);
	await waitFor(target, `!!document.querySelector(${JSON.stringify(selector)})`, Boolean, app + ' window');
};
const waitImages = (target, selector, pattern, label) =>
	waitFor(
		target,
		`(() => {const win=document.querySelector(${JSON.stringify(selector)});const part=win?.querySelector('.vo-xfwm-title .vo-xfwm-title-3');const close=win?.querySelector('.vo-window-close');return part&&close?getComputedStyle(part).backgroundImage+' '+getComputedStyle(close).backgroundImage:'';})()`,
		(value) => pattern.test(value),
		label
	);

let original;
let target;
try {
	target = await connect();
	await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'desktop boot', 20000);
	original = await target.evaluate(`Object.fromEntries(${JSON.stringify(keys)}.map(key=>[key,localStorage.getItem(key)]))`);
	await target.evaluate(`for(const key of ${JSON.stringify(keys)})localStorage.removeItem(key)`);
	await target.send('Page.reload', { ignoreCache: true });
	await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'clean boot', 20000);
	await waitFor(target, '!!document.querySelector(".vo-panel .vo-applications")', Boolean, 'panel');
	await target.evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');

	let baseline;
	let baselineBrowser;
	await check('Default theme baseline on open editor and browser windows', async () => {
		await launch(target, 'browser', browser);
		await launch(target, 'editor', editor);
		await click(target, `${editor} > .vo-titlebar`);
		baseline = await snapshot(target, editor);
		baselineBrowser = await run(
			target,
			`const button=document.querySelector(${JSON.stringify(browser)} + ' .vibe-browser-tabstrip .vo-window-close');const box=button?.getBoundingClientRect();return button?{image:getComputedStyle(button).backgroundImage,width:box.width,height:box.height,count:button.parentElement.querySelectorAll('button:not([hidden])').length}:null;`
		);
		assert.equal(baseline.engine, 'css');
		assert.equal(baseline.theme, 'Default');
		assert.equal(baseline.palette, null, 'vibeOS Classic must not install a GTK palette');
		assert.equal(baseline.titleFont, '14px', 'Default title font must stay 14px');
		assert.equal(baseline.partImage, null, 'Default theme must not draw xfwm4 part images');
		assert.ok(baselineBrowser, 'Browser tab strip close button missing');
		insideDesktop(baseline, 'Default editor');
		await screenshot(target, 'default.png');
	});

	await check('Appearance Style list switches the GTK theme to Arc-Dark on open windows', async () => {
		await chooseGtk(target, 'Arc-Dark');
		await waitFor(target, 'document.documentElement.dataset.gtkPalette', (v) => v === 'dark', 'dark palette');
		await screenshot(target, 'arc-dark-appearance-dialog.png');
		const state = await snapshot(target, editor);
		assert.notEqual(state.contentBackground, baseline.contentBackground, 'Editor content color did not follow the GTK theme');
		assert.equal(state.contentBackground, 'rgb(56, 60, 74)', 'Arc-Dark bg_color (#383c4a) not applied');
		assert.equal(state.theme, 'Default', 'Sync is off upstream by default; xfwm4 theme must not change');
	});

	await check('xfwm4-settings Theme list switches open windows to Arc-Dark pixmaps', async () => {
		await chooseXfwm(target, 'Arc-Dark');
		await waitImages(target, editor, /xfwm4\/dark\/title-\d-inactive\.png.*close-inactive\.png/, 'Arc-Dark inactive images');
		await screenshot(target, 'arc-dark-xfwm4-dialog.png');
		const state = await snapshot(target, editor);
		assert.equal(state.engine, 'pixmap');
		assert.equal(state.barHeight, 28, 'Arc title height is 28px (title-1 height)');
		assert.equal(state.closeWidth, 28, 'Arc close button is 28px wide');
		assert.equal(state.titleColor, 'rgb(128, 135, 145)', 'Arc-Dark inactive_text_color #808791');
		assert.match(state.leftImage, /xfwm4\/dark\/left-inactive\.png/);
		assert.notEqual(state.titleColor, baseline.titleColor);
		insideDesktop(state, 'Arc-Dark editor');
		const browserButton = await run(
			target,
			`const button=document.querySelector(${JSON.stringify(browser)} + ' .vibe-browser-tabstrip .vo-window-close');const box=button.getBoundingClientRect();return {image:getComputedStyle(button).backgroundImage,width:box.width,height:box.height,count:button.parentElement.querySelectorAll('button:not([hidden])').length};`
		);
		assert.match(browserButton.image, /xfwm4\/dark\/close-/, 'Browser tab strip buttons must use the theme images');
		assert.equal(browserButton.width, baselineBrowser.width, 'Browser tab strip button width changed');
		assert.equal(browserButton.height, baselineBrowser.height, 'Browser tab strip button height changed');
	});

	await check('Arc-Dark button states: active, prelight, pressed and inactive', async () => {
		await click(target, `${editor} > .vo-titlebar`);
		await waitImages(target, editor, /title-\d-active\.png.*close-active\.png/, 'active images');
		assert.equal((await snapshot(target, editor)).titleColor, 'rgb(175, 184, 197)', 'Arc-Dark active_text_color #afb8c5');
		const { x, y } = await center(target, `${editor} .vo-window-close`);
		await move(target, x, y);
		await waitFor(
			target,
			`getComputedStyle(document.querySelector(${JSON.stringify(editor)} + ' .vo-window-close')).backgroundImage`,
			(v) => /close-prelight\.png/.test(v),
			'prelight image'
		);
		await press(target, x, y);
		await waitFor(
			target,
			`getComputedStyle(document.querySelector(${JSON.stringify(editor)} + ' .vo-window-close')).backgroundImage`,
			(v) => /close-pressed\.png/.test(v),
			'pressed image'
		);
		// Leave the button before releasing so the press does not close the window (GTK button semantics).
		await move(target, x, y + 120);
		await release(target, x, y + 120);
		assert.ok(await target.evaluate(`!!document.querySelector(${JSON.stringify(editor)})`), 'Editor closed by the press test');
	});

	await check('Arc-Dark maximized state crops frame_border_top and hides the borders', async () => {
		await click(target, `${editor} .vo-window-maximize`);
		await waitFor(target, `document.querySelector(${JSON.stringify(editor)}).classList.contains('vo-maximized')`, Boolean, 'maximize');
		await pause(150);
		const state = await snapshot(target, editor);
		assert.equal(state.barHeight, 24, 'Maximized Arc title is 28px minus frame_border_top 4px');
		assert.equal(state.leftDisplay, 'none', 'Maximized windows draw no side borders');
		assert.match(
			await target.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(editor)} + ' .vo-window-maximize')).backgroundImage`),
			/maximize-toggled-active\.png|maximize-active\.png/
		);
		insideDesktop(state, 'Maximized Arc-Dark editor');
		await screenshot(target, 'arc-dark-maximized.png');
		await click(target, `${editor} .vo-window-maximize`);
		await waitFor(target, `!document.querySelector(${JSON.stringify(editor)}).classList.contains('vo-maximized')`, Boolean, 'restore');
		await screenshot(target, 'arc-dark.png');
	});

	await check('Set matching Xfwm4 theme switch and keyboard selection switch to Arc', async () => {
		await section(target, 'appearance');
		await click(target, '.vo-xfce-appearance .vo-xfce-switch');
		assert.equal(await conf(target, 'xsettings', '/Xfce/SyncThemes'), true);
		await click(target, gtkRow('Arc'));
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === 'Arc', 'synced xfwm4 theme');
		assert.equal(await conf(target, 'xfwm4', '/general/theme'), 'Arc');
		await waitFor(target, 'document.documentElement.dataset.gtkPalette', (v) => v === 'light', 'light palette');
		await waitImages(target, editor, /xfwm4\/light\/title-\d-inactive\.png.*close-inactive\.png/, 'Arc light images');
		const state = await snapshot(target, editor);
		assert.equal(state.titleColor, 'rgb(151, 157, 172)', 'Arc inactive_text_color #979dac');
		assert.equal(state.contentBackground, 'rgb(245, 246, 247)', 'Arc bg_color #f5f6f7');
		// Keyboard: Alt+M (The_me) focuses the xfwm4 theme list, End and Home move the selection.
		await section(target, 'window-manager');
		await key(target, 'm', 'KeyM', 1);
		assert.ok(
			await target.evaluate('document.activeElement?.matches(".vo-xfwm-style-page .vo-xfce-theme-list")'),
			'Alt+M did not focus the Theme list'
		);
		await key(target, 'End', 'End');
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === 'Light', 'End key');
		await key(target, 'Home', 'Home');
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === 'Default', 'Home key');
		await click(target, xfwmRow('Arc'));
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === 'Arc', 'Arc again');
		await screenshot(target, 'arc-xfwm4-dialog.png');
		await click(target, `${editor} > .vo-titlebar`);
		await waitImages(target, editor, /xfwm4\/light\/title-\d-active\.png.*close-active\.png/, 'Arc active images');
		insideDesktop(await snapshot(target, editor), 'Arc editor');
		await screenshot(target, 'arc.png');
	});

	await check('GTK and xfwm4 themes survive a reload', async () => {
		await target.send('Page.reload', { ignoreCache: true });
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.booted', (v) => v === 'true', 'reload boot', 20000);
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === 'Arc', 'persisted xfwm4 theme');
		assert.equal(await target.evaluate('document.documentElement.dataset.gtkTheme'), 'Arc');
		assert.equal(await target.evaluate('document.documentElement.dataset.gtkPalette'), 'light');
		await target.evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		await launch(target, 'editor', editor);
		await waitImages(target, editor, /xfwm4\/light\/title-\d-(in)?active\.png/, 'Arc images after reload');
		insideDesktop(await snapshot(target, editor), 'Reloaded Arc editor');
	});

	await check('Restoring the defaults through the dialogs brings back the vibeOS Default look', async () => {
		await section(target, 'appearance');
		await click(target, '.vo-xfce-appearance .vo-xfce-switch');
		assert.equal(await conf(target, 'xsettings', '/Xfce/SyncThemes'), false);
		await waitFor(target, 'document.querySelector("#vibeos-root")?.dataset.xfwmTheme', (v) => v === 'Default', 'sync off restores Default');
		await click(target, gtkRow('vibeOS Classic'));
		await waitFor(target, 'document.documentElement.dataset.gtkPalette ?? null', (v) => v === null, 'palette removed');
		await screenshot(target, 'default-appearance-dialog.png');
		await click(target, `${editor} > .vo-titlebar`);
		await pause(150);
		const state = await snapshot(target, editor);
		assert.ok(state, 'Editor window missing: ' + JSON.stringify(await target.evaluate('[...document.querySelectorAll(".vo-window")].map(w=>w.getAttribute("aria-label"))')));
		for (const field of ['engine', 'theme', 'palette', 'barHeight', 'barBackground', 'titleColor', 'titleFont', 'closeImage', 'closeWidth', 'partImage', 'contentBackground', 'appBackground', 'appColor'])
			assert.deepEqual(state[field], baseline[field], 'Default look changed after restoring: ' + field);
		await screenshot(target, 'default-restored.png');
	});

	await pause(200);
	if (navigations > plannedNavigations)
		console.error(`NOTE the page navigated ${navigations - plannedNavigations} extra time(s), a dev server reload`);
	assert.deepEqual(browserErrors, [], 'Browser console errors');
	assert.deepEqual(failures, [], 'Appearance smoke failures');
	console.log('Appearance smoke passed');
} finally {
	if (original && target) {
		try {
			await target.evaluate(
				`(() => {const original=${JSON.stringify(original)};for(const [key,value] of Object.entries(original)){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}return true;})()`
			);
			console.log('RESTORED profile storage keys:', keys.join(', '));
		} catch (error) {
			console.error('WARNING could not restore profile storage:', error.message);
		}
	}
	if (socket) socket.close();
	if (page) await fetch(`${endpoint}/json/close/${page.id}`).catch(() => {});
}
