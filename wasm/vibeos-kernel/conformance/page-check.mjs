// The C kernel's filesystem in a built vibeOS page: with ?kernel=c the
// native session boots to XFCE on it, Mousepad saves a file under
// /home/user and saves it again without an "Externally Modified" dialog,
// and the file is still there after a reload. Without the flag the C
// kernel's workers never start.
//
//   npm run build
//   node tooling/check-production.mjs --serve --port 4490 &
//   node wasm/vibeos-kernel/conformance/page-check.mjs --url http://127.0.0.1:4490/ [--cdp-port N] [--chrome PATH] [--js] [--drop-letter]
//
// --js runs the same steps without the flag (the JS server), to compare.
// --drop-letter leaves a letter out of the file name and of the text the
// first time they are typed (what a loaded host did), so the step has to
// notice and type them again.
//
// Starts its own headless Chromium with a throwaway profile under
// build/page-check (removed afterwards) and a DevTools port in 9531 to 9539
// that is free when it starts (or --cdp-port). Screenshots go to
// build/page-check/. Exit status 0 when every check passes.

import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../build/page-check');
const argValue = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : fallback;
};
const base = argValue('--url', 'http://127.0.0.1:4490/');
const chrome = argValue('--chrome', join(process.env.HOME, '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'));
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const NOTE = '/home/user/kernelcnote';
const NOTE_OPFS = 'kernelcnote';
const TYPED = 'savedbykernelc';
const DOCK = 6;
const DESKTOP = 7;

const portFree = (port) =>
	new Promise((ok) => {
		const probe = createServer();
		probe.once('error', () => ok(false));
		probe.listen(port, '127.0.0.1', () => probe.close(() => ok(true)));
	});
let port = Number(argValue('--cdp-port', 0));
if (port === 9357) throw new Error('port 9357 is not this check\'s');
for (let p = 9531; p <= 9539 && !port; p++) if (await portFree(p)) port = p;
if (!port) throw new Error('no free DevTools port in 9531 to 9539');

mkdirSync(out, { recursive: true });
const profile = join(out, 'profile-' + process.pid);
const browser = spawn(
	chrome,
	[
		'--headless=new',
		'--remote-debugging-address=127.0.0.1',
		'--remote-debugging-port=' + port,
		'--user-data-dir=' + profile,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		'--password-store=basic',
		'--window-size=1280,800',
		'about:blank',
	],
	{ stdio: 'ignore' }
);
const stop = async (code) => {
	browser.kill('SIGTERM');
	await Promise.race([new Promise((ok) => browser.once('exit', ok)), pause(5000)]);
	if (browser.exitCode === null && browser.signalCode === null) browser.kill('SIGKILL');
	rmSync(profile, { recursive: true, force: true });
	process.exit(code);
};

// ---- DevTools
let socket = null;
let nextId = 1;
const pending = new Map();
const workers = new Map();
const consoleLines = [];
const send = (method, params = {}, sessionId) =>
	new Promise((ok, fail) => {
		const id = nextId++;
		const timer = setTimeout(() => {
			pending.delete(id);
			fail(new Error('DevTools timeout: ' + method));
		}, 60000);
		pending.set(id, { ok, fail, timer });
		socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
	});
