// Shared driver for the wasm-vs-JS behavior differentials of the native
// ports (src/xfce/thunar/tests/differential-browser.mjs,
// src/xfce/mousepad/tests/differential-browser.mjs).
//
// One page per side, the same production build, two queries: the wasm
// program (`native-<id>=0`) and the JS port (`native-<id>=1`). Both sides
// get the same input: kernel command lines, D-Bus calls from a plain client
// on the session bus, and trusted keyboard and mouse events (CDP in
// Chromium, WebDriver BiDi in Firefox). A wasm GTK window paints into a
// canvas, so the record holds what both sides expose the same way: exit
// status, stdout and stderr, D-Bus replies and errors, the WM toplevels the
// program maps (title, per-process token) and the guest files.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

export { pause };

const hook = `() => {
	if (window.__vibeosErrors) return;
	window.__vibeosErrors = [];
	window.addEventListener('error', (event) => window.__vibeosErrors.push(location.pathname + ': ' + String(event.message).slice(0, 2000)));
	window.addEventListener('unhandledrejection', (event) => window.__vibeosErrors.push(location.pathname + ': unhandled rejection ' + String(event.reason && (event.reason.stack || event.reason)).slice(0, 2000)));
}`;

// key name -> [DOM key, DOM code, Windows virtual key, WebDriver value]
const special = {
	Return: ['Enter', 'Enter', 13, ''], Escape: ['Escape', 'Escape', 27, ''], Tab: ['Tab', 'Tab', 9, ''],
	BackSpace: ['Backspace', 'Backspace', 8, ''], Delete: ['Delete', 'Delete', 46, ''],
	Up: ['ArrowUp', 'ArrowUp', 38, ''], Down: ['ArrowDown', 'ArrowDown', 40, ''],
	Left: ['ArrowLeft', 'ArrowLeft', 37, ''], Right: ['ArrowRight', 'ArrowRight', 39, ''],
	Home: ['Home', 'Home', 36, ''], End: ['End', 'End', 35, ''],
	Page_Up: ['PageUp', 'PageUp', 33, ''], Page_Down: ['PageDown', 'PageDown', 34, ''],
	F1: ['F1', 'F1', 112, ''], F2: ['F2', 'F2', 113, ''], F3: ['F3', 'F3', 114, ''],
	F5: ['F5', 'F5', 116, ''], F9: ['F9', 'F9', 120, ''], F11: ['F11', 'F11', 122, ''],
	space: [' ', 'Space', 32, ' '],
};
const modifierKeys = {
	ctrl: ['Control', 'ControlLeft', 17, '', 2], shift: ['Shift', 'ShiftLeft', 16, '', 8], alt: ['Alt', 'AltLeft', 18, '', 1],
};
function parseCombo(combo) {
	const parts = combo.split('+');
	const name = parts.pop();
	for (const m of parts) assert.ok(modifierKeys[m], 'modifier ' + m);
	return { mods: parts, name };
}
function charKey(ch, shift) {
	const upper = ch.toUpperCase();
	if (/^[a-zA-Z]$/.test(ch)) return [shift ? upper : ch, 'Key' + upper, upper.charCodeAt(0)];
	if (/^[0-9]$/.test(ch)) return [ch, 'Digit' + ch, ch.charCodeAt(0)];
	const punct = { '.': ['Period', 190], '-': ['Minus', 189], '_': ['Minus', 189], '/': ['Slash', 191], ',': ['Comma', 188], '=': ['Equal', 187] };
	const p = punct[ch];
	return p ? [ch, p[0], p[1]] : [ch, '', 0];
}

