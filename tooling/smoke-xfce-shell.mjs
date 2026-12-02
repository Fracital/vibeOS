import {bidiTab} from './bidi-tab.mjs';
// Real Chromium verification of the native XFCE shell. The full build's
// first paint is the boot screen, not the legacy panels. It then checks
// the native panel, xfdesktop, an HTML window in the native tasklist, menu
// labels, and restoration of the legacy shell after session death.
// The lite build and the embedded desktop keep the legacy shell.
//
// The script starts its own headless Chromium with a fresh profile and stops
// it on exit. It uses only real page UI, the public application registry and
// the native session's existing page API. No application test hooks are needed.
//
//   VIBEOS_TEST_URL=http://127.0.0.1:4484/ \
//   VIBEOS_LITE_URL=http://127.0.0.1:4485/ \
//   VIBEOS_CDP_PORT=9484 node tooling/smoke-xfce-shell.mjs
//
// --baseline checks only the boot state and lite behavior.
// VIBEOS_CHROMIUM selects the browser binary, VIBEOS_SHELL_SLOW scales the
// timeouts and VIBEOS_SHELL_SCRATCH selects the scratch profile parent.
// Screenshots and the session log go to .parity/xfce-shell/.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const useFirefox = process.env.VIBEOS_BROWSER === 'firefox';
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4484/';
const liteOrigin = process.env.VIBEOS_LITE_URL ?? 'http://127.0.0.1:4485/';
const port = process.env.VIBEOS_CDP_PORT ?? '9484';
const chromium = process.env.VIBEOS_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const slow = Number(process.env.VIBEOS_SHELL_SLOW ?? '1') || 1;
const scratch = process.env.VIBEOS_SHELL_SCRATCH ?? tmpdir();
const baseline = process.argv.includes('--baseline');
const cdpUrl = `http://127.0.0.1:${port}`;
const shots = join(repo, useFirefox ? '.parity/xfce-shell-firefox' : '.parity/xfce-shell');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const T = (ms) => Math.round(ms * slow);
const width = 1280;
const height = 800;
const DOCK = 6;
const DESKTOP = 7;

class Cdp {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.listeners = [];
		socket.addEventListener('message', ({data}) => {
			const message = JSON.parse(data);
			if(message.method)for(const listener of this.listeners)listener(message);
			if(!message.id || !this.pending.has(message.id))return;
			const {resolve, reject, timer} = this.pending.get(message.id);
			clearTimeout(timer);
			this.pending.delete(message.id);
			if(message.error)reject(Error(JSON.stringify(message.error)));
			else resolve(message.result);
		});
	}
	static async connect(url) {
		const socket = new WebSocket(url);
		await new Promise((resolve, reject) => {
			socket.addEventListener('open', resolve, {once: true});
			socket.addEventListener('error', reject, {once: true});
		});
		return new Cdp(socket);
	}
	on(listener) {
		this.listeners.push(listener);
	}
	send(method, params = {}, sessionId) {
		const id = ++this.id;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(Error('CDP timeout: ' + method));
			}, T(60000));
			this.pending.set(id, {resolve, reject, timer});
			this.socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
		});
	}
	async eval(expression, sessionId) {
		const reply = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, sessionId);
		if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
		return reply.result.value;
	}
	async until(expression, label, timeout = T(30000)) {
		return poll(label, () => this.eval(expression), (value) => value != null && value !== false && !String(value).startsWith('error: '), timeout);
	}
	async move(x, y, buttons = 0) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, ...(buttons ? {button: 'left', buttons} : {})});
	}
	async click(x, y, button = 'left') {
		const buttons = {left: 1, right: 2}[button];
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, buttons, clickCount: 1});
		await pause(70);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1});
	}
	async key(key, mods = 0) {
		const named = {
			Enter: {code: 'Enter', keyCode: 13},
			Escape: {code: 'Escape', keyCode: 27, text: '\u001b'},
			End: {code: 'End', keyCode: 35},
			Home: {code: 'Home', keyCode: 36},
			ArrowDown: {code: 'ArrowDown', keyCode: 40},
			ArrowRight: {code: 'ArrowRight', keyCode: 39},
			Meta: {code: 'MetaLeft', keyCode: 91},
		}[key];
		const upper = key.toUpperCase();
		const info = named ?? {code: /[a-z]/i.test(key) ? `Key${upper}` : '', keyCode: upper.charCodeAt(0), text: key};
		const base = {key, code: info.code, windowsVirtualKeyCode: info.keyCode, nativeVirtualKeyCode: info.keyCode, modifiers: mods};
		await this.send('Input.dispatchKeyEvent', {type: info.text ? 'keyDown' : 'rawKeyDown', ...base, ...(info.text ? {text: info.text, unmodifiedText: info.text} : {})});
		await pause(40);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base, modifiers: key === 'Meta' ? 0 : mods});
		await pause(40);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return '.parity/xfce-shell/' + name;
	}
}

const pass = (line) => console.log('PASS ' + line);
const errors = [];
const targets = new Map();
let browser = null;
let profile = null;
let tab = null;

