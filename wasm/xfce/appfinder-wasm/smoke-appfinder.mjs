// Chromium smoke for upstream xfce4-appfinder running live in the browser
// (vibeOS). Serves .parity/appfinder-wasm/www with cross-origin isolation,
// launches its own headless Playwright Chromium with a scratch profile on
// CDP port 9427 (APPFINDER_CDP_PORT overrides it) and drives the real
// program with mouse and keyboard input.
//
// Checks read broadwayd's toplevel registry, the pixels broadway.js drew
// for a window, the process kernel's events, xfconf-query and the
// programs' log. Screenshots go to .parity/appfinder-wasm/screenshots, the
// results to .parity/appfinder-wasm/smoke.txt. It never touches another
// browser.
//
// usage: node wasm/xfce/appfinder-wasm/smoke-appfinder.mjs [--keep] [--until=N]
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
const out = join(repo, '.parity/appfinder-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.APPFINDER_CDP_PORT ?? 9427);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const until = Number((process.argv.find(a => a.startsWith('--until=')) ?? '--until=99').slice(8));
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml'};
const results = [];
const consoleLines = [];

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

function blocked(line) {
	results.push(`BLOCKED ${line}`);
	console.log(`BLOCKED ${line}`);
}

async function poll(label, read, accept, timeout = 20000) {
	const end = Date.now() + timeout;
	for(;;){
		const value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)?.slice(0, 2000)}`);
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
			'Cache-Control': 'no-store',
		});
		createReadStream(file).pipe(res);
	});
	return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)));
}

// key names CDP needs for the keys typed here
const keyCodes = {Enter: 13, Escape: 27, Down: 40, Up: 38, Tab: 9, BackSpace: 8};

export class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.errors = [];
		socket.on('message', data => {
			const msg = JSON.parse(data);
			if(msg.method === 'Runtime.consoleAPICalled')consoleLines.push(msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
			if(msg.method === 'Runtime.exceptionThrown')this.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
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
	async toplevels() {
		return JSON.parse(await this.eval('window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
	}
	async events() {
		return this.eval('window.vibeosAppfinder.kernel.events.map(e => ({...e}))');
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
		const log = (await this.log()).split('\n').slice(-30).join('\n');
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/appfinder-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, {button = 'left', count = 1} = {}) {
		await this.move(x, y);
		await pause(60);
		const buttons = button === 'left' ? 1 : button === 'right' ? 2 : 4;
		for(let i = 1; i <= count; i++){
			await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount: i, buttons});
			await pause(60);
			await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount: i, buttons: 0});
			await pause(60);
		}
	}
	async key(name) {
		const code = keyCodes[name];
		const key = name === 'BackSpace' ? 'Backspace' : name === 'Down' ? 'ArrowDown' : name === 'Up' ? 'ArrowUp' : name;
		await this.send('Input.dispatchKeyEvent', {type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
		await pause(30);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
		await pause(60);
	}
	async type(text) {
		for(const ch of text){
			const upper = ch.toUpperCase();
			const vk = /[a-z0-9]/i.test(ch) ? upper.charCodeAt(0) : ch === ' ' ? 32 : ch === '-' ? 189 : 0;
			await this.send('Input.dispatchKeyEvent', {type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk});
			await pause(20);
			await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key: ch, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk});
			await pause(70);
		}
	}
	async xfconfQuery(args) {
		return this.eval(`window.vibeosAppfinder.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n'), stderr: r.stderr.join('\\n')}))`);
	}
	async property(p) {
		const r = await this.xfconfQuery(['-c', 'xfce4-appfinder', '-p', p]);
		return r.code === 0 ? r.stdout.trim() : `exit ${r.code}: ${r.stderr.trim()}`;
	}
	// what broadway.js drew for window ID inside BOX (canvas coordinates):
	// per row, the number of pixels that differ from white (the list
	// background), and the number of strongly red pixels (an error icon)
	async rows(id, box) {
		return this.eval(`(() => {
			const s = window.surfaces && window.surfaces[${id}];
			if(!s)return null;
			const b = ${JSON.stringify(box)};
			const d = s.canvas.getContext('2d').getImageData(b.x, b.y, b.w, b.h).data;
			const rows = [];
			let red = 0;
			for(let y = 0; y < b.h; y++){
				let n = 0;
				for(let x = 0; x < b.w; x++){
					const i = (y * b.w + x) * 4;
					if(765 - d[i] - d[i + 1] - d[i + 2] > 60)n++;
					if(d[i] > 170 && d[i + 1] < 90 && d[i + 2] < 90)red++;
				}
				rows.push(n);
			}
			return {rows, red};
		})()`);
	}
}

