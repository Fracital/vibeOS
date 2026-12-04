// Boot timing probe: serves a built dist like Cloudflare Pages
// (check-production.mjs --serve), loads the desktop in a fresh browser
// profile, and records every performance mark of the top page, the native
// session frame and the port worker (vgtk/platform/bootTrace.ts forwards
// those into the top page's timeline) until vibeos:shell-native. The first
// load is cold (empty HTTP cache); the next RUNS-1 loads reuse the cache.
//
//   node tooling/probe-boot-timing.mjs --dist dist [--browser chromium|firefox]
//     [--runs 4] [--port 4650] [--cdp-port 9650] [--json out.json]
//     [--profile-worker out.cpuprofile] [--query 'native-x=1']
//
// After vibeos:shell-native the probe right-clicks an empty part of the
// desktop once a second until xfdesktop's button-press-event handler runs
// (worker:xfdesktop:button-press-event), then presses Escape: the time a
// painted desktop still ignores its context menu (--no-click skips it).
//
// --late-gtk PROGRAM then starts PROGRAM as a wasm GTK program through
// the session page (vibeosSession.spawn, which never routes to a JS port)
// and times its first mapped window ([data-gtk-surface] on the desktop).
// The cell fails (exit 1) when a warm load takes over 5 s: on the all-JS
// boot (no ?wm=1, broadwayd deferred) such a window never mapped.
//
// Chromium runs headless. Firefox runs headless unless VIBEOS_FIREFOX_HEADED=1
// (then under xvfb-run -a, never on a desktop display). Cold bytes come from
// CDP Network events in every target (page, frames, workers), so Chromium
// only.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromePath } from './cdp-browser.mjs';
import { startFirefox } from './xfwm-firefox-bidi.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const dist = resolve(option('--dist', join(root, 'dist')));
const browserName = option('--browser', 'chromium');
const runs = Number(option('--runs', '4'));
const port = Number(option('--port', '4650'));
const cdpPort = Number(option('--cdp-port', '9650'));
const jsonOut = option('--json', null);
const profileOut = option('--profile-worker', null);
const query = option('--query', '');
const timeoutMs = Number(option('--timeout', '90000'));
const clickProbe = !args.includes('--no-click');
const lateGtk = option('--late-gtk', null);
const lateGtkLimitMs = 5000;
// spawns LATE_GTK in the session frame; its window maps on this page
const lateSpawn = (program) => `(()=>{const f=document.querySelector('iframe.vo-native-session-frame');const s=f&&f.contentWindow.vibeosSession;if(!s)return 'no session';window.__probeLateStart=performance.now();window.__probeLateBefore=document.querySelectorAll('[data-gtk-surface]').length;try{return 'pid '+s.spawn([${JSON.stringify(program)}]).pid;}catch(e){return 'error '+e.message;}})()`;
const lateMapped = `(()=>{const w=[...document.querySelectorAll('[data-gtk-surface]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';});return w.length>window.__probeLateBefore?Math.round(performance.now()-window.__probeLateStart):null;})()`;
const lateFailures = [];
const lateRun = async (evaluate, label) => {
	if (!lateGtk) return undefined;
	const spawned = await evaluate(lateSpawn(lateGtk));
	const end = Date.now() + 30000;
	let mapped = null;
	while (Date.now() < end && (mapped = await evaluate(lateMapped).catch(() => null)) === null) await pause(50);
	const late = { program: lateGtk, spawned, mapped };
	if (!label.endsWith('cold') && (mapped === null || mapped > lateGtkLimitMs)) lateFailures.push(label + ': ' + (mapped ?? 'never (30 s)'));
	return late;
};
// right of the default icon column, below the panel
const clickAt = { x: 950, y: 450 };
const pressedMark = `performance.getEntriesByName('worker:xfdesktop:button-press-event').length>0`;
const pageNow = `Math.round(performance.now())`;
const width = 1366, height = 800;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
if (cdpPort === 9357) throw Error('CDP port 9357 is reserved');

const busy = (p) => new Promise((done) => {
	const socket = createConnection({ port: p, host: '127.0.0.1' });
	socket.once('connect', () => { socket.destroy(); done(true); });
	socket.once('error', () => done(false));
});
for (const p of [port, cdpPort]) if (await busy(p)) throw Error(`port ${p} is in use`);

