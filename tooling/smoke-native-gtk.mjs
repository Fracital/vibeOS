// Real Chromium verification of the GTK (native) app: upstream GTK 3 and
// broadwayd on wasm32 inside a vibeOS window (src/dom/nativeGtk.ts). Opens the
// app from the applications menu, drives trusted CDP input into the GTK window
// inside the frame, resizes and closes the vibeOS window, and checks that the
// GTK client worker ended. Needs a staged runtime (tooling/stage-native.mjs),
// a dev server and a Chromium with CDP:
//
//   VIBEOS_TEST_URL=http://127.0.0.1:4354/ VIBEOS_CDP_PORT=9364 node tooling/smoke-native-gtk.mjs
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const cdpUrl = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const shots = join(dirname(dirname(fileURLToPath(import.meta.url))), '.parity/native-integration');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runtimeUrl = '/native/broadway/';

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
	send(method, params = {}, sessionId = undefined) {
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
	async eval(expression, contextId) {
		const reply = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true, ...(contextId ? {contextId} : {})});
		if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
		return reply.result.value;
	}
	async until(expression, label, timeout = 30000, context = () => undefined) {
		const deadline = Date.now() + timeout;
		let last;
		while(Date.now() < deadline){
			last = await this.eval(expression, context()).catch((error) => 'error: ' + error.message);
			if(last && !String(last).startsWith('error: '))return last;
			await pause(100);
		}
		throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)}`);
	}
	async click(x, y, clickCount = 1) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount});
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount});
	}
	async drag(from, to, steps = 8) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: from.x, y: from.y});
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1});
		for(let i = 1; i <= steps; i++){
			const x = from.x + (to.x - from.x) * i / steps;
			const y = from.y + (to.y - from.y) * i / steps;
			await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, button: 'left', buttons: 1});
		}
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1});
	}
	async type(text) {
		for(const ch of text){
			const code = ch >= 'a' && ch <= 'z' ? `Key${ch.toUpperCase()}` : '';
			const keyCode = ch.toUpperCase().charCodeAt(0);
			await this.send('Input.dispatchKeyEvent', {type: 'keyDown', key: ch, text: ch, code, windowsVirtualKeyCode: keyCode});
			await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key: ch, code, windowsVirtualKeyCode: keyCode});
		}
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
	}
}

const errors = [];
const contexts = new Map();
const workers = new Map();
let page;
let tab;
try {
	await mkdir(shots, {recursive: true});
	const created = await fetch(cdpUrl + '/json/new?about:blank', {method: 'PUT'});
	assert.ok(created.ok, 'Chrome CDP unavailable');
	page = await created.json();
	tab = await Session.connect(page.webSocketDebuggerUrl);
	tab.on((message) => {
		if(message.method === 'Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		if(message.method === 'Runtime.executionContextCreated')contexts.set(message.params.context.id, message.params.context);
		if(message.method === 'Runtime.executionContextDestroyed')contexts.delete(message.params.executionContextId);
		if(message.method === 'Runtime.executionContextsCleared')contexts.clear();
	});
	// dedicated workers (the GTK client and the pthreads it starts) attach as
	// flattened child sessions; a worker that ends detaches
	tab.on((message) => {
		if(message.method === 'Target.attachedToTarget'){
			const {sessionId, targetInfo} = message.params;
			if(targetInfo.type !== 'worker')return;
			if(targetInfo.url.includes(runtimeUrl))workers.set(sessionId, {url: targetInfo.url, alive: true});
			void tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
		}
		if(message.method === 'Target.detachedFromTarget' && workers.has(message.params.sessionId))workers.get(message.params.sessionId).alive = false;
	});
	await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
	await tab.send('Page.enable');
	await tab.send('Runtime.enable');
	await tab.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 1, mobile: false});
	await tab.send('Page.navigate', {url: origin});
	await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot');
	await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	assert.equal(await tab.eval('crossOriginIsolated'), true, 'vibeOS page must be cross-origin isolated');

	const manifest = await (await fetch(new URL(runtimeUrl + 'manifest.json', origin))).json();
	assert.equal(manifest.runtime, 'broadway-split', 'native runtime not staged: run node tooling/stage-native.mjs after the native build');
	console.log(`PASS staged native runtime served: ${manifest.files.length + 1} files listed with SHA-256 in ${runtimeUrl}manifest.json`);

	const openFromMenu = async () => {
		await tab.eval(`(() => {
			const menu = document.querySelector('.vo-application-menu');
			if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
			for(const label of ['Demos', 'GTK (native)']){
				const entry = [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
					.find(node => node.querySelector(':scope > .vo-menu-item > span')?.textContent === label);
				if(!entry)throw Error('menu entry missing: ' + label);
				entry.querySelector(':scope > .vo-menu-item').click();
			}
		})()`);
		return tab.until(`(() => {
			const win = [...document.querySelectorAll('.vo-window')].find(node => node.querySelector('.vo-native-gtk'));
			return win ? win.dataset.windowId : null;
		})()`, 'GTK (native) window');
	};
	const windowSelector = (id) => `document.querySelector('.vo-window[data-window-id="${id}"]')`;

	const started = Date.now();
	const windowId = await openFromMenu();
	const win = windowSelector(windowId);
	const state = await tab.until(`(() => { const s = ${win}?.querySelector('.vo-native-gtk')?.dataset.nativeState; return s === 'running' || s === 'missing' || s === 'error' ? s : null; })()`, 'native runtime start', 120000);
	assert.equal(state, 'running', 'GTK (native) did not start: ' + await tab.eval(`${win}?.querySelector('.vo-native-gtk-status')?.textContent`));
	const tree = await tab.send('Page.getFrameTree');
	const frameId = (tree.frameTree.childFrames ?? []).find((entry) => entry.frame.url.includes(runtimeUrl + 'split.html'))?.frame.id;
	assert.ok(frameId, 'Broadway frame not found in the frame tree');
	const frameContext = () => [...contexts.values()].find((entry) => entry.auxData?.frameId === frameId && entry.auxData?.isDefault)?.id;
	const inFrame = (expression, label, timeout) => tab.until(expression, label, timeout, frameContext);
	const isolation = await inFrame(`({isolated: crossOriginIsolated, sab: typeof SharedArrayBuffer === 'function', clients: window.vibeosClients?.size ?? 0, ready: (window.vibeosGtkLog || []).some(e => e.startsWith('vibeos-gtk[gtk]: ready Broadway'))})`, 'frame state');
	assert.deepEqual(isolation, {isolated: true, sab: true, clients: 1, ready: true}, 'Broadway frame isolation');
	const liveWorkers = [...workers.values()].filter((e) => e.alive);
	assert.ok(liveWorkers.some((e) => e.url.endsWith('gtk-client-worker.js')), 'GTK client worker target missing: ' + JSON.stringify([...workers.values()]));
	console.log(`PASS menu Demos > GTK (native) opened a vibeOS window; frame crossOriginIsolated with SharedArrayBuffer, broadwayd on the frame page, GTK client ready in a worker (${Date.now() - started} ms, ${liveWorkers.length} worker targets)`);

	// broadway.js draws each toplevel into an absolutely positioned canvas;
	// offsets below are relative to that canvas (CSD shadow included)
	const surface = async () => {
		const rects = await inFrame(`(() => {
			const all = [...document.querySelectorAll('canvas')].filter(e => getComputedStyle(e).display !== 'none').map(e => {
				const r = e.getBoundingClientRect();
				return {x: r.x, y: r.y, w: r.width, h: r.height};
			}).filter(e => e.w >= 200 && e.h >= 100);
			return all.length ? all : null;
		})()`, 'GTK surface');
		const frame = await tab.eval(`(() => { const r = ${win}.querySelector('.vo-native-gtk-frame').getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; })()`);
		assert.equal(rects.length, 1, 'one GTK toplevel expected');
		return {frame, canvas: rects[0], at: (dx, dy) => ({x: frame.x + rects[0].x + dx, y: frame.y + rects[0].y + dy})};
	};
	const log = (prefix) => `(window.vibeosGtkLog || []).filter(e => e.startsWith(${JSON.stringify(prefix)}))`;
	let view = await surface();
	await pause(300);
	await tab.shot('01-running.png');
	console.log(`PASS GTK toplevel rendered inside the vibeOS window: surface ${view.canvas.w}x${view.canvas.h} in a ${view.frame.w}x${view.frame.h} frame`);

	const entryAt = view.at(206, 114);
	await tab.click(entryAt.x, entryAt.y);
	await tab.type('vibe');
	await inFrame(`${log('vibeos-gtk[gtk]: entry ')}.pop() === 'vibeos-gtk[gtk]: entry "vibe"'`, 'typed text in GtkEntry');
	const focus = await tab.eval(`({active: ${win}.classList.contains('vo-active'), frameFocused: document.activeElement === ${win}.querySelector('.vo-native-gtk-frame')})`);
	assert.deepEqual(focus, {active: true, frameFocused: true}, 'vibeOS window focus while typing');
	const buttonAt = view.at(206, 155);
	await tab.click(buttonAt.x, buttonAt.y);
	await inFrame(`${log('vibeos-gtk[gtk]: clicked ')}.includes('vibeos-gtk[gtk]: clicked 1')`, 'GtkButton click');
	const keys = await inFrame(`${log('vibeos-gtk[gtk]: key ')}.length`, 'key count');
	await pause(300);
	await tab.shot('02-input.png');
	console.log(`PASS keyboard and pointer inside the vibeOS window: GtkEntry "vibe" from ${keys} GDK key presses, GtkButton clicked once, vibeOS window active with the frame focused`);

	// maximize the GTK toplevel with its CSD button, so it tracks the Broadway screen
	const maxAt = view.at(334, 40);
	await tab.click(maxAt.x, maxAt.y);
	const configured = (width) => `(() => {
		const l = ${log('vibeos-gtk[gtk]: configure ')};
		const m = l.length ? /configure (\\d+)x(\\d+)$/.exec(l[l.length - 1]) : null;
		return m && Math.abs(Number(m[1]) - ${width}) <= 4 ? {w: Number(m[1]), h: Number(m[2])} : null;
	})()`;
	const maxed = await inFrame(configured(view.frame.w), 'CSD maximize to the frame width', 15000);
	await pause(300);
	await tab.shot('03-maximized.png');

	// shrink the vibeOS window with its bottom-right resize handle (trusted input)
	const handle = await tab.eval(`(() => { const r = ${win}.querySelector('.vo-resize-bottom-right').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`);
	await tab.drag(handle, {x: handle.x - 140, y: handle.y - 90});
	const shrunkFrame = await tab.eval(`(() => { const r = ${win}.querySelector('.vo-native-gtk-frame').getBoundingClientRect(); return {w: r.width, h: r.height}; })()`);
	assert.ok(shrunkFrame.w <= view.frame.w - 100, `vibeOS window did not shrink: ${JSON.stringify(shrunkFrame)}`);
	const shrunk = await inFrame(configured(shrunkFrame.w), 'GTK toplevel follows the smaller Broadway screen', 15000);
	assert.ok(shrunk.h < maxed.h, 'GTK height did not follow the vibeOS window');
	await pause(300);
	await tab.shot('04-resized.png');
	console.log(`PASS resizing the vibeOS window resized the Broadway screen: frame ${view.frame.w}x${view.frame.h} -> ${shrunkFrame.w}x${shrunkFrame.h}, maximized GtkWindow ${maxed.w}x${maxed.h} -> ${shrunk.w}x${shrunk.h}`);

	// the GTK CSD close button ends the application (gtk_main_quit ()), the app
	// shows it, and Restart starts a new client in a new worker
	// broadwayd's own pthread workers belong to the frame page and stay
	const firstWorkers = [...workers.keys()].filter((id) => !workers.get(id).url.endsWith('/broadwayd.js'));
	const frameNow = await tab.eval(`(() => { const r = ${win}.querySelector('.vo-native-gtk-frame').getBoundingClientRect(); return {x: r.x, y: r.y}; })()`);
	await tab.click(frameNow.x + shrunk.w - 19, frameNow.y + 17);
	await tab.until(`${win}.querySelector('.vo-native-gtk').dataset.nativeState === 'exited'`, 'exited state after the GTK close button', 15000);
	assert.equal(await tab.eval(`${win}.querySelector('.vo-native-gtk-status button').hidden`), false, 'Restart button hidden');
	const exitedBy = Date.now() + 10000;
	while(Date.now() < exitedBy && firstWorkers.some((id) => workers.get(id).alive))await pause(100);
	const exitedAlive = firstWorkers.filter((id) => workers.get(id).alive).map((id) => workers.get(id).url);
	assert.deepEqual(exitedAlive, [], 'GTK client workers alive after the application exited');
	await tab.eval(`${win}.querySelector('.vo-native-gtk-status button').click()`);
	await tab.until(`${win}.querySelector('.vo-native-gtk').dataset.nativeState === 'running'`, 'running again after Restart', 60000);
	await inFrame(`(window.vibeosGtkLog || []).some(e => e.startsWith('vibeos-gtk[gtk]: ready Broadway')) && window.vibeosClients.size === 1`, 'restarted client ready');
	view = await surface();
	console.log(`PASS GTK close button: the client exited and its ${firstWorkers.length} worker targets ended (broadwayd stays), the window showed Restart, and Restart brought up a new GTK client`);

	const failures = await inFrame(`(window.vibeosGtkLog || []).filter(e => e.includes('FAIL') || /Gtk-CRITICAL|Gdk-CRITICAL|GLib-CRITICAL|GLib-GObject-CRITICAL/.test(e))`, 'host log', 5000);
	assert.deepEqual(failures, [], 'GTK host failures or criticals');

	// close the vibeOS window: the frame and every runtime worker must go away
	const before = [...workers.entries()].filter(([, e]) => e.alive).map(([id]) => id);
	assert.ok(before.length >= 1, 'no live runtime worker before close');
	await tab.eval(`${win}.querySelector('.vo-window-close').click()`);
	await tab.until(`!${win} && !document.querySelector('iframe[src*="${runtimeUrl}"]')`, 'window and frame removed', 10000);
	const deadline = Date.now() + 10000;
	while(Date.now() < deadline && before.some((id) => workers.get(id).alive))await pause(100);
	const leftover = before.filter((id) => workers.get(id).alive).map((id) => workers.get(id).url);
	assert.deepEqual(leftover, [], 'runtime workers still alive after close');
	await pause(300);
	await tab.shot('05-closed.png');
	console.log(`PASS closing the vibeOS window removed the frame and ended all ${before.length} runtime worker targets (GTK client worker and its pthreads)`);

	// a fresh clone has no runtime: the SPA fallback answers the manifest with HTML
	await tab.send('Fetch.enable', {patterns: [{urlPattern: `*${runtimeUrl}manifest.json*`}]});
	tab.on((message) => {
		if(message.method !== 'Fetch.requestPaused')return;
		void tab.send('Fetch.fulfillRequest', {
			requestId: message.params.requestId,
			responseCode: 200,
			responseHeaders: [{name: 'Content-Type', value: 'text/html'}],
			body: Buffer.from('<!doctype html><title>vibeOS</title>').toString('base64'),
		});
	});
	const missingId = await openFromMenu();
	const missing = windowSelector(missingId);
	const text = await tab.until(`${missing}?.querySelector('.vo-native-gtk')?.dataset.nativeState === 'missing' && ${missing}.querySelector('.vo-native-gtk-status').textContent`, 'missing runtime message');
	assert.match(text, /Native runtime not built/);
	assert.equal(await tab.eval(`${missing}.querySelectorAll('iframe').length`), 0, 'no frame without a runtime');
	await tab.shot('06-not-built.png');
	await tab.eval(`${missing}.querySelector('.vo-window-close').click()`);
	await tab.send('Fetch.disable');
	console.log('PASS without a staged runtime the app shows "Native runtime not built" and starts no frame');

	assert.deepEqual(errors, [], 'page errors');
	console.log('PASS no uncaught page errors');
} finally {
	try { tab?.socket.close(); } catch {}
	if(page)await fetch(cdpUrl + '/json/close/' + page.id).catch(() => {});
}
