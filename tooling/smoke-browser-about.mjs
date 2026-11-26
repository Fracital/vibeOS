// Real address bar input against the protected build in Chromium and Firefox.
// The controller's real route is observed, not replaced by a fake proxy.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const firefox = process.argv.includes('--firefox');
const port = Number(process.env.VIBEOS_CDP_PORT);
const origin = process.env.VIBEOS_TEST_URL;
assert.ok(origin && Number.isInteger(port) && port > 1024 && port !== 9357, 'set VIBEOS_TEST_URL and a private VIBEOS_CDP_PORT');
const requests = [];
async function chromiumPage() {
	const browser = await launchBrowser(port, 'browser-about');
	try {
		const page = await openPage(browser.endpoint, { onEvent: msg => {
			if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
		} });
		await page.send('Network.enable');
		return {
			...page,
			async close() { await page.close(); await browser.close(); },
			async resize(width, height) {
				await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
			},
			type: text => page.send('Input.insertText', { text }),
			async submit() {
				const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
				await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...key });
				await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
			},
		};
	} catch (error) { await browser.close(); throw error; }
}
async function firefoxPage() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-about-firefox-'));
	const child = spawn(process.env.VIBEOS_FIREFOX ?? '/usr/bin/firefox-esr', [
		'--headless', '--no-remote', '--profile', profile, `--remote-debugging-port=${port}`, 'about:blank',
	], { stdio: 'ignore' });
	let socket;
	const close = async () => {
		socket?.close();
		if (child.exitCode === null) {
			child.kill('SIGTERM');
			await Promise.race([new Promise(resolve => child.once('exit', resolve)), pause(3000)]);
			if (child.exitCode === null) child.kill('SIGKILL');
		}
		await rm(profile, { recursive: true, force: true });
	};
	try {
		for (let i = 0; i < 150; i++) {
			socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
			if (await new Promise(resolve => {
				socket.addEventListener('open', () => resolve(true), { once: true });
				socket.addEventListener('error', () => resolve(false), { once: true });
			})) break;
			await pause(100);
		}
		assert.equal(socket.readyState, WebSocket.OPEN);
		let id = 0;
		const pending = new Map();
		const errors = [];
		socket.addEventListener('message', ({ data }) => {
			const msg = JSON.parse(data);
			if (msg.method === 'network.beforeRequestSent') requests.push(msg.params.request.url);
			if (msg.method === 'log.entryAdded' && msg.params.type === 'javascript' && msg.params.level === 'error') errors.push(msg.params.text);
			const p = pending.get(msg.id);
			if (!p) return;
			pending.delete(msg.id);
			clearTimeout(p.timer);
			if (msg.type === 'error') p.reject(Error(JSON.stringify(msg)));
			else p.resolve(msg.result);
		});
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const n = ++id;
			const timer = setTimeout(() => { pending.delete(n); reject(Error('BiDi timeout: ' + method)); }, 90000);
			pending.set(n, { resolve, reject, timer });
			socket.send(JSON.stringify({ id: n, method, params }));
		});
		await send('session.new', { capabilities: {} });
		const context = (await send('browsingContext.getTree')).contexts[0].context;
		await send('session.subscribe', { events: ['log.entryAdded', 'network.beforeRequestSent'] });
		const action = (type, actions) => send('input.performActions', { context, actions: [{
			type, id: type, ...(type === 'pointer' ? { parameters: { pointerType: 'mouse' } } : {}), actions,
		}] });
		return {
			errors, close,
			goto: url => send('browsingContext.navigate', { context, url, wait: 'none' }),
			resize: (width, height) => send('browsingContext.setViewport', { context, viewport: { width, height }, devicePixelRatio: 1 }),
			async eval(expression) {
				const r = await send('script.evaluate', { expression: `(async()=>JSON.stringify(await (${expression})))()`, target: { context }, awaitPromise: true });
				if (r.type === 'exception') throw Error(r.exceptionDetails.text);
				return JSON.parse(r.result.value ?? 'null');
			},
			click: (x, y) => action('pointer', [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]),
			type: text => action('key', [...text].flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }])),
			submit: () => action('key', [{ type: 'keyDown', value: '\uE007' }, { type: 'keyUp', value: '\uE007' }]),
		};
	} catch (error) { await close(); throw error; }
}
const page = await (firefox ? firefoxPage() : chromiumPage());
const poll = async (label, expression, accept = Boolean, timeout = 60000) => {
	const end = Date.now() + timeout;
	let value;
	while (Date.now() < end) {
		try { value = await page.eval(expression); } catch (error) { value = String(error); }
		if (accept(value)) return value;
		await pause(200);
	}
	throw Error(label + ': ' + JSON.stringify(value));
};
const click = async selector => {
	const point = await poll(selector, `(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return r&&r.width&&r.height?[Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]:null})()`, Array.isArray);
	await page.click(...point);
};
const state = `(()=>{
	const root=document.querySelector('.vibe-browser');
	const panel=root?.querySelector('.vibe-browser-panel:not([hidden])');
	const frame=panel?.querySelector('iframe');
	return {
		address:root?.querySelector('.vibe-browser-address')?.value,
		home:!panel?.querySelector('.vibe-browser-home')?.hidden,
		visible:!!frame&&!frame.hidden,
		src:frame?.getAttribute('src'),
		notice:panel?.querySelector('.vibe-browser-error-page:not([hidden])')?.textContent||'',
		loading:!!root?.querySelector('.vibe-browser-tab[aria-selected="true"].is-loading'),
		ready:frame?.contentDocument?.readyState,
		body:frame?.contentDocument?.body?.innerText,
		routes:window.__aboutSmokeRoutes,
	};
})()`;
try {
	await page.resize(1280, 800);
	await page.goto(origin);
	await poll('desktop boot', 'document.querySelector("#vibeos-root")?.dataset.booted', value => value === 'true', 180000);
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await poll('native shell', 'window.vibeosNativeShell?.state()', value => value === 'native', 180000);
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await page.eval(`(()=>{
		const p=window.StompController.prototype;
		const original=p.route;
		window.__aboutSmokeRoutes=[];
		p.route=function(url){window.__aboutSmokeRoutes.push(String(url));return original.call(this,url)};
		return window.vibeosApps.open('browser');
	})()`);
	await poll('browser opened', '!!document.querySelector(".vibe-browser-address")', value => value === true);
	for (const [index, target] of ['about:blank', 'about:blank', 'about:srcdoc'].entries()) {
		if(index===1) {
			// Open the new tab before resizing, so the native WM cannot move
			// the plus button between pointer measurement and the click.
			await page.eval('document.querySelector(".vibe-browser-new-tab").click()');
			await poll('new tab page', state, s => s.home && s.address==='');
			await page.resize(820, 600);
			await poll('narrow viewport', 'innerWidth === 820 && innerHeight === 600');
		}
		// Clearing the editable value only; typing and Enter are trusted input.
		await click('.vibe-browser-address');
		await page.eval('(()=>{const input=document.querySelector(".vibe-browser-address");input.focus();input.value="";return document.activeElement===input})()');
		await poll('address focus', 'document.activeElement===document.querySelector(".vibe-browser-address")', v=>v===true, 10000);
		await page.type(target);
		await poll('typed address', 'document.querySelector(".vibe-browser-address").value', v=>v===target, 10000);
		await page.submit();
		const actual = await poll(target + ' navigation', state, s => s.address === target &&
			s.visible && !s.home && !s.notice && !s.loading && s.routes?.at(-1) === target &&
			(target === 'about:srcdoc' || (s.ready === 'complete' && s.body?.trim() === '')), 90000);
		assert.ok(actual.routes.every(url => !/duckduckgo\.com/i.test(url)), JSON.stringify(actual.routes));
		console.log('PASS', index===1?'New Tab at 820x600':index===2?'reserved srcdoc route only':'address bar at 1280x800', target, JSON.stringify(actual));
	}
	assert.ok(!requests.some(url => /duckduckgo\.com/i.test(url)), 'unexpected DuckDuckGo network request');
	await page.eval('window.vibeosApps.open("game-2048")');
	await poll('2048 game', `!!document.querySelector('iframe[src$="/appfiles/2048/index.html"]')`, value => value === true);
	console.log('PASS game opens at narrow viewport');
	assert.deepEqual(page.errors, [], 'uncaught browser errors');
	console.log('PASS no DuckDuckGo route or request');
} finally {
	await page.close();
}