async function chromium(port, scale) {
	const browser = await launchBrowser(port, 'port-differential');
	const page = await openPage(browser.endpoint);
	if (scale !== 1) await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: scale, mobile: false });
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})()` });
	const dispatch = (params) => page.send('Input.dispatchKeyEvent', params);
	return {
		engine: `Chromium ${browser.version} at ${scale}x`,
		goto: (to) => page.goto(to),
		eval: async (expression) => JSON.parse((await page.eval(`Promise.resolve(${expression}).then((v) => JSON.stringify(v))`)) ?? 'null'),
		async key(combo) {
			const { mods, name } = parseCombo(combo);
			let bits = 0;
			for (const m of mods) {
				const [key, code, vk, , bit] = modifierKeys[m];
				bits |= bit;
				await dispatch({ type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: bits });
			}
			const shift = mods.includes('shift');
			const [key, code, vk] = special[name] ?? charKey(name, shift);
			const text = !mods.some((m) => m !== 'shift') && (name.length === 1 || name === 'Return') ? (name === 'Return' ? '\r' : key) : undefined;
			await dispatch({ type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: bits, ...(text ? { text, unmodifiedText: text } : {}) });
			await dispatch({ type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: bits });
			for (const m of [...mods].reverse()) {
				const [key2, code2, vk2, , bit] = modifierKeys[m];
				bits &= ~bit;
				await dispatch({ type: 'keyUp', key: key2, code: code2, windowsVirtualKeyCode: vk2, modifiers: bits });
			}
		},
		async type(text) {
			for (const ch of text) {
				const shift = /[A-Z_]/.test(ch);
				const [key, code, vk] = charKey(ch, shift);
				const modifiers = shift ? 8 : 0;
				await dispatch({ type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text: ch, unmodifiedText: ch, modifiers });
				await dispatch({ type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
			}
		},
		async click(x, y) {
			await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
			await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
			await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
		},
		uncaught: () => page.errors,
		close: async () => { await page.close(); await browser.close(); },
	};
}

async function firefox(port, scale) {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-port-differential-'));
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
	const keys = (actions) => send('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions }] });
	return {
		engine: `Firefox ${session.capabilities.browserVersion} at ${scale}x`,
		goto: (to) => send('browsingContext.navigate', { context, url: to, wait: 'none' }),
		eval: async (expression) => {
			const result = await send('script.evaluate', { expression: `Promise.resolve(${expression}).then((v) => JSON.stringify(v))`, target: { context }, awaitPromise: true });
			if (result.type === 'exception') throw Error(result.exceptionDetails.text);
			return JSON.parse(result.result.value ?? 'null');
		},
		async key(combo) {
			const { mods, name } = parseCombo(combo);
			const shift = mods.includes('shift');
			const value = special[name]?.[3] ?? (shift ? name.toUpperCase() : name);
			const down = mods.map((m) => ({ type: 'keyDown', value: modifierKeys[m][3] }));
			const up = [...mods].reverse().map((m) => ({ type: 'keyUp', value: modifierKeys[m][3] }));
			await keys([...down, { type: 'keyDown', value }, { type: 'keyUp', value }, ...up]);
		},
		async type(text) {
			await keys([...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]));
		},
		async click(x, y) {
			await send('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
				{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
			] }] });
		},
		uncaught: () => uncaught,
		close,
	};
}

export async function openSide(kind, port, scale = 1) {
	assert.ok(port && port !== 9357 && port !== 4321, 'set a private browser control port');
	return kind === 'firefox' ? firefox(port, scale) : chromium(port, scale);
}

const frame = `document.querySelector('iframe[data-gtk-wm-app="native-session"]')`;
export const inSession = (body) => `(async () => { const f = ${frame}; const s = f && f.contentWindow.vibeosSession; if (!s) return null; ${body} })()`;

// A driver over one booted session page.
export function sessionDriver(page, slow = 1) {
	const T = (ms) => Math.round(ms * slow);
	// a line in the session log, to place kernel and program lines by step
	const mark = (text) => page.eval(`(() => { const f = ${frame}; f?.contentWindow.vibeosGtkLog?.push(${JSON.stringify('differential: ' + text)}); return true; })()`).catch(() => false);
	const sessionLog = async () => (await page.eval(`(() => { const f = ${frame}; return f ? [...(f.contentWindow.vibeosGtkLog || [])].map(String) : []; })()`)) ?? [];
	const failures = async () => {
		const log = (await sessionLog()).filter((line) => /worker sent an error| FAIL /.test(` ${line}`));
		const events = (await page.eval(`[...(window.__vibeosErrors || []), ...((${frame}?.contentWindow.__vibeosErrors) || [])]`)) ?? [];
		return [...log, ...events, ...page.uncaught().map((text) => 'uncaught: ' + text)];
	};
	const poll = async (label, read, timeout = T(30000)) => {
		const deadline = Date.now() + timeout;
		for (;;) {
			const value = await read().catch(() => null);
			if (value != null && value !== false) return value;
			if (Date.now() > deadline) throw Error(`timed out waiting for ${label}`);
			await pause(250);
		}
	};
	// The WM toplevels with a GTK pid, top of the stack last.
	const toplevels = () => page.eval(`[...document.querySelectorAll('.vo-window')].filter((e) => e.dataset.gtkPid && !e.hidden && e.offsetParent !== null).map((e) => {
		const r = e.getBoundingClientRect();
		return { pid: Number(e.dataset.gtkPid), title: e.querySelector('.vo-window-title')?.textContent ?? '', z: Number(getComputedStyle(e).zIndex) || 0, x: r.x, y: r.y, w: r.width, h: r.height, focused: e.classList.contains('vo-focused') || e.classList.contains('focused') || e.classList.contains('active') };
	}).sort((a, b) => a.z - b.z)`);
	const run = (argv, options = {}) => page.eval(inSession(`const r = await s.run(${JSON.stringify(argv)}, ${JSON.stringify(options)}); return { code: r.code, signal: r.signal, stdout: r.stdout, stderr: r.stderr };`));
	const spawnPid = (argv) => page.eval(inSession(`return s.spawn(${JSON.stringify(argv)}).pid;`));
	const exitStatus = (pid) => page.eval(inSession(`const p = [...s.kernel.procs.values()].find((p) => p.pid === ${pid}); return p ? (p.exited ? 'exited' : 'running') : 'gone';`));
	const dbus = (call) => page.eval(inSession(`
		const { DBusClient } = await import(new URL('dbus-js-client.mjs', f.contentWindow.location.href).href);
		const client = await DBusClient.connect(s.kernel.dbusRouter);
		try {
			const call = ${JSON.stringify(call)};
			const reply = await Promise.race([
				client.call(call).then((values) => ({ values })),
				new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), ${T(20000)})),
			]);
			return JSON.parse(JSON.stringify(reply, (k, v) => typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? [...v] : v));
		} catch (error) {
			return { error: error && (error.name || error.errorName || error.type), message: String(error && error.message || error) };
		} finally { client.close(); }`));
	// Recursive listing of a guest tree: type, size, sha256 of the bytes,
	// link target. Modes and times are not compared.
	const snapshot = async (root) => {
		const out = {};
		const walk = async (dir, rel) => {
			const names = await page.eval(inSession(`try { return await s.fs('list', ${JSON.stringify(dir)}); } catch { return null; }`));
			if (!names) return;
			for (const name of names) {
				if (name === '.' || name === '..') continue;
				const path = dir + '/' + name, key = rel ? rel + '/' + name : name;
				const st = await page.eval(inSession(`try { const st = await s.fs('lstat', ${JSON.stringify(path)}); return { type: st.type, size: st.size }; } catch (e) { return { error: String(e.message || e) }; }`));
				if (st?.type === 'dir') { out[key] = 'dir'; await walk(path, key); }
				else if (st?.type === 'file') {
					let bytes = await page.eval(inSession(`return Array.from(await s.fs('read', ${JSON.stringify(path)}));`));
					// the deletion time of a trash entry is the wall clock of each run
					if (bytes && name.endsWith('.trashinfo')) bytes = [...Buffer.from(Buffer.from(bytes).toString('utf8').replace(/^DeletionDate=.*$/m, 'DeletionDate=T'))];
					out[key] = 'file ' + (bytes ? createHash('sha256').update(Buffer.from(bytes)).digest('hex').slice(0, 16) + ' ' + bytes.length : 'unreadable');
				} else out[key] = JSON.stringify(st);
			}
		};
		await walk(root, '');
		return out;
	};
	const readText = (path) => page.eval(inSession(`try { return await s.fs('text', ${JSON.stringify(path)}); } catch { return null; }`));
	return { T, mark, sessionLog, failures, poll, toplevels, run, spawnPid, exitStatus, dbus, snapshot, readText };
}

export async function boot(page, url, slow = 1) {
	const d = sessionDriver(page, slow);
	await page.goto(url);
	await d.poll('the native shell to take over', () => page.eval(`performance.getEntriesByName('vibeos:shell-native').length > 0 || null`), d.T(240000));
	await d.poll('the session API', () => page.eval(inSession('await s.ready; return true;')), d.T(240000));
	// The panel, desktop and session start more toplevels after ready.
	await pause(d.T(5000));
	return d;
}

// Process tokens: the first pid seen is P1, the next P2, and so on, per side.
export function tokenizer() {
	const map = new Map();
	return (pid) => { if (!map.has(pid)) map.set(pid, 'P' + (map.size + 1)); return map.get(pid); };
}

// Compare two records step by step. Returns the summary and prints each
// differing step with both values.
// A step's windows are compared as the change it made (opened +, closed -),
// so one window left open by an earlier difference is reported once, at the
// step that caused it, and not again at every later step.
function windowDelta(record) {
	let previous = [];
	return record.map((step) => {
		if (!step || !Array.isArray(step.windows)) return step;
		const count = (list) => list.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map());
		const now = count(step.windows), before = count(previous), delta = [];
		for (const [k, n] of now) for (let i = (before.get(k) ?? 0); i < n; i++) delta.push('+' + k);
		for (const [k, n] of before) for (let i = (now.get(k) ?? 0); i < n; i++) delta.push('-' + k);
		previous = step.windows;
		return { ...step, windows: delta.sort() };
	});
}
export function compare(wasmRecord, jsRecord, log = console.log) {
	const wasm = windowDelta(wasmRecord), js = windowDelta(jsRecord);
	let equal = 0;
	const differ = [];
	const steps = Math.max(wasm.length, js.length);
	for (let i = 0; i < steps; i++) {
		const a = wasm[i], b = js[i];
		const same = JSON.stringify(a) === JSON.stringify(b);
		if (same) { equal++; log(`EQUAL ${a.step}`); continue; }
		differ.push(a?.step ?? b?.step);
		log(`DIFF ${a?.step ?? b?.step}`);
		for (const key of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
			const x = JSON.stringify(a?.[key]), y = JSON.stringify(b?.[key]);
			if (x !== y) log(`  ${key}\n    wasm: ${String(x).slice(0, 1500)}\n    js:   ${String(y).slice(0, 1500)}`);
		}
	}
	return { equal, steps, differ };
}
