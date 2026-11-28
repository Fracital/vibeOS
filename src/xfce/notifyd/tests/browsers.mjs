// Browser drivers for the notifyd session tests: headless Chromium over CDP
// and headed Firefox over WebDriver BiDi. Firefox runs on a private Xvfb
// (xvfb-run), never DISPLAY :10, because Broadway input needs a focused
// window and headless Firefox drops synthetic pointer focus.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as netServer } from 'node:net';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';

export { pause };

// a run stopped by timeout or ^C still closes its browsers and deletes their
// profiles: finally blocks do not run on a signal
const live = new Set();
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
	process.on(signal, async () => {
		if (stopping) return;
		stopping = true;
		await Promise.allSettled([...live].map(close => close()));
		process.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGHUP' ? 1 : 15));
	});
}
function track(browser) {
	const close = browser.close;
	let done;
	browser.close = () => (done ??= (async () => { live.delete(browser.close); await close(); })());
	live.add(browser.close);
	return browser;
}

// a free local port that is not one of the reserved shared ports
export async function freePort() {
	const s = netServer();
	await new Promise(resolve => s.listen(0, '127.0.0.1', resolve));
	const p = s.address().port;
	await new Promise(resolve => s.close(resolve));
	if (p === 9357 || p === 4321) return freePort();
	return p;
}

export async function chromium(debugPort, dpr) {
	const browser = await launchBrowser(debugPort, 'notifyd-diff');
	let page;
	try { page = await openPage(browser.endpoint, { width: 1024, height: 768 }); }
	catch (error) { await browser.close(); throw error; }
	page.scale = scale => page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: scale, mobile: false });
	page.move = (x, y) => page.mouse('mouseMoved', x, y, 'none', 0);
	page.focus = async () => {};
	await page.scale(dpr);
	return track({ engine: 'chromium', version: browser.version, page, close: async () => { try { await page.close(); } finally { await browser.close(); } } });
}

export async function firefox(debugPort, dpr, scratch) {
	const profile = await mkdtemp(join(scratch, 'firefox-'));
	const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', ['--no-remote', '--profile', profile, '--remote-debugging-port', String(debugPort), 'about:blank'], { stdio: 'ignore' });
	let socket;
	const cleanup = async () => {
		socket?.close();
		if (child.exitCode === null && child.signalCode === null) {
			const done = new Promise(resolve => child.once('exit', resolve));
			child.kill('SIGTERM');
			await Promise.race([done, pause(2000)]);
			if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await done; }
		}
		await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	};
	try {
		for (let i = 0; i < 150; i++) {
			try {
				const ws = new WebSocket('ws://127.0.0.1:' + debugPort + '/session');
				await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
				socket = ws; break;
			} catch { await pause(150); }
		}
		assert.ok(socket, 'Firefox BiDi connection');
		let id = 0;
		const pending = new Map();
		socket.addEventListener('message', ({ data }) => {
			const m = JSON.parse(data), p = pending.get(m.id);
			if (!p) return;
			pending.delete(m.id); clearTimeout(p.timer);
			if (m.type === 'error') p.reject(Error(JSON.stringify(m)));
			else p.resolve(m.result);
		});
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const n = ++id;
			pending.set(n, { resolve, reject, timer: setTimeout(() => { pending.delete(n); reject(Error('BiDi timeout ' + method)); }, 120000) });
			socket.send(JSON.stringify({ id: n, method, params }));
		});
		const session = await send('session.new', { capabilities: { alwaysMatch: {} } });
		const { contexts } = await send('browsingContext.getTree');
		const context = contexts[0].context;
		await send('browsingContext.activate', { context });
		let windowId;
		for (let i = 0; i < 50 && !windowId; i++) {
			try { windowId = execFileSync('xdotool', ['search', '--onlyvisible', '--pid', String(child.pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0]; } catch {}
			if (!windowId) await pause(200);
		}
		assert.ok(windowId, 'headed Firefox window on private Xvfb');
		execFileSync('xdotool', ['windowfocus', '--sync', windowId]);
		const pointer = actions => send('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
		const page = {
			async eval(expression) {
				const r = await send('script.evaluate', { expression: '(async()=>JSON.stringify(await (' + expression + ')))()', target: { context }, awaitPromise: true });
				if (r.type === 'exception') throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type === 'undefined' || r.result.value === undefined ? undefined : JSON.parse(r.result.value);
			},
			async goto(url) { await send('browsingContext.navigate', { context, url, wait: 'interactive' }); await send('browsingContext.activate', { context }); },
			async scale(scale) { await send('browsingContext.setViewport', { context, viewport: { width: 1024, height: 768 }, devicePixelRatio: scale }); },
			async click(x, y) { await pointer([{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]); },
			async move(x, y) { await pointer([{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0 }]); },
			async screenshot() { const { data } = await send('browsingContext.captureScreenshot', { context, origin: 'viewport' }); return Buffer.from(data, 'base64'); },
			// a real X11 click so the page has keyboard and pointer focus
			async focus() {
				const { x, y } = await page.eval('({x:Math.round(window.mozInnerScreenX+innerWidth-30),y:Math.round(window.mozInnerScreenY+innerHeight/2)})');
				execFileSync('xdotool', ['mousemove', '--sync', String(x), String(y), 'click', '1']);
				await pause(250);
				if (await page.eval('innerWidth!==1024||innerHeight!==768||devicePixelRatio!==' + dpr)) await page.scale(dpr);
			},
		};
		await page.scale(dpr);
		return track({ engine: 'firefox', version: session.capabilities?.browserVersion ?? 'unknown', page, close: async () => { try { await Promise.race([send('session.end'), pause(3000)]); } finally { await cleanup(); } } });
	} catch (error) { await cleanup(); throw error; }
}

export async function poll(label, fn, accept = Boolean, timeout = 120000) {
	const deadline = Date.now() + timeout;
	let last;
	do {
		try { last = await fn(); if (accept(last)) return last; } catch (error) { last = String(error); }
		await pause(200);
	} while (Date.now() < deadline);
	throw Error('Timed out ' + label + ': ' + JSON.stringify(last));
}
