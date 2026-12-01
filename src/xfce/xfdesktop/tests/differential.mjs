// Behavior differential: the wasm xfdesktop against the JS port, on the same
// production build, the same fresh profile and the same real input. For each
// step it records the guest icon positions file, the xfce4-desktop xfconf
// channel, the processes xfdesktop started and the D-Bus messages it sent,
// then compares the two runs. Invoke through `slot browser`; it starts its
// own server and browser on private ports and removes its profiles.
//
// usage: node src/xfce/xfdesktop/tests/differential.mjs <dist> <out-dir>
// XFDESKTOP_BROWSER=chromium|firefox, XFDESKTOP_SCALE=1|2.
// XFDESKTOP_ONLY=wasm|native runs one side alone, for diagnosing a step;
// it writes that side's runs file and no comparison report.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, join, extname } from 'node:path';
import { focusFirefoxWindow, focusFirefoxContent } from '../../../../tooling/firefox-x11-focus.mjs';

const dist = resolve(process.argv[2] ?? 'dist');
const out = resolve(process.argv[3] ?? '.parity/xfdesktop-differential');
const browser = process.env.XFDESKTOP_BROWSER ?? 'chromium';
const scale = Number(process.env.XFDESKTOP_SCALE ?? '1');
const width = 1280, height = 800;
await mkdir(out, { recursive: true });

const types = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json', '.wasm':'application/wasm', '.png':'image/png', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.woff':'font/woff', '.jpg':'image/jpeg', '.webp':'image/webp' };
const server = createServer(async (req, res) => {
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
		let file = resolve(dist, '.' + path);
		assert.ok(file === dist || file.startsWith(dist + '/'));
		if ((await stat(file)).isDirectory()) {
			if (!path.endsWith('/')) { res.writeHead(308, { location: path + '/' }); res.end(); return; }
			file = join(file, 'index.html');
		}
		const info = await stat(file);
		res.writeHead(200, {
			'content-type': types[extname(file)] ?? 'application/octet-stream', 'content-length': info.size,
			'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless',
			'cache-control': 'no-cache',
		});
		createReadStream(file).pipe(res);
	} catch {
		res.writeHead(404); res.end('not found');
	}
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const pause = ms => new Promise(done => setTimeout(done, ms));

// Every browser this harness starts, with its profile. A crash, an unhandled
// rejection or a signal must not leave a browser running: orphaned trees of
// earlier runs held about 8G of devbox RAM on 2026-11-28.
const browsers = new Set();
function killBrowsersSync() {
	for (const { child, profile } of browsers) {
		try { if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
		try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
	}
	browsers.clear();
}
process.on('exit', killBrowsersSync);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { killBrowsersSync(); process.exit(130); });
process.on('uncaughtException', error => { console.error(error); killBrowsersSync(); process.exit(1); });
process.on('unhandledRejection', error => { console.error(error); killBrowsersSync(); process.exit(1); });
async function poll(read, label, timeout = 90000) {
	const end = Date.now() + timeout;
	let last;
	while (Date.now() < end) {
		try { if (last = await read()) return last; } catch (error) { last = error.message; }
		await pause(250);
	}
	throw Error('Timed out: ' + label + ': ' + JSON.stringify(last));
}

class Protocol {
	constructor(socket) {
		this.socket = socket;
		this.next = 0;
		this.pending = new Map();
		this.events = [];
		socket.addEventListener('message', event => {
			const msg = JSON.parse(event.data), pending = this.pending.get(msg.id);
			if (msg.method === 'Target.attachedToTarget') (this.targets ??= []).push(msg.params);
			if (msg.id === undefined && msg.method) {
				// Console, log and exception events, kept so a step that stalls
				// can be read afterwards (the port's worker reports there).
				if (/^(Runtime\.(consoleAPICalled|exceptionThrown)|Log\.entryAdded|log\.entryAdded)$/.test(msg.method)) this.events.push({ at: Date.now(), method: msg.method, params: msg.params });
				return;
			}
			if (!pending) return;
			clearTimeout(pending.timer);
			this.pending.delete(msg.id);
			if (msg.error || msg.type === 'error') pending.reject(Error(JSON.stringify(msg)));
			else pending.resolve(msg.result);
		});
	}
	static async open(url) {
		const ws = new WebSocket(url);
		await new Promise((ok, fail) => { ws.addEventListener('open', ok, { once: true }); ws.addEventListener('error', fail, { once: true }); });
		return new Protocol(ws);
	}
	call(method, params = {}, sessionId = undefined) {
		const id = ++this.next;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(Error('Protocol timeout ' + method)); }, 60000);
			this.pending.set(id, { resolve, reject, timer });
			this.socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
		});
	}
	close() { this.socket.close(); }
}

