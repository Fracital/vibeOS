// Mousepad as the first program of a fresh boot of the native session, in
// Chromium (CDP) or Firefox (WebDriver BiDi): a new profile boots vibeOS,
// waits for the native shell to take over (the vibeos:shell-native mark),
// starts mousepad through the session frame's vibeosSession, waits for its
// Broadway client and for its first window, sends it SIGTERM and waits for
// the kernel's exit line. It fails on any worker error on the way: a
// "worker sent an error" or "FAIL" line in the session log, an error event
// in the page or the session frame, an uncaught exception the browser
// reports, or an exit status other than 0.
//
// SIGTERM is the path of wasm/xfce/patches/mousepad-e9b6bebf-quit-close-window-ref.patch:
// Mousepad quits through app.quit, and without the patch it trapped in
// g_action_get_state () with "RuntimeError: index out of bounds".
//
// Run through slot browser, against a dev, preview or check-production
// server with the staged session runtime:
//
//   VIBEOS_CDP_PORT=9452 node tooling/smoke-mousepad-first.mjs
//   VIBEOS_CDP_PORT=9453 xvfb-run -a node tooling/smoke-mousepad-first.mjs --firefox
//
// VIBEOS_TEST_URL (default http://127.0.0.1:4321/) is the server;
// VIBEOS_CDP_PORT (required, never 9357) is the debugging port of the browser
// the smoke starts; VIBEOS_FIREFOX (default firefox) is Firefox's binary,
// headed when DISPLAY is set and headless otherwise; VIBEOS_NATIVE_SLOW=2
// doubles the timeouts on a loaded machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const firefox = process.argv.includes('--firefox');
const url = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const port = Number(process.env.VIBEOS_CDP_PORT);
const slow = Number(process.env.VIBEOS_NATIVE_SLOW ?? '1') || 1;
const T = (ms) => Math.round(ms * slow);
assert.ok(port && port !== 9357, 'set a private VIBEOS_CDP_PORT');
// what the panel's launcher passes (docs/VIBEOS_SESSION.md): Mousepad finds
// its GtkSourceView language and style files there
const dataDirs = '/home/user/.local/share/vibeos:/usr/local/share:/usr/share';

// in every frame, before the page's own scripts: the error events, which
// the session frame's handler (broadway-socket.js) does not keep apart
const hook = `() => {
	if (window.__vibeosErrors) return;
	window.__vibeosErrors = [];
	window.addEventListener('error', (event) => window.__vibeosErrors.push(location.pathname + ': ' + String(event.message).slice(0, 2000)));
	window.addEventListener('unhandledrejection', (event) => window.__vibeosErrors.push(location.pathname + ': unhandled rejection ' + String(event.reason && (event.reason.stack || event.reason)).slice(0, 2000)));
}`;