async function poll(label, read, test, timeout = T(30000)) {
	const deadline = Date.now() + timeout;
	let last;
	while(Date.now() < deadline){
		last = await read().catch((error) => ({error: error.message}));
		if(last != null && !last.error && test(last))return last;
		await pause(150);
	}
	throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)?.slice(0, 4000)}`);
}

const startChromium = async () => {
	assert.ok(/^\d+$/.test(port), 'VIBEOS_CDP_PORT must be a numeric port');
	assert.notEqual(port, '9357', 'port 9357 is not this smoke\'s Chromium');
	try {
		await fetch(cdpUrl + '/json/version');
		throw Error(`something already listens on CDP port ${port}; this smoke starts its own Chromium`);
	} catch(error) {
		if(!String(error.message).includes('fetch failed'))throw error;
	}
	mkdirSync(scratch, {recursive: true});
	profile = mkdtempSync(join(scratch, 'vbxshell-profile-'));
	browser = spawn(chromium, [
		'--headless=new',
		`--remote-debugging-port=${port}`,
		'--remote-debugging-address=127.0.0.1',
		`--user-data-dir=${profile}`,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		// A headless profile has no keyring. Chromium then waits about 25s
		// for the cookie encryption key before it sends the first request,
		// and the boot line's clock includes that wait. The basic store
		// keeps the cookies in the profile and does not ask the keyring.
		'--password-store=basic',
		`--window-size=${width},${height}`,
		'about:blank',
	], {stdio: 'ignore'});
	const deadline = Date.now() + T(30000);
	while(Date.now() < deadline){
		try {
			const version = await (await fetch(cdpUrl + '/json/version')).json();
			if(version.webSocketDebuggerUrl)return;
		} catch {}
		await pause(150);
	}
	throw Error('Chromium did not open its CDP port');
};

const stopChromium = async () => {
	if(browser && browser.exitCode == null && browser.signalCode == null){
		const exited = new Promise((resolve) => browser.once('exit', resolve));
		browser.kill('SIGTERM');
		const timer = setTimeout(() => browser.kill('SIGKILL'), 5000);
		await exited;
		clearTimeout(timer);
	}
	if(profile)rmSync(profile, {recursive: true, force: true});
};

for(const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']){
	process.once(signal, () => {
		console.error(`FAIL stopped by ${signal}`);
		void stopChromium().finally(() => process.exit(1));
	});
}

// The injected observer only records the real DOM. In particular, the first
// painted desktop is captured before the native session can take it over.
const observerSource = `(() => {
	const states = [];
	const visible = (node) => {
		if(!node || node.hidden)return false;
		const style = getComputedStyle(node);
		return style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
	};
	const snapshot = (label) => {
		const panels = [...document.querySelectorAll('.vo-panel')];
		const frames = [...document.querySelectorAll('iframe')].filter((frame) => {
			try{return !!frame.contentWindow.vibeosSession;}catch{return false;}
		});
		const state = {
			label,
			at: performance.now(),
			booted: document.querySelector('#vibeos-root')?.dataset.booted === 'true',
			legacyPanels: panels.filter(visible).length,
			applications: visible(document.querySelector('.vo-applications')),
			wallpaper: visible(document.querySelector('.vo-wallpaper')),
			boot: visible(document.querySelector('#vo-loader')),
			nativeShell: document.querySelector('#vibeos-root')?.dataset.nativeShell ?? '',
			nativeFrames: frames.length,
			visibleNativeFrames: frames.filter(visible).length,
		};
		states.push(state);
		return state;
	};
	window.__xfceShellSmoke = {states, snapshot};
	const watch = () => {
		const root = document.querySelector('#vibeos-root');
		if(root?.dataset.booted === 'true' && document.querySelector('.vo-panel')){
			snapshot('desktop-boot');
			requestAnimationFrame(() => snapshot('desktop-first-paint'));
			return;
		}
		requestAnimationFrame(watch);
	};
	requestAnimationFrame(watch);
})();`;

const navigate = async (url, onBoot = null) => {
	await tab.eval('window.__xfceShellOldDocument = true').catch(() => {});
	await tab.send('Page.navigate', {url});
	await tab.until('!window.__xfceShellOldDocument && document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot', T(60000));
	if(onBoot)await onBoot();
	await tab.until('window.__xfceShellSmoke?.states.find(s => s.label === "desktop-first-paint")', 'the first painted desktop');
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	assert.equal(await tab.eval('crossOriginIsolated'), true, 'the desktop must be cross-origin isolated');
};

const firstPaint = () => tab.eval('window.__xfceShellSmoke.states.find(s => s.label === "desktop-first-paint")');
const legacyState = () => tab.eval(`(() => {
	const visible = (node) => {
		if(!node || node.hidden)return false;
		const style = getComputedStyle(node);
		return style.display !== 'none' && style.visibility !== 'hidden' && node.getClientRects().length > 0;
	};
	return {
		panels: [...document.querySelectorAll('.vo-panel')].filter(visible).length,
		applications: visible(document.querySelector('.vo-applications')),
		wallpaper: visible(document.querySelector('.vo-wallpaper')),
		desktopIcons: visible(document.querySelector('.vo-desktop-icons')),
		menu: visible(document.querySelector('.vo-application-menu')),
		nativeFrames: [...document.querySelectorAll('iframe')].filter((frame) => {
			try{return !!frame.contentWindow.vibeosSession;}catch{return false;}
		}).length,
	};
})()`);
const workarea = () => tab.eval(`(() => {
	const style = getComputedStyle(document.querySelector('#vibeos-root'));
	return Object.fromEntries(['top', 'right', 'bottom', 'left'].map(edge => [edge, parseFloat(style.getPropertyValue('--vo-workarea-' + edge)) || 0]));
})()`);
const windowState = (id) => tab.eval(`(() => {
	const node = document.querySelector('.vo-window[data-window-id=' + JSON.stringify(${JSON.stringify(id)}) + ']');
	if(!node)return null;
	const rect = node.getBoundingClientRect();
	return {
		id: node.dataset.windowId,
		appId: node.dataset.appId,
		title: node.querySelector('.vo-window-title')?.textContent ?? '',
		icon: node.querySelector('.vo-title-icon')?.src ?? '',
		active: node.classList.contains('vo-active'),
		maximized: node.classList.contains('vo-maximized'),
		hidden: node.hidden,
		inert: node.inert,
		bounds: {x: rect.x, y: rect.y, width: rect.width, height: rect.height},
	};
})()`);
const openHtmlApp = async (appId, css) => {
	assert.equal(await tab.eval(`window.vibeosApps.open(${JSON.stringify(appId)})`), true, `open ${appId}`);
	return tab.until(`document.querySelector('.vo-window${css}')?.dataset.windowId ?? null`, `${appId} window`);
};
const nativeProcesses = () => tab.eval(`(() => {
	for(const frame of document.querySelectorAll('iframe')){
		try {
			const session = frame.contentWindow.vibeosSession;
			if(session)return session.processes();
		}catch{}
	}
	return null;
})()`);
const shellState = () => tab.eval(`({
	version: window.vibeosNativeShell?.version ?? 0,
	state: window.vibeosNativeShell?.state() ?? 'missing',
	windows: window.vibeosNativeShell?.windows() ?? [],
})`);
const jsDesktopSurface = () => tab.eval(`(() => { const e = document.querySelector('.vgtk-xfdesktop-monitor'); if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height, js: true } : null; })()`);
const broadwayToplevels = () => tab.eval(`(async () => {
	for(const frame of document.querySelectorAll('iframe')){
		try {
			const daemon = frame.contentWindow.vibeosDaemon;
			if(frame.contentWindow.vibeosSession && frame.contentWindow.vibeosDisplay)return await frame.contentWindow.vibeosDisplay.toplevels();
			if(frame.contentWindow.vibeosSession && daemon)
				return daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json());
		}catch{}
	}
	return '[]';
})()`).then((text) => JSON.parse(text));
// The JS xfce4-panel (default on, native-panel) paints vgtk DOM, not Broadway
// surfaces: its docks are WM dock mounts, its menus vgtk menu surfaces and
// its popup windows (the clock calendar) WM popup mounts. They are listed
// here in the Broadway toplevel shape, so every check reads one list. A dock
// carries STATE_STRUTS when the HTML workarea reserves the edge it touches.
const jsPanelToplevels = () => tab.eval(`(() => {
	const visible = node => node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden';
	const box = node => { const r = node.getBoundingClientRect(); return {x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height)}; };
	const style = getComputedStyle(document.querySelector('#vibeos-root'));
	const inset = edge => parseFloat(style.getPropertyValue('--vo-workarea-' + edge)) || 0;
	const out = [];
	[...document.querySelectorAll('[data-wm-kind="dock"] [data-vgtk-shell-painted="panel"]')].filter(visible).forEach((node, i) => {
		const b = box(node), horizontal = b.width >= b.height;
		const reserves = horizontal ? (b.y <= 0 && inset('top') > 0 && inset('top') <= b.y + b.height) || (b.y + b.height >= innerHeight && inset('bottom') > 0) :
			(b.x <= 0 && inset('left') > 0) || (b.x + b.width >= innerWidth && inset('right') > 0);
		out.push({id: 'js-dock-' + i, js: true, temp: false, visible: true, type_hint: ${DOCK}, state: reserves ? ${1 << 9} : 0, ...b});
	});
	[...document.querySelectorAll('.vgtk-menu-surface')].filter(visible).forEach((node, i) => {
		const menu = node.querySelector('.g-menu') ?? node;
		out.push({id: 'js-menu-' + i, js: true, temp: true, visible: true, type_hint: 2, state: 0, ...box(menu)});
	});
	[...document.querySelectorAll('[data-wm-kind="popup"]')].forEach(holder => {
		const node = [...holder.children].find(visible);
		if(node)out.push({id: 'js-popup-' + holder.dataset.wmMount, js: true, temp: false, visible: true, type_hint: 0, state: ${1 << 7}, ...box(node)});
	});
	return out;
})()`);
const nativeToplevels = async () => [...await broadwayToplevels(), ...await jsPanelToplevels()];
const nativeLog = () => tab.eval(`(() => {
	for(const frame of document.querySelectorAll('iframe')){
		try {if(frame.contentWindow.vibeosSession)return frame.contentWindow.vibeosGtkLog ?? [];}catch{}
	}
	return [];
})()`);
// the Applications button's tooltip is a temp window under the button too
// (109x51) and stays while the pointer rests there; the menu is taller
const visibleMenu = (list) => list.find((top) => top.temp && top.visible && top.x < 60 && top.height > 100);
const openNativeMenu = async () => {
	await tab.click(50, 13);
	return poll('the native Applications Menu', nativeToplevels, (list) => visibleMenu(list) != null, T(15000));
};
const closeNativeMenu = async () => {
	// Escape dismisses the panel's menu; a second click on the Applications
	// button lands inside the menu popup (it opens under the button) and
	// activates an entry instead of closing it
	await tab.key('Escape');
	await poll('the native Applications Menu to close', nativeToplevels, (list) => visibleMenu(list) == null, T(10000));
};
const nativeMenuPath = (appId, desktopId = null) => tab.eval(`(() => {
	const apps = window.vibeosApps.list();
	const wanted = ${JSON.stringify(desktopId)} ?? apps.find(app => app.appId === ${JSON.stringify(appId)})?.id;
	const menu = window.vibeosApps.menu();
	const visit = (node, trail) => {
		const items = node.items.filter(item => item !== '---');
		for(let index = 0; index < items.length; index++){
			const item = items[index];
			const step = {index, name: typeof item === 'string' ? apps.find(app => app.id === item)?.name ?? item : item.name};
			if(item === wanted)return [...trail, step];
			if(typeof item === 'object'){
				const found = visit(item, [...trail, step]);
				if(found)return found;
			}
		}
		return null;
	};
	return visit(menu, []);
})()`);
const launchFromNativeMenu = async (appId, desktopId = null, shotName) => {
	const path = await nativeMenuPath(appId, desktopId);
	assert.ok(path?.length, `native menu has ${desktopId ?? appId}`);
	await openNativeMenu();
	for(let depth = 0; depth < path.length; depth++){
		const step = path[depth];
		if(depth === 0){
			for(let i = 0; i <= step.index; i++)await tab.key('ArrowDown');
		}else{
			await tab.key('ArrowRight');
			await poll(`the ${step.name} submenu`, nativeToplevels, (list) => list.filter((top) => top.temp && top.visible).length >= depth + 1, T(10000));
			for(let i = 0; i < step.index; i++)await tab.key('ArrowDown');
		}
	}
	if(shotName)await tab.shot(shotName);
	await tab.key('Enter');
	await poll(`${path.at(-1).name} to close the native menu`, nativeToplevels, (list) => visibleMenu(list) == null, T(15000));
	return path.map((step) => step.name).join(' > ');
};
const nativePanel = (list) => list.filter((top) => top.type_hint === DOCK && top.visible).sort((a, b) => a.y - b.y)[0];
// Toplevel registry state bits from broadway-toplevel-protocol.h
const STATE_UNDECORATED = 1 << 7;
const STATE_STRUTS = 1 << 9;
// Only a panel with xfce4-panel's "Reserve space on borders" (enable-struts)
// on and autohide off publishes STATE_STRUTS; the default bottom panel
// autohides, so it reserves nothing.
const nativePanelWorkarea = (list) => {
	const area = {top: 0, right: 0, bottom: 0, left: 0};
	for(const panel of list.filter((top) => top.type_hint === DOCK && top.visible && (top.state & STATE_STRUTS) !== 0)){
		const right = panel.x + panel.width;
		const bottom = panel.y + panel.height;
		const horizontal = panel.width >= panel.height;
		if(horizontal && panel.y <= 0)area.top = Math.max(area.top, Math.min(height, bottom));
		if(horizontal && bottom >= height)area.bottom = Math.max(area.bottom, Math.min(height, height - panel.y));
		if(!horizontal && panel.x <= 0)area.left = Math.max(area.left, Math.min(width, right));
		if(!horizontal && right >= width)area.right = Math.max(area.right, Math.min(width, width - panel.x));
	}
	return area;
};
const tasklistPoint = async (index) => {
	const panel = nativePanel(await nativeToplevels());
	assert.ok(panel, 'the native top panel');
	// Applications ends near x 103 and each upstream tasklist button is 200px
	// wide, so x 200 + 200 * index is inside button `index`, away from its edges.
	return {x: panel.x + 200 + index * 200, y: panel.y + Math.round(panel.height / 2)};
};
// The host's window list can change before the panel has processed the
// worker message and painted its tasklist. Read the real top panel canvas,
// at the center of the second button, to wait for that paint before clicking.
const tasklistPaint = () => tab.eval(`(() => {
	// the JS panel: the tasklist buttons' labels and icons under the same strip
	const dock = [...document.querySelectorAll('[data-wm-kind="dock"] [data-vgtk-shell-painted="panel"]')].find(node => {
		const rect = node.getBoundingClientRect();
		return rect.y < 1 && rect.width > 500 && rect.height > 12;
	});
	if(dock){
		const parts = [...dock.querySelectorAll('*')].filter(node => {
			const r = node.getBoundingClientRect();
			return r.width > 0 && r.x < 480 && r.x + r.width > 330 && !node.children.length;
		}).map(node => node.textContent + '|' + (node.getAttribute('src') ?? getComputedStyle(node).backgroundImage));
		let hash = 2166136261;
		for(const char of parts.join('\\n'))hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
		return hash >>> 0;
	}
	const canvas = [...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].find(node => {
		const rect = node.getBoundingClientRect();
		return rect.y < 1 && rect.width > 500 && rect.height > 12;
	});
	if(!canvas)return null;
	const rect = canvas.getBoundingClientRect();
	const sx = canvas.width / rect.width, sy = canvas.height / rect.height;
	const data = canvas.getContext('2d').getImageData(Math.round(330 * sx), Math.round(5 * sy), Math.round(150 * sx), Math.round((rect.height - 10) * sy)).data;
	let hash = 2166136261;
	for(const byte of data)hash = Math.imul(hash ^ byte, 16777619);
	return hash >>> 0;
})()`);
const shellWindow = async (id) => (await shellState()).windows.find((win) => win.id === id);
const sessionCall = (js) => tab.eval(`(async () => {
	for(const frame of document.querySelectorAll('iframe')){
		try {
			const session = frame.contentWindow.vibeosSession;
			if(session)return await (${js})(session);
		}catch(error){return String(error);}
	}
	return 'no session';
})()`);
const gtkFrames = () => tab.eval(`[...document.querySelectorAll('.vo-window[data-gtk-surface]')].filter(node => !node.hidden).map(node => {
	const rect = node.getBoundingClientRect();
	return {
		surface: Number(node.dataset.gtkSurface),
		program: node.dataset.gtkProgram,
		chrome: node.classList.contains('vo-window-chrome'),
		csd: node.classList.contains('vo-gtk-csd'),
		titlebar: getComputedStyle(node.querySelector('.vo-titlebar')).display !== 'none',
		rect: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
	};
})`);
const drag = async (fromX, fromY, dx, dy) => {
	await tab.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: fromX, y: fromY});
	await tab.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: fromX, y: fromY, button: 'left', buttons: 1, clickCount: 1});
	for(let step = 1; step <= 10; step++){
		await tab.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: fromX + dx * step / 10, y: fromY + dy * step / 10, button: 'left', buttons: 1});
		await pause(50);
	}
	await tab.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: fromX + dx, y: fromY + dy, button: 'left', buttons: 0, clickCount: 1});
};
const checkLite = async () => {
	await navigate(liteOrigin);
	await pause(1000);
	const state = await legacyState();
	assert.ok(state.panels > 0 && state.applications && state.wallpaper, `lite keeps the visible legacy shell: ${JSON.stringify(state)}`);
	assert.equal(state.nativeFrames, 0, 'lite starts no native session frame');
	assert.equal(await tab.eval('!!document.getElementById("vo-loader")'), false, 'lite has no boot screen');
	const nativeApps = await tab.eval('window.vibeosApps.list().filter(app => /native/i.test(app.id + " " + app.name)).map(app => app.id)');
	assert.deepEqual(nativeApps, [], 'lite has no native application entries');
	pass(`lite keeps the legacy panel, Applications button and wallpaper, starts no native session and lists no native applications; screenshot ${await tab.shot('90-lite.png')}`);
};

const checkFirstPaint = async () => {
	const first = await firstPaint();
	assert.ok(first?.booted, `desktop booted: ${JSON.stringify(first)}`);
	assert.equal(first.legacyPanels, 0, 'the full build does not show the legacy panels at the first paint');
	assert.equal(first.applications, false, 'the legacy Applications button is not the first paint');
	assert.equal(first.wallpaper, false, 'the legacy wallpaper is not the first paint');
	assert.equal(first.boot, true, 'the boot screen is visible while the native shell starts');
	assert.ok(first.nativeShell === 'booting' || first.nativeShell === 'starting', `boot state, not the legacy shell: ${first.nativeShell}`);
	assert.equal(first.visibleNativeFrames, 0, 'no native shell covers the first desktop paint');
	assert.deepEqual(await workarea(), {top: 0, right: 0, bottom: 0, left: 0}, 'the boot state does not reserve a fake panel');
	pass(`boot screen at the first desktop paint (${first.at.toFixed(1)} ms), with no legacy panel, Applications button, wallpaper or visible native frame; screenshot ${await tab.shot('01-boot-state.png')}`);
};

const runBaseline = async () => {
	await navigate(origin);
	await checkFirstPaint();
	const before = await workarea();
	const demoWindow = await openHtmlApp('windowtest', ':has(.vo-app-demo)');
	const state = await windowState(demoWindow);
	assert.equal(state.title, 'spicy!', 'the pre-takeover HTML window has its real title');
	assert.ok(state.icon, 'the pre-takeover HTML window has its icon');
	assert.deepEqual(await workarea(), before, 'opening an HTML window does not change the workarea');
	pass(`public window.vibeosApps.open('windowtest') opened "${state.title}" with its icon inside the unchanged workarea ${JSON.stringify(before)}`);
	await checkLite();
};

const runNativeSuite = async () => {
	let beforeArea;
	let beforeId;
	let before;
	await navigate(origin, async () => {
		assert.notEqual((await shellState()).state, 'native', 'the HTML window opens before native takeover');
		beforeArea = await workarea();
		beforeId = await openHtmlApp('windowtest', ':has(.vo-app-demo)');
		before = await windowState(beforeId);
		assert.notEqual((await shellState()).state, 'native', 'the HTML window exists before native takeover');
	});
	await checkFirstPaint();
	assert.equal(before.title, 'spicy!', 'the pre-takeover HTML window title');
	assert.ok(before.icon, 'the pre-takeover HTML window icon');
	const initialApps = await tab.eval('window.vibeosApps.list().map(app => app.id)');
	assert.equal(new Set(initialApps).size, initialApps.length, 'the applications folder has no duplicate desktop ids');
	pass(`"${before.title}" is open before takeover with its icon at ${JSON.stringify(before.bounds)}; workarea ${JSON.stringify(beforeArea)}`);

	const started = Date.now();
	const processes = await poll('the native XFCE shell takeover', async () => {
		const shell = await shellState();
		const list = await nativeProcesses();
		if(shell.state !== 'native' || !list)return null;
		const names = new Set(list.map((proc) => proc.name));
		const tops = await nativeToplevels();
		const panels = tops.filter((top) => top.type_hint === DOCK && top.visible);
		const settled = panels.length === 2 && panels.every((panel) => panel.x >= 0 && panel.y >= 0 && panel.x + panel.width <= width && panel.y + panel.height <= height);
		// The wasm xfdesktop is a Broadway DESKTOP toplevel; the JS port
		// (default on, ?native-xfdesktop=0 restores the wasm one) draws the
		// same desktop as a page surface in the vibeOS document.
		const desktop = tops.find((top) => top.type_hint === DESKTOP && top.visible) ?? await jsDesktopSurface();
		return names.has('xfce4-panel') && names.has('xfdesktop') && settled && desktop ? {shell, list, tops, desktop} : null;
	}, (value) => value != null, T(180000));
	assert.equal(processes.shell.version, 1, 'window.vibeosNativeShell version');
	const nativeArea = nativePanelWorkarea(processes.tops);
	assert.deepEqual((await windowState(beforeId))?.bounds, before.bounds, 'native takeover does not move the existing HTML window');
	const legacy = await legacyState();
	assert.equal(legacy.panels, 0, 'native takeover hides every legacy panel');
	assert.equal(legacy.applications, false, 'native takeover hides the legacy Applications button');
	assert.equal(legacy.wallpaper, false, 'native takeover hides the legacy wallpaper');
	assert.equal(legacy.desktopIcons, false, 'native takeover hides legacy desktop icons');
	assert.equal(legacy.menu, false, 'native takeover leaves no legacy Applications Menu open');
	// the boot screen fades off the painted shell (0.35 s) and is then removed
	await poll('the boot screen to go after takeover', () => tab.eval('!!document.getElementById("vo-loader")'), (present) => !present, T(5000));
	const panels = processes.tops.filter((top) => top.type_hint === DOCK && top.visible);
	assert.equal(panels.length, 2, 'exactly the two upstream default panels');
	assert.ok(nativePanel(processes.tops).width >= width - 1, 'the native top panel spans the viewport');
	assert.ok(processes.desktop.width >= width - 1 && processes.desktop.height >= height - 1, 'xfdesktop covers the viewport');
	const offered = await poll('the pre-takeover window in the native tasklist bridge', async () => (await shellState()).windows, (list) => list.filter((win) => win.id === beforeId).length === 1, T(15000));
	assert.equal(offered.length, 1, 'only the existing HTML window is offered, with no duplicate');
	assert.equal(offered[0].title, (await windowState(beforeId)).title, 'native tasklist title matches the HTML titlebar');
	assert.equal(offered[0].icon, (await windowState(beforeId)).icon, 'native tasklist icon matches the HTML titlebar icon');
	const nativeApps = await tab.eval('window.vibeosApps.list().map(app => app.id)');
	assert.equal(new Set(nativeApps).size, nativeApps.length, 'the native applications folder has no duplicate desktop ids');
	const manager = processes.list.some((proc) => proc.name === 'xfce4-session') ? 'xfce4-session, ' : '';
	pass(`native takeover in ${Date.now() - started} ms: ${manager}one xfce4-panel and one xfdesktop; two native panels and a ${processes.desktop.width}x${processes.desktop.height} desktop; legacy panel, wallpaper and icons hidden; "${offered[0].title}" appears once with its title and icon, native panel workarea ${JSON.stringify(nativeArea)} and HTML demo bounds unchanged; screenshot ${await tab.shot('02-native-takeover.png')}`);

	// Super is global even with an HTML window active, and opens the native menu.
	// Under load (devbox at load 40+ on 2026-12-01) headed Firefox can still
	// have document.hasFocus() false when this step starts, and a Meta key sent
	// then never reaches the page's keyup handler: the first press was lost
	// and a press 10 s later opened the menu. Wait for content focus first,
	// and press once more if the menu does not appear.
	await tab.until('document.hasFocus()', 'Firefox content focus before Super', T(15000)).catch(() => {});
	let superMenu = null;
	for (let attempt = 1; attempt <= 2 && !superMenu; attempt++) {
		await tab.key('Meta', 4);
		superMenu = await poll('Super to open the native Applications Menu', nativeToplevels, (list) => visibleMenu(list) != null, T(attempt === 1 ? 5000 : 10000)).catch((error) => { if (attempt === 2) throw error; return null; });
	}
	assert.equal((await legacyState()).menu, false, 'Super does not open the hidden legacy menu');
	const superShot = await tab.shot('03-super-native-menu.png');
	await closeNativeMenu();
	pass(`Super with the HTML demo active opens the native Applications Menu, not the legacy menu; screenshot ${superShot}`);

	// Menu labels come from the applications folder the native panel's Garcon
	// menu reads. Demos and "(native)" suffixes are not part of that menu.
	const labels = await tab.eval(`(() => {
		const names = [];
		const walk = (node) => {
			if(!node || typeof node !== 'object')return;
			if(typeof node.name === 'string')names.push(node.name);
			for(const item of node.items ?? [])if(typeof item === 'object')walk(item);
		};
		walk(window.vibeosApps.menu());
		for(const app of window.vibeosApps.list())if(app.visible)names.push(app.name);
		for(const file of Object.values(window.vibeosApps.folder())){
			if(!file.includes('[Desktop Entry]'))continue;
			if(/^NoDisplay=true/m.test(file))continue;
			const name = file.match(/^Name=(.*)$/m);
			if(name)names.push(name[1]);
		}
		return names;
	})()`);
	const nativeMark = labels.find((name) => name.includes('(native)'));
	assert.equal(nativeMark, undefined, 'a menu label contains (native): ' + nativeMark);
	for(const banned of ['JS Terminal', 'windowtest1', 'Test Notification', 'GTK demo window', 'GTK'])
		assert.ok(!labels.includes(banned), banned + ' is in the menu');
	assert.ok(labels.includes('Mousepad'), 'Mousepad is not in the menu: ' + labels.join(' | '));
	const visibleIds = await tab.eval('window.vibeosApps.list().filter((app) => app.visible).map((app) => app.appId)');
	for(const id of ['windowtest', 'js-terminal'])
		assert.ok(!visibleIds.includes(id), id + ' is a visible menu application');
	assert.ok(labels.includes('vibeBrowser'), 'vibeBrowser is not in the menu: ' + labels.join(' | '));
	pass(`no menu label contains "(native)", demos are hidden, and Mousepad and vibeBrowser are listed; screenshot ${await tab.shot('04-menu-labels.png')}`);

	// vibeBrowser from the real native Garcon menu is the HTML window opened
	// after takeover.
	const emptySecondButton = await poll('the top panel canvas', tasklistPaint, (value) => value != null);
	const browserPath = await launchFromNativeMenu('browser', null, '05-native-menu-browser.png');
	const afterId = await tab.until(`[...document.querySelectorAll('.vo-window')].map(node => node.dataset.windowId).find(id => id !== ${JSON.stringify(beforeId)} && document.querySelector('.vo-window[data-window-id=' + JSON.stringify(id) + ']').dataset.appId === 'browser') ?? null`, 'vibeBrowser from the native menu');
	const after = await windowState(afterId);
	const offeredTwo = await poll('both HTML windows in the native tasklist bridge', async () => (await shellState()).windows, (list) => list.filter((win) => win.id === beforeId || win.id === afterId).length === 2 && list.length === 2, T(15000));
	for(const id of [beforeId, afterId]){
		const dom = await windowState(id);
		const entries = offeredTwo.filter((win) => win.id === id);
		assert.equal(entries.length, 1, `one native tasklist stand-in for ${id}`);
		assert.deepEqual([entries[0].title, entries[0].icon], [dom.title, dom.icon], `native title and icon for ${id}`);
	}
	assert.deepEqual(await tab.eval('window.vibeosApps.list().map(app => app.id)'), nativeApps, 'launching from the native menu adds no registry entries or launchers');
	let lastPaint = null, stablePaints = 0;
	await poll('the second tasklist button to paint and settle', tasklistPaint, (value) => {
		if(value === emptySecondButton){ lastPaint = null; stablePaints = 0; return false; }
		stablePaints = value === lastPaint ? stablePaints + 1 : 1;
		lastPaint = value;
		return stablePaints >= 4;
	}, T(15000));
	pass(`native Applications Menu ${browserPath} launched "${after.title}" with its icon; both HTML windows appear exactly once in the native tasklist with matching title and icon; screenshot ${await tab.shot('05b-two-html-windows.png')}`);

	// Drive the tasklist through xfce4-panel, then read both the bridge and
	// the real DOM. Upstream sorts buttons by class group, so the order of the
	// two buttons is found from what a click on the first one does: it
	// minimizes the active vibeBrowser, or activates the HTML demo.
	await poll('vibeBrowser active after launch', () => shellWindow(afterId), (value) => value?.active, T(10000));
	const firstPoint = await tasklistPoint(0);
	await tab.click(firstPoint.x, firstPoint.y);
	// one snapshot of both windows: minimizing vibeBrowser activates the demo,
	// and two reads could see the demo active before vibeBrowser minimized
	const firstClick = await poll('the first tasklist button to act', async () => {
		const windows = (await shellState()).windows;
		return {browser: windows.find((win) => win.id === afterId), demo: windows.find((win) => win.id === beforeId)};
	}, (value) => value.browser?.minimized || value.demo?.active, T(10000));
	const browserIndex = firstClick.browser?.minimized ? 0 : 1;
	const postPoint = await tasklistPoint(browserIndex);
	const prePoint = await tasklistPoint(1 - browserIndex);
	if(browserIndex === 1){
		await tab.click(postPoint.x, postPoint.y);
		await poll('the native tasklist to activate vibeBrowser', () => shellWindow(afterId), (value) => value?.active, T(10000));
		await tab.click(postPoint.x, postPoint.y);
	}
	await poll('the native tasklist to minimize vibeBrowser',async () => ({shell: await shellWindow(afterId), dom: await windowState(afterId)}), (value) => value.shell?.minimized && value.dom?.hidden, T(10000));
	const minimizedShot = await tab.shot('06-tasklist-minimized.png');
	await tab.click(postPoint.x, postPoint.y);
	await poll('the native tasklist to restore vibeBrowser', async () => ({shell: await shellWindow(afterId), dom: await windowState(afterId)}), (value) => value.shell && !value.shell.minimized && value.shell.active && value.dom && !value.dom.hidden && value.dom.active, T(10000));

	// The second action-menu item is Maximize. A maximized HTML window proves
	// the actual workarea left by the native panels.
	await tab.click(postPoint.x, postPoint.y, 'right');
	await poll('vibeBrowser native action menu for Maximize', nativeToplevels, (list) => list.some((top) => top.temp && top.visible && top.height > 100), T(10000));
	await tab.key('Home');
	await tab.key('ArrowDown');
	await tab.key('Enter');
	const maximized = await poll('native tasklist Maximize to fill the native workarea', () => windowState(afterId), (value) => value?.maximized, T(10000));
	assert.deepEqual(maximized.bounds, {
		x: nativeArea.left,
		y: nativeArea.top,
		width: width - nativeArea.left - nativeArea.right,
		height: height - nativeArea.top - nativeArea.bottom,
	}, 'maximized HTML window fills the native panel workarea');
	const workareaShot = await tab.shot('06b-native-workarea.png');
	await tab.click(postPoint.x, postPoint.y, 'right');
	await poll('vibeBrowser native action menu for Unmaximize', nativeToplevels, (list) => list.some((top) => top.temp && top.visible && top.height > 100), T(10000));
	await tab.key('Home');
	await tab.key('ArrowDown');
	await tab.key('Enter');
	await poll('native tasklist Unmaximize to restore vibeBrowser', () => windowState(afterId), (value) => value && !value.maximized, T(10000));
	assert.deepEqual((await windowState(afterId)).bounds, after.bounds, 'Unmaximize restores vibeBrowser geometry');
	pass(`native tasklist Maximize made vibeBrowser ${maximized.bounds.width}x${maximized.bounds.height} at (${maximized.bounds.x},${maximized.bounds.y}), exactly the native workarea ${JSON.stringify(nativeArea)}, and Unmaximize restored its bounds; screenshot ${workareaShot}`);

	await tab.click(prePoint.x, prePoint.y);
	await poll('the native tasklist to activate the HTML demo', async () => ({shell: await shellWindow(beforeId), dom: await windowState(beforeId)}), (value) => value.shell?.active && value.dom?.active && !value.dom.hidden, T(10000));
	await tab.click(prePoint.x, prePoint.y);
	await poll('the native tasklist to minimize the HTML demo', async () => ({shell: await shellWindow(beforeId), dom: await windowState(beforeId)}), (value) => value.shell?.minimized && value.dom?.hidden, T(10000));
	await tab.click(prePoint.x, prePoint.y);
	await poll('the native tasklist to restore the HTML demo', async () => ({shell: await shellWindow(beforeId), dom: await windowState(beforeId)}), (value) => value.shell?.active && !value.shell.minimized && value.dom?.active && !value.dom.hidden, T(10000));
	assert.deepEqual((await windowState(beforeId)).bounds, before.bounds, 'activate, minimize and restore never change HTML demo geometry');
	pass(`native tasklist buttons minimized and restored "${after.title}", then activated, minimized and restored "${before.title}"; DOM and bridge state agree, and geometry is unchanged; screenshot ${minimizedShot}`);

	await tab.click(postPoint.x, postPoint.y, 'right');
	await poll('the native tasklist window action menu', nativeToplevels, (list) => list.some((top) => top.temp && top.visible && top.height > 100), T(10000));
	await tab.shot('07-tasklist-window-menu.png');
	await tab.key('End');
	await tab.key('Enter');
	await poll('Close in the native tasklist action menu', async () => ({dom: await windowState(afterId), shell: await shellWindow(afterId)}), (value) => value.dom == null && value.shell == null, T(15000));
	assert.equal((await shellState()).windows.filter((win) => win.id === beforeId).length, 1, 'closing vibeBrowser leaves the HTML demo listed once');
	pass(`right-click on vibeBrowser's native tasklist button opened its upstream action menu; End and Enter chose Close, removing the real HTML window and its only stand-in while the HTML demo stayed listed once`);

	// A native application from the same native menu is a real process and GTK
	// window, not an extra HTML stand-in or application registry entry.
	const mousePath = await launchFromNativeMenu(null, 'org.xfce.mousepad.desktop', '08-native-menu-mousepad.png');
	const mousepad = await poll('Mousepad from the native Applications Menu', async () => {
		const procs = await nativeProcesses();
		const proc = procs?.find((p) => p.name === 'mousepad');
		const dom = await tab.eval(`(() => {
			// gtkWm marks a Broadway toplevel data-gtk-program; the JS port
			// (on by default since train 6) maps a vgtk window, which the
			// desktop marks data-window-program and data-gtk-pid
			const node = document.querySelector('.vo-window[data-gtk-program="mousepad"], .vo-window[data-window-program="mousepad"][data-gtk-pid]');
			if(!node)return null;
			return {id: node.dataset.windowId, appId: node.dataset.appId, title: node.querySelector('.vo-window-title')?.textContent ?? '', icon: node.querySelector('.vo-title-icon')?.src ?? ''};
		})()`);
		return proc && dom ? {proc, dom} : null;
	}, (value) => value != null, T(120000));
	assert.equal(mousepad.dom.appId, 'native-mousepad', 'Mousepad window identity');
	assert.match(mousepad.dom.title, /Mousepad$/, 'Mousepad native window title');
	assert.ok(mousepad.dom.icon, 'Mousepad native window icon');
	assert.equal((await shellState()).windows.filter((win) => win.id === beforeId).length, 1, 'Mousepad adds no duplicate HTML stand-in');
	assert.deepEqual(await tab.eval('window.vibeosApps.list().map(app => app.id)'), nativeApps, 'native launch adds no menu entries or launchers');
	const running = await nativeProcesses();
	for(const name of ['xfce4-panel', 'xfdesktop', 'mousepad'])assert.equal(running.filter((proc) => proc.name === name).length, 1, `one ${name} process`);
	if(running.some((proc) => proc.name === 'xfce4-session'))assert.equal(running.filter((proc) => proc.name === 'xfce4-session').length, 1, 'one xfce4-session process');
	pass(`native Applications Menu ${mousePath} started mousepad[${mousepad.proc.pid}] as "${mousepad.dom.title}" with its native icon and identity; one session, panel, desktop and Mousepad, no duplicate entries, launchers or HTML stand-ins; screenshot ${await tab.shot('09-native-mousepad.png')}`);

	// The clock's calendar is a window xfce_panel_plugin_popup_window() made
	// undecorated. It publishes STATE_UNDECORATED and gets no vibeOS frame.
	const topPanel = nativePanel(await nativeToplevels());
	// The clock sits left of the workspace switcher and the action buttons,
	// which keep their width however many tasklist buttons the panel holds.
	const clockPoint = {x: topPanel.x + topPanel.width - 117, y: topPanel.y + Math.round(topPanel.height / 2)};
	const beforeClock = new Set((await nativeToplevels()).filter((top) => top.visible).map((top) => top.id));
	await tab.click(clockPoint.x, clockPoint.y);
	const calendar = await poll('the clock calendar popup', async () => (await nativeToplevels()).find((top) => top.visible && !top.temp && top.type_hint !== DOCK && !beforeClock.has(top.id)) ?? null, (value) => value != null, T(10000));
	assert.ok((calendar.state & STATE_UNDECORATED) !== 0, `the calendar publishes STATE_UNDECORATED: ${JSON.stringify(calendar)}`);
	await pause(T(1000));
	assert.equal((await gtkFrames()).filter((frame) => frame.surface === calendar.id).length, 0, 'the calendar has no vibeOS frame');
	const calendarShot = await tab.shot('09b-clock-calendar.png');
	await tab.click(clockPoint.x, clockPoint.y);
	await poll('the clock calendar to close', nativeToplevels, (list) => !list.some((top) => top.id === calendar.id && top.visible), T(10000));
	pass(`the clock's calendar ${calendar.width}x${calendar.height} opened undecorated with no vibeOS frame and closed on a second click; screenshot ${calendarShot}`);

	// Panel struts: the top panel reserves its edge, the autohiding bottom
	// panel reserves nothing, and xfce4-panel's own enable-struts setting
	// ("Reserve space on borders") takes the reservation away and back.
	const strutArea = await workarea();
	assert.ok(strutArea.top > 0, `the top panel reserves the top edge: ${JSON.stringify(strutArea)}`);
	assert.deepEqual(strutArea, nativePanelWorkarea(await nativeToplevels()), 'the HTML workarea is the edges the struts panels reserve');
	const setStruts = (on) => sessionCall(`(session) => session.xfconfQuery(['-c', 'xfce4-panel', '-p', '/panels/panel-1/enable-struts', '-n', '-t', 'bool', '-s', '${on}'])`);
	assert.equal((await setStruts(false))?.code, 0, 'xfconf-query sets panel-1 enable-struts false');
	const released = await poll('panel-1 to release its strut', async () => ({panel: nativePanel(await nativeToplevels()), area: await workarea()}), (value) => (value.panel.state & STATE_STRUTS) === 0 && value.area.top === 0, T(15000));
	const releasedShot = await tab.shot('09c-struts-off.png');
	assert.equal((await setStruts(true))?.code, 0, 'xfconf-query sets panel-1 enable-struts true');
	await poll('panel-1 to reserve its edge again', workarea, (value) => JSON.stringify(value) === JSON.stringify(strutArea), T(15000));
	pass(`panel struts reserve ${JSON.stringify(strutArea)}; enable-struts false on panel-1 gave ${JSON.stringify(released.area)} and true restored it; screenshot ${releasedShot}`);

	// A window that draws its own title bar (Thunar with misc-use-csd) is a
	// chrome window: no vibeOS titlebar, while its header bar still moves it
	// through the WM and it stays in the tasklist. Since train 6 Thunar is
	// the JS port by default, whose window is a vgtk frame with a
	// GtkHeaderBar (src/vgtk/widgets/headerBar.ts); a wasm Thunar is a
	// Broadway surface that publishes STATE_CLIENT_DECORATED instead.
	const csdFrames = () => tab.eval(`[...document.querySelectorAll('.vo-window')].filter(node => !node.hidden && (node.dataset.gtkProgram === 'thunar' || (node.dataset.appId === 'native-thunar' && !node.dataset.gtkSurface))).map(node => {
		const rect = node.getBoundingClientRect(), header = node.querySelector('.g-headerbar.titlebar'), close = node.querySelector('[data-vgtk-titlebutton="close"]');
		const box = (element) => { if(!element)return null; const r = element.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); };
		return {
			id: node.dataset.windowId, surface: node.dataset.gtkSurface ? Number(node.dataset.gtkSurface) : null, title: node.querySelector('.vo-window-title')?.textContent ?? '',
			chrome: node.classList.contains('vo-window-chrome'), csd: node.classList.contains('vo-gtk-csd'),
			titlebar: getComputedStyle(node.querySelector('.vo-titlebar')).display !== 'none',
			rect: [rect.x, rect.y, rect.width, rect.height].map(Math.round), header: box(header), close: box(close),
			// A point of the header bar no child takes the press from: the JS
			// header bar centers the menubar and packs minimize, maximize and
			// close at the end, so a fixed offset can land on a button. The
			// selector is headerBarPressClaimed's (src/vgtk/widgets/headerBar.ts).
			grip: (() => {
				if(!header)return null;
				const r = header.getBoundingClientRect(), y = Math.round(r.y + r.height / 2);
				const claiming = 'button,a[href],input,select,textarea,[contenteditable="true"],[contenteditable=""],[role="tab"],[role="menuitem"],.g-menuitem,.g-entry,.g-spinbutton,.g-scale,.g-switch,[data-no-window-drag]';
				for(let x = Math.round(r.x + 12); x < r.right - 12; x += 4){
					const hit = document.elementFromPoint(x, y);
					if(hit && header.contains(hit) && !hit.closest(claiming))return [x, y];
				}
				return null;
			})(),
		};
	})`);
	assert.equal((await sessionCall(`(session) => session.xfconfQuery(['-c', 'thunar', '-p', '/misc-use-csd', '-n', '-t', 'bool', '-s', 'true'])`))?.code, 0, 'xfconf-query sets thunar misc-use-csd');
	const beforeCsd = new Set((await csdFrames()).map((frame) => frame.id));
	await sessionCall(`(session) => session.spawn(['thunar']).pid`);
	const thunar = await poll('Thunar with client-side decorations', async () => (await csdFrames()).find((frame) => !beforeCsd.has(frame.id) && frame.csd) ?? null, (value) => value != null, T(120000));
	assert.ok(thunar.chrome && thunar.csd && !thunar.titlebar, `the CSD Thunar is a chrome window with no vibeOS titlebar: ${JSON.stringify(thunar)}`);
	if(thunar.surface !== null){
		const thunarTop = (await nativeToplevels()).find((top) => top.id === thunar.surface);
		assert.ok(thunarTop && (thunarTop.state & (1 << 8)) !== 0 && (thunarTop.state & 16) === 0, `Thunar publishes STATE_CLIENT_DECORATED and stays in the tasklist: ${JSON.stringify(thunarTop)}`);
	}else{
		assert.ok(thunar.header && thunar.close, `the JS Thunar draws a GtkHeaderBar with a close button: ${JSON.stringify(thunar)}`);
		assert.ok((await shellState()).windows.some((win) => win.id === thunar.id), 'the CSD JS Thunar stays in the native shell window list (the tasklist)');
	}
	await pause(T(3000));
	const csdShot = await tab.shot('09d-csd-thunar.png');
	// The header bar's empty middle, away from its window buttons. Smart
	// placement may put Thunar against the right or bottom workarea edge.
	// Drag inward instead of testing edge clamping/tiling as a plain move.
	const area = await workarea();
	const inward = thunar.rect[0] + thunar.rect[2] + 120 > width - area.right ||
		thunar.rect[1] + thunar.rect[3] + 60 > height - area.bottom;
	const dx = inward ? -120 : 120;
	const dy = inward ? -60 : 60;
	assert.ok(thunar.rect[0] + dx >= area.left && thunar.rect[1] + dy >= area.top &&
		thunar.rect[0] + thunar.rect[2] + dx <= width - area.right &&
		thunar.rect[1] + thunar.rect[3] + dy <= height - area.bottom, 'CSD drag must stay inside workarea');
	if(thunar.header)assert.ok(thunar.grip, `the JS header bar has an empty spot to drag: ${JSON.stringify(thunar)}`);
	const [gripX, gripY] = thunar.grip ?? [thunar.rect[0] + thunar.rect[2] - 122, thunar.rect[1] + 22];
	await drag(gripX, gripY, dx, dy);
	const moved = await poll('the header bar drag to move Thunar', async () => (await csdFrames()).find((frame) => frame.id === thunar.id), (value) => value?.rect[0] === thunar.rect[0] + dx && value?.rect[1] === thunar.rect[1] + dy, T(10000));
	if(moved.close)await tab.click(moved.close[0] + moved.close[2] / 2, moved.close[1] + moved.close[3] / 2);
	else await tab.click(moved.rect[0] + moved.rect[2] - 23, moved.rect[1] + 22);
	await poll('the header bar close button to close Thunar', csdFrames, (list) => !list.some((frame) => frame.id === thunar.id), T(15000));
	assert.equal((await sessionCall(`(session) => session.xfconfQuery(['-c', 'thunar', '-p', '/misc-use-csd', '-s', 'false'])`))?.code, 0, 'xfconf-query resets thunar misc-use-csd');
	pass(`${thunar.surface === null ? 'JS' : 'wasm'} Thunar with client-side decorations got one title bar (its own), moved ${JSON.stringify(thunar.rect.slice(0, 2))} to ${JSON.stringify(moved.rect.slice(0, 2))} by a header bar drag and closed from its own button; screenshot ${csdShot}`);

	// At devicePixelRatio 2, GDK draws each surface at twice its logical size
	// (the screen scale in broadway-toplevel-protocol.h) and the canvas keeps
	// its logical CSS size. vibeOS Settings > General > "Render at screen
	// resolution" turned off draws at 1 again.
	const surfaceSizes = () => tab.eval(`(() => {
		const read = (canvas) => canvas && {css: [parseFloat(canvas.style.width), parseFloat(canvas.style.height)], backing: [canvas.width, canvas.height]};
		// the JS Mousepad (on by default since train 6) is DOM and follows
		// devicePixelRatio itself, like the JS panel below; only a wasm
		// Mousepad has a GDK surface whose backing scale is checked
		const sizes = {};
		if(!document.querySelector('.vo-window[data-window-program="mousepad"][data-gtk-pid]:not([data-gtk-surface])'))
			sizes.mousepad = read(document.querySelector('.vo-window[data-gtk-program="mousepad"] canvas.vo-gtk-surface'));
		// the JS xfce4-panel is DOM and follows devicePixelRatio itself; only
		// the wasm panel has a GDK surface whose backing scale is checked
		if(!document.querySelector('[data-wm-kind="dock"] [data-vgtk-shell-painted="panel"]'))
			sizes.panel = read(document.querySelector('canvas.vo-gtk-surface[data-gtk-shell="panel"]'));
		return sizes;
	})()`);
	const atScale = (scale) => (sizes) => Object.values(sizes).every((size) => size && size.css[0] > 0
		&& size.backing[0] === size.css[0] * scale && size.backing[1] === size.css[1] * scale);
	// Emulation.setDeviceMetricsOverride changes devicePixelRatio but fires
	// neither the resolution media query's change event nor resize, which a
	// display or zoom change does (Playwright's chromium-1255, 2026-11-25),
	// so the page is sent the resize it would get
	const setRatio = async (deviceScaleFactor) => {
		await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor, mobile: false});
		await tab.eval(`window.dispatchEvent(new Event('resize'))`);
	};
	assert.ok(atScale(1)(await surfaceSizes()), `surfaces at scale 1 before the ratio changes: ${JSON.stringify(await surfaceSizes())}`);
	await setRatio(2);
	const doubled = await poll('Mousepad and the panel to draw at scale 2', surfaceSizes, atScale(2), T(20000));
	await pause(T(1500));
	const dpr2Shot = await tab.shot('09e-dpr2-scale2.png');
	assert.equal(await tab.eval(`window.vibeosApps.open('settings')`), true, 'open vibeOS Settings');
	const clickElement = async (label, expression) => {
		const rect = await poll(label, () => tab.eval(`(() => {
			const node = ${expression};
			if(!node)return null;
			const r = node.getBoundingClientRect();
			return r.width > 0 ? {x: r.x + r.width / 2, y: r.y + r.height / 2} : null;
		})()`), (value) => value != null, T(15000));
		await tab.click(Math.round(rect.x), Math.round(rect.y));
	};
	const settingsWindow = `document.querySelector('.vo-window[data-app-id="settings"]')`;
	const renderCheck = `[...(${settingsWindow}?.querySelectorAll('label') ?? [])].find((node) => node.textContent.includes('Render at screen resolution'))?.querySelector('input')`;
	await clickElement('the Render at screen resolution checkbox', renderCheck);
	assert.equal(await tab.eval(`${renderCheck}.checked`), false, 'Render at screen resolution is off');
	await poll('Mousepad and the panel to draw at scale 1 with the setting off', surfaceSizes, atScale(1), T(20000));
	await pause(T(1500));
	const offShot = await tab.shot('09f-dpr2-setting-off.png');
	await clickElement('the Render at screen resolution checkbox', renderCheck);
	assert.equal(await tab.eval(`${renderCheck}.checked`), true, 'Render at screen resolution is on again');
	await poll('Mousepad and the panel to draw at scale 2 again', surfaceSizes, atScale(2), T(20000));
	await tab.eval(`${settingsWindow}?.querySelector('.vo-window-close')?.click()`);
	await setRatio(1);
	await poll('Mousepad and the panel to draw at scale 1 at ratio 1', surfaceSizes, atScale(1), T(20000));
	// the JS Mousepad and the JS panel are DOM and have no GDK surface
	const drawn = Object.entries(doubled).map(([name, size]) => `${name} ${size.css.join('x')} drew ${size.backing.join('x')}`);
	pass(`at devicePixelRatio 2 ${drawn.length ? `the GDK surfaces (${drawn.join(', ')} pixels)` : 'no GDK surface was left to check (the JS Mousepad and the JS panel are DOM)'}; Render at screen resolution off drew them at scale 1, on again at 2, and ratio 1 at 1; screenshots ${dpr2Shot}, ${offShot}`);

	const log = await nativeLog();
	await writeFile(join(shots, 'session-log.txt'), log.join('\n') + '\n');
	assert.deepEqual(log.filter((line) => /^(vibeos-host|vibeos-session|kernel|kernel-fs|native-fs|native-host): FAIL\b/.test(line) || /Aborted\(|RuntimeError|memory access out of bounds/.test(line)), [], 'native session failure lines');

	// Losing the real session page is the death path. The native GTK window
	// closes, the surviving HTML window keeps its geometry, and legacy returns.
	const surviving = await windowState(beforeId);
	await tab.eval(`(() => {
		for(const frame of document.querySelectorAll('iframe')){
			try {if(frame.contentWindow.vibeosSession){frame.dataset.smokeOld = '1';frame.contentWindow.location.replace('about:blank');return true;}}catch{}
		}
		return false;
	})()`);
	const restored = await poll('native session death to restore the legacy shell', async () => {
		const shell = await shellState();
		const legacyNow = await legacyState();
		return shell.state === 'legacy' && legacyNow.nativeFrames === 0 && legacyNow.panels > 0 && legacyNow.applications && legacyNow.wallpaper && !(await windowState(mousepad.dom.id)) && await windowState(beforeId) ? {shell, legacy: legacyNow} : null;
	}, (value) => value != null, T(30000));
	const restoredArea = await workarea();
	assert.ok(restoredArea.top > 0 || restoredArea.bottom > 0, `the restored legacy shell reserves panel space, got ${JSON.stringify(restoredArea)}`);
	assert.deepEqual((await windowState(beforeId)).bounds, surviving.bounds, 'session death does not move the surviving HTML window');
	assert.equal(restored.legacy.desktopIcons, true, 'legacy desktop icons return');
	assert.equal(restored.legacy.nativeFrames, 0, 'the dead native session frame is removed');
	await tab.eval('[...document.querySelectorAll(".vo-window")].filter(win => win.querySelector(".vo-native-gtk-message")).forEach(win => win.querySelector(".vo-window-close")?.click())');
	pass(`the native session page went away while Mousepad and the HTML window ran: Mousepad closed, the native frame was removed, legacy panels, wallpaper and icons returned, and "${surviving.title}" survived at unchanged bounds and workarea; screenshot ${await tab.shot('10-session-death-legacy.png')}`);

	await tab.eval('document.querySelector("#vibeos-root").focus()');
	await tab.key('Meta', 4);
	await tab.until('document.querySelector(".vo-application-menu")?.hidden === false', 'Super opens the restored legacy Applications Menu', T(10000));
	assert.equal((await legacyState()).nativeFrames, 0, 'no native menu or session after death');
	const legacySuperShot = await tab.shot('11-super-legacy-menu.png');
	await tab.key('Escape');
	pass(`Super after native session death opens the restored legacy Applications Menu, with no native session or menu; screenshot ${legacySuperShot}`);

	await checkLite();
};