const server = spawn(process.execPath, [join(root, 'tooling/check-production.mjs'), '--serve', '--dist', dist, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((done, fail) => {
	server.stdout.on('data', (chunk) => { if (/Serving/.test(String(chunk))) done(); });
	server.once('exit', (code) => fail(Error('dist server exited ' + code)));
});
const url = `http://127.0.0.1:${port}/${query ? '?' + query : ''}`;

// every mark of the top page and its same-origin frames, in top-page ms
const collect = `(()=>{
	const t0=performance.timeOrigin,out=[];
	const add=(w,src)=>{for(const m of w.performance.getEntriesByType('mark'))out.push({src,name:m.name,t:Math.round(w.performance.timeOrigin+m.startTime-t0)});};
	add(window,'top');
	for(const f of document.querySelectorAll('iframe'))try{if(f.contentWindow&&f.contentWindow.performance)add(f.contentWindow,'frame')}catch{}
	const lt=(window.__probeLongTasks||[]);
	const panel=document.querySelector('[data-wm-kind="dock"] [data-vgtk-shell-painted]');
	const desk=document.querySelector('[data-wm-kind="desktop"] [data-vgtk-shell-painted]');
	return {marks:out.sort((a,b)=>a.t-b.t),longTasks:{count:lt.length,total:Math.round(lt.reduce((s,e)=>s+e.d,0)),top:lt.sort((a,b)=>b.d-a.d).slice(0,8)},shell:document.documentElement.querySelector('[data-native-shell]')?.dataset.nativeShell??null,panel:!!panel,desktop:!!desk};
})()`;
const longTaskObserver = `try{window.__probeLongTasks=[];new PerformanceObserver(l=>{for(const e of l.getEntries())window.__probeLongTasks.push({t:Math.round(e.startTime),d:Math.round(e.duration)});}).observe({type:'longtask',buffered:true});}catch{}`;
const done = `performance.getEntriesByName('vibeos:shell-native').length>0`;

const results = [];
const summarize = (label, data) => {
	const first = new Map();
	for (const m of data.marks) if (!first.has(m.name)) first.set(m.name, m.t);
	results.push({ label, ...data, first: Object.fromEntries(first) });
	const lateText = data.late ? `, late ${data.late.program} (${data.late.spawned}) mapped ${data.late.mapped === null ? 'NEVER' : data.late.mapped + ' ms after spawn'}` : '';
	const click = data.click ? `, right-click answered at ${data.click.answered ?? 'NEVER'} ms after ${data.click.clicks} clicks from ${data.click.started} ms` : '';
	console.log(`\n== ${label}: shell-native ${first.get('vibeos:shell-native') ?? 'NONE'} ms${click}${lateText}${data.bytes !== undefined ? `, ${(data.bytes / 1048576).toFixed(1)} MB over the network in ${data.requests} requests` : ''}, long tasks ${data.longTasks.total} ms (${data.longTasks.count})`);
	for (const m of data.marks) console.log(String(m.t).padStart(7) + '  ' + m.src.padEnd(6) + m.name);
};

async function chromium() {
	const profile = mkdtempSync('/tmp/vibeos-boot-probe-chrome-');
	const child = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--enable-unsafe-swiftshader', `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' });
	try {
		let version;
		for (let i = 0; i < 100 && !version; i++) {
			await pause(100);
			try { version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(); } catch {}
		}
		if (!version) throw Error('Chromium did not open its CDP port');
		console.log(version.Browser);
		const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
		const socket = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
		let serial = 0;
		const pending = new Map();
		const listeners = new Set();
		socket.onmessage = ({ data }) => {
			const message = JSON.parse(data);
			if (message.id && pending.has(message.id)) {
				const { ok, fail } = pending.get(message.id);
				pending.delete(message.id);
				if (message.error) fail(Error(JSON.stringify(message.error))); else ok(message.result);
				return;
			}
			for (const listener of listeners) listener(message);
		};
		const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
			const id = ++serial;
			pending.set(id, { ok, fail });
			socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
		});
		// requests by id per session: bytes are counted once per finished load
		let bytes = 0, requests = 0, counting = false;
		const workerSessions = new Map();
		let profiling = null;
		listeners.add(async (message) => {
			if (message.method === 'Network.loadingFinished' && counting) {
				bytes += message.params.encodedDataLength;
				requests++;
			}
			if (message.method === 'Target.attachedToTarget') {
				const { sessionId, targetInfo } = message.params;
				workerSessions.set(sessionId, targetInfo);
				try {
					await send('Network.enable', {}, sessionId).catch(() => {});
					await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId).catch(() => {});
					if (profileOut && !profiling && /native-port-worker/.test(targetInfo.url)) {
						profiling = sessionId;
						await send('Profiler.enable', {}, sessionId);
						await send('Profiler.setSamplingInterval', { interval: 200 }, sessionId);
						await send('Profiler.start', {}, sessionId);
					}
				} finally {
					await send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
				}
			}
		});
		await send('Page.enable');
		await send('Runtime.enable');
		await send('Network.enable');
		await send('Page.addScriptToEvaluateOnNewDocument', { source: longTaskObserver });
		await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
		await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
		const evaluate = async (expression) => {
			const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
			if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
			return r.result.value;
		};
		for (let run = 0; run < runs; run++) {
			bytes = 0; requests = 0; counting = true;
			if (run > 0) {
				await send('Page.navigate', { url: 'about:blank' });
				await pause(500);
			}
			await send('Page.navigate', { url });
			const end = Date.now() + timeoutMs;
			while (Date.now() < end && !(await evaluate(done).catch(() => false))) await pause(100);
			let click;
			if (clickProbe) {
				click = { started: await evaluate(pageNow), clicks: 0, answered: null };
				const until = Date.now() + 60000;
				while (Date.now() < until && !(await evaluate(pressedMark).catch(() => false))) {
					if (click.clicks === 0 || (await evaluate(pageNow)) - click.last >= 1000) {
						click.last = await evaluate(pageNow);
						await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...clickAt, button: 'none' });
						await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...clickAt, button: 'right', buttons: 2, clickCount: 1 });
						await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...clickAt, button: 'right', buttons: 0, clickCount: 1 });
						click.clicks++;
					}
					await pause(50);
				}
				click.answered = await evaluate(`performance.getEntriesByName('worker:xfdesktop:button-press-event')[0]?Math.round(performance.getEntriesByName('worker:xfdesktop:button-press-event')[0].startTime):null`);
				for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
			}
			// the shell is up: let late marks (loader removal) land
			await pause(800);
			counting = false;
			const late = await lateRun(evaluate, run === 0 ? 'chromium cold' : `chromium warm ${run}`);
			const data = { ...await evaluate(collect), click, late };
			summarize(run === 0 ? 'chromium cold' : `chromium warm ${run}`, { ...data, bytes, requests });
			if (profiling && run === runs - 1) {
				const { profile: cpu } = await send('Profiler.stop', {}, profiling);
				writeFileSync(profileOut, JSON.stringify(cpu));
				console.log('worker CPU profile: ' + profileOut);
			}
			if (profileOut && run < runs - 1) profiling = null;
		}
		socket.close();
	} finally {
		child.kill('SIGTERM');
		await pause(500);
		child.kill('SIGKILL');
		rmSync(profile, { recursive: true, force: true });
	}
}

