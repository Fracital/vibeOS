// native panel boot smoke, in Chromium or Firefox at 1x or 2x.
// usage: VIBEOS_TEST_URL=http://127.0.0.1:4597/ VIBEOS_CDP_PORT=<private port>
//   [VIBEOS_PANEL_SCALE=1|2] [VIBEOS_PANEL_OUT=dir] node src/xfce/panel/smoke-native-panel.mjs
//   [--firefox] [--mode=on|off]
// --mode=on loads the page with native-panel=1 and expects the JS panel;
// --mode=off loads it with native-panel=0 and expects the wasm panel only.
// run through the browser slot; headed Firefox needs a private Xvfb.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {launchBrowser, openPage, pause} from '../../../tooling/cdp-browser.mjs';
import {focusFirefoxWindow} from '../../../tooling/firefox-x11-focus.mjs';

const firefox = process.argv.includes('--firefox');
const mode = (process.argv.find(a => a.startsWith('--mode=')) ?? '--mode=on').slice(7);
assert.ok(mode === 'on' || mode === 'off', 'mode is on or off');
const scale = Number(process.env.VIBEOS_PANEL_SCALE ?? 1);
assert.ok(scale === 1 || scale === 2, 'scale is 1 or 2');
const port = Number(process.env.VIBEOS_CDP_PORT);
assert.ok(port && port !== 9357, 'set a private VIBEOS_CDP_PORT');
const base = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4597/';
const engine = firefox ? 'firefox' : 'chromium';
const out = resolve(process.env.VIBEOS_PANEL_OUT ?? '.parity/panel-smoke');
const key = `${engine}-${scale}x-${mode}`;
await mkdir(out, {recursive: true});
if(firefox)assert.ok(process.env.DISPLAY && process.env.DISPLAY !== ':10', 'private Xvfb required for Firefox');

async function firefoxPage() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-panel-firefox-'));
	await writeFile(join(profile, 'user.js'), 'user_pref("gfx.webrender.software", true);\nuser_pref("layers.acceleration.disabled", true);\n');
	const child = spawn(process.env.VIBEOS_FIREFOX ?? '/usr/bin/firefox-esr', ['--no-remote', '--profile', profile, `--remote-debugging-port=${port}`, 'about:blank'], {stdio: 'ignore'});
	let socket;
	const close = async () => {
		socket?.close();
		if(child.exitCode === null){
			child.kill('SIGTERM');
			await Promise.race([new Promise(r => child.once('exit', r)), pause(3000)]);
			if(child.exitCode === null)child.kill('SIGKILL');
		}
		await rm(profile, {recursive: true, force: true});
	};
	for(let i = 0; i < 100; i++){
		socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
		const opened = await new Promise(r => {
			socket.addEventListener('open', () => r(true), {once: true});
			socket.addEventListener('error', () => r(false), {once: true});
		});
		if(opened)break;
		await pause(100);
	}
	assert.equal(socket.readyState, WebSocket.OPEN, 'Firefox BiDi socket');
	let id = 0;
	const pending = new Map();
	const errors = [];
	socket.addEventListener('message', ({data}) => {
		const msg = JSON.parse(data);
		if(msg.method === 'log.entryAdded' && msg.params.type === 'javascript' && msg.params.level === 'error')errors.push(msg.params.text);
		if(!pending.has(msg.id))return;
		const {resolve: done, reject, timer} = pending.get(msg.id);
		pending.delete(msg.id);
		clearTimeout(timer);
		if(msg.type === 'error')reject(Error(JSON.stringify(msg)));
		else done(msg.result);
	});
	const send = (method, params = {}) => new Promise((done, reject) => {
		const n = ++id;
		const timer = setTimeout(() => { pending.delete(n); reject(Error('BiDi timeout: ' + method)); }, 90000);
		pending.set(n, {resolve: done, reject, timer});
		socket.send(JSON.stringify({id: n, method, params}));
	});
	await send('session.new', {capabilities: {}});
	const context = (await send('browsingContext.getTree')).contexts[0].context;
	await focusFirefoxWindow(child.pid);
	await send('browsingContext.setViewport', {context, viewport: {width: 1280, height: 800}, devicePixelRatio: scale});
	await send('session.subscribe', {events: ['log.entryAdded']});
	const pointer = actions => send('input.performActions', {context, actions: [{type: 'pointer', id: 'pointer', parameters: {pointerType: 'mouse'}, actions}]});
	return {
		errors, close,
		async goto(url) { await send('browsingContext.navigate', {context, url, wait: 'none'}); await send('browsingContext.activate', {context}); },
		async eval(expression) {
			const r = await send('script.evaluate', {expression: `(async()=>JSON.stringify(await (${expression})))()`, target: {context}, awaitPromise: true});
			if(r.type === 'exception')throw Error(r.exceptionDetails.text);
			return JSON.parse(r.result.value ?? 'null');
		},
		async move(x, y) { await pointer([{type: 'pointerMove', x, y}]); },
		async click(x, y) { await pointer([{type: 'pointerMove', x, y}, {type: 'pointerDown', button: 0}, {type: 'pointerUp', button: 0}]); },
		async screenshot(file) { const {data} = await send('browsingContext.captureScreenshot', {context}); await writeFile(file, Buffer.from(data, 'base64')); },
	};
}

async function chromiumPage() {
	const browser = await launchBrowser(port, 'panel-smoke');
	const page = await openPage(browser.endpoint);
	await page.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: scale, mobile: false});
	await page.send('Emulation.setFocusEmulationEnabled', {enabled: true});
	return {
		...page,
		async move(x, y) { await page.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, button: 'none', buttons: 0}); },
		async click(x, y) {
			await page.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, button: 'none', buttons: 0});
			await page.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1});
			await page.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1});
		},
		async close() { await page.close(); await browser.close(); },
	};
}

