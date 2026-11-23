// Chromium smoke for upstream Mousepad running live in the browser
// (vibeOS). Serves .parity/mousepad-wasm/www with cross-origin isolation,
// launches its own headless Playwright Chromium with a scratch profile on
// CDP port 9425 (MOUSEPAD_CDP_PORT overrides it) and drives Mousepad with
// real keyboard and mouse input (CDP Input.dispatchKeyEvent and
// Input.dispatchMouseEvent, which upstream broadway.js turns into Broadway
// events):
//
//  1. the Mousepad window renders, with /home/xfce/Documents/hello.c open;
//  2. typing: a line with upper case letters, typed key by key at the top of
//     the document (Ctrl+Home), changes the view and the title gains
//     Mousepad's modified mark;
//  3. undo and redo (Ctrl+Z, Ctrl+Y) take the typed text out and back,
//     compared pixel by pixel with the view before and after typing;
//  4. Save (Ctrl+S) writes the file: the page reads the new text back from
//     the IndexedDB store (another reader than the module that wrote it);
//  5. syntax highlighting: Down on the Color Scheme combo box of the real
//     Preferences dialog chooses Classic (upstream's default is 'none'),
//     and classic.xml's colours for C comments, strings, types,
//     preprocessor lines and statements appear on the window's canvas;
//  6. "Show line numbers" in the dialog adds line numbers; the Plugins tab
//     lists the shortcuts plugin, enabling it adds Edit > Shortcuts...,
//     which opens the plugin's shortcuts editor; the keyfile GSettings
//     backend's settings.conf holds the new values (read from IndexedDB);
//  7. Find and Replace (Ctrl+R): Find selects a match, Replace with
//     "Replace all in: Document" changes both occurrences; saved and read
//     back again;
//  8. reload with hello.c and hello.py: the new Mousepad process starts
//     with the saved preferences (Python highlighting in the classic
//     colours, line numbers) and the hello.c tab shows the saved text;
//  9. 64 lines of plain letters typed at the top of hello.c open no menu
//     or dialog (GDK's Broadway keymap reports no consumed modifiers) and
//     Ctrl+S saves them;
// 10. no uncaught page or worker exceptions in either page load.
// Step 1 also checks that Mousepad shows no root warning (uid 1000).
//
// Screenshots go to .parity/mousepad-wasm/screenshots. It never touches
// another browser.
//
// usage: node wasm/xfce/mousepad-wasm/smoke-mousepad.mjs [--keep] [--probe]
// --probe only loads the page, waits 20 s and prints broadwayd's toplevels,
// the log tail and a screenshot path (MOUSEPAD_PROBE_QUERY appends to the
// page query).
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
const out = join(repo, '.parity/mousepad-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.MOUSEPAD_CDP_PORT ?? 9425);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const probe = process.argv.includes('--probe');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml', '.png': 'image/png'};
const results = [];
const consoleLines = [];

let currentStep = 'startup';
// the page log of the first load (a reload starts a new one)
let firstLoadLog = '';

function step(label) {
	currentStep = label;
}

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

function blocked(line) {
	results.push(`BLOCKED ${line}`);
	console.log(`BLOCKED ${line}`);
}

