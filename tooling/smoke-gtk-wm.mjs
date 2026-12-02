// Real Chromium verification of vibeOS as the window manager of GTK
// Broadway toplevels (src/dom/gtkWm.ts, docs/GTK_WINDOW_MANAGER.md).
// Upstream Thunar and Mousepad run in the shared vibeOS session
// (src/dom/nativeSession.ts: /native/session/ with ?wm=1 in one hidden
// frame); every GTK toplevel must be a vibeOS window (titlebar, taskbar
// entry, move, resize, focus, close) and every menu an overlay at the right
// place. All input is trusted CDP input on the vibeOS page.
//
// The script starts its own headless Chromium with a fresh profile under
// /tmp/vbwm-*, and kills it and deletes the profile when it ends:
//
//   node tooling/smoke-gtk-wm.mjs
//
// VIBEOS_TEST_URL (default http://127.0.0.1:4321/) is a running dev or
// preview server with the staged runtimes (tooling/stage-native.mjs);
// VIBEOS_WM_CDP_PORT (default 9441) is the port of the Chromium it starts;
// VIBEOS_CHROMIUM is that Chromium's binary. Screenshots go to
// .parity/gtk-wm/.
// VIBEOS_WM_BROWSER=firefox uses Firefox's WebDriver BiDi input instead.
// With VIBEOS_FIREFOX_HEADED=1 run on an isolated Xvfb display.
// VIBEOS_LIVE_TERMINAL=1 runs the desktop focus and interactive Ctrl+C
// regression probe alone. VIBEOS_LIVE_BASELINE=1 records baseline results
// without requiring the fixes (only for comparisons, not release checks).
// VIBEOS_PANEL_DRAG=1 unlocks and drags the real panel across the desktop.
// VIBEOS_PANEL_BASELINE=1 records the result without asserting the fix.
import assert from 'node:assert/strict';
import { startFirefox } from './xfwm-firefox-bidi.mjs';
import { verifyEasyClick } from './smoke-xfwm-behavior.mjs';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { decodePng } from './cdp-browser.mjs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const testUrl = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
// This matrix tests gtkWm, vibeOS as the window manager of Broadway GTK
// toplevels, with upstream Thunar and Mousepad as its GTK clients. Since
// train 6 their JS ports are on by default and map vgtk windows, not
// Broadway surfaces, so the page opts back into the wasm programs.
const origin = testUrl + (testUrl.includes('?') ? '&' : '?') + 'native-thunar=0&native-mousepad=0';
const port = process.env.VIBEOS_WM_CDP_PORT ?? '9441';
const chromium = process.env.VIBEOS_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpUrl = `http://127.0.0.1:${port}`;
const shots = join(dirname(dirname(fileURLToPath(import.meta.url))), '.parity/gtk-wm');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const width = 1280;
const height = 800;
const titlebar = 30;
const dpr = Number(process.env.VIBEOS_WM_DPR ?? '1');
const oldFullscreen = process.env.VIBEOS_WM_OLD_FULLSCREEN === '1';
const seedOldFullscreen = `() => { if (location.origin === ${JSON.stringify(new URL(origin).origin)}) localStorage.setItem('vibeos.fullscreenMode', 'true'); }`;

class Session {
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
		return new Session(socket);
	}
	on(listener) {
		this.listeners.push(listener);
	}
	send(method, params = {}) {
		const id = ++this.id;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(Error('CDP timeout: ' + method));
			}, 60000);
			this.pending.set(id, {resolve, reject, timer});
			this.socket.send(JSON.stringify({id, method, params}));
		});
	}
	async eval(expression) {
		const reply = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
		if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
		return reply.result.value;
	}
	async until(expression, label, timeout = 30000) {
		const deadline = Date.now() + timeout;
		let last;
		while(Date.now() < deadline){
			last = await this.eval(expression).catch((error) => 'error: ' + error.message);
			if(last && !String(last).startsWith('error: '))return last;
			await pause(150);
		}
		throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)}`);
	}
	async move(x, y, buttons = 0) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, ...(buttons ? {button: 'left', buttons} : {})});
	}
	async press(x, y, clickCount = 1) {
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount});
	}
	async release(x, y, clickCount = 1) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount});
	}
	async click(x, y) {
		await this.move(x, y);
		await pause(80);
		await this.press(x, y);
		await pause(80);
		await this.release(x, y);
	}
	async double(x, y) {
		await this.move(x, y);
		await pause(80);
		for(const clickCount of [1, 2]){
			await this.press(x, y, clickCount);
			await pause(50);
			await this.release(x, y, clickCount);
			await pause(50);
		}
	}
	async drag(from, to, steps = 10) {
		await this.move(from.x, from.y);
		await pause(80);
		await this.press(from.x, from.y);
		for(let i = 1; i <= steps; i++){
			await this.move(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps, 1);
			await pause(30);
		}
		await this.release(to.x, to.y);
	}
	async easyDrag(from,to,button=0,mods=1,keyHeld=true){
		const key = mods===2 ? 'Control' : 'Alt';
		const code = key+'Left';
		const windowsVirtualKeyCode = mods===2 ? 17 : 18;
		const mouseButton = button===2 ? 'right' : 'left';
		const buttons = button===2 ? 2 : 1;
		if(keyHeld)await this.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code,windowsVirtualKeyCode,modifiers:mods});
		try{
			await this.send('Input.dispatchMouseEvent',{type:'mouseMoved',...from,modifiers:mods});
			await this.send('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:mouseButton,buttons,clickCount:1,modifiers:mods});
			for(let i=1;i<=10;i++){
				await this.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+(to.x-from.x)*i/10,y:from.y+(to.y-from.y)*i/10,button:mouseButton,buttons,modifiers:mods});
				await pause(35);
			}
			await this.send('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:mouseButton,buttons:0,clickCount:1,modifiers:mods});
		}finally{
			if(keyHeld)await this.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode,modifiers:0});
		}
	}

	// one keystroke as Chromium delivers it; MODS is a CDP modifier mask
	// (1 Alt, 2 Ctrl, 8 Shift)
	async key(key, mods = 0) {
		const named = {F3: ['F3',114], Tab: ['Tab', 9], ArrowDown: ['ArrowDown', 40], ArrowRight: ['ArrowRight', 39], ArrowLeft: ['ArrowLeft', 37], '`': ['Backquote', 192], '~': ['Backquote', 192], Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], F2: ['F2', 113], F10: ['F10', 121], Home: ['Home', 36], End: ['End', 35]}[key];
		const [code, keyCode, text] = named ?? [/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /[0-9]/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : '', key.toUpperCase().charCodeAt(0), key];
		const base = {key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: mods};
		const typed = text != null && !(mods & 3);
		await this.send('Input.dispatchKeyEvent', {type: typed ? 'keyDown' : 'rawKeyDown', ...base, ...(typed ? {text, unmodifiedText: text} : {})});
		await pause(30);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base});
		await pause(30);
	}
	async cycleKey(key, mods) {await this.key(key, mods);}
	async hold(key, down, mods) {
		const code = key + 'Left';
		const keyCode = {Alt:18,Control:17,Shift:16,Meta:91}[key];
		await this.send('Input.dispatchKeyEvent', {type:down?'rawKeyDown':'keyUp',key,code,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode,modifiers:mods});
	}
	async type(text) {
		for(const ch of text)await this.key(ch === '\n' ? 'Enter' : ch);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return '.parity/gtk-wm/' + name;
	}
}

const pass = (line) => console.log('PASS ' + line);
const errors = [];
let browser = null;
let profile = null;
let tab = null;
let firefox = null;

const startChromium = async () => {
	assert.notEqual(port, '9357', 'port 9357 is not this smoke\'s Chromium');
	try {
		await fetch(cdpUrl + '/json/version');
		throw Error(`something already listens on CDP port ${port}; this smoke starts its own Chromium`);
	} catch (error) {
		if(!String(error.message).includes('fetch failed'))throw error;
	}
	profile = mkdtempSync('/tmp/vbwm-');
	browser = spawn(chromium, [
		'--headless=new',
		`--remote-debugging-port=${port}`,
		'--remote-debugging-address=127.0.0.1',
		`--user-data-dir=${profile}`,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		`--window-size=${width},${height}`,
		'about:blank',
	], {stdio: 'ignore'});
	const deadline = Date.now() + 30000;
	while(Date.now() < deadline){
		try {
			const version = await (await fetch(cdpUrl + '/json/version')).json();
			if(version.webSocketDebuggerUrl)return;
		} catch {}
		await pause(200);
	}
	throw Error('Chromium did not open its CDP port');
};

const stopChromium = async () => {
	if(firefox){await firefox.stop(); firefox = null;}
	if(browser && browser.exitCode == null && browser.signalCode == null){
		const exited = new Promise((resolve) => browser.once('exit', resolve));
		browser.kill('SIGTERM');
		const timer = setTimeout(() => browser.kill('SIGKILL'), 5000);
		await exited;
		clearTimeout(timer);
	}
	if(profile)rmSync(profile, {recursive: true, force: true});
};

// a run that is stopped still ends its Chromium and deletes its profile
for(const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']){
	process.once(signal, () => {
		console.error(`FAIL stopped by ${signal}`);
		void stopChromium().finally(() => process.exit(1));
	});
}

