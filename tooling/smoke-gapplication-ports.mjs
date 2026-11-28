// The JS Mousepad and Thunar as GtkApplication processes in a real native
// session, in Chromium (CDP) or Firefox (WebDriver BiDi), with
// ?native-mousepad=1&native-thunar=1. Checks, through the session frame's
// vibeosSession and the WM's windows:
// - the first mousepad is a kernel process that maps a native window;
// - a second `mousepad FILE` opens a tab in that window and exits 0, and
//   --opening-mode=window maps a second window in the same process;
// - `mousepad --version` prints the upstream text without a window;
// - `mousepad --quit` closes the primary, which exits with status 0;
// - the first `Thunar DIR` owns org.xfce.FileManager and maps a window, a
//   DisplayFolder call over the session bus opens a second one, and
//   `Thunar --quit` ends it with status 0.
// It fails on a worker error, a FAIL line in the session log or an
// uncaught page error.
//
//   VIBEOS_CDP_PORT=9652 node tooling/smoke-gapplication-ports.mjs
//   VIBEOS_CDP_PORT=9653 xvfb-run -a node tooling/smoke-gapplication-ports.mjs --firefox
//
// VIBEOS_TEST_URL (default http://127.0.0.1:4321/) is a server with the
// staged session runtime; VIBEOS_CDP_PORT (required, never 9357) is the
// debugging port of the browser the smoke starts; VIBEOS_SCALE=2 sets the
// device pixel ratio; VIBEOS_NATIVE_SLOW=2 doubles the timeouts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const firefox = process.argv.includes('--firefox');
const base = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const url = base + (base.includes('?') ? '&' : '?') + 'native-mousepad=1&native-thunar=1';
const port = Number(process.env.VIBEOS_CDP_PORT);
const scale = Number(process.env.VIBEOS_SCALE ?? '1') || 1;
const slow = Number(process.env.VIBEOS_NATIVE_SLOW ?? '1') || 1;
const T = (ms) => Math.round(ms * slow);
assert.ok(port && port !== 9357, 'set a private VIBEOS_CDP_PORT');

const hook = `() => {
	if (window.__vibeosErrors) return;
	window.__vibeosErrors = [];
	window.addEventListener('error', (event) => window.__vibeosErrors.push(location.pathname + ': ' + String(event.message).slice(0, 2000)));
	window.addEventListener('unhandledrejection', (event) => window.__vibeosErrors.push(location.pathname + ': unhandled rejection ' + String(event.reason && (event.reason.stack || event.reason)).slice(0, 2000)));
}`;

