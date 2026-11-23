// Chromium smoke for upstream xfce4-notifyd running live in the browser
// (vibeOS). Serves .parity/notifyd-wasm/www with cross-origin isolation,
// launches its own headless Playwright Chromium with a scratch profile on
// CDP port 9427 (NOTIFYD_CDP_PORT overrides it), sends notifications with
// libnotify's notify-send from its own process and drives the popups and
// xfce4-notifyd-config with mouse and keyboard input.
//
// Checks read broadwayd's toplevel registry, the pixels broadway.js drew,
// the lines notify-send and notify-watch print, and xfconf-query.
// Screenshots go to .parity/notifyd-wasm/screenshots, the results to
// .parity/notifyd-wasm/smoke.txt. It never touches another browser.
//
// usage: node wasm/xfce/notifyd-wasm/smoke-notifyd.mjs [--keep] [--until=N]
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
const out = join(repo, '.parity/notifyd-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.NOTIFYD_CDP_PORT ?? 9427);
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
		return this.eval('window.vibeosNotifyd.kernel.events.map(e => ({...e}))');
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
		return join('.parity/notifyd-wasm/screenshots', name);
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
		return this.eval(`window.vibeosNotifyd.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n'), stderr: r.stderr.join('\\n')}))`);
	}
	async property(p) {
		const r = await this.xfconfQuery(['-c', 'xfce4-notifyd', '-p', p]);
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
export const fresh = (list, before) => list.filter(t => t.visible && !before.some(b => b.id === t.id));

async function waitForPage(cdp, label) {
	const end = Date.now() + 60000;
	let log = '';
	while(Date.now() < end){
		log = await cdp.log();
		if(/notifyd-page: FAIL|vibeos-host: FAIL/.test(log))break;
		if(/notifyd-page: started$/m.test(log))return log;
		await pause(200);
	}
	throw Error(`${label}: the page did not start\n${log.split('\n').slice(-30).join('\n')}`);
}

async function main() {
	assert.ok(existsSync(join(www, 'xfce4-notifyd.wasm')), 'build first: bash wasm/xfce/notifyd-wasm/build-notifyd-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	// a short path: Chromium's singleton socket path must fit in sockaddr_un
	const profile = `/tmp/vbnd-${process.pid}`;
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

// popup and dialog geometry, relative to the toplevel's position in
// broadwayd's registry (the dialog's CSD shadow included): upstream
// xfce4-notifyd-config at its default 745x689
const dlg = {
	appearance: [312, 108], theme: [539, 154], position: [539, 194],
	timeoutMinus: [590, 314], close: [674, 640],
};
const popups = list => list.filter(t => t.visible && t.app_id === 'xfce4-notifyd' && t.type_hint === 11);
const dialog = list => list.find(t => t.visible && t.title === 'Notifications' && t.app_id === 'xfce4-notifyd-config');
const clickAt = (cdp, w, [x, y]) => cdp.click(w.x + x, w.y + y);
const logText = cdp => cdp.eval('window.vibeosNotifyd.lines.join("\\n")');

// waits for a program's output line (from the page's log, after mark lines)
async function waitLine(cdp, re, label, mark = 0, timeout = 30000) {
	const text = await poll(label, async () => (await cdp.eval(`window.vibeosNotifyd.lines.slice(${mark}).join("\\n")`)), t => re.test(t), timeout);
	return text.match(re);
}
const mark = cdp => cdp.eval('window.vibeosNotifyd.lines.length');
const send = (cdp, args) => cdp.eval(`window.vibeosNotifyd.spawn(${JSON.stringify(['notify-send', ...args])})`);

// mean brightness (0 to 255) of what broadway.js drew for a popup, and the
// number of pixels that differ from its corner color (text and buttons)
async function look(cdp, id) {
	return cdp.eval(`(() => {
		const s = window.surfaces && window.surfaces[${id}];
		if(!s)return null;
		const c = s.canvas;
		const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
		const m = Math.floor(c.height / 2) * c.width * 4 + 8 * 4;
		let sum = 0, ink = 0;
		for(let i = 0; i < d.length; i += 4){
			sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
			if(Math.abs(d[i] - d[m]) + Math.abs(d[i + 1] - d[m + 1]) + Math.abs(d[i + 2] - d[m + 2]) > 90)ink++;
		}
		return {w: c.width, h: c.height, mean: Math.round(sum / (d.length / 4)), ink};
	})()`);
}

async function startPage(cdp, url, label) {
	const t = Date.now();
	await cdp.send('Page.navigate', {url});
	await waitForPage(cdp, label);
	const m = await waitLine(cdp, /notify-watch: server (.*)\n[^]*notify-watch: capabilities (\S+)/, 'notify-watch to see the server');
	return {server: m[1], caps: m[2], ms: Date.now() - t};
}

async function popupFor(cdp, before, label) {
	const list = await cdp.until(l => popups(l).find(p => !before.some(b => b.id === p.id)) ? l : null, label, 30000);
	const popup = popups(list).find(p => !before.some(b => b.id === p.id));
	const seen = await poll(`${label} drawn`, () => look(cdp, popup.id), v => v && v.ink > 200);
	return {popup, seen};
}

async function steps(cdp, url) {
	// 1. the daemon owns org.freedesktop.Notifications
	const first = await startPage(cdp, `${url}?fresh=1`, 'first start');
	assert.match(first.server, /^Xfce Notify Daemon Xfce 0\.9\.7 1\.2$/);
	assert.match(first.caps, /(^|,)actions(,|$)/);
	pass(`xfce4-notifyd owns org.freedesktop.Notifications on the session bus in ${first.ms} ms; notify-watch (its own process) got GetServerInformation "${first.server}" and GetCapabilities ${first.caps}`);
	if(until <= 1)return;

	// 2. a notification from notify-send shows as a popup and expires
	let m0 = await mark(cdp);
	let t0 = await cdp.eval('performance.now()');
	await send(cdp, ['--print-id', '-t', '3000', '-i', 'org.xfce.notification', 'Hello from vibeOS', 'A notification sent over D-Bus by notify-send']);
	const id1 = (await waitLine(cdp, /notify-send\[\d+\]: (\d+)/, 'notify-send --print-id', m0))[1];
	let {popup, seen} = await popupFor(cdp, [], 'the first popup');
	const shot1 = await cdp.shot('01-popup.png');
	assert.equal(popup.y < 100 && popup.x + popup.width > 1100, true, `top right: ${JSON.stringify(popup)}`);
	const sender1 = (await waitLine(cdp, /kernel: spawn notify-send pid (\d+)/, 'the notify-send pid', m0))[1];
	pass(`notify-send (pid ${sender1}) Notify () returned id ${id1}; xfce4-notifyd showed a popup on the Broadway display: toplevel ${popup.id} ${popup.width}x${popup.height} at ${popup.x},${popup.y} (top right of the 1200x800 display), type hint NOTIFICATION, ${seen.ink} ink pixels (${shot1})`);
	await waitLine(cdp, new RegExp(`notify-watch: closed ${id1} 1`), 'the popup to expire', m0, 15000);
	const expired = Math.round(await cdp.eval('performance.now()') - t0);
	await cdp.until(l => popups(l).length === 0 ? l : null, 'the popup to go away', 10000);
	pass(`notification ${id1} expired: NotificationClosed (${id1}, 1 = expired) seen by notify-watch ${expired} ms after notify-send started (-t 3000, fade out on); its toplevel is gone`);
	if(until <= 2)return;

	// 3. a notification that never expires is closed with a click
	m0 = await mark(cdp);
	await send(cdp, ['--print-id', '-t', '0', 'Click me', 'This one stays until it is closed']);
	const id2 = (await waitLine(cdp, /notify-send\[\d+\]: (\d+)/, 'notify-send --print-id', m0))[1];
	({popup} = await popupFor(cdp, [], 'the persistent popup'));
	await pause(4000);
	assert.equal(popups(await cdp.toplevels()).length, 1, 'a -t 0 notification is still shown after 4 s');
	const shot2 = await cdp.shot('02-persistent.png');
	await cdp.click(popup.x + 40, popup.y + 20);
	await waitLine(cdp, new RegExp(`notify-watch: closed ${id2} 2`), 'the click to close it', m0, 10000);
	await cdp.until(l => popups(l).length === 0 ? l : null, 'the closed popup to go away', 10000);
	pass(`notification ${id2} (-t 0) still shown after 4 s (${shot2}); a click on it closed it: NotificationClosed (${id2}, 2 = dismissed by the user), toplevel gone`);
	if(until <= 3)return;

	// 4. actions: a click on a button fires ActionInvoked back over D-Bus
	m0 = await mark(cdp);
	await send(cdp, ['--print-id', '-t', '0', '--action=yes=Yes please', '--action=no=No', '--wait', 'Question', 'Pick one']);
	const id3 = (await waitLine(cdp, /notify-send\[\d+\]: (\d+)/, 'notify-send --print-id', m0))[1];
	({popup} = await popupFor(cdp, [], 'the popup with actions'));
	const shot3 = await cdp.shot('03-actions.png');
	await cdp.click(popup.x + 56, popup.y + 67);
	// two processes print in their own order
	const watched = await waitLine(cdp, /notify-watch: action (\d+) (\S+)/, 'ActionInvoked at notify-watch', m0, 15000);
	const sender = (await waitLine(cdp, /kernel: spawn notify-send pid (\d+)/, 'the notify-send pid', m0))[1];
	const printed = await waitLine(cdp, new RegExp(`notify-send\\[${sender}\\]: (yes|no)\n`), 'notify-send to print the action', m0, 15000);
	await waitLine(cdp, new RegExp(`kernel: notify-send\\[${sender}\\] exited with status 0`), 'notify-send to exit', m0, 15000);
	const acted = [null, watched[1], watched[2], sender, printed[1]];
	assert.equal(acted[1], id3);
	assert.equal(acted[2], 'yes');
	assert.equal(acted[4], 'yes');
	await waitLine(cdp, new RegExp(`notify-watch: closed ${id3} 2`), 'the action to close it', m0, 10000);
	pass(`notification ${id3} with actions yes/no (${shot3}): a click on "Yes please" sent ActionInvoked (${id3}, "yes") to notify-watch and to notify-send --wait (pid ${acted[3]}), which printed "yes" and exited 0; then NotificationClosed (${id3}, 2)`);
	if(until <= 4)return;

	// 5. xfce4-notifyd-config: theme, position and timeout through the UI
	m0 = await mark(cdp);
	await cdp.eval("window.vibeosNotifyd.spawn(['xfce4-notifyd-config'])");
	let list = await cdp.until(l => dialog(l) ? l : null, 'the Notifications dialog', 60000);
	let dlgWin = dialog(list);
	await pause(1500);
	await cdp.shot('04-config.png');
	await clickAt(cdp, dlgWin, dlg.appearance);
	await pause(1000);
	const before = {
		theme: await cdp.property('/theme'),
		location: await cdp.property('/notify-location'),
		timeout: await cdp.property('/expire-timeout'),
	};
	// theme: a click gives the combo box the focus, and GtkComboBox's own
	// key bindings select the next row: Default -> Retro -> Smoke (the rows
	// are the themes in /usr/share/themes, sorted). The synthetic click
	// does not pop the menu up here (Enter does; docs/XFCE_NOTIFYD_WASM.md)
	await clickAt(cdp, dlgWin, dlg.theme);
	await pause(800);
	await cdp.key('Down');
	await pause(300);
	await cdp.key('Down');
	await poll('/theme to change', () => cdp.property('/theme'), v => v === 'Smoke');
	// position: one row down
	const posBefore = before.location;
	await clickAt(cdp, dlgWin, dlg.position);
	await pause(800);
	await cdp.key('Down');
	const location = await poll('/notify-location to change', () => cdp.property('/notify-location'), v => v !== posBefore && !/^exit/.test(v));
	// the theme change made xfce4-notifyd-config show its preview popups
	await cdp.until(l => popups(l).length === 0 ? l : null, 'the preview popups to expire', 30000);
	// timeout: the minus button of "Disappear after", 10 s down to 3 s
	for(let i = 0; i < 7; i++){
		await clickAt(cdp, dlgWin, dlg.timeoutMinus);
		await pause(150);
	}
	await poll('/expire-timeout to change', () => cdp.property('/expire-timeout'), v => v === '3');
	await pause(800);
	const shot5 = await cdp.shot('05-config-changed.png');
	const shown = v => /does not exist/.test(v) ? 'unset' : v;
	pass(`xfce4-notifyd-config (Appearance tab) changed the xfce4-notifyd channel through xfconfd: /theme ${shown(before.theme)} (Default) -> Smoke, /notify-location ${shown(before.location)} (top right) -> ${location}, /expire-timeout ${shown(before.timeout)} (10 s) -> 3 (${shot5})`);
	await clickAt(cdp, dlgWin, dlg.close);
	await cdp.until(l => dialog(l) ? null : l, 'the dialog to close', 15000);
	await waitLine(cdp, /kernel: xfce4-notifyd-config\[\d+\] exited with status 0/, 'xfce4-notifyd-config to exit', m0, 15000);
	if(until <= 5)return;

	// 6. the running daemon follows the settings
	const smoke = await themedPopup(cdp, 'the new settings', '06-smoke-theme.png');
	pass(`the running xfce4-notifyd applied them: a notification without -t is drawn with the Smoke theme (mean brightness ${smoke.look.mean}, the Default popup was ${seen.mean}) at ${smoke.popup.x},${smoke.popup.y} (${smoke.where}), and expired after ${smoke.expired} ms (expire timeout 3 s plus the fade out) (${smoke.shot})`);
	if(until <= 6)return;

	// 7. reload: the settings come back from xfconfd's IndexedDB
	const firstLog = await logText(cdp);
	const second = await startPage(cdp, url, 'reload');
	const after = {
		theme: await cdp.property('/theme'),
		location: await cdp.property('/notify-location'),
		timeout: await cdp.property('/expire-timeout'),
	};
	assert.deepEqual(after, {theme: 'Smoke', location, timeout: '3'});
	const again = await themedPopup(cdp, 'after reload', '07-after-reload.png');
	assert.equal(again.where, smoke.where);
	m0 = await mark(cdp);
	await cdp.eval("window.vibeosNotifyd.spawn(['xfce4-notifyd-config'])");
	list = await cdp.until(l => dialog(l) ? l : null, 'the Notifications dialog after reload', 60000);
	dlgWin = dialog(list);
	await pause(1500);
	await clickAt(cdp, dlgWin, dlg.appearance);
	await pause(1000);
	const shot8 = await cdp.shot('08-config-after-reload.png');
	await clickAt(cdp, dlgWin, dlg.close);
	await cdp.until(l => dialog(l) ? null : l, 'the dialog to close', 15000);
	pass(`after a reload (page up in ${second.ms} ms) xfconf-query reads /theme Smoke, /notify-location ${location}, /expire-timeout 3 from the restored channel; a new xfce4-notifyd draws with Smoke (mean ${again.look.mean}) at ${again.popup.x},${again.popup.y} (${again.where}) and expires after ${again.expired} ms (${again.shot}); xfce4-notifyd-config shows the same values (${shot8})`);
	if(until <= 7)return;

	// 8. the log
	const text = `${firstLog}\n${await logText(cdp)}`;
	const bad = text.split('\n').filter(l => /FAIL|CRITICAL|RuntimeError|signature mismatch|abort/i.test(l));
	assert.deepEqual(bad, []);
	const warnings = text.split('\n').filter(l => /WARNING|warning/.test(l));
	warnings.forEach(w => console.log(`INFO ${w}`));
	pass(`log of both page loads: no FAIL, CRITICAL, abort or RuntimeError in ${text.split('\n').length} lines (${warnings.length} GTK warning lines, listed in docs/XFCE_NOTIFYD_WASM.md)`);
}

// a notification with the expire timeout from the settings
async function themedPopup(cdp, label, shotName) {
	const m0 = await mark(cdp);
	const t0 = await cdp.eval('performance.now()');
	await send(cdp, ['--print-id', 'Settings applied', `A notification ${label}`]);
	const id = (await waitLine(cdp, /notify-send\[\d+\]: (\d+)/, 'notify-send --print-id', m0))[1];
	const {popup, seen: look} = await popupFor(cdp, [], `the popup ${label}`);
	const shot = await cdp.shot(shotName);
	await waitLine(cdp, new RegExp(`notify-watch: closed ${id} 1`), `the popup ${label} to expire`, m0, 20000);
	const expired = Math.round(await cdp.eval('performance.now()') - t0);
	const cx = popup.x + popup.width / 2;
	const cy = popup.y + popup.height / 2;
	const where = `${cy < 400 ? 'top' : 'bottom'} ${cx < 400 ? 'left' : cx > 800 ? 'right' : 'center'}`;
	assert.ok(look.mean < 120, `a dark (Smoke) popup: ${JSON.stringify(look)}`);
	return {popup, look, shot, expired, where};
}

if(import.meta.url === `file://${process.argv[1]}`)main();
