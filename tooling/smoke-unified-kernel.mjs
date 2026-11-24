// Real Chromium verification of the unified kernel (docs/UNIFIED_KERNEL.md):
// the native XFCE programs of the session and the vibeOS kernel share one
// file system (home /home/user), xfce4-terminal runs dsh, dsh runs native
// programs in the session, and ps lists the processes of both kernels.
// All input is trusted CDP input on the vibeOS page.
//
// The script starts its own headless Chromium with a fresh profile under
// /tmp/vbuni-*, and kills it and deletes the profile when it ends:
//
//   VIBEOS_CDP_PORT=9476 node tooling/smoke-unified-kernel.mjs
//
// VIBEOS_TEST_URL (default http://127.0.0.1:4321/) is a running dev or
// preview server of the full build with the staged session runtime;
// VIBEOS_CDP_PORT (required, never 9357) is the port of the Chromium it
// starts; VIBEOS_LITE_URL, when set, is a server of the lite build, where
// the shell must not find native programs; VIBEOS_CHROMIUM is the Chromium
// binary; VIBEOS_NATIVE_SLOW=2 doubles the timeouts on a loaded machine.
// Screenshots go to .parity/unified-kernel/.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const liteOrigin = process.env.VIBEOS_LITE_URL ?? '';
const port = process.env.VIBEOS_CDP_PORT ?? '';
const chromium = process.env.VIBEOS_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const slow = Number(process.env.VIBEOS_NATIVE_SLOW ?? '1') || 1;
const T = (ms) => Math.round(ms * slow);
const cdpUrl = `http://127.0.0.1:${port}`;
const shots = join(dirname(dirname(fileURLToPath(import.meta.url))), '.parity/unified-kernel');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const width = 1280;
const height = 800;
// a token that makes this run's files and output lines unique
const token = String(Date.now() % 1000000);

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
	async click(x, y) {
		await this.move(x, y);
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1});
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1});
	}
	// one key: KEY is a DOM key name or one character, MODS a CDP modifier
	// mask (2 Ctrl, 8 Shift, 1 Alt)
	async key(key, mods = 0) {
		const named = {
			Enter: {code: 'Enter', keyCode: 13, text: '\r'}, Escape: {code: 'Escape', keyCode: 27}, Tab: {code: 'Tab', keyCode: 9},
			Backspace: {code: 'Backspace', keyCode: 8}, F2: {code: 'F2', keyCode: 113}, End: {code: 'End', keyCode: 35},
		}[key];
		let info = named;
		if(info == null){
			const special = {' ': ['Space', 32], '>': ['Period', 190], '|': ['Backslash', 220], '-': ['Minus', 189], '/': ['Slash', 191], '.': ['Period', 190], '~': ['Backquote', 192], '&': ['Digit7', 55], '_': ['Minus', 189], '=': ['Equal', 187], ':': ['Semicolon', 186], '$': ['Digit4', 52], '"': ['Quote', 222], "'": ['Quote', 222], ';': ['Semicolon', 186], '%': ['Digit5', 53], '?': ['Slash', 191]}[key];
			const upper = key.toUpperCase();
			const [code, keyCode] = special ?? [/[a-z]/i.test(key) ? `Key${upper}` : /[0-9]/.test(key) ? `Digit${key}` : '', upper.charCodeAt(0)];
			info = {code, keyCode, text: mods & 2 ? undefined : key};
			if(/[A-Z>|~&_:$"%?]/.test(key))mods |= 8;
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
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return '.parity/unified-kernel/' + name;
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
	profile = mkdtempSync('/tmp/vbuni-');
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

// ---- the page, the session and its windows ----

const boot = async (url) => {
	await tab.send('Page.navigate', {url});
	await pause(500);
	await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot', T(60000));
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
};
const frame = 'document.querySelector("iframe.vo-native-session-frame")';
const sessionEval = (body) => tab.eval(`(() => { const f = ${frame}; const s = f && f.contentWindow.vibeosSession; if(!s)return null; ${body} })()`);
const processes = () => sessionEval('return s.processes();');
const named = (list, name) => (list ?? []).filter((p) => p.name === name);
const sessionLog = async () => JSON.parse((await sessionEval('return JSON.stringify(f.contentWindow.vibeosGtkLog || []);')) ?? '[]');
const failures = async () => ((await sessionLog()) ?? []).filter((e) => /^(vibeos-host|vibeos-session|kernel|kernel-fs|native-fs|native-host): FAIL\b/.test(e) || /Aborted\(|RuntimeError|memory access out of bounds/.test(e));
// the output of xfce4-terminal's pty (the session kernel's transcript)
const transcript = async () => (await sessionEval('const k = s.kernel; const t = k.transcripts[k.transcripts.length - 1]; return t ? k.transcriptText(t) : null;'))?.output ?? '';
const wm = async () => (await tab.eval('window.vibeosGtkWm.sessions()')).find((s) => s.appId === 'native-session');
const windows = async () => (await wm())?.windows ?? [];
const windowOf = (id) => `document.querySelector('.vo-window[data-gtk-surface="${id}"]')`;
const domWindow = (id) => tab.eval(`(() => {
	const w = ${windowOf(id)};
	if(!w)return null;
	const holder = w.querySelector('.vo-gtk-holder');
	const h = holder.getBoundingClientRect();
	return {appId: w.dataset.appId, program: w.dataset.gtkProgram ?? '', pid: Number(w.dataset.gtkPid ?? 0), title: w.querySelector('.vo-window-title')?.textContent ?? '', active: w.classList.contains('vo-active'), focused: holder === document.activeElement, content: {x: h.x, y: h.y, w: h.width, h: h.height}};
})()`);
const waitWindow = (predicate, label, timeout = T(120000)) => poll(label, async () => {
	const found = (await windows()).find(predicate);
	if(!found)return null;
	const dom = await domWindow(found.id);
	return dom ? {...found, dom} : null;
}, (w) => w != null, timeout);
const area = () => tab.eval('(() => { const tops = [...document.querySelectorAll(".vo-panel")].map((p) => p.getBoundingClientRect()).filter((r) => r.height > 0 && r.y === 0 && r.width > 200); return {x: 0, y: tops.length ? Math.max(...tops.map((r) => r.bottom)) : 26}; })()');
const clickButton = async (id, name) => {
	const at = async () => tab.eval(`(() => { const b = ${windowOf(id)}?.querySelector('.vo-window-${name}'); if(!b)return null; const r = b.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; return {x, y, hit: document.elementFromPoint(x, y)?.closest('button') === b}; })()`);
	let point = await at();
	assert.ok(point, `the ${name} button of window ${id}`);
	if(!point.hit){
		await focus(id);
		point = await at();
		assert.ok(point.hit, `the ${name} button of window ${id} is visible after raising it`);
	}
	await tab.click(point.x, point.y);
};
// the menu entries of the native programs (src/dom/xdgMenu.ts)
const menuPaths = {
	'Thunar (native)': ['Accessories', 'Thunar File Manager'],
	'Terminal (native)': ['System', 'Xfce Terminal'],
};
const openFromMenu = (label) => poll(`the menu entry ${label}`, () => tab.eval(`(() => {
	const path = ${JSON.stringify(menuPaths[label])};
	const find = (text) => [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
		.find(node => node.querySelector(':scope > .vo-menu-item > span')?.textContent === text);
	if(!path.every(find))return false;
	const menu = document.querySelector('.vo-application-menu');
	if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
	for(const label of path)find(label).querySelector(':scope > .vo-menu-item').click();
	return true;
})()`), (done) => done === true, T(30000));
// a point of window ID no other window covers: its titlebar, else its surface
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
const focus = async (id) => {
	for(let i = 0; i < 5; i++){
		const d = await domWindow(id);
		if(d.active && d.focused)return d;
		const at = await visiblePoint(id);
		assert.ok(at, `window ${id} is covered by other windows`);
		await tab.click(at.x, at.y);
		await pause(400);
	}
	return poll(`window ${id} to be active`, () => domWindow(id), (d) => d.active && d.focused, T(10000));
};

// ---- the two shells: dsh on xfce4-terminal's pty, dsh in the HTML Terminal ----

// types LINE into xfce4-terminal and waits until its output after the line matches WANT
const native = async (line, want, timeout = T(60000)) => {
	const before = (await transcript()).length;
	await tab.type(line);
	await tab.key('Enter');
	return poll(`"${line}" in xfce4-terminal to print ${want}`, async () => (await transcript()).slice(before), (s) => want.test(s), timeout);
};
const prompt = /[$#] $/;
const htmlScreen = () => tab.eval('[...(document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-rows")?.children ?? [])].map((r) => r.textContent.replace(/\\s+$/, "")).join("\\n")');
const htmlFocus = async () => {
	const done = await tab.eval('(() => { const input = document.querySelector(".vo-terminal-pane:not([hidden]) .xterm-helper-textarea"); if(!input)return false; input.focus(); return document.activeElement === input; })()');
	assert.ok(done, 'the HTML Terminal\'s input');
};
// runs LINE in the HTML Terminal and waits until its screen matches WANT
const html = async (line, want, timeout = T(60000)) => {
	await htmlFocus();
	await tab.send('Input.insertText', {text: line});
	await tab.key('Enter');
	return poll(`"${line}" in the HTML Terminal to print ${want}`, htmlScreen, (s) => want.test(s), timeout);
};
const openHtmlTerminal = async () => {
	assert.equal(await tab.eval('window.vibeosApps.open("terminal")'), true, 'window.vibeosApps.open("terminal")');
	await poll('the HTML Terminal\'s shell prompt', htmlScreen, (s) => /[$#]\s*$/.test(s.trimEnd() + ' '), T(45000));
};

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
		if(message.method === 'Target.attachedToTarget'){
			const {sessionId, targetInfo} = message.params;
			if(targetInfo.type !== 'worker')return;
			workers.set(sessionId, {url: targetInfo.url});
			void tab.send('Runtime.enable', {}, sessionId).catch(() => {});
			void tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
		}
	});
	await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
	await tab.send('Page.enable');
	await tab.send('Runtime.enable');
	await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
	await boot(origin);
	assert.equal(await tab.eval('crossOriginIsolated'), true, 'vibeOS page must be cross-origin isolated');
	const desk = await area();

	// 1. the HTML Terminal writes files and runs a native program
	await openHtmlTerminal();
	await html(`echo seed-${token} > $HOME/y.txt; echo html-${token} > $HOME/h-${token}.txt; echo "ok"-${token}`, new RegExp(`\\nok-${token}`));
	const theme = await html('xfconf-query -c xsettings -p /Net/ThemeName; echo "st"=$?; xfconf-query -c xsettings -p /Nope; echo "st"=$?', /\n\S+\nst=0\n[\s\S]*\bst=1\n/);
	const themeName = theme.match(/\n(\S+)\nst=0/)[1];
	pass(`the HTML Terminal's dsh wrote $HOME/y.txt and $HOME/h-${token}.txt, and ran xfconf-query, a native program, in the session: it printed "${themeName}" and exited 0, and 1 for a missing property; screenshot ${await tab.shot('01-html-terminal.png')}`);

	// 2. xfce4-terminal runs dsh, a vibeOS kernel process (a host process of the session with the same pid)
	await openFromMenu('Terminal (native)');
	const term = await waitWindow((w) => w.program === 'xfce4-terminal', 'the xfce4-terminal window');
	await poll('xfce4-terminal\'s shell prompt', transcript, (s) => prompt.test(s), T(60000));
	let procs = await processes();
	const terminalProc = named(procs, 'xfce4-terminal')[0];
	const shellProc = procs.find((p) => p.host && p.ppid === terminalProc.pid);
	assert.ok(shellProc && shellProc.name === 'dsh', `xfce4-terminal's child is dsh, a host process: ${JSON.stringify(procs)}`);
	await focus(term.id);
	const shellOut = await native('echo "shell"=$SHELL "pid"=$$; ps -o pid,args', new RegExp(`shell=/bin/dsh pid=${shellProc.pid}[\\s\\S]*\\n\\s*${shellProc.pid}\\s+(/bin/)?dsh\\r?\\n`));
	await native(`cat $HOME/h-${token}.txt`, new RegExp(`\\nhtml-${token}\\r?\\n`));
	pass(`xfce4-terminal[${terminalProc.pid}]'s shell is dsh[${shellProc.pid}] (a vibeOS kernel process: $SHELL is /bin/dsh, $$ is ${shellProc.pid}, its ps lists it); it reads $HOME/h-${token}.txt that the HTML Terminal wrote (${shellOut.split(/\r?\n/).length} lines of output)`);

	// 3. mousepad & from dsh: a job, a native process, a window; Mousepad saves
	// a file that both shells read
	const started = await native('mousepad $HOME/y.txt &', /\[1\] \d+/);
	const jobPid = Number(started.match(/\[1\] (\d+)/)[1]);
	const editor = await waitWindow((w) => w.program === 'mousepad' && /y\.txt - Mousepad$/.test(w.title), 'Mousepad\'s y.txt window');
	procs = await processes();
	const mousepad = named(procs, 'mousepad');
	assert.equal(mousepad.length, 1, `one mousepad: ${JSON.stringify(procs)}`);
	assert.equal(mousepad[0].ppid, jobPid, `mousepad[${mousepad[0].pid}] is the child of the job ${jobPid}`);
	await focus(term.id);
	await native('jobs', /\[1\]\+?\s+Running\s+mousepad \$HOME\/y\.txt/);
	await native('ps', new RegExp(`\\n\\s*${mousepad[0].pid}\\s.*mousepad`));
	await focus(editor.id);
	await tab.key('End', 2);
	const line = `saved-by-mousepad-${token}`;
	await tab.type(line);
	await tab.key('Enter');
	await waitWindow((w) => w.id === editor.id && w.title.startsWith('*'), 'the modified mark in Mousepad\'s title', T(15000));
	await tab.key('s', 2);
	await waitWindow((w) => w.id === editor.id && !w.title.startsWith('*'), 'the title without the modified mark after Ctrl+S', T(15000));
	await focus(term.id);
	await native('cat $HOME/y.txt', new RegExp(`seed-${token}\\r?\\n${line}`));
	await html('cat $HOME/y.txt', new RegExp(`seed-${token}\\n${line}`));
	const htmlPs = await html('ps | grep -E "mousepad|xfce4-terminal"', new RegExp(`\\n\\s*${mousepad[0].pid}\\s.*mousepad`));
	assert.match(htmlPs, new RegExp(`\\n\\s*${terminalProc.pid}\\s.*xfce4-terminal`), 'the HTML Terminal\'s ps lists xfce4-terminal');
	pass(`"mousepad $HOME/y.txt &" in xfce4-terminal's dsh printed [1] ${jobPid}; mousepad[${mousepad[0].pid}] (child of the job ${jobPid}) opened "${editor.title}"; jobs lists it Running and ps lists it; Mousepad saved "${line}" with Ctrl+S and both dsh in xfce4-terminal and the HTML Terminal read it with cat; the HTML Terminal's ps lists mousepad[${mousepad[0].pid}] and xfce4-terminal[${terminalProc.pid}]; screenshot ${await tab.shot('02-mousepad-saved.png')}`);

	// 4. the job's exit status comes back through wait
	await focus(term.id);
	const before = (await transcript()).length;
	await tab.type('wait %1; echo "st"=$?');
	await tab.key('Enter');
	await pause(1000);
	await clickButton(editor.id, 'close');
	await poll('Mousepad to exit', async () => named(await processes(), 'mousepad').length, (n) => n === 0, T(30000));
	const waited = await poll('wait %1 to return', async () => (await transcript()).slice(before), (s) => /\nst=\d+/.test(s), T(30000));
	assert.match(waited, /\nst=0/, 'wait %1 returns mousepad\'s exit status 0');
	await native('xfconf-query -c xsettings -p /Nope; echo "st"=$?', /\nst=1\r?\n/);
	pass('closing Mousepad ended the job: "wait %1" returned its exit status 0; xfconf-query for a missing property returned 1 to dsh');

	// 5. Ctrl+C: a vibeOS command and a native one in the foreground
	await focus(term.id);
	let mark = (await transcript()).length;
	await tab.type('sleep 60');
	await tab.key('Enter');
	await pause(1500);
	const sigintAt = Date.now();
	await tab.key('c', 2);
	await poll('the prompt after Ctrl+C', async () => (await transcript()).slice(mark), (s) => /\^C[\s\S]*[$#] $/.test(s) || /sleep 60\r?\n[\s\S]*[$#] $/.test(s), T(10000));
	const sleepStopped = Date.now() - sigintAt;
	await native('echo "st"=$?', /\nst=130/);
	// xfce4-about keeps SIGINT's default action (Mousepad catches it to quit)
	await tab.type('xfce4-about');
	await tab.key('Enter');
	const fg = await waitWindow((w) => w.program === 'xfce4-about', 'the foreground xfce4-about window');
	const fgPid = named(await processes(), 'xfce4-about')[0]?.pid;
	await focus(term.id);
	mark = (await transcript()).length;
	await tab.key('c', 2);
	await poll('the foreground xfce4-about to end on Ctrl+C', async () => ({procs: named(await processes(), 'xfce4-about').length, dom: await domWindow(fg.id)}), (r) => r.procs === 0 && r.dom == null, T(30000));
	await poll('the prompt after the native program ended', async () => (await transcript()).slice(mark), (s) => prompt.test(s), T(10000));
	const ended = (await sessionLog()).find((l) => l.startsWith(`kernel: xfce4-about[${fgPid}] `) && / (exited with status|killed by signal) /.test(l));
	assert.equal(ended, `kernel: xfce4-about[${fgPid}] killed by signal 2`, 'xfce4-about ended by SIGINT');
	await native('echo "st"=$?', /\nst=130\r?\n/);
	pass(`Ctrl+C in xfce4-terminal interrupted "sleep 60" (prompt after ${sleepStopped} ms, status 130) and the foreground native xfce4-about[${fgPid}] (killed by SIGINT in the session, its window closed, dsh's $? is 130)`);

	// 6. a file the HTML Terminal writes shows in Thunar after View > Reload
	await openFromMenu('Thunar (native)');
	const thunar = await waitWindow((w) => w.program === 'thunar' && w.title === 'user - Thunar', 'Thunar\'s "user - Thunar" window');
	await pause(1500);
	await html(`echo for-thunar > $HOME/t-${token}.txt; echo "ok"-t`, /\nok-t/);
	await focus(thunar.id);
	const dom = await domWindow(thunar.id);
	await tab.click(dom.content.x + 98, dom.content.y + 12);
	const viewMenu = await poll('the View menu overlay', async () => (await wm()).overlays.find((o) => o.visible && o.height > 200), (o) => o != null, T(15000));
	await pause(500);
	// Reload is the first item of the View menu
	await tab.click(desk.x + viewMenu.x + 55, desk.y + viewMenu.y + 16);
	await poll('the View menu to close', async () => (await wm()).overlays.filter((o) => o.visible), (l) => l.length === 0, T(10000));
	await pause(1500);
	await tab.key('s', 2);
	const pattern = await waitWindow((w) => /Select by Pattern/.test(w.title), 'the Select by Pattern dialog', T(30000));
	await pause(500);
	await tab.type(`t-${token}.txt`);
	await tab.key('Enter');
	await poll('the pattern dialog to close', async () => (await windows()).some((w) => w.id === pattern.id), (open) => !open, T(15000));
	await pause(500);
	await tab.key('F2');
	const rename = await waitWindow((w) => w.title === `Rename "t-${token}.txt"`, `Thunar's Rename "t-${token}.txt" dialog`, T(30000));
	const renameShot = await tab.shot('03-thunar-rename.png');
	await clickButton(rename.id, 'close');
	await poll('the dialog to close', async () => (await windows()).some((w) => w.id === rename.id), (open) => !open, T(15000));
	await clickButton(thunar.id, 'close');
	await poll('Thunar to exit', async () => named(await processes(), 'thunar').length, (n) => n === 0, T(30000));
	pass(`the HTML Terminal wrote $HOME/t-${token}.txt; after View > Reload Thunar selected it by pattern and F2 opened "${rename.title}" (screenshot ${renameShot})`);

	assert.deepEqual(await failures(), [], 'session failures');

	// 7. persistence: after a reload the files are there for both shells
	await pause(1500);
	await boot(origin);
	await openHtmlTerminal();
	await html(`cat $HOME/y.txt $HOME/t-${token}.txt`, new RegExp(`seed-${token}\\n${line}\\nfor-thunar`));
	await openFromMenu('Terminal (native)');
	const term2 = await waitWindow((w) => w.program === 'xfce4-terminal', 'xfce4-terminal after the reload');
	await poll('xfce4-terminal\'s shell prompt after the reload', transcript, (s) => prompt.test(s), T(60000));
	await focus(term2.id);
	await native(`cat $HOME/y.txt $HOME/h-${token}.txt`, new RegExp(`seed-${token}\\r?\\n${line}\\r?\\nhtml-${token}`));
	await clickButton(term2.id, 'close');
	await poll('the terminal and its shell to end', processes, (list) => !list.some((p) => p.name === 'xfce4-terminal' || p.host), T(30000));
	pass(`after a page reload the HTML Terminal and xfce4-terminal's dsh read y.txt (with Mousepad's line), h-${token}.txt and t-${token}.txt; closing xfce4-terminal ended its dsh; screenshot ${await tab.shot('04-after-reload.png')}`);

	assert.deepEqual(await failures(), [], 'session failures after the reload');
	await pause(1000);
	assert.deepEqual(errors, [], 'uncaught errors on the page or in workers');
	pass(`no uncaught errors on the page or in its ${workers.size} workers, and no FAIL line in the session log`);

	// 8. the lite build has no session: the shell does not find native programs
	if(liteOrigin){
		await boot(liteOrigin);
		await openHtmlTerminal();
		const lite = await html('mousepad; echo "st"=$?; ps', /\nst=127\n[\s\S]*PID/);
		assert.match(lite, /mousepad: command not found/, 'mousepad is not found in the lite build');
		assert.equal(await tab.eval('!!document.querySelector("iframe.vo-native-session-frame")'), false, 'no session frame in the lite build');
		await pause(500);
		assert.deepEqual(errors, [], 'uncaught errors in the lite build');
		pass('in the lite build dsh does not find mousepad (status 127), ps runs, and there is no session frame');
	}
} catch (error) {
	console.error('FAIL', error && error.stack ? error.stack : error);
	try { if(tab)await tab.shot('failure.png'); } catch {}
	try {
		console.error('managed windows:', JSON.stringify(await windows()));
		console.error('processes:', JSON.stringify(await processes()));
		console.error('xfce4-terminal output tail:', JSON.stringify((await transcript()).slice(-800)));
		console.error('HTML Terminal screen:', JSON.stringify(await htmlScreen()));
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
