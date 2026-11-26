// Trusted Chromium input through real GTK surfaces and the system clipboard.
// Start a full vibeOS server on VIBEOS_TEST_URL before running this smoke.
import assert from 'node:assert/strict';
import { clipboardReleaseCases } from './smoke-clipboard-release.mjs';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4676/';
const port = process.env.VIBEOS_CLIPBOARD_CDP_PORT ?? '9676';
const chromium = process.env.VIBEOS_CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpUrl = `http://127.0.0.1:${port}`;
const shots = join(dirname(dirname(fileURLToPath(import.meta.url))), '.parity/clipboard');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const width = 1280;
const height = 800;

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
	// one keystroke as Chromium delivers it; MODS is a CDP modifier mask
	// (1 Alt, 2 Ctrl, 8 Shift)
	async key(key, mods = 0) {
		const named = {Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], F2: ['F2', 113], F10: ['F10', 121], Home: ['Home', 36], End: ['End', 35]}[key];
		const [code, keyCode, text] = named ?? [/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /[0-9]/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : '', key.toUpperCase().charCodeAt(0), key];
		const base = {key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: mods};
		const typed = text != null && !(mods & 3);
		await this.send('Input.dispatchKeyEvent', {type: typed ? 'keyDown' : 'rawKeyDown', ...base, ...(typed ? {text, unmodifiedText: text} : {})});
		await pause(30);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base});
		await pause(30);
	}
	async type(text) {
		for(const ch of text)await this.key(ch === '\n' ? 'Enter' : ch);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return '.parity/clipboard/' + name;
	}
}

const pass = (line) => console.log('PASS ' + line);
const errors = [];
let browser = null;
let profile = null;
let tab = null;

