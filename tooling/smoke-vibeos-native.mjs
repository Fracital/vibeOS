// Real Chromium verification of the vibeOS native session
// (src/dom/nativeSession.ts, docs/VIBEOS_NATIVE_SESSION.md): the XFCE
// applications of the Applications menu run as processes of ONE session
// runtime (/native/session/, one broadwayd, one D-Bus bus, one xfconfd, one
// process kernel and file system) in one hidden frame, and every GTK
// toplevel of every program, including the windows of programs started by
// other programs and their dialogs, is a vibeOS window with the identity
// (taskbar group, icon) of the program that owns it. All input is trusted
// CDP input on the vibeOS page.
//
// The script starts its own headless Chromium with a fresh profile under
// /tmp/vbnat-*, and kills it and deletes the profile when it ends:
//
//   VIBEOS_CDP_PORT=9451 node tooling/smoke-vibeos-native.mjs
//
// VIBEOS_TEST_URL (default http://127.0.0.1:4321/) is a running dev or
// preview server with the staged session runtime (tooling/stage-native.mjs);
// VIBEOS_CDP_PORT (required, never 9357) is the port of the Chromium it
// starts; VIBEOS_CHROMIUM is that Chromium's binary; VIBEOS_NATIVE_SLOW=2
// doubles the timeouts on a loaded machine. Screenshots go to
// .parity/vibeos-native/.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const port = process.env.VIBEOS_CDP_PORT ?? '';
const chromium = process.env.VIBEOS_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const slow = Number(process.env.VIBEOS_NATIVE_SLOW ?? '1') || 1;
const T = (ms) => Math.round(ms * slow);
const cdpUrl = `http://127.0.0.1:${port}`;
const shots = join(dirname(dirname(fileURLToPath(import.meta.url))), '.parity/vibeos-native');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const width = 1280;
const height = 800;
// the vibeOS kernel's home directory, which the session shares (docs/UNIFIED_KERNEL.md)
const home = '/home/user';
// broadway-toplevel-protocol.h
const MODAL = 1 << 18;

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
			}, 60000);
			this.pending.set(id, {resolve, reject, timer});
			this.socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
		});
	}
	async eval(expression) {
		const reply = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
		if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
		return reply.result.value;
	}
	async until(expression, label, timeout = T(30000)) {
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
	// one key: KEY is a DOM key name or one character, MODS a CDP modifier
	// mask (2 Ctrl, 8 Shift, 1 Alt); the key codes of
	// wasm/xfce/vibeos-session-wasm/smoke-vibeos-session.mjs
	async key(key, mods = 0) {
		const named = {
			Enter: {code: 'Enter', keyCode: 13, text: '\r'}, Escape: {code: 'Escape', keyCode: 27}, Tab: {code: 'Tab', keyCode: 9},
			Delete: {code: 'Delete', keyCode: 46}, Backspace: {code: 'Backspace', keyCode: 8}, F2: {code: 'F2', keyCode: 113},
			F10: {code: 'F10', keyCode: 121}, End: {code: 'End', keyCode: 35}, Home: {code: 'Home', keyCode: 36},
		}[key];
		let info = named;
		if(info == null){
			const special = {' ': ['Space', 32], '>': ['Period', 190], '|': ['Backslash', 220], '-': ['Minus', 189], '/': ['Slash', 191], '.': ['Period', 190], '~': ['Backquote', 192], '&': ['Digit7', 55], '_': ['Minus', 189], '=': ['Equal', 187], ':': ['Semicolon', 186], '$': ['Digit4', 52], '"': ['Quote', 222], "'": ['Quote', 222], ';': ['Semicolon', 186]}[key];
			const upper = key.toUpperCase();
			const [code, keyCode] = special ?? [/[a-z]/i.test(key) ? `Key${upper}` : /[0-9]/.test(key) ? `Digit${key}` : '', upper.charCodeAt(0)];
			info = {code, keyCode, text: mods & 2 ? undefined : key};
			if(/[A-Z>|~&_:$"]/.test(key))mods |= 8;
		}
		const base = {key, code: info.code, windowsVirtualKeyCode: info.keyCode, nativeVirtualKeyCode: info.keyCode, modifiers: mods};
		await this.send('Input.dispatchKeyEvent', {type: info.text ? 'keyDown' : 'rawKeyDown', ...base, ...(info.text ? {text: info.text, unmodifiedText: info.text} : {})});
		await pause(25);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base});
		await pause(25);
	}
	async type(text) {
		for(const ch of text)await this.key(ch === '\n' ? 'Enter' : ch);
	}
	// Alt held while Tab steps xfwm4's window cycler (xfwmBehavior.ts) until
	// its title is TITLE; the cycler commits on the Alt release
	async altTabTo(title) {
		const alt = {key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, nativeVirtualKeyCode: 18};
		const tabKey = {key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers: 1};
		await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...alt, modifiers: 1});
		for(let i = 0; i < 10; i++){
			await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...tabKey});
			await pause(25);
			await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...tabKey});
			await pause(100);
			if(await this.eval('document.querySelector(".vo-xfwm-tabwin-title")?.textContent ?? null') === title)break;
		}
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...alt, modifiers: 0});
		await pause(25);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return '.parity/vibeos-native/' + name;
	}
}

const pass = (line) => console.log('PASS ' + line);
const errors = [];
const workers = new Map();
let browser = null;
let profile = null;
let tab = null;

