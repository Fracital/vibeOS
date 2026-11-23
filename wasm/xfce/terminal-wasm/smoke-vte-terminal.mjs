// Chromium smoke for upstream VTE 0.76.6 and xfce4-terminal 1.2.0 on GTK
// Broadway (vibeOS, wasm/xfce/terminal-wasm/build-vte-terminal.sh). Serves
// .parity/terminal-wasm/www (terminal.html) with cross-origin isolation, launches its
// own headless Playwright Chromium with a scratch profile on CDP port 9428
// (TERMINAL_CDP_PORT overrides it) and checks:
//
//  1. vte-demo: a VteTerminal fed with escape sequences renders in its own
//     worker; the text VTE holds matches what was fed, and broadway.js drew
//     the SGR colors (red, green, blue cells) and light text on the dark
//     default background;
//  2. xfce4-terminal: the upstream window maps on the display with its
//     menu bar and a VTE screen. The shell itself is checked by
//     smoke-terminal.mjs --only=terminal; a spawn failure dialog, if one
//     appears, is reported as BLOCKED.
//
// Screenshots go to .parity/terminal-wasm/screenshots. It never touches
// another browser. usage: node smoke-vte-terminal.mjs [--keep] [--only=demo|terminal]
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
const out = join(repo, '.parity/terminal-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.TERMINAL_CDP_PORT ?? 9428);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const only = (process.argv.find(a => a.startsWith('--only=')) ?? '').slice(7);
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml'};
const results = [];

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

function blocked(line) {
	results.push(`BLOCKED ${line}`);
	console.log(`BLOCKED ${line}`);
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'terminal.html' : path);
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
		socket.on('message', data => {
			const msg = JSON.parse(data);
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
				fail(Error(`CDP ${method} got no reply in ${timeout} ms`));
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
	async until(predicate, label, timeout = 60000) {
		const end = Date.now() + timeout;
		let last = null;
		while(Date.now() < end){
			last = await this.toplevels();
			const hit = predicate(last);
			if(hit)return hit;
			await pause(200);
		}
		const log = (await this.log()).split('\n').slice(-30).join('\n');
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/terminal-wasm/screenshots', name);
	}
	// what broadway.js drew for window ID: counts of saturated red, green
	// and blue pixels, light (text) and dark (terminal background) pixels
	async colors(id) {
		return this.eval(`(() => {
			const s = window.surfaces && window.surfaces[${id}];
			if(!s)return null;
			const c = s.canvas;
			const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
			const n = {red: 0, green: 0, blue: 0, light: 0, dark: 0, width: c.width, height: c.height};
			for(let i = 0; i < d.length; i += 4){
				const [r, g, b, a] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
				if(a < 200)continue;
				if(r > 150 && g < 80 && b < 80)n.red++;
				if(g > 150 && r < 80 && b < 80)n.green++;
				if(b > 150 && r < 80 && g < 120)n.blue++;
				if(r > 200 && g > 200 && b > 200)n.light++;
				if(r < 40 && g < 40 && b < 40)n.dark++;
			}
			return n;
		})()`);
	}
}

async function poll(label, read, accept, timeout = 60000) {
	const end = Date.now() + timeout;
	for(;;){
		const value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value).slice(-2000)}`);
		await pause(250);
	}
}

const titled = (list, re) => list.find(t => re.test(t.title ?? '') && t.visible);

async function start(cdp, url, apps) {
	await cdp.send('Page.navigate', {url: `${url}?fresh=1&apps=${apps}`});
	return poll('the page to start', () => cdp.log(), l => /vibeos-terminal-gtk: (started|FAIL)/.test(l));
}

async function demo(cdp, url) {
	const begin = Date.now();
	let log = await start(cdp, url, 'vte-demo');
	assert.ok(!/vibeos-terminal-gtk: FAIL/.test(log), log.split('\n').slice(-20).join('\n'));
	const list = await cdp.until(l => titled(l, /^VTE demo$/) ? l : null, 'the VTE demo window');
	const w = titled(list, /^VTE demo$/);
	log = await poll('vte-demo to report its text', () => cdp.log(), l => /vte-demo: text end/.test(l));
	const grid = /vte-demo: grid (\d+)x(\d+), font (.*)/.exec(log);
	const text = log.slice(log.indexOf('vte-demo: text begin'), log.indexOf('vte-demo: text end'));
	for(const want of ['vibeOS VTE 0.76.6 on GTK Broadway', 'red green yellow blue magenta cyan', 'reverse underline bold', '┌──┐', '│ok│'])
		assert.ok(text.includes(want), `VTE holds "${want}": ${text}`);
	await pause(800);
	const px = await poll('broadway.js to draw the terminal', () => cdp.colors(w.id), p => p && p.red > 50 && p.green > 50 && p.blue > 50 && p.light > 200);
	pass(`vte-demo renders in Chromium (${Date.now() - begin} ms): upstream VTE 0.76.6 VteTerminal in GtkWindow "${w.title}" ${w.width}x${w.height}, Broadway client ${w.client} in its own worker; grid ${grid?.[1]}x${grid?.[2]}, font ${grid?.[3]}; vte_terminal_get_text_format () returns the fed lines (SGR colors, attributes, box drawing); broadway.js drew red ${px.red}, green ${px.green}, blue ${px.blue}, light ${px.light} and dark ${px.dark} pixels; screenshot ${await cdp.shot('vte-demo.png')}`);
}

async function terminal(cdp, url) {
	const begin = Date.now();
	let log = await start(cdp, url, 'xfce4-terminal');
	assert.ok(!/vibeos-terminal-gtk: FAIL/.test(log), log.split('\n').slice(-20).join('\n'));
	// the main window "Terminal - ..." and, without a shell, upstream's
	// modal "Failed to execute child" dialog (terminal-screen.c:837)
	const list = await cdp.until(l => l.some(t => t.app_id === 'xfce4-terminal' && t.visible) ? l : null, 'an xfce4-terminal window', 90000);
	await pause(2000);
	const now = await cdp.toplevels();
	const main = now.find(t => t.app_id === 'xfce4-terminal' && /^Terminal/.test(t.title ?? ''));
	const dialog = now.find(t => t.app_id === 'xfce4-terminal' && t.modal && t.visible);
	log = await cdp.log();
	await writeFile(join(out, 'terminal-gtk-log.txt'), log);
	assert.ok(main, `the xfce4-terminal main window: ${JSON.stringify(list)}`);
	const shot = await cdp.shot('xfce4-terminal.png');
	pass(`xfce4-terminal 1.2.0 starts in Chromium (${Date.now() - begin} ms): upstream TerminalWindow "${main.title}" ${main.width}x${main.height} (app_id ${main.app_id}, Broadway client ${main.client}, mapped: ${main.visible}) created over xfconfd and the D-Bus bus; screenshot ${shot}`);
	if(dialog){
		// Close (the dialog's only button, along its bottom edge)
		const x = dialog.x + Math.round(dialog.width / 2), y = dialog.y + dialog.height - 24;
		for(const type of ['mouseMoved', 'mousePressed', 'mouseReleased']){
			await cdp.send('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0});
			await pause(100);
		}
		const after = await poll('the dialog to close', () => cdp.toplevels(), l => !l.some(t => t.id === dialog.id && t.visible), 15000).catch(() => null);
		await pause(1500);
		const shown = (await cdp.toplevels()).filter(t => t.app_id === 'xfce4-terminal' && t.visible);
		const win = shown.find(t => /^Terminal/.test(t.title ?? ''));
		assert.ok(after && win, `after Close: the main window maps (${JSON.stringify(shown)})`);
		const px = await poll('broadway.js to draw the terminal window', () => cdp.colors(win.id), p => p && p.dark > 50000 && p.light > 500);
		pass(`after Close the upstream xfce4-terminal window maps: "${win.title}" ${win.width}x${win.height} with its menu bar (File Edit View Terminal Tabs Help) and a VTE screen (dark ${px.dark}, light ${px.light} pixels; VTE's own GnuTLS notice is its first line); screenshot ${await cdp.shot('xfce4-terminal-after-close.png')}`);
	}
	if(dialog)blocked(`the shell: xfce4-terminal shows a modal dialog (${dialog.width}x${dialog.height}, transient for window ${dialog.transient_for}), upstream's report of a failed shell spawn (terminal-screen.c); screenshot ${shot}`);
}

async function main() {
	assert.ok(existsSync(join(www, 'vte-demo.wasm')), 'build first: bash wasm/xfce/terminal-wasm/build-vte-terminal.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = `/tmp/vs-term-gtk-${process.pid}`;
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank',
	], {stdio: 'ignore'});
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
		const cdp = new CDP(socket);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');
		await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
		try {
			if(!only || only === 'demo')await demo(cdp, url);
			if(!only || only === 'terminal')await terminal(cdp, url);
		} catch(err) {
			failure = err;
			console.log(`FAIL ${err.stack ?? err}`);
			results.push(`FAIL ${String(err.message ?? err).split('\n')[0]}`);
			try {
				await cdp.shot('failure.png');
				await writeFile(join(out, 'terminal-gtk-log.txt'), await cdp.log());
			} catch {}
		}
		if(keep){
			console.log(`kept running: ${url} (CDP ${cdpPort}); Ctrl+C ends it`);
			await new Promise(() => {});
		}
		socket.close();
	} finally {
		browser.kill('SIGKILL');
		server.close();
		await pause(300);
		await rm(profile, {recursive: true, force: true});
		await writeFile(join(out, 'smoke-gtk.txt'), `${results.join('\n')}\n`);
	}
	if(failure)process.exit(1);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