// the GTK window manager's view of the session, the windows of one program
// (its identity, src/dom/nativeSession.ts) and the DOM of one GTK toplevel
const sessions = () => tab.eval('window.vibeosGtkWm.sessions()');
const app = async (appId) => {
	const session = (await sessions()).find((s) => s.appId === 'native-session');
	return session ? {...session, windows: session.windows.filter((w) => w.appId === appId)} : null;
};
const sessionFrame = 'document.querySelector("iframe.vo-native-session-frame")';
const sessionEval = (body) => tab.eval(`(() => { const f = ${sessionFrame}; const s = f && f.contentWindow.vibeosSession; if(!s)return null; ${body} })()`);
const running = async (name) => ((await sessionEval('return s.processes();')) ?? []).filter((p) => p.name === name).length;
// With a session manager (native-session, on by default) the failsafe
// session runs `Thunar --daemon`, which outlives each window it opens, as on
// an XFCE desktop. Count only the instances a launch started.
const launched = async (name) => ((await sessionEval('return s.processes();')) ?? []).filter((p) => p.name === name && !(p.argv ?? []).includes('--daemon')).length;
const windowOf = (id) => `document.querySelector('.vo-window[data-gtk-surface="${id}"]')`;
const domWindow = (id) => tab.eval(`(async () => {
	const w = ${windowOf(id)};
	if(!w)return null;
	const holder = w.querySelector('.vo-gtk-holder');
	const canvas = holder?.querySelector('canvas');
	const r = w.getBoundingClientRect();
	const h = holder.getBoundingClientRect();
	const c = canvas?.getBoundingClientRect();
	let corners = null;
	if(canvas){
		let source = canvas;
		if(canvas.vibeosSnapshot){
			const bitmap = await canvas.vibeosSnapshot(canvas.width, canvas.height);
			if(bitmap){
				source = document.createElement('canvas');
				source.width = bitmap.width;
				source.height = bitmap.height;
				source.getContext('2d').drawImage(bitmap, 0, 0);
				bitmap.close();
			}else source = null;
		}
		if(source){
			const ctx = source.getContext('2d');
			corners = [[0, 0], [source.width - 1, 0], [0, source.height - 1], [source.width - 1, source.height - 1]].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
		}
	}
	return {
		windowId: w.dataset.windowId,
		title: w.querySelector('.vo-window-title')?.textContent ?? '',
		icon: w.querySelector('.vo-title-icon')?.src ?? '',
		active: w.classList.contains('vo-active'),
		maximized: w.classList.contains('vo-maximized'),
		hidden: w.hidden,
		z: Number(w.style.zIndex),
		outer: {x: r.x, y: r.y, w: r.width, h: r.height},
		content: {x: h.x, y: h.y, w: h.width, h: h.height},
		// Layout/WM coordinates are CSS pixels. The canvas backing buffer is
		// intentionally devicePixelRatio times larger for sharp DPR2 painting.
		canvas: c ? {x: c.x, y: c.y, w: c.width, h: c.height,
			backing: {w: canvas.width, h: canvas.height}} : null,
		corners,
		focused: holder === document.activeElement,
	};
})()`);
// the center of a vibeOS titlebar button (minimize, maximize, close)
const button = (id, name) => tab.eval(`(() => { const b = ${windowOf(id)}?.querySelector('.vo-window-${name}'); if(!b)return null; const r = b.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`);
const clickButton = async (id, name) => {
	const at = await button(id, name);
	assert.ok(at, `the ${name} button of window ${id}`);
	await tab.click(at.x, at.y);
};
const until = (label, read, test, timeout = 30000) => (async () => {
	const deadline = Date.now() + timeout;
	let last;
	while(Date.now() < deadline){
		last = await read().catch((error) => ({error: error.message}));
		if(last && !last.error && test(last))return last;
		await pause(150);
	}
	throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)}`);
})();
// as JSON: CDP returns at most 100 elements of an array from the frame's realm by value
const frameLog = async () => JSON.parse((await sessionEval('return JSON.stringify(f.contentWindow.vibeosGtkLog || []);')) ?? '[]');
const hostFailures = async () => (await frameLog()).filter((e) => /^(vibeos-host|vibeos-session|kernel|kernel-fs): FAIL\b/.test(e) || /Aborted\(|RuntimeError/.test(e));
// the Broadway root's page origin: gtkWm's overlay layer, at the page corner
// under the native shell (the hidden HTML panel measures 0x0)
const origin0 = () => tab.eval('(() => { const r = document.querySelector(".vo-gtk-overlay:not(.vo-gtk-underlay)")?.getBoundingClientRect(); return {x: r ? r.x : 0, y: r ? r.y : 0}; })()');

// the freedesktop menu (src/dom/appRegistry.ts) files native programs under
// their upstream categories, and the runtimes under Development
const menuPaths = {
	'Thunar (native)': ['Accessories', 'Thunar File Manager'],
	'Terminal (native)': ['System', 'Xfce Terminal'],
	'Mousepad (native)': ['Accessories', 'Mousepad'],
	'Xfce Settings (native)': ['Settings', 'Settings Manager (native)'],
	'Application Finder (native)': ['Accessories', 'Application Finder'],
	'Notifications (native)': ['Settings', 'Notifications'],
};
const menuPath = (label) => menuPaths[label] ?? ['Development', label];
// the native session's entries join the menu once its upstream files are
// read (src/dom/nativeApplications.ts), so a fresh profile waits for them
const openFromMenu = (label) => until(`menu ${menuPath(label).join(' > ')}`, () => tab.eval(`(() => {
	const path = ${JSON.stringify(menuPath(label))};
	const find = (text) => [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
		.find(node => node.querySelector(':scope > .vo-menu-item > span')?.textContent === text);
	if(!path.every(find))return false;
	const menu = document.querySelector('.vo-application-menu');
	if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
	for(const text of path)find(text).querySelector(':scope > .vo-menu-item').click();
	return true;
})()`), (done) => done === true, 60000);

// a GTK toplevel of APPID that PREDICATE accepts, painted (opaque corners)
const waitWindow = (appId, predicate, label, timeout = 120000) => until(label, async () => {
	const session = await app(appId);
	const found = session?.windows.find(predicate);
	if(!found)return null;
	const dom = await domWindow(found.id);
	return dom ? {...found, dom} : null;
}, (w) => w != null, timeout);

// GTK drew the whole surface: a resized canvas is transparent until then
const painted = (d) => d.corners?.every((alpha) => alpha === 255);
// a menu overlay: the native desktop and panels are overlays too (shell set),
// and so is a tooltip left under the pointer (the panel's Applications
// button, 109x51); a menu with its items is taller
const isMenu = (o) => o.visible && !o.shell && o.height > 100;
// broadwayd's toplevel registry: the native panels (type hint 6, dock)
// and xfdesktop (7) next to the programs' windows
// The JS xfce4-panel (native-panel, default on) is vgtk DOM in WM dock
// mounts, listed here as dock toplevels; a dock reserves its edge
// (STATE_STRUTS) when the HTML workarea holds that inset.
const jsPanelDocks = () => tab.eval(`(() => {
	const style = getComputedStyle(document.querySelector('#vibeos-root'));
	const top = parseFloat(style.getPropertyValue('--vo-workarea-top')) || 0;
	return [...document.querySelectorAll('[data-wm-kind="dock"] [data-vgtk-shell-painted="panel"]')].filter(n => n.getClientRects().length).map((n, i) => {
		const r = n.getBoundingClientRect();
		const reserves = r.y <= 0 && r.width >= r.height && top > 0 && top <= r.y + r.height;
		return {id: 'js-dock-' + i, js: true, type_hint: 6, visible: true, listed: false, temp: false, state: reserves ? ${1 << 9} : 0, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height)};
	});
})()`);
const nativeToplevels = async () => [...JSON.parse(await tab.eval(`(() => { const f = ${sessionFrame}.contentWindow; return f.vibeosDisplay ? f.vibeosDisplay.toplevels() : f.vibeosDaemon.UTF8ToString(f.vibeosDaemon._broadway_wasm_toplevels_json()); })()`)), ...await jsPanelDocks()];
// the height the native top panel reserves when its "Reserve space on
// borders" is on (STATE_STRUTS, 1 << 9): maximized windows start below it
const topStrut = async () => (await nativeToplevels())
	.filter((t) => t.type_hint === 6 && t.visible && (t.state & (1 << 9)) !== 0 && t.y <= 0 && t.width >= t.height)
	.reduce((bottom, t) => Math.max(bottom, t.y + t.height), 0);
const inside = (r, area) => r.x >= area.x - 0.5 && r.y >= area.y - 0.5 && r.x + r.w <= area.x + area.w + 0.5 && r.y + r.h <= area.y + area.h + 0.5;


// VTE draws a filled block when the widget has focus and a hollow block
// otherwise. A fixed cursor shape and distinctive color isolate that paint
// from the terminal theme, font, titlebar and daemon's focus registry.
const cursorPaint = (id) => tab.eval(`(async () => {
	let c = ${windowOf(id)}?.querySelector('.vo-gtk-holder canvas');
	if(!c)return null;
	if(c.vibeosSnapshot){
		const bitmap = await c.vibeosSnapshot(c.width, c.height);
		if(!bitmap)return null;
		try {
			c = document.createElement('canvas');
			c.width = bitmap.width;
			c.height = bitmap.height;
			c.getContext('2d').drawImage(bitmap, 0, 0);
		} finally { bitmap.close(); }
	}
	const {width: w, height: h} = c;
	const pixels = c.getContext('2d').getImageData(0, 0, w, h).data;
	let count = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
	for(let y = 0; y < h; y++)for(let x = 0; x < w; x++){
		const i = (y * w + x) * 4;
		if(pixels[i] < 200 || pixels[i + 1] > 70 || pixels[i + 2] < 200 || pixels[i + 3] < 240)continue;
		count++;
		x0 = Math.min(x0, x); y0 = Math.min(y0, y);
		x1 = Math.max(x1, x); y1 = Math.max(y1, y);
	}
	return count ? {count, width: x1 - x0 + 1, height: y1 - y0 + 1, fill: count / ((x1 - x0 + 1) * (y1 - y0 + 1))} : null;
})()`);

const clickVisible = async (id, selector) => {
	const point = await tab.eval(`(() => {
		const node = ${windowOf(id)}?.querySelector(${JSON.stringify(selector)});
		if(!node)return null;
		const r = node.getBoundingClientRect();
		for(const y of [0.5, 0.25, 0.75, 0.1, 0.9])for(const x of [0.5, 0.25, 0.75, 0.1, 0.9]){
			const p = {x: r.left + x * r.width, y: r.top + y * r.height};
			if(node.contains(document.elementFromPoint(p.x, p.y)))return p;
		}
		return null;
	})()`);
	assert.ok(point, `visible ${selector} in GTK window ${id}`);
	await tab.click(point.x, point.y);
};

const testCursorFocus = async () => {
	const argv = ['xfce4-terminal', '--disable-server', '--title=WM focus probe', '--geometry=40x10+20+100',
		'--execute', '/bin/sh', '-c', "printf '\\033[2 q\\033]12;#ff00ff\\007\\033[2J\\033[H'; sleep 180"];
	const spawned = await sessionEval(`return s.spawn(${JSON.stringify(argv)});`);
	assert.ok(spawned?.pid > 0, 'started the terminal focus probe');
	const terminal = await waitWindow('native-terminal', (w) => w.title === 'WM focus probe', 'terminal cursor probe');
	await clickVisible(terminal.id, '.vo-gtk-holder');
	const solid = await until('VTE focused block cursor', () => cursorPaint(terminal.id), (p) => p.width >= 4 && p.height >= 8 && p.fill > 0.8, 15000).catch(async error => {
		console.error('Focus diagnostic', JSON.stringify({documentFocus: await tab.eval('document.hasFocus()'), activeElement: await tab.eval('document.activeElement?.outerHTML.slice(0,300)'), dom: {...await domWindow(terminal.id), icon: undefined}, gtk: await nativeToplevels()}));
		throw error;
	});
	await openFromMenu('Thunar (native)');
	const other = await waitWindow('native-thunar', (w) => w.title === 'user - Thunar', 'second GTK window for focus probe');
	await clickVisible(other.id, '.vo-titlebar');
	const hollow = await until('VTE unfocused hollow cursor', () => cursorPaint(terminal.id), (p) => p.width >= 4 && p.height >= 8 && p.fill < 0.65, 15000);
	await clickButton(other.id, 'close');
	await until('Thunar to close', () => tab.eval(`!${windowOf(other.id)}`), (r) => r === true);
	await clickVisible(terminal.id, '.vo-gtk-holder');
	const solidAgain = await until('VTE block cursor after refocus', () => cursorPaint(terminal.id), (p) => p.width >= 4 && p.height >= 8 && p.fill > 0.8, 15000);
	assert.equal(await tab.eval("window.vibeosApps.open('settings')"), true);
	const html = `document.querySelector('.vo-window[data-app-id="settings"]')`;
	await tab.until(`${html}?.classList.contains('vo-active')`, 'HTML settings active');
	const htmlHollow = await until('VTE hollow cursor while HTML app is active', () => cursorPaint(terminal.id), (p) => p.width >= 4 && p.height >= 8 && p.fill < 0.65, 15000);
	const close = await tab.eval(`(() => {const r = ${html}.querySelector('.vo-window-close').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
	await tab.click(close.x, close.y);
	await tab.until(`!${html}`, 'HTML settings closed');
	await clickVisible(terminal.id, '.vo-gtk-holder');
	const htmlRefocus = await until('VTE block cursor after HTML app closes', () => cursorPaint(terminal.id), (p) => p.width >= 4 && p.height >= 8 && p.fill > 0.8, 15000);
	pass(`VTE cursor fill on click, GTK focus loss and refocus, HTML focus loss and refocus: ${[solid,hollow,solidAgain,htmlHollow,htmlRefocus].map(p => p.fill.toFixed(2)).join(', ')}; measured actual client paint, not the WM registry`);
	await tab.key('c', 2);
	await until('terminal command to exit after Ctrl+C', () => tab.eval(`!${windowOf(terminal.id)}`), (r) => r === true, 30000);
};

// Clicking the real native desktop (not a second GTK or HTML window) must
// clear the terminal's client focus. Also exercise the interactive shell:
// after an actual sleep starts, Ctrl+C must reach the PTY and restore the
// prompt, not just close an application running a noninteractive command.
const testLiveTerminal = async () => {
	const baseline = process.env.VIBEOS_LIVE_BASELINE === '1';
	const launch = async (title, extra = []) => {
		const argv = ['xfce4-terminal', '--disable-server', '--title=' + title, '--geometry=40x10+20+100', ...extra];
		const {pid} = await sessionEval(`return s.spawn(${JSON.stringify(argv)});`);
		const terminal = await waitWindow('native-terminal', w => w.title === title, title);
		await clickVisible(terminal.id, '.vo-gtk-holder');
		return {pid, terminal};
	};
	const probe = await launch('Live focus probe', ['--execute', '/bin/sh', '-c',
		"printf '\\033[2 q\\033]12;#ff00ff\\007\\033[2J\\033[H'; sleep 180"]);
	const id = probe.terminal.id;
	await until('magenta cursor', ()=>cursorPaint(id), p=>p.width>=4 && p.height>=8, 10000);
	const initial = await cursorPaint(id);
	const point = await tab.eval(`(() => {
		for(const y of [innerHeight/2,innerHeight*.75,innerHeight*.25])
			for(const x of [innerWidth-40,innerWidth*.75,innerWidth/2]){
				const el=document.elementFromPoint(x,y);
				if(el?.dataset?.gtkShell==='desktop')return {x,y};
			}
		return null;
	})()`);
	assert.ok(point,'visible native desktop');
	await tab.click(point.x, point.y);
	await pause(400);
	const desktop = await cursorPaint(id);
	const desktopFocus = await tab.eval(`({active:document.activeElement?.outerHTML.slice(0,180),frame:${windowOf(id)}?.className})`);
	const desktopRegistry = await nativeToplevels();
	await clickVisible(id, '.vo-gtk-holder');
	await pause(300);
	const refocus = await cursorPaint(id);
	console.log('FOCUS',JSON.stringify({initial,desktop,refocus,desktopFocus,desktopRegistry:desktopRegistry.find(t=>t.id===id)}));
	await sessionEval(`return s.kill(${probe.pid},9);`);
	await until('focus probe closed', ()=>tab.eval(`!${windowOf(id)}`), r=>r===true, 10000);
	const {pid, terminal} = await launch('Live terminal probe');
	const transcript = () => sessionEval(`const k = s.kernel; return k.transcripts.map(t=>k.transcriptText(t)).reverse().find(t=>t.output.includes('dsh$ ')) ?? null;`);
	await until('interactive shell prompt', transcript, t => t.output.endsWith('dsh$ '), 30000);
	await tab.eval(`(() => {
		const f = ${sessionFrame}.contentWindow;
		window.__terminalProbe = {keys:[],wire:[],focus:[]};
		const info = el => ({tag:el?.tagName,cls:String(el?.className || ''),shell:el?.dataset?.gtkShell});
		for(const name of ['keydown','keyup','focusin','focusout'])document.addEventListener(name,e=>{
			const entry={name,key:e.key,ctrl:e.ctrlKey,target:info(e.target),active:info(document.activeElement)};
			window.__terminalProbe[name.startsWith('focus')?'focus':'keys'].push(entry);
		},true);
		const send = f.sendInput;
		f.sendInput = function(cmd,args){if(cmd==='k'||cmd==='K')window.__terminalProbe.wire.push({cmd,args,active:info(document.activeElement)});return send.call(this,cmd,args);};
	})()`);
	await tab.type('sleep 100\n');
	await until('sleep running', ()=>tab.eval(`[...(window.vibeosNativeHost?.processes() || []), ...(${sessionFrame}.contentWindow.vibeosSession.processes())]`), ps=>ps.some(p=>p.argv?.includes('100') && (p.name === 'sleep' || p.execPath?.endsWith('sleep') || p.argv.some(a=>a.includes('sleep')))), 15000).catch(async error=>{
		console.log('SLEEP DIAGNOSTIC', JSON.stringify({transcript:await transcript(),events:await tab.eval('window.__terminalProbe')}));
		throw error;
	});
	const before = await transcript();
	const started = Date.now();
	await tab.key('c',2);
	let interrupted;
	try {
		interrupted = await until('prompt after Ctrl+C', transcript,t=>t.output.length>before.output.length && t.output.endsWith('dsh$ '), 2000);
	} catch(error) { console.log('INTERRUPT TIMEOUT',error.message); }
	const elapsed = Date.now()-started;
	const after = await transcript();
	const diagnostic = await tab.eval('window.__terminalProbe');
	console.log('INTERRUPT',JSON.stringify({elapsed,prompt:!!interrupted,before:before.input.slice(-100),after:after?.input.slice(-100),output:after?.output.slice(-150),diagnostic,registry:(await nativeToplevels()).find(t=>t.id===terminal.id)}));
	if(!baseline){
		assert.ok(initial?.fill>.8 && desktop?.fill<.65 && refocus?.fill>.8,'cursor fills on focus, hollows on desktop click, fills on refocus');
		assert.ok(interrupted && elapsed<=2000,'Ctrl+C restored prompt within 2 s');
		assert.ok(after.input.slice(before.input.length).includes('\x03'),'VTE wrote ^C to PTY');
		pass(`terminal desktop focus and Ctrl+C prompt in ${elapsed} ms`);
	}
	await sessionEval(`return s.kill(${pid},9);`);
};

// Real panel handle drag, with the native panel's own xfconf property
// unlocked. Collect the wire and the process stderr even when the panel
// disappears before button release.
const testPanelDrag = async () => {
	const baseline = process.env.VIBEOS_PANEL_BASELINE === '1';
	const config = (args) => sessionEval(`return s.xfconfQuery(${JSON.stringify(['-c','xfce4-panel',...args])});`);
	const key = '/panels/panel-1/position-locked';
	const panel = async () => {
		const info = (await nativeToplevels()).find(t=>t.type_hint===6 && t.visible && t.width>=width/2);
		if(!info)return null;
		const dom = await tab.eval(`(() => {
			const c = [...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].find(c=>c.surface?.id===${info.id});
			if(!c)return null;
			const r=c.getBoundingClientRect(), ctx=c.getContext('2d');
			const pixels=ctx.getImageData(0,0,c.width,c.height).data;
			let opaque=0, hash=2166136261;
			for(let i=0;i<pixels.length;i+=4){if(pixels[i+3]>0)opaque++;hash=Math.imul(hash^pixels[i]^pixels[i+1]<<8^pixels[i+2]<<16^pixels[i+3]<<24,16777619);}
			return {x:r.x,y:r.y,w:r.width,h:r.height,opaque,hash,hit:document.elementFromPoint(r.x+7,r.y+r.height/2)===c};
		})()`);
		return {...info,dom};
	};
	const original = await until('native top panel',panel,p=>p.dom?.opaque>0 && p.y===0,30000);
	const pid = (await sessionEval('return s.processes();')).find(p=>p.name==='xfce4-panel')?.pid;
	assert.ok(pid,'native panel process exists');
	const unlock = await config(['-p',key,'-n','-t','bool','-s','false']);
	assert.equal(unlock?.code,0,'unlock native panel');
	await pause(500);
	const unlocked = await panel();
	console.log('PANEL BEFORE',JSON.stringify({pid,original,unlocked,locked:await config(['-p',key])}));
	assert.ok(unlocked.dom.hit,'unlocked panel handle is visible');
	await tab.eval(`(() => {
		const f=${sessionFrame}.contentWindow;
		window.__panelDrag={wire:[],dom:[]};
		const send=f.sendInput;
		f.sendInput=function(cmd,args){
			if(['m','b','B','e','l','w'].includes(cmd))window.__panelDrag.wire.push({cmd,args,grab:{...f.grab}});
			return send.call(this,cmd,args);
		};
		for(const type of ['pointerdown','pointerup','pointermove','gotpointercapture','lostpointercapture'])document.addEventListener(type,e=>window.__panelDrag.dom.push({type,x:e.clientX,y:e.clientY,id:e.target?.surface?.id,buttons:e.buttons}),true);
	})()`);
	await tab.shot('panel-drag-before.png');
	const from = {x:unlocked.dom.x+7,y:unlocked.dom.y+unlocked.dom.h/2};
	const to = {x:from.x,y:height-1};
	try {
		await tab.move(from.x,from.y);
		await tab.press(from.x,from.y);
		await pause(500);
		console.log('PANEL GRAB',JSON.stringify(await tab.eval(`({...(${sessionFrame}.contentWindow.grab)})`)));
		for(let i=1;i<=20;i++){
			await tab.move(from.x+(to.x-from.x)*i/20,from.y+(to.y-from.y)*i/20,1);
			await pause(70);
		}
		await tab.release(to.x,to.y);
		await pause(1200);
	} finally {
		const result = await panel().catch(()=>null);
		const alive = (await sessionEval('return s.processes();')).some(p=>p.pid===pid);
		const position = alive ? await config(['-p','/panels/panel-1/position']) : null;
		const stderr = (await sessionEval('return s.lines;')).filter(l=>l.includes('xfce4-panel['+pid+']') || l.includes('kernel: xfce4-panel'));
		const wire = await tab.eval('window.__panelDrag');
		const workarea = await tab.eval(`Object.fromEntries(['top','right','bottom','left'].map(e=>[e,document.querySelector('#vibeos-root').style.getPropertyValue('--vo-workarea-'+e)]))`);
		console.log('PANEL AFTER',JSON.stringify({result,alive,position,stderr,wire,workarea,errors}));
		await tab.shot('panel-drag-after.png').catch(()=>{});
		if(!baseline){
			assert.ok(alive,'same panel process survives the drag');
			assert.ok(result?.dom?.opaque>0 && result.y+result.height>=height-2,'panel painted at bottom edge');
			assert.ok(result.id===original.id,'same panel surface moved');
			assert.equal(position?.code,0,'panel stored its position');
			assert.match(position.stdout,/^p=8;/,'panel snapped to south center');
			assert.equal(workarea.top,'0px','old top strut released');
			assert.equal(workarea.bottom,result.height+'px','new bottom strut reserved');
			assert.ok(wire.wire.some(e=>e.cmd==='m' && e.args[1]===original.id && e.args[3]>height/2 && e.grab.window===original.id && !e.grab.implicit),'motion reaches the explicit panel grab');
			assert.ok(wire.wire.some(e=>e.cmd==='B' && e.args[1]===original.id),'button release reaches panel');
			assert.ok(!stderr.some(line=>/Bail out!|Gdk:ERROR|vibeos-proc: abort|exited with status/.test(line)),'no panel abort');
			assert.equal(await tab.eval(`(${sessionFrame}.contentWindow.grab.window == null)`),true,'pointer grab released');
			assert.deepEqual(errors,[],'no uncaught page errors');
			pass('unlocked native panel survived handle drag, snapped to bottom and painted');
		}
	}
};

const testCommandShortcuts = async () => {
	const query = args => sessionEval(`return s.xfconfQuery(${JSON.stringify(['-c','xfce4-keyboard-shortcuts',...args])});`);
	const listing = await query(['-lv']);
	assert.equal(listing.code,0);
	assert.match(listing.stdout,/commands\/default/);
	await tab.key('F3',1);
	await tab.until(`document.querySelector('.vo-window[data-app-id="native-appfinder"]') !== null || [...document.querySelectorAll('.vo-window-title')].some(e=>e.textContent.includes('Application Finder'))`,'Alt+F3 application finder',30000);
	pass('Alt+F3 starts native application finder');
	await tab.key('f',3);
	await waitWindow('native-thunar',w=>w.title.includes('Thunar'),'Ctrl+Alt+F file manager');
	pass('Ctrl+Alt+F starts file manager');
	await tab.key('l',4);
	await tab.until('!!document.querySelector(".vo-session-lock")','Super+L lock');
	await tab.eval('document.querySelector(".vo-session-lock .vo-session-primary").click()');
	await tab.until('!document.querySelector(".vo-session-lock")','unlock');
	pass('Super+L locks the desktop');
	const override='/commands/custom/override';
	const custom='/commands/custom/<Primary><Alt>b';
	try{
		assert.equal((await query(['-p',custom,'-n','-t','string','-s','xfce-open --launch WebBrowser'])).code,0);
		assert.equal((await query(['-p',override,'-n','-t','bool','-s','true'])).code,0);
		// Observe the real native xfconfd monitor; do not invoke the handler.
		await tab.until(`(async()=>{const u=performance.getEntriesByType('resource').map(e=>e.name).find(u=>u.includes('/src/dom/xfceCommandShortcuts.ts'));return u && (await import(u)).commandShortcuts()['<Primary><Alt>b']==='xfce-open --launch WebBrowser';})()`,'custom command applied',10000);
		await tab.key('b',3);
		await tab.until('!!document.querySelector(".vo-window[data-app-id=browser]")','custom command launches browser',10000);
		pass('native custom override triggers a newly bound command');
	}finally{
		await query(['-p',custom,'-r']);
		await query(['-p',override,'-r']);
	}
};

const testCycleFullscreen = async () => {
	const fullscreen = 'document.fullscreenElement === document.documentElement';
	const key = 'vibeos.fullscreenMode.optIn';
	const stored = () => tab.eval(`localStorage.getItem(${JSON.stringify(key)})`);
	assert.equal(await stored(), null);
	assert.equal(await tab.eval("localStorage.getItem('vibeos.fullscreenMode')"), oldFullscreen ? 'true' : null);
	await pause(500);
	assert.equal(await tab.eval(fullscreen),false,'the first trusted click must not enter fullscreen');
	assert.equal(await tab.eval('devicePixelRatio'),dpr);
	pass('fullscreen remains off after the first trusted click' + (oldFullscreen ? ' even with old default-on preference' : ' in a fresh profile'));

	// The first Escape from Firefox DOM fullscreen is reserved for the
	// browser. The native menu must receive it in the default windowed mode.
	await tab.click(50,13);
	const menu = list => list.some(t=>t.temp && t.visible && t.x<60 && t.height>100);
	await until('native Applications Menu open',nativeToplevels,menu,15000);
	assert.equal(await tab.eval('document.hasFocus()'),true);
	await tab.eval(`(()=>{window.wmEscapeTrace=[];for(const type of ['keydown','keyup'])document.addEventListener(type,e=>{if(e.key==='Escape')wmEscapeTrace.push({type:e.type,trusted:e.isTrusted,fullscreen:!!document.fullscreenElement})},true)})()`);
	await tab.key('Escape');
	await until('native Applications Menu closes on one Escape',nativeToplevels,list=>!menu(list),10000);
	assert.deepEqual(await tab.eval('wmEscapeTrace'),[
		{type:'keydown',trusted:true,fullscreen:false},
		{type:'keyup',trusted:true,fullscreen:false},
	]);
	pass('native panel menu receives a single trusted Escape in windowed mode');

	assert.equal(await tab.eval("window.vibeosApps.open('settings')"), true);
	const settings = 'document.querySelector(".vo-window[data-app-id=settings]")';
	await tab.until('!!'+settings, 'settings');
	const checkbox = `[...${settings}.querySelectorAll('label')].find(e=>e.textContent.includes('Fullscreen desktop mode')).querySelector('input')`;
	assert.equal(await tab.eval(checkbox+'.checked'),false);
	const toggle = async () => {
		const point = await tab.eval(`(()=>{const e=${checkbox};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
		await tab.click(point.x,point.y);
	};
	await toggle();
	await tab.until(`localStorage.getItem(${JSON.stringify(key)}) === 'true'`,'explicit opt-in');
	await tab.click(60,100);
	await tab.until(fullscreen, 'fullscreen after explicit opt-in', 10000);
	pass('explicitly enabled fullscreen enters on a trusted desktop interaction');
	await tab.eval('document.exitFullscreen()');
	await tab.until('!document.fullscreenElement', 'exit fullscreen');
	await tab.click(60, 100);
	await tab.until(fullscreen, 'fullscreen reentry', 10000);
	pass('opted-in fullscreen reentered on next trusted desktop click');
	await toggle();
	await tab.until('!document.fullscreenElement', 'fullscreen mode disabled in settings');
	assert.equal(await stored(), 'false');
	await tab.click(60,100);
	await pause(500);
	assert.equal(await tab.eval(fullscreen),false);
	await tab.eval(`${settings}.querySelector('.vo-window-close').click()`);
	pass('fullscreen setting persists and disabling it stops reentry');
	await openFromMenu('Thunar (native)');
	const native = await waitWindow('native-thunar', w => w.title === 'user - Thunar', 'Thunar for cycling');
	assert.equal(await tab.eval("window.vibeosApps.open('browser')"), true);
	const html = 'document.querySelector(".vo-window[data-app-id=browser]")';
	await tab.until('!!'+html, 'browser window');
	const active = id => `document.querySelector('.vo-window.vo-active')?.dataset.appId === ${JSON.stringify(id)}`;
	const popup = 'document.querySelector(".vo-xfwm-tabwin")';
	await tab.until(active('browser'),'HTML active');
	await tab.hold('Control',true,2);
	await tab.hold('Alt',true,3);
	await tab.cycleKey('`',3);
	await tab.until('!!'+popup,'alternate cycle popup',5000);
	const selected = await tab.eval(`${popup}.querySelector('.vo-selected')?.outerHTML`);
	await tab.cycleKey('ArrowRight',3);
	assert.notEqual(await tab.eval(`${popup}.querySelector('.vo-selected')?.outerHTML`),selected);
	await tab.cycleKey('Escape',3);
	await tab.until('!'+popup,'Escape cancels cycle');
	await tab.hold('Alt',false,2);
	await tab.hold('Control',false,0);
	assert.equal(await tab.eval(active('browser')),true);
	await tab.hold('Control',true,2);
	await tab.hold('Alt',true,3);
	await tab.cycleKey('`',3);
	await tab.hold('Alt',false,2);
	await tab.hold('Control',false,0);
	await tab.until(active('native-thunar'),'alternate cycle commits on modifier release',5000);
	pass('alternate Ctrl+Alt+grave cycle from HTML: arrows, Escape cancel, release commits to native window');
	await clickVisible(native.id,'.vo-gtk-holder');
	await tab.hold('Alt',true,1);
	await tab.cycleKey('Tab',1);
	await tab.until('!!'+popup,'Alt+Tab from GTK',5000);
	await tab.hold('Alt',false,0);
	await tab.until(active('browser'),'Alt+Tab commits to HTML',5000);
	pass('Alt+Tab from native GTK canvas');
	await tab.eval(`(()=>{const f=document.createElement('iframe');f.id='cycle-probe';f.srcdoc='<input autofocus>';f.style.cssText='position:absolute;inset:50px 0 0;width:100%;height:80%;z-index:10000';${html}.querySelector('.vo-window-content').append(f);})()`);
	await tab.until('!!document.querySelector("#cycle-probe")?.contentDocument?.querySelector("input")','iframe ready');
	const point = await tab.eval('(()=>{const r=document.querySelector("#cycle-probe").getBoundingClientRect();return {x:r.left+30,y:r.top+15}})()');
	await tab.click(point.x,point.y);
	await tab.until('document.activeElement?.id === "cycle-probe"','iframe focus');
	await tab.hold('Alt',true,1);
	await tab.cycleKey('Tab',1);
	await tab.until('!!'+popup,'cycle from iframe',5000);
	await tab.hold('Alt',false,0);
	await tab.until(active('native-thunar'),'iframe Alt+Tab commits',5000);
	pass('Alt+Tab from accessible iframe document');
};

// Real native and HTML launches, with the upstream threshold and both modes.
const testPlacement = async () => {
	const configure = (ratio,mode='center') => tab.eval(`(async()=>{const {xfconf}=await import('/src/dom/xfconf.ts');xfconf.setProperty('xfwm4','/general/placement_ratio',${ratio});xfconf.setProperty('xfwm4','/general/placement_mode',${JSON.stringify(mode)});})()`);
	const area = await tab.eval(`(()=>{const s=getComputedStyle(document.querySelector('#vibeos-root'));const n=e=>parseFloat(s.getPropertyValue('--vo-workarea-'+e))||0;return {x:n('left'),y:n('top'),width:innerWidth-n('left')-n('right'),height:innerHeight-n('top')-n('bottom')}})()`);
	const html = () => tab.eval(`[...document.querySelectorAll('.vo-window:has(.vo-app-demo)')].map(w=>{const r=w.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})`);
	const near = (a,b) => Math.abs(a-b)<=1;
	const centered = r => near(r.x,area.x+Math.max(0,(area.width-r.w)/2)) && near(r.y,area.y+Math.max(0,(area.height-r.h)/2));
	const inside = r => r.x>=area.x-1 && r.y>=area.y-1 && r.x+r.w<=area.x+area.width+1 && r.y+r.h<=area.y+area.height+1;
	const distinct = rects => new Set(rects.map(r=>r.x+','+r.y)).size;
	const intersections = (a,b) => Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
	await configure(100);
	assert.equal(await tab.eval("window.vibeosApps.open('windowtest')"),true);
	await tab.until("!!document.querySelector('.vo-app-demo')",'centered HTML window');
	const htmlCenter = (await html())[0];
	await tab.eval("document.querySelector('.vo-window:has(.vo-app-demo) .vo-window-close').click()");
	await configure(0);
	for(let i=0;i<3;i++){
		assert.equal(await tab.eval("window.vibeosApps.open('windowtest')"),true);
		await tab.until(`document.querySelectorAll('.vo-app-demo').length===${i+1}`,'smart HTML window '+i);
	}
	const htmlSmart = await html();
	await tab.shot('placement-html.png');
	await tab.eval("document.querySelectorAll('.vo-window:has(.vo-app-demo) .vo-window-close').forEach(b=>b.click())");
	await configure(100);
	const native = [];
	for(let i=0;i<3;i++){
		if(i===1)await configure(0);
		const title = 'Placement probe '+i;
		const spawned = await sessionEval(`return s.spawn(${JSON.stringify(['xfce4-terminal','--disable-server','--title='+title,'--geometry=40x10'])});`);
		assert.ok(spawned?.pid>0);
		const w = await waitWindow('native-terminal',w=>w.title===title,title);
		await pause(500);
		native.push({id:w.id,...(await domWindow(w.id)).outer});
	}
	const gtkRects = await Promise.all(native.map(async w=>({...((await domWindow(w.id)).outer),id:w.id})));
	console.log('Placement geometry',JSON.stringify({area,htmlCenter,htmlSmart,gtkRects}));
	await tab.shot('placement-gtk.png');
	assert.ok(centered(htmlCenter),'HTML ratio 100 centers the frame');
	assert.ok(htmlSmart.every(inside) && distinct(htmlSmart)===3,'three smart HTML frames occupy distinct positions in the workarea');
	assert.ok(htmlSmart.every((a,i)=>htmlSmart.slice(0,i).every(b=>intersections(a,b)===0)),'smart HTML frames avoid overlap when room permits');
	assert.ok(centered(gtkRects[0]),'GTK ratio 100 centers the frame');
	assert.ok(gtkRects.every(inside) && distinct(gtkRects)===3,'three GTK frames occupy distinct positions in the workarea');
	pass('placement: centered and smart HTML/GTK windows, workarea and non-overlap');
	for(const w of native)await clickButton(w.id,'close');
	await configure(20,'mouse');
	await tab.move(area.x+area.width*0.75,area.y+area.height*0.6);
	const modes = await tab.eval(`(async()=>{const {xfwmPlace}=await import('/src/dom/xfwmBehavior.ts');const area=${JSON.stringify(area)};return {small:xfwmPlace(100,100,area,[]),large:xfwmPlace(area.width-100,area.height-100,area,[])}})()`);
	assert.ok(near(modes.small.x,area.x+area.width*0.75-50) && near(modes.small.y,area.y+area.height*0.6-50),'small window follows mouse');
	assert.deepEqual(modes.large,{x:area.x,y:area.y},'large window still uses smart placement in mouse mode');
	await configure(20);
	pass('placement: ratio selects mouse for small windows and smart placement for large windows');
};

const testWmHost = async () => {
	await tab.eval(`(async()=>{window.wmProbe=(await import('/src/dom/wmHost.ts')).getWmHost();window.wmEvents=[];window.wmDisplays=[];wmProbe.windows.subscribe(e=>wmEvents.push(e));wmProbe.display.subscribe(e=>wmDisplays.push(e));})()`);
	const snapshot = () => tab.eval('wmProbe.snapshot()');
	await openFromMenu('Thunar (native)');
	const native = await waitWindow('native-thunar', w => w.title === 'user - Thunar','WM host Thunar');
	assert.equal(await tab.eval("window.vibeosApps.open('browser')"), true);
	await tab.until('!!document.querySelector(".vo-window[data-app-id=browser]")','HTML window');
	const ids = await tab.eval(`({gtk:document.querySelector('.vo-window[data-gtk-surface="${native.id}"]').dataset.windowId,html:document.querySelector('.vo-window[data-app-id=browser]').dataset.windowId})`);
	await tab.until(`wmEvents.some(e=>e.type==='added'&&e.window.id===${JSON.stringify(ids.gtk)})&&wmEvents.some(e=>e.type==='added'&&e.window.id===${JSON.stringify(ids.html)})`,'both added events');
	const info = id => snapshot().then(s=>s.windows.find(w=>w.id===id));
	const gtk = await info(ids.gtk), html = await info(ids.html);
	assert.ok(gtk.pid > 0 && gtk.width > 0 && html.width > 0);
	assert.notEqual(gtk.id,html.id);
	const action = (name,...args) => tab.eval(`wmProbe.windows[${JSON.stringify(name)}](...${JSON.stringify(args)}).then(()=>true)`);
	await action('activate',ids.gtk);
	await tab.until(`wmProbe.windows.list().some(w=>w.id===${JSON.stringify(ids.gtk)}&&w.active)`,'GTK activate');
	await action('minimize',ids.gtk);
	assert.equal((await info(ids.gtk)).minimized,true);
	await action('unminimize',ids.gtk);
	assert.equal((await info(ids.gtk)).minimized,false);
	await action('maximize',ids.html);
	assert.equal((await info(ids.html)).maximized,true);
	await action('maximize',ids.html);
	assert.equal((await info(ids.html)).maximized,true);
	await action('unmaximize',ids.html);
	assert.equal((await info(ids.html)).maximized,false);
	pass('WM host: stable GTK/HTML IDs, PID, activation, minimize/unminimize and maximize/unmaximize');
	if((await snapshot()).workspaces.length < 2){
		await tab.eval("(async()=>{const {xfconf}=await import('/src/dom/xfconf.ts');xfconf.setProperty('xfwm4','/general/workspace_count',2)})()");
		await tab.until('wmProbe.windows.listWorkspaces().length >= 2','second workspace');
	}
	const start = await snapshot();
	const destination = (start.workspace+1)%start.workspaces.length;
	await action('moveToWorkspace',ids.gtk,destination);
	await tab.until(`wmProbe.windows.list().some(w=>w.id===${JSON.stringify(ids.gtk)}&&w.workspace===${destination})`,'workspace move');
	await action('activateWorkspace',destination);
	await tab.until(`wmEvents.some(e=>e.type==='workspace-changed'&&e.workspace===${destination})`,'workspace event');
	await action('activateWorkspace',start.workspace);
	await action('moveToWorkspace',ids.gtk,start.workspace);
	pass('WM host: workspace actions and ordered workspace events');
	await action('minimize',ids.gtk);
	await action('showDesktop',true);
	assert.equal((await snapshot()).showingDesktop,true);
	assert.equal((await info(ids.html)).minimized,true);
	await tab.until("wmEvents.some(e=>e.type==='showing-desktop-changed'&&e.showing)",'show desktop event');
	await action('showDesktop',true);
	await action('showDesktop',false);
	assert.equal((await info(ids.gtk)).minimized,true);
	assert.equal((await info(ids.html)).minimized,false);
	await tab.until("wmEvents.some(e=>e.type==='showing-desktop-changed'&&!e.showing)",'restore desktop event');
	pass('WM host: idempotent show desktop preserves previously minimized windows');
	const before = await tab.eval('wmProbe.display.monitors()[0]');
	const reserved = Math.max(before.workarea.y+70,100);
	await tab.eval(`(()=>{const d=wmProbe.display;const id=d.activeMonitor();window.removeDock=d.mountDock('probe-dock',document.createElement('div'),id);window.removeDesktop=d.mountDesktop('probe-desktop',document.createElement('div'),id);window.removePopup=d.mountPopup('probe-popup',document.createElement('div'),id);d.setStrut('probe-dock',{monitorId:id,edge:'top',size:${reserved},start:0,end:${before.width}})})()`);
	await tab.until(`wmDisplays.some(m=>m[0].workarea.y===${reserved})`,'display workarea event');
	await action('maximize',ids.html);
	const maximized = await info(ids.html);
	assert.equal(maximized.y,reserved);
	assert.equal(maximized.width,before.workarea.width);
	assert.equal((await tab.eval('wmProbe.display.monitors()[0]')).height,before.height);
	assert.equal(await tab.eval('document.querySelectorAll("[data-wm-mount]").length'),3);
	await tab.eval('(()=>{removeDock();removeDesktop();removePopup()})()');
	await tab.until(`wmProbe.display.monitors()[0].workarea.y===${before.workarea.y}`,'strut removed');
	assert.equal((await info(ids.html)).y,before.workarea.y);
	assert.equal(await tab.eval('document.querySelectorAll("[data-wm-mount]").length'),0);
	pass('WM host: dock struts change workarea and maximized bounds, unmount restores; desktop/popup mounts');
	await action('close',ids.html);
	await tab.until(`wmEvents.some(e=>e.type==='removed'&&e.id===${JSON.stringify(ids.html)})`,'HTML removed event');
	assert.equal(await tab.eval(`wmProbe.windows.activate(${JSON.stringify(ids.html)}).then(()=>false,()=>true)`),true);
	await action('unminimize',ids.gtk);
	await action('close',ids.gtk);
	await tab.until(`wmEvents.some(e=>e.type==='removed'&&e.id===${JSON.stringify(ids.gtk)})`,'GTK removed event');
	pass('WM host: removed events and unknown window rejection');
};

// A shell canvas can own keyboard focus while its GTK menu is open.
// Compare the device-pixel strip below the panel with the same scene
// without a browser outline. This preserves the actual GTK buffer, dock
// shadow, popup and window geometry, instead of hiding the panel.
const testPanelLine = async () => {
	const label = (firefox ? 'firefox' : 'chromium') + '-' + dpr;
	const baseline = process.env.VIBEOS_PANEL_LINE_BASELINE === '1';
	assert.equal(await tab.eval('devicePixelRatio'), dpr);
	const geometry = async () => tab.eval(`(() => {
		const p = [...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].find(c=>{const r=c.getBoundingClientRect();return r.top===0 && r.width>=innerWidth/2 && r.height>0;});
		const d = document.querySelector('canvas[data-gtk-shell="desktop"]');
		if(!p || !d)return null;
		const r=p.getBoundingClientRect(), dr=d.getBoundingClientRect();
		const check=c=>{
			const im=c.surface?.imageData;
			if(!im || !c.width || !c.height)return null;
			const h=Math.min(im.height,c.height), w=Math.min(im.width,c.width);
			const y=c===d ? Math.min(h-1,Math.round(r.bottom*c.height/dr.height)) : h-1;
			const canvas=c.getContext('2d').getImageData(0,y,w,1).data;
			const row=im.data.subarray(y*im.width*4,y*im.width*4+w*4);
			let differences=0, opaque=0;
			for(let i=0;i<w*4;i+=4){
				if(row[i+3]!==255)continue;
				opaque++;
				if(canvas[i]!==row[i]||canvas[i+1]!==row[i+1]||canvas[i+2]!==row[i+2]||canvas[i+3]!==row[i+3])differences++;
			}
			return {width:c.width,height:c.height,decodedWidth:im.width,decodedHeight:im.height,y,opaque,differences};
		};
		const css=getComputedStyle(p);
		return {panel:{id:p.surface?.id,x:r.x,y:r.y,w:r.width,h:r.height,shadow:css.boxShadow,outline:css.outline,outlineOffset:css.outlineOffset,focus:document.activeElement===p,focusVisible:p.matches(':focus-visible'),buffer:check(p)},desktop:{x:dr.x,y:dr.y,w:dr.width,h:dr.height,buffer:check(d)},scale:devicePixelRatio};
	})()`);
	const start=await until('top panel and desktop',geometry,g=>g?.panel?.buffer?.opaque>0 && g.desktop.w===width,30000);
	console.log('PANEL GEOMETRY',JSON.stringify(start));
	const results=[];
	const frame=()=>tab.eval('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
	const capture=async name=>{
		const geo=await geometry();
		assert.ok(geo?.panel.buffer?.opaque>0,'painted top panel');
		const panel=geo.panel;
		const prefix=(baseline?'ref-':'fixed-')+label+'-'+name;
		const actualName=prefix+'.png';
		const controlName=prefix+'-no-outline.png';
		await tab.shot(actualName);
		const previous=await tab.eval(`(()=>{const c=[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].find(c=>c.surface?.id===${panel.id});const old=[c.style.getPropertyValue('outline'),c.style.getPropertyPriority('outline')];c.style.setProperty('outline','none','important');return old;})()`);
		try {
			await frame();
			await tab.shot(controlName);
		} finally {
			await tab.eval(`(()=>{const c=[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].find(c=>c.surface?.id===${panel.id});if(c)c.style.setProperty('outline',...${JSON.stringify(previous)});return true;})()`);
			await frame();
		}
		const actual=decodePng(await readFile(join(shots,actualName)));
		const control=decodePng(await readFile(join(shots,controlName)));
		assert.equal(actual.width,control.width);
		assert.equal(actual.height,control.height);
		assert.equal(actual.width,Math.round(width*dpr),'screenshot device width');
		const edge=(panel.y+panel.h)*dpr;
		const left=Math.max(0,Math.ceil(panel.x*dpr)), right=Math.min(actual.width,Math.floor((panel.x+panel.w)*dpr));
		const rows=[];
		for(let y=Math.floor(edge);y<Math.ceil(edge+4*dpr);y++){
			let changed=0, lighter=0, white=0, maxRun=0,run=0;
			for(let x=left;x<right;x++){
				const at=(y*actual.width+x)*4;
				const pix=actual.data.subarray(at,at+4), ref=control.data.subarray(at,at+4);
				if(!pix.equals(ref)){
					changed++;
					const delta=pix[0]+pix[1]+pix[2]-ref[0]-ref[1]-ref[2];
					if(delta>0)lighter++;
					if(pix[0]>=245&&pix[1]>=245&&pix[2]>=245&&delta>0){white++;run++;maxRun=Math.max(maxRun,run);}
					else run=0;
				}else run=0;
			}
			rows.push({y,changed,lighter,white,maxRun});
		}
		const result={name,rows,panel:panel.buffer,desktop:geo.desktop.buffer,outline:panel.outline,outlineOffset:panel.outlineOffset,focus:panel.focus,focusVisible:panel.focusVisible};
		results.push(result);console.log('PANEL ROW',JSON.stringify(result));
	};
	await capture('idle');
	for(const x of [30,100,240,640,1100,1250]){
		await tab.move(x,start.panel.h/2);await pause(100);await tab.move(x,start.panel.h+70);await pause(100);
	}
	await capture('hover');
	await tab.click(45,start.panel.h/2);await pause(350);
	await capture('menu-open');
	// The CSS rule must not change DOM focus or GTK's own keyboard input.
	// The focused temporary menu is not in the daemon's toplevel registry,
	// but the Broadway wire still carries its key events.
	const menuState=()=>tab.eval(`(()=>{const f=${sessionFrame}.contentWindow;return Object.values(f.surfaces).filter(s=>s?.isTemp&&s.visible&&s.height>100).map(s=>s.id);})()`);
	const menus=await menuState();
	assert.ok(menus.length>0,'real GTK panel menu opened');
	assert.equal((await geometry()).panel.focus,true,'panel canvas owns keyboard for its menu');
	await tab.eval(`(()=>{const f=${sessionFrame}.contentWindow;window.__panelKeys=[];const send=f.sendInput;f.sendInput=function(cmd,args){if(cmd==='k'||cmd==='K')window.__panelKeys.push({cmd,args,focus:document.activeElement?.dataset?.gtkShell});return send.call(this,cmd,args);};return true;})()`);
	await tab.key('Tab');
	await tab.key('ArrowDown');
	await tab.key('Escape');
	const keys=await tab.eval('window.__panelKeys');
	console.log('PANEL KEYBOARD',JSON.stringify({menus,after:await menuState(),keys}));
	for(const keyval of [65289,65364,65307])for(const cmd of ['k','K']) {
		assert.ok(keys.some(k=>k.cmd===cmd && k.args[0]===keyval && k.focus==='panel'),'panel forwarded '+cmd+' '+keyval);
	}
	await until('GTK panel menu closed by Escape',menuState,m=>m.length===0,5000);
	await tab.click(width-50,height/2);await pause(250);
	await capture('menu-closed');
	const spawned=await sessionEval("return s.spawn(['thunar']);");
	const win=await waitWindow('native-thunar',w=>w.title.includes('Thunar'),'Thunar for move',60000);
	const dom=await domWindow(win.id);
	const from={x:dom.outer.x+60,y:dom.outer.y+15};
	await tab.drag(from,{x:from.x+140,y:start.panel.h+16});
	await pause(300);await capture('window-moved');
	await tab.key('F10',1);await pause(350);await capture('maximized');
	await sessionEval(`return s.kill(${spawned.pid},9);`);
	await pause(300);await capture('window-closed');
	const changed=results.reduce((n,r)=>n+r.rows.reduce((sum,row)=>sum+row.changed,0),0);
	console.log('PANEL SUMMARY',JSON.stringify({label,changed,results,errors,failures:await hostFailures()}));
	assert.ok(results.every(r=>r.panel.differences===0 && r.desktop?.differences===0),'opaque backing buffer matches canvas at panel boundary');
	assert.deepEqual(await hostFailures(),[]);
	assert.deepEqual(errors,[]);
	if(baseline){
		console.log('BASELINE outline pixel differences',changed,label);
		return;
	}
	assert.equal(changed,0,'no browser outline pixels below the panel (exact RGBA)');
	pass('panel bottom strip '+label);
};

try {
	await mkdir(shots, {recursive: true});
	if(process.env.VIBEOS_WM_BROWSER === 'firefox'){
		firefox = await startFirefox({port,width,height,onError: error => errors.push(error)});
		tab = Object.assign(Object.create(Session.prototype), {
			eval: firefox.evaluate,
			move: firefox.move,
			press: firefox.press,
			release: firefox.release,
			key: firefox.key,
			hold: firefox.hold,
			cycleKey: firefox.cycleKey,
			easyDrag: firefox.easyDrag,
			shot: async name => {
				const {data} = await firefox.send('browsingContext.captureScreenshot', {context:firefox.context});
				await writeFile(join(shots, name), Buffer.from(data, 'base64'));
				return '.parity/gtk-wm/' + name;
			},
			send: async (method,params) => {
				if(method !== 'Emulation.setDeviceMetricsOverride')throw Error(`unsupported BiDi adapter command ${method}`);
				return firefox.send('browsingContext.setViewport', {context:firefox.context,viewport:{width:params.width,height:params.height},devicePixelRatio:1});
			},
		});
		await firefox.send('browsingContext.setViewport', {context:firefox.context,viewport:{width,height},devicePixelRatio:dpr});
		await firefox.send('browsingContext.activate', {context:firefox.context});
		if(oldFullscreen)await firefox.send('script.addPreloadScript',{functionDeclaration:seedOldFullscreen});
		await firefox.send('browsingContext.navigate', {context:firefox.context,url:origin,wait:'complete'});
	}else{
		await startChromium();
		const created = await fetch(cdpUrl + '/json/new?about:blank', {method: 'PUT'});
		assert.ok(created.ok, 'Chromium CDP unavailable');
		tab = await Session.connect((await created.json()).webSocketDebuggerUrl);
		tab.on((message) => {
			if(message.method === 'Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		});
		await tab.send('Page.enable');
		await tab.send('Page.bringToFront');
		await tab.send('Runtime.enable');
		await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: dpr, mobile: false});
		if(oldFullscreen)await tab.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+seedOldFullscreen+')()'});
		await tab.send('Page.navigate', {url: origin});
	}
	await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot');
	await tab.until('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")', 'native shell takeover and boot screen removal', 180000);
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	if(firefox)await firefox.focusContent();
	else await tab.click(width-30,height/2);
	assert.equal(await tab.eval('document.hasFocus()'), true, 'browser content has real keyboard focus');
	assert.equal(await tab.eval('crossOriginIsolated'), true, 'vibeOS page must be cross-origin isolated');
	assert.equal(await tab.eval('window.vibeosGtkWm?.version'), 1, 'window.vibeosGtkWm');
	// fresh stores, so the run does not depend on an earlier one
	for(const db of ['vibeos-session-home'])await tab.eval(`new Promise((resolve) => { const r = indexedDB.deleteDatabase(${JSON.stringify(db)}); r.onsuccess = r.onerror = r.onblocked = () => resolve(true); })`);

	if(process.env.VIBEOS_REQUIRE_DISPLAY_WORKER === '1') {
		assert.equal(await sessionEval('return !!f.contentWindow.vibeosDisplay && !f.contentWindow.vibeosDaemon;'), true, 'the Worker renderer, not the page fallback');
		assert.ok((await frameLog()).includes('vibeos-host: raw Broadway buffers enabled'), 'raw Broadway diff mode');
	}

	if(process.env.VIBEOS_PANEL_LINE === '1'){
		await testPanelLine();
	}else if(process.env.VIBEOS_PANEL_DRAG === '1'){
		await testPanelDrag();
	}else if(process.env.VIBEOS_LIVE_TERMINAL === '1'){
		await testLiveTerminal();
	}else if(process.env.VIBEOS_PLACEMENT_ONLY === '1'){
		await testPlacement();
		assert.deepEqual(await hostFailures(), [], 'session host failures');
		assert.deepEqual(errors, [], 'uncaught errors on the page');
	}else if(process.env.VIBEOS_WM_HOST_ONLY === '1'){
		await testWmHost();
		assert.deepEqual(errors, [], 'uncaught errors on the page');
	}else if(process.env.VIBEOS_COMMAND_ONLY === '1'){
		await testCommandShortcuts();
		assert.deepEqual(errors, [], 'uncaught errors on the page');
	}else if(process.env.VIBEOS_CYCLE_ONLY === '1'){
		await testCycleFullscreen();
		assert.deepEqual(errors, [], 'uncaught errors on the page');
	}else if(process.env.VIBEOS_EASY_CLICK_ONLY === '1'){
		await openFromMenu('Thunar (native)');
		const native = await waitWindow('native-thunar', w => w.title === 'user - Thunar', 'Thunar for easy_click');
		await verifyEasyClick(tab, `.vo-window[data-gtk-surface="${native.id}"]`);
		assert.deepEqual(await hostFailures(), [], 'session host failures');
		assert.deepEqual(errors, [], 'uncaught errors on the page');
	}else{
	await testCursorFocus();
	if(process.env.VIBEOS_FOCUS_ONLY === '1'){
		assert.deepEqual(await hostFailures(), [], 'session host failures');
		assert.deepEqual(errors, [], 'uncaught errors on the page');
	} else {
	// 1. Thunar: one vibeOS window with Thunar's title, a taskbar entry, no
	// GTK titlebar, and no vibeOS window for the session frame
	const started = Date.now();
	await openFromMenu('Thunar (native)');
	let thunar = await waitWindow('native-thunar', (w) => w.title === 'user - Thunar', 'Thunar\'s "user - Thunar" window');
	const frameState = await tab.eval(`(() => { const f = document.querySelector('iframe.vo-native-session-frame'); const r = f.getBoundingClientRect(); return {visibility: getComputedStyle(f).visibility, w: r.width, h: r.height, inWindow: !!f.closest('.vo-window'), isolated: f.contentWindow.crossOriginIsolated}; })()`);
	assert.deepEqual(frameState, {visibility: 'hidden', w: 1, h: 1, inWindow: false, isolated: true}, 'the hidden session frame');
	assert.equal(await tab.eval('document.querySelectorAll(".vo-native-gtk").length'), 0, 'no vibeOS window hosts the runtime page');
	const area = await origin0();
	const root = (await app('native-thunar')).root;
	assert.deepEqual(root, {width, height: height - area.y}, 'the Broadway root is the desktop area');
	// Thunar logs nothing when its icon view is filled
	await pause(2500);
	thunar = await waitWindow('native-thunar', (w) => w.id === thunar.id, 'Thunar');
	let dom = thunar.dom;
	assert.equal(dom.title, 'user - Thunar', 'the vibeOS title is the GTK title');
	assert.ok(dom.active && dom.focused, `the new window is active and has the keyboard focus: ${JSON.stringify(dom)}`);
	assert.deepEqual([thunar.x, thunar.y], [Math.round(dom.content.x - area.x), Math.round(dom.content.y - area.y)], 'GTK knows where its content is');
	assert.deepEqual([dom.canvas.x, dom.canvas.y, dom.canvas.w, dom.canvas.h], [dom.content.x, dom.content.y, dom.content.w, dom.content.h], 'the surface fills the vibeOS content exactly');
	assert.deepEqual([dom.canvas.backing.w, dom.canvas.backing.h], [Math.round(dom.content.w * dpr), Math.round(dom.content.h * dpr)], 'the GTK surface backing buffer scales with DPR');
	// a GTK titlebar would be client-side: a frame with a transparent shadow
	assert.deepEqual(dom.corners, [255, 255, 255, 255], 'no client-side shadow or rounded GTK frame');
	assert.equal(Math.round(dom.content.y - dom.outer.y), titlebar, 'the content starts right below the vibeOS titlebar');
	const dock = await tab.eval(`(() => { const b = document.querySelector('.vo-tasklist-button[data-app-id="native-thunar"]'); return b ? {count: Number(b.dataset.count), active: b.classList.contains('vo-active'), title: b.title, icon: b.querySelector('img')?.src ?? ''} : null; })()`);
	assert.ok(dock && dock.count === 1 && dock.active, `Thunar's taskbar entry: ${JSON.stringify(dock)}`);
	assert.ok(/^data:image\/png|system-file-manager/.test(dom.icon), `the window icon: ${dom.icon.slice(0, 60)}`);
	pass(`menu Accessories > Thunar File Manager (${Date.now() - started} ms): no vibeOS window for the session (its frame is hidden, 1x1); "${dom.title}" is a vibeOS window ${dom.outer.w}x${dom.outer.h} whose content is the ${thunar.width}x${thunar.height} GTK surface at root (${thunar.x},${thunar.y}), right below the 30px vibeOS titlebar, with opaque corners (no GTK titlebar or shadow); taskbar entry "${dock.title}" active; icon ${dom.icon.startsWith('data:') ? 'from GTK' : dom.icon}; Broadway root ${root.width}x${root.height}; screenshot ${await tab.shot('01-thunar.png')}`);

	// 2. drag the vibeOS titlebar, then double click Documents in the icon view
	const grab = {x: dom.outer.x + 200, y: dom.outer.y + 15};
	await tab.drag(grab, {x: grab.x + 90, y: grab.y + 50});
	const moved = await until('GTK to learn the new position', async () => {
		const s = await app('native-thunar');
		const w = s.windows.find((e) => e.id === thunar.id);
		return {w, dom: await domWindow(thunar.id)};
	}, ({w, dom: d}) => Math.round(d.content.x - area.x) === w.x && Math.round(d.content.y - area.y) === w.y && w.x === thunar.x + 90 && w.y === thunar.y + 50, 15000);
	dom = moved.dom;
	// the Documents icon of Thunar's default icon view, from the content origin
	await tab.double(dom.content.x + 374, dom.content.y + 105);
	const docs = await waitWindow('native-thunar', (w) => w.id === thunar.id && w.title === 'Documents - Thunar', 'the Documents folder', 30000);
	await pause(800);
	assert.equal(docs.dom.title, 'Documents - Thunar', 'the vibeOS title follows the GTK title');
	pass(`a drag on the vibeOS titlebar moved Thunar by (90,50) to root (${moved.w.x},${moved.w.y}) and GTK got that position; a double click on Documents at its moved place opened the folder: title "${docs.dom.title}"; screenshot ${await tab.shot('02-thunar-documents.png')}`);

	// 3. resize the vibeOS window from its bottom right corner: GTK follows
	const before = docs.dom;
	const corner = {x: before.outer.x + before.outer.w - 3, y: before.outer.y + before.outer.h - 3};
	await tab.drag(corner, {x: corner.x - 120, y: corner.y - 80});
	const resized = await until('the GTK surface to follow the resize', async () => {
		const w = (await app('native-thunar')).windows.find((e) => e.id === thunar.id);
		return {...w, dom: await domWindow(thunar.id)};
	}, (w) => w.width === Math.round(before.content.w - 120) && w.height === Math.round(before.content.h - 80) && painted(w.dom), 15000);
	await pause(600);
	const resizedDom = await domWindow(thunar.id);
	assert.deepEqual([resizedDom.canvas.w, resizedDom.canvas.h], [resizedDom.content.w, resizedDom.content.h], 'the resized surface fills the content');
	assert.deepEqual([resizedDom.canvas.backing.w, resizedDom.canvas.backing.h], [Math.round(resizedDom.content.w * dpr), Math.round(resizedDom.content.h * dpr)], 'the resized GTK backing buffer scales with DPR');
	pass(`a drag on the vibeOS frame's corner resized the content from ${before.content.w}x${before.content.h} to ${resizedDom.content.w}x${resizedDom.content.h}; Thunar resized its GTK window to ${resized.width}x${resized.height}; screenshot ${await tab.shot('03-thunar-resized.png')}`);

	// 4. the File menu: an overlay at the menu bar's File item
	const contentNow = resizedDom.content;
	await tab.click(contentNow.x + 18, contentNow.y + 12);
	const menu = await until('the File menu overlay', async () => (await app('native-thunar')).overlays.find(isMenu), (o) => o != null, 15000);
	await pause(600);
	const menuDom = await tab.eval(`(() => { const c = [...document.querySelectorAll('.vo-gtk-overlay > canvas')].find(e => { const r = e.getBoundingClientRect(); return e.style.visibility === 'visible' && Math.round(r.x - ${area.x}) === ${menu.x} && Math.round(r.y - ${area.y}) === ${menu.y}; }); const r = c.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height, z: getComputedStyle(c.parentElement).zIndex}; })()`);
	const gtkWin = (await app('native-thunar')).windows.find((w) => w.id === thunar.id);
	assert.deepEqual([menuDom.x, menuDom.y], [area.x + menu.x, area.y + menu.y], 'the overlay is at its root position');
	assert.ok(menu.x >= gtkWin.x - 8 && menu.x <= gtkWin.x + 40 && menu.y >= gtkWin.y + 12 && menu.y <= gtkWin.y + 40, `the File menu ${JSON.stringify(menu)} below File of ${JSON.stringify(gtkWin)}`);
	const menuShot = await tab.shot('04-thunar-file-menu.png');
	pass(`a click on File opened Thunar's File menu as an overlay ${menu.width}x${menu.height} at root (${menu.x},${menu.y}), ${menu.y - gtkWin.y}px below the window's top and ${menu.x - gtkWin.x}px from its left, on the page at (${menuDom.x},${menuDom.y}) above the windows (z ${menuDom.z}); screenshot ${menuShot}`);
	// Escape closes the menu (the key goes to broadwayd)
	await tab.key('Escape');
	await until('the File menu to close', async () => ({open: (await app('native-thunar')).overlays.some((o) => o.id === menu.id && o.visible)}), (r) => !r.open, 10000);

	// 5. F2 on the first icon of Documents: Thunar's Rename dialog is its own
	// vibeOS window above Thunar, movable and closable
	await tab.click(contentNow.x + 238, contentNow.y + 105);
	await pause(400);
	await tab.key('F2');
	const rename = await waitWindow('native-thunar', (w) => w.id !== thunar.id, 'the Rename dialog', 30000);
	await pause(800);
	const renameDom = await domWindow(rename.id);
	const parentDom = await domWindow(thunar.id);
	assert.ok(renameDom.z > parentDom.z && renameDom.active, `the dialog is above Thunar and active: ${renameDom.z} > ${parentDom.z}`);
	assert.equal(rename.transientFor, thunar.id, 'the dialog is transient for Thunar');
	assert.deepEqual(renameDom.corners, [255, 255, 255, 255], 'the dialog has no GTK frame');
	const dockCount = await tab.eval('Number(document.querySelector(\'.vo-tasklist-button[data-app-id="native-thunar"]\')?.dataset.count)');
	assert.equal(dockCount, 2, 'the dialog has its own taskbar instance');
	const renameShot = await tab.shot('05-thunar-rename.png');
	const dialogGrab = {x: renameDom.outer.x + 60, y: renameDom.outer.y + 15};
	await tab.drag(dialogGrab, {x: dialogGrab.x - 70, y: dialogGrab.y + 40});
	const renameMoved = await until('the dialog to move', async () => (await app('native-thunar')).windows.find((w) => w.id === rename.id), (w) => w.x === rename.x - 70 && w.y === rename.y + 40, 15000);
	// a click on Thunar while the modal dialog is open keeps the dialog active
	let modalText = 'not modal';
	if(rename.modal){
		await tab.click(parentDom.content.x + 400, parentDom.content.y + parentDom.content.h - 40);
		await pause(400);
		const after = await domWindow(rename.id);
		assert.ok(after.active, 'the modal dialog keeps the activation');
		modalText = 'modal: a click on Thunar left the dialog active';
	}
	await clickButton(rename.id, 'close');
	await until('the dialog to close', async () => ({gone: !(await domWindow(rename.id)), gtk: (await app('native-thunar')).windows.some((w) => w.id === rename.id)}), (r) => r.gone && !r.gtk, 15000);
	const back = await domWindow(thunar.id);
	assert.ok(back.active, 'Thunar is active again after the dialog closed');
	pass(`F2 opened Thunar's "${rename.title}" dialog as its own vibeOS window ${renameDom.outer.w}x${renameDom.outer.h} above Thunar (z ${renameDom.z} > ${parentDom.z}), transient for it, ${modalText}, with a second taskbar instance (screenshot ${renameShot}); a drag on its titlebar moved it to root (${renameMoved.x},${renameMoved.y}); its vibeOS close button closed it in GTK and Thunar became active`);

	// minimize hides the vibeOS window; the taskbar restores and activates it
	await clickButton(thunar.id, 'minimize');
	await until('Thunar to minimize', () => domWindow(thunar.id), (d) => d.hidden && !d.active, 10000);
	// The HTML taskbar is hidden under the native shell (b5c66c9): the
	// taskbar is xfce4-panel's tasklist in the top panel, a Broadway surface
	// at the page corner. Its buttons are 200px wide after the Applications
	// button (about 103px), so x 200 is inside the first one; Thunar has to
	// be the only window it lists for that button to be Thunar's.
	const tops = await nativeToplevels();
	const panel = tops.filter((t) => t.type_hint === 6 && t.visible).sort((a, b) => a.y - b.y)[0];
	assert.ok(panel, `the native top panel: ${JSON.stringify(tops)}`);
	const listed = [
		// the panels (dock, 6) and xfdesktop (desktop, 7) are listed to
		// libxfce4windowing too; the tasklist plugin skips both types
		...tops.filter((t) => t.listed && t.type_hint !== 6 && t.type_hint !== 7).map((t) => `gtk ${t.id} ${t.title}`),
		...(await tab.eval('(window.vibeosNativeShell?.windows() ?? []).map((w) => "html " + w.id + " " + w.title)')),
	];
	assert.deepEqual(listed, [`gtk ${thunar.id} ${tops.find((t) => t.id === thunar.id)?.title}`], 'Thunar is the only window in the native tasklist');
	const taskbarItem = {x: panel.x + 200, y: panel.y + Math.round(panel.height / 2)};
	await tab.click(taskbarItem.x, taskbarItem.y);
	const restored = await until('the native tasklist to restore Thunar', () => domWindow(thunar.id), (d) => !d.hidden && d.active && d.focused, 10000);
	const focusedInGtk = (await nativeToplevels()).find(t => t.id === thunar.id).focused;
	assert.equal(focusedInGtk, true, 'broadwayd focuses the restored window');
	pass(`the vibeOS minimize button hid Thunar's window; its button in the native tasklist (page ${taskbarItem.x},${taskbarItem.y}) restored it at (${restored.outer.x},${restored.outer.y}), active, with the keyboard focus in vibeOS and in broadwayd`);

	assert.deepEqual(await hostFailures(), [], 'session host failures');

	// 6. File > Close closes the vibeOS window, and Thunar exits
	await tab.click(contentNow.x + 18, contentNow.y + 12);
	const fileMenu = await until('the File menu overlay', async () => (await app('native-thunar')).overlays.find(isMenu), (o) => o != null, 15000);
	await pause(600);
	await tab.shot('06-thunar-file-menu-close.png');
	// Close Window is the last item
	await tab.click(area.x + fileMenu.x + 40, area.y + fileMenu.y + fileMenu.height - 16);
	await until('Thunar to close', async () => ({windows: await tab.eval('document.querySelectorAll(".vo-window[data-gtk-app=\\"native-thunar\\"]").length'), procs: await launched('thunar'), frame: await tab.eval(`!!${sessionFrame}`)}), (r) => r.windows === 0 && r.procs === 0 && r.frame, 30000);
	pass('File > Close Window closed the vibeOS window; Thunar exited and the session frame stays for the next program');

	// 7. Mousepad: typing reaches GTK, vibeOS shortcuts keep working, and a
	// close with unsaved text asks to save in a vibeOS window
	await openFromMenu('Mousepad (native)');
	const editor = await waitWindow('native-mousepad', (w) => w.title === 'Untitled 1 - Mousepad', 'Mousepad\'s editor window');
	await pause(1500);
	let editorDom = await domWindow(editor.id);
	assert.ok(editorDom.active && editorDom.focused, 'Mousepad is active with the keyboard focus');
	await tab.click(editorDom.content.x + Math.round(editorDom.content.w / 2), editorDom.content.y + Math.round(editorDom.content.h / 2));
	await pause(300);
	const line = `typed through vibeOS ${Date.now() % 100000}`;
	await tab.type(line);
	await waitWindow('native-mousepad', (w) => w.id === editor.id && w.title === '*Untitled 1 - Mousepad', 'the modified mark in the title', 15000);
	await until('the vibeOS title to follow', () => domWindow(editor.id), (d) => d.title === '*Untitled 1 - Mousepad', 5000);
	// Alt+F10 (xfwm4's maximize-window) is a vibeOS shortcut
	await tab.key('F10', 1);
	const maxed = await until('Alt+F10 to maximize Mousepad', async () => ({dom: await domWindow(editor.id), gtk: (await app('native-mousepad')).windows.find((w) => w.id === editor.id)}),
		({dom: d, gtk}) => d.maximized && gtk.width === d.content.w && gtk.height === d.content.h && painted(d), 15000);
	// the work area is the page below the native top panel's reserved edge
	const strut = await topStrut();
	assert.deepEqual([maxed.dom.outer.y, maxed.dom.content.w, maxed.dom.content.h], [strut, width, height - strut - titlebar], 'maximized fills the work area below the native panel, minus the titlebar');
	const maxShot = await tab.shot('07-mousepad-maximized.png');
	await tab.key('F10', 1);
	await until('Alt+F10 to restore Mousepad', () => domWindow(editor.id), (d) => !d.maximized, 15000);
	pass(`${line.length} keys typed into Mousepad's text view through its vibeOS window (title "*Untitled 1 - Mousepad" in GTK and on the vibeOS titlebar); the vibeOS shortcut Alt+F10 maximized the window to ${maxed.gtk.width}x${maxed.gtk.height} (the ${width}x${height - strut} work area below the native top panel, minus the titlebar), GTK followed (screenshot ${maxShot}), and Alt+F10 restored it`);

	await clickButton(editor.id, 'close');
	const save = await waitWindow('native-mousepad', (w) => w.id !== editor.id, 'the save changes dialog', 30000);
	await pause(800);
	const saveDom = await domWindow(save.id);
	const stillEditor = await domWindow(editor.id);
	assert.ok(stillEditor && saveDom.z > stillEditor.z && saveDom.active, 'the editor stays open below the active dialog');
	assert.equal(save.transientFor, editor.id, 'the save dialog is transient for the editor');
	const saveShot = await tab.shot('08-mousepad-save-dialog.png');
	pass(`the vibeOS close button on the modified editor made Mousepad ask: "${saveDom.title}" is a vibeOS window ${saveDom.outer.w}x${saveDom.outer.h} above the editor, transient for it${save.modal ? ', modal' : ''}; screenshot ${saveShot}`);
	// Don't Save, the middle one of the dialog's three buttons: both close
	// and Mousepad exits
	assert.deepEqual(await hostFailures(), [], 'session host failures');
	await tab.click(saveDom.content.x + Math.round(saveDom.content.w / 2), saveDom.content.y + saveDom.content.h - 16);
	await until('Mousepad to close both windows and exit', async () => ({windows: await tab.eval('document.querySelectorAll(".vo-window[data-gtk-app=\\"native-mousepad\\"]").length'), procs: await running('mousepad')}), (r) => r.windows === 0 && r.procs === 0, 30000);
	pass('a click on Don\'t Save closed the dialog and the editor in GTK, both vibeOS windows closed and Mousepad exited');

	// 8. at 640x480 the windows fit the desktop, and the Broadway root
	// follows the viewport
	await tab.send('Emulation.setDeviceMetricsOverride', {width: 640, height: 480, deviceScaleFactor: 1, mobile: false});
	await pause(500);
	// Thunar's saved window size reset in the session's xfconfd: Thunar opens
	// at its default 640x480, larger than this desktop, instead of the size it
	// saved above
	for(const property of ['/last-window-width', '/last-window-height']){
		const reset = await sessionEval(`return s.xfconfQuery(['-c', 'thunar', '-p', '${property}', '-r']);`);
		assert.equal(reset?.code, 0, `xfconf-query -c thunar -p ${property} -r: ${JSON.stringify(reset)}`);
	}
	await openFromMenu('Thunar (native)');
	const small = await waitWindow('native-thunar', (w) => w.title === 'user - Thunar', 'Thunar at 640x480');
	// the Broadway root starts at the page corner (area); the work area
	// starts below the native top panel's reserved edge. The dock hides
	// intelligently, so it reserves no strut
	const top = Math.round(area.y);
	const strut640 = await topStrut();
	const desk = {x: 0, y: strut640, w: 640, h: 480 - strut640};
	const fitted = await until('Thunar to fit the 640x480 desktop', async () => ({dom: await domWindow(small.id), gtk: (await app('native-thunar')).windows.find((w) => w.id === small.id), root: (await app('native-thunar')).root}),
		({dom: d, gtk}) => inside(d.outer, desk) && gtk.width === d.content.w && gtk.height === d.content.h && painted(d), 20000);
	assert.deepEqual(fitted.root, {width: 640, height: 480 - top}, `the root is the 640x${480 - top} desktop`);
	// Thunar's default window is 640x480 (the defaults of its
	// last-window-width and last-window-height preferences), taller than
	// the desktop: GTK took the smaller size the window manager gave it
	assert.ok(fitted.gtk.height < 480, `GTK kept a window taller than the desktop: ${JSON.stringify(fitted.gtk)}`);
	await pause(1500);
	const smallShot = await tab.shot('09-thunar-640x480.png');
	// a dialog fits as well
	await tab.click(fitted.dom.content.x + 18, fitted.dom.content.y + 12);
	const smallMenu = await until('the File menu at 640x480', async () => (await app('native-thunar')).overlays.find(isMenu), (o) => o != null, 15000);
	// GTK draws a menu with a transparent shadow margin around it (6 px in
	// Adwaita), which may hang over the screen edge; the menu itself may not
	const shadow = 8;
	assert.ok(smallMenu.x >= -shadow && smallMenu.y >= -shadow && smallMenu.x + smallMenu.width <= 640 + shadow && smallMenu.y + smallMenu.height <= 480 - top + shadow, `the File menu inside the root: ${JSON.stringify(smallMenu)}`);
	await tab.key('Escape');
	await until('the File menu to close', async () => ({open: (await app('native-thunar')).overlays.some((o) => o.id === smallMenu.id && o.visible)}), (r) => !r.open, 10000);
	pass(`at 640x480 Thunar's default 640x480 window does not fit: its vibeOS window is ${fitted.dom.outer.w}x${fitted.dom.outer.h} at (${fitted.dom.outer.x},${fitted.dom.outer.y}) inside the 640x${480 - strut640} work area and GTK sized its window to the ${fitted.gtk.width}x${fitted.gtk.height} content; the Broadway root is ${fitted.root.width}x${fitted.root.height}; the File menu (${smallMenu.width}x${smallMenu.height} at (${smallMenu.x},${smallMenu.y})) stays inside it; screenshot ${smallShot}`);
	await tab.send('Emulation.setDeviceMetricsOverride', {width: 800, height: 600, deviceScaleFactor: 1, mobile: false});
	const grown = await until('the root to follow the viewport', async () => (await app('native-thunar')).root, (r) => r.width === 800 && r.height === 600 - top, 10000);
	pass(`resizing the viewport to 800x600 resized the Broadway root to ${grown.width}x${grown.height}`);
	// the vibeOS close button of the main window: GTK closes it, Thunar exits
	assert.deepEqual(await hostFailures(), [], 'session host failures');
	await clickButton(small.id, 'close');
	await until('Thunar to close from the vibeOS close button', async () => ({windows: await tab.eval('document.querySelectorAll(".vo-window[data-gtk-app=\\"native-thunar\\"]").length'), procs: await launched('thunar')}), (r) => r.windows === 0 && r.procs === 0, 30000);
	pass('the vibeOS close button closed Thunar\'s main window in GTK and Thunar exited');
	assert.deepEqual(await hostFailures(), [], 'session host failures');
	assert.deepEqual(errors, [], 'uncaught errors on the page');
	pass('no uncaught errors on the vibeOS page and no FAIL line in the session log');
	}
	}
} catch (error) {
	console.error('FAIL', error && error.stack ? error.stack : error);
	try { if(tab)await tab.shot('failure.png'); } catch {}
	process.exitCode = 1;
} finally {
	await stopChromium();
	if(errors.length)console.error('uncaught errors:', errors);
}