async function chromiumPage() {
	const browser = await launchBrowser(port, 'mousepad-first');
	const page = await openPage(browser.endpoint);
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})()` });
	return {
		engine: `Chromium ${browser.version}`,
		goto: (to) => page.goto(to),
		eval: async (expression) => JSON.parse((await page.eval(`JSON.stringify(${expression})`)) ?? 'null'),
		uncaught: () => page.errors,
		close: async () => {
			await page.close();
			await browser.close();
		},
	};
}

async function firefoxPage() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-mousepad-first-firefox-'));
	const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', [
		...(process.env.DISPLAY ? [] : ['--headless']),
		'--no-remote', '--profile', profile, '--width=1280', '--height=800',
		`--remote-debugging-port=${port}`, '--remote-allow-hosts=127.0.0.1', 'about:blank',
	], { stdio: 'ignore' });
	let socket = null;
	for (let i = 0; i < 200 && !socket; i++) {
		try {
			socket = await new Promise((resolve, reject) => {
				const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
				ws.addEventListener('open', () => resolve(ws), { once: true });
				ws.addEventListener('error', reject, { once: true });
			});
		} catch {
			await pause(200);
		}
	}
	const close = async () => {
		socket?.close();
		if (child.exitCode === null) {
			child.kill('SIGTERM');
			await Promise.race([new Promise((resolve) => child.once('exit', resolve)), pause(3000)]);
			if (child.exitCode === null) child.kill('SIGKILL');
		}
		await rm(profile, { recursive: true, force: true });
	};
	if (!socket) {
		await close();
		throw Error(`Firefox did not open BiDi port ${port}`);
	}
	let id = 0;
	const pending = new Map();
	const uncaught = [];
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'log.entryAdded') {
			const entry = message.params;
			if (entry.type === 'javascript' && entry.level === 'error') uncaught.push(String(entry.text).slice(0, 2000));
			return;
		}
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.type === 'error') request.reject(Error(`${message.error}: ${message.message}`));
		else request.resolve(message.result);
	});
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		const n = ++id;
		pending.set(n, { resolve, reject });
		socket.send(JSON.stringify({ id: n, method, params }));
	});
	const session = await send('session.new', { capabilities: {} });
	await send('session.subscribe', { events: ['log.entryAdded'] });
	await send('script.addPreloadScript', { functionDeclaration: hook });
	const context = (await send('browsingContext.getTree', {})).contexts[0].context;
	return {
		engine: `Firefox ${session.capabilities.browserVersion}`,
		goto: (to) => send('browsingContext.navigate', { context, url: to, wait: 'none' }),
		eval: async (expression) => {
			const result = await send('script.evaluate', { expression: `JSON.stringify(${expression})`, target: { context }, awaitPromise: true });
			if (result.type === 'exception') throw Error(result.exceptionDetails.text);
			return JSON.parse(result.result.value ?? 'null');
		},
		uncaught: () => uncaught,
		close,
	};
}

const page = await (firefox ? firefoxPage() : chromiumPage());
const frame = `document.querySelector('iframe[data-gtk-wm-app="native-session"]')`;
const inSession = (body) => `(() => { const f = ${frame}; const s = f && f.contentWindow.vibeosSession; if (!s) return null; ${body} })()`;
const sessionLog = async () => (await page.eval(inSession('return [...(f.contentWindow.vibeosGtkLog || [])].map(String);'))) ?? [];
const failures = async () => {
	const log = (await sessionLog()).filter((line) => /worker sent an error| FAIL /.test(` ${line}`));
	const events = (await page.eval(`[...(window.__vibeosErrors || []), ...((${frame}?.contentWindow.__vibeosErrors) || [])]`)) ?? [];
	return [...log, ...events, ...page.uncaught().map((text) => 'uncaught: ' + text)];
};
const poll = async (label, read, timeout) => {
	const deadline = Date.now() + timeout;
	for (;;) {
		const bad = await failures();
		assert.deepEqual(bad, [], `a worker error while waiting for ${label}`);
		const value = await read().catch(() => null);
		if (value != null && value !== false) return value;
		if (Date.now() > deadline) throw Error(`timed out waiting for ${label}`);
		await pause(250);
	}
};

let failed = false;
try {
	await page.goto(url);
	const takeover = await poll('the native shell to take over', () => page.eval(`(() => { const m = performance.getEntriesByName('vibeos:shell-native')[0]; return m ? Math.round(m.startTime) : null; })()`), T(180000));
	const before = (await sessionLog()).filter((line) => /^kernel: spawn mousepad /.test(line));
	assert.deepEqual(before, [], 'no mousepad before the smoke starts one');
	const pid = await page.eval(inSession(`return s.spawn(['mousepad'], { env: { XDG_DATA_DIRS: '${dataDirs}' } }).pid;`));
	assert.ok(Number.isInteger(pid), `vibeosSession.spawn returned a pid: ${pid}`);
	await poll(`mousepad[${pid}]'s Broadway client`, async () => (await sessionLog()).some((line) => line.startsWith(`vibeos-host: client mousepad[${pid}] stream 0 connected`)), T(60000));
	// the window manager's list (smoke-vibeos-native.mjs reads the same)
	const title = await poll(`a window of mousepad[${pid}]`, () => page.eval(`((window.vibeosGtkWm?.sessions() || []).find((s) => s.appId === 'native-session')?.windows || []).filter((w) => w.program === 'mousepad').map((w) => w.title).find((t) => /Mousepad$/.test(t)) || null`), T(60000));
	console.log(`PASS ${page.engine}: shell took over at ${takeover} ms; mousepad[${pid}], the first program, opened "${title}"`);
	assert.equal(await page.eval(inSession(`return s.kill(${pid}, 'SIGTERM');`)), 0, 'kill () of mousepad');
	const exit = await poll(`mousepad[${pid}] to exit after SIGTERM`, async () => (await sessionLog()).find((line) => line.startsWith(`kernel: mousepad[${pid}] `) && / (exited with status|killed by signal) /.test(line)), T(30000));
	assert.equal(exit, `kernel: mousepad[${pid}] exited with status 0`, 'Mousepad quits with status 0 on SIGTERM');
	// a trap in a pthread arrives after the exit line only if the page is slow
	await pause(T(2000));
	assert.deepEqual(await failures(), [], 'a worker error after the exit');
	console.log(`PASS ${page.engine}: SIGTERM quit mousepad[${pid}] with status 0, no worker error`);
} catch (error) {
	failed = true;
	console.error(`FAIL ${page.engine}: ${error.message}`);
	for (const line of (await failures().catch(() => [])).slice(0, 20)) console.error(`  ${line.slice(0, 600)}`);
} finally {
	await page.close();
}
process.exit(failed ? 1 : 0);