const page = await (firefox ? firefoxPage() : chromiumPage());
const poll = async (label, fn, accept = Boolean, timeout = 8000) => {
	const end = Date.now() + timeout;
	let value;
	while(Date.now() < end){
		try { value = await fn(); if(accept(value))return value; } catch(error) { value = String(error); }
		await pause(250);
	}
	throw Error(label + ': ' + JSON.stringify(value));
};
const diagnostics = () => page.eval(`(async()=>{const s=document.querySelector('iframe.vo-native-session-frame')?.contentWindow?.vibeosSession;
	return {root:{...document.querySelector('#vibeos-root')?.dataset},processes:await s?.processes?.(),lines:s?.lines?.slice(-80)};})()`);
const jsPanels = () => page.eval(`[...document.querySelectorAll('[data-vgtk-shell-painted="panel"]')].filter(e=>e.getClientRects().length).map(e=>({rect:e.getBoundingClientRect().toJSON(),buttons:e.querySelectorAll('.g-button').length}))`);
const wasmPanels = () => page.eval(`[...document.querySelectorAll('canvas[data-gtk-shell="panel"]')].filter(c=>c.getClientRects().length).map(c=>({rect:c.getBoundingClientRect().toJSON()}))`);
const result = {key, mode, engine, scale, checks: []};
const pass = (name, detail) => { result.checks.push({name, detail}); console.log(`PASS ${name}: ${JSON.stringify(detail)}`); };
try {
	const url = new URL(base);
	// the JS panel is on by default; the wasm cells turn it off explicitly
	url.searchParams.set('native-panel', mode === 'on' ? '1' : '0');
	const started = Date.now();
	await page.goto(url.href);
	await poll('desktop boot', () => page.eval("document.querySelector('#vibeos-root')?.dataset.booted"), v => v === 'true', 180000);
	await page.eval("(()=>{document.querySelector('.vo-welcome .vo-welcome-button.vo-welcome-primary')?.click();return true})()");
	await poll('native shell', () => page.eval("document.querySelector('#vibeos-root')?.dataset.nativeShell"), v => v === 'native', 240000);
	pass('native shell', {ms: Date.now() - started});
	await page.move(640, 400);
	if(mode === 'on'){
		const panels = await poll('two JS panel docks', jsPanels, p => p.length === 2 && p.every(x => x.buttons > 0), 90000);
		pass('JS panels painted', panels);
		const canvases = await wasmPanels();
		assert.deepEqual(canvases, [], 'no wasm panel surface while native-panel=1');
		const procs = (await diagnostics()).processes;
		const panelProcs = (Array.isArray(procs) ? procs : []).filter(p => /xfce4-panel/.test(JSON.stringify(p)));
		result.panelProcesses = panelProcs;
		pass('no wasm panel surface', {panelProcesses: panelProcs});
		// the first frames after the dock paints can still be relayouting
		await pause(1600);
		const button = await page.eval(`(()=>{const e=document.elementFromPoint(40,13);return {tag:e?.tagName,classes:String(e?.className),text:e?.closest('.g-button')?.innerText}})()`);
		result.applicationsHit = button;
		await page.click(40, 13);
		const menus = () => page.eval(`[...document.querySelectorAll('.g-menu')].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible').map(e=>({rect:e.getBoundingClientRect().toJSON(),role:e.getAttribute('role'),items:e.querySelectorAll('.g-menuitem,[role=menuitem]').length}))`);
		const menu = await poll('Applications menu', menus, v => v.length > 0 && v[0].items > 3, 20000).catch(async error => {
			result.menuDom = await page.eval(`[...document.querySelectorAll('[class*=menu]')].slice(0,12).map(e=>({tag:e.tagName,classes:String(e.className),rect:e.getBoundingClientRect().toJSON(),vis:getComputedStyle(e).visibility}))`);
			await page.screenshot(join(out, key + '-menu-failure.png'));
			throw error;
		});
		pass('Applications menu opens on click', menu);
		await page.screenshot(join(out, key + '-menu.png'));
	} else {
		const canvases = await poll('two wasm panel surfaces', wasmPanels, p => p.length === 2, 90000);
		pass('wasm panels painted', canvases);
		assert.deepEqual(await jsPanels(), [], 'no JS panel without the flag');
		pass('no JS panel without the flag', {});
	}
	await page.screenshot(join(out, key + '-desktop.png'));
	const errors = (page.errors ?? []).filter(e => !/favicon/.test(String(e)));
	result.errors = errors;
	assert.deepEqual(errors.filter(e => /panel|vgtk|native/i.test(String(e))), [], 'panel related page errors');
	pass('no panel page errors', {errors: errors.length});
	result.ok = true;
} catch(error) {
	result.ok = false;
	result.error = String(error?.stack ?? error);
	result.diagnostic = await diagnostics().catch(e => String(e));
	result.pageErrors = page.errors;
	result.console = (page.console ?? []).slice(-80);
	result.workerLog = await page.eval(`(()=>{const s=document.querySelector('iframe.vo-native-session-frame')?.contentWindow?.vibeosSession;return (s?.logs?.()??s?.lines??[]).slice(-60)})()`).catch(e => String(e));
	console.error('FAIL', result.error);
	process.exitCode = 1;
} finally {
	await writeFile(join(out, key + '.json'), JSON.stringify(result, null, 2));
	await page.close();
}
