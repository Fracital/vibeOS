// Live Settings Manager integration test against an existing Chromium CDP endpoint.
// The test stores and restores all touched profile keys, even after an assertion fails.
import assert from 'node:assert/strict';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const endpoint = `http://127.0.0.1:${port}`;
const keys = [
	'vibeos.xfconf.v1',
	'vibeos.xfconf.v0',
	'vibeos.wallpaper',
	'vibeos.mouse.settings',
	'vibeos.docklike.pinned.v1',
	'vibeos.docklike.order.v1',
];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pages = [];
const opened = [];
const browserErrors = [];
const failures = [];

const connect = async () => {
	const created = await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' });
	assert.ok(created.ok, 'Chromium CDP tab creation failed');
	const page = await created.json();
	pages.push(page);
	const socket = new WebSocket(page.webSocketDebuggerUrl);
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
	opened.push({ socket, evaluate, send });
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Log.enable');
	await send('Page.navigate', { url: origin });
	return { evaluate, send };
};
const run = (page, body) => page.evaluate(`(() => {${body}})()`);
const waitFor = async (page, expression, check, label, timeout = 10000) => {
	const limit = Date.now() + timeout;
	let latest;
	while (Date.now() < limit) {
		latest = await page.evaluate(expression);
		if (check(latest)) return latest;
		await pause(120);
	}
	throw Error(`Timeout ${label}: ${JSON.stringify(latest)}`);
};
const action = (page, body) =>
	run(page, `const result=(() => {${body}})();if(!result)throw Error('UI action unavailable');return true;`);
const section = async (page, id) => {
	await action(
		page,
		`const root=document.querySelector('.vo-xfce-settings');if(!root)return false;if(root.dataset.page!=='manager')root.querySelector('.vo-xfce-back')?.click();const tile=root.querySelector('.vo-xfce-tile[data-setting=${JSON.stringify(id)}]');tile?.click();return !!tile;`
	);
	if (id !== 'mouse')
		await waitFor(
			page,
			'document.querySelector(".vo-xfce-settings")?.dataset.page',
			(value) => value === id,
			id + ' settings page'
		);
};
const notebook = async (page, titles, initial) => {
	const before = await run(
		page,
		`const root=document.querySelector('.vo-xfce-settings .vo-xfce-notebook');if(!root)throw Error('Missing notebook');return {titles:[...root.querySelectorAll('[role=tab]')].map(el=>el.textContent.trim()),selected:[...root.querySelectorAll('[role=tab]')].find(el=>el.getAttribute('aria-selected')==='true')?.textContent.trim()};`
	);
	assert.deepEqual(before.titles, titles, 'Notebook page names or order differ from XFCE settings');
	assert.equal(before.selected, initial, 'Wrong default notebook page');
	for (const title of titles) {
		const result = await run(
			page,
			`const root=document.querySelector('.vo-xfce-settings .vo-xfce-notebook');const tab=[...root.querySelectorAll('[role=tab]')].find(el=>el.textContent.trim()===${JSON.stringify(title)});if(!tab)throw Error('Tab missing');tab.click();return {selected:[...root.querySelectorAll('[role=tab]')].filter(el=>el.getAttribute('aria-selected')==='true').map(el=>el.textContent.trim()),visible:[...root.querySelector('.vo-xfce-notebook-panels').children].filter(el=>!el.hidden).map(el=>el.querySelector('h3')?.textContent.trim()||el.textContent.trim().slice(0,40)),hidden:[...root.querySelector('.vo-xfce-notebook-panels').children].filter(el=>el.hidden).length};`
		);
		assert.deepEqual(result.selected, [title], `Notebook selection broken for ${title}`);
		assert.equal(result.visible.length, 1, `Notebook shows multiple panels for ${title}`);
		assert.equal(result.hidden, titles.length - 1, `Notebook does not hide inactive ${title} panels`);
	}
	const arrow = await run(
		page,
		`const root=document.querySelector('.vo-xfce-settings .vo-xfce-notebook');const tabs=[...root.querySelectorAll('[role=tab]')];tabs[0].focus();tabs[0].dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',bubbles:true,cancelable:true}));return {selected:tabs.find(el=>el.getAttribute('aria-selected')==='true')?.textContent.trim(),focused:document.activeElement?.textContent?.trim()};`
	);
	assert.equal(arrow.selected, titles[1], `ArrowRight failed to switch notebook to ${titles[1]}`);
	assert.equal(arrow.focused, titles[1], `ArrowRight failed to move keyboard focus to ${titles[1]}`);
};
const chooseTab = (page, title) =>
	action(
		page,
		`const tab=[...document.querySelectorAll('.vo-xfce-settings .vo-xfce-notebook-tab')].find(el=>el.textContent.trim()===${JSON.stringify(title)});tab?.click();return !!tab;`
	);
