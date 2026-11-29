import {bidiTab} from '../../../tooling/bidi-tab.mjs';
// Chromium smoke for the vibeOS session runtime (docs/VIBEOS_SESSION.md).
// Serves .parity/vibeos-session-wasm/www with cross-origin isolation (COOP
// same-origin, COEP credentialless), launches its own headless Playwright
// Chromium with a scratch profile /tmp/vbsess-PID on CDP port 9440
// (VIBEOS_SESSION_CDP_PORT overrides it), drives the programs with real
// mouse and keyboard input through upstream broadway.js, and removes the
// browser and its profile at the end. It never touches another browser.
//
// What is checked comes from broadwayd (its toplevel registry: titles,
// sizes, focus), from the kernel (processes, exit statuses, the pty
// transcript of the terminal: what was typed and what the shell printed),
// from the kernel's file system (window.vibeosSession.fs), from the
// session log and from CDP (every exception of the page and of its
// workers, which it attaches to). Screenshots go to
// .parity/vibeos-session-wasm/screenshots.
//
// usage: node wasm/xfce/vibeos-session-wasm/smoke-vibeos-session.mjs [--probe]
// --probe loads the page with ?apps=VIBEOS_PROBE_APPS (default
// xfce4-terminal), waits, prints the toplevels, processes and log tail and
// writes a screenshot.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const firefox = process.env.VIBEOS_BROWSER === 'firefox';
const out = join(repo, '.parity/vibeos-session-wasm');
const www = join(out, 'www');
const shots = join(out, firefox ? 'screenshots-firefox' : 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.VIBEOS_SESSION_CDP_PORT ?? 9440);
const width = 1400;
const height = 900;
const probe = process.argv.includes('--probe');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json'};
// the session's home directory (the vibeOS kernel's; standalone, its own copy)
const home = '/home/user';
const results = [];
// the machine may be loaded: every wait is long, none is a sleep that a
// check depends on
const slow = Number(process.env.VIBEOS_SESSION_SLOW ?? 1);
const T = ms => ms * slow;

function step(label) {
	console.log(`-- ${label}`);
}

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

