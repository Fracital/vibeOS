// Real Chromium verification of the Xfce Panel (native) and Xfce Session
// (native) apps: upstream xfce4-panel and xfce4-session on wasm32 inside vibeOS
// windows (src/dom/nativeGtk.ts). Opens both apps from the applications menu,
// drives the panel's tasklist, clock and Applications Menu with trusted CDP
// input through the vibeOS window, changes the panel size through xfconfd and
// checks it after reloading vibeOS, logs out of the session through upstream
// xfce4-session-logout and its dialog, and checks that closing each window
// ends every runtime worker. The XFCE applications (Thunar, Mousepad,
// Terminal, Application Finder, Xfce Settings, Notifications) run in the
// shared vibeOS session (src/dom/nativeSession.ts) and are checked by
// tooling/smoke-vibeos-native.mjs; here only their "Native runtime not
// built" message without a staged runtime. Needs the staged runtimes
// (tooling/stage-native.mjs), a dev or preview server and a Chromium with CDP:
//
//   VIBEOS_TEST_URL=http://127.0.0.1:4355/ VIBEOS_CDP_PORT=9418 node tooling/smoke-native-xfce.mjs
//
// The checks read broadwayd's own toplevel registry in the frame
// (broadway_wasm_toplevels_json ()), xfconf-query and the runtime logs.
// Screenshots go to .parity/vibeos-native/.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const cdpUrl = 'http://127.0.0.1:' + (process.env.VIBEOS_CDP_PORT ?? '9357');
const shots = join(dirname(dirname(fileURLToPath(import.meta.url))), '.parity/vibeos-native');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const panelUrl = '/native/xfce-panel/';
const sessionUrl = '/native/xfce-session/';
const desktopUrl = '/native/xfce-desktop/';
const xfdesktopUrl = '/native/xfdesktop/';
const width = 1280;
const height = 800;
// GDK_WINDOW_TYPE_HINT_DOCK
const DOCK = 6;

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
			await pause(150);
		}
		throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)}`);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, button = 'left') {
		const buttons = {left: 1, right: 2}[button];
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, buttons, clickCount: 1});
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1});
	}
	async drag(from, to, steps = 8) {
		await this.move(from.x, from.y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1});
		for(let i = 1; i <= steps; i++){
			const x = from.x + (to.x - from.x) * i / steps;
			const y = from.y + (to.y - from.y) * i / steps;
			await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, button: 'left', buttons: 1});
			await pause(30);
		}
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1});
	}
	async double(x, y) {
		await this.move(x, y);
		await pause(60);
		for(const clickCount of [1, 2]){
			await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount});
			await pause(50);
			await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount});
			await pause(50);
		}
	}
	// one key as Chromium delivers a keystroke: KEY is a DOM key name or one
	// letter, digit or space; MODS a CDP modifier mask (2 Ctrl)
	async key(key, mods = 0) {
		const named = {Enter: ['Enter', 13, '\r'], Home: ['Home', 36], End: ['End', 35], Backspace: ['Backspace', 8], Escape: ['Escape', 27], F2: ['F2', 113]}[key];
		const [code, keyCode, text] = named ?? [/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /[0-9]/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : '', key.toUpperCase().charCodeAt(0), key];
		const base = {key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: mods};
		const typed = text != null && !(mods & 2);
		await this.send('Input.dispatchKeyEvent', {type: typed ? 'keyDown' : 'rawKeyDown', ...base, ...(typed ? {text, unmodifiedText: text} : {})});
		await pause(30);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base});
		await pause(30);
	}
	async type(text) {
		for(const ch of text)await this.key(ch === '\n' ? 'Enter' : ch);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return '.parity/vibeos-native/' + name;
	}
}

// the worker threads that really run: Chromium names each dedicated worker's
// thread "DedicatedWorker"; the renderer process ids come from the browser
// target (SystemInfo.getProcessInfo). DevTools can keep listing a worker
// target after its thread has ended, so a close is judged by the threads.
// Linux only (/proc); elsewhere the count is null and only targets are checked.
let browserSession;
// the worker threads of this browser's renderers: thread id to CPU ticks
const workerThreadTicks = async () => {
	if(!existsSync('/proc/self/task'))return null;
	if(browserSession == null){
		const version = await (await fetch(cdpUrl + '/json/version')).json();
		browserSession = await Session.connect(version.webSocketDebuggerUrl);
	}
	const {processInfo} = await browserSession.send('SystemInfo.getProcessInfo');
	const ticks = new Map();
	for(const info of processInfo.filter((e) => e.type === 'renderer')){
		try {
			for(const task of readdirSync(`/proc/${info.id}/task`)){
				try {
					const dir = `/proc/${info.id}/task/${task}`;
					if(readFileSync(`${dir}/comm`, 'utf8').trim() !== 'DedicatedWorker')continue;
					const stat = readFileSync(`${dir}/stat`, 'utf8');
					const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
					ticks.set(`${info.id}/${task}`, Number(fields[11]) + Number(fields[12]));
				} catch {}
			}
		} catch {}
	}
	return ticks;
};
const workerThreads = async () => (await workerThreadTicks())?.size ?? null;

const errors = [];
const contexts = new Map();
const workers = new Map();
let page;
let tab;
const pass = (line) => console.log('PASS ' + line);

const titled = (list, title) => list.find((t) => t.title === title);
const panels = (list) => list.filter((t) => t.title === 'xfce4-panel' && t.type_hint === DOCK && t.visible).sort((a, b) => a.y - b.y);
const fresh = (list, before) => list.filter((t) => t.visible && !before.some((b) => b.id === t.id));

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
	// dedicated workers (program workers, their pthreads, the bus and xfconfd
	// pthreads) attach as flattened child sessions; a worker that ends detaches
	tab.on((message) => {
		if(message.method === 'Target.attachedToTarget'){
			const {sessionId, targetInfo} = message.params;
			if(targetInfo.type !== 'worker')return;
			if(targetInfo.url.includes('/native/'))workers.set(sessionId, {url: targetInfo.url, title: targetInfo.title, targetId: targetInfo.targetId, at: Date.now(), alive: true});
			void tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
		}
		if(message.method === 'Target.detachedFromTarget' && workers.has(message.params.sessionId))workers.get(message.params.sessionId).alive = false;
	});
	await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
	await tab.send('Page.enable');
	await tab.send('Runtime.enable');
	await tab.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});

	const boot = async () => {
		await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot');
		await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		assert.equal(await tab.eval('crossOriginIsolated'), true, 'vibeOS page must be cross-origin isolated');
	};
	await tab.send('Page.navigate', {url: origin});
	await boot();
	// a fresh xfconfd store for the panel, so the run does not depend on an earlier one
	await tab.eval(`new Promise((resolve) => { const r = indexedDB.deleteDatabase('/home/xfce/.config'); r.onsuccess = r.onerror = r.onblocked = () => resolve(true); })`);

	// the combined desktop and xfdesktop are optional: each is tested when it
	// is staged
	const staged = async (base) => ((await fetch(new URL(base + 'manifest.json', origin))).headers.get('content-type') ?? '').includes('json');
	const desktopStaged = await staged(desktopUrl);
	const xfdesktopStaged = await staged(xfdesktopUrl);
	const optional = [[desktopUrl, desktopStaged], [xfdesktopUrl, xfdesktopStaged]].filter(([, on]) => on).map(([base]) => base);
	for(const base of [panelUrl, sessionUrl, ...optional]){
		const response = await fetch(new URL(base + 'manifest.json', origin));
		assert.ok((response.headers.get('content-type') ?? '').includes('json'), `${base}manifest.json is not staged: run node tooling/stage-native.mjs after the native build`);
		const manifest = await response.json();
		const entry = await fetch(new URL(base + manifest.entry, origin));
		assert.equal(entry.status, 200);
		const headers = {coop: entry.headers.get('cross-origin-opener-policy'), coep: entry.headers.get('cross-origin-embedder-policy')};
		assert.deepEqual(headers, {coop: 'same-origin', coep: 'credentialless'}, `${base}${manifest.entry} isolation headers`);
		const wasm = await fetch(new URL(base + manifest.modules[1], origin), {method: 'HEAD'});
		assert.equal(wasm.headers.get('content-type'), 'application/wasm', `${manifest.modules[1]} content type`);
		const bytes = manifest.files.reduce((sum, e) => sum + e.bytes, 0);
		pass(`staged ${manifest.app} runtime served: ${manifest.files.length + 1} files (${(bytes / 1024 / 1024).toFixed(2)} MiB) listed with SHA-256 in ${base}manifest.json; ${manifest.entry} has COOP same-origin and COEP credentialless, ${manifest.modules[1]} is application/wasm`);
	}

	// the freedesktop menu (src/dom/appRegistry.ts) files native programs under
	// their upstream categories, and the runtimes under Development
	const menuPaths = {
		'Thunar (native)': ['Accessories', 'Thunar File Manager'],
		'Terminal (native)': ['System', 'Xfce Terminal'],
		'Mousepad (native)': ['Accessories', 'Mousepad'],
		'Xfce Settings (native)': ['Settings', 'Settings Manager (native)'],
		'Application Finder (native)': ['Accessories', 'Application Finder'],
		'Notifications (native)': ['Settings', 'Notifications'],
	};
	const menuPath = (label) => menuPaths[label] ?? ['Development', label];
	const openFromMenu = async (label, appId) => {
		await tab.eval(`(() => {
			const menu = document.querySelector('.vo-application-menu');
			if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
			for(const label of ${JSON.stringify(menuPath(label))}){
				const entry = [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
					.find(node => node.querySelector(':scope > .vo-menu-item > span')?.textContent === label);
				if(!entry)throw Error('menu entry missing: ' + label);
				entry.querySelector(':scope > .vo-menu-item').click();
			}
		})()`);
		return tab.until(`(() => {
			const wins = [...document.querySelectorAll('.vo-window[data-app-id=${JSON.stringify(appId)}]')];
			return wins.length ? wins[wins.length - 1].dataset.windowId : null;
		})()`, label + ' window');
	};
	const windowSelector = (id) => `document.querySelector('.vo-window[data-window-id="${id}"]')`;
	const waitState = async (win, wanted, label, timeout = 120000) => {
		const state = await tab.until(`(() => { const s = ${win}?.querySelector('.vo-native-gtk')?.dataset.nativeState; return s === ${JSON.stringify(wanted)} || s === 'missing' || s === 'error' ? s : null; })()`, label, timeout);
		assert.equal(state, wanted, `${label}: ${await tab.eval(`${win}?.querySelector('.vo-native-gtk-status')?.textContent`)}`);
	};
	const frameOf = async (base) => {
		const tree = await tab.send('Page.getFrameTree');
		const frameId = (tree.frameTree.childFrames ?? []).find((entry) => entry.frame.url.includes(base))?.frame.id;
		assert.ok(frameId, `${base} frame not found in the frame tree`);
		const context = () => [...contexts.values()].find((entry) => entry.auxData?.frameId === frameId && entry.auxData?.isDefault)?.id;
		// never fall back to the desktop page's context
		const contextId = async () => {
			const deadline = Date.now() + 15000;
			while(Date.now() < deadline){
				const id = context();
				if(id)return id;
				await pause(100);
			}
			const tree = await tab.send('Page.getFrameTree');
			const state = await tab.eval(`[...document.querySelectorAll('.vo-native-gtk')].map(e => e.dataset.nativeState + ': ' + (e.querySelector('.vo-native-gtk-status p')?.textContent ?? ''))`);
			throw Error(`${base} frame ${frameId} has no execution context; frames ${JSON.stringify((tree.frameTree.childFrames ?? []).map((e) => [e.frame.id, e.frame.url]))}; apps ${JSON.stringify(state)}; contexts ${JSON.stringify([...contexts.values()].map((e) => [e.id, e.auxData?.frameId]))}`);
		};
		const until = async (expression, label, timeout) => {
			await contextId();
			return tab.until(expression, label, timeout, context);
		};
		const evalIn = async (expression) => tab.eval(expression, await contextId());
		const toplevels = async () => JSON.parse(await evalIn('window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
		const waitTop = async (predicate, label, timeout = 30000) => {
			const deadline = Date.now() + timeout;
			let last = [];
			while(Date.now() < deadline){
				last = await toplevels();
				const hit = predicate(last);
				if(hit)return hit;
				await pause(150);
			}
			throw Error(`Timeout waiting for ${label}: ${JSON.stringify(last)}`);
		};
		return {until, evalIn, toplevels, waitTop};
	};
	const frameRect = (win) => tab.eval(`(() => { const r = ${win}.querySelector('.vo-native-gtk-frame').getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; })()`);
	const runtimeWorkers = (base) => [...workers.entries()].filter(([, e]) => e.alive && e.url.includes(base)).map(([id]) => id);
	// closes the window and waits until the browser runs no more worker
	// threads than before the app opened (baseline), and until the worker
	// targets of the frame page and of running processes have detached. For a
	// runtime with a process kernel, each proc-worker.js target is matched to
	// its process in spawn order; a target of a process that had exited (and
	// been terminated by the kernel) before the close may stay listed by
	// DevTools without a thread, which is reported, not failed.
	// close: how the window goes away (its close button by default; a program
	// that exits takes its window with it)
	const closeAndCheck = async (win, base, frame, kernel, since, baseline, close = () => tab.eval(`${win}.querySelector('.vo-window-close').click()`)) => {
		// workers of this window only: an earlier window's stale targets are not
		// part of it
		const before = runtimeWorkers(base).filter((id) => workers.get(id).at >= since);
		const byScript = {};
		for(const id of before){
			const name = workers.get(id).url.replace(/^.*\//, '').replace(/\?.*$/, '');
			byScript[name] = (byScript[name] ?? 0) + 1;
		}
		assert.ok(before.length >= 1, `no live ${base} worker before close`);
		const threadsOpen = await workerThreads();
		const procs = kernel ? await frame.evalIn(`[...(${kernel}?.procs?.values() ?? [])].sort((a, b) => a.pid - b.pid).map(p => ({pid: p.pid, name: p.name, exited: p.exited}))`) : [];
		const procTargets = [...workers.entries()].filter(([, e]) => e.url.startsWith(new URL(base + 'proc-worker.js', origin).href) && e.at >= since).map(([id]) => id);
		const exitedBefore = new Map();
		procTargets.forEach((id, i) => {
			if(procs[i]?.exited)exitedBefore.set(id, `${procs[i].name}[${procs[i].pid}]`);
		});
		await close();
		await tab.until(`!${win} && !document.querySelector('iframe[src*="${base}"]')`, 'window and frame removed', 60000);
		const closedAt = Date.now();
		const leftover = async () => {
			const {targetInfos} = await tab.send('Target.getTargets');
			const live = new Set(targetInfos.map((e) => e.targetId));
			return before.filter((id) => workers.get(id).alive && live.has(workers.get(id).targetId));
		};
		let left = await leftover();
		let threads = await workerThreads();
		// thread teardown lags on a loaded machine: targets get 30 s, threads 60 s
		while((Date.now() - closedAt < 30000 && left.some((id) => !exitedBefore.has(id))) || (Date.now() - closedAt < 60000 && threads != null && threads > baseline)){
			await pause(250);
			left = await leftover();
			threads = await workerThreads();
		}
		const closeMs = Date.now() - closedAt;
		assert.deepEqual(left.filter((id) => !exitedBefore.has(id)).map((id) => workers.get(id).url), [], `${base} worker targets of running processes or of the frame page attached 30 s after close`);
		// Chromium can take minutes to reclaim the thread of a worker the
		// kernel terminated when its process exited, before the close; such a
		// thread sleeps without CPU and DevTools still lists its target. That
		// is reported. Any other thread left over fails.
		let parked = '';
		if(threads != null && threads > baseline && left.length > 0){
			const first = await workerThreadTicks();
			await pause(3000);
			const second = await workerThreadTicks();
			const busy = [...second].filter(([tid, cpu]) => cpu - (first.get(tid) ?? 0) > 1);
			threads = second.size;
			if(busy.length === 0)parked = `; ${threads - baseline} thread(s) above the baseline still parked without CPU, of the worker(s) of ${left.map((id) => exitedBefore.get(id)).join(', ')}, which the kernel terminated when the process exited before the close (Chromium reclaims them later)`;
		}
		if(threads != null && !parked)assert.ok(threads <= baseline, `${threads} worker threads run 60 s after close, ${baseline} before the app opened`);
		const scripts = Object.entries(byScript).map(([name, n]) => `${n} ${name}`).join(', ');
		const threadText = threads == null ? '' : `; worker threads in the browser ${threadsOpen} -> ${threads} (baseline ${baseline})`;
		const stale = parked || (left.length ? `; DevTools still lists ${left.length} target(s) of ${left.map((id) => exitedBefore.get(id)).join(', ')}, processes that had exited before the close, without a running thread` : '');
		return `${before.length} runtime worker targets (${scripts}) within ${closeMs} ms${threadText}${stale}`;
	};
	const hostFailures = (frame) => frame.evalIn(`(window.vibeosGtkLog || []).filter(e => /^(vibeos-host|vibeos-panel|vibeos-desktop|vibeos-settings|vibeos-thunar|vibeos-mousepad|vibeos-terminal-gtk|session-page|desktop-page|appfinder-page|notifyd-page|kernel|vibeos-gtk\\[[^\\]]*\\]): FAIL\\b/.test(e) || /Aborted|RuntimeError/.test(e))`);

	// 1. the panel renders inside the vibeOS window
	const openPanel = async (label) => {
		const started = Date.now();
		const since = started;
		const baseline = await workerThreads();
		const id = await openFromMenu('Xfce Panel (native)', 'native-xfce-panel');
		const win = windowSelector(id);
		await waitState(win, 'running', label);
		const frame = await frameOf(panelUrl);
		const isolation = await frame.until(`[...(window.vibeosClients?.keys() ?? [])].some(k => /^xfce4-panel(\\[\\d+\\])?$/.test(k)) && ({isolated: crossOriginIsolated, sab: typeof SharedArrayBuffer === 'function', panel: true})`, 'frame state');
		assert.deepEqual(isolation, {isolated: true, sab: true, panel: true}, 'panel frame isolation');
		const rect = await frameRect(win);
		const list = await frame.waitTop((l) => {
			const top = panels(l)[0];
			return panels(l).length === 2 && top.x === 0 && top.y === 0 && Math.abs(top.width - rect.w) <= 1 && panels(l)[1].width > 100 && titled(l, 'GTK demo window')?.visible ? l : null;
		}, 'both panels laid out, panel-1 across the frame at (0,0), and the GTK demo window', 120000);
		return {win, frame, rect, list, since, baseline, ms: Date.now() - started};
	};
	let panel = await openPanel('Xfce Panel (native) start');
	let [top, bottom] = panels(panel.list);
	const demo = titled(panel.list, 'GTK demo window');
	assert.equal(top.client, bottom.client, 'both panels belong to one xfce4-panel client');
	assert.notEqual(top.client, demo.client, 'the GTK window is another client');
	assert.match((await panel.frame.evalIn('(window.vibeosGtkLog || []).join("\\n")')), /vibeos-panel: xfconfd ready, xfce4-panel \/configver=2/);
	const winRect = await tab.eval(`(() => { const r = ${panel.win}.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height}; })()`);
	await pause(500);
	pass(`menu Development > Xfce Panel (native) opened a ${winRect.w}x${winRect.h} vibeOS window (${panel.ms} ms): panel-1 ${top.width}x${top.height} at (0,0) spans the ${panel.rect.w}x${panel.rect.h} frame, panel-2 ${bottom.width}x${bottom.height} at (${bottom.x},${bottom.y}), both DOCK toplevels of Broadway client ${top.client}; "GTK demo window" is client ${demo.client}; xfconfd served configver 2; screenshot ${await tab.shot('01-panel.png')}`);

	// 2. tasklist: through the vibeOS window, minimize and restore the demo window
	const at = (x, y) => [panel.rect.x + x, panel.rect.y + y];
	const row = Math.floor(top.height / 2);
	await tab.click(...at(200, row));
	let list = await panel.frame.waitTop((l) => {
		const d = titled(l, 'GTK demo window');
		return d && (!d.visible || d.focused) ? l : null;
	}, 'the tasklist to act on "GTK demo window"');
	if(titled(list, 'GTK demo window').visible){
		// it was not the active window: the first click activated it
		await tab.click(...at(200, row));
		list = await panel.frame.waitTop((l) => (!titled(l, 'GTK demo window').visible ? l : null), 'the tasklist to minimize the window');
	}
	await pause(300);
	const minimizedShot = await tab.shot('02-tasklist-minimized.png');
	const focus = await tab.eval(`({active: ${panel.win}.classList.contains('vo-active'), frameFocused: document.activeElement === ${panel.win}.querySelector('.vo-native-gtk-frame')})`);
	assert.deepEqual(focus, {active: true, frameFocused: true}, 'vibeOS window focus after clicking the panel');
	await tab.click(...at(200, row));
	await panel.frame.waitTop((l) => (titled(l, 'GTK demo window').visible ? l : null), 'the tasklist to restore the window');
	pass(`tasklist (libxfce4windowing Broadway backend) through the vibeOS window: clicking "GTK demo window" minimized it (broadwayd visible=false) and a second click restored it; vibeOS window active with the frame focused; screenshot ${minimizedShot}`);

	// 3. clock: a click opens the calendar, a second click closes it
	let before = await panel.frame.toplevels();
	const clockX = panel.rect.w - 115;
	await tab.click(...at(clockX, row));
	list = await panel.frame.waitTop((l) => (fresh(l, before).find((t) => t.x > panel.rect.w / 2 && t.height > 100) ? l : null), 'the clock calendar');
	const calendar = fresh(list, before).find((t) => t.x > panel.rect.w / 2 && t.height > 100);
	await pause(400);
	const calendarShot = await tab.shot('03-clock-calendar.png');
	await tab.click(...at(clockX, row));
	await panel.frame.waitTop((l) => (!l.some((t) => t.id === calendar.id && t.visible) ? l : null), 'the calendar to close');
	pass(`clock plugin opened its ${calendar.width}x${calendar.height} calendar at (${calendar.x},${calendar.y}) inside the frame and closed it on a second click; screenshot ${calendarShot}`);

	// 4. Applications Menu (garcon): opens on a click, Escape closes it
	before = await panel.frame.toplevels();
	await tab.click(...at(50, row));
	list = await panel.frame.waitTop((l) => (fresh(l, before).find((t) => t.temp && t.x < 60 && t.height > 40) ? l : null), 'the Applications Menu');
	const menu = fresh(list, before).find((t) => t.temp && t.x < 60 && t.height > 40);
	await tab.move(...at(menu.x + 40, menu.y + 23));
	const submenu = await panel.frame.waitTop((l) => l.find((t) => t.temp && t.visible && t.id !== menu.id && t.x > menu.x + menu.width / 2), 'the Settings submenu');
	await pause(400);
	const menuShot = await tab.shot('04-applications-menu.png');
	// broadwayd sends keys to the focused toplevel, not to a popup menu, so
	// the menu closes the GTK way for a pointer grab: a click outside it
	await tab.click(...at(50, row));
	await panel.frame.waitTop((l) => (!l.some((t) => (t.id === menu.id || t.id === submenu.id) && t.visible) ? l : null), 'a click outside to close the menu');
	pass(`Applications Menu (garcon-gtk3) opened a ${menu.width}x${menu.height} menu and its ${submenu.width}x${submenu.height} Settings submenu on hover; a click on the menu button closed both; screenshot ${menuShot}`);

	// 4b. launching from the menu: About Xfce (the middle item) runs upstream
	// xfce4-about as a process of the runtime's kernel, when the staged panel
	// links the process runtime
	const hasKernel = await panel.frame.evalIn('window.vibeosPanel.kernel != null');
	if(hasKernel){
		before = await panel.frame.toplevels();
		await tab.click(...at(50, row));
		// GTK maps the same menu window again
		const again = await panel.frame.waitTop((l) => l.find((t) => t.temp && t.visible && t.x < 60 && t.height > 40), 'the Applications Menu again');
		const middle = again.y + Math.round(again.height / 2);
		await tab.move(...at(again.x + 40, middle));
		await pause(200);
		before = await panel.frame.toplevels();
		await tab.click(...at(again.x + 40, middle));
		const about = await panel.frame.waitTop((l) => fresh(l, before).find((t) => !t.temp && t.width > 300 && t.height > 200), 'the xfce4-about window', 60000);
		const proc = await panel.frame.until(`(() => { const p = [...window.vibeosPanel.kernel.procs.values()].find(e => e.name === 'xfce4-about' && !e.exited); return p ? {pid: p.pid, ppid: p.ppid} : null; })()`, 'the xfce4-about process', 10000);
		await pause(800);
		pass(`About Xfce in the panel's Applications Menu, clicked through the vibeOS window, started upstream xfce4-about as process ${proc.pid} (child of ${proc.ppid}) in its own worker; its "${about.title}" window is ${about.width}x${about.height} on the same Broadway display; screenshot ${await tab.shot('04b-menu-launch-about.png')}`);
	}else{
		console.log('INFO the staged panel has no process kernel: launching from the menu is not checked');
	}

	// 5. xfconf: change the panel size through xfconfd, which saves to IndexedDB
	const xfconfQuery = (frame, args) => frame.evalIn(`window.vibeosPanel.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n').trim(), stderr: r.stderr.join('\\n')}))`);
	const sizeBefore = await xfconfQuery(panel.frame, ['-c', 'xfce4-panel', '-p', '/panels/panel-1/size']);
	assert.equal(sizeBefore.code, 0, JSON.stringify(sizeBefore));
	const set = await xfconfQuery(panel.frame, ['-c', 'xfce4-panel', '-p', '/panels/panel-1/size', '-s', '40']);
	assert.equal(set.code, 0, JSON.stringify(set));
	list = await panel.frame.waitTop((l) => (panels(l)[0]?.height >= 40 ? l : null), 'panel-1 to grow to size 40');
	const channel = '/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml';
	const savedAt = Date.now();
	await panel.frame.until(`/<property name="size" type="uint" value="40"\\/>/.test(window.vibeosPanel.processes.xfconfd.readFile(${JSON.stringify(channel)}) || '')`, 'xfconfd to write the channel', 20000);
	assert.equal(await panel.frame.evalIn('window.vibeosPanel.processes.xfconfd.sync()'), null, 'IDBFS sync');
	await pause(300);
	pass(`xfconf-query -c xfce4-panel -p /panels/panel-1/size -s 40 resized the live panel (size ${sizeBefore.stdout} -> 40, panel-1 ${top.height} -> ${panels(list)[0].height} px); xfconfd wrote ${channel} after ${Date.now() - savedAt} ms and it is synced to IndexedDB; screenshot ${await tab.shot('05-xfconf-size-40.png')}`);

	// 6. reload vibeOS and open the panel again: the size is still 40
	const oldWorkers = runtimeWorkers(panelUrl);
	await tab.eval('window.vibeosSmokeOldPage = true');
	await tab.send('Page.reload', {ignoreCache: false});
	await tab.until('!window.vibeosSmokeOldPage && document.readyState !== "loading"', 'the reloaded document');
	await boot();
	const reloadDeadline = Date.now() + 15000;
	while(Date.now() < reloadDeadline && oldWorkers.some((id) => workers.get(id).alive))await pause(100);
	assert.deepEqual(oldWorkers.filter((id) => workers.get(id).alive), [], 'panel workers of the old page alive after reload');
	const reloadWorkers = oldWorkers.length;
	panel = await openPanel('Xfce Panel (native) after reload');
	const sizeReloaded = await xfconfQuery(panel.frame, ['-c', 'xfce4-panel', '-p', '/panels/panel-1/size']);
	assert.equal(sizeReloaded.stdout, '40', `size after reload: ${JSON.stringify(sizeReloaded)}`);
	list = await panel.frame.waitTop((l) => (panels(l)[0]?.height >= 40 ? l : null), 'panel-1 at size 40 after the reload');
	await pause(400);
	pass(`reloading vibeOS (${reloadWorkers} runtime workers ended with the old page) and reopening the app: xfconfd loaded /panels/panel-1/size=40 from IndexedDB and panel-1 is ${panels(list)[0].height} px high; screenshot ${await tab.shot('06-reload-persisted.png')}`);
	assert.deepEqual(await hostFailures(panel.frame), [], 'panel host failures');

	// 7. close: every panel worker ends
	const panelWorkers = await closeAndCheck(panel.win, panelUrl, panel.frame, 'window.vibeosPanel.kernel', panel.since, panel.baseline);
	pass(`closing the Xfce Panel (native) window removed the frame and ended all ${panelWorkers}: xfce4-panel, xfce4-about, the GTK demo window, their pthreads, and the bus and xfconfd pthreads`);

	// 8. session: xfce4-session starts its minimal session
	const sessionStarted = Date.now();
	const sessionSince = sessionStarted;
	const sessionBaseline = await workerThreads();
	const sessionId = await openFromMenu('Xfce Session (native)', 'native-xfce-session');
	const sessionWin = windowSelector(sessionId);
	await waitState(sessionWin, 'running', 'Xfce Session (native) start');
	const session = await frameOf(sessionUrl);
	const sessionLog = (re) => `(window.vibeosSessionLog || []).some(l => ${re}.test(l))`;
	await session.until(sessionLog('/xfconfd ready/'), 'xfconfd', 60000);
	await session.until(sessionLog('/^xsmp-client\\[\\d+\\]: client: SaveYourself 1 /'), 'the session client to register', 120000);
	const pid = await session.evalIn('window.vibeosSession.pid');
	const toolbarText = await tab.until(`(() => { const t = ${sessionWin}.querySelector('.vo-native-gtk-toolbar span')?.textContent; return t && t.includes('running') ? t : null; })()`, 'toolbar status');
	await pause(500);
	pass(`menu Development > Xfce Session (native) started xfce4-session as pid ${pid} in its own worker (${Date.now() - sessionStarted} ms): xfconfd serves the xfce4-session channel, the session's XSMP client registered and answered SaveYourself; toolbar "${toolbarText}"; screenshot ${await tab.shot('07-session-running.png')}`);

	// 9. Log Out... runs upstream xfce4-session-logout; xfce4-session shows its dialog
	const logoutButton = await tab.eval(`(() => { const b = [...${sessionWin}.querySelectorAll('.vo-native-gtk-toolbar button')].find(e => e.textContent === 'Log Out...'); const r = b.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: b.disabled}; })()`);
	assert.equal(logoutButton.disabled, false, 'Log Out... button enabled while the session runs');
	before = await session.toplevels();
	await tab.click(logoutButton.x, logoutButton.y);
	let dialog = await session.waitTop((l) => fresh(l, before).find((t) => t.modal && t.width > 200 && t.height > 100), 'the logout dialog', 60000);
	// the dialog can appear at (0,0) and be centred a moment later: click where it settled
	let settled = 0;
	for(const deadline = Date.now() + 10000; settled < 3 && Date.now() < deadline;) {
		await pause(400);
		const now = (await session.toplevels()).find((t) => t.id === dialog.id);
		settled = now && now.x === dialog.x && now.y === dialog.y ? settled + 1 : 0;
		if(now)dialog = now;
	}
	await pause(500);
	const dialogShot = await tab.shot('08-session-logout-dialog.png');
	pass(`Log Out... ran upstream xfce4-session-logout, and xfce4-session showed its modal logout dialog ${dialog.width}x${dialog.height} at (${dialog.x},${dialog.y}) inside the vibeOS window; screenshot ${dialogShot}`);

	// 10. Log Out in the dialog: SaveYourself (shutdown), Die, exit status 0,
	// and the session's window closes with it; 11. every session worker ends
	const sessionRect = await frameRect(sessionWin);
	assert.deepEqual(await hostFailures(session), [], 'session host failures');
	await tab.eval(`window.__vibeosExits = []; window.addEventListener('vibeos:native-exit', (e) => window.__vibeosExits.push(e.detail))`);
	const sessionWorkers = await closeAndCheck(sessionWin, sessionUrl, session, 'window.vibeosSession.kernel', sessionSince, sessionBaseline,
		() => tab.click(sessionRect.x + dialog.x + 65, sessionRect.y + dialog.y + 92));
	const exit = await tab.eval(`window.__vibeosExits.find((e) => e.appId === 'native-xfce-session')`);
	assert.ok(exit, 'no vibeos:native-exit event for the session');
	assert.ok(exit.log.some((line) => /^xsmp-client\[\d+\]: client: SaveYourself 2 .*shutdown 1/.test(line)), 'SaveYourself (shutdown) in the session log');
	assert.ok(exit.log.some((line) => /^xsmp-client\[\d+\]: client: Die after 2 saves/.test(line)), 'Die in the session log');
	assert.match(exit.text, /exited with status 0/, 'xfce4-session exit status');
	pass(`clicking Log Out in the dialog through the vibeOS window: the client got SaveYourself (shutdown) and Die, xfce4-session exited with status 0 ("${exit.text}"), its window closed with it and all ${sessionWorkers} ended; screenshot ${await tab.shot('09-session-logged-out.png')}`);

	// 12. a session closed while it runs also ends every process worker
	const runningSince = Date.now();
	const runningBaseline = await workerThreads();
	const runningId = await openFromMenu('Xfce Session (native)', 'native-xfce-session');
	const runningWin = windowSelector(runningId);
	await waitState(runningWin, 'running', 'second session start');
	const second = await frameOf(sessionUrl);
	await second.until(sessionLog('/^xsmp-client\\[\\d+\\]: client: SaveYourself 1 /'), 'the second session client', 120000);
	const runningWorkers = await closeAndCheck(runningWin, sessionUrl, second, 'window.vibeosSession.kernel', runningSince, runningBaseline);
	pass(`closing a running Xfce Session (native) window ended all ${runningWorkers}: xfce4-session, its XSMP client, their pthreads, and the bus and xfconfd pthreads`);

	// 12b. the combined desktop (when staged): xfce4-session is the first
	// process and starts xfce4-panel as its session client
	if(desktopStaged){
		const desktopSince = Date.now();
		const desktopBaseline = await workerThreads();
		const started = Date.now();
		const desktopId = await openFromMenu('Xfce Desktop (native)', 'native-xfce-desktop');
		const desktopWin = windowSelector(desktopId);
		await waitState(desktopWin, 'running', 'desktop start');
		const desktop = await frameOf(desktopUrl);
		const desktopRect = await frameRect(desktopWin);
		const desktopList = await desktop.waitTop((l) => {
			const top = panels(l)[0];
			return panels(l).length === 2 && top.x === 0 && top.y === 0 && Math.abs(top.width - desktopRect.w) <= 1 && panels(l)[1].width > 100 ? l : null;
		}, 'both panels of the session-started xfce4-panel laid out', 180000);
		const state = await desktop.evalIn(`({pid: window.vibeosDesktop.pid, done: window.vibeosDesktop.done, procs: [...window.vibeosDesktop.kernel.procs.values()].sort((a, b) => a.pid - b.pid).map(p => ({pid: p.pid, name: p.name, exited: p.exited}))})`);
		assert.equal(state.done, null, 'xfce4-session still runs');
		const leader = state.procs.find((p) => p.pid === state.pid);
		const panelProc = state.procs.find((p) => /xfce4-panel/.test(p.name) && !p.exited);
		assert.ok(leader && /xfce4-session/.test(leader.name) && !leader.exited, `xfce4-session is the first process: ${JSON.stringify(state.procs)}`);
		assert.ok(panelProc && panelProc.pid > state.pid, `xfce4-panel runs as a process started after xfce4-session: ${JSON.stringify(state.procs)}`);
		const [dtop, dbottom] = panels(desktopList);
		const toolbar = await tab.eval(`${desktopWin}.querySelector('.vo-native-gtk-toolbar span')?.textContent ?? ''`);
		await pause(500);
		pass(`menu Development > Xfce Desktop (native) started xfce4-session as pid ${state.pid}, which started xfce4-panel as pid ${panelProc.pid} (${Date.now() - started} ms; processes ${state.procs.map((p) => `${p.name}[${p.pid}]${p.exited ? ' exited' : ''}`).join(', ')}); panel-1 ${dtop.width}x${dtop.height} spans the ${desktopRect.w}x${desktopRect.h} frame, panel-2 ${dbottom.width}x${dbottom.height}; toolbar "${toolbar}"; screenshot ${await tab.shot('11-desktop.png')}`);
		assert.deepEqual(await hostFailures(desktop), [], 'desktop host failures');
		const desktopWorkers = await closeAndCheck(desktopWin, desktopUrl, desktop, 'window.vibeosDesktop.kernel', desktopSince, desktopBaseline);
		pass(`closing the Xfce Desktop (native) window ended all ${desktopWorkers}`);
	}

	// 12c. xfdesktop (when staged): the DESKTOP type window covers the frame
	if(xfdesktopStaged){
		const since = Date.now();
		const baseline = await workerThreads();
		const id = await openFromMenu('xfdesktop (native)', 'native-xfdesktop');
		const win = windowSelector(id);
		await waitState(win, 'running', 'xfdesktop start');
		const frame = await frameOf(xfdesktopUrl);
		const rect = await frameRect(win);
		const desk = await frame.waitTop((l) => l.find((t) => t.type_hint === 7 && t.visible && Math.abs(t.width - rect.w) <= 1 && Math.abs(t.height - rect.h) <= 1), 'the xfdesktop DESKTOP window across the frame', 120000);
		const image = await frame.until(`(async () => { const r = await window.vibeosDesktop.xfconfQuery(['-c', 'xfce4-desktop', '-p', '/backdrop/screen0/monitorBroadway-0/workspace0/last-image']); return r.code === 0 && r.stdout.join('').trim(); })()`, 'xfconf backdrop image', 60000);
		await pause(1500);
		pass(`menu Development > xfdesktop (native): xfdesktop's "${desk.title}" window is a DESKTOP type toplevel ${desk.width}x${desk.height} covering the ${rect.w}x${rect.h} frame; xfconfd serves last-image ${image}; screenshot ${await tab.shot('12-xfdesktop.png')}`);
		assert.deepEqual(await hostFailures(frame), [], 'xfdesktop host failures');
		pass(`closing the xfdesktop (native) window ended all ${await closeAndCheck(win, xfdesktopUrl, frame, 'window.vibeosDesktop.kernel', since, baseline)}`);
	}

	// 13. a fresh clone has no runtime: the SPA fallback answers the manifest
	// with HTML. At a small viewport the windows still fit inside the desktop.
	await tab.send('Emulation.setDeviceMetricsOverride', {width: 640, height: 480, deviceScaleFactor: 1, mobile: false});
	await tab.send('Fetch.enable', {patterns: [{urlPattern: '*/native/*/manifest.json*'}]});
	tab.on((message) => {
		if(message.method !== 'Fetch.requestPaused')return;
		void tab.send('Fetch.fulfillRequest', {
			requestId: message.params.requestId,
			responseCode: 200,
			responseHeaders: [{name: 'Content-Type', value: 'text/html'}],
			body: Buffer.from('<!doctype html><title>vibeOS</title>').toString('base64'),
		});
	});
	const fits = [];
	// the apps with a runtime frame in their window, and the applications of
	// the shared session (src/dom/nativeSession.ts), which open a message
	// window when the session cannot start
	const fitApps = [['Xfce Panel (native)', 'native-xfce-panel'], ['Xfce Session (native)', 'native-xfce-session'], ['Xfce Desktop (native)', 'native-xfce-desktop'], ['xfdesktop (native)', 'native-xfdesktop'], ['Thunar (native)', 'native-thunar', true], ['Mousepad (native)', 'native-mousepad', true], ['Terminal (native)', 'native-terminal', true], ['Application Finder (native)', 'native-appfinder', true], ['Xfce Settings (native)', 'native-xfce-settings', true], ['Notifications (native)', 'native-notifyd', true]];
	for(const [label, appId, inSession] of fitApps){
		const id = await openFromMenu(label, appId);
		const win = windowSelector(id);
		const text = inSession
			? await tab.until(`${win}?.querySelector('.vo-native-gtk-message')?.textContent`, `${label} missing runtime message`)
			: await tab.until(`${win}?.querySelector('.vo-native-gtk')?.dataset.nativeState === 'missing' && ${win}.querySelector('.vo-native-gtk-status').textContent`, `${label} missing runtime message`);
		assert.match(text, /Native runtime not built/);
		assert.equal(await tab.eval(`${win}.querySelectorAll('iframe').length`), 0, 'no frame without a runtime');
		assert.equal(await tab.eval('document.querySelectorAll("iframe.vo-native-session-frame").length'), 0, 'no session frame without a runtime');
		// the desktop is the viewport without the 26 px taskbar (at the top or bottom)
		const box = await tab.eval(`(() => { const r = ${win}.getBoundingClientRect(); const p = document.querySelector('.vo-panel')?.getBoundingClientRect(); const top = p && p.top <= 0 && p.width >= innerWidth ? p.bottom : 0; const bottom = p && p.bottom >= innerHeight && p.width >= innerWidth ? p.top : innerHeight; return {x: r.x, y: r.y, r: r.right, b: r.bottom, vw: innerWidth, top, bottom}; })()`);
		assert.ok(box.x >= 0 && box.y >= box.top && box.r <= box.vw && box.b <= box.bottom, `${label} window outside the desktop of the 640x480 viewport: ${JSON.stringify(box)}`);
		fits.push(`${label} ${Math.round(box.r - box.x)}x${Math.round(box.b - box.y)}`);
		await tab.shot(`10-not-built-${appId}.png`);
		await tab.eval(`${win}.querySelector('.vo-window-close').click()`);
	}
	await tab.send('Fetch.disable');
	pass(`without staged runtimes the ${fitApps.length} XFCE apps show "Native runtime not built" and start no frame; at 640x480 the windows fit inside the desktop above the taskbar (${fits.join(', ')})`);

	assert.deepEqual(errors, [], 'page errors');
	pass('no uncaught page errors');
} finally {
	try { tab?.socket.close(); } catch {}
	try { browserSession?.socket.close(); } catch {}
	if(page)await fetch(cdpUrl + '/json/close/' + page.id).catch(() => {});
}
