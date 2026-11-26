// Trusted Firefox BiDi keyboard and pointer input, on a private Xvfb display.
// Run under xvfb-run -a. The isolated profile enables Firefox's clipboard
// testing permission; keyboard paste still uses real DOM paste events.
import assert from 'node:assert/strict';
import { clipboardReleaseCases } from './smoke-clipboard-release.mjs';
import { spawn } from 'node:child_process';
import {focusFirefoxWindow, focusFirefoxContent} from './firefox-x11-focus.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4676/';
const port = process.env.VIBEOS_CLIPBOARD_BIDI_PORT ?? '9677';
assert.notEqual(port, '9357');
assert.ok(process.env.DISPLAY, 'use xvfb-run -a, not headless Firefox');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pass = (text) => console.log('PASS ' + text);
const shots = '.parity/clipboard';
const profile = mkdtempSync('/tmp/vbclip-ff-');
writeFileSync(join(profile, 'user.js'), [
	'user_pref("browser.shell.checkDefaultBrowser", false);',
	'user_pref("dom.events.testing.asyncClipboard", true);',
	'user_pref("browser.startup.homepage_override.mstone", "ignore");',
].join('\n'));
const ff = spawn('firefox', ['--no-remote', '--profile', profile, '--remote-debugging-port', port, 'about:blank'], {stdio: 'ignore'});
let socket, context, next = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
	const id = ++next;
	const timer = setTimeout(() => { pending.delete(id); reject(Error('BiDi timeout: ' + method)); }, 60000);
	pending.set(id, {resolve, reject, timer});
	socket.send(JSON.stringify({id, method, params}));
});
const tab = {
	async eval(expression) {
		const result = await send('script.evaluate', {expression: '(async () => JSON.stringify(await (' + expression + ')))()', target: {context}, awaitPromise: true, resultOwnership: 'none'});
		if (result.type === 'exception') throw Error(result.exceptionDetails?.text);
		return result.result.value === undefined ? undefined : JSON.parse(result.result.value);
	},
	async until(expression, label, timeout = 30000) {
		const deadline = Date.now() + timeout;
		let last;
		while (Date.now() < deadline) {
			last = await this.eval(expression).catch((e) => 'error: ' + e.message);
			if (last && !String(last).startsWith('error: ')) return last;
			await pause(150);
		}
		throw Error('Timeout waiting for ' + label + ': ' + JSON.stringify(last));
	},
	async click(x, y) {
		await send('input.performActions', {context, actions: [{type: 'pointer', id: 'mouse', parameters: {pointerType: 'mouse'}, actions: [
			{type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport'},
			{type: 'pointerDown', button: 0}, {type: 'pause', duration: 80}, {type: 'pointerUp', button: 0},
		]}]});
	},
	async key(key, mods = 0) {
		const value = {Enter: '\uE007', Escape: '\uE00C'}[key] ?? key;
		const modifiers = [];
		if (mods & 2) modifiers.push('\uE009');
		if (mods & 8) modifiers.push('\uE008');
		await send('input.performActions', {context, actions: [{type: 'key', id: 'keys', actions: [
			...modifiers.map((value) => ({type: 'keyDown', value})), {type: 'keyDown', value},
			{type: 'pause', duration: 50}, {type: 'keyUp', value},
			...modifiers.reverse().map((value) => ({type: 'keyUp', value})),
		]}]});
		await pause(50);
	},
	async type(text) { for (const ch of text) await this.key(ch === '\n' ? 'Enter' : ch); },
	async shot(name) {
		const {data} = await send('browsingContext.captureScreenshot', {context});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
	},
};
let stopped = false;
async function stop() {
	if (stopped) return;
	stopped = true;
	socket?.close();
	if (ff.exitCode === null) {
		const done = new Promise((resolve) => ff.once('exit', resolve));
		ff.kill('SIGTERM');
		const timer = setTimeout(() => ff.kill('SIGKILL'), 5000);
		await done;
		clearTimeout(timer);
	}
	rmSync(profile, {recursive: true, force: true});
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => void stop().finally(() => process.exit(1)));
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
	for (let i = 0; i < 100 && !socket; i++) {
		try {
			const candidate = new WebSocket('ws://127.0.0.1:' + port + '/session');
			await new Promise((resolve, reject) => { candidate.onopen = resolve; candidate.onerror = reject; });
			socket = candidate;
		} catch { await pause(300); }
	}
	assert.ok(socket, 'Firefox BiDi unavailable');
	socket.onmessage = ({data}) => {
		const m = JSON.parse(data);
		const p = pending.get(m.id);
		if (!p) return;
		clearTimeout(p.timer);
		pending.delete(m.id);
		if (m.type === 'error') p.reject(Error(m.message));
		else p.resolve(m.result);
	};
	await send('session.new', {capabilities: {}});
	const {contexts} = await send('browsingContext.getTree');
	context = contexts[0].context;
	await focusFirefoxWindow(ff.pid);
	await send('browsingContext.setViewport', {context, viewport: {width: 1280, height: 800}});
	await send('browsingContext.navigate', {context, url: origin, wait: 'complete'});
	await send('browsingContext.activate', {context});
	await tab.until('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")', 'native shell', 180000);
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await focusFirefoxContent(expression => tab.eval(expression));
	assert.equal(await tab.eval('document.hasFocus()'), true, 'browser content has real keyboard focus');
	await tab.eval(`(() => {
		const host = window.vibeosClipboardHost;
		window.clipboardSmokeWrites = [];
		window.clipboardSmokeKeys = [];
		document.addEventListener('keydown',e=>{if(e.ctrlKey)window.clipboardSmokeKeys.push({key:e.key,code:e.code,which:e.which,keyCode:e.keyCode,trusted:e.isTrusted,app:e.target.closest?.('.vo-window')?.dataset.gtkApp});},true);
		const write = navigator.clipboard.write.bind(navigator.clipboard);
		navigator.clipboard.write = async items => {
			const entry = {types:items.map(item=>item.types),active:navigator.userActivation?.isActive,focus:document.hasFocus()};
			window.clipboardSmokeWrites.push(entry);
			try { await write(items); entry.ok=true; } catch(e) { entry.error=String(e); throw e; }
		};
		window.clipboardSmokeEvents = [];
		const connect = host.connect;
		let peer = 0;
		host.connect = (send) => {
			const id = ++peer;
			const connection = connect((msg) => {
				window.clipboardSmokeEvents.push({id, direction: 'host', type: msg.type, target: msg.target, selection: msg.selection, atoms: msg.data?.atoms, length: msg.data?.bytes?.length});
				send(msg);
			});
			return {close: connection.close, receive(msg) {
				window.clipboardSmokeEvents.push({id, direction: 'client', type: msg.type, target: msg.target, selection: msg.selection, atoms: msg.data?.atoms, length: msg.data?.bytes?.length});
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
	await clipboardReleaseCases({tab, frame, focus, appWindow, systemWrite, pass, pause, directFileClick: true});

} catch (error) {
	console.error('FAIL', error.stack || error);
	if (context) {
		try { console.error('clipboard events', JSON.stringify(await tab.eval('window.clipboardSmokeEvents?.slice(-50)'))); } catch {}
		try { console.error('system clipboard', await systemRead()); } catch {}
		try { console.error('clipboard writes', JSON.stringify(await tab.eval('window.clipboardSmokeWrites'))); } catch {}
		try { console.error('key input', JSON.stringify(await tab.eval('window.clipboardSmokeKeys?.slice(-15)'))); } catch {}
		try { console.error('native log', JSON.stringify(await tab.eval(frame+'.vibeosGtkLog?.slice(-35)'))); } catch {}
		try { await tab.shot('firefox-failure.png'); } catch {}
	}
	process.exitCode = 1;
} finally {
	await stop();
}