async function poll(label, read, accept, timeout = T(30000)) {
	const end = Date.now() + timeout;
	let value;
	for(;;){
		value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)?.slice(0, 2000)}`);
		await pause(250);
	}
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'index.html' : path);
		if(!file.startsWith(www) || !existsSync(file) || !statSync(file).isFile()){
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, {
			'Content-Type': types[extname(file)] ?? 'application/octet-stream',
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'credentialless',
			'Cache-Control': 'no-store',
		});
		createReadStream(file).pipe(res);
	});
	return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)));
}

class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.errors = [];
		this.workers = new Map();
		socket.on('message', data => {
			const msg = JSON.parse(data);
			// workers (each process and its pthreads) are attached too, so
			// their exceptions come with a stack
			if(msg.method === 'Target.attachedToTarget'){
				const sessionId = msg.params.sessionId;
				this.workers.set(sessionId, msg.params.targetInfo.url);
				this.raw({method: 'Target.setAutoAttach', params: {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId});
				this.raw({method: 'Runtime.enable', sessionId});
			}
			if(msg.method === 'Runtime.exceptionThrown'){
				const d = msg.params.exceptionDetails;
				const text = d.exception?.description ?? d.text;
				const where = msg.sessionId ? `worker ${this.workers.get(msg.sessionId) ?? msg.sessionId}: ` : '';
				const stack = d.stackTrace && !/\n\s+at /.test(text) ? '\n' + d.stackTrace.callFrames.map(f => `    at ${f.functionName || '?'} (${f.url}:${f.lineNumber + 1})`).join('\n') : '';
				this.errors.push(where + text + stack);
			}
			if(!msg.id || !this.pending.has(msg.id))return;
			const {ok, fail} = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if(msg.error)fail(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}
	// a command whose reply nobody waits for (worker sessions)
	raw(msg) {
		this.socket.send(JSON.stringify({id: ++this.id, ...msg}));
	}
	send(method, params = {}, timeout = T(30000)) {
		const id = ++this.id;
		return new Promise((ok, fail) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				fail(Error(`CDP ${method} got no reply in ${timeout} ms: the page main thread is blocked`));
			}, timeout);
			this.pending.set(id, {ok: v => {clearTimeout(timer); ok(v);}, fail: e => {clearTimeout(timer); fail(e);}});
			this.socket.send(JSON.stringify({id, method, params}));
		});
	}
	async eval(expression) {
		const res = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, T(120000));
		if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	async log() {
		return (await this.eval('[...(window.vibeosGtkLog || [])].join("\\n")')) ?? '';
	}
	async logTail(n) {
		return (await this.log()).split('\n').slice(-n).join('\n');
	}
	async toplevels() {
		return JSON.parse(await this.eval('window.vibeosDisplay ? window.vibeosDisplay.toplevels() : window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
	}
	async until(predicate, label, timeout = T(60000)) {
		const end = Date.now() + timeout;
		let last = null;
		while(Date.now() < end){
			last = await this.toplevels();
			const hit = predicate(last);
			if(hit)return hit;
			await pause(250);
		}
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${await this.logTail(40)}`);
	}
	async processes() {
		return this.eval('window.vibeosSession.processes()');
	}
	// window.vibeosSession.fs is async (kernel-fs.mjs), so the catch has to
	// await it: without the await a missing name rejects the evaluation and
	// a poll for a file that does not exist yet fails on its first read
	// instead of reading again (the Thunar ~/FromThunar step, errno 44 in
	// Chromium and "Missing stack" in Firefox, 2026-11-28)
	async fs(op, path, data) {
		return this.eval(`(async () => { try { const r = await window.vibeosSession.fs(${JSON.stringify(op)}, ${JSON.stringify(path)}, ${JSON.stringify(data ?? null)}); return r instanceof Uint8Array ? [...r] : r; } catch (e) { return {error: e.message, errno: e.errno}; } })()`);
	}
	// what the terminal's pty carried: typed input and the shell's output
	async transcript() {
		return this.eval(`(() => { const k = window.vibeosSession.kernel; const t = k.transcripts[k.transcripts.length - 1]; return t ? k.transcriptText(t) : null; })()`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'}, T(60000));
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/vibeos-session-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, button = 'left', clickCount = 1) {
		const buttons = {left: 1, right: 2, middle: 4}[button];
		await this.move(x, y);
		await pause(80);
		for(let i = 1; i <= clickCount; i++){
			await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount: i, buttons});
			await pause(60);
			await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount: i, buttons: 0});
			await pause(60);
		}
	}
	// one key: KEY is a DOM key name or one character, MODS a CDP modifier
	// mask (2 Ctrl, 8 Shift, 1 Alt)
	async key(key, mods = 0) {
		const named = {
			Enter: {code: 'Enter', keyCode: 13, text: '\r'}, Escape: {code: 'Escape', keyCode: 27}, Tab: {code: 'Tab', keyCode: 9},
			Delete: {code: 'Delete', keyCode: 46}, Backspace: {code: 'Backspace', keyCode: 8}, F2: {code: 'F2', keyCode: 113},
			End: {code: 'End', keyCode: 35}, Home: {code: 'Home', keyCode: 36},
			ArrowDown: {code: 'ArrowDown', keyCode: 40}, ArrowUp: {code: 'ArrowUp', keyCode: 38},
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
		for(const ch of text)await this.key(ch);
	}
}

const visible = list => list.filter(t => t.visible && !t.temp);
const titled = (list, re) => list.find(t => t.visible && re.test(t.title ?? ''));
const procNamed = (list, name) => list.filter(p => p.name === name);