const startChromium = async () => {
	assert.ok(/^\d+$/.test(port), 'set VIBEOS_CDP_PORT to the port of the Chromium this smoke starts');
	assert.notEqual(port, '9357', 'port 9357 is not this smoke\'s Chromium');
	try {
		await fetch(cdpUrl + '/json/version');
		throw Error(`something already listens on CDP port ${port}; this smoke starts its own Chromium`);
	} catch (error) {
		if(!String(error.message).includes('fetch failed'))throw error;
	}
	profile = mkdtempSync('/tmp/vbnat-');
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

// ---- views of the session and of the window manager ----

const frame = 'document.querySelector("iframe.vo-native-session-frame")';
const sessionEval = (body) => tab.eval(`(() => { const f = ${frame}; const s = f && f.contentWindow.vibeosSession; if(!s)return null; ${body} })()`);
const processes = () => sessionEval('return s.processes();');
const named = (list, name) => (list ?? []).filter((p) => p.name === name);
// as JSON: CDP returns at most 100 elements of an array from the frame's realm by value
const sessionLog = async () => JSON.parse((await sessionEval('return JSON.stringify(f.contentWindow.vibeosGtkLog || []);')) ?? '[]');
// the exit status the kernel logged for NAME[PID], or null while it runs
const exitStatus = async (name, pid) => {
	const line = ((await sessionLog()) ?? []).find((l) => l.startsWith(`kernel: ${name}[${pid}] `) && / (exited with status|killed by signal) /.test(l));
	return line ? line.replace(/^.*\] /, '') : null;
};
// the terminal's pty: the newest one whose output has dsh's prompt. A pty
// the page opens later (proc-kernel.mjs openpt) is pushed after it, and the
// last transcript was then an empty one (step 7 timed out on "sent=0")
const transcript = () => sessionEval('const k = s.kernel; const t = k.transcripts.map((t) => k.transcriptText(t)).reverse().find((t) => t.output.includes(\'dsh$ \')); return t ?? null;');
const readFile = (path) => sessionEval(`return s.fs('text', ${JSON.stringify(path)});`).catch(() => null);
const wm = async () => (await tab.eval('window.vibeosGtkWm.sessions()')).find((s) => s.appId === 'native-session');
const windows = async () => (await wm())?.windows ?? [];
const windowOf = (id) => `document.querySelector('.vo-window[data-gtk-surface="${id}"]')`;
const domWindow = (id) => tab.eval(`(() => {
	const w = ${windowOf(id)};
	if(!w)return null;
	const holder = w.querySelector('.vo-gtk-holder');
	const canvas = holder?.querySelector('canvas');
	const r = w.getBoundingClientRect();
	const h = holder.getBoundingClientRect();
	let corners = null;
	if(canvas){
		const ctx = canvas.getContext('2d');
		corners = [[0, 0], [canvas.width - 1, 0], [0, canvas.height - 1], [canvas.width - 1, canvas.height - 1]].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
	}
	return {
		windowId: w.dataset.windowId,
		appId: w.dataset.appId,
		gtkApp: w.dataset.gtkApp,
		program: w.dataset.gtkProgram ?? '',
		pid: Number(w.dataset.gtkPid ?? 0),
		title: w.querySelector('.vo-window-title')?.textContent ?? '',
		icon: w.querySelector('.vo-title-icon')?.src ?? '',
		active: w.classList.contains('vo-active'),
		hidden: w.hidden,
		z: Number(w.style.zIndex),
		outer: {x: r.x, y: r.y, w: r.width, h: r.height},
		content: {x: h.x, y: h.y, w: h.width, h: h.height},
		canvas: canvas ? {w: canvas.width, h: canvas.height} : null,
		corners,
		focused: holder === document.activeElement,
	};
})()`);
// the taskbar entry of a group: the docklike plugin's item, or the tasklist's
// buttons (one per group, or one per window without grouping)
const dock = (appId) => tab.eval(`(() => { const all = [...document.querySelectorAll('.vo-docklike-item[data-app-id=${JSON.stringify(appId)}], .vo-tasklist-button[data-app-id=${JSON.stringify(appId)}]')]; const b = all[0]; return b ? {count: all.reduce((n, e) => n + Number(e.dataset.count), 0), title: b.title, icon: b.querySelector('img')?.src ?? ''} : null; })()`);
const button = (id, name) => tab.eval(`(() => { const b = ${windowOf(id)}?.querySelector('.vo-window-${name}'); if(!b)return null; const r = b.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`);
// clicks a titlebar button of window ID, raising the window first when
// another one covers the button, as a user would
const clickButton = async (id, name) => {
	let at = await button(id, name);
	assert.ok(at, `the ${name} button of window ${id}`);
	const hit = () => tab.eval(`(() => { const b = document.elementFromPoint(${at.x}, ${at.y})?.closest('button'); return b != null && b === ${windowOf(id)}?.querySelector('.vo-window-${name}'); })()`);
	if(!(await hit())){
		await focus(id);
		at = await button(id, name);
		assert.ok(await hit(), `the ${name} button of window ${id} is visible after raising it`);
	}
	await tab.click(at.x, at.y);
};
// the Broadway root origin: gtkWm.ts places its popup layer there once the
// session attaches (under the native panel it is the page's corner); before
// that, below the top HTML panel (the layout may have other, hidden or
// floating, panels)
const area = () => tab.eval('(() => { const layer = document.querySelector(".vo-gtk-overlay:not(.vo-gtk-underlay)"); if(layer){ const r = layer.getBoundingClientRect(); return {x: r.x, y: r.y}; } const tops = [...document.querySelectorAll(".vo-panel")].map((p) => p.getBoundingClientRect()).filter((r) => r.height > 0 && r.y === 0 && r.width > 200); return {x: 0, y: tops.length ? Math.max(...tops.map((r) => r.bottom)) : 26}; })()');
const poll = async (label, read, test, timeout = T(30000)) => {
	const deadline = Date.now() + timeout;
	let last;
	while(Date.now() < deadline){
		last = await read().catch((error) => ({error: error.message}));
		if(last != null && !last.error && test(last))return last;
		await pause(200);
	}
	throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)?.slice(0, 2000)}`);
};
// a managed window that PREDICATE accepts, with its DOM
const waitWindow = (predicate, label, timeout = T(120000)) => poll(label, async () => {
	const found = (await windows()).find(predicate);
	if(!found)return null;
	const dom = await domWindow(found.id);
	return dom ? {...found, dom} : null;
}, (w) => w != null, timeout);
const painted = (d) => d.corners?.every((alpha) => alpha === 255);

// where each native program is in the XDG applications menu (src/dom/xdgMenu.ts:
// the session's upstream .desktop files under their categories)
const menuPaths = {
	'Thunar (native)': ['Accessories', 'Thunar File Manager'],
	'Terminal (native)': ['System', 'Xfce Terminal'],
	'Mousepad (native)': ['Accessories', 'Mousepad'],
	'Test Notification (native)': ['Development', 'Test Notification (native)'],
	'Xfce Settings (native)': ['Settings', 'Settings Manager (native)'],
	'Application Finder (native)': ['Accessories', 'Application Finder'],
	'Notifications (native)': ['Settings', 'Notifications'],
};
// the native entries appear once the session's .desktop files are read
// (src/dom/nativeApplications.ts), shortly after the desktop boots
const openFromMenu = (label) => poll(`the menu entry ${label}`, () => tab.eval(`(() => {
	const path = ${JSON.stringify(menuPaths[label] ?? ['Demos', label])};
	const find = (text) => [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
		.find(node => node.querySelector(':scope > .vo-menu-item > span')?.textContent === text);
	if(!path.every(find))return false;
	const menu = document.querySelector('.vo-application-menu');
	if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
	for(const label of path)find(label).querySelector(':scope > .vo-menu-item').click();
	return true;
})()`), (done) => done === true, T(30000));

// a point of window ID that no other window covers: on its titlebar (not a
// button) if any is visible, as a user raises a window, else on its surface
const visiblePoint = (id) => tab.eval(`(() => {
	const w = ${windowOf(id)};
	const canvas = w?.querySelector('.vo-gtk-holder canvas');
	const titlebar = w?.querySelector('.vo-titlebar');
	if(!canvas || !titlebar)return null;
	const grid = (r, step) => {
		const points = [];
		for(let y = r.y + 4; y < r.bottom - 2; y += step)for(let x = r.x + 4; x < r.right - 2; x += step)points.push([x, y]);
		return points;
	};
	const onTitle = (node) => node && titlebar.contains(node) && !node.closest('button');
	const title = grid(titlebar.getBoundingClientRect(), 8).find(([x, y]) => onTitle(document.elementFromPoint(x, y)));
	const hit = title ?? grid(canvas.getBoundingClientRect(), 8).find(([x, y]) => document.elementFromPoint(x, y) === canvas);
	return hit ? {x: Math.round(hit[0]), y: Math.round(hit[1])} : null;
})()`);

// clicks into a window until it is the active vibeOS window with the keyboard
const focus = async (id) => {
	for(let i = 0; i < 5; i++){
		const d = await domWindow(id);
		if(d.active && d.focused)return d;
		let at = await visiblePoint(id);
		if(at == null){
			// covered completely: its taskbar button, when it is the group's only window
			// and on screen (a hidden HTML button measures 0x0 at the page's corner,
			// where the click opened the native Applications menu)
			at = await tab.eval(`(() => { const b = document.querySelector('.vo-docklike-item[data-app-id=${JSON.stringify(d.appId)}], .vo-tasklist-button[data-app-id=${JSON.stringify(d.appId)}]'); if(!b || b.dataset.count !== '1')return null; const r = b.getBoundingClientRect(); const p = {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)}; return r.width > 0 && r.height > 0 && b.contains(document.elementFromPoint(p.x, p.y)) ? p : null; })()`);
		}
		if(at == null){
			// the native panel's tasklist buttons are GTK drawing with no page
			// geometry: Alt+Tab to it, as on xfwm4
			await tab.altTabTo(d.title);
			await pause(400);
			continue;
		}
		await tab.click(at.x, at.y);
		await pause(400);
	}
	return poll(`window ${id} to be active`, () => domWindow(id), (d) => d.active && d.focused, T(10000));
};

// types LINE into the active terminal and waits until the shell printed WANT
// after its echo of LINE, in whichever pty that echo appears: the newest pty
// is not always the terminal's (step 7 read an empty slice of another one)
const ptyLengths = () => sessionEval('const k = s.kernel; return JSON.stringify(k.transcripts.map((t) => [t.pty, k.transcriptText(t).output.length]));').then((j) => new Map(JSON.parse(j ?? '[]')));
const shell = async (line, want, timeout = T(60000)) => {
	const before = JSON.stringify([...(await ptyLengths())]);
	await tab.type(line);
	await tab.key('Enter');
	const after = () => sessionEval(`const k = s.kernel; const before = new Map(${before}); const line = ${JSON.stringify(line)}; for(const t of k.transcripts){ const out = k.transcriptText(t).output.slice(before.get(t.pty) ?? 0); const i = out.indexOf(line); if(i >= 0)return out.slice(i + line.length); } return '';`);
	return poll(`"${line}" to print ${want}`, after, (s) => want.test(s), timeout);
};

// the session's failure lines and crashes
const failures = async () => ((await sessionLog()) ?? []).filter((e) => /^(vibeos-host|vibeos-session|kernel|kernel-fs|native-fs|native-host): FAIL\b/.test(e) || /Aborted\(|RuntimeError|memory access out of bounds/.test(e));

try {
	await mkdir(shots, {recursive: true});
	await startChromium();
	const created = await fetch(cdpUrl + '/json/new?about:blank', {method: 'PUT'});
	assert.ok(created.ok, 'Chromium CDP unavailable');
	tab = await Cdp.connect((await created.json()).webSocketDebuggerUrl);
	tab.on((message) => {
		if(message.method === 'Runtime.exceptionThrown'){
			const where = message.sessionId ? `worker ${workers.get(message.sessionId)?.url ?? message.sessionId}` : 'page';
			errors.push(`${where}: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`);
		}
		// every worker (program workers, their pthreads, the bus's): its
		// uncaught exceptions count too
		if(message.method === 'Target.attachedToTarget'){
			const {sessionId, targetInfo} = message.params;
			if(targetInfo.type !== 'worker')return;
			workers.set(sessionId, {url: targetInfo.url, alive: true});
			void tab.send('Runtime.enable', {}, sessionId).catch(() => {});
			void tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
		}
		if(message.method === 'Target.detachedFromTarget' && workers.has(message.params.sessionId))workers.get(message.params.sessionId).alive = false;
	});
	await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
	await tab.send('Page.enable');
	await tab.send('Runtime.enable');
	await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
	await tab.send('Page.navigate', {url: origin});
	await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot');
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	assert.equal(await tab.eval('crossOriginIsolated'), true, 'vibeOS page must be cross-origin isolated');
	assert.equal(await tab.eval('window.vibeosGtkWm?.version'), 1, 'window.vibeosGtkWm');
	// the home directory is the vibeOS kernel's (OPFS); the fresh Chromium
	// profile of this run starts it empty
	let desk = await area();

	// 1. Thunar and Terminal from the menu: one session frame, one
	// broadwayd, each window with the identity of its program
	const started = Date.now();
	await openFromMenu('Thunar (native)');
	const thunar = await waitWindow((w) => w.program === 'thunar' && w.title === 'user - Thunar', 'Thunar\'s "user - Thunar" window');
	await openFromMenu('Terminal (native)');
	const term = await waitWindow((w) => w.program === 'xfce4-terminal', 'the xfce4-terminal window');
	await poll('the shell prompt', async () => (await transcript())?.output ?? '', (s) => /[$#] $/.test(s), T(60000));
	const frames = await tab.eval(`(() => { const all = [...document.querySelectorAll('iframe')]; const daemons = all.filter(f => { try { return !!f.contentWindow.vibeosDaemon; } catch { return false; } }); const s = ${frame}; const r = s.getBoundingClientRect(); return {session: document.querySelectorAll('iframe.vo-native-session-frame').length, daemons: daemons.length, runtimeWindows: document.querySelectorAll('.vo-native-gtk').length, visibility: getComputedStyle(s).visibility, w: r.width, h: r.height, inWindow: !!s.closest('.vo-window'), src: new URL(s.src).pathname + new URL(s.src).search, broadwayScripts: s.contentDocument.querySelectorAll('script[src="broadway.js"]').length}; })()`);
	assert.deepEqual(frames, {session: 1, daemons: 1, runtimeWindows: 0, visibility: 'hidden', w: 1, h: 1, inWindow: false, src: '/native/session/index.html?wm=1', broadwayScripts: 1}, 'one hidden session frame with the only broadwayd');
	let procs = await processes();
	for(const name of ['xfconfd', 'xfce4-notifyd', 'thunar', 'xfce4-terminal'])assert.equal(named(procs, name).length, 1, `one ${name}: ${JSON.stringify(procs)}`);
	const thunarDom = await domWindow(thunar.id);
	const termDom = await domWindow(term.id);
	assert.deepEqual([thunarDom.appId, thunarDom.gtkApp, thunarDom.program, thunarDom.pid], ['native-thunar', 'native-thunar', 'thunar', named(procs, 'thunar')[0].pid], 'Thunar\'s window identity');
	assert.deepEqual([termDom.appId, termDom.program, termDom.pid], ['native-terminal', 'xfce4-terminal', named(procs, 'xfce4-terminal')[0].pid], 'the terminal window identity');
	assert.deepEqual([(await dock('native-thunar'))?.count, (await dock('native-terminal'))?.count, await dock('native-session')], [1, 1, null], 'one taskbar group per program, none for the session');
	const nativeWorkers = [...workers.values()].filter((e) => e.alive && e.url.includes('/native/'));
	assert.ok(nativeWorkers.length > 0 && nativeWorkers.every((e) => e.url.includes('/native/session/')), `every native worker is the session's: ${JSON.stringify([...new Set(nativeWorkers.map((e) => e.url))])}`);
	const bus = await sessionEval('return !!s.services.bus;');
	assert.equal(bus, true, 'the session bus');
	pass(`menu Demos > Thunar (native) and Terminal (native) (${Date.now() - started} ms) started thunar[${thunarDom.pid}] and xfce4-terminal[${termDom.pid}] in one session: one hidden 1x1 frame ${frames.src}, the only broadwayd and broadway.js, one bus, one xfconfd, one xfce4-notifyd, no runtime window; "${thunarDom.title}" is a vibeOS window in taskbar group native-thunar and "${termDom.title}" in native-terminal; ${nativeWorkers.length} native workers, all /native/session/; screenshot ${await tab.shot('01-thunar-terminal.png')}`);

	// 2. from the terminal's shell: mousepad gets its own vibeOS window and
	// taskbar entry with Mousepad's identity
	await focus(term.id);
	await shell('echo seed-line > $HOME/x.txt', /[$#] $/);
	// the terminal's shell is dsh, a process of the vibeOS kernel (a host
	// process of the session with the same pid)
	const shellProc = named(await processes(), 'dsh').find((p) => p.host);
	assert.ok(shellProc, `the terminal's shell is dsh of the vibeOS kernel: ${JSON.stringify(await processes())}`);
	const shellPid = shellProc.pid;
	await tab.type('mousepad $HOME/x.txt &');
	await tab.key('Enter');
	const editor = await waitWindow((w) => w.program === 'mousepad' && /x\.txt - Mousepad$/.test(w.title), 'Mousepad\'s x.txt window');
	await pause(1500);
	procs = await processes();
	const mousepad = named(procs, 'mousepad');
	assert.equal(mousepad.length, 1, `one mousepad: ${JSON.stringify(procs)}`);
	let editorDom = await domWindow(editor.id);
	assert.deepEqual([editorDom.appId, editorDom.program, editorDom.pid], ['native-mousepad', 'mousepad', mousepad[0].pid], 'the window of the shell\'s mousepad has Mousepad\'s identity');
	assert.equal((await dock('native-mousepad'))?.count, 1, 'Mousepad\'s taskbar entry');
	assert.ok(editorDom.active && editorDom.focused, 'the new Mousepad window is active');
	await focus(term.id);
	// dsh runs "cmd &" as a job (dsh -c cmd, a child of the shell) whose
	// child is mousepad; ps in the shell shows both kernels' processes
	await shell('ps -o pid,ppid,args', new RegExp(`\\n\\s*${mousepad[0].pid}\\s+\\d+\\s+mousepad`));
	const table = (await transcript()).output.split(/\r?\n/);
	const row = (pid) => table.map((l) => l.trim().split(/\s+/)).reverse().find((c) => Number(c[0]) === pid);
	const job = row(mousepad[0].ppid);
	assert.ok(job && Number(job[1]) === shellPid && /dsh -c mousepad/.test(job.slice(2).join(' ')), `mousepad[${mousepad[0].pid}] is the child of the job ${mousepad[0].ppid}, a child of the shell ${shellPid}: ${JSON.stringify(job)}`);
	pass(`"mousepad $HOME/x.txt &" in the terminal started mousepad[${mousepad[0].pid}] in the session as the child of the shell's job ${mousepad[0].ppid} (dsh pid ${shellPid}, ps in the shell lists both); its "${editorDom.title}" window is a vibeOS window of its own with Mousepad's identity (taskbar group native-mousepad, count 1, icon ${editorDom.icon.startsWith('data:') ? 'from GTK' : editorDom.icon}); screenshot ${await tab.shot('02-mousepad-from-shell.png')}`);

	// 3. save in Mousepad: the shell sees the file (Thunar below, after View > Reload)
	await focus(editor.id);
	editorDom = await domWindow(editor.id);
	await tab.key('End', 2);
	const line = `saved-through-vibeos-${Date.now() % 100000}`;
	await tab.type(line);
	await tab.key('Enter');
	await waitWindow((w) => w.id === editor.id && w.title.startsWith('*'), 'the modified mark in Mousepad\'s title', T(15000));
	await tab.key('s', 2);
	await waitWindow((w) => w.id === editor.id && !w.title.startsWith('*'), 'the title without the modified mark after Ctrl+S', T(15000));
	const saved = await poll('the saved file in the kernel', () => readFile(`${home}/x.txt`), (v) => typeof v === 'string' && v.includes(line), T(30000));
	await focus(term.id);
	await shell('cat $HOME/x.txt', new RegExp(`seed-line\\r?\\n${line}`));
	pass(`typed "${line}" into x.txt in Mousepad and saved with Ctrl+S: the kernel file is ${JSON.stringify(saved)}; "cat $HOME/x.txt" in the terminal prints both lines`);
	// 4. launching running GtkApplications again from the menu: their own
	// D-Bus single-instance handling (GApplication's remote command line)
	// hands the launch to the running process, as on XFCE. Mousepad opens a
	// new document in a tab of its window (its default opening mode), Thunar
	// a new window.
	const mousepadTabs = (await windows()).filter((w) => w.program === 'mousepad').length;
	// the page starts both the menu's mousepad and the shell's (for the vibeOS kernel)
	const mousepadSpawns = async () => ((await sessionLog()) ?? []).filter((l) => /^kernel: spawn mousepad pid \d+ \(parent 0\)/.test(l)).length;
	const spawnsBefore = await mousepadSpawns();
	await openFromMenu('Mousepad (native)');
	await poll('the menu\'s mousepad process to start and hand over', mousepadSpawns, (n) => n === spawnsBefore + 1, T(30000));
	const handed = await poll('the menu\'s mousepad process to exit', async () => ((await sessionLog()) ?? []).find((l) => /^kernel: mousepad\[\d+\] exited with status \d+$/.test(l)), (l) => l != null, T(30000));
	assert.match(handed, /status 0$/, 'the second mousepad exits with status 0');
	const tabbed = await waitWindow((w) => w.id === editor.id && /^Untitled/.test(w.title), 'the new Untitled document in Mousepad\'s window', T(30000));
	assert.equal((await windows()).filter((w) => w.program === 'mousepad').length, mousepadTabs, 'Mousepad opened a tab, not a window');
	assert.deepEqual(named(await processes(), 'mousepad').map((p) => p.pid), [mousepad[0].pid], 'one mousepad process');
	await openFromMenu('Thunar (native)');
	const thunar2 = await waitWindow((w) => w.program === 'thunar' && w.id !== thunar.id, 'a second Thunar window from the menu');
	await poll('the menu\'s thunar process to hand over and exit', async () => named(await processes(), 'thunar'), (l) => l.length === 1 && l[0].pid === thunarDom.pid, T(30000));
	assert.equal(thunar2.pid, thunarDom.pid, 'the second Thunar window belongs to the running Thunar');
	assert.equal((await dock('native-thunar'))?.count, 2, 'Thunar\'s taskbar group has two windows');
	assert.equal(await tab.eval('document.querySelectorAll("iframe.vo-native-session-frame").length'), 1, 'still one session frame');
	pass(`Mousepad (native) and Thunar (native) from the menu while both run: each new process handed its command line to the running instance over the session bus and exited with status 0; mousepad[${mousepad[0].pid}] opened "${tabbed.title}" as a new tab of its window (Mousepad's default opening mode), thunar[${thunarDom.pid}] a second "${thunar2.title}" window, a vibeOS window in group native-thunar (2 windows); still one session frame; screenshot ${await tab.shot('04-single-instance.png')}`);
	// the vibeOS close button of the second Thunar window: GTK closes it, Thunar keeps running
	await clickButton(thunar2.id, 'close');
	await poll('the second Thunar window to close', async () => ({dom: await domWindow(thunar2.id), gtk: (await windows()).some((w) => w.id === thunar2.id), procs: named(await processes(), 'thunar').length}), (r) => r.dom == null && !r.gtk && r.procs === 1, T(20000));
	pass('the vibeOS close button of the second Thunar window closed it in GTK; it was not Thunar\'s last window, so thunar keeps running');

	// 5. drag and resize Thunar through its vibeOS frame: GTK follows
	await focus(thunar.id);
	desk = await area();
	let dom = await domWindow(thunar.id);
	const at = (await windows()).find((w) => w.id === thunar.id);
	const grab = {x: dom.outer.x + 200, y: dom.outer.y + 15};
	await tab.drag(grab, {x: grab.x + 90, y: grab.y + 50});
	const moved = await poll('GTK to learn the new position', async () => ({w: (await windows()).find((e) => e.id === thunar.id), d: await domWindow(thunar.id)}),
		({w, d}) => Math.round(d.content.x - desk.x) === w.x && Math.round(d.content.y - desk.y) === w.y && w.x === at.x + 90 && w.y === at.y + 50, T(15000));
	dom = moved.d;
	const corner = {x: dom.outer.x + dom.outer.w - 3, y: dom.outer.y + dom.outer.h - 3};
	const handle = await tab.eval(`(() => { const e = document.elementFromPoint(${corner.x}, ${corner.y}); if(!e)return ''; const r = e.getBoundingClientRect(); return e.className + ' in ' + (e.closest('.vo-window')?.dataset.windowId ?? e.parentElement?.className) + ' ' + JSON.stringify([r.x, r.y, r.width, r.height, getComputedStyle(e).zIndex, e.parentElement?.style.zIndex]); })()`);
	assert.ok(/vo-resize-bottom-right/.test(handle), `the bottom right resize handle of Thunar is at (${corner.x},${corner.y}): ${handle}`);
	await tab.drag(corner, {x: corner.x - 120, y: corner.y - 80});
	const resized = await poll('GTK to follow the resize', async () => ({w: (await windows()).find((e) => e.id === thunar.id), d: await domWindow(thunar.id)}),
		({w, d}) => w.width === Math.round(dom.content.w - 120) && w.height === Math.round(dom.content.h - 80) && d.canvas.w === w.width && d.canvas.h === w.height && painted(d), T(15000));
	pass(`a drag on Thunar's vibeOS titlebar moved it by (90,50) to root (${moved.w.x},${moved.w.y}) and GTK took that position; a drag on the frame's corner resized the content from ${dom.content.w}x${dom.content.h} to ${resized.d.content.w}x${resized.d.content.h} and GTK resized its window to ${resized.w.width}x${resized.w.height}; screenshot ${await tab.shot('04-thunar-moved-resized.png')}`);

	// 6. Thunar: View > Reload, then Select by Pattern finds x.txt and F2 opens
	// its Rename dialog as its own vibeOS window, transient and modal
	await focus(thunar.id);
	dom = await domWindow(thunar.id);
	await tab.click(dom.content.x + 98, dom.content.y + 12);
	// the native desktop and panels are overlays too (shell set); a menu is not
	const viewMenu = await poll('the View menu overlay', async () => (await wm()).overlays.find((o) => o.visible && !o.shell && o.height > 200), (o) => o != null, T(15000));
	await pause(500);
	await tab.shot('05-thunar-view-menu.png');
	// Reload is the first item of the View menu
	await tab.click(desk.x + viewMenu.x + 55, desk.y + viewMenu.y + 16);
	await poll('the View menu to close', async () => (await wm()).overlays.some((o) => o.id === viewMenu.id && o.visible), (open) => !open, T(10000));
	await pause(1500);
	await tab.key('s', 2);
	const pattern = await waitWindow((w) => /Select by Pattern/.test(w.title), 'the Select by Pattern dialog', T(30000));
	await pause(500);
	await tab.type('x.txt');
	await tab.key('Enter');
	await poll('the pattern dialog to close', async () => (await windows()).some((w) => w.id === pattern.id), (open) => !open, T(15000));
	await pause(500);
	await tab.key('F2');
	const rename = await waitWindow((w) => /^Rename "x\.txt"$/.test(w.title), 'Thunar\'s Rename "x.txt" dialog', T(30000));
	await pause(800);
	const renameDom = await domWindow(rename.id);
	const thunarNow = await domWindow(thunar.id);
	assert.equal(rename.transientFor, thunar.id, 'the Rename dialog is transient for Thunar');
	assert.ok(rename.modal, 'the Rename dialog is modal');
	assert.ok(renameDom.z > thunarNow.z && renameDom.active, `the dialog is above Thunar and active: ${renameDom.z} > ${thunarNow.z}`);
	assert.deepEqual([renameDom.appId, renameDom.program], ['native-thunar', 'thunar'], 'the dialog has Thunar\'s identity');
	assert.deepEqual(renameDom.corners, [255, 255, 255, 255], 'the dialog has no GTK frame');
	const renameShot = await tab.shot('06-thunar-rename-dialog.png');
	await tab.click(thunarNow.content.x + 300, thunarNow.content.y + thunarNow.content.h - 40);
	await pause(500);
	assert.ok((await domWindow(rename.id)).active, 'a click on Thunar leaves the modal dialog active');
	const dialogGrab = {x: renameDom.outer.x + 60, y: renameDom.outer.y + 15};
	await tab.drag(dialogGrab, {x: dialogGrab.x - 70, y: dialogGrab.y + 40});
	const renameMoved = await poll('the dialog to move', async () => (await windows()).find((w) => w.id === rename.id), (w) => w.x === rename.x - 70 && w.y === rename.y + 40, T(15000));
	await clickButton(rename.id, 'close');
	await poll('the dialog to close', async () => ({dom: await domWindow(rename.id), gtk: (await windows()).some((w) => w.id === rename.id)}), (r) => r.dom == null && !r.gtk, T(15000));
	assert.ok((await domWindow(thunar.id)).active, 'Thunar is active again after the dialog closed');
	pass(`after View > Reload Thunar finds the file Mousepad saved: Select by Pattern "x.txt" and F2 opened "${rename.title}", its own vibeOS window ${renameDom.outer.w}x${renameDom.outer.h} with Thunar's identity, transient for Thunar and modal (a click on Thunar left it active, screenshot ${renameShot}); a drag moved it to root (${renameMoved.x},${renameMoved.y}); its vibeOS close button closed it in GTK`);

	// 7. notify-send from the shell: the popup is an overlay, not a window
	await focus(term.id);
	const windowsBefore = (await windows()).length;
	// a tooltip left on screen (the panel's Applications button) is an overlay
	// of about the same size: the popup is the one that was not shown before
	const shownBefore = new Set((await wm()).overlays.filter((o) => o.visible).map((o) => o.id));
	await shell('notify-send "Smoke title" "from the terminal"; echo sent=$?', /sent=0/);
	const popup = await poll('the notification popup overlay', async () => (await wm()).overlays.find((o) => o.visible && !o.shell && !shownBefore.has(o.id) && o.width > 100), (o) => o != null, T(30000));
	const popupDom = await tab.eval(`(() => { const c = [...document.querySelectorAll('.vo-gtk-overlay > canvas')].find(e => { const r = e.getBoundingClientRect(); return e.style.visibility === 'visible' && Math.round(r.x - ${desk.x}) === ${popup.x} && Math.round(r.y - ${desk.y}) === ${popup.y}; }); if(!c)return null; const r = c.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height, inWindow: !!c.closest('.vo-window')}; })()`);
	assert.ok(popupDom && !popupDom.inWindow, `the popup is an overlay canvas: ${JSON.stringify(popupDom)}`);
	assert.equal((await windows()).length, windowsBefore, 'the popup opened no vibeOS window');
	await pause(600);
	pass(`notify-send exited 0 and xfce4-notifyd's popup ${popup.width}x${popup.height} is an overlay at root (${popup.x},${popup.y}) (page ${popupDom.x},${popupDom.y}), not a vibeOS window; screenshot ${await tab.shot('07-notification.png')}`);
	// the menu's Test Notification runs notify-send in the session as well
	await openFromMenu('Test Notification (native)');
	await poll('notify-send from the menu to finish', async () => (await sessionLog()) ?? [], (log) => log.filter((l) => /^kernel: notify-send\[\d+\] exited with status 0$/.test(l)).length >= 2, T(30000));
	pass('menu Demos > Test Notification (native) ran notify-send in the session, which exited 0');

	// 8. programs started by programs: xfrun4 runs xfce4-about, the settings
	// manager starts Appearance; each window has its own program's identity
	await focus(term.id);
	await tab.type('xfrun4 &');
	await tab.key('Enter');
	const run = await waitWindow((w) => w.program === 'xfce4-appfinder', 'xfrun4\'s window', T(60000));
	await focus(run.id);
	await pause(1000);
	await tab.type('xfce4-about');
	await pause(400);
	await tab.key('Enter');
	const about = await waitWindow((w) => w.program === 'xfce4-about', 'the xfce4-about window', T(60000));
	procs = await processes();
	const aboutProc = named(procs, 'xfce4-about')[0];
	const aboutDom = await domWindow(about.id);
	assert.deepEqual([aboutDom.appId, aboutDom.pid], ['native-xfce-about', aboutProc.pid], 'xfce4-about\'s window identity');
	assert.equal((await dock('native-xfce-about'))?.count, 1, 'xfce4-about\'s taskbar entry');
	const runProc = procs.find((p) => p.pid === run.pid);
	pass(`"xfrun4 &" in the shell opened xfce4-appfinder's run dialog "${run.title}" (pid ${run.pid}, group native-appfinder), which started xfce4-about as process ${aboutProc.pid} (parent ${aboutProc.ppid}, ${runProc ? `xfrun4 still running` : 'xfrun4 ended'}): its window "${aboutDom.title}" is a vibeOS window in group native-xfce-about; screenshot ${await tab.shot('08-xfce4-about.png')}`);
	await clickButton(about.id, 'close');
	await poll('xfce4-about to close and exit', async () => ({dom: await domWindow(about.id), procs: named(await processes(), 'xfce4-about').length}), (r) => r.dom == null && r.procs === 0, T(30000));
	pass('the vibeOS close button closed xfce4-about\'s last window and the process exited');
	if(await domWindow(run.id)){
		await clickButton(run.id, 'close');
		await poll('xfrun4\'s window to close', () => domWindow(run.id).then((d) => d == null), (gone) => gone, T(20000));
	}

	await openFromMenu('Xfce Settings (native)');
	const manager = await waitWindow((w) => w.program === 'xfce4-settings-manager', 'the settings manager window', T(120000));
	await pause(2500);
	const managerDom = await focus(manager.id);
	await tab.shot('09-settings-manager.png');
	// Appearance, the first entry of the manager's first category (a single click starts it)
	const appearanceAt = {x: managerDom.content.x + 100, y: managerDom.content.y + 95};
	let appearance = null;
	for(let i = 0; i < 3 && appearance == null; i++){
		await tab.click(appearanceAt.x, appearanceAt.y);
		appearance = await waitWindow((w) => w.program === 'xfce4-appearance-settings', 'the Appearance window', T(i < 2 ? 20000 : 90000)).catch(() => null);
	}
	assert.ok(appearance, 'the settings manager started Appearance');
	procs = await processes();
	const managerProc = named(procs, 'xfce4-settings-manager')[0];
	const appearanceProc = named(procs, 'xfce4-appearance-settings')[0];
	assert.equal(appearanceProc.ppid, managerProc.pid, 'Appearance is a child process of the settings manager');
	const appearanceDom = await domWindow(appearance.id);
	assert.deepEqual([appearanceDom.appId, appearanceDom.pid], ['native-xfce-appearance', appearanceProc.pid], 'Appearance\'s window identity');
	assert.deepEqual([(await domWindow(manager.id)).appId], ['native-xfce-settings'], 'the settings manager\'s identity');
	pass(`Xfce Settings (native): "${managerDom.title}" (xfce4-settings-manager[${managerProc.pid}], group native-xfce-settings); a click on Appearance started xfce4-appearance-settings[${appearanceProc.pid}] (parent ${appearanceProc.ppid}), whose "${appearanceDom.title}" window is a vibeOS window in group native-xfce-appearance; screenshot ${await tab.shot('10-appearance.png')}`);
	await clickButton(appearance.id, 'close');
	await poll('Appearance to close and exit', async () => ({dom: await domWindow(appearance.id), procs: named(await processes(), 'xfce4-appearance-settings').length}), (r) => r.dom == null && r.procs === 0, T(30000));
	await clickButton(manager.id, 'close');
	await poll('the settings manager to close and exit', async () => ({dom: await domWindow(manager.id), procs: named(await processes(), 'xfce4-settings-manager').length}), (r) => r.dom == null && r.procs === 0, T(30000));
	pass('the vibeOS close buttons closed Appearance and the settings manager; both processes exited');

	await openFromMenu('Application Finder (native)');
	const finder = await waitWindow((w) => w.program === 'xfce4-appfinder' && w.title === 'Application Finder', 'the Application Finder window', T(120000));
	await openFromMenu('Notifications (native)');
	const config = await waitWindow((w) => w.program === 'xfce4-notifyd-config', 'the xfce4-notifyd-config window', T(120000));
	await pause(1500);
	const finderDom = await domWindow(finder.id);
	const configDom = await domWindow(config.id);
	assert.deepEqual([finderDom.appId, configDom.appId], ['native-appfinder', 'native-notifyd'], 'the identities of the finder and of the notification settings');
	pass(`Application Finder (native) and Notifications (native) opened "${finderDom.title}" (group native-appfinder) and "${configDom.title}" (group native-notifyd) in the same session; screenshot ${await tab.shot('11-appfinder-notifyd-config.png')}`);
	for(const [w, name] of [[finder, 'xfce4-appfinder'], [config, 'xfce4-notifyd-config']]){
		await clickButton(w.id, 'close');
		await poll(`${name} to close`, async () => ({dom: await domWindow(w.id), procs: named(await processes(), name).length}), (r) => r.dom == null && (name !== 'xfce4-notifyd-config' || r.procs === 0), T(30000));
	}
	pass('their vibeOS close buttons closed both windows; xfce4-notifyd-config exited');

	// 9. closing: Mousepad's window holds the saved x.txt and a modified
	// Untitled document; its vibeOS close button makes Mousepad ask in a
	// modal transient vibeOS window, and Don't Save ends Mousepad
	await focus(editor.id);
	await tab.type('unsaved words');
	await waitWindow((w) => w.id === editor.id && w.title.startsWith('*'), 'the modified mark on the Untitled document', T(15000));
	await clickButton(editor.id, 'close');
	const save = await waitWindow((w) => w.program === 'mousepad' && w.id !== editor.id, 'Mousepad\'s save changes dialog', T(30000));
	await pause(800);
	const saveDom = await domWindow(save.id);
	assert.equal(save.transientFor, editor.id, 'the save dialog is transient for its editor');
	assert.ok(saveDom.active && saveDom.z > (await domWindow(editor.id)).z, 'the save dialog is above its editor and active');
	assert.deepEqual([saveDom.appId, saveDom.program], ['native-mousepad', 'mousepad'], 'the save dialog has Mousepad\'s identity');
	const saveShot = await tab.shot('12-mousepad-save-dialog.png');
	// Don't Save, the middle one of the dialog's three buttons
	await tab.click(saveDom.content.x + Math.round(saveDom.content.w / 2), saveDom.content.y + saveDom.content.h - 16);
	await poll('Mousepad to close and exit', async () => ({windows: (await windows()).filter((w) => w.program === 'mousepad').length, procs: named(await processes(), 'mousepad').length, clients: await sessionEval('return [...f.contentWindow.vibeosClients.keys()].filter(n => n.startsWith("mousepad["));')}), (r) => r.windows === 0 && r.procs === 0 && r.clients.length === 0, T(30000));
	assert.equal(await readFile(`${home}/x.txt`), saved, 'x.txt keeps what was saved');
	pass(`the vibeOS close button on Mousepad's window (x.txt saved, Untitled modified) made Mousepad ask in "${saveDom.title}", a vibeOS window with Mousepad's identity, transient for the editor${save.modal ? ', modal' : ''} (screenshot ${saveShot}); Don't Save closed the dialog and Mousepad's last window, and mousepad[${mousepad[0].pid}] exited with its worker`);

	// Thunar's last window and the terminal
	await clickButton(thunar.id, 'close');
	await poll('Thunar to close and exit', async () => ({windows: (await windows()).filter((w) => w.program === 'thunar').length, procs: named(await processes(), 'thunar').length}), (r) => r.windows === 0 && r.procs === 0, T(30000));
	await clickButton(term.id, 'close');
	await poll('the terminal to close and exit', async () => ({windows: (await windows()).filter((w) => w.program === 'xfce4-terminal').length, procs: named(await processes(), 'xfce4-terminal').length}), (r) => r.windows === 0 && r.procs === 0, T(30000));
	// the terminal's hangup ends its shell, dsh in the vibeOS kernel, which
	// gets a moment to act on SIGHUP before it is ended
	procs = await poll('the shell to end after the hangup', processes, (list) => !list.some((p) => p.host), T(10000));
	const left = await tab.eval('document.querySelectorAll(".vo-window[data-gtk-surface]").length');
	assert.equal(left, 0, 'no GTK window is left');
	assert.deepEqual(procs.map((p) => p.name).sort(), ['xfce4-notifyd', 'xfconfd'], `only the session services run: ${JSON.stringify(procs)}`);
	assert.equal(await tab.eval('document.querySelectorAll("iframe.vo-native-session-frame").length'), 1, 'the session stays for the next launch');
	const exits = {thunar: await exitStatus('thunar', thunar.pid), 'xfce4-terminal': await exitStatus('xfce4-terminal', term.pid), mousepad: await exitStatus('mousepad', mousepad[0].pid)};
	assert.deepEqual(exits, {thunar: 'exited with status 0', 'xfce4-terminal': 'exited with status 0', mousepad: 'exited with status 0'}, 'the programs exited normally');
	pass(`the vibeOS close buttons closed Thunar's last window and the terminal: thunar and xfce4-terminal exited (${Object.entries(exits).map(([k, v]) => `${k} ${v}`).join(', ')}); only the session services ${procs.map((p) => `${p.name}[${p.pid}]`).join(', ')} run and the session frame stays for the next launch; screenshot ${await tab.shot('13-closed.png')}`);

	assert.deepEqual(await failures(), [], 'session failures');
	await pause(1000);
	assert.deepEqual(errors, [], 'uncaught errors on the page or in workers');
	const fullLog = await sessionLog();
	await writeFile(join(shots, 'session-log.txt'), fullLog.join('\n') + '\n');
	pass(`no uncaught errors on the page or in its ${workers.size} workers, and no FAIL line in ${fullLog.length} session log lines (${join(shots, 'session-log.txt')})`);

	// 11. the session dies (its page goes away while Thunar runs): the window
	// manager lets go of its windows, a message window says so, and the next
	// launch starts a new session
	await openFromMenu('Thunar (native)');
	const doomed = await waitWindow((w) => w.program === 'thunar', 'Thunar in the running session', T(60000));
	assert.equal(await tab.eval('document.querySelectorAll("iframe.vo-native-session-frame").length'), 1, 'the launch reused the session frame');
	await tab.eval(`${frame}.dataset.smokeOld = '1'`);
	await tab.eval(`${frame}.contentWindow.location.replace('about:blank')`);
	const ended = await poll('the session teardown', () => tab.eval(`({frames: document.querySelectorAll('iframe.vo-native-session-frame').length, gtk: document.querySelectorAll('.vo-window[data-gtk-surface]').length, messages: [...document.querySelectorAll('.vo-native-gtk-message')].map((p) => p.textContent)})`),
		(r) => r.frames === 0 && r.gtk === 0 && r.messages.some((t) => /native session ended/.test(t)), T(20000));
	const endShot = await tab.shot('14-session-ended.png');
	await tab.eval('[...document.querySelectorAll(".vo-window")].filter((w) => w.querySelector(".vo-native-gtk-message")).forEach((w) => w.querySelector(".vo-window-close").click())');
	await openFromMenu('Thunar (native)');
	const reborn = await waitWindow((w) => w.program === 'thunar' && w.id !== 0, 'Thunar in a new session', T(120000));
	const fresh = await tab.eval('[...document.querySelectorAll("iframe.vo-native-session-frame")].map((f) => f.dataset.smokeOld ?? "new")');
	assert.deepEqual(fresh, ['new'], 'one new session frame');
	assert.deepEqual([reborn.dom.appId, reborn.dom.program], ['native-thunar', 'thunar'], 'Thunar\'s identity in the new session');
	await clickButton(reborn.id, 'close');
	await poll('Thunar in the new session to exit', async () => ({dom: await domWindow(reborn.id), procs: named(await processes(), 'thunar').length}), (r) => r.dom == null && r.procs === 0, T(30000));
	assert.deepEqual(await failures(), [], 'new session failures');
	await pause(1000);
	assert.deepEqual(errors, [], 'uncaught errors after the session ended');
	pass(`the session's page went away while thunar[${doomed.pid}] ran: its window closed, the frame was removed and a message window said "${ended.messages.find((t) => /native session ended/.test(t))}" (screenshot ${endShot}); the next Thunar (native) started a new session frame, thunar[${reborn.pid}] got Thunar's identity and its close button ended it; still no uncaught error`);
} catch (error) {
	console.error('FAIL', error && error.stack ? error.stack : error);
	try { if(tab)await tab.shot('failure.png'); } catch {}
	try {
		console.error('managed windows:', JSON.stringify(await windows()));
		console.error('taskbar:', JSON.stringify(await tab.eval('[...document.querySelectorAll(".vo-docklike-item, .vo-tasklist-button")].map(b => b.dataset.appId + ":" + b.dataset.count)')));
		console.error('processes:', JSON.stringify(await processes()));
	} catch {}
	try {
		const log = await sessionLog();
		if(log)console.error('session log tail:\n' + log.slice(-40).join('\n'));
	} catch {}
	process.exitCode = 1;
} finally {
	await stopChromium();
	if(errors.length)console.error('uncaught errors:', errors);
}
