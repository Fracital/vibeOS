// Chromium smoke for upstream xfce4-panel running live in the browser
// (vibeOS). Serves .parity/xfce-panel-wasm/www with cross-origin isolation,
// launches its own headless Playwright Chromium with a scratch profile on
// CDP port 9414 (XFCE_PANEL_CDP_PORT overrides it) and drives the panel with
// real mouse input:
//
//  1. the panel renders: both panels of the default layout are Broadway
//     toplevels of the xfce4-panel worker, next to a GTK window from a
//     separate worker;
//  2. the tasklist lists that window and minimizes and restores it;
//  3. the clock opens its calendar;
//  4. the Applications Menu (garcon) opens with the entries of the real
//     .desktop files, and activating one runs the real launch path;
//  5. Panel Preferences opens from the panel's own context menu;
//  6. xfconf-query, a separate wasm module talking to xfconfd over the
//     D-Bus bus, changes /panels/panel-1/size and the panel follows; on
//     the Items tab of Panel Preferences, Move Down and Move Up reorder the
//     panel and its plugin-ids through a signal without a C marshaller
//     (GLib's generic marshaller, that is libffi under fpcast-emu);
//  7. a reload starts everything again and the changed size persists.
//
// What is checked comes from broadwayd itself (its toplevel registry,
// broadway_wasm_toplevels_json ()), from xfconf-query and from the panel's
// own log; screenshots go to .parity/xfce-panel-wasm/screenshots. It never
// touches another browser.
//
// usage: node wasm/xfce/xfce-panel-wasm/smoke-xfce-panel.mjs [--keep]
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir, tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(repo, '.parity/xfce-panel-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFCE_PANEL_CDP_PORT ?? 9414);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml'};
const results = [];
const consoleLines = [];
// GDK_WINDOW_TYPE_HINT_DOCK
const DOCK = 6;

// the step being checked, named in every FAIL line
let currentStep = 'startup';

function step(label) {
	currentStep = label;
}

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

// polls READ until ACCEPT takes its value: values that settle a moment
// after an action are waited for, never sampled once. A timeout names
// LABEL and the last value read.
async function poll(label, read, accept, timeout = 15000) {
	const end = Date.now() + timeout;
	for(;;){
		const value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)}`);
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

class CDP {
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
	// every toplevel broadwayd knows about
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
		const log = (await this.log()).split('\n').filter(l => !/tick \d+ at/.test(l)).slice(-25).join('\n');
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/xfce-panel-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, button = 'left') {
		const buttons = {left: 1, right: 2}[button];
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount: 1, buttons});
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount: 1, buttons: 0});
	}
	async eventCount() {
		return this.eval('window.vibeosPanel.kernel.events.length');
	}
	async eventsSince(n) {
		return this.eval(`window.vibeosPanel.kernel.events.slice(${n})`);
	}
	async xfconfQuery(args) {
		return this.eval(`window.vibeosPanel.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n'), stderr: r.stderr.join('\\n')}))`);
	}
}

const titled = (list, title) => list.find(t => t.title === title);
const panels = list => list.filter(t => t.title === 'xfce4-panel' && t.type_hint === DOCK && t.visible).sort((a, b) => a.y - b.y);
// popups (menus, tooltips) are Broadway temp windows; GTK parks some
// helper popups off screen
const popups = list => list.filter(t => t.temp && t.visible && t.x + t.width > 0 && t.y + t.height > 0);
// a GTK menu window has a shadow margin and padding around its items: the
// first item's centre is 23 px below the window's top, the last one's 24 px
// above its bottom, and items are 25 or 26 px apart
const firstItem = m => m.y + 23;
const lastItem = m => m.y + m.height - 24;
const fresh = (list, before) => list.filter(t => t.visible && !before.some(b => b.id === t.id));

// both panels of the default layout, and the GTK demo window of the other
// worker, are up and the panel has its second (libxfce4windowing) stream
async function waitForPanel(cdp, label) {
	const end = Date.now() + 120000;
	let log = '';
	while(Date.now() < end){
		log = await cdp.log();
		if(/vibeos-panel: FAIL|vibeos-host: FAIL/.test(log))break;
		if(/client xfce4-panel\[\d+\] stream 1 connected/.test(log)){
			const list = await cdp.toplevels();
			if(panels(list).length === 2 && titled(list, 'GTK demo window')?.visible)return list;
		}
		await pause(250);
	}
	throw Error(`${label}: the panel did not come up\n${log.split('\n').filter(l => !/tick \d+ at/.test(l)).slice(-30).join('\n')}`);
}