// Keys as CDP and BiDi spell them.
// Enter carries its text: a focused <button> (a JS dialog's OK) activates on
// the char event a real Enter produces, which rawKeyDown alone does not. The
// BiDi values are WebDriver's key codepoints.
const keyInfo = {
	Enter: { code: 'Enter', keyCode: 13, text: '\r', bidi: '\uE007' },
	F2: { code: 'F2', keyCode: 113, bidi: '\uE032' },
	Delete: { code: 'Delete', keyCode: 46, bidi: '\uE017' },
	Escape: { code: 'Escape', keyCode: 27, bidi: '\uE00C' },
};

async function openBrowser(profile, url) {
	let child, protocol, output = '';
	if (browser === 'chromium') {
		const executable = process.env.CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
		child = spawn(executable, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--remote-debugging-port=0', '--window-size=' + width + ',' + height, '--force-device-scale-factor=' + scale, '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
		browsers.add({ child, profile });
		child.stderr.on('data', bytes => output += bytes);
		const port = await poll(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 'Chromium private port', 10000);
		const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
		protocol = await Protocol.open(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
		await protocol.call('Page.enable');
		await protocol.call('Runtime.enable');
		await protocol.call('Log.enable');
		await protocol.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
		const mouse = async (type, x, y, button = 'none', clickCount = 0) => protocol.call('Input.dispatchMouseEvent', { type, x, y, button, clickCount });
		return {
			child, protocol, log: () => output,
			navigate: () => protocol.call('Page.navigate', { url }),
			eval: async expression => {
				const result = await protocol.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
				if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails).slice(0, 2000));
				return result.result.value;
			},
			shot: async () => (await protocol.call('Page.captureScreenshot', { format: 'png' })).data,
			click: async (x, y, button = 'left', count = 1) => {
				await mouse('mouseMoved', x, y);
				for (let i = 1; i <= count; i++) {
					await mouse('mousePressed', x, y, button, i);
					await mouse('mouseReleased', x, y, button, i);
				}
			},
			drag: async (x0, y0, x1, y1) => {
				await mouse('mouseMoved', x0, y0);
				await mouse('mousePressed', x0, y0, 'left', 1);
				for (let i = 1; i <= 12; i++) await mouse('mouseMoved', x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12, 'left');
				await mouse('mouseReleased', x1, y1, 'left', 1);
			},
			key: async name => {
				const info = keyInfo[name];
				await protocol.call('Input.dispatchKeyEvent', info.text
					? { type: 'keyDown', key: name, code: info.code, windowsVirtualKeyCode: info.keyCode, text: info.text, unmodifiedText: info.text }
					: { type: 'rawKeyDown', key: name, code: info.code, windowsVirtualKeyCode: info.keyCode });
				await protocol.call('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: info.code, windowsVirtualKeyCode: info.keyCode });
			},
			type: async text => {
				for (const ch of text) {
					await protocol.call('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, code: /[a-z]/i.test(ch) ? 'Key' + ch.toUpperCase() : '', windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) });
					await protocol.call('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: /[a-z]/i.test(ch) ? 'Key' + ch.toUpperCase() : '', windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) });
				}
			},
		};
	}
	await writeFile(join(profile, 'user.js'), 'user_pref("layout.css.devPixelsPerPx", "' + scale + '.0");\n');
	// XFDESKTOP_FIREFOX_HEADED=1 runs a headed Firefox (under xvfb-run -a),
	// as the vibeOS release gates run it.
	const headed = process.env.XFDESKTOP_FIREFOX_HEADED === '1';
	const headless = headed ? [] : ['--headless'];
	child = spawn(process.env.FIREFOX ?? 'firefox', [...headless, '--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
	browsers.add({ child, profile });
	child.stdout.on('data', bytes => output += bytes);
	child.stderr.on('data', bytes => output += bytes);
	const endpoint = await poll(() => output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/)?.[1], 'Firefox private BiDi', 15000);
	protocol = await Protocol.open(endpoint + '/session');
	await protocol.call('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
	await protocol.call('session.subscribe', { events: ['log.entryAdded'] });
	// Headed Firefox on its own Xvfb delivers keys to a document only while
	// its X window and content have the X input focus; without it the wasm
	// (Broadway) dialogs never saw typed text while the JS <input> did.
	if (headed) await focusFirefoxWindow(child.pid);
	const { contexts } = await protocol.call('browsingContext.getTree', { maxDepth: 0 });
	const context = contexts[0].context;
	await protocol.call('browsingContext.setViewport', { context, viewport: { width, height }, devicePixelRatio: scale });
	const pointer = actions => protocol.call('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
	const evalPlain = async expression => {
		const result = await protocol.call('script.evaluate', { expression: '(async()=>JSON.stringify(await (' + expression + ')))()', target: { context }, awaitPromise: true });
		return result.type === 'exception' || result.result.value === undefined ? undefined : JSON.parse(result.result.value);
	};
	// A trusted X11 click near the content's right edge (on the blank
	// desktop) gives the page the X input focus; run once before the steps,
	// since clicking later would take the focus from an open dialog.
	const focusContent = async () => {
		if (!headed || await evalPlain('document.hasFocus()')) return;
		await focusFirefoxContent(evalPlain);
	};
	const requireFocus = async () => {
		if (headed && !await evalPlain('document.hasFocus()')) throw Error('Firefox content lost the X input focus');
	};
	return {
		child, protocol, log: () => output, focusContent,
		navigate: () => protocol.call('browsingContext.navigate', { context, url, wait: 'interactive' }),
		eval: async expression => {
			const result = await protocol.call('script.evaluate', { expression: '(async()=>JSON.stringify(await (' + expression + ')))()', target: { context }, awaitPromise: true });
			if (result.type === 'exception') throw Error(JSON.stringify(result).slice(0, 2000));
			return result.result.value === undefined ? undefined : JSON.parse(result.result.value);
		},
		shot: async () => (await protocol.call('browsingContext.captureScreenshot', { context, origin: 'viewport', format: { type: 'image/png' } })).data,
		click: async (x, y, button = 'left', count = 1) => {
			const b = button === 'right' ? 2 : button === 'middle' ? 1 : 0;
			const actions = [{ type: 'pointerMove', x, y, duration: 0 }];
			for (let i = 0; i < count; i++) actions.push({ type: 'pointerDown', button: b }, { type: 'pointerUp', button: b });
			await pointer(actions);
		},
		drag: async (x0, y0, x1, y1) => {
			const actions = [{ type: 'pointerMove', x: x0, y: y0, duration: 0 }, { type: 'pointerDown', button: 0 }];
			for (let i = 1; i <= 12; i++) actions.push({ type: 'pointerMove', x: Math.round(x0 + (x1 - x0) * i / 12), y: Math.round(y0 + (y1 - y0) * i / 12), duration: 20 });
			actions.push({ type: 'pointerUp', button: 0 });
			await pointer(actions);
		},
		key: async name => (await requireFocus(), protocol.call('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: keyInfo[name].bidi }, { type: 'keyUp', value: keyInfo[name].bidi }] }] })),
		type: async text => (await requireFocus(), protocol.call('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions: [...text].flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] })),
	};
}

// Page-side recorder: a monitor connection on the session bus, installed by
// this harness only. Messages are kept in the session frame's window.
const installMonitor = `(async () => {
	const frame = [...document.querySelectorAll('iframe')].find(f => { try { return !!f.contentWindow.vibeosSession; } catch { return false; } });
	const w = frame.contentWindow, S = w.vibeosSession;
	if (w.__xfdDiff) return 'installed';
	const seen = new Set();
	const find = (value, depth) => {
		if (!value || typeof value !== 'object' || depth > 3 || seen.has(value)) return null;
		seen.add(value);
		if (typeof value.connect === 'function' && typeof value.whenBus === 'function') return value;
		for (const key of Object.keys(value)) { const hit = find(value[key], depth + 1); if (hit) return hit; }
		return null;
	};
	const router = find(S.kernel, 0);
	if (!router) return 'no-router';
	const { DBusClient } = await import(new URL('dbus-js-client.mjs', w.location.href).href);
	const client = await DBusClient.connect(router, 'session');
	w.__xfdDiff = { messages: [], client };
	client.onMessage(message => w.__xfdDiff.messages.push(message));
	// Both session daemons (patched GLib gdbusdaemon.c and gdbus-daemon.mjs)
	// accept eavesdrop match rules; neither implements BecomeMonitor.
	await client.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'AddMatch', signature: 's', values: ['eavesdrop=true'] });
	return 'eavesdrop';
})()`;

const session = `[...document.querySelectorAll('iframe')].find(f => { try { return !!f.contentWindow.vibeosSession; } catch { return false; } }).contentWindow`;

async function record(page, home) {
	return page.eval(`(async () => {
		const w = ${session}, S = w.vibeosSession;
		// Each part has its own limit, so a stall is reported by name instead
		// of timing out the whole evaluation.
		const within = (label, promise, ms = 15000) => Promise.race([Promise.resolve(promise),
			new Promise(resolve => setTimeout(() => resolve('TIMEOUT ' + label), ms))]);
		const yaml = await within('yaml', S.fs('read', ${JSON.stringify(home + '/.config/xfce4/desktop/icons.screen0.yaml')}).then(b => new TextDecoder().decode(b)).catch(e => 'ERROR ' + e.message));
		const xfconf = await within('xfconf', S.xfconfQuery(['-c', 'xfce4-desktop', '-lv']).then(r => r.stdout));
		const desktop = await within('desktop', S.run(['ls', '-1A', ${JSON.stringify(home + '/Desktop')}]).then(r => r.stdout));
		const processes = await within('processes', Promise.resolve(S.processes()).then(list => list.map(p => p.name)));
		// Keep the body bytes; drop offsets that only restate the header.
		const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
		// Unique names differ between any two runs. Label each by the
		// well-known name it owns, and keep only xfdesktop's own traffic.
		const roles = new Map();
		for (const name of ['org.xfce.xfdesktop', 'org.xfce.Xfconf', 'org.xfce.FileManager', 'org.freedesktop.FileManager1', 'org.xfce.Thunar', 'org.freedesktop.thumbnails.Thumbnailer1', 'org.freedesktop.Notifications', 'org.xfce.SessionManager', 'org.xfce.Panel']) {
			try {
				// A daemon that never answers for an unowned name must not stall the step.
				const [owner] = await Promise.race([
					w.__xfdDiff.client.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'GetNameOwner', signature: 's', values: [name] }),
					new Promise((_, reject) => setTimeout(() => reject(Error('GetNameOwner timeout')), 2000)),
				]);
				roles.set(owner, name);
			} catch { /* not owned now */ }
		}
		const self = [...roles].find(([, name]) => name === 'org.xfce.xfdesktop')?.[0];
		const label = value => typeof value === 'string' && /^:1\\.\\d+$/.test(value) ? roles.get(value) ?? ':1.N' : value;
		const raw = (w.__xfdDiff?.messages ?? []).splice(0);
		const ownTraffic = raw.filter(m => {
			const fields = m.fields instanceof Map ? m.fields : new Map(Object.entries(m.fields ?? {}).map(([k, v]) => [Number(k), v]));
			const sender = fields.get(7)?.value, destination = fields.get(6)?.value;
			return self !== undefined && (sender === self || destination === self || destination === 'org.xfce.xfdesktop');
		});
		const messages = ownTraffic.map(m => JSON.stringify({
			type: m.type, flags: m.flags, serial: m.serial,
			fields: Object.fromEntries([...(m.fields instanceof Map ? m.fields : Object.entries(m.fields ?? {}))].map(([k, v]) => [k, label(v?.value ?? v)])),
			body: m.buffer ? hex(m.buffer).slice((m.bodyOffset ?? 0) * 2) : null,
		}, (k, v) => typeof v === 'bigint' ? String(v) : v));
		// Visible top-level windows by title: dialogs xfdesktop opens.
		const windows = [...document.querySelectorAll('.vo-window')].filter(e => e.getClientRects().length).map(e => e.querySelector('.vo-window-title')?.textContent ?? '').sort();
		// The JS port's desktop icons, by label, as a liveness check of its
		// icon view; the wasm desktop is a canvas and has none to list.
		const portIcons = [...document.querySelectorAll('.vgtk-xfdesktop-monitor .xfdesktop-cell[data-icon-key]')].filter(e => e.getClientRects().length).map(e => e.dataset.iconKey).sort();
		return JSON.stringify({ yaml, xfconf, desktop, processes, messages, windows, portIcons, self: self ?? null, roles: [...roles.values()] });
	})()`).then(JSON.parse);
}

async function run(mode) {
	const profile = await mkdtemp(join(out, 'profile-'));
	// Every JS port shares one session bus connection, so the harness's own
	// xfconf-query runs (a default-on JS port) would be counted as the JS
	// xfdesktop's traffic. The wasm xfconf-query keeps them apart in both runs.
	const url = base + '?native-xfdesktop=' + (mode === 'native' ? 1 : 0) + '&native-xfconf-query=0';
	const page = await openBrowser(profile, url);
	const steps = [];
	const visibleWindow = title => page.eval(`(() => { const w = [...document.querySelectorAll('.vo-window')].find(e => e.querySelector('.vo-window-title')?.textContent === ${JSON.stringify(title)} && e.getClientRects().length); return w?.getBoundingClientRect().toJSON() ?? null; })()`);
	try {
		await page.navigate();
		await poll(() => page.eval('document.readyState === "complete" && !!document.querySelector("#vibeos-root")'), 'page', 30000);
		// CDP emulation changes DPR without a resize event; a busy booting page
		// may miss one evaluation deadline, so retry instead of failing.
		await poll(() => page.eval('window.dispatchEvent(new Event("resize")), true'), 'resize notification', 240000);
		await poll(() => page.eval(`(async () => {
			const root = document.querySelector('#vibeos-root');
			const frame = [...document.querySelectorAll('iframe')].find(f => { try { return !!f.contentWindow.vibeosSession; } catch { return false; } });
			if (!frame || document.getElementById('vo-loader') || root?.dataset.nativeShell !== 'native') return false;
			const node = ${mode === 'wasm' ? `document.querySelector('canvas[data-gtk-shell=desktop]')` : `document.querySelector('.vgtk-xfdesktop-monitor')`};
			return !!node && node.getBoundingClientRect().width > 0;
		})()`), mode + ' desktop', 240000);
		// A busy page can miss one evaluation deadline; poll catches that.
		const welcome = await poll(() => page.eval(`(() => { const e = document.querySelector('.vo-welcome-primary'); if (!e) return 'none'; const r = e.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`), 'welcome check', 240000).then(v => v === 'none' ? null : v);
		if (welcome) { const { x, y } = JSON.parse(welcome); await page.click(x, y); }
		await page.focusContent?.();
		console.log(mode, 'desktop up');
		const monitor = await page.eval(installMonitor);
		console.log(mode, 'bus recorder', monitor);
		const home = await page.eval(`${session}.vibeosSession.run(['sh', '-c', 'printf %s "$HOME"']).then(r => r.stdout)`);
		await pause(3000);
		// XFDESKTOP_PROFILE=<step> (Chromium only) CPU-profiles every
		// worker and the page across that step and its settle time, written
		// as <browser>-<mode>-<step>-<n>.cpuprofile.
		const profileStep = process.env.XFDESKTOP_PROFILE;
		const profiled = [];
		const profileStart = async () => {
			await page.protocol.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
			await pause(500);
			const sessions = [undefined, ...(page.protocol.targets ?? []).filter(t => /worker/.test(t.targetInfo.type)).map(t => t.sessionId)];
			for (const id of sessions) {
				try { await page.protocol.call('Profiler.enable', {}, id); await page.protocol.call('Profiler.setSamplingInterval', { interval: 1000 }, id); await page.protocol.call('Profiler.start', {}, id); profiled.push(id); }
				catch (error) { console.error('profile start', id, error.message); }
			}
		};
		const profileStop = async name => {
			for (const [n, id] of profiled.entries()) {
				try { const { profile } = await page.protocol.call('Profiler.stop', {}, id); await writeFile(join(out, `${browser}-${mode}-${name}-${n}.cpuprofile`), JSON.stringify(profile)); }
				catch (error) { console.error('profile stop', id, error.message); }
			}
			profiled.length = 0;
		};
		const step = async (name, action, settle = 2500) => {
			const profiling = browser === 'chromium' && profileStep === name;
			if (profiling) { await profileStart(); settle = Math.max(settle, 100000); }
			let actionResult;
			try { if (action) actionResult = await action(); }
			catch (error) { actionResult = { error: error.message }; console.error(mode, name, error.message); }
			await pause(settle);
			if (profiling) await profileStop(name);
			console.log(mode, 'record', name);
			const state = await record(page, home);
			await writeFile(join(out, `${browser}-${scale}x-${mode}-${steps.length}-${name}.png`), Buffer.from(await page.shot(), 'base64'));
			steps.push({ name, actionResult, ...state });
			await writeFile(join(out, `${browser}-${scale}x-${mode}-partial.json`), JSON.stringify(steps, null, 2) + '\n');
		};
		await step('boot', null, 0);
		await step('create-folder', async () => {
			await page.click(500, 350, 'right');
			await pause(800);
			await page.click(550, 416);
			await poll(() => visibleWindow('Create New Folder'), 'Create New Folder dialog', 15000);
			await page.type('DiffFolder');
			await page.key('Enter');
		}, 4000);
		// Icon activation: a double click on the new folder's slot. At 1280x800
		// DPR 1 under the 27 px panel the upstream grid has 103.2 px slots,
		// xmargin 9, xspacing 2, ymargin 10, yspacing 5, so row 2 col 4 has
		// its icon centered near (481, 285). The folder opens in the file
		// manager; its window is compared, then closed by its close button.
		await step('open-folder', async () => {
			await page.click(481, 285, 'left', 2);
			const opened = await poll(() => page.eval(`(() => { const w = [...document.querySelectorAll('.vo-window')].find(e => /DiffFolder/.test(e.querySelector('.vo-window-title')?.textContent ?? '') && e.getClientRects().length); return w ? w.querySelector('.vo-window-title').textContent : null; })()`), 'folder window', 90000).catch(error => ({ error: error.message }));
			return { opened };
		}, 2000);
		await step('close-folder', async () => {
			const closed = await page.eval(`(() => { const w = [...document.querySelectorAll('.vo-window')].find(e => /DiffFolder/.test(e.querySelector('.vo-window-title')?.textContent ?? '') && e.getClientRects().length); const b = w?.querySelector('.vo-window-close'); if (!b) return false; const r = b.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`);
			if (closed) { const { x, y } = JSON.parse(closed); await page.click(x, y); }
			await poll(() => page.eval(`![...document.querySelectorAll('.vo-window')].some(e => /DiffFolder/.test(e.querySelector('.vo-window-title')?.textContent ?? '') && e.getClientRects().length)`), 'folder window closed', 30000).catch(() => {});
			return { closed: !!closed };
		}, 2000);
		await step('cli-version', async () => {
			return page.eval(`${session}.vibeosSession.run(['xfdesktop', '--version']).then(r => ({ code:r.code, stdout:r.stdout, stderr:r.stderr }))`);
		});
		await step('cli-reload', () => page.eval(`${session}.vibeosSession.run(['xfdesktop', '--reload']).then(r => r.code)`));
		await step('xfconf-icon-size', () => page.eval(`${session}.vibeosSession.xfconfQuery(['-c', 'xfce4-desktop', '-p', '/desktop-icons/icon-size', '-n', '-t', 'int', '-s', '64']).then(r => r.code)`));
		await step('cli-arrange', async () => {
			// Do not send Enter before the actual confirmation window appears.
			// Save both the open dialog and CLI status, including timeouts.
			const arrange = page.eval(`${session}.vibeosSession.run(['xfdesktop', '--arrange']).then(r => ({code:r.code,stderr:r.stderr}))`).catch(error => ({error:error.message}));
			let dialog = null, error = null;
			try {
				dialog = await poll(() => visibleWindow('Arrange Icons'), 'Arrange Icons dialog', 20000);
				await writeFile(join(out, `${browser}-${scale}x-${mode}-arrange-open.png`), Buffer.from(await page.shot(), 'base64'));
				await page.key('Enter');
			} catch (e) { error = e.message; }
			const result = await arrange;
			return { dialog, result, ...(error ? {error} : {}) };
		}, 3000);
		return { mode, monitor, home, steps };
	} finally {
		await writeFile(join(out, `${browser}-${scale}x-${mode}-console.json`), JSON.stringify(page.protocol?.events ?? [], null, 1) + '\n').catch(() => {});
		page.protocol?.close();
		if (page.child && page.child.exitCode === null) {
			const exited = new Promise(done => page.child.once('exit', done));
			page.child.kill('SIGTERM');
			await Promise.race([exited, pause(3000)]);
			if (page.child.exitCode === null) { page.child.kill('SIGKILL'); await exited; }
		}
		await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	}
}

// Normalization: unique bus names, serials and monotonically varying times
// differ between any two runs of the same program, wasm or JS.
function normalizeMessages(messages) {
	return messages.map(text => text
		.replace(/:1\.\d+/g, ':1.N')
		.replace(/"serial":\d+/g, '"serial":N')
		.replace(/"5":\d+/g, '"5":N')
		.replace(/_TIME\d+/g, '_TIMEN')
		// Bodies are hex: a startup id "_TIME<event time>" (ShowFolders,
		// Launch) and its string length vary with the event time.
		.replace(/[0-9a-f]{8}5f54494d45(?:3[0-9])+00/g, 'LEN_TIMEN00'));
}

try {
	if (process.env.XFDESKTOP_ONLY) {
		const only = await run(process.env.XFDESKTOP_ONLY);
		await writeFile(join(out, `${browser}-${scale}x-${only.mode}-run.json`), JSON.stringify(only, null, 2) + '\n');
		for (const step of only.steps) console.log(step.name, JSON.stringify(step.actionResult));
		process.exit(0);
	}
	const wasm = await run('wasm');
	const native = await run('native');
	const report = { browser, scale, dist, monitor: { wasm: wasm.monitor, native: native.monitor }, steps: [] };
	for (let i = 0; i < wasm.steps.length; i++) {
		const a = wasm.steps[i], b = native.steps[i];
		const compare = (field, normalize = value => value) => JSON.stringify(normalize(a[field])) === JSON.stringify(normalize(b[field]));
		report.steps.push({
			name: a.name,
			actionResult: { wasm: a.actionResult, native: b.actionResult },
			yaml: compare('yaml'), xfconf: compare('xfconf'), desktop: compare('desktop'), windows: compare('windows'),
			processes: compare('processes', list => [...list].filter(name => name !== 'xfdesktop').sort()),
			dbus: compare('messages', normalizeMessages),
		});
	}
	await writeFile(join(out, `${browser}-${scale}x-runs.json`), JSON.stringify({ wasm, native }, null, 2) + '\n');
	await writeFile(join(out, `${browser}-${scale}x-report.json`), JSON.stringify(report, null, 2) + '\n');
	for (const step of report.steps) console.log(step.name, JSON.stringify(step));
} finally {
	server.close();
}