async function firefox() {
	const f = await startFirefox({ port: cdpPort, width, height, onError: () => {} });
	try {
		await f.send('script.addPreloadScript', { functionDeclaration: '()=>{' + longTaskObserver + '}' });
		for (let run = 0; run < runs; run++) {
			if (run > 0) await f.send('browsingContext.navigate', { context: f.context, url: 'about:blank', wait: 'complete' });
			await f.send('browsingContext.navigate', { context: f.context, url, wait: 'none' });
			const end = Date.now() + timeoutMs;
			while (Date.now() < end && !(await f.evaluate(done).catch(() => false))) await pause(150);
			let click;
			if (clickProbe) {
				click = { started: await f.evaluate(pageNow), clicks: 0, answered: null };
				const until = Date.now() + 60000;
				while (Date.now() < until && !(await f.evaluate(pressedMark).catch(() => false))) {
					if (click.clicks === 0 || (await f.evaluate(pageNow)) - click.last >= 1000) {
						click.last = await f.evaluate(pageNow);
						await f.pointer([{ type: 'pointerMove', ...clickAt, origin: 'viewport', duration: 0 }, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }]);
						click.clicks++;
					}
					await pause(50);
				}
				click.answered = await f.evaluate(`performance.getEntriesByName('worker:xfdesktop:button-press-event')[0]?Math.round(performance.getEntriesByName('worker:xfdesktop:button-press-event')[0].startTime):null`);
				await f.keys([{ type: 'keyDown', value: '\uE00C' }, { type: 'keyUp', value: '\uE00C' }]);
			}
			await pause(800);
			const late = await lateRun(f.evaluate, run === 0 ? 'firefox cold' : `firefox warm ${run}`);
			summarize(run === 0 ? 'firefox cold' : `firefox warm ${run}`, { ...await f.evaluate(collect), click, late });
		}
	} finally {
		await f.stop();
	}
}

try {
	await (browserName === 'firefox' ? firefox() : chromium());
	const warm = results.slice(1).map((r) => r.first['vibeos:shell-native']).filter((t) => t !== undefined).sort((a, b) => a - b);
	console.log(`\n${browserName}: cold shell-native ${results[0]?.first['vibeos:shell-native'] ?? 'NONE'} ms; warm ${warm.join(', ')} ms (median ${warm.length ? warm[Math.floor(warm.length / 2)] : 'NONE'})`);
	if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ dist, browser: browserName, url, results }, null, 1));
	if (lateGtk) {
		console.log(lateFailures.length ? `FAIL late ${lateGtk}: ${lateFailures.join('; ')}` : `PASS late ${lateGtk}: every warm load mapped within ${lateGtkLimitMs} ms`);
		if (lateFailures.length) process.exitCode = 1;
	}
} finally {
	server.kill('SIGTERM');
}