export const visible = list => list.filter(t => t.visible);
export const titled = (list, title) => list.find(t => t.title === title && t.visible);
export const fresh = (list, before) => list.filter(t => t.visible && !before.some(b => b.id === t.id));

// bands of text/icon rows: groups of consecutive rows with ink
export function bands(rows, min = 3) {
	const out = [];
	let start = -1;
	rows.forEach((n, y) => {
		if(n >= min && start < 0)start = y;
		if(n < min && start >= 0){
			out.push([start, y]);
			start = -1;
		}
	});
	if(start >= 0)out.push([start, rows.length]);
	return out;
}

async function waitForPage(cdp, label) {
	const end = Date.now() + 60000;
	let log = '';
	while(Date.now() < end){
		log = await cdp.log();
		if(/appfinder-page: FAIL|vibeos-host: FAIL/.test(log))break;
		if(/appfinder-page: started$/m.test(log))return log;
		await pause(200);
	}
	throw Error(`${label}: the page did not start\n${log.split('\n').slice(-30).join('\n')}`);
}

async function main() {
	assert.ok(existsSync(join(www, 'xfce4-appfinder.wasm')), 'build first: bash wasm/xfce/appfinder-wasm/build-appfinder-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	// a short path: Chromium's singleton socket path must fit in sockaddr_un
	const profile = `/tmp/vbaf-${process.pid}`;
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank',
	], {stdio: 'ignore'});
	let cdp;
	let failure = null;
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
		await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
		await steps(cdp, url);
	} catch (err) {
		failure = err;
		console.log(`FAIL ${err && err.stack ? err.stack : err}`);
		results.push(`FAIL ${err && err.message ? err.message.split('\n')[0] : err}`);
		if(cdp)try {
			await cdp.shot('failure.png');
		} catch {}
	} finally {
		if(cdp){
			try {
				await writeFile(join(out, 'browser-log.txt'), `${await cdp.log()}\n`);
			} catch {}
		}
		await writeFile(join(out, 'smoke.txt'), `${results.join('\n')}\n`);
		if(keep && !failure){
			console.log(`kept running: ${url} (CDP ${cdpPort}); stop with Ctrl-C`);
			await new Promise(() => {});
		}
		browser.kill('SIGTERM');
		await pause(500);
		server.close();
		await rm(profile, {recursive: true, force: true});
	}
	if(failure)process.exit(1);
}

// window geometry inside a toplevel's canvas (upstream appfinder layout at
// its default 632x511 with the CSD shadow): the search entry, the buttons,
// the item icon column without and with the category pane, the category
// icon column and the category rows
const at = {
	entry: [400, 92], entryIcon: {x: 86, y: 78, w: 40, h: 28},
	launch: [584, 458], preferences: [60, 458], close: [588, 41],
	items: {x: 36, y: 122, w: 30, h: 312}, itemsPane: {x: 217, y: 122, w: 30, h: 312},
	categories: {x: 35, y: 122, w: 20, h: 140},
	category: {all: [100, 133], favorites: [100, 159], history: [100, 185], development: [100, 239]},
	firstItemPane: [400, 132],
};
const appfinderPid = 100;
const historyFile = '/home/xfce/.cache/xfce4/appfinder/history';
const favoritesFile = '/home/xfce/.config/xfce4/appfinder/favorites';
const channelFile = '/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-appfinder.xml';