const dockItems = (page) =>
	page.evaluate(
		`({items:[...document.querySelectorAll('.vo-docklike-item')].map(node=>({id:node.dataset.appId,pinned:node.classList.contains('vo-pinned'),running:node.classList.contains('vo-running')})),settings:[...document.querySelectorAll('.vo-xfce-panel-item')].map(node=>({id:node.dataset.appId,running:node.querySelector('.vo-xfce-panel-item-name small')?.textContent,pinned:node.querySelector('.vo-xfce-panel-pin input')?.checked}))})`
	);
const updateField = async (page, title, value, kind = 'change') => {
	return run(
		page,
		`const row=[...document.querySelectorAll('.vo-xfce-settings .vo-xfce-field')].find(el=>el.querySelector('.vo-xfce-field-caption strong')?.textContent===${JSON.stringify(title)});if(!row)throw Error('Missing field '+${JSON.stringify(title)});const input=row.querySelector('select,input');if(!input)throw Error('Missing input '+${JSON.stringify(title)});input.value=${JSON.stringify(String(value))};input.dispatchEvent(new Event(${JSON.stringify(kind)},{bubbles:true}));return {value:input.value,kind:input.tagName};`
	);
};
const conf = (page, channel, path) =>
	page.evaluate(
		`(async()=>{const m=await import('/src/dom/xfconf.ts');const store=new m.XfconfStore();const value=store.getProperty(${JSON.stringify(channel)},${JSON.stringify(path)});store.dispose();return value;})()`
	);