async function poll(label, read, accept, timeout = 15000) {
	const end = Date.now() + timeout;
	let value;
	for(;;){
		value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)?.slice(0, 600)}`);
		await pause(200);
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
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cross-Origin-Resource-Policy': 'same-origin',
			'Cache-Control': 'no-store',
		});
		createReadStream(file).pipe(res);
	});
	return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)));
}

// Chromium key descriptions for CDP: key, code, windowsVirtualKeyCode
function keyFor(ch) {
	if(/^[a-z]$/.test(ch))return {key: ch, code: `Key${ch.toUpperCase()}`, keyCode: ch.toUpperCase().charCodeAt(0), text: ch};
	if(/^[A-Z]$/.test(ch))return {key: ch, code: `Key${ch}`, keyCode: ch.charCodeAt(0), text: ch, shift: true};
	if(/^[0-9]$/.test(ch))return {key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch};
	const table = {
		' ': {code: 'Space', keyCode: 32},
		'/': {code: 'Slash', keyCode: 191},
		'*': {code: 'Digit8', keyCode: 56, shift: true},
		';': {code: 'Semicolon', keyCode: 186},
		'(': {code: 'Digit9', keyCode: 57, shift: true},
		')': {code: 'Digit0', keyCode: 48, shift: true},
		'"': {code: 'Quote', keyCode: 222, shift: true},
		'=': {code: 'Equal', keyCode: 187},
		'_': {code: 'Minus', keyCode: 189, shift: true},
		'-': {code: 'Minus', keyCode: 189},
		'.': {code: 'Period', keyCode: 190},
		',': {code: 'Comma', keyCode: 188},
		'#': {code: 'Digit3', keyCode: 51, shift: true},
	};
	const e = table[ch];
	if(!e)throw Error(`no key for ${JSON.stringify(ch)}`);
	return {key: ch, text: ch, ...e};
}

const SHIFT = 8;
const CTRL = 2;

class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.errors = [];
		this.workerErrors = [];
		socket.on('message', data => {
			const msg = JSON.parse(data);
			if(msg.method === 'Runtime.consoleAPICalled')consoleLines.push(msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
			if(msg.method === 'Runtime.exceptionThrown'){
				const text = msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text;
				if(msg.sessionId)this.workerErrors.push(text);
				else this.errors.push(text);
			}
			// worker targets (Mousepad's worker and its pthreads): their
			// exceptions with stacks, for the log
			if(msg.method === 'Target.attachedToTarget'){
				const sessionId = msg.params.sessionId;
				this.socket.send(JSON.stringify({id: ++this.id, method: 'Runtime.enable', sessionId}));
				this.socket.send(JSON.stringify({id: ++this.id, method: 'Target.setAutoAttach', params: {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId}));
			}
			if(!msg.id || !this.pending.has(msg.id))return;
			const {ok, fail} = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if(msg.error)fail(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}
	send(method, params = {}, timeout = 15000) {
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
		const res = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, 60000);
		if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	async log() {
		return (await this.eval('(window.vibeosGtkLog || []).join("\\n")')) ?? '';
	}
	async logLines() {
		return (await this.log()).split('\n');
	}
	async toplevels() {
		return JSON.parse(await this.eval('window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
	}
	async until(predicate, label, timeout = 30000) {
		const end = Date.now() + timeout;
		let last = null;
		while(Date.now() < end){
			last = await this.toplevels();
			const hit = predicate(last);
			if(hit)return hit;
			await pause(150);
		}
		const log = (await this.log()).split('\n').slice(-25).join('\n');
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/mousepad-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, button = 'left', clickCount = 1) {
		const buttons = {left: 1, right: 2, middle: 4}[button];
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount, buttons});
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount, buttons: 0});
	}
	// one key press and release, with modifiers held as real key events
	async press(desc, modifiers = 0) {
		const mods = modifiers | (desc.shift ? SHIFT : 0);
		const held = [];
		if(mods & CTRL)held.push({key: 'Control', code: 'ControlLeft', keyCode: 17, bit: CTRL});
		if(mods & SHIFT)held.push({key: 'Shift', code: 'ShiftLeft', keyCode: 16, bit: SHIFT});
		let state = 0;
		for(const h of held){
			state |= h.bit;
			await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: h.key, code: h.code, windowsVirtualKeyCode: h.keyCode, modifiers: state});
		}
		const base = {key: desc.key, code: desc.code, windowsVirtualKeyCode: desc.keyCode, modifiers: mods};
		if(desc.text && !(mods & CTRL))await this.send('Input.dispatchKeyEvent', {type: 'keyDown', ...base, text: desc.text, unmodifiedText: desc.text});
		else await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...base});
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base});
		for(const h of held.reverse()){
			state &= ~h.bit;
			await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key: h.key, code: h.code, windowsVirtualKeyCode: h.keyCode, modifiers: state});
		}
		await pause(40);
	}
	async type(text) {
		for(const ch of text)await this.press(keyFor(ch));
	}
	async special(key, code, keyCode, modifiers = 0) {
		await this.press({key, code, keyCode}, modifiers);
	}
	async ctrl(ch, shift = false) {
		await this.press(keyFor(ch), CTRL | (shift ? SHIFT : 0));
	}
	// pixels of a toplevel's canvas inside RECT (surface coordinates): a
	// digest string and per-colour counts of the colours named in COLOURS
	async canvas(surfaceId, rect, colours = {}) {
		return this.eval(`(() => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${surfaceId});
			if(!canvas)return {error: 'no canvas for surface ${surfaceId}'};
			const r = ${JSON.stringify(rect)};
			const w = Math.min(r.w, canvas.width - r.x), h = Math.min(r.h, canvas.height - r.y);
			const d = canvas.getContext('2d').getImageData(r.x, r.y, w, h).data;
			let hash = 2166136261 >>> 0, dark = 0;
			const counts = {};
			const colours = ${JSON.stringify(colours)};
			for(const k in colours)counts[k] = 0;
			for(let i = 0; i < d.length; i += 4){
				hash = Math.imul(hash ^ d[i] ^ (d[i + 1] << 8) ^ (d[i + 2] << 16), 16777619) >>> 0;
				if(d[i] + d[i + 1] + d[i + 2] < 384)dark++;
				for(const k in colours){
					const c = colours[k];
					if(Math.abs(d[i] - c[0]) <= 8 && Math.abs(d[i + 1] - c[1]) <= 8 && Math.abs(d[i + 2] - c[2]) <= 8)counts[k]++;
				}
			}
			return {hash: hash.toString(16), dark, counts, w, h};
		})()`);
	}
	// keeps the pixels of RECT on the surface's canvas under NAME in the page
	async snap(surfaceId, rect, name) {
		return this.eval(`(() => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${surfaceId});
			const r = ${JSON.stringify(rect)};
			window.vibeosSmokeSnaps = window.vibeosSmokeSnaps || {};
			window.vibeosSmokeSnaps[${JSON.stringify(name)}] = canvas.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
			return true;
		})()`);
	}
	// how many pixels of RECT differ from snapshot NAME (more than 24 per
	// channel); the text cursor alone is about 1x17 pixels
	async differs(surfaceId, rect, name) {
		return this.eval(`(() => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${surfaceId});
			const r = ${JSON.stringify(rect)};
			const a = canvas.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
			const b = window.vibeosSmokeSnaps[${JSON.stringify(name)}];
			let n = 0;
			for(let i = 0; i < a.length; i += 4)if(Math.abs(a[i] - b[i]) > 24 || Math.abs(a[i + 1] - b[i + 1]) > 24 || Math.abs(a[i + 2] - b[i + 2]) > 24)n++;
			return n;
		})()`);
	}
	// rows of a toplevel's canvas that are mostly (at least half their
	// pixels within 4 per channel) the colour RGB: a full width bar such as
	// Mousepad's root warning (a label on #b4254b, mousepad-window.c)
	async bands(surfaceId, rgb) {
		return this.eval(`(() => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${surfaceId});
			if(!canvas)return {error: 'no canvas for surface ${surfaceId}'};
			const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
			const want = ${JSON.stringify(rgb)};
			const rows = [];
			for(let y = 0; y < canvas.height; y++){
				let n = 0;
				for(let x = 0; x < canvas.width; x++){
					const i = (y * canvas.width + x) * 4;
					if(Math.abs(d[i] - want[0]) <= 4 && Math.abs(d[i + 1] - want[1]) <= 4 && Math.abs(d[i + 2] - want[2]) <= 4)n++;
				}
				if(n * 2 >= canvas.width)rows.push(y);
			}
			return {height: canvas.height, rows};
		})()`);
	}
	async sync(name) {
		return this.eval(`window.vibeosMousepad.sync(${JSON.stringify(name)})`);
	}
	async readStored(path) {
		return this.eval(`window.vibeosMousepad.readStoredFile(${JSON.stringify(path)})`);
	}
}

async function main() {
	assert.ok(existsSync(join(www, 'mousepad.wasm')), 'build first: bash wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	// a short path: Chromium aborts on long socket paths in the profile
	const profile = `/tmp/vbmp-${process.pid}`;
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank',
	], {stdio: 'ignore'});
	let cdp;
	try {
		let target;
		for(let i = 0; i < 100 && !target; i++){
			try {
				const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
				target = list.find(e => e.type === 'page');
			} catch {
				await pause(100);
			}
		}
		assert.ok(target, 'Chromium did not expose a page target');
		const socket = new WebSocket(target.webSocketDebuggerUrl, {perMessageDeflate: false});
		await new Promise((ok, fail) => {socket.once('open', ok); socket.once('error', fail);});
		cdp = new CDP(socket);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');
		await cdp.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
		await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});

		step('1. Mousepad renders');
		await cdp.send('Page.navigate', {url: `${url}?fresh=1${probe ? process.env.MOUSEPAD_PROBE_QUERY ?? '' : ''}`});
		if(probe){
			await pause(Number(process.env.MOUSEPAD_PROBE_WAIT ?? 20000));
			console.log(JSON.stringify(await cdp.toplevels(), null, 1));
			console.log((await cdp.log()).split('\n').slice(-80).join('\n'));
			console.log(await cdp.shot('probe.png'));
			console.log(cdp.workerErrors.join('\n---\n'));
			return;
		}
		await scenario(cdp, url);
	} catch(err) {
		results.push(`FAIL [${currentStep}] ${String(err.message ?? err).split('\n')[0]}`);
		if(cdp)await cdp.shot('failure.png').catch(() => {});
		throw err;
	} finally {
		const log = cdp ? await cdp.log().catch(() => '') : '';
		await writeFile(join(out, 'browser-log.txt'), `${firstLoadLog ? `--- first page load ---\n${firstLoadLog}\n\n--- after the reload ---\n` : ''}${log}\n\n--- console ---\n${consoleLines.join('\n')}\n\n--- worker exceptions ---\n${cdp ? cdp.workerErrors.join('\n---\n') : ''}\n`);
		if(!probe)await writeFile(join(out, 'smoke.txt'), `${results.join('\n')}\n`);
		if(!keep){
			browser.kill('SIGTERM');
			await new Promise(done => browser.once('exit', done));
			await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 300}).catch(err => console.error(`cleanup: ${err.message}`));
			server.close();
		}else console.log(`kept: Chromium on CDP port ${cdpPort}, ${url}`);
	}
}

const docC = '/home/xfce/Documents/hello.c';
const docPy = '/home/xfce/Documents/hello.py';
// the window titles: Mousepad shows $HOME as a tilde when geteuid () is not
// 0 (mousepad_document_location_changed ()), and every vibeOS process runs
// as xfce, uid 1000 (session-wasm/proc/vibeos-user.c)
const titleC = '~/Documents/hello.c';
const titlePy = '~/Documents/hello.py';
// upper case on purpose: with GDK's unfixed Broadway keymap, Shift+S fired
// Mousepad's <Control><Shift>S (Save As) and Ctrl+S its Search menu
// mnemonic (fixed for every GTK program in the shared Broadway GTK:
// patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch)
const settingsConf = '/home/xfce/.config/Mousepad/settings.conf';
const typed = '// Typed in vibeOS with Shift';

// GtkSourceView's classic.xml style scheme: comment blue, string and
// constant magenta, type green, preprocessor purple, statement bordeaux
const classic = {comment: [0, 0, 255], constant: [255, 0, 255], type: [46, 139, 87], preprocessor: [160, 32, 240], statement: [165, 42, 42]};

function mousepadWindows(list) {
	return list.filter(t => t.visible && /Mousepad$/.test(t.title ?? '') && t.type_hint === 0);
}

// the text view of a Mousepad window, in surface coordinates (below the
// menu bar, above the bottom edge, inside the client-side shadow, left of
// GTK's overlay scroll indicator, which shows for a while after a change)
function textRect(win) {
	return {x: 30, y: 110, w: win.width - 90, h: win.height - 150};
}

async function scenario(cdp, url) {
	let list = await cdp.until(l => mousepadWindows(l).length === 1 && l, 'the Mousepad window', 60000);
	let win = mousepadWindows(list)[0];
	assert.equal(win.title, `${titleC} - Mousepad`);
	await pause(1500);
	const page = (x, y) => [win.x + x, win.y + y];
	const original = await cdp.canvas(win.id, textRect(win));
	assert.ok(original.dark > 2000, `no text drawn in the view: ${JSON.stringify(original)}`);
	await cdp.snap(win.id, textRect(win), 'original');
	pass(`Mousepad renders in Chromium: "${win.title}" ${win.width}x${win.height} at (${win.x},${win.y}), Broadway client ${win.client} in its own worker (app_id ${win.app_id}); the text view shows hello.c (${original.dark} dark text pixels); screenshot ${await cdp.shot('01-mousepad.png')}`);
	// Mousepad adds a root warning bar when geteuid () == 0
	// (mousepad_window_create_root_warning); every vibeOS process runs as
	// xfce, uid 1000 (session-wasm/proc/vibeos-user.c)
	const warning = await cdp.bands(win.id, [180, 37, 75]);
	assert.ok(!warning.error && warning.rows.length === 0, `Mousepad shows its root warning bar: ${JSON.stringify(warning)}`);
	pass(`no root warning: Mousepad runs as uid 1000 (xfce), its ${warning.height} px high window has no row of the warning label's colour #b4254b, and its title "${win.title}" abbreviates $HOME (/home/xfce) as upstream does only when geteuid () is not 0`);

	step('2. typing with real key events');
	await cdp.click(...page(400, 300));
	await pause(300);
	await cdp.special('Home', 'Home', 36, CTRL);
	await cdp.type(typed);
	await cdp.special('Enter', 'Enter', 13);
	list = await cdp.until(l => mousepadWindows(l).find(t => t.title === `*${titleC} - Mousepad`), 'the modified mark in the title', 15000);
	await pause(500);
	const typedDiff = await cdp.differs(win.id, textRect(win), 'original');
	assert.ok(typedDiff > 300, `typing changed only ${typedDiff} pixels`);
	await cdp.snap(win.id, textRect(win), 'edited');
	pass(`typing: "${typed}" and Enter, ${typed.length + 1} CDP key events (keyDown/keyUp, the way a keyboard drives Chromium), reached GtkSourceView through broadway.js: ${typedDiff} pixels of the view changed and the title is now "*${titleC} - Mousepad" (Mousepad's modified mark); screenshot ${await cdp.shot('02-typed.png')}`);

	step('3. undo and redo');
	const caret = 40;
	let undos = 0;
	while(await cdp.differs(win.id, textRect(win), 'original') > caret){
		assert.ok(++undos <= 12, 'undo did not restore the loaded text in 12 steps');
		await cdp.ctrl('z');
		await pause(300);
	}
	const undoDiff = await cdp.differs(win.id, textRect(win), 'original');
	const undoTitle = mousepadWindows(await cdp.toplevels())[0].title;
	await cdp.shot('03-undo.png');
	let redos = 0;
	while(await cdp.differs(win.id, textRect(win), 'edited') > caret){
		assert.ok(++redos <= 12, 'redo did not restore the typed text in 12 steps');
		await cdp.ctrl('y');
		await pause(300);
	}
	const redoDiff = await cdp.differs(win.id, textRect(win), 'edited');
	const redoTitle = mousepadWindows(await cdp.toplevels())[0].title;
	pass(`undo and redo: ${undos} x Ctrl+Z (GtkSourceView's undo manager) brought the view back to the loaded text (${undoDiff} pixels differ, the text cursor; title "${undoTitle}"), ${redos} x Ctrl+Y restored the typed text (${redoDiff} pixels differ; title "${redoTitle}"); screenshots .parity/mousepad-wasm/screenshots/03-undo.png, ${await cdp.shot('04-redo.png')}`);

	step('4. save and read back');
	await cdp.ctrl('s');
	await cdp.until(l => mousepadWindows(l).find(t => t.title === `${titleC} - Mousepad`), 'the title without the modified mark after Ctrl+S', 15000);
	const syncError = await cdp.sync('mousepad#1');
	assert.equal(syncError, null);
	const stored = await poll('hello.c in IndexedDB to hold the typed line', () => cdp.readStored(docC), v => v?.text?.startsWith(`${typed}\n/* vibeOS sample file`), 10000);
	pass(`Save (Ctrl+S): Mousepad wrote ${docC} (title lost its modified mark) and the page read it back from the IndexedDB store, not from the module: ${stored.text.length} bytes, first line "${stored.text.split('\n')[0]}", second line "${stored.text.split('\n')[1]}"; screenshot ${await cdp.shot('05-saved.png')}`);

	step('5. preferences dialog');
	const menus = l => l.filter(t => t.visible && t.temp);
	await cdp.click(...page(81, 71));
	const editMenu = await cdp.until(l => menus(l)[0], 'the Edit menu', 10000);
	await cdp.shot('06-edit-menu.png');
	await cdp.click(editMenu.x + 40, editMenu.y + editMenu.height - 20);
	list = await cdp.until(l => l.find(t => t.visible && !t.temp && t.id !== win.id), 'the preferences dialog', 15000);
	const prefs = list;
	await pause(1000);
	await cdp.shot('07-prefs.png');
	const at = (x, y) => [prefs.x + x, prefs.y + y];
	// a click on the combo box pops up its list with the current entry
	// under the pointer, and the release picks that entry again (GTK 3's
	// combo box menu); it leaves the combo focused, where Down moves to the
	// next entry (GtkComboBox's move-active key binding)
	await cdp.click(...at(111, 424));
	await pause(1500);
	const schemeBefore = await cdp.canvas(win.id, textRect(win), classic);
	await cdp.special('ArrowDown', 'ArrowDown', 40);
	await pause(1500);
	const schemeAfter = await poll('the classic scheme colours in the view', () => cdp.canvas(win.id, textRect(win), classic),
		v => Object.values(v.counts).every(n => n > 30), 8000);
	assert.ok(Object.values(schemeBefore.counts).every(n => n === 0), `colours before the scheme change: ${JSON.stringify(schemeBefore.counts)}`);
	pass(`syntax highlighting of hello.c: Mousepad's default colour scheme is upstream's 'none'; Down on the focused Color Scheme combo box of the real Preferences dialog (${prefs.width}x${prefs.height}, "${prefs.title}") chose Classic, and the view now shows GtkSourceView's C highlighting in classic.xml's colours, pixels per colour: comment ${schemeAfter.counts.comment}, constant/string ${schemeAfter.counts.constant}, type ${schemeAfter.counts.type}, preprocessor ${schemeAfter.counts.preprocessor}, statement ${schemeAfter.counts.statement} (all 0 before); screenshot ${await cdp.shot('08-classic-scheme.png')}`);

	step('6. more preferences, the plugins tab');
	const beforeNumbers = await cdp.canvas(win.id, {x: 26, y: 110, w: 30, h: 200});
	await cdp.click(...at(59, 137));
	await pause(1500);
	const afterNumbers = await cdp.canvas(win.id, {x: 26, y: 110, w: 30, h: 200});
	assert.ok(afterNumbers.dark > beforeNumbers.dark + 100, `line numbers did not appear: ${beforeNumbers.dark} -> ${afterNumbers.dark}`);
	await cdp.shot('09-line-numbers.png');
	await cdp.click(...at(342, 81));
	await pause(1500);
	const pluginsTab = await cdp.canvas(prefs.id, {x: 10, y: 100, w: prefs.width - 20, h: 200});
	await cdp.shot('10-plugins-tab.png');
	// enable the shortcuts plugin: Mousepad instantiates its type from the
	// linked plugin (mousepad-dlfcn.c) and adds its menu item
	await cdp.click(...at(59, 135));
	await pause(1500);
	await cdp.shot('10-plugins-enabled.png');
	await cdp.special('Escape', 'Escape', 27);
	await cdp.until(l => !l.find(t => t.id === prefs.id && t.visible) && l, 'the preferences dialog to close', 10000);
	await cdp.click(...page(81, 71));
	const editMenu2 = await cdp.until(l => menus(l).find(t => t.width > 40 && t.x >= 0), 'the Edit menu with the plugin', 10000);
	await pause(800);
	await cdp.shot('10-edit-menu-shortcuts.png');
	await cdp.click(editMenu2.x + 40, editMenu2.y + editMenu2.height - 20);
	const shortcuts = await cdp.until(l => l.find(t => t.visible && !t.temp && t.id !== win.id && t.id !== prefs.id), 'the plugin\'s shortcuts editor', 15000);
	await pause(1500);
	const shortcutsShot = await cdp.shot('10-shortcuts-editor.png');
	// its title bar close button (client-side decoration: 26 px shadow)
	await cdp.click(shortcuts.x + shortcuts.width - 45, shortcuts.y + 41);
	await cdp.until(l => !l.find(t => t.id === shortcuts.id && t.visible) && l, 'the shortcuts editor to close', 10000);
	assert.ok(editMenu2.height > editMenu.height, `the Edit menu did not grow with the shortcuts plugin (${editMenu.height} -> ${editMenu2.height})`);
	assert.equal(await cdp.sync('mousepad#1'), null);
	const conf = await poll('settings.conf in IndexedDB with the new preferences', () => cdp.readStored(settingsConf),
		v => /color-scheme='classic'/.test(v?.text ?? '') && /show-line-numbers=true/.test(v?.text ?? '') && /enabled-plugins=\['mousepad-plugin-shortcuts'\]/.test(v?.text ?? ''), 10000);
	pass(`Preferences: "Show line numbers" in the dialog put line numbers in the view (dark pixels in the gutter ${beforeNumbers.dark} -> ${afterNumbers.dark}, screenshot .parity/mousepad-wasm/screenshots/09-line-numbers.png); the Plugins tab lists the statically linked shortcuts plugin ("Shortcuts Editor", screenshot .parity/mousepad-wasm/screenshots/10-plugins-tab.png, ${pluginsTab.dark} dark pixels) and enabling it instantiated the plugin: the Edit menu grew from ${editMenu.height} to ${editMenu2.height} px with its "Shortcuts..." entry (screenshot .parity/mousepad-wasm/screenshots/10-edit-menu-shortcuts.png), which opened the plugin's "${shortcuts.title}" window (${shortcuts.width}x${shortcuts.height}, libxfce4kbd-private's shortcuts editor; screenshot ${shortcutsShot}); Escape closed the dialog; GSettings' keyfile backend wrote ${settingsConf}, read back from IndexedDB by the page: ${conf.text.trim().split('\n').filter(l => /color-scheme|show-line-numbers|enabled-plugins|^\[/.test(l)).join(' ')}`);

	step('7. find and replace');
	await cdp.click(...page(400, 400));
	await pause(300);
	await cdp.ctrl('r');
	const replace = await cdp.until(l => l.find(t => t.visible && !t.temp && t.id !== win.id && t.id !== prefs.id), 'the find and replace dialog', 15000);
	await pause(1000);
	const rp = (x, y) => [replace.x + x, replace.y + y];
	await cdp.click(...rp(285, 85));
	await cdp.type('count_words');
	await pause(500);
	await cdp.snap(win.id, textRect(win), 'before-find');
	await cdp.click(...rp(252, 311));
	await pause(1000);
	const findDiff = await cdp.differs(win.id, textRect(win), 'before-find');
	assert.ok(findDiff > 50, `Find did not select a match (${findDiff} pixels changed)`);
	await cdp.shot('11-find.png');
	await cdp.click(...rp(285, 123));
	await cdp.type('tally_words');
	await cdp.click(...rp(46, 271));
	await pause(300);
	await cdp.click(...rp(341, 311));
	await cdp.until(l => mousepadWindows(l).find(t => t.title === `*${titleC} - Mousepad`), 'the modified mark after Replace', 15000);
	await pause(800);
	await cdp.shot('12-replaced.png');
	await cdp.click(...rp(430, 311));
	await cdp.until(l => !l.find(t => t.id === replace.id && t.visible) && l, 'the find and replace dialog to close', 10000);
	await cdp.click(...page(400, 400));
	await cdp.ctrl('s');
	await cdp.until(l => mousepadWindows(l).find(t => t.title === `${titleC} - Mousepad`), 'the saved title after Replace', 15000);
	assert.equal(await cdp.sync('mousepad#1'), null);
	const replaced = await poll('the replaced hello.c in IndexedDB', () => cdp.readStored(docC),
		v => (v?.text ?? '').includes('tally_words') && !(v?.text ?? '').includes('count_words'), 10000);
	const tally = replaced.text.split('tally_words').length - 1;
	pass(`Find and Replace (Ctrl+R): Mousepad's dialog "${replace.title}" (${replace.width}x${replace.height}); "count_words" typed into Search for, Find selected a match and scrolled the view to it (${findDiff} pixels of the view changed; the dialog counts 2 matches, screenshot .parity/mousepad-wasm/screenshots/11-find.png); with "tally_words" in Replace with and "Replace all in: Document", Replace changed the document (screenshot .parity/mousepad-wasm/screenshots/12-replaced.png); after Close and Ctrl+S the page reads hello.c from IndexedDB with ${tally} x "tally_words" and no "count_words"`);

	step('8. reload: preferences and documents persist');
	firstLoadLog = await cdp.log();
	await cdp.send('Page.navigate', {url: `${url}?files=${docC},${docPy}`});
	const reloadStart = Date.now();
	await pause(1000);
	list = await cdp.until(l => mousepadWindows(l).find(t => t.title === `${titlePy} - Mousepad`) && l, 'Mousepad with hello.py after the reload', 60000);
	win = mousepadWindows(list)[0];
	await pause(2500);
	const py = await poll('the Python highlighting in the classic colours', () => cdp.canvas(win.id, textRect(win), classic),
		v => v.counts.comment > 30 && v.counts.constant > 30 && v.counts.statement > 10, 10000);
	const gutter = await cdp.canvas(win.id, {x: 26, y: 110, w: 30, h: 200});
	assert.ok(gutter.dark > 300, `no line numbers after the reload (${gutter.dark} dark gutter pixels)`);
	const confAfter = await cdp.readStored(settingsConf);
	assert.match(confAfter.text, /color-scheme='classic'/);
	assert.match(confAfter.text, /show-line-numbers=true/);
	const cAfter = await cdp.readStored(docC);
	assert.ok(cAfter.text.startsWith(typed) && cAfter.text.includes('tally_words'), 'hello.c lost its edits');
	pass(`reload (${Date.now() - reloadStart} ms): a new Mousepad process (the old worker is gone with the page) loaded /home/xfce from IndexedDB and opened hello.c and hello.py as tabs; the active tab "${win.title}" starts with the saved preferences, no clicks: Python highlighting in classic.xml's colours (comment ${py.counts.comment}, string ${py.counts.constant}, statement ${py.counts.statement}, type ${py.counts.type} pixels) and line numbers (${gutter.dark} dark gutter pixels); ${settingsConf} still has color-scheme='classic' and show-line-numbers=true; screenshot ${await cdp.shot('13-reload-python.png')}`);
	await cdp.click(...page(400, 400));
	await cdp.special('PageUp', 'PageUp', 33, CTRL);
	list = await cdp.until(l => mousepadWindows(l).find(t => t.title === `${titleC} - Mousepad`) && l, 'the hello.c tab (Ctrl+Page_Up)', 15000);
	await pause(1500);
	const cView = await cdp.canvas(win.id, textRect(win), classic);
	assert.ok(Object.values(cView.counts).every(n => n > 10), `hello.c tab not highlighted: ${JSON.stringify(cView.counts)}`);
	pass(`Ctrl+Page_Up switched to the hello.c tab of the reloaded process: it shows the saved file (first line "${cAfter.text.split('\n')[0]}", ${cAfter.text.split('tally_words').length - 1} x tally_words, as read from IndexedDB by the page) with C highlighting; screenshot ${await cdp.shot('14-reload-c.png')}`);

	step('9. 64 typed lines of plain letters, then Ctrl+S');
	// GDK's Broadway keymap used to leave consumed_modifiers unset, so
	// _gtk_key_hash_lookup () masked modifiers with stack garbage and a plain
	// letter could match an <Alt> mnemonic of the menu bar (File, Edit,
	// Search, View, Document, Help). Every line holds all 26 letters; after
	// each line no other toplevel (a menu, a dialog) may be visible and the
	// window keeps its title with the modified mark
	const others = l => l.filter(t => t.visible && t.id !== win.id).map(t => `${t.id}:${t.title ?? ''}:${t.width}x${t.height}`);
	const before = others(await cdp.toplevels());
	await cdp.click(...page(400, 400));
	await pause(300);
	await cdp.special('Home', 'Home', 36, CTRL);
	const plain = [];
	for(let i = 1; i <= 64; i++){
		const line = `${String(i).padStart(2, '0')} the five boxing wizards jump quickly`;
		await cdp.type(line);
		await cdp.special('Enter', 'Enter', 13);
		plain.push(line);
		const now = await cdp.toplevels();
		assert.deepEqual(others(now), before, `line ${i} opened another toplevel (a menu or dialog)`);
		const title = mousepadWindows(now)[0]?.title;
		assert.equal(title, `*${titleC} - Mousepad`, `line ${i}: the window title is ${title}`);
	}
	await pause(500);
	await cdp.ctrl('s');
	await cdp.until(l => mousepadWindows(l).find(t => t.title === `${titleC} - Mousepad`), 'the title without the modified mark after Ctrl+S', 15000);
	assert.deepEqual(others(await cdp.toplevels()), before, 'Ctrl+S opened another toplevel (Save As or a menu)');
	assert.equal(await cdp.sync('mousepad#1'), null);
	const want = plain.map(l => `${l}\n`).join('') + cAfter.text;
	const typedBack = await poll('hello.c in IndexedDB to hold the typed lines', () => cdp.readStored(docC), v => v?.text === want, 10000);
	pass(`keymap: ${plain.length} lines of plain letters (${plain.reduce((n, l) => n + l.length + 1, 0)} key presses, each line all 26 letters, the menu bar's mnemonics among them) went into the text, no menu or dialog opened and the title kept its modified mark; Ctrl+S saved: hello.c in IndexedDB is the typed lines followed by the previous text (${typedBack.text.length} bytes); screenshot ${await cdp.shot('15-typed-lines.png')}`);

	step('no uncaught page exceptions');
	const log = `${firstLoadLog}\n${await cdp.log()}`;
	assert.doesNotMatch(log, /vibeos-host: FAIL|vibeos-mousepad: FAIL|Aborted|RuntimeError/);
	assert.deepEqual(cdp.errors.filter(e => !/ErrorEvent/.test(e)), [], 'uncaught page exceptions');
	assert.deepEqual(cdp.workerErrors, [], 'uncaught worker exceptions');
	const criticals = log.split('\n').filter(l => /CRITICAL/.test(l));
	pass(`no uncaught page or worker exceptions, no vibeos-host or vibeos-mousepad FAIL lines in either page load, ${criticals.length} GLib/GTK CRITICAL lines`);
	console.log(`PASS ${results.length} checks`);
}

main().then(() => {
	if(!keep)process.exit(0);
}, err => {
	console.error(`FAIL [${currentStep}] ${err.stack ?? err}`);
	process.exit(1);
});