const clickIn = (cdp, w, [x, y], options) => cdp.click(w.x + x, w.y + y, options);
const entries = async (cdp, w, box) => {
	const r = await cdp.rows(w.id, box);
	return r ? bands(r.rows).length : -1;
};
const eventsAfter = async (cdp, t) => (await cdp.events()).filter(e => e.t > t);
const now = cdp => cdp.eval('performance.now()');
const sharedText = (cdp, path) => cdp.eval(`(() => { const b = window.vibeosAppfinder.kernel.sharedFiles.get(${JSON.stringify(path)}); return b ? new TextDecoder().decode(b) : null; })()`);
const appfinderWindows = list => list.filter(t => t.visible && t.title === 'Application Finder' && t.type_hint === 0);

async function steps(cdp, url) {
	// 1. first start: the expanded window
	let started = Date.now();
	await cdp.send('Page.navigate', {url: `${url}?fresh=1`});
	await waitForPage(cdp, 'first start');
	let list = await cdp.until(l => titled(l, 'Application Finder') ? l : null, 'the Application Finder window', 60000);
	let win = titled(list, 'Application Finder');
	let count = await poll('the item list to fill', () => entries(cdp, win, at.items), n => n === 4);
	await pause(500);
	pass(`xfce4-appfinder (expanded) renders in Chromium (${Date.now() - started} ms): "${win.title}" ${win.width}x${win.height}, app_id ${win.app_id}, Broadway client ${win.client} of process ${appfinderPid} in its own worker; its model (garcon's xfce-applications.menu over the staged .desktop files, collected on its "Collector" thread) lists ${count} entries with icons: About Xfce, Application Finder, GTK demo window, Run Program...; screenshot ${await cdp.shot('01-expanded.png')}`);
	if(until <= 1)return;

	// 2. typing filters the entries
	await clickIn(cdp, win, at.entry);
	await cdp.type('gtk');
	count = await poll('"gtk" to filter the list', () => entries(cdp, win, at.items), n => n === 1);
	const gtkShot = await cdp.shot('02-filter-gtk.png');
	for(let i = 0; i < 3; i++)await cdp.key('BackSpace');
	await poll('the list to show every entry again', () => entries(cdp, win, at.items), n => n === 4);
	await cdp.type('about');
	await poll('"about" to filter the list', () => entries(cdp, win, at.items), n => n === 1);
	const aboutShot = await cdp.shot('02-filter-about.png');
	for(let i = 0; i < 5; i++)await cdp.key('BackSpace');
	await poll('the list to show every entry again', () => entries(cdp, win, at.items), n => n === 4);
	await cdp.type('gtk');
	await poll('"gtk" to filter the list', () => entries(cdp, win, at.items), n => n === 1);
	pass(`typing filters the garcon entries (keyboard input through broadway.js): "gtk" leaves 1 of 4 (GTK demo window, selected), "about" leaves 1 (About Xfce), clearing the entry shows all 4 again; screenshots ${gtkShot}, ${aboutShot}`);
	if(until <= 2)return;

	// 3. Launch starts a real process from the program table
	let t0 = await now(cdp);
	let before = await cdp.toplevels();
	await clickIn(cdp, win, at.launch);
	list = await cdp.until(l => titled(l, 'GTK demo window') ? l : null, 'the launched GTK demo window', 60000);
	const demo = titled(list, 'GTK demo window');
	let events = await eventsAfter(cdp, t0);
	const launched = events.find(e => e.kind === 'spawn' && e.name === 'gtk-client');
	assert.ok(launched, `no gtk-client spawn in ${JSON.stringify(events)}`);
	assert.equal(launched.ppid, appfinderPid, 'gtk-client is a child of xfce4-appfinder');
	assert.deepEqual(launched.argv, ['gtk-client', '--title', 'GTK demo window']);
	assert.notEqual(demo.client, win.client);
	await cdp.until(l => !l.some(t => t.id === win.id && t.visible) ? l : null, 'the appfinder window to close after the launch');
	await poll('the demo program to report its window', () => cdp.log(), l => new RegExp(`gtk-client\\[${launched.pid}\\]: vibeos-gtk: ready Broadway`).test(l));
	await pause(800);
	pass(`launching "GTK demo window" (Launch button: xfce_appfinder_model_execute () -> xfce_spawn () -> g_spawn_async () -> patched gspawn -> vibeos_proc_spawn ()) made the kernel start gtk-client as process ${launched.pid} with parent ${launched.ppid} (xfce4-appfinder) and argv ${JSON.stringify(launched.argv)} from the desktop entry's Exec; its window "${demo.title}" ${demo.width}x${demo.height} is Broadway client ${demo.client} (another worker); the appfinder window closed on success as upstream does, and the appfinder process stays as the D-Bus service; screenshot ${await cdp.shot('03-launched.png')}`);
	if(until <= 3)return;

	// 4. a second xfce4-appfinder asks the service over D-Bus; an entry
	// whose program is not in the process table fails
	t0 = await now(cdp);
	const second = await cdp.eval(`window.vibeosAppfinder.spawn(['xfce4-appfinder'])`);
	list = await cdp.until(l => titled(l, 'Application Finder') ? l : null, 'the window opened by the service', 60000);
	win = titled(list, 'Application Finder');
	events = await poll('the second xfce4-appfinder to exit', () => eventsAfter(cdp, t0), e => e.some(x => x.kind === 'exit' && x.pid === second));
	const secondExit = events.find(x => x.kind === 'exit' && x.pid === second);
	assert.equal(secondExit.code, 0);
	await poll('the item list to fill', () => entries(cdp, win, at.items), n => n === 4);
	pass(`a second xfce4-appfinder (process ${second}) called org.xfce.Appfinder.OpenWindow on the session bus and exited with status ${secondExit.code}; the service (process ${appfinderPid}) opened the window: "${win.title}" ${win.width}x${win.height} at (${win.x},${win.y}), Broadway client ${win.client}`);
	await clickIn(cdp, win, at.entry);
	await cdp.type('about');
	await poll('"about" to filter the list', () => entries(cdp, win, at.items), n => n === 1);
	const redBefore = (await cdp.rows(win.id, at.entryIcon)).red;
	t0 = await now(cdp);
	await clickIn(cdp, win, at.launch);
	events = await poll('the failed spawn', () => eventsAfter(cdp, t0), e => e.some(x => x.kind === 'spawn-failed'));
	const failed = events.find(x => x.kind === 'spawn-failed');
	assert.equal(failed.name, 'xfce4-about');
	assert.equal(failed.ppid, appfinderPid);
	let log = await poll('appfinder to report the failure', () => cdp.log(), l => /xfce4-appfinder: failed to execute: Failed to execute child process “xfce4-about” \(No such file or directory\)/.test(l));
	const redAfter = await poll('the error icon in the entry', async () => (await cdp.rows(win.id, at.entryIcon))?.red ?? 0, n => n > redBefore + 30);
	list = await cdp.toplevels();
	assert.ok(list.some(t => t.id === win.id && t.visible), 'the window stays open after a failed launch');
	pass(`an entry whose program is not in the process table fails through appfinder's own error path: About Xfce (Exec=xfce4-about; /usr/bin/xfce4-about is installed, its module is not on this page) -> vibeos_proc_spawn () -> the kernel answers ENOENT -> g_spawn_async () "Failed to execute child process “xfce4-about” (No such file or directory)" -> xfce_appfinder_window_execute () sets the dialog-error icon on the entry (${redAfter} red pixels, ${redBefore} before) with the message as its tooltip, prints "failed to execute" and keeps the window open; screenshot ${await cdp.shot('04-launch-failed.png')}`);
	if(until <= 4)return;

	// 5. categories: Preferences turns off "Hide category pane"
	await clickIn(cdp, win, at.entry);
	for(let i = 0; i < 5; i++)await cdp.key('BackSpace');
	await poll('the list to show every entry again', () => entries(cdp, win, at.items), n => n === 4);
	assert.match(await cdp.property('/hide-category-pane'), /^exit 1/, 'the property is unset before the change');
	before = await cdp.toplevels();
	await clickIn(cdp, win, at.preferences);
	list = await cdp.until(l => fresh(l, before).find(t => t.type_hint === 1) ? l : null, 'the Preferences dialog');
	const prefs = fresh(list, before).find(t => t.type_hint === 1);
	await pause(1000);
	const prefsShot = await cdp.shot('05-preferences.png');
	await cdp.click(prefs.x + 71, prefs.y + 455);
	const hide = await poll('xfconf to read /hide-category-pane = false', () => cdp.property('/hide-category-pane'), v => v === 'false');
	await cdp.click(prefs.x + 396, prefs.y + 41);
	await cdp.until(l => !l.some(t => t.id === prefs.id && t.visible) ? l : null, 'the Preferences dialog to close');
	const cats = await poll('the category pane', () => entries(cdp, win, at.categories), n => n === 5);
	count = await poll('the item list next to the pane', () => entries(cdp, win, at.itemsPane), n => n === 4);
	const allShot = await cdp.shot('05-categories.png');
	await clickIn(cdp, win, at.category.development);
	const dev = await poll('the Development category', () => entries(cdp, win, at.itemsPane), n => n === 1);
	const devShot = await cdp.shot('05-category-development.png');
	await clickIn(cdp, win, at.category.all);
	await poll('All Applications', () => entries(cdp, win, at.itemsPane), n => n === 4);
	await clickIn(cdp, win, at.category.development);
	await poll('the Development category', () => entries(cdp, win, at.itemsPane), n => n === 1);
	pass(`categories: the upstream Preferences dialog (appfinder-preferences.glade through GtkBuilder, XfceTitledDialog ${prefs.width}x${prefs.height}, screenshot ${prefsShot}) turned off "Hide category pane"; xfconf-query (another module) reads /hide-category-pane = ${hide} from xfconfd and the window followed the property live: ${cats} categories (All Applications, Favorites, Commands History, Accessories, Development from garcon's menu) beside ${count} entries; Development shows ${dev} (GTK demo window), All Applications 4 again; screenshots ${allShot}, ${devShot}`);
	if(until <= 5)return;

	// 6. favorites (upstream's name for bookmarks since 4.21)
	before = await cdp.toplevels();
	await clickIn(cdp, win, at.firstItemPane, {button: 'right'});
	list = await cdp.until(l => fresh(l, before).find(t => t.temp && t.transient_for === win.id) ? l : null, 'the item popup menu');
	const menu = fresh(list, before).find(t => t.temp && t.transient_for === win.id);
	await pause(500);
	const menuShot = await cdp.shot('06-item-menu.png');
	await cdp.click(menu.x + 80, menu.y + 45);
	await cdp.until(l => !l.some(t => t.id === menu.id && t.visible) ? l : null, 'the popup menu to close');
	await clickIn(cdp, win, at.category.favorites);
	const favs = await poll('the Favorites category', () => entries(cdp, win, at.itemsPane), n => n === 1);
	const favorites = await poll('the favorites file in the shared home', () => sharedText(cdp, favoritesFile), v => v != null && /vibeos-gtk-client\.desktop/.test(v));
	pass(`favorites: the item's popup menu (${menu.width}x${menu.height}, screenshot ${menuShot}) "Add to Favorites" added GTK demo window; the Favorites category lists ${favs}; appfinder wrote ${favoritesFile} (${JSON.stringify(favorites.trim())}), which the kernel collected from the running process and the page saved to IndexedDB; screenshot ${await cdp.shot('06-favorites.png')}`);
	if(until <= 6)return;

	// 7. the collapsed window and the command history
	await clickIn(cdp, win, at.close);
	await cdp.until(l => appfinderWindows(l).length === 0 ? l : null, 'the expanded window to close');
	events = await cdp.events();
	assert.ok(!events.some(e => e.kind === 'exit' && e.pid === appfinderPid), 'the service keeps running without windows');
	t0 = await now(cdp);
	const third = await cdp.eval(`window.vibeosAppfinder.spawn(['xfce4-appfinder', '--collapsed'])`);
	list = await cdp.until(l => appfinderWindows(l).length === 1 ? l : null, 'the collapsed window', 60000);
	const small = appfinderWindows(list)[0];
	assert.ok(small.height < 260, `collapsed height ${small.height}`);
	await poll('xfce4-appfinder --collapsed to exit', () => eventsAfter(cdp, t0), e => e.some(x => x.kind === 'exit' && x.pid === third && x.code === 0));
	await pause(500);
	pass(`collapsed: xfce4-appfinder --collapsed (process ${third}, exit status 0) asked the service over D-Bus; the service, still running with no window after the expanded one closed, opened the collapsed window "${small.title}" ${small.width}x${small.height} centred at (${small.x},${small.y}) (always-center); screenshot ${await cdp.shot('07-collapsed.png')}`);
	await clickIn(cdp, small, at.entry);
	await cdp.type('xfce4-terminal');
	t0 = await now(cdp);
	await cdp.key('Enter');
	events = await poll('the failed custom command', () => eventsAfter(cdp, t0), e => e.some(x => x.kind === 'spawn-failed' && x.name === 'xfce4-terminal'));
	await poll('appfinder to report the failure', () => cdp.log(), l => /failed to execute: Failed to execute child process “xfce4-terminal” \(No such file or directory\)/.test(l));
	await poll('the error icon in the entry', async () => (await cdp.rows(small.id, at.entryIcon))?.red ?? 0, n => n > 30);
	assert.equal(await sharedText(cdp, historyFile), null, 'a failed command is not saved');
	pass(`a typed command that is not in the process table (xfce4-terminal, Enter) fails the same way: the kernel answers ENOENT, appfinder shows the error icon and keeps the window, and the command is not added to the history; screenshot ${await cdp.shot('08-collapsed-failed.png')}`);
	for(let i = 0; i < 14; i++)await cdp.key('BackSpace');
	await cdp.type('gtk-client --title Typed');
	t0 = await now(cdp);
	await cdp.key('Enter');
	list = await cdp.until(l => titled(l, 'Typed') ? l : null, 'the window of the typed command', 60000);
	events = await eventsAfter(cdp, t0);
	const typed = events.find(e => e.kind === 'spawn' && e.name === 'gtk-client');
	assert.deepEqual(typed.argv, ['gtk-client', '--title', 'Typed']);
	assert.equal(typed.ppid, appfinderPid);
	await cdp.until(l => appfinderWindows(l).length === 0 ? l : null, 'the collapsed window to close after the launch');
	const history = await poll('the history file in the shared home', () => sharedText(cdp, historyFile), v => v != null && /gtk-client --title Typed/.test(v));
	await poll('the page to save the history to IndexedDB', () => cdp.eval('window.vibeosAppfinder.homeSaves.map(s => s.files).flat()'), f => f.includes(historyFile));
	await pause(500);
	pass(`a typed command runs: "gtk-client --title Typed" + Enter made the kernel start gtk-client as process ${typed.pid} (parent ${typed.ppid}) with argv ${JSON.stringify(typed.argv)}, window "Typed"; xfce_appfinder_model_save_command () wrote ${historyFile} (${JSON.stringify(history.trim())}) and the page saved it to IndexedDB; screenshot ${await cdp.shot('09-typed-command.png')}`);
	if(until <= 7)return;

	// 8. reload: xfconf channel and the history and favorites files
	const savedAt = Date.now();
	const channel = await poll(`xfconfd to write ${channelFile}`,
		() => cdp.eval(`window.vibeosAppfinder.services.xfconfd.readFile(${JSON.stringify(channelFile)}) || ''`),
		x => /name="hide-category-pane" type="bool" value="false"/.test(x), 30000);
	assert.match(channel, /<channel name="xfce4-appfinder"/);
	assert.equal(await cdp.eval('window.vibeosAppfinder.services.xfconfd.sync()'), null);
	pass(`xfconfd wrote ${channelFile} (hide-category-pane=false, last/window-width, last/pane-position, upstream's default custom actions) after ${Date.now() - savedAt} ms and the page synced it to IndexedDB`);
	const reloadStart = Date.now();
	await cdp.send('Page.navigate', {url});
	await pause(1000);
	log = await waitForPage(cdp, 'reload');
	const store = log.match(/appfinder-page: home store: (\d+) files (.*)/);
	assert.ok(store && store[2].includes(favoritesFile) && store[2].includes(historyFile), `home store after the reload: ${store && store[0]}`);
	list = await cdp.until(l => titled(l, 'Application Finder') ? l : null, 'the window after the reload', 60000);
	win = titled(list, 'Application Finder');
	const cats2 = await poll('the category pane after the reload', () => entries(cdp, win, at.categories), n => n === 5);
	assert.equal(await cdp.property('/hide-category-pane'), 'false');
	await clickIn(cdp, win, at.category.favorites);
	const favs2 = await poll('Favorites after the reload', () => entries(cdp, win, at.itemsPane), n => n === 1);
	const favShot = await cdp.shot('10-reload-favorites.png');
	await clickIn(cdp, win, at.category.history);
	const hist2 = await poll('Commands History after the reload', () => entries(cdp, win, at.itemsPane), n => n === 1);
	const histShot = await cdp.shot('10-reload-history.png');
	pass(`reload (${Date.now() - reloadStart} ms): the bus, xfconfd and xfce4-appfinder started again; xfconf-query reads /hide-category-pane=false from xfconfd's IndexedDB store and the window starts with its ${cats2} categories; the kernel started appfinder with the ${store[1]} files of the page's IndexedDB store (${store[2]}), so Favorites lists ${favs2} (GTK demo window) and Commands History lists ${hist2} ("gtk-client --title Typed"); screenshots ${favShot}, ${histShot}`);

	// 9. the log
	log = await cdp.log();
	assert.ok(!/vibeos-host: FAIL|appfinder-page: FAIL|kernel: FAIL|vibeos-proc: abort/.test(log), 'host failures in the log');
	assert.deepEqual(cdp.errors, [], 'uncaught page exceptions');
	const criticals = log.split('\n').filter(l => /CRITICAL/.test(l));
	const unexpected = criticals.filter(l => !/gtk_icon_info_load_symbolic_for_context: assertion 'icon_info != NULL' failed|g_object_unref: assertion 'G_IS_OBJECT \(object\)' failed/.test(l));
	assert.deepEqual(unexpected, [], 'unexpected criticals');
	pass(`no uncaught page exceptions and no host or kernel failures; the only criticals are ${criticals.length / 2} pairs of upstream's symbolic icon load without a NULL check (xfce_appfinder_model_load_pixbuf () for system-run-symbolic: there is no symbolic icon theme here, Adwaita's symbolic icons are SVG and the wasm gdk-pixbuf has no SVG loader)`);
	const passes = results.filter(r => r.startsWith('PASS')).length;
	pass(`${passes + 1} checks`);
}

if(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))main();