const key = async (page, name, code, modifiers = 0) => {
	await page.send('Input.dispatchKeyEvent', {
		type: 'keyDown',
		key: name,
		code,
		modifiers,
		windowsVirtualKeyCode: name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0,
	});
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, modifiers });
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
let first;
let original;
try {
	first = await connect();
	await waitFor(
		first,
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop boot'
	);
	original = await first.evaluate(
		`Object.fromEntries(${JSON.stringify(keys)}.map(key=>[key,localStorage.getItem(key)]))`
	);
	// Keep the baseline deterministic without touching the user's existing profile.
	await first.evaluate(`for(const key of ${JSON.stringify(keys)})localStorage.removeItem(key)`);
	await first.send('Page.reload', { ignoreCache: true });
	await waitFor(
		first,
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'clean desktop reboot'
	);
	await waitFor(first, '!!document.querySelector(".vo-panel .vo-applications")', Boolean, 'desktop panel rendered');
	await first.evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await check('Settings Manager launch through Applications menu', async () => {
		await action(
			first,
			`const launcher=document.querySelector('.vo-applications');launcher?.click();return !!launcher;`
		);
		await action(
			first,
			`const row=[...document.querySelectorAll('.vo-menu-item')].find(element=>element.getAttribute('aria-haspopup')==='menu' && element.textContent?.startsWith('Settings'));row?.click();return !!row;`
		);
		await action(
			first,
			`const row=[...document.querySelectorAll('.vo-menu-item')].find(element=>element.textContent?.trim()==='Settings Manager');row?.click();return !!row;`
		);
		await waitFor(
			first,
			'document.querySelector(".vo-xfce-settings")?.dataset.page',
			(value) => value === 'manager',
			'Settings Manager window'
		);
		assert.ok(
			(
				await first.evaluate('[...document.querySelectorAll(".vo-xfce-tile")].map(item=>item.dataset.setting)')
			).includes('appearance')
		);
	});
	await check('Appearance GTK notebook Style, Icons, Fonts, Settings tabs', async () => {
		await section(first, 'appearance');
		await notebook(first, ['Style', 'Icons', 'Fonts', 'Settings'], 'Style');
		await chooseTab(first, 'Icons');
		assert.ok(
			(
				await first.evaluate(
					'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
				)
			).includes('Tango')
		);
		await chooseTab(first, 'Fonts');
		assert.ok(
			(
				await first.evaluate(
					'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
				)
			).includes('Default Font')
		);
		await chooseTab(first, 'Settings');
		assert.ok(
			(
				await first.evaluate(
					'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
				)
			).includes('Menus and Buttons')
		);
		await chooseTab(first, 'Style');
	});
	await check('Appearance theme applies to desktop root immediately', async () => {
		await section(first, 'appearance');
		// xfce4-appearance-settings applies a GTK theme on row activation (activate-on-single-click).
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-appearance .vo-xfce-theme-row[data-theme="Greybird"]');row?.click();return !!row;`
		);
		assert.equal(await conf(first, 'xsettings', '/Net/ThemeName'), 'Greybird');
		await waitFor(
			first,
			'document.querySelector("#vibeos-root")?.dataset.xfceTheme',
			(value) => value === 'Greybird',
			'live theme dataset'
		);
	});
	await check('Window manager title alignment is live', async () => {
		await section(first, 'window-manager');
		await updateField(first, 'Title alignment', 'center');
		assert.equal(await conf(first, 'xfwm4', '/general/title_alignment'), 'center');
		await waitFor(
			first,
			'document.querySelector("#vibeos-root")?.dataset.xfceTitleAlignment',
			(value) => value === 'center',
			'title alignment dataset'
		);
	});
	await check('Panel GTK notebook Display, Appearance, Items, Applications Menu, Directory Menu tabs', async () => {
		await section(first, 'panel');
		await notebook(first, ['Display', 'Appearance', 'Items', 'Applications Menu', 'Directory Menu'], 'Display');
		await chooseTab(first, 'Items');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/Docklike panel/i
		);
		await chooseTab(first, 'Appearance');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/Background style/i
		);
		await chooseTab(first, 'Directory Menu');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/Base directory/i
		);
	});
	await check('Panel TOP/BOTTOM and size update layout', async () => {
		await section(first, 'panel');
		await updateField(first, 'Panel position', 'bottom');
		await waitFor(
			first,
			'document.querySelector("#vibeos-root")?.dataset.xfcePanelPosition',
			(value) => value === 'bottom',
			'bottom panel'
		);
		await updateField(first, 'Row size', '42', 'input');
		assert.equal(await conf(first, 'xfce4-panel', '/panels/panel-1/size'), 42);
		assert.equal(
			await first.evaluate('document.querySelector("#vibeos-root")?.style.getPropertyValue("--vo-panel-height")'),
			'42px'
		);
		await updateField(first, 'Panel position', 'top');
		await waitFor(
			first,
			'document.querySelector("#vibeos-root")?.dataset.xfcePanelPosition',
			(value) => value === 'top',
			'top panel'
		);
	});
	await check('Keyboard GTK notebook Behavior, Application Shortcuts, Layout tabs', async () => {
		await section(first, 'keyboard');
		await notebook(first, ['Behavior', 'Application Shortcuts', 'Layout'], 'Application Shortcuts');
		await chooseTab(first, 'Behavior');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/managed by the host system and browser/i
		);
		assert.equal(
			await first.evaluate(
				'!!document.querySelector(".vo-xfce-notebook-panels > :not([hidden]) input, .vo-xfce-notebook-panels > :not([hidden]) select")'
			),
			false,
			'Browser must not expose fake native repeat controls'
		);
		await chooseTab(first, 'Layout');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/operating system|cannot change the active hardware layout/i
		);
		await chooseTab(first, 'Application Shortcuts');
	});
	await check('Host-only display and keyboard controls are clearly labelled, not fake toggles', async () => {
		await section(first, 'display');
		const display = await run(
			first,
			`return {description:document.querySelector('.vo-xfce-page-content')?.textContent ?? '',controls:[...document.querySelectorAll('.vo-xfce-page-content input,.vo-xfce-page-content select')]};`
		);
		assert.match(display.description, /cannot change the host display resolution or refresh rate/i);
		assert.equal(
			display.controls.length,
			0,
			'Host display resolution should be informational, not an enabled fake control'
		);
		await section(first, 'keyboard');
		await chooseTab(first, 'Behavior');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/host system and browser/i
		);
	});
	await check('Desktop wallpaper picker persists and applies', async () => {
		await section(first, 'desktop');
		await action(
			first,
			`const item=[...document.querySelectorAll('.vo-xfce-wallpaper')].find(el=>el.textContent?.includes('Wave'));item?.click();return !!item;`
		);
		assert.equal(
			await conf(first, 'xfdesktop', '/backdrop/screen0/monitor0/workspace0/last-image'),
			'wallpapers/b.png'
		);
		assert.equal(await first.evaluate('localStorage.getItem("vibeos.wallpaper")'), 'wallpapers/b.png');
	});
	await check('Settings Editor lists channels and property values', async () => {
		await section(first, 'editor');
		const result = await run(
			first,
			`return {buttons:[...document.querySelectorAll('.vo-xfce-editor-channels button')].map(el=>el.textContent?.trim()),rows:document.querySelectorAll('.vo-xfce-editor-properties tr').length};`
		);
		assert.ok(result.buttons.includes('xsettings'));
		assert.ok(result.buttons.includes('xfwm4'));
		assert.ok(result.rows > 2);
	});
	await check('About vibeOS notebook System, About, Components, Credits, License tabs', async () => {
		await section(first, 'about');
		await notebook(first, ['System', 'About', 'Components', 'Credits', 'License'], 'About');
		await chooseTab(first, 'System');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/Browser:|Platform:/
		);
		await chooseTab(first, 'Components');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/window manager|terminal/i
		);
		await chooseTab(first, 'Credits');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/Xfce project/i
		);
		await chooseTab(first, 'License');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/upstream licenses/i
		);
	});
	await check('Keyboard binding conflict is refused and reset works', async () => {
		await section(first, 'keyboard');
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-shortcut-table tr[data-action="/commands/launch-browser"]');row?.click();return !!row;`
		);
		await action(
			first,
			`const edit=[...document.querySelectorAll('.vo-xfce-shortcut-actions button')].find(el=>el.textContent==='Edit');edit?.click();return !!edit;`
		);
		await action(
			first,
			`const overlay=document.querySelector('.vo-xfce-shortcut-capture');if(!overlay)return false;overlay.dispatchEvent(new KeyboardEvent('keydown',{key:'t',ctrlKey:true,altKey:true,bubbles:true,cancelable:true}));return true;`
		);
		assert.match(
			await first.evaluate('document.querySelector(".vo-xfce-shortcut-error")?.textContent ?? ""'),
			/already assigned|conflict/i
		);
		assert.equal(await conf(first, 'xfce4-keyboard-shortcuts', '/commands/launch-browser'), 'Ctrl+Alt+B');
		await action(
			first,
			`const cancel=[...document.querySelectorAll('.vo-xfce-shortcut-capture button')].find(el=>el.textContent==='Cancel');cancel?.click();return !!cancel;`
		);
		await action(
			first,
			`const clear=[...document.querySelectorAll('.vo-xfce-shortcut-actions button')].find(el=>el.textContent==='Clear');clear?.click();return !!clear;`
		);
		assert.equal(await conf(first, 'xfce4-keyboard-shortcuts', '/commands/launch-browser'), '');
		await first.evaluate('window.__xfceOriginalConfirm=window.confirm;window.confirm=()=>true;');
		try {
			await action(
				first,
				`const button=[...document.querySelectorAll('.vo-xfce-shortcut-actions button')].find(el=>el.textContent==='Reset to Defaults');button?.click();return !!button;`
			);
			assert.equal(await conf(first, 'xfce4-keyboard-shortcuts', '/commands/launch-browser'), 'Ctrl+Alt+B');
		} finally {
			await first.evaluate('window.confirm=window.__xfceOriginalConfirm;delete window.__xfceOriginalConfirm;');
		}
	});
	await check('Ctrl+Alt+T launches a live terminal', async () => {
		await section(first, 'keyboard');
		await action(
			first,
			`const root=document.querySelector('.vo-xfce-settings');root?.closest('.vo-window')?.querySelector('.vo-window-titlebar')?.click();return !!root;`
		);
		const before = await first.evaluate('document.querySelectorAll(".vo-terminal").length');
		await key(first, 't', 'KeyT', 3);
		await waitFor(
			first,
			'document.querySelectorAll(".vo-terminal").length',
			(value) => value > before,
			'live Ctrl+Alt+T shortcut',
			20000
		);
		await waitFor(first, '!!document.querySelector(".vo-terminal-tab")', Boolean, 'kernel PTY tab', 30000);
	});
	await check('Mouse speed and cursor size synchronize Xfconf', async () => {
		await section(first, 'mouse');
		await waitFor(
			first,
			'document.querySelectorAll(".vo-mouse-speed input[type=range]").length',
			(value) => value === 2,
			'mouse settings controls'
		);
		const values = await run(
			first,
			`const sliders=[...document.querySelectorAll('.vo-mouse-speed input[type=range]')];sliders[0].value='135';sliders[0].dispatchEvent(new Event('input',{bubbles:true}));sliders[1].value='44';sliders[1].dispatchEvent(new Event('input',{bubbles:true}));return JSON.parse(localStorage.getItem('vibeos.mouse.settings'));`
		);
		assert.equal(values.speed, 1.35);
		assert.equal(values.size, 44);
		assert.equal(await conf(first, 'xsettings', '/Mouse/Speed'), 1.35);
		assert.equal(await conf(first, 'xsettings', '/Gtk/CursorThemeSize'), 44);
	});
	await check('Second browser tab loads persisted settings', async () => {
		const second = await connect();
		await waitFor(
			second,
			'document.querySelector("#vibeos-root")?.dataset.booted',
			(value) => value === 'true',
			'second desktop boot'
		);
		assert.equal(await second.evaluate('document.querySelector("#vibeos-root")?.dataset.xfceTheme'), 'Greybird');
		assert.equal(await second.evaluate('document.querySelector("#vibeos-root")?.dataset.xfcePanelPosition'), 'top');
		assert.equal(await conf(second, 'xfce4-panel', '/panels/panel-1/size'), 42);
		assert.equal(
			await conf(second, 'xfdesktop', '/backdrop/screen0/monitor0/workspace0/last-image'),
			'wallpapers/b.png'
		);
	});
	await check('Narrow 480px viewport keeps GTK settings inside desktop and notebook usable', async () => {
		await first.send('Emulation.setDeviceMetricsOverride', {
			width: 480,
			height: 640,
			deviceScaleFactor: 1,
			mobile: false,
		});
		await pause(200);
		await first.evaluate('window.dispatchEvent(new Event("resize"))');
		await section(first, 'appearance');
		const metrics = await run(
			first,
			`const root=document.querySelector('.vo-xfce-settings');const win=root.closest('.vo-window');const body=root.querySelector('.vo-xfce-body');const tabs=root.querySelector('.vo-xfce-notebook-tabs');const bounds=win.getBoundingClientRect();return {inner:window.innerWidth,win:{left:bounds.left,top:bounds.top,right:bounds.right,bottom:bounds.bottom,width:bounds.width},body:{width:body.clientWidth,scrollWidth:body.scrollWidth},tabs:{width:tabs.clientWidth,scrollWidth:tabs.scrollWidth}};`
		);
		assert.equal(metrics.inner, 480);
		assert.ok(
			metrics.win.left >= -1 && metrics.win.right <= 481,
			`Settings window falls off narrow viewport: ${JSON.stringify(metrics)}`
		);
		assert.ok(
			metrics.win.top >= -1 && metrics.win.bottom <= 641,
			`Settings window exceeds narrow viewport height: ${JSON.stringify(metrics)}`
		);
		assert.ok(metrics.body.width > 0 && metrics.tabs.width > 0, 'Settings content disappeared at narrow width');
		assert.ok(
			metrics.body.scrollWidth <= metrics.body.width + 2,
			`Settings body has unexpected horizontal overflow: ${JSON.stringify(metrics)}`
		);
		await notebook(first, ['Style', 'Icons', 'Fonts', 'Settings'], 'Style');
		await chooseTab(first, 'Settings');
		assert.match(
			await first.evaluate(
				'document.querySelector(".vo-xfce-notebook-panels > :not([hidden])")?.textContent ?? ""'
			),
			/Window Scaling/
		);
		await section(first, 'keyboard');
		await notebook(first, ['Behavior', 'Application Shortcuts', 'Layout'], 'Application Shortcuts');
		await section(first, 'about');
		await notebook(first, ['System', 'About', 'Components', 'Credits', 'License'], 'About');
		await first.send('Emulation.clearDeviceMetricsOverride');
	});
	// the dock item controls belong to the Docklike Taskbar, which upstream's
	// default layout does not have; add it to panel 1 as a user would
	await check('Docklike Taskbar added to panel 1 for the dock item controls', async () => {
		assert.equal(
			await first.evaluate(
				`(async()=>{const m=await import(performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/panelPlugins.ts'))??'/src/dom/panelPlugins.ts');return m.getPanelManager().addPlugin(1,'docklike',2)!==null;})()`
			),
			true
		);
		await waitFor(first, 'document.querySelectorAll(".vo-docklike-item").length', (value) => value >= 3, 'Docklike items');
	});
	await check('Panel Items controls pin, unpin, reorder and act on running dock groups', async () => {
		await section(first, 'panel');
		await chooseTab(first, 'Items');
		const initial = await dockItems(first);
		assert.ok(initial.items.length >= 3, 'Expected at least three dock launchers');
		assert.deepEqual(
			initial.settings.map((item) => item.id),
			initial.items.map((item) => item.id),
			'Panel Items list differs from live dock order'
		);
		const running = initial.settings.find((item) => item.id === 'shell' && item.running === 'Running');
		assert.ok(running, 'Ctrl+Alt+T shell should appear as a running Panel Items group');
		assert.equal(running.pinned, true, 'Running terminal launcher was unexpectedly unpinned');
		const shellWindows = await first.evaluate('document.querySelectorAll(".vo-terminal").length');
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-panel-item[data-app-id="shell"]');const input=row?.querySelector('.vo-xfce-panel-pin input');if(!input || input.disabled || !input.checked)return false;input.click();return true;`
		);
		let changed = await dockItems(first);
		assert.ok(
			changed.items.some((item) => item.id === 'shell' && item.running && !item.pinned),
			'Unpinning a running shell removed it or failed to update its dock state'
		);
		assert.ok(
			changed.settings.some((item) => item.id === 'shell' && item.running === 'Running' && !item.pinned),
			'Panel Items did not refresh running unpinned shell'
		);
		assert.ok(
			!JSON.parse(await first.evaluate('localStorage.getItem("vibeos.docklike.pinned.v1")')).includes('shell'),
			'Unpin did not persist'
		);
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-panel-item[data-app-id="shell"]');const input=row?.querySelector('.vo-xfce-panel-pin input');if(!input || input.disabled || input.checked)return false;input.click();return true;`
		);
		changed = await dockItems(first);
		assert.ok(
			changed.items.some((item) => item.id === 'shell' && item.pinned && item.running),
			'Re-pinning running shell did not update live dock'
		);
		assert.ok(
			JSON.parse(await first.evaluate('localStorage.getItem("vibeos.docklike.pinned.v1")')).includes('shell'),
			'Re-pin did not persist'
		);
		const before = changed.items.map((item) => item.id);
		const movable =
			changed.settings.find((item, index) => index < changed.settings.length - 1 && item.id === 'browser') ??
			changed.settings[0];
		const from = before.indexOf(movable.id);
		assert.ok(from >= 0 && from < before.length - 1, 'No movable dock item found');
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-panel-item[data-app-id=${JSON.stringify(movable.id)}]');const down=[...row?.querySelectorAll('.vo-xfce-panel-reorder')??[]].find(button=>button.textContent?.trim()==='↓');if(!down || down.disabled)return false;down.click();return true;`
		);
		changed = await dockItems(first);
		const expected = [...before];
		[expected[from], expected[from + 1]] = [expected[from + 1], expected[from]];
		assert.deepEqual(
			changed.items.map((item) => item.id),
			expected,
			'Move right did not change actual dock order'
		);
		assert.deepEqual(
			changed.settings.map((item) => item.id),
			expected,
			'Panel Items failed to update after reordering'
		);
		assert.deepEqual(
			JSON.parse(await first.evaluate('localStorage.getItem("vibeos.docklike.order.v1")')).slice(
				0,
				expected.length
			),
			expected,
			'Dock reordering did not persist'
		);
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-panel-item[data-app-id=${JSON.stringify(movable.id)}]');const up=[...row?.querySelectorAll('.vo-xfce-panel-reorder')??[]].find(button=>button.textContent?.trim()==='↑');if(!up || up.disabled)return false;up.click();return true;`
		);
		changed = await dockItems(first);
		assert.deepEqual(
			changed.items.map((item) => item.id),
			before,
			'Move left did not restore original dock order'
		);
		assert.deepEqual(
			changed.settings.map((item) => item.id),
			before,
			'Panel Items ordering did not restore'
		);
		assert.ok(changed.items.find((item) => item.id === 'shell')?.running, 'Running shell was lost during reorder');
		await action(
			first,
			`const button=document.querySelector('.vo-docklike-item[data-app-id="shell"]');button?.click();return !!button;`
		);
		assert.equal(
			await first.evaluate('document.querySelectorAll(".vo-terminal").length'),
			shellWindows,
			'Clicking running shell dock group launched a duplicate terminal'
		);
		assert.ok(
			await first.evaluate(
				'document.querySelector(".vo-docklike-item[data-app-id=shell]")?.classList.contains("vo-running")'
			),
			'Shell running state lost after clicking dock action'
		);
	});
	await check('Panel dock pinned state and reordered items survive browser reload', async () => {
		await section(first, 'panel');
		await chooseTab(first, 'Items');
		const before = await dockItems(first);
		const position = before.items.findIndex((item) => item.id === 'browser');
		const target = position >= 0 && position < before.items.length - 1 ? 'browser' : before.items[0]?.id;
		assert.ok(target, 'No dock item available to reorder for persistence test');
		await action(
			first,
			`const row=document.querySelector('.vo-xfce-panel-item[data-app-id=${JSON.stringify(target)}]');const down=[...row?.querySelectorAll('.vo-xfce-panel-reorder')??[]].find(button=>button.textContent?.trim()==='↓');if(!down || down.disabled)return false;down.click();return true;`
		);
		const ordered = (await dockItems(first)).items.map((item) => item.id);
		const persistedOrder = await first.evaluate('localStorage.getItem("vibeos.docklike.order.v1")');
		const persistedPinned = await first.evaluate('localStorage.getItem("vibeos.docklike.pinned.v1")');
		assert.ok(persistedOrder && persistedPinned, 'Dock persistence keys not written');
		await first.send('Page.reload', { ignoreCache: true });
		await waitFor(first, '!!document.querySelector(".vo-panel .vo-applications")', Boolean, 'dock reload boot');
		await waitFor(
			first,
			'document.querySelectorAll(".vo-docklike-item").length',
			(count) => count >= 6,
			'pinned dock launchers after reload'
		);
		const restored = (await dockItems(first)).items;
		assert.deepEqual(
			restored.filter((item) => ordered.includes(item.id)).map((item) => item.id),
			ordered.filter((id) => restored.some((item) => item.id === id)),
			'Dock order changed after reload'
		);
		assert.equal(
			await first.evaluate('localStorage.getItem("vibeos.docklike.order.v1")'),
			persistedOrder,
			'Dock order storage changed after reload'
		);
		assert.equal(
			await first.evaluate('localStorage.getItem("vibeos.docklike.pinned.v1")'),
			persistedPinned,
			'Dock pins changed after reload'
		);
		assert.ok(
			restored.some((item) => item.id === 'shell' && item.pinned),
			'Shell pin missing after reload'
		);
	});
	await pause(200);
	assert.deepEqual(browserErrors, [], 'Browser console errors');
	assert.deepEqual(failures, [], 'Settings Manager integration failures');
	console.log('XFCE Settings Manager smoke passed');
} finally {
	if (first) await first.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
	if (original && first) {
		try {
			await first.evaluate(
				`(() => {const original=${JSON.stringify(original)};for(const [key,value] of Object.entries(original)){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}return true;})()`
			);
			console.log('RESTORED profile storage keys:', keys.join(', '));
		} catch (error) {
			console.error('WARNING could not restore profile storage:', error.message);
		}
	}
	for (const connection of opened) connection.socket.close();
	for (const page of pages) await fetch(`${endpoint}/json/close/${page.id}`).catch(() => {});
}