async function launch() {
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	if(firefox){
		try {
			const errors=[], workers=new Map();
			const tab=await bidiTab({port:cdpPort,width,height,errors,shots,workers});
			const cdp=Object.create(CDP.prototype);
			cdp.errors=errors; cdp.workers=workers;
			cdp.send=tab.send; cdp.eval=tab.eval; cdp.key=tab.key; cdp.shot=tab.shot;
			cdp.collectWorkers=tab.collectWorkers;
			return {cdp,url,close:async()=>{try{await tab.stop()}finally{server.close()}}};
		} catch(error){server.close(); throw error;}
	}
	const profile = `/tmp/vbsess-${process.pid}`;
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank',
	], {stdio: 'ignore'});
	let target;
	for(let i = 0; i < 200 && !target; i++){
		try {
			const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
			target = list.find(t => t.type === 'page');
		} catch {}
		if(!target)await pause(150);
	}
	assert.ok(target, `no page target on CDP port ${cdpPort}`);
	const socket = new WebSocket(target.webSocketDebuggerUrl, {perMessageDeflate: false});
	await new Promise((ok, fail) => {
		socket.once('open', ok);
		socket.once('error', fail);
	});
	const cdp = new CDP(socket);
	await cdp.send('Runtime.enable');
	await cdp.send('Page.enable');
	await cdp.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
	await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
	const close = async () => {
		socket.close();
		browser.kill('SIGTERM');
		await new Promise(done => {
			if(browser.exitCode != null)done();
			else {
				const t = setTimeout(() => {
					browser.kill('SIGKILL');
					done();
				}, 5000);
				browser.once('exit', () => {
					clearTimeout(t);
					done();
				});
			}
		});
		server.close();
		// the browser's helper processes may still write into the profile
		for(let i = 0; ; i++){
			try {
				await rm(profile, {recursive: true, force: true});
				break;
			} catch (err) {
				if(i >= 20)throw err;
				await pause(500);
			}
		}
	};
	return {cdp, url, close};
}

async function waitReady(cdp) {
	const end = Date.now() + T(240000);
	while(Date.now() < end){
		const state = await cdp.eval(`(async () => {
			if(!window.vibeosSession)return 'loading';
			const log = window.vibeosSession.lines.join('\\n');
			if(/vibeos-session: FAIL/.test(log))return 'fail';
			const r = await Promise.race([window.vibeosSession.ready.then(() => 'ready'), new Promise(ok => setTimeout(() => ok('waiting'), 500))]);
			return r;
		})()`);
		if(state === 'ready')return;
		if(state === 'fail')break;
		await pause(500);
	}
	throw Error(`the session did not come up\n${await cdp.logTail(60)}`);
}

// the newest window titled RE, once it has keyboard focus (a click in it
// gives it)
async function focusWindow(cdp, re, label) {
	const win = await cdp.until(list => titled(list, re), label);
	for(let i = 0; i < 5; i++){
		await cdp.click(win.x + Math.floor(win.width / 2), win.y + Math.floor(win.height / 2));
		const now = await cdp.toplevels();
		const w = now.find(t => t.id === win.id);
		if(w && w.focused && (!firefox || await cdp.eval('document.hasFocus()')))return w;
		await pause(500);
	}
	if(firefox)assert.equal(await cdp.eval('document.hasFocus()'),true,'real content focus before terminal keys');
	return cdp.until(list => list.find(t => t.id === win.id && t.focused), `focus on ${label}`, T(10000));
}

// types LINE into the focused terminal and waits until the shell printed
// WANT after it
// the close button of a toplevel's title bar (vibeos-gtk-frame.c: a 26 px
// shadow around the frame, the button 19 px from the frame's right edge)
async function closeButton(cdp, t) {
	await cdp.click(t.x + t.width - 45, t.y + 40);
}

async function shell(cdp, line, want, timeout = T(60000)) {
	const before = (await cdp.transcript())?.output.length ?? 0;
	await cdp.type(line);
	await cdp.key('Enter');
	const t = await poll(`"${line}" to print ${want}`, async () => {
		const tr = await cdp.transcript();
		return tr ? tr.output.slice(before) : '';
	}, s => want.test(s), timeout);
	return t;
}

// whether the heap of process PID holds TEXT as a C string. GTK keeps an
// entry's text NUL-terminated in its GtkEntryBuffer (and the PangoLayout
// that draws it), and the kernel holds every process's shared memory
// (proc.inbox.memory), so this reads what the program has, not what was
// sent to it
async function heapHas(cdp, pid, text) {
	return cdp.eval(`(() => {
		const proc = window.vibeosSession.kernel.procs.get(${pid});
		const memory = proc && proc.inbox && proc.inbox.memory;
		if(!memory)return null;
		const heap = new Uint8Array(memory.buffer);
		const want = new TextEncoder().encode(${JSON.stringify(text)} + '\\0');
		for(let i = heap.indexOf(want[1], 1); i !== -1; i = heap.indexOf(want[1], i + 1)){
			let j = 0;
			while(j < want.length && heap[i - 1 + j] === want[j])j++;
			if(j === want.length)return true;
		}
		return false;
	})()`);
}