async function chromiumPage() {
	const browser = await launchBrowser(port, 'gapplication-ports');
	const page = await openPage(browser.endpoint);
	if (scale !== 1) await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: scale, mobile: false });
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})()` });
	return {
		engine: `Chromium ${browser.version} at ${scale}x`,
		goto: (to) => page.goto(to),
		eval: async (expression) => JSON.parse((await page.eval(`Promise.resolve(${expression}).then((v) => JSON.stringify(v))`)) ?? 'null'),
		uncaught: () => page.errors,
		close: async () => { await page.close(); await browser.close(); },
	};
}

async function firefoxPage() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-gapplication-firefox-'));
	await writeFile(join(profile, 'user.js'), `user_pref("layout.css.devPixelsPerPx", "${scale}.0");\n`);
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
		} catch { await pause(200); }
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
	if (!socket) { await close(); throw Error(`Firefox did not open BiDi port ${port}`); }
	let id = 0;
	const pending = new Map(), uncaught = [];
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
		engine: `Firefox ${session.capabilities.browserVersion} at ${scale}x`,
		goto: (to) => send('browsingContext.navigate', { context, url: to, wait: 'none' }),
		eval: async (expression) => {
			const result = await send('script.evaluate', { expression: `Promise.resolve(${expression}).then((v) => JSON.stringify(v))`, target: { context }, awaitPromise: true });
			if (result.type === 'exception') throw Error(result.exceptionDetails.text);
			return JSON.parse(result.result.value ?? 'null');
		},
		uncaught: () => uncaught,
		close,
	};
}

const page = await (firefox ? firefoxPage() : chromiumPage());
const frame = `document.querySelector('iframe[data-gtk-wm-app="native-session"]')`;
const inSession = (body) => `(async () => { const f = ${frame}; const s = f && f.contentWindow.vibeosSession; if (!s) return null; ${body} })()`;
const sessionLog = async () => (await page.eval(`(() => { const f = ${frame}; return f ? [...(f.contentWindow.vibeosGtkLog || [])].map(String) : []; })()`)) ?? [];
const failures = async () => {
	const log = (await sessionLog()).filter((line) => /worker sent an error| FAIL /.test(` ${line}`));
	const events = (await page.eval(`[...(window.__vibeosErrors || []), ...((${frame}?.contentWindow.__vibeosErrors) || [])]`)) ?? [];
	return [...log, ...events, ...page.uncaught().map((text) => 'uncaught: ' + text)];
};
const poll = async (label, read, timeout) => {
	const deadline = Date.now() + timeout;
	for (;;) {
		assert.deepEqual(await failures(), [], `a worker error while waiting for ${label}`);
		const value = await read().catch(() => null);
		if (value != null && value !== false) return value;
		if (Date.now() > deadline) throw Error(`timed out waiting for ${label}`);
		await pause(250);
	}
};
// the WM toplevels a native port maps, with the pid sessionPage records
const windows = (portId) => page.eval(`[...document.querySelectorAll('.vo-window[data-app-id="native-${portId}"]')].map((e) => ({ pid: Number(e.dataset.gtkPid || 0), title: e.querySelector('.vo-window-title')?.textContent ?? '' }))`);
const run = (argv) => page.eval(inSession(`return await s.run(${JSON.stringify(argv)});`));
// the kernel names a process by its argv[0] basename
const exitLine = (pid) => poll(`pid ${pid} to exit`, async () => (await sessionLog()).find((line) => new RegExp(`^kernel: [^\\[ ]+\\[${pid}\\] (exited with status|killed by signal) `).test(line)), T(30000));

let failed = false;
try {
	await page.goto(url);
	await poll('the native shell to take over', () => page.eval(`performance.getEntriesByName('vibeos:shell-native').length > 0 || null`), T(180000));
	await page.eval(inSession(`await s.ready; await s.fs('write', '/home/user/gapp-a.txt', new TextEncoder().encode('alpha\\n')); await s.fs('write', '/home/user/gapp-b.txt', new TextEncoder().encode('beta\\r\\n')); return true;`));

	// The desktop and panel launch path (openNativeSessionApp uses these).
	// Regression: native-mousepad=1 in Firefox at 2x threw from launchNative.
	assert.equal(await page.eval(inSession(`return s.replacesNative('mousepad');`)), true, 'replacesNative mousepad');
	const launched = await page.eval(inSession(`try { return { ok: await s.launchNative(['mousepad', '/home/user/gapp-a.txt'], { XDG_DATA_DIRS: '/home/user/.local/share/vibeos:/usr/local/share:/usr/share' }) }; } catch (error) { return { error: String(error && (error.stack || error.message || error)) }; }`));
	assert.deepEqual(launched.error, undefined, 'launchNative threw: ' + JSON.stringify(launched.error));
	assert.equal(launched.ok, true, 'launchNative returned true');
	const launchedWindow = await poll('the launchNative Mousepad window', async () => (await windows('mousepad')).find((w) => /gapp-a\.txt - Mousepad$/.test(w.title)), T(60000));
	// close it so the pid-tracked checks below start clean
	await page.eval(inSession(`return s.kill(${launchedWindow.pid}, 'SIGTERM');`));
	await poll('the launchNative window to close', async () => (await windows('mousepad')).length === 0, T(30000));

	// Mousepad
	const primary = await page.eval(inSession(`return s.spawn(['mousepad', '/home/user/gapp-a.txt']).pid;`));
	assert.ok(Number.isInteger(primary), 'spawn returned a pid: ' + JSON.stringify(primary));
	await poll('the Mousepad window', async () => (await windows('mousepad')).find((w) => w.pid === primary && /gapp-a\.txt - Mousepad$/.test(w.title)), T(60000));
	const tab = await run(['mousepad', '/home/user/gapp-b.txt']);
	assert.equal(tab.code, 0, 'a remote mousepad exits 0: ' + JSON.stringify(tab));
	await poll('the second file as a tab of the same window', async () => {
		const list = await windows('mousepad');
		return list.length === 1 && list[0].pid === primary && /gapp-b\.txt - Mousepad$/.test(list[0].title);
	}, T(30000));
	const second = await run(['mousepad', '--opening-mode=window', '/home/user/gapp-a.txt']);
	assert.equal(second.code, 0, '--opening-mode=window exits 0');
	await poll('a second Mousepad window in the primary process', async () => {
		const list = await windows('mousepad');
		return list.length === 2 && list.every((w) => w.pid === primary);
	}, T(30000));
	const version = await run(['mousepad', '--version']);
	assert.equal(version.code, 0);
	assert.match(version.stdout, /^Mousepad 0\.7\.0\b/, '--version text');
	const quit = await run(['mousepad', '--quit']);
	assert.equal(quit.code, 0, '--quit exits 0');
	assert.equal(await exitLine(primary), `kernel: mousepad[${primary}] exited with status 0`);
	await poll('the Mousepad windows to close', async () => (await windows('mousepad')).length === 0, T(15000));
	console.log(`PASS ${page.engine}: mousepad[${primary}] primary, remote tab and window, --version, --quit`);

	// Thunar
	const thunar = await page.eval(inSession(`return s.spawn(['Thunar', '/home/user']).pid;`));
	await poll('the Thunar window', async () => (await windows('thunar')).find((w) => w.pid === thunar), T(60000));
	const owner = await page.eval(inSession(`
		const { DBusClient } = await import(new URL('dbus-js-client.mjs', f.contentWindow.location.href).href);
		const client = await DBusClient.connect(s.kernel.dbusRouter);
		try {
			const [has] = await client.busCall('NameHasOwner', 's', ['org.xfce.FileManager']);
			await client.call({ destination: 'org.xfce.FileManager', path: '/org/xfce/FileManager', interface: 'org.xfce.FileManager', member: 'DisplayFolder', signature: 'sss', values: ['file:///tmp', '', ''] });
			return has;
		} finally { client.close(); }`));
	assert.equal(owner, true, 'Thunar owns org.xfce.FileManager');
	await poll('the DisplayFolder window', async () => (await windows('thunar')).length === 2, T(30000));
	const tquit = await run(['Thunar', '--quit']);
	assert.equal(tquit.code, 0, 'Thunar --quit exits 0');
	assert.match(await exitLine(thunar), new RegExp(`^kernel: (Thunar|thunar)\\[${thunar}\\] exited with status 0$`));
	await pause(T(1000));
	assert.deepEqual(await failures(), [], 'a worker error after the run');
	console.log(`PASS ${page.engine}: Thunar[${thunar}] primary, D-Bus DisplayFolder window, --quit`);
} catch (error) {
	failed = true;
	console.error(`FAIL ${page.engine}: ${error.message}`);
	for (const line of (await failures().catch(() => [])).slice(0, 20)) console.error(`  ${line.slice(0, 600)}`);
	for (const line of (await sessionLog().catch(() => [])).filter((l) => /mousepad|thunar|Thunar|native/.test(l)).slice(-30)) console.error(`  log: ${line.slice(0, 300)}`);
} finally {
	await page.close();
}
process.exit(failed ? 1 : 0);