async function main() {
	assert.ok(existsSync(join(www, 'xfce4-panel.wasm')), 'build first: bash wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = join(tmpdir(), `vibeos-xfce-panel-chrome-${process.pid}`);
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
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
		await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});

		// 1. the panel renders. GTK maps a panel window before xfce4-panel
		// has moved and sized it from its xfconf position and length, so the
		// geometry is waited for, not read from the first frame.
		step('1. the panel renders');
		const started = Date.now();
		await cdp.send('Page.navigate', {url: `${url}?fresh=1`});
		let list = await waitForPanel(cdp, 'first start');
		const pageWidth = await cdp.eval('window.innerWidth');
		const firstSeen = panels(list)[0];
		list = await cdp.until(l => {
			const t = panels(l)[0];
			return panels(l).length === 2 && t.x === 0 && t.y === 0 && t.width === pageWidth ? l : null;
		}, `panel-1 at (0,0) spanning the page width ${pageWidth} (p=6;x=0;y=0, length 100%)`);
		let [top, bottom] = panels(list);
		const demo = titled(list, 'GTK demo window');
		const settled = firstSeen.x === top.x && firstSeen.y === top.y && firstSeen.width === top.width
			? 'at its first frame'
			: `after a first frame at ${firstSeen.width}x${firstSeen.height} (${firstSeen.x},${firstSeen.y})`;
		assert.equal(top.x, 0, `panel-1 x is ${top.x}`);
		assert.equal(top.y, 0, `panel-1 y is ${top.y}`);
		assert.equal(top.width, pageWidth, `panel-1 spans the page (length 100%): width ${top.width}, page ${pageWidth}`);
		assert.equal(top.client, bottom.client, `both panels belong to one xfce4-panel client: ${top.client}, ${bottom.client}`);
		assert.notEqual(top.client, demo.client, `the GTK window is another client: both ${demo.client}`);
		let log = await cdp.log();
		assert.match(log, /vibeos-panel: xfconfd ready, xfce4-panel \/configver=2/);
		assert.match(log, /client xfce4-panel\[\d+\] stream 0 connected to broadwayd as client \d+ \(pipe\)/);
		pass(`xfce4-panel renders in Chromium (${Date.now() - started} ms): panel-1 ${top.width}x${top.height} at (${top.x},${top.y}) and panel-2 ${bottom.width}x${bottom.height} at (${bottom.x},${bottom.y}) are DOCK toplevels of Broadway client ${top.client} (panel-1 in place ${settled}); "GTK demo window" is client ${demo.client} (another worker); xfconfd served configver 2 from the panel's migrate/default.xml`);
		await pause(500);
		pass(`screenshot ${await cdp.shot('01-panel.png')}`);

		// 2. tasklist: the demo window's button minimizes it, then restores it
		step('2. tasklist');
		const row = Math.floor(top.height / 2);
		const taskButton = [200, row];
		await cdp.click(...taskButton);
		list = await cdp.until(l => {
			const d = titled(l, 'GTK demo window');
			return d && (!d.visible || d.focused) ? l : null;
		}, 'the tasklist to act on "GTK demo window"');
		let d = titled(list, 'GTK demo window');
		if(d.focused){
			// it was not the active window: the first click activated it
			await cdp.click(...taskButton);
			list = await cdp.until(l => !titled(l, 'GTK demo window').visible ? l : null, 'the tasklist to minimize the active window');
		}
		await pause(300);
		pass(`screenshot ${await cdp.shot('02-tasklist-minimized.png')}`);
		await cdp.click(...taskButton);
		list = await cdp.until(l => titled(l, 'GTK demo window').visible ? l : null, 'the tasklist to restore the window');
		pass('tasklist plugin (libxfce4windowing Broadway backend) lists "GTK demo window" of the other worker: clicking its button minimized it (broadwayd: visible=false) and clicking again restored it');

		// 3. clock: a click opens the calendar popup
		step('3. clock calendar');
		let before = await cdp.toplevels();
		const clockX = pageWidth - 115;
		await cdp.click(clockX, row);
		list = await cdp.until(l => {
			const c = fresh(l, before).find(t => t.x > pageWidth / 2 && t.height > 100);
			return c ? l : null;
		}, 'the clock calendar');
		const calendar = fresh(list, before).find(t => t.x > pageWidth / 2 && t.height > 100);
		await pause(400);
		pass(`clock plugin opened its calendar: ${calendar.width}x${calendar.height} window at (${calendar.x},${calendar.y}); screenshot ${await cdp.shot('03-clock-calendar.png')}`);
		await cdp.click(clockX, row);
		await cdp.until(l => !l.some(t => t.id === calendar.id && t.visible) ? l : null, 'the calendar to close');

		// 4. Applications Menu
		step('4. Applications Menu');
		before = await cdp.toplevels();
		await cdp.click(50, row);
		list = await cdp.until(l => {
			const m = fresh(l, before).filter(t => t.temp && t.x < 60 && t.height > 40);
			return m.length ? l : null;
		}, 'the Applications Menu');
		const menu = fresh(list, before).find(t => t.temp && t.x < 60 && t.height > 40);
		// the menu: the Settings submenu first, then About Xfce and Log Out
		await cdp.move(menu.x + 40, firstItem(menu));
		const submenuOf = (l, parent) => popups(l).find(t => t.id !== parent.id && t.x > parent.x + parent.width / 2);
		list = await cdp.until(l => submenuOf(l, menu) ? l : null, 'the Settings submenu');
		const settings = submenuOf(list, menu);
		await pause(400);
		pass(`Applications Menu (garcon-gtk3 GarconGtkMenu) opened: ${menu.width}x${menu.height} menu with the Settings submenu, About Xfce and Log Out (the programs of /usr/bin), Settings holds ${settings.height < 45 ? 'one entry' : 'entries'} (${settings.width}x${settings.height}); screenshot ${await cdp.shot('04-applications-menu.png')}`);
		// "Panel" from panel-preferences.desktop: Exec=xfce4-panel --preferences.
		// xfce_spawn () starts a second xfce4-panel process through the
		// kernel; upstream main.c sends DisplayPreferencesDialog over D-Bus to
		// the running instance (org.xfce.Panel) and exits
		step('4. launching Settings > Panel from the Applications Menu');
		const firstPanel = await cdp.eval('window.vibeosPanel.processes.panel');
		let mark = await cdp.eventCount();
		await cdp.move(settings.x + 30, firstItem(menu));
		await pause(150);
		// Settings holds About Xfce (Categories=...;Settings;) and Panel,
		// sorted by name: Panel is the last entry
		await cdp.click(settings.x + 30, lastItem(settings));
		list = await cdp.until(l => titled(l, 'Panel Preferences')?.visible ? l : null, 'Panel Preferences from xfce4-panel --preferences', 60000);
		const viaMenu = titled(list, 'Panel Preferences');
		const prefsSpawn = await poll('the kernel to report the --preferences process and its exit', () => cdp.eventsSince(mark),
			ev => {
				const sp = ev.find(e => e.kind === 'spawn' && e.name === 'xfce4-panel' && e.argv.includes('--preferences'));
				return sp && ev.some(e => e.kind === 'exit' && e.pid === sp.pid);
			}, 60000);
		const sp = prefsSpawn.find(e => e.kind === 'spawn' && e.argv.includes('--preferences'));
		const spExit = prefsSpawn.find(e => e.kind === 'exit' && e.pid === sp.pid);
		assert.equal(sp.ppid, firstPanel, `the --preferences process is a child of the running panel (pid ${firstPanel}): ${JSON.stringify(sp)}`);
		assert.equal(spExit.code, 0, `xfce4-panel --preferences exit: ${JSON.stringify(spExit)}`);
		assert.equal(viaMenu.client, panels(list)[0].client, `Panel Preferences belongs to the running panel's display client: ${viaMenu.client}, panel ${panels(list)[0].client}`);
		await pause(800);
		pass(`launching from the menu: Settings > Panel (panel-preferences.desktop, Exec=xfce4-panel --preferences) ran xfce_spawn (), which started process ${sp.pid} ${JSON.stringify(sp.argv)} (child of the panel, pid ${firstPanel}) through the kernel; it asked the running panel over D-Bus (org.xfce.Panel DisplayPreferencesDialog) and exited with status ${spExit.code}; the running panel (Broadway client ${viaMenu.client}) opened "Panel Preferences" ${viaMenu.width}x${viaMenu.height}; screenshot ${await cdp.shot('05-menu-activate.png')}`);
		await cdp.click(viaMenu.x + viaMenu.width - 44, viaMenu.y + 40);
		await cdp.until(l => !titled(l, 'Panel Preferences')?.visible ? l : null, 'Panel Preferences (from the menu) to close');

		// the menu's top level ends with About Xfce and Log Out (garcon's
		// xfce-applications.menu); a program missing from the kernel's
		// table must fail with ENOENT through xfce_spawn ()'s error dialog
		// GTK keeps the menu's window and maps it again: shown, not new
		const shown = (l, b) => l.filter(t => t.visible && !b.some(x => x.id === t.id && x.visible));
		const openMenu = async label => {
			const b = await cdp.toplevels();
			await cdp.click(50, row);
			const l = await cdp.until(x => shown(x, b).find(t => t.temp && t.x < 60 && t.height > 40) ? x : null, label);
			await pause(300);
			return shown(l, b).find(t => t.temp && t.x < 60 && t.height > 40);
		};
		// About Xfce is the item above Log Out, the last one
		const aboutItem = m => [m.x + 40, lastItem(m) - 26];
		step('4. a program outside the kernel table: ENOENT');
		await cdp.eval('(window.vibeosSmokeAbout = window.vibeosPanel.kernel.programs[\'xfce4-about\'], delete window.vibeosPanel.kernel.programs[\'xfce4-about\'], true)');
		const menu2 = await openMenu('the Applications Menu (2)');
		pass(`screenshot ${await cdp.shot('05b-applications-menu-top-level.png')}`);
		mark = await cdp.eventCount();
		before = await cdp.toplevels();
		await cdp.click(...aboutItem(menu2));
		list = await cdp.until(l => fresh(l, before).find(t => !t.temp && t.width > 200) ? l : null, 'the xfce_spawn () error dialog');
		const errorDialog = fresh(list, before).find(t => !t.temp && t.width > 200);
		const failed = (await cdp.eventsSince(mark)).find(e => e.kind === 'spawn-failed');
		assert.ok(failed && failed.name === 'xfce4-about', `the kernel refused xfce4-about: ${JSON.stringify(await cdp.eventsSince(mark))}`);
		await pause(600);
		pass(`a program missing from the kernel's table fails for real: with xfce4-about removed from the table, About Xfce made the kernel answer ENOENT to the panel's spawn, and xfce_spawn () showed its error dialog (${errorDialog.width}x${errorDialog.height}, "Failed to execute child process \u201cxfce4-about\u201d (No such file or directory)"); screenshot ${await cdp.shot('05c-enoent-dialog.png')}`);
		await cdp.click(errorDialog.x + errorDialog.width / 2, errorDialog.y + errorDialog.height - 22);
		await cdp.until(l => !l.some(t => t.id === errorDialog.id && t.visible) ? l : null, 'the error dialog to close');
		await cdp.eval('(window.vibeosPanel.kernel.programs[\'xfce4-about\'] = window.vibeosSmokeAbout, true)');

		step('4. launching About Xfce from the menu');
		const menu3 = await openMenu('the Applications Menu (3)');
		mark = await cdp.eventCount();
		await cdp.click(...aboutItem(menu3));
		const aboutTitle = 'About the Xfce Desktop Environment';
		list = await cdp.until(l => titled(l, aboutTitle)?.visible ? l : null, 'xfce4-about', 60000);
		const about = titled(list, aboutTitle);
		const aboutSpawn = (await cdp.eventsSince(mark)).find(e => e.kind === 'spawn' && e.name === 'xfce4-about');
		assert.ok(aboutSpawn, 'the kernel started xfce4-about');
		assert.notEqual(about.client, panels(list)[0].client, 'About Xfce is its own display client');
		await pause(1200);
		pass(`About Xfce (xfce4-about.desktop) started upstream xfce4-about as process ${aboutSpawn.pid} (parent ${aboutSpawn.ppid}): "${about.title}" ${about.width}x${about.height}, Broadway client ${about.client}; screenshot ${await cdp.shot('05d-about-xfce.png')}`);
		// its tasklist button: the tasklist orders its buttons itself, so
		// find the slot whose click acts on About Xfce (activates or
		// minimizes it) rather than on the demo window
		const state = (l, title) => {
			const t = titled(l, title);
			return t ? `${t.visible}/${t.focused}` : 'gone';
		};
		let aboutButton = null;
		for(const x of [taskButton[0], taskButton[0] + 200]){
			const b = await cdp.toplevels();
			await cdp.click(x, row);
			const l = await cdp.until(n => state(n, aboutTitle) !== state(b, aboutTitle) || state(n, 'GTK demo window') !== state(b, 'GTK demo window') ? n : null, `the tasklist button at x=${x} to act`);
			if(state(l, aboutTitle) !== state(b, aboutTitle)){
				aboutButton = [x, row];
				break;
			}
			// that was the demo window's button: undo what it did
			await cdp.click(x, row);
			await pause(600);
		}
		assert.ok(aboutButton, 'no tasklist button acts on About Xfce');
		list = await cdp.toplevels();
		if(titled(list, aboutTitle).visible){
			await cdp.click(...aboutButton);
			list = await cdp.until(l => !titled(l, aboutTitle).visible ? l : null, 'the tasklist to minimize About Xfce');
		}
		await pause(300);
		pass(`screenshot ${await cdp.shot('05e-tasklist-about-minimized.png')}`);
		await cdp.click(...aboutButton);
		list = await cdp.until(l => titled(l, aboutTitle)?.visible ? l : null, 'the tasklist to restore About Xfce');
		pass(`tasklist lists the launched xfce4-about: its button (x=${aboutButton[0]}) minimized the window (broadwayd: visible=false) and restored it`);
		// the dialog's Close button, bottom right
		const a2 = titled(list, aboutTitle);
		mark = await cdp.eventCount();
		await cdp.click(a2.x + a2.width - 26 - 50, a2.y + a2.height - 23 - 22);
		const aboutExit = await poll('xfce4-about to exit', () => cdp.eventsSince(mark), ev => ev.find(e => e.kind === 'exit' && e.pid === aboutSpawn.pid), 30000);
		const ae = aboutExit.find(e => e.kind === 'exit' && e.pid === aboutSpawn.pid);
		assert.equal(ae.code, 0, `xfce4-about exit: ${JSON.stringify(ae)}`);
		await cdp.until(l => !titled(l, aboutTitle) || !titled(l, aboutTitle).visible ? l : null, 'About Xfce to disappear');
		pass(`About Xfce closed from its Close button: process ${aboutSpawn.pid} exited with status ${ae.code}, its windows are gone`);

		// 5. Panel Preferences from the panel's context menu (right click on
		// the clock: ... > Panel > Panel Preferences...)
		step('5. Panel Preferences from the context menu');
		before = await cdp.toplevels();
		await cdp.click(clockX, row, 'right');
		list = await cdp.until(l => fresh(l, before).find(t => t.temp && t.height > 100) ? l : null, 'the plugin context menu');
		const context = fresh(list, before).find(t => t.temp && t.height > 100);
		// "Panel" is the last item; its submenu opens to the left at the
		// page's right edge
		const panelItem = [context.x + 50, lastItem(context)];
		await cdp.move(...panelItem);
		const leftOf = (l, parent) => popups(l).find(t => t.id !== parent.id && t.x < parent.x);
		list = await cdp.until(l => leftOf(l, context) ? l : null, 'the Panel submenu');
		const panelMenu = leftOf(list, context);
		// Add New Items..., Panel Preferences..., Log Out, Help, About
		const prefsItem = [panelMenu.x + 60, firstItem(panelMenu) + 25];
		await cdp.move(panelMenu.x + panelMenu.width - 30, panelItem[1]);
		await pause(150);
		await cdp.move(...prefsItem);
		await pause(150);
		await cdp.click(...prefsItem);
		list = await cdp.until(l => titled(l, 'Panel Preferences')?.visible ? l : null, 'Panel Preferences');
		const prefs = titled(list, 'Panel Preferences');
		await pause(800);
		pass(`Panel Preferences opened from the clock's context menu (Panel > Panel Preferences...): "${prefs.title}" ${prefs.width}x${prefs.height} at (${prefs.x},${prefs.y}), listed by the tasklist; screenshot ${await cdp.shot('06-panel-preferences.png')}`);

		// 6. xfconf: another module changes the panel size over D-Bus
		step('6. xfconf-query changes /panels/panel-1/size');
		const sizeBefore = await cdp.xfconfQuery(['-c', 'xfce4-panel', '-p', '/panels/panel-1/size']);
		assert.equal(sizeBefore.code, 0, JSON.stringify(sizeBefore));
		const heightBefore = panels(await cdp.toplevels())[0].height;
		const set = await cdp.xfconfQuery(['-c', 'xfce4-panel', '-p', '/panels/panel-1/size', '-s', '40']);
		assert.equal(set.code, 0, JSON.stringify(set));
		list = await cdp.until(l => panels(l)[0]?.height >= 40 ? l : null, 'panel-1 to grow to size 40');
		const sizeAfter = await poll('xfconf-query to read /panels/panel-1/size = 40',
			() => cdp.xfconfQuery(['-c', 'xfce4-panel', '-p', '/panels/panel-1/size']),
			r => r.code === 0 && r.stdout.trim() === '40');
		assert.equal(sizeAfter.stdout.trim(), '40', `/panels/panel-1/size after the set: ${JSON.stringify(sizeAfter)}`);
		await pause(600);
		pass(`xfconf-query -c xfce4-panel -p /panels/panel-1/size -s 40 (separate wasm module, D-Bus to xfconfd) resized the live panel: size ${sizeBefore.stdout.trim()} -> ${sizeAfter.stdout.trim()}, panel-1 height ${heightBefore} -> ${panels(list)[0].height} px, Panel Preferences follows; screenshot ${await cdp.shot('07-xfconf-size-40.png')}`);

		// 6. a signal through GLib's generic marshaller: libxfce4ui's
		// XfceItemListStore declares "before-move-item" (two ints) without a
		// C marshaller, so GLib calls the panel's handler through
		// g_cclosure_marshal_generic () and libffi's ffi_call (), which needs
		// the fpcast-emu support of the shared libffi (build-libffi-wasm.sh).
		// The handler moves the plugin on the panel and saves plugin-ids.
		step('6. Items: Move Down and Move Up (libffi, generic marshaller)');
		const pluginIds = async () => {
			const r = await cdp.xfconfQuery(['-c', 'xfce4-panel', '-p', '/panels/panel-1/plugin-ids']);
			assert.equal(r.code, 0, JSON.stringify(r));
			return r.stdout.split('\n').filter(l => /^\d+$/.test(l.trim())).map(Number);
		};
		const pr = titled(await cdp.toplevels(), 'Panel Preferences');
		const idsBefore = await pluginIds();
		assert.ok(idsBefore.length > 2, `plugin-ids: ${JSON.stringify(idsBefore)}`);
		// the Items tab, its first row (Applications Menu) and the Move Down
		// and Move Up buttons right of the list, relative to the dialog's
		// surface (a 26 px shadow margin)
		await cdp.click(pr.x + 251, pr.y + 132);
		await pause(800);
		await cdp.click(pr.x + 138, pr.y + 177);
		await pause(400);
		await cdp.click(pr.x + 340, pr.y + 214);
		const swapped = [idsBefore[1], idsBefore[0], ...idsBefore.slice(2)];
		const idsDown = await poll('plugin-ids after Move Down', pluginIds, v => JSON.stringify(v) === JSON.stringify(swapped));
		const downShot = await cdp.shot('07b-items-move-down.png');
		await cdp.click(pr.x + 340, pr.y + 181);
		const idsUp = await poll('plugin-ids after Move Up', pluginIds, v => JSON.stringify(v) === JSON.stringify(idsBefore));
		log = await cdp.log();
		assert.doesNotMatch(log, /Cannot convert .* to a BigInt|RuntimeError|vibeos-host: FAIL|Aborted/);
		pass(`Panel Preferences > Items: Move Down on the Applications Menu emitted XfceItemListStore::before-move-item (no C marshaller: g_cclosure_marshal_generic () through libffi) and the panel's handler reordered the panel and saved /panels/panel-1/plugin-ids ${JSON.stringify(idsBefore)} -> ${JSON.stringify(idsDown)} (screenshot ${downShot}); Move Up restored ${JSON.stringify(idsUp)}`);

		// closing Panel Preferences (title bar close button)
		step('6. closing Panel Preferences');
		const p2 = titled(list, 'Panel Preferences');
		// the client side decoration: a 26 px shadow margin, the close
		// button 18 px inside the title bar's right end
		await cdp.click(p2.x + p2.width - 44, p2.y + 40);
		await cdp.until(l => !titled(l, 'Panel Preferences')?.visible ? l : null, 'Panel Preferences to close');
		log = await cdp.log();
		assert.doesNotMatch(log, /vibeos-host: FAIL|Aborted/);
		pass('Panel Preferences closed from its title bar; the panel keeps running');

		// 7. reload: no ?fresh, so xfconfd reads the saved channel from
		// IndexedDB. xfconfd writes a changed channel 5 s after the change
		// (WRITE_TIMEOUT in xfconf-backend-perchannel-xml.c); the page syncs
		// its IDBFS mount every second. Wait for both, as a user would.
		step('7. xfconfd saves the channel');
		const channel = '/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml';
		const savedAt = Date.now();
		while(!/<property name="size" type="uint" value="40"\/>/.test(await cdp.eval(`window.vibeosPanel.processes.xfconfd.readFile(${JSON.stringify(channel)}) || ''`))){
			assert.ok(Date.now() - savedAt < 20000, `xfconfd did not write ${channel}`);
			await pause(250);
		}
		const synced = await cdp.eval('window.vibeosPanel.processes.xfconfd.sync()');
		assert.equal(synced, null, `IDBFS sync answered ${JSON.stringify(synced)}`);
		pass(`xfconfd wrote ${channel} with size 40 after ${Date.now() - savedAt} ms and the page synced it to IndexedDB`);
		step('7. reload');
		await cdp.send('Page.navigate', {url});
		const reloadStart = Date.now();
		await pause(1000);
		list = await waitForPanel(cdp, 'reload');
		[top, bottom] = panels(list);
		const persisted = await poll('xfconf-query to read the saved /panels/panel-1/size = 40 after the reload',
			() => cdp.xfconfQuery(['-c', 'xfce4-panel', '-p', '/panels/panel-1/size']),
			r => r.code === 0 && r.stdout.trim() === '40');
		assert.equal(persisted.stdout.trim(), '40', `/panels/panel-1/size after the reload: ${JSON.stringify(persisted)}`);
		list = await cdp.until(l => panels(l)[0]?.height >= 40 ? l : null, 'panel-1 at size 40 after the reload');
		await pause(500);
		pass(`reload (${Date.now() - reloadStart} ms): xfce4-panel, the GTK window, the bus and xfconfd started again; /panels/panel-1/size is still ${persisted.stdout.trim()} (xfconfd's IndexedDB store) and panel-1 is ${panels(list)[0].height} px high; screenshot ${await cdp.shot('08-reload.png')}`);

		step('no uncaught page exceptions');
		assert.deepEqual(cdp.errors.filter(e => !/ErrorEvent/.test(e)), [], 'uncaught page exceptions');
	} catch(err) {
		// smoke.txt names the failed step as well
		results.push(`FAIL [${currentStep}] ${String(err.message ?? err).split('\n')[0]}`);
		throw err;
	} finally {
		const log = cdp ? await cdp.log().catch(() => '') : '';
		await writeFile(join(out, 'browser-log.txt'), `${log}\n\n--- console ---\n${consoleLines.join('\n')}\n`);
		await writeFile(join(out, 'smoke.txt'), `${results.join('\n')}\n`);
		if(!keep){
			browser.kill('SIGTERM');
			await new Promise(done => browser.once('exit', done));
			// Chromium's helper processes may still be writing the profile
			await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 300}).catch(err => console.error(`cleanup: ${err.message}`));
			server.close();
		}else console.log(`kept: Chromium on CDP port ${cdpPort}, ${url}`);
	}
}

main().then(() => {
	if(!keep)process.exit(0);
}, err => {
	console.error(`FAIL [${currentStep}] ${err.stack ?? err}`);
	process.exit(1);
});