// types TEXT into the run box of xfce4-appfinder PID (its toplevel focused)
// until the program's entry holds it; clears and retypes when it does not.
// Returns how many typings it took.
async function runBoxType(cdp, pid, text, tries = 3) {
	assert.equal(await heapHas(cdp, pid, text), false, `xfce4-appfinder ${pid} holds ${JSON.stringify(text)} before it was typed, so the entry cannot be read back`);
	for(let n = 1; n <= tries; n++){
		await cdp.until(list => list.find(t => t.app_id === 'xfrun4' && t.visible && t.focused), 'keyboard focus on the run box');
		if(n > 1){
			await cdp.key('a', 2);
			await cdp.key('Backspace');
		}
		await cdp.type(text);
		try {
			await poll(`the run box to read back ${JSON.stringify(text)}`, () => heapHas(cdp, pid, text), v => v === true, T(5000));
			return n;
		} catch (err) {
			console.log(`run box typing ${n} of ${tries}: ${err.message}`);
		}
	}
	throw Error(`the run box of xfce4-appfinder ${pid} did not read back ${JSON.stringify(text)} after ${tries} typings; screenshot ${await cdp.shot('07-run-box.png')}\nlog:\n${await cdp.logTail(40)}`);
}

async function scenario(cdp, url) {
	step('1. the session comes up with ?apps=xfce4-terminal');
	const t0 = Date.now();
	await cdp.send('Page.navigate', {url: `${url}?fresh=1&apps=xfce4-terminal`});
	await waitReady(cdp);
	const term = await focusWindow(cdp, /Terminal/, 'the xfce4-terminal window');
	await poll('the shell prompt', async () => (await cdp.transcript())?.output ?? '', s => /\$ $/.test(s.trimEnd() + ' ') || /vibeos:/.test(s), T(60000));
	const procs = await cdp.processes();
	assert.equal(procNamed(procs, 'xfconfd').length, 1, `one xfconfd: ${JSON.stringify(procs)}`);
	assert.equal(procNamed(procs, 'xfce4-notifyd').length, 1, 'one xfce4-notifyd');
	const buses = await cdp.eval('window.vibeosSession.services.bus ? 1 : 0');
	const daemons = await cdp.eval('document.querySelectorAll("script[src=\\"broadway.js\\"]").length');
	pass(`session up in ${Date.now() - t0} ms: one broadwayd (one broadway.js, ${daemons} script), one bus (${buses}), one xfconfd (pid ${procNamed(procs, 'xfconfd')[0].pid}), xfce4-notifyd (pid ${procNamed(procs, 'xfce4-notifyd')[0].pid}), ?apps= started xfce4-terminal: "${term.title}" ${term.width}x${term.height}; processes ${procs.map(p => `${p.name}[${p.pid}]`).join(' ')}; screenshot ${await cdp.shot('01-session.png')}`);

	step('2. the terminal: echo, a pipeline, Ctrl+C, id');
	await shell(cdp, 'echo hello-vibeos', /\r?\nhello-vibeos\r?\n/);
	await shell(cdp, 'echo abc def | tr a-z A-Z', /\r?\nABC DEF\r?\n/);
	const exitsBefore = await cdp.eval('window.vibeosSession.kernel.events.filter(e => e.kind === "exit").length');
	await cdp.type('cat');
	await cdp.key('Enter');
	await poll('cat to run', async () => (await cdp.processes()).filter(p => p.argv[0] === 'cat').length, n => n === 1);
	await pause(500);
	await cdp.key('c', 2);
	const killed = await poll('cat to end by SIGINT', () => cdp.eval(`window.vibeosSession.kernel.events.filter(e => e.kind === "exit").slice(${exitsBefore})`), l => l.some(e => e.name === 'busybox' && e.signal === 2));
	await shell(cdp, 'echo after-interrupt', /\r?\nafter-interrupt\r?\n/);
	const id = await shell(cdp, 'id', /uid=1000\(user\) gid=1000\(user\)/);
	pass(`xfce4-terminal: echo printed hello-vibeos; "echo abc def | tr a-z A-Z" printed ABC DEF (two processes over a kernel pipe); Ctrl+C ended cat with SIGINT (${JSON.stringify(killed.filter(e => e.signal === 2).map(e => e.pid))}) and the shell went on; id: ${id.match(/uid=[^\r\n]*/)[0]}; screenshot ${await cdp.shot('02-terminal.png')}`);

	step('3. one file system: cat > /tmp/f, echo > $HOME/x.txt (BusyBox hush has no tilde expansion)');
	await cdp.type('cat > /tmp/f');
	await cdp.key('Enter');
	await poll('cat > /tmp/f to run', async () => (await cdp.processes()).filter(p => p.argv[0] === 'cat').length, n => n === 1);
	await cdp.type('line-one');
	await cdp.key('Enter');
	await pause(300);
	await cdp.key('d', 2);
	await poll('cat > /tmp/f to end', async () => (await cdp.processes()).filter(p => p.argv[0] === 'cat').length, n => n === 0);
	await shell(cdp, 'cat /tmp/f', /\r?\nline-one\r?\n/);
	await shell(cdp, 'echo hi > $HOME/x.txt', /\$ $/);
	const xt = await poll('~/x.txt for the page', () => cdp.fs('text', `${home}/x.txt`), v => v === 'hi\n');
	await shell(cdp, 'cat $HOME/x.txt', /\r?\nhi\r?\n/);
	pass(`"cat > /tmp/f" then "cat /tmp/f" printed line-one (two processes, one kernel /tmp); "echo hi > $HOME/x.txt": the page reads ${JSON.stringify(xt)} and "cat $HOME/x.txt" prints hi`);

	step('4. notify-send from the terminal');
	const before = await cdp.toplevels();
	await shell(cdp, 'notify-send "Smoke title" "from the terminal"; echo sent=$?', /sent=0/);
	const popup = await cdp.until(list => list.find(t => t.visible && !before.some(b => b.id === t.id)), 'the notification popup');
	pass(`notify-send exited 0 and xfce4-notifyd showed a popup: toplevel ${popup.id} ${popup.width}x${popup.height} at ${popup.x},${popup.y} (type hint ${popup.type_hint}); screenshot ${await cdp.shot('04-notification.png')}`);

	step('5. Mousepad saves, the terminal sees it; closing its window ends it');
	await shell(cdp, 'echo seed-line > $HOME/notes.txt', /\$ $/);
	await cdp.type('mousepad $HOME/notes.txt &');
	await cdp.key('Enter');
	const mp = await focusWindow(cdp, /notes\.txt/, 'the Mousepad window');
	const mpProc = await poll('the mousepad process', async () => procNamed(await cdp.processes(), 'mousepad'), l => l.length === 1);
	await pause(1000);
	await cdp.key('End', 2);
	await cdp.type('saved-by-mousepad');
	await cdp.key('Enter');
	await cdp.key('s', 2);
	const saved = await poll('the save to reach the kernel', () => cdp.fs('text', `${home}/notes.txt`), v => typeof v === 'string' && v.includes('saved-by-mousepad'), T(60000));
	await cdp.shot('05-mousepad-saved.png');
	// the close button of its title bar (File > Quit is not used: Mousepad
	// 0.6's quit action reads its close action after the window freed it)
	await closeButton(cdp, mp);
	await poll('the mousepad process to end', async () => procNamed(await cdp.processes(), 'mousepad').length, n => n === 0);
	await cdp.until(list => !list.some(t => t.id === mp.id && t.visible), 'the Mousepad window to go');
	const clients = await cdp.eval('[...window.vibeosClients.keys()]');
	assert.ok(!clients.some(c => c.startsWith('mousepad[')), `the mousepad worker is still there: ${clients}`);
	await focusWindow(cdp, /Terminal/, 'the terminal again');
	await shell(cdp, 'cat $HOME/notes.txt', /seed-line\r?\nsaved-by-mousepad/);
	await shell(cdp, 'ls $HOME', /notes\.txt/);
	pass(`Mousepad (pid ${mpProc[0].pid}, started from the shell) opened ~/notes.txt, typed text and Ctrl+S saved it: the kernel file is ${JSON.stringify(saved)}; "cat $HOME/notes.txt" and "ls $HOME" in the terminal show it; the title bar close button closed its last window, the process ended and its worker is gone (clients: ${clients.join(' ')})`);

	step('6. Thunar: View > Reload shows the Mousepad file; File > Create Folder; closing its window ends it');
	await cdp.type('thunar $HOME &');
	await cdp.key('Enter');
	const th = await focusWindow(cdp, /Thunar$/, 'the Thunar window');
	await pause(2000);
	const W = (x, y) => [th.x + x, th.y + y];
	// Thunar's menu bar, measured in its own smoke (wasm/xfce/thunar-wasm/smoke-thunar.mjs):
	// File at (43,71) and View at (123,71) of the window
	await cdp.click(...W(123, 71));
	const viewMenu = await cdp.until(list => list.find(t => t.temp && t.visible && t.height > 300), 'the View menu');
	await cdp.click(viewMenu.x + 55, viewMenu.y + 16);
	await pause(1500);
	// select the file by pattern (Edit > Select by Pattern, Ctrl+S) and ask
	// to rename it: the dialog names the file Thunar sees
	await cdp.key('s', 2);
	await cdp.until(list => titled(list, /Select by Pattern/), 'the Select by Pattern dialog');
	await pause(500);
	await cdp.type('notes.txt');
	await cdp.key('Enter');
	await cdp.until(list => !titled(list, /Select by Pattern/), 'the pattern dialog to close');
	await pause(500);
	await cdp.key('F2');
	const rename = await cdp.until(list => titled(list, /^Rename "notes\.txt"$/), 'Rename "notes.txt"');
	await pause(400);
	await cdp.key('Escape');
	await cdp.until(list => !titled(list, /^Rename /), 'the rename dialog to close');
	// under load a click on Create Folder can close the File menu without
	// activating the item (two of four runs at load 48 on 2026-11-29, the
	// panel landing gate on 2026-11-28): open the menu again and click again
	for(let n = 1; ; n++){
		await cdp.click(...W(43, 71));
		const fileMenu = await cdp.until(list => list.find(t => t.temp && t.visible && t.height > 250), 'the File menu');
		await pause(500);
		await cdp.click(fileMenu.x + 81, fileMenu.y + 65);
		try {
			await cdp.until(list => titled(list, /^Create New Folder$/), 'the Create New Folder dialog', T(n < 3 ? 10000 : 60000));
			break;
		} catch (err) {
			if(n >= 3)throw err;
			console.log(`File > Create Folder click ${n}: no dialog, opening the menu again`);
			if((await cdp.toplevels()).some(t => t.temp && t.visible))await cdp.key('Escape');
			await focusWindow(cdp, /Thunar$/, 'the Thunar window');
		}
	}
	await pause(500);
	await cdp.key('a', 2);
	await cdp.type('FromThunar');
	await cdp.key('Enter');
	await cdp.until(list => !titled(list, /^Create New Folder$/), 'the dialog to close');
	const made = await poll('~/FromThunar', () => cdp.fs('stat', `${home}/FromThunar`), v => v && v.type === 'dir');
	const thProc = procNamed(await cdp.processes(), 'thunar');
	await cdp.shot('06-thunar.png');
	await cdp.key('q', 2);
	await poll('the thunar process to end', async () => procNamed(await cdp.processes(), 'thunar').length, n => n === 0);
	await focusWindow(cdp, /Terminal/, 'the terminal again');
	await shell(cdp, 'ls -d $HOME/FromThunar && echo dir-ok', /dir-ok/);
	pass(`Thunar (pid ${thProc.map(p => p.pid)}, started from the shell): after View > Reload, Select by Pattern "notes.txt" and F2 opened "${rename.title}" (Thunar sees the file Mousepad saved); File > Create Folder made ~/FromThunar (mode ${made.mode.toString(8)}), which "ls -d" in the terminal finds; Ctrl+Q ended the process`);

	step('7. the application finder launches a program into the same kernel');
	await cdp.type('xfrun4 &');
	await cdp.key('Enter');
	const af = await focusWindow(cdp, /Application Finder|Run/, 'the application finder');
	const aboutBefore = await cdp.processes();
	const finder = procNamed(aboutBefore, 'xfce4-appfinder');
	assert.equal(finder.length, 1, 'one xfce4-appfinder process');
	// a leading space: the run entry completes inline from the commands it
	// knows, so after "x" it may insert "xfce4-" and the rest of the typed
	// name lands after it ("xfce4-fce4-about"); no command starts with a
	// space, and the command line is parsed without it. Two spaces: the
	// heap already holds " xfce4-about" from the "#!vibeos-wasm xfce4-about"
	// stub in /usr/bin, and the read back below needs text found nowhere else
	const command = '  xfce4-about';
	// Enter only once the entry holds COMMAND: in three session smokes on
	// 2026-11-25 the typed name did not reach the focused run box, Enter
	// started nothing and the wait for the xfce4-about window timed out
	const typed = await runBoxType(cdp, finder[0].pid, command);
	await cdp.key('Enter');
	const about = await cdp.until(list => titled(list, /About the Xfce Desktop Environment|About Xfce/), 'the xfce4-about window');
	const aboutProcs = procNamed(await cdp.processes(), 'xfce4-about');
	assert.equal(aboutProcs.length, 1, 'one xfce4-about process');
	assert.ok(!aboutBefore.some(p => p.pid === aboutProcs[0].pid), 'xfce4-about is a new process');
	pass(`xfrun4 ("${af.title}", xfce4-appfinder in collapsed mode, the entry read back "${command}" after ${typed} typing${typed === 1 ? '' : 's'}) ran xfce4-about: window "${about.title}" ${about.width}x${about.height} on the same display, process ${aboutProcs[0].pid} (parent ${aboutProcs[0].ppid}) in the same kernel; screenshot ${await cdp.shot('07-about.png')}`);
	await focusWindow(cdp, /About/, 'the about window');
	await cdp.key('Escape');
	await poll('xfce4-about to end after its window closed', async () => procNamed(await cdp.processes(), 'xfce4-about').length, n => n === 0);
	await cdp.until(list => !titled(list, /About/), 'the about window to go');
	const clients2 = await cdp.eval('[...window.vibeosClients.keys()]');
	assert.ok(!clients2.some(c => c.startsWith('xfce4-about[')), `the xfce4-about worker is still there: ${clients2}`);
	pass(`closing the xfce4-about window (Escape) ended its process and freed its worker (clients: ${clients2.join(' ')})`);

	step('7b. the settings manager starts its dialogs as processes');
	const sm = await cdp.eval('window.vibeosSession.spawn(["xfce4-settings-manager"]).pid');
	// focus it by its title bar: a click in its icon view starts a dialog
	const manager = await cdp.until(list => titled(list, /^Settings$/), 'the settings manager');
	await cdp.click(manager.x + Math.floor(manager.width / 2), manager.y + 40);
	await pause(1500);
	// Appearance, the first entry of its icon view (single click starts it)
	await cdp.click(manager.x + 130, manager.y + 155);
	const appearanceProc = await poll('the manager to start xfce4-appearance-settings', async () => procNamed(await cdp.processes(), 'xfce4-appearance-settings'), l => l.length === 1);
	assert.equal(appearanceProc[0].ppid, sm, 'xfce4-appearance-settings is a child of the settings manager');
	const appearance = await cdp.until(list => titled(list, /^Appearance$/), 'the Appearance dialog');
	assert.equal(appearance.app_id, 'xfce4-appearance-settings');
	pass(`window.vibeosSession.spawn () started xfce4-settings-manager (pid ${sm}); clicking Appearance made it start xfce4-appearance-settings as process ${appearanceProc[0].pid} (parent ${appearanceProc[0].ppid}), window "${appearance.title}" ${appearance.width}x${appearance.height} on the same display; screenshot ${await cdp.shot('07b-settings.png')}`);
	await closeButton(cdp, appearance);
	await poll('xfce4-appearance-settings to end', async () => procNamed(await cdp.processes(), 'xfce4-appearance-settings').length, n => n === 0);
	await closeButton(cdp, manager);
	await poll('xfce4-settings-manager to end', async () => procNamed(await cdp.processes(), 'xfce4-settings-manager').length, n => n === 0);
	await cdp.until(list => !titled(list, /^(Settings|Appearance)$/), 'the settings windows to go');
	const clients3 = await cdp.eval('[...window.vibeosClients.keys()]');
	assert.ok(!clients3.some(c => /^xfce4-(settings-manager|appearance-settings)\[/.test(c)), `a settings worker is still there: ${clients3}`);
	pass(`the title bar close buttons closed Appearance and the settings manager: both processes ended and their workers are gone (clients: ${clients3.join(' ')})`);

	step('8. the files persist after a reload');
	await pause(1500);
	// the log of the first page load, for step 9
	const firstLog = await cdp.log();
	await cdp.send('Page.navigate', {url});
	await waitReady(cdp);
	const persisted = {
		x: await cdp.fs('text', `${home}/x.txt`),
		notes: await cdp.fs('text', `${home}/notes.txt`),
		folder: await cdp.fs('stat', `${home}/FromThunar`),
		tmp: await cdp.fs('exists', '/tmp/f'),
	};
	assert.equal(persisted.x, 'hi\n');
	assert.ok(persisted.notes.includes('saved-by-mousepad'));
	assert.equal(persisted.folder.type, 'dir');
	assert.equal(persisted.tmp, false, '/tmp is not persistent');
	const cat = await cdp.eval('window.vibeosSession.run(["cat", "/home/user/notes.txt"]).then(r => r.stdout)');
	assert.match(cat, /saved-by-mousepad/);
	pass(`after a reload the home directory comes back from IndexedDB: x.txt ${JSON.stringify(persisted.x)}, notes.txt with the Mousepad line (a new cat process prints it), ~/FromThunar a directory; /tmp starts empty`);

	step('9. no uncaught errors');
	const log = `${firstLog}\n${await cdp.log()}`;
	const fails = log.split('\n').filter(l => /FAIL|uncaught|Uncaught/.test(l));
	if(firefox)await cdp.collectWorkers();
	assert.deepEqual(cdp.errors, [], `uncaught exceptions: ${cdp.errors.join('\n')}`);
	assert.deepEqual(fails, [], `FAIL lines in the log:\n${fails.join('\n')}`);
	pass(`no uncaught exception (page and workers) and no FAIL line in ${log.split('\n').length} log lines of both page loads`);
}

async function main() {
	assert.ok(existsSync(join(www, 'index.html')), 'build first: bash wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const {cdp, url, close} = await launch();
	try {
		if(probe){
			await cdp.send('Page.navigate', {url: `${url}?fresh=1&apps=${process.env.VIBEOS_PROBE_APPS ?? 'xfce4-terminal'}`});
			await pause(T(Number(process.env.VIBEOS_PROBE_WAIT ?? 40000)));
			if(process.env.VIBEOS_PROBE_EVAL)console.log('eval:', JSON.stringify(await cdp.eval(process.env.VIBEOS_PROBE_EVAL)));
			console.log(JSON.stringify(await cdp.toplevels()));
			console.log(JSON.stringify(await cdp.eval('window.vibeosSession && window.vibeosSession.kernel ? window.vibeosSession.processes() : null')));
			console.log(await cdp.logTail(Number(process.env.VIBEOS_PROBE_LINES ?? 80)));
			console.log('errors', cdp.errors);
			console.log(await cdp.shot('probe.png'));
			return;
		}
		await scenario(cdp, url);
		console.log(`\n${results.length} PASS`);
	} catch (err) {
		try {
			console.log(`screenshot ${await cdp.shot('failure.png')}`);
			console.log(await cdp.logTail(80));
		} catch {}
		if(cdp.errors.length)console.log(`exceptions:\n${cdp.errors.join('\n')}`);
		throw err;
	} finally {
		await close();
	}
}

main().then(() => process.exit(0), err => {
	console.error(`FAIL ${err && err.stack ? err.stack : err}`);
	process.exit(1);
});