const evaluate = async (expression) => {
	const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
	return r.result.value;
};
const poll = async (label, read, timeout = 60000) => {
	const deadline = Date.now() + timeout;
	let last;
	while (Date.now() < deadline) {
		last = await read().catch((error) => ({ error: error.message }));
		if (last != null && last !== false && !last.error) return last;
		await pause(250);
	}
	throw new Error('timed out waiting for ' + label + ': ' + JSON.stringify(last)?.slice(0, 2000));
};
const shot = async (name) => {
	const { data } = await send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(join(out, name), Buffer.from(data, 'base64'));
	return 'wasm/vibeos-kernel/build/page-check/' + name;
};
const key = async (k, modifiers = 0) => {
	const named = {
		End: { code: 'End', keyCode: 35 },
		Enter: { code: 'Enter', keyCode: 13 },
		Escape: { code: 'Escape', keyCode: 27 },
		ArrowDown: { code: 'ArrowDown', keyCode: 40 },
		ArrowRight: { code: 'ArrowRight', keyCode: 39 },
		'/': { code: 'Slash', keyCode: 191, text: '/' },
	}[k];
	const upper = k.toUpperCase();
	const info = named ?? { code: 'Key' + upper, keyCode: upper.charCodeAt(0), text: modifiers ? undefined : k };
	const common = { key: k, code: info.code, windowsVirtualKeyCode: info.keyCode, nativeVirtualKeyCode: info.keyCode, modifiers };
	await send('Input.dispatchKeyEvent', {
		type: info.text ? 'keyDown' : 'rawKeyDown',
		...common,
		...(info.text ? { text: info.text, unmodifiedText: info.text } : {}),
	});
	await pause(40);
	await send('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
	await pause(40);
};
const click = async (x, y) => {
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
	await pause(60);
	await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
	await pause(70);
	await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
};

// ---- the page
const inSession = (body) => `(async () => {
	for (const frame of document.querySelectorAll('iframe')) {
		let session = null;
		try { session = frame.contentWindow.vibeosSession; } catch {}
		if (!session) continue;
		const daemon = frame.contentWindow.vibeosDaemon;
		${body}
	}
	return null;
})()`;
const toplevels = () =>
	evaluate(inSession('return daemon ? JSON.parse(daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json())) : null;'));
const sessionFs = (op, path, data) =>
	evaluate(inSession(`try { const v = await session.fs(${JSON.stringify(op)}, ${JSON.stringify(path)}, ${JSON.stringify(data ?? null)}); return v instanceof Uint8Array ? [...v] : v; } catch (e) { return { error: String(e.message) }; }`));
const sessionLines = () => evaluate(inSession('return session.lines.slice(-400);'));
const opfsText = (name) =>
	evaluate(`(async () => {
		try {
			const dir = await navigator.storage.getDirectory();
			return await (await (await dir.getFileHandle(${JSON.stringify(name)})).getFile()).text();
		} catch (e) { return { error: String(e.name) }; }
	})()`);
const kfsWorkers = () => [...workers.values()].filter((t) => /kfs-worker|opfs-worker|vibeos-kfs/.test(t.url + ' ' + t.title));

const boot = async (url, label) => {
	await evaluate('window.__pageCheckOld = true').catch(() => {});
	await send('Page.navigate', { url });
	await poll('the desktop to boot (' + label + ')', () =>
		evaluate('!window.__pageCheckOld && document.querySelector("#vibeos-root")?.dataset.booted === "true"')
	);
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	const started = Date.now();
	// what was still missing, for the message when the wait runs out
	let seen = null;
	const tops = await poll(
		'the native XFCE shell (' + label + ')',
		async () => {
			const state = await evaluate('window.vibeosNativeShell?.state() ?? "missing"');
			const procs = await evaluate(inSession('return session.processes();'));
			seen = { state, seconds: Math.round((Date.now() - started) / 1000) };
			if (state !== 'native' || !procs) return null;
			const names = new Set(procs.map((p) => p.name));
			const list = await toplevels();
			const panels = (list ?? []).filter((t) => t.type_hint === DOCK && t.visible);
			const desktop = (list ?? []).find((t) => t.type_hint === DESKTOP && t.visible);
			seen = { ...seen, processes: [...names], panels: panels.length, desktop: !!desktop };
			return names.has('xfce4-panel') && names.has('xfdesktop') && panels.length === 2 && desktop ? list : null;
		},
		240000
	).catch((error) => {
		throw new Error(error.message + '; last seen ' + JSON.stringify(seen));
	});
	return { seconds: ((Date.now() - started) / 1000).toFixed(1), tops };
};

const results = [];
const check = (what, ok, detail = '') => {
	results.push({ what, ok });
	console.log((ok ? 'PASS ' : 'FAIL ') + what + (detail ? ': ' + detail : ''));
};

try {
	let version = null;
	for (let i = 0; i < 100 && !version; i++) {
		await pause(150);
		version = await fetch('http://127.0.0.1:' + port + '/json/version').then((r) => r.json(), () => null);
	}
	if (!version) throw new Error('Chromium did not open DevTools on ' + port);
	const pageTarget = (await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json())).find((t) => t.type === 'page');
	socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
	await new Promise((ok, fail) => {
		socket.onopen = ok;
		socket.onerror = fail;
	});
	socket.onmessage = ({ data }) => {
		const m = JSON.parse(data);
		if (m.id && pending.has(m.id)) {
			const { ok, fail, timer } = pending.get(m.id);
			clearTimeout(timer);
			pending.delete(m.id);
			if (m.error) fail(new Error(JSON.stringify(m.error)));
			else ok(m.result);
			return;
		}
		if (m.method === 'Page.javascriptDialogOpening') console.log('     dialog: ' + m.params.type + ' ' + JSON.stringify(m.params.message).slice(0, 300));
		// the page's dedicated workers, by auto-attach
		if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'worker')
			workers.set(m.params.sessionId, m.params.targetInfo);
		if (m.method === 'Target.detachedFromTarget') workers.delete(m.params.sessionId);
		if (m.method === 'Runtime.consoleAPICalled') {
			const text = m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
			if (/native-fs|kernel/i.test(text)) consoleLines.push(text);
		}
	};
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

	const url = new URL(base);
	// --js runs the same steps on the JS server, to compare
	if (!process.argv.includes('--js')) url.searchParams.set('kernel', 'c');

	// 1. boot with the flag
	const first = await boot(url.href, '?kernel=c');
	check('?kernel=c boots the native session to XFCE (panels and desktop)', true, first.seconds + ' s after the first paint');
	const lines = (await sessionLines()) ?? [];
	const served = lines.find((l) => l.includes('served by the C kernel'));
	const fellBack = lines.find((l) => l.includes('did not start'));
	check('the C kernel serves /home/user and /tmp', !!served && !fellBack, served ?? fellBack ?? 'no native-fs line');
	check('the C kernel workers run', kfsWorkers().length >= 2, kfsWorkers().map((t) => t.url.split('/').pop()).join(', '));
	console.log('     screenshot ' + (await shot('01-kernel-c-xfce.png')));

	// 2. Mousepad, from the native Applications Menu as the shell smoke opens
	// it, saves a new file under /home/user
	const menuPath = await evaluate(`(() => {
		const apps = window.vibeosApps.list();
		const wanted = 'org.xfce.mousepad.desktop';
		const visit = (node, trail) => {
			const items = node.items.filter((item) => item !== '---');
			for (let index = 0; index < items.length; index++) {
				const item = items[index];
				const step = { index, name: typeof item === 'string' ? apps.find((app) => app.id === item)?.name ?? item : item.name };
				if (item === wanted) return [...trail, step];
				if (typeof item === 'object') {
					const found = visit(item, [...trail, step]);
					if (found) return found;
				}
			}
			return null;
		};
		return visit(window.vibeosApps.menu(), []);
	})()`);
	if (!menuPath?.length) throw new Error('Mousepad is not in the native Applications Menu');
	const menuOpen = (list) => list.find((t) => t.temp && t.visible && t.x < 60 && t.height > 40);
	const before = new Set(((await toplevels()) ?? []).map((t) => t.id));
	await click(50, 13);
	await poll('the native Applications Menu', async () => menuOpen((await toplevels()) ?? []), 15000);
	for (let depth = 0; depth < menuPath.length; depth++) {
		const step = menuPath[depth];
		if (depth === 0) for (let i = 0; i <= step.index; i++) await key('ArrowDown');
		else {
			await key('ArrowRight');
			await poll('the ' + step.name + ' submenu', async () => ((await toplevels()) ?? []).filter((t) => t.temp && t.visible).length >= depth + 1, 10000);
			for (let i = 0; i < step.index; i++) await key('ArrowDown');
		}
	}
	await key('Enter');
	const win = await poll(
		'the Mousepad window',
		async () => {
			const node = await evaluate(`(() => {
				const node = document.querySelector('.vo-window[data-gtk-program="mousepad"]');
				if (!node) return null;
				const r = node.getBoundingClientRect();
				return { title: node.querySelector('.vo-window-title')?.textContent ?? '', x: r.x, y: r.y, w: r.width, h: r.height };
			})()`);
			const fresh = ((await toplevels()) ?? []).find((t) => !before.has(t.id) && t.visible && !t.temp);
			return node && fresh ? { ...node, id: fresh.id } : null;
		},
		120000
	);
	check('the native Applications Menu (' + menuPath.map((p) => p.name).join(' > ') + ') opened Mousepad', true, '"' + win.title + '"');
	await pause(1500);
	// Under load the page can lose a typed letter on its way to Broadway (a
	// save went to ~/kerlcnote). Letters go slowly, and what was typed is read
	// back: the window title names the file a save went to, and the file
	// holds the text. A wrong name or text is typed again, at most 3 times; a
	// save that never happens still times out.
	// --drop-letter leaves out one letter the first time each of the two is
	// typed, to show the read back and the second typing work
	const dropped = new Set(process.argv.includes('--drop-letter') ? [] : [NOTE, TYPED]);
	const typeSlowly = async (text) => {
		const skip = dropped.has(text) ? -1 : text.length - 4;
		dropped.add(text);
		for (let i = 0; i < text.length; i++) {
			if (i === skip) continue;
			await key(text[i]);
			await pause(60);
		}
	};
	const center = [Math.round(win.x + win.w / 2), Math.round(win.y + win.h / 2)];
	const mousepadTitle = async () => {
		const title = await evaluate(`document.querySelector('.vo-window[data-gtk-program="mousepad"] .vo-window-title')?.textContent ?? ''`);
		return /^\*?(.+?) - Mousepad$/.exec(title)?.[1] ?? null;
	};
	const want = '~/' + NOTE.slice('/home/user/'.length);
	await click(...center);
	await pause(500);
	await typeSlowly(TYPED);
	await key('Enter');
	let savedAs = null;
	for (let attempt = 1; attempt <= 3 && savedAs !== want; attempt++) {
		if (attempt > 1) console.log('     typing lost letters: Mousepad saved ' + savedAs + ', not ' + want + '; Save As again');
		const withDialog = new Set(((await toplevels()) ?? []).map((t) => t.id));
		// Ctrl+S the first time, Ctrl+Shift+S (Save As) after
		await key(attempt === 1 ? 's' : 'S', attempt === 1 ? 2 : 2 | 8);
		const dialog = await poll('the Save As dialog', async () => ((await toplevels()) ?? []).find((t) => !withDialog.has(t.id) && t.visible), 30000);
		await pause(1500);
		if (attempt === 1) console.log('     screenshot ' + (await shot('02-save-dialog.png')) + ' (dialog ' + dialog.width + 'x' + dialog.height + ')');
		// the name field holds the last name, selected; Ctrl+A makes sure
		else await key('a', 2);
		await typeSlowly(NOTE);
		await pause(300);
		await key('Enter');
		await poll('the Save As dialog to close', async () => !((await toplevels()) ?? []).some((t) => t.id === dialog.id && t.visible), 60000);
		savedAs = await poll('the saved name in the Mousepad title', async () => {
			const name = await mousepadTitle();
			return name && !name.startsWith('Untitled') ? name : null;
		}, 60000);
	}
	check('Mousepad saved under the typed name', savedAs === want, savedAs);
	// Saves the edited file again with Ctrl+S and gives what the save wrote.
	// Mousepad compares the file's mtime with the one it saw at its last save
	// and takes any other time for an outside change: the "Externally
	// Modified" dialog is a failed check, and Save in it lets the rest run.
	let resaves = 0;
	const saveAgain = async (before) => {
		const beforeSave = new Set(((await toplevels()) ?? []).map((t) => t.id));
		await key('s', 2);
		const outside = await poll('the second save or Mousepad\'s "Externally Modified" dialog', async () => {
			const fresh = ((await toplevels()) ?? []).find((t) => !beforeSave.has(t.id) && t.visible && /Externally Modified/.test(t.title ?? ''));
			if (fresh) return fresh;
			const text = await sessionFs('text', NOTE);
			return typeof text === 'string' && text !== before ? { saved: true } : null;
		}, 60000);
		resaves++;
		check('save ' + (resaves + 1) + ' of the same file is not taken for an outside change', !!outside.saved, outside.saved ? '' : 'Mousepad: "' + outside.title + '"');
		if (!outside.saved) {
			console.log('     screenshot ' + (await shot('03-externally-modified.png')));
			// Save is the last of the dialog's three buttons, bottom right
			await click(Math.round(outside.x + outside.width - 90), Math.round(outside.y + outside.height - 18));
		}
		return poll('the save to reach the C kernel', async () => {
			const text = await sessionFs('text', NOTE);
			return typeof text === 'string' && text !== before ? text : null;
		}, 60000);
	};
	let saved = null;
	for (let attempt = 1; attempt <= 3; attempt++) {
		saved = await poll('the save to reach the C kernel', async () => {
			const text = await sessionFs('text', NOTE);
			return typeof text === 'string' ? text : null;
		}, 60000);
		// a save is one write, but give a slow one time to finish
		for (let i = 0; i < 20 && !saved.includes(TYPED); i++) {
			await pause(500);
			const text = await sessionFs('text', NOTE);
			if (typeof text === 'string') saved = text;
		}
		if (saved.includes(TYPED)) break;
		if (attempt === 3) break;
		console.log('     typing lost letters: the file holds ' + JSON.stringify(saved) + '; typing the text again');
		await click(...center);
		await pause(300);
		await key('a', 2);
		await typeSlowly(TYPED);
		await key('Enter');
		saved = await saveAgain(saved);
	}
	// one more save of the same file, whatever happened above: the second
	// save is the one that used to meet "Externally Modified"
	if (saved.includes(TYPED)) {
		await click(...center);
		await pause(300);
		await key('End', 2);
		await key('z');
		await pause(300);
		saved = await saveAgain(saved);
	}
	check('Mousepad saved ' + NOTE, typeof saved === 'string' && saved.includes(TYPED), JSON.stringify(saved));
	const stored = await poll('the save to reach OPFS', async () => {
		const text = await opfsText(NOTE_OPFS);
		return typeof text === 'string' && text.includes(TYPED) ? text : null;
	});
	check('the saved bytes are in the OPFS home store', stored === saved, JSON.stringify(stored));
	console.log('     screenshot ' + (await shot('03-mousepad-saved.png')));

	// 3. a reload keeps it
	const second = await boot(url.href, 'reload with ?kernel=c');
	check('after a reload the session boots to XFCE again', true, second.seconds + ' s');
	const again = await sessionFs('text', NOTE);
	check('after the reload the C kernel reads the saved file', again === saved, JSON.stringify(again));
	if (again !== saved) {
		// what the C kernel and OPFS hold for the file, to see why
		const journal = await evaluate(`(async () => {
			const dir = await navigator.storage.getDirectory();
			const text = async (name) => { try { return await (await (await dir.getFileHandle(name)).getFile()).text(); } catch (e) { return String(e.name); } };
			const meta = await text('.vibeos-inodes.json');
			let entry = null;
			try { entry = JSON.parse(meta).entries[${JSON.stringify(NOTE_OPFS)}] ?? JSON.parse(meta).entries['/' + ${JSON.stringify(NOTE_OPFS)}] ?? 'none'; } catch (e) { entry = 'unparsed: ' + meta.slice(0, 200); }
			const names = [];
			for await (const name of dir.keys()) names.push(name);
			return { entry, names };
		})()`);
		console.log('     C stat: ' + JSON.stringify(await sessionFs('stat', NOTE)));
		console.log('     OPFS: ' + JSON.stringify(journal));
	}
	const lines2 = (await sessionLines()) ?? [];
	check('after the reload the C kernel serves again', lines2.some((l) => l.includes('served by the C kernel')));
	console.log('     screenshot ' + (await shot('04-after-reload.png')));

	// 4. without the flag the C kernel stays out
	const third = await boot(base, 'no flag');
	await pause(2000);
	const lines3 = (await sessionLines()) ?? [];
	check(
		'without the flag the JS server serves and no C worker starts',
		kfsWorkers().length === 0 && !lines3.some((l) => l.includes('served by the C kernel')),
		third.seconds + ' s; workers ' + kfsWorkers().length
	);
	const jsRead = await sessionFs('text', NOTE);
	check('without the flag the JS server reads the same file', jsRead === saved, JSON.stringify(jsRead));
} catch (error) {
	console.log('FAIL ' + (error?.stack ?? error));
	results.push({ what: 'run', ok: false });
	await shot('failure.png').then((p) => console.log('     screenshot ' + p), () => undefined);
}
// the session log of the last page, pass or fail
const finalLines = await sessionLines().catch(() => null);
if (finalLines) writeFileSync(join(out, 'session-log.txt'), finalLines.join('\n'));
const failed = results.filter((r) => !r.ok).length;
console.log('page-check: ' + (results.length - failed) + '/' + results.length + ' pass');
await stop(failed ? 1 : 0);