const startChromium = async () => {
	assert.notEqual(port, '9357', 'port 9357 is not this smoke\'s Chromium');
	try {
		await fetch(cdpUrl + '/json/version');
		throw Error(`something already listens on CDP port ${port}; this smoke starts its own Chromium`);
	} catch (error) {
		if(!String(error.message).includes('fetch failed'))throw error;
	}
	profile = mkdtempSync('/tmp/vbclip-');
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

// a run that is stopped still ends its Chromium and deletes its profile
for(const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']){
	process.once(signal, () => {
		console.error(`FAIL stopped by ${signal}`);
		void stopChromium().finally(() => process.exit(1));
	});
}

const frame = 'document.querySelector("iframe.vo-native-session-frame").contentWindow';
const appWindow = async (appId) => {
	const sel = '.vo-window[data-gtk-app="' + appId + '"]';
	await tab.until(`document.querySelector(${JSON.stringify(sel)})?.querySelector('canvas')?.width > 0`, appId, 60000);
	return tab.eval(`(() => {
		const w = document.querySelector(${JSON.stringify(sel)});
		const r = w.querySelector('.vo-gtk-holder').getBoundingClientRect();
		const t = w.querySelector('.vo-window-title').getBoundingClientRect();
		return {x: r.x, y: r.y, w: r.width, h: r.height, titleX: t.x + t.width/2, titleY: t.y + t.height/2};
	})()`);
};
const focus = async (id, x = 0.5, y = 0.5) => {
	const w = await appWindow(id);
	await tab.click(w.titleX, w.titleY);
	await pause(300);
	await tab.click(w.x + w.w*x, w.y + w.h*y);
	await pause(350);
	await tab.until(`document.activeElement?.closest('.vo-window')?.dataset.gtkApp === ${JSON.stringify(id)}`, 'focused ' + id, 5000);
	return w;
};
const systemRead = () => tab.eval('navigator.clipboard.readText()');
const systemWrite = (value) => tab.eval('navigator.clipboard.writeText(' + JSON.stringify(value) + ')');
const expectSystem = async (text, label) => {
	await tab.until(`navigator.clipboard.readText().then(text => text.includes(${JSON.stringify(text)}))`, label, 20000);
	pass(label);
};
const spawnApp = async (name) => {
	await tab.eval(`${frame}.vibeosSession.spawn([${JSON.stringify(name)}])`);
};
try {
	await mkdir(shots, {recursive: true});
	await startChromium();
	const created = await fetch(cdpUrl + '/json/new?about:blank', {method: 'PUT'});
	assert.ok(created.ok);
	tab = await Session.connect((await created.json()).webSocketDebuggerUrl);
	tab.on((message) => {
		if(message.method === 'Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
	});
	await tab.send('Page.enable');
	await tab.send('Runtime.enable');
	await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
	await tab.send('Browser.grantPermissions', {origin: new URL(origin).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']});
	await tab.send('Page.navigate', {url: origin});
	await tab.until('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")', 'native shell', 180000);
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await tab.eval(`(() => {
		const host = window.vibeosClipboardHost;
		window.clipboardSmokeEvents = [];
		const connect = host.connect;
		let peer = 0;
		host.connect = (send) => {
			const id = ++peer;
			const connection = connect((msg) => {
				window.clipboardSmokeEvents.push({id, direction: 'host', type: msg.type, target: msg.target});
				send(msg);
			});
			return {close: connection.close, receive(msg) {
				window.clipboardSmokeEvents.push({id, direction: 'client', type: msg.type, target: msg.target});
				connection.receive(msg);
			}};
		};
	})()`);
	await spawnApp('mousepad');
	await focus('native-mousepad');
	await tab.type('clipboardfrommousepad');
	await tab.key('a', 2);
	await tab.key('c', 2);
	await expectSystem('clipboardfrommousepad', 'Mousepad Ctrl+C writes system clipboard');
	await spawnApp('xfce4-terminal');
	await focus('native-terminal');
	await tab.key('v', 10);
	await pause(900);
	await systemWrite('clipboard-probe-before-terminal-readback');
	await tab.key('a', 10);
	await tab.key('c', 10);
	await expectSystem('clipboardfrommousepad', 'Mousepad selection reaches terminal and terminal Ctrl+Shift+C');
	// Replace the command line without executing the test text.
	await tab.key('u', 2);
	await tab.type('echo clipboardfromterminal');
	await tab.key('Enter');
	await pause(500);
	await tab.key('a', 10);
	await tab.key('c', 10);
	await expectSystem('clipboardfromterminal', 'terminal writes its own selected output to the system clipboard');
	const terminalText = await systemRead();
	// The terminal can cover Mousepad's titlebar. Minimize the foreground
	// window before directing trusted input to the older editor.
	const minimize = await tab.eval(`(() => {
		const r = document.querySelector('.vo-window[data-gtk-app="native-terminal"] .vo-window-minimize').getBoundingClientRect();
		return {x: r.x + r.width/2, y: r.y + r.height/2};
	})()`);
	await tab.click(minimize.x, minimize.y);
	await pause(400);
	await focus('native-mousepad');
	await tab.key('a', 2);
	await tab.key('v', 2);
	await pause(600);
	await tab.key('a', 2);
	await systemWrite('clipboard-probe-before-readback');
	await tab.key('c', 2);
	await expectSystem('clipboardfromterminal', 'terminal selection pasted into Mousepad');
	assert.ok((await systemRead()).includes(terminalText.trim()), 'terminal selection survives the paste');
	await systemWrite('clipboardfrombrowser');
	await tab.key('a', 2);
	await tab.key('v', 2);
	await pause(800);
	await tab.key('a', 2);
	await systemWrite('clipboard-probe-before-readback');
	await tab.key('c', 2);
	await expectSystem('clipboardfrombrowser', 'browser clipboard pasted into a GTK text view');
	const events = await tab.eval('window.clipboardSmokeEvents');
	assert.ok(events.some((e) => e.type === 'selection-request' && e.direction === 'host'), 'GTK received a remote selection request');
	assert.ok(events.some((e) => e.type === 'selection-reply' && e.direction === 'client'), 'GTK answered the remote request');
	assert.ok(events.some((e) => e.type === 'selection-convert' && e.direction === 'client'), 'GTK requested selection conversion');
	pass('actual process selection protocol observed');
	await clipboardReleaseCases({tab, frame, focus, appWindow, systemWrite, pass, pause});
	assert.deepEqual(errors, []);
} catch (error) {
	console.error('FAIL', error.stack || error);
	if(tab) {
		try { console.error('clipboard events', await tab.eval('window.clipboardSmokeEvents')); } catch {}
		try { console.error('system clipboard', await systemRead()); } catch {}
		try { await tab.shot('failure.png'); } catch {}
	}
	process.exitCode = 1;
} finally {
	await stopChromium();
	if(errors.length)console.error('uncaught errors:', errors);
}