try {
	await mkdir(shots, {recursive: true});
	if(useFirefox)tab=await bidiTab({port,width,height,errors,shots,workers:targets});
	else {
	await startChromium();
	const created = await fetch(cdpUrl + '/json/new?about:blank', {method: 'PUT'});
	assert.ok(created.ok, 'Chromium CDP unavailable');
	tab = await Cdp.connect((await created.json()).webSocketDebuggerUrl);
	tab.on((message) => {
		if(message.method === 'Runtime.exceptionThrown'){
			const where = message.sessionId ? `worker ${targets.get(message.sessionId)?.url ?? message.sessionId}` : 'page';
			const details = message.params.exceptionDetails;
			const description = details.exception?.description ?? details.text;
			const location = details.url ? ` at ${details.url}:${(details.lineNumber ?? 0) + 1}:${(details.columnNumber ?? 0) + 1}` : '';
			errors.push(`${where}: ${description}${location}`);
		}
		if(message.method === 'Target.attachedToTarget'){
			const {sessionId, targetInfo} = message.params;
			targets.set(sessionId, {url: targetInfo.url, type: targetInfo.type});
			if(['worker', 'service_worker', 'shared_worker'].includes(targetInfo.type)){
				void tab.send('Runtime.enable', {}, sessionId).catch(() => {});
				void tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
			}
		}
	});
	}
	await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
	await tab.send('Page.enable');
	await tab.send('Runtime.enable');
	await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
	await tab.send('Page.addScriptToEvaluateOnNewDocument', {source: observerSource});
	if(baseline)await runBaseline();
	else await runNativeSuite();
	await pause(500);
	if(useFirefox)await tab.collectWorkers();
	assert.deepEqual(errors, [], 'uncaught errors on the page or in workers');
	pass(`no uncaught page or worker errors across ${targets.size} attached targets`);
} catch(error) {
	console.error('FAIL', error && error.stack ? error.stack : error);
	try {if(tab)await tab.shot(baseline ? 'baseline-failure.png' : 'failure.png');}catch {}
	try {console.error('legacy state:', JSON.stringify(await legacyState()));}catch {}
	try {console.error('native shell:', JSON.stringify(await shellState()));}catch {}
	try {console.error('native processes:', JSON.stringify(await nativeProcesses()));}catch {}
	try {console.error('native toplevels:', JSON.stringify(await nativeToplevels()));}catch {}
	try {console.error('native log tail:', (await nativeLog()).slice(-40).join('\n'));}catch {}
	process.exitCode = 1;
} finally {
	if(useFirefox)await tab?.stop();else await stopChromium();
	if(errors.length)console.error('uncaught errors:', errors);
}
